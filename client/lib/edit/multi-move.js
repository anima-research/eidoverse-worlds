import { THREE } from '../core.js';
import { orthonormalTurn } from '../parts.js';
import { entities, componentMapOf } from '../world.js';
import { sendDrag } from '../net.js';
import { reindexCollider } from '../colliders.js';
import * as Sel from './selection.js';
import * as Edits from './writes.js';
import { foldRecord } from './inspect.js';
import { inspectSchema, fieldAt } from '../../../shared/edit-schema.js';
import { clickPick } from '../../../shared/protocol/objects.js';
import { CLAIM_MS, SAMPLE_MS } from '../../../shared/live-edit.js';

const pivotOf = (id) => { const p = componentMapOf(id)?.pivot?.pos; return Array.isArray(p) && p.length === 3 && p.every(Number.isFinite) ? p : [0, 0, 0]; };

/** The ids `id` rides in the world's log, nearest first: its record's parent, that one's parent, and so on (a carrier with
 *  no record yet ends the chain after it; a loop ends it too). */
export function carriersOf(id) {
  const out = [], seen = new Set([id]);
  for (let r = foldRecord(id); r?.parent; r = foldRecord(out.at(-1))) {
    const p = r.parent.to ?? r.parent;
    if (typeof p !== 'string' || seen.has(p)) break;
    out.push(p); seen.add(p);
  }
  return out;
}
/** Does `id` name one of `ids` or a thing one of them rides? */
export const touches = (ids, id) => ids.some((x) => x === id || carriersOf(x).includes(id));

/** What a build-mode press on `hit` picks, with `ids` selected and `first` the first of them. In a multi-selection the
 *  press keeps the group (`many`) when it lands on a member: `hit` itself if it is selected, else its object (`objectOf`,
 *  shared/protocol/objects.js rootOf) if that is, so a part of a selected object drags the group whichever member is
 *  first. Otherwise the object, then the part (clickPick). */
export function pressOf(hit, ids, first, objectOf) {
  const member = ids.length > 1 ? [hit, objectOf(hit)].find((x) => ids.includes(x)) : undefined;
  return member !== undefined ? { id: member, many: true } : { id: clickPick(hit, first, objectOf), many: false };
}
const GROUP_TOOLS = new Set(['move', 'rotate', 'scale']);
/** What a drag under `tool` that grabs `id` moves: the topmost selected thing `id` rides that can take the gesture (`ok`,
 *  by default `takes`), or `id` itself. Only a move, a turn or a size leads a group. */
export function leadOf(id, tool, ok = (x) => takes(x, tool)) {
  const s = Sel.selection(); if (!GROUP_TOOLS.has(tool) || s.kind !== 'things' || !s.ids.includes(id)) return id;
  let lead = id;
  for (const a of carriersOf(id)) if (s.ids.includes(a) && ok(a)) lead = a;
  return lead;
}

/** The selected things that move with `leadId` (a lead from leadOf): every other selected thing, minus those riding one
 *  that moves. `ok(id)` may refuse one: it is skipped, and named in `.skipped`. Shallowest first, so a thing under a
 *  refused one moves on its own. */
export function followersOf(leadId, ok = () => true) {
  const s = Sel.selection();
  if (s.kind !== 'things' || !s.ids.includes(leadId) || s.ids.length < 2) return { ids: [], skipped: [] };
  const chains = new Map(s.ids.map((id) => [id, carriersOf(id)]));
  const rest = s.ids.filter((id) => id !== leadId).sort((x, y) => chains.get(x).length - chains.get(y).length);
  const moves = new Set([leadId]);
  const ids = [], skipped = [];
  for (const id of rest) {
    if (chains.get(id).some((c) => moves.has(c))) continue;
    if (!ok(id)) { skipped.push(id); continue; }
    ids.push(id); moves.add(id);
  }
  return { ids, skipped };
}

/** Can `id` take this gesture (mode: 'move' | 'translate' | 'rotate' | 'scale')? Not a thing with no object, nor one drawn
 *  anywhere but where its record puts it (on a part socket or a stand-in, or under another thing when its record rides
 *  nothing): a drag poses it in the frame it is drawn in and writes it in its record's, so the two must be the same. Nor
 *  one whose Inspector field for the gesture is disabled. */
