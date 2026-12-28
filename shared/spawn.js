import { worldPose, offChain } from "./protocol/sim-layer.js";
import { r3 } from "./protocol/round.js";
import { qHeading } from "./rot.js";
import { MOVER } from "./mover.js";
import { KILL_MARGIN } from "./protocol/phys-const.js";
import { CORE_RADIUS_M, DEFAULT_SPACE_M } from "./protocol/consent.js";
import { clampBodyScale } from "./presence-wire.js";
import { admits } from "./protocol/authority/rights.js";
export { KILL_MARGIN };

/** Horizontal clearance radius around one body: core radius + #524 personal-space margin (0.65 m). */
export const BODY_AVOID_R = +(CORE_RADIUS_M + DEFAULT_SPACE_M).toFixed(2);
/** Floor for avatar-size-aware clearance so small (0.5x) bodies still keep polite room (0.45 m). */
export const BODY_AVOID_MIN_R = 0.45;
/** Cap for avatar-size-aware clearance so a giant or wide avatar cannot wall off a doorway or corridor (1.25 m). */
export const BODY_AVOID_MAX_R = 1.25;
/** Center-to-center spacing when landing beside someone on spawn/dismount: two core radii + #524 personal-space margin (0.95 m). */
export const BODY_SEP_M = +(CORE_RADIUS_M * 2 + DEFAULT_SPACE_M).toFixed(2);
/** Bare-sit overlap trigger: matches walk's close-approach boundary (CORE_RADIUS_M = 0.30 m) so friends sitting close stay put. */
export const BODY_SIT_OVERLAP_M = CORE_RADIUS_M;
/** Bare-sit unstack step: two core radii (0.60 m) so shoulders clear without pushing friends 1.5 m away. */
export const BODY_SIT_STEP_M = +(CORE_RADIUS_M * 2).toFixed(2);
/** Shared vertical window for treating two bodies as on the same floor (1.8 m). */
export const BODY_SAME_FLOOR_M = 1.8;

/** Compute one avatar's horizontal avoidance radius from its unscaled half-width and live body scale, capped at BODY_AVOID_MAX_R. */
export function bodyAvoidRadius(halfWidth = CORE_RADIUS_M, scale = 1) {
  const hw = Number.isFinite(halfWidth) && halfWidth > 0 ? halfWidth : CORE_RADIUS_M;
  const s = clampBodyScale(scale);
  return Math.min(BODY_AVOID_MAX_R, Math.max(BODY_AVOID_MIN_R, +(hw * s + DEFAULT_SPACE_M).toFixed(2)));
}

const v3 = (a) => Array.isArray(a) && a.length === 3 && a.every(Number.isFinite);
/** Normalize an occupied-body entry from either `[x, y, z]` or `{ x, y, z, r? }` into `{ x, y, z, r }`. */
export function occupiedEntry(o) {
  if (v3(o)) return { x: o[0], y: o[1], z: o[2], r: BODY_AVOID_R };
  if (o && typeof o === "object" && Number.isFinite(o.x) && Number.isFinite(o.y) && Number.isFinite(o.z)) {
    const r = Number.isFinite(o.r) && o.r > 0 ? Math.min(BODY_AVOID_MAX_R, o.r) : BODY_AVOID_R;
    return { x: o.x, y: o.y, z: o.z, r };
  }
  return null;
}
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
    out.push({
      id,
      pos: [...t.pos],
      yaw: qHeading(t.q ?? [0, 0, 0, 1]),
      radius: Number.isFinite(p.radius) ? p.radius : MOVER.track.spawnR,
      ...(Number.isInteger(p.priority) ? { priority: p.priority } : {}),
      ...(p.who !== undefined ? { who: p.who } : {}),
      ...Object.fromEntries(["title", "team", "group"].filter((k) => typeof p[k] === "string").map((k) => [k, p[k]])),
    });
  }
  return out;
}

function spawnAdmits(st, s, { actor } = {}) {
  if (s.who === undefined || s.who === null) return true;
  if (actor) return admits(st, actor, s.who);
  return s.who === "basic";
}

/** The arrival a body takes: {id, pos, yaw, radius}, or null when the world declares none.
 *  Filters by `{team?, group?, actor?}` (`who`) and picks highest `priority`
 *  (`@world.spawn` has priority 0 and wins ties at 0; else id order). */
