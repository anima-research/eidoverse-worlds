// test/harness/gpu-noise.ts: the two headless GPU noise texts are dropped only when the page says its GPU is gone,
// every other text is kept, a page that can't answer counts as live, and no list at all is red (#380 review). Pure.
//
//   bun test/harness/gpu-noise-test.ts
import { realErrors, beyondGpuNoise, askGpuGone, lostVerdict, lostOptional, gpuDeath, GPU_GONE_EXPR, NO_LIST } from "./gpu-noise.ts";
import { wp5Verdict } from "../water/wp5-verdict.ts";
import { pixelVerdict, liveVerdict, unseen } from "../client/render-real-verdict.ts";
import { suite } from "../gate/suite.ts";

const { check, done } = suite("gpu-noise-test");

// the noise as the four suites' collectors see it: bare, behind a collector's prefix, with a stack after
const NOISE = [
  "Instance dropped in popErrorScope",
  "rejection: Instance dropped in popErrorScope",
  "OperationError: Instance dropped in popErrorScope\n    at three.webgpu.js:1:2",
  "console: sky finish OperationError: Instance dropped in popErrorScope",
  "sky finish Error: device lost",
];
// what is not the noise, though it names a part of it
const REAL = [
  "a real bug in the code that wraps popErrorScope",
  "popErrorScope",
  "TypeError: popErrorScope is not a function",
  "the sky finished loading late",
  "skyfinish",
  "error: Cannot read properties of undefined (reading 'x')",
];
const both = [...NOISE, ...REAL];

check("G1 GPU gone: each noise text is dropped", NOISE.every((e) => realErrors([e], true).length === 0), NOISE.filter((e) => realErrors([e], true).length));
check("G2 GPU gone: every other text is kept", JSON.stringify(realErrors(both, true)) === JSON.stringify(REAL), realErrors(both, true));
check("G3 GPU live: every text is kept, the noise too", JSON.stringify(realErrors(both, false)) === JSON.stringify(both), realErrors(both, false));

const ask = async (answer: () => Promise<unknown>) => { const asked: string[] = []; const r = await beyondGpuNoise(both, (expr) => { asked.push(expr); return answer(); }); return { ...r, asked }; };
const gone = await ask(async () => true);
check("G4 the page says gone: gpuGone, the noise dropped and counted, the note says so", gone.gpuGone === true && gone.dropped === NOISE.length && JSON.stringify(gone.real) === JSON.stringify(REAL) && gone.note === ` · GPU noise: ${NOISE.length} dropped, gpuGone true`, { ...gone, asked: undefined });
check("G5 the page is asked GPU_GONE_EXPR, once", gone.asked.length === 1 && gone.asked[0] === GPU_GONE_EXPR, gone.asked);
const live = await ask(async () => false);
check("G6 the page says live: nothing dropped, no note", live.gpuGone === false && live.dropped === 0 && live.real.length === both.length && live.note === "", { ...live, asked: undefined });

// a page that can't answer: every error counts
const cases: [string, () => Promise<unknown>][] = [
  ["the evaluate rejects", () => Promise.reject(new Error("Execution context was destroyed"))],
  ["the evaluate throws before it returns a promise", () => { throw new Error("no session"); }],
  ["it answers undefined", async () => undefined],
  ["it answers null", async () => null],
  ["it answers 1 (only true is gone)", async () => 1],
  ["it answers the string 'true'", async () => "true"],
];
for (const [what, answer] of cases) {
  const r = await ask(answer);
  check(`G7 a page that can't answer counts as live: ${what}`, r.gpuGone === false && r.dropped === 0 && r.real.length === both.length, { gpuGone: r.gpuGone, dropped: r.dropped });
}

// no list at all (window.__errs missing: the seed never ran) is one real error, gone or live: main's comps-parity row was red then
const notLists: [string, unknown][] = [["undefined", undefined], ["null", null], ["a string", ""], ["an array-like", { length: 0 }]];
for (const [what, errs] of notLists) for (const gone of [true, false]) {
  const r = realErrors(errs, gone);
  check(`G8 no error list (${what}, GPU ${gone ? "gone" : "live"}) is red: NO_LIST`, r.length === 1 && r[0] === NO_LIST, r);
}
const none = await beyondGpuNoise(undefined, async () => true);
check("G9 …and through beyondGpuNoise: one real error, nothing dropped, no note", none.real.length === 1 && none.dropped === 0 && none.note === "", none);

check("G11 askGpuGone: only a plain true is gone", (await askGpuGone(async () => true)) && !(await askGpuGone(async () => "true")) && !(await askGpuGone(() => Promise.reject(new Error("gone")))));

// lostVerdict: a row's three outcomes; a passing row never asks; a gone() that throws or answers non-true is red
let askedGone = 0; const goneSays = (v: unknown) => async () => { askedGone++; return v as boolean; };
const pass = await lostVerdict(true, goneSays(true)), passAsked = askedGone;
check("G12 lost(): ok is a pass, and gone() is not asked", pass === "pass" && passAsked === 0, { pass, passAsked });
check("G13 lost(): failed and the precondition+device say gone: n/a on Windows, red anywhere else", (await lostVerdict(false, goneSays(true), true)) === "n/a" && (await lostVerdict(false, goneSays(true), false)) === "fail");
check("G14 lost(): failed on a live device (or a precondition that holds), or gone() can't answer: red",
  (await lostVerdict(false, goneSays(false), true)) === "fail" && (await lostVerdict(null, goneSays("true"), true)) === "fail"
  && (await lostVerdict(false, () => Promise.reject(new Error("no page")), true)) === "fail");
