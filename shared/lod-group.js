// shared/lod-group.js — C-10 `lod-group` validation & projected-height LOD selection.
// Pure JS: zero Node/DOM dependencies.

export const MAX_LOD_LEVELS = 4;
export const MIN_LOD_SIZE = 0.001;
export const MAX_LOD_SIZE = 1;
export const MAX_CULL_BELOW = 0.5;
export const MIN_LOD_BIAS = 0.1;
export const MAX_LOD_BIAS = 10;

const ALLOWED_KEYS = new Set(["levels", "cullBelow", "bias", "crossfade"]);
const ALLOWED_LEVEL_KEYS = new Set(["model", "size"]);

const isPlainObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const isFiniteNum = (v) => typeof v === "number" && Number.isFinite(v);

/** Validate a `lod-group` component definition. Returns null or `{ code, reason, fix }`. */
export function checkLodGroupDef(at, v) {
  if (!isPlainObject(v)) {
    return {
      code: "shape",
      reason: `${at} must be an object`,
      fix: "e.g. { levels: [{ model: 'sha256:...', size: 0.25 }], cullBelow: 0.01 }",
    };
  }
  for (const k of Object.keys(v)) {
    if (!ALLOWED_KEYS.has(k)) {
      return {
        code: "schema",
        reason: `${at}: unknown key '${k}'`,
        fix: "allowed keys: levels, cullBelow, bias, crossfade",
      };
    }
  }
  if (!Array.isArray(v.levels)) {
    return {
      code: "shape",
      reason: `${at}.levels must be an array of 1..${MAX_LOD_LEVELS} { model, size } entries`,
      fix: "provide levels: [{ model: '...', size: 0.25 }]",
    };
  }
  if (v.levels.length < 1 || v.levels.length > MAX_LOD_LEVELS) {
    return {
      code: "bounds",
      reason: `${at}.levels must have 1..${MAX_LOD_LEVELS} entries (got ${v.levels.length})`,
      fix: `keep between 1 and ${MAX_LOD_LEVELS} LOD levels`,
    };
  }

  let prevSize = Infinity;
  for (let i = 0; i < v.levels.length; i++) {
    const lvl = v.levels[i];
    if (!isPlainObject(lvl)) {
      return {
        code: "shape",
        reason: `${at}.levels[${i}] must be an object { model, size }`,
        fix: "each level needs { model: string, size: number }",
      };
    }
    for (const k of Object.keys(lvl)) {
      if (!ALLOWED_LEVEL_KEYS.has(k)) {
        return {
          code: "schema",
          reason: `${at}.levels[${i}]: unknown key '${k}'`,
          fix: "allowed level keys: model, size",
        };
      }
    }
    if (typeof lvl.model !== "string" || lvl.model.length < 1) {
      return {
        code: "shape",
        reason: `${at}.levels[${i}].model must be a non-empty string`,
        fix: "provide a model asset reference or URL",
      };
    }
    if (!isFiniteNum(lvl.size)) {
      return {
        code: "shape",
        reason: `${at}.levels[${i}].size must be a finite number`,
        fix: `set size in ${MIN_LOD_SIZE}..${MAX_LOD_SIZE}`,
      };
    }
    if (lvl.size < MIN_LOD_SIZE || lvl.size > MAX_LOD_SIZE) {
      return {
        code: "bounds",
        reason: `${at}.levels[${i}].size must be in ${MIN_LOD_SIZE}..${MAX_LOD_SIZE} (got ${lvl.size})`,
        fix: `set size between ${MIN_LOD_SIZE} and ${MAX_LOD_SIZE}`,
      };
    }
    if (!(lvl.size < prevSize)) {
      return {
        code: "shape",
        reason: `${at}.levels must be strictly descending by size (levels[${i}].size=${lvl.size} >= levels[${i - 1}].size=${prevSize})`,
        fix: "order levels from largest size to smallest size with no duplicates",
      };
    }
    prevSize = lvl.size;
  }

  const lastSize = v.levels[v.levels.length - 1].size;
  if (v.cullBelow !== undefined) {
    if (!isFiniteNum(v.cullBelow)) {
      return {
        code: "shape",
        reason: `${at}.cullBelow must be a finite number`,
        fix: `set cullBelow in 0..${MAX_CULL_BELOW}`,
      };
    }
    if (v.cullBelow < 0 || v.cullBelow > MAX_CULL_BELOW) {
      return {
        code: "bounds",
        reason: `${at}.cullBelow must be in 0..${MAX_CULL_BELOW} (got ${v.cullBelow})`,
        fix: `set cullBelow between 0 and ${MAX_CULL_BELOW}`,
      };
    }
    if (v.cullBelow >= lastSize) {
      return {
        code: "shape",
        reason: `${at}.cullBelow (${v.cullBelow}) must be strictly less than levels[${v.levels.length - 1}].size (${lastSize})`,
        fix: "lower cullBelow below the coarsest level's size or set cullBelow to 0",
      };
    }
  }

  if (v.bias !== undefined) {
    if (!isFiniteNum(v.bias)) {
      return {
        code: "shape",
        reason: `${at}.bias must be a finite number`,
        fix: `set bias in ${MIN_LOD_BIAS}..${MAX_LOD_BIAS}`,
      };
    }
    if (v.bias < MIN_LOD_BIAS || v.bias > MAX_LOD_BIAS) {
      return {
        code: "bounds",
        reason: `${at}.bias must be in ${MIN_LOD_BIAS}..${MAX_LOD_BIAS} (got ${v.bias})`,
        fix: `set bias between ${MIN_LOD_BIAS} and ${MAX_LOD_BIAS}`,
      };
    }
  }

  if (v.crossfade !== undefined && typeof v.crossfade !== "boolean") {
    return {
      code: "shape",
      reason: `${at}.crossfade must be a boolean`,
      fix: "set crossfade to true or false",
    };
  }

  return null;
}

