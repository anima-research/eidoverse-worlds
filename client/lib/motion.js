import { THREE, camera } from './core.js';
import { entities, bags, bagOf, findPart } from './world.js';
import { reindexCollider } from './colliders.js';
import { serverNow } from './player/remotes.js';
import { evalWholeMotion, evalPath, axisOf, ampOf, since, pendulumTheta, rateOf } from '../../shared/motioneval.js';
import { motionNode } from '../../shared/protocol/names.js';

const _q = new THREE.Quaternion();
const _ax = new THREE.Vector3();
const _pv = new THREE.Vector3();
const _rp = new THREE.Vector3();

const lastIndexed = new Map();

const _qb = new THREE.Quaternion();

function rotatePartAtPivot(obj, pbase, axis, pivot, theta) {
  _ax.set(...(axis ?? [0, 1, 0])).normalize();
  _q.setFromAxisAngle(_ax, theta);
  _qb.fromArray(pbase.quat);
  obj.quaternion.copy(_qb).multiply(_q);
  _pv.set(...(pivot ?? [0, 0, 0]));
  _rp.copy(_pv).applyQuaternion(_q);
  _pv.sub(_rp).applyQuaternion(_qb);
  obj.position.set(...pbase.pos).add(_pv);
}

function evalPart(m, t, obj, pbase) {
  switch (m?.type) {
    case 'pendulum':
      rotatePartAtPivot(obj, pbase, axisOf(m, [1, 0, 0]), m.pivot ?? [0, 0, 0], pendulumTheta(m, t));
      return true;
    case 'spin': {
      const rate = rateOf(m, 36);
      rotatePartAtPivot(obj, pbase, axisOf(m, [0, 1, 0]), m.pivot ?? [0, 0, 0],
        (m.phase ?? 0) + (rate * Math.PI / 180) * t);
      return true;
    }
    case 'oscillate': {
      const off = Math.sin((2 * Math.PI / (m.period ?? 4)) * t + (m.phase ?? 0)) * ampOf(m, 0.3);
      _ax.set(...axisOf(m, [0, 1, 0])).normalize();
      obj.position.set(...pbase.pos).addScaledVector(_ax, off);
      return true;
    }
    case 'orbit': {
      const c = m.center ?? pbase.pos;
      const r = m.radius ?? 1;
      const a = (m.phase ?? 0) + (rateOf(m, 12) * Math.PI / 180) * t;
      obj.position.set(c[0] + r * Math.sin(a), (c[1] ?? pbase.pos[1]), c[2] + r * Math.cos(a));
      if (m.face !== false) obj.rotation.set(0, a + Math.PI / 2, 0);
      return true;
    }
    case 'path': {
      const r = evalPath(m, t, { pos: pbase.pos, yaw: 0 });
      if (!r.ok) return false;
      obj.position.set(...r.pos);
      if (r.rot) obj.rotation.set(0, r.yaw, 0);
      return true;
    }
    default:
      return false;
  }
}

const _liveParts = new Map();
const _seenParts = new Set();

// the camera's WORLD position: in XR camera.position is rig-local
const _eye = new THREE.Vector3();
const _wp = new THREE.Vector3();
export function tickMotion() {
  camera.getWorldPosition(_eye);   // in XR camera.position is only the head's offset inside the rig
  const nowMs = serverNow();
  _seenParts.clear();
  for (const [id, bag] of bags()) {
    for (const key in bag) {
      const isWhole = key === 'motion';
      if (!isWhole && !key.startsWith('motion:')) continue;
      const m = bag[key];
      if (!m || !m.type) continue;
      const obj = entities.get(id);
      if (!obj) continue;
      const at = obj.userData.mountedTo ? obj.getWorldPosition(_wp) : obj.position;
      if (at.distanceToSquared(_eye) > 8100) continue;
      const t = since(m, nowMs);
      const partName = motionNode(key, m);

      if (partName) {
        const part = findPart(obj, partName);
        if (!part) continue;
        const pbase = part.userData.mbase
          ?? (part.userData.mbase = { pos: part.position.toArray(), quat: part.quaternion.toArray() });
        if (evalPart(m, t, part, pbase)) {
          const k = `${id}\u0000${partName}`;
          _seenParts.add(k);
          _liveParts.set(k, part);
        }
      } else {
        const base = obj.userData.base
          ?? (obj.userData.base = { pos: obj.position.toArray(), yaw: obj.rotation.y });
        const pv = bagOf(id)?.pivot?.pos;
        const r = evalWholeMotion(Array.isArray(pv) && pv.length === 3 ? { ...base, pivot: [pv[0] * obj.scale.x, pv[1] * obj.scale.y, pv[2] * obj.scale.z] } : base, m, nowMs);
        if (!r.ok) {
          continue;
        }
        obj.position.set(...r.pos);
        if (r.rot) obj.quaternion.set(...r.quat);
      }
      const li = lastIndexed.get(id) ?? 0;
      if (nowMs - li > 500) { lastIndexed.set(id, nowMs); reindexCollider(id); }
    }
  }
  for (const [k, part] of _liveParts) {
    if (_seenParts.has(k)) continue;
    _liveParts.delete(k);
    const b = part.userData.mbase;
    if (b && part.parent) {
      part.position.set(...b.pos);
      part.quaternion.fromArray(b.quat);
    }
    delete part.userData.mbase;
  }
}
