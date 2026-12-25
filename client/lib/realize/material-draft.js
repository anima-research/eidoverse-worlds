import { THREE } from '../core.js';
import { bus } from '../base.js';
import { entities, drawnBagOf } from '../world.js';
import { prepareMaterial } from '../render/materials.js';
import { registerDraft } from '../../../shared/drafts.js';
import { shaderFor, dressShader, writeShaderUniforms, isShaderKey, refuseShaderCode } from './shader-draft.js';
import { entityOf } from '../render/sync-gate.js';

export const MAT = 'hesperus/material';
registerDraft(MAT, { title: 'Material', summary: "override its look: colour, roughness, metalness, glow, opacity (a draft this client reads)", category: 'Look', blank: {}, applies: (ent) => ent?.model != null || (ent?.mesh && typeof ent.mesh === 'object') });
const slotKey = (name, i = 0) => {
  const k = String(name ?? '').toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 48);
  return /^[a-z]/.test(k) ? k : `slot-${i}${k ? `-${k}` : ''}`.slice(0, 48);
};
const U = (v) => typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 1;
const HEX = (v) => Number.isInteger(v) && v >= 0 && v <= 0xffffff;
function readMaterial(v) {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
  const o = {};
  if (HEX(v.color)) o.color = v.color;
  if (U(v.roughness)) o.roughness = v.roughness;
  if (U(v.metalness)) o.metalness = v.metalness;
  if (HEX(v.emissive)) o.emissive = v.emissive;
  if (typeof v.emissiveStrength === 'number' && v.emissiveStrength >= 0 && v.emissiveStrength <= 20) o.emissiveStrength = v.emissiveStrength;
  if (U(v.opacity)) o.opacity = v.opacity;
  return Object.keys(o).length ? o : null;
}

export function meshes(obj) {
  const out = []; const id = obj?.userData?.entityId;
  const walk = (o) => { if (o !== obj && o.userData?.entityId && o.userData.entityId !== id) return;
    if (o.isMesh && o.material && !o.userData?.noMaterialOverride && !o.isInstancedMesh) out.push(o);
    for (const k of o.children ?? []) walk(k); };
  if (obj) walk(obj);
  return out;
}
const ownOf = (m) => globalThis.__syncGate?.ownOf?.(m) ?? m;
const origOf = (mesh) => (mesh.userData.__matOrig ??= (Array.isArray(mesh.material) ? mesh.material : [mesh.material]).map(ownOf));

function slotsOf(obj) {
  const slot = new Map(); const used = new Map();
  for (const m of meshes(obj)) origOf(m).forEach((mat) => {
    if (!mat || slot.has(mat)) return;
    const base = slotKey(mat.name, slot.size); const c = (used.get(base) ?? 0) + 1; used.set(base, c);
    slot.set(mat, c > 1 ? `${base.slice(0, 47 - String(c).length)}-${c}` : base);
  });
  return slot;
}
/** The model's OWN materials (never the overrides), one per slot: for the Inspector's read-only Material card. */
export function materialsOf(obj) {
  return [...slotsOf(obj)].map(([mat, slot], i) => ({ slot, name: mat.name || `material ${i + 1}`,
    color: mat.color?.getHex?.() ?? null, roughness: typeof mat.roughness === 'number' ? +mat.roughness.toFixed(3) : null,
    metalness: typeof mat.metalness === 'number' ? +mat.metalness.toFixed(3) : null, opacity: typeof mat.opacity === 'number' ? +mat.opacity.toFixed(3) : null,
    emissive: mat.emissive?.getHex?.() ?? null }));
}

function overrideFor(bag, slot) {
  const all = readMaterial(bag?.[MAT]); const one = slot ? readMaterial(bag?.[`${MAT}:${slot}`]) : null;
  return all || one ? { ...(all ?? {}), ...(one ?? {}) } : null;
}
function write(clone, orig, o) {
  if (clone.color && orig.color) clone.color.setHex(o.color ?? orig.color.getHex());
  if ('roughness' in clone) clone.roughness = o.roughness ?? orig.roughness;
  if ('metalness' in clone) clone.metalness = o.metalness ?? orig.metalness;
  if (clone.emissive && orig.emissive) clone.emissive.setHex(o.emissive ?? orig.emissive.getHex());
  if ('emissiveIntensity' in clone) clone.emissiveIntensity = o.emissiveStrength ?? orig.emissiveIntensity ?? 1;
  const op = o.opacity ?? orig.opacity; clone.opacity = op; clone.transparent = orig.transparent || op < 1;
}

function applyMaterials(id, obj = entities.get(id)) {
  if (!obj) return 0;
  const bag = drawnBagOf(id); let n = 0; const slots = slotsOf(obj);
  for (const mesh of meshes(obj)) {
    const orig = origOf(mesh); const clones = (mesh.userData.__matClones ??= []);
    const next = orig.map((mat, i) => {
      const o = mat ? overrideFor(bag, slots.get(mat)) : null;
      const sh = mat ? shaderFor(bag, slots.get(mat)) : null;
      if (!o && !sh) return mat;
      n++;
      let c = clones[i];
      if (!c || c.__from !== mat || c.__code !== (sh?.code ?? null)) {
        c?.dispose();
        c = (sh && dressShader(mat, sh, mesh)) || mat.clone(); c.__from = mat; c.__code = sh?.code ?? null; c.name = mat.name;
        if (mat.isNodeMaterial) prepareMaterial(c, mesh);
        clones[i] = c;
      }
      if (o || c.__overridden) { write(c, mat, o ?? {}); c.__overridden = !!o; }
      if (sh) writeShaderUniforms(c, sh, bag?.params);
      return c;
    });
    const shown = next.map((x) => globalThis.__syncGate?.drawable?.(x) ?? x);
    mesh.material = Array.isArray(mesh.material) || shown.length > 1 ? shown : shown[0];
  }
  return n;
}

export function initMaterialOverrides() {
  const mine = (k) => k === MAT || String(k).startsWith(`${MAT}:`) || isShaderKey(k);
  const hasMine = (id) => { const bag = drawnBagOf(id); return !!bag && Object.keys(bag).some(mine); };
  bus.on('comp', ({ id, type }) => {
    if (mine(type) || ((type === 'mesh' || type === 'model' || type === 'params') && hasMine(id))) applyMaterials(id);
  });
  // dressed before its shaders are made ahead: made in the model's own look, they were never drawn, and the look it wears was built in its first frame
  // (WebGPU: on WebGL a frame links what it meets beside itself, all at once: sync-gate.js. Waited for one by one, the Awning's crowd came in 24 s later)
  const ahead = new WeakSet();   // looked at again when they stand: what dressed them may have been taken off while they loaded
  bus.on('glb-loaded', ({ id, obj }) => { if (!globalThis.__syncGate && hasMine(id)) { applyMaterials(id, obj); ahead.add(obj); } });
  bus.on('entity', ({ id, kind }) => {
    if (kind === 'spawn' && (hasMine(id) || ahead.has(entities.get(id)))) requestAnimationFrame(() => applyMaterials(id));
  });
  globalThis.__syncGate?.responders.push((rec) => {
    const code = rec.material?.__code; if (typeof code !== 'string') return false;
    refuseShaderCode(code);
    const id = entityOf(rec.object);
    if (id == null) return false;
    requestAnimationFrame(() => applyMaterials(id));
    return true;
  });
  globalThis.__materialDraft = { applyMaterials, materialsOf: (id) => materialsOf(entities.get(id)) };
}
