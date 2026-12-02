// test/client/render-real-verdict.ts — render-real's verdicts (render-real-check.ts), pure functions of their evidence.
// Headless Chrome on windows-latest takes the client's WebGPU device away about 0.4 s after boot (gpu-noise.ts), and a
// fallback adapter can draw a lit floor near-black.
export type Seen = { gpuGone: boolean; fallback: unknown; ref: number[] | null };
export type Verdict = "pass" | "fail" | "n/a";
const nearBlack = (c: number[]) => Math.max(...c) < 30;

/** why a frame can't be read here, or null when it can */
export function unseen(e: Seen): string | null {
  if (e.gpuGone) return "the page lost its graphics device";
  if (e.fallback === true && e.ref && nearBlack(e.ref)) return "a software graphics adapter drew the lit floor almost black";
  return null;
}
/** a row read from pixels */
export const pixelVerdict = (ok: boolean, e: Seen): Verdict => unseen(e) ? "n/a" : ok ? "pass" : "fail";
/** a row read from the device's own counters, which stop when the device goes */
export const liveVerdict = (ok: boolean, gpuGone: boolean): Verdict => gpuGone ? "n/a" : ok ? "pass" : "fail";
