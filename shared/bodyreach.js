// bodyreach — Unified Non-Humanoid Reach & Gaze Solver (#14, docs/design/NON-HUMANOID-BODY-CONTRACT.md §3.3 & §4).
//
// Two creator-selected reach primitives sharing one pure math core across browser and headless MCPL:
//  1. `mode: "aim"` (Multi-Aim FK): rotates each joint in the chain toward pointing its tip at the target with
//     weighted falloff (`weights`) and per-joint angular clamps (`maxBendDeg`). Never stretches bones (covers
//     heads, beaks, antennas, tails, ears, eyes; unifies `gaze` via `solveGazeAim`).
//  2. `mode: "ik"` (Position IK + optional creator-declared stretch):
//     - Floating / unskinned chains (`floating: true` or `stretch: "free"`): translates/orients the effector
//       within the hard `maxExtendM` cap (`<= MAX_REACH_EXTEND_M`), never booping across the map.
//     - Articulated N-node chains (`stretch: 1.0` default, or creator-declared factor `> 1.0`): FABRIK with
//       exact rest lengths (`stretch === 1.0`) or bounded creator stretch (`stretch > 1.0`), per-joint angular
//       clamps, and contact-frame tip alignment.

import { DEFAULT_FREE_EXTEND_M, MAX_REACH_EXTEND_M, normalizeAimWeights, normalizeBendLimits } from './bodytags.js';
import { TOUCH_GAP } from './reachwire.js';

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

export function qNormalize(q) {
  const l = Math.hypot(q[0], q[1], q[2], q[3]);
  return l > 1e-9 ? [q[0] / l, q[1] / l, q[2] / l, q[3] / l] : [0, 0, 0, 1];
}

export function qMul(a, b) {
  const [ax, ay, az, aw] = a, [bx, by, bz, bw] = b;
  return [
    aw * bx + ax * bw + ay * bz - az * by,
    aw * by - ax * bz + ay * bw + az * bx,
    aw * bz + ax * by - ay * bx + az * bw,
    aw * bw - ax * bx - ay * by - az * bz,
  ];
}

export function qConj(q) {
  return [-q[0], -q[1], -q[2], q[3]];
}

export function qApply(q, v) {
  const [qx, qy, qz, qw] = q, [vx, vy, vz] = v;
  const cx = qy * vz - qz * vy, cy = qz * vx - qx * vz, cz = qx * vy - qy * vx;
  const dx = qy * cz - qz * cy, dy = qz * cx - qx * cz, dz = qx * cy - qy * cx;
  return [vx + 2 * (qw * cx + dx), vy + 2 * (qw * cy + dy), vz + 2 * (qw * cz + dz)];
}

export function qFromAxisAngle(axis, rad) {
  const a = vNorm(axis, [0, 1, 0]);
  const s = Math.sin(rad * 0.5);
  return qNormalize([a[0] * s, a[1] * s, a[2] * s, Math.cos(rad * 0.5)]);
}

export function qFromUnitVectors(from, to) {
  const f = vNorm(from, [0, 1, 0]), t = vNorm(to, [0, 1, 0]);
  const d = Math.max(-1, Math.min(1, vDot(f, t)));
  if (d > 1 - 1e-7) return [0, 0, 0, 1];
  if (d < -1 + 1e-7) {
    // 180° flip around any perpendicular axis
    const perp = Math.abs(f[0]) < 0.8 ? vCross(f, [1, 0, 0]) : vCross(f, [0, 1, 0]);
    return qFromAxisAngle(perp, Math.PI);
  }
  const c = vCross(f, t);
  return qNormalize([c[0], c[1], c[2], 1 + d]);
}

export function qAngleRad(q) {
  const n = qNormalize(q);
  const w = Math.min(1, Math.abs(n[3]));
  return 2 * Math.acos(w);
}

/** Clamp a rotation quaternion's angular magnitude from identity to `maxRad`. */
export function qClampAngle(q, maxRad) {
  const n = qNormalize(q);
  const wSign = n[3] < 0 ? -1 : 1;
  const qPos = [n[0] * wSign, n[1] * wSign, n[2] * wSign, n[3] * wSign];
  const ang = 2 * Math.acos(Math.min(1, qPos[3]));
  if (ang <= maxRad + 1e-7 || ang < 1e-9) return qPos;
  const s = Math.sin(ang * 0.5);
  const axis = s > 1e-9 ? [qPos[0] / s, qPos[1] / s, qPos[2] / s] : [0, 1, 0];
  return qFromAxisAngle(axis, maxRad);
}

