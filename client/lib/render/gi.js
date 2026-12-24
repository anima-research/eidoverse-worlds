// gi — the world's baked bounce light: an irradiance probe volume (three r186's LightProbeGrid: L2 SH probes in one 3D texture)
// over a gi-volume (componentspec), as Godot's LightmapGI probes or Unity's probe volumes. A builder bakes it with the button on
// its card and it is stored (docs/design/STORED-GI-BAKE.md); a viewer whose Global illumination setting is on downloads what is
// stored and draws it, and never bakes. A bake sees a PROXY of the room (its opaque unskinned meshes at their world matrices and
// the placed lights near it), never the live scene: baking the live scene hung the page (render-lab 11-09, probes/gi-grid.js).
// No stored bake or the setting off (its default): three's grid code never loads and nothing is built.
// A STATIC lamp (light.bakeMode) is baked whole: its bounce as any lamp's, and its own light added to the probes by rays against
// the room's triangles (gidirect.js), since a probe's picture never holds the lamp itself. Where a viewer is shown that bake the
// lamp leaves the light rig (lightrig.js setBakedLamps), and where they are not (the setting off, no bake, a lamp changed since)
// it is drawn live: nobody stands in a lit room unlit. The same bake lays a LIGHTMAP over the room's still, flat-faced meshes
// (gilightmap.js): the static lamps' light and shadows texel by texel, where probes are too coarse. It is a second file the
// bake's own file names, fetched by whoever is shown the bake; a mesh it does not fit any more keeps the probes' light.
import { THREE, TSL, scene, camera, renderer, backendName } from '../core.js';
import { bus } from '../base.js';
import { state, onWorldChange } from '../state.js';
import { laneBusy } from './loadwork.js';
import { pending, P } from './scheduler.js';
import { ask, spent } from './framebudget.js';
import { glowScale, setBakedLamps } from './lightrig.js';
import { roomTriangles, lampsIn, addLampsToProbe, probeAt, fromHalf, toHalf } from './gidirect.js';
import { localGridNode, atlasOf, coefficientsOf } from './gigrid.js';
import { warmTwin, warmMeshes } from './twin-warm.js';
import { warmDepth } from './warmqueue.js';
import { aimOval } from './ovalspot.js';
import { discardNow } from './discard.js';
import { roomObjects, moves, staticSet } from './static-room.js';
import { settings } from '../settings.js';
import { giBoxLines, disposeGiBoxLines } from './gioutline.js';
import { foldOfView } from '../../../shared/zone.js';
import { encodeBake, readBake, giVolumesOf, settingsOf, roomThings, listFor, fitsBox, bakeStanding, bakedLamps, lampsToBake, MAX_LISTED, MAX_PROBES, MAX_BYTES as BAKE_MAX } from '../../../shared/gibake.js';
import { entityOf } from './syncgate.js';
import { decodeLightmap, MAX_BYTES as MAP_MAX } from '../../../shared/gilightmap.js';
import { sha256Bytes } from '../../../shared/protocol/hash.js';
import { mappable, meshesUnder, layout, cornersOf, light as lightTexels, makeShown, DENSITY } from './gilightmap.js';
import { encodeLightmap } from '../../../shared/gilightmap.js';
const giOn = () => settings.effective('gi.enabled');

// What one bake may hold, since a page builds and draws it: the strongest lights at the volume (each a real three light in every
// proxy material's shader; 16 is the most the rig ever lights at once), the largest meshes (each step draws them into six faces).
export const GI_BOUNDS = Object.freeze({ lights: 16, meshes: 256 });
const CUBE = 16;   // px a side of the six pictures each light probe takes

// ---- pure: what to bake ----
const MIN_EXTENT = 0.01;   // m: a side thinner than this is no room, and three divides by the grid's extent in every lit shader
/** The light probes along a volume's box, or null (no extent): on its faces and `spacing` apart, wider past MAX_PROBES. */
export function probeCounts({ size, spacing }) {
  if (!size.every((e) => e >= MIN_EXTENT)) return null;
  const countsAt = (s) => size.map((e) => Math.max(2, Math.round(e / s) + 1));
  let s = spacing, counts = countsAt(s);
  while (counts[0] * counts[1] * counts[2] > MAX_PROBES) counts = countsAt(s *= 1.1);
  return counts;
}
/** How far past its box a grid fades out, m: one probe cell (a room's floor and walls are on its faces), plus the zone's blend. */
export const falloffOf = ({ size, blend }, counts) => Math.max(...size.map((e, i) => e / (counts[i] - 1))) + blend;

/** The ranged bake (LightProbeGrid.bake's start/count/pass), one probe a step: pass 0 over every probe, then each bounce. */
export function bakeSteps(total, bounces) {
  const out = [];
  for (let pass = 0; pass <= bounces; pass++) for (let start = 0; start < total; start++) out.push({ start, count: 1, pass });
  return out;
}

