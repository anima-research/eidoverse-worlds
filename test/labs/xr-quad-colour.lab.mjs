// bun test/labs/xr-quad-colour.lab.mjs [--shots <dir>] — the full matrix of test/client/xr-quad-colour-probe.mjs, every row. The gate
// runs that probe's smoke pass (nissa's per-probe budget, 12-02); this runs the same file with LAB_FULL=1, so the two can't
// drift apart. Run it by hand when the VR panels' colour path changes (quad-colour.js, the grade, the output pass, the
// ?canvasquads fallback, a head-locked plate): BUN_RUNTIME_TRANSPILER_CACHE_PATH=0 bun test/labs/xr-quad-colour.lab.mjs
process.env.LAB_FULL = '1';
await import('../client/xr-quad-colour-probe.mjs');
