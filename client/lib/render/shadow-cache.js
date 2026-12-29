import { THREE, scene } from '../core.js';
import { CONFIG } from '../base.js';
import { settings, lightBudget } from '../settings.js';
import { castsInto, RENDER_LAYER_BODY } from './casters.js';

// A lamp's map is drawn when something it shows has changed, and not otherwise (Godot redraws a positional shadow only when it is
// dirty). Stationary lamps separate static casters from dynamic ones (Unity HDRP "mixed cached shadows"): static depth is baked
// into a cached layer once, and while only dynamic casters move, each frame restores static depth and draws only the movers on top.
const SHADOW_CACHE = CONFIG.params.get('shadowcache') !== '0';
export const shadowCacheOn = () => SHADOW_CACHE;
let _shadowBudget = lightBudget().shadowUpdates;
export function setShadowUpdateBudget(k) { if (Number.isFinite(+k)) _shadowBudget = Math.max(1, Math.round(+k)); }
export const shadowUpdateBudget = () => _shadowBudget;
settings.subscribe('tier', () => { _shadowBudget = lightBudget().shadowUpdates; });
let _places = () => [], _draw = () => {}, _skip = null;
/** A place's record (shadow-places.js), born with its map undrawn. */
const newRecord = () => ({
  drawn: null, drawnMarks: [], cur: [], marks: [],
  dynDrawn: null, dynDrawnMarks: [], dynCur: [], dynMarks: [], dynSet: new Set(), dynBounds: [],
  staticCached: false, mode: null, staticDraws: 0, dynamicDraws: 0,
  force: 'first', staleSince: -1, reason: null, deforming: false,
  handoffs: 0, deferred: 0, times: [], deferTimes: [],
});
const recordOf = (p) => (p.cache ??= newRecord());
/** A map lost with its texture, and a lamp reading it: drawn in the next frame whatever the budget. */
export const drawAtOnce = (p) => { const c = recordOf(p); c.force = 'map'; c.staticCached = false; };
let _cacheHold = 0, _cacheArmed = false, _cacheFrame = 0, _rigNow = 0;
export function armShadowCache(now) { _rigNow = now; _cacheArmed = true; }
export function holdShadowCache(on) {
  if (on) { _cacheHold++; return; }
  if (_cacheHold === 0) return;
  if (--_cacheHold === 0) for (const p of _places()) { const c = recordOf(p); c.force ??= 'release'; c.staticCached = false; }
}

