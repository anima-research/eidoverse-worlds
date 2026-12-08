// bun test/client/draw-batches-test.ts — scene ownership and batching eligibility.
import { strict as assert } from 'node:assert';
import * as T from '../../client/node_modules/three/build/three.module.js';
import { DrawBatches, canInstanceMesh, markDrawBatchSource, instanceTransformSafe } from '../../client/lib/render/draw_batches.js';

const scene = new T.Scene();
const camera = new T.PerspectiveCamera();
camera.position.set(7, 12, 28);
camera.lookAt(7, 0, 7);
camera.updateMatrixWorld(true);
const geometry = new T.BoxGeometry();
const material = new T.MeshStandardMaterial();
const meshes = Array.from({ length: 130 }, (_, i) => {
  const m = new T.Mesh(geometry, material);
  m.position.set(1 + (i % 10), 1, 1 + Math.floor(i / 10));
  scene.add(m);
  return m;
});
markDrawBatchSource(scene);
scene.updateMatrixWorld(true);
const batches = new DrawBatches();
const renderer = { render(s, c) { s.updateMatrixWorld(true); s.onBeforeRender(this, s, c); } };

batches.render({ render(s, c) {
  renderer.render(s, c);
  assert.equal(batches.debug().instanced, 130);
  assert.equal(batches.debug().batches, 3);
  assert.equal(batches.debug().savedColorDraws, 127);
  assert(meshes.every((m) => m.layers.mask === 0));
  // A recursive shadow render must not re-collect the temporarily hidden scene.
  s.onBeforeRender(this, s, c);
  assert.equal(batches.debug().instanced, 130);
  const instance = s.children.find((o) => o.isInstancedMesh);
  const matrix = new T.Matrix4();
  instance.getMatrixAt(0, matrix);
  assert.deepEqual(matrix.elements, meshes[0].matrixWorld.elements);
}}, scene, camera);
assert.equal(scene.children.length, 130);
assert(meshes.every((m) => m.layers.mask === 1));

const before = scene.onBeforeRender;
assert.throws(() => batches.render({ render(s, c) {
  renderer.render(s, c);
  throw Error('simulated render failure');
}}, scene, camera));
assert.equal(scene.onBeforeRender, before);
assert.equal(scene.children.length, 130);
assert(meshes.every((m) => m.layers.mask === 1));
assert.equal(batches.active, false);

// Dynamic parts retain their Object3D identity and live world transform.
const parent = new T.Group();
scene.add(parent);
parent.attach(meshes[0]);
parent.attach(meshes[1]);
parent.rotation.y = 0.4;
parent.position.x = 50;
batches.render(renderer, scene, camera);
assert.equal(meshes[0].parent, parent);
assert.equal(meshes[1].parent, parent);
assert.equal(meshes[0].layers.mask, 1);
parent.visible = false;
batches.render(renderer, scene, camera);
assert.equal(batches.debug().eligible, 128);
parent.visible = true;
parent.scale.set(2, 1, 1);
batches.render(renderer, scene, camera);
assert.equal(batches.debug().eligible, 128);
parent.scale.set(1, 1, 1);

// A hidden source mesh must not swallow visible children with their own layers.
meshes[2].add(new T.Mesh(new T.SphereGeometry(), material));
batches.render({ render(s, c) {
  renderer.render(s, c);
  assert.equal(meshes[2].visible, true);
  assert.equal(meshes[2].children[0].layers.mask, 1);
}}, scene, camera);

const m = meshes[3];
assert(canInstanceMesh(m));
for (const [key, value] of Object.entries({ transparent: true, transmission: 1, alphaHash: true,
  depthWrite: false, depthTest: false, stencilWrite: true, positionNode: {} })) {
  const original = material[key];
  material[key] = value;
  assert(!canInstanceMesh(m), `material ${key}`);
  material[key] = original;
}
const original = m.onBeforeRender;
m.onBeforeRender = () => {};
assert(!canInstanceMesh(m));
m.onBeforeRender = original;
// (#378 r3) the keeper's one-shot draw probe (assets.js keepWhenDropped) is no callback of the mesh's own: it stays eligible
const probe = () => {}; probe.keeperProbe = true;
m.onBeforeRender = probe;
assert(canInstanceMesh(m), 'a keeper probe keeps the mesh batchable');
m.onBeforeRender = original;
m.userData.noDrawBatch = true;
assert(!canInstanceMesh(m));
delete m.userData.noDrawBatch;
geometry.morphAttributes.position = [geometry.attributes.position];
assert(!canInstanceMesh(m));
delete geometry.morphAttributes.position;
assert(instanceTransformSafe(new T.Matrix4().makeScale(2, 3, 4)));
assert(!instanceTransformSafe(new T.Matrix4().makeScale(-1, 1, 1)));
assert(!instanceTransformSafe(new T.Matrix4().makeScale(0, 1, 1)));
assert(!instanceTransformSafe(new T.Matrix4().makeShear(1, 0, 0, 0, 0, 0)));

