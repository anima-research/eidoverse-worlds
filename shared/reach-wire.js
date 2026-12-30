// reachwire — the reach DESCRIPTOR: what a reach IS on the wire.
//
// A reach travels as a RELATION, not as solved bone angles ("right hand toward mythos's shoulder_l"): every receiving
// client resolves the target against its own live scene and re-solves the arm each frame with the closed-form solver
// (shared/reach.js), so independent solvers agree.
//
// It rides the presence plane (spec/PROTOCOL.md §5): per-frame, lossy, never persisted. The server relays the bag
// through server/reach-gate.ts (a refused or malformed limb is removed, and its reacher told). Every reader normalizes: a malformed
// descriptor folds to nothing, never to a throw in a frame loop.
//
// Two target shapes:
//   { who: 'mythos', point: 'shoulder_l', standoff?: 0.02 }   a named contact point (shared/contact.js) on a body, the
//       reacher's own included; the name travels because a coordinate that is a shoulder on one body is mid-air on the next
//   { p: [x,y,z], space?: 'world' | 'self' | '<participant id>' }   a bare point: fixed, in the REACHER's root frame,
//       or in that participant's root frame
//
// A limb entry wraps a target with its flags: { t: <target>, palm?: false, reached?: true }. `palm: false` opts out of
// turning the palm to the surface. `reached` is set by the REACHER's own solve when the hand arrives; its rising edge
// fires a touch event. It is an attestation, trusted exactly as the pose stream that carries it is. To the relay an entry
// may also carry `n`, the reacher's own number for this try: the relay's answer repeats it, and nobody else is sent it.

import { canonicalPoint, normalizeContactName } from './contact.js';
import { nameShown } from './protocol/names.js';

/** Standard humanoid limb names — mirror of shared/joints.js REACH_CHAINS. Non-humanoid bodies advertise their own `reach:<name>` chains. */
export const REACH_LIMBS = ['leftHand', 'rightHand', 'leftFoot', 'rightFoot'];
export const MAX_REACH_LIMBS = 16;
export const REACH_LIMB_RE = /^[a-zA-Z][a-zA-Z0-9_]{0,47}$/;
const BAD_LIMB_KEYS = new Set(['__proto__', 'constructor', 'prototype', 'toString', 'valueOf', 'hasOwnProperty']);

/** True when `name` is a valid wire reach effector/chain identifier (humanoid or `reach:<name>`). */
export function isReachLimbName(name) {
  return typeof name === 'string' && REACH_LIMB_RE.test(name) && !BAD_LIMB_KEYS.has(name) && !(name in Object.prototype);
}

/** A hand "has arrived" when its solve leaves this gap or less (slack for breathing, interpolation and the retreat
 *  search). One constant for every attester, so browser and agent agree on what a touch is. */
export const TOUCH_GAP = 0.05;
/** Has a hand arrived, by its solve? One that had (`was`) stays so a little farther out, so a hand at the edge isn't many touches. */
export const arrives = (gap, was = false) => Number.isFinite(gap) && gap <= (was ? 0.07 : TOUCH_GAP);

const LIMB_BY_KEY = new Map(Object.entries({
  left: 'leftHand', right: 'rightHand',
  lefthand: 'leftHand', righthand: 'rightHand',
  leftfoot: 'leftFoot', rightfoot: 'rightFoot',
  leftleg: 'leftFoot', rightleg: 'rightFoot',
}));
const isSideLimb = (name, side) => {
  const low = name.toLowerCase();
  return side === 'left'
    ? (low.startsWith('left') || low.endsWith('_l') || low.endsWith('_left'))
    : (low.startsWith('right') || low.endsWith('_r') || low.endsWith('_right'));
};
/** Pick the default reach chain for a body: `rightHand` when present, else a right-side IK chain,
 *  else the first IK chain, else a right-side chain, else the first advertised chain (or null if none). */
export function defaultReachLimb(chains) {
  if (!chains) return 'rightHand';
  const names = Array.isArray(chains) ? chains : Object.keys(chains);
  if (!names.length) return null;
  if (names.includes('rightHand')) return 'rightHand';
  const ik = Array.isArray(chains) ? names : names.filter((n) => chains[n]?.mode !== 'aim');
  return ik.find((n) => isSideLimb(n, 'right'))
    ?? ik[0]
    ?? names.find((n) => isSideLimb(n, 'right'))
    ?? names[0];
}
/** Tolerant limb naming: 'right', 'right hand', 'right_hand' → 'rightHand', plus body-advertised `reach:<name>` chains.
 *  When `allowedLimbs` is supplied, validates strictly against the body's advertised effectors (no false success),
 *  mapping generic 'left'/'right' to a matching side effector (e.g. `mitten_l`/`mitten_r`) on non-humanoid bodies. */
