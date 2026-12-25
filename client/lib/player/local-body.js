import { bodyOf } from '../../../shared/components.js';
import { mayLeave, vacatedFromMine, vacatedAt, seatExitPos, OCCUPY_REACH, ESCAPE_HOLD_S, ESCAPE_REPEAT_S } from '../../../shared/socket-body.js';
import { releaseHeightHold } from '../arrival-hold.js';
import { raySegment } from '../colliders.js';
import { driveOccupied, releaseOccupied } from '../avatar/occupy-body.js';
import { serverNow } from './remotes.js';
import { net, sendRequest, identities } from '../net.js';
import { plain, called, typeable } from '../ui/entity-names.js';
import { usePromptHint } from '../ui/use-prompt.js';
import { handsHint, physicsApi as _phys } from '../hand-actions.js';
const myHoldsNow = () => _phys.mine().length > 0;
import { THREE } from '../core.js';
import { CONFIG, bus } from '../base.js';
import { mergePose } from '../../../shared/humanoid.js';
import { makePosedBy, mayNotPose } from '../../../shared/posed-by.js';
import { isHidden } from '../hidden.js';
import {
  myState, updateFollowCamera, setPosture, setOccupyHook, setMountedHook, setCarriedHook, setStumbleHook, setRespawnHooks, occupiedPositions, camYaw, camPitch, setCamYaw, landMe, handBack, releaseFlight, movedBy,
} from './controller.js';
import { camera } from '../core.js';
import { avatarMounts, mountTransform, bags, componentMapOf, socketWorldPos, setBodySeat, entities, seatSocket, socketsOn, parentIdOf } from '../world.js';
import { outOfMyView } from '../edit/my-view.js';
import { sendAnim } from '../net.js';
import { readActions, cancelPrompt, jumpPrompt, deviceLabel, inputMode } from './input.js';
import { moving, neutralLatch, keyLabel } from '../../../shared/input.js';
import { makeRagdoll } from '../ragdoll/body-sim.js';
import { jointPositions } from '../ragdoll/ragdoll.js';
import { initBodyDrag, beingDragged, revokeDragged } from '../ragdoll/body-drag.js';
import { toast, flashHint, setAmbientHint, html } from '../ui/ui.js';
import { pushable, bodyTable, onConsentChange, noteHeld, forget, landed, useWorld, takeNotice } from './consent.js';
import { makeConsentSync } from './consent-sync.js';
import { bodyActAsPuppet, reachRefusedWords } from './body-act.js';
import { CHORD } from '../ui/command-bar.js';
import { clearMyReach, clearMyReachesAt, noteReachRefused } from './reach-net.js';
import { getMe, myBodyPrefs } from './my-body.js';
import { floorUnderLyingBody, standingYWithoutAvatar } from '../get-up.js';

let logChat = () => {};

let ragdoll = null;
let downed = false;

export function isDowned() { return downed; }
export function activeRagdoll() { return ragdoll; }

const _fall = new THREE.Vector3();
const toppleVelocity = () => _fall.set(Math.sin(myState.yaw), 0, Math.cos(myState.yaw)).multiplyScalar(0.9);

export function goLimp(lean = null) {
  const me = getMe();
  if (!me || downed) return;
  releaseFlight();
  const [vx, vy, vz] = myState.v ?? [0, 0, 0];
  downed = true; setPosture(null);
  getUpLatch.disarm();
  me.setLimp(true, { bake: true });
  clearMyReach();
  // it goes down at the speed it had; standing still, it needs a push to go over at all
  ragdoll = makeRagdoll(me, lean ?? (Math.hypot(vx, vz) < 0.5 ? toppleVelocity() : null), me.restBonePositions());
  ragdoll.carry(_shove.set(vx, vy, vz));
  myState.clip = 'ragdoll';
  myState.floor = undefined;
  flashHint('limp — move to get up');
}
setStumbleHook(() => goLimp());
/** Where my limp body would stand if it got up now ({x, y, z}: its root's x/z, the floor under it), what getUp goes
 *  to; null when it isn't limp. /unstuck looks from here (a lying root sits below the floor it stands up onto). */
