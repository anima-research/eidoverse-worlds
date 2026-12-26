import { bus } from '../base.js';

const SPLASH_MS = 14;
const MAX_MS = 6;
const AGE_FRAMES = 8;
const WATCHDOG_MS = 250;

let share = 0.36;
let booted = false;
let periodMs = 1000 / 60;
let frameStart = 0;
let spentThis = 0;
let debt = 0;
let gpuUnits = 0;
let grantsThis = 0;
let frameNo = 0;
let lastTickTs = -1;
let lastRollTs = -1;
let lastTickWall = 0;
const lanes = new Map();

bus.on('booted', () => { booted = true; });

const laneOf = (name) => {
  let l = lanes.get(name);
  if (!l) lanes.set(name, (l = { spent: 0, grants: 0, denied: 0, pending: 0, ewma: 0 }));
  return l;
};

/** The ms background work may use this frame, before debt. */
export const budgetMs = () => (booted ? Math.min(MAX_MS, share * periodMs) : SPLASH_MS);
const remaining = () => budgetMs() - debt - spentThis;

function roll(ts) {
  if (ts === lastRollTs) return;
  lastRollTs = ts;
  frameStart = performance.now();
  debt = Math.min(budgetMs(), Math.max(0, debt + spentThis - budgetMs()));
  spentThis = 0;
  gpuUnits = 0;
  grantsThis = 0;
  frameNo++;
}

/** Called once per frame by the render loop, first thing. */
export function tick(now = performance.now()) {
  lastTickWall = performance.now();
  const dt = now - lastTickTs;
  if (lastTickTs >= 0 && dt > 4 && dt < 100) periodMs += (dt - periodMs) * 0.1;
  lastTickTs = now;
  roll(now);
}

/** Whether anybody can see what is drawn. A hidden document whose render loop still ticks is a PC headset session (the
 *  desktop window minimised or covered): its rAF is the session's clock (xr_frame_clock), and its panels are being read. */
export const onScreen = () => typeof document === 'undefined' || !document.hidden || performance.now() - lastTickWall < WATCHDOG_MS;

/** Resolve on the next frame: window rAF (the session's clock in a real XR session, via xr_frame_clock), a macrotask
 *  in a hidden tab, and never later than WATCHDOG_MS whatever the clock is doing. */
export function nextFrame() {
  return new Promise((res) => {
    let done = false, wd = 0;
    const once = (ts) => { if (done) return; done = true; clearTimeout(wd); roll(ts); res(); };
    const hidden = !onScreen();   // in a headset it stays on rAF rather than rolling a fresh frame per timeout
    if (!hidden && typeof requestAnimationFrame === 'function') requestAnimationFrame(once);
    else setTimeout(() => once(performance.now()), hidden ? 0 : 16);
    wd = setTimeout(() => once(performance.now()), WATCHDOG_MS);
  });
}

/** May `lane` spend now? Returns a GRANT (truthy; pass it to spent()) or false. The first grant of a frame always
 *  passes, even under debt (so a producer that overruns every frame still progresses; its overrun delays the others);
 *  `waited` (frames this caller has been denied in a row, turn() keeps it) ≥ AGE_FRAMES passes; `gpu: true` asks for
 *  this frame's one gpu unit. */
export function ask(lane, { gpu = false, waited = 0 } = {}) {
  const l = laneOf(lane);
  const starved = waited >= AGE_FRAMES;
  const room = starved || grantsThis === 0 || remaining() > 0;
  const ok = gpu ? gpuUnits === 0 && room : room;
  if (!ok) { l.denied++; return false; }
  l.grants++;
  grantsThis++;
  if (gpu) gpuUnits++;
  spentThis += l.ewma;
  return { held: l.ewma, frame: frameNo };
}

/** Charge measured main-thread time, releasing `grant`'s hold if it was taken this frame. With `since` (when the slice
 *  began): a slice that began before this frame resumed from an await and its main-thread share is unknowable, so it
 *  charges nothing and leaves the lane's estimate alone (an undercount of at most one slice per resumption). */
export function spent(lane, ms, since = null, grant = null) {
  const unknown = since != null && since < frameStart;
  const v = unknown ? 0 : since == null ? Math.max(0, ms) : Math.max(0, Math.min(ms, performance.now() - since));
  const l = laneOf(lane);
  if (grant && grant.frame === frameNo) { spentThis -= grant.held; grant.held = 0; }
  spentThis += v;
  l.spent += v;
  if (!unknown) l.ewma += (v - l.ewma) * 0.2;
}

/** Ask, then wait whole frames until granted — aging per caller. Resolves with the grant. */
export async function turn(lane, opts = {}) {
  let waited = 0, g;
  while (!(g = ask(lane, { ...opts, waited }))) { waited++; await nextFrame(); }
  return g;
}

/** How much LOADING work `lane` holds (queued + running). */
export function reportPending(lane, n) { laneOf(lane).pending = Math.max(0, n | 0); }

/** Is anything loading? */
export function busy() {
  for (const l of lanes.values()) if (l.pending > 0) return true;
  return false;
}

/** The governor's knob: the share of the frame period background work may use once booted. */
export function setShare(s) { share = Math.min(0.8, Math.max(0.05, +s || 0)); }

export const budgetStats = () => ({
  frameNo, periodMs: +periodMs.toFixed(2), share, budgetMs: +budgetMs().toFixed(2), debt: +debt.toFixed(2),
  spentThis: +spentThis.toFixed(2), booted,
  lanes: Object.fromEntries([...lanes].map(([k, l]) => [k, {
    spent: Math.round(l.spent), grants: l.grants, denied: l.denied, pending: l.pending, ewma: +l.ewma.toFixed(2) }])),
});

export function __resetForTest() {
  share = 0.36; booted = false; periodMs = 1000 / 60; frameStart = 0; spentThis = 0; debt = 0;
  gpuUnits = 0; grantsThis = 0; frameNo = 0; lanes.clear(); lastTickTs = -1; lastRollTs = -1; lastTickWall = 0;
}
export function __setBootedForTest(b) { booted = !!b; }
