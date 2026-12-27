// shared/rules.js — rule:<k> and timer:<k> validation, single read/write auth helper,
// world_debug ring buffer, TimerEngine (One Clock), and budgeted BFS RuleEngine.
// Pure JS: zero Node/DOM dependencies.

import { isEntityId, isIdentity, jcs, utf8Len } from "./protocol/fold.js";
import * as R from "./protocol/roles.js";
import * as C from "./protocol/consent.js";
import { worldPose } from "./protocol/sim-layer.js";
import { creatorOf, effective, madeBy, roleOf } from "./protocol/authority/rights.js";
import { inboxPush } from "./protocol/authority/body-consent.js";
import { scriptDefaults } from "./protocol/authority/scripts.js";
import { MAX_LIST_ITEMS, MAX_TEXT_BYTES } from "./play.js";
import { readVarDef, defaultStartOf, validateVarValue } from "./vars.js";
import { getPersonTags, setPersonTag, removePersonTag, clearPersonTags, matchesWho, isValidTag, isValidTagPattern } from "./tags.js";
import {
  MIN_TIMER_SECONDS, MIN_REPEAT_SECONDS, MAX_TIMER_SECONDS,
  createClock, startClock, stopClock, resetClock,
  clockElapsed, clockRemaining, clockProgress, advanceClock,
} from "./play-clock.js";
import {
  deepEqual, identToSlug, lexicalRootOf, parseExpr, validateExpr, evalExpr,
} from "./expr.js";
import { readLeverValue } from "./lever.js";
import { instrumentConfig, snapNoteToScale, DEFAULT_PLAY_NOTE } from "./instrument.js";

export const SLUG_KEY_RE = /^[a-z][a-z0-9-]{0,31}$/;
export const MAX_RULES_PER_ENTITY = 64;
export const MAX_TIMERS_PER_ENTITY = 32;
export const MAX_WHEN_CLAUSES = 8;
export const MAX_INPUTS = 8;
export const MAX_DO_ACTIONS = 16;
export const MAX_CASCADE_DEPTH = 8;
export const MAX_RULE_FIRINGS = 256;
export const MAX_WORLD_DEBUG = 64;
export const MAX_DELAYED_PER_ENTITY = 64;

const ALLOWED_RULE_KEYS = new Set(["order", "when", "inputs", "if", "do", "enabled"]);
const ALLOWED_TIMER_KEYS = new Set(["seconds", "repeat", "auto", "keep"]);
const ALLOWED_DO_OPS = new Set([
  "set", "add", "toggle", "shuffle", "list", "draw", "emit",
  "timer", "start", "stop", "pause", "restart", "play", "seek", "go",
  "tag", "untag", "clear-tags",
  "tell", "move", "push", "reset",
]);
const EXPR_PAIR_FIELDS = [
  ["to", "toExpr"],
  ["value", "valueExpr"],
  ["by", "byExpr"],
  ["text", "textExpr"],
  ["index", "indexExpr"],
  ["data", "dataExpr"],
  ["velocity", "velocityExpr"],
  ["from", "fromExpr"],
  ["for", "forExpr"],
  ["fromFor", "fromForExpr"],
  ["tag", "tagExpr"],
  ["at", "atExpr"],
  ["note", "noteExpr"],
];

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

/** Whether `actor` may edit `targetId` under `st` (respects owner, build, editOthers). */
export function canEditThing(w, st, actor, targetId) {
  if (!actor || !st?.entities) return false;
  const role = roleOf(st, actor);
  if (R.isOwner(role)) return true;
  if (targetId === "@world") return false;
  const eff = effective(st, actor);
  if (!eff?.can?.build) return false;
  const creator = w ? madeBy(w, targetId) : null;
  if (creator && creator !== actor && !eff?.can?.editOthers) return false;
  return true;
}

/** Single read-authorization helper for `var:<varName>` on `targetEntityId`.
 *  Allowed iff:
 *    - `seenBy === "everyone"`, OR
 *    - same `lexicalRootOf` object (not across `socket` or `plot`), OR
 *    - `targetEntityId === "@world"` && `seenBy === "nobody"` → author must be `owner`, OR
 *    - `canEditThing(w, st, author, targetEntityId)`. */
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

