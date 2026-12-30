import { THREE } from './core.js';
import { MOVER } from '../../shared/mover.js';
import { bus } from './base.js';
import { MeshBVH, estimateMemoryInBytes } from 'three-mesh-bvh';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { gridAccumulator, decideSupportClass, validTopGrid } from '../../shared/support-class.js';
import { BODY_AVOID_R, occupiedEntry } from '../../shared/spawn.js';

const UP = new THREE.Vector3(0, 1, 0);
export const colliders = new Map();

const HIP = 0.95;

const NON_SOLID = Object.freeze({ nonSolid: true });
/** Walk `obj` and its owned descendants (skipping non-part child entities, `collision: false` subtrees, and gizmos). */
function walkOwned(obj, fn) {
  const walk = (o) => {
    if (o !== obj && o.userData?.entityId != null && o.userData.part !== true) return;
    if (o.userData?.collision === false || o.userData?.isGizmo) return;
    fn(o);
    for (const k of o.children ?? []) walk(k);
  };
  walk(obj);
}
/** A thing's triangles as one tree, in its own frame; `skip(material)`: meshes to leave out. */
function buildExact(obj, skip = null) {
  obj.updateMatrixWorld(true);
  const inv = new THREE.Matrix4().copy(obj.matrixWorld).invert();
  const geoms = [];
  let meshes = 0;
  walkOwned(obj, (o) => {
    if (!o.isMesh || !o.geometry?.attributes?.position) return;
    meshes++;
    if (skip?.(o.material)) return;
    const relative = new THREE.Matrix4().multiplyMatrices(inv, o.matrixWorld);
    const instance = new THREE.Matrix4(), transform = new THREE.Matrix4();
    for (let i = 0; i < (o.isInstancedMesh ? o.count : 1); i++) {
      transform.copy(relative);
      if (o.isInstancedMesh) { o.getMatrixAt(i, instance); transform.multiply(instance); }
      const g = o.geometry.index ? o.geometry.toNonIndexed() : o.geometry.clone();
      g.applyMatrix4(transform);
      if (transform.determinant() < 0) {
        const p = g.getAttribute('position');
        for (let t = 0; t + 2 < p.count; t += 3) { const x = p.getX(t + 1), y = p.getY(t + 1), z = p.getZ(t + 1); p.setXYZ(t + 1, p.getX(t + 2), p.getY(t + 2), p.getZ(t + 2)); p.setXYZ(t + 2, x, y, z); }
      }
      const clean = new THREE.BufferGeometry();
      clean.setAttribute('position', g.getAttribute('position'));
      geoms.push(clean);
    }
  });
  if (!geoms.length) return meshes ? NON_SOLID : null;
  return { bvh: new MeshBVH(mergeGeometries(geoms, false)) };
}

const libCache = new Map();

/** CPU bytes and refcounts per cached lib (the debug surface). */
export const colliderCacheStats = () => {
  const libs = [];
  let bytes = 0;
  for (const [lib, c] of libCache) {
    let b = 0;
    if (c.exact) { try { b = estimateMemoryInBytes(c.exact.bvh); } catch { } }
    bytes += b;
    libs.push({ lib, refs: c.refs, exact: !!c.exact, lie: c.lie ?? null, bytes: b });
  }
  return { libs, bytes };
};

const _lbInv = new THREE.Matrix4();
const _lbRel = new THREE.Matrix4();
const _lbBox = new THREE.Box3();
function localBox(obj) {
  obj.updateMatrixWorld(true);
  _lbInv.copy(obj.matrixWorld).invert();
  const box = new THREE.Box3();
  walkOwned(obj, (o) => {
    const g = o.geometry;
    if (!g) return;
    if (g.boundingBox === null) g.computeBoundingBox();
    if (!g.boundingBox || g.boundingBox.isEmpty()) return;
    _lbRel.multiplyMatrices(_lbInv, o.matrixWorld);
    const instance = new THREE.Matrix4(), transform = new THREE.Matrix4();
    for (let i = 0; i < (o.isInstancedMesh ? o.count : 1); i++) {
      transform.copy(_lbRel);
      if (o.isInstancedMesh) { o.getMatrixAt(i, instance); transform.multiply(instance); }
      _lbBox.copy(g.boundingBox).applyMatrix4(transform); box.union(_lbBox);
    }
  });
  return box;
}

const CELL = 8;
const buckets = new Map();
// A landscape mesh can span kilometres. Index it once, not in millions of cells; the exact BVH still answers the
// narrow-phase walking/camera query. A query yields them with its first cell, so each one
// is tested once per query.
const oversized = new Set();
function* cellIds(x, z, includeOversized) {
  if (includeOversized) yield* oversized;
  const ids = buckets.get(`${x},${z}`);
  if (ids) yield* ids;
}
const cellKey = (x, z) => `${Math.floor(x / CELL)},${Math.floor(z / CELL)}`;

