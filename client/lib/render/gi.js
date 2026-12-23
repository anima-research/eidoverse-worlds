// gi — the world's baked bounce light: an irradiance probe volume (three r186's LightProbeGrid: L2 SH probes in one 3D
// texture) over each gi-volume (componentspec). At run time it is Godot's LightmapGI probes or Bevy's irradiance volumes, not
// VoxelGI: no voxels, no live relighting; only that the client bakes it resembles VoxelGI. The world owns the look (the component and its energy), each viewer's ew-gi dial the cost
// (the settings registry's gi.quality). A grid is baked a probe a frame through the shared frame budget, from a PROXY of the room (its opaque
// unskinned meshes at their world matrices and the placed lights near it), never the live scene: baking the live client
// scene hung the page (render-lab 11-09, probes/gi-grid.js). Baked once the room's static content has settled (the realizers'
// queue drained to P.FAR, the lanes idle, 1.5 s quiet), and rebaked only when what the bake sees changes (its signature):
// Godot never rebakes by itself, and bakes only geometry flagged static, so what moves and editor gizmos stay out.
// No gi-volume or the dial off (its default): three's grid code never loads and nothing is built. No bake step runs while an
// immersive session presents (nobody has run the bake in a headset); what is owed waits for the session to end.
import { THREE, TSL, scene, camera, renderer, backendName } from '../core.js';
import { bus } from '../base.js';
import { state, onWorldChange } from '../state.js';
import { laneBusy } from './loadwork.js';
import { pending, P } from './scheduler.js';
import { ask, spent } from './framebudget.js';
import { glowScale, roomForGi } from './lightrig.js';
import { localGridNode, atlasOf, coefficientsOf } from './gigrid.js';
import { warmTwin } from './twin-warm.js';
import { discardNow } from './discard.js';
import { roomObjects, moves, staticSet, signatureOf } from './static-room.js';
import { settings, SETTINGS } from '../settings.js';
import { giBoxLines, giStatus, disposeGiBoxLines } from './gioutline.js';
export { GI_PLACE, GI_OUTLINE, giBoxLines } from './gioutline.js';
import { foldOfView } from '../../../shared/zone.js';
import { sha256Bytes } from '../../../shared/protocol/hash.js';
import { encodeBake, decodeBake, settingsOf, roomThings, listFor, whyStale, LOOK_DRAFT, MAX_LISTED } from '../../../shared/gibake.js';
import { entityOf } from './syncgate.js';
import { worldPose, offChain } from '../../../shared/protocol/simlayer.js';
export const GI_LEVELS = SETTINGS['gi.quality'].values;
export const giPref = () => settings.effective('gi.quality');
export const setGiPref = (v) => { if (GI_LEVELS.includes(v)) settings.set('gi.quality', v); };

const TIERS = { low: { cube: 8, cap: 250 }, high: { cube: 16, cap: 1000 } };
// What one world's content may make a visitor's browser build (a world is untrusted content; cold read of 11-27):
//   grids: live grids a world, the volumes nearest the view. Bevy without binding arrays (WebGPU, WebGL 2) takes "only the
//     closest irradiance volume to the view". A grid is a Light: one 3D texture sampled seven times in every lit fragment
//     shader, where 16 sampled textures a stage is the ceiling and a lamp-lit room already binds 14, and an id in every lit
//     pipeline's key, so a grid joining or leaving recompiles every lit material.
//   lights: the bake's lights, the strongest at the volume. Each is a real three light in every proxy material's shader;
//     16 is the most the rig ever lights at once (lightrig's slot ceiling).
//   meshes: the proxy's meshes, the largest. A bake step renders the whole proxy into six cube faces.
export const GI_BOUNDS = Object.freeze({ grids: 1, lights: 16, meshes: 256 });


// ---- pure: what to bake ----
const fin = Number.isFinite, v3 = (x) => Array.isArray(x) && x.length === 3 && x.every(fin);
const clamp = (x, lo, hi, d) => (fin(x) ? Math.min(hi, Math.max(lo, x)) : d);   // the registry's ranges (componentspec gi-volume)

/** The world-axis extent of a box of `size` (its own axes) turned by the quaternion q: e_i = Σ_j |R_ij| s_j. */
function turnedExtent(q, s) {
  const n = Math.hypot(...q) || 1, [x, y, z, w] = q.map((c) => c / n);
  const R = [[1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w)],
    [2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w)],
    [2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y)]];
  return R.map((row) => row.reduce((a, r, j) => a + Math.abs(r) * s[j], 0));
}
/** The volumes in a fold (shared/zone.js foldOfView): [{id, center, q, size, extent, energy, spacing, bounces, blend, bake}]. `size` is
 *  the zone's box as it stands, along its own axes, `q` its turn: the grid stands in that frame (gigrid.js). `extent` is the
 *  world box that holds it. */
