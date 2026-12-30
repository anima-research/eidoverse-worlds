import { THREE } from './core.js';
import { bus } from './base.js';
import { entities } from './world.js';
import { outOfMyView } from './edit/my-view.js';
import { remotes, serverNow } from './player/remotes.js';
import { colliders, suspendCollider } from './colliders.js';
import { pushHostHook } from './render/auto-hooks.js';
import { colliderFor } from '../../shared/body-scale.js';
import { commandIs, keyLabel } from '../../shared/input.js';
import { TRACK } from '../../shared/mover.js';
const CHUNK = TRACK.cap - 0.5;
import { replica, net, sendRequest as rawSend, identities } from './net.js';
import { flashHint } from './ui/ui.js';
import { logChat } from './ui/chat.js';
import { register as registerAction } from './ui/actions.js';
import { setPressFx, pressFxOn } from './realize/emitters.js';
import { advanceSim, tickOf, ENGINES, engineViewM, worldPose } from '../../shared/protocol/sim-layer.js';
import { createShover, obbOf, aabbOfObb, contactOf, smoother } from '../../shared/shove.js';
import { simEntry } from '../../shared/sim.js';
import { simInputsMissing, requestSimInputs } from '../../shared/protocol/sim-inputs.js';
import { planLaunch } from '../../shared/protocol/launch-plan.js';
import { REACH, HAND_Y, KICK } from '../../shared/protocol/phys-const.js';
import { r3 } from '../../shared/protocol/round.js';
import { clockRtt } from './server-clock.js';
import { onWorldChange } from './state.js';
import { plain, nameOf, called } from './ui/entity-names.js';
import { html } from './ui/markup.js';
import { xrActive } from './xr/xr-ask.js';
import { grabOf, holdPoseOf, fingerPose, armPose, bothArms, pickGrip, HAND_REACH, NEAR_GRAB } from '../../shared/grab.js';

const TRACK_MS = 200, TRACK_MIN = 0.05;
const THROW = { speed: 8, arc: 0.45, lob: 0.6 };
const PUNT_POWER = 4;

let hooks = null;
export function initHandActions(h) { hooks = h; pushHostHook(() => frame()); }
export const myAvatar = () => hooks?.me() ?? null;
let presenting = () => false;
export const bindPresenting = (fn) => { presenting = fn; };

function suspendTree(id, on) {
  suspendCollider(id, on);
  const obj = entities.get(id);
  if (!obj?.traverse) return;
  obj.traverse((o) => {
    if (o === obj) return;
    const cid = o.userData?.entityId;
    if (cid != null && cid !== id && (on || (!holds[cid] && !presOwns(cid) && !settles.has(cid)))) suspendCollider(cid, on);
  });
}

let holds = {};
const pulls = new Map();
bus.on('holds', (h) => {
  const before = holds; holds = h && typeof h === 'object' ? h : {};
  for (const id of Object.keys(before)) if (!holds[id]) { released(id); pulls.delete(id);
    if (!flying(id) && entities.has(id) && !compsOf(id)?.motion) { startSettle(id); bus.emit('pose-revert', { id }); } }
  for (const id of Object.keys(holds)) if (!before[id] || before[id].by !== holds[id].by) { suspendTree(id, true); startPull(id); }
  if (pressing && holds[pressing]?.by !== net.you) void useHeld('up', pressing);
});
function startPull(id) {
  const obj = entities.get(id); if (!obj) return;
  obj.updateWorldMatrix(true, false); const from = obj.getWorldPosition(new THREE.Vector3());
  const hand = handOf(holds[id].by, holds[id].hand ?? 'right'); const d = hand ? from.distanceTo(hand) : 0;
  pulls.set(id, { from, t0: performance.now(), dur: Math.min(400, Math.max(120, d / 8 * 1000)) });
}
onWorldChange((ev) => {
  if (ev.preview) return;   // somebody's drag, not a write: whoever holds the thing still does
  if (ev.type === 'change' && holds[ev.id] && ['pose', 'parent', 'gone', 'born'].includes(ev.what)) { const { [ev.id]: _, ...rest } = holds; holds = rest; released(ev.id);
    if (ev.what === 'pose' || ev.what === 'parent') startSettle(ev.id); }
  else if (ev.type === 'change' && settles.has(ev.id)) { if (ev.what === 'pose' || ev.what === 'parent') startSettle(ev.id); else if (ev.what === 'gone' || ev.what === 'born') endSettle(ev.id, false); }
  else if (ev.type === 'reset') { forgetHolds(); for (const id of [...settles.keys()]) endSettle(id, false); }
});
let SETTLE_MS = 120;
const flying = (id) => presOwns(id) || !!replica.sim?.sim?.bodies?.[id];
const settles = new Map();
const drawnHeld = new Map();
function startSettle(id) {
  const obj = entities.get(id); if (!obj || flying(id) || compsOf(id)?.motion) return;
  const s = settles.get(id); const at = s?.drawn ?? drawnHeld.get(id);
  if (!at) return;
  if (s?.truth) { obj.position.copy(s.truth.p); obj.quaternion.copy(s.truth.q); }
  const from = { p: at.p.clone(), q: at.q.clone() };
  settles.set(id, { from, drawn: { p: from.p.clone(), q: from.q.clone() }, t0: performance.now(), dur: SETTLE_MS, truth: null });
  drawnHeld.delete(id);
}
function endSettle(id, restore = true) {
  const s = settles.get(id); if (!s) return; settles.delete(id);
  const obj = entities.get(id);
  if (restore && obj && s.truth) { obj.position.copy(s.truth.p); obj.quaternion.copy(s.truth.q); obj.updateWorldMatrix(true, false); }
  if (s.truth && !holds[id] && !presOwns(id)) suspendTree(id, false);
}
const easeOut = (k) => 1 - (1 - k) ** 3;
const _sp = new THREE.Vector3(), _sq = new THREE.Quaternion(), _st = new THREE.Quaternion();
function drawSettles(now) {
  for (const [id, s] of settles) {
    const obj = entities.get(id);
    if (!obj || holds[id] || presOwns(id)) { endSettle(id, false); continue; }
    if (!s.truth) { s.truth = { p: obj.position.clone(), q: obj.quaternion.clone() }; suspendTree(id, true); }
    const k = s.dur > 0 ? Math.min(1, (now - s.t0) / s.dur) : 1;
    if (k >= 1) { endSettle(id); continue; }
    obj.position.copy(s.truth.p); obj.quaternion.copy(s.truth.q); obj.updateWorldMatrix(true, false);
    obj.getWorldPosition(_sp); obj.getWorldQuaternion(_st);
    const e = easeOut(k);
    _sp.lerpVectors(s.from.p, _sp, e); _sq.copy(s.from.q).slerp(_st, e);
    setWorldPose(obj, _sp, _sq); s.drawn.p.copy(_sp); s.drawn.q.copy(_sq);
  }
}
function settledTruth(id) {
  const s = settles.get(id), obj = entities.get(id); if (!s?.truth || !obj) return null;
  const p = obj.position.clone(), q = obj.quaternion.clone();
  obj.position.copy(s.truth.p); obj.quaternion.copy(s.truth.q); obj.updateWorldMatrix(true, false); const w = obj.getWorldPosition(new THREE.Vector3());
  obj.position.copy(p); obj.quaternion.copy(q); obj.updateWorldMatrix(true, false);
  return w;
}
export const holdsNow = () => holds;
const heldSeen = new Map(); let heldN = 0;
const myHolds = () => { const mine = Object.keys(holds).filter((id) => holds[id].by === net.you);
  for (const id of mine) if (!heldSeen.has(id)) heldSeen.set(id, ++heldN);
  for (const id of heldSeen.keys()) if (!mine.includes(id)) heldSeen.delete(id);
  return mine.sort((a, b) => heldSeen.get(b) - heldSeen.get(a)); };
function forgetHolds() { const was = holds; holds = {}; for (const id of Object.keys(was)) released(id); }
function released(id) {
  if (!presOwns(id)) suspendTree(id, false);
}
function presenceIdOf(actorId) {
  if (actorId === net.you) return null;
  for (const [pid, vid] of identities) if (vid === actorId) return pid;
  return undefined;
}

