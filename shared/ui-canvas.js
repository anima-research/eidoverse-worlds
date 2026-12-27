// shared/ui-canvas.js — ui-canvas[:<k>] validation, phishing guard, viewer-mode UiDoc evaluation & text readout.
// Pure JS: zero Node/DOM dependencies.

import { utf8Len } from "./protocol/fold.js";
import { SLUG_KEY_RE } from "./rules.js";
import { validateExpr, evalExpr, identToSlug, lexicalRootOf } from "./expr.js";
import { readVarDef } from "./vars.js";
import { readLeaderboard, leaderboardConfig } from "./leaderboard.js";

export const MAX_UI_CANVAS_KEYS = 4;
export const MAX_UI_DOC_BYTES = 16 * 1024;
export const MAX_UI_MARKDOWN_BYTES = 64 * 1024;
export const MAX_UI_NODES = 256;
export const MAX_UI_REPEAT_ROWS = 64;
export const DEFAULT_UI_MAX_RANGE = 4;

const ALLOWED_CANVAS_KEYS = new Set([
  "space", "lang", "direction", "pointsPerMetre", "doc", "markdown", "theme",
  "who", "size", "shape", "arcDeg", "lit", "maxRange", "anchor", "vrPlacement", "activeWhen",
]);
const ALLOWED_SPACE = new Set(["world", "hud"]);
const ALLOWED_DIRECTION = new Set(["auto", "ltr", "rtl"]);
const ALLOWED_THEME = new Set(["system-dark", "system-light", "parchment", "arcade-neon", "glass"]);
const ALLOWED_SHAPE = new Set(["flat", "cylinder", "billboard"]);
const ALLOWED_LIT = new Set(["self", "scene"]);
const ALLOWED_ANCHOR = new Set([
  "center", "top", "bottom", "left", "right", "top-left", "top-right", "bottom-left", "bottom-right",
]);
const ALLOWED_VR_PLACEMENT = new Set(["wrist", "torso-arc", "head-locked"]);
const ALLOWED_NODE_KINDS = new Set([
  "flex", "grid", "scroll", "tabs", "card", "modal", "label", "markdown",
  "image", "button", "toggle", "slider", "select", "text-input", "progress", "table", "color-picker",
]);
const ALLOWED_NODE_KEYS = new Set([
  "id", "kind", "repeat", "text", "bindText", "value", "src", "bindSrc", "var", "action",
  "dragValue", "dropAccept", "dropAction", "swatches", "min", "max", "step", "options",
  "maxLen", "columns", "rowsFrom", "visibleIf", "disabledIf", "style", "bindStyle", "children",
]);
const ALLOWED_BIND_STYLE_KEYS = new Set(["bg", "color", "borderColor", "opacity"]);
const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;
const SHA256_RE = /^sha256:[0-9a-f]{64}$/;

/** Phishing guard on `text-input` labels/ids/actions: refuses credential/secret harvesting prompts. */
export const PHISHING_INPUT_RE = /\b(pass(word|code|phrase)|pin\s*code|secret\s*key|private\s*key|seed\s*phrase|recovery\s*phrase|credit\s*card|cvv|ssn|social\s*security|auth\s*token|api\s*key|login\s*credentials?)\b/i;

function isSafeColorVal(v) {
  if (typeof v === "number" && Number.isInteger(v) && v >= 0 && v <= 0xffffff) return true;
  if (typeof v === "string" && HEX_COLOR_RE.test(v)) return true;
  return false;
}

