// sky-water-claim-test — while the sky builds, client/lib/sky/sky.js claimSkyAdditions takes ownership of every scene root
// added meanwhile that is not marked as the world's (userData.skyExempt and friends). The world's water sheet
// (client/lib/water.js applyWater) wore no mark, so water built during a sky build became the sky's: hideSkyForWater(true),
// run every frame under water, hid the sheet and its underside (a dive showed no surface above, 1 load in 2 in a real
// browser, 2026-11-23), and the sky's teardown removed the sheet from the scene and disposed it.
//
// The REAL sky.js and the REAL water.js; the sky's neighbours are sky-lifecycle-test.mjs's fakes (copied, as
// sky-degrade-test does), with one hook: the fake makeSky runs MID_BUILD's next step before it returns, which is where a
// terrain verb's applyWater lands when it arrives during the build. water.js's own neighbours (terrain's field,
// watervolumes' dry mask, the world-change hook) are stubs.
//
// The class, not only the water: the claim is a diff of the scene's roots around the build, so ANY world root added
// meanwhile with no mark is taken the same way. The second half builds a building (the REAL realize/structure.js, its
// neighbours stubbed) and a plain unmarked root during the build, and the fake makeSky adds one object of its own
// through the scene it was HANDED (as the library's weather does with its rain): the sky must own exactly what its
// builder added, and nothing the world added.
//   BUN_RUNTIME_TRANSPILER_CACHE_PATH=0 bun test/client/sky-water-claim-test.mjs
import { fileURLToPath } from "node:url";
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { mock } from 'bun:test';
import { suite } from "../gate/suite.ts";
GlobalRegistrator.register({ url: 'http://localhost/?world=t&name=p' });
const S = suite("sky-water-claim");
const check = (n, ok, d) => S.check(n, ok, d);
const KNOBS = [], THROWS = [], MID_BUILD = [];
const THREE = await import('three/webgpu');   // water.js's MeshStandardNodeMaterial is in the WebGPU build only
const TSL = await import('three/tsl'), { float } = TSL;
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
const scene = new THREE.Scene();
const renderer = {
  backend: { isWebGLBackend: true },
  xr: { isPresenting: false, enabled: false },
  domElement: { width: 800, height: 600 },
  getRenderTarget: () => null, setRenderTarget() {}, renderAsync: async () => {}, compileAsync: async () => {}, render() {},
};
const { REST } = await import('../../client/lib/render/rest.js');
mock.module(lib('core.js'), () => ({ THREE, TSL, scene, renderer, camera: new THREE.PerspectiveCamera(),
  sun: new THREE.DirectionalLight(), hemi: new THREE.HemisphereLight(), restScene() {}, REST }));
mock.module(lib('base.js'), () => ({ bus, tee, teeNow: tee, report: (w, e) => reports.push(`${w}: ${e?.message ?? e}`),
  CONFIG: { params: new URLSearchParams('') } }));
