import { THREE, scene, camera } from '../core.js';
import { applyScale, entScale, scale3 } from '../../../shared/scale3.js';
import { isMineHidden, isolatedOut } from '../edit/my-view.js';
import { report, bus } from '../base.js';
import { loadGLB, retainGLB, releaseGLB, evictIdleProtos, lodRecipeReady, gpuPressure,
  lodNegotiable, negotiationReady } from '../assets.js';
import { chooseTier, PRESSURE_AT } from '../render/lod-policy.js';
import { reportSimplified, clearSimplified } from '../ui/graphics-notice.js';
import { settings } from '../settings.js';
import { colliders, fitCollider, removeCollider, reindexCollider, refitCollider } from '../colliders.js';
import { registerCaster, releaseCaster, requestLight, updateRequest, releaseLight } from '../render/light-rig.js';
import { makeLightGizmo, shapeLightGizmo, dropLightGizmo } from '../render/light-gizmo.js';
import { lightOf, colliderOf, isMeshBag } from '../../../shared/components.js';
import { entities, componentMapOf, drawnBagOf, childrenOf, avatarMounts, findPart, isEditHeld } from '../world.js';
import { restChainMatrix } from '../parts.js';
import { compKeys } from '../../../shared/protocol/view.js';
import { encName } from '../../../shared/protocol/names.js';
import { state, onWorldChange } from '../state.js';
import { schedule, cancelOwner } from '../render/scheduler.js';
import { planReconcile, bandForDistance, mountsTouching, collisionOwnedElsewhere, modelOf, offIn, readMesh, meshKeyOf, loadStatus } from './models-field.js';
import { prepareMaterial } from '../render/materials.js';
import { UNDRAWN, holdFarBox } from '../render/far-boxes.js';
import { discardObject } from '../render/discard.js';
import { tracked, reserve, regen, untrack, release } from './lifecycle.js';
import { stillArriving, footprintOf } from '../arrival-near.js';

import { recordComponents } from '../../../shared/protocol/view.js';
import { R_BASE, residencyRadiusFor } from '../../../shared/lod-distance.js';
import { worldPose, ancestors } from '../../../shared/hierarchy.js';
import { MEMBERSHIP, objectInView } from '../../../shared/protocol/objects.js';

const RETRY_AFTER_MS = 30_000;
/** Is this entity's model still on its way here (arrival-near.js stillArriving)?
 *  arrival-hold.js holds a restored body's height while one near it is. A
 *  stand-in counts only while the sweep will or may load it: within its
 *  residency radius, or of a size the geom has yet to give, and not while a
 *  failed load backs off (residencySweep). */
export const modelArriving = (id) => {
  const t = tracked.get(id), ent = state.st?.entities?.[id];
  return stillArriving(t, entities.get(id), {
    tailPending: promoteTail.has(id),
    resident: !!ent && ((!geomLanded && !libGeom.get(ent.model)?.bbox) || entDist(ent) < residencyRadius(ent)),
    backingOff: !!t?.failedAt && Date.now() - t.failedAt <= RETRY_AFTER_MS,
  });
};
/** A placed model's footprint on the ground, from the geom the server sent for
 *  its model, at its world pose as the renderer places it (worldPose: a child's
 *  record is local to its carrier); unbounded until it has (arrival-near.js
 *  footprintOf), and unbounded for a model with a whole-body motion, or on a
 *  carrier with one, which may have carried it anywhere from its folded pose. Read from the fold, which
 *  holds the motion before the model has loaded. */
export const modelFootprint = (id, ent) => {
  const world = state.st?.entities ?? {};
  if ([ent, ...ancestors(world, id).map((k) => world[k])].some((e) => e?.motion && !e.motion.part)) return { x: NaN, z: NaN, r: Infinity };
  return footprintOf(worldPose(world, id), ent?.model ? libGeom.get(ent.model) : null);
};

// Orientation (spec/PROTOCOL.md §9): the fold's q when the thing is more than turned, else its yaw. base carries q
// too, so motion composes on the real tilt instead of snapping a toppled thing upright.
function orientObj(obj, ent) {
  if (Array.isArray(ent?.q) && ent.q.length === 4) obj.quaternion.set(ent.q[0], ent.q[1], ent.q[2], ent.q[3]);
  else obj.rotation.set(0, ent?.yaw ?? 0, 0);
}
const restOf = (obj, ent) => ({
  pos: obj.position.toArray(), yaw: ent?.yaw ?? obj.rotation.y,
  ...(Array.isArray(ent?.q) && ent.q.length === 4 ? { q: [...ent.q] } : {}),
});

const _v = new THREE.Vector3();

const libGeom = new Map();
/** A placed thing's model box in its own frame: the server's measure, or (a model added after you joined, which the
 *  join-time geom never covered) measured here from the loaded meshes. null while nothing has loaded. */
const _ib = new THREE.Matrix4(), _bx = new THREE.Box3(), _mb = new THREE.Box3();
export function boxOf(id) {
  const ent = state.st.entities?.[id]; const known = ent?.model && !hasParts(id) ? libBox(ent.model) : null; if (known) return known;   // with parts, measure them too
  const obj = entities.get(id); if (!obj) return null;
  obj.updateWorldMatrix(true, true); _ib.copy(obj.matrixWorld).invert(); _bx.makeEmpty();
  const walk = (m) => {
    if (m !== obj && m.userData?.entityId != null && m.userData.entityId !== id && m.userData.part !== true) return;   // its parts count (R2), another object riding it doesn't
    if (m.isMesh && m.geometry && !m.userData?.isGizmo) { if (!m.geometry.boundingBox) m.geometry.computeBoundingBox();
      _mb.copy(m.geometry.boundingBox).applyMatrix4(new THREE.Matrix4().multiplyMatrices(_ib, m.matrixWorld)); _bx.union(_mb); }
    for (const k of m.children) walk(k);
  };
  walk(obj);
  return _bx.isEmpty() ? null : [_bx.min.toArray(), _bx.max.toArray()];
}
/** A model's box, {size, center}, as the server measured it; null before it has. */
export const modelSize = (lib) => libGeom.get(lib)?.bbox ?? null;
function libBox(lib) { const b = libGeom.get(lib)?.bbox; if (!b?.size) return null; const c = b.center ?? [0, b.size[1] / 2, 0]; return [[0, 1, 2].map((i) => c[i] - b.size[i] / 2), [0, 1, 2].map((i) => c[i] + b.size[i] / 2)]; }
let geomLanded = false;
let _phGeo = null;