/** Can three's grid work here? null, or why not. It is node-based (a WebGPURenderer, either backend); on WebGL 2 the
 *  cube captures and the SH batch are float render targets. */
export function giSupport(r) {
  if (r?.isWebGPURenderer !== true) return "three's LightProbeGrid bakes with a WebGPURenderer only";
  if (r.backend?.isWebGLBackend && !r.backend.extensions?.has?.('EXT_color_buffer_float')) return 'WebGL 2 without EXT_color_buffer_float: the bake renders into float targets';
  return null;
}

// ---- the grid's light node ----
// three r186's LightProbeGridNode keeps the grid's box, resolution, intensity and falloff as plain uniform()s, which land in
// the per-OBJECT uniform group, and three refreshes that group for a material with no nodes of its own (every glTF model's
// plain MeshStandardMaterial) only when the object, its material or its geometry changes (NodeMaterialObserver.needsRefresh).
// updateGi dims the grid by day every frame: a model first drawn by day kept the day's 0.0012 at night, one first drawn at
// night kept 1 by day (render-lab 11-23: 23 of 25 model meshes; night frame luma 40.86 after a day preview, 45.55 without).
// The render group is where three keeps a light's own values (AnalyticLightNode's colour): refreshed every render.
// These are three's PRIVATE field names (LightProbeGridNode.js, r186); gi-test W2 reads three's file for them, and ready() asks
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

// ---- the grid that lights the room ----
// One a viewer, the volume nearest the view (Bevy, where textures can't be bound in arrays, takes "only the closest irradiance
// volume to the view"): a grid is a Light, one 3D texture sampled seven times in every lit fragment shader, where 16 a stage is
// the ceiling, and an id in every lit pipeline's key.
let lit = null, coming = null;   // { id, bake, grid, energy, dark? }: in the scene (dark: it lights nothing); and its successor, while the programs it needs are made
let dirty = false, plannedAt = -Infinity, retryAt = Infinity, starting = false, LPG = null, failed = null, replans = 0;
let candidates = [], wanted = null, viewCheckAt = 0;   // the volumes with a bake to draw; the one chosen; when the view was last asked
let chain = new Set();   // every volume and what it hangs under: a change to any may move or change one
const PLAN_MS = 250, RETRY_MS = 30000;   // a dragged volume follows at this pace; a server that was down is asked again after
const touch = () => { dirty = true; };
/** World → the volume's frame: its shift and turn, never its scale (the size has that). */
const toLocalOf = (v) => new THREE.Matrix4().compose(new THREE.Vector3(...v.center), new THREE.Quaternion(...v.q).normalize(), new THREE.Vector3(1, 1, 1)).invert();
/** The world box that holds a volume's turned one. */
export const worldBox = (v) => new THREE.Box3().setFromCenterAndSize(new THREE.Vector3(), new THREE.Vector3(...v.size)).applyMatrix4(toLocalOf(v).invert());
let changes = 0;   // counts what may change a bake's standing, so a card asks again after one
onWorldChange((ev) => {
  if (ev.type === 'world') return;
  if (ev.type === 'reset') { clear(); candidates = []; chain = new Set(); }
  if (ev.type !== 'change' || !(ev.what === 'pose' || ev.what === 'born') || !moves(ev.id)) changes++;
  if (ev.type !== 'change' || chain.has(ev.id) || state.st.entities?.[ev.id]?.['gi-volume'] !== undefined) touch();
  if (ev.type !== 'change' || lampChain.has(ev.id) || state.st.entities?.[ev.id]?.light !== undefined) lampChanges++;   // a lamp, or what one hangs under
  if (ev.type !== 'change' || mapChain.has(ev.id)) mapChanges++;   // a thing that wears the lightmap, or what one hangs under
});
settings.subscribe('gi.enabled', () => { touch(); bus.emit?.('gi-status'); });

