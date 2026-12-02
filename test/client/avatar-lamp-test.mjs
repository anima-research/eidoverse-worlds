// A body's lamp, from Avatar's side (client/lib/avatar/avatar.js) and the rig's (client/lib/render/lightrig.js): who owns
// a lamp across a body swap, what dispose restores before a body is pooled, and what dirties slot assignment.
// The Avatar constructor makes a nameplate sprite through document/canvas, so
// the DOM has to exist before avatar.js is imported. Same registrator
// chat-log-test and frames-resize-test use.
import { GlobalRegistrator } from '@happy-dom/global-registrator';
GlobalRegistrator.register();
// happy-dom ships no 2D canvas context, and the nameplate measures and draws
// text. An inert recorder is enough: nothing here asserts on pixels, and the
// alternative is a real canvas binding for a label the lamp does not care
// about.
HTMLCanvasElement.prototype.getContext = function () {
  // Every method returns a SELF-CHAINING stub, because the drawing code builds
  // objects from the context and calls methods on them (createRadialGradient
  // -> addColorStop). Returning a bare no-op yielded undefined and threw one
  // draw call later.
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
// import.meta.dir is a plain filesystem path; a `file:` URL string reaches
// readFile as a literal name and ENOENTs on a stub that is right there (seen
// only on a COLD module cache, which is when a mutation run happens).
const HERE = import.meta.dir;
const here = (p) => `${HERE}/${p.replace(/^\.\//, '')}`;
plugin({
  name: 'core-stub',
  setup(build) {
    stubResolve(build, /^(\.\.?\/)+core\.js$/, () => ({ path: here('../stubs/core-stub.mjs') }));
    stubResolve(build, /^(\.\.?\/)+base\.js$/, () => ({ path: here('../stubs/core-stub.mjs') }));
    // avatar.js pulls assets.js, which builds a KTX2Loader against a real
    // renderer; lightrig pulls warmqueue -> loadwork, which calls
    // requestAnimationFrame at module scope (avatar-test stubs it the same way).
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

/** A body with one emissive mesh -- enough for attachLamps to want a lamp. */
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
  // The LAMP LIFECYCLE checks further down drive lightrig DIRECTLY with
  // hand-made keys, so they cannot see a bug in how Avatar MAKES them (bare
  // `body:${id}` ownership, no emissive restoration before pooling). These
  // bind the real class.
  const lampsOf = (owner) => rigDebug().requests.filter((r) => r.key.startsWith(`lamp:${owner}`)).length;
  const mine = (id) => rigDebug().requests.filter((r) => r.key.includes(`body:${id}`)).length;

  // B2: THE SWAP. mybody.js builds the NEW body and then disposes the old, so
  // an owner keyed on the identity means the old body's dispose deletes the
  // live lamp. mica measured requests 1 -> 0.
  const v1 = glowingVrm();
  const oldBody = new Avatar('mythos', v1, {});
  check('a glowing body registers a lamp', mine('mythos') === 1, `${mine('mythos')}`);
  const v2 = glowingVrm();
  const newBody = new Avatar('mythos', v2, {});          // build new...
  check('...and the second body of the same identity registers its own',
        mine('mythos') === 2, `${mine('mythos')}`);
  oldBody.dispose();                                      // ...then dispose old
  check('B2: disposing the OLD body leaves the new body lit',
        mine('mythos') === 1, `${mine('mythos')} requests left`);
  check('...and it is the NEW body\'s request that survived',
        lampsOf(newBody._lampOwner) === 1);

  // B3: THE POOL. The breath writes emissiveIntensity every frame and
  // assets.js resetVrmInstance touches no materials, so a body pooled
  // mid-breath comes back dim -- and dimmer than attachLamps's threshold means
  // the NEXT wearer gets no lamp at all (mica: rewear at 0.3, lamps made 0).
  newBody.update?.(1 / 60, performance.now());            // let the breath write
  v2.mat.emissiveIntensity = 0.3;                         // ...mid-breath, dim
  newBody.dispose();
  check('B3: dispose RESTORES the authored emissive before pooling',
        v2.mat.emissiveIntensity === 3, `left at ${v2.mat.emissiveIntensity}`);
  const rewear = new Avatar('mythos', v2, {});            // the pooled instance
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
  check('a lamp glass authored at emissiveIntensity 0 breathes at 0', breathed === 0, `breathed at ${breathed}`);
  check('...and dispose puts it back at 0, not 1', v.mat.emissiveIntensity === 0, `left at ${v.mat.emissiveIntensity}`);
}

console.log('\nLAMP LIFECYCLE -- the rig\'s own contract');
{
  // B2: OWNERSHIP. A lamp owner keyed to the IDENTITY collides across a body
  // swap: the swap order is build-new-then-dispose-old (mybody.js), so the new
  // body registers `body:mythos`, the old body's dispose releases
  // `body:mythos`, and the LIVE lamp dies. mica measured requests 1 -> 0.
  const before = rigDebug().requests.length;
  requestLight('lamp:body:mythos:1:0', { owner: 'body:mythos:1', intensity: 10 });
  requestLight('lamp:body:mythos:2:0', { owner: 'body:mythos:2', intensity: 10 });
  const both = rigDebug().requests.length - before;
  check('two bodies of one identity hold two distinct requests', both === 2, `${both}`);
  releaseOwner('body:mythos:1');                       // the OLD body disposes
  const left = rigDebug().requests.filter((r) => /mythos:2/.test(r.key)).length;
  check('disposing the old body leaves the new body\'s lamp alive', left === 1,
        `${left} left`);
  releaseOwner('body:mythos:2');

  // ...and the collision itself, so the test states what used to happen.
  requestLight('lamp:body:janus:0', { owner: 'body:janus', intensity: 10 });
  releaseOwner('body:janus');
  check('(control) a SHARED owner key does take the other body down',
        rigDebug().requests.filter((r) => /janus/.test(r.key)).length === 0);

  // B6: intensity must NOT dirty slot assignment -- the rig reassigns when
  // dirty, when the camera moves, or every 600ms, and assignment reads tier and
  // camera distance, never intensity. A breathing lamp patches this 60x a second.
  //
  // The assertion has to start from a CLEAN flag, or it passes on the broken
  // code: a fresh requestLight leaves assignDirty true, so "still true after
  // an intensity patch" proves nothing. updateRig() clears it -- so run one,
  // confirm it cleared, and only then patch.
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
