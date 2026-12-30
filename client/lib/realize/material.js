import { bus } from '../base.js';
import { entities, findPart, bags } from '../world.js';
import { prepareMaterial } from '../render/materials.js';
import { normalizeMaterial } from '../../../shared/material.js';
import { clientMayFetch } from '../../../shared/media-src.js';
import { allowUntrusted } from '../media-prefs.js';
import { imageTexture } from './pictures.js';

const worn = new Map();
const loading = new Map();
const pending = new Map();
const revision = new Map();
const bump = (id) => { const r = (revision.get(id) ?? 0) + 1; revision.set(id, r); return r; };
const current = (id, r) => revision.get(id) === r;
const sameMat = (a, b) => !!a && !!b && a.node === b.node && a.texture === b.texture && a.lit === b.lit;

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
  if (h.tex?.userData?.owned) h.tex.dispose();
}

async function wear(id, m, rev) {
  pending.set(id, m);
  const root = entities.get(id); if (!root) return;
  if (!clientMayFetch(m.texture, 'image', allowUntrusted())) { pending.delete(id); loading.delete(id); takeOff(id); return; }
  const node = findPart(root, m.node), meshes = node ? meshesOf(node) : [];
  if (!meshes.length) { console.warn(`[material] ${id}: node "${m.node}" is not on its model (or has no mesh): nothing worn`); pending.delete(id); loading.delete(id); return; }
  loading.set(id, { material: m, root, rev });
  let tex;
  try { tex = await imageTexture(m.texture, false); }   // glTF UVs: no vertical flip
  catch (e) { if (loading.get(id)?.rev === rev) loading.delete(id); console.warn(`[material] ${id}: ${m.texture} could not be loaded: nothing worn`, e); return; }
  if (loading.get(id)?.rev === rev) loading.delete(id);
  if (!current(id, rev) || entities.get(id) !== root) { if (tex?.userData?.owned) tex.dispose(); return; }
  takeOff(id);
  const on = meshes.map((mesh) => {
    const original = mesh.material, clone = original.clone();
    clone.map = tex;
    if (clone.color) clone.color.set(0xffffff);
    if (m.lit === 'self' && clone.emissive) { clone.emissive.set(0xffffff); clone.emissiveMap = tex; clone.emissiveIntensity = 1; }
    prepareMaterial(clone, mesh);
    clone.needsUpdate = true; mesh.material = clone;
    return [mesh, original, clone];
  });
  worn.set(id, { material: m, on, root, tex });
  pending.delete(id);
}

function applyFrom(id, data) {
  if (data == null) { bump(id); loading.delete(id); pending.delete(id); takeOff(id); return; }
  const n = normalizeMaterial(data);
  if (!n.ok) { bump(id); loading.delete(id); console.warn(`[material] ${id}: ${n.why}`); pending.delete(id); takeOff(id); return; }
  const root = entities.get(id);
  const cur = worn.get(id) ?? loading.get(id);
  if (root && cur && cur.root === root && sameMat(cur.material, n.material) && clientMayFetch(n.material.texture, 'image', allowUntrusted())) return;
  const rev = bump(id);
  loading.delete(id);
  void wear(id, n.material, rev);
}

bus.on('comp', ({ id, type, data }) => { if (type === 'material') applyFrom(id, data); });
bus.on('entity', ({ id, kind }) => {
  if (kind !== 'remove' && kind !== 'demote' && kind !== 'spawn') return;
  const rev = bump(id), h = worn.get(id);
  loading.delete(id);
  if (h) { takeOff(id); pending.set(id, h.material); }
  if (kind === 'remove') pending.delete(id);
  else if (kind === 'spawn' && pending.has(id)) void wear(id, pending.get(id), rev);
});
bus.on('world-reset', () => { pending.clear(); loading.clear(); for (const id of revision.keys()) bump(id); for (const id of [...worn.keys()]) takeOff(id); });
bus.on('media:trust', () => { for (const [id, c] of bags()) if (c?.material) applyFrom(id, c.material); });

export const _worn = worn;
