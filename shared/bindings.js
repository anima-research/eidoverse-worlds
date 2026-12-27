// shared/bindings.js — bind:<k> validation, field normalization, solid-field checks,
// and pure viewer evaluator `evalBindingsFor(st, playValues, entityId, viewerContext)`.
// Pure JS: zero Node/DOM dependencies.

import { COMPONENTS } from "./protocol/component-spec.js";
import { worldPose } from "./protocol/sim-layer.js";
import { readVarDef, defaultStartOf } from "./vars.js";
import { clockElapsed, clockRemaining, clockProgress } from "./play-clock.js";
import { identToSlug, lexicalRootOf, validateExpr, evalExpr } from "./expr.js";
import { SLUG_KEY_RE, resolveLexicalVar } from "./rules.js";
import { readLeverValue } from "./lever.js";

export const MAX_BINDS_PER_ENTITY = 32;
export const MAX_BIND_INPUTS = 16;
export const MAX_BIND_DEPTH = 8;

const ALLOWED_BIND_KEYS = new Set(["field", "inputs", "value"]);
const MATERIAL_LOOKS = new Set(["baseColor", "metallic", "roughness", "opacity", "emissive", "emissiveIntensity"]);
const RENDER_OFFSET_PATHS = new Set(["offset", "offset.x", "offset.y", "offset.z"]);
const WIND_LOOKS = new Set(["direction", "speed", "gust"]);

/** Split a bind/track field path at the FIRST '.' only so 'anim-layer:rest.pose.Arm_L.001' works cleanly. */
export function splitBindField(field) {
  if (typeof field !== "string" || !field) return null;
  const dot = field.indexOf(".");
  if (dot <= 0 || dot >= field.length - 1) return null;
  const comp = field.slice(0, dot);
  const path = field.slice(dot + 1);
  const colon = comp.indexOf(":");
  const base = colon < 0 ? comp : comp.slice(0, colon);
  const slot = colon < 0 ? null : comp.slice(colon + 1);
  if (!base || (colon >= 0 && !slot)) return null;
  return { comp, base, slot, path };
}

/** Normalize legacy material aliases (`material.color -> baseColor`, `material.metalness -> metallic`). */
export function normalizeBindField(field) {
  const parts = splitBindField(field);
  if (!parts) return field;
  const { base, path: fieldPath, comp: compKey } = parts;
  if (base === "material") {
    if (fieldPath === "color") return `${compKey}.baseColor`;
    if (fieldPath === "metalness") return `${compKey}.metallic`;
  }
  return field;
}

/** Whether `id` in `st` is solid or interactive (so `render.offset.*` is refused with `solid-field`). */
export function isSolidEntity(st, id) {
  if (!id || id === "@world") return false;
  const c = st?.entities?.[id]?.c;
  if (!c) return false;
  const colliderOff = c.collider && typeof c.collider === "object" && c.collider.enabled === false;
  if (c.collider && !colliderOff) return true;
  if (c.physics && typeof c.physics === "object" && c.physics.kind && c.physics.kind !== "none") {
    if (c.physics.kind !== "static" || !colliderOff) return true;
  }
  if ((c.model !== undefined || c.mesh !== undefined || c.structure !== undefined) && !colliderOff) return true;
  if (c.socket !== undefined || c.trigger !== undefined || c.grabbable !== undefined || c.openable !== undefined || c.reactions !== undefined || c.lever !== undefined) return true;
  return false;
}