function checkUiNode(at, node, counter, seenIds) {
  if (!node || typeof node !== "object" || Array.isArray(node)) {
    return { code: "shape", reason: `${at} must be a UiNode object`, fix: "pass { id, kind, ... }" };
  }
  counter.count++;
  if (counter.count > MAX_UI_NODES) {
    return { code: "bounds", reason: `${at}: UiDoc exceeds max ${MAX_UI_NODES} nodes`, fix: "reduce UiNode count" };
  }
  for (const k of Object.keys(node)) {
    if (!ALLOWED_NODE_KEYS.has(k)) {
      return { code: "schema", reason: `${at}: unknown UiNode key '${k}'`, fix: "remove unknown key" };
    }
  }
  if (typeof node.id !== "string" || !SLUG_KEY_RE.test(node.id)) {
    return { code: "schema", reason: `${at}.id must match SLUG_KEY`, fix: "use lowercase slug id" };
  }
  if (seenIds.has(node.id)) {
    return { code: "schema", reason: `${at}: duplicate UiNode id '${node.id}'`, fix: "give every UiNode a unique id" };
  }
  seenIds.add(node.id);

  if (!ALLOWED_NODE_KINDS.has(node.kind)) {
    return { code: "shape", reason: `${at}.kind '${node.kind}' is not a valid UiNode kind`, fix: `use one of: ${[...ALLOWED_NODE_KINDS].join(", ")}` };
  }

  // Phishing guard on text-input
  if (node.kind === "text-input") {
    const probe = `${node.id} ${node.text ?? ""} ${node.action ?? ""}`;
    if (PHISHING_INPUT_RE.test(probe)) {
      return { code: "shape", reason: `${at}: text-input may not request passwords, keys, or credentials`, fix: "remove credential/password prompt" };
    }
  }

  if (node.repeat !== undefined && (typeof node.repeat !== "string" || !SLUG_KEY_RE.test(node.repeat))) {
    return { code: "schema", reason: `${at}.repeat must be a SLUG_KEY list variable name`, fix: "pass a list variable slug" };
  }
  if (node.maxLen !== undefined && (!Number.isInteger(node.maxLen) || node.maxLen < 1 || node.maxLen > 1000)) {
    return { code: "bounds", reason: `${at}.maxLen must be 1..1000`, fix: "set maxLen between 1 and 1000" };
  }

  for (const exprKey of ["bindText", "value", "bindSrc", "visibleIf", "disabledIf", "dragValue", "dropAccept"]) {
    if (node[exprKey] !== undefined) {
      if (typeof node[exprKey] !== "string") {
        return { code: "shape", reason: `${at}.${exprKey} must be an expression string`, fix: "pass a viewer-mode expression string" };
      }
      const res = validateExpr(node[exprKey], { mode: "viewer" });
      if (!res.ok) return { code: res.code, reason: `${at}.${exprKey}: ${res.reason}`, fix: res.fix };
    }
  }

  if (node.bindStyle !== undefined) {
    if (!node.bindStyle || typeof node.bindStyle !== "object" || Array.isArray(node.bindStyle)) {
      return { code: "shape", reason: `${at}.bindStyle must be an object`, fix: "pass { bg?, color?, borderColor?, opacity? }" };
    }
    for (const [k, expr] of Object.entries(node.bindStyle)) {
      if (!ALLOWED_BIND_STYLE_KEYS.has(k)) {
        return { code: "schema", reason: `${at}.bindStyle: unknown key '${k}'`, fix: "allowed: bg, color, borderColor, opacity" };
      }
      if (typeof expr !== "string") {
        return { code: "shape", reason: `${at}.bindStyle.${k} must be an expression string`, fix: "pass an expression string" };
      }
      const res = validateExpr(expr, { mode: "viewer" });
      if (!res.ok) return { code: res.code, reason: `${at}.bindStyle.${k}: ${res.reason}`, fix: res.fix };
    }
  }

  if (node.rowsFrom !== undefined) {
    if (typeof node.rowsFrom !== "string" || (!SLUG_KEY_RE.test(node.rowsFrom) && !/^leaderboard:[a-z][a-z0-9-]{0,31}$/.test(node.rowsFrom))) {
      return { code: "shape", reason: `${at}.rowsFrom must be '<listVarSlug>' or 'leaderboard:<boardSlug>'`, fix: "e.g. 'leaderboard:golf-par'" };
    }
  }

  if (node.children !== undefined) {
    if (!Array.isArray(node.children)) {
      return { code: "shape", reason: `${at}.children must be an array of UiNodes`, fix: "pass an array" };
    }
    for (let i = 0; i < node.children.length; i++) {
      const bad = checkUiNode(`${at}.children[${i}]`, node.children[i], counter, seenIds);
      if (bad) return bad;
    }
  }
  return null;
}

