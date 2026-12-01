// shader-budget — the client half of @world.capacity.shaderKB (shared/shader-budget.js says why the budget exists; the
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
import { bus, tee, CONFIG } from '../base.js';
import { net, replica, sendShaderRefused } from '../net.js';
import { onWorldChange } from '../state.js';
import { resolveVersioned } from '../../../shared/protocol/componentspec.js';

const gate = () => globalThis.__syncGate ?? null;

/** What the chip reads: the budget in force, the world's own number, and what was refused here. */
export function shaderBudgetState() {
  const g = gate(); if (!g) return null;
  const refused = g.refusals;
  const plainOnes = refused.filter((r) => !r.sky);
  // plainKB: the budget the last of them was refused under (a later raise doesn't redraw them: the chip says the limit of then)
  return { kb: g.budgetKB, source: g.budgetSource, defaultKB: g.defaultKB, worldKB: g.worldKB(), safeBoot: g.safeBoot,
    refused: refused.length, sky: refused.length - plainOnes.length, plainKB: plainOnes.at(-1)?.budgetKB ?? g.budgetKB,
    skyKB: refused.filter((r) => r.sky).at(-1)?.budgetKB ?? g.budgetKB };
}

function worldKB() {
  const v = resolveVersioned(replica.st?.entities?.['@world']?.c, 'capacity').value?.shaderKB;
  return Number.isInteger(v) && v >= 1 ? v : null;
}

// ---- 2. the plain fallback
const plain = new WeakMap();   // refused material → its flat stand-in
const standsFor = new WeakMap();   // stand-in → the material it stands in for (never in userData: a clone would serialize it)
function plainFor(src) {
  let f = plain.get(src);
  if (!f) {
    f = new THREE.MeshBasicNodeMaterial();
    f.name = `plain:${src?.name ?? ''}`.slice(0, 64);
    f.userData.shaderFallback = true;
    plain.set(src, f); standsFor.set(f, src);
  }
  // kept current with what it stands in for, each time it is asked for (an override's edit lands on the source): its
  // colour, see-through and cut-out. The texture keeps a leaf card a leaf, not a rectangle; the program is still tiny.
  f.color.copy(src?.color?.isColor ? src.color : _grey);
  f.side = src?.side ?? THREE.FrontSide; f.opacity = src?.opacity ?? 1; f.transparent = !!src?.transparent;
  const map = src?.map ?? null, alphaMap = src?.alphaMap ?? null, alphaTest = src?.alphaTest ?? 0;
  if (f.map !== map || f.alphaMap !== alphaMap || f.alphaTest !== alphaTest) { f.map = map; f.alphaMap = alphaMap; f.alphaTest = alphaTest; f.needsUpdate = true; }
  return f;
}
const _grey = new THREE.Color(0x8a9099);   // the stand-in box's grey, for a material with no colour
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
export const drawable = (mat) => (Array.isArray(mat) ? (mat.some((m) => gate()?.isRefused?.(m) && !m.userData?.shaderFallback) ? mat.map(drawable) : mat)
  : mat && !mat.userData?.shaderFallback && gate()?.isRefused?.(mat) ? plainFor(mat) : mat);
/** A reader of "the model's own material" reads through a stand-in to what it stands in for; anything else is itself. */
export const ownOf = (mat) => standsFor.get(mat) ?? mat;

// ---- 3. the agent's half: one line per refused material in the world's flight recorder
const entityOf = (o) => { for (let n = o, d = 0; n && d < 32; n = n.parent, d++) if (n.userData?.entityId != null) return n.userData.entityId; return null; };
// paced at one a second (the server records at most 10 in 10 s and 32 a connection), the same shader on many things once.
// Each is tagged with the world it happened in: one still queued when the page travels is dropped, never told to the next.
const unsent = [], sentKeys = new Set();
let worldNow = null;
let pacing = null;
function flush() {
  while (unsent.length && unsent[0].world !== CONFIG.world) unsent.shift();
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
  g.drawable = drawable; g.ownOf = ownOf;   // for material_draft.js and instances-draft.js, which reach them through the gate (importing this module would pull net.js into their tests)
  g.listeners.push((rec) => {
    const o = rec.object, m = rec.material;
    const id = entityOf(o), what = `${o?.type ?? '?'} ${o?.name || ''} ${m?.type ?? '?'}`.replace(/\s+/g, ' ').trim(), key = `${id}|${what}|${rec.vs}|${rec.fs}`;
    // not a world's refusal when the page set its own budget (?shaderkb) or a safe boot overrode the world's: the
    // recorder would tell agents the world allows less than it does
    const own = g.budgetSource === 'param' || g.budgetSource === 'safe';
    const r = { key, id, what, vs: rec.vs, fs: rec.fs, budget: rec.budgetKB, sky: !!rec.sky };
    // before the world's own number is known it waits: told once the world is known, if the world's number refuses it too
    if (worldNow === null) { if (early.length < 32) early.push(r); }
    else if (!own) queue(r);
    flush();
    announce();
  });
  const feed = () => { g.setWorldKB(worldKB()); announce(); };
  const early = [];   // refusals heard before the first hydrate
  const queue = (r) => { if (!sentKeys.has(r.key) && sentKeys.size < 32) { sentKeys.add(r.key); unsent.push({ ...r, world: CONFIG.world }); } };
  onWorldChange((ev) => {
    if (ev.type !== 'hydrated' && ev.type !== 'reset') return;
    // another world (a travel, a roaming renderer's rejoin): its refusals are its own, counted and told afresh
    if (ev.type === 'hydrated' && worldNow !== null && worldNow !== CONFIG.world) { unsent.length = 0; g.refusals.length = 0; }
    // every join (a reconnect too) is a fresh allowance at the server: the keys are per connection, like its cap
    if (ev.type === 'hydrated') sentKeys.clear();
    if (ev.type === 'hydrated') { worldNow = CONFIG.world; feed(); g.consumeSafe?.();
      // the early ones: now told if the world's own number would refuse them as well
      const own = g.budgetSource === 'param' || g.budgetSource === 'safe';
      for (const r of early.splice(0)) if (!own && Math.max(r.vs, r.fs) > g.budgetKB * 1000) queue({ ...r, budget: g.budgetKB });
      flush();
    } else feed();
  });
  bus.on('log-applied', feed);
  bus.on('net', () => { if (net.joined) flush(); });
  feed();
  tee(`[shader-budget] on: ${g.budgetKB} KB per stage (${g.budgetSource})`);
  return true;
}
