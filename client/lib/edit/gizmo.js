// gizmo — three's TransformControls on the selected thing, in build mode: the precise version of build.js's drag.
// build.js vetoes its mesh-grab while a handle is hot (setPointerVeto); both commit the same way: ONE request with the
// full pose on release, others watching the drag at pose cadence. A thing whose transform is read-only gets no gizmo.

import { THREE, scene, camera, canvas } from '../core.js';
import { bus } from '../base.js';
import { entities, bagOf, onEditHold } from '../world.js';
import { sendDrag } from '../net.js';
import { registerSystem } from '../render/frameloop.js';
import { sceneSelected } from '../scenegraph.js';
import { getTool, getSpace, isBuilding, refreshOutline, setPointerVeto, setEscapeHook, onDragCancel } from './build.js';
import * as Edits from './writes.js';
import { reindexCollider } from '../colliders.js';
import { engage, release } from './keyhints.js';
import { flashHint, html } from '../ui/ui.js';
import { boxOf } from '../realize/models.js';
import { foldRecord } from './inspect.js';
import { editOps, poseEdits } from '../../../shared/editschema.js';
import * as OP from '../../../shared/requests.js';
import { TransformControls } from 'three/addons/controls/TransformControls.js';
import { gripEditing } from './gripedit.js';
import * as MM from './multimove.js';   // the rest of the selection follows the drag (R, gym 10-17 21:40)
import * as Sel from './selection.js';

const R2D = 180 / Math.PI;
let controls = null;
let helper = null;
let attachedId = null;
let start = null;        // { rec, comps? } at drag start (the components the release's expect names)
let cancelled = false;   // Esc during the drag: the thing goes back, the release writes nothing
let multi = null;        // the other selected things following this drag (edit/multimove.js), or null
let gen = 0;             // this drag's generation (writes.js hold): a late refusal of an older one leaves its things to this one
let dragTool = null;     // the tool at the press: a tool key mid-drag changes the next drag, not this one (#352 review, point 4)
let lastSent = 0;
// the pivot (Roblox's PivotOffset): with a `pivot` comp the handles ride a PROXY at the pivot, oriented as the thing,
// and the thing follows it: objWorld = proxy × offset (offset fixed at drag start), so a turn or a size goes about the pivot.
const proxy = new THREE.Object3D(); proxy.name = 'edit-gizmo-pivot';
let viaProxy = false, offset = null;
let pivotFrame = null;   // a pivot drag's thing's world matrix at the press: the release measures the proxy against it
let pin = null;          // a cancelled drag's thing, held here while the handle is still down (its pose after the put-back, or at the press)
const _m = new THREE.Matrix4(), _pq = new THREE.Quaternion(), _pp = new THREE.Vector3(), _ps = new THREE.Vector3();
const poseOf = (o) => (o ? { p: o.position.clone(), q: o.quaternion.clone(), s: o.scale.clone() } : null);
const pivotOf = (id) => { const p = bagOf(id)?.pivot?.pos; return Array.isArray(p) && p.length === 3 && p.every(Number.isFinite) ? p : null; };
/** Put the proxy at obj's pivot in the world, turned as obj is, unscaled. */
function seatProxy(obj, piv) {
  obj.updateWorldMatrix(true, false);
  obj.matrixWorld.decompose(_pp, _pq, _ps);
  proxy.position.copy(new THREE.Vector3(...piv).applyMatrix4(obj.matrixWorld));
  proxy.quaternion.copy(_pq); proxy.scale.set(1, 1, 1);
  proxy.updateMatrixWorld(true);
}

function ensure() {
  if (controls) return controls;
  controls = new TransformControls(camera, canvas);
  controls.size = 0.8;
  helper = controls.getHelper();
  helper.name = 'edit-gizmo';
  scene.add(helper);
  // a release re-seats the controls at once (sync): a tool key during the drag is held off until it ends (sync returns early
  // while one is in flight), and the next press must not come before the four-frame sync with the new tool and the old seat,
  // a pivot drag on the thing itself measuring a proxy left elsewhere (bot #352 `41`)
  controls.addEventListener('dragging-changed', (e) => (e.value ? beginDrag() : (endDrag(), sync())));
  controls.addEventListener('objectChange', () => onChange(true));
  setPointerVeto(() => !!controls?.axis || !!controls?.dragging);
  // Ctrl held = snapping (Blender's Ctrl, Maya's grid): 10 cm, 5°, 0.1×
  addEventListener('keydown', (e) => { if (e.key === 'Control') {   // keys: gizmo
    controls.setTranslationSnap(0.1); controls.setRotationSnap(5 / R2D); controls.setScaleSnap(0.1); } });
  addEventListener('keyup', (e) => { if (e.key === 'Control') {   // keys: gizmo
    controls.setTranslationSnap(null); controls.setRotationSnap(null); controls.setScaleSnap(null); } });
  return controls;
}

