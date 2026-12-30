// test/stubs/lod-client-stub.mjs — the realizer's dependency cone, stubbed for
// test/client/lod-client-test.ts. client/lib/realize/models.js is REAL there; so
// are lod-policy.js, models-field.js, state.js (the fold), scheduler.js and
// base.js (the bus). This one file stands in for:
//
//   core.js      a WebGPURenderer at import time — here a bare scene and camera
//   assets.js    the loader — the WIRE truth (askFor) decides the tier a load
//                IS, a pretend sequencer answers a stamped variant when it
//                "baked" one and the original otherwise, and the test can
//                HOLD every load open and release it by hand, so a tier swap
//                can be caught mid-flight
//   colliders.js / light-rig.js / light-gizmo.js — recorded, never built
//   world.js     its maps only (entities, mounts, edit holds, findPart)
//
// Every side effect the test asserts on is a plain array or Map here.
import { KTX2_KEY } from '../../shared/ktx2.js';   // the stub publishes the REAL generation — a literal here went stale on the 3→4 bump
import { LOD_RECIPE } from '../../server/store-variants.ts';   // …and the REAL recipe: the literal here went stale when #205 derived it
import * as THREE_ from '../../client/node_modules/three/build/three.module.js';
import { askFor, tierOf } from '../../client/lib/render/lod-policy.js';
import { state } from '../../client/lib/state.js';
import { recordComponents } from '../../shared/protocol/view.js';
import { bus } from '../../client/lib/base.js';

// ---- core.js ----------------------------------------------------------------
// makePlaceholder wants the node material class from three/webgpu; the
// stand-in's material is never rendered here
export const THREE = { ...THREE_, MeshBasicNodeMaterial: THREE_.MeshBasicMaterial, LineBasicNodeMaterial: THREE_.LineBasicMaterial, MeshStandardNodeMaterial: THREE_.MeshStandardMaterial };
export const scene = new THREE_.Scene();
export const camera = new THREE_.PerspectiveCamera();
export const renderer = { info: { memory: { total: 0 } }, domElement: null };
export const reports = [];
export const report = (where, e) => { reports.push({ where, e }); };
export const CONFIG = {};

// ---- assets.js --------------------------------------------------------------
/** The pretend sequencer + browser: what /version published, whether this
 *  "browser" transcodes KTX2, and which libs have a baked variant. Mutable —
 *  a section flips them and spawns fresh placements. */
export const server = { key: KTX2_KEY, recipe: LOD_RECIPE, capable: true, variants: new Set() };
/** Every loadGLB call, in order: { model, tier (what crossed the wire), url }. */
export const loads = [];
/** Loads held open while `hold` is on: { model, tier, url, release(), fail() }. */
export const held = [];
let hold = false;
export const setHold = (v) => { hold = !!v; };
let pressure = 0;
export const setPressure = (p) => { pressure = p; };
export const gpuPressure = () => pressure;
export const retained = new Map();
export const released = [];
export const retainGLB = (k) => retained.set(k, (retained.get(k) ?? 0) + 1);
export const releaseGLB = (k) => { released.push(k); retained.set(k, (retained.get(k) ?? 0) - 1); };
export const evictIdleProtos = async () => 0;
export const ktx2KeyReady = Promise.resolve(server.key);
export const lodRecipeReady = Promise.resolve(server.recipe);
export const negotiationReady = Promise.resolve();
export const lodNegotiable = (lib) =>
  askFor({ libPath: lib, key: server.key, capable: server.capable, recipe: server.recipe, tier: 'lod' }).tier === 'lod';
/** The loader as the realizer sees it. Identity stamps are the real
 *  loader's: glbKey (the cache entry worn), tierServed (tierOf over what the
 *  "server" answered, bound to the running recipe), tierAsked (the wire). */
