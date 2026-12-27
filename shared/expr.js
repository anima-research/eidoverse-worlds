// shared/expr.js — Pure deterministic recursive-descent expression parser & evaluator.
// Strict CEL-like subset: no silent JS coercions, bounded size/depth/nodes/lists.
// Zero eval / new Function. Pure JS: zero Node/DOM dependencies.

import { jcs, utf8Len } from "./protocol/fold.js";
import { rootOf } from "./protocol/objects.js";
import { resolvePreset, sampleGradient, sampleCurve } from "./presets.js";

export const MAX_EXPR_BYTES = 512;
export const MAX_AST_DEPTH = 32;
export const MAX_AST_NODES = 64;
export const MAX_JOIN_BYTES = 1024;
export const MAX_LIST_ITEMS = 64;
export const MAX_LIST_BYTES = 4096;

const FORBIDDEN_PROPS = new Set(["__proto__", "constructor", "prototype"]);
const TIMER_PROPS = new Set(["left", "elapsed", "running", "progress"]);
const FSM_PROPS = new Set(["state", "since"]);

export const ALLOWED_AT_NAMES = new Set([
  "@by", "@thing", "@from", "@time", "@data", "@self", "@world", "@viewer", "@item", "@index",
]);

/** Builtin function arity table: [minArgs, maxArgs]. */
export const BUILTIN_ARITY = Object.freeze({
  at: [2, 2],
  contains: [2, 2],
  join: [1, 2],
  len: [1, 1],
  str: [1, 1],
  min: [2, 8],
  max: [2, 8],
  clamp: [3, 3],
  abs: [1, 1],
  floor: [1, 1],
  ceil: [1, 1],
  round: [1, 1],
  varOf: [2, 3],
  nameOf: [1, 1],
  gradient: [2, 2],
  curve: [2, 2],
  random: [0, 0],
  smooth: [1, 2],
});

export const BUILTIN_NAMES = new Set(Object.keys(BUILTIN_ARITY));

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
 *  reuses `rootOf`, stopping at `object-root`, `socket`, or `plot` boundaries. */