export function giVolumesOf(st) {
  const out = [];
  for (const id of Object.keys(st?.entities ?? {}).sort()) {
    const c = st.entities[id].c, g = c['gi-volume'];
    if (id === '@world' || !g || typeof g !== 'object' || c.zone?.shape !== 'box' || c.zone.global === true || !v3(c.zone.size) || offChain(st, id)) continue;
    const pose = worldPose(st, id); if (!pose) continue;
    const scale = v3(pose.scale) ? pose.scale.map(Math.abs) : [1, 1, 1], q = Array.isArray(pose.q) && pose.q.length === 4 && pose.q.every(fin) ? pose.q : [0, 0, 0, 1];
    const size = c.zone.size.map((x, i) => Math.abs(x) * scale[i]);
    out.push({ id, center: [...pose.pos], q, size, extent: turnedExtent(q, size), bake: typeof g.bake === 'string' ? g.bake : null,
      energy: clamp(g.energy, 0, 16, 1), spacing: clamp(g.spacing, 0.25, 8, 1.5), bounces: Math.round(clamp(g.bounces, 0, 2, 1)),
      blend: clamp(c.zone.blend, 0, 1e3, 0) });
  }
  return out;
}

/** One volume's grid at a dial level, or null (off, or nothing to light). Probes sit on the zone's faces and `spacing` apart;
 *  past the level's probe cap the spacing widens. falloff: one probe cell past the zone (its floor and walls are on its faces), plus its blend. */
const MIN_EXTENT = 0.01;   // m: a side thinner than this is no room, and three divides by the grid's extent in every lit shader
export function planGrid(vol, level) {
  const tier = TIERS[level];
  if (!tier || !vol || !(vol.energy > 0) || !vol.size.every((e) => e >= MIN_EXTENT)) return null;
  const countsAt = (s) => vol.size.map((e) => Math.max(2, Math.round(e / s) + 1));
  let s = vol.spacing, counts = countsAt(s);
  while (counts[0] * counts[1] * counts[2] > tier.cap) counts = countsAt(s *= 1.1);
  const cell = cellOf({ size: vol.size, counts });
  return { id: vol.id, center: vol.center, q: vol.q, size: vol.size, extent: vol.extent, spacing: vol.spacing, bake: vol.bake, counts, cube: tier.cube, bounces: vol.bounces, intensity: vol.energy, falloff: cell + vol.blend };
}
const cellOf = ({ size, counts }) => Math.max(...size.map((e, i) => e / (counts[i] - 1)));
export const plansOf = (st, level) => giVolumesOf(st).map((v) => planGrid(v, level)).filter(Boolean);

/** The ranged bake (LightProbeGrid.bake's start/count/pass), one probe a step: pass 0 over every probe, then each bounce. */
export function bakeSteps(total, bounces) {
  const out = [];
  for (let pass = 0; pass <= bounces; pass++) for (let start = 0; start < total; start++) out.push({ start, count: 1, pass });
  return out;
}

/** Does a world change ask for a rebake? `near(id)`: is that thing by a volume (a pose far from every one doesn't). */
const READS = new Set(['gi-volume', 'zone', 'light', 'model', 'mesh', 'material', 'disabled', 'hidden']);
export function giTouches(ev, near = () => true) {
  if (ev?.type === 'hydrated' || ev?.type === 'reset') return true;
  if (ev?.type !== 'change') return false;
  const { what, comp: name } = ev;   // the event names a component (state.js), not a bag
  if (what === 'comp') return READS.has(name) || LOOK_DRAFT.test(name);
  return near(ev.id);   // born, gone, pose, parent
}

/** Can three's grid bake here? null, or why not. Its bake is node-based (a WebGPURenderer, either backend); on WebGL 2 the
 *  cube captures and the SH batch are float render targets. */
export function giSupport(r, room = roomForGi()) {
  if (r?.isWebGPURenderer !== true) return "three's LightProbeGrid bakes with a WebGPURenderer only";
  if (r.backend?.isWebGLBackend && !r.backend.extensions?.has?.('EXT_color_buffer_float')) return 'WebGL 2 without EXT_color_buffer_float: the bake renders into float targets';
  if (!room) return 'no texture unit to spare while this many lamps cast shadows: reload the page, and they make room';   // one too many and a fully mapped model is not drawn at all
  return null;
}

