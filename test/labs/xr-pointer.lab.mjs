// bun test/labs/xr-pointer.lab.mjs — the full matrix of test/client/xr-pointer-probe.mjs, every row. The gate runs that probe's
// smoke pass (nissa's per-probe budget, 12-02); this runs the same file with LAB_FULL=1, so the two can't drift apart.
// Run it by hand when the VR pointer changes (xr.js's hand loop, xr-pointer.js, the dot, stickiness, grab, nameplates):
// BUN_RUNTIME_TRANSPILER_CACHE_PATH=0 bun test/labs/xr-pointer.lab.mjs
process.env.LAB_FULL = '1';
await import('../client/xr-pointer-probe.mjs');
