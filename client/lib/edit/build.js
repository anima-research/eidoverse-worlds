import { svg as iconSvg } from '../ui/icons.js';
import * as OP from '../../../shared/requests.js';
import { LIGHT_DEFAULTS } from '../../../shared/components.js';
import { THREE, scene, camera, canvas } from '../core.js';
import { bus, report } from '../base.js';
import { loadGLB, libLabels, modelName } from '../assets.js';
import { makeLightGizmo } from '../render/lightgizmo.js';
import { discardObject, discardNow } from '../render/discard.js';
import { entities, metaOf, bagOf, onEditHold } from '../world.js';
import { reindexCollider } from '../colliders.js';
import { heightAt } from '../terrain.js';
import { net, sendDrag } from '../net.js';
import { scaleOf } from '../../../shared/scale3.js';
import { MESH_DEFAULT, ghostMeshSize } from '../meshdefaults.js';
import { engage, release } from './keyhints.js';
import { myState, mouse, setPointerClaim, setBuildingProbe } from '../player/controller.js';
import { flashHint, collapseAll, panelFrame, html, claimStatus, releaseStatus } from '../ui/ui.js';
import { paint, escapeHtml } from '../ui/markup.js';
import { pushHostHook } from '../render/autohooks.js';
import { clickable } from './selectmask.js';
import { outOfMyView } from './myview.js';
import * as Sel from './selection.js';
import * as MM from './multimove.js';   // the rest of the selection follows a mesh drag (R, gym 10-17 21:40)
import { claimEscape } from '../ui/windows.js';
import { isOwner } from '../../../shared/protocol/roles.js';
import { currentTool as structureTool, setTool as setStructureTool } from './structure_ui.js';
import { state } from '../state.js';
import * as Edits from './writes.js';
import { refreshSocketGizmos, resetSockets, armSocketPlacement, socketArmed, socketSelected,
  cancelSocketArm, deselectSocket, socketMouseDown, socketKeyDown, updateSocketDrag } from './socketedit.js';

const raycaster = new THREE.Raycaster();
const groundPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
const _hit = new THREE.Vector3();

let ghost = null;
let ghostAsk = 0;
let pendingAsk = 0;
const holdPending = () => pendingAsk !== 0 && pendingAsk === ghostAsk;
let pickAsk = 0;
let selected = null;
let dragging = null;

let buildMode = false;
export const isBuilding = () => buildMode;
claimEscape(() => (buildMode ? 'edit' : null));

/** No edit mode on a phone (a coarse pointer on a phone-sized screen); tablets, headsets and touch laptops keep it. */
export const editSurface = () => !(globalThis.matchMedia?.('(pointer: coarse)').matches && Math.min(screen.width, screen.height) < 600);
/** May this client enter edit mode? PERMISSIVE WHEN UNKNOWN: net.myRights is `undefined` until the snapshot or a live
 *  grant, and the authority decides anyway; a build click that vanishes on a slow join is worse than one refused out loud. */
export const mayEdit = () => {
  if (!editSurface()) return false;
  const r = net.myRights; const role = r?.role;
  if (Array.isArray(r?.permissions)) return r.permissions.includes('build');
  return role === undefined || isOwner(r);
};

export function setBuildMode(on, { quiet = false } = {}) {
  if (on && !mayEdit()) {
    if (!quiet) flashHint(editSurface() ? 'builder mode needs build rights in this world' : 'builder mode is for a desktop (or tablet); on a phone you can look around and play');
    return buildMode;
  }
  if (buildMode === on) return buildMode;
  buildMode = on;
  document.body.classList.toggle('build-mode', on);
  if (!on) { cancelGhost(); deselect(); resetSockets(); }
  refreshSocketGizmos();
  if (!quiet) {
    flashHint(on
      ? html`builder mode — <kbd>G</kbd> move · <kbd>E</kbd> rotate · <kbd>R</kbd> scale · <kbd>Q</kbd> select · <kbd>F</kbd> find · <kbd>Ctrl</kbd>+<kbd>Z</kbd> undo · <kbd>B</kbd> leaves`
      : 'looking again');
  }
  bus.emit('build-mode', on);
  return buildMode;
}
export const toggleBuildMode = () => setBuildMode(!buildMode);

let tool = 'move';
export const getTool = () => tool;
export const SPACES = { move: ['world', 'object'], rotate: ['world', 'object'], scale: ['object'] };
const space = (() => { try { return { move: 'world', rotate: 'world', scale: 'object', ...JSON.parse(localStorage.getItem('ew-tool-space') ?? '{}') }; } catch { return { move: 'world', rotate: 'world', scale: 'object' }; } })();
export const getSpace = (t = tool) => space[t] ?? 'world';
export function setSpace(t, s) {
  if (!SPACES[t]?.includes(s)) return getSpace(t);
  space[t] = s; try { localStorage.setItem('ew-tool-space', JSON.stringify(space)); } catch { }
  bus.emit('tool-space', { tool: t, space: s });
  return s;
}
let ownOrigins = (() => { try { return localStorage.getItem('ew-own-origins') === '1'; } catch { return false; } })();
/** Individual origins: a world-axes group turn turns each thing about its own pivot, not the group's shared centre. Viewer state. */
export const getOwnOrigins = () => ownOrigins;
export function setOwnOrigins(on) {
  ownOrigins = !!on; try { localStorage.setItem('ew-own-origins', ownOrigins ? '1' : '0'); } catch { }
  bus.emit('tool-space', { tool: 'rotate', space: getSpace('rotate') });
  return ownOrigins;
}
function cycleSpace(t = tool) {
  const list = SPACES[t]; if (!list || list.length < 2) return getSpace(t);
  return setSpace(t, list[(list.indexOf(getSpace(t)) + 1) % list.length]);
}
export function setTool(t) {
  if (!['select', 'move', 'rotate', 'scale', 'pivot'].includes(t) || t === tool) return tool;
  tool = t;
  bus.emit('tool', tool);
  return tool;
}
export const hasGhost = () => ghost !== null;
export const hasSelection = () => selected !== null;
setPointerClaim(() => ghost !== null || !!dragging?.armed);
const pointerVetoes = [];
const pointerVeto = () => pointerVetoes.some((f) => f());
export function setPointerVeto(fn) { pointerVetoes.push(fn); }
setBuildingProbe(() => buildMode);

