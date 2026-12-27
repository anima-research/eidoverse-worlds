// shared/timeline.js — 86,400 s timeline:<k> with Unified Key, value track evaluation,
// One-Clock playback, and server-side forward-only cue emission (0 past emit storms on scrub/late-join).
// Pure JS: zero Node/DOM dependencies.

import { SLUG_KEY_RE } from "./rules.js";
import { isLooksField, normalizeBindField } from "./bindings.js";

export const MAX_TIMELINES_PER_ENTITY = 16;
export const MIN_TIMELINE_DURATION = 0.1;
export const MAX_TIMELINE_DURATION = 86400;
export const MIN_TIMELINE_FPS = 1;
export const MAX_TIMELINE_FPS = 240;
export const MAX_TIMELINE_TRACKS = 64;
export const MAX_KEYS_PER_TRACK = 256;
export const MAX_CUES_PER_TRACK = 256;

const ALLOWED_TIMELINE_KEYS = new Set(["duration", "fps", "loop", "auto", "keep", "tracks", "trackRefs"]);
const ALLOWED_LOOPS = new Set(["once", "loop", "pingpong", "hold"]);
const ALLOWED_EASES = new Set(["linear", "step", "auto", "flat", "free"]);
const ALLOWED_KEY_KINDS = new Set(["key", "breakdown", "hold", "extreme", "generated"]);
const CAS_REF_RE = /^sha256:[0-9a-f]{64}$/;
const DEFAULT_WEIGHT = 1 / 3;

// ── Unified Key parsing & interpolation ──────────────────────────────────────

/** Parse a Unified Key from tuple `[t, val, ease?, in?, out?, inW?, outW?, kind?]`
 *  or object `{ t, val, ease?, in?, out?, inW?, outW?, kind? }`.
 *  Returns `{ ok: true, key }` or `{ ok: false, code, reason, fix }`. */
export function parseKey(raw, { minT = 0, maxT = MAX_TIMELINE_DURATION } = {}) {
  let t, val, ease, inTan, outTan, inW, outW, kind;
  if (Array.isArray(raw)) {
    if (raw.length < 2 || raw.length > 8) {
      return { ok: false, code: "shape", reason: `key tuple must have 2–8 elements, got ${raw.length}`, fix: "[t, val, ease?, in?, out?, inW?, outW?, kind?]" };
    }
    [t, val, ease, inTan, outTan, inW, outW, kind] = raw;
  } else if (raw && typeof raw === "object") {
    t = raw.t;
    val = raw.val;
    ease = raw.ease;
    inTan = raw.in;
    outTan = raw.out;
    inW = raw.inW;
    outW = raw.outW;
    kind = raw.kind;
  } else {
    return { ok: false, code: "shape", reason: "key must be a tuple [t, val, …] or object {t, val, …}", fix: "e.g. [0, 1, 'linear'] or {t: 0, val: 1}" };
  }

  if (typeof t !== "number" || !Number.isFinite(t) || t < minT - 1e-9 || t > maxT + 1e-9) {
    return { ok: false, code: "bounds", reason: `key time t (${t}) must be in [${minT}, ${maxT}]`, fix: `set t between ${minT} and ${maxT}` };
  }
  if (val === undefined) {
    return { ok: false, code: "shape", reason: "key val is required", fix: "provide a value for the key" };
  }
  const normEase = ease === undefined || ease === null ? "linear" : ease;
  if (typeof normEase !== "string" || !ALLOWED_EASES.has(normEase)) {
    return { ok: false, code: "shape", reason: `invalid key ease '${normEase}'`, fix: `allowed ease: ${[...ALLOWED_EASES].join(", ")}` };
  }
  const normKind = kind === undefined || kind === null ? "key" : kind;
  if (typeof normKind !== "string" || !ALLOWED_KEY_KINDS.has(normKind)) {
    return { ok: false, code: "shape", reason: `invalid key kind '${normKind}'`, fix: `allowed kind: ${[...ALLOWED_KEY_KINDS].join(", ")}` };
  }
  const normInW = inW === undefined || inW === null ? DEFAULT_WEIGHT : inW;
  const normOutW = outW === undefined || outW === null ? DEFAULT_WEIGHT : outW;
  if (typeof normInW !== "number" || !Number.isFinite(normInW) || normInW < 0 || normInW > 1) {
    return { ok: false, code: "bounds", reason: `key inW (${normInW}) must be in [0, 1]`, fix: "set inW between 0 and 1" };
  }
  if (typeof normOutW !== "number" || !Number.isFinite(normOutW) || normOutW < 0 || normOutW > 1) {
    return { ok: false, code: "bounds", reason: `key outW (${normOutW}) must be in [0, 1]`, fix: "set outW between 0 and 1" };
  }

  return {
    ok: true,
    key: {
      t,
      val,
      ease: normEase,
      in: inTan ?? null,
      out: outTan ?? null,
      inW: normInW,
      outW: normOutW,
      kind: normKind,
    },
  };
}

