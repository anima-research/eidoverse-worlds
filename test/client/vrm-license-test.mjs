// The client's VRM loader (makeLoader in client/lib/assets.js) loads a VRM 1.0 avatar whatever license it declares, and the
// declared license stays readable on vrm.meta. three-vrm's meta plugin accepts only the VRM Public License by default
// ("The license url ... is not accepted"), which turned away a CC-BY avatar at an avatar switch (11-30). The engine
// carries the avatar's license; it doesn't enforce one. Drives the REAL makeLoader on the shared body fixture.
import { GlobalRegistrator } from '@happy-dom/global-registrator';
GlobalRegistrator.register();
HTMLCanvasElement.prototype.getContext = function () { const a = new Proxy(function () {}, { get: (_t, k) => (k === 'width' ? 100 : a), apply: () => a, set: () => true }); return new Proxy({}, { get: (_t, k) => (k === 'measureText' ? () => ({ width: 100 }) : a), set: () => true }); };
import { plugin } from 'bun';
import { stubResolve } from '../harness/stub.ts';
import { suite } from '../gate/suite.ts';
import { fixture, glbOf } from '../fixtures/body-fixture.ts';
const HERE = import.meta.dir; const here = (p) => `${HERE}/${p.replace(/^\.\//, '')}`;
plugin({ name: 'core-stub', setup(build) {
  stubResolve(build, /^(\.\.?\/)+core\.js$/, () => ({ path: here('../stubs/core-stub.mjs') }));
  stubResolve(build, /^(\.\.?\/)+base\.js$/, () => ({ path: here('../stubs/core-stub.mjs') }));
  stubResolve(build, /^(\.\.?\/)+(render\/)?loadwork\.js$/, () => ({ path: here('../stubs/loadwork-stub.mjs') }));
} });
globalThis.fetch = async () => new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } });
const { makeLoader } = await import('../../client/lib/assets.js');
const { check, done } = suite('vrm-license');

/** The fixture VRM, its meta's licenseUrl set to `url` (undefined drops the field), or a VRM 0.x one. */
function vrmWith(url, vrm0 = false) {
  const g = JSON.parse(fixture(1, vrm0).subarray(20).toString());
  if (!vrm0) g.extensions.VRMC_vrm.meta.licenseUrl = url;
  const b = glbOf(g);
  return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength);
}
async function load(bytes) {
  try { const gltf = await makeLoader(true).parseAsync(bytes, ''); return { vrm: gltf.userData.vrm, err: null }; }
  catch (err) { return { vrm: null, err }; }
}

for (const url of ['https://vrm.dev/licenses/1.0/', 'https://creativecommons.org/licenses/by/4.0/', 'https://creativecommons.org/publicdomain/zero/1.0/']) {
  const { vrm, err } = await load(vrmWith(url));
  check(`VRM 1.0 under ${url} loads`, !!vrm, err?.message);
  check(`  and vrm.meta still says ${url}`, vrm?.meta?.metaVersion === '1' && vrm?.meta?.licenseUrl === url, JSON.stringify(vrm?.meta?.licenseUrl));
}
{ const { vrm, err } = await load(vrmWith(undefined));
  check('VRM 1.0 with no licenseUrl loads (meta present, license unset)', vrm?.meta?.metaVersion === '1' && vrm.meta.licenseUrl === undefined, err?.message); }
{ const { vrm, err } = await load(vrmWith(null, true));
  check('VRM 0.x still loads, its meta read as 0.x', vrm?.meta?.metaVersion === '0', err?.message); }
done();