let arrived = false, moving = null, lastTrack = 0, trackedAt = null, lastMove = null, lastTeleport = 0, arriveFails = 0;
const feet = () => { const p = hooks?.myPos(); return p ? [p.x, p.y, p.z] : null; };
const worldHasPhysics = () => { const es = replica.st?.entities; if (!es) return false; if (es['@world']?.c['physics-engine']) return true;
  for (const id in es) if (es[id].c.physics?.kind === 'dynamic' || es[id].c.grabbable) return true; return false; };
bus.on('cut-adopted', () => { arrived = false; trackedAt = null; forgetHolds(); stuck = null; arriveFails = 0; });
bus.on('seat-vacated', (at) => { if (arrived && Array.isArray(at) && at.length === 3) { trackedAt = at.slice(); stuck = null; } });
bus.on('seat-vacating', (p) => {
  if (!arrived || !p) return;
  const prev = moving;
  const wait = Promise.resolve(prev).then(() => p).then((r) => {
    if (arrived && Array.isArray(r?.at) && r.at.length === 3) { trackedAt = r.at.slice(); stuck = null; }
    return true;
  }, () => false).finally(() => { if (moving === wait) { moving = null; lastTrack = performance.now(); } });
  moving = wait;
});
let lagMs = 0;
function bodyArgs() {
  const me = hooks?.me?.(); if (!me) return {};
  const h = me.bodyHeight?.(), s = me.userScale;
  return { ...(typeof h === 'number' && Number.isFinite(h) && h > 0 ? { height: h } : {}), ...(typeof s === 'number' && Number.isFinite(s) && s > 0 ? { scale: s } : {}) };
}
async function sendRequest(verb, args, { noTeleport = false } = {}) {   // noTeleport: a shove's, for its re-arrive
  if (verb === 'move') args = { ...args, ...bodyArgs() };
  if (lagMs && (verb === 'throw' || verb === 'drop' || verb === 'punt')) await new Promise((res) => setTimeout(res, lagMs));
  const r = await rawSend(verb, args);
  if (verb === 'move' || r?.refused?.code !== 'not-here') return r;
  arrived = false; trackedAt = null; arriveFails = 0; stuck = null;
  return (await track(true, { noTeleport })) ? rawSend(verb, args) : r;
}
export { sendRequest as requestWithBody };
/** I came back to a spot the authority won't have me on, so it doesn't know my body and I could pick nothing up: main.js
 *  takes me to the start, once; if that fails too, the refusal is said. */
const lost = (r) => { if (arriveFails === 1 && ['spawn', 'solid'].includes(r.refused.code)) bus.emit('arrival-refused', r); else refused('move', r); };
async function track(force = false, { noTeleport = false } = {}) {
  if (!replica.active || !net.joined) return false;
  if (hooks?.seated?.()) return arrived;
  const to = feet(); if (!to) return false;
  if (moving) { await moving; if (!force) return arrived; }
  const go = async () => {
    if (!arrived) {
      const r = await sendRequest('move', { to: to.map(r3) }); lastMove = { arrive: true, ok: !!r?.ok, refused: r?.refused?.code };
      if (r?.ok) { arrived = true; trackedAt = r.at ?? to; }
      if (arrived) { arriveFails = 0; stuck = null; return true; }
      arriveFails++; stuck = { at: to, until: performance.now() + 2000 * 2 ** Math.min(arriveFails - 1, 3), arrival: true };
      if (!noTeleport && ['too-fast', 'solid'].includes(r?.refused?.code) && !myHolds().length && performance.now() - lastTeleport > 3000) {
        lastTeleport = performance.now();
        const t = await sendRequest('move', { to: to.map(r3), teleport: true }); lastMove = { arrive: true, teleport: true, ok: !!t?.ok, refused: t?.refused?.code };
        if (t?.ok) { arrived = true; arriveFails = 0; stuck = null; trackedAt = t.at ?? to; return true; }
        if (t?.refused) lost(t);
      } else if (r?.refused) lost(r);
      return false;
    }
    const d = trackedAt ? Math.hypot(to[0] - trackedAt[0], to[1] - trackedAt[1], to[2] - trackedAt[2]) : Infinity;
    if (!force && d < TRACK_MIN) return true;
    const k = d > CHUNK ? CHUNK / d : 1; const step = trackedAt ? trackedAt.map((v, i) => r3(v + (to[i] - v) * k)) : to.map(r3);
    let r = await sendRequest('move', { to: step }); lastMove = { to: step, ok: !!r?.ok, refused: r?.refused?.code, reason: r?.refused?.reason };
    if (r?.ok) { trackedAt = r.at ?? step; return true; }
    if (r?.refused?.at) trackedAt = r.refused.at;
    stuck = { at: to, until: performance.now() + 2000 };
    if (!noTeleport && ['too-fast', 'solid'].includes(r?.refused?.code) && !myHolds().length && performance.now() - lastTeleport > 3000) {
      lastTeleport = performance.now();
      r = await sendRequest('move', { to: to.map(r3), teleport: true }); lastMove = { teleport: true, ok: !!r?.ok, refused: r?.refused?.code, reason: r?.refused?.reason };
      if (r?.ok) { trackedAt = r.at ?? to; stuck = null; return true; }
    }
    return false;
  };
  const req = go().catch(() => false).finally(() => { if (moving === req) { moving = null; lastTrack = performance.now(); } });
  moving = req;
  return req;
}
/** Ask the authority to move my body (move {to}, or a teleport), as /unstuck and /respawn do, and on ok make it the
 *  tracker's own position, so the tracker sends no second move for it. It holds the tracker for its whole duration (no
 *  tick sends a move meanwhile). A walk for a body the authority doesn't track (a world without physics, before an
 *  arrival) has nothing to ask: {ok: true, untracked: true}. A reply that may still land (net.js: a timeout or a dropped
 *  socket) is checked against where the authority has the body now (look's bodies): there, it is {ok: true, late: true};
 *  elsewhere, it didn't land ({refused: {…, didntLand: true, at}}) and the tracker takes the authority's place; with no
 *  answer to that either, it may still land. */
/** Where the authority has my body ([x, y, z], as its last answer said), or null before an arrival: what /unstuck's
 *  walk is judged from. */
export const trackedPlace = () => (arrived && trackedAt ? [...trackedAt] : null);
export async function moveTracked(to, { teleport = false } = {}) {
  if (!arrived && !teleport) return { ok: true, untracked: true };
  while (moving) await moving;
  const want = to.map(r3);
  const ask = (async () => {
    let r = await sendRequest('move', { to: want, ...(teleport ? { teleport: true } : {}) });
    if (r?.refused?.mayHaveLanded) {
      const seen = await rawSend('look', { limit: 1 });
      const at = seen?.ok ? seen.bodies?.find((b) => b.id === net.you)?.at : null;
      if (at && Math.hypot(at[0] - want[0], at[1] - want[1], at[2] - want[2]) < 0.05) r = { ok: true, at, late: true };
      else if (at) { if (arrived) trackedAt = at; r = { ok: false, refused: { ...r.refused, mayHaveLanded: false, didntLand: true, at } }; }
    }
    if (r?.ok && arrived) { trackedAt = r.at ?? want; stuck = null; }
    return r;
  })();
  const req = ask.then(() => true, () => false).finally(() => { if (moving === req) { moving = null; lastTrack = performance.now(); } });
  moving = req;
  return ask;
}
let stuck = null;
function tickTrack(now) {
  if (!replica.active || moving || now - lastTrack < TRACK_MS) return;
  if (hooks?.seated?.()) return;
  if (stuck) { const f = feet(); if (now < stuck.until && (stuck.arrival || (f && Math.hypot(f[0] - stuck.at[0], f[2] - stuck.at[2]) < 0.3))) return; stuck = null; }
  if (!arrived) { if (worldHasPhysics()) track(); else lastTrack = now; return; }
  const to = feet(); if (!to || !trackedAt) return;
  if (Math.hypot(to[0] - trackedAt[0], to[1] - trackedAt[1], to[2] - trackedAt[2]) >= TRACK_MIN) track();
}