const _place = new THREE.Matrix4(), _quat = new THREE.Quaternion(), _foot = new THREE.Box3();
/** Where a collider's thing is, as one matrix; a structure's box has only its position, turn and scale. */
function matrixOf(o) {
  if (o.isObject3D) { o.updateWorldMatrix(true, false); return o.matrixWorld; }
  return _place.compose(o.position, o.quaternion ?? _quat.setFromAxisAngle(UP, o.rotation?.y ?? 0), o.scale);
}
function bucketAdd(id, entry) {
  const { obj } = entry; const { box, pos, scale } = frameOf(entry);
  const s = Math.abs(scale?.x) || 1;
  const foot = _foot.copy(entry.box).applyMatrix4(matrixOf(obj));   // its real one: a wall may be stretched along one side
  const r = Math.max(
    pos.x - foot.min.x, foot.max.x - pos.x, pos.z - foot.min.z, foot.max.z - pos.z, s * Math.max(
    Math.abs(box.min.x), Math.abs(box.max.x),
    Math.abs(box.min.z), Math.abs(box.max.z)),
  );
  entry.cells = [];
  const x0 = Math.floor((pos.x - r) / CELL), x1 = Math.floor((pos.x + r) / CELL);
  const z0 = Math.floor((pos.z - r) / CELL), z1 = Math.floor((pos.z + r) / CELL);
  // A footprint that isn't finite (misread scale, corrupt bbox) is refused: keep the process. Same bucketRemove contract
  // as a normal entry (no cells). A finite one over 4,096 cells (about 512 m a side) is a landscape: it never enters the
  // loop below, so it can't fill memory with cells; it is filed once in `oversized` (one Set entry, no cells). Refusing
  // it left a kilometre-wide island with no collider at all: walked through, fallen through.
  const spanX = x1 - x0 + 1, spanZ = z1 - z0 + 1;
  if (!Number.isFinite(spanX) || !Number.isFinite(spanZ)) {
    console.error(`[colliders] bucketAdd ${id} abstained — footprint not finite (r=${r}m s=${s})`);
    return false;
  }
  if (spanX * spanZ > 4096) { oversized.add(id); return true; }
  for (let cx = x0; cx <= x1; cx++) {
    for (let cz = z0; cz <= z1; cz++) {
      const k = `${cx},${cz}`;
      if (!buckets.has(k)) buckets.set(k, new Set());
      buckets.get(k).add(id);
      entry.cells.push(k);
    }
  }
  return true;
}
function bucketRemove(id, entry) {
  oversized.delete(id);
  for (const k of entry?.cells ?? []) {
    const s = buckets.get(k);
    if (s) { s.delete(id); if (!s.size) buckets.delete(k); }
  }
}

const _fray = new THREE.Ray();
function hasFloor(bvh, box, s) {
  const midY = (box.min.y + box.max.y) / 2;
  const w = box.max.x - box.min.x, d = box.max.z - box.min.z;
  let hits = 0, n = 0;
  for (let i = 0; i < 4; i++) {
    for (let j = 0; j < 4; j++) {
      _fray.origin.set(box.min.x + w * (0.2 + 0.2 * i), midY, box.min.z + d * (0.2 + 0.2 * j));
      _fray.direction.set(0, -1, 0);
      n++;
      const hit = bvh.raycastFirst(_fray, THREE.DoubleSide);
      if (!hit) continue;
      const ny = hit.face?.normal?.y;
      if (ny == null || Math.abs(ny) > 0.5) hits++;
    }
  }
  return hits / n >= 0.35;
}

export function topLie(obj, box) {
  const w = box.max.x - box.min.x, d = box.max.z - box.min.z;
  const acc = gridAccumulator(box.min.x, box.min.z, w, d);
  if (!acc) return 0;
  obj.updateMatrixWorld(true);
  const inv = new THREE.Matrix4().copy(obj.matrixWorld).invert();
  const rel = new THREE.Matrix4();
  const v = new THREE.Vector3();
  walkOwned(obj, (o) => {
    if (!o.isMesh || !o.geometry?.attributes?.position) return;
    const pos = o.geometry.attributes.position;
    rel.multiplyMatrices(inv, o.matrixWorld);
    for (let i = 0; i < pos.count; i++) {
      v.fromBufferAttribute(pos, i).applyMatrix4(rel);
      acc.add(v.x, v.y, v.z);
    }
  });
  return acc.finish(box.max.y).lie;
}

function decide(entry, s, fresh = false) {
  const { box, pref } = entry;
  const w = (box.max.x - box.min.x) * s, d = (box.max.z - box.min.z) * s;
  const h = (box.max.y - box.min.y) * s;
  const { roomScale } = decideSupportClass({ w, d, h });
  const { floorShaped } = decideSupportClass({ w, d, h });
  const shared = entry.cacheKey ? libCache.get(entry.cacheKey) : null;
  if (floorShaped && entry.lie == null) {
    if (shared && shared.lie != null) entry.lie = shared.lie;
    else {
      entry.lie = topLie(entry.obj, box);
      if (shared && fresh) shared.lie = entry.lie;
    }
  }
  const uneven = floorShaped
    && decideSupportClass({ w, d, h, lie: (entry.lie ?? 0) * s }).uneven;
  const exact = pref === 'exact' ? true : pref === 'box' ? false : (roomScale || uneven);
  if (exact && !entry.exact) {
    if (shared?.exact) entry.exact = shared.exact;
    else {
      const built = buildExact(entry.obj);
      if (built === NON_SOLID) { if (shared && fresh) shared.exact = built; }
      else if (built) {
        built.interior = hasFloor(built.bvh, box, s);
        if (shared && fresh) shared.exact = built;
      }
      entry.exact = built;
    }
  }
  entry.nonSolid = exact && entry.exact === NON_SOLID;
  if (!exact || entry.nonSolid) entry.exact = null;
  entry.pillar = !entry.exact && (box.max.y - box.min.y) * s > 2.4;
  entry.interior = entry.exact ? entry.exact.interior : false;
}

/** `lib` opts in to the per-lib shared derivations, only for a pristine clone (see the lib-cache header; models.js's
 *  promote tail and mcpl/physics.ts pass it). `localFrame` computes the box root-local at any current transform; every
 *  product caller passes it, and the setFromObject default is for test fits at identity. */
export function fitCollider(id, obj, { collide, scale = 1, lib = null, localFrame = false } = {}) {
  const box = localFrame ? localBox(obj) : new THREE.Box3().setFromObject(obj);
  if (box.isEmpty()) return;
  removeCollider(id);
  const entry = { obj, box, pref: collide, pillar: false, exact: null, cells: [],
    camGhost: !!obj.userData?.noCamCollide, cacheKey: lib };
  if (lib) {
    const c = libCache.get(lib) ?? { refs: 0 };
    c.refs++;
    libCache.set(lib, c);
  }
  const mounted = !!(obj.isObject3D && obj.parent && !obj.parent.isScene);
  decide(entry, mounted ? (Math.abs(frameOf(entry).scale?.x) || 1) : (Math.abs(scale) || 1), Boolean(lib));
  if (entry.nonSolid) {
    if (lib) { const c = libCache.get(lib); if (c && --c.refs <= 0) libCache.delete(lib); }
    return;
  }
  colliders.set(id, entry);
  if (!suspended.has(id)) bucketAdd(id, entry);
}

