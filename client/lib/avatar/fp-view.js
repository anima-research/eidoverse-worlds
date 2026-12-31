export const FP_FORWARD = 0.16;
export const FP_EYE_LIFT = 0.06;
export const FP_GAZE_AHEAD = 8;
export const FP_GAZE_DROP = 0.6;

export const FP_BOUNDS_EYE = 0.85;

/** Resolve world-space first-person eye from live `head` bone `[x,y,z]` or mesh `bounds` `{ min, max }`.
 *  Returns `{ eye: [x,y,z], mode: "head"|"bounds" }`; throws if neither anchor is valid. */
export function resolveFirstPersonAnchor({ head, bounds, name = "this body" } = {}) {
  if (head && head.length === 3 && head.every(Number.isFinite)) {
    return { eye: [head[0], head[1] + FP_EYE_LIFT, head[2]], mode: "head" };
  }
  if (bounds && bounds.min?.every(Number.isFinite) && bounds.max?.every(Number.isFinite)
    && bounds.max[1] > bounds.min[1]) {
    const h = bounds.max[1] - bounds.min[1];
    return {
      eye: [
        (bounds.min[0] + bounds.max[0]) / 2,
        bounds.min[1] + h * FP_BOUNDS_EYE,
        (bounds.min[2] + bounds.max[2]) / 2,
      ],
      mode: "bounds",
    };
  }
  throw new Error(
    `${name}: rig has no head bone and no measurable mesh bounds — first-person view unsupported for this avatar`);
}

/** `composeFirstPerson` hides own visual root strictly around synchronous `render()` (rejecting Promises) and restores
 *  visibility in `finally` so a throw never leaves the body invisible to other viewers. */
/** Pose `camera` to the first-person eye and gaze without drawing (so draw-on-demand preparation compiles the shot's own frustum). */
export function poseFirstPersonCamera(camera, { yaw, pitch, head, bounds, name }) {
  const { eye } = resolveFirstPersonAnchor({ head, bounds, name });
  const fx = Math.sin(yaw), fz = Math.cos(yaw);
  const ex = eye[0] + fx * FP_FORWARD, ey = eye[1], ez = eye[2] + fz * FP_FORWARD;
  camera.position.set(ex, ey, ez);
  if (Number.isFinite(pitch)) {
    const r = pitch * Math.PI / 180, flat = Math.cos(r) * FP_GAZE_AHEAD;
    camera.lookAt(ex + fx * flat, ey + Math.sin(r) * FP_GAZE_AHEAD, ez + fz * flat);
  } else camera.lookAt(ex + fx * FP_GAZE_AHEAD, ey - FP_GAZE_DROP, ez + fz * FP_GAZE_AHEAD);
  camera.updateMatrixWorld?.();
}

export function composeFirstPerson({ camera, yaw, pitch, head, bounds, name, setOwnVisible, render }) {
  poseFirstPersonCamera(camera, { yaw, pitch, head, bounds, name });
  setOwnVisible(false);
  try {
    const frame = render();
    if (frame && typeof frame.then === 'function') {
      throw new Error(`${name ?? 'this body'}: async first-person render unsupported — exclusion is synchronous`);
    }
    return frame;
  } finally {
    setOwnVisible(true);
  }
}
