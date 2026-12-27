// Engine sky controller — deliberate built-in default (three.js SkyMesh, or sky-color.js's dome when the world picks its
// own sky colour) with optional lazy-loaded cinematic -extras (/library/eidoverse/sky_worlds.js, sky_system.js,
// weather_system.js, ringworld.js, ...). When -extras are not installed (404), the engine stays on SkyMesh cleanly
// without treating their absence as a GPU fault.
import { THREE, TSL, scene, sun, hemi, renderer, camera, restScene, REST } from '../core.js';
import { report, bus, tee, teeNow, CONFIG } from '../base.js';
import { reportSimplified, clearSimplified } from '../ui/graphics-notice.js';
import { serverNow } from '../server-clock.js';
import { loadEidoModule, primeFiles, listLibrary, fetchBytes } from '../assets.js';
import { markPhase } from '../boot.js';
import { bandCuts, bandedBakeRender, bakeGeneration } from './sky-baked.js';
import { bakedDomeObject } from './sky-baked.js';
import { BAKE_INTERCEPT, attachBakedDome, detachBakedDome, updateBakedDome, bakedActive, requestBake, holdLiveDomes, releaseLiveDomes, liveDomesHeld, takeHeldDomes,
  envTexture, adoptEnvironment, paintEnvironment, paintSkyEnvironment, whenBakeReady, bakedRefreshing } from './sky-baked.js';
import { beginWork } from '../render/load-work.js';
import { setTonemap } from '../render/tonemap.js';
import { setAdjustments } from '../render/adjust.js';
import { setGlow, setAutoExposure, setSsao, setSsil, settleExposure } from '../render/post.js';
import { makeSwapChain, SHOWN_UNKNOWN } from './sky-swapchain.js';
import { serializeBakes as serializeBakesWith, BAKE_GUARD, BAKE_AFTER, BAKE_HELD } from './sky-bake-lock.js';
import { showInterimSky, interimSkyObject, updateInterimSky, hideInterimSky, interimSkyShown } from './sky-interim.js';
import { setSkyColor, skyColorOn, skyColorKey, setBrightness, horizonAt, softAt, detailedSkyOptions, dressDetailedSky, showColorSky, updateColorSky, hideColorSky, colorSkyObject, colorSkyReflected, standInReflected } from './sky-color.js';
import { colorProblem, skyBrightness } from '../../../shared/gradient.js';
import { busy as loadingBusy } from '../render/frame-budget.js';
import { showConstructSky, hideConstructForWater } from './default-sky.js';
import { setFogLayer } from '../render/air-fog.js';
import { updateSkyFog, hideSkyFogForWater } from './sky-fog.js';
import { bootDone } from '../boot.js';
import { setDayness, releaseForeignLights } from '../render/light-rig.js';
import { warm, P_AMBIENT } from '../render/warm-queue.js';
import { WEATHERS, CLOUDS, effectiveSky, hoursAt, skyTicks } from '../../../shared/forecast.js';
import { claimUnowned, releaseHook } from '../render/auto-hooks.js';
import { rainSurfaceAt } from '../terrain.js';
import { settings } from '../settings.js';

// the environment exists from the first frame (black) so every material's lighting graph is born with its env branch;
// flipping null→texture later would recompile every PBR material. Bakes change the content, never the object.
scene.environment = envTexture();

let impl = null;
let skyApi = null;
let skyInner = null;
let skyMesh = null;
// the skymesh-path fill light is born eagerly: a light appearing later recompiles every lit material
const fillLight = new THREE.DirectionalLight(0xffffff, 0);
scene.add(fillLight);
// the world's own ambient (environment.ambientLight*: Godot's, the light that is not the sky's), born at 0 for the same
// reason. Not three's scene.environment (the line above it): that is the sky's baked image light, and stays the sky's
const worldAmbient = new THREE.AmbientLight(0x000000, 0);
scene.add(worldAmbient);
// Godot's mix takes in the sky's diffuse image light too (scene_forward_clustered.glsl:1599-1607: the radiance map at
// full roughness is in the mix, the reflections are not). three adds scene.environment's irradiance unscaled, so the
// EnvironmentNode a lit material builds from the scene's environment scales its irradiance by the share; a material's
// own envMap, and every reflection, are left alone. Absent from a node-less three (the tests' 'three').
const SKY_SHARE = THREE.EnvironmentNode && TSL?.uniform ? TSL.uniform(1).setGroup(TSL.renderGroup) : { value: 1 };   // renderGroup: read every frame
// 1 under a basic sky (SkyMesh, a coloured one): its image is what metal and glossy things reflect, and nothing else. Its light
// on everything is the hemisphere's already, so the image's diffuse would count it twice; and the faint sheen three gives a
// matte surface is left out too, so a world lit by these skies keeps the brightness it had when they reflected nothing.
// Godot (ambient_light_source, reflected_light_source) and Unity (Environment Lighting, Environment Reflections) keep
// the two apart in the same way.
const SKY_MIRROR = THREE.EnvironmentNode && TSL?.uniform ? TSL.uniform(0).setGroup(TSL.renderGroup) : { value: 0 };
const GLOSS = [0.25, 0.6];   // the roughness a surface that is no metal stops reflecting a basic sky over
if (THREE.EnvironmentNode && THREE.MeshStandardNodeMaterial) {
  class SkyShareEnvironmentNode extends THREE.EnvironmentNode {
    setup(builder) {
      // iblIrradiance stays whole (three's multiscatter reflections read it too); the diffuse loses (1 - share) of it through
      // `irradiance`, which three's indirectDiffuse weighs with the same Lambert × (1 - dielectric scattering)
      const ctx = builder.context, all = ctx.iblIrradiance;
      const seen = ctx.radiance; ctx.radiance = TSL.vec3().toVar('skyRad');
      ctx.iblIrradiance = TSL.vec3().toVar('skyIbl'); super.setup(builder);
      const keep = TSL.mix(1, TSL.max(TSL.metalness, TSL.float(1).sub(TSL.smoothstep(GLOSS[0], GLOSS[1], TSL.roughness))), SKY_MIRROR).toVar();
      seen.addAssign(ctx.radiance.mul(keep)); ctx.radiance = seen;
      all.addAssign(ctx.iblIrradiance.mul(keep)); ctx.irradiance.addAssign(ctx.iblIrradiance.mul(SKY_SHARE.sub(keep))); ctx.iblIrradiance = all;
    }
  }
  const standardEnv = THREE.MeshStandardNodeMaterial.prototype.setupEnvironment;
  THREE.MeshStandardNodeMaterial.prototype.setupEnvironment = function (builder) {
    const n = standardEnv.call(this, builder);
    return n && !this.envNode && !this.envMap && n.constructor === THREE.EnvironmentNode ? new SkyShareEnvironmentNode(n.envNode) : n;
  };
}
// The plain sky darkens the whole picture towards night, by up to 22%, on top of the exposure the world's owner sets.
// ?skydim=0 leaves that out, so the two can be stood in side by side (undecided)
const DIMS = CONFIG.params.get('skydim') !== '0';
let clock = null;

// The world's `environment` component (shared/protocol/component-spec.js), Godot's single Environment: applied in one place,
// applyWorldEnvironment, over what the sky (or the construct, at rest) last wrote as its own: its hemisphere strength and
// its exposure. It runs when the environment changes and after the detailed sky's per-frame rewrite. Absent fields are the
// look before them. A preview (the sky panel's sliders) stands in until the world's own arrives.
let envLogged = {}, envPreview = null;
const env = () => envPreview ?? envLogged;
// With no sky drawn, a stored ambient colour gives all the ambient and the scene's plain sun and hemisphere are out; with none
// stored they light the world (componentspec environment.ambientLightColor)
const restDark = () => impl === null && typeof env().ambientLightColor === 'number';
let restDarkened = false;
const skyShare = () => (restDark() ? 0 : env().ambientLightSkyContribution ?? 1);
const skyOwn = { hemi: REST.hemi[2], exposure: 1, engine: null, hemiSet: null, mirror: false };   // mirror: a basic sky, whose image is only reflected; engine: the detailed sky's raw hemi; hemiSet: what this file last wrote
/** The detailed sky's own hemisphere: the engine's raw value (taken when there is none yet, or when hemi differs from what we
 *  last wrote: a frame the engine skips keeps the last, so nothing compounds) × the sky's ambient slider. */
