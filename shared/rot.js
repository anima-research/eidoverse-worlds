import { sinT, cosT, atan2T, PI } from './sim-math.js';

/** A usable quaternion arg, normalized — or null (the fold's "finite or
 *  nothing" rule: a malformed q shapes nothing). */
export function qNorm(q) {
  if (!Array.isArray(q) || q.length !== 4 || !q.every(Number.isFinite)) return null;
  const n2 = q[0] * q[0] + q[1] * q[1] + q[2] * q[2] + q[3] * q[3];
  // already unit (to a few ulps): returned as it is, since re-normalisation rounds differently per platform
  if (Math.abs(n2 - 1) <= 8 * Number.EPSILON) return [q[0], q[1], q[2], q[3]];
  const n = Math.sqrt(n2);
  if (!(n > 1e-9)) return null;
  return [q[0] / n, q[1] / n, q[2] / n, q[3] / n];
}

/** The rotation of `yaw` radians about +Y. */
export function qFromYaw(yaw) {
  const h = yaw / 2;
  return [0, sinT(h), 0, cosT(h)];
}

/** Hamilton product a ⊗ b (apply b, then a). */
export function qMul(a, b) {
  return [
    a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1],
    a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0],
    a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3],
    a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2],
  ];
}

/** Rotate vector v by unit quaternion q (into `out` when given; it may be v). */
export function qRotate(q, v, out = [0, 0, 0]) {
  const [x, y, z, w] = q, a = v[0], b = v[1], c = v[2];
  const tx = 2 * (y * c - z * b), ty = 2 * (z * a - x * c), tz = 2 * (x * b - y * a);
  out[0] = a + w * tx + (y * tz - z * ty);
  out[1] = b + w * ty + (z * tx - x * tz);
  out[2] = c + w * tz + (x * ty - y * tx);
  return out;
}

/** The conjugate: a unit quaternion's inverse. */
export const qConj = (q) => [-q[0], -q[1], -q[2], q[3]];

/** The rotation of `angle` radians about the unit vector `axis`. */
export function qAxisAngle(axis, angle) {
  const h = angle / 2, s = sinT(h);
  return [axis[0] * s, axis[1] * s, axis[2] * s, cosT(h)];
}

/** The world pose of a parent chain, root first, each link a local { pos, q, scale: [x, y, z] } in its parent's frame
 *  (glTF's rule, PROTOCOL §9.3: local = T · R · S). Returns a TRS, not a matrix: exact whenever every ancestor's scale
 *  is uniform; under a non-uniform ancestor the true transform shears, and here q is the plain product, scale the
 *  component-wise one (Unity's lossyScale), and a rotated descendant's position is off too. The authority compares this as JSON text
 *  (protocol/authority/checks.js), so its float order is pinned: no renormalization between links. */
export function composePose(chain) {
  let acc = chain[0];
  for (let i = 1; i < chain.length; i++) {
    const L = chain[i], s = acc.scale;
    const r = qRotate(acc.q, [L.pos[0] * s[0], L.pos[1] * s[1], L.pos[2] * s[2]]);
    acc = { pos: [acc.pos[0] + r[0], acc.pos[1] + r[1], acc.pos[2] + r[2]], q: qMul(acc.q, L.q), scale: [L.scale[0] * s[0], L.scale[1] * s[1], L.scale[2] * s[2]] };
  }
  return acc;
}

/** Heading of an orientation: yaw = atan2(fx, fz) of where +Z ends up (PROTOCOL §9). Facing straight up or down has
 *  no heading, so it is read off the thing's TOP instead (the continuous limit), and a turn about +Y always moves the
 *  heading by exactly the turn. */
export function qHeading(q) {
  const f = qRotate(q, [0, 0, 1]);
  if (f[0] * f[0] + f[2] * f[2] > 1e-12) return atan2T(f[0], f[2]);
  const u = qRotate(q, [0, 1, 0]), s = f[1] < 0 ? 1 : -1;
  return atan2T(s * u[0], s * u[2]);
}