/** A grid's box (three's LightProbeGrid: width/height/depth, and the box its node reads), about its own origin; where that is, `toLocal`. */
function place(grid, vol, counts) {
  [grid.width, grid.height, grid.depth] = vol.size; grid.falloff = falloffOf(vol, counts);
  grid.userData.toLocal = toLocalOf(vol); grid.updateMatrixWorld(true); grid.updateBoundingBox?.();
}
function free(l) { if (!l) return; l.shown?.free(); l.shown = null; scene.remove(l.grid); l.grid.texture?.dispose?.(); l.grid.texture = null; l.grid.dispose(); }
function clear() { free(lit); free(coming); lit = coming = null; lampsNow(); }
// ---- the lightmap of the bake in the scene ----
const maps = new Map();   // address -> a promise of {map} | {error}
function mapOf(address) {
  if (!maps.has(address)) {
    const got = (async () => { try {
      const r = await fetch(`/eido/sha256/${address.slice(7)}`); if (!r.ok) { maps.delete(address); return { error: 'its lightmap is not on this server' }; }
      const bytes = new Uint8Array(await r.arrayBuffer()); if (bytes.length > MAP_MAX) return { error: 'its lightmap is too big to be one' };
      const t0 = performance.now(), sub = globalThis.crypto?.subtle;   // megabytes: hashed off the page's thread where the browser can
      const hex = sub ? Array.from(new Uint8Array(await sub.digest('SHA-256', bytes)), (b) => b.toString(16).padStart(2, '0')).join('') : sha256Bytes(bytes);
      if (`sha256:${hex}` !== address) return { error: 'its lightmap is not the file it names' };
      mapMs = performance.now() - t0;
      const map = decodeLightmap(bytes); return map.error ? { error: map.error } : { map };
    } catch { maps.delete(address); return { error: 'its lightmap could not be fetched' }; } })();
    maps.set(address, got); if (maps.size > 4) maps.delete(maps.keys().next().value);
  }
  return maps.get(address);
}
// mapChanges counts what may change which meshes wear the lightmap: a change to a thing that has worn it (or to what one hangs
// under), never a person walking by: working the room's hashes out again is tens of milliseconds in a big room.
const stamps = { grid: 0, map: 0 };   // when the grid joined the scene and when the lightmap last went on or off a mesh (ms, performance.now): for whoever times a freeze
let mapChanges = 0, mapAt = -1, mapAsked = 0, mapFull = 0, mapHeld = false, mapThings = null, mapChain = new Set(), mapMs = 0;   // held: a bake is looking at the room
async function mapNow() {
  const l = lit; if (!l?.file.lightmap || l.shown) return;
  const f = await mapOf(l.file.lightmap); if (lit !== l || l.shown) return;
  if (f.error) { l.mapError = f.error; return; }
  const t0 = performance.now(); l.map = f.map; l.shown = makeShown(f.map, mapHeld ? null : (stands) => Promise.all([warmMeshes(stands, () => lit === l), warmDepth('lightmap', () => (lit === l ? stands.filter((x) => x.castShadow) : []))])); l.mapped = 0; mapAt = -1; mapThings = null; mapChain = new Set(); mapMs += performance.now() - t0;
}
/** Put the shown lightmap on the meshes it was made for, as the room stands: a thing changed since has another hash, so its
 *  meshes get their own geometry and material back and are lit by the probes. Models arrive late, so it is asked again. */
function mapSync(t) {
  const l = lit; mapAsked = t; if (mapHeld) { l.shown.sync([]); l.mapped = l.shown.count(); return; }
  // again when such a thing changed; and every 10 s while a mesh the file names has no thing here (one changed before this page came, and may be put back)
  if (mapAt !== mapChanges || !mapThings || (l.unmatched && t - mapFull > 10000)) {
    const fold = foldOfView(state.st), vol = giVolumesOf(fold).find((v) => v.id === l.id), es = state.st.entities ?? {}; mapThings = new Map(vol ? roomThings(fold, vol).map((x) => [x.hash, x.id]) : []); mapAt = mapChanges; mapFull = t;
    l.unmatched = false; for (const e of l.map.meshes) { const id = mapThings.get(e.thing); if (id == null) { l.unmatched = true; continue; } for (let k = id; k && !mapChain.has(k); k = es[k]?.parent?.to) mapChain.add(k); }
  }
  const objs = roomObjects(), roots = new Set([...objs.values()].filter(Boolean)), wanted = [], under = new Map();
  for (const e of l.map.meshes) {
    const id = mapThings.get(e.thing), obj = id != null ? objs.get(id) : null; if (!obj?.parent) continue;
    if (!under.has(obj)) under.set(obj, meshesUnder(obj, roots)); const mesh = under.get(obj)[e.nth]; if (mesh) wanted.push({ mesh, uv: e.uv });
  }
  l.shown.sync(wanted); const n = l.shown.count(); if (n !== l.mapped) stamps.map = Math.round(performance.now()); l.mapped = n;
}
// ---- the static lamps the grid in the scene holds ----
const lampKey = (id) => `complight:${id}`;   // realize/models.js's request for a thing's light
let lampChanges = 0, lampsAt = -1, lampsAsked = 0, lampChain = new Set(), lampsMs = 0;
/** Tell the rig which lamps the shown bake holds (none: no grid, or no static lamp in the world). Asked again when a lamp, or
 *  something one hangs under, changes: never for a person walking by. */
