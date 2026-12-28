// shared/vars.js — var:<name> variable definitions, validation, resolution, and formatting.
// Defaults are computed on read and never materialized into stored definitions.
import { quoted } from "./text.js";
import { isEntityId, isIdentity, utf8Len } from "./protocol/fold.js";
import * as R from "./protocol/roles.js";
import { objectIn } from "./protocol/objects.js";
import { MAX_TEXT_CHARS, MAX_LIST_ITEMS, MAX_ENTRY_BYTES } from "./play.js";

export const VAR_KEY_RE = /^[a-z][a-z0-9-]{0,31}$/;
export const MAX_VARS_PER_ENTITY = 64;
export const MAX_CHOICE_OPTIONS = 32;
export const MAX_CHOICE_OPTION_CHARS = 64;
const VAR_STASH_TTL_MS = 24 * 60 * 60 * 1000;
const VAR_STASH_MAX = 256;

/** Compute effective defaults on read without mutating the stored definition. */
export function readVarDef(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const type = raw.type;
  return {
    type,
    of: type === "list" ? raw.of : null,
    keep: raw.keep ?? "live",
    per: raw.per ?? "world",
    seenBy: raw.seenBy ?? "everyone",
    changedBy: raw.changedBy ?? "rules",
    start: raw.start !== undefined ? raw.start : defaultStartOf(type, raw.options),
    ...(raw.min !== undefined ? { min: raw.min } : {}),
    ...(raw.max !== undefined ? { max: raw.max } : {}),
    ...(raw.options !== undefined ? { options: raw.options } : {}),
    ...(raw.maxLen !== undefined ? { maxLen: raw.maxLen } : {}),
    ...(raw.maxItems !== undefined ? { maxItems: raw.maxItems } : {}),
  };
}

export function defaultStartOf(type, options) {
  switch (type) {
    case "number":
    case "int": return 0;
    case "bool": return false;
    case "text": return "";
    case "choice": return Array.isArray(options) && options.length > 0 ? options[0] : "";
    case "person":
    case "ref": return null;
    case "list": return [];
    default: return null;
  }
}

/** What kind of value `v` is, for a reason (never leaks the value itself). */
export const kindWord = (v) => (v == null ? "nothing" : typeof v === "string" ? "words" : typeof v === "number" ? (Number.isFinite(v) && !Number.isInteger(v) ? "a number that isn't whole" : "a number") : typeof v === "boolean" ? "true or false" : Array.isArray(v) ? "a list" : "a record");
const limitsWord = (def) => (def.min !== undefined && def.max !== undefined ? `${def.min} to ${def.max}` : def.min !== undefined ? `at least ${def.min}` : `at most ${def.max}`);

/** Validate a single scalar value against a var type and its constraints. Returns null if valid, or { code, reason, fix }. */
export function checkVarScalar(type, val, def, st, { carry = false } = {}) {
  switch (type) {
    case "number":
      if (typeof val !== "number" || !Number.isFinite(val))
        return { code: "shape", reason: `expected a finite number, got ${kindWord(val)}`, fix: "pass a finite number" };
      if (def.min !== undefined && val < def.min)
        return { code: "bounds", reason: `the number is outside its limits (${limitsWord(def)})`, fix: `use a number ≥ ${def.min}` };
      if (def.max !== undefined && val > def.max)
        return { code: "bounds", reason: `the number is outside its limits (${limitsWord(def)})`, fix: `use a number ≤ ${def.max}` };
      return null;
    case "int":
      if (typeof val !== "number" || !Number.isSafeInteger(val))
        return { code: "shape", reason: `expected a safe integer, got ${kindWord(val)}`, fix: "pass a whole number within ±(2^53−1)" };
      if (def.min !== undefined && val < def.min)
        return { code: "bounds", reason: `the number is outside its limits (${limitsWord(def)})`, fix: `use an integer ≥ ${Math.ceil(def.min)}` };
      if (def.max !== undefined && val > def.max)
        return { code: "bounds", reason: `the number is outside its limits (${limitsWord(def)})`, fix: `use an integer ≤ ${Math.floor(def.max)}` };
      return null;
    case "bool":
      return typeof val === "boolean" ? null : { code: "shape", reason: `expected true or false, got ${kindWord(val)}`, fix: "pass true or false" };
    case "text": {
      if (typeof val !== "string")
        return { code: "shape", reason: `expected a string, got ${kindWord(val)}`, fix: "pass a string" };
      const cap = def.type === "text" && def.maxLen !== undefined ? def.maxLen : MAX_TEXT_CHARS;
      if (val.length > cap)
        return { code: "bounds", reason: `the text is longer than ${cap} characters`, fix: `shorten the text to at most ${cap} characters` };
      if (utf8Len(val) > MAX_ENTRY_BYTES)
        return { code: "bounds", reason: `the text is larger than ${MAX_ENTRY_BYTES} UTF-8 bytes`, fix: `shorten the text to fit under ${MAX_ENTRY_BYTES} bytes` };
      return null;
    }
    case "choice":
      return typeof val === "string" && Array.isArray(def.options) && def.options.includes(val)
        ? null
        : { code: "shape", reason: `expected one of ${JSON.stringify(def.options ?? [])}, got ${typeof val === "string" ? "other words" : kindWord(val)}`, fix: `choose one of: ${(def.options ?? []).join(", ")}` };
    case "person":
      return val === null || (typeof val === "string" && isIdentity(val))
        ? null
        : { code: "shape", reason: `expected a person identity (u-…) or null, got ${kindWord(val)}`, fix: "pass a person identity or null" };
    case "ref":
      if (val === null) return null;
      if (typeof val !== "string" || !isEntityId(val) || val === "@world")
        return { code: "shape", reason: `expected a thing id or null, got ${kindWord(val)}`, fix: "pass a thing id or null" };
      if (!carry && st && !st.entities?.[val])
        return { code: "not-found", reason: "the thing it names isn't here", fix: "pass the id of a thing that exists here, or null" };
      return null;
    default:
      return { code: "shape", reason: `unsupported variable type '${type}'`, fix: "check component schema for var" };
  }
}

