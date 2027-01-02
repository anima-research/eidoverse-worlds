import { svg as iconSvg } from '../ui/icons.js';
import * as OP from '../../../shared/requests.js';
import { LIGHT_DEFAULTS } from '../../../shared/components.js';
import { THREE, scene, camera, canvas } from '../core.js';
import { bus, CONFIG, report } from '../base.js';
import { loadGLB, libLabels, modelName } from '../assets.js';
import { makeLightGizmo } from '../render/light-gizmo.js';
import { discardObject, discardNow } from '../render/discard.js';
import { entities, metaOf, componentMapOf, onEditHold, objectOfId, objectNameOf } from '../world.js';
import { clickPick } from '../../../shared/protocol/objects.js';
import { heightAt } from '../terrain.js';
import { net } from '../net.js';
import { scaleOf } from '../../../shared/scale3.js';
import { MESH_DEFAULT, ghostMeshSize } from '../mesh-defaults.js';
import { engage, release } from './key-hints.js';
import { myState, mouse, setPointerClaim, setBuildingProbe } from '../player/controller.js';
import { minAimRayDistance } from '../player/mouse-cam.js';
import { flashHint, collapseAll, panelFrame, html, claimStatus, releaseStatus } from '../ui/ui.js';
import { paint, escapeHtml } from '../ui/markup.js';
import { pushHostHook } from '../render/auto-hooks.js';
import { clickable } from './select-mask.js';
import { outOfMyView } from './my-view.js';
import * as Sel from './selection.js';
import * as MM from './multi-move.js';
import { claimEscape } from '../ui/windows.js';
import { currentTool as structureTool, setTool as setStructureTool } from './structure-ui.js';
import { state } from '../state.js';
import * as Edits from './writes.js';
import { boxesWanted } from './view-prefs.js';
import { hasLevel } from '../../../shared/protocol/perceive.js';
import { refreshSocketGizmos, resetSockets, armSocketPlacement, socketArmed, socketSelected,
  cancelSocketArm, deselectSocket, socketMouseDown, socketKeyDown, updateSocketDrag } from './socket-edit.js';
import { syncSelectOutline, clearSelectOutline, selectOutlineDebug } from './select-outline.js';
import { keyLabel, isMac, FIXED_KEYS } from '../../../shared/input.js';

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

/** Single workspace mode: null (play) | 'see' (read-only basic view) | 'edit' (full builder mode). */
let mode = null;
export const workspaceMode = () => mode;
export const isBuilding = () => mode === 'edit';
export const isReadOnly = () => mode === 'see';
export const isWorkspaceOpen = () => mode !== null;
claimEscape(() => (mode ? 'edit' : null));

/** No edit mode on a phone (a coarse pointer on a phone-sized screen); tablets, headsets and touch laptops keep it. */
export const editSurface = () => !(globalThis.matchMedia?.('(pointer: coarse)').matches && Math.min(screen.width, screen.height) < 600);
/** May this client enter edit mode? PERMISSIVE WHEN UNKNOWN: net.myRights is `undefined` until the snapshot or a live
 *  grant, and the authority decides anyway; a build click that vanishes on a slow join is worse than one refused out loud. */
export const mayEdit = () => {
  if (!editSurface()) return false;
  const r = net.myRights;
  if (!Edits.rightsKnown(r)) return true;
  return Edits.hasBuildRights(r);
};
/** May this client open the read-only basic inspector? Any non-spectator, including touch/narrow viewports (#161). */
export const maySee = () => {
  if (CONFIG?.spectate) return false;
  const r = net.myRights;
  return !Edits.rightsKnown(r) || r?.role !== 'spectator';
};

let seePickCheck = null;
let seeEnteredWithoutEdit = false;
/** Panels register the server-projected `see` allowlist so read-only picking matches the server list. */
export function setSeePickFilter(fn) { seePickCheck = fn; }

function setWorkspaceMode(next, { quiet = false } = {}) {
  const want = next === 'edit' || next === 'see' ? next : null;
  if (want === 'edit' && !mayEdit()) {
    if (!quiet) {
      const r = net.myRights;
      const missingInspect = Array.isArray(r?.permissions) && r.permissions.includes('build') && !r.permissions.includes('inspect');
      flashHint(!editSurface() ? 'builder mode is for a desktop (or tablet); on a phone you can inspect and play'
        : missingInspect ? 'builder mode needs both build and inspect rights in this world'
        : 'builder mode needs build rights in this world');
    }
    return mode;
  }
  if (want === 'see' && !maySee()) {
    if (!quiet) flashHint('inspector is not available for spectators');
    return mode;
  }
  if (mode === want) return mode;
  const prev = mode;
  mode = want;
  seeEnteredWithoutEdit = mode === 'see' && !mayEdit();
  document.body.classList.toggle('build-mode', mode === 'edit');
  document.body.classList.toggle('read-only-inspect', mode === 'see');
  if (prev === 'edit') { cancelGhost(); deselect(); resetSockets(); }
  if (prev === 'see') { seePress = null; seeTouch = null; Sel.clear(); }
  if (prev === 'edit' || mode === 'edit') refreshSocketGizmos();
  if (!quiet) {
    const buildKey = keyLabel('panel:edit'), undoKey = keyLabel('edit:undo', { mac: isMac });
    flashHint(mode === 'edit'
      ? html`builder mode — <kbd>G</kbd> move · <kbd>E</kbd> rotate · <kbd>R</kbd> scale · <kbd>Q</kbd> select · <kbd>F</kbd> frame · <kbd>${undoKey}</kbd> undo · <kbd>${buildKey}</kbd> leaves`
      : mode === 'see'
      ? html`inspector — <kbd>${buildKey}</kbd> or <kbd>${keyLabel('cancel')}</kbd> leaves`
      : 'looking again');
  }
  // One workspace event: arg1 is boolean (true = full edit mode) for existing listeners; arg2 is mode (null|'see'|'edit').
  bus.emit('build-mode', mode === 'edit', mode);
  return mode;
}