const outline = new THREE.Box3Helper(new THREE.Box3(), 0x8fe8c8);
outline.visible = false;
outline.userData.noCamCollide = true;
scene.add(outline);

let inspector = null;
function ensureInspector() {
  if (!inspector) { inspector = document.createElement('div'); inspector.className = 'edit-selbar'; }
  return inspector;
}
const showSelbar = () => claimStatus('selection', { priority: 4, node: ensureInspector() });
/** The selection bar as a surface other editors write to (socketedit.js paints its anchor line through this). */
export function setInspectorHtml(line) {
  paint(ensureInspector(), line);
  showSelbar();
}
function showInspector(id) {
  const meta = metaOf(id) ?? {};
  ensureInspector();
  const own = Edits.compsOf(id)?.label;
  const label = (typeof own === 'string' && own) || (meta.model != null ? modelName(meta.model) : id);
  const locked = isLocked(id);
  inspector.innerHTML =
    `<span><b>${escapeHtml(label.slice(0, 34))}</b></span>` +
    (locked
        ? `<span style="color:var(--dim)">locked — only a builder who may lift the lock edits it, until unchecked</span>`
        : `<span style="color:var(--dim)">drag move · <kbd>Shift</kbd>+drag up/down · ` +
          `<kbd>G</kbd> move · <kbd>E</kbd> rotate · <kbd>R</kbd> scale · <kbd>F</kbd> find · <kbd>X</kbd> remove · <kbd>Esc</kbd> done</span>`) +
    `<label title="nail it down: while locked, nobody's drags, edits or scripts change it (server-enforced) — sitting on it and using it (doors, handlers) stay open; a builder who may lift the lock edits through it" style="display:flex;gap:4px;align-items:center;cursor:pointer">` +
    `<input type="checkbox" data-bact="lock"${locked ? ' checked' : ''}><span class="sp-ico" aria-hidden="true">${iconSvg(locked ? 'lock' : 'lockOpen', 14)}</span> lock</label>`;
  inspector.querySelector('[data-bact="lock"]').onchange = (ev) => {
    const on = ev.target.checked;
    Edits.lock(id, on).then(() => { if (selected?.id === id) showInspector(id); });
  };
  showSelbar();
}
export function hideInspector() { releaseStatus('selection'); }

const primaryThing = () => { const s = Sel.selection(); return s.kind === 'things' ? s.ids[0] ?? null : null; };
export function select(id) {
  if (!entities.get(id)) return;
  Sel.set([id]);
  showInspector(id);
}
/** The deliberate deselect (Esc, Edit ▸ deselect): the selection itself. Plain deselect() drops the gesture and the
 *  helper strip and re-reads the selection — undo calls it, and an undo must not throw away the selection you are
 *  working on. */
export function deselectAll() { deselect(); Sel.clear(); }
export function deselect() {
  endDrags();
  hideInspector();
  followSelection();
}
/** End a drag in hand, mesh or gizmo, and nothing else: the selection and its status strip stay (redo and the reset keys). */
function endDrags() {
  cancelDrag();
  for (const f of dragCancels) f();   // the gizmo's drag too
}
/** End a drag as Esc does: an armed one puts back all it holds (the samples end), writes nothing, and says so. A deselect, an
 *  undo, a redo, a transform reset, leaving build mode or a selection change mid-drag ends it so, then goes ahead (#352 review
 *  8d7c6b9, points 2, 3). */
function cancelDrag() {
  const d = dragging; dragging = null;
  if (!d?.armed) return false;
  Edits.putBack(d.gen, MM.idsOf(d.id, d.multi)); release();
  flashHint('move cancelled — nothing written');
  return true;
}
const dragCancels = [];
/** Another surface's drag (gizmo.js) ends with this one. */
export function onDragCancel(fn) { dragCancels.push(fn); }
export function refreshOutline() {
  if (selected) outline.box.setFromObject(selected.obj);
}
/** Does the selection still hold the gesture: `first` (the pressed thing) first, and every one of `ids`? */
function selectionHolds(first, ids) { const s = Sel.selection(); return s.kind === 'things' && s.ids[0] === first && ids.every((x) => s.ids.includes(x)); }
onEditHold((id) => {
  if (dragging?.id === id) return true;
  const sid = buildMode ? primaryThing() : null;
  return sid != null && (id === sid || id === MM.leadOf(sid, tool));
});
function followSelection() {
  // the drag never outlives its captured selection: one without the pressed thing first, or without its lead or a follower,
  // cancels it
  if (dragging?.armed && !selectionHolds(dragging.pressed, MM.idsOf(dragging.id, dragging.multi))) cancelDrag();
  const sid = buildMode ? primaryThing() : null; const obj = sid != null ? entities.get(sid) : null;
  if (obj) {
    if (!selected || selected.id !== sid || selected.obj !== obj) selected = { id: sid, obj };
    obj.updateWorldMatrix(true, true); outline.box.setFromObject(obj); outline.visible = true;
  } else if (selected && !dragging) { selected = null; outline.visible = false; }
}
bus.on('selection', followSelection);
// a press not yet armed whose lead, or a thing the lead rides, is put back (writes.js revertPose) can't start from what it read
bus.on('pose-revert', ({ id, only } = {}) => { if (!dragging || dragging.gen) return;   // until the arm takes its generation, the Shift re-select included
  if (only?.every((k) => k === 'mesh')) return;   // the geometry alone moved nothing: the press's start still stands
  for (let o = entities.get(dragging.id); o; o = o.parent) if (o.userData?.entityId === id) { dragging.reverted = true; return; } });
