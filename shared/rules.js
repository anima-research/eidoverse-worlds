// shared/rules.js — rule:<k> and timer:<k> validation, single read/write auth helper,
// world_debug ring buffer, TimerEngine (One Clock, Law 4), and budgeted never-throw BFS RuleEngine.
// Pure JS: zero Node/DOM dependencies.

import { isEntityId, isIdentity, utf8Len } from "./protocol/fold.js";
import * as R from "./protocol/roles.js";
import { COMPONENTS, baseOf } from "./protocol/component-spec.js";
import { creatorOf, effective, madeBy, roleOf } from "./protocol/authority/rights.js";
import { inboxPush } from "./protocol/authority/body-consent.js";
import { MAX_TEXT_BYTES } from "./play.js";
import { VAR_NUM_LIMIT, readVarDef, defaultStartOf, validateVarValue, resolveVar } from "./vars.js";
import {
  getPersonTags, setPersonTag, removePersonTag, clearPersonTags, getTagSetter,
  matchesWho, isValidTag, isValidTagPattern,
} from "./tags.js";
import {
  MIN_TIMER_SECONDS, MIN_REPEAT_SECONDS, MAX_TIMER_SECONDS,
  createClock, startClock, stopClock, resetClock,
  clockElapsed, clockRemaining, clockProgress, advanceClock,
} from "./play-clock.js";
import {
  ExprError, identToSlug, lexicalRootOf, parseExpr, validateExpr, evalExpr,
} from "./expr.js";
import { readLeverValue } from "./lever.js";
import { instrumentConfig, snapNoteToScale, DEFAULT_PLAY_NOTE } from "./instrument.js";
import { recordScore } from "./leaderboard.js";

export const SLUG_KEY_RE = /^[a-z][a-z0-9-]{0,31}$/;
export const MAX_RULES_PER_ENTITY = 64;
export const MAX_TIMERS_PER_ENTITY = 32;
export const MAX_WHEN_CLAUSES = 8;
export const MAX_INPUTS = 8;
export const MAX_DO_ACTIONS = 16;
export const MAX_CASCADE_DEPTH = 8;
export const MAX_RULE_EVALS = 256;
export const MAX_RULE_FIRINGS = MAX_RULE_EVALS;
export const MAX_WORLD_DEBUG = 64;
export const MAX_TELLS_PER_SEC = 5;

export const RESERVED_EVENTS = new Set([
  "use", "enter", "leave", "first-enter", "last-leave", "done", "changed",
  "sit", "stand", "grab", "drop", "punt", "throw", "join", "gone", "wake",
  "state", "left", "arrived", "after", "ui",
]);

const ALLOWED_RULE_KEYS = new Set(["order", "when", "inputs", "if", "do", "else", "enabled"]);
const ALLOWED_WHEN_KEYS = new Set(["on", "from", "action", "key", "var", "who", "hint"]);
const ALLOWED_TIMER_KEYS = new Set(["seconds", "repeat", "auto"]);
const ALLOWED_INPUT_KEYS = new Set(["of", "field"]);

/** Strict single-spelling action schema: allowed keys per `do` op. */
const ACTION_ALLOWED_KEYS = Object.freeze({
  set: new Set(["do", "id", "var", "field", "to", "toExpr", "for", "forExpr"]),
  add: new Set(["do", "id", "var", "by", "byExpr", "for", "forExpr"]),
  toggle: new Set(["do", "id", "var", "field", "for", "forExpr"]),
  emit: new Set(["do", "id", "event", "data", "dataExpr"]),
  start: new Set(["do", "id", "timer"]),
  restart: new Set(["do", "id", "timer"]),
  stop: new Set(["do", "id", "timer", "timeline"]),
  play: new Set(["do", "id", "timeline", "note", "noteExpr", "velocity", "velocityExpr"]),
  pause: new Set(["do", "id", "timeline"]),
  seek: new Set(["do", "id", "timeline", "at", "atExpr"]),
  go: new Set(["do", "id", "to", "toExpr"]),
  tag: new Set(["do", "tag", "tagExpr", "for", "forExpr"]),
  untag: new Set(["do", "tag", "tagExpr", "for", "forExpr"]),
  "clear-tags": new Set(["do", "for", "forExpr"]),
  tell: new Set(["do", "text", "textExpr", "for", "forExpr"]),
  score: new Set(["do", "board", "value", "valueExpr", "for", "forExpr"]),
  list: new Set(["do", "id", "var", "op", "value", "valueExpr", "index", "indexExpr", "for", "forExpr"]),
});

const ALLOWED_DO_OPS = new Set(Object.keys(ACTION_ALLOWED_KEYS));

const EXPR_PAIR_FIELDS = [
  ["to", "toExpr"],
  ["by", "byExpr"],
  ["text", "textExpr"],
  ["data", "dataExpr"],
  ["for", "forExpr"],
  ["tag", "tagExpr"],
  ["at", "atExpr"],
  ["note", "noteExpr"],
  ["velocity", "velocityExpr"],
  ["value", "valueExpr"],
  ["index", "indexExpr"],
];

/** Components whose play fields are managed by dedicated actions/engines and cannot be written via raw `set field`. */
const FORBIDDEN_PLAY_FIELD_BASES = new Set(["var", "timer", "tags", "state-machine", "timeline", "trigger"]);

// ── Play-field validation helper ─────────────────────────────────────────────

/** Parse & validate a play field path (e.g. `"disabled"`, `"text.text"`, `"light.intensity"`).
 *  Returns `{ ok: true, base, comp, prop, type }` or `{ ok: false, code, reason, fix }`. */
export function checkPlayFieldSpec(field, { requireBool = false } = {}) {
  if (typeof field !== "string" || !field) {
    return { ok: false, code: "shape", reason: "field must be a non-empty string", fix: "e.g. 'text.text' or 'disabled'" };
  }
  if (field === "disabled") {
    return { ok: true, base: "disabled", comp: "disabled", prop: null, type: "bool" };
  }
  const dot = field.indexOf(".");
  if (dot <= 0 || dot === field.length - 1) {
    return { ok: false, code: "shape", reason: `invalid play field '${field}'`, fix: "use '<component>.<field>' (e.g. 'text.text') or 'disabled'" };
  }
  const comp = field.slice(0, dot);
  const prop = field.slice(dot + 1);
  if (prop.includes(".")) {
    return { ok: false, code: "shape", reason: `nested play field '${field}' is not supported`, fix: "use a direct play field like 'text.text' or 'openable.open'" };
  }
  const base = baseOf(comp);
  if (FORBIDDEN_PLAY_FIELD_BASES.has(base)) {
    return { ok: false, code: "shape", reason: `'${field}' cannot be written via set field`, fix: "use var/timer/tag actions instead" };
  }
  const spec = COMPONENTS[base];
  if (!spec) {
    return { ok: false, code: "shape", reason: `unknown component '${base}' in field '${field}'`, fix: "name an existing component with play fields" };
  }
  if (!Array.isArray(spec.play) || !spec.play.includes(prop)) {
    return { ok: false, code: "shape", reason: `'${field}' is not a writable play field`, fix: Array.isArray(spec.play) ? `writable play fields on ${base}: ${spec.play.join(", ")}` : `${base} has no writable play fields` };
  }
  const type = spec.fields?.[prop] ?? "any";
  if (requireBool && type !== "bool") {
    return { ok: false, code: "shape", reason: `toggle field '${field}' requires a boolean play field (got '${type}')`, fix: "use 'set' for non-boolean fields" };
  }
  return { ok: true, base, comp, prop, type };
}

const LOCAL_ASSET_REF_RE = /^(sha256:[0-9a-f]{64}(\.[a-z0-9]{1,8})?|(eido|eidoverse)\/[a-zA-Z0-9/_.-]+|camera:[a-zA-Z0-9_-]+)$/;

/** Validate a runtime value against a play field spec (type, ranges, enums, and Law-1 no-external-URL on *.src).
 *  Returns null if valid, or error string. */
function validatePlayFieldValue(spec, val) {
  const { comp: compKey, prop, base, type } = spec;
  switch (type) {
    case "bool":
      if (typeof val !== "boolean") return `expected boolean for '${compKey}.${prop ?? ""}'`;
      break;
    case "string":
      if (typeof val !== "string") return `expected string for '${compKey}.${prop}'`;
      if (utf8Len(val) > MAX_TEXT_BYTES) return `string exceeds ${MAX_TEXT_BYTES} UTF-8 bytes`;
      if ((prop === "src" || prop === "source") && val !== "" && !LOCAL_ASSET_REF_RE.test(val)) {
        return `play write to '${compKey}.${prop}' only allows local/CAS asset refs (no external URLs)`;
      }
      break;
    case "number":
      if (typeof val !== "number" || !Number.isFinite(val)) return `expected finite number for '${compKey}.${prop}'`;
      break;
    case "int":
      if (typeof val !== "number" || !Number.isInteger(val)) return `expected integer for '${compKey}.${prop}'`;
      break;
  }
  const compSpec = COMPONENTS[base];
  const range = prop ? compSpec?.ranges?.[prop] : null;
  if (range && typeof val === "number") {
    if (range.min !== undefined && val < range.min) return `'${compKey}.${prop}' (${val}) is below min (${range.min})`;
    if (range.gt !== undefined && val <= range.gt) return `'${compKey}.${prop}' (${val}) must be > ${range.gt}`;
    if (range.max !== undefined && val > range.max) return `'${compKey}.${prop}' (${val}) exceeds max (${range.max})`;
  }
  if ((type === "number" || type === "int") && typeof val === "number" && Math.abs(val) > VAR_NUM_LIMIT) {
    return `'${compKey}.${prop}' (${val}) exceeds ±${VAR_NUM_LIMIT}`;
  }
  const en = prop ? compSpec?.enums?.[prop] : null;
  if (Array.isArray(en) && !en.includes(val)) {
    return `'${compKey}.${prop}' must be one of: ${en.join(", ")}`;
  }
  return null;
}

// ── world_debug ring buffer (<= 64 entries) ──────────────────────────────────

export function pushWorldDebug(w, entry) {
  if (!w) return;
  const row = { ts: Math.floor(w.now?.() ?? Date.now()), ...entry };
  const buf = (w.worldDebug ??= []);
  buf.push(row);
  if (buf.length > MAX_WORLD_DEBUG) buf.splice(0, buf.length - MAX_WORLD_DEBUG);
  w.debug?.("rule", row);
}

export function getWorldDebug(w) {
  return Array.isArray(w?.worldDebug) ? w.worldDebug.slice() : [];
}

// ── Single Read / Write Authorization Helper ─────────────────────────────────

export function sameObject(st, a, b) {
  if (!a || !b) return false;
  if (a === b) return true;
  if (a === "@world" || b === "@world") return false;
  return lexicalRootOf(st, a) === lexicalRootOf(st, b);
}

/** Whether `actor` may edit `targetId` under `st` (respects existence, owner, lock, build, editOthers). */
export function canEditThing(w, st, actor, targetId) {
  if (!actor || !st?.entities || typeof targetId !== "string") return false;
  const role = roleOf(st, actor);
  if (targetId === "@world") {
    return R.isOwner(role) || effective(st, actor)?.can?.editWorld === true;
  }
  const ent = st.entities[targetId];
  if (!ent) return false; // nonexistent target (e.g. @person:...) can NEVER be edited
  if (R.isOwner(role)) return true;
  const lock = ent.c?.lock;
  if (lock && typeof lock === "object" && lock.by && lock.by !== actor) return false;
  const eff = effective(st, actor);
  if (!eff?.can?.build) return false;
  const creator = w ? madeBy(w, targetId) : null;
  if (creator && creator !== actor && !eff?.can?.editOthers) return false;
  return true;
}

