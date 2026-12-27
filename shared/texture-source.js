// shared/texture-source.js — Unified TextureSource validation, legacy normalization,
// static-or-paint predicate, and canvas reference cycle detection.
// Pure JS: zero Node/DOM dependencies.

import { mediaTier } from "./media-src.js";

export const MAX_TEXTURE_SOURCE_LEN = 2048;

export const LIVE_TEXTURE_SCHEMES = Object.freeze([
  "camera",
  "paint",
  "video",
  "canvas",
  "ink",
  "audio",
]);

import { WORLD_CREATE_RE } from "./world-name.js";

const LIVE_SCHEME_SET = new Set(LIVE_TEXTURE_SCHEMES);
const SHA256_CANON_RE = /^sha256:([0-9a-f]{64})(\.[a-z0-9]{1,8})?$/i;
const EIDO_SHA256_RE = /^eido[:/]sha256\/([0-9a-f]{64})(\.[a-z0-9]{1,8})?$/i;
const STORE_SHA256_RE = /^store\/(?:images\/)?([0-9a-f]{64})(\.[a-z0-9]{1,8})?$/i;
const LIVE_RE = /^([a-z][a-z0-9-]*):(.+)$/;
const LIVE_ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/;
const PAINT_KEY_RE = WORLD_CREATE_RE;

/** Normalize legacy static texture references to canonical `"sha256:<64>[.ext]"`:
 *  - `"eido/sha256/<64>[.ext]"` / `"eido:sha256/<64>[.ext]"` -> `"sha256:<64>[.ext]"`
 *  - `"store/<64>[.ext]"` / `"store/images/<64>[.ext]"` -> `"sha256:<64>[.ext]"`
 *  - `"sha256:<64>[.ext]"` -> lowercased hex & ext
 *  Other values are returned unchanged. */
export function normalizeTextureSource(src) {
  if (typeof src !== "string") return src;
  const trimmed = src.trim();
  let m = SHA256_CANON_RE.exec(trimmed);
  if (m) return `sha256:${m[1].toLowerCase()}${m[2] ? m[2].toLowerCase() : ""}`;
  m = EIDO_SHA256_RE.exec(trimmed);
  if (m) return `sha256:${m[1].toLowerCase()}${m[2] ? m[2].toLowerCase() : ""}`;
  m = STORE_SHA256_RE.exec(trimmed);
  if (m) return `sha256:${m[1].toLowerCase()}${m[2] ? m[2].toLowerCase() : ""}`;
  return trimmed;
}

/** Parse and validate a TextureSource string.
 *  Returns `{ ok: true, kind: "static" | "live" | "media", value, scheme?, id?, hash?, ext? }`
 *  or `{ ok: false, code: "shape", reason, fix }`. */
export function parseTextureSource(raw) {
  if (typeof raw !== "string" || !raw.trim()) {
    return {
      ok: false,
      code: "shape",
      reason: "texture source must be a non-empty string",
      fix: "use 'sha256:<64 hex>[.ext]', a store/eidoverse image path, https://..., or a live feed ('camera:<id>', 'paint:<k>', 'video:<id>', 'canvas:<id>', 'ink:<id>', 'audio:<id>')",
    };
  }
  const src = normalizeTextureSource(raw);
  if (src.length > MAX_TEXTURE_SOURCE_LEN) {
    return {
      ok: false,
      code: "shape",
      reason: `texture source is ${src.length} characters; at most ${MAX_TEXTURE_SOURCE_LEN}`,
      fix: "use a shorter texture source",
    };
  }

  // 1. Canonical static CAS asset
  const sha = SHA256_CANON_RE.exec(src);
  if (sha) {
    return {
      ok: true,
      kind: "static",
      value: src,
      hash: sha[1].toLowerCase(),
      ...(sha[2] ? { ext: sha[2].toLowerCase() } : {}),
    };
  }

  // 2. Live feed schemes vs other colon-prefixed schemes
  if (!/^https:\/\//i.test(src)) {
    const lm = LIVE_RE.exec(src);
    if (lm) {
      const [, scheme, rest] = lm;
      if (LIVE_SCHEME_SET.has(scheme)) {
        const validId = scheme === "paint" ? PAINT_KEY_RE.test(rest) : LIVE_ID_RE.test(rest);
        if (!validId) {
          return {
            ok: false,
            code: "shape",
            reason: `invalid ${scheme}: texture id '${rest}'`,
            fix: `use '${scheme}:<id>' with 1–64 safe characters (a-z, 0-9, '-', '_')`,
          };
        }
        return { ok: true, kind: "live", scheme, id: rest, value: src };
      }
      // Reject unknown or unsafe schemes (http:, ftp:, javascript:, data:, foo:, etc.)
      return {
        ok: false,
        code: "shape",
        reason: `unsupported texture source scheme '${scheme}:'`,
        fix: `use 'sha256:<64 hex>[.ext]', https://..., store/images/..., or a live scheme (${LIVE_TEXTURE_SCHEMES.join(", ")})`,
      };
    }
  }

  // 3. Legacy library paths (store/images/..., eidoverse/assets/...) and https:// URLs
  const tier = mediaTier(src, "image");
  if (tier.tier !== "bad") {
    return { ok: true, kind: "media", tier: tier.tier, value: src };
  }
  return {
    ok: false,
    code: "shape",
    reason: tier.why,
    fix: tier.fix,
  };
}

