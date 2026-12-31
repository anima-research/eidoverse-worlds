import { THREE } from '../core.js';
import { warmDepth } from './warm-queue.js';
import { settings } from '../settings.js';
import { offerToLamps, takeFromLamps, lampReaches, FADE_MS } from './shadow-cache.js';
import { reportPending } from './frame-budget.js';

export function emitterGlow(m) {
  const glow = (m?.emissiveIntensity ?? 1) * Math.max(m?.emissive?.r ?? 0, m?.emissive?.g ?? 0, m?.emissive?.b ?? 0);
  if ((!m?.emissiveMap && glow > 0.5) || (m?.emissiveMap && (m?.emissiveIntensity ?? 1) > 1)) return Math.max(glow, m?.emissiveIntensity ?? 1);
  return 0;
}

import { RENDER_LAYER_BODY } from './layers.js';
export { RENDER_LAYER_DEFAULT, RENDER_LAYER_BODY, castsInto } from './layers.js';   // the one caster-mask rule

const casters = new Map();
let casterCeiling = settings.get('shadows.casters');
let casterBudget = casterCeiling;
export const getCasterCeiling = () => casterCeiling;
settings.subscribe('shadows.casters', (k) => { casterCeiling = k; casterBudget = k; });

const SIZELESS_RADIUS = 0.05;
const _bRel = new THREE.Matrix4(), _bS = new THREE.Sphere();
function localBounds(obj, meshes) {
  obj.updateWorldMatrix(false, true);
  const all = new THREE.Sphere();
  for (const m of meshes) {
    let s;
    if (m.isInstancedMesh) { if (!m.boundingSphere) m.computeBoundingSphere(); s = m.boundingSphere; }
    else if (m.geometry) { if (!m.geometry.boundingSphere) m.geometry.computeBoundingSphere(); s = m.geometry.boundingSphere; }
    if (!s || s.isEmpty() || !Number.isFinite(s.radius)) continue;
    if (m === obj) _bRel.identity();
    else { _bRel.copy(m.matrix); for (let p = m.parent; p && p !== obj; p = p.parent) _bRel.premultiply(p.matrix); }
    all.union(_bS.copy(s).applyMatrix4(_bRel));
  }
  return all.isEmpty() ? { centre: null, radius: SIZELESS_RADIUS } : { centre: all.center.clone(), radius: all.radius };
}

/** The models realizer registers every realized model here; retire releases. A body (avatar.js) registers with
 *  `body: true` and the meshes that may cast (`skip` names the rest): it is ranked like any thing, offered only while
 *  the viewer's shadows.groundCue is 'real' (else its blob stands in), and casts from the sun and spots, never into a
 *  point lamp's cube map (render layer RENDER_LAYER_BODY, which world point lamps' caster mask leaves out; lamp-shadows.js,
 *  shadow-cache.js): an animated body re-dirties all six
 *  faces every frame, and the ground contact comes from the sun and overhead spots. Lamp-wearers cast
 *  from their own lamp as before; they do not register. */
export function registerCaster(id, obj, { body = false, skip = null } = {}) {
  const meshes = [];
  obj.traverse((o) => { if (o.isMesh && o.userData.emitterOf == null && !(skip && skip.test(o.name || ''))) { o.castShadow = false; if (body) o.userData.renderLayers = RENDER_LAYER_BODY; meshes.push(o); } });
  const kept = !!casters.get(id)?.lamps && meshes.length > 0 && meshes.every((m) => offered.has(m));   // reshaped where it stands: the lamps go on showing it
  casters.set(id, { id, obj, meshes, body, casting: false, lamps: kept, warm: 'none', released: false, fade: 0, ...localBounds(obj, meshes) });
}
/** Whether the caster `id` casts now (its shadow drawn or fading in). */
export const casterCasting = (id) => !!casters.get(id)?.casting;
export function releaseCaster(id) {
  const c = casters.get(id);
  if (c) { c.released = true; fading.delete(c); }
  casters.delete(id);
}
export const casterCount = () => casters.size;
export function setCasterBudget(k) { casterBudget = Math.max(0, Math.min(casterCeiling, k)); }
export const getCasterBudget = () => casterBudget;

