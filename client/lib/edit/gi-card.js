// gi-card — a GI volume's card: where its stored bake stands, and the button that bakes and stores one (render/gi.js storeBake;
// docs/design/STORED-GI-BAKE.md). A person's press is the only thing that ever writes a bake.
import { CONFIG, bus } from '../base.js';
import { sendRequest } from '../net.js';
import { toast } from '../ui/ui.js';
import { storeBake, storedStatus } from '../render/gi.js';
import { registerHandler, registerLive } from './inspect.js';

const write = (id) => (bake, more) => sendRequest('set', { id, component: 'gi-volume', value: { bake }, merge: true, ...more });
async function upload(bytes) {
  const r = await fetch('/upload?as=gi-bake', { method: 'POST', body: bytes, headers: CONFIG.token ? { authorization: `Bearer ${CONFIG.token}` } : {} });
  if (!r.ok) throw new Error(await r.text()); return (await r.json()).bake;
}
registerLive(() => ({ giStored: storedStatus }));
registerHandler('gi', (id, _obj, k, _v, opts) => {
  if (k !== 'store' || opts?.live) return false;
  toast('baking the room’s light, a probe a frame…', 'info', 5000);
  void storeBake(id, { write: write(id), upload }).then((r) => { toast(r.say, r.ok ? 'info' : 'warn', 8000); bus.emit('gi-stored', id); });
  return true;
});