const _hp = new THREE.Vector3(), _fw = new THREE.Vector3();
const avatarOf = (actorId) => { const pid = presenceIdOf(actorId); return pid === null ? hooks?.me() : pid ? remotes.get(pid)?.avatar : null; };
function tracked(actorId) { const pid = presenceIdOf(actorId); if (pid === null) return presenting(); const r = pid ? remotes.get(pid) : null; return !!(r?.xrSample || r?.lastPose?.xr); }
function handOf(actorId, side = 'right', out = _hp) {
  const av = avatarOf(actorId);
  // the RAW bone: the skinned skeleton the person sees. (The normalized rig is a proxy; on a cloned avatar it can be
  // another body's.)
  const bone = av?.vrm?.humanoid?.getRawBoneNode?.(`${side}Hand`) ?? av?.vrm?.humanoid?.getNormalizedBoneNode?.(`${side}Hand`);
  if (bone) { bone.updateWorldMatrix(true, false); return bone.getWorldPosition(out); }
  const root = av?.root; if (!root) return null;
  root.getWorldPosition(out); root.getWorldDirection(_fw); _fw.y = 0; if (_fw.lengthSq() > 1e-9) _fw.normalize();
  return out.set(out.x + _fw.x * 0.35, out.y + HAND_Y, out.z + _fw.z * 0.35);
}
const _pa = new THREE.Vector3(), _pb = new THREE.Vector3(), _pc = new THREE.Vector3(), _pd = new THREE.Vector3();
const _px = new THREE.Vector3(), _py = new THREE.Vector3(), _pz = new THREE.Vector3(), _pm = new THREE.Matrix4();
const PALM_Q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), Math.PI / 2);
export function palmOf(actorId, side, out) {
  const av = avatarOf(actorId); const H = av?.vrm?.humanoid; if (!H) return null;
  const raw = (n) => H.getRawBoneNode?.(n) ?? null;
  const hand = raw(`${side}Hand`); if (!hand) return null;
  hand.updateWorldMatrix(true, true); hand.getWorldPosition(_pa);
  const mid = raw(`${side}MiddleProximal`), idx = raw(`${side}IndexProximal`), lit = raw(`${side}LittleProximal`);
  if (mid && idx && lit) {
    mid.getWorldPosition(_pb); idx.getWorldPosition(_pc); lit.getWorldPosition(_pd);
    const len = _pb.distanceTo(_pa);
    _px.subVectors(_pb, _pa).normalize();
    _py.subVectors(_pc, _pd).normalize();
    if (side === 'right') _pz.crossVectors(_py, _px); else _pz.crossVectors(_px, _py);
    _pz.normalize(); _py.sub(_pd.copy(_pz).multiplyScalar(_py.dot(_pz))).normalize(); _px.crossVectors(_py, _pz);
    _pm.makeBasis(_px, _py, _pz); out.q.setFromRotationMatrix(_pm);
    out.p.copy(_pa).lerp(_pb, 0.75).addScaledVector(_pz, len * 0.25);
    return out;
  }
  const n = H.getNormalizedBoneNode?.(`${side}Hand`); if (!n) return null;
  n.updateWorldMatrix(true, false); n.getWorldQuaternion(out.q).multiply(PALM_Q); out.p.copy(_pa);
  return out;
}
const _c = new THREE.Vector3(), _cq = new THREE.Quaternion(), _sc = new THREE.Vector3();
const worldScaleOf = (obj) => (obj?.getWorldScale ? (obj.updateWorldMatrix?.(true, false), obj.getWorldScale(_sc)) : (obj?.scale ?? { x: 1, y: 1, z: 1 }));
function localCentre(id, obj) {
  const b = colliders.get(id)?.box; if (!b) return _c.set(0, 0.1, 0);
  const s = worldScaleOf(obj);
  return _c.set((b.min.x + b.max.x) / 2 * (s.x || 1), (b.min.y + b.max.y) / 2 * (s.y || 1), (b.min.z + b.max.z) / 2 * (s.z || 1));
}
function sizeOf(id, obj) { const b = colliders.get(id)?.box; if (!b) return null; const s = worldScaleOf(obj);
  return [(b.max.x - b.min.x) * (s.x || 1), (b.max.y - b.min.y) * (s.y || 1), (b.max.z - b.min.z) * (s.z || 1)]; }
const _w = new THREE.Vector3(), _q = new THREE.Quaternion(), _m = new THREE.Matrix4(), _s = new THREE.Vector3();
function setWorldPose(obj, pos, quat) {
  if (!obj.parent || obj.parent.isScene) { obj.position.copy(pos); if (quat) obj.quaternion.copy(quat); return; }
  obj.parent.updateWorldMatrix(true, false);
  _m.copy(obj.parent.matrixWorld).invert();
  obj.position.copy(pos).applyMatrix4(_m);
  if (quat) { obj.parent.matrixWorld.decompose(_w, _q, _s); obj.quaternion.copy(_q.invert().multiply(quat)); }
}
const compsOf = (id) => replica.st?.entities?.[id]?.c ?? null;
const _held = new THREE.Vector3(), _hq = new THREE.Quaternion(), _ws = new THREE.Vector3(), _tq = new THREE.Quaternion(), _tp = new THREE.Vector3();
const _gq = new THREE.Quaternion(), _gv = new THREE.Vector3(), _v2 = new THREE.Vector3(), _aq = new THREE.Quaternion();
const P1 = { p: new THREE.Vector3(), q: new THREE.Quaternion() }, P2 = { p: new THREE.Vector3(), q: new THREE.Quaternion() };
function heldPose(id, h, obj) {
  const g = grabOf(compsOf(id)); const side = h.hand ?? 'right';
  const grip = h.grip ? g?.grips?.[h.grip] : null;
  obj.getWorldScale(_ws);
  if (!tracked(h.by) && g && bothArms(holdPoseOf(g, sizeOf(id, obj))) && !grip) {
    const a = palmOf(h.by, 'right', P1), b = palmOf(h.by, 'left', P2);
    if (a && b) { _tp.copy(a.p).lerp(b.p, 0.5);
      const av = avatarOf(h.by), sz = sizeOf(id, obj);
      if (av?.root && Array.isArray(sz)) { const fx = _tp.x - av.root.position.x, fz = _tp.z - av.root.position.z, fl = Math.hypot(fx, fz);
        const push = Math.max(0, Math.max(sz[0], sz[2]) / 2 - Math.max(0, fl - 0.12));
        if (fl > 1e-3 && push > 0) { _tp.x += fx / fl * push; _tp.z += fz / fl * push; } }
      return { p: _tp, q: null, centre: localCentre(id, obj) }; }
  }
  const palm = (grip || h.offset) ? palmOf(h.by, side, P1) : null;
  if (palm && grip) {
    _gq.fromArray(grip.q); _tq.copy(palm.q).multiply(_gq.invert());
    _tp.copy(palm.p).sub(_gv.fromArray(grip.pos).multiply(_ws).applyQuaternion(_tq));
    const sg = h.second?.grip ? g.grips[h.second.grip] : null;
    if (g.twoHanded && h.second && sg) { const p2 = palmOf(h.by, h.second.hand, P2);
      if (p2) { _gv.fromArray(sg.pos).sub(_v2.fromArray(grip.pos)).multiply(_ws).applyQuaternion(_tq);
        _v2.subVectors(p2.p, palm.p);
        if (_gv.lengthSq() > 1e-8 && _v2.lengthSq() > 1e-8) { _aq.setFromUnitVectors(_gv.normalize(), _v2.normalize()); _tq.premultiply(_aq); _tp.sub(palm.p).applyQuaternion(_aq).add(palm.p); } } }
    return { p: _tp, q: _tq };
  }
  if (palm && h.offset) { _tq.copy(palm.q).multiply(_gq.fromArray(h.offset.q)); _tp.copy(palm.p).add(_gv.fromArray(h.offset.pos).applyQuaternion(palm.q)); return { p: _tp, q: _tq }; }
  const hand = handOf(h.by, side); if (!hand) return null;
  return { p: _tp.copy(hand), q: null, centre: localCentre(id, obj) };
}
const heldTurn = new Map();
const _bq = new THREE.Quaternion(), _bodyQ = new THREE.Quaternion(), _up = new THREE.Vector3(0, 1, 0);
function bodyYawQ(by) { const av = avatarOf(by); if (!av?.root) return null; av.root.getWorldQuaternion(_bq);
  const f = new THREE.Vector3(0, 0, 1).applyQuaternion(_bq); return _bodyQ.setFromAxisAngle(_up, Math.atan2(f.x, f.z)); }