/** Validate a TextureSource value; returns null if valid, or `{ code, reason, fix }`. */
export function checkTextureSource(src, fieldName = "texture") {
  const r = parseTextureSource(src);
  if (r.ok) return null;
  return {
    code: r.code,
    reason: `${fieldName}: ${r.reason}`,
    fix: r.fix,
  };
}

/** True iff `src` is a static asset (sha256 / store / https media) or a `paint:<k>` source.
 *  Used by `sky.hdri` and `displace.texture`, which forbid live camera/video/canvas/ink/audio feeds. */
export function isStaticOrPaintTexture(src) {
  const r = parseTextureSource(src);
  if (!r.ok) return false;
  return r.kind === "static" || r.kind === "media" || (r.kind === "live" && r.scheme === "paint");
}

const TEXTURE_FIELDS = ["texture", "normalTexture", "ormTexture", "emissiveTexture", "src", "cookie"];

/** Extract all `"canvas:<id>"` target entity ids referenced by an entity's components. */
function canvasRefsOfEntity(ent) {
  const refs = [];
  const c = ent?.c;
  if (!c || typeof c !== "object") return refs;
  for (const [comp, val] of Object.entries(c)) {
    if (!val || typeof val !== "object" || Array.isArray(val)) continue;
    const base = comp.split(":")[0];
    if (base !== "material" && base !== "material-def" && base !== "decal" && base !== "picture" && base !== "canvas" && base !== "shader") continue;
    for (const f of TEXTURE_FIELDS) {
      const s = val[f];
      if (typeof s === "string" && s.startsWith("canvas:")) {
        refs.push(s.slice(7));
      }
    }
    if (val.textures && typeof val.textures === "object" && !Array.isArray(val.textures)) {
      for (const s of Object.values(val.textures)) {
        if (typeof s === "string" && s.startsWith("canvas:")) refs.push(s.slice(7));
      }
    }
  }
  return refs;
}

/** Detect cycles in `"canvas:<id>"` texture references (e.g. A -> canvas:A or A -> canvas:B -> canvas:A).
 *  Returns `{ code: "loop", reason, fix }` if a cycle would be formed, or `null` if acyclic. */
export function detectCanvasCycle(st, entityId, src) {
  if (typeof src !== "string" || !entityId) return null;
  const norm = normalizeTextureSource(src);
  if (!norm.startsWith("canvas:")) return null;
  const targetId = norm.slice(7);
  if (targetId === entityId) {
    return {
      code: "loop",
      reason: `${entityId}: texture '${norm}' creates a canvas self-cycle`,
      fix: "point canvas:<id> at another canvas entity that does not sample back into this one",
    };
  }
  if (!st?.entities) return null;
  const visited = new Set([entityId]);
  const queue = [targetId];
  while (queue.length > 0) {
    const cur = queue.shift();
    if (cur === entityId) {
      return {
        code: "loop",
        reason: `${entityId}: texture '${norm}' creates a canvas feedback cycle back to ${entityId}`,
        fix: "break the circular canvas:<id> dependency between entities",
      };
    }
    if (visited.has(cur)) continue;
    visited.add(cur);
    const ent = st.entities[cur];
    if (!ent) continue;
    for (const next of canvasRefsOfEntity(ent)) {
      if (next === entityId) {
        return {
          code: "loop",
          reason: `${entityId}: texture '${norm}' creates a canvas feedback cycle (${entityId} -> ${targetId} -> ... -> ${entityId})`,
          fix: "break the circular canvas:<id> dependency between entities",
        };
      }
      if (!visited.has(next)) queue.push(next);
    }
  }
  return null;
}
