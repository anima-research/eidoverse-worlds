/** @typedef {'GROUND'|'LAUNCH'|'GLIDE'|'CLIMB'|'CIRCLE'|'PILOT'|'LEAF'|'RECOVER'|'LANDED'|'RAGDOLL'} Phase */
/** @typedef {'OPEN'|'FOLDED'|'LIMP'} Wings */
/** @typedef {'live'|'plan'|'reflex'} Mode */
/** @typedef {{x:number,y:number,z:number}} Vec3 */
/** @typedef {{t:number, kind:string, [k:string]:any}} FlightEvent */
/** @typedef {{
 *   phase:Phase, wings:Wings, mode:Mode, t:number,
 *   pos:Vec3, vel:Vec3, yaw:number, pitch:number, bank:number,
 *   airspeed:number, stamina:number, phaseT:number, leafV0:number,
 *   recoverAt:number|null,
 *   recoverPlan:{beatEnds:number, reopenEnds:number, ground:boolean}|null,
 *   flownAs:Phase, launchV:number, launchV0?:number, launchT?:number, launchNow?:number,
 *   lastEvent:{eventId:string|null, kind:string}|null,
 *   downEventId:string|null, recoveryGeneration:string|null,
 *   events:FlightEvent[], [k:string]:any
 * }} FlightState */
/** @typedef {{
 *   groundY?:(x:number,z:number)=>number,
 *   lift?:(x:number,y:number,z:number)=>number,
 *   input?:{bank?:number,pitch?:number,yawRate?:number,flap?:boolean,spoil?:boolean},
 *   consent?:{canLandAt:(flier:any,target:any)=>boolean},
 *   box?:{min:number[],max:number[]}|null
 * }} FlightEnv */

export { BREATH } from './breath.js';
import { BREATH } from './breath.js';

export const DEFAULT_CONFIG = {
  breath: BREATH,

  polar: {
    minSinkSpeed: 5.5,
    sinkAtMinSink: 5.5 / 12,
    minSpeed: 3,
    maxSpeed: 15,
    curvature: 3,
  },

  stamina: {
    pool: 100,
    climbPerMetre: 1,
    flapSustainPerSec: 2,
    refillGroundPerSec: 0.5,
    refillPerchPerSec: 2,
    refillAirPerSec: 0,
  },

  leaf: {
    period: BREATH,
    bankAmplitudeDeg: 35,
    lateralAmplitudeM: 0.8,
    dampingPerCycle: 0.08,
    dampingFloor: 0.35,
    terminalV: 2.5,
    spinUpTime: 0.9,
    yawPerBank: 0.55,
    pitchCoupling: 0.35,
  },

  recover: {
    finishBeat: true,
    reopenTime: 1.1,
    maxTotal: BREATH,
    minTotal: 0.35,
  },

  bounds: {
    softMargin: 8,
    groundClearance: 0.15,
  },

  pilot: {
    spoilSink: 2.5,
    flapClimb: 2.2,
    launchBoost: 9.0,
  },

  watchdogSec: 90,
};

/** Named leaf characters, so "too slow" is a word rather than a patch. `spec` is the authored default; `heavy` is a
 *  real-weight fall that still wanders and rolls; `brisk` sits between. The period shortens as the fall speeds up (from
 *  30 m a 12 m/s fall lasts 2.5 s, under one 3.4 s swing; heavy's 1.5 s gives it one and a half): the one place the
 *  body isn't on the breath. */
export const LEAF_PRESETS = {
  spec:  { terminalV: 2.5,  period: BREATH, lateralAmplitudeM: 0.8, bankAmplitudeDeg: 35, spinUpTime: 0.9 },
  brisk: { terminalV: 6.5,  period: 2.2,    lateralAmplitudeM: 1.1, bankAmplitudeDeg: 40, spinUpTime: 0.8 },
  heavy: { terminalV: 12.0, period: 1.5,    lateralAmplitudeM: 1.4, bankAmplitudeDeg: 45, spinUpTime: 0.7 },
};

/** Deep-merge a partial config over the defaults, REJECTING unknown keys and non-finite or out-of-range values (they
 *  throw here). A known key with no consumer (stamina.refillPerchPerSec, SPEC ONLY above) is still accepted. */