/** Scale a rotation quaternion's angle by `t` in `[0, 1]`. */
function qScaleAngle(q, t) {
  const n = qNormalize(q);
  const wSign = n[3] < 0 ? -1 : 1;
  const qPos = [n[0] * wSign, n[1] * wSign, n[2] * wSign, n[3] * wSign];
  const ang = 2 * Math.acos(Math.min(1, qPos[3]));
  if (ang < 1e-9 || t <= 0) return [0, 0, 0, 1];
  const s = Math.sin(ang * 0.5);
  const axis = s > 1e-9 ? [qPos[0] / s, qPos[1] / s, qPos[2] / s] : [0, 1, 0];
  return qFromAxisAngle(axis, ang * t);
}

function qFromMatrix3(m) {
  // m = [m00,m01,m02, m10,m11,m12, m20,m21,m22] (row-major 3x3 proper rotation)
  const tr = m[0] + m[4] + m[8];
  let x, y, z, w;
  if (tr > 0) {
    const s = Math.sqrt(tr + 1.0) * 2;
    w = 0.25 * s;
    x = (m[7] - m[5]) / s;
    y = (m[2] - m[6]) / s;
    z = (m[3] - m[1]) / s;
  } else if (m[0] > m[4] && m[0] > m[8]) {
    const s = Math.sqrt(1.0 + m[0] - m[4] - m[8]) * 2;
    w = (m[7] - m[5]) / s;
    x = 0.25 * s;
    y = (m[1] + m[3]) / s;
    z = (m[2] + m[6]) / s;
  } else if (m[4] > m[8]) {
    const s = Math.sqrt(1.0 + m[4] - m[0] - m[8]) * 2;
    w = (m[2] - m[6]) / s;
    x = (m[1] + m[3]) / s;
    y = 0.25 * s;
    z = (m[5] + m[7]) / s;
  } else {
    const s = Math.sqrt(1.0 + m[8] - m[0] - m[4]) * 2;
    w = (m[3] - m[1]) / s;
    x = (m[2] + m[6]) / s;
    y = (m[5] + m[7]) / s;
    z = 0.25 * s;
  }
  return qNormalize([x, y, z, w]);
}

