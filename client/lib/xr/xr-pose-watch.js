// The headset-off check: no viewer pose for ≥10 s AND ≥N presenting frames means no headset. Frames as well as time,
// so a slow first few frames never read as a missing headset; a wall-clock backstop for a session whose frames stop
// altogether (≥25 s, none for 10 s; a check that itself ran late, a pinned main thread, waits a round).
// test/client/xr-headset-entry-test.mjs drives it; xr.js arms it per entry and
// ticks it per presenting frame (updateXR).
export const POSE_WAIT_MS = 10000, POSE_WAIT_FRAMES = 60, BACKSTOP_MS = 25000, BACKSTOP_EVERY_MS = 5000;

/** ?posewait=N (frames; 0 never leaves), or the default for anything that isn't a whole number ≥ 0. */
export function poseWaitFrames(v) {
  const n = v == null || v === '' ? NaN : Number(v);
  return Number.isInteger(n) && n >= 0 ? n : POSE_WAIT_FRAMES;
}

/** tick(posed, now) per presenting frame and stalled(now) on a timer → 'wait', 'posed', 'leave' (once), then 'done'. */
export function makePoseWatch({ t0, frames = POSE_WAIT_FRAMES, ms = POSE_WAIT_MS, backstopMs = BACKSTOP_MS, every = BACKSTOP_EVERY_MS }) {
  let seen = 0, state = 'wait', lastFrameAt = t0, lastCheckAt = t0;
  const after = () => (state === 'posed' ? 'posed' : 'done');
  return {
    t0, get frames() { return seen; },
    tick(posed, now) {
      if (state !== 'wait') return after();
      lastFrameAt = now;
      if (posed) { state = 'posed'; return 'posed'; }
      seen++;
      if (frames === 0 || seen < frames || now - t0 < ms) return 'wait';
      state = 'left'; return 'leave';
    },
    stalled(now) {
      if (state !== 'wait') return after();
      const late = now - lastCheckAt > 2 * every; lastCheckAt = now;
      if (late) return 'wait';   // this check was blocked too: give the frames one round to show the session is alive
      if (frames === 0 || now - t0 < backstopMs || now - lastFrameAt < ms) return 'wait';
      state = 'left'; return 'leave';
    },
  };
}

/** One entry's check, wired: `every`/`cancel` drive the backstop, `live()` false retires it, onLeave({how, frames, s})
 *  runs at most once. Returns { watch, tick(posed) }. */
export function armPoseWatch({ now, every, cancel, frames = POSE_WAIT_FRAMES, live, onLeave }) {
  const watch = makePoseWatch({ t0: now(), frames });
  let timer = null;
  const verdict = (v, how) => {
    if (v === 'wait') return v;
    if (timer !== null) { cancel(timer); timer = null; }
    if (v === 'leave') onLeave({ how, frames: watch.frames, s: (now() - watch.t0) / 1000 });
    return v;
  };
  if (frames !== 0) timer = every(() => (live() ? verdict(watch.stalled(now()), 'stalled') : verdict('done')), BACKSTOP_EVERY_MS);
  return { watch, tick: (posed) => verdict(watch.tick(posed, now()), 'frames') };
}
