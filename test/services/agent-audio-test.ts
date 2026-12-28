// agent-audio-test — proves the simplified, source-agnostic agent audio pipe (services/agent-audio)
// without requiring ffmpeg (real ffmpeg encoding rows live in test/services/agent-audio-ffmpeg-test.ts, os=linux):
//   1. Unit rows: missing-ffmpeg preflight error, CLI parser, Origin CSRF guard, drift-free RtpPacer
//      (failed-emit & barge-in clear cancel attest), and mid-encode clear() race + EPIPE recovery.
//   2. Live world server + in-process SFU: bound surface:"voice" aux leg auth/reaping, loopback
//      Origin 403 rejection (HTTP /status + WS upgrade), outbound speech to human SFU peer,
//      authoritative SpeechGate proximity gating, moderator mute + 4002 takeover, fail-closed
//      opt-in hearing, post-airing attest -> performed, and live barge-in clear/hush suppressing attest.
//
//   BUN_RUNTIME_TRANSPILER_CACHE_PATH=0 bun test/services/agent-audio-test.ts
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { RtpHeader, RtpPacket } from "werift";
import { ROOT, createTestWorlds, scratchState, startServer } from "../harness/harness.ts";
import { suite } from "../gate/suite.ts";
import { pause, tryUntil, until } from "../gate/wait.ts";
import { helloOf } from "../../shared/protocol/hello.js";
import { OPUS_FRAME_SAMPLES, RtpPacer } from "../../services/agent-audio/pacer.ts";
import { runCodecPreflight } from "../../services/agent-audio/preflight.ts";
import { SfuPeer, type SfuCredential } from "../../services/agent-audio/sfu-peer.ts";
import { AgentAudioPipe, EXIT_PRIMARY, hasCrossOriginHeader } from "../../services/agent-audio/pipe.ts";
import { parseCliArgs } from "../../services/agent-audio/index.ts";

const S = suite("agent-audio");
const check = (name: string, ok: unknown, detail?: unknown) => S.check(name, ok, detail);

