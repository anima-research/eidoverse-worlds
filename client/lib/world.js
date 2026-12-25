import { bodyOf } from '../../shared/components.js';
import { socketsUnder, resolveSeat } from '../../shared/socket-body.js';
import { THREE, scene, camera, renderer, showPlainGround } from './core.js';
import { report, bus, CONFIG } from './base.js';
import { net, replica } from './net.js';
import { drawnRecord } from './state.js';
import { enc, dec } from '../../shared/protocol/names.js';
import { loadEidoModule, noiseTexture, loadTrack, loadDone, libLabels, modelName } from './assets.js';
import { prepareObject } from './render/materials.js';
import { beginWork } from './render/load-work.js';
import { reindexCollider } from './colliders.js';
import { setTerrain, setGrass, clearGrass, hasGrass, getGrassField, heightAt, setFlatGround, terrainMoved } from './terrain.js';
import { remold, madeOf, sliced } from './terrain-mesh.js';
import { flatHeightOf } from '../../shared/terrain-math.js';
import { shapeParams, shapedHeightAt, requestGrid, setGridFetcher, gridRetryIn, shapeReady, shapingOf, tileIndex, SCULPT } from '../../shared/terrain-shape.js';
import { materialLayerSpecs } from '../../shared/terrain-layers.js';
setGridFetcher(async (ref) => { const r = await fetch(`/library/${ref}`); if (!r.ok) throw new Error(`${r.status}`); return r.json(); });
import { applyWater } from './water.js';
import { buildFloraField, warmField, loadFloraModule } from './vegetation/flora.js';
import { applySky, clearSky, previewSky, whenSkyWarm, applyEnvironment, previewEnvironment } from './sky/sky.js';
import { serverNow } from './server-clock.js';
import { whenBooted, bootDone } from './boot.js';
import { warm, P_GATE } from './render/warm-queue.js';
import { occupyCorrectionFor } from './player/occupants.js';
import { applySeatCorrection } from '../../shared/seat-core.js';
import { isOwner } from '../../shared/protocol/roles.js';
import { drawnModel, objectName, rootOf } from '../../shared/protocol/objects.js';

/** id -> Object3D. `null` is a reservation held while the GLB downloads, so a duplicate spawn can't make two bodies. */
export const entities = new Map();
/** A thing's fold record (shared/protocol/replica.js): {model?, transform, parent?, …components}, keys as the fold
 *  spells them (shared/protocol/names.js). The one record for every reader, so nothing is held beside the fold to
 *  drift. Frozen in dev. Never keep it across an ingest: a write replaces the record. */
export const componentMapOf = (id) => replica.st?.entities?.[enc(String(id))]?.c ?? null;
/** The record as it is drawn: with what somebody is dragging now (state.js preview). Never what an edit is planned from. */
export const drawnBagOf = (id) => drawnRecord(String(id), componentMapOf(id));
/** Every placed thing's [id, record as it is drawn], ids as the page spells them (the world entity excluded). */
export function* bags() {
  const es = replica.st?.entities; if (!es) return;
  for (const k in es) if (k !== '@world') { const id = dec(k) ?? k; yield [id, drawnRecord(id, es[k].c)]; }
}
/** A thing's model, for the panels: {model?}, read from the fold. */
export const metaOf = (id) => { const c = componentMapOf(id); return c ? { ...(typeof c.model === 'string' ? { model: c.model } : {}) } : null; };
const out = (k) => dec(k) ?? k;
export const childrenOf = (id) => replica.childrenOf?.(enc(String(id))).map(out) ?? [];
export const parentIdOf = (id) => { const p = replica.parentOf?.(enc(String(id))); return p == null ? null : out(p); };
export const ancestorsOf = (id) => replica.ancestors?.(enc(String(id))).map(out) ?? [];
// a fold record with its parent's id as the page spells it, for shared/protocol/objects.js
const recOf = (k) => { const c = componentMapOf(k); return c ? (c.parent ? { ...c, parent: { ...c.parent, to: out(c.parent.to) } } : c) : undefined; };
/** The object a hit entity belongs to (its nearest object-root, or itself: shared/protocol/objects.js), ids as the page spells them. */
export const objectOfId = (id) => rootOf(recOf, String(id));
/** What an object is called, and the model it draws (its own or a part's): shared/protocol/objects.js objectName. */
export const objectNameOf = (id) => objectName(String(id), recOf, childrenOf, (m) => modelName(m));
export const drawnModelOf = (id) => drawnModel(String(id), recOf, childrenOf);
/** A host's sockets (a socket is a child entity with a `socket` component): [{id, name, sock}], from the fold's
 *  children index. The one reader every client surface shares. */
