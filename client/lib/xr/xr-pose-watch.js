// The headset-off check: no viewer pose for ≥10 s AND ≥N presenting frames means no headset. Frames as well as time,
// so a slow first few frames never read as a missing headset; a wall-clock backstop for a session whose frames stop
// altogether (≥25 s, none for 10 s). A check or a frame that comes >10 s after the one before (a pinned main thread, a
// throttled timer) is not judged: it waits a round, but never two rounds in a row, so throttling can't starve the leave.
// test/client/xr-headset-entry-test.mjs drives it; xr.js arms it per entry and
// ticks it per presenting frame (updateXR).
export const POSE_WAIT_MS = 10000, POSE_WAIT_FRAMES = 60, BACKSTOP_MS = 25000, BACKSTOP_EVERY_MS = 5000;

/** ?posewait=N (frames; 0 never leaves), or the default for anything that isn't plain digits (whitespace included). */
export function poseWaitFrames(v) {
  return /^\d+$/.test(String(v ?? '')) ? Number(v) : POSE_WAIT_FRAMES;
}

/** tick(posed, now) per presenting frame and stalled(now) on a timer → 'wait', 'posed', 'leave' (once), then 'done'. */
export function makePoseWatch({ t0, frames = POSE_WAIT_FRAMES, ms = POSE_WAIT_MS, backstopMs = BACKSTOP_MS, every = BACKSTOP_EVERY_MS }) {
  let seen = 0, state = 'wait', lastFrameAt = t0, lastCheckAt = t0, frameSkipped = false, checkSkipped = false;
  const after = () => (state === 'posed' ? 'posed' : 'done');
  const gap = 2 * every;   // longer than this since the last frame/check: our own thread (or its timer) was held up
  return {
    t0, get frames() { return seen; },
    tick(posed, now) {
      if (state !== 'wait') return after();
      const late = now - lastFrameAt > gap && !frameSkipped; frameSkipped = late; lastFrameAt = now;
      if (posed) { state = 'posed'; return 'posed'; }
      if (late) return 'wait';   // the frame behind a stall: give the next one the chance to carry the pose
      seen++;
      if (frames === 0 || seen < frames || now - t0 < ms) return 'wait';
      state = 'left'; return 'leave';
    },
    stalled(now) {
      if (state !== 'wait') return after();
      const late = now - lastCheckAt > gap && !checkSkipped; checkSkipped = late; lastCheckAt = now;
      if (late) return 'wait';   // this check was held up too: give the frames one round to show the session is alive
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
