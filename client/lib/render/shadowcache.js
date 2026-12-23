import { THREE, scene, renderer } from '../core.js';
import { CONFIG } from '../base.js';
import { settings, LIGHT_BUDGET, lightBudget } from '../settings.js';
import { castsInto } from './casters.js';

// three redraws a shadow map every frame while shadow.autoUpdate is on; off, needsUpdate draws it once and three's
// ShadowNode clears the flag after that draw, which is how a cached slot's hand-off is confirmed (c.draws).
const SHADOW_CACHE = CONFIG.params.get('shadowcache') !== '0';
export const shadowCacheOn = () => SHADOW_CACHE;
export const SHADOW_UPDATE_BUDGET = LIGHT_BUDGET.medium.shadowUpdates;
const _budgetParam = Number(CONFIG.params.get('shadowbudget') ?? NaN);
const _budgetUrl = Number.isFinite(_budgetParam) && _budgetParam >= 1;
let _shadowBudget = _budgetUrl ? Math.round(_budgetParam) : lightBudget().shadowUpdates;
export function setShadowUpdateBudget(k) { if (Number.isFinite(+k)) _shadowBudget = Math.max(1, Math.round(+k)); }
export const shadowUpdateBudget = () => _shadowBudget;
settings.subscribe('tier', () => { if (!_budgetUrl) _shadowBudget = lightBudget().shadowUpdates; });
let _cl = [], _sc = [], _holderOf = () => null, _castsNow = () => false, _skip = null;
const newRecord = () => ({
  drawn: null, drawnMarks: [], cur: [], marks: [], force: 'first', staleSince: -1, reason: null, deforming: false,
  pending: false, handoffs: 0, draws: 0, deferred: 0, times: [], deferTimes: [],
});
const _cachedLights = new Set();
export const isCached = (l) => _cachedLights.has(l);
let _cacheHold = 0, _cacheArmed = false, _cacheFrame = 0, _rigNow = 0;
export function armShadowCache(now) { _rigNow = now; _cacheArmed = true; }
export function holdShadowCache(on) {
  if (on) { _cacheHold++; return; }
  if (_cacheHold === 0) return;
  if (--_cacheHold === 0) for (const c of _sc) c.force ??= 'release';
}

