// shared/presets.js — Lexical presets (`gradient:<k>`, `curve:<k>`, `material-def:<k>`),
// pure sampling (`sampleGradient`, `sampleCurve`), lexical resolver (`resolvePreset`),
// Copy-Inline-on-Delete planning, and `@world` preset sharing detection.
// Pure JS: zero Node/DOM dependencies.

import { BLENDS, SPACES, gradientReader, hexOf } from "./gradient.js";
import { parseKey, evalValueTrack } from "./timeline.js";
import { SLUG_KEY_RE } from "./rules.js";
import { checkMaterialPbrFields, normalizeMaterialWrite } from "./material.js";

export const MAX_PRESET_KEYS = 256;
export const MIN_GRADIENT_STOPS = 2;
export const MAX_GRADIENT_STOPS = 32;
export const MIN_CURVE_KEYS = 2;
export const MAX_CURVE_KEYS = 64;
export const MIN_CURVE_VAL = -1e4;
export const MAX_CURVE_VAL = 1e4;

export const PRESET_KINDS = Object.freeze(["gradient", "curve", "material-def"]);
export const RESERVED_CURVE_SLUGS = Object.freeze(["constant", "gravity"]);

const isObj = (v) => !!v && typeof v === "object" && !Array.isArray(v);
const isColor = (c) => Number.isInteger(c) && c >= 0 && c <= 0xffffff;
const clamp01 = (x) => Math.min(1, Math.max(0, x));

// ── Lexical Preset Resolver ──────────────────────────────────────────────────

/** Resolve a lexical preset (`gradient`, `curve`, or `material-def`) by `slug`:
 *  walks `entityId` -> enclosing `object-root` (stopping at `socket` and `plot`) -> `@world`.
 *  Returns `{ ownerId, value }` or `null`. */
export function resolvePreset(st, entityId, kind, slug) {
  if (!st?.entities || typeof kind !== "string" || typeof slug !== "string" || !slug) return null;
  const comp = `${kind}:${slug}`;
  if (entityId && entityId !== "@world") {
    const ownEnt = st.entities[entityId];
    if (ownEnt?.c && ownEnt.c[comp] !== undefined) {
      return { ownerId: entityId, value: ownEnt.c[comp] };
    }
    let at = entityId;
    for (let n = 0; n < 64; n++) {
      const c = st.entities[at]?.c;
      if (!c) break;
      if (c.socket !== undefined || c.plot !== undefined) break;
      if (at !== entityId && c["object-root"] !== undefined) {
        if (c[comp] !== undefined) return { ownerId: at, value: c[comp] };
        break;
      }
      const up = c.parent?.to;
      if (typeof up !== "string" || up === entityId || up === at) break;
      at = up;
    }
  }
  const wVal = st.entities["@world"]?.c?.[comp];
  return wVal !== undefined ? { ownerId: "@world", value: wVal } : null;
}

// ── Pure Samplers ────────────────────────────────────────────────────────────

/** Sample a `gradient:<k>` definition at `t` (clamped to [0, 1]).
 *  Supports `space: "oklab" | "srgb" | "linear"` and `blend: "linear" | "step" | "smooth"`.
 *  Returns `{ color: 0xRRGGBB, alpha: 0..1, linear: [r, g, b] }`. */
export function sampleGradient(def, t) {
  if (!isObj(def) || !Array.isArray(def.stops) || def.stops.length === 0) {
    return { color: 0x000000, alpha: 1, linear: [0, 0, 0] };
  }
  const u = Number.isFinite(t) ? clamp01(t) : 0;
  const blend = BLENDS.includes(def.blend) ? def.blend : "linear";
  const space = SPACES.includes(def.space) ? def.space : "oklab";
  const colorStops = def.stops.map((s) => ({ at: s.at, color: s.color }));
  const read = gradientReader({ stops: colorStops, blend, space });
  const lin = read(u);
  const color = hexOf(lin);

  // Alpha interpolation with same stop order and blend mode
  const aStops = def.stops
    .map((s, i) => ({ at: s.at, i, alpha: typeof s.alpha === "number" && Number.isFinite(s.alpha) ? clamp01(s.alpha) : 1 }))
    .sort((a, b) => a.at - b.at || a.i - b.i);
  let alpha = aStops[0].alpha;
  const hi = aStops.findIndex((s) => s.at > u);
  if (hi === 0) {
    alpha = aStops[0].alpha;
  } else if (hi < 0) {
    alpha = aStops[aStops.length - 1].alpha;
  } else {
    const a = aStops[hi - 1];
    const b = aStops[hi];
    if (blend === "step") {
      alpha = a.alpha;
    } else {
      let k = (u - a.at) / Math.max(1e-12, b.at - a.at);
      if (blend === "smooth") k = k * k * (3 - 2 * k);
      alpha = clamp01(a.alpha + (b.alpha - a.alpha) * k);
    }
  }
  return { color, alpha, linear: lin };
}

