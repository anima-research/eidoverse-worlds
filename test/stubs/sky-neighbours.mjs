// What client/lib/sky/sky.js stands among, for the suites that run the real one: the bus, the scene, the renderer, the page's
// gradient, and sky_baked's dome contract. A suite calls skyNeighbours() before it imports sky.js, and brings its own asset
// library and sky engine (test/stubs/sky-engine-fake.mjs, or its own).
import { fileURLToPath } from 'node:url';
import { mock } from 'bun:test';
import { BAKE_INTERCEPT } from '../../client/lib/sky/sky-bake-lock.js';   // the product's symbol (Symbol.for), so the bake lock really installs sky.js's interceptor
import { REST } from '../../client/lib/render/scene-defaults.js';   // the real numbers, not a copy

export const lib = (f) => fileURLToPath(new URL(`../../client/lib/${f}`, import.meta.url));

/** `mocks`: what a suite puts in place of, or beside, a neighbour's exports: { 'terrain.js': {...}, … }. */
export function skyNeighbours({ THREE, TSL = {}, renderer = {}, mocks = {} }) {
  const handlers = new Map();
  const bus = {
    on(ev, fn) { if (!handlers.has(ev)) handlers.set(ev, new Set()); handlers.get(ev).add(fn); return () => handlers.get(ev)?.delete(fn); },
    emit(ev, v) { for (const fn of [...(handlers.get(ev) ?? [])]) fn(v); },
  };
  const log = [], reports = [], tee = (l) => log.push(String(l)), scene = new THREE.Scene();
  const gpu = { backend: { isWebGLBackend: true }, xr: { isPresenting: false, enabled: false }, domElement: { width: 800, height: 600 },
    getRenderTarget: () => null, setRenderTarget() {}, renderAsync: async () => {}, compileAsync: async () => {}, render() {}, ...renderer };
  const stand = (file, exports) => mock.module(lib(file), () => ({ ...exports, ...mocks[file] }));
  stand('core.js', { THREE, TSL, scene, renderer: gpu, camera: new THREE.PerspectiveCamera(), sun: new THREE.DirectionalLight(), hemi: new THREE.HemisphereLight(), restScene() {}, REST });
  stand('base.js', { bus, tee, teeNow: tee, report: (w, e) => reports.push(`${w}: ${e?.message ?? e}`), CONFIG: { params: new URLSearchParams('') } });
  stand('boot.js', { markPhase() {}, bootDone: () => true });
  stand('render/load-work.js', { beginWork: () => ({ end() {} }) });
  stand('render/frame-budget.js', { busy: () => false });
  stand('render/light-rig.js', { setDayness() {}, releaseForeignLights() {} });
  stand('render/warm-queue.js', { warm: async (_n, fn) => fn(), asIf: (_o, _as, f) => f(), P_AMBIENT: 0 });
  stand('render/shader-prewarm.js', { alsoReady() {} });   // all water.js uses of it
  stand('terrain.js', { rainSurfaceAt: () => null });   // all sky.js reads of terrain
  stand('render/auto-hooks.js', { claimUnowned: () => [], releaseHook() {}, autoHooks: [], ownHook: (fn) => fn });
  stand('sky/default-sky.js', { showConstructSky() {}, hideConstructForWater() {}, constructSkyShown: () => false });   // the sky of a world with none

  // the interim gradient: a flag, announced as sky_interim does
  const interim = { shown: false, set(on) { if (interim.shown !== on) { interim.shown = on; bus.emit('sky-interim', on); } } };
  stand('sky/sky-interim.js', { showInterimSky: () => interim.set(true), hideInterimSky: () => interim.set(false), updateInterimSky() {}, interimSkyShown: () => interim.shown, interimSkyObject: () => null });

  // hold: take the live domes out of the scene (true if it took them); release: put held ones back, under their parent;
  // attach: the baked dome goes up and PARKS the live domes (out of the scene) — refused when `attachRefuses`;
  // detach: the baked dome comes down and the parked/held domes go back (sky_baked.detachBakedDome's documented order).
  const SB = { held: null, parked: null, baked: null, attachRefuses: false, attaches: [], gen: 1 };
  const putBack = (list) => { for (const [d, p] of list ?? []) if (!d.parent) p.add(d); };
  const takeOut = (api) => { const ds = api?._internals?.sky?.domes ?? []; const l = ds.filter((d) => d.parent).map((d) => [d, d.parent]); for (const [d, p] of l) p.remove(d); return l; };
  stand('sky/sky-baked.js', {
    BAKE_INTERCEPT, paintEnvironment() {}, paintSkyEnvironment() {}, bakedDomeObject: () => null,
    bandCuts: () => [0, 1], bandedBakeRender: async () => 1, bakeGeneration: () => SB.gen,
    holdLiveDomes(api) { if (SB.held || SB.parked) return false; const l = takeOut(api); if (!l.length) return false; SB.held = l; return true; },
    releaseLiveDomes() { putBack(SB.held); SB.held = null; },
    liveDomesHeld: () => !!SB.held,
    takeHeldDomes() { const l = (SB.held ?? []).map(([d]) => d); SB.held = null; return l; },
    attachBakedDome(api, opts) {
      if (SB.attachRefuses) return false;
      SB.parked = [...(SB.held ?? []), ...takeOut(api)]; SB.held = null;
      SB.baked = { api, opts }; SB.attaches.push({ tier: SB.tierAtAttach?.(), presenting: gpu.xr.isPresenting });
      return true;
    },
    detachBakedDome() { SB.baked = null; putBack(SB.parked); SB.parked = null; putBack(SB.held); SB.held = null; },
    updateBakedDome() {}, bakedActive: () => !!SB.baked, requestBake() {}, envTexture: () => null, adoptEnvironment() {},
    whenBakeReady: async () => {}, bakedRefreshing: () => false,
  });
  return { bus, log, reports, scene, renderer: gpu, interim, SB };
}

/** A sky engine of two domes that are in the scene from birth, as the real one's are. BAKE.fail: the next N bakes throw;
 *  BAKE.gate: a promise every bake waits on. */
export function twoDomeEngine(THREE, scene, BAKE) {
  const domes = [new THREE.Mesh(), new THREE.Mesh()];
  for (const d of domes) scene.add(d);
  return { domes, uniforms: {}, setClouds() {}, dispose() { for (const d of domes) d.removeFromParent(); }, _envTarget: {}, _envFbNode: {}, _envBake: null,
    async bakeEnv(o = {}) {
      const run = { w: o.width ?? null, ok: null }; BAKE.runs.push(run);
      if (BAKE.gate) await BAKE.gate;
      if (BAKE.fail > 0) { BAKE.fail--; run.ok = false; throw new Error('fake bake failure'); }
      run.ok = true;
    } };
}
