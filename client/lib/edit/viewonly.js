// Looking without build rights (#161): the Hierarchy and the Inspector open read-only, the way the agents' `hierarchy`
// and `inspect` tools already read a world. One inspector, its writes gated, not a second panel (Godot, Unity and
// Resonite show the same inspector and grey what you may not change). Nothing here writes, and nothing is shown that
// the agents' read verbs don't already show.
import { bus } from '../base.js';

// Read-only follows rights, not a mode: edit/panels.js greys the fields and refuses the writes whenever this client
// may not build (build.js mayEdit). "Viewing" is only whether those two panels are on screen outside build mode, read
// off the frames themselves, so closing them by their × or Tab leaves no stale flag behind.
let onScreen = () => false;
/** Are the Hierarchy and the Inspector on screen outside build mode? */
export const isViewing = () => onScreen();
/** The panels say whether they are on screen (edit/panels.js). */
export function setViewProbe(fn) { onScreen = fn; }
/** Show (true) or hide the two panels outside build mode (client/main.js shows them on 'view-mode'). */
export function setViewing(on) {
  if (!on && !isViewing()) return false;
  bus.emit('view-mode', !!on);
  return !!on;
}
export const toggleViewing = () => setViewing(!isViewing());

/** What someone without build rights may do in each panel: look, find, filter, fold, copy an id, and the switches that
 *  are theirs alone (hide a thing in their own view, mute a sound or a video for themselves). Every other action writes
 *  to the world (or starts a gesture that does), and is refused. An allow-list, so an action added later is refused
 *  until it is named here. */
const LOOK = {
  hierarchy: new Set(['sel', 'wsel', 'find', 'filter', 'open', 'step', 'fold:all-open', 'fold:all-shut', 'myhide', 'myshowall']),
  inspector: new Set(['fold', 'goto', 'ifilter', 'copyid', 'myhide', 'ed:sound.mute', 'ed:video.mute']),
};
const LOOK_PREFIX = { hierarchy: ['hopt:', 'honly:'], inspector: ['selup:'] };
/** The allow-list itself, for a suite that fires every entry (world-card-probe RO3). */
export const lookKeys = () => Object.fromEntries(Object.entries(LOOK).map(([p, s]) => [p, [...s, ...(LOOK_PREFIX[p] ?? []).map((x) => `${x}probe`)]]));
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
      out.push({ ...f, rootDrop: undefined, ...(f.menu ? { menu: f.menu.filter((m) => viewAllows(panel, m.k)) } : {}), rows: (f.rows ?? []).map((r) => ({ ...r, noDrag: true, rename: undefined, offable: false, lockable: false,
        ...(r.menu ? { menu: r.menu.filter((m) => viewAllows(panel, m.k)) } : {}) })) });
      continue;
    }
    if (f.t === 'list') { out.push({ ...f, rows: (f.rows ?? []).map((r) => ({ ...r, actions: (r.actions ?? []).filter((a) => viewAllows(panel, a.k)) })) }); continue; }
    if (f.t === 'pop') { if (f.items?.length && f.items.every((it) => viewAllows(panel, it.k))) out.push(f); continue; }
    if (viewAllows(panel, f.k)) { out.push(f); continue; }   // the filter box, Copy id, your own eye and mutes stay live
    if (f.t === 'btn') continue;
    out.push({ ...f, disabled: true });
  }
  return out;
}
/** The line at the top of each read-only panel. */
export const VIEW_NOTE = { t: 'info', k: 'viewonly', label: '', value: 'read-only: you can look here; changing things needs build rights',
  hint: 'This shows what each thing is called and made of, the same as the agents\' inspect and hierarchy tools see. Nothing you do here changes the world.' };
