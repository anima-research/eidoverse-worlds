// world — the authored plane's scene registries and world-scope builders.
//
// The log's meaning lives in shared/protocol/fold.js (net.js folds it through replica.js; realize/ projects it into
// the scene). Here is what every consumer shares: the entity registry and fold readers, the world-build queue that
// gates arrival on ground, the world-scope appliers the environment/social realizers drive, and mount transforms.

import { bodyOf } from '../../shared/components.js';
import { socketsUnder, resolveSeat } from '../../shared/sockbody.js';
import { THREE, scene, camera, renderer } from './core.js';
import { report, bus, CONFIG } from './base.js';
import { net, replica } from './net.js';   // net.js does not import this module: no cycle
import { enc, dec } from '../../shared/protocol/names.js';
import { loadEidoModule, noiseTexture, loadTrack, loadDone, libLabels } from './assets.js';
import { prepareObject } from './render/materials.js';
import { beginWork } from './render/loadwork.js';
import { reindexCollider } from './colliders.js';
import { setTerrain, setGrass, clearGrass, hasGrass, heightAt, setFlatGround } from './terrain.js';
import { flatHeightOf } from '../../shared/terrainmath.js';
import { shapeParams, shapedHeightAt, requestGrid, setGridFetcher, gridRetryIn, shapeReady, shapingOf, tileIndex, SCULPT } from '../../shared/terrainshape.js';
import { materialLayerSpecs } from '../../shared/terrainlayers.js';
setGridFetcher(async (ref) => { const r = await fetch(`/library/${ref}`); if (!r.ok) throw new Error(`${r.status}`); return r.json(); });
import { applyWater } from './water.js';
import { buildFloraField, warmField, loadFloraModule } from './vegetation/flora.js';
import { applySky, whenSkyWarm } from './sky/sky.js';
import { whenBooted, bootDone } from './boot.js';
import { warm, P_GATE } from './render/warmqueue.js';
import { occupyCorrectionFor } from './player/occupants.js';
import { applySeatCorrection } from '../../shared/seatcore.js';
import { isOwner } from '../../shared/protocol/roles.js';

/** id -> Object3D. `null` is a reservation held while the GLB downloads, so a duplicate spawn can't make two bodies. */
export const entities = new Map();
/** A thing's fold record (shared/protocol/replica.js): {model?, transform, parent?, …components}, keys as the fold
 *  spells them (shared/protocol/names.js). The one record for every reader, so nothing is held beside the fold to
 *  drift. Frozen in dev. Never keep it across an ingest: a write replaces the record. */
export const bagOf = (id) => replica.st?.entities?.[enc(String(id))]?.c ?? null;
/** Every placed thing's [id, record], ids as the page spells them (the world entity excluded). */
export function* bags() {
  const es = replica.st?.entities; if (!es) return;
  for (const k in es) if (k !== '@world') yield [dec(k) ?? k, es[k].c];
}
/** A thing's model, for the panels: {model?}, read from the fold. */
export const metaOf = (id) => { const c = bagOf(id); return c ? { ...(typeof c.model === 'string' ? { model: c.model } : {}) } : null; };
/** The tree's edges as the fold indexes them (shared/protocol/replica.js): a carrier's children (id order), a thing's
 *  carrier, the ids above it nearest first; ids as the page spells them. */
const out = (k) => dec(k) ?? k;
export const childrenOf = (id) => replica.childrenOf?.(enc(String(id))).map(out) ?? [];
export const parentIdOf = (id) => { const p = replica.parentOf?.(enc(String(id))); return p == null ? null : out(p); };
export const ancestorsOf = (id) => replica.ancestors?.(enc(String(id))).map(out) ?? [];
/** A host's sockets (a socket is a child entity with a `socket` component): [{id, name, sock}], from the fold's
 *  children index. The one reader every client surface shares. */
export const socketsOn = (host) => socketsUnder(String(host), childrenOf, bagOf);
/** A socket child as a seat reads it: {id (the socket), host, name, sock (its socket component)}, or null when `id` isn't
 *  a socket in the fold (yet, or any more), or is switched off. */
