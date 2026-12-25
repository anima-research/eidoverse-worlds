// Lightweight device-aware key/affordance labels (no UI/DOM imports, safe for headless & audio modules).
import { keyLabel, moveLabel, isMac, PAD_LABELS, PAD_ACTIONS, TOUCH_LABELS, XR_LABELS } from '../../../shared/input.js';

let device = 'keyboard';
let xrActive = false;

export function setDeviceMode(kind) { device = kind; }
export function setXrDeviceActive(on) { xrActive = !!on; }

/** The active input mode: 'vr' during an XR session, otherwise 'keyboard', 'touch', or 'gamepad'. */
export function inputMode() { return xrActive ? 'vr' : device; }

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
