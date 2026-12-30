// shared/facing.js — relative bearing, mutual facing cues, and turn-toward-nearby-person yaw helpers.
// Pure ESM, zero DOM/Node deps: shared between the browser client (controller.js) and MCPL (agent.ts / agent-senses.ts).
//
// Coordinate convention (right-handed Y-up, matching shared/rot.js & mcpl/agent.ts face()):
//   yaw = 0       -> forward (0, +1)  (+Z, South)
//   yaw = +pi/2   -> forward (+1, 0)  (+X, East)
//   yaw = pi      -> forward (0, -1)  (-Z, North)
//   yaw = -pi/2   -> forward (-1, 0)  (-X, West)
//   right vector  -> cross(fwd, +Y) = (-cos(yaw), +sin(yaw))

/** Default max horizontal distance (m) within which arriving or sitting turns toward the nearest person. */
export const FACE_NEARBY_MAX_DIST_M = 8.0;
/** Default max vertical separation (m) so someone on another floor doesn't steal arrival/sit facing. */
export const FACE_NEARBY_MAX_DY_M = 2.5;
/** Cosine threshold for "facing you" / "facing away" (±45°, matching talk-at cone). */
export const FACING_COS_MIN = Math.SQRT1_2;

const MIN_SEP_M = 0.05;

function toXYZ(v) {
  if (!v) return null;
  if (Array.isArray(v) && v.length >= 3) {
    const [x, y, z] = v;
    return Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(z) ? [x, y, z] : null;
  }
  if (typeof v === 'object') {
    if (Array.isArray(v.p) && v.p.length >= 3) return toXYZ(v.p);
    if (Number.isFinite(v.x) && Number.isFinite(v.y) && Number.isFinite(v.z)) return [v.x, v.y, v.z];
  }
  return null;
}

/**
 * Bearing of `toPos` relative to a viewer at `fromPos` facing `fromYaw`.
 * Returns one of: "ahead", "ahead to your right", "to your right", "behind you to your right",
 * "behind you", "behind you to your left", "to your left", "ahead to your left", or null when overlapping / non-finite.
 */
export function relativeBearing(fromPos, fromYaw, toPos) {
  const a = toXYZ(fromPos);
  const b = toXYZ(toPos);
  if (!a || !b || !Number.isFinite(fromYaw)) return null;
  const dx = b[0] - a[0];
  const dz = b[2] - a[2];
  const dist = Math.hypot(dx, dz);
  if (!(dist >= MIN_SEP_M)) return null;
  const sinY = Math.sin(fromYaw);
  const cosY = Math.cos(fromYaw);
  // Dot with viewer forward (sinY, cosY) and viewer right (-cosY, sinY)
  const fwd = (dx * sinY + dz * cosY) / dist;
  const right = (dx * -cosY + dz * sinY) / dist;
  const ang = Math.atan2(right, fwd); // 0 = ahead, +pi/2 = right, ±pi = behind, -pi/2 = left
  const oct = Math.round(((ang + Math.PI * 2) % (Math.PI * 2)) / (Math.PI / 4)) % 8;
  const labels = [
    'ahead',
    'ahead to your right',
    'to your right',
    'behind you to your right',
    'behind you',
    'behind you to your left',
    'to your left',
    'ahead to your left',
  ];
  return labels[oct];
}

/**
 * Whether another person at `otherPos` facing `otherYaw` is facing toward or away from `selfPos`.
 * Returns "facing you" (within ±45°), "facing away" (within ±45° of opposite), or null (sideways / overlap).
 */
export function facingRelation(selfPos, otherPos, otherYaw) {
  const me = toXYZ(selfPos);
  const them = toXYZ(otherPos);
  if (!me || !them || !Number.isFinite(otherYaw)) return null;
  const dx = me[0] - them[0];
  const dz = me[2] - them[2];
  const dist = Math.hypot(dx, dz);
  if (!(dist >= MIN_SEP_M)) return null;
  const cos = (dx * Math.sin(otherYaw) + dz * Math.cos(otherYaw)) / dist;
  if (cos >= FACING_COS_MIN) return 'facing you';
  if (cos <= -FACING_COS_MIN) return 'facing away';
  return null;
}

/**
 * Yaw (radians) turning from `pos` toward the nearest person in `others` within `maxDist` (horizontal)
 * and `maxDy` (vertical). Returns `fallbackYaw` when nobody qualifies.
 * When `opts.keepIfFacing` is true and `fallbackYaw` is finite, keeps `fallbackYaw` unchanged if ANY
 * qualifying person in range is already within ±45° (`FACING_COS_MIN`) of `fallbackYaw`.
 */
export function yawTowardNearest(pos, others, fallbackYaw = null, opts = {}) {
  const me = toXYZ(pos);
  if (!me || !others) return fallbackYaw;
  const maxDist = Number.isFinite(opts.maxDist) ? opts.maxDist : FACE_NEARBY_MAX_DIST_M;
  const maxDy = Number.isFinite(opts.maxDy) ? opts.maxDy : FACE_NEARBY_MAX_DY_M;
  const keepIfFacing = !!opts.keepIfFacing && Number.isFinite(fallbackYaw);
  const sinF = keepIfFacing ? Math.sin(fallbackYaw) : 0;
  const cosF = keepIfFacing ? Math.cos(fallbackYaw) : 0;
  let best = null;
  let bestDist = Infinity;
  for (const item of others) {
    const p = toXYZ(item);
    if (!p) continue;
    if (Math.abs(p[1] - me[1]) > maxDy) continue;
    const dx = p[0] - me[0];
    const dz = p[2] - me[2];
    const d = Math.hypot(dx, dz);
    if (!(d >= MIN_SEP_M) || d > maxDist) continue;
    if (keepIfFacing && (dx * sinF + dz * cosF) / d >= FACING_COS_MIN) return fallbackYaw;
    if (d < bestDist) {
      bestDist = d;
      best = [dx, dz];
    }
  }
  return best ? Math.atan2(best[0], best[1]) : fallbackYaw;
}
