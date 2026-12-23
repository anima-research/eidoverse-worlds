// lightfeatures — what the lit programs of this page hold beyond plain lamps: 'soft-point', 'soft-spot', 'soft-sun' (shadows by
// the size of the light, softshadow.js) and 'cookies' (pictures lamps shine through, cookies.js). A world that uses none has
// exactly the programs it had before they existed. The names are part of a program's key (clusterlights.js customCacheKey), so
// switching one makes the lit programs again: in a furnished world they are made ahead, a kind a frame (twin-warm.js).
import { state } from '../state.js';
import { laneBusy } from './loadwork.js';
import { pending, P } from './scheduler.js';
import { warmTwin } from './twin-warm.js';

/** What the world's programs hold now. One Set for the page: the scene's lights node reads it as it builds. */
export const lightFeatures = new Set();
const wanted = new Set(), told = [];
let settled = false, ask = 0;
const apply = () => { lightFeatures.clear(); for (const f of wanted) lightFeatures.add(f); for (const fn of told) fn(); };
/** Called when what the programs hold has changed. */
export const onLightFeatures = (fn) => { told.push(fn); };

/** Ask for a feature, or give it back. Before the world has first settled nothing needs making again, so it is
 *  simply there; `now` does the same at any time. */
export function wantLightFeature(name, on = true, { now = false } = {}) {
  if (wanted.has(name) === on) return;
  if (on) wanted.add(name); else wanted.delete(name);
  const mine = ++ask;
  if (!settled || now) { apply(); return; }
  void warmTwin({ features: new Set(wanted) }, () => mine === ask).catch(() => {}).then(() => { if (mine === ask) apply(); });
}
/** The frame's step (lightrig.js updateRig): has the world finished arriving once? */
export function stepLightFeatures() { if (!settled && state.hydrated && !laneBusy() && pending(P.FAR) === 0) settled = true; }

/** Does the program being built hold `name`? A twin of the scene (twin-warm.js) is asked for its own. */
export const holds = (builder, name) => !!builder.lightsNode?.features?.has(name);
