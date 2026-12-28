import { REACH_CHAINS } from './joints.js';
import { qRotate, qNorm, qHeading } from './rot.js';
import { readBodyMode } from './body-mode.js';
import { HUMANOID_BONES } from './humanoid.js';
import { checkAccepts, checkKeys, nearMiss } from './grab.js';
import { isReservedAnimName } from './anim-defs.js';
import { BUILTIN_IDS, isWhoValue, whoWords, readWho } from './protocol/roles.js';
import { COMPONENTS, materialize } from './protocol/component-spec.js';
import { isRedacted } from './protocol/fold.js';
import { isNum, isObj } from './protocol/is.js';
import { MOVER } from './mover.js';
import { pickBesidePos, BODY_AVOID_R, BODY_SEP_M } from './spawn.js';
import { keyLabel } from './input.js';
import { nameWords } from './text.js';

export const ANCHORS = COMPONENTS.station.enums.anchor;
const LEAVE_BY = COMPONENTS.station.enums.leaveBy;
export const MOVES = ['none', 'drive', 'walk'];
export const LOOKS = ['free', 'aim', 'locked'];
const UPS = ['world', 'socket'];
const VR_POLICIES = ['snap', 'track', 'near'];
export const TIMES = ['loop', 'phase'];
export const WHO = BUILTIN_IDS;
const isWho = isWhoValue;
/** The closed set of signals a pose may blend by. Every client computes each one the same way: speed/turn/phase/swing
 *  from the thing's motion component (closed forms, client/lib/avatar/socket-signals.js), throttle/steer/aimYaw/aimPitch from the
 *  occupant's input (riding their presence), and param.<name> from the thing's `params` component (scripts write it). */
export const SIGNALS = ['speed', 'turn', 'phase', 'swing', 'throttle', 'steer', 'aimYaw', 'aimPitch'];
export const BODY_KEYS = ['action', 'anchor', 'pose', 'poses', 'sync', 'approach', 'enter', 'leave', 'exit', 'reach', 'hold', 'look', 'input', 'leaveBy', 'fromSeat', 'who'];
const SOCKET_ENTITY_KEYS = Object.keys(COMPONENTS.socket.fields);
export const STATION_KEYS = Object.keys(COMPONENTS.station.fields);
export const STATION_RESERVED = COMPONENTS.station.reservedFields;
const REACH_KEYS = ['at', 'q', 'part', 'hint', 'vr'];
const LOOK_KEYS = ['yaw', 'pitch', 'up'];
const INPUT_KEYS = ['move', 'look'];
const POSE_KEYS = ['clip', 'time', 'offset', 'by', 'clips'];
/** A clip is named the way the animation library names its files (sitting_normal_chair) or a presence slot (sitchair) */
export const CLIP_RE = /^[A-Za-z][A-Za-z0-9_-]{0,47}$/;
export const ACTION_RE = /^[a-z][a-z0-9-]{0,31}$/;
export const NAME_RE = /^[a-z0-9][a-z0-9_-]{0,31}$/i;
const PARAM_RE = /^param\.[a-zA-Z][a-zA-Z0-9_]{0,31}$/;
const isSignal = (s) => typeof s === 'string' && (SIGNALS.includes(s) || PARAM_RE.test(s));
const MAX_BLEND = 16, MAX_POSES = 16, LIM = 1e4;

/** What an action means when the station says nothing more: the pose it holds. The registry's defaults (component-spec.js
 *  station), applied at WRITE, so a stored station always holds its pose and editing this table never re-poses a seat.
 *  The anchor defaults to the ROOT for every action (where seats put a body before anchors existed). */
export const ACTION_DEFAULTS = Object.fromEntries(['sit', 'ride', 'drive', 'lie', 'kneel', 'stand'].map((action) => {
  const v = materialize('station', { action }).value; return [action, { pose: v.anim, anchor: v.anchor }]; }));
const defaultsFor = (action) => ACTION_DEFAULTS[action] ?? ACTION_DEFAULTS.sit;

const nums = (a, n, lim = LIM) => Array.isArray(a) && a.length === n && a.every((x) => isNum(x) && Math.abs(x) <= lim);
const unitQ = (q) => nums(q, 4, 1.0001) && Math.abs(Math.hypot(...q) - 1) < 1e-3;

function poseClip(spec) {
  if (typeof spec === 'string') return spec;
  if (isObj(spec) && typeof spec.clip === 'string') return spec.clip;
  if (isObj(spec) && Array.isArray(spec.clips) && Array.isArray(spec.clips[0])) return String(spec.clips[0][1]);
  return null;
}