/** Single read-authorization helper for `var:<varName>` on `targetEntityId`. */
export function canRuleReadVar(w, st, ruleEntityId, author, targetEntityId, varName) {
  const raw = st?.entities?.[targetEntityId]?.c?.[`var:${varName}`];
  const def = readVarDef(raw);
  if (!def) return { ok: true, def: null };
  if (def.seenBy === "everyone") return { ok: true, def };
  if (sameObject(st, ruleEntityId, targetEntityId)) return { ok: true, def };
  if (targetEntityId === "@world" && def.seenBy === "nobody") {
    if (author && R.isOwner(roleOf(st, author))) return { ok: true, def };
    return {
      ok: false,
      code: "rights",
      def,
      reason: `reading @world.var:${varName} (seenBy: 'nobody') requires an owner`,
    };
  }
  if (canEditThing(w, st, author, targetEntityId)) return { ok: true, def };
  return {
    ok: false,
    code: "rights",
    def,
    reason: `rule on ${ruleEntityId} cannot read private var:${varName} on ${targetEntityId} (different object and author cannot edit target)`,
  };
}

/** Single write-authorization helper for host target `targetEntityId`. */
export function canRuleWriteTarget(w, st, ruleEntityId, author, targetEntityId) {
  if (!targetEntityId) return { ok: true };
  if (sameObject(st, ruleEntityId, targetEntityId)) return { ok: true };
  if (canEditThing(w, st, author, targetEntityId)) return { ok: true };
  return {
    ok: false,
    code: "rights",
    reason: `rule on ${ruleEntityId} cannot write target ${targetEntityId} (different object and author cannot edit target)`,
  };
}

/** Single event-authorization helper for listening (`when.from`) or emitting (`do: "emit"`).
 *  Allowed iff same object, author can edit target, or (for emit) receiver's `events.on` admits the event. */
export function canRuleAccessEvent(w, st, ruleEntityId, author, targetEntityId, eventName, { mode = "listen" } = {}) {
  if (!targetEntityId || targetEntityId === "@self" || targetEntityId === ruleEntityId) return { ok: true };
  if (targetEntityId === "@world") {
    if (mode === "listen") {
      if (eventName === "wake" || eventName === "join" || eventName === "gone") return { ok: true };
      if (author && R.isOwner(roleOf(st, author))) return { ok: true };
      return { ok: false, code: "rights", reason: `listening to '${eventName}' on @world requires an owner` };
    }
    if (canEditThing(w, st, author, "@world")) return { ok: true };
    return { ok: false, code: "rights", reason: `emitting '${eventName}' on @world requires editWorld` };
  }
  if (sameObject(st, ruleEntityId, targetEntityId)) return { ok: true };
  if (canEditThing(w, st, author, targetEntityId)) return { ok: true };
  if (mode === "emit") {
    const evComp = st?.entities?.[targetEntityId]?.c?.events;
    if (evComp && Array.isArray(evComp.on) && evComp.on.includes(eventName)) {
      if (evComp.who === undefined || !author) return { ok: true };
      const role = roleOf(st, author);
      const tags = getTrustedTagsFor(w, st, author, targetEntityId);
      if (matchesWho(evComp.who, role, tags)) return { ok: true };
    }
  }
  return {
    ok: false,
    code: "rights",
    reason: `rule on ${ruleEntityId} cannot ${mode} '${eventName}' on ${targetEntityId} (different object and author cannot edit target)`,
  };
}

/** Return only tags on `actorId` whose setter is trusted by `gateEntityId`
 *  (system-set, gate's own creator even if later demoted, or anyone who can edit `gateEntityId`). */
export function getTrustedTagsFor(w, st, actorId, gateEntityId) {
  const tags = getPersonTags(w?.play, actorId);
  if (!tags.length) return tags;
  const gateCreator = w ? madeBy(w, gateEntityId) : null;
  return tags.filter((tag) => {
    const setter = getTagSetter(w?.play, actorId, tag);
    if (!setter) return true;
    if (gateCreator && setter === gateCreator) return true;
    return canEditThing(w, st, setter, gateEntityId);
  });
}

/** Single shared `when` matcher for both `RuleEngine` and `StateMachineEngine`:
 *  1. Cheap `on` + `from` check FIRST (before author lookup).
 *  2. Forward-compat fail-closed: any unknown key in a clause NEVER matches and logs `unknown-when-key`.
 *  3. Enforces listen rights (`canRuleAccessEvent` / `canRuleReadVar`).
 *  4. Enforces `who` via `getTrustedTagsFor`. */
export function matchWhenClause(w, st, entityId, comp, key, getAuthor, when, ev) {
  const clauses = Array.isArray(when) ? when : (when ? [when] : []);
  let author;
  let authorLoaded = false;
  for (const cl of clauses) {
    if (!cl || typeof cl !== "object") continue;
    if (cl.on !== ev.event) continue;

    // Cheap `from` comparison BEFORE author lookup (prevents O(N) log scans on unrelated events!)
    const expectedFrom = cl.from === undefined || cl.from === "@self" ? entityId : cl.from;
    if (ev.from !== expectedFrom) continue;

    // Forward-compat fail-closed: an unknown key in `when` must NEVER match!
    let unknownKey = null;
    for (const k of Object.keys(cl)) {
      if (!ALLOWED_WHEN_KEYS.has(k)) { unknownKey = k; break; }
    }
    if (unknownKey !== null) {
      pushWorldDebug(w, {
        code: "unknown-when-key",
        entity: entityId,
        rule: key,
        reason: `unknown key '${unknownKey}' in when clause — clause skipped (forward-compat fail-closed)`,
      });
      continue;
    }

    if (cl.action !== undefined && ev.data?.action !== cl.action) continue;
    if (cl.key !== undefined && ev.data?.key !== cl.key) continue;
    if (cl.var !== undefined && ev.data?.var !== cl.var && ev.data?.name !== cl.var) continue;

    if (!authorLoaded) {
      author = typeof getAuthor === "function" ? getAuthor() : getAuthor;
      authorLoaded = true;
    }
    if (expectedFrom === "@world" && cl.on === "changed" && typeof cl.var === "string") {
      if (!canRuleReadVar(w, st, entityId, author, "@world", cl.var).ok) continue;
    } else {
      if (!canRuleAccessEvent(w, st, entityId, author, expectedFrom, cl.on, { mode: "listen" }).ok) continue;
    }

    if (cl.who !== undefined) {
      if (!ev.by) continue;
      const role = roleOf(st, ev.by);
      const tags = getTrustedTagsFor(w, st, ev.by, entityId);
      if (!matchesWho(cl.who, role, tags)) continue;
    }
    return { matched: true, author };
  }
  return { matched: false, author };
}

/** Lexical var lookup delegating to `vars.js` `resolveVar` (stopping at socket / plot via `lexicalRootOf`). */
export function resolveLexicalVar(st, entityId, slug) {
  const direct = resolveVar(st, entityId, slug);
  if (!direct) return null;
  // Ensure plot boundary is respected if resolved on an ancestor root
  if (direct.ownerId !== entityId && direct.ownerId !== "@world") {
    if (lexicalRootOf(st, entityId) !== direct.ownerId) {
      const onWorld = st?.entities?.["@world"]?.c?.[`var:${slug}`];
      if (onWorld && typeof onWorld === "object" && !Array.isArray(onWorld)) {
        return { ownerId: "@world", comp: `var:${slug}`, raw: onWorld, def: readVarDef(onWorld) };
      }
      return null;
    }
  }
  const { ownerId, comp: compKey, def: rawDef, resolved } = direct;
  return { ownerId, comp: compKey, raw: rawDef, def: resolved };
}

// ── Author-time Validators ───────────────────────────────────────────────────

export function checkTimerDef(st, id, comp, v, { carry = false } = {}) {
  const at = `${id}.${comp}`;
  const key = comp.slice(6);
  if (!SLUG_KEY_RE.test(key)) {
    return { code: "shape", reason: `${at}: timer key '${key}' must match ${SLUG_KEY_RE.source}`, fix: "e.g. timer:round or timer:reset-hole" };
  }
  if (!v || typeof v !== "object" || Array.isArray(v)) {
    return { code: "shape", reason: `${at} must be an object {seconds, …}`, fix: "e.g. {seconds: 10}" };
  }
  for (const k of Object.keys(v)) {
    if (!ALLOWED_TIMER_KEYS.has(k)) {
      return { code: "schema", reason: `${at}: unknown or unsupported key '${k}'`, fix: "allowed keys: seconds, repeat, auto" };
    }
  }
  if (!carry) {
    const count = Object.keys(st.entities?.[id]?.c ?? {}).filter((k) => k.startsWith("timer:")).length;
    if (count > MAX_TIMERS_PER_ENTITY) {
      return { code: "bounds", reason: `${id} holds more than ${MAX_TIMERS_PER_ENTITY} timers`, fix: "remove an unused timer:<k> first" };
    }
  }
  if (typeof v.seconds !== "number" || !Number.isFinite(v.seconds)) {
    return { code: "shape", reason: `${at}.seconds must be a finite number`, fix: `set seconds between ${MIN_TIMER_SECONDS} and ${MAX_TIMER_SECONDS}` };
  }
  if (v.repeat !== undefined && typeof v.repeat !== "boolean") {
    return { code: "shape", reason: `${at}.repeat must be a boolean`, fix: "set repeat to true or false" };
  }
  if (v.auto !== undefined && typeof v.auto !== "boolean") {
    return { code: "shape", reason: `${at}.auto must be a boolean`, fix: "set auto to true or false" };
  }
  const minSec = v.repeat === true ? MIN_REPEAT_SECONDS : MIN_TIMER_SECONDS;
  if (v.seconds < minSec || v.seconds > MAX_TIMER_SECONDS) {
    return {
      code: "bounds",
      reason: `${at}.seconds (${v.seconds}) must be between ${minSec} and ${MAX_TIMER_SECONDS}${v.repeat ? " when repeat is true" : ""}`,
      fix: `set seconds between ${minSec} and ${MAX_TIMER_SECONDS}`,
    };
  }
  return null;
}

