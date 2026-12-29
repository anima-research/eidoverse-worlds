import fs from "node:fs"; import { spawn, spawnSync } from "node:child_process";

/** `born` is when the process started, on Windows only: read for comparing within one table, so its unit doesn't matter. */
export type Row = { pid: number; pgid: number; ppid: number; zombie: boolean; born?: number };

// ---- Windows: the process table from the kernel's own list, in process (the same processes Win32_Process reports) ----
/** Which source answered the last Windows table read: "kernel" (in process) or "powershell" (Win32_Process). */
export const winTable = { source: "" as "" | "kernel" | "powershell" };
/** The rows of a SystemProcessInformation buffer (64-bit Windows). Each entry holds the distance to the next one at 0 (0: the
 *  last), when it started at 32, its id at 80 and its parent's at 88. */
export function decodeProcesses(dv: DataView): Row[] {
  const rows: Row[] = [], n = (at: number) => Number(dv.getBigUint64(at, true));
  for (let at = 0, next = 1; next; at += next) { next = dv.getUint32(at, true); rows.push({ pid: n(at + 80), ppid: n(at + 88), pgid: 0, zombie: false, born: n(at + 32) }); }
  return rows;
}
let nt: { query(what: number, buf: unknown, size: number, need: null): number; ptr(b: Uint8Array): unknown } | null | undefined, warned = false;
function tableFailed(why: string): null { if (!warned) { warned = true; console.error(`[procgroup] in-process Windows process table unavailable (${why}); falling back to PowerShell`); } return null; }
/** The Windows table from NtQuerySystemInformation, or null when bun:ffi or ntdll can't be had or the call fails (the caller then
 *  asks PowerShell). One local kernel call: it doesn't wait on WMI, so it can't hang, and it names the system's processes too. */
export function kernelTable(): Row[] | null {
  if (process.platform !== "win32") return null;
  if (nt === undefined) try {
    const { dlopen, FFIType: T, ptr } = require("bun:ffi");
    nt = { ptr, query: dlopen("ntdll.dll", { NtQuerySystemInformation: { args: [T.u32, T.ptr, T.u32, T.ptr], returns: T.i32 } }).symbols.NtQuerySystemInformation };
  } catch (e) { nt = null; return tableFailed((e as Error).message); }
  if (!nt) return null;
  for (let size = 1 << 20; size <= 1 << 26; size *= 2) {
    const buf = new Uint8Array(size), status = nt.query(5 /* SystemProcessInformation */, nt.ptr(buf), size, null) >>> 0;
    if (status === 0) return decodeProcesses(new DataView(buf.buffer));
    if (status !== 0xc0000004 /* STATUS_INFO_LENGTH_MISMATCH: too small */) return tableFailed(`status 0x${status.toString(16)}`);
  }
  return tableFailed("the list is over 64 MB");
}

/** Every process on this machine, as far as this OS lets us see it. */
export function processTable(platform: NodeJS.Platform = process.platform): Row[] {
  const proc = platform === "linux" ? procTable() : null; if (proc) return proc;
  if (platform === "win32") {
    const t = process.platform === "win32" ? kernelTable() : null;
    if (t) { winTable.source = "kernel"; return t; }
    winTable.source = "powershell";
    const r = spawnSync("powershell.exe", WIN_QUERY, { encoding: "utf8", timeout: 30_000 });
    if (r.error || r.status !== 0) console.error(`[procgroup] the Windows process table didn't answer (${r.error?.message ?? `exit ${r.status}`}); killing by tree only`);
    return parseWinTable(r.stdout ?? "");
  }
  return psTable(30_000) ?? [];
}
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
    .map((f) => ({ pid: Number(f[0]), ppid: Number(f[1]), pgid: 0, zombie: false, ...(f[2] && { born: Number(f[2]) }) }));
}

