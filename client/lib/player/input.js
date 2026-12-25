// Browser lifetime/focus boundary shared by keyboard, touch, and gamepad.
import { bus } from '../base.js';
import { isOverlayOpen } from '../ui/ui.js';
import { createPadInput, actions, commandIs, keyLabel, moveLabel, isMac, PAD_LABELS, PAD_ACTIONS, TOUCH_LABELS, XR_LABELS } from '../../../shared/input.js';

/** Held key codes. Only this module and shared/input.js read it: everyone else reads readActions() (test/shared/input-test.ts guards it). */
export const keys = new Set();
export const touchState = { moveX: 0, moveZ: 0, rise: false, dive: false, lookId: null, lastX: 0, lastY: 0 };
/** The headset's locomotion, written by xr.js each XR frame: left stick (fwd/strafe), right A (jump), head pitch. */
export const xrIntent = { fwd: 0, strafe: 0, jump: false, active: false, pitchDown: 0 };
/** A session starts or ends with the whole intent neutral: the drive systems run before updateXR, so a stick or A held as
 *  the last session ended must not reach the new session's first frame (it ejected a seat, stood up a limp body). The one
 *  writer of xrIntent.active (test/shared/input-test.ts guards it). */
export function setXrSession(on) { Object.assign(xrIntent, { fwd: 0, strafe: 0, jump: false, pitchDown: 0, active: !!on }); }
export let activeInput = 'keyboard';
const padInput = createPadInput();
let available = () => true;
let pad = padInput.sample([]);
export function setInputAvailable(fn) { available = fn; }
export const typing = () => Boolean(document.activeElement?.closest(
  'input, textarea, select, [contenteditable]:not([contenteditable="false"]), [role="dialog"][aria-modal="true"], dialog[open]'));
export const inputBlocked = () => !available() || document.hidden || !document.hasFocus() || typing() || isOverlayOpen();
export function noteInput(kind) {
  if (kind === activeInput) return;
  activeInput = kind;
  bus.emit('input-device', kind);
}
let dirty = false;
const held = () => keys.size || touchState.moveX || touchState.moveZ || touchState.rise || touchState.dive || touchState.lookId !== null;
export function clearInput() {
  if (!dirty && !held()) return;
  dirty = false;
  keys.clear();
  touchState.moveX = touchState.moveZ = 0; touchState.rise = touchState.dive = false; touchState.lookId = null;
  padInput.clear(); pad = padInput.sample([]);
  bus.emit('input-clear');
}
addEventListener('keydown', (e) => {
  if (inputBlocked() || commandIs(e, 'panel:chat')) return;   // Enter opens chat (controller.js), it is never held
  if (e.code === 'Space') e.preventDefault();   // the page scrolls on Space otherwise
  if (!(e.ctrlKey || e.metaKey) || e.code === 'ControlLeft' || e.code === 'ControlRight') keys.add(e.code);   // a Ctrl/Cmd chord is the browser's
});
addEventListener('keyup', (e) => keys.delete(e.code));
addEventListener('blur', clearInput);
addEventListener('pagehide', clearInput);
addEventListener('gamepaddisconnected', () => { clearInput(); noteInput('keyboard'); });
document.addEventListener('visibilitychange', clearInput);
document.addEventListener('focusin', () => { if (inputBlocked()) clearInput(); });
bus.on('net', net => { if (!net.joined) clearInput(); });

export function pollInput() {
  const blocked = inputBlocked();
  if (blocked) clearInput();
  let pads = [];
  // Missing API, insecure context, or Permissions Policy denial throws SecurityError; retain keyboard/touch.
  try { pads = navigator.getGamepads?.() ?? []; } catch { /* unavailable */ }
  pad = padInput.sample(pads, !blocked);
  if (!blocked) dirty = true;
  if (pad.active) noteInput('gamepad');
  if (!pad.connected && activeInput === 'gamepad') noteInput('keyboard');
  if (pad.edges.cancel) bus.emit('input-action', 'cancel');
  else if (pad.edges.use) bus.emit('input-action', 'use');
  return pad;
}
/** The action state for this frame (shared/input.js actions()). Pass a scratch object on the frame loop; omit for a fresh object. */
export function readActions(out) { return actions(keys, touchState, pad, xrIntent, out); }
export function requestAction(action) {
  if (!inputBlocked()) bus.emit('input-action', action);
}
/** The active input mode: 'vr' during an XR session, otherwise 'keyboard', 'touch', or 'gamepad'. */
export function inputMode() { return xrIntent.active ? 'vr' : activeInput; }
/** What to print for an action on the device in use ('move' is the stick or the walk keys). When the current device
 *  has no button for `id`, returns `fallback` (a click/tap affordance, or '' when omitted). `all` prints every key
 *  ('C / Ctrl'); `mac` formats Mod+ chords as ⌘. */
export function deviceLabel(id, opts = {}) {
  const { all = false, mac = isMac, fallback = '' } = typeof opts === 'string' ? { fallback: opts } : opts;
  const mode = inputMode();
  if (mode === 'vr') return XR_LABELS[id] ?? fallback;
  if (mode === 'gamepad') return PAD_LABELS[PAD_ACTIONS[id]] ?? fallback;
  if (mode === 'touch') return TOUCH_LABELS[id] ?? fallback;
  return (id === 'move' ? moveLabel().keys : keyLabel(id, { all, mac })) || fallback;
}
export function usePrompt() { return deviceLabel('body:use', 'click'); }
export function jumpPrompt() { return deviceLabel('jump', 'jump'); }
export function cancelPrompt() { return deviceLabel('leave', 'Stand'); }
