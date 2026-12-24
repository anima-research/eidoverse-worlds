import { THREE } from '../core.js';
import { bags, bagOf, entities, objectOfId } from '../world.js';
import { outOfMyView } from '../edit/my-view.js';
import { bus } from '../base.js';
import { register as registerAction } from './actions.js';
import { xrActive } from '../xr/xr-ask.js';
import { nameOf, plain } from './entity-names.js';
import { sendRequest } from '../net.js';
import { requestWithBody } from '../hand-actions.js';
import { flashHint } from './ui.js';
import { usePrompt } from '../player/input.js';
import { html } from './markup.js';
import * as OP from '../../../shared/requests.js';
import { commandIs, keyLabel } from '../../../shared/input.js';

import { USE_REACH } from '../../../shared/protocol/phys-const.js';
export { USE_REACH };
let hooks = null;
export function initUsePrompt(h) { hooks = h; }

const isBag = (v) => v != null && typeof v === 'object' && !Array.isArray(v);
const _v = new THREE.Vector3(), _d = new THREE.Vector3();
const _b = new THREE.Box3(), _pb = new THREE.Box3();
// R2: an object with parts (shared/protocol/objects.js) is reached at the nearest point of its origin and its shape: its
// own model and every part's, nested ones too, but not another object riding it. One with no parts is reached at its origin.
function reachPoint(obj, me, at, id) {
  _b.makeEmpty(); let parts = 0;
  const add = (m) => { if (!m.isMesh || !m.geometry || m.userData?.isGizmo) return; if (!m.geometry.boundingBox) m.geometry.computeBoundingBox();
    m.updateWorldMatrix(true, false); _b.union(_pb.copy(m.geometry.boundingBox).applyMatrix4(m.matrixWorld)); };
  const visit = (o) => { for (const c of o.children) { const cid = c.userData?.entityId;
    if (cid != null && objectOfId(cid) !== String(id)) continue;
    if (cid != null) parts++;
    add(c); visit(c); } };
  add(obj); visit(obj);
  if (!parts || _b.isEmpty()) return at;
  return _b.expandByPoint(at).clampPoint(me, at);
}
/** What E would use now: {id, action, verb, barred?} or null. */
export function usable() {
  if (!hooks || hooks.editing?.() || hooks.busy?.() || xrActive()) return null;
  const me = hooks.myPos?.(); if (!me) return null;
  let fx = 0, fz = 0;
  if (hooks.camera?.getWorldDirection) { hooks.camera.getWorldDirection(_d); fx = _d.x; fz = _d.z; }
  let best = null, bestS = Infinity;
  for (const [id, bag] of bags()) {
    const rx = bag.reactions; if ((!isBag(rx) || !Object.keys(rx).length) && !isBag(bag.openable)) continue;
    const obj = entities.get(id); if (!obj?.getWorldPosition || outOfMyView(obj)) continue;
    obj.getWorldPosition(_v); reachPoint(obj, me, _v, id);
    const dx = _v.x - me.x, dz = _v.z - me.z, d = Math.hypot(dx, dz);
    if (d > USE_REACH || Math.abs(_v.y - me.y) > 2.5) continue;
    const facing = d > 1e-3 ? (dx * fx + dz * fz) / (d * (Math.hypot(fx, fz) || 1)) : 1;
    const s = d - 0.75 * facing;
    if (s < bestS) { bestS = s; best = id; }
  }
  if (!best) return null;
  const all = actionsOf(best);
  const u = all.find((a) => !a.who) ?? all[0];
  return { id: best, action: u.action, verb: u.verb, ...(u.barred ? { barred: u.barred } : {}) };
}
/** Every action a thing offers (its reactions), in its own order: [{action, verb, who?, barred?}]. */
export function actionsOf(id) {
  const bag = bagOf(id); let rx = bag?.reactions; if (!isBag(rx)) rx = {};
  if (isBag(bag?.openable) && !Object.values(rx).some((h) => h?.kind === 'toggle' && (h.component ?? 'openable') === 'openable')) rx = { open: { kind: 'toggle', component: 'openable', field: 'open' }, ...rx };
  if (!Object.keys(rx).length) return [];
  return Object.keys(rx).map((action) => {
    const h = rx[action] ?? {};
    const comp = h.kind === 'toggle' ? (h.component ?? 'openable') : null;
    const field = h.kind === 'toggle' ? (h.field ?? ((h.component ?? 'openable') === 'openable' ? 'open' : undefined)) : undefined;
    const cur = comp && field && isBag(bag[comp]) ? bag[comp][field] === true : null;
    const verb = comp === 'openable' && field === 'open' ? (cur ? 'close' : 'open') : action;
    const barred = h.kind === 'toggle' && h.unless && isBag(bag[comp]) && bag[comp][h.unless] === true ? h.unless : null;
    return { action, verb, ...(h.who ? { who: h.who } : {}), ...(barred ? { barred } : {}) };
  });
}
/** Use one action of one thing (the mouse: click-use.js). The door's reply. */
export async function useThing(id, action, verb = action) {
  const req = OP.use(id, action), what = `${verb} ${id}`; const r = await requestWithBody(req.verb, req.args);
  if (r && !r.ok && r.refused) { const text = plain(what, r); flashHint(text, 4200, 'attn'); bus.emit('edit-refused', { what, refused: r.refused, text, agentText: text }); }
  bus.emit('use-prompt', { id, action, ok: !!r?.ok });
  return r;
}

/** The hint bar's line for it, or null. */
export function usePromptHint() {
  const u = usable(); if (!u) return null;
  return html`<kbd>${usePrompt()}</kbd> ${u.verb} ${nameOf(u.id) ?? 'it'}${u.barred ? html` <span>(${u.barred})</span>` : ''}`;
}
async function useNearest() {
  const u = usable(); if (!u) return null;
  return useThing(u.id, u.action, u.verb);
}

registerAction({ id: 'body:use', key: keyLabel('body:use'), title: 'use what\'s in front of you (open a door, ring a bell)', keywords: ['use', 'open', 'interact', 'press'], icon: 'hand', group: 'body', run: () => { void useNearest(); } });
bus.on('key', (e) => {
  if (!commandIs(e, 'body:use') || e.repeat || e.ctrlKey || e.metaKey || e.altKey || e.worldHandled || hooks?.editing?.() || hooks?.busy?.()) return;
  void useNearest();
});
bus.on('input-action', (action) => {
  if (action !== 'use') return;
  void useNearest();
});