export function takes(id, mode) {
  const rec = foldRecord(id); const obj = entities.get(id);
  if (!rec || !obj) return false;
  if (rec.parent ? obj.parent !== entities.get(rec.parent.to ?? rec.parent) : carrierDrawn(obj)) return false;
  const f = fieldAt(inspectSchema(rec, id), mode === 'rotate' ? 'rot.qw' : mode === 'scale' ? 'pos.scale' : 'pos.x');
  return !!f && !f.disabled;
}
function carrierDrawn(obj) { for (let p = obj.parent; p; p = p.parent) if (p.userData?.entityId != null) return true; return false; }
/** The hint for the `n` selected things a drag left out because `takes` refused them. */
export function skippedHint(n, mode) {
  const verb = mode === 'rotate' ? 'rotate' : mode === 'scale' ? 'resize' : 'move';
  return `${n} selected ${n === 1 ? "thing can't" : "things can't"} ${verb} this way, so ${n === 1 ? 'it stays where it is' : 'they stay where they are'}.`;
}

export const RELAY_PER_TICK = 1, RELAY_MS = SAMPLE_MS;
/** The most things one drag moves: the grabbed thing is relayed every tick, and every other one again within CLAIM_MS at
 *  RELAY_PER_TICK a tick. */
export const MAX_GROUP = 1 + Math.floor(CLAIM_MS / (1.5 * RELAY_MS)) * RELAY_PER_TICK;
/** Why a drag of `n` things (over MAX_GROUP) didn't start. */
export const tooManyHint = (n) => `This drag would move ${n} things, but one drag moves at most ${MAX_GROUP}, so that everyone watching can see each one move. Nothing was moved.`;

/** The world point a turn or a resize of `ids` goes about: unless `individual`, the average of their pivot points (each
 *  one's `pivot` comp, else its origin). Null for one thing, or with `individual`: each goes about its own. */
export function groupCentre(ids, individual) {
  if (individual || ids.length < 2) return null;
  const c = new THREE.Vector3(); let n = 0;
  for (const id of ids) {
    const o = entities.get(id); if (!o) continue;
    o.updateWorldMatrix(true, false);
    c.add(new THREE.Vector3(...pivotOf(id)).applyMatrix4(o.matrixWorld)); n++;
  }
  return n ? c.divideScalar(n) : null;
}
/** …a turn's: only in world axes. In object axes each thing turns about its own. */
export const turnAbout = (ids, space, individual) => (space === 'world' ? groupCentre(ids, individual) : null);

/** The turn that shows a thing's own axes in the world: its carrier's world frame times its own turn, leaving out its own
 *  size (so a mirrored thing's handles aren't folded by 180°), made orthonormal (a stretched carrier skews them). Under a
 *  mirrored carrier the axes keep their lines with x flipped to stay right-handed, and `.flipped` says so: a turn read in
 *  these axes then turns the thing the other way about y and z (localTurn). */
export function axesTurn(obj, out = new THREE.Quaternion()) {
  if (obj.parent) { obj.parent.updateWorldMatrix(true, false); _ax.copy(obj.parent.matrixWorld); } else _ax.identity();
  return turnOf(_ax.multiply(_ar.makeRotationFromQuaternion(obj.quaternion)), out);
}
/** The turn in a matrix's linear part, made orthonormal (z kept, then y, then x; shared parts.js orthonormalTurn). */
const turnOf = (m, out) => orthonormalTurn(m, out, 'z');
/** A turn `d` read in a thing's handle axes (axesTurn), as a turn in its own axes. */
export const localTurn = (d, flipped) => (flipped ? new THREE.Quaternion(d.x, -d.y, -d.z, d.w) : d.clone());
const _ax = new THREE.Matrix4(), _ar = new THREE.Matrix4();
/** Has a thing in the drag been put on another carrier (or off one) in the log since the drag began? Its start is then in
 *  the wrong frame. */
export const reparented = (st) => (st?.items ?? []).some((it) => !it.gone && carriersOf(it.id).join() !== it.chain);

