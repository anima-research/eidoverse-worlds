// Headset-off detector: accumulates poseless 'visible' frame time (clamped to FRAME_CLAMP_MS/frame so slow starts
// don't false-timeout) until POSE_WAIT_MS, plus a BACKSTOP_MS wall-clock timer if frames stop arriving.
// A timer tick >2× late skips once (never twice) so throttling lets a live frame land without starving exit.
export const POSE_WAIT_MS = 10000, FRAME_CLAMP_MS = 250, BACKSTOP_MS = 25000, BACKSTOP_EVERY_MS = 5000;

/** tick(posed, now, visible) per presenting frame and stalled(now, visible) on a timer → 'wait', 'posed', 'leave' (once), then 'done'. */
export function makePoseWatch({ t0 }) {
  let poseless = 0, frames = 0, state = 'wait', lastFrameAt = t0, lastCheckAt = t0, checkSkipped = false;
  const after = () => (state === 'posed' ? 'posed' : 'done');
  return {
    t0, get frames() { return frames; }, get poselessMs() { return poseless; },
    tick(posed, now, visible = true) {
      if (state !== 'wait') return after();
      const gap = now - lastFrameAt; lastFrameAt = now;
      if (posed) { state = 'posed'; return 'posed'; }
      frames++;
      if (visible) poseless += Math.min(Math.max(gap, 0), FRAME_CLAMP_MS);
      if (poseless < POSE_WAIT_MS) return 'wait';
      state = 'left'; return 'leave';
    },
    stalled(now, visible = true) {
      if (state !== 'wait') return after();
      const late = now - lastCheckAt > 2 * BACKSTOP_EVERY_MS && !checkSkipped; checkSkipped = late; lastCheckAt = now;
      if (!visible) { lastFrameAt = now; return 'wait'; }
      if (late || now - lastFrameAt < BACKSTOP_MS) return 'wait';
      state = 'left'; return 'leave';
    },
  };
}

/** One entry's check, wired: `every`/`cancel` drive the backstop, `live()` false retires it, `visible()` is read per
 *  frame and per check, onLeave({how, frames, s, poselessS}) runs at most once. Returns { watch, tick(posed) }. */
export function armPoseWatch({ now, every, cancel, live, visible = () => true, onLeave }) {
  const watch = makePoseWatch({ t0: now() });
  let timer = null;
  const verdict = (v, how) => {
    if (v === 'wait') return v;
    if (timer !== null) { cancel(timer); timer = null; }
    if (v === 'leave') onLeave({ how, frames: watch.frames, s: (now() - watch.t0) / 1000, poselessS: watch.poselessMs / 1000 });
    return v;
  };
  timer = every(() => (live() ? verdict(watch.stalled(now(), visible()), 'stalled') : verdict('done')), BACKSTOP_EVERY_MS);
  return { watch, tick: (posed) => verdict(watch.tick(posed, now(), visible()), 'frames') };
}
