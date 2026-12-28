// bodyreach — Unified Non-Humanoid Reach & Gaze Solver (#14, docs/design/NON-HUMANOID-BODY-CONTRACT.md §3.3 & §4).
//
// Two creator-selected reach primitives sharing one pure math core across browser and headless MCPL:
//  1. `mode: "aim"` (Multi-Aim FK): rotates each joint in the chain toward pointing its tip at the target with
//     weighted falloff (`weights`) and per-joint angular clamps (`maxBendDeg`). Never stretches bones (covers
//     heads, beaks, antennas, tails, ears, eyes; 1-joint aim also serves non-humanoid `gaze`).
//  2. `mode: "ik"` (Position IK): translates/orients an unskinned floating effector (`floating: true`
//     or `stretch: "free"`) within the hard `maxExtendM` cap (`<= MAX_REACH_EXTEND_M`), or solves an
//     articulated multi-joint chain (`N >= 2`, non-floating) via bottom-up CCD with per-joint `maxBendDeg`
//     limits and exact segment-length preservation.

import { qNorm, qMul, qConj, qRotate, qAxisAngle } from './rot.js';
import { DEFAULT_FREE_EXTEND_M, MAX_REACH_EXTEND_M, normalizeAimWeights, normalizeBendLimits } from './body-tags.js';
import { TOUCH_GAP } from './reach-wire.js';

const DEG = Math.PI / 180;

const vSub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const vAdd = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const vScale = (a, s) => [a[0] * s, a[1] * s, a[2] * s];
const vDot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const vCross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const vLen = (a) => Math.hypot(a[0], a[1], a[2]);
const vDist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
const vNorm = (a, fb = [0, 1, 0]) => {
  const l = vLen(a);
  return l > 1e-9 ? [a[0] / l, a[1] / l, a[2] / l] : [...fb];
};
const unitQ = (q) => qNorm(q) ?? [0, 0, 0, 1];

function qFromUnitVectors(from, to) {
  const f = vNorm(from, [0, 1, 0]), t = vNorm(to, [0, 1, 0]);
  const d = Math.max(-1, Math.min(1, vDot(f, t)));
  if (d > 1 - 1e-7) return [0, 0, 0, 1];
  if (d < -1 + 1e-7) {
    const perp = vNorm(Math.abs(f[0]) < 0.8 ? vCross(f, [1, 0, 0]) : vCross(f, [0, 1, 0]), [0, 1, 0]);
    return unitQ(qAxisAngle(perp, Math.PI));
  }
  const c = vCross(f, t);
  return unitQ([c[0], c[1], c[2], 1 + d]);
}

function qAngleRad(q) {
  const n = unitQ(q);
  return 2 * Math.acos(Math.min(1, Math.abs(n[3])));
}

function qClampAngle(q, maxRad) {
  const n = unitQ(q);
  const sgn = n[3] < 0 ? -1 : 1;
  const qp = [n[0] * sgn, n[1] * sgn, n[2] * sgn, n[3] * sgn];
  const ang = 2 * Math.acos(Math.min(1, qp[3]));
  if (ang <= maxRad + 1e-7 || ang < 1e-9) return qp;
  const s = Math.sin(ang * 0.5);
  const axis = s > 1e-9 ? [qp[0] / s, qp[1] / s, qp[2] / s] : [0, 1, 0];
  return unitQ(qAxisAngle(axis, maxRad));
}

function qScaleAngle(q, t) {
  const n = unitQ(q);
  const sgn = n[3] < 0 ? -1 : 1;
  const qp = [n[0] * sgn, n[1] * sgn, n[2] * sgn, n[3] * sgn];
  const ang = 2 * Math.acos(Math.min(1, qp[3]));
  if (ang < 1e-9 || t <= 0) return [0, 0, 0, 1];
  const s = Math.sin(ang * 0.5);
  const axis = s > 1e-9 ? [qp[0] / s, qp[1] / s, qp[2] / s] : [0, 1, 0];
  return unitQ(qAxisAngle(axis, ang * t));
}

