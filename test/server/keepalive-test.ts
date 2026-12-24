// The MCPL door's keepalive must tolerate a thinking agent: survive missed pongs, reap only after the full grace window.
// The peer is a raw socket that completes the upgrade and never pongs (what a blocked event loop looks like); a `ws`
// client can't do this under Bun, which ignores `autoPong: false`. MCPL_PING_SEC/MCPL_PING_MISSES scale the timings down.

import { connect, type Socket } from "node:net";
import { randomBytes } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createTestWorlds, startServer, startMcpl } from "../harness/harness.ts";
import { suite } from "../gate/suite.ts";
import { until, tryUntil, pause } from "../gate/wait.ts";
import { helloOf } from "../../shared/protocol/hello.js";
import { WorldAgent } from "../../mcpl/agent.ts";

// MISSES is overridable so the suite can prove this test has teeth: run it
// with KEEPALIVE_MISSES=1 (the old single-miss behaviour) and the
// survive-a-miss assertion must FAIL.
const PING_SEC = 1, MISSES = Number(process.env.KEEPALIVE_MISSES ?? 5);
const worldsDir = mkdtempSync(join(tmpdir(), "eido-keepalive-"));
createTestWorlds(worldsDir, ["commons"]);   // joining never founds a world
// a scratch token registry: "dev-token" is in the tracked example, which the registry refuses to honour anywhere
const tokensPath = join(worldsDir, "tokens.json");
await Bun.write(tokensPath, JSON.stringify({ "keepalive-labtok": { id: "claude", name: "Claude", world: "commons" } }));
const S = suite("keepalive");
const check = (name: string, ok: unknown, extra?: unknown) => S.check(name, ok, extra);

let world: Awaited<ReturnType<typeof startServer>> | null = null;
let startedDoor: Awaited<ReturnType<typeof startMcpl>> | null = null;
let MPORT = 0;

/** Minimal masked client text frame (payloads here are well under 64KiB). */
function textFrame(s: string): Buffer {
  const body = Buffer.from(s, "utf8");
  const mask = randomBytes(4);
  const head = body.length < 126
    ? Buffer.from([0x81, 0x80 | body.length])
    : Buffer.concat([Buffer.from([0x81, 0xfe]), (() => { const b = Buffer.alloc(2); b.writeUInt16BE(body.length); return b; })()]);
  const masked = Buffer.alloc(body.length);
  for (let i = 0; i < body.length; i++) masked[i] = body[i]! ^ mask[i % 4]!;
  return Buffer.concat([head, mask, masked]);
}

type Peer = { sock: Socket; openedAt: number; closedAt: number; heard: string; send(s: string): void };
/** A peer that upgrades to websocket and then NEVER answers a ping. */
function deafPeer(): Promise<Peer> {
  return new Promise((res, rej) => {
    const sock = connect(MPORT, "127.0.0.1");
    const peer: Peer = {
      sock, openedAt: 0, closedAt: 0, heard: "",
      send: (s) => { try { sock.write(textFrame(s)); } catch { /* closing */ } },
    };
    let upgraded = false;
    const t = setTimeout(() => rej(new Error("upgrade timeout")), 6000);
    sock.on("connect", () => {
      sock.write(
        `GET /?token=keepalive-labtok HTTP/1.1\r\nHost: 127.0.0.1:${MPORT}\r\n` +
        `Upgrade: websocket\r\nConnection: Upgrade\r\n` +
        `Sec-WebSocket-Key: ${randomBytes(16).toString("base64")}\r\n` +
        `Sec-WebSocket-Version: 13\r\n\r\n`,
      );
    });
    // Server frames (including pings) are read and DELIBERATELY ignored.
    sock.on("data", (d) => {
      peer.heard += d.toString("latin1");
      if (!upgraded && d.toString("latin1").includes("101")) {
        upgraded = true; peer.openedAt = Date.now(); clearTimeout(t); res(peer);
      }
    });
    const gone = () => { if (!peer.closedAt) peer.closedAt = Date.now(); };
    sock.on("close", gone); sock.on("end", gone);
    sock.on("error", gone);
  });
}

const INIT = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize",
  params: { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "t", version: "0" } } });
const INITED = JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" });

