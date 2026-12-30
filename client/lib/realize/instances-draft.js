import { THREE, scene } from '../core.js';
import { bus } from '../base.js';
import { entities, drawnBagOf } from '../world.js';
import { heightAt } from '../terrain.js';
import { registerDraft } from '../../../shared/drafts.js';
import { INSTANCES, readInstances } from '../../../shared/instances.js';
import { meshes } from './material-draft.js';
import { drawWhenMade, drawnLayers } from '../render/shader-prewarm.js';
import { warmDepth } from '../render/warm-queue.js';
import { copiesOf } from '../render/casters.js';
import { offerToLamps, takeFromLamps, offeredToLamps } from '../render/shadow-cache.js';

registerDraft(INSTANCES, { title: 'Instances', summary: 'draw it many times: copies placed by hand, or scattered by a seed (a draft this client reads)', category: 'Look',
  blank: { scatter: { count: 12, shape: 'ring', radius: 4 } }, applies: (ent) => ent?.model != null || (ent?.mesh && typeof ent.mesh === 'object') });

const drawn_ = (m) => globalThis.__syncGate?.drawable?.(m) ?? m;
const drawn = new Map();
const _m = new THREE.Matrix4(), _inv = new THREE.Matrix4(), _p = new THREE.Vector3(), _q = new THREE.Quaternion(), _s = new THREE.Vector3(), _t = new THREE.Matrix4();

