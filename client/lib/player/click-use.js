import { THREE, camera, canvas } from '../core.js';
import { outOfMyView } from '../edit/my-view.js';
import { componentMapOf, entities, socketsOn, objectOfId } from '../world.js';
import { contextMenu, closeContextMenu } from '../edit/field-panels.js';
import { flashHint } from '../ui/ui.js';
import { xrActive } from '../xr/xr-ask.js';
import { nameOf } from '../ui/entity-names.js';
import { bodyOf } from '../../../shared/components.js';
import { physicsApi } from '../hand-actions.js';
import { actionsOf, useEntity } from '../ui/use-prompt.js';
import { trySitOn } from './local-body.js';
import { walkTo, clampToBounds, releaseMouseCam } from './controller.js';
import { minAimRayDistance } from './mouse-cam.js';

const CLICK_TRAVEL = 5, CLICK_MS = 500, HOVER_MS = 100, NEAR = 0.15;
let hooks = null;
export function initClickUse(h) { hooks = h; }
const off = () => !hooks || hooks.editing?.() || hooks.busy?.() || xrActive();

const occupiableOf = (id) => { for (const x of socketsOn(id)) { const b = bodyOf(x.station); if (b) return b; } return null; };
const canGrab = (id) => !!physicsApi.grabbable(id)?.enabled;

/** What a thing offers, most likely first: [{k, label, run}]. The first is what a left-click does. */
/** spot: where the click landed (the context menu passes it), for "put X on Y" there. */
export function offersOf(id, { spot = null } = {}) {
  const L = componentMapOf(id)?.label, name = typeof L === 'string' && L.trim() ? L.trim().slice(0, 40) : (nameOf(id) ?? id), held = physicsApi.mine().includes(id);
  const near = () => physicsApi.inReach(id), out = [], add = (k, pre, post, run, reach = null) => out.push({ k, label: `${pre}${name}${post}`, parts: [pre, name, post], run, ...(reach ? { reach } : {}) });
  if (held) { add('put', 'put ', ' down', () => physicsApi.put(id)); add('throw', 'throw ', '', () => physicsApi.throw()); }
  const inHand = physicsApi.mine().find((h) => h !== id);
  if (!held && inHand && spot) { const H = componentMapOf(inHand)?.label, hn = typeof H === 'string' && H.trim() ? H.trim().slice(0, 40) : (nameOf(inHand) ?? inHand);
    out.push({ k: 'puton', label: `put ${hn} on ${name}`, parts: [`put ${hn} on `, name, ''], run: () => putAtSpot(inHand, onTop(id, spot)) }); }
  else if (!held && canGrab(id)) add('grab', 'pick up ', '', () => physicsApi.grab(id), near);
  for (const a of actionsOf(id)) add(`use:${a.action}`, `${a.verb} `, a.barred ? ` (${a.barred})` : '', () => useEntity(id, a.action, a.verb), near);
  const seat = occupiableOf(id);
  if (seat) add('sit', `${seat.action ?? 'sit'} on `, '', () => trySitOn(id), near);
  if (!held && componentMapOf(id)?.physics?.kind === 'dynamic') add('punt', 'punt ', '', () => physicsApi.punt(id), () => physicsApi.canPunt(id));
  return out;
}

const ray = new THREE.Raycaster(), ndc = new THREE.Vector2();
const aimMinDist = (raycaster, lock) => minAimRayDistance(raycaster.ray.origin, raycaster.ray.direction, hooks?.myPos?.(), { locked: lock, near: NEAR });