// Cast/receive policy and layers never bleed across a batch.
meshes[4].castShadow = meshes[5].castShadow = true;
meshes[6].receiveShadow = meshes[7].receiveShadow = true;
meshes[8].layers.set(2); meshes[9].layers.set(2);
batches.render({ render(s, c) {
  renderer.render(s, c);
  const proxies = s.children.filter((o) => o.isInstancedMesh);
  assert(proxies.some((o) => o.castShadow && o.count === 2));
  assert(proxies.some((o) => o.receiveShadow && o.count === 2));
  // Camera-invisible layers remain original draws (including their shadows).
  assert(!proxies.some((o) => o.layers.mask === 4));
}}, scene, camera);
assert.equal(meshes[8].layers.mask, 4);

// Pending warm never hides originals; retiring during warm releases ONLY the
// instance buffer after that warm finishes, without disposing borrowed assets.
let finish;
let disposed = 0, assetDisposed = 0;
geometry.addEventListener('dispose', () => assetDisposed++);
material.addEventListener('dispose', () => assetDisposed++);
const warming = new DrawBatches({ warm: async (mesh) => {
  mesh.addEventListener('dispose', () => disposed++);
  await new Promise((resolve) => { finish = resolve; });
} });
const tiny = new T.Scene();
for (let i = 0; i < 2; i++) {
  const o = new T.Mesh(geometry, material);
  o.position.set(i + 1, 1, 1); tiny.add(o);
}
markDrawBatchSource(tiny);
warming.render(renderer, tiny, camera);
assert.equal(warming.debug().instanced, 0);
assert(tiny.children.every((o) => o.layers.mask === 1));
await Promise.resolve();
warming.dispose();
assert.equal(disposed, 0);
finish();
await new Promise((r) => setImmediate(r));
assert.equal(disposed, 1);
assert.equal(assetDisposed, 0);

// Coplanar sheets and intersecting solids preserve original depth tie order.
const overlapScene = new T.Scene();
const sheet = new T.PlaneGeometry(3,3);
for (let i=0;i<2;i++) {
  const o = new T.Mesh(sheet,material);
  o.position.set(7+i,1,7);
  overlapScene.add(o);
}
markDrawBatchSource(overlapScene);
batches.render(renderer,overlapScene,camera);
assert.equal(batches.debug().overlapping,2);
assert.equal(batches.debug().instanced,0);

// Prototype disposal evicts borrowed pools immediately, without reaching any
// other prototype's storage or keeping the retired source Object3D alive.
const disposable = new DrawBatches();
disposable.render(renderer,tiny,camera);
assert.equal(disposable.debug().pools,1);
tiny.clear();
geometry.dispose();
assert.equal(disposable.debug().pools,0);
assert.equal(assetDisposed,1);
disposable.dispose();

// Shared animated tangent bases reuse their pool as the angle changes, rather
// than enqueueing one compile per frame. Instance matrices remain translations.
const spinning = new T.Scene();
const spinRoot = new T.Group();
spinRoot.position.set(7,0,7);
spinning.add(spinRoot);
const tangentGeometry = new T.BoxGeometry(); tangentGeometry.computeTangents();
for (const x of [-2,2]) {
  const o = new T.Mesh(tangentGeometry,new T.MeshStandardMaterial());
  o.material = material;
  o.position.set(x,1,0); spinRoot.add(o);
}
markDrawBatchSource(spinRoot);
const spinBatches = new DrawBatches();
for(let i=0;i<10;i++) {
  spinRoot.rotation.y = i*0.08;
  spinBatches.render(renderer,spinning,camera);
  assert.equal(spinBatches.debug().instanced,2);
  assert.equal(spinBatches.debug().pools,1);
}
spinBatches.dispose();

// Removed entities leave no proxy draws; idle cells release instance buffers.
scene.clear();
for (let i = 0; i < 121; i++) batches.render(renderer, scene, camera);
assert.equal(batches.debug().pools, 0);
assert.equal(batches.debug().instanced, 0);
assert.equal(assetDisposed, 1);
batches.dispose();
console.log('draw batches: lifecycle, fallback, transforms, shadows, layers, warm retirement passed');

