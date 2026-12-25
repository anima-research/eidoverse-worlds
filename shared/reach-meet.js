import { qRotate } from './rot.js';
import { qFromUnitVectors } from './reach.js';

const add = (a, b, s = 1) => [a[0] + b[0] * s, a[1] + b[1] * s, a[2] + b[2] * s];
const sub = (a, b) => add(a, b, -1);
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const len = (a) => Math.hypot(a[0], a[1], a[2]);
const unit = (a, otherwise) => { const l = len(a); return l > 1e-6 ? [a[0] / l, a[1] / l, a[2] / l] : otherwise; };

/** How much of its length an arm is asked for while the two can meet closer than that. */
const EASY = 0.92;
/** A hand's thickness, as a part of its arm's length. */
const THICK = 0.07;

/** The point nearest `p` that is within `ra` of `a` and within `rb` of `b` (the two spheres overlap). */
function nearestInBoth(p, a, ra, b, rb) {
  const into = (q, c, r) => { const d = sub(q, c), l = len(d); return l <= r ? q : add(c, d, r / l); };
  const onA = into(p, a, ra), onB = into(p, b, rb);
  if (len(sub(onA, b)) <= rb) return onA;
  if (len(sub(onB, a)) <= ra) return onB;
  const D = len(sub(b, a)), axis = unit(sub(b, a), [0, 1, 0]);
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
 * can't meet, it lies between the two outstretched palms. Where one palm lies on the other it is a hand higher, since the
 * two hands hung, or rested on the ground, with nothing under them. `normals` are the surface each palm meets, a's then b's: opposite.
 * @returns {{pos: number[], normals: [number[], number[]]}}
 */
export function meetAt(a, b) {
  const both = a.length + b.length, share = a.length / both;
  const between = sub(b.root, a.root), D = len(between), toB = unit(between, [1, 0, 0]);
  const start = add(a.tip, sub(b.tip, a.tip), share);
  const pos = [...(D < EASY * both
    ? nearestInBoth(start, a.root, a.length * EASY, b.root, b.length * EASY)
    : add(a.root, between, share))];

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
  pos[1] += THICK * Math.min(a.length, b.length) * Math.abs(face[1]) * Math.min(1, Math.max(0, (1 - D / both) / (1 - EASY)));
  return { pos, normals: [[-face[0], -face[1], -face[2]], face] };
}