function makePlaceholder(id, ent, g, { visible = entDist(ent) > residencyRadius(ent) } = {}) {
  _phGeo ??= new THREE.BoxGeometry(1, 1, 1);
  const grp = new THREE.Group();
  const mesh = new THREE.Mesh(_phGeo, UNDRAWN);
  mesh.scale.set(Math.max(g.bbox.size?.[0] ?? 0.5, 0.05), Math.max(g.bbox.size?.[1] ?? 0.5, 0.05), Math.max(g.bbox.size?.[2] ?? 0.5, 0.05));
  mesh.position.set(...(g.bbox.center ?? [0, 0, 0]));
  mesh.updateMatrix(); mesh.matrixAutoUpdate = false; mesh.frustumCulled = false;   // never drawn itself, so nothing to work out for it each frame
  mesh.castShadow = mesh.receiveShadow = false;
  mesh.visible = visible;
  mesh.userData.noWet = true;
  mesh.userData.noCloudShadow = true;
  mesh.userData.noMaterialOverride = true;   // boxOfStandIn knows it by what it wears
  grp.add(mesh);
  holdFarBox(mesh);
  grp.userData.entityId = id;
  grp.userData.placeholder = true;
  grp.userData.noCamCollide = true;
  grp.position.set(...(ent.pos ?? [0, 0, 0]));
  orientObj(grp, ent);
  if (ent.scale) applyScale(grp, entScale(ent));
  grp.userData.base = restOf(grp, ent);
  return grp;
}

function maybePlaceholder(id) {
  if (entities.get(id) !== null) return;
  const ent = state.st.entities[id];
  const g = ent?.model ? libGeom.get(ent.model) : null;
  if (!ent || !g?.bbox) return;
  const grp = makePlaceholder(id, ent, g);
  entities.set(id, grp);
  scene.add(grp);
  syncParts(id);
  applyHidden(id);
  syncCompLight(id);
  bus.emit('entity', { id, kind: 'placeholder' });
}

const boxOfStandIn = (grp) => grp.children.find((c) => c.material === UNDRAWN);

const isPlaceholder = (obj) => Boolean(obj?.userData?.placeholder);

function clearReservation(id) {
  const cur = entities.get(id);
  if (cur === null || isPlaceholder(cur)) {
    if (cur) { (cur.parent ?? scene).remove(cur); discardObject(cur); }
    entities.delete(id);
    syncCompLight(id);
  }
}

const sceneChildren = new Map();
const sceneParentOf = new Map();

function indexSceneMount(id, to) {
  const prev = sceneParentOf.get(id) ?? null;
  if (prev === to) return;
  if (prev) {
    const s = sceneChildren.get(prev);
    if (s) { s.delete(id); if (!s.size) sceneChildren.delete(prev); }
  }
  if (to) {
    let s = sceneChildren.get(to);
    if (!s) sceneChildren.set(to, s = new Set());
    s.add(id);
    sceneParentOf.set(id, to);
  } else sceneParentOf.delete(id);
}

function createModel(id, ent) {
  const gen = reserve(id, { kind: 'model', model: ent.model });
  entities.set(id, null);
  maybePlaceholder(id);
  syncCompLight(id);
  if (entities.get(id) === null) bus.emit('materialization', { id });
  if (entDist(ent) > residencyRadius(ent)) return;
  scheduleLoad(id, ent, gen);
}

function scheduleLoad(id, ent, gen, tier = null) {
  const t0 = tracked.get(id);
  if (!t0 || t0.gen !== gen || t0.loading) return;
  t0.phase = 'queued';
  t0.loading = true;
  schedule({
    key: `entity:${id}`, owner: `entity:${id}`,
    priority: () => bandForDistance(camWorld().distanceTo(foldWorldPos(state.st.entities[id], _v))),
    run: async (signal) => {
      if (signal.aborted || tracked.get(id)?.gen !== gen) return;
      t0.phase = 'loading';
      bus.emit('materialization', { id });
      await negotiationReady;
      if (signal.aborted) return;
      const want = tier ?? tierFor(ent, null);
      const obj = await loadGLB(ent.model, { tier: want, beforeCompile: (o) => bus.emit('before-compile', { id, obj: o }) });
      const cur = state.st.entities[id];
      const t = tracked.get(id);
      if (t?.gen === gen) t.loading = false;
      if (signal.aborted || t?.gen !== gen) { discardObject(obj); return; }
      if (!cur || modelOf(cur) !== ent.model) {
        discardObject(obj);
        clearReservation(id);
        if (tracked.get(id)?.gen === gen) untrack(id);
        return;
      }
      delete t.failedAt;
      delete t.error;
      delete t.phase;
      const standing = entities.get(id);
      if (standing && !isPlaceholder(standing) && standing.userData?.lib && !canRetier(id, cur)) {
        resStats.retiersRefused++;
        if (t) t.retierAt = Date.now();
        discardObject(obj);
        return;
      }
      if (standing && !isPlaceholder(standing) && standing.userData?.lib === cur.model
        && (standing.userData.tier ?? 'full') === (obj.userData.tierServed ?? 'full')) {
        standing.userData.tierAsked = obj.userData.tierAsked;
        resStats.retiersKept++;
        discardObject(obj);
        return;
      }
      realizeModel(id, cur, obj);
    },
  }).done.catch((e) => {
    const t = tracked.get(id);
    if (t?.gen !== gen) return;
    t.loading = false;
    delete t.phase;
    if (e?.name === 'AbortError') return;
    t.failedAt = Date.now();
    t.error = 'Could not load this object. Check your connection or try again.';
    const stand = entities.get(id); if (isPlaceholder(stand)) boxOfStandIn(stand).visible = t.inRange === false;
    bus.emit('materialization', { id });
    report(`realize spawn ${id}`, e);
  });
}

function teardownRealized(id, obj, phase) {
  promoteTail.delete(id);
  indexSceneMount(id, null);
  releaseGLB(obj.userData?.glbKey ?? obj.userData?.lib);
  cancelOwner(`entity:${id}`);
  release(id, phase);
  discardObject(obj);
}

/** What rides `id` stands in the scene, where it is now, until execMount hangs it on the object that takes id's place. */
function unhangCargo(id) {
  const cargo = [...(sceneChildren.get(id) ?? [])].filter((k) => entities.get(k)?.userData.mountedTo === id && entities.get(k).parent);
  for (const k of cargo) { const o = entities.get(k); scene.attach(o); delete o.userData.mountRel; }
  return cargo;
}