pushHostHook(followSelection);
/** For probes: what the viewport shows as selected (its outline box). */
export const selectionView = () => ({ id: selected?.id ?? null, visible: !!outline.visible, min: outline.box.min.toArray(), max: outline.box.max.toArray() });
bus.on('entity', ({ id } = {}) => { if (selected && id === selected.id) refreshOutline(); });

function ghostify(obj) {
  obj.traverse((o) => {
    if (!o.isMesh) return;
    o.material = o.material.clone();
    o.material.transparent = true;
    o.material.opacity = 0.55;
    o.material.depthWrite = false;
    o.castShadow = false;
  });
  obj.userData.noCamCollide = true;
}

const meshOf = (lib) => (typeof lib === 'string' && lib.startsWith('@mesh:') ? lib.slice(6) : null);
function meshGhost(shape, [x, y, z]) {
  const r = x / 2;
  const geo = shape === 'sphere' ? new THREE.SphereGeometry(r, 24, 12).translate(0, r, 0)
    : shape === 'cylinder' ? new THREE.CylinderGeometry(r, r, y, 24).translate(0, y / 2, 0)
    : shape === 'capsule' ? new THREE.CapsuleGeometry(r, Math.max(0, y - 2 * r), 6, 12).translate(0, Math.max(y, x) / 2, 0)
    : shape === 'plane' ? new THREE.PlaneGeometry(x, z).rotateX(-Math.PI / 2)
    : new THREE.BoxGeometry(x, y, z).translate(0, y / 2, 0);
  const obj = new THREE.Mesh(geo, new THREE.MeshStandardNodeMaterial({ color: 0x9a9a9a, roughness: 0.8, metalness: 0, transparent: true, opacity: 0.55, depthWrite: false, side: THREE.DoubleSide }));
  obj.castShadow = false; obj.userData.noCamCollide = true;
  return obj;
}
const pictureOf = (lib) => (typeof lib === 'string' && lib.startsWith('@picture:') ? lib.slice(9) : null);
export async function holdPicture() {
  const ask = ++pickAsk;
  const { pickPicture } = await import('../realize/pictures.js');
  const src = await pickPicture();
  if (src && ask === pickAsk) await holdGhost(`@picture:${src}`, 'picture');
}
export async function holdGhost(lib, label) {
  setBuildMode(true, { quiet: true });
  cancelGhost();
  const ask = ++ghostAsk;
  pendingAsk = ask;
  deselect();
  try {
    let obj;
    if (lib === '@light') {
      obj = makeLightGizmo(0xffd9a0);
      obj.traverse((o) => { if (o.material) { o.material = o.material.clone(); o.material.transparent = true; o.material.opacity = 0.7; } });
    } else if (lib === '@empty') {
      obj = new THREE.AxesHelper(0.5);
    } else if (meshOf(lib)) {
      obj = meshGhost(meshOf(lib), MESH_DEFAULT[meshOf(lib)] ?? [1, 1, 1]);
    } else if (pictureOf(lib)) {
      obj = new THREE.Mesh(new THREE.PlaneGeometry(1, 1).translate(0, 0.5, 0), new THREE.MeshBasicMaterial({ color: 0x9aa3ad, transparent: true, opacity: 0.55, depthWrite: false, side: THREE.DoubleSide }));
      obj.userData.noCamCollide = true;
    } else {
      obj = await loadGLB(lib);
      if (ask !== ghostAsk) { discardObject(obj); return; }
      pendingAsk = 0;
      ghostify(obj);
    }
    ghost = { obj, lib, yaw: 0, scale: 1 };
    scene.add(obj);
    collapseAll();
    flashHint(lib === '@light' || lib === '@empty'
      ? html`placing ${lib === '@light' ? html`a <b>light</b>` : html`an <b>empty</b>`} — click to place · <kbd>Esc</kbd> cancel`
      : html`placing <b>${label ?? meshOf(lib) ?? ''}</b> — click to place · <kbd>Q</kbd>/<kbd>E</kbd> turn · <kbd>,</kbd>/<kbd>.</kbd> size · <kbd>Esc</kbd> cancel`, 6000);
    if (lib !== '@light' && lib !== '@empty') engage('ghostKeys');
  } catch (e) { if (pendingAsk === ask) pendingAsk = 0; report('ghost', e); }
}

export function cancelGhost() { pickAsk++; dropGhost(); }
function dropGhost() {
  ghostAsk++;
  if (ghost) { scene.remove(ghost.obj); discardNow(ghost.obj); ghost = null; release(); }
}

