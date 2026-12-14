// Shared scratch sequencer/browser ownership and failure evidence for benches.
import { existsSync, mkdtempSync, rmSync, appendFileSync, readFileSync, renameSync } from "node:fs";
import { tmpdir, loadavg, cpus } from "node:os";
import { isAbsolute, join, relative, resolve } from "node:path";
import { chromeArgs, findChrome, cdpOn, evaluateHeld, type Cdp } from "../gate/chrome.ts";
import { MOVER, TRACK } from "../../shared/mover.js";
import { idAliases } from "./idalias.ts";
import { tryUntil, until, WAIT_SCALE } from "../gate/wait.ts";
export { cdpOn, type Cdp };

export const ROOT = resolve(import.meta.dir, "..", "..");
/** A WorldAgent's tickEveryMs for walks at `speed` m/s, as fast as the authority's speed track allows with a fifth to
 *  spare (shared/protocol/authority/bodyverbs.js too-fast; each tick steps 100 ms of the body, mcpl/agent.ts TICK_MS). */
export const trackTicks = (speed: number = MOVER.walk.speed) => Math.ceil(100 * speed / (TRACK.speed * 0.8));
export const CHROME = findChrome() ?? "";
export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
export const bold = (s: string) => `\x1b[1m${s}\x1b[0m`;
export const dim = (s: string) => `\x1b[2m${s}\x1b[0m`;
/** Both streams, for assertions about the sequencer's reported refusals. */
export function readSequencerLog(scratch: string): string {
  return ["sequencer.log", "sequencer.stderr.log"].map(file => {
    try { return readFileSync(join(scratch, file), "utf8"); } catch { return ""; }
  }).join("\n");
}
// a random start in a 2,000-port window, so suites run side by side don't all probe the same first port (probe, release, bind is a race)
// Chromium refuses these as ERR_UNSAFE_PORT (net/base/port_util.cc kRestrictedPorts): a browser probe on 10080 never boots (windows-latest 10-29)
export const BROWSER_UNSAFE_PORTS = new Set([1, 7, 9, 11, 13, 15, 17, 19, 20, 21, 22, 23, 25, 37, 42, 43, 53, 69, 77, 79, 87, 95, 101, 102, 103, 104, 109, 110, 111,
  113, 115, 117, 119, 123, 135, 137, 139, 143, 161, 179, 389, 427, 465, 512, 513, 514, 515, 526, 530, 531, 532, 540, 548, 554, 556, 563, 587, 601, 636, 989, 990,
  993, 995, 1719, 1720, 1723, 2049, 3659, 4045, 4190, 5060, 5061, 6000, 6566, 6665, 6666, 6667, 6668, 6669, 6679, 6697, 10080]);
export const LIVE_PORTS = new Set([8968, 8970]);   // the live sequencers (client-check.ts header): never a scratch port
/** A port nothing listens on: the kernel's pick for port 0 on every interface, released for the caller to bind (a fetch probe called a slow listener free: version-route, #318). */
export function kernelPort(): number { const s = Bun.listen({ hostname: "0.0.0.0", port: 0, socket: { data() {} } }); const p = s.port; s.stop(true); return p; }
export function freePort(from: number, tries = 40, start = from + Math.floor(Math.random() * 2000)): number {
  for (let p = start; p < start + tries; p++) {
    if (BROWSER_UNSAFE_PORTS.has(p) || LIVE_PORTS.has(p)) continue;
    try { const s = Bun.serve({ port: p, hostname: "127.0.0.1", fetch: () => new Response("") }); s.stop(true); return p; }
    catch { /* occupied */ }
  }
  throw new Error(`no free port in ${start}..${start + tries}`);
}
const EADDRINUSE_RE = /EADDRINUSE|address already in use|port \d+ in use/i;
const MAX_LOG_BUF = 256 * 1024;
const appendBuf = (cur: string, chunk: string) => {
  const next = cur + chunk;
  return next.length > MAX_LOG_BUF ? next.slice(-MAX_LOG_BUF) : next;
};
const readOpt = (path: string) => { try { return readFileSync(path, "utf8"); } catch { return ""; } };

/** Bounded child teardown: SIGTERM, then SIGKILL after `graceMs`. */
export async function killChild(proc: Bun.Subprocess, graceMs = 2000): Promise<void> {
  try { proc.kill(); } catch { /* exited */ }
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      proc.exited,
      new Promise<void>((r) => {
        timer = setTimeout(() => { try { proc.kill("SIGKILL"); } catch { /* exited */ } r(); }, graceMs);
      }),
    ]);
  } finally { if (timer) clearTimeout(timer); }
}

export type OwnedChild = {
  port: number;
  proc: Bun.Subprocess;
  nonce: string;
  log: () => string;
  stderr: () => string;
  close: () => Promise<void>;
};

/** Spawn a Bun child on a free (or pinned) port with a fresh per-attempt nonce, poll `healthy(port, nonce, proc)`
 *  until it proves readiness, retry up to `attempts` times on port squatters or bind failures, register exit reaping,
 *  and return bounded teardown (`close()`). */
