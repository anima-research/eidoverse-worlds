import { bus } from '../base.js';

let ids = [];   // the ACTIVE thing first: the last one clicked
let kind = null;
let gen = 0;

const same = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);
const dedupe = (list) => { const out = []; for (const id of list ?? []) if (id != null && !out.includes(id)) out.push(id); return out; };
const firstOf = (list, a) => (list.includes(a) ? [a, ...list.filter((x) => x !== a)] : list);

function commit(next, k) {
  const nk = next.length ? k : null;
  if (nk === kind && same(next, ids)) return false;
  ids = next; kind = nk; gen++;
  bus.emit('selection', selection());
  return true;
}

/** The selection, as a copy: `{ ids, kind }`, the active one first. */
export const selection = () => ({ ids: [...ids], kind });
/** The ACTIVE id, or null: the last one clicked, as in Maya, Blender, Unity and Unreal. The Inspector names it, every
 *  single-thing tool acts on it, its outline is the brighter one, and the move arrows go on it, or on the topmost
 *  selected thing it rides (multi-move.js leadOf). */
export const primary = () => ids[0] ?? null;
export const isSelected = (id) => ids.includes(id);
export const isEmpty = () => ids.length === 0;

/** Replace the selection. An empty list clears. `a` names the active id (a Shift range: the row clicked); omitted, the
 *  list's first is. */
export function set(list, k = 'things', a = null) { return commit(firstOf(dedupe(Array.isArray(list) ? list : [list]), a), k); }
/** Add what is missing, after the current ids (a box select: never takes one off, and the active one stays). On an empty
 *  selection the first becomes the active one. */
export function extend(list, k = 'things') {
  const add = dedupe(Array.isArray(list) ? list : [list]).filter((id) => !ids.includes(id));
  if (!add.length) return false;
  return commit(kind === k || kind === null ? [...ids, ...add] : add, k);
}
/** A Ctrl-click: add it, active, if absent; take it out if present. Taking the active one out makes the one clicked before
 *  it active and keeps the rest, in one event. */
export function toggle(id, k = 'things') {
  if (id == null) return false;
  if (kind !== null && kind !== k) return set([id], k);
  return commit(ids.includes(id) ? ids.filter((x) => x !== id) : [id, ...ids], k);
}
/** A Shift-click in the viewport (Blender's): add it, or make a selected one the active one; on the active one, take it out. */
export function pick(id, k = 'things') { return id === primary() || !isSelected(id) ? toggle(id, k) : set(ids, k, id); }
export function clear() { return commit([], null); }

/** A mark of the selection as it stands now. */
export const mark = () => gen;
/** Select `list` only if the selection hasn't changed since `since` (a `mark()`): a selection that follows an async step
 *  (a duplicate's reply, a placed thing appearing) must not undo what the person picked while it was in flight. */
export function setIfUnchanged(since, list, k = 'things', a = null) { return gen === since ? set(list, k, a) : false; }