export function checkRuleDef(st, id, comp, v, { carry = false } = {}) {
  const at = `${id}.${comp}`;
  const key = comp.slice(5);
  if (!SLUG_KEY_RE.test(key)) {
    return { code: "shape", reason: `${at}: rule key '${key}' must match ${SLUG_KEY_RE.source}`, fix: "e.g. rule:on-cup or rule:door-open" };
  }
  if (!v || typeof v !== "object" || Array.isArray(v)) {
    return { code: "shape", reason: `${at} must be an object {when, do, …}`, fix: "e.g. {when: {on: 'use'}, do: [{do: 'tell', text: 'Hi'}]}" };
  }
  for (const k of Object.keys(v)) {
    if (!ALLOWED_RULE_KEYS.has(k)) {
      return { code: "schema", reason: `${at}: unknown key '${k}'`, fix: "allowed keys: order, when, inputs, if, do, else, enabled" };
    }
  }
  if (!carry) {
    const count = Object.keys(st.entities?.[id]?.c ?? {}).filter((k) => k.startsWith("rule:")).length;
    if (count > MAX_RULES_PER_ENTITY) {
      return { code: "bounds", reason: `${id} holds more than ${MAX_RULES_PER_ENTITY} rules`, fix: "remove an unused rule:<k> first" };
    }
  }
  if (v.order !== undefined && (!Number.isInteger(v.order) || v.order < -100 || v.order > 100)) {
    return { code: "bounds", reason: `${at}.order must be an integer -100..100`, fix: "set order between -100 and 100" };
  }
  if (v.enabled !== undefined && typeof v.enabled !== "boolean") {
    return { code: "shape", reason: `${at}.enabled must be a boolean`, fix: "set enabled to true or false" };
  }

  const badWhen = checkWhenClauses(`${at}.when`, v.when);
  if (badWhen) return badWhen;

  const badInputs = checkRuleInputs(`${at}.inputs`, v.inputs);
  if (badInputs) return badInputs;

  if (v.if !== undefined) {
    if (typeof v.if !== "string") {
      return { code: "shape", reason: `${at}.if must be an expression string`, fix: "e.g. 'score >= 3'" };
    }
    const res = validateExpr(v.if, { mode: "rule" });
    if (!res.ok) return { code: res.code, reason: `${at}.if: ${res.reason}`, fix: res.fix };
  }

  const badDo = checkDoActions(`${at}.do`, v.do, { required: true });
  if (badDo) return badDo;

  if (v.else !== undefined) {
    const badElse = checkDoActions(`${at}.else`, v.else, { required: true });
    if (badElse) return badElse;
  }
  return null;
}

export function checkWhenClauses(at, when) {
  const clauses = Array.isArray(when) ? when : (when && typeof when === "object" ? [when] : null);
  if (!clauses || clauses.length < 1 || clauses.length > MAX_WHEN_CLAUSES) {
    return { code: "shape", reason: `${at} must be a clause or array of 1–${MAX_WHEN_CLAUSES} clauses`, fix: "e.g. {on: 'use'}" };
  }
  for (let i = 0; i < clauses.length; i++) {
    const cl = clauses[i];
    if (!cl || typeof cl !== "object" || Array.isArray(cl) || typeof cl.on !== "string" || !cl.on) {
      return { code: "shape", reason: `${at}[${i}] must be an object with non-empty 'on'`, fix: "e.g. {on: 'enter'}" };
    }
    for (const k of Object.keys(cl)) {
      if (!ALLOWED_WHEN_KEYS.has(k)) {
        return { code: "schema", reason: `${at}[${i}]: unknown key '${k}'`, fix: `allowed when keys: ${[...ALLOWED_WHEN_KEYS].join(", ")}` };
      }
    }
    if (cl.from !== undefined) {
      if (typeof cl.from !== "string" || !cl.from) {
        return { code: "shape", reason: `${at}[${i}].from must be a non-empty string`, fix: "e.g. '@self', '@world', or an entity id" };
      }
      if (cl.from === "*") {
        return { code: "shape", reason: `${at}[${i}].from cannot be '*'`, fix: "name '@self', '@world', or a specific entity id" };
      }
      if (cl.from === "self") {
        return { code: "shape", reason: `${at}[${i}].from must be '@self' (not 'self')`, fix: "use '@self' or omit 'from'" };
      }
    }
    if (cl.action !== undefined && (typeof cl.action !== "string" || !cl.action)) {
      return { code: "shape", reason: `${at}[${i}].action must be a non-empty string`, fix: "e.g. action: 'open'" };
    }
    if (cl.key !== undefined && (typeof cl.key !== "string" || !SLUG_KEY_RE.test(cl.key))) {
      return { code: "shape", reason: `${at}[${i}].key must be a timer slug`, fix: "e.g. key: 'round'" };
    }
    if (cl.var !== undefined && (typeof cl.var !== "string" || !SLUG_KEY_RE.test(cl.var))) {
      return { code: "shape", reason: `${at}[${i}].var must be a variable slug`, fix: "e.g. var: 'score'" };
    }
    if (cl.hint !== undefined && typeof cl.hint !== "boolean") {
      return { code: "shape", reason: `${at}[${i}].hint must be a boolean`, fix: "set hint to true or false" };
    }
  }
  return null;
}

export function checkRuleInputs(at, inputs) {
  if (inputs === undefined) return null;
  if (!inputs || typeof inputs !== "object" || Array.isArray(inputs)) {
    return { code: "shape", reason: `${at} must be an object`, fix: "e.g. {lever: {of: '<entityId>'}}" };
  }
  const keys = Object.keys(inputs);
  if (keys.length > MAX_INPUTS) {
    return { code: "bounds", reason: `${at} holds ${keys.length} entries (max ${MAX_INPUTS})`, fix: `keep inputs to at most ${MAX_INPUTS}` };
  }
  for (const ik of keys) {
    if (!/^[a-zA-Z_][a-zA-Z0-9_]{0,31}$/.test(ik)) {
      return { code: "shape", reason: `${at}.${ik}: input name must be a valid identifier`, fix: "use letters, digits, and underscores" };
    }
    const iv = inputs[ik];
    if (!iv || typeof iv !== "object" || Array.isArray(iv)) {
      return { code: "shape", reason: `${at}.${ik} must be {of: '<id>'|'@self'|'@world', field?}`, fix: "e.g. {of: '<entityId>'}" };
    }
    for (const k of Object.keys(iv)) {
      if (!ALLOWED_INPUT_KEYS.has(k)) {
        return { code: "schema", reason: `${at}.${ik}: unknown key '${k}' (expressions in inputs are not allowed)`, fix: "allowed keys: of, field" };
      }
    }
    if (typeof iv.of !== "string" || !iv.of || iv.of === "self") {
      return { code: "shape", reason: `${at}.${ik}.of must be an entity id, '@self', or '@world'`, fix: "e.g. {of: '<entityId>'}" };
    }
    if (iv.field !== undefined && (typeof iv.field !== "string" || !iv.field)) {
      return { code: "shape", reason: `${at}.${ik}.field must be a non-empty string`, fix: "e.g. field: 'var:score' or 'text.text'" };
    }
  }
  return null;
}

