// agent-audio-test — proves the simplified, source-agnostic agent audio pipe (services/agent-audio):
//   1. Unit rows: codec preflight, ffmpeg non-48k resampling, CLI parser, Origin CSRF guard,
//      and drift-free RtpPacer (failed-emit & barge-in clear cancel attest).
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
import { ROOT, foundWorlds, scratchState, startServer } from "../harness/harness.ts";
import { suite } from "../gate/suite.ts";
import { pause, tryUntil, until } from "../gate/wait.ts";
import { helloOf } from "../../shared/protocol/hello.js";
import { FfmpegOpusEncoder, resolveFfmpegBin } from "../../services/agent-audio/codec.ts";
import { OPUS_FRAME_SAMPLES, RtpPacer } from "../../services/agent-audio/pacer.ts";
import { runCodecPreflight } from "../../services/agent-audio/preflight.ts";
import { SfuPeer, type SfuCredential } from "../../services/agent-audio/sfu-peer.ts";
import { AgentAudioPipe, hasCrossOriginHeader } from "../../services/agent-audio/pipe.ts";
import { parseCliArgs } from "../../services/agent-audio/index.ts";

const S = suite("agent-audio");
const check = (name: string, ok: unknown, detail?: unknown) => S.check(name, ok, detail);

// ---- 1. Pure unit rows: codec preflight, resampling, CLI, Origin CSRF guard, RtpPacer ----
{
  const missing = await runCodecPreflight({ ffmpegBin: "__missing_ffmpeg_bin__" });
  check("runCodecPreflight fails loudly when ffmpeg binary is missing",
    !missing.ok && /failed|not found|ffmpeg|spawn/i.test(missing.detail), missing.detail);

  const resolvedFfmpeg = resolveFfmpegBin();
  if (Bun.which(resolvedFfmpeg)) {
    const codecCheck = await runCodecPreflight({ ffmpegBin: resolvedFfmpeg });
    check("runCodecPreflight encodes a real tone via ffmpeg/libopus into Opus RTP packets",
      codecCheck.ok && codecCheck.packets >= 4, codecCheck.detail);

    // Non-48k input resampling handled directly by ffmpeg (-ar 24000 -> 48k Opus)
    const pkts24: RtpPacket[] = [];
    const enc24 = new FfmpegOpusEncoder((rtp) => pkts24.push(rtp), { ffmpegBin: resolvedFfmpeg, inRate: 24000, inChannels: 1 });
    try {
      const pcm24 = new Uint8Array(2400 * 2); // 100 ms @ 24 kHz mono
      const dv = new DataView(pcm24.buffer);
      for (let i = 0; i < 2400; i++) dv.setInt16(i * 2, Math.round(Math.sin((2 * Math.PI * 440 * i) / 24000) * 12000), true);
      await enc24.encodeAndDrain(pcm24, 4, 4000);
      check("FfmpegOpusEncoder resamples 24 kHz PCM directly to 48 kHz Opus RTP packets",
        pkts24.length >= 4 && pkts24.every((p) => p.payload.length > 0), `packets=${pkts24.length}`);
    } finally {
      enc24.close();
    }

    // Two consecutive 2-second utterances (100 frames each) through one real encoder: both must drain all 100 frames
    // well before timeout (catches ffmpeg input-probe stalls and trapped Opus lookahead tail).
    let multiCount = 0;
    const multiEnc = new FfmpegOpusEncoder(() => { multiCount++; }, { inRate: 48000, inChannels: 1 });
    try {
      const pcm2s = new Uint8Array(48000 * 2 * 2);
      const dv = new DataView(pcm2s.buffer);
      for (let i = 0; i < 48000 * 2; i++) dv.setInt16(i * 2, Math.round(Math.sin((2 * Math.PI * 440 * i) / 48000) * 12000), true);
      const res: Array<{ frames: number; ms: number }> = [];
      for (let line = 0; line < 2; line++) {
        const before = multiCount;
        const t0 = Date.now();
        await multiEnc.encodeAndDrain(pcm2s, 100, 3000);
        res.push({ frames: multiCount - before, ms: Date.now() - t0 });
      }
      check("FfmpegOpusEncoder drains two consecutive 2 s lines (100 frames each) without probe or tail timeout",
        res.every((r) => r.frames >= 100 && r.ms < 1500), JSON.stringify(res));
    } finally {
      multiEnc.close();
    }
  }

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

  // Startup-close leak guard (Hesperus): close() during UDP bind must never spawn an orphaned ffmpeg or leak the socket
  {
    const leakEnc = new FfmpegOpusEncoder(() => {}, { inRate: 48000, inChannels: 1, onError: () => {} });
    const startDone = leakEnc.encodeAndDrain(new Uint8Array(1920), 1, 500).catch(() => {});
    leakEnc.close();
    await startDone;
    const leakedProc = (leakEnc as unknown as { proc: unknown }).proc !== null;
    const leakedUdp = (leakEnc as unknown as { udp: unknown }).udp !== null;
    check("FfmpegOpusEncoder.close() during startup bind spawns no orphan ffmpeg and closes its UDP socket",
      !leakedProc && !leakedUdp, JSON.stringify({ leakedProc, leakedUdp }));
  }

  // Streaming `--stdio-in` path (Hesperus): 100 x 20 ms chunks fed with drain:false + EOF tail flush must deliver frames
  {
    const streamPipe = new AgentAudioPipe({
      worldUrl: "ws://127.0.0.1:0/ws", world: "commons", id: "stream-bot",
      inRate: 48000, inChannels: 1, log: () => {},
    });
    const chunk20ms = new Uint8Array(960 * 2);
    const dv = new DataView(chunk20ms.buffer);
    for (let i = 0; i < 960; i++) dv.setInt16(i * 2, Math.round(Math.sin((2 * Math.PI * 440 * i) / 48000) * 12000), true);
    for (let i = 0; i < 100; i++) await streamPipe.feedPcm(chunk20ms, null, { drain: false });
    await streamPipe.feedPcm(new Uint8Array(Math.round(48000 * 0.06) * 2));
    const streamedOk = await tryUntil("streaming chunks arrive in pacer",
      () => streamPipe.status().queuedMs >= 1600, { ms: 2000 });
    const queuedMs = streamPipe.status().queuedMs;
    streamPipe.close();
    check("streaming feedPcm(drain:false) + EOF flush delivers queued frames (never dropped after write returns)",
      streamedOk, JSON.stringify({ queuedMs }));
  }
}

// ---- 2. Live world server + in-process SFU end-to-end proof ----
const W = mkdtempSync(join(tmpdir(), "ew-agent-audio-"));
foundWorlds(W, ["commons"], "owner");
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
  check("barge-in clear/hush drops queued packets and never attests cleared utterance",
    !falsePerformed && !falseAired, JSON.stringify({ seq: say2.seq, falsePerformed, falseAired }));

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
    inFormat: "opus", outFormat: "opus",
    onWorldClose: (code) => { reapCode = code; },
    log: () => {},
  });
  pipes.push(pipe3);
  await pipe3.start();
  await pipe3.waitReady(8000);
  agentPrimary.ws.close(1000, "bye");
  const reaped = await tryUntil("primary departure reaps bound voice aux leg with 4007", () => reapCode === 4007, { ms: 3000 });
  check("primary leaving reaps bound voice aux leg (4007)", reaped, `code=${reapCode}`);
} finally {
  await cleanup();
}

S.done();
