// sky-degrade-test — the sky's fallback ladder (client/lib/sky/sky.js `degrade`): a build that fails on the light cache's
// storage texture is retried with the engine's light cache OFF (level 1), even at sky quality 'high', before giving up
// to three's SkyMesh (level 2) (333-cm bug b2). The REAL sky.js; its neighbours are sky-lifecycle-test.mjs's fakes.
//   BUN_RUNTIME_TRANSPILER_CACHE_PATH=0 bun test/client/sky-degrade-test.mjs
// Mutation (must go red): in buildSky set envKnobs.LCACHE from skyQuality() alone again.
import { fileURLToPath } from "node:url";
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { mock } from 'bun:test';
import { tryUntil } from '../gate/wait.ts';
import { suite } from "../gate/suite.ts";
import { fakeSkyEngine, fakeSkyApi } from '../stubs/sky-engine-fake.mjs';
import { BAKE_INTERCEPT } from '../../client/lib/sky/sky_bakelock.js';
GlobalRegistrator.register({ url: 'http://localhost/?world=t&name=p' });
const S = suite("sky-degrade");
const check = (n, ok, d) => S.check(n, ok, d);
const KNOBS = [], THROWS = [];
const THREE = await import('three');
const lib = (f) => fileURLToPath(new URL(`../../client/lib/${f}`, import.meta.url));

// ---- the bus, tee, the scene -------------------------------------------------------------------------------------
const handlers = new Map();
const bus = {
  on(ev, fn) { if (!handlers.has(ev)) handlers.set(ev, new Set()); handlers.get(ev).add(fn); return () => handlers.get(ev)?.delete(fn); },
  emit(ev, v) { for (const fn of [...(handlers.get(ev) ?? [])]) fn(v); },
};
const log = [];
const tee = (l) => log.push(String(l));
const reports = [];
const scene = new THREE.Scene(), hemi = new THREE.HemisphereLight(); scene.fog = new THREE.FogExp2(0, 0.01);
const renderer = {
  backend: { isWebGLBackend: true },
  xr: { isPresenting: false, enabled: false },
  domElement: { width: 800, height: 600 },
  getRenderTarget: () => null, setRenderTarget() {}, renderAsync: async () => {}, compileAsync: async () => {}, render() {},
};
const { REST } = await import('../../client/lib/render/rest.js');   // the real numbers, not a copy
mock.module(lib('core.js'), () => ({ THREE, TSL: {}, scene, renderer, camera: new THREE.PerspectiveCamera(),
  sun: new THREE.DirectionalLight(), hemi, restScene() {}, REST }));
mock.module(lib('base.js'), () => ({ bus, tee, teeNow: tee, report: (w, e) => reports.push(`${w}: ${e?.message ?? e}`),
  CONFIG: { params: new URLSearchParams('') } }));
mock.module(lib('boot.js'), () => ({ markPhase() {}, bootDone: () => true }));
mock.module(lib('render/loadwork.js'), () => ({ beginWork: () => ({ end() {} }) }));
mock.module(lib('render/framebudget.js'), () => ({ busy: () => false }));
mock.module(lib('render/lightrig.js'), () => ({ setDayness() {}, releaseForeignLights() {} }));
mock.module(lib('render/warmqueue.js'), () => ({ warm: async (_n, fn) => fn(), P_AMBIENT: 0 }));
mock.module(lib('terrain.js'), () => ({ rainSurfaceAt: () => null }));   // sky.js reads only the rain surface from terrain (main #254)
mock.module(lib('render/autohooks.js'), () => ({ claimUnowned: () => [], releaseHook() {}, autoHooks: [], ownHook: (fn) => fn }));

// ---- the interim gradient: a flag, announced as sky_interim does ---------------------------------------------------
let interim = false;
mock.module(lib('sky/sky_interim.js'), () => ({
  showInterimSky() { if (!interim) { interim = true; bus.emit('sky-interim', true); } },
  hideInterimSky() { if (interim) { interim = false; bus.emit('sky-interim', false); } },
  updateInterimSky() {}, interimSkyShown: () => interim, interimSkyObject: () => null,   // read only to hide the sky under water (main #254)
}));