export { FADE_MS };
const fading = new Set();
let lastFadeTick = 0;
const canFade = (m) => {
  const ms = Array.isArray(m.material) ? m.material : m.material ? [m.material] : [];
  return ms.length > 0 && ms.every((x) => x?.userData?.shadowFade === true);
};
function writeFade(c) {
  for (const m of c.meshes) if (canFade(m)) m.userData.shadowFade = c.fade;
}
function beginFade(c) {
  if (fading.has(c)) return;
  fading.add(c);
  for (const m of c.meshes) if (!m.userData.noDrawBatch) { m.userData.noDrawBatch = true; (c.unbatched ??= []).push(m); }
}
function endFade(c) {
  fading.delete(c);
  for (const m of c.unbatched ?? []) delete m.userData.noDrawBatch;
  c.unbatched = null;
  if (c.fade === 0) for (const m of c.meshes) m.castShadow = false;
}
export function stepFades(now) {
  const dt = lastFadeTick ? Math.min(100, Math.max(0, now - lastFadeTick)) : 0;
  lastFadeTick = now;
  if (!fading.size) return;
  for (const c of fading) {
    const target = c.casting ? 1 : 0;
    c.fade = target > c.fade ? Math.min(1, c.fade + dt / FADE_MS) : Math.max(0, c.fade - dt / FADE_MS);
    writeFade(c);
    if (c.fade === target) endFade(c);
  }
}
export const fadingCount = () => fading.size;

const _at = new THREE.Vector3();
const shownChain = (o) => { for (; o; o = o.parent) if (o.visible === false) return false; return true; };
function placeOf(c) {
  c.obj.updateWorldMatrix(true, false);
  const mw = c.obj.matrixWorld;
  if (c.centre) _at.copy(c.centre).applyMatrix4(mw); else _at.setFromMatrixPosition(mw);
  return c.radius * mw.getMaxScaleOnAxis();
}
const GLOW_BODY_MARGIN = 0.03;
// three draws a caster's depth without its opacity (only map.a against alphaTest), so a blended pane would stamp a solid
// shadow; a cut-out casts, as in Godot's casts_shadows.
const OPAQUE_UNIFORM = 0.99;
const materialCasts = (m) => !m || (!(m.transmission > 0) && !m.transmissionNode?.isNode
  && !(m.transparent && !(m.alphaTest > 0) && !m.alphaHash && (m.opacity ?? 1) < OPAQUE_UNIFORM));
const surfaceCasts = (m) => (Array.isArray(m.material) ? m.material.some(materialCasts) : materialCasts(m.material));
const isGlowBody = (c) => c.meshes.length > 0 && c.meshes.every((m) => emitterGlow(m.material) > 0);
/** Its depth programs are made, or being made from now on. */
function warmed(c) {
  if (c.warm === 'none') {
    c.warm = 'pending';
    warmDepth(`depth ${String(c.id).slice(0, 24)}`, () => (c.released ? [] : c.meshes)).then(() => { c.warm = 'done'; });
    return false;
  }
  return c.warm === 'done';
}
// The budget is the sun's, which draws its list again every frame. The lamps are offered every thing one of them has reached (shadow-cache.js), and
// keep it. A thing's first drawing is work (three makes its records), so new ones take turns, the largest to the eye first.
const NEW_A_FRAME = 8;   // meshes
let waiting = [], offered = new Set();
/** A thing's copies, drawn beside it (realize/instances-draft.js): mesh → InstancedMesh. */
export const copiesOf = new WeakMap();
const _copyS = new THREE.Sphere();
const reached = (lamps, c, r) => lamps.some((p) => lampReaches(p.want, _at, r)) || c.meshes.some((m) => { const k = copiesOf.get(m); if (!k?.boundingSphere) return false;
  _copyS.copy(k.boundingSphere).applyMatrix4(k.matrixWorld); return lamps.some((p) => lampReaches(p.want, _copyS.center, _copyS.radius)); });