export function setReadOnlyMode(on, opts = {}) {
  setWorkspaceMode(on ? 'see' : (mode === 'see' ? null : mode), opts);
  return mode === 'see';
}

export function setBuildMode(on, opts = {}) {
  setWorkspaceMode(on ? 'edit' : (mode === 'edit' ? null : mode), opts);
  return mode === 'edit';
}
export function toggleBuildMode() {
  if (mode) return setWorkspaceMode(null) === 'edit';
  if (mayEdit()) return setBuildMode(true);
  if (maySee()) return setReadOnlyMode(true);
  return setBuildMode(true);
}
/** Can this client inspect `id` right now (non-spectator, perceivable, and allowed by server see list)? */
export function canInspectThing(id) {
  if (!maySee() || id == null) return false;
  const root = objectOfId(id) ?? id;
  if (Edits.clientLevelFor(root) === 'none') return false;
  if (seePickCheck && !seePickCheck(root)) return false;
  return true;
}
/** Refuse a write shortcut or action outside full edit mode, naming the right reason. */
export function refuseWrite() {
  if (!Edits.hasBuildRights()) Edits.warnNoBuildRights();
  else flashHint(editSurface()
    ? `inspector is read-only — press ${keyLabel('panel:edit')} to leave, then ${keyLabel('panel:edit')} for builder mode`
    : 'builder mode is for a desktop (or tablet); on a phone you can inspect and play', 3500);
}

/** Open read-only `'see'` inspection focused on `id` (or the object list if `id` is null). Zero writes, zero leases. */
export function inspectThing(id = null) {
  if (!maySee()) {
    flashHint('inspector is not available for spectators');
    return false;
  }
  let target = null;
  if (id != null) {
    if (!canInspectThing(id)) return false;
    target = objectOfId(id) ?? id;
  }
  if (mode !== 'see') {
    if (setWorkspaceMode('see', { quiet: !!target }) !== 'see') return false;
  }
  if (target) Sel.set([target]);
  return true;
}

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
/** Individual origins: a group turn (in world axes) or resize takes each thing about its own pivot, not the group's shared centre. Viewer state. */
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
setBuildingProbe(() => mode === 'edit', () => mode !== null);

const outlines = new Map(), STAND_IN = new THREE.Vector3(0.4, 0.4, 0.4);
function outlineFor(id) {
  let h = outlines.get(id);
  if (!h) { h = new THREE.Box3Helper(new THREE.Box3(), 0x8fe8c8); h.material.transparent = true; h.userData.noCamCollide = h.userData.overlay = true; h.visible = false; scene.add(h); outlines.set(id, h); }
  return h;
}
let outlineTurn = 0, picked = [];
const boxed = (id) => entities.get(id)?.children.some((c) => c.userData?.giOutline === 'picked');
/** The selected things that wear a mark of their own: an empty's octahedron, which takes the selection's colour, a light's shape, or a decal's box. */
function markPicked(ids) {
  const own = new Set(), marks = [];
  for (const id of ids) for (const c of entities.get(id)?.children ?? []) { if (c.userData?.emptyMarker) { marks.push(c); own.add(id); } else if (c.userData?.dot || c.userData?.giOutline === 'picked') own.add(id); }
  for (const m of picked) if (!marks.includes(m)) m.material = m.userData.looks[0];
  for (const m of marks) m.material = m.userData.looks[1];
  picked = marks; return own;
}
/** Every selected thing outlined, the active one brighter. What has no shape to outline wears its octahedron or its light's shape, or a
 *  box when it has neither (one still loading, a small one where it will stand; a headset draws no outline). What is hidden in my view wears nothing. Viewport ▾ bounding boxes: a box round each as well. The first
 *  MM.MAX_GROUP boxes are measured again every frame, and MM.MAX_GROUP of the rest in turn, so a big selection costs a bounded amount a frame. */
function drawOutlines() {
  const s = Sel.selection(), all = mode !== null && s.kind === 'things' ? s.ids : [];
  if (mode === null) clearSelectOutline();
  const marked = markPicked(all), drawn = mode === null ? new Map() : syncSelectOutline(all.filter((id) => !boxed(id)), entities), ids = all.filter((id) => !outOfMyView(entities.get(id)) && ((boxesWanted() && !boxed(id)) || (!drawn.has(id) && !marked.has(id))));
  for (const [id, h] of outlines) if (!ids.includes(id)) { h.removeFromParent(); h.dispose?.(); outlines.delete(id); }
  const extra = ids.length - MM.MAX_GROUP, from = extra > 0 ? (outlineTurn = (outlineTurn + MM.MAX_GROUP) % extra) : 0;
  ids.forEach((id, i) => {
    const o = entities.get(id); const h = outlineFor(id);
    h.material.opacity = id === all[0] ? 1 : 0.55;
    if (!o) { h.visible = false; return; }
    const k = i - MM.MAX_GROUP;
    if (h.visible && k >= 0 && (k - from + extra) % extra >= MM.MAX_GROUP) return;
    o.updateWorldMatrix(true, true); h.box.setFromObject(o); if (h.box.isEmpty()) h.box.setFromCenterAndSize(o.getWorldPosition(_mc), STAND_IN); h.visible = true;
  });
}

