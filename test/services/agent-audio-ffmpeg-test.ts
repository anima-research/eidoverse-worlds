// gate: os=linux
// agent-audio-ffmpeg-test — real ffmpeg/libopus encoding rows for services/agent-audio.
// Runs on Linux CI (where .github/workflows/protocol-gate.yml installs ffmpeg on this suite's shard);
// fails loudly (exit 77) if ffmpeg is missing rather than skipping quietly.
//
//   BUN_RUNTIME_TRANSPILER_CACHE_PATH=0 bun test/services/agent-audio-ffmpeg-test.ts
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { RtpHeader, RtpPacket } from "werift";
import { suite } from "../gate/suite.ts";
import { pause, tryUntil } from "../gate/wait.ts";
import { FfmpegOpusDecoder, FfmpegOpusEncoder, OpusPacketizer, resolveFfmpegBin } from "../../services/agent-audio/codec.ts";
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

// 6. Inbound --hear 16 kHz PCM decode path (Live API / STT format):
// Encode two distinct tones (440 Hz & 660 Hz) into Opus RTP packets, interleave them as two simultaneous speakers
// into AgentAudioPipe's inbound decoder path (outFormat: "pcm", outRate: 16000), verify loopback WS receives
// two separate non-silent 16 kHz PCM16LE streams tagged by speaker, and verify setHear(false) stops further frames
// and reaps both ffmpeg decoders cleanly.
{
  const makeTonePkts = async (hz: number) => {
    const pkts: RtpPacket[] = [];
    const enc = new FfmpegOpusEncoder((rtp) => pkts.push(rtp), { ffmpegBin: resolvedFfmpeg, inRate: 48000, inChannels: 1 });
    const tone = new Uint8Array(48000 * 2 * 0.6); // 600 ms @ 48 kHz mono
    const dv = new DataView(tone.buffer);
    for (let i = 0; i < 48000 * 0.6; i++) dv.setInt16(i * 2, Math.round(Math.sin((2 * Math.PI * hz * i) / 48000) * 14000), true);
    try {
      await enc.encodeAndDrain(tone, 28, 4000);
    } finally {
      enc.close();
    }
    return pkts;
  };
  const pktsA = await makeTonePkts(440);
  const pktsB = await makeTonePkts(660);

  const pipe = new AgentAudioPipe({
    worldUrl: "ws://127.0.0.1:0/ws", world: "commons", id: "hear-bot",
    listenPort: 0, ffmpegBin: resolvedFfmpeg, outFormat: "pcm", outRate: 16000, hear: true, log: () => {},
  });
  (pipe as unknown as { startLoopbackServer(p: number): void }).startLoopbackServer(0);
  const port = pipe.listenPort();
  const heard: Array<{ speaker: string; format: string; rate: number; pcm: string }> = [];
  const ws = new WebSocket(`ws://127.0.0.1:${port}/`);
  try {
    await new Promise<void>((res, rej) => { ws.onopen = () => res(); ws.onerror = (e) => rej(e); });
    ws.onmessage = (ev) => {
      const m = JSON.parse(String(ev.data));
      if (m.type === "heard") heard.push(m);
    };
    const feed = (pipe as unknown as { handleInboundRtp(s: string, r: RtpPacket): void }).handleInboundRtp.bind(pipe);
    const n = Math.min(pktsA.length, pktsB.length);
    const half = Math.max(18, Math.floor(n * 0.75));
    for (let i = 0; i < half; i++) {
      feed("human", pktsA[i]!);
      feed("pal", pktsB[i]!);
      await pause("pace interleaved 20 ms Opus RTP packets into decoders", 15);
    }
    const bytesFor = (sp: string) => heard.filter((m) => m.speaker === sp).reduce((sum, m) => sum + Buffer.from(m.pcm, "base64").byteLength, 0);
    const peakFor = (sp: string) => {
      let peak = 0;
      for (const m of heard) if (m.speaker === sp) {
        const b = Buffer.from(m.pcm, "base64");
        for (let i = 0; i + 1 < b.byteLength; i += 2) peak = Math.max(peak, Math.abs(b.readInt16LE(i)));
      }
      return peak;
    };
    const gotBoth = await tryUntil("16 kHz PCM heard frames arrive for both simultaneous speakers",
      () => bytesFor("human") >= 2400 && bytesFor("pal") >= 2400, { ms: 4000 });
    const bytesA = bytesFor("human"), bytesB = bytesFor("pal");
    const peakA = peakFor("human"), peakB = peakFor("pal");
    const activeDecoders = (pipe as unknown as { decoders: Map<string, unknown> }).decoders.size;
    const metaOk = heard.length > 0 && heard.every((m) => (m.speaker === "human" || m.speaker === "pal") && m.format === "pcm" && m.rate === 16000);
    // Turning hear off partway through stops further heard frames and closes both decoders cleanly.
    pipe.setHear(false);
    const clearedDecoders = (pipe as unknown as { decoders: Map<string, unknown> }).decoders.size === 0;
    await pause("drain any in-flight WS frames right after setHear(false)", 60);
    const countAfterOff = heard.length;
    for (let i = half; i < n; i++) {
      feed("human", pktsA[i]!);
      feed("pal", pktsB[i]!);
    }
    await pause("confirm no heard frames arrive after setHear(false)", 120);
    const stoppedAfterOff = heard.length === countAfterOff;
    check("inbound --hear decodes two simultaneous speakers to separate 16 kHz PCM16LE streams and stops/reaps cleanly on setHear(false)",
      gotBoth && bytesA <= 24000 && bytesB <= 24000 && metaOk && peakA > 500 && peakB > 500 && activeDecoders === 2 && clearedDecoders && stoppedAfterOff,
      JSON.stringify({ bytesA, bytesB, peakA, peakB, activeDecoders, clearedDecoders, stoppedAfterOff, extraAfterOff: heard.length - countAfterOff }));

    // 7. Decoder unexpected exit / crash recovery: killing a speaker's ffmpeg decoder evicts it from the map,
    // and the next incoming RTP packets transparently spawn a fresh decoder and deliver non-silent 16 kHz PCM again.
    pipe.setHear(true);
    heard.length = 0;
    for (let i = 0; i < half; i++) {
      feed("human", pktsA[i]!);
      await pause("pace initial packets before simulated decoder exit", 15);
    }
    const gotFirst = await tryUntil("initial 16 kHz PCM arrives before decoder exit",
      () => bytesFor("human") >= 2400, { ms: 4000 });
    const decMap = (pipe as unknown as { decoders: Map<string, { dec: { proc: Bun.Subprocess | null } }> }).decoders;
    const lastStart = (pipe as unknown as { decoderLastStart: Map<string, number> }).decoderLastStart;
    // Simulate a decoder that has been running longer than the 2 s restart cooldown.
    lastStart.set("human", Date.now() - 5000);
    const firstDec = decMap.get("human")?.dec;
    firstDec?.proc?.kill("SIGKILL");
    const evicted = await tryUntil("dead decoder is evicted from decoders map on exit",
      () => decMap.get("human")?.dec !== firstDec, { ms: 2000 });
    heard.length = 0;
    for (let i = 0; i < half; i++) {
      feed("human", pktsA[i]!);
      await pause("pace recovery packets after decoder exit", 15);
    }
    const gotRecovered = await tryUntil("16 kHz PCM resumes on a fresh decoder after unexpected exit",
      () => bytesFor("human") >= 2400, { ms: 4000 });
    const recoveredBytes = bytesFor("human");
    const recoveredPeak = peakFor("human");
    check("inbound --hear evicts a dead ffmpeg decoder and transparently recovers on subsequent packets",
      gotFirst && evicted && gotRecovered && recoveredPeak > 500,
      JSON.stringify({ gotFirst, evicted, gotRecovered, recoveredBytes, recoveredPeak }));
  } finally {
    try { ws.close(); } catch {}
    pipe.close();
  }
}