const GHOST_TURN = Math.PI / 12, GHOST_TURN_FINE = Math.PI / 180, GHOST_SIZE = 1.1, GHOST_SIZE_FINE = 1.01;
/** The thing in hand, for tests and the hint: {yaw, scale, lib} or null. */
export const ghostPose = () => (ghost ? { yaw: ghost.yaw, scale: ghost.scale, lib: ghost.lib } : null);
function ghostKey(e) {
  if (!ghost || ghost.lib === '@light' || ghost.lib === '@empty' || e.ctrlKey || e.metaKey || e.altKey) return false;   // keys: ghostKeys
  const fine = !!e.shiftKey;   // keys: ghostKeys
  if (e.code === 'KeyQ' || e.code === 'KeyE') ghost.yaw += (e.code === 'KeyQ' ? 1 : -1) * (fine ? GHOST_TURN_FINE : GHOST_TURN);
  else if (e.code === 'Comma' || e.code === 'Period') { const k = fine ? GHOST_SIZE_FINE : GHOST_SIZE; ghost.scale = THREE.MathUtils.clamp(ghost.scale * (e.code === 'Period' ? k : 1 / k), 0.1, 12); }
  else return false;
  ghost.yaw = Math.atan2(Math.sin(ghost.yaw), Math.cos(ghost.yaw));
  flashHint(html`turned <b>${Math.round(ghost.yaw * 180 / Math.PI)}°</b> · size <b>×${ghost.scale.toFixed(2)}</b>`, 1500);
  return true;
}

function aimPoint(skipId = null) {
  raycaster.setFromCamera(mouse, camera);
  const targets = [];
  for (const [id, o] of entities) if (o && id !== skipId) targets.push(o);
  let hits = raycaster.intersectObjects(targets, true);
  const skipObj = skipId != null ? entities.get(skipId) : null;
  if (skipObj) hits = hits.filter((h) => { for (let o = h.object; o; o = o.parent) if (o === skipObj) return false; return true; });
  if (hits.length) {
    const h = hits[0];
    const n = h.face?.normal ? h.face.normal.clone().transformDirection(h.object.matrixWorld) : null;
    if (!n || n.y > 0.6) return { point: h.point.clone(), onto: h.object.userData.entityId ?? null };
  }
  if (raycaster.ray.intersectPlane(groundPlane, _hit)) {
    const d = _hit.clone().sub(myState.pos); d.y = 0;
    const MAX = 20;
    if (d.length() > MAX) _hit.copy(myState.pos).addScaledVector(d.normalize(), MAX);
    return { point: new THREE.Vector3(_hit.x, heightAt(_hit.x, _hit.z), _hit.z), onto: null };
  }
  return null;
}

export function updateBuild() {
  updateSocketDrag();
  if (ghost) {
    const aim = aimPoint();
    if (aim) {
      ghost.obj.position.copy(aim.point);
      ghost.obj.rotation.y = ghost.yaw;
      ghost.obj.scale.setScalar(ghost.scale);
    }
  }
  const lead = dragging?.armed && selected ? entities.get(dragging.id) : null;
  if (lead) {
    const gesture = dragging.mode;
    if (gesture === 'rotate') {
      _turn.setFromAxisAngle(_up, -(dragging.clientX - dragging.startX) * 0.012);
      lead.quaternion.copy(_turn).multiply(dragging.startQuat);
      reindexCollider(dragging.id); refreshOutline(); relayDrag();
    } else if (gesture === 'scale') {
      { const k = Math.exp((dragging.clientX - dragging.startX) * 0.006); const sc = lead.scale.copy(dragging.startScale).multiplyScalar(k); sc.set(...sc.toArray().map((v) => THREE.MathUtils.clamp(v, 0.1, 12))); }
      reindexCollider(dragging.id); refreshOutline(); relayDrag({ scale: true });
    } else if (dragging.vertical) {
      const fov = camera.fov * Math.PI / 180;
      const pxToWorld = (2 * dragging.depth * Math.tan(fov / 2)) / innerHeight;
      const dy = (dragging.startY - dragging.clientY) * pxToWorld;
      let least = heightAt(dragging.startPos.x, dragging.startPos.z) - dragging.startPos.y;
      if (dragging.multi) least = Math.min(0, least);
      for (const f of dragging.multi?.followers ?? []) { if (f.gone) continue; _fp.setFromMatrixPosition(f.world); least = Math.max(least, Math.min(0, heightAt(_fp.x, _fp.z) - _fp.y)); }
      const y = dragging.startPos.y + Math.max(least, dy);
      if (dragging.world) setWorldPosition(lead, _w.set(dragging.startPos.x, y, dragging.startPos.z));
      else lead.position.set(dragging.startPos.x, y, dragging.startPos.z);
      reindexCollider(dragging.id);
      refreshOutline();
      relayDrag();
    } else if (dragging.multi) {
      // a group slides in the lead's horizontal plane: one thing's surface under the pointer is not the others'. A ray near the
      // horizon meets that plane hundreds of metres out, so the lead goes no further than GROUP_REACH from where it started; and
      // a press whose ray missed the plane (looking up at a tall thing) takes hold once a ray meets it within that reach, from
      // where the lead stands then, so taking hold moves nothing (bot #352 `6`, `7`)
      dragging.plane ??= planeGrab(dragging.startPos, GROUP_REACH);
      raycaster.setFromCamera(mouse, camera);
      if (dragging.plane && raycaster.ray.intersectPlane(dragging.plane.at, _hit)) {
        _w.copy(_hit).add(dragging.plane.grab).sub(dragging.startPos).setY(0).clampLength(0, GROUP_REACH);
        setWorldPosition(lead, _w.add(dragging.startPos));
        reindexCollider(dragging.id); refreshOutline(); relayDrag();
      }
    } else {
      const aim = aimPoint(dragging.id);
      if (aim) {
        if (dragging.world) {
          _w.copy(aim.point).add(dragging.grab);
          if (aim.onto) _w.y = aim.point.y;
          setWorldPosition(lead, _w);
        } else {
          lead.position.copy(aim.point).add(dragging.grab);
          if (aim.onto) lead.position.y = aim.point.y;
        }
        reindexCollider(dragging.id);
        refreshOutline();
        relayDrag();
      }
    }
    if (dragging.multi) MM.apply(dragging.multi, gesture === 'rotate' ? 'rotate' : gesture === 'scale' ? 'scale' : 'move');
    bus.emit('selection-moved');   // the other selected things' boxes follow (panels.js)
  }
}