/** A socket's station (or a legacy body block: the same shape), read generously with its defaults (shared by the
 *  authority, the client and the agent). Null when there is none: an attachment point for things only. `pose` is the
 *  spec as written (the station's `anim`: a pose or clip name, or an object; a legacy body block's or an older
 *  station's `pose`); `clip` is the one name it stands for (a name the body doesn't know plays its default). Absent leaveBy is 'any' (moving,
 *  jumping or getting up all leave: what every seat did before leaveBy existed). The reserved keys read as absent
 *  unless an older value holds them. */
export function bodyOf(station) {
  const b = isObj(station) ? station : null;
  if (!b) return null;
  const action = typeof b.action === 'string' && b.action ? b.action : 'sit';
  const d = defaultsFor(action);
  const spec = b.anim !== undefined ? b.anim : b.pose;
  const pose = (typeof spec === 'string' && spec) || isObj(spec) ? spec : d.pose;
  const reach = isObj(b.reach) ? Object.fromEntries(Object.entries(b.reach).filter(([k, r]) => REACH_CHAINS[k] && isObj(r) && nums(r.at, 3))
    .map(([k, r]) => [k, { at: r.at, q: unitQ(r.q) ? r.q : null, part: typeof r.part === 'string' ? r.part : null, hint: nums(r.hint, 3) ? r.hint : null, vr: VR_POLICIES.includes(r.vr) ? r.vr : 'snap' }])) : {};
  const lk = isObj(b.look) ? b.look : {};
  const range = (r, lo, hi) => (nums(r, 2, 360) && r[0] <= r[1] ? [Math.max(lo, r[0]), Math.min(hi, r[1])] : [lo, hi]);
  const inp = isObj(b.input) ? b.input : {};
  return {
    action,
    anchor: ANCHORS.includes(b.anchor) ? b.anchor : d.anchor,
    pose, clip: poseClip(pose) ?? d.pose,
    poses: isObj(b.poses) ? b.poses : {},
    sync: typeof b.sync === 'string' && b.sync ? b.sync : null,
    approach: nums(b.approach, 4) ? b.approach : null,
    enter: typeof b.enter === 'string' && b.enter ? b.enter : null,
    leave: typeof b.leave === 'string' && b.leave ? b.leave : null,
    exit: nums(b.exit, 3) || nums(b.exit, 4) ? b.exit : null,
    reach,
    hold: {},
    look: { yaw: range(lk.yaw, -180, 180), pitch: range(lk.pitch, -90, 90), up: UPS.includes(lk.up) ? lk.up : 'world', limited: nums(lk.yaw, 2, 360) || nums(lk.pitch, 2, 360) },
    input: { move: MOVES.includes(inp.move) ? inp.move : 'none', look: LOOKS.includes(inp.look) ? inp.look : 'free' },
    leaveBy: LEAVE_BY.includes(b.leaveBy) ? b.leaveBy : 'any',
    fromSeat: b.fromSeat === true,
    who: readWho(b.who, null),
  };
}

/** Which pose an occupant holds: the menu entry they chose (or, in a sync group, the latest choice any occupant of the
 *  group made that this socket also offers), else the default. `choices` are [{name, at}] — the occupant's own and
 *  their sync partners', from presence; `at` is the chooser's clock stamp, so every client picks the same one. */
export function choosePose(body, choices = []) {
  let best = null;
  for (const c of choices) if (c && typeof c.name === 'string' && body.poses[c.name] !== undefined && (!best || (c.at ?? 0) > (best.at ?? 0))) best = c;
  return best ? { name: best.name, spec: body.poses[best.name] } : { name: null, spec: body.pose };
}

/** The escape's timings, seconds (mayLeave's 'escape'): how long the get-up is held, and how soon after a refusal a repeat counts. */
export const ESCAPE_HOLD_S = 1.5, ESCAPE_REPEAT_S = 2;
/** Does the authority's `vacated` inbox message name the socket I occupy now (`mount` = {to: <socket id>}, mine or null)? A
 *  late message (after a reconnect) never stands anyone up from a different seat taken since; one naming the same socket,
 *  retaken, still matches (client and agent). */
export const vacatedFromMine = (u, mount) => !!(u && mount && typeof u.socket === 'string' && u.socket === mount.to);
/** Where the authority let me go (`vacated {at}`, its track of my body restarts there): [x, y, z] or null. The browser and the
 *  agent both stand there, so the body and the authority's track start together. */
