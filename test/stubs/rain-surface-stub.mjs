// rain-surface-test substitutes this for what client/lib/terrain.js imports: a scene that holds things, the stage floor
// (ground, grid, axis lines), a bus that records what it was told, and the grass seams terrain.js reads at import.
const handlers = new Map();
export const said = [];
export const bus = {
  on(t, f) { (handlers.get(t) ?? handlers.set(t, []).get(t)).push(f); },
  emit(t, p) { said.push(t); for (const f of handlers.get(t) ?? []) f(p); },
};
export const scene = { add() {}, remove() {} };
const floorPart = () => ({ visible: true, position: { y: 0 } });
export const ground = floorPart(), grid = floorPart(), axisLines = floorPart();
export const retireField = () => {};
export const GRASS_QUALITY = {};
export const makeGrassQuality = () => ({ effective: () => 1, quality: 'auto', shed: 1 });
