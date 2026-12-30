// splashlogic — which bodies in the water ring it and throw it, and how hard. Pure; client/lib/realize/splashes.js draws it.
// From socketteer's #265 (with nissa-seru's fixes); the rules, case by case: test/water/splash-test.ts.
import { isNum, isFiniteVec3 } from './protocol/is.js';

/** Tunables, in metres and seconds. */
export const SPLASH = {
  SPLASH_SPEED: 1.6,     // m/s down through the surface before a crossing throws water
  FULL_SPLASH: 7,        // m/s for a full-strength splash
  SPLASH_GAP: 0.25,      // s between splashes from one part
  WAKE_SPEED: 0.25,      // m/s of travel before a body leaves a wake
  WAKE_STEP: 0.45,       // m travelled between wake rings…
  WAKE_MIN_GAP: 0.12,    // …but never more often than this
  IDLE_GAP: 1.8,         // s between a still body's faint rings
  DEEP: 0.6,             // m of water over a body's head past which it leaves no wake
  JUMP: 1.5,             // m moved between two poses that is a teleport or a respawn, never a fall…
  FASTEST: 25,           // …unless a body this fast (m/s, a 32 m drop) covers it in the time between them (a slow frame),
  REPOSE: 8,             // …counted over at most this many frames: a far body's gap between poses (remotes.js: 4 × lodBias 2)
};

// The drops, as one particle-effect document (shared/particle-effects.js), so the splash is held to what any stored
// effect is held to, and built from the general features any author has. Emitters: 0 the crown (thrown up from a ring
// and flared out from it: velocity.radial, a quarter of the thrower's way kept), 1 the column a plunge throws straight
// up, 2 the spray a column drop kicks up where it lands (its sub-emitter, on collision: once per landing). Every drop is
// the world's once thrown (space world), streaks along its flight (#265: up to 3.5× long) and is gone where it meets
// the water or the ground. A pool holds a full fall's five parts at full power (5 × 86 crown, 5 × 20 column); past that
// a burst is cut short. #265's tuning.
const DROP = { space: 'world', color: { base: 0xe6f2f8, alpha: 0.85 }, forces: { gravity: [0, -9.8, 0] }, collision: { mode: 'hide' },
  render: { mode: 'stretched', stretch: { length: 1, velocity: 0.35, max: 3.5 } } };
export const SPLASH_EFFECT = Object.freeze({ kind: 'particle-effect', v: 1, name: 'splash', reads: 'water thrown up', emitters: [
  { ...DROP, spawn: { amount: 480, lifetime: 1.4 }, shape: { type: 'ring', radius: 0.33, inner: 0.08, height: 0, axis: [0, 1, 0] },
    velocity: { direction: [0, 1, 0], spread: 0.25, speed: [1.2, 5.6], radial: [0.4, 1.6], inherit: 0.25 }, size: { base: 0.07, random: [0.5, 1.4] } },
  { ...DROP, spawn: { amount: 120, lifetime: 1.6 }, sub: [{ emitter: 2, on: 'collision', count: 2 }], shape: { type: 'sphere', extents: [0.08, 0.01, 0.08] },
    velocity: { direction: [0, 1, 0], spread: 0.1, speed: [4.5, 6.5] }, size: { base: 0.08, random: [0.6, 1.2] } },
  { ...DROP, spawn: { amount: 160, lifetime: 0.6 }, shape: { type: 'sphere', extents: [0.03, 0.01, 0.03] },
    velocity: { direction: [0, 1, 0], spread: 0.5, speed: [0.8, 1.8] }, size: { base: 0.035, random: [0.6, 1.2] } },
] });
/** How a splash of power 0..1 is thrown: [emitter, count, scale] bursts into SPLASH_EFFECT (the column past 0.45). */
export const splashBursts = (p) => [[0, 6 + 70 * p * p + 10 * p, 0.35 + 0.65 * p], ...(p > 0.45 ? [[1, 6 + 14 * p, 0.6 + 0.4 * p]] : [])];

/** Which ring slot a new ring takes: a free or spent one, else the one with the least amplitude left
 *  (strength · e^(−decay·age)). The oldest-first rule let a fall's many faint landing rings push out its strong
 *  impact rings within a second. `rings`: [{z: born (s), w: strength}] (ripples.js's slots); now in the same clock. */
export function weakestRing(rings, now, { LIFE, DECAY }) {
  let best = 0, least = Infinity;
  for (const [i, r] of rings.entries()) {
    const age = now - r.z, left = r.w <= 0 || age > LIFE || age < 0 ? -1 : r.w * Math.exp(-DECAY * age);
    if (left < least) { least = left; best = i; }
  }
  return best;
}

/** One tracker per viewer. `surfaceAt(x, z)`: the surface there now, or null on dry ground. `emit.ripple(x, z, strength)`
 *  rings the water; `emit.splash(x, y, z, power, vx, vz, why)` throws it (a crossing that splashes has already rung). */
