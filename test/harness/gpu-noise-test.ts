// test/harness/gpu-noise.ts: the two headless GPU noise texts are dropped only when the page says its GPU is gone,
// every other text is kept, a page that can't answer counts as live, and no list at all is red (#380 review). Pure.
//
//   bun test/harness/gpu-noise-test.ts
import { realErrors, beyondGpuNoise, askGpuGone, lostVerdict, lostOptional, GPU_GONE_EXPR, TAB_GPU_LOST_EXPR, NO_LIST } from "./gpu-noise.ts";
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

// a page whose errors span a recovery reload is asked the tab's record instead, which still holds GPU_GONE_EXPR's verdict
const asked: string[] = [];
const tab = await beyondGpuNoise(both, async (expr) => { asked.push(expr); return true; }, TAB_GPU_LOST_EXPR);
check("G10 beyondGpuNoise asks the expression it is given (TAB_GPU_LOST_EXPR), once, and that one holds GPU_GONE_EXPR", tab.gpuGone === true && asked.length === 1 && asked[0] === TAB_GPU_LOST_EXPR && TAB_GPU_LOST_EXPR.includes(GPU_GONE_EXPR) && TAB_GPU_LOST_EXPR.includes("'ew-gpu-lost'"), asked);
check("G11 askGpuGone: only a plain true is gone", (await askGpuGone(async () => true)) && !(await askGpuGone(async () => "true")) && !(await askGpuGone(() => Promise.reject(new Error("gone")))));

// lostVerdict: a row's three outcomes; a passing row never asks; a gone() that throws or answers non-true is red
let askedGone = 0; const goneSays = (v: unknown) => async () => { askedGone++; return v as boolean; };
const pass = await lostVerdict(true, goneSays(true)), passAsked = askedGone;
check("G12 lost(): ok is a pass, and gone() is not asked", pass === "pass" && passAsked === 0, { pass, passAsked });
check("G13 lost(): failed and the precondition+device say gone: n/a", (await lostVerdict(false, goneSays(true))) === "n/a");
check("G14 lost(): failed on a live device (or a precondition that holds), or gone() can't answer: red",
  (await lostVerdict(false, goneSays(false))) === "fail" && (await lostVerdict(null, goneSays("true"))) === "fail"
  && (await lostVerdict(false, () => Promise.reject(new Error("no page")))) === "fail");
const opt = lostOptional("/x/test/client/capnotice-probe.mjs", "…past the mic/ear glyphs", "the page lost its graphics device: {}");
check("G15 lostOptional: one OPTIONAL line run.ts reads, id = probe + row, one token", /^OPTIONAL capnotice-probe-past-the-mic-ear-glyphs: not checked, because the page lost/.test(opt), opt);

done();
