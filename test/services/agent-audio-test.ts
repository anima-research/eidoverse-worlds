// agent-audio-test — proves the source-agnostic agent audio pipe (services/agent-audio):
//   1. PCM craft, WAV parsing, TTS chunking, preflight silence rejection, and drift-free RtpPacer (unit)
//   2. Live world server + in-process SFU: bound surface:"voice" aux leg auth/reaping, outbound speech
//      to a human SFU peer, fail-closed opt-in hearing, authoritative SpeechGate proximity gating,
//      post-airing attest -> performed (both aux leg and primary-owned SFU leg), and barge-in clear().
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
import { sha256 } from "../../shared/protocol/hash.js";
import {
  pcmPeak,
  parseWavPcm16,
  preparePcm48k,
  sineTonePcm,
  silencePcm,
} from "../../services/agent-audio/pcm-craft.ts";
import { OPUS_FRAME_SAMPLES, RtpPacer } from "../../services/agent-audio/pacer.ts";
import { preflightOpusEncoder, validateSynthesizedPcm } from "../../services/agent-audio/preflight.ts";
import { resolveFfmpegBin } from "../../services/agent-audio/codec.ts";
import { SfuPeer, type SfuCredential } from "../../services/agent-audio/sfu-peer.ts";
import { AgentAudioPipe } from "../../services/agent-audio/pipe.ts";

const S = suite("agent-audio");
const check = (name: string, ok: unknown, detail?: unknown) => S.check(name, ok, detail);

// ---- 1. Pure unit rows: PCM craft, WAV, preflight silence/codec guard, RtpPacer ----
{
  // WAV parser (including streaming 0xFFFFFFFF data size)
  const tone24 = sineTonePcm(120, 24000, 440, 12000);
  const wav = new Uint8Array(44 + tone24.byteLength);
  const dv = new DataView(wav.buffer);
  wav.set(Buffer.from("RIFF"), 0); dv.setUint32(4, 36 + tone24.byteLength, true);
  wav.set(Buffer.from("WAVEfmt "), 8); dv.setUint32(16, 16, true);
  dv.setUint16(20, 1, true); dv.setUint16(22, 1, true);
  dv.setUint32(24, 24000, true); dv.setUint32(28, 48000, true);
  dv.setUint16(32, 2, true); dv.setUint16(34, 16, true);
  wav.set(Buffer.from("data"), 36); dv.setUint32(40, 0xffffffff, true);
  wav.set(tone24, 44);
  const parsed = parseWavPcm16(wav);
  check("parseWavPcm16 parses streaming WAV header and recovers PCM16",
    parsed.rate === 24000 && parsed.channels === 1 && parsed.pcm.byteLength === tone24.byteLength,
    JSON.stringify({ rate: parsed.rate, ch: parsed.channels, bytes: parsed.pcm.byteLength }));

  const crafted = preparePcm48k(tone24, 24000, 1, { craft: true, gainDb: -5, breathAfter: true });
  const expectedMinBytes = Math.round((0.12 + 0.18) * 48000) * 2 - 4000;
  check("preparePcm48k resamples 24k -> 48k, applies -5 dB gain, and appends breath silence",
    crafted.byteLength >= expectedMinBytes && pcmPeak(crafted) > 4000 && pcmPeak(crafted) < 8500,
    JSON.stringify({ bytes: crafted.byteLength, peak: pcmPeak(crafted) }));

  // Preflight silence rejection (Hesperus Rule 2: never air fabricated silence) + codec selftest
  const silentRes = validateSynthesizedPcm(silencePcm(400, 22050), 22050, 1);
  const goodRes = validateSynthesizedPcm(tone24, 24000, 1);
  const shortRes = validateSynthesizedPcm(sineTonePcm(10, 24000), 24000, 1);
  check("preflight rejects digital silence loudly", !silentRes.ok && /silence/i.test(silentRes.reason), JSON.stringify(silentRes));
  check("preflight rejects implausibly short audio", !shortRes.ok && /duration/i.test(shortRes.reason), JSON.stringify(shortRes));
  check("preflight accepts real non-silent audio with peak and duration", goodRes.ok && goodRes.peak > 10000, JSON.stringify(goodRes));

  const opusPassCheck = await preflightOpusEncoder({ inFormat: "opus" });
  const missingFfmpegCheck = await preflightOpusEncoder({ ffmpegBin: "__missing_ffmpeg_bin__" });
  check("preflightOpusEncoder passes in zero-ffmpeg opus passthrough mode", opusPassCheck.ok, opusPassCheck.detail);
  check("preflightOpusEncoder fails loudly when ffmpeg binary is missing",
    !missingFfmpegCheck.ok && /failed|not found|ffmpeg/i.test(missingFfmpegCheck.detail), missingFfmpegCheck.detail);
  const resolvedFfmpeg = resolveFfmpegBin();
  if (Bun.which(resolvedFfmpeg)) {
    const codecCheck = await preflightOpusEncoder({ ffmpegBin: resolvedFfmpeg });
    check("preflightOpusEncoder encodes a real tone via ffmpeg/libopus into Opus RTP packets",
      codecCheck.ok, codecCheck.detail);
  }

  // Deterministic fake-clock RtpPacer: exact 20 ms pacing, failed-emit suppresses attest, barge-in clear cancels mark()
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

  // Disconnected SFU (emit returns false) marks utterance undelivered so pipe will NOT falsely attest
  deliver = false;
  pacer.enqueue(mkRtp(4, OPUS_FRAME_SAMPLES * 3));
  pacer.mark((ok) => marks.push({ label: "utt-dropped", ok }));
  now += 20; pacer.step();
  check("disconnected SFU (emit=false) signals mark(false) so false attest is never sent",
    marks.some((m) => m.label === "utt-dropped" && m.ok === false), JSON.stringify(marks));
  deliver = true;

  // Barge-in clear() drops queued RTP and cancels pending attest mark
  pacer.enqueue(mkRtp(5, OPUS_FRAME_SAMPLES * 4));
  pacer.enqueue(mkRtp(6, OPUS_FRAME_SAMPLES * 5));
  pacer.mark((ok) => marks.push({ label: "utt-2-aborted", ok }));
  const dropped = pacer.clear();
  now += 500; pacer.step();
  check("barge-in clear() drops queued packets and cancels pending attest mark",
    dropped === 2 && !marks.some((m) => m.label === "utt-2-aborted"),
    JSON.stringify({ dropped, marks }));
  pacer.close();
}

