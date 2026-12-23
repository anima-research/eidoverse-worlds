import { gainAt, evenGainAt, TAPER_START } from './sound.js';
import { graphemes, graphemeList, quoted } from './text.js';

export { gainAt };

/** A source id the operator chose: 1–40 lowercase letters, digits and hyphens, starting with a letter; never a URL. */
export const VIDEO_SOURCE_ID = /^[a-z][a-z0-9-]{0,39}$/;
export const VIDEO_DESCRIPTION_MAX = 200;
export const VIDEO_DESCRIPTION_HINT = 'Describes in words what the screen is for, for people who can\'t see it and for agents';
export const VIDEO_MAX_WIDTH = 20;
export const VIDEO_MAX_RADIUS = 100;
export const VIDEO_DEFAULTS = Object.freeze({ volume: 0.8, near: 1.5, radius: 12, spatial: true, width: 4, lit: 'self' });
export const VIDEO_LIT = Object.freeze({ self: 'self-lit (a screen)', scene: 'lit by the scene' });
const KNOWN_KEYS = new Set(['source', 'volume', 'near', 'radius', 'spatial', 'width', 'lit', 'description']);

/** What the appliance observed of a source. */
export const SOURCE_STATES = Object.freeze(['offline', 'live', 'ended', 'unknown']);
/** What a viewer's own player observed, from local evidence only. */
export const PLAYBACK_STATES = Object.freeze(['connecting', 'buffering', 'playing', 'stalled', 'error', 'blocked']);
/** The least time between one viewer's offers; the world server enforces it (server/video-sources.ts). */
export const OFFER_GAP_MS = 2_000;
/** What a viewer does after a refusal or a closed session, by its code: `never` retries; `after` waits retryAfterMs;
 *  `later` backs off; `source` waits for the source in the video-state frames. */
export const VIDEO_REFUSALS = Object.freeze({
  spectator: 'never', malformed: 'never', 'no-video': 'never', changed: 'never', replaced: 'never', 'viewer-left': 'never', 'closed-by-viewer': 'never',
  'too-soon': 'after', cap: 'later', unreachable: 'later', 'not-publishing': 'later', refused: 'later', 'source-changed': 'later',
  'not-admitted': 'source', ended: 'source', revoked: 'source',
});
/** The retry a code asks for; an unknown or missing code backs off. */
export const refusalRetry = (code) => (typeof code === 'string' && Object.hasOwn(VIDEO_REFUSALS, code) ? VIDEO_REFUSALS[code] : 'later');
/** An observation older than this reads as unknown. */
export const SOURCE_STATE_FRESH_MS = 30_000;

let ADMITTED = new Set();
const OBSERVED = new Map();
const DEFAULT_STATES = {
  get observed() { return OBSERVED; },
  get admitted() { return ADMITTED; },
  set admitted(s) { ADMITTED = s; },
};
/** Creates an isolated per-connection video store ({ observed, admitted }) so multiple readers in one process don't overwrite each other (#370). */
export const createSourceStates = () => ({ observed: new Map(), admitted: new Set() });
/** Replaces the admitted source ids (none until it's called); ids that don't fit VIDEO_SOURCE_ID come back in `dropped`. */
export function admitVideoSources(ids, states = DEFAULT_STATES) {
  const list = [...(ids ?? [])];
  const ok = list.filter((x) => typeof x === 'string' && VIDEO_SOURCE_ID.test(x));
  states.admitted = new Set(ok);
  return { admitted: [...states.admitted], dropped: list.filter((x) => !ok.includes(x)) };
}
export const isAdmittedSource = (id) => typeof id === 'string' && ADMITTED.has(id);
export const admittedSources = (states = DEFAULT_STATES) => [...states.admitted];

