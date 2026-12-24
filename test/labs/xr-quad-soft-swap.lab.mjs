// bun test/labs/xr-quad-soft-swap.lab.mjs [origin]: every row of test/client/xr-quad-soft-swap-probe.mjs (the gate runs its smoke pass).
// Run by hand: BUN_RUNTIME_TRANSPILER_CACHE_PATH=0 bun test/labs/xr-quad-soft-swap.lab.mjs
process.argv.push('--full');
await import('../client/xr-quad-soft-swap-probe.mjs');