export function standingPlace() {
  if (!downed) return null;
  const me = getMe();
  if (!me) return { x: myState.pos.x, y: standingYWithoutAvatar(myState.floor, myState.pos, myBodyPrefs().scale), z: myState.pos.z };
  const r = me.root.position;
  return { x: r.x, y: floorUnderLyingBody(me), z: r.z };
}
export function getUp() {
  const at = standingPlace(); if (!at) return;
  const me = getMe();
  revokeDragged();
  clearPins();
  downed = false; ragdoll?.dispose?.(); ragdoll = null;
  myState.pose = null; me?.clearPose();
  me?.setLimp(false);
  myState.clip = 'idle';
  myState.pos.set(at.x, at.y, at.z);
  landMe();
  myState.floor = undefined;
}
const _seatP = new THREE.Vector3(), _exO = new THREE.Vector3(), _exD = new THREE.Vector3();
const _seatMove = {}, _getUpMove = {};
let leaving = null;
export const seatLeaving = () => !!leaving;
/** My seat's socket body (shared/socket-body.js bodyOf), or null when I'm not seated. */
export function occupiedBody() {
  const m = avatarMounts.get(CONFIG.name);
  return m ? bodyOf(seatSocket(m.to)?.station) : null;
}
let escapeArmedAt = -Infinity, escapeHeld = 0, escapeTile = false, authorityVacate = false;
bus.on('escape-hold', (on) => { escapeTile = !!on; });
bus.on('cancel-stand', () => { if (avatarMounts.has(CONFIG.name)) dismountMe('menu'); });
/** Get off my seat, if the socket lets this kind of leaving through ('move' | 'jump' | 'menu' | 'script'). True when
 *  I'm off (or on my way off, with a leave clip). `at`: where the authority let me go ([x, y, z], its `vacated.at`). */
