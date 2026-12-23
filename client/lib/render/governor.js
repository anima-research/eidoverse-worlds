import { renderer, BASE_PIXEL_RATIO } from '../core.js';
import { CONFIG, bus } from '../base.js';
import { busy as budgetBusy, setShare, budgetStats } from './framebudget.js';
import { promoteTailPending } from '../realize/models.js';
import { setCasterBudget, getCasterBudget, getCasterCeiling, casterCount,
  shedLampShadows, lampShadowsShed, lampShadowsWanted, spotShadowsWanted } from './lightrig.js';
import { setEmitterQuality, emitterQuality, emitterCount } from '../realize/emitters.js';
import { setGrassDensity, getGrassDensity, hasGrass } from '../terrain.js';
import { setLodBias } from '../player/remotes.js';
import { setSystemEvery, getSystemEvery } from './frameloop.js';
import { refreshEstimate } from './refresh.js';
import { settings } from '../settings.js';
import { why } from '../debuglog.js';
import { eyeGlowSmooth, shedEyeGlow } from './eyeglow-standing.js';
import { reportSimplified, clearSimplified, clearSimplifiedPrefix } from '../ui/graphics-notice.js';

const residentBase = () => BASE_PIXEL_RATIO * settings.get('render.scale');
const scalePinned = () => settings.source('render.scale') === 'viewer';
const fullDetail = () => settings.get('quality.fullDetail');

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

settings.subscribe('render.scale', () => { clearSimplified('gov:pixels'); setPR(residentBase()); });
if (residentBase() !== pixelRatio) setPR(residentBase());

// a row the governor has lowered: what the "shaders simplified" chip lists (ui/graphics-notice.js) follows the row, so a
// restore, the viewer's own choice and a new tier all take it off
const lowered = (id) => settings.effective(id) !== settings.get(id);
settings.subscribe('models.detail', () => {
  if (lowered('models.detail')) reportSimplified('gov:lod', { what: 'distant objects', why: 'frame budget' }); else clearSimplified('gov:lod');
});

settings.subscribe('shadows.spotResolution', () => {
  if (lowered('shadows.spotResolution')) reportSimplified('gov:shadowmaps', { what: 'spotlight shadow detail', why: 'frame budget' }); else clearSimplified('gov:shadowmaps');
});

const EMITTER_QUALITY = { full: 'auto', med: 'med', low: 'low' };
settings.subscribe('particles.density', (v) => { setEmitterQuality(EMITTER_QUALITY[v]);
  if (lowered('particles.density')) reportSimplified('gov:emitters', { what: 'particle effects', why: 'frame budget' }); else clearSimplified('gov:emitters');
});
if (settings.effective('particles.density') !== 'full') setEmitterQuality(EMITTER_QUALITY[settings.effective('particles.density')]);

const LOD_BIAS = { full: 1, half: 2, low: 4 };
settings.subscribe('avatars.updateRate', (v) => { setLodBias(LOD_BIAS[v]);
  if (lowered('avatars.updateRate')) reportSimplified('gov:detail', { what: 'avatar detail', why: 'frame budget' }); else clearSimplified('gov:detail');
});
if (settings.effective('avatars.updateRate') !== 'full') setLodBias(LOD_BIAS[settings.effective('avatars.updateRate')]);

