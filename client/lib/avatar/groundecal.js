// The blob that meets the ground: Godot's Decal (a box projected along -Y onto what lies under it, normal fade 0, a cull
// mask so bodies do not receive it; doc/classes/Decal.xml, tutorials/3d/using_decals) built on three's own
// DecalGeometry (examples/jsm/geometries/DecalGeometry.js). It lies on a slope, a ramp or a stair instead of clipping
// through them (R 12-07). DecalGeometry clips every triangle it is given, so it is given only the receivers' triangles
// whose bounds meet the box (a per-receiver grid of triangles in world XZ, built once), at most DECAL.triCap of them;
// past the cap the caller shows the flat sprite instead (Godot Compatibility's own answer) and groundDecalStats counts it.
import { THREE, ground as coreGround } from '../core.js';
import { DecalGeometry } from 'three/addons/geometries/DecalGeometry.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { nearColliders } from '../colliders.js';
import { getTerrainMesh } from '../terrain.js';

export const DECAL = Object.freeze({ depth: 1.6, triCap: 600, moveEpsilon: 0.05, cell: 1 });
const stats = { builds: 0, fallbacks: 0, trianglesLast: 0, msLast: 0 };
export const groundDecalStats = () => ({ ...stats });

const grids = new WeakMap();
const _a = new THREE.Vector3(), _b = new THREE.Vector3(), _c = new THREE.Vector3();
/** A receiver's triangles bucketed by world XZ cell; rebuilt when its geometry or world matrix changes. */
function gridOf(mesh) {
  const g = mesh.geometry, pos = g?.attributes?.position;
  if (!pos) return null;
  mesh.updateWorldMatrix(true, false);
  const key = `${g.uuid}:${pos.version}:${mesh.matrixWorld.elements.join(',')}`;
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

/** The meshes a decal at (x, z) may land on: the terrain (or the bare world's ground disc) and the placed things the
 *  walker's colliders find there. Bodies never receive it (Godot's decal cull mask: dynamic objects keep theirs). */
export function receiversAt(x, z, r) {
  const out = new Set();
  const terrain = getTerrainMesh();
  const base = terrain ?? (coreGround?.visible !== false ? coreGround : null);
  base?.traverse?.((o) => { if (o.isMesh && !o.isSkinnedMesh) out.add(o); });
  for (const [, e] of nearColliders(x, z, r + 0.5)) {
    const obj = e.obj;
    if (!obj?.isObject3D || obj.userData?.isBody) continue;
    obj.traverse((o) => { if (o.isMesh && !o.isSkinnedMesh && o.visible !== false && !o.userData?.isBody && o.userData?.renderLayers !== 2) out.add(o); });
  }
  return [...out];
}

const _down = new THREE.Euler(-Math.PI / 2, 0, 0);
/** The decal geometry (world space) for a box `2 half` wide centred at (x, y, z), or null when the receivers under it
 *  hold more than DECAL.triCap triangles in the box (the caller falls back to the flat sprite). */
export function buildGroundDecal(x, y, z, half, receivers = receiversAt(x, z, half)) {
  const t0 = performance.now(), C = DECAL.cell, top = y + DECAL.depth / 2, bot = y - DECAL.depth / 2;
  const parts = [];
  let tris = 0;
  for (const mesh of receivers) {
    const g = gridOf(mesh);
    if (!g) continue;
    const seen = new Set(), keep = [];
    for (let cx = Math.floor((x - half) / C); cx <= Math.floor((x + half) / C); cx++) {
      for (let cz = Math.floor((z - half) / C); cz <= Math.floor((z + half) / C); cz++) {
        for (const t of g.cells.get(`${cx},${cz}`) ?? []) {
          if (seen.has(t)) continue; seen.add(t);
          const w = g.world, o = 9 * t;
          const minX = Math.min(w[o], w[o + 3], w[o + 6]), maxX = Math.max(w[o], w[o + 3], w[o + 6]);
          const minY = Math.min(w[o + 1], w[o + 4], w[o + 7]), maxY = Math.max(w[o + 1], w[o + 4], w[o + 7]);
          const minZ = Math.min(w[o + 2], w[o + 5], w[o + 8]), maxZ = Math.max(w[o + 2], w[o + 5], w[o + 8]);
          if (maxX < x - half || minX > x + half || maxZ < z - half || minZ > z + half || maxY < bot || minY > top) continue;
          keep.push(t);
        }
      }
    }
    tris += keep.length;
    if (tris > DECAL.triCap) { stats.fallbacks++; stats.trianglesLast = tris; stats.msLast = +(performance.now() - t0).toFixed(3); return null; }
    if (!keep.length) continue;
    const pos = new Float32Array(keep.length * 9);
    keep.forEach((t, i) => pos.set(g.world.subarray(9 * t, 9 * t + 9), 9 * i));
    const sub = new THREE.BufferGeometry();
    sub.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    sub.computeVertexNormals();
    const target = new THREE.Mesh(sub);   // already in world space: identity matrixWorld
    parts.push(new DecalGeometry(target, new THREE.Vector3(x, y, z), _down, new THREE.Vector3(2 * half, 2 * half, DECAL.depth)));
    sub.dispose();
  }
  stats.builds++; stats.trianglesLast = tris; stats.msLast = +(performance.now() - t0).toFixed(3);
  const live = parts.filter((p) => p.attributes.position.count > 0);
  if (!live.length) { for (const p of parts) p.dispose(); return new THREE.BufferGeometry(); }
  const merged = live.length === 1 ? live[0] : mergeGeometries(live.map((p) => { p.deleteAttribute('normal'); return p; }));
  for (const p of parts) if (p !== merged) p.dispose();
  return merged;
}
