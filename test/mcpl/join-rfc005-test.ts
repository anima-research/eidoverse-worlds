// In-session world travel — integration test for the `travel` tool lane.
// Starts its own world + MCPL door on VERIFIED-FREE ports with a temp tokens
// file and a temp state file, then covers: join policy (denied / granted /
// listed-but-outside), founding vs joining, dial-time ?world=, epoch across
// transitions, host prepare/commit refusal, per-world door state, the
// plain-MCP lane, and travel while the world server is down (refused before
// detaching; a failure after detach is not staged).
//
// The harness owns its ports, its state and its children: readiness proves each responder is the child this run
// spawned (a per-run nonce, plus OS port ownership on Linux), and the door's state goes to a temp file, never the
// repository's mcpl/state.json. A green row then means the code under test did it.
import { fileURLToPath } from "node:url";
import { mkdtempSync, mkdirSync, writeFileSync, existsSync, rmSync, statSync, readFileSync, renameSync, cpSync, watch } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createTestWorlds, scratchState, startMcpl, startServer } from "../harness/harness.ts";
import { suite } from "../gate/suite.ts";
import { until, tryUntil, pause } from "../gate/wait.ts";
import { helloOf } from "../../shared/protocol/hello.js";
import WsClient from "ws";

const runDir = mkdtempSync(join(tmpdir(), "eido-join-"));
const worldsDir = join(runDir, "worlds");
const logDir = join(runDir, "logs");
mkdirSync(worldsDir, { recursive: true });
mkdirSync(logDir, { recursive: true });
const tokensPath = join(runDir, "tokens.json");
// the worlds an agent may join exist before the run (joining never founds one; a world is founded by its operator)
createTestWorlds(worldsDir, ["commons", "annex"]);
// a unique legacy uppercase world: still listed and reachable via travel
createTestWorlds(worldsDir, ["sunflower-legacy-tmp"]);
renameSync(join(worldsDir, "sunflower-legacy-tmp"), join(worldsDir, "SunFlower-1"));
// detect case-sensitivity BEFORE seeding the Linux collision pair so macOS/Windows don't get an extra world
const hasCasePair = !existsSync(join(worldsDir, "sunflower-1"));
if (hasCasePair) {
  createTestWorlds(worldsDir, ["lampfall"]);
  cpSync(join(worldsDir, "lampfall"), join(worldsDir, "Lampfall"), { recursive: true });
}
// a world the roamer agent owns, for THE WORLD DECIDES below (its owner closes and opens it)
createTestWorlds(worldsDir, ["keep"], "agent:token:roamer");
// an old-format world (rehearsal): Roamer owns it, for held-session and 1013 rows
mkdirSync(join(worldsDir, "rehearsal"), { recursive: true });
writeFileSync(join(worldsDir, "rehearsal", "log.jsonl"), [
  { seq: 0, ts: 1_700_000_000_000, actor: "world", verb: "grant", args: { id: "Roamer", role: "owner", sub: "agent:token:roamer" } },
].map((e) => JSON.stringify(e)).join("\n") + "\n");
// The door's durable state lives with this run's scratch and dies with it.
const statePath = join(runDir, "state.json");
// Repository state must be untouched by a run. Snapshot before, compare after.
const REPO_STATE = fileURLToPath(new URL("../../mcpl/state.json", import.meta.url));
const repoStateBefore = existsSync(REPO_STATE)
  ? { exists: true, mtimeMs: statSync(REPO_STATE).mtimeMs, size: statSync(REPO_STATE).size }
  : { exists: false, mtimeMs: 0, size: 0 };
// A credential can only NARROW where its agent goes (docs/decisions/WORLD-ACCESS.md):
// `worlds` keeps it to a list, `create: false` stops it founding, and a
// credential with neither goes wherever the worlds themselves let it.
writeFileSync(tokensPath, JSON.stringify({
  "bound-token":   { id: "bound",   name: "Bound",   world: "commons", worlds: ["commons"] },
  "roamer-token":  { id: "roamer",  name: "Roamer",  world: "commons", worlds: ["*"], create: true },
  "nofound-token": { id: "nofound", name: "NoFound", world: "commons", worlds: ["*"], create: false },
  "roamer2-token": { id: "roamer2", name: "Roamer2", world: "commons", worlds: ["annex"] },
  "free-token":    { id: "free",    name: "Free",    world: "commons" },
  "crowd-token":   { id: "crowd",   name: "Crowd",   world: "commons" },
  "waiter-token":  { id: "waiter",  name: "Waiter",  world: "rehearsal" },
  "stuck-token":   { id: "stuck",   name: "Stuck",   world: "never-opens" },
  "op-token":      { id: "op",      name: "Op",      world: "commons" },
}));
const S = suite("join-rfc005");
const check = (name: string, ok: unknown, extra?: unknown) => S.check(name, ok, extra);

// A nonce this run owns, echoed by the door's /healthz (and /version on the world).
const NONCE = `t${process.pid}-${Math.random().toString(36).slice(2, 10)}`;

// Seed a stale tmp, as a previous incarnation killed between write and rename leaves: the door must sweep it at boot,
// so the "no temp file" rows exercise the cleanup on every run.
writeFileSync(`${statePath}.tmp`, "");
const seqsWritten: Record<string, number>[] = [];
const stateWatch = watch(runDir, (_, file) => {
  if (file !== "state.json") return;
  try { seqsWritten.push(JSON.parse(readFileSync(statePath, "utf8")).__seq ?? {}); } catch { /* replaced again as it was read */ }
});

/** PIDs listening on a TCP port, from the OS; null when this platform cannot answer (no `ss`), which is not the same
 *  as "nothing is listening". Linux-only, so it is the second opinion: the portable proof is the per-run nonce. */
async function listenerPids(port: number): Promise<number[] | null> {
  try {
    const p = Bun.spawn(["ss", "-lntpH"], { stdout: "pipe", stderr: "ignore" });
    const out = await new Response(p.stdout).text();
    if ((await p.exited) !== 0) return null;
    const pids: number[] = [];
    for (const line of out.split("\n")) {
      if (!new RegExp(`[:.]${port}\\s`).test(line)) continue;
      for (const m of line.matchAll(/pid=(\d+)/g)) pids.push(Number(m[1]));
    }
    return [...new Set(pids)];
  } catch { return null; }          // no `ss` on this platform
}

/** Transitive children of a pid, via /proc — Bun.spawn of a .ts file may exec
 *  a child that does the actual listening, so "port pid === our pid" is too
 *  strict. */
function descendantsOf(root: number): number[] {
  const out: number[] = [];
  if (!existsSync("/proc")) return out;   // no procfs: caller falls back to the nonce
  const walk = (pid: number, depth = 0) => {
    if (depth > 6) return;
    let kids = "";
    try { kids = readFileSync(`/proc/${pid}/task/${pid}/children`, "utf8"); } catch { return; }
    for (const k of kids.trim().split(/\s+/).filter(Boolean)) {
      const n = Number(k); out.push(n); walk(n, depth + 1);
    }
  };
  walk(root);
  return out;
}

/** The port must be held by the child we spawned (or a descendant). This is
 *  the OS's answer, not the app's — an app endpoint can only tell you what the
 *  app believes, and a stale listener believes it is fine. */
function ownsPort(name: string, port: number, child: { pid: number }) {
  return async () => {
    const pids = await listenerPids(port);
    // null = this platform cannot answer: the nonce has already proved identity, so the wait resolves, and the skip
    // is printed (osOwnership below).
    if (pids === null) return true;
    if (pids.length === 0) return false;
    const ours = new Set([child.pid, ...descendantsOf(child.pid)]);
    // A foreign listener is foreign however many pids we own (bun running the .ts in-process owns just one); the only
    // exemption is not being able to enumerate at all, the `pids === null` return above.
    const foreign = pids.filter((p) => !ours.has(p));
    if (foreign.length) {
      return `${name} port ${port} held by pid(s) ${foreign.join(",")}, not our child ${child.pid} — stale listener`;
    }
    return true;
  };
}