function realizeModel(id, cur, obj) {
  const stand = entities.get(id);
  let at = null;   // a riding thing's own place in the world: its new object stands there until the tail mounts it
  if (stand && (isPlaceholder(stand) || stand.userData?.lib)) {
    unhangCargo(id);
    if (stand.userData.mountedTo) { stand.updateWorldMatrix(true, false); at = stand.matrixWorld.clone(); indexSceneMount(id, null); }
    if (!isPlaceholder(stand)) teardownRealized(id, stand, 'swap');
    (stand.parent ?? scene).remove(stand);
    if (isPlaceholder(stand)) discardObject(stand);
  }
  retainGLB(obj.userData.glbKey ?? cur.model);
  obj.userData.lib = cur.model;
  obj.userData.tier = obj.userData.tierServed ?? 'full';
  obj.userData.entityId = id;
  const sc = entScale(cur);
  obj.position.set(...(cur.pos ?? [0, 0, 0]));
  orientObj(obj, cur);
  if (sc) applyScale(obj, sc);
  if (at) at.decompose(obj.position, obj.quaternion, obj.scale);
  obj.userData.base = restOf(obj, at ? null : cur);
  entities.set(id, obj);
  scene.add(obj);
  syncParts(id);
  applyHidden(id);
  bus.emit('entity', { id, kind: 'spawn' });
  emitCompBag(id);
  promoteTail.set(id, obj);
}

const promoteTail = new Map();

function shareableLib(id, cur) {
  if (!cur?.model) return null;
  const kids = sceneChildren.get(id);
  if (kids) for (const cid of kids) {
    const cobj = entities.get(cid);
    if (cobj && cobj.parent && cobj.parent !== scene && !cobj.userData.socket) return null;
  }
  if (meshParts.has(id)) return null;
  const bag = recordComponents(cur);
  if (bag) {
    if (bag.motion?.part) return null;
    for (const k in bag) if (k.startsWith('motion:')) return null;
  }
  return cur.model;
}

function runPromoteTail(id, obj) {
  const cur = state.st.entities[id];
  if (!cur) return;
  registerCaster(id, obj);
  if (obj.userData.tier !== 'lod' && !collisionOwnedElsewhere(cur, ownedByRoot(id, obj))) {
    fitCollider(id, obj, {
      collide: colliderOf(cur), scale: cur.scale || 1,
      lib: shareableLib(id, cur), localFrame: true,
    });
    if (colliders.get(id)?.interior) bus.emit('entity', { id, kind: 'collider' });
  }
  for (const mid of mountsTouching(state.st.entities, id, childrenOf)) execMount(mid);
}

/** Realized objects still owing their heavy tail; the governor's loading grace counts these. */
export const promoteTailPending = () => promoteTail.size;
/** What the realizer holds a thing AS ({kind, model?}): the parity probe's word against the fold's; null for an id the realizer never reserved. */
export const realizedAs = (id) => { const t = tracked.get(id); return t ? { kind: t.kind, ...(t.model ? { model: t.model } : {}) } : null; };

/** Drain within ~4 ms, at least one item per frame: the 'promote-tail' system (main.js). */
export function drainPromoteTail() {
  if (!promoteTail.size) return;
  const t0 = performance.now();
  for (const [id, obj] of promoteTail) {
    promoteTail.delete(id);
    if (entities.get(id) !== obj) continue;
    try { runPromoteTail(id, obj); } catch (e) { report(`promote tail ${id}`, e); }
    if (performance.now() - t0 >= 4) break;
  }
}

function createHost(id, ent) {
  reserve(id, { kind: 'host' });
  const g = new THREE.Group();
  g.userData.entityId = id;
  g.userData.noCamCollide = true;
  g.position.set(...(ent.pos ?? [0, 0, 0]));
  orientObj(g, ent);
  if (ent.scale) applyScale(g, entScale(ent));
  g.userData.base = restOf(g, ent);
  entities.set(id, g);
  scene.add(g);
  syncParts(id);
  applyHidden(id);
  bus.emit('entity', { id, kind: 'spawn' });
  emitCompBag(id);
  for (const mid of mountsTouching(state.st.entities, id, childrenOf)) execMount(mid);
}
const create = (id, ent) => (modelOf(ent) ? createModel(id, ent) : createHost(id, ent));