function takeEngineHemi(ambient = 1) {
  if (hemi.intensity !== skyOwn.hemiSet) skyOwn.engine = hemi.intensity;
  skyOwn.hemi = (skyOwn.engine ?? REST.hemi[2]) * ambient;   // no engine value yet and nothing new written: the rest hemisphere, never our own write
}
const fogOwn = new THREE.Color(REST.haze), fogSet = new THREE.Color();   // the sky's own fog colour (what a sky or the rest last wrote), and what this file last wrote over it
function applyWorldEnvironment() {
  const e = env(), share = skyShare();
  if (restDark()) { sun.intensity = 0; restDarkened = true; } else if (restDarkened) { restDarkened = false; if (impl === null) { sun.color.setHex(REST.sun[0]); sun.intensity = REST.sun[1]; sun.position.set(...REST.sunAt); } }   // whole: a world's own sun may hold it now, and hands back what it finds (render/active-sun.js)
  if (scene.fog) {
    scene.fog.density = e.fogDensity ?? REST.fog;
    if (!scene.fog.color.equals(fogSet)) fogOwn.copy(scene.fog.color);   // written since by a sky: its own, kept for when the world's colour is taken away
    if (typeof e.fogLightColor === 'number') scene.fog.color.setHex(e.fogLightColor); else scene.fog.color.copy(fogOwn);
    fogSet.copy(scene.fog.color);
    setFogLayer(e.fogHeight ?? 0, e.fogHeightDensity ?? 0);
  }
  // × the viewer's brightness trim (settings view.brightness, stops: theirs, never the world's). Auto exposure, when drawn,
  // multiplies this on the GPU (render/auto-exposure.js); with it off or skipped, this is the exposure
  renderer.toneMappingExposure = skyOwn.exposure * (e.tonemapExposure ?? 1) * 2 ** (settings.effective('view.brightness') ?? 0);
  setTonemap(renderer, e.tonemapMode);   // and its curve (render/tonemap.js): set together, so they change together
  setAdjustments(e);   // and its colour adjustments, after that curve (render/adjust.js)
  setGlow(e);   // and its glow (render/post.js): what is brighter than white, after this exposure
  setSsao(e);   // and its ambient occlusion (render/ao.js): only the ambient light is occluded
  setSsil(e);   // and its screen-space bounce light (render/ssil.js)
  setAutoExposure(e);   // and its auto exposure (render/post.js): × scale / the adapted luminance, on top of this exposure
  // Godot's ambient: mix(colour × energy, the sky's ambient, share): the share scales the sky's hemisphere here and its
  // image light's diffuse (SKY_SHARE); the rest is this light, the same at every hour. × π: three's indirect diffuse is
  // irradiance × albedo/π, Godot's ambient × albedo
  hemi.intensity = skyOwn.hemiSet = skyOwn.hemi * share; SKY_SHARE.value = skyOwn.mirror ? 0 : share; SKY_MIRROR.value = skyOwn.mirror ? 1 : 0;
  worldAmbient.color.setHex(e.ambientLightColor ?? 0x000000);
  worldAmbient.intensity = Math.PI * (e.ambientLightEnergy ?? 1) * (1 - share);
}
/** The world's environment as folded (state.st.environment; null = none: every field absent). */
export function applyEnvironment(e) { envLogged = e && typeof e === 'object' ? { ...e } : {}; envPreview = null; applyWorldEnvironment(); bus.emit('environment-state'); }
/** An environment nobody has logged (the sky panel's, or one somebody is dragging); null ends it. */
export function previewEnvironment(e) { envPreview = e && typeof e === 'object' ? { ...e } : null; applyWorldEnvironment(); }
export const loggedEnvironment = () => envLogged;
settings.subscribe('view.brightness', () => applyWorldEnvironment());
bus.on('world-reset', () => settleExposure());   // a new world is a new view: its first frame takes its converged exposure
let currentWorld = null;

export const skyArgs = () => clock?.args ?? {};
export const skyImpl = () => impl;
const skyQuality = () => settings.get('sky.detail');
/** The sky-owned scene roots, for the perf diagnostics' cost attribution. Read-only. */
export const skyOwnedObjects = () => skyOwned ?? [];
const hiddenForWater = new Map();
export function hideSkyForWater(hide) {
  hideConstructForWater(hide);   // the construct's own dome keeps what it was asked; it is told apart, not saved and restored
  hideSkyFogForWater(hide);
  if (hide) { for (const o of [skyMesh, colorSkyObject(), ...(skyOwned ?? []), bakedDomeObject(), interimSkyObject()]) if (o && !hiddenForWater.has(o)) { hiddenForWater.set(o, o.visible); o.visible = false; } }
  else { for (const [o, v] of hiddenForWater) o.visible = v; hiddenForWater.clear(); }
}
/** 0 at night → 1 at noon. Lamps and other night-aware things read this. */
export let dayness = 1;

export const CLOUD_QUALITY = ['off', 'low', 'medium', 'high'];
const QUALITY_OPTS = {
  off: { cloudPasses: 1 },
  low: {},
  medium: {},
  high: {},
};
// Baked-tier bake parameters ('high' is the live march). bakeEnv keys its cached graph on (W, H, passes), so a changed
// value rebuilds the march pipeline. intervalMs is the crossfade cadence. The bake is banded, so a bigger equirect
// costs bake latency, not frame rate.
const BAKED_TIERS = {
  off: { width: 1024, height: 512, cloudPasses: 1, intervalMs: 12000 },
  low: { width: 2048, height: 1024, cloudPasses: 3, intervalMs: 12000 },
  medium: { width: 4096, height: 2048, cloudPasses: 8, intervalMs: 9000 },
};
const bakeOpts = () => {
  const { width, height, cloudPasses } = BAKED_TIERS[cloudQuality] ?? {};
  // 'off' bakes no cloud branch whatever the weather (the engine respells the preset under storm/rain/overcast)
  return width ? { width, height, cloudPasses, ...(cloudQuality === 'off' ? { includeClouds: false } : {}) } : {};
};
let cloudQuality = settings.get('sky.clouds');
const BAND_BUDGET = 0.4e6;
export const getCloudQuality = () => cloudQuality;
settings.subscribe('sky.clouds', (v) => setCloudQuality(v).catch((e) => report('sky clouds', e)));

let xrPresenting = false;
let xrCappedFrom = null;
const CAP_FROM = 'high', CAP_TO = 'medium';
const vrCapApplies = () => xrPresenting && !!renderer.backend?.isWebGLBackend;
// No sky rebuild while presenting: it can hold the GPU long enough to trip the driver watchdog and lose the session.
// A quality flip or a sky-world switch waits for the exit; the world's own sky changes still apply.
let heldQuality = null;
let heldRebuild = false;
/** What the headset is holding back, for the probe and the debug panel: { quality, rebuild } or null. */
export const skyHeld = () => (heldQuality || heldRebuild ? { quality: heldQuality, rebuild: heldRebuild } : null);
let attachFailedFor = null;
let bakeRetriedFor = null;
let headsetGradient = false;
function holdLiveInHeadset() {
  if (!xrPresenting || !BAKED_TIERS[cloudQuality] || cloudQuality === 'off' || bakedActive() || attachFailedFor === skyApi) return;
  if (holdLiveDomes(skyApi, 'in a headset until the baked dome is ready') && !interimSkyShown()) { showInterimSky(skyInner?.uniforms); headsetGradient = true; }
}
let capWait = null;
const clearCapWait = () => { capWait?.off?.(); clearTimeout(capWait?.tm); capWait = null; };
bus.on('xr:state', (on) => {
  xrPresenting = !!on;
  clearCapWait();
  if (on) { headsetGradient = false; holdLiveInHeadset(); }
  else if (!interimFor) {
    releaseLiveDomes();
    if (headsetGradient && !swapping && !building) hideInterimSky();
  }
  headsetGradient = headsetGradient && !!on;
  if (!on && (heldQuality || heldRebuild) && !xrCappedFrom) {
    const q = heldQuality, w = heldRebuild; heldQuality = null; heldRebuild = false;
    tee(`[sky] VR exit: applying the sky change held during the session (${[q && `clouds → ${q}`, w && 'sky world'].filter(Boolean).join(', ')})`);
    const done = q ? setCloudQuality(q, { chosen: false }).catch((e) => report('sky held change (exit)', e)) : Promise.resolve();
    if (w) applyHeldWorldWhenUp(done);
    return;
  }
  const heldWorld = !on && heldRebuild && !!xrCappedFrom;
  if (!on) { heldQuality = null; heldRebuild = false; }
  if (on && vrCapApplies() && (pendingTier ?? cloudQuality) === CAP_FROM) {
    xrCappedFrom = CAP_FROM;
    if (pendingTier === CAP_FROM) pendingTier = CAP_TO === cloudQuality ? null : CAP_TO;
    tee(`[sky] VR on WebGL: clouds capped ${CAP_FROM} → ${CAP_TO} (baked) for the session (the saved choice stays ${CAP_FROM})`);
    bus.emit('cloud-cap', { from: CAP_FROM, to: CAP_TO });
    const w = capWait = { off: null, tm: 0 };
    const go = () => { if (capWait !== w) return; clearCapWait(); if (!xrPresenting || xrCappedFrom !== CAP_FROM) return;
      setCloudQuality(CAP_TO, { chosen: false, capFlip: true }).catch((e) => report('sky VR cap', e));
      holdLiveInHeadset();
    };
    w.off = bus.on('xr:curtain-shown', go); w.tm = setTimeout(go, 4000);
  } else if (!on && xrCappedFrom) {
    const back = xrCappedFrom; xrCappedFrom = null;
    tee(`[sky] VR exit: clouds back to ${back}`);
    bus.emit('cloud-cap', null);
    setCloudQuality(back, { chosen: false }).catch((e) => report('sky VR cap (exit)', e))
      .then(() => { if (heldWorld) applyHeldWorldWhenUp(Promise.resolve()); });
  }
});

function applyHeldWorldWhenUp(after) {
  after.then(() => whenSkyUp()).then(() => {
    if (xrPresenting) { heldRebuild = true; return; }
    tee('[sky] VR exit: applying the sky world held during the session'); skyBuilds = 0; if (clock) render();
  });
}
/** The VR cap in force, for the sky panel's note: { from, to } or null. */
export const cloudCap = () => (xrCappedFrom ? { from: xrCappedFrom, to: CAP_TO } : null);
/** What the person chose (a settings row shows this), not the level the VR cap is running meanwhile. */
export const getCloudChoice = () => xrCappedFrom ?? heldQuality ?? pendingTier ?? cloudQuality;

let phaseLog = null;
function phase(name) {
  if (!phaseLog) return;
  const now = performance.now();
  phaseLog.marks.push([name, now]);
}
function beginPhases(why) {
  const obs = typeof PerformanceObserver !== 'undefined' && PerformanceObserver.supportedEntryTypes?.includes('longtask')
    ? new PerformanceObserver((l) => { for (const e of l.getEntries()) phaseLog?.long.push([e.startTime, e.duration]); }) : null;
  try { obs?.observe({ type: 'longtask', buffered: false }); } catch { }
  phaseLog = { why, t0: performance.now(), marks: [], long: [], obs };
}
function endPhases() {
  const L = phaseLog; if (!L) return; phaseLog = null;
  L.obs?.disconnect();
  const pts = [['start', L.t0], ...L.marks, ['end', performance.now()]];
  const parts = [];
  for (let i = 1; i < pts.length; i++) {
    const [name, t] = pts[i], t0 = pts[i - 1][1];
    const lt = L.long.filter(([s0]) => s0 >= t0 && s0 < t);
    const blk = lt.reduce((a, [, d]) => a + d, 0), mx = lt.reduce((a, [, d]) => Math.max(a, d), 0);
    parts.push(`${name} ${(t - t0).toFixed(0)}ms${lt.length ? ` (long ${lt.length}×, ${blk.toFixed(0)}ms, max ${mx.toFixed(0)})` : ''}`);
  }
  const all = L.long.reduce((a, [, d]) => a + d, 0);
  tee(`[sky] rebuild (${L.why}): ${parts.join(' | ')} — main thread blocked ${all.toFixed(0)}ms total${L.obs ? '' : ' (no longtask API)'}`);
}

