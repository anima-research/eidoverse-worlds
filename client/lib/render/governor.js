import { renderer, sun, BASE_PIXEL_RATIO } from '../core.js';
import { CONFIG, bus } from '../base.js';
import { busy as budgetBusy, setShare, budgetStats } from './framebudget.js';
import { promoteTailPending, modelQuality } from '../realize/models.js';
import { setSlotCap, getSlotCap, maxSlots, litCount,
  setCasterBudget, getCasterBudget, getCasterCeiling, casterCount, shadowsOn, shadowRes } from './lightrig.js';
import { setEmitterQuality, emitterQuality, emitterCount } from '../realize/emitters.js';
import { setGrassDensity, getGrassDensity, hasGrass } from '../terrain.js';
import { setLodBias } from '../player/remotes.js';
import { setSystemEvery, getSystemEvery } from './frameloop.js';
import { toast } from '../ui/ui.js';
import { reportSimplified, clearSimplified, clearSimplifiedPrefix } from '../ui/graphics-notice.js';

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
  clearSimplified('gov:pixels');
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
  clearSimplified('gov:emitters');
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
export function setFullDetail(on, { persist = true } = {}) {
  fullDetail = !!on;
  if (persist) try { localStorage.setItem(FD_KEY, fullDetail ? '1' : '0'); } catch { /* private mode */ }
  if (fullDetail) {
    for (let i = LEVERS.length - 1; i >= 0; i--) {
      for (let n = 0; n < 16 && LEVERS[i].restore(); n++) { }
    }
    if (pixelRatio < residentBase()) setPR(residentBase());
    if (grassDial < 1) { grassDial = 1; setGrassDensity(1); }
    clearSimplifiedPrefix('gov:');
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
      reportSimplified('gov:casters', { what: 'extra shadows', why: 'frame budget' });
      return true;
    },
    restore() {
      const cur = getCasterBudget(), top = getCasterCeiling(); if (cur >= top) return false;
      const next = Math.min(top, cur * 2);
      setCasterBudget(next);
      if (next >= top) clearSimplified('gov:casters');
      return true;
    },
  },
  {
    name: 'lights',
    shed() {
      if (getSlotCap() === 0 || litCount() === 0) return false;
      setSlotCap(getSlotCap() - 1);
      reportSimplified('gov:lights', { what: 'extra lights', why: 'frame budget' });
      if (!building()) toast('turned a light down to keep the frame rate — it still glows', 'warn', 6000);
      return true;
    },
    restore() {
      if (getSlotCap() >= maxSlots()) return false;
      const next = getSlotCap() + 1;
      setSlotCap(next);
      if (next >= maxSlots()) clearSimplified('gov:lights');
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
      reportSimplified('gov:emitters', { what: 'particle effects', why: 'frame budget' });
      if (!building()) toast('particle effects thinned to keep the frame rate', 'warn', 8000);
      return true;
    },
    restore() {
      if (particleTier !== 'auto') return false;
      const i = EMITTER_TIERS.indexOf(emitterQuality());
      if (i <= 0) return false;
      const ok = Boolean(setEmitterQuality(EMITTER_TIERS[i - 1]));
      if (ok && i - 1 === 0) clearSimplified('gov:emitters');
      return ok;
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
      reportSimplified('gov:grass', { what: 'grass density', why: 'frame budget' });
      if (!building()) toast('grass thinned to keep the frame rate', 'warn', 8000);
      return true;
    },
    restore() {
      if (!hasGrass() || grassDial >= 1) return false;
      grassDial = grassDial < 0.5 ? 0.6 : 1;
      setGrassDensity(grassDial);
      if (grassDial >= 1) clearSimplified('gov:grass');
      return true;
    },
  },
  {
    name: 'lod',
    shed() {
      if (modelQuality.shed || modelQuality.quality !== 'auto') return false;
      modelQuality.setShed(true);
      reportSimplified('gov:lod', { what: 'distant objects', why: 'frame budget' });
      return true;
    },
    restore() {
      if (!modelQuality.shed) return false;
      modelQuality.setShed(false);
      clearSimplified('gov:lod');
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
      reportSimplified('gov:pixels', { what: 'render resolution', why: 'frame budget' });
      return true;
    },
    restore() {
      if (renderer.xr?.isPresenting) return false;
      if (pixelRatio >= residentBase()) return false;
      const next = Math.min(residentBase(), pixelRatio + 0.125);
      setPR(next);
      if (next >= residentBase()) clearSimplified('gov:pixels');
      return true;
    },
  },
  {
    name: 'detail',
    shed() {
      if (shedDetail) return false;
      shedDetail = true;
      if (avatarDetail === 'auto') setLodBias(2);
      if (shadowsOn() && sun.shadow.mapSize.width > 1024) {
        sun.shadow.mapSize.set(1024, 1024);
        sun.shadow.map?.dispose();
        sun.shadow.map = null;
      }
      reportSimplified('gov:detail', { what: 'shadows and avatar detail', why: 'frame budget' });
      return true;
    },
    restore() {
      if (!shedDetail) return false;
      shedDetail = false;
      if (avatarDetail === 'auto') setLodBias(1);
      if (shadowsOn() && sun.shadow.mapSize.width < shadowRes()) {
        sun.shadow.mapSize.set(shadowRes(), shadowRes());
        sun.shadow.map?.dispose();
        sun.shadow.map = null;
      }
      clearSimplified('gov:detail');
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

function loadingBusy() {
  return budgetBusy() || promoteTailPending() > 0;
}

const XR_SHARE_CAP = 0.25;
function backgroundShare(fps) {
  const s = fps > 52 ? 0.36 : fps >= 26 ? 0.3 : 0.2;
  return renderer.xr?.isPresenting ? Math.min(s, XR_SHARE_CAP) : s;
}

let grace = false;
let graceDipped = false;
let calmFor = 0;
let calmReached = false;
const calmWaiters = [];

/** Resolves once smoothness (the restore ladder's >52fps read, fed at 1Hz)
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
  if (!loadingBusy()) setShare(backgroundShare(fps));
  else if (renderer.xr?.isPresenting) setShare(Math.min(budgetStats().share, XR_SHARE_CAP));
  if (loadingBusy()) {
    if (!grace) { grace = true; graceDipped = false; }
    if (fps > 0 && fps < 26 && !graceDipped) {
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
  if (fps > 0 && fps < 26) {
    goodFor = 0;
    calmFor = 0;
    midFor = 0;
    slowFor++;
    if (slowFor > 2 && !fullDetail) {
      for (const lever of LEVERS) {
        if (lever.shed()) {
          slowFor = 0;
          if (history.length < 60) history.push(`− ${lever.name} @${Math.round(performance.now() / 1000)}s`);
          break;
        }
      }
    }
  } else if (fps > 52) {
    slowFor = 0;
    midFor = 0;
    calmFor++;
    if (!calmReached && calmFor > 4) {
      calmReached = true;
      if (history.length < 60) history.push(`✓ calm @${Math.round(performance.now() / 1000)}s`);
      while (calmWaiters.length) calmWaiters.shift()();
    }
    goodFor++;
    if (goodFor > 4) {
      for (let i = LEVERS.length - 1; i >= 0; i--) {
        if (LEVERS[i].restore()) {
          goodFor = 0;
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
      reportSimplified('gov:pixels', { what: 'render resolution', why: 'frame budget' });
      midFor = 0;
      if (history.length < 60) history.push(`− pixels (cruise) @${Math.round(performance.now() / 1000)}s`);
    }
  }
}

export const governorDebug = () => ({
  pixelRatio, slowFor, goodFor, midFor, renderScale, fullDetail,
  grace, calmFor, calm: calmReached,
  casterBudget: getCasterBudget(), slotCap: getSlotCap(),
  emitters: emitterQuality(), grass: getGrassDensity(),
  detailShed: shedDetail, history: [...history],
});