/** Sample a `curve:<k>` definition at `t` (clamped to [0, 1]) using `shared/timeline.js` Unified Key evaluation. */
export function sampleCurve(def, t) {
  if (!isObj(def) || !Array.isArray(def.keys) || def.keys.length === 0) return 0;
  const u = Number.isFinite(t) ? clamp01(t) : 0;
  const val = evalValueTrack(def.keys, u);
  return typeof val === "number" && Number.isFinite(val) ? val : 0;
}

// ── Author-Time Validators ───────────────────────────────────────────────────

function countPresetKeys(st, id, prefix) {
  const c = st?.entities?.[id]?.c;
  if (!c) return 0;
  let n = 0;
  for (const k of Object.keys(c)) if (k.startsWith(prefix)) n++;
  return n;
}

/** Validate `gradient:<k>`. Returns `{ code, reason, fix }` or `null`. */
export function checkGradientDef(st, id, comp, v) {
  const at = `${id}.${comp}`;
  const slug = comp.slice("gradient:".length);
  if (!SLUG_KEY_RE.test(slug)) {
    return { code: "shape", reason: `${at}: gradient key '${slug}' must match ^[a-z][a-z0-9-]{0,31}$`, fix: "use a lowercase slug like 'gradient:sunset'" };
  }
  if (countPresetKeys(st, id, "gradient:") > MAX_PRESET_KEYS) {
    return { code: "bounds", reason: `${at}: at most ${MAX_PRESET_KEYS} gradients per entity`, fix: "remove an unused gradient:<k> first" };
  }
  if (!isObj(v)) {
    return { code: "shape", reason: `${at} must be {stops: [{at, color, alpha?}, ...], space?, blend?}`, fix: "provide a gradient object with 2–32 stops" };
  }
  for (const k of Object.keys(v)) {
    if (k !== "stops" && k !== "space" && k !== "blend") {
      return { code: "schema", reason: `${at}: unknown key '${k}'`, fix: "gradient takes stops, space, and blend" };
    }
  }
  if (!Array.isArray(v.stops) || v.stops.length < MIN_GRADIENT_STOPS || v.stops.length > MAX_GRADIENT_STOPS) {
    return { code: "bounds", reason: `${at}.stops must have ${MIN_GRADIENT_STOPS}–${MAX_GRADIENT_STOPS} stops`, fix: "provide between 2 and 32 stops" };
  }
  for (let i = 0; i < v.stops.length; i++) {
    const s = v.stops[i];
    if (!isObj(s)) {
      return { code: "shape", reason: `${at}.stops[${i}] must be {at: 0..1, color: 0xRRGGBB, alpha?: 0..1}`, fix: "provide a stop object" };
    }
    for (const sk of Object.keys(s)) {
      if (sk !== "at" && sk !== "color" && sk !== "alpha") {
        return { code: "schema", reason: `${at}.stops[${i}]: unknown key '${sk}'`, fix: "a stop takes at, color, and optional alpha" };
      }
    }
    if (typeof s.at !== "number" || !Number.isFinite(s.at) || s.at < 0 || s.at > 1) {
      return { code: "bounds", reason: `${at}.stops[${i}].at must be in [0, 1]`, fix: "set stop.at between 0 and 1" };
    }
    if (!isColor(s.color)) {
      return { code: "shape", reason: `${at}.stops[${i}].color must be a 24-bit integer 0..0xffffff`, fix: "e.g. 0xff8800" };
    }
    if (s.alpha !== undefined && (typeof s.alpha !== "number" || !Number.isFinite(s.alpha) || s.alpha < 0 || s.alpha > 1)) {
      return { code: "bounds", reason: `${at}.stops[${i}].alpha must be in [0, 1]`, fix: "set stop.alpha between 0 and 1" };
    }
  }
  if (v.space !== undefined && !SPACES.includes(v.space)) {
    return { code: "shape", reason: `${at}.space must be one of ${SPACES.join(" | ")}`, fix: "use 'oklab', 'srgb', or 'linear'" };
  }
  if (v.blend !== undefined && !BLENDS.includes(v.blend)) {
    return { code: "shape", reason: `${at}.blend must be one of ${BLENDS.join(" | ")}`, fix: "use 'linear', 'step', or 'smooth'" };
  }
  return null;
}

