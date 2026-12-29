import { THREE, scene, camera, canvas } from '../core.js';
import { bus } from '../base.js';
import { entities, componentMapOf, onEditHold, childrenOf } from '../world.js';
import { net } from '../net.js';
import { OBJECT_ROOTS } from '../../../shared/protocol/features.js';
import { registerSystem } from '../render/frame-loop.js';
import { sceneSelected } from '../scene-graph.js';
import { getTool, getSpace, getOwnOrigins, isBuilding, setPointerVeto, setEscapeHook, onDragCancel } from './build.js';
import * as Edits from './writes.js';
import { engage, release } from './key-hints.js';
import { flashHint, html } from '../ui/ui.js';
import { boxOf } from '../realize/models.js';
import { foldRecord } from './inspect.js';
import { editOps, poseEdits } from '../../../shared/edit-schema.js';
import * as OP from '../../../shared/requests.js';
import { TransformControls } from 'three/addons/controls/TransformControls.js';
import { gripEditing } from './grip-edit.js';
import * as MM from './multi-move.js';
import * as Sel from './selection.js';

const R2D = 180 / Math.PI;
let controls = null;
let helper = null;
let attachedId = null;
let held = false;
let cancelled = false;
let g = null;
let gen = 0;
let dragTool = null;
let selMark = 0;
let seat = null;
const proxy = new THREE.Object3D(); proxy.name = 'edit-gizmo-pivot';
let groupSeat = false;
let pivotFrame = null;
const poseOf = (o) => ({ p: o.position.clone(), q: o.quaternion.clone(), s: o.scale.clone() });
const pivotOf = (id) => { const p = componentMapOf(id)?.pivot?.pos; return Array.isArray(p) && p.length === 3 && p.every(Number.isFinite) ? p : null; };
function seatProxy() {
  const obj = attachedId && entities.get(attachedId); if (!obj) return;
  obj.updateWorldMatrix(true, false);
  const about = groupSeat ? MM.groupCentre(seatIds(attachedId), false) : null;
  proxy.position.copy(about ?? new THREE.Vector3(...(pivotOf(attachedId) ?? [0, 0, 0])).applyMatrix4(obj.matrixWorld));
  seatFlipped = MM.axesTurn(obj, proxy.quaternion).flipped; proxy.scale.set(1, 1, 1);
  proxy.updateMatrixWorld(true);
}
const restoreProxy = () => { if (!seat) return; proxy.position.copy(seat.p); proxy.quaternion.copy(seat.q); proxy.scale.copy(seat.s); proxy.updateMatrixWorld(true); };

function ensure() {
  if (controls) return controls;
  controls = new TransformControls(camera, canvas);
  controls.size = 0.8;
  helper = controls.getHelper();
  helper.name = 'edit-gizmo';
  scene.add(helper);
  scene.add(proxy);
  controls.addEventListener('dragging-changed', (e) => (e.value ? beginDrag() : (endDrag(), sync())));
  controls.addEventListener('objectChange', () => onChange(true));
  setPointerVeto(() => !!controls?.axis || !!controls?.dragging);
  addEventListener('keydown', (e) => { if (e.key === 'Control') {   // keys: gizmo
    controls.setTranslationSnap(0.1); controls.setRotationSnap(5 / R2D); controls.setScaleSnap(0.1); } });
  addEventListener('keyup', (e) => { if (e.key === 'Control') {   // keys: gizmo
    controls.setTranslationSnap(null); controls.setRotationSnap(null); controls.setScaleSnap(null); } });
  return controls;
}

const MODE = { move: 'translate', rotate: 'rotate', scale: 'scale', pivot: 'translate' };
const editable = MM.takes;
const target = (tool) => { const id = sceneSelected(); return id && MM.leadOf(id, tool); };
let seatMemo = null, seatFlipped = false;
function seatIds(id) {
  const mode = MODE[getTool()], key = `${Sel.mark()} ${id} ${mode}`;
  if (seatMemo?.key !== key) seatMemo = { key, ids: [id, ...MM.followersOf(id, (x) => editable(x, mode)).ids] };
  return seatMemo.ids;
}
/** Do the handles sit at the group's shared centre: a turn in world axes, or a resize. */
function aboutCentre(id) {
  const t = getTool();
  if (!(t === 'scale' || (t === 'rotate' && getSpace('rotate') === 'world')) || getOwnOrigins()) return false;
  const n = seatIds(id).length;
  return n > 1 && n <= MM.MAX_GROUP;
}

