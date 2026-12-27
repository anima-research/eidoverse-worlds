// sky-environment: the world's `environment` component (Godot's Environment: tonemapExposure, fogDensity and the ambient
// mix of ambientLightColor, ambientLightEnergy, ambientLightSkyContribution) through the REAL client/lib/sky/sky.js on both
// of its paths (the basic sky, skymesh, and the detailed one, eidoverse), over test/stubs/sky-neighbours.mjs.
// A constant ambient the same at every hour is EV5, with Godot's mix.
//
// What it pins: no environment is today's look on both paths (exposure 1, or the basic sky's dusk factor; fog 0.018; the
// world's ambient light at 0, every other light as before); each field reaches the renderer; the ambient is Godot's mix,
// the sky's share scaling the hemisphere AFTER the detailed sky's per-frame rewrite and not compounding; a stored
// sky.exposure / sky.fog is read through the view (view.js environmentWithOldSky), never by sky.js itself; a change re-tunes without rebuilding the sky; a
// preview stands in until the world's own arrives. The door's half is shape-render's EN rows.
// The rows that turn red, and the line of the product that turns them (scratch mutants: ~/eido/scratch/environment/):
//   · exposure read from sky args (a.exposure) again (applied twice)   → EV7
//   · tonemapExposure not multiplied in                                → EV3
//   · fogDensity ignored / multiplied by 0.018 again                   → EV4
//   · the AmbientLight born above 0, or added on first use             → EV1
//   · energy not scaled by (1 − share): a sum, #450's maths            → EV5, EV6
//   · the share not applied after update() on the detailed sky         → EV5 (eidoverse)
//   · the share applied before update() only, or compounding per frame → EV5b
//   · applyEnvironment not re-tuning (waits for the next sky render)   → EV8
//
//   BUN_RUNTIME_TRANSPILER_CACHE_PATH=0 bun test/client/sky-environment-test.mjs
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { mock } from 'bun:test';
import { pause } from '../gate/wait.ts';
import { suite } from "../gate/suite.ts";
import { skyNeighbours, twoDomeEngine, lib } from '../stubs/sky-neighbours.mjs';
import { REST } from '../../client/lib/render/scene-defaults.js';
import { viewState } from '../../shared/protocol/view.js';
import { COMPONENTS } from '../../shared/protocol/component-spec.js';
GlobalRegistrator.register({ url: 'http://localhost/?world=t&name=p' });

let FOG_REWRITE = null;   // the detailed sky's per-frame fog colour, a hex (null: the fake update() leaves it alone)
let WEATHER = null;   // the detailed sky's per-frame horizon and zenith, as the weather writes them (null: left alone)
let HEMI_REWRITE = 0;   // the detailed sky's per-frame hemisphere value (0: the fake update() leaves it alone)
const TS = 50;
const realST = globalThis.setTimeout.bind(globalThis), realCT = globalThis.clearTimeout.bind(globalThis);
globalThis.setTimeout = (fn, ms = 0, ...a) => realST(fn, Math.max(0, ms / TS), ...a);
globalThis.clearTimeout = (h) => realCT(h);

const S = suite("sky-environment");
const check = (n, ok, d) => S.check(n, ok, d);

const THREE = await import('three');

// core.js's rest (the construct's scene, what clearSky puts back): restScene's lights, fog and exposure as core.js writes them
const coreSun = new THREE.DirectionalLight(), coreHemi = new THREE.HemisphereLight();
const lit = [];   // what paints the world's light, in order
const { log, reports, scene, renderer } = skyNeighbours({ THREE, renderer: { toneMapping: THREE.ACESFilmicToneMapping, toneMappingExposure: 1 },   // as core.js builds the real one
  mocks: { 'sky/sky-baked.js': { paintEnvironment: (...c) => lit.push(c) }, 'core.js': { sun: coreSun, hemi: coreHemi, restScene() { scene.fog.density = REST.fog; coreHemi.intensity = REST.hemi[2]; coreSun.intensity = REST.sun[1]; renderer.toneMappingExposure = 1; } } } });
