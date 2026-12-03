// multimove — the rest of the selection follows the thing being dragged (R, gym 10-17 21:40: "shift-selecting entities in
// the hierarchy and moving them in the viewport still only moves the primary selected object instead of all of them").
//
// Unity / Godot / Blender: drag one handle and EVERY selected thing moves by the same delta. Here the dragged thing (the
// gizmo's, or the mesh you grabbed) is the LEAD; each other selected thing is a FOLLOWER, and on release the lead's write
// and the followers' go out as ONE request (a batch): one act, one Ctrl+Z, and Move anyway answers a lock for the lot (Unlock asks once per locked thing).
//
// A move is the lead's world delta, added to each. A world-axes turn turns the group as one about a shared centre, as most
// editors do by default (Godot, Blender, Unity; anima-research/eidoverse-worlds#352); otherwise each follower turns or sizes
// about ITS OWN pivot (its `pivot` comp; else its origin), as typing in the multi-selection Inspector does:
//   rotate, world axes: each follower turns by the lead's world turn Δ about `about` (turnAbout), or its own pivot point
//   rotate, own axes:   each turns by the lead's LOCAL turn, about its own axes
//   scale:              each follower's scale × the lead's per-axis ratio, in its own axes, about its own pivot
// A follower whose parent (anywhere up its chain) also moves rides that parent and is left out: never moved twice. A
// thing grabbed with one of its ancestors also selected doesn't lead: the topmost selected ancestor does, and the grabbed
// thing rides it (leadOf; Unity, Blender; Rab, #352: "if I select the chair THEN shift-select the table, it only moves the
// chair"). Things are drawn in three's tree as they ride (realize/models.js), so ancestry is read off the objects.
import { THREE } from '../core.js';
import { entities, bagOf } from '../world.js';
import { sendDrag } from '../net.js';
import { reindexCollider } from '../colliders.js';
import * as Sel from './selection.js';
import * as Edits from './writes.js';
import { foldRecord } from './inspect.js';
import { inspectSchema, fieldAt } from '../../../shared/editschema.js';

const idOf = (o) => o?.userData?.entityId ?? null;
/** Is any of `obj`'s ancestors one of `set`'s things? */
function underAny(obj, set) { for (let o = obj?.parent; o; o = o.parent) { const id = idOf(o); if (id != null && set.has(id)) return true; } return false; }
/** Does `id`'s record ride one of `set`'s things, up its fold parents? For a thing with no object yet (cold read of aed2465c3). */
function ridesInFold(id, set) { for (let r = foldRecord(id), k = 0; r?.parent && k < 64; k++) { const p = r.parent.to ?? r.parent; if (set.has(p)) return true; r = foldRecord(p); } return false; }
const pivotOf = (id) => { const p = bagOf(id)?.pivot?.pos; return Array.isArray(p) && p.length === 3 && p.every(Number.isFinite) ? p : [0, 0, 0]; };

/** What a drag under `tool` that grabs `id` moves: the topmost selected thing `id` rides (anywhere up its chain) that can
 *  take the gesture (`ok`, by default `takes`), or `id` itself. Every surface that drags a group asks this first, so the
 *  grabbed thing rides its selected ancestor whichever of the two was selected first. Only a move, a turn or a size leads
 *  a group: the pivot tool moves one thing's pivot, and select never moves. */
const GROUP_TOOLS = new Set(['move', 'rotate', 'scale']);   // build.js's tools (gizmo.js MODE's keys)
export function leadOf(id, tool, ok = (x) => takes(x, tool)) {
  const s = Sel.selection(); if (!GROUP_TOOLS.has(tool) || s.kind !== 'things' || !s.ids.includes(id)) return id;
  let lead = id;
  for (let o = entities.get(id)?.parent; o; o = o.parent) { const a = idOf(o); if (a != null && s.ids.includes(a) && ok(a)) lead = a; }
  return lead;
}

