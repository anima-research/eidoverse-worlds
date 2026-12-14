// gate: lane=browser chrome=fresh
// point-shadow-leak — client/lib/render/pointshadow.js frees the NodeBuilders that three r186's point-shadow filter pins.
//
// THE LEAK (three r186, src/nodes/lighting/PointShadowNode.js pointShadowFilter): every build of a material that receives
// a point light's shadow makes `uniform('float').onRenderUpdate(() => shadow.camera.near)` (and far). The arrow shares
// the Fn's closure scope, which holds `builder`; the uniforms sit in the shared renderGroup bind group, which r186 caches
// in NodeBuilder.js's module-level _bindingGroupsCache (keyed by a RenderContext that never dies) and never evicts. So
// every builder that ever built a receiving material stays alive with its node graph: about 0.8 GB per rebuild in the
// loft. The two-line fix is to read near/far through reference(); pointshadow.js is that, as a PointShadowNode subclass.
//
// Real three r186, one arm per page load (the cache is module-global). The WebGL backend on SwiftShader, except on
// Windows, which runs the WebGPU backend: there a forced WebGL 2 context is null on the runner (party-probe says why).
//   stock  three's own PointShadowNode    → builders stay alive: stale ones on r186, the live receivers' on r187 too (the
//                                            CONTROL: it shows the test can see the pin; the delete signal is
//                                            mrdoob/three.js#35741 being fixed, not this row going red)
//   lean   leanPointShadow                → none stay alive, stale or live
//   and the shadow it draws is the same picture as stock's at four near/far settings (with a real bias) and after the
//   bias moves, and differs from no shadow at all; on the default, reversed and logarithmic depth paths alike (stock
//   and lean pixels only on the last two). pointshadow.js is r186's filter: at a three bump these pixel rows go red
//   until it is re-copied. So each backend is covered on some OS, not on every OS.
//
// Run: bun test/client/point-shadow-leak-test.mjs   (~60 s)
import { raw3Page, RAW3_IMPORTMAP } from '../harness/probe-harness.mjs';
import { suite } from '../gate/suite.ts';

