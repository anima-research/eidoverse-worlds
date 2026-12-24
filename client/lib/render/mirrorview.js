// mirrorview — the camera behind a mirror (the arithmetic of render/mirrors.js; three's maths alone, so a test runs it with no
// renderer). An eye at E sees in the glass what a camera at E's reflection sees through it. That camera is the eye turned over
// in the glass and flipped left to right (so triangles keep their winding); its near plane is the glass itself (Lengyel's
// oblique clip: nothing behind a mirror is in it), and its picture is cut to the part of the glass the eye can see, so a small
// or far mirror costs few pixels and culls most of the world. three's ReflectorNode draws the same view as wide as the screen.
import { Matrix4, Vector3, Vector4 } from 'three';

const FLIP = new Matrix4().makeScale(-1, 1, 1), _reflect = new Matrix4(), _eye = new Matrix4(), _vp = new Matrix4();
const _n = new Vector3(), _a = new Vector3(), _b = new Vector3(), _e = new Vector3(), _plane = new Vector4(), _q = new Vector4();
const NEAR_W = 1e-3;
const lerp4 = (p, q, t) => p.map((v, i) => v + (q[i] - v) * t);

/** Pose `cam` (a camera nobody else moves) for the eye `eye` looking at the glass `corners` (four world points in order round its
 *  edge, anticlockwise seen from the front). `zeroToOne`: the renderer's depth runs 0..1 (WebGPU), else -1..1. `pad`: how much of
 *  the picture's width and height to add at each side. Returns null when the eye sees none of the glass's front, else {w, h}: the
 *  share of the eye's picture, 0..1, the cut covers, `distance` to the glass, and in `lookup` world point → where it is in the
 *  cut picture (clip space). */
export function mirrorView(cam, eye, corners, lookup, { zeroToOne = false, pad = 0 } = {}) {
  _n.copy(_a.subVectors(corners[1], corners[0])).cross(_b.subVectors(corners[3], corners[0])).normalize();
  _eye.copy(eye.matrixWorldInverse).invert(); _e.setFromMatrixPosition(_eye);
  const d = _n.dot(corners[0]), before = _n.dot(_e) - d;
  if (!(before > 1e-3)) return null;   // behind the glass, or in its plane
  const { x, y, z } = _n;
  _reflect.set(1 - 2 * x * x, -2 * x * y, -2 * x * z, 2 * d * x, -2 * x * y, 1 - 2 * y * y, -2 * y * z, 2 * d * y, -2 * x * z, -2 * y * z, 1 - 2 * z * z, 2 * d * z, 0, 0, 0, 1);
  cam.matrixAutoUpdate = cam.matrixWorldAutoUpdate = false;
  cam.matrixWorld.multiplyMatrices(_reflect, _eye).multiply(FLIP); cam.matrix.copy(cam.matrixWorld);
  cam.matrixWorld.decompose(cam.position, cam.quaternion, cam.scale); cam.matrixWorldInverse.copy(cam.matrixWorld).invert();
  cam.near = eye.near; cam.far = eye.far;
  const P = cam.projectionMatrix.copy(eye.projectionMatrix), p = P.elements;
  p[8] = -p[8]; p[12] = -p[12];   // an eye's own lopsided view (a headset's), left to right like the rest

  // where the glass is in that picture: its edge cut at the eye's plane, then its bounds
  _vp.multiplyMatrices(P, cam.matrixWorldInverse);
  const clip = corners.map((c) => { _q.set(c.x, c.y, c.z, 1).applyMatrix4(_vp); return [_q.x, _q.y, _q.w]; });
  let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
  const take = ([cx, cy, w]) => { x0 = Math.min(x0, cx / w); x1 = Math.max(x1, cx / w); y0 = Math.min(y0, cy / w); y1 = Math.max(y1, cy / w); };
  clip.forEach((c, i) => { const next = clip[(i + 1) % 4], here = c[2] >= NEAR_W, there = next[2] >= NEAR_W;
    if (here) take(c); if (here !== there) take(lerp4(c, next, (NEAR_W - c[2]) / (next[2] - c[2]))); });
  x0 = Math.max(-1, x0 - 2 * pad); y0 = Math.max(-1, y0 - 2 * pad); x1 = Math.min(1, x1 + 2 * pad); y1 = Math.min(1, y1 + 2 * pad);
  if (!(x1 > x0 && y1 > y0)) return null;

  // cut to it
  const sx = 2 / (x1 - x0), ox = -(x1 + x0) / (x1 - x0), sy = 2 / (y1 - y0), oy = -(y1 + y0) / (y1 - y0);
  for (let c = 0; c < 16; c += 4) { p[c] = sx * p[c] + ox * p[c + 3]; p[c + 1] = sy * p[c + 1] + oy * p[c + 3]; }
  lookup.multiplyMatrices(P, cam.matrixWorldInverse);

  // the near plane: the glass, in the camera's own frame, facing away from it (Lengyel 2005)
  _a.copy(_n).transformDirection(cam.matrixWorldInverse); _b.copy(corners[0]).applyMatrix4(cam.matrixWorldInverse);
  _plane.set(_a.x, _a.y, _a.z, -_a.dot(_b));
  _q.set((Math.sign(_plane.x) + p[8]) / p[0], (Math.sign(_plane.y) + p[9]) / p[5], -1, (1 + p[10]) / p[14]);
  const k = (zeroToOne ? 1 : 2) / _plane.dot(_q);
  p[2] = _plane.x * k; p[6] = _plane.y * k; p[10] = _plane.z * k + (zeroToOne ? 0 : 1); p[14] = _plane.w * k;
  cam.projectionMatrixInverse.copy(P).invert();

  // the nearest point of the glass, for a parallelogram: along its two edges, held to them
  _a.subVectors(corners[1], corners[0]); _b.subVectors(corners[3], corners[0]); _e.sub(corners[0]);
  const u = Math.min(1, Math.max(0, _e.dot(_a) / _a.lengthSq())), v = Math.min(1, Math.max(0, _e.dot(_b) / _b.lengthSq()));
  return { w: (x1 - x0) / 2, h: (y1 - y0) / 2, distance: _e.addScaledVector(_a, -u).addScaledVector(_b, -v).length() };
}