/** Check whether `rawField` on `targetId` is a valid `looks` field (refuses non-looks and solid `render.offset.*` with `solid-field`). */
export function isLooksField(st, targetId, rawField) {
  const norm = normalizeBindField(rawField);
  const parts = splitBindField(norm);
  if (!parts) {
    return {
      ok: false,
      code: "shape",
      reason: `${targetId}: invalid field path '${rawField}' (expected '<comp[:slot]>.<looksPath>')`,
      fix: "e.g. 'text.text', 'light.intensity', 'sky.hours', or 'anim-layer:rest.pose.Arm_L.001'",
    };
  }
  const { base, path } = parts;

  // render.visible is always looks; render.offset.* is looks only on non-solid, non-interactive entities
  if (base === "render") {
    if (path === "visible") return { ok: true, normalized: norm, parts };
    if (RENDER_OFFSET_PATHS.has(path)) {
      if (isSolidEntity(st, targetId)) {
        return {
          ok: false,
          code: "solid-field",
          reason: `${targetId}.${rawField}: render.offset.* cannot be driven on a solid or interactive thing`,
          fix: "disable collider (collider: {enabled: false}) or bind a non-solid visual child",
        };
      }
      return { ok: true, normalized: norm, parts };
    }
    return {
      ok: false,
      code: "solid-field",
      reason: `${targetId}.${rawField}: '${norm}' is not a looks field`,
      fix: "use render.visible or (on non-solid things) render.offset.*",
    };
  }

  // light.on is allowed alongside COMPONENTS.light.looks
  if (base === "light" && path === "on") {
    return { ok: true, normalized: norm, parts };
  }

  // material looks fields (color/metalness already normalized above)
  if (base === "material" && MATERIAL_LOOKS.has(path)) {
    return { ok: true, normalized: norm, parts };
  }

  // anim-layer:<slot>.weight / pose.*
  if (base === "anim-layer" && (path === "weight" || path.startsWith("pose."))) {
    return { ok: true, normalized: norm, parts };
  }

  // wind looks fields
  if (base === "wind" && WIND_LOOKS.has(path)) {
    return { ok: true, normalized: norm, parts };
  }

  const def = COMPONENTS[base];
  if (def?.looks === true) return { ok: true, normalized: norm, parts };
  if (Array.isArray(def?.looks)) {
    for (const pattern of def.looks) {
      if (pattern === path) return { ok: true, normalized: norm, parts };
      if (pattern.endsWith(".*") && path.startsWith(pattern.slice(0, -1))) {
        return { ok: true, normalized: norm, parts };
      }
    }
  }

  return {
    ok: false,
    code: "solid-field",
    reason: `${targetId}.${rawField}: '${norm}' is not a looks field and cannot be driven by bind or timeline`,
    fix: "target a looks field (e.g. text.text, light.intensity, sky.hours, environment.fogDensity, water.color, render.visible)",
  };
}

/** Check if a variable at `(ownerId, slug)` has `seenBy: "nobody"`. */
function isNobodyVar(st, ownerId, slug) {
  const raw = st?.entities?.[ownerId]?.c?.[`var:${slug}`];
  const def = readVarDef(raw);
  return !!def && def.seenBy === "nobody";
}

