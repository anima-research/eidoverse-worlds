import { THREE } from '../core.js';
import { BEHIND, CONE, HINGE, TWIST, TWIST_PARENT, RADIUS_FRAC, torsoRadius } from '../../../shared/joints.js';
import { heightAt } from '../terrain.js';
import { resolveColliders } from '../colliders.js';
import { SEGMENTS, JOINTS, DRIVEN_BONES, closestParams, snapshotPacker, seedJoints } from './rig-measure.js';
import { BodyEngineBase } from './body-engine.js';

const CHAINS = SEGMENTS;
export { JOINTS, DRIVEN_BONES, closestParams };

const BONES = [
  ...CHAINS,
  ['hips', 'leftUpperLeg'], ['hips', 'rightUpperLeg'],
  ['chest', 'leftUpperArm'], ['chest', 'rightUpperArm'],
];

const BRACES = [
  ['leftUpperArm', 'rightUpperArm'],
  ['leftUpperLeg', 'rightUpperLeg'],
  ['hips', 'chest'],
  ['spine', 'neck'],
];
const LINKS = [...BONES, ...BRACES];

const MASS = {
  hips: 12, spine: 8, chest: 10, neck: 2, head: 5,
  leftUpperArm: 2.5, rightUpperArm: 2.5,
  leftLowerArm: 1.5, rightLowerArm: 1.5,
  leftHand: 0.5, rightHand: 0.5,
  leftUpperLeg: 7, rightUpperLeg: 7,
  leftLowerLeg: 4, rightLowerLeg: 4,
  leftFoot: 1.2, rightFoot: 1.2,
};

const FIXED_DT = 1 / 60;
const MAX_FRAMES = 4;
const PIN_JUMP = 0.12;

export const TUNING = {
  GRAVITY: -9.8,
  SUBSTEPS: 2,
  ITER: 3,
  ITER_PINNED: 16,
  DAMP: 0.98,
  SLEEP_DAMP: 0.8,
  YIELD: 0.5,
  CAPSULE_SOFT: 0.6,
  TWIST_DAMP: 0.88,
  TWIST_STIFF: 26,
  TWIST_LAG: 0,
  ON_FLEX: 1, ON_CONE: 1, ON_BEHIND: 1, ON_HINGE: 1,
  ON_CAPSULE: 1, ON_BRACE: 1, ON_TWIST: 1, ON_GROUND: 1,
  PAUSED: 0,
  PIN_VEL: 0,
  SETTLE_V: 0.06,
  SETTLE_TIME: 0.4,
  SETTLE_RESET: 3,
  DEADLINE: 8,
};

const FLEX = [
  ['hips',   'spine', 'chest',    25],
  ['spine',  'chest', 'neck',     25],
  ['chest',  'neck',  'head',     45],
];

const D2R = Math.PI / 180;

const _v = new THREE.Vector3();
const _a = new THREE.Vector3();
const _b = new THREE.Vector3();
const _c = new THREE.Vector3();
const _n = new THREE.Vector3();
const _t = new THREE.Vector3();
const _u = new THREE.Vector3();
const _bz = new THREE.Vector3();
const _by = new THREE.Vector3();
const _mat = new THREE.Matrix4();
const _qd2 = new THREE.Quaternion();
const _qBody = new THREE.Quaternion();
const _qs = new THREE.Quaternion();
const _qsi = new THREE.Quaternion();
const _qL = new THREE.Quaternion();
const _qt = new THREE.Quaternion();
const _qpi = new THREE.Quaternion();
const _t2 = new THREE.Vector3();
const _t3 = new THREE.Vector3();
const _qtw = new THREE.Quaternion();
const _X = new THREE.Vector3(1, 0, 0);
const _s1 = new THREE.Vector3();
const _s2 = new THREE.Vector3();
const _ca = new THREE.Vector3();
const _cb = new THREE.Vector3();
const _qd = new THREE.Quaternion();
const _qp = new THREE.Quaternion();
const _pr = { s: 0, t: 0 };

function basisOf(dir, ref, out) {
  _bz.copy(ref).addScaledVector(dir, -ref.dot(dir));
  if (_bz.lengthSq() < 1e-4) return false;
  _bz.normalize();
  _by.crossVectors(_bz, dir);
  _mat.makeBasis(dir, _by, _bz);
  out.setFromRotationMatrix(_mat);
  return true;
}

function rollRef(dir, up, frame) {
  if (basisOf(dir, up, _qd2)) { up.copy(_bz); return true; }
  for (const ax of [frame.r, frame.u, frame.f]) {
    if (basisOf(dir, ax, _qd2)) { up.copy(_bz); return true; }
  }
  return false;
}

const NON_HUMANOID_MAX = 24;

/** Extract articulated non-humanoid particles & parent→child edges from `bodyTags.chains` (non-floating) or `THREE.Bone`s.
 *  Always anchors to `'hips'` so root tracking, topple, and ground settle work identically to humanoids. */
