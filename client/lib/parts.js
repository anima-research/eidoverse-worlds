import { Matrix4, Vector3, Quaternion } from 'three';

/** Named mesh parts under `root`, in traversal order. */
export function namedParts(root) {
  const out = [];
  root?.traverse?.((c) => { if (c !== root && c.isMesh && c.name && c.material && !out.includes(c.name)) out.push(c.name); });
  return out;
}

const restOwners = new WeakMap(); // Object3D -> Set<string>

/** Claim canonical rest-pose ownership for an animated model part (`owner`: `'motion' | 'openable' | 'lookat'`).
 *  Captures `{ pos, quat, gen }` into `part.userData.mbase` once; multiple animators share the same rest pose
 *  without clobbering or deleting it while another owner is still active (no animator writes scale). */
export function claimPartRest(part, owner) {
  if (!part) return null;
  let owners = restOwners.get(part);
  if (!owners) restOwners.set(part, (owners = new Set()));
  owners.add(owner);
  const ud = (part.userData ??= {});
  return ud.mbase ?? (ud.mbase = {
    pos: part.position.toArray(),
    quat: part.quaternion.toArray(),
    gen: 0,
  });
}

/** Release `owner`'s claim on `part`. Restores rest pos/quat immediately (clearing channels another remaining owner may not
 *  write, and bumping `mbase.gen` so cached animators like `openable` re-apply); deletes `mbase` when the last owner leaves. */
export function releasePartRest(part, owner) {
  if (!part) return false;
  const owners = restOwners.get(part);
  const had = owners?.delete(owner) ?? false;
  const remaining = owners?.size ?? 0;
  const b = part.userData?.mbase;
  if (b && (had || remaining === 0)) {
    if (part.parent) {
      part.position.set(...b.pos);
      part.quaternion.fromArray(b.quat);
    }
    b.gen = (b.gen ?? 0) + 1;
  }
  if (remaining > 0) return false;
  restOwners.delete(part);
  if (part.userData) delete part.userData.mbase;
  return true;
}

const _l = new Matrix4(), _r = new Matrix4(), _t = new Matrix4(), _w = new Matrix4(), _b = new Matrix4();
const _v = new Vector3(), _s = new Vector3(), _p0 = new Vector3(), _p1 = new Vector3();
const _bx = new Vector3(), _by = new Vector3(), _bz = new Vector3();
const _q = new Quaternion();

/** Orthonormalize the linear part of `m` into unit quaternion `out`, absorbing left-handed mirrors into X (`out.flipped`).
 *  `keep = 'y'` preserves +Y (up/palm) then +Z (forward) — a deliberate seat/reach choice rather than Godot's X-first
 *  Basis.orthonormalized(); `keep = 'z'` preserves +Z then +Y (edit handle axes in multi-move.js). */
export function orthonormalTurn(m, out = new Quaternion(), keep = 'y') {
  m.extractBasis(_bx, _by, _bz);
  const flipped = _bx.dot(_v.crossVectors(_by, _bz)) < 0;
  if (keep === 'z') {
    if (_bz.lengthSq() > 1e-12) _bz.normalize(); else _bz.set(0, 0, 1);
    _bx.crossVectors(_by, _bz);
    if (_bx.lengthSq() > 1e-12) _bx.normalize();
    else _bx.set(Math.abs(_bz.x) < 0.9 ? 1 : 0, Math.abs(_bz.x) < 0.9 ? 0 : 1, 0).cross(_bz).normalize();
    _by.crossVectors(_bz, _bx);
  } else {
    if (_by.lengthSq() > 1e-12) _by.normalize(); else _by.set(0, 1, 0);
    _bz.addScaledVector(_by, -_bz.dot(_by));
    if (_bz.lengthSq() > 1e-12) {
      _bz.normalize();
      _bx.crossVectors(_by, _bz).normalize();
    } else {
      _bx.addScaledVector(_by, -_bx.dot(_by));
      if (_bx.lengthSq() > 1e-12) _bx.normalize();
      else _bx.set(Math.abs(_by.x) < 0.9 ? 1 : 0, 0, Math.abs(_by.x) < 0.9 ? 0 : 1).addScaledVector(_by, -(Math.abs(_by.x) < 0.9 ? _by.x : _by.z)).normalize();
      _bz.crossVectors(_bx, _by).normalize();
    }
  }
  out.setFromRotationMatrix(_b.makeBasis(_bx, _by, _bz)).normalize();
  out.flipped = flipped;
  return out;
}

