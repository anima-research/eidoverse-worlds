// eyeglow-standing — may this headset session have glow (vr-glow.js)? No imports: the governor reads it once a second, and a
// test drives it without a GPU. A session earns it: EARN_S seconds in a row, once its shaders are ready, at the headset's full
// rate without it. A session that then falls short loses it until the next one: glow that comes and goes is its own annoyance.
export const EARN_S = 3;
export const fresh = () => ({ warmed: false, warming: false, smooth: 0, since: 0, shed: false });
let session = null;
/** The session being drawn, or null when none is. */
export const eyeSession = () => session;
export function setEyeSession(s) { session = s; return s; }
/** The governor: this second held the headset's rate (or not), with nothing loading. */
export function eyeGlowSmooth(full) { if (session?.warmed && !session.since) session.smooth = full ? session.smooth + 1 : 0; }
/** The governor: the session is dropping frames. True when that took a glow that was being drawn. */
export function shedEyeGlow() { if (!session?.since || session.shed || session.forced) return false; session.shed = true; return true; }
