// shared/expr.js — Pure deterministic recursive-descent expression parser & evaluator.
// Zero eval / new Function. Bounded AST depth (<= 32) and node count (<= 256).
// Pure JS: zero Node/DOM dependencies.

import { jcs, utf8Len } from "./protocol/fold.js";
import { qAxisAngle } from "./rot.js";
import { worldPose } from "./protocol/sim-layer.js";
import { resolvePreset, sampleGradient, sampleCurve } from "./presets.js";

export const MAX_EXPR_BYTES = 2048;
export const MAX_AST_DEPTH = 32;
export const MAX_AST_NODES = 256;
export const MAX_JOIN_BYTES = 1024;

const FORBIDDEN_PROPS = new Set(["__proto__", "constructor", "prototype"]);
const TIMER_PROPS = new Set(["left", "elapsed", "running", "progress"]);
const FSM_PROPS = new Set(["state", "since"]);

export class ExprError extends Error {
  constructor(code, reason, pos = 0) {
    super(reason);
    this.name = "ExprError";
    this.code = code;
    this.reason = reason;
    this.pos = pos;
  }
}

/** Convert an identifier (`my_score`) to a var/timer slug (`my-score`). */
export function identToSlug(name) {
  return String(name).replace(/_/g, "-");
}

/** Lexical object-root walk for expression variables & rule scoping:
 *  climbs `parent.to` to the nearest `object-root`, stopping at any `socket` or `plot` boundary. */
export function lexicalRootOf(st, id) {
  if (!st?.entities || !id || id === "@world") return id;
  let at = id;
  for (let n = 0; n < 64; n++) {
    const c = st.entities[at]?.c;
    if (!c) return id;
    if (c.socket !== undefined || c.plot !== undefined) return id;
    if (c["object-root"] !== undefined) return at;
    const up = c.parent?.to;
    if (typeof up !== "string" || up === id || up === at) return id;
    at = up;
  }
  return id;
}

/** JCS-based deep equality (identical on arrays/objects regardless of key order, exact on primitives). */
export function deepEqual(a, b) {
  if (a === b) return true;
  if (a === null || b === null || typeof a !== "object" || typeof b !== "object") return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  try {
    return jcs(a) === jcs(b);
  } catch {
    return false;
  }
}

// ── Tokenizer ────────────────────────────────────────────────────────────────

