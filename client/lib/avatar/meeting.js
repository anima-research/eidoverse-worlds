// Two limbs that reach for each other, as the browser draws them. The place is shared/reach-meet.js's; here is what a
// frame needs around it: both bodies posed before either arm is solved, and an easy way in and out.
import { report } from '../base.js';
import { meetAt } from '../../../shared/reach-meet.js';

let waiting = [];

/** Finish `av`'s frame once every body has its pose (settleMeetings). */
export function settleLater(av, dt, now) { waiting.push({ av, dt, now }); }

/** Finish the frames that waited. A tracked arm is drawn first: the other hand comes to where it is. */
export function settleMeetings() {
  if (!waiting.length) return;
  const all = waiting; waiting = [];
  for (const tracked of [true, false]) {
    for (const { av, dt, now } of all) {
      if (!!av.trackedArms !== tracked || av._disposed) continue;
      try { av.settle(dt, now); } catch (e) { report('reach', e); }   // one body's trouble doesn't hold up the others'
    }
  }
}

const lerp = (a, b, k) => a.map((v, i) => v + (b[i] - v) * k);

/** What my limb reaches for while theirs reaches back. `alone` is what it would reach for if theirs didn't, and theirs
 *  easing in or out moves mine between the two. */
export function meetTarget(me, limb, them, theirs, alone) {
  if (them.trackedArms?.[theirs]) return them.palmNow(theirs) ?? alone;
  const mine = me?._reach?.get(limb), other = them._reach.get(theirs);
  if (me?.trackedArms?.[limb] || !mine?.free || !other.free) return alone;
  const place = meetAt(mine.free, other.free), normal = place.normals[0], k = other.weight;
  if (!alone || k > 0.99) return { pos: place.pos, normal, meet: true };
  return { pos: lerp(alone.pos, place.pos, k), normal: lerp(alone.normal, normal, k), meet: true };
}