let inspector = null, stripFor = null;   // stripFor: the thing the strip names (its lock box acts on it), or null
function ensureInspector() {
  if (!inspector) { inspector = document.createElement('div'); inspector.className = 'edit-selbar'; }
  return inspector;
}
const showSelbar = () => claimStatus('selection', { priority: 4, node: ensureInspector() });
/** The selection bar as a surface other editors write to (socket-edit.js paints its anchor line through this). */
export function setInspectorHtml(line) {
  paint(ensureInspector(), line); stripFor = null;
  showSelbar();
}
function showInspector(id) {
  const meta = metaOf(id) ?? {};
  ensureInspector(); stripFor = id;
  const label = String(objectNameOf(id));
  const locked = isLocked(id);
  inspector.innerHTML =
    `<span><b>${escapeHtml(label.slice(0, 34))}</b></span>` +
    (locked
        ? `<span style="color:var(--dim)">locked — only a builder who may lift the lock edits it, until unchecked</span>`
        : `<span style="color:var(--dim)">drag move · <kbd>${FIXED_KEYS.shift}</kbd>+drag up/down · ` +
          `<kbd>G</kbd> move · <kbd>E</kbd> rotate · <kbd>R</kbd> scale · <kbd>F</kbd> frame · <kbd>X</kbd> remove · <kbd>${keyLabel('cancel')}</kbd> done</span>`) +
    `<label title="nail it down: while locked, nobody's drags, edits or scripts change it (server-enforced) — sitting on it and using it (doors, handlers) stay open; a builder who may lift the lock edits through it" style="display:flex;gap:4px;align-items:center;cursor:pointer">` +
    `<input type="checkbox" data-bact="lock"${locked ? ' checked' : ''}><span class="sp-ico" aria-hidden="true">${iconSvg(locked ? 'lock' : 'lockOpen', 14)}</span> lock</label>`;
  inspector.querySelector('[data-bact="lock"]').onchange = (ev) => {
    const on = ev.target.checked;
    Edits.lock(id, on).then(() => { if (selected?.id === id) showInspector(id); });
  };
  showSelbar();
}
export function hideInspector() { stripFor = null; releaseStatus('selection'); }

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
function endDrags() {
  cancelDrag();
  for (const f of dragCancels) f();
}
function cancelDrag() {
  const d = dragging; dragging = null;
  if (!d?.armed) return false;
  MM.finish(d.g, d.gen, true); release();
  flashHint('move cancelled — nothing written');
  return true;
}
const dragCancels = [];
/** Another surface's drag (gizmo.js) ends with this one. */
export function onDragCancel(fn) { dragCancels.push(fn); }
/** Measure every selected thing's box again now. */
onEditHold((id) => {
  if (dragging && (dragging.g ? MM.idsOf(dragging.g) : [dragging.id]).includes(id)) return true;
  const sid = mode === 'edit' ? primaryThing() : null;
  return sid != null && (id === sid || id === MM.leadOf(sid, tool));
});
function followSelection() {
  if (dragging?.armed && (Sel.mark() !== dragging.mark || MM.reparented(dragging.g))) cancelDrag();
  const sid = mode === 'edit' ? primaryThing() : null; const obj = sid != null ? entities.get(sid) : null;
  if (obj) { if (!selected || selected.id !== sid || selected.obj !== obj) selected = { id: sid, obj }; }
  else if (selected && !dragging) selected = null;
  if (obj && stripFor != null && stripFor !== sid) showInspector(sid);   // a Ctrl- or Shift-click made another thing the active one
  drawOutlines();
}
bus.on('selection', followSelection);
bus.on('build-mode', () => drawOutlines()); bus.on('view-prefs', () => drawOutlines());
for (const ev of ['entity', 'mount', 'myview']) bus.on(ev, () => { if (mode === 'see') drawOutlines(); });
/** Build rights ended while building, or gained while in read-only mode: close cleanly back to plain view. */
bus.on('your-rights', () => {
  if (mode === 'edit' && !mayEdit()) {
    setWorkspaceMode(null, { quiet: true });
    flashHint("Builder mode closed: you don't have build rights here.", 6000);
    return;
  }
  if (mode === 'see' && !mayEdit()) seeEnteredWithoutEdit = true;
  if (mode === 'see' && seeEnteredWithoutEdit && mayEdit()) {
    setWorkspaceMode(null, { quiet: true });
    flashHint(`You have build rights here now — press ${keyLabel('panel:edit')} for builder mode.`, 5000);
    return;
  }
  if (mode === 'see' && !maySee()) {
    setWorkspaceMode(null, { quiet: true });
    flashHint('Inspector closed.', 4000);
  }
});
bus.on('pose-revert', ({ id, only } = {}) => { if (!dragging || dragging.gen) return;
  if (only?.every((k) => k === 'mesh')) return;
  if (MM.touches([dragging.id], id)) dragging.reverted = true; });
pushHostHook(followSelection);
/** For probes: how the viewport marks what is selected, with a line or a box, and where that mark is. */
export const selectionMarks = () => [...[...selectOutlineDebug().drawn].map(([id, own]) => ({ id, how: 'line', box: own.reduce((b, m) => b.expandByObject(m), new THREE.Box3()) })),
  ...[...outlines].filter(([, h]) => h.visible).map(([id, h]) => ({ id, how: 'box', box: h.box }))];
