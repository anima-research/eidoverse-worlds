// actionbar-test substitutes this for every neighbour action-bar.js imports except icons.js (pure). ONE file,
// resolved for windows.js / avatar.js / controller.js / my-body.js / xr-panels.js / base.js — each module's
// names are disjoint, so one export table serves them all. Everything is a recorder the test reads.

// ---- base.js: the bus
const handlers = new Map();
export const busLog = [];
export const bus = {
  on(t, f) { (handlers.get(t) ?? handlers.set(t, []).get(t)).push(f); },
  emit(t, p) { busLog.push(t); for (const f of handlers.get(t) ?? []) f(p); },
};
export const CONFIG = { name: 'tester' };
export function report() {}

// ---- windows.js: a frame that carries the refs action-bar.js rides (_state, _paint, show)
export const frames = [];
export function makeFrame(key, opts = {}) {
  const el = document.createElement('div');
  const body = document.createElement('div');
  el.append(body); document.body.append(el);
  const f = {
    key, opts, el, body, visible: !opts.hidden, paints: 0,
    _state: { w: opts.w, h: opts.h },
    _paint() { this.paints++; },
    _fit() { this.paints++; },          // real frames clamp to the viewport here; the stub just records
    getBoundingClientRect() { return { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 }; },
    hooks: [],
    onShow(fn) { this.hooks.push(fn); return this; },
    show() { this.visible = true; for (const h of this.hooks) h(); return this; },   // the real show() runs onShow hooks
    toggle() { this.visible = !this.visible; },
    badge() {},
  };
  frames.push(f);
  return f;
}
export const allFrames = () => frames;
export const getFrame = (k) => frames.find((f) => f.key === k) ?? null;

// ---- avatar.js: the def-hydrated vocabulary, MUTABLE like the real one
export const ANIM_ORDER = ['wave', 'cheer', 'dance', 'point', 'salute', 'clap'];
export const ANIM_ICONS = {};

// ---- controller.js
export const myState = { anim: null, clip: null, posture: null, seat: null };
export const postureCalls = [];
export function setPosture(p) { postureCalls.push(p); }
export function sitHere() { postureCalls.push('sitHere'); }
export function standUp() { postureCalls.push('standUp'); }
export const getPosture = () => null;
export const loopAnim = () => false;

// ---- my-body.js
export const played = [];
export const getMe = () => ({ playOnce: (n) => played.push(n) });

// ---- xr-panels.js
export const xrPanels = [];
export function registerXRPanel(p) { xrPanels.push(p); }

// ---- windows.js: chromeCost is RE-EXPORTED FROM THE REAL MODULE, not stubbed.
// This suite drives the real action-bar.js against recorders, and roomFor()'s whole
// job is the anchor arithmetic chromeCost() performs. A stubbed copy would make
// every assertion a statement about THIS FILE rather than about the product.
// The specifier goes through client/lib/ on purpose: actionbar-test's resolver
// filter takes only relative dots then `[ui/]windows.js`, so this is not
// rewritten back to the stub.
export { chromeCost } from '../../client/lib/ui/windows.js';