function nonHumanoidGraph(avatar) {
  avatar.root.updateMatrixWorld(true);
  const particles = []; // { key, node, wp }
  const seen = new Map(); // Object3D -> key
  const byKey = new Map(); // key -> Object3D
  const edges = []; // [parentKey, childKey]
  const edgeSet = new Set();
  const coreChildren = [];
  const findNode = (name) => avatar._nodeByName?.(name) ?? avatar.root.getObjectByName?.(name) ?? null;

  const box = avatar.visualBounds?.(new THREE.Box3()) ?? null;
  const boxCenter = (box && !box.isEmpty()) ? box.getCenter(new THREE.Vector3()) : null;
  const pelvisTag = avatar.tagNode?.('pelvis') ?? null;
  const rootTag = avatar.tagNode?.('root') ?? null;
  // The lowest common ancestor of the head and every articulated limb's root is the body's core, even when the `root`
  // tag sits on the floor (as Blender exports do).
  const ancestorsOf = (n) => {
    const list = [];
    for (let o = n?.parent; o && o !== avatar.root && o !== avatar.vrm?.scene; o = o.parent) list.push(o);
    return list;
  };
  const limbAncestors = [
    avatar.tagNode?.('head'),
    ...Object.values(avatar.bodyTags?.chains ?? {})
      .filter((c) => c && c.floating !== true && c.stretch !== 'free')
      .map((c) => findNode(c.nodes?.[0])),
  ].filter(Boolean).map(ancestorsOf);
  const sharedCore = limbAncestors.length > 1
    ? (limbAncestors[0].find((o) => limbAncestors.every((l) => l.includes(o))) ?? null)
    : null;
  const anchorNode = pelvisTag ?? sharedCore ?? rootTag ?? avatar.root;
  const anchorPos = anchorNode.getWorldPosition(new THREE.Vector3());
  // When there is no `pelvis` tag and the `root` node sits at/near floor level, anchor `hips` at the visual bounds
  // center (matching single-sphere fallback) and keep `hips` on `avatar.root` so a floor-origin pivot doesn't swing
  // the body underground.
  const useBoxCenter = !pelvisTag && Boolean(boxCenter) && (anchorNode === avatar.root || anchorPos.y - avatar.root.position.y < 0.15);
  const hipsNode = useBoxCenter ? avatar.root : anchorNode;
  const hipsPos = useBoxCenter
    ? boxCenter
    : (anchorNode !== avatar.root ? anchorPos : (boxCenter ?? anchorPos.clone().add(new THREE.Vector3(0, 0.5, 0))));
  const addNode = (key, node, wp = null) => {
    if (seen.has(node)) return seen.get(node);
    if (byKey.has(key) || particles.length >= NON_HUMANOID_MAX) return byKey.has(key) ? key : null;
    const pos = wp ?? node.getWorldPosition(new THREE.Vector3());
    seen.set(node, key);
    byKey.set(key, node);
    particles.push({ key, node, wp: pos });
    return key;
  };
  const addEdge = (a, b) => {
    if (!a || !b || a === b) return;
    const id = `${a}\0${b}`;
    if (edgeSet.has(id)) return;
    edgeSet.add(id);
    edges.push([a, b]);
    if (a === 'hips' && !coreChildren.includes(b)) coreChildren.push(b);
  };

  addNode('hips', hipsNode, hipsPos);

  const headNode = avatar.tagNode?.('head');
  if (headNode && headNode !== hipsNode) {
    const hk = addNode('head', headNode);
    if (hk) addEdge('hips', hk);
  }

  // 1. Articulated (non-floating) tagged chains: tentacles, limbs, wings, tails, antennas.
  //    Walk breadth-first (round-robin by depth) so an 8-arm body shares the 24-particle cap
  //    evenly across every arm instead of filling up on the first few and leaving the rest stiff.
  const chains = avatar.bodyTags?.chains;
  if (chains && typeof chains === 'object') {
    const valid = [];
    for (const ch of Object.values(chains)) {
      if (!ch || ch.floating === true || ch.stretch === 'free' || !Array.isArray(ch.nodes) || ch.nodes.length < 2) continue;
      const resolved = [];
      for (const name of ch.nodes) {
        const node = findNode(name);
        if (node) resolved.push([name, node]);
      }
      if (resolved.length >= 2) valid.push({ resolved, prevKey: 'hips' });
    }
    let depth = 0;
    let progressed = true;
    while (progressed && particles.length < NON_HUMANOID_MAX) {
      progressed = false;
      for (const entry of valid) {
        if (particles.length >= NON_HUMANOID_MAX) break;
        if (depth >= entry.resolved.length) continue;
        const [name, node] = entry.resolved[depth];
        const k = addNode(name, node);
        if (!k) continue;
        addEdge(entry.prevKey, k);
        entry.prevKey = k;
        progressed = true;
      }
      depth++;
    }
  }

  // 2. Fallback: walk THREE.Bone hierarchy when no tagged chains exist
  if (edges.length === 0) {
    const bones = [];
    avatar.root.traverse?.((o) => { if (o.isBone) bones.push(o); });
    for (const b of bones) {
      if (particles.length >= NON_HUMANOID_MAX) break;
      const wp = b.getWorldPosition(new THREE.Vector3());
      const par = b.parent && seen.has(b.parent) ? seen.get(b.parent) : 'hips';
      const parPos = particles.find((x) => x.key === par)?.wp ?? hipsPos;
      if (wp.distanceTo(parPos) < 0.02) continue;
      const k = addNode(b.name || `bone_${particles.length}`, b, wp);
      if (k) addEdge(par, k);
    }
  }

  // 3. Rigid core braces between direct children of `hips` (head + arm roots) so limbs stay anchored
  //    at their rest attachment points around the body instead of sliding together underneath.
  const braces = [];
  const braceSet = new Set();
  const addBrace = (a, b) => {
    if (!a || !b || a === b) return;
    const id = a < b ? `${a}\0${b}` : `${b}\0${a}`;
    if (braceSet.has(id) || edgeSet.has(`${a}\0${b}`) || edgeSet.has(`${b}\0${a}`)) return;
    braceSet.add(id);
    braces.push([a, b]);
  };
  const m = coreChildren.length;
  if (m >= 2) {
    if (m <= 6) {
      for (let i = 0; i < m; i++) for (let j = i + 1; j < m; j++) addBrace(coreChildren[i], coreChildren[j]);
    } else {
      for (let i = 0; i < m; i++) {
        addBrace(coreChildren[i], coreChildren[(i + 1) % m]);
        addBrace(coreChildren[i], coreChildren[(i + 2) % m]);
        addBrace(coreChildren[i], coreChildren[(i + (m >> 1)) % m]);
      }
      if (coreChildren.includes('head')) {
        for (const c of coreChildren) if (c !== 'head') addBrace('head', c);
      }
    }
  }

  return { particles, edges, braces, coreChildren, box };
}