export function lexicalRootOf(st, id) {
  if (!st?.entities || !id || id === "@world") return id;
  return rootOf((k) => {
    const c = st.entities[k]?.c;
    if (!c) return undefined;
    return c.plot !== undefined ? { socket: true } : c;
  }, id);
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

function typeOfVal(v) {
  if (v === null) return "null";
  if (v === undefined) return "null";
  if (Array.isArray(v)) return "list";
  return typeof v;
}

function formatScalar(v) {
  if (v === null || v === undefined) return "";
  if (typeof v === "string") return v;
  if (typeof v === "boolean") return v ? "true" : "false";
  if (typeof v === "number") {
    if (!Number.isFinite(v)) throw new ExprError("math", "non-finite number in str()");
    const clean = Object.is(v, -0) ? 0 : v;
    return Number.isInteger(clean) ? String(clean) : String(Number(clean.toPrecision(12)));
  }
  throw new ExprError("type", `str() requires a scalar value, got ${typeOfVal(v)}`);
}

// ── Tokenizer ────────────────────────────────────────────────────────────────

function tokenize(src) {
  if (typeof src !== "string") throw new ExprError("syntax", "expression must be a string", 0);
  if (src.length > MAX_EXPR_BYTES || utf8Len(src) > MAX_EXPR_BYTES) {
    throw new ExprError("syntax", `expression exceeds ${MAX_EXPR_BYTES} bytes`, 0);
  }
  const tokens = [];
  let i = 0;
  const n = src.length;

  while (i < n) {
    const ch = src[i];
    if (ch === " " || ch === "\t" || ch === "\n" || ch === "\r") { i++; continue; }

    // Decimal / float / scientific numbers (no hex literals)
    if ((ch >= "0" && ch <= "9") || (ch === "." && i + 1 < n && src[i + 1] >= "0" && src[i + 1] <= "9")) {
      const start = i;
      if (ch === "0" && (src[i + 1] === "x" || src[i + 1] === "X")) {
        throw new ExprError("syntax", `hex literals are not supported at ${start}`, start);
      }
      let hasDot = false;
      let hasExp = false;
      while (i < n && src[i] >= "0" && src[i] <= "9") i++;
      if (i < n && src[i] === ".") {
        hasDot = true;
        i++;
        while (i < n && src[i] >= "0" && src[i] <= "9") i++;
      }
      if (i < n && (src[i] === "e" || src[i] === "E")) {
        hasExp = true;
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
      if (!hasDot && !hasExp) {
        const trimmed = raw.replace(/^0+(?=\d)/, "");
        if (!Number.isSafeInteger(val) || String(val) !== trimmed) {
          throw new ExprError("syntax", `integer literal '${raw}' exceeds safe integer range at ${start}`, start);
        }
      }
      tokens.push({ type: "num", value: Object.is(val, -0) ? 0 : val, pos: start });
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
          else {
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

    // @-references (@by, @thing, @from, @time, @data, @world, @self, @viewer)
    if (ch === "@") {
      const start = i++;
      const nameStart = i;
      while (i < n && /[a-zA-Z0-9_-]/.test(src[i])) i++;
      if (i === nameStart) throw new ExprError("syntax", `expected name after '@' at ${start}`, start);
      const name = "@" + src.slice(nameStart, i);
      if (!ALLOWED_AT_NAMES.has(name)) {
        throw new ExprError("syntax", `unknown reference '${name}' at ${start}`, start);
      }
      tokens.push({ type: "at", value: name, pos: start });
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

    // Single-character operators and punctuation (no object literals '{', '}' or index '[')
    if ("+-*/%<>!?:()[],.".includes(ch)) {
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
        throw new ExprError("syntax", `indexing with '[' is not supported at ${t.pos}; use at(list, index)`, t.pos);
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
          if (items.length > MAX_LIST_ITEMS) {
            throw new ExprError("bounds", `list literal exceeds ${MAX_LIST_ITEMS} items`, peek().pos);
          }
          if (peek().type === "punc" && peek().value === ",") { next(); continue; }
          break;
        }
      }
      expect("punc", "]");
      return node({ type: "array", items });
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

/** Collect static references and calls from a parsed AST (used for write-time checks). */
export function collectExprRefs(ast) {
  const bareVars = new Set();
  const worldVars = new Set();
  const varOfCalls = [];
  const calls = [];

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
          return;
        }
        walk(n.object);
        break;
      case "call":
        calls.push({ name: n.callee, argc: n.args.length });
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
  for (const { name, argc } of refs.calls) {
    const arity = BUILTIN_ARITY[name];
    if (!arity) {
      return { ok: false, code: "syntax", reason: `unknown function '${name}()'`, fix: `allowed functions: ${[...BUILTIN_NAMES].join(", ")}` };
    }
    if (argc < arity[0] || argc > arity[1]) {
      const want = arity[0] === arity[1] ? `${arity[0]}` : `${arity[0]}..${arity[1]}`;
      return { ok: false, code: "syntax", reason: `${name}() takes ${want} argument(s), got ${argc}`, fix: `pass ${want} argument(s) to ${name}()` };
    }
    if (mode === "rule" && name === "smooth") {
      return { ok: false, code: "syntax", reason: "smooth() is viewer-bind-only and cannot be used in server rules", fix: "use smooth() only in bind:<k> expressions" };
    }
    if (mode === "bind" && name === "random") {
      return { ok: false, code: "syntax", reason: "random() is rule-only and cannot be used in viewer bindings", fix: "use random() only in rule:<k> expressions" };
    }
  }
  for (const call of refs.varOfCalls) {
    if (call.refArg.type === "lit" && typeof call.refArg.value === "string") {
      return {
        ok: false,
        code: "syntax",
        reason: `varOf() first argument cannot be a quoted string (${JSON.stringify(call.refArg.value)})`,
        fix: "bind the target entity in inputs: {x: {of: '<id>'}} and call varOf(x, 'var-name'), or use @self / @world / @thing / @from",
      };
    }
  }
  return { ok: true, ast, refs };
}

// ── UTF-8 truncation helper for join() / string '+' ──────────────────────────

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
 *  Throws `ExprError` on type/math/bounds errors so callers (e.g. RuleEngine) can stop the rule cleanly and log to `world_debug`. */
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

  const requireNum = (v, label) => {
    if (typeof v !== "number" || !Number.isFinite(v)) {
      throw new ExprError("type", `${label} requires a finite number, got ${typeOfVal(v)}`);
    }
    return Object.is(v, -0) ? 0 : v;
  };

  const requireBool = (v, label) => {
    if (typeof v !== "boolean") {
      throw new ExprError("type", `${label} requires a boolean, got ${typeOfVal(v)}`);
    }
    return v;
  };

  const checkFinite = (n, label) => {
    if (typeof n !== "number" || !Number.isFinite(n)) {
      throw new ExprError("math", `non-finite numeric result in ${label}`);
    }
    return Object.is(n, -0) ? 0 : n;
  };

  function callBuiltin(name, args) {
    const arity = BUILTIN_ARITY[name];
    if (!arity) {
      throw new ExprError("syntax", `unknown function '${name}()'`);
    }
    if (args.length < arity[0] || args.length > arity[1]) {
      throw new ExprError("syntax", `${name}() takes ${arity[0]}..${arity[1]} argument(s), got ${args.length}`);
    }
    switch (name) {
      case "at": {
        const [rec, key] = args;
        if (Array.isArray(rec)) {
          const idx = requireNum(key, "at()");
          if (!Number.isInteger(idx)) throw new ExprError("type", "at() list index must be an integer");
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
        if (typeof col === "string") {
          if (typeof item !== "string") throw new ExprError("type", `contains() on string requires a string needle, got ${typeOfVal(item)}`);
          return col.includes(item);
        }
        if (col && typeof col === "object" && typeof item === "string" && !FORBIDDEN_PROPS.has(item)) {
          return Object.hasOwn(col, item);
        }
        throw new ExprError("type", `contains() requires a list, string, or record, got ${typeOfVal(col)}`);
      }
      case "join": {
        const [list, sepArg] = args;
        if (!Array.isArray(list)) throw new ExprError("type", `join() requires a list, got ${typeOfVal(list)}`);
        const sep = sepArg === undefined ? "" : sepArg;
        if (typeof sep !== "string") throw new ExprError("type", `join() separator must be a string, got ${typeOfVal(sep)}`);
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
          const piece = formatScalar(list[i]);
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
        if (typeof x === "string") return [...x].length;
        if (Array.isArray(x)) return x.length;
        throw new ExprError("type", `len() requires a string or list, got ${typeOfVal(x)}`);
      }
      case "str": {
        return formatScalar(args[0]);
      }
      case "min": {
        let m = requireNum(args[0], "min()");
        for (let i = 1; i < args.length; i++) {
          const v = requireNum(args[i], "min()");
          if (v < m) m = v;
        }
        return m;
      }
      case "max": {
        let m = requireNum(args[0], "max()");
        for (let i = 1; i < args.length; i++) {
          const v = requireNum(args[i], "max()");
          if (v > m) m = v;
        }
        return m;
      }
      case "clamp": {
        const x = requireNum(args[0], "clamp()");
        const lo = requireNum(args[1], "clamp()");
        const hi = requireNum(args[2], "clamp()");
        return Math.min(hi, Math.max(lo, x));
      }
      case "abs": return checkFinite(Math.abs(requireNum(args[0], "abs()")), "abs()");
      case "floor": return checkFinite(Math.floor(requireNum(args[0], "floor()")), "floor()");
      case "ceil": return checkFinite(Math.ceil(requireNum(args[0], "ceil()")), "ceil()");
      case "round": {
        const x = requireNum(args[0], "round()");
        // CEL-style half away from zero: round(-2.5) === -3, round(2.5) === 3
        const r = Math.sign(x) * Math.floor(Math.abs(x) + 0.5);
        return checkFinite(r, "round()");
      }
      case "varOf": {
        const [ref, varName, forPerson] = args;
        if (typeof varName !== "string") throw new ExprError("type", `varOf() variable name must be a string, got ${typeOfVal(varName)}`);
        if (forPerson !== undefined && forPerson !== null && typeof forPerson !== "string") {
          throw new ExprError("type", `varOf() 3rd argument (forPerson) must be a person id or null, got ${typeOfVal(forPerson)}`);
        }
        if (varName === "lever.value") {
          const targetId = ref === "@self" ? ctx.selfId : ref;
          if (typeof ctx.readLever === "function") return ctx.readLever(targetId);
          if (typeof ctx.readPlay === "function") return ctx.readPlay(`${targetId}/lever.value`, null) ?? null;
          return null;
        }
        const slug = identToSlug(varName);
        if (typeof ctx.readVarOf === "function") return ctx.readVarOf(ref, slug, forPerson);
        if (typeof ctx.readVar === "function") return ctx.readVar(ref, slug, forPerson);
        return null;
      }
      case "nameOf": {
        const [actorId] = args;
        if (actorId === null || actorId === undefined) return "";
        if (typeof actorId !== "string") throw new ExprError("type", `nameOf() requires a person id string or null, got ${typeOfVal(actorId)}`);
        if (typeof ctx.nameOf === "function") return ctx.nameOf(actorId);
        return actorId;
      }
      case "gradient": {
        const [pal, tRaw] = args;
        const t = requireNum(tRaw, "gradient()");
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
        const t = requireNum(tRaw, "curve()");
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
        return checkFinite(sampleCurve(def, t), "curve()");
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
        const x = requireNum(args[0], "smooth()");
        const halfLife = args.length >= 2 ? requireNum(args[1], "smooth()") : 0.1;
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
      case "array": {
        if (n.items.length > MAX_LIST_ITEMS) {
          throw new ExprError("bounds", `list exceeds ${MAX_LIST_ITEMS} items`);
        }
        const arr = [];
        for (const item of n.items) {
          const val = ev(item);
          if (Array.isArray(val)) {
            throw new ExprError("bounds", "nested lists are not allowed");
          }
          arr.push(val);
        }
        if (utf8Len(jcs(arr)) > MAX_LIST_BYTES) {
          throw new ExprError("bounds", `list exceeds ${MAX_LIST_BYTES} bytes`);
        }
        return arr;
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
          case "@item": return ctx.item ?? null;
          case "@index": return ctx.index ?? null;
          default: throw new ExprError("syntax", `unknown reference '${n.name}'`);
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
          if (n.prop === "pos") return ctx.selfPos ?? null;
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
        if (obj === null || obj === undefined || typeof obj !== "object" || Array.isArray(obj)) return null;
        return Object.hasOwn(obj, n.prop) ? obj[n.prop] : null;
      }
      case "call": {
        const args = n.args.map(ev);
        return callBuiltin(n.callee, args);
      }
      case "unary": {
        const v = ev(n.arg);
        if (n.op === "!") return !requireBool(v, "unary '!'");
        if (n.op === "-") return checkFinite(-requireNum(v, "unary '-'"), "unary '-'");
        if (n.op === "+") return requireNum(v, "unary '+'");
        return null;
      }
      case "logical": {
        const left = requireBool(ev(n.left), `'${n.op}'`);
        if (n.op === "&&") return left ? requireBool(ev(n.right), "'&&'") : false;
        if (n.op === "||") return left ? true : requireBool(ev(n.right), "'||'");
        return false;
      }
      case "ternary": {
        const cond = requireBool(ev(n.test), "ternary '?:'");
        return cond ? ev(n.cons) : ev(n.alt);
      }
      case "binary": {
        const l = ev(n.left);
        const r = ev(n.right);
        switch (n.op) {
          case "==": return deepEqual(l, r);
          case "!=": return !deepEqual(l, r);
          case "<": return requireNum(l, "'<'") < requireNum(r, "'<'");
          case "<=": return requireNum(l, "'<='") <= requireNum(r, "'<='");
          case ">": return requireNum(l, "'>'") > requireNum(r, "'>'");
          case ">=": return requireNum(l, "'>='") >= requireNum(r, "'>='");
          case "+": {
            if (typeof l === "number" && typeof r === "number") {
              return checkFinite(requireNum(l, "'+'") + requireNum(r, "'+'"), "'+'");
            }
            if (typeof l === "string" && typeof r === "string") {
              const t = truncateUtf8(l + r, MAX_JOIN_BYTES);
              if (t.truncated) debug("bounds", `string '+' truncated to ${MAX_JOIN_BYTES} UTF-8 bytes`);
              return t.value;
            }
            throw new ExprError("type", `'+' requires (number, number) or (string, string), got (${typeOfVal(l)}, ${typeOfVal(r)})`);
          }
          case "-": return checkFinite(requireNum(l, "'-'") - requireNum(r, "'-'"), "'-'");
          case "*": return checkFinite(requireNum(l, "'*'") * requireNum(r, "'*'"), "'*'");
          case "/": {
            const a = requireNum(l, "'/'");
            const b = requireNum(r, "'/'");
            if (b === 0) throw new ExprError("math", "division by zero in '/'");
            return checkFinite(a / b, "'/'");
          }
          case "%": {
            const a = requireNum(l, "'%'");
            const b = requireNum(r, "'%'");
            if (b === 0) throw new ExprError("math", "modulo by zero in '%'");
            return checkFinite(a % b, "'%'");
          }
          default:
            throw new ExprError("syntax", `unknown operator '${n.op}'`);
        }
      }
      default:
        return null;
    }
  }

  return ev(ast);
}