/** Lexical var lookup stopping at `socket` / `plot` boundaries: self → lexicalRootOf(self) → @world. */
export function resolveLexicalVar(st, entityId, slug) {
  const comp = `var:${slug}`;
  const check = (ownerId) => {
    const raw = st?.entities?.[ownerId]?.c?.[comp];
    if (raw && typeof raw === "object" && !Array.isArray(raw)) {
      return { ownerId, comp, raw, def: readVarDef(raw) };
    }
    return null;
  };
  const direct = check(entityId);
  if (direct) return direct;
  if (entityId && entityId !== "@world") {
    const root = lexicalRootOf(st, entityId);
    if (root && root !== entityId) {
      const onRoot = check(root);
      if (onRoot) return onRoot;
    }
    const onWorld = check("@world");
    if (onWorld) return onWorld;
  }
  return null;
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
      return { code: "schema", reason: `${at}: unknown key '${k}'`, fix: "allowed keys: seconds, repeat, auto, keep" };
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
  if (v.keep !== undefined && v.keep !== "live" && v.keep !== "world") {
    return { code: "shape", reason: `${at}.keep must be 'live' or 'world'`, fix: "set keep to 'live' or 'world'" };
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
      return { code: "schema", reason: `${at}: unknown key '${k}'`, fix: "allowed keys: order, when, inputs, if, do, enabled" };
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

  // when: WhenClause | WhenClause[] (1..8)
  const badWhen = checkWhenClauses(`${at}.when`, v.when);
  if (badWhen) return badWhen;

  // inputs?: 0..8 entries
  const badInputs = checkRuleInputs(`${at}.inputs`, v.inputs);
  if (badInputs) return badInputs;

  // if?: expression
  if (v.if !== undefined) {
    if (typeof v.if !== "string") {
      return { code: "shape", reason: `${at}.if must be an expression string`, fix: "e.g. 'score >= 3'" };
    }
    const res = validateExpr(v.if, { mode: "rule" });
    if (!res.ok) return { code: res.code, reason: `${at}.if: ${res.reason}`, fix: res.fix };
  }

  // do: 1..16 actions
  const badDo = checkDoActions(`${at}.do`, v.do, { required: true });
  if (badDo) return badDo;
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
    if (cl.from !== undefined && (typeof cl.from !== "string" || !cl.from)) {
      return { code: "shape", reason: `${at}[${i}].from must be a non-empty string`, fix: "e.g. '@self', '@world', or an entity id" };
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
    return { code: "shape", reason: `${at} must be an object`, fix: "e.g. {a: 'lever-a'}" };
  }
  const keys = Object.keys(inputs);
  if (keys.length > MAX_INPUTS) {
    return { code: "bounds", reason: `${at} holds ${keys.length} entries (max ${MAX_INPUTS})`, fix: `keep inputs to at most ${MAX_INPUTS}` };
  }
  for (const ik of keys) {
    const iv = inputs[ik];
    if (iv && typeof iv === "object" && !Array.isArray(iv) && typeof iv.expr === "string") {
      const res = validateExpr(iv.expr, { mode: "rule" });
      if (!res.ok) return { code: res.code, reason: `${at}.${ik}: ${res.reason}`, fix: res.fix };
    }
  }
  return null;
}

export function checkDoActions(at, list, { required = false } = {}) {
  if (list === undefined) {
    return required ? { code: "shape", reason: `${at} must be an array of 1–${MAX_DO_ACTIONS} actions`, fix: "add at least one action to do" } : null;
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
    for (const [litKey, exprKey] of EXPR_PAIR_FIELDS) {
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
    if (act.do === "tell" && typeof act.text === "string" && utf8Len(act.text) > MAX_TEXT_BYTES) {
      return { code: "bounds", reason: `${at}[${i}].text exceeds ${MAX_TEXT_BYTES} bytes`, fix: "shorten the message" };
    }
    if (act.do === "tag" && typeof act.tag === "string" && act.op !== "remove" && !isValidTag(act.tag)) {
      return { code: "shape", reason: `${at}[${i}].tag '${act.tag}' is not a valid tag`, fix: "e.g. 'it' or 'team:red'" };
    }
    if ((act.do === "untag" || (act.do === "tag" && act.op === "remove")) && typeof act.tag === "string" && !isValidTagPattern(act.tag)) {
      return { code: "shape", reason: `${at}[${i}].tag '${act.tag}' is not a valid tag pattern`, fix: "e.g. 'it' or 'team:*'" };
    }
    if (act.do === "go") {
      if (act.to === undefined && act.toExpr === undefined) {
        return { code: "shape", reason: `${at}[${i}] (go) needs 'to' (stop slug) or 'toExpr'`, fix: "e.g. {do: 'go', to: 'top'} or {do: 'go', toExpr: 'nextStop'}" };
      }
      if (act.to !== undefined && (typeof act.to !== "string" || !SLUG_KEY_RE.test(act.to))) {
        return { code: "shape", reason: `${at}[${i}].to '${act.to}' must be a stop slug`, fix: "e.g. to: 'top'" };
      }
    }
  }
  return null;
}

/** Shared static rights check for expressions, inputs, and action arrays (used by rule:<k> and state-machine:<k>). */
export function checkExprAndActionsRights(w, st, id, at, author, { exprs = [], inputs = null, actions = [] } = {}) {
  const checkExprStatic = (src) => {
    if (typeof src !== "string") return null;
    const res = validateExpr(src, { mode: "rule" });
    if (!res.ok) return null;
    for (const wv of res.refs.worldVars) {
      const r = canRuleReadVar(w, st, id, author, "@world", wv);
      if (!r.ok) return { code: "rights", reason: `${at}: ${r.reason}`, fix: "only the owner or same-object rules may read restricted variables" };
    }
    for (const call of res.refs.varOfCalls) {
      if (call.staticRef && call.staticName) {
        const targetId = call.staticRef === "@self" ? id : call.staticRef;
        if (!targetId.startsWith("@") || targetId === "@world") {
          const r = canRuleReadVar(w, st, id, author, targetId, call.staticName);
          if (!r.ok) return { code: "rights", reason: `${at}: ${r.reason}`, fix: "only editors of the target or same-object rules may read private variables" };
        }
      }
    }
    return null;
  };
  for (const src of exprs) {
    const bad = checkExprStatic(src);
    if (bad) return bad;
  }
  if (inputs && typeof inputs === "object") {
    for (const iv of Object.values(inputs)) {
      if (iv && typeof iv === "object" && typeof iv.expr === "string") {
        const bad = checkExprStatic(iv.expr);
        if (bad) return bad;
      }
    }
  }
  for (const act of Array.isArray(actions) ? actions : []) {
    if (!act || typeof act !== "object") continue;
    for (const [, exprKey] of EXPR_PAIR_FIELDS) {
      if (typeof act[exprKey] === "string") {
        const bad = checkExprStatic(act[exprKey]);
        if (bad) return bad;
      }
    }
    const targets = [];
    const tSpec = act.target ?? act.id;
    if (typeof tSpec === "string" && tSpec !== "self" && tSpec !== "@self" && tSpec !== "@thing" && tSpec !== "@by") {
      targets.push(tSpec.includes("/") ? tSpec.split("/")[0] : tSpec);
    }
    if (Array.isArray(act.ids)) {
      for (const tid of act.ids) {
        if (typeof tid === "string" && tid !== "self" && tid !== "@self" && tid !== "@thing") targets.push(tid);
      }
    }
    if (["set", "add", "toggle", "shuffle", "list"].includes(act.do) && typeof act.var === "string" && targets.length === 0) {
      const resolved = resolveLexicalVar(st, id, act.var);
      if (resolved && resolved.ownerId !== id) targets.push(resolved.ownerId);
    }
    if (act.do === "draw" && typeof act.to === "string" && targets.length === 0) {
      const resolved = resolveLexicalVar(st, id, act.to);
      if (resolved && resolved.ownerId !== id) targets.push(resolved.ownerId);
    }
    if (act.do !== "emit" && act.do !== "tell" && act.do !== "move" && act.do !== "tag" && act.do !== "untag" && act.do !== "clear-tags") {
      for (const tid of targets) {
        const r = canRuleWriteTarget(w, st, id, author, tid);
        if (!r.ok) return { code: "rights", reason: `${at}: ${r.reason}`, fix: "you may only write targets on the same object or things you can edit" };
      }
    }
  }
  return null;
}

/** Static write-time authorization check for `rule:<k>` reads and writes.
 *  Uses the exact same `canRuleReadVar` / `canRuleWriteTarget` helpers as runtime. */
export function checkRuleRights(w, st, id, comp, v, author) {
  if (!v || typeof v !== "object" || Array.isArray(v)) return null;
  return checkExprAndActionsRights(w, st, id, `${id}.${comp}`, author, {
    exprs: typeof v.if === "string" ? [v.if] : [],
    inputs: v.inputs,
    actions: v.do,
  });
}

// ── TimerEngine (One Clock) ──────────────────────────────────────────────────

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

  _saveClock(addr, def, clock, now) {
    if (!this.w?.play) return;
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

  /** Start any `auto: true` timer that hasn't been initialized in `w.play` yet. */
  syncAuto(now = this.w?.now?.() ?? Date.now()) {
    const st = this.w?.state?.();
    if (!st?.entities || !this.w?.play) return;
    for (const [id, ent] of Object.entries(st.entities)) {
      for (const [comp, raw] of Object.entries(ent.c ?? {})) {
        if (!comp.startsWith("timer:") || !raw || typeof raw !== "object") continue;
        if (raw.auto !== true) continue;
        const slug = comp.slice(6);
        const addr = this._addr(id, slug);
        if (this.w.play.get(addr, null)) continue;
        const clk = startClock(createClock(raw.seconds, { repeat: !!raw.repeat }), now);
        this._saveClock(addr, raw, clk, now);
      }
    }
  }

  /** Control a timer (`start`, `stop`, `pause`, `reset`, `restart`). */
  control(entityId, slug, op, now = this.w?.now?.() ?? Date.now()) {
    const st = this.w?.state?.();
    const found = this._getOrCreateClock(st, entityId, slug);
    if (!found) return null;
    const { clock, def, addr } = found;
    let next = clock;
    if (op === "start") next = startClock(clock, now);
    else if (op === "stop" || op === "pause") next = stopClock(clock, now);
    else if (op === "reset") next = resetClock(clock, now, { auto: false });
    else if (op === "restart") next = resetClock(clock, now, { auto: true });
    this._saveClock(addr, def, next, now);
    return next;
  }

  /** Read `{ left, elapsed, running, progress }` for `expr.js`. */
  readTimer(entityId, slug, now = this.w?.now?.() ?? Date.now()) {
    const st = this.w?.state?.();
    if (!st?.entities) return null;
    // Resolve timer lexically: entityId -> lexicalRootOf(entityId) -> @world
    const tryId = (eid) => {
      const def = this._defOf(st, eid, slug);
      if (!def) return null;
      const addr = this._addr(eid, slug);
      const clk = this.w?.play?.getValue?.(addr, null) ?? createClock(def.seconds, { repeat: !!def.repeat });
      return {
        left: clockRemaining(clk, now),
        elapsed: clockElapsed(clk, now),
        running: !!clk.running,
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

  /** Advance all running timers at `now` (ms), update `w.play`, and emit `done { key }` events. */
  step(now = this.w?.now?.() ?? Date.now()) {
    const st = this.w?.state?.();
    if (!st?.entities || !this.w?.play) return [];
    const firedEvents = [];
    const ids = Object.keys(st.entities).sort((a, b) => (st.entities[a].born ?? 0) - (st.entities[b].born ?? 0) || a.localeCompare(b));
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
          this._saveClock(addr, def, clk, now);
        }
        if (!clk || !clk.running) continue;
        const adv = advanceClock(clk, now);
        if (adv.clock !== clk) {
          this._saveClock(addr, def, adv.clock, now);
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

// ── RuleEngine (Deterministic, Budgeted, BFS Cascade) ────────────────────────

export class RuleEngine {
  constructor(w, opts = {}) {
    this.w = w;
    this.timers = opts.timers ?? null;
    this.timelines = opts.timelines ?? null;
    this.stateMachines = opts.stateMachines ?? null;
    this.stops = opts.stops ?? null;
    this.onTell = opts.onTell ?? null;
    this.onNote = opts.onNote ?? null;
    this.onMoveBody = opts.onMoveBody ?? null;
    this.onPush = opts.onPush ?? null;
    this.random = opts.random ?? null;

    this._budgetLog = []; // { ts, author } rolling 1-hour window for log-writing rule actions
    this._delayed = []; // { fireAt, entityId, ev }
    this._running = false;
    this._pendingRoot = [];
  }

  /** Rule author: who last wrote `rule:<k>` on `entityId` (falls back to entity creator). */
  _authorOf(entityId, comp) {
    return creatorOf(this.w, entityId, comp)?.rights ?? madeBy(this.w, entityId) ?? null;
  }

  /** Check and charge `script-settings.budget` for a log-writing action (`push` dynamic / pose `reset`). */
  _chargeBudget(st, now, entityId, ruleKey, author, action) {
    const cfgRaw = st?.entities?.["@world"]?.c?.["script-settings"];
    const defaults = scriptDefaults();
    if (cfgRaw?.run === false) {
      pushWorldDebug(this.w, {
        code: "budget",
        entity: entityId,
        rule: ruleKey,
        author,
        action,
        reason: "@world.script-settings.run is false",
      });
      return false;
    }
    const worldLimit = Number.isFinite(cfgRaw?.budget) ? cfgRaw.budget : defaults.budget;
    const cutoff = now - 3_600_000;
    while (this._budgetLog.length && this._budgetLog[0].ts <= cutoff) this._budgetLog.shift();
    if (this._budgetLog.length >= worldLimit) {
      pushWorldDebug(this.w, {
        code: "budget",
        entity: entityId,
        rule: ruleKey,
        author,
        action,
        reason: `world script-settings.budget (${worldLimit}/hr) exhausted`,
      });
      return false;
    }
    this._budgetLog.push({ ts: now, author: author ?? null });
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

  /** Write a variable's value into `w.play` (and mark dirty if `keep: "world"`), returning `{ changed, value }`. */
  _writeVarValue(st, ownerId, slug, def, value, { scopeActor = null, by = null, now } = {}) {
    if (!def || !this.w?.play) return { changed: false, value: null };
    // Clamp numeric values to min/max if defined (per spec: clamped numeric add/set? Let's validate & clamp numbers cleanly)
    let val = value;
    if (def.type === "int" && typeof val === "number" && Number.isFinite(val)) {
      val = Math.round(val);
    }
    if ((def.type === "number" || def.type === "int") && typeof val === "number" && Number.isFinite(val)) {
      if (def.min !== undefined && val < def.min) val = def.min;
      if (def.max !== undefined && val > def.max) val = def.max;
    }
    const bad = validateVarValue(def, val, st);
    if (bad) return { changed: false, error: bad };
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

  /** Resolve recipient actors for `for` selector (`"@by" | "everyone" | "inside:<ref>" | "tag:<tag>" | personId`). */
  _resolveRecipients(st, ev, act, exprCtx) {
    let sel = act.forExpr !== undefined ? evalExpr(act.forExpr, exprCtx) : (act.for ?? "@by");
    if (sel === null || sel === undefined) return [];
    if (Array.isArray(sel)) return sel.filter((x) => typeof x === "string" && isIdentity(x));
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
      const all = this._resolveRecipients(st, ev, { for: "everyone" }, exprCtx);
      return all.filter((id) => matchesWho(`tag:${pat}`, roleOf(st, id), getPersonTags(this.w?.play, id)));
    }
    if (isIdentity(sel)) return [sel];
    return [];
  }

  /** Collect all enabled rules sorted deterministically: order asc -> entity born asc -> key lex. */
  _sortedRules(st) {
    const list = [];
    for (const [id, ent] of Object.entries(st?.entities ?? {})) {
      const born = Number.isInteger(ent.born) ? ent.born : 0;
      for (const [comp, raw] of Object.entries(ent.c ?? {})) {
        if (!comp.startsWith("rule:") || !raw || typeof raw !== "object" || Array.isArray(raw)) continue;
        if (raw.enabled === false) continue;
        const key = comp.slice(5);
        const order = Number.isInteger(raw.order) ? raw.order : 0;
        list.push({ id, comp, key, order, born, def: raw });
      }
    }
    list.sort((a, b) => (a.order - b.order) || (a.born - b.born) || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
    return list;
  }

  /** Check whether a rule's `when` clause matches event `ev`. */
  _matchesWhen(st, rule, ev) {
    const clauses = Array.isArray(rule.def.when) ? rule.def.when : [rule.def.when];
    for (const cl of clauses) {
      if (!cl || typeof cl !== "object") continue;
      if (cl.on !== ev.event) continue;

      // Match `from`: defaults to rule's own entity (`@self`), unless event is `@world` lifecycle (`wake`/`join`/`gone`) and from is omitted
      const expectedFrom = cl.from === undefined || cl.from === "self" || cl.from === "@self"
        ? rule.id
        : cl.from;
      if (expectedFrom !== "*" && ev.from !== expectedFrom) continue;

      if (cl.action !== undefined && ev.data?.action !== cl.action) continue;
      if (cl.key !== undefined && ev.data?.key !== cl.key) continue;
      if (cl.var !== undefined && ev.data?.var !== cl.var) continue;
      if (cl.who !== undefined) {
        if (!ev.by) continue;
        const role = roleOf(st, ev.by);
        const tags = getPersonTags(this.w?.play, ev.by);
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
    const readVar = (targetId, slug) => {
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
      return this._readVarValue(st, resolved.ownerId, slug, resolved.def, ev.by);
    };

    const readVarOf = (ref, slug) => {
      const targetId = ref === "@self" || ref === "self" ? selfId : ref;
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
      return this._readVarValue(st, targetId, slug, def, ev.by);
    };

    const inputs = {};
    if (rule.def.inputs && typeof rule.def.inputs === "object") {
      for (const [k, v] of Object.entries(rule.def.inputs)) {
        inputs[k] = v;
      }
    }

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
      readTimer: (slug) => this.timers?.readTimer(selfId, slug, now) ?? null,
      readFsm: (slug) => this.stateMachines?.readFsm(selfId, slug) ?? null,
      readLever: (targetId) => readLeverValue(st, this.w?.play, targetId),
      posOf: (ref) => {
        const tid = ref === "@self" ? selfId : ref;
        if (typeof tid === "string" && this.w?.presence?.bodies?.[tid]?.at) {
          return this.w.presence.bodies[tid].at.slice();
        }
        if (typeof tid === "string" && st.entities?.[tid]) {
          return worldPose(st, tid)?.pos?.slice() ?? null;
        }
        return null;
      },
      random: this.random ?? (() => Math.random()),
      onDebug: (entry) => pushWorldDebug(this.w, entry),
    };
  }

  /** Execute one rule's `do` list sequentially; returns array of cascaded events. */
  _executeRule(st, rule, ev, now) {
    const author = this._authorOf(rule.id, rule.comp);
    const ctx = this._makeExprCtx(st, rule, author, ev, now);

    // Evaluate `inputs` expressions if any
    if (rule.def.inputs && typeof rule.def.inputs === "object") {
      for (const [k, v] of Object.entries(rule.def.inputs)) {
        if (v && typeof v === "object" && !Array.isArray(v) && typeof v.expr === "string") {
          ctx.inputs[k] = evalExpr(v.expr, ctx);
        }
      }
    }

    // Evaluate `if` guard
    if (typeof rule.def.if === "string") {
      const pass = evalExpr(rule.def.if, ctx);
      if (!pass) return { ran: false, cascaded: [] };
    }

    const cascaded = [];
    const resolveTargetId = (spec) => {
      if (spec === undefined || spec === null || spec === "self" || spec === "@self") return rule.id;
      if (spec === "@thing") return ev.thing ?? rule.id;
      return spec;
    };
    const evalVal = (act, litKey, exprKey) => {
      if (act[exprKey] !== undefined) return evalExpr(act[exprKey], ctx);
      return act[litKey];
    };

    for (const act of rule.def.do) {
      const op = act.do;

      if (op === "set" || op === "add" || op === "toggle" || op === "shuffle") {
        // Play field target (`{ do: "set", id?, field, to/toExpr }` or `{ do: "toggle", id?, field }`)
        if (typeof act.field === "string") {
          const targetId = resolveTargetId(act.target ?? act.id);
          const auth = canRuleWriteTarget(this.w, st, rule.id, author, targetId);
          if (!auth.ok) {
            pushWorldDebug(this.w, { code: "rights", entity: rule.id, rule: rule.key, target: targetId, reason: auth.reason });
            continue;
          }
          const addr = `${targetId}/${act.field}`;
          let nextVal;
          if (op === "toggle") {
            const cur = this.w.play.getValue(addr, null);
            nextVal = !cur;
          } else {
            nextVal = act.to !== undefined || act.toExpr !== undefined
              ? evalVal(act, "to", "toExpr")
              : evalVal(act, "value", "valueExpr");
          }
          const res = this.w.play.set(addr, nextVal, { actor: null, keep: "live", seenBy: "everyone", by: ev.by ?? null, ts: Math.floor(now) });
          if (res.changed) {
            cascaded.push({
              event: "changed",
              from: targetId,
              thing: targetId,
              by: ev.by ?? null,
              data: { field: act.field, value: res.entry.value },
              ts: now,
            });
          }
          continue;
        }

        // Variable target
        const slug = typeof act.var === "string" ? identToSlug(act.var) : null;
        if (!slug) continue;
        const explicitTarget = act.target ?? act.id;
        let ownerId, def;
        if (explicitTarget !== undefined) {
          ownerId = resolveTargetId(explicitTarget);
          def = readVarDef(st.entities?.[ownerId]?.c?.[`var:${slug}`]);
        } else {
          const resolved = resolveLexicalVar(st, rule.id, slug);
          ownerId = resolved?.ownerId ?? null;
          def = resolved?.def ?? null;
        }
        if (!ownerId || !def) continue;

        const auth = canRuleWriteTarget(this.w, st, rule.id, author, ownerId);
        if (!auth.ok) {
          pushWorldDebug(this.w, { code: "rights", entity: rule.id, rule: rule.key, target: ownerId, var: slug, reason: auth.reason });
          continue;
        }

        const actors = def.per === "person" ? this._resolveRecipients(st, ev, act, ctx) : [null];
        for (const scopeActor of actors) {
          const cur = this._readVarValue(st, ownerId, slug, def, scopeActor);
          let nextVal = cur;
          if (op === "set") {
            nextVal = act.to !== undefined || act.toExpr !== undefined
              ? evalVal(act, "to", "toExpr")
              : evalVal(act, "value", "valueExpr");
          } else if (op === "add") {
            const delta = evalVal(act, "by", "byExpr") ?? 1;
            nextVal = (typeof cur === "number" ? cur : 0) + (typeof delta === "number" ? delta : 0);
          } else if (op === "toggle") {
            nextVal = !cur;
          } else if (op === "shuffle" && Array.isArray(cur)) {
            nextVal = cur.slice();
            const rnd = this.random ?? Math.random;
            for (let i = nextVal.length - 1; i > 0; i--) {
              const j = Math.floor(rnd() * (i + 1));
              const tmp = nextVal[i]; nextVal[i] = nextVal[j]; nextVal[j] = tmp;
            }
          }
          const wr = this._writeVarValue(st, ownerId, slug, def, nextVal, { scopeActor, by: ev.by ?? null, now });
          if (wr.changed) {
            cascaded.push({
              event: "changed",
              from: ownerId,
              thing: ownerId,
              by: ev.by ?? null,
              data: { var: slug, value: wr.value, ...(scopeActor ? { actor: scopeActor } : {}) },
              ts: now,
            });
          }
        }
        continue;
      }

      if (op === "list") {
        const slug = typeof act.var === "string" ? identToSlug(act.var) : null;
        if (!slug) continue;
        const explicitTarget = act.target ?? act.id;
        const resolved = explicitTarget !== undefined
          ? { ownerId: resolveTargetId(explicitTarget), def: readVarDef(st.entities?.[resolveTargetId(explicitTarget)]?.c?.[`var:${slug}`]) }
          : resolveLexicalVar(st, rule.id, slug);
        if (!resolved?.ownerId || !resolved?.def || resolved.def.type !== "list") continue;
        const { ownerId, def } = resolved;
        const auth = canRuleWriteTarget(this.w, st, rule.id, author, ownerId);
        if (!auth.ok) {
          pushWorldDebug(this.w, { code: "rights", entity: rule.id, rule: rule.key, target: ownerId, var: slug, reason: auth.reason });
          continue;
        }

        const actors = def.per === "person" ? this._resolveRecipients(st, ev, act, ctx) : [null];
        for (const scopeActor of actors) {
          const cur = this._readVarValue(st, ownerId, slug, def, scopeActor);
          const list = Array.isArray(cur) ? cur.slice() : [];
          const cap = def.maxLen ?? MAX_LIST_ITEMS;
          const lop = act.op;

          if (lop === "add" || lop === "push") {
            const val = evalVal(act, "value", "valueExpr");
            if (list.length >= cap) {
              if (act.overflow === "drop-oldest") list.shift();
              else continue;
            }
            list.push(val);
          } else if (lop === "remove") {
            const val = evalVal(act, "value", "valueExpr");
            const idx = list.findIndex((x) => deepEqual(x, val));
            if (idx >= 0) list.splice(idx, 1);
          } else if (lop === "set") {
            const idx = evalVal(act, "index", "indexExpr");
            const val = evalVal(act, "value", "valueExpr");
            if (Number.isInteger(idx) && idx >= 0 && idx < list.length) {
              list[idx] = val;
            }
          } else if (lop === "clear") {
            list.length = 0;
          } else if (lop === "reverse") {
            list.reverse();
          } else if (lop === "next") {
            if (list.length > 1) {
              const first = list.shift();
              list.push(first);
            }
          }

          const wr = this._writeVarValue(st, ownerId, slug, def, list, { scopeActor, by: ev.by ?? null, now });
          if (wr.changed) {
            cascaded.push({
              event: "changed",
              from: ownerId,
              thing: ownerId,
              by: ev.by ?? null,
              data: { var: slug, value: wr.value },
              ts: now,
            });
          }

          // `reverse` / `next` with `into` writes live head into `into` var
          if ((lop === "reverse" || lop === "next") && typeof act.into === "string") {
            const intoSlug = identToSlug(act.into);
            const intoRes = resolveLexicalVar(st, rule.id, intoSlug);
            if (intoRes?.def) {
              const head = list.length > 0 ? list[0] : defaultStartOf(intoRes.def.type, intoRes.def.options);
              const iwr = this._writeVarValue(st, intoRes.ownerId, intoSlug, intoRes.def, head, { scopeActor: null, by: ev.by ?? null, now });
              if (iwr.changed) {
                cascaded.push({
                  event: "changed",
                  from: intoRes.ownerId,
                  thing: intoRes.ownerId,
                  by: ev.by ?? null,
                  data: { var: intoSlug, value: iwr.value },
                  ts: now,
                });
              }
            }
          }
        }
        continue;
      }

      if (op === "draw") {
        const toSlug = typeof act.to === "string" ? identToSlug(act.to) : null;
        if (!toSlug) continue;
        const toRes = resolveLexicalVar(st, rule.id, toSlug);
        if (!toRes?.def) continue;
        const toAuth = canRuleWriteTarget(this.w, st, rule.id, author, toRes.ownerId);
        if (!toAuth.ok) {
          pushWorldDebug(this.w, { code: "rights", entity: rule.id, rule: rule.key, target: toRes.ownerId, var: toSlug, reason: toAuth.reason });
          continue;
        }

        const count = Math.max(1, Math.min(16, Number.isInteger(act.count) ? act.count : 1));
        const end = act.end ?? "top";
        const remove = act.remove !== false;

        let srcList = null;
        let srcRes = null;
        let srcActor = null;
        if (act.fromExpr !== undefined) {
          const evaluated = evalExpr(act.fromExpr, ctx);
          srcList = Array.isArray(evaluated) ? evaluated.slice() : [];
        } else if (typeof act.from === "string") {
          const fromSlug = identToSlug(act.from);
          srcRes = resolveLexicalVar(st, rule.id, fromSlug);
          if (!srcRes?.def || srcRes.def.type !== "list") {
            srcList = [];
          } else {
            srcActor = srcRes.def.per === "person" ? (ev.by ?? null) : null;
            const curSrc = this._readVarValue(st, srcRes.ownerId, fromSlug, srcRes.def, srcActor);
            srcList = Array.isArray(curSrc) ? curSrc.slice() : [];
          }
        } else {
          srcList = [];
        }

        const toActors = toRes.def.per === "person" ? this._resolveRecipients(st, ev, act, ctx) : [null];
        for (const toActor of toActors) {
          if (toRes.def.type === "list") {
            const curTo = this._readVarValue(st, toRes.ownerId, toSlug, toRes.def, toActor);
            const dest = Array.isArray(curTo) ? curTo.slice() : [];
            const cap = toRes.def.maxLen ?? MAX_LIST_ITEMS;
            const headroom = Math.max(0, cap - dest.length);
            const take = Math.min(count, headroom, srcList.length);
            const drawn = [];
            const rnd = this.random ?? Math.random;
            for (let k = 0; k < take; k++) {
              let idx = 0;
              if (end === "bottom") idx = srcList.length - 1;
              else if (end === "random") idx = Math.floor(rnd() * srcList.length);
              drawn.push(srcList[idx]);
              if (remove) srcList.splice(idx, 1);
            }
            if (drawn.length > 0) {
              dest.push(...drawn);
              const wr = this._writeVarValue(st, toRes.ownerId, toSlug, toRes.def, dest, { scopeActor: toActor, by: ev.by ?? null, now });
              if (wr.changed) {
                cascaded.push({ event: "changed", from: toRes.ownerId, thing: toRes.ownerId, by: ev.by ?? null, data: { var: toSlug, value: wr.value }, ts: now });
              }
            }
          } else {
            // Scalar destination: empty source sets type zero (null for person/ref)
            let picked;
            if (srcList.length === 0) {
              picked = defaultStartOf(toRes.def.type, toRes.def.options);
            } else {
              const rnd = this.random ?? Math.random;
              const idx = end === "bottom" ? srcList.length - 1 : end === "random" ? Math.floor(rnd() * srcList.length) : 0;
              picked = srcList[idx];
              if (remove) srcList.splice(idx, 1);
            }
            const wr = this._writeVarValue(st, toRes.ownerId, toSlug, toRes.def, picked, { scopeActor: toActor, by: ev.by ?? null, now });
            if (wr.changed) {
              cascaded.push({ event: "changed", from: toRes.ownerId, thing: toRes.ownerId, by: ev.by ?? null, data: { var: toSlug, value: wr.value }, ts: now });
            }
          }
        }

        // Write back updated source list if removed
        if (remove && srcRes) {
          const fromSlug = identToSlug(act.from);
          const swr = this._writeVarValue(st, srcRes.ownerId, fromSlug, srcRes.def, srcList, { scopeActor: srcActor, by: ev.by ?? null, now });
          if (swr.changed) {
            cascaded.push({ event: "changed", from: srcRes.ownerId, thing: srcRes.ownerId, by: ev.by ?? null, data: { var: fromSlug, value: swr.value }, ts: now });
          }
        }
        continue;
      }

      if (op === "emit") {
        if (typeof act.event !== "string" || !act.event) continue;
        const fromId = resolveTargetId(act.target ?? act.id);
        const data = act.data !== undefined || act.dataExpr !== undefined
          ? evalVal(act, "data", "dataExpr")
          : {};
        const nextEv = {
          event: act.event,
          from: fromId,
          thing: fromId === "@world" ? null : fromId,
          by: ev.by ?? null,
          data: data && typeof data === "object" ? data : { value: data },
          ts: now,
        };
        if (typeof act.after === "number" && Number.isFinite(act.after) && act.after > 0) {
          const mine = this._delayed.filter((d) => d.entityId === rule.id).length;
          if (mine < MAX_DELAYED_PER_ENTITY) {
            this._delayed.push({ fireAt: now + Math.round(act.after * 1000), entityId: rule.id, ev: nextEv });
          }
        } else {
          cascaded.push(nextEv);
        }
        continue;
      }

      if (op === "timer" || op === "start" || op === "stop" || op === "pause" || op === "restart" || op === "play" || op === "seek") {
        const targetId = resolveTargetId(act.target ?? act.id);
        const tlSlug = typeof act.timeline === "string" ? identToSlug(act.timeline) : null;
        const rawSlug = tlSlug ?? (typeof (act.clock ?? act.timer) === "string" ? identToSlug(act.clock ?? act.timer) : null);
        if (!rawSlug) {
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
        const isTimeline = tlSlug !== null || op === "play" || op === "seek" || !!st.entities?.[targetId]?.c?.[`timeline:${rawSlug}`];
        if (isTimeline && this.timelines) {
          const atVal = op === "seek" ? evalVal(act, "at", "atExpr") : undefined;
          this.timelines.control(targetId, rawSlug, op, { at: atVal }, now);
        } else if (this.timers) {
          const timerOp = op === "timer" ? (act.op ?? "start") : op;
          this.timers.control(targetId, rawSlug, timerOp, now);
        }
        continue;
      }

      if (op === "go") {
        const targetId = resolveTargetId(act.target ?? act.id);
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
        const recipients = this._resolveRecipients(st, ev, act, ctx);
        const tagVal = act.tag !== undefined || act.tagExpr !== undefined ? evalVal(act, "tag", "tagExpr") : null;
        for (const actorId of recipients) {
          if (op === "clear-tags" || (op === "tag" && act.op === "clear")) {
            clearPersonTags(this.w?.play, actorId);
          } else if (op === "untag" || (op === "tag" && act.op === "remove")) {
            if (typeof tagVal === "string") removePersonTag(this.w?.play, actorId, tagVal, { by: ev.by ?? null, ts: now });
          } else {
            if (typeof tagVal === "string") setPersonTag(this.w?.play, actorId, tagVal, { by: ev.by ?? null, ts: now });
          }
        }
        continue;
      }

      if (op === "tell") {
        const rawText = act.text !== undefined || act.textExpr !== undefined ? evalVal(act, "text", "textExpr") : "";
        const text = rawText === null || rawText === undefined ? "" : String(rawText);
        const recipients = this._resolveRecipients(st, ev, act, ctx);
        for (const actorId of recipients) {
          const msg = { type: "tell", text, from: rule.id, rule: rule.key, ts: Math.floor(now) };
          if (this.w?.presence) {
            inboxPush(this.w.presence, actorId, msg);
          }
          if (typeof this.onTell === "function") {
            this.onTell(actorId, msg);
          } else if (typeof this.w?.toActor === "function") {
            this.w.toActor(actorId, msg);
          }
        }
        continue;
      }

      if (op === "move") {
        const recipients = this._resolveRecipients(st, ev, act, ctx);
        const destSpec = act.to !== undefined || act.toExpr !== undefined
          ? evalVal(act, "to", "toExpr")
          : act.at;
        let destPos = null;
        if (Array.isArray(destSpec) && destSpec.length === 3 && destSpec.every(Number.isFinite)) {
          destPos = destSpec.slice();
        } else if (typeof destSpec === "string" && st.entities?.[destSpec]) {
          destPos = worldPose(st, destSpec)?.pos?.slice() ?? null;
        }
        if (!destPos) continue;

        for (const actorId of recipients) {
          // Check consent.move!
          const decision = C.decide(this.w?.presence ?? {}, `rule:${rule.id}`, actorId, "displace");
          const directDeny = this.w?.presence?.consent?.[actorId]?.move === false;
          if (directDeny || decision.mode === "deny") {
            pushWorldDebug(this.w, {
              code: "consent",
              entity: rule.id,
              rule: rule.key,
              target: actorId,
              reason: `move refused: ${actorId} has consent.move disabled`,
            });
            continue;
          }
          if (this.w?.presence) {
            const bodies = (this.w.presence.bodies ??= {});
            bodies[actorId] = { ...(bodies[actorId] ?? {}), at: destPos.slice() };
            this.w.presenceDirty = true;
          }
          this.onMoveBody?.(actorId, destPos, rule.id);
        }
        continue;
      }

      if (op === "push") {
        const targetId = resolveTargetId(act.target ?? act.id);
        const auth = canRuleWriteTarget(this.w, st, rule.id, author, targetId);
        if (!auth.ok) {
          pushWorldDebug(this.w, { code: "rights", entity: rule.id, rule: rule.key, target: targetId, reason: auth.reason });
          continue;
        }
        const ent = st.entities?.[targetId];
        if (!ent) continue;
        const isDynamic = ent.c?.physics?.kind === "dynamic";
        const vel = act.velocity !== undefined || act.velocityExpr !== undefined
          ? evalVal(act, "velocity", "velocityExpr")
          : [0, 0, act.strength ?? 1];

        if (isDynamic) {
          if (!this._chargeBudget(st, now, rule.id, rule.key, author, "push")) {
            // Budget exhausted: halt cleanly!
            return { ran: true, halted: "budget", cascaded };
          }
          if (typeof this.onPush === "function") {
            this.onPush(targetId, vel, { rule: rule.key, entity: rule.id, author, now });
          } else if (typeof this.w?.append === "function") {
            const pose = worldPose(st, targetId);
            if (pose) {
              this.w.append({
                kind: "physics",
                actor: `rule:${rule.id}`,
                verb: "launch",
                body: {
                  id: targetId,
                  pos: pose.pos.slice(),
                  q: pose.q.slice(),
                  v: Array.isArray(vel) ? vel.slice(0, 3) : [0, 0, 1],
                  w: [0, 0, 0],
                  sponsor: author ?? undefined,
                },
              });
            }
          }
        }
        continue;
      }

      if (op === "reset") {
        const rawIds = Array.isArray(act.ids) ? act.ids : [act.target ?? act.id ?? rule.id];
        for (const rawTid of rawIds) {
          const targetId = resolveTargetId(rawTid);
          const auth = canRuleWriteTarget(this.w, st, rule.id, author, targetId);
          if (!auth.ok) {
            pushWorldDebug(this.w, { code: "rights", entity: rule.id, rule: rule.key, target: targetId, reason: auth.reason });
            continue;
          }
          const ent = st.entities?.[targetId];
          if (!ent) continue;

          // 1. Reset per:"world" vars on target back to start (SPARE all per:"person" vars!)
          for (const [comp, rawVar] of Object.entries(ent.c ?? {})) {
            if (!comp.startsWith("var:")) continue;
            const def = readVarDef(rawVar);
            if (!def || def.per === "person") continue;
            const slug = comp.slice(4);
            const startVal = def.start !== undefined ? def.start : defaultStartOf(def.type, def.options);
            const wr = this._writeVarValue(st, targetId, slug, def, startVal, { scopeActor: null, by: ev.by ?? null, now });
            if (wr.changed) {
              cascaded.push({ event: "changed", from: targetId, thing: targetId, by: ev.by ?? null, data: { var: slug, value: wr.value }, ts: now });
            }
          }

          // 2. Reset timers & timelines on target
          if (this.timers) {
            for (const comp of Object.keys(ent.c ?? {})) {
              if (!comp.startsWith("timer:")) continue;
              const slug = comp.slice(6);
              const tdef = ent.c[comp];
              this.timers.control(targetId, slug, tdef?.auto === true ? "restart" : "reset", now);
            }
          }
          if (this.timelines) {
            for (const comp of Object.keys(ent.c ?? {})) {
              if (!comp.startsWith("timeline:")) continue;
              const slug = comp.slice(9);
              const tlDef = ent.c[comp];
              this.timelines.control(targetId, slug, tlDef?.auto === true ? "play" : "stop", {}, now);
            }
          }

          // 3. Pose reset (budgeted ONLY if transform actually differs from home)
          const home = ent.c?.home;
          const tr = ent.c?.transform;
          if (home && Array.isArray(home.pos) && tr && Array.isArray(tr.pos)) {
            const moved = home.pos.some((x, idx) => Math.abs(x - (tr.pos[idx] ?? 0)) > 1e-4);
            if (moved) {
              if (!this._chargeBudget(st, now, rule.id, rule.key, author, "reset")) {
                return { ran: true, halted: "budget", cascaded };
              }
              if (typeof this.w?.append === "function") {
                const nextTr = {
                  pos: home.pos.slice(),
                  q: (home.q ?? [0, 0, 0, 1]).slice(),
                  scale: (home.scale ?? tr.scale ?? [1, 1, 1]).slice(),
                };
                this.w.append({
                  kind: "change",
                  actor: `rule:${rule.id}`,
                  op: "set",
                  body: { id: targetId, comp: "transform", value: nextTr },
                });
              }
            }
          }
        }
        continue;
      }
    }

    return { ran: true, cascaded };
  }

  /** Execute an arbitrary list of actions (used by StateMachineEngine enter/leave hooks) and cascade any emitted events. */
  runActions(st, { id, comp, key, inputs, actions }, ev, now) {
    if (!Array.isArray(actions) || actions.length === 0) return { ran: false, cascaded: [] };
    const fakeRule = { id, comp, key, def: { inputs, do: actions } };
    const res = this._executeRule(st, fakeRule, ev ?? { event: "state", from: id, by: null, data: {}, ts: now }, now);
    if (res.cascaded?.length) {
      for (const cev of res.cascaded) {
        this.w.emitEvent?.(cev);
      }
    }
    return res;
  }

  /** Handle an incoming event with breadth-first cascade queue (max depth 8, max 256 firings). */
  onEvent(rootEv) {
    if (!rootEv || typeof rootEv !== "object") return { firings: 0, capped: false };
    if (this._running) {
      this._pendingRoot.push(rootEv);
      return { firings: 0, capped: false, queued: true };
    }
    this._running = true;
    let firings = 0;
    let capped = false;
    try {
      const queue = [{ ev: rootEv, depth: 0 }];
      while (queue.length > 0) {
        const { ev, depth } = queue.shift();
        const st = this.w?.state?.();
        if (!st?.entities) continue;
        const now = Number.isFinite(ev.ts) ? ev.ts : (this.w?.now?.() ?? Date.now());
        const rules = this._sortedRules(st);

        for (const rule of rules) {
          if (!this._matchesWhen(st, rule, ev)) continue;
          if (firings >= MAX_RULE_FIRINGS) {
            capped = true;
            pushWorldDebug(this.w, {
              code: "depth",
              entity: rule.id,
              rule: rule.key,
              reason: `rule firing cap (${MAX_RULE_FIRINGS}) reached for root event '${rootEv.event}'`,
            });
            break;
          }
          const res = this._executeRule(st, rule, ev, now);
          if (res.ran) firings++;
          if (res.cascaded?.length) {
            if (depth + 1 >= MAX_CASCADE_DEPTH) {
              capped = true;
              pushWorldDebug(this.w, {
                code: "depth",
                entity: rule.id,
                rule: rule.key,
                reason: `cascade depth cap (${MAX_CASCADE_DEPTH}) reached for root event '${rootEv.event}'`,
              });
            } else {
              for (const cev of res.cascaded) {
                queue.push({ ev: cev, depth: depth + 1 });
              }
            }
          }
        }
        if (capped && firings >= MAX_RULE_FIRINGS) break;
      }
    } finally {
      this._running = false;
      while (this._pendingRoot.length > 0) {
        const nextRoot = this._pendingRoot.shift();
        this.onEvent(nextRoot);
      }
    }
    return { firings, capped };
  }

  /** Fire any delayed `emit { after }` events whose `fireAt <= now`. */
  stepDelayed(now = this.w?.now?.() ?? Date.now()) {
    if (!this._delayed.length) return 0;
    const ready = [];
    const keep = [];
    for (const item of this._delayed) {
      if (item.fireAt <= now) ready.push(item);
      else keep.push(item);
    }
    this._delayed = keep;
    for (const item of ready) {
      this.onEvent({ ...item.ev, ts: now });
    }
    return ready.length;
  }
}