function meshGeometry({ shape, size: [x, y, z] }) {
  const r = x / 2;
  switch (shape) {
    // Godot's SphereMesh defaults (radial_segments 64, rings 32): at 32 × 16 a metal ball's grazing highlight ran along a
    // flat facet strip of the silhouette and glittered as the camera moved
    case 'sphere': return new THREE.SphereGeometry(r, 64, 32).translate(0, r, 0);
    case 'cylinder': return new THREE.CylinderGeometry(r, r, y, 32).translate(0, y / 2, 0);
    case 'capsule': return new THREE.CapsuleGeometry(r, Math.max(0, y - 2 * r), 8, 16).translate(0, y / 2, 0);
    case 'plane': return new THREE.PlaneGeometry(x, z).rotateX(-Math.PI / 2);
    default: return new THREE.BoxGeometry(x, y, z).translate(0, y / 2, 0);
  }
}
let drawWhenMade = (_mesh) => {};
/** What keeps a new part out of the picture until its shaders are made (main.js: render/shader-prewarm.js drawWhenMade). */
export function setPartGate(fn) { drawWhenMade = fn; }
function meshMaterial(shape) {
  const mat = new THREE.MeshStandardNodeMaterial({ color: 0x9a9a9a, roughness: 0.8, metalness: 0, ...(shape === 'plane' ? { side: THREE.DoubleSide } : {}) });
  mat.name = 'surface';
  return mat;
}
const meshParts = new Map();
function dropMeshPart(id) {
  const part = meshParts.get(id); if (!part) return;
  part.parent?.remove(part); part.geometry.dispose();
  for (const mat of new Set([part.material, ...(part.userData.__matOrig ?? []), ...(part.userData.__matClones ?? [])])) mat?.dispose?.();
  meshParts.delete(id);
}
function setMeshShape(part, m) {
  part.geometry.dispose(); part.geometry = meshGeometry(m); part.userData.meshSize = m.size;
  if (part.userData.meshShape !== m.shape) { part.userData.meshShape = m.shape; for (const mat of [part.material, ...(part.userData.__matClones ?? [])]) if (mat) mat.side = m.shape === 'plane' ? THREE.DoubleSide : THREE.FrontSide; }
}
function syncParts(id) {
  const ent = state.st.entities[id], obj = entities.get(id); if (!ent || !obj) return;
  const m = readMesh(ent.mesh), key = meshKeyOf(ent); let part = meshParts.get(id) ?? null, changed = false;
  if (!m && part) { dropMeshPart(id); part = null; changed = true; }
  else if (m && !part) {
    part = new THREE.Mesh(meshGeometry(m), meshMaterial(m.shape));
    part.castShadow = part.receiveShadow = true;
    part.userData = { meshPart: true, meshShape: m.shape, meshSize: m.size, key };
    prepareMaterial(part.material, part);
    meshParts.set(id, part); changed = true; drawWhenMade(part);
  } else if (m && part.userData.key !== key) { setMeshShape(part, m); part.userData.key = key; changed = true; }
  if (part && part.parent !== obj) obj.add(part);
  if (ent.socket && typeof ent.socket === 'object' && !Array.isArray(ent.socket)) obj.userData.socket = true; else delete obj.userData.socket;
  obj.userData.empty = tracked.get(id)?.kind === 'host' && !part;
  syncMarker(id);
  if (changed) partsChanged(id, obj, ent);
}
function partsChanged(id, obj, ent) {
  if (isPlaceholder(obj) || obj.userData.tier === 'lod' || promoteTail.has(id)) return;
  refitThingOf(id);
  if (obj.userData.empty) { fitThing(id); releaseCaster(id); return; }
  if (!collisionOwnedElsewhere(ent, ownedByRoot(id, obj))) fitCollider(id, obj, { collide: colliderOf(ent), scale: ent.scale || 1, localFrame: true });
  registerCaster(id, obj);
  bus.emit('entity', { id, kind: 'place' });
}
// R3: an object collides as itself and its parts (shared/protocol/objects.js), as a Godot body owns the shapes under it:
// its collider is fitted over its subtree, and refitted when a part mounts, leaves or reshapes. An empty with no parts
// has none. userData.part is set at mount and when an object-root comes or goes (rootChanged).
const isPartNow = (id) => objectInView(state.st.entities, String(id)) !== String(id);
export const ownedByRoot = (id, obj) => obj?.userData?.part === true && !state.st.entities[objectInView(state.st.entities, String(id))]?.structure;
const hasParts = (id) => [...(sceneChildren.get(id) ?? [])].some((cid) => entities.get(cid)?.userData?.part === true);
function fitThing(id) {
  const ent = state.st.entities[id], obj = entities.get(id);
  if (!ent || !obj || isPlaceholder(obj) || obj.userData.tier === 'lod' || promoteTail.has(id)) return;
  if (collisionOwnedElsewhere(ent, ownedByRoot(id, obj)) || (obj.userData.empty && !hasParts(id))) { if (colliders.has(id)) removeCollider(id); return; }
  obj.updateMatrixWorld(true);   // its parts as they stand now (a rescale or a move may not have been drawn yet)
  fitCollider(id, obj, { collide: colliderOf(ent), scale: ent.scale || 1, localFrame: true });
  bus.emit('entity', { id, kind: 'place' });
}
/** An object-root came or went on `id`: it and what hangs under it may have joined or left an object. */
function rootChanged(id, n = 0) {
  if (n > 64) return;
  const obj = entities.get(id); if (obj && obj.userData.mountedTo != null) { if (isPartNow(id)) obj.userData.part = true; else delete obj.userData.part; }
  for (const cid of sceneChildren.get(id) ?? []) rootChanged(cid, n + 1);
  fitThing(id);
  if (n === 0) { const up = obj?.userData.mountedTo; if (up != null) refitThingOf(id, up); }
}
/** The one path when a part changes (mounts, leaves, reshapes, rescales, is retired): its object refits. `up` is what
 *  it hangs under (its object is that one's), for a part already gone from the fold. */
function refitThingOf(id, up = null) {
  if (up != null) { fitThing(objectInView(state.st.entities, String(up))); return; }
  const t = objectInView(state.st.entities, id); if (t !== id) fitThing(t);
}

// An Empty is invisible, so in edit mode it wears a small pickable wireframe marker (edit/build.js walks up to
// entityId). Attached only while editing, not hidden: three's raycaster ignores `visible`.
let editing = false;
let _emGeo = null;
let _emMat = null, _emMatPicked = null;
function syncMarker(id) { const g = entities.get(id); if (g && tracked.get(id)?.kind === 'host') setEmptyMarker(g, editing && g.userData.empty === true && !g.userData.pictured && !g.userData.socket && !compLights.has(id)); }
const markerOf = (g) => g?.children.find((c) => c.userData?.emptyMarker);
function setEmptyMarker(g, on) {
  const cur = markerOf(g);
  if (on && !cur) {
    _emGeo ??= new THREE.OctahedronGeometry(0.18);
    _emMat ??= new THREE.MeshBasicNodeMaterial({ color: 0x66ccff, wireframe: true, transparent: true, opacity: 0.9, depthTest: false }); _emMatPicked ??= new THREE.MeshBasicNodeMaterial({ color: 0x8fe8c8, wireframe: true, depthTest: false, transparent: true });
    const m = new THREE.Mesh(_emGeo, _emMat);
    m.userData = { emptyMarker: true, looks: [_emMat, _emMatPicked], perfscopeIgnore: true, noCamCollide: true, noWet: true, noCloudShadow: true };
    m.castShadow = m.receiveShadow = false;
    m.renderOrder = 999;
    g.add(m);
  } else if (!on && cur) { g.remove(cur); discardObject(cur); }
}

const compLights = new Map();

function dropCompLight(id) {
  const cl = compLights.get(id);
  if (!cl) return;
  releaseLight(cl.key);
  if (cl.gizmo) dropLightGizmo(cl.gizmo);
  compLights.delete(id); syncMarker(id);
}


/** The rig request for a light component: on its realized host, or (no host yet) parked at the fold's world pose
 *  (a child's own pos is its parent's frame), with its q for a spot. */