export async function setCloudQuality(level, { chosen = true, capFlip = false } = {}) {
  if (!CLOUD_QUALITY.includes(level)) return;
  if (level === CAP_FROM && vrCapApplies()) {
    xrCappedFrom = CAP_FROM;
    tee(`[sky] VR on WebGL: ${CAP_FROM} clouds held at ${CAP_TO} (baked) until exit`);
    bus.emit('cloud-cap', { from: CAP_FROM, to: CAP_TO });
    level = CAP_TO;
    chosen = false;
  }
  else if (chosen && xrPresenting && xrCappedFrom) { xrCappedFrom = null; bus.emit('cloud-cap', null); }
  if (chosen && level === 'off' && cloudsOffByLimit) { cloudsOffByLimit = false; bus.emit('sky-state'); }
  if (level === cloudQuality) { heldQuality = null; if (pendingTier) { pendingTier = null; tee(`[sky] queued tier cancelled: staying ${level}`); } return; }
  if (xrPresenting && !capFlip) {
    heldQuality = level;
    tee(`[sky] clouds ${cloudQuality}→${level} held until VR exit (a rebuild in the headset stalls it for seconds)`);
    bus.emit('sky-held', { quality: level });
    return;
  }
  bakeRetriedFor = null;
  // low, medium and high construct the same sky system: a switch swaps what's shown instead of re-linking identical
  // giant programs (three's WebGL backend never frees a GL program)
  if (SAME_SYSTEM.has(cloudQuality) && SAME_SYSTEM.has(level) && skyApi && impl === 'eidoverse' && !building) {
    if (interimFor) {
      pendingTier = level;
      tee(`[sky] clouds → ${level} once the sky has arrived (no rebuild)`);
      const api = skyApi;
      whenSkyUp().then(() => {
        if (skyApi !== api || pendingTier !== level) return;
        pendingTier = null;
        if (level === cloudQuality) return;
        const from = cloudQuality; cloudQuality = level;
        swapTier(from, level).catch((e) => report('sky tier swap', e));
      });
      return;
    }
    const from = cloudQuality;
    cloudQuality = level;
    return swapTier(from, level);
  }
  beginPhases(`clouds ${cloudQuality}→${level}`);
  cloudQuality = level;
  currentWorld = null;
  skyBuilds = 0;
  try { if (clock) await render(); } finally { endPhases(); }
}

// the library's sky_system.js assigns globalThis.makeSkySystem and sky_worlds.js calls it in the same breath, so
// intercepting the assignment is the only seam (the library's files stay untouched)
let _realMakeSkySystem = null;
let dressed = null;   // the library sky standing was built to draw the world's own colour (sky-color.js): what to call each frame, or null
Object.defineProperty(globalThis, 'makeSkySystem', {
  configurable: true,
  get() {
    if (!_realMakeSkySystem) return undefined;
    return (args = {}) => {
      const ours = skyColorOn() ? detailedSkyOptions() : null;   // only a world with a colour of its own pays for the hook
      const sys = _realMakeSkySystem({
        ...args,
        opts: { ...(args.opts ?? {}), ...ours, ...QUALITY_OPTS[cloudQuality] },
      });
      // at birth the system adds its domes to the scene synchronously, and the giant cloud program would hit the render
      // path next frame: pull them out in the same tick; the interim gradient stands in and finishSky decides when
      // (and whether) they are built
      const hold = (sy) => {
        dressed = ours ? dressDetailedSky(sy, () => skyApi?._internals?.wx, ours.paletteTint) : null;
        if (dressed) sy.setTime?.(nowHours());
        if (sy?.domes?.length && holdLiveDomes({ _internals: { sky: sy } }, 'from birth until the real sky is ready')) showInterimSky(sy.uniforms);
        return sy;
      };
      return typeof sys?.then === 'function' ? sys.then(hold) : hold(sys);
    };
  },
  set(fn) { _realMakeSkySystem = fn; },
});

export { WEATHERS, CLOUDS } from '../../../shared/forecast.js';
export const SKY_WORLDS = ['earth'];
const KNOWN_HEAVY = ['ringworld', 'shieldworld'];

/** Apply the world's folded sky. `ts` is the server stamp, which makes every client's sun agree without the server
 *  simulating anything; folded args carry their own, the param is for un-folded callers. */
export async function applySky(args = {}, ts) {
  clock = { args: { ...args }, t0: args.ts ?? ts ?? serverNow() };
  logged = { args: clock.args, t0: clock.t0 };
  previewing = false;
  await render();
}

let painted = null;   // what is painted in the environment now, when it is not the detailed sky's bake
const BLACK = Object.freeze([0, 0, 0]);
/** No sky at all (the construct: a world with no sky of its own, on the default ground). Whatever sky was drawn is
 *  taken down and the scene stands at rest, as it does before a first sky: core.js REST. Queued behind any sky being
 *  drawn, and dropped if a sky is asked for again before its turn. */
export function clearSky() {
  clock = null; logged = null; previewing = false;
  const clear = () => {
    if (clock) return;
    if (skyApi || skyOwned.length) teardownSky();
    skyApi = null; currentWorld = null; impl = null; interimFor = null; hideInterimSky(); markSkyUp();
    disposeSkyMesh(); clearColorSky(); setSkyColor(null);
    fillLight.intensity = 0; setDayness(null); dayness = 1;
    restScene(); skyOwn.hemi = REST.hemi[2]; skyOwn.exposure = 1; skyOwn.engine = null; skyOwn.mirror = false; applyWorldEnvironment(); painted = 'construct'; paintEnvironment(REST.env.top, REST.env.horizon, REST.env.bottom); showConstructSky(true); resolveSkyWarm();
    bus.emit('sky-state');
  };
  renderChain = renderChain.then(clear, clear);
  return renderChain;
}

/** A sky nobody has logged (the sky panel's, or one somebody is dragging): same path, no new epoch. */
export async function previewSky(args) {
  clock = { args: { ...args }, t0: args.ts ?? clock?.t0 ?? serverNow() };
  previewing = true;
  await render();
}

let logged = null, previewing = false, rendering = 0;
export const loggedSky = () => logged;
export const skyPreviewing = () => previewing;
let arriving = false;
bus.on('sky-busy', (b) => { arriving = !!b; bus.emit('sky-state'); });
bus.on('ground-changed', () => { skyApi?.invalidateGround?.(); });
const LOAD_SHOW_MS = 400;
let renderSince = 0;
export const skyRendering = () => arriving || (rendering > 0 && performance.now() - renderSince >= LOAD_SHOW_MS);
/** True only when the detailed sky fell back due to a GPU/shader limit (never when optional -extras are simply absent). */
export const skyDegraded = () => degrade >= 2;
/** False once optional -extras sky modules (eidoverse/sky_worlds.js) were found absent (404) on this server. */
export const skyExtrasAvailable = () => !extrasUnavailable;

function nowHours() {
  return clock ? hoursAt({ ...clock.args, ts: clock.t0 }, serverNow()) : 12;
}

// How far the sky has been degraded to keep it working on this GPU: 0 = as configured; 1 = the light cache off (it uses
// textureStore, which some WebGPU layouts refuse; below 'high' it is off already, so this changes only 'high'; the
// density cache stays on either way); 2 = three's SkyMesh.
let degrade = 0;
let extrasUnavailable = false;
let skyBuilds = 0;
const MAX_SKY_BUILDS = 2;

let renderChain = Promise.resolve();
function render() {
  bus.emit('sky-state');
  if (rendering++ === 0) {
    renderSince = performance.now();
    const at = renderSince;
    setTimeout(() => { if (rendering > 0 && renderSince === at) bus.emit('sky-state'); }, LOAD_SHOW_MS + 10);
  }
  renderChain = renderChain.then(renderOnce, renderOnce);
  const done = () => { rendering--; bus.emit('sky-state'); };
  renderChain.then(done, done);
  return renderChain;
}

function disposeSkyMesh() {
  if (!skyMesh) return;
  hiddenForWater.delete(skyMesh);
  skyMesh.removeFromParent();
  skyMesh.geometry?.dispose?.();
  skyMesh.material?.dispose?.();
  skyMesh = null;
}
function clearColorSky() {
  const o = colorSkyObject();
  if (o) hiddenForWater.delete(o);
  hideColorSky();
}

async function renderOnce() {
  const a = clock?.args;
  if (!a) return;
  showConstructSky(false);   // a sky is about to be drawn: the construct's own is not seen under it
  setSkyColor(a.color == null || colorProblem(a.color) ? null : a.color);   // a bad preview draws the sky's own colours
  if (a.system === 'skymesh' || extrasUnavailable || degrade >= 2) {
    if (skyApi || skyOwned.length) { teardownSky(); skyApi = null; currentWorld = null; }
    await renderPlainSky(a);
    return markPhase('sky', 1);
  }

  {
    while (degrade < 2 && skyBuilds < MAX_SKY_BUILDS) {
    try {
      await renderEidoverse(a);
      return;
    } catch (e) {
      const why = e?.message ?? String(e);
      if (e?.status === 404 || /module sky_worlds\.js:\s*404/.test(why)) {
        extrasUnavailable = true;
        tee('[sky] optional detailed sky extras not installed — using built-in SkyMesh default');
        skyApi = null;
        currentWorld = null;
        break;
      }
      if (e?.skyUnsupported) {
        degrade = 2;
        console.warn('[sky]', why);
        clearSimplified('budget-sky');
        reportSimplified('sky-unsupported', { what: 'sky', why: 'simpler path on this GPU' });
        bus.emit('sky-degraded', { msg: why, cut: { id: 'sky-unsupported', what: 'sky', why: 'simpler path on this GPU' } });
        break;
      }
      const storage = /storageTexture|textureStore|storage texture/i.test(why);
      if (degrade === 0 && storage) {
        console.warn('[sky] GPU cache unsupported here — retrying without it:', why);
        clearSimplified('budget-sky');
        reportSimplified('sky-lighting', { what: 'sky lighting', why: 'simpler path on this GPU' });
        bus.emit('sky-degraded', { msg: 'this GPU cannot do the sky\'s cached lighting — running the simpler path', cut: { id: 'sky-lighting', what: 'sky lighting', why: 'simpler path on this GPU' } });
      } else {
        report('eidoverse sky (falling back)', e);
      }
      skyBuilds++;
      degrade++;
      skyApi = null;
      currentWorld = null;
    }
    }
    releaseForeignLights();
    interimFor = null; hideInterimSky(); markSkyUp();
    await renderPlainSky(a);
    markPhase('sky', 1);
  }
}

