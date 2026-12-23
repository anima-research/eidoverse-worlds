import * as world from '../world.js';
import { state } from '../state.js';
import { plainRefusal, warningText } from '../../../shared/protocol/refusal.js';
import { modelWord } from '../../../shared/eido.js';
import { resolveEntity, handleOf } from '../../../shared/entity-ref.js';

const stem = (lib) => modelWord(lib).replace(/[_-]+/g, ' ').replace(/\s+\d+$/, '').trim();
/** How a person knows thing `id`: “its label”, else "the <model>", else "that thing"; null when `id` isn't a thing here. */
export function nameOf(id) {
  const rec = state.st?.entities?.[id];
  const c = world.componentMapOf(id);
  if (!rec && !world.entities.has(id) && !c) return null;
  const L = c?.label ?? rec?.label;
  if (typeof L === 'string' && L.trim()) return `“${L.trim().slice(0, 40)}”`;
  const lib = world.drawnModelOf?.(id) ?? c?.model ?? rec?.model;
  return lib ? `the ${stem(lib)}` : 'that thing';
}
/** A thing in a person's sentence: what nameOf calls it, else its id (never an opaque id where a name exists). */
export const called = (id) => nameOf(id) ?? String(id);
/** What a person can TYPE to name a thing in a chat command: its label when that names it alone, else its short handle. */
export function typeable(id) {
  const all = [...world.entities.keys()].map((k) => ({ id: k, label: world.componentMapOf(k)?.label }));
  const l = world.componentMapOf(id)?.label; if (typeof l === 'string' && l.trim() && !/\s/.test(l.trim()) && resolveEntity(l, all).id === id) return l.trim();
  return handleOf(id, world.entities.keys());
}
export const plain = (what, r) => plainRefusal(what, r, nameOf);
/** A door warning ({id, kind, …}) for a person. */
export const warnPlain = (w) => warningText(w, nameOf);
