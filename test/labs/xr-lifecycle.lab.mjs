// bun test/labs/xr-lifecycle.lab.mjs [origin]: every row of test/client/xr-lifecycle-probe.mjs (the gate runs its smoke pass).
// Run by hand: BUN_RUNTIME_TRANSPILER_CACHE_PATH=0 bun test/labs/xr-lifecycle.lab.mjs
process.argv.push('--full');
await import('../client/xr-lifecycle-probe.mjs');