const _ckS = new THREE.Sphere(), _ckV = new THREE.Frustum(), _ckM = new THREE.Matrix4();
// over budget, a lamp whose light reaches the view goes first, but one that does not waits at most this many frames
const VIEW_FIRST_FRAMES = 30;
// a regular mesh promoted to dynamic after consecutive changes within PROMOTE_MS stays dynamic until still for SETTLE_MS
const PROMOTE_MS = 150, SETTLE_MS = 500;
const _meshState = new WeakMap();
const _on = [], _axis = new THREE.Vector3(), _to = new THREE.Vector3();
/** Whether a sphere at `at` (radius r) meets a lamp's light (`w`: a place's `want`): within its range, and a spot's cone. */
export function lampReaches(w, at, r) {
  const d = _to.copy(at).sub(w.pos).length();
  if (d - r > w.far) return false;
  if (!(w.angle > 0) || d <= r) return true;
  return Math.acos(Math.max(-1, Math.min(1, _to.dot(_axis.set(0, 0, -1).applyQuaternion(w.q)) / d))) - Math.asin(Math.min(1, r / d)) <= w.angle;
}
function mark(arr, marks, tag) { marks.push(arr.length, tag); }
function matDeforming(m) { return !!(m && (m.positionNode || m.castShadowPositionNode)); }
function isDeforming(o) {
  if (o.isSkinnedMesh) return true;
  const mat = o.material;
  if (Array.isArray(mat)) { for (let i = 0; i < mat.length; i++) if (matDeforming(mat[i])) return true; return false; }
  return matDeforming(mat);
}
function isAlwaysDynamic(o, deform) {
  if (deform || o.userData?.renderLayers === RENDER_LAYER_BODY) return true;
  const fade = o.userData?.shadowFade;
  return fade !== undefined && fade < 1;
}
function isMovingMesh(o) {
  let ms = _meshState.get(o);
  const e = o.matrixWorld.elements;
  const iCnt = o.isInstancedMesh ? o.count : -1, iVer = o.isInstancedMesh ? o.instanceMatrix.version : -1;
  const morph = o.morphTargetInfluences;
  if (!ms) {
    const m = new Float64Array(16); for (let i = 0; i < 16; i++) m[i] = e[i];
    ms = { frame: _cacheFrame, movedAt: -Infinity, streak: 0, dynUntil: -Infinity, m, iCnt, iVer, morph: morph ? morph.slice() : null };
    _meshState.set(o, ms);
    return false;
  }
  if (ms.frame === _cacheFrame) return _rigNow < ms.dynUntil;
  ms.frame = _cacheFrame;
  let changed = ms.iCnt !== iCnt || ms.iVer !== iVer;
  if (!changed) for (let i = 0; i < 16; i++) if (ms.m[i] !== e[i]) { changed = true; break; }
  if (!changed && (morph || ms.morph)) {
    if (!morph || !ms.morph || morph.length !== ms.morph.length) changed = true;
    else for (let i = 0; i < morph.length; i++) if (morph[i] !== ms.morph[i]) { changed = true; break; }
  }
  if (changed) {
    for (let i = 0; i < 16; i++) ms.m[i] = e[i];
    ms.iCnt = iCnt; ms.iVer = iVer;
    ms.morph = morph ? morph.slice() : null;
    ms.streak = _rigNow - ms.movedAt <= PROMOTE_MS ? ms.streak + 1 : 0;
    if (ms.streak >= 3) ms.dynUntil = _rigNow + SETTLE_MS;
    ms.movedAt = _rigNow;
  }
  return _rigNow < ms.dynUntil;
}
function pushMaterial(arr, m) {
  if (!m) { arr.push(null); return; }
  arr.push(m, m.version, m.side, m.shadowSide, m.visible, m.alphaTest);
}
function pushCaster(arr, marks, o) {
  mark(arr, marks, 'casters'); arr.push(o);
  const g = o.geometry, pos = g.attributes?.position;
  mark(arr, marks, 'geometry'); arr.push(g, pos ? pos.version : -1, g.index ? g.index.version : -1, g.drawRange.start, g.drawRange.count);
  mark(arr, marks, 'matrix'); const e = o.matrixWorld.elements; for (let i = 0; i < 16; i++) arr.push(e[i]);
  mark(arr, marks, 'material');
  if (Array.isArray(o.material)) { arr.push(o.material.length); for (const m of o.material) pushMaterial(arr, m); } else pushMaterial(arr, o.material);
  mark(arr, marks, 'fade'); arr.push(o.userData.shadowFade);
  if (o.isInstancedMesh) { mark(arr, marks, 'instances'); arr.push(o.count, o.instanceMatrix.version); }
  if (o.morphTargetInfluences) { mark(arr, marks, 'morph'); for (const v of o.morphTargetInfluences) arr.push(v); }
}
function boundsOf(o) {
  let s = o.boundingSphere;
  // uncullable instances with no sphere of their own may be placed in the vertex stage, as vegetation.js builds its stems
  if (!s && o.frustumCulled === false && o.isInstancedMesh) { _ckS.radius = Infinity; return; }
  if (s === null && o.computeBoundingSphere) { o.computeBoundingSphere(); s = o.boundingSphere; }
  if (!s) { if (!o.geometry.boundingSphere) o.geometry.computeBoundingSphere(); s = o.geometry.boundingSphere; }
  if (!s || s.isEmpty() || !Number.isFinite(s.radius)) { _ckS.radius = Infinity; return; }
  _ckS.copy(s).applyMatrix4(o.matrixWorld);
  if (o.isSkinnedMesh) _ckS.radius *= 2;
}
let _seenMask = 1;
// What three's shadow pass draws: its _projectObject skips an invisible object's subtree, and a shadow camera left on
// layer 0 borrows the frame camera's layer mask.
function visitCasters(o) {
  if (!o.visible || o === _skip) return;
  if (o.castShadow && o.geometry && (o.isMesh || o.isLine || o.isPoints) && (o.layers.mask & _seenMask) !== 0 && !(o.isInstancedMesh && o.count === 0)) {
    boundsOf(o);
    let checked = false, deform = false, dyn = false;
    for (const p of _on) {
      if (!castsInto(o, p.want.mask) || !lampReaches(p.want, _ckS.center, _ckS.radius)) continue;
      if (!checked) {
        checked = true;
        deform = isDeforming(o);
        dyn = isAlwaysDynamic(o, deform) || isMovingMesh(o);
      }
      const c = p.cache;
      if (dyn) {
        pushCaster(c.dynCur, c.dynMarks, o);
        if (deform) c.deforming = true;
        c.dynSet.add(o);
        c.dynBounds.push(_ckS.center.x, _ckS.center.y, _ckS.center.z, o.frustumCulled === false ? Infinity : _ckS.radius);
      } else {
        pushCaster(c.cur, c.marks, o);
      }
    }
  }
  const ch = o.children;
  for (let i = 0; i < ch.length; i++) visitCasters(ch[i]);
}
function diffReason(a, b, marks) {
  if (!a) return 'first';
  const n = Math.min(a.length, b.length);
  let i = 0;
  while (i < n && a[i] === b[i]) i++;
  if (i === n && a.length === b.length) return null;
  if (i === b.length) return 'casters';
  let tag = 'casters';
  for (let j = 0; j < marks.length && marks[j] <= i; j += 2) tag = marks[j + 1];
  return tag;
}
const _toDraw = [];
function handOff(p, mode) {
  const c = p.cache; c.mode = mode; _toDraw.push(p);
  c.handoffs++; c.times.push(_rigNow);
  if (mode === 'dynamic' || mode === 'copy') c.dynamicDraws++;
  else c.staticDraws++;
  if (mode === 'static+dynamic') c.staticCached = true;
  else if (mode === 'full') c.staticCached = false;
  const d = c.drawn ?? [], dm = c.drawnMarks;
  c.drawn = c.cur; c.drawnMarks = c.marks; c.cur = d; c.marks = dm;
  const dd = c.dynDrawn ?? [], ddm = c.dynDrawnMarks;
  c.dynDrawn = c.dynCur; c.dynDrawnMarks = c.dynMarks; c.dynCur = dd; c.dynMarks = ddm;
  c.force = null; c.staleSince = -1;
}
function shadowCacheCheck(cam) {
  _cacheFrame++; _on.length = _toDraw.length = 0;
  for (const p of _places()) {
    const c = recordOf(p);
    while (c.times.length && _rigNow - c.times[0] > 1000) c.times.shift();
    while (c.deferTimes.length && _rigNow - c.deferTimes[0] > 1000) c.deferTimes.shift();
    if (p.want?.on) _on.push(p);
  }
  if (!_on.length || _cacheHold > 0) return;
  _seenMask = cam?.layers?.mask ?? 1;
  for (const p of _on) {
    const c = p.cache, w = p.want;
    c.cur.length = 0; c.marks.length = 0;
    c.dynCur.length = 0; c.dynMarks.length = 0; c.dynSet.clear(); c.dynBounds.length = 0;
    c.deforming = false;
    mark(c.cur, c.marks, 'holder'); c.cur.push(w.key);
    if (w.angle > 0) { mark(c.cur, c.marks, 'cone'); c.cur.push(w.q.x, w.q.y, w.q.z, w.q.w, w.angle); }
    mark(c.cur, c.marks, 'light'); c.cur.push(w.pos.x, w.pos.y, w.pos.z);
    mark(c.cur, c.marks, 'range'); c.cur.push(w.far, w.bias, w.normalBias);
    mark(c.cur, c.marks, 'layers'); c.cur.push(_seenMask, w.mask);
  }
  if (scene.children) visitCasters(scene);
  // never left undrawn for being out of view (captures draw from other poses, render-real LS5); only ordered after
  const view = cam?.projectionMatrix && cam.matrixWorldInverse;
  if (view) _ckV.setFromProjectionMatrix(_ckM.multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse), cam.coordinateSystem, cam.reversedDepth);
  const waiting = []; let used = 0;
  for (const p of _on) {
    const c = p.cache;
    const staticReason = c.force ?? (!SHADOW_CACHE ? 'off' : diffReason(c.drawn, c.cur, c.marks));
    const dynReason = c.deforming ? 'deforming' : diffReason(c.dynDrawn, c.dynCur, c.dynMarks);
    let reason = null, mode = null;
    if (staticReason) {
      reason = staticReason;
      const lampMoved = staticReason === 'light' || staticReason === 'cone' || staticReason === 'range';
      mode = (!SHADOW_CACHE || c.dynSet.size === 0 || lampMoved) ? 'full' : 'static+dynamic';
    } else if (dynReason) {
      reason = dynReason;
      if (c.dynSet.size === 0) mode = c.staticCached ? 'copy' : 'full';
      else mode = c.staticCached ? 'dynamic' : 'static+dynamic';
    }
    if (!reason) { c.staleSince = -1; continue; }
    c.reason = reason; c.nextMode = mode;
    if (reason === 'map' || !SHADOW_CACHE) { handOff(p, mode); used++; continue; }   // the texture was made again under a lamp that is reading it: now, whatever the budget
    if (c.staleSince < 0) c.staleSince = _cacheFrame;
    c.aside = view && _cacheFrame - c.staleSince < VIEW_FIRST_FRAMES && !_ckV.intersectsSphere(_ckS.set(p.want.pos, p.want.far)) ? 1 : 0;
    waiting.push(p);
  }
  waiting.sort((a, b) => a.cache.aside - b.cache.aside || a.cache.staleSince - b.cache.staleSince);
  for (const p of waiting) if (used < _shadowBudget) { handOff(p, p.cache.nextMode); used++; } else { p.cache.deferred++; p.cache.deferTimes.push(_rigNow); }
}
/** Keep the maps of `places()`: each place's `want` says how its lamp stands now (lamp-shadows.js draw) and whether it casts (`on`).
 *  `draw(renderer, scene, camera, places)` draws those that changed, and is called every frame; `skip` is a subtree no map shows. */