/** Everything the governor has lowered, given back at once. */
function giveBack(why) {
  for (let i = LEVERS.length - 1; i >= 0; i--) {
    for (let n = 0; n < 16 && LEVERS[i].restore(true); n++) { }
  }
  if (pixelRatio < residentBase()) setPR(residentBase());
  if (grassDial < 1) { grassDial = 1; setGrassDensity(1); }
  clearSimplifiedPrefix('gov:');
  slowFor = 0; goodFor = 0; midFor = 0;
  if (history.length < 60) history.push(`✋ ${why} @${Math.round(performance.now() / 1000)}s`);
}
settings.subscribe('quality.fullDetail', (on) => { if (on) giveBack('full detail'); });
settings.subscribe('tier', () => giveBack('a new quality'));   // as settings.js forgets its own sheds then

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
    name: 'emitters',
    shed() {
      if (!emitterCount()) return false;
      if (!settings.shed('particles.density')) return false;
      why('governor', 'thinned particle effects for frame budget');
      return true;
    },
    restore() {
      return settings.restore('particles.density');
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
      why('governor', 'thinned grass for frame budget');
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
    shed: () => settings.shed('models.detail'),
    restore: () => settings.restore('models.detail'),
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
      settings.shed('avatars.updateRate');
      // The sun's map is left alone: three r186's NodeMaterialObserver records light.shadow.mapSize per render object only
      // when that object draws, so a size changed and changed back while a model is not drawn leaves it on a destroyed
      // depth texture.
      return true;
    },
    restore() {
      if (!shedDetail) return false;
      shedDetail = false;
      settings.restore('avatars.updateRate');
      return true;
    },
  },
  {
    // shadow-map resolution before shadows: the spots' maps step down toward the row's floor (512)
    name: 'shadowmaps',
    shed: () => spotShadowsWanted() && settings.shed('shadows.spotResolution'),
    restore: () => settings.restore('shadows.spotResolution'),
  },
  {
    // the coarse last rung: every lamp shadow off at once, never one lamp on frame time; at most one change per
    // LAMP_RUNG_MIN_S either way (damping as Unreal's minimum resolution change period and Unity's action delays).
    // A lamp count the viewer chose is theirs: the rung leaves it alone.
    name: 'lampshadows',
    shed() {
      if (lampShadowsShed() || !lampShadowsWanted() || settings.source('shadows.lampCount') === 'viewer') return false;
      if (pulse - lampRungAt < LAMP_RUNG_MIN_S) return false;
      shedLampShadows(true);
      lampRungAt = pulse;
      reportSimplified('gov:lampshadows', { what: 'lamp shadows', why: 'frame budget' });
      why('governor', 'switched lamp shadows off for frame budget');
      return true;
    },
    restore(now = false) {
      if (!lampShadowsShed() || (!now && pulse - lampRungAt < LAMP_RUNG_MIN_S)) return false;
      shedLampShadows(false);
      clearSimplified('gov:lampshadows');
      lampRungAt = pulse;
      return true;
    },
  },
];
const LAMP_RUNG_MIN_S = 20;
let lampRungAt = -Infinity;
let shedDetail = false;
let grassDial = 1;

const CRUISE = (CONFIG.params.get('cruise') ?? 'on') !== 'off';
const cruiseFloor = () => Math.max(0.7, residentBase() * 0.7);
const cruiseActive = () => CRUISE && !scalePinned() && !fullDetail();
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
  if (presentingNow()) eyeGlowSmooth(r === 'smooth');
  if (r === 'slow') {
    goodFor = 0;
    calmFor = 0;
    midFor = 0;
    slowFor++;
    // in a headset, glow goes before anything else does, "keep full detail" or not: a dropped frame there makes people ill
    if (slowFor > 1 && presentingNow() && shedEyeGlow()) {
      slowFor = 0; tee('[xr] glow: off for this session, the headset was dropping frames');
      if (history.length < 60) history.push(`− glow (headset) @${Math.round(performance.now() / 1000)}s`);
    }
    if (slowFor > 2 && !fullDetail()) {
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
      reportSimplified('gov:pixels', { what: 'render resolution', why: 'frame budget' });
      midFor = 0;
      noteShed('pixels');
      if (history.length < 60) history.push(`− pixels (cruise) @${Math.round(performance.now() / 1000)}s`);
    }
  }
}

export const governorDebug = () => ({
  pixelRatio, slowFor, goodFor, midFor, renderScale: scalePinned() ? settings.get('render.scale') : 'auto', fullDetail: fullDetail(), ...thresholds(), restoreNeed,
  grace, calmFor, calm: calmReached,
  casterBudget: getCasterBudget(),
  emitters: emitterQuality(), grass: getGrassDensity(),
  detailShed: shedDetail, lampShadowsShed: lampShadowsShed(), lampRungAt, history: [...history],
});