function tokenize(src) {
  if (typeof src !== "string") throw new ExprError("syntax", "expression must be a string", 0);
  if (utf8Len(src) > MAX_EXPR_BYTES) throw new ExprError("syntax", `expression exceeds ${MAX_EXPR_BYTES} bytes`, 0);
  const tokens = [];
  let i = 0;
  const n = src.length;

  while (i < n) {
    const ch = src[i];
    if (ch === " " || ch === "\t" || ch === "\n" || ch === "\r") { i++; continue; }

    // Numbers (hex 0x... or decimal / float / scientific)
    if ((ch >= "0" && ch <= "9") || (ch === "." && i + 1 < n && src[i + 1] >= "0" && src[i + 1] <= "9")) {
      const start = i;
      if (ch === "0" && (src[i + 1] === "x" || src[i + 1] === "X")) {
        i += 2;
        const hexStart = i;
        while (i < n && /[0-9a-fA-F]/.test(src[i])) i++;
        if (i === hexStart) throw new ExprError("syntax", `invalid hex literal at ${start}`, start);
        if (i < n && /[g-zG-Z_]/.test(src[i])) throw new ExprError("syntax", `invalid hex literal at ${start}`, start);
        const val = parseInt(src.slice(hexStart, i), 16);
        if (!Number.isSafeInteger(val)) throw new ExprError("syntax", `hex literal out of range at ${start}`, start);
        tokens.push({ type: "num", value: val, pos: start });
        continue;
      }
      let hasDot = false;
      while (i < n && src[i] >= "0" && src[i] <= "9") i++;
      if (i < n && src[i] === ".") {
        hasDot = true;
        i++;
        while (i < n && src[i] >= "0" && src[i] <= "9") i++;
      }
      if (i < n && (src[i] === "e" || src[i] === "E")) {
        i++;
        if (i < n && (src[i] === "+" || src[i] === "-")) i++;
        const expStart = i;
        while (i < n && src[i] >= "0" && src[i] <= "9") i++;
        if (i === expStart) throw new ExprError("syntax", `invalid exponent at ${start}`, start);
      }
      if (i < n && /[a-zA-Z_]/.test(src[i])) throw new ExprError("syntax", `unexpected identifier after number at ${i}`, i);
      const raw = src.slice(start, i);
      const val = Number(raw);
      if (!Number.isFinite(val)) throw new ExprError("syntax", `non-finite number '${raw}' at ${start}`, start);
      tokens.push({ type: "num", value: Object.is(val, -0) ? 0 : val, pos: start, hasDot });
      continue;
    }

    // String literals ('...' or "...")
    if (ch === '"' || ch === "'") {
      const quote = ch;
      const start = i++;
      let out = "";
      let closed = false;
      while (i < n) {
        const c = src[i++];
        if (c === quote) { closed = true; break; }
        if (c === "\n" || c === "\r") throw new ExprError("syntax", `unterminated string at ${start}`, start);
        if (c === "\\") {
          if (i >= n) throw new ExprError("syntax", `unterminated escape at ${i}`, i);
          const esc = src[i++];
          if (esc === "n") out += "\n";
          else if (esc === "r") out += "\r";
          else if (esc === "t") out += "\t";
          else if (esc === "\\") out += "\\";
          else if (esc === "'") out += "'";
          else if (esc === '"') out += '"';
          else if (esc === "/") out += "/";
          else if (esc === "u") {
            const hex = src.slice(i, i + 4);
            if (!/^[0-9a-fA-F]{4}$/.test(hex)) throw new ExprError("syntax", `bad unicode escape at ${i - 2}`, i - 2);
            out += String.fromCharCode(parseInt(hex, 16));
            i += 4;
          } else {
            throw new ExprError("syntax", `unknown escape '\\${esc}' at ${i - 2}`, i - 2);
          }
        } else {
          out += c;
        }
      }
      if (!closed) throw new ExprError("syntax", `unterminated string at ${start}`, start);
      tokens.push({ type: "str", value: out, pos: start });
      continue;
    }

    // @-references (@by, @thing, @from, @time, @data, @world, @self)
    if (ch === "@") {
      const start = i++;
      const nameStart = i;
      while (i < n && /[a-zA-Z0-9_-]/.test(src[i])) i++;
      if (i === nameStart) throw new ExprError("syntax", `expected name after '@' at ${start}`, start);
      tokens.push({ type: "at", value: "@" + src.slice(nameStart, i), pos: start });
      continue;
    }

    // Identifiers and keywords
    if ((ch >= "a" && ch <= "z") || (ch >= "A" && ch <= "Z") || ch === "_") {
      const start = i++;
      while (i < n && /[a-zA-Z0-9_]/.test(src[i])) i++;
      const word = src.slice(start, i);
      if (word === "true") tokens.push({ type: "bool", value: true, pos: start });
      else if (word === "false") tokens.push({ type: "bool", value: false, pos: start });
      else if (word === "null") tokens.push({ type: "null", value: null, pos: start });
      else tokens.push({ type: "ident", value: word, pos: start });
      continue;
    }

    // Two-character operators
    const two = src.slice(i, i + 2);
    if (two === "==" || two === "!=" || two === "<=" || two === ">=" || two === "&&" || two === "||") {
      tokens.push({ type: "op", value: two, pos: i });
      i += 2;
      continue;
    }

    // Single-character operators and punctuation
    if ("+-*/%<>!?:()[]{},.".includes(ch)) {
      tokens.push({ type: "punc", value: ch, pos: i });
      i++;
      continue;
    }

    throw new ExprError("syntax", `unexpected character ${JSON.stringify(ch)} at ${i}`, i);
  }

  tokens.push({ type: "eof", value: "", pos: n });
  return tokens;
}

// ── Recursive-Descent Parser ─────────────────────────────────────────────────

