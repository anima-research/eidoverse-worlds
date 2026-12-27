// shared/material.js — PBR material & material-def field normalization, validation, and resolution.
// Preserves legacy `color -> baseColor` and `metalness -> metallic` compat on read and write.
// Pure JS: zero Node/DOM dependencies.

import { mediaTier } from './media-src.js';
import { graphemes, graphemeList, quoted } from './text.js';
import { PICTURE_LIT, PICTURE_DESCRIPTION_MAX } from './picture.js';
import { checkTextureSource, detectCanvasCycle, normalizeTextureSource } from './texture-source.js';
import { SLUG_KEY_RE } from './rules.js';

export const MATERIAL_NODE_MAX = 64;
const KNOWN_KEYS = new Set(['node', 'texture', 'description', 'lit']);

export const MATERIAL_TEXTURE_FIELDS = Object.freeze([
  'texture',
  'normalTexture',
  'ormTexture',
  'emissiveTexture',
]);

export const MATERIAL_PBR_FIELDS = Object.freeze([
  'baseColor',
  'texture',
  'metallic',
  'roughness',
  'normalTexture',
  'normalScale',
  'ormTexture',
  'emissive',
  'emissiveTexture',
  'emissiveStrength',
  'opacity',
  'alphaMode',
  'alphaCutoff',
  'doubleSided',
  'diffuseTransmission',
  'diffuseTransmissionColor',
  'transmission',
  'ior',
  'thickness',
  'attenuationColor',
  'attenuationDistance',
  'clearcoat',
  'clearcoatRoughness',
  'sheen',
  'sheenColor',
  'sheenRoughness',
  'uvScale',
  'uvOffset',
  'triplanar',
  'lit',
  'shading',
  'description',
]);

export const MATERIAL_PBR_DEFAULTS = Object.freeze({
  normalScale: 1,
  emissiveStrength: 1,
  opacity: 1,
  alphaCutoff: 0.5,
  doubleSided: false,
  diffuseTransmission: 0,
  transmission: 0,
  ior: 1.5,
  thickness: 0,
  attenuationColor: 0xffffff,
  clearcoat: 0,
  clearcoatRoughness: 0.03,
  sheen: 0,
  sheenColor: 0xffffff,
  sheenRoughness: 0.5,
  uvScale: Object.freeze([1, 1]),
  uvOffset: Object.freeze([0, 0]),
  triplanar: false,
  lit: 'scene',
  shading: 'pbr',
});

const ALPHA_MODES = new Set(['opaque', 'cutout', 'blend']);
const LIT_MODES = new Set(['scene', 'self']);
const SHADING_MODES = new Set(['pbr', 'toon']);

const isColor = (c) => Number.isInteger(c) && c >= 0 && c <= 0xffffff;
const isFin = (n) => typeof n === 'number' && Number.isFinite(n);
const isVec2 = (v) => Array.isArray(v) && v.length === 2 && v.every(isFin);

/** Normalize a material / material-def object on write:
 *  - legacy `color` -> `baseColor` (when `baseColor` is absent)
 *  - legacy `metalness` -> `metallic` (when `metallic` is absent)
 *  - normalizes TextureSource strings (`eido/sha256/<64>` -> `sha256:<64>`, etc.) */
export function normalizeMaterialWrite(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return raw;
  const out = { ...raw };
  if ('color' in out) {
    if (out.baseColor === undefined) out.baseColor = out.color;
    delete out.color;
  }
  if ('metalness' in out) {
    if (out.metallic === undefined) out.metallic = out.metalness;
    delete out.metalness;
  }
  for (const f of MATERIAL_TEXTURE_FIELDS) {
    if (typeof out[f] === 'string') out[f] = normalizeTextureSource(out[f]);
  }
  return out;
}

/** Lexical walk for `material-def:<slug>`: entityId -> enclosing object-root (stopping at socket/plot) -> @world. */
function lexicalMaterialDef(st, entityId, slug) {
  if (!st?.entities || typeof slug !== 'string') return null;
  const comp = `material-def:${slug}`;
  if (entityId && entityId !== '@world') {
    const own = st.entities[entityId]?.c?.[comp];
    if (own !== undefined) return { ownerId: entityId, value: own };
    let at = entityId;
    for (let n = 0; n < 64; n++) {
      const c = st.entities[at]?.c;
      if (!c) break;
      if (c.socket !== undefined || c.plot !== undefined) break;
      if (at !== entityId && c['object-root'] !== undefined) {
        if (c[comp] !== undefined) return { ownerId: at, value: c[comp] };
        break;
      }
      const up = c.parent?.to;
      if (typeof up !== 'string' || up === entityId || up === at) break;
      at = up;
    }
  }
  const wVal = st.entities['@world']?.c?.[comp];
  return wVal !== undefined ? { ownerId: '@world', value: wVal } : null;
}