export function initShadowCache({ places, draw, skip }) {
  _places = places; _draw = draw; _skip = skip;
  const before = scene.onBeforeRender;
  scene.onBeforeRender = function (r, sc, cam, ...rest) {
    if (typeof before === 'function') before.call(this, r, sc, cam, ...rest);
    if (!_cacheArmed || sc !== scene || scene.overrideMaterial || r?._compilationPromises) return;   // a compile draws nothing: its pass would never come
    if (cam.userData.renderLane === 'mirror') return;   // drawn before the frame, from behind the glass and with your own body shown: it reads the maps as they are, and the frame draws them (mirrors.js)
    _cacheArmed = false;
    shadowCacheCheck(cam);
    _draw(r, sc, cam, _toDraw);
  };
}
export const cacheRow = (p) => { const c = recordOf(p); return { handoffs: c.handoffs, redraws1s: c.times.length, deferred: c.deferred,
  deferred1s: c.deferTimes.length, reason: c.reason, stale: c.staleSince >= 0, deforming: c.deforming,
  mode: c.mode, staticCached: c.staticCached, staticDraws: c.staticDraws, dynamicDraws: c.dynamicDraws, dynamicCount: c.dynSet.size }; };
export const cacheState = () => ({ on: SHADOW_CACHE, budget: _shadowBudget, held: _cacheHold });
