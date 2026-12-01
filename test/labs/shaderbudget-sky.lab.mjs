// shaderbudget-sky.lab — the sky arm of shaderbudget.lab.mjs on its own (a LAB, not gated: its cloudless bake on
// SwiftShader takes two minutes on CI):
// with the default budget and clouds 'medium', the clouded sky's programs are refused (never compiled), the sky falls to
// cloudless and paints, the chip and the recorder say so without advising a raise, and the ordinary-material headroom pin.
// The rows and their reasons are in shaderbudget.lab.mjs.
//   bun test/labs/shaderbudget-sky.lab.mjs [--mutate-no-fall]
process.env.SB_ARMS = 'sky';
await import('./shaderbudget.lab.mjs');