/** Hermite cubic interpolation on [0, 1] with values (p0, p1) and tangents (m0, m1) scaled by dt. */
function hermiteScalar(p0, p1, m0, m1, u) {
  const u2 = u * u;
  const u3 = u2 * u;
  const h00 = 2 * u3 - 3 * u2 + 1;
  const h10 = u3 - 2 * u2 + u;
  const h01 = -2 * u3 + 3 * u2;
  const h11 = u3 - u2;
  return h00 * p0 + h10 * m0 + h01 * p1 + h11 * m1;
}

/** Auto tangent (Catmull-Rom with monotone clamp at local extrema) for scalar channel. */
function autoSlope(prevT, prevV, curT, curV, nextT, nextV) {
  if (prevT === null || nextT === null) return 0;
  const s1 = (curV - prevV) / Math.max(1e-9, curT - prevT);
  const s2 = (nextV - curV) / Math.max(1e-9, nextT - curT);
  if (s1 * s2 <= 0) return 0; // local extremum -> flat tangent
  return 0.5 * (s1 + s2);
}

function interpScalar(keys, i, u, dt) {
  const k0 = keys[i];
  const k1 = keys[i + 1];
  const p0 = k0.val;
  const p1 = k1.val;
  const ease = k0.kind === "hold" ? "step" : k0.ease;
  if (ease === "step") return p0;
  if (ease === "linear") return p0 + (p1 - p0) * u;
  if (ease === "flat") return hermiteScalar(p0, p1, 0, 0, u);
  if (ease === "auto") {
    const prev = i > 0 ? keys[i - 1] : null;
    const next = i + 2 < keys.length ? keys[i + 2] : null;
    const m0 = autoSlope(prev ? prev.t : null, prev ? prev.val : null, k0.t, p0, k1.t, p1) * dt;
    const m1 = autoSlope(k0.t, p0, k1.t, p1, next ? next.t : null, next ? next.val : null) * dt;
    return hermiteScalar(p0, p1, m0, m1, u);
  }
  if (ease === "free") {
    const s0 = typeof k0.out === "number" && Number.isFinite(k0.out) ? k0.out : (p1 - p0) / Math.max(1e-9, dt);
    const s1 = typeof k1.in === "number" && Number.isFinite(k1.in) ? k1.in : (p1 - p0) / Math.max(1e-9, dt);
    const m0 = s0 * dt * (k0.outW / DEFAULT_WEIGHT);
    const m1 = s1 * dt * (k1.inW / DEFAULT_WEIGHT);
    return hermiteScalar(p0, p1, m0, m1, u);
  }
  return p0 + (p1 - p0) * u;
}