function thingHit(clientX, clientY) {
  const lock = document.pointerLockElement === canvas, r = canvas.getBoundingClientRect();
  if (lock) ndc.set(0, 0); else ndc.set(((clientX - r.left) / r.width) * 2 - 1, -((clientY - r.top) / r.height) * 2 + 1);
  ray.setFromCamera(ndc, camera);
  const minDist = aimMinDist(ray, lock);
  const targets = [];
  const through = (id) => componentMapOf(id)?.clickthrough === true;
  const holding = physicsApi.mine().length > 0;
  for (const [id, o] of entities) if (o && !through(id) && (holding || canGrab(id) || actionsOf(id).length || occupiableOf(id) || physicsApi.mine().includes(id))) targets.push(o);
  if (!targets.length) return null;
  const hit = ray.intersectObjects(targets, true).find((h) => h.distance > minDist && !outOfMyView(h.object));
  if (!hit) return null;
  let root = hit.object;
  while (root && !root.userData.entityId) root = root.parent;
  return root ? { id: objectOfId(root.userData.entityId), distance: hit.distance } : null;
}
/** The nearest thing under the pointer that offers something: its id (a part's object), or null. */
export function thingAt(clientX, clientY) {
  return thingHit(clientX, clientY)?.id ?? null;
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
  const minDist = aimMinDist(aimRay, lock);
  const mine = new Set(physicsApi.mine()), targets = []; for (const [id, o] of entities) if (o && !mine.has(id)) targets.push(o);
  const h = aimRay.intersectObjects(targets, true).find((x) => x.distance > minDist);
  const feetY = hooks?.myPos?.()?.y ?? 0; aimPlane.constant = -feetY;
  const g = aimRay.ray.intersectPlane(aimPlane, aimHit) && aimRay.ray.origin.distanceTo(aimHit) > minDist ? aimHit.clone() : null;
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
  const lock = document.pointerLockElement === canvas;
  const menuX = lock ? (globalThis.innerWidth ?? 0) / 2 : e.clientX;
  const menuY = lock ? (globalThis.innerHeight ?? 0) / 2 : e.clientY;
  const hit = thingHit(e.clientX, e.clientY), over = hit?.id ?? null, heldNow = physicsApi.mine()[0];
  if (p.b === 2) {
    const person = hooks?.personAt?.(e.clientX, e.clientY) ?? null;
    if (person?.id && (!hit || person.distance < hit.distance)) {
      if (lock) releaseMouseCam();
      hooks.openPersonMenu?.(person.id, menuX, menuY);
      return;
    }
  }
  if (!over && heldNow && p.b === 0) { const spot = aimPoint(e.clientX, e.clientY); void (spot ? putAtSpot(heldNow, spot) : physicsApi.put(heldNow)); return; }
  const canLook = typeof hooks.look === 'function' && hooks.canLook?.() !== false;
  const pickedLook = p.b === 2 && !over && !heldNow && canLook ? (hooks.pickLook?.(e.clientX, e.clientY) ?? null) : null;
  const id = over ?? pickedLook ?? heldNow; if (!id) return;
  const own = offersOf(id), spotted = over && heldNow && (p.b === 2 || !own.length) ? offersOf(id, { spot: aimPoint(e.clientX, e.clientY) }) : null;
  const base = spotted ?? own;
  if (p.b === 0) { if (!base.length) return; void (base[0].reach ? fetchIt(id, base[0]) : base[0].run()); return; }
  const offers = [...base];
  if (canLook && (over || pickedLook || id === heldNow) && hooks.canLookAt?.(id) !== false) {
    const L = componentMapOf(id)?.label, name = typeof L === 'string' && L.trim() ? L.trim().slice(0, 40) : (nameOf(id) ?? id);
    offers.push({ k: 'look', label: `look at ${name}`, parts: ['look at ', name, ''], run: () => hooks.look(id, menuX, menuY) });
  }
  if (!offers.length) return;
  if (lock) releaseMouseCam();
  contextMenu(menuX, menuY, offers.map((o) => ({ k: o.k, label: o.label, parts: o.parts })), (k) => { const o = offers.find((x) => x.k === k); if (o) void (o.reach ? fetchIt(id, o) : o.run()); });
});

export function reticleTarget() {
  if (off()) return null;
  const hit = thingHit(0, 0);
  const person = hooks?.personAt?.(0, 0) ?? null;
  if (person?.id && (!hit || person.distance < hit.distance)) {
    return { kind: 'person', id: person.id, label: `${person.id} (right-click)` };
  }
  if (!hit?.id) return null;
  const own = offersOf(hit.id);
  const heldNow = physicsApi.mine()[0];
  const offers = !own.length && heldNow ? offersOf(hit.id, { spot: aimPoint() }) : own;
  if (!offers.length) return null;
  return { kind: 'thing', id: hit.id, action: offers[0].k, label: offers[0].label };
}

let reticleAt = 0, lastReticle = null;
export function updateReticle(now = performance.now(), { force = false } = {}) {
  const el = typeof document !== 'undefined' ? document.getElementById?.('mouse-reticle') : null;
  const active = document.pointerLockElement === canvas && !off();
  if (!active) {
    if (el) {
      el.classList.remove('on', 'lit');
      const lbl = el.querySelector('.mr-label');
      if (lbl && lbl.textContent) lbl.textContent = '';
    }
    reticleAt = 0; lastReticle = null;
    return null;
  }
  if (!force && now - reticleAt < HOVER_MS) return lastReticle;
  reticleAt = now;
  const target = reticleTarget();
  lastReticle = target;
  if (el) {
    el.classList.add('on');
    el.classList.toggle('lit', !!target);
    const lbl = el.querySelector('.mr-label');
    const text = target?.label ?? '';
    if (lbl && lbl.textContent !== text) lbl.textContent = text;
  }
  return target;
}
document.addEventListener?.('pointerlockchange', () => updateReticle(performance.now(), { force: true }));

let hoverAt = 0, hand = '';
canvas.addEventListener('mousemove', (e) => {
  if (document.pointerLockElement === canvas) { updateReticle(performance.now()); return; }
  const now = performance.now(); if (now - hoverAt < HOVER_MS) return; hoverAt = now;
  const id = !off() && !e.buttons ? thingAt(e.clientX, e.clientY) : null, k = id ? offersOf(id)[0]?.k : null;
  const cur = !k ? '' : k === 'grab' ? 'grab' : k === 'put' ? 'grabbing' : 'pointer';
  if (cur !== hand) { hand = cur; canvas.style.cursor = cur; }
});
export const clickUseApi = { offersOf, thingAt, aimPoint, reticleTarget, updateReticle, close: closeContextMenu, hint: flashHint };
