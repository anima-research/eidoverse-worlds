// Acoustic rooms, audio effects, portal blending, sound transmission, and voice-relay helpers (C-12).
// Pure shared module usable by authority checks, server gates, and client audio realization.

import { gainAt, evenGainAt } from "./sound.js";
import { audioVolumesOf, audioVolumesAt, inZoneShape } from "./zone.js";
import { worldPose, offChain } from "./protocol/sim-layer.js";
import { qRotate, qConj } from "./rot.js";
import { isValidTagPattern } from "./tags.js";
import { graphemes } from "./text.js";

const fin = (x) => typeof x === "number" && Number.isFinite(x);
const v3 = (x) => Array.isArray(x) && x.length === 3 && x.every(fin);
const isPlainObj = (x) => !!x && typeof x === "object" && !Array.isArray(x);
const clamp01 = (x) => Math.max(0, Math.min(1, x));

export const AUDIO_EFFECT_KINDS = Object.freeze(["filter", "delay", "distortion", "chorus", "compressor"]);
export const AUDIO_FILTER_MODES = Object.freeze(["low", "high", "band"]);
export const AUDIO_EFFECT_MAX = 4;
export const AUDIO_DELAY_FEEDBACK_MAX = 0.85;
export const AUDIO_REVERB_PRESETS = Object.freeze(["none", "room", "hall", "cathedral", "cave", "booth", "forest"]);
export const SOUND_GROUPS = Object.freeze(["music", "effects", "ambience"]);
export const SOUND_SYNCS = Object.freeze(["local", "clock"]);
export const AUDIO_LABEL_MAX = 40;
export const AUDIO_PORTALS_MAX = 8;

const FILTER_KEYS = new Set(["kind", "mode", "frequency", "q"]);
const DELAY_KEYS = new Set(["kind", "time", "feedback", "mix"]);
const DISTORTION_KEYS = new Set(["kind", "drive"]);
const CHORUS_KEYS = new Set(["kind", "rate", "depth", "mix"]);
const COMPRESSOR_KEYS = new Set(["kind", "threshold", "ratio"]);

/** Validate an `AudioEffect[]` array (0..4 kind-discriminated effects).
 *  Returns `null` when valid, else `{ code: "shape", reason, fix }`. */
