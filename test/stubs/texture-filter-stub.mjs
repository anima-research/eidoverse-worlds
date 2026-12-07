// test/stubs/texture-filter-stub.mjs — what test/client/texture-filter-test.ts injects BELOW the real client/lib/assets.js:
// lod-loader-stub's renderer that never draws and frame conductors that run at once, with two changes to the renderer:
// it reports a maximum anisotropy the suite sets (three's Renderer.getMaxAnisotropy: WebGPU says 16, the WebGL 2 fallback
// says what EXT_texture_filter_anisotropic says, 0 without it), and initTexture records each texture's anisotropy AT THE
// UPLOAD: WebGL 2 sets its sampler then, and WebGPU builds its own later, at first bind (render/anisotropy.js).
import { renderer as base } from './lod-loader-stub.mjs';
export * from './lod-loader-stub.mjs';

export const uploads = [];   // [{ name, anisotropy, tex }] per initTexture call, in order (tex: the texture itself, to match by identity)
export const gpu = { maxAnisotropy: 16 };
export const renderer = {
  ...base,
  getMaxAnisotropy: () => gpu.maxAnisotropy,
  initTexture(t) { uploads.push({ name: t.name, anisotropy: t.anisotropy, tex: t }); },
};