/** Validate a runtime or start value against a var definition. Returns null if valid, or { code, reason, fix }. */
export function validateVarValue(def, val, st, opts = {}) {
  if (def.type === "list") {
    if (!Array.isArray(val))
      return { code: "shape", reason: `expected a list of ${def.of}, got ${kindWord(val)}`, fix: `pass an array of ${def.of} values` };
    const cap = def.maxItems !== undefined ? def.maxItems : MAX_LIST_ITEMS;
    if (val.length > cap)
      return { code: "bounds", reason: `the list has more than ${cap} items`, fix: `keep the list to at most ${cap} items` };
    for (let i = 0; i < val.length; i++) {
      const bad = checkVarScalar(def.of, val[i], def, st, opts);
      if (bad) return { ...bad, reason: `an item in the list: ${bad.reason}` };
    }
    if (utf8Len(JSON.stringify(val)) > MAX_ENTRY_BYTES)
      return { code: "bounds", reason: `the list is larger than ${MAX_ENTRY_BYTES} UTF-8 bytes`, fix: `keep the list under ${MAX_ENTRY_BYTES} bytes` };
    return null;
  }
  return checkVarScalar(def.type, val, def, st, opts);
}

/** Author-time cross-field validation of a `var:<k>` component definition (field types/enums/ranges are checked by component-spec). */
export function checkVarDef(st, id, comp, v, { carry = false } = {}) {
  const at = `${id}.${comp}`;
  const key = comp.slice(4);
  if (!VAR_KEY_RE.test(key))
    return { code: "shape", reason: `${at}: variable name '${key}' must start with a–z and use a–z, 0–9, or - (at most 32 chars)`, fix: "e.g. var:score or var:is-open" };

  if (!carry) {
    const existing = Object.keys(st.entities?.[id]?.c ?? {}).filter((k) => k.startsWith("var:"));
    if (existing.length > MAX_VARS_PER_ENTITY)
      return { code: "bounds", reason: `${id} holds more than ${MAX_VARS_PER_ENTITY} variables (cap ${MAX_VARS_PER_ENTITY})`, fix: "remove an unused var:<name> first" };
  }

  if (v.type === "list") {
    if (v.of === undefined) return { code: "shape", reason: `${at}.of is required when type is 'list'`, fix: "set of to the item type" };
  } else if (v.of !== undefined) {
    return { code: "shape", reason: `${at}.of only applies when type is 'list'`, fix: "remove 'of'" };
  }

  const wc = st.entities?.["@world"]?.c ?? {};
  const roleIds = () => R.rolesOf(wc).map((r) => r.id);

  if (v.seenBy !== undefined && !["everyone", "self", "nobody"].includes(v.seenBy) && !carry && !R.roleDef(wc, v.seenBy))
    return { code: "shape", reason: `${at}.seenBy ${JSON.stringify(v.seenBy)} is not supported or not a role here`, fix: `use everyone, self, nobody, or a role (${roleIds().join(", ")})` };

  const effPer = v.per ?? "world";
  const effSeenBy = v.seenBy ?? "everyone";
  if (effSeenBy === "self" && effPer !== "person")
    return { code: "conflict", reason: `${at}: seenBy 'self' requires per: 'person'`, fix: "set per: 'person', or change seenBy" };
  if (effSeenBy === "nobody" && v.start !== undefined)
    return { code: "conflict", reason: `${at}: seenBy 'nobody' cannot have a public start value in the world log`, fix: "remove start, or change seenBy" };

  if (v.changedBy !== undefined && v.changedBy !== "rules" && !carry && !R.roleDef(wc, v.changedBy))
    return { code: "shape", reason: `${at}.changedBy ${JSON.stringify(v.changedBy)} is not supported or not a role here`, fix: `use rules or a role (${roleIds().join(", ")})` };

  const scalarType = v.type === "list" ? v.of : v.type;

  if (v.min !== undefined || v.max !== undefined) {
    if (scalarType !== "number" && scalarType !== "int")
      return { code: "shape", reason: `${at}: min/max only apply to number or int variables`, fix: "remove min and max" };
    if (v.min !== undefined && v.max !== undefined && v.min > v.max)
      return { code: "bounds", reason: `${at}.min (${v.min}) cannot exceed max (${v.max})`, fix: "set min ≤ max" };
    if (scalarType === "int" && v.min !== undefined && v.max !== undefined && Math.ceil(v.min) > Math.floor(v.max))
      return { code: "bounds", reason: `${at}: no integer fits between min (${v.min}) and max (${v.max})`, fix: "widen min..max to contain at least one integer" };
  }

  if (scalarType === "choice") {
    if (!Array.isArray(v.options) || v.options.length < 1 || v.options.length > MAX_CHOICE_OPTIONS)
      return { code: "shape", reason: `${at}.options must be an array of 1–${MAX_CHOICE_OPTIONS} unique non-empty strings`, fix: "e.g. options: ['a', 'b']" };
    const seen = new Set();
    for (const opt of v.options) {
      if (typeof opt !== "string" || opt.length === 0 || opt.length > MAX_CHOICE_OPTION_CHARS)
        return { code: "shape", reason: `${at}.options entries must be non-empty strings of at most ${MAX_CHOICE_OPTION_CHARS} characters`, fix: "use short non-empty option strings" };
      if (seen.has(opt))
        return { code: "shape", reason: `${at}.options contains duplicate '${opt}'`, fix: "make every option unique" };
      seen.add(opt);
    }
  } else if (v.options !== undefined) {
    return { code: "shape", reason: `${at}.options only applies to choice variables`, fix: "remove options" };
  }

  if (v.maxLen !== undefined && v.type !== "text")
    return { code: "shape", reason: `${at}.maxLen only applies to text variables (lists use maxItems)`, fix: v.type === "list" ? "use maxItems instead of maxLen" : "remove maxLen" };
  if (v.maxItems !== undefined && v.type !== "list")
    return { code: "shape", reason: `${at}.maxItems only applies to list variables`, fix: "remove maxItems" };

  if (v.start !== undefined) {
    const badStart = validateVarValue(v, v.start, st, { carry });
    if (badStart) return { code: badStart.code, reason: `${at}.start: ${badStart.reason}`, fix: badStart.fix };
  }
  return null;
}