mock.module(lib('boot.js'), () => ({ markPhase() {}, bootDone: () => true }));
mock.module(lib('render/loadwork.js'), () => ({ beginWork: () => ({ end() {} }) }));
mock.module(lib('render/framebudget.js'), () => ({ busy: () => false }));
mock.module(lib('render/lightrig.js'), () => ({ setDayness() {}, releaseForeignLights() {} }));
mock.module(lib('render/warmqueue.js'), () => ({ warm: async (_n, fn) => fn(), P_AMBIENT: 0 }));
mock.module(lib('terrain.js'), () => ({ rainSurfaceAt: () => null, setWaterField() {} }));   // sky.js reads the rain surface, water.js publishes its field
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
mock.module(lib('sky/sky_baked.js'), () => ({
  BAKE_INTERCEPT: Symbol('bake-intercept'), paintEnvironment() {}, paintSkyEnvironment() {},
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

// ---- the Skye module: makeSky + makeSkySystem, two domes, a controllable bake -----------------------------------
// BAKE.fail: the next N bakes throw. BAKE.gate: a promise every bake waits on (a slow bake, to act during it).
const BAKE = { fail: 0, gate: null, runs: [], builds: 0 };
function fakeSystem() {
  const domes = [new THREE.Mesh(), new THREE.Mesh()];
  for (const d of domes) scene.add(d);          // AT BIRTH, like the real system (sky.js's wrapper holds them)
  const sys = {
    domes, uniforms: {}, setClouds() {}, dispose() { for (const d of domes) d.removeFromParent(); },
    _envTarget: {}, _envFbNode: {}, _envBake: null,
    async bakeEnv(o = {}) {
      const run = { w: o.width ?? null, ok: null }; BAKE.runs.push(run);
      if (BAKE.gate) await BAKE.gate;
      if (BAKE.fail > 0) { BAKE.fail--; run.ok = false; throw new Error('fake bake failure'); }
      run.ok = true;
    },
  };
  return sys;
}
// LIB: what the asset library lists under eidoverse/assets/sky and what fails to prime (the weather sounds live there, not in the engine)
const LIB = { sky: [], missing: [] };
mock.module(lib('assets.js'), () => ({
  primeFiles: async (paths) => paths.filter((p) => LIB.missing.includes(p)), listLibrary: async (dir) => (dir.endsWith('/sky') ? LIB.sky.map((path) => ({ path })) : []), fetchBytes: async () => new Uint8Array(),
  async loadEidoModule() {
    globalThis.makeSkySystem = (args) => fakeSystem(args);   // through sky.js's setter, as sky_system's eval assigns it
    globalThis.makeSky = async (o = {}) => {
      BAKE.builds++; BAKE.audio = o.audio; KNOBS.push(globalThis.__ewEnv?.LCACHE ?? 'on');
      if (THROWS.length) throw new Error(THROWS.shift());
      await MID_BUILD.shift()?.();   // something the world adds while this build is in flight
      const sys = await globalThis.makeSkySystem({ scene: o.scene, opts: {} });
      // the builder's own non-dome object (the library's weather adds its rain like this), through the scene it was handed
      const rain = new THREE.Mesh(new THREE.BufferGeometry(), new THREE.MeshBasicMaterial()); rain.name = 'fake-rain';
      o.scene.add(rain); BAKE.rain = rain;
      return { _internals: { sky: sys }, bakeEnv: (o) => sys.bakeEnv(o), enableReflections() {}, update() {},
        transitionTo() {}, setWeather() {}, setTime() {}, setColors() {}, setClouds() {}, dispose() {} };
    };
  },
}));

// ---- water.js's neighbours ---------------------------------------------------------------------------------------
const worldHooks = [], state = { st: { entities: {} } };
const worldEvent = (ev) => { for (const fn of worldHooks) fn(ev); };
mock.module(lib('state.js'), () => ({ state, onWorldChange(fn) { worldHooks.push(fn); } }));
mock.module(lib('realize/watervolumes.js'), () => ({ dryAt: () => float(0) }));   // no dry pockets

// ---- realize/structure.js's neighbours: no colliders, no anchors, the built-in palette -----------------------------
const entities = new Map();
mock.module(lib('world.js'), () => ({ entities }));
mock.module(lib('render/materials.js'), () => ({ prepareObject() {} }));
mock.module(lib('colliders.js'), () => ({ fitStructureBoxes: () => 0, removeStructureBoxes() {}, removeCollider() {}, fitCollider() {} }));
mock.module(lib('defs.js'), () => ({ defsRegistry: async () => ({}) }));
mock.module(lib('realize/models.js'), () => ({ applyHidden() {} }));
mock.module(lib('realize/models_field.js'), () => ({ collisionOwnedElsewhere: () => false, offIn: () => false, hiddenIn: () => false }));

localStorage.setItem('ew-cloud-quality', 'medium');
const sky = await import('../../client/lib/sky/sky.js');
const water = await import('../../client/lib/water.js');
const LAKE = { size: 40, water: { level: 0 } };
const lakeFloor = () => -3;   // the whole square under 3 m of water
const sheetOf = () => scene.children.find((c) => c.name === 'water') ?? null;
try {
  MID_BUILD.push(() => water.applyWater(LAKE, lakeFloor));
  await sky.applySky({ system: 'eidoverse', world: 'earth', clouds: 'cumulus', weather: 'clear', ts: 1 });
  const sheet = sheetOf(), under = sheet?.children.find((c) => c.name === 'water-underside');
  const owned = sky.skyOwnedObjects();
  check('setup: the sky built once, and the water was built while it was in flight', BAKE.builds === 1 && MID_BUILD.length === 0 && !!sheet && !!under, { builds: BAKE.builds, sheet: !!sheet });
  check('setup: the build claimed its own additions (its two domes)', owned.length >= 2, owned.map((o) => o.name || o.type));
  check('the sky does not own the water sheet', !owned.includes(sheet), owned.map((o) => o.name || o.type));
  check('…nor its underside', !owned.includes(under));

  // a dive: watervolumes.js calls this every frame while the camera is below a surface
  under.visible = true;   // showUnderside, eye under the level
  sky.hideSkyForWater(true);
  check('under water, the sheet is still drawn', sheet.visible === true);
  check('…and so is its underside (the surface a swimmer looks up at)', under.visible === true && sheet.visible === true);
  sky.hideSkyForWater(false);

  // the sky's teardown (here: the world's sky verb asks for three's SkyMesh) removes and disposes what the sky owns
  let disposed = false;
  sheet.geometry.addEventListener('dispose', () => { disposed = true; });
  await sky.applySky({ system: 'skymesh', clouds: 'cumulus', weather: 'clear', ts: 2 }).catch(() => {});
  check('a sky teardown leaves the sheet in the scene', sheet.parent === scene, { parent: sheet.parent?.type ?? null });
  check('…with its geometry not disposed', disposed === false);

  // ---- the class: a building and a plain unmarked root, both added while the NEXT build is in flight ---------------
  const { initStructureRealizer } = await import('../../client/lib/realize/structure.js');
  initStructureRealizer();
  const HOUSE = { levels: [{ y: 0, tiles: [[0, 0], [1, 0]], walls: [[0, 0, 0], [0, 1, 0]], apertures: [[0, 0, 0, 'door']] }] };
  const rootsBefore = new Set(scene.children);
  const fence = new THREE.Group(); fence.name = 'unmarked-world-root';   // edge.js's fence, the XR rig, a draw batch: no mark
  fence.add(new THREE.Mesh(new THREE.BufferGeometry(), new THREE.MeshBasicMaterial()));
  MID_BUILD.push(() => {
    state.st.entities.house = { pos: [5, 0, 5], structure: HOUSE };
    worldEvent({ type: 'hydrated' });   // structure.js reconcileStructures → realize → scene.add(group)
    scene.add(fence);
  });
  await sky.applySky({ system: 'eidoverse', world: 'earth', clouds: 'cumulus', weather: 'clear', ts: 3 });
  const house = scene.children.find((c) => !rootsBefore.has(c) && c !== fence && c !== BAKE.rain && c.isGroup) ?? null;
  const owned2 = sky.skyOwnedObjects(), names = () => owned2.map((o) => o.name || o.type);
  check('setup: a second build ran, and the building and the root were added while it was in flight',
    BAKE.builds === 2 && MID_BUILD.length === 0 && !!house && house.children.length > 0 && fence.parent === scene && reports.length === 0,
    { builds: BAKE.builds, house: !!house, reports });
  check('the sky owns what its builder added through the scene it was handed', owned2.includes(BAKE.rain), names());
  check('the sky does not own the building', !!house && !owned2.includes(house), names());
  check('…nor the unmarked root', !owned2.includes(fence), names());

  sky.hideSkyForWater(true);
  check('under water, the building is still drawn', house?.visible === true);
  check('…and the unmarked root', fence.visible === true);
  check('…and the sky\'s own object is hidden', BAKE.rain.visible === false);
  sky.hideSkyForWater(false);
  check('back above, the sky\'s own object shows again', BAKE.rain.visible === true);

  const gone = { house: false, fence: false, rain: false }, rain2 = BAKE.rain;
  house?.traverse((n) => n.geometry?.addEventListener('dispose', () => { gone.house = true; }));
  fence.children[0].geometry.addEventListener('dispose', () => { gone.fence = true; });
  rain2.geometry.addEventListener('dispose', () => { gone.rain = true; });
  await sky.applySky({ system: 'skymesh', clouds: 'cumulus', weather: 'clear', ts: 4 }).catch(() => {});
  check('a sky teardown leaves the building in the scene, undisposed', house?.parent === scene && !gone.house, { parent: house?.parent?.type ?? null, disposed: gone.house });
  check('…and the unmarked root', fence.parent === scene && !gone.fence, { parent: fence.parent?.type ?? null, disposed: gone.fence });
  check('…and takes the sky\'s own object out and disposes it', rain2.parent === null && gone.rain, { parent: rain2.parent?.type ?? null, disposed: gone.rain });
} catch (e) { check('the test ran to the end', false, String(e?.stack ?? e).slice(0, 600)); }
finally { S.done(); }
