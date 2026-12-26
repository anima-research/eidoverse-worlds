import { bus } from './base.js';

let near = null;
bus.on('speech-state', (m) => { near = m && (m.proximity || m.zone) ? new Set(m.inRange) : null; });

/** Would `id` hear me from here? Null where the world carries speech to everyone. The world's own answer (docs/reference/WIRE.md
 *  `speech-state`): distance, rooms, how far they chose to hear. Somebody who blocked me still counts, so this can't tell on them. */
export const inEarshot = (id) => (near ? near.has(id) : null);