export function makeConfig(over = {}) {
  const out = JSON.parse(JSON.stringify(DEFAULT_CONFIG));
  const bad = [];
  for (const [k, v] of Object.entries(over)) {
    if (!(k in out)) { bad.push(`unknown section '${k}'`); continue; }
    if (v && typeof v === 'object' && !Array.isArray(v) && typeof out[k] === 'object') {
      for (const [k2, v2] of Object.entries(v)) {
        if (!(k2 in out[k])) { bad.push(`unknown key '${k}.${k2}'`); continue; }
        if (typeof out[k][k2] === 'number' && !Number.isFinite(v2)) {
          bad.push(`'${k}.${k2}' must be a finite number, got ${v2}`); continue;
        }
        out[k][k2] = v2;
      }
    } else {
      if (typeof out[k] === 'number' && !Number.isFinite(v)) {
        bad.push(`'${k}' must be a finite number, got ${v}`); continue;
      }
      out[k] = v;
    }
  }
  const R = [
    ['leaf.period', out.leaf.period, 0.05, 60],
    ['leaf.dampingPerCycle', out.leaf.dampingPerCycle, 0, 0.999],
    ['leaf.dampingFloor', out.leaf.dampingFloor, 0, 1],
    ['leaf.terminalV', out.leaf.terminalV, 0.01, 100],
    ['polar.minSpeed', out.polar.minSpeed, 0.1, out.polar.maxSpeed],
    ['polar.minSinkSpeed', out.polar.minSinkSpeed, out.polar.minSpeed, out.polar.maxSpeed],
    ['stamina.pool', out.stamina.pool, 0, 1e6],
    ['bounds.softMargin', out.bounds.softMargin, 0.01, 1e4],
  ];
  for (const [name, v, lo, hi] of R) {
    if (!(v >= lo && v <= hi)) bad.push(`'${name}' = ${v} is outside [${lo}, ${hi}]`);
  }
  if (bad.length) throw new Error(`flight config: ${bad.join('; ')}`);
  return out;
}

/** Sink rate (m/s, positive = descending) at a given airspeed: a parabola minimised at minSinkSpeed. Clamped to
 *  [minSpeed, maxSpeed]: below stall the caller is in R1 and should be recovering, not consulting a polar. */
export function sinkRate(cfg, airspeed) {
  const p = cfg.polar;
  const v = clamp(airspeed, p.minSpeed, p.maxSpeed);
  const k = p.sinkAtMinSink / (p.minSinkSpeed * p.minSinkSpeed);
  const d = v - p.minSinkSpeed;
  return p.sinkAtMinSink + k * d * d * p.curvature;
}

/** @returns {{speed:number, ratio:number, sink:number}} */
const _bestCache = new WeakMap();
export function bestGlide(cfg) {
  const hit = _bestCache.get(cfg);
  if (hit) return hit;
  const p = cfg.polar;
  let best = { speed: p.minSinkSpeed, ratio: 0, sink: 0 };
  for (let v = p.minSpeed; v <= p.maxSpeed; v += 0.01) {
    const r = v / sinkRate(cfg, v);
    if (r > best.ratio) best = { speed: v, ratio: r, sink: sinkRate(cfg, v) };
  }
  for (let stepSize = 0.005; stepSize > 1e-6; stepSize /= 2) {
    for (const dir of [-1, 1]) {
      const v = clamp(best.speed + dir * stepSize, p.minSpeed, p.maxSpeed);
      const r = v / sinkRate(cfg, v);
      if (r > best.ratio) best = { speed: v, ratio: r, sink: sinkRate(cfg, v) };
    }
  }
  _bestCache.set(cfg, best);
  return best;
}

/** Glide ratio (metres forward per metre down) at an airspeed. */
export function glideRatio(cfg, airspeed) {
  const v = clamp(airspeed, cfg.polar.minSpeed, cfg.polar.maxSpeed);
  return v / sinkRate(cfg, v);
}

/** Airspeed after one frame at a given pitch: nose down trades altitude for speed, nose up trades it back, so a stall
 *  is reachable by holding the nose up and R1 is a reflex that catches what the pilot did. PHYSICS, not input
 *  mapping, so it lives here. A hand-flown climb spends speed on it; a verb-flown one (mcpl/agent-flight.ts
 *  coursePilot) rises on added lift at level pitch, so spends none. */