/** Records an observation {state, at}, `at` in epoch ms on this process's clock. */
export function noteSourceState(id, obs, states = DEFAULT_STATES) { if (typeof id === 'string' && obs && SOURCE_STATES.includes(obs.state) && Number.isFinite(obs.at)) states.observed.set(id, { state: obs.state, at: obs.at }); }
/** Forgets a revoked source: look reads it as never observed. */
export function forgetSourceState(id, states = DEFAULT_STATES) { states.observed.delete(id); }
export const sourceStateOf = (id, states = DEFAULT_STATES) => states.observed.get(id) ?? null;
/** Applies a video-state frame: the sources it says are admitted, and their observations. The latest frame is the whole
 *  story: a source it doesn't list is forgotten. Frames carry ages, not timestamps, and each is restamped on this
 *  process's clock. */
export function applyStateFrame(frame, now = Date.now(), states = DEFAULT_STATES) {
  if (Array.isArray(frame?.admitted)) admitVideoSources(frame.admitted, states);
  const seen = new Set();
  for (const x of frame?.states ?? []) if (x && typeof x.source === 'string' && SOURCE_STATES.includes(x.state) && Number.isFinite(x.ageMs)) { noteSourceState(x.source, { state: x.state, at: now - x.ageMs }, states); seen.add(x.source); }
  for (const id of [...states.observed.keys()]) if (!seen.has(id)) states.observed.delete(id);
}
/** Forgets every observation and admitted source (a world reset or a new connection). */
export function forgetAllSourceStates(states = DEFAULT_STATES) { states.observed.clear(); states.admitted.clear(); }

const num = (v, lo, hi, dflt) => {
  const n = Number(v);
  return v == null || !Number.isFinite(n) ? dflt : Math.min(hi, Math.max(lo, n));
};

/** Why `id` isn't shaped like a source id, or null. Shape only: admission is isAdmittedSource's. */
export function sourceIdProblem(id) {
  if (typeof id !== 'string' || !id) return 'source names a stream the operator admitted: a short lowercase id, like "solstice"';
  if (/^[a-z][a-z0-9+.-]*:/i.test(id) || id.includes('/') || id.includes('.')) return 'source is an id the operator admitted, never a URL or a path: the endpoint stays out of the world log';
  if (!VIDEO_SOURCE_ID.test(id)) return 'source is 1–40 lowercase letters, digits and hyphens, starting with a letter';
  return null;
}

/** Validates an authored bag: {ok: false, why} or {ok: true, video, notes}. With `clip` (a stored bag being read) an
 *  over-long description is clipped with a note; a write refuses it. */
export function normalizeVideo(data, { clip = false } = {}) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    return { ok: false, why: 'video data must be an object {source, volume?, near?, radius?, spatial?, width?, lit?, description?}' };
  }
  const bad = sourceIdProblem(data.source);
  if (bad) return { ok: false, why: bad };
  const notes = [];
  const unknown = Object.keys(data).filter((k) => !KNOWN_KEYS.has(k) && !k.startsWith('_'));
  if (unknown.length) notes.push(`ignored by the evaluator: ${unknown.join(', ')} (accepted: ${[...KNOWN_KEYS].join(', ')})`);
  const radius = num(data.radius, 1, VIDEO_MAX_RADIUS, VIDEO_DEFAULTS.radius);
  const maxNear = TAPER_START * radius;
  const rawNear = num(data.near, Number.MIN_VALUE, VIDEO_MAX_RADIUS, VIDEO_DEFAULTS.near);
  const near = Math.min(maxNear, rawNear);
  if (data.near != null && Number.isFinite(Number(data.near)) && rawNear > maxNear) {
    notes.push(`near (${rawNear}) clamped to ${+maxNear.toFixed(3)} m (95% of radius; the outer 5% fades smoothly to silence)`);
  }
  const video = {
    source: data.source,
    volume: num(data.volume, 0, 1, VIDEO_DEFAULTS.volume),
    near,
    radius,
    spatial: data.spatial !== false,
    width: VIDEO_DEFAULTS.width,
    lit: VIDEO_DEFAULTS.lit,
  };
  if (data.width !== undefined) { const w = Number(data.width); if (Number.isFinite(w) && w > 0) video.width = Math.min(VIDEO_MAX_WIDTH, w); else notes.push(`width is a number of metres above 0 — using ${VIDEO_DEFAULTS.width}`); }
  if (data.lit != null) {
    if (Object.hasOwn(VIDEO_LIT, data.lit)) video.lit = data.lit;
    else notes.push(`lit ${JSON.stringify(data.lit)} is unknown (${Object.keys(VIDEO_LIT).join('/')}) — using ${VIDEO_DEFAULTS.lit}`);
  }
  if (data.description != null) {
    const description = String(data.description).replace(/\s+/g, ' ').trim();
    if (graphemes(description) > VIDEO_DESCRIPTION_MAX && !clip) return { ok: false, why: `description is ${graphemes(description).toLocaleString('en')} characters (at most ${VIDEO_DESCRIPTION_MAX})` };
    if (graphemes(description) > VIDEO_DESCRIPTION_MAX) { notes.push(`description clipped to ${VIDEO_DESCRIPTION_MAX} characters`); video.description = graphemeList(description).slice(0, VIDEO_DESCRIPTION_MAX).join(''); }
    else if (description) video.description = description;
  }
  if (!video.description) notes.push('no description — anyone who can\'t see it (or reads the world as text) gets only the source\'s id; say what the screen is for');
  return { ok: true, video, notes };
}