function placeHeld(id, h, obj) {
  const at = heldPose(id, h, obj); if (!at) return null;
  if (at.q) return at;
  const bq = bodyYawQ(h.by); let q;
  if (bq) { const key = `${id}|${h.by}`; let r = heldTurn.get(key);
    if (!r) { r = bq.clone().invert().multiply(obj.getWorldQuaternion(new THREE.Quaternion())); heldTurn.set(key, r); }
    q = bq.clone().multiply(r); }
  else q = obj.getWorldQuaternion(new THREE.Quaternion());
  at.p.sub(_held.copy(at.centre).applyQuaternion(q)); at.q = q;
  return at;
}
function drawHeld() {
  const now = performance.now();
  for (const k of heldTurn.keys()) { const [id, by] = k.split('|'); if (holds[id]?.by !== by) heldTurn.delete(k); }
  for (const [id, h] of Object.entries(holds)) {
    if (pres?.bodies?.[id]) continue;
    const obj = entities.get(id); if (!obj) continue;
    const at = placeHeld(id, h, obj); if (!at) continue;
    const pull = pulls.get(id);
    if (pull) { const k = Math.min(1, (now - pull.t0) / pull.dur); if (k >= 1) pulls.delete(id); else at.p.lerpVectors(pull.from, at.p, easeOut(k)); }
    setWorldPose(obj, at.p, at.q);
    let d = drawnHeld.get(id); if (!d) drawnHeld.set(id, (d = { p: new THREE.Vector3(), q: new THREE.Quaternion() }));
    obj.updateWorldMatrix(true, false); obj.getWorldPosition(d.p); obj.getWorldQuaternion(d.q);
  }
  for (const id of drawnHeld.keys()) if (!holds[id]) drawnHeld.delete(id);
  poseHolders();
}
const posed = new Set();
function poseHolders() {
  const want = new Map();
  for (const [id, h] of Object.entries(holds)) {
    const av = avatarOf(h.by); if (!av?.vrm) continue;
    const g = grabOf(compsOf(id)); const side = h.hand ?? 'right';
    let m = want.get(av); if (!m) want.set(av, (m = { bones: {}, fingers: {} }));
    const grip = h.grip ? g?.grips?.[h.grip] : null;
    if (g?.source === 'physics') continue;
    Object.assign(m.bones, fingerPose(grip?.grasp ?? 'fist', side, grip?.hold ?? {})); m.fingers[side] = true;
    if (h.second) { const sg = h.second.grip ? g?.grips?.[h.second.grip] : null; Object.assign(m.bones, fingerPose(sg?.grasp ?? 'fist', h.second.hand, sg?.hold ?? {})); m.fingers[h.second.hand] = true; }
    if (!tracked(h.by) && g && g.source !== 'physics') { const preset = holdPoseOf(g, sizeOf(id, entities.get(id)));
      Object.assign(m.bones, armPose(preset, side));
      if (bothArms(preset)) { const o = side === 'right' ? 'left' : 'right'; Object.assign(m.bones, fingerPose('fist', o)); m.fingers[o] = true; } }
  }
  for (const av of posed) if (!want.has(av)) { av.setHoldPose?.(null); if (av.vrm?.userData) av.vrm.userData._holdFingers = null; posed.delete(av); }
  for (const [av, m] of want) { av.setHoldPose?.(m.bones); (av.vrm.userData ||= {})._holdFingers = m.fingers; posed.add(av); }
}
function heldPos(id) { const obj = entities.get(id); if (!obj) return null; obj.updateWorldMatrix(true, false); return obj.getWorldPosition(new THREE.Vector3()); }

let pres = null, presV = -1, tickSeen = -1;
const prev = new Map();
const spins = new Map();
const presOwns = (id) => !!pres?.bodies?.[id];
const _dq = new THREE.Quaternion(), _p = new THREE.Vector3();
/** Console/probe surface: the displayed sim (a copy), and the canonical fold's view. */
export const simShown = () => pres;
const pending = new Map();
export const PENDING_MS = 1500;
const OFFSET_SNAP = 3, OFFSET_DEAD = 0.02;
let predictOn = true;
const swapFrom = new Map();
function planRelease(id, pos, v, w) {
  const canon = replica.sim; if (!predictOn || !physOn || !canon?.sim || canon.foreign || !pos || clockRtt() === null) return null;
  const obj = entities.get(id); if (!obj) return null;
  const q = obj.getWorldQuaternion(new THREE.Quaternion()).normalize().toArray();
  const { notes: _n, ...entry } = planLaunch({ id, p: pos, q, v, ...(w ? { w } : {}) }, grabOf(compsOf(id)), ENGINES[canon.spec?.engine]?.maxSpeed, 'throw');
  return entry;
}
function predict(args) {
  if (presV !== replica.simVersion || !pres) { takeCopy(serverNow()); if (!pres) return false; }
  const now = serverNow(); const ts = now + clockRtt() / 2 + pres.epoch.tickMs;
  pending.set(args.id, { ts, args, sentAt: now }); applyPending(args.id); return true;
}
function applyPending(id) {
  const pd = pending.get(id); if (!pd || !pres?.epoch || !replica.st) return;
  const floor = pres.epoch.ts + pres.tick * pres.epoch.tickMs; const ts = Math.max(pd.ts, floor);
  const view = engineViewM(replica.st, {}); const base = view.entities[id]; if (!base) return;
  view.entities[id] = { ...base, pos: pd.args.p };
  simEntry(pres, { seq: -1, ts, actor: net.you, verb: 'launch', args: pd.args }, view);
  if (pres.bodies[id]) pres.bodies[id].provisional = true;
}
function unpredict(id) {
  if (!pending.delete(id)) return;
  const obj = entities.get(id); if (obj) { obj.updateWorldMatrix(true, false); pulls.set(id, { from: obj.getWorldPosition(new THREE.Vector3()), t0: performance.now(), dur: 150 }); }
  presV = -1;
}
const pendingNow = () => Object.fromEntries([...pending].map(([id, p]) => [id, { ts: p.ts, sentAt: p.sentAt }]));
function takeCopy(wall) {
  const was = pres ? Object.keys(pres.bodies) : [];
  swapFrom.clear(); if (pres) for (const id of was) { const o = entities.get(id); if (o) { o.updateWorldMatrix(true, false); swapFrom.set(id, o.getWorldPosition(new THREE.Vector3())); } }
  pres = replica.simClone(); presV = replica.simVersion; tickSeen = -1; stats.clones++;
  for (const [id, pd] of pending) { if (replica.sim?.launched?.[id] || wall - pd.sentAt > PENDING_MS) pending.delete(id); else applyPending(id); }
  for (const id of was) if (!pres?.bodies[id]) { spins.delete(id); if (!holds[id]) suspendTree(id, false); }
}
function drawFlights(wall, now) {
  replica.settleInputs();
  const canon = replica.sim;
  if (!canon?.sim || canon.foreign) { if (pres) { for (const id of Object.keys(pres.bodies)) if (!holds[id]) suspendTree(id, false); } pres = null; prev.clear(); spins.clear(); return; }
  for (const [id, pd] of pending) if (wall - pd.sentAt > PENDING_MS) unpredict(id);
  const guessing = pres && presV !== -1 && pending.size > 0 && ![...pending].some(([id, pd]) => canon.launched[id] || wall - pd.sentAt > PENDING_MS);
  if (presV !== replica.simVersion && !guessing) {
    takeCopy(wall);
  }
  const miss = simInputsMissing(replica.st);
  if (miss.length) { requestSimInputs(miss); return; }
  const target = tickOf(pres, wall);
  if (pres.tick !== tickSeen) prev.clear();
  if (pres.tick < target) {
    if (pres.tick < target - 1) advanceSim(pres, target - 1);
    for (const id in pres.bodies) { const b = pres.bodies[id]; let pv = prev.get(id); if (!pv) prev.set(id, (pv = [0, 0, 0])); pv[0] = b.p[0]; pv[1] = b.p[1]; pv[2] = b.p[2];
      if (b.q) { if (!pv.q) pv.q = new THREE.Quaternion(); pv.q.set(b.q[0], b.q[1], b.q[2], b.q[3]); } }
    advanceSim(pres, target);
  }
  tickSeen = pres.tick;
  const k = Math.min(1, Math.max(0, (wall - pres.epoch.ts) / pres.epoch.tickMs - (pres.tick - 1)));
  for (const id in pres.bodies) {
    const b = pres.bodies[id]; const obj = entities.get(id); if (!obj) continue;
    let sp = spins.get(id);
    if (!sp) { obj.getWorldQuaternion(_hq); sp = { q: _hq.clone() }; spins.set(id, sp); suspendTree(id, true);
      if (obj.parent && !obj.parent.isScene) bus.emit('flight-detach', { id }); }
    const pv = b.resting ? undefined : prev.get(id);
    if (pv) _p.set(pv[0] + (b.p[0] - pv[0]) * k, pv[1] + (b.p[1] - pv[1]) * k, pv[2] + (b.p[2] - pv[2]) * k);
    else _p.set(b.p[0], b.p[1], b.p[2]);
    const from = swapFrom.get(id); if (from) { swapFrom.delete(id); const d = from.sub(_p); if (d.length() >= OFFSET_DEAD) { stats.swaps.push({ id, tick: pres.tick, target, k: +k.toFixed(2), prov: !!b.provisional, resting: !!b.resting, d: +d.length().toFixed(3), from: from.toArray().map((n) => +n.toFixed(3)), to: _p.toArray().map((n) => +n.toFixed(3)) }); if (stats.swaps.length > 12) stats.swaps.shift(); }
      if (d.length() >= OFFSET_DEAD && d.length() < OFFSET_SNAP) sp.dp = d; else delete sp.dp; }
    if (sp.dp) { if (sp.dp.length() < OFFSET_DEAD) delete sp.dp; else { _p.add(sp.dp); sp.dp.multiplyScalar(sp.dp.length() >= 1 ? 0.8 : 0.9); } }
    const q = sp.q;
    if (b.q) { q.set(b.q[0], b.q[1], b.q[2], b.q[3]); if (pv?.q) q.copy(_dq.copy(pv.q).slerp(q, k)); }
    setWorldPose(obj, _p, q);
    if (!b.provisional && obj.userData.base?.pos) { obj.userData.base.pos[0] = b.p[0]; obj.userData.base.pos[1] = b.p[1]; obj.userData.base.pos[2] = b.p[2]; }
  }
  for (const id of spins.keys()) if (!pres.bodies[id]) spins.delete(id);
  swapFrom.clear();
}

