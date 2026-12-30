// test/client/sound-listener-test substitutes this for the modules sounds.js imports, but audio-ctx.js (real) and shared/:
// a camera at (1, 2, 3) facing −Z, and seams that only have to exist.
class Vector3 {
  constructor(x = 0, y = 0, z = 0) { this.x = x; this.y = y; this.z = z; }
  set(x, y, z) { this.x = x; this.y = y; this.z = z; return this; }
  copy(v) { return this.set(v.x, v.y, v.z); }
  applyQuaternion() { return this; }
  distanceTo(v) { return Math.hypot(this.x - v.x, this.y - v.y, this.z - v.z); }
}
export const THREE = { Vector3 };
export const camera = { quaternion: {}, getWorldPosition: (v) => v.set(1, 2, 3), getWorldDirection: (v) => v.set(0, 0, -1) };
const handlers = new Map();
export const bus = {
  on(k, fn) { (handlers.get(k) ?? handlers.set(k, []).get(k)).push(fn); },
  emit(k, v) { for (const fn of handlers.get(k) ?? []) fn(v); },
};
export const CONFIG = {};
export const entities = new Map();
export const bags = new Map();
export const componentMapOf = () => null;
let _now = 0;
export const setServerNow = (t) => { _now = t; };
export const serverNow = () => _now;
export const playWhenAllowed = (el) => { el?.play?.(); };
export const volumeFor = () => 1;
export const registerHandler = () => {};
export const commitEdit = () => ({ ok: true, errors: [] });
export const toast = () => {};
export const flashHint = () => {};
export const allowUntrusted = () => false;
export const isMineMuted = () => false;
export const toggleMineMuted = () => false;
export const RIGHTS_WARNING = '';
