import { GRAVITY } from '../../../shared/mover.js';

export const SNAP_SLOPE = 1;
export const SNAP_MAX = 0.3;
export const SNAP_SLACK = 0.02;

/** s = {y, vy, grounded}, changed in place; support = the ground under the body now; walked = metres the stride
 *  covered this frame; floor = where a fall stops (the bed, for a swimmer falling into water: more than SNAP_MAX
 *  below, so it never snaps) */
export function groundStep(s, support, dt, walked, { floor = support, slope = SNAP_SLOPE, max = SNAP_MAX } = {}) {
  const drop = s.y - support;
  if (s.grounded && drop > SNAP_SLACK && drop <= Math.min(max, slope * walked)) { s.y = support; s.vy = 0; return s; }
  if (!s.grounded || drop > SNAP_SLACK) {
    s.grounded = false;
    s.vy -= GRAVITY * dt;
    s.y += s.vy * dt;
    if (s.y <= floor) { s.y = floor; s.vy = 0; s.grounded = true; }
  } else { s.y = support; s.vy = 0; s.grounded = true; }
  return s;
}
