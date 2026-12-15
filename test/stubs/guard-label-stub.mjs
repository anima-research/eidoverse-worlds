// sound-editor-test and soundclock-check substitute this for core, base and world: the build-gate stub plus the
// symbols the realizers want. The module under test (a realizer) is NOT stubbed.
export * from './build-gate-stub.mjs';

// build.js select() calls editHolds.add — world.js keeps a Set (the gate stub
// says Map, which build-gate-test never exercises); a local export shadows
// the star re-export
export const editHolds = new Set();
export const onEditHold = () => {};
export const isEditHeld = (id) => editHolds.has(id);
export const registerHandler = () => {};   // the Inspector's gestures (upload): not under test here
export const commitEdit = () => ({ ok: true, errors: [] });
// pictures.js: core.js — a picture's texture is clamped to the renderer's maximum anisotropy
export const renderer = { getMaxAnisotropy: () => 16 };
// pictures.js: assets.js / ui.js — hang() primes the image; upload failures toast
export const primeFiles = async () => {};
export const toast = () => {};