function orthoFrame(primary, secondary) {
  const a = vNorm(primary, [0, 0, 1]);
  let proj = vSub(secondary, vScale(a, vDot(a, secondary)));
  if (vLen(proj) < 1e-5) {
    const alt = Math.abs(a[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0];
    proj = vSub(alt, vScale(a, vDot(a, alt)));
  }
  const b = vNorm(proj, [0, 1, 0]);
  const c = vCross(a, b);
  return [a, b, c];
}

/** 2-axis orthonormal basis rotation mapping `(srcA, srcB)` -> `(dstA, dstB)` without twist ambiguity. */
function qFromTwoAxes(srcA, srcB, dstA, dstB) {
  const [sa, sb, sc] = orthoFrame(srcA, srcB);
  const [da, db, dc] = orthoFrame(dstA, dstB);
  const m = [
    da[0] * sa[0] + db[0] * sb[0] + dc[0] * sc[0], da[0] * sa[1] + db[0] * sb[1] + dc[0] * sc[1], da[0] * sa[2] + db[0] * sb[2] + dc[0] * sc[2],
    da[1] * sa[0] + db[1] * sb[0] + dc[1] * sc[0], da[1] * sa[1] + db[1] * sb[1] + dc[1] * sc[1], da[1] * sa[2] + db[1] * sb[2] + dc[1] * sc[2],
    da[2] * sa[0] + db[2] * sb[0] + dc[2] * sc[0], da[2] * sa[1] + db[2] * sb[1] + dc[2] * sc[1], da[2] * sa[2] + db[2] * sb[2] + dc[2] * sc[2],
  ];
  return qFromMatrix3(m);
}

/**
 * Weighted Multi-Aim FK solver (`mode: "aim"`).
 * Rotates each joint in `joints[0..N-1]` to aim the chain's tip toward `target` with weighted falloff
 * and strict per-joint angular clamps (`maxBendDeg`). Never changes segment lengths.
 *
 * @param {{
 *   joints: { name: string, pos: number[] }[],
 *   target: number[],
 *   weights?: number[],
 *   maxBendDeg?: number | number[],
 *   tipOffset?: number[],
 *   iterations?: number,
 * }} opts
 */
export function solveAimChain({ joints, target, weights, maxBendDeg, tipOffset, iterations = 6 }) {
  if (!Array.isArray(joints) || !joints.length || !Array.isArray(target) || target.length !== 3 || !target.every(Number.isFinite)) {
    return { ok: false, why: 'invalid aim chain or target' };
  }
  const N = joints.length;
  const w = normalizeAimWeights(weights, N);
  const limitsRad = normalizeBendLimits(maxBendDeg, N).map((d) => d * DEG);

  // Rest local offsets from parent joint to child joint, plus optional tip offset on the final joint
  const restOff = [];
  for (let i = 0; i < N - 1; i++) {
    restOff.push(vSub(joints[i + 1].pos, joints[i].pos));
  }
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
      curQ = qNormalize(qMul(curQ, localQ[i]));
      worldQ.push(curQ);
      const next = vAdd(pos[i], qApply(curQ, restOff[i]));
      pos.push(next);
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
      const parentQ = i > 0 ? worldQ[i - 1] : [0, 0, 0, 1];
      const parentInv = qConj(parentQ);
      // Express both vectors in joint i's parent frame so delta applies cleanly to localQ[i]
      const curLocal = qApply(parentInv, curVec);
      const wantLocal = qApply(parentInv, wantVec);
      const fullDelta = qFromUnitVectors(curLocal, wantLocal);
      const stepWeight = Math.min(1, w[i] * (iter === iterations - 1 ? 1.0 : 0.85));
      const stepDelta = qScaleAngle(fullDelta, stepWeight);
      const cand = qNormalize(qMul(stepDelta, localQ[i]));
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

/**
 * Position IK solver (`mode: "ik"`) with optional creator-declared stretch (`1.0 | <factor> | "free"`).
 *
 * - Floating / unskinned chains (`floating: true` or `stretch === "free"`): translates the tip effector
 *   from anchor `joints[0].pos` toward `target`, strictly capped by `maxExtendM <= MAX_REACH_EXTEND_M`,
 *   and orients the tip honoring `contactNormal` / `targetNormal`.
 * - Articulated N-node chains (`stretch === 1.0` or numeric `> 1.0`): solves world joint positions with
 *   FABRIK (never stretching when `stretch === 1.0`), converts to clamped local rotations, and evaluates
 *   honest final tip position & gap.
 */
export function solvePositionIK({
  joints,
  target,
  stretch = 1.0,
  maxExtendM = null,
  floating = false,
  maxBendDeg = 120,
  restLengths = null,
  contactNormal = [0, 0, 1],
  contactForward = [0, 1, 0],
  targetNormal = null,
  iterations = 8,
}) {
  if (!Array.isArray(joints) || !joints.length || !Array.isArray(target) || target.length !== 3 || !target.every(Number.isFinite)) {
    return { ok: false, why: 'invalid IK chain or target' };
  }
  const N = joints.length;
  const origin = [...joints[0].pos];
  const restTip = [...joints[N - 1].pos];
  const restSpan = Math.max(0.05, vDist(origin, restTip));

  // Case A: Floating / unskinned free-stretch chain (e.g. Rab's floating cloud mittens!)
  // Explicit `stretch: 1.0` opts out of free-stretch detaching even if `floating: true` was passed.
  if (stretch === 'free' || (floating && stretch !== 1.0)) {
    const cap = Math.min(MAX_REACH_EXTEND_M, maxExtendM ?? DEFAULT_FREE_EXTEND_M);
    const v = vSub(target, origin);
    const dist = vLen(v);
    const clamped = dist > cap;
    const solvedTip = clamped ? vAdd(origin, vScale(vNorm(v, [0, 0, 1]), cap)) : [...target];
    const gap = clamped ? dist - cap : 0;
    const reached = gap <= TOUCH_GAP;
    const bound = clamped ? ['reach'] : [];
    // 2-axis orientation:
    // - With a surface normal: palm (`contactNormal`) presses flat onto `-targetNormal`, and fingertips (`contactForward`)
    //   align along the reach vector so the cuff (`-contactForward`) points back toward the cloud anchor!
    // - For an open point (no surface normal): fingertips (`contactForward`) aim outward along the reach vector so the
    //   cuff points back toward the cloud, with palm facing forward cleanly.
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

  // Single-node non-floating effector: never detach — delegate to in-place aim!
  if (N === 1) {
    return solveAimChain({ joints, target, maxBendDeg });
  }

  // Case B: Articulated N-node chain (N >= 2)
  const segCount = N - 1;
  const baseLens = [];
  const restDirs = [];
  for (let i = 0; i < segCount; i++) {
    const d = vSub(joints[i + 1].pos, joints[i].pos);
    const l = (Array.isArray(restLengths) && Number.isFinite(restLengths[i]) && restLengths[i] > 0)
      ? restLengths[i]
      : Math.max(1e-4, vLen(d));
    baseLens.push(l);
    restDirs.push(vNorm(d, [0, -1, 0]));
  }
  const totalRestL = baseLens.reduce((a, b) => a + b, 0);
  const distToTarget = vDist(origin, target);

  // Stretch ONLY if explicitly declared > 1.0 by creator, bounded by maxExtendM and MAX_REACH_EXTEND_M
  let stretchScale = 1.0;
  if (typeof stretch === 'number' && Number.isFinite(stretch) && stretch > 1.0 && distToTarget > totalRestL) {
    stretchScale = Math.min(stretch, distToTarget / Math.max(1e-4, totalRestL));
  }
  const hardCap = Math.min(MAX_REACH_EXTEND_M, maxExtendM ?? MAX_REACH_EXTEND_M);
  if (totalRestL * stretchScale > hardCap && stretchScale > 1.0) {
    stretchScale = Math.max(1.0, hardCap / Math.max(1e-4, totalRestL));
  }
  const effLens = baseLens.map((l) => l * stretchScale);
  const maxL = effLens.reduce((a, b) => a + b, 0);

  // FABRIK solve for world positions P[0..N-1]
  const P = joints.map((j) => [...j.pos]);
  if (distToTarget >= maxL - 1e-5) {
    const dir = vNorm(vSub(target, origin), restDirs[0]);
    P[0] = [...origin];
    for (let i = 0; i < segCount; i++) {
      P[i + 1] = vAdd(P[i], vScale(dir, effLens[i]));
    }
  } else {
    for (let iter = 0; iter < iterations; iter++) {
      // Backward pass (tip -> root)
      P[N - 1] = [...target];
      for (let i = segCount - 1; i >= 0; i--) {
        const dir = vNorm(vSub(P[i], P[i + 1]), vScale(restDirs[i], -1));
        P[i] = vAdd(P[i + 1], vScale(dir, effLens[i]));
      }
      // Forward pass (root -> tip)
      P[0] = [...origin];
      for (let i = 0; i < segCount; i++) {
        const dir = vNorm(vSub(P[i + 1], P[i]), restDirs[i]);
        P[i + 1] = vAdd(P[i], vScale(dir, effLens[i]));
      }
      if (vDist(P[N - 1], target) < 1e-4) break;
    }
  }

  // Convert solved world segment directions to clamped per-joint local rotations + verify honest FK tip
  const limitsRad = normalizeBendLimits(maxBendDeg, N).map((d) => d * DEG);
  const localQ = [];
  const worldQ = [];
  const fkPos = [[...origin]];
  let curWorldQ = [0, 0, 0, 1];
  let curPos = [...origin];
  let clampedAngle = false;
  for (let i = 0; i < segCount; i++) {
    const wantDirWorld = vNorm(vSub(P[i + 1], P[i]), restDirs[i]);
    const wantDirParent = qApply(qConj(curWorldQ), wantDirWorld);
    const rawQ = qFromUnitVectors(restDirs[i], wantDirParent);
    const clampedQ = qClampAngle(rawQ, limitsRad[i]);
    if (qAngleRad(rawQ) > limitsRad[i] + 1e-4) clampedAngle = true;
    localQ.push(clampedQ);
    curWorldQ = qNormalize(qMul(curWorldQ, clampedQ));
    worldQ.push(curWorldQ);
    curPos = vAdd(curPos, qApply(curWorldQ, vScale(restDirs[i], effLens[i])));
    fkPos.push([...curPos]);
  }
  // Tip orientation honoring targetNormal if supplied
  let tipQ = [0, 0, 0, 1];
  if (Array.isArray(targetNormal) && targetNormal.length === 3 && targetNormal.every(Number.isFinite)) {
    const wantWorld = vNorm([-targetNormal[0], -targetNormal[1], -targetNormal[2]], contactNormal);
    const wantLocal = qApply(qConj(curWorldQ), wantWorld);
    tipQ = qClampAngle(qFromUnitVectors(contactNormal, wantLocal), limitsRad[N - 1]);
  }
  localQ.push(tipQ);
  worldQ.push(qNormalize(qMul(curWorldQ, tipQ)));

  const gap = vDist(curPos, target);
  const reached = gap <= TOUCH_GAP;
  const bound = [];
  if (clampedAngle) bound.push('joints');
  if (!reached) bound.push('reach');
  return {
    ok: true,
    mode: 'ik',
    floating: false,
    stretched: Math.round(stretchScale * 1000) / 1000,
    tip: curPos,
    gap: Math.round(gap * 10000) / 10000,
    reached,
    bound,
    shoulder: origin,
    joints: joints.map((j, i) => ({
      name: j.name,
      q: localQ[i],
      worldQ: worldQ[i],
      worldPos: fkPos[i],
      ...(i > 0 && stretchScale > 1.0 ? { localPos: vScale(restDirs[i - 1], effLens[i - 1]) } : {}),
    })),
  };
}

/** Dispatch one tagged chain (`bodyTags.chains[name]`) to either `solveAimChain` or `solvePositionIK`. */
export function solveTaggedChain(chain, joints, target, { targetNormal = null, tipOffset = null } = {}) {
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
    restLengths: chain.restLengths ?? null,
    contactNormal: chain.contact?.normal ?? [0, 0, 1],
    contactForward: chain.contact?.forward ?? [0, 1, 0],
    targetNormal,
  });
}

/** Clamped gaze aim (the shortest aim chain: yaw + pitch clamped to anatomical bounds). */
export function solveGazeAim({ origin, target, maxYawDeg = 60, maxPitchDeg = 40 }) {
  if (!Array.isArray(origin) || !Array.isArray(target) || origin.length !== 3 || target.length !== 3) {
    return { ok: false, q: [0, 0, 0, 1], yawDeg: 0, pitchDeg: 0, clamped: false };
  }
  const d = vSub(target, origin);
  const horiz = Math.hypot(d[0], d[2]);
  if (horiz < 1e-6 && Math.abs(d[1]) < 1e-6) {
    return { ok: true, q: [0, 0, 0, 1], yawDeg: 0, pitchDeg: 0, clamped: false };
  }
  // Body local forward is +Z, right is -X (left-handed screen) / +X (right-handed Y-up yaw=atan2(x, z))
  const rawYaw = Math.atan2(d[0], d[2]) / DEG;
  const rawPitch = Math.atan2(d[1], Math.max(1e-6, horiz)) / DEG;
  const yawDeg = Math.max(-maxYawDeg, Math.min(maxYawDeg, rawYaw));
  const pitchDeg = Math.max(-maxPitchDeg, Math.min(maxPitchDeg, rawPitch));
  const clamped = Math.abs(yawDeg - rawYaw) > 1e-3 || Math.abs(pitchDeg - rawPitch) > 1e-3;
  const qYaw = qFromAxisAngle([0, 1, 0], yawDeg * DEG);
  const qPitch = qFromAxisAngle([1, 0, 0], -pitchDeg * DEG);
  return { ok: true, q: qNormalize(qMul(qYaw, qPitch)), yawDeg, pitchDeg, clamped };
}
