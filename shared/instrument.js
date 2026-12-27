// Inline-synth `instrument` component, scale snapping, VoicePool, and ephemeral `note` verb helpers (C-12).
// Pure shared module usable by authority checks/verbs, rules engine, and client synth realization.

import { checkAudioEffects, AUDIO_LABEL_MAX } from "./audio-fx.js";
import { isValidTagPattern } from "./tags.js";
import { graphemes } from "./text.js";

const fin = (x) => typeof x === "number" && Number.isFinite(x);
const isPlainObj = (x) => !!x && typeof x === "object" && !Array.isArray(x);

export const INSTRUMENT_PATCHES = Object.freeze([
  "piano", "organ", "strings", "pluck", "marimba", "bass", "bell", "drums", "pad", "custom",
]);
export const INSTRUMENT_SCALES = Object.freeze(["chromatic", "major", "minor", "pentatonic"]);
export const INSTRUMENT_WAVES = Object.freeze(["sine", "triangle", "saw", "square", "noise"]);

export const SCALE_INTERVALS = Object.freeze({
  chromatic: Object.freeze([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]),
  major: Object.freeze([0, 2, 4, 5, 7, 9, 11]),
  minor: Object.freeze([0, 2, 3, 5, 7, 8, 10]),
  pentatonic: Object.freeze([0, 2, 4, 7, 9]),
});

export const INSTRUMENT_DEFAULTS = Object.freeze({
  interactive: true,
  patch: "piano",
  polyphony: 8,
  scale: "chromatic",
  rootNote: 0,
  keys: Object.freeze([36, 84]),
  maxRange: 6,
  volume: 0.8,
  near: 1.5,
  radius: 16,
  who: "basic",
});

export const NOTE_PLAYER_RATE = 24; // notes/sec per player
export const NOTE_WORLD_RATE = 120; // notes/sec per world
export const NOTE_RATE_WINDOW_MS = 1000;
export const DEFAULT_PLAY_NOTE = 60; // middle C4

const SYNTH_KEYS = new Set(["oscillators", "samples", "attack", "decay", "sustain", "release", "filterFreq", "filterQ"]);
const OSC_KEYS = new Set(["wave", "detune", "gain"]);

/** Normalize an `instrument` component value with defaults applied. */
export function instrumentConfig(raw) {
  const v = isPlainObj(raw) ? raw : {};
  const keys = Array.isArray(v.keys) && v.keys.length === 2 && Number.isInteger(v.keys[0]) && Number.isInteger(v.keys[1])
    ? [v.keys[0], v.keys[1]]
    : [...INSTRUMENT_DEFAULTS.keys];
  return {
    label: typeof v.label === "string" ? v.label : null,
    interactive: v.interactive !== false,
    patch: INSTRUMENT_PATCHES.includes(v.patch) ? v.patch : INSTRUMENT_DEFAULTS.patch,
    synth: isPlainObj(v.synth) ? v.synth : null,
    polyphony: Number.isInteger(v.polyphony) ? Math.max(1, Math.min(16, v.polyphony)) : INSTRUMENT_DEFAULTS.polyphony,
    scale: INSTRUMENT_SCALES.includes(v.scale) ? v.scale : INSTRUMENT_DEFAULTS.scale,
    rootNote: Number.isInteger(v.rootNote) ? ((v.rootNote % 12) + 12) % 12 : INSTRUMENT_DEFAULTS.rootNote,
    keys,
    maxRange: fin(v.maxRange) ? v.maxRange : INSTRUMENT_DEFAULTS.maxRange,
    volume: fin(v.volume) ? v.volume : INSTRUMENT_DEFAULTS.volume,
    near: fin(v.near) ? v.near : INSTRUMENT_DEFAULTS.near,
    radius: fin(v.radius) ? v.radius : INSTRUMENT_DEFAULTS.radius,
    effects: Array.isArray(v.effects) ? v.effects : [],
    who: v.who !== undefined ? v.who : INSTRUMENT_DEFAULTS.who,
  };
}

