import { markup, html } from '../ui/markup.js';
import { bus } from '../base.js';
import { keyLabel } from '../../../shared/input.js';

export const isMac = typeof navigator !== 'undefined' && /Mac|iP(hone|ad|od)/.test(navigator.platform || navigator.userAgent || '');
export const MOD = isMac ? '⌘' : 'Ctrl';
export const ALT = isMac ? '⌥' : 'Alt';
export const SHIFT = 'Shift';
const ESC = keyLabel('cancel');
export const modKey = (k) => (isMac ? `${MOD}${k}` : `${MOD}+${k}`);
export const altKey = (k) => (isMac ? `${ALT}${k}` : `${ALT}+${k}`);

export const KEYHINTS = {
  scrub:          { before: `drag to change · ${SHIFT} finer · ${MOD} whole numbers · ↑/↓ step (${SHIFT} ×10) · click to type`, during: `<kbd>${SHIFT}</kbd> finer · <kbd>${MOD}</kbd> whole numbers · <kbd>${ESC}</kbd> reverts` },
  gizmo:          { before: `drag a handle · hold ${MOD} to snap (10 cm · 5° · 0.1×) · ${ESC} cancels`, during: `<kbd>${MOD}</kbd> snaps (10 cm · 5° · 0.1×) · <kbd>${ESC}</kbd> cancels` },
  meshMove:       { before: `drag the thing · ${SHIFT}+drag raises/lowers · ${ESC} cancels`, during: `<kbd>${SHIFT}</kbd>+drag raises/lowers · <kbd>${ESC}</kbd> cancels` },
  treeFold:       { before: `${SHIFT}- or ${ALT}-click an arrow to expand or collapse the branch`, during: null },
  selectExtend:   { before: `${MOD}- or ${SHIFT}-click adds to selection (last clicked is active) · ${SHIFT}-drag empty space for box select`, during: null },
  treeSelect:     { before: `${MOD}-click toggles a row · ${SHIFT}-click selects a range (${MOD}+${SHIFT} adds)`, during: null },
  undo:           { before: `${modKey('Z')} undo · ${isMac ? '⌘⇧Z' : 'Ctrl+Shift+Z'} or ${modKey('Y')} redo`, during: null },
  jsonCommit:     { before: `${modKey('Enter')} commits · ${ESC} reverts`, during: null },
  toggleEnabled:  { before: `${ALT}+${SHIFT}+A toggles selection on or off for everyone`, during: null },
  duplicate:      { before: `${modKey('D')} (or ${altKey('D')}) makes an independent copy · use Save as blueprint for updatable copies`, during: null },
  editCamera:     { before: `Camera: drag empty space or ${ALT}+drag to orbit · middle-drag pans · wheel or ${ALT}+right-drag zooms · F frames selection`, during: null },
  resetTransform: { before: `${altKey('G')} resets position · ${altKey('E')} rotation · ${altKey('R')} scale · ${modKey('G')} all three`, during: null },
  fullscreen:     { before: `Toggle fullscreen (F11); ${ESC} exits`, during: null },
  toolKeys:       { before: `Q select · G move · E rotate · R scale · P pivot · G/E again switches world/object axes`, during: null },
  seatTurn:       { before: `Q / E turn the seat (${SHIFT}: fine)`, during: `<kbd>Q</kbd> / <kbd>E</kbd> turn · <kbd>${SHIFT}</kbd> fine · <kbd>${ESC}</kbd> done` },
  ghostKeys:      { before: `While placing: Q / E turn 15° · , / . resize (${SHIFT}: fine) · click places · ${ESC} cancels`, during: `click places · <kbd>Q</kbd> / <kbd>E</kbd> turn · <kbd>,</kbd> / <kbd>.</kbd> resize · <kbd>${SHIFT}</kbd> fine · <kbd>${ESC}</kbd> cancels` },
};
/** Put a gesture's keys on the status line while you're doing it. `note` (text), if given, leads them and stays said for
 *  the whole gesture. */
export function engage(id, note = null) { const h = KEYHINTS[id]?.during; if (h) bus.emit('keyhint', note ? html`${note} · ${markup(h)}` : markup(h)); }
/** Give the status line back. */
export function release() { bus.emit('keyhint', null); }
/** Esc while a value is being dragged: `undo` runs, once, and the key does nothing else. Returns the way to stop listening. */
export function onEscape(undo) {
  const heard = (e) => { if (e.key !== 'Escape') return; e.stopImmediatePropagation(); e.preventDefault(); stop(); undo(); };
  const stop = () => document.removeEventListener('keydown', heard, true);
  document.addEventListener('keydown', heard, true);
  return stop;
}
/** A tooltip with the gesture's keys appended. */
export const withKeys = (title, id) => { const b = KEYHINTS[id]?.before; return !b ? title ?? '' : title ? `${title}\n${b}` : b; };
