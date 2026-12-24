// distanceguard — pure client-side viewer distance guard (#559, modeled on VRChat's Personal Space).
// One on/off viewer setting persisted in localStorage. Zero wire traffic, zero mutations to anyone else's pose:
// when enabled, any remote avatar (headset, agent, or desktop) whose body, head, or `pose.xr` hand enters
// DISTANCE_GUARD_M (1.0 m) of the viewer's head is hidden on the viewer's screen only, leaving its nameplate
// and a small ghost-diamond marker visible.
import { clampBodyScale } from '../../../shared/presence-wire.js';
import { qNorm, qFromYaw, qRotate } from '../../../shared/rot.js';

export const DISTANCE_GUARD_KEY = 'ew-distance-guard';
/** Fixed guard radius in world metres, measured from the viewer's head (separate from #524's 0.35 m reach margin). */
export const DISTANCE_GUARD_M = 1.0;
const FALLBACK_HEAD_Y = 1.5;

export const DISTANCE_GUARD_WORDS = {
  label: 'Distance guard',
  tip: "Hide avatars on your screen when their body, head, or VR hands come within 1 m of your head. Their nameplate and a small marker stay visible; nobody else's pose or view changes.",
};

const lsGet = (k) => { try { return localStorage.getItem(k); } catch { return null; } };
const lsSet = (k, v) => { try { localStorage.setItem(k, v); } catch { /* private mode / headless */ } };

const fin3 = (p) => Array.isArray(p) && p.length === 3 && p.every((n) => typeof n === 'number' && Number.isFinite(n));

let enabled = lsGet(DISTANCE_GUARD_KEY) === '1';
const listeners = new Set();

/** Whether the viewer's local distance guard is currently enabled. */
export const distanceGuard = () => enabled;

/** Toggle the viewer's local distance guard (persisted to localStorage; no wire messages). */
export function setDistanceGuard(on) {
  const next = !!on;
  if (next === enabled) return false;
  enabled = next;
  lsSet(DISTANCE_GUARD_KEY, enabled ? '1' : '0');
  for (const fn of listeners) fn(enabled);
  return true;
}

export function onDistanceGuardChange(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

function localToWorld(body, local) {
  const p = body?.pos;
  if (!fin3(p) || !fin3(local)) return null;
  const q = qNorm(body.q) ?? qFromYaw(Number.isFinite(body.yaw) ? body.yaw : 0);
  const rot = qRotate(q, local);
  return [p[0] + rot[0], p[1] + rot[1], p[2] + rot[2]];
}

function distSqPoint(a, b) {
  const dx = a[0] - b[0], dy = a[1] - b[1], dz = a[2] - b[2];
  return dx * dx + dy * dy + dz * dz;
}

function distSqSegment(p, a, b) {
  const abx = b[0] - a[0], aby = b[1] - a[1], abz = b[2] - a[2];
  const lenSq = abx * abx + aby * aby + abz * abz;
  const t = lenSq > 1e-12 ? Math.max(0, Math.min(1, ((p[0] - a[0]) * abx + (p[1] - a[1]) * aby + (p[2] - a[2]) * abz) / lenSq)) : 0;
  const ex = p[0] - (a[0] + abx * t), ey = p[1] - (a[1] + aby * t), ez = p[2] - (a[2] + abz * t);
  return ex * ex + ey * ey + ez * ez;
}

/** True when any of `remote`'s body axis (root→head), head, or `xr` hands comes within `DISTANCE_GUARD_M` (1.0 m)
 *  of `viewer`'s head. Covers headsets, agents, and desktop bodies identically. */
export function intrudesDistanceGuard(viewer, remote, radiusM = DISTANCE_GUARD_M) {
  if (!viewer || !fin3(remote?.pos)) return false;
  const vHead = fin3(viewer.head)
    ? viewer.head
    : (fin3(viewer.pos) ? localToWorld(viewer, [0, FALLBACK_HEAD_Y * clampBodyScale(viewer.scale), 0]) : null);
  if (!vHead) return false;
  const r = typeof radiusM === 'number' && Number.isFinite(radiusM) && radiusM > 0 ? radiusM : DISTANCE_GUARD_M;
  const r2 = r * r;
  const rScale = clampBodyScale(remote.scale);
  const rHead = fin3(remote.head) ? remote.head : localToWorld(remote, [0, FALLBACK_HEAD_Y * rScale, 0]);

  if (rHead) {
    if (distSqSegment(vHead, remote.pos, rHead) <= r2) return true;
  } else if (distSqPoint(vHead, remote.pos) <= r2) {
    return true;
  }

  const xr = remote.xr;
  if (xr && typeof xr === 'object') {
    for (const k of ['l', 'r']) {
      const g = xr[k];
      if (Array.isArray(g) && g.length >= 3) {
        const pt = localToWorld(remote, [g[0], g[1], g[2]]);
        if (pt && distSqPoint(vHead, pt) <= r2) return true;
      }
    }
  }
  return false;
}
