import { worldPose, offChain } from "./protocol/simlayer.js";
import { r3 } from "./protocol/round.js";
import { qHeading } from "./rot.js";
import { MOVER } from "./mover.js";
import { KILL_MARGIN } from "./protocol/physconst.js";
export { KILL_MARGIN };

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
 *  Always stays inside sp.radius (with a 1 cm wire-rounding margin) and inside bounds when provided. */
export function pickSpawnPos(sp, { occupied = [], bounds = null, arrivingSlot = 0, minSep = 1.0, samples = 24 } = {}) {
  if (!sp || !v3(sp.pos)) return [...DEFAULT_SPAWN.pos];
  const base = [...sp.pos];
  const rad = Number.isFinite(sp.radius) ? sp.radius : DEFAULT_SPAWN.radius;
  const R = Math.max(0, rad - 0.02);
  if (!(R > 0)) return base;
  const boxed = !!bounds && v3(bounds.min) && v3(bounds.max);
  const valid = (p) => Math.hypot(p[0] - base[0], p[2] - base[2]) <= rad && (!boxed || !outsideWorld(bounds, p));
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