export function checkDoActions(at, list, { required = false } = {}) {
  if (list === undefined) {
    return required ? { code: "shape", reason: `${at} must be an array of 1–${MAX_DO_ACTIONS} actions`, fix: "add at least one action" } : null;
  }
  if (!Array.isArray(list) || (required && list.length < 1) || list.length > MAX_DO_ACTIONS) {
    return { code: "shape", reason: `${at} must be an array of ${required ? "1" : "0"}–${MAX_DO_ACTIONS} actions`, fix: "check action count" };
  }
  for (let i = 0; i < list.length; i++) {
    const act = list[i];
    if (!act || typeof act !== "object" || Array.isArray(act) || typeof act.do !== "string") {
      return { code: "shape", reason: `${at}[${i}] must be an object with 'do'`, fix: "e.g. {do: 'set', var: 'score', to: 1}" };
    }
    if (!ALLOWED_DO_OPS.has(act.do)) {
      return { code: "shape", reason: `${at}[${i}]: unsupported action '${act.do}'`, fix: `supported actions: ${[...ALLOWED_DO_OPS].join(", ")}` };
    }
    const allowed = ACTION_ALLOWED_KEYS[act.do];
    for (const k of Object.keys(act)) {
      if (!allowed.has(k)) {
        return { code: "schema", reason: `${at}[${i}] (${act.do}): unknown key '${k}'`, fix: `allowed keys for '${act.do}': ${[...allowed].join(", ")}` };
      }
    }
    if (act.id !== undefined && (typeof act.id !== "string" || !act.id || act.id === "self")) {
      return { code: "shape", reason: `${at}[${i}].id must be an entity id, '@self', '@thing', or '@world'`, fix: "use '@self' or an entity id" };
    }
    for (const [litKey, exprKey] of EXPR_PAIR_FIELDS) {
      // `emit` explicitly allows `data` (static fields) and `dataExpr` (map of key -> expr) side by side!
      if (act.do === "emit" && litKey === "data" && exprKey === "dataExpr") {
        if (act.data !== undefined && (!act.data || typeof act.data !== "object" || Array.isArray(act.data))) {
          return { code: "shape", reason: `${at}[${i}].data must be a plain object`, fix: "e.g. data: { hole: 0 }" };
        }
        if (act.dataExpr !== undefined) {
          if (typeof act.dataExpr === "string") {
            const res = validateExpr(act.dataExpr, { mode: "rule" });
            if (!res.ok) return { code: res.code, reason: `${at}[${i}].dataExpr: ${res.reason}`, fix: res.fix };
          } else if (act.dataExpr && typeof act.dataExpr === "object" && !Array.isArray(act.dataExpr)) {
            const entries = Object.entries(act.dataExpr);
            if (entries.length > 16) {
              return { code: "bounds", reason: `${at}[${i}].dataExpr map may have at most 16 entries`, fix: "reduce keys in dataExpr" };
            }
            for (const [dk, dv] of entries) {
              if (typeof dv !== "string") {
                return { code: "shape", reason: `${at}[${i}].dataExpr.${dk} must be an expression string`, fix: "pass an expression string" };
              }
              const res = validateExpr(dv, { mode: "rule" });
              if (!res.ok) return { code: res.code, reason: `${at}[${i}].dataExpr.${dk}: ${res.reason}`, fix: res.fix };
            }
          } else {
            return { code: "shape", reason: `${at}[${i}].dataExpr must be an expression string or { key: expr } map`, fix: "e.g. dataExpr: { speed: '@data.speed' }" };
          }
        }
        continue;
      }
      if (act[litKey] !== undefined && act[exprKey] !== undefined) {
        return { code: "conflict", reason: `${at}[${i}]: cannot set both '${litKey}' and '${exprKey}'`, fix: `use either '${litKey}' (literal) or '${exprKey}' (expression)` };
      }
      if (act[exprKey] !== undefined) {
        if (typeof act[exprKey] !== "string") {
          return { code: "shape", reason: `${at}[${i}].${exprKey} must be an expression string`, fix: "pass an expression string" };
        }
        const res = validateExpr(act[exprKey], { mode: "rule" });
        if (!res.ok) return { code: res.code, reason: `${at}[${i}].${exprKey}: ${res.reason}`, fix: res.fix };
      }
    }

    // Per-op required key & shape checks
    if (act.do === "set") {
      const hasVar = act.var !== undefined;
      const hasField = act.field !== undefined;
      if (hasVar === hasField) {
        return { code: "shape", reason: `${at}[${i}] (set) requires exactly one of 'var' or 'field'`, fix: "e.g. {do:'set', var:'score', to:1} or {do:'set', field:'text.text', to:'Hi'}" };
      }
      if (act.to === undefined && act.toExpr === undefined) {
        return { code: "shape", reason: `${at}[${i}] (set) requires 'to' or 'toExpr'`, fix: "pass 'to' (literal) or 'toExpr' (expression)" };
      }
      if (hasVar && (typeof act.var !== "string" || !act.var)) {
        return { code: "shape", reason: `${at}[${i}].var must be a non-empty variable name`, fix: "e.g. var: 'score'" };
      }
      if (hasField) {
        if (act.for !== undefined || act.forExpr !== undefined) {
          return { code: "shape", reason: `${at}[${i}] (set field) does not accept 'for'/'forExpr'`, fix: "remove 'for'/'forExpr' when setting a component field" };
        }
        const chk = checkPlayFieldSpec(act.field);
        if (!chk.ok) return { code: chk.code, reason: `${at}[${i}]: ${chk.reason}`, fix: chk.fix };
      }
    } else if (act.do === "add") {
      if (typeof act.var !== "string" || !act.var) {
        return { code: "shape", reason: `${at}[${i}] (add) requires 'var'`, fix: "e.g. {do: 'add', var: 'score', by: 1}" };
      }
      if (act.by !== undefined && (typeof act.by !== "number" || !Number.isFinite(act.by))) {
        return { code: "shape", reason: `${at}[${i}].by must be a finite number`, fix: "e.g. by: 1" };
      }
    } else if (act.do === "toggle") {
      const hasVar = act.var !== undefined;
      const hasField = act.field !== undefined;
      if (hasVar === hasField) {
        return { code: "shape", reason: `${at}[${i}] (toggle) requires exactly one of 'var' or 'field'`, fix: "e.g. {do:'toggle', var:'on'} or {do:'toggle', field:'openable.open'}" };
      }
      if (hasField) {
        const chk = checkPlayFieldSpec(act.field, { requireBool: true });
        if (!chk.ok) return { code: chk.code, reason: `${at}[${i}]: ${chk.reason}`, fix: chk.fix };
      }
    } else if (act.do === "emit") {
      if (typeof act.event !== "string" || !act.event) {
        return { code: "shape", reason: `${at}[${i}] (emit) requires a non-empty 'event' name`, fix: "e.g. {do: 'emit', event: 'scored'}" };
      }
      if (RESERVED_EVENTS.has(act.event)) {
        return { code: "rights", reason: `${at}[${i}]: cannot emit reserved built-in event '${act.event}'`, fix: "emit only custom event names (e.g. 'scored', 'unlock')" };
      }
    } else if (act.do === "start" || act.do === "restart") {
      if (typeof act.timer !== "string" || !SLUG_KEY_RE.test(act.timer)) {
        return { code: "shape", reason: `${at}[${i}] (${act.do}) requires 'timer' slug`, fix: "e.g. {do: 'start', timer: 'round'}" };
      }
    } else if (act.do === "stop") {
      const hasT = act.timer !== undefined;
      const hasTl = act.timeline !== undefined;
      if (hasT === hasTl) {
        return { code: "shape", reason: `${at}[${i}] (stop) requires exactly one of 'timer' or 'timeline'`, fix: "e.g. {do: 'stop', timer: 'round'}" };
      }
    } else if (act.do === "pause") {
      if (typeof act.timeline !== "string" || !SLUG_KEY_RE.test(act.timeline)) {
        return { code: "shape", reason: `${at}[${i}] (pause) requires 'timeline' slug`, fix: "e.g. {do: 'pause', timeline: 'intro'}" };
      }
    } else if (act.do === "seek") {
      if (typeof act.timeline !== "string" || !SLUG_KEY_RE.test(act.timeline)) {
        return { code: "shape", reason: `${at}[${i}] (seek) requires 'timeline' slug`, fix: "e.g. {do: 'seek', timeline: 'intro', at: 0}" };
      }
      if (act.at === undefined && act.atExpr === undefined) {
        return { code: "shape", reason: `${at}[${i}] (seek) requires 'at' or 'atExpr'`, fix: "e.g. at: 0" };
      }
    } else if (act.do === "go") {
      if (act.to === undefined && act.toExpr === undefined) {
        return { code: "shape", reason: `${at}[${i}] (go) requires 'to' (stop slug) or 'toExpr'`, fix: "e.g. {do: 'go', to: 'top'}" };
      }
      if (act.to !== undefined && (typeof act.to !== "string" || !SLUG_KEY_RE.test(act.to))) {
        return { code: "shape", reason: `${at}[${i}].to '${act.to}' must be a stop slug`, fix: "e.g. to: 'top'" };
      }
    } else if (act.do === "tag") {
      if (act.tag === undefined && act.tagExpr === undefined) {
        return { code: "shape", reason: `${at}[${i}] (tag) requires 'tag' or 'tagExpr'`, fix: "e.g. {do: 'tag', tag: 'it'}" };
      }
      if (act.tag !== undefined && !isValidTag(act.tag)) {
        return { code: "shape", reason: `${at}[${i}].tag '${act.tag}' is not a valid tag`, fix: "e.g. 'it' or 'team:red'" };
      }
    } else if (act.do === "untag") {
      if (act.tag === undefined && act.tagExpr === undefined) {
        return { code: "shape", reason: `${at}[${i}] (untag) requires 'tag' or 'tagExpr'`, fix: "e.g. {do: 'untag', tag: 'team:*'}" };
      }
      if (act.tag !== undefined && !isValidTagPattern(act.tag)) {
        return { code: "shape", reason: `${at}[${i}].tag '${act.tag}' is not a valid tag pattern`, fix: "e.g. 'it' or 'team:*'" };
      }
    } else if (act.do === "tell") {
      if (act.text === undefined && act.textExpr === undefined) {
        return { code: "shape", reason: `${at}[${i}] (tell) requires 'text' or 'textExpr'`, fix: "e.g. {do: 'tell', text: 'Hello!'}" };
      }
      if (act.text !== undefined) {
        if (typeof act.text !== "string") {
          return { code: "shape", reason: `${at}[${i}].text must be a string`, fix: "pass a string or use textExpr" };
        }
        if (utf8Len(act.text) > MAX_TEXT_BYTES) {
          return { code: "bounds", reason: `${at}[${i}].text exceeds ${MAX_TEXT_BYTES} bytes`, fix: "shorten the message" };
        }
      }
    } else if (act.do === "score") {
      if (typeof act.board !== "string" || !SLUG_KEY_RE.test(act.board)) {
        return { code: "shape", reason: `${at}[${i}] (score) requires 'board' matching SLUG_KEY`, fix: "e.g. {do: 'score', board: 'golf-par', valueExpr: 'strokes'}" };
      }
      if (act.value === undefined && act.valueExpr === undefined) {
        return { code: "shape", reason: `${at}[${i}] (score) requires 'value' or 'valueExpr'`, fix: "pass value or valueExpr" };
      }
      if (act.value !== undefined && (typeof act.value !== "number" || !Number.isFinite(act.value))) {
        return { code: "shape", reason: `${at}[${i}].value must be a finite number`, fix: "pass a finite number" };
      }
    } else if (act.do === "list") {
      if (typeof act.var !== "string" || !SLUG_KEY_RE.test(act.var)) {
        return { code: "shape", reason: `${at}[${i}] (list) requires 'var' slug`, fix: "e.g. {do: 'list', var: 'queue', op: 'push', valueExpr: '@by'}" };
      }
      if (!["push", "remove", "set", "clear"].includes(act.op)) {
        return { code: "shape", reason: `${at}[${i}] (list).op must be 'push', 'remove', 'set', or 'clear'`, fix: "use push, remove, set, or clear" };
      }
      if ((act.op === "push" || act.op === "set") && act.value === undefined && act.valueExpr === undefined) {
        return { code: "shape", reason: `${at}[${i}] (list ${act.op}) requires 'value' or 'valueExpr'`, fix: "pass value or valueExpr" };
      }
      if (act.op === "set" && act.index === undefined && act.indexExpr === undefined) {
        return { code: "shape", reason: `${at}[${i}] (list set) requires 'index' or 'indexExpr'`, fix: "pass index or indexExpr" };
      }
      if (act.op === "remove" && act.value === undefined && act.valueExpr === undefined && act.index === undefined && act.indexExpr === undefined) {
        return { code: "shape", reason: `${at}[${i}] (list remove) requires 'value'/'valueExpr' or 'index'/'indexExpr'`, fix: "pass value/valueExpr or index/indexExpr" };
      }
    }
  }
  return null;
}

/** Shared static rights check for expressions, inputs, when clauses, and action arrays. */
export function checkExprAndActionsRights(w, st, id, at, author, { when = null, exprs = [], inputs = null, actions = [] } = {}) {
  // Check when.from listen rights
  if (when !== null && when !== undefined) {
    const clauses = Array.isArray(when) ? when : [when];
    for (const cl of clauses) {
      if (!cl || typeof cl !== "object") continue;
      const fromId = cl.from === undefined || cl.from === "@self" ? id : cl.from;
      if (fromId === "@world" && cl.on === "changed" && typeof cl.var === "string") {
        const r = canRuleReadVar(w, st, id, author, "@world", cl.var);
        if (!r.ok) return { code: "rights", reason: `${at}: ${r.reason}`, fix: "only the owner may listen to private @world variables" };
      } else {
        const r = canRuleAccessEvent(w, st, id, author, fromId, cl.on, { mode: "listen" });
        if (!r.ok) return { code: "rights", reason: `${at}: ${r.reason}`, fix: "rules may only listen to their own object, things you can edit, or @world lifecycle events" };
      }
    }
  }

  // Check expressions
  const inputTargets = {};
  if (inputs && typeof inputs === "object") {
    for (const [k, iv] of Object.entries(inputs)) {
      if (iv && typeof iv === "object" && typeof iv.of === "string") {
        inputTargets[k] = iv.of === "@self" ? id : iv.of;
        if (typeof iv.field === "string" && iv.field.startsWith("var:")) {
          const r = canRuleReadVar(w, st, id, author, inputTargets[k], iv.field.slice(4));
          if (!r.ok) return { code: "rights", reason: `${at}: ${r.reason}`, fix: "only editors of the target or same-object rules may read private variables" };
        }
      }
    }
  }

  const checkExprStatic = (src) => {
    if (typeof src !== "string") return null;
    const res = validateExpr(src, { mode: "rule" });
    if (!res.ok) return null;
    for (const wv of res.refs.worldVars) {
      const r = canRuleReadVar(w, st, id, author, "@world", wv);
      if (!r.ok) return { code: "rights", reason: `${at}: ${r.reason}`, fix: "only the owner or same-object rules may read restricted variables" };
    }
    for (const call of res.refs.varOfCalls) {
      let targetId = null;
      if (call.staticRef) targetId = call.staticRef === "@self" ? id : call.staticRef;
      else if (call.refArg?.type === "ident" && Object.hasOwn(inputTargets, call.refArg.name)) {
        targetId = inputTargets[call.refArg.name];
      }
      if (targetId && call.staticName && (!targetId.startsWith("@") || targetId === "@world")) {
        const r = canRuleReadVar(w, st, id, author, targetId, call.staticName);
        if (!r.ok) return { code: "rights", reason: `${at}: ${r.reason}`, fix: "only editors of the target or same-object rules may read private variables" };
      }
    }
    return null;
  };
  for (const src of exprs) {
    const bad = checkExprStatic(src);
    if (bad) return bad;
  }

  // Check actions
  for (const act of Array.isArray(actions) ? actions : []) {
    if (!act || typeof act !== "object") continue;
    for (const [, exprKey] of EXPR_PAIR_FIELDS) {
      if (typeof act[exprKey] === "string") {
        const bad = checkExprStatic(act[exprKey]);
        if (bad) return bad;
      } else if (exprKey === "dataExpr" && act.dataExpr && typeof act.dataExpr === "object" && !Array.isArray(act.dataExpr)) {
        for (const dv of Object.values(act.dataExpr)) {
          const bad = checkExprStatic(dv);
          if (bad) return bad;
        }
      }
    }
    const tSpec = act.id;
    const explicitTarget = typeof tSpec === "string" && tSpec !== "@self" && tSpec !== "@thing" && tSpec !== "@by"
      ? (tSpec.includes("/") ? tSpec.split("/")[0] : tSpec)
      : null;

    if (act.do === "emit") {
      const targetId = explicitTarget ?? id;
      const r = canRuleAccessEvent(w, st, id, author, targetId, act.event, { mode: "emit" });
      if (!r.ok) return { code: "rights", reason: `${at}: ${r.reason}`, fix: "you may only emit to the same object, things you can edit, or targets whose events.on admits this event" };
      continue;
    }

    const targets = explicitTarget ? [explicitTarget] : [];
    if ((act.do === "set" || act.do === "add" || act.do === "toggle" || act.do === "list") && typeof act.var === "string" && targets.length === 0) {
      const resolved = resolveLexicalVar(st, id, act.var);
      if (resolved && resolved.ownerId !== id) targets.push(resolved.ownerId);
    }
    if (act.do !== "tell" && act.do !== "tag" && act.do !== "untag" && act.do !== "clear-tags") {
      for (const tid of targets) {
        const r = canRuleWriteTarget(w, st, id, author, tid);
        if (!r.ok) return { code: "rights", reason: `${at}: ${r.reason}`, fix: "you may only write targets on the same object or things you can edit" };
      }
    }
  }
  return null;
}