/** Validate `ui-canvas` or `ui-canvas:<k>` component value. Returns null or `{ code, reason, fix }`. */
export function checkUiCanvasDef(at, v, { entityId, comp, inPlot = false } = {}) {
  if (typeof comp === "string" && comp.startsWith("ui-canvas:")) {
    const slug = comp.slice(10);
    if (!SLUG_KEY_RE.test(slug)) {
      return { code: "schema", reason: `${at}: ui-canvas key '${slug}' must match SLUG_KEY`, fix: "use lowercase slug" };
    }
  }
  if (!v || typeof v !== "object" || Array.isArray(v)) {
    return { code: "shape", reason: `${at} must be an object`, fix: "pass { doc?, markdown?, space?, ... }" };
  }
  for (const k of Object.keys(v)) {
    if (!ALLOWED_CANVAS_KEYS.has(k)) {
      return { code: "schema", reason: `${at}: unknown key '${k}'`, fix: "remove unknown key" };
    }
  }
  const space = v.space ?? (entityId === "@world" ? "hud" : "world");
  if (!ALLOWED_SPACE.has(space)) {
    return { code: "shape", reason: `${at}.space must be 'world' or 'hud'`, fix: "use 'world' or 'hud'" };
  }
  if (inPlot && space === "hud") {
    return { code: "plot-restricted", reason: `${at}: space 'hud' is not allowed inside a guest plot`, fix: "use space: 'world' inside a plot" };
  }
  if (v.direction !== undefined && !ALLOWED_DIRECTION.has(v.direction)) {
    return { code: "shape", reason: `${at}.direction must be 'auto', 'ltr', or 'rtl'`, fix: "use 'auto', 'ltr', or 'rtl'" };
  }
  if (v.pointsPerMetre !== undefined && (typeof v.pointsPerMetre !== "number" || !Number.isFinite(v.pointsPerMetre) || v.pointsPerMetre < 50 || v.pointsPerMetre > 2000)) {
    return { code: "bounds", reason: `${at}.pointsPerMetre must be 50..2000`, fix: "set pointsPerMetre between 50 and 2000" };
  }
  if (v.theme !== undefined && !ALLOWED_THEME.has(v.theme)) {
    return { code: "shape", reason: `${at}.theme must be a valid theme`, fix: `use one of: ${[...ALLOWED_THEME].join(", ")}` };
  }
  if (v.shape !== undefined && !ALLOWED_SHAPE.has(v.shape)) {
    return { code: "shape", reason: `${at}.shape must be 'flat', 'cylinder', or 'billboard'`, fix: "use 'flat', 'cylinder', or 'billboard'" };
  }
  if (v.arcDeg !== undefined && (typeof v.arcDeg !== "number" || !Number.isFinite(v.arcDeg) || v.arcDeg < 15 || v.arcDeg > 180)) {
    return { code: "bounds", reason: `${at}.arcDeg must be 15..180`, fix: "set arcDeg between 15 and 180" };
  }
  if (v.lit !== undefined && !ALLOWED_LIT.has(v.lit)) {
    return { code: "shape", reason: `${at}.lit must be 'self' or 'scene'`, fix: "use 'self' or 'scene'" };
  }
  if (v.maxRange !== undefined && (typeof v.maxRange !== "number" || !Number.isFinite(v.maxRange) || v.maxRange < 0.5 || v.maxRange > 50)) {
    return { code: "bounds", reason: `${at}.maxRange must be 0.5..50`, fix: "set maxRange between 0.5 and 50" };
  }
  if (v.anchor !== undefined && !ALLOWED_ANCHOR.has(v.anchor)) {
    return { code: "shape", reason: `${at}.anchor is invalid`, fix: "use e.g. 'bottom-right' or 'center'" };
  }
  if (v.vrPlacement !== undefined && !ALLOWED_VR_PLACEMENT.has(v.vrPlacement)) {
    return { code: "shape", reason: `${at}.vrPlacement must be 'wrist', 'torso-arc', or 'head-locked'`, fix: "use 'wrist', 'torso-arc', or 'head-locked'" };
  }
  if (v.size !== undefined) {
    if (!Array.isArray(v.size) || v.size.length !== 2 || !v.size.every((n) => typeof n === "number" && Number.isFinite(n) && n >= 0.1 && n <= 20)) {
      return { code: "bounds", reason: `${at}.size must be [w, h] with each 0.1..20`, fix: "e.g. [1.6, 1]" };
    }
  }
  if (v.activeWhen !== undefined) {
    if (typeof v.activeWhen !== "string") {
      return { code: "shape", reason: `${at}.activeWhen must be an expression string`, fix: "pass a viewer-mode expression" };
    }
    const res = validateExpr(v.activeWhen, { mode: "viewer" });
    if (!res.ok) return { code: res.code, reason: `${at}.activeWhen: ${res.reason}`, fix: res.fix };
  }
  if (v.markdown !== undefined) {
    if (typeof v.markdown !== "string") {
      return { code: "shape", reason: `${at}.markdown must be a string or sha256 ref`, fix: "pass markdown text" };
    }
    if (!SHA256_RE.test(v.markdown) && utf8Len(v.markdown) > MAX_UI_MARKDOWN_BYTES) {
      return { code: "bounds", reason: `${at}.markdown exceeds ${MAX_UI_MARKDOWN_BYTES} bytes`, fix: "shorten markdown" };
    }
  }
  if (v.doc !== undefined) {
    if (typeof v.doc === "string") {
      if (!SHA256_RE.test(v.doc)) {
        return { code: "shape", reason: `${at}.doc string must be 'sha256:<64>'`, fix: "pass a UiDoc object or sha256 hash" };
      }
    } else if (v.doc && typeof v.doc === "object" && !Array.isArray(v.doc)) {
      if (utf8Len(JSON.stringify(v.doc)) > MAX_UI_DOC_BYTES) {
        return { code: "bounds", reason: `${at}.doc exceeds ${MAX_UI_DOC_BYTES} bytes`, fix: "shrink UiDoc" };
      }
      if (!v.doc.root || typeof v.doc.root !== "object") {
        return { code: "schema", reason: `${at}.doc.root is required`, fix: "provide { root: { id, kind, ... } }" };
      }
      const badRoot = checkUiNode(`${at}.doc.root`, v.doc.root, { count: 0 }, new Set());
      if (badRoot) return badRoot;
    } else {
      return { code: "shape", reason: `${at}.doc must be a UiDoc object or sha256 ref`, fix: "pass { root: ... }" };
    }
  }
  return null;
}