/** Each process's children by parent id. Windows reuses ids and never updates a parent id, so a new process can hold the number
 *  that strangers still name as their parent. A child starts after its parent does; once the parent has gone we can't ask when
 *  that was, but nothing we started is older than we are (`self`). Where no start is known, the parent id is believed. */
function childrenOf(table: Row[], self: number): Map<number, number[]> {
  const born = new Map(table.map((r) => [r.pid, r.born])), kids = new Map<number, number[]>();
  for (const r of table) if (r.pid !== r.ppid && !(r.born! < (born.get(r.ppid) ?? born.get(self))!)) kids.set(r.ppid, [...(kids.get(r.ppid) ?? []), r.pid]);
  return kids;
}
/** The live processes a suite started as `root` still has: its process group on POSIX, its process tree on Windows. */
export function suiteMembers(root: number, table: Row[] = processTable(), platform: NodeJS.Platform = process.platform, self = process.pid): number[] {
  if (platform !== "win32") return table.filter((r) => r.pgid === root && !r.zombie).map((r) => r.pid);
  const kids = childrenOf(table, self);
  const seen = new Set<number>(), todo = [root];
  while (todo.length) { const p = todo.pop()!; for (const c of kids.get(p) ?? []) if (!seen.has(c)) { seen.add(c); todo.push(c); } }
  if (table.some((r) => r.pid === root)) seen.add(root);
  return [...seen];
}

/** Kill what a suite started (`root` and everything with it). Never throws: a gone process is the goal. */
export function killSuite(root: number, sig: NodeJS.Signals, platform: NodeJS.Platform = process.platform): void {
  if (platform !== "win32") { try { process.kill(-root, sig); } catch { } return; }
  // Windows has no signals or groups: the root's tree first (/T), then each member by id (/T can't find orphans of a dead parent)
  const members = suiteMembers(root, processTable("win32"), "win32");
  for (const pid of (members.length ? members : [root]).reverse()) spawnSync("taskkill", ["/PID", String(pid), "/T", "/F"], { stdio: "ignore", timeout: 15_000 });
}

// ---- the gate's kill path, asynchronous end to end: on Windows a synchronous WMI query or taskkill can block forever when a
// grandchild holds its pipe. Each child call here has a bound, past which we give up on the answer and say so.

function outputOf(cmd: string, args: string[], ms: number): Promise<string | null> {
  return new Promise((res) => {
    let out = "", done = false; const end = (v: string | null) => { if (!done) { done = true; clearTimeout(t); res(v); } };
    let c: ReturnType<typeof spawn>;
    try { c = spawn(cmd, args, { stdio: ["ignore", "pipe", "ignore"], windowsHide: true }); } catch { return res(null); }
    const t = setTimeout(() => { try { c.kill("SIGKILL"); } catch { } end(null); }, ms);
    c.stdout!.on("data", (b) => { out += b.toString(); });
    c.on("error", () => end(null)); c.on("exit", (code) => end(code === 0 ? out : null));
  });
}
const WIN_QUERY = ["-NoProfile", "-Command", "Get-CimInstance Win32_Process | ForEach-Object { \"$($_.ProcessId) $($_.ParentProcessId) $(if ($_.CreationDate) { $_.CreationDate.ToFileTimeUtc() })\" }"];