// 8. Startup-crash rate limit: a stand-in ffmpeg that exits immediately must NOT spawn a process per 20 ms RTP packet
// (2 s per-speaker cooldown bounds ~2.5 s of speech to a couple of spawns instead of ~125).
{
  const dir = mkdtempSync(join(tmpdir(), "eido-dec-cool-"));
  const countFile = join(dir, "spawns.txt");
  const fakeFfmpeg = join(dir, "fake-ffmpeg.sh");
  writeFileSync(fakeFfmpeg, `#!/bin/sh\necho x >> ${JSON.stringify(countFile)}\necho "unsupported option" >&2\nexit 1\n`);
  chmodSync(fakeFfmpeg, 0o755);

  const logs: string[] = [];
  const pipe = new AgentAudioPipe({
    worldUrl: "ws://127.0.0.1:0/ws", world: "commons", id: "cool-bot",
    listenPort: 0, ffmpegBin: fakeFfmpeg, outFormat: "pcm", outRate: 16000, hear: true,
    log: (m) => logs.push(m),
  });
  (pipe as unknown as { startLoopbackServer(p: number): void }).startLoopbackServer(0);
  const port = pipe.listenPort();
  const ws = new WebSocket(`ws://127.0.0.1:${port}/`);
  try {
    await new Promise<void>((res, rej) => { ws.onopen = () => res(); ws.onerror = (e) => rej(e); });
    const feed = (pipe as unknown as { handleInboundRtp(s: string, r: RtpPacket): void }).handleInboundRtp.bind(pipe);
    // Use one real Opus packet template from a single quick encode (or synthetic payload) and feed 125 frames (~2.5 s)
    const { OpusPacketizer } = await import("../../services/agent-audio/codec.ts");
    const pktz = new OpusPacketizer();
    for (let i = 0; i < 125; i++) {
      feed("human", pktz.wrap(new Uint8Array([0xf8, 0xff, 0xfe])));
      await pause("pace 20 ms RTP packets against crashing decoder", 20);
    }
    await pause("let last fake ffmpeg exit cleanly", 80);
    const spawns = existsSync(countFile) ? readFileSync(countFile, "utf8").trim().split("\n").filter(Boolean).length : 0;
    check("inbound --hear rate-limits restarts when ffmpeg exits at startup (<= 3 spawns over 2.5 s of 20 ms packets)",
      spawns >= 1 && spawns <= 3,
      JSON.stringify({ spawns, logLines: logs.length }));
  } finally {
    try { ws.close(); } catch {}
    pipe.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

// 9. Portless Ogg-over-stdin decoder: synchronous opening burst at t=0 decodes without dropping first words,
// duplicates/late strays are dropped, swapped pairs reorder cleanly, and same-SSRC backward seq jumps + SSRC changes resync.
{
  const pkts: RtpPacket[] = [];
  const enc = new FfmpegOpusEncoder((rtp) => pkts.push(rtp), { ffmpegBin: resolvedFfmpeg, inRate: 48000, inChannels: 1 });
  const tone = new Uint8Array(48000 * 2 * 0.6);
  const dv = new DataView(tone.buffer);
  for (let i = 0; i < 48000 * 0.6; i++) dv.setInt16(i * 2, Math.round(Math.sin((2 * Math.PI * 440 * i) / 48000) * 14000), true);
  try {
    await enc.encodeAndDrain(tone, 28, 4000);
  } finally {
    enc.close();
  }

  let pcmBytes = 0, exited = false;
  const errors: string[] = [];
  const dec = new FfmpegOpusDecoder(16000, (pcm) => { pcmBytes += pcm.byteLength; }, {
    ffmpegBin: resolvedFfmpeg,
    onError: (m) => errors.push(m),
    onExit: () => { exited = true; },
  });
  try {
    // Feed opening burst synchronously at t=0 (pipe buffers while ffmpeg starts):
    // 0..5, swapped (7, 6), dup (7), late stray (4), 2-pkt gap (skip 8,9), 10..15,
    // same-SSRC backward seq jump (6 frames), then new SSRC (4 frames) = 24 unique frames.
    const uniqueSent = 24;
    for (let i = 0; i < 6; i++) dec.feedRtp(pkts[i]!);
    dec.feedRtp(pkts[7]!); // swapped pair (7 before 6 -> reordered, neither dropped)
    dec.feedRtp(pkts[6]!);
    dec.feedRtp(pkts[7]!); // duplicate (dropped)
    dec.feedRtp(pkts[4]!); // late stray (dropped)
    for (let i = 10; i < 16; i++) dec.feedRtp(pkts[i]!); // 2-packet gap (8, 9 skipped)
    const sameSsrc = pkts[0]!.header.ssrc;
    const backSeq = (pkts[15]!.header.sequenceNumber - 20000) & 0xffff;
    for (let i = 0; i < 6; i++) {
      dec.feedRtp(new RtpPacket(new RtpHeader({
        payloadType: 111, sequenceNumber: (backSeq + i) & 0xffff, timestamp: (900000 + i * 960) >>> 0, ssrc: sameSsrc, marker: false,
      }), Buffer.from(pkts[16 + i]!.payload)));
    }
    const rePktz = new OpusPacketizer((sameSsrc ^ 0x5555) >>> 0);
    for (let i = 22; i < 26; i++) dec.feedRtp(rePktz.wrap(pkts[i]!.payload)); // new SSRC mid-stream
    // Wait for all 24 unique frames (24 * 640 = 15360 B; allow small Opus decoder tail buffering).
    const decoded = await tryUntil("portless Ogg-over-stdin decoder decodes opening burst, swapped pair, and same-SSRC seq jump",
      () => pcmBytes >= (uniqueSent - 2) * 640, { ms: 4000 });
    const notInflated = pcmBytes <= (uniqueSent + 1) * 640;
    check("FfmpegOpusDecoder decodes opening burst over stdin Ogg, reorders swapped pairs, drops duplicates/strays, and resyncs same-SSRC backward seq jumps",
      decoded && notInflated && !exited && errors.length === 0,
      JSON.stringify({ pcmBytes, uniqueSent, notInflated, exited, errors }));
  } finally {
    dec.close();
  }
}

S.done();