export function spawnOf(st, { team, group, actor } = {}) {
  const fits = (s) => (team === undefined || s.team === team)
    && (group === undefined || s.group === group)
    && (s.id !== "@world" || (team === undefined && group === undefined))
    && spawnAdmits(st, s, { actor });
  const pool = spawnsOf(st).filter(fits);
  if (!pool.length) return null;
  let best = pool[0], bestPrio = best.priority ?? 0;
  for (let i = 1; i < pool.length; i++) {
    const p = pool[i].priority ?? 0;
    if (p > bestPrio) { best = pool[i]; bestPrio = p; }
  }
  return best;
}

/** Where a body that fell out of the world goes back to: spawnOf's place, else the origin facing +z. Where a body sent
 *  there would read as fallen at once (belowWorld) or the authority refuses the place (outsideWorld), the box's centre
 *  at its floor instead (id null; a fall must end somewhere, #215); null only when that fails too. */
export function fallBackOf(st, opts = {}) {
  const sp = spawnOf(st, opts) ?? { id: null, pos: [0, 0, 0], yaw: 0, radius: MOVER.track.spawnR };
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
  for (const raw of occupied ?? []) {
    const o = occupiedEntry(raw);
    if (!o) continue;
    if (Math.abs(o.y - base[1]) >= BODY_SAME_FLOOR_M) continue;
    const req = Number.isFinite(raw?.sep) && raw.sep > 0 ? raw.sep : Math.max(minSep, o.r + CORE_RADIUS_M);
    if (Math.hypot(o.x - base[0], o.z - base[2]) <= R + req) nearby.push({ ...o, req });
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

  const minMargin = (p) => {
    let best = Infinity;
    for (const o of nearby) {
      const m = Math.hypot(p[0] - o.x, p[2] - o.z) - o.req;
      if (m < best) best = m;
    }
    return best;
  };
  // Offset spiral search by arrivingSlot even when nearby > 0 so simultaneous pose-less joiners pick distinct spots.
  const order = slot > 0
    ? Array.from({ length: samples }, (_, j) => ((slot - 1 + j) % samples) + 1).concat(0)
    : Array.from({ length: samples + 1 }, (_, k) => k);
  let bestCand = null, bestMargin = -Infinity;
  for (const k of order) {
    const cand = k === 0 ? base : spiralAt(k);
    if (!valid(cand)) continue;
    const m = minMargin(cand);
    if (m >= 0) return cand;
    if (m > bestMargin) { bestMargin = m; bestCand = cand; }
  }
  return bestCand ?? base;
}

/** Step cleanly beside nearby bodies if `origin` is closer than `triggerDist` (default `minSep`) to anyone on the same
 *  floor. First tries the smallest step directly away from the nearest overlapping body to distance `minSep`; falls back
 *  to pickSpawnPos's Vogel golden-angle spiral if blocked by a wall or third person. Returns `origin` unchanged when clear. */
export function pickBesidePos(origin, { occupied = [], bounds = null, triggerDist = undefined, minSep = BODY_SEP_M, maxRadius = 2.0, isClear = null } = {}) {
  if (!v3(origin)) return [...DEFAULT_SPAWN.pos];
  const trig = Number.isFinite(triggerDist) ? triggerDist : minSep;
  const sameFloor = [];
  let nearest = null, nearestMargin = Infinity, nearestD = Infinity;
  for (const raw of occupied ?? []) {
    const o = occupiedEntry(raw);
    if (!o) continue;
    if (Math.abs(o.y - origin[1]) >= BODY_SAME_FLOOR_M) continue;
    const extra = Math.max(0, o.r - BODY_AVOID_R);
    const entry = { ...o, sep: minSep + extra };
    sameFloor.push(entry);
    const d = Math.hypot(origin[0] - o.x, origin[2] - o.z);
    const m = d - (trig + extra);
    if (m < 0 && m < nearestMargin) { nearestMargin = m; nearestD = d; nearest = entry; }
  }
  if (!nearest) return [...origin];
  // Smallest step directly away from the nearest overlapping body (avoids jumping 1.5 m along an arbitrary spiral angle).
  const dx = nearestD > 1e-4 ? (origin[0] - nearest.x) / nearestD : 1;
  const dz = nearestD > 1e-4 ? (origin[2] - nearest.z) / nearestD : 0;
  const targetR = nearest.sep + 0.01;
  const direct = [r3(nearest.x + dx * targetR), origin[1], r3(nearest.z + dz * targetR)];
  const boxed = !!bounds && v3(bounds.min) && v3(bounds.max);
  if (Math.hypot(direct[0] - origin[0], direct[2] - origin[2]) <= maxRadius
    && (!boxed || !outsideWorld(bounds, direct))
    && (!isClear || isClear(direct))
    && sameFloor.every((o) => Math.hypot(direct[0] - o.x, direct[2] - o.z) >= o.sep - 1e-3)) {
    return direct;
  }
  return pickSpawnPos({ pos: origin, radius: maxRadius }, { occupied: sameFloor, bounds, minSep, isClear });
}

const SIDESTEP_MARGIN = 0.15;
const SIDESTEP_LEAD = 1.0;
const SIDESTEP_MAX_CLUSTER = 4;

/** One wall-aware local sidestep around dynamic bodies along segment `a -> b`, shared by agent planning
 *  (`shared/nav-grid.js`) and browser click-to-walk (`client/lib/player/controller.js`).
 *  - `a, b`: `{ x, y, z }`
 *  - `bodies`: `[{ x, y, z, r? }]` (preserves per-body `r`, defaulting to `BODY_AVOID_R`, for avatar-width scaling)
 *  - `ok(from, to)`: caller's static-world walkability check returning grounded `{ x, y, z }` if `from -> to` is clear, else `null`.
 *  Returns intermediate waypoints to insert between `a` and `b` (`[]` means walk straight, never trapping or blocking). */
export function sidestep(a, b, bodies, ok, { ahead = Infinity, maxClusters = 32 } = {}) {
  const dx = b.x - a.x, dz = b.z - a.z, len = Math.hypot(dx, dz);
  if (!(len > 0.2) || !bodies?.length) return [];
  const fx = dx / len, fz = dz / len, nx = -fz, nz = fx;
  const yLo = Math.min(a.y, b.y) - BODY_SAME_FLOOR_M, yHi = Math.max(a.y, b.y) + BODY_SAME_FLOOR_M;
  const B = [];
  for (const raw of bodies) {
    const o = occupiedEntry(raw);
    if (!o) continue;
    if (o.y < yLo || o.y > yHi) continue;
    const baseR = o.r;
    const s = (o.x - a.x) * fx + (o.z - a.z) * fz, l = (o.x - a.x) * nx + (o.z - a.z) * nz;
    // Standing beside someone or approaching them intentionally: keep only the circle radius both ends lie outside.
    const r = Math.min(baseR, Math.hypot(s, l) - 0.1, Math.hypot(s - len, l) - 0.1);
    if (r >= 0.1) B.push({ s, l, r: [r, Math.min(r, CORE_RADIUS_M)] });
  }
  if (!B.length) return [];
  const P = ([s, l]) => ({ x: a.x + fx * s + nx * l, y: a.y + (b.y - a.y) * (s / len), z: a.z + fz * s + nz * l });
  const near = (o, t, p, q) => {
    const ex = q[0] - p[0], ez = q[1] - p[1], l2 = ex * ex + ez * ez;
    const u = l2 > 1e-12 ? Math.max(0, Math.min(1, ((o.s - p[0]) * ex + (o.l - p[1]) * ez) / l2)) : 0;
    return Math.hypot(p[0] + ex * u - o.s, p[1] + ez * u - o.l) < o.r[t];
  };
  const out = [];
  let cur = 0, at = a, n = 0;
  const blockers = B.filter((o) => Math.abs(o.l) < o.r[0] && o.s > 0 && o.s < Math.min(len, ahead)).sort((p, q) => p.s - q.s);
  for (const first of blockers) {
    if (first.s <= cur) continue;
    if (++n > maxClusters) break;
    search: for (const t of [0, 1]) {
      if (t === 1 && Math.abs(first.l) >= first.r[1]) break search;
      for (const side of first.l >= 0 ? [-1, 1] : [1, -1]) {
        const cl = [first];
        let line = null;
        while (cl.length <= SIDESTEP_MAX_CLUSTER) {
          const off = Math.max(...cl.map((o) => side * o.l + o.r[t] + SIDESTEP_MARGIN));
          const maxR = Math.max(...cl.map((o) => o.r[t]));
          const s0 = Math.min(...cl.map((o) => o.s)), s1 = Math.max(...cl.map((o) => o.s));
          const minLead = off > maxR ? (maxR * off) / Math.sqrt(off * off - maxR * maxR) + 0.05 : SIDESTEP_LEAD;
          const lead = Math.max(SIDESTEP_LEAD, off * 1.5, minLead);
          const pre = Math.max(cur, s0 - lead), post = Math.min(len, s1 + lead);
          line = [[pre, 0], [s0, side * off], ...(s1 > s0 + 0.05 ? [[s1, side * off]] : []), [post, 0]];
          const hit = B.find((o) => line.some((p, k) => k && near(o, t, line[k - 1], p)));
          if (!hit) break;
          line = null;
          if (cl.includes(hit)) break;
          cl.push(hit);
        }
        if (!line) continue;
        const pts = [];
        let from = at, good = true;
        for (const p of line) {
          if (p[0] <= cur + 0.05 && p[1] === 0) continue;
          const isEnd = p[0] >= len - 1e-9 && p[1] === 0;
          const q = ok(from, isEnd ? b : P(p));
          if (!q) { good = false; break; }
          if (!isEnd) pts.push(q);
          from = q;
        }
        if (!good) continue;
        out.push(...pts);
        cur = line.at(-1)[0];
        at = from;
        break search;
      }
    }
  }
  return out;
}

/** One tick of browser click-to-walk steering using wall-aware `sidestep` (when `ok` is provided).
 *  Caches active sidestep waypoints on `a.wps` until reached (or invalidated by `ok`) so the walker completes
 *  the full detour instead of re-shrinking the circle every frame.
 *  Returns `{ done: "arrived" | "timeout" | "blocked" }` or `{ dir: [sx, sz] }`. */
export function autoWalkStep(a, pos, occupied, now, ok = null) {
  const dx = a.x - pos[0], dz = a.z - pos[2], d = Math.hypot(dx, dz);
  if (a.until?.() || d < 0.12) return { done: "arrived" };
  if (now - a.t0 > a.ms) return { done: "timeout" };
  if (d < a.best - 0.05) { a.best = d; a.bestAt = now; }
  if (now - a.bestAt > 900) return { done: "blocked" };
  const here = { x: pos[0], y: pos[1], z: pos[2] };
  if (a.wps?.length) {
    const passed = (w, n) => Math.hypot(w.x - pos[0], w.z - pos[2]) < 0.12
      || Math.hypot(n.x - pos[0], n.z - pos[2]) <= Math.hypot(n.x - w.x, n.z - w.z);
    while (a.wps.length && passed(a.wps[0], a.wps[1] ?? a)) a.wps.shift();
    if (a.wps.length && ok && !ok(here, a.wps[0])) a.wps = null;
  }
  if (!a.wps?.length && ok && occupied?.length) {
    const bodies = occupied.map(occupiedEntry).filter(Boolean);
    const pts = sidestep(here, { x: a.x, y: pos[1], z: a.z }, bodies, ok, { ahead: 4.0, maxClusters: 4 });
    if (pts.length) a.wps = pts;
  }
  const tx = a.wps?.length ? a.wps[0].x : a.x;
  const tz = a.wps?.length ? a.wps[0].z : a.z;
  const vx = tx - pos[0], vz = tz - pos[2], vl = Math.hypot(vx, vz);
  return { dir: vl > 1e-6 ? [vx / vl, vz / vl] : [dx / d, dz / d] };
}

export const outsideWorld = (B, p) => p[0] < B.min[0] || p[0] > B.max[0] || p[2] < B.min[2] || p[2] > B.max[2] || p[1] > B.max[1];

/** The arrival places `actor` may use (or `[fallBackOf]` when spawns exist but none admit `actor`). */
export function spawnsFor(st, opts = {}) {
  const all = spawnsOf(st);
  if (!all.length) return [];
  const allowed = all.filter((s) => spawnAdmits(st, s, opts));
  if (allowed.length) return allowed;
  const fb = fallBackOf(st, opts);
  return fb ? [fb] : [];
}

/** Is `p` within an arrival place's radius that admits `actor`? True when the world declares no spawns at all.
 *  If spawns exist but none admit `actor`, falls back to the usual start (`fallBackOf`) so gating a spawn never locks
 *  visitors out of the world (that is `@world.access`'s job). */
export function atASpawn(st, p, opts = {}) {
  const all = spawnsOf(st);
  if (!all.length) return true;
  return spawnsFor(st, opts).some((s) => Math.hypot(s.pos[0] - p[0], s.pos[1] - p[1], s.pos[2] - p[2]) <= s.radius);
}

/** Has a body at `p` fallen out of the world (more than KILL_MARGIN below @world.bounds.min.y)? False with no bounds. A seated
 *  or climbing body is exempt: the caller says so (`riding`). */
export function belowWorld(st, p, { riding = false } = {}) {
  const B = st?.entities?.["@world"]?.c.bounds;
  return !riding && !!B && v3(B.min) && v3(p) && p[1] < B.min[1] - KILL_MARGIN;
}
/** The act's reason for a KillZ respawn (move {teleport: true, reason}). */
export const FELL = "below-bounds";