/** processTable, without blocking. `query` and `ms` are for tests (a query that never answers). */
export async function processTableAsync(platform: NodeJS.Platform = process.platform, o: { ms?: number; query?: () => Promise<string | null> } = {}): Promise<Row[]> {
  return (await tableOrNull(platform, o)) ?? [];
}
async function tableOrNull(platform: NodeJS.Platform, { ms = 30_000, query }: { ms?: number; query?: () => Promise<string | null> } = {}): Promise<Row[] | null> {
  if (platform === "linux" && !query) return processTable("linux");
  if (platform === "win32" && !query) { const t = kernelTable(); if (t) { winTable.source = "kernel"; return t; } winTable.source = "powershell"; }   // it doesn't hang either
  const ask = query ?? (() => platform === "win32" ? outputOf("powershell.exe", WIN_QUERY, ms) : outputOf("ps", ["-A", "-o", "pid=,pgid=,ppid=,stat="], ms));
  const out = await Promise.race([ask(), new Promise<null>((r) => setTimeout(() => r(null), ms))]);
  if (out === null) { if (platform === "win32") console.error("[procgroup] the Windows process table didn't answer in time; killing by tree only"); return null; }
  return platform === "win32" ? parseWinTable(out) : parsePsTable(out);
}
export async function suiteMembersAsync(root: number, platform: NodeJS.Platform = process.platform): Promise<number[]> {
  return suiteMembers(root, await processTableAsync(platform), platform);
}
/** What a suite left running, read once it has ended: `read` gives the live processes of its group (null: unreadable, which
 *  counts none). On Windows a suite's own teardown is still landing as it exits (its kill of a server is a taskkill, a
 *  process of its own; a child goes with its parent a moment after it), and a read that takes microseconds sees that. So a
 *  process counts only if it is still running `ms` later. POSIX passes ms 0: the first reading stands, as it always has. */
export async function stillRunning(read: () => number[] | null | Promise<number[] | null>, { ms = 1000, step = 50 }: { ms?: number; step?: number } = {}): Promise<number[]> {
  const listed = async () => { const m = await read(); if (m === null && !unlistedSaid) { unlistedSaid = true; console.error("[procgroup] a suite's processes could not be listed (a Windows job of over 1,024 processes, or its query failed); its leftovers count as none"); } return m ?? []; };
  let m = await listed();
  for (const end = performance.now() + ms; m.length && performance.now() < end; m = await listed()) await new Promise((r) => setTimeout(r, step));
  return m;
}
let unlistedSaid = false;

// ---- Windows: a job object. A process id and a parent id are not proof of ancestry there: ids are reused and a parent id is
// never updated, so a walk from a suite's id can claim processes that ran long before it (CI run 46055310133: 127 of them,
// the runner's own ancestors among them). A job is the kernel's own record of what a process started, whoever has exited since.
type Job32 = { CreateJobObjectW(a: null, n: null): bigint; OpenProcess(access: number, inherit: number, pid: number): bigint; AssignProcessToJobObject(j: bigint, h: bigint): number;
  QueryInformationJobObject(j: bigint, c: number, b: unknown, n: number, r: null): number; SetInformationJobObject(j: bigint, c: number, b: unknown, n: number): number; TerminateJobObject(j: bigint, code: number): number; CloseHandle(h: bigint): number };
let job32: { sym: Job32; ptr: (b: Uint8Array) => unknown } | null | undefined;
function jobCalls() {
  if (job32 !== undefined) return job32;
  try {
    const { dlopen, FFIType: T, ptr } = require("bun:ffi");
    job32 = { ptr, sym: dlopen("kernel32.dll", {
      CreateJobObjectW: { args: [T.ptr, T.ptr], returns: T.u64 },
      OpenProcess: { args: [T.u32, T.i32, T.u32], returns: T.u64 },
      AssignProcessToJobObject: { args: [T.u64, T.u64], returns: T.i32 },
      QueryInformationJobObject: { args: [T.u64, T.i32, T.ptr, T.u32, T.ptr], returns: T.i32 },
      SetInformationJobObject: { args: [T.u64, T.i32, T.ptr, T.u32], returns: T.i32 },
      TerminateJobObject: { args: [T.u64, T.u32], returns: T.i32 },
      CloseHandle: { args: [T.u64], returns: T.i32 },
    }).symbols as Job32 };
  } catch { job32 = null; }
  return job32;
}
export type WinJob = { members(): number[] | null; kill(): void; close(): void };
/** A new job object holding the running process `pid` and everything it starts from now on, or null when one can't be made
 *  (not Windows, no bun:ffi, the process already gone). Make it right after the spawn: what the process started before the
 *  assign is not in it. `killOnClose`: the job is killed when its last handle closes, so a caller that dies takes the job
 *  with it (64-bit Windows: JOBOBJECT_EXTENDED_LIMIT_INFORMATION is 144 bytes, LimitFlags at 16); a job that can't take the
 *  limit is no job. Windows 8 and later nest jobs, so a process bun already keeps in a job of its own can join this one. */