export const vacatedAt = (u) => (Array.isArray(u?.at) && u.at.length === 3 && u.at.every((n) => typeof n === 'number' && Number.isFinite(n)) ? u.at.slice() : null);
/** Default step-out distance (m) along a seat's yaw when no station.exit is authored. */
const SEAT_EXIT_STEP_M = 0.7;

function applyHostLinear(host, v) {
  if (host.lin) return [
    host.lin[0][0] * v[0] + host.lin[0][1] * v[1] + host.lin[0][2] * v[2],
    host.lin[1][0] * v[0] + host.lin[1][1] * v[1] + host.lin[1][2] * v[2],
    host.lin[2][0] * v[0] + host.lin[2][1] * v[1] + host.lin[2][2] * v[2],
  ];
  const s = host.scale3 ?? [1, 1, 1];
  return qRotate(host.quat, [v[0] * s[0], v[1] * s[1], v[2] * s[2]]);
}

/** Where a body lands when leaving a seat (browser local-body.js and headless agent.ts share this rule):
 *  1. explicit authority `at` (`vacated.at`) — returned verbatim (`fromAt: true`, caller skips grounding);
 *  2. declared `exit` (`station.exit`, [x, y, z] or [x, y, z, yaw] in `host`'s frame) when `host` resolves;
 *  3. 0.7 m along `seat.yaw` from `seat.pos`, checking clearance out to `0.7 + radius` (`MOVER.body.radius`)
 *     via `isClear(from, reach)`; if blocked, the seat's own `seat.pos` (never refuse to stand).
 *  Note: clearance covers structure walls on the headless agent (`walkStructures`) and one ray on the browser
 *  (`raySegment`); furniture clearance is a known follow-up. */
export function seatExitPos({ at = null, seat = null, exit = null, host = null, fallbackPos = [0, 0, 0], fallbackYaw = 0, isClear = null, radius = MOVER.body.radius, occupied = null }) {
  const yaw0 = isNum(seat?.yaw) ? seat.yaw : fallbackYaw;
  if (Array.isArray(at) && at.length === 3 && at.every(isNum)) {
    return { pos: [at[0], at[1], at[2]], yaw: yaw0, fromAt: true };
  }
  let yaw = yaw0;
  let pos = seat?.pos ? [seat.pos[0], seat.pos[1], seat.pos[2]] : [fallbackPos[0], fallbackPos[1], fallbackPos[2]];
  if (exit && host?.pos) {
    const d = applyHostLinear(host, [exit[0], exit[1], exit[2]]);
    pos = [host.pos[0] + d[0], host.pos[1] + d[1], host.pos[2] + d[2]];
    if (exit.length === 4) {
      const f = applyHostLinear(host, [Math.sin(exit[3]), 0, Math.cos(exit[3])]);
      if (Math.hypot(f[0], f[2]) > 1e-9) yaw = Math.atan2(f[0], f[2]);
    }
  } else if (seat?.pos) {
    const dx = Math.sin(yaw), dz = Math.cos(yaw);
    const step = [seat.pos[0] + dx * SEAT_EXIT_STEP_M, seat.pos[1], seat.pos[2] + dz * SEAT_EXIT_STEP_M];
    const reach = [seat.pos[0] + dx * (SEAT_EXIT_STEP_M + radius), seat.pos[1], seat.pos[2] + dz * (SEAT_EXIT_STEP_M + radius)];
    pos = (!isClear || isClear(seat.pos, reach)) ? step : [seat.pos[0], seat.pos[1], seat.pos[2]];
  }
  if (Array.isArray(occupied) && occupied.length) {
    const clearFn = isClear && seat?.pos ? (p) => isClear(seat.pos, p) : null;
    pos = pickBesidePos(pos, { occupied, triggerDist: BODY_AVOID_R, minSep: BODY_SEP_M, maxRadius: 1.5, isClear: clearFn });
  }
  return { pos, yaw, fromAt: false };
}
/** How near a body must be to sit (a sit from afar would be an unlogged teleport): within `r` m on the ground and
 *  `up`/`down` m of the feet (client/lib/player/local-body.js nearestSeat); the authority allows `lag` more on each, since its
 *  track trails a walking body by one tracked step (client/lib/hand-actions.js, 5 a second). */
