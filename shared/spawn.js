import { worldPose, offChain } from "./protocol/simlayer.js";
import { r3 } from "./protocol/round.js";
import { qHeading } from "./rot.js";
import { MOVER } from "./mover.js";
import { KILL_MARGIN } from "./protocol/physconst.js";
import { CORE_RADIUS_M, DEFAULT_SPACE_M } from "./protocol/consent.js";
export { KILL_MARGIN };

/** Horizontal clearance radius around one body: core radius + #524 personal-space margin (0.65 m). */
export const BODY_AVOID_R = +(CORE_RADIUS_M + DEFAULT_SPACE_M).toFixed(2);
/** Center-to-center spacing when landing beside someone: two core radii + #524 personal-space margin (0.95 m). */
export const BODY_SEP_M = +(CORE_RADIUS_M * 2 + DEFAULT_SPACE_M).toFixed(2);

const v3 = (a) => Array.isArray(a) && a.length === 3 && a.every(Number.isFinite);
const GOLDEN_ANGLE = Math.PI * (3 - Math.sqrt(5));

/** Effective arrival defaults when @world.spawn is unset: origin facing +z, 2 m spread radius. */
export const DEFAULT_SPAWN = Object.freeze({ id: null, pos: Object.freeze([0, 0, 0]), yaw: 0, radius: MOVER.track.spawnR });

/** Every arrival place: @world's spawn first (when declared), then each spawn-point thing in id order (switched-off ones
 *  left out): [{id, pos, yaw, radius, title?, team?, group?}]. A spawn-point faces its world rotation and takes MOVER's 2 m. */
export function spawnsOf(st) {
  const out = [], sp = st?.entities?.["@world"]?.c.spawn;
  if (sp && v3(sp.pos)) out.push({ id: "@world", pos: [...sp.pos], yaw: Number.isFinite(sp.yaw) ? sp.yaw : 0, radius: Number.isFinite(sp.radius) ? sp.radius : MOVER.track.spawnR });
  for (const id of Object.keys(st?.entities ?? {}).sort()) {
    const p = st.entities[id].c["spawn-point"]; if (id === "@world" || !p || typeof p !== "object" || offChain(st, id)) continue;
    const t = worldPose(st, id); if (!t || !v3(t.pos)) continue;
    out.push({ id, pos: [...t.pos], yaw: qHeading(t.q ?? [0, 0, 0, 1]), radius: MOVER.track.spawnR, ...Object.fromEntries(["title", "team", "group"].filter((k) => typeof p[k] === "string").map((k) => [k, p[k]])) });
  }
  return out;
}

/** The arrival a body takes: {id, pos, yaw, radius}, or null when the world declares none. The rule: among the places that fit
 *  what is asked ({team?, group?}: a spawn-point of that team or group; @world's spawn fits only an ask of neither), @world's
 *  spawn when it is one of them, else the first by id. */
export function spawnOf(st, { team, group } = {}) {
  const fits = (s) => (team === undefined || s.team === team) && (group === undefined || s.group === group) && (s.id !== "@world" || (team === undefined && group === undefined));
  return spawnsOf(st).find(fits) ?? null;
}

/** Where a body that fell out of the world goes back to: spawnOf's place, else the origin facing +z. Where a body sent
 *  there would read as fallen at once (belowWorld) or the authority refuses the place (outsideWorld), the box's centre
 *  at its floor instead (id null; a fall must end somewhere, #215); null only when that fails too. */
export function fallBackOf(st) {
  const sp = spawnOf(st) ?? { id: null, pos: [0, 0, 0], yaw: 0, radius: MOVER.track.spawnR };
  const B = st?.entities?.["@world"]?.c.bounds, boxed = !!B && v3(B.min) && v3(B.max);
  const fails = (p) => belowWorld(st, p) || (boxed && outsideWorld(B, p));
  if (!fails(sp.pos)) return sp;
  const mid = boxed ? [(B.min[0] + B.max[0]) / 2, B.min[1], (B.min[2] + B.max[2]) / 2] : null;
  return mid && !fails(mid) ? { id: null, pos: mid, yaw: 0, radius: MOVER.track.spawnR } : null;
}

/** Choose a non-stacking arrival spot within sp.radius (Vogel spiral + max-min fallback).
 *  Solo arrival (no nearby occupied bodies and arrivingSlot === 0) returns exact sp.pos so sightlines stay stable.
 *  Always stays inside sp.radius (with a 1 cm wire-rounding margin), inside bounds, and passing optional `isClear`. */
