import { renderer, BASE_PIXEL_RATIO } from '../core.js';
import { CONFIG, bus } from '../base.js';
import { busy as budgetBusy, setShare, budgetStats } from './framebudget.js';
import { promoteTailPending, modelQuality } from '../realize/models.js';
import { setSlotCap, getSlotCap, maxSlots, litCount,
  setCasterBudget, getCasterBudget, getCasterCeiling, casterCount } from './lightrig.js';
import { setEmitterQuality, emitterQuality, emitterCount } from '../realize/emitters.js';
import { setGrassDensity, getGrassDensity, hasGrass } from '../terrain.js';
import { setLodBias } from '../player/remotes.js';
import { setSystemEvery, getSystemEvery } from './frameloop.js';
import { refreshEstimate } from './refresh.js';
import { toast } from '../ui/ui.js';
import { statusChip, clearStatusChip } from '../ui/statuschips.js';

export const REDUCED_CHIP = {
  id: 'quality-reduced', level: 'attn', label: 'reduced detail', title: 'Distant objects reduced',
  body: 'The frame rate dipped, so objects at middle distance load a lighter version to keep it. ' +
        'Full detail comes back on its own once the frame rate recovers — this chip goes with it.',
  actions: [{ label: 'got it' }, { label: 'hide for this visit', clear: true, run: () => { reducedChipHidden = true; } }],
};

let reducedChipHidden = false;
const building = () => typeof document !== 'undefined' && document.body?.classList.contains('build-mode');

const RS_KEY = 'ew-render-scale';
export const RENDER_SCALES = ['auto', '1', '0.85', '0.7'];
let renderScale = RENDER_SCALES.includes(localStorage.getItem(RS_KEY))
  ? localStorage.getItem(RS_KEY) : 'auto';
const residentBase = () =>
  renderScale === 'auto' ? BASE_PIXEL_RATIO : BASE_PIXEL_RATIO * Number(renderScale);

let pixelRatio = BASE_PIXEL_RATIO;
// A pixel-ratio change RESIZES the canvas, which clears its drawing buffer. The governor decides after the frame is
// drawn, so applying here would show a black frame: the change waits for the next frame's start
// (applyPendingPixelRatio, registered just before 'render').
let pendingPR = null;
const setPR = (v) => { pixelRatio = v; pendingPR = v; };
bus.on('xr:exit-resized', () => { pendingPR = pixelRatio; });
/** Apply a pixel-ratio change the governor made, BEFORE this frame renders. */
export function applyPendingPixelRatio() {
  if (pendingPR == null) return;
  if (renderer.xr?.isPresenting) return;   // never mid-session (the ratio scales each eye's viewport); lands after exit
  const v = pendingPR; pendingPR = null;
  renderer.setPixelRatio(v);
}

export const getRenderScale = () => renderScale;
export function setRenderScale(v) {
  if (!RENDER_SCALES.includes(v)) return renderScale;
  renderScale = v;
  localStorage.setItem(RS_KEY, v);
  setPR(residentBase());
  return renderScale;
}
if (renderScale !== 'auto') setPR(residentBase());

const EP_KEY = 'ew-particles';
export const PARTICLE_TIERS = ['auto', 'med', 'low'];
let particleTier = PARTICLE_TIERS.includes(localStorage.getItem(EP_KEY)) ? localStorage.getItem(EP_KEY) : 'auto';
export const getParticleTier = () => particleTier;
export function setParticleTier(v) {
  if (!PARTICLE_TIERS.includes(v)) return particleTier;
  particleTier = v;
  localStorage.setItem(EP_KEY, v);
  setEmitterQuality(v);
  return particleTier;
}
if (particleTier !== 'auto') setEmitterQuality(particleTier);