/** A viewer's gain at d metres: the authored volume × sound's distance law × the listener's own media gain. */
export function videoGain(video, d, listenerGain = 1) {
  const v = video ?? {};
  const radius = num(v.radius, 1, VIDEO_MAX_RADIUS, VIDEO_DEFAULTS.radius);
  const near = Math.min(TAPER_START * radius, num(v.near, Number.MIN_VALUE, VIDEO_MAX_RADIUS, VIDEO_DEFAULTS.near));
  const lg = Number.isFinite(listenerGain) ? Math.min(1, Math.max(0, listenerGain)) : 1;
  return num(v.volume, 0, 1, VIDEO_DEFAULTS.volume) * (v.spatial === false ? evenGainAt(d, radius) : gainAt(d, near, radius)) * lg;
}

/** {state, ageS} for an observation {state, at}: a missing, malformed or stale one reads as unknown (ageS null: never observed). */
export function sourceStateNow(obs, now) {
  if (!obs || typeof obs !== 'object' || !SOURCE_STATES.includes(obs.state) || !Number.isFinite(obs.at) || !Number.isFinite(now)) return { state: 'unknown', ageS: null };
  const age = Math.max(0, now - obs.at);
  const ageS = Math.round(age / 1000);
  if (age > SOURCE_STATE_FRESH_MS) return { state: 'unknown', ageS };
  return { state: obs.state, ageS };
}

const STATE_WORDS = { offline: 'its source is offline', live: 'its source is live', ended: 'its source has ended', unknown: 'its source\'s state is unknown' };

/** The one line look() carries for a video, the same everywhere: the author's description and the appliance's last
 *  observation of its source. Never a claim about frames or any viewer's playback. */
export function describeVideo(data, obs = sourceStateOf(data?.source), now = Date.now()) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return 'a video (malformed declaration)';
  const bad = sourceIdProblem(data.source);
  const description = typeof data.description === 'string' && data.description.trim() ? data.description : null;
  const head = description ? `a video screen: ${quoted(description, VIDEO_DESCRIPTION_MAX)}` : `a video screen (source ${bad ? 'invalid' : `"${data.source}"`})`;
  if (bad) return `${head} (not shown: invalid declaration)`;
  const { state, ageS } = sourceStateNow(obs, now);
  const fresh = ageS == null ? 'never observed' : state === 'unknown' ? `last observed ${ageS} s ago` : `as of ${ageS} s ago`;
  return `${head}; ${STATE_WORDS[state]} (${fresh})`;
}
