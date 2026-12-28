// namereveal — when names show over people (Settings ▸ Display), and HOLD to see every name. While held, every nameplate shows
// at full legibility, out to ~60 m (plate-size.js says how), whatever the setting; release, and they ease back. Walls hide names
// even then (nameplate.js _inSight): in a game of hide and seek, a key that shows who is behind it would be cheating (R 12-27).
//
// Sources are independent — the desktop key, the setting Always, a timed pulse from the action list — and the reveal is on
// while ANY of them is; the level ramps from wherever it was, so a quick tap-release-tap never snaps.
//
// THE KEY: N ("names") — no Ctrl/Alt/Meta (Shift+N reveals too), bound nowhere else in the client (Alt is taken three times over, and a bare Alt
// release focuses the menu bar in Windows browsers). Ignored while typing and on autorepeat; released on blur, since
// a keyup never arrives when focus leaves with the key down (mic-toggle.js's stuck-key class).
import { revealRamp, revealEase } from './plate-size.js';
import { register } from '../ui/actions.js';
import { commandIs, keyLabel } from '../../../shared/input.js';

const sources = new Set();
let held = false, t0 = -1e9, k0 = 0;
const nowMs = () => performance.now();

const rawAt = (now) => revealRamp(held, t0, k0, now);

/** Turn one source on or off. The level continues from where it is. */
export function setReveal(source, on, now = nowMs()) {
  if (on) sources.add(source); else sources.delete(source);
  const want = sources.size > 0;
  if (want === held) return;
  k0 = rawAt(now); t0 = now; held = want;
}
/** The eased reveal level every plate reads this frame, 0..1. */
export const revealLevel = (now = nowMs()) => revealEase(rawAt(now));
export const revealHeld = () => held;
export const revealSources = () => [...sources];

/** When a name shows: to 60 m, to 30 m (as it was before there was a choice), only over somebody you look at, or not at all. */
export const NAMES = Object.freeze({ always: 'Always', range: 'In range', looking: 'When looking at someone', never: 'Never' });
export const NAMES_DEFAULT = 'range';
export const NAMES_LS = 'ew-names', ALWAYS_LS = 'ew-names-always';   // the second is the older switch: "1" was Always
const lsGet = (k) => { try { return globalThis.localStorage?.getItem(k); } catch { return null; } };
const stored = () => { const v = lsGet(NAMES_LS); return Object.hasOwn(NAMES, v ?? '') ? v : lsGet(ALWAYS_LS) === '1' ? 'always' : NAMES_DEFAULT; };
let mode = stored();
export const namesMode = () => mode;
export function setNamesMode(v) {
  if (!Object.hasOwn(NAMES, v)) return;
  mode = v;
  try { globalThis.localStorage?.setItem(NAMES_LS, v); } catch { /* private mode */ }
  setReveal('always', v === 'always');
}
if (mode === 'always') setReveal('always', true);

let pulseTimer = null;
function pulseReveal(ms = 2000) {
  setReveal('pulse', true);
  clearTimeout(pulseTimer);
  pulseTimer = setTimeout(() => setReveal('pulse', false), ms);
}

const TEXT_INPUT = /^(text|search|url|email|password|number|tel|)$/i;
export const typingTarget = () => {
  const el = globalThis.document?.activeElement;
  if (!el) return false;
  if (el.isContentEditable) return true;
  if (el.tagName === 'TEXTAREA') return true;
  return el.tagName === 'INPUT' && TEXT_INPUT.test(el.type ?? '');
};
export const revealKeyDown = (e) => commandIs(e, 'key:names') && !e.repeat && !e.ctrlKey && !e.metaKey && !e.altKey && !typingTarget();

if (typeof addEventListener === 'function') {
  addEventListener('keydown', (e) => { if (revealKeyDown(e)) setReveal('key', true); });
  addEventListener('keyup', (e) => { if (commandIs(e, 'key:names')) setReveal('key', false); });
  addEventListener('blur', () => setReveal('key', false));
}

register({ id: 'key:names', title: 'show every name (hold)', key: keyLabel('key:names'), group: 'view',
  keywords: ['names', 'nameplates', 'labels', 'tags', 'who', 'reveal'],
  detail: `hold ${keyLabel('key:names')} — everybody's name, further off than usual`, run: () => pulseReveal(2000) });