// ---- 1. Pure unit rows: missing-ffmpeg preflight, CLI, Origin CSRF guard, RtpPacer, clear() races ----
{
  const missing = await runCodecPreflight({ ffmpegBin: "__missing_ffmpeg_bin__" });
  check("runCodecPreflight fails loudly when ffmpeg binary is missing",
    !missing.ok && /failed|not found|ffmpeg|spawn/i.test(missing.detail), missing.detail);

  // CLI defaults & validation
  const parsed = parseCliArgs(["--world-url", "ws://127.0.0.1:9999/ws", "--in-rate", "24000", "--hear"], {});
  check("parseCliArgs parses core flags and defaults listenPort=8935",
    parsed.config.listenPort === 8935 && parsed.config.inRate === 24000 && parsed.config.hear === true,
    JSON.stringify(parsed.config));
  let badFlagErr = "";
  try { parseCliArgs(["--unknown-flag"], {}); } catch (e) { badFlagErr = (e as Error).message; }
  check("parseCliArgs rejects unknown flags loudly", /unknown option/i.test(badFlagErr), badFlagErr);

  // Origin CSRF predicate
  check("hasCrossOriginHeader rejects browser Origin and allows origin-less local requests",
    hasCrossOriginHeader(new Request("http://127.0.0.1:8935/status", { headers: { Origin: "https://evil.example" } })) === true &&
    hasCrossOriginHeader(new Request("http://127.0.0.1:8935/status")) === false);

  // Deterministic fake-clock RtpPacer: exact 20 ms pacing, emit=false suppresses attest, clear() cancels mark()
  let now = 1000;
  let deliver = true;
  const emitted: number[] = [];
  const marks: Array<{ label: string; ok: boolean }> = [];
  const pacer = new RtpPacer(
    (rtp) => { if (!deliver) return false; emitted.push(rtp.header.sequenceNumber); return true; },
    { now: () => now, tickMs: 100000 },
  );
  const mkRtp = (seq: number, ts: number) =>
    new RtpPacket(new RtpHeader({ payloadType: 111, sequenceNumber: seq, timestamp: ts, ssrc: 7 }), Buffer.from([0xf8, 0xff, seq & 0xff]));
  pacer.enqueue(mkRtp(1, 0));
  pacer.enqueue(mkRtp(2, OPUS_FRAME_SAMPLES));
  pacer.enqueue(mkRtp(3, OPUS_FRAME_SAMPLES * 2));
  pacer.mark((ok) => marks.push({ label: "utt-1", ok }));
  check("pacer emits only packet 1 at t=0 (no burst)", emitted.join(",") === "1" && marks.length === 0, JSON.stringify({ emitted, marks }));
  now += 19; pacer.step();
  check("pacer holds packet 2 before 20 ms", emitted.join(",") === "1", JSON.stringify(emitted));
  now += 1; pacer.step();
  check("pacer releases packet 2 at t=20 ms", emitted.join(",") === "1,2" && marks.length === 0, JSON.stringify({ emitted, marks }));
  now += 20; pacer.step();
  check("pacer releases packet 3 and fires attest mark(true) at t=40 ms",
    emitted.join(",") === "1,2,3" && marks.length === 1 && marks[0].label === "utt-1" && marks[0].ok === true,
    JSON.stringify({ emitted, marks }));

  deliver = false;
  pacer.enqueue(mkRtp(4, OPUS_FRAME_SAMPLES * 3));
  pacer.mark((ok) => marks.push({ label: "utt-dropped", ok }));
  now += 20; pacer.step();
  check("disconnected SFU (emit=false) signals mark(false) so false attest is never sent",
    marks.some((m) => m.label === "utt-dropped" && m.ok === false), JSON.stringify(marks));
  deliver = true;

  pacer.enqueue(mkRtp(5, OPUS_FRAME_SAMPLES * 4));
  pacer.enqueue(mkRtp(6, OPUS_FRAME_SAMPLES * 5));
  pacer.mark((ok) => marks.push({ label: "utt-aborted", ok }));
  const dropped = pacer.clear();
  now += 500; pacer.step();
  check("barge-in clear() drops queued packets and cancels pending attest mark",
    dropped === 2 && !marks.some((m) => m.label === "utt-aborted"),
    JSON.stringify({ dropped, marks }));
  pacer.close();

  // Mid-encode clear() race (Weft R2): late frames emitted by an in-flight encoder after clear() must NEVER refill the pacer.
  {
    let releaseSecondHalf!: () => void;
    let firstHalfEmitted!: () => void;
    const firstHalfReady = new Promise<void>((res) => { firstHalfEmitted = res; });
    const gate = new Promise<void>((res) => { releaseSecondHalf = res; });
    let closedCount = 0;
    let seq = 100;
    const racePipe = new AgentAudioPipe({
      worldUrl: "ws://127.0.0.1:0/ws", world: "commons", id: "race-bot",
      createEncoder: (onRtp) => ({
        async encodeAndDrain() {
          for (let i = 0; i < 5; i++) onRtp(mkRtp(seq++, seq * OPUS_FRAME_SAMPLES));
          firstHalfEmitted();
          await gate;
          // Simulate ffmpeg still flushing 40 stale frames after clear() landed mid-encode
          for (let i = 0; i < 40; i++) onRtp(mkRtp(seq++, seq * OPUS_FRAME_SAMPLES));
        },
        close() { closedCount++; },
      }),
      log: () => {},
    });
    const feedDone = racePipe.feedPcm(new Uint8Array(48000 * 2));
    await firstHalfReady;
    const preCleared = racePipe.clear();
    releaseSecondHalf();
    await feedDone;
    const postQueued = racePipe.status().queuedMs;
    racePipe.close();
    check("mid-encode clear() retires in-flight encoder and drops late frames instead of refilling pacer",
      preCleared >= 4 && closedCount === 1 && postQueued === 0,
      JSON.stringify({ preCleared, closedCount, postQueued }));
  }

  // Mid-encode clear() EPIPE recovery (Weft): when clear() kills the active encoder mid-write and encodeAndDrain
  // rejects (EPIPE), feedPcm must resolve cleanly (never aborting pumpStdin's loop) and a follow-up chunk must encode
  // cleanly on a fresh encoder — in both streaming (drain:false) and draining modes.
  {
    let encCreated = 0;
    let seq = 200;
    let firstStarted!: () => void;
    const firstInFlight = new Promise<void>((res) => { firstStarted = res; });
    let rejectFirst!: (err: Error) => void;
    let secondDrainingStarted!: () => void;
    const secondInFlight = new Promise<void>((res) => { secondDrainingStarted = res; });
    let rejectSecond!: (err: Error) => void;
    const epipePipe = new AgentAudioPipe({
      worldUrl: "ws://127.0.0.1:0/ws", world: "commons", id: "epipe-bot",
      createEncoder: (onRtp) => {
        const idx = ++encCreated;
        if (idx === 1) {
          return {
            encodeAndDrain() {
              firstStarted();
              return new Promise<void>((_res, rej) => { rejectFirst = rej; });
            },
            close() { rejectFirst?.(new Error("ffmpeg encoder write failed: EPIPE")); },
          };
        }
        if (idx === 2) {
          return {
            encodeAndDrain() {
              secondDrainingStarted();
              return new Promise<void>((_res, rej) => { rejectSecond = rej; });
            },
            close() { rejectSecond?.(new Error("ffmpeg encoder write failed: EPIPE")); },
          };
        }
        return {
          async encodeAndDrain() {
            for (let i = 0; i < 4; i++) onRtp(mkRtp(seq++, seq * OPUS_FRAME_SAMPLES));
          },
          close() {},
        };
      },
      log: () => {},
    });
    let streamRejected = false;
    const p1 = epipePipe.feedPcm(new Uint8Array(1920), null, { drain: false }).catch(() => { streamRejected = true; });
    await firstInFlight;
    epipePipe.clear();
    await p1;

    let drainRejected = false;
    const p2 = epipePipe.feedPcm(new Uint8Array(1920), { seq: 42, text: "cleared" }).catch(() => { drainRejected = true; });
    await secondInFlight;
    epipePipe.clear();
    await p2;

    let nextRejected = false;
    await epipePipe.feedPcm(new Uint8Array(1920), null, { drain: false }).catch(() => { nextRejected = true; });
    const queuedAfter = epipePipe.status().queuedMs;
    epipePipe.close();
    check("clear() during active write swallows retired-encoder EPIPE and keeps subsequent chunks encoding",
      !streamRejected && !drainRejected && !nextRejected && encCreated === 3 && queuedAfter >= 60,
      JSON.stringify({ streamRejected, drainRejected, nextRejected, encCreated, queuedAfter }));
  }

  // Post-restart 4008 / transient 4007 reconnect policy (deterministic fake clock, zero wall-clock sleeps):
  //   - Initial 4008 (never joined) fails fast with EXIT_PRIMARY (5).
  //   - Once joined, 4008 / transient 4007 retries with exponential backoff (1s -> 2s -> 4s, not reset by onopen),
  //     recovers when snapshot arrives, and exits EXIT_PRIMARY once primaryWaitMs elapses.
  //   - Explicit 4007 "primary left", 4008 "aux cap", and 4009 "unbindable aux" still fail fast after once joining.
  {
    let fakeNow = 10_000;
    const delays: number[] = [];
    const pendingTimers: Array<{ at: number; fn: () => void }> = [];
    const schedule = (fn: () => void, ms: number) => {
      delays.push(ms);
      const entry = { at: fakeNow + ms, fn };
      pendingTimers.push(entry);
      return entry as unknown as ReturnType<typeof setTimeout>;
    };
    const runNextTimer = () => {
      const next = pendingTimers.shift();
      if (!next) return false;
      fakeNow = next.at;
      next.fn();
      return true;
    };

    const sockets: FakeWs[] = [];
    class FakeWs {
      static OPEN = 1;
      readyState = 1;
      onopen: (() => void) | null = null;
      onmessage: ((ev: { data: string }) => void) | null = null;
      onclose: ((ev: { code: number; reason: string }) => void) | null = null;
      onerror: (() => void) | null = null;
      sent: string[] = [];
      constructor(public url: string) { sockets.push(this); }
      send(data: string) { this.sent.push(data); }
      close() { this.readyState = 3; }
      emitOpen() { this.onopen?.(); }
      emitMsg(obj: Record<string, unknown>) { this.onmessage?.({ data: JSON.stringify(obj) }); }
      emitClose(code: number, reason = "") { this.readyState = 3; this.onclose?.({ code, reason }); }
    }

    // 1) Initial 4008 before ever joining fails immediately with EXIT_PRIMARY (zero retries)
    const pInit = new AgentAudioPipe({
      worldUrl: "ws://127.0.0.1:9999/ws", world: "commons", id: "sunny",
      WebSocketImpl: FakeWs as unknown as typeof WebSocket,
      now: () => fakeNow, schedule, primaryWaitMs: 60_000, log: () => {},
    });
    const initStart = pInit.start();
    const s0 = sockets[sockets.length - 1]!;
    s0.emitOpen();
    s0.emitClose(4008, "aux without primary");
    const initExit = await pInit.waitExit();
    await initStart;
    const initRetries = delays.length;

    // 2) Once joined: server restart (1006 -> 4008 -> 4008 -> snapshot) backs off exponentially and recovers;
    //    subsequent 4008 past primaryWaitMs exits EXIT_PRIMARY cleanly
    delays.length = 0; pendingTimers.length = 0;
    const pRec = new AgentAudioPipe({
      worldUrl: "ws://127.0.0.1:9999/ws", world: "commons", id: "sunny",
      WebSocketImpl: FakeWs as unknown as typeof WebSocket,
      now: () => fakeNow, schedule, primaryWaitMs: 10_000, log: () => {},
    });
    await pRec.start();
    const s1 = sockets[sockets.length - 1]!;
    s1.emitOpen();
    s1.emitMsg({ type: "snapshot", you: "sunny", actor: "u-sunny", gen: 1, seq: 1 });
    // World restarts (1006), reconnects too fast twice (4008, 4008), then primary is back (snapshot)
    s1.emitClose(1006, "");
    runNextTimer();
    const s2 = sockets[sockets.length - 1]!;
    s2.emitOpen();
    s2.emitClose(4008, "aux without primary");
    runNextTimer();
    const s3 = sockets[sockets.length - 1]!;
    s3.emitOpen();
    s3.emitClose(4008, "aux without primary");
    runNextTimer();
    const s4 = sockets[sockets.length - 1]!;
    s4.emitOpen();
    s4.emitMsg({ type: "snapshot", you: "sunny", actor: "u-sunny", gen: 2, seq: 1 });
    const recoveredDelays = delays.slice();
    const recoveredJoined = pRec.status().joined;

    // Now primary stays gone past primaryWaitMs (10000 ms): backoff clamps to remaining (1000+2000+4000+3000), then exits EXIT_PRIMARY
    delays.length = 0; pendingTimers.length = 0;
    s4.emitClose(4008, "aux without primary"); // t+0 -> schedules 1000ms
    while (runNextTimer()) {
      const sNext = sockets[sockets.length - 1]!;
      sNext.emitOpen();
      sNext.emitClose(4008, "aux without primary");
    }
    const deadlineExit = await pRec.waitExit();
    const deadlineDelays = delays.slice();

    // 3) Explicit departure ("primary left") / "aux cap" / 4009 still fail fast even after once joined
    const permCodes: number[] = [];
    for (const [c, r] of [[4007, "primary left"], [4008, "aux cap"], [4009, "unbindable aux"]] as const) {
      delays.length = 0; pendingTimers.length = 0;
      const pp = new AgentAudioPipe({
        worldUrl: "ws://127.0.0.1:9999/ws", world: "commons", id: "sunny",
        WebSocketImpl: FakeWs as unknown as typeof WebSocket,
        now: () => fakeNow, schedule, primaryWaitMs: 60_000, log: () => {},
      });
      await pp.start();
      const ss = sockets[sockets.length - 1]!;
      ss.emitOpen();
      ss.emitMsg({ type: "snapshot", you: "sunny", actor: "u-sunny", gen: 1, seq: 1 });
      ss.emitClose(c, r);
      const ex = await pp.waitExit();
      permCodes.push(delays.length === 0 ? ex.code : -1);
    }

    check("post-restart 4008 retry policy: initial 4008 fails fast; post-join retries with exponential backoff, recovers on snapshot, exits 5 after grace window, and keeps explicit departures fatal",
      initExit.code === EXIT_PRIMARY && initRetries === 0
      && recoveredJoined === true && recoveredDelays.join(",") === "1000,2000,4000"
      && deadlineExit.code === EXIT_PRIMARY && deadlineDelays.join(",") === "1000,2000,4000,3000"
      && permCodes.every((c) => c === EXIT_PRIMARY),
      JSON.stringify({ initExit, initRetries, recoveredJoined, recoveredDelays, deadlineExit, deadlineDelays, permCodes }));
  }
}

