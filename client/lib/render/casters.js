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
export { RENDER_LAYER_DEFAULT, RENDER_LAYER_BODY, castsInto } from './layers.js';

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

/** Register a realized model or body (`body: true`, excluded from point-lamp cube maps) with the shadow budget. */
export function registerCaster(id, obj, { body = false, skip = null } = {}) {
  const meshes = [];
  obj.traverse((o) => { if (o.isMesh && o.userData.emitterOf == null && !(skip && skip.test(o.name || ''))) { o.castShadow = false; if (body) o.userData.renderLayers = RENDER_LAYER_BODY; meshes.push(o); } });
  const kept = !!casters.get(id)?.lamps && meshes.length > 0 && meshes.every((m) => offered.has(m));
  casters.set(id, { id, obj, meshes, body, casting: false, lamps: kept, warm: 'none', released: false, fade: 0, ...localBounds(obj, meshes) });
}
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
function warmed(c) {
  if (c.warm === 'none') {
    c.warm = 'pending';
    warmDepth(`depth ${String(c.id).slice(0, 24)}`, () => (c.released ? [] : c.meshes)).then(() => { c.warm = 'done'; });
    return false;
  }
  return c.warm === 'done';
}
const NEW_A_FRAME = 8;
let waiting = [], offered = new Set();
/** Map from source mesh to its InstancedMesh copies (instances-draft.js). */
export const copiesOf = new WeakMap();
const _copyS = new THREE.Sphere();
const reached = (lamps, c, r) => lamps.some((p) => lampReaches(p.want, _at, r)) || c.meshes.some((m) => { const k = copiesOf.get(m); if (!k?.boundingSphere) return false;
  _copyS.copy(k.boundingSphere).applyMatrix4(k.matrixWorld); return lamps.some((p) => lampReaches(p.want, _copyS.center, _copyS.radius)); });
/** Admit up to `NEW_A_FRAME` queued meshes to lamp shadow maps each frame. */
export function beginSome() {
  for (let n = 0; n < NEW_A_FRAME && waiting.length;) {
    const c = waiting.shift(); if (c.released) continue;
    c.lamps = true; n += c.meshes.length;
    for (const m of c.meshes) if (surfaceCasts(m)) { offered.add(m); offerToLamps(m); }
  }
  reportPending('shadows', waiting.length);
}
/** Rank casters against `eye`, update lamp offers, and apply the sun caster budget. */
export function casterPass(eye, lightsAt, nLights, inReach, places = []) {
  const lamps = places.filter((p) => p.lamp && p.want && p.cache?.rest !== 0), offers = new Set();
  const holdsALight = (at, r) => { for (let i = 0; i < nLights; i++) if (lightsAt[i].distanceTo(at) <= r + GLOW_BODY_MARGIN) return true; return false; };
  const ranked = [...casters.values()]
    .map((c) => {
      const r = placeOf(c);
      if (nLights && holdsALight(_at, r) && isGlowBody(c)) return { c, s: -1 };
      let casts = false;
      for (const m of c.meshes) if (surfaceCasts(m)) { casts = true; if (!c.lamps) break; offers.add(m); }
      if (!casts) return { c, s: -1 };
      const size = (r * r) / Math.max(1e-4, _at.distanceToSquared(eye)), fresh = !c.body && !c.lamps && reached(lamps, c, r);
      if (!shownChain(c.obj)) return { c, s: -1, size, fresh };
      if (c.body && settings.get('shadows.groundCue') !== 'real') return { c, s: -1 };
      if (c.body && !inReach(_at, r, eye, 'sunspot')) return { c, s: -1 };
      return { c, s: inReach(_at, r, eye) ? size : 0, size, fresh };
    })
    .sort((a, b) => b.s - a.s);
  for (const m of offered) if (!offers.has(m)) takeFromLamps(m);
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
