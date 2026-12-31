import { THREE, scene } from '../core.js';
import { CONFIG } from '../base.js';
import { settings, lightBudget } from '../settings.js';
import { castsInto, sunShows, RENDER_LAYER_BODY } from './layers.js';

const SHADOW_CACHE = CONFIG.params.get('shadowcache') !== '0';
export const shadowCacheOn = () => SHADOW_CACHE;
let _shadowBudget = lightBudget().shadowUpdates;
export function setShadowUpdateBudget(k) { if (Number.isFinite(+k)) _shadowBudget = Math.max(1, Math.round(+k)); }
export const shadowUpdateBudget = () => _shadowBudget;
settings.subscribe('tier', () => { _shadowBudget = lightBudget().shadowUpdates; });
let _places = () => [], _draw = () => {}, _skip = null;
const newRecord = (was) => { const c = {
  drawn: null, headerEnd: 0, cur: [], marks: [],
  dynDrawn: null, dynCur: [], dynSet: new Set(), dynBounds: [],
  staticCached: false, mode: null, staticDraws: 0, dynamicDraws: 0,
  force: 'first', staleSince: -1, reason: null, deforming: false,
  handoffs: 0, deferred: 0, times: [], deferTimes: [], addDraws: 0,
  still: new Set(), todo: new Set(), todoBounds: [], again: null,
  head: [], rest: was?.rest ?? 1, movedAt: was?.movedAt ?? -Infinity, since: was?.since ?? 0,
}; c.shows = (o) => showsIn(o, c); return c; };
const recordOf = (p) => (p.cache ??= newRecord(p.lamp?.place?.cache));
/** Force `p`'s shadow map to redraw on the next frame regardless of budget. */
export const drawAtOnce = (p) => { recordOf(p).force = 'map'; };
let _cacheHold = 0, _cacheArmed = false, _cacheFrame = 0, _rigNow = 0;
export function armShadowCache(now) { _rigNow = now; _cacheArmed = true; }
export function holdShadowCache(on) {
  if (on) { _cacheHold++; return; }
  if (_cacheHold === 0) return;
  if (--_cacheHold === 0) for (const p of _places()) recordOf(p).force ??= 'release';
}