/** Validate `curve:<k>`. Refuses reserved `motion.speedProfile` words `"constant"` and `"gravity"` with `conflict`.
 *  Returns `{ code, reason, fix }` or `null`. */
export function checkCurveDef(st, id, comp, v) {
  const at = `${id}.${comp}`;
  const slug = comp.slice("curve:".length);
  if (RESERVED_CURVE_SLUGS.includes(slug)) {
    return {
      code: "conflict",
      reason: `${at}: '${slug}' is reserved for motion.speedProfile ('constant' | 'gravity') and cannot be used as a curve key`,
      fix: `choose another curve key name (not ${RESERVED_CURVE_SLUGS.join(" or ")})`,
    };
  }
  if (!SLUG_KEY_RE.test(slug)) {
    return { code: "shape", reason: `${at}: curve key '${slug}' must match ^[a-z][a-z0-9-]{0,31}$`, fix: "use a lowercase slug like 'curve:ease-in'" };
  }
  if (countPresetKeys(st, id, "curve:") > MAX_PRESET_KEYS) {
    return { code: "bounds", reason: `${at}: at most ${MAX_PRESET_KEYS} curves per entity`, fix: "remove an unused curve:<k> first" };
  }
  if (!isObj(v)) {
    return { code: "shape", reason: `${at} must be {keys: Key[]}`, fix: "provide {keys: [[0, 0], [1, 1]]}" };
  }
  for (const k of Object.keys(v)) {
    if (k !== "keys") {
      return { code: "schema", reason: `${at}: unknown key '${k}'`, fix: "curve takes only keys" };
    }
  }
  if (!Array.isArray(v.keys) || v.keys.length < MIN_CURVE_KEYS || v.keys.length > MAX_CURVE_KEYS) {
    return { code: "bounds", reason: `${at}.keys must have ${MIN_CURVE_KEYS}–${MAX_CURVE_KEYS} keys`, fix: "provide between 2 and 64 keys" };
  }
  for (let i = 0; i < v.keys.length; i++) {
    const parsed = parseKey(v.keys[i], { minT: 0, maxT: 1 });
    if (!parsed.ok) {
      return { code: parsed.code, reason: `${at}.keys[${i}]: ${parsed.reason}`, fix: parsed.fix };
    }
    const val = parsed.key.val;
    if (typeof val !== "number" || !Number.isFinite(val) || val < MIN_CURVE_VAL || val > MAX_CURVE_VAL) {
      return {
        code: "bounds",
        reason: `${at}.keys[${i}].val (${val}) must be a number in [${MIN_CURVE_VAL}, ${MAX_CURVE_VAL}]`,
        fix: `set key val between ${MIN_CURVE_VAL} and ${MAX_CURVE_VAL}`,
      };
    }
  }
  return null;
}

/** Validate `material-def:<k>`. Returns `{ code, reason, fix }` or `null`. */
export function checkMaterialDef(st, id, comp, v) {
  const at = `${id}.${comp}`;
  const slug = comp.slice("material-def:".length);
  if (!SLUG_KEY_RE.test(slug)) {
    return { code: "shape", reason: `${at}: material-def key '${slug}' must match ^[a-z][a-z0-9-]{0,31}$`, fix: "use a lowercase slug like 'material-def:oak'" };
  }
  if (countPresetKeys(st, id, "material-def:") > MAX_PRESET_KEYS) {
    return { code: "bounds", reason: `${at}: at most ${MAX_PRESET_KEYS} material-defs per entity`, fix: "remove an unused material-def:<k> first" };
  }
  return checkMaterialPbrFields(st, id, comp, v, { isDef: true });
}

// ── Copy-Inline-on-Delete ────────────────────────────────────────────────────

/** Find all referencing `material[:<slot>]` components whose `use` resolves to a `material-def:<k>`
 *  being deleted in `ops`, and return `{ id, comp, value, presetOwner, slug }[]` with the preset's
 *  fields copied inline (and `use` removed) so nothing loses its appearance. */
