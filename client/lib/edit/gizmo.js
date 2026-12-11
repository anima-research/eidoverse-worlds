import { THREE, scene, camera, canvas } from '../core.js';
import { bus } from '../base.js';
import { entities, bagOf, childrenOf } from '../world.js';
import { net, sendDrag } from '../net.js';
import { OBJECT_ROOTS } from '../../../shared/protocol/features.js';
import { registerSystem } from '../render/frameloop.js';
import { sceneSelected } from '../scenegraph.js';
import { getTool, getSpace, isBuilding, refreshOutline, setPointerVeto, setEscapeHook } from './build.js';
import * as Edits from './writes.js';
import { reindexCollider } from '../colliders.js';
import { engage, release } from './keyhints.js';
import { boxOf } from '../realize/models.js';
import { foldRecord } from './inspect.js';
import { editOps, inspectSchema, fieldAt, poseEdits } from '../../../shared/editschema.js';
import * as OP from '../../../shared/requests.js';
import { TransformControls } from 'three/addons/controls/TransformControls.js';
import { gripEditing } from './gripedit.js';

const R2D = 180 / Math.PI;
let controls = null;
let helper = null;
let attachedId = null;
let start = null;
let cancelled = false;
let lastSent = 0;
const proxy = new THREE.Object3D(); proxy.name = 'edit-gizmo-pivot';
let viaProxy = false, offset = null;
const _m = new THREE.Matrix4(), _pq = new THREE.Quaternion(), _pp = new THREE.Vector3(), _ps = new THREE.Vector3();
const pivotOf = (id) => { const p = bagOf(id)?.pivot?.pos; return Array.isArray(p) && p.length === 3 && p.every(Number.isFinite) ? p : null; };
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
  controls.addEventListener('dragging-changed', (e) => (e.value ? beginDrag() : endDrag()));
  controls.addEventListener('objectChange', onChange);
  setPointerVeto(() => !!controls?.axis || !!controls?.dragging);
  addEventListener('keydown', (e) => { if (e.key === 'Control') {   // keys: gizmo
    controls.setTranslationSnap(0.1); controls.setRotationSnap(5 / R2D); controls.setScaleSnap(0.1); } });
  addEventListener('keyup', (e) => { if (e.key === 'Control') {   // keys: gizmo
    controls.setTranslationSnap(null); controls.setRotationSnap(null); controls.setScaleSnap(null); } });
  return controls;
}

const MODE = { move: 'translate', rotate: 'rotate', scale: 'scale', pivot: 'translate' };
function editable(id, mode) {
  const rec = foldRecord(id); const obj = entities.get(id);
  const rides = !!rec?.parent;
  if (!rec || !obj || (rides && obj.parent !== entities.get(rec.parent.to ?? rec.parent))) return false;
  const sc = inspectSchema(rec, id);
  const key = mode === 'rotate' ? 'rot.qw' : mode === 'scale' ? 'pos.scale' : 'pos.x';
  const f = fieldAt(sc, key);
  return !!f && !f.disabled;
}

function sync() {
  if (start) return;
  const id = sceneSelected();
  const want = isBuilding() && !gripEditing() && id && MODE[getTool()] && editable(id, MODE[getTool()]) ? id : null;
  if (!want) { if (attachedId) { controls?.detach(); attachedId = null; viaProxy = false; } return; }
  const c = ensure();
  const obj = entities.get(want); const piv = pivotOf(want) ?? (getTool() === 'pivot' ? [0, 0, 0] : null);
  if (piv && !controls?.dragging) { if (!proxy.parent) scene.add(proxy); seatProxy(obj, piv); }
  if (attachedId !== want || viaProxy !== !!piv) { c.attach(piv ? proxy : obj); attachedId = want; viaProxy = !!piv; }
  const mode = MODE[getTool()];
  if (c.mode !== mode) c.setMode(mode);
  const sp = getSpace(getTool()) === 'object' ? 'local' : 'world';
  if (c.space !== sp) c.setSpace(sp);
  c.showX = true; c.showZ = true; c.showY = true;
}