export const lightSpec = (id, ent, L, host) => { const w = host ? null : worldPose(state.st.entities, id); return {
  color: L.color, intensity: L.intensity, range: L.range, decay: L.decay, keep: L.important, shadows: L.shadows === true, dayAware: L.daytime !== 'full', bakeMode: L.bakeMode, size: L.size ?? 0, cookie: L.cookie ?? null,
  spot: L.kind === 'spot' ? { angle: L.angle, inner: L.inner } : null,
  obj: host, scale: !host && ent.model == null && !isMeshBag(ent.mesh) ? scale3(entScale(ent)) : null, pos: host ? null : [...(w?.pos ?? ent.pos ?? [0, 0, 0])], q: host ? null : (w?.q ?? null),
}; };
const resyncParkedUnder = (id) => { for (const lid of compLights.keys()) if (!entities.has(lid) && (lid === id || ancestors(state.st.entities, lid).includes(id))) syncCompLight(lid); };
function syncCompLight(id) {
  const ent = state.st.entities[id];
  const L = ent ? lightOf(ent) : null;
  if (!L || offIn(state.st.entities, id)) { dropCompLight(id); return; }
  const host = entities.get(id) ?? null;
  let cl = compLights.get(id);
  if (L.kind === 'directional') {   // the sun is render/active-sun.js's (shared/zone.js lookOf); here only its gizmo, no rig slot
    if (!cl) { cl = { key: `complight:${id}` }; compLights.set(id, cl); } else releaseLight(cl.key);
  } else {
    const spec = lightSpec(id, ent, L, host);
    if (!cl) {
      cl = { key: `complight:${id}` };
      compLights.set(id, cl);
      requestLight(cl.key, { ...spec, authored: true, owner: null });
    } else if (cl.dir) requestLight(cl.key, { ...spec, authored: true, owner: null });
    else updateRequest(cl.key, spec);
  }
  cl.dir = L.kind === 'directional';
  syncGizmo(id); syncMarker(id);
}
/** A light's shape, seen only while `editing`, as Godot's and Unity's (removed, not hidden: a raycast ignores `visible`): on a
 *  bare light always, on a thing with a model while it is selected. A selected one shows how far it reaches. */
let selectedLights = new Set();
function syncGizmo(id) {
  const cl = compLights.get(id), host = entities.get(id), ent = state.st.entities[id], L = ent && lightOf(ent), selected = selectedLights.has(id);
  if (!cl) return;
  if (!(editing && L && host && (host.userData?.empty || selected))) { if (cl.gizmo) { dropLightGizmo(cl.gizmo); delete cl.gizmo; } return; }
  cl.gizmo ??= makeLightGizmo(L.color);
  if (cl.gizmo.parent !== host) host.add(cl.gizmo);
  shapeLightGizmo(cl.gizmo, L, selected);
}
bus.on('selection', (s) => { const was = selectedLights; selectedLights = new Set(s?.ids ?? []); for (const id of new Set([...was, ...selectedLights])) if (compLights.has(id)) syncGizmo(id); });

function applyColliderPref(id) {
  const ent = state.st.entities[id], obj = entities.get(id);
  if (collisionOwnedElsewhere(ent, ownedByRoot(id, obj))) { if (colliders.has(id)) removeCollider(id); return; }
  if (!colliders.has(id) && obj?.userData?.empty && hasParts(id)) { fitThing(id); return; }
  if (!colliders.has(id) && obj && !isPlaceholder(obj) && obj.userData.tier !== 'lod' && !obj.userData.empty) { fitCollider(id, obj, { collide: colliderOf(ent), scale: ent.scale || 1, localFrame: true }); bus.emit('entity', { id, kind: 'place' }); return; }
  const e = colliders.get(id);
  if (!e) return;
  e.pref = colliderOf(state.st.entities[id]);
  refitCollider(id);
}

function reindexMounted(id, depth = 0) {
  if (depth > 32) return;
  const kids = sceneChildren.get(id);
  if (!kids) return;
  for (const cid of kids) {
    if (colliders.has(cid)) reindexCollider(cid);
    reindexMounted(cid, depth + 1);
  }
}

function refreshModel(id, ent) {
  const obj = entities.get(id);
  if (!obj) return;
  if (!obj.userData.mountedTo) {
    if (ent.pos) obj.position.set(...ent.pos);
    if (ent.q || ent.yaw != null) orientObj(obj, ent);
    if (ent.scale != null) applyScale(obj, entScale(ent));
    obj.userData.base = restOf(obj, ent);
  }
  if (!isPlaceholder(obj) && obj.userData.tier !== 'lod' && colliders.has(id)) refitCollider(id);
  else reindexMounted(id);
  if (obj.userData.part) refitThingOf(id);   // a part moved or rescaled inside its object
  bus.emit('entity', { id, kind: 'place' });
}

function retire(id) {
  dropCompLight(id);
  cancelOwner(`entity:${id}`);
  promoteTail.delete(id);
  const obj = entities.get(id);
  if (obj && !isPlaceholder(obj) && obj.userData?.lib) releaseGLB(obj.userData.glbKey ?? obj.userData.lib);
  if (obj) discardObject(obj);
  dropMeshPart(id);
  const rode = obj?.userData?.mountedTo, wasPart = obj?.userData?.part === true;
  const holder = obj ?? (state.st.entities[id] ? null : standIns.get(id));
  if (holder) {
    const kids = sceneChildren.get(id);
    if (kids) for (const cid of [...kids]) {
      const cobj = entities.get(cid);
      indexSceneMount(cid, null);
      if (cobj?.userData?.mountedTo !== id) continue;
      scene.attach(cobj);
      delete cobj.userData.mountedTo;
      delete cobj.userData.mountRel;
      delete cobj.userData.part;
      const cst = state.st.entities[cid];
      if (cst?.parent?.to === id && state.st.entities[id]) continue;
      if (cst?.pos) cobj.position.set(...cst.pos);
      if (cst?.q || cst?.yaw != null) orientObj(cobj, cst);
      applyScale(cobj, entScale(cst) ?? 1);
      cobj.userData.base = restOf(cobj, cst);
      fitThing(cid);   // an object by itself now (an empty with parts collides as them)
    }
    (holder.parent ?? scene).remove(holder);
    if (holder !== obj) standIns.delete(id);
  }
  if (rode) pruneStandIn(rode);
  indexSceneMount(id, null);
  if (wasPart) refitThingOf(id, rode);   // a part deleted or switched off: its object refits without it
  release(id, 'retire');
  entities.delete(id);
  untrack(id);
  bus.emit('entity', { id, kind: 'remove' });
}

