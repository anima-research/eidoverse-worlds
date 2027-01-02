import { THREE, camera, canvas, DESKTOP_FOV } from '../core.js';
import { CONFIG, angleDelta, bus } from '../base.js';
import { heightAt } from '../terrain.js';
import { resolveColliders, lastBlockedTop, lastContacts, findSeat, raySegment, bodyRoom } from '../colliders.js';
import { bumpTick } from './hidden-bump.js';
import { outOfMyView } from '../edit/my-view.js';
import { colliderFor, deskEyeY, canMantle, mantleStep } from '../../../shared/body-scale.js';
import { walkSpeed, stickSpeed, easeSpeed, stepWalk, waterStance, floatDepth, stepFor, groundVel, airVel, velAfter, isCarried, volumeFactor, MOVER } from '../../../shared/mover.js';
import { waterLevel, waterAt, waveTime } from '../water.js';
import { surfaceOffset } from '../../../shared/waves.js';
import { floatStep, footprintSurface } from '../../../shared/buoyancy.js';
import { heldFloor, releaseHeightHold } from '../arrival-hold.js';
import { chat } from '../ui/chat.js';
import { isOverlayOpen, flashHint, html } from '../ui/ui.js';
import { focusedControl } from '../ui/keys-focus.js';
import * as Win from '../ui/windows.js';
import { selectClip } from '../avatar/locomotion-clip.js';
import { keepsPosture, supportOf, V_MAX } from '../../../shared/body-state.js';
import { standingLoop } from '../../../shared/anim-modes.js';
import { waterAt as volumeAt, waterTime, levelAt, speedAt } from '../realize/water-volumes.js';
import { swimStep, waveHeight } from '../../../shared/water.js';
import { touchState, xrIntent, inputBlocked, readActions, pollInput, noteInput, requestAction, deviceLabel } from './input.js';
import { moving as isMoving, commandIs, keyLabel, moveLabel, FIXED_KEYS, PAD_LABELS, TOUCH_LABELS } from '../../../shared/input.js';
import { register as registerAction } from '../ui/actions.js';
import {
  resolveFirstPersonAnchor, FP_FORWARD, FP_EYE_LIFT, FP_GAZE_AHEAD, FP_GAZE_DROP,
} from '../avatar/fp-view.js';

import {
  makeConfig as flightConfig, initialState as flightState, step as flightStep,
  takeOff as flightTakeOff, bestGlide, bodyDown as flightDown,
} from '../../../shared/flight.js';
import { pilotInput } from '../../../shared/flight-pilot.js';
import { worldFlightProvider, resolveFlight } from '../../../shared/flight-cap.js';
import { FOLD_RELEASED, inspectBody } from '../../../shared/flight-body.js';
import { applyOwnedWingFold } from '../../../shared/wing-presence.js';
import { nearbyClimb, startClimb, stepOnClimb, climbing, cancelClimb, climbPresence } from './climb.js';
import { spawnOf, fallBackOf, pickSpawnPos, pickBesidePos, autoWalkStep, BODY_SIT_OVERLAP_M, BODY_SIT_STEP_M, belowWorld, FELL } from '../../../shared/spawn.js';
import { yawTowardNearest } from '../../../shared/facing.js';
import { findFreeSpot, colliderProbes } from '../../../shared/unstuck.js';
import { groundStep } from '../../../shared/ground-step.js';
import { easeEye, makeEyeEase, resetEye, makeEyeRest, restEye } from './eye-ease.js';
import { createWidthCache, measureAvatarHalfWidth, stepMouseCamBlend, cameraShoulderFrame } from './mouse-cam.js';

let flight = null, flightCfg = null, flightProv = null;
let lastFlightEnd = null;
let flightBones = null;

/** Called once the body is known. The grant is the server's `yourRights.fly`, never the rig itself: a body with no
 *  grant gets a refusal that names the fix. */
export function armFlight(boneNames, identity = 'me') {
  flightBones = boneNames ?? null;   // null: not read (a failed read, a capsule) -- unknown, which keeps a fold
  // a fold carried from a winged body is released by one known to have no wing bones (agent.ts fitFold, the twin)
  if (wingsFolded && knownWingless()) setFolded(true);   // setFolded fits it, and says the release
  flightProv = worldFlightProvider({ rights: myRights, label: 'world-grant' });
  return resolveFlight(flightProv, { identity }).enabled;
}
const knownWingless = () => Array.isArray(flightBones) && !inspectBody(flightBones).canAnimateWings;

/** Arm flight for the body on screen (my-body.js setMe, every swap): its node names (the renderer moves any node named
 *  [LR]_Wing_(Upper|Lower)[_n], wings.js _findWings, and the agent reads every glTF node), or null (unknown) for a capsule or a read
 *  that throws. Returns the toast to show: none while flying (F lands) or folded (F refuses). */
export function armFlightForBody(av, identity = 'me') {
  let names = null;
  try { if (av && !av.isCapsule && !av.vrm?.isCapsuleBody && av.vrm?.scene) { names = []; av.vrm.scene.traverse((o) => { if (o.name) names.push(o.name); }); } }
  catch { names = null; }
  return armFlight(names, identity) && av && !flight && !wingsFolded ? `You can fly in this world — press ${keyLabel('body:fly')} to take off` : '';
}

function releaseWings() {
  const me = meRef();
  if (me) me.wingEffort = 0;
}

let myRights = () => null;
export function setRightsHook(fn) { myRights = typeof fn === 'function' ? fn : (() => null); }
let meRef = () => null;
export function setMeHook(fn) { meRef = typeof fn === 'function' ? fn : (() => null); }

const _gp = new THREE.Vector3();
const _float = { on: false, y: 0, at: 0 };
function groundUnder(pos, cap = null) {
  _gp.set(pos.x, pos.y, pos.z);
  return cap ? resolveColliders(_gp, heightAt, cap.r, cap.tall, true) : resolveColliders(_gp, heightAt);
}
function flightGround(x, z) {
  _gp.set(x, flight?.pos?.y ?? myState.pos.y, z);
  return resolveColliders(_gp, heightAt);
}

export const flying = () => !!flight;
let swimNow = false;   // set wherever a tick ends: a swim stroke (a water volume, a level dive), level water's stance, a climb, placeMe
/** Why my body isn't standing on anything right now, in words ('swimming', 'in the air': mid-jump or falling), or null when it
 *  stands (flight is flying()'s). */
export const offGround = () => { const s = supportNow(); return s === 'water' ? 'swimming' : s === 'none' || mantle || climbing() ? 'in the air' : null; };
let speedCap = null;
export function capSpeed(v, ms) { if (Number.isFinite(v) && ms > 0) speedCap = { v: Math.max(0, v), until: performance.now() + ms }; }

let wingsFolded = false;
export const folded = () => wingsFolded;
export function setFolded(fold, me = meRef()) {
  const fits = !(fold && knownWingless());   // a restored fold fits the body, or is released, and says so
  wingsFolded = applyOwnedWingFold(myState, me, fold && fits);
  if (!fits) flashHint?.(FOLD_RELEASED);
}

function toggleFold(me) {
  if (flight) return 'you are flying — land first';
  const winged = inspectBody(flightBones ?? []).canAnimateWings;
  if (!wingsFolded && !winged) return null;
  setFolded(!wingsFolded, me);
  if (wingsFolded) return `wings folded — the vigil posture costs the sky (${keyLabel('body:fold')} to unfold)`;
  if (!winged) return flightBones ? FOLD_RELEASED : "Wing fold cleared (could not read this avatar's bones).";
  const cap = flightProv && resolveFlight(flightProv, { identity: 'me' });
  return cap?.enabled ? 'wings open' : 'wings open — propulsion is still not granted here';
}

/** Why flight is doing that, in words, for a person with no devtools open. */
export function flightReport() {
  const v = flightProv
    ? resolveFlight(flightProv, { identity: 'me' })
    : { enabled: false, reason: 'flight not armed for this body' };
  const L = [];
  L.push(`rig: ${flightBones ? `${flightBones.length} nodes` : 'bones not read'}, ` +
         (v.enabled ? `granted (${flightBones ? `${inspectBody(flightBones).wingCount} wing bones` : 'wing bones not read'})` : `DENIED — ${v.reason}`));
  if (knownWingless()) L.push(...inspectBody(flightBones).notes);
  if (flight) {
    L.push(`state: ${flight.phase} · t=${flight.t.toFixed(1)}s · ` +
           `y=${flight.pos.y.toFixed(2)} (ground ${flightGround(flight.pos.x, flight.pos.z).toFixed(2)})`);
    L.push(`speed: ${flight.airspeed.toFixed(1)} m/s air · vy=${flight.vel.y.toFixed(2)} · ` +
           // a body known to have no wings isn't told their state, nor one whose bones aren't read (agent-flight.ts flightStatus)
           (flightBones && inspectBody(flightBones).canAnimateWings ? `wings ${flight.wings} · ` : '') + `stamina ${Math.round(flight.stamina)}`);
    if (flight.phase === 'GROUND') L.push(`!! GROUND while held — this is the freeze bug; press ${keyLabel('body:fly')}`);
  } else {
    L.push('state: not flying' + (lastFlightEnd
      ? ` · last flight ended ${lastFlightEnd.phase} at t=${lastFlightEnd.t}s, ` +
        `y=${lastFlightEnd.y} over ground ${lastFlightEnd.ground}`
      : ' · no flight this session'));
  }
  return L.join('\n');
}
if (typeof globalThis !== 'undefined') {
  globalThis.__flightDebug = () => ({
    armed: !!flightProv, bones: flightBones?.length ?? 0,
    flying: !!flight, phase: flight?.phase ?? null,
    y: flight?.pos?.y ?? myState.pos.y,
    vy: flight?.vel?.y ?? null,
    launchNow: flight?.launchNow ?? null,
    groundHere: (() => { try { return heightAt(myState.pos.x, myState.pos.z); } catch { return null; } })(),
    lastEnd: lastFlightEnd,
    verdict: flightProv
      ? resolveFlight(flightProv, { identity: 'me' })
      : 'no provider',
  });
}

