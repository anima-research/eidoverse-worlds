import { bus } from '../base.js';

/** id → {kind, model?, gen, loading?, failedAt?, retierAt?} */
export const tracked = new Map();
let nextGen = 1;

/** Record that the realizer now holds `id` as `rec`; the gen returned is the handle an async completion checks. */
export function reserve(id, rec) {
  const gen = nextGen++;
  tracked.set(id, { ...rec, gen });
  return gen;
}
/** A new load for a standing id (a promote, a re-tier): the gen moves on, so the completion still in flight no-ops. */
export function regen(id) { const t = tracked.get(id); if (t) t.gen = nextGen++; return t?.gen; }
export const untrack = (id) => tracked.delete(id);
/** The owner key under which everything the realizer requests for an entity (loads, lamps, lights) is held. */
export const ownerOf = (id) => `entity:${id}`;

/** The realized object for `id` is going: 'retire' (the thing left the world), 'demote' (a stand-in replaces it),
 *  'swap' (another tier replaces it). Everything built on that object releases now. */
export function release(id, phase) {
  bus.emit('realized', { id, phase, owner: ownerOf(id) });
}
