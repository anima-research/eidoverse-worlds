import { CONTACT_POINTS, canonicalPoint } from './contact.js';

/** A point's spec, by any name for it a reach may carry ("left hand"). */
const specOf = (point, specs) => { const at = canonicalPoint(point, specs); return specs instanceof Map ? specs.get(at) : specs?.[at]; };

/** Which limb moves a named contact point, or null for a point on the torso, head, or custom non-limb node: the declared
 *  reach chain that ends in the point's node (`chains`, shared/body-tags.js), else the hand or foot its human bone is on. */
export function contactEffector(point, specs = CONTACT_POINTS, chains = null) {
  const spec = specOf(point, specs);
  if (spec?.node) for (const [name, c] of Object.entries(chains ?? {})) if (c.nodes?.at(-1) === spec.node) return name;
  const bone = spec?.bone ?? '';
  const side = bone.startsWith('left') ? 'left' : bone.startsWith('right') ? 'right' : null;
  if (!side) return null;
  if (/LowerArm|Hand|Thumb|Index|Middle|Ring|Little/.test(bone)) return side + 'Hand';
  if (/LowerLeg|Foot|Toes/.test(bone)) return side + 'Foot';
  return null;
}
/** The limb a point is the hand or foot of, or null: a forearm or a wrist moves with its limb, but holding it isn't holding
 *  that hand, and a chain that only aims (an antenna) can't be brought to a place. */
export function limbEnd(point, specs = CONTACT_POINTS, chains = null) {
  const limb = /Lower(Arm|Leg)$/.test(specOf(point, specs)?.bone ?? '') ? null : contactEffector(point, specs, chains);
  return chains?.[limb]?.mode === 'aim' ? null : limb;
}
export const reachKey = (who, limb) => JSON.stringify([who, limb]);

/** The limb of another body that `owner`'s `limb` is aimed at and that is aimed back at it, or null.
 *  `targetOf(who, limb)`: what that limb reaches for. `limbAt(who, point)`: which of their limbs a point is the end of (limbEnd). */
export function meetingLimb(owner, limb, target, targetOf, limbAt) {
  const who = target?.who;
  if (!who || who === owner) return null;
  const theirs = limbAt(who, target.point), back = theirs && targetOf(who, theirs);
  return back?.who === owner && limbAt(owner, back.point) === limb ? theirs : null;
}

/** Producers precede consumers, independent of insertion order. Two limbs of two bodies that reach for each other are a
 * pair in `meets`, and wait for nothing (shared/reach-meet.js places them). Longer cycles, a body's own two limbs, and
 * their dependants stay blocked rather than borrowing arbitrary old poses. An `alone` entry is one that nobody else is
 * shown yet: its pair is in `meets` too, but no other body's limb goes to it or waits for it. */
export function planReaches(entries, specsOf = () => CONTACT_POINTS, chainsOf = () => null) {
  const nodes = new Map(entries.map(e => [reachKey(e.owner, e.limb), e]));
  const at = (of) => (who, point) => of(point, specsOf(who) ?? CONTACT_POINTS, chainsOf(who)), limbAt = at(contactEffector), endAt = at(limbEnd);
  const targetOf = (who, limb) => nodes.get(reachKey(who, limb))?.target;
  const remaining = new Map(), meets = [];
  for (const [key, e] of nodes) {
    const partner = meetingLimb(e.owner, e.limb, e.target, targetOf, endAt);
    if (partner) {
      const other = nodes.get(reachKey(e.target.who, partner));
      if (key < reachKey(other.owner, other.limb)) meets.push([e, other]);
      if (!e.alone && !other.alone) { remaining.set(key, new Set()); continue; }
    }
    const limb = e.target?.who && limbAt(e.target.who, e.target.point);
    const dep = limb && reachKey(e.target.who, limb), on = nodes.get(dep);
    remaining.set(key, new Set(on && dep !== key && !(on.alone && on.owner !== e.owner) ? [dep] : []));
  }
  const order = [];
  while (remaining.size) {
    const ready = [...remaining.keys()].filter(k => remaining.get(k).size === 0).sort();
    if (!ready.length) break;
    for (const key of ready) {
      order.push(nodes.get(key)); remaining.delete(key);
      for (const deps of remaining.values()) deps.delete(key);
    }
  }
  return { order, meets, blocked: [...remaining.keys()].map(k => nodes.get(k)) };
}
