// gi-card — a GI volume's card: where its bake stands, and the button that bakes and stores one (render/gi.js bakeVolume;
// docs/design/STORED-GI-BAKE.md). A person's press is the only thing that ever writes a bake.
import { CONFIG } from '../base.js';
import { sendRequest } from '../net.js';
import { toast } from '../ui/ui.js';
import { bakeVolume, bakeStatus } from '../render/gi.js';
import { registerHandler, registerLive } from './inspect.js';

const write = (id) => (bake, more) => sendRequest('set', { id, component: 'gi-volume', value: { bake }, merge: true, ...more });
async function upload(bytes, as = 'gi-bake') {   // or 'gi-lightmap', the file a bake names
  const r = await fetch(`/upload?as=${as}`, { method: 'POST', body: bytes, headers: CONFIG.token ? { authorization: `Bearer ${CONFIG.token}` } : {} });
  if (!r.ok) throw new Error(await r.text()); return (await r.json()).bake;
}
registerLive((id) => ({ gi: () => bakeStatus(id) }));
registerHandler('gi', (id, _obj, k, _v, opts) => {
  if (k !== 'store' || opts?.live) return false;
  void bakeVolume(id, { write: write(id), upload }).then((r) => toast(r.say, r.ok ? 'info' : 'warn', 8000));
  return true;
});
