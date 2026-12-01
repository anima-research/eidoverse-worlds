import { state } from './state.js';
import { modelArriving, modelFootprint } from './realize/models.js';
import { arrivingNear } from './arrivalnear.js';

let until = 0, armed = 0, heldFor = 0;

/** Hold the body's height for up to `ms`, while things near it arrive. The
 *  clock starts at the first frame the body is actually stepped — a page can
 *  take a long while to load the avatar after the restore lands, and a hold
 *  that had run out by then held nothing. */
export function holdHeightUntilSolid(ms = 120_000) { armed = ms; until = 0; }

/** Is a solid placed model near (x, z) still on its way? */
export function solidArriving(x, z, entities = state.st?.entities ?? {}) {
  return arrivingNear(x, z, entities, modelArriving, modelFootprint, true).length > 0;
}

/** Should the controller leave the body's height alone this frame? */
export function heightHeld(pos) {
  if (armed) { until = performance.now() + armed; heldFor = armed; armed = 0; }
  if (!until) return false;
  if (performance.now() > until) {
    until = 0;
    const still = state.hydrated ? arrivingNear(pos.x, pos.z, state.st?.entities ?? {}, modelArriving, modelFootprint) : [];
    console.warn(`[arrivalhold] gave up holding a restored body's height after ${Math.round(heldFor / 1000)}s at`
      + ` (${pos.x.toFixed(1)}, ${pos.y.toFixed(2)}, ${pos.z.toFixed(1)}): ${state.hydrated
        ? `still on its way near it: ${still.join(', ') || 'none now'}` : 'the world never hydrated'}`);
    return false;
  }
  if (!state.hydrated) return true;
  if (!solidArriving(pos.x, pos.z)) { until = 0; return false; }
  return true;
}