/** end: the posture you're in once off, where getting off puts you ('sit': bare /sit and the sit tile, controller.js sitHere) */
export function dismountMe(kind = 'menu', at = null, end = 'stand') {
  const m = avatarMounts.get(CONFIG.name);
  if (!m) return false;
  const body = occupiedBody();
  if (kind === 'menu' && !mayLeave(body, kind) && body?.leaveBy === 'script' && performance.now() - escapeArmedAt < ESCAPE_REPEAT_S * 1000) kind = 'escape';
  if (!mayLeave(body, kind)) {
    if (body?.leaveBy === 'script' && kind === 'menu') escapeArmedAt = performance.now();
    const key = cancelPrompt();
    const scriptHint = html`this seat lets you go when the world does — <kbd>${key}</kbd> again (or hold it) to get up anyway`;
    flashHint(body?.leaveBy === 'script' ? scriptHint : body?.leaveBy === 'jump' ? html`<kbd>${jumpPrompt()}</kbd> or <kbd>${key}</kbd> to get off` : html`<kbd>${key}</kbd> to get off`);
    return false;
  }
  escapeArmedAt = -Infinity; escapeHeld = 0;
  const me = getMe();
  const sw = mountTransform(CONFIG.name, _seatP, { av: me });
  const host = seatSocket(m.to)?.host;
  const obj = host != null ? entities.get(host) : null;
  let hostFrame = null;
  if (obj) {
    obj.updateWorldMatrix(true, false);
    const e = obj.matrixWorld.elements;
    hostFrame = { pos: [e[12], e[13], e[14]], lin: [[e[0], e[4], e[8]], [e[1], e[5], e[9]], [e[2], e[6], e[10]]] };
  }
  const land = seatExitPos({
    at,
    seat: sw ? { pos: [_seatP.x, _seatP.y, _seatP.z], yaw: sw.yaw } : null,
    exit: body?.exit,
    host: hostFrame,
    fallbackPos: [myState.pos.x, myState.pos.y, myState.pos.z],
    fallbackYaw: myState.yaw,
    occupied: occupiedPositions(),
    isClear: (from, reach) => {
      const dx = reach[0] - from[0], dz = reach[2] - from[2], d = Math.hypot(dx, dz);
      return d < 1e-6 || raySegment(_exO.set(from[0], from[1] + 0.5, from[2]), _exD.set(dx / d, 0, dz / d), d, host) === null;
    },
  });
  const off = new THREE.Vector3(land.pos[0], land.pos[1], land.pos[2]);
  const exitYaw = land.yaw;
  sitTicket++;
  setBodySeat(CONFIG.name, null);
  if (Array.isArray(at)) bus.emit('seat-vacated', at);
  if (m.to && !authorityVacate) {
    const p = Promise.resolve(sendRequest('vacate', { socket: m.to }))
      .then((r) => { if (Array.isArray(r?.at)) bus.emit('seat-vacated', r.at); return r; })
      .catch(() => null);
    bus.emit('seat-vacating', p);
  }
  const from = me ? me.root.position.clone() : off.clone();
  const leaveClip = me ? body?.leave ?? null : null;
  releaseOccupied(me);
  if (leaveClip && me) {
    const a = me.ensureClip(leaveClip);
    leaving = { from, to: new THREE.Vector3(off.x, off.y, off.z), yaw: exitYaw, clip: leaveClip, t0: performance.now(), dur: a ? a.getClip().duration : 1.2, end };
    myState.clip = leaveClip;
  } else {
    me?.root.rotation.set(0, exitYaw, 0);
    myState.pos.set(off.x, off.y, off.z); myState.yaw = exitYaw;
    myState.q = undefined;
    setPosture(end); handBack();   // on at the seat's own speed
  }
  return true;
}
function stepLeaving(dt) {
  const me = getMe();
  const u = Math.min(1, (performance.now() - leaving.t0) / 1000 / leaving.dur);
  const k = u * u * (3 - 2 * u);
  myState.pos.copy(leaving.from).lerp(leaving.to, k); movedBy(dt);
  myState.yaw = leaving.yaw; myState.speed = 0; myState.clip = leaving.clip;
  myState.q = undefined; myState.locomotion = undefined;
  if (me) {
    me.root.position.copy(myState.pos);
    me.locomotion = null;
    me.root.quaternion.slerp(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), leaving.yaw), Math.min(1, 10 * dt));
    me.setSeatBlend([[leaving.clip, 1]], u);
    updateFollowCamera(dt, me);
  }
  if (u >= 1) {
    me?.setSeatBlend(null); me?.root.rotation.set(0, leaving.yaw, 0);
    myState.pos.copy(leaving.to); myState.clip = 'idle'; setPosture(leaving.end); leaving = null; handBack({ v: [0, 0, 0] });
  }
}