/** Resolve `var:<name>` starting at `id`, then its object-root, then `@world`. */
export function resolveVar(st, id, name) {
  const comp = `var:${name}`;
  const check = (ownerId) => {
    const raw = st?.entities?.[ownerId]?.c?.[comp];
    return raw && typeof raw === "object" && !Array.isArray(raw) ? { ownerId, comp, def: raw, resolved: readVarDef(raw) } : null;
  };
  const direct = check(id);
  if (direct) return direct;
  if (id !== "@world") {
    const root = objectIn(st, id);
    if (root && root !== id) { const onRoot = check(root); if (onRoot) return onRoot; }
    const onWorld = check("@world");
    if (onWorld) return onWorld;
  }
  return null;
}

/** List all var names in scope from `id` (for didYouMean suggestions). */
export function varsInScope(st, id) {
  const names = new Set();
  const add = (ownerId) => { for (const k of Object.keys(st.entities?.[ownerId]?.c ?? {})) if (k.startsWith("var:")) names.add(k.slice(4)); };
  add(id);
  if (id !== "@world") { const root = objectIn(st, id); if (root && root !== id) add(root); add("@world"); }
  return [...names];
}

const varSig = (def) => (def ? `${def.type}|${def.of ?? ""}|${def.keep}|${def.per}|${def.seenBy}` : "");