export const socketsOn = (host) => socketsUnder(String(host), childrenOf, componentMapOf);
/** A socket child as a seat reads it: {id (the socket), host, name, sock (its socket component)}, or null when `id` isn't
 *  a socket in the fold (yet, or any more), or is switched off. */
export function seatSocket(id) {
  const c = id == null ? null : componentMapOf(id);
  if (!c?.socket || typeof c.socket !== 'object') return null;
  if (c.disabled === true || ancestorsOf(id).some((a) => componentMapOf(a)?.disabled === true)) return null;
  return { id: String(id), host: parentIdOf(id), name: c.socket.name, sock: c.socket, station: c.station && typeof c.station === 'object' ? c.station : null };
}
import { avatarMounts } from './player/mounts.js';
export { avatarMounts };
/** A body's seat is presence, not logged: its owner's pose frame carries `seat: {to: <socket id>}` while seated, so
 *  every receiver sets it from the frame and clears it when a frame comes without one. An older frame's {to: <host>,
 *  slot} names the host's socket child of that name (shared/socket-body.js resolveSeat). My own is set by local-body.js. */
export function setBodySeat(id, seat) {
  const cur = avatarMounts.get(id);
  const to = seat?.to ? seatSocketId(seat) : null;
  if (!to) { if (cur) { avatarMounts.delete(id); bus.emit('mount', { id, to: null }); } return; }
  if (cur?.to === to) { seatExtras(cur, seat); return; }
  const m = { to };
  seatExtras(m, seat);
  avatarMounts.set(id, m);
  bus.emit('mount', { id, to });
}
function seatSocketId(seat) {
  if (seatSocket(seat.to)) return String(seat.to);
  if (typeof seat.slot !== 'string' || !replica.st) return null;
  const hit = resolveSeat(replica.st, { to: enc(String(seat.to)), slot: seat.slot });
  return hit ? (dec(hit.to) ?? hit.to) : null;
}
function seatExtras(m, seat) {
  const fin = Number.isFinite;
  if (typeof seat.pose === 'string' && /^[a-z0-9][a-z0-9_-]{0,31}$/i.test(seat.pose)) { m.pose = seat.pose; m.at = fin(seat.at) ? seat.at : 0; } else { delete m.pose; delete m.at; }
  const i = seat.in;
  if (i && typeof i === 'object') { m.in = {}; for (const k of ['throttle', 'steer', 'aimYaw', 'aimPitch']) if (fin(i[k])) m.in[k] = i[k]; } else delete m.in;
}


/** ids someone is actively editing; the residency sweep (realize/models.js) must never demote them. */
export const editHolds = new Set();
/** An editing surface says what it holds (`fn(id)` true while it does): asked at the moment a demotion is weighed, from what
 *  the surface has then (build.js: the selection, its tool, a mesh drag; gizmo.js: its drag in flight). Declarations, not
 *  consts: build.js registers while the import cycle through it is still evaluating this module. */
export function onEditHold(fn) { (onEditHold.probes ??= []).push(fn); }
/** Is `id` held from demotion: named in `editHolds`, or held by a surface's probe? */
export function isEditHeld(id) { return editHolds.has(id) || (onEditHold.probes ?? []).some((f) => f(id)); }

let worldBuild = Promise.resolve();
let buildDepth = 0;
let gatingDepth = 0;
const GATING = new Set(['terrain']);
function enqueueWorldBuild(what, fn) {
  buildDepth++;
  if (GATING.has(what)) gatingDepth++;
  bus.emit('build-queue', { depth: buildDepth, what });
  worldBuild = worldBuild
    .then(() => {
      loadTrack(`build:${what}`, `growing ${what}`);
      const work = beginWork(`build ${what}`);
      return Promise.resolve(fn()).finally(() => work.end());
    })
    .catch((e) => report(`world build (${what})`, e))
    .finally(() => {
      loadDone(`build:${what}`);
      buildDepth--;
      if (GATING.has(what)) gatingDepth--;
      bus.emit('build-queue', { depth: buildDepth, what });
    });
}
let skyGate = 0;
export const buildsPending = () => gatingDepth + skyGate;
export const anyBuildsPending = () => buildDepth + skyGate;

