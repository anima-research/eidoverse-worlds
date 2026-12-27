// shared/lever.js — Pure helpers for C-8c `lever` (levers, dials, sliders, drawers, wheels):
// default start calculation, quantization/step snapping, stepping, pose offset (turn/slide),
// write-time validation, screenless perception, and changed-event rate capping (<= 10/s).
// Pure JS: zero Node/DOM dependencies.

import { qAxisAngle } from "./rot.js";
import { isValidTagPattern } from "./tags.js";

export const LEVER_TYPES = Object.freeze(["turn", "slide"]);
export const LEVER_RELEASES = Object.freeze(["stay", "return"]);
export const LEVER_CHANGED_MAX_PER_SEC = 10;
export const LEVER_CHANGED_WINDOW_MS = 1000;

export const LEVER_DEFAULTS = Object.freeze({
  type: "turn",
  axis: Object.freeze([1, 0, 0]),
  min: -0.8,
  max: 0.8,
  steps: 0,
  release: "stay",
  who: "basic",
  steal: true,
  range: 1.5,
});

const fin = (x) => typeof x === "number" && Number.isFinite(x);
const v3 = (x) => Array.isArray(x) && x.length === 3 && x.every(fin);
const q4 = (x) => Array.isArray(x) && x.length === 4 && x.every(fin) && Math.hypot(...x) > 1e-6;
const clamp01 = (x) => (x <= 0 ? 0 : x >= 1 ? 1 : x);
const noNeg0 = (n) => (Object.is(n, -0) ? 0 : n);

/** Default normalized start value: `clamp(-min / (max - min), 0, 1)` when `min < 0 < max`, else `0`. */
export function defaultLeverStart(def) {
  const min = fin(def?.min) ? def.min : LEVER_DEFAULTS.min;
  const max = fin(def?.max) ? def.max : LEVER_DEFAULTS.max;
  if (min < 0 && max > 0) {
    return noNeg0(clamp01(-min / (max - min)));
  }
  return 0;
}

/** Effective start value for a lever definition (explicit `def.start` clamped to [0, 1], else `defaultLeverStart(def)`). */
export function leverStartOf(def) {
  if (fin(def?.start)) return noNeg0(clamp01(def.start));
  return defaultLeverStart(def);
}

/** Normalize a `lever` component definition with defaults applied. */
export function leverConfig(raw) {
  const d = raw && typeof raw === "object" ? raw : {};
  const min = fin(d.min) ? d.min : LEVER_DEFAULTS.min;
  const max = fin(d.max) ? d.max : LEVER_DEFAULTS.max;
  const axis = v3(d.axis) && Math.hypot(d.axis[0], d.axis[1], d.axis[2]) > 1e-6
    ? [d.axis[0], d.axis[1], d.axis[2]]
    : [1, 0, 0];
  return {
    type: d.type === "slide" ? "slide" : "turn",
    axis,
    min,
    max,
    start: leverStartOf({ min, max, start: d.start }),
    steps: Number.isInteger(d.steps) && d.steps >= 0 && d.steps <= 64 ? d.steps : LEVER_DEFAULTS.steps,
    release: d.release === "return" ? "return" : "stay",
    grip: d.grip && typeof d.grip === "object" && !Array.isArray(d.grip) ? d.grip : null,
    who: d.who !== undefined ? d.who : LEVER_DEFAULTS.who,
    steal: d.steal !== undefined ? !!d.steal : LEVER_DEFAULTS.steal,
    range: fin(d.range) ? d.range : LEVER_DEFAULTS.range,
  };
}

/** Clamp `raw` to `[0, 1]` and, when `steps >= 2`, snap to nearest `i / (steps - 1)`. */
export function quantizeLeverValue(def, raw) {
  if (!fin(raw)) return leverStartOf(def);
  const clamped = clamp01(raw);
  const steps = Number.isInteger(def?.steps) ? def.steps : 0;
  if (steps >= 2) {
    const idx = Math.round(clamped * (steps - 1));
    return noNeg0(idx / (steps - 1));
  }
  return noNeg0(clamped);
}

/** Advance a lever by one step (for `pull { id, to: "next" }`):
 *  - `steps === 2`: toggle between 0 and 1
 *  - `steps > 2`: advance one stop, wrapping modulo `steps`
 *  - `steps < 2` (continuous): advance by `+0.25`, wrapping to `0` once at `1`. */