export function airspeedAfter(cfg, airspeed, pitch, dt) {
  const p = cfg.polar;
  const g = 9.81;
  const accel = -Math.sin(pitch) * g * 0.55;
  const toward = (p.minSinkSpeed - airspeed) * 0.25;
  const v = airspeed + (accel + toward) * dt;
  return clamp(v, p.minSpeed * 0.6, p.maxSpeed);
}

/** How far this altitude (height over the ground) can carry you at best glide, in metres: `glide_to` beyond range
 *  lands SHORT of the target (T2), never rubber-banded to it. */
export function glideRange(cfg, altitude) {
  return Math.max(0, altitude) * bestGlide(cfg).ratio;
}

/** Attitude and velocity of a falling-leaf descent at elapsed time `t`.
 *  @returns {{bank:number, yawRate:number, pitch:number, vy:number, drift:number, beatPhase:number, envelope:number}}
 *    bank/pitch in radians, yawRate rad/s, vy m/s (negative = down),
 *    drift m/s lateral, beatPhase 0..1 through the current oscillation.
 */
export function leafAt(cfg, t, v0 = 0) {
  const L = cfg.leaf;
  const w = (2 * Math.PI) / L.period;

  const ratePerSec = -Math.log(Math.max(1e-9, 1 - L.dampingPerCycle)) / L.period;
  const floor = L.dampingFloor;
  const env = floor + (1 - floor) * Math.exp(-ratePerSec * t);

  const bank = (L.bankAmplitudeDeg * Math.PI / 180) * env * Math.sin(w * t);
  const yawRate = L.yawPerBank * bank;
  const pitch = L.pitchCoupling * bank;

  const k = 1 - Math.exp(-t / Math.max(1e-3, L.spinUpTime));
  const vy = -(Math.abs(v0) + (L.terminalV - Math.abs(v0)) * k);

  const drift = L.lateralAmplitudeM * w * env * Math.cos(w * t);

  const beatPhase = ((t % L.period) + L.period) % L.period / L.period;
  return { bank, yawRate, pitch, vy, drift, beatPhase, envelope: env };
}

/** Peak-to-peak lateral wander of the leaf's PATH, in metres, over its first `cycles` cycles (the spec's 1.2-1.8 m
 *  side to side): what an overlay shows beside the attitude. */
export function leafLateralSwing(cfg, cycles = 3, dt = 1 / 120) {
  let x = 0, lo = 0, hi = 0;
  const n = Math.round((cfg.leaf.period * cycles) / dt);
  for (let i = 0; i < n; i++) {
    x += leafAt(cfg, i * dt, 0).drift * dt;
    if (x < lo) lo = x;
    if (x > hi) hi = x;
  }
  return hi - lo;
}

/** Seconds from `t` until the current oscillation next crosses zero bank: "finish the current beat" (down-spec §3),
 *  so the wings reload as the swing comes back through level. Always in [0, period/2). */
export function beatRemaining(cfg, t) {
  const half = cfg.leaf.period / 2;
  const since = ((t % half) + half) % half;
  return since < 1e-9 ? 0 : half - since;
}

/** A fresh flight state. The caller owns this value; the integrator returns a
 *  new one each step and never mutates in place, so a replay from a snapshot
 *  is exact and a caller may keep history cheaply. */
/**
 * @param {Partial<FlightState>} [over]
 * @param {{stamina?:{pool?:number}}|null} [cfg]  bind the stamina pool to an effective config
 * @returns {FlightState}
 */
export function initialState(over = {}, cfg = null) {
  const pool = cfg?.stamina?.pool ?? DEFAULT_CONFIG.stamina.pool;
  return {
    phase: /** @type {Phase} */ ('GROUND'),
    wings: /** @type {Wings} */ ('OPEN'),
    mode: /** @type {Mode} */ ('live'),
    t: 0,
    pos: { x: 0, y: 0, z: 0 },
    vel: { x: 0, y: 0, z: 0 },
    yaw: 0, pitch: 0, bank: 0,
    airspeed: 0,
    stamina: pool,
    phaseT: 0,
    leafV0: 0,
    recoverAt: null,
    recoverPlan: null,
    lastEvent: null,
    flownAs: 'PILOT',
    launchV: 0,
    launchV0: 0, launchT: 0, launchNow: 0,
    downEventId: null,
    recoveryGeneration: null,
    events: [],
    ...over,
  };
}

/** Involuntary. Never enterable by verb (down-spec §4). Entering LEAF from the
 *  air; on the ground it is a ragdoll where you stand (down-spec §2). */
