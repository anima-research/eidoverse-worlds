// The headset-off check, one number: each presenting frame without a viewer pose adds the time since the frame before it
// to a poseless total, at most FRAME_CLAMP_MS per frame, and at POSE_WAIT_MS the session is called "no headset". At
// 4 fps or more that is 10 s of wall clock; a slower frame counts as 250 ms (a crawling start, a 26 s block of our own
// thread are short frames, not a timeout): 3 fps leaves at 13.3 s, 1 fps at 40 s. While the session isn't 'visible'
// (someone still at the monitor, the runtime's own UI) its frames add nothing.
// A wall-clock backstop covers a session whose frames never come, or stop: no frame for BACKSTOP_MS of 'visible' time
// leaves (a runtime may send a hidden session no frames). A check that itself ran >2 intervals late (a pinned main thread, a throttled timer) waits one round,
// never two in a row, so a live session gets a frame in first and throttling can't starve the leave.
// test/client/xr-headset-entry-test.mjs drives it; xr.js arms it per entry and ticks it per presenting frame (updateXR).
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