export function parseExpr(src) {
  const tokens = tokenize(src);
  let pos = 0;
  let nodes = 0;

  const peek = () => tokens[pos];
  const next = () => tokens[pos++];
  const node = (obj) => {
    nodes++;
    if (nodes > MAX_AST_NODES) {
      throw new ExprError("syntax", `expression exceeds max AST node count (${MAX_AST_NODES})`, peek().pos);
    }
    return obj;
  };
  const checkDepth = (d) => {
    if (d > MAX_AST_DEPTH) {
      throw new ExprError("syntax", `expression exceeds max AST depth (${MAX_AST_DEPTH})`, peek().pos);
    }
  };

  function expect(type, val) {
    const t = peek();
    if (t.type !== type || (val !== undefined && t.value !== val)) {
      throw new ExprError("syntax", `expected ${val ?? type}, got ${t.value || t.type} at ${t.pos}`, t.pos);
    }
    return next();
  }

  function parseTernary(d) {
    checkDepth(d);
    let expr = parseLogOr(d);
    if (peek().type === "punc" && peek().value === "?") {
      next();
      const cons = parseTernary(d + 1);
      expect("punc", ":");
      const alt = parseTernary(d + 1);
      expr = node({ type: "ternary", test: expr, cons, alt });
    }
    return expr;
  }

  function parseLogOr(d) {
    let left = parseLogAnd(d);
    while (peek().type === "op" && peek().value === "||") {
      next();
      const right = parseLogAnd(d);
      left = node({ type: "logical", op: "||", left, right });
    }
    return left;
  }

  function parseLogAnd(d) {
    let left = parseEquality(d);
    while (peek().type === "op" && peek().value === "&&") {
      next();
      const right = parseEquality(d);
      left = node({ type: "logical", op: "&&", left, right });
    }
    return left;
  }

  function parseEquality(d) {
    let left = parseRelational(d);
    while (peek().type === "op" && (peek().value === "==" || peek().value === "!=")) {
      const op = next().value;
      const right = parseRelational(d);
      left = node({ type: "binary", op, left, right });
    }
    return left;
  }

  function parseRelational(d) {
    let left = parseAdditive(d);
    while (
      (peek().type === "op" && (peek().value === "<=" || peek().value === ">=")) ||
      (peek().type === "punc" && (peek().value === "<" || peek().value === ">"))
    ) {
      const op = next().value;
      const right = parseAdditive(d);
      left = node({ type: "binary", op, left, right });
    }
    return left;
  }

  function parseAdditive(d) {
    let left = parseMultiplicative(d);
    while (peek().type === "punc" && (peek().value === "+" || peek().value === "-")) {
      const op = next().value;
      const right = parseMultiplicative(d);
      left = node({ type: "binary", op, left, right });
    }
    return left;
  }

  function parseMultiplicative(d) {
    let left = parseUnary(d);
    while (peek().type === "punc" && (peek().value === "*" || peek().value === "/" || peek().value === "%")) {
      const op = next().value;
      const right = parseUnary(d);
      left = node({ type: "binary", op, left, right });
    }
    return left;
  }

  function parseUnary(d) {
    checkDepth(d);
    if (peek().type === "punc" && (peek().value === "!" || peek().value === "-" || peek().value === "+")) {
      const op = next().value;
      const arg = parseUnary(d + 1);
      return node({ type: "unary", op, arg });
    }
    return parsePostfix(d);
  }

  function parsePostfix(d) {
    let expr = parsePrimary(d);
    for (;;) {
      const t = peek();
      if (t.type === "punc" && t.value === ".") {
        next();
        const prop = peek();
        if (prop.type !== "ident" && prop.type !== "bool" && prop.type !== "null") {
          throw new ExprError("syntax", `expected property name after '.' at ${prop.pos}`, prop.pos);
        }
        next();
        expr = node({ type: "member", object: expr, prop: String(prop.value) });
        continue;
      }
      if (t.type === "punc" && t.value === "[") {
        next();
        const index = parseTernary(d + 1);
        expect("punc", "]");
        expr = node({ type: "index", object: expr, index });
        continue;
      }
      if (t.type === "punc" && t.value === "(") {
        if (expr.type !== "ident") {
          throw new ExprError("syntax", `only named builtin functions may be called at ${t.pos}`, t.pos);
        }
        next();
        const args = [];
        if (!(peek().type === "punc" && peek().value === ")")) {
          for (;;) {
            args.push(parseTernary(d + 1));
            if (peek().type === "punc" && peek().value === ",") { next(); continue; }
            break;
          }
        }
        expect("punc", ")");
        expr = node({ type: "call", callee: expr.name, args });
        continue;
      }
      break;
    }
    return expr;
  }

  function parsePrimary(d) {
    checkDepth(d);
    const t = peek();
    if (t.type === "num" || t.type === "str" || t.type === "bool" || t.type === "null") {
      next();
      return node({ type: "lit", value: t.value });
    }
    if (t.type === "at") {
      next();
      return node({ type: "at", name: t.value });
    }
    if (t.type === "ident") {
      next();
      return node({ type: "ident", name: t.value });
    }
    if (t.type === "punc" && t.value === "(") {
      next();
      const inner = parseTernary(d + 1);
      expect("punc", ")");
      return inner;
    }
    if (t.type === "punc" && t.value === "[") {
      next();
      const items = [];
      if (!(peek().type === "punc" && peek().value === "]")) {
        for (;;) {
          items.push(parseTernary(d + 1));
          if (peek().type === "punc" && peek().value === ",") { next(); continue; }
          break;
        }
      }
      expect("punc", "]");
      return node({ type: "array", items });
    }
    if (t.type === "punc" && t.value === "{") {
      next();
      const entries = [];
      if (!(peek().type === "punc" && peek().value === "}")) {
        for (;;) {
          const k = peek();
          let key;
          if (k.type === "ident" || k.type === "str") { key = String(k.value); next(); }
          else throw new ExprError("syntax", `expected object key at ${k.pos}`, k.pos);
          expect("punc", ":");
          const val = parseTernary(d + 1);
          entries.push({ key, value: val });
          if (peek().type === "punc" && peek().value === ",") { next(); continue; }
          break;
        }
      }
      expect("punc", "}");
      return node({ type: "object", entries });
    }
    throw new ExprError("syntax", `unexpected token ${t.value || t.type} at ${t.pos}`, t.pos);
  }

  if (peek().type === "eof") {
    throw new ExprError("syntax", "empty expression", 0);
  }
  const ast = parseTernary(1);
  if (peek().type !== "eof") {
    throw new ExprError("syntax", `unexpected trailing token '${peek().value}' at ${peek().pos}`, peek().pos);
  }
  return ast;
}