scene.fog = new THREE.FogExp2(0x0b0f12, 0.018);   // core.js's: the fog every world has

// ---- the Skye module: makeSky + makeSkySystem ----
const BAKE = { fail: 0, gate: null, runs: [], builds: 0 }, fakeSystem = () => twoDomeEngine(THREE, scene, BAKE);
// LIB: what the asset library lists under eidoverse/assets/sky and what fails to prime (the weather sounds live there, not in the engine)
const LIB = { sky: [], missing: [] };
mock.module(lib('assets.js'), () => ({
  primeFiles: async (paths) => paths.filter((p) => LIB.missing.includes(p)), listLibrary: async (dir) => (dir.endsWith('/sky') ? LIB.sky.map((path) => ({ path })) : []), fetchBytes: async () => new Uint8Array(),
  async loadEidoModule() {
    globalThis.makeSkySystem = (args) => fakeSystem(args);   // through sky.js's setter, as sky_system's eval assigns it
    globalThis.makeSky = async (o = {}) => {
      BAKE.builds++; BAKE.audio = o.audio;
      const sys = await globalThis.makeSkySystem({ opts: {} }), col = (v) => ({ zenith: { value: { toArray: () => [v, v, v] } }, horizon: { value: { toArray: () => [v, v, v] } } });
      if (WEATHER) Object.assign(sys.uniforms, col(1));   // a clear day's, until the first frame
      return { _internals: { sky: sys }, bakeEnv: (o) => sys.bakeEnv(o), enableReflections() {}, update() { WEATHER && Object.assign(sys.uniforms, col(WEATHER)); FOG_REWRITE != null && scene.fog.color.setHex(FOG_REWRITE); HEMI_REWRITE && (globalThis.__hemi.intensity = HEMI_REWRITE); },
        transitionTo() {}, setWeather() {}, setTime() {}, setColors() {}, setClouds() {}, dispose() {} };
    };
  },
}));

const sky = await import('../../client/lib/sky/sky.js');
const core = await import('../../client/lib/core.js');   // the mock: the same sun and hemi sky.js drives
globalThis.__hemi = core.hemi;
const settle = () => pause("the sky's render chain and its scaled settle", 3000 / TS);

const ambients = () => scene.children.filter((o) => o.isAmbientLight);
const amb = () => ambients()[0];
const rgb = (c) => c && [c.r, c.g, c.b];
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const near = (a, b, e = 1e-9) => Math.abs(a - b) <= e;
const others = () => [core.sun, ...scene.children.filter((o) => o.isLight && !o.isAmbientLight && o !== core.sun && o !== core.hemi)]
  .map((l) => ({ type: l.type, i: l.intensity, c: rgb(l.color) }));
const look = () => ({ exp: renderer.toneMappingExposure, fog: scene.fog.density, amb: amb()?.intensity, ambC: rgb(amb()?.color), hemi: core.hemi.intensity, others: others() });
let T = 0;
const frames = (n = 3) => { for (let f = 0; f < n; f++) sky.updateSky(performance.now(), f / 60); };
const at = async (args, env) => { sky.applyEnvironment(env ?? null); await sky.applySky({ rate: 0, ...args, ts: ++T }); await settle(); frames(); return look(); };
const COLOR = 0x7c95bc, COL = rgb(new THREE.Color(COLOR)), E = 0.8;   // the stored colour, and what it is in the renderer's linear light