/** Static write-time authorization check for `rule:<k>` reads, writes, listens, and emits. */
export function checkRuleRights(w, st, id, comp, v, author) {
  if (!v || typeof v !== "object" || Array.isArray(v)) return null;
  const allActions = [
    ...(Array.isArray(v.do) ? v.do : []),
    ...(Array.isArray(v.else) ? v.else : []),
  ];
  return checkExprAndActionsRights(w, st, id, `${id}.${comp}`, author, {
    when: v.when,
    exprs: typeof v.if === "string" ? [v.if] : [],
    inputs: v.inputs,
    actions: allActions,
  });
}

// ── TimerEngine (One Clock, Law 4) ───────────────────────────────────────────

export class TimerEngine {
  constructor(w) {
    this.w = w;
  }

  _addr(entityId, slug) {
    return `${entityId}/timer:${slug}.clock`;
  }

  _defOf(st, entityId, slug) {
    const raw = st?.entities?.[entityId]?.c?.[`timer:${slug}`];
    return raw && typeof raw === "object" && !Array.isArray(raw) ? raw : null;
  }

  _getOrCreateClock(st, entityId, slug) {
    const def = this._defOf(st, entityId, slug);
    if (!def) return null;
    const addr = this._addr(entityId, slug);
    const existing = this.w?.play?.getValue?.(addr, null);
    if (existing && typeof existing === "object" && Number.isFinite(existing.durationMs)) {
      return { clock: existing, def, addr };
    }
    const fresh = createClock(def.seconds, { repeat: !!def.repeat });
    return { clock: fresh, def, addr };
  }

  _saveClock(addr, clock, now) {
    if (!this.w?.play) return;
    this.w.play.set(addr, clock, {
      actor: null,
      keep: "live",
      seenBy: "everyone",
      by: null,
      ts: Math.floor(now),
    });
  }

  /** Control a timer (`start`, `stop`, `restart`). */
  control(entityId, slug, op, now = this.w?.now?.() ?? Date.now()) {
    const st = this.w?.state?.();
    const found = this._getOrCreateClock(st, entityId, slug);
    if (!found) return null;
    const { clock, addr } = found;
    let next = clock;
    if (op === "start") next = startClock(clock, now);
    else if (op === "stop") next = stopClock(clock, now);
    else if (op === "restart") next = resetClock(clock, now, { auto: true });
    this._saveClock(addr, next, now);
    return next;
  }

  /** Read `{ left, elapsed, running, progress }` for `expr.js`. */
  readTimer(entityId, slug, now = this.w?.now?.() ?? Date.now()) {
    const st = this.w?.state?.();
    if (!st?.entities) return null;
    const tryId = (eid) => {
      const def = this._defOf(st, eid, slug);
      if (!def) return null;
      const addr = this._addr(eid, slug);
      const clk = this.w?.play?.getValue?.(addr, null) ?? createClock(def.seconds, { repeat: !!def.repeat });
      return {
        left: clockRemaining(clk, now),
        elapsed: clockElapsed(clk, now),
        running: !!clk.playing,
        progress: clockProgress(clk, now),
      };
    };
    const direct = tryId(entityId);
    if (direct) return direct;
    if (entityId && entityId !== "@world") {
      const root = lexicalRootOf(st, entityId);
      if (root && root !== entityId) {
        const onRoot = tryId(root);
        if (onRoot) return onRoot;
      }
      return tryId("@world");
    }
    return null;
  }

  /** Advance all running timers at `now` (ms), auto-starting `auto: true` timers, and emit `done { key }`.
   *  Because Law-4 clocks are immutable while ticking, `advanceClock` returns the exact same reference
   *  between fires — producing 0 play writes and 0 WS frames for idle timers. */
  step(now = this.w?.now?.() ?? Date.now()) {
    const st = this.w?.state?.();
    if (!st?.entities || !this.w?.play) return [];
    const firedEvents = [];
    const ids = Object.keys(st.entities).sort(
      (a, b) => (st.entities[a].born ?? 0) - (st.entities[b].born ?? 0) || (a < b ? -1 : a > b ? 1 : 0),
    );
    for (const id of ids) {
      const c = st.entities[id]?.c ?? {};
      const timerKeys = Object.keys(c).filter((k) => k.startsWith("timer:")).sort();
      for (const comp of timerKeys) {
        const def = c[comp];
        if (!def || typeof def !== "object") continue;
        const slug = comp.slice(6);
        const addr = this._addr(id, slug);
        let clk = this.w.play.getValue(addr, null);
        if (!clk && def.auto === true) {
          clk = startClock(createClock(def.seconds, { repeat: !!def.repeat }), now);
          this._saveClock(addr, clk, now);
        }
        if (!clk || !clk.playing) continue;
        const adv = advanceClock(clk, now);
        if (adv.clock !== clk) {
          this._saveClock(addr, adv.clock, now);
        }
        for (const fireAt of adv.fireTimes) {
          const ev = {
            event: "done",
            from: id,
            thing: id,
            by: null,
            data: { key: slug },
            ts: fireAt,
          };
          firedEvents.push(ev);
          this.w.emitEvent?.(ev);
        }
      }
    }
    return firedEvents;
  }
}

// ── RuleEngine (Deterministic, Budgeted, Never-Throw BFS Cascade) ────────────

export class RuleEngine {
  constructor(w, opts = {}) {
    this.w = w;
    this.timers = opts.timers ?? null;
    this.timelines = opts.timelines ?? null;
    this.stateMachines = opts.stateMachines ?? null;
    this.stops = opts.stops ?? null;
    this.onTell = opts.onTell ?? null;
    this.onNote = opts.onNote ?? null;
    this.random = opts.random ?? null;

    this._running = false;
    this._activeQueue = null;
    this._activeDepth = 0;
    this._activeBudget = null;
    this._astCache = new Map(); // src -> parsed AST (bounded <= 1024)
    this._indexedState = null;
    this._rulesByEvent = new Map(); // eventName -> sorted rule[]
    this._tellBuckets = new Map(); // `${author}\0${recipient}` -> number[] (timestamps in last 1000 ms)
  }

  _parseCached(src) {
    let ast = this._astCache.get(src);
    if (ast) return ast;
    ast = parseExpr(src);
    if (this._astCache.size >= 1024) this._astCache.clear();
    this._astCache.set(src, ast);
    return ast;
  }

  _eval(src, ctx) {
    return evalExpr(this._parseCached(src), ctx);
  }

  /** Rule author: who last wrote `rule:<k>` on `entityId` (falls back to entity creator). */
  _authorOf(entityId, comp) {
    return creatorOf(this.w, entityId, comp)?.rights ?? madeBy(this.w, entityId) ?? null;
  }

  /** Whether `actorId` is currently present in the world. */
  _isPresentActor(actorId) {
    if (typeof actorId !== "string" || !isIdentity(actorId)) return false;
    if (this.w?.presence?.bodies && Object.hasOwn(this.w.presence.bodies, actorId)) return true;
    const present = this.w?.present?.();
    if (Array.isArray(present) && present.some((p) => p?.id === actorId)) return true;
    return false;
  }

  /** Allow a `tell` from `author` to `recipient` within the rolling 1 s cap (`MAX_TELLS_PER_SEC`). */
  _allowTell(author, recipient, now) {
    const cutoff = now - 1000;
    const key = `${author ?? ""}\0${recipient}`;
    let tsList = this._tellBuckets.get(key);
    if (!tsList) {
      if (this._tellBuckets.size >= 1024) {
        // Prune expired buckets instead of wiping active rate limiters
        for (const [k, list] of this._tellBuckets) {
          while (list.length && list[0] <= cutoff) list.shift();
          if (list.length === 0) this._tellBuckets.delete(k);
        }
      }
      tsList = [];
      this._tellBuckets.set(key, tsList);
    }
    while (tsList.length && tsList[0] <= cutoff) tsList.shift();
    if (tsList.length >= MAX_TELLS_PER_SEC) return false;
    tsList.push(now);
    return true;
  }

  /** Read a variable's current value (play overlay or default start). */
  _readVarValue(st, ownerId, slug, def, scopeActor = null) {
    if (!def) return null;
    const addr = `${ownerId}/var:${slug}`;
    const actor = def.per === "person" ? (scopeActor ?? null) : null;
    const entry = this.w?.play?.get?.(addr, actor);
    if (entry) return entry.value;
    return def.start !== undefined ? def.start : defaultStartOf(def.type, def.options);
  }

  /** Write a variable's value into `w.play` (clamping numbers with a `world_debug` note when clamped). */
  _writeVarValue(st, ownerId, slug, def, value, { scopeActor = null, by = null, now, rule = null } = {}) {
    if (!def || !this.w?.play) return { changed: false, value: null };
    let val = value;
    if (def.type === "int" && typeof val === "number" && Number.isFinite(val)) {
      // Half away from zero, matching expr.js round()
      val = Math.sign(val) * Math.floor(Math.abs(val) + 0.5);
    }
    if ((def.type === "number" || def.type === "int") && typeof val === "number" && Number.isFinite(val)) {
      const orig = val;
      const lo = def.min !== undefined ? def.min : -VAR_NUM_LIMIT;
      const hi = def.max !== undefined ? def.max : VAR_NUM_LIMIT;
      if (val < lo) val = lo;
      if (val > hi) val = hi;
      if (val !== orig) {
        pushWorldDebug(this.w, {
          code: "bounds",
          entity: rule?.id ?? ownerId,
          ...(rule?.key ? { rule: rule.key } : {}),
          var: slug,
          reason: `var:${slug} value ${orig} clamped to ${val} (bounds ${lo}..${hi})`,
        });
      }
    }
    const bad = validateVarValue(def, val, st);
    if (bad) {
      pushWorldDebug(this.w, {
        code: bad.code ?? "shape",
        entity: rule?.id ?? ownerId,
        ...(rule?.key ? { rule: rule.key } : {}),
        var: slug,
        reason: `var:${slug}: ${bad.reason}`,
      });
      return { changed: false, error: bad };
    }
    const addr = `${ownerId}/var:${slug}`;
    const actor = def.per === "person" ? (scopeActor ?? null) : null;
    const res = this.w.play.set(addr, val, {
      actor,
      keep: def.keep,
      seenBy: def.seenBy,
      by,
      ts: Math.floor(now),
    });
    if (def.keep === "world" && res.changed) {
      this.w.playValues?.markDirty?.("world", actor);
    }
    return { changed: res.changed, value: res.entry.value, addr };
  }

