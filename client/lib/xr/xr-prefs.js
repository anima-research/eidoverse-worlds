import { CONFIG, bus } from '../base.js';
import { POINTER_VIS_DEFAULT } from './xr-pointer.js';

const PREF_XR = 'ew-xr-prefs';
export const XR_PREF_DEFAULTS = Object.freeze({ turn: 'smooth', vignette: false, mirror: 'first', seated: false, res: 'auto', pointerVisibility: POINTER_VIS_DEFAULT, dotVisibility: POINTER_VIS_DEFAULT });
export const xrPrefs = (() => { try { return { ...XR_PREF_DEFAULTS, ...JSON.parse(localStorage.getItem(PREF_XR) || '{}') }; } catch { return { ...XR_PREF_DEFAULTS }; } })();
{ const m = CONFIG.params.get('mirror'); if (m === 'off' || m === 'first' || m === 'third') xrPrefs.mirror = m; }
export const XR_RES_SCALES = { auto: 1, 85: 0.85, 70: 0.7, 50: 0.5 };
export function xrResScale() {
  const q = +CONFIG.params.get('xrres');
  if (q >= 0.2 && q <= 1) return q;
  return XR_RES_SCALES[xrPrefs.res] ?? 1;
}
export function setXrPref(k, v) { xrPrefs[k] = v; try { localStorage.setItem(PREF_XR, JSON.stringify(xrPrefs)); } catch {} bus.emit('xr:prefs', xrPrefs); }