/** Evaluate a value track's keys (raw tuple/object array or parsed Key array) at time `tSec`. */
export function evalValueTrack(rawKeys, tSec) {
  if (!Array.isArray(rawKeys) || rawKeys.length === 0) return null;
  const keys = rawKeys.map((k) => (k && typeof k === "object" && !Array.isArray(k) && "ease" in k && "inW" in k ? k : parseKey(k, { minT: -Infinity, maxT: Infinity }).key)).filter(Boolean);
  if (keys.length === 0) return null;
  keys.sort((a, b) => a.t - b.t);
  if (keys.length === 1 || tSec <= keys[0].t) return keys[0].val;
  if (tSec >= keys[keys.length - 1].t) return keys[keys.length - 1].val;

  let i = 0;
  while (i + 1 < keys.length - 1 && keys[i + 1].t <= tSec) i++;
  const k0 = keys[i];
  const k1 = keys[i + 1];
  const dt = k1.t - k0.t;
  if (!(dt > 1e-12)) return k1.val;
  const u = (tSec - k0.t) / dt;

  const ease = k0.kind === "hold" ? "step" : k0.ease;
  if (ease === "step") return k0.val;

  if (typeof k0.val === "number" && typeof k1.val === "number") {
    return interpScalar(keys, i, u, dt);
  }
  if (Array.isArray(k0.val) && Array.isArray(k1.val) && k0.val.length === k1.val.length && k0.val.every((x) => typeof x === "number")) {
    return k0.val.map((_, c) => {
      const chKeys = keys.map((k) => ({
        ...k,
        val: Array.isArray(k.val) ? k.val[c] : 0,
        in: Array.isArray(k.in) ? k.in[c] : k.in,
        out: Array.isArray(k.out) ? k.out[c] : k.out,
      }));
      return interpScalar(chKeys, i, u, dt);
    });
  }
  return k0.val;
}

// ── Clock & Loop Mapping ─────────────────────────────────────────────────────

/** Create a stopped One-Clock state for a timeline. */
export function createTimelineClock(duration, { loop = "once" } = {}) {
  return {
    running: false,
    startMs: 0,
    durationMs: Math.max(1, Math.round(duration * 1000)),
    elapsedMs: 0,
    loop,
  };
}

/** Map monotonic elapsed seconds into track time `[0, duration]` according to `loop` mode (`once|loop|pingpong|hold`). */
export function mapLoopTime(rawSec, duration, loop = "once") {
  if (!(duration > 0)) return 0;
  if (rawSec <= 0) return 0;
  if (loop === "loop") {
    const m = rawSec % duration;
    return m < 0 ? m + duration : m;
  }
  if (loop === "pingpong") {
    const period = 2 * duration;
    const m = rawSec % period;
    return m <= duration ? m : period - m;
  }
  // "once" and "hold" both clamp to [0, duration]
  return Math.min(duration, rawSec);
}

/** Current local track time (seconds) for a timeline at `nowMs`. */
export function timelineTimeAt(def, clock, nowMs) {
  const duration = def?.duration ?? ((clock?.durationMs ?? 1000) / 1000);
  const loop = def?.loop ?? clock?.loop ?? "once";
  if (!clock) return 0;
  const rawMs = clock.running
    ? Math.max(0, Math.floor(nowMs) - clock.startMs)
    : Math.max(0, clock.elapsedMs ?? 0);
  return mapLoopTime(rawMs / 1000, duration, loop);
}

/** Evaluate all value tracks of a timeline at `nowMs`.
 *  Returns `Array<{ id, field, value }>`. */
export function evalTimelineValues(def, clock, nowMs, ownerId = "@world") {
  if (!def || !Array.isArray(def.tracks)) return [];
  const tSec = timelineTimeAt(def, clock, nowMs);
  const out = [];
  for (const tr of def.tracks) {
    if (!tr || typeof tr !== "object") continue;
    const kind = tr.kind ?? "value";
    if (kind !== "value") continue;
    const targetId = !tr.id || tr.id === "self" || tr.id === "@self" ? ownerId : tr.id;
    const field = normalizeBindField(tr.field);
    const value = evalValueTrack(tr.keys, tSec);
    out.push({ id: targetId, field, value });
  }
  return out;
}