/** How far a planar group drag carries its things, in metres, and how far from where it is pressed its plane may be met. */
export const GROUP_REACH = 20;
/** A planar group drag's hold on the level plane through `at` (the grabbed thing's origin): `ray` meets it within
 *  GROUP_REACH of `from` (the press point, else the origin). Null when it doesn't: no hold yet, so nothing moves. */
export function planeGrab(ray, at, from = at) {
  const plane = new THREE.Plane(new THREE.Vector3(0, 1, 0), -at.y), hit = new THREE.Vector3();
  return ray.intersectPlane(plane, hit) && Math.hypot(hit.x - from.x, hit.z - from.z) <= GROUP_REACH ? { at: plane, grab: at.clone().sub(hit).setY(0) } : null;
}
/** The level move of a held planar drag for `ray`: where it meets the hold's plane, plus the grab, from `at`, at most
 *  GROUP_REACH. Null with no hold or no hit. */
export function planeMove(ray, hold, at) {
  const hit = new THREE.Vector3();
  return hold && ray.intersectPlane(hold.at, hit) ? hit.add(hold.grab).sub(at).setY(0).clampLength(0, GROUP_REACH) : null;
}

/** Take the start of a drag of `ids` (the grabbed thing first): each one's own position, turn and size, and its pivot. A
 *  thing whose object is gone already stays in, marked gone: the release then writes nothing. `about`: the world point a
 *  world-axes turn or a resize goes about (groupCentre), or null for each thing's own pivot. */
export function begin(ids, about = null) {
  if (!ids.length || !entities.get(ids[0])) return null;
  const items = ids.map((id) => {
    const o = entities.get(id); if (!o) return { id, gone: true };
    o.updateWorldMatrix(true, false);
    return { id, p: o.position.clone(), q: o.quaternion.clone(), s: o.scale.clone(), w: o.getWorldPosition(new THREE.Vector3()), pivot: new THREE.Vector3(...pivotOf(id)), start: Edits.startOf(id), chain: carriersOf(id).join() };
  });
  return { items, about: about?.clone() ?? null, delta: null, leadSent: -Infinity, lastSent: 0, cursor: 0 };
}

const _mp = new THREE.Matrix4(), _inv = new THREE.Matrix4(), _a = new THREE.Matrix4(), _t = new THREE.Matrix4();
const _x = new THREE.Vector3(), _y = new THREE.Vector3(), _z = new THREE.Vector3(), _v = new THREE.Vector3(), _dq = new THREE.Quaternion();
/** Pose one thing by the drag's delta from its start. Its own size is only ever multiplied and its turn only ever turned,
 *  never read back out of a matrix, so a mirrored thing (a negative scale) stays mirrored on the axis its record has. Its
 *  carrier's frame is read now, so a thing whose unselected carrier moves during the drag rides it. */
function place(o, it, d, about) {
  if (o.parent) { o.parent.updateWorldMatrix(true, false); _mp.copy(o.parent.matrixWorld); } else _mp.identity();
  o.position.copy(it.p); o.quaternion.copy(it.q); o.scale.copy(it.s);
  if (d.move) o.position.applyMatrix4(_mp).add(d.move).applyMatrix4(_inv.copy(_mp).invert());
  else if (d.turn && d.local) {
    o.quaternion.multiply(d.turn);
    _v.copy(it.pivot).multiply(it.s);
    o.position.add(_x.copy(_v).applyQuaternion(it.q)).sub(_v.applyQuaternion(o.quaternion));
  } else if (d.turn) {
    const P = about ?? _v.copy(it.pivot).multiply(it.s).applyQuaternion(it.q).add(it.p).applyMatrix4(_mp);
    _a.copy(_mp).invert().multiply(_t.makeTranslation(P.x, P.y, P.z)).multiply(_t.makeRotationFromQuaternion(d.turn))
      .multiply(_t.makeTranslation(-P.x, -P.y, -P.z)).multiply(_mp);
    o.position.applyMatrix4(_a);
    o.quaternion.premultiply(turnOf(_a, _dq));
  } else if (d.scale) {
    o.scale.multiply(d.scale);
    if (about) {   // its pivot moves from or to the centre by the same ratio, along the handles' axes
      _v.copy(it.pivot).multiply(it.s).applyQuaternion(it.q).add(it.p).applyMatrix4(_mp).sub(about);
      if (d.axes) _v.applyQuaternion(_dq.copy(d.axes).invert());
      _v.multiply(d.scale);
      if (d.axes) _v.applyQuaternion(d.axes);
      o.position.copy(_v.add(about).applyMatrix4(_inv.copy(_mp).invert())).sub(_x.copy(it.pivot).multiply(o.scale).applyQuaternion(it.q));
      return;
    }
    o.position.add(_v.copy(it.s).sub(o.scale).multiply(it.pivot).applyQuaternion(it.q));
  }
}

