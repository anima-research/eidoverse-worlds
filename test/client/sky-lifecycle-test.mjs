// sky-lifecycle-test — the REAL client/lib/sky/sky.js state machine (the VR cap, the headset holds, the tier queued while
// the sky arrives, the failed bake's one retry, the held changes applied at exit), driven headless.
//
// Why not a browser probe: headless Chromium can't compile the cloud programs (they exhaust a 7 GB machine), so every
// real-sky probe either skips the cloudy tiers or never reaches them. The state machine doesn't need them. Here sky.js
// runs as shipped; only its NEIGHBOURS are fakes: the renderer, sky_baked.js (dome hold/park/attach), the Skye module
// loader (a fake makeSky/makeSkySystem with two domes), the interim gradient, the boot/loading gates. The pure pieces
// it composes run for real: sky_swapchain (one swap at a time, latest wins), sky_bakelock (one bake at a time, the
// post-bake step inside the lock), shared/forecast.
//
// "The live march is visible in the headset" is measured the way a person would see it: a FRAME is sampled between
// tasks (after every product timer, never mid-function), and a bad one is presenting, a live dome in the scene, and no
// baked dome attached. Synchronous hold/release flips inside one task are never a frame.
//
// The product's timers run on a virtual clock (setTimeout, clearTimeout and performance.now): elapse(ms) fires each
// timer due by then in order, with a real task between each so its promise chains run, so the cap's 4 s wait, the 1 s
// settle and the failed bake's 10 s retry keep their order on any runner. A sky call the test awaits is driven the same
// way, timer by timer, until it settles.
//
// Also here (once whole-client browser probes): kept bake graphs and the VR cap's prebuild (case 8), world first and
// sky last (case 9), the boot bake through sky.js's interceptor (case 10). They rest on the fake engine's bake, which
// sky-engine-contract-test holds to the library's real engine. The real strips: sky-banded-bake-test;
// the real dome hold: sky-domes-test. Not covered: the prebuild under the splash; anything visual.
// Mutations (each must go red, sky.js): listed in #451's body.
//
//   bun test/client/sky-lifecycle-test.mjs
import { fileURLToPath } from "node:url";
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { mock } from 'bun:test';
import { suite } from "../gate/suite.ts";
import { virtualTimers } from "../gate/vtimers.ts";
import { pause } from "../gate/wait.ts";
import { BAKE_INTERCEPT } from '../../client/lib/sky/sky_bakelock.js';
import { fakeSkyEngine, fakeSkyApi } from '../stubs/sky-engine-fake.mjs';
GlobalRegistrator.register({ url: 'http://localhost/?world=t&name=p' });

const vt = virtualTimers({ name: 'sky-lifecycle' });
vt.install();
let sample = () => {};
vt.onStep(() => sample());
const elapse = (_why, ms) => vt.elapse(ms);
const runUntil = (pred) => vt.runUntil(pred);
const drive = (p) => vt.drive(p, 'A sky call');

const S = suite("sky-lifecycle");
const check = (n, ok, d) => S.check(n, ok, d);

const THREE = await import('three');
const lib = (f) => fileURLToPath(new URL(`../../client/lib/${f}`, import.meta.url));

// ---- the bus, tee, the scene -------------------------------------------------------------------------------------
const handlers = new Map();
const bus = {
  on(ev, fn) { if (!handlers.has(ev)) handlers.set(ev, new Set()); handlers.get(ev).add(fn); return () => handlers.get(ev)?.delete(fn); },
  emit(ev, v) { for (const fn of [...(handlers.get(ev) ?? [])]) fn(v); },
};
const capTold = [];
bus.on('cloud-cap', (v) => capTold.push(v));
const CAPPED = JSON.stringify([{ from: 'high', to: 'medium' }, null]);
const log = [];
const tee = (l) => log.push(String(l));
const reports = [];
const scene = new THREE.Scene();
// GPU: every compile and draw the fake renderer is asked for, with the target bound at the time (in order)
const GPU = [];
let bound = null;
const renderer = {
  backend: { isWebGLBackend: true },
  xr: { isPresenting: false, enabled: false },
  domElement: { width: 800, height: 600 },
  getRenderTarget: () => bound, setRenderTarget(t) { bound = t; }, render() {},
  renderAsync: async (sc) => { GPU.push({ op: 'draw', sc, into: bound }); },
  // a compile records the target bound when it is asked for, and again once the caller's synchronous code has run (held)
  compileAsync: async (sc) => { const e = { op: 'compile', sc, into: bound }; GPU.push(e); await null; e.held = bound; },
};
const RA0 = renderer.renderAsync;   // the renderer's own renderAsync: anything else at a bake is an interceptor
const { REST } = await import('../../client/lib/render/rest.js');   // the real numbers, not a copy
mock.module(lib('core.js'), () => ({ THREE, TSL: {}, scene, renderer, camera: new THREE.PerspectiveCamera(),
  sun: new THREE.DirectionalLight(), hemi: new THREE.HemisphereLight(), restScene() {}, REST }));
mock.module(lib('base.js'), () => ({ bus, tee, teeNow: tee, report: (w, e) => reports.push(`${w}: ${e?.message ?? e}`),
  CONFIG: { params: new URLSearchParams('') } }));
