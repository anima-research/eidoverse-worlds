// Wind component evaluator (`@world.wind` + local 4-shape/global zone `wind`).
// Pure deterministic JS: windAt(st, pos, now) evaluates wind smoothly without Math.random,
// and applyWindToBody NEVER wakes resting dynamic crates.

import { worldPose, offChain } from "./protocol/sim-layer.js";
import { qRotate, qConj } from "./rot.js";
import { inZoneShape } from "./zone.js";

const fin = (x) => typeof x === "number" && Number.isFinite(x);
const v3 = (x) => Array.isArray(x) && x.length === 3 && x.every(fin);
const cmp = (a, b) => a.priority - b.priority || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

export const WIND_DEFAULTS = Object.freeze({
  direction: Object.freeze([1, 0, 0]),
  speed: 0,
  gust: 0.3,
  add: false,
  pushes: false,
});

function unitDir(d) {
  if (!v3(d)) return [1, 0, 0];
  const l = Math.sqrt(d[0] * d[0] + d[1] * d[1] + d[2] * d[2]);
  return l > 1e-6 ? [d[0] / l, d[1] / l, d[2] / l] : [1, 0, 0];
}

/** Validate a `wind` component value. Returns null when valid, else { code, reason, fix }. */
export function checkWindDef(st, id, comp, v) {
  if (!v || typeof v !== "object" || Array.isArray(v)) {
    return {
      code: "shape",
      reason: `${id}.${comp} must be an object {direction?, speed?, gust?, add?, pushes?}`,
      fix: "e.g. {direction: [1, 0, 0], speed: 6, gust: 0.3}",
    };
  }
  if (v.direction !== undefined) {
    if (!v3(v.direction)) {
      return { code: "shape", reason: `${id}.${comp}.direction must be [x, y, z]`, fix: "e.g. direction: [1, 0, 0]" };
    }
    const l = Math.hypot(v.direction[0], v.direction[1], v.direction[2]);
    if (!(l > 1e-6)) {
      return { code: "shape", reason: `${id}.${comp}.direction cannot be [0, 0, 0]`, fix: "give a non-zero direction vector, e.g. [1, 0, 0]" };
    }
  }
  if (v.speed !== undefined && !(fin(v.speed) && v.speed >= 0 && v.speed <= 40)) {
    return { code: "bounds", reason: `${id}.${comp}.speed must be 0..40 m/s`, fix: "set speed between 0 and 40" };
  }
  if (v.gust !== undefined && !(fin(v.gust) && v.gust >= 0 && v.gust <= 1)) {
    return { code: "bounds", reason: `${id}.${comp}.gust must be 0..1`, fix: "set gust between 0 and 1 (default 0.3)" };
  }
  if (v.add !== undefined && typeof v.add !== "boolean") {
    return { code: "shape", reason: `${id}.${comp}.add must be a boolean`, fix: "set add: true or false" };
  }
  if (v.pushes !== undefined && typeof v.pushes !== "boolean") {
    return { code: "shape", reason: `${id}.${comp}.pushes must be a boolean`, fix: "set pushes: true or false" };
  }
  return null;
}

/** Deterministic smooth gust factor around 1.0 given gust ∈ [0, 1], world pos, and time in ms. */
export function gustFactorAt(gust, pos, now = 0) {
  const g = fin(gust) ? Math.max(0, Math.min(1, gust)) : WIND_DEFAULTS.gust;
  if (g <= 0) return 1;
  const t = (fin(now) ? now : 0) * 0.001;
  const px = pos?.[0] ?? 0, py = pos?.[1] ?? 0, pz = pos?.[2] ?? 0;
  const wave = 0.6 * Math.sin(t * 1.7 + px * 0.13 + pz * 0.17) + 0.4 * Math.sin(t * 3.1 + py * 0.21);
  return Math.max(0, 1 + g * wave);
}