export async function ownedChild(opts: {
  entry: string;
  args?: string[];
  cwd?: string;
  env: (port: number, nonce: string) => Record<string, string | undefined>;
  healthy: (port: number, nonce: string, proc: Bun.Subprocess) => Promise<boolean | "taken" | Error>;
  attempts?: number;
  startMs?: number;
  name?: string;
  port?: number | (() => number);
  from?: number;
  logFiles?: (port: number, attempt: number) => { out: string; err: string };
  onLine?: (line: string) => void;
}): Promise<OwnedChild> {
  const attempts = opts.attempts ?? 3;
  const startMs = opts.startMs ?? 15_000;
  const label = opts.name ?? opts.entry;
  for (let attempt = 1; ; attempt++) {
    const port = typeof opts.port === "function" ? opts.port() : (attempt === 1 && opts.port ? opts.port : freePort(opts.from ?? 9300));
    const nonce = crypto.randomUUID();
    const files = opts.logFiles?.(port, attempt);
    const proc = ownChild(Bun.spawn([process.execPath, ...(opts.args ?? []), opts.entry], {
      cwd: opts.cwd ?? ROOT,
      env: opts.env(port, nonce),
      stdout: files && !opts.onLine ? Bun.file(files.out) : "pipe",
      stderr: files ? Bun.file(files.err) : "pipe",
    }));
    let outBuf = "", errBuf = "", lineBuf = "";
    const drain = (stream: ReadableStream<Uint8Array> | null, onChunk: (t: string) => void) => stream
      ? (async () => { const d = new TextDecoder(); for await (const c of stream) onChunk(d.decode(c, { stream: true })); const tail = d.decode(); if (tail) onChunk(tail); })().catch(() => {})
      : Promise.resolve();
    const outDone = (!files || opts.onLine)
      ? drain(proc.stdout as ReadableStream<Uint8Array>, (t) => {
          if (!files) outBuf = appendBuf(outBuf, t);
          if (files && opts.onLine) { try { appendFileSync(files.out, t); } catch { /* evidence only */ } }
          if (opts.onLine) { lineBuf += t; let nl; while ((nl = lineBuf.indexOf("\n")) >= 0) { opts.onLine(lineBuf.slice(0, nl)); lineBuf = lineBuf.slice(nl + 1); } }
        })
      : Promise.resolve();
    const errDone = !files
      ? drain(proc.stderr as ReadableStream<Uint8Array>, (t) => { errBuf = appendBuf(errBuf, t); })
      : Promise.resolve();
    const readErr = () => (files ? readOpt(files.err) : errBuf);
    const readLog = () => (files ? readOpt(files.out) + readOpt(files.err) : outBuf + errBuf);
    const close = async () => { await killChild(proc); children.delete(proc); };
    let taken = false;
    let fatal: Error | null = null;
    const up = await tryUntil(`${label} on :${port} is healthy`, async () => {
      if (proc.exitCode != null) {
        await Promise.race([Promise.all([proc.exited, errDone, outDone]), sleep(150)]);
        if (EADDRINUSE_RE.test(readErr())) taken = true;
        return true;
      }
      const state = await opts.healthy(port, nonce, proc);
      if (state === "taken") return (taken = true);
      if (state instanceof Error) { fatal = state; return true; }
      return state;
    }, { ms: startMs, step: 150 });
    if (taken) {
      await close();
      if (attempt < attempts) continue;
      throw Object.assign(new Error(`another listener held each of ${attempts} ports in turn (${label}), the last ${port}`), { port, proc, nonce, squatted: true });
    }
    if (fatal) {
      await close();
      throw Object.assign(fatal, { port, proc, nonce });
    }
    if (!up || proc.exitCode != null) {
      await close();
      const tail = readErr().trim().slice(-600);
      const why = proc.exitCode != null ? `${label} exited ${proc.exitCode} before readiness` : `${label} never came up on :${port}`;
      throw Object.assign(new Error(tail ? `${why}\n${tail}` : why), { port, proc, nonce });
    }
    return { port, proc, nonce, log: readLog, stderr: readErr, close };
  }
}

/** Starts a scratch `bun [args] server/server.ts` (from `cwd`, default this checkout) on a free port. The env given is the
 *  whole environment; PORT and scratchState's OPT_DIR and RELAY_STATE_DIR are added to it. Logs go to <logDir>/<tag or srv-<port>>.log(.err), a retry's to <tag>-<attempt>.log. The promise resolves when
 *  this child answers `probe` with 200. It resolves with `dead` when the child exits or never answers (killing a timed-out
 *  live child). Another process may take the port before the child binds it. Then the child is stopped and a fresh port is
 *  tried, at most twice; after that it throws. */
