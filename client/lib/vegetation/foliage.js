import { THREE, renderer, scene, camera } from '../core.js';
import { warm, P_AMBIENT } from '../render/warmqueue.js';

export const FOLIAGE_MODES = ['auto', 'soft', 'fast'];
const KEY = 'ew-foliage';
const CORE_ALPHA = 0.999;
const lsGet = () => { try { return localStorage.getItem(KEY); } catch { return null; } };
const lsSet = (v) => { try { localStorage.setItem(KEY, v); } catch { /* private mode */ } };

let mode = FOLIAGE_MODES.includes(lsGet()) ? lsGet() : 'auto';
const byMat = new Map();
const noRaycast = () => {};

export const getFoliageMode = () => mode;
/** What auto resolves to right now. */
export const foliageEffective = () => (mode === 'auto' ? (renderer.xr?.isPresenting ? 'fast' : 'soft') : mode);

function qualifiesAsFoliage(o) {
  if (!o?.isMesh || o.isSkinnedMesh || Array.isArray(o.material)) return false;
  const m = o.material;
  return !!(m?.isNodeMaterial && m.transparent && m.map && (m.opacity ?? 1) >= 0.99);
}

function stateFor(m) {
  let st = byMat.get(m);
  if (st) return st;
  const cut = m.clone();
  cut.transparent = false; cut.alphaTest = CORE_ALPHA; cut.depthWrite = true;
  cut.visible = false;
  st = { m, depthFunc: m.depthFunc, cut, warmed: false, warming: false, cores: 0 };
  byMat.set(m, st);
  m.addEventListener('dispose', () => {
    byMat.delete(m); liveCores.delete(m); m.depthFunc = st.depthFunc; st.cut.dispose();
  });
  return st;
}

function warmCut(st) {
  if (st.warmed || st.warming) return;
  st.warming = true;
  warm('foliage core', async () => {
    if (byMat.get(st.m) !== st) return;
    // the material's live core when this runs, not when it was queued: the clone it was queued for may have been
    // discarded since (render/discard.js), and a compile on that one makes RenderObjects nothing frees; another clone's
    // core warms the material just as well. None live: nothing to compile against (the next registered one asks again)
    const core = liveCores.get(st.m)?.values().next().value;
    if (!core) { st.warming = false; return; }
    // compileAsync skips invisible materials and frustum-culls, so the twin is visible and unculled for this call
    // only: no frame can draw a core before its pipeline exists
    st.cut.visible = true;
    const culled = core.frustumCulled; core.frustumCulled = false;
    let p;
    try { p = renderer.compileAsync(core, camera, scene); } finally { st.cut.visible = false; core.frustumCulled = culled; }
    try { await p; st.warmed = true; } catch { } finally { st.warming = false; }
    apply(st, foliageEffective());
  }, { p: P_AMBIENT }).catch(() => {});
}

function apply(st, eff) {
  const fast = eff === 'fast' && st.warmed;
  st.cut.visible = fast;
  st.m.depthFunc = fast ? THREE.LessDepth : st.depthFunc;
}

function applyAll() {
  const eff = foliageEffective();
  for (const st of byMat.values()) {
    apply(st, eff);
    if (eff === 'fast' && !st.warmed && liveCores.get(st.m)?.size) warmCut(st);
  }
}

const liveCores = new Map();

/** Give a PLACED model's qualifying leaf meshes their core twins (call on each instance, after the clone). */
export function registerFoliage(root) {
  root?.traverse?.((o) => {
    if (!qualifiesAsFoliage(o)) return;
    const had = o.children.find((c) => c.userData?.foliageCore);
    if (had) { had.raycast = noRaycast; return; }  // a clone of a placed instance copies the core but not its own raycast
    const st = stateFor(o.material);
    const c = new THREE.Mesh(o.geometry, st.cut);
    c.name = 'foliage-core'; c.castShadow = false; c.receiveShadow = o.receiveShadow;
    c.raycast = noRaycast;
    c.userData.noWalkable = true; c.userData.foliageCore = true;
    o.add(c);
    st.cores++;
    (liveCores.get(st.m) ?? liveCores.set(st.m, new Set()).get(st.m)).add(c);
    c.addEventListener('dispose', () => { const live = liveCores.get(st.m); live?.delete(c); if (live && !live.size) liveCores.delete(st.m); });
    if (foliageEffective() === 'fast') warmCut(st);
    apply(st, foliageEffective());
  });
}

export function setFoliageMode(v) {
  if (!FOLIAGE_MODES.includes(v)) return mode;
  mode = v; lsSet(v);
  applyAll();
  return mode;
}

export const foliageDebug = () => {
  const sts = [...byMat.values()];
  return { mode, effective: foliageEffective(), materials: sts.length, meshes: sts.reduce((n, st) => n + st.cores, 0),
    warmed: sts.filter((st) => st.warmed).length, showing: sts.reduce((n, st) => n + (st.cut.visible ? st.cores : 0), 0) };
};

renderer.xr?.addEventListener?.('sessionstart', () => { if (mode === 'auto') applyAll(); });
renderer.xr?.addEventListener?.('sessionend', () => { if (mode === 'auto') applyAll(); });