export const OCCUPY_REACH = Object.freeze({ r: 3.5, up: 1.6, down: 1.0, lag: 1.0 });
/** Is a seat at `seat` within sitting reach of feet at `feet` ([x, y, z] each)? lag: the authority's allowance (0 for the client). */
export function inOccupyReach(feet, seat, lag = 0) {
  const dh = Math.hypot(seat[0] - feet[0], seat[2] - feet[2]), dy = seat[1] - feet[1];
  return dh <= OCCUPY_REACH.r + lag && dy <= OCCUPY_REACH.up + lag && -dy <= OCCUPY_REACH.down + lag;
}
/** Is a leave request of this kind allowed by the socket? kind: 'move' (a movement key), 'jump', 'menu' (the explicit
 *  get-up), 'script', 'escape'. A seat whose input takes the movement keys (drive, walk) never treats them as "get off".
 *  'escape' is the exit no seat can take away: holding the get-up for ESCAPE_HOLD_S, repeating it within ESCAPE_REPEAT_S
 *  of a refusal, or an agent's vacate {escape: true}. A seat may make leaving deliberate, never impossible. */
export function mayLeave(body, kind) {
  if (!body) return true;
  if (kind === 'script' || kind === 'escape') return true;
  const lb = body.leaveBy;
  if (kind === 'move') return lb === 'any' && body.input.move === 'none';
  if (kind === 'jump') return lb === 'any' || lb === 'jump';
  return lb !== 'script';
}

/** A pose spec, evaluated against the signals: {clips: [[name, weight]], time: 'loop'|'phase', offset} with weights
 *  summing to 1. A 1-D blend interpolates linearly between its two neighbouring keys and holds the end clips outside
 *  the range (Godot BlendSpace1D); a 2-D blend weights each clip by inverse squared distance to the signal point, an
 *  exact hit taking it whole (a gradient-band-free, deterministic rule every client computes the same). */
export function evalPose(spec, sig = {}) {
  if (typeof spec === 'string') return { clips: [[spec, 1]], time: 'loop', offset: null };
  if (!isObj(spec)) return { clips: [], time: 'loop', offset: null };
  const time = spec.time === 'phase' ? 'phase' : 'loop';
  const offset = nums(spec.offset, 3) ? spec.offset : null;
  if (typeof spec.clip === 'string') return { clips: [[spec.clip, 1]], time, offset };
  const rows = Array.isArray(spec.clips) ? spec.clips : [];
  if (!rows.length) return { clips: [], time, offset };
  const val = (s) => (isNum(sig[s]) ? sig[s] : 0);
  if (!Array.isArray(spec.by)) {
    const x = val(spec.by);
    const keys = rows.map((r) => r[0]);
    if (x <= keys[0]) return { clips: [[rows[0][1], 1]], time, offset };
    if (x >= keys[keys.length - 1]) return { clips: [[rows[rows.length - 1][1], 1]], time, offset };
    let i = 1; while (keys[i] < x) i++;
    const f = (x - keys[i - 1]) / (keys[i] - keys[i - 1]);
    const out = []; if (1 - f > 1e-6) out.push([rows[i - 1][1], 1 - f]); if (f > 1e-6) out.push([rows[i][1], f]);
    return { clips: merge(out), time, offset };
  }
  const p = spec.by.map(val);
  const w = rows.map((r) => { const d2 = (r[0][0] - p[0]) ** 2 + (r[0][1] - p[1]) ** 2; return d2 < 1e-12 ? Infinity : 1 / d2; });
  const hit = w.findIndex((x) => x === Infinity);
  if (hit >= 0) return { clips: [[rows[hit][1], 1]], time, offset };
  const sum = w.reduce((a, b) => a + b, 0);
  return { clips: merge(rows.map((r, i) => [r[1], w[i] / sum])), time, offset };
}
function merge(list) { const m = new Map(); for (const [c, w] of list) m.set(c, (m.get(c) ?? 0) + w); return [...m]; }

/** The VR hand policy (Resonite AvatarAnchor `Required`; VRChat per-part tracking): does the socket's reach target win
 *  over a tracked hand? snap — always (hands on the wheel); track — never while the hand is tracked; near — when the
 *  tracked hand comes within `near` metres of the target (you grab the bar; let go and your hand is yours again).
 *  hand = the tracked hand's world point, or null when the hand isn't tracked (then the target always wins). */
export const NEAR_M = 0.15;
export function reachWins(policy, hand, target) {
  if (!hand) return true;
  if (policy === 'track') return false;
  if (policy === 'near') return Math.hypot(hand[0] - target[0], hand[1] - target[1], hand[2] - target[2]) <= NEAR_M;
  return true;
}

/** One socket entity's `socket` component, checked (closed keys, accepts): null when good. The rules that need its
 *  siblings (a unique name) are the authority's. A body block is the station's now (the authority refuses one on a socket). */
