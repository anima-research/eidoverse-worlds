// shared/stops.js — split `stops` component: validation, pure `evalStopsAt(def, playStop, nowMs)`,
// and `StopsEngine` for `do: "go"` transitions + `left`/`arrived` events.
// Leaves closed-form `motion` (`pendulum, spin, orbit, oscillate, path`) 100% untouched.
// Pure JS: zero Node/DOM dependencies.

import { qangle } from "./look-at.js";
import { SLUG_KEY_RE } from "./rules.js";

export const MIN_STOPS = 2;
export const MAX_STOPS = 32;
export const DEFAULT_STOP_SPEED = 1.5;       // m/s
export const DEFAULT_STOP_DEG_PER_SEC = 90;  // deg/s
export const DEFAULT_STOP_EASE = "smooth";
export const STOP_EASES = Object.freeze(["smooth", "linear"]);

const ALLOWED_STOPS_KEYS = new Set(["stops", "start", "speed", "degPerSec", "ease", "offset", "stop"]);
const ALLOWED_STOP_POSE_KEYS = new Set(["pos", "q"]);

const isFin = (n) => typeof n === "number" && Number.isFinite(n);
const isVec3 = (a, lim = 1e5) => Array.isArray(a) && a.length === 3 && a.every((x) => isFin(x) && Math.abs(x) <= lim);
const isUnitQ = (q) => Array.isArray(q) && q.length === 4 && q.every(isFin) && Math.abs(Math.hypot(...q) - 1) < 1e-2;
const normQ = (q) => {
  const n = Math.hypot(q[0], q[1], q[2], q[3]);
  return n > 1e-12 ? [q[0] / n, q[1] / n, q[2] / n, q[3] / n] : [0, 0, 0, 1];
};

function slerpQ(a, b, t) {
  let dot = a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3];
  let bx = b[0], by = b[1], bz = b[2], bw = b[3];
  if (dot < 0) {
    dot = -dot;
    bx = -bx; by = -by; bz = -bz; bw = -bw;
  }
  if (dot > 0.9995) {
    return normQ([
      a[0] + (bx - a[0]) * t,
      a[1] + (by - a[1]) * t,
      a[2] + (bz - a[2]) * t,
      a[3] + (bw - a[3]) * t,
    ]);
  }
  const theta = Math.acos(Math.min(1, Math.max(-1, dot)));
  const sinT = Math.sin(theta);
  const wa = Math.sin((1 - t) * theta) / sinT;
  const wb = Math.sin(t * theta) / sinT;
  return normQ([
    a[0] * wa + bx * wb,
    a[1] * wa + by * wb,
    a[2] * wa + bz * wb,
    a[3] * wa + bw * wb,
  ]);
}

/** Validate a `stops` component value at write time. Returns null when valid, or `{ code, reason, fix }`. */
export function checkStopsDef(_st, id, comp, v) {
  const at = `${id}.${comp}`;
  if (!v || typeof v !== "object" || Array.isArray(v)) {
    return { code: "shape", reason: `${at} must be an object {stops, start?, speed?, degPerSec?, ease?, offset?}`, fix: "e.g. {stops: {closed: {pos: [0,0,0]}, open: {pos: [0,3,0]}}}" };
  }
  for (const k of Object.keys(v)) {
    if (!ALLOWED_STOPS_KEYS.has(k)) {
      return { code: "schema", reason: `${at}: unknown key '${k}'`, fix: "allowed keys: stops, start, speed, degPerSec, ease, offset" };
    }
  }
  if (!v.stops || typeof v.stops !== "object" || Array.isArray(v.stops)) {
    return { code: "shape", reason: `${at}.stops must be a map of 2..32 named stops`, fix: "e.g. stops: {a: {pos: [0,0,0]}, b: {pos: [0,2,0]}}" };
  }
  const names = Object.keys(v.stops);
  if (names.length < MIN_STOPS || names.length > MAX_STOPS) {
    return { code: "bounds", reason: `${at}.stops must hold ${MIN_STOPS}..${MAX_STOPS} stops (got ${names.length})`, fix: "define between 2 and 32 named stops" };
  }
  for (const slug of names) {
    if (!SLUG_KEY_RE.test(slug)) {
      return { code: "shape", reason: `${at}.stops: invalid stop key '${slug}' (must match ${SLUG_KEY_RE.source})`, fix: "use lowercase slug keys like 'ground', 'floor-2'" };
    }
    const sp = v.stops[slug];
    if (!sp || typeof sp !== "object" || Array.isArray(sp)) {
      return { code: "shape", reason: `${at}.stops.${slug} must be {pos?, q?}`, fix: "e.g. {pos: [0, 3, 0]}" };
    }
    for (const pk of Object.keys(sp)) {
      if (!ALLOWED_STOP_POSE_KEYS.has(pk)) {
        return { code: "schema", reason: `${at}.stops.${slug}: unknown key '${pk}'`, fix: "a stop holds pos and/or q" };
      }
    }
    if (sp.pos !== undefined && !isVec3(sp.pos)) {
      return { code: "shape", reason: `${at}.stops.${slug}.pos must be [x, y, z] in metres`, fix: "e.g. [0, 3, 0]" };
    }
    if (sp.q !== undefined && !isUnitQ(sp.q)) {
      return { code: "shape", reason: `${at}.stops.${slug}.q must be a unit quaternion [x, y, z, w]`, fix: "e.g. [0, 0, 0, 1]" };
    }
  }
  if (v.start !== undefined) {
    if (typeof v.start !== "string" || !Object.hasOwn(v.stops, v.start)) {
      return { code: "shape", reason: `${at}.start '${v.start}' must name one of the keys in stops (${names.join(", ")})`, fix: `use one of: ${names.join(", ")}` };
    }
  }
  if (v.speed !== undefined && !(isFin(v.speed) && v.speed >= 0.05 && v.speed <= 1000)) {
    return { code: "bounds", reason: `${at}.speed must be 0.05..1000 m/s`, fix: "e.g. speed: 1.5" };
  }
  if (v.degPerSec !== undefined && !(isFin(v.degPerSec) && v.degPerSec >= 1 && v.degPerSec <= 36000)) {
    return { code: "bounds", reason: `${at}.degPerSec must be 1..36000 deg/s`, fix: "e.g. degPerSec: 90" };
  }
  if (v.ease !== undefined && !STOP_EASES.includes(v.ease)) {
    return { code: "shape", reason: `${at}.ease must be 'smooth' or 'linear'`, fix: "use 'smooth' or 'linear'" };
  }
  if (v.offset !== undefined && !(isFin(v.offset) && v.offset >= 0 && v.offset <= 3600)) {
    return { code: "bounds", reason: `${at}.offset must be 0..3600 s`, fix: "e.g. offset: 0" };
  }
  return null;
}

