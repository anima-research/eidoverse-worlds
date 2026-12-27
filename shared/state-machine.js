// shared/state-machine.js — state-machine:<k> validation, rights, and StateMachineEngine.
// Pure JS: zero Node/DOM dependencies.

import { roleOf } from "./protocol/authority/rights.js";
import { getPersonTags, matchesWho } from "./tags.js";
import { lexicalRootOf, validateExpr, evalExpr } from "./expr.js";
import {
  SLUG_KEY_RE,
  checkWhenClauses,
  checkRuleInputs,
  checkDoActions,
  checkExprAndActionsRights,
} from "./rules.js";

export const MAX_FSM_PER_ENTITY = 16;
export const MIN_FSM_STATES = 2;
export const MAX_FSM_STATES = 32;
export const MAX_FSM_TRANSITIONS = 8;
export const MIN_FSM_AFTER = 0.1;
export const MAX_FSM_AFTER = 86400;

const ALLOWED_FSM_KEYS = new Set(["start", "states", "inputs", "keep"]);
const ALLOWED_STATE_KEYS = new Set(["go", "after", "enter", "leave"]);
const ALLOWED_GO_KEYS = new Set(["when", "if", "to"]);
const ALLOWED_AFTER_KEYS = new Set(["seconds", "to", "if"]);

