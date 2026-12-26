import * as OP from '../../../shared/requests.js';
import { sendOps, recordFor } from './writes.js';
import { THREE, camera } from '../core.js';
import { bus } from '../base.js';
import { modelName } from '../assets.js';
import { entities, metaOf, bags, componentMapOf, parentIdOf, childrenOf, findPart, objectNameOf } from '../world.js';
import { liveWorldToHostRestPoint, liveDirToHostRestYaw } from '../parts.js';
import { socketsUnder } from '../../../shared/socket-body.js';
import { motionNode } from '../../../shared/protocol/names.js';
import { mouse } from '../player/controller.js';
import { flashHint, html } from '../ui/ui.js';
import { engage, release } from './key-hints.js';
import { keyLabel } from '../../../shared/input.js';
const ESC = keyLabel('cancel');
import { setBuildMode, isBuilding, deselect,
  setInspectorHtml, hideInspector } from './build.js';
import { registerHandler } from './inspect.js';
import { sceneSelect } from '../scene-graph.js';
import { qMul, qFromYaw, qNorm } from '../../../shared/rot.js';

const raycaster = new THREE.Raycaster();

const seatGizmos = new Map();
let seatSel = null;
let seatDrag = null;
let seatArm = null;

export const socketArmed = () => seatArm !== null;
export const socketSelected = () => seatSel !== null;

function makeSeatGizmo() {
  const g = new THREE.Group();
  const mat = new THREE.MeshBasicMaterial({ color: 0xf5c96b, depthTest: false, transparent: true, opacity: 0.9 });
  const seat = new THREE.Mesh(new THREE.OctahedronGeometry(0.07), mat);
  const nose = new THREE.Mesh(new THREE.ConeGeometry(0.03, 0.12, 6), mat);
  nose.position.set(0, 0, 0.16);
  nose.rotation.x = Math.PI / 2;
  g.add(seat, nose);
  g.traverse((o) => { o.raycast = () => {}; o.renderOrder = 9; o.userData.noCamCollide = true; });
  return g;
}

/** Rebuild all markers from the fold. Parented to the host's ROOT in model frame: the anchor's rest spot, which
 *  doesn't swing with a part's motion. */
export function refreshSocketGizmos() {
  for (const [k, { g }] of seatGizmos) { g.parent?.remove(g); seatGizmos.delete(k); }
  if (!isBuilding()) return;
  const hosts = new Set();
  for (const [sid, c] of bags()) if (c?.socket && typeof c.socket === 'object') { const h = parentIdOf(sid); if (h != null) hosts.add(h); }
  for (const id of hosts) {
    const root = entities.get(id);
    if (!root) continue;
    for (const x of socketsOf(id)) {
      const t = componentMapOf(x.id)?.transform ?? {};
      const g = makeSeatGizmo();
      g.position.set(...(Array.isArray(t.pos) ? t.pos : [0, 0, 0]));
      g.quaternion.fromArray(qNorm(t.q) ?? [0, 0, 0, 1]);
      root.add(g);
      seatGizmos.set(x.id, { host: id, slot: x.name, g });
    }
  }
  if (seatSel && !seatGizmos.has(seatSel.sock)) deselectSocket();
  else refreshSeatHighlight();
}
bus.on('comp', ({ type }) => { if ((type === 'socket' || type === 'transform') && isBuilding()) refreshSocketGizmos(); });
bus.on('entity', () => { if (isBuilding()) refreshSocketGizmos(); });

function refreshSeatHighlight() {
  for (const [k, { g }] of seatGizmos) {
    const on = seatSel && k === seatSel.sock;
    g.scale.setScalar(on ? 1.6 : 1);
    g.traverse((o) => o.material?.color.setHex(on ? 0x8fe8c8 : 0xf5c96b));
  }
}

const _spV = new THREE.Vector3();
function pickSeat(ray) {
  camera.getWorldPosition(_saEye);
  let best = null, bestD = Infinity;
  for (const [k, { g }] of seatGizmos) {
    g.getWorldPosition(_spV);
    const tol = Math.min(0.3, 0.06 + _saEye.distanceTo(_spV) * 0.015);
    const d = ray.distanceToPoint(_spV);
    if (d < tol && d < bestD) { bestD = d; best = k; }
  }
  if (!best) return null;
  const { host, slot } = seatGizmos.get(best);
  return { id: host, sock: best, slot };
}