export function canonicalLimb(name, allowedLimbs = null) {
  if (typeof name !== 'string') return null;
  const trimmed = name.trim();
  if (!trimmed) return null;
  const stripped = trimmed.startsWith('reach:') ? trimmed.slice(6).trim() : trimmed;
  if (Array.isArray(allowedLimbs)) {
    const exact = allowedLimbs.find((a) => a === stripped);
    if (exact) return exact;
    const low = stripped.toLowerCase();
    const ci = allowedLimbs.find((a) => a.toLowerCase() === low);
    if (ci) return ci;
    const alias = LIMB_BY_KEY.get(low.replace(/[\s_-]+/g, ''));
    if (alias && allowedLimbs.includes(alias)) return alias;
    if (low === 'left' || low === 'right') {
      const sideHit = allowedLimbs.find((a) => isSideLimb(a, low));
      if (sideHit) return sideHit;
    }
    return null;
  }
  const alias = LIMB_BY_KEY.get(stripped.toLowerCase().replace(/[\s_-]+/g, ''));
  if (alias) return alias;
  return isReachLimbName(stripped) ? stripped : null;
}

const fin3 = (p) => Array.isArray(p) && p.length === 3 && p.every(Number.isFinite);

/** Normalize one target to its canonical form, or null (never throws, never guesses). */
export function normalizeReachTarget(t) {
  if (!t || typeof t !== 'object') return null;
  if (typeof t.who === 'string' && t.who.length && t.who.length <= 64) {
    const point = normalizeContactName(t.point) ?? canonicalPoint(t.point);
    if (!point) return null;
    const out = { who: t.who, point };
    const s = typeof t.standoff === 'object' ? NaN : Number(t.standoff);   // an object's ToPrimitive can throw (JSON {"valueOf":0})
    if (Number.isFinite(s) && s >= 0) out.standoff = Math.min(0.2, s);
    return out;
  }
  if (fin3(t.p)) {
    const out = { p: [t.p[0], t.p[1], t.p[2]] };
    if (typeof t.space === 'string' && t.space !== 'world' && t.space.length <= 64) out.space = t.space;
    return out;
  }
  return null;
}

/** Normalize a whole `pose.reach` bag from the wire. Malformed entries drop; supports humanoid limbs and any valid `reach:<name>`. */
export function normalizeReachBag(bag) {
  if (!bag || typeof bag !== 'object' || Array.isArray(bag)) return null;
  const out = {};
  let count = 0;
  for (const [limb, e] of Object.entries(bag)) {
    if (count >= MAX_REACH_LIMBS) break;
    if (!isReachLimbName(limb)) continue;
    if (!e || typeof e !== 'object') continue;
    const t = normalizeReachTarget(e.t);
    if (!t) continue;
    const entry = { t };
    if (e.palm === false) entry.palm = false;
    if (e.reached === true) entry.reached = true;
    out[limb] = entry;
    count++;
  }
  return count ? out : null;
}

/** A pose older than this doesn't say what its body holds now. */
export const POSE_OLD_MS = 5000;
/** What a body reaches for, by its newest pose: nothing while it's limp, and by an `old` one no hand has arrived. */
export function reachOf(pose, old = false) {
  const bag = (pose?.clip === 'ragdoll' ? null : normalizeReachBag(pose?.reach)) ?? {};
  if (old) for (const e of Object.values(bag)) delete e.reached;
  return bag;
}

/** Does this entry's target name a particular body? (A landmark on them, or a
 *  point in their root frame — both are reaches TOWARD that person.) */
export function reachTargetsWho(entry, id) {
  const t = entry?.t;
  if (!t || !id) return false;
  return t.who === id || t.space === id;
}

/** Is the relay's answer `m` about this try of mine? By its number; from a relay that repeats none, by the person it names, when
 *  that is known. `actorOf(who)`: the identity behind a name. */