// ---- the grid's light node ----
// three r186's LightProbeGridNode keeps the grid's box, resolution, intensity and falloff as plain uniform()s, which land in
// the per-OBJECT uniform group, and three refreshes that group for a material with no nodes of its own (every glTF model's
// plain MeshStandardMaterial) only when the object, its material or its geometry changes (NodeMaterialObserver.needsRefresh).
// updateGi dims the grid by day every frame: a model first drawn by day kept the day's 0.0012 at night, one first drawn at
// night kept 1 by day (render-lab 11-23: 23 of 25 model meshes; night frame luma 40.86 after a day preview, 45.55 without).
// The render group is where three keeps a light's own values (AnalyticLightNode's colour): refreshed every render.
// These are three's PRIVATE field names (LightProbeGridNode.js, r186); gi-test W2 reads three's file for them, and replan asks
// gridNodeProblem before it registers the node: a three upgrade that renames one turns GI off, saying which.
export const GRID_UNIFORMS = Object.freeze(['_min', '_max', '_resolution', '_intensity', '_falloff']);
/** three's grid light node (Base) with its uniforms in `group`, read in the volume's own frame. */
export function sharedGridNode(Base, group) {
  return class extends localGridNode(Base, group) { constructor(light) { super(light); for (const k of GRID_UNIFORMS) if (typeof this[k]?.setGroup === 'function') this[k] = this[k].setGroup(group); } };
}
/** Why `Base` (three's LightProbeGridNode) can't take fix A: the uniforms it lacks, or null. */
export function gridNodeProblem(Base) {
  let n; try { n = new Base(null); } catch (e) { return `three's LightProbeGridNode would not construct: ${e?.message ?? e}`; }
  const missing = GRID_UNIFORMS.filter((k) => typeof n?.[k]?.setGroup !== 'function');
  return missing.length ? `three's LightProbeGridNode has no ${missing.join(', ')} uniform (renamed by a three upgrade?): the grid would keep its values per object` : null;
}

// ---- the live grids ----
const live = new Map();          // volume id -> { grid, plan, key, added }
let dirtyAt = 0, job = null, waited = 0, starting = false, LPG = null, failed = null;
let baked = null;               // the signature of the static set the grids hold (or are baking)
let refused = [], candidates = [], proxyStats = null, viewCheckAt = 0;   // volumes past GI_BOUNDS.grids; every volume, when some are; the last proxy's counts
const QUIET_MS = 1500;           // a rebake waits for the world to stop changing
function touch() { dirtyAt = performance.now(); }
const boxOf = (p, pad = 0) => new THREE.Box3().setFromCenterAndSize(new THREE.Vector3(...p.center), new THREE.Vector3(...p.extent).addScalar(2 * pad));
/** World → the volume's frame: its shift and turn, never its scale (the size has that). */
const toLocalOf = (p) => new THREE.Matrix4().compose(new THREE.Vector3(...p.center), new THREE.Quaternion(...p.q).normalize(), new THREE.Vector3(1, 1, 1)).invert();
/** A thing's world position from the view: its chain of parents, composed (simlayer worldPose over just that chain), or null. */
function viewWorldPos(id) {
  const es = state.st.entities ?? {}, chain = { entities: {} };
  for (let k = id, n = 0; k && es[k] && !chain.entities[k] && n < 33; k = es[k].parent?.to, n++) {
    const { pos, q, scale, scale3, parent } = es[k];
    chain.entities[k] = { c: { transform: { pos: pos ?? [0, 0, 0], q: q ?? [0, 0, 0, 1], scale: scale3 ?? (fin(scale) ? [scale, scale, scale] : [1, 1, 1]) }, ...(parent?.to ? { parent: { to: parent.to } } : {}) } };
  }
  return chain.entities[id] ? worldPose(chain, id)?.pos ?? null : null;
}
/** Is a thing near a grid that is live, or a volume itself (one added to a standing world has no grid to be near yet)? */
const nearAny = (id) => { if (state.st.entities?.[id]?.['gi-volume'] !== undefined) return true; const pos = viewWorldPos(id); if (!v3(pos)) return true; const v = new THREE.Vector3(...pos); for (const { plan } of live.values()) if (boxOf(plan, 2).containsPoint(v)) return true; return false; };
// what can make or unmake a volume; anything else matters only while one is live
const SHAPES = new Set(['gi-volume', 'zone', 'disabled']);
onWorldChange((ev) => {
  if (ev?.type === 'reset') { for (const id of [...live.keys()]) drop(id); job = null; baked = null; clearProxy(); refused = []; candidates = []; proxyStats = null; }
  if (ev?.type === 'change' && (ev.what === 'pose' || ev.what === 'born') && moves(ev.id)) return;   // no part of the bake: a carried cup's poses neither rebake nor hold an owed rebake back
  replacedAt++;
  if (!giTouches(ev, nearAny)) return;
  const { what, comp: name } = ev;
  if (live.size || job || ev.type !== 'change' || what === 'born' || what === 'gone' || what === 'parent' || SHAPES.has(name)) touch();
});
settings.subscribe('gi.quality', touch);
bus.on?.('lanes-idle', () => { if (live.size || job) touch(); });   // models finished loading: what the proxy sees changed