// ---- 2. Live world server + in-process SFU end-to-end proof ----
const W = mkdtempSync(join(tmpdir(), "ew-agent-audio-"));
createTestWorlds(W, ["commons"], "owner");
const tokensPath = join(W, "tokens.json");
const AGENT_TOK = "agent-audio-test-token";
writeFileSync(tokensPath, JSON.stringify({
  [AGENT_TOK]: { id: "tycho-bot", name: "tycho-bot", world: "commons" },
}));

const srv = await startServer(
  {
    ...process.env,
    ...scratchState(),
    WORLDS_DIR: W,
    JOIN_TOKEN: "",
    TRUST_NAMES: "1",
    SKIP_OPT_SWEEP: "1",
    VOICE_TRANSPORT: "sfu",
    SFU_ICE_SERVERS: "[]",
    AGENT_TOKENS_PATH: tokensPath,
  },
  W,
  { from: 9810, probe: "/worlds", ms: 15_000, cwd: ROOT },
);
const PORT = srv.port;
const WS_URL = `ws://127.0.0.1:${PORT}/ws`;
const openSockets: WebSocket[] = [];
const pipes: AgentAudioPipe[] = [];
const peers: SfuPeer[] = [];

async function cleanup() {
  for (const p of pipes) { try { p.close(); } catch {} }
  for (const sp of peers) { try { sp.close(); } catch {} }
  for (const s of openSockets) { try { s.close(); } catch {} }
  try { srv.proc.kill(); } catch {}
  await Promise.race([srv.proc.exited.catch(() => {}), pause("wait for server exit", 1500)]);
  try { rmSync(W, { recursive: true, force: true }); } catch {}
}

