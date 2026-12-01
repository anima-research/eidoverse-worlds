// shader-budget-sky-probe — the sky arm of shader-budget-probe.mjs as a suite of its own, so each fits the gate's 300 s:
// with the default budget and clouds 'medium', the clouded sky's programs are refused (never compiled), the sky falls to
// cloudless and paints, the chip and the recorder say so without advising a raise, and the ordinary-material headroom pin.
// The rows and their reasons are in shader-budget-probe.mjs.
//   bun test/client/shader-budget-sky-probe.mjs [--mutate-no-fall]
process.env.SB_ARMS = 'sky';
await import('./shader-budget-probe.mjs');
