// server/procgroup.ts — a suite's processes, found and killed the same way on Linux, macOS and Windows.
//   Linux:   /proc/<pid>/stat (no subprocess per suite)
//   macOS and other POSIX: `ps -A -o pid=,pgid=,ppid=,stat=`
//   Windows: no process groups, so a suite's processes are the tree under the pid it was started as, walked from the
//            parent links in Win32_Process (they survive the parent's exit, so orphans still count); killed with taskkill.
import fs from "node:fs"; import { spawn, spawnSync } from "node:child_process";

export type Row = { pid: number; pgid: number; ppid: number; zombie: boolean };

/** Every process on this machine, as far as this OS lets us see it. */
export function processTable(platform: NodeJS.Platform = process.platform): Row[] {
  const proc = platform === "linux" ? procTable() : null; if (proc) return proc;
  if (platform === "win32") {
    const r = spawnSync("powershell.exe", ["-NoProfile", "-Command",
      "Get-CimInstance Win32_Process | ForEach-Object { \"$($_.ProcessId) $($_.ParentProcessId)\" }"], { encoding: "utf8", timeout: 30_000 });
    // bounded: the gate waits on this, and a stalled WMI query would freeze it
    if (r.error || r.status !== 0) console.error(`[procgroup] the Windows process table didn't answer (${r.error?.message ?? `exit ${r.status}`}); killing by tree only`);
    return parseWinTable(r.stdout ?? "");
  }
  return psTable(30_000) ?? [];
}
/** Linux's table from /proc, or null when there is no /proc or it can't be listed (never throws: an exit handler reads it). */
function procTable(): Row[] | null {
  if (!fs.existsSync("/proc/self/stat")) return null;
  let names: string[]; try { names = fs.readdirSync("/proc"); } catch { return null; }
  return names.filter((p) => /^\d+$/.test(p)).flatMap((p) => {
    try {
      const s = fs.readFileSync(`/proc/${p}/stat`, "utf8"); const f = s.slice(s.lastIndexOf(")") + 2).split(" ");
      return [{ pid: Number(p), ppid: Number(f[1]), pgid: Number(f[2]), zombie: f[0] === "Z" }];
    } catch { return []; }
  });
}
/** `ps`'s table, or null when it didn't answer within `ms` or failed: unknown, never an empty table. */
function psTable(ms: number): Row[] | null {
  const r = spawnSync("ps", ["-A", "-o", "pid=,pgid=,ppid=,stat="], { encoding: "utf8", timeout: ms, killSignal: "SIGKILL" });
  return r.error || r.status !== 0 ? null : parsePsTable(r.stdout);
}

export function parsePsTable(out: string): Row[] {
  return out.split("\n").map((l) => l.trim().split(/\s+/)).filter((f) => f.length >= 4 && /^\d+$/.test(f[0]))
    .map((f) => ({ pid: Number(f[0]), pgid: Number(f[1]), ppid: Number(f[2]), zombie: f[3].startsWith("Z") }));
}
export function parseWinTable(out: string): Row[] {
  return out.split(/\r?\n/).map((l) => l.trim().split(/\s+/)).filter((f) => f.length >= 2 && /^\d+$/.test(f[0]))
    .map((f) => ({ pid: Number(f[0]), ppid: Number(f[1]), pgid: 0, zombie: false }));
}

/** The live processes a suite started as `root` still has: its process group on POSIX, its process tree on Windows. */
export function suiteMembers(root: number, table: Row[] = processTable(), platform: NodeJS.Platform = process.platform): number[] {
  if (platform !== "win32") return table.filter((r) => r.pgid === root && !r.zombie).map((r) => r.pid);
  const kids = new Map<number, number[]>(); for (const r of table) { if (r.pid !== r.ppid) kids.set(r.ppid, [...(kids.get(r.ppid) ?? []), r.pid]); }
  const seen = new Set<number>(), todo = [root];
  while (todo.length) { const p = todo.pop()!; for (const c of kids.get(p) ?? []) if (!seen.has(c)) { seen.add(c); todo.push(c); } }
  if (table.some((r) => r.pid === root)) seen.add(root);
  return [...seen];
}

/** Kill what a suite started (`root` and everything with it). Never throws: a gone process is the goal. */
export function killSuite(root: number, sig: NodeJS.Signals, platform: NodeJS.Platform = process.platform): void {
  if (platform !== "win32") { try { process.kill(-root, sig); } catch { /* gone */ } return; }
  // Windows has no signals or groups: the root's tree first (/T), then each member by id (/T can't find orphans of a dead parent)
  const members = suiteMembers(root, processTable("win32"), "win32");
  for (const pid of (members.length ? members : [root]).reverse()) spawnSync("taskkill", ["/PID", String(pid), "/T", "/F"], { stdio: "ignore", timeout: 15_000 });
}