/** World positions of the simulated joints — the shape a sim is in, so the
 *  next one can be handed both it and the motion it had. */
export function jointPositions(avatar, out = new Map()) {
  const h = avatar?.vrm?.humanoid;
  if (h) {
    for (const j of JOINTS) {
      const n = h.getNormalizedBoneNode(j);
      if (n) out.set(j, n.getWorldPosition(out.get(j) ?? new THREE.Vector3()));
    }
    return out;
  }
  if (avatar?.root) {
    const { particles } = nonHumanoidGraph(avatar);
    for (const { key, wp } of particles) out.set(key, (out.get(key) ?? new THREE.Vector3()).copy(wp));
  }
  return out;
}

function twistAbout(q, axis) {
  _t3.set(q.x, q.y, q.z);
  const along = _t3.dot(axis);
  _qtw.set(axis.x * along, axis.y * along, axis.z * along, q.w);
  if (_qtw.lengthSq() < 1e-12) return 0;
  _qtw.normalize();
  let a = 2 * Math.acos(THREE.MathUtils.clamp(_qtw.w, -1, 1));
  if (a > Math.PI) a -= Math.PI * 2;
  return along < 0 ? -a : a;
}

export class Ragdoll extends BodyEngineBase {
  /** @param avatar   the OWNER's Avatar.
   *  @param lean     optional topple velocity in m/s (see _topple).
   *  @param rest     optional map joint -> neutral-rest WORLD position (Avatar.restBonePositions()), captured with
   *                  the root where it is NOW: hipsOffset is the pelvis's height above the root. Every limit is
   *                  measured against this, not the live skeleton, or a body limp mid-stride takes the stride's
   *                  angles as its zero.
   *  @param seedVel  optional map joint -> velocity (m/s), to inherit motion from a sim replaced mid-flight. */
  constructor(avatar, lean = null, rest = null, seedVel = null) {
    super(avatar);
    this.acc = 0;
    this.steps = 0;
    this.frames = 0;
    const h = avatar.vrm?.humanoid ?? null;

    this.nodes = {};
    this.p = {};
    this.prev = {};
    this.pre = {};
    const addParticle = (key, node, wp) => {
      if (node) this.nodes[key] = node;
      this.p[key] = wp.clone();
      const v = seedVel?.get?.(key) ?? (seedVel && !seedVel.j ? seedVel[key] : null);
      this.prev[key] = v ? wp.clone().addScaledVector(v, -FIXED_DT) : wp.clone();
      this.pre[key] = wp.clone();
    };
    if (h) {
      for (const j of JOINTS) {
        const node = h.getNormalizedBoneNode(j);
        if (!node) continue;
        addParticle(j, node, node.getWorldPosition(new THREE.Vector3()));
      }
    }
    // Non-humanoid (§4): per-bone Verlet graph from tagged chains / THREE.Bone tree,
    // falling back to a single bounds collider on `root` when no articulated bones exist.
    this.nonHumanoid = !h;
    this._boundsRadius = null;
    this._nhEdges = [];
    this._nhBraces = [];
    this._nhFrameUp = null;
    this._nhFrameRight = null;
    if (this.nonHumanoid) {
      const { particles, edges, braces, coreChildren, box } = nonHumanoidGraph(avatar);
      this._nhEdges = edges;
      this._nhBraces = braces;
      if (box) {
        const sz = box.getSize(new THREE.Vector3());
        this._boundsRadius = Math.max(0.15, Math.min(0.6, Math.min(sz.x, sz.y, sz.z) * 0.45));
      } else {
        this._boundsRadius = 0.25;
      }
      for (const { key, node, wp } of particles) addParticle(key, node, wp);
      // Pick non-collinear core axes for `_frame(p)` so the core's full 3D orientation tracks its braced cage.
      if (this.p.hips && coreChildren.length) {
        const upKey = this.p.head ? 'head' : coreChildren[0];
        this._nhFrameUp = ['hips', upKey];
        const uDir = this.p[upKey].clone().sub(this.p.hips);
        if (uDir.lengthSq() > 1e-8) {
          uDir.normalize();
          const cands = ['hips', ...coreChildren];
          let best = null, bestLen = 1e-4;
          for (let i = 0; i < cands.length; i++) {
            for (let j = i + 1; j < cands.length; j++) {
              const pa = this.p[cands[i]], pb = this.p[cands[j]];
              if (!pa || !pb) continue;
              _v.copy(pb).sub(pa);
              _v.addScaledVector(uDir, -_v.dot(uDir));
              const l = _v.length();
              if (l > bestLen) { bestLen = l; best = [cands[i], cands[j]]; }
            }
          }
          this._nhFrameRight = best;
        }
      }
    }
    if (seedVel?.j) {
      for (const s of seedJoints(seedVel)) {
        if (!this.p[s.name]) continue;
        this.p[s.name].set(s.px, s.py, s.pz);
        this.prev[s.name].copy(this.p[s.name]).addScaledVector(
          _v.set(s.vx, s.vy, s.vz), -FIXED_DT);
      }
    }

    this.rest = {};
    for (const j of Object.keys(this.p)) {
      this.rest[j] = (rest && rest[j]) ? rest[j].clone() : this.p[j].clone();
    }

    if (lean) this._topple(lean);

    this.iw = {};
    for (const j of Object.keys(this.p)) this.iw[j] = 1 / (MASS[j] ?? 1);
    this._pinFrom = new Map();

    this.links = (this.nonHumanoid ? [...this._nhEdges, ...this._nhBraces] : LINKS)
      .filter(([a, b]) => this.p[a] && this.p[b])
      .map(([a, b]) => ({
        a, b, len: this.rest[a].distanceTo(this.rest[b]),
        brace: this.nonHumanoid
          ? this._nhBraces.some((x) => x[0] === a && x[1] === b)
          : BRACES.some((x) => x[0] === a && x[1] === b),
      }))
      .filter((l) => l.len > 1e-5);

    this.frame = { r: new THREE.Vector3(), u: new THREE.Vector3(), f: new THREE.Vector3() };
    this._frame(this.rest);
    const r0 = this.frame.r.clone(), u0 = this.frame.u.clone(), f0 = this.frame.f.clone();
    const toLocal = (world, out) =>
      out.set(world.dot(r0), world.dot(u0), world.dot(f0));

    this.flex = [];
    const FLEX_MIN_LINK = 0.03;
    const flexList = this.nonHumanoid
      ? this._nhEdges.flatMap(([a, b]) => this._nhEdges.filter(([b2]) => b2 === b).map(([, c]) => [a, b, c, 110]))
      : FLEX;
    for (const [a, b, c, max] of flexList) {
      if (!this.rest[a] || !this.rest[b] || !this.rest[c]) continue;
      if (this.rest[b].distanceTo(this.rest[a]) < FLEX_MIN_LINK
        || this.rest[c].distanceTo(this.rest[b]) < FLEX_MIN_LINK) continue;
      _a.copy(this.rest[b]).sub(this.rest[a]).normalize();
      _b.copy(this.rest[c]).sub(this.rest[b]).normalize();
      const at = Math.acos(THREE.MathUtils.clamp(_a.dot(_b), -1, 1));
      this.flex.push({ a, b, c, max: Math.min(Math.PI, at + max * D2R) });
    }

    this.behind = [];
    if (!this.nonHumanoid) for (const [b, c, deg] of BEHIND) {
      if (this.p[b] && this.p[c]) this.behind.push({ b, c, minFwd: -Math.sin(deg * D2R) });
    }

    this.cone = [];
    if (!this.nonHumanoid) for (const [b, c, half, tilt] of CONE) {
      if (!this.rest[b] || !this.rest[c]) continue;
      const axis = new THREE.Vector3();
      toLocal(_a.copy(this.rest[c]).sub(this.rest[b]).normalize(), axis);
      if (tilt) {
        _v.set(0, 0, 1).addScaledVector(axis, -axis.z);
        if (_v.lengthSq() > 1e-8) axis.addScaledVector(_v.normalize(), Math.tan(tilt * D2R));
      }
      this.cone.push({ b, c, axis: axis.normalize(), cos: Math.cos(half * D2R) });
    }

    this.hinge = [];
    if (!this.nonHumanoid) for (const [a, b, c, dir, maxFlex, side] of HINGE) {
      if (!this.rest[a] || !this.rest[b] || !this.rest[c]) continue;
      _a.copy(this.rest[b]).sub(this.rest[a]);
      if (_a.lengthSq() < 1e-8) continue;
      _a.normalize();
      _c.copy(f0).multiplyScalar(dir);
      _c.addScaledVector(_a, -_c.dot(_a));
      if (_c.lengthSq() < 1e-8) continue;
      this.hinge.push({
        a, b, c, max: maxFlex * D2R, side: Math.sin(side * D2R),
        n: new THREE.Vector3().crossVectors(_a, _c.normalize()).normalize(),
      });
    }
    if (seedVel?.j) {
      const h = Array.isArray(seedVel.h) && seedVel.h.length === this.hinge.length * 3 ? seedVel.h : null;
      this.hinge.forEach((H, i) => {
        if (h) { H.n.set(h[i * 3], h[i * 3 + 1], h[i * 3 + 2]); if (H.n.lengthSq() > 1e-8) { H.n.normalize(); return; } }
        _a.copy(this.p[H.b]).sub(this.p[H.a]);
        if (_a.lengthSq() < 1e-8) return;
        _a.normalize();
        _c.copy(H.n).cross(_a);
        _c.addScaledVector(_a, -_c.dot(_a));
        if (_c.lengthSq() < 1e-8) return;
        H.n.crossVectors(_a, _c.normalize()).normalize();
      });
    }

    this._buildCapsules();

    this._frame(this.p);
    _mat.makeBasis(this.frame.r, this.frame.u, this.frame.f);
    const bodyRest = new THREE.Quaternion().setFromRotationMatrix(_mat);
    const axes = [this.frame.r, this.frame.u, this.frame.f];

    this.drive = [];
    this.driveBy = new Map();
    const nhParent = this.nonHumanoid ? new Map(this._nhEdges.map(([p, c]) => [c, p])) : null;
    const drivePairs = this.nonHumanoid ? this._nhEdges : CHAINS;
    for (const [bone, child] of drivePairs) {
      const bn = this.nodes[bone];
      if (!bn || !bn.parent || !this.p[child]) continue;
      if (this.nonHumanoid && (bn === avatar.root || this.driveBy.has(bone))) continue;
      const bwp = bn.getWorldPosition(new THREE.Vector3());
      _v.copy(this.p[child]).sub(bwp);
      if (_v.lengthSq() < 1e-8) continue;
      const dir = _v.clone().normalize();
      let ref = 0;
      for (let i = 1; i < 3; i++) {
        if (Math.abs(dir.dot(axes[i])) < Math.abs(dir.dot(axes[ref]))) ref = i;
      }
      const restFrame = new THREE.Quaternion();
      if (!basisOf(dir, axes[ref], restFrame)) continue;

      const tp = this.nonHumanoid ? (nhParent.get(bone) ?? null) : (TWIST_PARENT[bone] ?? null);
      const parentRest = tp && this.driveBy.has(tp) ? this.driveBy.get(tp).restFrame : bodyRest;
      if (!this.nonHumanoid && tp && !this.driveBy.has(tp)) continue;
      const restLocal = parentRest.clone().invert().multiply(restFrame);

      const d = {
        bone, child, twistParent: tp && this.driveBy.has(tp) ? tp : null,
        restFrame,
        restFrameInv: restFrame.clone().invert(),
        restLocal,
        restLocalAxis: new THREE.Vector3(1, 0, 0).applyQuaternion(restLocal),
        restQuat: bn.getWorldQuaternion(new THREE.Quaternion()),
        parent: bn.parent,
        tw: 0, twv: 0,
        twMax: (TWIST[bone] ?? 180) * D2R,
        frameW: restFrame.clone(),
        swingW: restFrame.clone(),
      };
      this.drive.push(d);
      this.driveBy.set(bone, d);
    }
    this.bodyRest = bodyRest;

    this.rootStartY = avatar.root.position.y;
    this.hipsOffset = this.rest.hips
      ? this.rest.hips.y - avatar.root.position.y
      : 0.82;
    this._measureHipsLocal(this.rest.hips);
  }