  /** Resolve recipient actors for `for`/`forExpr`.
   *  Admits ONLY people currently present in the world (or already known saved actors when `allowSaved` is true),
   *  preventing fabricated `u-...` strings from creating phantom player files or ghost bodies. */
  _resolveRecipients(st, ev, act, exprCtx, { allowSaved = false, gateEntityId = null } = {}) {
    const sel = act.forExpr !== undefined ? this._eval(act.forExpr, exprCtx) : (act.for ?? "@by");
    if (sel === null || sel === undefined) return [];
    const admitActor = (id) => {
      if (typeof id !== "string" || !isIdentity(id)) return false;
      if (this._isPresentActor(id)) return true;
      if (id === ev.by) return true; // the actor who directly triggered this request
      if (allowSaved && typeof this.w?.playValues?.hasActor === "function" && this.w.playValues.hasActor(id)) return true;
      return false;
    };
    if (Array.isArray(sel)) return sel.filter(admitActor);
    if (typeof sel !== "string") return [];
    if (sel === "@by") return ev.by ? [ev.by] : [];
    if (sel === "everyone") {
      const set = new Set();
      for (const id of Object.keys(this.w?.presence?.bodies ?? {})) set.add(id);
      for (const p of this.w?.present?.() ?? []) if (p?.id) set.add(p.id);
      if (ev.by) set.add(ev.by);
      return [...set];
    }
    if (sel.startsWith("tag:")) {
      const pat = sel.slice(4);
      const all = this._resolveRecipients(st, ev, { for: "everyone" }, exprCtx, { allowSaved, gateEntityId });
      return all.filter((id) => {
        const tags = gateEntityId ? getTrustedTagsFor(this.w, st, id, gateEntityId) : getPersonTags(this.w?.play, id);
        return matchesWho(`tag:${pat}`, roleOf(st, id), tags);
      });
    }
    if (isIdentity(sel)) return admitActor(sel) ? [sel] : [];
    return [];
  }

  /** Pre-index enabled rules by event name, sorted deterministically: order -> born -> id -> key. */
  _rulesForEvent(st, eventName) {
    if (this._indexedState !== st) {
      this._indexedState = st;
      this._rulesByEvent.clear();
      const all = [];
      for (const [id, ent] of Object.entries(st?.entities ?? {})) {
        const born = Number.isInteger(ent.born) ? ent.born : 0;
        for (const [comp, raw] of Object.entries(ent.c ?? {})) {
          if (!comp.startsWith("rule:") || !raw || typeof raw !== "object" || Array.isArray(raw)) continue;
          if (raw.enabled === false) continue;
          const key = comp.slice(5);
          const order = Number.isInteger(raw.order) ? raw.order : 0;
          all.push({ id, comp, key, order, born, def: raw });
        }
      }
      all.sort((a, b) =>
        (a.order - b.order) ||
        (a.born - b.born) ||
        (a.id < b.id ? -1 : a.id > b.id ? 1 : 0) ||
        (a.key < b.key ? -1 : a.key > b.key ? 1 : 0),
      );
      for (const rule of all) {
        const clauses = Array.isArray(rule.def.when) ? rule.def.when : (rule.def.when ? [rule.def.when] : []);
        const seenEv = new Set();
        for (const cl of clauses) {
          if (!cl || typeof cl.on !== "string" || seenEv.has(cl.on)) continue;
          seenEv.add(cl.on);
          let list = this._rulesByEvent.get(cl.on);
          if (!list) { list = []; this._rulesByEvent.set(cl.on, list); }
          list.push(rule);
        }
      }
    }
    return this._rulesByEvent.get(eventName) ?? [];
  }

  /** Check whether a rule's `when` clause matches event `ev` (including runtime listen rights & trusted tag gates). */
  _matchesWhen(st, rule, author, ev) {
    const clauses = Array.isArray(rule.def.when) ? rule.def.when : [rule.def.when];
    for (const cl of clauses) {
      if (!cl || typeof cl !== "object") continue;
      if (cl.on !== ev.event) continue;

      const expectedFrom = cl.from === undefined || cl.from === "@self" ? rule.id : cl.from;
      if (ev.from !== expectedFrom) continue;

      // Enforce listen rights at runtime too (handles demoted authors or legacy logs)
      if (expectedFrom === "@world" && cl.on === "changed" && typeof cl.var === "string") {
        if (!canRuleReadVar(this.w, st, rule.id, author, "@world", cl.var).ok) continue;
      } else {
        if (!canRuleAccessEvent(this.w, st, rule.id, author, expectedFrom, cl.on, { mode: "listen" }).ok) continue;
      }

      if (cl.action !== undefined && ev.data?.action !== cl.action) continue;
      if (cl.key !== undefined && ev.data?.key !== cl.key) continue;
      if (cl.var !== undefined && ev.data?.var !== cl.var && ev.data?.name !== cl.var) continue;
      if (cl.who !== undefined) {
        if (!ev.by) continue;
        const role = roleOf(st, ev.by);
        const tags = getTrustedTagsFor(this.w, st, ev.by, rule.id);
        if (!matchesWho(cl.who, role, tags)) continue;
      }
      return true;
    }
    return false;
  }

  /** Build the expression evaluation context for a rule firing. */
  _makeExprCtx(st, rule, author, ev, now) {
    const selfId = rule.id;
    const ruleKey = rule.key;

    const readVar = (targetId, slug, forPerson = undefined) => {
      const resolved = targetId === "@world"
        ? (st.entities?.["@world"]?.c?.[`var:${slug}`]
          ? { ownerId: "@world", def: readVarDef(st.entities["@world"].c[`var:${slug}`]) }
          : null)
        : resolveLexicalVar(st, targetId, slug);
      if (!resolved) return null;
      const auth = canRuleReadVar(this.w, st, selfId, author, resolved.ownerId, slug);
      if (!auth.ok) {
        pushWorldDebug(this.w, {
          code: "rights",
          entity: selfId,
          rule: ruleKey,
          target: resolved.ownerId,
          var: slug,
          reason: auth.reason,
        });
        return defaultStartOf(resolved.def.type, resolved.def.options);
      }
      const scopeActor = forPerson !== undefined ? forPerson : ev.by;
      return this._readVarValue(st, resolved.ownerId, slug, resolved.def, scopeActor);
    };

    const readVarOf = (ref, slug, forPerson = undefined) => {
      const targetId = ref === "@self" ? selfId : ref;
      if (typeof targetId !== "string") return null;
      const raw = st.entities?.[targetId]?.c?.[`var:${slug}`];
      const def = readVarDef(raw);
      if (!def) return null;
      const auth = canRuleReadVar(this.w, st, selfId, author, targetId, slug);
      if (!auth.ok) {
        pushWorldDebug(this.w, {
          code: "rights",
          entity: selfId,
          rule: ruleKey,
          target: targetId,
          var: slug,
          reason: auth.reason,
        });
        return defaultStartOf(def.type, def.options);
      }
      const scopeActor = forPerson !== undefined ? forPerson : ev.by;
      return this._readVarValue(st, targetId, slug, def, scopeActor);
    };

    const inputs = {};
    if (rule.def.inputs && typeof rule.def.inputs === "object") {
      for (const [k, iv] of Object.entries(rule.def.inputs)) {
        if (!iv || typeof iv !== "object" || typeof iv.of !== "string") continue;
        const targetId = iv.of === "@self" ? selfId : iv.of;
        if (typeof iv.field === "string") {
          if (iv.field.startsWith("var:")) {
            inputs[k] = readVarOf(targetId, iv.field.slice(4));
          } else {
            inputs[k] = this.w?.play?.getValue?.(`${targetId}/${iv.field}`, null) ?? null;
          }
        } else {
          inputs[k] = targetId;
        }
      }
    }

    const nameOf = (actorId) => {
      if (!actorId) return "";
      const p = this.w?.present?.()?.find?.((x) => x?.id === actorId);
      if (p?.name) return p.name;
      const b = this.w?.presence?.bodies?.[actorId];
      if (b?.name) return b.name;
      return actorId;
    };

    return {
      mode: "rule",
      selfId,
      ruleKey,
      by: ev.by ?? null,
      thing: ev.thing ?? null,
      from: ev.from ?? null,
      time: now / 1000,
      data: ev.data ?? {},
      inputs,
      state: st,
      presence: this.w?.presence,
      readVar,
      readVarOf,
      nameOf,
      readTimer: (slug) => this.timers?.readTimer(selfId, slug, now) ?? null,
      readFsm: (slug) => this.stateMachines?.readFsm(selfId, slug) ?? null,
      readLever: (targetId) => readLeverValue(st, this.w?.play, targetId),
      random: this.random ?? (() => Math.random()),
      onDebug: (entry) => pushWorldDebug(this.w, entry),
    };
  }

