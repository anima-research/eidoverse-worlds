import { qRotate } from './rot.js';
import { qFromUnitVectors } from './reach.js';
import { meetingLimb } from './reach-order.js';
import { TOUCH_GAP } from './reach-wire.js';

const add = (a, b, s = 1) => [a[0] + b[0] * s, a[1] + b[1] * s, a[2] + b[2] * s];
const sub = (a, b) => add(a, b, -1);
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const len = (a) => Math.hypot(a[0], a[1], a[2]);
const unit = (a, otherwise) => { const l = len(a); return l > 1e-6 ? [a[0] / l, a[1] / l, a[2] / l] : otherwise; };

/** How much of its length an arm is asked for while the two can meet closer than that. */
const EASY = 0.92;

/** The point nearest `p` that is within `ra` of `a` and within `rb` of `b` (the two spheres overlap). */
function nearestInBoth(p, a, ra, b, rb) {
  const into = (q, c, r) => { const d = sub(q, c), l = len(d); return l <= r ? q : add(c, d, r / l); };
  const onA = into(p, a, ra), onB = into(p, b, rb);
  if (len(sub(onA, b)) <= rb) return onA;
  if (len(sub(onB, a)) <= ra) return onB;
  const D = len(sub(b, a)), axis = unit(sub(b, a), [0, 1, 0]);
  if (D < 1e-6) return ra <= rb ? onA : onB;   // one inside the other, but for rounding
  const along = (D * D + ra * ra - rb * rb) / (2 * D);
  const centre = add(a, axis, along), off = sub(p, centre);
  const side = unit(add(off, axis, -dot(off, axis)), [0, 0, 0]);
  return add(centre, side, Math.sqrt(Math.max(0, ra * ra - along * along)));
}

/**
 * Where two limbs that reach for each other meet: one place for both, from their poses WITHOUT the reach, so it comes
 * out the same whoever asks and whichever is named first.
 *
 * Each limb is { root, tip, length, dir?, palm?, right? }: its shoulder and its palm in the world, how far the palm gets
 * from the shoulder, and, where the rig has a palm, the directions of the arm and of the palm at rest (world, carried by
 * the live shoulder) and whether it is a right limb.
 *
 * The place starts between the two palms, nearer the shorter arm's, and moves only as far as both arms need. When they
 * can't meet, it lies between the two outstretched palms.
 * `normals` are the surface each palm meets, a's then b's: opposite.
 * @returns {{pos: number[], normals: [number[], number[]]}}
 */
export function meetAt(a, b) {
  const both = a.length + b.length, share = a.length / both;
  const between = sub(b.root, a.root), D = len(between), toB = unit(between, [1, 0, 0]);
  const start = add(a.tip, sub(b.tip, a.tip), share);
  const pos = D < EASY * both
    ? nearestInBoth(start, a.root, a.length * EASY, b.root, b.length * EASY)
    : add(a.root, between, share);

  // The way a's palm faces (b's faces the other way): as near as it can be to how each palm hangs on an arm held out to
  // the place, with the thumbs turned up on a right hand and, half as strongly, on a left, so a left and a right that would
  // both turn the same way still settle on one. Neither palm may end up on the far side of the other. A palm turns about its
  // own arm, so what of that points along the arms is left out, but for a palm that lies on the other: those stay level.
  const armOf = (l) => unit(sub(pos, l.root), l.dir ?? [0, 0, 0]), armA = armOf(a), armB = armOf(b);
  const facing = (l, arm) => {
    if (!l.palm) return [0, 0, 0];
    const palm = qRotate(qFromUnitVectors(l.dir, arm), l.palm);
    return add(palm, cross(arm, palm), l.right ? 1 : -0.5);
  };
  let face = sub(facing(a, armA), facing(b, armB));
  face = unit(add(face, toB, Math.max(0, -dot(face, toB))), toB);
  const slant = (1 - face[1] ** 4) / 2;
  face = unit(add(add(face, armA, -dot(face, armA) * slant), armB, -dot(face, armB) * slant), toB);
  return { pos, normals: [[-face[0], -face[1], -face[2]], face] };
}

const LIMB_WORD = { leftHand: 'left hand', rightHand: 'right hand', leftFoot: 'left foot', rightFoot: 'right foot' };
export const limbWord = (limb) => (Object.hasOwn(LIMB_WORD, limb) ? LIMB_WORD[limb] : String(limb));
const bothHands = (p) => /Hand$/.test(p.limb) && /Hand$/.test(p.theirs);
/** "holding hands with X", or for other limbs what is joined. `who` false leaves the name out. */
export const holdingWords = (p, who = true) => `${bothHands(p) ? 'holding hands' : 'joined'}${who ? ` with ${p.with}` : ''}${bothHands(p) ? '' : `, ${limbWord(p.limb)} to ${limbWord(p.theirs)}`}`;
export const shortWords = (s) => `${s.sideways.toFixed(2)}m apart sideways and ${s.height.toFixed(2)}m in height`;
/** Is there a distance to tell of? Two palms that are there wait only for word of it. */
const isShort = (s) => !!s && Math.hypot(s.sideways, s.height) > TOUCH_GAP;
export const apartWords = (p, short) => `your ${limbWord(p.limb)} and ${p.with}'s ${limbWord(p.theirs)} reach for each other${isShort(short) ? ` but don't meet yet: ${shortWords(short)}; they meet once you're both close enough` : ''}, and you'll hear when they hold.`;

/** How long after they left a hand that held theirs is given again by itself: a new avatar is a leave and a join. */
const BACK_MS = 5000;
/** And how long I don't go by the hand I held after I came in anew: it lies where it was until its person has heard that I
 *  left, and let go. */
const SETTLE_MS = 1000;