const _ckS = new THREE.Sphere(), _ckV = new THREE.Frustum(), _ckM = new THREE.Matrix4();
const VIEW_FIRST_FRAMES = 30;
const PROMOTE_MS = 150, SETTLE_MS = 500;
export const FADE_MS = 300;
function moved(s) { if (_rigNow - s.movedAt > SETTLE_MS + FADE_MS) s.since = _rigNow; s.movedAt = _rigNow; }
const ran = (s) => s.movedAt - s.since, back = (s) => Math.max(0, Math.min(1, (_rigNow - s.movedAt - SETTLE_MS) / FADE_MS));
const _on = [], _axis = new THREE.Vector3(), _to = new THREE.Vector3();
/** Return true if sphere (`at`, `r`) intersects lamp `w`'s range and spot cone. */
export function lampReaches(w, at, r) {
  const x = at.x - w.pos.x, y = at.y - w.pos.y, z = at.z - w.pos.z, far = w.far + r;
  if (x * x + y * y + z * z > far * far) return false;
  const d = _to.set(x, y, z).length();
  if (!(w.angle > 0) || d <= r) return true;
  return Math.acos(Math.max(-1, Math.min(1, _to.dot(_axis.set(0, 0, -1).applyQuaternion(w.q)) / d))) - Math.asin(Math.min(1, r / d)) <= w.angle;
}
function mark(arr, marks, tag) { marks.push(arr.length, tag); }
function pushMaterial(s, m) {
  if (!m) { s.cur.push(null); return; }
  s.cur.push(m, m.version, m.side, m.shadowSide, m.visible, m.alphaTest);
  if (m.positionNode || m.castShadowPositionNode) s.deforming = true;
}
function pushShape(s, o) {
  const g = o.geometry, pos = g.attributes?.position;
  mark(s.cur, s.marks, 'geometry'); s.cur.push(g, pos ? pos.version : -1, g.index ? g.index.version : -1, g.drawRange.start, g.drawRange.count);
  mark(s.cur, s.marks, 'matrix'); const e = o.matrixWorld.elements; for (let i = 0; i < 16; i++) s.cur.push(e[i]);
  mark(s.cur, s.marks, 'material');
  if (Array.isArray(o.material)) { s.cur.push(o.material.length); for (const m of o.material) pushMaterial(s, m); } else pushMaterial(s, o.material);
  if (o.isInstancedMesh) { mark(s.cur, s.marks, 'instances'); s.cur.push(o.count, o.instanceMatrix.version); }
  if (o.morphTargetInfluences) { mark(s.cur, s.marks, 'morph'); for (const v of o.morphTargetInfluences) s.cur.push(v); }
  if (o.isSkinnedMesh) s.deforming = true;
}
function differs(a, b) {
  if (a === b) return null;
  const x = a.cur, y = b.cur, n = Math.min(x.length, y.length);
  let i = 0; while (i < n && x[i] === y[i]) i++;
  if (i === n && x.length === y.length) return null;
  let tag = null;
  for (let j = 0; j < b.marks.length && b.marks[j] <= i; j += 2) tag = b.marks[j + 1];
  return tag;
}
// reads pushShape's 27-slot layout by position: change both
function standsAs(c, o) {
  const g = o.geometry, m = o.material, e = o.matrixWorld.elements;
  if (c.length !== 27 || c[21] !== m) return false;
  for (let i = 0; i < 16; i++) if (c[i + 5] !== e[i]) return false;
  return c[0] === g && c[1] === (g.attributes?.position?.version ?? -1) && c[2] === (g.index?.version ?? -1) && c[3] === g.drawRange.start && c[4] === g.drawRange.count
    && c[22] === m.version && c[23] === m.side && c[24] === m.shadowSide && c[25] === m.visible && c[26] === m.alphaTest
    && !m.positionNode && !m.castShadowPositionNode && !o.isSkinnedMesh && !o.isInstancedMesh && !o.morphTargetInfluences;
}
const _shapes = new WeakMap(); let _look = { cur: [], marks: [], deforming: false };
function shapeOf(o) {
  let s = _shapes.get(o);
  if (s) {
    if (s.frame === _cacheFrame) return s;
    s.frame = _cacheFrame;
    if (standsAs(s.is.cur, o)) return s;
  }
  _look.cur.length = _look.marks.length = 0; _look.deforming = false;
  pushShape(_look, o);
  const why = s && differs(s.is, _look), { deforming } = _look;
  if (!s || why) {
    if (s) {
      if (why === 'matrix' || why === 'instances' || why === 'morph') {
        s.streak = _rigNow - s.movedAt <= PROMOTE_MS ? s.streak + 1 : 0;
        if (s.streak >= 3) s.dynUntil = _rigNow + SETTLE_MS;
      }
      moved(s);
    } else {
      _shapes.set(o, s = { frame: _cacheFrame, is: null, movedAt: -Infinity, since: 0, streak: 0, dynUntil: -Infinity });
    }
    s.is = _look; _look = { cur: [], marks: [], deforming: false };
  }
  s.is.deforming = deforming;
  return s;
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

const LOOKS = 8, MOST_LOOKS = 256, OUT_MS = 10000, SWING_MS = 1200, REST_STEPS = 3;
const _things = new Map(), _hot = new Set(), _suns = new Map(); let _order = null, _next = 0;
export function offerToLamps(o) {
  if (_things.has(o)) return;
  _things.set(o, { is: null, shown: false, moving: false, changedAt: -Infinity, out: false, at: new THREE.Sphere(), from: _rigNow, frame: -1 }); _hot.add(o); _order = null;
}
export function takeFromLamps(o) {
  if (!_things.delete(o)) return;
  _hot.delete(o); _suns.delete(o); _order = null;
  for (const { cache: c } of _places()) if (c?.still.delete(o)) { c.todo.delete(o); c.again ??= 'casters'; }
}
export const offeredToLamps = (o) => _things.has(o);
const stands = (s) => (ran(s) <= SWING_MS ? 1 : Math.max(back(s), 1 - (ran(s) - SWING_MS) / FADE_MS));
function showsIn(o, c) {
  if (c.rest === 0 && o.castShadow !== true) return 0;
  const t = _things.get(o); if (!t?.is) return sunShows(o);
  if (!c.still.has(o) && !c.dynSet.has(o)) return 0;
  return fadeIn(o, t, c);
}
function fadeIn(o, t, c) {
  const sun = sunShows(o); if (sun === 1 || c.rest === 0 || t.is.deforming) return sun;
  return Math.max(sun, Math.min(c.rest, stands(_shapes.get(o)), (_rigNow - t.from) / FADE_MS));
}
function inScene(o) {
  if ((o.layers.mask & _seenMask) === 0 || !o.geometry || (o.isInstancedMesh && o.count === 0)) return false;
  for (; o.visible && o !== _skip; o = o.parent) if (!o.parent) return o.isScene === true;
  return false;
}
const keeps = (c, w, o, t) => t.shown && !t.moving && (c.rest > 0 || o.castShadow) && castsInto(o, w.mask) && lampReaches(w, t.at.center, t.at.radius);
function look(o, t = _things.get(o)) {
  if (t.frame === _cacheFrame) return;
  t.frame = _cacheFrame;
  const s = shapeOf(o), shown = inScene(o), recent = _rigNow - s.movedAt < SETTLE_MS, quiet = _rigNow - t.changedAt >= OUT_MS;
  if (t.is && (t.is !== s.is || t.shown !== shown)) { t.out = !quiet; t.changedAt = _rigNow; } else if (quiet) t.out = false;
  const moving = s.is.deforming || t.out || stands(s) < 1;
  if (t.is !== s.is || t.shown !== shown || t.moving !== moving) {
    const why = (t.is && differs(t.is, s.is)) ?? 'casters';
    boundsOf(o); t.at.copy(_ckS); t.is = s.is; t.shown = shown; t.moving = moving;
    for (const { lamp, cache: c, want: w } of _places()) {
      if (!lamp || !c || !w) continue;
      if (c.still.has(o)) c.again ??= why;
      if (keeps(c, w, o, t)) { c.still.add(o); c.todo.add(o); } else if (c.still.delete(o)) c.todo.delete(o);
    }
  }
  if (moving || recent) _hot.add(o); else _hot.delete(o);
  if (moving && shown) for (const p of _on) {
    const c = p.cache; if (!castsInto(o, p.want.mask) || !lampReaches(p.want, t.at.center, t.at.radius)) continue;
    const as = fadeIn(o, t, c); if (as > 0) pushDynamic(c, o, s.is, as, t.at);
  }
}
function lookAround() {
  _order ??= [..._things.keys()];
  for (let i = Math.min(MOST_LOOKS, Math.ceil(_order.length / LOOKS)); i > 0; i--) look(_order[_next = (_next + 1) % _order.length]);
  for (const o of _hot) look(o);
}
function lookAtLamp(p) {
  const c = p.cache, was = c.rest; let i = 0; while (i < c.headerEnd && c.head[i] === c.cur[i]) i++;
  const other = i < c.headerEnd || c.head.length !== c.headerEnd;
  if (other) {
    let tag = null; for (let j = 0; j < c.marks.length && c.marks[j] <= i; j += 2) tag = c.marks[j + 1];
    if (c.head.length && (tag === 'light' || tag === 'cone' || tag === 'range')) moved(c);
    c.head = c.cur.slice();
  }
  c.rest = ran(c) > 0 ? Math.floor(back(c) * REST_STEPS) / REST_STEPS : 1;
  if (other || (was === 0 && c.rest > 0)) { c.still.clear(); for (const [o, t] of c.rest > 0 ? _things : _suns) if (keeps(c, p.want, o, t)) c.still.add(o); }
  if (other || c.rest > was) c.todo = new Set(c.still);
}
function pushDynamic(c, o, is, fade, at) {
  c.dynCur.push(o, is, fade); c.dynSet.add(o);
  if (is.deforming) c.deforming = true;
  c.dynBounds.push(at.center.x, at.center.y, at.center.z, o.frustumCulled === false ? Infinity : at.radius);
}
// What three's shadow pass draws: its _projectObject skips an invisible object's subtree, and a shadow camera left on
// layer 0 borrows the frame camera's layer mask.
function visitCasters(o) {
  if (!o.visible || o === _skip) return;
  if (o.castShadow && o.geometry && (o.isMesh || o.isLine || o.isPoints) && (o.layers.mask & _seenMask) !== 0 && !(o.isInstancedMesh && o.count === 0)) {
    const t = _things.get(o); if (t) { look(o, t); _suns.set(o, t); } else {
    boundsOf(o);
    let s = null, fade, dyn = false;
    for (const p of _on) {
      if (!castsInto(o, p.want.mask) || !lampReaches(p.want, _ckS.center, _ckS.radius)) continue;
      if (!s) {
        s = shapeOf(o); fade = o.userData.shadowFade;
        dyn = s.is.deforming || o.userData.renderLayers === RENDER_LAYER_BODY || (fade !== undefined && fade < 1) || _rigNow < s.dynUntil;
      }
      const c = p.cache;
      if (dyn) pushDynamic(c, o, s.is, fade, _ckS); else c.cur.push(o, s.is, fade);
    } }
  }
  const ch = o.children;
  for (let i = 0; i < ch.length; i++) visitCasters(ch[i]);
}
function diffList(a, b, headerEnd, marks) {
  if (!a) return 'first';
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i++) {
    if (a[i] === b[i]) continue;
    if (i < headerEnd) {
      let tag = 'holder';
      for (let j = 0; j < marks.length && marks[j] <= i; j += 2) tag = marks[j + 1];
      return tag;
    }
    const slot = (i - headerEnd) % 3;
    if (slot === 0) return 'casters';
    if (slot === 2) return 'fade';
    const why = differs(a[i], b[i]);
    if (why) return why;
  }
  return a.length === b.length ? null : 'casters';
}
const _toDraw = [];
function handOff(p, mode) {
  const c = p.cache; c.mode = mode; _toDraw.push(p);
  c.handoffs++; c.times.push(_rigNow);
  if (mode === 'dynamic') c.dynamicDraws++;
  else if (mode === 'add') c.addDraws++;
  else { c.staticDraws++; c.again = null; }
  c.todoBounds.length = 0;
  if (mode === 'add') for (const o of c.todo) { const { center, radius } = _things.get(o).at; c.todoBounds.push(center.x, center.y, center.z, o.frustumCulled === false ? Infinity : radius); }
  if (mode === 'static+dynamic') c.staticCached = true;
  else if (mode === 'full') c.staticCached = false;
  const d = c.drawn ?? []; c.drawn = c.cur; c.cur = d;
  const dd = c.dynDrawn ?? []; c.dynDrawn = c.dynCur; c.dynCur = dd;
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
    c.dynCur.length = 0; c.dynSet.clear(); c.dynBounds.length = 0;
    c.deforming = false;
    mark(c.cur, c.marks, 'holder'); c.cur.push(w.key);
    if (w.angle > 0) { mark(c.cur, c.marks, 'cone'); c.cur.push(w.q.x, w.q.y, w.q.z, w.q.w, w.angle); }
    mark(c.cur, c.marks, 'light'); c.cur.push(w.pos.x, w.pos.y, w.pos.z);
    mark(c.cur, c.marks, 'range'); c.cur.push(w.far, w.bias, w.normalBias);
    mark(c.cur, c.marks, 'layers'); c.cur.push(_seenMask, w.mask);
    c.headerEnd = c.cur.length;
    lookAtLamp(p);
  }
  _suns.clear();
  if (scene.children) visitCasters(scene);
  lookAround();
  // out-of-view lamps are ordered after, never skipped (captures render from other poses)
  const view = cam?.projectionMatrix && cam.matrixWorldInverse;
  if (view) _ckV.setFromProjectionMatrix(_ckM.multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse), cam.coordinateSystem, cam.reversedDepth);
  const waiting = []; let used = 0;
  for (const p of _on) {
    const c = p.cache;
    const staticReason = c.force ?? (!SHADOW_CACHE ? 'off' : diffList(c.drawn, c.cur, c.headerEnd, c.marks) ?? c.again);
    const dynReason = c.deforming ? 'deforming' : diffList(c.dynDrawn, c.dynCur, 0, null);
    let reason = null, mode = null;
    if (staticReason) {
      reason = staticReason;
      const lampMoved = staticReason === 'light' || staticReason === 'cone' || staticReason === 'range';
      mode = (!SHADOW_CACHE || c.dynSet.size === 0 || lampMoved) ? 'full' : 'static+dynamic';
    } else if (c.todo.size) {
      reason = 'added';
      mode = c.staticCached || (!dynReason && c.dynSet.size === 0) ? 'add' : c.dynSet.size === 0 ? 'full' : 'static+dynamic';
    } else if (dynReason) {
      reason = dynReason;
      mode = c.staticCached ? 'dynamic' : (c.dynSet.size === 0 ? 'full' : 'static+dynamic');
    }
    if (!reason) { c.staleSince = -1; continue; }
    c.reason = reason; c.nextMode = mode;
    if (reason === 'map' || !SHADOW_CACHE) { handOff(p, mode); used++; continue; }
    if (c.staleSince < 0) c.staleSince = _cacheFrame;
    c.aside = view && _cacheFrame - c.staleSince < VIEW_FIRST_FRAMES && !_ckV.intersectsSphere(_ckS.set(p.want.pos, p.want.far)) ? 1 : 0;
    waiting.push(p);
  }
  waiting.sort((a, b) => a.cache.aside - b.cache.aside || a.cache.staleSince - b.cache.staleSince);
  for (const p of waiting) if (used < _shadowBudget) { handOff(p, p.cache.nextMode); used++; } else { p.cache.deferred++; p.cache.deferTimes.push(_rigNow); }
}
/** Attach the shadow-cache hook to `scene.onBeforeRender`; `draw` receives only places needing a redraw. */
export function initShadowCache({ places, draw, skip }) {
  _places = places; _draw = draw; _skip = skip;
  const before = scene.onBeforeRender;
  scene.onBeforeRender = function (r, sc, cam, ...rest) {
    if (typeof before === 'function') before.call(this, r, sc, cam, ...rest);
    // three's compileAsync invokes onBeforeRender without drawing
    if (!_cacheArmed || sc !== scene || scene.overrideMaterial || r?._compilationPromises) return;
    if (cam.userData.renderLane === 'mirror') return;
    _cacheArmed = false;
    shadowCacheCheck(cam);
    _draw(r, sc, cam, _toDraw);
    for (const { cache: c } of _toDraw) for (const o of c.todo) if (showsIn(o, c) >= c.rest) c.todo.delete(o);
  };
}
export const cacheRow = (p) => { const c = recordOf(p); return { handoffs: c.handoffs, redraws1s: c.times.length, deferred: c.deferred,
  deferred1s: c.deferTimes.length, reason: c.reason, stale: c.staleSince >= 0, deforming: c.deforming,
  mode: c.mode, staticCached: c.staticCached, staticDraws: c.staticDraws, dynamicDraws: c.dynamicDraws, dynamicCount: c.dynSet.size,
  addDraws: c.addDraws, still: c.still.size, todo: c.todo.size, rest: c.rest }; };
export const cacheState = () => ({ on: SHADOW_CACHE, budget: _shadowBudget, held: _cacheHold });
