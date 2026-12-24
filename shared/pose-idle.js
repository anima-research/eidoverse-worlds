/** Idle pose suppression shared by browser (`client/lib/net.js`) and `/mcpl` (`mcpl/agent.ts`).
 *
 *  When a body is completely motionless and no discrete presence/posture/seat/reach/XR/voice field has changed,
 *  suppress repeated 15 Hz / 10 Hz `pose` frames. Any state change or one-shot `anim` sends immediately; a low-rate
 *  keepalive (`POSE_KEEPALIVE_MS`) keeps recordings, remote clip phase, and any external consumer fresh while cutting
 *  idle pose traffic by ~98.7% (15.15 Hz -> 0.2 Hz).
 *
 *  Liveness is already guaranteed independently by `server/server.ts` (`PRESENCE_STALL_MS` ping/pong) and late-join
 *  visibility by `buildSnapshot` (`settledPose(o.lastPose)`). */

export const POSE_POS_EPS = 0.001;        // 1 mm root position deadband
export const POSE_ANGLE_EPS = 0.003;      // ~0.17° yaw/pitch deadband
export const POSE_SPEED_EPS = 0.01;       // 1 cm/s speed deadband (0 <-> non-zero always sends)
export const POSE_QUAT_DOT_EPS = 2e-6;    // ~0.004 rad (~0.23°) unit quaternion deadband
export const POSE_XR_POS_EPS = 0.002;     // 2 mm XR hand grip position deadband
export const POSE_XR_CURL_EPS = 0.01;     // 1% XR finger curl deadband
export const POSE_BONE_EPS = 0.001;       // held bone pose numeric deadband
export const POSE_KEEPALIVE_MS = 5_000;   // 0.2 Hz idle heartbeat (0 disables)

const TWO_PI = Math.PI * 2;

function angleDiff(a, b) {
  let d = (b - a) % TWO_PI;
  if (d > Math.PI) d -= TWO_PI;
  if (d < -Math.PI) d += TWO_PI;
  return Math.abs(d);
}

function vec3Within(a, b, eps) {
  if (!Array.isArray(a) || !Array.isArray(b) || a.length !== 3 || b.length !== 3) return false;
  const dx = a[0] - b[0], dy = a[1] - b[1], dz = a[2] - b[2];
  return dx * dx + dy * dy + dz * dz <= eps * eps;
}

function quatWithin(a, b, dotEps) {
  if (!Array.isArray(a) || !Array.isArray(b) || a.length !== 4 || b.length !== 4) return false;
  const na = Math.hypot(a[0], a[1], a[2], a[3]);
  const nb = Math.hypot(b[0], b[1], b[2], b[3]);
  if (na === 0 || nb === 0) return na === nb;
  const dot = Math.abs(a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3]) / (na * nb);
  return 1 - dot <= dotEps;
}

function gripWithin(a, b) {
  if (a === b) return true;
  if (!Array.isArray(a) || !Array.isArray(b) || a.length !== 7 || b.length !== 7) return false;
  const dx = a[0] - b[0], dy = a[1] - b[1], dz = a[2] - b[2];
  if (dx * dx + dy * dy + dz * dz > POSE_XR_POS_EPS * POSE_XR_POS_EPS) return false;
  const na = Math.hypot(a[3], a[4], a[5], a[6]);
  const nb = Math.hypot(b[3], b[4], b[5], b[6]);
  if (na === 0 || nb === 0) return na === nb;
  const dot = Math.abs(a[3] * b[3] + a[4] * b[4] + a[5] * b[5] + a[6] * b[6]) / (na * nb);
  return 1 - dot <= POSE_QUAT_DOT_EPS;
}

function xrEquivalent(a, b) {
  if (a === b) return true;
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return false;
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  for (const k of keys) {
    const va = a[k], vb = b[k];
    if (va === undefined && vb === undefined) continue;
    if (k === 'h') {
      if (!quatWithin(va, vb, POSE_QUAT_DOT_EPS)) return false;
    } else if (k === 'l' || k === 'r') {
      if (!gripWithin(va, vb)) return false;
    } else if (k === 'c') {
      if (!deepEqual(va, vb, POSE_XR_CURL_EPS)) return false;
    } else if (!deepEqual(va, vb, 0)) {
      return false;
    }
  }
  return true;
}