function selectSocket(pick) {
  deselect();
  seatSel = pick;
  refreshSeatHighlight();
  engage('seatTurn');
  const meta = metaOf(pick.id) ?? {};
  const label = String(objectNameOf(pick.id));
  setInspectorHtml(
    html`<span><b>${pick.slot}</b> anchor on <b>${label.slice(0, 24)}</b></span><span style="color:var(--dim)">drag move · <kbd>Q</kbd><kbd>E</kbd> turn · <kbd>Del</kbd> remove · <kbd>${ESC}</kbd> done</span>`);   // one html``: markup + markup would concatenate to a plain (text) string
}
export function deselectSocket() {
  if (seatSel) release();
  seatSel = null; seatDrag = null;
  refreshSeatHighlight();
  hideInspector();
}

export function resetSockets() {
  seatArm = null;
  deselectSocket();
}

const socketsOf = (id) => socketsUnder(String(id), childrenOf, componentMapOf, { all: true });
const poseOps = (sid, pos, q) => [OP.set(sid, 'transform', { pos, q, scale: [1, 1, 1] })];

const _saV = new THREE.Vector3();
const _saEye = new THREE.Vector3();

function partUnderHit(id, root, hitObj) {
  const bag = componentMapOf(id) ?? {};
  const names = new Set();
  for (const key in bag) {
    const n = (key === 'motion' || key.startsWith('motion:')) ? motionNode(key, bag[key])
      : key === 'openable' && typeof bag[key]?.part === 'string' ? bag[key].part
      : key.startsWith('look-at:') ? key.slice(8)
      : null;
    if (n) names.add(n);
  }
  if (!names.size) return null;
  // Walk up from hitObj to root; if we cross a mounted child entity before root, don't attribute its mesh to root's parts
  for (let o = hitObj; o && o !== root; o = o.parent) if (o.userData?.entityId) return null;
  for (let o = hitObj; o && o !== root; o = o.parent) if (names.has(o.name)) return o.name;
  return null;
}

const round3 = (n) => +n.toFixed(3);
function seatFromHit(id, root, hit) {
  const part = partUnderHit(id, root, hit.object);
  const partNode = part ? findPart(root, part) : null;
  const mp = liveWorldToHostRestPoint(root, partNode, hit.point, _saV);
  return { pos: [round3(mp.x), round3(mp.y), round3(mp.z)], part, partNode };
}

export function armSocketPlacement(id) {
  if (!id || !entities.get(id)) return;
  setBuildMode(true, { quiet: true });
  seatArm = id;
  flashHint(html`Click where the occupant goes (arrow faces you) · <kbd>${ESC}</kbd> cancels`, 8000);
}

export function cancelSocketArm() {
  if (!seatArm) return false;
  seatArm = null;
  flashHint('seat placement cancelled');
  return true;
}

function placeSeatAt(e) {
  mouse.set((e.clientX / innerWidth) * 2 - 1, -(e.clientY / innerHeight) * 2 + 1);
  raycaster.setFromCamera(mouse, camera);
  const id = seatArm;
  const root = entities.get(id);
  if (!root) { seatArm = null; return; }
  const hit = raycaster.intersectObject(root, true)[0];
  if (!hit) { flashHint(html`Click on the thing to place the seat, or <kbd>${ESC}</kbd> to cancel`); return; }
  seatArm = null;
  const { pos, part, partNode } = seatFromHit(id, root, hit);
  camera.getWorldPosition(_saEye);
  const yaw = +liveDirToHostRestYaw(root, partNode, _saV.copy(_saEye).sub(hit.point), hit.point).toFixed(3);
  const names = new Set(socketsOf(id).map((x) => x.name));
  let slot = 'seat', n = 2;
  while (names.has(slot)) slot = `seat${n++}`;
  sendOps([OP.addSocket(id, { name: slot, ...(part ? { part } : {}) }, { id: '$seat', pos, q: qFromYaw(yaw).map((v) => +v.toFixed(6)), station: { action: 'sit' } })], { what: 'seat anchor' })
    ?.then?.((r) => { const sid = r?.ids?.$seat; if (sid) { refreshSocketGizmos(); if (seatGizmos.has(sid)) selectSocket({ id, sock: sid, slot }); } });
  flashHint(html`<b>${slot}</b> placed${part ? ' (rides ' + part + ')' : ''} — drag to move · <kbd>Q</kbd><kbd>E</kbd> turn · <kbd>Del</kbd> remove`);
}