// ---- the gate's kill path, asynchronous end to end: on Windows a synchronous WMI query or taskkill can block forever when a
// grandchild holds its pipe. Each child call here has a bound, past which we give up on the answer and say so.

/** Run a command, give back its stdout, or null past `ms` (the command is killed and left behind; never waited on). */
function outputOf(cmd: string, args: string[], ms: number): Promise<string | null> {
  return new Promise((res) => {
    let out = "", done = false; const end = (v: string | null) => { if (!done) { done = true; clearTimeout(t); res(v); } };
    let c: ReturnType<typeof spawn>;
    try { c = spawn(cmd, args, { stdio: ["ignore", "pipe", "ignore"], windowsHide: true }); } catch { return res(null); }
    const t = setTimeout(() => { try { c.kill("SIGKILL"); } catch { /* gone */ } end(null); }, ms);
    c.stdout!.on("data", (b) => { out += b.toString(); });
    c.on("error", () => end(null)); c.on("exit", (code) => end(code === 0 ? out : null));
  });
}
const WIN_QUERY = ["-NoProfile", "-Command", "Get-CimInstance Win32_Process | ForEach-Object { \"$($_.ProcessId) $($_.ParentProcessId)\" }"];

/** processTable, without blocking. `query` and `ms` are for tests (a query that never answers). */
export async function processTableAsync(platform: NodeJS.Platform = process.platform, o: { ms?: number; query?: () => Promise<string | null> } = {}): Promise<Row[]> {
  return (await tableOrNull(platform, o)) ?? [];
}
/** The table, or null when it didn't answer in `ms` (killSuiteAsync then falls back to the root's tree). */
async function tableOrNull(platform: NodeJS.Platform, { ms = 30_000, query }: { ms?: number; query?: () => Promise<string | null> } = {}): Promise<Row[] | null> {
  if (platform === "linux" && !query) return processTable("linux");   // /proc reads are local files: they don't hang
  const ask = query ?? (() => platform === "win32" ? outputOf("powershell.exe", WIN_QUERY, ms) : outputOf("ps", ["-A", "-o", "pid=,pgid=,ppid=,stat="], ms));
  const out = await Promise.race([ask(), new Promise<null>((r) => setTimeout(() => r(null), ms))]);
  if (out === null) { if (platform === "win32") console.error("[procgroup] the Windows process table didn't answer in time; killing by tree only"); return null; }
  return platform === "win32" ? parseWinTable(out) : parsePsTable(out);
}
export async function suiteMembersAsync(root: number, platform: NodeJS.Platform = process.platform): Promise<number[]> {
  return suiteMembers(root, await processTableAsync(platform), platform);
}
/** Which Windows processes to kill for a suite started as `root`, deepest first, each by its own id (never `/T`). Windows
 *  reuses process ids: once the suite has `exited`, an id back in the table belongs to someone else, so nothing is killed; if
 *  the id is free, only its orphans are. */
export function winKillPlan(root: number, table: Row[], exited: boolean, self: number = process.pid): number[] {
  if (exited && table.some((r) => r.pid === root)) return [];
  // never ourselves or an ancestor: once the dead root's id is reused, a stale ParentProcessId can make the gate itself look like its orphan
  const byPid = new Map(table.map((r) => [r.pid, r])), mine = new Set<number>();
  for (let p: number | undefined = self; p !== undefined && !mine.has(p); p = byPid.get(p)?.ppid) mine.add(p);
  const kids = new Map<number, number[]>(); for (const r of table) { if (r.pid !== r.ppid) kids.set(r.ppid, [...(kids.get(r.ppid) ?? []), r.pid]); }
  const depth = new Map<number, number>(), todo: [number, number][] = [[root, 0]];
  while (todo.length) { const [p, d] = todo.shift()!; for (const c of kids.get(p) ?? []) if (!depth.has(c) && c !== root && !mine.has(c)) { depth.set(c, d + 1); todo.push([c, d + 1]); } }
  const out = [...depth.entries()].sort((x, y) => y[1] - x[1]).map(([p]) => p);
  return exited || !table.some((r) => r.pid === root) ? out : [...out, root];
}
/** killSuite, without blocking: POSIX signals the group (a signal never blocks); Windows kills what winKillPlan finds,
 *  children first, each by its own id; only when the table doesn't answer, the still-running root's tree with taskkill /T. */