function emitCompBag(id) {
  syncCompLight(id);
  const bag = drawnBagOf(id);
  if (bag) for (const type of compKeys(bag)) bus.emit('comp', { id, type, data: bag[type] });
}

/** comp {type:'hidden', data:true} = not drawn, still there (the collider, the mounts, the log all stand). */
export function applyHidden(id) {
  const obj = entities.get(id);
  if (obj) obj.visible = componentMapOf(id)?.hidden !== true && !isMineHidden(id) && !isolatedOut(id);
  else if (standIns.has(id)) placeStandIn(id);
}
bus.on('myview', ({ id }) => applyHidden(id));

function onComp(id, type) {
  if (type === 'disabled') { reconcileSubtree(id); bus.emit('disabled-changed', { id }); return; }
  const data = drawnBagOf(id)?.[encName(type)] ?? null;
  if (type === 'motion' && data == null) restAtBase(id);
  if (type === 'hidden') applyHidden(id);
  if (type === 'light') syncCompLight(id);
  if (type === 'mesh' || type === 'socket') { syncParts(id); syncCompLight(id); }
  if (type === 'collider') applyColliderPref(id);
  if (type === 'socket') execMount(id);
  if (MEMBERSHIP.includes(type)) rootChanged(id);   // what it and its kids belong to (objects.js)
  bus.emit('comp', { id, type, data });
}

function restAtBase(id) {
  const obj = entities.get(id);
  const base = obj?.userData?.base;
  if (!obj || !base) return;
  obj.position.set(...base.pos);
  orientObj(obj, base);
  if (colliders.has(id)) reindexCollider(id);
  else reindexMounted(id);
}

function execMount(id) {
  const ent = state.st.entities[id];
  if (!ent) return;
  if (!ent.parent) {
    const obj = entities.get(id);
    if (obj?.userData?.mountedTo) execDismount(id, ent);
    return;
  }
  const rel = ent.parent;
  const child = entities.get(id);
  if (!child) return;
  const parent = entities.get(rel.to) || standInFor(rel.to);
  if (!parent) return;
  const part = typeof ent?.socket?.part === 'string' ? ent.socket.part : null;
  const partNode = part && !parent.userData.standIn ? findPart(parent, part) : null;
  const pos = rel.offset ?? ent.pos ?? [0, 0, 0];
  const q = Array.isArray(rel.q) && rel.q.length === 4 ? rel.q : Array.isArray(ent.q) && ent.q.length === 4 ? ent.q : null;
  const yaw = rel.yaw ?? ent.yaw ?? 0;
  const sc = entScale(ent) ?? 1;
  const relKey = JSON.stringify([rel, pos, q, yaw, sc, part, !!partNode, !!parent.userData.standIn]);
  if (child.userData.mountRel === relKey) return;
  const left = child.userData.part === true ? child.userData.mountedTo : null;   // a part moving on: its old object refits
  // a loop (a log written before the authority refused them): parenting a thing under its own descendant would make
  // three.js recurse forever; leave it where it stands (shared/hierarchy.js treeOf shows both as roots)
  for (let p = parent; p; p = p.parent) if (p === child) return;
  parent.add(child);
  child.position.set(...pos);
  applyScale(child, sc);
  if (q) child.quaternion.set(q[0], q[1], q[2], q[3]);
  else child.rotation.set(0, yaw, 0);
  if (partNode) attachAtRest(parent, partNode, child);
  child.userData.base = { pos: child.position.toArray(), yaw: child.rotation.y, q: child.quaternion.toArray() };
  child.userData.mountedTo = rel.to;
  child.userData.mountRel = relKey;
  if (isPartNow(id)) child.userData.part = true; else delete child.userData.part;
  indexSceneMount(id, rel.to);
  if (collisionOwnedElsewhere(ent, ownedByRoot(id, child))) { removeCollider(id); reindexMounted(id); }
  else if (colliders.has(id)) reindexCollider(id);
  else { fitThing(id); reindexMounted(id); }
  if (left) refitThingOf(id, left);
  if (child.userData.part) refitThingOf(id);
  bus.emit('mount', { id, to: rel.to });
  if (!parent.userData.standIn) pruneStandIn(rel.to);
}

const _arM = new THREE.Matrix4(), _arL = new THREE.Matrix4();
function attachAtRest(host, node, child) {
  if (!restChainMatrix(host, node, _arM)) return;
  child.updateMatrix();
  _arL.copy(_arM).invert().multiply(child.matrix);
  node.add(child);
  _arL.decompose(child.position, child.quaternion, child.scale);
}

const standIns = new Map();

function standInFor(cid) {
  if (!state.st.entities[cid]) return null;
  let g = standIns.get(cid);
  if (!g) {
    g = new THREE.Group();
    g.userData = { standIn: cid, noCamCollide: true, perfscopeIgnore: true, skyExempt: true };
    standIns.set(cid, g);
    scene.add(g);
    placeStandIn(cid);
  }
  return g;
}
function placeStandIn(cid) {
  const g = standIns.get(cid); if (!g) return;
  const w = worldPose(state.st.entities, cid); if (!w) return;
  g.position.set(...w.pos); g.quaternion.set(...w.q); applyScale(g, w.scale ?? 1);
  g.visible = componentMapOf(cid)?.hidden !== true && !isMineHidden(cid) && !isolatedOut(cid);
  reindexMounted(cid);
}
function pruneStandIn(cid) {
  const g = standIns.get(cid);
  if (g && !g.children.length) { g.parent?.remove(g); standIns.delete(cid); }
}
function restandWaiting(id, seen = new Set()) {
  if (seen.has(id)) return;
  seen.add(id);
  placeStandIn(id);
  for (const cid of childrenOf(id)) restandWaiting(cid, seen);
}

function execDismount(id, ent) {
  const obj = entities.get(id);
  if (obj && obj.userData.mountedTo) {
    const was = obj.userData.mountedTo, wasPart = obj.userData.part === true;
    scene.attach(obj);
    delete obj.userData.mountedTo;
    delete obj.userData.mountRel;
    delete obj.userData.part;
    indexSceneMount(id, null);
    if (wasPart) refitThingOf(id, was);
    if (ent?.pos) obj.position.set(...ent.pos);
    if (ent?.q || ent?.yaw != null) orientObj(obj, ent);
    applyScale(obj, entScale(ent) ?? 1);
    obj.userData.base = restOf(obj, ent);
    fitThing(id);   // an object by itself now (an empty with parts collides as them)
    reindexMounted(id);
    pruneStandIn(was);
  }
  bus.emit('mount', { id, to: null });
}

