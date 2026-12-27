// shared/play-clock.js — Pure "One Clock" helper for timer:<k> (0 ms cumulative drift over 1,000+ periods).
// Pure JS: zero Node/DOM dependencies.

export const MIN_TIMER_SECONDS = 0.1;
export const MIN_REPEAT_SECONDS = 0.5;
export const MAX_TIMER_SECONDS = 86400;
const MAX_STEP_FIRES = 64;

/** Create a stopped clock state for a timer of `seconds` duration. */
export function createClock(seconds, { repeat = false } = {}) {
  const durationMs = Math.max(1, Math.round(seconds * 1000));
  return {
    running: false,
    startMs: 0,
    nextFireMs: 0,
    durationMs,
    elapsedMs: 0,
    repeat: !!repeat,
    fired: 0,
  };
}

/** Start (or resume from paused elapsedMs) a clock at `nowMs`. */
export function startClock(clock, nowMs) {
  const now = Math.floor(nowMs);
  if (clock.running) return clock;
  const elapsed = Number.isFinite(clock.elapsedMs) && clock.elapsedMs > 0 && clock.elapsedMs < clock.durationMs
    ? Math.floor(clock.elapsedMs)
    : 0;
  const startMs = now - elapsed;
  return {
    ...clock,
    running: true,
    startMs,
    nextFireMs: startMs + clock.durationMs,
    elapsedMs: elapsed,
  };
}

/** Stop (pause) a clock at `nowMs`, freezing its elapsedMs. */
export function stopClock(clock, nowMs) {
  if (!clock.running) return clock;
  const elapsedMs = Math.max(0, Math.min(clock.durationMs, Math.floor(nowMs) - clock.startMs));
  return {
    ...clock,
    running: false,
    elapsedMs,
  };
}

/** Reset a clock to 0 elapsed (and optionally auto-start at `nowMs`). */
export function resetClock(clock, nowMs, { auto = false } = {}) {
  const fresh = {
    ...clock,
    running: false,
    startMs: 0,
    nextFireMs: 0,
    elapsedMs: 0,
    fired: 0,
  };
  return auto ? startClock(fresh, nowMs) : fresh;
}

/** Elapsed seconds in the current period at `nowMs`. */
export function clockElapsed(clock, nowMs) {
  if (!clock) return 0;
  const rawMs = clock.running
    ? Math.max(0, Math.floor(nowMs) - clock.startMs)
    : Math.max(0, clock.elapsedMs ?? 0);
  const clampedMs = clock.repeat ? (rawMs % clock.durationMs) : Math.min(clock.durationMs, rawMs);
  return clampedMs / 1000;
}

/** Remaining seconds until the clock reaches 0 at `nowMs`. */
export function clockRemaining(clock, nowMs) {
  if (!clock) return 0;
  if (!clock.running) {
    return Math.max(0, clock.durationMs - (clock.elapsedMs ?? 0)) / 1000;
  }
  const remMs = clock.nextFireMs - Math.floor(nowMs);
  return Math.max(0, remMs) / 1000;
}

/** Progress fraction in [0, 1] at `nowMs`. */
export function clockProgress(clock, nowMs) {
  if (!clock || !(clock.durationMs > 0)) return 0;
  const rawMs = clock.running
    ? Math.max(0, Math.floor(nowMs) - clock.startMs)
    : Math.max(0, clock.elapsedMs ?? 0);
  const ratio = rawMs / clock.durationMs;
  if (ratio <= 0) return 0;
  if (ratio >= 1) return clock.repeat ? (rawMs % clock.durationMs) / clock.durationMs : 1;
  return ratio;
}

/** Advance a clock to `nowMs`.
 *  For repeating timers, anchors every period to `startMs + k * durationMs` (never `nowMs`),
 *  guaranteeing 0 ms cumulative drift over 1,000+ periods regardless of tick jitter.
 *  Returns `{ clock, fired, fireTimes }`. */
export function advanceClock(clock, nowMs) {
  if (!clock || !clock.running) {
    return { clock, fired: 0, fireTimes: [] };
  }
  const now = Math.floor(nowMs);
  if (now < clock.nextFireMs) {
    const elapsedMs = Math.max(0, now - clock.startMs);
    if (elapsedMs === clock.elapsedMs) return { clock, fired: 0, fireTimes: [] };
    return { clock: { ...clock, elapsedMs }, fired: 0, fireTimes: [] };
  }

  if (!clock.repeat) {
    const fireAt = clock.nextFireMs;
    return {
      clock: {
        ...clock,
        running: false,
        elapsedMs: clock.durationMs,
        fired: (clock.fired ?? 0) + 1,
      },
      fired: 1,
      fireTimes: [fireAt],
    };
  }

  // Exact integer period count from the anchored startMs — zero cumulative drift!
  const totalElapsed = now - clock.startMs;
  const periods = Math.floor(totalElapsed / clock.durationMs);
  const fireCount = Math.min(periods, MAX_STEP_FIRES);
  const fireTimes = [];
  for (let i = 0; i < fireCount; i++) {
    fireTimes.push(clock.nextFireMs + i * clock.durationMs);
  }
  const newStartMs = clock.startMs + periods * clock.durationMs;
  const newNextFireMs = newStartMs + clock.durationMs;
  const newElapsedMs = Math.max(0, now - newStartMs);
  return {
    clock: {
      ...clock,
      startMs: newStartMs,
      nextFireMs: newNextFireMs,
      elapsedMs: newElapsedMs,
      fired: (clock.fired ?? 0) + fireCount,
    },
    fired: fireCount,
    fireTimes,
  };
}
