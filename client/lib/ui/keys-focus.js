// keys-focus.js — who has the keys when nobody is typing: the world, or a control somebody reached without the mouse.

// not :focus-visible: Chrome turns that on for a clicked button too, at the next key pressed (measured), and then one click
// on the dock would leave Tab and Enter with the dock for good
let byPointer = false, reached = null;
if (typeof document !== 'undefined') {
  document.addEventListener('pointerdown', () => { byPointer = true; }, true);
  document.addEventListener('keydown', () => { byPointer = false; }, true);
  document.addEventListener('focusin', (e) => { reached = byPointer ? null : e.target; }, true);
}
/** The control reached by keyboard or screen reader, or null. Its Tab, Enter and Space are its own; one merely clicked
 *  leaves them to the world (Tab hides the panels, Enter opens chat). */
export function focusedControl() {
  const a = document.activeElement;
  return a && a === reached && a !== document.body && a.tagName !== 'CANVAS' ? a : null;
}
/** Hand the keys to the world. On its canvas a screen reader passes them through (role=application); on the bare page it
 *  would read them as its own shortcuts. With no canvas (the lite client) `field` only lets go. */
export function focusWorld(field = document.activeElement) {
  const world = document.querySelector('canvas[role="application"]');
  if (world) world.focus({ preventScroll: true }); else field?.blur?.();
}