// ---- sky_baked: the dome contract sky.js relies on ------------------------------------------------------------------
// hold: take the live domes out of the scene (true if it took them); release: put held ones back, under their parent;
// attach: the baked dome goes up and PARKS the live domes (out of the scene) — refused when `attachRefuses`;
// detach: the baked dome comes down and the parked/held domes go back (sky_baked.detachBakedDome's documented order).
const SB = { held: null, parked: null, baked: null, attachRefuses: false, attaches: [], gen: 1 };
const putBack = (list) => { for (const [d, p] of list ?? []) if (!d.parent) p.add(d); };
const takeOut = (api) => { const ds = api?._internals?.sky?.domes ?? []; const l = ds.filter((d) => d.parent).map((d) => [d, d.parent]); for (const [d, p] of l) p.remove(d); return l; };
mock.module(lib('sky/construct.js'), () => ({ showConstructSky() {}, hideConstructForWater() {}, constructSkyShown: () => false }));   // the sky of a world with none (sky.js clearSky)
mock.module(lib('sky/sky_baked.js'), () => ({
  paintEnvironment() {}, paintSkyEnvironment() {},   // sky.js clearSky: no sky at all (the construct)
  BAKE_INTERCEPT,   // the product's symbol (Symbol.for), as sky-lifecycle-test
  bakedDomeObject: () => null,   // read only to hide the sky under water (main #254)
  bandCuts: () => [0, 1], bandedBakeRender: async () => 1, bakeGeneration: () => SB.gen,
  holdLiveDomes(api) { if (SB.held || SB.parked) return false; const l = takeOut(api); if (!l.length) return false; SB.held = l; return true; },
  releaseLiveDomes() { putBack(SB.held); SB.held = null; },
  liveDomesHeld: () => !!SB.held,
  takeHeldDomes() { const l = (SB.held ?? []).map(([d]) => d); SB.held = null; return l; },
  attachBakedDome(api, opts) {
    if (SB.attachRefuses) return false;
    SB.parked = [...(SB.held ?? []), ...takeOut(api)]; SB.held = null;
    SB.baked = { api, opts }; SB.attaches.push({ tier: SB.tierAtAttach?.(), presenting: renderer.xr.isPresenting });
    return true;
  },
  detachBakedDome() { SB.baked = null; putBack(SB.parked); SB.parked = null; putBack(SB.held); SB.held = null; },
  updateBakedDome() {}, bakedActive: () => !!SB.baked, requestBake() {}, envTexture: () => null, adoptEnvironment() {},
  whenBakeReady: async () => {}, bakedRefreshing: () => false,
}));

// ---- the Skye module: makeSky + makeSkySystem: the sky suites' one fake engine (test/stubs/sky-engine-fake.mjs, held to
// the library's real engine by sky-engine-contract-test) with two domes
const BAKE = { builds: 0 };
function fakeSystem() {
  const domes = [new THREE.Mesh(), new THREE.Mesh()];
  for (const d of domes) scene.add(d);          // AT BIRTH, like the real system (sky.js's wrapper holds them)
  const sys = fakeSkyEngine(), engineDispose = sys.dispose;
  return Object.assign(sys, { domes, uniforms: {}, dispose() { for (const d of domes) d.removeFromParent(); engineDispose(); } });
}
// LIB: what the asset library lists under eidoverse/assets/sky and what fails to prime (the weather sounds live there, not in the engine)
const LIB = { sky: [], missing: [], primeCalls: 0, loadCalls: 0, fail404: false };
mock.module(lib('assets.js'), () => ({
  primeFiles: async (paths) => { LIB.primeCalls++; return paths.filter((p) => LIB.missing.includes(p)); },
  listLibrary: async (dir) => (dir.endsWith('/sky') ? LIB.sky.map((path) => ({ path })) : []),
  fetchBytes: async () => new Uint8Array(),
  async loadEidoModule(name) {
    LIB.loadCalls++;
    if (LIB.fail404) { const e = new Error(`module ${name}: 404`); e.status = 404; throw e; }
    globalThis.makeSkySystem = (args) => fakeSystem(args);   // through sky.js's setter, as sky_system's eval assigns it
    globalThis.makeSky = async (o = {}) => {
      BAKE.builds++; BAKE.audio = o.audio; KNOBS.push(globalThis.__ewEnv?.LCACHE ?? 'on');
      if (THROWS.length) throw new Error(THROWS.shift());
      const sys = await globalThis.makeSkySystem({ opts: {} });
      return { ...fakeSkyApi(sys, renderer), update() {}, transitionTo() {}, setWeather() {}, setTime() {}, setColors() {}, setClouds() {}, dispose() {} };
    };
  },
}));