const MODE = { move: 'translate', rotate: 'rotate', scale: 'scale', pivot: 'translate' };
/** Can this thing take THIS gesture? A thing riding a part socket can't be dragged. A lock doesn't stop the drag: the
 *  release asks the authority, which asks a person who may lift it. */
const editable = MM.takes;   // the gesture test the followers share (edit/multimove.js)
/** The thing the handles go on under `tool`: the selection's first, or the topmost selected thing it rides, which is what
 *  moves (MM.leadOf: the chair selected with its table moves the table, and the chair rides it; Rab, #352). The pivot tool
 *  moves one thing's pivot: always the first's. */
const target = (tool) => { const id = sceneSelected(); return id && MM.leadOf(id, tool); };

function sync() {
  // a drag in flight keeps its handles even if a lock lands meanwhile: the release asks the authority. Leaving build mode, or
  // a selection without its thing first or without one of its followers, cancels it as Esc does, as the mesh drag's does
  // (build.js followSelection; #352 review 8d7c6b9, points 2, 3)
  if (start) { if (!cancelled && (!isBuilding() || target(dragTool) !== attachedId || !MM.idsOf(attachedId, multi).every((x) => Sel.selection().ids?.includes(x)))) cancelDrag(); return; }
  const id = target(getTool());
  const want = isBuilding() && !gripEditing() && id && MODE[getTool()] && editable(id, MODE[getTool()]) ? id : null;   // the grip editor's handles replace these
  if (!want) { if (attachedId) { controls?.detach(); attachedId = null; viaProxy = false; } return; }
  const c = ensure();
  const obj = entities.get(want); const piv = pivotOf(want) ?? (getTool() === 'pivot' ? [0, 0, 0] : null);   // the pivot tool starts at the origin when there is none
  if (piv && !controls?.dragging) { if (!proxy.parent) scene.add(proxy); seatProxy(obj, piv); }   // between drags it follows the thing (others move it too)
  if (attachedId !== want || viaProxy !== !!piv) { c.attach(piv ? proxy : obj); attachedId = want; viaProxy = !!piv; }
  const mode = MODE[getTool()];
  if (c.mode !== mode) c.setMode(mode);
  const sp = getSpace(getTool()) === 'object' ? 'local' : 'world';
  if (c.space !== sp) c.setSpace(sp);   // the tool's space (build.js SPACES)
  // every axis: rotate commits q; scale is per axis
  c.showX = true; c.showZ = true; c.showY = true;
}