const clear = (copies) => { for (const inst of copies) { takeFromLamps(inst); scene.remove(inst); inst.dispose(); } };
/** Take a thing's copies out; `keep`: hand back the ones being drawn instead, to stay until the next are ready. */
function drop(id, keep = false) {
  const d = drawn.get(id); if (!d) return [];
  const own = d.parts.map((p) => p.inst), shown = d.ready ? own : d.before;
  if (!d.ready) clear(own); if (!keep) clear(shown);
  for (const m of d.hid) m.visible = true;
  for (const p of d.parts) if (copiesOf.get(p.src) === p.inst) copiesOf.delete(p.src);
  drawn.delete(id); return keep ? shown : [];
}
function place(d) {
  const { spec, obj } = d; const c = spec.copies;
  if (spec.ground) { obj.updateWorldMatrix(true, false); _inv.copy(obj.matrixWorld).invert(); d.at.copy(obj.matrixWorld); d.groundAt = performance.now(); }
  for (const { inst, rel } of d.parts) {
    for (let i = 0; i < spec.count; i++) {
      const o = i * 8;
      _p.set(c[o], c[o + 1], c[o + 2]);
      if (spec.ground) { _p.applyMatrix4(obj.matrixWorld); _p.y = heightAt(_p.x, _p.z); _p.applyMatrix4(_inv); }
      _q.set(c[o + 3], c[o + 4], c[o + 5], c[o + 6]); _s.setScalar(c[o + 7]);
      inst.setMatrixAt(i, _t.compose(_p, _q, _s).multiply(rel));
    }
    inst.instanceMatrix.needsUpdate = true; inst.computeBoundingSphere(); inst.computeBoundingBox();
  }
}
function build(id) {
  const before = drop(id, true), obj = entities.get(id), value = drawnBagOf(id)?.[INSTANCES];
  const spec = obj && !obj.userData?.placeholder && value != null ? readInstances(value, id) : null, srcs = spec ? sources(obj) : [];
  if (!srcs.length) { clear(before); return; }
  obj.updateWorldMatrix(true, true); _inv.copy(obj.matrixWorld).invert();
  const d = { obj, spec, value, sig: sigOf(srcs), parts: [], hid: [], before, ready: false, at: new THREE.Matrix4(), groundAt: 0 };
  for (const src of srcs) {
    const inst = new THREE.InstancedMesh(src.geometry, drawn_(src.material), spec.count);
    inst.name = 'instances'; inst.matrixAutoUpdate = false; inst.castShadow = false; inst.receiveShadow = src.receiveShadow; inst.layers.mask = drawnLayers(src);
    Object.assign(inst.userData, { instancesOf: id, noWet: true, noCloudShadow: true, collision: false, noMaterialOverride: true });
    d.parts.push({ inst, src, rel: new THREE.Matrix4().multiplyMatrices(_inv, src.matrixWorld) });
    scene.add(inst); copiesOf.set(src, inst);
    if (!spec.original) { src.visible = false; d.hid.push(src); }
  }
  drawn.set(id, d); place(d); follow(d);
  let left = d.parts.length; for (const p of d.parts) drawWhenMade(p.inst, () => {
    void warmDepth('copies\' shadows', () => (drawn.get(id) === d ? [p.inst] : [])).then(() => { p.warm = drawn.get(id) === d; });   // instanced, a depth program of their own
    if (--left || drawn.get(id) !== d) return; d.ready = true; clear(d.before); d.before = [];
  });
}
const shown = (o) => { for (; o; o = o.parent) if (!o.visible) return false; return true; };
const hiddenHere = (id, m) => drawn.get(id)?.hid.includes(m);
const sources = (obj) => meshes(obj).filter((m) => !m.isSkinnedMesh && m.geometry?.attributes?.position && (m.visible || hiddenHere(obj.userData?.entityId, m)));
const sigOf = (srcs) => srcs.map((m) => `${m.uuid}:${m.geometry.uuid}`).join('|');
function follow(d) {
  const { obj } = d;
  obj.updateWorldMatrix(true, false);
  const vis = shown(obj);
  for (const p of d.parts) {
    const want = drawn_(p.src.material);
    if (p.inst.material !== want) p.inst.material = want;
    if (p.inst.geometry !== p.src.geometry) { p.inst.geometry = p.src.geometry; p.inst.computeBoundingSphere(); p.inst.computeBoundingBox(); }
    p.inst.matrix.copy(obj.matrixWorld); p.inst.matrixWorld.copy(obj.matrixWorld); p.inst.visible = vis;
    p.inst.castShadow = !!p.warm && p.src.castShadow; p.inst.userData.shadowFade = p.src.userData.shadowFade;   // its thing's shadow setting, which changes (casters.js)
    if (p.warm && offeredToLamps(p.src)) offerToLamps(p.inst); else takeFromLamps(p.inst);
  }
  if (d.spec.ground && !d.at.equals(obj.matrixWorld) && performance.now() - d.groundAt > 500) place(d);
}
/** Per frame: the copies follow their thing; one whose thing was replaced or reshaped is rebuilt. */
export function tickInstances() {
  for (const [id, d] of drawn) {
    if (entities.get(id) !== d.obj || d.parts.some((p) => !p.src.parent)) { build(id); continue; }
    follow(d);
  }
}
export function initInstances() {
  bus.on('comp', ({ id, type }) => {
    if (type === INSTANCES) build(id);
    else if (drawn.has(id) && drawnBagOf(id)?.[INSTANCES] !== drawn.get(id).value) build(id);
    else if (drawn.has(id)) requestAnimationFrame(() => { const d = drawn.get(id); if (d && entities.get(id) === d.obj && sigOf(sources(d.obj)) !== d.sig) build(id); });
  });
  bus.on('entity', ({ id, kind }) => {
    if (kind === 'remove' || kind === 'demote') drop(id);
    else if (kind === 'spawn' || (kind === 'place' && !drawn.has(id))) { if (drawnBagOf(id)?.[INSTANCES] != null) requestAnimationFrame(() => { if (drawn.get(id)?.obj !== entities.get(id)) build(id); }); }   // its component may have come first: made twice, every copy's shader was built twice
  });
  bus.on('world-reset', () => { for (const id of [...drawn.keys()]) drop(id); });
  bus.on('ground-changed', () => { for (const d of drawn.values()) if (d.spec.ground) place(d); });
  globalThis.__instancesDraft = { drawn: (id) => { const d = drawn.get(id); return d ? { count: d.spec.count, parts: d.parts.length, ground: d.spec.ground, original: d.spec.original } : null; } };
}