/**
 * @param {FlightState} state
 * @param {{eventId?:string, state?:string}} [ev]
 * @returns {FlightState}
 */
export function bodyDown(state, ev = {}) {
  const { eventId, state: kind = 'DOWN' } = ev;
  const s = { ...state, events: [] };
  if (s.phase === 'LEAF' || s.phase === 'RAGDOLL') return s;
  s.downEventId = eventId ?? null;
  s.lastEvent = { eventId: eventId ?? null, kind };
  s.wings = 'LIMP';
  s.mode = 'reflex';
  if (s.phase === 'PILOT' || s.phase === 'GLIDE') s.flownAs = s.phase;
  const airborne = s.pos.y > 0.5;
  s.phase = airborne ? 'LEAF' : 'RAGDOLL';
  s.phaseT = 0;
  s.leafV0 = Math.abs(s.vel.y);
  s.recoverAt = null; s.recoverPlan = null;
  s.events = [{ t: s.t, kind: airborne ? 'down.airborne' : 'down.grounded',
                eventId: eventId ?? null, altitude: s.pos.y }];
  return s;
}

/**
 * @param {FlightState} state
 * @param {{eventId?:string, recoveryGeneration?:string}} [ev]
 * @returns {FlightState}
 */
export function bodyRecovered(state, ev = {}) {
  const { eventId, recoveryGeneration } = ev;
  const s = { ...state, events: [] };
  if (s.phase !== 'LEAF' && s.phase !== 'RAGDOLL') return s;
  s.lastEvent = { eventId: eventId ?? null, kind: 'RECOVERED' };
  s.recoveryGeneration = recoveryGeneration ?? null;
  s.recoverAt = s.t;
  if (s.phase === 'RAGDOLL') {
    s.phase = 'RECOVER';
    s.phaseT = 0;
    s.recoverPlan = { beatEnds: 0, reopenEnds: BREATH, ground: true };
    s.events = [{ t: s.t, kind: 'recover.situp', eventId: eventId ?? null }];
    return s;
  }
  return s;
}

/**
 * @param {object} cfg          from makeConfig()
 * @param {FlightState} state   from initialState() or a previous step
 * @param {number} dt           fixed timestep, seconds
 * @param {FlightEnv} [env]
 * @returns {FlightState}
 */
export function step(cfg, state, dt, env = {}) {
  const s = { ...state, pos: { ...state.pos }, vel: { ...state.vel }, events: [] };
  const groundY = env.groundY ?? (() => 0), box = boxOf(env.box);
  s.t += dt;
  s.phaseT += dt;

  switch (s.phase) {
    case 'LEAF':      stepLeaf(cfg, s, dt, groundY, box); break;
    case 'RECOVER':   stepRecover(cfg, s, dt, groundY, box); break;
    case 'GLIDE':     stepGlide(cfg, s, dt, env); break;
    case 'PILOT':     stepPilot(cfg, s, dt, env); break;
    case 'RAGDOLL': break;
    case 'GROUND':
    case 'LANDED':    stepGround(cfg, s, dt); break;
    default:          break;
  }
  return s;
}

