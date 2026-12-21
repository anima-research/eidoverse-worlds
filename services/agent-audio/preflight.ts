/**
 * Startup codec preflight for `services/agent-audio`: verifies ffmpeg + libopus produce
 * non-empty 20 ms Opus RTP packets before joining a world (fail loudly, never air silence).
 */
import type { RtpPacket } from "werift";
import { FfmpegOpusEncoder, resolveFfmpegBin } from "./codec.ts";

export interface CodecPreflightResult {
  ok: boolean;
  detail: string;
  packets: number;
}

export async function runCodecPreflight(opts: { ffmpegBin?: string; timeoutMs?: number } = {}): Promise<CodecPreflightResult> {
  const bin = resolveFfmpegBin(opts.ffmpegBin);
  const packets: RtpPacket[] = [];
  const errs: string[] = [];
  const enc = new FfmpegOpusEncoder((rtp) => packets.push(rtp), {
    ffmpegBin: bin,
    onError: (m) => errs.push(m),
  });
  try {
    // 100 ms of 48 kHz mono 440 Hz tone (4800 int16 samples -> ~5 Opus packets).
    const samples = 4800;
    const pcm = new Uint8Array(samples * 2);
    const dv = new DataView(pcm.buffer);
    for (let i = 0; i < samples; i++) {
      dv.setInt16(i * 2, Math.round(Math.sin((2 * Math.PI * 440 * i) / 48000) * 12000), true);
    }
    await enc.encodeAndDrain(pcm, 4, opts.timeoutMs ?? 4000);
    const nonEmpty = packets.filter((p) => p.payload.length > 0).length;
    if (nonEmpty < 1) {
      const why = errs[0] || enc.stderrText() || "ffmpeg produced 0 Opus RTP packets";
      return { ok: false, detail: `codec (${bin}): ${why}`, packets: 0 };
    }
    return { ok: true, detail: `codec (${bin}): ${nonEmpty} Opus RTP packets OK`, packets: nonEmpty };
  } catch (e) {
    return { ok: false, detail: `codec (${bin}): ${(e as Error).message}`, packets: 0 };
  } finally {
    enc.close();
  }
}