function lampsNow() {
  const t0 = performance.now(), es = state.st.entities ?? {}; lampsAt = lampChanges; lampsAsked = t0; lampChain = new Set();
  let any = false;
  if (lit?.file.direct?.length) for (const id in es) if (es[id]?.light?.bakeMode === 'static') { any = true; for (let k = es[id].parent?.to; k && !lampChain.has(k); k = es[k]?.parent?.to) lampChain.add(k); }
  if (!any || lit.dark) { if (lit) lit.lamps = 0; setBakedLamps(null); return; }   // dark: its lamps are drawn live again
  const fold = foldOfView(state.st), vol = giVolumesOf(fold).find((v) => v.id === lit.id), ids = vol ? bakedLamps(roomThings(fold, vol), lit.file) : [];
  lit.lamps = ids.length; setBakedLamps(ids.length ? new Set(ids.map(lampKey)) : null); lampsMs = performance.now() - t0;
}
/** Nothing to show: the grid lights nothing at once and stays in the scene until the page is left. A light fewer is another
 *  program for every lit material, built in one frame: switching GI off froze a room for 1.5 to 5 s, and making the programs
 *  ahead still left 3.7 s of it with a person there (12-23, RTX 4080). Dark, it costs its texture reads. */
// So do its static lamps and its lightmap: the lamps are drawn live again at once (the rig brings its parked slots back with their
// programs made ahead, and the cluster grid lights the lamps meanwhile), and the lightmap stays on its meshes at no light:
// taking it off is another program for each of their materials.
function darken() { free(coming); coming = null; if (lit && !lit.dark) { lit.dark = true; lampsNow(); } }
function show(vol, bake) {
  const is = (l) => l?.id === vol.id && l.bake === vol.bake;
  if (coming && !is(coming)) { free(coming); coming = null; }
  const at = is(lit) ? lit : coming;
  if (at) { place(at.grid, vol, bake.counts); at.energy = vol.energy; const was = at.dark; at.dark = false; if (at === lit) { lampsNow(); if (was) void mapNow(); } return; }
  const grid = new LPG(...vol.size, ...bake.counts); grid.texture = atlasOf(bake); place(grid, vol, bake.counts);
  // one light more or less is another program for every lit material: they are made ahead (twin-warm.js), while what lit the room goes on
  const next = coming = { id: vol.id, bake: vol.bake, file: bake, grid, energy: vol.energy, lamps: 0 };
  void warmTwin({ light: grid, without: lit?.grid ?? null }, () => coming === next).catch(() => {}).then(() => { if (coming === next) { free(lit); lit = next; coming = null; scene.add(grid); stamps.grid = Math.round(performance.now()); lampsNow(); void mapNow(); } });
}
// off for this page, and said where the capture rig looks (giDebug().off): what throws once throws every time
function giOff(why) {
  failed = `${why} (${backendName?.() ?? '?'})`;
  console.warn(`[gi] ${failed}; bounce light off on this page`); clear();
}
/** The volume nearest the view: the one it stands in (the smallest, where boxes nest), else the nearest box. The one chosen holds
 *  its ground for a metre, so a doorway does not flip-flop between two rooms. */
const _eye = new THREE.Vector3();
function nearestView(vols) {
  camera.getWorldPosition(_eye);
  const far = (v) => { const d = worldBox(v).distanceToPoint(_eye); return v.id === wanted ? Math.max(0, d - 1) : d; }, room = (v) => v.size[0] * v.size[1] * v.size[2];
  return vols.map((v) => ({ v, d: far(v) })).sort((a, b) => a.d - b.d || room(a.v) - room(b.v))[0]?.v ?? null;
}
/** three's grid code, loaded and its light node known to the renderer: before the first bake, since three's bake registers its own when none is. */
async function ready() {
  if (LPG) return true;
  const Grid = (await import('three/addons/lighting/LightProbeGrid.js')).LightProbeGrid;
  const { LightProbeGridNode } = await import('three/addons/tsl/lighting/LightProbeGridNode.js');
  const why = gridNodeProblem(LightProbeGridNode); if (why) { giOff(why); return false; }
  if (!LPG) { renderer.library.addLight(sharedGridNode(LightProbeGridNode, TSL.renderGroup), Grid); LPG = Grid; }
  return true;
}

const files = new Map();   // address -> what it holds, or a promise of it: {bake} | {error}. A few: a world's rooms, not its history
/** A stored bake's file, fetched once and checked against its name. A server that is down is asked again (`later`). */
function fileOf(address) {
  if (!files.has(address)) {
    const missed = (error, later) => { if (files.get(address) === got) files.delete(address); return { error, later }; };
    const got = (async () => { try {
      const r = await fetch(`/eido/sha256/${address.slice(7)}`); if (!r.ok) return missed('its file is not on this server', r.status >= 500);
      const bytes = new Uint8Array(await r.arrayBuffer()); return bytes.length > BAKE_MAX ? { error: 'its file is too big to be a bake' } : readBake(bytes, address);   // before hashing it: the address may name any stored file
    } catch { return missed('its file could not be fetched', true); } })();
    files.set(address, got); if (files.size > 8) files.delete(files.keys().next().value);
  }
  return files.get(address);
}
/** Draw what is stored for the volume nearest the view. An out of date bake is drawn, as Godot and Unity draw one; one made for a
 *  box of another size is not, since its light probes would stand in the wrong places. */