const _w = new THREE.Vector3(), _fp = new THREE.Vector3();
globalThis.__buildDrag = () => (dragging ? { id: dragging.id, armed: dragging.armed, world: !!dragging.world, tool, mode: dragging.mode, multi: !!dragging.multi, gen: dragging.gen ?? 0, follow: dragging.follow, skipped: dragging.skipped } : null);
function setWorldPosition(obj, w) {
  const p = obj.parent;
  if (!p) { obj.position.copy(w); return; }
  p.updateWorldMatrix(true, false);
  obj.position.copy(p.worldToLocal(w.clone()));
}

function relayDrag({ scale = false } = {}) {
  const now = performance.now();
  if (now - (dragging.lastSent ?? 0) < MM.RELAY_MS) return;
  dragging.lastSent = now;
  const o = entities.get(dragging.id); if (!o) return;
  const p = o.position; const q = o.quaternion;
  sendDrag(dragging.id, [p.x, p.y, p.z], new THREE.Euler().setFromQuaternion(q, 'YXZ').y, [q.x, q.y, q.z, q.w], scale ? { scale: o.scale.toArray() } : {});
}

const CLAIM_MS = MM.CLAIM_MS;
const claims = new Map();
const claimBox = () => { const b = new THREE.Box3Helper(new THREE.Box3(), 0xe0a33a); b.userData.noCamCollide = true; scene.add(b); return b; };
function endClaim(id) { const c = claims.get(id); if (!c) return; claims.delete(id); c.box.removeFromParent(); bus.emit('claims', claimsNow()); }
/** Probe/Hierarchy surface: who is editing what right now, by id. */
export const claimsNow = () => Object.fromEntries([...claims].map(([id, c]) => [id, c.by]));
setInterval(() => { const now = performance.now(); for (const [id, c] of claims) if (now - c.at > CLAIM_MS) endClaim(id); }, 250);
bus.on('drag', ({ id, pos, yaw, q, scale, by, end }) => {
  const obj = entities.get(id);
  if (!obj) return;
  if (Array.isArray(pos) && pos.length === 3) obj.position.set(...pos);
  if (Array.isArray(scale) && scale.length === 3) obj.scale.set(...scale);
  if (Array.isArray(q) && q.length === 4) obj.quaternion.set(q[0], q[1], q[2], q[3]);
  else if (yaw != null) obj.rotation.y = yaw;
  reindexCollider(id);
  // the world matrices first (as followSelection does), the things riding it too: their boxes are measured from them (Winifred,
  // review of 1ca0564a5, `15`)
  obj.updateWorldMatrix(true, true);
  bus.emit('selection-moved');   // a selected thing someone else drags keeps its box with it (panels.js), the ending sample too
  if (end) { endClaim(id); return; }
  if (typeof by === 'string' && by) { let c = claims.get(id); if (!c) { c = { by, at: 0, box: claimBox() }; claims.set(id, c); c.at = performance.now(); bus.emit('claims', claimsNow()); } c.at = performance.now(); c.by = by; c.box.box.setFromObject(obj); }
});
bus.on('snapshot-adopted', () => { for (const id of [...claims.keys()]) endClaim(id); });


function commitSpawn() {
  const p = ghost.obj.position;
  const id = '$new';
  let sent;
  if (ghost.lib === '@empty') sent = Edits.sendOps([OP.create(id, { transform: { pos: [p.x, p.y, p.z] }, components: { label: 'empty' } })], { what: 'place an empty', expect: false });
  else if (meshOf(ghost.lib)) { const shape = meshOf(ghost.lib); const size = ghostMeshSize(shape, ghost.scale);
    sent = Edits.sendOps([OP.create(id, { transform: { pos: [p.x, p.y, p.z], q: [0, Math.sin(ghost.yaw / 2), 0, Math.cos(ghost.yaw / 2)] }, components: { mesh: { shape, size }, label: shape } })], { what: `place a ${shape}`, expect: false }); }
  else if (pictureOf(ghost.lib)) sent = Edits.sendOps([OP.create(id, { transform: { pos: [p.x, p.y, p.z], q: [0, Math.sin(ghost.yaw / 2), 0, Math.cos(ghost.yaw / 2)] }, components: { picture: { src: pictureOf(ghost.lib), width: +ghost.scale.toFixed(3) }, label: 'picture' } })], { what: 'hang a picture', expect: false });
  else if (ghost.lib === '@light') sent = Edits.sendOps([OP.create(id, { transform: { pos: [p.x, p.y + 0.9, p.z] }, components: { light: { ...LIGHT_DEFAULTS } } })], { what: 'place a light', expect: false });
  else sent = Edits.sendOps([OP.create(id, { model: ghost.lib, transform: { pos: [p.x, p.y, p.z], q: [0, Math.sin(ghost.yaw / 2), 0, Math.cos(ghost.yaw / 2)], scale: ghost.scale } })], { what: `place ${libLabels.get(ghost.lib) ?? ghost.lib}`, expect: false });
  Promise.resolve(sent).then((r) => {
    if (!r?.ok) return;
    const pick = r.ids?.[id];
    if (pick) selectWhenHere(pick);
  });
  dropGhost();
}
function selectWhenHere(id, ms = 3000) {
  const t0 = performance.now(), since = Sel.mark();
  const go = () => { if (entities.has(id)) { if (buildMode) Sel.setIfUnchanged(since, [id]); return; } if (performance.now() - t0 < ms) setTimeout(go, 60); };
  go();
}