let lastTerrainArgs = null;
let lastShaping = '';
let lastSegs = 0;
let built = null;
let builtFor = null;
let wanted = null;
let stageFloor = true;
let lastGrassArgs = null;

const shapingKey = (args) => { const s = shapingOf(args); return s ? `${JSON.stringify(s.named)}|${shapeParams(args)?.sculpt ?? ''}` : ''; };
const segmentsFor = (args) => (Number.isFinite(args.segments) || !shapingOf(args)?.tiles ? 0
  : Math.min(512, Math.max(128, Math.ceil((Number.isFinite(args.size) ? args.size : 80) / SCULPT.spacing))));

/** Build (or rebuild) the terrain from its authored bag; deduped by args. */
export function applyTerrainState(args) {
  const flat = flatHeightOf(args);
  const key = args ? JSON.stringify(args) : null;
  if (pendingTerrain && JSON.stringify(pendingTerrain.args) === key) pendingTerrain = null;
  const shown = groundPreviewed; groundPreviewed = false; draggedGround = null;
  if (!args || args.stageFloor === true || flat !== null) {
    wanted = null;
    if (lastTerrainArgs !== key) { lastTerrainArgs = key; lastShaping = ''; lastSegs = 0; if (!stageFloor) { stageFloor = true; setTerrain(null); built = null; builtFor = stoodFor = null; } setFlatGround(flat ?? 0);
      try { applyWater(args, heightAt); } catch (e) { report('water', e); } }
    return;
  }
  stageFloor = false; setFlatGround(0);
  const segs = segmentsFor(args), shaping = shapingKey(args), full = `${key}#${segs}`;
  wanted = { key, full, args };
  if (!shown && lastTerrainArgs === key && lastSegs === segs) {
    if (lastShaping !== shaping) { lastShaping = shaping; queueReshape(); }
    return;
  }
  lastTerrainArgs = key; lastShaping = shaping; lastSegs = segs;
  if (canRemold(args)) {   // the same ground with other numbers: the standing one takes them
    worldBuild = worldBuild.then(async () => { if (lastTerrainArgs !== key) return;
      const a = wanted?.full === full ? wanted.args : args; if (!canRemold(a)) { buildTerrain(args, key, segs, full); return; }
      if (await regroundBuilt(a, segs)) { builtFor = full; groundStands(a, key, full); } }).catch((e) => report('world build (terrain)', e));
  } else buildTerrain(args, key, segs, full);
}
/** Can the terrain that stands take these args as it is (terrain-mesh.js), without a new material? */
const canRemold = (args) => !!built?.mesh && built.made === madeOf(args) && shapeReady(shapeParams(args));
/** Give the standing terrain these args' numbers and colours. False: it was taken away meanwhile. */
async function regroundBuilt(a, segs) {
  const t = built; materialLayerSpecs(a.layers).slice(0, 3).forEach((l, i) => t.layerTextures[i]?.userData.paint?.(l.color ?? '#4a5d33'));
  await remold(t, a, segs || a.segments || 128); if (built !== t) return false;
  t.shaping = shapingOf(a); terrainMoved(); return true;
}
let stoodFor = null, wetFor = null, grownFor = null;   // the ground args things were last stood on, the water was filled over, the grass was grown on
/** A terrain stands as the log has it: what lies on it follows. */
function groundStands(a, key, full) {
  if (wetFor !== full) { wetFor = full; try { applyWater(a, heightAt); } catch (e) { report('water', e); } }
  if (hasGrass() && grownFor !== full) regrowGrassSoon(50);
  if (stoodFor === key) return; stoodFor = key;
  for (const [id, obj] of entities) {
    if (obj && !obj.userData.mountedTo && Math.abs(obj.position.y) < 0.02) {
      obj.position.y = heightAt(obj.position.x, obj.position.z);
      if (obj.userData.base) obj.userData.base.pos[1] = obj.position.y;
      reindexCollider(id);
    }
  }
}

