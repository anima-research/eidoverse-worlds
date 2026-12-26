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
/** "holding hands with X", or for other limbs what is joined. */
export const holdingWords = (p) => (bothHands(p) ? `holding hands with ${p.with}` : `joined with ${p.with}, ${limbWord(p.limb)} to ${limbWord(p.theirs)}`);
/** What the two are told: that they hold, and that they don't any more. Never why: a pose doesn't say. */
const toldWords = (p, on) => `you and ${p.with} ${on ? 'are' : "aren't"} ${bothHands(p) ? 'holding hands' : 'joined'}${on ? '' : ' any more'}${bothHands(p) ? '' : `, your ${limbWord(p.limb)} and their ${limbWord(p.theirs)}`}`;
/** The same after another sentence: " You and X aren't holding hands any more." */
export const asSentences = (said) => said.map((s) => ` Y${s.slice(1)}.`).join('');
export const gapWords = (s) => (Math.hypot(s.sideways, s.height) > TOUCH_GAP ? `${s.sideways.toFixed(2)}m apart sideways and ${s.height.toFixed(2)}m in height` : `less than ${TOUCH_GAP}m apart`);
/** A pair that doesn't hold: how far apart, or `why` that can't be told. */
export const apartWords = (p, { short = null, why = '' }) => `your ${limbWord(p.limb)} and ${p.with}'s ${limbWord(p.theirs)} reach for each other, ${short ? gapWords(short) : `but how far apart they are can't be told: ${why}`}`;

/**
 * Which of my limbs are in whose, by the two newest poses and nothing else: mine aims at a limb of theirs that aims back at
 * it, and they hold when both `reached`. The browser, an agent and body_state all ask this.
 * `bagOf(who)`: what they reach for by their newest pose (reachOf), or null without one. `limbAt(who, point)`: which of their
 * limbs a point is the end of (limbEnd).
 * @returns {{with: string, limb: string, theirs: string, holding: boolean}[]}
 */
export const heldLimbs = (id, bagOf, limbAt) => Object.entries(bagOf(id) ?? {}).flatMap(([limb, e]) => {
  const theirs = meetingLimb(id, limb, e.t, (who, l) => bagOf(who)?.[l]?.t, limbAt);
  return theirs ? [{ with: e.t.who, limb, theirs, holding: !!e.reached && !!bagOf(e.t.who)[theirs].reached }] : [];
});

/** For this long after they left, a hand that reached for theirs is given again by itself: a new avatar is a leave and a join.
 *  And for this long after I did, a hand still held out to who I was isn't taken for an answer to mine. */
const BACK_MS = 5000;

/**
 * What follows from heldLimbs, for me: my hand goes down when theirs does, and I'm told when a hold begins and ends. One for
 * the browser (client/lib/player/reach-net.js) and one for an agent (mcpl/agent-reach.ts), so a person and an AI hear the same.
 *
 * `host`: me() → my name; bagOf(who) and limbAt(who, point) as heldLimbs has them; say(text, pair); letGo(limb): lower it;
 * again(limb, reach): reach as before; now().
 */
export class HeldHands {
  /** By my limb, the last of theirs that reached back: { with, theirs, held (as told), until?, reach? (mine, while they're away) }. */
  #last = new Map();
  #told = new Map();
  constructor(host) { this.host = { now: Date.now, ...host }; }
  #pairs() { return heldLimbs(this.host.me(), this.host.bagOf, this.host.limbAt); }

  /** Call when a pose of theirs came or a reach of mine changed. Returns heldLimbs. */
  look(say = this.host.say) {
    const { me, bagOf, limbAt, letGo, again, now } = this.host, id = me(), mine = bagOf(id) ?? {};
    const aims = (e, who, limb) => e?.t.who === who && limbAt(who, e.t.point) === limb;
    for (const [limb, m] of this.#last) {
      const other = bagOf(m.with)?.[m.theirs], back = aims(other, id, limb), early = now() < m.until;
      if (m.reach) {
        if (mine[limb] || !early || back) this.#last.delete(limb);
        if (!mine[limb] && early && back) again(limb, m.reach);
      } else if (!aims(mine[limb], m.with, m.theirs)) { if (!back || !m.held) this.#last.delete(limb); }   // kept until theirs is down too: covers()
      else if (!early || (back && !other.reached)) {
        m.until = 0;
        if (!back) { this.#last.delete(limb); letGo(limb); }
      }
    }
    const pairs = this.#pairs(), was = this.#told;
    for (const p of pairs) if (!this.waits(p.limb)) this.#last.set(p.limb, { with: p.with, theirs: p.theirs, held: p.holding });
    this.#told = new Map(pairs.filter((p) => p.holding).map((p) => [toldWords(p, true), p]));
    for (const [words, p] of was) if (!this.#told.has(words)) say(toldWords(p, false), p);
    for (const [words, p] of this.#told) if (!was.has(words)) say(words, p);
    return pairs;
  }
  /** Is this event about a hand of theirs (diffReach) told by the hold it is or was in? Ask before `look`. */
  covers(who, { type, limb }) {
    return (type === 'touch' ? this.#pairs() : type === 'release' ? [...this.#last.values()].filter((m) => m.held) : []).some((p) => p.with === who && p.theirs === limb);
  }
  /** I came in anew: does this limb still wait for theirs to be given afresh? Then it hasn't `reached`. */
  waits(limb) { return this.host.now() < this.#last.get(limb)?.until; }

  /** They left: what reached for a limb of theirs that reached back goes down, and up again if they're soon back. */
  left(who) {
    for (const [limb, m] of this.#last) {
      const reach = this.host.bagOf(this.host.me())?.[limb];
      if (m.with !== who || reach?.t.who !== who) continue;
      Object.assign(m, { reach, until: this.host.now() + BACK_MS }); this.host.letGo(limb);
    }
    this.look();
  }
  /** I came in anew, or lost the world: for the others I left. My hands still reach, and the relay answers each again. */
  anew() {
    for (const m of this.#last.values()) if (!m.reach) m.until = this.host.now() + BACK_MS;
    this.look();
  }
  /** I let go with one limb, or all, and it's down. Returns what that ended, for my caller to say. */
  end(limb = null) {
    for (const [l, m] of this.#last) if (m.reach && (limb === null || l === limb)) this.#last.delete(l);
    const said = []; this.look((words) => said.push(words));
    return said;
  }
}