export function winJob(pid: number, { killOnClose = false }: { killOnClose?: boolean } = {}): WinJob | null {
  if (process.platform !== "win32") return null;
  const k = jobCalls(); if (!k) return null;
  const job = k.sym.CreateJobObjectW(null, null); if (!job) return null;
  if (killOnClose) { const b = new Uint8Array(144); new DataView(b.buffer).setUint32(16, 0x2000 /* JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE */, true);
    if (!k.sym.SetInformationJobObject(job, 9 /* JobObjectExtendedLimitInformation */, k.ptr(b), b.length)) { k.sym.CloseHandle(job); return null; } }
  const h = k.sym.OpenProcess(0x0101 /* TERMINATE | SET_QUOTA */, 0, pid);
  if (!h || !k.sym.AssignProcessToJobObject(job, h)) { if (h) k.sym.CloseHandle(h); k.sym.CloseHandle(job); return null; }
  return {
    members(): number[] | null {   // JOBOBJECT_BASIC_PROCESS_ID_LIST: two DWORD counts, then ULONG_PTR ids
      const b = new Uint8Array(8 + 8 * 1024), v = new DataView(b.buffer);
      if (!k.sym.QueryInformationJobObject(job, 3, k.ptr(b), b.length, null)) return null;
      return Array.from({ length: v.getUint32(4, true) }, (_, i) => Number(v.getBigUint64(8 + 8 * i, true)));
    },
    kill() { k.sym.TerminateJobObject(job, 9); },
    close() { k.sym.CloseHandle(h); k.sym.CloseHandle(job); },
  };
}
/** Which Windows processes to kill for a suite started as `root`, deepest first, each by its own id (never `/T`). Windows
 *  reuses process ids: once the suite has `exited`, an id back in the table belongs to someone else, so nothing is killed; if
 *  the id is free, only its orphans are. */
export function winKillPlan(root: number, table: Row[], exited: boolean, self: number = process.pid): number[] {
  if (exited && table.some((r) => r.pid === root)) return [];
  // never ourselves or an ancestor: once the dead root's id is reused, a stale ParentProcessId can make the gate itself look like its orphan
  const byPid = new Map(table.map((r) => [r.pid, r])), mine = new Set<number>();
  for (let p: number | undefined = self; p !== undefined && !mine.has(p); p = byPid.get(p)?.ppid) mine.add(p);
  const kids = childrenOf(table, self);
  const depth = new Map<number, number>(), todo: [number, number][] = [[root, 0]];
  while (todo.length) { const [p, d] = todo.shift()!; for (const c of kids.get(p) ?? []) if (!depth.has(c) && c !== root && !mine.has(c)) { depth.set(c, d + 1); todo.push([c, d + 1]); } }
  const out = [...depth.entries()].sort((x, y) => y[1] - x[1]).map(([p]) => p);
  return exited || !table.some((r) => r.pid === root) ? out : [...out, root];
}
/** killSuite, without blocking: POSIX signals the group (a signal never blocks); Windows kills what winKillPlan finds,
 *  children first, each by its own id; only when the table doesn't answer, the still-running root's tree with taskkill /T. */
