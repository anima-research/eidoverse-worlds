// warmqueue — one serialized queue for pipeline warms: GLB compiles (assets.js), terrain (world.js), sky domes
// (sky.js) and shadow-depth variants (below, driven by lightrig's casterPass). One job at a time, while frames keep
// presenting (a 2-wide lane let compiles fight each other). A job that shows no sign of life for STUCK_MS is left to itself and
// the next one starts: one pipeline that never came kept every later wall, body and light waiting for good (12-26).
//
// Between items, one nextFrame (load-work.js): a real requestAnimationFrame yield while the page draws (scheduler.yield
// starves rAF on Chromium); a hidden tab, or a stopped frame clock's watchdog, resolves it without a frame. Errors are swallowed
// but counted in warmStats(); warmDepth and warmLit catch their own compile rejections, so those count as done.

import { renderer, scene, sun, camera, THREE, TSL } from '../core.js';
import { beginWork, nextFrame } from './load-work.js';
import { turn, spent, reportPending } from './frame-budget.js';

const queue = [];
let running = false;
const stats = { queued: 0, done: 0, failed: 0, stuck: 0, lastLabel: null };

export const P_GATE = 0;
export const P_MODEL = 1;
export const P_AMBIENT = 2;
export const P_IDLE = 3;
const STUCK_MS = 20000;

/** `p`'s end, or `ms` without it. `again()` starts the time over. Rejects as `p` does. */
export function within(ms, p) {
  let timer, over; const late = new Promise((r) => { over = r; }), again = () => { clearTimeout(timer); timer = setTimeout(() => over(LATE), ms); };
  again(); return { again, end: Promise.race([p, late]).finally(() => clearTimeout(timer)) };
}
export const LATE = Symbol('late');
/** Run `f` (a compileAsync, which looks at a thing before its first await) with `o` set as in `as`, and put `o` back. */
export function asIf(o, as, f) {
  const was = {}; for (const k in as) was[k] = o[k];
  try { Object.assign(o, as); return f(); } finally { Object.assign(o, was); }
}

/** Enqueue an async warm. Runs fn() alone — highest class first, arrival order
 *  within a class — one nextFrame yield between items. Resolves when the item has
 *  RUN, or is stuck (STUCK_MS; a long job calls the `alive` it is given at each step); never rejects (errors are swallowed and counted).
 *  A job that answers false found nothing to make, and the next one doesn't wait for another frame. */
export function warm(label, fn, { p = P_MODEL } = {}) {
  return new Promise((resolve) => {
    const work = beginWork(label);
    work.phase('queued');
    const item = { label, fn, work, resolve, p };
    let at = queue.length;
    while (at > 0 && queue[at - 1].p > p) at--;
    queue.splice(at, 0, item);
    stats.queued++;
    reportPending('warm', queue.length + (running ? 1 : 0));
    pump();
  });
}

async function pump() {
  if (running) return;
  running = true;
  while (queue.length) {
    const grant = await turn('warm');
    const item = queue.shift();
    if (!item) continue;
    stats.lastLabel = item.label;
    item.work.phase('warm'); let was = null;
    try {
      const t0 = performance.now();
      let wait = null; const p = item.fn(() => wait?.again());
      spent('warm', performance.now() - t0, t0, grant);
      wait = within(STUCK_MS, p);
      was = await wait.end;
      if (was === LATE) { stats.stuck++; console.warn(`[warm] ${item.label}: nothing for ${STUCK_MS / 1000} s, going on without it`); }
      else stats.done++;
    } catch (e) {
      stats.failed++;
    } finally {
      item.work.end();
      item.resolve();
    }
    reportPending('warm', queue.length + 1);
    if (was !== false) await nextFrame();
  }
  running = false;
  reportPending('warm', 0);
}

export const warmStats = () => ({ ...stats, pending: queue.length, running });

// ---- shadow-depth pre-warm --------------------------------------------------
// Warms a caster's depth pipelines through compileAsync before castShadow flips, so the real shadow pass is a cache
// hit. The warm material is configured to the exact state three's renderObject() leaves the real shadow material in.
// Mechanism and three line refs: docs/research/shadow-depth-prewarm.md

const SHADOW_SIDE = {
  [THREE.FrontSide]: THREE.BackSide,
  [THREE.BackSide]: THREE.FrontSide,
  [THREE.DoubleSide]: THREE.DoubleSide,
};

let warmMat = null;
let baseColorNode = null;
let scratchRT = null;
let compileInto = null;
let meshKey = null;
/** shader-prewarm.js hands its compileInto and meshKey over as it loads: it imports this module, so this one is told. */
export const setCompileInto = (f, key) => { compileInto = f; meshKey = key; };
let depthWarmBroken = new URLSearchParams(globalThis.location?.search ?? '').has('nodepthwarm');

function ensureDepthWarm() {
  if (warmMat) return true;
  if (depthWarmBroken) return false;
  if (typeof renderer._getShadowNodes !== 'function') {
    depthWarmBroken = true;
    console.warn('[warm] three internals moved (_getShadowNodes) — depth pre-warm disabled, casters compile in-frame as before');
    return false;
  }
  baseColorNode = TSL.vec4(0, 0, 0, 1);
  warmMat = new THREE.NodeMaterial();
  warmMat.name = 'ShadowMaterial';
  warmMat.colorNode = baseColorNode;
  warmMat.isShadowPassMaterial = true;
  warmMat.blending = THREE.NoBlending;
  warmMat.fog = false;
  return true;
}