// ── Static AST analysis ──────────────────────────────────────────────────────

export const BUILTIN_NAMES = new Set([
  "at", "contains", "join", "len",
  "min", "max", "clamp", "abs", "floor", "ceil", "round",
  "quatAxisAngle", "posOf", "varOf", "random", "smooth",
]);

/** Collect static references and calls from a parsed AST (used for write-time checks). */
export function collectExprRefs(ast) {
  const bareVars = new Set();
  const worldVars = new Set();
  const varOfCalls = [];
  const calls = new Set();

  function walk(n) {
    if (!n || typeof n !== "object") return;
    switch (n.type) {
      case "ident":
        bareVars.add(identToSlug(n.name));
        break;
      case "member":
        if (n.object?.type === "at" && n.object.name === "@world") {
          worldVars.add(identToSlug(n.prop));
          return;
        }
        if (n.object?.type === "ident" && (TIMER_PROPS.has(n.prop) || FSM_PROPS.has(n.prop) || (n.object.name === "lever" && n.prop === "value"))) {
          // Could be timer/fsm/lever prop or bare var
          return;
        }
        walk(n.object);
        break;
      case "index":
        walk(n.object);
        walk(n.index);
        break;
      case "call":
        calls.add(n.callee);
        if (n.callee === "varOf" && n.args.length >= 2) {
          const refArg = n.args[0];
          const nameArg = n.args[1];
          const staticRef = refArg.type === "lit" && typeof refArg.value === "string"
            ? refArg.value
            : refArg.type === "at" ? refArg.name : null;
          const staticName = nameArg.type === "lit" && typeof nameArg.value === "string"
            ? identToSlug(nameArg.value)
            : null;
          varOfCalls.push({ refArg, nameArg, staticRef, staticName });
        }
        for (const a of n.args) walk(a);
        break;
      case "unary":
        walk(n.arg);
        break;
      case "binary":
      case "logical":
        walk(n.left);
        walk(n.right);
        break;
      case "ternary":
        walk(n.test);
        walk(n.cons);
        walk(n.alt);
        break;
      case "array":
        for (const x of n.items) walk(x);
        break;
      case "object":
        for (const e of n.entries) walk(e.value);
        break;
    }
  }
  walk(ast);
  return { bareVars, worldVars, varOfCalls, calls };
}

/** Validate an expression string at write time.
 *  `mode`: `"rule"` (forbids `smooth`) | `"bind"` (forbids `random`) | `"any"`.
 *  Returns `{ ok: true, ast, refs }` or `{ ok: false, code, reason, fix }`. */