async function primeFor(world, wantAudio) {
  const MODULES = [
    'eidoverse/sky_system.js', 'eidoverse/weather_system.js', 'eidoverse/cloud_spatial.js',
    'eidoverse/ringworld.js', 'eidoverse/redgiant.js', 'eidoverse/asteroid_moon.js',
    'eidoverse/weather_audio.js',
  ];
  const [skyFiles, particles] = await Promise.all([
    listLibrary('eidoverse/assets/sky'),
    listLibrary('eidoverse/assets/particle_textures'),
  ]);
  if (!skyFiles || !particles) {
    // the engine reads its assets synchronously, so the client must list them first (/library-list)
    const e = new Error('this world\'s sequencer is older than this client (no /library-list) — detailed sky unavailable');
    e.skyUnsupported = true;
    throw e;
  }
  const wanted = skyFiles.map((f) => f.path).filter((p) => {
    if (p.includes('/audio/')) return wantAudio;
    if (p.includes('/celestial/')) return world !== 'earth';
    return true;
  });
  const missing = await primeFiles([...MODULES, ...wanted, ...particles.map((f) => f.path)]) ?? [];
  return wantAudio && wanted.some((p) => p.includes('/audio/') && !missing.includes(p)) && !missing.includes('eidoverse/weather_audio.js');
}

let building = null;

let _skyWarmResolve = null;
const _skyWarmDone = new Promise((r) => { _skyWarmResolve = r; });
function resolveSkyWarm() { _skyWarmResolve?.(); _skyWarmResolve = null; }
export const whenSkyWarm = () => _skyWarmDone;

// what the last sky build put into the scene: makeSky's api has no dispose, so the sky owns what its builder ADDED.
// The builder is handed skyScene, the scene behind a recorder: an add through it while a build is in flight is the
// build's. Not a diff of the scene's roots: the build is async, and whatever the world added meanwhile (a building, the
// water, a draw batch) would become the sky's, hidden under water and disposed with it.
let skyOwned = [];
let autoSystemsOwned = [];
let buildAdds = null;   // the roots the build in flight has added through skyScene; null when none is recording
// One proxy for the life of the page: the library keys its one-weather-per-scene registry on the scene it is handed,
// and the light rig's weather seam (light-rig.js proxyFor) wraps this one in turn, so its adds arrive here too.
const skyScene = new Proxy(scene, {
  get(t, prop) {
    if (prop === 'add') return (...objs) => { if (buildAdds) for (const o of objs) buildAdds.add(o); t.add(...objs); return skyScene; };
    const v = t[prop];
    return typeof v === 'function' ? v.bind(t) : v;
  },
  set(t, prop, val) { t[prop] = val; return true; },   // writes land on the real scene (scene.environment)
});

function snapshotSceneOwnership() {
  buildAdds = new Set();
  return {
    before: new Set(scene.children),
    adds: buildAdds,
    autos: new Set(globalThis._autoParticleSystems ?? []),
  };
}
// the world's marks, kept as a second fence: nothing wearing one is the sky's, however it arrived
const worldMarked = (c) => c.userData?.entityId || c.userData?.isBody || c.userData?.skyExempt || c.userData?.isDebug;
function claimSkyAdditions(snap) {
  if (buildAdds === snap.adds) buildAdds = null;   // the build is over: what the library adds later (a strike's scorch) is its own to remove
  const fresh = scene.children.filter((c) => !snap.before.has(c) && !worldMarked(c));
  skyOwned = fresh.filter((c) => snap.adds.has(c));
  // the rest is the world's. Named in the log, because something the library added by another way in would be here too, unowned
  const others = fresh.filter((c) => !snap.adds.has(c));
  if (others.length) tee(`[sky] ${others.length} root(s) the world added during the build, not the sky's: ${others.slice(0, 6).map((c) => c.name || c.type).join(' ')}`);
  autoSystemsOwned = claimUnowned(snap.autos);
}
function teardownSky({ rebuilding = false } = {}) {
  skyOwn.engine = null;   // the next engine's raw hemisphere is its own
  dressed = null;
  interimFor = null; pendingTier = null; swaps.reset(); markSkyUp();
  if (rebuilding && skyInner?.uniforms) showInterimSky(skyInner.uniforms); else hideInterimSky();
  const held = takeHeldDomes();
  releaseForeignLights();
  detachBakedDome();
  // the engine's own dispose is the only path to its env target, bake target and textures
  if (skyInner) skyInner.__dead = true;
  try { skyInner?.dispose?.(); } catch (e) { console.warn('[sky] engine dispose', e?.message ?? e); }
  try { skyInner?.__disposeKeptBakes?.(); } catch (e) { console.warn('[sky] kept bake graphs', e?.message ?? e); }
  skyInner = null;
  for (const o of skyOwned) {
    hiddenForWater.delete(o);
    scene.remove(o);
    o.traverse?.((n) => {
      n.geometry?.dispose?.();
      const m = n.material;
      if (Array.isArray(m)) m.forEach((x) => x?.dispose?.());
      else m?.dispose?.();
    });
  }
  for (const d of held) if (!skyOwned.includes(d)) { d.removeFromParent?.(); d.geometry?.dispose?.(); d.material?.dispose?.(); }
  skyOwned = [];
  for (const h of autoSystemsOwned) releaseHook(h, globalThis._autoParticleSystems);
  autoSystemsOwned = [];
}

async function renderEidoverse(a) {
  if (a.world && KNOWN_HEAVY.includes(a.world)) {
    console.warn(`[sky] "${a.world}" is disabled here (too heavy for a live client) — using earth`);
  }
  const world = SKY_WORLDS.includes(a.world) ? a.world : 'earth';
  const wantAudio = Boolean(a.audio);

  if (building) {
    await building.catch(() => {});
  }
  const undressed = skyColorOn() && !dressed;   // built before this world had a colour of its own: the shader has to be built with it, once
  if (skyApi && (currentWorld !== world || undressed) && currentWorld !== null && xrPresenting) {
    heldRebuild = true;
    tee(`[sky] ${undressed ? 'the sky colour' : `sky world ${currentWorld}→${world}`} held until VR exit`);
    applyLive(a);
    return;
  }
  const fresh = !skyApi || currentWorld !== world || undressed;
  if (fresh) {
    if (undressed) setBrightness(skyBrightness(62 * Math.sin(((nowHours() - 6) / 12) * Math.PI)));   // the library's own sun height, for the stand-in
    const work = beginWork('sky build');
    building = buildSky(a, world, wantAudio).finally(() => work.end());
    try { await building; } finally { building = null; }
  }
  applyLive(a);
  if (fresh) unlit = skyApi;   // lit in updateSky: the weather writes its colours once a frame
  if (fresh && (holdLiveDomes(skyApi, 'until the real sky is ready') || liveDomesHeld())) {
    interimFor = skyApi;
    showInterimSky(skyInner?.uniforms);
    if (!BAKED_TIERS[cloudQuality] && !bootDone()) await Promise.race([prebuildCapBake(skyApi), new Promise((r) => setTimeout(r, 40000))]);
    resolveSkyWarm();
    finishSky(skyApi).catch((e) => report('sky finish', e));
    return;
  }
  if (interimFor) return;
  holdLiveInHeadset();
  const bake = beginWork('sky bake');
  phase('apply');
  try { await ensureSkyBake(); } finally { bake.end(); }
  phase('bake');
  if (bakedActive()) await whenBakeReady();
  if (fresh && refusedBuild !== skyApi) hideInterimSky();
  resolveSkyWarm();
}

async function finishSky(api) {
  phase('apply');
  await worldSettled();
  if (skyApi !== api) return;
  if (pendingTier) { tee(`[sky] arriving as ${pendingTier} (chosen while the sky was loading)`); cloudQuality = pendingTier; pendingTier = null; }
  const bake = beginWork('sky bake');
  if (!BAKED_TIERS[cloudQuality]) {
    ensureSkyBake().catch((e) => report('sky env bake', e)).finally(() => bake.end());
  } else {
    try { await ensureSkyBake(); } finally { bake.end(); }
  }
  phase('bake');
  if (bakedActive()) await whenBakeReady();
  if (refusedBuild === api) return keepRefusedRung(api);
  if (!bakedActive() && skyApi === api) await compileLiveDomes();
  if (skyApi !== api) return;
  if (refusedBuild === api) return keepRefusedRung(api);
  if (!bakedActive() && pendingTier && BAKED_TIERS[pendingTier]) {
    tee(`[sky] arriving as ${pendingTier} (chosen while the live domes compiled): baked, the live march never shown`);
    cloudQuality = pendingTier; pendingTier = null;
    bakePending = true;
    const late = beginWork('sky bake');
    try { await ensureSkyBake(); } catch (e) { report('sky bake', e); } finally { late.end(); }
    if (bakedActive()) await whenBakeReady();
    if (skyApi !== api) return;
    if (refusedBuild === api) return keepRefusedRung(api);
  }
  if (!bakedActive()) releaseLiveDomes();
  interimFor = null;
  hideInterimSky();
  tee(`[sky] the real sky is up (${bakedActive() ? 'baked dome' : 'live domes'}); the interim gradient is gone`);
  markSkyUp();
  if (!BAKED_TIERS[cloudQuality] && capPrebuiltFor !== api) prebuildCapBakeWhenHeadset(api);
}

