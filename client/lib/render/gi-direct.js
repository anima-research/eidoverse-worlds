// gidirect — the light a lamp throws by itself, worked out on the processor against the still room's triangles: what a static
// lamp (light.bakeMode, Godot's BAKE_STATIC) leaves in a bake so that it need not be drawn live. Rays, not pictures: a lamp
// either sees a point or a wall is between them, so the answer has no noise to clean, and no limit on how many lamps there are.
// Everything is in the gi-volume's own frame, as the stored bake is (shared/gi-bake.js). gi.js adds it to the light probes (for
// people and whatever moves); gi-lightmap.js writes it into a lightmap's texels (for still, flat surfaces).
// The falloff and cone are three r186's own (LightUtils getDistanceAttenuation, SpotLightNode.getSpotAttenuation), as
// light-rig.js and cluster-lights.js draw a live lamp: a lamp looks the same baked or live, but for its highlights.
import { THREE } from '../core.js';
import { MeshBVH } from 'three-mesh-bvh';

/** The most triangles a bake traces against: the largest meshes first, the rest cast no baked shadow (`cut` says how many). */
const MAX_ROOM_TRIANGLES = 1_500_000;
const CLEAR = 0.02;   // m: a ray stops this short of its lamp, and starts this far off its surface
const _a = new THREE.Vector3(), _m = new THREE.Matrix4(), _im = new THREE.Matrix4(), _ray = new THREE.Ray();

/** The still room as rays meet it: `meshes` (static-room.js staticSet's, largest kept) with `toLocal` (world → volume) →
 *  {bvh, owner: Uint32Array (triangle → index in `meshes`), triangles, cut}, or null when there is nothing to hit. */
export function roomTriangles(meshes, toLocal) {
  const trisOf = (x) => { const g = x.geometry, p = g?.attributes?.position; return p ? Math.floor((g.index ? g.index.count : p.count) / 3) * (x.isInstancedMesh ? x.count : 1) : 0; };
  let total = 0, cut = 0; const take = [];
  meshes.forEach((x, i) => { const n = trisOf(x); if (!n) return; if (total + n > MAX_ROOM_TRIANGLES) { cut++; return; } total += n; take.push(i); });
  if (!total) return null;
  const pos = new Float32Array(total * 9), owner = new Uint32Array(total); let t = 0;
  for (const i of take) {
    const x = meshes[i], g = x.geometry, p = g.attributes.position, ix = g.index, n = Math.floor((ix ? ix.count : p.count) / 3);
    for (let k = 0; k < (x.isInstancedMesh ? x.count : 1); k++) {
      _m.multiplyMatrices(toLocal, x.matrixWorld); if (x.isInstancedMesh) { x.getMatrixAt(k, _im); _m.multiply(_im); }
      for (let f = 0; f < n; f++, t++) { owner[t] = i; for (let c = 0; c < 3; c++) { _a.fromBufferAttribute(p, ix ? ix.getX(f * 3 + c) : f * 3 + c).applyMatrix4(_m); pos[t * 9 + c * 3] = _a.x; pos[t * 9 + c * 3 + 1] = _a.y; pos[t * 9 + c * 3 + 2] = _a.z; } }
    }
  }
  const geo = new THREE.BufferGeometry(); geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  return { bvh: new MeshBVH(geo, { indirect: true }), owner, triangles: total, cut, positions: pos };
}

/** Lamps as a bake reads them: static-room.js's lights ({pos, color, intensity, range, decay, spot, dir, obj}) → in the volume's
 *  frame, colour × intensity in three's working space. `ownOf(L)`: the indices of the meshes that are the lamp's own thing (its
 *  shade and bulb never shadow it). */
export function lampsIn(lights, toLocal, ownOf = () => null) {
  return lights.map((L) => {
    const c = new THREE.Color(L.color), k = Number.isFinite(L.intensity) ? L.intensity : 0, pos = L.pos.clone().applyMatrix4(toLocal);
    const dir = L.spot && L.dir ? L.dir.clone().transformDirection(toLocal) : null, angle = L.spot?.angle ?? 0;
    // an oval beam (oval-spot.js): the lamp's right and up, each over its share of the wider side
    const oval = L.oval && L.turn ? [[1, 0, 0], [0, 1, 0]].map((e, k) => new THREE.Vector3(...e).applyQuaternion(L.turn).transformDirection(toLocal).divideScalar(L.oval[k])) : null;
    return { pos, dir, oval, rgb: [c.r * k, c.g * k, c.b * k], range: L.range > 0 ? L.range : 0, decay: L.decay ?? 2, cosOuter: dir ? Math.cos(angle) : -2, cosInner: dir ? Math.cos(Math.min(angle, L.spot.inner ?? 0)) : -1.5, own: ownOf(L) };
  });
}
const smooth = (lo, hi, x) => { if (hi <= lo) return x >= hi ? 1 : 0; const t = Math.min(1, Math.max(0, (x - lo) / (hi - lo))); return t * t * (3 - 2 * t); };
/** How strongly `lamp` lights a point `d` metres off, `cosAxis` the cosine between its axis and the way to the point (× its rgb:
 *  what a surface facing it receives), before any shadow. */