export function seatSocket(id) {
  const c = id == null ? null : bagOf(id);
  if (!c?.socket || typeof c.socket !== 'object') return null;
  // a socket switched off (or under something switched off) is closed to occupying, as the authority reads it
  if (c.disabled === true || ancestorsOf(id).some((a) => bagOf(a)?.disabled === true)) return null;
  return { id: String(id), host: parentIdOf(id), name: c.socket.name, sock: c.socket, station: c.station && typeof c.station === 'object' ? c.station : null };
}
// the map is mounts.js's (a leaf, so the lite client's net.js can read it); re-exported for the rest
import { avatarMounts } from './player/mounts.js';
export { avatarMounts };
/** A body's seat is presence, not logged: its owner's pose frame carries `seat: {to: <socket id>}` while seated, so
 *  every receiver sets it from the frame and clears it when a frame comes without one. An older frame's {to: <host>,
 *  slot} names the host's socket child of that name (shared/sockbody.js resolveSeat). My own is set by localbody.js. */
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
  const hit = resolveSeat(replica.st, { to: enc(String(seat.to)), slot: seat.slot });   // the old frame: the host's socket of that name
  return hit ? (dec(hit.to) ?? hit.to) : null;
}
/** What else a seat frame carries: the pose the occupant chose and when (`pose`, `at`), and their input (`in`:
 *  throttle, steer, aimYaw, aimPitch) when the socket routes it. Read by occupybody.js for every occupant. */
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

// Heavy world construction (terrain, grass: seconds of main-thread geometry) runs on its own ordered chain so log
// replay doesn't wait behind it; the terrain step re-seats ground objects when it lands.
let worldBuild = Promise.resolve();
let buildDepth = 0;
let gatingDepth = 0;
// terrain gates arrival (you cannot stand in a world with no ground); grass is decoration and grows around you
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
// the sky's arrival gate rides its own counter, not the worldBuild chain: grass parks that chain on whenBooted(), so
// a sky queued behind it would hold the curtain against itself (applySkyFolded)
let skyGate = 0;
export const buildsPending = () => gatingDepth + skyGate;
export const anyBuildsPending = () => buildDepth + skyGate;

// dedupe keys: a re-join that replays the log must not regenerate an identical world
let lastTerrainArgs = null;
let lastShaping = '';    // the named features and the sculpted layer the ground was last asked to carry (shapingKey)
let lastSegs = 0;        // the mesh resolution it was last built at, when this client chose one (segmentsFor)
let built = null;        // the terrain standing: makeTerrain's {mesh, heightAt}, with base (its unshaped law) and shaping
let builtFor = null;     // …and the ground it was built for (`full`: its bag and resolution)
// The ground asked for last: {key (its bag), full (bag and resolution), args}. A queued build, a reshape and a waiting
// heightmap's retry read it WHEN THEY RUN, so a feature or a stroke that lands while one of them waits is built in, not lost.
let wanted = null;
let stageFloor = true;   // no terrain built: the stage floor stands (with the world's water, if any)
let lastGrassArgs = null;

// The ground's args are the bag with its shaping riding beside it (shared/terrainshape.js SHAPING): the bag's JSON says
// whether the mesh must be built again, this says whether the one standing must be re-heighted.
const shapingKey = (args) => { const s = shapingOf(args); return s ? `${JSON.stringify(s.named)}|${shapeParams(args)?.sculpt ?? ''}` : ''; };
/** A sculpted ground whose author set no mesh resolution is drawn fine enough to show the sculpting: a vertex each
 *  sculpted sample (0.5 m) where 512 a side reaches, the toolkit's own 128 at least. 0: the bag's, or the toolkit's. */
const segmentsFor = (args) => (Number.isFinite(args.segments) || !shapingOf(args)?.tiles ? 0
  : Math.min(512, Math.max(128, Math.ceil((Number.isFinite(args.size) ? args.size : 80) / SCULPT.spacing))));

// ---- world-scope state application ------------------------------------------
// Driven by the environment/social realizers (realize/environment.js, realize/social.js).