const _camUp = new THREE.Vector3(), _camQ = new THREE.Quaternion(), _camO = new THREE.Vector3(), _camD = new THREE.Vector3();
let lastSeat = null, seat = null, seatedFor = 0;
const SETTLE_S = 0.4;   // sitting down is eased; after it the seat's own motion is the view's
/** /vacate (and /stand up): get off what I occupy, as the get-up key does; a seat that holds me says how to get up anyway. */
export function vacateSeat() {
  if (!avatarMounts.has(CONFIG.name)) { logChat('*', "you're not on anything"); return false; }
  return dismountMe('menu');
}
export function updateMountedMe(dt) {
  if (leaving) { stepLeaving(dt); return; }
  const me = getMe();
  const m = avatarMounts.get(CONFIG.name);
  if (!m || !me) return;
  const body = occupiedBody();
  if (!body) {
    dismountMe('script');
    return;
  }
  releaseHeightHold();
  const seatYaw = lastSeat?.yaw ?? myState.yaw;
  const inp = {};
  const act = readActions(_seatMove);
  if (body.input.move !== 'none') { inp.throttle = -act.axisZ; inp.steer = act.axisX; }
  if (body.input.look !== 'locked') {
    inp.aimYaw = Math.atan2(Math.sin(camYaw + Math.PI - seatYaw), Math.cos(camYaw + Math.PI - seatYaw));
    inp.aimPitch = Math.max(-1.5, Math.min(1.5, -(camPitch - 0.32)));
  }
  m.in = inp;
  me.pitch = 0;
  const r = driveOccupied(me, CONFIG.name, { dt, nowMs: serverNow(), local: true });
  if (!r) { updateFollowCamera(dt, me); return; }
  seatedFor = seat === m ? seatedFor + dt : 0; seat = m; lastSeat = r;
  myState.pos.copy(r.pos); movedBy(dt);
  myState.yaw = r.yaw;
  myState.speed = 0;
  myState.clip = r.clip;
  myState.q = r.q.toArray();
  me.root.position.copy(r.pos);
  me.root.quaternion.copy(r.q);
  if (body.input.look === 'locked') setCamYaw(r.yaw + Math.PI);
  updateFollowCamera(dt, me, seatedFor > SETTLE_S);
  if (body.look.up === 'socket') {
    _camQ.fromArray(r.sw.socketQ); const f = new THREE.Vector3(0, 0, 1).applyQuaternion(_camQ);
    const tilt = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.atan2(f.x, f.z)).invert().premultiply(_camQ);
    const pivot = me.headWorldPosition(new THREE.Vector3()) ?? r.pos;
    camera.getWorldDirection(_camD);
    _camO.copy(camera.position).sub(pivot).applyQuaternion(tilt);
    camera.position.copy(pivot).add(_camO);
    camera.up.copy(_camUp.set(0, 1, 0).applyQuaternion(tilt));
    camera.lookAt(_camO.copy(camera.position).add(_camD.applyQuaternion(tilt)));
  } else camera.up.set(0, 1, 0);
  if (moving(act) && body.input.move === 'none') { if (mayLeave(body, 'move')) { camera.up.set(0, 1, 0); dismountMe('move'); } }
  else if (act.jump) { if (mayLeave(body, 'jump')) { camera.up.set(0, 1, 0); dismountMe('jump'); } }
  if ((act.leave || escapeTile) && !mayLeave(body, 'menu')) { escapeHeld += dt; if (escapeHeld >= ESCAPE_HOLD_S) { camera.up.set(0, 1, 0); dismountMe('escape'); } }
  else escapeHeld = 0;
}

const getUpLatch = neutralLatch();
/** Stand a limp body up on fresh movement or jump after a neutral frame. */
export function updateGetUp() {
  if (!downed) return;
  const input = readActions(_getUpMove);
  if (getUpLatch.edge(moving(input) || input.jump)) getUp();
}

const _sitV = new THREE.Vector3();
const SEAT_RISE = { up: OCCUPY_REACH.up, down: OCCUPY_REACH.down };
function nearestSeat(arg, reach) {
  const want = arg ? String(arg).toLowerCase() : null;
  const mine = avatarMounts.get(CONFIG.name);
  const taken = new Set([...avatarMounts].filter(([id]) => id !== CONFIG.name).map(([, o]) => o.to));
  let best = null, bestD = reach;
  for (const [sid, c] of bags()) {
    if (!c?.socket || typeof c.socket !== 'object' || c.disabled === true) continue;
    const body = bodyOf(c.station);
    if (!body) continue;
    const id = parentIdOf(sid);
    if (id == null) continue;
    if (want && !id.toLowerCase().startsWith(want) && !sid.toLowerCase().startsWith(want)) continue;
    if (!want && entities.get(id) && outOfMyView(entities.get(id))) continue;
    if (mine && mine.to === sid) continue;
    if (taken.has(sid)) continue;
    const p = socketWorldPos(sid, _sitV);
    if (!p) continue;
    const d = Math.hypot(p.x - myState.pos.x, p.z - myState.pos.z);
    if (!want && (p.y - myState.pos.y > SEAT_RISE.up || myState.pos.y - p.y > SEAT_RISE.down)) continue;
    if (d < bestD) { bestD = d; best = { id, sock: sid, slot: c.socket.name, d, body }; }
  }
  return best;
}