/** Validate an `instrument` component value. Returns `null` when valid, else `{ code, reason, fix }`. */
export function checkInstrumentDef(st, id, comp, v) {
  const at = `${id}.${comp}`;
  if (!isPlainObj(v)) {
    return { code: "shape", reason: `${at} must be an object`, fix: "e.g. {patch: 'piano', scale: 'pentatonic'}" };
  }
  if (v.label !== undefined && (typeof v.label !== "string" || graphemes(v.label) > AUDIO_LABEL_MAX)) {
    return { code: "shape", reason: `${at}.label must be a string (<= ${AUDIO_LABEL_MAX} chars)`, fix: `shorten label to <= ${AUDIO_LABEL_MAX} characters` };
  }
  if (v.patch !== undefined && !INSTRUMENT_PATCHES.includes(v.patch)) {
    return { code: "shape", reason: `${at}.patch must be one of ${INSTRUMENT_PATCHES.join(" | ")}`, fix: "e.g. patch: 'piano'" };
  }
  if (v.scale !== undefined && !INSTRUMENT_SCALES.includes(v.scale)) {
    return { code: "shape", reason: `${at}.scale must be one of ${INSTRUMENT_SCALES.join(" | ")}`, fix: "e.g. scale: 'pentatonic'" };
  }
  if (v.keys !== undefined) {
    if (!Array.isArray(v.keys) || v.keys.length !== 2 || !Number.isInteger(v.keys[0]) || !Number.isInteger(v.keys[1])
      || v.keys[0] < 12 || v.keys[1] > 108 || v.keys[0] > v.keys[1]) {
      return { code: "shape", reason: `${at}.keys must be [lo, hi] integers in 12..108 with lo <= hi`, fix: "e.g. keys: [36, 84]" };
    }
  }
  if (v.near !== undefined && v.radius !== undefined && fin(v.near) && fin(v.radius) && v.near > v.radius) {
    return { code: "bounds", reason: `${at}.near (${v.near}) can't be above radius (${v.radius})`, fix: "set near <= radius" };
  }
  if (v.synth !== undefined) {
    if (!isPlainObj(v.synth)) {
      return { code: "shape", reason: `${at}.synth must be an object`, fix: "e.g. synth: {oscillators: [{wave: 'triangle'}], attack: 0.01, release: 0.3}" };
    }
    for (const k of Object.keys(v.synth)) {
      if (!SYNTH_KEYS.has(k)) {
        return { code: "shape", reason: `${at}.synth: unknown key '${k}'`, fix: `allowed synth keys: ${[...SYNTH_KEYS].join(", ")}` };
      }
    }
    if (v.synth.oscillators !== undefined) {
      if (!Array.isArray(v.synth.oscillators) || v.synth.oscillators.length < 1 || v.synth.oscillators.length > 4) {
        return { code: "shape", reason: `${at}.synth.oscillators must be an array of 1..4 oscillator specs`, fix: "e.g. oscillators: [{wave: 'sine'}]" };
      }
      for (let i = 0; i < v.synth.oscillators.length; i++) {
        const osc = v.synth.oscillators[i];
        if (!isPlainObj(osc)) return { code: "shape", reason: `${at}.synth.oscillators[${i}] must be an object`, fix: "e.g. {wave: 'sine', detune: 0, gain: 0.8}" };
        for (const k of Object.keys(osc)) {
          if (!OSC_KEYS.has(k)) return { code: "shape", reason: `${at}.synth.oscillators[${i}]: unknown key '${k}'`, fix: "oscillator takes: wave, detune?, gain?" };
        }
        if (!INSTRUMENT_WAVES.includes(osc.wave)) {
          return { code: "shape", reason: `${at}.synth.oscillators[${i}].wave must be one of ${INSTRUMENT_WAVES.join(" | ")}`, fix: "set wave to sine, triangle, saw, square, or noise" };
        }
        if (osc.detune !== undefined && (!fin(osc.detune) || osc.detune < -1200 || osc.detune > 1200)) {
          return { code: "shape", reason: `${at}.synth.oscillators[${i}].detune must be -1200..1200 cents`, fix: "set detune between -1200 and 1200" };
        }
        if (osc.gain !== undefined && (!fin(osc.gain) || osc.gain < 0 || osc.gain > 1)) {
          return { code: "shape", reason: `${at}.synth.oscillators[${i}].gain must be 0..1`, fix: "set gain between 0 and 1" };
        }
      }
    }
    if (v.synth.samples !== undefined) {
      if (!isPlainObj(v.synth.samples)) {
        return { code: "shape", reason: `${at}.synth.samples must be a map of note -> asset string (<= 36 entries)`, fix: "e.g. samples: {'60': 'store/audio/...'}" };
      }
      const entries = Object.entries(v.synth.samples);
      if (entries.length > 36) {
        return { code: "shape", reason: `${at}.synth.samples has ${entries.length} entries (at most 36)`, fix: "keep at most 36 sample entries" };
      }
      for (const [k, val] of entries) {
        if (typeof val !== "string" || !val) {
          return { code: "shape", reason: `${at}.synth.samples['${k}'] must be a non-empty string`, fix: "pass an audio asset path" };
        }
      }
    }
    const checkRange = (field, lo, hi) => {
      if (v.synth[field] !== undefined && (!fin(v.synth[field]) || v.synth[field] < lo || v.synth[field] > hi)) {
        return { code: "shape", reason: `${at}.synth.${field} must be ${lo}..${hi}`, fix: `set ${field} between ${lo} and ${hi}` };
      }
      return null;
    };
    const badEnv = checkRange("attack", 0.001, 4)
      || checkRange("decay", 0.01, 8)
      || checkRange("sustain", 0, 1)
      || checkRange("release", 0.01, 8)
      || checkRange("filterFreq", 40, 18000)
      || checkRange("filterQ", 0.1, 12);
    if (badEnv) return badEnv;
  }
  if (v.effects !== undefined) {
    const bad = checkAudioEffects(v.effects, `${at}.effects`);
    if (bad) return bad;
  }
  if (v.who !== undefined && typeof v.who === "string" && v.who.startsWith("tag:")) {
    if (!isValidTagPattern(v.who.slice(4))) {
      return { code: "shape", reason: `${at}.who: invalid tag pattern ${JSON.stringify(v.who)}`, fix: "e.g. 'tag:musician'" };
    }
  }
  return null;
}

