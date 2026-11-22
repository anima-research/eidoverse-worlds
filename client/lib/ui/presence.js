import { bus } from '../base.js';

export const STATES = ['present', 'away', 'busy'];
const AWAY_S = 180;
let manual = null;
let auto = 'present';
let lastInput = performance.now();

export const presence = () => manual ?? auto;
export function setPresence(s) {
  manual = (s === 'away' || s === 'busy') ? s : null;
  emit();
}
let last = null;
function emit() { const v = presence(); if (v !== last) { last = v; bus.emit('presence:me', v); } }

const seen = () => { lastInput = performance.now(); if (auto !== 'present') { auto = 'present'; emit(); } };
export const markActive = seen;   // for inputs that never reach the DOM (XR sticks and buttons)
for (const ev of ['pointerdown', 'keydown', 'pointermove']) addEventListener(ev, seen, { passive: true });
// coming back to the tab counts as input: without seen(), the next tick read the old lastInput and went away again
document.addEventListener('visibilitychange', () => { if (document.hidden) { auto = 'away'; emit(); } else seen(); });
setInterval(() => { if (!document.hidden && performance.now() - lastInput > AWAY_S * 1000 && auto !== 'away') { auto = 'away'; emit(); } }, 5000);