function qFromMatrix3(m) {
  const tr = m[0] + m[4] + m[8];
  let x, y, z, w;
  if (tr > 0) {
    const s = Math.sqrt(tr + 1.0) * 2;
    w = 0.25 * s; x = (m[7] - m[5]) / s; y = (m[2] - m[6]) / s; z = (m[3] - m[1]) / s;
  } else if (m[0] > m[4] && m[0] > m[8]) {
    const s = Math.sqrt(1.0 + m[0] - m[4] - m[8]) * 2;
    w = (m[7] - m[5]) / s; x = 0.25 * s; y = (m[1] + m[3]) / s; z = (m[2] + m[6]) / s;
  } else if (m[4] > m[8]) {
    const s = Math.sqrt(1.0 + m[4] - m[0] - m[8]) * 2;
    w = (m[2] - m[6]) / s; x = (m[1] + m[3]) / s; y = 0.25 * s; z = (m[5] + m[7]) / s;
  } else {
    const s = Math.sqrt(1.0 + m[8] - m[0] - m[4]) * 2;
    w = (m[3] - m[1]) / s; x = (m[2] + m[6]) / s; y = (m[5] + m[7]) / s; z = 0.25 * s;
  }
  return unitQ([x, y, z, w]);
}

function orthoFrame(primary, secondary) {
  const a = vNorm(primary, [0, 0, 1]);
  let proj = vSub(secondary, vScale(a, vDot(a, secondary)));
  if (vLen(proj) < 1e-5) {
    const alt = Math.abs(a[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0];
    proj = vSub(alt, vScale(a, vDot(a, alt)));
  }
  const b = vNorm(proj, [0, 1, 0]);
  return [a, b, vCross(a, b)];
}

/** 2-axis orthonormal basis rotation mapping `(srcA, srcB)` -> `(dstA, dstB)` without twist ambiguity. */
function qFromTwoAxes(srcA, srcB, dstA, dstB) {
  const [sa, sb, sc] = orthoFrame(srcA, srcB);
  const [da, db, dc] = orthoFrame(dstA, dstB);
  return qFromMatrix3([
    da[0] * sa[0] + db[0] * sb[0] + dc[0] * sc[0], da[0] * sa[1] + db[0] * sb[1] + dc[0] * sc[1], da[0] * sa[2] + db[0] * sb[2] + dc[0] * sc[2],
    da[1] * sa[0] + db[1] * sb[0] + dc[1] * sc[0], da[1] * sa[1] + db[1] * sb[1] + dc[1] * sc[1], da[1] * sa[2] + db[1] * sb[2] + dc[1] * sc[2],
    da[2] * sa[0] + db[2] * sb[0] + dc[2] * sc[0], da[2] * sa[1] + db[2] * sb[1] + dc[2] * sc[1], da[2] * sa[2] + db[2] * sb[2] + dc[2] * sc[2],
  ]);
}

/** Weighted Multi-Aim FK solver (`mode: "aim"`). Never changes segment lengths. */
export function solveAimChain({ joints, target, weights, maxBendDeg, tipOffset, iterations = 6 }) {
  if (!Array.isArray(joints) || !joints.length || !Array.isArray(target) || target.length !== 3 || !target.every(Number.isFinite)) {
    return { ok: false, why: 'invalid aim chain or target' };
  }
  const N = joints.length;
  const w = normalizeAimWeights(weights, N);
  const limitsRad = normalizeBendLimits(maxBendDeg, N).map((d) => d * DEG);

  const restOff = [];
  for (let i = 0; i < N - 1; i++) restOff.push(vSub(joints[i + 1].pos, joints[i].pos));
  const lastDir = N >= 2 ? vNorm(restOff[N - 2], [0, 1, 0]) : [0, 0, 1];
  const endOff = Array.isArray(tipOffset) && tipOffset.length === 3 && tipOffset.every(Number.isFinite)
    ? [...tipOffset]
    : (N === 1 ? vScale(lastDir, 0.12) : vScale(lastDir, 0.05));
  restOff.push(endOff);

  const rootPos = [...joints[0].pos];
  const localQ = Array.from({ length: N }, () => [0, 0, 0, 1]);

  const evalFK = () => {
    const pos = [rootPos];
    const worldQ = [];
    let curQ = [0, 0, 0, 1];
    for (let i = 0; i < N; i++) {
      curQ = unitQ(qMul(curQ, localQ[i]));
      worldQ.push(curQ);
      pos.push(vAdd(pos[i], qRotate(curQ, restOff[i])));
    }
    return { pos, worldQ, tip: pos[N] };
  };

  let clampedAny = false;
  for (let iter = 0; iter < iterations; iter++) {
    for (let i = 0; i < N; i++) {
      const { pos, worldQ, tip } = evalFK();
      const pivot = pos[i];
      const curVec = vSub(tip, pivot);
      const wantVec = vSub(target, pivot);
      if (vLen(curVec) < 1e-6 || vLen(wantVec) < 1e-6) continue;
      const parentInv = qConj(i > 0 ? worldQ[i - 1] : [0, 0, 0, 1]);
      const fullDelta = qFromUnitVectors(qRotate(parentInv, curVec), qRotate(parentInv, wantVec));
      const stepWeight = Math.min(1, w[i] * (iter === iterations - 1 ? 1.0 : 0.85));
      const cand = unitQ(qMul(qScaleAngle(fullDelta, stepWeight), localQ[i]));
      const clamped = qClampAngle(cand, limitsRad[i]);
      if (qAngleRad(cand) > limitsRad[i] + 1e-4) clampedAny = true;
      localQ[i] = clamped;
    }
  }

  const finalState = evalFK();
  const gap = vDist(finalState.tip, target);
  const reached = gap <= TOUCH_GAP;
  const bound = [];
  if (clampedAny) bound.push('aim-angle');
  if (!reached) bound.push('reach');
  return {
    ok: true,
    mode: 'aim',
    floating: false,
    stretched: 1.0,
    tip: finalState.tip,
    gap: Math.round(gap * 10000) / 10000,
    reached,
    bound,
    shoulder: rootPos,
    joints: joints.map((j, i) => ({
      name: j.name,
      q: localQ[i],
      worldQ: finalState.worldQ[i],
      worldPos: finalState.pos[i],
    })),
  };
}

/** Position IK solver (`mode: "ik"`) for floating effectors (`floating: true` / `stretch: "free"`) and
 *  articulated multi-joint non-humanoid chains (`N >= 2`, bottom-up CCD with per-joint `maxBendDeg` limits
 *  and exact segment-length preservation). */
export function solvePositionIK({
  joints,
  target,
  stretch = 1.0,
  maxExtendM = null,
  floating = false,
  maxBendDeg = 120,
  contactNormal = [0, 0, 1],
  contactForward = [0, 1, 0],
  targetNormal = null,
  iterations = 16,
  start = null,
}) {
  if (!Array.isArray(joints) || !joints.length || !Array.isArray(target) || target.length !== 3 || !target.every(Number.isFinite)) {
    return { ok: false, why: 'invalid IK chain or target' };
  }
  const N = joints.length;
  const origin = [...joints[0].pos];
  const restTip = [...joints[N - 1].pos];
  const restSpan = Math.max(0.05, vDist(origin, restTip));

  // Floating / unskinned free-stretch chain (e.g. cloud mittens). Explicit `stretch: 1.0` opts out of detaching.
  if (stretch === 'free' || (floating && stretch !== 1.0)) {
    const cap = Math.min(MAX_REACH_EXTEND_M, maxExtendM ?? DEFAULT_FREE_EXTEND_M);
    const v = vSub(target, origin);
    const dist = vLen(v);
    const clamped = dist > cap;
    const solvedTip = clamped ? vAdd(origin, vScale(vNorm(v, [0, 0, 1]), cap)) : [...target];
    const gap = clamped ? dist - cap : 0;
    const reached = gap <= TOUCH_GAP;
    const bound = clamped ? ['reach'] : [];
    const reachDir = vNorm(v, [0, 1, 0]);
    const hasNormal = Array.isArray(targetNormal) && targetNormal.length === 3 && targetNormal.every(Number.isFinite);
    let tipQ;
    if (hasNormal) {
      const wantPalm = vNorm([-targetNormal[0], -targetNormal[1], -targetNormal[2]], [0, -1, 0]);
      tipQ = qFromTwoAxes(contactNormal, contactForward, wantPalm, reachDir);
    } else {
      const palmRef = Math.abs(vDot(reachDir, [0, 0, 1])) < 0.92 ? [0, 0, 1] : [0, 1, 0];
      tipQ = qFromTwoAxes(contactForward, contactNormal, reachDir, palmRef);
    }
    const tipLocalPos = N >= 2 ? vSub(solvedTip, origin) : solvedTip;
    const stretched = Math.round((Math.min(dist, cap) / restSpan) * 1000) / 1000;
    return {
      ok: true,
      mode: 'ik',
      floating: true,
      stretched: Math.max(1.0, stretched),
      tip: solvedTip,
      gap: Math.round(gap * 10000) / 10000,
      reached,
      bound,
      shoulder: origin,
      joints: [{ name: joints[N - 1].name, localPos: tipLocalPos, pos: tipLocalPos, worldPos: solvedTip, q: tipQ, worldQ: tipQ }],
    };
  }

  // Single-node non-floating effector: never detach — delegate to in-place aim.
  if (N === 1) return solveAimChain({ joints, target, maxBendDeg });

  // Articulated multi-joint chain (N >= 2): bottom-up CCD with per-joint angular limits and zero stretch.
  const restOff = [];
  let totalLen = 0;
  for (let i = 0; i < N - 1; i++) {
    const off = vSub(joints[i + 1].pos, joints[i].pos);
    restOff.push(off);
    totalLen += vLen(off);
  }
  if (totalLen < 1e-6) {
    return { ok: false, why: 'articulated IK chain has zero length (all joints are colocated)' };
  }

  const limitsRad = normalizeBendLimits(maxBendDeg, N).map((d) => d * DEG);
  const localQ = Array.from({ length: N - 1 }, (_, i) => (Array.isArray(start?.[i]) && start[i].length === 4 ? unitQ(start[i]) : [0, 0, 0, 1]));

  const evalFK = () => {
    const pos = [origin];
    const worldQ = [];
    let curQ = [0, 0, 0, 1];
    for (let i = 0; i < N - 1; i++) {
      curQ = unitQ(qMul(curQ, localQ[i]));
      worldQ.push(curQ);
      pos.push(vAdd(pos[i], qRotate(curQ, restOff[i])));
    }
    worldQ.push(curQ);
    return { pos, worldQ, tip: pos[N - 1] };
  };

  for (let iter = 0; iter < iterations; iter++) {
    if (vDist(evalFK().tip, target) <= 1e-4) break;
    for (let i = N - 2; i >= 0; i--) {
      const { pos, worldQ, tip } = evalFK();
      const pivot = pos[i];
      const curVec = vSub(tip, pivot);
      const wantVec = vSub(target, pivot);
      if (vLen(curVec) < 1e-6 || vLen(wantVec) < 1e-6) continue;
      const parentInv = qConj(i > 0 ? worldQ[i - 1] : [0, 0, 0, 1]);
      const delta = qFromUnitVectors(qRotate(parentInv, curVec), qRotate(parentInv, wantVec));
      const cand = unitQ(qMul(delta, localQ[i]));
      localQ[i] = qClampAngle(cand, limitsRad[i]);
    }
  }

  const finalState = evalFK();
  const gap = vDist(finalState.tip, target);
  const reached = gap <= TOUCH_GAP;
  const hitLimit = localQ.some((q, i) => qAngleRad(q) >= limitsRad[i] - 1e-3);
  const bound = [];
  if (!reached) {
    if (hitLimit) bound.push('joint-limit');
    if (vDist(origin, target) > totalLen + TOUCH_GAP || !hitLimit) bound.push('reach');
  }

  return {
    ok: true,
    mode: 'ik',
    floating: false,
    stretched: 1.0,
    tip: finalState.tip,
    gap: Math.round(gap * 10000) / 10000,
    reached,
    bound,
    shoulder: origin,
    joints: joints.map((j, i) => ({
      name: j.name,
      q: i < N - 1 ? localQ[i] : [0, 0, 0, 1],
      worldQ: finalState.worldQ[i],
      worldPos: finalState.pos[i],
    })),
  };
}

/** A floating chain as shared/reach-meet.js takes a limb, from its nodes' world positions (anchor first), or null for a
 *  chain that can't go to a place: one that aims, or whose nodes aren't all there. */
export function floatingLimb(chain, points) {
  if (chain.mode === 'aim' || chain.stretch !== 'free' || !points?.every(Boolean)) return null;
  return { root: points[0], tip: points[points.length - 1], length: Math.min(MAX_REACH_EXTEND_M, chain.maxExtendM ?? DEFAULT_FREE_EXTEND_M) };
}

/** Dispatch one tagged chain (`bodyTags.chains[name]`) to either `solveAimChain` or `solvePositionIK`. */
export function solveTaggedChain(chain, joints, target, { targetNormal = null, tipOffset = null, start = null } = {}) {
  if (!chain || !Array.isArray(joints) || !joints.length) {
    return { ok: false, why: 'chain has no resolvable joints on this body' };
  }
  if (chain.mode === 'aim') {
    return solveAimChain({
      joints,
      target,
      weights: chain.weights,
      maxBendDeg: chain.limits?.maxBendDeg,
      tipOffset,
    });
  }
  return solvePositionIK({
    joints,
    target,
    stretch: chain.stretch,
    maxExtendM: chain.maxExtendM ?? null,
    floating: chain.floating === true,
    maxBendDeg: chain.limits?.maxBendDeg,
    contactNormal: chain.contact?.normal ?? [0, 0, 1],
    contactForward: chain.contact?.forward ?? [0, 1, 0],
    targetNormal,
    start,
  });
}