function beginDrag() {
  if (!attachedId) return;
  if (viaProxy) { const obj = entities.get(attachedId); obj.updateWorldMatrix(true, false); proxy.updateMatrixWorld(true); offset = proxy.matrixWorld.clone().invert().multiply(obj.matrixWorld); }
  pin = poseOf(entities.get(attachedId));   // a drag over the cap starts cancelled: it holds the lead where the press found it
  const rec = foldRecord(attachedId);
  start = rec ? { rec: JSON.parse(JSON.stringify(rec)), comps: Edits.compsOf(attachedId) } : null;
  cancelled = false;
  dragTool = getTool();
  // every other selected thing moves with it (the pivot tool moves one thing's pivot: never a group's). One that can't take
  // this gesture (a part socket's occupant) stays put, and the hint says so
  multi = null; let left = null;
  if (start && dragTool !== 'pivot') {
    const f = MM.followersOf(attachedId, (id) => editable(id, controls.mode));
    // over the cap the drag doesn't start: held where the log has it (as Esc holds it), nothing written. It holds nothing
    // either (generation 0 is no gesture's), so an older drag's refusal still puts its things back; and it claims no key
    // hints, which would outrank the flash saying why (#352 review, Fable)
    if (1 + f.ids.length > MM.MAX_GROUP) { gen = 0; cancelled = true; flashHint(MM.tooManyHint(1 + f.ids.length), 6000); return; }
    multi = MM.begin(attachedId, f.ids);
    // a follower left out is said beside the keys for the whole drag (the flash is for after a short one: the keys outrank it)
    if (f.skipped.length) { left = MM.skippedHint(f.skipped.length, controls.mode); flashHint(left, 3500); }
  }
  engage('gizmo', left);
  // nothing is held until the handle first moves the thing (onChange), as the mesh drag holds nothing until it arms: a press that
  // never moves takes nothing from an older edit, puts nothing back and writes nothing (Winifred, review of aed2465c3). Set here on
  // every path, so no exit puts back by the previous drag's generation. The pivot tool's drag moves the pivot, never the thing,
  // and its release writes no transform: it never holds (bot #352 `2`)
  gen = 0;
  // …and since an older refusal may then put the thing back mid-drag, the release measures where the proxy ended against the
  // frame the thing had at the press (where the proxy was seated), not where it stands at the release
  pivotFrame = null;
  if (dragTool === 'pivot') { const o = entities.get(attachedId); if (o) { o.updateWorldMatrix(true, false); pivotFrame = o.matrixWorld.clone(); } }
}
const gizmoGesture = () => ({ translate: 'move', rotate: 'rotate', scale: 'scale' }[controls?.mode] ?? 'move');
/** `moved`: the handle moved it (objectChange), not the per-frame relay of a handle held still. */
function onChange(moved = false) {
  const obj = attachedId && entities.get(attachedId); if (!obj) return;
  // a cancelled drag whose handle is still down holds the thing where it was left: after the put-back (cancelDrag), or where the
  // press found it (over the cap, which puts nothing back), and again wherever the log puts it meanwhile ('place', below: a
  // reset, an older edit's put-back). The handle moves nothing else (the followers aren't applied) and no geometry is touched
  if (cancelled) { if (pin) { obj.position.copy(pin.p); obj.quaternion.copy(pin.q); obj.scale.copy(pin.s); obj.updateMatrixWorld(true); reindexCollider(attachedId); refreshOutline(); } return; }
  if (dragTool === 'pivot') { refreshOutline(); return; }   // the pivot tool moves the pivot only: the thing stays
  // the first move takes the lead and its followers from any older edit still out (a late refusal of it then puts back nothing);
  // until then nothing is posed or relayed, so a put-back meanwhile stands (and cancels the drag: pose-revert, below)
  if (!gen && !moved) return;
  if (viaProxy && offset) {   // the thing follows the proxy: world = proxy × offset, then into its parent's frame
    proxy.updateMatrixWorld(true);
    _m.multiplyMatrices(proxy.matrixWorld, offset);
    if (obj.parent) { obj.parent.updateWorldMatrix(true, false); _m.premultiply(obj.parent.matrixWorld.clone().invert()); }
    _m.decompose(obj.position, obj.quaternion, obj.scale);
  }
  // …and a move is a pose that differs from the press's: TransformControls says objectChange on every pointermove of a held
  // handle, a snapped one's wobble leaving the pose as it was too (cold read of abcad3d6b). Any difference counts (3 mm: MM82)
  if (!gen) { if (pin && obj.position.equals(pin.p) && obj.quaternion.equals(pin.q) && obj.scale.equals(pin.s)) return; gen = Edits.hold(MM.idsOf(attachedId, multi)); }
  reindexCollider(attachedId); refreshOutline();
  if (multi) MM.apply(multi, gizmoGesture(), controls.space === 'local' ? 'local' : 'world');
  bus.emit('selection-moved');   // the other selected things' boxes follow (panels.js)
  const now = performance.now();
  if (now - lastSent >= MM.RELAY_MS) {
    lastSent = now; const p = obj.position; const q = obj.quaternion;
    // yaw for older peers (the heading), q for everyone who reads it
    sendDrag(attachedId, [p.x, p.y, p.z], new THREE.Euler().setFromQuaternion(q, 'YXZ').y, [q.x, q.y, q.z, q.w]);
  }
}
// the pivot tool's release: where the proxy ended, in the thing's own frame (before scale), snapped to the nearest
// hotspot of the model's box within 15 cm (centre, the 6 face centres with base and top among them, the 8 corners);
// one pivot write
function hotspots(box) {
  const [lo, hi] = box; const mid = [0, 1, 2].map((i) => (lo[i] + hi[i]) / 2); const out = [['centre', mid]];
  for (let i = 0; i < 3; i++) for (const [w, v] of [['min', lo[i]], ['max', hi[i]]]) { const p = [...mid]; p[i] = v; out.push([i === 1 ? (w === 'min' ? 'base' : 'top') : `${'xyz'[i]} ${w === 'min' ? '−' : '+'} face`, p]); }
  for (const x of [lo[0], hi[0]]) for (const y of [lo[1], hi[1]]) for (const z of [lo[2], hi[2]]) out.push(['corner', [x, y, z]]);
  return out;
}
function endPivotDrag() {
  const id = attachedId; const obj = id && entities.get(id); start = null;
  if (cancelled) { cancelled = false; return; }
  if (!obj) return;
  obj.updateWorldMatrix(true, false);
  const frame = pivotFrame ?? obj.matrixWorld; pivotFrame = null;
  let p = proxy.position.clone().applyMatrix4(frame.clone().invert()).toArray().map((v) => Math.round(v * 1e4) / 1e4);
  const box = boxOf(id); let snapped = null;
  if (box) { const s = obj.getWorldScale(new THREE.Vector3()); let best = null;
    for (const [name, h] of hotspots(box)) { const d = Math.hypot(...h.map((v, i) => (v - p[i]) * [s.x, s.y, s.z][i])); if (d < 0.15 && (!best || d < best.d)) best = { name, h, d }; }
    if (best) { p = best.h.map((v) => Math.round(v * 1e4) / 1e4); snapped = best.name; } }
  const data = p.every((v) => v === 0) ? null : { pos: p };   // back at the origin = no pivot
  Edits.sendOps([data ? OP.set(id, 'pivot', data) : OP.unset(id, 'pivot')], { what: `pivot of ${id}`, expect: false });
  flashHint(snapped ? html`pivot → <b>${snapped}</b>` : data ? 'pivot moved — the thing stays where it is' : 'pivot back at the origin', 2200);
  bus.emit('pivot-set', { id, pos: p, snapped });
}
/** A release that writes nothing: the lead and every follower go back where the log has it, together (architecture read D6). */
function abort(m, id) { start = null; Edits.putBack(gen, MM.idsOf(id, m)); MM.end(m); }
function endDrag() {
  release();
  const m = multi; multi = null;
  if (dragTool === 'pivot') { endPivotDrag(); return; }   // a pivot drag (it has no followers); a switch to pivot mid-drag is not one
  if (cancelled) { cancelled = false; start = null; MM.end(m); return; }
  const id = attachedId; const obj = id && entities.get(id);
  if (!obj || !start?.rec) { abort(m, id); return; }
  // a press the handle never moved holds nothing and writes nothing: an older edit's preview it stood on stays that edit's, to be
  // written or put back by its own answer (bot review of f60a13524, `4`; Winifred and the cold read of aed2465c3)
  if (!gen) { start = null; return; }
  const rec = foldRecord(id) ?? start.rec;
  // only the fields this gesture moved and this thing HAS (shared/editschema.js poseEdits); editOps makes them one transform
  const mode = { translate: 'move', rotate: 'rotate', scale: 'scale' }[controls.mode];
  const o = obj.quaternion;
  const pose = { pos: obj.position.toArray(), q: [o.x, o.y, o.z, o.w], scale: obj.scale.toArray() };
  // about a pivot, a turn or a size ALSO moves the origin (it swings round the pivot): send the position with it
  const set = viaProxy && mode !== 'move' ? { ...poseEdits(rec, id, 'move', pose), ...poseEdits(rec, id, mode, pose) } : poseEdits(rec, id, mode, pose);
  const { ops, errors } = editOps(rec, id, set);   // the authority asks about locks
  if (errors.length || !ops.length) { abort(m, id); return; }
  // the followers' writes ride the same request: each one's own fields (a turn about its pivot moves its origin too). Posed
  // once more first: a follower's object swapped since the last objectChange (a tier change, a demotion or a load finishing;
  // realize/models.js exempts only what world.js isEditHeld says is held: the primary, the gizmo's lead, a drag's) stands at the fold's pose, and a gizmo held still sends no objectChange (#352 D2)
  if (m) MM.apply(m, gizmoGesture(), controls.space === 'local' ? 'local' : 'world');
  const more = MM.ops(m, (fid) => { const fr = foldRecord(fid); if (!fr) return null;   // gone from the fold: MM.ops says so (GONE)
    const o2 = entities.get(fid).quaternion; const fp = { pos: entities.get(fid).position.toArray(), q: [o2.x, o2.y, o2.z, o2.w], scale: entities.get(fid).scale.toArray() };
    return editOps(fr, fid, mode === 'move' ? poseEdits(fr, fid, 'move', fp) : { ...poseEdits(fr, fid, 'move', fp), ...poseEdits(fr, fid, mode, fp) }); });
  if (more.errors.length) { abort(m, id); flashHint(more.errors.join(' · '), 5000); return; }
  const all = [...ops, ...more.ops];
  // the drag was presence; the release is ONE request (one act, one Ctrl+Z; a lock asks once per locked thing, and Move anyway takes the lot), expecting where the drag started
  const n = 1 + (m?.followers.length ?? 0);
  const what = `${controls.mode === 'translate' ? 'move' : controls.mode === 'rotate' ? 'rotate' : 'resize'} ${n > 1 ? `${n} things` : id}`;
  const base = start.comps || Object.keys(more.base).length ? { ...(start.comps ? { [id]: start.comps } : {}), ...more.base } : null; start = null;
  bus.emit('gizmo-release', { id, ops: all, ids: [id, ...(m?.followers.map((f) => f.id) ?? [])] });
  Edits.sendOps(all, { what, base });   // the release is newer than the arm: it takes what it moves again (writes.js); every follower writes an op
  MM.end(m ?? { leadId: id });   // after the request, so it never queues behind the last samples; a lone drag's lead ends too
}