export const selectionView = () => { const at = selected && selectionMarks().find((m) => m.id === selected.id);
  return { id: selected?.id ?? null, visible: !!at, min: at?.box.min.toArray() ?? [0, 0, 0], max: at?.box.max.toArray() ?? [0, 0, 0] }; };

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
let _center = null, _lookDir = null;
/** Ground or surface point where the camera is currently looking (capped to 12 m from camera/body). */
function lookSpawnPoint() {
  if (camera) {
    _center ??= new THREE.Vector2(0, 0);
    _lookDir ??= new THREE.Vector3();
    raycaster.setFromCamera(_center, camera);
    const targets = [];
    for (const o of entities.values()) if (o) targets.push(o);
    const hits = raycaster.intersectObjects(targets, true);
    if (hits.length && hits[0].distance <= 20) {
      const h = hits[0];
      const n = h.face?.normal ? h.face.normal.clone().transformDirection(h.object.matrixWorld) : null;
      if (!n || n.y > 0.6) return h.point.clone();
    }
    if (raycaster.ray.intersectPlane(groundPlane, _hit)) {
      const origin = camera.position;
      const d = _hit.clone().sub(origin); d.y = 0;
      if (d.length() <= 14) return new THREE.Vector3(_hit.x, heightAt(_hit.x, _hit.z), _hit.z);
    }
    camera.getWorldDirection(_lookDir);
    _lookDir.y = 0;
    if (_lookDir.lengthSq() < 1e-6) _lookDir.set(Math.sin(myState.yaw ?? 0), 0, Math.cos(myState.yaw ?? 0));
    else _lookDir.normalize();
    const x = camera.position.x + _lookDir.x * 4, z = camera.position.z + _lookDir.z * 4;
    return new THREE.Vector3(x, heightAt(x, z), z);
  }
  const yaw = myState.yaw ?? 0;
  const x = myState.pos.x + Math.sin(yaw) * 2.5, z = myState.pos.z + Math.cos(yaw) * 2.5;
  return new THREE.Vector3(x, heightAt(x, z), z);
}

/** Place one entity with `components` where the camera is looking via the same `create` verb agents use, then select it. */
/** The wall the middle of the view meets, within reach: {point, n (level, out of the wall), floor (its height at the wall's foot)}, or null. */
function wallInView() {
  raycaster.setFromCamera(new THREE.Vector2(0, 0), camera);
  const h = raycaster.intersectObjects([...entities.values()].filter(Boolean), true).find((x) => x.distance > 0.15 && x.face); if (!h || h.distance > 20) return null;
  const n = h.face.normal.clone().transformDirection(h.object.matrixWorld); if (n.dot(raycaster.ray.direction) > 0) n.negate();
  if (Math.abs(n.y) > 0.3) return null;
  n.setY(0).normalize();
  // the floor at its foot: what is laid there, or the ground
  raycaster.set(h.point.clone().addScaledVector(n, 0.1), new THREE.Vector3(0, -1, 0));
  const under = raycaster.intersectObjects([...entities.values()].filter(Boolean), true).find((x) => x.face), ground = heightAt(h.point.x, h.point.z);
  return { point: h.point.clone(), n, floor: Math.max(ground, under?.point.y ?? ground) };
}
/** `facing`: a flat thing (a mirror) stood up: hung on the wall in the middle of the view, where that is looked at but never into the
 *  floor (`yOffset` is half its height), or with no wall there, on the ground with its upper face to the camera.
 *  `at` ({pos, q}): exactly there instead. */
export async function createAtLook(components, { what = 'create', yOffset = 0, facing = false, at = null } = {}) {
  setBuildMode(true, { quiet: true });
  cancelGhost();
  const wall = facing ? wallInView() : null, p = at ? new THREE.Vector3(...at.pos) : wall ? wall.point.addScaledVector(wall.n, 0.02) : lookSpawnPoint();
  const y = wall ? Math.max(p.y, wall.floor + yOffset) : p.y + yOffset, pos = at?.pos ?? [+p.x.toFixed(3), +y.toFixed(3), +p.z.toFixed(3)];
  const yaw = wall ? Math.atan2(wall.n.x, wall.n.z) : Math.atan2(camera.position.x - p.x, camera.position.z - p.z), up = Math.SQRT1_2, r6 = (v) => +v.toFixed(6);
  const q = facing ? { q: [Math.cos(yaw / 2) * up, Math.sin(yaw / 2) * up, -Math.sin(yaw / 2) * up, Math.cos(yaw / 2) * up].map(r6) } : at?.q ? { q: at.q } : {};   // turned to face, then a quarter turn about x
  const id = '$new';
  const r = await Edits.sendOps([OP.create(id, { transform: { pos, ...q }, components })], { what, expect: false });
  if (r?.ok) {
    const pick = r.ids?.[id] ?? r.id;
    if (pick) selectWhenHere(pick);
  }
  return r;
}
export async function createPictureAtLook() {
  const { pickPicture } = await import('../realize/pictures.js');
  const src = await pickPicture();
  if (!src) return null;
  return createAtLook({ picture: { src, width: 1 }, label: 'picture' }, { what: 'create picture' });
}
/** Where the camera looks, on whatever solid thing or ground is there, and the turn that lays a decal on it: its +Y out of the
 *  surface, the picture's top up a wall, or away from the camera on a floor. */
function decalPose() {
  _center ??= new THREE.Vector2(0, 0); raycaster.setFromCamera(_center, camera);
  const hit = raycaster.intersectObjects([...entities.values()].filter(Boolean), true).find((h) => h.distance <= 20 && h.face && !h.object.userData?.emptyMarker && !h.object.userData?.isGizmo && isVisibleInScene(h.object));
  const y = new THREE.Vector3(0, 1, 0), at = hit ? hit.point.clone() : lookSpawnPoint();
  if (hit) { y.copy(hit.face.normal).transformDirection(hit.object.matrixWorld); if (y.dot(raycaster.ray.direction) > 0) y.negate(); }
  const top = Math.abs(y.y) > 0.7 ? raycaster.ray.direction.clone() : new THREE.Vector3(0, 1, 0);
  const z = top.addScaledVector(y, -top.dot(y)).negate(); if (z.lengthSq() < 1e-6) z.set(0, 0, 1).addScaledVector(y, -y.z); z.normalize();
  return { pos: at.toArray().map((v) => +v.toFixed(3)), q: new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().makeBasis(new THREE.Vector3().crossVectors(y, z), y, z)).toArray() };
}
export async function createDecalAtLook() {
  const { pickPicture, pictureAspect } = await import('../realize/pictures.js');
  const src = await pickPicture(); if (!src) return null;
  const tall = await pictureAspect(src).catch(() => 1), w = tall > 1 ? 1 / tall : 1;
  return createAtLook({ decal: { texture: src, size: [+w.toFixed(3), 0.4, +(w * tall).toFixed(3)] }, label: 'decal' }, { what: 'create decal', at: decalPose() });
}
export async function createSoundAtLook() {
  const { pickSound } = await import('../realize/sounds.js');
  const src = await pickSound();
  if (!src) return null;
  return createAtLook({ sound: { src }, label: 'sound' }, { what: 'create sound', yOffset: 1 });
}
export async function placeBlueprintAtLook(hash, label = 'blueprint') {
  setBuildMode(true, { quiet: true });
  cancelGhost();
  const p = lookSpawnPoint();
  const pos = [+p.x.toFixed(3), +p.y.toFixed(3), +p.z.toFixed(3)];
  const r = await Edits.copyBlueprint(hash, { pos });
  if (r?.ok) {
    const pick = r.id ?? Object.values(r.ids ?? {})[0];
    if (pick) selectWhenHere(pick);
    flashHint(html`placed <b>${escapeHtml(label)}</b>`, 2400);
  }
  return r;
}