/** Find a UiNode by id in a UiDoc tree. */
export function findUiNode(doc, nodeId) {
  if (!doc || typeof doc !== "object" || !doc.root) return null;
  const walk = (n) => {
    if (!n || typeof n !== "object") return null;
    if (n.id === nodeId) return n;
    if (Array.isArray(n.children)) {
      for (const ch of n.children) {
        const hit = walk(ch);
        if (hit) return hit;
      }
    }
    return null;
  };
  return walk(doc.root);
}

function makeViewerCtx(w, st, entityId, viewerId, { resolveName, now, item, index } = {}) {
  const resolveVar = (ident) => {
    const slug = identToSlug(ident);
    const tryEntity = (eid) => {
      const def = readVarDef(st?.entities?.[eid]?.c?.[`var:${slug}`]);
      if (!def) return undefined;
      if (def.seenBy === "nobody") return undefined;
      if (def.seenBy === "self" && def.per !== "person") return undefined;
      const scopeActor = def.per === "person" ? (viewerId ?? null) : null;
      const addr = `${eid}/var:${slug}`;
      const val = w?.play?.getValue?.(addr, scopeActor);
      return val !== undefined ? val : def.start;
    };
    const direct = tryEntity(entityId);
    if (direct !== undefined) return direct;
    if (entityId !== "@world") {
      const root = lexicalRootOf(st, entityId);
      if (root && root !== entityId) {
        const onRoot = tryEntity(root);
        if (onRoot !== undefined) return onRoot;
      }
      const onWorld = tryEntity("@world");
      if (onWorld !== undefined) return onWorld;
    }
    return null;
  };
  return {
    mode: "viewer",
    selfId: entityId,
    viewer: viewerId ?? null,
    time: Math.floor((now ?? Date.now()) / 1000),
    ...(item !== undefined ? { item } : {}),
    ...(index !== undefined ? { index } : {}),
    resolveVar,
    readVar: (_eid, slug) => resolveVar(slug),
    nameOf: (id) => (typeof resolveName === "function" ? (resolveName(id) ?? String(id ?? "")) : String(id ?? "")),
  };
}

function safeEval(expr, ctx) {
  try {
    return evalExpr(expr, ctx);
  } catch {
    return null;
  }
}