// ---- 2. Live world server + in-process SFU end-to-end proof ----
const W = mkdtempSync(join(tmpdir(), "ew-agent-audio-"));
foundWorlds(W, ["commons"], "owner");
const tokensPath = join(W, "tokens.json");
const AGENT_TOK = "agent-audio-test-token";
const OTHER_TOK = "other-agent-test-token";
writeFileSync(tokensPath, JSON.stringify({
  [AGENT_TOK]: { id: "tycho-bot", name: "tycho-bot", world: "commons" },
  [OTHER_TOK]: { id: "other-bot", name: "other-bot", world: "commons" },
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

  // Helper: join world as an embodied client with message recorder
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

  // 2a. Security gate: voice aux leg refused without live primary (4008)
  {
    let err = "";
    try { await joinWorld({ id: "tycho-bot", agentToken: AGENT_TOK, surface: "voice" }); }
    catch (e) { err = (e as Error).message; }
    check("bound voice aux leg is refused when no embodied primary is seated",
      /no embodied|join the world first/i.test(err), err);
  }

  // Seat embodied primary for tycho-bot, owner (to enable proximity speech), AND an embodied human listener ("human")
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

  // 2b. Security gate: unprivileged spectator cannot request relay-cred
  {
    const spec = await joinWorld({ id: "watcher", spectate: true });
    spec.ws.send(JSON.stringify({ type: "relay-cred" }));
    const refused = await tryUntil("spectator relay-cred refused",
      () => spec.msgs.some((m) => m.type === "error" && /embodied primary|voice leg/i.test(String(m.error))), { ms: 2000 });
    check("spectator is refused relay-cred", refused, JSON.stringify(spec.msgs.filter((m) => m.type === "error")));
    spec.ws.close();
  }

  // 2c. Security gate: mismatched account cannot attach a voice aux leg to an embodied primary (exact 4009)
  //     and unauthenticated socket cannot claim a reserved agent identity (exact 4004).
  {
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
    check("mismatched account cannot attach voice aux leg to another identity (4009)",
      r4009.code === 4009 && /credential/i.test(r4009.err), JSON.stringify(r4009));
    const r4004 = await tryAux("tycho-bot");
    check("unauthenticated socket cannot claim a reserved agent identity for a voice aux leg (4004)",
      r4004.code === 4004 && /reserved/i.test(r4004.err), JSON.stringify(r4004));
  }

  // 2d. Bring up human's SFU peer (same exact SFU lane browsers use)
  const humanHeard: Array<{ speaker: string; rtp: RtpPacket }> = [];
  let humanAnswersSent = 0;
  const humanPeer = new SfuPeer({
    send: (f) => {
      if (f.type === "sfu-answer") humanAnswersSent++;
      human.ws.send(JSON.stringify(f));
    },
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
  await humanPeer.waitConnected(8000);
  check("human listener connected to world SFU", humanPeer.isConnected(), JSON.stringify(humanPeer.diag()));

  // 2e. Bring up AgentAudioPipe as bound `surface:"voice"` aux leg with loopback WS server + Opus passthrough
  const agentHeard: Array<{ speaker: string; format: string; bytes: number }> = [];
  const agentOwnSays: Array<{ seq: number; text: string }> = [];
  const agentAired: number[] = [];
  let pipeClosedCode: number | null = null;
  const pipe = new AgentAudioPipe({
    worldUrl: WS_URL,
    world: "commons",
    id: "tycho-bot",
    agentToken: AGENT_TOK,
    listenPort: 0, // OS-assigned ephemeral loopback port
    inFormat: "opus",
    outFormat: "opus",
    hear: false, // fail-closed by default!
    onHeard: (ev) => agentHeard.push({ speaker: ev.speaker, format: ev.format, bytes: ev.data.byteLength }),
    onOwnSay: (ev) => agentOwnSays.push(ev),
    onAired: (seq) => agentAired.push(seq),
    onWorldClose: (code) => { pipeClosedCode = code; },
    log: () => {},
    onError: (m) => console.error("[test-pipe]", m),
  });
  pipes.push(pipe);
  const { listenPort } = await pipe.start({ connectTimeoutMs: 8000 });
  check("AgentAudioPipe connected via bound voice aux leg and opened loopback WS",
    pipe.status().connected && listenPort != null && listenPort > 0,
    JSON.stringify({ status: pipe.status(), listenPort }));

  const sawVoiceRelayTransition = await tryUntil("human sees agent voice-relay surface-transition",
    () => human.msgs.some((m) => m.type === "surface-transition" && m.id === "tycho-bot" && m.surface === "voice-relay" && typeof m.gen === "number"),
    { ms: 3000 });
  check("neighbors receive surface-transition for agent's voice-relay leg", sawVoiceRelayTransition);

  // Connect a local client to the agent's loopback WS audio pipe (simulating Live API / ElevenLabs / TTS)
  const localWs = new WebSocket(`ws://127.0.0.1:${listenPort}`);
  openSockets.push(localWs);
  const localMsgs: Record<string, unknown>[] = [];
  await new Promise<void>((res, rej) => {
    localWs.onmessage = (ev) => {
      const m = JSON.parse(String(ev.data)) as Record<string, unknown>;
      localMsgs.push(m);
      if (m.type === "status") res();
    };
    localWs.onerror = () => rej(new Error("localWs error"));
  });

  // 2f. Fail-closed: human hears 0 packets before giving voice-consent
  const fakeOpus = Buffer.from([0xf8, 0xff, 0xfe, 0x11, 0x22, 0x33]);
  for (let i = 0; i < 6; i++) localWs.send(fakeOpus);
  await tryUntil("agent sent packets onto SFU", () => pipe.status().txPackets >= 5, { ms: 2000 });
  check("fail-closed: unconsented human receives 0 packets from agent", humanHeard.length === 0, `heard=${humanHeard.length}`);

  // 2g. Consented outbound speech: human grants voice-consent -> receives agent's Opus RTP with speaker === "tycho-bot" + mic cue
  const answersBeforeConsent = humanAnswersSent;
  human.ws.send(JSON.stringify({ type: "voice-consent", recv: true }));
  await tryUntil("human negotiates route and sends SFU answer for tycho-bot",
    () => human.msgs.some((m) => m.type === "sfu-route" && m.speaker === "tycho-bot") && humanAnswersSent > answersBeforeConsent, { ms: 4000 });
  const humanGotAgent = await tryUntil("human receives agent Opus RTP", () => {
    localWs.send(fakeOpus);
    return humanHeard.filter((h) => h.speaker === "tycho-bot").length >= 5;
  }, { ms: 4000 });
  const sawMicCue = human.msgs.some((m) => m.type === "typing" && m.id === "tycho-bot" && m.state === "mic");
  check("consented human hears agent on the same SFU lane (tagged tycho-bot)",
    humanGotAgent, JSON.stringify({ count: humanHeard.length, speakers: [...new Set(humanHeard.map((h) => h.speaker))], pipe: pipe.status(), human: humanPeer.diag(), humanAnswersSent, consentReply: human.msgs.filter((m) => m.type === "voice-consent" || m.type === "sfu-route" || m.type === "error") }));
  check("agent broadcasts typing state=mic cue while audio flows", sawMicCue);

  // 2h. Proximity gating via authoritative SpeechGate (moving agent's PRIMARY body out of 20 m radius stops SFU audio!)
  const lastPoseX = (id: string) => {
    for (let i = human.msgs.length - 1; i >= 0; i--) {
      const m = human.msgs[i] as { type?: string; poses?: Record<string, { p?: number[] }> };
      const p = m.type === "frame" ? m.poses?.[id]?.p : undefined;
      if (Array.isArray(p)) return p[0];
    }
    return null;
  };
  sendPose(agentPrimary.ws, 100, 0);
  await until("human observes primary pose outside proximity radius",
    () => (lastPoseX("tycho-bot") ?? 0) >= 90, { ms: 3000 });
  const beforeFar = humanHeard.length;
  for (let i = 0; i < 8; i++) localWs.send(fakeOpus);
  const txTarget = pipe.status().txPackets + 6;
  await tryUntil("agent transmitted far packets", () => pipe.status().txPackets >= txTarget, { ms: 3000 });
  await pause("confirm no far-range packets arrive on human SFU track", 120);
  check("authoritative SpeechGate suppresses agent voice outside proximity radius (no sfu-pos spoof needed)",
    humanHeard.length === beforeFar, `before=${beforeFar} after=${humanHeard.length}`);
  sendPose(agentPrimary.ws, 0, 0);
  await until("human observes primary pose back inside proximity radius",
    () => lastPoseX("tycho-bot") === 0, { ms: 3000 });

  // 2h-b. Moderator voice mute enforces at SFU ingress on bound voice aux leg + survives aux 4002 takeover mint!
  owner.ws.send(JSON.stringify({ type: "voice-moderate", id: "tycho-bot", muted: true, minutes: 5 }));
  await tryUntil("agent pipe notified of moderator voice mute", () => pipe.status().muted === true, { ms: 3000 });
  const beforeMuted = humanHeard.length;
  for (let i = 0; i < 6; i++) localWs.send(fakeOpus);
  const muteTxTarget = pipe.status().txPackets + 5;
  await tryUntil("agent sent packets while muted", () => pipe.status().txPackets >= muteTxTarget, { ms: 3000 });
  await pause("confirm muted packets are dropped at SFU ingress", 120);
  check("moderator voice mute silences bound voice aux leg at SFU ingress",
    pipe.status().muted === true && humanHeard.length === beforeMuted,
    JSON.stringify({ muted: pipe.status().muted, beforeMuted, afterMuted: humanHeard.length }));

  // 2h-c. Aux 4002 takeover while voice-muted: old leg closes 4002 AND newly minted aux leg stays muted!
  pipeClosedCode = null;
  const pipeTakeover = new AgentAudioPipe({
    worldUrl: WS_URL, world: "commons", id: "tycho-bot", agentToken: AGENT_TOK,
    inFormat: "opus", outFormat: "opus", log: () => {},
  });
  pipes.push(pipeTakeover);
  await pipeTakeover.start({ connectTimeoutMs: 8000 });
  const got4002 = await tryUntil("superseded aux leg received 4002", () => pipeClosedCode === 4002, { ms: 3000 });
  const beforeMutedMint = humanHeard.length;
  for (let i = 0; i < 6; i++) pipeTakeover.speakOpusFrame(fakeOpus);
  await tryUntil("takeover aux leg sent packets while muted", () => pipeTakeover.status().txPackets >= 5, { ms: 3000 });
  await pause("confirm muted-on-mint packets are dropped at SFU ingress", 120);
  check("aux 4002 takeover retires old leg and re-applies moderator mute on fresh relay-cred mint",
    got4002 && pipeTakeover.status().muted === true && humanHeard.length === beforeMutedMint,
    JSON.stringify({ got4002, muted: pipeTakeover.status().muted, beforeMutedMint, after: humanHeard.length }));

  // Unmute and continue on pipeTakeover (re-open a local WS on a fresh pipe or test directly via pipeTakeover)
  owner.ws.send(JSON.stringify({ type: "voice-moderate", id: "tycho-bot", muted: false }));
  await tryUntil("takeover aux leg unmuted", () => pipeTakeover.status().muted === false, { ms: 3000 });
  pipe.close();

  // 2i. Inbound hearing (Human -> Agent): fail-closed until opt-in `setHear(true)`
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
  await pause("confirm unconsented agent receives 0 packets from speaking human", 150);
  check("fail-closed hearing: agent receives 0 packets from human before opt-in",
    agentHeard.length === 0, `agentHeard=${agentHeard.length}`);

  // Switch active listening pipe to a loopback-WS-backed pipe2 so we verify BOTH callback and local WS `heard`
  const pipeActive = new AgentAudioPipe({
    worldUrl: WS_URL, world: "commons", id: "tycho-bot", agentToken: AGENT_TOK,
    listenPort: 0, inFormat: "opus", outFormat: "opus", hear: false,
    onHeard: (ev) => agentHeard.push({ speaker: ev.speaker, format: ev.format, bytes: ev.data.byteLength }),
    onOwnSay: (ev) => agentOwnSays.push(ev),
    onAired: (seq) => agentAired.push(seq),
    log: () => {},
  });
  pipes.push(pipeActive);
  const { listenPort: listenPort2 } = await pipeActive.start({ connectTimeoutMs: 8000 });
  const localWs2 = new WebSocket(`ws://127.0.0.1:${listenPort2}`);
  openSockets.push(localWs2);
  const localMsgs2: Record<string, unknown>[] = [];
  await new Promise<void>((res, rej) => {
    localWs2.onmessage = (ev) => { const m = JSON.parse(String(ev.data)) as Record<string, unknown>; localMsgs2.push(m); if (m.type === "status") res(); };
    localWs2.onerror = () => rej(new Error("localWs2 error"));
  });

  localWs2.send(JSON.stringify({ type: "hear", recv: true }));
  await tryUntil("agent enabled hearing and received human track",
    () => pipeActive.status().hearing === true && pipeActive.status().speakers.includes("human"), { ms: 4000 });
  const agentGotHuman = await tryUntil("agent hears human Opus RTP", () => {
    humanSpeak(2);
    return agentHeard.filter((h) => h.speaker === "human").length >= 4;
  }, { ms: 4000 });
  const localGotHeard = localMsgs2.some((m) => m.type === "heard" && m.speaker === "human" && m.format === "opus");
  check("opt-in hearing delivers per-speaker remote audio from human to agent pipe and local WS",
    agentGotHuman && localGotHeard, JSON.stringify({ count: agentHeard.length, localGotHeard }));

  // 2j. Performance attestation (`say` on primary -> voice leg airs + attests -> human receives `performed`)
  const sayText = "Hello from the first-class audio pipe.";
  agentPrimary.ws.send(JSON.stringify({ type: "request", id: "say-1", verb: "say", args: { text: sayText } }));
  const gotOwnSay = await tryUntil("voice aux leg receives own say echo",
    () => agentOwnSays.some((s) => s.text === sayText), { ms: 3000 });
  const saySeq = agentOwnSays.find((s) => s.text === sayText)?.seq;
  check("bound voice leg receives own primary say echo with seq", gotOwnSay && Number.isSafeInteger(saySeq), JSON.stringify(agentOwnSays));

  localWs2.send(JSON.stringify({ type: "audio", opus: fakeOpus.toString("base64"), seq: saySeq }));
  const humanGotPerformed = await tryUntil("human receives performed receipt after airing",
    () => human.msgs.some((m) => m.type === "performed" && m.id === "tycho-bot" && m.seq === saySeq), { ms: 3000 });
  const perfMsg = human.msgs.find((m) => m.type === "performed" && m.id === "tycho-bot" && m.seq === saySeq) as { gen?: number } | undefined;
  check("post-airing attest broadcasts performed with gen >= mediaGen (suppressing double-TTS)",
    humanGotPerformed && agentAired.includes(saySeq!) && (perfMsg?.gen ?? 0) >= (pipeActive.status().mediaGen ?? 0),
    JSON.stringify({ perfMsg, mediaGen: pipeActive.status().mediaGen, agentAired }));

  // 2k. Real `--bridge` (`EIDO_MEDIA_PORT`) end-to-end: primary takes over SFU while aux is still open,
  //     aux closes afterwards WITHOUT tearing down primary's SFU leg (`ownsRelayLeg`),
  //     bridge pipe populates `id` from `relay-cred`, ignores other players' mutes, and attests `speak` -> `aired`!
  {
    let bridgeMediaGen: number | null = null;
    const bridgeSays = new Map<number, string>();
    let bridgeClient: { send(s: string): void } | null = null;
    const bridgeSrv = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      fetch: (req, s) => s.upgrade(req) ? undefined : new Response("ws only", { status: 426 }),
      websocket: {
        open: (ws) => {
          bridgeClient = ws as never;
          agentPrimary.ws.send(JSON.stringify({ type: "relay-cred", publish: true, subscribe: true }));
        },
        message: (_ws, raw) => {
          const f = JSON.parse(String(raw)) as { type?: string; seq?: number; active?: boolean };
          if (f.type === "aired") {
            const text = bridgeSays.get(Number(f.seq));
            if (text && bridgeMediaGen != null) {
              agentPrimary.ws.send(JSON.stringify({ type: "attest", seq: Number(f.seq), digest: sha256(text), gen: bridgeMediaGen }));
            }
          } else if (f.type === "speaking") {
            agentPrimary.ws.send(JSON.stringify({ type: "typing", to: null, state: f.active ? "mic" : "off" }));
          } else {
            agentPrimary.ws.send(String(raw));
          }
        },
        close: () => {
          bridgeClient = null;
          agentPrimary.ws.send(JSON.stringify({ type: "typing", to: null, state: "off" }));
          agentPrimary.ws.send(JSON.stringify({ type: "voice-consent", recv: false }));
        },
      },
    });
    const forwardToBridge = (ev: MessageEvent) => {
      const m = JSON.parse(String(ev.data)) as Record<string, unknown>;
      if (m.type === "relay-cred" && typeof m.gen === "number") bridgeMediaGen = m.gen;
      if (["relay-cred", "sfu-offer", "sfu-ice", "sfu-route", "voice-consent", "surface-transition", "voice-service", "voice-moderated"].includes(String(m.type))) {
        try { bridgeClient?.send(String(ev.data)); } catch {}
      }
    };
    agentPrimary.ws.addEventListener("message", forwardToBridge);

    try {
      // Omit `id` intentionally (matches documented `--bridge` CLI usage!)
      const bridgeOwnSays: Array<{ seq: number; text: string }> = [];
      const bridgePipe = new AgentAudioPipe({
        bridgeUrl: `ws://127.0.0.1:${bridgeSrv.port}`,
        inFormat: "opus",
        outFormat: "opus",
        onOwnSay: (ev) => bridgeOwnSays.push(ev),
        log: () => {},
      });
      pipes.push(bridgePipe);
      await bridgePipe.start({ connectTimeoutMs: 8000 });
      check("--bridge mode populates id from relay-cred even when --id is omitted",
        bridgePipe.status().connected && bridgePipe.status().id === "tycho-bot",
        JSON.stringify(bridgePipe.status()));

      // Closing the superseded aux leg now MUST NOT revoke primary's SFU leg (`ownsRelayLeg` guard)
      const retiredBeforeAuxClose = human.msgs.filter((m) => m.type === "surface-transition" && m.id === "tycho-bot" && m.surface === "voice-relay" && m.gen === null).length;
      pipeActive.close();
      await pause("verify closing non-owning aux leg does not revoke primary SFU leg", 150);
      const retiredAfterAuxClose = human.msgs.filter((m) => m.type === "surface-transition" && m.id === "tycho-bot" && m.surface === "voice-relay" && m.gen === null).length;
      check("closing non-owning aux leg does NOT tear down primary-owned SFU leg",
        retiredAfterAuxClose === retiredBeforeAuxClose && bridgePipe.status().connected,
        JSON.stringify({ retiredBeforeAuxClose, retiredAfterAuxClose, connected: bridgePipe.status().connected }));

      // Moderating ANOTHER player ("human") must NOT flip bridgePipe's muted state
      owner.ws.send(JSON.stringify({ type: "voice-moderate", id: "human", muted: true, minutes: 5 }));
      await tryUntil("human voice-moderated broadcast received",
        () => agentPrimary.msgs.some((m) => m.type === "voice-moderated" && m.id === "human" && m.muted === true), { ms: 3000 });
      check("--bridge mode does NOT flip own muted state when another player is moderated",
        bridgePipe.status().muted === false, JSON.stringify(bridgePipe.status()));
      owner.ws.send(JSON.stringify({ type: "voice-moderate", id: "human", muted: false }));

      // Bridge `speak` -> `speakOpusFrame(..., { seq })` -> `aired` -> `attest` -> `performed`
      const primarySayText = "Primary bridge SFU attest check.";
      agentPrimary.ws.send(JSON.stringify({ type: "request", id: "say-p1", verb: "say", args: { text: primarySayText } }));
      const findPrimarySaySeq = () => {
        for (const m of agentPrimary.msgs) {
          if (m.type !== "log" || !Array.isArray(m.entries)) continue;
          const from = Number(m.from ?? 0);
          for (let i = 0; i < m.entries.length; i++) {
            const e = m.entries[i] as { kind?: string; body?: { text?: string } } | undefined;
            if (e?.kind === "say" && e.body?.text === primarySayText) return (from + i) * 1000;
          }
        }
        return null;
      };
      await until("primary say logged", () => findPrimarySaySeq() != null, { ms: 3000 });
      const pSeq = findPrimarySaySeq()!;
      bridgeSays.set(pSeq, primarySayText);
      bridgeClient!.send(JSON.stringify({ type: "speak", seq: pSeq, text: primarySayText }));
      await until("bridgePipe received speak trigger", () => bridgeOwnSays.some((s) => s.seq === pSeq), { ms: 2000 });
      bridgePipe.speakOpusFrame(fakeOpus, { seq: pSeq });
      const gotPrimaryPerf = await tryUntil("human receives performed from --bridge primary SFU attest",
        () => human.msgs.some((m) => m.type === "performed" && m.id === "tycho-bot" && m.seq === pSeq), { ms: 3000 });
      check("--bridge primary SFU leg attests via aired -> performed",
        gotPrimaryPerf, JSON.stringify({ pSeq, mediaGen: bridgePipe.status().mediaGen }));
      bridgePipe.close();
    } finally {
      agentPrimary.ws.removeEventListener("message", forwardToBridge);
      bridgeSrv.stop(true);
    }
  }

  // 2l. Aux voice leg disconnect revokes its own SFU leg cleanly while primary remains alive
  const pipeRevoke = new AgentAudioPipe({
    worldUrl: WS_URL, world: "commons", id: "tycho-bot", agentToken: AGENT_TOK,
    inFormat: "opus", outFormat: "opus", log: () => {},
  });
  pipes.push(pipeRevoke);
  await pipeRevoke.start({ connectTimeoutMs: 8000 });
  const retiredBefore = human.msgs.filter((m) => m.type === "surface-transition" && m.id === "tycho-bot" && m.surface === "voice-relay" && m.gen === null).length;
  pipeRevoke.close();
  const sawRevoke = await tryUntil("voice-relay revoked when owning aux leg closes",
    () => human.msgs.filter((m) => m.type === "surface-transition" && m.id === "tycho-bot" && m.surface === "voice-relay" && m.gen === null).length > retiredBefore,
    { ms: 3000 });
  check("closing owning bound voice aux leg revokes SFU relay leg without disturbing primary",
    sawRevoke && agentPrimary.closeCode() === null, JSON.stringify({ sawRevoke, primaryClosed: agentPrimary.closeCode() }));

  // 2m. Primary departure reaps bound voice aux leg (4007)
  const pipe2 = new AgentAudioPipe({
    worldUrl: WS_URL, world: "commons", id: "tycho-bot", agentToken: AGENT_TOK,
    inFormat: "opus", outFormat: "opus",
    onWorldClose: (code) => { pipeClosedCode = code; },
    log: () => {},
  });
  pipes.push(pipe2);
  await pipe2.start({ connectTimeoutMs: 8000 });
  pipeClosedCode = null;
  agentPrimary.ws.close(1000, "bye");
  const reaped = await tryUntil("primary departure reaps bound voice aux leg with 4007",
    () => pipeClosedCode === 4007, { ms: 3000 });
  check("primary leaving reaps bound voice aux leg (4007)", reaped, `code=${pipeClosedCode}`);
} finally {
  await cleanup();
}

S.done();