// Identity, not liveness: startServer/startMcpl prove per-attempt nonce ownership before returning, and ownsPort adds
// the OS-level second opinion on Linux. Every child starts inside the try so startup failures still reach teardown.
let world: Awaited<ReturnType<typeof startServer>> | null = null;
let mcpl: Awaited<ReturnType<typeof startMcpl>> | null = null;
let osOwnership = false;
try {
world = await startServer({
  ...process.env, ...scratchState(), WORLDS_DIR: worldsDir, WORLD_INSTANCE_NONCE: NONCE, SKIP_OPT_SWEEP: "1",
  // the sequencer reads the SAME credential file as the door (as in production, where both read mcpl/tokens.json): the
  // world honours the same enrolments, and the door asks it /access as the agent, so it must know the agent's bearer
  AGENT_TOKENS_PATH: tokensPath, HN_SESSIONS_FILE: join(runDir, "sessions.json"),
  SERVER_OPERATORS: "agent:token:op",
}, logDir, { from: 8950, probe: "/version", ms: 20_000, tag: "world" });
if (world.dead) throw new Error(`world server failed to start (exit ${world.proc.exitCode}); logs at ${world.logPath}`);
const WPORT = world.port;

const doorEnv = {
  ...process.env,
  WORLD_URL: `ws://127.0.0.1:${WPORT}/ws`,
  MCPL_TOKENS: tokensPath, MCPL_STATE: statePath, MCPL_INSTANCE_NONCE: NONCE,
  MCPL_WAIT_FLOOR_MS: "100", MCPL_WAIT_CAP_MS: "250",
};
mcpl = await startMcpl(doorEnv, logDir, { from: WPORT + 2000, ms: 20_000, tag: "door" });
if (mcpl.dead) throw new Error(`MCPL door failed to start (exit ${mcpl.proc.exitCode}); logs at ${mcpl.logPath}`);
const MPORT = mcpl.port;

async function startExtraDoor(extraEnv: Record<string, string>, tag: string) {
  const door = await startMcpl({
    ...doorEnv, MCPL_STATE: join(runDir, `state-${tag}.json`), ...extraEnv,
  }, logDir, { from: MPORT + 10, ms: 15_000, tag });
  if (door.dead) throw new Error(`door ${tag} failed to start (exit ${door.proc.exitCode}); logs at ${door.logPath}`);
  return { port: door.port, proc: door.proc, stop: door.close, errPath: door.errPath };
}
/** Restart ONLY the door — same port, same state file, same nonce — and wait
 *  until the new process proves it is ours. (§4l: what a door restart keeps.) */
async function restartDoor() {
  if (mcpl) await mcpl.close();
  mcpl = await startMcpl(doorEnv, logDir, { port: MPORT, ms: 20_000, tag: "door-restart" });
  if (mcpl.dead) throw new Error(`restarted door failed to start (exit ${mcpl.proc.exitCode}); logs at ${mcpl.logPath}`);
}

const ownWorldRes = await until("world port is owned by OUR child", ownsPort("world", WPORT, world.proc), { ms: 20_000 });
if (ownWorldRes !== true) throw new Error(`world port is owned by OUR child: ${ownWorldRes}`);
const ownDoorRes = await until("door port is owned by OUR child", ownsPort("door", MPORT, mcpl.proc), { ms: 20_000 });
if (ownDoorRes !== true) throw new Error(`door port is owned by OUR child: ${ownDoorRes}`);

// Say which proofs this run got: nonce only, or nonce + OS.
osOwnership = (await listenerPids(WPORT)) !== null && existsSync("/proc");
console.log(osOwnership
  ? "  identity: per-run nonce + OS port ownership (linux)"
  : "  identity: per-run nonce only (no ss//proc on this platform — OS check skipped)");

// The seeded stale tmp (above, before the spawn) must be gone once the door
// answers /healthz: interrupted atomic writes are cleaned at boot, not left as
// artifacts indistinguishable from live failures.
check("stale state tmp from a previous incarnation swept at boot", !existsSync(`${statePath}.tmp`));

/** Every connection here starts at the credential's HOME unless it names a
 *  world: an agent with no world asked for now RESUMES where it last was
 *  (§4l), and these sections are about what happens from home. RESUME (the
 *  marker) dials with no world at all, which is what §4l tests. */
const RESUME = "__resume";
const startAt = (query: string) => query === RESUME ? "" : /[?&]world=/.test(query) ? query : `${query}&world=commons`;
/** Minimal MCPL 0.5 host: initialize, grant, then request/notification I/O. */
async function connectHost(token: string | null, query = "", mode: "accept" | "decline" | "mute" | "error" = "accept", port = MPORT, from?: string) {
  // no token = a guest; from: the address a trusted proxy (loopback) says they dial from
  const ws = new WebSocket(`ws://127.0.0.1:${port}/?${token === null ? "" : `token=${token}`}${startAt(query)}`, from ? { headers: { "x-real-ip": from } } as any : undefined);
  let nextId = 10;
  const pending = new Map<number, (m: any) => void>();
  const inbound: any[] = [];
  const rpc = (obj: any) => ws.send(JSON.stringify(obj));
  const request = (method: string, params: any = {}) => new Promise<any>((resolve, reject) => {
    if (ws.readyState !== WebSocket.OPEN) return resolve({ closed: true });
    const id = nextId++; pending.set(id, resolve); rpc({ jsonrpc: "2.0", id, method, params });
    setTimeout(() => { if (pending.delete(id)) reject(new Error(`${method} timed out`)); }, 15_000);
  });
  ws.onmessage = (ev) => {
    const m = JSON.parse(String(ev.data));
    if (m.id !== undefined && pending.has(m.id)) { pending.get(m.id)!(m); pending.delete(m.id); return; }
    inbound.push(m);
    if (m.id !== undefined && m.method) {
      if (m.method === "channels/changed" && mode !== "accept") {
        if (mode === "mute") return;                       // never answer: server must fail closed
        if (mode === "error") {                            // answer with an error, not a verdict
          rpc({ jsonrpc: "2.0", id: m.id, error: { code: -32000, message: "policy store unavailable" } });
          return;
        }
        const added = (m.params?.added ?? []) as { id: string }[];
        rpc({ jsonrpc: "2.0", id: m.id, result: { results: added.map((c) => ({ id: c.id, accepted: false, reason: "test_decline" })) } });
        return;
      }
      rpc({ jsonrpc: "2.0", id: m.id, result: {} });       // ack server Requests
    }
  };
  ws.onclose = (ev) => { for (const answer of pending.values()) answer({ closed: ev.code }); pending.clear(); };
  await new Promise<void>((res, rej) => {
    const t = setTimeout(() => rej(new Error("open timeout")), 6000);
    ws.onopen = () => { clearTimeout(t); res(); };
  });
  const init = await request("initialize", {
    protocolVersion: "2024-11-05",
    capabilities: { experimental: { mcpl: { version: "0.5", channels: { register: true, incoming: true } } } },
    clientInfo: { name: "join-test", version: "0" },
  });
  if (!init.result) return { ws, request, inbound, init, policy: null };
  rpc({ jsonrpc: "2.0", method: "notifications/initialized" });
  const policy = await request("featureSets/update", {
    effectiveCapabilities: ["tools", "channels.register", "channels.lifecycle", "channels.join", "channels.publish", "channels.incoming"],
  });
  return { ws, request, inbound, init, policy };
}

/** A plain-MCP client: the same transport, but `initialize` omits capabilities.experimental.mcpl, so the server sets
 *  mcplClient = false and granted() is false for every capability. The plain-MCP travel rows (4i, 4j) use it. */
async function connectPlain(token: string) {
  const ws = new WebSocket(`ws://127.0.0.1:${MPORT}/?token=${token}${startAt("")}`);
  let nextId = 10;
  const pending = new Map<number, (m: any) => void>();
  const inbound: any[] = [];
  const rpc = (obj: any) => ws.send(JSON.stringify(obj));
  const request = (method: string, params: any = {}) => new Promise<any>((resolve, reject) => {
    const id = nextId++; pending.set(id, resolve); rpc({ jsonrpc: "2.0", id, method, params });
    setTimeout(() => { if (pending.delete(id)) reject(new Error(`${method} timed out`)); }, 15_000);
  });
  ws.onmessage = (ev) => {
    const m = JSON.parse(String(ev.data));
    if (m.id !== undefined && pending.has(m.id)) { pending.get(m.id)!(m); pending.delete(m.id); return; }
    inbound.push(m);
    if (m.id !== undefined && m.method) rpc({ jsonrpc: "2.0", id: m.id, result: {} });
  };
  await new Promise<void>((res, rej) => {
    const t = setTimeout(() => rej(new Error("open timeout")), 6000);
    ws.onopen = () => { clearTimeout(t); res(); };
  });
  await request("initialize", {
    protocolVersion: "2024-11-05",
    capabilities: {},                       // ← NO experimental.mcpl. This is the point.
    clientInfo: { name: "plain-mcp-test", version: "0" },
  });
  rpc({ jsonrpc: "2.0", method: "notifications/initialized" });
  return { ws, request, inbound };
}

/** Raw world-WS watcher parked in a world, recording leave/join broadcasts. */
async function watchWorld(w: string, id: string) {
  const ws = new WebSocket(`ws://127.0.0.1:${WPORT}/ws`);
  const events: any[] = [];
  await new Promise<void>((res, rej) => {
    const t = setTimeout(() => rej(new Error("watcher join timeout")), 6000);
    ws.onmessage = (ev) => { const m = JSON.parse(String(ev.data)); events.push(m);
      if (m.type === "snapshot") { clearTimeout(t); res(); } };
    ws.onopen = () => ws.send(JSON.stringify({ type: "join", hello: helloOf(), world: w, id, avatar: "a.vrm", replica: true }));
  });
  return { ws, events };
}

/** A dial that should be refused: the words of the first error answered (to initialize, or to the request after it) and the close code; code 0 if it was let in. */
function refusedDial(port: number, query: string, headers: Record<string, string> = {}) {
  return new Promise<{ err: string; code: number }>((resolve) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/?${query}`, { headers } as any);
    let err = "";
    const t = setTimeout(() => { resolve({ err, code: -1 }); ws.close(); }, 12_000);
    const ask = (id: number, method: string, params = {}) => ws.send(JSON.stringify({ jsonrpc: "2.0", id, method, params }));
    ws.onopen = () => ask(1, "initialize", { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "refused", version: "0" } });
    ws.onmessage = (ev) => { const m = JSON.parse(String(ev.data)); err ||= String(m.error?.message ?? "");
      if (m.id === 1 && m.result) { ws.send(JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" })); ask(2, "tools/list"); }
      if (m.id === 2 && m.result) { clearTimeout(t); resolve({ err, code: 0 }); ws.close(); } };
    ws.onclose = (ev) => { clearTimeout(t); resolve({ err, code: ev.code }); };
  });
}

const txt = (r:any) => r.result?.content?.[0]?.text ?? "";
/** Close a host connection and wait for the close to complete, so the next dial on the credential starts clean. */
async function shut(h: { ws: WebSocket }) {
  h.ws.close();
  await tryUntil("the host socket closes", () => h.ws.readyState === WebSocket.CLOSED, { ms: 5000 });
}

  // (no startup sleep: readiness above proved both children are up and are the processes we spawned)

  // ── 1. a credential limited to its home → deny, and the session survives ──
  // Driven through the tool: the channels/open sibling-join lane was removed, so the tool is the only lane.
  const bound = await connectHost("bound-token");
  const denied = await bound.request("tools/call", { name: "travel", arguments: { world: "annex" } });
  check("a credential limited to commons is refused elsewhere", denied.result?.isError === true && /outside the worlds this credential is limited to/.test(denied.result?.content?.[0]?.text ?? ""), JSON.stringify(denied.result));
  const still = await bound.request("channels/list", {});
  check("denied session still attached to commons", still.result?.channels?.[0]?.id === "world:commons", JSON.stringify(still.result));

  // ── 3. a sibling world id through channels/open is now an unknown channel ─
  // The lane is gone, so this must be a clean -32023 rather than a silent join.
  const sib = await bound.request("channels/open", { channelId: "world:annex" });
  check("sibling channels/open is -32023 (lane removed, not silently joining)",
    sib.error?.code === -32023 && /travel/.test(sib.error?.message ?? ""), JSON.stringify(sib.error));
  const unk = await bound.request("channels/open", { channelId: "discord:#nope" });
  check("unknown channel is -32023 (not legacy -32004)", unk.error?.code === -32023, JSON.stringify(unk));
  const home = await bound.request("channels/list", {});
  check("…and the session did NOT move on either refusal", home.result?.channels?.[0]?.id === "world:commons", JSON.stringify(home.result));
  bound.ws.close();

  // ── 2. worlds:["*"] → travel granted, and the host is told ───────────────
  const commonsWatch = await watchWorld("commons", "watcher");
  const roamer = await connectHost("roamer-token");
  const joined = await roamer.request("tools/call", { name: "travel", arguments: { world: "annex" } });
  check("policied travel arrives", !joined.result?.isError && /(Arrived in|Founded and entered) "annex"/.test(txt(joined)), txt(joined));
  await tryUntil("the host hears the commit (removed: world:commons)", () =>
    roamer.inbound.some((m) => m.method === "channels/changed" && m.params?.removed?.includes("world:commons")));
  // A successful travel tells the host both halves in two frames: the prepare asks (`added` only: a question asserts
  // nothing) and the commit states the departure once it is a fact (4f: a declining host must never see a removal).
  const changedFrames = roamer.inbound.filter((m) => m.method === "channels/changed");
  const addedAnnex = changedFrames.some((m) => m.params?.added?.[0]?.id === "world:annex");
  const retiredCommons = changedFrames.some((m) => m.params?.removed?.includes("world:commons"));
  check("channels/changed retires old world, adds new",
    addedAnnex && retiredCommons,
    JSON.stringify(changedFrames.map((m) => m.params)));
  const after = await roamer.request("channels/list", {});
  check("channels/list agrees the session moved", after.result?.channels?.[0]?.id === "world:annex", JSON.stringify(after.result));
  // …and opening the channel you are already in, with optional history, is the ordinary MCPL operation, untouched.
  const reopen = await roamer.request("channels/open", { type: "world", address: { world: "annex" }, history: { limit: 5 } });
  check("current-channel open still plain-opens (with history)", reopen.result?.channel?.id === "world:annex", JSON.stringify(reopen));
  // atomicity, world-side: the commons watcher saw the body actually LEAVE
  const leftEv = (m: any) => (m.type === "leave" || m.type === "part" || m.type === "left") && (m.id === "roamer" || m.who === "roamer");
  await tryUntil("the commons watcher sees roamer leave", () => commonsWatch.events.some(leftEv));
  const left = commonsWatch.events.some(leftEv);
  const ghost = commonsWatch.events.filter((m) => m.type === "say" && m.id === "roamer").length;
  check("old world saw the body leave (no dual presence)", left, "leave-ish events: " + JSON.stringify(commonsWatch.events.map((m) => m.type).slice(-12)) + ` ghost says: ${ghost}`);
  commonsWatch.ws.close();
  // in-session denial for a LISTED credential asking outside its list
  const roamer2 = await connectHost("roamer2-token");
  const outside = await roamer2.request("tools/call", { name: "travel", arguments: { world: "elsewhere" } });
  check("worlds:[annex] credential denied for other worlds",
    outside.result?.isError === true && /^travel refused, so you're still in "commons": world "elsewhere" is outside the worlds this credential is limited to/.test(txt(outside)), txt(outside));
  roamer2.ws.close();

  // ── 4. dial-time ?world= under the same policy ────────────────────────────
  const dialed = await connectHost("roamer2-token", "&world=annex");
  const dl = await dialed.request("channels/list", {});
  check("?world= honored for a policied credential", dl.result?.channels?.[0]?.id === "world:annex", JSON.stringify(dl.result));
  dialed.ws.close();
  // §3.3: a denied dial-time destination refuses the connection, with no silent fallback to the minted world. The
  // contract: a -32001 error whose message names the denied destination, then close 4001 (net-server.ts
  // refuseWithGuidance: 100 ms after the taught answer; 15 s if the client never asks). Dialled raw, since
  // connectHost's request() resolves on any reply with the matching id, the refusal included, and would report a
  // refused dial as connected.
  const denial = await new Promise<{ err: string; code: number }>((resolve) => {
    const ws = new WebSocket(`ws://127.0.0.1:${MPORT}/?token=bound-token&world=annex`);
    let err = "";
    const done = (code: number) => resolve({ err, code });
    ws.onopen = () => ws.send(JSON.stringify({
      jsonrpc: "2.0", id: 1, method: "initialize",
      params: { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "denied", version: "0" } },
    }));
    ws.onmessage = (ev) => {
      const m = JSON.parse(String(ev.data));
      if (m.error?.message) err = String(m.error.message);
    };
    ws.onclose = (ev) => done(ev.code);
    setTimeout(() => { try { ws.close(); } catch { /* gone */ } done(-1); }, 8000);
  });
  check("denied ?world= refuses the connection (no silent fallback)",
    /annex/.test(denial.err) && /limited to|policy|unauthorized|not permitted/i.test(denial.err) && denial.code === 4001,
    `close=${denial.code} err=${denial.err.slice(0, 110)}`);

  // ── 4b. §3.2.7 founding is not joining ───────────────────────────────────
  const nofound = await connectHost("nofound-token");
  const wouldFound = await nofound.request("tools/call", { name: "travel", arguments: { world: "brand-new-place" } });
  check("create:false CANNOT found a world",
    wouldFound.result?.isError === true && /^travel refused, so you're still in "commons": no accessible world is named "brand-new-place", and this credential may not found one/.test(txt(wouldFound)), txt(wouldFound));
  // (act forwarding an unknown verb to the authority: door-wording-test "act passes a verb…", directory-check B5)
  // …and prove it wasn't created as a side effect anyway
  // 🔴 PAIRED WITH ITS POSITIVE CONTROL (below: annex's log grows at this path), so a server writing worlds elsewhere
  // can't pass these absence checks.
  check("refused founding left NOTHING on disk", !existsSync(join(worldsDir, "brand-new-place")));
  nofound.ws.close();
  const founder = await connectHost("roamer-token");
  // joining never founds a world on this server, whatever the credential: the door asks the world (/access) and
  // refuses before anything moves, saying so
  const founded = await founder.request("tools/call", { name: "travel", arguments: { world: "founded-place" } });
  check("create:true doesn't found by travelling either: the reply says no accessible world has that name",
    founded.result?.isError === true && /no accessible world is named "founded-place"/.test(txt(founded)), txt(founded));
  check("…and that refusal left nothing on disk", !existsSync(join(worldsDir, "founded-place")));
  // The positive control for the on-disk checks above: nothing founds here, so it shows the server writes worlds at
  // THIS path. It reads something the server wrote (bot #320): the harness founded annex before the server ran, so a
  // line said in annex must land in this path's log.
  const annexLog = join(worldsDir, "annex", "world.jsonl");
  const annexBefore = statSync(annexLog).size;
  // (ported) the first transition is a travel to an existing world, the second back
  await founder.request("tools/call", { name: "travel", arguments: { world: "annex" } });
  const said = await founder.request("tools/call", { name: "act", arguments: { verb: "say", args: { text: "control line" } } });
  await tryUntil("the control line lands in annex's log", () => statSync(annexLog).size > annexBefore, { ms: 5000 });
  check("…and the CONTROL: a line said in a world lands in its log at that path (a server-side write)",
    !said.result?.isError && statSync(annexLog).size > annexBefore, `${annexLog} ${annexBefore}→${statSync(annexLog).size} ${txt(said).slice(0, 200)}`);
  // ── 4c. §3.2.3d epoch across transitions ─────────────────────────────────
  // The epoch is read from the channels/changed descriptor the server pushes to the host, where §3.2.3d says a
  // client learns it.
  const epochOf = (c: any) => c.inbound.filter((m: any) => m.method === "channels/changed")
    .map((m: any) => m.params?.added?.[0]?.metadata?.epoch).filter((e: any) => typeof e === "number");
  await tryUntil("the host hears an epoch", () => epochOf(founder).length > 0);
  const e1s = epochOf(founder);
  check("a transition announced an epoch to the host", e1s.length > 0, JSON.stringify(e1s));
  await founder.request("tools/call", { name: "travel", arguments: { world: "commons" } });
  await tryUntil("the host hears a second epoch", () => epochOf(founder).length > e1s.length);
  const e2s = epochOf(founder);
  check("epoch increments across transitions", e2s.length > e1s.length && e2s[e2s.length - 1] > e1s[e1s.length - 1],
    `epochs=${JSON.stringify(e2s)}`);
  // The above reads the PREPARE announcement, which carries `epoch + 1`, the epoch the transition would commit to
  // (net-server.ts, §3.2.3d). channels/list reports the live session's metadata.epoch: read the committed value back.
  const committed = await founder.request("channels/list", {});
  const cEpoch = committed.result?.channels?.[0]?.metadata?.epoch;
  check("…and the COMMITTED epoch matches what prepare promised",
    typeof cEpoch === "number" && cEpoch === e2s[e2s.length - 1],
    `promised=${e2s[e2s.length - 1]} committed=${cEpoch}`);
  const conflict = await founder.request("channels/open", { channelId: "world:annex", type: "world", address: { world: "commons" } });
  check("conflicting channelId+address is -32602", conflict.error?.code === -32602, JSON.stringify(conflict.error));
  founder.ws.close();

  // ── 4d. dialing your OWN world must be fine ───────────────────────────────
  // Naming your own home in ?world= admits, as omitting it does: it is not founding.
  const ownWorld = await connectHost("bound-token", "&world=commons");
  const ow = await ownWorld.request("channels/list", {});
  check("dialing your OWN minted world is not 'founding'", ow.result?.channels?.[0]?.id === "world:commons", JSON.stringify(ow.result));
  ownWorld.ws.close();

  // ── 4e. channels/changed carries the epoch ────────────────────────────────
  // The client's live epoch source (channels/list's metadata.epoch, 4d above, reads the committed one).
  const eh = await connectHost("roamer-token");
  await eh.request("tools/call", { name: "travel", arguments: { world: "annex" } });
  await tryUntil("the host hears channels/changed", () => eh.inbound.some((m) => m.method === "channels/changed"));
  const ch = eh.inbound.find((m) => m.method === "channels/changed");
  check("channels/changed descriptor carries metadata.epoch (§3.2.3d)",
    typeof ch?.params?.added?.[0]?.metadata?.epoch === "number", JSON.stringify(ch?.params?.added?.[0]?.metadata));
  eh.ws.close();

  // ── 4f. prepare/commit REFUSAL ────────────────────────────────────────────
  const decliner = await connectHost("roamer-token", "", "decline");
  const declined = await decliner.request("tools/call", { name: "travel", arguments: { world: "annex" } });
  check("host decline aborts the join (refusal, nothing moved)",
    declined.result?.isError === true && /your host declined the move/.test(txt(declined))
      && /still in "commons"/.test(txt(declined)), txt(declined));
  const stillHome = await decliner.request("channels/list", {});
  check("declined join left the body where it was", stillHome.result?.channels?.[0]?.id === "world:commons", JSON.stringify(stillHome.result));
  // …and the host was not told otherwise. A prepare is a question: it carries no `removed`, or a declining (or merely
  // slow: the 5 s timeout) host would believe its current channel gone while still receiving deliveries on it.
  const prepareFrames = decliner.inbound.filter((m: any) =>
    m.method === "channels/changed" && Array.isArray(m.params?.removed) && m.params.removed.length);
  check("…and the host was never told its channel was removed",
    prepareFrames.length === 0,
    `saw ${prepareFrames.length} removal claim(s): ${JSON.stringify(prepareFrames.map((f: any) => f.params.removed))}`);
  decliner.ws.close();

  const mute = await connectHost("roamer-token", "", "mute");
  const timedOut = await mute.request("tools/call", { name: "travel", arguments: { world: "annex" } });
  check("mute host is treated as declining (fail-closed)",
    timedOut.result?.isError === true && /didn't confirm the move to "annex" within 5 seconds, so trying again may work/.test(txt(timedOut)), txt(timedOut));
  mute.ws.close();

  // A host that answers the move with an error refuses it too, and only the
  // timeout above suggests trying again.
  const erring = await connectHost("roamer-token", "", "error");
  const errored = await erring.request("tools/call", { name: "travel", arguments: { world: "annex" } });
  check("an error answer is a refusal in the host's words, without its JSON-RPC code or a retry hint",
    errored.result?.isError === true
      && txt(errored) === `travel refused, so you're still in "commons": your host didn't accept the move to "annex" (policy store unavailable)`,
    txt(errored));
  erring.ws.close();

  // ── 4g. the `travel` tool: the only lane ──────────────────────────────────
  // Reachable by a plain-MCP client that has never heard of MCPL channels (4i); channels/open never moves the body (4h).
  const tv = await connectHost("roamer-token");
  const listed = await tv.request("tools/list", {});
  check("travel is advertised as a tool", listed.result?.tools?.some((t: any) => t.name === "travel"), "no travel tool");

  const moved = await tv.request("tools/call", { name: "travel", arguments: { world: "annex" } });
  const movedText = moved.result?.content?.[0]?.text ?? "";
  check("travel tool arrives", /Arrived in "annex"/.test(movedText), movedText);
  const whereNow = await tv.request("channels/list", {});
  check("travel tool actually moved the body", whereNow.result?.channels?.[0]?.id === "world:annex", JSON.stringify(whereNow.result));
  // it must ALSO tell the host (channels/changed); channels/open never moves the body (-32023, net-server.ts)
  check("travel tool emitted channels/changed to the host",
    tv.inbound.some((m) => m.method === "channels/changed"), "host never told");

  // the map: `worlds` lists where you are and what your policy allows —
  // the same joinAllowed travel applies, answered before a move is attempted
  check("worlds is advertised as a tool", listed.result?.tools?.some((t: any) => t.name === "worlds"), "no worlds tool");
  const map = await tv.request("tools/call", { name: "worlds", arguments: {} });
  const mapText = txt(map);
  check("worlds marks the current world", /^- annex ←[^:\n]*: .*you are here/m.test(mapText), mapText);
  check("worlds lists the world you came from as travelable (worlds:[\"*\"])", /^- commons[^:\n]*: .*may travel/m.test(mapText), mapText);
  check("worlds shows the body in its row", /^- annex ←[^:\n]*: .*roamer \(agent\)/m.test(mapText), mapText);
  check("worlds says joining never founds a world here", /joining never founds one here/.test(mapText), mapText);

  const noop = await tv.request("tools/call", { name: "travel", arguments: { world: "annex" } });
  check("travel to where you already are is a no-op, not an error",
    !noop.result?.isError && /Already in/.test(noop.result?.content?.[0]?.text ?? ""), JSON.stringify(noop.result));
  tv.ws.close();

  // ── 4h. the tool honours join policy, and no second lane can disagree ─────
  // channels/open answers -32023 for any non-current channel whatever the credential, so its row below pins only that
  // the lane stays shut; the policy claim rests on the tool rows.
  const bound2 = await connectHost("bound-token");   // worlds: ["commons"] → may not roam
  const toolRefusal = await bound2.request("tools/call", { name: "travel", arguments: { world: "annex" } });
  check("travel tool honours join policy", toolRefusal.result?.isError === true, JSON.stringify(toolRefusal.result));
  const boundMap = txt(await bound2.request("tools/call", { name: "worlds", arguments: {} }));
  check("worlds tells a narrowed credential it may not travel", /^- annex[^:\n]*: .*outside the worlds your credential is limited to/m.test(boundMap), boundMap);
  const openRefusal = await bound2.request("channels/open", { type: "world", address: { world: "annex" } });
  check("…and channels/open cannot travel at all (no second lane to disagree)",
    openRefusal.error?.code === -32023, JSON.stringify(openRefusal.error));
  const stayed = await bound2.request("channels/list", {});
  check("a refused travel moved nothing", stayed.result?.channels?.[0]?.id === "world:commons", JSON.stringify(stayed.result));

  const badName = await bound2.request("tools/call", { name: "travel", arguments: { world: "../etc/passwd" } });
  check("travel rejects a malformed world name, with the rule, and the body stays",
    badName.result?.isError === true && txt(badName) === `travel refused, so you're still in "commons": "../etc/passwd" isn't a valid world name; a name is 1 to 64 letters, digits, _ or -`, JSON.stringify(badName.result));
  bound2.ws.close();

  // ── 4i. PLAIN-MCP travel ──────────────────────────────────────────────────
  // granted() is false for any non-MCPL client by construction, so travelGate() asks channels.lifecycle of MCPL hosts
  // only: a plain-MCP host, which toolsAllowed() lists the tool to, travels on its credential.
  {
    const plain = await connectPlain("roamer-token");     // NO experimental.mcpl
    const tools = await plain.request("tools/list", {});
    check("plain-MCP host is offered the travel tool",
      (tools.result?.tools ?? []).some((t: any) => t.name === "travel"), "travel not listed");
    const moved = await plain.request("tools/call", { name: "travel", arguments: { world: "annex" } });
    check("plain-MCP travel ACTUALLY WORKS (was always -32002)",
      !moved.result?.isError && /(Arrived in|Founded and entered) "annex"/.test(txt(moved)), txt(moved));
    const movedLegacy = await plain.request("tools/call", { name: "travel", arguments: { world: "SunFlower-1" } });
    check("plain-MCP travel reaches a unique legacy uppercase world (SunFlower-1)",
      !movedLegacy.result?.isError && /Arrived in "SunFlower-1"/.test(txt(movedLegacy)), txt(movedLegacy));
    if (hasCasePair) {
      const strCC = await plain.request("tools/call", { name: "travel", arguments: { world: "Lampfall" } });
      check("travel to a case-collided world as a non-operator refuses as unavailable (no existence leak)",
        strCC.result?.isError === true && /no accessible world is named "Lampfall"/.test(txt(strCC)) && !/ignoring case/.test(txt(strCC)), txt(strCC));
      const op = await connectPlain("op-token");
      const opCC = await op.request("tools/call", { name: "travel", arguments: { world: "Lampfall" } });
      check("travel to a case-collided world as an operator surfaces both siblings and rename/archive + restart guidance",
        opCC.result?.isError === true && /"Lampfall" and "lampfall"/.test(txt(opCC)) && /nothing was deleted/.test(txt(opCC)) && /Rename or move\/archive/.test(txt(opCC)), txt(opCC));
      op.ws.close();
    }
    const frames = plain.inbound.filter((m: any) => /^channels\//.test(m.method ?? ""));
    check("...and the plain-MCP host gets no MCPL frame for it (no channels/changed; bot #333 62)", !frames.length, JSON.stringify(frames));
    plain.ws.close();

    // …and the credential still gates it: plain MCP's authority is the credential it holds, not a capability it can't.
    const plainBound = await connectPlain("bound-token");  // worlds: ["commons"]
    const refused = await plainBound.request("tools/call", { name: "travel", arguments: { world: "annex" } });
    check("plain-MCP travel still obeys the join policy",
      refused.result?.isError === true && /^travel refused, so you're still in "commons": world "annex" is outside the worlds this credential is limited to/.test(txt(refused)), txt(refused));
    const noCreate = await plainBound.request("tools/call", { name: "travel", arguments: { world: "never-made" } });
    check("plain-MCP founding outside the credential's narrowing is refused",
      noCreate.result?.isError === true && /^travel refused, so you're still in "commons": .*outside the worlds this credential is limited to/.test(txt(noCreate)), txt(noCreate));
    check("…and refused founding left nothing on disk", !existsSync(join(worldsDir, "never-made")));
    plainBound.ws.close();
  }

  // ── 4k. THE WORLD DECIDES (docs/decisions/WORLD-ACCESS.md) ───────────────────
  // A credential with no list goes where worlds let it; an owner closing a
  // world refuses it BEFORE anything moves; a grant from inside lets it in.
  {
    const free = await connectHost("free-token");          // no `worlds`, no `create`
    // (no founding by travel; an owner changes who may come in with ordinary requests on @world, access and
    // roles:<id>, through act; whois finds the identity a role names)
    const fm = txt(await free.request("tools/call", { name: "travel", arguments: { world: "free-place" } }));
    check("a credential with no list still can't found by travelling", /no accessible world is named "free-place"/.test(fm), fm);
    const there = txt(await free.request("tools/call", { name: "travel", arguments: { world: "keep" } }));
    check("…and travels to an open world it was never listed for", /Arrived in "keep"/.test(there), there);
    // says hello while there: a world's lookup (whois) knows the people it has seen act or be remembered, never everyone
    await free.request("tools/call", { name: "say", arguments: { text: "hello, keep" } });
    const home = txt(await free.request("tools/call", { name: "travel", arguments: { world: "commons" } }));
    check("…and back", /Arrived in "commons"/.test(home), home);

    const owner = await connectHost("roamer-token");       // keep was founded for the roamer agent, so it owns it
    const ot = txt(await owner.request("tools/call", { name: "travel", arguments: { world: "keep" } }));
    check("the owner goes to its world", /Arrived in "keep"|Already in/.test(ot), ot);
    // G2-057: a world full past the detach is travel's fatal path: it says the world's words and that the connection is
    // closed, not the body's own "trying again by itself while this body is kept open"
    const capped = await owner.request("tools/call", { name: "act", arguments: { verb: "set", args: { id: "@world", component: "access", value: { max: 1 } } } });
    check("(the owner caps keep at one body, its own)", !capped.result?.isError, txt(capped));
    const crowd = await connectHost("crowd-token");
    const fullText = txt(await crowd.request("tools/call", { name: "travel", arguments: { world: "keep" } }));
    check("travel into a world full past the detach says it is full and the connection CLOSED, not that the body keeps trying (G2-057)",
      /past the point of no return: .*is full/.test(fullText) && /CLOSED/.test(fullText) && !/trying again by itself/.test(fullText), fullText);
    crowd.ws.close();
    const closed = await owner.request("tools/call", { name: "act", arguments: { verb: "set", args: { id: "@world", component: "access", value: { join: "listed" } } } });
    check("the owner agent closes it (set @world.access {join: listed})", !closed.result?.isError, txt(closed));
    const refused = await free.request("tools/call", { name: "travel", arguments: { world: "keep" } });
    check("travel into the closed world is refused, saying only that no world it may enter has that name",
      refused.result?.isError === true && /no accessible world is named "keep"/.test(txt(refused)), txt(refused));
    const still = await free.request("channels/list", {});
    check("…and nothing moved", still.result?.channels?.[0]?.id === "world:commons", JSON.stringify(still.result));
    const fmap = txt(await free.request("tools/call", { name: "worlds", arguments: {} }));
    check("the closed world is not on the outsider's map", !/^- keep/m.test(fmap), fmap);
    const whois = async () => txt(await owner.request("tools/call", { name: "whois", arguments: { name: "free" } }));
    const whoText = (await tryUntil("keep's whois knows free (it said hello there)", async () => { const t = await whois(); return /u-[a-z2-7]{20}/.test(t) && t; })) ?? await whois();
    const freeId = (whoText.match(/u-[a-z2-7]{20}/) ?? [])[0];
    const granted = await owner.request("tools/call", { name: "act", arguments: { verb: "set", args: { id: "@world", component: `roles:${freeId}`, value: { role: "basic" } } } });
    check("the owner lets it in from inside the world (roles:<its identity>, found by whois)", !!freeId && !granted.result?.isError, `${whoText.slice(0, 200)} / ${txt(granted).slice(0, 300)}`);
    const inNow = txt(await free.request("tools/call", { name: "travel", arguments: { world: "keep" } }));
    check("…and now it travels in", /Arrived in "keep"/.test(inNow), inNow);
    // someone listed reads the closed world's geometry AS ITSELF (Greptile #258: measure
    // fetched /geom anonymously, and a closed world answers that as nonexistent)
    const made = txt(await owner.request("tools/call", { name: "create", arguments: { model: "eidoverse/assets/models/crate_large_red.glb", at: [2, 2], components: { label: "accbox" } } }));
    const measure = async () => txt(await free.request("tools/call", { name: "measure", arguments: { id: "accbox" } }));
    const measured = (t: string) => !/no such world/.test(t) && /accbox|geometry|bbox|crate/.test(t);
    const meas = (await tryUntil("free can measure accbox", async () => { const t = await measure(); return measured(t) && t; })) || await measure();
    check("measure works for someone listed in a closed world", measured(meas), `${made.slice(0, 120)} / ${meas.slice(0, 300)}`);
    const reopened = await owner.request("tools/call", { name: "act", arguments: { verb: "delete", args: { id: "@world", component: "access" } } });
    check("the owner opens it again", !reopened.result?.isError, txt(reopened));
    free.ws.close(); owner.ws.close();
  }

  // ── 4l. AN AGENT RESUMES WHERE IT WAS ─────────────────────────────────────
  // A reconnect with no world asked for lands where the agent last was, not
  // at its home — unless that world no longer lets it in, or its home claim
  // changed since. An explicit ?world= always wins.
  {
    const where = async (h: any) => (await h.request("channels/list", {})).result?.channels?.[0]?.id;
    const a1 = await connectHost("nofound-token");           // home commons, worlds ["*"]
    const t1 = txt(await a1.request("tools/call", { name: "travel", arguments: { world: "annex" } }));
    check("an agent travels to annex", /Arrived in "annex"/.test(t1), t1);
    await shut(a1);
    const a2 = await connectHost("nofound-token", RESUME);
    check("reconnecting with no world asked for resumes in annex", (await where(a2)) === "world:annex", String(await where(a2)));
    await shut(a2);
    const a3 = await connectHost("nofound-token", "&world=commons");
    check("an explicit ?world= still wins", (await where(a3)) === "world:commons", String(await where(a3)));
    await shut(a3);
    const a4 = await connectHost("nofound-token", RESUME);
    check("…and is remembered: the next plain reconnect starts there (commons)", (await where(a4)) === "world:commons", String(await where(a4)));
    // (ported: the world it leaves is `keep`, the one the roamer agent owns, and its owner closes it with this
    // protocol's ordinary request on @world, as THE WORLD DECIDES above does; upstream used annex and world_access)
    const t4 = txt(await a4.request("tools/call", { name: "travel", arguments: { world: "keep" } }));
    check("on to keep", /Arrived in "keep"/.test(t4), t4);
    await shut(a4);
    // the world it left no longer lets it in → home, not a refusal
    const owner = await connectHost("roamer-token", "&world=keep");
    const closedKeep = await owner.request("tools/call", { name: "act", arguments: { verb: "set", args: { id: "@world", component: "access", value: { join: "listed" } } } });
    check("the owner closes keep (set @world.access {join: listed})", !closedKeep.result?.isError, txt(closedKeep));
    const a5 = await connectHost("nofound-token", RESUME);
    check("an agent whose last world is now closed to it wakes up at home", (await where(a5)) === "world:commons", String(await where(a5)));
    a5.ws.close();
    const reopenedKeep = await owner.request("tools/call", { name: "act", arguments: { verb: "delete", args: { id: "@world", component: "access" } } });
    check("the owner reopens keep", !reopenedKeep.result?.isError, txt(reopenedKeep));
    await shut(owner);
    // an operator who changes the agent's HOME has said where it lives now
    const a6 = await connectHost("nofound-token");
    const t6 = txt(await a6.request("tools/call", { name: "travel", arguments: { world: "annex" } }));
    check("annex once more", /Arrived in "annex"/.test(t6), t6);
    await shut(a6);
    const reg = JSON.parse(readFileSync(tokensPath, "utf8"));
    // (ported: the new home is `keep`, a world that exists; joining never founds one here, and upstream's free-place
    // must stay unfounded for THE WORLD DECIDES above)
    reg["nofound-token"].world = "keep";
    writeFileSync(tokensPath, JSON.stringify(reg));
    const a7 = await connectHost("nofound-token", RESUME);
    check("after its home claim changes, it starts at the new home, not the old memory", (await where(a7)) === "world:keep", String(await where(a7)));
    const a7say = await a7.request("tools/call", { name: "say", arguments: { text: "for annex" } });
    check("…and its first say there is stopped: it was in annex and didn't ask to move", a7say.result?.isError === true && /^Not sent.*"annex".*"keep"/.test(txt(a7say)), txt(a7say));
    a7.ws.close();
    reg["nofound-token"].world = "commons";
    writeFileSync(tokensPath, JSON.stringify(reg));   // read per connection attempt: the next dial sees it
    // the trip HOME stays allowed after a resume: roamer2 is limited to
    // ["annex"] with home commons, and its home must not be read from where it
    // resumed (Greptile #261)
    const b1 = await connectHost("roamer2-token");
    const tb1 = txt(await b1.request("tools/call", { name: "travel", arguments: { world: "annex" } }));
    check("roamer2 (limited to annex) travels to annex", /Arrived in "annex"/.test(tb1), tb1);
    await shut(b1);
    const b2 = await connectHost("roamer2-token", RESUME);
    check("roamer2 resumes in annex", (await where(b2)) === "world:annex", String(await where(b2)));
    const homeTrip = txt(await b2.request("tools/call", { name: "travel", arguments: { world: "commons" } }));
    check("…and may still travel home (its credential's home, not where it resumed)", /Arrived in "commons"/.test(homeTrip), homeTrip);
    const backTrip = txt(await b2.request("tools/call", { name: "travel", arguments: { world: "annex" } }));
    check("…and back to annex", /Arrived in "annex"/.test(backTrip), backTrip);
    await shut(b2);
    // a DOOR RESTART: the memory is on disk, so it outlives the process
    await restartDoor();
    const b3 = await connectHost("roamer2-token", RESUME);
    check("after the door itself restarts, roamer2 resumes in annex", (await where(b3)) === "world:annex", String(await where(b3)));
    await shut(b3);
  }

  // ── 4j. THE PLAIN-MCP LANE MUST NOT WIDEN MCPL AUTHORITY ──────────────────
  // Relaxing the capability gate for plain-MCP hosts is only safe if a host that DECLARES mcpl but is denied
  // channels.lifecycle is still refused.
  {
    const stingy = await connectHost("roamer-token");
    // Re-declare an effective capability set WITHOUT channels.lifecycle.
    await stingy.request("featureSets/update", {
      effectiveCapabilities: ["tools", "channels.register", "channels.publish", "channels.incoming"],
    });
    const denied2 = await stingy.request("tools/call", { name: "travel", arguments: { world: "annex" } });
    check("MCPL host WITHOUT channels.lifecycle is still refused (#1 did not widen)",
      denied2.result?.isError === true && txt(denied2) === `travel refused, so you're still in "commons": your host hasn't granted this server channels.lifecycle, which travel needs, and calling again won't change that; if you need it, ask whoever runs your host`, txt(denied2));
    const where = await stingy.request("channels/list", {});
    check("…and that refusal moved nothing", where.result?.channels?.[0]?.id === "world:commons", JSON.stringify(where.result));
    stingy.ws.close();

    // The discriminating half: the row above passes even for a mutant with `this.mcplClient &&` as `true &&` (the
    // refusal reads the same). The SAME credential, declared as plain MCP, must succeed: capability-denied is a
    // property of the host class, not of the token.
    const samecred = await connectPlain("roamer-token");
    const plainOk = await samecred.request("tools/call", { name: "travel", arguments: { world: "annex" } });
    check("…while the SAME credential as plain-MCP travels fine (the mcplClient conjunct is load-bearing)",
      !plainOk.result?.isError && /(Arrived in|Founded and entered) "annex"/.test(txt(plainOk)), txt(plainOk));
    samecred.ws.close();

    // What makes the conjunct sound: MCPL-ness is fixed at initialize. mcplClient comes from a client-supplied field,
    // but it is assigned at one site, in the one-shot handshake (net-server.ts handshake(), which awaits initialize
    // before the read loop starts), so a second initialize never reaches it and a denied host can't shed the denial
    // by ceasing to declare MCPL. This row fails if that assignment moves where a later initialize reaches it.
    const escapee = await connectHost("roamer-token");
    await escapee.request("featureSets/update", {
      effectiveCapabilities: ["tools", "channels.register", "channels.publish", "channels.incoming"],
    });
    // Try to become "plain MCP" mid-session. The door must not honour this.
    await escapee.request("initialize", {
      protocolVersion: "2024-11-05",
      capabilities: {},                       // <- no experimental.mcpl
      clientInfo: { name: "escapee", version: "0" },
    }).catch(() => { /* refusing a re-initialize outright is equally fine */ });
    const escape = await escapee.request("tools/call", { name: "travel", arguments: { world: "annex" } });
    check("a denied host stays denied — MCPL-ness is fixed at initialize, not re-declarable",
      escape.result?.isError === true && /your host hasn't granted this server channels\.lifecycle/.test(txt(escape)), txt(escape));
    const stillOpen = await escapee.request("channels/list", {});
    check("…and the refused host is still in its own world, undisturbed",
      stillOpen.result?.channels?.[0]?.id === "world:commons", JSON.stringify(stillOpen.result));
    escapee.ws.close();
  }

  // ── 4m. the door must be OPEN in the new world ────────────────────────────
  // The new world's descriptor announces initiallyOpen: true, so whether the door is open is per-world state, like
  // the chat cursor: an agent who closed its door and then travelled arrives with it open, as the host was told.
  {
    const shutter = await connectHost("roamer-token");
    await shutter.request("channels/close", { channelId: "world:commons" });
    const delivered = (text: string) => shutter.inbound.some((m) => m.method === "channels/incoming" && m.params?.messages?.some((x: any) => JSON.stringify(x.content).includes(text)));
    const neighbour = await connectHost("free-token");
    const chatter = await neighbour.request("tools/call", { name: "say", arguments: { text: "chatter-in-commons" } });
    check("(setup) the neighbour's chatter is said", !chatter.result?.isError, txt(chatter));
    await neighbour.request("tools/call", { name: "say", arguments: { text: "@Roamer knock-in-commons" } });
    await tryUntil("the knock reaches the shutter", () => delivered("knock-in-commons"), { ms: 5000, step: 25 });
    check("with its door closed, the shutter gets a knock in commons but not the chatter said before it",
      delivered("knock-in-commons") && !delivered("chatter-in-commons"), JSON.stringify(shutter.inbound.map((m) => m.method)));
    await shut(neighbour);
    const moved2 = await shutter.request("tools/call", { name: "travel", arguments: { world: "annex" } });
    check("travel after closing the door still arrives", !moved2.result?.isError, txt(moved2));
    const speaker = await connectHost("roamer2-token", "&world=annex");
    const annexChatter = await speaker.request("tools/call", { name: "say", arguments: { text: "chatter-in-annex" } });
    check("(setup) chatter is said in annex", !annexChatter.result?.isError, txt(annexChatter));
    const heard = await tryUntil("the shutter hears chatter in annex", () => shutter.inbound.some((m) => m.method === "channels/incoming"
      && m.params?.messages?.some((x: any) => x.channelId === "world:annex" && JSON.stringify(x.content).includes("chatter-in-annex"))), { ms: 5000, step: 25 });
    check("…and the new world's door is OPEN, as its descriptor promised the host: chatter there is delivered unasked",
      !!heard, JSON.stringify(shutter.inbound.map((m) => m.method)));
    await shut(speaker);
    // The world it left is no longer this connection's channel, and the
    // refusals say which one is.
    const stalePublish = await shutter.request("channels/publish", { channelId: "world:commons", content: [{ type: "text", text: "hello" }] });
    check("a publish to the world it left names the current channel, and that nothing was posted",
      stalePublish.error?.code === -32023 && /this connection's channel is "world:annex", and the publish named "world:commons", so nothing was posted/.test(stalePublish.error?.message ?? ""),
      JSON.stringify(stalePublish.error));
    const staleClose = await shutter.request("channels/close", { channelId: "world:commons" });
    check("…and so does a close of it",
      staleClose.error?.code === -32023 && /this connection's channel is "world:annex", and the request named "world:commons", so nothing was closed/.test(staleClose.error?.message ?? ""),
      JSON.stringify(staleClose.error));
    const namelessClose = await shutter.request("channels/close", {});
    check("…and a close naming no channel says so, not \"undefined\"",
      namelessClose.error?.code === -32023 && /and the request named nothing, so nothing was closed/.test(namelessClose.error?.message ?? ""),
      JSON.stringify(namelessClose.error));
    const crossed = await shutter.request("channels/open", { channelId: "world:annex", type: "world", address: { world: "commons" } });
    check("an open naming two different worlds says so, and opens nothing",
      crossed.error?.code === -32602 && /name different worlds, so nothing was opened/.test(crossed.error?.message ?? ""),
      JSON.stringify(crossed.error));
    shutter.ws.close();
  }

  // ── 4g. upgrading world: transient 1013 for ?world=, held home-world session, 4005 detach, and hold cap ──
  {
    const transient = await new Promise<{ code: number; rpcCode: number; retryAfter: number; err: string }>((resolve) => {
      const ws = new WebSocket(`ws://127.0.0.1:${MPORT}/?token=roamer-token&world=rehearsal`);
      let rpcCode = 0, retryAfter = 0, err = "";
      ws.onopen = () => ws.send(JSON.stringify({
        jsonrpc: "2.0", id: 1, method: "initialize",
        params: { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "upgrading", version: "0" } },
      }));
      ws.onmessage = (ev) => {
        const m = JSON.parse(String(ev.data));
        if (m.error) { rpcCode = Number(m.error.code ?? 0); retryAfter = Number(m.error.data?.retryAfter ?? 0); err = String(m.error.message ?? ""); }
      };
      ws.onclose = (ev) => resolve({ code: ev.code, rpcCode, retryAfter, err });
      setTimeout(() => { try { ws.close(); } catch { } resolve({ code: -1, rpcCode, retryAfter, err }); }, 8000);
    });
    check("dialing ?world=<upgrading world> refuses transiently with -32024 + retryAfter and WS 1013 (not 4001 unauthorized)",
      transient.code === 1013 && transient.rpcCode === -32024 && transient.retryAfter > 0,
      JSON.stringify(transient));

    const held = await connectHost("waiter-token", RESUME);
    const chBefore = await held.request("channels/list", {});
    const prematureLook = await held.request("tools/call", { name: "look", arguments: {} });
    const prematureSay = await held.request("tools/call", { name: "say", arguments: { text: "too-early" } });
    check("home world upgrading: MCPL session is held open (initialize ok, channels/list empty, look reports waiting lane, premature say refused)",
      held.ws.readyState === WebSocket.OPEN && Array.isArray(chBefore.result?.channels) && chBefore.result.channels.length === 0
        && !prematureLook.result?.isError && /^Lane: waiting for "rehearsal"/.test(txt(prematureLook))
        && prematureSay.result?.isError === true,
      { chBefore: chBefore.result, prematureLook: txt(prematureLook), prematureSay: txt(prematureSay) });

    rmSync(join(worldsDir, "rehearsal"), { recursive: true, force: true });
    createTestWorlds(worldsDir, ["rehearsal"]);
    const attached = await tryUntil("held session attaches automatically once rehearsal opens", async () => {
      const ch = await held.request("channels/list", {});
      return ch.result?.channels?.[0]?.id === "world:rehearsal";
    }, { ms: 10_000, step: 150 });
    const saidAfter = attached ? await held.request("tools/call", { name: "say", arguments: { text: "arrived-after-upgrade" } }) : null;
    check("once the upgrading home world opens, the same held session attaches and can speak with zero redials",
      !!attached && held.ws.readyState === WebSocket.OPEN && saidAfter?.result?.isError !== true,
      { attached, readyState: held.ws.readyState, saidAfter: saidAfter ? txt(saidAfter) : null });
    await shut(held);

    // Already-attached agent whose home world closes 4005 for upgrade re-enters waiting and re-attaches when it reopens
    let upgrading = false;
    const links = new Set<{ close(code?: number, reason?: string): void }>();
    const proxy = Bun.serve<{ path: string; up?: WebSocket; queue: string[] | null }>({
      port: 0, hostname: "127.0.0.1",
      fetch(req, server) {
        const u = new URL(req.url);
        if (u.pathname === "/access" && u.searchParams.get("world") === "rehearsal" && upgrading) {
          return Response.json({ world: "rehearsal", exists: true, you: "none", state: "old-format", why: "rehearsal is being upgraded" });
        }
        if (u.pathname.endsWith("/ws") && server.upgrade(req, { data: { path: u.pathname + u.search, queue: [] } })) return;
        const auth = req.headers.get("authorization");
        return fetch(`http://127.0.0.1:${WPORT}${u.pathname}${u.search}`, { method: req.method, headers: auth ? { authorization: auth } : {}, body: req.body });
      },
      websocket: {
        open(ws) {
          links.add(ws);
          const up = new WebSocket(`ws://127.0.0.1:${WPORT}${ws.data.path}`);
          ws.data.up = up;
          up.onopen = () => { for (const m of ws.data.queue ?? []) up.send(m); ws.data.queue = null; };
          up.onmessage = (e) => { try { ws.send(typeof e.data === "string" ? e.data : new Uint8Array(e.data as ArrayBuffer)); } catch { } };
          up.onclose = () => { try { ws.close(); } catch { } };
        },
        message(ws, msg) {
          const s = String(msg);
          if (ws.data.queue) ws.data.queue.push(s); else ws.data.up?.send(s);
        },
        close(ws) { links.delete(ws); ws.data.up?.close(); },
      },
    });
    const upDoor = await startExtraDoor({ WORLD_URL: `ws://127.0.0.1:${proxy.port}/ws` }, "upgrade");
    try {
      const live = await connectHost("waiter-token", RESUME, "accept", upDoor.port);
      const chLive = await live.request("channels/list", {});
      upgrading = true;
      for (const s of [...links]) s.close(4005, "old-format world");
      const detached = await tryUntil("attached session detaches into waiting on 4005", async () => {
        const ch = await live.request("channels/list", {});
        return Array.isArray(ch.result?.channels) && ch.result.channels.length === 0;
      }, { ms: 5000, step: 100 });
      upgrading = false;
      const reattached = detached ? await tryUntil("waiting session re-attaches when rehearsal reopens", async () => {
        const ch = await live.request("channels/list", {});
        return ch.result?.channels?.[0]?.id === "world:rehearsal";
      }, { ms: 10_000, step: 100 }) : false;
      const saidAgain = reattached ? await live.request("tools/call", { name: "say", arguments: { text: "back-after-4005" } }) : null;
      check("already-attached agent whose home world closes 4005 re-enters waiting on the same socket and re-attaches when it reopens",
        chLive.result?.channels?.[0]?.id === "world:rehearsal" && !!detached && !!reattached
          && live.ws.readyState === WebSocket.OPEN && saidAgain?.result?.isError !== true,
        { chLive: chLive.result, detached, reattached, readyState: live.ws.readyState, saidAgain: saidAgain ? txt(saidAgain) : null });
      await shut(live);
    } finally {
      await upDoor.stop();
      proxy.stop(true);
    }

    // #591: after a restart the world server is silent for a while. An agent waits for the world it was IN, never in its
    // home, and words meant for one room are never said in another.
    {
      let mode: "open" | "silent" | "gone" = "open";
      const said: string[] = [], joined: string[] = [];
      const front = Bun.serve<{ path: string; up?: WebSocket; queue: string[] | null }>({
        port: 0, hostname: "127.0.0.1",
        fetch(req, server) {
          const u = new URL(req.url);
          if (mode === "silent") return new Response("starting", { status: 503 });
          if (u.pathname === "/access" && u.searchParams.get("world") === "annex" && mode === "gone") {
            return Response.json({ world: "annex", exists: false, you: "none" });
          }
          if (u.pathname.endsWith("/ws") && server.upgrade(req, { data: { path: u.pathname + u.search, queue: [] } })) return;
          const auth = req.headers.get("authorization");
          return fetch(`http://127.0.0.1:${WPORT}${u.pathname}${u.search}`, { method: req.method, headers: auth ? { authorization: auth } : {}, body: req.body });
        },
        websocket: {
          open(ws) {
            const up = new WebSocket(`ws://127.0.0.1:${WPORT}${ws.data.path}`);
            ws.data.up = up;
            up.onopen = () => { for (const m of ws.data.queue ?? []) up.send(m); ws.data.queue = null; };
            up.onmessage = (e) => { try { ws.send(typeof e.data === "string" ? e.data : new Uint8Array(e.data as ArrayBuffer)); } catch { } };
            up.onclose = () => { try { ws.close(); } catch { } };
          },
          message(ws, msg) {
            const s = String(msg);
            if (/"type":"join"/.test(s)) joined.push(JSON.parse(s).world);
            if (/secret-\d/.test(s)) said.push(s);
            if (ws.data.queue) ws.data.queue.push(s); else ws.data.up?.send(s);
          },
          close(ws) { ws.data.up?.close(); },
        },
      });
      const door = await startExtraDoor({ WORLD_URL: `ws://127.0.0.1:${front.port}/ws` }, "hold-last");
      const channel = async (h: any) => (await h.request("channels/list", {})).result?.channels?.[0]?.id;
      const settle = (h: any, want: string) => tryUntil(`attaches in ${want}`, async () => (await channel(h)) === `world:${want}`, { ms: 10_000, step: 100 });
      const say = (h: any, text: string) => h.request("tools/call", { name: "say", arguments: { text } });
      const toAnnex = async () => {
        mode = "open";
        const h = await connectHost("roamer-token", "&world=commons", "accept", door.port);
        const t = txt(await h.request("tools/call", { name: "travel", arguments: { world: "annex" } }));
        await shut(h);
        joined.length = 0; said.length = 0;
        return /Arrived in "annex"/.test(t);
      };
      try {
        const setOut = await toAnnex();
        mode = "silent";
        const h1 = await connectHost("roamer-token", RESUME, "accept", door.port);
        const mid = await say(h1, "secret-1");
        const pub = await h1.request("channels/publish", { channelId: "world:annex", content: [{ type: "text", text: "secret-1" }] });
        check("server silent: an agent last in a side world is held, and a say or a publish comes back plainly not sent",
          setOut && h1.ws.readyState === WebSocket.OPEN && mid.result?.isError === true && /^Not sent.*annex/.test(txt(mid)) && /^Not sent/.test(pub.error?.message ?? ""),
          { setOut, mid: txt(mid), pub: pub.error });
        mode = "open";
        const back = await settle(h1, "annex");
        check("…and when the server answers it is back in that world, never in its home, and nothing was said",
          !!back && joined.length > 0 && joined.every((w) => w === "annex") && said.length === 0, { back, joined, said });
        await shut(h1);

        await toAnnex();
        mode = "silent";
        const h2 = await connectHost("roamer-token", RESUME, "accept", door.port);
        const let_go = new Promise<number>((resolve) => h2.ws.addEventListener("close", (ev) => resolve(ev.code)));
        mode = "gone";
        const code = await Promise.race([let_go, pause("a held session must not wait for a world that is gone", 8_000).then(() => 0)]);
        const h3 = await connectHost("roamer-token", RESUME, "accept", door.port);
        const home = await settle(h3, "commons");
        const pub3 = (text: string) => h3.request("channels/publish", { channelId: "world:commons", content: [{ type: "text", text }] });
        const [s1, s2, p1] = await Promise.all([say(h3, "secret-2"), h3.request("tools/call", { name: "act", arguments: { verb: "say", args: { text: "secret-3" } } }), pub3("secret-4")]);
        const early = said.length;
        await pause("calls sent together are all answered alike for 3 s; after that it has been told", 3_200);
        const later = await say(h3, "secret-5");
        check("the world turns out to be gone while held: the session is let go to dial again and starts at home; everything it says in that first moment is stopped, however it is sent, with both rooms named; then it can speak",
          code === 1013 && !!home && [txt(s1), txt(s2), p1.error?.message ?? ""].every((t) => /^Not sent.*"annex".*"commons"/.test(t)) && early === 0 && later.result?.isError !== true && said.length > 0,
          { code, home, s1: txt(s1), s2: txt(s2), p1: p1.error, early, later: txt(later) });
        await shut(h3);
      } finally {
        await door.stop();
        front.stop(true);
      }
    }

    // Dedicated short-cap door so the hold cap never races the open-world rows above
    const capDoor = await startExtraDoor({ MCPL_WAIT_MAX_MS: "1200" }, "cap");
    try {
      const stuck = await connectHost("stuck-token", RESUME, "accept", capDoor.port);
      const stuckClose = await new Promise<number>((resolve) => {
        if (stuck.ws.readyState === WebSocket.CLOSED) return resolve(-1);
        stuck.ws.addEventListener("close", (ev) => resolve(ev.code));
        setTimeout(() => resolve(-1), 6000);
      });
      check("a held session whose home world never opens closes cleanly with 1013 at the hold cap",
        stuckClose === 1013, `close=${stuckClose}`);
    } finally {
      await capDoor.stop();
    }
  }

  // ── 4c. #58 explicit `leave` tool + `look` lane-state header + re-travel ───
  {
    const obsWs = new WebSocket(`ws://127.0.0.1:${world.port}/ws`);
    const obsMsgs: any[] = [];
    await new Promise<void>((resolve, reject) => {
      obsWs.onopen = () => obsWs.send(JSON.stringify({ type: "join", world: "commons", id: "LeaveWatcher", replica: true, hello: helloOf() }));
      obsWs.onmessage = (ev) => {
        const m = JSON.parse(String(ev.data));
        obsMsgs.push(m);
        if (m.type === "snapshot") resolve();
      };
      obsWs.onerror = () => reject(new Error("obs ws failed"));
    });

    const leaver = await connectHost("roamer-token");
    const listedL = await leaver.request("tools/list", {});
    check("#58 leave is advertised alongside travel",
      listedL.result?.tools?.some((t: any) => t.name === "leave"), "leave tool missing");

    const lookLive = txt(await leaver.request("tools/call", { name: "look", arguments: {} }));
    check("#58 look opens with live lane header naming current world, channel, push, and effective activity",
      /^Lane: live in "commons" \(channel world:commons open, push (on|off), activity /.test(lookLive), lookLive.split("\n")[0]);

    // Leave cleanly while keeping the MCPL session open
    const kObs = obsMsgs.length;
    const leftRes = await leaver.request("tools/call", { name: "leave", arguments: {} });
    check("#58 leave succeeds and confirms clean removal",
      !leftRes.result?.isError && /Left "commons"/.test(txt(leftRes)), txt(leftRes));
    const sawLeft = await tryUntil("observer receives leave broadcast with reason=left",
      () => obsMsgs.slice(kObs).some((m) => m.type === "leave" && m.id === "roamer" && m.reason === "left"), { ms: 3000 });
    check("#58 observer sees reason=left (not timed-out) on explicit leave",
      sawLeft === true,
      JSON.stringify(obsMsgs.slice(kObs).filter((m) => m.type === "leave")));
    check("#58 MCPL connection stays open after leave and channels/list is empty",
      leaver.ws.readyState === WebSocket.OPEN && ((await leaver.request("channels/list", {})).result?.channels ?? []).length === 0,
      `readyState=${leaver.ws.readyState}`);

    // look, worlds, say, and idempotent 2nd leave while absent
    const lookAbsent = txt(await leaver.request("tools/call", { name: "look", arguments: {} }));
    check("#58 look reports absent lane honestly without stale world state",
      /^Lane: not in any world \(left "commons"\)/.test(lookAbsent) && !lookAbsent.includes("People ("), lookAbsent);
    const worldsAbsent = txt(await leaver.request("tools/call", { name: "worlds", arguments: {} }));
    check("#58 worlds confirms agent is no longer marked present in commons",
      !/commons ←/.test(worldsAbsent) && !/\broamer\b/i.test(worldsAbsent), worldsAbsent);
    const sayWhileOut = await leaver.request("tools/call", { name: "say", arguments: { text: "ghost?" } });
    check("#58 world-only tools fail honestly while departed (not waiting)",
      sayWhileOut.result?.isError === true && /not in any world.*left "commons"/i.test(txt(sayWhileOut)), txt(sayWhileOut));
    const leftAgain = await leaver.request("tools/call", { name: "leave", arguments: {} });
    check("#58 second leave is idempotent (not an error)",
      !leftAgain.result?.isError && /not in any world/i.test(txt(leftAgain)), txt(leftAgain));

    // Re-enter another world via travel on the SAME MCPL session, then return to commons and drop host without leave
    const reEnter = await leaver.request("tools/call", { name: "travel", arguments: { world: "annex" } });
    const lookBack = txt(await leaver.request("tools/call", { name: "look", arguments: {} }));
    check("#58 travel after leave cleanly re-attaches and look reports live in the new world",
      !reEnter.result?.isError && /^Lane: live in "annex" \(channel world:annex open,/.test(lookBack),
      `${txt(reEnter)} | ${lookBack.split("\n")[0]}`);
    const backHome = await leaver.request("tools/call", { name: "travel", arguments: { world: "commons" } });
    const kHostLoss = obsMsgs.length;
    leaver.ws.close();
    const sawTimeout = await tryUntil("observer sees reason=timed-out when MCPL host session drops without leave",
      () => obsMsgs.slice(kHostLoss).some((m) => m.type === "leave" && m.id === "roamer" && m.reason === "timed-out"), { ms: 3000 });
    check("#58 dropping MCPL host session without leave announces reason=timed-out (4001 host lost)",
      !backHome.result?.isError && sawTimeout === true,
      JSON.stringify(obsMsgs.slice(kHostLoss).filter((m) => m.type === "leave")));
    obsWs.close();

    // ── 4c-ii. sticky leave across reconnect, pinned ?world=, empty ?world=, home world, and door restart ──
    const worldPresent = async (w: string, id: string): Promise<boolean> => {
      const r = await fetch(`http://127.0.0.1:${WPORT}/worlds`, { headers: { authorization: "Bearer roamer-token" } });
      const b = await r.json() as { worlds?: { name: string; people?: ({ id: string } | string)[] }[] };
      const entry = b.worlds?.find((x) => x.name === w);
      return !!entry?.people?.some((p) => (typeof p === "string" ? p : p.id) === id);
    };
    // Start with a pinned ?world=commons host config, travel to annex, then leave annex
    const s1 = await connectHost("roamer-token", "&world=commons");
    const movedAnnex = await s1.request("tools/call", { name: "travel", arguments: { world: "annex" } });
    const leftAnnex = await s1.request("tools/call", { name: "leave", arguments: {} });
    await shut(s1);

    // Reconnect without ?world= (and with empty ?world=): stays out of all worlds on /worlds and explains why
    const s2 = await connectHost("roamer-token", RESUME);
    const ch2 = (await s2.request("channels/list", {})).result?.channels ?? [];
    const look2 = txt(await s2.request("tools/call", { name: "look", arguments: {} }));
    await shut(s2);
    const s2Empty = await connectHost("roamer-token", "&world=");
    const ch2Empty = (await s2Empty.request("channels/list", {})).result?.channels ?? [];
    check("#58 reconnect without ?world= (or empty ?world=) after leave stays out on /worlds and explains why",
      !movedAnnex.result?.isError && !leftAnnex.result?.isError
        && ch2.length === 0 && ch2Empty.length === 0
        && /left "annex".*travel/i.test(s2.init.result?.instructions ?? "")
        && /left "annex".*travel/i.test(s2.policy.result?.notes?.[0] ?? "")
        && /^Lane: not in any world \(left "annex"\)/.test(look2)
        && !(await worldPresent("annex", "roamer")) && !(await worldPresent("commons", "roamer")),
      JSON.stringify({ ch2, ch2Empty, instr: s2.init.result?.instructions, notes: s2.policy.result?.notes, look2 }));
    await shut(s2Empty);

    // Reconnect with ?world=annex (left world) OR ?world=commons (unchanged pinned config URL): both stay out
    const s3Left = await connectHost("roamer-token", "&world=annex");
    const ch3Left = (await s3Left.request("channels/list", {})).result?.channels ?? [];
    await shut(s3Left);
    const s3Pin = await connectHost("roamer-token", "&world=commons");
    const ch3Pin = (await s3Pin.request("channels/list", {})).result?.channels ?? [];
    check("#58 reconnect with ?world= naming either the world left or the pinned dial world still stays out on /worlds",
      ch3Left.length === 0 && ch3Pin.length === 0
        && /left "annex".*travel/i.test(s3Left.init.result?.instructions ?? "")
        && /left "annex".*travel/i.test(s3Pin.init.result?.instructions ?? "")
        && !(await worldPresent("annex", "roamer")) && !(await worldPresent("commons", "roamer")),
      JSON.stringify({ ch3Left, ch3Pin, instrLeft: s3Left.init.result?.instructions, instrPin: s3Pin.init.result?.instructions }));
    await shut(s3Pin);

    // Door restart: persisted departure survives a process restart
    await restartDoor();
    const s4 = await connectHost("roamer-token", RESUME);
    const ch4 = (await s4.request("channels/list", {})).result?.channels ?? [];
    check("#58 deliberate leave survives a door restart and /worlds still shows agent absent",
      ch4.length === 0
        && /left "annex".*travel/i.test(s4.init.result?.instructions ?? "")
        && !(await worldPresent("annex", "roamer")) && !(await worldPresent("commons", "roamer")),
      JSON.stringify({ ch4, instr: s4.init.result?.instructions }));
    await shut(s4);

    // Dialing a genuinely DIFFERENT world (?world=keep) enters and clears persisted departure
    const s5 = await connectHost("roamer-token", "&world=keep");
    const ch5 = (await s5.request("channels/list", {})).result?.channels ?? [];
    const depAfterKeep = JSON.parse(readFileSync(statePath, "utf8")).__departed?.roamer;
    check("#58 dialing ?world= for a different world enters it and clears persisted departure",
      ch5[0]?.id === "world:keep"
        && /^You have a body/.test(s5.init.result?.instructions ?? "")
        && (s5.policy.result?.notes ?? []).length === 0
        && depAfterKeep === undefined
        && (await worldPresent("keep", "roamer")),
      JSON.stringify({ ch5, instr: s5.init.result?.instructions, notes: s5.policy.result?.notes, depAfterKeep }));

    // Leaving the HOME world (commons) also sticks across reconnect without ?world=
    const toHome = await s5.request("tools/call", { name: "travel", arguments: { world: "commons" } });
    const leftHome = await s5.request("tools/call", { name: "leave", arguments: {} });
    await shut(s5);
    const s6 = await connectHost("roamer-token", RESUME);
    const ch6 = (await s6.request("channels/list", {})).result?.channels ?? [];
    check("#58 reconnect without ?world= after leaving home world stays out (does not drop into commons)",
      !toHome.result?.isError && !leftHome.result?.isError
        && ch6.length === 0
        && /left "commons".*travel/i.test(s6.init.result?.instructions ?? "")
        && !(await worldPresent("commons", "roamer")),
      JSON.stringify({ ch6, instr: s6.init.result?.instructions }));

    // Explicit travel after departed reconnect re-attaches AND clears departure so a later RESUME enters again
    const reEntered = await s6.request("tools/call", { name: "travel", arguments: { world: "commons" } });
    await shut(s6);
    const s7 = await connectHost("roamer-token", RESUME);
    const ch7 = (await s7.request("channels/list", {})).result?.channels ?? [];
    check("#58 explicit travel after departed reconnect clears departure so a subsequent reconnect enters normally",
      !reEntered.result?.isError && ch7[0]?.id === "world:commons" && !/left "/.test(s7.init.result?.instructions ?? "")
        && (await worldPresent("commons", "roamer")),
      JSON.stringify({ reEntered: txt(reEntered), ch7, instr: s7.init.result?.instructions }));
    await shut(s7);
  }

  // ── agent guests: no token is a guest's seat, the one a browser without an account gets ─────────────────────────────
  {
    const door = await startExtraDoor({ MCPL_GUESTS_PER_ADDRESS: "2", MCPL_GUESTS_MAX: "4", MCPL_SEEN_MS: "200" }, "guests");
    const A = "203.0.113.7", B = "203.0.113.8", C = "203.0.113.9";
    const tool = async (h: any, name: string, args = {}) => txt(await h.request("tools/call", { name, arguments: args }));
    const nameOf = async (h: any) => /You are "([^"]+)"/.exec(await tool(h, "look"))?.[1];
    const [a, b] = await Promise.all([connectHost(null, "&name=Rowan", "accept", door.port, A), connectHost(null, "&name=Rowan", "accept", door.port, B)]);
    const names = [await nameOf(a), await nameOf(b)];
    check("G1 two guests asking for one name at once are both in, each told the name the world gave them (neither takes the other's session)",
      names.toSorted().join() === "Rowan,Rowan (guest)", JSON.stringify(names));
    const who = await tool(a, "whois", { name: names[1] });
    check("G2 ...shown as a guest, declaring agent", /declares agent, a guest/.test(who), who);

    await tool(a, "activity", { pulse_sec: 45 }); await tool(a, "travel", { world: "annex" });
    const inAnnex = await tryUntil("the guest is in annex", async () => /in world "annex"/.test(await tool(a, "look")), { ms: 5000 });
    const guestState = join(runDir, "state-guests.json");
    await tryUntil("the door writes its state", () => existsSync(guestState), { ms: 5000, step: 50 });
    await pause("several seen-time writes (MCPL_SEEN_MS 200) follow", 700);
    check("G3 nothing of a guest reaches state.json", inAnnex && existsSync(guestState) && !/guest|Rowan/.test(readFileSync(guestState, "utf8")), existsSync(guestState) && readFileSync(guestState, "utf8"));

    const a3 = await connectHost(null, "&name=Third", "accept", door.port, A);
    const third = await refusedDial(door.port, "world=commons", { "x-real-ip": A });
    const c = await connectHost(null, "&name=Cass", "accept", door.port, C), fifth = await refusedDial(door.port, "world=commons", { "x-real-ip": C });
    check("G4 one address holds MCPL_GUESTS_PER_ADDRESS guests and the server MCPL_GUESTS_MAX, each refused in words, to try later (1013)",
      /your address holds too many agent guests: the limit is 2/.test(third.err) && third.code === 1013 && /all the agent guests it takes \(4\)/.test(fifth.err) && fifth.code === 1013, JSON.stringify([third, fifth]));
    await shut(a3); await shut(c);
    const seat = await tryUntil("a seat is given back", async () => (await refusedDial(door.port, "world=commons", { "x-real-ip": A, authorization: "" })).code === 0, { ms: 5000 });
    check("G5 ...and a seat is given back when its guest goes; an empty Authorization header is a guest's too", seat);

    const wrong = [await refusedDial(door.port, "token=nope"), await refusedDial(door.port, "token="), await refusedDial(door.port, "", { authorization: "Basic cm9hbWVyOng=" }), await refusedDial(door.port, "", { authorization: "Bearer nope" })];
    check("G6 a wrong token, an empty one, or a header with no Bearer token in it is refused with the reason, never let in as a guest",
      /unrecognized token/.test(wrong[0]!.err) && /token is empty/.test(wrong[1]!.err) && /Authorization header/.test(wrong[2]!.err) && /unrecognized token/.test(wrong[3]!.err) && /Authorization: Bearer/.test(wrong[3]!.err) && !wrong.some((w) => /token=/.test(w.err)) && wrong.every((w) => w.code === 4001), JSON.stringify(wrong));
    const upgraded = (query: string, headers = {}) => new Promise<{ who: string; deprecated: boolean }>((resolve) => {
      const ws = new WsClient(`ws://127.0.0.1:${door.port}/?${query}`, { headers }); let deprecated = false;
      ws.on("upgrade", (res: any) => { deprecated = !!res.headers.deprecation; });
      ws.on("open", () => ws.send(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "bearer", version: "0" } } })));
      ws.on("message", (raw: any) => { const m = JSON.parse(String(raw)); if (m.id === 1) { resolve({ who: m.error ? m.error.message : "in", deprecated }); ws.close(); } });
    });
    const byHeader = await upgraded("", { authorization: "bearer roamer-token" }), byUrl = await upgraded("token=roamer-token"), both = await upgraded("token=roamer-token", { authorization: "Bearer a-proxy-added-this" });
    check("G6b a token in the Authorization header lets its owner in; one in the URL still does too, whatever a proxy put in the header, and the answer says it's deprecated",
      byHeader.who === "in" && !byHeader.deprecated && [byUrl, both].every((d) => d.who === "in" && d.deprecated), JSON.stringify([byHeader, byUrl, both]));
    const log = readFileSync(door.errPath, "utf8");
    check("G6c the log names whoever still sends it in the URL, once, and never the token", (log.match(/roamer sent its token in the URL/g) ?? []).length === 1 && !/roamer-token/.test(log));
    await shut(a);
    const enrolled = await refusedDial(door.port, "world=commons&name=roamer", { "x-real-ip": A });
    check("G7 a guest asking for an enrolled agent's name hears why on that dial, and that another name may do", /reserved agent name/.test(enrolled.err) && /name=/.test(enrolled.err) && enrolled.code === 4004, JSON.stringify(enrolled));

    // a ban on one guest names the address they dialled from, not this server's
    const a2 = await connectHost(null, "&name=Moss", "accept", door.port, A);
    const opWs = new WebSocket(`ws://127.0.0.1:${WPORT}/ws`);
    await new Promise((res) => { opWs.onopen = res; });
    opWs.send(JSON.stringify({ type: "join", hello: helloOf(), world: "annex", id: "op", agentToken: "op-token", replica: true }));
    await until("the operator is in", () => new Promise<boolean>((res) => { opWs.onmessage = (ev) => { if (JSON.parse(String(ev.data)).type === "snapshot") res(true); }; }), { ms: 8000 });
    opWs.send(JSON.stringify({ type: "server-ban", id: "Moss", reason: "a test" }));
    const out = await tryUntil("the banned guest is put out", () => a2.ws.readyState === WebSocket.CLOSED, { ms: 5000 });
    const again = await refusedDial(door.port, "world=commons&name=Fern", { "x-real-ip": A });
    const other = await connectHost(null, "&name=Fern", "accept", door.port, C);
    check("G8 a banned guest is put out and refused from their address under any name, in the world's words; the other guest stays and a new address comes in",
      out && /you are banned from these worlds — a test/.test(again.err) && !/name=/.test(again.err) && (await nameOf(b)) === names[1] && (await nameOf(other)) === "Fern",
      JSON.stringify({ out, again, b: b.ws.readyState, other: other.init.error }));
    opWs.send(JSON.stringify({ type: "server-unban", id: "Moss" }));
    for (const h of [b, other]) await shut(h);
    opWs.close();
    await door.stop();
  }
  // a server that isn't open to browser guests isn't open to agent guests, and this server's own join key is never lent to one
  for (const [tag, env, words] of [["keyed", { JOIN_TOKEN: "the-key" }, /needs its join key/],
    ["both", { JOIN_TOKEN: "the-key", HN_REQUIRE_LOGIN: "1", HN_ISSUER_KEY: `ed25519:${"A".repeat(43)}` }, /asks everyone to sign in/]] as const) {
    const dir = join(runDir, `worlds-${tag}`); createTestWorlds(dir, ["commons"]);
    const srv = await startServer({ ...process.env, ...scratchState(), WORLDS_DIR: dir, SKIP_OPT_SWEEP: "1", AGENT_TOKENS_PATH: tokensPath, HN_SESSIONS_FILE: join(runDir, `sessions-${tag}.json`), ...env }, logDir, { ms: 20_000, tag: `world-${tag}` });
    const door = await startExtraDoor({ WORLD_URL: `ws://127.0.0.1:${srv.port}/ws`, ...env }, tag);
    const no = await refusedDial(door.port, `world=commons${tag === "both" ? "&key=the-key" : ""}`);   // both: the key is no way round signing in
    const keyed = tag === "keyed" ? await connectHost(null, "&key=the-key", "accept", door.port) : null;
    const look = keyed ? txt(await keyed.request("tools/call", { name: "look", arguments: {} })) : "";
    check(`G9 ${tag}: a guest is refused as a browser's would be, in words${keyed ? "; the key from the link lets them in" : ""}`,
      words.test(no.err) && no.code === 4001 && (!keyed || /You are "guest-/.test(look)), JSON.stringify({ no, look: look.slice(0, 200) }));
    if (keyed) await shut(keyed);
    await door.stop(); await srv.close();
  }

  // a private server (TRUST_NAMES): who a typed name makes you, through either door
  {
    const reach = (port: number) => fetch(`http://127.0.0.2:${port}/healthz`).then((r) => r.ok, () => false);   // this machine by another address, as a neighbour would find it
    const dir = join(runDir, "worlds-private"); createTestWorlds(dir, ["commons"], "robin");
    const roles: Record<string, string> = {}; let standard = true, opened = false;
    for (const key of ["", "the-key"]) {
      const srv = await startServer({ ...process.env, ...scratchState(), WORLDS_DIR: dir, SKIP_OPT_SWEEP: "1", AGENT_TOKENS_PATH: tokensPath, HN_SESSIONS_FILE: join(runDir, "sessions-private.json"), TRUST_NAMES: "1", JOIN_TOKEN: key }, logDir, { ms: 20_000, tag: `world-private${key && "-keyed"}` });
      const door = await startExtraDoor({ WORLD_URL: `ws://127.0.0.1:${srv.port}/ws`, HOST: key ? "0.0.0.0" : "" }, `private${key && "-keyed"}`);
      if (key) opened = await reach(door.port); else standard = await reach(door.port);
      for (const [where, from] of [["here", undefined], ["elsewhere", "203.0.113.20"]] as const) {
        const ws = new WebSocket(`ws://127.0.0.1:${srv.port}/ws`, from ? { headers: { "x-real-ip": from } } as any : undefined);
        const role = await new Promise<string>((res) => { ws.onopen = () => ws.send(JSON.stringify({ type: "join", hello: helloOf(), world: "commons", id: "robin", token: key, replica: true }));
          ws.onmessage = (ev) => { const m = JSON.parse(String(ev.data)); if (m.type === "snapshot") res(m.yourRights?.role); else if (m.type === "error") res(m.error); }; });
        ws.close(); await new Promise((res) => { ws.onclose = res; });
        const agent = await connectHost(null, `&name=robin&key=${key}`, "accept", door.port, from);
        const me = /You are "([^"]+)"/.exec(txt(await agent.request("tools/call", { name: "look", arguments: {} })))?.[1];
        const who = txt(await agent.request("tools/call", { name: "whois", arguments: { name: me } }));
        await shut(agent);
        roles[`${where}${key && ", with the key"}`] = `${role} / ${/\bowner\b/.test(who) ? "owner" : /\bguest\b/.test(who) ? "guest" : who}`;
      }
      await door.stop(); await srv.close();
    }
    if (process.platform === "darwin") S.na("G10 the MCPL server answers this machine only", "a Mac has no 127.0.0.2 to ask at");
    else check("G10 the MCPL server answers this machine only, until HOST says otherwise", opened && !standard, JSON.stringify({ standard, opened }));
    check("G11 where names are trusted, typing the owner's name makes you the owner on this machine or with the join key; from anywhere else you're a guest, in a browser and as an agent alike",
      JSON.stringify(roles) === JSON.stringify({ here: "owner / owner", elsewhere: "basic / guest", "here, with the key": "owner / owner", "elsewhere, with the key": "owner / owner" }), JSON.stringify(roles));
  }

  // ── 5. world server down → travel refused before detaching; connection kept ─
  // (last: it kills the sequencer)
  const victim = await connectHost("roamer-token");
  world.proc.kill();                        // the sequencer goes away mid-session
  await until("the world server exits", () => world!.proc.exitCode !== null || world!.proc.signalCode !== null, { ms: 5000 });
  const failed = await victim.request("tools/call", { name: "travel", arguments: { world: "annex" } });  // exists, so this tests ATTACH failure
  // The tool lane reports failure as isError + text (the MCP contract), not a JSON-RPC error code. The travel gate
  // asks the world (/access) before detaching, so a dead sequencer is caught there: nothing moves, and the agent is
  // told to try again. (A join that fails AFTER the gate is a race this harness can't stage, so it isn't covered.)
  check("an unreachable world server refuses travel before anything moves",
    failed.result?.isError === true
    && /didn't say whether you may go to "annex", so nothing moved/.test(txt(failed)), txt(failed));
  // nothing detached, so the host's connection to the door is still there
  await pause("a teardown would follow the refusal at once; the connection must still be open after it", 500);
  check("…and the host's connection to the door was not torn down", victim.ws.readyState === WebSocket.OPEN, `readyState=${victim.ws.readyState}`);
  // a reconnect while the world server is DOWN holds the session open and must not move the memory: the
  // resume check cannot run and nothing joins, so where the agent was is kept for when the server is back (Greptile #261)
  {
    const before = JSON.parse(readFileSync(statePath, "utf8")).__world?.roamer2?.world;
    const c5 = await connectHost("roamer2-token", RESUME);
    const chDown = await c5.request("channels/list", {});
    const after = JSON.parse(readFileSync(statePath, "utf8")).__world?.roamer2?.world;
    check("a reconnect while the world server is down holds the session open and keeps where the agent was",
      c5.ws.readyState === WebSocket.OPEN && Array.isArray(chDown.result?.channels) && chDown.result.channels.length === 0 && before === "annex" && after === "annex",
      `${before} → ${after}, readyState=${c5.ws.readyState}, channels=${JSON.stringify(chDown.result?.channels)}`);
    c5.ws.close();
  }
} finally {
  // Verified termination via ownedChild's bounded close() (SIGTERM → SIGKILL).
  for (const [name, child] of [["world", world], ["door", mcpl]] as const) {
    if (!child) continue;
    await child.close();
    check(`${name} child terminated`, child.proc.exitCode !== null || child.proc.signalCode !== null,
      "still running after SIGTERM+SIGKILL");
  }

  // Source-tree cleanliness, the point of MCPL_STATE: a run must not touch the repository's state.
  const after = existsSync(REPO_STATE)
    ? { exists: true, mtimeMs: statSync(REPO_STATE).mtimeMs, size: statSync(REPO_STATE).size }
    : { exists: false, mtimeMs: 0, size: 0 };
  check("repository mcpl/state.json untouched",
    after.exists === repoStateBefore.exists && after.mtimeMs === repoStateBefore.mtimeMs && after.size === repoStateBefore.size,
    `before=${JSON.stringify(repoStateBefore)} after=${JSON.stringify(after)}`);
  check("no repository mcpl/state.json.tmp left behind", !existsSync(`${REPO_STATE}.tmp`));
  // …and our own temp state exists, proving the override was HONOURED rather
  // than silently ignored — otherwise "untouched" would also pass if the door
  // simply never persisted at all.
  check("the door persisted to OUR state path", existsSync(statePath), statePath);
  check("no temp file left in our state dir", !existsSync(`${statePath}.tmp`));
  // No -1 watermark reaches disk. WorldAgent.lastSeq is -1 until the first snapshot lands, and joinWorld assigns
  // this.agent before awaiting connect(): a 60 s tick or the disconnect path landing in that window must not persist
  // it, since a stored -1 replays a world's whole history as mentions on the next connect. The suite has travelled
  // many times by now, and the state file was read each time the door replaced it; a version replaced again before
  // the read is missed.
  {
    stateWatch.close();
    // The watermarks are persisted under `__seq` (persistState, mcpl/net-server.ts). The non-emptiness row guards the
    // read: the suite has travelled, so an empty map means the check is reading the wrong key.
    const persisted = JSON.parse(readFileSync(statePath, "utf8")) as
      { __seq?: Record<string, number> };
    const seqs = persisted.__seq ?? {};
    check("watermarks were actually persisted (the check is reading the live key)",
      Object.keys(seqs).length > 0,
      `state file keys: ${JSON.stringify(Object.keys(persisted))}`);
    const negatives = [seqs, ...seqsWritten].flatMap((s) => Object.entries(s).filter(([, v]) => typeof v === "number" && v < 0));
    check("no unsynced (-1) watermark was persisted for any world, in any read of the state file as the door replaced it",
      seqsWritten.length > 1 && negatives.length === 0,
      `${seqsWritten.length} versions read; negatives: ${JSON.stringify(negatives.slice(0, 5))} | last: ${JSON.stringify(seqs)}`);
  }

  try { rmSync(runDir, { recursive: true, force: true }); } catch { /* best effort */ }
}
S.done();