let physOn = (() => { try { return localStorage.getItem('ew-phys') !== '0'; } catch { return true; } })();
export const physicsEnabled = () => physOn;
export function setPhysicsEnabled(on) {
  physOn = !!on; try { localStorage.setItem('ew-phys', physOn ? '1' : '0'); } catch { /* private mode: this session only */ }
  if (!physOn && pres) { for (const id of Object.keys(pres.bodies)) { suspendTree(id, holds[id] != null); bus.emit('pose-revert', { id }); }
    pres = null; presV = -1; prev.clear(); spins.clear(); pending.clear(); swapFrom.clear(); }
  bus.emit('object-physics', { on: physOn });
}
const stats = { frames: 0, ms: 0, clones: 0, maxMs: 0, swaps: [] };
/** One presentation frame. `wall` (the server clock, ms) may be given: a probe can sample the real applier at exact
 *  display times without depending on the page's frame rate (simworld's bench rule). */
function frame(wall) {
  if (!replica.active) return;
  const now = performance.now();
  if (physOn) drawFlights(wall ?? serverNow(), now);
  drawHeld();
  drawSettles(now);
  drawPressFx();
  tickTrack(now);
  if (physOn) tickShove(now);
  const ms = performance.now() - now; stats.frames++; stats.ms += ms; if (ms > stats.maxMs) stats.maxMs = ms;
}

const say = (t) => logChat('*', t);
const REPEAT_MS = 5000, saidAt = new Map();
const refused = (what, r, id = '') => { const x = r?.refused, now = performance.now();
  const text = x?.code === 'out-of-reach' && (what === 'throw' || what === 'drop') ? `Couldn't ${what} it from there: the server still has you a step back from where you see yourself. Try again — standing still a moment helps` : plain(what, r);
  if (!xrActive()) flashHint(text, 3800, 'attn');
  const key = `${what}|${id}|${x?.code ?? ''}|${text.replace(/-?\d+(?:\.\d+)?/g, '#')}`;
  if (now - (saidAt.get(key) ?? -Infinity) < REPEAT_MS) return r;
  saidAt.delete(key); saidAt.set(key, now); if (saidAt.size > 64) saidAt.delete(saidAt.keys().next().value);
  bus.emit('thingphysics-refused', { verb: what, refused: x, text }); return r; };
let gIds = { st: null, seq: -2, ids: [] };
const grabbableIds = () => { const st = replica.st; if (gIds.st !== st || gIds.seq !== replica.seq) { const es = st?.entities ?? {}; gIds = { st, seq: replica.seq, ids: Object.keys(es).filter((id) => grabOf(es[id].c)?.enabled) }; } return gIds.ids; };
const dynamicIds = () => { const es = replica.st?.entities ?? {}; return Object.keys(es).filter((id) => es[id].c.physics?.kind === 'dynamic'); };
/** Where the thing is now, as the authority sees it: someone's hand, the air (the engine), or the log. */
function whereIs(id) {
  const b = pres?.bodies?.[id]; if (b && !b.resting && !b.provisional) return b.p;
  const pd = pending.get(id); if (pd) return [...pd.args.p];
  const st = settledTruth(id); if (st) return st.toArray();
  const obj = entities.get(id); if (obj) { obj.updateWorldMatrix(true, false); return obj.getWorldPosition(new THREE.Vector3()).toArray(); }
  return null;
}
const hiddenToMe = (id) => { const o = entities.get(id); return !!o && !!outOfMyView(o); };
function nearest(ok, ids = dynamicIds(), prio = () => 0) {
  const f = feet(); if (!f) return null; let best = null, bd = Infinity, bp = -Infinity;
  for (const id of ids) { if (holds[id] || hiddenToMe(id)) continue; const p = whereIs(id); if (!p) continue; const d = ok(p, f, id); if (d === null) continue;
    const pr = prio(id); if (pr > bp || (pr === bp && d < bd)) { bd = d; bp = pr; best = id; } }
  return best;
}
const rangeOf = (id) => grabOf(compsOf(id))?.range ?? REACH;
const prioOf = (id) => grabOf(compsOf(id))?.priority ?? 0;
const _rh = new THREE.Vector3(), _rn = new THREE.Vector3();
const nearestOf = (p, id, hand) => { const o = id && !myHolds().includes(id) ? entities.get(id) : null; if (!o) return p;
  try { _bx.setFromObject(o); if (_bx.isEmpty()) return p; _bx.clampPoint(_rh.set(hand[0], hand[1], hand[2]), _rn); return [_rn.x, _rn.y, _rn.z]; } catch { return p; } };
const inHand = (p, f, id) => { const hand = [f[0], f[1] + HAND_Y, f[2]], q = nearestOf(p, id, hand); const d = Math.hypot(q[0] - hand[0], q[1] - hand[1], q[2] - hand[2]); return d <= (id ? rangeOf(id) : REACH) ? d : null; };
const atFeet = (p, f) => { const dh = Math.hypot(p[0] - f[0], p[2] - f[2]), dy = p[1] - f[1]; return dh <= KICK.reach && dy >= KICK.below && dy <= KICK.above ? dh : null; };