/** The selected things that follow `leadId` (a lead from leadOf, which callers must ask first: an ancestor of the lead
 *  that can move would be taken as a follower, and the lead moved twice): every
 *  other live selected thing, minus those riding a thing that moves (the lead or a follower). `ok(id)` may refuse one (a
 *  gesture it can't take): it is skipped, and named in `.skipped`. Shallowest first, so a thing under a refused one follows
 *  on its own. */
export function followersOf(leadId, ok = () => true) {
  const s = Sel.selection();
  if (s.kind !== 'things' || !s.ids.includes(leadId) || s.ids.length < 2) return { ids: [], skipped: [] };
  const depth = (o) => { let d = 0; for (let p = o?.parent; p; p = p.parent) d++; return d; };
  // one with no object (not drawn yet, or gone) is asked too, so `ok` skips and names it rather than dropping it unsaid; it comes
  // after every drawn one, so whatever it rides by its record is decided first (cold read of abcad3d6b)
  const key = (id) => { const o = entities.get(id); return o ? depth(o) : Infinity; };
  const live = s.ids.filter((id) => id !== leadId).sort((x, y) => key(x) - key(y));
  const moves = new Set([leadId]);
  const ids = [], skipped = [];
  for (const id of live) {
    const o = entities.get(id);
    if (o ? underAny(o, moves) : ridesInFold(id, moves)) continue;   // it rides a thing that moves: that one carries it
    if (!ok(id)) { skipped.push(id); continue; }
    ids.push(id); moves.add(id);
  }
  return { ids, skipped };
}

/** Can `id` take this gesture (mode: 'move' | 'translate' | 'rotate' | 'scale')? The gizmo's attach test and both
 *  surfaces' follower filter. A parented thing: three parents it (realize/models.js), so its position IS the local
 *  transform pos.* edits; a thing riding a part socket (a moving node) stays out. */
export function takes(id, mode) {
  const rec = foldRecord(id); const obj = entities.get(id);
  const rides = !!rec?.parent;
  if (!rec || !obj || (rides && obj.parent !== entities.get(rec.parent.to ?? rec.parent))) return false;
  const f = fieldAt(inspectSchema(rec, id), mode === 'rotate' ? 'rot.qw' : mode === 'scale' ? 'pos.scale' : 'pos.x');
  return !!f && !f.disabled;
}
/** The hint for the `n` selected things a drag left out because `takes` refused them. */
export function skippedHint(n, mode) {
  const verb = mode === 'rotate' ? 'rotate' : mode === 'scale' ? 'resize' : 'move';
  return `${n} selected ${n === 1 ? "thing can't" : "things can't"} ${verb} this way, so ${n === 1 ? 'it stays where it is' : 'they stay where they are'}.`;
}

export const RELAY_PER_TICK = 1, RELAY_MS = 66;   // at 15 Hz: lead + pose + 1 follower ≈ 45 msg/s, under server/config.ts MSG_RATE (60)
export const CLAIM_MS = 1500;   // a live drag's claim lapses after this much silence (build.js claims)
// The most things one drag moves: 1 + CLAIM_MS / (1.5 × RELAY_MS) × RELAY_PER_TICK = 16. The relay is fixed-rate (apply), but its
// samples still land on frames, so the 1.5× headroom keeps every follower relayed within its claim from 10 to 144 Hz (multimove-test
// drives it); `end` closes every claim at release, a burst of MAX_GROUP well under the relay's 120 (#352 review, point 1)
export const MAX_GROUP = 1 + Math.floor(CLAIM_MS / (1.5 * RELAY_MS)) * RELAY_PER_TICK;
/** Why a drag of `n` things (over MAX_GROUP) didn't start. */
export const tooManyHint = (n) => `This drag would move ${n} things, but one drag moves at most ${MAX_GROUP}, so that everyone watching can see each one move. Nothing was moved.`;
const _p = new THREE.Vector3(), _q = new THREE.Quaternion(), _s = new THREE.Vector3(), _m = new THREE.Matrix4();

