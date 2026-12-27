// shared/c10-validate.js — C-10 `shader[:<slot>]` and `instances` validation + deterministic `scatterRecipe1`.
// Pure JS: zero Node/DOM dependencies.

import { compileShader } from "./shader-lang.js";
import { INSTANCE_MAX, SCATTER_DEFAULTS, SCATTER_SHAPES, seedOf } from "./instances.js";
import { mulberry32 } from "./rand.js";

export const MAX_SHADER_CODE_BYTES = 32768;
export const MAX_SHADER_SLOT_LEN = 128;
export const MAX_SHADER_PARAMS = 32;
export const MAX_SHADER_TEXTURES = 4;
export const MIN_FEEDBACK_SIZE = 64;
export const MAX_FEEDBACK_SIZE = 1024;
export const MAX_BOUNDS_PAD = 20;
export const MAX_SHADER_DESCRIPTION = 200;

export const MAX_INLINE_INSTANCES = 1500;
export const MAX_COLLIDE_INSTANCES = 256;
export const MAX_HIDDEN_INSTANCES = 4096;
export const MAX_SCATTER_RECIPE = 16;
export const MIN_SCATTER_RADIUS = 0.1;
export const MAX_SCATTER_RADIUS = 5000;

const SLUG_KEY_RE = /^[a-z][a-z0-9-]{0,31}$/;
const SHA256_REF_RE = /^sha256:[0-9a-f]{64}$/;
const BEHIND_CALL_RE = /\bbehind(?:Color|Depth)\s*\(/;

const SHADER_ALLOWED_KEYS = new Set([
  "lang", "code", "slot", "lit", "params", "textures",
  "last", "feedbackSize", "boundsPad", "fallback", "description",
]);
const SHADER_LIT_MODES = new Set(["scene", "self"]);

const INSTANCES_ALLOWED_KEYS = new Set([
  "at", "scatter", "ground", "original", "collide", "colorJitter", "hidden", "each",
]);
const SCATTER_ALLOWED_KEYS = new Set([
  "recipe", "count", "shape", "radius", "inner", "size", "to", "yaw", "scale", "tilt", "jitter", "seed",
]);
const EACH_ALLOWED_KEYS = new Set(["station", "use"]);
const YAW_MODES = new Set(["random", "out", "in"]);

const isPlainObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const isFiniteNum = (v) => typeof v === "number" && Number.isFinite(v);
const isVec3 = (v) => Array.isArray(v) && v.length === 3 && v.every(isFiniteNum);

/** Validate a `shader[:<slot>]` component definition. Returns null or an error object. */
export function checkShaderDef(at, v, { inPlot = false, hasBodyOwner = false } = {}) {
  if (!isPlainObject(v)) {
    return {
      code: "shape",
      reason: `${at} must be an object`,
      fix: "e.g. { lang: 1, code: 'color = vec3(1.0, 0.0, 0.0);' }",
    };
  }
  for (const k of Object.keys(v)) {
    if (!SHADER_ALLOWED_KEYS.has(k)) {
      return {
        code: "schema",
        reason: `${at}: unknown key '${k}'`,
        fix: "allowed keys: lang, code, slot, lit, params, textures, last, feedbackSize, boundsPad, fallback, description",
      };
    }
  }
  if (v.lang !== undefined && v.lang !== 1) {
    return {
      code: "shape",
      reason: `${at}.lang must be 1`,
      fix: "omit lang or set lang: 1",
    };
  }
  if (typeof v.code !== "string") {
    return {
      code: "shape",
      reason: `${at}.code must be a string`,
      fix: "provide shader source code as a string",
    };
  }
  if (v.code.length < 1 || v.code.length > MAX_SHADER_CODE_BYTES) {
    return {
      code: "bounds",
      reason: `${at}.code length must be 1..${MAX_SHADER_CODE_BYTES} (got ${v.code.length})`,
      fix: `keep shader code between 1 and ${MAX_SHADER_CODE_BYTES} characters`,
    };
  }
  if (v.slot !== undefined) {
    if (typeof v.slot !== "string") {
      return { code: "shape", reason: `${at}.slot must be a string`, fix: "provide a material slot name" };
    }
    if (v.slot.length < 1 || v.slot.length > MAX_SHADER_SLOT_LEN) {
      return {
        code: "bounds",
        reason: `${at}.slot length must be 1..${MAX_SHADER_SLOT_LEN}`,
        fix: `keep slot name within ${MAX_SHADER_SLOT_LEN} characters`,
      };
    }
  }
  if (v.lit !== undefined && !SHADER_LIT_MODES.has(v.lit)) {
    return {
      code: "shape",
      reason: `${at}.lit must be 'scene' or 'self'`,
      fix: "set lit to 'scene' or 'self'",
    };
  }
  if (v.params !== undefined) {
    if (!isPlainObject(v.params)) {
      return { code: "shape", reason: `${at}.params must be an object`, fix: "provide a map of uniform names to numbers or number arrays" };
    }
    const keys = Object.keys(v.params);
    if (keys.length > MAX_SHADER_PARAMS) {
      return {
        code: "bounds",
        reason: `${at}.params may have at most ${MAX_SHADER_PARAMS} entries (got ${keys.length})`,
        fix: `keep at most ${MAX_SHADER_PARAMS} shader params`,
      };
    }
    for (const pk of keys) {
      const pv = v.params[pk];
      const ok = isFiniteNum(pv) || (Array.isArray(pv) && pv.length >= 1 && pv.length <= 16 && pv.every(isFiniteNum));
      if (!ok) {
        return {
          code: "shape",
          reason: `${at}.params.${pk} must be a finite number or non-empty array of finite numbers`,
          fix: "use a number or numeric vector (e.g. 0.5 or [1, 0, 0])",
        };
      }
    }
  }
  if (v.textures !== undefined) {
    if (!isPlainObject(v.textures)) {
      return { code: "shape", reason: `${at}.textures must be an object`, fix: "provide a map of texture bindings" };
    }
    if (Object.keys(v.textures).length > MAX_SHADER_TEXTURES) {
      return {
        code: "bounds",
        reason: `${at}.textures may have at most ${MAX_SHADER_TEXTURES} entries`,
        fix: `keep at most ${MAX_SHADER_TEXTURES} shader textures`,
      };
    }
  }
  if (v.last !== undefined && typeof v.last !== "boolean") {
    return { code: "shape", reason: `${at}.last must be a boolean`, fix: "set last to true or false" };
  }
  if (v.last === true && inPlot) {
    return {
      code: "plot-restricted",
      reason: `${at}.last: true is not allowed inside a plot`,
      fix: "remove last: true or place the shader outside a plot",
    };
  }
  if (v.feedbackSize !== undefined) {
    if (!isFiniteNum(v.feedbackSize)) {
      return { code: "shape", reason: `${at}.feedbackSize must be a finite number`, fix: `set feedbackSize in ${MIN_FEEDBACK_SIZE}..${MAX_FEEDBACK_SIZE}` };
    }
    if (v.feedbackSize < MIN_FEEDBACK_SIZE || v.feedbackSize > MAX_FEEDBACK_SIZE) {
      return {
        code: "bounds",
        reason: `${at}.feedbackSize must be in ${MIN_FEEDBACK_SIZE}..${MAX_FEEDBACK_SIZE} (got ${v.feedbackSize})`,
        fix: `set feedbackSize between ${MIN_FEEDBACK_SIZE} and ${MAX_FEEDBACK_SIZE}`,
      };
    }
  }
  if (v.boundsPad !== undefined) {
    if (!isFiniteNum(v.boundsPad)) {
      return { code: "shape", reason: `${at}.boundsPad must be a finite number`, fix: `set boundsPad in 0..${MAX_BOUNDS_PAD}` };
    }
    if (v.boundsPad < 0 || v.boundsPad > MAX_BOUNDS_PAD) {
      return {
        code: "bounds",
        reason: `${at}.boundsPad must be in 0..${MAX_BOUNDS_PAD} (got ${v.boundsPad})`,
        fix: `set boundsPad between 0 and ${MAX_BOUNDS_PAD}`,
      };
    }
  }
  if (v.fallback !== undefined) {
    if (typeof v.fallback !== "string" || !SLUG_KEY_RE.test(v.fallback)) {
      return {
        code: "shape",
        reason: `${at}.fallback must match SLUG_KEY`,
        fix: "use a lowercase slug like 'matte-clay'",
      };
    }
  }
  if (v.description !== undefined) {
    if (typeof v.description !== "string") {
      return { code: "shape", reason: `${at}.description must be a string`, fix: "provide a short text description" };
    }
    if (v.description.length > MAX_SHADER_DESCRIPTION) {
      return {
        code: "bounds",
        reason: `${at}.description must be <= ${MAX_SHADER_DESCRIPTION} chars`,
        fix: `shorten description to ${MAX_SHADER_DESCRIPTION} characters or fewer`,
      };
    }
  }
  if (hasBodyOwner && BEHIND_CALL_RE.test(v.code)) {
    return {
      code: "shape",
      reason: `${at}.code cannot use behindColor() or behindDepth() on a body-owner entity`,
      fix: "remove behindColor()/behindDepth() from body-owner shaders",
    };
  }

  if (/\bvoid\s+mainImage\s*\(/.test(v.code)) {
    // Shadertoy-style `void mainImage(out vec4 fragColor, in vec2 fragCoord)` syntax check (balanced braces/parens).
    let depthP = 0, depthB = 0, line = 1, col = 0;
    for (let i = 0; i < v.code.length; i++) {
      const ch = v.code[i];
      if (ch === "\n") { line++; col = 0; continue; }
      col++;
      if (ch === "(") depthP++;
      else if (ch === ")") { depthP--; if (depthP < 0) return { code: "shader", line, col, why: "unexpected ')'", reason: `${at}.code line ${line}, col ${col}: unexpected ')'`, fix: "balance parentheses" }; }
      else if (ch === "{") depthB++;
      else if (ch === "}") { depthB--; if (depthB < 0) return { code: "shader", line, col, why: "unexpected '}'", reason: `${at}.code line ${line}, col ${col}: unexpected '}'`, fix: "balance braces" }; }
    }
    if (depthP !== 0 || depthB !== 0) {
      return { code: "shader", line, col, why: "unclosed '(' or '{'", reason: `${at}.code line ${line}, col ${col}: unclosed '(' or '{'`, fix: "balance parentheses and braces" };
    }
  } else if (typeof compileShader === "function") {
    const res = compileShader(v.code);
    if (!res.ok) {
      const line = res.error?.line ?? 1;
      const col = res.error?.col ?? 1;
      const why = res.error?.message ?? "invalid shader";
      return {
        code: "shader",
        line,
        col,
        why,
        reason: `${at}.code line ${line}, col ${col}: ${why}`,
        fix: "fix the shader syntax or type error",
      };
    }
  }

  return null;
}

const AT_OBJ_KEYS = new Set(["pos", "yaw", "q", "scale", "color"]);
function validAtRow(r) {
  if (Array.isArray(r)) return r.length >= 3 && r.length <= 8 && r.length !== 6 && r.every(isFiniteNum);
  if (!isPlainObject(r) || !isVec3(r.pos)) return false;
  for (const k of Object.keys(r)) if (!AT_OBJ_KEYS.has(k)) return false;
  if (r.yaw !== undefined && !isFiniteNum(r.yaw)) return false;
  if (r.q !== undefined && !(Array.isArray(r.q) && r.q.length === 4 && r.q.every(isFiniteNum))) return false;
  if (r.scale !== undefined && !(isFiniteNum(r.scale) || isVec3(r.scale))) return false;
  if (r.color !== undefined && !((Number.isInteger(r.color) && r.color >= 0 && r.color <= 0xffffff) || typeof r.color === "string")) return false;
  return true;
}

/** Normalize `instances` writes so object `at` rows without `color` or non-uniform `scale` store as canonical numeric tuples and `each.use: true` stores as `{}`. */
export function normalizeInstancesWrite(v) {
  if (!isPlainObject(v)) return v;
  let out = v;
  if (Array.isArray(out.at)) {
    let changed = false;
    const rows = out.at.map((r) => {
      if (!isPlainObject(r) || !isVec3(r.pos) || r.color !== undefined) return r;
      if (isVec3(r.scale) && !(r.scale[0] === r.scale[1] && r.scale[1] === r.scale[2])) return r;
      changed = true;
      const [x, y, z] = r.pos;
      const sc = isFiniteNum(r.scale) ? r.scale : (isVec3(r.scale) ? r.scale[0] : undefined);
      if (Array.isArray(r.q) && r.q.length === 4 && r.q.every(isFiniteNum)) {
        return sc !== undefined ? [x, y, z, r.q[0], r.q[1], r.q[2], r.q[3], sc] : [x, y, z, r.q[0], r.q[1], r.q[2], r.q[3]];
      }
      if (sc !== undefined) return [x, y, z, isFiniteNum(r.yaw) ? r.yaw : 0, sc];
      if (isFiniteNum(r.yaw)) return [x, y, z, r.yaw];
      return [x, y, z];
    });
    if (changed) out = { ...out, at: rows };
  }
  if (isPlainObject(out.each) && out.each.use === true) {
    out = { ...out, each: { ...out.each, use: {} } };
  }
  return out;
}

/** Validate an `instances` component definition. Returns null or `{ code, reason, fix }`. */
export function checkInstancesDef(at, v) {
  if (!isPlainObject(v)) {
    return {
      code: "shape",
      reason: `${at} must be an object`,
      fix: "e.g. { scatter: { recipe: 1, count: 24, shape: 'disc', radius: 10 } }",
    };
  }
  for (const k of Object.keys(v)) {
    if (!INSTANCES_ALLOWED_KEYS.has(k)) {
      return {
        code: "schema",
        reason: `${at}: unknown key '${k}'`,
        fix: "allowed keys: at, scatter, ground, original, collide, colorJitter, hidden, each",
      };
    }
  }

  let atCount = 0;
  if (v.at !== undefined) {
    if (typeof v.at === "string") {
      if (!SHA256_REF_RE.test(v.at)) {
        return {
          code: "shape",
          reason: `${at}.at string must be a 'sha256:<64 hex>' reference`,
          fix: "provide an array of rows or a valid sha256:<64> blob ref",
        };
      }
    } else if (Array.isArray(v.at)) {
      if (v.at.length > MAX_INLINE_INSTANCES) {
        return {
          code: "bounds",
          reason: `${at}.at may have at most ${MAX_INLINE_INSTANCES} inline rows (got ${v.at.length})`,
          fix: "use a sha256 blob reference or scatter for > 1500 copies",
        };
      }
      for (let i = 0; i < v.at.length; i++) {
        if (!validAtRow(v.at[i])) {
          return {
            code: "shape",
            reason: `${at}.at[${i}] must be a numeric tuple of length 3, 4, 5, 7, or 8`,
            fix: "use [x, y, z], [x, y, z, yaw], [x, y, z, yaw, scale], or [x, y, z, qx, qy, qz, qw, scale?]",
          };
        }
      }
      atCount = v.at.length;
    } else {
      return {
        code: "shape",
        reason: `${at}.at must be an array or 'sha256:<64>' reference`,
        fix: "provide an array of transform rows or a sha256 ref",
      };
    }
  }

  let scatterCount = 0;
  if (v.scatter !== undefined) {
    const s = v.scatter;
    if (!isPlainObject(s)) {
      return { code: "shape", reason: `${at}.scatter must be an object`, fix: "e.g. { count: 20, shape: 'disc', radius: 8 }" };
    }
    for (const k of Object.keys(s)) {
      if (!SCATTER_ALLOWED_KEYS.has(k)) {
        return {
          code: "schema",
          reason: `${at}.scatter: unknown key '${k}'`,
          fix: "allowed scatter keys: recipe, count, shape, radius, inner, size, to, yaw, scale, tilt, jitter, seed",
        };
      }
    }
    if (s.recipe !== undefined) {
      if (!Number.isInteger(s.recipe)) {
        return { code: "shape", reason: `${at}.scatter.recipe must be an integer`, fix: `set recipe in 1..${MAX_SCATTER_RECIPE}` };
      }
      if (s.recipe < 1 || s.recipe > MAX_SCATTER_RECIPE) {
        return {
          code: "bounds",
          reason: `${at}.scatter.recipe must be in 1..${MAX_SCATTER_RECIPE} (got ${s.recipe})`,
          fix: `set recipe between 1 and ${MAX_SCATTER_RECIPE}`,
        };
      }
    }
    if (!Number.isInteger(s.count)) {
      return { code: "shape", reason: `${at}.scatter.count must be an integer`, fix: `set count in 1..${INSTANCE_MAX}` };
    }
    if (s.count < 1 || s.count > INSTANCE_MAX) {
      return {
        code: "bounds",
        reason: `${at}.scatter.count must be in 1..${INSTANCE_MAX} (got ${s.count})`,
        fix: `set count between 1 and ${INSTANCE_MAX}`,
      };
    }
    scatterCount = s.count;

    if (s.shape !== undefined && !SCATTER_SHAPES.includes(s.shape)) {
      return {
        code: "shape",
        reason: `${at}.scatter.shape must be one of ${SCATTER_SHAPES.join(", ")}`,
        fix: "choose a supported scatter shape",
      };
    }
    if (s.radius !== undefined) {
      if (!isFiniteNum(s.radius)) {
        return { code: "shape", reason: `${at}.scatter.radius must be a finite number`, fix: `set radius in ${MIN_SCATTER_RADIUS}..${MAX_SCATTER_RADIUS}` };
      }
      if (s.radius < MIN_SCATTER_RADIUS || s.radius > MAX_SCATTER_RADIUS) {
        return {
          code: "bounds",
          reason: `${at}.scatter.radius must be in ${MIN_SCATTER_RADIUS}..${MAX_SCATTER_RADIUS} (got ${s.radius})`,
          fix: `set radius between ${MIN_SCATTER_RADIUS} and ${MAX_SCATTER_RADIUS}`,
        };
      }
    }
    if (s.inner !== undefined) {
      if (!isFiniteNum(s.inner)) {
        return { code: "shape", reason: `${at}.scatter.inner must be a finite number`, fix: `set inner in 0..${MAX_SCATTER_RADIUS}` };
      }
      if (s.inner < 0 || s.inner > MAX_SCATTER_RADIUS) {
        return {
          code: "bounds",
          reason: `${at}.scatter.inner must be in 0..${MAX_SCATTER_RADIUS} (got ${s.inner})`,
          fix: `set inner between 0 and ${MAX_SCATTER_RADIUS}`,
        };
      }
    }
    if (s.size !== undefined && !isVec3(s.size)) {
      return { code: "shape", reason: `${at}.scatter.size must be [x, y, z] finite numbers`, fix: "provide a 3-number size vector" };
    }
    if (s.to !== undefined && !isVec3(s.to)) {
      return { code: "shape", reason: `${at}.scatter.to must be [x, y, z] finite numbers`, fix: "provide a 3-number endpoint vector" };
    }
    if (s.yaw !== undefined && !isFiniteNum(s.yaw) && !YAW_MODES.has(s.yaw)) {
      return { code: "shape", reason: `${at}.scatter.yaw must be a finite number or 'random'|'out'|'in'`, fix: "set yaw to a number or 'random'|'out'|'in'" };
    }
    if (s.scale !== undefined) {
      const ok = (isFiniteNum(s.scale) && s.scale > 0) ||
        (Array.isArray(s.scale) && s.scale.length === 2 && s.scale.every((x) => isFiniteNum(x) && x > 0));
      if (!ok) {
        return { code: "shape", reason: `${at}.scatter.scale must be a positive number or [min, max]`, fix: "provide a positive scale or [min, max] range" };
      }
    }
    if (s.tilt !== undefined) {
      if (!isFiniteNum(s.tilt)) {
        return { code: "shape", reason: `${at}.scatter.tilt must be a finite number`, fix: "set tilt in 0..pi" };
      }
      if (s.tilt < 0 || s.tilt > Math.PI) {
        return { code: "bounds", reason: `${at}.scatter.tilt must be in 0..pi`, fix: "set tilt between 0 and Math.PI" };
      }
    }
    if (s.jitter !== undefined) {
      if (!isFiniteNum(s.jitter)) {
        return { code: "shape", reason: `${at}.scatter.jitter must be a finite number`, fix: "set jitter in 0..1" };
      }
      if (s.jitter < 0 || s.jitter > 1) {
        return { code: "bounds", reason: `${at}.scatter.jitter must be in 0..1`, fix: "set jitter between 0 and 1" };
      }
    }
    if (s.seed !== undefined && !isFiniteNum(s.seed) && typeof s.seed !== "string") {
      return { code: "shape", reason: `${at}.scatter.seed must be a finite number or string`, fix: "provide an integer or string seed" };
    }
  }

  if (v.ground !== undefined && typeof v.ground !== "boolean") {
    return { code: "shape", reason: `${at}.ground must be a boolean`, fix: "set ground to true or false" };
  }
  if (v.original !== undefined && typeof v.original !== "boolean") {
    return { code: "shape", reason: `${at}.original must be a boolean`, fix: "set original to true or false" };
  }
  if (v.collide !== undefined && typeof v.collide !== "boolean") {
    return { code: "shape", reason: `${at}.collide must be a boolean`, fix: "set collide to true or false" };
  }
  if (v.colorJitter !== undefined) {
    const cj = v.colorJitter;
    const okNum = isFiniteNum(cj) && cj >= 0 && cj <= 1;
    const okVec = isVec3(cj) && cj.every((x) => x >= 0 && x <= 1);
    const okObj = isPlainObject(cj) && Object.values(cj).every((x) => isFiniteNum(x) && x >= 0 && x <= 1);
    if (!okNum && !okVec && !okObj) {
      return {
        code: "shape",
        reason: `${at}.colorJitter must be a number 0..1, [r, g, b] in 0..1, or numeric channel object`,
        fix: "set colorJitter to a value in 0..1",
      };
    }
  }
  if (v.hidden !== undefined) {
    if (!Array.isArray(v.hidden)) {
      return { code: "shape", reason: `${at}.hidden must be an array`, fix: "provide an array of instance indices or ids" };
    }
    if (v.hidden.length > MAX_HIDDEN_INSTANCES) {
      return {
        code: "bounds",
        reason: `${at}.hidden may have at most ${MAX_HIDDEN_INSTANCES} entries (got ${v.hidden.length})`,
        fix: `keep hidden list at or below ${MAX_HIDDEN_INSTANCES} entries`,
      };
    }
    for (let i = 0; i < v.hidden.length; i++) {
      const h = v.hidden[i];
      const ok = (Number.isInteger(h) && h >= 0) || (typeof h === "string" && h.length > 0);
      if (!ok) {
        return { code: "shape", reason: `${at}.hidden[${i}] must be a non-negative integer or non-empty string`, fix: "use instance indices or ids like 's0'" };
      }
    }
  }
  if (v.each !== undefined) {
    if (!isPlainObject(v.each)) {
      return { code: "shape", reason: `${at}.each must be an object`, fix: "e.g. { use: { verb: 'Pick' } }" };
    }
    for (const k of Object.keys(v.each)) {
      if (!EACH_ALLOWED_KEYS.has(k)) {
        return { code: "schema", reason: `${at}.each: unknown key '${k}'`, fix: "allowed each keys: station, use" };
      }
    }
    if (v.each.station !== undefined && !isPlainObject(v.each.station)) {
      return { code: "shape", reason: `${at}.each.station must be an object`, fix: "provide a station component object" };
    }
    if (v.each.use !== undefined && v.each.use !== true && v.each.use !== false && !isPlainObject(v.each.use)) {
      return { code: "shape", reason: `${at}.each.use must be a boolean or object`, fix: "pass true or a use component object" };
    }
  }

  const totalCopies = atCount + scatterCount;
  if (v.collide === true && totalCopies > MAX_COLLIDE_INSTANCES) {
    return {
      code: "bounds",
      reason: `${at}: collide: true allows at most ${MAX_COLLIDE_INSTANCES} copies (got ${totalCopies})`,
      fix: `reduce copy count to <= ${MAX_COLLIDE_INSTANCES} or set collide: false`,
    };
  }

  return null;
}

const clamp = (v, d, lo = -1e6, hi = 1e6) => (isFiniteNum(v) ? Math.min(hi, Math.max(lo, v)) : d);

/**
 * Deterministic seeded PRNG layout for `scatter` (`recipe: 1`) using Mulberry32.
 * Returns `[{ id: "s0", pos: [x, y, z], yaw, scale }, ...]`.
 */
export function scatterRecipe1(scatter) {
  if (!isPlainObject(scatter)) return [];
  const count = Math.floor(clamp(scatter.count, 0, 0, INSTANCE_MAX));
  if (count < 1) return [];

  const shape = SCATTER_SHAPES.includes(scatter.shape) ? scatter.shape : SCATTER_DEFAULTS.shape;
  const radius = clamp(scatter.radius, SCATTER_DEFAULTS.radius, 0, MAX_SCATTER_RADIUS);
  const inner = Math.min(radius, clamp(scatter.inner, SCATTER_DEFAULTS.inner, 0, MAX_SCATTER_RADIUS));
  const size = (isVec3(scatter.size) ? scatter.size : SCATTER_DEFAULTS.size).map((x) => Math.abs(clamp(x, 0)));
  const to = isVec3(scatter.to) ? scatter.to.map((x) => clamp(x, 0)) : SCATTER_DEFAULTS.to;
  const jitter = clamp(scatter.jitter, SCATTER_DEFAULTS.jitter, 0, 1);

  const sc = Array.isArray(scatter.scale) && scatter.scale.length === 2 && scatter.scale.every(isFiniteNum)
    ? scatter.scale
    : [clamp(scatter.scale, 1, 1e-4, 1e4), clamp(scatter.scale, 1, 1e-4, 1e4)];
  const smin = clamp(Math.min(sc[0], sc[1]), 1, 1e-4, 1e4);
  const smax = clamp(Math.max(sc[0], sc[1]), 1, 1e-4, 1e4);

  const facing = isFiniteNum(scatter.yaw) || YAW_MODES.has(scatter.yaw)
    ? scatter.yaw
    : shape === "ring" ? "out" : shape === "grid" || shape === "line" ? 0 : "random";

  const seed = isFiniteNum(scatter.seed)
    ? (scatter.seed >>> 0)
    : typeof scatter.seed === "string"
      ? seedOf(scatter.seed)
      : 1;
  const rnd = mulberry32(seed);

  const nx = shape === "grid"
    ? Math.max(1, Math.min(count, size[2] > 0 ? Math.round(Math.sqrt(count * size[0] / size[2])) || 1 : count))
    : 1;
  const nz = Math.ceil(count / nx);

  const out = new Array(count);
  for (let i = 0; i < count; i++) {
    const u1 = rnd(), u2 = rnd(), u3 = rnd(), uy = rnd(), us = rnd();
    let x = 0, y = 0, z = 0;
    if (shape === "disc") {
      const r = Math.sqrt(inner * inner + u1 * (radius * radius - inner * inner));
      const a = 2 * Math.PI * u2;
      x = r * Math.cos(a);
      z = r * Math.sin(a);
    } else if (shape === "ring") {
      const a = 2 * Math.PI * (i + jitter * (u1 - 0.5)) / count;
      x = radius * Math.sin(a);
      z = radius * Math.cos(a);
    } else if (shape === "box") {
      x = (u1 - 0.5) * size[0];
      y = u2 * size[1];
      z = (u3 - 0.5) * size[2];
    } else if (shape === "grid") {
      const cx = size[0] / nx;
      const cz = size[2] / nz;
      const ix = i % nx;
      const iz = Math.floor(i / nx);
      x = -size[0] / 2 + (ix + 0.5 + jitter * (u1 - 0.5)) * cx;
      z = -size[2] / 2 + (iz + 0.5 + jitter * (u3 - 0.5)) * cz;
    } else if (shape === "line") {
      const t = count === 1 ? 0.5 : (i + jitter * (u1 - 0.5)) / (count - 1);
      x = to[0] * t;
      y = to[1] * t;
      z = to[2] * t;
    } else {
      const cy = 2 * u1 - 1;
      const a = 2 * Math.PI * u2;
      const r = radius * Math.sqrt(1 - cy * cy);
      x = r * Math.cos(a);
      y = radius * cy;
      z = r * Math.sin(a);
    }

    const yaw = facing === "random"
      ? 2 * Math.PI * uy
      : facing === "out"
        ? Math.atan2(x, z)
        : facing === "in"
          ? Math.atan2(-x, -z)
          : facing;
    const scale = smin + us * (smax - smin);
    out[i] = { id: `s${i}`, pos: [x, y, z], yaw, scale };
  }
  return out;
}
