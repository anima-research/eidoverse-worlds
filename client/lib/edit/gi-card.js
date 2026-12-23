// gi-card — a GI volume's card: where its bake stands, and the button that bakes and stores one (render/gi.js bakeVolume;
// docs/design/STORED-GI-BAKE.md). A person's press is the only thing that ever writes a bake.
import { CONFIG, bus } from '../base.js';
import { sendRequest } from '../net.js';
import { toast, claimStatus, releaseStatus } from '../ui/ui.js';
import { bakeVolume, bakeStatus, volumeOver, giWork } from '../render/gi.js';
import { registerHandler, registerLive, recordFor } from './inspect.js';

const write = (id) => (bake, more) => sendRequest('set', { id, component: 'gi-volume', value: { bake }, merge: true, ...more });
async function upload(bytes, as = 'gi-bake') {   // or 'gi-lightmap', the file a bake names
  const r = await fetch(`/upload?as=${as}`, { method: 'POST', body: bytes, headers: CONFIG.token ? { authorization: `Bearer ${CONFIG.token}` } : {} });
  if (!r.ok) throw new Error(await r.text()); return (await r.json()).bake;
}
const bake = (id) => { void bakeVolume(id, { write: write(id), upload }).then((r) => toast(r.say, r.ok ? 'info' : 'warn', 8000)); return true; };
// a lamp's card says where the bake it is in stands, and bakes that again: nothing else there leads to the volume
registerLive((id) => ({ gi: () => bakeStatus(id), giOver: () => { const v = recordFor(id)?.light ? volumeOver(id) : null; return v && bakeStatus(v); } }));
registerHandler('gi', (id, _obj, k, _v, opts) => k === 'store' && !opts?.live && bake(id));
registerHandler('light', (id, _obj, k, _v, opts) => { const v = k === 'store' && !opts?.live && volumeOver(id); return v ? bake(v) : false; });
// the status line follows it to the end: a big room takes a while to bake, and a moment more until the new light is on screen
bus.on('gi-status', () => { const w = giWork(); if (w) claimStatus('gi-bake', { priority: 1.5, content: w.showing ? 'light baked, showing it…' : `baking light… ${Math.round(w.baking * 100)}%` }); else releaseStatus('gi-bake'); });