/** Reconcile play store values when entities or var:<k> definitions are edited or deleted.
 *  - Deleted entity / var / incompatible def change → clear & stash (24h TTL, tagged with signature); also prune deleted ids from live ref / list<ref> values.
 *  - Undo / redo (`isUndo: true`) → restore stashed entries whose (type, of, keep, per, seenBy) signature matches the restored definition. */
export function onVarDefChange(w, stBefore, stAfter, ops, { isUndo = false } = {}) {
  if (!w?.play || !Array.isArray(ops) || !ops.length) return;
  const now = typeof w.now === "function" ? w.now() : Date.now();
  const stash = (w.__varStash ??= new Map());
  let dirtyWorld = false;
  const dirtyActors = new Set();
  const markDirty = (keep, actor) => { if (keep === "world") { if (actor) dirtyActors.add(actor); else dirtyWorld = true; } };
  const sigBeforeFor = (addr) => {
    const slash = addr.indexOf("/");
    if (slash <= 0) return "";
    return varSig(readVarDef(stBefore?.entities?.[addr.slice(0, slash)]?.c?.[addr.slice(slash + 1)]));
  };
  const stashEntry = (entry, sig = sigBeforeFor(entry.addr)) => {
    if (!sig) return;
    if (stash.size >= VAR_STASH_MAX && !stash.has(entry.addr)) {
      for (const [k, rec] of stash) if (now - rec.at > VAR_STASH_TTL_MS) stash.delete(k);
      if (stash.size >= VAR_STASH_MAX) stash.delete(stash.keys().next().value);
    }
    let rec = stash.get(entry.addr);
    if (!rec) { rec = { at: now, entries: new Map() }; stash.set(entry.addr, rec); }
    rec.at = now;
    rec.entries.set(`${sig}\0${entry.actor ?? ""}`, { sig, actor: entry.actor, keep: entry.keep, seenBy: entry.seenBy, value: entry.value, by: entry.by, ts: entry.ts });
  };
  const noteRemoved = (removed) => { for (const e of removed) { stashEntry(e); markDirty(e.keep, e.actor); } };
  const tryRestore = (addr, nextDef) => {
    if (!isUndo) return;
    const rec = stash.get(addr);
    if (!rec || !nextDef) return;
    if (now - rec.at > VAR_STASH_TTL_MS) { stash.delete(addr); return; }
    const wantSig = varSig(nextDef);
    for (const [slot, entry] of [...rec.entries]) {
      if (entry.sig !== wantSig || (nextDef.per === "person") !== (entry.actor !== null)) continue;
      if (w.play.get(addr, entry.actor)) { rec.entries.delete(slot); continue; }
      if (validateVarValue(nextDef, entry.value, stAfter) !== null) continue;
      const keep = entry.keep === "live" && nextDef.keep === "world" ? "live" : nextDef.keep;
      w.play.set(addr, entry.value, { actor: entry.actor, keep, seenBy: nextDef.seenBy, by: entry.by, ts: entry.ts });
      markDirty(keep, entry.actor);
      rec.entries.delete(slot);
    }
    if (rec.entries.size === 0) stash.delete(addr);
  };

  // First, collect deleted entity ids and prune them from live ref / list<ref> values before any set-op re-validation runs.
  const deletedIds = new Set();
  for (const op of ops) if (op.op === "delete" && op.comp === undefined) deletedIds.add(op.id);
  if (deletedIds.size) {
    for (const [entId, ent] of Object.entries(stAfter?.entities ?? {})) {
      for (const [comp, raw] of Object.entries(ent?.c ?? {})) {
        if (!comp.startsWith("var:")) continue;
        const def = readVarDef(raw);
        if (!def || (def.type !== "ref" && !(def.type === "list" && def.of === "ref"))) continue;
        const addr = `${entId}/${comp}`;
        for (const entry of w.play.entriesFor(addr)) {
          if (def.type === "ref" && typeof entry.value === "string" && deletedIds.has(entry.value)) {
            w.play.set(addr, null, { actor: entry.actor, keep: entry.keep, seenBy: entry.seenBy, by: entry.by, ts: now });
            markDirty(entry.keep, entry.actor);
          } else if (def.type === "list" && Array.isArray(entry.value) && entry.value.some((x) => deletedIds.has(x))) {
            const nextList = entry.value.filter((x) => !deletedIds.has(x));
            w.play.set(addr, nextList, { actor: entry.actor, keep: entry.keep, seenBy: entry.seenBy, by: entry.by, ts: now });
            markDirty(entry.keep, entry.actor);
          }
        }
      }
    }
  }

  for (const op of ops) {
    if (op.op === "delete" && op.comp === undefined) {
      noteRemoved(w.play.clearEntity(op.id));
    } else if (op.op === "delete" && typeof op.comp === "string" && op.comp.startsWith("var:")) {
      noteRemoved(w.play.clearAddr(`${op.id}/${op.comp}`));
    } else if (op.op === "create") {
      const comps = stAfter?.entities?.[op.id]?.c;
      if (comps) for (const [comp, raw] of Object.entries(comps)) if (comp.startsWith("var:")) tryRestore(`${op.id}/${comp}`, readVarDef(raw));
    } else if (op.op === "set" && typeof op.comp === "string" && op.comp.startsWith("var:")) {
      const addr = `${op.id}/${op.comp}`;
      const prev = readVarDef(stBefore?.entities?.[op.id]?.c?.[op.comp]);
      const next = readVarDef(stAfter?.entities?.[op.id]?.c?.[op.comp]);
      if (!next) continue;
      if (!prev) { tryRestore(addr, next); continue; }
      if (varSig(prev) !== varSig(next)) {
        noteRemoved(w.play.clearAddr(addr));
        tryRestore(addr, next);
      } else {
        const prevSig = varSig(prev);
        for (const entry of w.play.entriesFor(addr)) {
          if (validateVarValue(next, entry.value, stAfter) !== null) {
            w.play.del(addr, entry.actor);
            stashEntry(entry, prevSig);
            markDirty(entry.keep, entry.actor);
          }
        }
        tryRestore(addr, next);
      }
    }
  }

  if (dirtyWorld) w.playValues?.markDirty?.("world", null);
  for (const a of dirtyActors) w.playValues?.markDirty?.("world", a);
}

