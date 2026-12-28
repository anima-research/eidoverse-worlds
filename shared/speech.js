// speech — shared proximity speech & audio-volume law (#67).
// Pure leaf module used identically by server/speech-gate.ts, client/lib/audio/voice-sfu-bridge.js,
// and mcpl/agent.ts. Voice and text share shared/sound.js gainAt(d, near, radius) multiplied by
// any crossed audio-volume boundary (inOut / outIn). Text stays binary: delivered iff gain > 0.

import { gainAt, TAPER_START } from "./sound.js";
import { audioVolumesAt } from "./zone.js";
import { nameWords } from "./text.js";
import { rolesOf, roleDef } from "./protocol/roles.js";

export const SPEECH_DEFAULTS = Object.freeze({ proximity: false, near: 3, radius: 20 });
export const NEW_WORLD_SPEECH = Object.freeze({ proximity: true, near: 3, radius: 20 });
export const SPEECH_HYSTERESIS = 1.10;
export const MAX_HEARING_RADIUS_MIN_M = 0.5;
export const SPEECH_MAX_RADIUS = 200;

const fin = Number.isFinite;
const pos3 = (p) => Array.isArray(p) && p.length >= 3 && fin(p[0]) && fin(p[1]) && fin(p[2]);

/** Read @world.speech from a folded state or world view (validated at the authority door by componentspec).
 *  Absent = legacy global open-air text with 3..20 m voice. */
export function speechConfigOf(st) {
  const raw = st?.entities?.["@world"]?.c?.speech ?? st?.speech ?? null;
  if (!raw || typeof raw !== "object") return { ...SPEECH_DEFAULTS };
  const radius = fin(raw.radius) && raw.radius > 0 ? raw.radius : SPEECH_DEFAULTS.radius;
  const near = fin(raw.near) && raw.near > 0 ? Math.min(raw.near, TAPER_START * radius) : Math.min(SPEECH_DEFAULTS.near, TAPER_START * radius);
  return { proximity: raw.proximity === true, near, radius };
}

/** Clamp a listener's optional max hearing radius (m), or null when off. */
export function clampMaxHearingRadius(radius) {
  if (radius == null) return null;
  const n = Number(radius);
  if (!fin(n) || n <= 0) return null;
  return Math.max(MAX_HEARING_RADIUS_MIN_M, Math.min(SPEECH_MAX_RADIUS, n));
}

const BUILTIN_PLURAL = { owner: "owners", moderator: "moderators", builder: "builders", basic: "basic members" };
const PERSONAL_READCHAT_HEDGE = "and anyone else the owners have given it to";

/** Human-readable role/group labels currently holding readChat in folded world state `st` (highest rank first).
 *  Includes `default-role.can.readChat` plainly when set (since that covers every signed-in newcomer). */
export function readChatRolesOf(st) {
  const wc = st?.entities?.["@world"]?.c ?? null;
  if (!wc) return null;
  const list = rolesOf(wc)
    .filter((r) => r.can?.readChat)
    .map((r) => (r.builtin && r.name === r.id[0].toUpperCase() + r.id.slice(1) ? BUILTIN_PLURAL[r.id] : r.name));
  const dr = wc["default-role"];
  if (dr && typeof dr === "object" && dr.can?.readChat === true) {
    const newcomerDef = roleDef(wc, typeof dr.role === "string" ? dr.role : "basic");
    if (!newcomerDef?.can?.readChat) list.push("everyone with an account");
  }
  return list;
}

function formatReadChatHolders(readChatRoles) {
  if (!Array.isArray(readChatRoles) || !readChatRoles.length) return `owners by default, ${PERSONAL_READCHAT_HEDGE}`;
  return `${readChatRoles.join(", ")}, ${PERSONAL_READCHAT_HEDGE}`;
}

/** What a room is called to somebody who may not know its name. */
export const UNSEEN_ZONE = "this space";
/** A room's name in a notice: marked as somebody's words unless it's one plain word. */
export const roomWords = (label) => (label === UNSEEN_ZONE ? label : nameWords(label));