// XR MAIN PASS (VR alpha, 2026-09-05 'I pop to the origin'): while presenting, three hands the main pass an
// ArrayCamera that is NOT the camera batches.render() was called with; ShadowNode then re-renders the same
// scene from a light camera. Prepare against the array camera (xr.getCamera()), never the light camera —
// excluding every ArrayCamera made the light camera the first 'main' caller and the batches were culled to
// the sun's box around the origin. Own scene: the sections above leave the shared one with nothing eligible.
{
  const xrScene = new T.Scene();
  const xrMeshes = Array.from({ length: 130 }, (_, i) => { const m = new T.Mesh(geometry, material); m.position.set(1 + (i % 10), 1, 1 + Math.floor(i / 10)); xrScene.add(m); return m; });
  markDrawBatchSource(xrScene); xrScene.updateMatrixWorld(true);
  const rigCam = new T.PerspectiveCamera(); rigCam.position.set(7, 12, 28); rigCam.lookAt(7, 0, 7); rigCam.updateMatrixWorld(true);
  const eye = new T.PerspectiveCamera(); eye.position.copy(rigCam.position); eye.lookAt(7, 0, 7); eye.updateMatrixWorld(true);
  const arrayCam = new T.ArrayCamera([eye]); arrayCam.position.copy(rigCam.position); arrayCam.lookAt(7, 0, 7); arrayCam.updateMatrixWorld(true);
  const lightCam = new T.OrthographicCamera(-1, 1, 1, -1, 0, 1); lightCam.position.set(500, 500, 500); lightCam.lookAt(0, 0, 0); lightCam.updateMatrixWorld(true);
  const xrBatches = new DrawBatches();
  xrBatches.render({ xr: { isPresenting: true, getCamera: () => arrayCam }, render(s, c) {
    s.updateMatrixWorld(true);
    s.onBeforeRender(this, s, lightCam);                                   // a shadow pass arrives FIRST
    assert.equal(xrBatches.debug().instanced ?? 0, 0, 'a light camera must not prepare the batches');
    s.onBeforeRender(this, s, arrayCam);                                   // the XR main pass, as three hands it over
    assert.equal(xrBatches.debug().instanced, 130, 'the presenting ArrayCamera IS the main pass: ' + JSON.stringify(xrBatches.debug()));
  } }, xrScene, rigCam);                                                   // called with the RIG camera, as render.js does
  assert(xrMeshes.every((m) => m.layers.mask === 1));
  xrBatches.dispose();
  // not presenting: a stray ArrayCamera is not the main pass
  const desk = new DrawBatches();
  desk.render({ xr: { isPresenting: false, getCamera: () => arrayCam }, render(s, c) { s.updateMatrixWorld(true); s.onBeforeRender(this, s, arrayCam); assert.equal(desk.debug().instanced ?? 0, 0, 'off-XR an ArrayCamera is not the main pass'); } }, xrScene, rigCam);
  desk.dispose();
}
console.log('xr main-pass rule ok');

// The main pass drawn through something else (render/post.js's RenderPipeline): batches.render(renderer, scene, camera,
// draw) calls draw() in place of renderer.render, and the pipeline's own scene pass (renderer.render(scene, camera) from
// inside it, between quad passes of other scenes) is what prepares the batches, once; the sources come back after.
{
  const pScene = new T.Scene(), pCam = new T.PerspectiveCamera(); pCam.position.set(7, 12, 28); pCam.lookAt(7, 0, 7); pCam.updateMatrixWorld(true);
  const pMeshes = Array.from({ length: 20 }, (_, i) => { const m = new T.Mesh(geometry, material); m.position.set(1 + (i % 5), 1, 1 + Math.floor(i / 5)); pScene.add(m); return m; });
  markDrawBatchSource(pScene); pScene.updateMatrixWorld(true);
  const pb = new DrawBatches();
  const quad = new T.Scene();
  const rec = { render(s, c) { s.updateMatrixWorld(true); s.onBeforeRender?.(this, s, c); } };
  let during = null, plainCalls = 0;
  const r = pb.render({ render() { plainCalls++; } }, pScene, pCam, () => {
    rec.render(quad, pCam);                 // a pass of another scene first (a bloom blur, the output quad)
    rec.render(pScene, pCam);               // the pipeline's scene pass
    during = { instanced: pb.debug().instanced, hidden: pMeshes.every((m) => m.layers.mask === 0) };
    rec.render(pScene, pCam);               // a second pass of the same scene in one frame (a pre-pass) prepares nothing more
    return 'drawn';
  });
  assert.equal(plainCalls, 0, 'with a draw, renderer.render is not called by the batches');
  assert.equal(r, 'drawn', 'the draw\'s result is returned');
  assert.deepEqual(during, { instanced: 20, hidden: true }, 'the pipeline\'s scene pass prepared the batches: ' + JSON.stringify(during));
  assert(pMeshes.every((m) => m.layers.mask === 1), 'the sources come back after the pipeline');
  // batching off (?batching=0) or a nested pass: the bypass still draws through `draw`, not around it
  pb.enabled = false; let viaDraw = 0, around = 0;
  pb.render({ render() { around++; } }, pScene, pCam, () => { viaDraw++; });
  assert.deepEqual([viaDraw, around], [1, 0], 'batching off: the main pass still goes through draw');
  pb.dispose();
}
console.log('main pass through a pipeline ok');