const AD_KEY = 'ew-avatar-detail';
export const AVATAR_DETAILS = { auto: null, full: 1, half: 2, low: 4 };
let avatarDetail = Object.hasOwn(AVATAR_DETAILS, localStorage.getItem(AD_KEY)) ? localStorage.getItem(AD_KEY) : 'auto';
export const getAvatarDetail = () => avatarDetail;
export function setAvatarDetail(v) {
  if (!Object.hasOwn(AVATAR_DETAILS, v)) return avatarDetail;
  avatarDetail = v;
  localStorage.setItem(AD_KEY, v);
  setLodBias(v === 'auto' ? (shedDetail ? 2 : 1) : AVATAR_DETAILS[v]);
  return avatarDetail;
}
if (avatarDetail !== 'auto') setLodBias(AVATAR_DETAILS[avatarDetail]);

const FD_KEY = 'ew-full-detail';
let fullDetail = (() => { try { return localStorage.getItem(FD_KEY) === '1'; } catch { return false; } })();
export const getFullDetail = () => fullDetail;
export function setFullDetail(on) {
  fullDetail = !!on;
  try { localStorage.setItem(FD_KEY, fullDetail ? '1' : '0'); } catch { /* private mode */ }
  if (fullDetail) {
    for (let i = LEVERS.length - 1; i >= 0; i--) {
      for (let n = 0; n < 16 && LEVERS[i].restore(); n++) { }
    }
    if (pixelRatio < residentBase()) setPR(residentBase());
    if (grassDial < 1) { grassDial = 1; setGrassDensity(1); }
    slowFor = 0; goodFor = 0; midFor = 0;
    if (history.length < 60) history.push(`✋ full detail @${Math.round(performance.now() / 1000)}s`);
  }
  return fullDetail;
}

const EMITTER_TIERS = ['auto', 'med', 'low'];
const GRASS_STEPS = [1, 0.6, 0.35];

const LEVERS = [
  {
    name: 'casters',
    shed() {
      if (casterCount() === 0) return false;
      const cur = getCasterBudget(); if (cur <= 2) return false;
      setCasterBudget(Math.max(2, Math.floor(cur / 2)));
      return true;
    },
    restore() {
      const cur = getCasterBudget(), top = getCasterCeiling(); if (cur >= top) return false;
      setCasterBudget(Math.min(top, cur * 2));
      return true;
    },
  },
  {
    name: 'lights',
    shed() {
      if (getSlotCap() === 0 || litCount() === 0) return false;
      setSlotCap(getSlotCap() - 1);
      if (!building()) toast('turned a light down to keep the frame rate — it still glows', 'warn', 6000);
      return true;
    },
    restore() {
      if (getSlotCap() >= maxSlots()) return false;
      setSlotCap(getSlotCap() + 1);
      return true;
    },
  },
  {
    name: 'emitters',
    shed() {
      if (particleTier !== 'auto') return false;
      if (!emitterCount()) return false;
      const i = EMITTER_TIERS.indexOf(emitterQuality());
      if (i < 0 || i >= EMITTER_TIERS.length - 1) return false;
      if (!setEmitterQuality(EMITTER_TIERS[i + 1])) return false;
      if (!building()) toast('particle effects thinned to keep the frame rate', 'warn', 8000);
      return true;
    },
    restore() {
      if (particleTier !== 'auto') return false;
      const i = EMITTER_TIERS.indexOf(emitterQuality());
      if (i <= 0) return false;
      return Boolean(setEmitterQuality(EMITTER_TIERS[i - 1]));
    },
  },
  {
    name: 'cosmetics',
    shed() {
      if (getSystemEvery('autos') >= 2) return false;
      setSystemEvery('autos', 2);
      return true;
    },
    restore() {
      if (getSystemEvery('autos') <= 1) return false;
      setSystemEvery('autos', 1);
      return true;
    },
  },
  {
    name: 'grass',
    shed() {
      const eff = getGrassDensity();
      if (!hasGrass() || eff <= GRASS_STEPS[GRASS_STEPS.length - 1]) return false;
      grassDial = eff > 0.65 ? 0.6 : 0.35;
      setGrassDensity(grassDial);
      if (!building()) toast('grass thinned to keep the frame rate', 'warn', 8000);
      return true;
    },
    restore() {
      if (!hasGrass() || grassDial >= 1) return false;
      grassDial = grassDial < 0.5 ? 0.6 : 1;
      setGrassDensity(grassDial);
      return true;
    },
  },
  {
    name: 'lod',
    shed() {
      if (modelQuality.shed || modelQuality.quality !== 'auto') return false;
      modelQuality.setShed(true);
      if (!reducedChipHidden) statusChip(REDUCED_CHIP);
      return true;
    },
    restore() {
      if (!modelQuality.shed) return false;
      modelQuality.setShed(false);
      clearStatusChip(REDUCED_CHIP.id);
      return true;
    },
  },
  {
    name: 'pixels',
    // in a headset the ratio scales each EYE'S VIEWPORT, not the resolution (xrpixelratio.js): not a lever there
    shed() {
      if (renderer.xr?.isPresenting) return false;
      if (pixelRatio <= 0.7) return false;
      setPR(Math.max(0.7, pixelRatio - 0.25));
      return true;
    },
    restore() {
      if (renderer.xr?.isPresenting) return false;
      if (pixelRatio >= residentBase()) return false;
      setPR(Math.min(residentBase(), pixelRatio + 0.125));
      return true;
    },
  },
  {
    name: 'detail',
    shed() {
      if (shedDetail) return false;
      shedDetail = true;
      if (avatarDetail === 'auto') setLodBias(2);
      // The sun's map is left alone: three r186's NodeMaterialObserver records light.shadow.mapSize per render object only
      // when that object draws, so a size changed and changed back while a model is not drawn leaves it on a destroyed
      // depth texture.
      return true;
    },
    restore() {
      if (!shedDetail) return false;
      shedDetail = false;
      if (avatarDetail === 'auto') setLodBias(1);
      return true;
    },
  },
];
let shedDetail = false;
let grassDial = 1;

