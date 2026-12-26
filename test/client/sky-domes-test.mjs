// sky-domes-test — the REAL client/lib/sky/sky-baked.js live-dome hold and cadence bakes, and the REAL sky-interim.js
// gradient, the neighbours sky-lifecycle-test fakes. Only their own neighbours are fakes: core.js (a real three scene and camera, a
// renderer that is never drawn with), base.js (a recording bus), warm-queue.js and frame-budget.js.
//
// The cadence bake (owner 09-27: VR sky 'banding'): a bake is drawn in strips across many frames, and each strip used to
// march the clouds at its own frame's time, so strip edges were seams. Every strip must draw at the sky time and sun the
// cycle began with, one strip per frame. A clear→cloudy graph refresh bakes through sky_baked's own interceptor and the
// real bandedBakeRender at one sky time and sun too; the off tier (noClouds) never refreshes into a cloud branch.
// Mutations (must go red): renderBand draws without atSkySnapshot(cycleSnap, …); the cadence draws every strip in one
// frame; maybeRefreshGraph ignores cfg.noClouds; the refresh interceptor calls bandedBakeRender without `sys`;
// bandedBakeRender draws without atSkySnapshot(pinSnap, …).
//
//   bun test/client/sky-domes-test.mjs
import { fileURLToPath } from 'node:url';
import { mock } from 'bun:test';
import { suite } from '../gate/suite.ts';
import { until } from '../gate/wait.ts';
import { fakeSkyEngine } from '../stubs/sky-engine-fake.mjs';
import { serializeBakes } from '../../client/lib/sky/sky-bake-lock.js';

const S = suite('sky-domes');
const check = (n, ok, d) => S.check(n, ok, d);
const THREE = await import('three/webgpu');   // core.js's THREE: the node materials the baked dome is built from
const TSL = await import('three/tsl');
const lib = (f) => fileURLToPath(new URL(`../../client/lib/${f}`, import.meta.url));

const events = [];
const bus = { on: () => () => {}, emit: (ev, v) => events.push([ev, v]) };
const scene = new THREE.Scene();
// a renderer that is never drawn with: it records which target each render went to (the cadence bake rows read it)
let bound = null, readAtDraw = () => null; const draws = [];
const renderer = { autoClear: true, getRenderTarget: () => bound, setRenderTarget(t) { bound = t; }, render(sc) { draws.push({ target: bound, sc, at: readAtDraw() }); },
  renderAsync: async (sc) => { draws.push({ target: bound, sc, at: readAtDraw(), whole: true }); }, compileAsync: async () => {} };
const camera = new THREE.PerspectiveCamera();
mock.module(lib('core.js'), () => ({ THREE, TSL, scene, renderer, camera }));
mock.module(lib('base.js'), () => ({ bus, tee() {}, CONFIG: { params: new URLSearchParams('') } }));
mock.module(lib('render/warm-queue.js'), () => ({ warm: async (_n, fn) => fn(), asIf: (_o, _as, f) => f(), P_AMBIENT: 0 }));
mock.module(lib('render/frame-budget.js'), () => ({ ask: () => true, spent() {}, turn() {} }));

const sb = await import('../../client/lib/sky/sky-baked.js');
const si = await import('../../client/lib/sky/sky-interim.js');

console.log('In a headset, sky_baked.js hides the live cloud domes until the baked sky is ready.');
{
  const parent = new THREE.Group(); scene.add(parent);
  const other = new THREE.Group(); scene.add(other);
  const domes = [new THREE.Mesh(), new THREE.Mesh()];
  parent.add(domes[0]); other.add(domes[1]);
  const api = { _internals: { sky: { domes } } };
  const home = () => domes[0].parent === parent && domes[1].parent === other;

  const held = sb.holdLiveDomes(api);
  check('A hold removes every live cloud dome from the scene', held === true && domes.every((d) => !d.parent) && sb.liveDomesHeld(),
    { held, parents: domes.map((d) => d.parent?.uuid ?? null), flag: sb.liveDomesHeld() });
  check('Holding the cloud domes again has no further effect', sb.holdLiveDomes(api) === false && domes.every((d) => !d.parent));
  sb.releaseLiveDomes();
  check('A release puts each cloud dome back under its old parent object', home() && !sb.liveDomesHeld(),
    { parents: domes.map((d) => d.parent === parent ? 'parent' : d.parent === other ? 'other' : d.parent?.type ?? null) });
  sb.releaseLiveDomes();
  check('After a second release, each cloud dome is still in the scene only once', parent.children.length === 1 && other.children.length === 1,
    { parent: parent.children.length, other: other.children.length });

  sb.holdLiveDomes(api); sb.detachBakedDome();
  check('Tearing down the sky returns any held cloud domes, so the teardown can dispose of them', home() && !sb.liveDomesHeld());

  sb.holdLiveDomes(api);
  const taken = sb.takeHeldDomes();
  check('Taking the held cloud domes returns them without adding them to the scene', taken.length === 2 && domes.every((d) => taken.includes(d))
    && domes.every((d) => !d.parent) && !sb.liveDomesHeld(), { taken: taken.length, distinct: new Set(taken).size });
  parent.add(domes[0]); other.add(domes[1]);

  parent.remove(domes[0]); other.remove(domes[1]);
  check('When no live cloud dome is in the scene, there is nothing to hold, and the hold does nothing', sb.holdLiveDomes(api) === false && !sb.liveDomesHeld());
  parent.removeFromParent(); other.removeFromParent();
}