/** Register a support collider from data rather than a loaded mesh: the headless door for a model an agent process
 *  could not decode (mcpl/physics.ts registerMeshSupport). Turns one of the server's /geom bboxes or floor decks into
 *  the entry shape resolveColliders walks. Not decide(): its probes raycast real meshes; a data box is always pref
 *  'box'. `min`/`max` are the entity's local frame, like fitCollider's box. */
export function fitSupportBox(id, min, max, { position, yaw = 0, scale = 1 } = {}) {
  const box = new THREE.Box3(
    new THREE.Vector3(min[0], min[1], min[2]),
    new THREE.Vector3(max[0], max[1], max[2]),
  );
  if (box.isEmpty()) return;
  const obj = {
    position: new THREE.Vector3(position[0], position[1], position[2]),
    rotation: { y: yaw },
    scale: new THREE.Vector3(scale, scale, scale),
  };
  const entry = { obj, box, pref: 'box', exact: null, interior: false, cells: [] };
  entry.pillar = (box.max.y - box.min.y) * scale > 2.4;
  bucketRemove(id, colliders.get(id));
  colliders.set(id, entry);
  bucketAdd(id, entry);
}

/** Register heightfield support from a served topGrid: the headless door for floor-shaped assets whose box top is a
 *  known lie (sibling of fitSupportBox). The grid is the same 24×24 max-y probe decide() uses to detect the lie, so
 *  here it is the floor. Cells are model-local; support only (a blanket has no walls). Returns false (registering
 *  nothing) for any payload validTopGrid refuses. */
export function fitSupportGrid(id, topGrid, { position, yaw = 0, scale = 1 } = {}) {
  if (!validTopGrid(topGrid)) return false;
  if (![position].every((v) => Array.isArray(v) && v.length === 3 && v.every(Number.isFinite))
      || !Number.isFinite(yaw) || !Number.isFinite(scale) || !(scale > 0)) return false;
  const [minX, minZ] = topGrid.minXZ, [w, d] = topGrid.sizeXZ;
  let lo = Infinity, hi = -Infinity;
  for (const c of topGrid.cells) if (c !== null) { if (c < lo) lo = c; if (c > hi) hi = c; }
  const box = new THREE.Box3(
    new THREE.Vector3(minX, lo, minZ),
    new THREE.Vector3(minX + w, hi, minZ + d),
  );
  const obj = {
    position: new THREE.Vector3(position[0], position[1], position[2]),
    rotation: { y: yaw },
    scale: new THREE.Vector3(scale, scale, scale),
  };
  const entry = { obj, box, pref: 'box', exact: null, interior: false, pillar: false, cells: [],
    grid: { n: topGrid.n, minX, minZ, w, d, tops: topGrid.cells } };
  bucketRemove(id, colliders.get(id));
  colliders.set(id, entry);
  bucketAdd(id, entry);
  return true;
}

const structureIds = new Map();

/** Register a building's boxes. `boxes` are grid-local metres (the entity's own frame, like every other collider's
 *  box); the entity transform composes at query time. Each box is its own entry so the spatial hash keeps doing real
 *  work. `solid: false` (collision off for bodies) registers the grass mask alone. */
export function fitStructureBoxes(ownerId, boxes, { position, yaw = 0, scale = 1, q = null, scale3 = null, solid = true } = {}) {
  removeStructureBoxes(ownerId);
  if (!Array.isArray(boxes) || !boxes.length) return 0;
  if (!Array.isArray(position) || position.length !== 3 || !position.every(Number.isFinite)) return 0;
  if (!Number.isFinite(yaw) || !Number.isFinite(scale) || scale === 0) return 0;
  const s3 = Array.isArray(scale3) && scale3.length === 3 && scale3.every((x) => Number.isFinite(x) && x !== 0) ? scale3 : [scale, scale, scale];
  const quat = Array.isArray(q) && q.length === 4 && q.every(Number.isFinite) && Math.hypot(...q) > 1e-6 ? new THREE.Quaternion(...q).normalize() : null;
  const obj = {
    position: new THREE.Vector3(position[0], position[1], position[2]),
    rotation: quat ? new THREE.Euler().setFromQuaternion(quat) : { y: yaw },
    ...(quat ? { quaternion: quat } : {}),
    scale: new THREE.Vector3(1, 1, 1),
  };
  const ids = [];
  let lo = null, hi = null;
  for (const b of boxes) {
    if (![b?.x0, b?.y0, b?.z0, b?.x1, b?.y1, b?.z1].every(Number.isFinite)) continue;
    const [x0, x1, y0, y1, z0, z1] = [b.x0 * s3[0], b.x1 * s3[0], b.y0 * s3[1], b.y1 * s3[1], b.z0 * s3[2], b.z1 * s3[2]];
    const box = new THREE.Box3(
      new THREE.Vector3(Math.min(x0, x1), Math.min(y0, y1), Math.min(z0, z1)),
      new THREE.Vector3(Math.max(x0, x1), Math.max(y0, y1), Math.max(z0, z1)),
    );
    if (box.isEmpty()) continue;
    lo = lo ? lo.min(box.min) : box.min.clone();
    hi = hi ? hi.max(box.max) : box.max.clone();
    if (!solid) continue;
    const id = `${ownerId}#s${ids.length}`;
    const kind = b.kind ?? 'wall';
    const entry = { obj, box, pref: 'box', exact: null, interior: false, pillar: false,
      support: kind === 'floor', cells: [], structOwner: ownerId, structKind: kind };
    colliders.set(id, entry);
    bucketAdd(id, entry);
    ids.push(id);
  }
  if (lo && hi) {
    const id = `${ownerId}#mask`;
    const entry = { obj, box: new THREE.Box3(lo, hi), pref: 'box', exact: null,
      interior: true, mask: true, pillar: false, cells: [], structOwner: ownerId };
    colliders.set(id, entry);
    bucketAdd(id, entry);
    ids.push(id);
  }
  structureIds.set(ownerId, ids);
  return ids.length;
}