const PAGE = `<!doctype html><html><body>${RAW3_IMPORTMAP}
<script type="module">
import * as THREE from 'three';
import * as TSL from 'three/tsl';
import { leanPointShadow } from './lib/render/pointshadow.js';
const Q = new URLSearchParams(location.search), ARM = Q.get('arm'), DEPTH = Q.get('depth'), WEBGPU = Q.get('backend') === 'webgpu', FRESH = Q.get('fresh') === 'c', LEAK = Q.get('leak') === '1', BIAS = -0.004, N = 8, ROUNDS = 4, W = 48;
const nextTask = () => new Promise((go) => { const c = new MessageChannel(); c.port1.onmessage = () => go(); c.port2.postMessage(0); });   // a task boundary, not a timed wait
async function collect() { for (let i = 0; i < 3; i++) { gc(); await nextTask(); } }   // a WeakRef holds through the job that made it
async function run() {
  const renderer = new THREE.WebGPURenderer({ canvas: document.createElement('canvas'), forceWebGL: !WEBGPU, antialias: false,
    reversedDepthBuffer: DEPTH === 'reversed', logarithmicDepthBuffer: DEPTH === 'log' });
  renderer.setSize(W, W); renderer.shadowMap.enabled = true; await renderer.init();
  let phase = 'shots', gpuGone = null;   // set if the WebGPU device goes away during the page: why, and in which phase
  if (renderer.backend.isWebGPUBackend) renderer.backend.device.lost.then((i) => { gpuGone = { reason: i.reason, message: i.message, phase }; });
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(70, 1, 0.1, 50); camera.position.set(0, 7, 0.01); camera.lookAt(0, 0, 0);
  const light = new THREE.PointLight(0xffffff, 60, 20, 1.2); light.position.set(0.6, 3, 0); light.castShadow = ARM !== 'none';
  light.shadow.mapSize.set(128, 128); light.shadow.camera.near = 0.05; light.shadow.bias = BIAS;   // lightrig's is -0.0005
  if (ARM === 'lean') light.shadow.shadowNode = leanPointShadow(THREE, TSL, light);
  scene.add(light);
  const receivers = [];
  for (let i = 0; i < N; i++) {   // one material and one program each, as a real scene has many
    const m = new THREE.MeshStandardNodeMaterial({ roughness: 0.7 }); m.colorNode = TSL.vec3(0.3 + i / (2 * N), 0.5, 0.4);
    const o = new THREE.Mesh(new THREE.BoxGeometry(0.6, 0.6, 0.6), m); o.position.set((i % 4) * 1.4 - 2.1, 0.8 + (i >> 2) * 0.9, (i >> 2) * 1.2 - 0.6);
    o.castShadow = true; o.receiveShadow = true; scene.add(o); receivers.push(o);
  }
  const ground = new THREE.Mesh(new THREE.PlaneGeometry(12, 12), new THREE.MeshStandardNodeMaterial({ color: 0x888888 }));
  ground.rotation.x = -Math.PI / 2; ground.receiveShadow = true; scene.add(ground); receivers.push(ground);
  let round = 0; const refs = [];
  renderer.debug.onNodeBuilderCreated = (nb) => refs.push({ round, w: new WeakRef(nb) });
  const rt = new THREE.RenderTarget(W, W, { type: THREE.UnsignedByteType });
  // three draws a shadow map at most once a frame (ShadowNode's _cameraFrameId), and its frames advance on rAF: each shot waits
  // for a new one, or a shot right after a fast readback (WebGPU's) reuses the last settings' map
  const nextFrame = async () => { const f = renderer.info.frame; while (renderer.info.frame === f) await new Promise(requestAnimationFrame); };
  const shot = async () => { await nextFrame(); renderer.setRenderTarget(rt); renderer.render(scene, camera); renderer.setRenderTarget(null); return Array.from(await renderer.readRenderTargetPixelsAsync(rt, 0, 0, W, W)); };
  // fresh: a page whose first shot is c's settings, so c drawn after a and b can be checked against a map of its own
  const depth = { reversed: renderer.reversedDepthBuffer, log: renderer.logarithmicDepthBuffer, backend: renderer.backend.isWebGPUBackend ? 'webgpu' : 'webgl' };
  if (FRESH) { light.shadow.camera.near = 0.5; light.distance = 7; const c = await shot(); return { arm: ARM, depth, gpuGone, pics: { c } }; }
  const pics = { a: await shot() };
  // the live dials lightrig moves (near, and far via distance): b clips nearly every shadow (the far boxes keep a faint
  // one: some lie past near 2.2 on the cube's axis), c keeps a real one at a short far
  light.shadow.camera.near = 2.2; light.distance = 3.4; pics.b = await shot();
  light.shadow.camera.near = 0.5; light.distance = 7; pics.c = await shot();
  // d: an unbounded light (distance 0) keeps the camera's own far, so ground past it is lit only through the range test
  light.distance = 0; light.shadow.camera.far = 4; light.shadow.camera.updateProjectionMatrix(); pics.d = await shot();
  light.shadow.camera.near = 0.05; light.distance = 20;
  // e: the bias moved after the materials were built (lightrig sets it once, but a filter that froze it would not show)
  light.shadow.bias = -0.05; pics.e = await shot(); light.shadow.bias = BIAS;
  if (!LEAK) return { arm: ARM, depth, gpuGone, pics };
  // receiveShadow is in the render object's cache key: off then on rebuilds every receiver (what was measured in the loft)
  phase = 'rounds or collect';   // the rounds run in one task: device.lost can fire only once collect() yields
  for (round = 1; round <= ROUNDS; round++) {
    for (const o of receivers) o.receiveShadow = false; renderer.render(scene, camera);
    for (const o of receivers) o.receiveShadow = true; renderer.render(scene, camera);
  }
  await collect();
  const stale = refs.filter((r) => r.round >= 1 && r.round < ROUNDS);
  return { arm: ARM, revision: THREE.REVISION, built: refs.length, alive: refs.filter((r) => r.w.deref()).length, stale: stale.length, staleAlive: stale.filter((r) => r.w.deref()).length,
    heapMB: Math.round(performance.memory.usedJSHeapSize / 1048576), depth, gpuGone, pics };
}
window.__probe = run().catch((e) => ({ error: String(e && e.stack || e) }));
</script></body></html>`;

const R = await raw3Page(PAGE, { args: ['--js-flags=--expose-gc'] });
const S = suite('point-shadow-leak');
const N = 8;   // boxes per page (the page's N)
const check = (n, ok, note) => S.check(n, ok, note);
// the leak arms on default depth, then stock and lean pixels only on each other depth path pointshadow.js copies
const BACKEND = process.platform === 'win32' ? 'webgpu' : 'webgl';
const RUNS = [['stock', 'default', 1], ['lean', 'default', 1], ['none', 'default', 1], ['stock', 'reversed', 0], ['lean', 'reversed', 0], ['stock', 'log', 0], ['lean', 'log', 0],
  ['fresh', 'default', 0], ['fresh', 'reversed', 0], ['fresh', 'log', 0]];