function isLocked(id) { return !!bagOf(id)?.lock; }
function commitPlace(id, before, multi = null, gen = 0, mode = 'move') {
  const o = entities.get(id); if (!o) return;
  if (multi) MM.apply(multi, mode === 'rotate' ? 'rotate' : mode === 'scale' ? 'scale' : 'move');
  const tf = (x, ob) => OP.setTransform(state.st.entities?.[x] ?? {}, x, { pos: [ob.position.x, ob.position.y, ob.position.z], q: ob.quaternion.toArray(), scale: scaleOf(ob) });
  const more = MM.ops(multi, (x, ob) => (state.st.entities?.[x] ? { ops: [tf(x, ob)] } : null));
  if (more.errors.length) { Edits.putBack(gen, MM.idsOf(id, multi)); flashHint(more.errors.join(' · '), 5000); return; }
  const n = 1 + (multi?.followers.length ?? 0);
  Edits.sendOps([tf(id, o), ...more.ops],
    { what: n > 1 ? `move ${n} things` : `move ${id}`, base: { ...(before.comps ? { [id]: before.comps } : {}), ...more.base } });
}

const _up = new THREE.Vector3(0, 1, 0), _turn = new THREE.Quaternion(), _q = new THREE.Quaternion();
function snapshotOf(obj) {
  return { pos: [obj.position.x, obj.position.y, obj.position.z], yaw: new THREE.Euler().setFromQuaternion(obj.quaternion, 'YXZ').y, q: obj.quaternion.toArray(), scale: scaleOf(obj) };
}

export function undo() {
  deselect(); return Edits.undo();
}
/** Redo ends a drag in hand as undo does (Winifred, #352), then redoes. It leaves the selection's status strip as it was, as on
 *  main: only the drag ends (Winifred, review of c9de09de8). */
export function redo() { endDrags(); return Edits.redo(); }
/** A transform reset (panels.js resetTransform) ends a drag in hand first, as undo and redo do: it writes the dragged things, so
 *  a drag carried on through it would move its followers from a lead the reset's answer put back (cold read of #352). The
 *  selection's status strip stays, as on main (Winifred, review of c9de09de8). */
function resetKeys(what) { endDrags(); bus.emit('edit-reset', what); }

let removeHook = null;
export function setRemoveHook(fn) { removeHook = fn; }
const keyTarget = () => primaryThing();
/** Edit ▸ delete: the same act as the Del key. */
export function removeKeyTargets() { if (keyTarget()) removeTargets(); }
function removeTargets() {
  if (removeHook) { if (removeHook()) deselect(); return; }
  removeSelected();
}

function removeSelected() {
  if (!selected) return;
  Edits.del([selected.id]); deselect();
}

let barePress = null;
addEventListener('mouseup', (e) => {
  const p = barePress; barePress = null;
  if (!p || !buildMode || Math.hypot(e.clientX - p.x, e.clientY - p.y) > 5) return;
  deselectAll(); if (socketSelected()) deselectSocket();
});
let marquee = null; const _mc = new THREE.Vector3(), _mb = new THREE.Box3();
function marqueeMove(e) { if (!marquee) return; const x0 = Math.min(marquee.x, e.clientX), y0 = Math.min(marquee.y, e.clientY);
  Object.assign(marquee.el.style, { left: `${x0}px`, top: `${y0}px`, width: `${Math.abs(e.clientX - marquee.x)}px`, height: `${Math.abs(e.clientY - marquee.y)}px`, display: 'block' }); }
function marqueeEnd(e) { const m = marquee; marquee = null; if (!m) return; m.el.remove(); removeEventListener('mousemove', marqueeMove); removeEventListener('mouseup', marqueeEnd);
  if (Math.hypot(e.clientX - m.x, e.clientY - m.y) < 5) return;
  const x0 = Math.min(m.x, e.clientX), x1 = Math.max(m.x, e.clientX), y0 = Math.min(m.y, e.clientY), y1 = Math.max(m.y, e.clientY); const ids = [];
  const W = state.st?.entities ?? {};
  for (const [id, o] of entities) { if (!o || !o.visible || outOfMyView(o) || !clickable(W, id)) continue; _mb.setFromObject(o); if (_mb.isEmpty()) continue;
    _mb.getCenter(_mc).project(camera); if (_mc.z > 1) continue;
    const sx = (_mc.x + 1) / 2 * innerWidth, sy = (1 - _mc.y) / 2 * innerHeight; if (sx >= x0 && sx <= x1 && sy >= y0 && sy <= y1) ids.push(id); }
  if (ids.length) bus.emit('edit-select-add', ids); }

function pickHit(nx, ny) {
  mouse.set(nx, ny);
  raycaster.setFromCamera(mouse, camera);
  const targets = [];
  for (const o of entities.values()) if (o) targets.push(o);
  const W = state.st?.entities ?? {};
  return raycaster.intersectObjects(targets, true).find((h) => { let r = h.object; while (r && !r.userData.entityId) r = r.parent; return r && clickable(W, r.userData.entityId) && !outOfMyView(h.object); }) ?? null;
}