function toggleFlight() {
  if (flight) { releaseFlight(); return 'flight ended'; }
  if (!flightProv) return 'flight not armed for this body';
  if (wingsFolded) return flightBones ? `wings are folded — press ${keyLabel('body:fold')} to unfold first`   // takeOff would refuse anyway; this names the key
    : `Wing fold is on — press ${keyLabel('body:fold')} to unfold first (could not read wing bones).`;
  const r = resolveFlight(flightProv, { identity: 'me' });
  if (!r.enabled) return `no: ${r.reason}`;
  flightCfg ??= flightConfig();
  let next;
  try {
    next = flightState({
      phase: 'GROUND',
      pos: { x: myState.pos.x, y: myState.pos.y, z: myState.pos.z },
      yaw: Math.PI / 2 - myState.yaw,
    }, flightCfg);
    next = flightTakeOff(flightCfg, next, { groundY: groundUnder(myState.pos), vel: { x: vel[0], y: vel[1], z: vel[2] } });
  } catch (e) {
    return `flight failed to start: ${e?.message ?? e}`;
  }
  if (next.phase !== 'PILOT') {
    const why = next.events?.find(ev => ev.kind === 'takeoff.refused')?.reason ?? next.phase;
    return `cannot take off: ${why}`;
  }
  flight = next; posture = null;
  return `flying — ${keyLabel('forward')}/${keyLabel('back')} pitch, ${keyLabel('left')}/${keyLabel('right')} bank, ${keyLabel('run')} spoil, ${keyLabel('jump')} flap, ${keyLabel('body:fly')} to land`;
}

export const myState = {
  pos: new THREE.Vector3(0, 0, 0),
  yaw: 0,
  pitch: 0,
  speed: 0,
  clip: 'idle',
  anim: null,
  pose: undefined,
  wingsFolded: false,
  get support() { return supportNow(); },
  /** My root's velocity, [x, y, z] m/s, world: what really moved my body last. */
  get v() { return photoMode ? null : vel; },
  /** What I'm asking for now (the keys, the stick, a walk), the same units; zero when I ask nothing. */
  wish: [0, 0, 0],
  /** How I carry myself, as others are told (shared/body-state.js): what I chose, sitting on a seat, or null (ordinary). */
  get posture() {
    if (!keepsPosture(supportNow())) return null;
    return posture && posture !== 'stand' && !standingLoop(posture) ? posture : this.seat || mountedHook() ? 'sit' : null;
  },
  q: undefined,
  locomotion: undefined,
  seat: null,
  floor: undefined,
};

let xrPresenting = () => false, xrYawHook = null, xrSnapYawHook = null;
export function setXrProbe(fn, { yaw, snapYaw } = {}) {
  xrPresenting = fn;
  xrYawHook = typeof yaw === 'function' ? yaw : null;
  xrSnapYawHook = typeof snapYaw === 'function' ? snapYaw : null;
}
let posture = null;
// ONE VELOCITY: whatever moves my body writes it as it goes and leaves it true when it lets go, so the next mover starts from it
let vel = [0, 0, 0];
let lastTop = 0;   // previous frame's leg top speed when legs owned the velocity, so stepping out of a speed boost doesn't trigger a carried slide
/** How it feels, tried out from the URL (?stop= &brake= &steer= &stumble=): shared/mover.js groundVel and airVel say what each is. */
const FEEL = { stop: MOVER.walk.stop, brake: MOVER.carry.brake, steer: MOVER.air.steer, stumble: MOVER.carry.stumble };
for (const k in FEEL) { const n = parseFloat(CONFIG.params.get(k)); if (n >= 0) FEEL[k] = n; }
/** The one way my body comes back to its feet, whatever had it (the headless client's returnBody): it says what it knows. `v`
 *  absent: the velocity as it stands. Not `resting`: my body falls, and if a floor is right there the next step lands it. */
export function handBack({ resting = false, v = vel } = {}) {
  if (flight) { flight = null; releaseWings(); }
  const fin = (x) => (Number.isFinite(x) ? x : 0);
  vel = [fin(v[0]), resting ? 0 : fin(v[1]), fin(v[2])]; lastTop = 0; movedAt = -Infinity;
  grounded = resting; airborneFor = floorGap = resting ? 0 : Infinity; jumped = false; mantle = null;
}
/** Flight lets go of my body, wherever it is: it goes on at the flight's velocity. */
export function releaseFlight() { if (flight) handBack({ v: [flight.vel.x, flight.vel.y, flight.vel.z] }); }
/** Coming down faster along the ground than legs can run out (a flight, a vehicle; never a jump) knocks me over. */
const tooFast = () => Math.hypot(vel[0], vel[2]) > FEEL.stumble;
let stumble = () => {};
/** fn: go limp at the velocity I have (local-body.js goLimp). */
export function setStumbleHook(fn) { if (typeof fn === 'function') stumble = fn; }
let movedAt = -Infinity; const movedFrom = new THREE.Vector3();
/** A seat, a hand or my limp body's sim has put my root where it is now, `s` seconds after the last time: my velocity is that. */
export function movedBy(s) {
  const now = performance.now();
  if (now - movedAt < 500 && s > 0) vel = [0, 1, 2].map((i) => THREE.MathUtils.clamp((myState.pos.getComponent(i) - movedFrom.getComponent(i)) / s, -V_MAX, V_MAX));
  movedAt = now; movedFrom.copy(myState.pos);
}
let floorGap = 0;   // how far my feet are above the floor, as of the last step
/** What mainly holds my body up (shared/body-state.js): worked out when asked, never stored. Feet on their way down to a
 *  floor within a step are still on the ground (stairs), unless they jumped. */
export function supportNow() {
  return supportOf({ held: climbing() || carriedHook().held, limp: flight?.wings === 'LIMP' ? { supported: false } : carriedHook().limp, flying: !!flight && flight.launchClear !== false,
    afloat: swimNow && (grounded || myState.locomotion?.medium === 'water'),
    onFeet: grounded || !!mantle || (!jumped && vel[1] <= 0 && floorGap <= stepFor(meRef()?.userScale)) });
}
let carriedHook = () => ({ held: false, limp: null });
/** fn: what has my body besides its own feet and wings (local-body.js): {held: a seat, a hand or a nail; limp: its sim} */
export function setCarriedHook(fn) { if (typeof fn === 'function') carriedHook = fn; }
let grounded = true, mantle = null, airborneFor = 0, jumped = false, wantMove = false;

export let camYaw = 0, camPitch = 0.32, camDist = 4.2;
const _lastFinitePos = new THREE.Vector3();
let dragging = false, dragBtn = 0, dragMode = 'orbit';
export const editPan = new THREE.Vector3();
const EDIT_DIST = 80, PLAY_DIST = 16;
let boundsSrc = () => null, edgeSaidAt = 0;
export function setBoundsHook(fn) { boundsSrc = typeof fn === 'function' ? fn : () => null; }
export function worldBounds() { const B = boundsSrc(); const ok = (a) => Array.isArray(a) && a.length === 3 && a.every(Number.isFinite);
  return B && ok(B.min) && ok(B.max) ? B : null; }
export function clampToBounds(x, z, pad = 0.25) { const B = worldBounds(); if (!B) return [x, z];
  return [Math.min(B.max[0] - pad, Math.max(B.min[0] + pad, x)), Math.min(B.max[2] - pad, Math.max(B.min[2] + pad, z))]; }
function keepInBounds() { const [x, z] = clampToBounds(myState.pos.x, myState.pos.z);
  if (x === myState.pos.x && z === myState.pos.z) return; myState.pos.x = x; myState.pos.z = z;
  const now = performance.now(); if (now - edgeSaidAt > 4000) { edgeSaidAt = now; flashHint("that's the edge of this world", 2500); } }
let autoWalk = null; const _autoV = new THREE.Vector3();
/** Walk my body toward (x, z) as if the keys were held, until `until()` is true (or I'm there). Resolves 'arrived',
 *  'cancelled' (a move key, build mode), 'blocked' (no progress for 0.9 s) or 'timeout'. One walk at a time. */
