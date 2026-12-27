import { mediaTier } from './media-src.js';
import { graphemes, graphemeList, quoted } from './text.js';

export const SOUND_DIR = 'eidoverse/assets/';
export const SOUND_STORE = 'store/audio/';
export const SOUND_DIRS = Object.freeze([SOUND_DIR, SOUND_STORE]);
const AUDIO_EXT = /\.(mp3|ogg|opus|wav|webm|m4a)$/i;
export const SOUND_DESCRIPTION_MAX = 200;
export const SOUND_DESCRIPTION_HINT = 'Describes what is playing in words, for people who can\'t hear it and for agents';
export const SOUND_MAX_RADIUS = 200;
export const SOUND_DEFAULTS = Object.freeze({ playing: true, loop: true, volume: 0.8, pitch: 1, near: 1.5, radius: 12, spatial: true });
const KNOWN_KEYS = new Set(['src', 'playing', 'loop', 'volume', 'pitch', 'near', 'radius', 'spatial', 't0', 'description', 'label', 'group', 'sync', 'duck', 'polyphony', 'occlude', 'offset', 'effects']);

/** Is `src` an allowed sound source? Same rule as pictures (shared/picture.js): library-relative under one of
 *  SOUND_DIRS, an audio extension, no scheme, no leading slash, no dot segments, no percent-encoding, and the parsed
 *  pathname byte-identical to the declared one. */
export function allowedSoundSrc(src) {
  if (typeof src !== 'string' || !src) return false;
  if (/^[a-z][a-z0-9+.-]*:/i.test(src) || src.startsWith('/') || src.includes('\\')) return false;
  if (/[%?#\s\u0000-\u001f\u007f]/.test(src)) return false;
  if (src.split('/').some((seg) => seg === '' || seg === '.' || seg === '..')) return false;
  if (!SOUND_DIRS.some((d) => src.startsWith(d)) || !AUDIO_EXT.test(src)) return false;
  try {
    if (new URL(`/library/${src}`, 'http://library.invalid').pathname !== `/library/${src}`) return false;
  } catch { return false; }
  return true;
}

const num = (v, lo, hi, dflt) => {
  const n = Number(v);
  return v == null || !Number.isFinite(n) ? dflt : Math.min(hi, Math.max(lo, n));
};

// FALLOFF (BasisVR's voice curve, BasisVoiceAcoustics.cs DistanceGain): inverse-distance held at 1 inside near, times
// (1 − t)² over the last 5% of radius (TAPER_START = 0.95) so gain reaches exactly 0 at radius without an edge click
// (Web Audio's `inverse` clamps at maxDistance and is heard across the world). client/lib/realize/sounds.js applies
// this gain itself; its panner keeps only the direction.
export const TAPER_START = 0.95;
/** A non-spatial (spatial off) sound's or video's gain at d metres: full inside the taper, then the same quadratic fade
 *  to silence at the radius that gainAt ends on. */
export function evenGainAt(d, radius = SOUND_DEFAULTS.radius) {
  if (!(d >= 0) || !(radius > 0) || d >= radius) return 0;
  const t0 = TAPER_START * radius;
  if (d <= t0) return 1;
  const t = (d - t0) / (radius - t0);
  return (1 - t) * (1 - t);
}

/** The distance gain at d metres from a sound (BasisVoiceAcoustics.DistanceGain): 1 inside near (up to 95% of radius),
 *  inverse beyond, then a (1−t)² taper over the outer 5% to exactly 0 at radius and past it. */
export function gainAt(d, near = SOUND_DEFAULTS.near, radius = SOUND_DEFAULTS.radius) {
  if (!(d >= 0) || !(radius > 0)) return 0;
  if (d >= radius) return 0;
  if (!(near > 0)) return 0;
  const t0 = TAPER_START * radius;
  const n = Math.min(near, t0);
  const inv = d <= n ? 1 : n / d;
  if (d <= t0) return inv;
  const t = (d - t0) / (radius - t0);
  return inv * (1 - t) * (1 - t);
}

/** Validate an authored bag. `ok:false` carries WHY; `ok:true` the normalized sound, notes for anything coerced, and
 *  `tier` (shared/media-src.js: who may fetch an https src). `clip`: as normalizePicture's. */
export function normalizeSound(data, { clip = false } = {}) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    return { ok: false, why: 'sound data must be an object {src, playing?, loop?, volume?, pitch?, near?, radius?, spatial?, t0?, description?}' };
  }
  const tier = mediaTier(data.src, 'audio');
  if (tier.tier === 'bad') return { ok: false, why: `src: ${tier.why} — ${tier.fix}` };
  const notes = [];
  const unknown = Object.keys(data).filter((k) => !KNOWN_KEYS.has(k) && !k.startsWith('_'));
  if (unknown.length) notes.push(`ignored by the evaluator: ${unknown.join(', ')} (accepted: ${[...KNOWN_KEYS].join(', ')})`);
  const radius = num(data.radius, 1, SOUND_MAX_RADIUS, SOUND_DEFAULTS.radius);
  const maxNear = TAPER_START * radius;
  const rawNear = num(data.near, Number.MIN_VALUE, SOUND_MAX_RADIUS, SOUND_DEFAULTS.near);
  const near = Math.min(maxNear, rawNear);
  if (data.near != null && Number.isFinite(Number(data.near)) && rawNear > maxNear) {
    notes.push(`near (${rawNear}) clamped to ${+maxNear.toFixed(3)} m (95% of radius; the outer 5% fades smoothly to silence)`);
  }
  const sound = {
    src: data.src,
    playing: data.playing !== false,
    loop: data.loop !== false,
    volume: num(data.volume, 0, 1, SOUND_DEFAULTS.volume),
    pitch: num(data.pitch, 0.5, 2, SOUND_DEFAULTS.pitch),
    near,
    radius,
    spatial: data.spatial !== false,
  };
  if (data.t0 != null) {
    const t0 = Number(data.t0);
    if (Number.isFinite(t0) && t0 > 0) sound.t0 = t0;
    else notes.push('t0 is not an epoch-ms number — ignored; listeners will not agree on the playhead');
  } else if (sound.playing) notes.push('no t0 — the authority stamps one when it starts; without it each client starts from the top');
  if (data.description != null) {
    const d = String(data.description).replace(/\s+/g, ' ').trim();
    if (graphemes(d) > SOUND_DESCRIPTION_MAX && !clip) return { ok: false, why: `description is ${graphemes(d).toLocaleString('en')} characters (at most ${SOUND_DESCRIPTION_MAX})` };
    if (graphemes(d) > SOUND_DESCRIPTION_MAX) { notes.push(`description clipped to ${SOUND_DESCRIPTION_MAX} characters`); sound.description = graphemeList(d).slice(0, SOUND_DESCRIPTION_MAX).join(''); }
    else if (d) sound.description = d;
  }
  if (!sound.description) notes.push('no description — anyone who can\'t hear it (or reads the world as text) gets only the file name; say what is playing');
  return { ok: true, sound, tier, notes };
}