  _frame(p) {
    const { r, u, f } = this.frame;
    if (this._nhFrameRight && p[this._nhFrameRight[0]] && p[this._nhFrameRight[1]]) {
      r.copy(p[this._nhFrameRight[1]]).sub(p[this._nhFrameRight[0]]);
    } else if (p.leftUpperLeg && p.rightUpperLeg) r.copy(p.leftUpperLeg).sub(p.rightUpperLeg);
    else if (p.leftUpperArm && p.rightUpperArm) r.copy(p.leftUpperArm).sub(p.rightUpperArm);
    else r.set(1, 0, 0);
    if (this._nhFrameUp && p[this._nhFrameUp[0]] && p[this._nhFrameUp[1]]) {
      u.copy(p[this._nhFrameUp[1]]).sub(p[this._nhFrameUp[0]]);
    } else if (p.head && p.hips) u.copy(p.head).sub(p.hips);
    else if (p.chest && p.hips) u.copy(p.chest).sub(p.hips);
    else u.set(0, 1, 0);
    if (r.lengthSq() < 1e-10) r.set(1, 0, 0);
    if (u.lengthSq() < 1e-10) u.set(0, 1, 0);
    r.normalize(); u.normalize();
    _v.crossVectors(r, u);
    if (_v.lengthSq() > 1e-8) f.copy(_v).normalize();
    else if (f.lengthSq() < 1e-8) f.set(0, 0, 1);
    _v.crossVectors(u, f);
    if (_v.lengthSq() > 1e-8) r.copy(_v).normalize();
  }

