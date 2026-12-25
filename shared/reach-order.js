import { CONTACT_POINTS } from './contact.js';

/** Which limb moves a named contact point, or null for a point on the torso, head, or custom non-limb node: the declared
 *  reach chain that ends in the point's node (`chains`, shared/body-tags.js), else the hand or foot its human bone is on. */
export function contactEffector(point, specs = CONTACT_POINTS, chains = null) {
  const spec = specs instanceof Map ? specs.get(point) : specs?.[point];
  if (spec?.node) for (const [name, c] of Object.entries(chains ?? {})) if (c.nodes?.at(-1) === spec.node) return name;
  const bone = spec?.bone ?? '';
  const side = bone.startsWith('left') ? 'left' : bone.startsWith('right') ? 'right' : null;
  if (!side) return null;
  if (/LowerArm|Hand|Thumb|Index|Middle|Ring|Little/.test(bone)) return side + 'Hand';
  if (/LowerLeg|Foot|Toes/.test(bone)) return side + 'Foot';
  return null;
}
export const reachKey = (who, limb) => JSON.stringify([who, limb]);

/** The limb of another body that `owner`'s `limb` is aimed at and that is aimed back at it, or null.
 *  `targetOf(who, limb)`: what that limb reaches for. `limbAt(who, point)`: which of their limbs a point is on. */
export function meetingLimb(owner, limb, target, targetOf, limbAt) {
  const who = target?.who;
  if (!who || who === owner) return null;
  const theirs = limbAt(who, target.point), back = theirs && targetOf(who, theirs);
  return back?.who === owner && limbAt(owner, back.point) === limb ? theirs : null;
}

/** Producers precede consumers, independent of insertion order. Two limbs of two bodies that reach for each other are a
 * pair in `meets`, and wait for nothing (shared/reach-meet.js places them). Longer cycles, a body's own two limbs, and
 * their dependants stay blocked rather than borrowing arbitrary old poses. */
export function planReaches(entries, specsOf = () => CONTACT_POINTS, chainsOf = () => null) {
  const nodes = new Map(entries.map(e => [reachKey(e.owner, e.limb), e]));
  const limbAt = (who, point) => contactEffector(point, specsOf(who) ?? CONTACT_POINTS, chainsOf(who));
  const targetOf = (who, limb) => nodes.get(reachKey(who, limb))?.target;
  const remaining = new Map(), meets = [];
  for (const [key, e] of nodes) {
    const partner = meetingLimb(e.owner, e.limb, e.target, targetOf, limbAt);
    if (partner) {
      const other = reachKey(e.target.who, partner);
      remaining.set(key, new Set());
      if (key < other) meets.push([e, nodes.get(other)]);
      continue;
    }
    const limb = e.target?.who && limbAt(e.target.who, e.target.point);
    const dep = limb && reachKey(e.target.who, limb);
    remaining.set(key, new Set(dep && dep !== key && nodes.has(dep) ? [dep] : []));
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
