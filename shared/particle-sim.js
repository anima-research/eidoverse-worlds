// particlesim — the particle simulation every client runs for a `particles` effect: one emitter's particles, stepped on
// the CPU. Pure (no THREE, no DOM): the renderer (client/lib/realize/particle-fx.js) reads its arrays each frame, and
// test/protocol/describe-particles-check.ts steps it in bun.
//
// Ported from Godot Engine 4.7.2-stable, scene/3d/cpu_particles_3d.cpp (CPUParticles3D::_particles_process and
// _update_internal), commit ed1daf0bf001b61586d9930840f2f1394092c079 (see THIRD-PARTY.md, which points here for the list
// of changes). The module vocabulary is Godot's ParticleProcessMaterial's. What differs:
//   - `space` (Unity's simulationSpace; Godot's local_coords): local (our default, Unity's) rides its thing; world keeps a
//     particle where it was born, through the frame (setFrame) at birth, with radial and tangential about the emitter's
//     origin now (Godot's emission_xform), its accelerations × the frame's mean scale, and births along the emitter's way
//     inside a step (GPUParticles3D's interpolate). sim.pos is always in the emitter's frame (where its mesh draws);
//   - gravity alone is a WORLD vector: the renderer hands the sim its frame every frame (setFrame), which turns gravity into
//     the emitter's frame so a tipped brazier's smoke still rises; tangential's axis is the document's gravity as written, in the emitter's frame;
//   - no 2D (DISABLE_Z), no emission points, no attractors, no turbulence, no orbit velocity;
//   - `sphere` is uniform by VOLUME (cube root of the draw) with per-axis extents (an ellipsoid), where Godot crowds the centre;
//   - `velocity` may also be a per-axis box {min, max} beside Godot's cone (the Essentials launch from a box);
//   - a particle's own randoms are mulberry32, seeded per particle and cycle (Godot: PCG32); rand_from_seed and idhash are Godot's;
//   - hue variation applies without a curve, and the anim-offset curve isn't the angle curve (two slips in Godot's CPU path);
//   - every angle is radians (PROTOCOL §9.2); the arithmetic is Godot's with deg_to_rad dropped;
//   - four modules of our own applied at output, never fed back into the integration: drift (a slow sway), swirl (a small
//     circle with age), converge (the offset from the axis narrows over life: a flame's taper), flicker (alpha twinkles);
//   - GPUParticles3D's features, on the CPU here, and where each differs from Godot's:
//     emit() (emit_particle): the particle keeps its emitter's shape and launch draw about `at`, scaled by `scale`
//       (Godot skips the shape when a position is given), and ADDS velocity.inherit × emitterVelocity (Godot's
//       sub_emitter_keep_velocity replaces the velocity; inherit 1 is that case);
//     velocity.inherit (inherit_velocity_ratio): its source is emit()'s emitterVelocity, a sub-emitter's parent
//       particle, or a world-space emitter's own motion (as Unity and Godot: world space only; a jump carries none);
//     collision (collision_mode rigid | hide, Godot's bounce, friction and slide rule) against heightfield colliders
//       only, found anywhere along the step, and under a heightfield is inside it (as Godot's);
//     sub-emitters (sub_emitter_mode at_collision) as a list, fired after the response (a rigid parent's bounced
//       velocity, as Godot); a target is driven: born only from its sources;
//     stretched particles (stretchOf: Unity's freeform stretched billboard; Godot's align_y), length by on-screen speed;
//   - the quality share (sim.ratio) applies at birth, to the cycle's particles and emit()'s alike: a viewer on a low
//     tier simulates, collides and sub-emits fewer, not only draws fewer.
//
// Copyright (c) 2014-present Godot Engine contributors (see AUTHORS.md).
// Copyright (c) 2007-2014 Juan Linietsky, Ariel Manzur.
//
// Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated
// documentation files (the "Software"), to deal in the Software without restriction, including without limitation the
// rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit
// persons to whom the Software is furnished to do so, subject to the following conditions:
//
// The above copyright notice and this permission notice shall be included in all copies or substantial portions of the
// Software.
//
// THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE
// WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR
// COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR
// OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.
//
// The modifications in this file are part of eidoverse-worlds and are licensed under the AGPL-3.0 with it.

import { qRotate } from './rot.js';
import { mulberry32 } from './rand.js';
import { isNum, isFiniteVec3 } from './protocol/is.js';

const TAU = Math.PI * 2;
const DEG = Math.PI / 180;
const CMP_EPSILON = 0.00001;
export const MIN_SIZE = 0.005;

export function idhash(x) {
  x = Math.imul(((x >>> 16) ^ x) >>> 0, 0x45d9f3b) >>> 0;
  x = Math.imul(((x >>> 16) ^ x) >>> 0, 0x45d9f3b) >>> 0;
  return ((x >>> 16) ^ x) >>> 0;
}
/** Park–Miller minimal standard, as Godot's rand_from_seed: returns [value 0..1, next seed]. */
export function randFromSeed(seed) {
  let s = seed | 0; if (s === 0) s = 305420679;
  const k = Math.trunc(s / 127773);
  s = 16807 * (s - k * 127773) - 2836 * k;
  if (s < 0) s += 2147483647;
  const next = s >>> 0;
  return [(next % 65536) / 65535.0, next];
}
const lerp = (a, b, t) => a + (b - a) * t;

/** A piecewise-linear curve [[t, v], …] (t ascending in 0..1) sampled at x; null → 1 (Godot: no curve = 1). */
export function sampleCurve(c, x) {
  if (!c || !c.length) return 1;
  if (x <= c[0][0]) return c[0][1];
  for (let i = 1; i < c.length; i++) if (x <= c[i][0]) { const [ta, va] = c[i - 1], [tb, vb] = c[i]; return tb > ta ? lerp(va, vb, (x - ta) / (tb - ta)) : vb; }
  return c[c.length - 1][1];
}
/** A gradient [[t, 0xRRGGBB, alpha], …] at x → [r, g, b, a] (linear in sRGB components, as Godot's Gradient). */
export function sampleRamp(g, x, out = [1, 1, 1, 1]) {
  if (!g || !g.length) { out[0] = out[1] = out[2] = out[3] = 1; return out; }
  const rgba = (p) => [((p[1] >> 16) & 255) / 255, ((p[1] >> 8) & 255) / 255, (p[1] & 255) / 255, p[2] ?? 1];
  let a = g[0], b = g[0], t = 0;
  if (x <= g[0][0]) { a = b = g[0]; } else if (x >= g[g.length - 1][0]) { a = b = g[g.length - 1]; }
  else for (let i = 1; i < g.length; i++) if (x <= g[i][0]) { a = g[i - 1]; b = g[i]; t = b[0] > a[0] ? (x - a[0]) / (b[0] - a[0]) : 1; break; }
  const A = rgba(a), B = rgba(b);
  for (let k = 0; k < 4; k++) out[k] = lerp(A[k], B[k], t);
  return out;
}