export async function startServer(env: Record<string, string | undefined>, logDir: string,
  opts: { from?: number; probe?: string; ms?: number; cwd?: string; args?: string[]; tag?: string } = {}) {
  const probe = opts.probe ?? "/version";
  let log = "";
  try {
    const c = await ownedChild({
      entry: "server/server.ts",
      args: opts.args,
      cwd: opts.cwd,
      from: opts.from ?? 9300,
      startMs: opts.ms ?? 76_000,
      name: "server",
      logFiles: (port, attempt) => {
        const stem = opts.tag ? (attempt > 1 ? `${opts.tag}-${attempt}` : opts.tag) : `srv-${port}`;
        log = join(logDir, `${stem}.log`);
        return { out: log, err: log + ".err" };
      },
      env: (port, nonce) => ({ ...env, ...scratchState(env.OPT_DIR, env.RELAY_STATE_DIR), PORT: String(port), BENCH_NONCE: nonce }),
      healthy: async (port, nonce) => {
        const health = await (await fetch(`http://127.0.0.1:${port}/health`, { signal: AbortSignal.timeout(800) })).text();
        let h: { nonce?: string } | null = null; try { h = JSON.parse(health); } catch {}
        if (h?.nonce !== nonce) return "taken";
        return (await fetch(`http://127.0.0.1:${port}${probe}`, { signal: AbortSignal.timeout(800) })).ok;
      },
    });
    return { port: c.port, proc: c.proc, log, dead: false, close: c.close };
  } catch (e: any) {
    if (e?.squatted || !e?.proc) throw e;
    return { port: e.port, proc: e.proc, log, dead: true, close: async () => {} };
  }
}

/** Starts a scratch `bun [args] mcpl/net-server.ts` (from `cwd`, default this checkout) on a free port. The env given is
 *  the whole environment; MCPL_PORT, MCPL_INSTANCE_NONCE (unless provided), and MCPL_STATE (unless provided) are added.
 *  Logs go to `<logDir>/<tag or door-<port>>.log(.err)`. Resolves once `/healthz` answers `ok <nonce>`, killing a timed-out
 *  live child. If another listener holds the port before this child binds it, the child is stopped and a fresh port is tried,
 *  at most twice. */
export async function startDoor(
  env: Record<string, string | undefined>,
  logDir: string,
  opts: { from?: number; ms?: number; cwd?: string; args?: string[]; tag?: string } = {},
) {
  let log = "", stem = "";
  const fixedNonce = env.MCPL_INSTANCE_NONCE;
  try {
    const c = await ownedChild({
      entry: "mcpl/net-server.ts",
      args: opts.args,
      cwd: opts.cwd,
      from: opts.from ?? 9800,
      startMs: opts.ms ?? 20_000,
      name: "door",
      logFiles: (port, attempt) => {
        stem = opts.tag ? (attempt > 1 ? `${opts.tag}-${attempt}` : opts.tag) : `door-${port}`;
        log = join(logDir, `${stem}.log`);
        return { out: log, err: log + ".err" };
      },
      env: (port, nonce) => ({
        ...env,
        MCPL_PORT: String(port),
        MCPL_INSTANCE_NONCE: fixedNonce || nonce,
        MCPL_STATE: env.MCPL_STATE ?? join(logDir, `${stem}-state.json`),
      }),
      healthy: async (port, nonce) => {
        const res = await fetch(`http://127.0.0.1:${port}/healthz`, { signal: AbortSignal.timeout(800) });
        const text = (await res.text()).trim();
        if (text !== `ok ${fixedNonce || nonce}`) return "taken";
        return res.ok;
      },
    });
    return { port: c.port, proc: c.proc, log, nonce: fixedNonce || c.nonce, dead: false, close: c.close };
  } catch (e: any) {
    if (e?.squatted || !e?.proc) throw e;
    return { port: e.port, proc: e.proc, log, nonce: fixedNonce || e.nonce, dead: true, close: async () => {} };
  }
}

/** Where a test's server children keep their writable state, as env: OPT_DIR (the asset store, its variants and markers,
 *  thumbs, the relay incarnation) and RELAY_STATE_DIR, which always follows it. Never the checkout's assets/opt (the
 *  server's default), and never a directory merely inherited from the shell, which may be a live server's:
 *  - `opt`, when the caller names a store of its own (one that isn't just the inherited OPT_DIR passed back), is used;
 *  - an inherited OPT_DIR is kept only inside this run's gate scratch (PROTOCOL_SCRATCH): the gate gives each suite its own,
 *    seeded with the prop fixtures;
 *  - otherwise one store per test process, shared by every child it starts (a restarted server finds its store). It is
 *    made under PROTOCOL_SCRATCH when there is one (the gate removes that after ending the suite's processes), else in the
 *    temp dir, removed at exit once the children registered with ownChild are killed.
 *  RELAY_STATE_DIR follows OPT_DIR unless the caller names its own (`relay`, again not just the inherited one handed back).
 *  Spread it where a child's env names its OPT_DIR, in place of OPT_DIR itself. */