/** Build (or rebuild) the terrain from its authored bag; deduped by args. */
export function applyTerrainState(args) {
  // no terrain, or a flat one: the stage floor at that height, with the world's water on it when it has some
  // (realize/environment.js groundArgs)
  const flat = flatHeightOf(args);
  const key = args ? JSON.stringify(args) : null;
  if (pendingTerrain && JSON.stringify(pendingTerrain.args) === key) pendingTerrain = null;   // our edit, echoed (a flat one too)
  if (!args || args.stageFloor === true || flat !== null) {
    wanted = null;
    if (lastTerrainArgs !== key) { lastTerrainArgs = key; lastShaping = ''; lastSegs = 0; if (!stageFloor) { stageFloor = true; setTerrain(null); built = null; builtFor = null; } setFlatGround(flat ?? 0);
      try { applyWater(args, heightAt); } catch (e) { report('water', e); } }
    return;
  }
  stageFloor = false; setFlatGround(0);
  const segs = segmentsFor(args), shaping = shapingKey(args), full = `${key}#${segs}`;
  wanted = { key, full, args };
  if (lastTerrainArgs === key && lastSegs === segs) {
    // the same ground, shaped differently (a named feature, a brush stroke): the mesh standing is re-heighted, not rebuilt
    if (lastShaping !== shaping) { lastShaping = shaping; queueReshape(); }
    return;
  }
  lastTerrainArgs = key; lastShaping = shaping; lastSegs = segs;
  enqueueWorldBuild('terrain', async () => {
    await loadEidoModule('terrain.js');
    // this ground as it is wanted now (its shaping may have changed while the build waited its turn, or waits on its grid)
    const latest = () => (wanted?.full === full ? wanted.args : args);
    // a heightmap's grid is fetched before the build, so the ground arrives shaped; no grid, no build: the ground
    // already standing stays and the build runs once the grid lands
    const hm = shapeParams(args)?.heightmap;
    if (hm && !(await requestGrid(hm.grid))) {
      if (lastTerrainArgs !== key) return;
      report(`heightmap ${hm.grid} has not loaded — keeping the ground already here, retrying`, new Error('grid unavailable'));
      retryTerrainWhenGridLands(args, key, hm.grid);
      return;
    }
    if (lastTerrainArgs !== key) return;   // a newer terrain arrived while the grid was in flight
    const a = latest();
    const layers = materialLayerSpecs(a.layers).map((l) => ({
      map: noiseTexture(l.color ?? '#4a5d33'), repeat: l.repeat ?? 16,
    }));
    const t = globalThis.makeTerrain({ ...a, layers, ...(segs ? { segments: segs } : {}) });
    if (t && shapeParams(a)) reshapeTerrain(t, a);
    // the layer textures ride the colorNode, unreachable from material properties: carry them so terrain.js can free them
    if (t) t.layerTextures = layers.map((l) => l.map);
    // dress the ground (wetness, cloud shade, receiveShadow) before its compile
    if (t?.mesh) prepareObject(t.mesh, { kind: 'terrain' });
    // compile the ground's pipelines before it enters the scene (an uncompiled material codegens synchronously in the
    // first render that sees it); awaited fully at P_GATE, since arrival waits on this
    if (t?.mesh) {
      await warm('compile terrain', () => renderer.compileAsync(t.mesh, camera, scene).catch(() => {}), { p: P_GATE });
    }
    // the same bag as the ground standing, drawn at another resolution (a first stroke, a last tile levelled): the ground
    // didn't move, so nothing on it is re-seated
    const redrawn = builtFor !== null && builtFor.startsWith(`${key}#`);
    setTerrain(t); built = t ?? null; builtFor = t ? full : null;
    // the water reads the ground it fills (per-vertex depth), so it is built on this terrain
    try { applyWater(a, heightAt); } catch (e) { report('water', e); }
    if (hasGrass()) regrowGrassSoon();   // grass already standing was planted on the ground before this one
    // re-seat only ground-level entities; anything with a meaningful y keeps its logged height
    if (!redrawn) for (const [id, obj] of entities) {
      if (obj && !obj.userData.mountedTo && Math.abs(obj.position.y) < 0.02) {   // a parented thing's y is in its parent's frame
        obj.position.y = heightAt(obj.position.x, obj.position.z);
        if (obj.userData.base) obj.userData.base.pos[1] = obj.position.y;
        reindexCollider(id);
      }
    }
  });
}