export async function holdPicture() {
  if (!mayEdit()) { refuseWrite(); return; }
  const ask = ++pickAsk;
  const { pickPicture } = await import('../realize/pictures.js');
  const src = await pickPicture();
  if (src && ask === pickAsk) await holdGhost(`@picture:${src}`, 'picture');
}
export async function holdGhost(lib, label) {
  if (!setBuildMode(true, { quiet: true })) { refuseWrite(); return; }   // nothing in hand that a click couldn't put down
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
    ghost = { obj, lib, yaw: 0, scale: 1 }; obj.userData.overlay = true;
    scene.add(obj);
    collapseAll();
    flashHint(lib === '@light' || lib === '@empty'
      ? html`placing ${lib === '@light' ? html`a <b>light</b>` : html`an <b>empty</b>`} — click to place · <kbd>${keyLabel('cancel')}</kbd> cancel`
      : html`placing <b>${label ?? meshOf(lib) ?? ''}</b> — click to place · <kbd>Q</kbd>/<kbd>E</kbd> turn · <kbd>,</kbd>/<kbd>.</kbd> size · <kbd>${keyLabel('cancel')}</kbd> cancel`, 6000);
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
  if (e.code === 'KeyQ' || e.code === 'KeyE') ghost.yaw += (e.code === 'KeyQ' ? 1 : -1) * (fine ? GHOST_TURN_FINE : GHOST_TURN);   // keys: ghostKeys
  else if (e.code === 'Comma' || e.code === 'Period') { const k = fine ? GHOST_SIZE_FINE : GHOST_SIZE; ghost.scale = THREE.MathUtils.clamp(ghost.scale * (e.code === 'Period' ? k : 1 / k), 0.1, 12); }   // keys: ghostKeys
  else return false;
  ghost.yaw = Math.atan2(Math.sin(ghost.yaw), Math.cos(ghost.yaw));
  flashHint(html`turned <b>${Math.round(ghost.yaw * 180 / Math.PI)}°</b> · size <b>×${ghost.scale.toFixed(2)}</b>`, 1500);
  return true;
}

/** Nearest ancestor (or self) carrying an entityId (meshes sit under their entity root). */
const entityRootOf = (obj) => { for (let o = obj; o; o = o.parent) if (o.userData?.entityId) return o; return null; };
const entityIdOf = (obj) => entityRootOf(obj)?.userData.entityId ?? null;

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
    if (!n || n.y > 0.6) return { point: h.point.clone(), onto: entityIdOf(h.object) };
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
  if (dragging?.armed && selected) { const d = meshDelta(); if (d) { dragging.last = d; MM.pose(dragging.g, d); } }
}

/** What the pointer has done since the press, as one delta for every thing in the drag (multi-move.js pose). */
function meshDelta() {
  const g = dragging.g, many = g.items.length > 1, dx = dragging.clientX - dragging.startX;
  if (dragging.mode === 'rotate') return { turn: new THREE.Quaternion().setFromAxisAngle(_up, -dx * 0.012) };
  if (dragging.mode === 'scale') {
    let lo = 0, hi = Infinity;
    for (const it of g.items) for (const v of it.s?.toArray() ?? []) { const a = Math.abs(v); if (a > 0) { lo = Math.max(lo, 0.1 / a); hi = Math.min(hi, 12 / a); } }
    const k = THREE.MathUtils.clamp(Math.exp(dx * 0.006), Math.min(lo, 1), Math.max(hi, 1));
    return { scale: new THREE.Vector3(k, k, k) };
  }
  if (dragging.vertical) {
    const fov = camera.fov * Math.PI / 180;
    const dy = (dragging.startY - dragging.clientY) * (2 * dragging.depth * Math.tan(fov / 2)) / innerHeight;
    let least = -Infinity;
    for (const it of g.items) if (it.w) least = Math.max(least, heightAt(it.w.x, it.w.z) - it.w.y);
    if (many) least = Math.min(0, least);
    return { move: new THREE.Vector3(0, Math.max(least, dy), 0) };
  }
  if (many) {
    raycaster.setFromCamera(mouse, camera);
    dragging.plane ??= MM.planeGrab(raycaster.ray, dragging.startPos);
    const move = MM.planeMove(raycaster.ray, dragging.plane, dragging.startPos);
    return move && { move };
  }
  const aim = aimPoint(dragging.id); if (!aim) return null;
  const to = aim.point.clone().add(dragging.grab); if (aim.onto && aim.onto !== dragging.startOnto) to.y = aim.point.y;
  return { move: to.sub(dragging.startPos) };
}
const still = (d) => !d || (d.move ? Math.max(Math.abs(d.move.x), Math.abs(d.move.y), Math.abs(d.move.z)) < 0.005
  : d.turn ? Math.abs(d.turn.w) > Math.cos(0.5e-4) : d.scale ? d.scale.equals(_one) : true);
