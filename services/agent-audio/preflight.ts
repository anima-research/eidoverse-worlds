/**
 * Integrated agent voice preflight checklist (adapted from Hesperus's eido-agent-sidecar
 * preflight & selftest rules: fail loudly before going live, never air fabricated silence).
 *
 * Checks:
 *   1. Codec check: verifies Opus encoding works (ffmpeg + libopus produces non-empty RTP
 *      packets from a 120 ms 440 Hz tone) OR opus-passthrough mode is explicitly selected.
 *   2. Source / TTS check (optional, when --tts-cmd or --speechbridge is configured):
 *      runs "Preflight check." through the source and verifies non-empty, NON-SILENT PCM
 *      (peak >= 300, plausible duration 0.1 s .. 30 s). Rejects digital silence loudly.
 *   3. World & SFU check (optional, when running full --preflight against a world):
 *      verifies world auth + live embodied primary + relay-cred + SFU ICE/DTLS connect.
 */
import {
  SILENCE_PEAK_THRESH,
  MAX_CLIP_SECONDS,
  pcmPeak,
  parseWavPcm16,
  sineTonePcm,
} from "./pcm-craft.ts";
import { FfmpegOpusEncoder, decodeAudioToPcm48k, resolveFfmpegBin } from "./codec.ts";

export interface PreflightCheckResult {
  name: string;
  ok: boolean;
  detail: string;
}

export interface PreflightReport {
  ok: boolean;
  checks: PreflightCheckResult[];
}

/** Validate a synthesized clip (PCM16LE mono/stereo bytes + sampleRate): fails loudly on silence or bad duration. */
export function validateSynthesizedPcm(
  pcm: Uint8Array,
  sampleRate: number,
  channels = 1,
): { ok: true; durationSec: number; peak: number } | { ok: false; reason: string } {
  if (!pcm || pcm.byteLength < 4) return { ok: false, reason: "source produced empty audio" };
  if (!(sampleRate >= 8000 && sampleRate <= 96000)) {
    return { ok: false, reason: `invalid sample rate ${sampleRate} Hz (expected 8000..96000)` };
  }
  const samplesPerCh = (pcm.byteLength >> 1) / Math.max(1, channels);
  const durationSec = samplesPerCh / sampleRate;
  if (durationSec < 0.08 || durationSec > MAX_CLIP_SECONDS + 0.5) {
    return { ok: false, reason: `implausible audio duration ${durationSec.toFixed(2)}s (expected 0.08..${MAX_CLIP_SECONDS}s)` };
  }
  const peak = pcmPeak(pcm);
  if (peak < SILENCE_PEAK_THRESH) {
    return { ok: false, reason: `audio is digital silence (peak ${peak} < ${SILENCE_PEAK_THRESH})` };
  }
  return { ok: true, durationSec, peak };
}

/** Check 1: verify ffmpeg + libopus actually emits RTP packets for a real non-silent test tone. */
export async function preflightOpusEncoder(opts: { ffmpegBin?: string; inFormat?: string } = {}): Promise<PreflightCheckResult> {
  if (opts.inFormat === "opus") {
    return { name: "codec", ok: true, detail: "raw Opus passthrough mode (no external encoder required)" };
  }
  const bin = resolveFfmpegBin(opts.ffmpegBin);
  let packets = 0;
  let bytes = 0;
  const enc = new FfmpegOpusEncoder((rtp) => {
    packets++;
    bytes += rtp.payload.byteLength;
  }, { ffmpegBin: bin, onError: () => {} });
  try {
    const tone = sineTonePcm(140, 48000, 440, 8000);
    await enc.encodeAndDrain(tone, 5, 2500);
    if (packets < 3 || bytes === 0) {
      const err = enc.stderrText();
      return {
        name: "codec",
        ok: false,
        detail: `ffmpeg (${bin}) emitted ${packets} Opus RTP packets (${bytes}B)${err ? `: ${err}` : " — check ffmpeg/libopus installation"}`,
      };
    }
    return { name: "codec", ok: true, detail: `ffmpeg (${bin}) encoded 140 ms test tone -> ${packets} Opus RTP packets (${bytes}B)` };
  } catch (e) {
    return { name: "codec", ok: false, detail: `ffmpeg (${bin}) failed: ${(e as Error).message}` };
  } finally {
    enc.close();
  }
}

