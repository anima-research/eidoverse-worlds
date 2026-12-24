import { THREE, scene } from '../core.js';
import { CONFIG } from '../base.js';
import { settings, LIGHT_BUDGET, lightBudget } from '../settings.js';
import { castsInto } from './casters.js';

// A lamp's map is drawn when something it shows has changed, and not otherwise (Godot redraws a positional shadow only when it is
// dirty). Once a frame, as the world's first view is about to be drawn, what each lamp's map would show is compared with what it
// showed when it was drawn; the changed ones are drawn there and then, at most the budget of them in a frame.
const SHADOW_CACHE = CONFIG.params.get('shadowcache') !== '0';
export const shadowCacheOn = () => SHADOW_CACHE;
export const SHADOW_UPDATE_BUDGET = LIGHT_BUDGET.medium.shadowUpdates;
const _budgetParam = Number(CONFIG.params.get('shadowbudget') ?? NaN);
const _budgetUrl = Number.isFinite(_budgetParam) && _budgetParam >= 1;
let _shadowBudget = _budgetUrl ? Math.round(_budgetParam) : lightBudget().shadowUpdates;
export function setShadowUpdateBudget(k) { if (Number.isFinite(+k)) _shadowBudget = Math.max(1, Math.round(+k)); }
export const shadowUpdateBudget = () => _shadowBudget;
settings.subscribe('tier', () => { if (!_budgetUrl) _shadowBudget = lightBudget().shadowUpdates; });
let _places = () => [], _draw = () => {}, _skip = null;
/** A place's record (shadowplaces.js), born with its map undrawn. */
const newRecord = () => ({
  drawn: null, drawnMarks: [], cur: [], marks: [], force: 'first', staleSince: -1, reason: null, deforming: false,
  handoffs: 0, deferred: 0, times: [], deferTimes: [],
});
const recordOf = (p) => (p.cache ??= newRecord());
/** A map lost with its texture, and a lamp reading it: drawn in the next frame whatever the budget. */
export const drawAtOnce = (p) => { recordOf(p).force = 'map'; };
let _cacheHold = 0, _cacheArmed = false, _cacheFrame = 0, _rigNow = 0;
export function armShadowCache(now) { _rigNow = now; _cacheArmed = true; }
export function holdShadowCache(on) {
  if (on) { _cacheHold++; return; }
  if (_cacheHold === 0) return;
  if (--_cacheHold === 0) for (const p of _places()) recordOf(p).force ??= 'release';
}