/** Normalize legacy keys on read (`v.baseColor ?? v.color`, `v.metallic ?? v.metalness`)
 *  and optionally resolve `material.use` against lexical `material-def:<k>` presets. */
export function readMaterial(v, st = null, entityId = null) {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
  const normOne = (src) => {
    const out = { ...src };
    if (out.baseColor === undefined && out.color !== undefined) out.baseColor = out.color;
    if (out.metallic === undefined && out.metalness !== undefined) out.metallic = out.metalness;
    delete out.color;
    delete out.metalness;
    for (const f of MATERIAL_TEXTURE_FIELDS) {
      if (typeof out[f] === 'string') out[f] = normalizeTextureSource(out[f]);
    }
    return out;
  };
  const own = normOne(v);
  let base = {};
  if (typeof own.use === 'string' && st) {
    const resolved = lexicalMaterialDef(st, entityId, own.use);
    if (resolved && resolved.value && typeof resolved.value === 'object') {
      base = normOne(resolved.value);
    }
  }
  return {
    ...MATERIAL_PBR_DEFAULTS,
    ...base,
    ...own,
  };
}

/** Validate PBR fields of a `material[:<slot>]` or `material-def:<k>` object.
 *  Returns `{ code, reason, fix }` or `null`. */
export function checkMaterialPbrFields(st, id, comp, v, { isDef = false } = {}) {
  const at = `${id}.${comp}`;
  if (!v || typeof v !== 'object' || Array.isArray(v)) {
    return { code: 'shape', reason: `${at} must be an object`, fix: 'provide a material object with PBR fields' };
  }
  const allowed = isDef
    ? new Set(MATERIAL_PBR_FIELDS)
    : new Set([...MATERIAL_PBR_FIELDS, 'use', 'slot', 'node']);
  for (const k of Object.keys(v)) {
    if (!allowed.has(k)) {
      return { code: 'schema', reason: `${at}: unknown key '${k}'`, fix: `allowed fields: ${[...allowed].join(', ')}` };
    }
  }
  if (!isDef && v.use !== undefined) {
    if (typeof v.use !== 'string' || !SLUG_KEY_RE.test(v.use)) {
      return { code: 'shape', reason: `${at}.use must be a valid preset slug (a-z, 0-9, '-')`, fix: "e.g. use: 'gold'" };
    }
  }
  if (!isDef && v.slot !== undefined) {
    if (typeof v.slot !== 'string' || v.slot.length < 1 || v.slot.length > 128) {
      return { code: 'shape', reason: `${at}.slot must be a string of 1–128 characters`, fix: 'provide a valid slot name' };
    }
  }
  if (!isDef && v.node !== undefined) {
    if (typeof v.node !== 'string' || !v.node.trim() || v.node.length > MATERIAL_NODE_MAX) {
      return { code: 'shape', reason: `${at}.node must be a non-empty string (≤ ${MATERIAL_NODE_MAX} chars)`, fix: 'provide a valid model node name' };
    }
  }
  for (const f of ['baseColor', 'emissive', 'diffuseTransmissionColor', 'attenuationColor', 'sheenColor']) {
    if (v[f] !== undefined && !isColor(v[f])) {
      return { code: 'shape', reason: `${at}.${f} must be a 24-bit color integer 0..0xffffff`, fix: `e.g. ${f}: 0xffffff` };
    }
  }
  const RANGES = [
    ['metallic', 0, 1],
    ['roughness', 0, 1],
    ['normalScale', 0, 4],
    ['emissiveStrength', 0, 20],
    ['opacity', 0, 1],
    ['alphaCutoff', 0, 1],
    ['diffuseTransmission', 0, 1],
    ['transmission', 0, 1],
    ['ior', 1, 2.4],
    ['thickness', 0, 10],
    ['attenuationDistance', 0.01, 1000],
    ['clearcoat', 0, 1],
    ['clearcoatRoughness', 0, 1],
    ['sheen', 0, 1],
    ['sheenRoughness', 0, 1],
  ];
  for (const [f, lo, hi] of RANGES) {
    if (v[f] !== undefined) {
      if (!isFin(v[f])) return { code: 'shape', reason: `${at}.${f} must be a finite number`, fix: `set ${f} in [${lo}, ${hi}]` };
      if (v[f] < lo || v[f] > hi) return { code: 'bounds', reason: `${at}.${f} (${v[f]}) must be in [${lo}, ${hi}]`, fix: `set ${f} between ${lo} and ${hi}` };
    }
  }
  for (const f of ['doubleSided', 'triplanar']) {
    if (v[f] !== undefined && typeof v[f] !== 'boolean') {
      return { code: 'shape', reason: `${at}.${f} must be a boolean`, fix: `set ${f} to true or false` };
    }
  }
  if (v.alphaMode !== undefined && !ALPHA_MODES.has(v.alphaMode)) {
    return { code: 'shape', reason: `${at}.alphaMode must be opaque | cutout | blend`, fix: "use 'opaque', 'cutout', or 'blend'" };
  }
  if (v.lit !== undefined && !LIT_MODES.has(v.lit)) {
    return { code: 'shape', reason: `${at}.lit must be scene | self`, fix: "use 'scene' or 'self'" };
  }
  if (v.shading !== undefined && !SHADING_MODES.has(v.shading)) {
    return { code: 'shape', reason: `${at}.shading must be pbr | toon`, fix: "use 'pbr' or 'toon'" };
  }
  for (const f of ['uvScale', 'uvOffset']) {
    if (v[f] !== undefined && !isVec2(v[f])) {
      return { code: 'shape', reason: `${at}.${f} must be [number, number]`, fix: `e.g. ${f}: [1, 1]` };
    }
  }
  if (v.description !== undefined && (typeof v.description !== 'string' || graphemes(v.description) > PICTURE_DESCRIPTION_MAX)) {
    return { code: 'bounds', reason: `${at}.description must be a string of at most ${PICTURE_DESCRIPTION_MAX} characters`, fix: 'shorten description' };
  }
  for (const f of MATERIAL_TEXTURE_FIELDS) {
    if (v[f] === undefined) continue;
    const bad = checkTextureSource(v[f], `${at}.${f}`);
    if (bad) return bad;
    const cyc = detectCanvasCycle(st, id, v[f]);
    if (cyc) return cyc;
  }
  return null;
}