export function checkAudioEffects(effects, at = "effects") {
  if (!Array.isArray(effects)) {
    return {
      code: "shape",
      reason: `${at} must be an array of 0..${AUDIO_EFFECT_MAX} AudioEffect objects`,
      fix: "pass an array like [{kind: 'filter', mode: 'low', frequency: 1200}]",
    };
  }
  if (effects.length > AUDIO_EFFECT_MAX) {
    return {
      code: "shape",
      reason: `${at} has ${effects.length} effects (at most ${AUDIO_EFFECT_MAX})`,
      fix: `keep at most ${AUDIO_EFFECT_MAX} effects in ${at}`,
    };
  }
  for (let i = 0; i < effects.length; i++) {
    const fx = effects[i];
    const loc = `${at}[${i}]`;
    if (!isPlainObj(fx) || typeof fx.kind !== "string" || !AUDIO_EFFECT_KINDS.includes(fx.kind)) {
      return {
        code: "shape",
        reason: `${loc}.kind must be one of ${AUDIO_EFFECT_KINDS.join(" | ")}`,
        fix: `set kind to one of: ${AUDIO_EFFECT_KINDS.join(", ")}`,
      };
    }
    if (fx.kind === "filter") {
      for (const k of Object.keys(fx)) {
        if (!FILTER_KEYS.has(k)) return { code: "shape", reason: `${loc}: unknown key '${k}' for filter effect`, fix: "filter takes: kind, mode, frequency, q?" };
      }
      if (!AUDIO_FILTER_MODES.includes(fx.mode)) {
        return { code: "shape", reason: `${loc}.mode must be one of ${AUDIO_FILTER_MODES.join(" | ")}`, fix: "set mode to 'low', 'high', or 'band'" };
      }
      if (!fin(fx.frequency) || fx.frequency < 40 || fx.frequency > 18000) {
        return { code: "shape", reason: `${loc}.frequency must be 40..18000 Hz`, fix: "set frequency between 40 and 18000" };
      }
      if (fx.q !== undefined && (!fin(fx.q) || fx.q < 0.1 || fx.q > 12)) {
        return { code: "shape", reason: `${loc}.q must be 0.1..12`, fix: "set q between 0.1 and 12" };
      }
    } else if (fx.kind === "delay") {
      for (const k of Object.keys(fx)) {
        if (!DELAY_KEYS.has(k)) return { code: "shape", reason: `${loc}: unknown key '${k}' for delay effect`, fix: "delay takes: kind, time, feedback, mix" };
      }
      if (!fin(fx.time) || fx.time < 0.01 || fx.time > 1.5) {
        return { code: "shape", reason: `${loc}.time must be 0.01..1.5 s`, fix: "set time between 0.01 and 1.5" };
      }
      if (!fin(fx.feedback) || fx.feedback < 0 || fx.feedback > AUDIO_DELAY_FEEDBACK_MAX) {
        return { code: "shape", reason: `${loc}.feedback must be 0..${AUDIO_DELAY_FEEDBACK_MAX}`, fix: `set feedback between 0 and ${AUDIO_DELAY_FEEDBACK_MAX}` };
      }
      if (!fin(fx.mix) || fx.mix < 0 || fx.mix > 1) {
        return { code: "shape", reason: `${loc}.mix must be 0..1`, fix: "set mix between 0 and 1" };
      }
    } else if (fx.kind === "distortion") {
      for (const k of Object.keys(fx)) {
        if (!DISTORTION_KEYS.has(k)) return { code: "shape", reason: `${loc}: unknown key '${k}' for distortion effect`, fix: "distortion takes: kind, drive" };
      }
      if (!fin(fx.drive) || fx.drive < 0 || fx.drive > 1) {
        return { code: "shape", reason: `${loc}.drive must be 0..1`, fix: "set drive between 0 and 1" };
      }
    } else if (fx.kind === "chorus") {
      for (const k of Object.keys(fx)) {
        if (!CHORUS_KEYS.has(k)) return { code: "shape", reason: `${loc}: unknown key '${k}' for chorus effect`, fix: "chorus takes: kind, rate, depth, mix" };
      }
      if (!fin(fx.rate) || fx.rate < 0.1 || fx.rate > 8) {
        return { code: "shape", reason: `${loc}.rate must be 0.1..8 Hz`, fix: "set rate between 0.1 and 8" };
      }
      if (!fin(fx.depth) || fx.depth < 0 || fx.depth > 1) {
        return { code: "shape", reason: `${loc}.depth must be 0..1`, fix: "set depth between 0 and 1" };
      }
      if (!fin(fx.mix) || fx.mix < 0 || fx.mix > 1) {
        return { code: "shape", reason: `${loc}.mix must be 0..1`, fix: "set mix between 0 and 1" };
      }
    } else if (fx.kind === "compressor") {
      for (const k of Object.keys(fx)) {
        if (!COMPRESSOR_KEYS.has(k)) return { code: "shape", reason: `${loc}: unknown key '${k}' for compressor effect`, fix: "compressor takes: kind, threshold, ratio" };
      }
      if (!fin(fx.threshold) || fx.threshold < -48 || fx.threshold > 0) {
        return { code: "shape", reason: `${loc}.threshold must be -48..0 dB`, fix: "set threshold between -48 and 0" };
      }
      if (!fin(fx.ratio) || fx.ratio < 1 || fx.ratio > 20) {
        return { code: "shape", reason: `${loc}.ratio must be 1..20`, fix: "set ratio between 1 and 20" };
      }
    }
  }
  return null;
}

