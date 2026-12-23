// The blob that meets the ground, projected as Godot's Decal is but drawn as a dark overlay after lighting, where Godot's mixes into
// the albedo before it (so here it also darkens speculars: fine for a contact cue) (doc/classes/Decal.xml; its shading at servers/rendering/renderer_rd/
// shaders/forward_clustered/scene_forward_clustered.glsl:1491-1503, read at 4.5-stable): a box over the ground under the
// body, the texture projected down -Y onto what lies inside it, faded per fragment by
//   fade = pow(1 - |y|, y > 0 ? upper_fade : lower_fade) * smoothstep(normal_fade, 1, dot(n, up) * 0.5 + 0.5)
// where y is the surface point's height across the box (-1..1). Godot's Decal is centred on its node, and its fade assumes
// the surface sits near that centre: ours is centred on the ground under the feet and reaches DECAL.up above it and
// DECAL.down below (each half measured over its own extent), so a table top beside a body, or a ceiling downstairs, is
// outside the box, and the ground itself gets the full strength. The cull mask: bodies never receive it.
//
// The surfaces it lands on are a patch of the receivers' own triangles, clipped by three's DecalGeometry
// (examples/jsm/geometries/DecalGeometry.js) to a box DECAL.slack wider than the decal, and reused until the body leaves
// it: the projection itself (where the texture sits, how big, the fades) is uniforms, so walking, jumping and growing
// need no rebuild. Triangles that can only fade to zero (facing away: n.y <= 0 at normal_fade 0.5) are left out.
// Terrain is read straight from its height grid. Past DECAL.triCap triangles the caller shows the flat sprite and
// groundDecalStats counts it.
import { THREE, ground as coreGround } from '../core.js';
import { texture, positionWorld, normalWorld, uniform, float, vec3, smoothstep, pow, abs, clamp, step, select } from 'three/tsl';
import { DecalGeometry } from 'three/addons/geometries/DecalGeometry.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { nearColliders } from '../colliders.js';
import { getTerrainMesh } from '../terrain.js';
import { RENDER_LAYER_BODY } from '../render/casters.js';

export const DECAL = Object.freeze({ up: 0.3, down: 0.8, upperFade: 0.3, lowerFade: 0.3, normalFade: 0.5,
  slack: 0.5, regroundY: 0.1, triCap: 600, rebuildsPerFrame: 3, cell: 1 });
const stats = { builds: 0, fallbacks: 0, deferred: 0, trianglesLast: 0, msLast: 0 };
export const groundDecalStats = () => ({ ...stats });

// at most DECAL.rebuildsPerFrame patch builds per frame across every body; the rest keep their patch a frame longer
let budgetFrame = -1, budgetUsed = 0;
export function takeRebuild(frame) {
  if (frame !== budgetFrame) { budgetFrame = frame; budgetUsed = 0; }
  if (budgetUsed >= DECAL.rebuildsPerFrame) { stats.deferred++; return false; }
  budgetUsed++; return true;
}

const grids = new WeakMap();
const _a = new THREE.Vector3(), _b = new THREE.Vector3(), _c = new THREE.Vector3(), _n = new THREE.Vector3(), _e = new THREE.Vector3();
/** A receiver's triangles bucketed by world XZ cell; rebuilt when its geometry or world matrix changes. */
function gridOf(mesh) {
  const g = mesh.geometry, pos = g?.attributes?.position;
  if (!pos) return null;
  const key = receiverKey(mesh);
  const had = grids.get(mesh);
  if (had?.key === key) return had;
  const idx = g.index, n = idx ? idx.count / 3 : pos.count / 3, C = DECAL.cell, cells = new Map();
  const world = new Float32Array(n * 9), mw = mesh.matrixWorld;
  for (let t = 0; t < n; t++) {
    const i0 = idx ? idx.getX(3 * t) : 3 * t, i1 = idx ? idx.getX(3 * t + 1) : 3 * t + 1, i2 = idx ? idx.getX(3 * t + 2) : 3 * t + 2;
    _a.fromBufferAttribute(pos, i0).applyMatrix4(mw); _b.fromBufferAttribute(pos, i1).applyMatrix4(mw); _c.fromBufferAttribute(pos, i2).applyMatrix4(mw);
    world.set([_a.x, _a.y, _a.z, _b.x, _b.y, _b.z, _c.x, _c.y, _c.z], 9 * t);
    const x0 = Math.floor(Math.min(_a.x, _b.x, _c.x) / C), x1 = Math.floor(Math.max(_a.x, _b.x, _c.x) / C);
    const z0 = Math.floor(Math.min(_a.z, _b.z, _c.z) / C), z1 = Math.floor(Math.max(_a.z, _b.z, _c.z) / C);
    for (let x = x0; x <= x1; x++) for (let z = z0; z <= z1; z++) { const k = `${x},${z}`; (cells.get(k) ?? cells.set(k, []).get(k)).push(t); }
  }
  const out = { key, cells, world };
  grids.set(mesh, out);
  return out;
}