/** build.js's mousedown hands seat gestures here FIRST (the mesh a gizmo floats over would otherwise win every click).
 *  Returns true when the press was a seat gesture. */
export function socketMouseDown(e) {
  if (seatArm) { placeSeatAt(e); return true; }
  mouse.set((e.clientX / innerWidth) * 2 - 1, -(e.clientY / innerHeight) * 2 + 1);
  raycaster.setFromCamera(mouse, camera);
  const sp = pickSeat(raycaster.ray);
  if (!sp) return false;
  selectSocket(sp);
  seatDrag = { armed: false, startX: e.clientX, startY: e.clientY };
  return true;
}

/** A selected seat anchor holds the editing keys before things do: true whenever a seat is selected. */
export function socketKeyDown(e) {
  if (!seatSel) return false;
  if (e.code === 'KeyQ') turnSeat(e.shiftKey ? 0.02 : Math.PI / 12);   // keys: seatTurn
  if (e.code === 'KeyE') turnSeat(e.shiftKey ? -0.02 : -Math.PI / 12);   // keys: seatTurn
  if (e.code === 'Delete' || e.code === 'Backspace') removeSeat();   // keys: none — the selected seat anchor's Delete (editor tool key)
  return true;
}

/** Each frame (build.js updateBuild) while a seat drag is armed: the anchor slides along its own host's surfaces. */
export function updateSocketDrag() {
  if (!seatDrag?.armed || !seatSel) return;
  raycaster.setFromCamera(mouse, camera);
  const root = entities.get(seatSel.id);
  if (!root) return;
  const hit = raycaster.intersectObject(root, true)[0];
  if (!hit) return;
  const { pos, part } = seatFromHit(seatSel.id, root, hit);
  seatDrag.pending = { pos, part };
  const g = seatGizmos.get(seatSel.sock)?.g;
  if (g) g.position.set(...pos);
}

function commitSeatDrag() {
  if (!seatDrag?.pending || !seatSel) return;
  const c = recordFor(seatSel.sock); if (!c?.socket) return;
  const { part, ...sock } = c.socket; const p = seatDrag.pending.part;
  sendOps([...poseOps(seatSel.sock, seatDrag.pending.pos, qNorm(c.transform?.q) ?? [0, 0, 0, 1]),
    ...((p ?? null) !== (part ?? null) ? [OP.set(seatSel.sock, 'socket', { ...sock, ...(p ? { part: p } : {}) })] : [])], { what: 'seat move' });
}

function turnSeat(d) {
  if (!seatSel) return;
  const t = recordFor(seatSel.sock)?.transform; if (!t) return;
  sendOps(poseOps(seatSel.sock, Array.isArray(t.pos) ? t.pos : [0, 0, 0], qNorm(qMul(qNorm(t.q) ?? [0, 0, 0, 1], qFromYaw(d))).map((v) => +v.toFixed(6))), { what: 'seat facing' });
}

function removeSeat() {
  if (!seatSel) return;
  sendOps([OP.remove(seatSel.sock)], { what: 'seat removal' });
  deselectSocket();
}

const DRAG_SLOP = 4;
addEventListener('mousemove', (e) => {
  if (seatDrag && !seatDrag.armed
      && Math.hypot(e.clientX - seatDrag.startX, e.clientY - seatDrag.startY) > DRAG_SLOP) {
    seatDrag.armed = true;
  }
});
addEventListener('mouseup', () => {
  if (seatDrag?.armed) commitSeatDrag();
  seatDrag = null;
});


registerHandler('comp', (id, _obj, k) => { if (k !== 'add:seat') return false; armSocketPlacement(id); return true; });
registerHandler('sockets', (id, _obj, k, value) => {
  if (k === 'add') { armSocketPlacement(id); return true; }
  if (k === 'slots') { sceneSelect(value); return true; }
  if (k === 'del') { if (seatSel?.sock === value) deselectSocket(); return false; }
  return false;
});