export function validateExpr(src, { mode = "any" } = {}) {
  let ast;
  try {
    ast = parseExpr(src);
  } catch (err) {
    if (err instanceof ExprError) {
      return { ok: false, code: err.code, reason: err.reason, fix: "check expression syntax, operators, and depth/size limits" };
    }
    return { ok: false, code: "syntax", reason: String(err?.message ?? err), fix: "check expression syntax" };
  }
  const refs = collectExprRefs(ast);
  for (const fn of refs.calls) {
    if (!BUILTIN_NAMES.has(fn)) {
      return { ok: false, code: "syntax", reason: `unknown function '${fn}()'`, fix: `allowed functions: ${[...BUILTIN_NAMES].join(", ")}` };
    }
  }
  if (mode === "rule" && refs.calls.has("smooth")) {
    return { ok: false, code: "syntax", reason: "smooth() is viewer-bind-only and cannot be used in server rules", fix: "use smooth() only in bind:<k> expressions" };
  }
  if (mode === "bind" && refs.calls.has("random")) {
    return { ok: false, code: "syntax", reason: "random() is rule-only and cannot be used in viewer bindings", fix: "use random() only in rule:<k> expressions" };
  }
  return { ok: true, ast, refs };
}

// ── UTF-8 truncation helper for join() ───────────────────────────────────────

function truncateUtf8(str, maxBytes) {
  if (utf8Len(str) <= maxBytes) return { value: str, truncated: false };
  let bytes = 0;
  let end = 0;
  for (let i = 0; i < str.length; i++) {
    const c = str.charCodeAt(i);
    let step = 1;
    let charLen = 1;
    if (c < 0x80) step = 1;
    else if (c < 0x800) step = 2;
    else if (c >= 0xd800 && c <= 0xdbff && i + 1 < str.length && (str.charCodeAt(i + 1) & 0xfc00) === 0xdc00) {
      step = 4;
      charLen = 2;
    } else {
      step = 3;
    }
    if (bytes + step > maxBytes) break;
    bytes += step;
    end = i + charLen;
    if (charLen === 2) i++;
  }
  return { value: str.slice(0, end), truncated: true };
}

// ── Evaluator ────────────────────────────────────────────────────────────────

/** Evaluate a parsed AST or expression string against `ctx`.
 *  ctx = {
 *    mode?: "rule" | "bind" (default "rule"),
 *    selfId?: string,
 *    ruleKey?: string,
 *    by?: string | null,
 *    thing?: string | null,
 *    from?: string | null,
 *    time?: number,
 *    data?: object,
 *    inputs?: Record<string, any>,
 *    state?: FoldState,
 *    presence?: object,
 *    readVar?: (entityId, slug) => any,
 *    readVarOf?: (ref, slug) => any,
 *    readTimer?: (slug) => { left, elapsed, running, progress } | null,
 *    posOf?: (ref) => [x, y, z] | null,
 *    random?: () => number,
 *    smooth?: (x, halfLife) => number,
 *    onDebug?: (entry) => void,
 *  } */