/** Return the default starting stop key of a `stops` definition. */
export function startStopOf(def) {
  if (!def || !def.stops || typeof def.stops !== "object") return null;
  if (typeof def.start === "string" && Object.hasOwn(def.stops, def.start)) return def.start;
  const keys = Object.keys(def.stops);
  return keys.length ? keys[0] : null;
}

/** Resolve a stop's parent-frame `{ pos, q }`, falling back to `baseTransform` or identity. */
export function stopPoseOf(def, slug, baseTransform = null) {
  const basePos = Array.isArray(baseTransform?.pos) && baseTransform.pos.length === 3 ? baseTransform.pos : [0, 0, 0];
  const baseQ = Array.isArray(baseTransform?.q) && baseTransform.q.length === 4 ? normQ(baseTransform.q) : [0, 0, 0, 1];
  const sp = def?.stops && typeof slug === "string" && Object.hasOwn(def.stops, slug) ? def.stops[slug] : null;
  return {
    pos: Array.isArray(sp?.pos) && sp.pos.length === 3 ? [sp.pos[0], sp.pos[1], sp.pos[2]] : [basePos[0], basePos[1], basePos[2]],
    q: Array.isArray(sp?.q) && sp.q.length === 4 ? normQ(sp.q) : [baseQ[0], baseQ[1], baseQ[2], baseQ[3]],
  };
}

/** Pure evaluator for `stops` at `nowMs`.
 *  - `def`: entity's `stops` component
 *  - `playStop`: `<id>/stops.stop` play-overlay record `{ from, to, at, dur, pos0, q0 }` (or null)
 *  - `nowMs`: current timestamp in ms
 *  - `baseTransform`: optional entity authored `transform` fallback for omitted pos/q
 *  Returns `{ stop, from, to, pos, q, moving, t }`. */
export function evalStopsAt(def, playStop, nowMs, baseTransform = null) {
  const start = startStopOf(def);
  if (!def || !start) {
    const fallback = stopPoseOf(null, null, baseTransform);
    return { stop: null, from: null, to: null, pos: fallback.pos, q: fallback.q, moving: false, t: 1 };
  }
  if (!playStop || typeof playStop !== "object" || typeof playStop.to !== "string" || !Object.hasOwn(def.stops, playStop.to)) {
    const p = stopPoseOf(def, start, baseTransform);
    return { stop: start, from: start, to: start, pos: p.pos, q: p.q, moving: false, t: 1 };
  }
  const dst = stopPoseOf(def, playStop.to, baseTransform);
  const srcFallback = stopPoseOf(def, playStop.from ?? start, baseTransform);
  const pos0 = Array.isArray(playStop.pos0) && playStop.pos0.length === 3 ? playStop.pos0 : srcFallback.pos;
  const q0 = Array.isArray(playStop.q0) && playStop.q0.length === 4 ? normQ(playStop.q0) : srcFallback.q;
  const dur = isFin(playStop.dur) && playStop.dur > 0 ? playStop.dur : 0;
  const at = isFin(playStop.at) ? playStop.at : nowMs;
  const elapsed = Math.max(0, nowMs - at);
  const t = dur > 0 ? Math.min(1, elapsed / dur) : 1;
  const ease = def.ease === "linear" ? "linear" : DEFAULT_STOP_EASE;
  const u = ease === "linear" ? t : t * t * (3 - 2 * t);
  const pos = [
    pos0[0] + (dst.pos[0] - pos0[0]) * u,
    pos0[1] + (dst.pos[1] - pos0[1]) * u,
    pos0[2] + (dst.pos[2] - pos0[2]) * u,
  ];
  const q = slerpQ(q0, dst.q, u);
  return {
    stop: t >= 1 ? playStop.to : (playStop.from ?? start),
    from: playStop.from ?? start,
    to: playStop.to,
    pos,
    q,
    moving: t < 1,
    t,
  };
}

