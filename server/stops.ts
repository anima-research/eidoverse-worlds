// server/stops.ts — server entry point for `stops` StopsEngine.
export {
  MIN_STOPS,
  MAX_STOPS,
  DEFAULT_STOP_SPEED,
  DEFAULT_STOP_DEG_PER_SEC,
  DEFAULT_STOP_EASE,
  STOP_EASES,
  checkStopsDef,
  startStopOf,
  stopPoseOf,
  evalStopsAt,
  StopsEngine,
} from "../shared/stops.js";