/** This sky's own colours before (or without) a bake, dimmed underfoot as the gradient that stands in for it is drawn (sky-interim.js); null until it has them. */
function standInColours() {
  const own = skyColorOn() && skyInner?.state?.palette, top = own ? own.zen : skyInner?.uniforms?.zenith?.value?.toArray?.(), horizon = own ? own.hor : skyInner?.uniforms?.horizon?.value?.toArray?.();
  return top && horizon ? { top, horizon, below: horizon.map((v) => v * 0.55) } : null;
}
let unlit = null;   // the sky that hasn't lit the world yet
/** The world's light from this sky until its bake has drawn it (ensureSkyBake), seconds after people are in: without it they arrive in
 *  a world the sky does not light, and see it come on. `painted` is not set: this is the detailed sky's light, not a paint to clear. */
function firstLight() {
  if (unlit !== skyApi) return;
  unlit = null; const c = standInColours(); if (c) paintEnvironment(c.top, c.horizon, c.below);
}
/** No bake is coming, so what stands in for this sky is what its metal reflects. */
function reflectStandIn() {
  const c = standInColours();
  if (c) reflectSky('stand-in', `refused ${skyColorKey()}`, standInReflected(c.top, c.horizon), { below: c.below });
}
function keepRefusedRung(api) {
  if (refusedRung !== 'gradient' || skyApi !== api) return;
  interimFor = null;
  reflectStandIn();
  markSkyUp();
  announceBusy();
  tee('[sky] the real sky is up (the plain gradient: the cloudless shader was over the shader budget)');
}

let capPrebuiltFor = null;
const headsetPresent = async () => { try { return !!(await navigator.xr?.isSessionSupported?.('immersive-vr')); } catch { return false; } };
async function prebuildCapBake(api) {
  if (capPrebuiltFor === api || !(await headsetPresent())) return;
  if (skyApi !== api || BAKED_TIERS[cloudQuality] || xrPresenting) return;
  capPrebuiltFor = api;
  const wanted = () => skyApi === api && !BAKED_TIERS[cloudQuality] && !xrPresenting;
  if (!(await prebuildBakeProgram(BAKED_TIERS[CAP_TO].cloudPasses, {}, wanted)) && capPrebuiltFor === api) capPrebuiltFor = null;
}
async function prebuildCapBakeWhenHeadset(api) {
  if (!(await headsetPresent())) return;
  await new Promise((r) => setTimeout(r, 15000));
  await prebuildCapBake(api);
}
/** Compile a bake program (the given pass count) without touching the sky's own env target. Exported for probes. */
export async function prebuildBakeProgram(cloudPasses, opts = {}, stillWanted = null) {
  const api = skyApi, sys = skyInner;
  if (!api?.bakeEnv || !sys) return false;
  const t0 = performance.now();
  const lock = sys.__withBakeLock ?? ((fn) => fn());
  let ran = false;
  await lock(async () => {
    if (sys.__dead) return;
    if (stillWanted && !stillWanted()) { tee('[sky] the VR cap\'s bake prebuild: no longer wanted when its turn came (skipped)'); return; }
    ran = true;
    const keepT = sys._envTarget, keepFb = sys._envFbNode?.value;
    sys._envTarget = null;
    try {
      await api.bakeEnv({ width: 64, height: 32, cloudPasses, ...opts, [BAKE_HELD]: true });
    } catch (e) { ran = false; report('sky prebuild', e); }
    finally {
      const tmp = sys._envTarget;
      sys._envTarget = keepT;
      if (sys._envFbNode && keepFb !== undefined) sys._envFbNode.value = keepFb;
      if (tmp && tmp !== keepT) tmp.dispose();
    }
    await globalThis.__syncGate?.whenGiantLinked?.();
  });
  if (!ran) return false;
  tee(`[sky] headset present: the VR cap's bake program (${cloudPasses} passes) prebuilt on the desktop in ${(performance.now() - t0).toFixed(0)} ms`);
  return true;
}

let interimFor = null;
let pendingTier = null;
let skyUpResolve = null, skyUpP = null;
function whenSkyUp() {
  if (!interimFor) return Promise.resolve();
  if (!skyUpP) skyUpP = new Promise((r) => { skyUpResolve = r; });
  return skyUpP;
}
function markSkyUp() { const r = skyUpResolve; skyUpResolve = null; skyUpP = null; r?.(); }
async function worldSettled() {
  const t0 = performance.now(); let calm = 0;
  while (performance.now() - t0 < 60000) {
    if (bootDone() && !loadingBusy()) { if (++calm >= 4) break; } else calm = 0;
    await new Promise((r) => setTimeout(r, 250));
  }
  teeNow(`[sky] world settled after ${((performance.now() - t0) / 1000).toFixed(1)} s: compiling the sky now`);
}
let swapping = 0, busyShown = false;
function announceBusy() {
  const b = (interimSkyShown() && !(refusedRung === 'gradient' && refusedBuild === skyApi)) || swapping > 0 || bakedRefreshing();
  if (b !== busyShown) { busyShown = b; bus.emit('sky-busy', b); }
}
bus.on('sky-interim', announceBusy);
bus.on('sky-refreshing', announceBusy);
export const skyBusy = () => busyShown;
/** Probes only: the api and the engine object. */
export const skyForProbe = () => ({ api: skyApi, sys: skyInner });
// The engine keeps one bake graph (sys._envBake) and disposes it whenever a bake with another key arrives, evicting
// the giant bake program on every switch. three frees a program only when unused, so evicted graphs are kept (dispose
// deferred, one per key) and a rebuild is a program-cache hit; all go at teardown. One bake at a time: sky-bake-lock.js.
const serializeBakes = (sys) => serializeBakesWith(sys, { log: (l) => tee(l), report });
function retainBakeGraphs(sys) {
  if (!sys || Object.getOwnPropertyDescriptor(sys, '_envBake')?.get) return;
  let cur = sys._envBake ?? null;
  const kept = new Map();
  const keep = (b) => {
    if (!b || b.__realDispose) return b;
    b.__realDispose = b.dispose.bind(b);
    b.dispose = () => {
      const old = kept.get(b.key);
      if (old && old !== b) old.__realDispose();
      kept.set(b.key, b);
    };
    return b;
  };
  keep(cur);
  Object.defineProperty(sys, '_envBake', { configurable: true, get: () => cur, set: (b) => { cur = keep(b); } });
  sys.__keptBakeKeys = () => [...kept.keys()];
  sys.__disposeKeptBakes = () => { for (const b of new Set([...kept.values(), cur])) b?.__realDispose?.(); kept.clear(); cur = null; };
}
const SAME_SYSTEM = new Set(['low', 'medium', 'high']);
const swaps = makeSwapChain({ inner: (from, to) => swapTierInner(from, to), want: () => cloudQuality, api: () => skyApi, log: (l) => tee(l) });
function swapTier(from) {
  swapping++; announceBusy();
  return swaps.swap(from).finally(() => { swapping--; announceBusy(); });
}
async function swapTierInner(from, to) {
  const t0 = performance.now(), api = skyApi;
  const F = BAKED_TIERS[from], T = BAKED_TIERS[to];
  if ((F || from === SHOWN_UNKNOWN) && T) {
    detachBakedDome();
    holdLiveDomes(skyApi, 'while the sky re-bakes at the new size');
    showInterimSky(skyInner?.uniforms);
    bakePending = true;
    try { await ensureSkyBake(); } catch (e) { report('sky tier swap', e); }
    if (bakedActive()) await whenBakeReady();
    if (refusedBuild === api) return false;
    if (skyApi !== api) return false;
    if (cloudQuality !== to) return 'superseded';
    if (!bakedActive()) releaseLiveDomes();
    hideInterimSky();
  } else if (!T) {
    await compileLiveDomes();
    if (skyApi !== api || BAKED_TIERS[cloudQuality] || refusedBuild === api) return false;
    detachBakedDome();
    hideInterimSky();
    scheduleEnvBake({ force: true });
  } else {
    if (xrPresenting && holdLiveDomes(skyApi, 'in a headset until the baked dome is ready')) showInterimSky(skyInner?.uniforms);
    bakePending = true;
    try { await ensureSkyBake(); } catch (e) { report('sky tier swap', e); }
    if (bakedActive()) await whenBakeReady();
    if (refusedBuild === api) return false;
    if (skyApi !== api) return false;
    if (cloudQuality !== to) return 'superseded';
    if (!bakedActive()) releaseLiveDomes();
    hideInterimSky();
  }
  tee(`[sky] clouds ${from}→${to} without a rebuild (${(performance.now() - t0).toFixed(0)} ms)`);
  return true;
}

async function compileLiveDomes() {
  const domes = skyInner?.domes ?? [];
  const t0 = performance.now();
  // compileAsync skips invisible objects; a hidden cloud dome would otherwise link later, on the render path
  const forced = domes.filter((d) => !d.parent && !d.visible);
  for (const d of forced) d.visible = true;
  try { await Promise.all(domes.map((d) => renderer.compileAsync(d, camera, scene).catch(() => {}))); }
  finally { for (const d of forced) if (d.visible === true && !d.parent) d.visible = false; }
  tee(`[sky] live domes compiled in ${(performance.now() - t0).toFixed(0)} ms (off the render path)`);
}