// a heightmap terrain whose grid did not come: retry as the fetch backoff allows (shared/terrainshape.js gridRetryIn)
// and build this bag once, unless a newer terrain has arrived
let terrainRetry = null;
function retryTerrainWhenGridLands(args, key, ref) {
  clearTimeout(terrainRetry);
  terrainRetry = setTimeout(async () => {
    if (lastTerrainArgs !== key) return;
    if (!(await requestGrid(ref))) { if (lastTerrainArgs === key) retryTerrainWhenGridLands(args, key, ref); return; }
    if (lastTerrainArgs !== key) return;
    lastTerrainArgs = null;   // let the same bag through the dedupe, this once
    applyTerrainState(wanted?.key === key ? wanted.args : args);   // with whatever has shaped it while its grid was on the way
  }, Math.max(250, gridRetryIn(ref)));
}
/** Whether the world's terrain is waiting on its heightmap's grid (the ground shown is the last one built). */
export const terrainPending = () => terrainRetry !== null && lastTerrainArgs !== null && !shapeReady(shapeParams(JSON.parse(lastTerrainArgs)));

/** The authored terrain bag this client last built from — what EW.terrain(patch) edits. */
export function currentTerrainArgs() { return lastTerrainArgs ? JSON.parse(lastTerrainArgs) : null; }

// edits sent but not yet echoed: two quick patches must compose, so a sent bag is the base until the world echoes
// that same bag or PENDING_MS passes (the edit was refused)
let pendingTerrain = null;   // { args, at }
const PENDING_MS = 5000;
/** The bag a new terrain edit should build on: the newest sent-but-unechoed edit, else the built one. */
export function terrainEditBase() {
  if (pendingTerrain && Date.now() - pendingTerrain.at < PENDING_MS) return structuredClone(pendingTerrain.args);
  return currentTerrainArgs();
}
/** Record a terrain bag as sent, so the next edit composes with it. Returns the bag. */
export function noteTerrainSent(args) { pendingTerrain = { args, at: Date.now() }; return args; }

/** Placed features, heightmaps and sculpting (shared/terrainshape.js) over the toolkit's noise mesh, the same law the
 *  agents ground bodies on: every vertex re-heighted (inside `box` [x0, z0, x1, z1] when one is given), normals redone,
 *  and the walking heightAt swapped for the shaped one. */