// ---- the ground while somebody drags a number of it ----
let draggedGround = null, groundPreviewed = false, draggedGrass = null, grassPreviewed = false, dragQueued = false;
/** Show the terrain with `args`' numbers, or the grass with `grass`'s: the newest there is once the last has been shown, a few
 *  milliseconds a frame, so a big ground follows a drag more slowly and nobody's frames are long. The water over it waits for the release. */
function previewGround({ terrain, grass }) {
  if (terrain) { draggedGround = terrain; groundPreviewed = true; }
  if (grass) { draggedGrass = grass; grassPreviewed = true; }
  if (dragQueued) return; dragQueued = true;
  worldBuild = worldBuild.then(async () => {
    dragQueued = false; const a = draggedGround, g = draggedGrass ?? (a && lastGrassArgs ? JSON.parse(lastGrassArgs) : null); draggedGround = draggedGrass = null;
    if (a && canRemold(a)) { builtFor = null; await regroundBuilt(a, segmentsFor(a)); }
    if (g && !g.clear) { grownFor = null; await getGrassField()?.regrow?.(g, sliced()); }
  }).catch((e) => report('ground preview', e));
}

/** Make the terrain anew, material and all, and stand on it. */
function buildTerrain(args, key, segs, full) {
  enqueueWorldBuild('terrain', async () => {
    await loadEidoModule('terrain.js');
    const latest = () => (wanted?.full === full ? wanted.args : args);
    const hm = shapeParams(args)?.heightmap;
    if (hm && !(await requestGrid(hm.grid))) {
      if (lastTerrainArgs !== key) return;
      report(`heightmap ${hm.grid} has not loaded — keeping the ground already here, retrying`, new Error('grid unavailable'));
      retryTerrainWhenGridLands(args, key, hm.grid);
      return;
    }
    if (lastTerrainArgs !== key) return;
    const a = latest();
    const layers = materialLayerSpecs(a.layers).map((l) => ({
      map: noiseTexture(l.color ?? '#4a5d33'), repeat: l.repeat ?? 16,
    }));
    const t = globalThis.makeTerrain({ ...a, layers, ...(segs ? { segments: segs } : {}) });
    if (t && shapeParams(a)) reshapeTerrain(t, a);
    // the layer textures ride the colorNode, unreachable from material properties: carry them so terrain.js can free them
    if (t) t.layerTextures = layers.map((l) => l.map);
    if (t?.mesh) prepareObject(t.mesh, { kind: 'terrain' });
    // compile the ground's pipelines before it enters the scene (an uncompiled material codegens synchronously in the
    // first render that sees it); awaited fully at P_GATE, since arrival waits on this
    if (t?.mesh) {
      await warm('compile terrain', () => renderer.compileAsync(t.mesh, camera, scene).catch(() => {}), { p: P_GATE });
    }
    if (t) t.made = madeOf(a);
    setTerrain(t); built = t ?? null; builtFor = t ? full : null; wetFor = null;
    groundStands(a, key, full);
  });
}

let terrainRetry = null;
function retryTerrainWhenGridLands(args, key, ref) {
  clearTimeout(terrainRetry);
  terrainRetry = setTimeout(async () => {
    if (lastTerrainArgs !== key) return;
    if (!(await requestGrid(ref))) { if (lastTerrainArgs === key) retryTerrainWhenGridLands(args, key, ref); return; }
    if (lastTerrainArgs !== key) return;
    lastTerrainArgs = null;
    applyTerrainState(wanted?.key === key ? wanted.args : args);
  }, Math.max(250, gridRetryIn(ref)));
}
/** Whether the world's terrain is waiting on its heightmap's grid (the ground shown is the last one built). */
export const terrainPending = () => terrainRetry !== null && lastTerrainArgs !== null && !shapeReady(shapeParams(JSON.parse(lastTerrainArgs)));

export function currentTerrainArgs() { return lastTerrainArgs ? JSON.parse(lastTerrainArgs) : null; }

