// shared/vars.js — Orthogonal variables (`var:<k>`): lexical scope resolution,
// key canonicalization, value validation, schema signatures, save addressing,
// perception projection (`varSeen`), and dynamic write permissions (`canWriteVar`).
// Pure JS, zero Node/DOM dependencies.

import { isEntityId, isIdentity, jcs, utf8Len } from "./protocol/fold.js";
import { objectIn } from "./protocol/objects.js";
import { parsePlayAddress, schemaSigOf } from "./protocol/play.js";
import * as R from "./protocol/roles.js";
import { isNum } from "./protocol/is.js";

export const SLUG_KEY_RE = /^[a-z][a-z0-9-]{0,31}$/;
export const VAR_TYPES = Object.freeze([
  "number", "int", "bool", "text", "vec3", "quat", "color", "choice", "ref", "person", "list", "json",
]);
export const VAR_LIST_OF = Object.freeze(["person", "ref", "number", "string"]);
export const VAR_KEEP = Object.freeze(["live", "world", "local"]);
export const VAR_PER = Object.freeze(["world", "person"]);
export const VAR_ON_RELEASE = Object.freeze(["keep", "reset"]);
export const VAR_MAX_KEYS = 64;
export const VAR_LIST_MAX_ITEMS = 256;
export const VAR_LIST_MAX_DEPTH = 2;
export const VAR_COMPLEX_MAX_BYTES = 4096;

/** Canonicalize a variable name (`my_score`, `my-score`, `var:my-score`, `var:my_score`)
 *  to its canonical SLUG_KEY (`my-score`), or null if invalid. */
export function canonicalVarKey(name) {
  if (typeof name !== "string" || name.length === 0) return null;
  const bare = name.startsWith("var:") ? name.slice(4) : name;
  const slug = bare.replace(/_/g, "-");
  return SLUG_KEY_RE.test(slug) ? slug : null;
}

/** Format a variable name as its component name (`var:<slug>`), or null if invalid. */
export function varCompName(name) {
  const key = canonicalVarKey(name);
  return key ? `var:${key}` : null;
}

/** Convert a canonical SLUG_KEY (`my-score`) to expression identifier form (`my_score`). */
export function varExprIdent(slug) {
  return typeof slug === "string" ? slug.replace(/-/g, "_") : "";
}

/** Does `id` or any of its ancestors carry a `plot` boundary component? */
function hasPlotAncestor(st, id) {
  let at = id;
  for (let n = 0; n < 64 && typeof at === "string"; n++) {
    const c = st?.entities?.[at]?.c;
    if (!c) return false;
    if (c.plot !== undefined) return true;
    const up = c.parent?.to;
    if (typeof up !== "string" || up === at) return false;
    at = up;
  }
  return false;
}

/** Lexical lookup of `var:<k>` inward-to-outward:
 *  1. Check `entityId` itself.
 *  2. Walk enclosing `object-root` scopes via `objectIn` (`rootOf`), stopping enclosing-object
 *     climb at a `socket` (continuing to `@world`), and hard-stopping before `@world` at a `plot` wall.
 *  3. Check `@world` unless blocked by a `plot` wall.
 *  Returns `{ entityId, key, comp, def }` or `null`. */
export function resolveVar(st, entityId, name) {
  if (!st?.entities) return null;
  const key = canonicalVarKey(name);
  if (!key) return null;
  const comp = `var:${key}`;

  const worldVar = () => {
    const wc = st.entities["@world"]?.c;
    if (wc && wc[comp] !== undefined) return { entityId: "@world", key, comp, def: wc[comp] };
    return null;
  };

  if (!entityId || entityId === "@world") return worldVar();
  if (!st.entities[entityId]) return null;

  const checked = new Set();
  const check = (id) => {
    if (checked.has(id)) return null;
    checked.add(id);
    const c = st.entities[id]?.c;
    if (c && c[comp] !== undefined) return { entityId: id, key, comp, def: c[comp] };
    return null;
  };

  let cur = entityId;
  for (let step = 0; step < 64 && typeof cur === "string"; step++) {
    const c = st.entities[cur]?.c;
    if (!c) break;

    // 1. Check current entity
    const hit = check(cur);
    if (hit) return hit;

    // Hard-stop at a plot wall (never crosses into @world)
    if (c.plot !== undefined) return null;

    // Stop enclosing-object climb at a socket, continuing to @world unless enclosed in a plot
    if (c.socket !== undefined) {
      const up = c.parent?.to;
      if (typeof up === "string" && hasPlotAncestor(st, up)) return null;
      return worldVar();
    }

    // 2. Climb to this entity's enclosing object-root via rootOf (objectIn)
    const root = objectIn(st, cur);
    if (root !== cur && st.entities[root]) {
      // Check intermediate ancestors between cur and root for a plot wall
      let p = c.parent?.to;
      for (let k = 0; k < 64 && typeof p === "string" && p !== root; k++) {
        const pc = st.entities[p]?.c;
        if (!pc) break;
        if (pc.plot !== undefined) {
          const ph = check(p);
          return ph; // hard-stop at plot wall
        }
        p = pc.parent?.to;
      }
      const rHit = check(root);
      if (rHit) return rHit;
      if (st.entities[root].c?.plot !== undefined) return null;
      cur = root;
    }

    // 3. Step to parent of current object-root
    const next = st.entities[cur]?.c?.parent?.to;
    if (typeof next !== "string" || !st.entities[next] || checked.has(next)) break;
    const nc = st.entities[next].c;
    if (nc?.socket !== undefined) {
      // Socket boundary: do not climb into the socket's host object; continue to @world unless inside a plot
      if (hasPlotAncestor(st, next)) return null;
      return worldVar();
    }
    cur = next;
  }

  return worldVar();
}