function sync() {
  if (held) { if (!cancelled && (!isBuilding() || Sel.mark() !== selMark || MM.reparented(g))) cancelDrag(); return; }
  const id = target(getTool());
  const want = isBuilding() && !gripEditing() && id && MODE[getTool()] && editable(id, MODE[getTool()]) ? id : null;
  if (!want) { if (attachedId) { controls?.detach(); attachedId = null; } return; }
  const c = ensure();
  groupSeat = aboutCentre(want);
  attachedId = want; seatProxy();
  if (c.object !== proxy) c.attach(proxy);
  const mode = MODE[getTool()];
  if (c.mode !== mode) c.setMode(mode);
  const sp = getSpace(getTool()) === 'object' ? 'local' : 'world';
  if (c.space !== sp) c.setSpace(sp);
  c.showX = true; c.showZ = true; c.showY = true;
}

function beginDrag() {
  if (!attachedId) return;
  held = true; cancelled = false; gen = 0; g = null; pivotFrame = null;
  dragTool = getTool(); selMark = Sel.mark();
  seat = { ...poseOf(proxy), flipped: seatFlipped };
  if (dragTool === 'pivot') {
    const o = entities.get(attachedId); if (o) { o.updateWorldMatrix(true, false); pivotFrame = o.matrixWorld.clone(); }
    engage('gizmo'); return;
  }
  let left = null;
  if (foldRecord(attachedId)) {
    const f = MM.followersOf(attachedId, (id) => editable(id, controls.mode));
    if (1 + f.ids.length > MM.MAX_GROUP) { cancelled = true; flashHint(MM.tooManyHint(1 + f.ids.length), 6000); return; }
    g = MM.begin([attachedId, ...f.ids], groupSeat ? proxy.position : null);
    if (f.skipped.length) { left = MM.skippedHint(f.skipped.length, controls.mode); flashHint(left, 3500); }
  }
  engage('gizmo', left);
}
/** What the handles have done since the press, as one delta for every thing in the drag (multi-move.js pose). */
function delta() {
  if (controls.mode === 'translate') return { move: proxy.position.clone().sub(seat.p) };
  if (controls.mode === 'scale') return { scale: proxy.scale.clone().divide(seat.s), axes: seat.q };
  return controls.space === 'local'
    ? { turn: MM.localTurn(seat.q.clone().invert().multiply(proxy.quaternion), seat.flipped), local: true }
    : { turn: proxy.quaternion.clone().multiply(seat.q.clone().invert()) };
}
const unmoved = () => proxy.position.equals(seat.p) && proxy.quaternion.equals(seat.q) && proxy.scale.equals(seat.s);
function onChange(moved = false) {
  if (!held) return;
  if (cancelled) { restoreProxy(); return; }
  if (dragTool === 'pivot') return;
  if (!g || (!gen && !moved)) return;
  // TransformControls says objectChange on every pointermove of a held handle, even when a snapped handle leaves the pose as it was
  if (!gen) { if (unmoved()) return; gen = Edits.hold(MM.idsOf(g)); }
  MM.pose(g, delta());
}
function hotspots(box) {
  const [lo, hi] = box; const mid = [0, 1, 2].map((i) => (lo[i] + hi[i]) / 2); const out = [['centre', mid]];
  for (let i = 0; i < 3; i++) for (const [w, v] of [['min', lo[i]], ['max', hi[i]]]) { const p = [...mid]; p[i] = v; out.push([i === 1 ? (w === 'min' ? 'base' : 'top') : `${'xyz'[i]} ${w === 'min' ? '−' : '+'} face`, p]); }
  for (const x of [lo[0], hi[0]]) for (const y of [lo[1], hi[1]]) for (const z of [lo[2], hi[2]]) out.push(['corner', [x, y, z]]);
  return out;
}
function endPivotDrag() {
  const id = attachedId; const obj = id && entities.get(id);
  if (!obj) return;
  obj.updateWorldMatrix(true, false);
  const frame = pivotFrame ?? obj.matrixWorld; pivotFrame = null;
  let p = proxy.position.clone().applyMatrix4(frame.clone().invert()).toArray().map((v) => Math.round(v * 1e4) / 1e4);
  const box = boxOf(id); let snapped = null;
  if (box) { const s = obj.getWorldScale(new THREE.Vector3()); let best = null;
    for (const [name, h] of hotspots(box)) { const d = Math.hypot(...h.map((v, i) => (v - p[i]) * [s.x, s.y, s.z][i])); if (d < 0.15 && (!best || d < best.d)) best = { name, h, d }; }
    if (best) { p = best.h.map((v) => Math.round(v * 1e4) / 1e4); snapped = best.name; } }
  const data = p.every((v) => v === 0) ? null : { pos: p };
  // its origin moves there (shared/protocol/objects.js originPlan); what the helper can't carry yet keeps the old pivot
  const o = data && (net.requires ?? []).includes(OBJECT_ROOTS) ? OP.setOrigin(id, Edits.recordFor(id), childrenOf(id).map((k) => [k, Edits.recordFor(k)]), p) : null;   // a world without objects keeps a pivot
  if (o?.request) Edits.sendOps([o.request], { what: `origin of ${id}`, expect: false });
  else if (data || componentMapOf(id)?.pivot) Edits.sendOps([data ? OP.set(id, 'pivot', data) : OP.unset(id, 'pivot')], { what: `pivot of ${id}`, expect: false });
  flashHint(o?.request ? (snapped ? html`origin → <b>${snapped}</b>` : 'You moved its origin. What it draws stays where it is, and it now turns, scales and swings about the new origin.')
    : snapped ? html`pivot → <b>${snapped}</b>` : data ? `You moved its pivot, and the thing itself stays where it is.${o?.refused ? ` Its origin can't be moved, because ${o.refused}.` : ''}` : 'pivot back at the origin', 2600);
  bus.emit('pivot-set', { id, pos: p, snapped });
}
function endDrag() {
  release();
  const m = g, was = cancelled; g = null; held = false; cancelled = false;
  if (was) { MM.finish(m, gen); return; }
  if (dragTool === 'pivot') { endPivotDrag(); return; }
  if (!m || !gen) return;
  MM.pose(m, delta());
  const mode = { translate: 'move', rotate: 'rotate', scale: 'scale' }[controls.mode];
  const out = MM.ops(m, (id, o) => { const rec = foldRecord(id); if (!rec) return null;
    const pose = { pos: o.position.toArray(), q: o.quaternion.toArray(), scale: o.scale.toArray() };
    return editOps(rec, id, mode === 'move' ? poseEdits(rec, id, 'move', pose) : { ...poseEdits(rec, id, 'move', pose), ...poseEdits(rec, id, mode, pose) }); });
  if (out.errors.length || !out.ops.length) { MM.finish(m, gen, true); if (out.errors.length) flashHint(out.errors.join(' · '), 5000); return; }
  const n = m.items.length;
  const what = `${mode === 'move' ? 'move' : mode === 'rotate' ? 'rotate' : 'resize'} ${n > 1 ? `${n} things` : attachedId}`;
  bus.emit('gizmo-release', { id: attachedId, ops: out.ops, ids: MM.idsOf(m) });
  Edits.sendOps(out.ops, { what, base: Object.keys(out.base).length ? out.base : null });
  MM.finish(m, gen);
}

function cancelDrag() {
  if (!held || cancelled || !attachedId) return false;
  cancelled = true; Edits.putBack(gen, g ? MM.idsOf(g) : [attachedId]); restoreProxy();
  release(); flashHint('cancelled — nothing written');
  return true;
}

export function initGizmo() {
  setEscapeHook(cancelDrag);
  onDragCancel(cancelDrag);
  registerSystem('gizmo', sync, { every: 4 });
  registerSystem('gizmo-held', () => { if (held) onChange(false); else if (attachedId && controls?.object === proxy) seatProxy(); });
  onEditHold((id) => held && (g ? MM.idsOf(g).includes(id) : id === attachedId));
  bus.on('pose-revert', ({ id, only } = {}) => {
    if (!held || gen || cancelled || dragTool === 'pivot' || only?.every((k) => k === 'mesh')) return;
    if (MM.touches(g ? MM.idsOf(g) : [attachedId], id)) cancelled = true; });
  const forgetSeat = () => { seatMemo = null; };
  bus.on('comp', forgetSeat); bus.on('entity', forgetSeat); bus.on('mount', forgetSeat);
  bus.on('tool', sync); bus.on('tool-space', sync); bus.on('selection', sync); bus.on('build-mode', sync); bus.on('comp', sync); bus.on('grip-edit', sync);
  globalThis.__gizmo = () => ({ attached: attachedId, groupSeat, proxyPos: proxy.position.toArray(), mode: controls?.mode ?? null, showX: controls?.showX, showZ: controls?.showZ, controls });
}