/** Pick something up: the named thing, or the nearest you can reach. */
export async function grab(name) {
  if (!replica.active) return say('carrying works in worlds');
  const id = name || nearest(inHand, grabbableIds(), prioOf);
  if (!id) return say('nothing here you can pick up within reach (things with a grabbable component)');
  await track(true);
  const r = await sendRequest('grab', { id });
  if (!r?.ok) return refused('grab', r, id);
  flashHint(`holding ${called(id)}${r.notes?.some((n) => n.takenFrom) ? ' (taken from someone)' : ''} — T puts it down, Q throws`);
  return r;
}
/** Set down what you hold: at `spot` [x, z] when given, else just in front of your feet (the authority finds the height). */
export async function put(name, spot = null, into = null) {
  const id = name || myHolds()[0]; if (!id) return say('you aren\'t holding anything');
  await track(true);
  if (into?.to) { const r = await sendRequest('put', { id, to: into.to, ...(into.socket ? { socket: into.socket } : {}) }); return r?.ok ? r : refused('put', r, id); }
  if (Array.isArray(spot)) { const r = await sendRequest('put', { id, at: [r3(spot[0]), r3(spot[1])] }); return r?.ok ? r : refused('put', r, id); }
  const f = feet(), yaw = hooks?.myState?.()?.yaw, obj = entities.get(id), sz = obj ? sizeOf(id, obj) : null;
  const out = Math.min(1.2, Math.sqrt(Math.max(0, (REACH - 0.1) ** 2 - HAND_Y ** 2)), colliderFor(hooks?.me?.()?.userScale).r + (Array.isArray(sz) ? Math.max(sz[0], sz[2]) / 2 : 0.15) + 0.12);
  const B = compsOf('@world')?.bounds, half = Array.isArray(sz) ? Math.max(sz[0], sz[2]) / 2 : 0.15;
  const inside = (x, z) => !B?.min || (x - half >= B.min[0] && x + half <= B.max[0] && z - half >= B.min[2] && z + half <= B.max[2]);
  let at = null;
  if (f && Number.isFinite(yaw)) for (const turn of [0, Math.PI / 2, -Math.PI / 2, Math.PI]) { const x = f[0] + Math.sin(yaw + turn) * out, z = f[2] + Math.cos(yaw + turn) * out;
    if (inside(x, z)) { at = [r3(x), r3(z)]; break; } }
  const r = await sendRequest('put', { id, ...(at ? { at } : {}) });
  return r?.ok ? r : refused('put', r, id);
}
/** Let go: it falls (with physics) from where your hand is. */
export async function drop(name) {
  const id = name || myHolds()[0]; if (!id) return say('you aren\'t holding anything');
  await track(true);
  const pos = letGoAt(heldPos(id)); const r = await sendRequest('drop', { id, ...(pos ? { pos: pos.toArray().map(r3) } : {}) });
  return r?.ok ? r : refused('drop', r, id);
}
/** Throw what I hold (the newest). `aim`: a world point [x, y, z] to land on (where the cursor is): a lob that comes down there, as hard as
 *  the distance needs, up to the engine's limit. No aim: ahead of my body, the way it faces. A number is a speed. */
export async function throwHeld(arg) {
  const id = myHolds()[0]; if (!id) return say('you aren\'t holding anything');
  const pos = letGoAt(heldPos(id)), aim = Array.isArray(arg) && arg.length === 3 && arg.every(Number.isFinite) ? arg : null;
  let v;
  if (aim && pos) {
    const dx = aim[0] - pos.x, dz = aim[2] - pos.z, d = Math.hypot(dx, dz), dy = aim[1] - pos.y;
    if (d < 0.3) v = [0, 1, 0];
    else {
      let th = Math.max(THROW.lob, Math.atan2(dy, d) + 0.35); th = Math.min(1.25, th);
      const den = 2 * Math.cos(th) ** 2 * (d * Math.tan(th) - dy);
      const sp = Math.min(20, Math.max(1.5, den > 1e-6 ? Math.sqrt(9.81 * d * d / den) : 20));
      v = [dx / d * Math.cos(th) * sp, Math.sin(th) * sp, dz / d * Math.cos(th) * sp].map(r3); }
  } else {
    const speed = Math.min(20, Math.max(1, parseFloat(arg) || THROW.speed)), yaw = hooks?.myState?.()?.yaw ?? 0;
    v = [Math.sin(yaw) * Math.cos(THROW.arc) * speed, Math.sin(THROW.arc) * speed, Math.cos(yaw) * Math.cos(THROW.arc) * speed].map(r3);
  }
  const fl = Math.hypot(v[0], v[2]), sp = Math.hypot(...v), mag = Math.min(8, 0.8 * sp);
  const w = fl > 0.2 ? [v[2] / fl * mag, 0, -v[0] / fl * mag].map(r3) : null;
  const sent = pos ? pos.toArray().map(r3) : null; const plan = planRelease(id, sent, v, w); if (plan) predict(plan);
  await track(true);
  const r = await sendRequest('throw', { id, v, ...(w ? { w } : {}), ...(sent ? { pos: sent } : {}), ...(plan ? { q: plan.q } : {}) });
  if (!r?.ok) unpredict(id);
  return r?.ok ? r : refused('throw', r, id);
}
/** A hand's grab (VR grip, or any caller with a hand position [x, y, z]): the nearest thing it can carry within reach of
 *  that point and of the authority's hand. The same request the desktop key sends. */
async function grabNear(at, within = 0.6) {
  const f = feet(); if (!f) return null; let best = null, bd = within;
  for (const id of grabbableIds()) { if (holds[id]) continue; const obj = entities.get(id); if (!obj || outOfMyView(obj)) continue;
    const c = obj.getWorldPosition(new THREE.Vector3()).add(localCentre(id, obj).applyQuaternion(obj.getWorldQuaternion(_cq))); const d = Math.hypot(c.x - at[0], c.y - at[1], c.z - at[2]);
    if (d < bd && inHand(c.toArray(), f, id) !== null) { bd = d; best = id; } }
  return best ? grab(best) : null;
}
/** A hand letting go with a velocity (VR: the controller's; [0,0,0] is a drop), from where the thing is drawn in it. */
export async function release(v = [0, 0, 0], name) {
  const id = name || myHolds()[0]; if (!id) return null;
  await track(true);
  const pos = letGoAt(heldPos(id)); const still = v.every((n) => Math.abs(n) < 0.05);
  const sent = pos ? pos.toArray().map(r3) : null; const plan = still ? null : planRelease(id, sent, v.map(r3), null); if (plan) predict(plan);
  const r = await sendRequest(still ? 'drop' : 'throw', { id, ...(still ? {} : { v: v.map(r3) }), ...(sent ? { pos: sent } : {}), ...(plan ? { q: plan.q } : {}) });
  if (!r?.ok) unpredict(id);
  return r?.ok ? r : refused(still ? 'drop' : 'throw', r, id);
}
/** /punt [thing] [power]: punt the named thing, or the nearest low beside you, through it from where you stand. */
export async function punt(arg) {
  if (!replica.active) return say('punting works in worlds');
  const parts = (arg || '').trim().split(/\s+/).filter(Boolean);
  const named = parts.find((x) => !/^[\d.]+$/.test(x));
  const power = Math.min(20, Math.max(0.5, parseFloat(parts.find((x) => /^[\d.]+$/.test(x))) || PUNT_POWER));
  const id = named || nearest(atFeet);
  if (!id) return say('nothing beside you to punt (things with physics {kind: dynamic})');
  await track(true);
  const r = await sendRequest('punt', { id, power });
  if (!r?.ok) return refused('punt', r, id);
  flashHint(`you punt ${called(id)}${r.volley ? ' (a volley)' : ''}`);
  return r;
}