/** Type zero value for a `var:<k>` definition. */
export function varTypeZero(def) {
  switch (def?.type) {
    case "number": return 0;
    case "int": return 0;
    case "bool": return false;
    case "text": return "";
    case "vec3": return [0, 0, 0];
    case "quat": return [0, 0, 0, 1];
    case "color": return 0xffffff;
    case "choice": return Array.isArray(def.options) && def.options.length > 0 ? def.options[0] : "";
    case "ref": return null;
    case "person": return null;
    case "list": return [];
    case "json": return null;
    default: return null;
  }
}

/** Effective start (default) value for a `var:<k>` definition. */
export function varStartValue(def) {
  return def && def.start !== undefined ? def.start : varTypeZero(def);
}

/** Measure container nesting depth: scalar = 0, flat array/object = 1, nested = 2+. */
function containerDepth(v, limit = 4) {
  if (v === null || typeof v !== "object") return 0;
  if (limit <= 0) return 1;
  let maxChild = 0;
  const vals = Array.isArray(v) ? v : Object.values(v);
  for (const x of vals) {
    const d = containerDepth(x, limit - 1);
    if (d > maxChild) maxChild = d;
  }
  return 1 + maxChild;
}

/** Validate (and clamp numeric values when min/max are explicitly set) a value against `def`.
 *  Leaves numbers unclamped when `min`/`max` are omitted (so `@time > 1.8e9` fits untouched).
 *  Returns `{ ok: true, value }` or `{ ok: false, code, reason }`. */