/** What a loaded model waits for once it is dressed, as the real loader makes its shaders then: a promise, or null. */
let preparing = null;
export const setPreparing = (p) => { preparing = p; };
export async function loadGLB(lib, { tier = 'full', beforeCompile = null } = {}) {
  const ask = askFor({ libPath: lib, key: server.key, capable: server.capable, recipe: server.recipe, tier });
  const rec = { model: lib, tier: ask.tier, url: ask.url };
  loads.push(rec);
  if (hold) await new Promise((release, refuse) => held.push({ ...rec, release, fail: () => refuse(new Error("held load failed")) }));
  // the answer: a stamped variant for a lib the sequencer baked, the
  // original chain (extras untouched — none here) otherwise
  const json = ask.tier === 'lod' && server.variants.has(lib)
    ? { asset: { extras: { lodOf: `sha-${lib}`, recipe: server.recipe, tools: { meshoptimizer: 'x', encoder: 'none' } } } }
    : { asset: { extras: {} } };
  const g = new THREE_.Group();
  g.add(new THREE_.Mesh(new THREE_.BoxGeometry(1, 1, 1), new THREE_.MeshBasicMaterial()));
  // a second mesh, one level down (#378 review 6): a drop site that reached only the first mesh would leave it undisposed
  { const sub = new THREE_.Group(); sub.add(new THREE_.Mesh(new THREE_.BoxGeometry(1, 1, 1), new THREE_.MeshBasicMaterial())); g.add(sub); }
  // a swing (realized-lifecycle's part sockets): a named pivot 2 m up, its plank hanging 1.5 m under it
  if (/swing/.test(lib)) { const pivot = new THREE_.Group(); pivot.name = 'pivot'; pivot.position.set(0, 2, 0); const plank = new THREE_.Group(); plank.name = 'plank'; plank.position.set(0, -1.5, 0); pivot.add(plank); g.add(pivot); }
  g.userData.glbKey = ask.tier === 'lod' ? `${lib}#lod` : lib;
  g.userData.tierServed = tierOf(json, server.recipe);
  g.userData.tierAsked = ask.tier;
  // three's object 'dispose' (what frees the RenderObjects a compile made, RenderObject.onObjectDispose): counted per
  // mesh, so a row can tell a clone the realizer dropped (one each) from one it wears (none)
  g.traverse((n) => { if (n.isMesh) { n.userData.counted = true; n.addEventListener('dispose', () => { n.userData.disposed = (n.userData.disposed ?? 0) + 1; }); } });
  clones.push(g); beforeCompile?.(g);
  if (preparing) await preparing;
  return g;
}
/** every clone loadGLB handed out, in order */
export const clones = [];

// ---- colliders.js -----------------------------------------------------------
export const colliders = new Map();
/** ['fit' | 'remove' | 'refit', id] in order. */
export const colliderLog = [];
export const fitCollider = (id, obj, opts) => { colliders.set(id, { obj, opts }); colliderLog.push(['fit', id]); };
export const removeCollider = (id) => { colliders.delete(id); colliderLog.push(['remove', id]); };
export const refitCollider = (id) => { colliderLog.push(['refit', id]); };
export const reindexCollider = () => {};
// what the real colliders.js and light-rig.js do on the realizer's word (realize/lifecycle.js release)
bus.on('realized', ({ id, owner }) => { removeCollider(id); releaseCaster(id); releaseOwner(owner); });

// ---- light-rig.js / light-gizmo.js -------------------------------------------
/** inferred lamps (attachLamps) by owner, as the realizer drives them: owner -> times attached; plus the log */
export const lampOwners = new Map();
export const lampLog = [];
export const attachLamps = (_root, owner) => { lampOwners.set(owner, (lampOwners.get(owner) ?? 0) + 1); lampLog.push(['attach', owner]); };
export const releaseOwner = (owner) => { lampOwners.delete(owner); lampLog.push(['release', owner]); };
/** the rig's caster registry as the realizer drives it: id -> obj (registered at the promote tail, released at retire/demote) */
export const casters = new Map();
/** ['register' | 'release', id] in order (#378 review 8: a keep that released and re-registered its caster is a churn) */
export const casterLog = [];
export const registerCaster = (id, obj) => { casters.set(id, obj); casterLog.push(['register', id]); };
export const releaseCaster = (id) => { if (casters.has(id)) casterLog.push(['release', id]); casters.delete(id); };
export const casterCasting = () => false;   // avatar.js: no body holds a caster seat here, so every body keeps its blob
export const makeLight = () => new THREE_.Group();
export const shapeLightGizmo = (m, L) => { m.material?.color?.set?.(L.color); };
export const dropLightGizmo = (m) => { m.parent?.remove(m); };
export const makeLightGizmo = (color) => { const m = new THREE_.Mesh(new THREE_.SphereGeometry(0.13), new THREE_.MeshBasicMaterial({ color })); m.userData.gizmo = true; return m; };
/** the rig's request table as the realizer drives it (comp.light): key -> spec */
export const lightRequests = new Map();
export const requestLight = (key, spec) => { lightRequests.set(key, { ...spec }); };
export const updateRequest = (key, patch) => { const r = lightRequests.get(key); if (r) Object.assign(r, patch); };
export const releaseLight = (key) => { lightRequests.delete(key); };
export const updateLight = () => {};
export const disposeLight = () => {};