export async function killSuiteAsync(root: number, sig: NodeJS.Signals, platform: NodeJS.Platform = process.platform, { exited = false, query, ms, taskkill = (a: string[]) => outputOf("taskkill", a, 15_000) }: { exited?: boolean | (() => boolean); query?: () => Promise<string | null>; ms?: number; taskkill?: (args: string[]) => Promise<unknown> } = {}): Promise<void> {
  if (platform !== "win32") { try { process.kill(-root, sig); } catch { } return; }
  const table = await tableOrNull("win32", { query, ms }), gone = () => (typeof exited === "function" ? exited() : exited);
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
    for (const r of ids) try { process.kill(-r, "SIGKILL"); } catch { }
    const end = performance.now() + ms, nap = new Int32Array(new SharedArrayBuffer(4));
    let live: number[] | null = ids.length ? null : [], polls = 0;
    while (ids.length && performance.now() < end) {
      const t = (platform === "linux" ? procTable() : null) ?? psTable(Math.max(1, Math.ceil(end - performance.now()))); polls++;
      if (t) live = ids.filter((r) => suiteMembers(r, t, platform).length);
      if (live?.length === 0) return { left: 0, polls };
      Atomics.wait(nap, 0, 0, 10);   // synchronous on purpose: an "exit" handler has no event loop left, and the signal handlers call process.exit next
    }
    if (live?.length !== 0) console.error(live === null ? `[procgroup] the process table gave no answer in the ${ms} ms wait. Process groups ${ids.join(" ")} may still have members.`
      : `[procgroup] the ${ms} ms wait ran out. The last successful read found members in ${live.length} of ${ids.length} process groups: ${live.join(" ")}.`);
    return { left: live === null ? null : live.length, polls };
  }
  if (!ids.length) return;
  try { spawnSync("taskkill", [...ids.flatMap((p) => ["/PID", String(p)]), "/T", "/F"], { stdio: "ignore", windowsHide: true, timeout: ms }); } catch { }
}
/** At exit on POSIX, kill a non-group-leader child (`root`, spawned attached so it stays in the suite's process group)
 *  and every descendant found by ppid walk, waiting up to `ms` for all of them to finish exiting (non-zombie). Used by
 *  `reapAtExit` so Chromium GPU/storage helpers cannot outlive `child.kill('SIGKILL')` and recreate profile files. */
export function killTreeAtExit(root: number, platform: NodeJS.Platform = process.platform, ms = platform === "win32" ? 5000 : 2000): void {
  if (platform === "win32") { killSuiteAtExit(root, "win32", ms); return; }
  const end = performance.now() + ms, nap = new Int32Array(new SharedArrayBuffer(4));
  const readTable = () => {
    const left = Math.max(1, Math.ceil(end - performance.now()));
    return (platform === "linux" ? procTable() : null) ?? psTable(left);
  };
  const pids = new Set<number>([root]);
  // Pause root first (prevents respawning helpers), then freeze newly discovered descendants until stable (<= 4 passes)
  try { process.kill(root, "SIGSTOP"); } catch { /* gone */ }
  for (let pass = 0; pass < 4 && performance.now() < end; pass++) {
    const t = readTable();
    if (!t) break;
    let added = 0;
    for (const p of winKillPlan(root, t, false)) {
      if (!pids.has(p)) { pids.add(p); added++; try { process.kill(p, "SIGSTOP"); } catch { /* gone */ } }
    }
    if (!added) break;
  }
  for (const p of pids) try { process.kill(p, "SIGKILL"); } catch { /* gone */ }
  while (performance.now() < end) {
    const t = readTable();
    if (t) {
      const live = new Set(t.filter((r) => !r.zombie).map((r) => r.pid));
      if ([...pids].every((p) => !live.has(p))) return;
    }
    Atomics.wait(nap, 0, 0, 20);
  }
}
/** A child that isn't a group leader (spawned without `detached`): the child itself on POSIX, its whole tree on Windows,
 *  where a browser's or server's own children outlive a plain kill. Never blocks, and never aims at an exited child's id. */
export function killChild(p: { pid?: number; exitCode?: number | null; signalCode?: string | null; kill(): void } | null): void {
  if (!p || p.exitCode != null || p.signalCode != null) return;
  if (process.platform === "win32" && typeof p.pid === "number") void killSuiteAsync(p.pid, "SIGKILL", "win32", { exited: () => p.exitCode != null || p.signalCode != null });
  try { p.kill(); } catch { }
}
