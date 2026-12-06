// bun test/labs/xr-plate-card.lab.mjs — the full matrix of test/client/xr-plate-card-probe.mjs, every row. The gate runs that
// probe's smoke pass (nissa's per-probe budget, 12-02); this runs the same file with LAB_FULL=1, so the two can't drift
// apart. Run it by hand when the VR laser's hover changes (platecard.js, xr.js's plate pick, the occlusion query):
// BUN_RUNTIME_TRANSPILER_CACHE_PATH=0 bun test/labs/xr-plate-card.lab.mjs
process.env.LAB_FULL = '1';
await import('../client/xr-plate-card-probe.mjs');