let stateDir: string | undefined;
const children = new Set<{ kill(signal?: number | NodeJS.Signals): unknown }>();
let exitReapArmed = false;
/** Register a child to be killed on process exit (and before shared scratch-store removal). Returns the child. */
export function ownChild<T extends { kill(signal?: number | NodeJS.Signals): unknown }>(child: T): T {
  children.add(child);
  if (!exitReapArmed) {
    exitReapArmed = true;
    process.on("exit", () => { for (const c of children) try { c.kill("SIGKILL"); } catch { /* gone */ } });
  }
  return child;
}
const inGateScratch = (dir: string) => {
  const gate = process.env.PROTOCOL_SCRATCH; if (!gate) return false;
  const rel = relative(resolve(gate), resolve(dir));
  return rel !== "" && !rel.startsWith("..") && !isAbsolute(rel);
};
export function scratchState(opt?: string, relay?: string): { OPT_DIR: string; RELAY_STATE_DIR: string } {
  const inherited = process.env.OPT_DIR;
  let OPT_DIR = opt && opt !== inherited ? opt : inherited && inGateScratch(inherited) ? inherited : stateDir;
  if (!OPT_DIR) {
    const d = OPT_DIR = stateDir = mkdtempSync(join(process.env.PROTOCOL_SCRATCH || tmpdir(), "eido-opt-"));
    if (!process.env.PROTOCOL_SCRATCH) process.on("exit", () => {
      for (const c of children) try { c.kill("SIGKILL"); } catch { /* gone */ }
      if (!process.env.PROTOCOL_KEEP) try { rmSync(d, { recursive: true, force: true }); } catch { /* best effort */ }
    });
  }
  return { OPT_DIR, RELAY_STATE_DIR: relay && relay !== process.env.RELAY_STATE_DIR ? relay : OPT_DIR };
}

/** Found worlds in a scratch WORLDS_DIR before a server serves it. The server never founds a world on join (RFC-005
 *  §3.2.7, security review 10-06 H3: a name with no world behind it is refused), so a test that joins one founds it
 *  first, the way an operator does: `bun tools/world.ts found <name> --owner <who>`. `owner` is the name the owner
 *  joins with (on a TRUST_NAMES=1 server that typed name IS the founder's account local:<name>). */
export function foundWorlds(worldsDir: string, names: string[], owner = "owner", optDir?: string) {
  for (const name of names) {
    const r = Bun.spawnSync([process.execPath, join(ROOT, "tools/world.ts"), "found", name, "--owner", owner], {
      cwd: ROOT, env: { ...process.env, ...scratchState(optDir), WORLDS_DIR: worldsDir, BUN_RUNTIME_TRANSPILER_CACHE_PATH: "0" } });   // tools/world.ts loads config.ts, which makes OPT_DIR
    if (r.exitCode !== 0) throw new Error(`founding "${name}" in ${worldsDir} failed: ${r.stdout.toString()}${r.stderr.toString()}`);
  }
}

/** The chat lines in a socket's received messages: `say` entries of the `log` stream (actors are opaque ids; the
 *  stream's `names` and the snapshot's `names` say who they are). {seq, actor (display name), by (id), text, body}. */
export function saysIn(msgs: any[]) {
  const names: Record<string, string> = {};
  const out: { seq: number; actor: string; by: string; text: string; body: any }[] = [];
  for (const m of msgs) {
    if (m?.type === "snapshot" && m.names) Object.assign(names, m.names);
    if (m?.type !== "log") continue;
    if (m.names) Object.assign(names, m.names);
    (m.entries ?? []).forEach((e: any, i: number) => {
      if (e?.kind === "say") out.push({ seq: m.from + i, actor: names[e.actor] ?? String(e.actor), by: String(e.actor), text: String(e.body?.text ?? ""), body: e.body ?? {} });
    });
  }
  return out;
}

/** Requests over a raw world socket: {type: "request", id, verb, args} → the reply (server/requestwire.ts), with the
 *  suite's names as placeholders and minted ids (idalias.ts). `ids.of(name)` reads a name as its id; ms: give up (null). */
export function requester(ws: WebSocket, ms = 8000) {
  const ids = idAliases(), waiting = new Map<string, (r: any) => void>(); let n = 0;
  ws.addEventListener("message", (ev: MessageEvent) => { let m: any; try { m = JSON.parse(String(ev.data)); } catch { return; }
    if (m?.type === "reply" && waiting.has(m.id)) { const done = waiting.get(m.id)!; waiting.delete(m.id); done(ids.back(m.reply)); } });
  return { ids, request(verb: string, args: any = {}): Promise<any> {
    const id = `rq${++n}`; ws.send(JSON.stringify({ type: "request", id, verb, args: ids.out(verb, args) }));
    return new Promise((res) => { waiting.set(id, res); setTimeout(() => { if (waiting.delete(id)) res(null); }, ms); }); } };
}

