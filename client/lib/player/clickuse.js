import { THREE, camera, canvas } from '../core.js';
import { outOfMyView } from '../edit/myview.js';
import { bagOf, entities, socketsOn, objectOfId } from '../world.js';
import { contextMenu, closeContextMenu } from '../edit/fieldpanels.js';
import { flashHint } from '../ui/ui.js';
import { xrActive } from '../xr/xrask.js';
import { nameOf } from '../ui/plainwords.js';
import { bodyOf } from '../../../shared/components.js';
import { bookNow } from '../../../shared/book.js';
import { physicsApi } from '../thingphysics.js';
import { actionsOf, useThing } from '../ui/useprompt.js';
import { trySitOn } from './localbody.js';
import { walkTo, clampToBounds } from './controller.js';
import { askedAt } from './spots.js';

const CLICK_TRAVEL = 5, CLICK_MS = 500, HOVER_MS = 100, NEAR = 0.15;
let hooks = null;
export function initClickUse(h) { hooks = h; }
const off = () => !hooks || hooks.editing?.() || hooks.busy?.() || xrActive();

const isBag = (v) => v != null && typeof v === 'object' && !Array.isArray(v);
const occupiableOf = (id) => { for (const x of socketsOn(id)) { const b = bodyOf(x.station); if (b) return b; } return null; };
const canGrab = (id) => !!physicsApi.grabbable(id)?.enabled;

/** What a thing offers, most likely first: [{k, label, run}]. The first is what a left-click does. */
/** spot: where the click landed (the context menu passes it), for "put X on Y" there. */
export function offersOf(id, { spot = null } = {}) {
  const L = bagOf(id)?.label, name = typeof L === 'string' && L.trim() ? L.trim().slice(0, 40) : (nameOf(id) ?? id), held = physicsApi.mine().includes(id);
  const near = () => physicsApi.inReach(id), out = [], add = (k, pre, post, run, reach = null) => out.push({ k, label: `${pre}${name}${post}`, parts: [pre, name, post], run, ...(reach ? { reach } : {}) });
  if (held) { add('put', 'put ', ' down', () => physicsApi.put(id)); add('throw', 'throw ', '', () => physicsApi.throw()); }
  const inHand = physicsApi.mine().find((h) => h !== id);
  if (!held && inHand && spot) { const H = bagOf(inHand)?.label, hn = typeof H === 'string' && H.trim() ? H.trim().slice(0, 40) : (nameOf(inHand) ?? inHand);
    out.push({ k: 'puton', label: `put ${hn} on ${name}`, parts: [`put ${hn} on `, name, ''], run: () => putAtSpot(inHand, onTop(id, spot)) }); }
  else if (!held && canGrab(id)) add('grab', 'pick up ', '', () => physicsApi.grab(id), near);
  for (const a of actionsOf(id)) add(`use:${a.action}`, `${a.verb} `, a.barred ? ` (${a.barred})` : '', () => useThing(id, a.action, a.verb), near);
  if (bookNow(bagOf(id)?.book)) add('read', 'read ', '', () => import('../ui/book-reader.js').then((m) => m.openReader(id, { focus: true })), near);
  const seat = occupiableOf(id);
  if (seat) add('sit', `${seat.action ?? 'sit'} on `, '', () => trySitOn(id), near);
  if (!held && bagOf(id)?.physics?.kind === 'dynamic') add('punt', 'punt ', '', () => physicsApi.punt(id), () => physicsApi.canPunt(id));
  return out;
}

