import { bus } from '../base.js';

let ids = [];
let kind = null;
let act = null;
let gen = 0;

const same = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);
const dedupe = (list) => { const out = []; for (const id of list ?? []) if (id != null && !out.includes(id)) out.push(id); return out; };

function commit(next, k, a = act) {
  const nk = next.length ? k : null;
  const na = a != null && a !== next[0] && next.includes(a) ? a : null;
  if (nk === kind && same(next, ids) && na === act) return false;
  ids = next; kind = nk; act = na; gen++;
  bus.emit('selection', selection());
  return true;
}

/** The selection, as a copy: `{ ids, kind }`. */
export const selection = () => ({ ids: [...ids], kind });
/** The first id, or null. */
export const primary = () => ids[0] ?? null;
/** The ACTIVE id: the last one clicked (a Ctrl-click's add, a Shift range's far end), which the multi-selection Inspector
 *  names (Unity's active object, Blender's active). Not the primary: every single-thing tool keeps the first, and the gizmo goes on the first or the topmost selected thing it
 *  rides (multi-move.js leadOf).
 *  Always one of the ids; the primary when nothing clicked is still selected. */
export const active = () => (act != null && ids.includes(act) ? act : ids[0] ?? null);
export const isSelected = (id) => ids.includes(id);
export const isEmpty = () => ids.length === 0;

/** Replace the selection. An empty list clears. `a` names the active id (a Shift range: the row clicked); omitted, the
 *  primary is. */
export function set(list, k = 'things', a = null) { return commit(dedupe(Array.isArray(list) ? list : [list]), k, a); }
/** Add what is missing, after the current ids (a box select: never takes one off). On an empty
 *  selection the first becomes the primary. */
export function extend(list, k = 'things') {
  const add = dedupe(Array.isArray(list) ? list : [list]).filter((id) => !ids.includes(id));
  if (!add.length) return false;
  return commit(kind === k || kind === null ? [...ids, ...add] : add, k);
}
/** A Ctrl/Shift-click: add it if absent, take it out if present. Taking the primary out promotes the next id and
 *  keeps the rest, in one event. */
export function toggle(id, k = 'things') {
  if (id == null) return false;
  if (kind !== null && kind !== k) return set([id], k);
  return ids.includes(id) ? commit(ids.filter((x) => x !== id), k) : commit([...ids, id], k, id);
}
export function clear() { return commit([], null, null); }

/** A mark of the selection as it stands now. */
export const mark = () => gen;
/** Select `list` only if the selection hasn't changed since `since` (a `mark()`): a selection that follows an async step
 *  (a duplicate's reply, a placed thing appearing) must not undo what the person picked while it was in flight. */
export function setIfUnchanged(since, list, k = 'things', a = null) { return gen === since ? set(list, k, a) : false; }