/** Rest-pose transform from `node` local space into `host` local space (Godot Node3D/Skeleton3D rest chain).
 *  Walks `node -> ... -> host` multiplying each node's canonical rest (`userData.mbase`, else live pos/quat) with live
 *  scale and no intermediate `.decompose()` or per-call array allocation. Returns `out`, or `null` if outside `host`. */
export function restChainMatrix(host, node, out = new Matrix4()) {
  if (!host || !node) return null;
  out.identity();
  if (node === host) return out;
  let n = node;
  for (; n && n !== host; n = n.parent) {
    const b = n.userData?.mbase;
    const p = b?.pos ? _v.fromArray(b.pos) : n.position;
    const q = b?.quat ? _q.fromArray(b.quat) : n.quaternion;
    out.premultiply(_l.compose(p, q, n.scale));
  }
  return n === host ? out : null;
}

/** Write `restChainMatrix(host, partNode, out)` and return the effective target (`partNode` or `host` fallback). */
function restChainTarget(host, partNode, out) {
  if (!partNode || partNode === host) { out.identity(); return host; }
  if (restChainMatrix(host, partNode, out)) return partNode;
  out.identity();
  return host;
}

/** Convert a live world-space point on `partNode` (or `host` when null/outside `host`) back into `host`-rest space.
 *  Uses Godot's `to_local` (`target.worldToLocal`) + full ancestor rest chain `restChainMatrix(host, target)`, so
 *  nested animated ancestors (e.g., spinning carousel -> bobbing horse -> saddle) un-ride cleanly. */
export function liveWorldToHostRestPoint(host, partNode, worldPos, out = new Vector3()) {
  if (!host) return out.copy(worldPos);
  const target = restChainTarget(host, partNode, _r);
  target.updateWorldMatrix(true, false);
  out.copy(worldPos);
  target.worldToLocal(out);
  if (target !== host) out.applyMatrix4(_r);
  return out;
}

/** Convert a live world-space facing vector at `originWorld` on `partNode` (or `host`) into a `host`-rest yaw (radians),
 *  un-riding both the host's and any nested animated ancestors' live rotation. */
export function liveDirToHostRestYaw(host, partNode, dirWorld, originWorld) {
  liveWorldToHostRestPoint(host, partNode, originWorld, _p0);
  _p1.copy(originWorld).add(dirWorld);
  liveWorldToHostRestPoint(host, partNode, _p1, _p1);
  _p1.sub(_p0);
  return Math.atan2(_p1.x || 0, _p1.z || 0);
}

/** Convert a `host`-rest point (and optional quaternion `qIn` = `[x,y,z,w]`) into the live world space of `partNode`
 *  (or `host` when null / outside `host`): `target.matrixWorld * R^-1 * T_hostRest`, without intermediate `.decompose()`.
 *  When `qOut` is requested, uses `orthonormalTurn(_w, qOut, 'y')` (+Y up, then +Z forward, mirror absorbed into +X). */
export function hostRestToLivePartWorld(host, partNode, posHostRest, qIn = null, outPos = new Vector3(), qOut = null) {
  if (!host) return null;
  const target = restChainTarget(host, partNode, _r);
  target.updateWorldMatrix(true, false);
  _q.fromArray(Array.isArray(qIn) && qIn.length === 4 ? qIn : [0, 0, 0, 1]);
  _t.compose(_v.set(posHostRest[0], posHostRest[1], posHostRest[2]), _q, _s.set(1, 1, 1));
  _w.copy(_r).invert().multiply(_t).premultiply(target.matrixWorld);
  outPos.setFromMatrixPosition(_w);
  if (qOut) orthonormalTurn(_w, qOut, 'y');
  return outPos;
}
