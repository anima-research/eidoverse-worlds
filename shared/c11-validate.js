// shared/c11-validate.js — Pure-JS C-11 validation & runtime helpers:
// portal, fog-volume, picture.sheet, particle-effect:<k> keys, and render extensions.
// Pure JS: zero Node/DOM dependencies.

import { BUILTIN_LAYER_BITS } from "./layers.js";
import { SLUG_KEY_RE } from "./rules.js";

export const PORTAL_DEFAULTS = Object.freeze({
  reach: 15,
  tint: 0x1b2438,
  important: false,
  priority: 0,
});

export const FOG_VOLUME_DEFAULTS = Object.freeze({
  density: 0.25,
  emissiveStrength: 0,
  edgeFade: 0.3,
  heightFalloff: 0,
});

export const PICTURE_SHEET_LOOPS = Object.freeze(["once", "loop", "pingpong", "hold"]);
export const PICTURE_SHEET_DIRECTIONS = Object.freeze([1, 4, 8]);
export const RESERVED_WEATHER_EFFECT_KEYS = Object.freeze(["inherit", "clear"]);
export const RENDER_STAND_IN_MODES = Object.freeze(["box", "none", "fade", "keep"]);
export const RENDER_VIEW_MODES = Object.freeze(["all", "wearer-hidden", "wearer-only"]);
export const RENDER_CAST_SHADOW_MODES = Object.freeze(["on", "off", "double-sided", "shadows-only"]);
export const RENDER_MASK_MODES = Object.freeze(["none", "hide-behind"]);

const PORTAL_KEYS = new Set(["to", "reach", "tint", "layers", "important", "priority"]);
const FOG_VOLUME_KEYS = new Set(["density", "color", "emissive", "emissiveStrength", "edgeFade", "heightFalloff"]);
const SHEET_KEYS = new Set(["cols", "rows", "directions", "clips"]);
const CLIP_KEYS = new Set(["from", "count", "fps", "loop"]);
const SHEET_LOOP_SET = new Set(PICTURE_SHEET_LOOPS);
const SHEET_DIR_SET = new Set(PICTURE_SHEET_DIRECTIONS);
const RESERVED_WEATHER_SET = new Set(RESERVED_WEATHER_EFFECT_KEYS);
const STAND_IN_SET = new Set(RENDER_STAND_IN_MODES);
const VIEW_SET = new Set(RENDER_VIEW_MODES);
const CAST_SHADOW_SET = new Set(RENDER_CAST_SHADOW_MODES);
const MASK_SET = new Set(RENDER_MASK_MODES);

function isPlainObject(v) {
  return v !== null && typeof v === "object" && !Array.isArray(v);
}

function checkFiniteRange(at, val, min, max, fix) {
  if (typeof val !== "number" || !Number.isFinite(val)) {
    return { code: "shape", reason: `${at} must be a finite number`, fix };
  }
  if (val < min || val > max) {
    return { code: "bounds", reason: `${at} must be in ${min}..${max} (got ${val})`, fix };
  }
  return null;
}

function checkIntRange(at, val, min, max, fix) {
  if (typeof val !== "number" || !Number.isInteger(val)) {
    return { code: "shape", reason: `${at} must be an integer`, fix };
  }
  if (val < min || val > max) {
    return { code: "bounds", reason: `${at} must be an integer in ${min}..${max} (got ${val})`, fix };
  }
  return null;
}

function checkRgbInt(at, val) {
  if (typeof val !== "number" || !Number.isInteger(val)) {
    return { code: "shape", reason: `${at} must be a 24-bit RGB integer (0..0xffffff)`, fix: "use a hex color like 0x1b2438" };
  }
  if (val < 0 || val > 0xffffff) {
    return { code: "bounds", reason: `${at} must be in 0..0xffffff (got ${val})`, fix: "use a 24-bit RGB integer between 0x000000 and 0xffffff" };
  }
  return null;
}

/** Validate a `portal` component value.
 *  `{ to: string (ref), reach?: 2..30 (15), tint?: 0..0xffffff (0x1b2438), layers?: array, important?: bool (false), priority?: -16..16 (0) }`.
 *  Returns `null` if valid, or `{ code, reason, fix }`. */