/** Turn an orientation about world +Y so its heading becomes `yaw`, keeping its tilt. */
export function qWithHeading(q, yaw) {
  return qNorm(qMul(qFromYaw(yaw - qHeading(q)), q));
}

/** A held thing's world rotation now: as it was taken, turned about world +Y by how far its holder has turned since. */
export function heldQNow(h, yawNow) {
  const q = h?.pose?.q;
  if (!Number.isFinite(h?.facing) || !Number.isFinite(yawNow) || !Array.isArray(q)) return q;
  return qMul(qFromYaw(yawNow - h.facing), q).map((n) => { const r = Math.round(n * 1e6) / 1e6; return r === 0 ? 0 : r; });
}

/** Transform world point `p` into a body's unscaled local frame given its root `bodyAt` and optional `{ q?, yaw?, scale? }`. */
export function worldToBodyLocal(bodyAt, p, pose = null) {
  let dx = p[0] - bodyAt[0], dy = p[1] - bodyAt[1], dz = p[2] - bodyAt[2];
  if (pose) {
    const q = qNorm(pose.q);
    if (q) {
      [dx, dy, dz] = qRotate(qConj(q), [dx, dy, dz]);
    } else if (typeof pose.yaw === 'number' && Number.isFinite(pose.yaw) && pose.yaw !== 0) {
      const c = cosT(pose.yaw), s = sinT(pose.yaw);
      const rx = dx * c - dz * s, rz = dx * s + dz * c;
      dx = rx; dz = rz;
    }
    if (typeof pose.scale === 'number' && Number.isFinite(pose.scale) && pose.scale > 0 && pose.scale !== 1) {
      dx /= pose.scale; dy /= pose.scale; dz /= pose.scale;
    }
  }
  return [dx, dy, dz];
}

/** The world place of `local`, a point in a body's own frame in world metres (its scale is not applied): its root turned by `q`, else
 *  by `yaw`. Null when nobody knows where the body is. */
export function bodyToWorld(bodyAt, pose, local) {
  if (!Array.isArray(bodyAt) || bodyAt.length !== 3 || !bodyAt.every(Number.isFinite)) return null;
  const r = qRotate(qNorm(pose?.q) ?? qFromYaw(Number(pose?.yaw) || 0), local);
  return [bodyAt[0] + r[0], bodyAt[1] + r[1], bodyAt[2] + r[2]];
}

/** The orientation an entity folds to: its q if it has one, else its yaw. */
export function orientOf(ent) {
  return ent?.q ?? qFromYaw(ent?.yaw ?? 0);
}

/** A thing lying down: the yaw of its horizontal axes and its local box [min, max] turned into that yawed frame, for
 *  readers that work root-local with a yaw. null while it stands (its up within 10° of the world's). Exact when it lies
 *  on a face; the bounding box when it balances on an edge. Yaw in three's convention (rotation.y). */
const UPRIGHT = cosT(10 * PI / 180);
export function lyingFrame(q, min, max) {
  const [x, y, z, w] = q;
  const R = [[1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w)],
    [2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w)],
    [2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y)]];
  const ups = [0, 1, 2].map((k) => Math.abs(R[1][k])); const k = ups.indexOf(Math.max(...ups));
  if (k === 1 && R[1][1] > UPRIGHT) return null;
  const j = k === 0 ? 1 : 0; const yaw = atan2T(-R[2][j], R[0][j]); const c = cosT(yaw), s = sinT(yaw);
  const M = [0, 1, 2].map((r) => [0, 1, 2].map((col) => (r === 0 ? c * R[0][col] - s * R[2][col] : r === 2 ? s * R[0][col] + c * R[2][col] : R[1][col])));
  const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  for (const cx of [min[0], max[0]]) for (const cy of [min[1], max[1]]) for (const cz of [min[2], max[2]])
    for (let r = 0; r < 3; r++) { const v = M[r][0] * cx + M[r][1] * cy + M[r][2] * cz; if (v < lo[r]) lo[r] = v; if (v > hi[r]) hi[r] = v; }
  return { yaw, min: lo, max: hi };
}