let pendingTerrain = null;
const PENDING_MS = 5000;
/** The bag a new terrain edit should build on: the newest sent-but-unechoed edit, else the built one. */
export function terrainEditBase() {
  if (pendingTerrain && Date.now() - pendingTerrain.at < PENDING_MS) return structuredClone(pendingTerrain.args);
  return currentTerrainArgs();
}
/** Record a terrain bag as sent, so the next edit composes with it. Returns the bag. */
export function noteTerrainSent(args) { pendingTerrain = { args, at: Date.now() }; return args; }

function reshapeTerrain(t, args, box = null) {
  t.base ??= t.heightAt;
  const hf = shapedHeightAt(t.base, args);
  t.shaping = shapingOf(args);
  const pos = t.mesh.geometry.attributes.position;
  for (let i = 0; i < pos.count; i++) { const x = pos.getX(i), z = pos.getZ(i);
    if (box && (x < box[0] || x > box[2] || z < box[1] || z > box[3])) continue;
    pos.setY(i, hf(x, z)); }
  pos.needsUpdate = true;
  t.mesh.geometry.computeVertexNormals();
  t.mesh.geometry.computeBoundingBox();
  t.mesh.geometry.computeBoundingSphere();
  t.heightAt = hf;
}

function changedBox(a, b) {
  if (JSON.stringify(a?.named ?? []) !== JSON.stringify(b?.named ?? [])) return null;
  const A = a?.tiles ?? {}, B = b?.tiles ?? {}, n = SCULPT.spacing * SCULPT.tile; let box = [Infinity, Infinity, -Infinity, -Infinity];
  for (const k of new Set([...Object.keys(A), ...Object.keys(B)])) { if (A[k] === B[k]) continue;
    const [i, j] = tileIndex(k), x0 = SCULPT.origin + i * n - SCULPT.spacing, z0 = SCULPT.origin + j * n - SCULPT.spacing;
    box = [Math.min(box[0], x0), Math.min(box[1], z0), Math.max(box[2], x0 + n + SCULPT.spacing), Math.max(box[3], z0 + n + SCULPT.spacing)]; }
  return box;
}
let reshapeQueued = false;
function queueReshape() {
  if (reshapeQueued) return; reshapeQueued = true;
  worldBuild = worldBuild.then(() => {
    reshapeQueued = false; const w = wanted;
    if (!built?.mesh || !w || builtFor !== w.full) return;
    reshapeTerrain(built, w.args, changedBox(built.shaping, shapingOf(w.args)));
    bus.emit('ground-changed');
    settleGround();
  }).catch((e) => report('world build (reshape)', e));
}
let waterTimer = null, grassTimer = null;
function settleGround() {
  clearTimeout(waterTimer);
  waterTimer = setTimeout(() => { const w = wanted; if (!w || builtFor !== w.full) return;
    wetFor = w.full; try { applyWater(w.args, heightAt); } catch (e) { report('water', e); } }, 300);
  regrowGrassSoon();
}
function regrowGrassSoon(ms = 2500) {
  clearTimeout(grassTimer);
  grassTimer = setTimeout(() => { const g = lastGrassArgs ? JSON.parse(lastGrassArgs) : null; if (!g || g.clear) return;
    lastGrassArgs = null; applyGrassState(g); }, ms);
}

bus.on('defs-updated', async () => {
  try {
    const mod = await loadFloraModule();
    await mod.refreshFloraDefs?.();
    if (!lastGrassArgs) return;
    const args = JSON.parse(lastGrassArgs); if (!args.clear) growGrass(args);   // from the new definitions, so not on the old field's
  } catch (e) {
    console.warn('[defs] hot reload failed — old defs stand:', e);
  }
});