/** Run one utterance through a `--tts-cmd` (text on stdin -> WAV/PCM/MP3 on stdout) and return `{ pcm, rate, channels }`. */
export async function synthViaCommand(
  cmd: string,
  text: string,
  opts: { rawRate?: number; rawChannels?: number; ffmpegBin?: string; timeoutMs?: number } = {},
): Promise<{ pcm: Uint8Array; rate: number; channels: number }> {
  if (!text.trim()) throw new Error("empty text");
  const shell = process.platform === "win32" ? ["cmd.exe", "/c", cmd] : ["sh", "-c", cmd];
  const proc = Bun.spawn({
    cmd: shell,
    stdin: "pipe",
    stdout: "pipe",
    stderr: "pipe",
  });
  try {
    proc.stdin.write(text);
    proc.stdin.end();
  } catch {}
  const timeoutMs = opts.timeoutMs ?? 60_000;
  let timedOut = false;
  const timer = setTimeout(() => { timedOut = true; try { proc.kill(); } catch {} }, timeoutMs);
  const [code, outBuf, errTxt] = await Promise.all([
    proc.exited,
    new Response(proc.stdout).arrayBuffer(),
    new Response(proc.stderr).text(),
  ]).finally(() => clearTimeout(timer));
  if (timedOut) throw new Error(`tts-cmd timed out after ${timeoutMs} ms`);
  if (code !== 0) throw new Error(`tts-cmd exited ${code}: ${errTxt.trim().slice(0, 240)}`);
  const raw = new Uint8Array(outBuf);
  if (raw.byteLength === 0) throw new Error("tts-cmd produced 0 bytes");
  // Auto-detect WAV header, raw PCM (if rawRate given), or arbitrary ffmpeg container (MP3/OGG/Opus).
  if (raw.byteLength >= 12 && raw[0] === 0x52 && raw[1] === 0x49 && raw[2] === 0x46 && raw[3] === 0x46) {
    return parseWavPcm16(raw);
  }
  if (opts.rawRate) {
    return { pcm: raw, rate: opts.rawRate, channels: opts.rawChannels ?? 1 };
  }
  const pcm48 = await decodeAudioToPcm48k(raw, opts.ffmpegBin);
  return { pcm: pcm48, rate: 48000, channels: 1 };
}

/** Run one utterance through a `speechbridge v1` WebSocket worker (Hesperus's eido-agent-voice protocol). */
export async function synthViaSpeechbridge(
  url: string,
  text: string,
  opts: { name?: string; world?: string; timeoutMs?: number } = {},
): Promise<{ pcm: Uint8Array; rate: number; channels: number }> {
  if (!text.trim()) throw new Error("empty text");
  const timeoutMs = opts.timeoutMs ?? 20_000;
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url);
    const id = `sb-${Math.random().toString(36).slice(2, 10)}`;
    let done = false;
    const finish = (err: Error | null, val?: { pcm: Uint8Array; rate: number; channels: number }) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      try { ws.close(); } catch {}
      if (err) reject(err); else resolve(val!);
    };
    const timer = setTimeout(() => finish(new Error(`speechbridge ${url} timed out after ${timeoutMs} ms`)), timeoutMs);
    ws.onopen = () => {
      ws.send(JSON.stringify({ type: "hello", name: opts.name ?? "agent-audio", world: opts.world ?? "preflight" }));
      ws.send(JSON.stringify({ type: "synth", id, text }));
    };
    ws.onmessage = (ev) => {
      try {
        const m = JSON.parse(String(ev.data)) as { type?: string; id?: string; error?: string; pcm?: string; sampleRate?: number };
        if (m.type !== "synth-result" || m.id !== id) return;
        if (m.error || !m.pcm) { finish(new Error(`speechbridge error: ${m.error ?? "no pcm"}`)); return; }
        finish(null, { pcm: Buffer.from(m.pcm, "base64"), rate: Number(m.sampleRate ?? 22050), channels: 1 });
      } catch (e) {
        finish(e as Error);
      }
    };
    ws.onerror = () => finish(new Error(`speechbridge connection failed (${url})`));
    ws.onclose = () => { if (!done) finish(new Error(`speechbridge closed before synth-result (${url})`)); };
  });
}

/** Check 2: verify an optional TTS command or speechbridge produces real non-silent audio. */
export async function preflightVoiceSource(opts: {
  ttsCmd?: string;
  ttsRawRate?: number;
  speechbridgeUrl?: string;
  ffmpegBin?: string;
}): Promise<PreflightCheckResult> {
  if (!opts.ttsCmd && !opts.speechbridgeUrl) {
    return { name: "source", ok: true, detail: "external source mode (WS / stdio PCM or Opus — ready)" };
  }
  const label = opts.ttsCmd ? "tts-cmd" : "speechbridge";
  try {
    const out = opts.ttsCmd
      ? await synthViaCommand(opts.ttsCmd, "Preflight check.", { rawRate: opts.ttsRawRate, ffmpegBin: opts.ffmpegBin })
      : await synthViaSpeechbridge(opts.speechbridgeUrl!, "Preflight check.");
    const v = validateSynthesizedPcm(out.pcm, out.rate, out.channels);
    if (!v.ok) return { name: label, ok: false, detail: `preflight FAILED: ${v.reason}` };
    return {
      name: label,
      ok: true,
      detail: `synthesized ${v.durationSec.toFixed(2)}s @ ${out.rate} Hz (peak ${v.peak})`,
    };
  } catch (e) {
    return { name: label, ok: false, detail: `preflight FAILED: ${(e as Error).message}` };
  }
}

/** Run local preflight checks (codec + optional TTS/speechbridge). */
export async function runLocalPreflight(opts: {
  ffmpegBin?: string;
  inFormat?: string;
  ttsCmd?: string;
  ttsRawRate?: number;
  speechbridgeUrl?: string;
} = {}): Promise<PreflightReport> {
  const checks: PreflightCheckResult[] = [];
  checks.push(await preflightOpusEncoder({ ffmpegBin: opts.ffmpegBin, inFormat: opts.inFormat }));
  checks.push(await preflightVoiceSource(opts));
  return { ok: checks.every((c) => c.ok), checks };
}
