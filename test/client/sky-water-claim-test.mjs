// sky-water-claim-test — while the sky builds, client/lib/sky/sky.js claimSkyAdditions takes ownership of every scene root
// added meanwhile that is not marked as the world's (userData.skyExempt and friends). The world's water sheet
// (client/lib/water.js applyWater) wore no mark, so water built during a sky build became the sky's: hideSkyForWater(true),
// run every frame under water, hid the sheet and its underside (a dive showed no surface above, 1 load in 2 in a real
// browser, 2026-11-23), and the sky's teardown removed the sheet from the scene and disposed it.
//
// The REAL sky.js and the REAL water.js; the sky's neighbours are test/stubs/sky-neighbours.mjs,
// with one hook: the fake makeSky runs MID_BUILD's next step before it returns, which is where a
// terrain verb's applyWater lands when it arrives during the build. water.js's own neighbours (terrain's field,
// watervolumes' dry mask, the world-change hook) are stubs.
//
// The class, not only the water: the claim is a diff of the scene's roots around the build, so ANY world root added
// meanwhile with no mark is taken the same way. The second half builds a building (the REAL realize/structure.js, its
// neighbours stubbed) and a plain unmarked root during the build, and the fake makeSky adds one object of its own
// through the scene it was HANDED (as the library's weather does with its rain): the sky must own exactly what its
// builder added, and nothing the world added.
//   BUN_RUNTIME_TRANSPILER_CACHE_PATH=0 bun test/client/sky-water-claim-test.mjs
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { mock } from 'bun:test';
import { suite } from "../gate/suite.ts";
import { skyNeighbours, twoDomeEngine, lib } from '../stubs/sky-neighbours.mjs';
GlobalRegistrator.register({ url: 'http://localhost/?world=t&name=p' });
const S = suite("sky-water-claim");
const check = (n, ok, d) => S.check(n, ok, d);
const KNOBS = [], THROWS = [], MID_BUILD = [];
const THREE = await import('three/webgpu');   // water.js's MeshStandardNodeMaterial is in the WebGPU build only
const TSL = await import('three/tsl'), { float } = TSL;

const { reports, scene } = skyNeighbours({ THREE, TSL, mocks: { 'terrain.js': { setWaterField() {} } } });   // water.js publishes its field

// ---- the Skye module: makeSky + makeSkySystem ----
const BAKE = { fail: 0, gate: null, runs: [], builds: 0 }, fakeSystem = () => twoDomeEngine(THREE, scene, BAKE);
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
mock.module(lib('realize/water-volumes.js'), () => ({ dryAt: () => float(0) }));   // no dry pockets

// ---- realize/structure.js's neighbours: no colliders, no anchors, the built-in palette -----------------------------
const entities = new Map();
mock.module(lib('world.js'), () => ({ entities }));
mock.module(lib('render/materials.js'), () => ({ prepareObject() {} }));
mock.module(lib('colliders.js'), () => ({ fitStructureBoxes: () => 0, removeStructureBoxes() {}, removeCollider() {}, fitCollider() {} }));
mock.module(lib('defs.js'), () => ({ defsRegistry: async () => ({}) }));
mock.module(lib('realize/models.js'), () => ({ applyHidden() {}, ownedByRoot: () => false }));
mock.module(lib('realize/models-field.js'), () => ({ collisionOwnedElsewhere: () => false, offIn: () => false, hiddenIn: () => false }));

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

  // a dive: water-volumes.js calls this every frame while the camera is below a surface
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