/** Drop every box a building registered. Idempotent: the realizer calls it on retire and at the head of every re-fit. */
export function removeStructureBoxes(ownerId) {
  const ids = structureIds.get(ownerId);
  if (!ids) return;
  for (const id of ids) removeCollider(id);
  structureIds.delete(ownerId);
}

/** The synthetic ids a building currently owns. */
export const structureBoxIds = (ownerId) => structureIds.get(ownerId) ?? [];

function reindexMountedChildren(obj) {
  if (!obj?.isObject3D) return;
  const walk = (o) => {
    for (const c of o.children) {
      const cid = c.userData?.entityId;
      if (cid != null && c.userData.part !== true) {
        if (colliders.has(cid)) reindexCollider(cid);
        else walk(c);
        continue;
      }
      walk(c);
    }
  };
  walk(obj);
}

/** Call after an in-world rescale: re-decides exact-vs-box against the new size (a dollhouse scaled to a building
 *  becomes walkable-inside) and re-buckets with the scaled footprint. */
export function refitCollider(id) {
  const e = colliders.get(id);
  if (!e) return;
  bucketRemove(id, e);
  decide(e, Math.abs(frameOf(e).scale?.x) || 1);
  if (!suspended.has(id)) bucketAdd(id, e);
  reindexMountedChildren(e.obj);
}
bus.on('realized', ({ id, phase }) => { removeCollider(id); if (phase === 'retire') suspended.delete(id); });
export function removeCollider(id) {
  const e = colliders.get(id);
  if (e) {
    bucketRemove(id, e);
    if (e.cacheKey) {
      const c = libCache.get(e.cacheKey);
      if (c && --c.refs <= 0) libCache.delete(e.cacheKey);
    }
  }
  colliders.delete(id);
}
/** A thing in a hand or in the air (hand-actions.js) isn't where its collider was: take it out of the walking world's grid
 *  while it is (on = true), and put it back where it is now (on = false). The entry itself is kept. The suspension is the
 *  id's, not the entry's: a thing grabbed before its model is realized has no entry yet, and the fit that comes later
 *  (or a re-fit, or a tier swap) leaves it out of the grid until the release. */
const suspended = new Set();
export function suspendCollider(id, on) {
  const e = colliders.get(id);
  if (on) { if (suspended.has(id)) return; suspended.add(id); if (e) { bucketRemove(id, e); e.cells = []; } return; }
  if (!suspended.delete(id) || !e) return;
  bucketAdd(id, e);
}
export const isSuspended = (id) => suspended.has(id);
/** Call after moving an entity so its bucket registration (and any mounted non-part children's) follows it. */
export function reindexCollider(id) {
  const e = colliders.get(id);
  if (!e) return;
  if (!suspended.has(id)) {
    bucketRemove(id, e);
    bucketAdd(id, e);
  }
  reindexMountedChildren(e.obj);
}

/** Where a thing visibly is: the collider box's world-space centre (an entity's origin is wherever its GLB author
 *  left it). Same composition as the walking/camera queries. Null with no collider. */
const _ecV = new THREE.Vector3();
export function entityWorldCenter(id, out = new THREE.Vector3()) {
  const c = colliders.get(id);
  const obj = c?.obj;
  if (!c?.box || !obj) return null;
  const F = frameOf(c); const sc = F.scale ?? _ecV.set(1, 1, 1);
  out.copy(F.box.min).add(F.box.max).multiplyScalar(0.5)
    .multiply(_ecV.set(sc.x || 1, sc.y || 1, sc.z || 1))
    .applyAxisAngle(UP, F.yaw)
    .add(F.pos);
  return out;
}

let activeScope = null;
export function setColliderScope(s) { activeScope = s ?? null; }
export const colliderScope = () => activeScope;
const inScope = (e) => activeScope === null || e.scope == null || e.scope === activeScope;

function* cellsNear(x, z) {
  const cx = Math.floor(x / CELL), cz = Math.floor(z / CELL);
  for (let i = -1; i <= 1; i++) {
    for (let j = -1; j <= 1; j++) {
      const s = cellIds(cx + i, cz + j, i === -1 && j === -1);
      for (const id of s) {
        const e = colliders.get(id);
        if (e && inScope(e)) yield e;
      }
    }
  }
}

/** Variable-radius neighbourhood, [id, entry] pairs; the 3×3 cellsNear caps at ~8 m. Dedupes straddlers.
 *  Not reentrant: the dedupe Set is shared, so never start a second nearColliders iteration inside a loop over one. */
const _seen = new Set();
export function* nearColliders(x, z, r = CELL) {
  const x0 = Math.floor((x - r) / CELL), x1 = Math.floor((x + r) / CELL);
  const z0 = Math.floor((z - r) / CELL), z1 = Math.floor((z + r) / CELL);
  _seen.clear();
  for (let cx = x0; cx <= x1; cx++) {
    for (let cz = z0; cz <= z1; cz++) {
      const s = cellIds(cx, cz, cx === x0 && cz === z0);
      for (const id of s) {
        if (_seen.has(id)) continue;
        _seen.add(id);
        const e = colliders.get(id);
        if (e && inScope(e)) yield [id, e];
      }
    }
  }
}

const _rsO = new THREE.Vector3();
const _rsD = new THREE.Vector3();
const _rsRay = new THREE.Ray();
const _rsPost = new THREE.Box3();
const _rsSeen = new Set();

function slabT(o, d, box, far) {
  let t0 = 0, t1 = far;
  for (const ax of ['x', 'y', 'z']) {
    const dv = d[ax];
    if (Math.abs(dv) < 1e-9) {
      if (o[ax] < box.min[ax] || o[ax] > box.max[ax]) return null;
      continue;
    }
    let a = (box.min[ax] - o[ax]) / dv;
    let b = (box.max[ax] - o[ax]) / dv;
    if (a > b) { const t = a; a = b; b = t; }
    if (a > t0) t0 = a;
    if (b < t1) t1 = b;
    if (t0 > t1) return null;
  }
  return t0;
}