function stepPilot(cfg, s, dt, env) {
  const groundY = env.groundY ?? (() => 0), box = boxOf(env.box);
  const inp = env.input || { bank: 0, pitch: 0, yawRate: 0, flap: false, spoil: false };
  s.bank = inp.bank ?? 0;
  s.pitch = inp.pitch ?? 0;
  s.yaw += (inp.yawRate ?? 0) * dt;

  s.airspeed = airspeedAfter(cfg, s.airspeed || bestGlide(cfg).speed, s.pitch, dt);

  if (s.airspeed < cfg.polar.minSpeed) {
    s.pitch = Math.min(s.pitch, -0.25);
    s.airspeed = cfg.polar.minSpeed;
    if (s.mode !== 'reflex') s.events.push({ t: s.t, kind: 'reflex.r1_stall' });
  }

  const lift = env.lift ? env.lift(s.pos.x, s.pos.y, s.pos.z) : 0;
  let sink = sinkRate(cfg, s.airspeed);
  if (inp.spoil) sink += (cfg.pilot?.spoilSink ?? 2.5);

  let climb = 0;
  if (inp.flap && s.stamina > 0) {
    climb = cfg.pilot?.flapClimb ?? 2.2;
    s.stamina = Math.max(0, s.stamina - cfg.stamina.flapSustainPerSec * dt);
    if (s.stamina === 0) s.events.push({ t: s.t, kind: 'winded' });
  }

  if (s.launchV > 0.01 || (s.launchT ?? 0) > 0) {
    s.launchT = (s.launchT ?? 0) + dt;
    const spool = 1 - Math.exp(-s.launchT / 0.55);
    const fade = Math.exp(-Math.max(0, s.launchT - 1.2) / 1.4);
    // the vertical speed the body took off with fades as the launch comes in: no step at the door
    s.launchNow = (s.launchV0 ?? s.launchV) * spool * fade + (s.launchCarry ?? 0) * (1 - spool);
    if (s.launchNow < 0.02 && s.launchT > 1.2) { s.launchV = 0; s.launchT = 0; s.launchNow = 0; }
  } else s.launchNow = 0;
  s.vel.y = -sink + lift + climb + (s.launchNow || 0);
  s.vel.x = Math.cos(s.yaw) * s.airspeed;
  s.vel.z = Math.sin(s.yaw) * s.airspeed;
  s.pos.x += s.vel.x * dt;
  s.pos.y += s.vel.y * dt;
  s.pos.z += s.vel.z * dt;

  bounds(cfg, s, dt, box);
  groundContact(cfg, s, groundY,false);
}

function bounds(cfg, s, dt, box) {
  if (!box) return;
  const b = cfg.bounds, m = Math.max(1e-6, b.softMargin);
  const limp = s.wings === 'LIMP';

  const over = Math.max(box.min[0] + b.softMargin - s.pos.x, s.pos.x - (box.max[0] - b.softMargin),
    box.min[2] + b.softMargin - s.pos.z, s.pos.z - (box.max[2] - b.softMargin));
  if (over > 0 && !limp) {
    const inward = Math.atan2((box.min[2] + box.max[2]) / 2 - s.pos.z, (box.min[0] + box.max[0]) / 2 - s.pos.x);
    s.yaw += angleTo(s.yaw, inward) * Math.min(1, 1.5 * Math.min(1, over / m) * dt);
    if (!s._boundNote) { s.events.push({ t: s.t, kind: 'reflex.r3_bounds', at: [s.pos.x, s.pos.z] }); s._boundNote = 1; }
  } else if (over <= 0) s._boundNote = 0;

  const ceiling = box.max[1], soft = ceiling - b.softMargin;
  if (s.pos.y > soft && s.vel.y > 0 && !limp) {
    const k = Math.min(1, (s.pos.y - soft) / m);
    s.vel.y *= (1 - k);
    if (!s._ceilNote) { s.events.push({ t: s.t, kind: 'reflex.r3_ceiling', altitude: s.pos.y }); s._ceilNote = 1; }
  } else if (s.pos.y <= soft) s._ceilNote = 0;
  if (s.pos.y > ceiling) { s.pos.y = ceiling; if (s.vel.y > 0) s.vel.y = 0; }
}
/** A world's bounds as flight reads them ({min, max} of finite vec3s), else null. */
export function boxOf(B) { const ok = (a) => Array.isArray(a) && a.length === 3 && a.every(Number.isFinite);
  return B && ok(B.min) && ok(B.max) ? B : null; }
/** The ceiling a flier meets under these bounds: their top, else none (Infinity). */
export const ceilingOf = (B) => boxOf(B)?.max[1] ?? Infinity;

function angleTo(from, to) {
  let d = to - from;
  while (d > Math.PI) d -= 2 * Math.PI;
  while (d < -Math.PI) d += 2 * Math.PI;
  return d;
}