let sitTicket = 0;
export function trySitOn(arg, slot = null) {
  const mine = avatarMounts.get(CONFIG.name);
  const best = nearestSeat(arg, arg ? Infinity : OCCUPY_REACH.r);
  if (best && slot && best.slot !== slot) { const o = socketsOn(best.id).find((x) => x.name === slot); const b = bodyOf(o?.station);
    if (b && [...avatarMounts].some(([id, m]) => id !== CONFIG.name && m.to === o.id)) { logChat('*', `${called(best.id)}'s ${slot} is taken`); return true; }
    if (b) Object.assign(best, { sock: o.id, slot, body: b }); }
  if (best && slot && best.slot !== slot) { const seats = socketsOn(best.id).filter((x) => bodyOf(x.station)).map((x) => x.name);
    logChat('*', `${called(best.id)} has no seat called "${slot}"${seats.length ? ` (its seats: ${seats.join(', ')})` : ''}`); return true; }
  if (!best) {
    const far = arg ? null : nearestSeat(null, 30);
    if (far) logChat('*', `nearest seat is on ${called(far.id)} (${far.slot}), ${far.d.toFixed(0)}m away — get closer`);
    return false;
  }
  if (mine && !best.body.fromSeat) { logChat('*', `get up first — ${called(best.id)} (${best.slot}) doesn't take you straight from another seat`); return true; }
  const ticket = ++sitTicket;
  const take = () => {
    if (ticket !== sitTicket || avatarMounts.get(CONFIG.name) !== mine) return;
    if (mine) releaseOccupied(getMe());
    setBodySeat(CONFIG.name, { to: best.sock }); setPosture(null); handBack({ v: [0, 0, 0] });
    const lb = best.body.leaveBy, key = cancelPrompt();
    logChat('*', `you ${best.body.action} on ${called(best.id)} (${best.slot}) — ${lb === 'script' ? `it lets you go when the world does (hold ${key} to get up anyway)` : lb === 'menu' ? `${key} to get up` : lb === 'jump' ? `${jumpPrompt()} or ${key} to get up` : `${key} or move to get off`}`);
  };
  sendRequest('use', { id: best.sock, action: best.body.action }).then((r) => {
    if (r?.ok) take(); else logChat('*', plain(`${best.body.action} on ${best.id}`, r));
  });
  return true;
}

const WORKING_POSE = { leftUpperArm: [0.0772, -0.5863, -0.1053, 0.7995], rightUpperArm: [0.0772, 0.5863, 0.1053, 0.7995], leftLowerArm: [0, -0.3007, 0, 0.9537], rightLowerArm: [0, 0.3007, 0, 0.9537],
  leftHand: [0, 0, 0.6428, 0.766], rightHand: [0, 0, -0.6428, 0.766], head: [0.0872, 0, 0, 0.9962] };
let working = false;
bus.on('edit-freecam', (on) => {
  const me = getMe(); if (!me) return;
  if (on && !working) { working = true; me.setPose(WORKING_POSE); myState.pose = WORKING_POSE; }
  else if (!on && working) { working = false; if (myState.pose === WORKING_POSE) { myState.pose = null; me.clearPose(); } }
});

