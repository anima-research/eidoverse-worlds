// gate: os=linux
// agent-audio-ffmpeg-test — real ffmpeg/libopus encoding rows for services/agent-audio.
// Runs on Linux CI (where .github/workflows/protocol-gate.yml installs ffmpeg on this suite's shard);
// fails loudly (exit 77) if ffmpeg is missing rather than skipping quietly.
//
//   BUN_RUNTIME_TRANSPILER_CACHE_PATH=0 bun test/services/agent-audio-ffmpeg-test.ts
import { existsSync } from "node:fs";
import type { RtpPacket } from "werift";
import { suite } from "../gate/suite.ts";
import { tryUntil } from "../gate/wait.ts";
import { FfmpegOpusEncoder, resolveFfmpegBin } from "../../services/agent-audio/codec.ts";
import { runCodecPreflight } from "../../services/agent-audio/preflight.ts";
import { AgentAudioPipe } from "../../services/agent-audio/pipe.ts";

// No tool, no run: a named SKIP and exit 77, which the gate counts as a failure (#367)
const resolvedFfmpeg = resolveFfmpegBin();
if (!existsSync(resolvedFfmpeg) && !Bun.which(resolvedFfmpeg)) {
  console.log(`SKIP agent-audio-ffmpeg: ${resolvedFfmpeg} not on PATH (Linux: as .github/workflows/protocol-gate.yml installs it; macOS: brew install ffmpeg)`);
  process.exit(77);
}

const S = suite("agent-audio-ffmpeg");
const check = (name: string, ok: unknown, detail?: unknown) => S.check(name, ok, detail);

// 1. Preflight real tone via ffmpeg/libopus
{
  const codecCheck = await runCodecPreflight({ ffmpegBin: resolvedFfmpeg });
  check("runCodecPreflight encodes a real tone via ffmpeg/libopus into Opus RTP packets",
    codecCheck.ok && codecCheck.packets >= 4, codecCheck.detail);
}

// 2. Non-48k input resampling handled directly by ffmpeg (-ar 24000 -> 48k Opus)
{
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
}

// 3. Two consecutive 2-second utterances (100 frames each) through one real encoder: both must drain all 100 frames
// well before timeout (catches ffmpeg input-probe stalls and trapped Opus lookahead tail).
{
  let multiCount = 0;
  const multiEnc = new FfmpegOpusEncoder(() => { multiCount++; }, { ffmpegBin: resolvedFfmpeg, inRate: 48000, inChannels: 1 });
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

// 4. Startup-close leak guard: close() during UDP bind must never spawn an orphaned ffmpeg or leak the socket
{
  const leakEnc = new FfmpegOpusEncoder(() => {}, { ffmpegBin: resolvedFfmpeg, inRate: 48000, inChannels: 1, onError: () => {} });
  const startDone = leakEnc.encodeAndDrain(new Uint8Array(1920), 1, 500).catch(() => {});
  leakEnc.close();
  await startDone;
  const leakedProc = (leakEnc as unknown as { proc: unknown }).proc !== null;
  const leakedUdp = (leakEnc as unknown as { udp: unknown }).udp !== null;
  check("FfmpegOpusEncoder.close() during startup bind spawns no orphan ffmpeg and closes its UDP socket",
    !leakedProc && !leakedUdp, JSON.stringify({ leakedProc, leakedUdp }));
}

// 5. Streaming `--stdio-in` path: 100 x 20 ms chunks fed with drain:false + EOF tail flush must deliver frames
{
  const streamPipe = new AgentAudioPipe({
    worldUrl: "ws://127.0.0.1:0/ws", world: "commons", id: "stream-bot",
    ffmpegBin: resolvedFfmpeg, inRate: 48000, inChannels: 1, log: () => {},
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

S.done();