let failedChecks = 0;
// Headless Chromes that are NOT this process's descendants: another suite's or an agent's browser sharing the box.
// The tally line counts them, so a red under load can be read as load without a solo re-run.
function foreignHeadless(): number {
  try {
    const out = Bun.spawnSync(["ps", "-eo", "pid,ppid,args"]).stdout.toString();
    // String.split with a limit TRUNCATES (the third piece is one word, not "the rest"): parse pid/ppid and keep the whole command
    const rows = out.split("\n").slice(1).map((l) => /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(l)).filter((m): m is RegExpExecArray => !!m).map((m) => [m[1], m[2], m[3]] as [string, string, string]);
    const parent = new Map(rows.map(([pid, ppid]) => [Number(pid), Number(ppid)]));
    const mine = (pid: number) => { for (let p = pid, i = 0; p > 1 && i < 64; p = parent.get(p) ?? 0, i++) if (p === process.pid) return true; return false; };
    return rows.filter(([pid, , args]) => /chrom(e|ium).*--headless/.test(args) && !/--type=/.test(args) && !mine(Number(pid))).length;   // browsers, not their renderer/gpu children
  } catch { return -1; }
}
export function mkCheck() {
  const t = { passed: 0, failed: 0, nas: 0, load0: loadavg()[0], foreign0: foreignHeadless(), note: () => "" };
  const check = (name: string, ok: boolean, detail = "") => {
    console.log(`  ${ok ? "\x1b[32m✓\x1b[0m" : "\x1b[31m✗\x1b[0m"} ${name}${detail ? dim(`  ${detail}`) : ""}`);
    if (ok) t.passed++; else { t.failed++; failedChecks++; }
  };
  // "· load 1.2→9.4 (16 cores) · 2 foreign headless chromes" — the box's state at start→end, so a red can be read as load without a re-run
  t.note = () => { const l1 = loadavg()[0], f1 = foreignHeadless(), cores = cpus().length, hot = Math.max(t.load0, l1) > cores || Math.max(t.foreign0, f1) > 0;
    return ` · load ${t.load0.toFixed(1)}→${l1.toFixed(1)} (${cores} cores) · ${Math.max(t.foreign0, f1)} foreign headless chrome${Math.max(t.foreign0, f1) === 1 ? "" : "s"}${hot ? " · UNDER LOAD: a red here may be timing" : ""}`; };
  // a check that can't apply on this host: printed and counted as not applicable, never as a pass (as suite.ts's na)
  const na = (name: string, why: string) => { t.nas++; console.log(`  n/a ${name}${dim(`  ${why}`)}`); };
  return { check, na, tally: t };
}

type ScratchOptions = {
  serverEnv?: Record<string, string>;
  portFrom?: number;
  // Tests may seed a log before boot or instrument asset I/O in the child.
  prepare?: (scratch: string, port: number) => void | Promise<void>;
  preload?: string;
  /** worlds to found before boot (joining never founds one); `owner` founds them (default "owner"). */
  worlds?: string[];
  owner?: string;
  /** each stdout line as it is written (a file sink is block-buffered by the child: a live log read needs the pipe) */
  onLine?: (line: string) => void;
};

/** Own the child and prove its identity before opening any product door. */
export async function scratchSequencer(name: string, opts: ScratchOptions = {}) {
  // under the gate's per-suite dir when there is one: on Windows tmpdir() is TEMP, which run.ts leaves alone (setting it hung
  // suites, 10-23), so a failure's [bench] logs would land where CI never uploads them
  const SCRATCH = mkdtempSync(join(process.env.PROTOCOL_SCRATCH || tmpdir(), `ew-${name}-`));
  const procs: Bun.Subprocess[] = [];
  let cleaned = false, announced = false;
  const record = (file: string, value: unknown) => {
    try { appendFileSync(join(SCRATCH, file), JSON.stringify(value) + "\n"); } catch { /* retain whatever was already written */ }
  };
  const evidence = () => {
    if (announced) return; announced = true;
    console.error(`[bench] failure diagnostics retained at ${SCRATCH}`);
    for (const file of ["sequencer.log", "sequencer.stderr.log", "browser.stderr.log", "browser.events.jsonl", "failure.jsonl"]) {
      try {
        const tail = readFileSync(join(SCRATCH, file), "utf8").trim().split("\n").slice(-12)
          .map(line => line.length > 1000 ? line.slice(0, 1000) + "…" : line).join("\n");
        if (tail) console.error(`[bench] ${file} (preview; full file retained):\n${tail}`);
      } catch { /* child may not have started */ }
    }
  };
  const reap = () => { for (const p of procs) { try { p.kill(); } catch { /* exited */ } } };
  async function cleanup(code = Number(process.exitCode ?? 0) || (failedChecks ? 1 : 0)) {
    if (cleaned) return; cleaned = true;
    await Promise.all(procs.map((p) => { children.delete(p); return killChild(p); }));
    if (code) evidence();
    else if (!process.env.PROTOCOL_KEEP) { try { rmSync(SCRATCH, { recursive: true, force: true, maxRetries: 3 }); } catch { /* best effort */ } }   // KEEP keeps a passing run's logs too
  }
  async function die(code: number, ...lines: string[]): Promise<never> {
    for (const l of lines) console.error(l);
    record("failure.jsonl", { code, lines });
    await cleanup(code);
    process.exit(code);
  }
  process.on("exit", (code) => {
    reap();
    if (!cleaned && code) evidence();
  });
  process.once("uncaughtException", (err) => { void die(1, err.stack ?? String(err)); });
  process.once("unhandledRejection", (err) => { void die(1, err instanceof Error ? err.stack ?? String(err) : String(err)); });
  for (const sig of ["SIGINT", "SIGTERM"] as const) process.once(sig, () => { void die(130, `interrupted: ${sig}`); });
  const track = (p: Bun.Subprocess) => { procs.push(p); return p; };
  await opts.prepare?.(SCRATCH, opts.portFrom ?? 8950);
  if (opts.worlds?.length) foundWorlds(join(SCRATCH, "worlds"), opts.worlds, opts.owner);
  const EIDOVERSE_DIR = opts.serverEnv?.EIDOVERSE_DIR ?? process.env.EIDOVERSE_DIR ?? join(ROOT, "..", "eidoverse-video");
  const child = await ownedChild({
    entry: join(ROOT, "server", "server.ts"),
    args: opts.preload ? ["--preload", opts.preload] : [],
    from: opts.portFrom ?? 8950,
    startMs: 25_000,
    name: "sequencer",
    onLine: opts.onLine,
    logFiles: (_port, attempt) => {
      if (attempt > 1) {
        for (const f of ["sequencer.log", "sequencer.stderr.log"]) {
          try { renameSync(join(SCRATCH, f), join(SCRATCH, `attempt${attempt - 1}.${f}`)); } catch { /* never written */ }
        }
      }
      return { out: join(SCRATCH, "sequencer.log"), err: join(SCRATCH, "sequencer.stderr.log") };
    },
    env: (port, nonce) => ({
      ...process.env, JOIN_TOKEN: "", EIDOVERSE_DIR, ...scratchState(), ...opts.serverEnv,   // never the checkout's assets/opt, nor an inherited live one (scratchState)
      PORT: String(port), WORLDS_DIR: join(SCRATCH, "worlds"), RELAY_STATE_DIR: SCRATCH, BENCH_NONCE: nonce,
    }),
    healthy: async (port, nonce, proc) => {
      const r = await fetch(`http://127.0.0.1:${port}/health`, { signal: AbortSignal.timeout(1000) });
      if (!r.ok) return false;
      const j = await r.json() as { nonce?: string; pid?: number };
      if (j.nonce === nonce) return true;
      if (j.pid !== proc.pid) return "taken";
      return new Error(`:${port} answered with another sequencer's nonce`);   // our own child, wrong identity: a real bug
    },
  }).catch((e) => die(2, e instanceof Error ? e.message : String(e)));
  const PORT = child.port, BASE = `http://127.0.0.1:${PORT}`, NONCE = child.nonce, seq = track(child.proc);
  return { PORT, BASE, SCRATCH, NONCE, EIDOVERSE_DIR, seq, track, record, cleanup, die, sleep };
}