/** Every frame: the next few of the new ones. They count as loading, which the governor waits for: it would take the sun's shadows for a slow second here. */
export function beginSome() {
  for (let n = 0; n < NEW_A_FRAME && waiting.length;) {
    const c = waiting.shift(); if (c.released) continue;
    c.lamps = true; n += c.meshes.length;
    for (const m of c.meshes) if (surfaceCasts(m)) { offered.add(m); offerToLamps(m); }
  }
  reportPending('shadows', waiting.length);
}
/** One pass of the budget: `eye` is the camera's world position, `lightsAt[0..nLights)` where every requested light is
 *  (for the glow bodies), `inReach(at, r, eye)` whether any shadow map can hold a sphere there, and `places` the lamps' (shadow-places.js),
 *  dark ones too: the shadows are there when a lamp is switched on. */
export function casterPass(eye, lightsAt, nLights, inReach, places = []) {
  const lamps = places.filter((p) => p.lamp && p.want && p.cache?.rest !== 0), offers = new Set();   // one that is carried past shows no new thing
  const holdsALight = (at, r) => { for (let i = 0; i < nLights; i++) if (lightsAt[i].distanceTo(at) <= r + GLOW_BODY_MARGIN) return true; return false; };
  const ranked = [...casters.values()]
    .map((c) => {
      const r = placeOf(c);
      if (nLights && holdsALight(_at, r) && isGlowBody(c)) return { c, s: -1 };
      let casts = false;
      for (const m of c.meshes) if (surfaceCasts(m)) { casts = true; if (!c.lamps) break; offers.add(m); }
      if (!casts) return { c, s: -1 };
      const size = (r * r) / Math.max(1e-4, _at.distanceToSquared(eye)), fresh = !c.body && !c.lamps && reached(lamps, c, r);
      if (!shownChain(c.obj)) return { c, s: -1, size, fresh };   // hidden (your own body in first person, a thing switched off): no place on the sun's list
      if (c.body && settings.get('shadows.groundCue') !== 'real') return { c, s: -1 };
      // a body casts from the sun and spots only (point lamps' shadowCasterMask leaves it out): it is offered only where
      // one of them reaches it, so a seat always means a shadow
      if (c.body && !inReach(_at, r, eye, 'sunspot')) return { c, s: -1 };
      return { c, s: inReach(_at, r, eye) ? size : 0, size, fresh };
    })
    .sort((a, b) => b.s - a.s);
  for (const m of offered) if (!offers.has(m)) takeFromLamps(m);   // let go, or see-through now
  for (const m of offers) offerToLamps(m);
  offered = offers;
  let enables = 0;
  const edge = casterBudget === 0 ? Infinity : ranked.length >= casterBudget ? ranked[casterBudget - 1].s / 1.5625 : 0;
  for (let i = 0; i < ranked.length; i++) {
    const { c, s } = ranked[i];
    const want = s >= 0 && (i < casterBudget || (c.casting && s >= edge && i < casterBudget + 4));
    if (want && c.casting) { for (const m of c.meshes) { const k = surfaceCasts(m); if (m.castShadow !== k) m.castShadow = k; } continue; }
    if (want === c.casting) continue;
    if (!want) {
      c.casting = false;
      beginFade(c);
      continue;
    }
    if (!warmed(c)) continue;
    if (c.fade > 0) { c.casting = true; beginFade(c); continue; }
    if (enables >= 2) continue;
    enables++;
    c.casting = true;
    writeFade(c);
    for (const m of c.meshes) m.castShadow = surfaceCasts(m);
    beginFade(c);
  }
  waiting = ranked.filter((x) => x.fresh).sort((a, b) => b.size - a.size).map((x) => x.c).filter(warmed);
}

export const casterDebug = () => ({
  casters: casters.size, casterBudget, lampThings: offered.size, waiting: waiting.length,
  casting: [...casters.values()].filter((c) => c.casting).length,
  casterList: [...casters.values()].map((c) => ({ id: String(c.id).slice(0, 24), body: c.body, casting: c.casting, lamps: c.lamps, warm: c.warm, fade: +c.fade.toFixed(3), meshes: c.meshes.length })),
});
