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
  hint: 'Pictures and sounds can link to other websites. Media files on trusted big hosts always play (one list per kind: YouTube, Twitch, Vimeo, SoundCloud, VRCDN and the like for sound; Imgur, Dropbox, GitHub Pages and the like for pictures) (a page link, like a YouTube watch URL, is not playable yet). Any other site sees your address when your browser fetches from it, so links to them play only if this is on. Off by default; only your browser is affected.',
};