// ---- the governor's cone (governor.js is REAL in the harness) ---------------
// core.js extras: the sun and the pixel-ratio base the 'detail' / 'pixels'
// levers touch
export const sun = { shadow: { mapSize: { width: 2048, set() {} }, map: null } };
export const BASE_PIXEL_RATIO = 1;
renderer.setPixelRatio = () => {};
renderer.getPixelRatio = () => 1;
// warm-queue.js / load-work.js: never loading — the governor's grace never holds
export const warmStats = () => ({ pending: 0, running: false });
export const warm = (label, fn) => Promise.resolve().then(() => fn(() => {}));
export const setCompileInto = () => {};
export const warmDepth = () => Promise.resolve();
export const within = (_ms, p) => ({ end: p }), asIf = (_o, _as, f) => f();
export const P_GATE = 0, P_MODEL = 1, P_AMBIENT = 2, P_IDLE = 3;
export const laneBusy = () => false;
// light-rig.js / emitters.js / terrain.js / frame-loop.js / remotes.js: every lever
// BELOW 'lod' in the ladder answers "nothing to shed", so a slow window
// reaches the lod lever deterministically
export const setCasterBudget = () => {};
export const getCasterBudget = () => 2;
export const getCasterCeiling = () => 24;
export const casterCount = () => 0;
// the shadow rungs: no lamp asks to cast, so 'shadowmaps' and 'lampshadows' have nothing to shed
export const shedLampShadows = () => false;
export const lampShadowsShed = () => false;
export const lampShadowsWanted = () => false;
export const fadingCount = () => 0;
export const FADE_MS = 300;
export const setEmitterQuality = () => false;
export const emitterQuality = () => 'auto';
export const emitterCount = () => 0;
export const setGrassDensity = () => {};
export const getGrassDensity = () => 1;
export const hasGrass = () => false;
export const setLodBias = () => {};
const every = { autos: 2 };
export const setSystemEvery = (k, v) => { every[k] = v; };
export const getSystemEvery = (k) => every[k] ?? 1;
// ui.js: toasts recorded
export const toasts = [];
export const toast = (msg, kind, ms) => { toasts.push({ msg, kind, ms }); };
// status-chips.js / graphics-notice.js: the chips on show, by id (the governor's model-detail shed posts one and lifts it)
export const chips = new Map();
export const statusChip = (spec) => { chips.set(spec.id, spec); };
export const clearStatusChip = (id) => { chips.delete(id); };
export const reportSimplified = (id, detail) => { chips.set(id, { id, detail }); };
export const clearSimplified = (id) => { chips.delete(id); };
export const clearSimplifiedPrefix = (prefix) => { for (const k of [...chips.keys()]) if (k.startsWith(prefix)) chips.delete(k); };

// ---- world.js (its maps) ----------------------------------------------------
export const entities = new Map();
export const entityMeta = new Map();
/** the suite's driver: a record set here wins; otherwise the record is read from the view state.js holds (the fold's
 *  record as the realizer reads it — world.js componentMapOf reads replica.st; this cone has no replica, so the view stands in) */
export const comps = new Map();
const recordOfView = (e) => (e ? { transform: {}, ...recordComponents(e) } : null);   // the view's record is flat (view.js): its model, parent and components as the fold spells them
export const componentMapOf = (id) => comps.get(id) ?? recordOfView(state.st.entities?.[id]);
export const drawnBagOf = componentMapOf;
export function* bags() { const seen = new Set(); for (const [id, c] of comps) { seen.add(id); yield [id, c]; } for (const id of Object.keys(state.st.entities ?? {})) if (!seen.has(id) && id !== '@world') yield [id, componentMapOf(id)]; }
export const metaOf = (id) => entityMeta.get(id) ?? (state.st.entities?.[id] ? { ...(state.st.entities[id].model ? { model: state.st.entities[id].model } : {}) } : null);
/** the fold's edge index (world.js childrenOf/parentIdOf/ancestorsOf): this cone has no replica, so the view's records answer */
export const childrenOf = (id) => Object.keys(state.st.entities ?? {}).filter((k) => state.st.entities[k]?.parent?.to === id).sort();
export const parentIdOf = (id) => state.st.entities?.[id]?.parent?.to ?? null;
export const ancestorsOf = (id) => { const out = []; const seen = new Set([id]); for (let p = parentIdOf(id); p && state.st.entities[p] && !seen.has(p); p = parentIdOf(p)) { out.push(p); seen.add(p); } return out; };
export const avatarMounts = new Map();
export const editHolds = new Set();
export const onEditHold = () => {};
export const isEditHeld = (id) => editHolds.has(id);
export function findPart(root, name) {
  let hit = null;
  root?.traverse?.((o) => { if (!hit && o.name === name) hit = o; });
  return hit;
}

// materials.js: the realizer's mesh part (syncParts) hands its one material to the factory; nothing to prepare here
export const prepareMaterial = () => {};

// governor.js (VR alpha) imports the shadow switch + resolution from lightrig; inert here
export const shadowsOn = () => true;

// breadcrumbs.js: frame-loop.js (the governor's cone) stamps each system's name; the real module reads `location`
// and reaches net.js → assets.js → materials.js → core.js's `ground`, none of which this cone has
export const BC = () => {};
export const XR_BOOT = false;   // core.js: frame-loop.js never arms the XR loop here
export const keepWhenDropped = () => {};   // assets.js's keeper (#378 r3): nothing to park here