/** Grow (or mow) the grass field; deduped by args. */
export function applyGrassState(args) {
  if (!args) return;
  const key = JSON.stringify(args), shown = grassPreviewed; grassPreviewed = false; draggedGrass = null;
  if (!shown && lastGrassArgs === key) return;
  lastGrassArgs = key;
  if (args.clear) { clearGrass(); return; }
  if (!hasGrass()) { growGrass(args); return; }
  worldBuild = worldBuild.then(async () => { if (lastGrassArgs !== key) return;
    if (await getGrassField()?.regrow?.(args, sliced())) grownFor = builtFor; else growGrass(args);
  }).catch((e) => report('world build (grass)', e));
}
function growGrass(args) {
  enqueueWorldBuild('grass', async () => {
    await whenBooted();
    const field = await buildFloraField(args, { scene, heightFn: heightAt });
    if (field?.mesh) prepareObject(field.mesh, { kind: 'grass' });
    // warm every render object off the render path: a field-level compileAsync would skip whatever the boot camera
    // culled (flora.js warmField)
    if (field?.mesh) await warmField(field, renderer, camera, scene);
    setGrass(field); grownFor = builtFor;
  });
}

/** Apply the world's folded environment (state.st.environment; null: none, every field as before). Sync: it sets
 *  numbers on the renderer, the fog and the lights, and builds nothing. */
export function applyEnvironmentState(e) {
  try { applyEnvironment(e); } catch (err) { report('environment', err); }
}

/** The world's sky or environment while somebody drags a value of it (state.js preview); the log's own is applied when they let go. */
export function previewLook(key, value) {
  if (key === 'terrain') { if (value && !value.stageFloor && flatHeightOf(value) === null) previewGround({ terrain: value }); }
  else if (key === 'grass') { if (value) previewGround({ grass: value }); }
  else if (key === 'environment') previewEnvironment(value);
  else if (key === 'sky') previewSky({ ...value, ts: serverNow() }).catch((e) => report('sky preview', e));
}

/** Which default ground a world with no terrain stands on: the plain one it was made on, or the tiled one (core.js). */
export const applyGroundLook = (plain) => showPlainGround(plain);

let skyGated = false;
const SKY_GATE_MAX_MS = 25000;
/** Apply an already-folded sky bag (state.st.sky). `ts` anchors live transition timing; a snapshot passes the bag's own.
 *  No bag is no sky: what was drawn is taken down (the construct; realize/environment.js skyOf). */
export function applySkyFolded(bag, ts) {
  if (!bag) return Promise.resolve(clearSky()).catch((e) => report('sky', e));
  const p = Promise.resolve(applySky(bag, ts ?? bag.ts)).catch((e) => report('sky', e));
  if (!skyGated && !bootDone()) {
    skyGated = true;
    skyGate = 1;
    loadTrack('build:sky', 'warming the sky');
    bus.emit('build-queue', { depth: buildDepth, what: 'sky' });
    const work = beginWork('sky gate');
    work.phase('warm');
    Promise.race([
      whenSkyWarm(),
      new Promise((r) => setTimeout(() => r('timeout'), SKY_GATE_MAX_MS)),
    ]).then((how) => {
      skyGate = 0;
      loadDone('build:sky');
      bus.emit('build-queue', { depth: buildDepth, what: 'sky' });
      if (how === 'timeout') {
        work.phase('lifted-at-cap');
        setTimeout(() => work.end(), 2);
      } else work.end();
    });
  }
  return p;
}

export function applyAssetState(args) {
  const name = args?.name ?? 'upload';
  if (!args?.path || libLabels.get(args.path) === name) return;
  libLabels.set(args.path, name);
  bus.emit('asset', { name, path: args.path });
}

/** Mirror one role record so the UI can say what someone is here. Enforcement is the server's (`your-rights`). */
export function applyGrantState(id, rec) {
  if (!rec) { worldRoles.delete(id); bus.emit('roles', { id, role: null }); return; }
  worldRoles.set(id, { role: rec.role ?? 'basic', gen: rec.can?.generate === true, fly: rec.can?.fly === true || Boolean(rec.fly) });
  bus.emit('roles', { id, ...worldRoles.get(id) });
}

const worldRoles = new Map();
export const roleOf = (id) => worldRoles.get(id) ?? null;
export const worldHasOwner = () => [...worldRoles.values()].some(isOwner);

const _partCache = new WeakMap();
export function findPart(root, name) {
  let map = _partCache.get(root);
  if (!map) { map = new Map(); _partCache.set(root, map); }
  const hit = map.get(name);
  if (hit && (hit.obj || Date.now() - hit.at < 1000)) return hit.obj;
  let found = null;
  root.traverse((c) => { if (!found && c !== root && c.name === name) found = c; });
  map.set(name, { obj: found, at: Date.now() });
  return found;
}

