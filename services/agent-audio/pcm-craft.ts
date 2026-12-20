/**
 * PCM16LE audio craft, WAV parsing, silence checks, resampling, and TTS text chunking.
 *
 * Integrates the field-tested speech craft from eido-agent-sidecar (Hesperus):
 *   - Edge trim + 10 ms equal-power quarter-sine fades (eliminates glottal splice clicks)
 *   - Explicit inter-sentence breath silence (prevents encoder starvation between phrases)
 *   - Configurable gain (default -5 dB for hot TTS -> ~-23 LUFS; 0 dB for live streams)
 *   - Loud silence detection (peak < SILENCE_PEAK_THRESH fails preflight instead of airing silence)
 *   - Sentence/clause chunking with fast-first opening clause + markdown/emoji stripping
 */

export { spokenForm, ttsChunks } from "../../client/lib/audio/tts-chunk.js";

const EDGE_KEEP_MS = 12;
const FADE_MS = 10;
const BREATH_MS = 180;
export const DEFAULT_TTS_GAIN_DB = -5;
const TRIM_THRESH = 300;                 // |s16| below this ~= silence (~-40 dBFS)
export const SILENCE_PEAK_THRESH = 300;  // preflight floor: reject digital silence
export const MAX_CLIP_SECONDS = 30;      // per-utterance clip safety cap

function asInt16(data: Uint8Array): Int16Array {
  if ((data.byteOffset & 1) === 0 && (data.byteLength & 1) === 0) {
    return new Int16Array(data.buffer, data.byteOffset, data.byteLength >> 1);
  }
  const copy = new Uint8Array(data.byteLength & ~1);
  copy.set(data.subarray(0, copy.byteLength));
  return new Int16Array(copy.buffer, 0, copy.byteLength >> 1);
}

/** Peak absolute PCM16 sample amplitude (0..32768). Used by preflight to reject silent audio loudly. */
export function pcmPeak(data: Uint8Array): number {
  const s = asInt16(data);
  let peak = 0;
  for (let i = 0; i < s.length; i++) {
    const v = Math.abs(s[i]);
    if (v > peak) peak = v;
  }
  return peak;
}

/** Downmix interleaved multi-channel PCM16LE to mono. */
function downmixToMono(data: Uint8Array, channels: number): Uint8Array {
  if (channels <= 1) return data;
  const s = asInt16(data);
  const frames = Math.floor(s.length / channels);
  const out = new Int16Array(frames);
  for (let i = 0; i < frames; i++) {
    let sum = 0;
    for (let ch = 0; ch < channels; ch++) sum += s[i * channels + ch];
    out[i] = Math.round(sum / channels);
  }
  return new Uint8Array(out.buffer, 0, out.byteLength);
}

/** Linear resample mono PCM16LE from `fromRate` Hz to `toRate` Hz (exact passthrough when equal). */
function resampleMono(data: Uint8Array, fromRate: number, toRate: number): Uint8Array {
  if (fromRate === toRate || data.byteLength < 2) return data;
  if (!(fromRate > 0 && toRate > 0)) throw new RangeError(`invalid sample rates: ${fromRate} -> ${toRate}`);
  const src = asInt16(data);
  if (src.length === 0) return new Uint8Array(0);
  const ratio = fromRate / toRate;
  const outLen = Math.max(1, Math.round(src.length / ratio));
  const out = new Int16Array(outLen);
  const last = src.length - 1;
  for (let i = 0; i < outLen; i++) {
    const pos = i * ratio;
    const i0 = Math.min(last, Math.floor(pos));
    const i1 = Math.min(last, i0 + 1);
    const frac = pos - i0;
    out[i] = Math.round(src[i0] * (1 - frac) + src[i1] * frac);
  }
  return new Uint8Array(out.buffer, 0, out.byteLength);
}

/** Trim leading/trailing near-silence while keeping `EDGE_KEEP_MS` on each side. */
export function trimEdges(data: Uint8Array, rate: number): Uint8Array {
  const s = asInt16(data);
  let a = 0, b = s.length;
  while (a < b && Math.abs(s[a]) < TRIM_THRESH) a++;
  while (b > a && Math.abs(s[b - 1]) < TRIM_THRESH) b--;
  if (a >= b) return new Uint8Array(0);
  const keep = Math.round((EDGE_KEEP_MS / 1000) * rate);
  a = Math.max(0, a - keep);
  b = Math.min(s.length, b + keep);
  const out = s.slice(a, b);
  return new Uint8Array(out.buffer, 0, out.byteLength);
}

/** Equal-power quarter-sine fade-in and fade-out (`FADE_MS` each) in place. */
export function fade(data: Uint8Array, rate: number): void {
  const s = asInt16(data);
  const n = Math.min(s.length >> 1, Math.round((FADE_MS / 1000) * rate));
  for (let k = 0; k < n; k++) {
    const g = Math.sin((Math.PI / 2) * (k / n));
    s[k] = Math.round(s[k] * g);
    s[s.length - 1 - k] = Math.round(s[s.length - 1 - k] * g);
  }
}

