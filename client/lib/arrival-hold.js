import { state } from './state.js';
import { modelArriving, modelFootprint } from './realize/models.js';
import { arrivingNear } from './arrival-near.js';

let until = 0, armed = 0, heldFor = 0, floorY = null;

/** Hold the body's height for up to `ms`, while things near it arrive. The
 *  clock starts at the first frame the body is actually stepped — a page can
 *  take a long while to load the avatar after the restore lands, and a hold
 *  that had run out by then held nothing. */
export function holdHeightUntilSolid(ms = 120_000) { armed = ms; until = 0; floorY = null; }

/** Disarm any pending or active arrival hold (used when mount, flight, climb, or swim owns vertical support). */
export function releaseHeightHold() { armed = 0; until = 0; floorY = null; }

/** Is a solid placed model near (x, z) still on its way? */
export function solidArriving(x, z, entities = state.st?.entities ?? {}) {
  return arrivingNear(x, z, entities, modelArriving, modelFootprint, true).length > 0;
}

/** Should the controller provide a safety floor under the restored body this frame? */
export function heightHeld(pos) {
  if (armed) { until = performance.now() + armed; heldFor = armed; armed = 0; }
  if (!until) return false;
  if (performance.now() > until) {
    until = 0; floorY = null;
    const still = state.hydrated ? arrivingNear(pos.x, pos.z, state.st?.entities ?? {}, modelArriving, modelFootprint) : [];
    console.warn(`[arrivalhold] gave up holding a restored body's height after ${Math.round(heldFor / 1000)}s at`
      + ` (${pos.x.toFixed(1)}, ${pos.y.toFixed(2)}, ${pos.z.toFixed(1)}): ${state.hydrated
        ? `still on its way near it: ${still.join(', ') || 'none now'}` : 'the world never hydrated'}`);
    return false;
  }
  if (!state.hydrated) return true;
  if (!solidArriving(pos.x, pos.z)) { until = 0; floorY = null; return false; }
  return true;
}

/** Virtual safety-floor height while an arrival hold is active (ends as soon as nearby solid colliders finish loading), or null. */
export function heldFloor(pos) {
  if (!heightHeld(pos)) return null;
  if (floorY === null) floorY = pos.y;
  return floorY;
}
