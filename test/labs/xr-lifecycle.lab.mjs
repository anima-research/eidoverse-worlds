// bun test/labs/xr-lifecycle.lab.mjs [origin] — the full matrix of test/client/xr-lifecycle-probe.mjs, every row. The gate runs that
// probe's smoke pass (under ~60 s on ubuntu-latest, nissa's per-probe budget); this runs the same file with LAB_FULL=1,
// so the two can't drift apart. Run by hand: BUN_RUNTIME_TRANSPILER_CACHE_PATH=0 bun test/labs/xr-lifecycle.lab.mjs
process.env.LAB_FULL = '1';
await import('../client/xr-lifecycle-probe.mjs');
