// point-shadow-leak — client/lib/render/pointshadow.js frees the NodeBuilders that three r186's point-shadow filter pins.
//
// THE LEAK (three r186, src/nodes/lighting/PointShadowNode.js pointShadowFilter): every build of a material that receives
// a point light's shadow makes `uniform('float').onRenderUpdate(() => shadow.camera.near)` (and far). The arrow shares
// the Fn's closure scope, which holds `builder`; the uniforms sit in the shared renderGroup bind group, which r186 caches
// in NodeBuilder.js's module-level _bindingGroupsCache (keyed by a RenderContext that never dies) and never evicts. So
// every builder that ever built a receiving material stays alive with its node graph: about 0.8 GB per rebuild in the
// loft. The two-line fix is to read near/far through reference(); pointshadow.js is that, as a PointShadowNode subclass.
//
// Real three r186 on SwiftShader (WebGL backend), one arm per page load (the cache is module-global):
//   stock  three's own PointShadowNode    → stale builders stay alive (the CONTROL: if it goes red, three fixed the
//                                            leak and pointshadow.js can be deleted)
//   lean   leanPointShadow                → none stay alive
//   and the shadow it draws is the same picture as stock's, at two near/far settings, and differs from no shadow at all.
//
// Run: bun test/client/point-shadow-leak-test.mjs   (~40 s)
import { raw3Page, RAW3_IMPORTMAP } from '../harness/probe-harness.mjs';
import { suite } from '../gate/suite.ts';

const PAGE = `<!doctype html><html><body>${RAW3_IMPORTMAP}
<script type="module">
import * as THREE from 'three';
import * as TSL from 'three/tsl';
import { leanPointShadow } from './lib/render/pointshadow.js';
const Q = new URLSearchParams(location.search), ARM = Q.get('arm'), N = 8, ROUNDS = 4, W = 48;
const nextTask = () => new Promise((go) => { const c = new MessageChannel(); c.port1.onmessage = () => go(); c.port2.postMessage(0); });   // a task boundary, not a timed wait
async function collect() { for (let i = 0; i < 3; i++) { gc(); await nextTask(); } }   // a WeakRef holds through the job that made it
async function run() {
  const renderer = new THREE.WebGPURenderer({ canvas: document.createElement('canvas'), forceWebGL: true, antialias: false });
  renderer.setSize(W, W); renderer.shadowMap.enabled = true; await renderer.init();
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(70, 1, 0.1, 50); camera.position.set(0, 7, 0.01); camera.lookAt(0, 0, 0);
  const light = new THREE.PointLight(0xffffff, 60, 20, 1.2); light.position.set(0.6, 3, 0); light.castShadow = ARM !== 'none';
  light.shadow.mapSize.set(128, 128); light.shadow.camera.near = 0.05;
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
  const shot = async () => { renderer.setRenderTarget(rt); renderer.render(scene, camera); renderer.setRenderTarget(null); return Array.from(await renderer.readRenderTargetPixelsAsync(rt, 0, 0, W, W)); };
  const pics = { a: await shot() };
  light.shadow.camera.near = 2.2; light.distance = 3.4;   // the live dials lightrig moves (near, and far via distance)
  pics.b = await shot();
  light.shadow.camera.near = 0.05; light.distance = 20;
  // receiveShadow is in the render object's cache key: off then on rebuilds every receiver (as a lightrig slot change does)
  for (round = 1; round <= ROUNDS; round++) {
    for (const o of receivers) o.receiveShadow = false; renderer.render(scene, camera);
    for (const o of receivers) o.receiveShadow = true; renderer.render(scene, camera);
  }
  await collect();
  const stale = refs.filter((r) => r.round >= 1 && r.round < ROUNDS);
  return { arm: ARM, built: refs.length, stale: stale.length, staleAlive: stale.filter((r) => r.w.deref()).length,
    heapMB: Math.round(performance.memory.usedJSHeapSize / 1048576), pics };
}
window.__probe = run().catch((e) => ({ error: String(e && e.stack || e) }));
</script></body></html>`;

const R = await raw3Page(PAGE, { args: ['--js-flags=--expose-gc'] });
const S = suite('point-shadow-leak');
const check = (n, ok, note) => S.check(n, ok, note);
let by = {};
try {
  for (const arm of ['stock', 'lean', 'none']) {
    const r = await R.result(90_000, `arm=${arm}`);
    by[arm] = r;
    if (r.error) break;
    console.log(`  ${arm.padEnd(5)} builders ${r.built}, of the stale rounds' ${r.stale} alive ${r.staleAlive}, heap ${r.heapMB} MB`);
  }
} finally { await R.close(); }
const err = Object.values(by).find((r) => r.error);
if (err) check('the page ran', false, err.error + (R.errors.length ? ` | ${R.errors.slice(0, 3).join(' | ')}` : ''));
else {
  const { stock, lean, none } = by;
  const diff = (p, q) => p.reduce((m, v, i) => Math.max(m, Math.abs(v - q[i])), 0);
  check('control: stock r186 PointShadowNode pins the stale builders (red here = three fixed it: delete pointshadow.js)', stock.stale > 0 && stock.staleAlive >= stock.stale / 4, `${stock.staleAlive} of ${stock.stale}`);
  check('lean: no stale builder stays alive', lean.stale > 0 && lean.staleAlive === 0, `${lean.staleAlive} of ${lean.stale}`);
  check('lean draws the same shadow as stock (max channel difference ≤ 2)', diff(lean.pics.a, stock.pics.a) <= 2, diff(lean.pics.a, stock.pics.a));
  check('…and the same after near and far move', diff(lean.pics.b, stock.pics.b) <= 2, diff(lean.pics.b, stock.pics.b));
  check('…and there is a shadow to compare (stock differs from no shadow, and near/far change it)', diff(stock.pics.a, none.pics.a) > 40 && diff(stock.pics.a, stock.pics.b) > 40, [diff(stock.pics.a, none.pics.a), diff(stock.pics.a, stock.pics.b)]);
  const pageErrs = R.errors.filter((e) => !/popErrorScope|GPU stall|WebGL/.test(e));
  check('no page errors', pageErrs.length === 0, pageErrs.slice(0, 3));
}
S.done();