// ── Author-time Validation ───────────────────────────────────────────────────

/** Validate `timeline:<k>` at write time. */
export function checkTimelineDef(st, id, comp, v, { carry = false } = {}) {
  const at = `${id}.${comp}`;
  const key = comp.slice(9);
  if (!SLUG_KEY_RE.test(key)) {
    return { code: "shape", reason: `${at}: timeline key '${key}' must match ${SLUG_KEY_RE.source}`, fix: "e.g. timeline:intro or timeline:day-cycle" };
  }
  if (!v || typeof v !== "object" || Array.isArray(v)) {
    return { code: "shape", reason: `${at} must be an object {duration, tracks, …}`, fix: "e.g. {duration: 10, tracks: [...]}" };
  }
  for (const k of Object.keys(v)) {
    if (!ALLOWED_TIMELINE_KEYS.has(k)) {
      return { code: "schema", reason: `${at}: unknown key '${k}'`, fix: "allowed keys: duration, fps, loop, auto, keep, tracks, trackRefs" };
    }
  }
  if (!carry) {
    const count = Object.keys(st.entities?.[id]?.c ?? {}).filter((k) => k.startsWith("timeline:")).length;
    if (count > MAX_TIMELINES_PER_ENTITY) {
      return { code: "bounds", reason: `${id} holds more than ${MAX_TIMELINES_PER_ENTITY} timelines`, fix: "remove an unused timeline:<k> first" };
    }
  }
  if (typeof v.duration !== "number" || !Number.isFinite(v.duration) || v.duration < MIN_TIMELINE_DURATION || v.duration > MAX_TIMELINE_DURATION) {
    return { code: "bounds", reason: `${at}.duration (${v.duration}) must be between ${MIN_TIMELINE_DURATION} and ${MAX_TIMELINE_DURATION}`, fix: `set duration between ${MIN_TIMELINE_DURATION} and ${MAX_TIMELINE_DURATION}` };
  }
  if (v.fps !== undefined && (typeof v.fps !== "number" || !Number.isFinite(v.fps) || v.fps < MIN_TIMELINE_FPS || v.fps > MAX_TIMELINE_FPS)) {
    return { code: "bounds", reason: `${at}.fps (${v.fps}) must be between ${MIN_TIMELINE_FPS} and ${MAX_TIMELINE_FPS}`, fix: `set fps between ${MIN_TIMELINE_FPS} and ${MAX_TIMELINE_FPS}` };
  }
  if (v.loop !== undefined && !ALLOWED_LOOPS.has(v.loop)) {
    return { code: "shape", reason: `${at}.loop must be one of once, loop, pingpong, hold`, fix: "set loop to 'once', 'loop', 'pingpong', or 'hold'" };
  }
  if (v.auto !== undefined && typeof v.auto !== "boolean") {
    return { code: "shape", reason: `${at}.auto must be a boolean`, fix: "set auto to true or false" };
  }
  if (v.keep !== undefined && v.keep !== "live" && v.keep !== "world") {
    return { code: "shape", reason: `${at}.keep must be 'live' or 'world'`, fix: "set keep to 'live' or 'world'" };
  }
  if (v.trackRefs !== undefined && (!Array.isArray(v.trackRefs) || !v.trackRefs.every((x) => typeof x === "string"))) {
    return { code: "shape", reason: `${at}.trackRefs must be an array of entity refs`, fix: "list entity id strings in trackRefs" };
  }

  if (typeof v.tracks === "string") {
    if (!CAS_REF_RE.test(v.tracks)) {
      return { code: "shape", reason: `${at}.tracks string must be a 'sha256:<64 hex>' CAS reference`, fix: "provide a tracks array or valid sha256 ref" };
    }
    return null;
  }

  if (!Array.isArray(v.tracks) || v.tracks.length < 1 || v.tracks.length > MAX_TIMELINE_TRACKS) {
    return { code: "bounds", reason: `${at}.tracks must be an array of 1–${MAX_TIMELINE_TRACKS} tracks`, fix: "add at least one track" };
  }

  for (let ti = 0; ti < v.tracks.length; ti++) {
    const tr = v.tracks[ti];
    const tat = `${at}.tracks[${ti}]`;
    if (!tr || typeof tr !== "object" || Array.isArray(tr)) {
      return { code: "shape", reason: `${tat} must be a track object`, fix: "provide a value, emit, or play track" };
    }
    const kind = tr.kind ?? "value";
    if (kind !== "value" && kind !== "emit" && kind !== "play") {
      return { code: "shape", reason: `${tat}.kind '${kind}' must be 'value', 'emit', or 'play'`, fix: "set kind to 'value', 'emit', or 'play'" };
    }
    const targetId = !tr.id || tr.id === "self" || tr.id === "@self" ? id : tr.id;

    if (kind === "value") {
      if (typeof tr.field !== "string" || !tr.field) {
        return { code: "shape", reason: `${tat}.field must be a non-empty string`, fix: "e.g. 'light.intensity' or 'sky.hours'" };
      }
      const looks = isLooksField(st, targetId, tr.field);
      if (!looks.ok) return { code: looks.code, reason: `${tat}: ${looks.reason}`, fix: looks.fix };
      if (!Array.isArray(tr.keys) || tr.keys.length < 1 || tr.keys.length > MAX_KEYS_PER_TRACK) {
        return { code: "bounds", reason: `${tat}.keys must be an array of 1–${MAX_KEYS_PER_TRACK} keys`, fix: "add at least one key" };
      }
      for (let ki = 0; ki < tr.keys.length; ki++) {
        const res = parseKey(tr.keys[ki], { minT: 0, maxT: v.duration });
        if (!res.ok) return { code: res.code, reason: `${tat}.keys[${ki}]: ${res.reason}`, fix: res.fix };
      }
    } else {
      if (!Array.isArray(tr.cues) || tr.cues.length < 1 || tr.cues.length > MAX_CUES_PER_TRACK) {
        return { code: "bounds", reason: `${tat}.cues must be an array of 1–${MAX_CUES_PER_TRACK} cues`, fix: "add at least one cue" };
      }
      for (let ci = 0; ci < tr.cues.length; ci++) {
        const c = tr.cues[ci];
        if (!c || typeof c !== "object" || Array.isArray(c)) {
          return { code: "shape", reason: `${tat}.cues[${ci}] must be an object {at, …}`, fix: "e.g. {at: 1.5, event: 'chime'}" };
        }
        if (typeof c.at !== "number" || !Number.isFinite(c.at) || c.at < 0 || c.at > v.duration) {
          return { code: "bounds", reason: `${tat}.cues[${ci}].at (${c.at}) must be in [0, ${v.duration}]`, fix: `set at between 0 and ${v.duration}` };
        }
        if (kind === "emit" && (typeof c.event !== "string" || !SLUG_KEY_RE.test(c.event))) {
          return { code: "shape", reason: `${tat}.cues[${ci}].event must be a valid slug`, fix: "e.g. event: 'bell-ring'" };
        }
      }
    }
  }
  return null;
}

