import { bus, CONFIG } from './base.js';

const lsGet = (k) => { try { return localStorage.getItem(k); } catch { return null; } };
const lsSet = (k, v) => { try { localStorage.setItem(k, v); } catch { /* private mode */ } };
export const UNTRUSTED_KEY = 'eido.allowUntrustedLinks';

export const allowUntrusted = () => lsGet(UNTRUSTED_KEY) === '1';
export function setAllowUntrusted(on) { lsSet(UNTRUSTED_KEY, on ? '1' : '0'); bus.emit('media:trust', { allowUntrusted: !!on }); }
globalThis.addEventListener?.('storage', (e) => { if (e.key === UNTRUSTED_KEY || e.key === null) bus.emit('media:trust', { allowUntrusted: e.newValue === '1' }); });

const muteKey = () => `ew-mymuted-${CONFIG.world ?? ''}`;
let muted = new Set();
try { muted = new Set(JSON.parse(lsGet(muteKey()) ?? '[]')); } catch { }
export const isMineMuted = (id) => muted.has(id);
export function toggleMineMuted(id) { if (muted.has(id)) muted.delete(id); else muted.add(id); lsSet(muteKey(), JSON.stringify([...muted])); bus.emit('media:mute', { id, muted: muted.has(id) }); return muted.has(id); }

export const RIGHTS_WARNING = 'Make sure you own the rights to this before you upload it.';

export const UNTRUSTED_WORDS = {
  label: 'Allow untrusted links',
  hint: 'Load images and audio from hosts outside the trusted list. Those sites will see your IP address. Only affects your browser.',
};