export function checkPortalDef(at, v, { entityId } = {}) {
  if (!isPlainObject(v)) {
    return { code: "shape", reason: `${at} must be an object`, fix: "e.g. { to: '<target-entity-id>' }" };
  }
  for (const k of Object.keys(v)) {
    if (!PORTAL_KEYS.has(k)) {
      return { code: "schema", reason: `${at}: unknown key '${k}'`, fix: "allowed keys: to, reach, tint, layers, important, priority" };
    }
  }
  if (typeof v.to !== "string" || !v.to.trim()) {
    return { code: "schema", reason: `${at}.to is required and must be a non-empty entity ref`, fix: "set to: '<target-entity-id>'" };
  }
  if (entityId && v.to === entityId) {
    return { code: "loop", reason: `${at}.to cannot reference the portal entity itself ('${entityId}')`, fix: "point portal.to at a different entity" };
  }
  if (v.reach !== undefined) {
    const err = checkFiniteRange(`${at}.reach`, v.reach, 2, 30, "set reach between 2 and 30 metres (default 15)");
    if (err) return err;
  }
  if (v.tint !== undefined) {
    const err = checkRgbInt(`${at}.tint`, v.tint);
    if (err) return err;
  }
  if (v.layers !== undefined) {
    if (!Array.isArray(v.layers) || v.layers.length === 0) {
      return { code: "shape", reason: `${at}.layers must be a non-empty array of layer specs`, fix: "omit layers to show default layers, or provide at least one layer entry" };
    }
    if (v.layers.length > 32) {
      return { code: "bounds", reason: `${at}.layers has ${v.layers.length} entries (max 32)`, fix: "list at most 32 render layers" };
    }
    const seen = new Set();
    for (let i = 0; i < v.layers.length; i++) {
      const item = v.layers[i];
      const okInt = Number.isInteger(item) && item >= 0 && item <= 31;
      const okStr = typeof item === "string" && (Object.hasOwn(BUILTIN_LAYER_BITS, item) || SLUG_KEY_RE.test(item));
      if (!okInt && !okStr) {
        return {
          code: "shape",
          reason: `${at}.layers[${i}]: invalid layer ${JSON.stringify(item)} (expected 0..31, built-in name, or custom slug)`,
          fix: `use 0..31, one of ${Object.keys(BUILTIN_LAYER_BITS).join(", ")}, or a @world.render-layers slug`,
        };
      }
      const key = String(item);
      if (seen.has(key)) {
        return { code: "shape", reason: `${at}.layers: duplicate layer entry ${JSON.stringify(item)}`, fix: "list each layer once" };
      }
      seen.add(key);
    }
  }
  if (v.important !== undefined && typeof v.important !== "boolean") {
    return { code: "shape", reason: `${at}.important must be a boolean`, fix: "set important to true or false" };
  }
  if (v.priority !== undefined) {
    const err = checkIntRange(`${at}.priority`, v.priority, -16, 16, "set priority to an integer between -16 and 16 (default 0)");
    if (err) return err;
  }
  return null;
}

/** Validate a `fog-volume` component value.
 *  `{ density?: 0..10 (0.25), color?: 0..0xffffff, emissive?: 0..0xffffff, emissiveStrength?: 0..10 (0), edgeFade?: 0.01..1 (0.3), heightFalloff?: -10..10 (0) }`.
 *  Refuses if `!hasZone` (`needs`). Returns `null` if valid, or `{ code, reason, fix }`. */
export function checkFogVolumeDef(at, v, { hasZone = true } = {}) {
  if (!hasZone) {
    return {
      code: "needs",
      reason: `${at} requires a sibling 'zone' component`,
      fix: "add a 'zone' component (box, sphere, capsule, or cylinder) on the same entity",
    };
  }
  if (!isPlainObject(v)) {
    return { code: "shape", reason: `${at} must be an object`, fix: "e.g. { density: 0.25, color: 0xcfd8e3 }" };
  }
  for (const k of Object.keys(v)) {
    if (!FOG_VOLUME_KEYS.has(k)) {
      return { code: "schema", reason: `${at}: unknown key '${k}'`, fix: "allowed keys: density, color, emissive, emissiveStrength, edgeFade, heightFalloff" };
    }
  }
  if (v.density !== undefined) {
    const err = checkFiniteRange(`${at}.density`, v.density, 0, 10, "set density between 0 and 10 (default 0.25)");
    if (err) return err;
  }
  if (v.color !== undefined) {
    const err = checkRgbInt(`${at}.color`, v.color);
    if (err) return err;
  }
  if (v.emissive !== undefined) {
    const err = checkRgbInt(`${at}.emissive`, v.emissive);
    if (err) return err;
  }
  if (v.emissiveStrength !== undefined) {
    const err = checkFiniteRange(`${at}.emissiveStrength`, v.emissiveStrength, 0, 10, "set emissiveStrength between 0 and 10 (default 0)");
    if (err) return err;
  }
  if (v.edgeFade !== undefined) {
    const err = checkFiniteRange(`${at}.edgeFade`, v.edgeFade, 0.01, 1, "set edgeFade between 0.01 and 1 (default 0.3)");
    if (err) return err;
  }
  if (v.heightFalloff !== undefined) {
    const err = checkFiniteRange(`${at}.heightFalloff`, v.heightFalloff, -10, 10, "set heightFalloff between -10 and 10 (default 0)");
    if (err) return err;
  }
  return null;
}