/** Validate an authored bag: {ok: false, why} or {ok: true, material, tier, notes}. */
export function normalizeMaterial(data) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return { ok: false, why: 'material data must be an object {node, texture, description?, lit?}' };
  if (typeof data.node !== 'string' || !data.node.trim() || data.node.length > MATERIAL_NODE_MAX) {
    return { ok: false, why: `node must name a node of its model (a non-empty string, ≤${MATERIAL_NODE_MAX} characters): measure lists them` };
  }
  const tier = mediaTier(data.texture, 'image');
  if (tier.tier === 'bad') return { ok: false, why: `texture: ${tier.why} — ${tier.fix}` };
  const notes = [];
  const unknown = Object.keys(data).filter((k) => !KNOWN_KEYS.has(k) && !k.startsWith('_'));
  if (unknown.length) notes.push(`ignored by the evaluator: ${unknown.join(', ')} (accepted: ${[...KNOWN_KEYS].join(', ')})`);
  const material = { node: data.node.trim(), texture: data.texture, lit: 'scene' };
  if (data.description != null) {
    const d = String(data.description).replace(/\s+/g, ' ').trim();
    if (graphemes(d) > PICTURE_DESCRIPTION_MAX) { notes.push(`description clipped to ${PICTURE_DESCRIPTION_MAX} characters`); material.description = graphemeList(d).slice(0, PICTURE_DESCRIPTION_MAX).join(''); }
    else if (d) material.description = d;
  }
  if (data.lit != null) {
    if (Object.hasOwn(PICTURE_LIT, data.lit)) material.lit = data.lit;
    else notes.push(`lit ${JSON.stringify(data.lit)} is unknown (${Object.keys(PICTURE_LIT).join('/')}) — using scene`);
  }
  return { ok: true, material, tier, notes };
}

/** The one line look() carries for a material: what the author said is on which node; never anything about pixels. */
export function describeMaterial(data) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return 'an image on a part of it (malformed declaration)';
  const node = typeof data.node === 'string' && data.node.trim() ? data.node.trim() : null;
  const file = typeof data.texture === 'string' ? (/^https:/i.test(data.texture) ? (() => { try { return new URL(data.texture).hostname; } catch { return 'a link'; } })() : data.texture.split('/').pop()) : null;
  const said = typeof data.description === 'string' && data.description.trim() ? data.description : null;
  const bits = [];
  if (!node || mediaTier(data.texture, 'image').tier === 'bad') bits.push('not shown: invalid declaration');
  if (data.lit === 'self') bits.push('self-lit');
  const tail = bits.length ? ` (${bits.join('; ')})` : '';
  const where = node ? ` on its ${node}` : '';
  return said ? `an image${where}: ${quoted(said, PICTURE_DESCRIPTION_MAX)}${tail}` : `an image${where} (${file ?? 'no file'})${tail}`;
}
