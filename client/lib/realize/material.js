import { bus } from '../base.js';
import { entities, findPart, bags } from '../world.js';
import { prepareMaterial } from '../render/materials.js';
import { normalizeMaterial } from '../../../shared/material.js';
import { clientMayFetch } from '../../../shared/media-src.js';
import { allowUntrusted } from '../media-prefs.js';
import { imageTexture } from './pictures.js';

const worn = new Map();
const pending = new Map();
const revision = new Map();
const bump = (id) => { const r = (revision.get(id) ?? 0) + 1; revision.set(id, r); return r; };
const current = (id, r) => revision.get(id) === r;

function meshesOf(node) {
  const others = new Set(entities.values()), out = [];
  const own = (o) => { for (let p = o; p && p !== node; p = p.parent) if (others.has(p) || p.userData?.pictureQuad) return false; return true; };
  node.traverse((o) => { if (o.isMesh && o.material && !Array.isArray(o.material) && own(o)) out.push(o); });
  return out;
}

function takeOff(id) {
  const h = worn.get(id); if (!h) return;
  worn.delete(id);
  for (const [mesh, original, clone] of h.on) { if (mesh.material === clone) mesh.material = original; clone.dispose(); }
}

async function wear(id, m, rev) {
  pending.set(id, m);
  const root = entities.get(id); if (!root) return;
  const hasTex = typeof m.texture === 'string' && m.texture.length > 0;
  if (hasTex && !clientMayFetch(m.texture, 'image', allowUntrusted())) { pending.delete(id); takeOff(id); return; }
  const node = m.node ? findPart(root, m.node) : root;
  const meshes = node ? meshesOf(node) : [];
  if (!meshes.length) return;
  let tex = null;
  if (hasTex) {
    try { tex = await imageTexture(m.texture, false); }   // glTF UVs: no vertical flip
    catch (e) { console.warn(`[material] ${id}: ${m.texture} could not be loaded: nothing worn`, e); return; }
    if (!current(id, rev) || entities.get(id) !== root) return;
  }
  takeOff(id);
  const on = meshes.map((mesh) => {
    const original = mesh.material, clone = original.clone();
    const col = m.baseColor !== undefined ? m.baseColor : m.color;
    const met = m.metallic !== undefined ? m.metallic : m.metalness;
    if (tex) clone.map = tex;
    if (clone.color) clone.color.set(col !== undefined ? col : 0xffffff);
    if (m.roughness !== undefined && 'roughness' in clone) clone.roughness = m.roughness;
    if (met !== undefined && 'metalness' in clone) clone.metalness = met;
    if (m.emissive !== undefined && clone.emissive) clone.emissive.set(m.emissive);
    if (m.emissiveIntensity !== undefined && 'emissiveIntensity' in clone) clone.emissiveIntensity = m.emissiveIntensity;
    if (m.opacity !== undefined && m.opacity < 1) { clone.transparent = true; clone.opacity = m.opacity; }
    if (m.lit === 'self' && clone.emissive) {
      clone.emissive.set(col !== undefined ? col : 0xffffff);
      if (tex) clone.emissiveMap = tex;
      clone.emissiveIntensity = 1;
    }
    prepareMaterial(clone, mesh);
    clone.needsUpdate = true; mesh.material = clone;
    return [mesh, original, clone];
  });
  worn.set(id, { material: m, on });
  pending.delete(id);
}

function applyFrom(id, data) {
  const rev = bump(id);
  if (data == null) { pending.delete(id); takeOff(id); return; }
  if (typeof data === 'object' && !Array.isArray(data) && !data.texture && (data.baseColor !== undefined || data.color !== undefined || data.roughness !== undefined || data.metallic !== undefined || data.metalness !== undefined || data.emissive !== undefined || data.opacity !== undefined)) {
    void wear(id, data, rev);
    return;
  }
  const n = normalizeMaterial(data);
  if (!n.ok) { console.warn(`[material] ${id}: ${n.why}`); pending.delete(id); takeOff(id); return; }
  void wear(id, n.material, rev);
}

bus.on('comp', ({ id, type, data }) => { if (type === 'material') applyFrom(id, data); });
bus.on('entity', ({ id, kind }) => {
  if (kind !== 'remove' && kind !== 'demote' && kind !== 'spawn') return;
  const rev = bump(id), h = worn.get(id);
  if (h) { worn.delete(id); for (const [, , clone] of h.on) clone.dispose(); pending.set(id, h.material); }
  if (kind === 'remove') pending.delete(id);
  else if (kind === 'spawn' && pending.has(id)) void wear(id, pending.get(id), rev);
});
bus.on('world-reset', () => { pending.clear(); for (const id of revision.keys()) bump(id); for (const id of [...worn.keys()]) takeOff(id); });
bus.on('media:trust', () => { for (const [id, c] of bags()) if (c?.material) applyFrom(id, c.material); });

export const _worn = worn;