export function answersTry(m, { n, t }, actorOf) {
  if (m.n !== undefined) return m.n === n;
  const to = m.to ?? m.by, mine = t.who && actorOf(t.who);
  return !to || !mine || to === mine || to === t.who;
}
/** Does it aim at the same point of the same person, whatever its palm or standoff? */
export const sameAim = (a, b) => sameReach(a, b) || (a?.t.who !== undefined && a.t.who === b?.t.who && a.t.point === b.t.point);
/** Same reach, ignoring the `reached` flag (the identity edge detection cares about). Both sides normalized. */
export function sameReach(a, b) {
  if (!a || !b) return false;
  if ((a.palm === false) !== (b.palm === false)) return false;
  const ta = a.t, tb = b.t;
  if (ta.who !== undefined || tb.who !== undefined) {
    return ta.who === tb.who && ta.point === tb.point && (ta.standoff ?? null) === (tb.standoff ?? null);
  }
  return (ta.space ?? null) === (tb.space ?? null)
    && fin3(ta.p) && fin3(tb.p)
    && ta.p[0] === tb.p[0] && ta.p[1] === tb.p[1] && ta.p[2] === tb.p[2];
}

/** Target as words, for tool replies and events. `selfId` renders that body's
 *  own name as "your". */
export function describeTarget(t, selfId = null) {
  if (!t) return 'nothing';
  if (t.who !== undefined) {
    const whose = selfId && t.who === selfId ? 'your' : `${nameShown(t.who)}'s`;
    return `${whose} ${t.point}`;
  }
  const p = `[${t.p.map((v) => (Math.round(v * 100) / 100)).join(', ')}]`;
  if (!t.space) return `the point ${p}`;
  if (t.space === 'self') return `${p} in their own frame`;
  return selfId && t.space === selfId ? `${p} in your frame` : `${p} in ${nameShown(t.space)}'s frame`;
}

/**
 * Diff two normalized bags into the EVENTS a body should hear about. `selfId` is the listening body; only reaches
 * directed at it produce events. Returns [{ type: 'reach' | 'touch' | 'release', limb, entry }]:
 *   reach   — a descriptor aimed at self appeared or changed aim
 *   touch   — the reacher's solve reports the hand arrived (rising edge)
 *   release — a descriptor aimed at self went away
 */
export function diffReach(prevBag, bag, selfId) {
  const events = [];
  const limbs = new Set([
    ...(prevBag && typeof prevBag === 'object' ? Object.keys(prevBag) : []),
    ...(bag && typeof bag === 'object' ? Object.keys(bag) : []),
  ]);
  for (const limb of limbs) {
    if (!isReachLimbName(limb)) continue;
    const d = bag?.[limb] ?? null, p = prevBag?.[limb] ?? null;
    const dMe = d && reachTargetsWho(d, selfId), pMe = p && reachTargetsWho(p, selfId);
    if (dMe && (!pMe || !sameReach(p, d))) events.push({ type: 'reach', limb, entry: d });
    if (!dMe && pMe) events.push({ type: 'release', limb, entry: p });
    if (dMe && d.reached && !(pMe && sameReach(p, d) && p.reached)) {
      events.push({ type: 'touch', limb, entry: d });
    }
  }
  return events;
}

/** Classify an active incoming reach from either a live IK solve (`solved: { ok?, gap?, bound?, reached?, why? }`)
 *  or the reacher's wire attestation (`entry.reached`). Shared by browser UI (`reach-net.js`) and `body_state` so
 *  both doors agree on `contact` vs `out_of_range` vs `tracking`. */
export function classifyIncomingReach(solved, entry, whyUnsolved = undefined) {
  if (solved && solved.ok !== false && Number.isFinite(solved.gap)) {
    const bound = Array.isArray(solved.bound) ? solved.bound : [];
    const contact = solved.reached !== undefined ? !!solved.reached : (solved.gap <= TOUCH_GAP && !bound.includes('no-target'));
    const state = contact ? 'contact' : bound.includes('reach') ? 'out_of_range' : 'tracking';
    return { contact, state, stateSource: 'solver', gap: solved.gap, bound };
  }
  if (solved && solved.ok === false) {
    return { contact: false, state: 'tracking', stateSource: 'unsolved', ...(solved.why ? { why: solved.why } : {}) };
  }
  if (whyUnsolved) {
    return { contact: false, state: 'tracking', stateSource: 'unsolved', why: whyUnsolved };
  }
  const contact = entry?.reached === true;
  return { contact, state: contact ? 'contact' : 'tracking', stateSource: 'reacher_attestation' };
}
