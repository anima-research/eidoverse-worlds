// Two people who hold on to each other, in words, and when each is told: once that it began and once that it ended.
// The browser (client/lib/player/reach-net.js) and an agent's door (mcpl/agent-reach.ts) each keep a Holds, so a person
// and an AI hear the same sentences at the same moments.
//
// A meeting is { with, limb, theirs, state: 'holding' | 'apart' | 'unknown', short?: { sideways, height }, why? }: my `limb`
// and `theirs` of `with` reach for each other (shared/reach-order.js meetingLimb).

const LIMB_WORD = { leftHand: 'left hand', rightHand: 'right hand', leftFoot: 'left foot', rightFoot: 'right foot' };
export const limbWord = (limb) => (Object.hasOwn(LIMB_WORD, limb) ? LIMB_WORD[limb] : String(limb));
const bothHands = (m) => /Hand$/.test(m.limb) && /Hand$/.test(m.theirs);
/** "holding hands with X", or for other limbs what is joined. `who` false leaves the name out. */
export const holdingWords = (m, who = true) => `${bothHands(m) ? 'holding hands' : 'joined'}${who ? ` with ${m.with}` : ''}${bothHands(m) ? '' : `, ${limbWord(m.limb)} to ${limbWord(m.theirs)}`}`;
export const shortWords = (s) => `${s.sideways.toFixed(2)}m apart sideways and ${s.height.toFixed(2)}m in height`;
export const apartWords = (m) => `your ${limbWord(m.limb)} and ${m.with}'s ${limbWord(m.theirs)} reach for each other but don't meet yet: ${m.short ? `${shortWords(m.short)}; ` : ''}they meet once you're both close enough, and you'll hear it.`;
const began = (m) => ({ who: m.with, text: `and you are ${holdingWords(m, false)} (your ${limbWord(m.limb)}, their ${limbWord(m.theirs)})` });
/** Why the relay let go of a hand of mine that `who` was holding or held (its `reach-revoked`; `pair`: they held each other, and theirs went). */
export const letGoWords = (m, who) => (m.pair ? `${who} no longer reaches for it` : `${who} let go of it`);
export const ended = (m, why) => ({ who: m.with, text: `and you are no longer ${holdingWords(m, false)}: ${why}` });

/** Readings in a row (about two a second) before two hands are said to have parted, or to be back together after that. */
const STEADY = 3;
/** ...and before a hold that can't be told any more is said to be over. */
const LOST = 20;

export class Holds {
  #pairs = new Map();   // `limb>who>theirs` → { m, held, n: readings in a row against `held`, lost, parted: has it ended before }
  get size() { return this.#pairs.size; }

  /** What to say now, as [{who, text}]. `mine(m)`: does my limb still reach for that hand of theirs? If it does and the pair is
   *  not among `meetings`, nothing is known of it (their body is loading, a clip can't be read): the relay says when they let go,
   *  never a missing reading. `asked`: the limb a call is about, whose reply says that it holds. */
  note(meetings, mine, asked = null) {
    const now = new Map(meetings.map((m) => [`${m.limb}>${m.with}>${m.theirs}`, m])), say = [];
    for (const [key, p] of this.#pairs) {
      if (now.has(key)) continue;
      if (p.held && mine(p.m)) { now.set(key, { ...p.m, state: 'unknown', why: `nothing shows where ${p.m.with}'s ${limbWord(p.m.theirs)} is` }); continue; }
      this.#pairs.delete(key);
      if (p.held) say.push(ended(p.m, `your ${limbWord(p.m.limb)} let go`));
    }
    for (const [key, m] of now) {
      const p = this.#pairs.get(key) ?? { held: false, n: 0, lost: 0, parted: false };
      this.#pairs.set(key, p); p.m = m;
      p.n = m.state === (p.held ? 'apart' : 'holding') ? p.n + 1 : 0;
      p.lost = m.state === 'unknown' ? p.lost + 1 : 0;
      const inReply = asked === m.limb;
      if (p.held && (p.n >= STEADY || p.lost >= LOST)) {
        say.push(ended(m, p.n ? `you're ${m.short ? shortWords(m.short) : 'too far apart'}` : `as far as can be told, since ${m.why}`));
        Object.assign(p, { held: false, n: 0, parted: true });
      } else if (!p.held && p.n && (inReply || !p.parted || p.n >= STEADY)) {
        if (!inReply) say.push(began(m));
        Object.assign(p, { held: true, n: 0 });
      }
    }
    return say;
  }

  /** Forget the pairs of one limb, or all. Returns the meetings that were held, for the caller to say. */
  drop(limb = null) {
    const held = [];
    for (const [key, p] of this.#pairs) if (limb === null || p.m.limb === limb) { this.#pairs.delete(key); if (p.held) held.push(p.m); }
    return held;
  }
}