try {
  check('EV1 the scene holds one AmbientLight from the moment sky.js loads, born at 0 (a light appearing later recompiles every lit material)',
    ambients().length === 1 && amb().parent === scene && amb().intensity === 0, { n: ambients().length, i: amb()?.intensity });

  for (const system of ['skymesh', 'eidoverse']) {
    HEMI_REWRITE = system === 'eidoverse' ? 0.7 : 0;
    const base = { system, world: 'earth', clouds: 'cumulus', weather: 'clear', hours: 12 };
    const none = await at(base, null);
    check(`(setup) ${system}: the sky runs on that path`, sky.skyImpl() === system, sky.skyImpl());
    check(`EV2 ${system}: no environment is today's look: exposure ${system === 'skymesh' ? "the basic sky's own (1 at noon)" : '1'}, fog 0.018, the world's ambient at 0`,
      near(none.exp, 1) && near(none.fog, 0.018) && none.amb === 0, none);
    const e3 = await at(base, { tonemapExposure: 2 });
    check(`EV3 ${system}: tonemapExposure 2 doubles the exposure and moves no light`, near(e3.exp, 2 * none.exp) && same(e3.others, none.others) && near(e3.hemi, none.hemi), { e3, none });
    const e4 = await at(base, { fogDensity: 0.03 }), e4z = await at(base, { fogDensity: 0 });
    check(`EV4 ${system}: fogDensity is the fog's density per metre as written (0.03 → 0.03, 0 → none)`, near(e4.fog, 0.03) && e4z.fog === 0, [e4.fog, e4z.fog]);
    const P = 'EV5';
    const mixNoon = await at(base, { ambientLightColor: COLOR, ambientLightEnergy: E, ambientLightSkyContribution: 0.25 });
    check(`${P} ${system}: Godot's mix: the world's ambient is colour × energy × (1 − share) (${E} × 0.75), × π so energy means Godot's (three's indirect diffuse is irradiance × albedo/π, Godot's ambient × albedo), the colour #7c95bc as linear light`,
      near(mixNoon.amb, Math.PI * E * 0.75) && same(mixNoon.ambC, COL), mixNoon);
    check(`${P} ${system}: …and the sky's hemisphere is scaled by the share (0.25 of its own)${system === 'eidoverse' ? ", after the sky's per-frame rewrite" : ''}`,
      near(mixNoon.hemi, 0.25 * none.hemi, 1e-6) && none.hemi > 0, [mixNoon.hemi, none.hemi]);
    check(`${P} ${system}: …the sun, the fill and the rest are not ambient and do not move`, same(mixNoon.others, none.others), [mixNoon.others, none.others]);
    frames(5);
    check(`EV5b ${system}: more frames do not compound the share`, near(core.hemi.intensity, mixNoon.hemi, 1e-6), [core.hemi.intensity, mixNoon.hemi]);
    const mixNight = await at({ ...base, hours: 0 }, { ambientLightColor: COLOR, ambientLightEnergy: E, ambientLightSkyContribution: 0.25 });
    check(`${P} ${system}: …the constant part is the same at midnight (#450's point: a floor of light the hour does not change)`, near(mixNight.amb, Math.PI * E * 0.75) && same(mixNight.ambC, COL), mixNight);
    const share1 = await at(base, { ambientLightColor: COLOR, ambientLightEnergy: E });
    check(`EV6 ${system}: with the share absent (1: all the sky's), the colour adds nothing and the hemisphere is the sky's own`, share1.amb === 0 && near(share1.hemi, none.hemi, 1e-6), share1);
    // through the view, as a client gets it: six hosted worlds store exposure 1 and fog 1 (main's defaults, 12-21)
    const stored = (look) => { const v = viewState({ entities: { '@world': { born: 0, c: { sky: { ...base, ...look } } } } }); return at(v.sky, v.environment); };
    const old1 = await stored({ exposure: 1, fog: 1 }), oldT = await stored({ exposure: 0.5, fog: 0.444 });
    check(`EV7 ${system}: a stored sky with exposure 1 and fog 1 draws exactly what main draws (fog 0.018 × 1, exposure × 1, every light as with neither); 0.5 and 0.444 draw main's 0.5 × and 0.007992`,
      old1.exp === none.exp && old1.fog === 0.018 && same(old1.others, none.others) && old1.hemi === none.hemi && old1.amb === 0 && near(oldT.exp, 0.5 * none.exp) && near(oldT.fog, 0.018 * 0.444, 1e-12), { old1, none, oldT });
  }

  HEMI_REWRITE = 0;
  const base = { system: 'skymesh', world: 'earth', hours: 12 };
  await at(base, null);
  const builds = BAKE.builds, expBefore = renderer.toneMappingExposure;
  sky.applyEnvironment({ tonemapExposure: 1.5, fogDensity: 0.04, ambientLightSkyContribution: 0.5, ambientLightEnergy: 2 });
  const now = look();
  check('EV8 a change of environment re-tunes at once, with no sky render or rebuild', near(now.exp, 1.5 * expBefore) && near(now.fog, 0.04) && near(now.amb, Math.PI) && BAKE.builds === builds, { now, builds, was: BAKE.builds });
  sky.previewEnvironment({ tonemapExposure: 0.5 });
  const pv = look();
  sky.applyEnvironment({ tonemapExposure: 1.25 });
  const back = look();
  check('EV9 a preview stands in (the panel\'s sliders), and the world\'s own environment ends it', near(pv.exp, 0.5 * expBefore) && near(back.exp, 1.25 * expBefore) && sky.loggedEnvironment().tonemapExposure === 1.25, [pv.exp, back.exp]);
  sky.applyEnvironment(null);
  const gone = look();
  check('EV10 taking the environment away puts every field back to today\'s look', near(gone.exp, expBefore) && near(gone.fog, 0.018) && gone.amb === 0, gone);
  // the sky's own ambient slider (sky.ambient) on the detailed sky: × the engine's hemisphere every frame, and a change of
  // it takes, even while the engine keeps writing the same value (read 2, 12-08: a write-detect compared against what we
  // last wrote missed it whenever the two were equal)
  HEMI_REWRITE = 0.7;
  const amb1 = await at({ system: 'eidoverse', world: 'earth', hours: 12, ambient: 1 }, null);   // what we write = what the engine writes
  const amb2 = await at({ system: 'eidoverse', world: 'earth', hours: 12, ambient: 2 }, null);
  const amb3 = await at({ system: 'eidoverse', world: 'earth', hours: 12, ambient: 3 }, null);
  HEMI_REWRITE = 0;
  check('EV12 the detailed sky: sky.ambient scales the engine\'s hemisphere (1 → 0.7, then 2 → 1.4, 3 → 2.1, over an engine writing 0.7)', near(amb2.hemi, 1.4, 1e-6) && near(amb3.hemi, 2.1, 1e-6) && near(amb1.hemi, 0.7, 1e-6), [amb2.hemi, amb3.hemi, amb1.hemi]);
  // …and an engine that has not written yet (a fresh sky after the construct, its first frames) must not have our own last
  // write read back as its value: the hemisphere holds still over frames, slider and share and all (read 3, 12-08)
  await sky.clearSky(); await settle();
  HEMI_REWRITE = 0;
  sky.applyEnvironment({ ambientLightSkyContribution: 0.5 });
  await sky.applySky({ rate: 0, system: 'eidoverse', world: 'earth', hours: 12, ambient: 3, ts: ++T }); await settle();   // 3 × 0.5: a factor that does not cancel
  frames(1); const h0 = core.hemi.intensity; frames(6); const h6 = core.hemi.intensity;
  sky.applyEnvironment(null);
  check('EV12b a detailed sky whose engine has not written its hemisphere yet: it holds still over frames, at the rest hemisphere × slider × share (never our own last write taken as the engine\'s)', near(h0, h6, 1e-9) && near(h0, REST.hemi[2] * 3 * 0.5, 1e-9), [h0, h6, REST.hemi[2] * 1.5]);
  // the fog's colour: the world's own at every hour and over the detailed sky's per-frame rewrite; taken away, the sky's own
  // of that hour is back, not the one it had when the world's was set
  for (const system of ['skymesh', 'eidoverse']) {
    const hour = (h) => { FOG_REWRITE = system === 'eidoverse' ? (h === 12 ? 0x8899aa : 0x221133) : null; return { system, world: 'earth', hours: h }; }, fog = () => rgb(scene.fog.color);
    await at(hour(12), null); const noon = fog(); await at(hour(19), null); const dusk = fog();
    await at(hour(12), { fogLightColor: COLOR }); const set = fog(); await at(hour(19), { fogLightColor: COLOR }); const setDusk = fog();
    sky.applyEnvironment(null); const back = fog(); frames(); const after = fog();
    check(`EV23 ${system}: fogLightColor is the fog's colour at every hour, and taken away the fog is the sky's own at this hour, at once and after more frames`,
      same(set, COL) && same(setDusk, COL) && !same(noon, dusk) && same(back, dusk) && same(after, dusk), { noon, dusk, set, setDusk, back, after });
  }
  FOG_REWRITE = null;
  // the construct (no sky): Godot applies an Environment whatever the background (render_scene_data_rd.cpp: fog, exposure
  // and the ambient colour are read with or without a Sky), so here it tunes the scene at rest, never the last sky's lights
  await at({ system: 'skymesh', world: 'earth', hours: 18 }, { tonemapExposure: 0.5 });
  await sky.clearSky(); await settle();
  const restEnv = { tonemapExposure: 2, fogDensity: 0.05, ambientLightColor: COLOR, ambientLightEnergy: E, ambientLightSkyContribution: 0.25 };
  sky.applyEnvironment(restEnv);
  const c1 = look(), s1 = core.sun.intensity, as = (o) => { sky.applyEnvironment({ ...restEnv, ...o }); return { ...look(), sun: core.sun.intensity }; };
  const dark = [as({ ambientLightEnergy: 0 }), as({ ambientLightColor: 0 })];
  core.sun.color.setHex(0x112233); core.sun.position.set(7, 8, 9);   // a world's own light holds the sun (render/active-sun.js), and will hand back what it finds here
  const plain = as({ ambientLightColor: undefined }), whole = core.sun.color.getHex() === new THREE.Color(REST.sun[0]).getHex() && same(core.sun.position.toArray(), REST.sunAt);
  check('EV11 with no sky (the construct), an environment tunes the scene at rest: exposure 2, fog 0.05, nothing of the last sky; a stored ambient colour is all the ambient whatever the share, with the plain sun and hemisphere out; at energy 0 or black it is dark; unset, the plain lights are back, the sun with its own colour and place',
    near(c1.exp, 2) && near(c1.fog, 0.05) && c1.hemi === 0 && near(c1.amb, Math.PI * E) && s1 === 0 && dark.every((d) => d.sun === 0 && d.hemi === 0 && (d.amb === 0 || d.ambC.every((v) => v === 0))) && plain.sun === REST.sun[1] && near(plain.hemi, 0.25 * REST.hemi[2]) && near(plain.amb, Math.PI * E * 0.75) && plain.ambC.every((v) => v === 0) && whole, { whole, c1, s1, dark, plain });
  sky.applyEnvironment(null); sky.applyEnvironment(restEnv); await sky.clearSky(); await settle();
  const c2 = look();
  check('EV11b …and a sky taken down after the environment arrived keeps it (the rest does not overwrite it)', near(c2.exp, 2) && near(c2.fog, 0.05) && c2.hemi === 0 && core.sun.intensity === 0, c2);
  sky.applyEnvironment(null);
  const c3 = look();
  check('EV11c …and with it taken away the construct is at rest again', near(c3.exp, 1) && near(c3.fog, REST.fog) && near(c3.hemi, REST.hemi[2]) && c3.amb === 0, c3);
  // tonemapMode (Godot's tonemap_mode; the lab's sky.tonemap, re-homed): the curve is set where the exposure is, on both
  // sky paths and on the construct
  {
    const CURVE = { linear: THREE.LinearToneMapping, reinhard: THREE.ReinhardToneMapping, aces: THREE.ACESFilmicToneMapping, agx: THREE.AgXToneMapping, neutral: THREE.NeutralToneMapping };
    const NAMES = COMPONENTS.environment.enums.tonemapMode;
    const tm = () => ({ tm: renderer.toneMapping, exp: renderer.toneMappingExposure });
    for (const system of ['skymesh', 'eidoverse']) {
      const base = { system, world: 'earth', clouds: 'cumulus', weather: 'clear', hours: 12 };
      await at(base, { tonemapMode: 'agx' });
      await at(base, null); const a0 = tm();
      check(`EV13 ${system}: no tonemapMode is today's curve, three's ACES Filmic, after a world that set agx`, a0.tm === THREE.ACESFilmicToneMapping, a0);
      const got = [];
      for (const k of NAMES) { await at(base, { tonemapMode: k, tonemapExposure: 1.5 }); const r = tm(); got.push({ k, ...r, ok: k in CURVE && r.tm === CURVE[k] && near(r.exp, 1.5 * a0.exp) }); }
      check(`EV13 ${system}: each curve the registry names reaches the renderer (three's constant), the exposure unchanged by it`, got.every((g) => g.ok), got.filter((g) => !g.ok));
      const b = BAKE.builds; sky.applyEnvironment({ tonemapMode: 'neutral' }); const n1 = tm();
      check(`EV14 ${system}: a change of curve applies at once, with no sky render or rebuild`, n1.tm === THREE.NeutralToneMapping && BAKE.builds === b, n1);
      sky.applyEnvironment({ tonemapMode: 'filmic' }); const u1 = tm(); sky.applyEnvironment({ tonemapMode: 4 }); const u2 = tm();
      check(`EV15 ${system}: an unknown curve that reaches a client anyway (filmic, 4: the door refuses both) draws the absent curve`, [u1, u2].every((r) => r.tm === THREE.ACESFilmicToneMapping), [u1, u2]);
    }
    sky.applyEnvironment({ tonemapMode: 'linear' }); sky.previewEnvironment({ tonemapMode: 'agx' }); const pv = tm(); sky.previewEnvironment(null); const pe = tm();
    check('EV16 a preview stands in for the curve too, and ending it puts the logged one back', pv.tm === THREE.AgXToneMapping && pe.tm === THREE.LinearToneMapping, [pv, pe]);
    await sky.clearSky(); await settle();
    sky.applyEnvironment({ tonemapMode: 'reinhard' }); const c1 = tm(); sky.applyEnvironment(null); const c2 = tm();
    check('EV17 with no sky (the construct) the curve is the environment\'s too, and absent is ACES again', c1.tm === THREE.ReinhardToneMapping && c2.tm === THREE.ACESFilmicToneMapping, [c1, c2]);
  }
  // each effect: the environment is handed to post.js with the exposure, as it is; a preview too; what it leaves out reads the effect's own default
  {
    const P = await import('../../client/lib/render/post.js');
    const holds = (d, want) => Object.entries(want).every(([k, v]) => d[k] === v);
    for (const [id, what, key, env, want, drag, wantDrag] of [
      ['EV18', 'glow', 'glow', { glowEnabled: true, glowIntensity: 1.5, glowBlendMode: 'additive' }, { intensity: 1.5, blendMode: 'additive' }, { glowEnabled: true, glowIntensity: 0.5 }, { intensity: 0.5, blendMode: 'screen' }],
      ['EV19', 'auto exposure', 'autoExposure', { autoExposureEnabled: true, autoExposureScale: 0.8, autoExposureMaxLuma: 2 }, { scale: 0.8, maxLuma: 2, speed: 0.5, minLuma: 0.16 }, { autoExposureEnabled: true, autoExposureSpeed: 3 }, { speed: 3, scale: 0.4 }],
      ['EV21', 'ambient occlusion', 'ssao', { ssaoEnabled: true, ssaoRadius: 0.5 }, { radius: 0.5, intensity: 2, power: 1.5 }, { ssaoEnabled: true, ssaoIntensity: 4 }, { intensity: 4, radius: 1 }],
      ['EV22', 'indirect light', 'ssil', { ssilEnabled: true, ssilRadius: 2 }, { radius: 2, intensity: 1, normalRejection: 1 }, { ssilEnabled: true, ssilIntensity: 3 }, { intensity: 3, radius: 5 }],
    ]) {
      const now = () => ({ ...P.postDebug()[key] });
      sky.applyEnvironment(env); const a = now(); sky.previewEnvironment(drag); const b = now(); sky.previewEnvironment(null); const c = now(); sky.applyEnvironment(null); const d = now();
      check(`${id} the environment's ${what} reaches post.js as it is applied, a preview stands in, ending it puts the logged one back, and no environment is none`,
        a.enabled === true && holds(a, want) && b.enabled === true && holds(b, wantDrag) && holds(c, want) && d.enabled === false, { a, b, c, d });
    }
  }
  // the viewer's brightness trim (settings view.brightness, stops): × the exposure, live; theirs, never the world's
  {
    const { settings: S0 } = await import('../../client/lib/settings.js');
    const settings = { set: (id, v) => { try { return S0.set(id, v); } catch { return false; } } };   // an unknown row throws: let the row say so
    sky.applyEnvironment({ tonemapExposure: 1.5 }); const e0 = renderer.toneMappingExposure;
    settings.set('view.brightness', 1); const e1 = renderer.toneMappingExposure;
    settings.set('view.brightness', -0.5); const e2 = renderer.toneMappingExposure;
    settings.set('view.brightness', 0.75); const e3 = renderer.toneMappingExposure;   // not a step: refused, unchanged
    settings.set('view.brightness', 2); const e5 = renderer.toneMappingExposure; settings.set('view.brightness', -2); const e6 = renderer.toneMappingExposure;
    settings.set('view.brightness', null); sky.applyEnvironment({ tonemapExposure: 1.5 }); const e4 = renderer.toneMappingExposure;
    sky.applyEnvironment(null);
    check('EV20 the viewer\'s brightness multiplies the exposure live, in stops (+1: × 2, −½: × 0.707, ±2: × 4 and × ¼), on top of tonemapExposure; a value off its steps is refused; back to normal is the world\'s exposure again',
      Math.abs(e1 / e0 - 2) < 1e-9 && Math.abs(e2 / e0 - 2 ** -0.5) < 1e-9 && e3 === e2 && Math.abs(e5 / e0 - 4) < 1e-9 && Math.abs(e6 / e0 - 0.25) < 1e-9 && e4 === e0, { e0, e1, e2, e3, e4, e5, e6 });
  }
  // people arrive seconds before the sky's own picture is drawn: what lights them until then is that sky's colours, with the weather in them
  { await sky.clearSky(); await settle(); WEATHER = 0.3; let open; BAKE.gate = new Promise((r) => { open = r; }); lit.length = 0;
    const going = sky.applySky({ system: 'eidoverse', world: 'earth', clouds: 'cumulus', weather: 'rain', hours: 12, rate: 0, ts: ++T }); await settle(); frames();
    const seen = lit.slice(); frames(); const after = lit.length; open(); BAKE.gate = null; WEATHER = null; await going; await settle();
    check("FL1 a sky lights the world before its own picture is drawn, once, in the colours its weather gives it and not a clear day's", seen.at(-1)?.[0]?.[0] === 0.3 && !seen.some((c) => c[0][0] === 1) && after === seen.length, { seen, after }); }
  check('no reported errors', reports.length === 0, reports.slice(0, 3));
{ const { sunAir } = await import(lib('render/sun-air.js')), up = (deg) => sunAir(Math.sin(deg * Math.PI / 180));
  check('SA1 a sun coloured by the air: itself when high, orange when low, and once set no light at all is left (its strength, so no shadows and no lit water)', up(90).left === 1 && up(5).tint[2] < 0.3 && up(5).left > 0.4 && up(-5).left === 0 && up(-5).tint.every(Number.isFinite), [up(90), up(5), up(-5)]); }
} catch (e) { check('ran', false, e?.stack ?? String(e)); }

if (S.fail) { console.log('\n  last sky lines:'); for (const l of log.slice(-15)) console.log(`    ${l.slice(0, 170)}`); }
S.done();
