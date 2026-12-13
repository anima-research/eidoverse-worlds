// Test stand-in for client/lib/core.js and client/lib/render/render.js under capture.js (test/client/capture-draw-test.ts).
// Every draw, readback and compile appends to `log`, so the test can see what a capture did, and in what order.
export const log = [];
export const state = { png: "data:image/png;base64," + "A".repeat(4000), compile: null };
// render.js
export const renderWorld = () => { log.push(globalThis.__inOneShot ? "draw one-shot" : "draw"); };
// core.js
class V3 { constructor(x = 0, y = 0, z = 0) { this.x = x; this.y = y; this.z = z; } copy(v) { this.x = v.x; this.y = v.y; this.z = v.z; return this; } }
export const THREE = { Vector3: V3 };
export const scene = { name: "scene" };
export const camera = { position: new V3(), lookAt(v) { log.push(`look ${v.x},${v.y},${v.z}`); } };
export const renderer = {
  domElement: { toDataURL: () => { log.push("readback"); return state.png; } },
  compileAsync: (s, c) => { log.push(`compile ${s === scene && c === camera ? "scene,camera" : "?"}`); return state.compile ?? Promise.resolve(); },
};