const by = {};
try {
  for (const [arm, depth, leak] of RUNS) {
    const r = await R.result(90_000, `arm=${arm === 'fresh' ? 'stock&fresh=c' : arm}&depth=${depth}&leak=${leak}&backend=${BACKEND}`);
    by[`${arm}/${depth}`] = r;
    if (r.error) break;
    if (leak) console.log(`  r${r.revision} ${arm.padEnd(5)} builders ${r.built}, alive ${r.alive}; of the stale rounds' ${r.stale} alive ${r.staleAlive}; heap ${r.heapMB} MB`);
  }
} finally { await R.close(); }
const err = Object.values(by).find((r) => r.error);
if (err) check('the page ran', false, err.error + (R.errors.length ? ` | ${R.errors.slice(0, 3).join(' | ')}` : ''));
else {
  const stock = by['stock/default'], lean = by['lean/default'], none = by['none/default'];
  const diff = (p, q) => p.reduce((m, v, i) => Math.max(m, Math.abs(v - q[i])), 0);
  check(`every page drew on the ${BACKEND} backend`, Object.values(by).every((r) => r.depth.backend === BACKEND), Object.values(by).map((r) => r.depth.backend));
  check('control: stock three pins builders (stale on r186, live on r187; the delete signal is mrdoob/three.js#35741 fixed, not this row)', stock.alive >= N, `${stock.alive} alive, ${stock.staleAlive} of ${stock.stale} stale`);
  check('lean: no stale builder stays alive', lean.stale > 0 && lean.staleAlive === 0, `${lean.staleAlive} of ${lean.stale}`);
  check('lean: no live builder is pinned either', lean.built > 0 && lean.alive === 0, `${lean.alive} of ${lean.built}`);
  check('…and there are shadows to compare (stock differs from no shadow at a and c, and near/far change it)', diff(stock.pics.a, none.pics.a) > 40 && diff(stock.pics.c, none.pics.c) > 40 && diff(stock.pics.a, stock.pics.b) > 40, [diff(stock.pics.a, none.pics.a), diff(stock.pics.c, none.pics.c), diff(stock.pics.a, stock.pics.b)]);
  for (const depth of ['default', 'reversed', 'log']) {
    const st = by[`stock/${depth}`], le = by[`lean/${depth}`], at = depth === 'default' ? '' : ` [${depth} depth]`;
    const same = (k) => diff(le.pics[k], st.pics[k]);
    const fresh = by[`fresh/${depth}`];
    if (depth !== 'default') check(`${depth} depth: the renderer took it (and the fresh page's), and its shadow moves with near/far and bias`, st.depth[depth] === true && fresh.depth[depth] === true && diff(st.pics.a, st.pics.b) > 40 && diff(st.pics.a, st.pics.e) > 40, [st.depth, fresh.depth, diff(st.pics.a, st.pics.b), diff(st.pics.a, st.pics.e)]);
    check(`each shot draws its own shadow map: c after a and b is c drawn first (a stale map shows)${at}`, diff(st.pics.c, fresh.pics.c) <= 2, diff(st.pics.c, fresh.pics.c));
    check(`lean draws the same shadow as stock (max channel difference ≤ 2)${at}`, same('a') <= 2, same('a'));
    check(`…and the same at near 2.2 / far 3.4 (nearly every shadow clipped)${at}`, same('b') <= 2, same('b'));
    check(`…and the same at near 0.5 / far 7 (a real shadow, so a frozen near or far shows)${at}`, same('c') <= 2, same('c'));
    check(`…and the same past a far plane that is not the light's range (the near/far range test shows)${at}`, same('d') <= 2, same('d'));
    check(`…and the same after the bias moves past the first render (a frozen bias shows)${at}`, same('e') <= 2 && diff(st.pics.a, st.pics.e) > 40, [same('e'), diff(st.pics.a, st.pics.e)]);
  }
  // one exact text is not a page error, and only once a page in this run saw its WebGPU device lost (#380 gates per
  // page; this gates per run). On windows-latest the device is destroyed on every leak page ("destroyed", and no
  // script calls destroy()): in probe variants with a frame between the flips it lands in rebuild round 3 or 4; the
  // shipped rounds run in one task, so the print can only say "rounds or collect". three's error scopes, popped with
  // no catch, then reject with this text. A real pipeline failure is three's own "Render pipeline creation failed"
  // console error, and still counts unless its own scope is the one dropped; the pixel rows cover the pipelines the
  // shots draw with.
  const DROPPED = 'Error: OperationError: Instance dropped in popErrorScope';
  const lost = Object.entries(by).filter(([, r]) => r.gpuGone).map(([k, r]) => `${k}: ${r.gpuGone.reason} "${r.gpuGone.message}" in ${r.gpuGone.phase}`);
  if (lost.length) console.log(`  device lost on ${lost.length} page(s): ${lost.join('; ')}`);
  const gpuGone = lost.length > 0;
  const pageErrs = R.errors.filter((e) => !(gpuGone && e === DROPPED));
  if (pageErrs.length < R.errors.length) console.log(`  dropped ${R.errors.length - pageErrs.length} × "${DROPPED}" (a page saw its GPU lost)`);
  check('no page errors', pageErrs.length === 0, { gpuGone, kept: [pageErrs.length, ...new Set(pageErrs)].slice(0, 4) });
}
S.done();