console.log('A cadence bake draws every strip at the sky time and sun its cycle began with, while the live ones move.');
{
  // the engine (the sky suites' fake, test/stubs/sky-engine-fake.mjs) after its first full bake: an env target, a bake graph
  const W = 256, H = 128;
  const uniforms = { time: { value: 100 }, sunDir: { value: new THREE.Vector3(0.3, 0.8, 0.1) } };
  const domes = [new THREE.Mesh(), new THREE.Mesh()]; for (const d of domes) scene.add(d);
  const s = Object.assign(fakeSkyEngine({ preset: 'clear' }), { domes, uniforms });
  s.enableReflections(); await s.bakeEnv(renderer, { width: W, height: H, cloudPasses: 8 });
  const A = s._envTarget, bakeMat = s._envBake.scene.children[0].material;
  const attached = sb.attachBakedDome({ _internals: { sky: s } }, { intervalMs: 1000, passTexelBudget: 16000 });
  await sb.whenBakeReady();   // the bake pipeline's warm (a stub) settles: the dome leaves 'warming'
  // a strip: a render into a W-wide target (the back one: B, then A, in turn) of a scene whose quads carry the bake material;
  // a cycle is a run of strips on consecutive frames (the cycles are a fade of 2.5 s or more apart)
  const strips = []; let seen = draws.length, cycle = -1, lastF = -9;
  const record = (f) => { for (; seen < draws.length; seen++) { const d = draws[seen];
    if (d.target?.width === W && !d.whole && d.sc?.children?.some((m) => m.material === bakeMat)) {
      if (f > lastF + 1) cycle++; lastF = f;
      strips.push({ cycle, f, into: d.target === A ? 'A' : 'B', ...d.at }); } } };
  // what each strip's draw saw (read at the draw, inside any snapshot the bake put in place)
  readAtDraw = () => ({ t: uniforms.time.value.toFixed(4), sun: `${uniforms.sunDir.value.x.toFixed(5)},${uniforms.sunDir.value.y.toFixed(5)}` });
  let now = performance.now() + 2000;   // past the first cadence: the first bake starts at once
  for (let f = 0; f < 800 && cycle < 2; f++) {   // until a third cycle starts: two whole cycles recorded
    sb.updateBakedDome(now); record(f);
    uniforms.time.value += 0.5; uniforms.sunDir.value.x += 0.001;   // the day runs fast: every frame moves the live sky
    now += 16;
  }
  const done = strips.filter((x) => x.cycle < 2);
  const byCycle = new Map(); for (const x of done) { if (!byCycle.has(x.cycle)) byCycle.set(x.cycle, []); byCycle.get(x.cycle).push(x); }
  const cycles = [...byCycle.values()].map((l) => ({ strips: l.length, frames: new Set(l.map((x) => x.f)).size, times: new Set(l.map((x) => x.t)).size, suns: new Set(l.map((x) => x.sun)).size, t: l[0].t, into: [...new Set(l.map((x) => x.into))].join() }));
  check('(setup) the baked dome attached and its cadence drew two bakes in several strips, the first into B, the next into A',
    attached === true && cycles.length === 2 && cycles.every((c) => c.strips >= 4) && cycles.map((c) => c.into).join(' ') === 'B A', { attached, cycles });
  check('…one strip per frame (a cycle spread across frames, so one time across strips is not one frame\'s time)', cycles.length === 2 && cycles.every((c) => c.frames === c.strips), cycles);
  check('Every strip of a cadence bake is drawn at one sky time and one sun position, with the day running fast', cycles.length === 2 && cycles.every((c) => c.times === 1 && c.suns === 1), cycles);
  check('…and the next cycle takes the sky as it is at its own start (the snapshot is per cycle, not frozen)', cycles.length === 2 && cycles[0].t !== cycles[1].t, cycles.map((c) => c.t));
  readAtDraw = () => null; sb.detachBakedDome(); for (const d of domes) d.removeFromParent();
}