let lodRecipe = null;
lodRecipeReady.then((r) => { lodRecipe = r; }).catch(() => {});
// Once short of memory, short for the visit: what eased it is the simpler models, so easing off would load the full ones
// again, run short again, and never stop.
let short = false;
function memoryPressure(quality) {
  short ||= gpuPressure() >= PRESSURE_AT;
  if (short && lodRecipe && quality === 'balanced') reportSimplified('memory', { what: 'distant objects', why: 'this device is short on graphics memory' });
  else clearSimplified('memory');
  return short ? PRESSURE_AT : 0;
}
function tierFor(ent, current = null) {
  const quality = settings.effective('models.detail');
  return chooseTier({ dist: entDist(ent), radius: residencyRadius(ent), quality,
    recipe: lodNegotiable(ent?.model) ? lodRecipe : null, pressure: memoryPressure(quality), current, scale: ent?.scale ?? 1 });
}

/** May a stand-in box take its place? It has no named nodes, so what sits on a part keeps the model. */
const canDemote = (id, ent) => canRetier(id, ent) && !childrenOf(id).some((k) => typeof state.st.entities[k]?.socket?.part === 'string');

const R_HYST = 20;
const DIAG_DEFAULT = 12;
const resStats = { demotes: 0, promotes: 0, retiers: 0, retiersRefused: 0, retiersKept: 0 };

function residencyRadius(ent) {
  const s = ent?.model ? libGeom.get(ent.model)?.bbox?.size : null;
  const diag = s ? Math.hypot(s[0] ?? 0, s[1] ?? 0, s[2] ?? 0) : DIAG_DEFAULT;
  return residencyRadiusFor(diag);
}
let residencyFocus = null;
export function setResidencyFocus(fn) { residencyFocus = fn; }
const _f = new THREE.Vector3();
const _cw = new THREE.Vector3();
const camWorld = () => camera.getWorldPosition(_cw);
export const residencyDistance = (ent) => entDist(ent);
const _rq = new THREE.Quaternion(), _rs = new THREE.Vector3(), _rup = new THREE.Vector3(0, 1, 0);
function foldWorldPos(ent, out) {
  out.set(...(ent?.pos ?? [0, 0, 0]));
  const seen = new Set();
  for (let e = ent; e?.parent?.to && !seen.has(e); ) {
    seen.add(e);
    const p = state.st.entities[e.parent.to]; if (!p) break;
    const s3 = Array.isArray(p.scale3) && p.scale3.length === 3 ? p.scale3 : null, s = typeof p.scale === 'number' ? p.scale : 1;
    out.multiply(s3 ? _rs.set(s3[0], s3[1], s3[2]) : _rs.setScalar(s));
    if (Array.isArray(p.q) && p.q.length === 4) _rq.set(p.q[0], p.q[1], p.q[2], p.q[3]); else _rq.setFromAxisAngle(_rup, p.yaw ?? 0);
    out.applyQuaternion(_rq).add(_rs.set(...(p.pos ?? [0, 0, 0])));
    e = p;
  }
  return out;
}
function entDist(ent) {
  foldWorldPos(ent, _v);
  let d = camWorld().distanceTo(_v);
  const p = residencyFocus?.();
  if (p) d = Math.min(d, _f.set(p.x, p.y, p.z).distanceTo(_v));
  return d;
}

/** May its model be swapped for another level's now? What rides it is hung on the new one, and what it rides keeps it. */
function canRetier(id, ent) {
  if (!ent || !modelOf(ent)) return false;
  const obj = entities.get(id);
  if (!obj || isPlaceholder(obj) || isEditHeld(id)) return false;
  if (!libGeom.get(ent.model)?.bbox) return false;
  const kids = childrenOf(id);
  for (const rel of avatarMounts.values()) if (rel.to === id || kids.includes(rel.to)) return false;
  const bag = recordComponents(state.st.entities[id]);
  if (bag) {
    if (bag.motion?.part) return false;
    for (const k in bag) if (k.startsWith('motion:')) return false;
  }
  return true;
}

function demote(id) {
  const ent = state.st.entities[id];
  const obj = entities.get(id);
  const cargo = unhangCargo(id);
  teardownRealized(id, obj, 'demote');
  (obj.parent ?? scene).remove(obj);
  const grp = makePlaceholder(id, ent, libGeom.get(ent.model), { visible: true });
  entities.set(id, grp);
  scene.add(grp);
  if (ent.parent) execMount(id);
  syncParts(id);
  applyHidden(id);
  syncCompLight(id);
  resStats.demotes++;
  for (const k of cargo) execMount(k);
  bus.emit('entity', { id, kind: 'demote' });
}

let lastEvict = 0;
export function residencySweep() {
  const now = Date.now();
  if (now - lastEvict > 5000) {
    lastEvict = now;
    evictIdleProtos().catch(() => {});
  }
  for (const [id, t] of tracked) {
    if (t.kind !== 'model') continue;
    const ent = state.st.entities[id];
    if (!ent) continue;
    const obj = entities.get(id);
    const R = residencyRadius(ent);
    const d = entDist(ent);
    const inRange = d <= R;
    if (t.inRange !== undefined && t.inRange !== inRange && !(obj && !isPlaceholder(obj))) {
      bus.emit('materialization', { id });
    }
    t.inRange = inRange;
    if (isPlaceholder(obj) && !inRange) boxOfStandIn(obj).visible = true;   // stays drawn when it comes into range, until its model lands or fails
    if (obj && !isPlaceholder(obj) && d > R + R_HYST) {
      if (canDemote(id, ent)) demote(id);
    } else if (obj && !isPlaceholder(obj) && !t.loading && obj.userData.lib) {
      const asked = obj.userData.tierAsked ?? obj.userData.tier ?? 'full';
      const want = tierFor(ent, asked);
      if (want !== asked && now - (t.retierAt ?? 0) > 5000 && canRetier(id, ent)) {
        t.retierAt = now;
        resStats.retiers++;
        scheduleLoad(id, ent, regen(id), want);
      }
    } else if ((obj === null || isPlaceholder(obj)) && d <= R && !t.loading
      && (!t.failedAt || now - t.failedAt > RETRY_AFTER_MS)) {
      resStats.promotes++;
      scheduleLoad(id, ent, regen(id));
    }
  }
}