/** Server-authored disclosure shown on entering or editing an audio-volume:
 *  - Any containing volume with inOut === 0 (even when wrapped in a higher-priority volume): private booth disclosure
 *    naming every role allowed to read all chat in this world (not only owners).
 *  - Attenuated room (0 < inOut < 1): honest notice that voice is quieter outside while text still carries to full range.
 *  - Reach-changing volume (widening or narrowing speaking radius vs world open-air reach): explicit reach notice.
 *  `entered === false` (in-place edit while stationary inside the same volume) phrases it as "<Name> changed:" instead of "Entered <Name>." */
export function audioVolumeNotice(vol, cfg = null, containingVols = null, entered = true, readChatRoles = null) {
  const list = Array.isArray(containingVols) && containingVols.length ? containingVols : (vol ? [vol] : []);
  const priv = list.find((v) => v && v.inOut === 0) ?? null;
  if (priv) {
    const name = roomWords(priv.label || priv.id);
    const lead = entered ? `Entered ${name}.` : `${name} changed:`;
    const who = formatReadChatHolders(readChatRoles);
    const outBlocked = list.some((v) => v && v.outIn === 0);
    if (outBlocked) {
      return `${lead} People outside can't hear or read you here, and you can't hear them. People allowed to read all chat here (${who}) can read it.`;
    }
    return `${lead} People outside can't hear or read you here. People allowed to read all chat here (${who}) can read it.`;
  }
  if (!vol) return null;
  const name = roomWords(vol.label || vol.id);
  const lead = entered ? `Entered ${name}.` : `${name} changed:`;
  const volR = fin(vol.audioRadius) && vol.audioRadius > 0 ? vol.audioRadius : null;
  const worldProx = cfg?.proximity === true;
  const worldR = worldProx && fin(cfg?.radius) ? cfg.radius : null;
  if (fin(vol.inOut) && vol.inOut > 0 && vol.inOut < 1) {
    const range = volR ?? worldR;
    return range != null
      ? `${lead} Voice is quieter outside, but your text still reaches everyone within ${range} m.`
      : `${lead} Voice is quieter outside, but your text still reaches the whole world.`;
  }
  if (volR != null) {
    if (worldR != null && volR > worldR) return `${lead} Your voice and text carry ${volR} m here.`;
    if (worldR == null || volR < worldR) return `${lead} You are only heard within ${volR} m here.`;
  }
  if (list.some((v) => v && v.outIn === 0)) {
    return `${lead} People outside can't be heard from here, but people outside can still hear you.`;
  }
  return null;
}

/** Shared client state transition for `speech-state` notices (used identically by client/lib/net.js and mcpl/agent.ts).
 *  Returns `{ next, lines, warn }`: top-level `msg.notice` (privacyLost or room removed/changed) prints once and clears
 *  `lastZone` so a stationary occupant never receives a misleading "Left <name>." line. */
export function stepSpeechNotice(prev, msg, worldKey = null) {
  const lines = [];
  let warn = null;
  let next = prev;
  const z = msg?.zone ?? null;
  if (msg?.notice) {
    lines.push(msg.notice);
    if (msg.privacyLost) warn = msg.notice;
    if (!z?.notice) next = null;
  }
  if (z?.notice) {
    if (next?.id !== z.id || next?.notice !== z.notice || next?.world !== worldKey) {
      lines.push(z.notice);
      next = { id: z.id, label: z.label || z.id, notice: z.notice, world: worldKey };
    }
  } else if (next) {
    lines.push(`Left ${roomWords(next.label)}.`);
    next = null;
  }
  return { next, lines, warn };
}