/** World-space position of a socket, for reach checks and hints: its host's transform composed with the socket's own.
 *  Ignores a part's motion on purpose ("how far is the seat" should not oscillate with the swing). Null when missing. */
export function socketWorldPos(id, out) {
  const s = seatSocket(id);
  const host = s?.host != null ? entities.get(s.host) : null;
  if (!host) return null;
  host.updateWorldMatrix(true, false);
  const p = componentMapOf(id)?.transform?.pos;
  return out.set(...(Array.isArray(p) && p.length === 3 ? p : [0, 0, 0])).applyMatrix4(host.matrixWorld);
}

const _mtQ = new THREE.Quaternion();
const _mtF = new THREE.Vector3();
const _mtV = new THREE.Vector3();
const _mtR = new THREE.Quaternion(), _mtS = new THREE.Quaternion(), _UP = new THREE.Vector3(0, 1, 0);
/** Fill outPos with the occupant's root position on its seat; returns {q, socketPos, socketQ, body, sock, upright, yaw,
 *  pose, to (the socket), host, slot, seatState, seatReason} or null when not mounted. `occ` is {path, av}.
 *
 *  The root goes where the socket's anchor (shared/socket-body.js: hips, feet, head or root) lands on the socket,
 *  measured from the occupant's posed skeleton (avatar.anchorOffset); a pose may add an offset. Until the body is
 *  measured the root sits at the socket, declared approximate. A 'surface' anchor takes the seat-profile correction
 *  (occupants.js) instead. */
const _mtP = new THREE.Vector3(), _mtW = new THREE.Quaternion();
export function mountTransform(occupantId, outPos, occ, poseOffset = null) {
  const m = avatarMounts.get(occupantId);
  if (!m) return null;
  const s = seatSocket(m.to);
  const sObj = s ? entities.get(s.id) : null;
  if (!sObj) return null;
  const sock = s.sock;
  const body = bodyOf(s.station);
  sObj.updateWorldMatrix(true, false);
  _mtF.setFromMatrixPosition(sObj.matrixWorld);
  const socketQw = sObj.getWorldQuaternion(_mtW);
  if (Number.isFinite(m.yaw)) { const lq = componentMapOf(s.id)?.transform?.q; _mtR.copy(socketQw).multiply(_mtS.fromArray(Array.isArray(lq) && lq.length === 4 ? lq : [0, 0, 0, 1]).invert()).multiply(_mtQ.setFromAxisAngle(_UP, m.yaw)); }
  else _mtR.copy(socketQw);
  const upright = _mtV.set(0, 1, 0).applyQuaternion(_mtR).y > 0.966;
  const socketPos = _mtF.toArray();
  let state = 'approximate', reason = null;
  if (body && body.anchor !== 'surface') {
    if (poseOffset) _mtF.add(_mtP.fromArray(poseOffset).applyQuaternion(socketQw));
    if (body.anchor === 'root') state = 'anchored';
    else {
      occ?.av?.setAnchorWant?.(body.anchor);
      const off = occ?.av?.anchorOffset?.();
      if (off) { _mtF.sub(_mtP.fromArray(off).multiply(occ.av.root.scale).applyQuaternion(_mtR)); state = 'anchored'; }
      else reason = occ?.av ? `measuring the ${body.anchor}` : 'body loading';
    }
  } else {
    const seat = upright ? occupyCorrectionFor(occ, s.station) : { applied: false, reason: 'the socket is tilted (the seat profile assumes upright)' };
    if (seat.applied) { const c = applySeatCorrection([_mtF.x, _mtF.y, _mtF.z], seat.contactY, seat.scale); if (c) _mtF.set(c[0], c[1], c[2]); state = 'profiled'; }
    else reason = seat.reason;
  }
  outPos.copy(_mtF);
  _mtF.set(0, 0, 1).applyQuaternion(_mtR);
  return { q: _mtR.toArray(), socketPos, socketQ: socketQw.toArray(), body, sock, upright, yaw: Math.atan2(_mtF.x, _mtF.z), pose: body?.clip ?? 'sitchair', to: s.id, host: s.host, slot: s.name ?? null,
    seatState: state, seatReason: reason };
}