export function reach(lamp, d, cosAxis) {
  if (lamp.range > 0 && d >= lamp.range) return 0;
  const fall = 1 / Math.max(0.01, d ** lamp.decay), win = lamp.range > 0 ? Math.min(1, Math.max(0, 1 - (d / lamp.range) ** 4)) ** 2 : 1;
  return fall * win * (lamp.dir ? smooth(lamp.cosOuter, lamp.cosInner, cosAxis) : 1);
}
/** Does `lamp` see the point `from` (a Vector3)? Nothing of the room in between but the lamp's own thing. */
export function sees(room, lamp, from) {
  if (!room) return true;
  const d = _ray.direction.subVectors(lamp.pos, from).length(); if (d <= 2 * CLEAR) return true;
  _ray.direction.divideScalar(d); _ray.origin.copy(from);
  const hit = room.bvh.raycastFirst(_ray, THREE.DoubleSide, CLEAR, d - CLEAR); if (!hit) return true;
  if (!lamp.own?.has(room.owner[hit.faceIndex])) return false;
  for (const h of room.bvh.raycast(_ray, THREE.DoubleSide, CLEAR, d - CLEAR)) if (!lamp.own.has(room.owner[h.faceIndex])) return false;
  return true;
}
/** The cosine a spot's cone is judged by, for the unit way to the lamp: off its axis, or in an oval beam as its round one would have it. */
function coneCos(lamp, toLamp) {
  const z = -toLamp.dot(lamp.dir); if (!lamp.oval) return z;
  return z / Math.hypot(toLamp.dot(lamp.oval[0]), toLamp.dot(lamp.oval[1]), z);
}
const _to = new THREE.Vector3();
/** What `lamp` gives the point `p` whose surface faces `n` (null: a probe, facing the lamp): the multiplier of its rgb, 0 in
 *  shadow, out of reach, outside its cone or facing away. `toLamp` (a Vector3) is set to the unit way to the lamp. */
export function lit(room, lamp, p, n, toLamp = _to) {
  const d = toLamp.subVectors(lamp.pos, p).length(); if (d < 1e-6) return 0; toLamp.divideScalar(d);
  const facing = n ? toLamp.dot(n) : 1; if (facing <= 0) return 0;
  const e = reach(lamp, d, lamp.dir ? coneCos(lamp, toLamp) : 1) * facing; if (e <= 0) return 0;
  return sees(room, lamp, p) ? e : 0;
}

// ---- light probes ----
const Y = new Float64Array(9);
/** three's L2 basis (SphericalHarmonics3.getBasisAt; LightProbeGrid's bake projects onto the same). */
function basis(x, y, z) {
  Y[0] = 0.282095; Y[1] = 0.488603 * y; Y[2] = 0.488603 * z; Y[3] = 0.488603 * x; Y[4] = 1.092548 * x * y; Y[5] = 1.092548 * y * z;
  Y[6] = 0.315392 * (3 * z * z - 1); Y[7] = 1.092548 * x * z; Y[8] = 0.546274 * (x * x - y * y);
}
/** Where a grid's probe stands in the volume's frame (three's LightProbeGrid.getProbePosition, about the origin). */
export const probeAt = (size, counts, ix, iy, iz, out) => out.set(-size[0] / 2 + ix * size[0] / (counts[0] - 1), -size[1] / 2 + iy * size[1] / (counts[1] - 1), -size[2] / 2 + iz * size[2] / (counts[2] - 1));
/** A probe is read between its neighbours, so it stands for the cell round it, not for one point: a narrow spot between two
 *  probes would otherwise light nobody. Each probe's lamp light is the mean of TAPS³ points spread over its cell, kept inside the box. */
export const TAPS = 2;
const _p = new THREE.Vector3(), _q = new THREE.Vector3(), _d = new THREE.Vector3();
/** Add `lamps`' own light to probe `i` (stored order: x fastest, then y, then z) of `sh` (Float32Array, probes × 27: nine
 *  coefficients of r, g, b): radiance from the lamp's direction, as if the lamp were a bright dot the probe's picture had caught. */
export function addLampsToProbe(sh, i, { size, counts }, lamps, room) {
  const [nx, ny] = counts, ix = i % nx, iy = Math.floor(i / nx) % ny, iz = Math.floor(i / (nx * ny)), cell = size.map((e, k) => e / (counts[k] - 1));
  probeAt(size, counts, ix, iy, iz, _p);
  const o = i * 27, w = 1 / TAPS ** 3, half = size.map((e) => e / 2);
  for (const lamp of lamps) {
    if (lamp.range > 0 && _p.distanceTo(lamp.pos) > lamp.range + Math.hypot(...cell) / 2) continue;
    for (let a = 0; a < TAPS; a++) for (let b = 0; b < TAPS; b++) for (let c = 0; c < TAPS; c++) {
      const off = (t) => (t + 0.5) / TAPS - 0.5, lim = (v, h) => Math.min(h, Math.max(-h, v));
      _q.set(lim(_p.x + off(a) * cell[0], half[0]), lim(_p.y + off(b) * cell[1], half[1]), lim(_p.z + off(c) * cell[2], half[2]));
      const e = lit(room, lamp, _q, null, _d) * w; if (e <= 0) continue;
      basis(_d.x, _d.y, _d.z);
      for (let k = 0; k < 9; k++) { const y = Y[k] * e; sh[o + k * 3] += lamp.rgb[0] * y; sh[o + k * 3 + 1] += lamp.rgb[1] * y; sh[o + k * 3 + 2] += lamp.rgb[2] * y; }
    }
  }
}
export const HALF_MAX = 65504;
/** Stored half floats → numbers, and back (finite: a probe beside a lamp is held at the largest a half float can say). */
export const fromHalf = (u16) => Float32Array.from(u16, (h) => THREE.DataUtils.fromHalfFloat(h));
export const toHalf = (f32) => Uint16Array.from(f32, (v) => THREE.DataUtils.toHalfFloat(Math.min(HALF_MAX, Math.max(-HALF_MAX, Number.isFinite(v) ? v : 0))));