const opt = lostOptional("/x/test/client/cap-notice-probe.mjs", "…past the mic/ear glyphs", "the page lost its graphics device: {}");
check("G15 lostOptional: one OPTIONAL line run.ts reads, id = probe + row, one token", /^OPTIONAL cap-notice-probe-past-the-mic-ear-glyphs: not checked, because the page lost/.test(opt), opt);

{ const said = "[1227/050904.847168:ERROR:content/browser/gpu/gpu_process_host.cc:1035] GPU process exited unexpectedly: exit_code=9\n[1227/050904.847246:WARNING:content/browser/gpu/gpu_process_host.cc:1479] The GPU process has crashed 1 time(s)";
  check("G16 a GPU process that died is named from Chrome's own words, with its exit code; other GPU messages are not a death",
    /GPU process died once .*exit code 9\b/.test(gpuDeath(said) ?? "") && /died 2 times/.test(gpuDeath(said + "\n" + said) ?? "") && gpuDeath("gl_utils.cc:430] GL Driver Message: GPU stall due to ReadPixels") === null, gpuDeath(said)); }

// ---- wp5-verdict (folded from wp5-verdict) ----
{
  const R = [251, 16, 20], K = [12, 12, 13], SKY = [56, 128, 158];
  check("WP5a control: a NON-fallback adapter with a black reference still fails", wp5Verdict({ fb: false, settled: true, centre: K, ref: { pts: [K, K, K], mean: K } }) === "fail");
  check("WP5b control: a fallback adapter with a readable reference still runs the red assertion (black fails, red passes)",
    wp5Verdict({ fb: true, settled: true, centre: K, ref: { pts: [SKY, SKY, SKY], mean: SKY } }) === "fail" && wp5Verdict({ fb: true, settled: true, centre: R, ref: { pts: [SKY, SKY, SKY], mean: SKY } }) === "pass");
  check("WP5c a fallback adapter with a black reference is not observable (n/a), never a pass", wp5Verdict({ fb: true, settled: true, centre: R, ref: { pts: [K, K, K], mean: K } }) === "n/a");
  check("WP5d an unsettled shot or reference is never n/a (a black frame may only be one not yet drawn) (#392)",
    wp5Verdict({ fb: true, settled: false, centre: R, ref: { pts: [K, K, K], mean: K, settled: true } }) === "fail" && wp5Verdict({ fb: true, settled: true, centre: R, ref: { pts: [K, K, K], mean: K, settled: false } }) === "fail");
}

// ---- render-real-verdict (folded from render-real-verdict) ----
{
  const FLOOR = [205, 210, 214], K = [8, 8, 9], W = true;
  check("RV1 With a working graphics device and a readable floor, a failing check fails and a holding check passes.",
    pixelVerdict(false, { windows: W, gpuGone: false, fallback: false, ref: FLOOR }) === "fail" && pixelVerdict(true, { windows: W, gpuGone: false, fallback: false, ref: FLOOR }) === "pass");
  check("RV2 A real graphics adapter that draws a black floor still fails the check.",
    pixelVerdict(false, { windows: W, gpuGone: false, fallback: false, ref: K }) === "fail" && pixelVerdict(false, { windows: W, gpuGone: false, fallback: null, ref: K }) === "fail");
  check("RV3 If a software adapter draws the floor normally, the check runs as usual.", pixelVerdict(false, { windows: W, gpuGone: false, fallback: true, ref: FLOOR }) === "fail");
  check("RV4 A software adapter that draws an almost black floor counts as not observable, and never as a pass.",
    pixelVerdict(true, { windows: W, gpuGone: false, fallback: true, ref: K }) === "n/a" && pixelVerdict(false, { windows: W, gpuGone: false, fallback: true, ref: K }) === "n/a");
  check("RV5 A lost graphics device gives \"not observable\" for picture checks, and says why.", pixelVerdict(true, { windows: W, gpuGone: true, fallback: false, ref: FLOOR }) === "n/a"
    && unseen({ windows: W, gpuGone: true, fallback: false, ref: null }) === "the page lost its graphics device");
  check("RV6 A working graphics device without a picture still fails the check.", pixelVerdict(false, { windows: W, gpuGone: false, fallback: false, ref: null }) === "fail");
  check("RV7 The shader counters give \"not observable\" after the device is lost, and are checked while it works.",
    liveVerdict(true, true, W) === "n/a" && liveVerdict(false, false, W) === "fail" && liveVerdict(true, false, W) === "pass");
  check("RV8 On Linux and macOS, losing the graphics device is a failure, never a skipped check.",
    pixelVerdict(true, { windows: false, gpuGone: true, fallback: false, ref: FLOOR }) === "fail" && pixelVerdict(true, { windows: false, gpuGone: false, fallback: true, ref: K }) === "pass"
    && liveVerdict(true, true, false) === "fail" && unseen({ windows: false, gpuGone: true, fallback: true, ref: K }) === null);
}

done();