export function validateVarValue(def, value) {
  if (!def || typeof def !== "object") {
    return { ok: false, code: "shape", reason: "missing variable definition" };
  }
  const t = def.type;
  switch (t) {
    case "number": {
      if (!isNum(value)) return { ok: false, code: "shape", reason: `expected a finite number, got ${JSON.stringify(value)}` };
      let n = value;
      if (isNum(def.min) && n < def.min) n = def.min;
      if (isNum(def.max) && n > def.max) n = def.max;
      return { ok: true, value: n };
    }
    case "int": {
      if (typeof value !== "number" || !Number.isSafeInteger(value)) {
        return { ok: false, code: "shape", reason: `expected a safe integer, got ${JSON.stringify(value)}` };
      }
      let n = value;
      if (isNum(def.min) && n < def.min) n = Math.ceil(def.min);
      if (isNum(def.max) && n > def.max) n = Math.floor(def.max);
      return { ok: true, value: n };
    }
    case "bool": {
      if (typeof value !== "boolean") return { ok: false, code: "shape", reason: `expected a boolean, got ${JSON.stringify(value)}` };
      return { ok: true, value };
    }
    case "text": {
      if (typeof value !== "string") return { ok: false, code: "shape", reason: `expected a string, got ${JSON.stringify(value)}` };
      const cap = Number.isInteger(def.maxLen) ? def.maxLen : 256;
      if (value.length > cap) {
        return { ok: false, code: "bounds", reason: `text length ${value.length} exceeds maxLen ${cap}` };
      }
      return { ok: true, value };
    }
    case "vec3": {
      if (!Array.isArray(value) || value.length !== 3 || !value.every(isNum)) {
        return { ok: false, code: "shape", reason: "expected vec3 [x, y, z] of finite numbers" };
      }
      return { ok: true, value };
    }
    case "quat": {
      if (!Array.isArray(value) || value.length !== 4 || !value.every(isNum) || Math.hypot(...value) < 1e-6) {
        return { ok: false, code: "shape", reason: "expected unit quaternion [x, y, z, w]" };
      }
      return { ok: true, value };
    }
    case "color": {
      if (!Number.isInteger(value) || value < 0 || value > 0xffffff) {
        return { ok: false, code: "shape", reason: "expected color integer 0..0xffffff" };
      }
      return { ok: true, value };
    }
    case "choice": {
      if (typeof value !== "string" || !Array.isArray(def.options) || !def.options.includes(value)) {
        return { ok: false, code: "shape", reason: `expected one of [${(def.options ?? []).join(", ")}], got ${JSON.stringify(value)}` };
      }
      return { ok: true, value };
    }
    case "ref": {
      if (value !== null && !isEntityId(value)) {
        return { ok: false, code: "shape", reason: `expected entity id or null, got ${JSON.stringify(value)}` };
      }
      return { ok: true, value };
    }
    case "person": {
      if (value !== null && !isIdentity(value)) {
        return { ok: false, code: "shape", reason: `expected person identity or null, got ${JSON.stringify(value)}` };
      }
      return { ok: true, value };
    }
    case "list": {
      if (!Array.isArray(value)) return { ok: false, code: "shape", reason: "expected an array for list variable" };
      if (value.length > VAR_LIST_MAX_ITEMS) {
        return { ok: false, code: "bounds", reason: `list has ${value.length} items (max ${VAR_LIST_MAX_ITEMS})` };
      }
      if (containerDepth(value, VAR_LIST_MAX_DEPTH + 1) > VAR_LIST_MAX_DEPTH) {
        return { ok: false, code: "shape", reason: `list exceeds maximum nesting depth ${VAR_LIST_MAX_DEPTH}` };
      }
      if (def.of) {
        for (let i = 0; i < value.length; i++) {
          const item = value[i];
          const ok =
            def.of === "person" ? isIdentity(item) :
            def.of === "ref" ? isEntityId(item) :
            def.of === "number" ? isNum(item) :
            def.of === "string" ? typeof item === "string" :
            false;
          if (!ok) {
            return { ok: false, code: "shape", reason: `list[${i}] must be ${def.of}, got ${JSON.stringify(item)}` };
          }
        }
      }
      let bytes;
      try { bytes = utf8Len(jcs(value)); } catch {
        return { ok: false, code: "shape", reason: "list value is not I-JSON serializable" };
      }
      if (bytes > VAR_COMPLEX_MAX_BYTES) {
        return { ok: false, code: "too-big", reason: `list value is ${bytes} bytes (max ${VAR_COMPLEX_MAX_BYTES})` };
      }
      return { ok: true, value };
    }
    case "json": {
      let bytes;
      try { bytes = utf8Len(jcs(value)); } catch {
        return { ok: false, code: "shape", reason: "json value is not I-JSON serializable" };
      }
      const cap = Number.isInteger(def.maxLen) ? def.maxLen : VAR_COMPLEX_MAX_BYTES;
      if (bytes > cap) {
        return { ok: false, code: "too-big", reason: `json value is ${bytes} bytes (max ${cap})` };
      }
      return { ok: true, value };
    }
    default:
      return { ok: false, code: "shape", reason: `unknown variable type '${t}'` };
  }
}

/** Canonical schema signature hashing `{ type, keep, per, seenBy }` for cold-file invalidation. */
export function varSchemaSig(def) {
  return schemaSigOf({
    type: def?.type ?? "number",
    keep: def?.keep ?? "live",
    per: def?.per ?? "world",
    seenBy: def?.seenBy ?? "everyone",
  });
}

/** Play store address for `var:<k>` on `entityId`.
 *  Uses explicit `saveKey` (surviving delete + recreate) when configured on a `thing` with
 *  `keep: "world", per: "person"`; otherwise defaults to `<entityId>/var:<k>.value` so
 *  duplicated copies stay completely independent. */
export function varSaveAddress(entityId, key, def) {
  const k = canonicalVarKey(key) ?? key;
  if (def && typeof def.saveKey === "string" && SLUG_KEY_RE.test(def.saveKey) && entityId !== "@world" && def.keep === "world" && def.per === "person") {
    return `@world/var:${def.saveKey}.saved`;
  }
  return `${entityId}/var:${k}.value`;
}

/** Build an `expectedSig(address) => string | null` lookup function from folded world state `st`
 *  for `PlayValues.loadActor()` / `PlayValues.loadWorld()` schemaSig validation on cold load. */
