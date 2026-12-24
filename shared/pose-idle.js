/** Idle pose suppression shared by browser (`client/lib/net.js`) and `/mcpl` (`mcpl/agent.ts`).
 *
 *  Suppresses repeated 15 Hz / 10 Hz `pose` frames when motionless and unchanged within `POSE_EPS`, while sending
 *  immediately on any change, one-shot `anim` (plus its clearing frame), active `reach`, or `POSE_KEEPALIVE_MS`.
 *  Liveness is tracked independently by `server/server.ts` (`PRESENCE_STALL_MS` ping/pong) and late-join visibility
 *  by `buildSnapshot` (`settledPose(o.lastPose)`). */

export const POSE_EPS = 0.001;
export const POSE_KEEPALIVE_MS = 5_000;

function near(a, b, eps = POSE_EPS) {
  if (a === b) return true;
  if (typeof a === 'number' && typeof b === 'number') return Math.abs(a - b) <= eps;
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a)) return a.length === b.length && a.every((v, i) => near(v, b[i], eps));
  for (const k of Object.keys(a)) if (a[k] !== undefined && !near(a[k], b[k], eps)) return false;
  for (const k of Object.keys(b)) if (b[k] !== undefined && a[k] === undefined) return false;
  return true;
}

const hasReach = (p) => !!(p?.reach && typeof p.reach === 'object' && Object.keys(p.reach).length > 0);

/** True when `next` is equivalent to `prev` within `POSE_EPS` (ignoring `t`, `seq`, and free-running `clipTime`). */
export function posesEquivalent(prev, next) {
  if (prev === next) return true;
  if (!prev || !next || typeof prev !== 'object' || typeof next !== 'object') return false;
  if (prev.anim != null || next.anim != null) return false;
  if (hasReach(prev) || hasReach(next)) return false;
  const freeClip = typeof prev.clipRate === 'number' && prev.clipRate !== 0
    && prev.clipRate === next.clipRate && prev.clipTimeSlot === next.clipTimeSlot;
  const skip = (k) => k === 't' || k === 'seq' || (k === 'clipTime' && freeClip);
  for (const k of Object.keys(prev)) if (!skip(k) && prev[k] !== undefined && !near(prev[k], next[k])) return false;
  for (const k of Object.keys(next)) if (!skip(k) && next[k] !== undefined && prev[k] === undefined) return false;
  return true;
}

export function createPoseIdleGate({ keepaliveMs = POSE_KEEPALIVE_MS } = {}) {
  let lastPose = null;
  let lastSentAt = -Infinity;
  return {
    shouldSend(pose, now, { force = false } = {}) {
      if (!pose || typeof pose !== 'object') return false;
      const t = Number.isFinite(now) ? now : Date.now();
      const send = force || lastPose === null || pose.anim != null
        || (keepaliveMs > 0 && t - lastSentAt >= keepaliveMs)
        || !posesEquivalent(lastPose, pose);
      if (send) { lastPose = structuredClone(pose); lastSentAt = t; }
      return send;
    },
    noteSent(pose, now) {
      if (!pose || typeof pose !== 'object') return;
      lastPose = structuredClone(pose);
      lastSentAt = Number.isFinite(now) ? now : Date.now();
    },
    reset() { lastPose = null; lastSentAt = -Infinity; },
  };
}