/** Server-side `StopsEngine`: handles `do: "go"` transitions, stores `<id>/stops.stop` in `w.play`,
 *  and emits `left` on depart and `arrived { stop }` on arrival (stepped alongside timers). */
export class StopsEngine {
  constructor(w) {
    this.w = w;
    /** Active in-flight transitions: entityId -> { to, arriveAt, by } */
    this._active = new Map();
  }

  /** Initiate (or mid-transit redirect) a stop transition on `entityId` to `toSlug` at `nowMs`. */
  go(entityId, toSlug, nowMs = this.w?.now?.() ?? Date.now(), { by = null } = {}) {
    const st = this.w?.state?.();
    const ent = st?.entities?.[entityId];
    const def = ent?.c?.stops;
    if (!def || !def.stops || typeof toSlug !== "string" || !Object.hasOwn(def.stops, toSlug)) {
      return { ok: false, reason: "no-stop" };
    }
    const addr = `${entityId}/stops.stop`;
    const prevRec = this.w.play?.get(addr)?.value ?? null;
    const cur = evalStopsAt(def, prevRec, nowMs, ent.c.transform);
    const dst = stopPoseOf(def, toSlug, ent.c.transform);
    const dx = dst.pos[0] - cur.pos[0];
    const dy = dst.pos[1] - cur.pos[1];
    const dz = dst.pos[2] - cur.pos[2];
    const linearDist = Math.hypot(dx, dy, dz);
    const angDist = qangle(cur.q, dst.q);
    const speed = isFin(def.speed) && def.speed > 0 ? def.speed : DEFAULT_STOP_SPEED;
    const radPerSec = ((isFin(def.degPerSec) && def.degPerSec > 0 ? def.degPerSec : DEFAULT_STOP_DEG_PER_SEC) * Math.PI) / 180;
    const durSec = Math.max(linearDist / speed, angDist / radPerSec);
    const durMs = Math.max(0, durSec * 1000);
    const fromStop = cur.stop ?? startStopOf(def);

    const record = {
      from: fromStop,
      to: toSlug,
      at: nowMs,
      dur: durMs,
      pos0: [cur.pos[0], cur.pos[1], cur.pos[2]],
      q0: [cur.q[0], cur.q[1], cur.q[2], cur.q[3]],
    };

    this.w.play?.set(addr, record, {
      actor: null,
      keep: "live",
      seenBy: "everyone",
      by,
      ts: Math.floor(nowMs),
    });

    this.w.emitEvent?.({
      event: "left",
      from: entityId,
      thing: entityId,
      by,
      data: { from: fromStop, to: toSlug },
      ts: nowMs,
    });

    if (durMs <= 0) {
      this._active.delete(entityId);
      this.w.emitEvent?.({
        event: "arrived",
        from: entityId,
        thing: entityId,
        by,
        data: { stop: toSlug },
        ts: nowMs,
      });
    } else {
      this._active.set(entityId, { to: toSlug, arriveAt: nowMs + durMs, by });
    }
    return { ok: true, record, durMs };
  }

  /** Step active stop transitions and fire `arrived { stop }` when `nowMs >= arriveAt`. */
  step(nowMs = this.w?.now?.() ?? Date.now()) {
    if (!this._active.size) return 0;
    const arrived = [];
    for (const [entityId, info] of this._active) {
      if (nowMs >= info.arriveAt) {
        arrived.push([entityId, info]);
      }
    }
    for (const [entityId, info] of arrived) {
      this._active.delete(entityId);
      const st = this.w?.state?.();
      const ent = st?.entities?.[entityId];
      if (!ent?.c?.stops) continue;
      this.w.emitEvent?.({
        event: "arrived",
        from: entityId,
        thing: entityId,
        by: info.by,
        data: { stop: info.to },
        ts: nowMs,
      });
    }
    return arrived.length;
  }
}