export function stepLeverNext(def, current) {
  const cur = quantizeLeverValue(def, fin(current) ? current : leverStartOf(def));
  const steps = Number.isInteger(def?.steps) ? def.steps : 0;
  if (steps === 2) return cur < 0.5 ? 1 : 0;
  if (steps > 2) {
    const idx = Math.round(cur * (steps - 1));
    const nextIdx = (idx + 1) % steps;
    return noNeg0(nextIdx / (steps - 1));
  }
  if (cur >= 1 - 1e-9) return 0;
  return noNeg0(Math.min(1, Math.round((cur + 0.25) * 1e6) / 1e6));
}

/** Compute local pose offset `{ pos, q }` for a lever at normalized `value` (0..1):
 *  - `type: "turn"`: rotation of `lerp(min, max, value)` radians about normalized `axis`
 *  - `type: "slide"`: translation of `normAxis * lerp(min, max, value)` metres. */
export function leverPoseOffset(def, value) {
  const cfg = leverConfig(def);
  const t = fin(value) ? clamp01(value) : cfg.start;
  const [ax, ay, az] = cfg.axis;
  const len = Math.hypot(ax, ay, az);
  const nx = len > 1e-12 ? ax / len : 1;
  const ny = len > 1e-12 ? ay / len : 0;
  const nz = len > 1e-12 ? az / len : 0;
  const amt = cfg.min + (cfg.max - cfg.min) * t;
  if (cfg.type === "slide") {
    return {
      pos: [noNeg0(nx * amt), noNeg0(ny * amt), noNeg0(nz * amt)],
      q: [0, 0, 0, 1],
    };
  }
  const q = qAxisAngle([nx, ny, nz], amt);
  return {
    pos: [0, 0, 0],
    q: [noNeg0(q[0]), noNeg0(q[1]), noNeg0(q[2]), noNeg0(q[3])],
  };
}

/** Read the live `<entityId>/lever.value` from `playValues` (falling back to `leverStartOf`). */
export function readLeverValue(st, playValues, entityId) {
  const def = st?.entities?.[entityId]?.c?.lever;
  if (!def || typeof def !== "object") return null;
  const addr = `${entityId}/lever.value`;
  let val;
  if (typeof playValues === "function") val = playValues(addr, null);
  else if (playValues && typeof playValues.getValue === "function") val = playValues.getValue(addr, null);
  else if (playValues && typeof playValues.getPlayValue === "function") val = playValues.getPlayValue(addr, null);
  else if (playValues instanceof Map) val = playValues.get(`${addr}\0`) ?? playValues.get(addr);
  else if (playValues && typeof playValues === "object" && Object.hasOwn(playValues, addr)) val = playValues[addr];
  if (fin(val)) return quantizeLeverValue(def, val);
  return leverStartOf(def);
}

/** Screenless description of a lever for `look` (e.g. `"lever, at 30%"`). */
export function describeLever(def, value) {
  const v = fin(value) ? clamp01(value) : leverStartOf(def);
  const pct = Math.round(v * 100);
  return `lever, at ${pct}%`;
}

/** Rate-cap lever `changed` events to at most 10/s per lever entity. */
export function allowLeverChangedEvent(w, id, now) {
  const map = (w.__leverChangedRate ??= new Map());
  if (map.size > 1024) {
    for (const [k, list] of map) {
      while (list.length && now - list[0] >= LEVER_CHANGED_WINDOW_MS) list.shift();
      if (!list.length) map.delete(k);
    }
  }
  let list = map.get(id);
  if (!list) { list = []; map.set(id, list); }
  while (list.length && now - list[0] >= LEVER_CHANGED_WINDOW_MS) list.shift();
  if (list.length >= LEVER_CHANGED_MAX_PER_SEC) return false;
  list.push(now);
  return true;
}

/** Release any levers currently held by `actor` (called on `leave`). */
export function releaseLeversForActor(w, actor) {
  const holds = w?.presence?.leverHolds;
  if (!holds || typeof holds !== "object") return;
  const st = w.state?.();
  const now = Math.floor(w.now?.() ?? Date.now());
  for (const [id, h] of Object.entries(holds)) {
    if (!h || h.by !== actor) continue;
    delete holds[id];
    const def = st?.entities?.[id]?.c?.lever;
    if (!def || typeof def !== "object") continue;
    const cfg = leverConfig(def);
    const addr = `${id}/lever.value`;
    const prevVal = readLeverValue(st, w.play, id);
    let nextVal = prevVal;
    if (cfg.release === "return" && w.play) {
      nextVal = cfg.start;
      w.play.set(addr, nextVal, {
        actor: null,
        keep: "world",
        seenBy: "everyone",
        by: actor,
        ts: now,
      });
      w.playValues?.markDirty?.("world", null);
    }
    w.emitEvent?.({
      event: "drop",
      from: id,
      thing: id,
      by: actor,
      data: { value: nextVal, reason: "leave" },
      ts: now,
    });
    if (Math.abs(nextVal - prevVal) > 1e-12 && allowLeverChangedEvent(w, id, now)) {
      w.emitEvent?.({
        event: "changed",
        from: id,
        thing: id,
        by: actor,
        data: { field: "lever.value", value: nextVal, prev: prevVal },
        ts: now,
      });
    }
  }
}

