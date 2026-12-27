// shared/play-clock.js — Law 4 "One Clock" pure-JS playhead and re-stamping helpers.
// Every timed component (timer:<k>, timeline:<k>, sound, video, particles, anim-layer:<k>)
// stores one canonical clock record { t0, offset, playing, speed } at <id>/<comp[:key]>.clock.

const finite = (n, fallback) => (typeof n === "number" && Number.isFinite(n) ? n : fallback);

/** Create a normalized One Clock record `{ t0, offset, playing, speed }`. */
export function makeClock({ t0 = Date.now(), offset = 0, playing = false, speed = 1 } = {}) {
  return {
    t0: finite(t0, 0),
    offset: finite(offset, 0),
    playing: Boolean(playing),
    speed: finite(speed, 1),
  };
}

/** Validate whether `v` is a well-formed One Clock object. */
export function isClock(v) {
  return (
    !!v &&
    typeof v === "object" &&
    !Array.isArray(v) &&
    typeof v.t0 === "number" &&
    Number.isFinite(v.t0) &&
    typeof v.offset === "number" &&
    Number.isFinite(v.offset) &&
    typeof v.playing === "boolean" &&
    typeof v.speed === "number" &&
    Number.isFinite(v.speed)
  );
}

/** Evaluate a clock's current playhead position in seconds at epoch time `now` (ms). */
export function playhead(clock, now = Date.now()) {
  if (!clock || typeof clock !== "object") return 0;
  const offset = finite(clock.offset, 0);
  if (!clock.playing) return offset;
  const t0 = finite(clock.t0, now);
  const speed = finite(clock.speed, 1);
  return offset + ((now - t0) / 1000) * speed;
}

/** Pause the clock at `now`, re-stamping `{ offset: playhead(clock, now), t0: now, playing: false }`. */
export function pauseClock(clock, now = Date.now()) {
  const c = makeClock(clock);
  return { ...c, offset: playhead(c, now), t0: now, playing: false };
}

/** Resume the clock at `now`, re-stamping `{ offset: playhead(clock, now), t0: now, playing: true }`. */
export function resumeClock(clock, now = Date.now()) {
  const c = makeClock(clock);
  return { ...c, offset: playhead(c, now), t0: now, playing: true };
}

/** Seek the clock to `offset` (seconds) at `now`, re-stamping `t0: now` while preserving `playing` and `speed`. */
export function seekClock(clock, offset, now = Date.now()) {
  const c = makeClock(clock);
  return { ...c, offset: finite(offset, 0), t0: now };
}

/** Change playback `speed` at `now`, re-stamping `{ offset: playhead(clock, now), t0: now, speed }`. */
export function setClockSpeed(clock, speed, now = Date.now()) {
  const c = makeClock(clock);
  const nextSpeed = finite(speed, c.speed);
  return { ...c, offset: playhead(c, now), t0: now, speed: nextSpeed };
}

export const pause = pauseClock;
export const resume = resumeClock;
export const seek = seekClock;
export const setSpeed = setClockSpeed;