export function checkSocket(v, at = 'socket') {
  if (!isObj(v)) return bad('shape', `${at} must be {name, part?, accepts?, radius?}`);
  if (v.body !== undefined) return bad('schema', `${at}.body: what a person's body does at a socket is the station component on the same entity now`, 'station {action, anim?, anchor?, exit?, leaveBy?, who?} beside socket', ['station']);
  let r = checkKeys(at, v, SOCKET_ENTITY_KEYS, 'a socket'); if (r) return r;
  if (!(typeof v.name === 'string' && NAME_RE.test(v.name))) return bad('shape', `${at}.name is letters, digits, - and _ (up to 32): the name use {args: {socket}} calls it by`);
  if (v.part !== undefined && !(typeof v.part === 'string' && v.part)) return bad('shape', `${at}.part names a node of its host's model`);
  if ((r = checkAccepts(v, at))) return r;
  return null;
}

/** A socket entity's `station`, checked: the core keys (closed), the reserved ones refused as reserved (their names are
 *  held), the body grammar for what's there. Null when good. That it hangs on a socket is the authority's rule. */
export function checkStation(v, at = 'station') {
  if (!isObj(v)) return bad('shape', `${at} must be {action?, anim?, anchor?, exit?, leaveBy?, who?}`);
  const held = Object.keys(v).find((k) => STATION_RESERVED.includes(k));
  if (held) return bad('reserved', `${at}.${held} is reserved: the alpha holds the station's core only (${STATION_KEYS.join(', ')}); ${held} comes back later as an addition`, `leave ${held} out; reserved for later: ${STATION_RESERVED.join(', ')}`);
  let r = checkKeys(at, v, STATION_KEYS, 'a station'); if (r) return r;
  if (v.anim !== undefined && (r = checkPose(v.anim, `${at}.anim`))) return r;
  if (isReservedAnimName(v.anim)) return bad('shape', `${at}.anim "${v.anim}" is reserved: it names ad-libbed anims, never a pose or clip`, 'name the pose or clip');
  if (v.input !== undefined && !(isObj(v.input) && Object.keys(v.input).length === 1 && v.input.move === 'drive' && v.action === 'drive'))
    return bad('shape', `${at}.input is {move: 'drive'}, on a station whose action is 'drive' (the helm)`, "station {action: 'drive', input: {move: 'drive'}} on a socket child of a thing with drive");
  const { anim: _a, ...rest } = v;
  return checkBody(rest, at);
}