const _one = new THREE.Vector3(1, 1, 1);

globalThis.__buildDrag = () => (dragging ? { id: dragging.id, armed: dragging.armed, tool, mode: dragging.mode, multi: (dragging.g?.items.length ?? 0) > 1, gen: dragging.gen ?? 0, follow: dragging.follow, skipped: dragging.skipped } : null);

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
  const go = () => { if (entities.has(id)) { if (mode === 'edit') Sel.setIfUnchanged(since, [id]); return; } if (performance.now() - t0 < ms) setTimeout(go, 60); };
  go();
}

function isLocked(id) { return !!componentMapOf(id)?.lock; }
function commitPlace(d) {
  MM.pose(d.g, d.last);
  const recs = Edits.plannedView().entities ?? {}, tf = (x, ob) => OP.setTransform(recs[x] ?? {}, x, { pos: [ob.position.x, ob.position.y, ob.position.z], q: ob.quaternion.toArray(), scale: scaleOf(ob) });
  const out = MM.ops(d.g, (x, ob) => (recs[x] ? { ops: [tf(x, ob)] } : null));
  if (out.errors.length) { flashHint(out.errors.join(' · '), 5000); return false; }
  const n = d.g.items.length;
  Edits.sendOps(out.ops, { what: n > 1 ? `move ${n} things` : `move ${d.id}`, base: out.base });
  return true;
}

const _up = new THREE.Vector3(0, 1, 0);

export function undo() {
  deselect(); return Edits.undo();
}
/** Redo ends a drag in hand as undo does, then redoes. It leaves the selection's status strip as it was: only the drag ends. */
export function redo() { endDrags(); return Edits.redo(); }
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
let seePress = null;
let seeTouch = null;
let lastSeeTouchAt = -Infinity;
const SEE_TOUCH_SLOP = 10, SEE_TOUCH_MS = 500;
/** Is every node along `o`'s ancestor chain visible? Three.js's Raycaster ignores `visible = false`, so read-only
 *  picking checks this explicitly — hidden things and hidden collider proxies are never hit, while solid visible
 *  walls in front ARE hit and naturally occlude anything behind them. */
function isVisibleInScene(o) {
  for (let n = o; n; n = n.parent) if (n.visible === false) return false;
  return true;
}
/** Read-only pick: nearest visible object, verified against shared `levelFor` (and the server's `see` list when
 *  available). Returns the resolved root entity id or null; never reaches through walls or hits hidden/proxy things. */
export function pickVisibleThing(nx, ny) {
  mouse.set(nx, ny);
  raycaster.setFromCamera(mouse, camera);
  const minDist = minAimRayDistance(raycaster.ray.origin, raycaster.ray.direction, myState.pos, { locked: document.pointerLockElement === canvas, near: 0 });
  const targets = [];
  for (const o of entities.values()) if (o && isVisibleInScene(o)) targets.push(o);
  const hit = raycaster.intersectObjects(targets, true).find((h) => h.distance > minDist && isVisibleInScene(h.object));
  if (!hit) return null;
  const eid = entityIdOf(hit.object);
  if (!eid) return null;
  const root = objectOfId(eid) ?? eid;
  if (Edits.clientLevelFor(root) === 'none') return null;
  if (seePickCheck && !seePickCheck(root)) return null;
  return root;
}
/** Read-only pick at screen coordinates (or screen center when pointer-locked / omitted). */
export function pickVisibleAt(clientX = null, clientY = null) {
  if (document.pointerLockElement === canvas || clientX == null || clientY == null) return pickVisibleThing(0, 0);
  const r = canvas.getBoundingClientRect?.();
  const w = r?.width || innerWidth || 1, h = r?.height || innerHeight || 1;
  const left = r?.width ? r.left : 0, top = r?.height ? r.top : 0;
  return pickVisibleThing(((clientX - left) / w) * 2 - 1, -((clientY - top) / h) * 2 + 1);
}
addEventListener('blur', () => { seePress = null; seeTouch = null; });
canvas.addEventListener('touchstart', (e) => {
  if (mode !== 'see' || pointerVeto()) { seeTouch = null; return; }
  const ts = e.targetTouches ?? e.touches;
  if (!ts || ts.length !== 1) { seeTouch = null; return; }
  const t = ts[0];
  seeTouch = { id: t.identifier, x: t.clientX, y: t.clientY, t: performance.now() };
}, { passive: true });
addEventListener('touchmove', (e) => {
  if (!seeTouch) return;
  const list = e.touches ?? e.changedTouches ?? [];
  for (let i = 0; i < list.length; i++) {
    const t = list[i];
    if (t.identifier === seeTouch.id && Math.hypot(t.clientX - seeTouch.x, t.clientY - seeTouch.y) > SEE_TOUCH_SLOP) { seeTouch = null; return; }
  }
}, { passive: true });
addEventListener('touchcancel', () => { seeTouch = null; }, { passive: true });
addEventListener('touchend', (e) => {
  const st = seeTouch;
  if (!st) return;
  const list = e.changedTouches ?? [];
  let match = null;
  for (let i = 0; i < list.length; i++) if (list[i].identifier === st.id) { match = list[i]; break; }
  if (!match) return;
  seeTouch = null;
  lastSeeTouchAt = performance.now();
  if (mode !== 'see') return;
  if (Math.hypot(match.clientX - st.x, match.clientY - st.y) > SEE_TOUCH_SLOP || lastSeeTouchAt - st.t > SEE_TOUCH_MS) return;
  const picked = pickVisibleAt(match.clientX, match.clientY);
  if (picked) Sel.set([picked]); else Sel.clear();
}, { passive: true });
addEventListener('mouseup', (e) => {
  const sp = seePress; seePress = null;
  if (sp && mode === 'see' && Math.hypot(e.clientX - sp.x, e.clientY - sp.y) <= 5) {
    const picked = pickVisibleAt(e.clientX, e.clientY);
    if (picked) Sel.set([picked]); else Sel.clear();
    return;
  }
  const p = barePress; barePress = null;
  if (!p || mode !== 'edit' || Math.hypot(e.clientX - p.x, e.clientY - p.y) > 5) return;
  deselectAll(); if (socketSelected()) deselectSocket();
});
let marquee = null; const _mc = new THREE.Vector3(), _mb = new THREE.Box3();
function marqueeMove(e) { if (!marquee) return; const x0 = Math.min(marquee.x, e.clientX), y0 = Math.min(marquee.y, e.clientY);
  Object.assign(marquee.el.style, { left: `${x0}px`, top: `${y0}px`, width: `${Math.abs(e.clientX - marquee.x)}px`, height: `${Math.abs(e.clientY - marquee.y)}px`, display: 'block' }); }