/** Evaluate a `ui-canvas` definition for `viewerId` (resolving `activeWhen`, `bindText`, `repeat`, `rowsFrom: "leaderboard:<k>"`, etc.). */
export function evalUiCanvas(w, st, entityId, def, viewerId, { resolveName, now = w?.now?.() ?? Date.now() } = {}) {
  if (!def || typeof def !== "object") return null;
  const baseCtx = makeViewerCtx(w, st, entityId, viewerId, { resolveName, now });
  if (typeof def.activeWhen === "string" && !safeEval(def.activeWhen, baseCtx)) {
    return { active: false, space: def.space ?? (entityId === "@world" ? "hud" : "world") };
  }

  const evalNode = (node, ctx) => {
    if (!node || typeof node !== "object") return null;
    if (typeof node.visibleIf === "string" && !safeEval(node.visibleIf, ctx)) return null;

    // Repeat expansion (list var <= 64 rows, binds @item & @index)
    if (typeof node.repeat === "string") {
      const list = ctx.resolveVar(node.repeat);
      const arr = Array.isArray(list) ? list.slice(0, MAX_UI_REPEAT_ROWS) : [];
      const { repeat: _r, ...rest } = node;
      return arr.map((item, index) => {
        const itemCtx = { ...ctx, item, index };
        const rendered = evalNode({ ...rest, id: `${node.id}[${index}]` }, itemCtx);
        return rendered;
      }).filter(Boolean);
    }

    const out = { id: node.id, kind: node.kind };
    if (typeof node.bindText === "string") {
      const t = safeEval(node.bindText, ctx);
      out.text = t === null || t === undefined ? "" : String(t);
    } else if (typeof node.text === "string") {
      out.text = node.text;
    }
    if (typeof node.value === "string") out.value = safeEval(node.value, ctx);
    if (typeof node.disabledIf === "string") out.disabled = !!safeEval(node.disabledIf, ctx);
    if (typeof node.action === "string") out.action = node.action;
    if (typeof node.var === "string") {
      out.var = node.var;
      out.varValue = ctx.resolveVar(node.var);
    }
    if (node.bindStyle && typeof node.bindStyle === "object") {
      const bs = {};
      for (const [k, expr] of Object.entries(node.bindStyle)) {
        const val = safeEval(expr, ctx);
        if (k === "opacity" && typeof val === "number" && Number.isFinite(val)) bs.opacity = Math.max(0, Math.min(1, val));
        else if (k !== "opacity" && isSafeColorVal(val)) bs[k] = val;
      }
      if (Object.keys(bs).length) out.bindStyle = bs;
    }
    if (node.kind === "table" && typeof node.rowsFrom === "string") {
      out.columns = Array.isArray(node.columns) ? node.columns : ["rank", "name", "score"];
      if (node.rowsFrom.startsWith("leaderboard:")) {
        const boardSlug = node.rowsFrom.slice(12);
        const boardDef = st?.entities?.["@world"]?.c?.[`leaderboard:${boardSlug}`];
        const cfg = leaderboardConfig(boardDef);
        out.title = cfg.title;
        out.rows = readLeaderboard(w?.play, boardSlug, boardDef, resolveName);
      } else {
        const list = ctx.resolveVar(node.rowsFrom);
        out.rows = Array.isArray(list) ? list.slice(0, MAX_UI_REPEAT_ROWS) : [];
      }
    }
    if (Array.isArray(node.children)) {
      const ch = [];
      for (const child of node.children) {
        const res = evalNode(child, ctx);
        if (Array.isArray(res)) ch.push(...res);
        else if (res) ch.push(res);
      }
      if (ch.length) out.children = ch;
    }
    return out;
  };

  return {
    active: true,
    space: def.space ?? (entityId === "@world" ? "hud" : "world"),
    theme: def.theme ?? "system-dark",
    markdown: typeof def.markdown === "string" && !SHA256_RE.test(def.markdown) ? def.markdown : undefined,
    root: def.doc && typeof def.doc === "object" ? evalNode(def.doc.root, baseCtx) : undefined,
  };
}

/** Format an evaluated `ui-canvas` tree as a concise plain-text readout (for `perceive` / `/mcpl` `inspect`). */
export function formatUiReadout(evalCanvas) {
  if (!evalCanvas || !evalCanvas.active) return "";
  const lines = [];
  if (evalCanvas.markdown) lines.push(evalCanvas.markdown.trim());
  const walk = (n) => {
    if (!n) return;
    if (n.kind === "label" || n.kind === "markdown") {
      if (n.text) lines.push(n.text);
    } else if (n.kind === "button") {
      lines.push(`[${n.text || n.id}]${n.disabled ? " (disabled)" : ""}${n.value !== undefined ? ` = ${n.value}` : ""}`);
    } else if (n.kind === "table" && Array.isArray(n.rows)) {
      if (n.title) lines.push(`== ${n.title} ==`);
      for (const row of n.rows) {
        if (row && typeof row === "object" && row.rank !== undefined) {
          lines.push(`#${row.rank} ${row.name}: ${row.formatted ?? row.score}`);
        } else {
          lines.push(typeof row === "object" ? JSON.stringify(row) : String(row));
        }
      }
    } else if (n.text) {
      lines.push(n.text);
    }
    if (Array.isArray(n.children)) {
      for (const ch of n.children) walk(ch);
    }
  };
  if (evalCanvas.root) walk(evalCanvas.root);
  return lines.join("\n");
}