function stepLeaf(cfg, s, dt, groundY, box) {
  const a = leafAt(cfg, s.phaseT, s.leafV0);
  s.bank = a.bank; s.pitch = a.pitch;
  s.yaw += a.yawRate * dt;
  s.vel.y = a.vy;
  s.vel.x = -Math.sin(s.yaw) * a.drift;
  s.vel.z = Math.cos(s.yaw) * a.drift;
  bounds(cfg, s, dt, box);
  s.pos.x += s.vel.x * dt;
  s.pos.y += s.vel.y * dt;
  s.pos.z += s.vel.z * dt;

  if (s.recoverAt != null && !s.recoverPlan) {
    const beat = cfg.recover.finishBeat ? beatRemaining(cfg, s.phaseT) : 0;
    let total = beat + cfg.recover.reopenTime;
    total = clamp(total, cfg.recover.minTotal, cfg.recover.maxTotal);
    const beatEnds = Math.min(beat, Math.max(0, total - 0.05));
    s.recoverPlan = { beatEnds: s.phaseT + beatEnds, reopenEnds: s.phaseT + total, ground: false };
    s.events.push({ t: s.t, kind: 'recover.begin', altitude: s.pos.y,
                    beatWait: beatEnds, total });
  }
  if (s.recoverPlan && s.phaseT >= s.recoverPlan.reopenEnds) {
    s.phase = s.flownAs === 'PILOT' ? 'PILOT' : 'GLIDE';
    s.wings = 'OPEN'; s.mode = 'live';
    s.bank = 0; s.pitch = 0;
    s.phaseT = 0; s.recoverPlan = null;
    s.airspeed = Math.max(cfg.polar.minSpeed, bestGlide(cfg).speed * 0.8);
    s.events.push({ t: s.t, kind: 'recover.airborne', altitude: s.pos.y,
                    recoveryGeneration: s.recoveryGeneration });
  }

  groundContact(cfg, s, groundY,true);
}

function stepRecover(cfg, s, dt, groundY, box) {
  if (s.phaseT >= (s.recoverPlan?.reopenEnds ?? BREATH)) {
    s.phase = 'GROUND';
    s.wings = 'OPEN'; s.mode = 'live';
    s.bank = 0; s.pitch = 0;
    s.phaseT = 0; s.recoverPlan = null;
    s.events.push({ t: s.t, kind: 'recover.stood' });
  }
}

function stepGlide(cfg, s, dt, env) {
  const groundY = env.groundY ?? (() => 0), box = boxOf(env.box);
  const lift = env.lift ? env.lift(s.pos.x, s.pos.y, s.pos.z) : 0;
  const sink = sinkRate(cfg, s.airspeed || bestGlide(cfg).speed);
  s.vel.y = -sink + lift;
  s.vel.x = Math.cos(s.yaw) * (s.airspeed || bestGlide(cfg).speed);
  s.vel.z = Math.sin(s.yaw) * (s.airspeed || bestGlide(cfg).speed);
  bounds(cfg, s, dt, box);
  s.pos.x += s.vel.x * dt;
  s.pos.y += s.vel.y * dt;
  s.pos.z += s.vel.z * dt;
  groundContact(cfg, s, groundY,false);
}

function stepGround(cfg, s, dt) {
  const r = cfg.stamina.refillGroundPerSec;
  s.stamina = Math.min(cfg.stamina.pool, s.stamina + r * dt);
}

function groundContact(cfg, s, groundY, ragdoll) {
  const gy = groundY(s.pos.x, s.pos.z);
  if (s.pos.y - gy > cfg.bounds.groundClearance) { s.launchClear = true; return; }
  // taking off, the feet hold the body up until its wings do: that's no landing
  if (s.launchClear === false && !ragdoll && s.launchV > 0) { s.pos.y = Math.max(s.pos.y, gy); s.vel.y = Math.max(0, s.vel.y); return; }
  const impactV = Math.abs(s.vel.y);
  const impactSpeed = Math.hypot(s.vel.x, s.vel.y, s.vel.z);
  s.pos.y = gy;
  s.vel = ragdoll ? { x: 0, y: 0, z: 0 } : { x: s.vel.x, y: 0, z: s.vel.z };   // a landing hands its speed along the ground on
  if (ragdoll) {
    s.phase = 'RAGDOLL'; s.wings = 'LIMP'; s.mode = 'reflex';
    s.events.push({ t: s.t, kind: 'ground.ragdoll',
                    impactV, impactSpeed, entrySink: s.leafV0,
                    eventId: s.downEventId });
  } else {
    s.phase = 'LANDED'; s.mode = 'live';
    s.events.push({ t: s.t, kind: 'ground.landed', impactV, impactSpeed });
  }
  s.phaseT = 0;
}

/** fold_down (spec §1): "wings fold; GROUNDS the flier. The vigil posture costs the sky." ON THE GROUND ONLY: folding
 *  is choosing to stand watch, not an air brake, so a body in the air is told to land first. Unfolding is an explicit
 *  act (§1): take_off never does it for you. */