  _buildCapsules() {
    const P = {};
    for (const j of ['leftUpperArm', 'rightUpperArm', 'leftUpperLeg', 'rightUpperLeg', 'hips', 'head']) {
      if (this.rest[j]) P[j] = [this.rest[j].x, this.rest[j].y, this.rest[j].z];
    }
    const torsoR = torsoRadius(P);

    this.radius = {};
    for (const j of Object.keys(this.p)) {
      this.radius[j] = this._boundsRadius != null
        ? (j === 'hips' ? this._boundsRadius : Math.max(0.08, this._boundsRadius * 0.45))
        : torsoR * (RADIUS_FRAC[j] ?? 0.4);
    }

    this.caps = (this.nonHumanoid ? this._nhEdges : BONES)
      .filter(([a, b]) => this.p[a] && this.p[b])
      .map(([a, b]) => ({ a, b, r: (this.radius[a] + this.radius[b]) / 2 }));

    this.pairs = [];
    for (let i = 0; i < this.caps.length; i++) {
      for (let k = i + 1; k < this.caps.length; k++) {
        const A = this.caps[i], B = this.caps[k];
        if (A.a === B.a || A.a === B.b || A.b === B.a || A.b === B.b) continue;
        const min = A.r + B.r;
        closestParams(this.rest[A.a], this.rest[A.b], this.rest[B.a], this.rest[B.b], _pr);
        _ca.copy(this.rest[A.a]).lerp(this.rest[A.b], _pr.s);
        _cb.copy(this.rest[B.a]).lerp(this.rest[B.b], _pr.t);
        if (_ca.distanceTo(_cb) < min * 1.02) continue;
        this.pairs.push({ A, B, min });
      }
    }
  }

  _solve() {
    const damp = this.maxV < TUNING.SETTLE_V * 4 ? TUNING.SLEEP_DAMP : TUNING.DAMP;
    const n = Math.max(1, TUNING.SUBSTEPS | 0);
    const sdt = FIXED_DT / n;
    const sdamp = Math.pow(damp, 1 / n);

    for (const j of Object.keys(this.p)) { const p = this.p[j]; if (p) this.pre[j].copy(p); }

    const iters = this.pinned ? TUNING.ITER_PINNED : TUNING.ITER;
    for (let s = 0; s < n; s++) this._substep(sdt, sdamp, iters);

    this._world();
    this._limits();

    let moved = 0;
    for (const j of Object.keys(this.p)) {
      const p = this.p[j]; if (!p) continue;
      moved = Math.max(moved, p.distanceToSquared(this.pre[j]));
    }
    this.maxV = Math.sqrt(moved) / FIXED_DT;
  }