/** A grid's box from its plan (three's LightProbeGrid: width/height/depth, and the box its node reads), about its own origin; where that is, `toLocal`. */
function place(grid, plan) {
  [grid.width, grid.height, grid.depth] = plan.size;
  grid.userData.toLocal = toLocalOf(plan); grid.updateMatrixWorld(true); grid.updateBoundingBox?.();
}
function drop(id) { const l = live.get(id); if (!l) return; for (const g of [l.grid, l.was]) if (g) { scene.remove(g); freeGrid(g); } live.delete(id); }
/** A grid that holds light at last: into the scene, and what lit the room meanwhile out of it. */
function show(l) { if (l.was) { scene.remove(l.was); freeGrid(l.was); l.was = null; } scene.add(l.grid); l.added = true; }
function freeGrid(g) { if (g.userData.stored) { g.userData.stored.dispose(); g.texture = null; } g.dispose(); }

// The proxy lives across bakes, and so do its lights and mesh copies: three keys every lit pipeline by its lights' ids
// (LightsNode.customCacheKey), so fresh lights in a fresh proxy rebuilt every proxy material on the next bake's first step
// (the lab's 13-35 s stall, by reading; not measured here). A rebake moves what changed and keeps the rest.
const proxy = { scene: null, meshes: new Map(), lights: new Map() };   // source mesh -> copy; light key -> three light
function clearProxy() { for (const m of proxy.meshes.values()) discardNow(m); proxy.scene = null; proxy.meshes.clear(); proxy.lights.clear(); }
function buildProxy({ meshes, lights }, toLocal) {   // the room as it stands round the volume (gigrid.js)
  if (!proxy.scene) { proxy.scene = new THREE.Scene(); proxy.scene.background = new THREE.Color(0, 0, 0); }
  const sc = proxy.scene, want = new Set(meshes), keys = new Set(lights.map((L) => L.key));
  for (const [src, m] of proxy.meshes) if (!want.has(src)) { sc.remove(m); discardNow(m); proxy.meshes.delete(src); }
  for (const x of meshes) {
    let m = proxy.meshes.get(x);
    if (!m || m.geometry !== x.geometry || m.material !== x.material || !!m.isInstancedMesh !== !!x.isInstancedMesh || (x.isInstancedMesh && m.count !== x.count)) {
      if (m) { sc.remove(m); discardNow(m); }
      m = x.isInstancedMesh ? new THREE.InstancedMesh(x.geometry, x.material, x.count) : new THREE.Mesh(x.geometry, x.material);
      m.matrixAutoUpdate = false; m.frustumCulled = false; proxy.meshes.set(x, m); sc.add(m);
    }
    if (x.isInstancedMesh) { m.instanceMatrix.copy(x.instanceMatrix); m.instanceMatrix.needsUpdate = true; }
    m.matrix.multiplyMatrices(toLocal, x.matrixWorld); m.matrixWorld.copy(m.matrix);
  }
  for (const [k, l] of proxy.lights) if (!keys.has(k)) { sc.remove(l); if (l.target) sc.remove(l.target); proxy.lights.delete(k); }
  for (const L of lights) {
    let l = proxy.lights.get(L.key);
    if (!l || !!l.isSpotLight !== !!L.spot) {
      if (l) { sc.remove(l); if (l.target) sc.remove(l.target); }
      l = L.spot ? new THREE.SpotLight() : new THREE.PointLight();
      l.castShadow = false; proxy.lights.set(L.key, l); sc.add(l); if (L.spot) sc.add(l.target);
    }
    l.color.set(L.color); l.intensity = L.intensity; l.distance = L.range; l.decay = L.decay; l.position.copy(L.pos).applyMatrix4(toLocal);
    if (L.spot) { l.angle = L.spot.angle; l.penumbra = L.spot.angle > 0 ? Math.min(1, Math.max(0, (L.spot.angle - (L.spot.inner ?? 0)) / L.spot.angle)) : 0; l.target.position.copy(L.pos).add(L.dir).applyMatrix4(toLocal); }
  }
  sc.updateMatrixWorld(true);
  return sc;
}