/** Initialize, wait for the door's answer, then say initialized: a handshaken agent. */
async function handshake(p: Peer) {
  p.send(INIT);
  await until("the door answered initialize", () => p.heard.includes('"result"'));
  p.send(INITED);
}
try {
  world = await startServer({
    ...process.env, WORLDS_DIR: worldsDir, SKIP_OPT_SWEEP: "1", AGENT_TOKENS_PATH: tokensPath,
    PRESENCE_STALL_MS: "600",
  }, worldsDir, { from: 8957, ms: 20_000, tag: "world" });
  if (world.dead) throw new Error(`world server failed to start (exit ${world.proc.exitCode}); logs at ${world.logPath}`);
  startedDoor = await startMcpl({
    ...process.env, WORLD_URL: `ws://127.0.0.1:${world.port}/ws`,
    MCPL_PING_SEC: String(PING_SEC), MCPL_PING_MISSES: String(MISSES), MCPL_STALL_MISSES: "1",
    MCPL_TOKENS: tokensPath, MCPL_STATE: tokensPath + ".state.json",
  }, worldsDir, { from: world.port + 1, ms: 20_000, tag: "door" });
  if (startedDoor.dead) throw new Error(`MCPL door failed to start (exit ${startedDoor.proc.exitCode}); logs at ${startedDoor.logPath}`);
  MPORT = startedDoor.port;

  // Watch the world as a spectator so we can observe the MCPL agent's relayed presence and #530 stall frames.
  const openWorldSock = (id: string, opts: { spectate?: boolean; autoPong?: boolean } = {}) =>
    new Promise<{ ws: WebSocket; msgs: any[]; close(): void }>((resolve, reject) => {
      const ws = new WebSocket(`ws://127.0.0.1:${world!.port}/ws`);
      const msgs: any[] = [];
      let done = false;
      const timer = setTimeout(() => { if (!done) { done = true; reject(new Error(`${id} join timeout`)); } }, 8000);
      ws.onopen = () => ws.send(JSON.stringify({
        type: "join", world: "commons", id, replica: true, hello: helloOf(),
        ...(opts.spectate ? { spectate: true } : {}),
      }));
      ws.onmessage = (ev) => {
        const m = JSON.parse(String(ev.data));
        msgs.push(m);
        if (m.type === "ping" && opts.autoPong !== false) ws.send(JSON.stringify({ type: "pong" }));
        if (m.type === "snapshot" && !done) { done = true; clearTimeout(timer); resolve({ ws, msgs, close: () => { try { ws.close(); } catch {} } }); }
      };
      ws.onerror = (e) => { if (!done) { done = true; clearTimeout(timer); reject(e); } };
    });
  const watcher = await openWorldSock("watcher", { spectate: true, autoPong: true });
  const lastClaudeStalled = (from = 0) => {
    for (let i = watcher.msgs.length - 1; i >= from; i--) {
      const m = watcher.msgs[i];
      if (m?.type === "presence" && m.id === "claude" && typeof m.stalled === "boolean") return m.stalled;
    }
    return null;
  };
  const sawClaudePoseAway = (from = 0) =>
    watcher.msgs.slice(from).some((m) => m?.type === "frame" && m.poses?.claude?.presence === "away");
  const waitClaudeArrived = (from: number) =>
    tryUntil("claude arrived on the world", () => watcher.msgs.slice(from).some((m) => m.type === "arrive" && m.id === "claude"), { ms: 4000 });

  // ── a thinking agent: connected, handshaken, then silent ──
  const quietFrom = watcher.msgs.length;
  const quiet = await deafPeer();
  await handshake(quiet);
  check("a silent agent connects", quiet.closedAt === 0);
  await waitClaudeArrived(quietFrom);
  check("connected agent arrives without stalled flag (#530)", lastClaudeStalled(quietFrom) === null, lastClaudeStalled(quietFrom));

  // OLD behaviour reaped it here (one missed pong). It must survive, and (#530) broadcast presence {stalled: true} without overwriting pose.presence.
  await pause("two missed pings: the single-miss check reaped here, the grace window must not", PING_SEC * 1000 * 2 + 400);
  check("survives missed pongs that the old single-miss check would have killed",
    quiet.closedAt === 0,
    `died after ${((quiet.closedAt - quiet.openedAt) / 1000).toFixed(1)}s`);
  check("MCPL door marks silent host connection stalled (not voluntary away) before reaping (#530)",
    quiet.closedAt === 0 && lastClaudeStalled(quietFrom) === true && !sawClaudePoseAway(quietFrom),
    { stalled: lastClaudeStalled(quietFrom), poseAway: sawClaudePoseAway(quietFrom) });

  // ...but a peer that never answers at all IS still reaped, just later.
  await tryUntil("the deaf peer is reaped", () => quiet.closedAt !== 0, { ms: PING_SEC * 1000 * (MISSES + 3) });
  const lived = (quiet.closedAt - quiet.openedAt) / 1000;
  check("a genuinely unresponsive peer is still terminated", quiet.closedAt !== 0, "never closed");
  check(`reaped only near the end of the grace window (at least 70% of ${MISSES * PING_SEC}s, lived ${lived.toFixed(1)}s)`,
    quiet.closedAt !== 0 && lived >= MISSES * PING_SEC * 0.7,
    `lived ${lived.toFixed(1)}s`);
  quiet.sock.destroy();

  // ── an agent that TALKS is alive, pongs or not: inbound traffic is proof ──
  const chattyFrom = watcher.msgs.length;
  const chatty = await deafPeer();
  await handshake(chatty);
  await waitClaudeArrived(chattyFrom);
  const talk = setInterval(() => chatty.send(JSON.stringify({ jsonrpc: "2.0", id: 99, method: "tools/list" })),
    PING_SEC * 700);
  await pause("longer than the whole grace window: talking must keep it alive that long", PING_SEC * 1000 * (MISSES + 3));
  clearInterval(talk);
  check("an agent that keeps talking is never reaped, pongs or not",
    chatty.closedAt === 0, `died after ${((chatty.closedAt - chatty.openedAt) / 1000).toFixed(1)}s`);
  check("talking MCPL host never stalls (#530)",
    !watcher.msgs.slice(chattyFrom).some((m) => m.type === "presence" && m.id === "claude" && m.stalled === true),
    watcher.msgs.slice(chattyFrom).filter((m) => m.type === "presence" && m.id === "claude"));
  chatty.sock.destroy();

  // ── a connected host mid-think (zero JSON-RPC traffic, answering transport WS pongs): never stalled or reaped (#530) ──
  const thinkFrom = watcher.msgs.length;
  const thinking = await new Promise<{ ws: WebSocket; close(): void; closed(): boolean }>((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${MPORT}/?token=keepalive-labtok`);
    let isClosed = false, done = false;
    const timer = setTimeout(() => { if (!done) { done = true; reject(new Error("thinking host timeout")); } }, 8000);
    ws.onopen = () => ws.send(INIT);
    ws.onmessage = (ev) => {
      if (!done && String(ev.data).includes('"result"')) {
        done = true; clearTimeout(timer); ws.send(INITED);
        resolve({ ws, close: () => { try { ws.close(); } catch {} }, closed: () => isClosed });
      }
    };
    ws.onclose = () => { isClosed = true; };
    ws.onerror = (e) => { if (!done) { done = true; clearTimeout(timer); reject(e); } };
  });
  await waitClaudeArrived(thinkFrom);
  const beforeThink = watcher.msgs.length;
  await pause("past stall threshold with zero RPC traffic while WS pongs flow (mid-turn think)", PING_SEC * 1000 * 2 + 400);
  const sawStalledDuringThink = watcher.msgs.slice(beforeThink).some((m) => m.type === "presence" && m.id === "claude" && m.stalled === true);
  check("connected host mid-think (answering WS pongs, zero RPCs) stays unstalled and emits no presence {stalled:true} (#530)",
    !thinking.closed() && !sawStalledDuringThink && !sawClaudePoseAway(beforeThink),
    { closed: thinking.closed(), sawStalledDuringThink, poseAway: sawClaudePoseAway(beforeThink) });
  thinking.close();

  // ── a stalled MCPL host that speaks again before reap recovers from stalled back to unstalled (#530) ──
  const recFrom = watcher.msgs.length;
  const recovering = await deafPeer();
  await handshake(recovering);
  await waitClaudeArrived(recFrom);
  await tryUntil("recovering host flips to stalled after missed ping", () => lastClaudeStalled(recFrom) === true, { ms: PING_SEC * 1000 * 3 + 500 });
  check("silent host broadcasts presence {stalled: true} without voluntary away before recovery (#530)",
    lastClaudeStalled(recFrom) === true && !sawClaudePoseAway(recFrom),
    { stalled: lastClaudeStalled(recFrom), poseAway: sawClaudePoseAway(recFrom) });
  recovering.send(JSON.stringify({ jsonrpc: "2.0", id: 77, method: "tools/list" }));
  await tryUntil("recovering host broadcasts presence {stalled: false} on inbound traffic", () => lastClaudeStalled(recFrom) === false, { ms: 3000 });
  check("silent host recovers to unstalled on inbound traffic without touching voluntary presence (#530)",
    lastClaudeStalled(recFrom) === false && !sawClaudePoseAway(recFrom),
    { stalled: lastClaudeStalled(recFrom), poseAway: sawClaudePoseAway(recFrom) });
  recovering.sock.destroy();

  // ── #530: world-server connection stall detection, ping/pong probe, snapshot parity, recovery, and agent look ──
  const responder = await openWorldSock("responder", { autoPong: true });
  const staller = await openWorldSock("staller", { autoPong: false });
  // Send an initial pose with voluntary presence "busy" so look() exercises the position-known branch and preserves "busy" on recovery.
  staller.ws.send(JSON.stringify({ type: "pose", pose: { p: [2, 0, 0], yaw: 0, clip: "idle", presence: "busy" } }));
  const ghost = await openWorldSock("ghost-spec", { spectate: true, autoPong: false });

  await tryUntil("staller receives liveness ping and is marked stalled", () =>
    staller.msgs.some((m) => m.type === "ping")
    && watcher.msgs.some((m) => m.type === "presence" && m.id === "staller" && m.stalled === true),
    { ms: 4000 });
  check("world server probes silent participant with ping (#530)",
    staller.msgs.some((m) => m.type === "ping"));
  check("world server broadcasts presence {id, stalled: true} after PRESENCE_STALL_MS (#530)",
    watcher.msgs.some((m) => m.type === "presence" && m.id === "staller" && m.stalled === true));
  check("participant answering ping with pong is never marked stalled (#530)",
    !watcher.msgs.some((m) => m.type === "presence" && m.id === "responder" && m.stalled === true));
  check("silent spectator never broadcasts stalled presence (#530)",
    !watcher.msgs.some((m) => m.type === "presence" && m.id === "ghost-spec"));

  // Late joiner snapshot includes stalled: true, and WorldAgent look() surfaces it.
  const late = await openWorldSock("late-viewer", { spectate: true, autoPong: true });
  const lateSnap = late.msgs.find((m) => m.type === "snapshot");
  const stalledEntry = (lateSnap?.present ?? []).find((p: any) => p.id === "staller");
  const healthyEntry = (lateSnap?.present ?? []).find((p: any) => p.id === "responder");
  check("late-join snapshot carries stalled: true for stalled participant only (#530)",
    stalledEntry?.stalled === true && !healthyEntry?.stalled, { stalledEntry, healthyEntry });

  const agentViewer = new WorldAgent({ name: "looker", world: "commons", url: `ws://127.0.0.1:${world.port}/ws`, resolveRelative: false });
  await agentViewer.connect();
  const lookWhileStalled = agentViewer.look();
  check("agent look() reports stalled participant as connection stalled (#530)",
    /staller[^\n]*connection stalled/.test(lookWhileStalled), lookWhileStalled);

  // Stop agentViewer's pose ticker past PRESENCE_STALL_MS: only its world-side `ping` -> `pong` handler keeps it unstalled.
  clearInterval((agentViewer as any).ticker);
  (agentViewer as any).ticker = null;
  const beforeAgentPing = watcher.msgs.length;
  await pause("past PRESENCE_STALL_MS with agent pose ticker paused so world ping->pong is exercised", 900);
  const lookerStalled = watcher.msgs.slice(beforeAgentPing).some((m) => m.type === "presence" && m.id === "looker" && m.stalled === true);
  check("WorldAgent answers world-side ping with pong even with pose ticker paused (#530)", !lookerStalled, { lookerStalled });

  // Recovery: sending pong clears stalled immediately and broadcasts stalled: false.
  staller.ws.send(JSON.stringify({ type: "pong" }));
  await tryUntil("staller clears stalled on inbound pong", () =>
    watcher.msgs.some((m) => m.type === "presence" && m.id === "staller" && m.stalled === false),
    { ms: 2000 });
  check("inbound pong clears stalled and broadcasts stalled: false (#530)",
    watcher.msgs.some((m) => m.type === "presence" && m.id === "staller" && m.stalled === false));
  await tryUntil("agentViewer clears stalled on staller", () => agentViewer.people.get("staller")?.stalled === false, { ms: 2000 });
  const lookRecovered = agentViewer.look();
  check("agent look() clears connection stalled and restores busy once participant recovers (#530)",
    !/staller[^\n]*connection stalled/.test(lookRecovered) && /staller[^\n]*busy/.test(lookRecovered), lookRecovered);

  // Stalled participant sending explicit leave does not emit a spurious stalled: false before leave.
  const leaver = await openWorldSock("stalled-leaver", { autoPong: false });
  await tryUntil("stalled-leaver marked stalled", () =>
    watcher.msgs.some((m) => m.type === "presence" && m.id === "stalled-leaver" && m.stalled === true), { ms: 3000 });
  const beforeLeave = watcher.msgs.length;
  leaver.ws.send(JSON.stringify({ type: "leave" }));
  await tryUntil("stalled-leaver leaves", () =>
    watcher.msgs.slice(beforeLeave).some((m) => m.type === "leave" && m.id === "stalled-leaver"), { ms: 2000 });
  const postLeave = watcher.msgs.slice(beforeLeave);
  check("explicit leave from a stalled participant emits leave without spurious stalled: false (#530)",
    !postLeave.some((m) => m.type === "presence" && m.id === "stalled-leaver" && m.stalled === false), postLeave);
  leaver.close();

  // host-stalled rate-limit exemption: one real transition per second bypasses an exhausted MSG_RATE bucket,
  // while rapid true/false toggling within 1 s falls back under MSG_RATE (no unthrottled fanout spam).
  const flapper = await openWorldSock("host-flapper", { autoPong: true });
  await tryUntil("watcher sees host-flapper arrive", () =>
    watcher.msgs.some((m) => m.type === "arrive" && m.id === "host-flapper"), { ms: 2000 });
  const beforeFlap = watcher.msgs.length;
  // Drain MSG_RATE (2 * 60 = 120 burst) and send 1st real transition + 20 rapid toggles in one synchronous batch
  // (no await in between, so slow CI scheduling can't refill tokens mid-test).
  for (let i = 0; i < 150; i++) flapper.ws.send(JSON.stringify({ type: "noop-burst" }));
  flapper.ws.send(JSON.stringify({ type: "host-stalled", stalled: true }));
  for (let i = 0; i < 20; i++) flapper.ws.send(JSON.stringify({ type: "host-stalled", stalled: i % 2 === 1 }));
  flapper.close();
  await tryUntil("watcher sees host-flapper leave (FIFO fence)", () =>
    watcher.msgs.slice(beforeFlap).some((m) => m.type === "leave" && m.id === "host-flapper"), { ms: 2000 });
  const flaps = watcher.msgs.slice(beforeFlap).filter((m) => m.type === "presence" && m.id === "host-flapper");
  check("first real host-stalled transition bypasses exhausted MSG_RATE (#530)",
    flaps.length >= 1 && flaps[0].stalled === true, { flaps: flaps.length, first: flaps[0] });
  check("rapid host-stalled toggling within 1 s is rate-limited (no unthrottled presence fanout) (#530)",
    flaps.length <= 2, { flaps: flaps.length });

  // Astra's recovery reproduction (#530): true -> exhaust MSG_RATE -> false within 1 s must ALWAYS clear stalled
  const quickRec = await openWorldSock("host-quick-rec", { autoPong: true });
  await tryUntil("watcher sees host-quick-rec arrive", () =>
    watcher.msgs.some((m) => m.type === "arrive" && m.id === "host-quick-rec"), { ms: 2000 });
  const beforeQuick = watcher.msgs.length;
  quickRec.ws.send(JSON.stringify({ type: "host-stalled", stalled: true }));
  for (let i = 0; i < 150; i++) quickRec.ws.send(JSON.stringify({ type: "noop-burst" }));
  quickRec.ws.send(JSON.stringify({ type: "host-stalled", stalled: false }));
  quickRec.close();
  await tryUntil("watcher sees host-quick-rec leave (FIFO fence)", () =>
    watcher.msgs.slice(beforeQuick).some((m) => m.type === "leave" && m.id === "host-quick-rec"), { ms: 2000 });
  const quickEvents = watcher.msgs.slice(beforeQuick).filter((m) => m.type === "presence" && m.id === "host-quick-rec");
  check("host-stalled:false within 1 s of true under exhausted MSG_RATE always clears stalled (#530)",
    quickEvents.length === 2 && quickEvents[0].stalled === true && quickEvents[1].stalled === false,
    { quickEvents });

  agentViewer.close();
  late.close(); ghost.close(); staller.close(); responder.close(); watcher.close();
} catch (e) {
  check("the suite ran to the end", false, (e as Error).stack);
} finally {
  const procs = [world?.proc, startedDoor?.proc].filter((p): p is Bun.Subprocess => !!p);
  for (const p of procs) p.kill();
  await Promise.all(procs.map((p) => p.exited));
}
S.done();
