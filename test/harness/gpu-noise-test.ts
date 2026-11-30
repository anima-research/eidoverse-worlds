// test/harness/gpu-noise.ts: the two headless GPU noise texts are dropped only when the page says its GPU is gone,
// every other text is kept, and a page that can't answer counts as live (#380 review, finding 1). Pure: no browser.
//
//   bun test/harness/gpu-noise-test.ts
import { realErrors, beyondGpuNoise, GPU_GONE_EXPR } from "./gpu-noise.ts";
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

done();