canvas.addEventListener('mousedown', (e) => {
  if (e.button !== 0 || !buildMode) return;
  if (e.altKey) return;   // keys: editCamera
  if (socketArmed()) { socketMouseDown(e); e.preventDefault(); return; }
  if (ghost) return;
  if (socketMouseDown(e)) { e.preventDefault(); return; }
  if (pointerVeto()) return;
  const hit = pickHit((e.clientX / innerWidth) * 2 - 1, -(e.clientY / innerHeight) * 2 + 1);
  if (!hit && e.shiftKey) { const d = document.createElement('div');   // keys: selectExtend
    d.className = 'edit-marquee'; d.style.display = 'none'; document.body.append(d);
    marquee = { x: e.clientX, y: e.clientY, el: d }; addEventListener('mousemove', marqueeMove); addEventListener('mouseup', marqueeEnd); e.preventDefault(); return; }
  if (!hit) { barePress = { x: e.clientX, y: e.clientY }; bus.emit('edit-bare-press'); return; }
  if (socketSelected()) deselectSocket();
  let root = hit.object;
  while (root && !root.userData.entityId) root = root.parent;
  if (!root) return;
  const pressed = root.userData.entityId;
  if (e.ctrlKey || e.metaKey) { bus.emit('edit-extend', pressed); e.preventDefault(); return; }   // keys: selectExtend
  const s0 = Sel.selection();
  const many0 = s0.kind === 'things' && s0.ids.length > 1 && s0.ids.includes(pressed);
  const id = many0 ? MM.leadOf(pressed, tool) : pressed;
  if (id !== pressed) root = entities.get(id);
  const shiftPick = e.shiftKey && !!primaryThing() && primaryThing() !== pressed;   // keys: selectExtend
  const keepMany = !shiftPick && many0;
  if (keepMany) pressedFirst(pressed, s0.ids);
  else if (!shiftPick) select(pressed);
  const many = many0 ? s0.ids : null;
  const fol = many && tool !== 'pivot' ? MM.followersOf(id, (x) => MM.takes(x, tool)) : { ids: [], skipped: [] };
  const aim = aimPoint(id);
  const world = true;
  const at = root.getWorldPosition(new THREE.Vector3());
  dragging = {
    id,
    mark: Sel.mark(),   // the selection as the press left it: a click's select or toggle at the release only if it still is (bot `18`)
    pressed,   // the selection's first (the Inspector's) for the whole drag; a click (no travel) selects or toggles it, not the lead
    world,
    before: { ...snapshotOf(root), comps: Edits.compsOf(id) },
    lastSent: 0,
    armed: false,
    startX: e.clientX,
    startY: e.clientY,
    clientY: e.clientY,
    vertical: e.shiftKey,   // keys: meshMove
    shiftPick,
    keepMany,
    // a Shift-travel on one of several selected things is a vertical drag of the lot, led by it (a Shift click still toggles it)
    many,
    follow: fol.ids, skipped: fol.skipped.length,
    multi: null,   // edit/multimove.js: the followers' start, once it arms
    clientX: e.clientX,
    startYaw: root.rotation.y,
    startQuat: root.quaternion.clone(),
    startScale: root.scale.clone(),
    startPos: at,
    depth: camera.position.distanceTo(at),
    grab: aim ? at.clone().sub(aim.point) : new THREE.Vector3(),
    plane: fol.ids.length ? planeGrab(at, GROUP_REACH, hit.point) : null,   // a group's drag is planar (updateBuild)
    mode: tool,     // the gesture, fixed here with the followers it picked
  };
  e.preventDefault();
});

/** The group kept, the pressed thing first (the Inspector's), whatever leads the drag. */
function pressedFirst(first, ids) { Sel.set([first, ...ids.filter((x) => x !== first)], 'things', Sel.active()); showInspector(first); }
const GROUP_REACH = 20;
/** The horizontal plane through `at` and the offset from where the pointer's ray meets it, or null (a ray along it, pointing
 *  away from it, or meeting it further than `reach` from `from`). The press measures from where its ray met the thing (a press
 *  on a large thing's far end is near its own hit however far that is from the origin; a ray grazing just below level past a
 *  tall thing is not); the late take-hold, from where the lead started. */
function planeGrab(at, reach, from = at) {
  raycaster.setFromCamera(mouse, camera);
  const plane = new THREE.Plane(new THREE.Vector3(0, 1, 0), -at.y);
  return raycaster.ray.intersectPlane(plane, _hit) && Math.hypot(_hit.x - from.x, _hit.z - from.z) <= reach ? { at: plane, grab: at.clone().sub(_hit).setY(0) } : null;
}

