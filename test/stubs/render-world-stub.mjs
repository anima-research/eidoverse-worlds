// test/stubs/render-world-stub.mjs — render.js's renderWorld for a suite that drives capture.js headless: the suite
// sets globalThis.__renderWorld to play one view render (shadow-cache-test.mjs: the matrix update, onBeforeRender, the
// shadow node's draws).
export function renderWorld() { globalThis.__renderWorld?.(); }