/** Validate additive C-12 optional fields on `sound`. Returns `null` or `{ code, reason, fix }`. */
export function checkSoundExtras(st, id, comp, v) {
  if (!isPlainObj(v)) return null;
  const at = `${id}.${comp}`;
  if (v.label !== undefined) {
    if (typeof v.label !== "string" || graphemes(v.label) > AUDIO_LABEL_MAX) {
      return { code: "shape", reason: `${at}.label must be a string (<= ${AUDIO_LABEL_MAX} chars)`, fix: `shorten label to <= ${AUDIO_LABEL_MAX} characters` };
    }
  }
  if (v.group !== undefined && !SOUND_GROUPS.includes(v.group)) {
    return { code: "shape", reason: `${at}.group must be one of ${SOUND_GROUPS.join(" | ")}`, fix: "use 'music', 'effects', or 'ambience'" };
  }
  if (v.sync !== undefined && !SOUND_SYNCS.includes(v.sync)) {
    return { code: "shape", reason: `${at}.sync must be one of ${SOUND_SYNCS.join(" | ")}`, fix: "use 'local' or 'clock'" };
  }
  if (v.duck !== undefined) {
    if (!isPlainObj(v.duck)) {
      return { code: "shape", reason: `${at}.duck must be {by: 1..24, release?: 0.1..3}`, fix: "e.g. duck: {by: 6, release: 0.5}" };
    }
    for (const k of Object.keys(v.duck)) {
      if (k !== "by" && k !== "release") {
        return { code: "shape", reason: `${at}.duck: unknown key '${k}'`, fix: "duck takes: by (1..24 dB), release? (0.1..3 s)" };
      }
    }
    if (!fin(v.duck.by) || v.duck.by < 1 || v.duck.by > 24) {
      return { code: "shape", reason: `${at}.duck.by must be 1..24 dB`, fix: "set duck.by between 1 and 24" };
    }
    if (v.duck.release !== undefined && (!fin(v.duck.release) || v.duck.release < 0.1 || v.duck.release > 3)) {
      return { code: "shape", reason: `${at}.duck.release must be 0.1..3 s`, fix: "set duck.release between 0.1 and 3" };
    }
  }
  if (v.polyphony !== undefined && (!Number.isInteger(v.polyphony) || v.polyphony < 1 || v.polyphony > 16)) {
    return { code: "bounds", reason: `${at}.polyphony must be an integer 1..16`, fix: "set polyphony between 1 and 16" };
  }
  if (v.occlude !== undefined && typeof v.occlude !== "boolean") {
    return { code: "shape", reason: `${at}.occlude must be a boolean`, fix: "set occlude to true or false" };
  }
  if (v.offset !== undefined && (!fin(v.offset) || v.offset < 0 || v.offset > 86400)) {
    return { code: "bounds", reason: `${at}.offset must be 0..86400 s`, fix: "set offset between 0 and 86400" };
  }
  if (v.effects !== undefined) {
    const bad = checkAudioEffects(v.effects, `${at}.effects`);
    if (bad) return bad;
  }
  return null;
}

/** Validate additive C-12 optional fields on `audio-volume`. Returns `null` or `{ code, reason, fix }`. */
export function checkAudioVolumeExtras(st, id, comp, v) {
  if (!isPlainObj(v)) return null;
  const at = `${id}.${comp}`;
  if (v.reverb !== undefined && !AUDIO_REVERB_PRESETS.includes(v.reverb)) {
    return {
      code: "shape",
      reason: `${at}.reverb must be one of ${AUDIO_REVERB_PRESETS.join(" | ")} (character name, never a file path)`,
      fix: `set reverb to one of: ${AUDIO_REVERB_PRESETS.join(", ")}`,
    };
  }
  if (v.reverbMix !== undefined && (!fin(v.reverbMix) || v.reverbMix < 0 || v.reverbMix > 1)) {
    return { code: "bounds", reason: `${at}.reverbMix must be 0..1`, fix: "set reverbMix between 0 and 1 (default 0.3)" };
  }
  if (v.portals !== undefined) {
    if (!Array.isArray(v.portals) || v.portals.length > AUDIO_PORTALS_MAX) {
      return { code: "shape", reason: `${at}.portals must be an array of at most ${AUDIO_PORTALS_MAX} entity ids`, fix: "pass up to 8 portal door entity ids" };
    }
    const seen = new Set();
    for (let i = 0; i < v.portals.length; i++) {
      const p = v.portals[i];
      if (typeof p !== "string" || !p) {
        return { code: "shape", reason: `${at}.portals[${i}] must be a non-empty entity id`, fix: "pass entity ids of openable doors" };
      }
      if (seen.has(p)) {
        return { code: "shape", reason: `${at}.portals contains duplicate id '${p}'`, fix: "list each portal door at most once" };
      }
      seen.add(p);
    }
  }
  if (v.effects !== undefined) {
    const bad = checkAudioEffects(v.effects, `${at}.effects`);
    if (bad) return bad;
  }
  if (v.who !== undefined && typeof v.who === "string" && v.who.startsWith("tag:")) {
    if (!isValidTagPattern(v.who.slice(4))) {
      return { code: "shape", reason: `${at}.who: invalid tag pattern ${JSON.stringify(v.who)}`, fix: "e.g. 'tag:speaker'" };
    }
  }
  return null;
}

