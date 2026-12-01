// shaderbudget — the client half of @world.capacity.shaderKB (shared/shaderbudget.js says why the budget exists; the
// gate itself is render/syncgate.js, WebGL only).
//
// Three jobs, all inert on WebGPU (no gate there):
//   1. feed the world's number to the gate: read from this client's fold on every join and every applied batch, so an
//      owner's change applies to shaders built after it (a shader already refused stays refused until a reload; one
//      already linked stays linked);
//   2. the plain fallback, the last responder: an object whose material was refused is drawn with a flat unlit material
//      in that material's colour (one per refused material, shared by every mesh that wore it). The sky and a draft
//      shader answer first (sky.js, material_draft.js); a pass's own material (a shadow, a depth pass) is refused
//      without a swap;
//   3. say so: 'shader-budget' on the bus for the viewer's chip (ui/capnotice.js), and one `shader-refused` message per
//      refused material to the world's flight recorder, where an agent reads it (world_debug) — parity with the chip.

import { THREE } from '../core.js';
import { bus, tee } from '../base.js';
import { net, replica, sendShaderRefused } from '../net.js';
import { onWorldChange } from '../state.js';
import { resolveVersioned } from '../../../shared/protocol/componentspec.js';

const gate = () => globalThis.__syncGate ?? null;

/** What the chip reads: the budget in force, the world's own number, and what was refused here. */
export function shaderBudgetState() {
  const g = gate(); if (!g) return null;
  const refused = g.refusals;
  return { kb: g.budgetKB, source: g.budgetSource, defaultKB: g.defaultKB, worldKB: g.worldKB(), safeBoot: g.safeBoot,
    refused: refused.length, sky: refused.filter((r) => r.sky).length, largestKB: Math.ceil(Math.max(0, ...refused.map((r) => Math.max(r.vs, r.fs))) / 1000) };
}

function worldKB() {
  const v = resolveVersioned(replica.st?.entities?.['@world']?.c, 'capacity').value?.shaderKB;
  return Number.isInteger(v) && v >= 1 ? v : null;
}

// ---- 2. the plain fallback
const plain = new WeakMap();   // refused material → its flat stand-in
function plainFor(src) {
  let f = plain.get(src); if (f) return f;
  f = new THREE.MeshBasicNodeMaterial({ color: src?.color?.isColor ? src.color.clone() : new THREE.Color(0x8a9099),   // the stand-in box's grey
    side: src?.side ?? THREE.FrontSide, transparent: !!src?.transparent, opacity: src?.opacity ?? 1 });
  f.name = `plain:${src?.name ?? ''}`.slice(0, 64);
  f.userData.shaderFallback = true;
  f.userData.shaderFallbackOf = src;   // what it stands in for: a reader of "the model's own material" reads through it
  plain.set(src, f);
  return f;
}
function swapPlain({ object: o, material: m }) {
  if (!o || !m || m.userData?.shaderFallback) return;   // the plain one refused too (a budget of a few KB): not drawn
  const swap = (x) => (x === m ? plainFor(m) : x);
  if (o.material === m) o.material = plainFor(m);
  else if (Array.isArray(o.material) && o.material.includes(m)) o.material = o.material.map(swap);
  else return;   // a pass's override material: refused, nothing to swap
  // like the stand-in box: never swept into a weather wrap
  o.userData.noWet = true; o.userData.noCloudShadow = true;
}

/** What to put on a mesh for `mat`: the plain stand-in when the gate refused it, else `mat`. Anyone who (re)assigns a
 *  material that may have been refused maps it through this (material_draft.js applyMaterials), or the object would
 *  meet three's cached dead render object and never be drawn. */
export const drawable = (mat) => (mat && !mat.userData?.shaderFallback && gate()?.isRefused?.(mat) ? plainFor(mat) : mat);

// ---- 3. the agent's half: one line per refused material in the world's flight recorder
const entityOf = (o) => { for (let n = o, d = 0; n && d < 32; n = n.parent, d++) if (n.userData?.entityId != null) return n.userData.entityId; return null; };
// paced at one a second (the server records at most 10 in 10 s and 32 a connection), the same shader on many things once
const unsent = [], sentKeys = new Set();
let pacing = null;
function flush() {
  if (pacing || !unsent.length) return;
  if (!sendShaderRefused(unsent[0])) return;   // not joined: the 'net' event retries
  unsent.shift();
  pacing = setTimeout(() => { pacing = null; flush(); }, 1100);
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
  const g = gate(); if (!g) return false;   // WebGPU: nothing is gated
  g.fallback = swapPlain;
  g.drawable = drawable;   // for material_draft.js, which reaches it through the gate (importing this module would pull net.js into its tests)
  g.listeners.push((rec) => {
    const o = rec.object, m = rec.material;
    const what = `${o?.type ?? '?'} ${o?.name || ''} ${m?.type ?? '?'}`.replace(/\s+/g, ' ').trim(), key = `${what}|${rec.vs}|${rec.fs}`;
    if (!sentKeys.has(key) && sentKeys.size < 32) { sentKeys.add(key); unsent.push({ id: entityOf(o), what, vs: rec.vs, fs: rec.fs, budget: rec.budgetKB }); }
    flush();
    announce();
  });
  const feed = () => { g.setWorldKB(worldKB()); announce(); };
  onWorldChange((ev) => { if (ev.type === 'reset') unsent.length = 0; if (ev.type === 'hydrated' || ev.type === 'reset') feed(); });   // a line never lands in the next world's recorder
  bus.on('log-applied', feed);
  bus.on('net', () => { if (net.joined) flush(); });
  feed();
  tee(`[shaderbudget] on: ${g.budgetKB} KB per stage (${g.budgetSource})`);
  return true;
}