/** Write-time validation for `lever` component. Returns null when valid, else `{ code, reason, fix }`. */
export function checkLeverDef(st, id, comp, v) {
  const at = `${id}.${comp}`;
  if (!v || typeof v !== "object" || Array.isArray(v)) {
    return {
      code: "shape",
      reason: `${at} must be an object {type?, axis?, min?, max?, start?, steps?, release?, grip?, who?, steal?, range?}`,
      fix: "e.g. {type: 'turn', axis: [1, 0, 0], min: -0.8, max: 0.8}",
    };
  }
  if (v.value !== undefined) {
    return {
      code: "derived",
      reason: `${at}.value is live play state (<id>/lever.value), not a stored component field`,
      fix: "set start (0..1) for the initial position, and use the pull verb to change the live value",
    };
  }
  if (v.axis !== undefined) {
    if (!v3(v.axis) || Math.hypot(v.axis[0], v.axis[1], v.axis[2]) < 1e-6) {
      return {
        code: "shape",
        reason: `${at}.axis must be a non-zero [x, y, z] vector`,
        fix: "e.g. axis: [1, 0, 0]",
      };
    }
  }
  const min = v.min !== undefined ? v.min : LEVER_DEFAULTS.min;
  const max = v.max !== undefined ? v.max : LEVER_DEFAULTS.max;
  if (!fin(min) || !fin(max) || min >= max) {
    return {
      code: "bounds",
      reason: `${at}: min (${min}) must be strictly less than max (${max})`,
      fix: "set min < max (e.g. min: -0.8, max: 0.8)",
    };
  }
  if (v.start !== undefined && !(fin(v.start) && v.start >= 0 && v.start <= 1)) {
    return {
      code: "bounds",
      reason: `${at}.start must be a number in 0..1`,
      fix: "set start between 0 and 1",
    };
  }
  if (v.steps !== undefined && !(Number.isInteger(v.steps) && v.steps >= 0 && v.steps <= 64)) {
    return {
      code: "bounds",
      reason: `${at}.steps must be an integer 0..64`,
      fix: "use 0 for continuous, 2 for a switch, or 3..64 for discrete steps",
    };
  }
  if (v.range !== undefined && !(fin(v.range) && v.range >= 0.1 && v.range <= 5)) {
    return {
      code: "bounds",
      reason: `${at}.range must be 0.1..5 m`,
      fix: "set range between 0.1 and 5",
    };
  }
  if (v.grip !== undefined) {
    const g = v.grip;
    if (!g || typeof g !== "object" || Array.isArray(g)) {
      return { code: "shape", reason: `${at}.grip must be an object {pos?, q?, grasp?}`, fix: "e.g. {pos: [0, 0.4, 0], grasp: 'fist'}" };
    }
    for (const k of Object.keys(g)) {
      if (!["pos", "q", "grasp"].includes(k)) {
        return { code: "schema", reason: `${at}.grip: unknown key '${k}'`, fix: "allowed grip keys: pos, q, grasp" };
      }
    }
    if (g.pos !== undefined && !v3(g.pos)) {
      return { code: "shape", reason: `${at}.grip.pos must be [x, y, z]`, fix: "e.g. [0, 0.4, 0]" };
    }
    if (g.q !== undefined && !q4(g.q)) {
      return { code: "shape", reason: `${at}.grip.q must be a non-zero quaternion [x, y, z, w]`, fix: "e.g. [0, 0, 0, 1]" };
    }
    if (g.grasp !== undefined && (typeof g.grasp !== "string" || g.grasp.length > 32)) {
      return { code: "shape", reason: `${at}.grip.grasp must be a string (≤ 32 chars)`, fix: "e.g. 'fist' or 'pinch'" };
    }
  }
  if (v.who !== undefined && typeof v.who === "string" && v.who.startsWith("tag:")) {
    if (!isValidTagPattern(v.who.slice(4))) {
      return { code: "shape", reason: `${at}.who: invalid tag pattern ${JSON.stringify(v.who)}`, fix: "e.g. 'tag:team:red'" };
    }
  }
  return null;
}