async function buildSky(a, world, wantAudio) {
  {
    try { skyApi?.dispose?.(); } catch { /* the engine has none; teardownSky is the real teardown */ }
    teardownSky({ rebuilding: true });
    skyApi = null;
    // This sky writes the environment when its first bake lands, and not at all if none does. What the last sky or the
    // construct painted would stand until then, and light this one as well: black is what it starts from on a fresh join.
    if (painted) { painted = null; paintEnvironment(BLACK, BLACK, BLACK); }
    skyOwn.mirror = false;
    const ownership = snapshotSceneOwnership();
    const envKnobs = (globalThis.__ewEnv ??= {});
    envKnobs.TIER = skyQuality() === 'high' ? undefined : 'balanced';
    // the light cache (LCACHE) off by default: it writes through textureStore, which three's WebGPU backend rejects
    // with an uncatchable per-frame rejection, and it doesn't reproduce headless so it isn't feature-detected. Only the
    // light cache: CACHE=0 kills the density cache too and the sky renders black.
    envKnobs.CACHE = undefined;
    envKnobs.DCACHE = undefined;
    envKnobs.LCACHE = skyQuality() === 'high' && degrade === 0 ? undefined : '0';

    phase('teardown');
    // Load the -extras entry module first: if this server doesn't install -extras (404), we switch straight to the
    // built-in SkyMesh default without spraying 7 primeFor 404s or reporting a GPU fault.
    await loadEidoModule('sky_worlds.js');
    phase('module');
    if (typeof globalThis.makeSky !== 'function') throw new Error('sky_worlds.js exposed no makeSky');
    const audio = await primeFor(world, wantAudio);
    phase('prime');
    disposeSkyMesh();
    clearColorSky();
    forecastCursor = null; appliedWeather = null; appliedClouds = null; appliedColors = null; appliedColor = null;
    lastLiveHours = null;
    const eff0 = effectiveSky(a, serverNow());
    const w0 = (eff0.source === 'forecast' && eff0.inTransition && eff0.seg.prevState)
      ? eff0.seg.prevState : eff0.weather;
    skyApi = await globalThis.makeSky({
      scene: skyScene, camera, renderer, world,   // skyScene: what the builder adds through it is the sky's (claimSkyAdditions)
      hours: nowHours(),
      clouds: cloudQuality === 'off' ? 'clear' : (CLOUDS.includes(a.clouds) ? a.clouds : 'cumulus'),
      weather: WEATHERS.includes(w0) ? w0 : 'clear',
      sun, hemi,
      audio,
      groundHeightAt: rainSurfaceAt,
    });
    phase('makeSky');
    try { skyApi?.applyToLights?.(); } catch { }   // the engine's own setup-time lighting (sky_worlds.js): its hemisphere is then its own from the first frame
    claimSkyAdditions(ownership);
    skyInner = skyApi?._internals?.sky ?? null;
    drawRainToBeSeen(skyApi?._internals?.wx?.rain);
    retainBakeGraphs(skyInner);
    serializeBakes(skyInner);
    for (const d of skyInner?.domes ?? []) if (d && !skyOwned.includes(d)) skyOwned.push(d);
    // The clear→cloudy fence: the bake graph keys on preset !== 'clear', and the cloud-carrying graph is a giant
    // compile. On cloud-capable tiers 'clear' is always respelled as an empty cumulus (finalMul 0), so the cloud graph
    // pins at the boot bake and every later sky change is uniform writes. On the internal setter because the weather
    // system calls setClouds('clear') behind the api. The 'off' tier keeps genuine 'clear'.
    if (skyInner?.setClouds && cloudQuality !== 'off') {
      const orig = skyInner.setClouds.bind(skyInner);
      skyInner.setClouds = (kind, over) => (kind === 'clear'
        ? orig('cumulus', { ...(over ?? {}), finalMul: 0, wispOn: 0, stormCanopy: 0 })
        : orig(kind, over));
    }
    const bigDomes = new Set(skyInner?.domes ?? []);
    const warmed = new Set();
    for (const o of skyOwned) {
      if (bigDomes.has(o)) continue;
      warmed.add(o);
      await warm(`sky warm ${(o.name || o.type || 'dome').slice(0, 24)}`, async () => {
        scene.remove(o);
        try { await renderer.compileAsync(o, camera, scene).catch(() => {}); }
        finally { scene.add(o); }
      }, { p: P_AMBIENT });
    }
    tee(`[sky] build owns ${skyOwned.length}: ${skyOwned.map((o) => `${o.geometry?.type ?? o.type}${warmed.has(o) ? '=warmed' : '=later'}`).join(' ')}`);
    phase('dome-warm');
    currentWorld = world;
    impl = 'eidoverse';
    scene.background = null;

    // the first bake happens after applyLive (ensureSkyBake): makeSky's default weather 'clear' overrides the cloud
    // preset, and baking here would pin a graph with no cloud branch
    bakePending = true;
    markPhase('sky', 1);
    bus.emit('sky-ready', { impl, world });
  }

}

let refusedBuild = null;
let refusedRung = null;
function skyRoleOf(mat) {
  const s = skyInner; if (!s || !mat) return null;
  if (s._envBake?.scene?.children?.[0]?.material === mat || bakedDomeObject()?.material === mat) return 'bake';
  if ((s.domes ?? []).some((d) => d?.material === mat)) return 'dome';
  if (interimSkyObject()?.material === mat || skyOwned.some((o) => o?.material === mat)) return 'other';
  return null;
}
function onShaderRefused(rec) {
  const role = skyRoleOf(rec.material); if (!role) return false;
  rec.sky = true;
  if (role === 'other' || (role === 'dome' && cloudQuality === 'off')) return true;
  const api = skyApi;
  if (refusedBuild === api) return true;
  refusedBuild = api;
  const kb = Math.ceil(Math.max(rec.vs, rec.fs) / 1000), lim = rec.budgetKB;
  const g = globalThis.__syncGate, def = g?.defaultKB ?? 256, lowered = lim < def, pageOwn = g?.budgetSource === 'param';
  const whose = pageOwn ? `this page's WebGL limit of ${lim} KB per shader. This page set that limit with ?shaderkb.`
    : `this world's WebGL limit of ${lim} KB per shader. The owner set that limit below the engine's default of ${def} KB.`;
  if (cloudQuality !== 'off') {
    refusedRung = 'cloudless';
    clearCapWait(); heldQuality = null; if (xrCappedFrom) { xrCappedFrom = null; bus.emit('cloud-cap', null); }
    teeNow(`[sky] the ${cloudQuality} cloud shader (${kb} KB) is over the shader budget (${lim} KB, WebGL): cloudless for this visit`);
    cloudsOffByLimit = true;
    clearSimplified('budget-sky');
    reportSimplified('sky-clouds', { what: 'clouds', why: 'shader over this device’s limit' });
    bus.emit('sky-degraded', { msg: lowered || pageOwn
      ? `Clouds are off on this visit. The cloud shader is ${kb} KB, over ${whose}`
      : `Clouds are off on this visit. The engine's own cloud shader is ${kb} KB, over the WebGL limit of ${lim} KB per shader. The clouds come back when a smaller sky ships with the engine.`,
      shader: true, cut: { id: 'sky-clouds', what: 'clouds', why: 'shader over this device’s limit' } });
    setTimeout(() => { if (skyApi === api) setCloudQuality('off', { chosen: false, capFlip: true }).catch((e) => report('sky cloudless (shader budget)', e)); }, 0);
  } else {
    refusedRung = 'gradient';
    teeNow(`[sky] the cloudless sky's shader (${kb} KB) is over the shader budget (${lim} KB, WebGL): the plain gradient stands in`);
    clearSimplified('budget-sky');
    reportSimplified('sky-gradient', { what: 'sky', why: 'shader over this device’s limit' });
    bus.emit('sky-degraded', { msg: lowered || pageOwn
      ? `The sky is a plain gradient on this visit. Its shader is ${kb} KB, over ${whose}`
      : `The sky is a plain gradient on this visit. The engine's own sky shader is ${kb} KB, over the WebGL limit of ${lim} KB per shader.`,
      shader: true, cut: { id: 'sky-gradient', what: 'sky', why: 'shader over this device’s limit' } });
    showInterimSky(skyInner?.uniforms);
  }
  return true;
}
globalThis.__syncGate?.responders?.push(onShaderRefused);
let cloudsOffByLimit = false;
/** Whether the clouds are off because the shader budget refused them. */
export const cloudsOffByBudget = () => cloudsOffByLimit && cloudQuality === 'off';
/** What the shader budget did to the sky: {rung: 'cloudless' | 'gradient', current}, or null. */
export const skyShaderRefusal = () => (refusedBuild ? { rung: refusedRung, current: refusedBuild === skyApi } : null);

