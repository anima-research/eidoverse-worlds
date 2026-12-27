// server/timers.ts — server entry point for One-Clock-backed TimerEngine.
export {
  MAX_TIMERS_PER_ENTITY,
  checkTimerDef,
  TimerEngine,
} from "../shared/rules.js";
export {
  MIN_TIMER_SECONDS,
  MIN_REPEAT_SECONDS,
  MAX_TIMER_SECONDS,
  createClock,
  startClock,
  stopClock,
  resetClock,
  clockElapsed,
  clockRemaining,
  clockProgress,
  advanceClock,
} from "../shared/play-clock.js";