/** Pure `snapNoteToScale(note, scale, rootNote)`:
 *  Snaps a MIDI note to the nearest pitch in `scale` ("chromatic" | "major" | "minor" | "pentatonic")
 *  transposed by `rootNote` (0..11). Ties break downward. Clamped to 0..127. */
export function snapNoteToScale(note, scale = "chromatic", rootNote = 0) {
  const n = Math.max(0, Math.min(127, Math.round(Number(note) || 0)));
  const intervals = SCALE_INTERVALS[scale];
  if (!intervals || scale === "chromatic") return n;
  const root = Number.isInteger(rootNote) ? ((rootNote % 12) + 12) % 12 : 0;
  const allowed = new Set(intervals.map((iv) => (iv + root) % 12));
  if (allowed.has(n % 12)) return n;
  for (let delta = 1; delta <= 12; delta++) {
    const down = n - delta;
    if (down >= 0 && allowed.has(down % 12)) return down;
    const up = n + delta;
    if (up <= 127 && allowed.has(up % 12)) return up;
  }
  return n;
}

/** Polyphonic voice pool with oldest-voice stealing at `polyphony`. */
export class VoicePool {
  constructor(polyphony = INSTRUMENT_DEFAULTS.polyphony) {
    this.polyphony = Number.isInteger(polyphony) ? Math.max(1, Math.min(16, polyphony)) : INSTRUMENT_DEFAULTS.polyphony;
    this._voices = [];
    this._seq = 0;
  }

  get size() {
    return this._voices.length;
  }

  active() {
    return this._voices.map((v) => ({ ...v }));
  }

  /** Start a voice; if at `polyphony`, steals the oldest active voice first. Returns `{ voice, stolen }`. */
  noteOn({ note, velocity = 0.8, actor = null, now = 0 }) {
    let stolen = null;
    if (this._voices.length >= this.polyphony) {
      stolen = this._voices.shift() ?? null;
    }
    const voice = {
      id: ++this._seq,
      note,
      velocity,
      actor,
      startedAt: now,
    };
    this._voices.push(voice);
    return { voice: { ...voice }, stolen: stolen ? { ...stolen } : null };
  }