const CRUISE = (CONFIG.params.get('cruise') ?? 'on') !== 'off';
const cruiseFloor = () => Math.max(0.7, residentBase() * 0.7);
const cruiseActive = () => CRUISE && renderScale === 'auto' && !fullDetail;
let midFor = 0;

let slowFor = 0;
let goodFor = 0;
const history = [];

const RESTORE_STREAK = 5, RESTORE_STREAK_MAX = 80, RELAPSE_S = 20;
const BACKOFF_FLAT = false;
let pulse = 0;
let restoreNeed = RESTORE_STREAK;
const restoredAt = new Map();
let backoffPresenting = false;
const backoffOn = () => presentingNow() || BACKOFF_FLAT;
function noteShed(name) {
  const at = restoredAt.get(name);
  if (!backoffOn() || at == null || pulse - at > RELAPSE_S) return;
  restoreNeed = Math.min(RESTORE_STREAK_MAX, restoreNeed * 2);
  if (history.length < 60) history.push(`⟲ ${name} relapsed: next restore after ${restoreNeed}s @${Math.round(performance.now() / 1000)}s`);
}

const FLAT_SLOW = [26, 60], FLAT_SMOOTH = [52, 60];
const XR_SLOW = [9, 10], XR_SMOOTH = [97, 100];
const FLAT_CAP_HZ = 60;
const XR_DEFAULT_HZ = 72;
const presentingNow = () => !!renderer.xr?.isPresenting;
export function targetFps() {
  if (presentingNow()) {
    const fr = renderer.xr.getSession?.()?.frameRate;
    if (Number.isFinite(fr) && fr > 0) return fr;
    return Math.max(XR_DEFAULT_HZ, refreshEstimate(true) ?? 0);
  }
  return Math.min(FLAT_CAP_HZ, refreshEstimate(false) ?? FLAT_CAP_HZ);
}
function thresholds(target = targetFps()) {
  const [sn, sd] = presentingNow() ? XR_SLOW : FLAT_SLOW, [gn, gd] = presentingNow() ? XR_SMOOTH : FLAT_SMOOTH;
  return { target, slowBelow: (target * sn) / sd, smoothAbove: (target * gn) / gd };
}
function regime(fps, t = thresholds()) {
  if (fps > 0 && fps < t.slowBelow) return 'slow';
  if (fps > t.smoothAbove) return 'smooth';
  return 'mid';
}