async function startBake() {
  dirtyAt = 0; starting = true;   // a running bake runs on unless what it sees has changed (replan)
  try { await replan(); } catch (e) { giOff(`bake setup failed: ${e?.message ?? e}`); } finally { starting = false; }
}
// off for this page, and said where the capture rig looks (giDebug().off): what throws once throws every time
function giOff(why) {
  failed = `${why} (${backendName?.() ?? '?'})`;
  console.warn(`[gi] ${failed}; bounce light off on this page`);
  for (const id of [...live.keys()]) drop(id);
  job = null; baked = null; clearProxy(); refused = []; candidates = []; proxyStats = null;
}
/** The `n` volumes nearest the view: the one it stands in (the smallest, where boxes nest), else the nearest box. A volume
 *  with a live grid holds its ground for a metre, so a doorway does not flip-flop between two rooms. */
const _eye = new THREE.Vector3();
function nearestView(plans, n) {
  camera.getWorldPosition(_eye);
  return plans.map((p, i) => { const d = boxOf(p).distanceToPoint(_eye); return { p, i, d: live.has(p.id) ? Math.max(0, d - 1) : d, v: p.size[0] * p.size[1] * p.size[2] }; })
    .sort((a, c) => a.d - c.d || a.v - c.v || a.i - c.i).slice(0, n).sort((a, c) => a.i - c.i).map((r) => r.p);
}
/** Does the view hold a gi-volume at all? A scan of its own entries: no fold, no allocation. */
function anyVolume(st) { const es = st?.entities; if (es) for (const id in es) if (es[id]?.['gi-volume'] !== undefined) return true; return false; }
/** three's grid code, loaded and its light node known to the renderer: before the first bake, since three's bake registers its own when none is. */
async function ready() {
  if (LPG) return true;
  const Grid = (await import('three/addons/lighting/LightProbeGrid.js')).LightProbeGrid;
  const { LightProbeGridNode } = await import('three/addons/tsl/lighting/LightProbeGridNode.js');
  const why = gridNodeProblem(LightProbeGridNode); if (why) { giOff(why); return false; }
  if (!LPG) { renderer.library.addLight(sharedGridNode(LightProbeGridNode, TSL.renderGroup), Grid); LPG = Grid; }
  return true;
}

// ---- stored bakes (docs/design/STORED-GI-BAKE.md) ----
const files = new Map();   // address -> what it holds, or a promise of it: {bake} | {error}. A few: a world's rooms, not its history
/** A stored bake's file, fetched once and checked against its name. */
function fileOf(address) {
  if (!files.has(address)) {
    const missed = (error) => { if (files.get(address) === got) files.delete(address); return { error }; };   // a dropped connection, a server restarting: asked again at the next look
    const got = (async () => { try {
      const r = await fetch(`/eido/sha256/${address.slice(7)}`); if (!r.ok) return missed('its file is not on this server');
      const bytes = new Uint8Array(await r.arrayBuffer()); if (`sha256:${sha256Bytes(bytes)}` !== address) return missed('its file is not the one it names');
      const bake = decodeBake(bytes); return bake.error ? { error: bake.error } : { bake };
    } catch { return missed('its file could not be fetched'); } })();
    files.set(address, got); if (files.size > 8) files.delete(files.keys().next().value);
  }
  return files.get(address);
}
const thingsIn = (fold, v) => roomThings(fold, { pos: v.center, q: v.q }, v.size);
const settingsHash = (v) => settingsOf({ size: v.size, spacing: v.spacing, bounces: v.bounces });
/** A volume's stored bake against the room as the world has it now: {bake}, or {why} it can't be used. */
async function storedFor(fold, v) {
  const f = await fileOf(v.bake); if (f.error) return { why: f.error };
  const why = whyStale(f.bake, settingsHash(v), thingsIn(fold, v)); return why ? { why } : { bake: f.bake };
}
function showStored(plan, bake) {
  const p = { ...plan, counts: bake.counts, falloff: plan.falloff - cellOf(plan) + cellOf({ size: plan.size, counts: bake.counts }) }, sig = JSON.stringify(['stored', p.bake, p.center, p.q, p.falloff]);
  if (sig === baked && live.has(p.id)) { live.get(p.id).plan = p; return; }   // its energy may be another: updateGi draws with it
  baked = sig; job = null; proxyStats = null;
  let l = live.get(p.id);
  if (l?.key !== p.bake) {   // another grid: the one that was drawn goes as this one comes
    const grid = new LPG(...p.size, ...p.counts); grid.texture = grid.userData.stored = atlasOf(bake);
    // one light more or less is another program for every lit material: they are made ahead (twin-warm.js), while what lit the
    // room till now, a grid of this page's own or nothing, goes on doing so
    const was = l?.added ? l.grid : l?.was ?? null; if (l && !l.added) { l.was = null; freeGrid(l.grid); }
    const next = l = { grid, key: p.bake, added: false, was }; live.set(p.id, l);
    void warmTwin({ light: grid, without: was }, () => live.get(p.id) === next).catch(() => {}).then(() => { if (live.get(p.id) === next && !next.added) show(next); });
  }
  place(l.grid, p); l.plan = p; l.grid.falloff = p.falloff;
}
let making = null;   // a bake asked for to be kept: { item, proxy, done(error) }, stepped as a live one is, never drawn
/** Bake volume `id` for good and write it on the thing (its card's button, a person who may edit it: edit/gi-card.js; nothing else
 *  calls this). `write(bake, {dry?})` asks the world, `upload(bytes)` keeps the file and gives its address. Resolves with what to
 *  tell them: {ok, say}. */
