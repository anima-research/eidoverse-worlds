/** @typedef {[number, number, number]} P3 */
/** @typedef {{min:P3, max:P3}} Box */
/** @typedef {'walk'|'fly'|'swim'|'drive'} Mode */
/** @typedef {{
 *   floorAt?:(x:number, z:number, y:number)=>number,   // the floor under (x, z) for a body whose feet are at y; NaN/undefined = unknown (keep y)
 *   blocked?:(box:Box, step:{from:P3, to:P3})=>any,    // truthy (an id, say) when a body in `box` would be inside something solid
 * }} MoverEnv */
/** @typedef {{pos:P3, moved:number, blocked:null|{by:any, top?:number}}} StepResult */

export const MOVER = Object.freeze({
  modes: Object.freeze(["walk", "fly", "swim", "drive"]),
  walk: Object.freeze({
    speed: 1.55,
    run: 4.0,
    creep: 0.55,
    ease: 10,
    stop: Infinity,   // m/s², how fast the legs shed or turn their own speed: at once
  }),
  body: Object.freeze({
    radius: 0.2,
    height: 1.7,
    step: 0.4,       // what every walker steps up onto without climbing: stairs, kerbs, doorsteps, and not a chair (0.45)
    clear: 0.8,      // what is lower than this never stops a body for the authority, nor a surface with no sides anybody: the walker's own colliders judge it
  }),
  track: Object.freeze({
    speed: 6,
    cap: 4,
    spawnR: 2,
    sweep: 0.05,
  }),
  // a body's own fall, not a thing's: things fall at the physics engine's 9.81, and this is why a jump doesn't float
  fall: Object.freeze({
    gravity: 16,
    max: 40,
  }),
  // a speed the legs didn't make (a fall's, a flight's, a seat's), once the feet are down
  carry: Object.freeze({
    brake: 20,      // m/s²
    stumble: 12,    // m/s along the ground at touchdown, past which a body goes down
  }),
  air: Object.freeze({
    steer: 8,       // m/s²
  }),
  jump: Object.freeze({
    speed: 5.6,
    coyote: 0,   // s after leaving the ground that a jump still counts
  }),
  arrive: Object.freeze({
    tolerance: 0.01,
    max: 0.4,
  }),
  swim: Object.freeze({
    speed: 0.9,
    run: 1.5,
    at: 0.75,
    climb: 0.5,
    dive: 1.4,
    fast: 1.65,
    buoy: 0.16,
    latch: 0.12,
    ease: 5,
    deep: 1.3,
  }),
});

/** The authority's name for the body's track numbers: the same numbers as MOVER, under the names authority.js uses. */
export const TRACK = Object.freeze({
  speed: MOVER.track.speed, cap: MOVER.track.cap, spawnR: MOVER.track.spawnR,
  step: MOVER.body.step, radius: MOVER.body.radius, height: MOVER.body.height,
});

const clampScale = (u) => (typeof u === "number" && Number.isFinite(u) ? Math.min(2, Math.max(0.5, u)) : 1);
/** A body's size as every caller reads it (clamped to 0.5–2, the size slider's range; a non-number is 1). */
export const bodyScale = clampScale;

/** Walking speed for the flags a caller holds: run outranks creep; the stride grows with the body. */
export function walkSpeed({ run = false, creep = false, scale = 1 } = {}) {
  const w = MOVER.walk;
  return (run ? w.run : creep ? w.creep : w.speed) * clampScale(scale);
}

/** The VR stick's speed: half deflection is a walk, full is a run, ramping between. */
export function stickSpeed(mag, scale = 1) {
  const m = Math.min(1, Math.max(0, mag)), w = MOVER.walk;
  return (m <= 0.5 ? w.speed * (m / 0.5) : w.speed + (w.run - w.speed) * ((m - 0.5) / 0.5)) * clampScale(scale);
}

/** A client's speed easing toward `target` over `dt` (the walk→idle coast and the start-up ramp). */
export function easeSpeed(prev, target, dt) {
  const k = 1 - Math.exp(-MOVER.walk.ease * dt);
  const v = prev + (target - prev) * k;
  return v < 0.02 ? 0 : v;
}