const shover = createShover();
let shoveOn = true;
const shoveLog = [];
const headV = smoother();
const _hw = new THREE.Vector3();
let dynIds = { st: null, seq: -2, ids: [] };
const dynamicCached = () => { const st = replica.st; if (dynIds.st !== st || dynIds.seq !== replica.seq) dynIds = { st, seq: replica.seq, ids: dynamicIds() }; return dynIds.ids; };
function tickShove(now) {
  if (!shoveOn || !replica.active || !net.joined || !arrived) return;
  const canon = replica.sim; if (!canon?.sim || canon.foreign) return;
  const st = hooks?.myState?.(), me = hooks?.me?.(); let f = feet();
  if (!st || !me || !f || hooks?.editing?.() || hooks?.seated?.() || hooks?.flying?.() || st.clip === 'ragdoll') { headV.reset(); return; }
  const cap = colliderFor(me.userScale), sp = Number.isFinite(st.speed) ? st.speed : 0;
  let vel = [Math.sin(st.yaw) * sp, Math.cos(st.yaw) * sp];
  if (presenting() && hooks?.camera) { hooks.camera.getWorldPosition(_hw); const hv = headV.step([_hw.x, f[1], _hw.z], now);
    if (sp < shover.feel.minSpeed && Math.hypot(hv[0], hv[1]) >= shover.feel.vrSpeed) { f = [_hw.x, f[1], _hw.z]; vel = hv; } }
  else headV.reset();
  if (Math.hypot(vel[0], vel[1]) < shover.feel.minSpeed) { shover.step({ st: replica.st, feet: f, vel: [0, 0], r: cap.r, now }); return; }
  const rank = Number.isFinite(net.myRights?.rank) ? net.myRights.rank : null;
  const mounted = new Set(); for (const [, m] of hooks?.mounts?.() ?? []) if (m?.to) mounted.add(m.to);
  const bodies = []; for (const r of remotes.values()) { const p = r.avatar?.root?.position; if (p) bodies.push([p.x, p.y, p.z]); }
  const go = shover.step({ st: replica.st, ids: dynamicCached(), feet: f, vel, r: cap.r, tall: cap.tall, now, rank, holds, mounted, bodies,
    skip: (id) => flying(id) || settles.has(id) || pending.has(id) || !entities.has(id) });
  for (const p of go) { hooks?.capSpeed?.(p.kept, p.keepMs); void shove(p.id, p.v, now); }
}
function planPunt(id, v) {
  const canon = replica.sim; if (!predictOn || !physOn || !canon?.sim || canon.foreign || clockRtt() === null) return null;
  const wp = worldPose(replica.st, id); if (!wp) return null;
  const { notes: _n, ...entry } = planLaunch({ id, p: wp.pos, q: wp.q, v }, null, ENGINES[canon.spec?.engine]?.maxSpeed, 'punt');
  return entry;
}
async function shove(id, v, now) {
  const plan = planPunt(id, v); if (plan) predict(plan);
  await track(true, { noTeleport: true });
  const r = await sendRequest('punt', { id, v, contact: true }, { noTeleport: true });
  shoveLog.push({ id, v, t: now, ok: !!r?.ok, code: r?.refused?.code ?? null }); if (shoveLog.length > 32) shoveLog.shift();
  if (!r?.ok) { shover.refused(id, performance.now(), r?.refused?.code); if (pending.delete(id)) presV = -1; bus.emit('shove-refused', { id, refused: r?.refused ?? null });
    if (r?.refused?.code === 'unknown-arg') shoveOn = false; }
  return r;
}

const usable = () => myHolds().find((id) => grabOf(compsOf(id))?.use) ?? null;
let pressing = null;
/** Press (phase 'down') or release ('up') the use of what I hold. Returns the authority's reply, or null if nothing to use. */
export async function useHeld(phase = 'down', name) {
  const id = name || (phase === 'up' ? pressing : usable()); if (!id) return null;
  const h = holds[id]; const g = grabOf(compsOf(id));
  const st = hooks?.myState?.();
  if (phase === 'down') { pressing = id; if (st && g?.fx) st.useHeld = { id, hand: h?.hand ?? 'right' }; }
  else { if (pressing === id) pressing = null; if (st?.useHeld?.id === id) st.useHeld = null; }
  if (!g?.use || !(phase === 'down' ? g.use.down : g.use.up)) return { ok: true, recorded: false, note: `nothing happens on use ${phase}` };
  const r = await sendRequest('use', { id, args: { held: true, hand: h?.hand ?? 'right', phase } });
  return r?.ok ? r : refused('use', r, id);
}
function drawPressFx() {
  for (const [id, h] of Object.entries(holds)) {
    const g = grabOf(compsOf(id)); if (!g?.fx) { setPressFx(id, null); continue; }
    const pid = presenceIdOf(h.by);
    const use = pid === null ? hooks?.myState?.()?.useHeld : pid ? remotes.get(pid)?.buf?.at(-1)?.use : null;
    setPressFx(id, use?.id === id ? g.fx : null);
  }
  for (const id of fxIds) if (!holds[id]) setPressFx(id, null);
  fxIds = new Set(Object.keys(holds));
}
let fxIds = new Set();
if (typeof document !== 'undefined') {
  addEventListener('mousedown', (e) => {
    if (e.button !== 0 || e.target?.tagName !== 'CANVAS' || hooks?.editing?.() || !replica.active || !usable()) return;
    e.stopImmediatePropagation(); e.preventDefault(); void useHeld('down');
  }, true);
  addEventListener('mouseup', (e) => { if (e.button === 0 && pressing) void useHeld('up'); }, true);
  let btn = null;
  const sync = () => { const box = document.getElementById('touchbtns'); if (!box || !document.body.classList.contains('touch')) return;
    const id = usable(); const g = id ? grabOf(compsOf(id)) : null;
    if (!btn) { btn = document.createElement('button'); btn.className = 'panel usebtn'; btn.style.display = 'none';
      btn.addEventListener('pointerdown', (e) => { e.preventDefault(); void useHeld('down'); });
      btn.addEventListener('pointerup', () => { if (pressing) void useHeld('up'); }); btn.addEventListener('pointercancel', () => { if (pressing) void useHeld('up'); });
      box.prepend(btn); }
    btn.style.display = id ? '' : 'none'; if (g) btn.textContent = g.use.down ?? g.use.up; };
  bus.on('holds', () => setTimeout(sync, 0));
}

const AVG_MS = 100;
const vrHands = { left: { grip: false, trig: false, hist: [], hover: null, busy: false }, right: { grip: false, trig: false, hist: [], hover: null, busy: false } };
const _bx = new THREE.Box3(), _hv = new THREE.Vector3();
const heldIn = (side) => { for (const [id, h] of Object.entries(holds)) if (h.by === net.you && (h.hand === side || h.second?.hand === side)) return id; return null; };
function nearest4(side, at, scale) {
  const R = NEAR_GRAB * (scale || 1); let best = null;
  for (const id of grabbableIds()) {
    if (holds[id]?.by === net.you && (holds[id].hand === side || holds[id].second?.hand === side)) continue;
    const obj = entities.get(id); if (!obj || outOfMyView(obj)) continue;
    const d = _bx.setFromObject(obj).distanceToPoint(at); if (d > R) continue;
    const g = grabOf(compsOf(id)); const k = [g.priority, pickGrip(g, side) ? 1 : 0, -d];
    if (!best || k[0] > best.k[0] || (k[0] === best.k[0] && (k[1] > best.k[1] || (k[1] === best.k[1] && k[2] > best.k[2])))) best = { id, k };
  }
  return best?.id ?? null;
}
/** One hand, one frame. pos: the hand's world position (the controller grip); grip/trig: buttons; pick(): the laser's
 *  first entity {id, dist} or null; scale: the avatar's; haptic(v, ms). Returns {holding, took} so xr.js knows the hand
 *  is busy (no panel chord or select with it). */