/** Validate `voice-relay` field shapes and ranges. Cross-entity `from` zone & `inOut < 1` checks run in `zoneRules`. */
export function checkVoiceRelayDef(st, id, comp, v) {
  const at = `${id}.${comp}`;
  if (!isPlainObj(v)) {
    return { code: "shape", reason: `${at} must be an object {from, on?, volume?, near?, radius?, spatial?, effects?, label?}`, fix: "e.g. {from: 'stage-1'}" };
  }
  if (typeof v.from !== "string" || !v.from) {
    return { code: "shape", reason: `${at}.from must be a non-empty entity id`, fix: "set from to the entity id with a non-global zone" };
  }
  if (v.near !== undefined && v.radius !== undefined && fin(v.near) && fin(v.radius) && v.near > v.radius) {
    return { code: "bounds", reason: `${at}.near (${v.near}) can't be above radius (${v.radius})`, fix: "set near <= radius" };
  }
  if (v.label !== undefined && (typeof v.label !== "string" || graphemes(v.label) > AUDIO_LABEL_MAX)) {
    return { code: "shape", reason: `${at}.label must be a string (<= ${AUDIO_LABEL_MAX} chars)`, fix: `shorten label to <= ${AUDIO_LABEL_MAX} characters` };
  }
  if (v.effects !== undefined) {
    const bad = checkAudioEffects(v.effects, `${at}.effects`);
    if (bad) return bad;
  }
  return null;
}

// ── Play-overlay reader helper ──────────────────────────────────────────────

function readPlayVal(playValues, addr) {
  if (!playValues) return undefined;
  if (typeof playValues.getValue === "function") return playValues.getValue(addr, null);
  if (playValues instanceof Map) return playValues.get(addr);
  if (typeof playValues === "object" && Object.hasOwn(playValues, addr)) return playValues[addr];
  return undefined;
}

/** Read an `openable` portal entity's open fraction in `[0, 1]`.
 *  Checks play overlay (`<id>/openable.open` or `<id>/openable.fraction`) before stored `openable.open`. */
export function openFractionOfPortal(st, portalId, playValues = null) {
  const ent = st?.entities?.[portalId];
  if (!ent || offChain(st, portalId)) return 0;
  const op = ent.c?.openable;
  if (!op || typeof op !== "object") return 0;
  const pvFrac = readPlayVal(playValues, `${portalId}/openable.fraction`);
  if (fin(pvFrac)) return clamp01(pvFrac);
  const pvOpen = readPlayVal(playValues, `${portalId}/openable.open`);
  if (fin(pvOpen)) return clamp01(pvOpen);
  if (typeof pvOpen === "boolean") return pvOpen ? 1 : 0;
  if (fin(op.open)) return clamp01(op.open);
  return op.open === true ? 1 : 0;
}

/** Pure `effectiveAudioVolumeGains(st, volEntityId, playValues)`:
 *  Blends `audio-volume`'s `inOut` and `outIn` linearly toward `1.0` based on the maximum open fraction
 *  of any `openable` entity listed in `portals`.
 *  `boothPrivate` is true iff `baseInOut === 0` AND every portal is completely closed (`openFraction === 0`).
 *  As soon as any portal opens (`> 0`), `boothPrivate` clears immediately! */