function checkBody(b, at) {
  if (!isObj(b)) return bad('shape', `${at} must be {action?, anchor?, pose?, …}`);
  let r = checkKeys(at, b, BODY_KEYS, "a socket's body"); if (r) return r;
  if (b.action !== undefined && !(typeof b.action === 'string' && ACTION_RE.test(b.action))) return bad('shape', `${at}.action is a verb in lower case ('sit', 'ride', 'drive')`);
  if (b.anchor !== undefined && !ANCHORS.includes(b.anchor)) return bad('shape', `${at}.anchor is ${ANCHORS.join(', ')} (the body point that lands on the socket)`);
  if (b.pose !== undefined && (r = checkPose(b.pose, `${at}.pose`))) return r;
  if (b.poses !== undefined) {
    if (!isObj(b.poses)) return bad('shape', `${at}.poses must be {<name>: pose}`);
    const names = Object.keys(b.poses);
    if (names.length > MAX_POSES) return bad('shape', `${at}.poses: at most ${MAX_POSES}`);
    for (const n of names) { if (!NAME_RE.test(n) || isReservedAnimName(n)) return bad('shape', `${at}.poses: a pose's name is letters, digits, - and _ (up to 32), and never "live" (reserved: ad-libbed anims)`); if ((r = checkPose(b.poses[n], `${at}.poses.${n}`))) return r; }
  }
  if (b.sync !== undefined && !(typeof b.sync === 'string' && NAME_RE.test(b.sync))) return bad('shape', `${at}.sync names a group (letters, digits, - and _)`);
  if (b.approach !== undefined && !nums(b.approach, 4)) return bad('shape', `${at}.approach is [x, y, z, yaw] in the socket's frame (yaw in radians)`);
  for (const k of ['enter', 'leave']) if (b[k] !== undefined && !(typeof b[k] === 'string' && CLIP_RE.test(b[k]))) return bad('shape', `${at}.${k} names a clip ('stand_to_sit')`);
  if (b.exit !== undefined && !nums(b.exit, 3) && !nums(b.exit, 4)) return bad('shape', `${at}.exit must be [x, y, z] (or [x, y, z, yaw], yaw in radians) in the thing's own frame`);
  if (b.reach !== undefined) {
    if (!isObj(b.reach)) return bad('shape', `${at}.reach must be {<limb>: {at, q?, part?, hint?, vr?}}`);
    for (const [limb, t] of Object.entries(b.reach)) {
      const lat = `${at}.reach.${limb}`;
      if (!REACH_CHAINS[limb]) return bad('schema', `${at}.reach: no limb '${limb}'`, `limbs: ${Object.keys(REACH_CHAINS).join(', ')}`, nearMiss(limb, Object.keys(REACH_CHAINS)));
      if (!isObj(t)) return bad('shape', `${lat} must be {at, q?, part?, hint?, vr?}`);
      if ((r = checkKeys(lat, t, REACH_KEYS, 'a reach'))) return r;
      if (!nums(t.at, 3)) return bad('shape', `${lat}.at must be [x, y, z] (the thing's frame, or its part's)`);
      if (t.q !== undefined && !unitQ(t.q)) return bad('shape', `${lat}.q is a unit quaternion [x, y, z, w] (the hand's frame; the palm faces its -Y)`);
      if (t.part !== undefined && !(typeof t.part === 'string' && t.part)) return bad('shape', `${lat}.part names a node of the model (the target moves with it)`);
      if (t.hint !== undefined && !nums(t.hint, 3)) return bad('shape', `${lat}.hint is [x, y, z]: where the elbow (or knee) points`);
      if (t.vr !== undefined && !VR_POLICIES.includes(t.vr)) return bad('shape', `${lat}.vr is ${VR_POLICIES.join(', ')} (a tracked hand: snap to the target, keep tracking, or snap when near)`);
    }
  }
  if (b.hold !== undefined) {
    if (!isObj(b.hold)) return bad('shape', `${at}.hold must be {<bone>: [x, y, z, w]}`);
    for (const [bone, q] of Object.entries(b.hold)) {
      if (!HUMANOID_BONES.includes(bone)) return bad('schema', `${at}.hold: no bone '${bone}'`, 'VRM humanoid bone names: hips, spine, chest, neck, head, leftUpperArm…', nearMiss(bone, HUMANOID_BONES));
      if (!unitQ(q)) return bad('shape', `${at}.hold.${bone} is a unit quaternion [x, y, z, w]`);
    }
  }
  if (b.look !== undefined) {
    if (!isObj(b.look)) return bad('shape', `${at}.look must be {yaw?, pitch?, up?}`);
    if ((r = checkKeys(`${at}.look`, b.look, LOOK_KEYS, 'look'))) return r;
    for (const [k, lim] of [['yaw', 180], ['pitch', 90]]) if (b.look[k] !== undefined && !(nums(b.look[k], 2, lim) && b.look[k][0] <= b.look[k][1])) return bad('shape', `${at}.look.${k} is [min, max] in degrees, within ±${lim}`);
    if (b.look.up !== undefined && !UPS.includes(b.look.up)) return bad('shape', `${at}.look.up is world or socket (does the view roll with the thing?)`);
  }
  if (b.input !== undefined) {
    if (!isObj(b.input)) return bad('shape', `${at}.input must be {move?, look?}`);
    if ((r = checkKeys(`${at}.input`, b.input, INPUT_KEYS, 'input'))) return r;
    if (b.input.move !== undefined && !MOVES.includes(b.input.move)) return bad('shape', `${at}.input.move is ${MOVES.join(', ')}`);
    if (b.input.look !== undefined && !LOOKS.includes(b.input.look)) return bad('shape', `${at}.input.look is ${LOOKS.join(', ')}`);
  }
  if (b.leaveBy !== undefined && !LEAVE_BY.includes(b.leaveBy)) return bad('shape', `${at}.leaveBy is ${LEAVE_BY.join(', ')} (leave it out: moving, jumping or getting up all leave)`);
  if (b.fromSeat !== undefined && typeof b.fromSeat !== 'boolean') return bad('shape', `${at}.fromSeat is true or false`);
  if (b.who !== undefined && !isWho(b.who)) return bad('shape', `${at}.who is a role (basic, builder, owner or this world's own), {permission: '<name>'} or {roles: [...]}`);
  return null;
}