export { qRotate };
const ORIGIN = Object.freeze([0, 0, 0]);
const CONTACT = 0.05;   // m: a resting particle farther than this off its surface has left it (a new landing is a new hit)
const JUMP_SPEED = 100;   // m/s: a world-space emitter moving faster than this between two steps jumped (it carries no velocity)
const norm3 = (v) => { const l = Math.hypot(v[0], v[1], v[2]); return l > 0 ? [v[0] / l, v[1] / l, v[2] / l] : [0, 0, 0]; };
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const M1 = [[0.299, 0.587, 0.114], [0.299, 0.587, 0.114], [0.299, 0.587, 0.114]];
const M2 = [[0.701, -0.587, -0.114], [-0.299, 0.413, -0.114], [-0.300, -0.588, 0.886]];
const M3 = [[0.168, 0.330, -0.497], [-0.328, 0.035, 0.292], [1.250, -1.050, -0.203]];
function hueRotate(rgb, ang) {
  if (!ang) return rgb;
  const c = Math.cos(ang), s = Math.sin(ang); const m = [0, 1, 2].map((j) => [0, 1, 2].map((k) => M1[j][k] + M2[j][k] * c + M3[j][k] * s));
  return [m[0][0] * rgb[0] + m[1][0] * rgb[1] + m[2][0] * rgb[2], m[0][1] * rgb[0] + m[1][1] * rgb[1] + m[2][1] * rgb[2], m[0][2] * rgb[0] + m[1][2] * rgb[1] + m[2][2] * rgb[2]];
}

function decodeRamp(g) {
  if (!g || !g.length) return null;
  const n = g.length, R = { n, t: new Float64Array(n), r: new Float64Array(n), g: new Float64Array(n), b: new Float64Array(n), a: new Float64Array(n) };
  g.forEach((p, i) => { R.t[i] = p[0]; R.r[i] = ((p[1] >> 16) & 255) / 255; R.g[i] = ((p[1] >> 8) & 255) / 255; R.b[i] = (p[1] & 255) / 255; R.a[i] = p[2] ?? 1; });
  return R;
}
function rampAt(R, x, out) {
  if (!R) { out[0] = out[1] = out[2] = out[3] = 1; return; }
  let i = 0, j = 0, t = 0; const n = R.n;
  if (x <= R.t[0]) { i = j = 0; } else if (x >= R.t[n - 1]) { i = j = n - 1; }
  else { for (j = 1; j < n; j++) if (x <= R.t[j]) break; i = j - 1; t = R.t[j] > R.t[i] ? (x - R.t[i]) / (R.t[j] - R.t[i]) : 1; }
  out[0] = R.r[i] + (R.r[j] - R.r[i]) * t; out[1] = R.g[i] + (R.g[j] - R.g[i]) * t; out[2] = R.b[i] + (R.b[j] - R.b[i]) * t; out[3] = R.a[i] + (R.a[j] - R.a[i]) * t;
}

/**
 * A stretched particle as the camera sees it (Unity's freeform stretched billboard): its velocity on the view plane
 * (right, up: unit vectors in the emitter's frame) turns the quad's +y along the motion, and its length is size ×
 * (length + velocity × that on-screen speed), capped at max. Head-on it draws round, never a sliver. out = [angle, ×length].
 */
export function stretchOf(vx, vy, vz, right, up, st, out = [0, 1]) {
  const a = vx * right[0] + vy * right[1] + vz * right[2], b = vx * up[0] + vy * up[1] + vz * up[2];
  const s = Math.hypot(a, b);
  out[0] = s > 1e-6 ? Math.atan2(-a, b) : 0;
  out[1] = Math.min(st.max, st.length + st.velocity * s);
  return out;
}

/**
 * A quad's two axes in the WORLD for render.mode (out: right, up; the quad spans size × each): billboard and stretched face
 * the camera (its right and up); horizontal (Unity's Horizontal Billboard) lies flat on the world's floor plane, its normal
 * world up; vertical (Unity's Vertical Billboard) stands on world up and turns about it to face the camera, so a head's
 * roll never tips it. camRight, camUp: the camera's, unit, world.
 */
export function quadAxes(mode, camRight, camUp, right = [1, 0, 0], up = [0, 1, 0]) {
  if (mode === 'horizontal') { right[0] = 1; right[1] = 0; right[2] = 0; up[0] = 0; up[1] = 0; up[2] = -1; return [right, up]; }
  if (mode === 'vertical') {
    const bx = camRight[1] * camUp[2] - camRight[2] * camUp[1], bz = camRight[0] * camUp[1] - camRight[1] * camUp[0];   // the camera's back, flat
    let rx = bz, rz = -bx, l = Math.hypot(rx, rz);   // world up × back
    if (l < 1e-6) { rx = camRight[0]; rz = camRight[2]; l = Math.hypot(rx, rz) || 1; }   // looking straight down: its right, flat
    right[0] = rx / l; right[1] = 0; right[2] = rz / l; up[0] = 0; up[1] = 1; up[2] = 0; return [right, up];
  }
  right[0] = camRight[0]; right[1] = camRight[1]; right[2] = camRight[2]; up[0] = camUp[0]; up[1] = camUp[1]; up[2] = camUp[2];
  return [right, up];
}

/**
 * The order to draw a sim's living particles in (render.sort), into `order` (a Uint32Array of n); returns how many.
 * index: slot order (Godot's draw_order default); distance (Unity's By Distance): farthest first, by the squared distance
 * |p − camPos|² in the WORLD (m: the emitter's world matrix, 16, column-major), never camera-space depth, so turning a
 * head (VR) never reorders them; oldest-in-front (Unity's Oldest in Front): the oldest drawn last, over the rest;
 * youngest-in-front: the youngest last. Only an alpha blend shows the difference.
 */
export function drawOrder(sim, sort, m, camPos, order, keys = new Float32Array(sim.amount)) {
  let k = 0; for (let i = 0; i < sim.amount; i++) if (sim.alive[i]) order[k++] = i;
  if (sort === 'index' || k < 2) return k;
  const P = sim.pos;
  for (let j = 0; j < k; j++) { const i = order[j];
    if (sort === 'distance') { const x = P[i * 3], y = P[i * 3 + 1], z = P[i * 3 + 2];
      const dx = m[0] * x + m[4] * y + m[8] * z + m[12] - camPos[0], dy = m[1] * x + m[5] * y + m[9] * z + m[13] - camPos[1], dz = m[2] * x + m[6] * y + m[10] * z + m[14] - camPos[2];
      keys[i] = -(dx * dx + dy * dy + dz * dz); }
    else keys[i] = sort === 'oldest-in-front' ? sim.age[i] : -sim.age[i]; }
  order.subarray(0, k).sort((a, b) => keys[a] - keys[b] || a - b);
  return k;
}