let bakePending = false;
async function ensureSkyBake() {
  if (!bakePending || !skyApi) return;
  bakePending = false;
  const tier = cloudQuality;
  const gen = bakeGeneration();
  const api = skyApi;
  let posted = false, baked = false;
  const post = ({ ok }) => {
    if (posted) return; posted = true;
    if (refusedBuild === api) { tee(`[sky] bake for ${tier} not attached: its shader was refused (${refusedRung === 'gradient' ? 'the gradient stands in' : 'falling to cloudless'})`); return; }
    if (ok) {
      lastBakeHours = nowHours();
      lastBakeAt = performance.now();
      if (bakeGeneration() === gen) {
        api.enableReflections?.({});
        unlit = null; adoptEnvironment();   // the engine just pointed scene.environment at its target: copy it into the persistent texture
      }
    }
    if (bakeGeneration() !== gen || skyApi !== api) return;
    if (tier !== cloudQuality) { tee(`[sky] bake for ${tier} finished after the choice moved to ${cloudQuality}: not attached (its own bake will)`); return; }
    if (!ok && BAKED_TIERS[tier]) {
      attachFailedFor = skyApi;
      if (!interimFor) releaseLiveDomes();
      if (bakeRetriedFor !== api) {
        bakeRetriedFor = api;
        tee('[sky] bake failed: no baked dome attached, the live cloud march stays; retrying once in 10 s');
        setTimeout(() => { if (skyApi !== api || tier !== cloudQuality || bakedActive()) return; bakePending = true; ensureSkyBake().catch((e) => report('sky bake retry', e)); }, 10000);
      } else tee('[sky] bake failed again: the live cloud march stays until the next cloud choice');
      return;
    }
    if (BAKED_TIERS[tier]) {
      const { cloudPasses, intervalMs } = BAKED_TIERS[tier];
      if (!attachBakedDome(api, { cloudPasses, intervalMs, noClouds: tier === 'off' })) {
        attachFailedFor = api;
        if (!interimFor) releaseLiveDomes();
        console.warn('[sky] baked dome could not attach — staying on the live cloud march');
        tee('[sky] baked dome could not attach — the live cloud march stays (in a headset too)');
      } else {
        attachFailedFor = null;
        if (headsetGradient) { headsetGradient = false; hideInterimSky(); }
      }
    } else if (!interimFor) releaseLiveDomes();
  };
  try {
    const opts = bakeOpts();
    let outer = renderer.getRenderTarget();
    let origRA = renderer.renderAsync;
    const band = CONFIG.params.get('skyband') !== '0' && opts.width
      && bandCuts(opts.width, opts.height, opts.cloudPasses ?? 8, BAND_BUDGET).length > 3;
    const strips = opts.width ? bandCuts(opts.width, opts.height, opts.cloudPasses ?? 8, BAND_BUDGET).length - 1 : 0;
    tee(`[sky] boot bake: ${band ? 'banding' : CONFIG.params.get('skyband') !== '0' ? 'one-shot, precompiled' : 'ONE-SHOT'} (skyband=${CONFIG.params.get('skyband') ?? 'default'}, ${opts.width}x${opts.height}, passes ${opts.cloudPasses ?? 8}, ${strips} strips, inner ${skyInner ? 'yes' : 'NO'})`);
    let seen = 0;
    const precompile = !band && CONFIG.params.get('skyband') !== '0';
    const interceptor = !(band || precompile) ? null : function (sc, cam) {
      if (sc !== skyInner?._envBake?.scene) { if (seen++ < 2) tee(`[sky] boot bake: a renderAsync passed through (not the bake scene: ${sc?.type ?? typeof sc}, envBake ${skyInner?._envBake ? 'set' : 'unset'})`); return origRA.call(this, sc, cam); }
      // the engine leaves its bake materials unnamed: a pipeline error then names nothing. Name them here.
      sc.traverse?.((o) => { for (const m of [].concat(o.material ?? [])) if (m && !m.name) m.name = 'sky env bake'; });
      renderer.renderAsync = origRA;
      if (precompile) {
        const target = renderer.getRenderTarget();
        const t0 = performance.now();
        const compiling = renderer.compileAsync(sc, cam);
        renderer.setRenderTarget(outer ?? null);
        return compiling.catch(() => {})
          .then(() => globalThis.__syncGate?.whenGiantLinked?.())
          .then(() => { if (globalThis.__syncGate?.isRefused?.(sc.children?.[0]?.material)) throw Object.assign(new Error('the bake shader is over the shader budget (not drawn)'), { shaderRefused: true });
            tee(`[sky] one-shot bake precompiled in ${(performance.now() - t0).toFixed(0)} ms`); renderer.setRenderTarget(target); return origRA.call(renderer, sc, cam); });
      }
      const target = renderer.getRenderTarget();
      renderer.setRenderTarget(outer ?? null);
      const t0 = performance.now();
      const hidden = renderer.xr?.isPresenting ? (skyApi?._internals?.sky?.domes ?? []).filter((d) => d?.parent).map((d) => [d, d.parent]) : [];
      for (const [d, p] of hidden) p.remove(d);
      return bandedBakeRender(renderer, sc, cam, target, { cloudPasses: opts.cloudPasses ?? 8, passTexelBudget: BAND_BUDGET, budget: true, alive: () => bakeGeneration() === gen, sys: skyInner })
        .then((n) => { const l = `[sky] boot bake banded: ${n} bands over ${(performance.now() - t0).toFixed(0)} ms`; console.log(l); tee(l); renderer.setRenderTarget(target); })
        .finally(() => { if (bakeGeneration() === gen) for (const [d, p] of hidden) if (!d.parent) p.add(d); });
    };
    const install = interceptor && (() => { origRA = renderer.renderAsync; outer = renderer.getRenderTarget(); renderer.renderAsync = interceptor;
      return () => { if (renderer.renderAsync === interceptor) renderer.renderAsync = origRA; }; });
    await api.bakeEnv?.({ ...opts, ...(install ? { [BAKE_INTERCEPT]: install } : {}), [BAKE_AFTER]: post });
    baked = true;
  } catch (e) { console.warn('sky reflections unavailable', e); tee(`[sky] boot bake failed: ${e?.message ?? e}`); }
  post({ ok: baked, skipped: false });
}

let lastBakeHours = null;
let lastBakeAt = 0;
let bakeTimer = null;
const BAKE_MIN_GAP_MS = 900;
const BAKE_HOUR_DELTA = 0.25;

function scheduleEnvBake({ force = false } = {}) {
  const h = nowHours();
  if (!force && lastBakeHours !== null && Math.abs(h - lastBakeHours) < BAKE_HOUR_DELTA
      && Math.abs(h - lastBakeHours) < 12) return;
  clearTimeout(bakeTimer);
  const wait = Math.max(0, BAKE_MIN_GAP_MS - (performance.now() - lastBakeAt));
  bakeTimer = setTimeout(runEnvBake, wait + 60);
}

async function runEnvBake() {
  if (!skyApi?.bakeEnv) return;
  if (bakedActive()) return requestBake();
  if (BAKED_TIERS[cloudQuality] || interimFor) return;
  tee(`[sky] env re-bake (${cloudQuality} tier, live env)`);
  lastBakeAt = performance.now();
  lastBakeHours = nowHours();
  const api = skyApi;
  const stillLive = () => skyApi === api && !bakedActive() && !BAKED_TIERS[cloudQuality] && !interimFor;
  let called = false;
  const adopt = ({ ok }) => {
    if (called) return; called = true;
    if (!ok || refusedBuild === api) return;
    api.enableReflections?.({});
    adoptEnvironment();
  };
  try {
    await api.bakeEnv({ ...bakeOpts(), [BAKE_GUARD]: stillLive, [BAKE_AFTER]: adopt });
    adopt({ ok: true });
  } catch (e) {
    console.warn('[sky] env re-bake failed', e?.message ?? e);
  }
}

// The library's drops are 15 cm long, a pixel wide at ten metres and the ground's own grey: rain nobody could see.
// Each is drawn as the streak a camera sees, longer and paler; how many fall, where and how fast stay the library's.
const STREAK = { wide: 1.5, long: 4.5, opacity: 2.5, pale: 2.4 };
function drawRainToBeSeen(rain) {
  const m = rain?.material; if (!m?.opacityNode || !m.colorNode) return;
  rain.geometry.scale(STREAK.wide, STREAK.long, 1);
  m.opacityNode = m.opacityNode.mul(STREAK.opacity).min(0.72); m.colorNode = m.colorNode.mul(STREAK.pale);
}

let forecastCursor = null;
let appliedWeather = null;
let appliedClouds = null;
let appliedColors = null;
let appliedColor = null;
let lastLiveHours = null;
function applyLive(a) {
  if (!skyApi) return;
  const h = nowHours();
  skyApi.setTime?.(h);
  if (!bakedActive() && !BAKED_TIERS[cloudQuality] && !interimFor) scheduleEnvBake();
  let changed = false;
  if (lastLiveHours !== null) {
    const d = Math.abs(h - lastLiveHours);
    if (Math.min(d, 24 - d) > 0.75) changed = true;
  }
  lastLiveHours = h;
  const clouds = cloudQuality === 'off' ? 'clear'
    : (a.clouds && CLOUDS.includes(a.clouds) ? a.clouds : null);
  if (clouds && clouds !== appliedClouds) {
    skyApi.setClouds?.(clouds);
    appliedClouds = clouds;
    changed = true;
  }
  const eff = effectiveSky(a, serverNow(), forecastCursor);
  forecastCursor = eff.cursor;
  if (eff.weather) {
    const key = `${eff.weather}|${(eff.k ?? 1).toFixed(2)}`;
    if (key !== appliedWeather) {
      const fresh = appliedWeather === null, sameKind = appliedWeather?.split('|')[0] === eff.weather;   // only its strength moved: at once, as a drag wants
      if (fresh && eff.source === 'forecast' && eff.inTransition && eff.seg.prevState) {
        const remain = Math.max(1, (eff.seg.startMs + eff.seconds * 1000 - serverNow()) / 1000);
        skyApi.transitionTo?.(eff.weather, eff.k ?? 1, remain);
      } else if (!fresh && !sameKind && eff.seconds) {
        skyApi.transitionTo?.(eff.weather, eff.k ?? 1, eff.seconds);
      } else {
        skyApi.setWeather?.(eff.weather, eff.k ?? 1);
      }
      if (eff.source === 'forecast') {
        console.info(`[weather] ${eff.weather} (forecast — policy sky seq ${eff.seq ?? '?'} by ${eff.by ?? '?'}, seg ${eff.seg.idx})`);
      } else if (eff.source === 'manual') {
        console.info(`[weather] ${eff.weather} (manual override by ${eff.by ?? '?'} — forecast resumes at next boundary)`);
      }
      appliedWeather = key;
      changed = true;
    }
  }
  if (a.colors) {
    const cKey = JSON.stringify(a.colors);
    if (cKey !== appliedColors) {
      skyApi.setColors?.(a.colors);
      appliedColors = cKey;
      changed = true;
    }
  }
  if (skyColorKey() !== appliedColor) {
    if (appliedColor !== null) { changed = true; if (!bakedActive()) scheduleEnvBake({ force: true }); }   // the live tier's reflections wait for an hour's change otherwise
    appliedColor = skyColorKey();
  }
  dressed?.();   // before a bake reads it
  if (skyColorOn() && refusedRung === 'gradient' && refusedBuild === skyApi && !interimFor) reflectStandIn();   // the hour darkened it
  if (bakedActive() && changed) {
    requestBake();
  }

  // makeSky drives `sun` and `hemi` itself; here only what the world owns applies: the environment (exposure, fog
  // density, the constant ambient) and the lamps' day response
  applyTuning(a, Math.max(0, Math.sin(((nowHours() - 6) / 12) * Math.PI)), undefined, null, true);
}

