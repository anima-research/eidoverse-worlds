// speech — shared proximity speech & audio-volume law (#67).
// Pure leaf module used identically by server/speech-gate.ts, client/lib/audio/voicesfubridge.js,
// and mcpl/agent.ts. Voice and text share shared/sound.js gainAt(d, near, radius) multiplied by
// any crossed audio-volume boundary (inOut / outIn). Text stays binary: delivered iff gain > 0.

import { gainAt } from "./sound.js";
import { audioVolumeAt } from "./zone.js";

export const SPEECH_DEFAULTS = Object.freeze({ proximity: false, near: 3, radius: 20 });
export const NEW_WORLD_SPEECH = Object.freeze({ proximity: true, near: 3, radius: 20 });
export const SPEECH_HYSTERESIS = 1.10;
export const EARMUFFS_MIN_M = 0.5;
export const SPEECH_MAX_RADIUS = 200;

const fin = Number.isFinite;
const pos3 = (p) => Array.isArray(p) && p.length >= 3 && fin(p[0]) && fin(p[1]) && fin(p[2]);

/** Read @world.speech from a folded state or world view. Absent = legacy global open-air text with 3..20 m voice. */
export function speechConfigOf(st) {
  const raw = st?.entities?.["@world"]?.c?.speech ?? st?.speech ?? null;
  if (!raw || typeof raw !== "object") return { ...SPEECH_DEFAULTS };
  const radius = fin(raw.radius) && raw.radius >= 1 && raw.radius <= SPEECH_MAX_RADIUS ? raw.radius : SPEECH_DEFAULTS.radius;
  const nearRaw = fin(raw.near) && raw.near > 0 && raw.near <= SPEECH_MAX_RADIUS ? raw.near : SPEECH_DEFAULTS.near;
  return {
    proximity: raw.proximity === true,
    near: Math.min(nearRaw, radius),
    radius,
  };
}

/** Clamp a listener's optional earmuffs radius (m), or null when off. */
export function clampEarmuffs(radius) {
  if (radius == null) return null;
  const n = Number(radius);
  if (!fin(n) || n <= 0) return null;
  return Math.max(EARMUFFS_MIN_M, Math.min(SPEECH_MAX_RADIUS, n));
}

/** Server-authored disclosure shown on entering an audio-volume. Returned ONLY when inOut === 0 (never on attenuated rooms where text can still carry outside). */
export function audioVolumeNotice(vol) {
  if (!vol || vol.inOut !== 0) return null;
  const name = vol.label || vol.id;
  if (vol.outIn === 0) {
    return `Entered ${name}. People outside can't hear or read you here, and you can't hear them. This world's owners can read it.`;
  }
  return `Entered ${name}. People outside can't hear or read you here. This world's owners can read it.`;
}

/**
 * Evaluate audibility & perceived loudness (0..1) from speakerPos to listenerPos.
 * - `mode`: "text" (say/caption) or "voice" (SFU/WebAudio).
 * - `wasInRange`: applies SPEECH_HYSTERESIS (1.10×) to the exit rim so boundary steps never flap.
 * - `earmuffs`: listener-side narrow-only radius cap (never widens past world or volume rules).
 * - `bodilessListener`: spectator without readChat.
 */
export function speechGain(cfg, volumes, speakerPos, listenerPos, { mode = "text", wasInRange = false, earmuffs = null, bodilessListener = false } = {}) {
  const sp = pos3(speakerPos) ? speakerPos : null;
  const lp = pos3(listenerPos) ? listenerPos : null;
  const speakerZone = sp ? audioVolumeAt(volumes, sp) : null;
  // A bodiless listener (spectator) is never embodied inside an audio-volume, even if their camera anchor overlaps one.
  const listenerZone = !bodilessListener && lp ? audioVolumeAt(volumes, lp) : null;

  const cfgRadius = fin(cfg?.radius) && cfg.radius > 0 ? Math.min(SPEECH_MAX_RADIUS, cfg.radius) : SPEECH_DEFAULTS.radius;
  const cfgNear = fin(cfg?.near) && cfg.near > 0 ? Math.min(cfg.near, cfgRadius) : Math.min(SPEECH_DEFAULTS.near, cfgRadius);
  const effRadius = fin(speakerZone?.audioRadius) && speakerZone.audioRadius > 0
    ? Math.min(SPEECH_MAX_RADIUS, speakerZone.audioRadius) : cfgRadius;
  const rawNear = fin(speakerZone?.audioNear) && speakerZone.audioNear > 0 ? speakerZone.audioNear : cfgNear;
  const effNear = Math.min(rawNear, effRadius);

  const clampMult = (m) => (fin(m) ? Math.max(0, Math.min(1, m)) : 1);
  const sameZone = !!(speakerZone && listenerZone && speakerZone.id === listenerZone.id);
  let mult = 1;
  if (!sameZone) {
    if (speakerZone) mult *= clampMult(speakerZone.inOut);
    if (listenerZone) mult *= clampMult(listenerZone.outIn);
  }

  const distance = sp && lp ? Math.hypot(sp[0] - lp[0], sp[1] - lp[1], sp[2] - lp[2]) : null;
  const ear = clampEarmuffs(earmuffs);
  const rangedByWorld = mode === "voice" || cfg?.proximity === true || (fin(speakerZone?.audioRadius) && speakerZone.audioRadius > 0);
  const baseRadius = rangedByWorld ? effRadius : Infinity;
  const effectiveRadius = ear != null ? Math.min(baseRadius, ear) : baseRadius;

  if (mult <= 0) {
    return { audible: false, gain: 0, distance, speakerZone, listenerZone, effectiveRadius };
  }
  if (!Number.isFinite(effectiveRadius)) {
    return { audible: true, gain: mult, distance, speakerZone, listenerZone, effectiveRadius };
  }
  if (distance === null) {
    return { audible: !bodilessListener, gain: bodilessListener ? 0 : mult, distance: null, speakerZone, listenerZone, effectiveRadius };
  }
  const cutoff = wasInRange ? effectiveRadius * SPEECH_HYSTERESIS : effectiveRadius;
  if (distance >= cutoff) {
    return { audible: false, gain: 0, distance, speakerZone, listenerZone, effectiveRadius };
  }
  // Inside the 10% exit hysteresis band, clamp d slightly below effectiveRadius so gainAt stays > 0 until exit.
  const dEval = mode === "voice" ? distance : Math.min(distance, effectiveRadius * 0.9999);
  const rawGain = mode === "voice" && distance >= effectiveRadius ? 0 : gainAt(dEval, Math.min(effNear, effectiveRadius), effectiveRadius);
  const gain = rawGain * mult;
  // For voice inside the hysteresis band, SFU keeps forwarding (audible: true) while client audio fades smoothly to 0 at effectiveRadius.
  const audible = mode === "voice" ? (distance < cutoff && mult > 0) : gain > 0;
  return { audible, gain, distance, speakerZone, listenerZone, effectiveRadius };
}