/**
 * One emitter's simulation. `em` is a RESOLVED emitter (shared/particle-effects.js resolveEmitter). Returns the sim:
 * step(dt) advances it, and these arrays hold what to draw (index i < amount): alive[i], pos[3i..], size[i], angle[i]
 * (rad), color[4i..] (rgba; rgb may exceed 1 for additive), frame[i] (flipbook frame, a float). setEmitting(on) stops or
 * restarts spawning. Structure of arrays, nothing allocated per particle per frame (except hueRotate's few small arrays).
 * For em.collision: `colliders` [{name, heightAt(x, z) → world y | null}] (Godot's heightfield colliders, in the WORLD:
 * setFrame gives the emitter's world matrix), and `onCollision(hit)` hears each impact {x, y, z (world), collider, size}
 * (an arrival: a particle resting on a collider is in contact, not hitting it again every step)
 * (Unity's collision messages; hit is reused, read it in the call).
 */
/** One effect's sims, linked as its emitters say: each `sub` to its targets, and every target (as written: em.driven) driven. */
export function linkSubEmitters(emitters, sims) {
  for (const [i, em] of emitters.entries()) {
    if (em.driven) sims[i]?.drive();
    if (em.sub?.length) sims[i]?.setSubEmitters(em.sub.map((x) => sims[x.emitter] ?? null));
  }
}

/** Can a running emitter become this one by its numbers alone (makeSim's retune)? What is given, named or listed is what it is made of. */
export function retunable(a, b) {
  if (typeof a === 'number' && typeof b === 'number') return true;
  if (a === null || b === null || typeof a !== 'object' || typeof b !== 'object') return a === b;
  const k = Object.keys(a); return Array.isArray(a) === Array.isArray(b) && k.length === Object.keys(b).length && k.every((x) => x in b && retunable(a[x], b[x]));
}