function checkPose(p, at) {
  if (typeof p === 'string') return CLIP_RE.test(p) ? null : bad('shape', `${at} names a clip ('sitchair', 'sitting_normal_chair')`);
  if (!isObj(p)) return bad('shape', `${at} is a clip name, {clip, time?, offset?} or a blend {by, clips, time?, offset?}`);
  const r = checkKeys(at, p, POSE_KEYS, 'a pose'); if (r) return r;
  if (p.time !== undefined && !TIMES.includes(p.time)) return bad('shape', `${at}.time is loop or phase (phase: the clip's time follows the thing's motion)`);
  if (p.offset !== undefined && !nums(p.offset, 3, 10)) return bad('shape', `${at}.offset is [x, y, z] metres in the socket's frame`);
  if (p.clip !== undefined) {
    if (p.by !== undefined || p.clips !== undefined) return bad('shape', `${at}: a pose is one clip OR a blend (by + clips), not both`);
    return typeof p.clip === 'string' && CLIP_RE.test(p.clip) ? null : bad('shape', `${at}.clip names a clip`);
  }
  if (p.by === undefined || p.clips === undefined) return bad('shape', `${at} needs clip, or by + clips`);
  const two = Array.isArray(p.by);
  if (two ? !(p.by.length === 2 && p.by.every(isSignal)) : !isSignal(p.by)) return bad('shape', `${at}.by is a signal or two: ${SIGNALS.join(', ')}, param.<name>`);
  if (!Array.isArray(p.clips) || p.clips.length < 2 || p.clips.length > MAX_BLEND) return bad('shape', `${at}.clips is 2 to ${MAX_BLEND} [key, clip] rows`);
  let last = -Infinity;
  for (const row of p.clips) {
    if (!Array.isArray(row) || row.length !== 2 || typeof row[1] !== 'string' || !CLIP_RE.test(row[1])) return bad('shape', `${at}.clips rows are [key, clip name]`);
    if (two) { if (!nums(row[0], 2)) return bad('shape', `${at}.clips keys are [a, b] for a two-signal blend`); }
    else { if (!isNum(row[0]) || Math.abs(row[0]) > LIM) return bad('shape', `${at}.clips keys are numbers`); if (row[0] <= last) return bad('shape', `${at}.clips keys rise strictly ([0, 'idle'], [2, 'walk'], …)`); last = row[0]; }
  }
  return null;
}
const bad = (code, reason, fix = '', didYouMean = null) => ({ code, reason, fix, ...(didYouMean?.length ? { didYouMean } : {}) });

const D2R = Math.PI / 180, NECK = { yaw: [-110, 110], pitch: [-60, 70] };
/** Where a seated head is turned, in its seat's frame: {yaw, pitch} in radians. body: the seat (bodyOf). aim: what the
 *  sitter's screen says (presence seat.in {aimYaw, aimPitch}), held to what the seat and a neck allow. A seat that locks
 *  the view: straight ahead. No aim said: null, nobody knows. What everyone draws and what an agent is faced by. */
export function seatLook(body, aim) {
  if (body.input.look === 'locked') return { yaw: 0, pitch: 0 };
  if (!isNum(aim?.aimYaw)) return null;
  const held = (r, n, v) => Math.min(Math.min(r[1], n[1]) * D2R, Math.max(Math.max(r[0], n[0]) * D2R, v));
  return { yaw: held(body.look.yaw, NECK.yaw, Math.atan2(Math.sin(aim.aimYaw), Math.cos(aim.aimYaw))), pitch: held(body.look.pitch, NECK.pitch, aim.aimPitch ?? 0) };
}

/** Which way somebody looks, a yaw in radians, or null when nobody can tell: a headset's head; on a seat, the seat's
 *  direction and the head's on it (seatLook), but for a body that comes through an agent server, which doesn't say where
 *  its head is; else the way the body faces. p: their pose. seat: {station, yaw: the way it faces, null when unknown}, or null. */
export function lookYaw(p, seat = null) {
  if (!p || p.clip === 'ragdoll' || readBodyMode(p) === 'lie') return null;
  const own = isNum(p.yaw) ? p.yaw : null, head = qNorm(p.xr?.h);
  if (head && own !== null) return own + qHeading(head);
  if (!seat) { const q = qNorm(p.q); return q ? qHeading(q) : own; }
  const b = p.via === 'mcp' ? null : bodyOf(seat.station), look = b && seatLook(b, p.seat?.in), at = seat.yaw ?? own;
  return !look || at === null ? null : at + look.yaw;
}

/** A seat named in a presence frame, as a socket id: {to: <socket id>} passes; the old frame {to: <host>, slot} (one
 *  release: clients from before sockets were entities) names the host's socket child of that name. `world` is a fold
 *  state or a view (its entities' c, or the view's flat record). Null when there is no such socket. */
export function resolveSeat(world, seat) {
  const E = world?.entities ?? {}; const C = (id) => E[id]?.c ?? E[id] ?? null; const sk = (c) => (isObj(c?.socket) ? c.socket : null);
  if (!isObj(seat) || typeof seat.to !== 'string') return null;
  if (sk(C(seat.to))) return { to: seat.to };
  if (typeof seat.slot !== 'string') return null;
  const kid = Object.keys(E).find((k) => sk(C(k))?.name === seat.slot && (C(k)?.parent?.to ?? E[k]?.parent?.to) === seat.to);
  return kid ? { to: kid } : null;
}

