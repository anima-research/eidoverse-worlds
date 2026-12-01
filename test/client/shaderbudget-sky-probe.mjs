// shaderbudget-sky-probe — the sky arm of shaderbudget-probe.mjs as a suite of its own, so each fits the gate's 300 s:
// with the default budget and clouds 'medium', the clouded sky's programs are refused (never compiled), the sky falls to
// cloudless and paints, the chip and the recorder say so without advising a raise, and the ordinary-material headroom pin.
// The rows and their reasons are in shaderbudget-probe.mjs.
//   bun test/client/shaderbudget-sky-probe.mjs [--mutate-no-fall]
process.env.SB_ARMS = 'sky';
await import('./shaderbudget-probe.mjs');