/** Validate `bind:<k>` at write time. */
export function checkBindDef(st, id, comp, v, { carry = false } = {}) {
  const at = `${id}.${comp}`;
  const key = comp.slice(5);
  if (!SLUG_KEY_RE.test(key)) {
    return { code: "shape", reason: `${at}: bind key '${key}' must match ${SLUG_KEY_RE.source}`, fix: "e.g. bind:score-text" };
  }
  if (!v || typeof v !== "object" || Array.isArray(v)) {
    return { code: "shape", reason: `${at} must be an object {field, value, inputs?}`, fix: "e.g. {field: 'text.text', value: 'score'}" };
  }
  for (const k of Object.keys(v)) {
    if (!ALLOWED_BIND_KEYS.has(k)) {
      return { code: "schema", reason: `${at}: unknown key '${k}'`, fix: "allowed keys: field, inputs, value" };
    }
  }
  if (!carry) {
    const count = Object.keys(st.entities?.[id]?.c ?? {}).filter((k) => k.startsWith("bind:")).length;
    if (count > MAX_BINDS_PER_ENTITY) {
      return { code: "bounds", reason: `${id} holds more than ${MAX_BINDS_PER_ENTITY} bindings`, fix: "remove an unused bind:<k> first" };
    }
  }
  if (typeof v.field !== "string" || !v.field) {
    return { code: "shape", reason: `${at}.field must be a non-empty string`, fix: "e.g. 'text.text' or 'sky.hours'" };
  }
  const looks = isLooksField(st, id, v.field);
  if (!looks.ok) return { code: looks.code, reason: looks.reason, fix: looks.fix };
  const normField = looks.normalized;

  // Duplicate binding check on same entity for the same normalized target field
  if (!carry) {
    for (const [otherComp, otherVal] of Object.entries(st.entities?.[id]?.c ?? {})) {
      if (otherComp === comp || !otherComp.startsWith("bind:") || !otherVal || typeof otherVal !== "object") continue;
      if (normalizeBindField(otherVal.field) === normField) {
        return {
          code: "duplicate-bind",
          reason: `${at}: field '${normField}' is already bound by ${id}.${otherComp}`,
          fix: `edit or remove ${id}.${otherComp} before binding '${normField}' again`,
        };
      }
    }
  }

  // Validate inputs (<= 16)
  if (v.inputs !== undefined) {
    if (!v.inputs || typeof v.inputs !== "object" || Array.isArray(v.inputs)) {
      return { code: "shape", reason: `${at}.inputs must be an object`, fix: "e.g. {h: {of: '@world', field: 'sky.hours'}}" };
    }
    const keys = Object.keys(v.inputs);
    if (keys.length > MAX_BIND_INPUTS) {
      return { code: "bounds", reason: `${at}.inputs holds ${keys.length} entries (max ${MAX_BIND_INPUTS})`, fix: `keep inputs to at most ${MAX_BIND_INPUTS}` };
    }
    for (const ik of keys) {
      const iv = v.inputs[ik];
      if (!iv || typeof iv !== "object" || Array.isArray(iv) || typeof iv.of !== "string" || !iv.of || typeof iv.field !== "string" || !iv.field) {
        return { code: "shape", reason: `${at}.inputs.${ik} must be {of: ref|'@world'|'@viewer', field: string}`, fix: "e.g. {of: '@world', field: 'sky.hours'}" };
      }
      if (!carry) {
        const targetId = iv.of === "@self" || iv.of === "self" ? id : iv.of;
        if (targetId !== "@viewer") {
          const slug = iv.field.startsWith("var:") ? iv.field.slice(4) : identToSlug(iv.field);
          if (isNobodyVar(st, targetId, slug)) {
            return {
              code: "conflict",
              reason: `${at}.inputs.${ik}: cannot bind to variable '${slug}' on ${targetId} with seenBy: 'nobody'`,
              fix: "change the variable's seenBy to 'everyone' or 'self', or compute the display value in a server rule",
            };
          }
        }
      }
    }
  }

  // Validate value expression (mode: "bind" forbids random())
  if (typeof v.value !== "string") {
    return { code: "shape", reason: `${at}.value must be an expression string`, fix: "e.g. 'score * 2'" };
  }
  const exprRes = validateExpr(v.value, { mode: "bind" });
  if (!exprRes.ok) {
    return { code: exprRes.code, reason: `${at}.value: ${exprRes.reason}`, fix: exprRes.fix };
  }

  // Refuse binding to any seenBy: "nobody" variable referenced in value expression
  if (!carry) {
    for (const wv of exprRes.refs.worldVars) {
      if (isNobodyVar(st, "@world", wv)) {
        return {
          code: "conflict",
          reason: `${at}.value: cannot bind to @world.var:${wv} (seenBy: 'nobody')`,
          fix: "viewer bindings cannot read seenBy: 'nobody' variables",
        };
      }
    }
    for (const bv of exprRes.refs.bareVars) {
      if (v.inputs && Object.hasOwn(v.inputs, bv.replace(/-/g, "_"))) continue;
      const resolved = resolveLexicalVar(st, id, bv);
      if (resolved?.def?.seenBy === "nobody") {
        return {
          code: "conflict",
          reason: `${at}.value: cannot bind to ${resolved.ownerId}.var:${bv} (seenBy: 'nobody')`,
          fix: "viewer bindings cannot read seenBy: 'nobody' variables",
        };
      }
    }
    for (const call of exprRes.refs.varOfCalls) {
      if (call.staticRef && call.staticName) {
        const targetId = call.staticRef === "@self" ? id : call.staticRef;
        if (isNobodyVar(st, targetId, call.staticName)) {
          return {
            code: "conflict",
            reason: `${at}.value: cannot bind to ${targetId}.var:${call.staticName} (seenBy: 'nobody')`,
            fix: "viewer bindings cannot read seenBy: 'nobody' variables",
          };
        }
      }
    }

    // Dependency cycle & depth > 8 check across bound fields
    const depErr = checkBindGraph(st, id, normField, v);
    if (depErr) return depErr;
  }

  return null;
}

