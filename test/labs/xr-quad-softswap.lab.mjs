// bun test/labs/xr-quad-softswap.lab.mjs [origin]: every row of test/client/xr-quad-softswap-probe.mjs (the gate runs its smoke pass).
// Run by hand: BUN_RUNTIME_TRANSPILER_CACHE_PATH=0 bun test/labs/xr-quad-softswap.lab.mjs
process.argv.push('--full');
await import('../client/xr-quad-softswap-probe.mjs');