export function makeSplashTracker(surfaceAt, emit) {
  const state = new Map();   // body key -> { parts: {name: {h, x, y, z, t, splashT}}, wake: {x, z, d, t}, idleT }
  let clock = 0;

  /** Advance by `dt`. `bodies`: [{ key, root: [x, y, z], height, parts: { name: [x, y, z] }, swimming? }]. */
  function update(bodies, dt) {
    if (!isNum(dt)) return;   // a non-finite pose or step is refused here, once: it would poison the clock or a body's wake for good
    clock += dt;
    const seen = new Set();
    for (const b0 of bodies) {
      seen.add(b0.key);
      if (!isFiniteVec3(b0.root)) continue;   // kept as it was
      const rawParts = Object.fromEntries(Object.entries(b0.parts ?? {}).filter(([, p]) => isFiniteVec3(p)));
      // Non-humanoid fallback: when humanoid PARTS (hips/hands/feet) are absent, sample the body's root/center so entry plunges splash & ripple too
      if (!Object.keys(rawParts).length) {
        const h = isNum(b0.height) && b0.height > 0 ? b0.height : 1.7;
        rawParts.body = [b0.root[0], b0.root[1] + h * 0.5, b0.root[2]];
      }
      const b = { ...b0, parts: rawParts };
      let s = state.get(b.key);
      if (!s) { s = { parts: {}, wake: null, idleT: clock + Math.random() * SPLASH.IDLE_GAP }; state.set(b.key, s); }
      const [rx, ry, rz] = b.root;
      const surf = surfaceAt(rx, rz);
      for (const name in b.parts) {
        const p = b.parts[name], prev = s.parts[name];
        // a far body's bones are re-posed every 2nd or 4th frame (remotes.js lodTick): its speed is over the time since its last pose
        if (prev && p[0] === prev.x && p[1] === prev.y && p[2] === prev.z) continue;
        const ps = surfaceAt(p[0], p[2]);
        const h = ps == null ? null : p[1] - ps;   // height above the surface; null where there is no water
        const el = prev ? clock - prev.t : 0;
        const jumped = prev && Math.hypot(p[0] - prev.x, p[1] - prev.y, p[2] - prev.z) > Math.max(SPLASH.JUMP, SPLASH.FASTEST * Math.min(el, SPLASH.REPOSE * dt));
        let splashT = prev?.splashT;
        // the crossing anywhere along the step, not only near its end: a slow frame at fall speed ends well under
        if (prev && !jumped && prev.h != null && h != null && el > 0 && prev.h > 0 && h <= 0) {
          const down = (prev.h - h) / el;   // through the surface, which moves too
          const f = prev.h / (prev.h - h), cx = prev.x + (p[0] - prev.x) * f, cz = prev.z + (p[2] - prev.z) * f;
          emit.ripple(cx, cz, Math.min(1, 0.25 + down / SPLASH.FULL_SPLASH));
          if (down >= SPLASH.SPLASH_SPEED && clock - (splashT ?? -1e9) >= SPLASH.SPLASH_GAP) {
            emit.splash(cx, surfaceAt(cx, cz) ?? ps, cz, Math.min(1, (down - SPLASH.SPLASH_SPEED * 0.5) / SPLASH.FULL_SPLASH),
              (p[0] - prev.x) / el, (p[2] - prev.z) / el, { part: name, down, from: prev.h, to: h });
            splashT = clock;
          }
        }
        s.parts[name] = { h, x: p[0], y: p[1], z: p[2], t: clock, splashT };
      }
      if (surf == null || ry > surf || surf - ry > b.height + SPLASH.DEEP) { s.wake = null; continue; }   // dry, or wholly under
      const w = s.wake;
      // just in the water (walked in, or arrived): its first idle ring waits
      const settle = () => { s.idleT = clock + SPLASH.IDLE_GAP * (0.5 + 0.5 * Math.random()); };
      if (!w) { s.wake = { x: rx, z: rz, d: 0, t: clock }; settle(); continue; }
      const step = Math.hypot(rx - w.x, rz - w.z), speed = dt > 0 ? step / dt : 0;
      w.x = rx; w.z = rz;
      if (step > SPLASH.JUMP) { w.d = 0; settle(); continue; }   // a teleport leaves no wake behind it
      if (speed >= SPLASH.WAKE_SPEED) {
        w.d += step;
        const gap = Math.max(SPLASH.WAKE_MIN_GAP, SPLASH.WAKE_STEP / Math.max(speed, 0.01));
        if ((w.d >= SPLASH.WAKE_STEP || clock - w.t >= gap * 2) && clock - w.t >= SPLASH.WAKE_MIN_GAP) {
          w.d = 0; w.t = clock;
          const strength = Math.min(1, 0.3 + speed / 4);
          if (b.swimming) emit.ripple(rx, rz, strength);   // a swimmer's chest pushes the wake
          else {   // a wader sheds rings at whichever legs are in the water
            let any = false;
            for (const leg of ['leftFoot', 'rightFoot']) {
              const f = b.parts[leg];
              if (f && surf - f[1] > 0.05) { emit.ripple(f[0], f[2], strength * 0.8); any = true; }
            }
            if (!any) emit.ripple(rx, rz, strength * 0.7);
          }
        }
        s.idleT = clock + SPLASH.IDLE_GAP;
      } else if (clock >= s.idleT) {
        s.idleT = clock + SPLASH.IDLE_GAP * (0.7 + 0.6 * Math.random());
        emit.ripple(rx, rz, 0.18);
      }
    }
    for (const k of state.keys()) if (!seen.has(k)) state.delete(k);   // a body gone: forget it
  }
  return { update, get size() { return state.size; } };
}