/** Validate `state-machine:<k>` at write time. */
export function checkStateMachineDef(st, id, comp, v, { carry = false } = {}) {
  const at = `${id}.${comp}`;
  const key = comp.slice(14);
  if (!SLUG_KEY_RE.test(key)) {
    return { code: "shape", reason: `${at}: state-machine key '${key}' must match ${SLUG_KEY_RE.source}`, fix: "e.g. state-machine:door or state-machine:match" };
  }
  if (!v || typeof v !== "object" || Array.isArray(v)) {
    return { code: "shape", reason: `${at} must be an object {start, states, …}`, fix: "e.g. {start: 'idle', states: {idle: {}, active: {}}}" };
  }
  for (const k of Object.keys(v)) {
    if (!ALLOWED_FSM_KEYS.has(k)) {
      return { code: "schema", reason: `${at}: unknown key '${k}'`, fix: "allowed keys: start, states, inputs, keep" };
    }
  }
  if (!carry) {
    const count = Object.keys(st.entities?.[id]?.c ?? {}).filter((k) => k.startsWith("state-machine:")).length;
    if (count > MAX_FSM_PER_ENTITY) {
      return { code: "bounds", reason: `${id} holds more than ${MAX_FSM_PER_ENTITY} state machines`, fix: "remove an unused state-machine:<k> first" };
    }
  }
  if (v.keep !== undefined && v.keep !== "live" && v.keep !== "world") {
    return { code: "shape", reason: `${at}.keep must be 'live' or 'world'`, fix: "set keep to 'live' or 'world'" };
  }
  const badInputs = checkRuleInputs(`${at}.inputs`, v.inputs);
  if (badInputs) return badInputs;

  if (!v.states || typeof v.states !== "object" || Array.isArray(v.states)) {
    return { code: "shape", reason: `${at}.states must be an object of ${MIN_FSM_STATES}–${MAX_FSM_STATES} states`, fix: "define at least 2 states" };
  }
  const stateNames = Object.keys(v.states);
  if (stateNames.length < MIN_FSM_STATES || stateNames.length > MAX_FSM_STATES) {
    return {
      code: "bounds",
      reason: `${at}.states has ${stateNames.length} states (must be ${MIN_FSM_STATES}–${MAX_FSM_STATES})`,
      fix: `define between ${MIN_FSM_STATES} and ${MAX_FSM_STATES} states`,
    };
  }
  for (const sName of stateNames) {
    if (!SLUG_KEY_RE.test(sName)) {
      return { code: "shape", reason: `${at}.states: invalid state name '${sName}'`, fix: "state names must match lowercase slug pattern" };
    }
  }
  if (typeof v.start !== "string" || !Object.hasOwn(v.states, v.start)) {
    return { code: "schema", reason: `${at}.start '${v.start}' must name one of states (${stateNames.join(", ")})`, fix: `set start to one of: ${stateNames.join(", ")}` };
  }

  for (const [sName, sDef] of Object.entries(v.states)) {
    const sat = `${at}.states.${sName}`;
    if (!sDef || typeof sDef !== "object" || Array.isArray(sDef)) {
      return { code: "shape", reason: `${sat} must be an object`, fix: "e.g. {go: [...], enter: [...]}" };
    }
    for (const k of Object.keys(sDef)) {
      if (!ALLOWED_STATE_KEYS.has(k)) {
        return { code: "schema", reason: `${sat}: unknown key '${k}'`, fix: "allowed keys: go, after, enter, leave" };
      }
    }
    if (sDef.go !== undefined) {
      if (!Array.isArray(sDef.go) || sDef.go.length > MAX_FSM_TRANSITIONS) {
        return { code: "bounds", reason: `${sat}.go must be an array of at most ${MAX_FSM_TRANSITIONS} transitions`, fix: `keep transitions to at most ${MAX_FSM_TRANSITIONS}` };
      }
      for (let i = 0; i < sDef.go.length; i++) {
        const g = sDef.go[i];
        const gat = `${sat}.go[${i}]`;
        if (!g || typeof g !== "object" || Array.isArray(g)) {
          return { code: "shape", reason: `${gat} must be an object {when, to, if?}`, fix: "e.g. {when: {on: 'use'}, to: 'open'}" };
        }
        for (const k of Object.keys(g)) {
          if (!ALLOWED_GO_KEYS.has(k)) {
            return { code: "schema", reason: `${gat}: unknown key '${k}'`, fix: "allowed keys: when, if, to" };
          }
        }
        const badWhen = checkWhenClauses(`${gat}.when`, g.when);
        if (badWhen) return badWhen;
        if (typeof g.to !== "string" || !Object.hasOwn(v.states, g.to)) {
          return { code: "schema", reason: `${gat}.to '${g.to}' must name a state in ${at}.states`, fix: `use one of: ${stateNames.join(", ")}` };
        }
        if (g.if !== undefined) {
          if (typeof g.if !== "string") return { code: "shape", reason: `${gat}.if must be an expression string`, fix: "e.g. 'score >= 3'" };
          const res = validateExpr(g.if, { mode: "rule" });
          if (!res.ok) return { code: res.code, reason: `${gat}.if: ${res.reason}`, fix: res.fix };
        }
      }
    }
    if (sDef.after !== undefined) {
      const a = sDef.after;
      const aat = `${sat}.after`;
      if (!a || typeof a !== "object" || Array.isArray(a)) {
        return { code: "shape", reason: `${aat} must be {seconds, to, if?}`, fix: "e.g. {seconds: 5, to: 'idle'}" };
      }
      for (const k of Object.keys(a)) {
        if (!ALLOWED_AFTER_KEYS.has(k)) {
          return { code: "schema", reason: `${aat}: unknown key '${k}'`, fix: "allowed keys: seconds, to, if" };
        }
      }
      if (typeof a.seconds !== "number" || !Number.isFinite(a.seconds) || a.seconds < MIN_FSM_AFTER || a.seconds > MAX_FSM_AFTER) {
        return { code: "bounds", reason: `${aat}.seconds must be between ${MIN_FSM_AFTER} and ${MAX_FSM_AFTER}`, fix: `set seconds between ${MIN_FSM_AFTER} and ${MAX_FSM_AFTER}` };
      }
      if (typeof a.to !== "string" || !Object.hasOwn(v.states, a.to)) {
        return { code: "schema", reason: `${aat}.to '${a.to}' must name a state in ${at}.states`, fix: `use one of: ${stateNames.join(", ")}` };
      }
      if (a.if !== undefined) {
        if (typeof a.if !== "string") return { code: "shape", reason: `${aat}.if must be an expression string`, fix: "pass an expression string" };
        const res = validateExpr(a.if, { mode: "rule" });
        if (!res.ok) return { code: res.code, reason: `${aat}.if: ${res.reason}`, fix: res.fix };
      }
    }
    const badEnter = checkDoActions(`${sat}.enter`, sDef.enter, { required: false });
    if (badEnter) return badEnter;
    const badLeave = checkDoActions(`${sat}.leave`, sDef.leave, { required: false });
    if (badLeave) return badLeave;
  }
  return null;
}

/** Static write-time rights check for `state-machine:<k>`. */
export function checkStateMachineRights(w, st, id, comp, v, author) {
  if (!v || typeof v !== "object" || Array.isArray(v)) return null;
  const exprs = [];
  const actions = [];
  if (v.states && typeof v.states === "object") {
    for (const sDef of Object.values(v.states)) {
      if (!sDef || typeof sDef !== "object") continue;
      if (Array.isArray(sDef.go)) {
        for (const g of sDef.go) if (typeof g?.if === "string") exprs.push(g.if);
      }
      if (typeof sDef.after?.if === "string") exprs.push(sDef.after.if);
      if (Array.isArray(sDef.enter)) actions.push(...sDef.enter);
      if (Array.isArray(sDef.leave)) actions.push(...sDef.leave);
    }
  }
  return checkExprAndActionsRights(w, st, id, `${id}.${comp}`, author, { exprs, inputs: v.inputs, actions });
}

// ── StateMachineEngine ───────────────────────────────────────────────────────