const _ckS = new THREE.Sphere(), _ckV = new THREE.Frustum(), _ckM = new THREE.Matrix4();
// over budget, a lamp whose light reaches the view goes first, but one that does not waits at most this many frames
const VIEW_FIRST_FRAMES = 30;
const _on = [], _axis = new THREE.Vector3(), _to = new THREE.Vector3();
/** Whether a sphere at `at` (radius r) meets a lamp's light (`w`: a place's `want`): within its range, and a spot's cone. */
export function lampReaches(w, at, r) {
  const d = _to.copy(at).sub(w.pos).length();
  if (d - r > w.far) return false;
  if (!(w.angle > 0) || d <= r) return true;
  return Math.acos(Math.max(-1, Math.min(1, _to.dot(_axis.set(0, 0, -1).applyQuaternion(w.q)) / d))) - Math.asin(Math.min(1, r / d)) <= w.angle;
}
function mark(c, tag) { c.marks.push(c.cur.length, tag); }
function pushMaterial(c, m) {
  if (!m) { c.cur.push(null); return; }
  c.cur.push(m, m.version, m.side, m.shadowSide, m.visible, m.alphaTest);
  if (m.positionNode || m.castShadowPositionNode) c.deforming = true;
}
function pushCaster(c, o) {
  mark(c, 'casters'); c.cur.push(o);
  const g = o.geometry, pos = g.attributes?.position;
  mark(c, 'geometry'); c.cur.push(g, pos ? pos.version : -1, g.index ? g.index.version : -1, g.drawRange.start, g.drawRange.count);
  mark(c, 'matrix'); const e = o.matrixWorld.elements; for (let i = 0; i < 16; i++) c.cur.push(e[i]);
  mark(c, 'material');
  if (Array.isArray(o.material)) { c.cur.push(o.material.length); for (const m of o.material) pushMaterial(c, m); } else pushMaterial(c, o.material);
  mark(c, 'fade'); c.cur.push(o.userData.shadowFade);
  if (o.isInstancedMesh) { mark(c, 'instances'); c.cur.push(o.count, o.instanceMatrix.version); }
  if (o.morphTargetInfluences) { mark(c, 'morph'); for (const v of o.morphTargetInfluences) c.cur.push(v); }
  if (o.isSkinnedMesh) c.deforming = true;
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
    for (const p of _on) if (castsInto(o, p.want.mask) && lampReaches(p.want, _ckS.center, _ckS.radius)) pushCaster(p.cache, o);
  }
  const ch = o.children;
  for (let i = 0; i < ch.length; i++) visitCasters(ch[i]);
}
function diffReason(c) {
  const a = c.drawn, b = c.cur;
  if (!a) return 'first';
  const n = Math.min(a.length, b.length);
  let i = 0;
  while (i < n && a[i] === b[i]) i++;
  if (i === n && a.length === b.length) return null;
  let tag = 'casters';
  for (let j = 0; j < c.marks.length && c.marks[j] <= i; j += 2) tag = c.marks[j + 1];
  return tag;
}
const _toDraw = [];
function handOff(p) {
  const c = p.cache; _toDraw.push(p);
  c.handoffs++; c.times.push(_rigNow);
  const d = c.drawn ?? [], dm = c.drawnMarks;
  c.drawn = c.cur; c.drawnMarks = c.marks; c.cur = d; c.marks = dm;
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
    c.cur.length = 0; c.marks.length = 0; c.deforming = false;
    mark(c, 'holder'); c.cur.push(w.key);
    if (w.angle > 0) { mark(c, 'cone'); c.cur.push(w.q.x, w.q.y, w.q.z, w.q.w, w.angle); }
    mark(c, 'light'); c.cur.push(w.pos.x, w.pos.y, w.pos.z);
    mark(c, 'range'); c.cur.push(w.far, w.bias, w.normalBias);
    mark(c, 'layers'); c.cur.push(_seenMask, w.mask);
  }
  if (scene.children) visitCasters(scene);
  // never left undrawn for being out of view (captures draw from other poses, render-real LS5); only ordered after
  const view = cam?.projectionMatrix && cam.matrixWorldInverse;
  if (view) _ckV.setFromProjectionMatrix(_ckM.multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse), cam.coordinateSystem, cam.reversedDepth);
  const waiting = []; let used = 0;
  for (const p of _on) {
    const c = p.cache, reason = c.force ?? (!SHADOW_CACHE ? 'off' : c.deforming ? 'deforming' : diffReason(c));
    if (!reason) { c.staleSince = -1; continue; }
    c.reason = reason;
    if (reason === 'map' || !SHADOW_CACHE) { handOff(p); used++; continue; }   // the texture was made again under a lamp that is reading it: now, whatever the budget
    if (c.staleSince < 0) c.staleSince = _cacheFrame;
    c.aside = view && _cacheFrame - c.staleSince < VIEW_FIRST_FRAMES && !_ckV.intersectsSphere(_ckS.set(p.want.pos, p.want.far)) ? 1 : 0;
    waiting.push(p);
  }
  waiting.sort((a, b) => a.cache.aside - b.cache.aside || a.cache.staleSince - b.cache.staleSince);
  for (const p of waiting) if (used < _shadowBudget) { handOff(p); used++; } else { p.cache.deferred++; p.cache.deferTimes.push(_rigNow); }
}
/** Keep the maps of `places()`: each place's `want` says how its lamp stands now (lampshadows.js draw) and whether it casts (`on`).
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
  deferred1s: c.deferTimes.length, reason: c.reason, stale: c.staleSince >= 0, deforming: c.deforming }; };
export const cacheState = () => ({ on: SHADOW_CACHE, budget: _shadowBudget, held: _cacheHold });
