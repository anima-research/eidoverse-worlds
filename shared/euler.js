export const ROT_ORDERS = ['XYZ', 'XZY', 'YXZ', 'YZX', 'ZXY', 'ZYX'];
export const QUAT_MODE = 'quat';
export const ROT_MODES = [...ROT_ORDERS, QUAT_MODE];
/** The order a viewer's channels read in: its rotOrder (an editor's live settings; spec/PROTOCOL.md §9.1: Euler channels are a view,
 *  never world state) when valid, else XYZ. */
export const rotOrderOf = (ent) => (ROT_MODES.includes(ent?.rotOrder) ? ent.rotOrder : 'XYZ');

/** Degrees per radian. Humans and agents read and type angles in degrees; the wire and the log keep radians or q
 *  (spec/PROTOCOL.md §9), so this is the one factor every door converts by. */
export const R2D = 180 / Math.PI;
/** An angle in degrees read back into (-180, 180], the range Godot's rotation_degrees and Roblox's Orientation read in:
 *  a quarter turn left is -90, never 270. */
export const wrapDeg = (d) => { const w = ((d % 360) + 360) % 360; return w > 180 ? w - 360 : w; };

const AX = { X: 0, Y: 1, Z: 2 };
const TAU = 2 * Math.PI;
/** The gimbal-lock threshold: cos(middle) below this = locked (≈0.00006° from ±90°). */
export const LOCK_EPS = 1e-6;

function axisQ(i, a) {
  const q = [0, 0, 0, Math.cos(a / 2)];
  q[i] = Math.sin(a / 2);
  return q;
}
function mul(a, b) {
  return [
    a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1],
    a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0],
    a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3],
    a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2],
  ];
}
function norm(q) {
  const n = Math.hypot(q[0], q[1], q[2], q[3]);
  return [q[0] / n, q[1] / n, q[2] / n, q[3] / n];
}
function matOf([x, y, z, w]) {
  return [
    [1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w)],
    [2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w)],
    [2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y)],
  ];
}
const T = (m) => [[m[0][0], m[1][0], m[2][0]], [m[0][1], m[1][1], m[2][1]], [m[0][2], m[1][2], m[2][2]]];
const mm = (a, b) => a.map((r) => [0, 1, 2].map((j) => r[0] * b[0][j] + r[1] * b[1][j] + r[2] * b[2][j]));
function axisMat(i, a) {
  const c = Math.cos(a), s = Math.sin(a);
  const m = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
  const p = (i + 1) % 3, r = (i + 2) % 3;
  m[p][p] = c; m[r][r] = c; m[r][p] = s; m[p][r] = -s;
  return m;
}
const axesOf = (order) => [...order].map((ch) => AX[ch]);
const wrapNear = (a, ref) => a - TAU * Math.round((a - ref) / TAU);

/** The quaternion of an Euler triple [x, y, z] (radians, indexed by AXIS, not
 *  by application order) in `order`: q = q_C ⊗ q_B ⊗ q_A for order "ABC". */
export function qFromEuler(e, order = 'XYZ') {
  const [i, j, k] = axesOf(order);
  return norm(mul(axisQ(k, e[k]), mul(axisQ(j, e[j]), axisQ(i, e[i]))));
}

/** The Euler reading [x, y, z] (radians, indexed by axis) of unit quaternion q
 *  in `order`, nearest `hint` ([x, y, z] or null). See the header for the
 *  branch and gimbal rules. Returns { e, locked }. */
export function eulerFromQ(q, order = 'XYZ', hint = null) {
  const [i, j, k] = axesOf(order);
  const s = (j - i + 3) % 3 === 1 ? 1 : -1;
  const R = matOf(norm(q));
  const cb = Math.hypot(R[k][j], R[k][k]);
  const b0 = Math.atan2(-s * R[k][i], cb);
  const locked = cb < LOCK_EPS;
  const outer = (a, b) => {
    const M = mm(mm(R, T(axisMat(i, a))), T(axisMat(j, b)));
    const p = (k + 1) % 3, r = (k + 2) % 3;
    return Math.atan2(M[r][p], M[p][p]);
  };
  const cands = [];
  if (!locked) {
    const a0 = Math.atan2(s * R[k][j], R[k][k]);
    cands.push([a0, b0], [a0 + Math.PI, Math.PI - b0]);
  } else cands.push([hint ? hint[i] : 0, b0]);
  let best = null, bestD = Infinity;
  for (const [a, b] of cands) {
    const c = outer(a, b);
    const t = [0, 0, 0];
    t[i] = a; t[j] = b; t[k] = c;
    const ref = hint ?? [0, 0, 0];
    for (const ax of [0, 1, 2]) t[ax] = wrapNear(t[ax], ref[ax]);
    if (!hint) { if (!best) best = t; continue; }
    const d = Math.abs(t[0] - ref[0]) + Math.abs(t[1] - ref[1]) + Math.abs(t[2] - ref[2]);
    if (d < bestD - 1e-12) { best = t; bestD = d; }
  }
  return { e: best, locked };
}

/** One channel edit composed into q: read q in `order` (near `hint`), set
 *  axis `ax` (0|1|2) to `value` radians, recompose. Returns { q, e } — e is
 *  the triple that was composed, the viewer's next hint. */
export function setEulerChannel(q, order, hint, ax, value) {
  const { e } = eulerFromQ(q, order, hint);
  const next = [...e];
  next[ax] = value;
  return { q: qFromEuler(next, order), e: next };
}

/** q ≡ −q: the same rotation. */
export function sameRotation(a, b, eps = 1e-9) {
  const d = Math.abs(a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3]);
  return d >= 1 - eps;
}

/** How a person or an agent reads q: [x, y, z] in degrees, XYZ order (the order create's at.rot and an agent's edit
 *  rot.x/y/z use), each in (-180, 180]. An upright q reads as its heading alone, [0, h, 0], as the inspector reads it,
 *  never [180, 180 - h, 180]. A q that isn't four finite numbers with a nonzero norm is identity (PROTOCOL §9.1): [0, 0, 0]. */
export function rotDegOf(q) {
  if (!Array.isArray(q) || q.length !== 4 || !q.every(Number.isFinite) || !Math.hypot(...q)) return [0, 0, 0];
  const upright = Math.abs(q[0]) < 1e-12 && Math.abs(q[2]) < 1e-12;
  const { e } = eulerFromQ(q, 'XYZ', upright ? [0, 2 * Math.atan2(q[1], q[3]), 0] : null);
  return e.map((r) => wrapDeg(r * R2D));
}