const DRAG_SLOP = 4;
addEventListener('mousemove', (e) => {
  if (!dragging) return;
  dragging.clientY = e.clientY;
  dragging.clientX = e.clientX;
  if (dragging.mode === 'select') return;
  if (!dragging.armed
      && Math.hypot(e.clientX - dragging.startX, e.clientY - dragging.startY) > DRAG_SLOP) {
    if (1 + dragging.follow.length > MM.MAX_GROUP) { flashHint(MM.tooManyHint(1 + dragging.follow.length), 6000); dragging = null; return; }
    dragging.armed = true;
    if (dragging.shiftPick) {
      // a Shift-press on one of several selected things re-selects the group it pressed, led by it, so the check below would
      // always pass: first the selection must still be exactly that group (led by any of them, nothing taken out or added), or
      // a selection changed meanwhile is dropped with the press, not overwritten by it (bot #352 `4`, cold read)
      const s = Sel.selection();
      if (dragging.many && !(s.ids?.length === dragging.many.length && selectionHolds(s.ids[0], dragging.many))) { dragging = null; return; }
      if (dragging.many) pressedFirst(dragging.pressed, dragging.many);
      else select(dragging.pressed);
      dragging.shiftPick = false;
    }
    // the selection must still hold the press: its thing first and every follower it picked. A selection changed under a press
    // not yet armed (a reply selecting what it placed, the Hierarchy) drops the press, by the check that cancels an armed drag
    // (followSelection); nothing has moved yet (bot #352 `4`)
    if (selected?.id !== dragging.pressed || !selectionHolds(dragging.pressed, [dragging.id, ...dragging.follow])) { dragging = null; return; }
    // …and nothing may have put the lead back since the press read its start (an older edit's refusal: pose-revert, below), or the
    // drag would start from a pose the log never had and the release write that offset too. The press is dropped, as for a
    // selection change; nothing has moved yet. Only a put-back counts: a thing that turns by its own motion, or one someone else
    // is dragging, still arms (bot #352, review of 400af0c51, `5`; its cold read)
    if (dragging.reverted) { dragging = null; return; }
    dragging.multi = MM.begin(dragging.id, dragging.follow);
    dragging.gen = Edits.hold(MM.idsOf(dragging.id, dragging.multi));   // a late refusal of an older drag leaves these to this one
    // a follower left out is said beside the keys for the whole drag (the flash is for after a short one: the keys outrank it)
    const left = dragging.skipped ? MM.skippedHint(dragging.skipped, dragging.mode) : null;
    if (left) flashHint(left, 3500);
    engage('meshMove', left);
  }
});

addEventListener('mouseup', () => {
  // a click, not a drag: it toggles the pressed thing, or selects just it, unless a newer selection came meanwhile (the Hierarchy, a reply)
  const click = dragging && !dragging.armed && Sel.mark() === dragging.mark;
  if (click && dragging.shiftPick) bus.emit('edit-extend', dragging.pressed);
  if (click && dragging.keepMany) select(dragging.pressed);
  if (dragging?.armed) release();
  const lead = dragging?.armed && selected ? entities.get(dragging.id) : null;   // what moved: the lead, not the primary
  if (lead) {
    const moved = dragging.before, o = lead;
    const same = Math.abs(o.position.x - moved.pos[0]) < 0.005
      && Math.abs(o.position.y - moved.pos[1]) < 0.005
      && Math.abs(o.position.z - moved.pos[2]) < 0.005
      && o.quaternion.angleTo(_q.fromArray(moved.q)) < 1e-4
      && JSON.stringify(scaleOf(o)) === JSON.stringify(moved.scale);
    if (!same) commitPlace(dragging.id, moved, dragging.multi, dragging.gen, dragging.mode);
    else Edits.putBack(dragging.gen, MM.idsOf(dragging.id, dragging.multi));
  } else if (dragging?.armed) Edits.putBack(dragging.gen, MM.idsOf(dragging.id, dragging.multi));
  if (dragging?.multi) MM.end(dragging.multi);
  else if (dragging?.armed) { const o = entities.get(dragging.id); if (o) sendDrag(dragging.id, o.position.toArray(), new THREE.Euler().setFromQuaternion(o.quaternion, 'YXZ').y, o.quaternion.toArray(), { end: true, scale: o.scale.toArray() }); }
  dragging = null;
});

canvas.addEventListener('click', (e) => {
  if (!ghost || !buildMode) return;
  commitSpawn();
  e.preventDefault();
});

const escapeHooks = [];
const escapeHook = () => escapeHooks.some((f) => f());
export function setEscapeHook(fn) { escapeHooks.unshift(fn); }
bus.on('key', (e) => {
  if (e.code === 'Escape') {
    if (dragging?.armed && cancelDrag()) return;
    if (escapeHook()) return;
    if (structureTool()) setStructureTool(null);
    else if (cancelSocketArm()) { }
    else if (ghost || holdPending()) cancelGhost();
    else if (socketSelected()) deselectSocket();
    else if (primaryThing()) deselectAll();
    else if (buildMode) setBuildMode(false);
    return;
  }
  if ((e.ctrlKey || e.metaKey) && ((e.code === 'KeyZ' && e.shiftKey) || e.code === 'KeyY')) {   // keys: undo
    e.preventDefault?.(); redo(); return; }
  if ((e.ctrlKey || e.metaKey) && e.code === 'KeyZ') { e.preventDefault(); undo(); return; }   // keys: undo
  if (!buildMode) return;

  if (e.altKey && !e.ctrlKey && !e.metaKey && ['KeyG', 'KeyE', 'KeyR'].includes(e.code)) { e.preventDefault(); resetKeys({ KeyG: 'pos', KeyE: 'rot', KeyR: 'scale' }[e.code]); return; }   // keys: resetTransform
  if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && e.code === 'KeyG') { e.preventDefault(); resetKeys('all'); return; }   // keys: resetTransform
  if (ghostKey(e)) return;
  if (socketKeyDown(e)) return;
  if (!e.ctrlKey && !e.metaKey && !e.altKey) {   // keys: toolKeys
    const t = { KeyQ: 'select', KeyG: 'move', KeyE: 'rotate', KeyR: 'scale', KeyP: 'pivot' }[e.code];
    if (t) {
      if (t === getTool() && SPACES[t]?.length > 1) { const s = cycleSpace(t); flashHint(html`${t} in <b>${s}</b> axes · ${{ move: 'G', rotate: 'E' }[t]} again to switch`, 2200); return; }
      setTool(t); return;
    }
    if (e.code === 'KeyF' && keyTarget()) { bus.emit('edit-find', keyTarget()); return; }
    if (e.code === 'KeyX' && keyTarget()) { removeTargets(); return; }
  }
  if ((e.code === 'Delete' || e.code === 'Backspace') && keyTarget()) { e.preventDefault?.(); removeTargets(); }
});