let _hintAcc = 0;
let _building = false;
bus.on('build-mode', (on) => { _building = !!on; _hintAcc = 1; });
export function updateSeatHint(dt) {
  _hintAcc += dt;
  if (_hintAcc < 0.45) return;
  _hintAcc = 0;
  if (CONFIG.renderer || CONFIG.spectate) return;
  if (_building) { setAmbientHint(null); return; }
  let hint = null, near;
  if (avatarMounts.has(CONFIG.name)) { const b = occupiedBody(); const key = cancelPrompt();
    const scriptHint = html`this seat lets you go when the world does · hold <kbd>${key}</kbd> to get up anyway`;
    hint = !b || b.leaveBy === 'any' ? (b?.input.move !== 'none' && b ? html`<kbd>${key}</kbd> get up · <kbd>${deviceLabel('move')}</kbd> drive` : html`<kbd>${key}</kbd> get up · <kbd>${deviceLabel('move')}</kbd> hop off`)
      : b.leaveBy === 'script' ? scriptHint : b.leaveBy === 'jump' ? html`<kbd>${jumpPrompt()}</kbd> or <kbd>${key}</kbd> get up` : html`<kbd>${key}</kbd> get up`; }
  else if (!downed && (near = nearestSeat(null, OCCUPY_REACH.r))) {
    const key = deviceLabel('body:sit', inputMode() === 'touch' ? 'tap' : '');
    const act = `${near.body?.action ?? 'sit'} on ${called(near.id)}`;
    hint = key ? html`<kbd>${key}</kbd> — ${act}` : act;
  }
  if (!downed) { const hh = handsHint(); if (hh && (myHoldsNow() || !hint)) hint = hh; }
  if (!hint && !downed) hint = usePromptHint();
  setAmbientHint(hint);
}

export function stepRagdoll(dt) {
  const me = getMe();
  if (ragdoll) {
    const pose = ragdoll.step(dt);
    if (pose) myState.pose = pose;
    myState.pos.copy(me.root.position); movedBy(dt);
    if (ragdoll.done) {
      myState.pose = ragdoll.finalPose; ragdoll = null;
      myState.floor = { y: floorUnderLyingBody(me), root: me.root.position.toArray() };
    }
  } else if (downed && !beingDragged()) movedBy(dt);
  if (me) updateFollowCamera(dt, me, true);
}

function beginDraggedMode(by) {
  const me = getMe();
  if (!me) return;
  releaseFlight();
  ragdoll?.dispose?.(); ragdoll = null;
  downed = true; setPosture(null);
  getUpLatch.disarm();
  me.setLimp(true, { bake: true });
  myState.clip = 'ragdoll';
  flashHint(`${by} grabs you — move to break free`);
}

function applyDraggedSample({ pose, p, yaw }) {
  const me = getMe();
  if (!me) return;
  if (Array.isArray(p) && p.length === 3 && p.every(Number.isFinite)) {
    me.root.position.set(p[0], p[1], p[2]);
    myState.pos.set(p[0], p[1], p[2]);
  }
  if (Number.isFinite(yaw)) { yaw = Math.atan2(Math.sin(yaw), Math.cos(yaw)); me.root.rotation.y = yaw; myState.yaw = yaw; }
  if (pose && typeof pose === 'object') { me.setPose(pose); myState.pose = pose; }
  me.root.updateMatrixWorld(true);
  noteDraggedMotion();
  myState.clip = 'ragdoll';
  myState.speed = 0;
}

let dragSnap = null, dragVel = null;
function noteDraggedMotion() {
  const me = getMe();
  if (!me) return;
  const now = performance.now();
  const pos = jointPositions(me);
  if (dragSnap && now > dragSnap.t) {
    const dt = Math.min(0.5, (now - dragSnap.t) / 1000);
    movedBy(dt);
    dragVel ??= new Map();
    for (const [j, p] of pos) {
      const was = dragSnap.pos.get(j);
      if (was) dragVel.set(j, (dragVel.get(j) ?? new THREE.Vector3()).copy(p).sub(was).divideScalar(dt));
    }
  }
  dragSnap = { t: now, pos: new Map([...pos].map(([j, p]) => [j, p.clone()])) };
}

function endDraggedMode(msg) {
  const me = getMe();
  if (!me || !downed) return;
  if (msg?.pose || msg?.p) applyDraggedSample(msg);
  me.root.updateMatrixWorld(true);
  ragdoll = makeRagdoll(me, null, me.restBonePositions(), msg?.sim ?? dragVel);
  dragSnap = null; dragVel = null;
  applyMyPins();
  myState.clip = 'ragdoll';
}

const myPins = new Map();
const _pinV = new THREE.Vector3();
const MAX_PINS = 8;