/** What a receiver is now: its geometry, its geometry's version, and where it stands. A moved or sculpted receiver is a
 *  different key, so a body standing still over it rebuilds. */
export function receiverKey(mesh) {
  mesh.updateWorldMatrix(true, false);
  const e = mesh.matrixWorld.elements;
  return `${mesh.uuid}:${mesh.geometry?.attributes?.position?.version ?? 0}:${e.map((v) => v.toFixed(3)).join(',')}`;
}

/** The terrain's own grid (PlaneGeometry(size, size, n, n) rotated flat, as makeTerrain builds it): the triangles over
 *  the box read straight from its vertex rows, never a walk of the whole field. false if `mesh` is not such a grid. */
function heightfieldTris(mesh, x0, x1, z0, z1, out) {
  const p = mesh.geometry?.parameters, pos = mesh.geometry?.attributes?.position;
  if (!p || !pos || !(p.widthSegments > 0) || p.widthSegments !== p.heightSegments || pos.count !== (p.widthSegments + 1) ** 2) return false;
  const n = p.widthSegments, mw = mesh.matrixWorld;
  _a.fromBufferAttribute(pos, 0).applyMatrix4(mw); _b.fromBufferAttribute(pos, 1).applyMatrix4(mw); _c.fromBufferAttribute(pos, n + 1).applyMatrix4(mw);
  const ox = _a.x, oz = _a.z, dx = _b.x - _a.x, dz = _c.z - _a.z;
  if (!(Math.abs(dx) > 1e-9) || !(Math.abs(dz) > 1e-9) || Math.abs(_b.z - _a.z) > 1e-6 || Math.abs(_c.x - _a.x) > 1e-6) return false;
  const iA = Math.floor((x0 - ox) / dx), iB = Math.floor((x1 - ox) / dx), jA = Math.floor((z0 - oz) / dz), jB = Math.floor((z1 - oz) / dz);
  const lo = (v) => Math.max(0, Math.min(n - 1, v));
  const at = (i, j) => _e.fromBufferAttribute(pos, j * (n + 1) + i).applyMatrix4(mw).toArray();
  for (let j = lo(Math.min(jA, jB)); j <= lo(Math.max(jA, jB)); j++) {
    for (let i = lo(Math.min(iA, iB)); i <= lo(Math.max(iA, iB)); i++) {
      // PlaneGeometry's two triangles per cell over a = (i, j), b = (i, j + 1), c = (i + 1, j + 1), d = (i + 1, j)
      const a = at(i, j), b = at(i, j + 1), c = at(i + 1, j + 1), d = at(i + 1, j);
      out.push(...a, ...b, ...d, ...b, ...c, ...d);
    }
  }
  return true;
}

/** The meshes a decal at (x, z) may land on: the terrain (or the bare world's ground disc) and the placed things the
 *  walker's colliders find there. Bodies never receive it (Godot's decal cull mask), nor an editor's overlay on a thing. */
export function receiversAt(x, z, r) {
  const out = new Set();
  const terrain = getTerrainMesh();
  const base = terrain ?? (coreGround?.visible !== false ? coreGround : null);
  base?.traverse?.((o) => { if (o.isMesh && !o.isSkinnedMesh) out.add(o); });
  for (const [, e] of nearColliders(x, z, r + 0.5)) {
    const obj = e.obj;
    if (!obj?.isObject3D || obj.userData?.isBody) continue;
    obj.traverse((o) => { if (o.isMesh && !o.isSkinnedMesh && o.visible !== false && !o.userData?.isBody && !o.userData?.isGizmo && ((o.userData?.renderLayers ?? 1) & RENDER_LAYER_BODY) === 0) out.add(o); });
  }
  return [...out];
}

const _down = new THREE.Euler(-Math.PI / 2, 0, 0);
/** The surface patch (world space) a decal over the ground at (x, gy, z) may land on while the body stays within
 *  DECAL.slack of (x, z) and DECAL.regroundY of gy: every receiver triangle in that box that faces up, clipped to it.
 *  null when more than DECAL.triCap triangles are in the box (the caller falls back to the flat sprite). */