/** Esc mid-drag: cancel the gesture (nothing is written; the thing goes back). */
function cancelDrag() {
  if (!start || !attachedId) return false;
  cancelled = true; Edits.putBack(gen, MM.idsOf(attachedId, multi)); refreshOutline(); pin = poseOf(entities.get(attachedId));
  // the drag's keys go now, not at the release, or they'd outrank the flash saying it was cancelled (bot #352, review of 400af0c51, `6`)
  // at once, not a microtask later: a transform reset that ended this drag flashes its own line right after (resetKeys)
  release(); flashHint('cancelled — nothing written');
  return true;
}

export function initGizmo() {
  setEscapeHook(cancelDrag);
  onDragCancel(() => { if (!cancelled) cancelDrag(); });   // a deselect, an undo, a redo or a reset mid-drag (build.js endDrags)
  registerSystem('gizmo', sync, { every: 4 });   // selection/tool/lock changes are rare; a few frames' lag is invisible
  // a drag in hand is posed and relayed every frame, as the mesh drag is (updateBuild): TransformControls sends objectChange
  // only when the pointer moves, and a handle held still must keep its claims (the lead's and the followers' round-robin)
  // fresh on everyone else's screen (bot #352 `3`)
  registerSystem('gizmo-held', () => { if (start && !cancelled) onChange(false); });
  onEditHold((id) => !!start && id === attachedId);   // the thing a drag in flight moves is held from demotion, whatever the tool is now
  // a put-back of the lead, a thing it rides or a follower between the press and the first move leaves the drag's start (the
  // followers' matrices, the expect) behind the log: the drag is cancelled and holds where the put-back leaves it (repin, below),
  // as the mesh drag drops such a press (build.js dragging.reverted). A put-back of the geometry alone moved nothing
  bus.on('pose-revert', ({ id, only } = {}) => {
    if (!start || gen || cancelled || dragTool === 'pivot' || only?.every((k) => k === 'mesh')) return;
    let hit = MM.idsOf(attachedId, multi).includes(id);
    for (let o = entities.get(attachedId)?.parent; o && !hit; o = o.parent) hit = o.userData?.entityId === id;
    if (hit) { cancelled = true; pin = poseOf(entities.get(attachedId)); } });
  // a cancelled drag holds its thing where anything but the handle last drew it: a reset on the record (Winifred, review of
  // 400af0c51, 1), an older edit's put-back, someone else's move (realize/models.js says 'place' once it has set the pose; a thing
  // riding another takes its new pose from its mount, which says 'mount' after the 'place': Winifred, review of 1ca0564a5, `12`)
  const repin = (id) => { if (start && cancelled && id === attachedId) pin = poseOf(entities.get(id)) ?? pin; };
  bus.on('entity', ({ id, kind }) => { if (kind === 'place') repin(id); });
  bus.on('mount', ({ id }) => repin(id));
  bus.on('tool', sync); bus.on('tool-space', sync); bus.on('selection', sync); bus.on('build-mode', sync); bus.on('comp', sync); bus.on('grip-edit', sync);
  globalThis.__gizmo = () => ({ attached: attachedId, viaProxy, proxyPos: proxy.position.toArray(), mode: controls?.mode ?? null, showX: controls?.showX, showZ: controls?.showZ, controls });   // harness window
}