const ray = new THREE.Raycaster(), ndc = new THREE.Vector2();
/** The nearest thing under the pointer that offers something, and where on it: {id (a part's object), distance, hit}, or null. */
function hitAt(clientX, clientY) {
  const lock = document.pointerLockElement === canvas, r = canvas.getBoundingClientRect();
  if (lock) ndc.set(0, 0); else ndc.set(((clientX - r.left) / r.width) * 2 - 1, -((clientY - r.top) / r.height) * 2 + 1);
  ray.setFromCamera(ndc, camera);
  const targets = [];
  const through = (id) => bagOf(id)?.clickthrough === true;
  const holding = physicsApi.mine().length > 0;
  for (const [id, o] of entities) if (o && !through(id) && (holding || canGrab(id) || actionsOf(id).length || occupiableOf(id) || physicsApi.mine().includes(id))) targets.push(o);
  if (!targets.length) return null;
  const hit = ray.intersectObjects(targets, true).find((h) => h.distance > NEAR && !outOfMyView(h.object));
  let root = hit?.object;
  while (root && !root.userData.entityId) root = root.parent;
  return root ? { id: objectOfId(root.userData.entityId), distance: hit.distance, hit: { object: hit.object, point: hit.point, from: ray.ray.origin.clone() } } : null;
}
export const thingAt = (clientX, clientY) => hitAt(clientX, clientY)?.id ?? null;
/** Its offers, with the one first that the spot asks for: the left click's, and the top of the menu. */
function offersAt({ id, hit }, offers = offersOf(id)) {
  const action = askedAt(bagOf(id), id, hit), o = action ? offers.find((x) => x.k === `use:${action}`) : null;
  return o ? [o, ...offers.filter((x) => x !== o)] : offers;
}