/** Find a `bind:<k>` on `targetId` that drives `normField`. */
function findBindForField(st, targetId, normField) {
  const c = st?.entities?.[targetId]?.c;
  if (!c) return null;
  for (const [k, bv] of Object.entries(c)) {
    if (!k.startsWith("bind:") || !bv || typeof bv !== "object") continue;
    if (normalizeBindField(bv.field) === normField) return bv;
  }
  return null;
}

function checkBindGraph(st, startId, startField, startDef) {
  const nodeKey = (eid, f) => `${eid}\0${f}`;
  const startNode = nodeKey(startId, startField);

  const dfs = (eid, def, depth, path) => {
    if (depth > MAX_BIND_DEPTH) {
      return {
        code: "depth",
        reason: `${startId}.${startField}: binding dependency depth exceeds ${MAX_BIND_DEPTH}`,
        fix: `shorten the chain of bind inputs to at most ${MAX_BIND_DEPTH} hops`,
      };
    }
    if (!def?.inputs || typeof def.inputs !== "object") return null;
    for (const iv of Object.values(def.inputs)) {
      if (!iv || typeof iv !== "object" || typeof iv.of !== "string" || typeof iv.field !== "string") continue;
      if (iv.of === "@viewer") continue;
      const targetId = iv.of === "@self" || iv.of === "self" ? eid : iv.of;
      const targetField = normalizeBindField(iv.field);
      const nk = nodeKey(targetId, targetField);
      if (path.has(nk)) {
        return {
          code: "loop",
          reason: `${startId}.${startField}: circular binding dependency through ${targetId}.${targetField}`,
          fix: "break the cycle in bind inputs",
        };
      }
      const nextDef = nk === startNode ? startDef : findBindForField(st, targetId, targetField);
      if (nextDef) {
        path.add(nk);
        const err = dfs(targetId, nextDef, depth + 1, path);
        path.delete(nk);
        if (err) return err;
      }
    }
    return null;
  };

  return dfs(startId, startDef, 0, new Set([startNode]));
}

// ── Play value reader adapter ────────────────────────────────────────────────

function makePlayReader(playValues) {
  if (!playValues) return () => undefined;
  if (typeof playValues === "function") return playValues;
  if (typeof playValues.getValue === "function") return (addr, actor = null) => playValues.getValue(addr, actor);
  if (typeof playValues.getPlayValue === "function") return (addr, actor = null) => playValues.getPlayValue(addr, actor);
  if (playValues instanceof Map) {
    return (addr, actor = null) => {
      const k = actor ? `${addr}\0${actor}` : addr;
      if (playValues.has(k)) return playValues.get(k);
      if (playValues.has(`${addr}\0`)) return playValues.get(`${addr}\0`);
      return playValues.get(addr);
    };
  }
  if (typeof playValues === "object") {
    return (addr, actor = null) => {
      if (actor && Object.hasOwn(playValues, `${addr}\0${actor}`)) return playValues[`${addr}\0${actor}`];
      if (Object.hasOwn(playValues, addr)) return playValues[addr];
      return undefined;
    };
  }
  return () => undefined;
}

/** Read a nested dotted path from an object (`"pose.Arm_L.001"` or `"hours"`). */
function getNested(obj, path) {
  if (!obj || typeof obj !== "object") return undefined;
  if (Object.hasOwn(obj, path)) return obj[path];
  const segs = path.split(".");
  let cur = obj;
  for (const s of segs) {
    if (cur === null || cur === undefined || typeof cur !== "object") return undefined;
    if (!Object.hasOwn(cur, s)) return undefined;
    cur = cur[s];
  }
  return cur;
}

/** Set a nested dotted path on a shallow-cloned component object. */
function setNested(obj, path, val) {
  const segs = path.split(".");
  if (segs.length === 1) {
    obj[path] = val;
    return;
  }
  let cur = obj;
  for (let i = 0; i < segs.length - 1; i++) {
    const s = segs[i];
    if (!cur[s] || typeof cur[s] !== "object" || Array.isArray(cur[s])) {
      cur[s] = {};
    } else {
      cur[s] = { ...cur[s] };
    }
    cur = cur[s];
  }
  cur[segs[segs.length - 1]] = val;
}

// ── Pure Viewer Evaluator ────────────────────────────────────────────────────