/**
 * Select the active LOD level for a given projected viewport height fraction.
 *
 * `eff = projectedHeightFrac * (def.bias ?? 1) * viewerLodBias`
 * - `eff > levels[0].size` -> `{ level: 0, model: null, culled: false }` (full-detail base mesh)
 * - `eff <= levels[i].size && eff > (levels[i+1]?.size ?? cullBelow)` -> `{ level: i + 1, model: levels[i].model, culled: false }`
 * - `cullBelow > 0 && eff <= cullBelow` -> `{ level: -1, model: null, culled: true }`
 * - `cullBelow === 0` -> keeps the coarsest level even as `eff -> 0`.
 */
export function selectLodLevel(def, projectedHeightFrac, viewerLodBias = 1) {
  const levels = Array.isArray(def?.levels) ? def.levels : [];
  const bias = isFiniteNum(def?.bias) ? def.bias : 1;
  const vBias = isFiniteNum(viewerLodBias) ? viewerLodBias : 1;
  const frac = isFiniteNum(projectedHeightFrac) ? projectedHeightFrac : 0;
  const cullBelow = isFiniteNum(def?.cullBelow) && def.cullBelow > 0 ? def.cullBelow : 0;
  const eff = frac * bias * vBias;

  if (levels.length === 0) {
    if (cullBelow > 0 && eff <= cullBelow) return { level: -1, model: null, culled: true };
    return { level: 0, model: null, culled: false };
  }

  if (eff > levels[0].size) {
    return { level: 0, model: null, culled: false };
  }

  if (cullBelow > 0 && eff <= cullBelow) {
    return { level: -1, model: null, culled: true };
  }

  for (let i = 0; i < levels.length - 1; i++) {
    if (eff > levels[i + 1].size) {
      return { level: i + 1, model: levels[i].model, culled: false };
    }
  }

  const last = levels.length - 1;
  return { level: last + 1, model: levels[last].model, culled: false };
}