export async function storeBake(id, { write, upload }) {
  const no = (say) => ({ ok: false, say }), room = () => { const fold = foldOfView(state.st), vol = giVolumesOf(fold).find((v) => v.id === id); return { fold, vol }; };
  if (making) return no('a bake is already running');
  if (failed || giSupport(renderer, true)) return no(`this browser can't bake: ${failed ?? giSupport(renderer, true)}`);   // a bake is drawn on its own: it needs no room in the world's materials
  if (renderer.xr?.isPresenting) return no('not while you are in VR');
  if (laneBusy() || pending(P.FAR) > 0) return no('the room is still loading: try again when it has');
  const { fold, vol } = room(), plan = planGrid(vol, 'high'); if (!plan) return no('this volume has no size to bake');
  const may = await write(`sha256:${'0'.repeat(64)}`, { dry: true }); if (!may.ok) return no(may.refused?.reason ?? 'the world refused it');   // asked before anything is baked or uploaded
  let grid = null;
  try {
    if (!await ready()) return no(failed);
    const set = staticSet([boxOf(plan)], GI_BOUNDS), seen = new Set([...set.meshes, ...set.lights.map((L) => L.obj)].map((o) => o && entityOf(o)).filter(Boolean));
    const listed = listFor(thingsIn(fold, vol), seen), settings = settingsHash(vol);
    if (listed.length > MAX_LISTED) return no(`too many things in it (${listed.length}, at most ${MAX_LISTED})`);
    grid = new LPG(...plan.size, ...plan.counts); place(grid, plan); grid.falloff = plan.falloff; job = null; baked = null;
    await new Promise((ok, bad) => { making = { item: { l: { grid, plan, added: true }, steps: bakeSteps(plan.counts[0] * plan.counts[1] * plan.counts[2], plan.bounces), i: 0 }, proxy: buildProxy(set, toLocalOf(plan)), done: (e) => { making = null; (e ? bad(e) : ok()); } }; });
    const now = room(); if (!now.vol || settingsHash(now.vol) !== settings || whyStale({ settings, listed }, settings, thingsIn(now.fold, now.vol))) return no('the room changed while it was baking: try again');
    const bytes = encodeBake({ counts: plan.counts, settings, listed, sh: await coefficientsOf(grid) });
    const r = await write(await upload(bytes)); return r.ok ? { ok: true, say: `stored: ${plan.counts.join(' × ')} light probes, ${(bytes.length / 1024).toFixed(1)} KB` } : no(r.refused?.reason ?? 'the world refused it');
  } catch (e) { return no(`the bake failed: ${e?.message ?? e}`); } finally { making = null; grid?.dispose(); touch(); }
}
const kept = new Map();   // volume id -> { key, say }: its stored bake's standing, for its card
/** What a volume's card says of its stored bake: '' none, 'stored', or why it is not used. Looked up when asked, answered when known. */
export function storedStatus(id) {
  const bake = state.st.entities?.[id]?.['gi-volume']?.bake; if (typeof bake !== 'string') return '';
  const was = kept.get(id), key = bake + replacedAt; if (was?.key === key) return was.say;
  kept.set(id, { key, say: was?.say ?? null }); const fold = foldOfView(state.st), vol = giVolumesOf(fold).find((v) => v.id === id);
  if (vol) void storedFor(fold, vol).then((r) => { const k = kept.get(id); if (k?.key === key) { k.say = r.why ?? 'stored'; bus.emit?.('gi-stored', id); } });
  return was?.say ?? null;
}
let replacedAt = 0;   // counts the world's changes, so a card asks again after one