function marqueeEnd(e) { const m = marquee; marquee = null; if (!m) return; m.el.remove(); removeEventListener('mousemove', marqueeMove); removeEventListener('mouseup', marqueeEnd);
  if (Math.hypot(e.clientX - m.x, e.clientY - m.y) < 5) return;
  const x0 = Math.min(m.x, e.clientX), x1 = Math.max(m.x, e.clientX), y0 = Math.min(m.y, e.clientY), y1 = Math.max(m.y, e.clientY); const ids = new Set();
  const W = state.st?.entities ?? {};
  for (const [id, o] of entities) { if (!o || !o.visible || outOfMyView(o) || !clickable(W, id)) continue; _mb.setFromObject(o); if (_mb.isEmpty()) continue;
    _mb.getCenter(_mc).project(camera); if (_mc.z > 1) continue;
    const sx = (_mc.x + 1) / 2 * innerWidth, sy = (1 - _mc.y) / 2 * innerHeight;
    if (sx >= x0 && sx <= x1 && sy >= y0 && sy <= y1) { const root = objectOfId(id) ?? id; if (entities.get(root)?.visible && clickable(W, root)) ids.add(root); } }
  if (ids.size) bus.emit('edit-select-add', [...ids]); }

function pickHit(nx, ny) {
  mouse.set(nx, ny);
  raycaster.setFromCamera(mouse, camera);
  const targets = [];
  for (const o of entities.values()) if (o) targets.push(o);
  const W = state.st?.entities ?? {};
  return raycaster.intersectObjects(targets, true).find((h) => { const eid = entityIdOf(h.object); return eid && clickable(W, eid) && !outOfMyView(h.object); }) ?? null;
}

canvas.addEventListener('mousedown', (e) => {
  if (e.button !== 0) return;
  if (mode === 'see') {
    if (performance.now() - lastSeeTouchAt < 700) return;
    if (e.altKey || document.pointerLockElement || pointerVeto()) return;   // keys: editCamera
    seePress = { x: e.clientX, y: e.clientY };
    return;
  }
  if (mode !== 'edit') return;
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
  let root = entityRootOf(hit.object);
  if (!root) return;
  const hit0 = root.userData.entityId;
  if (e.ctrlKey || e.metaKey) { bus.emit('edit-extend', clickPick(hit0, primaryThing(), objectOfId)); e.preventDefault(); return; }   // keys: selectExtend
  const s0 = Sel.selection();
  const { id: pressed, many: many0 } = MM.pressOf(hit0, s0.kind === 'things' ? s0.ids : [], primaryThing(), objectOfId);
  const id = many0 ? MM.leadOf(pressed, tool) : pressed;
  if (id !== hit0) root = entities.get(id) ?? root;
  const shiftPick = e.shiftKey && !!primaryThing();   // keys: selectExtend
  const keepMany = !shiftPick && many0;
  if (keepMany) pressedFirst(pressed, s0.ids);
  else if (!shiftPick) select(pressed);
  const many = many0 ? s0.ids : null;
  const fol = many && tool !== 'pivot' ? MM.followersOf(id, (x) => MM.takes(x, tool)) : { ids: [], skipped: [] };
  const aim = aimPoint(id);
  const at = root.getWorldPosition(new THREE.Vector3());
  dragging = {
    id,
    mark: Sel.mark(),
    pressed,
    armed: false,
    refused: tool !== 'select' && !MM.takes(id, tool),
    startX: e.clientX,
    startY: e.clientY,
    clientY: e.clientY,
    vertical: e.shiftKey,   // keys: meshMove
    shiftPick,
    keepMany,
    many,
    follow: fol.ids, skipped: fol.skipped.length,
    g: null,
    last: null,
    clientX: e.clientX,
    startPos: at,
    startOnto: aim?.onto ?? null,
    depth: camera.position.distanceTo(at),
    grab: aim ? at.clone().sub(aim.point) : new THREE.Vector3(),
    plane: fol.ids.length ? (raycaster.setFromCamera(mouse, camera), MM.planeGrab(raycaster.ray, at, hit.point)) : null,
    mode: tool,
  };
  e.preventDefault();
});

function pressedFirst(first, ids) { Sel.set(ids, 'things', first); showInspector(first); }