function loadingBusy() {
  return budgetBusy() || promoteTailPending() > 0;
}

const XR_SHARE_CAP = 0.25;
function backgroundShare(r, fps) {
  const s = r === 'smooth' ? 0.36 : r === 'mid' && fps > 0 ? 0.3 : 0.2;
  return presentingNow() ? Math.min(s, XR_SHARE_CAP) : s;
}

let grace = false;
let graceDipped = false;
let calmFor = 0;
let calmReached = false;
const calmWaiters = [];

/** Resolves once smoothness (the restore ladder's smooth read, fed at 1Hz)
 *  has held 5 consecutive seconds with the busy predicate false at each 1Hz
 *  sample (a job that starts and ends between two samples goes unseen).
 *  Sticky: this is a storm-edge signal for boot-deferred extras, and once
 *  the arrival has proven itself the answer stays yes. */
export function whenCalm() {
  if (calmReached) return Promise.resolve();
  return new Promise((res) => calmWaiters.push(res));
}

/** Feed once per second with the measured fps. */
export function governPerformance(fps) {
  pulse++;
  if (presentingNow() !== backoffPresenting) { backoffPresenting = presentingNow(); restoreNeed = RESTORE_STREAK; restoredAt.clear(); }
  const r = regime(fps);
  if (!loadingBusy()) setShare(backgroundShare(r, fps));
  else if (renderer.xr?.isPresenting) setShare(Math.min(budgetStats().share, XR_SHARE_CAP));
  if (loadingBusy()) {
    if (!grace) { grace = true; graceDipped = false; }
    if (r === 'slow' && !graceDipped) {
      graceDipped = true;
      if (history.length < 60) history.push(`⏸ grace held ${Math.round(fps)}fps @${Math.round(performance.now() / 1000)}s`);
    }
    slowFor = 0;
    goodFor = 0;
    calmFor = 0;
    midFor = 0;
    return;
  }
  grace = false;
  if (r === 'slow') {
    goodFor = 0;
    calmFor = 0;
    midFor = 0;
    slowFor++;
    if (slowFor > 2 && !fullDetail) {
      for (const lever of LEVERS) {
        if (lever.shed()) {
          slowFor = 0;
          noteShed(lever.name);
          if (history.length < 60) history.push(`− ${lever.name} @${Math.round(performance.now() / 1000)}s`);
          break;
        }
      }
    }
  } else if (r === 'smooth') {
    slowFor = 0;
    midFor = 0;
    calmFor++;
    if (!calmReached && calmFor > 4) {
      calmReached = true;
      if (history.length < 60) history.push(`✓ calm @${Math.round(performance.now() / 1000)}s`);
      while (calmWaiters.length) calmWaiters.shift()();
    }
    goodFor++;
    if (goodFor >= restoreNeed) {
      for (let i = LEVERS.length - 1; i >= 0; i--) {
        if (LEVERS[i].restore()) {
          goodFor = 0;
          restoredAt.set(LEVERS[i].name, pulse);
          if (history.length < 60) history.push(`+ ${LEVERS[i].name} @${Math.round(performance.now() / 1000)}s`);
          break;
        }
      }
    }
  } else {
    slowFor = 0;
    goodFor = 0;
    calmFor = 0;
    midFor++;
    if (cruiseActive() && midFor > 7 && pixelRatio > cruiseFloor() && !renderer.xr?.isPresenting) {
      setPR(Math.max(cruiseFloor(), pixelRatio - 0.25));
      midFor = 0;
      noteShed('pixels');
      if (history.length < 60) history.push(`− pixels (cruise) @${Math.round(performance.now() / 1000)}s`);
    }
  }
}

export const governorDebug = () => ({
  pixelRatio, slowFor, goodFor, midFor, renderScale, fullDetail, ...thresholds(), restoreNeed,
  grace, calmFor, calm: calmReached,
  casterBudget: getCasterBudget(), slotCap: getSlotCap(),
  emitters: emitterQuality(), grass: getGrassDensity(),
  detailShed: shedDetail, history: [...history],
});