console.log('A clear→cloudy graph refresh bakes its strips at one sky time and sun; the off tier (noClouds) never refreshes into a cloud branch.');
{
  // the engine (the sky suites' fake) after a cloudless first bake, behind the real bake lock (sky-bake-lock.js serializeBakes, as sky.js installs it):
  // the lock installs the BAKE_INTERCEPT sky-baked.js's refresh hands it
  const W = 256, H = 128;
  const uniforms = { time: { value: 100 }, sunDir: { value: new THREE.Vector3(0.3, 0.8, 0.1) } };
  globalThis.requestAnimationFrame = (cb) => setTimeout(() => { uniforms.time.value += 0.5; uniforms.sunDir.value.x += 0.001; cb(performance.now()); }, 0);
  readAtDraw = () => ({ t: `${uniforms.time.value.toFixed(4)}|${uniforms.sunDir.value.x.toFixed(5)}` });
  const run = async (noClouds) => {
    const domes = [new THREE.Mesh(), new THREE.Mesh()]; for (const d of domes) scene.add(d);
    const s = Object.assign(fakeSkyEngine({ preset: 'cumulus' }), { domes, uniforms });
    s.enableReflections(); await s.bakeEnv(renderer, { width: W, height: H, cloudPasses: 8, includeClouds: false });
    const A = s._envTarget, engineBake = s.bakeEnv, bakes = [];
    s.bakeEnv = (r, o) => { bakes.push(o); return engineBake(r, o); };
    serializeBakes(s);
    const d0 = draws.length;
    const attached = sb.attachBakedDome({ _internals: { sky: s } }, { intervalMs: 1000, passTexelBudget: 16000, noClouds });
    await until('the bake pipeline is warm (idle)', () => globalThis.__skyRefresh.stats().state === 'idle');
    let now = performance.now() + 2000;
    for (let f = 0; f < 40 && !sb.bakedRefreshing(); f++) { sb.updateBakedDome(now); now += 16; }
    if (sb.bakedRefreshing()) await until('the graph refresh finishes', () => !sb.bakedRefreshing());
    const mat = bakes.length ? s._envBake.scene.children[0].material : null;
    const strips = draws.slice(d0).filter((d) => mat && d.target === A && !d.whole && d.sc?.children?.some((m) => m.material === mat));
    const out = { attached, refreshes: bakes.length, pinned: sb.bakedCloudsPinned(), strips: strips.length, times: [...new Set(strips.map((d) => d.at?.t))] };
    sb.detachBakedDome(); for (const d of domes) d.removeFromParent();
    return out;
  };
  let cloudy, off;
  try { cloudy = await run(false); off = await run(true); } finally { delete globalThis.requestAnimationFrame; readAtDraw = () => null; }
  check('(setup) under cumulus a baked tier refreshes its clear graph into a cloud branch, banded through its interceptor',
    cloudy.attached && cloudy.refreshes === 1 && cloudy.pinned && cloudy.strips >= 4, cloudy);
  check('…and every strip of the refresh is drawn at the sky time and sun the refresh began with, while the live ones move', cloudy.times.length === 1 && cloudy.times[0] === '100.0000|0.30000' && uniforms.time.value > 100, cloudy);
  check('off tier under cumulus (noClouds): no graph refresh, the bake keeps no cloud branch', off.attached && off.refreshes === 0 && !off.pinned, off);
}

console.log('The stand-in gradient sky in sky_interim.js announces when it shows and hides.');
{
  const told = () => events.filter(([ev]) => ev === 'sky-interim').map(([, v]) => v);
  events.length = 0;
  si.hideInterimSky();
  check('Hiding the gradient before it was ever shown sends no event', told().length === 0, told());
  const zen = new THREE.Vector3(0.1, 0.2, 0.6), hor = new THREE.Vector3(0.7, 0.7, 0.8);
  si.showInterimSky({ zenith: { value: zen }, horizon: { value: hor } });
  const mesh = si.interimSkyObject();
  check('Showing the gradient adds it to the scene and sends the event true', si.interimSkyShown() && mesh?.parent === scene
    && JSON.stringify(told()) === '[true]', told());
  { // painted in the sky system's own colours (not black, not a flat default): the zenith at the top, the horizon at the equator
    const pos = mesh.geometry.attributes.position, col = mesh.geometry.attributes.color;
    const at = (want) => { let best = 0; for (let i = 1; i < pos.count; i++) if (Math.abs(pos.getY(i) - want) < Math.abs(pos.getY(best) - want)) best = i; return [col.getX(best), col.getY(best), col.getZ(best)].map((v) => +v.toFixed(3)); };
    const top = at(14000), eq = at(0);
    check('The gradient is painted in the sky\'s own colours: its zenith at the top, its horizon at the equator',
      JSON.stringify(top) === JSON.stringify(zen.toArray().map((v) => +v.toFixed(3))) && JSON.stringify(eq) === JSON.stringify(hor.toArray().map((v) => +v.toFixed(3))), { top, eq });
  }
  si.showInterimSky({ zenith: { value: zen }, horizon: { value: hor } });
  check('Showing the gradient again sends no second event', JSON.stringify(told()) === '[true]', told());
  si.hideInterimSky();
  check('Hiding the gradient removes it from the scene and sends the event false', !si.interimSkyShown() && !mesh.parent && JSON.stringify(told()) === '[true,false]', told());
  si.hideInterimSky();
  check('Hiding the gradient again sends no second event', JSON.stringify(told()) === '[true,false]', told());
}