const DRAG_SLOP = 4;
addEventListener('mousemove', (e) => {
  if (!dragging) return;
  dragging.clientY = e.clientY;
  dragging.clientX = e.clientX;
  if (dragging.mode === 'select') return;
  if (!dragging.armed
      && Math.hypot(e.clientX - dragging.startX, e.clientY - dragging.startY) > DRAG_SLOP) {
    if (Sel.mark() !== dragging.mark) { dragging = null; return; }
    if (dragging.refused) { flashHint(MM.skippedHint(1, dragging.mode), 3500); dragging.mode = 'select'; dragging.traveled = true; return; }
    if (1 + dragging.follow.length > MM.MAX_GROUP) { flashHint(MM.tooManyHint(1 + dragging.follow.length), 6000); dragging = null; return; }
    if (dragging.shiftPick) {
      if (dragging.many) pressedFirst(dragging.pressed, dragging.many);
      else select(dragging.pressed);
      dragging.shiftPick = false;
    }
    if (dragging.reverted) { dragging = null; return; }
    const ids = [dragging.id, ...dragging.follow];
    dragging.g = MM.begin(ids, dragging.mode === 'rotate' ? MM.turnAbout(ids, getSpace('rotate'), ownOrigins) : dragging.mode === 'scale' ? MM.groupCentre(ids, ownOrigins) : null);
    if (!dragging.g) { dragging = null; return; }
    dragging.gen = Edits.hold(MM.idsOf(dragging.g));
    dragging.mark = Sel.mark();
    dragging.armed = true;
    const left = dragging.skipped ? MM.skippedHint(dragging.skipped, dragging.mode) : null;
    if (left) flashHint(left, 3500);
    engage('meshMove', left);
  }
});

addEventListener('mouseup', () => {
  const click = dragging && !dragging.armed && !dragging.traveled && Sel.mark() === dragging.mark;
  if (click && dragging.shiftPick) Sel.pick(dragging.pressed);
  if (click && dragging.keepMany) select(dragging.pressed);
  if (dragging?.armed) {
    release();
    const wrote = !!selected && !!entities.get(dragging.id) && !still(dragging.last) && commitPlace(dragging);
    MM.finish(dragging.g, dragging.gen, !wrote);
  }
  dragging = null;
});

canvas.addEventListener('click', (e) => {
  if (!ghost || mode !== 'edit') return;
  commitSpawn();
  e.preventDefault();
});

const escapeHooks = [];
const escapeHook = () => escapeHooks.some((f) => f());
export function setEscapeHook(fn) { escapeHooks.unshift(fn); }
bus.on('key', (e) => {
  if (e.code === 'Escape') {   // keys: none — build mode's Escape chain (editor key)
    if (e.repeat) return;
    if (dragging?.armed && cancelDrag()) { e.preventDefault(); return; }
    if (escapeHook()) { e.preventDefault(); return; }
    if (e.defaultPrevented) return;   // a menu or pop closed on this press (it declines default on document)
    if (structureTool()) setStructureTool(null);
    else if (cancelSocketArm()) { }
    else if (ghost || holdPending()) cancelGhost();
    else if (socketSelected()) deselectSocket();
    else if (primaryThing()) deselectAll();
    else if (mode) setWorkspaceMode(null);
    else return;
    e.preventDefault();
    return;
  }
  if ((e.ctrlKey || e.metaKey) && ((e.code === 'KeyZ' && e.shiftKey) || e.code === 'KeyY')) {   // keys: undo
    if (mode === 'see') { e.preventDefault?.(); refuseWrite(); return; }
    if (!Edits.hasBuildRights()) return;
    e.preventDefault?.(); redo(); return; }
  if ((e.ctrlKey || e.metaKey) && e.code === 'KeyZ') {   // keys: undo
    if (mode === 'see') { e.preventDefault?.(); refuseWrite(); return; }
    if (!Edits.hasBuildRights()) return;
    e.preventDefault(); undo(); return; }
  if (mode === 'see') {
    const sel = primaryThing();
    if (sel && (e.code === 'Delete' || e.code === 'Backspace' || (!e.ctrlKey && !e.metaKey && !e.altKey && e.code === 'KeyX'))) {   // keys: none — Delete/X refused in see mode without sending a doomed delete
      e.preventDefault?.();
      refuseWrite();
      return;
    }
    if (e.altKey && !e.ctrlKey && !e.metaKey && ['KeyG', 'KeyE', 'KeyR'].includes(e.code)) { e.preventDefault?.(); refuseWrite(); return; }   // keys: resetTransform
    if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && e.code === 'KeyG') { e.preventDefault?.(); refuseWrite(); return; }   // keys: resetTransform
    if (!e.ctrlKey && !e.metaKey && !e.altKey) {   // keys: toolKeys
      const t = { KeyQ: 'select', KeyG: 'move', KeyR: 'scale', KeyP: 'pivot' }[e.code];   // keys: toolKeys
      if (t) { setTool(t); if (t !== 'select') refuseWrite(); return; }
    }
    return;
  }
  if (mode !== 'edit') return;

  if (e.altKey && !e.ctrlKey && !e.metaKey && ['KeyG', 'KeyE', 'KeyR'].includes(e.code)) { e.preventDefault(); resetKeys({ KeyG: 'pos', KeyE: 'rot', KeyR: 'scale' }[e.code]); return; }   // keys: resetTransform
  if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && e.code === 'KeyG') { e.preventDefault(); resetKeys('all'); return; }   // keys: resetTransform
  if (ghostKey(e)) return;
  if (socketKeyDown(e)) return;
  if (!e.ctrlKey && !e.metaKey && !e.altKey) {   // keys: toolKeys
    const t = { KeyQ: 'select', KeyG: 'move', KeyE: 'rotate', KeyR: 'scale', KeyP: 'pivot' }[e.code];   // keys: toolKeys
    if (t) {
      if (t === getTool() && SPACES[t]?.length > 1) { const s = cycleSpace(t); flashHint(html`${t} in <b>${s}</b> axes · ${{ move: 'G', rotate: 'E' }[t]} again to switch`, 2200); return; }
      setTool(t); return;
    }
    if (e.code === 'KeyF' && keyTarget()) { bus.emit('edit-find', keyTarget()); return; }   // keys: none — F frames the selection (editor tool key)
    if (e.code === 'KeyX' && keyTarget()) { removeTargets(); return; }   // keys: none — X removes the selection (editor tool key)
  }
  if ((e.code === 'Delete' || e.code === 'Backspace') && keyTarget()) { e.preventDefault?.(); removeTargets(); }   // keys: none — Delete removes the selection (editor tool key)
});