const toward = (v, to, by) => { const dx = to[0] - v[0], dz = to[1] - v[1], d = Math.hypot(dx, dz); return !(d > by) ? [to[0], to[1]] : [v[0] + dx / d * by, v[1] + dz / d * by]; };
/** Faster along the ground than `top`, the fastest the legs go here: a speed the body brought with it. (The slack is for a
 *  velocity measured from the ground covered.) */
export const isCarried = (v, top) => Math.hypot(v[0], v[1]) > top + 1e-3;
/** THE GROUND LAW: one step of the velocity along the ground, [vx, vz]. Up to `top` the legs own it, and it is what they
 *  make (`legs`), reached at `stop`. Past it, it keeps its direction and brakes down to `top`. */
export function groundVel(v, legs, { top, dt, law = MOVER, brake = law.carry.brake, stop = law.walk.stop }) {
  if (!isCarried(v, top)) return toward(v, legs, stop * dt);
  const h = Math.hypot(v[0], v[1]), k = Math.max(top, h - brake * dt) / h;
  return [v[0] * k, v[1] * k];
}
/** THE AIR LAW: with nothing asked the velocity is kept; `wish` turns it by `steer`, never past the faster of the two. */
export function airVel(v, wish, { dt, law = MOVER, steer = law.air.steer }) {
  const asked = Math.hypot(wish[0], wish[1]); if (!asked) return [v[0], v[1]];
  const out = toward(v, wish, steer * dt), h = Math.hypot(out[0], out[1]), cap = Math.max(asked, Math.hypot(v[0], v[1]));
  return h > cap ? [out[0] * cap / h, out[1] * cap / h] : out;
}
/** What a step that set out at `v` really did, [dx, dz] metres in `dt`: slower where something stopped it, never faster (a
 *  push out of a wall isn't speed). */
export function velAfter(v, moved, dt) {
  if (!(dt > 0)) return [v[0], v[1]];
  const did = [moved[0] / dt, moved[1] / dt], h = Math.hypot(did[0], did[1]), k = h > 0 ? Math.min(1, Math.hypot(v[0], v[1]) / h) : 0;
  return [did[0] * k, did[1] * k];
}

/** The body as an axis-aligned box over its feet at p: from `clear` up to
 *  its height, `radius` either side. The authority tests this box against the world's solids.
 *  `level` (a water surface's y) is given while the WATER's rule holds for the step (floorStep's `swim`): a swimmer hauls
 *  out onto anything up to `climb` above the surface, so its box is the box of a body standing `clear` below that line:
 *  a quay higher than `climb` is a wall. */
export function bodyBox(p, scale = 1, level = null) {
  const s = clampScale(scale), r = MOVER.body.radius * s;
  const feet = level != null && Number.isFinite(level) ? level + (MOVER.swim.climb - MOVER.body.clear) * s : p[1];
  return { min: [p[0] - r, feet + MOVER.body.clear * s, p[2] - r], max: [p[0] + r, feet + MOVER.body.height * s, p[2] + r] };
}
/** Step height at `scale`: small avatars keep the full 0.4 m so standard stairs stay walkable; larger bodies step higher. */
export const stepFor = (scale = 1, law = MOVER) => law.body.step * Math.max(1, clampScale(scale));
/** The body's capsule for a client's collider pass: radius and height for its size. */
export function capsule(scale = 1) {
  const s = clampScale(scale);
  return { r: MOVER.body.radius * s, tall: MOVER.body.height * s, step: stepFor(s) };
}

/** The floor rule, one line, every caller: a floor at `top` is walked onto when it is no more than a step above the
 *  feet at y (any floor below is stepped down onto). */
export const floorOk = (y, top, scale = 1) => top <= y + stepFor(scale) + 1e-9;

/** A ledge a body can climb onto with a mantle (the client's jump-at-a-wall): above a step, up to its height. */
export const canMantle = (reach, scale = 1) => { const s = clampScale(scale); return reach > stepFor(s) && reach <= MOVER.body.height * s; };

