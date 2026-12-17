// shared/protocol/scriptrules.js — the parts of scripts that the AUTHORITY, the SANDBOX and an AUDITOR must agree on
// byte for byte. Pure: no node: imports, no sandbox (the authority is imported by browsers; the sandbox is injected).
//   LIMITS   the budgets an activation runs under, named once; COUNTED_BY_API, the counted ones an act is judged by.
//   SOURCE   what a script's source blob is: {lang: "js", api: <API>, text}, stored by its sha256 name (§2.2).
//   hygiene  refusals at install that teach: Trojan Source, code hidden past column 1000, a BOM.
//   seedOf   the activation's seed = H(world ‖ act seq ‖ entity/script key): what Math.random runs from.
//   elide    PROTOCOL §3d: dropping no-op writes in a SCRIPT batch is a stated rule, not free authority practice,
//            because an audit re-run must drop exactly the same writes. In order, against the batch so far, by JCS of the value as the fold stores it.
//   PARAM_NAME a `params` key: a number a script writes (world.param) for something else to read (a seat pose
//            blends by the signal `param.<name>`).
import { cowState, applyCow, foldedValue, jcs } from "./fold.js";
import { sha256 } from "./hash.js";

export const LANG = "js";
export const API = 2;
export const LIMITS = Object.freeze({
  source: 65536,
  fuel: 60,             // QuickJS interrupt-handler calls per activation: deterministic for one QuickJS build.
  wallMs: 300,
  memory: 24 << 20,
  stack: 256 << 10,
  calls: 256,
  ops: 256,
  says: 4,
  bodies: 4,
  uses: 4,
  ids: 1000,
  logLines: 20,
  cpu: 2000,
  runs: 60,
  uploads: 20,
});
// the counted limits: what judges the work, so an auditor re-runs under them. Never wallMs (the host's).
export const COUNTED = Object.freeze(["fuel", "memory", "stack", "calls", "ops", "says", "bodies", "uses", "ids"]);
// FROZEN, per api: the counted limits an act ran under unless its `limits` names others (PROTOCOL §8). The log is forever,
// so a row never changes, and never follows LIMITS: a new default is a new api's row. LIMITS is today's; this is the record's.
const API_1_2 = Object.freeze({ fuel: 60, memory: 24 << 20, stack: 256 << 10, calls: 256, ops: 256, says: 4, bodies: 4, uses: 4, ids: 1000 });
export const COUNTED_BY_API = Object.freeze({ 1: API_1_2, 2: API_1_2 });
/** What an act records as `limits`: only the counted limits that differ from its api's row; null when none do (or no row: all). */
export function limitsOf(L, api) {
  const row = Object.hasOwn(COUNTED_BY_API, api) ? COUNTED_BY_API[api] : null;
  const d = Object.fromEntries(COUNTED.filter((k) => !row || L[k] !== row[k]).map((k) => [k, L[k]]));
  return Object.keys(d).length ? d : null;
}
// what QuickJS build ran an activation (the act names it, as `sim` names its engine): an auditor re-runs with the same
export const ENGINE = "quickjs-emscripten@0.32.0/release-sync";

const BIDI = /[‪-‮⁦-⁩‎‏؜]/, ZW = /[​-‍⁠﻿­]/;
export function hygiene(text) {
  if (typeof text !== "string") return { code: "source", reason: "a script's source is UTF-8 text" };
  if (text.length > LIMITS.source) return { code: "too-big", reason: `the source is ${text.length} characters; at most ${LIMITS.source}` };
  if (text.charCodeAt(0) === 0xfeff) return { code: "source-bom", reason: "the source starts with a byte-order mark" };
  if (/[\uD800-\uDFFF]/.test(text.replace(/[\uD800-\uDBFF][\uDC00-\uDFFF]/g, ""))) return { code: "source", reason: "the source has a lone surrogate (it isn't valid UTF-8)" };
  const lines = text.split("\n");
  for (let i = 0; i < lines.length; i++) {
    const b = lines[i].search(BIDI); if (b >= 0) return { code: "trojan-source", reason: `line ${i + 1}, column ${b + 1}: a Unicode bidi control (U+${lines[i].charCodeAt(b).toString(16).toUpperCase().padStart(4, "0")}) can make code read differently from how it runs`, fix: "remove it; text that needs a direction mark can write it as a \\u escape in a string" };
    const z = lines[i].search(ZW); if (z >= 0) return { code: "trojan-source", reason: `line ${i + 1}, column ${z + 1}: an invisible character (U+${lines[i].charCodeAt(z).toString(16).toUpperCase().padStart(4, "0")})`, fix: "remove it; a string that needs it can write it as a \\u escape" };
    if (lines[i].length > 1000) return { code: "long-line", reason: `line ${i + 1} is ${lines[i].length} columns; code past column 1000 is off every reviewer's screen`, fix: `break line ${i + 1} into lines of at most 1000 columns` };
  }
  return null;
}
export const looksMinified = (text) => { const ls = text.split("\n").filter((l) => l.trim()); return ls.length > 0 && ls.some((l) => l.length > 400) && text.length / ls.length > 200; };

export const seedOf = (worldId, actSeq, key) => sha256(`${worldId}|${actSeq}|${key}`);

export function elide(st, ops) {
  const s = cowState(st); const out = [];
  for (const o of ops) { const e = s.entities[o.id];
    if (o.op === "set" && "value" in o && e && o.comp in e.c && jcs(e.c[o.comp]) === jcs(foldedValue(o.id, o.comp, o.value))) continue;   // as the fold will store it
    if (o.op === "delete" && (!e || (o.comp !== undefined && !(o.comp in e.c)))) continue;
    out.push(o); try { applyCow(s, [o]); } catch { } }
  return out;
}

const isMotion = (c) => c === "motion" || (typeof c === "string" && c.startsWith("motion:"));
const plain = (v) => !!v && typeof v === "object" && !Array.isArray(v);
export function stampMotions(st, ops, now) {
  const s = cowState(st); const out = [];
  for (const o of ops) { let op = o;
    if (o.op === "set" && isMotion(o.comp) && plain(o.value) && o.value.t0 === undefined) {
      const cur = s.entities[o.id]?.c[o.comp]; let t0 = now;
      if (plain(cur) && typeof cur.t0 === "number") { const { t0: was, ...rest } = cur; if (jcs(rest) === jcs(o.value)) t0 = was; }
      op = { ...o, value: { ...o.value, t0 } }; }
    out.push(op); try { applyCow(s, [op]); } catch { } }
  return out;
}

/** What a script makes is an object (shared/protocol/objects.js), as what a create makes: in a world with object roots
 *  (`on`), each entity the script creates gets object-root {} right after its create, unless the script writes one itself
 *  or makes a socket (never a root). */
export function stampRoots(ops, on) {
  if (!on) return ops;
  const own = new Set(ops.filter((o) => o.op === "set" && (o.comp === "object-root" || o.comp === "socket")).map((o) => o.id));   // a socket is never a root
  return ops.flatMap((o) => (o.op === "create" && !own.has(o.id) ? [o, { op: "set", id: o.id, comp: "object-root", value: {} }] : [o]));
}

export const PARAM_NAME = /^[a-z][a-zA-Z0-9_-]{0,31}$/;
export const isParamName = (k) => typeof k === "string" && PARAM_NAME.test(k);