export function effectiveAudioVolumeGains(st, volEntityId, playValues = null) {
  const ent = st?.entities?.[volEntityId];
  const av = ent?.c?.["audio-volume"];
  if (!ent || !av || typeof av !== "object" || offChain(st, volEntityId)) {
    return { inOut: 1, outIn: 1, openFraction: 1, boothPrivate: false };
  }
  const baseInOut = fin(av.inOut) ? clamp01(av.inOut) : 1;
  const baseOutIn = fin(av.outIn) ? clamp01(av.outIn) : 1;
  let openFraction = 0;
  if (Array.isArray(av.portals) && av.portals.length > 0) {
    for (const pid of av.portals) {
      const f = openFractionOfPortal(st, pid, playValues);
      if (f > openFraction) openFraction = f;
    }
  }
  const inOut = baseInOut + (1 - baseInOut) * openFraction;
  const outIn = baseOutIn + (1 - baseOutIn) * openFraction;
  const boothPrivate = baseInOut === 0 && openFraction === 0;
  return { inOut, outIn, openFraction, boothPrivate };
}

/** Pure `soundGainBetween(st, srcPos, listenerPos, playValues)`:
 *  Applies `audio-volume.inOut` and `outIn` (with `portals` door blending!) to ALL sound (not only speech).
 *  Every crossed volume boundary multiplies the returned transmission gain in `[0, 1]`. */
export function soundGainBetween(st, srcPos, listenerPos, playValues = null, { poseOf } = {}) {
  if (!st?.entities || !v3(srcPos) || !v3(listenerPos)) return 1;
  const volumes = audioVolumesOf(st, poseOf ? { poseOf } : undefined);
  if (!volumes.length) return 1;
  const srcVols = audioVolumesAt(volumes, srcPos);
  const lisVols = audioVolumesAt(volumes, listenerPos);
  if (!srcVols.length && !lisVols.length) return 1;
  const srcIds = new Set(srcVols.map((v) => v.id));
  const lisIds = new Set(lisVols.map((v) => v.id));
  let mult = 1;
  for (const v of srcVols) {
    if (!lisIds.has(v.id)) {
      mult *= effectiveAudioVolumeGains(st, v.id, playValues).inOut;
    }
  }
  for (const v of lisVols) {
    if (!srcIds.has(v.id)) {
      mult *= effectiveAudioVolumeGains(st, v.id, playValues).outIn;
    }
  }
  return clamp01(mult);
}

/** Convenience: full spatial sound gain from a `sound` entity to `listenerPos`, including distance falloff,
 *  `sound.volume`, and `soundGainBetween` acoustic room attenuation. */
export function spatialSoundGain(st, soundEntityId, listenerPos, playValues = null, { poseOf = (id) => worldPose(st, id) } = {}) {
  const ent = st?.entities?.[soundEntityId];
  const snd = ent?.c?.sound;
  if (!ent || !snd || typeof snd !== "object" || offChain(st, soundEntityId)) return 0;
  const playing = readPlayVal(playValues, `${soundEntityId}/sound.playing`);
  if (playing === false || (playing === undefined && snd.playing === false)) return 0;
  const pose = poseOf(soundEntityId);
  if (!pose || !v3(pose.pos) || !v3(listenerPos)) return 0;
  const d = Math.hypot(pose.pos[0] - listenerPos[0], pose.pos[1] - listenerPos[1], pose.pos[2] - listenerPos[2]);
  const radius = fin(snd.radius) && snd.radius > 0 ? snd.radius : 12;
  const near = fin(snd.near) && snd.near > 0 ? snd.near : 1.5;
  const vol = fin(snd.volume) ? clamp01(snd.volume) : 0.8;
  const distGain = snd.spatial === false ? evenGainAt(d, radius) : gainAt(d, near, radius);
  if (distGain <= 0 || vol <= 0) return 0;
  return distGain * vol * soundGainBetween(st, pose.pos, listenerPos, playValues, { poseOf });
}