async function replan() {
  dirty = false; retryAt = Infinity; replans++;   // the setting off, or no gi-volume in the world: no fold (8 ms at 10k things, 39 ms at 50k)
  const on = giOn() && !failed && !giSupport(renderer), es = state.st.entities; chain = new Set();
  if (on) for (const id in es) if (es[id]?.['gi-volume'] !== undefined) for (let k = id; k && !chain.has(k); k = es[k]?.parent?.to) chain.add(k);
  candidates = chain.size ? giVolumesOf(foldOfView(state.st)).filter((v) => v.bake && v.energy > 0 && probeCounts(v)) : [];
  const vol = nearestView(candidates); wanted = vol?.id ?? null;
  if (!vol) { darken(); return; }
  if (!await ready()) return;
  const f = await fileOf(vol.bake); if (dirty) return;   // the world moved on meanwhile: this runs again
  if (f.later) retryAt = performance.now() + RETRY_MS;
  if (f.error || !fitsBox(f.bake, vol)) darken(); else show(vol, f.bake);
}

// ---- the bake: a builder's button (edit/gi-card.js) ----
let making = null, waited = 0;   // { id, vol, grid, room, steps, i, done(error?) }
/** The room as it stands round the volume (gigrid.js), copied: {meshes, lights} of static-room.js. */
function roomCopy({ meshes, lights }, toLocal) {
  const sc = new THREE.Scene(); sc.background = new THREE.Color(0, 0, 0);
  for (const x of meshes) {
    const m = x.isInstancedMesh ? new THREE.InstancedMesh(x.geometry, x.material, x.count) : new THREE.Mesh(x.geometry, x.material);
    if (x.isInstancedMesh) m.instanceMatrix.copy(x.instanceMatrix);
    m.matrixAutoUpdate = false; m.frustumCulled = false; m.matrix.multiplyMatrices(toLocal, x.matrixWorld); sc.add(m);
  }
  const ovals = lights.some((L) => L.oval);
  const aim = (l, L) => {
    l.color.set(L.color); l.intensity = L.intensity; l.distance = L.range; l.decay = L.decay; l.position.copy(L.pos).applyMatrix4(toLocal);
    if (L.spot) { l.angle = L.spot.angle; l.penumbra = L.spot.angle > 0 ? Math.min(1, Math.max(0, (L.spot.angle - (L.spot.inner ?? 0)) / L.spot.angle)) : 0; l.target.position.copy(L.pos).add(L.dir).applyMatrix4(toLocal); if (ovals) aimOval(l, L.oval ?? null, new THREE.Quaternion().setFromRotationMatrix(toLocal).multiply(L.turn)); }
    l.updateMatrixWorld(true); l.target?.updateMatrixWorld(true);
  };
  const born = (spot) => { const l = spot ? new THREE.SpotLight() : new THREE.PointLight(); sc.add(l); if (spot) { sc.add(l.target); if (ovals) aimOval(l, null); } l.intensity = 0; return l; };
  if (lights.length <= GI_BOUNDS.lights) for (const L of lights) aim(born(!!L.spot), L);
  else {
    // more lamps than one picture can be lit by: each probe's picture is lit by the lamps strongest where it stands. The pool's
    // make-up is fixed for the whole bake (how many of each kind is in every proxy material's program)
    const kinds = [lights.filter((L) => !L.spot), lights.filter((L) => L.spot)].map((ls) => ls.map((L) => ({ L, at: L.pos.clone().applyMatrix4(toLocal) })));
    const spots = Math.min(kinds[1].length, Math.max(GI_BOUNDS.lights / 2, GI_BOUNDS.lights - kinds[0].length)), pool = [GI_BOUNDS.lights - spots, spots].map((n, k) => Array.from({ length: n }, () => born(k === 1)));
    const here = (x, p) => { const d = Math.max(0.5, x.at.distanceTo(p)); return d >= x.L.range ? 0 : (Number.isFinite(x.L.intensity) ? x.L.intensity : 0) / d ** 2; };
    sc.userData.relight = (p) => kinds.forEach((ls, k) => { const best = ls.map((x) => [here(x, p), x]).sort((a, c) => c[0] - a[0]); pool[k].forEach((l, i) => { if (best[i]?.[0] > 0) aim(l, best[i][1].L); else l.intensity = 0; }); });
  }
  sc.updateMatrixWorld(true); return sc;
}
/** Bake volume `id` and store it on the thing (nothing else calls this). `write(bake, {dry?})` asks the world, `upload(bytes)` keeps
 *  the file and gives its address. Resolves with what to tell them: {ok, say}. */