/** Nearest blocking distance along origin+dir, within `far`; null = clear.
 *  camGhost entries (gizmos, placeholders) never block. */
export function raySegment(origin, dir, far, ignoreId = null) {
  let bestT = Infinity;
  const ex = origin.x + dir.x * far, ez = origin.z + dir.z * far;
  const x0 = Math.floor(Math.min(origin.x, ex) / CELL) - 1;
  const x1 = Math.floor(Math.max(origin.x, ex) / CELL) + 1;
  const z0 = Math.floor(Math.min(origin.z, ez) / CELL) - 1;
  const z1 = Math.floor(Math.max(origin.z, ez) / CELL) + 1;
  _rsSeen.clear();
  for (let cx = x0; cx <= x1; cx++) {
    for (let cz = z0; cz <= z1; cz++) {
      const set = cellIds(cx, cz, cx === x0 && cz === z0);
      for (const id of set) {
        if (id === ignoreId || _rsSeen.has(id)) continue;
        _rsSeen.add(id);
        const e = colliders.get(id);
        if (!e || e.camGhost || e.mask || !e.box || !inScope(e)) continue;
        const F = frameOf(e); const yaw = F.yaw;
        const s = Math.abs(F.scale?.x) || 1;
        _rsO.copy(origin).sub(F.pos);
        _rsD.copy(dir);
        if (yaw) { _rsO.applyAxisAngle(UP, -yaw); _rsD.applyAxisAngle(UP, -yaw); }
        _rsO.divideScalar(s);
        const lfar = Math.min(far, bestT) / s;
        if (F.exact?.bvh) {
          _rsRay.origin.copy(_rsO);
          _rsRay.direction.copy(_rsD);
          const hit = F.exact.bvh.raycastFirst(_rsRay, THREE.DoubleSide);
          if (hit && hit.distance <= lfar) bestT = hit.distance * s;
          continue;
        }
        let box = F.box;
        if (F.pillar) {
          const mx = (F.box.min.x + F.box.max.x) / 2, mz = (F.box.min.z + F.box.max.z) / 2;
          _rsPost.min.set(mx - 0.25, F.box.min.y, mz - 0.25);
          _rsPost.max.set(mx + 0.25, F.box.max.y, mz + 0.25);
          box = _rsPost;
        }
        const t = slabT(_rsO, _rsD, box, lfar);
        if (t !== null) bestT = t * s;
      }
    }
  }
  return bestT === Infinity ? null : bestT;
}

/** The cells a line on the ground passes through, in order. */
function* cellsAlong(ax, az, bx, bz) {
  let x = Math.floor(ax / CELL), z = Math.floor(az / CELL), n = Math.abs(Math.floor(bx / CELL) - x) + Math.abs(Math.floor(bz / CELL) - z);
  const dx = bx - ax, dz = bz - az, sx = Math.sign(dx), sz = Math.sign(dz), stepX = CELL / Math.abs(dx), stepZ = CELL / Math.abs(dz);
  let tx = sx ? ((x + (sx > 0)) * CELL - ax) / dx : Infinity, tz = sz ? ((z + (sz > 0)) * CELL - az) / dz : Infinity;
  for (yield [x, z]; n > 0; n--) { if (tx < tz) { x += sx; tx += stepX; } else { z += sz; tz += stepZ; } yield [x, z]; }
}
const SIGHT_TRIS = 20_000;   // building the tree of a bigger model would be felt as a hitch
const seeThrough = (m) => [].concat(m ?? []).every((x) => x.transparent && x.depthWrite === false);
/** What stops the eye in a thing: its own triangles, as a tree built the first time and shared by the copies of one model; glass
 *  left out. Null for a model too big to do that for: its box stands for it. */
function sightOf(e) {
  if (e.sight !== undefined) return e.sight;
  const shared = e.cacheKey ? libCache.get(e.cacheKey) : null;
  if (shared?.sight !== undefined) return (e.sight = shared.sight);
  let tris = 0, glass = false;
  walkOwned(e.obj, (o) => { if (!o.isMesh) return; const g = o.geometry; tris += ((g.index ?? g.attributes.position)?.count ?? 0) / 3 * (o.isInstancedMesh ? o.count : 1); glass ||= seeThrough(o.material); });
  e.sight = e.exact && (!glass || tris > SIGHT_TRIS) ? e.exact : tris > SIGHT_TRIS ? null : buildExact(e.obj, seeThrough);
  if (shared) shared.sight = e.sight;
  return e.sight;
}
const _sA = new THREE.Vector3(), _sB = new THREE.Vector3(), _sInv = new THREE.Matrix4();
/** Does something solid that is drawn stand between two points? Unlike the camera's test (raySegment) this counts a builder's
 *  blocks and round tall thin things, asks a model where the camera makes do with its box (somebody in a chair is inside it), and
 *  sees through glass. Each thing is asked in its own frame, so it may be stretched or turned any way. */
export function sightBlocked(from, to) {
  _rsSeen.clear();
  let first = true;
  for (const [cx, cz] of cellsAlong(from.x, from.z, to.x, to.z)) {
    for (const id of cellIds(cx, cz, first)) {
      if (_rsSeen.has(id)) continue;
      _rsSeen.add(id);
      const e = colliders.get(id), o = e?.obj;
      if (!e || e.mask || !e.box || o.visible === false || !inScope(e)) continue;
      _sInv.copy(matrixOf(o)).invert(); _sA.copy(from).applyMatrix4(_sInv); _sB.copy(to).applyMatrix4(_sInv);
      const far = _rsD.subVectors(_sB, _sA).length();
      if (slabT(_sA, _rsD.divideScalar(far || 1), e.box, far) === null) continue;
      const S = o.isObject3D ? sightOf(e) : null;   // a structure's wall is its box
      if (S ? S.bvh?.raycastFirst(_rsRay.set(_sA, _rsD), THREE.DoubleSide, 0, far) : !(o.isObject3D && (e.box.containsPoint(_sA) || e.box.containsPoint(_sB)))) return true;
    }
    first = false;
  }
  return false;
}