export function expectedVarSigForState(st) {
  const saveKeySigs = new Map();
  if (st?.entities) {
    for (const [eid, ent] of Object.entries(st.entities)) {
      if (eid === "@world" || !ent?.c) continue;
      for (const [comp, def] of Object.entries(ent.c)) {
        if (!comp.startsWith("var:") || !def || typeof def !== "object") continue;
        if (typeof def.saveKey === "string" && def.keep === "world" && def.per === "person") {
          saveKeySigs.set(`@world/var:${def.saveKey}.saved`, varSchemaSig(def));
        }
      }
    }
  }
  return (address) => {
    if (saveKeySigs.has(address)) return saveKeySigs.get(address);
    const parsed = parsePlayAddress(address);
    if (!parsed || parsed.base !== "var") return null;
    const def = st?.entities?.[parsed.id]?.c?.[parsed.comp];
    if (!def || typeof def !== "object") return null;
    return varSchemaSig(def);
  };
}

/** Projection for `"see"` viewers (`perceive.js`): strips `start` unless `seenBy === "everyone" || keep === "local"`. */
export function varSeen(def) {
  if (!def || typeof def !== "object" || Array.isArray(def)) return def;
  const seenBy = def.seenBy ?? "everyone";
  const keep = def.keep ?? "live";
  if (seenBy === "everyone" || keep === "local") return def;
  if (!("start" in def)) return def;
  const { start: _s, ...rest } = def;
  return rest;
}

/** Check whether `actor` (with `role`) may write `var:<k>` defined by `def` on `entityId`.
 *  Supports `"rules"`, `"holder"`, `"occupant"`, `"occupant:<socket>"`, `"wearer"`,
 *  `roleOrTag` (`"basic"`, role id, `"tag:<slug>"`, `{ permission }`, `{ roles }`),
 *  and `owner`/`canEditThing` seeding `seenBy: "nobody"`. */
export function canWriteVar(st, entityId, def, actor, role, opts = {}) {
  if (!def || typeof def !== "object" || !actor) return false;
  if (opts.fromRule === true) return true;

  const seenBy = def.seenBy ?? "everyone";
  // Owner on @world or canEditThing on a thing may seed `seenBy: "nobody"` vars via `var`
  if (seenBy === "nobody") {
    if (entityId === "@world" && role === "owner") return true;
    if (entityId !== "@world" && (role === "owner" || opts.canEdit === true)) return true;
  }

  const changedBy = def.changedBy ?? (def.keep === "local" ? "basic" : "rules");
  if (changedBy === "rules") return false;

  if (changedBy === "holder") {
    const holds = opts.holds ?? {};
    if (holds[entityId]?.by === actor) return true;
    const root = entityId !== "@world" ? objectIn(st, entityId) : entityId;
    return root !== entityId && holds[root]?.by === actor;
  }

  if (changedBy === "occupant" || (typeof changedBy === "string" && changedBy.startsWith("occupant:"))) {
    const occ = opts.occupants?.[actor];
    if (!occ || typeof occ.to !== "string") return false;
    const sockC = st?.entities?.[occ.to]?.c;
    if (!sockC || !sockC.socket) return false;
    const host = sockC.parent?.to;
    const targetMatch = occ.to === entityId || host === entityId || (host && objectIn(st, host) === entityId);
    if (!targetMatch) return false;
    if (changedBy === "occupant") return true;
    const wantSocket = changedBy.slice("occupant:".length);
    return sockC.socket.name === wantSocket;
  }

  if (changedBy === "wearer") {
    const wearers = opts.wearers ?? {};
    const holds = opts.holds ?? {};
    const root = entityId !== "@world" ? objectIn(st, entityId) : entityId;
    if (wearers[entityId] === actor || (root !== entityId && wearers[root] === actor)) return true;
    if (holds[entityId]?.by === actor && holds[entityId]?.worn === true) return true;
    if (root !== entityId && holds[root]?.by === actor && holds[root]?.worn === true) return true;
    return false;
  }

  if (typeof changedBy === "string" && changedBy.startsWith("tag:")) {
    const tag = changedBy.slice(4);
    if (tag.startsWith("team:")) {
      const wantTeam = tag.slice(5);
      return opts.team != null && opts.team === wantTeam;
    }
    const tags = opts.tags;
    if (!tags) return false;
    return tags instanceof Set ? tags.has(tag) : Array.isArray(tags) && tags.includes(tag);
  }

  const wc = st?.entities?.["@world"]?.c ?? {};
  if (typeof changedBy === "string") {
    if (role === "owner") return true;
    const req = R.roleDef(wc, changedBy)?.rank;
    const have = R.rankOfRole(wc, role);
    if (req === undefined) return false;
    return have >= req;
  }

  if (changedBy && typeof changedBy === "object") {
    if (role === "owner") return true;
    if (typeof changedBy.permission === "string") {
      return opts.eff?.can?.[changedBy.permission] === true;
    }
    if (Array.isArray(changedBy.roles)) {
      return typeof role === "string" && changedBy.roles.includes(role);
    }
  }

  return false;
}