function reshapeTerrain(t, args, box = null) {
  t.base ??= t.heightAt;   // the toolkit's own law, under whatever shapes it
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

// where two shapings of one ground differ: the square round every sculpted tile that changed, or null (the whole
// ground) when a named feature did, since a feature reaches as far as its radius says
function changedBox(a, b) {
  if (JSON.stringify(a?.named ?? []) !== JSON.stringify(b?.named ?? [])) return null;
  const A = a?.tiles ?? {}, B = b?.tiles ?? {}, n = SCULPT.spacing * SCULPT.tile; let box = [Infinity, Infinity, -Infinity, -Infinity];
  for (const k of new Set([...Object.keys(A), ...Object.keys(B)])) { if (A[k] === B[k]) continue;
    // a tile's samples shape the ground from one sample before its first to one after its last
    const [i, j] = tileIndex(k), x0 = SCULPT.origin + i * n - SCULPT.spacing, z0 = SCULPT.origin + j * n - SCULPT.spacing;
    box = [Math.min(box[0], x0), Math.min(box[1], z0), Math.max(box[2], x0 + n + SCULPT.spacing), Math.max(box[3], z0 + n + SCULPT.spacing)]; }
  return box;
}
// Strokes can land faster than the ground is re-heighted: one pass is queued, and it reads the ground wanted when it
// runs. On the build chain, so a reshape asked for while a mesh is being built waits for it.
let reshapeQueued = false;
function queueReshape() {
  if (reshapeQueued) return; reshapeQueued = true;
  worldBuild = worldBuild.then(() => {
    reshapeQueued = false; const w = wanted;
    // the mesh standing may be another ground's (this one's build is queued behind us, or waits on its heightmap): that
    // build reads the newest args itself
    if (!built?.mesh || !w || builtFor !== w.full) return;
    reshapeTerrain(built, w.args, changedBox(built.shaping, shapingOf(w.args)));
    bus.emit('ground-changed');
    settleGround();
  }).catch((e) => report('world build (reshape)', e));
}
// what stands on the ground follows it once the shaping pauses: the water (its depth is the ground's), then the grass,
// which is planted at the ground's height and takes seconds to grow again
let waterTimer = null, grassTimer = null;
function settleGround() {
  clearTimeout(waterTimer);
  waterTimer = setTimeout(() => { const w = wanted; if (!w || builtFor !== w.full) return;   // another ground is on its way: its own build fills its water
    try { applyWater(w.args, heightAt); } catch (e) { report('water', e); } }, 300);
  regrowGrassSoon();
}
function regrowGrassSoon() {
  clearTimeout(grassTimer);
  grassTimer = setTimeout(() => { const g = lastGrassArgs ? JSON.parse(lastGrassArgs) : null; if (!g || g.clear) return;   // nothing growing
    lastGrassArgs = null; applyGrassState(g); }, 2500);   // (the dedupe key is cleared so the regrow counts as new work)
}

// def hot-reload: on `defs-updated`, re-hydrate the flora registry and regrow the meadow from the same authored args
// (the dedupe key is cleared so the regrow counts as new work)
bus.on('defs-updated', async () => {
  try {
    const mod = await loadFloraModule();
    await mod.refreshFloraDefs?.();
    if (!lastGrassArgs) return;
    const args = JSON.parse(lastGrassArgs);
    lastGrassArgs = null;
    applyGrassState(args);
  } catch (e) {
    console.warn('[defs] hot reload failed — old defs stand:', e);
  }
});

/** Grow (or mow) the grass field; deduped by args. */
export function applyGrassState(args) {
  if (!args) return;
  const key = JSON.stringify(args);
  if (lastGrassArgs === key) return;
  lastGrassArgs = key;
  if (args.clear) { clearGrass(); return; }
  enqueueWorldBuild('grass', async () => {
    await whenBooted();   // yields the main thread to arrival; instant once booted
    // legacy makeGrass bags in old logs are mapped inside buildFloraField; the log is never rewritten
    const field = await buildFloraField(args, { scene, heightFn: heightAt });
    if (field?.mesh) prepareObject(field.mesh, { kind: 'grass' });   // wet sheen, sweep markers, no shadow receipt
    // warm every render object off the render path: a field-level compileAsync would skip whatever the boot camera
    // culled (flora.js warmField)
    if (field?.mesh) await warmField(field, renderer, camera, scene);
    setGrass(field);
  });
}

// During initial hydration, arrival gates on the sky's pipeline warm, so the dome compiles are splash rather than jank
// after the curtain. Capped: past SKY_GATE_MAX_MS the curtain lifts and the warm continues behind it (a degraded or
// headless sky must never brick arrival). A mid-session sky verb gates nothing.
let skyGated = false;
const SKY_GATE_MAX_MS = 25000;   // covers the first bake's cloud-graph compile on a cold GPU cache; whenSkyWarm usually resolves far sooner
/** Apply an already-folded sky bag (state.st.sky). `ts` anchors live transition timing; a snapshot passes the bag's own. */
export function applySkyFolded(bag, ts) {
  if (!bag) return Promise.resolve();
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
        work.phase('lifted-at-cap');   // named in __loadLog
        setTimeout(() => work.end(), 2);
      } else work.end();
    });
  }
  return p;
}

/** An upload became part of this world's vocabulary: the palette grows for everyone. */
export function applyAssetState(args) {
  if (!args?.path) return;
  libLabels.set(args.path, args.name ?? 'upload');
  bus.emit('asset', { name: args.name ?? 'upload', path: args.path });
}

/** Mirror one role record so the UI can say what someone is here. Enforcement is the server's (`your-rights`). */
export function applyGrantState(id, rec) {
  // a role taken away: back to the world's default
  if (!rec) { worldRoles.delete(id); bus.emit('roles', { id, role: null }); return; }
  worldRoles.set(id, { role: rec.role ?? 'member', gen: rec.can?.generate === true, fly: rec.can?.fly === true || Boolean(rec.fly) });
  bus.emit('roles', { id, ...worldRoles.get(id) });
}