/** Validate `picture.sheet` sprite-sheet specification.
 *  `{ cols: 1..64, rows: 1..64, directions?: 1|4|8 (1), clips: { <slug>: { from: int >= 0, count: int >= 1, fps?: 1..60 (8), loop?: "once"|"loop"|"pingpong"|"hold" ("loop") } } }`.
 *  Returns `null` if valid, or `{ code, reason, fix }`. */
export function checkPictureSheetDef(at, sheet) {
  if (!isPlainObject(sheet)) {
    return { code: "shape", reason: `${at} must be an object`, fix: "provide { cols, rows, clips: { idle: { from: 0, count: 4 } } }" };
  }
  for (const k of Object.keys(sheet)) {
    if (!SHEET_KEYS.has(k)) {
      return { code: "schema", reason: `${at}: unknown key '${k}'`, fix: "allowed keys: cols, rows, directions, clips" };
    }
  }
  if (sheet.cols === undefined) {
    return { code: "schema", reason: `${at}.cols is required`, fix: "set cols to an integer 1..64" };
  }
  const colsErr = checkIntRange(`${at}.cols`, sheet.cols, 1, 64, "set cols to an integer 1..64");
  if (colsErr) return colsErr;

  if (sheet.rows === undefined) {
    return { code: "schema", reason: `${at}.rows is required`, fix: "set rows to an integer 1..64" };
  }
  const rowsErr = checkIntRange(`${at}.rows`, sheet.rows, 1, 64, "set rows to an integer 1..64");
  if (rowsErr) return rowsErr;

  if (sheet.directions !== undefined && !SHEET_DIR_SET.has(sheet.directions)) {
    return { code: "shape", reason: `${at}.directions must be 1, 4, or 8 (got ${JSON.stringify(sheet.directions)})`, fix: "set directions to 1, 4, or 8 (default 1)" };
  }

  if (sheet.clips === undefined) {
    return { code: "schema", reason: `${at}.clips is required`, fix: "provide a clips object with at least one named clip" };
  }
  if (!isPlainObject(sheet.clips)) {
    return { code: "shape", reason: `${at}.clips must be an object mapping slug names to clip definitions`, fix: "e.g. clips: { walk: { from: 0, count: 4, fps: 8, loop: 'loop' } }" };
  }
  const entries = Object.entries(sheet.clips);
  if (entries.length === 0) {
    return { code: "shape", reason: `${at}.clips must define at least one clip`, fix: "add at least one clip entry such as idle: { from: 0, count: 1 }" };
  }

  const totalCells = sheet.cols * sheet.rows;
  for (const [slug, clip] of entries) {
    if (!SLUG_KEY_RE.test(slug)) {
      return { code: "schema", reason: `${at}.clips: clip name '${slug}' must match SLUG_KEY (a-z, 0-9, '-', 1–32 chars)`, fix: "use lowercase slug clip names like 'idle' or 'walk-left'" };
    }
    const cat = `${at}.clips.${slug}`;
    if (!isPlainObject(clip)) {
      return { code: "shape", reason: `${cat} must be an object`, fix: "e.g. { from: 0, count: 4, fps: 8, loop: 'loop' }" };
    }
    for (const k of Object.keys(clip)) {
      if (!CLIP_KEYS.has(k)) {
        return { code: "schema", reason: `${cat}: unknown key '${k}'`, fix: "allowed clip keys: from, count, fps, loop" };
      }
    }
    if (clip.from === undefined) {
      return { code: "schema", reason: `${cat}.from is required`, fix: "set from to an integer >= 0" };
    }
    if (typeof clip.from !== "number" || !Number.isInteger(clip.from)) {
      return { code: "shape", reason: `${cat}.from must be an integer`, fix: "set from to an integer >= 0" };
    }
    if (clip.from < 0) {
      return { code: "bounds", reason: `${cat}.from must be >= 0 (got ${clip.from})`, fix: "set from to 0 or greater" };
    }
    if (clip.count === undefined) {
      return { code: "schema", reason: `${cat}.count is required`, fix: "set count to an integer >= 1" };
    }
    if (typeof clip.count !== "number" || !Number.isInteger(clip.count)) {
      return { code: "shape", reason: `${cat}.count must be an integer`, fix: "set count to an integer >= 1" };
    }
    if (clip.count < 1) {
      return { code: "bounds", reason: `${cat}.count must be >= 1 (got ${clip.count})`, fix: "set count to 1 or greater" };
    }
    if (clip.from + clip.count > totalCells) {
      return {
        code: "bounds",
        reason: `${cat}: from (${clip.from}) + count (${clip.count}) = ${clip.from + clip.count} exceeds sheet cells ${totalCells} (${sheet.cols}x${sheet.rows})`,
        fix: `keep from + count <= ${totalCells}`,
      };
    }
    if (clip.fps !== undefined) {
      const fpsErr = checkFiniteRange(`${cat}.fps`, clip.fps, 1, 60, "set fps between 1 and 60 (default 8)");
      if (fpsErr) return fpsErr;
    }
    if (clip.loop !== undefined && !SHEET_LOOP_SET.has(clip.loop)) {
      return { code: "shape", reason: `${cat}.loop must be one of ${PICTURE_SHEET_LOOPS.join(", ")} (got ${JSON.stringify(clip.loop)})`, fix: "use 'once', 'loop', 'pingpong', or 'hold'" };
    }
  }
  return null;
}

