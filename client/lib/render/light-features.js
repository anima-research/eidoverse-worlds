// lightfeatures — what the lit programs of this page hold beyond plain lamps: 'soft-lamp', 'soft-sun' (shadows by
// the size of the light, soft-shadow.js), 'cookies' (pictures lamps shine through, cookies.js) and 'oval' (oval-spot.js). A world that uses none has
// exactly the programs it had before they existed. The names are part of a program's key (cluster-lights.js customCacheKey), so
// switching one makes the lit programs again: in a furnished world they are made ahead, a kind a frame (shader-prewarm.js).
import { state } from '../state.js';
import { laneBusy } from './load-work.js';
import { pending, P } from './scheduler.js';
import { warmTwin } from './shader-prewarm.js';

/** What the world's programs hold now. One Set for the page: the scene's lights node reads it as it builds. */
export const lightFeatures = new Set();
const wanted = new Set();
let settled = false, ask = 0;
const apply = () => { lightFeatures.clear(); for (const f of wanted) lightFeatures.add(f); };

/** Ask for a feature, or give it back. Before the world has first settled nothing needs making again, so it is
 *  simply there; `now` does the same at any time. */
export function wantLightFeature(name, on = true, { now = false } = {}) {
  if (wanted.has(name) === on) return;
  if (on) wanted.add(name); else wanted.delete(name);
  const mine = ++ask;
  if (!settled || now) { apply(); return; }
  void warmTwin({ features: new Set(wanted) }, () => mine === ask).catch(() => {}).then(() => { if (mine === ask) apply(); });
}
/** The frame's step (light-rig.js updateRig): has the world finished arriving once? */
export function stepLightFeatures() { if (!settled && state.hydrated && !laneBusy() && pending(P.FAR) === 0) settled = true; }

/** Does the program being built hold `name`? A twin of the scene (shader-prewarm.js) is asked for its own. */
export const holds = (builder, name) => !!builder.lightsNode?.features?.has(name);