/**
 * Evaluate audibility & perceived loudness (0..1) from speakerPos to listenerPos.
 * - `mode`: "text" (say/caption) or "voice" (SFU/WebAudio).
 * - `wasInRange`: applies SPEECH_HYSTERESIS (1.10×) to the exit rim so boundary steps never flap.
 * - `maxHearingRadius` (compat alias: `earmuffs`): listener-side narrow-only radius cap (never widens past world or volume rules).
 * - `bodilessListener`: spectator or unbound aux leg without readChat.
 * Privacy invariant (PB): EVERY containing volume's boundary multiplies `mult` when crossed, so an
 * enclosing higher-priority volume can never dissolve an inner `inOut === 0` (or `outIn === 0`) booth.
 */
export function speechGain(cfg, volumes, speakerPos, listenerPos, { mode = "text", wasInRange = false, maxHearingRadius = null, earmuffs = null, bodilessListener = false } = {}) {
  const sp = pos3(speakerPos) ? speakerPos : null;
  const lp = pos3(listenerPos) ? listenerPos : null;
  const spkVols = sp ? audioVolumesAt(volumes, sp) : [];
  // A bodiless listener (spectator / unbound aux) is never embodied inside an audio-volume.
  const lisVols = !bodilessListener && lp ? audioVolumesAt(volumes, lp) : [];
  const speakerZone = spkVols[0] ?? null;
  const listenerZone = lisVols[0] ?? null;

  const cfgRadius = fin(cfg?.radius) && cfg.radius > 0 ? cfg.radius : SPEECH_DEFAULTS.radius;
  const cfgNear = fin(cfg?.near) && cfg.near > 0 ? Math.min(cfg.near, TAPER_START * cfgRadius) : Math.min(SPEECH_DEFAULTS.near, TAPER_START * cfgRadius);
  const effRadius = fin(speakerZone?.audioRadius) && speakerZone.audioRadius > 0 ? speakerZone.audioRadius : cfgRadius;
  const effNear = Math.min(fin(speakerZone?.audioNear) && speakerZone.audioNear > 0 ? speakerZone.audioNear : cfgNear, TAPER_START * effRadius);

  let mult = 1;
  if (spkVols.length || lisVols.length) {
    const lisIds = new Set(lisVols.map((v) => v.id));
    const spkIds = new Set(spkVols.map((v) => v.id));
    for (const v of spkVols) if (!lisIds.has(v.id)) mult *= fin(v.inOut) ? v.inOut : 1;
    for (const v of lisVols) if (!spkIds.has(v.id)) mult *= fin(v.outIn) ? v.outIn : 1;
  }

  const distance = !bodilessListener && sp && lp ? Math.hypot(sp[0] - lp[0], sp[1] - lp[1], sp[2] - lp[2]) : null;
  const cap = clampMaxHearingRadius(maxHearingRadius ?? earmuffs);
  const rangedByWorld = mode === "voice" || cfg?.proximity === true || (fin(speakerZone?.audioRadius) && speakerZone.audioRadius > 0);
  const baseRadius = rangedByWorld ? effRadius : Infinity;
  const effectiveRadius = cap != null ? Math.min(baseRadius, cap) : baseRadius;

  if (mult <= 0) {
    return { audible: false, gain: 0, distance, speakerZone, listenerZone, effectiveRadius };
  }
  // PA (#67): in a proximity-ranged world/stage, a bodiless listener without readChat has no body position and hears nothing.
  if (bodilessListener && rangedByWorld) {
    return { audible: false, gain: 0, distance: null, speakerZone, listenerZone: null, effectiveRadius };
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
  const rawGain = mode === "voice" && distance >= effectiveRadius ? 0 : gainAt(dEval, Math.min(effNear, TAPER_START * effectiveRadius), effectiveRadius);
  const gain = rawGain * mult;
  // For voice inside the hysteresis band, SFU keeps forwarding (audible: true) while client audio fades smoothly to 0 at effectiveRadius.
  const audible = mode === "voice" ? (distance < cutoff && mult > 0) : gain > 0;
  return { audible, gain, distance, speakerZone, listenerZone, effectiveRadius };
}
