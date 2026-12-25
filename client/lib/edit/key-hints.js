import { markup, html } from '../ui/markup.js';
import { bus } from '../base.js';
export const KEYHINTS = {
  scrub:         { before: 'drag to change · Shift finer · Ctrl whole numbers · ↑/↓ step (Shift ×10) · click to type', during: '<kbd>Shift</kbd> finer · <kbd>Ctrl</kbd> whole numbers · <kbd>Esc</kbd> puts it back' },
  gizmo:         { before: 'drag a handle · hold Ctrl to snap (10 cm · 5° · 0.1×) · Esc cancels', during: 'hold <kbd>Ctrl</kbd> to snap (10 cm · 5° · 0.1×) · <kbd>Esc</kbd> cancels' },
  meshMove:      { before: 'drag the thing itself · Shift+drag raises and lowers · Esc cancels', during: '<kbd>Shift</kbd> at the grab raises and lowers · <kbd>Esc</kbd> cancels' },
  treeFold:      { before: 'Shift- or Alt-click an arrow opens or closes the whole branch', during: null },
  selectExtend:  { before: 'Ctrl- or Shift-click adds to the selection, and the last one clicked is the active one · Shift-drag on empty space draws a box', during: null },
  treeSelect:    { before: 'Ctrl-click adds or drops one · Shift-click selects every row from the last one clicked to this one (Ctrl+Shift adds them)', during: null },
  undo:          { before: 'Ctrl+Z undo · Ctrl+Shift+Z or Ctrl+Y redo', during: null },
  jsonCommit:    { before: 'Ctrl+Enter commits · Esc reverts', during: null },
  toggleEnabled: { before: 'Alt+Shift+A switches the selection on or off, for everyone (Unity\'s toggle active)', during: null },
  duplicate:     { before: 'Ctrl+D (or Alt+D) duplicates the selection: an independent copy · Save as blueprint for copies a newer version can be offered to (update)', during: null },
  editCamera:    { before: 'camera: drag bare space or Alt+drag to orbit · middle-drag pans · Alt+right-drag or the wheel dollies · F frames the selection', during: null },
  resetTransform: { before: 'Alt+G resets translate · Alt+E rotate · Alt+R scale · Ctrl+G all three (or right-click a channel)', during: null },
  fullscreen:    { before: 'full screen: F11 or this button toggles it; Esc leaves it', during: null },
  toolKeys:      { before: 'Q select · G move · E rotate · R scale · P pivot · G or E again switches world/object axes (scale is always the thing\'s own)', during: null },
  seatTurn:      { before: 'Q / E turn the seat (Shift: a little)', during: '<kbd>Q</kbd> / <kbd>E</kbd> turn · <kbd>Shift</kbd> a little · <kbd>Esc</kbd> done' },
  ghostKeys:     { before: 'while placing: Q / E turn it 15° · , / . size it (Shift: a little) · click places · Esc cancels', during: 'click places · <kbd>Q</kbd> / <kbd>E</kbd> turn · <kbd>,</kbd> / <kbd>.</kbd> size · <kbd>Shift</kbd> a little · <kbd>Esc</kbd> cancels' },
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