export function planMaterialDefDeleteInlines(st, after, ops) {
  const deletedDefs = [];
  for (const op of ops) {
    if (op.op !== "delete") continue;
    if (typeof op.comp === "string" && op.comp.startsWith("material-def:")) {
      const slug = op.comp.slice("material-def:".length);
      const val = st.entities[op.id]?.c?.[op.comp];
      if (val && typeof val === "object") {
        deletedDefs.push({ ownerId: op.id, slug, value: val });
      }
    } else if (op.comp === undefined) {
      const c = st.entities[op.id]?.c;
      if (!c) continue;
      for (const [k, val] of Object.entries(c)) {
        if (k.startsWith("material-def:") && val && typeof val === "object") {
          deletedDefs.push({ ownerId: op.id, slug: k.slice("material-def:".length), value: val });
        }
      }
    }
  }
  if (!deletedDefs.length) return [];

  const deletedByOwnerSlug = new Map();
  for (const d of deletedDefs) {
    deletedByOwnerSlug.set(`${d.ownerId}\u0000${d.slug}`, d);
  }

  const inlines = [];
  for (const [eid, ent] of Object.entries(after.entities)) {
    if (eid === "@world" || !ent?.c) continue;
    for (const [comp, matVal] of Object.entries(ent.c)) {
      if (comp !== "material" && !comp.startsWith("material:")) continue;
      if (!matVal || typeof matVal !== "object" || Array.isArray(matVal)) continue;
      const slug = matVal.use;
      if (typeof slug !== "string") continue;
      const resolved = resolvePreset(st, eid, "material-def", slug);
      if (!resolved) continue;
      const hit = deletedByOwnerSlug.get(`${resolved.ownerId}\u0000${slug}`);
      if (!hit) continue;
      const presetFields = normalizeMaterialWrite(hit.value);
      const ownFields = normalizeMaterialWrite(matVal);
      delete ownFields.use;
      const merged = { ...presetFields, ...ownFields };
      inlines.push({ id: eid, comp, value: merged, presetOwner: resolved.ownerId, slug });
    }
  }
  return inlines;
}

// ── @world Preset Sharing Detection ──────────────────────────────────────────

/** Return true if `@world.<preset>:<k>` is currently referenced by any entity whose creator
 *  is NOT `actor` (requiring `editOthers` or `editWorld` to modify/delete). */
export function isWorldPresetSharedWithOthers(w, st, comp, actor, creatorOfFn) {
  if (!st?.entities || typeof comp !== "string") return false;
  const idx = comp.indexOf(":");
  if (idx < 0) return false;
  const kind = comp.slice(0, idx);
  const slug = comp.slice(idx + 1);
  if (!PRESET_KINDS.includes(kind) || !slug) return false;

  for (const [eid, ent] of Object.entries(st.entities)) {
    if (eid === "@world" || !ent?.c) continue;
    const creator = creatorOfFn?.(w, eid)?.rights;
    if (creator === actor) continue;

    if (kind === "material-def") {
      for (const [ck, cv] of Object.entries(ent.c)) {
        if ((ck === "material" || ck.startsWith("material:")) && isObj(cv) && cv.use === slug) {
          const res = resolvePreset(st, eid, "material-def", slug);
          if (res?.ownerId === "@world") return true;
        }
      }
    } else if (kind === "curve") {
      for (const [ck, cv] of Object.entries(ent.c)) {
        if ((ck === "motion" || ck.startsWith("motion:")) && isObj(cv) && cv.speedProfile === slug) {
          const res = resolvePreset(st, eid, "curve", slug);
          if (res?.ownerId === "@world") return true;
        }
        if ((ck.startsWith("bind:") || ck.startsWith("rule:")) && isObj(cv)) {
          const text = JSON.stringify(cv);
          if (text.includes(`curve('${slug}'`) || text.includes(`curve("${slug}"`)) {
            const res = resolvePreset(st, eid, "curve", slug);
            if (res?.ownerId === "@world") return true;
          }
        }
      }
    } else if (kind === "gradient") {
      for (const [ck, cv] of Object.entries(ent.c)) {
        if ((ck.startsWith("bind:") || ck.startsWith("rule:")) && isObj(cv)) {
          const text = JSON.stringify(cv);
          if (text.includes(`gradient('${slug}'`) || text.includes(`gradient("${slug}"`)) {
            const res = resolvePreset(st, eid, "gradient", slug);
            if (res?.ownerId === "@world") return true;
          }
        }
      }
    }
  }
  return false;
}