export class StateMachineEngine {
  constructor(w, opts = {}) {
    this.w = w;
    this.rules = opts.rules ?? null;
    this._afterTimers = new Map(); // `${entityId}/state-machine:${slug}` -> { fireAt, fromState, to, ifExpr }
  }

  _key(entityId, slug) {
    return `${entityId}/state-machine:${slug}`;
  }

  _addr(entityId, slug) {
    return `${entityId}/state-machine:${slug}.state`;
  }

  _defOf(st, entityId, slug) {
    const raw = st?.entities?.[entityId]?.c?.[`state-machine:${slug}`];
    return raw && typeof raw === "object" && !Array.isArray(raw) ? raw : null;
  }

  _saveState(entityId, slug, def, stateName, now) {
    if (!this.w?.play) return;
    const addr = this._addr(entityId, slug);
    const keep = def.keep === "world" ? "world" : "live";
    const val = { state: stateName, since: Math.floor(now) / 1000 };
    this.w.play.set(addr, val, {
      actor: null,
      keep,
      seenBy: "everyone",
      by: null,
      ts: Math.floor(now),
    });
    if (keep === "world") this.w.playValues?.markDirty?.("world", null);
    return val;
  }

  _armAfter(entityId, slug, def, stateName, now, baseMs = now) {
    const mKey = this._key(entityId, slug);
    this._afterTimers.delete(mKey);
    const after = def.states?.[stateName]?.after;
    if (!after || typeof after.seconds !== "number") return;
    this._afterTimers.set(mKey, {
      entityId,
      slug,
      fromState: stateName,
      to: after.to,
      ifExpr: after.if,
      fireAt: Math.floor(baseMs) + Math.round(after.seconds * 1000),
    });
  }

  /** Initialize or restore all state machines without re-firing `enter` on `keep: "world"` restore. */
  syncStart(now = this.w?.now?.() ?? Date.now()) {
    const st = this.w?.state?.();
    if (!st?.entities || !this.w?.play) return;
    for (const [id, ent] of Object.entries(st.entities)) {
      for (const [comp, def] of Object.entries(ent.c ?? {})) {
        if (!comp.startsWith("state-machine:") || !def || typeof def !== "object") continue;
        const slug = comp.slice(14);
        const addr = this._addr(id, slug);
        const existing = this.w.play.getValue(addr, null);
        if (existing && typeof existing === "object" && typeof existing.state === "string" && Object.hasOwn(def.states ?? {}, existing.state)) {
          // Restored from keep:"world" (or already initialized) — DO NOT re-fire `enter`!
          if (!this._afterTimers.has(this._key(id, slug))) {
            const baseMs = Number.isFinite(existing.since) ? Math.round(existing.since * 1000) : now;
            this._armAfter(id, slug, def, existing.state, now, baseMs);
          }
          continue;
        }
        this._saveState(id, slug, def, def.start, now);
        this._armAfter(id, slug, def, def.start, now, now);
      }
    }
  }

