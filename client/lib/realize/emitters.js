import { THREE, scene } from '../core.js';
import { bus } from '../base.js';
import { primeFiles } from '../assets.js';
import { entities, findPart } from '../world.js';
import { resolveParticles, effectBlobName, effectProblem, readableEffect, QUALITY_TIERS } from '../../../shared/particle-effects.js';
import { buildEmitter } from './particle-fx.js';
import { linkSubEmitters, retunable } from '../../../shared/particle-sim.js';
import { makeEmitterRegistry, retireEmitter } from './emitter-field.js';
import { autoHooks as autos, ownHook } from '../render/auto-hooks.js';
import { sendRequest } from '../net.js';

const textureCache = new Map();

async function spriteTexture(path) {
  if (!path) return null;
  if (!textureCache.has(path)) {
    textureCache.set(path, (async () => {
      await primeFiles([path]);
      const bytes = globalThis.Deno.readFileSync(path);
      return globalThis.loadImageTexture(bytes, { srgb: true });
    })().catch((e) => {
      console.warn(`[emitters] sprite ${path} unavailable — using the preset's own look`, e);
      textureCache.delete(path);
      return null;
    }));
  }
  return textureCache.get(path);
}

let tier = 'auto';
const handles = new Set();

export function setEmitterQuality(next) {
  if (!Object.hasOwn(QUALITY_TIERS, next) || next === tier) return false;
  tier = next;
  for (const h of handles) h.setTier?.(tier);
  return true;
}
export const emitterQuality = () => tier;
/** Live emitters: the governor's cue to bother at all, and the cleanup test's leak check. */
export const emitterCount = () => handles.size;

const stored = new Map();
const waiting = new Map();
function lookup(name) { const d = stored.get(name); return d && typeof d.then !== 'function' ? d : null; }
function fetchEffect(name, id) {
  (waiting.get(name) ?? waiting.set(name, new Set()).get(name)).add(id);
  if (stored.has(name)) return;
  stored.set(name, sendRequest('effect', { name }).then((r) => {
    const doc = r?.ok && r.effect && readableEffect(r.effect) ? r.effect : null;   // kept AS WRITTEN: resolveParticles reads it (a target's driven flag is the author's)
    if (!doc) console.warn(`[emitters] effect ${name}: ${r?.refused?.reason ?? (r?.effect ? effectProblem(r.effect) : 'not stored here')}`);
    stored.set(name, doc);
    for (const x of waiting.get(name) ?? []) { const v = lastValue.get(x); if (v !== undefined) applyFrom(x, v); }
    waiting.delete(name);
  }).catch(() => { stored.delete(name); }));
}
const lastValue = new Map();
/** A stored effect document this viewer has loaded, by blob name, as its author wrote it (the inspector reads it through readableEffect), or null. */
export const effectLookup = (name) => lookup(name);

/** The share of particles this viewer draws (its quality tier): every emitter, splashes too (realize/splashes.js). */
export const emitterBudget = () => QUALITY_TIERS[tier] ?? 1;
const budget = emitterBudget;

/** One resolved effect's emitters in a group (at, scale), sub-emitters linked: what a `particles` value draws, and the
 *  splashes too (realize/splashes.js). opts go to each buildEmitter (onCollision, far). The caller adds the group. */
export async function buildEffect(resolved, { name, ...opts } = {}) {
  const group = new THREE.Group();
  group.name = name;
  group.position.set(resolved.at[0], resolved.at[1], resolved.at[2]);
  group.scale.setScalar(resolved.scale);
  const parts = [];
  try {
    for (const [i, em] of resolved.emitters.entries()) {
      const map = await spriteTexture(em.render.texture);
      const fx = buildEmitter(em, { map, seed: (resolved.seed + Math.imul(i, 0x9e3779b1)) >>> 0, name: `${name}_${i}`, budget, ...opts });
      if (!resolved.playing) fx.setEmitting(false);
      parts.push(fx); group.add(fx.mesh);
    }
  } catch (e) { for (const fx of parts) fx.dispose(); throw e; }
  linkSubEmitters(resolved.emitters, parts.map((fx) => fx.sim));
  return { group, parts };
}

/** One frame of an effect's emitters: every one's frame first (a sub-emitter's target, idle since its last burst,
 *  included), then each steps, so a source's sub-emit lands in a target that knows where it is this frame. */
export function updateEffect(group, parts, now) {
  group.updateWorldMatrix(true, true);
  for (const fx of parts) fx.sim.setFrame(fx.mesh.matrixWorld.elements);
  for (const fx of parts) fx.update(now);
}