/** A variable's value as an AI is told it: text and choice options are quoted («…»); person uses display name when known. */
export function saidValue(def, v, nameOf = null) {
  if ((def?.type === "text" || def?.type === "choice") && typeof v === "string") return quoted(v);
  if (def?.type === "person" && typeof v === "string") {
    const n = typeof nameOf === "function" ? nameOf(v) : null;
    return n ? quoted(n) : JSON.stringify(v);
  }
  if (def?.type === "list" && Array.isArray(v))
    return `[${v.slice(0, 12).map((x) => saidValue({ type: def.of }, x, nameOf)).join(", ")}${v.length > 12 ? `, and ${v.length - 12} more` : ""}]`;
  return JSON.stringify(v);
}

const SIGN_VAR_RE = /\{\{([a-z][a-z0-9-]{0,31})\}\}/g;

/** Format a plain value for a live sign (`{{name}}`). */
export function signValue(def, v, nameOf = null) {
  if (v === null || v === undefined) return "";
  if (def?.type === "person" && typeof v === "string") return (typeof nameOf === "function" && nameOf(v)) || v;
  if (def?.type === "list" && Array.isArray(v)) return v.map((x) => signValue({ type: def.of }, x, nameOf)).join(", ");
  return String(v);
}

/** Resolve `{{name}}` placeholders in a sign's text against live play values (shared by browser signs and AI look). */
export function resolveSignVars(st, entityId, text, getPlayVal, myActor = null, nameOf = null) {
  if (typeof text !== "string" || !text.includes("{{") || !st) return text;
  return text.replace(SIGN_VAR_RE, (whole, name) => {
    const found = resolveVar(st, entityId, name);
    if (!found || found.resolved.seenBy === "nobody") return whole;
    const pv = getPlayVal(`${found.ownerId}/${found.comp}`, found.resolved.per === "person" ? myActor : null);
    if (pv === undefined && found.def.start === undefined && found.resolved.seenBy !== "everyone" && found.resolved.seenBy !== "self") return whole;
    return signValue(found.resolved, pv !== undefined ? pv : found.resolved.start, nameOf);
  });
}