/** What a socket is for, read from what it has (never stored): a station if it has one, a snap point if accepts, else
 *  an attach point. `c` is the socket's record (a fold `c` or a view's `comp`). */
export const socketRole = (c) => (isObj(c?.station) && !isRedacted(c.station) ? 'station' : Array.isArray(c?.socket?.accepts) ? 'snap' : 'attach');
/** A host's sockets, as its socket children: [{id, name, sock, station}] in `kids` order. `kids(host)`
 *  lists a thing's child ids; `rec(id)` is a record's components (a fold `c`, or a view's `comp`). A socket switched off
 *  on its own is a closed seat: not listed. The one reader every client and agent surface shares (the authority's own is
 *  authority/sockets.js socketsOf, over its children index). */
export function socketsUnder(host, kids, rec, { all = false } = {}) {
  const out = [];
  for (const k of kids(host) ?? []) { const c = rec(k); if (isObj(c?.socket) && (all || c.disabled !== true)) out.push({ id: k, name: c.socket.name, sock: c.socket, station: isObj(c.station) ? c.station : null }); }
  return out;
}
/** …in a world: a fold state's or a view's `entities` ({id: {c}} or the view's flat {id: {socket?, parent?, …}}). O(things): readers that ask
 *  for many hosts build their own children index and call socketsUnder. */
export function socketsIn(entities, host, opts) {
  const E = entities ?? {}; const recC = (k) => E[k]?.c ?? E[k] ?? null; const up = (k) => E[k]?.c?.parent?.to ?? E[k]?.parent?.to;
  return socketsUnder(host, (h) => Object.keys(E).filter((k) => up(k) === h), recC, opts);
}
/** One line saying what a body does at a socket, for anyone reading it as text (the agent process's look, the sit reply).
 *  forAgent: the MCPL server reads it, so the way off is the agent's own (vacate, or a move; vacate {escape: true} past a
 *  seat that holds you), not a person's controls (X, get up, jump: no agent has them). */
export function describeBody(slot, b, { forAgent = false } = {}) {
  if (!b) return `${slot}: an attach point (things only)`;
  const pose = typeof b.pose === 'string' ? `holds ${nameWords(b.pose)}`
    : Array.isArray(b.pose?.clips) ? `blends ${b.pose.clips.map((r) => nameWords(r[1])).join('/')} by ${[].concat(b.pose.by).map((x) => nameWords(x)).join('+')}`
    : b.pose?.time === 'phase' ? `plays ${nameWords(b.pose.clip)} in step with its motion` : `holds ${nameWords(b.clip)}`;
  const bits = [pose, b.anchor === 'surface' ? 'seated on its surface (by the body\'s seat profile)' : `${b.anchor} on the socket`];
  const menu = Object.keys(b.poses ?? {}); if (menu.length) bits.push(`poses: ${menu.map((x) => nameWords(x)).join(', ')}${b.sync ? ` (in step with the ${nameWords(b.sync)} group)` : ''}`);
  const limbs = Object.keys(b.reach ?? {}); if (limbs.length) bits.push(`${limbs.join(' and ')} on the thing`);
  if (b.input.move === 'drive') bits.push('drives it (movement is throttle/steer)'); else if (b.input.move === 'walk') bits.push('movement shapes your pose');
  if (b.input.look === 'locked') bits.push('view locked forward'); else if (b.look.limited) bits.push(`head turns ${b.look.yaw[0]}…${b.look.yaw[1]}°`);
  if (b.enter || b.approach) bits.push(`gets on${b.approach ? ' from its approach point' : ''}${b.enter ? ` with ${nameWords(b.enter)}` : ''}`);
  if (forAgent) bits.push(b.leaveBy === 'script' ? 'lets you go when the world does (vacate {escape: true} gets you up anyway)' : 'vacate, or a move, gets you off');
  else bits.push(b.leaveBy === 'script' ? `lets you go when the world does (hold ${keyLabel('leave')} to get up anyway)` : b.leaveBy === 'menu' ? 'get up explicitly to leave' : b.leaveBy === 'jump' ? 'jump or get up to leave' : 'walk or get up to leave');
  if (b.fromSeat) bits.push('you can move here from another seat');
  if (b.who) bits.push(`${whoWords(b.who)} only`);
  return `${slot}: ${nameWords(b.action)} (${bits.join('; ')})`;
}