/** Apply static gain in dB in place (clamped to int16 range). */
function applyGain(data: Uint8Array, gainDb = DEFAULT_TTS_GAIN_DB): void {
  if (!Number.isFinite(gainDb) || gainDb === 0) return;
  const gain = Math.pow(10, gainDb / 20);
  const s = asInt16(data);
  for (let k = 0; k < s.length; k++) {
    const v = Math.round(s[k] * gain);
    s[k] = v > 32767 ? 32767 : v < -32768 ? -32768 : v;
  }
}

export function silencePcm(ms: number, rate: number): Uint8Array {
  return new Uint8Array(Math.max(0, Math.round((ms / 1000) * rate)) * 2);
}

/** Generate a non-silent sine test tone (used by --preflight / --selftest). */
export function sineTonePcm(ms: number, rate: number, freqHz = 440, amplitude = 8000): Uint8Array {
  const n = Math.max(1, Math.round((ms / 1000) * rate));
  const out = new Int16Array(n);
  for (let i = 0; i < n; i++) {
    out[i] = Math.round(amplitude * Math.sin((2 * Math.PI * freqHz * i) / rate));
  }
  return new Uint8Array(out.buffer, 0, out.byteLength);
}

/** Parse a RIFF/WAVE PCM16 buffer into `{ rate, channels, pcm }`. Throws on invalid/non-PCM16 WAV. */
export function parseWavPcm16(wav: Uint8Array): { rate: number; channels: number; pcm: Uint8Array } {
  if (wav.byteLength < 44) throw new Error("WAV too short");
  const dv = new DataView(wav.buffer, wav.byteOffset, wav.byteLength);
  const tag = (off: number) => String.fromCharCode(wav[off], wav[off + 1], wav[off + 2], wav[off + 3]);
  if (tag(0) !== "RIFF" || tag(8) !== "WAVE") throw new Error("not a RIFF/WAVE file");
  let off = 12;
  let audioFormat = 0, channels = 0, rate = 0, bitsPerSample = 0;
  let pcm: Uint8Array | null = null;
  while (off + 8 <= wav.byteLength) {
    const id = tag(off);
    const size = dv.getUint32(off + 4, true);
    const body = off + 8;
    if (id === "fmt " && body + 16 <= wav.byteLength) {
      audioFormat = dv.getUint16(body, true);
      channels = dv.getUint16(body + 2, true);
      rate = dv.getUint32(body + 4, true);
      bitsPerSample = dv.getUint16(body + 14, true);
    } else if (id === "data") {
      // Some streaming WAV producers write 0xFFFFFFFF or 0 as placeholder data size on stdout pipes.
      const avail = wav.byteLength - body;
      const len = (size === 0 || size === 0xffffffff || size > avail) ? avail : size;
      pcm = wav.subarray(body, body + (len & ~1));
      break;
    }
    off = body + size + (size & 1);
  }
  if (audioFormat !== 1) throw new Error(`WAV format ${audioFormat} is not PCM (expected 1)`);
  if (bitsPerSample !== 16) throw new Error(`WAV is ${bitsPerSample}-bit (expected 16-bit PCM)`);
  if (!rate || !channels || !pcm) throw new Error("WAV missing fmt or data chunk");
  return { rate, channels, pcm };
}

/** Prepare a PCM16LE clip for the 48 kHz mono Opus lane (optional utterance craft + breath). */
export function preparePcm48k(
  pcm: Uint8Array,
  rate: number,
  channels = 1,
  opts: { craft?: boolean; gainDb?: number; breathAfter?: boolean; maxSeconds?: number } = {},
): Uint8Array {
  let mono = channels > 1 ? downmixToMono(pcm, channels) : new Uint8Array(pcm);
  const maxBytes = (opts.maxSeconds ?? MAX_CLIP_SECONDS) * rate * 2;
  if (maxBytes > 0 && mono.byteLength > maxBytes) mono = mono.subarray(0, maxBytes & ~1);
  if (opts.craft) {
    mono = trimEdges(mono, rate);
    if (mono.byteLength === 0) return mono;
    applyGain(mono, opts.gainDb ?? DEFAULT_TTS_GAIN_DB);
    fade(mono, rate);
  } else if (opts.gainDb && opts.gainDb !== 0) {
    applyGain(mono, opts.gainDb);
  }
  const pcm48 = resampleMono(mono, rate, 48000);
  if (opts.craft && opts.breathAfter) {
    const breath = silencePcm(BREATH_MS, 48000);
    const joined = new Uint8Array(pcm48.byteLength + breath.byteLength);
    joined.set(pcm48, 0);
    joined.set(breath, pcm48.byteLength);
    return joined;
  }
  return pcm48;
}

export const sentenceFinal = (text: string): boolean => /[.!?…]["')\]]?$/.test(text.trim());