const _brO = new THREE.Vector3(), _brRay = new THREE.Ray(), _brPost = new THREE.Box3();
/** A body standing at (x, y, z), `tall` high, as /unstuck reads it (shared/unstuck.js colliderProbes). → {inside, room}.
 *  inside: its feet are within a box (a box is solid all through). A mesh is never solid around them: a closed shell is
 *  a boulder or a one-shell room alike, and only the walker's own test says a body there is held. A support grid has no
 *  inside. room: a body could land here. Nothing over the feet within `tall` (a grid by the cell they stand in, never
 *  its box), and on an exact mesh the face under them is a front face (three-mesh-bvh's DoubleSide raycast answers
 *  either side at the same distance, so the normal tells), so nothing lands on an underside from within. */
export function bodyRoom(x, y, z, tall) {
  let inside = false, room = true;
  const feet = y + 0.05, head = tall - 0.05;
  for (const [, e] of nearColliders(x, z, 0.5)) {
    if (!e.box || e.mask || e.camGhost) continue;
    const F = frameOf(e), s = Math.abs(F.scale?.x) || 1, h = head / s;
    _brO.set(x - F.pos.x, feet - F.pos.y, z - F.pos.z);
    if (F.yaw) _brO.applyAxisAngle(UP, -F.yaw);
    _brO.divideScalar(s);
    if (F.grid) {
      const g = F.grid, gx = Math.floor(((_brO.x - g.minX) / g.w) * g.n), gz = Math.floor(((_brO.z - g.minZ) / g.d) * g.n);
      const top = gx >= 0 && gx < g.n && gz >= 0 && gz < g.n ? g.tops[gz * g.n + gx] : null;
      if (top !== null && top > _brO.y && top - _brO.y < h) room = false;
      continue;
    }
    if (F.exact?.bvh) {
      _brRay.origin.copy(_brO); _brRay.direction.set(0, -1, 0);
      const under = F.exact.bvh.raycastFirst(_brRay, THREE.DoubleSide);
      if (under?.face && under.face.normal.y < 0) room = false;
      _brRay.direction.set(0, 1, 0);
      const above = F.exact.bvh.raycastFirst(_brRay, THREE.DoubleSide);
      if (above && above.distance < h) room = false;
      continue;
    }
    let box = F.box;
    if (F.pillar) {
      const mx = (box.min.x + box.max.x) / 2, mz = (box.min.z + box.max.z) / 2;
      _brPost.min.set(mx - 0.25, box.min.y, mz - 0.25); _brPost.max.set(mx + 0.25, box.max.y, mz + 0.25); box = _brPost;
    }
    if (box.containsPoint(_brO)) { inside = true; continue; }
    if (_brO.x >= box.min.x && _brO.x <= box.max.x && _brO.z >= box.min.z && _brO.z <= box.max.z && box.min.y > _brO.y && box.min.y - _brO.y < h) room = false;
  }
  return { inside, room };
}

const LEDGE_OVER = 0.03;
let blockedTop = null;
export const lastBlockedTop = () => blockedTop;
const touched = new Set();
/** The collider entries the last resolveColliders call pushed against or stood on (read right after the call). */
export const lastContacts = () => touched;

const _local = new THREE.Vector3();
const _push = new THREE.Vector3();
const _exits = [
  { d: 0, x: 1, z: 0 }, { d: 0, x: -1, z: 0 },
  { d: 0, x: 0, z: 1 }, { d: 0, x: 0, z: -1 },
];

const _ray = new THREE.Ray();
const _hip = new THREE.Vector3();
const _cp = {};

const UPRIGHT = Math.cos(10 * Math.PI / 180);
const _fm = new THREE.Matrix4(), _fy = new THREE.Matrix4();
const _fq = new THREE.Quaternion();
export function frameOf(e) {
  const o = e.obj;
  const f = (e._f ??= { yaw: 0, box: e.box, exact: e.exact, pillar: e.pillar, grid: e.grid,
    pos: o.position, scale: o.scale ?? { x: 1, y: 1, z: 1 }, qx: NaN, qy: NaN, qz: NaN, qw: NaN });
  const mounted = !!(o.isObject3D && o.parent && !o.parent.isScene);
  let q = o.quaternion;
  if (mounted) {
    o.updateWorldMatrix(true, false);
    const p = (f._p ??= new THREE.Vector3()), s = (f._s ??= new THREE.Vector3());
    o.matrixWorld.decompose(p, _fq, s);
    f.pos = p;
    f.scale = s;
    q = _fq;
  } else {
    f.pos = o.position;
    f.scale = o.scale ?? { x: 1, y: 1, z: 1 };
    const r = o.rotation;
    if (!r || (!r.x && !r.z) || !q) { f.yaw = r?.y ?? 0; f.box = e.box; f.exact = e.exact; f.pillar = e.pillar; f.grid = e.grid; f.qx = NaN; return f; }
  }
  if (q.x === f.qx && q.y === f.qy && q.z === f.qz && q.w === f.qw && f.src === e.box && f.ex === e.exact && f.pi === e.pillar && f.gr === e.grid) return f;
  const te = _fm.makeRotationFromQuaternion(q).elements;
  const ups = [te[1], te[5], te[9]].map(Math.abs); const k = ups.indexOf(Math.max(...ups)); const j = k === 0 ? 1 : 0;
  f.yaw = Math.atan2(-te[4 * j + 2], te[4 * j]);
  const standing = k === 1 && te[5] > UPRIGHT;
  if (standing) { f.box = e.box; f.exact = e.exact; f.pillar = e.pillar; f.grid = e.grid; }
  else { f.box = e.box.clone().applyMatrix4(_fy.makeRotationY(-f.yaw).multiply(_fm)); f.exact = null; f.pillar = false; f.grid = null; }
  f.qx = q.x; f.qy = q.y; f.qz = q.z; f.qw = q.w; f.src = e.box; f.ex = e.exact; f.pi = e.pillar; f.gr = e.grid;
  return f;
}