const WALK_MAX = 14;
async function fetchIt(id, offer) {
  const reach = offer.reach ?? (() => physicsApi.inReach(id));
  if (reach()) return offer.run();
  const w = physicsApi.whereFromMe(id); if (!w) return offer.run();
  if (w.flat > WALK_MAX) { flashHint(`${nameOf(id) ?? id} is ${w.flat.toFixed(0)} m away — too far to walk over for it; go closer`, 3800, 'attn'); return null; }
  const why = await walkTo(w.at[0], w.at[2], { until: reach });
  if (why === 'arrived' && reach()) return offer.run();
  if (why === 'blocked' || why === 'timeout' || why === 'arrived') flashHint(`couldn't get to ${nameOf(id) ?? id}: something is in the way`, 3800, 'attn');
  return null;
}
const aimRay = new THREE.Raycaster(), aimNdc = new THREE.Vector2(), aimPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0), aimHit = new THREE.Vector3();
let lastXY = null;
canvas.addEventListener('mousemove', (e) => { lastXY = [e.clientX, e.clientY]; });
export function aimPoint(clientX = lastXY?.[0], clientY = lastXY?.[1]) {
  const lock = document.pointerLockElement === canvas, r = canvas.getBoundingClientRect();
  if (lock) aimNdc.set(0, 0); else if (clientX == null) return null; else aimNdc.set(((clientX - r.left) / r.width) * 2 - 1, -((clientY - r.top) / r.height) * 2 + 1);
  aimRay.setFromCamera(aimNdc, camera);
  const mine = new Set(physicsApi.mine()), targets = []; for (const [id, o] of entities) if (o && !mine.has(id)) targets.push(o);
  const h = aimRay.intersectObjects(targets, true).find((x) => x.distance > NEAR);
  const feetY = hooks?.myPos?.()?.y ?? 0; aimPlane.constant = -feetY;
  const g = aimRay.ray.intersectPlane(aimPlane, aimHit) ? aimHit.clone() : null;
  const p = h && (!g || h.distance < aimRay.ray.origin.distanceTo(g)) ? h.point : g;
  return p ? [p.x, p.y, p.z] : null;
}
function onTop(id, spot) {
  const o = entities.get(id); if (!o) return spot; const b = new THREE.Box3().setFromObject(o); if (b.isEmpty()) return spot;
  const c = (v, lo, hi) => (hi - lo < 0.1 ? (lo + hi) / 2 : Math.min(hi - 0.05, Math.max(lo + 0.05, v)));
  return [c(spot[0], b.min.x, b.max.x), Math.max(spot[1], b.max.y), c(spot[2], b.min.z, b.max.z)];
}
async function putAtSpot(id, spot) {
  { const [x, z] = clampToBounds(spot[0], spot[2], 0); if (x !== spot[0] || z !== spot[2]) { flashHint("that's past the edge of this world", 3200, 'attn'); return null; } }
  if (!physicsApi.canPutAt(spot[0], spot[1], spot[2])) {
    const me = hooks?.myPos?.(); const flat = me ? Math.hypot(spot[0] - me.x, spot[2] - me.z) : Infinity;
    if (flat > WALK_MAX) { flashHint(`that spot is ${flat.toFixed(0)} m away — too far to carry it over; go closer`, 3800, 'attn'); return null; }
    const why = await walkTo(spot[0], spot[2], { until: () => physicsApi.canPutAt(spot[0], spot[1], spot[2]) });
    if (why === 'cancelled') return null;
    if (!physicsApi.canPutAt(spot[0], spot[1], spot[2])) { flashHint(`couldn't get close enough to set it down there`, 3800, 'attn'); return null; }
  }
  return physicsApi.put(id, [spot[0], spot[2]]);
}
let press = null;
canvas.addEventListener('mousedown', (e) => { press = (e.button === 0 || e.button === 2) && !off() ? { x: e.clientX, y: e.clientY, t: performance.now(), b: e.button } : null; });
addEventListener('mouseup', (e) => {
  const p = press; press = null;
  if (!p || e.button !== p.b || off() || Math.hypot(e.clientX - p.x, e.clientY - p.y) > CLICK_TRAVEL || performance.now() - p.t > CLICK_MS) return;
  const at = hitAt(e.clientX, e.clientY), over = at?.id ?? null, heldNow = physicsApi.mine()[0];
  if (p.b === 2) {
    const person = hooks?.personAt?.(e.clientX, e.clientY) ?? null;
    if (person?.id && (!at || person.distance < at.distance)) {
      hooks.openPersonMenu?.(person.id, e.clientX, e.clientY);
      return;
    }
  }
  if (!over && heldNow && p.b === 0) { const spot = aimPoint(e.clientX, e.clientY); void (spot ? putAtSpot(heldNow, spot) : physicsApi.put(heldNow)); return; }
  const canInspect = typeof hooks.inspect === 'function' && hooks.canInspect?.() !== false;
  const pickedInspect = p.b === 2 && !over && !heldNow && canInspect && document.pointerLockElement !== canvas ? (hooks.pickInspect?.(e.clientX, e.clientY) ?? null) : null;
  const id = over ?? pickedInspect ?? heldNow; if (!id) return;
  const own = offersOf(id), spotted = over && heldNow && (p.b === 2 || !own.length) ? offersOf(id, { spot: aimPoint(e.clientX, e.clientY) }) : null;
  const base = at ? offersAt(at, spotted ?? own) : own;
  if (p.b === 0) { if (!base.length) return; void (base[0].reach ? fetchIt(id, base[0]) : base[0].run()); return; }
  const offers = [...base];
  if (canInspect && (over || pickedInspect || id === heldNow) && hooks.canInspectThing?.(id) !== false) {
    const L = bagOf(id)?.label, name = typeof L === 'string' && L.trim() ? L.trim().slice(0, 40) : (nameOf(id) ?? id);
    offers.push({ k: 'inspect', label: `inspect ${name}`, parts: ['inspect ', name, ''], run: () => hooks.inspect(id) });
  }
  if (!offers.length) return;
  contextMenu(e.clientX, e.clientY, offers.map((o) => ({ k: o.k, label: o.label, parts: o.parts })), (k) => { const o = offers.find((x) => x.k === k); if (o) void (o.reach ? fetchIt(id, o) : o.run()); });
});
let hoverAt = 0, hand = '';
canvas.addEventListener('mousemove', (e) => {
  const now = performance.now(); if (now - hoverAt < HOVER_MS) return; hoverAt = now;
  const at = !off() && !e.buttons ? hitAt(e.clientX, e.clientY) : null, k = at ? offersAt(at)[0]?.k : null;
  const cur = !k ? '' : k === 'grab' ? 'grab' : k === 'put' ? 'grabbing' : 'pointer';
  if (cur !== hand) { hand = cur; canvas.style.cursor = cur; }
});
/** A headset's trigger on a spot of a thing (main.js 'xr:use'): that use when it is within the wearer's reach, else a word. It never walks its
 *  wearer. False when the thing doesn't offer it. */
function useAt(id, action) {
  const o = offersOf(id).find((x) => x.k === `use:${action}`); if (!o) return false;
  if (o.reach()) void o.run(); else flashHint(`${nameOf(id) ?? id} is out of reach: step closer`, 3800, 'attn');
  return true;
}
export const clickUseApi = { offersOf, thingAt, useAt, aimPoint, close: closeContextMenu, hint: flashHint };
