import { THREE } from '../core.js';
import { bus, tee, CONFIG } from '../base.js';
import { net, replica, sendShaderRefused } from '../net.js';
import { onWorldChange } from '../state.js';
import { resolveVersioned } from '../../../shared/protocol/componentspec.js';

const gate = () => globalThis.__syncGate ?? null;

/** The budget in force, the world's own number, and counts of what was refused here; null on WebGPU. */
export function shaderBudgetState() {
  const g = gate(); if (!g) return null;
  const refused = g.refusals;
  const plainOnes = refused.filter((r) => !r.sky);
  return { kb: g.budgetKB, source: g.budgetSource, defaultKB: g.defaultKB, worldKB: g.worldKB(), safeBoot: g.safeBoot,
    refused: refused.length, sky: refused.length - plainOnes.length, plainKB: plainOnes.at(-1)?.budgetKB ?? g.budgetKB,
    skyKB: refused.filter((r) => r.sky).at(-1)?.budgetKB ?? g.budgetKB };
}

function worldKB() {
  const v = resolveVersioned(replica.st?.entities?.['@world']?.c, 'capacity').value?.shaderKB;
  return Number.isInteger(v) && v >= 1 ? v : null;
}

const STAND_IN_GREY = 0x8a9099;
const plain = new WeakMap();
const standsFor = new WeakMap();
function plainFor(src) {
  let f = plain.get(src); if (f) return f;
  f = new THREE.MeshBasicNodeMaterial({ color: src?.color?.isColor ? src.color.clone() : new THREE.Color(STAND_IN_GREY),
    side: src?.side ?? THREE.FrontSide, transparent: !!src?.transparent, opacity: src?.opacity ?? 1,
    map: src?.map ?? null, alphaMap: src?.alphaMap ?? null, alphaTest: src?.alphaTest ?? 0 });
  f.name = `plain:${src?.name ?? ''}`.slice(0, 64);
  f.userData.shaderFallback = true;
  plain.set(src, f); standsFor.set(f, src);
  return f;
}
function swapPlain({ object: o, material: m }) {
  if (!o || !m || m.userData?.shaderFallback) return;
  const swap = (x) => (x === m ? plainFor(m) : x);
  if (o.material === m) o.material = plainFor(m);
  else if (Array.isArray(o.material) && o.material.includes(m)) o.material = o.material.map(swap);
  else return;
  o.userData.noWet = true; o.userData.noCloudShadow = true;
}

/** What to put on a mesh for `mat` (a material or an array of them): the plain stand-in for a refused one, else `mat`.
 *  An array is answered with the same array while its slots are unchanged. Whoever reassigns a material that may have
 *  been refused maps it through this: three would otherwise reuse its cached render object, which never draws. */
const arrays = new WeakMap();
export const drawable = (mat) => {
  if (!Array.isArray(mat)) return mat && !mat.userData?.shaderFallback && gate()?.isRefused?.(mat) ? plainFor(mat) : mat;
  if (!mat.some((m) => m && gate()?.isRefused?.(m) && !m.userData?.shaderFallback)) return mat;
  const next = mat.map(drawable), was = arrays.get(mat);
  if (was && was.length === next.length && was.every((m, i) => m === next[i])) return was;
  arrays.set(mat, next); return next;
};
/** The material a stand-in stands in for; any other material is returned as is. */
export const ownOf = (mat) => standsFor.get(mat) ?? mat;

const entityOf = (o) => { for (let n = o, d = 0; n && d < 32; n = n.parent, d++) { const id = n.userData?.entityId ?? n.userData?.instancesOf; if (id != null) return id; } return null; };
const REPORT_EVERY_MS = 1100;
const unsent = [], sentKeys = new Set();
let worldNow = null;
let pacing = null;
function flush() {
  while (unsent.length && unsent[0].world !== CONFIG.world) unsent.shift();
  if (pacing || !unsent.length) return;
  if (!sendShaderRefused(unsent[0])) return;
  unsent.shift();
  pacing = setTimeout(() => { pacing = null; flush(); }, REPORT_EVERY_MS);
}

let painted = '';
function announce() {
  const s = shaderBudgetState(); if (!s) return;
  const key = JSON.stringify(s);
  if (key === painted) return;
  painted = key;
  bus.emit('shader-budget', s);
}

export function initShaderBudget() {
  const g = gate(); if (!g) return false;
  g.fallback = swapPlain;
  g.drawable = drawable; g.ownOf = ownOf;
  g.listeners.push((rec) => {
    const o = rec.object, m = rec.material;
    const id = entityOf(o), what = `${o?.type ?? '?'} ${o?.name || ''} ${m?.type ?? '?'}`.replace(/\s+/g, ' ').trim(), key = `${id}|${what}|${rec.vs}|${rec.fs}`;
    const own = g.budgetSource === 'param' || g.budgetSource === 'safe';
    const r = { key, id, what, vs: rec.vs, fs: rec.fs, budget: rec.budgetKB, sky: !!rec.sky };
    if (worldNow === null) { if (beforeHydrate.length < 32) beforeHydrate.push(r); }
    else if (!own) queue(r);
    flush();
    announce();
  });
  const feed = () => { g.setWorldKB(worldKB()); announce(); };
  const beforeHydrate = [];
  const queue = (r) => { if (!sentKeys.has(r.key) && sentKeys.size < 32) { sentKeys.add(r.key); unsent.push({ ...r, world: CONFIG.world }); } };
  onWorldChange((ev) => {
    if (ev.type !== 'hydrated' && ev.type !== 'reset') return;
    if (ev.type === 'hydrated' && worldNow !== null && worldNow !== CONFIG.world) { unsent.length = 0; g.refusals.length = 0; }
    if (ev.type === 'hydrated') sentKeys.clear();
    if (ev.type === 'hydrated') { worldNow = CONFIG.world; feed(); g.consumeSafe?.();
      const own = g.budgetSource === 'param' || g.budgetSource === 'safe';
      for (const r of beforeHydrate.splice(0)) if (!own && Math.max(r.vs, r.fs) > g.budgetKB * 1000) queue({ ...r, budget: g.budgetKB });
      flush();
    } else feed();
  });
  bus.on('log-applied', feed);
  bus.on('net', () => { if (net.joined) flush(); });
  feed();
  tee(`[shaderbudget] on: ${g.budgetKB} KB per stage (${g.budgetSource})`);
  return true;
}