function syncPins() {
  myState.pins = myPins.size ? [...myPins].map(([j, at]) => ({ j, at })) : null;
}
function applyMyPins() {
  if (!ragdoll) return;
  for (const [j, at] of myPins) ragdoll.setPin(j, _pinV.set(at[0], at[1], at[2]), true);
}
function addPin(j, at) {
  if (!Array.isArray(at) || at.length !== 3 || !at.every(Number.isFinite)) return;
  if (myPins.size >= MAX_PINS && !myPins.has(j)) return;
  myPins.set(j, at.map(Number));
  applyMyPins();
  syncPins();
}
function removePin(j) {
  if (!myPins.delete(j)) return;
  ragdoll?.setPin(j, null);
  syncPins();
  const me = getMe();
  if (downed && !ragdoll && me && !beingDragged()) {
    me.root.updateMatrixWorld(true);
    ragdoll = makeRagdoll(me, null, me.restBonePositions());
    applyMyPins();
    myState.clip = 'ragdoll';
  }
}
function clearPins() {
  if (!myPins.size) return;
  myPins.clear();
  ragdoll?.setPin(null);
  syncPins();
}

const MAX_PUSH = 6;
const _shove = new THREE.Vector3();

function applyShove(lean, by) {
  const me = getMe();
  if (!me) return;
  if (avatarMounts.has(CONFIG.name)) return;
  if (beingDragged()) return;
  if (lean && lean.lengthSq() > MAX_PUSH * MAX_PUSH) lean.setLength(MAX_PUSH);
  if (downed) {
    if (ragdoll) ragdoll.impulse(lean ?? toppleVelocity());
    else {
      ragdoll = makeRagdoll(me, lean ?? toppleVelocity(), me.restBonePositions());
      applyMyPins();
      myState.clip = 'ragdoll';
    }
  } else {
    goLimp(lean);
  }
  if (by) flashHint(`${by} knocked you over`);
}

/** my reach was refused at the relay: say so (the rule, with my key) and let go of that limb, as an agent's door does */
function reachRefused(m, nameOf) { toast(reachRefusedWords(m, nameOf, CHORD), 'info', 8000); clearMyReach(typeof m.limb === 'string' ? m.limb : null); }
export function initLocalBody({ logChat: logChatFn }) {
  logChat = logChatFn;

  useWorld(CONFIG.world);
  const consentSync = makeConsentSync({ table: bodyTable, send: (verb, args) => sendRequest(verb, args).then((r) => { if (r?.table) letGoOfPoses(mayNotPose(r, componentMapOf('@world')?.['body-default'])); return r; }), toast, on: (ev, fn) => bus.on(ev, fn), enabled: () => !(CONFIG.renderer || CONFIG.spectate), held: noteHeld, gone: forget, landed });
  onConsentChange(consentSync.sync);
  if (!(CONFIG.renderer || CONFIG.spectate)) { const told = takeNotice(); if (told) toast(told, 'info', 15000); }

  setMountedHook(() => avatarMounts.has(CONFIG.name), () => dismountMe('menu', null, 'sit'));
  setCarriedHook(() => ({ held: avatarMounts.has(CONFIG.name) || !!leaving || beingDragged() || myPins.size > 0, limp: downed ? ragdoll ?? { supported: true } : null }));
  setRespawnHooks({ limp: standingPlace, rise: getUp });   // /unstuck and /respawn: a limp body gets up only once the world agrees
  bus.on('body-inbox', (msg) => {
    const u = Array.isArray(msg?.messages) ? msg.messages.find((m) => m?.type === 'vacated') : null;
    if (u && vacatedFromMine(u, avatarMounts.get(CONFIG.name))) {
      authorityVacate = true;
      let stood = false;
      try { stood = dismountMe('script', vacatedAt(u)); } finally { authorityVacate = false; }
      if (stood) toast(`${typeof u.by === 'string' ? u.by : 'someone'} moved what you were occupying, so you stood up`, 'info', 5000);
    }
    const nameOf = (a) => (typeof a === 'string' ? ([...identities].find(([, id]) => id === a)?.[0] ?? a) : null);
    for (const m of Array.isArray(msg?.messages) ? msg.messages : []) {
      if (m?.type === 'reach-refused') {
        const toName = [...identities].find(([, id]) => id === m.to)?.[0] ?? null;
        if (toName) {
          clearMyReachesAt(toName, typeof m.limb === 'string' ? m.limb : null);
          if (m.class === 'touch' || m.class === 'intimate') noteReachRefused(toName, m.class);
        }
        reachRefused(m, () => toName);
        continue;
      }   // never a raw id
      if (m?.type === 'reach-revoked') {
        const byName = [...identities].find(([, id]) => id === m.by)?.[0] ?? null;
        const dropped = byName ? clearMyReachesAt(byName, typeof m.limb === 'string' ? m.limb : null) : [];
        if (dropped.length) toast(`${byName ?? 'someone'} cleared your incoming reach`, 'info', 4000);
        continue;
      }
      if (m?.type === 'body-revoked' && (m.class === 'touch' || m.class === 'intimate')) {
        const byName = [...identities].find(([, id]) => id === m.by)?.[0] ?? null;
        if (byName) {
          clearMyReachesAt(byName);
          noteReachRefused(byName, m.class);
        }
        continue;
      }
      const p = bodyActAsPuppet(m); if (!p) continue;
      applyPuppet({ by: nameOf(m.from) ?? 'someone', byActor: m.from, ...p });
    }
  });
  setOccupyHook(() => {
    if (avatarMounts.has(CONFIG.name)) { dismountMe('menu'); return true; }
    if (downed) return false;
    return trySitOn(null);
  });

  initBodyDrag({
    pushable: () => pushable(),
    isDowned: () => downed,
    myPos: () => myState.pos,
    myAvatar: () => getMe(),
    beginDragged: beginDraggedMode,
    applyDragged: applyDraggedSample,
    endDragged: endDraggedMode,
    getPins: () => [...myPins].map(([j, at]) => ({ j, at })),
    addPin,
    removePin,
  });

  bus.on('puppet', applyPuppet);
  bus.on('hidden', () => letGoOfPoses(isHidden));
}