/** Evaluate all `bind:<k>` components on `entityId` for `viewerContext`.
 *  Pure function (0 network packets) usable by client realizers AND `mcpl/agent-senses.ts`.
 *  Returns `{ [normalizedField]: evaluatedValue }`. */
export function evalBindingsFor(st, playValues, entityId, viewerContext = {}) {
  const ent = st?.entities?.[entityId];
  if (!ent?.c) return {};

  const readPlay = makePlayReader(playValues);
  const viewerId = viewerContext.id ?? viewerContext.actor ?? null;
  const nowMs = Number.isFinite(viewerContext.nowMs) ? viewerContext.nowMs : Date.now();
  const viewerObj = {
    id: viewerId,
    role: viewerContext.role ?? null,
    tags: Array.isArray(viewerContext.tags) ? viewerContext.tags : [],
    pos: Array.isArray(viewerContext.pos) ? viewerContext.pos : null,
  };

  const cache = new Map(); // `${eid}\0${normField}` -> value

  function readVarForViewer(ownerId, slug) {
    const raw = st?.entities?.[ownerId]?.c?.[`var:${slug}`];
    const def = readVarDef(raw);
    if (!def) return null;
    if (def.seenBy === "nobody") return null;
    const addr = `${ownerId}/var:${slug}`;
    if (def.per === "person") {
      if (!viewerId) return def.start !== undefined ? def.start : defaultStartOf(def.type, def.options);
      const val = readPlay(addr, viewerId);
      if (val !== undefined) return val;
      return def.start !== undefined ? def.start : defaultStartOf(def.type, def.options);
    }
    const val = readPlay(addr, null);
    if (val !== undefined) return val;
    return def.start !== undefined ? def.start : defaultStartOf(def.type, def.options);
  }

  function readLexicalVar(eid, slug) {
    const resolved = resolveLexicalVar(st, eid, slug);
    if (!resolved) return null;
    return readVarForViewer(resolved.ownerId, slug);
  }

  function readTimerForViewer(eid, slug) {
    const tryId = (ownerId) => {
      const def = st?.entities?.[ownerId]?.c?.[`timer:${slug}`];
      if (!def || typeof def !== "object") return null;
      const clk = readPlay(`${ownerId}/timer:${slug}.clock`, null);
      if (!clk) return { left: def.seconds ?? 0, elapsed: 0, running: false, progress: 0 };
      return {
        left: clockRemaining(clk, nowMs),
        elapsed: clockElapsed(clk, nowMs),
        running: !!clk.running,
        progress: clockProgress(clk, nowMs),
      };
    };
    const direct = tryId(eid);
    if (direct) return direct;
    if (eid && eid !== "@world") {
      const root = lexicalRootOf(st, eid);
      if (root && root !== eid) {
        const onRoot = tryId(root);
        if (onRoot) return onRoot;
      }
      return tryId("@world");
    }
    return null;
  }

  function readFsmForViewer(eid, slug) {
    const tryId = (ownerId) => {
      const def = st?.entities?.[ownerId]?.c?.[`state-machine:${slug}`];
      if (!def || typeof def !== "object") return null;
      const cur = readPlay(`${ownerId}/state-machine:${slug}.state`, null);
      if (cur && typeof cur === "object" && typeof cur.state === "string") {
        return { state: cur.state, since: cur.since ?? 0 };
      }
      return { state: def.start ?? null, since: 0 };
    };
    const direct = tryId(eid);
    if (direct) return direct;
    if (eid && eid !== "@world") {
      const root = lexicalRootOf(st, eid);
      if (root && root !== eid) {
        const onRoot = tryId(root);
        if (onRoot) return onRoot;
      }
      return tryId("@world");
    }
    return null;
  }

  function readInputSpec(eid, spec, depth, visiting) {
    if (!spec || typeof spec !== "object") return null;
    const { of: targetSpec, field } = spec;
    if (typeof targetSpec !== "string" || typeof field !== "string") return null;

    if (targetSpec === "@viewer") {
      return getNested(viewerObj, field) ?? null;
    }

    const targetId = targetSpec === "@self" || targetSpec === "self" ? eid : targetSpec;
    const targetEnt = st?.entities?.[targetId];
    if (!targetEnt?.c) return null;

    // 1. Variable reference (`var:<slug>` or bare slug matching a var)
    if (field.startsWith("var:")) {
      return readVarForViewer(targetId, field.slice(4));
    }
    const bareSlug = identToSlug(field);
    if (targetEnt.c[`var:${bareSlug}`]) {
      return readVarForViewer(targetId, bareSlug);
    }

    // 2. Another bound field on targetId (recursive up to MAX_BIND_DEPTH)
    const normField = normalizeBindField(field);
    const depBind = findBindForField(st, targetId, normField);
    if (depBind) {
      return evalOneBind(targetId, normField, depBind, depth + 1, visiting);
    }

    // 3. Play overlay value or authored component field (`<comp>.<path>`)
    if (normField === "lever.value" && targetEnt.c.lever) {
      return readLeverValue(st, readPlay, targetId);
    }
    const playVal = readPlay(`${targetId}/${normField}`, null);
    if (playVal !== undefined) return playVal;

    const parts = splitBindField(normField);
    if (parts) {
      const { comp: compKey, path: fieldPath } = parts;
      const compVal = targetEnt.c[compKey];
      if (compVal !== undefined) {
        const v = getNested(compVal, fieldPath);
        if (v !== undefined) return v;
      }
    }
    return targetEnt.c[field] ?? null;
  }

  function evalOneBind(eid, normField, bindDef, depth, visiting) {
    const key = `${eid}\0${normField}`;
    if (cache.has(key)) return cache.get(key);
    if (depth > MAX_BIND_DEPTH || visiting.has(key)) return null;
    visiting.add(key);

    const inputs = {};
    if (bindDef.inputs && typeof bindDef.inputs === "object") {
      for (const [ik, iv] of Object.entries(bindDef.inputs)) {
        inputs[ik] = readInputSpec(eid, iv, depth, visiting);
      }
    }

    const ctx = {
      mode: "bind",
      selfId: eid,
      time: nowMs / 1000,
      viewer: viewerObj,
      inputs,
      state: st,
      readVar: (targetId, slug) => (targetId === "@world" ? readVarForViewer("@world", slug) : readLexicalVar(targetId, slug)),
      readVarOf: (ref, slug) => readVarForViewer(ref === "@self" || ref === "self" ? eid : ref, slug),
      readWorldComp: (compName) => st?.entities?.["@world"]?.c?.[compName] ?? null,
      readTimer: (slug) => readTimerForViewer(eid, slug),
      readFsm: (slug) => readFsmForViewer(eid, slug),
      readLever: (targetId) => readLeverValue(st, readPlay, targetId),
      selfPos: viewerContext.selfPos ?? (eid !== "@world" ? worldPose(st, eid)?.pos?.slice() ?? null : null),
      selfSpeed: viewerContext.selfSpeed ?? 0,
      smooth: viewerContext.smooth,
    };

    let result = null;
    try {
      result = evalExpr(bindDef.value, ctx);
    } catch {
      result = null;
    }

    visiting.delete(key);
    cache.set(key, result);
    return result;
  }

  const out = {};
  const bindKeys = Object.keys(ent.c).filter((k) => k.startsWith("bind:")).sort();
  for (const k of bindKeys) {
    const def = ent.c[k];
    if (!def || typeof def !== "object" || typeof def.field !== "string" || typeof def.value !== "string") continue;
    const normField = normalizeBindField(def.field);
    out[normField] = evalOneBind(entityId, normField, def, 0, new Set());
  }
  return out;
}

/** Return a shallow-cloned components map with evaluated bindings applied (e.g. `text.text`, `light.intensity`, `sky.hours`). */
export function applyBindingsToComponents(baseComps, boundMap) {
  if (!boundMap || typeof boundMap !== "object") return baseComps;
  const entries = Object.entries(boundMap);
  if (entries.length === 0) return baseComps;
  const out = { ...(baseComps ?? {}) };
  for (const [field, val] of entries) {
    if (val === undefined) continue;
    const parts = splitBindField(field);
    if (!parts) continue;
    const { comp: compKey, path: fieldPath } = parts;
    const existing = out[compKey];
    const nextComp = existing && typeof existing === "object" && !Array.isArray(existing) ? { ...existing } : {};
    setNested(nextComp, fieldPath, val);
    out[compKey] = nextComp;
  }
  return out;
}