  /** Execute one rule's `if` guard and either `do` or `else` sequentially; charges `budget.used` per write/recipient. */
  _executeRule(st, rule, author, ev, now, budget = { used: 0, max: MAX_RULE_EVALS, capped: false }) {
    const ctx = this._makeExprCtx(st, rule, author, ev, now);

    let actions = rule.def.do;
    if (typeof rule.def.if === "string") {
      const pass = this._eval(rule.def.if, ctx);
      if (typeof pass !== "boolean") {
        throw new ExprError("type", `rule '${rule.key}' if-guard must evaluate to a boolean, got ${typeof pass}`);
      }
      if (!pass) {
        if (Array.isArray(rule.def.else) && rule.def.else.length > 0) {
          actions = rule.def.else;
        } else {
          return { ran: false, cascaded: [] };
        }
      }
    }

    const cascaded = [];
    const chargeWork = () => {
      if (budget.used >= budget.max) {
        if (!budget.capped) {
          budget.capped = true;
          pushWorldDebug(this.w, {
            code: "depth",
            entity: rule.id,
            rule: rule.key,
            reason: `rule work budget (${budget.max}) reached for root event '${ev.event}'`,
          });
        }
        return false;
      }
      budget.used++;
      return true;
    };
    const resolveTargetId = (spec) => {
      if (spec === undefined || spec === null || spec === "@self") return rule.id;
      if (spec === "@thing") return ev.thing ?? rule.id;
      return spec;
    };
    const evalVal = (act, litKey, exprKey) => {
      if (act[exprKey] !== undefined) return this._eval(act[exprKey], ctx);
      return act[litKey];
    };

    for (const act of actions) {
      const op = act?.do;
      // Forward-compat fail-closed: an unknown action stops this rule immediately and logs a world_debug row!
      if (!ALLOWED_DO_OPS.has(op)) {
        pushWorldDebug(this.w, {
          code: "unknown-action",
          entity: rule.id,
          rule: rule.key,
          reason: `unknown action '${String(op)}' — rule stopped (forward-compat fail-closed)`,
        });
        break;
      }

      if (op === "set" || op === "add" || op === "toggle") {
        // Play field target (`{ do: "set", id?, field, to/toExpr }` or `{ do: "toggle", id?, field }`)
        if (typeof act.field === "string") {
          if (!chargeWork()) break;
          const fieldSpec = checkPlayFieldSpec(act.field, { requireBool: op === "toggle" });
          if (!fieldSpec.ok) {
            pushWorldDebug(this.w, { code: fieldSpec.code, entity: rule.id, rule: rule.key, reason: fieldSpec.reason });
            continue;
          }
          const targetId = resolveTargetId(act.id);
          if (targetId !== "@world" && !st.entities?.[targetId]) {
            pushWorldDebug(this.w, { code: "not-found", entity: rule.id, rule: rule.key, target: targetId, reason: `no thing '${targetId}'` });
            continue;
          }
          const auth = canRuleWriteTarget(this.w, st, rule.id, author, targetId);
          if (!auth.ok) {
            pushWorldDebug(this.w, { code: "rights", entity: rule.id, rule: rule.key, target: targetId, reason: auth.reason });
            continue;
          }
          const addr = `${targetId}/${act.field}`;
          let nextVal;
          if (op === "toggle") {
            const cur = this.w.play.getValue(addr, null);
            const { comp: fieldComp, prop: fieldProp } = fieldSpec;
            const fallback = fieldProp ? st.entities?.[targetId]?.c?.[fieldComp]?.[fieldProp] : st.entities?.[targetId]?.c?.disabled;
            nextVal = !(cur !== undefined ? cur : !!fallback);
          } else {
            nextVal = evalVal(act, "to", "toExpr");
          }
          const badVal = validatePlayFieldValue(fieldSpec, nextVal);
          if (badVal) {
            pushWorldDebug(this.w, { code: "shape", entity: rule.id, rule: rule.key, target: targetId, reason: badVal });
            continue;
          }
          const res = this.w.play.set(addr, nextVal, { actor: null, keep: "live", seenBy: "everyone", by: ev.by ?? null, ts: Math.floor(now) });
          if (res.changed) {
            cascaded.push({
              event: "changed",
              from: targetId,
              thing: targetId,
              by: ev.by ?? null,
              data: { field: act.field },
              ts: now,
            });
          }
          continue;
        }

        // Variable target
        const slug = typeof act.var === "string" ? identToSlug(act.var) : null;
        if (!slug) continue;
        let ownerId, def;
        if (act.id !== undefined) {
          ownerId = resolveTargetId(act.id);
          def = readVarDef(st.entities?.[ownerId]?.c?.[`var:${slug}`]);
        } else {
          const resolved = resolveLexicalVar(st, rule.id, slug);
          ownerId = resolved?.ownerId ?? null;
          def = resolved?.def ?? null;
        }
        if (!ownerId || !def) {
          pushWorldDebug(this.w, { code: "not-found", entity: rule.id, rule: rule.key, var: slug, reason: `no variable 'var:${slug}' in scope` });
          continue;
        }

        const auth = canRuleWriteTarget(this.w, st, rule.id, author, ownerId);
        if (!auth.ok) {
          pushWorldDebug(this.w, { code: "rights", entity: rule.id, rule: rule.key, target: ownerId, var: slug, reason: auth.reason });
          continue;
        }

        const actors = def.per === "person"
          ? this._resolveRecipients(st, ev, act, ctx, { allowSaved: def.keep === "world", gateEntityId: rule.id })
          : [null];
        let halted = false;
        for (const scopeActor of actors) {
          if (!chargeWork()) { halted = true; break; }
          const cur = this._readVarValue(st, ownerId, slug, def, scopeActor);
          let nextVal = cur;
          if (op === "set") {
            nextVal = evalVal(act, "to", "toExpr");
          } else if (op === "add") {
            const delta = act.by !== undefined || act.byExpr !== undefined ? evalVal(act, "by", "byExpr") : 1;
            if (typeof delta !== "number" || !Number.isFinite(delta)) {
              throw new ExprError("type", `add.by must be a finite number, got ${typeof delta}`);
            }
            nextVal = (typeof cur === "number" ? cur : 0) + delta;
          } else if (op === "toggle") {
            nextVal = !cur;
          }
          const wr = this._writeVarValue(st, ownerId, slug, def, nextVal, { scopeActor, by: ev.by ?? null, now, rule });
          if (wr.changed) {
            cascaded.push({
              event: "changed",
              from: ownerId,
              thing: ownerId,
              by: ev.by ?? null,
              data: { var: slug, name: slug, ...(scopeActor ? { actor: scopeActor } : {}) },
              ts: now,
            });
          }
        }
        if (halted) break;
        continue;
      }

      if (op === "emit") {
        if (!chargeWork()) break;
        if (typeof act.event !== "string" || !act.event || RESERVED_EVENTS.has(act.event)) {
          pushWorldDebug(this.w, { code: "rights", entity: rule.id, rule: rule.key, reason: `cannot emit reserved event '${act.event}'` });
          continue;
        }
        const targetId = resolveTargetId(act.id);
        const auth = canRuleAccessEvent(this.w, st, rule.id, author, targetId, act.event, { mode: "emit" });
        if (!auth.ok) {
          pushWorldDebug(this.w, { code: "rights", entity: rule.id, rule: rule.key, target: targetId, reason: auth.reason });
          continue;
        }
        let data = {};
        if (act.data && typeof act.data === "object" && !Array.isArray(act.data)) {
          data = { ...act.data };
        }
        if (act.dataExpr !== undefined) {
          if (typeof act.dataExpr === "string") {
            const evData = this._eval(act.dataExpr, ctx);
            if (evData && typeof evData === "object" && !Array.isArray(evData)) data = { ...data, ...evData };
            else data = { ...data, value: evData };
          } else if (act.dataExpr && typeof act.dataExpr === "object" && !Array.isArray(act.dataExpr)) {
            for (const [dk, dv] of Object.entries(act.dataExpr)) {
              data[dk] = this._eval(dv, ctx);
            }
          }
        }
        cascaded.push({
          event: act.event,
          from: targetId,
          thing: targetId === "@world" ? null : targetId,
          by: ev.by ?? null,
          data,
          ts: now,
        });
        continue;
      }

      if (op === "start" || op === "stop" || op === "pause" || op === "restart" || op === "play" || op === "seek") {
        if (!chargeWork()) break;
        const targetId = resolveTargetId(act.id);
        const tlSlug = typeof act.timeline === "string" ? identToSlug(act.timeline) : null;
        const timerSlug = typeof act.timer === "string" ? identToSlug(act.timer) : null;
        if (!tlSlug && !timerSlug) {
          if (op === "play" && st.entities?.[targetId]?.c?.instrument) {
            const auth = canRuleWriteTarget(this.w, st, rule.id, author, targetId);
            if (!auth.ok) {
              pushWorldDebug(this.w, { code: "rights", entity: rule.id, rule: rule.key, target: targetId, reason: auth.reason });
              continue;
            }
            const instCfg = instrumentConfig(st.entities[targetId].c.instrument);
            const rawNote = (act.note !== undefined || act.noteExpr !== undefined)
              ? evalVal(act, "note", "noteExpr")
              : DEFAULT_PLAY_NOTE;
            const noteNum = typeof rawNote === "number" && Number.isFinite(rawNote) ? rawNote : DEFAULT_PLAY_NOTE;
            const snapped = snapNoteToScale(noteNum, instCfg.scale, instCfg.rootNote);
            const rawVel = (act.velocity !== undefined || act.velocityExpr !== undefined)
              ? evalVal(act, "velocity", "velocityExpr")
              : 0.8;
            const velocity = typeof rawVel === "number" && Number.isFinite(rawVel) ? Math.max(0, Math.min(1, rawVel)) : 0.8;
            const payload = { id: targetId, note: snapped, velocity, phase: "on", by: ev.by ?? null, from: rule.id, rule: rule.key, ts: Math.floor(now) };
            if (typeof this.onNote === "function") this.onNote(payload);
            this.w?.onNote?.(payload);
          }
          continue;
        }
        const auth = canRuleWriteTarget(this.w, st, rule.id, author, targetId);
        if (!auth.ok) {
          pushWorldDebug(this.w, { code: "rights", entity: rule.id, rule: rule.key, target: targetId, reason: auth.reason });
          continue;
        }
        if (tlSlug && this.timelines) {
          const atVal = op === "seek" ? evalVal(act, "at", "atExpr") : undefined;
          this.timelines.control(targetId, tlSlug, op, { at: atVal }, now);
        } else if (timerSlug && this.timers) {
          this.timers.control(targetId, timerSlug, op, now);
        }
        continue;
      }

      if (op === "go") {
        if (!chargeWork()) break;
        const targetId = resolveTargetId(act.id);
        const auth = canRuleWriteTarget(this.w, st, rule.id, author, targetId);
        if (!auth.ok) {
          pushWorldDebug(this.w, { code: "rights", entity: rule.id, rule: rule.key, target: targetId, reason: auth.reason });
          continue;
        }
        const stopName = evalVal(act, "to", "toExpr");
        if (typeof stopName === "string" && stopName && this.stops) {
          this.stops.go(targetId, stopName, now, { by: ev.by ?? null });
        }
        continue;
      }

      if (op === "tag" || op === "untag" || op === "clear-tags") {
        const recipients = this._resolveRecipients(st, ev, act, ctx, { gateEntityId: rule.id });
        const tagVal = act.tag !== undefined || act.tagExpr !== undefined ? evalVal(act, "tag", "tagExpr") : null;
        const canRemove = (_t, setter) =>
          !setter || setter === author || (author && (R.isOwner(roleOf(st, author)) || effective(st, author)?.can?.editWorld === true));
        let halted = false;
        for (const actorId of recipients) {
          if (!chargeWork()) { halted = true; break; }
          if (op === "clear-tags") {
            clearPersonTags(this.w?.play, actorId, { canRemove });
          } else if (op === "untag") {
            if (typeof tagVal === "string") removePersonTag(this.w?.play, actorId, tagVal, { by: ev.by ?? null, ts: now, canRemove });
          } else {
            if (typeof tagVal === "string") setPersonTag(this.w?.play, actorId, tagVal, { by: ev.by ?? null, ts: now, setter: author });
          }
        }
        if (halted) break;
        continue;
      }

      if (op === "tell") {
        const rawText = evalVal(act, "text", "textExpr");
        if (typeof rawText !== "string") {
          throw new ExprError("type", `tell text must be a string, got ${rawText === null ? "null" : Array.isArray(rawText) ? "list" : typeof rawText} (use str(...) to convert)`);
        }
        const recipients = this._resolveRecipients(st, ev, act, ctx, { gateEntityId: rule.id });
        let halted = false;
        for (const actorId of recipients) {
          if (!chargeWork()) { halted = true; break; }
          if (!this._allowTell(author, actorId, now)) {
            pushWorldDebug(this.w, {
              code: "rate",
              entity: rule.id,
              rule: rule.key,
              target: actorId,
              reason: `tell rate limit (${MAX_TELLS_PER_SEC}/s per recipient) exceeded`,
            });
            continue;
          }
          const msg = { type: "tell", text: rawText, from: rule.id, rule: rule.key, ts: Math.floor(now) };
          if (this.w?.presence) {
            inboxPush(this.w.presence, actorId, msg);
          }
          if (typeof this.onTell === "function") {
            this.onTell(actorId, msg);
          } else if (typeof this.w?.toActor === "function") {
            this.w.toActor(actorId, msg);
          }
        }
        if (halted) break;
        continue;
      }

      if (op === "score") {
        const boardSlug = typeof act.board === "string" ? identToSlug(act.board) : null;
        const boardDef = boardSlug ? st.entities?.["@world"]?.c?.[`leaderboard:${boardSlug}`] : null;
        if (!boardSlug || !boardDef) {
          pushWorldDebug(this.w, { code: "not-found", entity: rule.id, rule: rule.key, reason: `no @world.leaderboard:${boardSlug ?? ""}` });
          continue;
        }
        const auth = canRuleWriteTarget(this.w, st, rule.id, author, "@world");
        if (!auth.ok) {
          pushWorldDebug(this.w, { code: "rights", entity: rule.id, rule: rule.key, target: "@world", reason: auth.reason });
          continue;
        }
        const val = evalVal(act, "value", "valueExpr");
        if (typeof val !== "number" || !Number.isFinite(val)) {
          throw new ExprError("type", `score value must be a finite number, got ${typeof val}`);
        }
        const recipients = this._resolveRecipients(st, ev, act, ctx, { gateEntityId: rule.id });
        let halted = false;
        for (const actorId of recipients) {
          if (!chargeWork()) { halted = true; break; }
          const sr = recordScore(this.w?.play, boardSlug, boardDef, actorId, val, now);
          if (sr.changed) this.w?.playValues?.markDirty?.("world", null);
        }
        if (halted) break;
        continue;
      }

      if (op === "list") {
        const slug = typeof act.var === "string" ? identToSlug(act.var) : null;
        if (!slug) continue;
        let ownerId, def;
        if (act.id !== undefined) {
          ownerId = resolveTargetId(act.id);
          def = readVarDef(st.entities?.[ownerId]?.c?.[`var:${slug}`]);
        } else {
          const resolved = resolveLexicalVar(st, rule.id, slug);
          ownerId = resolved?.ownerId ?? null;
          def = resolved?.def ?? null;
        }
        if (!ownerId || !def || def.type !== "list") {
          pushWorldDebug(this.w, { code: "not-found", entity: rule.id, rule: rule.key, var: slug, reason: `no list variable 'var:${slug}' in scope` });
          continue;
        }
        const auth = canRuleWriteTarget(this.w, st, rule.id, author, ownerId);
        if (!auth.ok) {
          pushWorldDebug(this.w, { code: "rights", entity: rule.id, rule: rule.key, target: ownerId, var: slug, reason: auth.reason });
          continue;
        }
        const actors = def.per === "person"
          ? this._resolveRecipients(st, ev, act, ctx, { allowSaved: def.keep === "world", gateEntityId: rule.id })
          : [null];
        let halted = false;
        for (const scopeActor of actors) {
          if (!chargeWork()) { halted = true; break; }
          const cur = this._readVarValue(st, ownerId, slug, def, scopeActor);
          const arr = Array.isArray(cur) ? [...cur] : [];
          if (act.op === "clear") {
            arr.length = 0;
          } else if (act.op === "push") {
            const val = evalVal(act, "value", "valueExpr");
            if (arr.length >= 64) {
              pushWorldDebug(this.w, { code: "bounds", entity: rule.id, rule: rule.key, var: slug, reason: "list push exceeds 64 items" });
              continue;
            }
            arr.push(val);
          } else if (act.op === "set") {
            const idx = evalVal(act, "index", "indexExpr");
            const val = evalVal(act, "value", "valueExpr");
            if (!Number.isInteger(idx) || idx < 0 || idx >= arr.length) {
              pushWorldDebug(this.w, { code: "bounds", entity: rule.id, rule: rule.key, var: slug, reason: `list set index ${idx} out of range (0..${arr.length - 1})` });
              continue;
            }
            arr[idx] = val;
          } else if (act.op === "remove") {
            if (act.index !== undefined || act.indexExpr !== undefined) {
              const idx = evalVal(act, "index", "indexExpr");
              if (Number.isInteger(idx) && idx >= 0 && idx < arr.length) arr.splice(idx, 1);
            } else {
              const val = evalVal(act, "value", "valueExpr");
              const i = arr.indexOf(val);
              if (i >= 0) arr.splice(i, 1);
            }
          }
          const wr = this._writeVarValue(st, ownerId, slug, def, arr, { scopeActor, by: ev.by ?? null, now, rule });
          if (wr.changed) {
            cascaded.push({
              event: "changed",
              from: ownerId,
              thing: ownerId,
              by: ev.by ?? null,
              data: { var: slug, name: slug, ...(scopeActor ? { actor: scopeActor } : {}) },
              ts: now,
            });
          }
        }
        if (halted) break;
        continue;
      }
    }

    return { ran: true, cascaded };
  }

