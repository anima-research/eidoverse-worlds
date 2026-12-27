// shared/layers.js — Unsigned 32-bit render layers (`layer` + `@world.render-layers`)
// and legacy `hesperus/layer` compatibility.
// Uses unsigned `((1 << bit) >>> 0)` everywhere so bit 31 never signs negative.
// Pure JS: zero Node/DOM dependencies.

import { recordComponents } from './protocol/view.js';
import { isVrmModel } from './eido.js';
import { SLUG_KEY_RE } from './rules.js';

export const LAYER_KEY = 'hesperus/layer';
export const LAYERS = ['environment', 'structure', 'props', 'lights', 'signs', 'people', 'other'];
export const LAYER_HINT = {
  environment: 'floors, terrain meshes, backdrops: off for clicks by default',
  structure: 'built walls, floors and roofs',
  props: 'models: crates, furniture, things to move',
  lights: 'lights on their own',
  signs: 'text and pictures',
  people: 'avatar models and what rides them',
  other: 'everything else',
};

export const RENDER_LAYER_BODY = 1;
export const RENDER_LAYER_PRIVATE_BODY = 31;
export const CUSTOM_LAYER_BASE_BIT = 7;
export const CUSTOM_LAYER_MAX_BIT = 30;
export const MAX_RENDER_LAYERS = 24;
export const MAX_ENTITY_LAYERS = 4;

/** Built-in render layer bit indices (0..6). Bits 7..30 are `@world.render-layers`; bit 31 is private body. */
export const BUILTIN_LAYER_BITS = Object.freeze({
  environment: 0,
  people: 1,
  structure: 2,
  props: 3,
  lights: 4,
  signs: 5,
  other: 6,
});

/** Unsigned 32-bit mask for a single bit index (0..31). Never negative (bit 31 === 0x80000000). */
export function layerBitMask(bit) {
  if (!Number.isInteger(bit) || bit < 0 || bit > 31) return 0;
  return ((1 << bit) >>> 0);
}

/** Resolve a single LayerSpec (int 0..31, built-in name, or `@world.render-layers` custom name) to bit 0..31, or -1. */
export function resolveLayerBit(spec, worldRenderLayers = []) {
  if (Number.isInteger(spec) && spec >= 0 && spec <= 31) return spec;
  if (typeof spec === 'string') {
    if (Object.hasOwn(BUILTIN_LAYER_BITS, spec)) return BUILTIN_LAYER_BITS[spec];
    if (Array.isArray(worldRenderLayers)) {
      const idx = worldRenderLayers.indexOf(spec);
      if (idx >= 0 && idx < MAX_RENDER_LAYERS) return CUSTOM_LAYER_BASE_BIT + idx;
    }
  }
  return -1;
}

/** Compute the unsigned 32-bit bitmask for a `LayerSpec | LayerSpec[]`. */
export function layerMaskOf(specOrList, worldRenderLayers = []) {
  const items = Array.isArray(specOrList) ? specOrList : [specOrList];
  let mask = 0;
  for (const item of items) {
    const bit = resolveLayerBit(item, worldRenderLayers);
    if (bit >= 0) mask = ((mask | ((1 << bit) >>> 0)) >>> 0);
  }
  return (mask >>> 0);
}

const vrm = (e) => typeof e?.model === 'string' && isVrmModel(e.model);

/** The layer a thing defaults to, from its own components. */
export function defaultLayer(e) {
  const c = recordComponents(e);
  if (vrm(e)) return 'people';
  if (c.structure) return 'structure';
  if (c.text || c.picture || c.decal) return 'signs';
  if (e?.model == null && !(c.mesh && typeof c.mesh === 'object')) return c.light && typeof c.light === 'object' ? 'lights' : 'other';
  const sh = c.physics?.shape, t = c.transform;
  const s = Array.isArray(t?.scale) ? t.scale : [t?.scale ?? 1, t?.scale ?? 1, t?.scale ?? 1];
  if (Array.isArray(sh) && Array.isArray(sh[0]) && Array.isArray(sh[1]) && Math.max(Math.abs((sh[1][0] - sh[0][0]) * s[0]), Math.abs((sh[1][2] - sh[0][2]) * s[2])) >= 30) return 'environment';
  return 'props';
}

/** A thing's primary named layer: its own layer / hesperus/layer, else 'people' under an avatar, else its default. */
export function layerOf(world, id) {
  const e = world?.[id];
  if (!e) return 'other';
  const own = e?.layer ?? e?.[LAYER_KEY];
  if (typeof own === 'string' && LAYERS.includes(own)) return own;
  if (Array.isArray(own) && typeof own[0] === 'string' && LAYERS.includes(own[0])) return own[0];
  for (let p = e.parent?.to, n = 0; p && n < 32; p = world[p]?.parent?.to, n++) {
    const pe = world[p];
    const pl = pe?.layer ?? pe?.[LAYER_KEY];
    if (pl === 'people' || (pl == null && vrm(pe))) return 'people';
  }
  return defaultLayer(e);
}