/** Pure deterministic sprite frame index (`0..cols*rows-1`) for `picture.sheet` clip at `elapsedSec`.
 *  Supports `"once"`, `"loop"`, `"pingpong"`, and `"hold"`. */
export function evalPictureSheetFrame(sheet, clipName, elapsedSec) {
  const clip = sheet?.clips?.[clipName];
  if (!clip || typeof clip !== "object") return 0;
  const cols = Number.isInteger(sheet.cols) && sheet.cols > 0 ? sheet.cols : 1;
  const rows = Number.isInteger(sheet.rows) && sheet.rows > 0 ? sheet.rows : 1;
  const maxIndex = Math.max(0, cols * rows - 1);
  const from = Number.isInteger(clip.from) && clip.from >= 0 ? clip.from : 0;
  const count = Number.isInteger(clip.count) && clip.count >= 1 ? clip.count : 1;
  const fps = typeof clip.fps === "number" && Number.isFinite(clip.fps) && clip.fps > 0 ? clip.fps : 8;
  const mode = SHEET_LOOP_SET.has(clip.loop) ? clip.loop : "loop";
  const t = typeof elapsedSec === "number" && Number.isFinite(elapsedSec) ? Math.max(0, elapsedSec) : 0;

  let offset = 0;
  if (count > 1) {
    const step = Math.floor(t * fps);
    if (mode === "loop") {
      offset = step % count;
    } else if (mode === "pingpong") {
      const period = 2 * (count - 1);
      const m = step % period;
      offset = m <= count - 1 ? m : period - m;
    } else {
      // "once" and "hold" both clamp at the final frame (matching shared/timeline.js)
      offset = Math.min(step, count - 1);
    }
  }
  const idx = from + offset;
  return Math.max(0, Math.min(maxIndex, idx));
}

/** Validate a `particle-effect:<slug>` key.
 *  Refuses reserved weather keys `"inherit"` and `"clear"` with `conflict`, and checks `SLUG_KEY` format. */
export function checkParticleEffectKey(at, slug) {
  if (typeof slug !== "string" || !slug) {
    return { code: "schema", reason: `${at}: particle-effect key must be a non-empty slug`, fix: "use a lowercase slug like 'ember-burst'" };
  }
  if (RESERVED_WEATHER_SET.has(slug)) {
    return {
      code: "conflict",
      reason: `${at}: particle-effect key '${slug}' is reserved for weather control`,
      fix: "choose a different slug key (not 'inherit' or 'clear')",
    };
  }
  if (!SLUG_KEY_RE.test(slug)) {
    return {
      code: "schema",
      reason: `${at}: particle-effect key '${slug}' must match SLUG_KEY (a-z, 0-9, '-', 1–32 chars)`,
      fix: "use a lowercase slug starting with a letter, e.g. 'snow-drift'",
    };
  }
  return null;
}

