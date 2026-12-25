import { THREE, camera } from './core.js';
import { entities, bags, findPart } from './world.js';
import { claimPartRest, releasePartRest } from './parts.js';
import { reindexCollider } from './colliders.js';
import { serverNow } from './player/remotes.js';
import { evalWholeMotion, evalPath, axisOf, ampOf, since, pendulumTheta, rateOf } from '../../shared/motion-eval.js';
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
const _ws = new THREE.Vector3();
const MOTION_RANGE = 90;
const _pathBounds = new WeakMap();
function pathBoundsOf(m) {
  let b = _pathBounds.get(m);
  if (b !== undefined) return b;
  const pts = m.points;
  if (!Array.isArray(pts) || pts.length < 2) return null;
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  for (const p of pts) {
    if (!Array.isArray(p) || p.length < 3 || !Number.isFinite(p[0]) || !Number.isFinite(p[1]) || !Number.isFinite(p[2])) {
      _pathBounds.set(m, null); return null;
    }
    if (p[0] < minX) minX = p[0]; if (p[0] > maxX) maxX = p[0];
    if (p[1] < minY) minY = p[1]; if (p[1] > maxY) maxY = p[1];
    if (p[2] < minZ) minZ = p[2]; if (p[2] > maxZ) maxZ = p[2];
  }
  const cx = (minX + maxX) / 2, cy = (minY + maxY) / 2, cz = (minZ + maxZ) / 2;
  b = { center: [cx, cy, cz], radius: Math.hypot(maxX - cx, maxY - cy, maxZ - cz) };
  _pathBounds.set(m, b);
  return b;
}
function wholeMotionInRange(obj, bag, m, base) {
  let center = base.pos, radius = 0;
  if (m.type === 'path') {
    const b = pathBoundsOf(m);
    if (!b) return false;
    center = b.center; radius = b.radius;
  } else if (m.type === 'orbit') {
    center = Array.isArray(m.center) && m.center.length >= 3 ? m.center : base.pos;
    radius = Math.abs(Number.isFinite(m.radius) ? m.radius : 3);
  } else if (m.type === 'oscillate') {
    radius = Math.abs(ampOf(m, 0.3));
  } else if (m.type === 'spin' || m.type === 'pendulum') {
    const pv = m.pivot ?? bag.pivot?.pos;
    if (Array.isArray(pv) && pv.length === 3) {
      radius = 2 * Math.hypot((pv[0] || 0) * obj.scale.x, (pv[1] || 0) * obj.scale.y, (pv[2] || 0) * obj.scale.z);
    }
  }
  _wp.set(center[0], center[1], center[2]);
  if (obj.userData.mountedTo && obj.parent) {
    obj.parent.localToWorld(_wp);
    if (radius > 0) {
      obj.parent.getWorldScale(_ws);
      radius *= Math.max(Math.abs(_ws.x), Math.abs(_ws.y), Math.abs(_ws.z));
    }
  }
  const lim = MOTION_RANGE + radius;
  return _wp.distanceToSquared(_eye) <= lim * lim;
}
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
      const partName = motionNode(key, m);

      if (partName) {
        const at = obj.userData.mountedTo ? obj.getWorldPosition(_wp) : obj.position;
        if (at.distanceToSquared(_eye) > 8100) continue;
        const t = since(m, nowMs);
        const part = findPart(obj, partName);
        if (!part) continue;
        const k = `${id}\u0000${partName}`;
        const pbase = claimPartRest(part, 'motion');
        if (evalPart(m, t, part, pbase)) {
          _seenParts.add(k);
          _liveParts.set(k, part);
        } else if (!_seenParts.has(k) && !_liveParts.has(k)) {
          releasePartRest(part, 'motion');
        }
      } else {
        const base = obj.userData.base
          ?? (obj.userData.base = { pos: obj.position.toArray(), yaw: obj.rotation.y });
        if (!wholeMotionInRange(obj, bag, m, base)) continue;
        const pv = bag.pivot?.pos;
        const r = evalWholeMotion(Array.isArray(pv) && pv.length === 3 ? { ...base, pivot: [pv[0] * obj.scale.x, pv[1] * obj.scale.y, pv[2] * obj.scale.z] } : base, m, nowMs);
        if (!r.ok) {
          continue;
        }
        obj.position.set(...r.pos);
        if (r.rot) obj.quaternion.set(...r.quat);
      }
      const at = obj.userData.mountedTo ? obj.getWorldPosition(_wp) : obj.position;
      if (at.distanceToSquared(_eye) <= 8100) {
        const li = lastIndexed.get(id) ?? 0;
        if (nowMs - li > 500) { lastIndexed.set(id, nowMs); reindexCollider(id); }
      }
    }
  }
  for (const [k, part] of _liveParts) {
    if (_seenParts.has(k)) continue;
    _liveParts.delete(k);
    releasePartRest(part, 'motion');
  }
}