const sample = (id, o, extra = {}) => { const p = o.position, q = o.quaternion;
  sendDrag(id, [p.x, p.y, p.z], new THREE.Euler().setFromQuaternion(q, 'YXZ').y, [q.x, q.y, q.z, q.w], { scale: o.scale.toArray(), ...extra }); };

/** Pose every thing in the drag by one delta from its start, the grabbed thing and the rest alike:
 *    { move: Vector3 }                 each moves by it, in the world
 *    { turn: Quaternion }              each turns by it in world axes, about `about` (begin's), else about its own pivot
 *    { turn: Quaternion, local: true } each turns by it in its own axes, about its own pivot
 *    { scale: Vector3, axes? }         each one's size times it, per axis in its own axes, about its own pivot; with
 *                                      `about`, its pivot also moves from or to that point by it, along `axes` (the
 *                                      handles' turn in the world; not needed for a ratio alike on all three)
 *  Others see it at pose cadence: the grabbed thing every RELAY_MS, and RELAY_PER_TICK of the rest in turn. */
export function pose(st, d) {
  if (!st || !d) return;
  st.delta = d;
  const now = performance.now(); const ticks = Math.min(2, Math.floor((now - st.lastSent) / RELAY_MS));
  const sendNow = new Set(); const rest = st.items.length - 1;
  if (now - st.leadSent >= RELAY_MS) { st.leadSent = now; sendNow.add(0); }
  if (ticks > 0) {
    st.lastSent = Math.max(st.lastSent + ticks * RELAY_MS, now - RELAY_MS);
    for (let k = 0; k < Math.min(ticks * RELAY_PER_TICK, rest); k++) sendNow.add(1 + (st.cursor++ % rest));
  }
  for (const [i, it] of st.items.entries()) {
    const o = !it.gone && entities.get(it.id); if (!o) continue;
    place(o, it, d, st.about);
    o.updateMatrixWorld(true);
    reindexCollider(it.id);
    if (sendNow.has(i)) sample(it.id, o);
  }
}

/** The writes, by `opsFor(id, obj)` (each surface's own; null, or { errors: [GONE] }, for a thing it finds no record of).
 *  Returns { ops, base, errors } — base: id → its writes.js startOf, for the release's expect. A thing whose object is
 *  gone is an error, not a skip: the drag is one act, so a release that can't write all of it writes none. */
export const GONE = 'A selected thing went away during the drag, so nothing was written.';
export function ops(st, opsFor) {
  const out = { ops: [], base: {}, errors: [] };
  for (const it of st?.items ?? []) {
    const o = entities.get(it.id); if (!o || it.gone) { out.errors.push(GONE); continue; }
    const r = opsFor(it.id, o); if (!r) { out.errors.push(GONE); continue; }
    out.errors.push(...(r.errors ?? []));
    if (r.ops?.length) { out.ops.push(...r.ops); if (it.start) out.base[it.id] = it.start; }
  }
  return out;
}

/** The ids a drag holds. */
export const idsOf = (st) => (st?.items ?? []).map((it) => it.id);
/** Every way a drag ends goes through here. With `back`, first put back what generation `gen` still holds (writes.js
 *  putBack, which sends those things' last samples itself). Then the last pose sample of every other thing in the drag,
 *  so others drop each claim at once and see where it stands. On a release that writes, call it AFTER the request, so the
 *  request never waits behind the samples. */
export function finish(st, gen, back = false) {
  const ids = idsOf(st), ended = back ? new Set(ids.filter((id) => Edits.holds(gen, id))) : new Set();
  if (back) Edits.putBack(gen, ids);
  for (const it of st?.items ?? []) { const o = !ended.has(it.id) && entities.get(it.id); if (o) sample(it.id, o, { end: true }); }
}