  /** Execute an arbitrary list of actions (used by StateMachineEngine enter/leave hooks) safely on the active budget. */
  runActions(st, { id, comp, key, inputs, actions }, ev, now) {
    if (!Array.isArray(actions) || actions.length === 0) return { ran: false, cascaded: [] };
    const fakeRule = { id, comp, key, def: { inputs, do: actions } };
    const author = this._authorOf(id, comp);
    const budget = this._activeBudget ?? { used: 0, max: MAX_RULE_EVALS, capped: false };
    try {
      const res = this._executeRule(st, fakeRule, author, ev ?? { event: "state", from: id, by: null, data: {}, ts: now }, now, budget);
      if (res.cascaded?.length) {
        for (const cev of res.cascaded) {
          this.w.emitEvent?.(cev);
        }
      }
      return res;
    } catch (err) {
      pushWorldDebug(this.w, {
        code: err instanceof ExprError ? err.code : "error",
        entity: id,
        rule: key,
        reason: String(err?.message ?? err),
      });
      return { ran: false, cascaded: [] };
    }
  }

  /** ONE unified BFS queue and ONE shared work budget for all engines (rules, state machines, stops, etc.).
   *  Events emitted while running enqueue onto the active queue at `activeDepth + 1` under the SAME budget. */
  onEvent(rootEv) {
    if (!rootEv || typeof rootEv !== "object") return { firings: 0, evals: 0, work: 0, capped: false };
    if (this._running && this._activeQueue) {
      const nextDepth = this._activeDepth + 1;
      if (nextDepth >= MAX_CASCADE_DEPTH) {
        if (this._activeBudget && !this._activeBudget.capped) {
          this._activeBudget.capped = true;
          pushWorldDebug(this.w, {
            code: "depth",
            entity: rootEv.from ?? null,
            reason: `cascade depth cap (${MAX_CASCADE_DEPTH}) reached for event '${rootEv.event}'`,
          });
        }
        return { firings: 0, evals: 0, work: this._activeBudget?.used ?? 0, capped: true, queued: false };
      }
      this._activeQueue.push({ ev: rootEv, depth: nextDepth });
      return { firings: 0, evals: 0, work: this._activeBudget?.used ?? 0, capped: false, queued: true };
    }

    this._running = true;
    const queue = [{ ev: rootEv, depth: 0 }];
    const presentCount = Object.keys(this.w?.presence?.bodies ?? {}).length;
    const budget = { used: 0, max: MAX_RULE_EVALS + 4 * presentCount, capped: false };
    this._activeQueue = queue;
    this._activeDepth = 0;
    this._activeBudget = budget;
    let firings = 0;
    let evals = 0;

    try {
      while (queue.length > 0 && budget.used < budget.max) {
        const { ev, depth } = queue.shift();
        this._activeDepth = depth;
        const st = this.w?.state?.();
        if (!st?.entities) continue;
        const now = Number.isFinite(ev.ts) ? ev.ts : (this.w?.now?.() ?? Date.now());

        // 1. Dispatch to StateMachineEngine inside the SAME unified queue & budget!
        if (this.stateMachines) {
          try {
            this.stateMachines.onEvent(ev, budget);
          } catch (err) {
            pushWorldDebug(this.w, {
              code: err instanceof ExprError ? err.code : "error",
              entity: ev.from ?? null,
              reason: `state-machine error: ${String(err?.message ?? err)}`,
            });
          }
        }
        if (budget.used >= budget.max) break;

        // 2. Dispatch to matching rules (cheap `from` check BEFORE author lookup!)
        const candidates = this._rulesForEvent(st, ev.event);
        for (const rule of candidates) {
          const { id: ruleId, comp: ruleComp, key: ruleKey, def: ruleDef } = rule;
          const m = matchWhenClause(this.w, st, ruleId, ruleComp, ruleKey, () => this._authorOf(ruleId, ruleComp), ruleDef.when, ev);
          if (!m.matched) continue;
          if (budget.used >= budget.max) {
            if (!budget.capped) {
              budget.capped = true;
              pushWorldDebug(this.w, {
                code: "depth",
                entity: rule.id,
                rule: rule.key,
                reason: `rule work budget (${budget.max}) reached for root event '${rootEv.event}'`,
              });
            }
            break;
          }
          evals++;
          budget.used++;
          let res;
          try {
            res = this._executeRule(st, rule, m.author, ev, now, budget);
          } catch (err) {
            pushWorldDebug(this.w, {
              code: err instanceof ExprError ? err.code : "error",
              entity: rule.id,
              rule: rule.key,
              reason: String(err?.message ?? err),
            });
            continue;
          }
          if (res.ran) firings++;
          if (res.cascaded?.length) {
            if (depth + 1 >= MAX_CASCADE_DEPTH) {
              if (!budget.capped) {
                budget.capped = true;
                pushWorldDebug(this.w, {
                  code: "depth",
                  entity: rule.id,
                  rule: rule.key,
                  reason: `cascade depth cap (${MAX_CASCADE_DEPTH}) reached for root event '${rootEv.event}'`,
                });
              }
            } else {
              for (const cev of res.cascaded) {
                queue.push({ ev: cev, depth: depth + 1 });
              }
            }
          }
          if (budget.used >= budget.max) {
            if (!budget.capped && (queue.length > 0 || rule !== candidates[candidates.length - 1])) {
              budget.capped = true;
              pushWorldDebug(this.w, {
                code: "depth",
                entity: rule.id,
                rule: rule.key,
                reason: `rule work budget (${budget.max}) reached for root event '${rootEv.event}'`,
              });
            }
            break;
          }
        }
      }
    } catch (err) {
      pushWorldDebug(this.w, {
        code: "error",
        entity: rootEv.from ?? null,
        reason: `rule engine caught unexpected error: ${String(err?.message ?? err)}`,
      });
    } finally {
      this._running = false;
      this._activeQueue = null;
      this._activeDepth = 0;
      this._activeBudget = null;
    }
    return { firings, evals, work: budget.used, capped: budget.capped };
  }
}
