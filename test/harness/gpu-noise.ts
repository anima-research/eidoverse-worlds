// test/harness/gpu-noise.ts — the page errors a browser suite may drop as headless GPU noise, and only when the page's GPU
// is gone.
//
// Headless Chrome takes the WebGPU device away (harness.ts's GPU guard: ~1 s into a page on Linux; ~0.4 s after boot on
// windows-latest, comps-parity on main bc9b163a4, run 45781801288). After that three's error scopes reject "Instance dropped
// in popErrorScope" and the sky's detached finish reports "sky finish". Three suites (colour-picker-probe, water-cross,
// level-dive) dropped any error whose text merely contained "popErrorScope" or "sky finish", on a live device too, so a
// real error that happened to say either was swallowed; comps-parity had no filter and failed on the noise alone. Here
// the two texts are dropped only once the page's GPU is gone, by gpu-lost.js's verdict (it fires for a lost WebGL context
// or WebGPU device, the browser's 'destroyed' included) or three's (renderer._isDeviceLost, set for any other
// reason: what froze clone-discard's counts on windows-latest, run 45874280243). On a live GPU every error counts.
// GPU_NOISE matches either phrase anywhere in an error's text, not the whole text: each suite's collector adds its own
// prefix and a stack ("rejection: …", "console: sky finish OperationError: …"). "popErrorScope" alone, or "sky
// finished", is not the noise. No list at all (window.__errs missing: the page's error seed never ran) is one real error,
// NO_LIST, so the row is red, as main's comps-parity row was. gpu-noise-test holds all of this.
//   const { real, gpuGone, dropped, note } = await beyondGpuNoise(await evalJson(`window.__errs`), evalJson);
//   check("no page errors …", real.length === 0, JSON.stringify({ gpuGone, dropped, real }));   …and `note` on the suite's last line

export const GPU_NOISE = /Instance dropped in popErrorScope|\bsky finish\b/;
/** the page's own verdict: true once gpu-lost.js or three has seen its context or device go. Read off core.js's globals
 *  (__gpuLost, _r: both set right after its one top-level await), never by importing core.js: on a page that has not
 *  loaded it (a lite page, a boot that died) an import would start a renderer in the page being judged */
export const GPU_GONE_EXPR = "!!(globalThis.__gpuLost?.fired || globalThis._r?._isDeviceLost)";

export const NO_LIST = "no error list: the page's error seed never ran, so this row saw nothing";
/** Pure: the errors that count, given whether the GPU is gone (not a list: NO_LIST, one error). */
export const realErrors = (errors: unknown, gpuGone: boolean): string[] =>
  !Array.isArray(errors) ? [NO_LIST] : gpuGone ? errors.filter((e) => !GPU_NOISE.test(String(e))) : [...errors];

/** Why a row read after a lost device is n/a, in render-real's words (render-real-verdict.ts unseen). */
export const GPU_LOST_WHY = "the page lost its graphics device";

/** Ask the page whether its GPU is gone: only a plain true is gone; a page that can't answer is not gone. */
export async function askGpuGone(evaluate: (expr: string) => Promise<unknown>): Promise<boolean> {
  return (await Promise.resolve().then(() => evaluate(GPU_GONE_EXPR)).catch(() => false)) === true;
}

/** A row a lost device can take away: "pass" when ok; else "n/a" only when `gone()` (the caller's missing precondition
 *  AND the page's own verdict) says so; else "fail". `gone` is not asked of a passing row. Only on Windows, as render-real's
 *  pixelVerdict: elsewhere the device stays, so a lost one is a crash, and the row that saw nothing is red. */
export async function lostVerdict(ok: unknown, gone: () => Promise<boolean>, windows = process.platform === "win32"): Promise<"pass" | "fail" | "n/a"> {
  if (ok) return "pass";
  if (!windows) return "fail";
  return (await Promise.resolve().then(gone).catch(() => false)) === true ? "n/a" : "fail";
}
/** The gate's line for an n/a row (run.ts lists `OPTIONAL <id>: <why>`), as render-real's row() prints: id = the probe's file
 *  name and the row's words, one token. */
export const lostOptional = (probeFile: string, row: string, why: string): string => {
  const probe = String(probeFile).split(/[\\/]/).pop()!.replace(/\.(m?js|ts)$/, "");
  const slug = String(row).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 48).replace(/-+$/, "");
  return `OPTIONAL ${probe}-${slug || "row"}: not checked, because ${why}`.slice(0, 400);
};

/** Pure: what Chrome's stderr says of a GPU process that died, in one line, or null. Not the WebGPU device headless Chrome takes
 *  away by itself: this is a crash, and a picture read after it shows nothing. ✗, so the gate prints the line whatever the verdict. */
export function gpuDeath(stderr: string): string | null {
  const codes = [...String(stderr).matchAll(/GPU process exited unexpectedly: exit_code=(-?\d+)/g)].map((m) => m[1]);
  return codes.length ? `  ✗ Chrome's GPU process died ${codes.length === 1 ? "once" : `${codes.length} times`} during this suite (exit code ${codes.join(", ")}): it may be what the other rows saw` : null;
}

/** Ask the page whether its GPU is gone (a page that can't answer: not gone, so every error counts), then filter.
 *  `note` is for the suite's last line, the only line run.ts prints of a passing suite: a green CI run then still says
 *  that noise came and was dropped (#380 review: did windows-latest ever show the noise with gpuGone true?). */
export async function beyondGpuNoise(errors: unknown, evaluate: (expr: string) => Promise<unknown>): Promise<{ real: string[]; gpuGone: boolean; dropped: number; note: string }> {
  const gpuGone = await askGpuGone(evaluate);
  const real = realErrors(errors, gpuGone);
  const dropped = Array.isArray(errors) ? errors.length - real.length : 0;
  return { real, gpuGone, dropped, note: dropped ? ` · GPU noise: ${dropped} dropped, gpuGone ${gpuGone}` : "" };
}