// The baked dome centres on the camera's WORLD position (moved from boot-check 12-06, from camera-world-probe before it): in XR
// the camera is a child of the rig (xr.js rig.add(camera)), so camera.position is the head's offset inside the rig.
// Mutation: updateBakedDome reading camera.position -> red.
console.log('The baked sky dome follows the camera in a rig.');
{
  const A = new THREE.RenderTarget(64, 32), bakeScene = new THREE.Scene(); bakeScene.add(new THREE.Mesh(new THREE.PlaneGeometry(2, 2), new THREE.MeshBasicNodeMaterial()));
  const live = new THREE.Mesh(new THREE.SphereGeometry(15000, 8, 4)); scene.add(live);
  const api = { _internals: { sky: { domes: [live], _envTarget: A, _envBake: { scene: bakeScene, camera: new THREE.OrthographicCamera(), key: 'k|c0' }, uniforms: {} } } };
  let attached = false, err = null;
  try { attached = sb.attachBakedDome(api, { noClouds: true }); } catch (e) { err = String(e); }
  check('Setup: a baked dome attaches over the fake sky', attached === true && sb.bakedActive(), err ?? { attached });
  if (attached) {
    const rig = new THREE.Group(); rig.position.set(200, 0, -300); scene.add(rig);
    rig.add(camera); camera.position.set(0, 1.6, 0); rig.updateMatrixWorld(true);
    sb.updateBakedDome();
    const at = sb.bakedDomeObject().position;
    check('A camera parented 360 m out in a rig: the dome centres on its world XZ (200, -300), not the rig-local head', Math.abs(at.x - 200) < 1e-6 && Math.abs(at.z + 300) < 1e-6, [at.x, at.z]);
    rig.remove(camera); scene.remove(rig); camera.position.set(0, 0, 0); sb.detachBakedDome();
  }
}

// Both domes draw on the far plane (sky-far.js), so ground nearer than the far plane covers them whatever their radius: the
// vertex shader three builds for each writes a clip position whose z is its w (0 under a reversed depth buffer).
// Mutation: drop either dome's `vertexNode = atFarPlane` -> red.
console.log('Both sky domes draw on the far plane.');
{
  const A = new THREE.RenderTarget(64, 32), bakeScene = new THREE.Scene(); bakeScene.add(new THREE.Mesh(new THREE.PlaneGeometry(2, 2), new THREE.MeshBasicNodeMaterial()));
  const live = new THREE.Mesh(new THREE.SphereGeometry(3200, 8, 4)); scene.add(live);
  sb.attachBakedDome({ _internals: { sky: { domes: [live], _envTarget: A, _envBake: { scene: bakeScene, camera: new THREE.OrthographicCamera(), key: 'k|c0' }, uniforms: {} } } }, { noClouds: true });
  si.showInterimSky({ zenith: { value: new THREE.Vector3() }, horizon: { value: new THREE.Vector3() } });
  const clipZ = (mesh, reversedDepthBuffer) => {   // the z of the clip position the built vertex shader writes, in terms of its w
    const r = Object.assign(new THREE.WebGPURenderer({ canvas: {}, reversedDepthBuffer }), { hasFeature: () => false });   // never initialised: no GPU here
    const b = new THREE.WGSLNodeBuilder(mesh, r);
    b.camera = camera; b.scene = scene; b.build();
    const v = /builtinClipSpace = (\w+);/.exec(b.vertexShader)?.[1];
    const m = v && new RegExp(`${v} = vec4<f32>\\( (\\w+)\\.xy, ([\\w.]+), (\\w+)\\.w \\);`).exec(b.vertexShader);
    return !m ? 'not z=f(w)' : m[2] === `${m[1]}.w` ? 'w' : m[2];
  };
  const got = { baked: [clipZ(sb.bakedDomeObject(), false), clipZ(sb.bakedDomeObject(), true)], interim: [clipZ(si.interimSkyObject(), false), clipZ(si.interimSkyObject(), true)] };
  check('The baked dome and the interim gradient both write z = w (z = 0 with a reversed depth buffer): the far plane',
    JSON.stringify(got) === JSON.stringify({ baked: ['w', '0.0'], interim: ['w', '0.0'] }), got);
  si.hideInterimSky(); sb.detachBakedDome(); live.removeFromParent();
}

S.done();