// Where the plain skies (SkyMesh, the coloured one) put their sun: at the light the sky follows (light.skyMode light-and-sky or
// sky-only: render/active-sun.js says where it points), else where the clock has it. A followed sun's height sets the
// sky's own day as the clock's would (low is warm), by the clock curve read backwards; hours still run the weather.
let followDir = null, followDirty = false, lastFollowTick = 0;
bus.on?.('sky-follow', ({ toward }) => { followDir = toward ? new THREE.Vector3(toward[0], toward[1], toward[2]).normalize() : null; followDirty = true; });
function sunPlace(hours, azimuth) {
  if (followDir) { const elev = THREE.MathUtils.radToDeg(Math.asin(Math.max(-1, Math.min(1, followDir.y))));
    return { day: Math.max(0, Math.min(1, (elev + 8) / 68)), elev, theta: +Math.atan2(followDir.x, followDir.z).toFixed(3), sunPos: followDir.clone() }; }
  const day = Math.max(0, Math.sin(((hours - 6) / 12) * Math.PI)), elev = -8 + 68 * day, theta = azimuth ?? Math.PI;
  return { day, elev, theta, sunPos: new THREE.Vector3().setFromSphericalCoords(1, THREE.MathUtils.degToRad(90 - elev), theta) };
}
/** The built-in sky in the world's own colour (sky-color.js), in SkyMesh's place: the same sun on the same clock. */
function renderColorSky(a) {
  const prevImpl = impl; impl = 'skymesh';
  const { day, elev, theta, sunPos } = sunPlace(nowHours(), a.azimuth), bright = skyBrightness(elev), warmth = Math.pow(1 - day, 1.5);
  sun.position.copy(sunPos).multiplyScalar(60);
  sun.color.lerpColors(new THREE.Color(0xfff2e0), new THREE.Color(0xffab5e), warmth);
  showColorSky({ sunPos, sunColor: sun.color.toArray(), bright, clouds: a.clouds });
  const horizon = horizonAt(bright);
  hemi.color.setRGB(...softAt(bright), THREE.LinearSRGBColorSpace);
  hemi.groundColor.setRGB(...horizon.map((v) => v * 0.25), THREE.LinearSRGBColorSpace);
  scene.background = null;
  applyTuning(a, day, warmth, sunPos, false, { keepExposure: true, fogRgb: horizon });   // the colour darkens by its own rule, not by the exposure too
  reflectSky('colour sky', `${skyColorKey()} ${a.clouds} ${elev.toFixed(0)},${theta}`, colorSkyReflected(), { below: groundBack() });
  resolveSkyWarm();
  if (prevImpl !== impl) bus.emit('sky-ready', { impl, world: null });
}

/** Paint a basic sky into the environment, once per look (`key`: a day clock draws the sky every second, and each paint is a
 *  new blur chain for the reflections). */
function reflectSky(name, key, color, opts) {
  if (!skyOwn.mirror) { skyOwn.mirror = true; applyWorldEnvironment(); }
  const look = `${name} ${key} ${opts.below.map((v) => v.toFixed(2))}`;
  if (painted === look) return;
  paintSkyEnvironment(name, color, opts); painted = look;
}
/** What level ground sends back up under the lights now, for the lower half of a reflection: their light on it × a middle grey. */
const groundBack = () => { const up = sun.position.y / sun.position.length(), s = sun.intensity * Math.max(0, up); return ['r', 'g', 'b'].map((k) => (sun.color[k] * s + hemi.color[k] * hemi.intensity) * 0.18 / Math.PI); };

const renderPlainSky = (a) => { if (skyColorOn()) { disposeSkyMesh(); renderColorSky(a); } else { clearColorSky(); return renderSkyMesh(a); } };

async function renderSkyMesh(a) {
  const hours = nowHours();
  const prevImpl = impl;
  const { SkyMesh } = await import('three/addons/objects/SkyMesh.js');
  if (!skyMesh) {
    skyMesh = new SkyMesh();
    skyMesh.name = 'SkyMesh';
    // SkyMesh already draws on the far plane (its vertexNode sets z = w); the size is slack for the frame the eye moves
    // after updateSky (main.js system order)
    skyMesh.scale.setScalar(10000);
    skyMesh.position.copy(camera.getWorldPosition(_skyEye));
    skyMesh.material.fog = false;   // the sky is not in the weather: fogged, the dome would render as pure fog colour
    skyMesh.userData.noCamCollide = true;
    scene.add(skyMesh);
  }
  impl = 'skymesh';

  const { day, elev, theta, sunPos } = sunPlace(hours, a.azimuth);
  skyMesh.sunPosition.value.copy(sunPos);
  const warmth = Math.pow(1 - day, 1.5);
  skyMesh.turbidity.value = 6 + 7 * warmth;
  skyMesh.rayleigh.value = 1.6 + 1.6 * warmth;
  skyMesh.mieCoefficient.value = 0.004 + 0.012 * warmth;
  skyMesh.mieDirectionalG.value = 0.8;

  sun.position.copy(sunPos).multiplyScalar(60);
  sun.color.lerpColors(new THREE.Color(0xfff2e0), new THREE.Color(0xffab5e), warmth);
  hemi.color.lerpColors(new THREE.Color(0xbfd4ff), new THREE.Color(0xe0b98f), warmth * 0.85);
  hemi.groundColor.lerpColors(new THREE.Color(0x283024), new THREE.Color(0x5a4630), warmth);
  scene.background = null;

  applyTuning(a, day, warmth, sunPos);
  const disc = skyMesh.showSunDisc; disc.value = 0;   // three's own advice for an environment map: the sun light has its highlight already
  try { reflectSky('SkyMesh', `${elev.toFixed(0)},${theta}`, skyMesh.material.colorNode, { first: skyMesh.material.vertexNode, below: groundBack() }); }
  finally { disc.value = 1; }
  resolveSkyWarm();
  if (prevImpl !== impl) bus.emit('sky-ready', { impl, world: null });
}

function applyTuning(a, day, warmth = Math.pow(1 - day, 1.5), sunPos = null, skyOwnsLights = false, { keepExposure = false, fogRgb = null } = {}) {
  if (!skyOwnsLights) {
    sun.intensity = (0.4 + 2.2 * day) * (a.sun ?? 1);
    skyOwn.hemi = (0.6 + 0.4 * day) * (a.ambient ?? 1);

    fillLight.color.copy(hemi.color);
    if (sunPos) {
      fillLight.position.set(-sunPos.x, Math.max(0.35, sunPos.y), -sunPos.z).multiplyScalar(60);
    } else {
      fillLight.position.copy(sun.position).multiplyScalar(-1);
      fillLight.position.y = Math.abs(fillLight.position.y);
    }
    fillLight.intensity = 0.95 * warmth * (a.fill ?? 1);

    if (scene.fog) {
      if (fogRgb) {
        scene.fog.color.setRGB(fogRgb[0], fogRgb[1], fogRgb[2], THREE.LinearSRGBColorSpace);
      } else {
        const cool = new THREE.Color().setHSL(0.6, 0.2, 0.05 + 0.5 * day);
        const warm = new THREE.Color().setHSL(0.07, 0.32, 0.04 + 0.45 * day);
        scene.fog.color.lerpColors(cool, warm, warmth);
      }
    }
  } else {
    fillLight.intensity = 0;
  }

  skyOwn.exposure = skyOwnsLights || keepExposure || !DIMS ? 1 : 1.0 - 0.22 * warmth;
  if (skyOwnsLights) takeEngineHemi(a.ambient ?? 1);   // the detailed sky's own × its ambient slider (updateSky every frame)
  applyWorldEnvironment();

  dayness = day;
  setDayness(day);
}

let lastClockTick = 0;
let updateFailures = 0;
// the eye's world position: in XR the camera is a child of the rig, so camera.position is only the head's offset in it
// (the baked dome reads it the same way, sky-baked.js updateBakedDome)
const _skyEye = new THREE.Vector3();
export function updateSky(nowMs, t) {
  if (skyMesh) skyMesh.position.copy(camera.getWorldPosition(_skyEye));   // the sky rides the eye, so walking never reaches its edge
  updateColorSky();
  if (impl === 'eidoverse' && skyApi?.update) {
    try {
      const r = skyApi.update(t);
      if (r && typeof r.catch === 'function') r.catch(noteSkyFailure);
      else updateFailures = 0;
    } catch (e) { noteSkyFailure(e); }
    dressed?.();
    firstLight();
    // the sun/ambient sliders: the engine rewrites sun/hemi intensity every frame inside update(t), so a multiplier
    // applied after it neither fights nor compounds
    const a = clock?.args;
    if (a && a.sun != null && a.sun !== 1) sun.intensity *= a.sun;
    takeEngineHemi(a?.ambient ?? 1);   // recomputed every frame, so a slider change always takes
    applyWorldEnvironment();
    updateBakedDome(nowMs);
    updateInterimSky();
  }
  updateSkyFog(env().fogHeightDensity ?? 0);
  // a followed light turned (or came, or went): the plain skies are drawn again, a few times a second at most
  if (followDirty && impl === 'skymesh' && nowMs - lastFollowTick > 250) { followDirty = false; lastFollowTick = nowMs; render().catch((e) => report('sky follow', e)); }
  if (skyTicks(clock?.args) && nowMs - lastClockTick > 1000) {
    lastClockTick = nowMs;
    render().catch((e) => report('sky clock', e));
  }
}

function noteSkyFailure(e) {
  if (impl !== 'eidoverse') return;
  if (++updateFailures < 8) return;
  updateFailures = 0;
  const why = e?.message ?? String(e);
  console.error('[sky] per-frame failure:', why);
  if (!skyFaultReported) {
    skyFaultReported = true;
    clearSimplified('budget-sky');
    reportSimplified('sky-fault', { what: 'sky', why: 'fallback after a graphics fault' });
    bus.emit('sky-degraded', { msg: `the sky hit a GPU fault (${why.slice(0, 70)}) — reload to retry it`, cut: { id: 'sky-fault', what: 'sky', why: 'fallback after a graphics fault' } });
  }
}
let skyFaultReported = false;

export function updateAutoSystems(t) {
  for (const fn of globalThis._autoParticleSystems ?? []) fn(t);
}
