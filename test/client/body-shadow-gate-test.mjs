// How a body's meshes are set up for shadows (client/lib/render/materials.js, client/lib/avatar/avatar.js). A body is
// prepared casting nothing and receiving nothing; a lamp-wearer casts and receives always (setBodyShadows), and every
// other body is a caster in the one budget (casters.js), which warms its depth pipelines off the frame before it casts
// and decides each pass whether it does (avatar-lamp-test holds that half). Janus asked once for lamp-wearers only,
// because bodies compiled their depth pipelines in-frame outside the budget; the budget's warm answers that, and R
// asked on 12-07 to retire the blob for real shadows. The own-body pref (shadows.ownBody) is retired with it.
import { GlobalRegistrator } from '@happy-dom/global-registrator';
GlobalRegistrator.register();
HTMLCanvasElement.prototype.getContext = function () { const a = new Proxy(function () {}, { get: (_t, k) => (k === 'width' ? 100 : a), apply: () => a, set: () => true }); return new Proxy({}, { get: (_t, k) => (k === 'measureText' ? () => ({ width: 100 }) : a), set: () => true }); };
import { plugin } from 'bun';
import { stubResolve } from '../harness/stub.ts';
import { suite } from "../gate/suite.ts";
const HERE = import.meta.dir; const here = (p) => `${HERE}/${p.replace(/^\.\//, '')}`;
plugin({ name: 'core-stub', setup(build) {
  stubResolve(build, /^(\.\.?\/)+core\.js$/, () => ({ path: here('../stubs/core-stub.mjs') }));
  stubResolve(build, /^(\.\.?\/)+base\.js$/, () => ({ path: here('../stubs/core-stub.mjs') }));
  stubResolve(build, /^(\.\.?\/)+state\.js$/, () => ({ path: here('../stubs/state-stub.mjs') }));
} });
const { THREE } = await import('../stubs/core-stub.mjs');
const mats = await import('../../client/lib/render/materials.js');

const S = suite("body-shadow-gate");
const check = (name, ok, note) => S.check(name, ok, note);

// the real node names off Mythos's VRM (nodes, not meshes -- o.name is the node)
const NAMES = ['body_main', 'wings', 'eyelids', 'eyeballs', 'GOLD', 'lamp'];
const makeBody = () => {
  const g = new THREE.Group();
  for (const n of NAMES) {
    const m = new THREE.Mesh(new THREE.BufferGeometry(), new THREE.MeshBasicMaterial());
    m.name = n; g.add(m);
  }
  return g;
};
const meshes = (g) => { const out = []; g.traverse((o) => { if (o.isMesh) out.push(o); }); return out; };
const byName = (g, n) => meshes(g).find((m) => m.name === n);

console.log('AN UNLAMPED BODY — prepared casting nothing; the caster budget decides from here');
const plain = makeBody();
mats.prepareObject(plain, { kind: 'body' });
check('casts nothing', meshes(plain).every((m) => m.castShadow === false),
  meshes(plain).filter((m) => m.castShadow).map((m) => m.name).join(',') || '');
check('receives nothing', meshes(plain).every((m) => m.receiveShadow === false),
  meshes(plain).filter((m) => m.receiveShadow).map((m) => m.name).join(',') || '');

console.log('A LAMPED BODY — setBodyShadows, as avatar.js calls it');
const lamped = makeBody();
mats.prepareObject(lamped, { kind: 'body' });
const n = mats.setBodyShadows(lamped, true);
check('every mesh was visited', n === NAMES.length, `visited ${n} of ${NAMES.length}`);
check('the body receives', meshes(lamped).every((m) => m.receiveShadow === true));
const NO_CAST = ['GOLD', 'wings'];
check('the body casts', meshes(lamped).filter((m) => !NO_CAST.includes(m.name)).every((m) => m.castShadow === true),
  meshes(lamped).filter((m) => !NO_CAST.includes(m.name) && !m.castShadow).map((m) => m.name).join(','));
// the kintsugi seams self-shadow into scratches at any map size
check('GOLD does NOT cast', byName(lamped, 'GOLD').castShadow === false);
check('...but GOLD still receives', byName(lamped, 'GOLD').receiveShadow === true);
// THE WINGS, at Janus's ask. castShadow is per OBJECT and both wings are one
// mesh, so dropping `wings` from the caster set is what "no wing-on-wing
// shadowing" actually means -- there is no per-pair exclusion in three. They
// keep receiving, so the chest lamp still lights them and the body still
// shadows them.
check('the wings do NOT cast', byName(lamped, 'wings').castShadow === false);
check('...but the wings still receive', byName(lamped, 'wings').receiveShadow === true);
// the silhouette that reads as a person is still thrown
check('body_main still casts', byName(lamped, 'body_main').castShadow === true);

console.log('setBodyShadows(root, false) — reversible');
mats.setBodyShadows(lamped, false);
check('everything goes back off', meshes(lamped).every((m) => !m.castShadow && !m.receiveShadow));

console.log('OTHER KINDS — untouched by any of this');
const model = makeBody();
mats.prepareObject(model, { kind: 'model' });
check('models receive but do not cast',
  meshes(model).every((m) => m.receiveShadow === true && m.castShadow === false));
const grass = makeBody();
mats.prepareObject(grass, { kind: 'grass' });
check('grass neither casts nor receives',
  meshes(grass).every((m) => m.receiveShadow === false && m.castShadow === false));

console.log('A NULL ROOT — no throw (module init passes a null ground)');
check('setBodyShadows(null) returns 0', mats.setBodyShadows(null) === 0);

S.done();