export async function killSuiteAsync(root: number, sig: NodeJS.Signals, platform: NodeJS.Platform = process.platform, { exited = false, query, ms, taskkill = (a: string[]) => outputOf("taskkill", a, 15_000) }: { exited?: boolean | (() => boolean); query?: () => Promise<string | null>; ms?: number; taskkill?: (args: string[]) => Promise<unknown> } = {}): Promise<void> {
  if (platform !== "win32") { try { process.kill(-root, sig); } catch { /* gone */ } return; }
  const table = await tableOrNull("win32", { query, ms }), gone = () => (typeof exited === "function" ? exited() : exited);
  // no table: the root's own tree, while the root still runs (its id is still its own; an exited root's may be someone's now)
  if (table === null) { if (!gone()) await taskkill(["/PID", String(root), "/T", "/F"]); return; }
  for (const pid of winKillPlan(root, table, gone())) await taskkill(["/PID", String(pid), "/F"]);
}
/** What the POSIX at-exit wait saw: how many of its groups still had a member at its last answered read (0: all gone; null:
 *  no read answered), after `polls` reads of the table. */
export type AtExitWait = { left: number | null; polls: number };
/** At exit, nothing async: signal each group and wait for it (POSIX), or kill every still-running root's tree with one bounded synchronous
 *  taskkill (Windows). It has to end before we do: a child spawned attached is in Bun's kill-on-close job and dies with us,
 *  and then /T finds nothing of what it started (a non-Bun grandchild, a detached leaf): a kill started and left running
 *  orphaned both (PG24). One taskkill names every root, so the wait is one bound, not one per root. On Windows the caller
 *  passes only roots it knows are still running (an exited root's id may be someone else's by now); on POSIX it may pass an
 *  exited leader too, since its group outlives it while a member runs (run-client). On POSIX a SIGKILL is only delivered,
 *  not done: a member still runs until the kernel schedules its exit (a big heap takes ~100 ms a GB to free), so this waits,
 *  up to `ms`, until no group has a member that isn't a zombie (PG24, CI run 46298736909: both grandchildren still up after
 *  run-client exited); a `ps` that fails or doesn't answer in the time left counts as unknown, so the wait goes on (review
 *  #395); when the bound runs out first, one line on stderr names the groups left, or all of them when no read answered.
 *  A zombie is ps's sense of gone: on Linux a multithreaded process whose leading thread has exited reads as one while its
 *  other threads still free its memory (cold read, 11-29). */
export function killSuiteAtExit(roots: number | number[], platform: NodeJS.Platform = process.platform, ms = platform === "win32" ? 5000 : 2000): AtExitWait | undefined {
  const ids = [roots].flat();
  if (platform !== "win32") {
    for (const r of ids) try { process.kill(-r, "SIGKILL"); } catch { /* gone */ }
    const end = performance.now() + ms, nap = new Int32Array(new SharedArrayBuffer(4));
    let live: number[] | null = ids.length ? null : [], polls = 0;
    while (ids.length && performance.now() < end) {
      // /proc where there is one, else `ps`, also on a Linux without /proc (review #395 r3 1). A failed or late `ps` is
      // unknown, not gone: poll again until the bound; each call gets only the time that's left
      const t = (platform === "linux" ? procTable() : null) ?? psTable(Math.max(1, Math.ceil(end - performance.now()))); polls++;
      if (t) live = ids.filter((r) => suiteMembers(r, t, platform).length);
      if (live?.length === 0) return { left: 0, polls };
      Atomics.wait(nap, 0, 0, 10);   // synchronous on purpose: an "exit" handler has no event loop left, and the signal handlers call process.exit next
    }
    // the bound ran out: say so, with the group ids for `kill -9 -<id>`, or the exit looks like a clean one (review #395)
    if (live?.length !== 0) console.error(live === null ? `[procgroup] no read of the process table answered in the ${ms} ms wait: process group(s) ${ids.join(" ")} may still have members`
      : `[procgroup] the ${ms} ms wait ran out: process group(s) ${live.join(" ")} (${live.length} of ${ids.length}) still had members at the last read that answered`);
    return { left: live === null ? null : live.length, polls };
  }
  if (!ids.length) return;
  try { spawnSync("taskkill", [...ids.flatMap((p) => ["/PID", String(p)]), "/T", "/F"], { stdio: "ignore", windowsHide: true, timeout: ms }); } catch { /* gone */ }
}
/** A child that isn't a group leader (spawned without `detached`): the child itself on POSIX, its whole tree on Windows,
 *  where a browser's or server's own children outlive a plain kill. Never blocks, and never aims at an exited child's id. */
export function killChild(p: { pid?: number; exitCode?: number | null; signalCode?: string | null; kill(): void } | null): void {
  if (!p || p.exitCode != null || p.signalCode != null) return;
  if (process.platform === "win32" && typeof p.pid === "number") void killSuiteAsync(p.pid, "SIGKILL", "win32", { exited: () => p.exitCode != null || p.signalCode != null });
  try { p.kill(); } catch { /* gone */ }
}
