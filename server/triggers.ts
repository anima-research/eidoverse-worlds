// server/triggers.ts — server entry point for the 10 Hz Swept TriggerEngine.
export {
  TRIGGER_HZ,
  TRIGGER_DT_MS,
  WORLD_EVENT_CAP,
  SOURCE_EVENT_CAP,
  segmentIntersectsZone,
  pointInZone,
  zoneWorldAabb,
  hasFollowConsent,
  resolveTriggerFollow,
  isMovableThing,
  triggerZoneOf,
  TriggerEngine,
} from "../shared/trigger.js";
