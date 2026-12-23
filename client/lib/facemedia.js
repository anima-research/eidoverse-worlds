import { THREE } from './core.js';
import { entities } from './world.js';
import { bus } from './base.js';
import { enc } from '../../shared/protocol/names.js';
import * as OP from '../../shared/requests.js';
import { sendOps } from './edit/writes.js';

const r4 = (v) => +v.toFixed(4);
const _m = new THREE.Matrix4(), _inv = new THREE.Matrix4(), _s = new THREE.Vector3();

/** The meshes of `obj` itself: no other thing's that hangs on it, no sign, no picture. */
function ownMeshes(obj) {
  const others = new Set([...entities.values()].filter((o) => o !== obj)), out = [];
  const own = (o) => { for (let p = o; p && p !== obj; p = p.parent) if (others.has(p) || p.name === 'sign' || p.userData?.pictureQuad) return false; return true; };
  obj.traverse((o) => { if (o.isMesh && o.geometry && own(o)) out.push(o); });
  return out;
}
function ownBox(id) {
  const obj = entities.get(id); if (!obj) return null;
  obj.updateWorldMatrix(true, true);
  _inv.copy(obj.matrixWorld).invert();
  const box = new THREE.Box3(); let any = false;
  ownMeshes(obj).forEach((o) => {
    if (!o.geometry.boundingBox) o.geometry.computeBoundingBox();
    box.union(o.geometry.boundingBox.clone().applyMatrix4(_m.multiplyMatrices(_inv, o.matrixWorld))); any = true;
  });
  return any && !box.isEmpty() ? box : null;
}

/** Where a sign goes on `id`: its local pose and how wide it may be (world metres), or null when it has no model. */
export function frontOf(id) {
  const box = ownBox(id); if (!box) return null;
  const obj = entities.get(id); obj.getWorldScale(_s);
  const s = [Math.abs(_s.x) || 1, Math.abs(_s.y) || 1, Math.abs(_s.z) || 1];
  const c = box.getCenter(new THREE.Vector3());
  return { pos: [r4(c.x), r4(c.y), r4(box.max.z + 0.01 / s[2])], scale: s.map((v) => r4(1 / v)), faceW: (box.max.x - box.min.x) * s[0], faceH: (box.max.y - box.min.y) * s[1], s };
}

/** Where a thing set down on `id` lies: straight under the middle of its top (a chair's seat, not its back's height), level whichever way `id`
 *  leans. Its pose in `id`'s frame, its own size kept, or null when `id` has no model. */
export function topOf(id) {
  const obj = entities.get(id), meshes = obj ? ownMeshes(obj) : []; if (!meshes.length) return null;
  obj.updateWorldMatrix(true, true); const box = new THREE.Box3(); for (const o of meshes) box.expandByObject(o);
  const c = box.getCenter(new THREE.Vector3()); c.y = box.max.y + 0.01;
  const hit = new THREE.Raycaster(c, new THREE.Vector3(0, -1, 0)).intersectObjects(meshes, false)[0], q = obj.getWorldQuaternion(new THREE.Quaternion());
  const front = new THREE.Vector3(0, 0, 1).applyQuaternion(q), level = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.hypot(front.x, front.z) > 1e-3 ? Math.atan2(front.x, front.z) : 0);
  c.y = hit?.point.y ?? box.max.y; obj.worldToLocal(c); obj.getWorldScale(_s);
  return { pos: c.toArray().map(r4), q: q.invert().multiply(level).toArray().map((v) => +v.toFixed(6)), scale: [_s.x, _s.y, _s.z].map((v) => r4(1 / (Math.abs(v) || 1))) };
}

/** Add `comp` (text | picture) with `data` to the model `id` as a sign on its front face: one act. Resolves with the
 *  reply; the new sign is selected once it lands. Returns null (nothing sent) when `id` has no model of its own. */
export async function addOnFace(id, comp, data) {
  const f = frontOf(id); if (!f) return null;
  const cid = '$sign';
  const value = { ...data };
  let pos = f.pos;
  if (comp === 'picture') {
    value.width = r4(Math.max(0.1, Math.min(value.width ?? 1, 0.8 * f.faceW, 0.8 * f.faceH)));
    pos = [pos[0], r4(pos[1] - value.width / 2 / f.s[1]), pos[2]];
  } else if (comp === 'text') value.width = r4(Math.max(0.1, Math.min(value.width ?? 2, 0.9 * f.faceW)));
  const op = OP.create(cid, { transform: { pos, scale: f.scale }, components: { parent: { to: enc(String(id)) }, label: comp === 'text' ? 'sign' : 'picture', [comp]: value } });
  const r = await sendOps([op], { what: comp === 'text' ? `put a sign on ${id}` : `hang a picture on ${id}`, expect: false });
  if (r?.ok && r.ids?.[cid]) selectWhenHere(r.ids[cid]);
  return r;
}

/** Select a thing once the replica has drawn it (a created thing arrives a frame or two after the reply). */
export function selectWhenHere(id, ms = 3000) {
  const t0 = performance.now();
  const go = async () => {
    if (entities.has(id)) { const sg = await import('./scenegraph.js'); sg.sceneSelect(id); bus.emit('edit-righttab', 'inspector'); return; }
    if (performance.now() - t0 < ms) setTimeout(go, 60);
  };
  go();
}