/** Validate C-11 `render` extensions:
 *  `standIn?: "box"|"none"|"fade"|"keep"`,
 *  `view?: "all"|"wearer-hidden"|"wearer-only"`,
 *  `castShadows?: "on"|"off"|"double-sided"|"shadows-only"`,
 *  `receiveShadows?: bool`,
 *  `mask?: "none"|"hide-behind"` (refuses `"hide-behind"` when `inPlot === true` -> `plot-restricted`),
 *  `maxDistance?: 0.5..10000`.
 *  Returns `null` if valid, or `{ code, reason, fix }`. */
export function checkRenderExtras(at, v, { inPlot = false } = {}) {
  if (!isPlainObject(v)) {
    return { code: "shape", reason: `${at} must be an object`, fix: "provide a render settings object" };
  }
  if (v.standIn !== undefined && !STAND_IN_SET.has(v.standIn)) {
    return {
      code: "shape",
      reason: `${at}.standIn must be one of ${RENDER_STAND_IN_MODES.join(", ")} (got ${JSON.stringify(v.standIn)})`,
      fix: "use 'box', 'none', 'fade', or 'keep'",
    };
  }
  if (v.view !== undefined && !VIEW_SET.has(v.view)) {
    return {
      code: "shape",
      reason: `${at}.view must be one of ${RENDER_VIEW_MODES.join(", ")} (got ${JSON.stringify(v.view)})`,
      fix: "use 'all', 'wearer-hidden', or 'wearer-only'",
    };
  }
  if (v.castShadows !== undefined && !CAST_SHADOW_SET.has(v.castShadows)) {
    return {
      code: "shape",
      reason: `${at}.castShadows must be one of ${RENDER_CAST_SHADOW_MODES.join(", ")} (got ${JSON.stringify(v.castShadows)})`,
      fix: "use 'on', 'off', 'double-sided', or 'shadows-only'",
    };
  }
  if (v.receiveShadows !== undefined && typeof v.receiveShadows !== "boolean") {
    return {
      code: "shape",
      reason: `${at}.receiveShadows must be a boolean`,
      fix: "set receiveShadows to true or false",
    };
  }
  if (v.mask !== undefined) {
    if (!MASK_SET.has(v.mask)) {
      return {
        code: "shape",
        reason: `${at}.mask must be one of ${RENDER_MASK_MODES.join(", ")} (got ${JSON.stringify(v.mask)})`,
        fix: "use 'none' or 'hide-behind'",
      };
    }
    if (v.mask === "hide-behind" && inPlot) {
      return {
        code: "plot-restricted",
        reason: `${at}.mask 'hide-behind' is not allowed inside a plot`,
        fix: "omit mask or set mask: 'none' for entities inside plots",
      };
    }
  }
  if (v.maxDistance !== undefined) {
    const err = checkFiniteRange(`${at}.maxDistance`, v.maxDistance, 0.5, 10000, "set maxDistance between 0.5 and 10000 metres");
    if (err) return err;
  }
  return null;
}

/** Pure sphere-surface distance visibility check: `dist(camPos, sphereCenter) - sphereRadius <= maxDistance`.
 *  Invariant under entity scale because `sphereRadius` is the world-space bounding sphere radius. */
export function evalRenderMaxDistance(camPos, sphereCenter, sphereRadius, maxDistance) {
  if (maxDistance == null || !Number.isFinite(maxDistance)) return true;
  if (!Array.isArray(camPos) || camPos.length < 3 || !Array.isArray(sphereCenter) || sphereCenter.length < 3) {
    return true;
  }
  const dx = camPos[0] - sphereCenter[0];
  const dy = camPos[1] - sphereCenter[1];
  const dz = camPos[2] - sphereCenter[2];
  const dist = Math.hypot(dx, dy, dz);
  const r = typeof sphereRadius === "number" && Number.isFinite(sphereRadius) && sphereRadius > 0 ? sphereRadius : 0;
  return dist - r <= maxDistance;
}