/** Collect all local wind zones (on non-@world entities with `wind` + `zone`) in ascending priority order. */
export function windZonesOf(st, { poseOf = (id) => worldPose(st, id) } = {}) {
  const out = [];
  for (const id of Object.keys(st?.entities ?? {})) {
    if (id === "@world") continue;
    const c = st.entities[id]?.c ?? {}, w = c.wind, z = c.zone;
    if (!w || typeof w !== "object" || !z || offChain(st, id)) continue;
    const priority = Number.isInteger(z.priority) ? z.priority : 0;
    const base = {
      id,
      priority,
      direction: unitDir(w.direction ?? WIND_DEFAULTS.direction),
      speed: fin(w.speed) ? Math.max(0, Math.min(40, w.speed)) : WIND_DEFAULTS.speed,
      gust: fin(w.gust) ? Math.max(0, Math.min(1, w.gust)) : WIND_DEFAULTS.gust,
      add: w.add === true,
      pushes: w.pushes === true,
    };
    if (z.global === true) {
      out.push({ ...base, global: true, q: [0, 0, 0, 1] });
      continue;
    }
    const shape = z.shape;
    if (!["box", "sphere", "capsule", "cylinder"].includes(shape)) continue;
    if (shape === "box" && !v3(z.size)) continue;
    if ((shape === "sphere" || shape === "capsule" || shape === "cylinder") && !(fin(z.radius) && z.radius > 0)) continue;
    if ((shape === "capsule" || shape === "cylinder") && !(fin(z.height) && z.height > 0)) continue;
    const pose = poseOf(id);
    if (!pose) continue;
    const scale = v3(pose.scale) ? pose.scale.map(Math.abs) : [1, 1, 1];
    const q = Array.isArray(pose.q) && pose.q.length === 4 && pose.q.every(fin) ? [...pose.q] : [0, 0, 0, 1];
    const center = [...pose.pos];
    const toLocal = (p) => qRotate(qConj(q), [p[0] - center[0], p[1] - center[1], p[2] - center[2]]);
    const geom = shape === "box"
      ? { shape, size: z.size.map((x, i) => Math.abs(x) * scale[i]) }
      : shape === "sphere"
        ? { shape, radius: z.radius * Math.max(scale[0], scale[1], scale[2]) }
        : { shape, radius: z.radius * Math.max(scale[0], scale[2]), height: z.height * scale[1] };
    out.push({ ...base, global: false, q, center, toLocal, ...geom });
  }
  return out.sort(cmp);
}

/** Pure wind evaluator at world point `pos` and epoch time `now` (ms).
 *  Starts from `@world.wind` (if present), then applies containing local wind zones in priority order
 *  (`add: true` adds to the wind vector; `add: false` replaces it).
 *  Returns `{ velocity: [vx, vy, vz], speed, pushes, sources }`. */
export function windAt(st, pos, now = 0, { poseOf = (id) => worldPose(st, id), zones = null } = {}) {
  let vx = 0, vy = 0, vz = 0;
  let pushes = false;
  const sources = [];

  const gw = st?.entities?.["@world"]?.c?.wind;
  if (gw && typeof gw === "object") {
    const sp = fin(gw.speed) ? Math.max(0, Math.min(40, gw.speed)) : WIND_DEFAULTS.speed;
    if (sp > 0) {
      const dir = unitDir(gw.direction ?? WIND_DEFAULTS.direction);
      const gf = gustFactorAt(gw.gust, pos, now);
      vx = dir[0] * sp * gf;
      vy = dir[1] * sp * gf;
      vz = dir[2] * sp * gf;
      if (gw.pushes === true) pushes = true;
      sources.push("@world");
    }
  }

  const list = zones ?? windZonesOf(st, { poseOf });
  for (const z of list) {
    if (!inZoneShape(pos, z)) continue;
    const worldDir = z.global ? z.direction : qRotate(z.q, z.direction);
    const gf = gustFactorAt(z.gust, pos, now);
    const ax = worldDir[0] * z.speed * gf;
    const ay = worldDir[1] * z.speed * gf;
    const az = worldDir[2] * z.speed * gf;
    if (z.add) {
      vx += ax;
      vy += ay;
      vz += az;
      if (z.pushes) pushes = true;
      sources.push(z.id);
    } else {
      vx = ax;
      vy = ay;
      vz = az;
      pushes = z.pushes;
      sources.length = 0;
      sources.push(z.id);
    }
  }

  const speed = Math.sqrt(vx * vx + vy * vy + vz * vz);
  return { velocity: [vx, vy, vz], speed, pushes, sources };
}

/** Apply wind drag to a physics body ONLY if it is already awake and non-static.
 *  NEVER wakes resting dynamic crates (spec §5.8). Returns true iff velocity was modified. */
export function applyWindToBody(body, wind, dt, drag = 0.5) {
  if (!body || body.static || !body.awake || body.resting) return false;
  if (!wind || !wind.pushes || !(wind.speed > 0) || !(dt > 0)) return false;
  const k = Math.min(1, drag * dt);
  body.v[0] += (wind.velocity[0] - body.v[0]) * k;
  body.v[1] += (wind.velocity[1] - body.v[1]) * k;
  body.v[2] += (wind.velocity[2] - body.v[2]) * k;
  return true;
}