  /** Release the oldest matching active voice for `(note, actor?)`. Returns the released voice or `null`. */
  noteOff({ note, actor = null }) {
    const idx = this._voices.findIndex((v) => v.note === note && (actor == null || v.actor === actor));
    if (idx < 0) return null;
    const [removed] = this._voices.splice(idx, 1);
    return { ...removed };
  }

  /** Release all voices held by `actor`. Returns released voices. */
  releaseActor(actor) {
    const released = [];
    const kept = [];
    for (const v of this._voices) {
      if (v.actor === actor) released.push({ ...v });
      else kept.push(v);
    }
    this._voices = kept;
    return released;
  }

  /** Release all active voices. */
  releaseAll() {
    const released = this._voices.map((v) => ({ ...v }));
    this._voices = [];
    return released;
  }
}

// ── Authority held-note & rate-cap tracking (ephemeral presence) ────────────

/** Check and record per-player (24/s) and per-world (120/s) note-on rate limits. */
export function checkNoteRate(w, actor, now) {
  const rates = (w.presence.noteRates ??= { world: [], byActor: Object.create(null) });
  const cutoff = now - NOTE_RATE_WINDOW_MS;
  while (rates.world.length && rates.world[0] <= cutoff) rates.world.shift();
  const mine = (rates.byActor[actor] ??= []);
  while (mine.length && mine[0] <= cutoff) mine.shift();
  if (mine.length >= NOTE_PLAYER_RATE) {
    return { ok: false, scope: "player", limit: NOTE_PLAYER_RATE };
  }
  if (rates.world.length >= NOTE_WORLD_RATE) {
    return { ok: false, scope: "world", limit: NOTE_WORLD_RATE };
  }
  mine.push(now);
  rates.world.push(now);
  return { ok: true };
}

/** Track a held note for `(actor, instrumentId)`. */
export function trackNoteOn(w, actor, instrumentId, midiNote, velocity, now) {
  const held = (w.presence.heldNotes ??= Object.create(null));
  const byActor = (held[actor] ??= Object.create(null));
  const byInst = (byActor[instrumentId] ??= Object.create(null));
  byInst[midiNote] = { velocity, ts: now };
}

/** Release a tracked held note for `(actor, instrumentId)`. Returns true if it was held. */
export function trackNoteOff(w, actor, instrumentId, midiNote) {
  const held = w.presence?.heldNotes;
  const byActor = held?.[actor];
  const byInst = byActor?.[instrumentId];
  if (!byInst || !Object.hasOwn(byInst, midiNote)) return false;
  delete byInst[midiNote];
  if (Object.keys(byInst).length === 0) delete byActor[instrumentId];
  if (Object.keys(byActor).length === 0) delete held[actor];
  return true;
}

/** Read currently held notes for `actor` as `[{ id, note, velocity, ts }]`. */
export function heldNotesOf(w, actor) {
  const byActor = w.presence?.heldNotes?.[actor];
  if (!byActor) return [];
  const out = [];
  for (const [id, byInst] of Object.entries(byActor)) {
    for (const [nStr, rec] of Object.entries(byInst)) {
      out.push({ id, note: Number(nStr), velocity: rec.velocity, ts: rec.ts });
    }
  }
  return out;
}

/** Automatically emit all-notes-off for every note held by `actor` (called on `leave` / disconnect). */
export function releaseNotesForActor(w, actor, now = Math.floor(w.now?.() ?? Date.now())) {
  const held = w.presence?.heldNotes;
  const byActor = held?.[actor];
  if (!byActor) return [];
  const released = [];
  for (const [instrumentId, byInst] of Object.entries(byActor)) {
    for (const nStr of Object.keys(byInst)) {
      const midi = Number(nStr);
      released.push({ id: instrumentId, note: midi });
      w.emitEvent?.({
        event: "note",
        from: instrumentId,
        thing: instrumentId,
        by: actor,
        data: { id: instrumentId, note: midi, velocity: 0, phase: "off", reason: "leave" },
        ts: now,
      });
      w.onNote?.({ id: instrumentId, note: midi, velocity: 0, phase: "off", by: actor, reason: "leave", ts: now });
    }
  }
  delete held[actor];
  if (w.presence?.noteRates?.byActor) delete w.presence.noteRates.byActor[actor];
  return released;
}