export function walkTo(x, z, { until = null, ms = 12000 } = {}) {
  endAutoWalk('cancelled'); [x, z] = clampToBounds(x, z);
  return new Promise((done) => { const now = performance.now(); autoWalk = { x, z, until, ms, t0: now, best: Infinity, bestAt: now, done, run: Math.hypot(x - myState.pos.x, z - myState.pos.z) > 3.5 }; });
}
function endAutoWalk(why) { const a = autoWalk; if (!a) return; autoWalk = null; a.done(why); }
export const isAutoWalking = () => !!autoWalk;
const freeCam = { on: false, focus: new THREE.Vector3(), dist: 6, yaw: 0, pitch: 0.32, saved: false };
export const isFreeCam = () => freeCam.on && buildingNow();
export const freeCamState = () => ({ on: freeCam.on, focus: freeCam.focus.toArray(), dist: freeCam.dist });
export function setFreeCam(on) {
  on = !!on && buildingNow();
  if (on === freeCam.on) return on;
  if (on) { freeCam.focus.set(myState.pos.x, myState.pos.y + deskEyeY(), myState.pos.z).add(editPan); editPan.set(0, 0, 0); }
  else { editPan.set(0, 0, 0); camDist = Math.min(camDist, PLAY_DIST); freeCam.saved = false; }
  freeCam.on = on;
  bus.emit('edit-freecam', on);
  return on;
}
const _panR = new THREE.Vector3(), _panU = new THREE.Vector3(), _flyF = new THREE.Vector3();
export const mouse = new THREE.Vector2();
export let firstPerson = false;
export let photoMode = false;

let pointerClaimed = () => false;
export function setPointerClaim(fn) { pointerClaimed = fn; }

addEventListener('keydown', (e) => {
  if (inputBlocked()) return;
  noteInput('keyboard');
  if (commandIs(e, 'panel:chat')) { if (focusedControl()) return; chat.open(); e.preventDefault(); return; }   // …it presses a control reached by keyboard
  bus.emit('key', e);   // keys: toolKeys
  // Escape is cancel only if nobody consumed it: a pop/menu/overlay closer declines default on document (before this
  // window listener), build's chain on the 'key' emit just above (Godot's _unhandled_input; Unity's used events).
  if (commandIs(e, 'cancel') && !e.repeat && !e.ctrlKey && !e.altKey && !e.metaKey   // keys: none — bare Escape
      && !e.defaultPrevented) requestAction('cancel');
});
bus.on('input-clear', () => { dragging = false; });
addEventListener('blur', () => { dragging = false; });
let padHintShown = false;
bus.on('input-device', kind => {
  if (kind !== 'gamepad' || padHintShown) return;
  padHintShown = true;
  flashHint(`controller — left stick move · right stick look · ${PAD_LABELS.jump} jump · ${PAD_LABELS.use} use · ${PAD_LABELS.cancel} cancel · ${PAD_LABELS.run} run`, 6000);
});
bus.on('input-action', action => {
  if (action !== 'cancel') return;
  if (document.pointerLockElement === canvas) document.exitPointerLock();
  if (photoMode) { togglePhotoMode(); return; }
  posture = null; myState.seat = null;
  bus.emit('cancel-stand');
});

export function updateInput(dt) {
  const pad = pollInput();
  if (pad.lookX || pad.lookY) look(pad.lookX * Math.min(dt, 0.1) * 2.4, pad.lookY * Math.min(dt, 0.1) * 1.9);
}
function look(yaw, pitch) {
  if (inputBlocked()) return;
  camYaw -= yaw;
  camPitch = THREE.MathUtils.clamp(camPitch + pitch, buildingNow() ? -1.45 : -0.9, buildingNow() ? 1.45 : 1.2);   // the editor's camera looks further up and down
}

bus.on('key', (e) => {
  // every binding here is a toggle, so autorepeat is not a press (a held F would take off and land at the OS repeat
  // rate). Guarded here, not on the emit: build.js nudges on held keys.
  if (e.repeat) return;
  if (buildingNow?.()) return;
  if (e.ctrlKey || e.metaKey) return;   // keys: none — the walk's keys, outside build mode (a chord is the browser's)
  if (commandIs(e, 'body:use') && !e.altKey && !CONFIG.spectate && !photoMode && !myState.seat && myState.locomotion?.mode !== 'pilot') {   // keys: none — outside build mode
    if (climbing()) { cancelClimb(); e.worldHandled = true; }
    else if (startClimb(myState.pos)) { e.worldHandled = true; flashHint(`climbing — ${keyLabel('body:use')} to let go`); }
  }
  if (workspaceNow?.()) return;
  BODY_KEYS.find((k) => commandIs(e, k.id))?.run();
});

const BODY_KEYS = [
  { id: 'body:sit', title: 'sit / stand', icon: 'armchair', keywords: ['seat', 'chair', 'posture'], run: () => toggleSit() },
  { id: 'body:fly', title: 'fly', keywords: ['flight', 'wings', 'land'], run: () => { const m = toggleFlight(); if (m) flashHint?.(m); } },
  { id: 'body:lie', title: 'lie down', icon: 'bed', keywords: ['posture', 'rest', 'sleep'], run: () => { posture = posture === 'lie' ? null : 'lie'; myState.seat = null; } },
  { id: 'body:fold', title: 'fold wings', keywords: ['wings', 'unfold'], run: () => { const m = toggleFold(meRef()); if (m) flashHint?.(m); } },
];
for (const a of BODY_KEYS) registerAction({ ...a, key: keyLabel(a.id), group: 'body' });

let occupyHook = () => false;
export function setOccupyHook(fn) { occupyHook = fn; }

function faceNearbyOnSit() {
  const inXR = xrPresenting();
  const curYaw = inXR && xrYawHook ? xrYawHook() : myState.yaw;
  const nearYaw = yawTowardNearest([myState.pos.x, myState.pos.y, myState.pos.z], liveOccupiedHook(), curYaw, { keepIfFacing: true });
  if (nearYaw !== null && nearYaw !== curYaw) {
    myState.yaw = nearYaw;
    if (inXR) xrSnapYawHook?.(nearYaw);
    else if (firstPerson) setCamYaw(nearYaw + Math.PI);
  }
}

function toggleSit() {
  if (occupyHook()) return;
  if (posture === 'sit') { posture = null; myState.seat = null; return; }
  const seat = findSeat(myState.pos, undefined, (e) => !!outOfMyView(e.obj), occupiedHook());
  if (seat) {
    myState.pos.set(seat.x, seat.y, seat.z);
    myState.yaw = seat.yaw;
    myState.seat = { id: seat.id, chair: true };
    landMe();
    flashHint(html`seated — <kbd>${keyLabel('body:sit')}</kbd> to stand`);
  } else {
    myState.seat = null;
    stepBesideIfCrowded();
    faceNearbyOnSit();
  }
  posture = 'sit';
}

canvas.addEventListener('mousedown', (e) => {
  if (pointerClaimed() || inputBlocked()) return;
  noteInput('keyboard');
  if (buildingNow()) {
    if (e.button === 1) { e.preventDefault(); dragging = true; dragMode = 'pan'; }
    else if (e.altKey) { e.preventDefault(); dragging = true; dragMode = e.button === 2 ? 'dolly' : 'orbit'; }   // keys: editCamera
    else if (e.button === 2) { dragging = true; dragMode = 'orbit'; }
    if (dragging) dragBtn = e.button;
    return;
  }
  if (e.button === 2 || e.button === 0) { dragging = true; dragBtn = e.button; dragMode = 'orbit'; }
});
bus.on('edit-bare-press', () => { dragging = true; dragBtn = 0; dragMode = 'orbit'; });
addEventListener('keyup', (e) => { if (e.key === 'Alt' && buildingNow()) e.preventDefault(); });   // keys: editCamera — a bare Alt release would focus the browser's menu bar mid-edit
canvas.addEventListener('auxclick', (e) => { if (e.button === 1) e.preventDefault(); });   // no autoscroll / paste on a middle press
let buildingNow = () => false, workspaceNow = () => false;
export function setBuildingProbe(fn, ws = fn) { buildingNow = fn; workspaceNow = ws; }
addEventListener('mouseup', () => { dragging = false; });
// ---- mouselook --------------------------------------------------------------
// The canvas captures the pointer, looking is free, Esc hands the cursor back; drag-orbit stays as the fallback and
// the edit-mode behaviour. While locked `mouse` pins to (0,0): hover and picking read the screen centre. M toggles
// (browsers refuse to grant a lock from Esc); clicking the world never enters mouselook.
let locked = false, lockHinted = false;
let mouseCamBlend = 0;
const avatarWidthCache = createWidthCache();
const _avatarBox = new THREE.Box3();

/** Exit Mouse cam pointer lock cleanly without triggering F1 HUD-restore. */
export function releaseMouseCam() {
  if (document.pointerLockElement !== canvas) return false;
  Win.noteOwnPointerLockExit?.();
  document.exitPointerLock?.();
  return true;
}

export const mouseCamState = () => ({ locked, blend: mouseCamBlend, halfWidth: avatarWidthCache.halfWidth });