/**
 * Whose hands mine are in, and what is said when that begins and ends: one of these for the browser
 * (client/lib/player/reach-net.js) and one for an agent (mcpl/agent-reach.ts), so a person and an AI hear the same.
 * It goes by poses that arrived. What is missing (a body that loads, a pose that hasn't come) changes nothing.
 *
 * A pair is { with, limb, theirs, holding }: my `limb` and `theirs` of `with` reach for each other, and `holding` once both
 * say on the wire that they arrived. It ends for me when a pose of theirs comes without that hand reaching for mine.
 *
 * `host`: me() → my name; mine() → my reaches by limb, each { t, reached?, shown (by the relay), asked? (a reach call will
 * answer for it) }; bagOf(who) → the reaches in their last pose, or null if none has come; limbAt(who, point) (limbEnd);
 * say(who, text); letGo(limb); again(limb, reach): reach as before; short(pair) → { sideways, height } or null; now().
 */
export class HeldHands {
  #pairs = new Map();   // by my limb
  #left = new Map();    // the same, for a hand that ended because they left: { pair, reach, until }
  #over = new Set();    // `who>limb` of theirs whose pair I know is over, until they take that hand back
  #from = new Map();    // who → when I go by their hands again
  constructor(host) { this.host = { now: Date.now, ...host }; }

  pair(limb) { return this.#pairs.get(limb) ?? null; }
  /** Is this event about a hand of theirs (diffReach) already told by the pair it is or was in? Ask of each, after `look`. */
  told(who, { type, limb }) {
    if (this.#settling(who)) return true;
    if (type === 'touch') return [...this.#pairs.values()].some((p) => p.with === who && p.theirs === limb);
    return this.#over.delete(`${who}>${limb}`) && type === 'release';
  }
  #settling(who) { return this.host.now() < (this.#from.get(who) ?? 0); }
  #forget(p) { this.#pairs.delete(p.limb); this.#over.add(`${p.with}>${p.theirs}`); }

  /** Call when a pose of theirs came or a reach of mine changed. `answering`: the limb whose reach call says itself what it holds. */
  look(answering = null) {
    const { me, mine, bagOf, limbAt, letGo, again, short, now } = this.host, id = me(), reaches = mine();
    const aimsBack = (p, limb) => { const t = bagOf(p.with)?.[p.theirs]?.t; return t?.who === id && (t.point === p.point || limbAt(id, t.point) === limb); };
    for (const [limb, { pair, reach, until }] of this.#left) {
      if (reaches[limb] || now() > until) this.#left.delete(limb);
      else if (aimsBack(pair, limb)) { this.#left.delete(limb); again(limb, reach); }
    }
    for (const [limb, e] of Object.entries(reaches)) {
      const who = e.t.who, bag = who === undefined || who === id ? null : bagOf(who);
      if (!bag) continue;
      let p = this.#pairs.get(limb);
      if (p && !aimsBack(p, limb)) { this.#forget(p); letGo(limb); this.#ended(p, `their ${limbWord(p.theirs)} let go, and yours with it`); continue; }
      if (!p) {
        if (!e.shown || this.#settling(who)) continue;
        const theirs = meetingLimb(id, limb, e.t, (_who, l) => bag[l]?.t, limbAt);
        if (!theirs) continue;
        this.#pairs.set(limb, p = { with: who, limb, theirs, point: bag[theirs].t.point, holding: false });
      }
      const there = !!e.reached && !!bag[p.theirs].reached;
      if (p.holding && !there) { const s = short(p); this.#ended(p, isShort(s) ? `you're ${shortWords(s)}` : "they don't meet any more"); p.holding = false; }
      else if (!p.holding && there && e.shown && (!e.asked || answering === limb)) {
        p.holding = true;
        if (answering !== limb) this.host.say(who, `and you are ${holdingWords(p, false)} (your ${limbWord(limb)}, their ${limbWord(p.theirs)})`);
      }
    }
  }
  #ended(p, why) {
    this.host.say(p.with, p.holding ? `and you are no longer ${holdingWords(p, false)}: ${why}` : `no longer reaches for your ${limbWord(p.limb)}, so it lets go too`);
  }

  /** They left. A hand of mine that held theirs lets go; the relay answers for the others. */
  left(who) {
    for (const [limb, p] of this.#pairs) {
      const reach = this.host.mine()[limb];
      if (p.with !== who) continue;
      this.#pairs.delete(limb);
      if (!p.holding || !reach) continue;
      this.host.letGo(limb);
      this.#left.set(limb, { pair: p, reach, until: this.host.now() + BACK_MS });
      this.#ended(p, `they left, and your ${limbWord(limb)} let go`);
    }
  }
  /** I came in anew, or lost the world: for the others I left. My hands still reach, and the relay answers each again. */
  anew() {
    for (const p of this.#pairs.values()) if (p.holding) this.#ended(p, `you left, or came in anew; your ${limbWord(p.limb)} still reaches for theirs`);
    for (const p of this.#pairs.values()) { this.#from.set(p.with, this.host.now() + SETTLE_MS); this.#forget(p); }
  }
  /** I let go with one limb, or all, or aim it elsewhere, or the relay said no. Returns the pairs that held, for my caller to say. */
  drop(limb = null) {
    const pairs = [...this.#pairs.values()].filter((p) => limb === null || p.limb === limb);
    for (const p of pairs) this.#forget(p);
    if (limb === null) this.#left.clear(); else this.#left.delete(limb);
    return pairs.filter((p) => p.holding);
  }
  /** `drop`, and says so. Returns whether any held. */
  end(limb = null) {
    const held = this.drop(limb);
    for (const p of held) this.#ended(p, `your ${limbWord(p.limb)} let go`);
    return held.length > 0;
  }
}