localStorage.setItem('ew-sky-quality', 'high');
const sky = await import('../../client/lib/sky/sky.js');
const degraded = [];
bus.on('sky-degraded', (v) => degraded.push(v?.msg));
try {
  check('setup: sky quality is high (the light cache is on by choice)', sky.skyQuality() === 'high', sky.skyQuality());
  THROWS.push('Uniform "storageTexture" not implemented');
  await sky.applySky({ system: 'eidoverse', world: 'earth', clouds: 'cumulus', weather: 'clear', ts: 1 });
  await tryUntil('the second build', () => KNOBS.length >= 2 || undefined, { ms: 5000, step: 20 });
  check('setup: the first build ran with the light cache on, and failed on its storage texture', KNOBS[0] === 'on' && degraded.length >= 1, { KNOBS, degraded });
  check('b2 the retry builds without the light cache (level 1), as its message says', KNOBS[1] === '0', { KNOBS });
  check('…and that sky stands: not given up to SkyMesh', !sky.skyDegraded(), { KNOBS, reports });

  // #551 Step 2: deliberate built-in SkyMesh default, OMI_environment_sky gradient sky, and clean -extras 404 seam
  {
    const l0 = LIB.loadCalls, p0 = LIB.primeCalls, r0 = reports.length;
    await sky.applySky({ system: 'skymesh', hours: 10, ts: 2 });
    const hasMesh = scene.children.some((c) => c.name === 'SkyMesh');
    check('#551 SkyMesh runs directly with zero -extras fetches and skyDegraded() === false',
      sky.skyImpl() === 'skymesh' && hasMesh && LIB.loadCalls === l0 && LIB.primeCalls === p0 && reports.length === r0 && !sky.skyDegraded(),
      { impl: sky.skyImpl(), hasMesh, loads: LIB.loadCalls - l0, primes: LIB.primeCalls - p0, reports: reports.slice(r0) });

    const color = { stops: [{ at: 0, color: 0xff7ab8 }, { at: 1, color: 0x4a2a8a }], blend: 'linear', space: 'oklab' }, own = () => scene.children.find((c) => c.name === 'colour sky');
    const seen = async (a, ts) => { await sky.applySky({ system: 'skymesh', color, clouds: 'cumulus', ...a, ts }); return { fog: scene.fog.color.toArray(), hemi: hemi.color.toArray(), exposure: renderer.toneMappingExposure }; };
    const noon = await seen({ hours: 12 }, 3), night = await seen({ hours: 0 }, 3.1), green = await seen({ hours: 12, color: 0x00ff00 }, 3.2);
    sky.hideSkyForWater(true); const under = own()?.visible === false; sky.hideSkyForWater(false);
    const times = (a, b, k) => a.every((v, i) => Math.abs(v * k - b[i]) < 1e-3);
    check('the built-in sky in a world\'s own colour: a dome of ours in SkyMesh\'s place, the fog its horizon and the soft light its mean, both a twentieth at midnight with the exposure left alone; another colour repaints them; hidden under water',
      sky.skyImpl() === 'skymesh' && !!own() && !scene.children.some((c) => c.name === 'SkyMesh') && Math.abs(noon.fog[0] - 1) < 1e-3 && Math.abs(noon.fog[1] - 0.195) < 1e-3 && noon.hemi[2] > noon.hemi[1] && times(noon.fog, night.fog, 0.05) && times(noon.hemi, night.hemi, 0.05)
        && noon.exposure === 1 && night.exposure === 1 && green.fog[1] === 1 && green.fog[0] === 0 && under && own().visible && LIB.loadCalls === l0 && !sky.skyDegraded(), { noon, night, green, under });

    // Missing -extras (sky_worlds.js 404): checks sky_worlds.js once BEFORE primeFor, zero retries, zero reports, zero GPU-degraded flag
    LIB.fail404 = true;
    const l1 = LIB.loadCalls, p1 = LIB.primeCalls, d1 = degraded.length, r1 = reports.length;
    await sky.applySky({ hours: 14, clouds: 'clear', ts: 4 });
    const afterFirst = { loads: LIB.loadCalls - l1, primes: LIB.primeCalls - p1, degradedEv: degraded.length - d1, reports: reports.length - r1,
      impl: sky.skyImpl(), deg: sky.skyDegraded(), extras: sky.skyExtrasAvailable(), gradGone: !own() };
    await sky.applySky({ hours: 16, clouds: 'clear', ts: 5 });
    const loadsAfterSecond = LIB.loadCalls - l1;
    check('#551 absent -extras (404) takes the coloured dome down with its colour, switches cleanly to built-in SkyMesh once with zero primeFiles spray, zero reports, and skyDegraded() === false',
      afterFirst.loads === 1 && afterFirst.primes === 0 && afterFirst.degradedEv === 0 && afterFirst.reports === 0
        && afterFirst.impl === 'skymesh' && afterFirst.deg === false && afterFirst.extras === false && afterFirst.gradGone && loadsAfterSecond === 1,
      { afterFirst, loadsAfterSecond });
  }
} finally { S.done(); }
