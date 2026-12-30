// sound-editor-test and soundclock-check substitute this for core, base and world: the build-gate stub plus the
// symbols the realizers want. The module under test (a realizer) is NOT stubbed.
export * from './build-gate-stub.mjs';

// build.js select() calls editHolds.add — world.js keeps a Set (the gate stub
// says Map, which build-gate-test never exercises); a local export shadows
// the star re-export
export const editHolds = new Set();
export const onEditHold = () => {};
export const isEditHeld = (id) => editHolds.has(id);
// edit/inspect.js: the Inspector's handlers, kept so a suite can drive one (picture-realize U), and what they commit
export const handlers = [];
export const registerHandler = (type, fn) => { handlers.push([type, fn]); };
export const commits = [];
export const commitEdit = (...a) => { commits.push(a); return { ok: true, errors: [] }; };
// pictures.js: core.js — a picture's texture is clamped to the renderer's maximum anisotropy
export const renderer = { getMaxAnisotropy: () => 16 };
// pictures.js: assets.js / ui.js — hang() primes the image; upload failures toast
export const primeFiles = async () => {};
export const toasts = [];
export const toast = (t) => { toasts.push(String(t)); };
// material.js: world.js findPart + render/materials.js prepareMaterial
export const findPart = (root, name) => {
  let hit = null;
  root?.traverse?.((o) => { if (!hit && o.name === name) hit = o; });
  return hit;
};
export const prepareMaterial = () => {};