// The warm target: the real shadow map RT once it exists; before the first shadow render, a 4×4 scratch RT with the
// same formats (only formats enter the pipeline key; the compile never draws into it).
function warmTarget() {
  if (sun.shadow?.map?.isRenderTarget) return sun.shadow.map;
  if (!scratchRT) {
    const depthTexture = new THREE.DepthTexture(4, 4);
    depthTexture.compareFunction = renderer.reversedDepthBuffer
      ? THREE.GreaterEqualCompare : THREE.LessEqualCompare;
    scratchRT = new THREE.RenderTarget(4, 4, { format: THREE.RedFormat });   // as sun-atlas.js and lamp-shadows.js make theirs
    scratchRT.texture.type = sun.shadow.mapType;
    scratchRT.depthTexture = depthTexture;
  }
  return scratchRT;
}

function configureFor(m) {
  const sn = renderer._getShadowNodes(m);
  warmMat.alphaTest = m.alphaTest;
  warmMat.alphaMap = m.alphaMap;
  warmMat.transparent = m.transparent || m.transmission > 0
    || Boolean(m.transmissionNode?.isNode) || Boolean(m.backdropNode?.isNode);
  warmMat.side = (m.shadowSide !== null && m.shadowSide !== undefined)
    ? m.shadowSide
    : (renderer.shadowMap.type === THREE.VSMShadowMap ? m.side : SHADOW_SIDE[m.side]);
  warmMat.positionNode = sn.positionNode ?? (m.positionNode?.isNode ? m.positionNode : null);
  warmMat.colorNode = sn.colorNode ?? baseColorNode;
  warmMat.depthNode = sn.depthNode ?? null;
  // bump the version, or a multi-material mesh's second round reuses the first round's cached builder state
  warmMat.needsUpdate = true;
}

// A shadow program is made once for all that share it. Its pipeline is named, as three names it (RenderObject getCacheKey, WebGPUBackend
// getRenderCacheKey), by what configureFor sets, how the mesh is laid out, and whether it is mirrored. Kept here is three's own pipeline: three
// lets go of it with the last thing that used it (its things or its material disposed), and then it is made again.
const made = new Map();
const standing = (key) => made.get(key)?.every((p) => renderer._pipelines?.caches?.get(p.cacheKey) === p);
const depthKey = (mesh) => [warmMat.customProgramCacheKey(), warmMat.side, warmMat.transparent, warmMat.alphaTest > 0, warmMat.alphaMap?.uuid, mesh.matrixWorld.determinant() < 0, meshKey(mesh)].join();
// three writes a shader some tasks after it was asked for, for whatever is being drawn into then. Not told the shadow map (one channel),
// it wrote every one for the canvas, and the map's first draw made them all again inside its frame.
/** Make `mesh`'s shadow program for `material`; false when it is there already. */
async function compileDepthRound(mesh, material) {
  configureFor(material);
  const key = depthKey(mesh); if (standing(key)) return false;
  for (const k of made.keys()) if (!standing(k)) made.delete(k);
  const target = warmTarget(), into = { made: [], target, mrt: null, shading: renderer.contextNode, main: true, context: renderer._renderContexts.get(target, null) };
  await compileInto(into, () => {
    const prevOverride = scene.overrideMaterial; scene.overrideMaterial = warmMat;
    try { return asIf(mesh, { visible: true, frustumCulled: false }, () => renderer.compileAsync(mesh, sun.shadow.camera, scene)); }   // projectObject skips what is invisible or out of the frustum
    finally { scene.overrideMaterial = prevOverride; }
  }, (o, sc) => o === mesh && sc === scene && !renderer._currentRenderContext).catch(() => {});
  if (into.made.length) made.set(key, into.made);
  return true;
}

/** Warm the lit pipelines a body needs once it receives shadows: receiveShadow is in the render-object cache key, so
 *  the first lit frame after the flip would otherwise build a new program per material in-frame. Same
 *  save/mutate/restore shape as compileDepthRound. */
export function warmLit(label, getMeshes) {
  if (typeof renderer?.compileAsync !== 'function') return Promise.resolve();
  return warm(label, async (alive) => {
    for (const mesh of getMeshes() ?? []) {
      if (!(getMeshes() ?? []).includes(mesh)) return;
      if (!mesh?.isMesh) continue;
      const compiled = asIf(mesh, { receiveShadow: true, frustumCulled: false, visible: true }, () => renderer.compileAsync(mesh, camera, scene));
      await (compiled?.catch(() => {}) ?? Promise.resolve());
      await nextFrame(); alive();
    }
  }, { p: P_AMBIENT });
}

/** Warm every shadow-depth pipeline a caster will need. `getMeshes` is re-read when the item runs, so a caster
 *  released while queued warms nothing, and before each round, so one released mid-warm (a retire, swap or demote that
 *  discarded its object: render/discard.js) compiles nothing more: a compile after the discard would make RenderObjects
 *  nothing frees. Resolves when done (or at once when the warm is unsupported). */
export function warmDepth(label, getMeshes) {
  if (!ensureDepthWarm()) return Promise.resolve();
  return warm(label, async (alive) => {
    let any = false;
    for (const mesh of getMeshes() ?? []) {
      if (!mesh?.isMesh) continue;
      const mats = Array.isArray(mesh.material)
        ? [...new Set(mesh.material)]
        : mesh.material ? [mesh.material] : [];
      for (const m of mats) {
        if (!(getMeshes() ?? []).includes(mesh)) return;
        if (!(await compileDepthRound(mesh, m))) continue;
        any = true; await nextFrame(); alive();
      }
    }
    return any;
  }, { p: P_AMBIENT });
}