  /** Read `{ state, since }` for `expr.js` (resolving lexically: self -> lexicalRootOf -> @world). */
  readFsm(entityId, slug) {
    const st = this.w?.state?.();
    if (!st?.entities) return null;
    const tryId = (eid) => {
      const def = this._defOf(st, eid, slug);
      if (!def) return null;
      const cur = this.w?.play?.getValue?.(this._addr(eid, slug), null);
      if (cur && typeof cur === "object" && typeof cur.state === "string") {
        return { state: cur.state, since: cur.since ?? 0 };
      }
      return { state: def.start, since: 0 };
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

  _matchesWhen(st, entityId, when, ev) {
    const clauses = Array.isArray(when) ? when : [when];
    for (const cl of clauses) {
      if (!cl || typeof cl !== "object") continue;
      if (cl.on !== ev.event) continue;
      const expectedFrom = cl.from === undefined || cl.from === "self" || cl.from === "@self" ? entityId : cl.from;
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

  _evalGuard(st, entityId, comp, slug, def, ifExpr, ev, now) {
    if (typeof ifExpr !== "string") return true;
    if (!this.rules) return true;
    const author = this.rules._authorOf(entityId, comp);
    const ctx = this.rules._makeExprCtx(st, { id: entityId, comp, key: slug, def }, author, ev, now);
    if (def.inputs && typeof def.inputs === "object") {
      for (const [k, v] of Object.entries(def.inputs)) {
        if (v && typeof v === "object" && !Array.isArray(v) && typeof v.expr === "string") {
          ctx.inputs[k] = evalExpr(v.expr, ctx);
        }
      }
    }
    return !!evalExpr(ifExpr, ctx);
  }

  /** Perform a transition: cancel pending `after` -> run `leave` -> write `w.play` -> arm new `after` -> emit `state` -> run `enter`. */
  transition(entityId, slug, toState, ev, now = this.w?.now?.() ?? Date.now()) {
    const st = this.w?.state?.();
    const def = this._defOf(st, entityId, slug);
    if (!def || !Object.hasOwn(def.states ?? {}, toState)) return false;

    const comp = `state-machine:${slug}`;
    const addr = this._addr(entityId, slug);
    const cur = this.w?.play?.getValue?.(addr, null);
    const fromState = cur && typeof cur.state === "string" && Object.hasOwn(def.states, cur.state) ? cur.state : def.start;
    if (fromState === toState) return false;

    // 1. Cancel any pending `after` timer immediately (early exit cancels `after`!)
    this._afterTimers.delete(this._key(entityId, slug));

    // 2. Run `leave` actions for old state
    const leaveActions = def.states[fromState]?.leave;
    if (Array.isArray(leaveActions) && leaveActions.length && this.rules) {
      this.rules.runActions(st, { id: entityId, comp, key: slug, inputs: def.inputs, actions: leaveActions }, ev, now);
    }

    // 3. Write new state to `w.play`
    this._saveState(entityId, slug, def, toState, now);

    // 4. Arm `after` timer for new state (if any)
    this._armAfter(entityId, slug, def, toState, now, now);

    // 5. Fire `state` event (`{ key, state, from }`)
    const stateEv = {
      event: "state",
      from: entityId,
      thing: entityId === "@world" ? null : entityId,
      by: ev?.by ?? null,
      data: { key: slug, state: toState, from: fromState },
      ts: now,
    };
    this.w.emitEvent?.(stateEv);

    // 6. Run `enter` actions for new state
    const enterActions = def.states[toState]?.enter;
    if (Array.isArray(enterActions) && enterActions.length && this.rules) {
      this.rules.runActions(this.w.state(), { id: entityId, comp, key: slug, inputs: def.inputs, actions: enterActions }, ev ?? stateEv, now);
    }
    return true;
  }

  /** Process an incoming event against all state machines. */
  onEvent(ev) {
    if (!ev || typeof ev !== "object") return 0;
    const st = this.w?.state?.();
    if (!st?.entities || !this.w?.play) return 0;
    const now = Number.isFinite(ev.ts) ? ev.ts : (this.w?.now?.() ?? Date.now());
    let transitions = 0;

    const ids = Object.keys(st.entities).sort((a, b) => (st.entities[a].born ?? 0) - (st.entities[b].born ?? 0) || a.localeCompare(b));
    for (const id of ids) {
      const c = st.entities[id]?.c ?? {};
      const fsmComps = Object.keys(c).filter((k) => k.startsWith("state-machine:")).sort();
      for (const comp of fsmComps) {
        const def = c[comp];
        if (!def || typeof def !== "object" || !def.states) continue;
        const slug = comp.slice(14);
        const addr = this._addr(id, slug);
        let cur = this.w.play.getValue(addr, null);
        if (!cur || typeof cur.state !== "string" || !Object.hasOwn(def.states, cur.state)) {
          cur = this._saveState(id, slug, def, def.start, now);
          this._armAfter(id, slug, def, def.start, now, now);
        }
        const sDef = def.states[cur.state];
        if (!sDef || !Array.isArray(sDef.go)) continue;
        for (const g of sDef.go) {
          if (!this._matchesWhen(st, id, g.when, ev)) continue;
          if (!this._evalGuard(st, id, comp, slug, def, g.if, ev, now)) continue;
          if (this.transition(id, slug, g.to, ev, now)) transitions++;
          break;
        }
      }
    }
    return transitions;
  }

  /** Step pending `after` timers at `now` (ms). */
  step(now = this.w?.now?.() ?? Date.now()) {
    this.syncStart(now);
    const st = this.w?.state?.();
    if (!st?.entities || !this.w?.play) return 0;
    let fired = 0;
    const ready = [];
    for (const [mKey, entry] of this._afterTimers.entries()) {
      if (entry.fireAt <= now) ready.push([mKey, entry]);
    }
    for (const [mKey, entry] of ready) {
      this._afterTimers.delete(mKey);
      const def = this._defOf(st, entry.entityId, entry.slug);
      if (!def) continue;
      const cur = this.w.play.getValue(this._addr(entry.entityId, entry.slug), null);
      if (!cur || cur.state !== entry.fromState) continue;
      const ev = { event: "after", from: entry.entityId, thing: entry.entityId === "@world" ? null : entry.entityId, by: null, data: { key: entry.slug }, ts: now };
      if (!this._evalGuard(st, entry.entityId, `state-machine:${entry.slug}`, entry.slug, def, entry.ifExpr, ev, now)) {
        continue;
      }
      if (this.transition(entry.entityId, entry.slug, entry.to, ev, now)) fired++;
    }
    return fired;
  }
}