/** The world point a turn of `leadId` and `ids` goes about: in world axes, unless `individual`, the average of their pivot
 *  points (each one's `pivot` comp, else its origin; Godot's rule, Blender's Median Point). Else null: each about its own. */
export function turnAbout(leadId, ids, space, individual) {
  if (space !== 'world' || individual || !ids.length) return null;
  const c = new THREE.Vector3(); let n = 0;
  for (const id of [leadId, ...ids]) {
    const o = entities.get(id); if (!o) continue;
    o.updateWorldMatrix(true, false);
    c.add(new THREE.Vector3(...pivotOf(id)).applyMatrix4(o.matrixWorld)); n++;
  }
  return n ? c.divideScalar(n) : null;
}

/** Take the start: the lead's world turn and local scale, each follower's world matrix and pivot. A follower whose object
 *  is gone already stays in, marked gone: the release then writes none of the group, as it does for one gone later (ops).
 *  `about`: the world point a world-axes turn goes about (turnAbout), or null for each follower's own pivot. */
export function begin(leadId, ids, about = null) {
  const lead = entities.get(leadId); if (!lead || !ids.length) return null;
  lead.updateWorldMatrix(true, false);
  lead.matrixWorld.decompose(_p, _q, _s);
  const st = { leadId, leadPos: _p.clone(), leadQ: _q.clone(), leadScale: lead.scale.clone(), about: about?.clone() ?? null, lastSent: 0, cursor: 0, followers: [] };
  for (const id of ids) {
    const o = entities.get(id); if (!o) { st.followers.push({ id, gone: true }); continue; }
    o.updateWorldMatrix(true, false);
    st.followers.push({ id, world: o.matrixWorld.clone(), pivot: new THREE.Vector3(...pivotOf(id)), q: o.getWorldQuaternion(new THREE.Quaternion()), comps: Edits.compsOf(id) });
  }
  return st.followers.length ? st : null;
}

/** Move the followers by what the lead has done since begin. mode: 'move' | 'rotate' | 'scale'; space: 'world' | 'local'
 *  (a turn's axes). Presence only: others see it at pose cadence. */