// ── Server TimelineEngine ────────────────────────────────────────────────────

export class TimelineEngine {
  constructor(w) {
    this.w = w;
    // Tracks the last evaluated monotonic rawSec per timeline so scrub & late-join NEVER replay past emit cues.
    this._cursor = new Map(); // `${entityId}/timeline:${slug}` -> number (rawSec)
  }

  _key(entityId, slug) {
    return `${entityId}/timeline:${slug}`;
  }

  _addr(entityId, slug) {
    return `${entityId}/timeline:${slug}.clock`;
  }

  _defOf(st, entityId, slug) {
    const raw = st?.entities?.[entityId]?.c?.[`timeline:${slug}`];
    return raw && typeof raw === "object" && !Array.isArray(raw) ? raw : null;
  }

  _saveClock(entityId, slug, def, clock, now) {
    if (!this.w?.play) return;
    const addr = this._addr(entityId, slug);
    const keep = def.keep === "world" ? "world" : "live";
    this.w.play.set(addr, clock, {
      actor: null,
      keep,
      seenBy: "everyone",
      by: null,
      ts: Math.floor(now),
    });
    if (keep === "world") this.w.playValues?.markDirty?.("world", null);
  }

  /** Sync `auto: true` timelines and initialize cursors on restored `keep: "world"` timelines WITHOUT firing past cues. */
  syncAuto(now = this.w?.now?.() ?? Date.now()) {
    const st = this.w?.state?.();
    if (!st?.entities || !this.w?.play) return;
    for (const [id, ent] of Object.entries(st.entities)) {
      for (const [comp, def] of Object.entries(ent.c ?? {})) {
        if (!comp.startsWith("timeline:") || !def || typeof def !== "object") continue;
        const slug = comp.slice(9);
        const addr = this._addr(id, slug);
        const k = this._key(id, slug);
        const existing = this.w.play.getValue(addr, null);
        if (existing && typeof existing === "object" && Number.isFinite(existing.durationMs)) {
          // Restored or late-join: anchor cursor to current rawSec so 0 past cues fire!
          if (!this._cursor.has(k)) {
            const rawMs = existing.running ? Math.max(0, Math.floor(now) - existing.startMs) : Math.max(0, existing.elapsedMs ?? 0);
            this._cursor.set(k, rawMs / 1000);
          }
          continue;
        }
        if (def.auto === true) {
          const clk = {
            ...createTimelineClock(def.duration, { loop: def.loop ?? "once" }),
            running: true,
            startMs: Math.floor(now),
            elapsedMs: 0,
          };
          this._saveClock(id, slug, def, clk, now);
          this._cursor.set(k, -1e-9); // fresh start: allows at === 0 cue to fire once
        }
      }
    }
  }