export function pickSpawnPos(sp, { occupied = [], bounds = null, arrivingSlot = 0, minSep = 1.0, samples = 24, isClear = null } = {}) {
  if (!sp || !v3(sp.pos)) return [...DEFAULT_SPAWN.pos];
  const base = [...sp.pos];
  const rad = Number.isFinite(sp.radius) ? sp.radius : DEFAULT_SPAWN.radius;
  const R = Math.max(0, rad - 0.02);
  if (!(R > 0)) return base;
  const boxed = !!bounds && v3(bounds.min) && v3(bounds.max);
  const valid = (p) => Math.hypot(p[0] - base[0], p[2] - base[2]) <= rad
    && (!boxed || !outsideWorld(bounds, p))
    && (!isClear || isClear(p));
  const nearby = [];
  for (const o of occupied ?? []) {
    if (!v3(o)) continue;
    if (Math.abs(o[1] - base[1]) >= 2.0) continue;
    if (Math.hypot(o[0] - base[0], o[2] - base[2]) <= R + minSep) nearby.push(o);
  }
  const slot = Number.isInteger(arrivingSlot) && arrivingSlot > 0 ? arrivingSlot : 0;
  if (nearby.length === 0 && slot === 0 && valid(base)) return base;

  // Start the first spiral ring 1 cm past minSep whenever R permits so mm rounding never drops k=1 below minSep.
  const rStart = Math.min(R, minSep + 0.01);
  const spiralAt = (k) => {
    const r = R >= minSep
      ? rStart + (R - rStart) * Math.sqrt((k - 1) / Math.max(1, samples - 1))
      : R * Math.sqrt(k / samples);
    const a = k * GOLDEN_ANGLE;
    return [r3(base[0] + r * Math.cos(a)), base[1], r3(base[2] + r * Math.sin(a))];
  };
  if (nearby.length === 0 && slot > 0) {
    for (let j = 0; j < samples; j++) {
      const k = ((slot - 1 + j) % samples) + 1;
      const cand = spiralAt(k);
      if (valid(cand)) return cand;
    }
    return base;
  }

  const minDist = (p) => {
    let best = Infinity;
    for (const o of nearby) {
      const d = Math.hypot(p[0] - o[0], p[2] - o[2]);
      if (d < best) best = d;
    }
    return best;
  };
  // Offset spiral search by arrivingSlot even when nearby > 0 so simultaneous pose-less joiners pick distinct spots.
  const order = slot > 0
    ? Array.from({ length: samples }, (_, j) => ((slot - 1 + j) % samples) + 1).concat(0)
    : Array.from({ length: samples + 1 }, (_, k) => k);
  let bestCand = null, bestDist = -1;
  for (const k of order) {
    const cand = k === 0 ? base : spiralAt(k);
    if (!valid(cand)) continue;
    const d = minDist(cand);
    if (d >= minSep) return cand;
    if (d > bestDist) { bestDist = d; bestCand = cand; }
  }
  return bestCand ?? base;
}

/** Step cleanly beside nearby bodies if `origin` overlaps anyone within `minSep` (default `BODY_SEP_M` = 0.95 m),
 *  reusing pickSpawnPos's Vogel golden-angle spiral. Returns `origin` unchanged when already clear. */
export function pickBesidePos(origin, { occupied = [], bounds = null, minSep = BODY_SEP_M, maxRadius = 2.0, samples = 24, isClear = null } = {}) {
  if (!v3(origin)) return [...DEFAULT_SPAWN.pos];
  let crowded = false;
  for (const o of occupied ?? []) {
    if (!v3(o)) continue;
    if (Math.abs(o[1] - origin[1]) >= 2.0) continue;
    if (Math.hypot(o[0] - origin[0], o[2] - origin[2]) < minSep) { crowded = true; break; }
  }
  if (!crowded) return [...origin];
  return pickSpawnPos({ pos: origin, radius: maxRadius }, { occupied, bounds, minSep, samples, isClear });
}

/** Smooth tangential detour around nearby bodies on the same floor during straight-line auto-walking (browser click-to-walk).
 *  Returns normalized `[dx, dz]` (unchanged when path ahead is clear). */
export function steerAroundBodies(pos, dirXZ, occupied = [], { radius = BODY_AVOID_R, lookAhead = 1.6, goalDist = Infinity } = {}) {
  if (!v3(pos) || !Array.isArray(dirXZ) || dirXZ.length < 2) return dirXZ;
  const len = Math.hypot(dirXZ[0], dirXZ[1]);
  if (!(len > 1e-6)) return [0, 0];
  const fx = dirXZ[0] / len, fz = dirXZ[1] / len;
  let blocker = null, bestAlong = Infinity;
  for (const o of occupied ?? []) {
    if (!v3(o) || Math.abs(o[1] - pos[1]) >= 1.8) continue;
    const vx = o[0] - pos[0], vz = o[2] - pos[2];
    const along = vx * fx + vz * fz;
    if (along <= 0.05 || along > lookAhead || along >= goalDist - 0.15) continue;
    const lateral = vx * -fz + vz * fx; // signed distance to the right/left of forward
    if (Math.abs(lateral) < radius && along < bestAlong) {
      bestAlong = along;
      blocker = { along, lateral };
    }
  }
  if (!blocker) return [fx, fz];
  // Steer smoothly away from the blocker's side (if dead-center, pass to the right)
  const sign = blocker.lateral >= 0 ? -1 : 1;
  const urgency = Math.min(1, (radius - Math.abs(blocker.lateral)) / radius + 0.35);
  const rx = -fz * sign * urgency;
  const rz = fx * sign * urgency;
  const nx = fx + rx, nz = fz + rz;
  const nlen = Math.hypot(nx, nz);
  return nlen > 1e-6 ? [nx / nlen, nz / nlen] : [fx, fz];
}

export const outsideWorld = (B, p) => p[0] < B.min[0] || p[0] > B.max[0] || p[2] < B.min[2] || p[2] > B.max[2] || p[1] > B.max[1];

/** Is `p` within an arrival place's radius (any of them)? True when the world declares none. */
export function atASpawn(st, p) {
  const all = spawnsOf(st); return !all.length || all.some((s) => Math.hypot(s.pos[0] - p[0], s.pos[1] - p[1], s.pos[2] - p[2]) <= s.radius);
}

/** Has a body at `p` fallen out of the world (more than KILL_MARGIN below @world.bounds.min.y)? False with no bounds. A seated
 *  or climbing body is exempt: the caller says so (`riding`). */
export function belowWorld(st, p, { riding = false } = {}) {
  const B = st?.entities?.["@world"]?.c.bounds;
  return !riding && !!B && v3(B.min) && v3(p) && p[1] < B.min[1] - KILL_MARGIN;
}
/** The act's reason for a KillZ respawn (move {teleport: true, reason}). */
export const FELL = "below-bounds";