/** The one line look() carries for a sound — the same string on the authority, in mcpl and in every client, from the same
 *  bag. Says what the author said is playing (quoted, as data), whether it is, and how far it carries; never claims
 *  anything about the audio. `now` (ms) lets a one-shot say how long ago it was started. */
export function describeSound(data, now = null) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return 'a sound (malformed declaration)';
  const file = typeof data.src === 'string' ? (/^https:/i.test(data.src) ? (() => { try { return new URL(data.src).hostname; } catch { return 'a link'; } })() : data.src.split('/').pop()) : null;
  const said = typeof data.description === 'string' && data.description.trim() ? data.description : null;
  const ok = mediaTier(data.src, 'audio').tier !== 'bad';
  const radius = num(data.radius, 1, SOUND_MAX_RADIUS, SOUND_DEFAULTS.radius);
  let state;
  if (data.playing === false) state = 'paused';
  else if (data.loop === false) state = Number.isFinite(data.t0) && Number.isFinite(now) ? `last played ${Math.max(0, Math.round((now - data.t0) / 1000))} s ago (one-shot)` : 'a one-shot';
  else state = `playing (loops; heard within ${+radius.toFixed(1)} m)`;
  const tail = ok ? '' : ' (not heard: invalid declaration)';
  return said ? `a sound, ${state}: ${quoted(said, SOUND_DESCRIPTION_MAX)}${tail}` : `a sound, ${state} (${file ?? 'no file'})${tail}`;
}