try {
  if (srv.dead) throw new Error("scratch server failed to start");

  function joinWorld(opts: { id: string; agentToken?: string; surface?: string; spectate?: boolean }) {
    return new Promise<{ ws: WebSocket; msgs: Record<string, unknown>[]; snap: Record<string, unknown>; closeCode: () => number | null }>((res, rej) => {
      const ws = new WebSocket(WS_URL);
      openSockets.push(ws);
      const msgs: Record<string, unknown>[] = [];
      let closed: number | null = null;
      let settled = false;
      const to = setTimeout(() => { if (!settled) { settled = true; rej(new Error(`join timeout for ${opts.id}`)); } }, 8000);
      ws.onopen = () => ws.send(JSON.stringify({
        type: "join", hello: helloOf(), world: "commons", id: opts.id, replica: true,
        ...(opts.agentToken ? { agentToken: opts.agentToken } : {}),
        ...(opts.surface ? { surface: opts.surface } : {}),
        ...(opts.spectate ? { spectate: true } : {}),
      }));
      ws.onmessage = (ev) => {
        const m = JSON.parse(String(ev.data)) as Record<string, unknown>;
        msgs.push(m);
        if (m.type === "snapshot" && !settled) {
          settled = true; clearTimeout(to);
          res({ ws, msgs, snap: m, closeCode: () => closed });
        } else if (m.type === "error" && !settled) {
          settled = true; clearTimeout(to);
          rej(new Error(String(m.error)));
        }
      };
      ws.onclose = (ev) => {
        closed = ev.code;
        if (!settled) { settled = true; clearTimeout(to); rej(new Error(`closed ${ev.code}: ${ev.reason}`)); }
      };
    });
  }

  // 2a. Security gates: voice aux leg without primary (4008), spectator relay-cred, mismatched account (4009), reserved id (4004)
  {
    let err = "";
    try { await joinWorld({ id: "tycho-bot", agentToken: AGENT_TOK, surface: "voice" }); }
    catch (e) { err = (e as Error).message; }
    check("bound voice aux leg is refused when no embodied primary is seated",
      /no embodied|join the world first/i.test(err), err);
  }

  const owner = await joinWorld({ id: "owner" });
  owner.ws.send(JSON.stringify({
    type: "request", id: "prox-on", verb: "set",
    args: { id: "@world", component: "speech", value: { proximity: true, near: 3, radius: 20 } },
  }));
  await until("world proximity speech enabled",
    () => owner.msgs.some((m) => m.type === "reply" && m.id === "prox-on" && m.ok === true), { ms: 3000 });
  const agentPrimary = await joinWorld({ id: "tycho-bot", agentToken: AGENT_TOK });
  const human = await joinWorld({ id: "human" });
  const sendPose = (ws: WebSocket, x: number, z: number) =>
    ws.send(JSON.stringify({ type: "pose", pose: { p: [x, 0, z], yaw: 0, speed: 0, clip: "idle" } }));
  sendPose(agentPrimary.ws, 0, 0);
  sendPose(human.ws, 2, 0);

  {
    const spec = await joinWorld({ id: "watcher", spectate: true });
    spec.ws.send(JSON.stringify({ type: "relay-cred" }));
    const refused = await tryUntil("spectator relay-cred refused",
      () => spec.msgs.some((m) => m.type === "error" && /embodied primary|voice leg/i.test(String(m.error))), { ms: 2000 });
    check("spectator is refused relay-cred", refused, JSON.stringify(spec.msgs.filter((m) => m.type === "error")));
    spec.ws.close();

    const tryAux = (id: string, extra: Record<string, unknown> = {}) => new Promise<{ code: number; err: string }>((res) => {
      const ws = new WebSocket(WS_URL);
      let err = "";
      let done = false;
      const finish = (code: number) => { if (done) return; done = true; clearTimeout(to); try { ws.close(); } catch {} res({ code, err }); };
      const to = setTimeout(() => finish(-1), 3000);
      ws.onopen = () => ws.send(JSON.stringify({ type: "join", hello: helloOf(), world: "commons", id, surface: "voice", ...extra }));
      ws.onmessage = (ev) => {
        const m = JSON.parse(String(ev.data)) as { type?: string; error?: string };
        if (m.type === "error") err = String(m.error ?? "");
        else if (m.type === "snapshot") { err = "unexpectedly admitted"; finish(0); }
      };
      ws.onclose = (ev) => finish(ev.code);
    });
    const r4009 = await tryAux("human", { account: "imposter" });
    check("mismatched account cannot attach voice aux leg (4009)",
      r4009.code === 4009 && /credential/i.test(r4009.err), JSON.stringify(r4009));
    const r4004 = await tryAux("tycho-bot");
    check("unauthenticated socket cannot claim reserved agent id for voice aux leg (4004)",
      r4004.code === 4004 && /reserved/i.test(r4004.err), JSON.stringify(r4004));
  }

  // 2b. Bring up human listener SFU peer
  const humanHeard: Array<{ speaker: string; rtp: RtpPacket }> = [];
  let humanAnswersSent = 0;
  const humanPeer = new SfuPeer({
    send: (f) => { if (f.type === "sfu-answer") humanAnswersSent++; human.ws.send(JSON.stringify(f)); },
    onRemoteRtp: (speaker, rtp) => humanHeard.push({ speaker, rtp }),
    log: () => {},
  });
  peers.push(humanPeer);
  human.ws.addEventListener("message", (ev) => {
    const m = JSON.parse(String(ev.data)) as Record<string, unknown>;
    if (m.type === "relay-cred") humanPeer.connect(m as unknown as SfuCredential);
    else if (m.type === "sfu-route" && typeof m.speaker === "string") humanPeer.noteRoute(m.speaker);
    else if (m.type === "sfu-offer") void humanPeer.onOffer(String(m.sdp ?? ""));
    else if (m.type === "sfu-ice") humanPeer.onIce(m.candidate);
  });
  human.ws.send(JSON.stringify({ type: "relay-cred" }));
  await until("human SFU connected", () => humanPeer.isConnected(), { ms: 8000 });
  check("human listener connected to world SFU", humanPeer.isConnected(), JSON.stringify(humanPeer.diag()));

  // 2c. Bring up AgentAudioPipe (bound surface:"voice" aux leg + loopback WS)
  let pipeClosedCode: number | null = null;
  const pipe = new AgentAudioPipe({
    worldUrl: WS_URL, world: "commons", id: "tycho-bot", agentToken: AGENT_TOK,
    listenPort: 0, inFormat: "opus", outFormat: "opus", hear: false,
    onWorldClose: (code) => { pipeClosedCode = code; },
    log: () => {},
  });
  pipes.push(pipe);
  await pipe.start();
  await pipe.waitReady(8000);
  const listenPort = pipe.listenPort();
  check("AgentAudioPipe connected via bound voice aux leg and opened loopback WS",
    pipe.status().connected && listenPort != null && listenPort > 0,
    JSON.stringify({ status: pipe.status(), listenPort }));

  // 2d. Loopback CSRF guard (Weft #2): browser Origin header rejected 403 on BOTH /status AND WS upgrade
  {
    const statusCross = await fetch(`http://127.0.0.1:${listenPort}/status`, { headers: { Origin: "https://evil.example" } });
    const statusLocal = await fetch(`http://127.0.0.1:${listenPort}/status`);
    const wsUpgradeCross = await fetch(`http://127.0.0.1:${listenPort}/`, {
      headers: { Origin: "https://evil.example", Upgrade: "websocket", Connection: "Upgrade", "Sec-WebSocket-Key": "dGhlIHNhbXBsZSBub25jZQ==", "Sec-WebSocket-Version": "13" },
    });
    check("loopback /status and WS upgrade refuse Origin header with 403 (browser CSRF guard)",
      statusCross.status === 403 && wsUpgradeCross.status === 403 && statusLocal.status === 200,
      JSON.stringify({ statusCross: statusCross.status, wsUpgradeCross: wsUpgradeCross.status, statusLocal: statusLocal.status }));
  }

  const openLocalWs = (port: number) => new Promise<{ ws: WebSocket; msgs: Record<string, unknown>[] }>((res, rej) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}`);
    openSockets.push(ws);
    const msgs: Record<string, unknown>[] = [];
    let ready = false;
    ws.onmessage = (ev) => {
      const m = JSON.parse(String(ev.data)) as Record<string, unknown>;
      msgs.push(m);
      if (!ready && m.type === "status") { ready = true; res({ ws, msgs }); }
    };
    ws.onerror = () => { if (!ready) rej(new Error("localWs error")); };
  });
  const local = await openLocalWs(listenPort!);

  // 2e. Fail-closed outbound -> consented outbound + mic cue -> SpeechGate proximity gating
  const fakeOpus = Buffer.from([0xf8, 0xff, 0xfe, 0x11, 0x22, 0x33]);
  for (let i = 0; i < 6; i++) local.ws.send(fakeOpus);
  await tryUntil("agent sent packets onto SFU", () => pipe.status().txPackets >= 5, { ms: 2000 });
  check("fail-closed: unconsented human receives 0 packets from agent", humanHeard.length === 0, `heard=${humanHeard.length}`);

  const answersBefore = humanAnswersSent;
  human.ws.send(JSON.stringify({ type: "voice-consent", recv: true }));
  await tryUntil("human negotiates route for tycho-bot",
    () => human.msgs.some((m) => m.type === "sfu-route" && m.speaker === "tycho-bot") && humanAnswersSent > answersBefore, { ms: 4000 });
  const humanGotAgent = await tryUntil("human receives agent Opus RTP", () => {
    local.ws.send(fakeOpus);
    return humanHeard.filter((h) => h.speaker === "tycho-bot").length >= 5;
  }, { ms: 4000 });
  const sawMicCue = human.msgs.some((m) => m.type === "typing" && m.id === "tycho-bot" && m.state === "mic");
  check("consented human hears agent on SFU lane (tagged tycho-bot) with typing=mic cue",
    humanGotAgent && sawMicCue, JSON.stringify({ count: humanHeard.length, sawMicCue }));
  const micCues = () => human.msgs.filter((m) => m.type === "typing" && m.id === "tycho-bot" && m.state === "mic").length, cuesBefore = micCues();
  const offBefore = human.msgs.filter((m) => m.type === "typing" && m.state === "off").length;
  const again = await tryUntil("the mic cue comes again while the voice goes on", () => { local.ws.send(fakeOpus); return micCues() > cuesBefore; }, { ms: 4000 });
  check("the mic cue is sent again while the agent speaks: whoever gets one lets it go after four seconds", again && human.msgs.filter((m) => m.type === "typing" && m.state === "off").length === offBefore, JSON.stringify({ cuesBefore, now: micCues() }));

  const lastPoseX = (id: string) => {
    for (let i = human.msgs.length - 1; i >= 0; i--) {
      const m = human.msgs[i] as { type?: string; poses?: Record<string, { p?: number[] }> };
      const p = m.type === "frame" ? m.poses?.[id]?.p : undefined;
      if (Array.isArray(p)) return p[0];
    }
    return null;
  };
  sendPose(agentPrimary.ws, 100, 0);
  await until("human observes primary pose far away", () => (lastPoseX("tycho-bot") ?? 0) >= 90, { ms: 3000 });
  const beforeFar = humanHeard.length;
  for (let i = 0; i < 6; i++) local.ws.send(fakeOpus);
  const farTxTarget = pipe.status().txPackets + 5;
  await tryUntil("agent transmitted far packets", () => pipe.status().txPackets >= farTxTarget, { ms: 3000 });
  await pause("confirm far packets suppressed by SpeechGate", 120);
  check("authoritative SpeechGate suppresses agent voice outside proximity radius",
    humanHeard.length === beforeFar, `before=${beforeFar} after=${humanHeard.length}`);
  sendPose(agentPrimary.ws, 0, 0);
  await until("human observes primary pose back nearby", () => lastPoseX("tycho-bot") === 0, { ms: 3000 });

  // 2f. Moderator mute at SFU ingress + 4002 aux takeover keeps mute enforced (and ignores other players' mutes)
  owner.ws.send(JSON.stringify({ type: "voice-moderate", id: "human", muted: true, minutes: 5 }));
  await pause("confirm other player mute ignored", 80);
  check("moderating another participant does not flip agent pipe muted state", pipe.status().muted === false);
  owner.ws.send(JSON.stringify({ type: "voice-moderate", id: "human", muted: false }));

  owner.ws.send(JSON.stringify({ type: "voice-moderate", id: "tycho-bot", muted: true, minutes: 5 }));
  await tryUntil("agent pipe notified of moderator voice mute", () => pipe.status().muted === true, { ms: 3000 });
  const beforeMuted = humanHeard.length;
  for (let i = 0; i < 6; i++) local.ws.send(fakeOpus);
  const muteTarget = pipe.status().txPackets + 5;
  await tryUntil("agent sent packets while muted", () => pipe.status().txPackets >= muteTarget, { ms: 3000 });
  await pause("confirm muted packets dropped at SFU ingress", 120);
  check("moderator voice mute silences bound voice aux leg at SFU ingress",
    pipe.status().muted === true && humanHeard.length === beforeMuted,
    JSON.stringify({ muted: pipe.status().muted, beforeMuted, after: humanHeard.length }));

  pipeClosedCode = null;
  const pipe2 = new AgentAudioPipe({
    worldUrl: WS_URL, world: "commons", id: "tycho-bot", agentToken: AGENT_TOK,
    listenPort: 0, inFormat: "opus", outFormat: "opus", hear: false, log: () => {},
  });
  pipes.push(pipe2);
  await pipe2.start();
  await pipe2.waitReady(8000);
  const got4002 = await tryUntil("superseded aux leg closed 4002", () => pipeClosedCode === 4002, { ms: 3000 });
  const beforeMutedMint = humanHeard.length;
  for (let i = 0; i < 6; i++) pipe2.feedOpus(fakeOpus);
  await tryUntil("takeover aux leg sent packets while muted", () => pipe2.status().txPackets >= 5, { ms: 3000 });
  await pause("confirm muted-on-mint packets dropped", 120);
  check("aux 4002 takeover retires old leg and keeps moderator mute enforced",
    got4002 && pipe2.status().muted === true && humanHeard.length === beforeMutedMint,
    JSON.stringify({ got4002, muted: pipe2.status().muted, beforeMutedMint, after: humanHeard.length }));
  owner.ws.send(JSON.stringify({ type: "voice-moderate", id: "tycho-bot", muted: false }));
  await tryUntil("takeover aux leg unmuted", () => pipe2.status().muted === false, { ms: 3000 });

  // 2g. Fail-closed inbound hearing -> opt-in `{type:"hear", recv:true}` delivers `heard` over loopback WS
  const local2 = await openLocalWs(pipe2.listenPort()!);
  let hSeq = 1;
  const humanSpeak = (n: number) => {
    for (let i = 0; i < n; i++) {
      humanPeer.writeRtp(new RtpPacket(
        new RtpHeader({ payloadType: 111, sequenceNumber: hSeq, timestamp: hSeq * OPUS_FRAME_SAMPLES, ssrc: 99 }),
        Buffer.from([0xf8, 0xff, 0xfe, hSeq & 0xff]),
      ));
      hSeq++;
    }
  };
  humanSpeak(6);
  await pause("confirm unconsented agent hears 0 packets", 150);
  check("fail-closed hearing: agent receives 0 heard frames before opt-in",
    !local2.msgs.some((m) => m.type === "heard"));

  local2.ws.send(JSON.stringify({ type: "hear", recv: true }));
  await tryUntil("agent subscribed to human SFU track",
    () => pipe2.status().hear === true && pipe2.status().speakers.includes("human"), { ms: 4000 });
  const gotHeard = await tryUntil("loopback WS receives heard frames from human", () => {
    humanSpeak(2);
    return local2.msgs.filter((m) => m.type === "heard" && m.speaker === "human" && m.format === "opus").length >= 3;
  }, { ms: 4000 });
  check("opt-in hearing delivers per-speaker remote audio over loopback WS", gotHeard);

  // 2h. Own-say attest -> performed after airing, AND Weft #1: clear/hush suppresses attest completely!
  const sayText1 = "Hello from the simplified audio pipe.";
  agentPrimary.ws.send(JSON.stringify({ type: "request", id: "say-1", verb: "say", args: { text: sayText1 } }));
  await until("loopback WS receives own say echo",
    () => local2.msgs.some((m) => m.type === "say" && m.text === sayText1), { ms: 3000 });
  const say1 = local2.msgs.find((m) => m.type === "say" && m.text === sayText1) as { seq: number };
  local2.ws.send(fakeOpus);
  const humanGotPerformed = await tryUntil("human receives performed after airing",
    () => human.msgs.some((m) => m.type === "performed" && m.id === "tycho-bot" && m.seq === say1.seq), { ms: 3000 });
  const localGotAired = local2.msgs.some((m) => m.type === "aired" && m.seq === say1.seq);
  check("post-airing attest broadcasts performed (suppressing double-TTS)",
    humanGotPerformed && localGotAired, JSON.stringify({ seq: say1.seq, humanGotPerformed, localGotAired }));

  // Weft #1: queue several frames for say-2, immediately send `hush` (alias for `clear`) -> NEVER attests!
  const sayText2 = "Interrupted mid-sentence before airing completes.";
  agentPrimary.ws.send(JSON.stringify({ type: "request", id: "say-2", verb: "say", args: { text: sayText2 } }));
  await until("loopback WS receives second own say echo",
    () => local2.msgs.some((m) => m.type === "say" && m.text === sayText2), { ms: 3000 });
  const say2 = local2.msgs.find((m) => m.type === "say" && m.text === sayText2) as { seq: number };
  // Enqueue 10 Opus frames (200 ms queued), then immediately hush before they finish airing
  for (let i = 0; i < 10; i++) pipe2.feedOpus(fakeOpus, i === 9 ? { seq: say2.seq, text: sayText2 } : null);
  local2.ws.send(JSON.stringify({ type: "hush" }));
  await until("loopback WS confirms cleared", () => local2.msgs.some((m) => m.type === "cleared"), { ms: 2000 });
  await pause("verify cleared utterance never attests", 300);
  const falsePerformed = human.msgs.some((m) => m.type === "performed" && m.id === "tycho-bot" && m.seq === say2.seq);
  const falseAired = local2.msgs.some((m) => m.type === "aired" && m.seq === say2.seq);
  const endings = (seq: number) => local2.msgs.filter((m) => m.type === "ended" && m.seq === seq).map((m) => m.aired).join();
  check("barge-in clear/hush drops queued packets and never attests cleared utterance; each say is told as over once, heard or not",
    !falsePerformed && !falseAired && endings(say1.seq) === "true" && endings(say2.seq) === "false", JSON.stringify({ seq: say2.seq, falsePerformed, falseAired, one: endings(say1.seq), two: endings(say2.seq) }));

  // Streaming multi-chunk back-to-back says with attest-mode {auto:false} + end-of-utterance attest-after:
  // two says arrive before any audio; each streams multiple frames then sends attest-after at its end.
  // Neither attests early on chunk 1, #3 attests before #4, and #4 never attests while #3 is still airing.
  local2.ws.send(JSON.stringify({ type: "attest-mode", auto: false }));
  const sayText3 = "First back-to-back streamed line.";
  const sayText4 = "Second back-to-back streamed line.";
  agentPrimary.ws.send(JSON.stringify({ type: "request", id: "say-3", verb: "say", args: { text: sayText3 } }));
  agentPrimary.ws.send(JSON.stringify({ type: "request", id: "say-4", verb: "say", args: { text: sayText4 } }));
  await until("loopback WS receives both back-to-back say echoes",
    () => local2.msgs.some((m) => m.type === "say" && m.text === sayText3)
      && local2.msgs.some((m) => m.type === "say" && m.text === sayText4), { ms: 3000 });
  const say3 = local2.msgs.find((m) => m.type === "say" && m.text === sayText3) as { seq: number };
  const say4 = local2.msgs.find((m) => m.type === "say" && m.text === sayText4) as { seq: number };
  // Stream say-3 in 8 frames (160 ms), confirm neither attest fired after first chunks, then mark end of say-3,
  // then stream say-4 in 8 frames (160 ms) and mark end of say-4.
  for (let i = 0; i < 4; i++) local2.ws.send(fakeOpus);
  await pause("confirm no early attest mid-line", 60);
  const earlyAired = local2.msgs.some((m) => m.type === "aired" && (m.seq === say3.seq || m.seq === say4.seq));
  for (let i = 0; i < 4; i++) local2.ws.send(fakeOpus);
  local2.ws.send(JSON.stringify({ type: "attest-after", seq: say3.seq, text: sayText3 }));
  for (let i = 0; i < 8; i++) local2.ws.send(fakeOpus);
  local2.ws.send(JSON.stringify({ type: "attest-after", seq: say4.seq, text: sayText4 }));
  const bothAired = await tryUntil("both back-to-back streamed lines air and attest",
    () => local2.msgs.some((m) => m.type === "aired" && m.seq === say3.seq)
      && local2.msgs.some((m) => m.type === "aired" && m.seq === say4.seq), { ms: 4000 });
  const airedOrder = local2.msgs
    .filter((m) => m.type === "aired" && (m.seq === say3.seq || m.seq === say4.seq))
    .map((m) => m.seq);
  const bothPerformed = human.msgs.some((m) => m.type === "performed" && m.id === "tycho-bot" && m.seq === say3.seq)
    && human.msgs.some((m) => m.type === "performed" && m.id === "tycho-bot" && m.seq === say4.seq);
  check("attest-mode auto:false + end-of-utterance attest-after attests back-to-back multi-chunk lines strictly in order and never early",
    !earlyAired && bothAired && bothPerformed && airedOrder[0] === say3.seq && airedOrder[1] === say4.seq,
    JSON.stringify({ earlyAired, bothAired, bothPerformed, airedOrder, say3: say3.seq, say4: say4.seq }));

  // 2i. Closing owning aux leg revokes SFU relay leg cleanly; primary departure reaps aux leg (4007)
  const retiredBefore = human.msgs.filter((m) => m.type === "surface-transition" && m.id === "tycho-bot" && m.surface === "voice-relay" && m.gen === null).length;
  pipe2.close();
  const sawRevoke = await tryUntil("closing owning aux leg revokes SFU relay leg",
    () => human.msgs.filter((m) => m.type === "surface-transition" && m.id === "tycho-bot" && m.surface === "voice-relay" && m.gen === null).length > retiredBefore,
    { ms: 3000 });
  check("closing owning bound voice aux leg revokes SFU relay leg without disturbing primary",
    sawRevoke && agentPrimary.closeCode() === null, JSON.stringify({ sawRevoke, primaryClosed: agentPrimary.closeCode() }));

  let reapCode: number | null = null;
  const pipe3 = new AgentAudioPipe({
    worldUrl: WS_URL, world: "commons", id: "tycho-bot", agentToken: AGENT_TOK,
    inFormat: "opus", outFormat: "opus", primaryWaitMs: 15_000,
    onWorldClose: (code) => { reapCode = code; },
    log: () => {},
  });
  pipes.push(pipe3);
  await pipe3.start();
  await pipe3.waitReady(8000);
  // Transient primary drop ("primary session gone"): reaps with 4007, pipe retries across 4008, and auto-recovers live SFU audio when primary rejoins
  agentPrimary.ws.close(1000, "blip");
  const reaped = await tryUntil("primary departure reaps bound voice aux leg with 4007", () => reapCode === 4007, { ms: 3000 });
  const primary2 = await joinWorld({ id: "tycho-bot", agentToken: AGENT_TOK });
  sendPose(primary2.ws, 0, 0);
  const reconnected = await tryUntil("voice pipe auto-reattaches and reconnects SFU after primary returns",
    () => pipe3.status().joined && pipe3.status().connected, { ms: 8000 });
  const beforeRejoinHeard = humanHeard.length;
  const gotAudioAfterRejoin = await tryUntil("human hears agent audio again after voice pipe auto-reconnect", () => {
    pipe3.feedOpus(fakeOpus);
    return humanHeard.length >= beforeRejoinHeard + 3;
  }, { ms: 5000 });
  // Explicit primary leave ("primary left") still ends the voice pipe cleanly with EXIT_PRIMARY (5)
  primary2.ws.send(JSON.stringify({ type: "leave" }));
  const leaveExit = await Promise.race([
    pipe3.waitExit(),
    pause("wait for explicit leave exit", 4000).then(() => ({ code: -1, reason: "timeout" })),
  ]);
  check("transient primary drop reaps (4007) then auto-recovers live SFU audio on rejoin, while explicit leave exits 5",
    reaped && reconnected && gotAudioAfterRejoin && leaveExit.code === EXIT_PRIMARY,
    JSON.stringify({ reaped, reconnected, gotAudioAfterRejoin, leaveExit }));
} finally {
  await cleanup();
}

S.done();