mock.module(lib('boot.js'), () => ({ markPhase() {}, bootDone: () => true }));
mock.module(lib('render/loadwork.js'), () => ({ beginWork: () => ({ end() {} }) }));
const LOAD = { busy: false };   // is the world still loading (framebudget's busy: sky.js worldSettled waits on it)
mock.module(lib('render/framebudget.js'), () => ({ busy: () => LOAD.busy }));
mock.module(lib('render/lightrig.js'), () => ({ setDayness() {}, releaseForeignLights() {} }));
mock.module(lib('render/warmqueue.js'), () => ({ warm: async (_n, fn) => fn(), P_AMBIENT: 0 }));
const rainSurfaceAt = () => null;   // sky.js reads only the rain surface from terrain (main #254); RAIN rows: it reaches the weather
mock.module(lib('terrain.js'), () => ({ rainSurfaceAt }));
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
// bandCuts: one band unless a case asks for more (then the boot bake bands); bandedBakeRender records its options
const BANDS = { cuts: [0, 1], calls: [] };
const putBack = (list) => { for (const [d, p] of list ?? []) if (!d.parent) p.add(d); };
const takeOut = (api) => { const ds = api?._internals?.sky?.domes ?? []; const l = ds.filter((d) => d.parent).map((d) => [d, d.parent]); for (const [d, p] of l) p.remove(d); return l; };
const CON = { shown: false, shows: 0 };
mock.module(lib('sky/construct.js'), () => ({ showConstructSky(on) { CON.shown = !!on; if (on) CON.shows++; }, hideConstructForWater() {}, constructSkyShown: () => CON.shown }));   // the sky of a world with none (sky.js clearSky)
mock.module(lib('sky/sky_baked.js'), () => ({
  paintEnvironment() {}, paintSkyEnvironment() {},   // sky.js clearSky: no sky at all (the construct)
  BAKE_INTERCEPT,   // the product's symbol (Symbol.for), so the bake lock really installs sky.js's interceptor
  bakedDomeObject: () => null,   // read only to hide the sky under water (main #254)
  bandCuts: () => BANDS.cuts, bandedBakeRender: async (...a) => { BANDS.calls.push(a[4]); return BANDS.cuts.length - 1; }, bakeGeneration: () => SB.gen,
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
// The engine is the sky suites' one fake (test/stubs/sky-engine-fake.mjs), held to the library's real engine by
// sky-engine-contract-test. Here it gets two domes and a small disc, and its bake is watched: BAKE.freed holds the keys
// of graphs really disposed, BAKE.freedTargets the widths of targets disposed, and a run's `into` is the target bound
// when the renderer drew its graph (GPU).
const BAKE = { fail: 0, gate: null, runs: [], builds: 0, freed: [], freedTargets: [] };
function fakeSystem({ scene } = {}) {   // the scene sky.js handed the builder: what goes in through it is the sky's
  const domes = [new THREE.Mesh(new THREE.SphereGeometry()), new THREE.Mesh(new THREE.SphereGeometry())];
  for (const d of domes) scene.add(d);          // AT BIRTH, like the real system (sky.js's wrapper holds them)
  const disc = new THREE.Mesh(new THREE.CircleGeometry()); scene.add(disc);   // a small part of the sky that is not a dome
  const sys = fakeSkyEngine({ onFreeGraph: (k) => BAKE.freed.push(k), onFreeTarget: (t) => BAKE.freedTargets.push(t.width) });
  const engineDispose = sys.dispose, engineBake = sys.bakeEnv;
  Object.assign(sys, {
    domes, uniforms: {},
    dispose() { for (const d of domes) d.removeFromParent(); disc.removeFromParent(); engineDispose(); },
    async bakeEnv(r, o = {}) {
      const run = { w: o.width ?? null, includeClouds: o.includeClouds, ok: null, fbAtStart: sys._envFbNode?.value }; BAKE.runs.push(run);
      if (BAKE.gate) await BAKE.gate;
      if (BAKE.fail > 0) { BAKE.fail--; run.ok = false; throw new Error('fake bake failure'); }
      run.intercepted = renderer.renderAsync !== RA0;
      const g0 = GPU.length;
      await engineBake(r, o);
      const graph = sys._envBake.scene;
      run.gpu = GPU.slice(g0).filter((e) => e.sc === graph).map((e) => e.op).join(' ');   // e.g. 'compile draw' (precompiled)
      const compile = GPU.slice(g0).find((e) => e.op === 'compile' && e.sc === graph);
      run.compileInto = compile?.into ?? null; run.compileHeld = compile?.held ?? null;
      run.into = GPU.slice(g0).find((e) => e.op === 'draw' && e.sc === graph)?.into ?? null;
      run.ok = true;
    },
  });
  return sys;
}
// LIB: what the asset library lists under eidoverse/assets/sky and what fails to prime (the weather sounds live there, not in the engine)
const LIB = { sky: [], missing: [] };
mock.module(lib('assets.js'), () => ({
  primeFiles: async (paths) => paths.filter((p) => LIB.missing.includes(p)), listLibrary: async (dir) => (dir.endsWith('/sky') ? LIB.sky.map((path) => ({ path })) : []), fetchBytes: async () => new Uint8Array(),
  async loadEidoModule() {
    await pause('a module load takes frames: the rebuild\'s gap the gradient must cover (virtual time)', 50);
    globalThis.makeSkySystem = (args) => fakeSystem(args);   // through sky.js's setter, as sky_system's eval assigns it
    globalThis.makeSky = async (o = {}) => {
      BAKE.builds++; BAKE.audio = o.audio; BAKE.ground = o.groundHeightAt;
      if (SB.noGradientAtBirth) { SB.noGradientAtBirth = false; if (interim) { interim = false; bus.emit('sky-interim', false); } }   // as at first boot: no teardown's gradient
      const sys = await globalThis.makeSkySystem({ scene: o.scene, opts: {} });
      SB.atBirth = { held: !!SB.held, interim };   // before the build's next await lets a frame run
      return { ...fakeSkyApi(sys, renderer), update() {}, transitionTo() {}, setWeather() {}, setTime() {}, setColors() {}, setClouds() {}, dispose() {},
        invalidateGround() { BAKE.regrounds = (BAKE.regrounds ?? 0) + 1; } };
    };
  },
}));

const refusals = [];
globalThis.__syncGate = { responders: refusals };
const skyModule = await import('../../client/lib/sky/sky.js');
const { settings } = await import('../../client/lib/settings.js');
const sky = new Proxy(skyModule, { get(m, k) {
  const v = m[k];
  if (typeof v !== 'function') return v;
  return (...a) => { const r = v(...a); return r instanceof Promise ? { then: (ok, no) => drive(r).then(ok, no) } : r; };
} });
SB.tierAtAttach = () => sky.getCloudQuality();

// ---- the frame sampler: what a person in the headset would SEE ----------------------------------------------------
let frames = [], session = 0;
const domes = () => sky.skyForProbe().sys?.domes ?? [];
const startFrames = () => {
  frames = [];
  sample = () => frames.push({ xr: renderer.xr.isPresenting, session, live: domes().some((d) => d.parent), baked: !!SB.baked, tier: sky.getCloudQuality(), interim, born: !!SB.atBirth });
};
const stopFrames = () => { sample = () => {}; };
const liveInHeadset = () => frames.filter((f) => f.xr && f.live && !f.baked);
const enter = () => { session++; renderer.xr.isPresenting = true; bus.emit('xr:state', true); };
const leave = () => { renderer.xr.isPresenting = false; bus.emit('xr:state', false); };
const curtain = () => bus.emit('xr:curtain-shown');
const settle = () => elapse("finishSky's 1 s settle, swaps, bakes", 3000);
const bakesSince = (i) => BAKE.runs.slice(i);
let T = 0;
const ARGS = { system: 'eidoverse', world: 'earth', clouds: 'cumulus', weather: 'clear' };
async function freshSky(quality) {
  // a new sky build at `quality` (a rebuild through setCloudQuality would carry today's state; a clean module per case
  // isn't possible, so each case starts by flipping off → quality, which rebuilds, and waits for the sky to arrive)
  if (renderer.xr.isPresenting) leave();
  BAKE.fail = 0; BAKE.gate = null; SB.attachRefuses = false;
  await sky.applySky({ ...ARGS, ts: ++T });
  await sky.setCloudQuality('off');
  await settle();
  await sky.setCloudQuality(quality);
  await settle();
}

try {
  await sky.applySky({ ...ARGS, ts: ++T });
  await settle();
  check('(setup) the real sky arrives on the fake system: medium, baked dome attached, no gradient',
    sky.getCloudQuality() === 'medium' && !!SB.baked && !interim && !sky.skyBusy(), { q: sky.getCloudQuality(), baked: !!SB.baked, interim, log: log.slice(-4) });
  // the rain's ground (ported from rain-splash-probe, 12-06; where it lands is support-test's R rows)
  check('RAIN1 the weather is handed terrain.js rainSurfaceAt as its groundHeightAt (sky.js makeSky)', BAKE.ground === rainSurfaceAt, typeof BAKE.ground);
  { const n = BAKE.regrounds ?? 0; bus.emit('ground-changed');
    check('RAIN2 ground-changed re-bakes the splash ground (sky.js: invalidateGround)', (BAKE.regrounds ?? 0) === n + 1, { before: n, after: BAKE.regrounds }); }

  // ---- 1. ENTRY WHILE `high` IS PENDING -----------------------------------------------------------------------------
  // high chosen on the desktop while the sky is still arriving is only PENDING at entry. The cap takes it: the session
  // runs medium (baked), the live march never shows in the headset, and the choice still reads high.
  {
    await freshSky('low');
    await sky.setCloudQuality('off'); await settle();          // arrive fresh: an off → low rebuild, caught mid-arrival
    SB.atBirth = null; const b1 = BAKE.builds;
    const p = sky.setCloudQuality('low');                       // rebuild starts; the sky is ARRIVING (gradient up)
    await runUntil(() => SB.atBirth);                           // the new system is born (after its module load), domes held
    const arriving = { born: BAKE.builds === b1 + 1 && !!sky.skyForProbe().sys?.domes, interim, held: !!SB.held, baked: !!SB.baked };
    await sky.setCloudQuality('high');                          // queued: pendingTier = high
    startFrames();
    capTold.length = 0;
    enter();
    const cap = sky.cloudCap(), choice = sky.getCloudChoice();
    curtain();
    await p; await settle();
    stopFrames();
    check('pending high at entry: (setup) the new sky was born, its live domes held and the gradient up, not yet baked, when high was chosen',
      arriving.born && arriving.interim && arriving.held && !arriving.baked, { arriving, log: log.slice(-6) });
    check('…the cap takes the PENDING choice: capped high → medium, the choice still reads high',
      cap?.from === 'high' && cap?.to === 'medium' && choice === 'high', { cap, choice });
    check('…the session runs medium, baked', sky.getCloudQuality() === 'medium' && !!SB.baked, { q: sky.getCloudQuality(), baked: !!SB.baked });
    check('…and the live march is never on screen in the headset (no frame: presenting + live dome + no baked dome)',
      liveInHeadset().length === 0 && frames.some((f) => f.xr), { bad: liveInHeadset().slice(0, 3), n: frames.length });
    leave(); await settle();
    check('…exit restores the choice: high (the live tier)', sky.getCloudQuality() === 'high' && !sky.cloudCap(), sky.getCloudQuality());
    check('In case 1, the sky panel is told once when the headset\'s cloud cap starts, and once when it ends', JSON.stringify(capTold) === CAPPED, capTold);
  }

  // ---- 2. QUICK EXIT / RE-ENTRY DURING THE CAP -----------------------------------------------------------------------
  {
    await freshSky('high');
    // (a) exit before the cap's deferred flip fires: the first session's timer must not apply later
    enter(); leave();
    await elapse("past the 4 s fallback timer", 6000);                                          // past the 4 s fallback timer
    check('quick exit: the first session\'s cap timer never applies (desktop stays high)',
      sky.getCloudQuality() === 'high' && !sky.cloudCap(), { q: sky.getCloudQuality(), cap: sky.cloudCap() });
    // (a2) exit and re-enter INSIDE the first timer's window, no curtain yet: at the moment the FIRST session's 4 s timer
    //      would fire, the second session must still be waiting on its own curtain (review 10b L1: the old timer applied
    //      the cap early, its bake taking the GPU before the headset's first frames)
    enter(); await elapse("the product's timers run", 2500); leave(); enter();
    await elapse("4.5 s after the FIRST entry, 2 s after the second", 2000);                                          // 4.5 s after the FIRST entry, 2 s after the second
    const early = sky.getCloudQuality();
    await elapse("the second session's own fallback timer", 3000); await settle();                          // the second session's own fallback timer
    const own = sky.getCloudQuality();
    check('re-entry inside the first timer\'s window: the stale timer doesn\'t flip the cap early', early === 'high', early);
    check('…the second session\'s own timer does (medium)', own === 'medium' && !!sky.cloudCap(), own);
    leave(); await settle();
    // (b) exit and re-enter DURING the cap's bake: the stale bake doesn't attach on the desktop, and the second session
    //     ends capped, baked, with the live march never shown
    const r0 = BAKE.runs.length;
    let open; BAKE.gate = new Promise((r) => { open = r; });
    startFrames();
    enter(); curtain();
    const first = session;
    const bakingInFirst = await runUntil(() => bakesSince(r0).length > 0);
    leave(); await elapse("the product's timers run", 300);
    enter(); curtain(); await elapse("the product's timers run", 300);
    open(); BAKE.gate = null;
    await settle();
    stopFrames();
    check('re-entry during the cap bake: (setup) the first session\'s cap bake was running at exit', bakingInFirst, bakesSince(r0));
    check('…the second session ends capped: medium, baked, choice high',
      sky.getCloudQuality() === 'medium' && !!SB.baked && sky.cloudCap()?.from === 'high' && sky.getCloudChoice() === 'high',
      { q: sky.getCloudQuality(), baked: !!SB.baked, cap: sky.cloudCap() });
    const seen = [first, first + 1].map((n) => frames.filter((f) => f.xr && f.session === n).length);
    check('Frames were sampled while the headset was in use, in both sessions', seen.every((n) => n > 0), { seen });
    check('…and the live march is never on screen in either session', liveInHeadset().length === 0, liveInHeadset().slice(0, 3));
    leave(); await settle();
    check('…exit restores high once', sky.getCloudQuality() === 'high' && !sky.cloudCap(), sky.getCloudQuality());
  }

  // ---- 3. A FAILED BAKE -----------------------------------------------------------------------------------------------
  {
    await freshSky('medium');
    // (a) one failure: the live clouds stay, exactly one retry, which succeeds and attaches
    const r0 = BAKE.runs.length, a0 = SB.attaches.length;
    BAKE.fail = 1;
    const flip = sky.setCloudQuality('low');                    // medium → low: a baked → baked swap, a new bake
    check('Setup for the failed bake: the first bake ran and failed', await runUntil(() => bakesSince(r0)[0]?.ok === false), bakesSince(r0));
    const afterFail = { live: domes().some((d) => d.parent), baked: !!SB.baked, runs: bakesSince(r0).map((r) => r.ok) };
    await flip; await elapse("past the 10 s retry", 15000); await settle();              // past the 10 s retry
    const runs = bakesSince(r0).map((r) => r.ok);
    check('failed bake: no dome attaches over the undrawn target; the live clouds are on screen instead',
      afterFail.runs[0] === false && !afterFail.baked && afterFail.live, afterFail);
    check('…exactly one retry, 10 s later, and it attaches', JSON.stringify(runs) === '[false,true]' && SB.attaches.length === a0 + 1 && !!SB.baked,
      { runs, attaches: SB.attaches.length - a0 });
    // (b) two failures: the retry fails too, and nothing further runs
    await sky.setCloudQuality('medium'); await settle();
    const r1 = BAKE.runs.length, a1 = SB.attaches.length;
    BAKE.fail = 2;
    await sky.setCloudQuality('low');
    await elapse("the product's timers run", 30000); await settle();
    const runs2 = bakesSince(r1).map((r) => r.ok);
    check('two failures: exactly one retry (two bakes, not three), no dome attached, the live clouds stay',
      JSON.stringify(runs2) === '[false,false]' && SB.attaches.length === a1 && !SB.baked && domes().some((d) => d.parent),
      { runs2, attached: SB.attaches.length - a1 });
    // (c) in the headset: a failed bake releases the held march (a costly sky beats no clouds) and the hold stands down
    await sky.setCloudQuality('medium'); await settle();
    const r2 = BAKE.runs.length;
    let release; BAKE.gate = new Promise((r) => { release = r; }); BAKE.fail = 1;
    const flipC = sky.setCloudQuality('low');
    const bakingC = await runUntil(() => bakesSince(r2).length > 0);
    enter(); await elapse("the product's timers run", 50);
    const atEntry = { bakingC, live: domes().some((d) => d.parent), baked: !!SB.baked, held: !!SB.held };
    release(); BAKE.gate = null;
    check('Setup in the headset: the bake was released during the session, then ran and failed',
      await runUntil(() => bakesSince(r2)[0]?.ok === false), bakesSince(r2));
    await flipC;
    const inXR = { live: domes().some((d) => d.parent), baked: !!SB.baked, interim, presenting: renderer.xr.isPresenting };
    await sky.applySky({ ...ARGS, ts: T });                     // the product's periodic re-apply (holdLiveInHeadset runs)
    await elapse("the product's timers run", 50);
    check('Setup in the headset: at the start of the session, the failing bake was still running and the live clouds were hidden',
      atEntry.bakingC && atEntry.held && !atEntry.live && !atEntry.baked, atEntry);
    check('in a headset, a failed bake puts the live clouds back rather than leave the sky black',
      inXR.presenting && inXR.live && !inXR.baked, inXR);
    check('…and a re-apply does not hold them out again (attachFailedFor)', domes().some((d) => d.parent) || !!SB.baked,
      { live: domes().some((d) => d.parent), baked: !!SB.baked });
    await elapse("the product's timers run", 15000); await settle();
    leave(); await settle();
  }

  // ---- 4. HELD CHANGES AT EXIT ------------------------------------------------------------------------------------------
  {
    // (a) no cap: several choices in the headset; the LATEST applies once at exit
    await freshSky('medium');
    enter(); await settle();
    const b0 = BAKE.builds;
    await sky.setCloudQuality('low'); await sky.setCloudQuality('off');
    const held = sky.skyHeld();
    const inSession = sky.getCloudQuality();
    leave(); await settle();
    check('held quality: nothing changes in the session, the latest choice is held', inSession === 'medium' && held?.quality === 'off', { inSession, held });
    check('…and applies ONCE at exit (one rebuild, to off)', sky.getCloudQuality() === 'off' && BAKE.builds === b0 + 1 && !sky.skyHeld(),
      { q: sky.getCloudQuality(), builds: BAKE.builds - b0 });

    // (b) capped session, a deliberate choice made in the headset replaces the cap's memory; exit applies it once
    await freshSky('high');
    enter(); curtain(); await settle();
    capTold.length = 0;
    await sky.setCloudQuality('low');
    const heldC = sky.skyHeld(), capC = sky.cloudCap();
    leave(); await settle();
    check('In case 4(b), low clouds replace the capped high clouds, so the sky panel is told once that the cap is over', JSON.stringify(capTold) === '[null]', capTold);
    check('capped + a choice in the headset: the choice is held and the cap forgotten', heldC?.quality === 'low' && !capC, { heldC, capC });
    check('…exit applies it once: low, baked', sky.getCloudQuality() === 'low' && !!SB.baked && !sky.skyHeld(), sky.getCloudQuality());

    // (c) a sky-world switch held while CAPPED survives the cap's restore and applies once, after it
    await freshSky('high');
    sky.SKY_WORLDS.push('mars');                                // latent today (earth only): a second world makes it real
    enter(); curtain(); await settle();
    const b1 = BAKE.builds;
    await sky.applySky({ ...ARGS, world: 'mars', ts: ++T });
    const heldW = sky.skyHeld(), buildsInSession = BAKE.builds - b1;
    leave(); await settle(); await settle();
    const worldLine = log.filter((l) => /applying the sky world held/.test(l)).length;
    check('capped + a sky-world switch in the headset: held, no rebuild in the session', heldW?.rebuild === true && buildsInSession === 0, { heldW, buildsInSession });
    check('…at exit: the cap restores high, then the world applies ONCE (one rebuild)',
      sky.getCloudQuality() === 'high' && BAKE.builds === b1 + 1 && worldLine >= 1 && !sky.skyHeld(),
      { q: sky.getCloudQuality(), builds: BAKE.builds - b1, worldLine });
    sky.SKY_WORLDS.pop();
  }

  // ---- 5. sky.audio: the library's weather sounds when this server has them, silent (never an error) otherwise ------------
  {
    if (renderer.xr.isPresenting) leave();
    sky.SKY_WORLDS.push('mars');                                // a world switch is a fresh build, which is when audio is read (case 4c left mars)
    const build = async (world, audio) => { const b = BAKE.builds; await sky.applySky({ ...ARGS, world, audio, ts: ++T }); await settle(); return BAKE.builds === b + 1; };
    const none = await build('earth', true), aNone = BAKE.audio;
    LIB.sky = ['eidoverse/assets/sky/audio/rain_desert_loop.ogg'];
    const has = await build('mars', true), aHas = BAKE.audio;
    const off = await build('earth', false), aOff = BAKE.audio;
    LIB.missing = ['eidoverse/weather_audio.js'];
    const noMod = await build('mars', true), aNoMod = BAKE.audio;
    LIB.sky = []; LIB.missing = []; await build('earth', false); sky.SKY_WORLDS.pop();
    check('sky.audio true on a server without the weather sounds: built silent (audio false), no error', none && aNone === false, { none, aNone });
    check('…with them in the library: the sky is built with its sounds; audio false stays silent; without weather_audio.js silent again',
      has && aHas === true && off && aOff === false && noMod && aNoMod === false, { has, aHas, off, aOff, noMod, aNoMod });
  }

  // the detail tier is the registry's sky.detail (where storage refuses, settings-test's thrower row holds it for the session: bot #228)
  { settings.set('sky.detail', 'high');
    check('sky detail chosen in the settings is what the sky builds with', sky.skyQuality() === 'high', sky.skyQuality());
    settings.set('sky.detail', null);
    check('…and cleared, the tier\'s balanced', sky.skyQuality() === 'balanced', sky.skyQuality()); }

  // ---- 6. EVERY HEAVY ENTRY POINT WHILE PRESENTING: nothing builds in the session; at exit each held change applies ONCE
  {
    const ROWS = [
      ['low chosen in the headset', () => settings.set('sky.clouds', 'low'),
        () => JSON.stringify(sky.skyHeld()) === JSON.stringify({ quality: 'low', rebuild: false }) && settings.get('sky.clouds') === 'low',
        () => sky.getCloudQuality() === 'low', 'When low is chosen in the headset, there is no cap, so the sky panel gets no cap message', '[]'],
      ['high chosen in the headset (the cap)', () => settings.set('sky.clouds', 'high'),
        () => sky.cloudCap()?.from === 'high' && sky.getCloudChoice() === 'high' && settings.get('sky.clouds') === 'high',
        () => sky.getCloudQuality() === 'high' && !sky.cloudCap(), 'The sky panel gets one cap message at the start and one at the end, when high clouds are chosen in the headset', CAPPED],
      ['a sky-world switch in the headset', () => sky.applySky({ ...ARGS, world: 'mars', ts: ++T }),
        () => sky.skyHeld()?.rebuild === true, (b0) => BAKE.builds - b0 === 1, 'A sky-world switch in the headset caps nothing, so the sky panel gets no cap message', '[]'],
    ];
    sky.SKY_WORLDS.push('mars');
    for (const [name, act, heldOk, exitOk, capLabel, capWant] of ROWS) {
      await freshSky('medium');
      enter(); curtain(); await settle();
      const b0 = BAKE.builds;
      capTold.length = 0;
      await act(); await settle();
      const inSession = { q: sky.getCloudQuality(), builds: BAKE.builds - b0, held: sky.skyHeld(), cap: sky.cloudCap() };
      const ok = inSession.q === 'medium' && inSession.builds === 0 && heldOk();
      leave(); await settle(); await settle();
      check(`${name}: in the session nothing builds, the quality stays, the change is held (and saved)`, ok, inSession);
      check(capLabel, JSON.stringify(capTold) === capWant, capTold);
      check(`${name}: at exit it applies once, and nothing is left held`, exitOk(b0) && !sky.skyHeld() && BAKE.builds - b0 <= 1,
        { q: sky.getCloudQuality(), builds: BAKE.builds - b0, held: sky.skyHeld() });
    }
    sky.SKY_WORLDS.pop();
  }

  // ---- 8. BAKE GRAPHS AND THE VR CAP'S PREBUILD (owner's rig 09-27) ----------------------------------------------------
  // The engine disposed its one bake graph whenever a bake with another key arrived, so switching tiers back and forth
  // re-created the giant bake program (a ~3 s GPU stall on high→medium). sky.js keeps evicted graphs (one per key) so
  // their programs stay cached, and frees them all at teardown. With a headset present the VR cap's bake program is
  // compiled beforehand by a 64x32 bake into a TEMPORARY target; the sky's own target and reflection fallback stay its
  // own, and a bake started meanwhile waits (black VR sky, 09-27 22:30).
  {
    await freshSky('medium');
    const { api, sys } = sky.skyForProbe();
    const f0 = BAKE.freed.length;
    await drive(api.bakeEnv({ width: 512, height: 256, cloudPasses: 1, includeClouds: false }));
    await drive(api.bakeEnv({ width: 1024, height: 512, cloudPasses: 1, includeClouds: false }));
    const kept = sys.__keptBakeKeys?.() ?? [];
    check('bake graphs: an evicted graph is kept alive, not disposed, through later bakes (its program stays cached)',
      BAKE.freed.length === f0 && kept.includes('512x256|p1|c0') && sys._envBake?.key === '1024x512|p1|c0', { freed: BAKE.freed.slice(f0), kept, cur: sys._envBake?.key });
    const T = sys._envTarget, fb = sys._envFbNode.value, r0 = BAKE.runs.length, t0 = BAKE.freedTargets.length;
    let release; BAKE.gate = new Promise((r) => { release = r; });   // the prebuild's bake is slow: the other bake asks meanwhile
    const pre = sky.prebuildBakeProgram(8, { includeClouds: false });
    await runUntil(() => BAKE.runs.length > r0);   // the prebuild's bake has started and is held at the gate
    const concurrentP = api.bakeEnv({ width: 1024, height: 512, cloudPasses: 1, includeClouds: false });
    await elapse('the other bake asks while the prebuild holds the lock', 50);
    const whileHeld = BAKE.runs.slice(r0).map((r) => r.w);
    check('(setup) the other bake asked while the prebuild\'s bake was running: only the prebuild had started', JSON.stringify(whileHeld) === '[64]', whileHeld);
    BAKE.gate = null; release();
    const ran = await pre; await drive(concurrentP);
    const runs = BAKE.runs.slice(r0).map((r) => ({ w: r.w, into: r.into === T ? 'own' : r.into?.width ?? null }));
    check('prebuild: it ran, into a temporary 64-wide target, and freed it', ran === true && runs[0]?.w === 64 && runs[0]?.into === 64
      && JSON.stringify(BAKE.freedTargets.slice(t0)) === '[64]', { ran, runs, freedTargets: BAKE.freedTargets.slice(t0) });
    check("…the sky's own env target and its reflection fallback are untouched", sys._envTarget === T && sys._envFbNode.value === fb && BAKE.runs[r0 + 1]?.fbAtStart === fb,
      { same: sys._envTarget === T, fb: sys._envFbNode.value === fb, fbAtStart: BAKE.runs[r0 + 1]?.fbAtStart === fb });
    check('…its graph is kept (the VR cap\'s program stays cached)', (sys.__keptBakeKeys?.() ?? []).includes('64x32|p8|c0'), sys.__keptBakeKeys?.());
    check('…and a bake started during it waits, then draws into the sky\'s own target', runs.length === 2 && runs[1].into === 'own', runs);
    BAKE.fail = 1; const rep0 = reports.length;
    const failed = await sky.prebuildBakeProgram(8, { includeClouds: false });
    const said = reports.splice(rep0);
    check('a prebuild whose bake throws reports false (not prebuilt), and says why', failed === false && said.length === 1 && /sky prebuild/.test(said[0]), { failed, said });
    const mine = [sys._envBake?.key, ...(sys.__keptBakeKeys?.() ?? [])], f1 = BAKE.freed.length, t1 = BAKE.freedTargets.length, tw = sys._envTarget?.width;
    await sky.setCloudQuality('off'); await settle();   // a rebuild tears this sky down
    const freed = BAKE.freed.slice(f1);
    const freedT = BAKE.freedTargets.slice(t1);
    check('teardown frees every graph, kept and current, each once, and the env target', mine.length >= 3 && freed.length === mine.length && mine.every((k) => freed.includes(k))
      && JSON.stringify(freedT) === JSON.stringify([tw]), { mine, freed, freedTargets: freedT, target: tw });
  }
  // ---- 9. THE WORLD FIRST, THE SKY LAST (owner 09-27) --------------------------------------------------------------
  // After a fresh build one interim gradient stands in, the big domes stay out of the scene and out of the warm
  // conductor, and the real sky replaces the gradient only once the world near you has settled. A rebuild never leaves
  // a frame with no sky in it.
  {
    await freshSky('medium');
    LOAD.busy = true; SB.atBirth = null; SB.noGradientAtBirth = true; const l0 = log.length, b0 = BAKE.builds, r9 = BAKE.runs.length, g9 = GPU.length;
    startFrames();
    await sky.setCloudQuality('off');   // a rebuild, while the world is still loading
    await elapse('the world keeps loading', 8000);
    const mine = () => log.slice(l0).join('\n'), at = (re) => mine().search(re);
    const loading = { rebuilt: BAKE.builds === b0 + 1, interim, held: !!SB.held, up: at(/the real sky is up/) >= 0, settled: at(/world settled/) >= 0,
      bigDomeGpu: GPU.slice(g9).filter((e) => domes().includes(e.sc)).length, gpu: GPU.length - g9, bakes: BAKE.runs.length - r9 };
    check('interim: (setup) a rebuild ran; at the system\'s birth, with no gradient up before it, its domes were held out and the birth put the gradient up',
      loading.rebuilt && SB.atBirth?.held === true && SB.atBirth?.interim === true, { loading, atBirth: SB.atBirth });
    check('…while the world loads the sky waits: the gradient stays, the domes stay out, the big domes never compile, nothing bakes',
      loading.interim && loading.held && !loading.up && !loading.settled && loading.bigDomeGpu === 0 && loading.bakes === 0, loading);
    LOAD.busy = false; await settle();
    stopFrames();
    const settledS = Number(/world settled after ([\d.]+) ?s/.exec(mine())?.[1] ?? NaN);
    check('…once it settles the sky compiles (not at the 60 s give-up) and replaces the gradient, nothing left held',
      at(/world settled/) >= 0 && at(/world settled/) < at(/the real sky is up/) && settledS < 59.5 && !interim && !SB.held && !!SB.baked,
      { settledS, interim, held: !!SB.held, baked: !!SB.baked });
    const owns = /build owns [^\n]*/.exec(mine())?.[0] ?? '';
    check('exactly the two big domes (spheres) skip the warm conductor, for later; the rest is warmed',
      (owns.match(/\w+=later/g) ?? []).join(' ') === 'SphereGeometry=later SphereGeometry=later' && /CircleGeometry=warmed/.test(owns), owns);
    const skyless = frames.filter((f) => !f.interim && !f.baked && !f.live);
    check('a rebuild never shows a frame with no sky; frames were sampled in the gap before the new sky\'s birth, the gradient alone covering them',
      skyless.length === 0 && frames.some((f) => !f.born && f.interim && !f.baked && !f.live),
      { frames: frames.length, gap: frames.filter((f) => !f.born).length, skyless: skyless.slice(0, 3) });
    check('the off tier\'s baked dome has no cloud branch (noClouds)', SB.baked?.opts?.noClouds === true, SB.baked?.opts);
    const offBakes = BAKE.runs.slice(r9).filter((r) => r.w === 1024);
    check('…and its bakes ask the engine for none (includeClouds: false; the engine respells the preset under overcast)',
      offBakes.length >= 1 && offBakes.every((r) => r.includeClouds === false), BAKE.runs.slice(r9));
  }
  {
    // the stand-in gradient is an ARRIVAL: skyBusy() and the panel's skyRendering() go up at once (only a render waits
    // LOAD_SHOW_MS), and come down with it
    const si = await import(lib('sky/sky_interim.js'));
    const states = []; const off = bus.on('sky-state', () => states.push(sky.skyRendering()));
    si.showInterimSky(null); const up = { busy: sky.skyBusy(), rendering: sky.skyRendering(), told: states.at(-1) };
    si.hideInterimSky(); const down = { busy: sky.skyBusy(), rendering: sky.skyRendering() }; off();
    check('the stand-in gradient: skyBusy and skyRendering at once, the panel told', up.busy && up.rendering && up.told === true, up);
    check('…and both clear when it goes', !down.busy && !down.rendering, down);
  }
  // ---- CK: clearSky against the state machine (rows from the cold read of round 7) --------------------------------------------------------------
  {
    await freshSky('medium');
    const base = scene.children.length, r0 = reports.length;
    // (a) removed in the middle of its bake, then authored again
    BAKE.gate = new Promise(() => {});   // a bake that never finishes on its own
    const pa = sky.applySky({ ...ARGS, weather: 'rain', ts: ++T });
    await elapse('x', 50);
    BAKE.gate = null;
    await sky.clearSky(); await settle();
    const mid = { impl: sky.skyImpl(), con: CON.shown, interim, baked: !!SB.baked, kids: scene.children.length, busy: sky.skyBusy() };
    await sky.applySky({ ...ARGS, ts: ++T }); await settle(); await settle();
    const back = { impl: sky.skyImpl(), con: CON.shown, interim, baked: !!SB.baked, kids: scene.children.length, busy: sky.skyBusy() };
    check('CK-a removed mid-bake: no sky, construct shown, nothing busy', mid.impl === null && mid.con && !mid.interim && !mid.baked && !mid.busy, mid);
    check('CK-a …authored again: the sky is up, construct hidden', back.impl === 'eidoverse' && !back.con && !back.interim && back.baked && !back.busy, back);
    // (b) add/remove five times quickly
    for (let i = 0; i < 5; i++) { sky.applySky({ ...ARGS, ts: ++T }); await elapse('x', 5); sky.clearSky(); await elapse('x', 5); }
    await settle(); await settle();
    const after5 = { impl: sky.skyImpl(), con: CON.shown, interim, baked: !!SB.baked, kids: scene.children.length, base, busy: sky.skyBusy(), live: domes().filter((d) => d.parent).length };
    check('CK-b five quick add/removes end with no sky, construct shown, nothing busy', after5.impl === null && after5.con && !after5.interim && !after5.baked && !after5.busy, after5);   // what the scene holds is read in the real client (render-real CL2): these fakes' scene does not show a leak
    // (d) removed in the headset
    enter(); curtain(); await settle();
    await sky.applySky({ ...ARGS, ts: ++T }); await settle(); await settle(); await settle();
    await sky.clearSky(); await settle();
    check('CK-d removed in the headset: no sky, construct shown', sky.skyImpl() === null && CON.shown && !interim, { impl: sky.skyImpl(), con: CON.shown, interim });
    leave(); await settle();
    await sky.applySky({ ...ARGS, ts: ++T }); await settle();
  }
  // ---- 10. THE BOOT BAKE GOES THROUGH sky.js's INTERCEPTOR (installed inside the bake lock, BAKE_INTERCEPT) -----------
  // One band: the giant program is precompiled off the frame first. Several: the bake is drawn as strips, each pinned to the
  // sky the bake began with, so sky.js must hand bandedBakeRender its system (sys).
  {
    const r0 = BAKE.runs.length;
    await freshSky('medium');
    const boot = BAKE.runs.slice(r0).filter((r) => r.w === 4096);
    check('the boot bake\'s draw is intercepted (the lock installs sky.js\'s interceptor): each boot bake compiles its own graph (asked with the bake\'s target bound, which is then unbound while it compiles), then draws it into that target',
      boot.length >= 1 && boot.every((r) => r.intercepted && r.gpu === 'compile draw' && r.into?.width === 4096 && r.compileInto?.width === 4096 && r.compileHeld?.width !== 4096),
      boot.map((r) => ({ intercepted: r.intercepted, gpu: r.gpu, into: r.into?.width, boundAtCompile: r.compileInto?.width ?? null, boundWhileCompiling: r.compileHeld?.width ?? null })));
    BANDS.cuts = [0, 0.25, 0.5, 0.75, 1]; BANDS.calls = []; const l1 = log.length;
    await freshSky('medium');
    const calls = BANDS.calls.slice(), sys = sky.skyForProbe().sys;
    BANDS.cuts = [0, 1];
    check('a banded boot bake hands bandedBakeRender the sky system (its strips pinned to one sky)',
      calls.length >= 1 && !!sys && calls.at(-1)?.sys === sys && log.slice(l1).some((l) => /boot bake banded/.test(l)),
      { calls: calls.length, sysPassed: calls.map((o) => (o?.sys ? (o.sys === sys ? 'this sky' : 'another') : 'none')) });
  }
  // ---- 7. A SHADER OVER THE BUDGET WHILE CAPPED: cloudless for the visit, and the cap is over (last: the refusal sticks)
  {
    await freshSky('high');
    enter(); curtain(); await settle();
    const capped = sky.cloudCap();
    capTold.length = 0;
    const took = refusals.map((r) => r({ material: domes()[0]?.material, vs: 300_000, fs: 300_000, budgetKB: 256 }));
    await settle();
    check('Setup for the refused shader: the headset session had a cloud cap, and sky.js handled the refusal', capped?.from === 'high' && took.includes(true), { capped, took });
    check('When the cloud shader is refused, the headset\'s cloud cap ends, and the sky panel is told so once', !sky.cloudCap() && JSON.stringify(capTold) === '[null]', { cap: sky.cloudCap(), capTold });
    leave(); await settle();
  }
  check('no reported errors', reports.length === 0, reports.slice(0, 3));
} catch (e) { check('ran', false, e?.stack ?? String(e)); }

if (S.fail) { console.log('\n  last sky lines:'); for (const l of log.slice(-25)) console.log(`    ${l.slice(0, 170)}`); }
vt.stop();
S.done();