export function evalExpr(srcOrAst, ctx = {}) {
  const ast = typeof srcOrAst === "string" ? parseExpr(srcOrAst) : srcOrAst;
  const mode = ctx.mode ?? "rule";
  const debug = (code, reason, extra = {}) => {
    ctx.onDebug?.({
      code,
      reason,
      entity: ctx.selfId ?? null,
      ...(ctx.ruleKey ? { rule: ctx.ruleKey } : {}),
      ...extra,
    });
  };

  const numOrZero = (v, label) => {
    const n = typeof v === "number" ? v : Number(v);
    if (!Number.isFinite(n)) {
      debug("nan", `non-finite numeric result in ${label}`);
      return 0;
    }
    return Object.is(n, -0) ? 0 : n;
  };

  function resolvePos(ref) {
    const id = ref === "@self" ? ctx.selfId : ref;
    if (typeof ctx.posOf === "function") return ctx.posOf(id);
    if (typeof id === "string" && ctx.presence?.bodies?.[id]?.at) {
      return ctx.presence.bodies[id].at.slice();
    }
    if (typeof id === "string" && ctx.state?.entities?.[id]) {
      const p = worldPose(ctx.state, id);
      if (p?.pos) return p.pos.slice();
    }
    return null;
  }

  function callBuiltin(name, args) {
    switch (name) {
      case "at": {
        const [rec, key] = args;
        if (Array.isArray(rec)) {
          const idx = typeof key === "number" && Number.isInteger(key) ? key : -1;
          return idx >= 0 && idx < rec.length ? rec[idx] : null;
        }
        if (rec && typeof rec === "object" && typeof key === "string" && !FORBIDDEN_PROPS.has(key)) {
          return Object.hasOwn(rec, key) ? rec[key] : null;
        }
        return null;
      }
      case "contains": {
        const [col, item] = args;
        if (Array.isArray(col)) return col.some((x) => deepEqual(x, item));
        if (typeof col === "string") return col.includes(String(item ?? ""));
        if (col && typeof col === "object" && typeof item === "string" && !FORBIDDEN_PROPS.has(item)) {
          return Object.hasOwn(col, item);
        }
        return false;
      }
      case "join": {
        const [list, sepArg] = args;
        if (!Array.isArray(list)) return "";
        const sep = sepArg === undefined || sepArg === null ? "" : String(sepArg);
        let acc = "";
        let accBytes = 0;
        const sepBytes = utf8Len(sep);
        let overflowed = false;
        for (let i = 0; i < list.length; i++) {
          if (i > 0) {
            if (accBytes + sepBytes > MAX_JOIN_BYTES) { overflowed = true; break; }
            acc += sep;
            accBytes += sepBytes;
          }
          const piece = list[i] === null || list[i] === undefined ? "" : String(list[i]);
          const pieceBytes = utf8Len(piece);
          if (accBytes + pieceBytes > MAX_JOIN_BYTES) {
            const rem = MAX_JOIN_BYTES - accBytes;
            acc += truncateUtf8(piece, rem).value;
            overflowed = true;
            break;
          }
          acc += piece;
          accBytes += pieceBytes;
        }
        if (overflowed) {
          debug("bounds", `join() result truncated to ${MAX_JOIN_BYTES} UTF-8 bytes`);
        }
        return acc;
      }
      case "len": {
        const [x] = args;
        if (Array.isArray(x) || typeof x === "string") return x.length;
        if (x && typeof x === "object") return Object.keys(x).length;
        return 0;
      }
      case "min": {
        if (!args.length) return 0;
        let m = numOrZero(args[0], "min()");
        for (let i = 1; i < args.length; i++) {
          const v = numOrZero(args[i], "min()");
          if (v < m) m = v;
        }
        return m;
      }
      case "max": {
        if (!args.length) return 0;
        let m = numOrZero(args[0], "max()");
        for (let i = 1; i < args.length; i++) {
          const v = numOrZero(args[i], "max()");
          if (v > m) m = v;
        }
        return m;
      }
      case "clamp": {
        const x = numOrZero(args[0], "clamp()");
        const lo = numOrZero(args[1], "clamp()");
        const hi = numOrZero(args[2], "clamp()");
        return Math.min(hi, Math.max(lo, x));
      }
      case "abs": return numOrZero(Math.abs(numOrZero(args[0], "abs()")), "abs()");
      case "floor": return numOrZero(Math.floor(numOrZero(args[0], "floor()")), "floor()");
      case "ceil": return numOrZero(Math.ceil(numOrZero(args[0], "ceil()")), "ceil()");
      case "round": return numOrZero(Math.round(numOrZero(args[0], "round()")), "round()");
      case "quatAxisAngle": {
        let axis = args[0];
        const rad = numOrZero(args[1], "quatAxisAngle()");
        if (axis === "x" || axis === "X") axis = [1, 0, 0];
        else if (axis === "y" || axis === "Y") axis = [0, 1, 0];
        else if (axis === "z" || axis === "Z") axis = [0, 0, 1];
        if (!Array.isArray(axis) || axis.length !== 3 || !axis.every((v) => typeof v === "number" && Number.isFinite(v))) {
          debug("nan", "quatAxisAngle() requires a 3-number axis");
          return [0, 0, 0, 1];
        }
        const len = Math.hypot(axis[0], axis[1], axis[2]);
        if (!(len > 1e-12)) {
          debug("nan", "quatAxisAngle() axis cannot be zero");
          return [0, 0, 0, 1];
        }
        return qAxisAngle([axis[0] / len, axis[1] / len, axis[2] / len], rad);
      }
      case "posOf": {
        return resolvePos(args[0]);
      }
      case "varOf": {
        const [ref, varName] = args;
        if (typeof varName !== "string") return null;
        if (varName === "lever.value") {
          const targetId = ref === "@self" || ref === "self" ? ctx.selfId : ref;
          if (typeof ctx.readLever === "function") return ctx.readLever(targetId);
          if (typeof ctx.readPlay === "function") return ctx.readPlay(`${targetId}/lever.value`, null) ?? null;
          return null;
        }
        const slug = identToSlug(varName);
        if (typeof ctx.readVarOf === "function") return ctx.readVarOf(ref, slug);
        if (typeof ctx.readVar === "function") return ctx.readVar(ref, slug);
        return null;
      }
      case "gradient": {
        const [pal, tRaw] = args;
        const t = numOrZero(tRaw, "gradient()");
        let def = null;
        if (pal && typeof pal === "object" && Array.isArray(pal.stops)) {
          def = pal;
        } else if (typeof pal === "string" && pal) {
          if (typeof ctx.readGradient === "function") def = ctx.readGradient(pal);
          if (!def && ctx.state) {
            def = resolvePreset(ctx.state, ctx.selfId, "gradient", pal)?.value
              ?? resolvePreset(ctx.state, ctx.selfId, "gradient", identToSlug(pal))?.value
              ?? null;
          }
        }
        if (!def) return null;
        return sampleGradient(def, t).color;
      }
      case "curve": {
        const [cName, tRaw] = args;
        const t = numOrZero(tRaw, "curve()");
        let def = null;
        if (cName && typeof cName === "object" && Array.isArray(cName.keys)) {
          def = cName;
        } else if (typeof cName === "string" && cName) {
          if (typeof ctx.readCurve === "function") def = ctx.readCurve(cName);
          if (!def && ctx.state) {
            def = resolvePreset(ctx.state, ctx.selfId, "curve", cName)?.value
              ?? resolvePreset(ctx.state, ctx.selfId, "curve", identToSlug(cName))?.value
              ?? null;
          }
        }
        if (!def) return null;
        return numOrZero(sampleCurve(def, t), "curve()");
      }
      case "random": {
        if (mode !== "rule") {
          throw new ExprError("mode", "random() is only allowed in server rules, not viewer bindings");
        }
        return typeof ctx.random === "function" ? ctx.random() : Math.random();
      }
      case "smooth": {
        if (mode !== "bind") {
          throw new ExprError("mode", "smooth() is only allowed in viewer bindings, not server rules");
        }
        const x = numOrZero(args[0], "smooth()");
        const halfLife = numOrZero(args[1] ?? 0.1, "smooth()");
        return typeof ctx.smooth === "function" ? ctx.smooth(x, halfLife) : x;
      }
      default:
        throw new ExprError("syntax", `unknown function '${name}()'`);
    }
  }

  function ev(n) {
    switch (n.type) {
      case "lit":
        return n.value;
      case "array":
        return n.items.map(ev);
      case "object": {
        const o = {};
        for (const e of n.entries) {
          if (!FORBIDDEN_PROPS.has(e.key)) o[e.key] = ev(e.value);
        }
        return o;
      }
      case "at": {
        switch (n.name) {
          case "@by": return ctx.by ?? null;
          case "@thing": return ctx.thing ?? null;
          case "@from": return ctx.from ?? null;
          case "@time": return ctx.time ?? 0;
          case "@data": return ctx.data ?? {};
          case "@self": return ctx.selfId ?? null;
          case "@world": return "@world";
          case "@viewer": return ctx.viewer ?? null;
          default: return null;
        }
      }
      case "ident": {
        if (ctx.inputs && Object.hasOwn(ctx.inputs, n.name)) return ctx.inputs[n.name];
        const slug = identToSlug(n.name);
        if (typeof ctx.readVar === "function") return ctx.readVar(ctx.selfId ?? "@world", slug);
        return null;
      }
      case "member": {
        if (FORBIDDEN_PROPS.has(n.prop)) return null;
        if (n.object.type === "at" && n.object.name === "@world") {
          const slug = identToSlug(n.prop);
          const v = typeof ctx.readVar === "function" ? ctx.readVar("@world", slug) : null;
          if (v !== null && v !== undefined) return v;
          if (typeof ctx.readWorldComp === "function") return ctx.readWorldComp(n.prop);
          return null;
        }
        if (n.object.type === "at" && n.object.name === "@self") {
          if (n.prop === "pos") return ctx.selfPos ?? resolvePos("@self");
          if (n.prop === "speed") return ctx.selfSpeed ?? 0;
          if (n.prop === "lever") {
            if (typeof ctx.readLever === "function") return { value: ctx.readLever(ctx.selfId) };
            if (typeof ctx.readPlay === "function") return { value: ctx.readPlay(`${ctx.selfId}/lever.value`, null) ?? null };
          }
          if (ctx.selfObj && typeof ctx.selfObj === "object" && Object.hasOwn(ctx.selfObj, n.prop)) {
            return ctx.selfObj[n.prop];
          }
          return null;
        }
        if (n.object.type === "ident" && n.object.name === "lever" && n.prop === "value") {
          if (typeof ctx.readLever === "function") return ctx.readLever(ctx.selfId);
          if (typeof ctx.readPlay === "function") return ctx.readPlay(`${ctx.selfId}/lever.value`, null) ?? null;
        }
        if (n.object.type === "ident" && TIMER_PROPS.has(n.prop) && typeof ctx.readTimer === "function") {
          const t = ctx.readTimer(identToSlug(n.object.name));
          if (t && typeof t === "object" && Object.hasOwn(t, n.prop)) return t[n.prop];
        }
        if (n.object.type === "ident" && FSM_PROPS.has(n.prop) && typeof ctx.readFsm === "function") {
          const f = ctx.readFsm(identToSlug(n.object.name));
          if (f && typeof f === "object" && Object.hasOwn(f, n.prop)) return f[n.prop];
        }
        const obj = ev(n.object);
        if (obj === null || obj === undefined || typeof obj !== "object") return null;
        return Object.hasOwn(obj, n.prop) ? obj[n.prop] : null;
      }
      case "index": {
        const obj = ev(n.object);
        const idx = ev(n.index);
        if (Array.isArray(obj)) {
          return typeof idx === "number" && Number.isInteger(idx) && idx >= 0 && idx < obj.length ? obj[idx] : null;
        }
        if (obj && typeof obj === "object" && typeof idx === "string" && !FORBIDDEN_PROPS.has(idx)) {
          return Object.hasOwn(obj, idx) ? obj[idx] : null;
        }
        return null;
      }
      case "call": {
        const args = n.args.map(ev);
        return callBuiltin(n.callee, args);
      }
      case "unary": {
        const v = ev(n.arg);
        if (n.op === "!") return !v;
        if (n.op === "-") return numOrZero(-numOrZero(v, "unary '-'"), "unary '-'");
        if (n.op === "+") return numOrZero(v, "unary '+'");
        return null;
      }
      case "logical": {
        const left = ev(n.left);
        if (n.op === "&&") return left ? ev(n.right) : left;
        if (n.op === "||") return left ? left : ev(n.right);
        return null;
      }
      case "ternary":
        return ev(n.test) ? ev(n.cons) : ev(n.alt);
      case "binary": {
        const l = ev(n.left);
        const r = ev(n.right);
        switch (n.op) {
          case "==": return deepEqual(l, r);
          case "!=": return !deepEqual(l, r);
          case "<": return l < r;
          case "<=": return l <= r;
          case ">": return l > r;
          case ">=": return l >= r;
          case "+": {
            if (typeof l === "string" || typeof r === "string") {
              const res = String(l ?? "") + String(r ?? "");
              const t = truncateUtf8(res, MAX_JOIN_BYTES);
              if (t.truncated) debug("bounds", `string '+' truncated to ${MAX_JOIN_BYTES} UTF-8 bytes`);
              return t.value;
            }
            return numOrZero(numOrZero(l, "'+'") + numOrZero(r, "'+'"), "'+'");
          }
          case "-": return numOrZero(numOrZero(l, "'-'") - numOrZero(r, "'-'"), "'-'");
          case "*": return numOrZero(numOrZero(l, "'*'") * numOrZero(r, "'*'"), "'*'");
          case "/": {
            const a = numOrZero(l, "'/'");
            const b = numOrZero(r, "'/'");
            if (b === 0) {
              debug("nan", "division by zero in '/'");
              return 0;
            }
            return numOrZero(a / b, "'/'");
          }
          case "%": {
            const a = numOrZero(l, "'%'");
            const b = numOrZero(r, "'%'");
            if (b === 0) {
              debug("nan", "modulo by zero in '%'");
              return 0;
            }
            return numOrZero(a % b, "'%'");
          }
          default:
            return null;
        }
      }
      default:
        return null;
    }
  }

  return ev(ast);
}
