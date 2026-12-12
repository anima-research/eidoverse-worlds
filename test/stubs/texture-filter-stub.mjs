// test/stubs/texture-filter-stub.mjs — lod-loader-stub, with a renderer whose maximum anisotropy the suite sets and whose
// initTexture records each texture's anisotropy at the upload (test/client/texture-filter-test.ts).
import { renderer as base } from './lod-loader-stub.mjs';
export * from './lod-loader-stub.mjs';

export const uploads = [];   // [{ name, anisotropy, tex }] per initTexture call, in order (tex: the texture itself, to match by identity)
export const gpu = { maxAnisotropy: 16 };
export const renderer = {
  ...base,
  getMaxAnisotropy: () => gpu.maxAnisotropy,
  initTexture(t) { uploads.push({ name: t.name, anisotropy: t.anisotropy, tex: t }); },
};