  /** Control a timeline: `"play" | "start" | "pause" | "stop" | "seek"`. */
  control(entityId, slug, op, opts = {}, now = this.w?.now?.() ?? Date.now()) {
    const st = this.w?.state?.();
    const def = this._defOf(st, entityId, slug);
    if (!def) return null;
    const addr = this._addr(entityId, slug);
    const k = this._key(entityId, slug);
    let clk = this.w?.play?.getValue?.(addr, null) ?? createTimelineClock(def.duration, { loop: def.loop ?? "once" });
    const nowFloor = Math.floor(now);

    if (op === "play" || op === "start") {
      if (!clk.running) {
        const elapsed = Number.isFinite(clk.elapsedMs) && clk.elapsedMs >= 0 ? Math.floor(clk.elapsedMs) : 0;
        const restartFromZero = (def.loop ?? "once") === "once" && elapsed >= clk.durationMs;
        const startElapsed = restartFromZero ? 0 : elapsed;
        clk = {
          ...clk,
          running: true,
          startMs: nowFloor - startElapsed,
          elapsedMs: startElapsed,
        };
        this._cursor.set(k, startElapsed === 0 ? -1e-9 : startElapsed / 1000);
      }
    } else if (op === "pause") {
      if (clk.running) {
        const elapsedMs = Math.max(0, nowFloor - clk.startMs);
        clk = { ...clk, running: false, elapsedMs };
        this._cursor.set(k, elapsedMs / 1000);
      }
    } else if (op === "stop") {
      clk = { ...clk, running: false, startMs: 0, elapsedMs: 0 };
      this._cursor.delete(k);
    } else if (op === "seek") {
      const rawAt = typeof opts.at === "number" && Number.isFinite(opts.at) ? opts.at : 0;
      const clampedAt = Math.max(0, Math.min(def.duration, rawAt));
      const elapsedMs = Math.round(clampedAt * 1000);
      clk = {
        ...clk,
        elapsedMs,
        ...(clk.running ? { startMs: nowFloor - elapsedMs } : {}),
      };
      // Scrubbing sets cursor to clampedAt so ZERO past emit cues fire!
      this._cursor.set(k, clampedAt);
    }

    this._saveClock(entityId, slug, def, clk, nowFloor);
    return clk;
  }