export function apply(st, mode, space = 'world') {
  const lead = st && entities.get(st.leadId); if (!lead) return;
  lead.updateWorldMatrix(true, false);
  lead.matrixWorld.decompose(_p, _q, _s);
  const dPos = _p.clone().sub(st.leadPos);
  const dWorld = _q.clone().multiply(st.leadQ.clone().invert());            // the lead's world turn
  const dLocal = st.leadQ.clone().invert().multiply(_q);                    // …in its own axes
  const ratio = new THREE.Vector3(lead.scale.x / (st.leadScale.x || 1), lead.scale.y / (st.leadScale.y || 1), lead.scale.z / (st.leadScale.z || 1));
  // fixed-rate ticks (15 Hz on average at any frame rate): a slow frame that spans two ticks sends two ticks' followers, and
  // the clock never falls more than a tick behind (a stall doesn't become a burst)
  const now = performance.now(); const ticks = Math.min(2, Math.floor((now - st.lastSent) / RELAY_MS)); const relay = ticks > 0;
  if (relay) st.lastSent = Math.max(st.lastSent + ticks * RELAY_MS, now - RELAY_MS);
  // followers share a relay budget: the server allows ~60 messages/s per connection, and a refused release snaps the
  // whole move back, so RELAY_PER_TICK followers' samples a tick (one), round-robin (the lead and the pose take the rest)
  const sendNow = new Set();
  if (relay) for (let k = 0; k < Math.min(ticks * RELAY_PER_TICK, st.followers.length); k++) sendNow.add((st.cursor++) % st.followers.length);
  for (const [i, f] of st.followers.entries()) {
    const o = entities.get(f.id); if (!o || f.gone) continue;
    const W = f.world.clone();
    const toPiv = new THREE.Matrix4().makeTranslation(f.pivot.x, f.pivot.y, f.pivot.z), fromPiv = new THREE.Matrix4().makeTranslation(-f.pivot.x, -f.pivot.y, -f.pivot.z);
    if (mode === 'move') W.premultiply(_m.makeTranslation(dPos.x, dPos.y, dPos.z));
    else if (mode === 'rotate') {
      // own axes: the lead's local turn carried into the follower's frame, q Δl q⁻¹ (in world terms, so a stretched thing never shears)
      const dq = space === 'local' ? f.q.clone().multiply(dLocal).multiply(f.q.clone().invert()) : dWorld;
      const P = space !== 'local' && st.about ? st.about : f.pivot.clone().applyMatrix4(f.world);
      W.premultiply(new THREE.Matrix4().makeTranslation(P.x, P.y, P.z).multiply(_m.makeRotationFromQuaternion(dq)).multiply(new THREE.Matrix4().makeTranslation(-P.x, -P.y, -P.z)));
    } else if (mode === 'scale') W.multiply(toPiv.clone().multiply(_m.makeScale(ratio.x, ratio.y, ratio.z)).multiply(fromPiv));
    if (o.parent) { o.parent.updateWorldMatrix(true, false); W.premultiply(_m.copy(o.parent.matrixWorld).invert()); }
    W.decompose(o.position, o.quaternion, o.scale);
    o.updateMatrixWorld(true);
    reindexCollider(f.id);
    if (sendNow.has(i)) { const p = o.position, q = o.quaternion; sendDrag(f.id, [p.x, p.y, p.z], new THREE.Euler().setFromQuaternion(q, 'YXZ').y, [q.x, q.y, q.z, q.w], { scale: o.scale.toArray() }); }   // a group scale's sizes too (G3-029)
  }
}

/** The followers' writes, by `opsFor(id, obj)` (each surface's own: the gizmo's poseEdits, the mesh drag's setTransform;
 *  null, or { errors: [GONE] }, for a follower it finds no record of). Returns { ops, base, errors } — base: id → its
 *  components at the start, for the release's expect. A follower whose object is gone is an error, not a skip: the group
 *  is one act, so a release that can't write all of it writes none. */
export const GONE = 'A selected thing went away during the drag, so nothing was written.';
export function ops(st, opsFor) {
  const out = { ops: [], base: {}, errors: [] };
  for (const f of st?.followers ?? []) {
    const o = entities.get(f.id); if (!o || f.gone) { out.errors.push(GONE); continue; }
    // a surface that finds no record for it (opsFor gives null) has lost it the same way (Winifred, #352)
    const r = opsFor(f.id, o); if (!r) { out.errors.push(GONE); continue; }
    out.errors.push(...(r.errors ?? []));
    if (r.ops?.length) { out.ops.push(...r.ops); if (f.comps) out.base[f.id] = f.comps; }
  }
  return out;
}

// A drag's generation is edit/writes.js's (hold, putBack): one per (thing, property) for every surface, so a late refusal of an older edit
// of any surface leaves what a newer drag holds (#352 review 8d7c6b9, point 5).
/** The ids a gesture holds: its lead and its followers. */
export const idsOf = (leadId, st) => [leadId, ...(st?.followers ?? []).map((f) => f.id)];
/** The last pose sample, so others drop the claim at once: for the lead and every follower, so both surfaces close a group's
 *  claims together (architecture read D7). Send
 *  it AFTER the release request, so the request never waits behind them. */
export function end(st) {
  for (const id of st ? idsOf(st.leadId, st) : []) { const o = entities.get(id); if (o) sendDrag(id, o.position.toArray(), new THREE.Euler().setFromQuaternion(o.quaternion, 'YXZ').y, o.quaternion.toArray(), { end: true, scale: o.scale.toArray() }); }
}