document.addEventListener('pointerlockchange', () => {
  locked = document.pointerLockElement === canvas;
  if (locked) {
    mouse.set(0, 0);
    if (!lockHinted) { flashHint(html`mouselook — <kbd>${keyLabel('view:mouselook')}</kbd> toggles · <kbd>${FIXED_KEYS.esc}</kbd> frees the cursor`); lockHinted = true; }   // Esc: the browser's own pointer-lock exit, not a binding
  }
});
bus.on('build-mode', (on, m) => {
  if ((on || m) && locked) { Win.noteOwnPointerLockExit?.(); document.exitPointerLock(); }
  if (!on) {
    if (freeCam.on) { Object.assign(freeCam, { dist: camDist, yaw: camYaw, pitch: camPitch, saved: true }); bus.emit('edit-freecam', false); }
    editPan.set(0, 0, 0); camDist = Math.min(camDist, PLAY_DIST); camPitch = THREE.MathUtils.clamp(camPitch, -0.9, 1.2);
  } else if (freeCam.on && freeCam.saved) { camDist = freeCam.dist; camYaw = freeCam.yaw; camPitch = freeCam.pitch; freeCam.saved = false; bus.emit('edit-freecam', true); }
});
/** Frame a point (F on a selection): the orbit centres on it, far enough back to see `radius` of it. Build mode only. */
export function frameOn(point, radius = 1) {
  if (!buildingNow()) return false;
  if (freeCam.on) freeCam.focus.copy(point); else
  editPan.set(point.x - myState.pos.x, point.y - (myState.pos.y + deskEyeY()), point.z - myState.pos.z);
  camDist = THREE.MathUtils.clamp(radius * 2.6 + 1, 1.5, EDIT_DIST);
  return true;
}