export function makeSim(em, { seed = 0, colliders = [], onCollision = null } = {}) {
  let n = em.spawn.amount | 0, cap = n;   // cap: the slots the arrays hold (retune may take fewer, or make more)
  const F64 = () => new Float64Array(n);
  let active = new Uint8Array(n), drawn = new Uint8Array(n), rest = new Uint8Array(n), pseed = new Uint32Array(n), emitted = new Uint8Array(n), pscale = F64().fill(1);   // emitted[i]: born by emit()
  let ox = F64(), oy = F64(), oz = F64(), vx = F64(), vy = F64(), vz = F64(), ptime = F64(), plife = F64();
  let angleRand = F64(), scaleRand = F64(), hueRand = F64(), animRand = F64(), c0 = F64(), c1 = F64(), c2 = F64(), pdrift = F64(), pphase = F64();
  const WORLD = em.space === 'world';   // Unity's simulationSpace World (Godot: local_coords off): particles stay where they were born
  let pk = WORLD ? F64().fill(1) : null, bx = WORLD ? F64() : null, bz = WORLD ? F64() : null;   // the frame's scale and origin at birth
  let startCol = em.color.initialRamp ? new Float64Array(n * 4) : null;
  let outR = new Float32Array(n), outG = new Float32Array(n), outB = new Float32Array(n), outA = new Float32Array(n), outSz = new Float32Array(n), outTv = new Float32Array(n);
  const sim = { amount: n, capacity: n, alive: new Uint8Array(n), pos: new Float32Array(n * 3), size: new Float32Array(n), angle: new Float32Array(n),
    color: new Float32Array(n * 4), frame: new Float32Array(n), vel: new Float32Array(n * 3), age: new Float32Array(n), clock: 0, emitting: true,
    active: false, time: 0, cycle: 0, started: false, finished: false,
    ratio: 1, dropped: 0, driven: false };   // ratio: the share born (quality); dropped: emits a full pool refused; driven: drive()
  const rgba = new Float64Array(4);
  let S, V, F, R, Z, C, SH, FB, lifetime, ramp, initRamp, dirN, bin, nrm, gN, gx, gy, gz, hueOn, RADIAL, INHERIT, COL, SUBS, BURSTS;
  /** What the document says, as the steps read it. */
  function read() {
    ({ spawn: S, velocity: V, forces: F, rotation: R, size: Z, color: C, shape: SH } = em); FB = em.render.flipbook; lifetime = S.lifetime; BURSTS = S.bursts ?? [];
    ramp = decodeRamp(C.ramp); initRamp = decodeRamp(C.initialRamp); hueOn = C.hue[0] !== 0 || C.hue[1] !== 0;
    const d0 = V.direction ?? [0, 1, 0], dl0 = Math.hypot(d0[0], d0[1], d0[2]); dirN = dl0 > 0 ? [d0[0] / dl0, d0[1] / dl0, d0[2] / dl0] : [0, 0, 1];
    bin = cross([0, 1, 0], dirN); if (bin[0] * bin[0] + bin[1] * bin[1] + bin[2] * bin[2] < 1e-8) bin = [0, 0, 1];
    bin = norm3(bin); nrm = cross(bin, dirN); gN = norm3(F.gravity); [gx, gy, gz] = F.gravity;
    RADIAL = V.radial[0] !== 0 || V.radial[1] !== 0; INHERIT = V.inherit ?? 0; COL = em.collision ?? null; SUBS = em.sub ?? [];
  }
  read();
  let base = (seed >>> 0);
  let alt = 0;
  const rs = () => { let s = alt | 0; if (s === 0) s = 305420679; const k = Math.trunc(s / 127773); s = 16807 * (s - k * 127773) - 2836 * k; if (s < 0) s += 2147483647; alt = s >>> 0; return (alt % 65536) / 65535.0; };
  const HITS = COL?.mask ? colliders.filter((c) => COL.mask.includes(c.name)) : colliders;   // collision.mask: the surfaces it meets
  // contact state, kept between steps: rest[i] the collider (index + 1) it lies on, sides[i·NH + c] its side of each
  // two-sided one (0: not seen yet), so a wave rising past it is met, never taken as a crossing from below
  const NH = HITS.length; let sides = new Int8Array(n * NH);
  const radiusOf = (size) => COL.radius * size * 0.5 * sk;   // × half its size (Unity's radiusScale: 1 rests on its edge), in the world (sk: the frame's mean scale)
  const ON_BIRTH = SUBS.some((x) => x.on === 'birth'), ON_DEATH = SUBS.some((x) => x.on === 'death');
  // rate mode (spawn.rate or spawn.bursts: Unity's Emission): no cycle; `amount` is the pool, births take free slots and live
  // their own lives. first[i]: a birth's age in the step it was born (s), integrated instead of the whole step
  const RATE = S.rate != null; let first = RATE ? F64().fill(-1) : null; const burstAcc = new Float64Array(BURSTS.length), nextCycle = new Int32Array(BURSTS.length);   // nextCycle: each burst's next cycle
  let spawnClock = 0, rateAcc = 0;
  let subTargets = [], emitAcc = 0, emitSerial = 0, cursor = 0, live = 0;   // live: slots in use, so a full pool refuses without a walk
  const L = new Float64Array(9), Li = new Float64Array(9), T = [0, 0, 0]; let framed = false;   // the world matrix: linear part, its inverse, translation
  let fk = 1, sk = 1;   // sk: the frame's mean scale (∛|det|); fk: the same for a world-space emitter, whose accelerations scale by it (1 for a local one: its frame scales them already)
  const T0 = [0, 0, 0], EV = [0, 0, 0]; let movedFrom = false;   // the frame's origin at the last step, and the emitter's velocity (world)
  const SV = [0, 0, 0];   // scratch

  /** b: an emit() burst {at, scale, vel}, or null for the cycle's own birth. */
  function spawnOne(i, b = null, age = 0) {
    if (!active[i]) live++; active[i] = 1; emitted[i] = b ? 1 : 0; pscale[i] = b ? b.scale : 1; rest[i] = 0; if (NH) sides.fill(0, i * NH, i * NH + NH);
    pseed[i] = (base + 1 + i + Math.imul(sim.cycle, n)) >>> 0;
    if (b || RATE) pseed[i] = idhash((base + Math.imul(++emitSerial, 0x9e3779b1)) >>> 0);
    const rng = mulberry32(idhash(pseed[i]));
    angleRand[i] = rng(); scaleRand[i] = rng(); hueRand[i] = rng(); animRand[i] = rng();
    if (startCol) { rampAt(initRamp, rng(), rgba); startCol.set(rgba, i * 4); }
    if (V.mode === 'box') { vx[i] = lerp(V.min[0], V.max[0], rng()); vy[i] = lerp(V.min[1], V.max[1], rng()); vz[i] = lerp(V.min[2], V.max[2], rng()); }
    else {
      const a1 = (rng() * 2 - 1) * V.spread, a2 = (rng() * 2 - 1) * (1 - V.flatness) * V.spread;
      const sx = Math.sin(a1) * Math.cos(a2), sy = Math.sin(a2), sz = Math.cos(a1) * Math.cos(a2);
      const sp = lerp(V.speed[0], V.speed[1], rng());
      vx[i] = (bin[0] * sx + nrm[0] * sy + dirN[0] * sz) * sp; vy[i] = (bin[1] * sx + nrm[1] * sy + dirN[1] * sz) * sp; vz[i] = (bin[2] * sx + nrm[2] * sy + dirN[2] * sz) * sp;
    }
    c0[i] = lerp(R.angle[0], R.angle[1], angleRand[i]); c1[i] = 0; c2[i] = lerp(FB.offset[0], FB.offset[1], animRand[i]);
    const c3 = 1 - rng() * S.lifetimeRandom;
    ptime[i] = 0; plife[i] = lifetime * c3;
    const ex = SH.extents;
    if (SH.type === 'sphere' || SH.type === 'sphere-surface') {
      const s = 2 * rng() - 1, t = TAU * rng(), x = SH.type === 'sphere' ? Math.cbrt(rng()) : 1; const r = Math.sqrt(1 - s * s);
      ox[i] = r * Math.cos(t) * ex[0] * x; oy[i] = s * ex[1] * x; oz[i] = r * Math.sin(t) * ex[2] * x;
    } else if (SH.type === 'box') { ox[i] = (rng() * 2 - 1) * ex[0]; oy[i] = (rng() * 2 - 1) * ex[1]; oz[i] = (rng() * 2 - 1) * ex[2]; }
    else if (SH.type === 'ring') {
      const rc = Math.max(0.001, SH.radius), H = SH.height;
      const top = Math.max(rc - Math.tan(Math.PI / 2 - SH.cone) * H, 0);
      let y = rng(); const skew = Math.max(Math.min(rc, top) / Math.max(rc, top), 0.5);
      y = rc < top ? Math.pow(y, skew) : 1 - Math.pow(y, skew);
      const ang = rng() * TAU;
      let rr = Math.sqrt(rng() * (rc * rc - SH.inner * SH.inner) + SH.inner * SH.inner);
      rr = lerp(rr, rr * (top / rc), y);
      const ax = (SH.axis[0] || SH.axis[1] || SH.axis[2]) ? norm3(SH.axis) : [0, 0, 1];
      let ortho = (Math.abs(ax[0]) === 1 && ax[1] === 0 && ax[2] === 0) ? cross([0, 1, 0], ax) : cross([1, 0, 0], ax);
      ortho = norm3(ortho);
      const c = Math.cos(ang), sn = Math.sin(ang), kd = ax[0] * ortho[0] + ax[1] * ortho[1] + ax[2] * ortho[2], kx = cross(ax, ortho);
      ortho = norm3([0, 1, 2].map((k) => ortho[k] * c + kx[k] * sn + ax[k] * kd * (1 - c)));
      ox[i] = ortho[0] * rr + (y * H - H / 2) * ax[0]; oy[i] = ortho[1] * rr + (y * H - H / 2) * ax[1]; oz[i] = ortho[2] * rr + (y * H - H / 2) * ax[2];
    } else { ox[i] = 0; oy[i] = 0; oz[i] = 0; }
    pdrift[i] = lerp(0.5, 1.5, rng()); pphase[i] = rng();
    if (RADIAL) {   // velocity.radial, a launch impulse: out from the origin (an emitted burst's point) along its place (from a point, any way: a ball); drawn last, so older seeds hold
      const sp = lerp(V.radial[0], V.radial[1], rng()); let dx = ox[i], dy = oy[i], dz = oz[i], l = Math.hypot(dx, dy, dz);
      if (l < 1e-9) { const u = 2 * rng() - 1, t = TAU * rng(), r = Math.sqrt(1 - u * u); dx = r * Math.cos(t); dy = u; dz = r * Math.sin(t); l = 1; }
      vx[i] += (dx / l) * sp; vy[i] += (dy / l) * sp; vz[i] += (dz / l) * sp; }
    const k = b ? b.scale : 1;
    if (WORLD && framed) {   // the shape and the launch are the emitter's: through its frame into the world
      lin(L, ox[i] * k, oy[i] * k, oz[i] * k, SV); ox[i] = SV[0]; oy[i] = SV[1]; oz[i] = SV[2];
      lin(L, vx[i] * k, vy[i] * k, vz[i] * k, SV); vx[i] = SV[0]; vy[i] = SV[1]; vz[i] = SV[2];
    } else if (k !== 1) { ox[i] *= k; oy[i] *= k; oz[i] *= k; vx[i] *= k; vy[i] *= k; vz[i] *= k; }
    // where it starts: emit()'s `at`; a world-space birth at the frame's origin, back along the emitter's way by its age in
    // the step (Godot GPUParticles' interpolate: a moving torch trails smoke, it doesn't drop it in clumps once a frame)
    const sx = b ? b.at[0] : WORLD ? T[0] - EV[0] * age : 0, sy = b ? b.at[1] : WORLD ? T[1] - EV[1] * age : 0, sz = b ? b.at[2] : WORLD ? T[2] - EV[2] * age : 0;
    ox[i] += sx; oy[i] += sy; oz[i] += sz;
    const src = b ? b.vel : WORLD ? EV : null;   // inherit's source: emit()'s emitterVelocity, else a world-space emitter's own motion
    if (src && INHERIT) { vx[i] += INHERIT * src[0]; vy[i] += INHERIT * src[1]; vz[i] += INHERIT * src[2]; }
    if (WORLD) { pk[i] = fk; bx[i] = sx; bz[i] = sz; }
    if (b?.sides && COL) takeSides(i, b.sides);
    if (ON_BIRTH) subEmit(i, ox[i], oy[i], oz[i], 'birth');
  }

  const A = [0, 0, 0], W = [0, 0, 0], hit = { x: 0, y: 0, z: 0, collider: '', size: 0 }, subAt = [0, 0, 0], subVel = [0, 0, 0], subSides = HITS.map((c) => [c.name, 0]);
  const sizeOf = (i, tv) => Math.max(CMP_EPSILON, Z.base * lerp(Z.random[0], Z.random[1], scaleRand[i]) * sampleCurve(Z.curve, tv) * pscale[i]);
  const toWorld = (x, y, z, o) => { if (!framed || WORLD) { o[0] = x; o[1] = y; o[2] = z; return o; }
    o[0] = L[0] * x + L[3] * y + L[6] * z + T[0]; o[1] = L[1] * x + L[4] * y + L[7] * z + T[1]; o[2] = L[2] * x + L[5] * y + L[8] * z + T[2]; return o; };
  const lin = (M, x, y, z, o) => { o[0] = M[0] * x + M[3] * y + M[6] * z; o[1] = M[1] * x + M[4] * y + M[7] * z; o[2] = M[2] * x + M[5] * y + M[8] * z; return o; };
  /** The step from (ax, ay, az) to the particle's new place, in this sim's coordinates: did it meet a collider? A solid one
   *  (a heightfield: Godot's) is met going down, and under it is inside it; a two-sided one (solid: false, water) is met
   *  crossing it either way, rain going in and bubbles coming out: its side is the one it was first seen on (kept, so a
   *  surface rising past it is met), a sub-emitted birth's its parent's. collision.radius
   *  (× half its size) is how far its centre stays from the surface. */
  function collide(i, ax, ay, az, size) {
    toWorld(ax, ay, az, A); toWorld(ox[i], oy[i], oz[i], W);
    const r = radiusOf(size);
    let first = 2, by = null, hy = 0, bi = 0, side = 1;
    for (const [ci, c] of HITS.entries()) {
      const hb = c.heightAt(W[0], W[2]); if (hb == null) { sides[i * NH + ci] = 0; continue; }   // off its edge: seen afresh on return
      let t, s = 1;
      if (c.solid === false) {
        const ha = c.heightAt(A[0], A[2]); if (ha == null) continue;   // a shore's edge: no crossing
        s = sides[i * NH + ci] ||= A[1] >= ha ? 1 : -1;   // its side, from where it was first seen; under it now: the surface came past
        const dA = A[1] - ha - s * r, dB = W[1] - hb - s * r;
        if (s * dB >= 0) continue;   // ends on its own side
        t = s * dA <= 0 ? 0 : dA / (dA - dB);
      } else {
        if (W[1] >= hb + r) continue;   // ends above it (most steps: one lookup)
        const ha = c.heightAt(A[0], A[2]);
        t = 0;   // began under it, as a wave rose past it (Godot: under a heightfield is inside it): out at its start
        if (ha == null) t = 1;
        else if (A[1] >= ha + r) t = (A[1] - ha - r) / ((A[1] - ha - r) - (W[1] - hb - r));
      }
      if (t < first) { const ha = c.heightAt(A[0], A[2]) ?? hb; first = t; by = c; bi = ci + 1; side = s; hy = ha + (hb - ha) * t; }
    }
    if (!by) { if (rest[i] && !touching(i, r)) rest[i] = 0; return; }
    // an IMPACT is an arrival: a particle resting on this collider (it came to rest there last step) meets it again every
    // step under gravity, and that is contact, not a new hit; so hits don't scale with the frame rate
    const arrived = rest[i] !== bi;
    hit.x = A[0] + (W[0] - A[0]) * first; hit.y = hy; hit.z = A[2] + (W[2] - A[2]) * first; hit.collider = by.name; hit.size = size;
    if (arrived) onCollision?.(hit);
    const cy = hy + side * r;   // its centre, on its side of the surface
    if (framed && !WORLD) lin(Li, hit.x - T[0], cy - T[1], hit.z - T[2], A); else { A[0] = hit.x; A[1] = cy; A[2] = hit.z; }
    const lx = A[0], ly = A[1], lz = A[2];   // where it meets the surface, in this sim's coordinates
    if (COL.mode === 'hide') { kill(i); if (arrived) subEmit(i, lx, ly, lz, 'collision'); return; }   // not a death (Godot: hide_on_contact deactivates; at_end is a lifetime's end)
    // rigid (Godot's response): at the surface, the normal part of the velocity out, friction across it, bounce back
    ox[i] = lx; oy[i] = ly; oz[i] = lz;
    const e = 0.05, n0 = by.heightAt(hit.x - e, hit.z), n1 = by.heightAt(hit.x + e, hit.z), n2 = by.heightAt(hit.x, hit.z - e), n3 = by.heightAt(hit.x, hit.z + e);
    const N = n0 == null || n1 == null || n2 == null || n3 == null ? [0, 1, 0] : norm3([(n0 - n1) / (2 * e), 1, (n2 - n3) / (2 * e)]);   // from either side: −N gives the same response
    const v = framed && !WORLD ? lin(L, vx[i], vy[i], vz[i], A) : (A[0] = vx[i], A[1] = vy[i], A[2] = vz[i], A);
    const vn = v[0] * N[0] + v[1] * N[1] + v[2] * N[2];
    const bounce = Math.abs(vn) >= 2 / Math.min(2, Math.max(1, COL.bounce + 1)) ? COL.bounce : 0;
    const f = 1 - Math.min(1, Math.max(0, COL.friction));
    for (let k = 0; k < 3; k++) v[k] = (v[k] - N[k] * vn) * f - N[k] * vn * bounce;
    if (framed && !WORLD) lin(Li, v[0], v[1], v[2], W); else { W[0] = v[0]; W[1] = v[1]; W[2] = v[2]; }
    vx[i] = W[0]; vy[i] = W[1]; vz[i] = W[2];
    rest[i] = bounce === 0 ? bi : 0;   // no bounce: it stays on the surface, in contact from now on
    if (arrived) subEmit(i, lx, ly, lz, 'collision');   // after the response, as Godot: a rigid parent's targets leave with its bounced velocity
  }
  /** Still on the collider it rests on (within CONTACT of its surface, on its side)? Leaving it ends the contact. */
  function touching(i, r) {
    const ci = rest[i] - 1, c = HITS[ci], h = c.heightAt(W[0], W[2]);
    return h != null && (c.solid === false ? sides[i * NH + ci] : 1) * (W[1] - h) - r <= CONTACT * sk;
  }
  /** A sub-emitted birth starts on its parent's side of each surface they both meet (`from`: [name, side], …): its side is
   *  the parent's, and a birth on the far side (a spray drawn about a hit on the water) is set on the surface. */
  function takeSides(i, from) {
    toWorld(ox[i], oy[i], oz[i], W); let d = 0;
    for (const [ci, c] of HITS.entries()) { const s = from.find((f) => f[0] === c.name)?.[1]; if (!s) continue;
      if (c.solid === false) sides[i * NH + ci] = s;
      const h = c.heightAt(W[0], W[2]); if (h == null) continue;
      const gap = h + s * radiusOf(sizeOf(i, 0)) - W[1] - d; if (s * gap > 0) d += gap; }
    if (!d) return;
    if (framed && !WORLD) { lin(Li, 0, d, 0, SV); ox[i] += SV[0]; oy[i] += SV[1]; oz[i] += SV[2]; } else oy[i] += d;
  }
  /** The sub-emitters `on` this event (collision | birth | death: Unity's, Godot's at_collision, at_start, at_end) emit their
   *  count into their targets, at (x, y, z) (this sim's coordinates) with the particle's velocity as theirs to inherit. */
  function subEmit(i, x, y, z, on) {
    if (!SUBS.length) return;
    subAt[0] = x; subAt[1] = y; subAt[2] = z; subVel[0] = vx[i]; subVel[1] = vy[i]; subVel[2] = vz[i];
    if (COL) for (const [ci, c] of HITS.entries()) subSides[ci][1] = c.solid === false ? sides[i * NH + ci] : 1;
    for (const [k, s] of SUBS.entries()) if (s.on === on) subTargets[k]?.emit(s.count, { at: subAt, emitterVelocity: subVel, space: WORLD ? 'world' : 'local', sides: COL ? subSides : null, share: 1 });   // its parents were thinned already
  }

  const kill = (i) => { if (active[i]) { active[i] = 0; live--; } };
  /** The next free slot from the cursor. Callers ask for at most n − live (Unity's max particles): the rest are counted
   *  dropped in one step, never a call each, so a full pool costs nothing however many births it refuses. */
  function takeSlot() {
    for (let j = 0; j < n; j++) { const i = (cursor + j) % n; if (!active[i]) { cursor = (i + 1) % n; return i; } }
    return -1;
  }
  /** One birth into a free slot, `age` s before the step's end. */
  function bornAt(age) {
    const i = takeSlot(); if (i < 0) return;
    spawnOne(i, null, age / S.speedScale); first[i] = age; drawn[i] = 0;
  }
  /** Rate mode's births over [spawnClock, +delta) of the emitter's clock: rate a second, and each burst at time + c × interval
   *  for c < cycles (0: forever), each × the quality share. */
  function births(delta) {
    const t0 = spawnClock, end = t0 + delta, t1 = end; spawnClock = end;
    if (S.rate > 0) { const r = S.rate * sim.ratio, a0 = rateAcc, a1 = a0 + r * (t1 - t0);
      const k = Math.floor(a1), want = Math.min(k, n - live); sim.dropped += k - want;   // past the free slots: dropped in one count, never a call each
      for (let m = 1; m <= want; m++) bornAt(end - (t0 + (m - a0) / r));
      rateAcc = a1 - Math.floor(a1); }
    for (const [j, B] of BURSTS.entries()) {
      for (let c = nextCycle[j]; B.cycles === 0 || c < B.cycles; c = ++nextCycle[j]) {
        const ft = B.time + c * B.interval; if (ft >= t1) break;
        const acc = burstAcc[j] + B.count * sim.ratio, k = Math.floor(acc); burstAcc[j] = acc - k;
        const want = Math.min(k, n - live); sim.dropped += k - want;
        for (let q = 0; q < want; q++) bornAt(end - ft); } }
  }

  function process(delta) {
    delta *= S.speedScale;
    if (RATE && sim.emitting) births(delta);
    const prev = sim.time; sim.time += delta;
    if (sim.time > lifetime) { sim.time = sim.time % lifetime; sim.cycle++; if (S.oneShot && sim.cycle > 0) sim.emitting = false; }
    const sysPhase = sim.time / lifetime;
    const keep = Math.max(1, Math.round(n * sim.ratio));   // the cycle's share born: every (n / keep)th slot
    let shouldBeActive = RATE && sim.emitting;   // a rate emitter between births is still running
    for (let i = 0; i < n; i++) {
      if (!sim.emitting && !active[i]) continue;
      let localDelta = delta, restart = false;
      if (RATE) { if (!active[i]) continue; if (first[i] >= 0) { localDelta = first[i]; first[i] = -1; } }
      else {
      let restartPhase = i / n;
      if (S.randomness > 0) {
        let s = sim.cycle >>> 0; if (restartPhase >= sysPhase) s = (s - 1) >>> 0;
        s = (Math.imul(s, n) + i) >>> 0;
        restartPhase += S.randomness * ((idhash(s) % 65536) / 65536.0) / n;
      }
      restartPhase *= 1 - S.explosiveness;
      const restartTime = restartPhase * lifetime;
      if (sim.time > prev) { if (restartTime >= prev && restartTime < sim.time) { restart = true; localDelta = sim.time - restartTime; } }
      else if (localDelta > 0) {
        if (restartTime >= prev) { restart = true; localDelta = lifetime - restartTime + sim.time; }
        else if (restartTime < sim.time) { restart = true; localDelta = sim.time - restartTime; }
      }
      if (ptime[i] * (1 - S.explosiveness) > plife[i]) restart = true;
      if (emitted[i] && active[i]) { restart = false; localDelta = delta; }   // an emitted particle lives its own life, not the cycle's
      }
      let tv = 0;
      if (restart) {
        if (active[i] && ON_DEATH) subEmit(i, ox[i], oy[i], oz[i], 'death');   // its life is over: the slot is reborn (or rests)
        if (!sim.emitting) { kill(i); continue; }
        if (keep < n && Math.floor((i + 1) * keep / n) === Math.floor(i * keep / n)) { kill(i); continue; }
        spawnOne(i, null, localDelta / S.speedScale);   // its age in this step, on the viewer's clock (a world birth's place on the emitter's way)
      } else if (!active[i]) continue;
      else if (ptime[i] > plife[i]) { kill(i); tv = 1; if (ON_DEATH) subEmit(i, ox[i], oy[i], oz[i], 'death'); }
      else {
        alt = pseed[i];
        ptime[i] += localDelta; c1[i] = ptime[i] / lifetime; tv = ptime[i] / plife[i];
        let fx = gx, fy = gy, fz = gz;
        const vl = Math.hypot(vx[i], vy[i], vz[i]);
        { const a = lerp(F.linear[0], F.linear[1], rs()) * fk; if (vl > 0) { fx += (vx[i] / vl) * a; fy += (vy[i] / vl) * a; fz += (vz[i] / vl) * a; } }
        const dx = WORLD ? ox[i] - T[0] : ox[i], dy = WORLD ? oy[i] - T[1] : oy[i], dz = WORLD ? oz[i] - T[2] : oz[i];   // from the emitter's origin (Godot: emission_xform's)
        const dl = Math.hypot(dx, dy, dz);
        { const a = lerp(F.radial[0], F.radial[1], rs()) * fk; if (dl > 0) { fx += (dx / dl) * a; fy += (dy / dl) * a; fz += (dz / dl) * a; } }
        { const a = lerp(F.tangential[0], F.tangential[1], rs()) * fk;
          if (dl > 0) { const nx = dx / dl, ny = dy / dl, nz = dz / dl;
            const cx = ny * gN[2] - nz * gN[1], cy = nz * gN[0] - nx * gN[2], cz = nx * gN[1] - ny * gN[0]; const cl = Math.hypot(cx, cy, cz);
            if (cl > 0) { fx += (cx / cl) * a; fy += (cy / cl) * a; fz += (cz / cl) * a; } } }
        vx[i] += fx * localDelta; vy[i] += fy * localDelta; vz[i] += fz * localDelta;
        { const damp = lerp(F.damping[0], F.damping[1], rs()) * fk;
          if (damp > 0) { const l = Math.hypot(vx[i], vy[i], vz[i]); const v = l - damp * localDelta;
            if (v < 0) { vx[i] = 0; vy[i] = 0; vz[i] = 0; } else if (l > 0) { const k = v / l; vx[i] *= k; vy[i] *= k; vz[i] *= k; } } }
        let ang = lerp(R.angle[0], R.angle[1], angleRand[i]);
        ang += c1[i] * lifetime * lerp(R.velocity[0], R.velocity[1], rs());
        c0[i] = ang;
        c2[i] = lerp(FB.offset[0], FB.offset[1], animRand[i]) + tv * lerp(FB.speed[0], FB.speed[1], rs());
      }
      rampAt(ramp, tv, rgba);
      let r = rgba[0] * C.rgb[0], g = rgba[1] * C.rgb[1], b = rgba[2] * C.rgb[2], a = rgba[3] * C.alpha;
      if (hueOn) { const h = hueRotate([r, g, b], TAU * lerp(C.hue[0], C.hue[1], hueRand[i])); r = h[0]; g = h[1]; b = h[2]; }
      if (startCol) { r *= startCol[i * 4]; g *= startCol[i * 4 + 1]; b *= startCol[i * 4 + 2]; a *= startCol[i * 4 + 3]; }
      const sz = sizeOf(i, tv);
      const qx = ox[i], qy = oy[i], qz = oz[i];
      ox[i] += vx[i] * localDelta; oy[i] += vy[i] * localDelta; oz[i] += vz[i] * localDelta;
      if (COL && active[i]) collide(i, qx, qy, qz, sz);   // a particle born under a surface is inside it on its first frame too
      outR[i] = r; outG[i] = g; outB[i] = b; outA[i] = a; outSz[i] = sz; outTv[i] = tv; drawn[i] = 1;
      shouldBeActive = true;
    }
    if (sim.time !== 0 && sim.active && !shouldBeActive) { sim.active = false; sim.finished = true; }
  }

  const TF = T, SO = [0, 0, 0];
  function output() {
    const T = sim.clock, D = em.drift, W = em.swirl, K = em.converge, FL = em.flicker;
    for (let i = 0; i < n; i++) {
      const on = active[i] && drawn[i];
      sim.alive[i] = on ? 1 : 0; if (!on) continue;
      let x = ox[i], y = oy[i], z = oz[i]; const tv = outTv[i], m = WORLD ? pk[i] : 1;
      if (D) { const w = D.amount * pdrift[i] * m, a2 = D.rate * T + pphase[i] * TAU; x += Math.sin(a2) * w; y += Math.cos(a2 * 0.7) * w * 0.4; z += Math.cos(a2) * w; }
      if (W) { const a = ptime[i] * W.rate; x += Math.cos(a) * W.radius * m; z += Math.sin(a) * W.radius * m; }
      if (K) { const k = 1 - tv * K.amount; if (WORLD) { x = bx[i] + (x - bx[i]) * k; z = bz[i] + (z - bz[i]) * k; } else { x *= k; z *= k; } }   // a world flame tapers about where it was lit
      if (WORLD && framed) {   // drawn in the emitter's frame (where its mesh is), wherever the emitter has gone since
        lin(Li, x - TF[0], y - TF[1], z - TF[2], SO); x = SO[0]; y = SO[1]; z = SO[2];
        lin(Li, vx[i], vy[i], vz[i], SO); sim.vel[i * 3] = SO[0]; sim.vel[i * 3 + 1] = SO[1]; sim.vel[i * 3 + 2] = SO[2];
      } else { sim.vel[i * 3] = vx[i]; sim.vel[i * 3 + 1] = vy[i]; sim.vel[i * 3 + 2] = vz[i]; }
      sim.pos[i * 3] = x; sim.pos[i * 3 + 1] = y; sim.pos[i * 3 + 2] = z;
      let a = outA[i];
      if (FL) a *= lerp(1, 0.5 + 0.5 * Math.sin(FL.rate * T + pphase[i] * 40), FL.amount);
      sim.color[i * 4] = outR[i]; sim.color[i * 4 + 1] = outG[i]; sim.color[i * 4 + 2] = outB[i]; sim.color[i * 4 + 3] = a < 0 ? 0 : a > 1 ? 1 : a;
      sim.size[i] = outSz[i] < MIN_SIZE ? MIN_SIZE : outSz[i];
      sim.angle[i] = c0[i];
      sim.frame[i] = c2[i];
      sim.age[i] = ptime[i];
    }
  }

  /** A point (or a velocity: no origin) from the emitter's frame or the world into this sim's coordinates. */
  const EA = [0, 0, 0], EB = [0, 0, 0];
  function inSim(v, fromWorld, point, o) {
    if (!framed || fromWorld === WORLD) { o[0] = v[0]; o[1] = v[1]; o[2] = v[2]; return o; }
    if (WORLD) { lin(L, v[0], v[1], v[2], o); if (point) { o[0] += T[0]; o[1] += T[1]; o[2] += T[2]; } return o; }
    return point ? lin(Li, v[0] - T[0], v[1] - T[1], v[2] - T[2], o) : lin(Li, v[0], v[1], v[2], o);
  }
  /** Advance by dt seconds of the viewer's clock (clamped: a backgrounded tab resumes, it doesn't replay). */
  sim.step = (dt) => {
    dt = Math.max(0, Math.min(0.1, +dt || 0));
    if (!sim.started) {
      sim.started = true; sim.active ||= sim.emitting;
      let todo = S.preprocess; while (todo > 0) { process(Math.min(1 / 30, todo)); todo -= 1 / 30; }
    }
    if (!sim.active && !sim.emitting) { movedFrom = false; output(); return sim; }   // idle: where it goes meanwhile is no motion
    sim.clock += dt;
    if (WORLD && dt > 0) {   // the emitter's own velocity: velocity.inherit's source and the births' trail; a jump (a teleport, a respawn) is none
      if (movedFrom) for (let k = 0; k < 3; k++) EV[k] = (T[k] - T0[k]) / dt; else EV.fill(0);
      if (Math.hypot(EV[0], EV[1], EV[2]) > JUMP_SPEED) EV.fill(0);
      T0[0] = T[0]; T0[1] = T[1]; T0[2] = T[2]; movedFrom = framed;
    }
    if (dt > 0) process(dt);
    output();
    return sim;
  };
  /** A frame the renderer didn't step (culled far, idle): the emitter's way across it is unknown, so the next step carries none. */
  sim.skipFrame = () => { movedFrom = false; return sim; };
  /** Gravity in the sim's own coordinates (m/s²), read from the next step on: an override until the next setFrame, which
   *  derives it from the document's. Unset (and unframed), the document's as written. */
  sim.setGravity = (v) => { gx = +v[0]; gy = +v[1]; gz = +v[2]; return sim; };
  /** Godot's emitting: off lets the living finish; on again starts emitting where the cycle stands. */
  sim.setEmitting = (on) => { on = !!on && !sim.driven; if (on === sim.emitting) return; sim.emitting = on; if (on) { sim.active = true; sim.finished = false;
    if (RATE) { spawnClock = 0; rateAcc = 0; burstAcc.fill(0); nextCycle.fill(0); sim.time = 0; sim.cycle = 0; } } };   // a rate emitter plays again from its start (Unity's Play)
  /**
   * Godot's emit_particle: `count` × sim.ratio (or × `share`: 1 from a sub-emitter, whose parents are the share) particles born now about `at` (this emitter's frame), drawn by its own
   * shape and launch velocity scaled by `scale` (as through a scaled emitter: offset, speed and size together), plus
   * velocity.inherit × `emitterVelocity` (Godot's EMITTER_VELOCITY: the source's, a thrower or a parent particle). Each
   * takes a free slot and lives its lifetime; a full pool drops the rest (Godot, Unity) into sim.dropped. Works with
   * emitting off: a burst pool, a sub-emitter's target. Returns how many were born.
   */
  sim.emit = (count, { at = ORIGIN, scale = 1, emitterVelocity = ORIGIN, space = 'local', sides = null, share = sim.ratio } = {}) => {
    if (!(isNum(count) && isNum(scale) && isNum(share) && isFiniteVec3(at) && isFiniteVec3(emitterVelocity))) return 0;   // non-finite: refused, never kept in emitAcc
    emitAcc += Math.max(0, count) * share; let k = Math.floor(emitAcc); emitAcc -= k;
    if (k <= 0) return 0;
    const b = { at: inSim(at, space === 'world', true, EA), scale, vel: inSim(emitterVelocity, space === 'world', false, EB), sides }; let made = 0;
    for (const want = Math.min(k, n - live); made < want; made++) { const i = takeSlot(); if (i < 0) break; spawnOne(i, b); ptime[i] = 0; drawn[i] = 0; }
    sim.dropped += k - made;
    if (made) { sim.active = true; sim.finished = false; }
    return made;
  };
  /** The emitter's world matrix (16, column-major: three's matrixWorld.elements), every frame before step: where it is,
   *  where its colliders are, and its gravity (the document's, a WORLD vector, scaled by the frame's mean scale; turned into
   *  the emitter's frame for a local emitter, so a tipped brazier's smoke still rises). Unset, the world's. */
  sim.setFrame = (m) => {
    for (let q = 0; q < 16; q++) if (!isNum(m[q])) return sim;   // a non-finite matrix is ignored: the last good frame stands
    const a = m[0], b = m[1], c = m[2], d = m[4], e = m[5], f = m[6], g = m[8], h = m[9], k = m[10];
    const A0 = e * k - f * h, A1 = f * g - d * k, A2 = d * h - e * g, det = a * A0 + b * A1 + c * A2;
    framed = det !== 0; if (!framed) return sim;   // a thing scaled flat has no inverse: read as unframed (it draws nothing anyway)
    L[0] = a; L[1] = b; L[2] = c; L[3] = d; L[4] = e; L[5] = f; L[6] = g; L[7] = h; L[8] = k; T[0] = m[12]; T[1] = m[13]; T[2] = m[14];
    Li[0] = A0 / det; Li[1] = (c * h - b * k) / det; Li[2] = (b * f - c * e) / det; Li[3] = A1 / det; Li[4] = (a * k - c * g) / det;
    Li[5] = (c * d - a * f) / det; Li[6] = A2 / det; Li[7] = (b * g - a * h) / det; Li[8] = (a * e - b * d) / det;
    fk = sk = Math.cbrt(Math.abs(det)) || 1; const G = F.gravity, s = fk;
    if (WORLD) { gx = G[0] * fk; gy = G[1] * fk; gz = G[2] * fk; } else { lin(Li, G[0] * s, G[1] * s, G[2] * s, SV); gx = SV[0]; gy = SV[1]; gz = SV[2]; }
    if (!WORLD) fk = 1;   // a local emitter's frame scales its lengths already
    return sim;
  };
  /** The same emitter with other numbers (retunable), while it runs: the living keep their places and take the new ones from
   *  here on, and what is drawn at birth (a launch, a lifetime) is the next births' (Unity's and Godot's inspectors). More
   *  particles than it has slots for makes room for twice as many, so a dragged amount seldom does (sim.capacity). */
  sim.retune = (next) => {
    em = next; read(); const to = S.amount | 0;
    if (to > cap) { cap = Math.max(to, cap * 2); const w = (a, k = 1) => { if (!a) return a; const b = new a.constructor(cap * k); b.set(a); return b; };
      active = w(active); drawn = w(drawn); rest = w(rest); pseed = w(pseed); emitted = w(emitted); pscale = w(pscale); ox = w(ox); oy = w(oy); oz = w(oz); vx = w(vx); vy = w(vy); vz = w(vz); ptime = w(ptime); plife = w(plife);
      angleRand = w(angleRand); scaleRand = w(scaleRand); hueRand = w(hueRand); animRand = w(animRand); c0 = w(c0); c1 = w(c1); c2 = w(c2); pdrift = w(pdrift); pphase = w(pphase); pk = w(pk); bx = w(bx); bz = w(bz);
      startCol = w(startCol, 4); outR = w(outR); outG = w(outG); outB = w(outB); outA = w(outA); outSz = w(outSz); outTv = w(outTv); sides = w(sides, NH || 1); first = w(first);
      for (const [k, x] of [['alive', 1], ['pos', 3], ['size', 1], ['angle', 1], ['color', 4], ['frame', 1], ['vel', 3], ['age', 1]]) sim[k] = w(sim[k], x); }
    for (let i = to; i < n; i++) { kill(i); sim.alive[i] = 0; }
    n = to; sim.amount = n; sim.capacity = cap; return sim;
  };
  /** Unity's Clear(): every particle gone now, emitting left as it is (a world change takes a burst pool's drops). */
  sim.clear = () => { active.fill(0); live = 0; drawn.fill(0); emitted.fill(0); sim.active = sim.emitting; return sim; };
  /** Godot's sub_emitter, one target per em.sub entry (sims in this emitter's frame); each target is driven. */
  sim.setSubEmitters = (targets) => { subTargets = targets; for (const t of targets) t?.drive(); return sim; };
  /** A sub-emitter's target: born only from its sources' emit(), never on its own (setEmitting can't start it). */
  sim.drive = () => { sim.driven = true; sim.emitting = false; return sim; };
  sim.liveCount = () => { let c = 0; for (let i = 0; i < n; i++) c += sim.alive[i]; return c; };
  return sim;
}