export function foldDown(cfg, state) {
  const s = { ...state, pos: { ...state.pos }, vel: { ...state.vel }, events: [] };
  if (s.phase !== 'GROUND' && s.phase !== 'LANDED') {
    const reason = s.wings === 'LIMP'
      ? `you're not on your feet (${s.phase.toLowerCase()}); you can fold them once you're standing again`
      : `airborne (${s.phase.toLowerCase()}); wings fold only on the ground, so land first`;
    s.events.push({ t: s.t, kind: 'fold.refused', reason });
    return s;
  }
  if (s.wings === 'LIMP') {
    s.events.push({ t: s.t, kind: 'fold.refused', reason: "your wings are limp; you can fold them once you're standing again" });
    return s;
  }
  if (s.wings === 'FOLDED') {
    s.events.push({ t: s.t, kind: 'fold.refused', reason: 'already folded' });
    return s;
  }
  s.wings = 'FOLDED';
  s.events.push({ t: s.t, kind: 'wings.folded' });
  return s;
}

export function unfold(cfg, state) {
  const s = { ...state, pos: { ...state.pos }, vel: { ...state.vel }, events: [] };
  if (s.wings !== 'FOLDED') {
    const reason = s.wings === 'LIMP'
      ? "they're limp, not folded; they open again once you've recovered"
      : 'already open';
    s.events.push({ t: s.t, kind: 'unfold.refused', reason });
    return s;
  }
  s.wings = 'OPEN';
  s.events.push({ t: s.t, kind: 'wings.open' });
  return s;
}

/** take_off (spec §1): ground -> air. Refuses on FOLDED wings (unfolding is explicit) and LIMP ones. Costs boost ×
 *  climbPerMetre from the stamina pool up front, whatever height the launch then gains. The boost is a jump-launch (cfg.pilot.launchBoost, shaped in stepPilot).
 *  `vel` {x, y, z}: how the body was moving. It leaves from where it is, heading the way it went and as fast (never under
 *  best glide), still rising or falling as it was. */
export function takeOff(cfg, state, { launchSpeed = null, boost = null, groundY = null, vel = { x: 0, y: 0, z: 0 } } = {}) {
  const s = { ...state, pos: { ...state.pos }, vel: { ...state.vel }, events: [] };
  boost = boost ?? cfg.pilot?.launchBoost ?? 9.0;
  if (s.wings === 'FOLDED') {
    s.events.push({ t: s.t, kind: 'takeoff.refused', reason: 'your wings are folded; unfold them first' });
    return s;
  }
  if (s.wings === 'LIMP') {
    s.events.push({ t: s.t, kind: 'takeoff.refused', reason: "you're limp; you can take off again once you've recovered" });
    return s;
  }
  if (s.phase !== 'GROUND' && s.phase !== 'LANDED') {
    s.events.push({ t: s.t, kind: 'takeoff.refused', reason: `already airborne (${s.phase.toLowerCase()})` });
    return s;
  }
  s.phase = 'PILOT'; s.mode = 'live';
  const run = Math.hypot(vel.x, vel.z);
  s.airspeed = launchSpeed ?? clamp(run, bestGlide(cfg).speed, cfg.polar.maxSpeed);
  if (run > 0.5) s.yaw = Math.atan2(vel.z, vel.x);
  s.pos.y = Math.max(s.pos.y, groundY ?? 0);
  s.launchCarry = vel.y + sinkRate(cfg, s.airspeed); s.launchClear = false;
  s.launchV = boost; s.launchV0 = boost; s.launchT = 0;
  s.bank = 0; s.pitch = 0;
  s.phaseT = 0;
  s.stamina = Math.max(0, s.stamina - boost * cfg.stamina.climbPerMetre);
  s.events.push({ t: s.t, kind: 'took off', altitude: s.pos.y });
  return s;
}

/** The always-deny default. A caller that forgets to inject a consent
 *  provider gets refusal, not permission -- spec §1 land_at(person) is a HARD
 *  GATE and the failure mode of a missing dependency must be the safe one. */
export const denyAllConsent = {
  canLandAt: () => false,
};

/** Build a consent stub for tests: allow/deny, and revocable mid-descent. */
export function fakeConsent(initial = false) {
  let allowed = initial;
  return {
    canLandAt: () => allowed,
    grant() { allowed = true; },
    revoke() { allowed = false; },
  };
}

function clamp(v, lo, hi) { return v < lo ? lo : v > hi ? hi : v; }
