// The headset-off check: a granted session with no viewer pose for ≥10 s AND ≥N presenting frames means no headset.
// Counted in frames as well as time because Chrome on Windows runs 3-4 frames a second before the first pose.
// test/client/xr-headset-entry-test.mjs drives it; xr.js ticks it once per presenting frame (updateXR).
export const POSE_WAIT_MS = 10000, POSE_WAIT_FRAMES = 60;

/** ?posewait=N (frames; 0 never leaves), or the default for anything that isn't a whole number ≥ 0. */
export function poseWaitFrames(v) {
  const n = v == null || v === '' ? NaN : Number(v);
  return Number.isInteger(n) && n >= 0 ? n : POSE_WAIT_FRAMES;
}

/** tick(posed, now) per presenting frame → 'posed' once a pose came, 'leave' once (the verdict), else 'wait'. */
export function makePoseWatch({ t0, frames = POSE_WAIT_FRAMES, ms = POSE_WAIT_MS }) {
  let seen = 0, state = 'wait';
  return {
    t0, get frames() { return seen; },
    tick(posed, now) {
      if (state !== 'wait') return state === 'posed' ? 'posed' : 'done';
      if (posed) { state = 'posed'; return 'posed'; }
      seen++;
      if (frames === 0 || seen < frames || now - t0 < ms) return 'wait';
      state = 'left'; return 'leave';
    },
  };
}