export async function bakeVolume(id, { write, upload }) {
  const no = (say) => ({ ok: false, say }), here = () => { const fold = foldOfView(state.st); return { fold, vol: giVolumesOf(fold).find((v) => v.id === id) }; };
  if (making) return no('a bake is already running');
  const cant = failed ?? giSupport(renderer); if (cant) return no(`this browser can't bake: ${cant}`);
  if (renderer.xr?.isPresenting) return no('not while you are in VR');
  if (laneBusy() || pending(P.FAR) > 0) return no('the room is still loading: try again when it has');
  const { fold, vol } = here(), counts = vol && probeCounts(vol); if (!counts) return no('this volume has no size to bake, or is switched off');
  mapHeld = true; if (lit?.shown) mapSync(performance.now());   // a bake sees the room's own geometry and materials, never a lightmap that is on them
  const bakeIt = making = { id, vol, counts, i: 0, steps: bakeSteps(counts[0] * counts[1] * counts[2], vol.bounces) }; bus.emit?.('gi-status', id);
  try {
    const may = await write(`sha256:${'0'.repeat(64)}`, { dry: true }); if (!may.ok) return no(may.refused?.reason ?? 'the world refused it');   // asked before anything is baked or uploaded
    if (!await ready()) return no(failed);
    const set = staticSet([worldBox(vol)], { meshes: GI_BOUNDS.meshes, lights: Infinity }, (L) => L.bakeMode !== 'disabled'), seen = new Set([...set.meshes, ...set.lights.map((L) => L.obj)].map((o) => o && entityOf(o)).filter(Boolean));
    // a bake is drawn at one brightness: at noon too when every lamp in it burns by day, else dimmed by day. In a room with both kinds a
    // static lamp that burns by day is baked as a dynamic one is, and drawn live: baked whole it went dark at noon
    const burns = set.lights.length > 0 && set.lights.every((L) => !L.dayAware);
    // the static lamps: those the world's data says stand in the box AND the page has as lights (only what is traced is named in the file)
    const things = roomThings(fold, vol), whole = lampsToBake(things).map((t) => ({ ...t, L: set.lights.find((L) => L.key === lampKey(t.id)) })).filter((t) => t.L), fixed = whole.filter((t) => t.L.dayAware !== burns); if (fixed.length) bakeIt.late = 0;
    const listed = listFor(vol, things, seen); if (listed.length > MAX_LISTED) return no(`too many things in it (${listed.length}, at most ${MAX_LISTED})`);
    const grid = new LPG(...vol.size, ...counts); place(grid, vol, counts);
    await new Promise((ok, bad) => { Object.assign(bakeIt, { grid, room: roomCopy(set, toLocalOf(vol)), done: (e) => (e ? bad(e) : ok()) }); });
    let sh = await coefficientsOf(grid), map = null;
    if (fixed.length) {
      const got = await lampLight(sh, vol, counts, set, fixed.map((t) => t.L), bakeIt); sh = got.sh;
      map = await lightmapFor(vol, counts, set, things, got, bakeIt); if (map) map.address = await upload(map.bytes, 'gi-lightmap');
    }
    const bytes = encodeBake({ counts, settings: settingsOf(vol), listed, sh, direct: [...new Set(fixed.map((t) => t.hash))].sort(), lightmap: map?.address ?? null, burns });
    if (!here().vol) return no('the volume is gone');   // a room that changed meanwhile is stored as it was, and reads as out of date
    const r = await write(await upload(bytes)); if (!r.ok) return no(r.refused?.reason ?? 'the world refused it');
    settling = unseen() ? 0 : performance.now();
    return { ok: true, say: `baked: ${counts.join(' × ')} light probes, ${(bytes.length / 1024).toFixed(1)} KB${fixed.length ? `, ${fixed.length} static lamp${fixed.length > 1 ? 's' : ''} whole${map ? `, a ${map.width} × ${map.height} lightmap on ${map.meshes} still thing${map.meshes > 1 ? 's' : ''} (${(map.bytes.length / 1024).toFixed(0)} KB${map.density < DENSITY ? `, ${map.density.toFixed(1)} texels a metre to fit` : ''})` : ', no lightmap (nothing flat-faced stands in the box)'}` : ''}${whole.length > fixed.length ? `, ${whole.length - fixed.length} drawn live since they burn by day and other lamps here don't` : ''}${set.lights.length > GI_BOUNDS.lights ? `. Of its ${set.lights.length} lamps each light probe has the bounce of the ${GI_BOUNDS.lights} strongest there` : ''}${unseen() ? `. You don't see it: ${unseen()}` : ''}` };
  } catch (e) { return no(`the bake failed: ${e?.message ?? e}`); } finally {
    bakeIt.room?.traverse((o) => { if (o.isMesh) discardNow(o); }); bakeIt.grid?.dispose(); making = null; mapHeld = false; mapAsked = 0; bus.emit?.('gi-status', id);
  }
}
/** Add the static lamps' own light to a finished grid's coefficients (stored order), a few milliseconds a turn so the page lives. */
async function lampLight(half, vol, counts, set, lights, bakeIt) {
  const toLocal = toLocalOf(vol), ids = set.meshes.map((x) => entityOf(x)), own = (L) => { const id = L.obj && entityOf(L.obj); return id == null ? null : new Set(ids.flatMap((e, i) => (e === id ? [i] : []))); };
  const room = roomTriangles(set.meshes, toLocal), lamps = lampsIn(lights, toLocal, own), bounce = fromHalf(half), sh = bounce.slice(), n = counts[0] * counts[1] * counts[2];
  for (let i = 0, t = performance.now(); i < n; i++) {
    addLampsToProbe(sh, i, { size: vol.size, counts }, lamps, room);
    if (performance.now() - t > 12) { bakeIt.late = 0.3 * i / n; bus.emit?.('gi-status', bakeIt.id); await new Promise((go) => setTimeout(go, 0)); t = performance.now(); }
  }
  bakeIt.late = 0.3; return { sh: toHalf(sh), bounce, room, lamps, toLocal };
}
/** The room's lightmap (gilightmap.js): {bytes, width, height, density, meshes} or null when no still mesh of flat faces stands in the box. */
async function lightmapFor(vol, counts, set, things, { bounce, room, lamps, toLocal }, bakeIt) {
  const objs = roomObjects(), roots = new Set([...objs.values()].filter(Boolean)), hashOf = new Map(things.map((x) => [x.id, x.hash])), under = new Map();
  const found = set.meshes.filter(mappable).map((mesh) => { const id = entityOf(mesh), obj = id != null ? objs.get(id) : null; if (!obj || !hashOf.has(id)) return null;
    if (!under.has(obj)) under.set(obj, meshesUnder(obj, roots)); return { mesh, thing: hashOf.get(id), nth: under.get(obj).indexOf(mesh) }; }).filter((f) => f && f.nth >= 0);
  const plan = layout(found, toLocal, vol.size); if (!plan) return null;
  const work = lightTexels(plan, room, lamps, { sh: bounce, counts, size: vol.size, falloff: falloffOf(vol, counts) }); let step, t = performance.now();
  while (!(step = work.next()).done) if (performance.now() - t > 12) { bakeIt.late = 0.3 + 0.7 * step.value; bus.emit?.('gi-status', bakeIt.id); await new Promise((go) => setTimeout(go, 0)); t = performance.now(); }
  bakeIt.late = 1;
  return { bytes: encodeLightmap({ width: plan.width, height: plan.height, density: plan.density, meshes: plan.meshes.map((m) => ({ thing: m.thing, nth: m.nth, uv: cornersOf(m, plan) })), texels: step.value }), width: plan.width, height: plan.height, density: plan.density, meshes: plan.meshes.length };
}
function stepBake() {
  const g = ask('gi', { gpu: true, waited }); if (!g) { waited++; return; } waited = 0;
  const m = making, t0 = performance.now();
  m.grid.intensity = 1;   // three's bounce pass reads it: a bake holds the room, not the hour or the volume's energy
  if (m.room.userData.relight) { const [nx, , nz] = m.counts, i = m.steps[m.i].start; m.room.userData.relight(probeAt(m.vol.size, m.counts, i % nx, Math.floor(i / (nx * nz)), Math.floor(i / nx) % nz, _eye)); }   // three's order of probes (LightProbeGrid._captureProbes): x, then z, then y
  try { m.grid.bake(renderer, m.room, { cubemapSize: CUBE, near: 0.05, far: Math.hypot(...m.vol.size) + 20, ...m.steps[m.i++] }); }
  catch (e) { m.done(e); return; }
  finally { spent('gi', performance.now() - t0, null, g); }
  if (m.i % Math.ceil(m.steps.length / 20) === 0) bus.emit?.('gi-status', m.id);
  if (m.i >= m.steps.length) m.done();
}