function beginDrag() {
  if (!attachedId) return;
  engage('gizmo');
  if (viaProxy) { const obj = entities.get(attachedId); obj.updateWorldMatrix(true, false); proxy.updateMatrixWorld(true); offset = proxy.matrixWorld.clone().invert().multiply(obj.matrixWorld); }
  const rec = foldRecord(attachedId);
  start = rec ? { rec: JSON.parse(JSON.stringify(rec)), comps: Edits.compsOf(attachedId) } : null;
  cancelled = false;
}
function onChange() {
  const obj = attachedId && entities.get(attachedId); if (!obj) return;
  if (cancelled) { bus.emit('pose-revert', { id: attachedId }); return; }
  if (getTool() === 'pivot') { refreshOutline(); return; }
  if (viaProxy && offset) {
    proxy.updateMatrixWorld(true);
    _m.multiplyMatrices(proxy.matrixWorld, offset);
    if (obj.parent) { obj.parent.updateWorldMatrix(true, false); _m.premultiply(obj.parent.matrixWorld.clone().invert()); }
    _m.decompose(obj.position, obj.quaternion, obj.scale);
  }
  reindexCollider(attachedId); refreshOutline();
  const now = performance.now();
  if (now - lastSent >= 66) { lastSent = now; streamPose(attachedId, obj); }
}
function streamPose(id, obj, end = false) {
  const p = obj.position; const q = obj.quaternion;
  // yaw for older peers (the heading), q for everyone who reads it
  sendDrag(id, [p.x, p.y, p.z], new THREE.Euler().setFromQuaternion(q, 'YXZ').y, [q.x, q.y, q.z, q.w], { scale: obj.scale.toArray(), end });   // the scale tool's size too (G3-029)
}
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
  let p = proxy.position.clone().applyMatrix4(obj.matrixWorld.clone().invert()).toArray().map((v) => Math.round(v * 1e4) / 1e4);
  const box = boxOf(id); let snapped = null;
  if (box) { const s = obj.getWorldScale(new THREE.Vector3()); let best = null;
    for (const [name, h] of hotspots(box)) { const d = Math.hypot(...h.map((v, i) => (v - p[i]) * [s.x, s.y, s.z][i])); if (d < 0.15 && (!best || d < best.d)) best = { name, h, d }; }
    if (best) { p = best.h.map((v) => Math.round(v * 1e4) / 1e4); snapped = best.name; } }
  const data = p.every((v) => v === 0) ? null : { pos: p };
  // its origin moves there (shared/protocol/objects.js originPlan); what the helper can't carry yet keeps the old pivot
  const o = data && (net.requires ?? []).includes(OBJECT_ROOTS) ? OP.setOrigin(id, bagOf(id), childrenOf(id).map((k) => [k, bagOf(k)]), p) : null;   // a world without objects keeps a pivot
  if (o?.request) Edits.sendOps([o.request], { what: `origin of ${id}`, expect: false });
  else if (data || bagOf(id)?.pivot) Edits.sendOps([data ? OP.set(id, 'pivot', data) : OP.unset(id, 'pivot')], { what: `pivot of ${id}`, expect: false });
  import('../ui/ui.js').then((m) => m.flashHint(o?.request ? (snapped ? m.html`origin → <b>${snapped}</b>` : 'You moved its origin. What it draws stays where it is, and it now turns, scales and swings about the new origin.')
    : snapped ? m.html`pivot → <b>${snapped}</b>` : data ? `You moved its pivot, and the thing itself stays where it is.${o?.refused ? ` Its origin can't be moved, because ${o.refused}.` : ''}` : 'pivot back at the origin', 2600));
  bus.emit('pivot-set', { id, pos: p, snapped });
}
function endDrag() {
  release();
  if (getTool() === 'pivot') { endPivotDrag(); return; }
  if (cancelled) { cancelled = false; start = null; return; }
  const id = attachedId; const obj = id && entities.get(id);
  if (!obj || !start?.rec) { start = null; return; }
  const rec = foldRecord(id) ?? start.rec;
  const mode = { translate: 'move', rotate: 'rotate', scale: 'scale' }[controls.mode];
  const o = obj.quaternion;
  const pose = { pos: obj.position.toArray(), q: [o.x, o.y, o.z, o.w], scale: obj.scale.toArray() };
  const set = viaProxy && mode !== 'move' ? { ...poseEdits(rec, id, 'move', pose), ...poseEdits(rec, id, mode, pose) } : poseEdits(rec, id, mode, pose);
  const { ops, errors } = editOps(rec, id, set);
  if (errors.length || !ops.length) { start = null; bus.emit('pose-revert', { id }); streamPose(id, obj, true); return; }
  streamPose(id, obj, true);
  const what = `${controls.mode === 'translate' ? 'move' : controls.mode === 'rotate' ? 'turn' : 'size'} ${id}`;
  const base = start.comps ? { [id]: start.comps } : null; start = null;
  bus.emit('gizmo-release', { id, ops });
  Edits.sendOps(ops, { what, base, revert: () => Edits.revertPose(id) });
}

function cancelDrag() {
  if (!start || !attachedId) return false;
  cancelled = true; Edits.revertPose(attachedId); refreshOutline();
  import('../ui/ui.js').then((m) => m.flashHint('cancelled — nothing written'));
  return true;
}

export function initGizmo() {
  setEscapeHook(cancelDrag);
  registerSystem('gizmo', sync, { every: 4 });
  bus.on('tool', sync); bus.on('tool-space', sync); bus.on('selection', sync); bus.on('build-mode', sync); bus.on('comp', sync); bus.on('grip-edit', sync);
  globalThis.__gizmo = () => ({ attached: attachedId, viaProxy, proxyPos: proxy.position.toArray(), mode: controls?.mode ?? null, showX: controls?.showX, showZ: controls?.showZ, controls });
}