let replans = 0;
async function replan() {
  replans++;   // GI off here, the dial off, or no gi-volume in the world: no fold (8 ms at 10k things, 39 ms at 50k)
  const level = giPref();
  const fold = failed || giSupport(renderer) || level === 'off' || !anyVolume(state.st) ? null : foldOfView(state.st), all = fold ? plansOf(fold, level) : [];
  let plans = all.length > GI_BOUNDS.grids ? nearestView(all, GI_BOUNDS.grids) : all;
  const keep = new Set(plans.map((p) => p.id)), n = GI_BOUNDS.grids;
  candidates = all.length > n ? all : [];
  refused = all.filter((p) => !keep.has(p.id)).map((p) => ({ id: p.id, why: `${n === 1 ? 'one grid' : `${n} grids`} a world, the nearest the view: ${plans.map((q) => q.id).join(', ')}` }));
  for (const id of [...live.keys()]) if (!keep.has(id)) drop(id);
  if (!plans.length) { job = null; baked = null; clearProxy(); proxyStats = null; return; }
  if (!await ready()) return;
  // a stored bake that is still the room's: nothing to bake. At its own probe counts, whatever this viewer's level
  const kept = plans.length === 1 && plans[0].bake ? await storedFor(fold, plans[0]) : null;
  if (kept?.bake) { showStored(plans[0], kept.bake); return; }
  const set = staticSet(plans.map((p) => boxOf(p)), GI_BOUNDS), sig = JSON.stringify([plans.map((p) => [p.id, p.center, p.q, p.size, p.counts, p.cube, p.bounces, p.falloff]), signatureOf(set)]);
  proxyStats = { meshes: set.meshes.length, lights: set.lights.length, cut: set.cut };
  if (sig === baked && plans.every((p) => live.has(p.id))) { for (const p of plans) live.get(p.id).plan = p; return; }   // the same room, baked or baking: at most its energy changed
  baked = sig; job = null;
  const queue = plans.map((plan) => {
    const key = JSON.stringify(plan.counts);   // the atlas's size: only new probe counts need a new grid
    let l = live.get(plan.id);
    let was = null;   // a new grid recompiles every lit material once (its light id); a rebake in place doesn't. A stored one keeps lighting the room until its successor can
    if (l && l.key !== key) { if (l.grid.userData.stored) { was = l.added ? l.grid : l.was; if (!l.added) freeGrid(l.grid); live.delete(plan.id); } else { was = l.was ?? null; l.was = null; drop(plan.id); } l = null; }
    if (!l) { l = { grid: new LPG(...plan.size, ...plan.counts), key, added: false, was }; live.set(plan.id, l); }
    place(l.grid, plan);   // moved or resized with the same counts: the same grid, in place (it shows its old bake there until the rebake lands)
    l.plan = plan; l.grid.falloff = plan.falloff;
    return { l, steps: bakeSteps(plan.counts[0] * plan.counts[1] * plan.counts[2], plan.bounces), i: 0 };
  });
  job = { proxy: buildProxy(set, toLocalOf(plans[0])), queue };   // one grid a world (GI_BOUNDS): one frame
}

function stepBake() {
  const own = making, cur = own ? own.item : job.queue[0];
  if (!own && (!cur || live.get(cur.l.plan.id) !== cur.l)) { job.queue.shift(); if (!job.queue.length) job = null; return; }
  const g = ask('gi', { gpu: true, waited }); if (!g) { waited++; return; } waited = 0;
  const t0 = performance.now(), s = cur.steps[cur.i++], far = Math.hypot(...cur.l.plan.size) + 20;
  cur.l.grid.intensity = 1;   // three's bounce pass reads it (_updateBounceGrid): a bake holds the room, not the hour or the volume's energy; updateGi sets both again below, before the frame draws
  try { cur.l.grid.bake(renderer, (own ?? job).proxy, { cubemapSize: cur.l.plan.cube, near: 0.05, far, ...s }); }
  catch (e) { if (own) own.done(e); else giOff(`bake failed: ${e?.message ?? e}`); return; }
  finally { spent('gi', performance.now() - t0, null, g); }
  if (own) { if (cur.i >= cur.steps.length) own.done(); return; }
  if (!cur.l.added && s.pass === 0 && s.start === cur.steps.length / (cur.l.plan.bounces + 1) - 1) show(cur.l);   // shown once every probe holds direct light
  if (cur.i >= cur.steps.length) { if (!cur.l.added) show(cur.l); job.queue.shift(); if (!job.queue.length) job = null; }
}