// ---- where a volume's bake stands, for the builder ----
let settling = 0;   // when this page stored a bake, until it draws it: fetched, and every lit material made again
/** What this page is doing about baked light, for the builder's status line: {baking: 0..1}, {showing: true}, or null. */
export const giWork = () => (making ? { baking: making.steps ? making.i / making.steps.length : 0 } : settling ? { showing: true } : null);
/** Why this viewer is shown no baked light at all, or null. */
const unseen = () => (giOn() ? failed ?? giSupport(renderer) : 'Global illumination is off');
const known = new Map();   // volume id -> { key, at, standing }
/** {is: 'none' | 'baking' | 'baked' | 'stale' | 'refused', why?, done? (0..1), unseen?} (shared/gibake.js bakeStanding), or null until its file is here. Asked again
 *  at most once a second while the world changes; 'gi-status' says when the answer is another. */
export function bakeStatus(id) {
  if (making?.id === id) return { is: 'baking', done: making.late === undefined ? making.i / making.steps.length : 0.8 * (making.i / making.steps.length) + 0.2 * making.late };
  const bake = state.st.entities?.[id]?.['gi-volume']?.bake; if (typeof bake !== 'string') return { is: 'none' };
  const was = known.get(id), key = bake + changes, now = performance.now(), say = (s) => s && { ...s, unseen: unseen() };
  if (was && (was.key === key || (was.bake === bake && now - was.at < 1000))) return say(was.standing);
  const k = { key, bake, at: now, standing: was?.bake === bake ? was.standing : null }; known.set(id, k);
  void fileOf(bake).then((f) => { if (known.get(id) !== k) return; const s = bakeStanding(foldOfView(state.st), id, f); if (f.later) k.key = null; if (s.is !== k.standing?.is || s.why !== k.standing?.why) { k.standing = s; bus.emit?.('gi-status', id); } });
  return say(k.standing);
}
/** The GI volume the light on `id` is baked by: the smallest whose box holds it, or null. */
export function volumeOver(id) {
  const at = roomObjects()?.get(id)?.getWorldPosition(new THREE.Vector3()); if (!at) return null;
  const size = (v) => v.size[0] * v.size[1] * v.size[2];
  return giVolumesOf(foldOfView(state.st)).filter((v) => worldBox(v).containsPoint(at)).sort((a, b) => size(a) - size(b))[0]?.id ?? null;
}
// builder mode: every gi-volume's box, coloured by where its bake stands
let building = false, outlineAt = 0;
const outlines = new Map();   // volume id -> { obj, key }
bus.on?.('build-mode', (on) => { building = !!on; outlineAt = 0; });
function dropOutline(id) { const o = outlines.get(id); if (!o) return; o.obj.parent?.remove(o.obj); disposeGiBoxLines(o.obj); outlines.delete(id); }
function syncOutlines() {
  const es = state.st?.entities ?? {}, want = new Set(), hosts = building ? roomObjects() : null;
  if (building) for (const id in es) {
    const z = es[id]?.zone; if (es[id]?.['gi-volume'] === undefined || z?.shape !== 'box' || !(Array.isArray(z.size) && z.size.length === 3 && z.size.every(Number.isFinite))) continue;
    const host = hosts.get(id); if (!host) continue;
    const is = bakeStatus(id)?.is ?? 'none', key = `${z.size.join()}|${is}`, o = outlines.get(id); want.add(id);
    if (o && o.key === key && o.obj.parent === host) continue;
    dropOutline(id); const obj = giBoxLines(z.size, is); host.add(obj); outlines.set(id, { obj, key });
  }
  for (const id of [...outlines.keys()]) if (!want.has(id)) dropOutline(id);
}

