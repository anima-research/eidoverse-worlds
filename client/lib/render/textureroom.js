// textureroom — the texture units left over once the lights have theirs (lightrig.js counts them, once, at boot). Ambient occlusion
// (post.js) and baked bounce light (gi.js) each need one in every lit material. Whichever was on at boot was counted in. Switched
// on later it draws only if a unit is spare, for with one too many a fully mapped model is not drawn at all: else it waits for a
// reload, where the lamp shadows make room, and its row offers one (ui/videopanel.js).
import { settings } from '../settings.js';
export const giWanted = () => settings.effective('gi.enabled');
export const aoWanted = () => settings.effective('post.enabled') && settings.effective('post.ao') > 0;
let had = { ao: true, gi: true }, spare = 0;
/** What was on at boot, and the units nothing took. */
export function countRoom({ ao, gi, units }) { had = { ao, gi }; spare = units; }
export const roomForAo = () => had.ao || spare >= 1;
/** Occlusion comes first when both were switched on later and one unit is left. */
export const roomForGi = () => had.gi || spare >= (!had.ao && aoWanted() ? 2 : 1);
/** Take one unit for the page's life (the pictures lamps shine through, lightrig.js), if the two above leave one. */
export function takeUnit() {
  const late = (!had.ao && aoWanted() && roomForAo() ? 1 : 0) + (!had.gi && giWanted() && roomForGi() ? 1 : 0);
  if (spare - late < 1) return false;
  spare--; return true;
}
/** Is the effect of this setting switched on, and waiting for a reload? */
export const awaitsReload = (id) => (id === 'gi.enabled' ? giWanted() && !roomForGi() : id === 'post.ao' ? aoWanted() && !roomForAo() : false);