/** This close to the target (in the ground plane) is arrived. */
export function arrived(pos, target, tolerance = MOVER.arrive.tolerance) {
  return Math.hypot(target[0] - pos[0], target[1] - pos[2]) <= tolerance;
}
export function toleranceOf(t) {
  if (t === undefined || t === null) return MOVER.arrive.tolerance;
  return typeof t === "number" && Number.isFinite(t) && t >= 0 && t <= MOVER.arrive.max ? t : null;
}

/** The metres a tracked body may cover now: its bucket refilled at the track's speed since its last accepted step,
 *  never over the cap. `prev` is the tokens it had (absent = full); `elapsedMs` since then; `factor` a speed volume's × the body's size (× both; the authority's move). */
export function tokensAfter(prev, elapsedMs, factor = 1) {
  const t = MOVER.track, k = Math.max(1, volumeFactor(factor));
  return Math.min(t.cap * k, (typeof prev === "number" ? prev : t.cap) + t.speed * k * Math.max(0, elapsedMs) / 1000);
}
/** The points at which a step from `from` to `to` is tested for solids: every `sweep` metres, ending at `to`
 *  (never `from`: a body already inside something may walk out of it). */
export function sweep(from, to, spacing = MOVER.track.sweep) {
  const n = Math.max(1, Math.ceil(Math.hypot(to[0] - from[0], to[1] - from[1], to[2] - from[2]) / spacing));
  const out = [];
  for (let k = 1; k <= n; k++) out.push(from.map((v, i) => v + (to[i] - v) * k / n));
  return out;
}

const sm01 = (t) => (t <= 0 ? 0 : t >= 1 ? 1 : t * t * (3 - 2 * t));
/** Where a body stands in water of surface `level` over ground `ground`: {y, depth, swimming, speedFactor}. speedFactor
 *  is the wading drag (1 dry, ~0.5 chest-deep); null when swimming (the stroke has its own speeds). `level` null = dry. */
export function waterStance(level, ground, height = MOVER.body.height) {
  if (level == null || !Number.isFinite(level)) return { y: ground, depth: 0, swimming: false, speedFactor: 1 };
  const depth = level - ground, floatY = level - floatDepth(height);
  if (ground < floatY) return { y: floatY, depth, swimming: true, speedFactor: null };
  const f = (depth > 0 ? depth : 0) / height;
  return { y: ground, depth, swimming: false, speedFactor: 1 - 0.5 * sm01((f - 0.08) / 0.67) };
}
/** How far under the surface a floating body's feet ride: `at` of its height (the chest at the surface). One number for
 *  waterStance, stepSwim's surface latch and the dive handover, so a diver coming up meets the float exactly. */
export const floatDepth = (height = MOVER.body.height) => MOVER.swim.at * height;

/** A physics-volume's speed factor as every mover reads it (componentspec physics-volume; zone.js speedFactorAt): a positive number, else 1. */
export const volumeFactor = (f) => (typeof f === "number" && Number.isFinite(f) && f > 0 ? f : 1);
/** One step of the three-dimensional swim; the caller substeps it for collision. `input`: {direction:[x,y,z] (any
 *  length; > 1 is clamped), dive?, rise?, fast?, height? (m; absent: MOVER.body.height)}. `water`: {speed (m/s), factor?
 *  (a physics-volume's), surfaceAt(x, z) → the surface's y now}. Idle swimmers drift up; diving releases the surface latch.
 *  → {pos, velocity, mode: 'swim' | 'surface'}. */