  /** Advance all running timelines at `now` (ms) and fire forward-crossed `emit` cues once. */
  step(now = this.w?.now?.() ?? Date.now()) {
    this.syncAuto(now);
    const st = this.w?.state?.();
    if (!st?.entities || !this.w?.play) return [];
    const nowFloor = Math.floor(now);
    const fired = [];

    const ids = Object.keys(st.entities).sort((a, b) => (st.entities[a].born ?? 0) - (st.entities[b].born ?? 0) || a.localeCompare(b));
    for (const id of ids) {
      const c = st.entities[id]?.c ?? {};
      const tlComps = Object.keys(c).filter((k) => k.startsWith("timeline:")).sort();
      for (const comp of tlComps) {
        const def = c[comp];
        if (!def || typeof def !== "object") continue;
        const slug = comp.slice(9);
        const addr = this._addr(id, slug);
        const k = this._key(id, slug);
        const clk = this.w.play.getValue(addr, null);
        if (!clk || !clk.running) continue;

        const duration = def.duration;
        const loop = def.loop ?? "once";
        const nextRawSec = Math.max(0, (nowFloor - clk.startMs) / 1000);
        const prevRawSec = this._cursor.has(k) ? this._cursor.get(k) : nextRawSec;

        if (nextRawSec > prevRawSec && Array.isArray(def.tracks)) {
          // Collect forward-crossed emit cues in (prevRawSec, nextRawSec]
          const due = [];
          for (const tr of def.tracks) {
            if (!tr || typeof tr !== "object" || tr.kind !== "emit" || !Array.isArray(tr.cues)) continue;
            const targetId = !tr.id || tr.id === "self" || tr.id === "@self" ? id : tr.id;
            for (const cue of tr.cues) {
              if (!cue || typeof cue.at !== "number" || typeof cue.event !== "string") continue;
              if (loop === "loop") {
                const startCycle = Math.max(0, Math.floor(Math.max(0, prevRawSec) / duration));
                const endCycle = Math.floor(nextRawSec / duration);
                const capEnd = Math.min(endCycle, startCycle + 4);
                for (let cyc = startCycle; cyc <= capEnd; cyc++) {
                  const tAbs = cyc * duration + cue.at;
                  if (tAbs > prevRawSec && tAbs <= nextRawSec) {
                    due.push({ tAbs, targetId, cue });
                  }
                }
              } else {
                // once / hold / pingpong (forward pass)
                if (cue.at > prevRawSec && cue.at <= Math.min(nextRawSec, duration)) {
                  due.push({ tAbs: cue.at, targetId, cue });
                }
              }
            }
          }
          due.sort((a, b) => a.tAbs - b.tAbs);
          for (const item of due) {
            const ev = {
              event: item.cue.event,
              from: item.targetId,
              thing: item.targetId === "@world" ? null : item.targetId,
              by: null,
              data: item.cue.data && typeof item.cue.data === "object" ? item.cue.data : (item.cue.data !== undefined ? { value: item.cue.data } : {}),
              ts: nowFloor,
            };
            fired.push(ev);
            this.w.emitEvent?.(ev);
          }
        }

        // Update cursor & stop if "once" reached duration
        if (loop === "once" && nextRawSec >= duration) {
          const stopped = { ...clk, running: false, elapsedMs: clk.durationMs };
          this._saveClock(id, slug, def, stopped, nowFloor);
          this._cursor.set(k, duration);
          const doneEv = { event: "done", from: id, thing: id === "@world" ? null : id, by: null, data: { key: slug }, ts: nowFloor };
          fired.push(doneEv);
          this.w.emitEvent?.(doneEv);
        } else {
          this._cursor.set(k, nextRawSec);
        }
      }
    }
    return fired;
  }
}