export function xrHand(side, { pos, grip, mayTake = true, trig, pick, scale = 1, haptic = () => {}, now = performance.now() }) {
  const H = vrHands[side]; if (!H || !pos || !replica.active) return { holding: null };
  H.hist.push({ t: now, p: [pos.x, pos.y, pos.z] }); while (H.hist.length > 2 && now - H.hist[0].t > AVG_MS) H.hist.shift();
  const mine = heldIn(side); const g = mine ? grabOf(compsOf(mine)) : null;
  const near = !mine && !H.busy ? nearest4(side, pos, scale) : null;
  if (near && near !== H.hover) haptic(0.15, 10); H.hover = near;
  let took = false;
  if (grip && !H.grip && !H.busy) {
    if (mine && g?.hold === 'toggle') void vrLetGo(side, mine);
    else if (!mine && mayTake) { let id = near;
      if (!id) { const hit = pick?.(); const hg = hit ? grabOf(compsOf(hit.id)) : null; const obj = hit ? entities.get(hit.id) : null;
        if (hg?.enabled && obj && obj.getWorldPosition(_hv).distanceTo(pos) <= hg.range) id = hit.id; }
      if (id) { took = true; void vrTake(side, id, !near, haptic); } }
  }
  if (!grip && H.grip && mine && g?.hold !== 'toggle') void vrLetGo(side, mine);
  if (mine && g?.use) { if (trig && !H.trig) void useHeld('down', mine); else if (!trig && H.trig) void useHeld('up', mine); }
  H.grip = grip; H.trig = trig;
  return { holding: mine, took };
}
function offsetIn(side, id) {
  const obj = entities.get(id); const palm = palmOf(net.you, side, { p: new THREE.Vector3(), q: new THREE.Quaternion() }); if (!obj || !palm) return null;
  obj.updateWorldMatrix(true, false); const qi = palm.q.clone().invert();
  const p = obj.getWorldPosition(new THREE.Vector3()).sub(palm.p).applyQuaternion(qi);
  if (p.length() > 1.9) return null;
  const q = qi.multiply(obj.getWorldQuaternion(new THREE.Quaternion()));
  return { pos: p.toArray().map(r3), q: q.normalize().toArray().map((n) => Math.round(n * 1e6) / 1e6) };
}
async function vrTake(side, id, far, haptic) {
  const H = vrHands[side]; H.busy = true;
  try {
    const g = grabOf(compsOf(id)); const off = !far && !Object.keys(g?.grips ?? {}).length ? offsetIn(side, id) : null;
    await track(true);
    const r = await sendRequest('grab', { id, hand: side, ...(off ? { offset: off } : {}) });
    if (r?.ok) haptic(0.4, 30); else { haptic(0.25, 25); setTimeout(() => haptic(0.25, 25), 90); refused('grab', r, id); }
    H.busy = false;
    if (r?.ok && !H.grip && grabOf(compsOf(id))?.hold !== 'toggle') await vrLetGo(side, id);
    return r;
  } finally { H.busy = false; }
}
async function vrLetGo(side, id) {
  const H = vrHands[side]; const h = holds[id]; H.busy = true;
  try {
    if (h?.second) { await track(true); return await sendRequest('drop', { id, hand: side }); }
    const a = H.hist[0], b = H.hist[H.hist.length - 1]; const dt = a && b ? (b.t - a.t) / 1000 : 0;
    const v = dt > 0.02 ? b.p.map((x, i) => (x - a.p[i]) / dt) : [0, 0, 0];
    return await release(v, id);
  } finally { H.busy = false; }
}

const KEYS = [
  { id: 'body:take', title: 'pick up / put down', keywords: ['grab', 'carry', 'hold', 'take', 'put'], icon: 'hand',
    run: () => (myHolds().length ? put() : grab()) },
  { id: 'body:throw', title: 'throw what you hold / punt what\'s beside you', keywords: ['throw', 'kick', 'punt', 'toss'],
    run: () => (myHolds().length ? throwHeld(hooks?.aim?.() ?? undefined) : punt()) },
];
for (const a of KEYS) registerAction({ ...a, key: keyLabel(a.id), group: 'body' });
bus.on('key', (e) => {
  if (e.repeat || e.ctrlKey || e.metaKey || e.altKey || hooks?.editing?.() || hooks?.photo?.()) return;
  KEYS.find((k) => commandIs(e, k.id))?.run();
});

/** The hint bar's line about my hands (local-body.js updateSeatHint): what I hold and how to let go, else what's in reach
 *  to pick up. Null in a headset, in edit mode,
 *  outside a world. */
export function handsHint() {
  if (!replica.active || hooks?.editing?.() || xrActive()) return null;
  const held = myHolds()[0];
  if (held) return html`holding <b>${nameOf(held) ?? held}</b> — click a spot to set it down there · <kbd>${keyLabel('body:take')}</kbd> at your feet · <kbd>${keyLabel('body:throw')}</kbd> throws at the cursor · right-click for more`;
  const near = nearest(inHand, grabbableIds(), prioOf);
  return near ? html`click or <kbd>${keyLabel('body:take')}</kbd> to pick up <b>${nameOf(near) ?? near}</b>` : null;
}

const letGoAt = (pos) => { const f = feet(); if (!pos || !f) return pos; const h = new THREE.Vector3(f[0], f[1] + HAND_Y, f[2]);
  const d = pos.distanceTo(h), lim = REACH - 0.15; return d <= lim ? pos : h.lerp(pos, lim / d); };
/** Could my hand set something down at this spot on the floor from where I stand (the authority's reach, with a margin)? */
const canPutAt = (x, y, z) => { const f = feet(); return !!f && Math.hypot(x - f[0], y - (f[1] + HAND_Y), z - f[2]) <= REACH - 0.08; };
/** Can my hand reach it from where I stand (the authority's own measure: hand to thing, within its range)? */
const inReach = (id) => { const f = feet(), p = whereIs(id); return !!f && !!p && inHand(p, f, id) !== null; };
const canPunt = (id) => { const f = feet(), p = whereIs(id); return !!f && !!p && atFeet(p, f) !== null; };
/** Where it is and how far along the floor from my feet: {at: [x, y, z], flat} or null. */
const whereFromMe = (id) => { const f = feet(), p = whereIs(id); return f && p ? { at: p, flat: Math.hypot(p[0] - f[0], p[2] - f[2]) } : null; };
/** The surface a runtime mod scripts against (mods.js EW.physics): the same requests the keys send. */
export const physicsApi = { grab, put, drop, throw: throwHeld, punt, canPunt, grabNear, release, use: useHeld, xrHand, holds: holdsNow, mine: myHolds, shown: simShown, pending: pendingNow, swaps: () => stats.swaps, tracking: () => !!moving, predict: (on) => (predictOn = on !== false), lag: (ms) => (lagMs = Math.max(0, ms | 0)), settle: (ms) => (SETTLE_MS = Math.max(0, ms | 0)), settling: () => [...settles.keys()], whereIs, inReach, whereFromMe, canPutAt,
  /** body shove: the lab knob, the shoves sent (and how each was answered), the things my body is against now */
  shove: { on: (on) => (shoveOn = on !== false), log: () => shoveLog.slice(), touching: () => shover.touching(), feel: () => shover.feel,
    against: () => { const f = feet(), cap = colliderFor(hooks?.me?.()?.userScale); if (!f || !replica.st) return [];
      return dynamicIds().filter((id) => { const obb = obbOf(replica.st, id); return obb && contactOf(f, cap.r, cap.tall, { obb, box: aabbOfObb(obb) }, shover.feel.slack); }); } },
  /** the held things whose fx this client is drawing now (grabbable's presence tier) */
  fx: () => pressFxOn(),
  /** what a hand may do with a thing (shared/grab.js grabOf over this client's fold), or null */
  grabbable: (id) => grabOf(compsOf(id)),
  /** probe surface: where a held thing should be drawn now (heldPose, fresh) beside where it is drawn */
  heldAt: (id) => { const h = holds[id], obj = entities.get(id); if (!h || !obj) return null; obj.updateWorldMatrix(true, false);
    const at = placeHeld(id, h, obj); return { want: at ? { p: at.p.toArray(), q: at.q?.toArray() ?? null } : null, drawn: { p: obj.getWorldPosition(new THREE.Vector3()).toArray(), q: obj.getWorldQuaternion(new THREE.Quaternion()).toArray() }, rec: h }; },
  /** probe surface: the palm frame a holder's hand gives ({p, q} world arrays), and the hold pose a body wears */
  palm: (actorId, side = 'right') => { const o = palmOf(actorId ?? net.you, side, { p: new THREE.Vector3(), q: new THREE.Quaternion() }); return o ? { p: o.p.toArray(), q: o.q.toArray() } : null; },
  track: (o) => track(true, o), request: (verb, args, o) => sendRequest(verb, args, o), frame: (wall) => frame(wall),
  /** the canonical fold's flights: id -> the launch seq it flies from */
  launched: () => Object.fromEntries(Object.entries(replica.sim?.launched ?? {}).map(([id, l]) => [id, l.seq])),
  /** what this client believes about its authority-tracked body (diagnostics) */
  body: () => ({ arrived, trackedAt, feet: feet(), lastMove, stats: { ...stats, ms: Math.round(stats.ms), maxMs: +stats.maxMs.toFixed(2) } }) };
