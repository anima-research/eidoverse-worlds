// Looking without build rights (#161): the Hierarchy and the Inspector open read-only, the way the agents' `hierarchy`
// and `inspect` tools already read a world. One inspector, its writes gated, not a second panel (Godot, Unity and
// Resonite show the same inspector and grey what you may not change). Nothing here writes, and nothing is shown that
// the agents' read verbs don't already show.
import { bus } from '../base.js';

let viewing = false;
let onScreen = () => viewing;
/** Is the read-only Hierarchy and Inspector open? */
export const isViewing = () => viewing;
/** Open (true) or close the read-only panels. Opening again re-shows panels closed by their own ×. */
export function setViewing(on) {
  on = !!on;
  if (!on && !viewing) return viewing;
  viewing = on;
  bus.emit('view-mode', on);
  return viewing;
}
/** The panels say whether they are still on screen (edit/panels.js): a toggle after their own × opens them again. */
export function setViewProbe(fn) { onScreen = fn; }
export const toggleViewing = () => setViewing(!(viewing && onScreen()));

/** What a viewer may do in each panel: look, find, filter, fold, copy an id, and hide a thing in their own view. Every
 *  other action writes to the world (or starts a gesture that does), and is refused while viewing. An allow-list, so
 *  an action added later is refused until it is named here. */
const LOOK = {
  hierarchy: new Set(['sel', 'wsel', 'find', 'filter', 'open', 'step', 'fold:all-open', 'fold:all-shut', 'myhide', 'myshowall']),
  inspector: new Set(['fold', 'goto', 'ifilter', 'copyid', 'myhide']),
};
const LOOK_PREFIX = { hierarchy: ['hopt:', 'honly:'], inspector: ['selup:'] };
export function viewAllows(panel, action) {
  const a = String(action ?? '');
  return !!LOOK[panel]?.has(a) || (LOOK_PREFIX[panel] ?? []).some((p) => a.startsWith(p));
}

/** Fields that only show something, kept as they are. */
const SHOWS = new Set(['info', 'log', 'group']);
/** The fields a panel paints, read-only: values stay visible and greyed, buttons that only act are dropped, and a
 *  tree or list keeps selecting and finding but loses its menus' writes, renames, drags, switches and locks. */
export function readOnlyFields(panel, fields) {
  const out = [];
  for (const f of fields) {
    if (SHOWS.has(f.t)) { out.push(f.t === 'group' && f.actions?.length ? { ...f, actions: [] } : f); continue; }
    if (f.t === 'tree') {
      out.push({ ...f, rootDrop: undefined, rows: (f.rows ?? []).map((r) => ({ ...r, noDrag: true, rename: undefined, offable: false, lockable: false,
        ...(r.menu ? { menu: r.menu.filter((m) => viewAllows(panel, m.k)) } : {}) })) });
      continue;
    }
    if (f.t === 'list') { out.push({ ...f, rows: (f.rows ?? []).map((r) => ({ ...r, actions: (r.actions ?? []).filter((a) => viewAllows(panel, a.k)) })) }); continue; }
    if (f.t === 'btn') { if (viewAllows(panel, f.k)) out.push(f); continue; }
    if (f.t === 'pop') { if (f.items?.length && f.items.every((it) => viewAllows(panel, it.k))) out.push(f); continue; }
    if ((f.k === 'filter' && panel === 'hierarchy') || (f.k === 'ifilter' && panel === 'inspector')) { out.push(f); continue; }
    out.push({ ...f, disabled: true });
  }
  return out;
}
/** The line at the top of each read-only panel. */
export const VIEW_NOTE = { t: 'info', k: 'viewonly', label: '', value: 'read-only: you can look here; changing things needs build rights',
  hint: 'what things are called and what they are made of, as the agents\' inspect and hierarchy tools read them. Nothing you do here changes the world' };