  _substep(dt, damp, iters = TUNING.ITER) {
    for (const j of Object.keys(this.p)) {
      const p = this.p[j]; if (!p) continue;
      const pr = this.prev[j];
      _v.copy(p).sub(pr).multiplyScalar(damp);
      pr.copy(p);
      p.add(_v);
      p.y += TUNING.GRAVITY * dt * dt;
    }
    this._pin(dt);
    this._frame(this.p);
    for (let it = 0; it < iters; it++) {
      this._links();
      this._capsules();
      this._terrain();
      this._limits();
    }

  }

  _pin(dt) {
    if (!this.pins?.size) { this._pinFrom.clear(); return; }
    const k = dt / FIXED_DT;
    for (const [j, t] of this.pins) {
      if (!this.p[j]) continue;
      const from = this._pinFrom.get(j);
      this.p[j].copy(t);
      if (!TUNING.PIN_VEL) continue;
      _v.copy(t).sub(from ?? t);
      if (!from || _v.lengthSq() > PIN_JUMP * PIN_JUMP) this.prev[j].copy(t);
      else this.prev[j].copy(t).sub(_v.multiplyScalar(k));
    }
    for (const j of [...this._pinFrom.keys()]) if (!this.pins.has(j)) this._pinFrom.delete(j);
  }

  _links() {
    for (const { a, b, len, brace } of this.links) {
      if (brace && !TUNING.ON_BRACE) continue;
      const pa = this.p[a], pb = this.p[b];
      const wa = this.iw[a], wb = this.iw[b], ws = wa + wb;
      if (ws <= 0) continue;
      _v.copy(pb).sub(pa);
      const d = _v.length() || 1e-4;
      _v.multiplyScalar((d - len) / d / ws);
      pa.addScaledVector(_v, wa);
      pb.addScaledVector(_v, -wb);
    }
  }

  _capsules() {
    if (!TUNING.ON_CAPSULE) return;
    for (const { A, B, min } of this.pairs) {
      const a0 = this.p[A.a], a1 = this.p[A.b], b0 = this.p[B.a], b1 = this.p[B.b];
      closestParams(a0, a1, b0, b1, _pr);
      const s = _pr.s, t = _pr.t;
      _ca.copy(a0).lerp(a1, s);
      _cb.copy(b0).lerp(b1, t);
      _n.copy(_cb).sub(_ca);
      const d = _n.length();
      if (d >= min || d < 1e-6) continue;
      _n.divideScalar(d);
      const wA0 = (1 - s) * this.iw[A.a], wA1 = s * this.iw[A.b];
      const wB0 = (1 - t) * this.iw[B.a], wB1 = t * this.iw[B.b];
      const tot = wA0 + wA1 + wB0 + wB1;
      if (tot <= 1e-9) continue;
      const pen = (min - d) * TUNING.CAPSULE_SOFT / tot;
      a0.addScaledVector(_n, -pen * wA0);
      a1.addScaledVector(_n, -pen * wA1);
      b0.addScaledVector(_n, pen * wB0);
      b1.addScaledVector(_n, pen * wB1);
      _s1.copy(_n);
      this._stop(A.a, -1); this._stop(A.b, -1);
      this._stop(B.a, 1); this._stop(B.b, 1);
    }
  }

  _terrain() {
    for (const j of Object.keys(this.p)) {
      const p = this.p[j]; if (!p) continue;
      const g = heightAt(p.x, p.z) + this._clear(j);
      if (p.y <= g + 1e-4) {
        if (p.y < g) p.y = g;
        this._contact = true;
      }
    }
  }

  _clear(j) { return Math.max(0.02, this.radius[j] ?? 0.05); }

  _world() {
    if (!TUNING.ON_GROUND) return;
    for (const j of Object.keys(this.p)) {
      const p = this.p[j]; if (!p) continue;
      const x0 = p.x, z0 = p.z;
      const r = this._clear(j);
      const g = resolveColliders(p, heightAt, r, r) + r;
      const pushed = Math.abs(p.x - x0) > 1e-5 || Math.abs(p.z - z0) > 1e-5;
      if (p.y <= g + 1e-4) this._contact = true;
      if (p.y < g) {
        p.y = g;
        this.prev[j].x += (p.x - this.prev[j].x) * 0.4;
        this.prev[j].z += (p.z - this.prev[j].z) * 0.4;
      }
      if (pushed) {
        this.prev[j].x += (p.x - this.prev[j].x) * 0.3;
        this.prev[j].z += (p.z - this.prev[j].z) * 0.3;
      }
    }
  }

  _swing(b, c, dir, lb) {
    const pb = this.p[b], pc = this.p[c];
    const wb = this.iw[b], wc = this.iw[c], ws = wb + wc;
    if (ws <= 0) return;
    _t.copy(dir).multiplyScalar(lb).sub(pc).add(pb);
    const dead = _t.lengthSq() > lb * lb * 0.25;
    _s1.copy(_t).normalize();
    _u.copy(_t).multiplyScalar(wc / ws);
    pc.add(_u);
    if (dead) this.prev[c].copy(pc); else { this.prev[c].add(_u); this._stop(c, 1); }
    _u.copy(_t).multiplyScalar(-wb / ws);
    pb.add(_u);
    if (dead) this.prev[b].copy(pb); else { this.prev[b].add(_u); this._stop(b, -1); }
  }

  _stop(j, side) {
    const vn = _s2.copy(this.p[j]).sub(this.prev[j]).dot(_s1);
    if (vn * side < 0) this.prev[j].addScaledVector(_s1, vn);
  }