export async function scratchBench(name: string, opts: ScratchOptions & { headed?: boolean; cspExpected?: boolean } = {}) {
  const run = await scratchSequencer(name, opts);
  const { PORT, SCRATCH, NONCE, track, record, die } = run;
  if (!CHROME || !existsSync(CHROME)) await die(2, CHROME ? `no browser at ${CHROME}` : "no Chromium found (set CHROME=/path/to/chrome)");
  const DEBUG_PORT = freePort(PORT + 1000);
  const pageURL = `${run.BASE}/health?bench=${NONCE}`;
  const browser = track(Bun.spawn([
    CHROME, ...chromeArgs({ headed: opts.headed, port: DEBUG_PORT, profile: join(SCRATCH, "profile"), extra: ["--window-size=1280,800", "--enable-unsafe-webgpu"] }), pageURL,
  ], { stdout: Bun.file(join(SCRATCH, "browser.log")), stderr: Bun.file(join(SCRATCH, "browser.stderr.log")) }));
  let target: any = null;
  for (let i = 0; i < 120 && !target; i++) {
    if (browser.exitCode !== null) await die(2, `browser exited ${browser.exitCode} before readiness`);
    try {
      const list = await (await fetch(`http://127.0.0.1:${DEBUG_PORT}/json/list`, { signal: AbortSignal.timeout(1000) })).json();
      target = list.find((t: any) => t.type === "page" && t.url === pageURL);
    } catch { /* not listening yet */ }
    if (!target) await sleep(150);
  }
  if (!target) {
    // the first lines say why a browser died; a crash's stack frames and registers don't
    let err = ""; try { err = readFileSync(join(SCRATCH, "browser.stderr.log"), "utf8").trim().split("\n").filter((l) => !/^\s*(#\d+ 0x|r\d+:|[a-z]{2,3}: )/.test(l)).slice(0, 8).join(" | "); } catch {}
    await die(2, `no owned page target on :${DEBUG_PORT}${err ? ` (browser said: ${err.slice(0, 900)})` : " (browser printed nothing)"}`);
  }
  const cws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((res, rej) => { cws.onopen = res as any; cws.onerror = rej as any; });
  // Every page this bench drives runs under the server's Content-Security-Policy (server/csp.ts). A violation is the
  // client trying something the policy refuses (an inline handler, a host connect-src doesn't name) — a feature that
  // silently stopped working, so every probe on this bench is a CSP regression test: any violation fails the run at
  // cleanup, unless the probe causes them on purpose (cspExpected). A probe that launches its own browser
  // (probe-harness.mjs launchBrowser) gets no such check.
  const cspViolations: string[] = [];
  cws.addEventListener("message", (ev) => {
    const m = JSON.parse(String(ev.data));
    if (["Runtime.consoleAPICalled", "Runtime.exceptionThrown", "Log.entryAdded", "Network.loadingFailed",
      // what can stall a navigation: a dialog (alert, beforeunload), a crashed renderer, the navigations themselves
      "Page.javascriptDialogOpening", "Inspector.targetCrashed", "Page.frameRequestedNavigation", "Page.frameStartedNavigating", "Page.frameNavigated", "Page.loadEventFired"].includes(m.method)) record("browser.events.jsonl", m);
    if (m.method === "Log.entryAdded" && /Content Security Policy/i.test(String(m.params?.entry?.text ?? ""))) cspViolations.push(String(m.params.entry.text).slice(0, 300));
  });
  const cdp = cdpOn(cws);
  await Promise.all([cdp.send("Runtime.enable"), cdp.send("Page.enable"), cdp.send("Log.enable"), cdp.send("Network.enable")]);
  // EIDO_CPU_THROTTLE=<n>: slow only the page n times (Chrome's own CPU throttle), so a slow CI runner's page can be
  // reproduced on a fast host without starving the server or the runner too
  const throttle = Number(process.env.EIDO_CPU_THROTTLE);
  if (throttle > 1) await cdp.send("Emulation.setCPUThrottlingRate", { rate: throttle });
  // THE SKY GUARD, before any module reads localStorage: a cloudy sky bakes on the CPU in headless Chromium and has
  // frozen the host (out of memory). Every page this browser loads from here on starts clouds-off.
  await cdp.send("Page.addScriptToEvaluateOnNewDocument", { source: "try { localStorage.setItem('ew-cloud-quality', 'off'); } catch {}" });
  // THE GPU GUARD: headless Chrome can't present WebGPU, so it destroys the device ~1 s into every page. The client's
  // recovery (client/lib/render/gpulost.js) answers a browser-destroyed device with a reload, which would yank the page out
  // from under a probe mid-check. Seed one recent loss so the rule "a second loss inside 2 min doesn't reload" applies:
  // the renderer stops (no leak), the page stays, and DOM/state probes run as before. Recovery itself is
  // gpulost-test.mjs (pure), which doesn't load this.
  await cdp.send("Page.addScriptToEvaluateOnNewDocument", { source: "try { if (!sessionStorage.getItem('ew-gpu-lost')) sessionStorage.setItem('ew-gpu-lost', JSON.stringify([Date.now()])); } catch {}" });
  // The owned page's first load may still be in flight when its target appears (in three instrumented runs its request
  // reached the server 2–33 ms before a probe's first evaluate). An evaluate before the commit runs in the initial blank document, which the commit then
  // replaces: a timer set there never fires, and an evaluate during it finds no context ("Cannot find default execution
  // context"). harness-test's sentinel rows lost theirs this way under load. The page is handed over once it has loaded.
  // Each poll gets 2 s, scaled like the wait (a hung evaluate fails that poll, not 60 s of CDP_CALL_MS), so the wait ends
  // within one poll of its 20 s; past it the last poll's error is said (a closed connection is named as one, not as a page
  // that never loaded).
  const POLL_MS = Math.round(2000 * WAIT_SCALE);
  let seen = "nothing yet";   // what the last poll saw, so a wait that runs out says it
  const pagePoll = () => new Promise<boolean>((res, no) => { const t = setTimeout(() => no(new Error(`Runtime.evaluate: no answer in ${POLL_MS} ms`)), POLL_MS);
    cdp.send<any>("Runtime.evaluate", { expression: `[location.href, document.readyState]`, returnByValue: true, timeout: POLL_MS })
      .then((r) => { const v = r?.result?.value; seen = r?.exceptionDetails ? `an exception: ${r.exceptionDetails.text}` : `href ${v?.[0]}, readyState ${v?.[1]}`;
        res(Array.isArray(v) && v[0] === pageURL && v[1] === "complete"); }, no).finally(() => clearTimeout(t)); });
  try { await until("the owned page has loaded", pagePoll, { ms: 20_000 }); }
  catch (e) { await die(2, `the owned page (${pageURL}) never finished loading: ${(e as Error).message}; the last poll saw ${seen}`); }
  const evalJson = async (expr: string) => {
    const r = await evaluateHeld(cdp.send, { expression: expr });
    if (r.exceptionDetails) {
      record("browser.events.jsonl", { method: "Runtime.evaluate.exception", params: r.exceptionDetails });
      throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
    }
    return r?.result?.value;
  };
  const cleanup = async (code?: number) => {
    if (cspViolations.length && !opts.cspExpected) {
      console.log(`  \x1b[31m✗\x1b[0m FAIL the page broke its Content-Security-Policy ${cspViolations.length}× (server/csp.ts): ${[...new Set(cspViolations)].slice(0, 4).join(" | ")}`);
      await run.cleanup(1);
      process.exit(1);   // the probes exit with their own tally after cleanup; a broken policy outranks it
    }
    return run.cleanup(code);
  };
  return { ...run, cleanup, browser, cws, cdp, evalJson, cspViolations };
}

/** Init-script source that captures both page `error` and `unhandledrejection` events into `window.__errs`. */
export const ERROR_SEED =
  "window.__errs = []; addEventListener('error', (e) => __errs.push('error: ' + e.message)); addEventListener('unhandledrejection', (e) => __errs.push('rejection: ' + (e.reason?.message ?? e.reason)));";

const addedScripts = new WeakMap<Cdp, Set<string>>();

/** Register `ERROR_SEED` and any extra `init` script (each once per `(cdp, source)`), navigate to `url`, wait via `tryUntil`
 *  for `document.querySelectorAll('.sec').length >= 4`, and optionally pass clicks through `#splash`. Returns the section count. */
export async function bootClientPage(
  cdp: Cdp,
  evalJson: (expr: string) => Promise<any>,
  url: string,
  { splashBypass = true, ms = 80_000, init, seed = ERROR_SEED }: { splashBypass?: boolean; ms?: number; init?: string; seed?: string | false } = {},
): Promise<number> {
  let seen = addedScripts.get(cdp);
  if (!seen) addedScripts.set(cdp, (seen = new Set()));
  for (const source of [seed || null, init || null]) {
    if (source && !seen.has(source)) {
      await cdp.send("Page.addScriptToEvaluateOnNewDocument", { source });
      seen.add(source);
    }
  }
  await cdp.send("Page.navigate", { url });
  const count = async () => (await evalJson(`document.querySelectorAll('.sec').length`).catch(() => 0)) ?? 0;
  const secs = (await tryUntil("the client's sections", async () => { const n = await count(); return n >= 4 ? n : null; }, { ms, step: 250 })) ?? (await count());
  if (splashBypass && secs >= 4) {
    await evalJson(`(() => { const s = document.querySelector('#splash'); if (s) s.style.pointerEvents = 'none'; return true; })()`);
  }
  return secs;
}

/** The old authoring words a test written against main used on an agent (`a.verb("spawn", …)`), as the authority
 *  requests the protocol speaks (every world write is a door request; the agent has no raw verbs). Merging the stack
 *  (#235/#236/#239/#241, 10-15) brought tests in that author their scenes this way; this keeps their scenes as they
 *  wrote them. spawn's scale and collide become the transform's scale and the collider component; comp is a set;
 *  mount of the agent itself is the attach tool's path (presence), of a thing a parent set; light is a light thing. */
/** A scene's name for a thing (legacyVerb's spawn) → the id the authority minted for it. */
export const sceneId = (a: any, n: string): string => a?.__sceneIds?.get(n) ?? n;
export async function legacyVerb(a: any, v: string, x: any): Promise<any> {
  if (x?.id === undefined && (v === "spawn" || v === "light")) x = { ...x };
  const { qFromYaw } = await import("../../shared/rot.js");
  const tf = (o: any) => ({ ...(o.pos ? { pos: o.pos } : {}), ...(typeof o.yaw === "number" ? { q: qFromYaw(o.yaw) } : {}),
    ...(typeof o.scale === "number" ? { scale: [o.scale, o.scale, o.scale] } : {}) });
  // R 10-17: a writer never chooses an id. A scene's name for a thing becomes a placeholder ('$tower') the authority mints an id
  // for, and the thing's label (tools take a label as they take an id); later words map the name to the minted id
  const ids: Map<string, string> = (a.__sceneIds ??= new Map());
  const id = (n: any) => (typeof n === "string" ? ids.get(n) ?? n : n);
  const made = (r: any, n: string) => { const m = r?.ids?.[`$${n}`]; if (m) ids.set(n, m); return r; };
  const ph = (n: string) => `$${String(n).replace(/[^A-Za-z0-9_-]+/g, "-")}`;
  switch (v) {
    case "spawn": return made(await a.request("create", { ...(x.id ? { id: ph(x.id) } : {}), model: x.lib, components: { transform: tf(x), ...(x.id ? { label: String(x.id) } : {}), ...(x.collide ? { collider: { shape: x.collide } } : {}) } }), ph(x.id).slice(1));
    case "place": return a.request("set", { id: id(x.id), component: "transform", value: tf(x), merge: true });
    case "remove": return a.request("delete", { id: id(x.id) });
    case "comp": return x.data == null ? a.request("delete", { id: id(x.id), component: x.type }) : a.request("set", { id: id(x.id), component: x.type, value: x.data });
    case "light": return made(await a.request("create", { ...(x.id ? { id: ph(x.id) } : {}), components: { transform: tf(x), ...(x.id ? { label: String(x.id) } : {}), light: { ...(x.intensity != null ? { intensity: x.intensity } : {}), ...(x.color != null ? { color: x.color } : {}), ...(x.range != null ? { range: x.range } : {}) } } }), ph(x.id).slice(1));
    case "mount": {
      if (x.id === a.name) { const { handleTool } = await import("../../mcpl/tools.ts"); return handleTool({ agent: a } as any, "attach", { to: id(x.to), ...(x.slot ? { socket: x.slot } : {}) }); }
      return a.request("set", { id: id(x.id), component: "parent", value: { to: id(x.to) } });
    }
    default: throw new Error(`legacyVerb: no protocol request for '${v}'`);
  }
}
