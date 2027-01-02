// mouse-cam — pure framing and raycast-floor helpers for Mouse cam (pointer lock).

export const DEFAULT_HALF_WIDTH = 0.35;
export const MIN_HALF_WIDTH = 0.25;
export const MAX_HALF_WIDTH = 2.5;
export const ORBIT_SHOULDER_SLOPE = 0.16;
export const ORBIT_SHOULDER_MAX = 0.62;
export const MOUSE_CAM_WIDTH_GAIN = 1.15;
export const MOUSE_CAM_DIST_SLOPE = 0.14;
export const MOUSE_CAM_CLOSE_MIN = 0.4;
export const MOUSE_CAM_CLOSE_SPAN = 0.8;
export const MOUSE_CAM_BLEND_TAU = 0.14;
export const RAY_BODY_MARGIN = 0.15;

const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);

export function createWidthCache() {
  return { me: null, scene: null, scale: 1, halfWidth: DEFAULT_HALF_WIDTH, measured: false };
}

export function measureAvatarHalfWidth(me, cache = null, box = null) {
  if (!me) return DEFAULT_HALF_WIDTH;
  const scale = Number.isFinite(me.userScale) && me.userScale > 0 ? me.userScale : 1;
  const scene = me.vrm?.scene ?? null;
  if (cache && cache.measured && cache.me === me && cache.scene === scene && cache.scale === scale) {
    return cache.halfWidth;
  }
  let measured = false;
  let hw = null;
  if (scene && typeof me.visualBounds === 'function' && box) {
    try {
      const b = me.visualBounds(box);
      if (b && Number.isFinite(b.min?.x) && Number.isFinite(b.max?.x) && Number.isFinite(b.min?.z) && Number.isFinite(b.max?.z)) {
        const raw = Math.max(b.max.x - b.min.x, b.max.z - b.min.z) * 0.5;
        if (Number.isFinite(raw) && raw > 0.05) {
          hw = clamp(raw, MIN_HALF_WIDTH, MAX_HALF_WIDTH);
          measured = true;
        }
      }
    } catch { }
  }
  if (hw === null) {
    const base = typeof me.bodyHalfWidth === 'function' ? me.bodyHalfWidth() : NaN;
    const raw = (Number.isFinite(base) && base > 0 ? base : DEFAULT_HALF_WIDTH) * scale;
    hw = clamp(raw, MIN_HALF_WIDTH, MAX_HALF_WIDTH);
  }
  if (cache) {
    cache.me = me;
    cache.scene = scene;
    cache.scale = scale;
    cache.halfWidth = hw;
    cache.measured = measured;
  }
  return hw;
}

export function orbitShoulderOffset(camDist) {
  return Number.isFinite(camDist) ? clamp(camDist * ORBIT_SHOULDER_SLOPE, 0, ORBIT_SHOULDER_MAX) : 0;
}

export function mouseCamShoulderOffset(camDist, halfWidth = DEFAULT_HALF_WIDTH) {
  if (!Number.isFinite(camDist) || camDist <= MOUSE_CAM_CLOSE_MIN) return 0;
  const hw = clamp(Number.isFinite(halfWidth) ? halfWidth : DEFAULT_HALF_WIDTH, MIN_HALF_WIDTH, MAX_HALF_WIDTH);
  const closeFade = clamp((camDist - MOUSE_CAM_CLOSE_MIN) / MOUSE_CAM_CLOSE_SPAN, 0, 1);
  return (hw * MOUSE_CAM_WIDTH_GAIN + camDist * MOUSE_CAM_DIST_SLOPE) * closeFade;
}

export function stepMouseCamBlend(current, active, dt, tau = MOUSE_CAM_BLEND_TAU) {
  const cur = Number.isFinite(current) ? clamp(current, 0, 1) : 0;
  const target = active ? 1 : 0;
  if (!Number.isFinite(dt) || dt <= 0) return cur;
  const next = target + (cur - target) * Math.exp(-dt / tau);
  return Math.abs(next - target) < 1e-4 ? target : clamp(next, 0, 1);
}

export function cameraShoulderFrame({ camDist, halfWidth = DEFAULT_HALF_WIDTH, blend = 0 }) {
  const b = Number.isFinite(blend) ? clamp(blend, 0, 1) : 0;
  const orbit = orbitShoulderOffset(camDist);
  const mouse = mouseCamShoulderOffset(camDist, halfWidth);
  return {
    offset: orbit + (mouse - orbit) * b,
    lookFraction: 0.5 + 0.5 * b,
  };
}

/** Minimum hit distance along a camera aim ray under pointer lock (rejects camera-to-body occluders
 *  behind the body's horizontal XZ plane without clipping first-person or steep downward aims). */
export function minAimRayDistance(camPos, rayDir, bodyPos, { locked = false, near = 0.15, margin = RAY_BODY_MARGIN } = {}) {
  if (!locked || !camPos || !rayDir || !bodyPos) return near;
  const dx = bodyPos.x - camPos.x;
  const dz = bodyPos.z - camPos.z;
  const horizDist = Math.hypot(dx, dz);
  if (!Number.isFinite(horizDist) || horizDist <= Math.max(margin, 0.35)) return near;
  const h = Math.hypot(rayDir.x, rayDir.z);
  if (!Number.isFinite(h) || h <= 0.05) return near;
  const fwd = (dx * rayDir.x + dz * rayDir.z) / h;
  if (!Number.isFinite(fwd) || fwd <= margin) return near;
  return Math.max(near, (fwd - margin) / h);
}
