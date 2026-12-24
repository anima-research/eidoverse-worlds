// decalpatch — the piece of the world's own surfaces a decal lies on: every triangle that faces the projector, cut to its box
// (the maths of realize/decals.js; three's vectors only, so a test runs it without a renderer). The same way the body's ground
// patch is made (avatar/ground-decal.js, three's DecalGeometry), for a box at any angle, with the surfaces' own normals kept, so a
// poster on a round pillar is lit as the pillar is.
import * as THREE from 'three';

export const PATCH = Object.freeze({ triangles: 20000 });
const _v = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()], _n = new THREE.Vector3(), _e = new THREE.Vector3(), _box = new THREE.Box3(), _inv = new THREE.Matrix4(), _nm = new THREE.Matrix3();

/** Cut a polygon (vertices of `W` numbers, the first three its place) to one side of a plane: axis `a`, sign `s`, half-size `h`. */
function cut(poly, W, a, s, h) {
  const out = [];
  for (let i = 0, n = poly.length; i < n; i++) {
    const p = poly[i], q = poly[(i + 1) % n], dp = h - s * p[a], dq = h - s * q[a];
    if (dp >= 0) out.push(p);
    if ((dp >= 0) !== (dq >= 0)) { const t = dp / (dp - dq), m = new Array(W); for (let k = 0; k < W; k++) m[k] = p[k] + (q[k] - p[k]) * t; out.push(m); }
  }
  return out;
}

/** Append to `out` (a flat list, 6 numbers a vertex: place, normal, in the decal's frame) the triangles of `geometry` inside a box of
 *  half-size `half`. `toDecal`: the geometry's frame → the decal's (metres). Faces turned away from the projector (+Y) are left
 *  out. False when the patch has more than PATCH.triangles. */
export function clipInto(out, geometry, toDecal, half) {
  const pos = geometry?.attributes?.position; if (!pos) return true;
  // the box in the geometry's own frame: most triangles of a big mesh are turned away here, on their raw numbers
  _box.min.set(-half.x, -half.y, -half.z); _box.max.copy(half); _box.applyMatrix4(_inv.copy(toDecal).invert());
  if (!geometry.boundingBox) geometry.computeBoundingBox();
  if (!_box.intersectsBox(geometry.boundingBox)) return true;
  const nor = geometry.attributes.normal, idx = geometry.index, { min, max } = _box, flip = toDecal.determinant() < 0;
  const range = geometry.drawRange, end = Math.min(idx ? idx.count : pos.count, range.start + range.count); _nm.getNormalMatrix(toDecal);
  for (let i = range.start; i + 2 < end; i += 3) {
    const a = idx ? idx.getX(i) : i, b = idx ? idx.getX(i + 1) : i + 1, c = idx ? idx.getX(i + 2) : i + 2;
    const ax = pos.getX(a), bx = pos.getX(b), cx = pos.getX(c); if ((ax < min.x && bx < min.x && cx < min.x) || (ax > max.x && bx > max.x && cx > max.x)) continue;
    const ay = pos.getY(a), by = pos.getY(b), cy = pos.getY(c); if ((ay < min.y && by < min.y && cy < min.y) || (ay > max.y && by > max.y && cy > max.y)) continue;
    const az = pos.getZ(a), bz = pos.getZ(b), cz = pos.getZ(c); if ((az < min.z && bz < min.z && cz < min.z) || (az > max.z && bz > max.z && cz > max.z)) continue;
    _v[0].set(ax, ay, az).applyMatrix4(toDecal); _v[1].set(bx, by, bz).applyMatrix4(toDecal); _v[2].set(cx, cy, cz).applyMatrix4(toDecal);
    _n.subVectors(_v[2], _v[1]).cross(_e.subVectors(_v[0], _v[1])).multiplyScalar(flip ? -1 : 1);
    if (!(_n.y > 0)) continue;
    _n.normalize();
    let poly = [a, b, c].map((k, j) => { if (nor) _e.fromBufferAttribute(nor, k).applyMatrix3(_nm).normalize(); else _e.copy(_n); return [_v[j].x, _v[j].y, _v[j].z, _e.x, _e.y, _e.z]; });
    for (let ax3 = 0; ax3 < 3 && poly.length; ax3++) { const h = half.getComponent(ax3); poly = cut(cut(poly, 6, ax3, 1, h), 6, ax3, -1, h); }
    if (flip) poly.reverse();
    for (let k = 1; k + 1 < poly.length; k++) out.push(...poly[0], ...poly[k], ...poly[k + 1]);
    if (out.length > PATCH.triangles * 18) return false;
  }
  return true;
}

/** The patch as geometry in the frame of the thing that holds the decal: `place` takes decal metres there. Its uv is the picture's
 *  (v up); `uv1` is how far a point is from the middle of the box, −1..1, and how squarely it faces the projector. */
export function patchGeometry(flat, half, place) {
  const n = flat.length / 6, P = new Float32Array(n * 3), N = new Float32Array(n * 3), U = new Float32Array(n * 2), Y = new Float32Array(n * 2);
  for (let i = 0; i < n; i++) { const o = i * 6; P.set([flat[o], flat[o + 1], flat[o + 2]], i * 3); N.set([flat[o + 3], flat[o + 4], flat[o + 5]], i * 3);
    U[i * 2] = flat[o] / half.x / 2 + 0.5; U[i * 2 + 1] = 0.5 - flat[o + 2] / half.z / 2; Y[i * 2] = flat[o + 1] / half.y; Y[i * 2 + 1] = flat[o + 4]; }
  const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(P, 3)); g.setAttribute('normal', new THREE.BufferAttribute(N, 3));
  g.setAttribute('uv', new THREE.BufferAttribute(U, 2)); g.setAttribute('uv1', new THREE.BufferAttribute(Y, 2));
  if (n) { g.applyMatrix4(place); g.computeBoundingBox(); g.computeBoundingSphere(); }
  return g;
}