const KEEP = 'ew-posed-by';
const posedBy = makePosedBy((() => { try { return JSON.parse(sessionStorage.getItem(KEEP)); } catch { return null; } })(),
  (v) => { try { sessionStorage.setItem(KEEP, JSON.stringify(v)); } catch { /* private mode */ } });   // a reload wakes holding the pose (restore.js)
let animBy = null;   // { who, layer }: the animation someone else last put on me
/** Let go of what anyone `denied(who)` says yes to set on my body. Everyone else sees it with my next pose. */
function letGoOfPoses(denied) {
  const r = posedBy.letGo(myState.pose, denied);
  if (r.from.length) { myState.pose = r.pose; flashHint("you're out of the pose they put you in"); }
  if (animBy && denied(animBy.who)) {
    const me = getMe();
    if (me?._anims?.includes(animBy.layer)) { me.playAnimation({ stop: true }); sendAnim({ stop: true }); }
    animBy = null;
  }
}

function applyPuppet({ by, byActor, pose, merge, anim, ragdoll: rag }) {
  const who = byActor === net.you ? null : byActor ?? by;   // null: my own
  if (rag) {
    const l = Array.isArray(rag?.lean) && rag.lean.length === 3 && rag.lean.every(Number.isFinite)
      ? _shove.set(rag.lean[0], rag.lean[1], rag.lean[2]) : null;
    applyShove(l, by);
    return;
  }
  if (pose) {
    myState.pose = merge ? mergePose(myState.pose, pose) : (Object.keys(pose).length ? pose : null);
    posedBy.note(who, pose, myState.pose);
    flashHint(myState.pose ? `${by} posed you` : `${by} released your pose`);
  }
  if (anim) {
    const data = { ...anim, replace: anim.replace !== false };
    if (data.replace) myState.pose = null;
    getMe()?.playAnimation(data); sendAnim(data);
    animBy = who && { who, layer: getMe()?._anims?.at(-1) };
  }
}