export function stepSwim(pos, velocity, input, water, dt) {
  const S = MOVER.swim, fin = (x, d) => (Number.isFinite(x) ? x : d);
  dt = Math.max(0, Math.min(0.1, fin(dt, 0)));
  const speed = fin(water.speed, S.speed) * volumeFactor(water.factor) * (input.fast ? S.fast : 1);
  const raw = Array.isArray(input.direction) && input.direction.length === 3 && input.direction.every(Number.isFinite) ? input.direction : [0, 0, 0];
  const length = Math.max(1, Math.hypot(raw[0], raw[1], raw[2]));
  const target = raw.map((v) => (v / length) * speed);
  if (!input.dive && !input.rise) target[1] += S.buoy;
  const blend = 1 - Math.exp(-S.ease * dt);
  const vel = velocity.map((v, i) => v + (target[i] - v) * blend);
  const next = pos.map((v, i) => v + vel[i] * dt);
  const H = typeof input.height === "number" && input.height > 0 ? input.height : MOVER.body.height;
  const surface = water.surfaceAt(next[0], next[2]) - floatDepth(H);
  let mode = "swim";
  if (!input.dive && next[1] >= surface - S.latch) { next[1] = surface; vel[1] = 0; mode = "surface"; }
  return { pos: next, velocity: vel, mode };
}

/** How much longer a metre takes here than on dry ground (a planner's price for water): 1 dry, ~2 chest-deep, ~1.7 swimming. */
export function waterCost(level, ground, height = MOVER.body.height) {
  const s = waterStance(level, ground, height);
  return s.swimming ? MOVER.walk.speed / MOVER.swim.speed : 1 / s.speedFactor;
}

/** THE FLOOR LAW for one step, shared by stepWalk and the authority's check of a move (the browser calls it only where
 *  water is involved; on dry ground its collider pass owns y). A body with feet at `y` on `ground0` in water of surface
 *  `level0` (null: dry) steps to where the floor is `f` and the water `level1`. → {y, stance, swim, blocked, level}:
 *    afloat at the new spot: the ground under the water is no ledge;
 *    afloat where it was: it hauls out onto anything up to `climb` above the surface; higher is a wall;
 *    on its feet: a floor up to a step above them (floorOk), else blocked {by: "ledge", top}. */
export function floorStep({ y, ground0 = y, level0 = undefined, f, level1 = level0, height = undefined, scale = 1 }) {
  const s = clampScale(scale), H = typeof height === "number" && height > 0 ? height : MOVER.body.height * s;
  const st0 = level0 !== undefined ? waterStance(level0, ground0, H) : null, st = level1 !== undefined ? waterStance(level1, f, H) : null;
  if (st?.swimming) return { y: st.y, stance: st, swim: true, blocked: null, level: level1 };
  if (st0?.swimming) {
    if (f > level0 + MOVER.swim.climb * s) return { y, stance: st0, swim: true, blocked: { by: "ledge", top: f }, level: level0 };
    return { y: f, stance: st ?? st0, swim: true, blocked: null, level: level0 };
  }
  if (!floorOk(y, f, scale)) return { y, stance: st0, swim: false, blocked: { by: "ledge", top: f }, level: null };
  return { y: f, stance: st, swim: false, blocked: null, level: null };
}

/** One stride of a walk. `dir` is a ground-plane direction [dx, dz] (any length; zero = stand); `gain` scales the stride
 *  (a client's eased speed as a fraction of the mover's); `cap` is the most this step may cover; `height` (m) is the
 *  body's measured stature (absent: the mover's for its `scale`; it moves only where water reaches, and so a wading stride, never a dry one).
 *  env.floorAt(x, z, y) → the floor under the new spot (absent: y is kept; more than a step up is a wall);
 *  env.blocked(box, step) → truthy when the body's box at the new spot is inside a solid;
 *  env.waterAt(x, z) → the water surface's y, or null (with it a step wades or swims; `stance` picks the renderer's clip);
 *  env.speedAt([x, y, z], mode) → a physics-volume's factor on the stride (absent: 1).
 *  → {pos, moved, blocked, stance}. Never mutates its inputs. */