// per-world roles (@world roles:<id>), mirrored from the view for the HUD
const worldRoles = new Map();
export const roleOf = (id) => worldRoles.get(id) ?? null;
export const worldHasOwner = () => [...worldRoles.values()].some(isOwner);

// ---- named parts ------------------------------------------------------------

/** A named part under a root, cached per root. Misses retry once a second rather than caching forever: models load
 *  async, so the part a comp names may simply not exist yet. */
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

// ---- mounting ---------------------------------------------------------------

/** World-space position of a socket, for reach checks and hints: its host's transform composed with the socket's own.
 *  Ignores a part's motion on purpose ("how far is the seat" should not oscillate with the swing). Null when missing. */
export function socketWorldPos(id, out) {
  const s = seatSocket(id);
  const host = s?.host != null ? entities.get(s.host) : null;
  if (!host) return null;
  host.updateWorldMatrix(true, false);
  const p = bagOf(id)?.transform?.pos;
  return out.set(...(Array.isArray(p) && p.length === 3 ? p : [0, 0, 0])).applyMatrix4(host.matrixWorld);
}

// A seated body's world transform is derived live from the socket's realized object (realize/models.js) through its
// matrixWorld: the host's current transform, a moving part's displacement, then the socket's own pose. That is what
// makes an occupant ride the swing: their body is derived, not streamed.
const _mtQ = new THREE.Quaternion();
const _mtF = new THREE.Vector3();
const _mtV = new THREE.Vector3();
const _mtR = new THREE.Quaternion(), _mtS = new THREE.Quaternion(), _UP = new THREE.Vector3(0, 1, 0);
/** Fill outPos with the occupant's root position on its seat; returns {q, socketPos, socketQ, body, sock, upright, yaw,
 *  pose, to (the socket), host, slot, seatState, seatReason} or null when not mounted. `occ` is {path, av}.
 *
 *  The root goes where the socket's anchor (shared/sockbody.js: hips, feet, head or root) lands on the socket,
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
  // the socket's whole world rotation (a rocket seat lies on its back), part displacement and host included
  const socketQw = sObj.getWorldQuaternion(_mtW);
  // the occupant's rotation: the socket's, or, where the occupant set a heading, the socket's frame without its own turn then that heading
  if (Number.isFinite(m.yaw)) { const lq = bagOf(s.id)?.transform?.q; _mtR.copy(socketQw).multiply(_mtS.fromArray(Array.isArray(lq) && lq.length === 4 ? lq : [0, 0, 0, 1]).invert()).multiply(_mtQ.setFromAxisAngle(_UP, m.yaw)); }
  else _mtR.copy(socketQw);
  const upright = _mtV.set(0, 1, 0).applyQuaternion(_mtR).y > 0.966;   // within 15°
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
    // the seat-height correction is a world-up subtraction, so it only holds while the socket stands upright
    const seat = upright ? occupyCorrectionFor(occ, s.station) : { applied: false, reason: 'the socket is tilted (the seat profile assumes upright)' };
    if (seat.applied) { const c = applySeatCorrection([_mtF.x, _mtF.y, _mtF.z], seat.contactY, seat.scale); if (c) _mtF.set(c[0], c[1], c[2]); state = 'profiled'; }
    else reason = seat.reason;
  }
  outPos.copy(_mtF);
  _mtF.set(0, 0, 1).applyQuaternion(_mtR);
  return { q: _mtR.toArray(), socketPos, socketQ: socketQw.toArray(), body, sock, upright, yaw: Math.atan2(_mtF.x, _mtF.z), pose: body?.clip ?? 'sitchair', to: s.id, host: s.host, slot: s.name ?? null,
    seatState: state, seatReason: reason };
}

// sky.js owns the current sky args; main.js hands in the reader so the module graph stays one-directional
let currentSkyArgs = () => ({});
export function setSkyArgsSource(fn) { currentSkyArgs = fn; }