  _limits() {
    if (TUNING.ON_FLEX) for (const { a, b, c, max } of this.flex) {
      const pa = this.p[a], pb = this.p[b], pc = this.p[c];
      _a.copy(pb).sub(pa); const la = _a.length();
      _b.copy(pc).sub(pb); const lb = _b.length();
      if (la < 1e-5 || lb < 1e-5) continue;
      _a.divideScalar(la); _b.divideScalar(lb);
      const ang = Math.acos(THREE.MathUtils.clamp(_a.dot(_b), -1, 1));
      if (ang <= max) continue;
      _n.crossVectors(_a, _b);
      if (_n.lengthSq() < 1e-10) continue;
      _n.normalize();
      _qd.setFromAxisAngle(_n, (max - ang) * TUNING.YIELD);
      this._swing(b, c, _b.applyQuaternion(_qd), lb);
    }

    const { r, u, f } = this.frame;
    if (TUNING.ON_CONE) for (const { b, c, axis, cos } of this.cone) {
      const pb = this.p[b], pc = this.p[c];
      _b.copy(pc).sub(pb); const lb = _b.length();
      if (lb < 1e-5) continue;
      _b.divideScalar(lb);
      _n.copy(r).multiplyScalar(axis.x)
        .addScaledVector(u, axis.y)
        .addScaledVector(f, axis.z).normalize();
      const d = _b.dot(_n);
      if (d >= cos) continue;
      const ang = Math.acos(THREE.MathUtils.clamp(d, -1, 1));
      const lim = Math.acos(cos);
      _v.crossVectors(_n, _b);
      if (_v.lengthSq() < 1e-10) continue;
      _v.normalize();
      _qd.setFromAxisAngle(_v, -(ang - lim) * TUNING.YIELD);
      this._swing(b, c, _b.applyQuaternion(_qd), lb);
    }

    if (TUNING.ON_BEHIND) for (const { b, c, minFwd } of this.behind) {
      const pb = this.p[b], pc = this.p[c];
      _b.copy(pc).sub(pb); const lb = _b.length();
      if (lb < 1e-5) continue;
      _b.divideScalar(lb);
      const fwd = _b.dot(this.frame.f);
      if (fwd >= minFwd) continue;
      _v.crossVectors(_b, this.frame.f);
      if (_v.lengthSq() < 1e-10) continue;
      _v.normalize();
      const need = Math.asin(THREE.MathUtils.clamp(minFwd, -1, 1))
        - Math.asin(THREE.MathUtils.clamp(fwd, -1, 1));
      _qd.setFromAxisAngle(_v, need * TUNING.YIELD);
      this._swing(b, c, _b.applyQuaternion(_qd), lb);
    }

    if (TUNING.ON_HINGE) for (const H of this.hinge) {
      const pa = this.p[H.a], pb = this.p[H.b], pc = this.p[H.c];
      _a.copy(pb).sub(pa); const la = _a.length();
      _b.copy(pc).sub(pb); const lb = _b.length();
      if (la < 1e-5 || lb < 1e-5) continue;
      _a.divideScalar(la); _b.divideScalar(lb);
      const n = _n.copy(H.n);
      n.addScaledVector(_a, -n.dot(_a));
      if (n.lengthSq() < 1e-8) {
        n.crossVectors(_a, this.frame.f);
        if (n.lengthSq() < 1e-8) continue;
      }
      H.n.copy(n.normalize());
      _c.crossVectors(n, _a);

      let changed = false;
      const oop = _b.dot(n);
      const lim2 = THREE.MathUtils.clamp(oop, -H.side, H.side);
      if (oop !== lim2) { _b.addScaledVector(n, (lim2 - oop) * TUNING.YIELD); changed = true; }
      const flexC = _b.dot(_c);
      if (flexC < -0.03) { _b.addScaledVector(_c, -flexC * TUNING.YIELD); changed = true; }
      if (changed) _b.normalize();
      const ang = Math.acos(THREE.MathUtils.clamp(_b.dot(_a), -1, 1));
      if (ang > H.max) {
        _v.crossVectors(_a, _b);
        if (_v.lengthSq() > 1e-10) {
          _qd.setFromAxisAngle(_v.normalize(), (H.max - ang) * TUNING.YIELD);
          _b.applyQuaternion(_qd);
          changed = true;
        }
      }
      if (changed) this._swing(H.b, H.c, _b, lb);
    }
  }

  _topple(lean) {
    const keys = Object.keys(this.p);
    let lo = Infinity, hi = -Infinity;
    for (const j of keys) {
      const p = this.p[j]; if (!p) continue;
      if (p.y < lo) lo = p.y;
      if (p.y > hi) hi = p.y;
    }
    const span = (hi - lo) || 1;
    for (const j of keys) {
      if (this.prev[j]) {
        const frac = hi > lo + 1e-4 ? (this.p[j].y - lo) / span : 1;
        this.prev[j].addScaledVector(lean, -frac * FIXED_DT);
      }
    }
  }

  /** Pin a joint to a world-space target (a hand, or bodydrag's nails); several at once is fine. A pinned joint has
   *  infinite mass and snaps to the target each substep. setPin(joint, null) releases one; setPin(null) all. */
  setPin(joint, target, _firm = false) {
    this.pins ??= new Map();
    const unpin = (j) => { this.iw[j] = 1 / (MASS[j] ?? 1); this.pins.delete(j); };
    if (!joint) { for (const j of [...this.pins.keys()]) unpin(j); return; }
    if (!this.p[joint]) return;
    if (!target) { unpin(joint); return; }
    const t = this.pins.get(joint) ?? new THREE.Vector3();
    t.copy(target);
    if (!Number.isFinite(t.x + t.y + t.z)) { unpin(joint); return; }
    this.pins.set(joint, t);
    this.iw[joint] = 0;
  }