async function build(resolved, { id }) {
  const ent = entities.get(id);
  if (!ent) throw new Error(`entity ${id} is not in the scene`);
  const host = (resolved.part && findPart(ent, resolved.part)) || ent;
  const { group, parts } = await buildEffect(resolved, { name: `particles_${id}_${resolved.effect}` });
  host.add(group);
  for (const o of [group, ...parts.map((p) => p.mesh)]) { o.userData.emitterOf = id; o.userData.entityId = id; o.userData.noWet = true; o.userData.noCloudShadow = true; }
  const update = ownHook(() => {
    if (resolved.part && group.parent === ent) { const p = findPart(ent, resolved.part); if (p) p.add(group); }
    updateEffect(group, parts, performance.now()); });
  autos().push(update);
  const handle = {
    id, update, mesh: group, parts,
    setEmitting(on) { for (const fx of parts) fx.setEmitting(on); },
    setTier() { },
    /** The same effect with other numbers (sameEffect). */
    retune(next) {
      resolved = next; group.position.fromArray(next.at); group.scale.setScalar(next.scale);
      next.emitters.forEach((em, i) => parts[i].retune(em)); handle.setEmitting(next.playing);
    },
    dispose() {
      handles.delete(handle);
      group.parent?.remove(group);
      for (const fx of parts) fx.dispose();
    },
  };
  handles.add(handle);
  return handle;
}

/** Is `b` the effect running as `a`, with other numbers and played or not? Then it goes on, and nothing is made again. */
const sameEffect = (a, b) => a.seed === b.seed && retunable({ ...a, playing: 0 }, { ...b, playing: 0 });
const registry = makeEmitterRegistry({
  autos: autos(),
  build, same: sameEffect,
  onError: (e, id) => console.warn(`[emitters] ${id}: ${e?.message ?? e}`),
});

const pending = new Map();

function applyFrom(id, data) {
  if (data == null) { lastValue.delete(id); pending.delete(id); void registry.apply(id, null); return; }
  lastValue.set(id, data);
  const norm = resolveParticles(data, { entityId: id, lookup });
  if (!norm.ok) {
    const name = effectBlobName(data?.effect);
    if (norm.pending && name) { fetchEffect(name, id); return; }
    console.warn(`[emitters] ${id}: ${norm.why}`);
    void registry.apply(id, null);
    return;
  }
  if (norm.notes?.length) console.warn(`[emitters] ${id}: ${norm.notes.join(' · ')}`);
  delete norm.notes;
  if (!entities.get(id)) { pending.set(id, norm); return; }
  pending.delete(id);
  void registry.apply(id, norm);
}

bus.on('comp', ({ id, type, data }) => {
  if (type !== 'particles') return;
  applyFrom(id, data);
});

bus.on('entity', ({ id, kind }) => {
  if (kind === 'remove' || kind === 'demote') {
    pending.delete(id);
    registry.retire(id);
  } else if (kind === 'spawn') {
    registry.retire(id);
    if (pending.has(id)) {
      const emitter = pending.get(id);
      pending.delete(id);
      void registry.apply(id, emitter);
    }
  }
});

bus.on('world-reset', () => clearEmitters());

const fxRegistry = makeEmitterRegistry({
  autos: autos(),
  build: (emitter, { id }) => build(emitter, { id: id.slice(3) }),
  onError: (e, id) => console.warn(`[emitters] ${id}: ${e?.message ?? e}`),
});
const fxOn = new Set();
/** Turn a held thing's fx on (fx = grabbable.fx {particles, at}) or off (null). Idempotent. */
export function setPressFx(id, fx) {
  if (!fx) { if (fxOn.delete(id)) void fxRegistry.apply(`fx:${id}`, null); return; }
  if (!entities.get(id)) return;
  const norm = resolveParticles(fx.particles, { entityId: id, lookup });
  if (!norm.ok) { if (norm.pending) fetchEffect(effectBlobName(fx.particles?.effect), id); if (fxOn.delete(id)) void fxRegistry.apply(`fx:${id}`, null); return; }
  delete norm.notes; norm.at = fx.at ?? norm.at;
  fxOn.add(id); void fxRegistry.apply(`fx:${id}`, norm);
}
export const pressFxOn = () => [...fxOn];

/** World teardown (a world switch, a reset): every emitter goes, and the hook array comes back to where it started. */
export function clearEmitters() {
  pending.clear(); lastValue.clear();
  registry.retireAll();
  fxRegistry.retireAll(); fxOn.clear();
  for (const h of [...handles]) retireEmitter(h, autos());
  handles.clear();
}

export { registry as _registry };