// ---- builder mode: every gi-volume's box, coloured by its state here ----
let building = false, outlineAt = 0;
const outlines = new Map();   // volume id -> { obj, key }
bus.on?.('build-mode', (on) => { building = !!on; outlineAt = 0; });
/** off (no live grid here: the dial, no support, a failed bake, or a nearer volume holds the one grid) | baking | stale (an edit, or a
 *  volume just placed, waits for its bake) | baked. */
export function volumeStatus(id) {
  const l = live.get(id);
  if (!l) return (dirtyAt || starting) && !failed && giPref() !== 'off' ? 'stale' : 'off';
  if (job?.queue.some((q) => q.l === l) || !l.added) return 'baking';
  return dirtyAt || starting ? 'stale' : 'baked';
}
function dropOutline(id) { giStatus.delete(id); const o = outlines.get(id); if (!o) return; o.obj.parent?.remove(o.obj); disposeGiBoxLines(o.obj); outlines.delete(id); }
function syncOutlines() {
  const es = state.st?.entities ?? {}, want = new Set(), hosts = building ? roomObjects() : null;
  if (building) for (const id in es) {
    const z = es[id]?.zone; if (es[id]?.['gi-volume'] === undefined || z?.shape !== 'box' || !v3(z.size)) continue;
    const host = hosts.get(id); if (!host) continue;
    const status = volumeStatus(id), key = `${z.size.join()}|${status}`, o = outlines.get(id); want.add(id);
    if (o && o.key === key && o.obj.parent === host) continue;
    dropOutline(id); const obj = giBoxLines(z.size, status); host.add(obj); outlines.set(id, { obj, key }); giStatus.set(id, status);
  }
  for (const id of [...outlines.keys()]) if (!want.has(id)) dropOutline(id);
}

/** The frame loop's step: start a debounced (re)bake once the room's static content settles (main.js's ready gate reads the same
 *  queue: pending(P.FAR)), bake one probe when the frame budget allows. */
export function updateGi() {
  if (globalThis.__gpuLost?.fired) return;   // a lost device draws nothing (gpulost.js)
  const t = performance.now();   // the view walked nearer another volume than the live one: replan (a quiet world only)
  if (candidates.length && !dirtyAt && !starting && t - viewCheckAt > 500) { viewCheckAt = t; if (nearestView(candidates, GI_BOUNDS.grids).some((p) => !live.has(p.id))) touch(); }
  const xr = renderer.xr?.isPresenting === true;
  if (xr) { /* hold: a grid already baked still draws */ }
  else if (making) stepBake();
  else if (dirtyAt && !starting && t - dirtyAt > QUIET_MS && !laneBusy() && pending(P.FAR) === 0 && state.hydrated && renderer.initialized !== false) startBake();
  else if (job) stepBake();
  for (const { grid, plan, was } of live.values()) grid.intensity = (was ?? grid).intensity = plan.intensity * glowScale();   // its lamps dim by day as the rig's do
  if ((building || outlines.size) && t - outlineAt > 250) { outlineAt = t; syncOutlines(); }
}
/** EW.gi: the dial, why GI is off here (null: it isn't), how many replans this page has run, each builder-mode outline's state, each grid, the volumes refused a grid (GI_BOUNDS.grids) and why, what
 *  the last proxy held and what its bounds cut, and the bake in progress (null when none). */
export const giDebug = () => ({ level: giPref(), off: failed ?? giSupport(renderer), replans, outlines: Object.fromEntries([...outlines].map(([id, o]) => [id, o.obj.userData.giOutline])),
  grids: [...live.values()].map((l) => ({ id: l.plan.id, counts: l.plan.counts, cube: l.plan.cube, shown: l.added, stored: !!l.grid.userData.stored })),
  refused: refused.map((r) => ({ ...r })), proxy: proxyStats && { ...proxyStats, cut: { ...proxyStats.cut } },
  making: making && `${making.item.i}/${making.item.steps.length}`,
  baking: job ? job.queue.map((q) => `${q.l.plan.id} ${q.i}/${q.steps.length}`) : null });