addEventListener('keydown', (e) => {
  if (!commandIs(e, 'view:mouselook') || e.repeat) return;
  if (e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return;   // keys: none — bare M, outside build mode (modified presses are the browser's)
  if (buildingNow() || inputBlocked()) return;
  if (locked) { Win.noteOwnPointerLockExit?.(); document.exitPointerLock(); }
  else relock();
});

// Chrome wants requestPointerLock from a focused target, and an Esc unlock leaves the canvas unfocused: focus first
function relock() {
  if (document.pointerLockElement === canvas) return;
  try { canvas.focus?.({ preventScroll: true }); } catch { }
  const p = canvas.requestPointerLock();
  p?.catch?.(() => flashHint(html`press <kbd>${keyLabel('view:mouselook')}</kbd> again to look`));
}

addEventListener('mousemove', (e) => {
  if (dragging && dragMode === 'pan') {
    camera.matrixWorld.extractBasis(_panR, _panU, _dir);
    const k = Math.max(camDist, 1) * 0.0016;
    (freeCam.on ? freeCam.focus : editPan).addScaledVector(_panR, -e.movementX * k).addScaledVector(_panU, e.movementY * k);
  } else if (dragging && dragMode === 'dolly') {
    camDist = THREE.MathUtils.clamp(camDist * Math.exp((e.movementY - e.movementX) * 0.006), 0.8, EDIT_DIST);
  } else if (locked || dragging) {
    if (e.movementX || e.movementY) noteInput('keyboard');
    look(e.movementX * 0.005, e.movementY * 0.004);
  }
  if (!locked) mouse.set((e.clientX / innerWidth) * 2 - 1, -(e.clientY / innerHeight) * 2 + 1);
});
canvas.addEventListener('contextmenu', (e) => e.preventDefault());
canvas.addEventListener('wheel', (e) => {
  if (inputBlocked()) return;
  e.preventDefault();
  camDist = buildingNow() ? THREE.MathUtils.clamp(camDist * Math.exp(e.deltaY * 0.0012), 0.8, EDIT_DIST) : THREE.MathUtils.clamp(camDist + e.deltaY * 0.004, 0.0, PLAY_DIST);
  const wasFP = firstPerson;
  firstPerson = wasFP ? camDist < 0.7 : camDist < 0.4;
  if (firstPerson !== wasFP) flashHint(firstPerson ? 'first person' : 'third person');
}, { passive: false });

export function enableTouch() {
  document.body.classList.add('touch');
  const stick = document.getElementById('stick');
  const nub = stick.querySelector('.nub');
  let stickId = null, cx = 0, cy = 0;
  const R = 46;
  stick.addEventListener('pointerdown', (e) => {
    if (inputBlocked()) return;
    noteInput('touch');
    stickId = e.pointerId;
    const r = stick.getBoundingClientRect();
    cx = r.left + r.width / 2; cy = r.top + r.height / 2;
    stick.setPointerCapture(e.pointerId);
  });
  stick.addEventListener('pointermove', (e) => {
    if (inputBlocked()) return;
    if (e.pointerId !== stickId) return;
    let dx = e.clientX - cx, dy = e.clientY - cy;
    const d = Math.hypot(dx, dy);
    if (d > R) { dx *= R / d; dy *= R / d; }
    nub.style.transform = `translate(${dx}px, ${dy}px)`;
    touchState.moveX = dx / R; touchState.moveZ = dy / R;
  });
  const end = (e) => {
    if (e.pointerId !== stickId) return;
    stickId = null; touchState.moveX = touchState.moveZ = 0;
    nub.style.transform = '';
  };
  stick.addEventListener('pointerup', end);
  stick.addEventListener('pointercancel', end);
  stick.addEventListener('lostpointercapture', end);
  bus.on('input-clear', () => { stickId = null; nub.style.transform = ''; });

  canvas.addEventListener('pointerdown', (e) => {
    if (inputBlocked()) return;
    if (e.pointerType !== 'touch' || touchState.lookId !== null) return;
    noteInput('touch');
    touchState.lookId = e.pointerId;
    touchState.lastX = e.clientX; touchState.lastY = e.clientY;
  });
  canvas.addEventListener('pointermove', (e) => {
    if (e.pointerId !== touchState.lookId) return;
    look((e.clientX - touchState.lastX) * 0.006, (e.clientY - touchState.lastY) * 0.005);
    touchState.lastX = e.clientX; touchState.lastY = e.clientY;
  });
  const lookEnd = (e) => { if (e.pointerId === touchState.lookId) touchState.lookId = null; };
  canvas.addEventListener('pointerup', lookEnd);
  canvas.addEventListener('pointercancel', lookEnd);

  const btns = document.getElementById('touchbtns');
  for (const action of ['rise', 'dive']) {   // ⤒ is jump and rise, as Space is
    const label = TOUCH_LABELS[action];
    const b = document.createElement('button');
    b.className = 'panel';
    b.textContent = label;
    b.addEventListener('pointerdown', e => {
      if (inputBlocked()) return;
      noteInput('touch'); b.setPointerCapture(e.pointerId); touchState[action] = true;
    });
    for (const end of ['pointercancel', 'lostpointercapture', 'pointerup']) b.addEventListener(end, () => { touchState[action] = false; });
    btns.appendChild(b);
  }
}
if (matchMedia('(pointer: coarse)').matches) enableTouch();

const _dir = new THREE.Vector3();
const _moveScratch = {};
const _wp = new THREE.Vector3();
const _eye = new THREE.Vector3();
const _facing = new THREE.Vector3();
const UP = new THREE.Vector3(0, 1, 0);

let lastClimbHint = null;
const _swimProbe = new THREE.Vector3(), _swimOld = new THREE.Vector3();
const _swimQ = new THREE.Quaternion(), _swimTilt = new THREE.Quaternion();
/** Keep a swimming body inside the world: @world.bounds, as walking (clampToBounds); no bounds, no edge (componentspec bounds). */
export function constrainMovement(pos) {
  const [x, z] = clampToBounds(pos.x, pos.z); pos.x = x; pos.z = z;
}
let levelDiving = false;
const levelHere = () => { const wl = flight ? null : waterLevel(); return wl == null ? null : levelAt(myState.pos, wl); };
let swimHinted = false;
/** The swim hint for the device in use: each part drops out where that device has no binding (the pad has no dive). */
export function swimHintText() {
  const part = (id, what, o) => { const k = deviceLabel(id, o); return k ? `, ${k} ${what}` : ''; };
  return `swimming — ${deviceLabel('move')} where you look (look down to dive)${part('rise', 'rise')}${part('dive', 'sink', { all: true })}${part('run', 'faster')}`;
}
const swimHint = () => { if (swimHinted) return; swimHinted = true; flashHint(swimHintText(), 6000); };
const headingDown = (fwd) => fwd * Math.sin(xrIntent.active ? xrIntent.pitchDown : camPitch - .32) > .3;
function levelDiveWater(me, fwd, act) {
  const wl = levelHere();
  const w = wl == null ? null : waterAt(myState.pos.x, myState.pos.z);
  if (!w) { levelDiving = false; return null; }
  const stature = deskEyeY(me?.userScale) / deskEyeY(1);
  if (!levelDiving) {
    const wantDive = act.dive || headingDown(fwd);
    if (!wantDive || !(w.depth > MOVER.swim.deep * floatDepth(MOVER.body.height * stature))) return null;
    const top = wl + surfaceOffset(w, myState.pos.x, myState.pos.z, waveTime());
    if (!(myState.pos.y < top - 0.5 * floatDepth(MOVER.body.height * stature))) return null;
    levelDiving = true; vel[1] = Math.min(vel[1], -0.6);
  }
  return { level: true, top: wl + surfaceOffset(w, myState.pos.x, myState.pos.z, waveTime()), waves: [],
    speed: MOVER.swim.speed * MOVER.swim.dive * (me?.userScale ?? 1) };
}
export const isLevelDiving = () => levelDiving;
function updateSwimming(dt, me, fwd, strafe, act) {
  _swimProbe.copy(myState.pos); _swimProbe.y += .7;
  const water = volumeAt(_swimProbe) ?? levelDiveWater(me, fwd, act);
  if (!water || myState.seat) { levelDiving=false;return false; }
  _swimProbe.copy(myState.pos);
  const floor = resolveColliders(_swimProbe,heightAt);
  const xr=xrIntent.active;
  const rise=act.rise, dive=act.dive;
  const stature=deskEyeY(me?.userScale)/deskEyeY(1);
  if(floor >= waveHeight(water,myState.pos.x,myState.pos.z,waterTime())-floatDepth(MOVER.body.height*stature) && !rise) { levelDiving=false; return false; }
  releaseFlight();
  releaseHeightHold();
  swimHint();
  mantle=null;posture=null;grounded=false;airborneFor=0;
  _dir.set(strafe,0,-fwd).applyAxisAngle(UP,camYaw);
  _dir.y = Number(rise)-Number(dive)-fwd*Math.sin(xr?xrIntent.pitchDown:camPitch-.32);
  const lookDive=!rise&&headingDown(fwd);
  const input={direction:_dir.toArray(),rise,dive:dive||lookDive,fast:act.run,stature,factor:speedAt(myState.pos,'swim')};
  let mode='swim';const steps=Math.max(1,Math.ceil(dt/(1/60)));
  for(let i=0;i<steps;i++){
    _swimOld.copy(myState.pos);
    const next=swimStep(myState.pos.toArray(),vel,input,water,dt/steps,waterTime());
    myState.pos.fromArray(next.pos);vel=next.velocity;mode=next.mode;
    _dir.copy(myState.pos).sub(_swimOld);const distance=_dir.length();
    if(distance>.00001){_dir.divideScalar(distance);
      for(const h of [.3*stature,1.1*stature]){
        _swimProbe.copy(_swimOld);_swimProbe.y+=h;
        const hit=raySegment(_swimProbe,_dir,distance+.3);
        if(hit!==null){myState.pos.copy(_swimOld).addScaledVector(_dir,Math.max(0,hit-.3));vel=[0,0,0];break;}
      }
    }
    const bottom=resolveColliders(myState.pos,heightAt);
    if(myState.pos.y<bottom){myState.pos.y=bottom;vel[1]=Math.max(0,vel[1]);}
    constrainMovement(myState.pos);
  }
  if(water.level&&mode==='surface'&&!input.dive){levelDiving=false;}
  const horizontal=Math.hypot(vel[0],vel[2]);
  if(horizontal>.05)myState.yaw+=angleDelta(myState.yaw,Math.atan2(vel[0],vel[2]))*Math.min(1,dt*8);
  myState.speed=Math.hypot(...vel);myState.clip='idle';
  myState.locomotion={mode,medium:'water',body:'diver'};me.locomotion=myState.locomotion;
  _swimQ.setFromAxisAngle(UP,myState.yaw);
  _swimTilt.setFromAxisAngle(new THREE.Vector3(1,0,0),mode==='surface'?0:Math.min(1.1,horizontal*.4));
  _swimQ.multiply(_swimTilt);myState.q=_swimQ.toArray();
  me.root.position.copy(myState.pos);me.root.quaternion.copy(_swimQ);me.setClip('idle',0);
  myState.pitch=THREE.MathUtils.clamp(camPitch-.32,-.45,.55);me.pitch=firstPerson?0:myState.pitch;
  swimNow=true;updateFollowCamera(dt,me);return true;
}

export function updateMe(dt, me) {
  if (!me) return;
  if (photoMode) { updatePhotoCamera(dt); bumpTick(null, dt); return; }

  const act = readActions(_moveScratch);
  let fwd = -act.moveZ, strafe = act.moveX;

  // a NaN in the accumulators (a VR stick axis on wake) would black out the view for the session: nothing below clears it
  if (!Number.isFinite(myState.speed)) myState.speed = 0;
  if (!Number.isFinite(camYaw)) camYaw = 0;
  if (!vel.every(Number.isFinite)) vel = [0, 0, 0];
  if (!(Number.isFinite(myState.pos.x) && Number.isFinite(myState.pos.y) && Number.isFinite(myState.pos.z))) myState.pos.copy(_lastFinitePos); else _lastFinitePos.copy(myState.pos);
  movedAt = -Infinity;
  const climb = stepOnClimb(dt);
  myState.climb = climbPresence() ?? undefined;
  if (climb) {
    releaseHeightHold();
    // the route's own motion, and stepping across onto it is no part of that
    const up = _dir.copy(climb.pos).sub(myState.pos).divideScalar(dt || 1).clampLength(0, climb.speed).toArray();
    handBack({ v: up }); posture = null; myState.seat = null; swimNow = false;
    myState.pos.copy(climb.pos); myState.yaw = climb.yaw; myState.speed = climb.speed;
    myState.clip = 'climb'; myState.locomotion = { mode: 'climb', medium: 'air', body: 'diver' }; myState.q = undefined;
    me.locomotion = null; me.root.position.copy(myState.pos); me.root.rotation.set(0, myState.yaw, 0); me.setClip('climb', climb.speed);
    updateFollowCamera(dt, me); return;
  }
  { const fold = worldFold(); if (fold && belowWorld(fold, myState.pos.toArray(), { riding: !!myState.seat || mountedHook() })) respawnMe(fold, FELL); }
  { const near = nearbyClimb(myState.pos), hint = near ? `${near.host}/${near.dir}` : null;
    if (hint && hint !== lastClimbHint) flashHint(`${keyLabel('body:use')} — ${near.dir < 0 ? 'climb down' : 'climb up'} ${near.name}`);
    lastClimbHint = hint; }
  if (autoWalk) {
    const a = autoWalk, now = performance.now();
    if (Math.abs(fwd) > 0.08 || Math.abs(strafe) > 0.08 || buildingNow()) endAutoWalk('cancelled');
    else {
      const cap = colliderFor(me.userScale);
      const ok = (p, q) => {
        const dist = Math.hypot(q.x - p.x, q.z - p.z), steps = Math.max(1, Math.ceil(dist / 0.2));
        let y = p.y;
        for (let i = 1; i <= steps; i++) {
          const t = i / steps, x = p.x + (q.x - p.x) * t, z = p.z + (q.z - p.z) * t;
          _besideProbe.set(x, y, z);
          const g = resolveColliders(_besideProbe, heightAt, cap.r, cap.tall, false);
          if (Math.hypot(_besideProbe.x - x, _besideProbe.z - z) >= 0.05) return null;
          if (Number.isFinite(g)) { if (Math.abs(g - y) > stepFor(me.userScale)) return null; y = g; }
        }
        return { x: q.x, y, z: q.z };
      };
      const step = autoWalkStep(a, [myState.pos.x, myState.pos.y, myState.pos.z], occupiedHook(), now, ok);
      if (step.done) endAutoWalk(step.done);
      else { _autoV.set(step.dir[0], 0, step.dir[1]).applyAxisAngle(UP, -camYaw); strafe = _autoV.x; fwd = -_autoV.z; }
    }
  }
  if (isFreeCam()) {
    if (Math.abs(fwd) > 0.08 || Math.abs(strafe) > 0.08) {
      camera.matrixWorld.extractBasis(_panR, _panU, _flyF);
      const sp = Math.max(camDist, 3) * 1.1 * (act.run ? 3 : 1) * dt;
      freeCam.focus.addScaledVector(_flyF, -fwd * sp).addScaledVector(_panR, strafe * sp);
    }
    fwd = 0; strafe = 0;
  }
  if (updateSwimming(dt, me, fwd, strafe, act)) return;
  myState.q = undefined;
  myState.locomotion = undefined;
  me.locomotion = null;
  me.root.rotation.set(0, myState.yaw, 0);
  const moving = isMoving({ moveX: strafe, moveZ: -fwd });
  wantMove = moving;
  if (moving && buildingNow() && (editPan.lengthSq() > 0 || camDist > PLAY_DIST)) {
    const k = Math.exp(-dt / 0.12);
    editPan.multiplyScalar(k); if (editPan.lengthSq() < 1e-4) editPan.set(0, 0, 0);
    if (camDist > PLAY_DIST) camDist = Math.max(PLAY_DIST, PLAY_DIST + (camDist - PLAY_DIST) * k - 0.01);
  }
  const running = act.run || !!autoWalk?.run;
  const creeping = act.creep;
  const mag = Math.min(1, Math.hypot(fwd, strafe));
  const fast = xrIntent.active ? mag > 0.5 : running;
  const full = walkSpeed({ run: fast, creep: creeping, scale: me.userScale });
  const target = moving ? (xrIntent.active ? stickSpeed(mag, me.userScale) : full * mag) : 0;
  myState.speed = easeSpeed(myState.speed, target, dt);
  if (speedCap && performance.now() < speedCap.until) myState.speed = Math.min(myState.speed, speedCap.v); else speedCap = null;
  const wl = levelHere();
  const wadeH = wl == null ? 0 : me.bodyHeight?.() ?? colliderFor(me.userScale).tall;

  if (firstPerson && !moving && !myState.seat && !isFreeCam()) { myState.yaw += angleDelta(myState.yaw, camYaw + Math.PI) * Math.min(1, 12 * dt); myState.yaw = Math.atan2(Math.sin(myState.yaw), Math.cos(myState.yaw)); }
  const x0 = myState.pos.x, z0 = myState.pos.z;
  // off the ground the legs make nothing (a step down is still the ground to a walk); on it they do, up to a run
  const falling = !mantle && !flight && (moving ? supportNow() === 'none' : !grounded), flat = [vel[0], vel[2]];
  const topNow = walkSpeed({ run: true, scale: me.userScale }) * volumeFactor(speedAt(myState.pos, 'walk'));
  const top = Math.max(topNow, lastTop), carried = !falling && isCarried(flat, top);
  lastTop = !falling && !carried && !flight ? topNow : 0;
  if (moving) {
    _dir.set(strafe, 0, -fwd).normalize().applyAxisAngle(UP, camYaw);
    const targetYaw = Math.atan2(_dir.x, _dir.z);
    myState.yaw += angleDelta(myState.yaw, targetYaw) * Math.min(1, 12 * dt); myState.yaw = Math.atan2(Math.sin(myState.yaw), Math.cos(myState.yaw));
  }
  myState.wish = moving ? [_dir.x * target, 0, _dir.z * target] : [0, 0, 0];
  if (moving && !falling && !carried) {
    const wcap = wl == null ? null : colliderFor(me.userScale);
    const groundHere = wl == null ? Infinity : groundUnder(myState.pos, wcap);
    const stride = stepWalk({ pos: [myState.pos.x, myState.pos.y, myState.pos.z], dir: [_dir.x, _dir.z], dt, run: fast, creep: creeping, scale: me.userScale, gain: myState.speed / full, height: wadeH || undefined },
      wl == null ? { speedAt } : { speedAt, floorAt: (x, z, y) => { const g = groundUnder(_wp.set(x, y, z), wcap); return g < wl || groundHere < wl ? g : NaN; }, waterAt: () => wl });
    myState.pos.x = stride.pos[0]; myState.pos.z = stride.pos[2];
    keepInBounds();
  }
  let made = dt > 0 ? [(myState.pos.x - x0) / dt, (myState.pos.z - z0) / dt] : flat;
  if (falling || carried || FEEL.stop < Infinity) {
    made = falling ? airVel(flat, [myState.wish[0], myState.wish[2]], { dt, steer: FEEL.steer }) : groundVel(flat, made, { top, dt, brake: FEEL.brake, stop: FEEL.stop });
    myState.pos.x = x0 + made[0] * dt; myState.pos.z = z0 + made[1] * dt;
    keepInBounds();
  }

  const cap = colliderFor(me.userScale);
  const ground = resolveColliders(myState.pos, heightAt, cap.r, cap.tall, true);
  [vel[0], vel[2]] = velAfter(made, [myState.pos.x - x0, myState.pos.z - z0], dt);
  const wst = wl != null ? waterStance(wl, ground, wadeH) : null;
  const support = wst ? wst.y : ground;
  const swimming = !!wst?.swimming;
  swimNow = swimming;
  const blockedTop = lastBlockedTop();
  bumpTick(lastContacts(), dt);
  if (flight) {
    if (flight.phase === 'GROUND') {
      flashHint?.('flight did not start — released');
      landMe();
    }
  }
  if (flight && flight.phase !== 'RAGDOLL') {
    const still = resolveFlight(flightProv, { identity: 'me' });
    if (!still.enabled) {
      flashHint?.(`flight withdrawn — ${still.reason}`, 6000);
      flight = flightDown(flight, { eventId: 'capability-revoked' });
    }
  }
  let fell = false;   // down too fast to run out: over I go, once this frame is done
  if (flight) {
    const input = pilotInput(act, flight, dt);
    releaseHeightHold();
    flight = flightStep(flightCfg, flight, dt, { groundY: flightGround, input, box: worldBounds() });
    const [fx, fz] = clampToBounds(flight.pos.x, flight.pos.z);
    if (fx !== flight.pos.x || fz !== flight.pos.z) flight = { ...flight, pos: { ...flight.pos, x: fx, z: fz } };
    myState.pos.set(flight.pos.x, flight.pos.y, flight.pos.z);
    vel = [flight.vel.x, flight.vel.y, flight.vel.z];
    myState.yaw = Math.PI / 2 - flight.yaw;
    myState.speed = Math.hypot(flight.vel.x, flight.vel.z);
    myState.clip = flight.wings === 'LIMP' ? 'ragdoll'
      : (input.flap ? 'fly' : 'soar');
    const boost = flightCfg.pilot?.launchBoost ?? 9.0;
    const fromLaunch = Math.min(1, Math.max(0, flight.launchNow ?? 0) / (boost * 0.55));
    me.wingEffort = input.flap ? 1 : fromLaunch;
    if (flight.phase === 'LANDED' || flight.phase === 'GROUND' || flight.phase === 'RAGDOLL') {
      const endedAt = +flight.t.toFixed(2);
      lastFlightEnd = { phase: flight.phase, y: +flight.pos.y.toFixed(2),
                        ground: +flightGround(flight.pos.x, flight.pos.z).toFixed(2),
                        t: endedAt };
      if (endedAt < 1.5) {
        flashHint?.(`flight ended after ${endedAt}s — landed at y=${lastFlightEnd.y}, ` +
                    `ground ${lastFlightEnd.ground}`, 6000);
      }
      handBack({ resting: true }); fell = tooFast();
      myState.clip = 'idle'; myState.speed = 0;
      me.wingEffort = 0;
    }
    me.setClip(myState.clip, myState.speed);
    me.root.position.copy(myState.pos);
    me.root.rotation.y = myState.yaw;
    me.pitch = firstPerson ? 0 : THREE.MathUtils.clamp(camPitch - 0.32, -0.45, 0.55);
    updateFollowCamera(dt, me);
    if (fell) stumble();
    return;
  }
  if (me.wingEffort) me.wingEffort = 0;
  if (mantle) {
    mantle.t += dt / 0.55;
    const k = Math.min(1, mantle.t), e = k * k * (3 - 2 * k);
    myState.pos.lerpVectors(mantle.from, mantle.to, e);
    vel = [0, 0, 0];
    if (k >= 1) landMe();
  } else {
    // (a second jump in the air would be counted here, beside the grace)
    if ((grounded || (!jumped && airborneFor > 0 && airborneFor <= MOVER.jump.coyote)) && !swimming && act.jump) {
      posture = null; myState.seat = null;
      const reach = blockedTop !== null ? blockedTop - myState.pos.y : 0;
      if (blockedTop !== null && canMantle(reach, me.userScale)) {
        _facing.set(Math.sin(myState.yaw), 0, Math.cos(myState.yaw));
        const to = myState.pos.clone().addScaledVector(_facing, mantleStep(me.userScale));
        to.y = blockedTop;
        mantle = { from: myState.pos.clone(), to, t: 0 };
        grounded = false;
      } else { vel[1] = MOVER.jump.speed; grounded = false; jumped = true; }
    }
    if (!mantle) {
      const holdY = heldFloor(myState.pos);
      const nowMs = performance.now();
      const afloat = _float.on && nowMs - _float.at <= 250;
      if (swimming && (afloat || myState.pos.y <= support + 0.3)) {
        releaseHeightHold();
        if (!afloat) { _float.on = true; _float.y = myState.pos.y; swimHint(); }
        _float.at = nowMs;
        const t = waveTime();
        const surf = footprintSurface((x, z) => wl + surfaceOffset(waterAt(x, z), x, z, t), myState.pos.x, myState.pos.z);
        const s = floatStep({ y: _float.y, vy: vel[1] }, surf, wadeH, dt, ground);
        myState.pos.y = _float.y = s.y; vel[1] = s.vy; grounded = true;
      } else {
        const effSupport = holdY != null ? Math.max(support, holdY) : support;
        const effFloor = holdY != null ? Math.max(swimming ? ground : support, holdY) : (swimming ? ground : support);
        const walked = Math.hypot(myState.pos.x - x0, myState.pos.z - z0);
        const s = groundStep({ y: myState.pos.y, vy: vel[1], grounded }, effSupport, dt, walked, { floor: effFloor });
        fell = !grounded && s.grounded && tooFast();
        myState.pos.y = s.y; vel[1] = s.vy; grounded = s.grounded;
      }
      if (!swimming) _float.on = false;
    }
  }
  airborneFor = grounded || mantle ? 0 : airborneFor + dt;
  if (grounded || mantle) jumped = false;
  if (myState.speed >= 0.05) {
    posture = null; myState.seat = null;
    if (myState.pose) myState.pose = null;
  }

  floorGap = myState.pos.y - support;
  if (swimming || !keepsPosture(supportNow())) { posture = null; myState.seat = null; }
  const sel = selectClip({ mantle, jumped, airborneFor, wantMove, speed: myState.speed, scale: me.userScale, posture, seat: myState.seat });
  myState.clip = swimming && grounded ? (wantMove || myState.speed > 0.15 ? 'swim' : 'tread') : sel.clip;

  me.setClip(myState.clip, myState.speed, sel.opts);
  me.root.position.copy(myState.pos);
  me.root.rotation.y = myState.yaw;
  myState.pitch = THREE.MathUtils.clamp(camPitch - 0.32, -0.45, 0.55);
  me.pitch = firstPerson ? 0 : myState.pitch;

  updateFollowCamera(dt, me);
  if (fell) stumble();
}

const STANDING_CLIPS = new Set(['idle', 'walk', 'run', 'jump', 'climb']);
const _headWp = new THREE.Vector3(), eyeEase = makeEyeEase();
const _rootQ = new THREE.Quaternion();
let eyeRest = makeEyeRest();
/** The point first person looks from while I sit, lie or hold a pose (world), or null: a tilted seat turns the view about it. */
export const restingHead = () => (eyeRest.at ? _headWp : null);

/** `carried`: what moves the body isn't its own feet (local-body.js: a ride, a limp body). `moving`: its head is on its way
 *  somewhere (getting on a seat or off it, falling limp). `pose`: which of its poses a seat holds me in. */
export function updateFollowCamera(dt, me, carried = false, { moving = false, pose = '' } = {}) {
  if (xrPresenting()) { resetEye(eyeEase); eyeRest = makeEyeRest(); return; }
  const headY = deskEyeY(me?.userScale);
  const focus = _eye.set(myState.pos.x, myState.pos.y + headY, myState.pos.z);
  const free = isFreeCam();
  if (firstPerson && me && (myState.pose || !(STANDING_CLIPS.has(myState.clip) || standingLoop(myState.clip)))) {   // a dance doesn't shake my view
    // the clip counts as another once it has loaded: until then a stand-in holds the body
    const key = [me, me.userScale, myState.clip, !!me.actions?.[myState.clip], myState.pose ?? null, pose];
    _rootQ.copy(me.root.quaternion);
    const at = restEye(eyeRest, key, () => me.headWorldPosition(_headWp)?.sub(me.root.position).applyQuaternion(_rootQ.clone().invert()).toArray(), dt,
      moving || (eyeRest.left > 0 && !!me.onceAnim));   // an anim still playing holds off the sit: its head isn't the seated one
    if (at) { _headWp.fromArray(at).applyQuaternion(_rootQ).add(me.root.position); focus.set(_headWp.x, _headWp.y + FP_EYE_LIFT, _headWp.z); }
  } else eyeRest = makeEyeRest();
  focus.fromArray(easeEye(eyeEase, focus.toArray(), dt, { speed: Math.max(myState.speed, Math.hypot(vel[0], vel[2])), vy: vel[1], carried: carried || !!flight || !!mantle }));
  if (free) focus.copy(freeCam.focus); else
  if (buildingNow() && !firstPerson) focus.add(editPan);

  if (firstPerson) {
    mouseCamBlend = stepMouseCamBlend(mouseCamBlend, false, dt);
    _facing.set(Math.sin(camYaw), 0, Math.cos(camYaw));
    camera.position.copy(focus).addScaledVector(_facing, 0.16);
    _dir.set(
      -Math.sin(camYaw) * Math.cos(camPitch - 0.32),
      -Math.sin(camPitch - 0.32),
      -Math.cos(camYaw) * Math.cos(camPitch - 0.32),
    ).normalize();
    camera.lookAt(
      camera.position.x + _dir.x, camera.position.y + _dir.y, camera.position.z + _dir.z);
    if (me) { me.vrm.scene.visible = false; me.firstPersonView = true; }
    return;
  }
  if (me) { me.vrm.scene.visible = true; me.firstPersonView = false; }

  const dirX = Math.sin(camYaw) * Math.cos(camPitch);
  const dirY = Math.sin(camPitch);
  const dirZ = Math.cos(camYaw) * Math.cos(camPitch);
  mouseCamBlend = stepMouseCamBlend(mouseCamBlend, locked && !buildingNow() && !photoMode && !free, dt);
  const halfWidth = measureAvatarHalfWidth(me, avatarWidthCache, _avatarBox);
  const { offset: shoulderOffset, lookFraction } = cameraShoulderFrame({ camDist, halfWidth, blend: mouseCamBlend });
  const shoulder = _shoulder.set(Math.cos(camYaw), 0, -Math.sin(camYaw)).multiplyScalar(shoulderOffset);
  const want = _camWant.set(dirX, dirY, dirZ).multiplyScalar(camDist).add(focus).add(shoulder);

  const farD = focus.distanceTo(want);
  _cdir.copy(want).sub(focus).normalize();
  const off = free || (buildingNow() && editPan.lengthSq() > 1e-6);
  const hitT = off ? null : raySegment(focus, _cdir, farD);
  const allowed = hitT !== null ? Math.min(farD, hitT - 0.22) : farD;
  if (allowed < farD) {
    want.copy(focus).addScaledVector(_cdir, Math.max(0.35, allowed));
  }
  if (!off) want.y = Math.max(want.y, heightAt(want.x, want.z) + 0.35);

  const lookScale = farD > 1e-4 ? (allowed / farD) * lookFraction : lookFraction;
  camera.position.lerp(want, 1 - Math.exp(-(allowed < farD ? 26 : 14) * dt));
  camera.lookAt(focus.x + shoulder.x * lookScale, focus.y - 0.1, focus.z + shoulder.z * lookScale);
}
const _shoulder = new THREE.Vector3();
const _camWant = new THREE.Vector3();
const _cdir = new THREE.Vector3();

const MOVE_TAU = 0.22;
const LOOK_TAU = 0.09;
const FOV_TAU = 0.16;
const LOOK_TAU_FINE = 0.5;
const FINE_MPS = 2.5;
const damp = (cur, target, tau, dt) => target + (cur - target) * Math.exp(-dt / tau);
function dampAngle(cur, target, tau, dt) {
  let d = (target - cur) % (Math.PI * 2);
  if (d > Math.PI) d -= Math.PI * 2;
  if (d < -Math.PI) d += Math.PI * 2;
  return cur + d * (1 - Math.exp(-dt / tau));
}

const photo = {
  pos: new THREE.Vector3(), vel: new THREE.Vector3(),
  yaw: 0, pitch: 0, fov: 55, speed: 6,
};
const _f = new THREE.Vector3(), _right = new THREE.Vector3(), _want = new THREE.Vector3(), _photoScratch = {};
export function togglePhotoMode() {
  photoMode = !photoMode;
  if (photoMode) {
    photo.pos.copy(camera.position);
    photo.yaw = camYaw; photo.pitch = camPitch;
    photo.vel.set(0, 0, 0);
    photo.fov = camera.fov;
    flashHint(html`photo mode — <kbd>${moveLabel().keys}</kbd>+<kbd>${keyLabel('camDown')}${keyLabel('camUp')}</kbd> fly · <kbd>${keyLabel('zoomIn')}</kbd><kbd>${keyLabel('zoomOut')}</kbd> lens · <kbd>${keyLabel('key:hidehud')}</kbd> hide UI · <kbd>${keyLabel('key:screenshot')}</kbd> save · <kbd>${keyLabel('key:photo')}</kbd> exit`, 6000);
  } else {
    camera.fov = DESKTOP_FOV; camera.updateProjectionMatrix();
    if (Win.setHudHidden) Win.setHudHidden(false); else document.body.classList.remove('photo');
  }
  return photoMode;
}
function updatePhotoCamera(dt) {
  if (dragging) { }
  const act = readActions(_photoScratch);
  const fine = act.camFine;
  const lookTau = fine ? LOOK_TAU_FINE : LOOK_TAU;
  photo.yaw = dampAngle(photo.yaw, camYaw, lookTau, dt);
  photo.pitch = damp(photo.pitch, camPitch, lookTau, dt);
  _f.set(-Math.sin(photo.yaw) * Math.cos(photo.pitch), -Math.sin(photo.pitch),
    -Math.cos(photo.yaw) * Math.cos(photo.pitch));
  _right.crossVectors(_f, UP).normalize();

  const boost = (act.camFast ? 3.5 : 1) * (fine ? FINE_MPS / photo.speed : 1);
  // per axis, not the normalized walk vector: W+D+E is the old sum of three unit pushes, normalized below
  _want.set(0, 0, 0).addScaledVector(_f, -act.axisZ).addScaledVector(_right, act.axisX);
  _want.y += Number(act.camUp) - Number(act.camDown);
  if (_want.lengthSq() > 1) _want.normalize();
  _want.multiplyScalar(photo.speed * boost);

  const k = 1 - Math.exp(-dt / MOVE_TAU);
  photo.vel.addScaledVector(_want.sub(photo.vel), k);
  photo.pos.addScaledVector(photo.vel, dt);

  if (act.zoomIn) photo.fov = Math.max(12, photo.fov - 30 * dt);
  if (act.zoomOut) photo.fov = Math.min(95, photo.fov + 30 * dt);
  const fov = damp(camera.fov, photo.fov, FOV_TAU, dt);
  if (Math.abs(fov - camera.fov) > 1e-4) { camera.fov = fov; camera.updateProjectionMatrix(); }

  camera.position.copy(photo.pos);
  camera.lookAt(_f.add(photo.pos));
}

const _specHead = new THREE.Vector3();
const _specBox = new THREE.Box3();
export function updateSpectator(dt, remote) {
  if (!remote?.avatar) return;
  const root = remote.avatar.root;
  const head = remote.avatar.headWorldPosition(_specHead);
  const box = head ? null : remote.avatar.visualBounds(_specBox);
  let anchor;
  try {
    anchor = resolveFirstPersonAnchor({
      head: head ? [head.x, head.y, head.z] : null,
      bounds: box ? { min: box.min.toArray(), max: box.max.toArray() } : null,
      name: remote.id,
    });
  } catch {
    return;
  }
  root.visible = false;
  _facing.set(Math.sin(root.rotation.y), 0, Math.cos(root.rotation.y));
  const eye = new THREE.Vector3(...anchor.eye).addScaledVector(_facing, FP_FORWARD);
  camera.position.lerp(eye, 1 - Math.exp(-20 * dt));
  camera.lookAt(eye.clone().addScaledVector(_facing, FP_GAZE_AHEAD).add(new THREE.Vector3(0, -FP_GAZE_DROP, 0)));
}

export function setCamYaw(v) { camYaw = Math.atan2(Math.sin(v), Math.cos(v)); }
export function setCamPitch(v) { camPitch = THREE.MathUtils.clamp(v, -0.9, 1.2); }
/** How the camera looks at me, and putting it back (cam-view.js: a refresh keeps it). Never the editor's far camera. */
export const camView = () => ({ yaw: camYaw, pitch: camPitch, dist: Math.min(camDist, PLAY_DIST) });
export function setCamView({ yaw, pitch, dist }) { setCamYaw(yaw); setCamPitch(pitch); camDist = THREE.MathUtils.clamp(dist, 0, PLAY_DIST); firstPerson = camDist < 0.4; }
/** I stand still, on the floor under me. */
export const landMe = () => handBack({ resting: true, v: [0, 0, 0] });
export function setPosture(p) { posture = p; }
/** Dance until something else happens: a standing loop (shared/anim-modes.js) is held the way lying down is, so the pose
 *  sends it as its clip and whatever ends lying ends it. False when the anim isn't one, or when a posture can't show (on
 *  a seat, flying, swimming, climbing, in photo mode): the caller plays it once instead. */
export function loopAnim(name) {
  if (!standingLoop(name) || mountedHook() || flight || swimNow || climbing() || photoMode) return false;
  posture = name; myState.seat = null;
  return true;
}
let mountedHook = () => false, offToSitHook = () => false;
/** fn: am I on a seat; offToSit: get off it and sit where that puts me, false when the seat keeps me (local-body.js dismountMe) */
export function setMountedHook(fn, offToSit) { if (typeof fn === 'function') mountedHook = fn; if (typeof offToSit === 'function') offToSitHook = offToSit; }
let worldFold = () => null, actorHook = () => null, respawnSend = () => {}, askMove = async () => null, trackedAt = () => null, limpAt = () => null, rise = () => {}, occupiedHook = () => [], liveOccupiedHook = () => occupiedHook();
export const occupiedPositions = () => occupiedHook();
/** fold: the world's state; send: a fall's move (sent after the body lands); ask: a move asked before the body goes
 *  (client/lib/hand-actions.js moveTracked), answered {ok, at?} or {ok: false, refused}, null when nothing answered;
 *  tracked: where the authority has my body ([x, y, z], hand-actions.js trackedPlace), null when it tracks none.
 *  limp: where a limp body would stand ({x, y, z}, local-body.js standingPlace), null when it isn't limp; rise: gets it up
 *  (getUp), run only once a move is agreed, so a refused or needless one leaves it lying, as an agent's (agent.ts placeBody). */
export function setRespawnHooks({ fold, actor, send, ask, tracked, limp, rise: up, occupied, liveOccupied } = {}) {
  if (typeof fold === 'function') worldFold = fold; if (typeof actor === 'function') actorHook = actor; if (typeof send === 'function') respawnSend = send; if (typeof ask === 'function') askMove = ask;
  if (typeof occupied === 'function') occupiedHook = occupied;
  if (typeof liveOccupied === 'function') liveOccupiedHook = liveOccupied;
  else if (typeof occupied === 'function') liveOccupiedHook = occupied;
  if (typeof tracked === 'function') trackedAt = tracked; if (typeof limp === 'function') limpAt = limp; if (typeof up === 'function') rise = up;
}
function placeMe(pos, yaw = null) {
  cancelClimb(); landMe(); posture = null; myState.seat = null; swimNow = false; myState.wish = [0, 0, 0];
  myState.pos.fromArray(pos); resetEye(eyeEase);
  if (yaw !== null) { myState.yaw = yaw; setCamYaw(yaw + Math.PI); }
}
/** Put my body at the world's arrival place, spreading within radius so arrivals don't stack; with a reason, the authority records it. */
export function respawnMe(fold = worldFold(), reason, spread = null) {
  const who = { actor: actorHook() };
  const explicit = fold ? spawnOf(fold, who) : null;
  const hasCrowd = !!(spread && ((spread.occupied?.length ?? 0) > 0 || (spread.arrivingSlot ?? 0) > 0));
  const sp = fold && (reason ? fallBackOf(fold, who) : (explicit ?? (hasCrowd ? fallBackOf(fold, who) : null)));
  if (!sp) return null;
  const opts = spread ?? { occupied: occupiedHook() };
  const pos = pickSpawnPos(sp, { ...opts, bounds: fold?.entities?.['@world']?.c?.bounds ?? null });
  const faceTargets = spread ? opts.occupied : liveOccupiedHook();
  const yaw = yawTowardNearest(pos, faceTargets, explicit || reason ? sp.yaw : null);
  placeMe(pos, yaw);
  if (reason) { flashHint('you fell out of the world: back at the start'); bus.emit('respawned', { reason, at: pos, spawn: sp.id }); Promise.resolve().then(() => respawnSend({ to: pos, teleport: true, reason })).catch(() => {}); }
  return { ...sp, pos };
}
/** /respawn: ask the authority to teleport my body to the world's arrival place (fallBackOf, as after a fall), and go
 *  there only when it agrees. → {ok: true, at, spawn}, or {ok: false, refused} (the authority's refusal; null when it
 *  didn't answer), or {ok: false, unloaded: true}. */
export async function respawnAsked(fold = worldFold(), spread = null) {
  const sp = fold && fallBackOf(fold, { actor: actorHook() }); if (!sp) return { ok: false, unloaded: true };
  const opts = spread ?? { occupied: occupiedHook() };
  const pos = pickSpawnPos(sp, { ...opts, bounds: fold?.entities?.['@world']?.c?.bounds ?? null });
  const r = await askMove(pos, { teleport: true }).catch(() => null);
  if (!r?.ok) return { ok: false, refused: r?.refused ?? null };
  const faceTargets = spread ? opts.occupied : liveOccupiedHook();
  rise(); placeMe(pos, yawTowardNearest(pos, faceTargets, sp.yaw));
  return { ok: true, at: pos, spawn: sp.id };
}
/** /unstuck: my body out of what it is caught inside, by shared/unstuck.js findFreeSpot on the walker's own colliders
 *  (from where a limp body would stand), within one walk of where the authority has it, asked of the authority as an
 *  ordinary walk first. → {spot: {x, y, z, how} | null, ok, refused?}: how 'free' (left
 *  alone), 'on-top' or 'nearby' (moved there when ok); spot null when nothing near is free. */
export async function unstickMe() {
  const P = colliderProbes({ resolveColliders, bodyRoom }, THREE.Vector3, heightAt, colliderFor(meRef()?.userScale));
  const at = trackedAt();
  const spot = findFreeSpot(P.probe, limpAt() ?? myState.pos, { ...P, from: at && { x: at[0], y: at[1], z: at[2] } });
  if (!spot || spot.how === 'free') return { spot, ok: !!spot };
  const r = await askMove([spot.x, spot.y, spot.z]).catch(() => null);
  if (!r?.ok) return { spot, ok: false, refused: r?.refused ?? null };
  rise(); placeMe([spot.x, spot.y, spot.z]);
  return { spot, ok: true };
}
const _besideProbe = new THREE.Vector3();
function stepBesideIfCrowded() {
  const occupied = occupiedHook();
  if (!occupied?.length) return;
  const cap = colliderFor(meRef()?.userScale);
  const from = [myState.pos.x, myState.pos.y, myState.pos.z];
  const next = pickBesidePos(from, {
    occupied,
    bounds: worldBounds(),
    triggerDist: BODY_SIT_OVERLAP_M,
    minSep: BODY_SIT_STEP_M,
    isClear: (p) => {
      _besideProbe.set(p[0], p[1], p[2]);
      const g = resolveColliders(_besideProbe, heightAt, cap.r, cap.tall, false);
      return Math.hypot(_besideProbe.x - p[0], _besideProbe.z - p[2]) < 0.05 && (!Number.isFinite(g) || Math.abs(g - p[1]) < 0.6);
    },
  });
  if (next[0] !== from[0] || next[2] !== from[2]) {
    _besideProbe.set(next[0], next[1], next[2]);
    const g = resolveColliders(_besideProbe, heightAt, cap.r, cap.tall, false);
    myState.pos.set(next[0], Number.isFinite(g) ? g : next[1], next[2]);
  }
}
/** bare /sit and the sit tile: sit right where you stand, never on a seat (that's X: toggleSit, #152). On a seat, get off it
 *  first; one that won't let you go keeps you. On a chair (X's snap) there is nowhere lower to sit, so it says so. */
export function sitHere() {
  if (myState.seat?.chair) { flashHint("You're already sitting"); return false; }
  if (mountedHook()) return offToSitHook();
  const wasSitting = posture === 'sit';
  stepBesideIfCrowded();
  posture = 'sit'; myState.seat = null;
  if (!wasSitting) faceNearbyOnSit();
  return true;
}
export function standUp() {
  if (mountedHook()) { occupyHook(); return; }
  if (posture === 'sit' || posture === 'lie' || standingLoop(posture)) { posture = null; myState.seat = null; }
}
export const getPosture = () => posture;
