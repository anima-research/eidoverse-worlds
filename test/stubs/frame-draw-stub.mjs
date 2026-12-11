// Test stand-in for client/lib/core.js and client/lib/render/render.js under capture.js (test/client/frame-draw-test.ts).
// Every draw and every readback appends to `log`, so the test can see how many draws a snapshot made, and in what order.
export const log = [];
export const state = { png: "data:image/png;base64," + "A".repeat(4000) };
// render.js
export const renderWorld = () => { log.push("draw"); };
// core.js
class V3 { constructor(x = 0, y = 0, z = 0) { this.x = x; this.y = y; this.z = z; } copy(v) { this.x = v.x; this.y = v.y; this.z = v.z; return this; } }
export const THREE = { Vector3: V3 };
export const renderer = { domElement: { toDataURL: () => { log.push("readback"); return state.png; } } };
export const scene = {};
export const camera = { position: new V3(), lookAt(v) { log.push(`look ${v.x},${v.y},${v.z}`); } };
