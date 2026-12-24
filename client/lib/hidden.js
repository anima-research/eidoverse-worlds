import { CONFIG, bus } from './base.js';
import { makeHidden } from '../../shared/hidden.js';

export const HIDDEN_KEY = 'ew-hidden';
const here = { identityOf: () => null, met: new Map() };   // met: name → {session, guest}
/** net.js tells this who is behind a name here. */
export function useIdentities(identityOf) { here.identityOf = identityOf; }

const people = makeHidden({
  load: () => JSON.parse(localStorage.getItem(HIDDEN_KEY) ?? 'null'),
  save: (o) => { try { localStorage.setItem(HIDDEN_KEY, JSON.stringify(o)); } catch { /* private mode */ } },
  idOf: (name) => here.identityOf(name),
});
/** Is this person (a name or an identity) hidden or muted for me? */
export const { isHidden, isMuted, idFor, drops, unheard, list: hiddenPeople } = people;

/** Hide or mute someone for me (`what`: 'hide' | 'mute'), or stop. The server is told (net.js `unheard`), and takes a
 *  hidden person for blocked at my body: nothing goes on my consent lists, so stopping leaves nothing behind in any world. */
export function setHidden(id, what, on, name) {
  const { session = null, guest = false } = here.met.get(name) ?? {};
  if (!id || id === here.identityOf(CONFIG.name)) return false;
  if (!people.set(id, what, on, { name, guest, session })) return false;
  bus.emit('hidden'); bus.emit('roster'); return true;
}
/** Hide the person here by this name: what that means for me, in words, or null when nobody here has the name. */
export function hideNamed(name) {
  const id = here.identityOf(name); if (!id || name === CONFIG.name) return null;
  setHidden(id, 'hide', true, name);
  return hideWords(name);
}
/** Someone is here (net.js, on a join's roster and an arrival), before anything of theirs is shown. True when it is a guest I
 *  hid or muted, back under a new identity. */
export function metPerson({ id: name, actorId, session = null, guest = false }) {
  here.met.set(name, { session, guest });
  return guest && people.meet(actorId, session);
}
/** What hiding someone means, said once it is done. */
export const hideWords = (name) => `${name} is hidden: you won't see their body, hear them or read what they say, and they can't touch or move you. They aren't told, and they can still see and hear you.`
  + (here.met.get(name)?.guest ? ' They are a guest, so this lasts until they close their page: if they come back as a new guest, you would hide them again.' : ' It is remembered in this browser until you undo it.');