export function buildGroundPatch(x, gy, z, half, receivers = receiversAt(x, z, half + DECAL.slack)) {
  const t0 = performance.now(), C = DECAL.cell, H = half + DECAL.slack;
  const top = gy + DECAL.up + DECAL.regroundY, bot = gy - DECAL.down - DECAL.regroundY;
  const parts = [];
  let tris = 0;
  const terrain = getTerrainMesh(), flats = new Set();
  for (const mesh of receivers) {
    mesh.updateWorldMatrix(true, false);
    const world = [];
    let isTerrain = false, flat = null; for (let o = mesh; o; o = o.parent) { if (o === terrain) isTerrain = true; if (o.userData?.flatGround) flat = o; }
    if (flat) {   // the default ground (core.js): an endless plane at its height, drawn round the eye, so two triangles over the box
      if (flats.has(flat)) continue; flats.add(flat);
      const y = flat.getWorldPosition(_e).y, a = [x - H, y, z - H], b = [x - H, y, z + H], c = [x + H, y, z + H], d = [x + H, y, z - H];
      world.push(...a, ...b, ...d, ...b, ...c, ...d);
    } else if (!(isTerrain && heightfieldTris(mesh, x - H, x + H, z - H, z + H, world))) {
      const g = gridOf(mesh);
      if (!g) continue;
      const seen = new Set();
      for (let cx = Math.floor((x - H) / C); cx <= Math.floor((x + H) / C); cx++) {
        for (let cz = Math.floor((z - H) / C); cz <= Math.floor((z + H) / C); cz++) {
          for (const t of g.cells.get(`${cx},${cz}`) ?? []) { if (seen.has(t)) continue; seen.add(t); for (let k = 0; k < 9; k++) world.push(g.world[9 * t + k]); }
        }
      }
    }
    const keep = [];
    for (let o = 0; o < world.length; o += 9) {
      const w = world;
      const minX = Math.min(w[o], w[o + 3], w[o + 6]), maxX = Math.max(w[o], w[o + 3], w[o + 6]);
      const minY = Math.min(w[o + 1], w[o + 4], w[o + 7]), maxY = Math.max(w[o + 1], w[o + 4], w[o + 7]);
      const minZ = Math.min(w[o + 2], w[o + 5], w[o + 8]), maxZ = Math.max(w[o + 2], w[o + 5], w[o + 8]);
      if (maxX < x - H || minX > x + H || maxZ < z - H || minZ > z + H || maxY < bot || minY > top) continue;
      _a.set(w[o], w[o + 1], w[o + 2]); _b.set(w[o + 3], w[o + 4], w[o + 5]); _c.set(w[o + 6], w[o + 7], w[o + 8]);
      _n.subVectors(_c, _b).cross(_e.subVectors(_a, _b)).normalize();
      if (!(_n.y > 0)) continue;   // facing away: normal fade 0.5 makes it zero everywhere
      for (let k = 0; k < 9; k++) keep.push(w[o + k]);
    }
    tris += keep.length / 9;
    if (tris > DECAL.triCap) { stats.fallbacks++; stats.trianglesLast = tris; stats.msLast = +(performance.now() - t0).toFixed(3); return null; }
    if (!keep.length) continue;
    const sub = new THREE.BufferGeometry();
    sub.setAttribute('position', new THREE.BufferAttribute(new Float32Array(keep), 3));
    sub.computeVertexNormals();
    parts.push(new DecalGeometry(new THREE.Mesh(sub), new THREE.Vector3(x, (top + bot) / 2, z), _down, new THREE.Vector3(2 * H, 2 * H, top - bot)));
    sub.dispose();
  }
  stats.builds++; stats.trianglesLast = tris; stats.msLast = +(performance.now() - t0).toFixed(3);
  const live = parts.filter((p) => p.attributes.position.count > 0);
  for (const p of parts) if (!live.includes(p)) p.dispose();
  const geo = !live.length ? new THREE.BufferGeometry() : live.length === 1 ? live[0] : mergeGeometries(live);
  if (live.length > 1) for (const p of live) p.dispose();
  if (geo.attributes.position) geo.computeBoundingSphere();
  geo.userData.patch = { x, gy, z, half };
  return geo;
}

/** The decal's material: the blob texture projected down from the uniforms `at` (x, ground y, z) and `half`, with
 *  Godot's height and normal fades (see the top of this file), times `opacity`. */
export function groundDecalMaterial(map) {
  const at = uniform(new THREE.Vector3()), half = uniform(0.5), opacity = uniform(1);
  // the box's centre plane is the ground under the feet (Godot's fade assumes the surface sits near the centre): each half
  // is measured over its own extent, DECAL.up above and DECAL.down below, so the fade is 1 on the ground itself
  const uv = positionWorld.xz.sub(at.xz).div(half.mul(2)).add(0.5);
  const inside = step(0, uv.x).mul(step(uv.x, 1)).mul(step(0, uv.y)).mul(step(uv.y, 1));
  const dy = positionWorld.y.sub(at.y);
  const ly = clamp(select(dy.greaterThan(0), dy.div(DECAL.up), dy.div(DECAL.down)), -1, 1);
  const fade = pow(float(1).sub(abs(ly)), select(ly.greaterThan(0), float(DECAL.upperFade), float(DECAL.lowerFade)))
    .mul(smoothstep(DECAL.normalFade, 1, normalWorld.y.mul(0.5).add(0.5)));
  const m = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 });
  m.colorNode = vec3(0, 0, 0);
  m.opacityNode = texture(map, uv).a.mul(fade).mul(inside).mul(opacity);
  m.userData.decal = { at, half, opacity };
  return m;
}