const _ckS = new THREE.Sphere(), _ckV = new THREE.Frustum(), _ckM = new THREE.Matrix4();
// over budget, a slot whose light reaches the view goes first, but one that does not waits at most this many frames
const VIEW_FIRST_FRAMES = 30;
const _aside = [];
let _lightP = [], _lightR = [];
const _ckT = new THREE.Vector3();
const _onK = [];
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
let _seenMask = 1, _nOn = 0;
// What three's shadow pass draws: its _projectObject skips an invisible object's subtree, and a shadow camera left on
// layer 0 borrows the frame camera's layer mask.
function visitCasters(o) {
  if (!o.visible || o === _skip) return;
  if (o.castShadow && o.geometry && (o.isMesh || o.isLine || o.isPoints) && (o.layers.mask & _seenMask) !== 0 && !(o.isInstancedMesh && o.count === 0)) {
    boundsOf(o);
    for (let i = 0; i < _nOn; i++) {
      const k = _onK[i];
      if (_ckS.center.distanceTo(_lightP[k]) - _ckS.radius > _lightR[k]) continue;
      if (_cl[k].isPointLight && !castsInto(o, _cl[k])) continue;   // a point lamp's shadowCasterMask (read by point lamps only: pointshadow.js)
      pushCaster(_sc[k], o);
    }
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
function handOff(c, pl) {
  pl.shadow.needsUpdate = true;
  c.handoffs++; c.times.push(_rigNow); c.pending = true;
  const d = c.drawn ?? [], dm = c.drawnMarks;
  c.drawn = c.cur; c.drawnMarks = c.marks; c.cur = d; c.marks = dm;
  c.force = null; c.staleSince = -1;
}
const _dirtyK = [];
function shadowCacheCheck(cam) {
  _cacheFrame++;
  _nOn = 0;
  for (let k = 0; k < _cl.length; k++) {
    const pl = _cl[k], c = _sc[k];
    if (c.pending && !pl.shadow.needsUpdate) c.draws++;
    c.pending = false;
    while (c.times.length && _rigNow - c.times[0] > 1000) c.times.shift();
    while (c.deferTimes.length && _rigNow - c.deferTimes[0] > 1000) c.deferTimes.shift();
    if (!_castsNow(pl)) continue;
    _onK[_nOn++] = k;
  }
  if (!_nOn || _cacheHold > 0) return;
  _seenMask = cam?.layers?.mask ?? 1;
  for (let i = 0; i < _nOn; i++) {
    const k = _onK[i], pl = _cl[k], c = _sc[k];
    c.cur.length = 0; c.marks.length = 0; c.deforming = false;
    _lightP[k].setFromMatrixPosition(pl.matrixWorld);
    _lightR[k] = pl.distance || pl.shadow.camera.far;
    mark(c, 'holder'); c.cur.push(_holderOf(k));
    if (pl.isSpotLight) {
      mark(c, 'cone'); _ckT.setFromMatrixPosition(pl.target.matrixWorld); c.cur.push(_ckT.x, _ckT.y, _ckT.z, pl.angle, pl.shadow.focus);
    }
    mark(c, 'light'); c.cur.push(_lightP[k].x, _lightP[k].y, _lightP[k].z);
    mark(c, 'range'); c.cur.push(pl.distance, pl.shadow.camera.near, pl.shadow.camera.far);
    mark(c, 'map'); c.cur.push(pl.shadow.mapSize.x, pl.shadow.mapSize.y, pl.shadow.map, renderer.shadowMap.type);
    mark(c, 'layers'); c.cur.push(_seenMask, pl.shadow.camera.layers.mask);
  }
  if (scene.children) visitCasters(scene);
  // never left undrawn for being out of view (captures draw from other poses, render-real LS5); only ordered after
  const view = cam?.projectionMatrix && cam.matrixWorldInverse;
  if (view) _ckV.setFromProjectionMatrix(_ckM.multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse), cam.coordinateSystem, cam.reversedDepth);
  let used = 0, nDirty = 0;
  for (let i = 0; i < _nOn; i++) {
    const k = _onK[i], pl = _cl[k], c = _sc[k];
    const reason = c.force ?? (c.deforming ? 'deforming' : diffReason(c));
    if (pl.shadow.needsUpdate) { c.reason = reason ?? 'gate'; handOff(c, pl); used++; continue; }
    if (!reason) { c.staleSince = -1; continue; }
    c.reason = reason;
    if (c.staleSince < 0) c.staleSince = _cacheFrame;
    _aside[k] = view && _cacheFrame - c.staleSince < VIEW_FIRST_FRAMES && !_ckV.intersectsSphere(_ckS.set(_lightP[k], _lightR[k])) ? 1 : 0;
    _dirtyK[nDirty++] = k;
  }
  const order = _dirtyK.slice(0, nDirty).sort((a, b) => _aside[a] - _aside[b] || _sc[a].staleSince - _sc[b].staleSince || a - b);
  for (const k of order) {
    const c = _sc[k];
    if (used < _shadowBudget) { handOff(c, _cl[k]); used++; } else { c.deferred++; c.deferTimes.push(_rigNow); }
  }
}
/** Cache the shadow maps of `lights` (casting-shaped, in a fixed order): `holderOf(k)` names what light k draws for,
 *  `castsNow(l)` whether it draws at all, and `skip` is a subtree no casting map shows (the rig's own lights). */
export function initShadowCache({ lights, holderOf, castsNow, skip }) {
  _cl = lights; _holderOf = holderOf; _castsNow = castsNow; _skip = skip;
  _sc = lights.map(newRecord);
  _lightP = lights.map(() => new THREE.Vector3()); _lightR = lights.map(() => Infinity);
  if (!SHADOW_CACHE || !lights.length) return;
  for (const l of lights) _cachedLights.add(l);
  const before = scene.onBeforeRender;
  scene.onBeforeRender = function (r, sc, cam, ...rest) {
    if (typeof before === 'function') before.call(this, r, sc, cam, ...rest);
    if (!_cacheArmed || sc !== scene || scene.overrideMaterial) return;
    _cacheArmed = false;
    shadowCacheCheck(cam);
  };
}
export const cacheRow = (j) => { const c = _sc[j]; return { handoffs: c.handoffs, redraws1s: c.times.length, draws: c.draws, deferred: c.deferred,
  deferred1s: c.deferTimes.length, reason: c.reason, stale: c.staleSince >= 0, deforming: c.deforming }; };
export const cacheState = () => ({ on: SHADOW_CACHE, budget: _shadowBudget, held: _cacheHold });