/** Push `pos` out of anything solid and return the ground height under it. Mutates pos.x/pos.z, never pos.y. `r` is
 *  a horizontal radius (a vertical cylinder). `terrainAt` supplies the base ground. `tall` is how far the body extends
 *  above pos.y (MOVER.body.height, 1.7 m, for a standing avatar, ~cm for a ragdoll joint): it decides what you pass under and scales the
 *  step-up and wall-probe heights. `climbs`: may this body mantle what blocks it (sets lastBlockedTop)? Defaults to
 *  a full-height body; the walking avatar passes true explicitly, so a smaller chosen size keeps its mantle while a
 *  ragdoll joint never climbs. `head`: how high a box is met, the top of the body unless a look at one band of it says. */
export function resolveColliders(pos, terrainAt, r = MOVER.body.radius, tall = MOVER.body.height, climbs = tall >= MOVER.body.height, head = pos.y + tall) {
  blockedTop = null; touched.clear();
  let ground = terrainAt(pos.x, pos.z);
  const step = (climbs ? MOVER.body.step * Math.max(1, tall / MOVER.body.height) : Math.min(MOVER.body.step, tall * 0.3)) + 0.002;   // (a compressed model's points are rounded, by a millimetre or so; small avatars keep 0.4 m for standard stairs)
  const boxStep = climbs ? step : 0.08;
  // a surface with no sides can't stop anybody, so one too high to step onto lifts the body where a wall would hold it
  const sideless = climbs ? MOVER.body.clear * (tall / MOVER.body.height) : step;
  const probeY = Math.min(HIP, tall * 0.5);
  const spanY = Math.max(r, tall * 0.26);
  for (const e0 of cellsNear(pos.x, pos.z)) {
    const { mask, support } = e0; const { yaw, box, exact, pillar, grid, pos: oPos, scale: oScale } = frameOf(e0);
    if (mask) continue;
    if (support) {
      const ss = Math.abs(oScale?.x) || 1;
      _local.set(pos.x - oPos.x, 0, pos.z - oPos.z)
        .applyAxisAngle(UP, -yaw).divideScalar(ss);
      if (_local.x > box.min.x && _local.x < box.max.x
          && _local.z > box.min.z && _local.z < box.max.z) {
        const topY = oPos.y + box.max.y * ss;
        if (topY <= pos.y + sideless && topY > ground) { ground = topY; touched.add(e0); }
      }
      continue;
    }
    if (grid) {
      const gs = Math.abs(oScale?.x) || 1;
      _local.set(pos.x - oPos.x, 0, pos.z - oPos.z)
        .applyAxisAngle(UP, -yaw).divideScalar(gs);
      const gx = Math.floor(((_local.x - grid.minX) / grid.w) * grid.n);
      const gz = Math.floor(((_local.z - grid.minZ) / grid.d) * grid.n);
      if (gx >= 0 && gx < grid.n && gz >= 0 && gz < grid.n) {
        const top = grid.tops[gz * grid.n + gx];
        if (top !== null) {
          const gy = oPos.y + top * gs;
          if (gy <= pos.y + sideless && gy > ground) { ground = gy; touched.add(e0); }
        }
      }
      continue;
    }
    if (exact) {
      const s = Math.abs(oScale?.x) || 1;
      _local.set(pos.x - oPos.x, 0, pos.z - oPos.z)
        .applyAxisAngle(UP, -yaw).divideScalar(s);
      const localY = (pos.y - oPos.y) / s;
      _ray.origin.set(_local.x, localY + step / s, _local.z);
      _ray.direction.set(0, -1, 0);
      const hit = exact.bvh.raycastFirst(_ray, THREE.DoubleSide);
      if (hit) {
        const gy = oPos.y + hit.point.y * s;
        if (gy <= pos.y + step && gy > ground) { ground = gy; touched.add(e0); }
      }
      _hip.set(_local.x, localY + probeY / s, _local.z);
      const res = exact.bvh.closestPointToPoint(_hip, _cp);
      if (res) {
        const dx = (_hip.x - res.point.x) * s, dz = (_hip.z - res.point.z) * s;
        const dy = Math.abs(_hip.y - res.point.y) * s;
        const dh = Math.hypot(dx, dz);
        if (dh < r && dy < spanY && dh > 1e-6) {
          _push.set(dx / dh, 0, dz / dh).applyAxisAngle(UP, yaw)
            .multiplyScalar(r - dh);
          pos.x += _push.x; pos.z += _push.z; touched.add(e0); continue;
        }
      }
      if (!climbs) continue;
      // a ledge just over a step is under the hip's probe: its own, close in, so the next tread but one of a stair isn't it
      _hip.y = localY + (step + LEDGE_OVER) / s;
      const ledge = exact.bvh.closestPointToPoint(_hip, _cp, 0, r / s);
      const dx = ledge ? (_hip.x - ledge.point.x) * s : 0, dz = ledge ? (_hip.z - ledge.point.z) * s : 0, dh = Math.hypot(dx, dz);
      if (ledge && dh < r / 2 && dh > 1e-6 && (ledge.point.y - localY) * s > step) {
        _push.set(dx / dh, 0, dz / dh).applyAxisAngle(UP, yaw).multiplyScalar(r / 2 - dh);
        pos.x += _push.x; pos.z += _push.z; touched.add(e0);
      }
      continue;
    }
    const bs = Math.abs(oScale?.x) || 1;
    _local.set(pos.x - oPos.x, 0, pos.z - oPos.z)
      .applyAxisAngle(UP, -yaw).divideScalar(bs);
    const br = r / bs;
    let minX = box.min.x, maxX = box.max.x, minZ = box.min.z, maxZ = box.max.z;
    if (pillar) {
      const cx = (minX + maxX) / 2, cz = (minZ + maxZ) / 2;
      minX = cx - 0.25; maxX = cx + 0.25; minZ = cz - 0.25; maxZ = cz + 0.25;
    }
    if (_local.x < minX - br || _local.x > maxX + br || _local.z < minZ - br || _local.z > maxZ + br) continue;
    const topY = oPos.y + box.max.y * bs;
    const bottomY = oPos.y + box.min.y * bs;
    if (head <= bottomY) continue;
    if (pos.y >= topY - boxStep) {
      if (_local.x > minX && _local.x < maxX && _local.z > minZ && _local.z < maxZ) {
        ground = Math.max(ground, topY); touched.add(e0);
      }
      continue;
    }
    _exits[0].d = (maxX + br) - _local.x;
    _exits[1].d = _local.x - (minX - br);
    _exits[2].d = (maxZ + br) - _local.z;
    _exits[3].d = _local.z - (minZ - br);
    let best = _exits[0];
    for (let i = 1; i < 4; i++) if (_exits[i].d < best.d) best = _exits[i];
    if (bottomY > ground + 0.05
        && (pos.y + tall) - bottomY <= Math.max(0.05, tall * 0.08)) continue;
    _push.set(best.x, 0, best.z).applyAxisAngle(UP, yaw).multiplyScalar(best.d * bs);
    pos.x += _push.x; pos.z += _push.z; touched.add(e0);
    if (!pillar && climbs) blockedTop = topY;
  }
  return ground;
}

