import { isComponent } from './protocol/fold.js';
import { isNamespaced, registered } from './protocol/component-spec.js';

const READ = new Map();
/** A reader says what it reads: `name` is the draft's base name (no key); `applies(ent)` says where it is offered. */
export function registerDraft(name, { title = name, summary = '', category = 'Look', blank = {}, applies = () => true } = {}) {
  READ.set(name, { name, title, summary, category, blank, applies });
}
export const readsDraft = (name) => READ.has(name);
/** The namespaced drafts this engine's client DRAWS, each with the line that draws it: what a visitor sees of them is
 *  perception (shared/protocol/perceive.js), so they reach every viewer. A draft read only in edit mode isn't here. */
export const DRAWN = Object.freeze({
  'antra/instances': 'client/lib/realize/instances-draft.js:38 (its copies are drawn)',
  'antra/shader': 'client/lib/realize/material-draft.js:77 (its surface is drawn by the shader)',
  'hesperus/material': 'client/lib/realize/material-draft.js:57 (its material override is drawn)',
});
export const draftsRead = () => [...READ.values()];

export const TRUSTED = 'trusted-components';
export const OLD_TRUSTED = 'trusted';
export const TRUSTED_MAX = 64;
export const UNPROVEN_HINT = "unproven: this client reads it; the engine doesn't";
/** The names a world trusts, from its @world components bag; a malformed value reads as none. */
export function trustedOf(worldC) {
  const v = (worldC?.[TRUSTED] ?? worldC?.[OLD_TRUSTED])?.components;
  return Array.isArray(v) ? v.filter((x) => typeof x === 'string') : [];
}
export const isTrusted = (name, trusted) => Array.isArray(trusted) && trusted.includes(name);
/** Why a `trusted-components` value would be refused, or null: {components: [≤ 64 distinct namespaced draft names]}; a bare or
 *  registered name has no business there (it is official, or it is nothing). The authority and the inspector ask this. */
export function trustRefusal(v) {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return 'trusted-components is {components: [<namespaced draft names>]}';
  const extra = Object.keys(v).filter((k) => k !== 'components');
  if (extra.length) return `trusted-components: unknown key '${extra[0]}' (it is {components: [...]})`;
  const list = v.components;
  if (!Array.isArray(list)) return 'trusted-components.components is a list of component names';
  if (list.length > TRUSTED_MAX) return `trusted-components.components holds at most ${TRUSTED_MAX} names (got ${list.length})`;
  for (const x of list) {
    if (typeof x !== 'string' || !isComponent(x) || x.includes(':')) return `trusted-components.components: ${JSON.stringify(x)} isn't a component name (a base name, no key)`;
    if (!isNamespaced(x)) return `trusted-components.components: '${x}' is a bare name; only a namespaced draft (<handle>/<name>) is trusted — a bare name is the engine's or nothing`;
    if (registered(x)) return `trusted-components.components: '${x}' is already official (${registered(x)}); trust is for drafts`;
  }
  if (new Set(list).size !== list.length) return 'trusted-components.components lists a name twice';
  return null;
}
/** The list with `name` toggled: added when absent, removed when present. */
export const toggleTrusted = (trusted, name) => (isTrusted(name, trusted) ? trusted.filter((x) => x !== name) : [...(trusted ?? []), name]);