/** One bounded client-local snapshot for a model entity; null for non-model hosts. */
export function materializationStatus(id) {
  const ent = state.st.entities[id];
  const t = tracked.get(id);
  if (!ent || !t || t.kind !== 'model') return null;
  const obj = entities.get(id);
  return loadStatus(t, Boolean(obj && !isPlaceholder(obj)), entDist(ent) <= residencyRadius(ent));
}

/** Explicit recovery uses the same owned queue, residency gate and backoff. */
export function retryMaterialization(id) {
  if (!materializationStatus(id)?.retryAvailable) return false;
  scheduleLoad(id, state.st.entities[id], regen(id));
  bus.emit('materialization', { id });
  return true;
}

export const residencyDebug = () => {
  let real = 0, standins = 0, loading = 0, waiting = 0;
  for (const [id, t] of tracked) {
    if (t.kind !== 'model') continue;
    const obj = entities.get(id);
    if (obj === null) (t.loading ? loading++ : waiting++);
    else if (isPlaceholder(obj)) standins++;
    else if (obj) real++;
  }
  let lod = 0, lodAsked = 0;
  for (const obj of entities.values()) {
    if (obj?.userData?.tier === 'lod') lod++;
    if (obj?.userData?.tierAsked === 'lod') lodAsked++;
  }
  return { real, standins, loading, waiting, lod, lodAsked, quality: settings.effective('models.detail'), recipe: lodRecipe, ...resStats, rBase: R_BASE, rHyst: R_HYST };
};

function reconcileSubtree(id) {
  const E = state.st.entities; const depth = (k) => { let n = 0; for (let p = E[k]?.parent?.to; p && n < 33; p = E[p]?.parent?.to) n++; return n; };
  const under = Object.keys(E).filter((k) => { for (let p = E[k]?.parent?.to, n = 0; p && n < 33; p = E[p]?.parent?.to, n++) if (p === id) return true; return false; });
  const order = [id, ...under].sort((a, b) => depth(a) - depth(b)); const off = offIn(E, id); if (off) order.reverse();
  for (const k of order) reconcileId(k);
  if (!off) for (const k of order) execMount(k);
}
function reconcileId(id) {
  const ent = state.st.entities[id];
  const t = tracked.get(id);
  if (!ent || offIn(state.st.entities, id)) { if (t || entities.has(id)) retire(id); return; }
  if (!t) { create(id, ent); return; }
  if ((t.model ?? null) !== modelOf(ent)) {
    retire(id);
    create(id, ent);
    for (const mid of mountsTouching(state.st.entities, id, childrenOf)) execMount(mid);
    return;
  }
  syncParts(id);
  refreshModel(id, ent);
  if (t.kind !== 'model') { emitCompBag(id); execMount(id); }
}

/** Full idempotent pass (hydration, reconnect): reconcile ∘ reconcile = reconcile. */
export function reconcileModels() {
  const view = new Map([...tracked].map(([id, t]) => [id, { model: t.model }]));
  const { create: plan, retire: dead } = planReconcile(state.st.entities, view);
  for (const id of dead) retire(id);
  const created = new Set(plan.map((c) => c.id));
  for (const { id, ent } of plan) create(id, ent);
  for (const [id, t] of tracked) {
    if (created.has(id) || !state.st.entities[id]) continue;
    const ent = state.st.entities[id];
    syncParts(id);
    refreshModel(id, ent);
    emitCompBag(id);
    execMount(id);
  }
}

function onChange({ id, what, comp }) {
  try {
    const ent = state.st.entities[id];
    switch (what) {
      case 'born':
      case 'gone':
        reconcileId(id);
        if (what === 'born') syncCompLight(id);
        break;
      case 'pose':
        if (ent?.parent) execMount(id);
        if (ent) refreshModel(id, ent);
        syncCompLight(id);
        resyncParkedUnder(id);
        if (standIns.size) restandWaiting(id);
        break;
      case 'parent':
        if (offIn(state.st.entities, id) !== !(entities.has(id) || tracked.has(id))) { reconcileSubtree(id); break; }
        if (ent?.parent) execMount(id);
        else if (entities.has(id) || tracked.has(id)) execDismount(id, ent);
        resyncParkedUnder(id);
        if (standIns.size) restandWaiting(id);
        break;
      case 'comp':
        onComp(id, comp);
        break;
    }
  } catch (e) { report(`realize ${what} ${id}`, e); }
}

export function initModelsRealizer() {
  bus.on('lib-geom', (geom) => {
    for (const [lib, g] of Object.entries(geom ?? {})) libGeom.set(lib, g);
    geomLanded = true;
    for (const id of tracked.keys()) maybePlaceholder(id);
  });
  bus.on('flight-detach', ({ id }) => {
    const obj = entities.get(id); if (!obj || !obj.parent || obj.parent.isScene) return;
    scene.attach(obj); delete obj.userData.mountedTo; delete obj.userData.mountRel; indexSceneMount(id, null);
  });
  bus.on('pictured', syncMarker);
  bus.on('build-mode', (on) => {
    editing = !!on;
    for (const id of tracked.keys()) syncMarker(id);
    for (const id of [...compLights.keys()]) syncGizmo(id);
  });
  bus.on('pose-revert', ({ id, only = null }) => {
    const ent = state.st.entities[id]; const obj = entities.get(id);
    if (!ent || !obj) return;
    if (only && only.every((k) => k === 'mesh')) return;
    if (obj.userData.mountedTo && ent.parent) {
      if (typeof ent?.socket?.part === 'string') { delete obj.userData.mountRel; execMount(id); bus.emit('entity', { id, kind: 'place' }); return; }
      obj.position.set(...(ent.pos ?? [0, 0, 0]));
      if (Array.isArray(ent.q) && ent.q.length === 4) obj.quaternion.set(...ent.q);
      if (ent.scale != null) applyScale(obj, entScale(ent));
      bus.emit('entity', { id, kind: 'place' });
      return;
    }
    refreshModel(id, ent);
  });
  setInterval(residencySweep, 500);
  onWorldChange((ev) => {
    if (ev.type === 'hydrated') {
      reconcileModels();
    } else if (ev.type === 'reset') {
      for (const id of [...tracked.keys()]) retire(id);
      sceneChildren.clear();
      sceneParentOf.clear();
      for (const g of standIns.values()) g.parent?.remove(g);
      standIns.clear();
    } else if (ev.type === 'change') onChange(ev);
  });
  return true;
}