/** The frame loop's step: show what is stored when the volumes, the setting or the view changed; bake one probe when the frame
 *  budget allows. Neither while a headset session presents: a grid that is there goes on lighting the room. */
export function updateGi() {
  if (globalThis.__gpuLost?.fired) return;   // a lost device draws nothing (gpulost.js)
  const t = performance.now(), xr = renderer.xr?.isPresenting === true;
  if (candidates.length > 1 && !starting && t - viewCheckAt > 500) { viewCheckAt = t; if (nearestView(candidates).id !== wanted) touch(); }
  if (!xr && making?.room && making.i < making.steps.length) stepBake();
  if (!xr && (dirty || t > retryAt) && !starting && t - plannedAt > PLAN_MS && state.hydrated && renderer.initialized !== false) {
    starting = true; plannedAt = t; void replan().catch((e) => giOff(`bounce light failed: ${e?.message ?? e}`)).finally(() => { starting = false; });
  }
  if (settling && !dirty && !starting && !coming && t - settling > 500) { settling = 0; bus.emit?.('gi-status'); }
  const shine = !lit || lit.dark ? 0 : lit.energy * (lit.file.burns ? 1 : glowScale());   // its lamps dim by day as the rig's do
  if (lit) lit.grid.intensity = shine;
  if (lit && lampsAt !== lampChanges && t - lampsAsked > 500) lampsNow();
  if (lit?.shown) { lit.shown.intensity(shine); if (t - mapAsked > (mapAt !== mapChanges ? 250 : 1000)) mapSync(t); }
  if ((building || outlines.size) && t - outlineAt > 250) { outlineAt = t; syncOutlines(); }
}
/** EW.gi: the setting, why GI is off here (null: it isn't), how many replans this page has run, each builder-mode outline's state,
 *  the grid in the scene, the one on its way, and the bake in progress (null when none). */
export const giDebug = () => ({ on: giOn(), off: failed ?? giSupport(renderer), replans, outlines: Object.fromEntries([...outlines].map(([id, o]) => [id, o.obj.userData.giOutline])),
  grid: lit && !lit.dark && { id: lit.id, counts: lit.grid.resolution.toArray(), lamps: lit.lamps },
  lightmap: lit?.map ? { size: [lit.map.width, lit.map.height], density: lit.map.density, meshes: lit.map.meshes.length, on: lit.mapped ?? 0, ms: +mapMs.toFixed(0) } : lit?.mapError ?? null, lampsMs: +lampsMs.toFixed(1), stamps: { ...stamps }, dark: lit?.dark === true, coming: coming?.id ?? null, making: making && `${making.i}/${making.steps.length}` });
