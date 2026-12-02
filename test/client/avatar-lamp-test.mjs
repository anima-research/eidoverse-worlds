import { GlobalRegistrator } from '@happy-dom/global-registrator';
GlobalRegistrator.register();
// happy-dom has no 2D canvas context, and the Avatar's nameplate draws text: every call returns a self-chaining stub.
HTMLCanvasElement.prototype.getContext = function () {
  const anything = new Proxy(function () {}, {
    get: (_t, k) => (k === 'width' ? 100 : anything),
    apply: () => anything,
    set: () => true,
  });
  return new Proxy({}, {
    get: (_t, k) => (k === 'measureText' ? () => ({ width: 100 }) : anything),
    set: () => true,
  });
};
import { plugin } from 'bun';
import { stubResolve } from '../harness/stub.ts';
import { suite } from "../gate/suite.ts";
// import.meta.dir is a filesystem path; a `file:` URL string reaches readFile as a literal name.
const HERE = import.meta.dir;
const here = (p) => `${HERE}/${p.replace(/^\.\//, '')}`;
plugin({
  name: 'core-stub',
  setup(build) {
    stubResolve(build, /^(\.\.?\/)+core\.js$/, () => ({ path: here('../stubs/core-stub.mjs') }));
    stubResolve(build, /^(\.\.?\/)+base\.js$/, () => ({ path: here('../stubs/core-stub.mjs') }));
    stubResolve(build, /^(\.\.?\/)+assets\.js$/, () => ({ path: here('../stubs/assets-stub.mjs') }));
    stubResolve(build, /^(\.\.?\/)+(render\/)?loadwork\.js$/, () => ({ path: here('../stubs/loadwork-stub.mjs') }));
  },
});
const { THREE } = await import('../stubs/core-stub.mjs');
const { Avatar } = await import('../../client/lib/avatar/avatar.js');
const { requestLight, releaseOwner, updateRequest, rigDebug, updateRig }
  = await import('../../client/lib/render/lightrig.js');

const S = suite("avatar-lamp");
const check = (name, ok, note) => S.check(name, ok, note);

function glowingVrm() {
  const scene = new THREE.Object3D();
  const mat = new THREE.MeshStandardMaterial({ name: 'lampglass' });
  mat.emissive = new THREE.Color(1, 0.72, 0.25);
  mat.emissiveIntensity = 3;
  const mesh = new THREE.Mesh(new THREE.SphereGeometry(0.02, 8, 8), mat);
  mesh.name = 'lamp';
  scene.add(mesh);
  return {
    scene, mat, mesh,
    humanoid: { getNormalizedBoneNode: () => null },
    springBoneManager: { joints: [], reset() {}, setInitState() {} },
    expressionManager: null,
    update() {},
  };
}

console.log('\nTHE AVATAR ITSELF -- build-new -> dispose-old, and pool -> rewear');
{
  const lampsOf = (owner) => rigDebug().requests.filter((r) => r.key.startsWith(`lamp:${owner}`)).length;
  const mine = (id) => rigDebug().requests.filter((r) => r.key.includes(`body:${id}`)).length;

  const v1 = glowingVrm();
  const oldBody = new Avatar('mythos', v1, {});
  check('a glowing body registers a lamp', mine('mythos') === 1, `${mine('mythos')}`);
  const v2 = glowingVrm();
  const newBody = new Avatar('mythos', v2, {});
  check('...and the second body of the same identity registers its own',
        mine('mythos') === 2, `${mine('mythos')}`);
  oldBody.dispose();
  check('B2: disposing the OLD body leaves the new body lit',
        mine('mythos') === 1, `${mine('mythos')} requests left`);
  check('...and it is the NEW body\'s request that survived',
        lampsOf(newBody._lampOwner) === 1);

  newBody.update?.(1 / 60, performance.now());
  v2.mat.emissiveIntensity = 0.3;
  newBody.dispose();
  check('B3: dispose RESTORES the authored emissive before pooling',
        v2.mat.emissiveIntensity === 3, `left at ${v2.mat.emissiveIntensity}`);
  const rewear = new Avatar('mythos', v2, {});
  check('...so a rewear of the pooled body still gets a lamp',
        rewear._lamps.length === 1, `${rewear._lamps.length} lamps`);
  rewear.dispose();
  check('(cleanup) no lamp requests survive the last dispose', mine('mythos') === 0);
}

console.log('\nAUTHORED ZERO -- a lamp glass written dark stays dark');
{
  const v = glowingVrm();
  v.mat.emissiveIntensity = 0;
  const body = new Avatar('nyx', v, {});
  body.update(1 / 60, 250);
  const breathed = v.mat.emissiveIntensity;
  body.dispose();
  check('A lamp glass that starts at brightness 0 is still at 0 after one breath.', breathed === 0, `breathed at ${breathed}`);
  check('Disposing the avatar leaves that brightness at 0, not 1.', v.mat.emissiveIntensity === 0, `left at ${v.mat.emissiveIntensity}`);
}

console.log('\nLAMP LIFECYCLE -- the rig\'s own contract');
{
  const before = rigDebug().requests.length;
  requestLight('lamp:body:mythos:1:0', { owner: 'body:mythos:1', intensity: 10 });
  requestLight('lamp:body:mythos:2:0', { owner: 'body:mythos:2', intensity: 10 });
  const both = rigDebug().requests.length - before;
  check('two bodies of one identity hold two distinct requests', both === 2, `${both}`);
  releaseOwner('body:mythos:1');
  const left = rigDebug().requests.filter((r) => /mythos:2/.test(r.key)).length;
  check('disposing the old body leaves the new body\'s lamp alive', left === 1,
        `${left} left`);
  releaseOwner('body:mythos:2');

  requestLight('lamp:body:janus:0', { owner: 'body:janus', intensity: 10 });
  releaseOwner('body:janus');
  check('(control) a SHARED owner key does take the other body down',
        rigDebug().requests.filter((r) => /janus/.test(r.key)).length === 0);

  requestLight('probe:0', { owner: 'probe', intensity: 5 });
  updateRig(performance.now());
  check('(setup) a rig pass clears the assignment flag',
        rigDebug().assignDirty === false, `${rigDebug().assignDirty}`);
  updateRequest('probe:0', { intensity: 7 });
  check('an intensity patch does not force reassignment',
        rigDebug().assignDirty === false, `dirty became ${rigDebug().assignDirty}`);
  updateRequest('probe:0', { keep: true });
  check('...but a TIER patch does', rigDebug().assignDirty === true);
  releaseOwner('probe');
}

S.done();
