/** the floor: one 15 Hz interval is 66 ms; 110 rides out a late packet, not a dropped one (that needs 133 ms; the body holds at the newest) */
export const INTERP_MS = 110;
/** the most a body is drawn behind: past this, lag reads worse than a hitch */
export const INTERP_MAX_MS = 600;
export const SEND_MS = 66;
const RISE = 0.25, FALL = 0.02;

/** What a slow sender adds (the agent server's bodies send every 100 ms), or its body stops between samples: its pace past
 *  SEND_MS. The pace is the shortest of its last gaps: a longer one is a body that stood still, and holding it is right. */
export function sendWait(times, stamp) {
  const t = [...times.slice(-3), stamp];
  const pace = Math.min(...t.slice(1).map((x, i) => x - t[i]));
  return Number.isFinite(pace) ? Math.max(0, pace - SEND_MS) : 0;
}

/** One sample's lateness (ms between its stamp and its arrival, on serverNow()) folded into a body's estimate (null: none yet). */
export function noteLateness(est, lateMs) {
  if (!Number.isFinite(lateMs)) return est;
  const l = Math.min(Math.max(0, lateMs), INTERP_MAX_MS);
  if (est == null) return l;
  return est + (l - est) * (l > est ? RISE : FALL);
}
/** The delay to draw a body at, from its estimate. */
export const interpDelay = (est) => (est == null ? INTERP_MS : Math.min(INTERP_MAX_MS, Math.max(INTERP_MS, est + SEND_MS)));
