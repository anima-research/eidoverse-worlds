import { foldOffset } from '../../shared/clock-offset.js';
let oneWay = null;
let rtt = [];
const RTT_KEEP = 8;
const STEP_SLACK_MS = 50;
export const localNow = () => performance.timeOrigin + performance.now();
/** One one-way sample. `at` is the performance.now() when `t`'s message event ran, for a message that waited to be
 *  handled (the early socket's drain, net.js connect()); otherwise now. */
export function noteServerTime(t, at = performance.now()) {
  if (typeof t !== 'number' || !Number.isFinite(t)) return;
  oneWay = foldOffset(oneWay, t - performance.timeOrigin - at, at);
  noteServerFloor(t);
}
/** One round trip: t0 when the ask left (localNow), t the authority's clock in the answer, t1 when it came back. */
export function noteRoundTrip(t0, t, t1) {
  if (![t0, t, t1].every((x) => typeof x === 'number' && Number.isFinite(x)) || t1 < t0) return;
  const s = { rtt: t1 - t0, offset: t - (t0 + t1) / 2 };
  rtt = rtt.filter((x) => Math.abs(x.offset - s.offset) <= (x.rtt + s.rtt) / 2 + STEP_SLACK_MS);
  rtt.push(s);
  if (rtt.length > RTT_KEEP) rtt.shift();
}
const bestOffset = () => (rtt.length ? rtt.reduce((a, b) => (b.rtt < a.rtt ? b : a)).offset : oneWay?.offset ?? 0);
const SLEW_RATE = 0.05, SLEW_SNAP_MS = 500;
let shown = null;
function shownOffset() {
  const best = bestOffset(), now = localNow();
  if (shown === null || Math.abs(best - shown.v) > SLEW_SNAP_MS) { shown = { v: best, at: now }; return best; }
  const step = Math.max(0, now - shown.at) * SLEW_RATE; shown.at = now;
  const d = best - shown.v; shown.v += Math.abs(d) <= step ? d : Math.sign(d) * step;
  return shown.v;
}
export const serverNow = () => localNow() + shownOffset();
/** A time `ms` from now on the authority's clock, in whole milliseconds: what a written time (a timed grant's until) must
 *  be, since the authority refuses a fraction (Number.isSafeInteger) and serverNow() carries performance.now()'s. */
export const serverUntil = (ms) => Math.round(serverNow() + ms);
let doubt = null, doubtAt = -Infinity;
const DOUBT_EVERY_MS = 1000;
export const onClockDoubt = (fn) => { doubt = fn; };
export function noteServerFloor(t) {
  if (typeof t !== 'number' || !Number.isFinite(t) || !rtt.length || !doubt) return;
  const now = localNow(); if (t - now <= bestOffset() + clockRtt() / 2 + STEP_SLACK_MS || now - doubtAt < DOUBT_EVERY_MS) return;
  doubtAt = now; doubt();
}
/** Probe/test surface: the raw best estimate and what is shown. */
export const clockDebug = () => ({ best: bestOffset(), shown: shown?.v ?? null });
/** The smallest recent round trip (ms), or null before the first: how sure the estimate is. */
export const clockRtt = () => (rtt.length ? Math.min(...rtt.map((x) => x.rtt)) : null);