/** Nearest sittable surface to a point: a horizontal top at chair-ish height within `range`. DESIGN.md's geometry affordances:
 *  no authoring, the geometry is the affordance. Returns {y, x, z, yaw, id} or null.
 *  When `occupied` positions are passed, skips occupied single seats and picks a free lateral slot on wide benches. */
export function findSeat(pos, range = 1.2, skip = null, occupied = null) {
  const spotTaken = (x, y, z) => {
    if (!occupied?.length) return false;
    for (const raw of occupied) {
      const o = occupiedEntry(raw);
      if (!o) continue;
      // Only count bodies actually seated near the seat top (<= 0.2 m vertically) so someone standing on the floor
      // next to a chair (rise 0.25–0.85 m) never prevents sitting in it.
      if (Math.abs(o.y - y) <= 0.2 && Math.hypot(o.x - x, o.z - z) < o.r) return true;
    }
    return false;
  };
  let best = null;
  for (const [id, e0] of nearColliders(pos.x, pos.z, range)) {
    const { mask } = e0; const { yaw, box, exact, pillar, grid, pos: oPos, scale: oScale } = frameOf(e0);
    if (mask || skip?.(e0)) continue;
    if (pillar || exact) continue;
    if (grid) continue;
    const sc = Math.abs(oScale?.x) || 1;
    const topY = oPos.y + box.max.y * sc;
    const rise = topY - pos.y;
    if (rise < 0.25 || rise > 0.85) continue;
    const midX = (box.min.x + box.max.x) / 2 * sc, midZ = (box.min.z + box.max.z) / 2 * sc;
    _local.set(midX, 0, midZ).applyAxisAngle(UP, yaw);
    const cx = oPos.x + _local.x, cz = oPos.z + _local.z;
    if (!spotTaken(cx, topY, cz)) {
      const d = Math.hypot(cx - pos.x, cz - pos.z);
      if (d <= range && (!best || d < best.d)) best = { d, id, x: cx, z: cz, y: topY, yaw };
      continue;
    }
    const sizeX = (box.max.x - box.min.x) * sc, sizeZ = (box.max.z - box.min.z) * sc;
    const alongX = sizeX >= sizeZ, longLen = Math.max(sizeX, sizeZ);
    const usable = longLen - 0.44;
    if (longLen < 1.1 || usable < BODY_AVOID_R) continue;
    const count = Math.max(2, Math.round(usable / 0.7) + 1);
    for (let i = 0; i < count; i++) {
      const off = -usable / 2 + (usable * i) / (count - 1);
      _local.set(alongX ? midX + off : midX, 0, alongX ? midZ : midZ + off).applyAxisAngle(UP, yaw);
      const sx = oPos.x + _local.x, sz = oPos.z + _local.z;
      if (spotTaken(sx, topY, sz)) continue;
      const d = Math.hypot(sx - pos.x, sz - pos.z);
      if (d <= range && (!best || d < best.d)) best = { d, id, x: sx, z: sz, y: topY, yaw };
    }
  }
  return best;
}

/** Highest surface directly under a point: what a dropped object lands on ("put the mug on the table"). */
export function surfaceUnder(x, z, terrainAt, maxY = Infinity, skipId = null) {
  let y = terrainAt(x, z);
  let onto = null;
  for (const [id, e0] of nearColliders(x, z, 0.5)) {
    const { mask } = e0; const { yaw, box, exact, pillar, pos: oPos, scale: oScale } = frameOf(e0);
    if (pillar || mask || id === skipId) continue;
    if (exact) {
      const s = Math.abs(oScale?.x) || 1;
      _local.set(x - oPos.x, 0, z - oPos.z)
        .applyAxisAngle(UP, -yaw).divideScalar(s);
      const fromY = (Math.min(maxY, oPos.y + box.max.y * s) - oPos.y) / s;
      // Start 1 world cm above maxY so a face at maxY is hit at any scale.
      _ray.origin.set(_local.x, fromY + 0.01 / s, _local.z);
      _ray.direction.set(0, -1, 0);
      // One raycast returns every face down the column; take the highest at or below maxY.
      for (const hit of exact.bvh.raycast(_ray, THREE.DoubleSide)) {
        const topY = oPos.y + hit.point.y * s;
        if (topY > y && topY <= maxY) { y = topY; onto = id; }
      }
      continue;
    }
    const sc2 = Math.abs(oScale?.x) || 1;
    _local.set(x - oPos.x, 0, z - oPos.z).applyAxisAngle(UP, -yaw).divideScalar(sc2);
    if (_local.x < box.min.x || _local.x > box.max.x || _local.z < box.min.z || _local.z > box.max.z) continue;
    const topY = oPos.y + box.max.y * sc2;
    if (topY > y && topY <= maxY) { y = topY; onto = id; }
  }
  return { y, onto };
}

export function clearColliders() {
  colliders.clear();
  suspended.clear();
  buckets.clear();
  oversized.clear();
  libCache.clear();
}