/** Compute the unsigned 32-bit render layer mask for an entity in folded state `st`. */
export function entityLayerMask(st, id) {
  const ent = st?.entities?.[id];
  if (!ent?.c) return layerBitMask(BUILTIN_LAYER_BITS.other);
  const worldLayers = st.entities['@world']?.c?.['render-layers'] ?? [];
  const own = ent.c.layer ?? ent.c[LAYER_KEY];
  if (own !== undefined) {
    const m = layerMaskOf(own, worldLayers);
    if (m !== 0) return m;
  }
  // Check if under a VRM or people ancestor
  for (let p = ent.c.parent?.to, n = 0; p && n < 32; p = st.entities[p]?.c?.parent?.to, n++) {
    const pc = st.entities[p]?.c;
    const pl = pc?.layer ?? pc?.[LAYER_KEY];
    if (pl === 'people' || (Array.isArray(pl) && pl.includes('people')) || (pl == null && typeof pc?.model === 'string' && isVrmModel(pc.model))) {
      return layerBitMask(RENDER_LAYER_BODY);
    }
  }
  const def = defaultLayer({ model: ent.c.model, c: ent.c });
  return layerBitMask(BUILTIN_LAYER_BITS[def] ?? BUILTIN_LAYER_BITS.other);
}

/** Validate `layer` component on a thing (`LayerSpec | LayerSpec[]`, 1..4 entries of 0..31 or built-in/custom names). */
export function checkLayerDef(st, id, comp, v) {
  const at = `${id}.${comp}`;
  const list = Array.isArray(v) ? v : [v];
  if (list.length < 1 || list.length > MAX_ENTITY_LAYERS) {
    return {
      code: 'bounds',
      reason: `${at} must have 1–${MAX_ENTITY_LAYERS} layer entries (got ${list.length})`,
      fix: "provide a layer name/bit (0..31) or an array of 1–4 entries",
    };
  }
  const seen = new Set();
  for (let i = 0; i < list.length; i++) {
    const item = list[i];
    const okInt = Number.isInteger(item) && item >= 0 && item <= 31;
    const okStr = typeof item === 'string' && (Object.hasOwn(BUILTIN_LAYER_BITS, item) || SLUG_KEY_RE.test(item));
    if (!okInt && !okStr) {
      return {
        code: 'shape',
        reason: `${at}${Array.isArray(v) ? `[${i}]` : ''}: invalid layer ${JSON.stringify(item)} (expected 0..31, built-in name, or custom slug)`,
        fix: `use 0..31, one of ${Object.keys(BUILTIN_LAYER_BITS).join(', ')}, or a @world.render-layers slug`,
      };
    }
    const key = String(item);
    if (seen.has(key)) {
      return { code: 'shape', reason: `${at}: duplicate layer entry ${JSON.stringify(item)}`, fix: 'list each layer once' };
    }
    seen.add(key);
  }
  return null;
}

/** Validate `@world.render-layers` (`SLUG_KEY[]`, <= 24 unique custom names, no built-in collisions). */
export function checkRenderLayersDef(st, id, comp, v) {
  const at = `${id}.${comp}`;
  if (!Array.isArray(v)) {
    return { code: 'shape', reason: `${at} must be an array of up to ${MAX_RENDER_LAYERS} custom layer slugs`, fix: "e.g. ['ui-overlay', 'fx']" };
  }
  if (v.length > MAX_RENDER_LAYERS) {
    return { code: 'bounds', reason: `${at} holds ${v.length} custom layers (max ${MAX_RENDER_LAYERS}, bits 7..30)`, fix: `keep at most ${MAX_RENDER_LAYERS} custom layer names` };
  }
  const seen = new Set();
  for (let i = 0; i < v.length; i++) {
    const name = v[i];
    if (typeof name !== 'string' || !SLUG_KEY_RE.test(name)) {
      return { code: 'shape', reason: `${at}[${i}]: '${name}' must be a valid slug (a-z, 0-9, '-', 1–32 chars)`, fix: "use lowercase slugs like 'fx-water'" };
    }
    if (Object.hasOwn(BUILTIN_LAYER_BITS, name)) {
      return { code: 'conflict', reason: `${at}[${i}]: '${name}' is a built-in layer name (bits 0..6)`, fix: 'choose a custom layer name not in environment|people|structure|props|lights|signs|other' };
    }
    if (seen.has(name)) {
      return { code: 'shape', reason: `${at}: duplicate layer name '${name}'`, fix: 'list each custom layer name once' };
    }
    seen.add(name);
  }
  return null;
}
