// body-state — what holds a body up, how it carries itself, and how fast it goes, on the presence plane.
//
// The body's OWNER publishes these in its own presence packet (relayed as sent, never logged; the server checks only the
// grammar). They describe, and grant nothing (spec/PROTOCOL.md §5): no rule, consent check or permission reads them.
//   support  what mainly holds the body up: ground | water | air (it holds itself up: flying) | held (a seat, a hand, a
//            nail or a climb, which `seat`, `pins` or `climb` names) | none (falling, jumping). The mover works it out;
//            nobody declares it. Absent: unknown.
//   posture  how the body carries itself: the owner's choice, an open word. Absent: the body's ordinary carriage, whatever
//            that is for a person, a cloud or a car. The engine knows sit and lie; it relays any other word.
//   v        the root's velocity [x, y, z], m/s, world frame, vertical included. Absent: still.

export const SUPPORTS = Object.freeze(['ground', 'water', 'air', 'held', 'none']);
export const isSupport = (s) => typeof s === 'string' && SUPPORTS.includes(s);
/** The posture a word asks for: the word, or null for the ordinary carriage (which `stand` asks for, and is never sent as)
 *  and for anything that isn't one. */
export const postureWord = (p) => (typeof p === 'string' && p !== 'stand' && p.length <= 24 && /^[a-z][a-z0-9-]*$/.test(p) ? p : null);
/** The fastest root a sample may claim, m/s. */
export const V_MAX = 200;
export const isV = (v) => Array.isArray(v) && v.length === 3 && v.every((n) => typeof n === 'number' && Math.abs(n) <= V_MAX);

/** Which one MAINLY holds the body up, first yes first: a hand, a seat or a nail outranks the sim that runs a limp body, and
 *  that its flight, the water and the feet. `limp` is the running sim (or the settled body it left): {supported}. */
export const supportOf = ({ held = false, limp = null, flying = false, afloat = false, onFeet = false }) =>
  held ? 'held' : limp ? (limp.supported ? 'ground' : 'none') : flying ? 'air' : afloat ? 'water' : onFeet ? 'ground' : 'none';

/** A posture lasts while something carries it: in water, in flight and in a fall the body is back to its ordinary one. */
export const keepsPosture = (support) => support === 'ground' || support === 'held';

/** What an owner's packet carries, from what its mover knows. */
export function bodyStateWire({ support, posture, v }) {
  const out = {};
  if (isSupport(support)) out.support = support;
  if (postureWord(posture)) out.posture = posture;
  if (isV(v)) { const r = v.map((n) => Math.round(n * 100) / 100 || 0); if (r.some((n) => n !== 0)) out.v = r; }
  return out;
}

// ---- samples from before these fields: they said `bodyMode` (a fact or a choice, in one word), and before that only a clip
const OLD_MODES = { stand: null, sit: null, lie: null, swim: 'water', fly: 'air', fall: 'none' };
export const isOldBodyMode = (m) => typeof m === 'string' && Object.hasOwn(OLD_MODES, m);
const CLIP_SUPPORT = { swim: 'water', tread: 'water', fly: 'air', soar: 'air', glide: 'air', flap: 'air', hover: 'air', fall: 'none', jump: 'none' };

/** What a sample says holds the body up, or null when it doesn't say. */
export function readSupport(sample) {
  if (!sample || typeof sample !== 'object') return null;
  if (isSupport(sample.support)) return sample.support;
  if (isOldBodyMode(sample.bodyMode)) return OLD_MODES[sample.bodyMode];
  return Object.hasOwn(CLIP_SUPPORT, sample.clip ?? '') ? CLIP_SUPPORT[sample.clip] : null;
}
/** What a sample says the body's posture is, or null for its ordinary one. */
export function readPosture(sample) {
  if (!sample || typeof sample !== 'object') return null;
  if (sample.posture !== undefined || isSupport(sample.support)) return postureWord(sample.posture);
  if (isOldBodyMode(sample.bodyMode)) return sample.bodyMode === 'sit' || sample.bodyMode === 'lie' ? sample.bodyMode : null;
  const c = String(sample.clip ?? '');
  return c === 'sit' || c === 'sitchair' || c.startsWith('sitting') ? 'sit' : c === 'lie' || c.startsWith('lying') ? 'lie' : null;
}