export function stepWalk({ pos, dir, dt, run = false, creep = false, scale = 1, gain = 1, cap = Infinity, mode = "walk", height = undefined }, env = {}) {
  const here = [pos[0], pos[1], pos[2]];
  if (mode !== "walk") return { pos: here, moved: 0, blocked: { by: `mode:${mode}` }, stance: null };
  const len = Math.hypot(dir[0], dir[1]);
  if (!(len > 0) || !(dt > 0) || !(gain > 0)) return { pos: here, moved: 0, blocked: null, stance: null };
  const H = typeof height === "number" && height > 0 ? height : MOVER.body.height * clampScale(scale);
  const ground0 = env.floorAt ? env.floorAt(pos[0], pos[2], pos[1]) : NaN, g0 = Number.isFinite(ground0) ? ground0 : pos[1];
  const level0 = env.waterAt ? env.waterAt(pos[0], pos[2]) : undefined;
  const st0 = env.waterAt ? waterStance(level0, g0, H) : null;
  const s = clampScale(scale), dry = walkSpeed({ run, creep, scale }) * gain;
  const stroke = (q) => (q <= MOVER.walk.speed ? MOVER.swim.speed * (q / MOVER.walk.speed) : MOVER.swim.speed + (MOVER.swim.run - MOVER.swim.speed) * Math.min(1, (q - MOVER.walk.speed) / (MOVER.walk.run - MOVER.walk.speed)));
  const k = env.speedAt ? volumeFactor(env.speedAt(pos, st0?.swimming ? "swim" : "walk")) : 1;
  const d = Math.min(cap, (st0?.swimming ? stroke(dry / s) * s : dry * (st0?.speedFactor ?? 1)) * k * dt);
  if (!(d > 0)) return { pos: here, moved: 0, blocked: null, stance: st0 };
  const nx = pos[0] + (dir[0] / len) * d, nz = pos[2] + (dir[1] / len) * d;
  let ny = pos[1], stance = st0, boxLevel = st0?.swimming ? level0 : null;
  if (env.floorAt) {
    // the floor every 0.1 m along the stride: a long stride up a slope is no ledge
    const n = st0?.depth > 0 ? 1 : Math.max(1, Math.ceil(d / 0.1 - 1e-9)); let g = g0, lv = level0;
    for (let i = 1; i <= n; i++) {
      const x = i === n ? nx : pos[0] + (nx - pos[0]) * i / n, z = i === n ? nz : pos[2] + (nz - pos[2]) * i / n;
      const f = env.floorAt(x, z, ny); if (!Number.isFinite(f)) continue;
      const lv1 = env.waterAt ? env.waterAt(x, z) : undefined;
      const r = floorStep({ y: ny, ground0: g, level0: lv, f, level1: lv1, height: H, scale });
      if (r.blocked) return { pos: here, moved: 0, blocked: { ...r.blocked, at: [x, z] }, stance: st0 };
      ny = r.y; g = f; lv = lv1; if (r.stance) stance = r.stance; boxLevel = r.swim ? r.level : null;
    }
  }
  const to = [nx, ny, nz];
  if (env.blocked) { const hit = env.blocked(bodyBox(to, scale, boxLevel), { from: here, to }); if (hit) return { pos: here, moved: 0, blocked: { by: hit }, stance: st0 }; }
  return { pos: to, moved: d, blocked: null, stance };
}

/** A stride toward a target [x, z]: arrives (no move) within `tolerance`, else steps at most the distance left (and
 *  `room`, a permit's cap). → {pos, arrived, moved, yaw, blocked}; yaw is atan2(dx, dz), the renderers' heading. */
export function walkToward({ pos, target, dt, run = false, scale = 1, tolerance = MOVER.arrive.tolerance, room = Infinity, gain = 1, height = undefined }, env = {}) {
  const dx = target[0] - pos[0], dz = target[1] - pos[2], dist = Math.hypot(dx, dz);
  const yaw = dist > 0 ? Math.atan2(dx, dz) : null;
  if (dist <= tolerance) return { pos: [pos[0], pos[1], pos[2]], arrived: true, moved: 0, yaw, blocked: null };
  const r = stepWalk({ pos, dir: [dx, dz], dt, run, scale, gain, cap: Math.min(dist, room), height }, env);
  return { ...r, arrived: false, yaw };
}