// Build a world-space zone descriptor for any entity with a non-global `zone` component.
function zoneShapeOf(st, entityId, poseOf) {
  const ent = st?.entities?.[entityId];
  const z = ent?.c?.zone;
  if (!ent || !z || typeof z !== "object" || z.global === true || offChain(st, entityId)) return null;
  const shape = z.shape;
  if (!["box", "sphere", "capsule", "cylinder"].includes(shape)) return null;
  if (shape === "box" && !v3(z.size)) return null;
  if ((shape === "sphere" || shape === "capsule" || shape === "cylinder") && !(fin(z.radius) && z.radius > 0)) return null;
  if ((shape === "capsule" || shape === "cylinder") && !(fin(z.height) && z.height > 0)) return null;
  const pose = poseOf(entityId);
  if (!pose || !v3(pose.pos)) return null;
  const scale = v3(pose.scale) ? pose.scale.map(Math.abs) : [1, 1, 1];
  const q = Array.isArray(pose.q) && pose.q.length === 4 ? pose.q : [0, 0, 0, 1];
  const center = [...pose.pos];
  const toLocal = (p) => qRotate(qConj(q), [p[0] - center[0], p[1] - center[1], p[2] - center[2]]);
  if (shape === "box") return { shape, center, q, toLocal, size: z.size.map((x, i) => Math.abs(x) * scale[i]) };
  if (shape === "sphere") return { shape, center, q, toLocal, radius: z.radius * Math.max(scale[0], scale[1], scale[2]) };
  return { shape, center, q, toLocal, radius: z.radius * Math.max(scale[0], scale[2]), height: z.height * scale[1] };
}

/** Pure `voiceRelayReaches(st, speakerPos, listenerPos, speakerOptedIn, playValues)`:
 *  Returns maximum active voice-relay gain in `[0, 1]` from `speakerPos` to `listenerPos`.
 *  Always returns `0` unless `speakerOptedIn === true` AND speaker is inside `from`'s non-global zone
 *  AND relay `on !== false` (respecting play overlay `<id>/voice-relay.on`) AND `from` has no `audio-volume.inOut < 1`. */
export function voiceRelayReaches(st, speakerPos, listenerPos, speakerOptedIn, playValues = null, { poseOf = (id) => worldPose(st, id) } = {}) {
  if (speakerOptedIn !== true) return 0;
  if (!st?.entities || !v3(speakerPos) || !v3(listenerPos)) return 0;
  let best = 0;
  for (const id of Object.keys(st.entities)) {
    if (id === "@world") continue;
    const ent = st.entities[id];
    const relay = ent?.c?.["voice-relay"];
    if (!relay || typeof relay !== "object" || offChain(st, id)) continue;
    const playOn = readPlayVal(playValues, `${id}/voice-relay.on`);
    const isOn = typeof playOn === "boolean" ? playOn : (relay.on !== false);
    if (!isOn) continue;
    const fromId = relay.from;
    if (typeof fromId !== "string" || !fromId) continue;
    const fromEnt = st.entities[fromId];
    if (!fromEnt || offChain(st, fromId)) continue;
    const fromAv = fromEnt.c?.["audio-volume"];
    if (fromAv && typeof fromAv === "object" && fin(fromAv.inOut) && fromAv.inOut < 1) continue;
    const fromZone = zoneShapeOf(st, fromId, poseOf);
    if (!fromZone || !inZoneShape(speakerPos, fromZone)) continue;
    const relayPose = poseOf(id);
    if (!relayPose || !v3(relayPose.pos)) continue;
    const d = Math.hypot(relayPose.pos[0] - listenerPos[0], relayPose.pos[1] - listenerPos[1], relayPose.pos[2] - listenerPos[2]);
    const radius = fin(relay.radius) && relay.radius > 0 ? relay.radius : 40;
    const near = fin(relay.near) && relay.near > 0 ? relay.near : 3;
    const vol = fin(relay.volume) ? clamp01(relay.volume) : 0.8;
    const distGain = relay.spatial === false ? evenGainAt(d, radius) : gainAt(d, near, radius);
    if (distGain <= 0 || vol <= 0) continue;
    const roomMult = soundGainBetween(st, relayPose.pos, listenerPos, playValues, { poseOf });
    const g = distGain * vol * roomMult;
    if (g > best) best = g;
  }
  return clamp01(best);
}