function deepEqual(a, b, numEps) {
  if (a === b) return true;
  if (typeof a === 'number' && typeof b === 'number') {
    if (Number.isNaN(a) && Number.isNaN(b)) return true;
    return numEps > 0 ? Math.abs(a - b) <= numEps : false;
  }
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a)) {
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) {
      if (!deepEqual(a[i], b[i], numEps)) return false;
    }
    return true;
  }
  const ka = Object.keys(a), kb = Object.keys(b);
  const seen = new Set();
  for (const k of ka) {
    seen.add(k);
    if (a[k] === undefined && b[k] === undefined) continue;
    if (!deepEqual(a[k], b[k], numEps)) return false;
  }
  for (const k of kb) {
    if (seen.has(k)) continue;
    if (b[k] !== undefined) return false;
  }
  return true;
}

/** True when `next` represents the same body state as `prev` within deadbands (ignoring per-packet `t`/`seq` and
 *  free-running `clipTime` when `clipRate !== 0` on the same `clipTimeSlot`). Any one-shot `anim` (or its clearing
 *  frame right after) always returns false so remotes never miss or double-suppress a one-shot animation. */
export function posesEquivalent(prev, next) {
  if (prev === next) return true;
  if (!prev || !next || typeof prev !== 'object' || typeof next !== 'object') return false;
  if (next.anim != null || prev.anim != null) return false;

  const freeRunningClip = typeof prev.clipRate === 'number' && prev.clipRate !== 0
    && prev.clipRate === next.clipRate
    && prev.clipTimeSlot === next.clipTimeSlot;

  const keys = new Set([...Object.keys(prev), ...Object.keys(next)]);
  for (const k of keys) {
    if (k === 't' || k === 'seq') continue;
    if (k === 'clipTime' && freeRunningClip) continue;
    const va = prev[k], vb = next[k];
    if (va === undefined && vb === undefined) continue;
    switch (k) {
      case 'p':
        if (!vec3Within(va, vb, POSE_POS_EPS)) return false;
        break;
      case 'yaw':
        if (typeof va !== 'number' || typeof vb !== 'number' || angleDiff(va, vb) > POSE_ANGLE_EPS) return false;
        break;
      case 'pitch':
        if (typeof va !== 'number' || typeof vb !== 'number' || Math.abs(va - vb) > POSE_ANGLE_EPS) return false;
        break;
      case 'speed':
        if (typeof va !== 'number' || typeof vb !== 'number' || (va === 0) !== (vb === 0) || Math.abs(va - vb) > POSE_SPEED_EPS) return false;
        break;
      case 'floor':
        if (typeof va !== 'number' || typeof vb !== 'number' || Math.abs(va - vb) > POSE_POS_EPS) return false;
        break;
      case 'clipTime':
        if (typeof va !== 'number' || typeof vb !== 'number' || Math.abs(va - vb) > 1e-3) return false;
        break;
      case 'q':
        if (!quatWithin(va, vb, POSE_QUAT_DOT_EPS)) return false;
        break;
      case 'xr':
        if (!xrEquivalent(va, vb)) return false;
        break;
      case 'pose':
        if (!deepEqual(va, vb, POSE_BONE_EPS)) return false;
        break;
      default:
        if (!deepEqual(va, vb, 0)) return false;
        break;
    }
  }
  return true;
}

function clonePose(pose) {
  return structuredClone(pose);
}

/** Stateful idle-pose gate for one sender. Call `shouldSend(pose, now)` before sending; call `reset()` on disconnect,
 *  reconnect, or world switch so the first pose after arrival always goes out immediately. */
export function createPoseIdleGate({ keepaliveMs = POSE_KEEPALIVE_MS } = {}) {
  let lastPose = null;
  let lastSentAt = -Infinity;

  return {
    shouldSend(pose, now, { force = false } = {}) {
      if (!pose || typeof pose !== 'object') return false;
      const t = Number.isFinite(now) ? now : Date.now();
      const send = force
        || lastPose === null
        || pose.anim != null
        || (keepaliveMs > 0 && t - lastSentAt >= keepaliveMs)
        || !posesEquivalent(lastPose, pose);
      if (send) {
        lastPose = clonePose(pose);
        lastSentAt = t;
      }
      return send;
    },
    noteSent(pose, now) {
      if (!pose || typeof pose !== 'object') return;
      lastPose = clonePose(pose);
      lastSentAt = Number.isFinite(now) ? now : Date.now();
    },
    reset() {
      lastPose = null;
      lastSentAt = -Infinity;
    },
  };
}
