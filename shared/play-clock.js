// shared/play-clock.js — Pure "One Clock" helper for timer:<k> (Law 4: immutable anchor while running).
// 0 ms cumulative drift over 1,000+ periods, and 0 play frames emitted while ticking between fires.
// Pure JS: zero Node/DOM dependencies.

export const MIN_TIMER_SECONDS = 0.1;
export const MIN_REPEAT_SECONDS = 0.5;
export const MAX_TIMER_SECONDS = 86400;
const MAX_STEP_FIRES = 64;

/** Create a stopped Law-4 clock anchor for a timer of `seconds` duration. */
export function createClock(seconds, { repeat = false } = {}) {
  const durationMs = Math.max(1, Math.round(seconds * 1000));
  return {
    t0: 0,
    offset: 0,
    playing: false,
    speed: 1,
    durationMs,
    repeat: !!repeat,
    fired: 0,
  };
}

/** Start (or resume from paused offset) a clock at `nowMs`. */
export function startClock(clock, nowMs) {
  const now = Math.floor(nowMs);
  if (clock.playing) return clock;
  const offset = Number.isFinite(clock.offset) && clock.offset > 0 && clock.offset < clock.durationMs
    ? Math.floor(clock.offset)
    : 0;
  return {
    ...clock,
    t0: now,
    offset,
    playing: true,
    speed: 1,
  };
}

/** Stop (pause) a clock at `nowMs`, freezing its offset. */
export function stopClock(clock, nowMs) {
  if (!clock.playing) return clock;
  const elapsed = Math.max(0, Math.min(clock.durationMs, (clock.offset ?? 0) + Math.floor(nowMs) - clock.t0));
  return {
    ...clock,
    t0: 0,
    offset: elapsed,
    playing: false,
  };
}

/** Reset a clock to 0 offset (and optionally auto-start at `nowMs`). */
export function resetClock(clock, nowMs, { auto = false } = {}) {
  const fresh = {
    ...clock,
    t0: 0,
    offset: 0,
    playing: false,
    speed: 1,
    fired: 0,
  };
  return auto ? startClock(fresh, nowMs) : fresh;
}

/** Raw elapsed ms at `nowMs`. */
function rawElapsedMs(clock, nowMs) {
  if (!clock) return 0;
  if (!clock.playing) return Math.max(0, clock.offset ?? 0);
  const spd = Number.isFinite(clock.speed) ? clock.speed : 1;
  return Math.max(0, (clock.offset ?? 0) + (Math.floor(nowMs) - clock.t0) * spd);
}

/** Elapsed seconds in the current period at `nowMs`. */
export function clockElapsed(clock, nowMs) {
  if (!clock || !(clock.durationMs > 0)) return 0;
  const raw = rawElapsedMs(clock, nowMs);
  const clamped = clock.repeat ? (raw % clock.durationMs) : Math.min(clock.durationMs, raw);
  return clamped / 1000;
}

/** Remaining seconds until the next fire at `nowMs`. */
export function clockRemaining(clock, nowMs) {
  if (!clock || !(clock.durationMs > 0)) return 0;
  const raw = rawElapsedMs(clock, nowMs);
  if (clock.repeat && clock.playing && raw >= clock.durationMs) {
    const rem = clock.durationMs - (raw % clock.durationMs);
    return rem / 1000;
  }
  return Math.max(0, clock.durationMs - raw) / 1000;
}

/** Progress fraction in [0, 1] at `nowMs`. */
export function clockProgress(clock, nowMs) {
  if (!clock || !(clock.durationMs > 0)) return 0;
  const raw = rawElapsedMs(clock, nowMs);
  const ratio = raw / clock.durationMs;
  if (ratio <= 0) return 0;
  if (ratio >= 1) return clock.repeat ? (raw % clock.durationMs) / clock.durationMs : 1;
  return ratio;
}

/** Advance a clock to `nowMs`.
 *  While running and before the next fire, returns the EXACT SAME `clock` reference (0 play writes, 0 WS frames).
 *  For repeating timers, anchors every period to `t0 - offset + k * durationMs` (0 ms cumulative drift over 1,000+ periods).
 *  Returns `{ clock, fired, fireTimes }`. */
export function advanceClock(clock, nowMs) {
  if (!clock || !clock.playing) {
    return { clock, fired: 0, fireTimes: [] };
  }
  const now = Math.floor(nowMs);
  const anchorStart = clock.t0 - (clock.offset ?? 0);
  const nextFireMs = anchorStart + clock.durationMs;
  if (now < nextFireMs) {
    // Law 4: clock anchor is immutable while running — zero play writes between fires!
    return { clock, fired: 0, fireTimes: [] };
  }

  if (!clock.repeat) {
    return {
      clock: {
        ...clock,
        t0: 0,
        offset: clock.durationMs,
        playing: false,
        fired: (clock.fired ?? 0) + 1,
      },
      fired: 1,
      fireTimes: [nextFireMs],
    };
  }

  // Exact integer period count from the anchored start — zero cumulative drift!
  const totalElapsed = now - anchorStart;
  const periods = Math.floor(totalElapsed / clock.durationMs);
  const fireCount = Math.min(periods, MAX_STEP_FIRES);
  const fireTimes = [];
  for (let i = 0; i < fireCount; i++) {
    fireTimes.push(nextFireMs + i * clock.durationMs);
  }
  const newT0 = anchorStart + periods * clock.durationMs;
  return {
    clock: {
      ...clock,
      t0: newT0,
      offset: 0,
      playing: true,
      fired: (clock.fired ?? 0) + fireCount,
    },
    fired: fireCount,
    fireTimes,
  };
}
