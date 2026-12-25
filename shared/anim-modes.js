// anim-modes — how each built-in anim plays when nobody says: the agent's `anim {name}` (mcpl/tools.ts) and a person's
// action bar, number keys and /anim (client/lib/player/controller.js loopAnim) read this one table.
import { WINGS_FOLDED } from './wing-presence.js';

/** Each built-in anim's own mode. A one-frame pose holds. A name not here plays once (the body plays its default for a
 *  name it doesn't know). When anim-clip has a shape, its mode is a field of it.
 *  @type {Record<string, 'once' | 'loop' | 'hold'>} */
export const ANIM_MODES = {
  wave: 'once', cheer: 'once', clap: 'once', point: 'once', salute: 'once', flail: 'once', talk: 'once',
  dance: 'loop', sit: 'loop', sitchair: 'loop', lie: 'loop', stand: 'loop', [WINGS_FOLDED]: 'hold',
};
/** The posture an anim asks for (shared/body-state.js; stand: the ordinary one).
 *  @type {Record<string, 'stand' | 'sit' | 'lie'>} */
export const ANIM_BODY = { sit: 'sit', sitchair: 'sit', lie: 'lie', stand: 'stand' };

/** A loop with no posture of its own (dance): the body goes on standing while it plays.
 *  @param {string} name */
export const standingLoop = (name) => Object.hasOwn(ANIM_MODES, name) && ANIM_MODES[name] === 'loop' && !Object.hasOwn(ANIM_BODY, name);