  /** Every joint's world position and velocity: a handover carries this rather than a pose, so the receiver continues
   *  instead of restarting (verlet-ragdoll.md §5). Format: rig-measure.js snapshotPacker, shared with ammodoll. */
  snapshot() {
    const pack = snapshotPacker();
    const names = this.nonHumanoid ? Object.keys(this.p).slice(0, 24) : JOINTS;
    for (const name of names) {
      const q = this.p[name];
      if (!q) continue;
      _v.copy(q).sub(this.prev[name]).divideScalar(FIXED_DT);
      pack.add(name, q, _v);
    }
    const s = pack.pack();
    s.h = this.hinge.flatMap((H) => [H.n.x, H.n.y, H.n.z]);
    return s;
  }

  /** Advance the sim and push the result into the avatar as a held pose.
   *  Returns the sparse pose (for streaming) while active, or null once it has
   *  been captured and handed off. */
  step(dt) {
    if (this.done) return null;
    dt = Math.min(0.25, Math.max(0, dt || 0));

    if (TUNING.PAUSED) dt = 0;
    this.acc += dt;
    let n = 0;
    while (this.acc >= FIXED_DT && n < MAX_FRAMES) { this._contact = false; this._solve(); this.acc -= FIXED_DT; n++; }
    if (n > 0) this.supported = !!this._contact;
    if (n === MAX_FRAMES) this.acc = 0;
    if (this.pins?.size) {
      for (const [j, t] of this.pins) {
        const f = this._pinFrom.get(j);
        if (f) f.copy(t); else this._pinFrom.set(j, t.clone());
      }
    }

    this.steps++;
    this.frames += n;
    this._settleTick(dt, this.maxV < TUNING.SETTLE_V,
      this.maxV > TUNING.SETTLE_V * TUNING.SETTLE_RESET);

    if (n === 0 && this.pose) return this.pose;

    this._followRoot();

    _mat.makeBasis(this.frame.r, this.frame.u, this.frame.f);
    _qBody.setFromRotationMatrix(_mat);
    const dtF = Math.max(1e-4, n * FIXED_DT);

    const pose = {};
    for (const d of this.drive) {
      const bn = this.nodes[d.bone];
      const bwp = this.p[d.bone] ?? bn.getWorldPosition(_a);
      _b.copy(this.p[d.child]).sub(bwp);
      if (_b.lengthSq() < 1e-6) continue;
      _b.normalize();

      const par = d.twistParent ? this.driveBy.get(d.twistParent) : null;
      _qp.copy(par ? par.frameW : _qBody);

      _t2.copy(_b).applyQuaternion(_qpi.copy(_qp).invert());
      if (_t2.dot(d.restLocalAxis) < -0.999) continue;
      _qs.setFromUnitVectors(d.restLocalAxis, _t2);
      _qs.multiply(d.restLocal);
      _qL.copy(_qp).multiply(_qs);

      const rollRate = twistAbout(_qt.copy(_qL).multiply(_qsi.copy(d.swingW).invert()), _b);
      d.swingW.copy(_qL);
      d.twv -= rollRate * TUNING.TWIST_LAG / dtF;
      d.twv *= TUNING.TWIST_DAMP;
      d.twv -= d.tw * TUNING.TWIST_STIFF * dtF;
      d.tw += d.twv * dtF;
      if (!TUNING.ON_TWIST) { d.tw = 0; d.twv = 0; }
      if (d.tw > d.twMax) { d.tw = d.twMax; d.twv = 0; }
      else if (d.tw < -d.twMax) { d.tw = -d.twMax; d.twv = 0; }

      _qs.multiply(_qt.setFromAxisAngle(_X, d.tw));
      d.frameW.copy(_qp).multiply(_qs);

      _qd.copy(d.frameW).multiply(d.restFrameInv).multiply(d.restQuat);
      d.parent.getWorldQuaternion(_qpi).invert();
      _qpi.multiply(_qd);
      bn.quaternion.copy(_qpi);
      if (this.nonHumanoid) {
        const poseKey = bn.name || d.bone;
        const rawRest = this.avatar._rawRest?.(bn);
        if (rawRest) {
          // Invert Avatar._applyRawPose (`rest.pqInv * e.q * rest.pq * rest.rq = _qpi`)
          // so remote avatars reproduce the exact local rotation regardless of rest orientation.
          _qt.copy(rawRest.pq).multiply(_qpi).multiply(_qsi.copy(rawRest.rq).invert()).multiply(rawRest.pqInv);
          pose[poseKey] = [+_qt.x.toFixed(4), +_qt.y.toFixed(4), +_qt.z.toFixed(4), +_qt.w.toFixed(4)];
        } else {
          pose[poseKey] = [+_qpi.x.toFixed(4), +_qpi.y.toFixed(4), +_qpi.z.toFixed(4), +_qpi.w.toFixed(4)];
        }
      } else {
        pose[d.bone] = [+_qpi.x.toFixed(4), +_qpi.y.toFixed(4), +_qpi.z.toFixed(4), +_qpi.w.toFixed(4)];
      }
    }
    this.pose = pose;
    this.avatar.setPose(pose);

    if (this.settledFor >= TUNING.SETTLE_TIME || this.elapsed >= TUNING.DEADLINE) {
      this.settled = this.settledFor >= TUNING.SETTLE_TIME;
      this.done = true;
      this.finalPose = pose;
    }
    return pose;
  }
}
