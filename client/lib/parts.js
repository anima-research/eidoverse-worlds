import { Matrix4, Vector3, Quaternion } from 'three';

/** Named mesh parts under `root`, in traversal order. */
export function namedParts(root) {
  const out = [];
  root?.traverse?.((c) => { if (c !== root && c.isMesh && c.name && c.material && !out.includes(c.name)) out.push(c.name); });
  return out;
}

const restOwners = new WeakMap(); // Object3D -> Set<string>

/** Claim canonical rest-pose ownership for an animated model part (`owner`: `'motion' | 'openable' | 'lookat'`).
 *  Captures `{ pos, quat, scale, gen }` into `part.userData.mbase` once; multiple animators share the same rest pose
 *  without clobbering or deleting it while another owner is still active. */
export function claimPartRest(part, owner) {
  if (!part) return null;
  let owners = restOwners.get(part);
  if (!owners) restOwners.set(part, (owners = new Set()));
  owners.add(owner);
  const ud = (part.userData ??= {});
  return ud.mbase ?? (ud.mbase = {
    pos: part.position.toArray(),
    quat: part.quaternion.toArray(),
    scale: part.scale.toArray(),
    gen: 0,
  });
}

/** Release `owner`'s claim on `part`. Restores rest TRS immediately (clearing channels another remaining owner may not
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
      if (Array.isArray(b.scale) && b.scale.length === 3) part.scale.set(...b.scale);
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

/** Rest-pose transform from `node` local space into `host` local space (Godot Node3D/Skeleton3D rest chain).
 *  Walks `node -> ... -> host` multiplying each node's canonical rest (`userData.mbase`, else live TRS) with no
 *  intermediate `.decompose()`. Returns `out`, or `null` if `node` is not a descendant of `host`. */
export function restChainMatrix(host, node, out = new Matrix4()) {
  if (!host || !node) return null;
  if (node === host) return out.identity();
  const chain = [];
  for (let n = node; n && n !== host; n = n.parent) chain.push(n);
  if (!chain.length || chain[chain.length - 1].parent !== host) return null;
  out.identity();
  for (let i = chain.length - 1; i >= 0; i--) {
    const n = chain[i], b = n.userData?.mbase;
    const p = b?.pos ? _v.fromArray(b.pos) : n.position;
    const q = b?.quat ? _q.fromArray(b.quat) : n.quaternion;
    const s = Array.isArray(b?.scale) && b.scale.length === 3 ? _s.fromArray(b.scale) : n.scale;
    out.multiply(_l.compose(p, q, s));
  }
  return out;
}

function restChainTarget(host, partNode, out) {
  let target = partNode ?? host;
  let R = target === host ? out.identity() : restChainMatrix(host, target, out);
  if (!R) { target = host; R = out.identity(); }
  return { target, R };
}

/** Convert a live world-space point on `partNode` (or `host` when null/outside `host`) back into `host`-rest space.
 *  Uses Godot's `to_local` (`target.worldToLocal`) + full ancestor rest chain `restChainMatrix(host, target)`, so
 *  nested animated ancestors (e.g., spinning carousel -> bobbing horse -> saddle) un-ride cleanly. */
export function liveWorldToHostRestPoint(host, partNode, worldPos, out = new Vector3()) {
  if (!host) return out.copy(worldPos);
  const { target, R } = restChainTarget(host, partNode, _r);
  target.updateWorldMatrix(true, false);
  out.copy(worldPos);
  target.worldToLocal(out);
  if (target !== host) out.applyMatrix4(R);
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
 *  When `qOut` is requested, orthonormalizes the upper-3x3 basis preserving +Y (up/palm) and +Z (forward), absorbing
 *  negative-scale reflection into +X (matching Matrix4.decompose / mountTransform). */
export function hostRestToLivePartWorld(host, partNode, posHostRest, qIn = null, outPos = new Vector3(), qOut = null) {
  if (!host) return null;
  const { target, R } = restChainTarget(host, partNode, _r);
  target.updateWorldMatrix(true, false);
  _q.fromArray(Array.isArray(qIn) && qIn.length === 4 ? qIn : [0, 0, 0, 1]);
  _t.compose(_v.set(posHostRest[0], posHostRest[1], posHostRest[2]), _q, _s.set(1, 1, 1));
  _w.copy(R).invert().multiply(_t).premultiply(target.matrixWorld);
  outPos.setFromMatrixPosition(_w);
  if (qOut) {
    _w.extractBasis(_bx, _by, _bz);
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
    _b.makeBasis(_bx, _by, _bz);
    qOut.setFromRotationMatrix(_b);
  }
  return outPos;
}
