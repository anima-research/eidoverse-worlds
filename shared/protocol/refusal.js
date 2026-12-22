import { dec, actorName, ACTOR_ID } from "./names.js";

export class Refusal extends Error { constructor(code, reason, fix, extra = {}) { super(reason); Object.assign(this, { code, reason, fix, ...extra }); } }
export const refuse = (code, reason, fix, extra) => { throw new Refusal(code, reason, fix, extra); };
// 2026-12-16: refused requests are no longer appended; logs before then hold them and history never lists them. Exit: the next world-making translator drops them (PROTOCOL §1 request)
export const isRetiredRefusal = (e) => e?.kind === "request" && typeof e.body?.refused === "object" && e.body.refused !== null;

const readable0 = (s) => String(s).replace(ACTOR_ID, (m) => actorName(m)).replace(/\bx--(?:[0-9a-f]{2})+\b/g, (m) => dec(m) ?? m);
const readable = readable0;

const unsure = (reply) => reply?.txn === "ambiguous" || reply?.refused?.code === "ambiguous" || reply?.refused?.mayHaveLanded === true;
export function refusalText(what, reply) {
  const r = reply?.refused ?? {};
  if (unsure(reply)) return readable(`${what} may or may not have happened (${r.code ?? "ambiguous"}): ${r.reason ?? ""}${r.fix ? ` — ${r.fix}` : ""}`);
  return readable(`${what} refused by the authority (${r.code ?? "refused"}): ${r.reason ?? ""}${r.fix ? ` — ${r.fix}` : ""}`);
}

const TOOLISH = /[{}[\]`]|=>|\w\s*\(|\b\w+:\s*['"\d[{tf]|throughLock|merge: true/;
/** Ids in a sentence → names a person knows (a dotted path "lamp.light.intensity" → "Lamp's light intensity"). */
export function namedFor(text, nameOf = () => null) {
  return readable(String(text)).replace(/(?<![\w@-])([a-z0-9][a-z0-9-]{0,63})((?:\.[a-zA-Z][\w-]*(?::[\w-]+)?)*)(?![\w-])/g, (m, id, path) => {
    const n = nameOf(id); if (!n) return m;
    return path ? `${n}'s ${path.slice(1).split(".").join(" ")}` : n; });
}
const plainFix = (fix) => { if (typeof fix !== "string" || !fix) return ""; const out = [];
  for (const c of fix.split(/(?<=[.;])\s+/)) { if (TOOLISH.test(c)) break; out.push(c); } return out.join(" ").replace(/[.;]$/, ""); };
/** "Couldn't move the crate: …" — a refusal as a person reads it. */
export function plainRefusal(what, reply, nameOf = () => null) {
  const r = reply?.refused ?? {};
  const fix = plainFix(r.fix);
  const reason = String(r.reason ?? "it wasn't allowed").replace(/\s*\(§[^)]*\)/g, "");
  if (unsure(reply)) return namedFor(`${what.replace(/^./, (c) => c.toUpperCase())} may or may not have happened: ${reason}${fix ? `. ${fix.replace(/^./, (c) => c.toUpperCase())}` : ""}`, nameOf);
  return namedFor(`Couldn't ${what}: ${reason}${fix ? `. ${fix.replace(/^./, (c) => c.toUpperCase())}` : ""}`, nameOf);
}

// ---- the lock question (PROTOCOL §7, Locks) ----
// A lock refusal asks a person who may lift locks "This is locked. Move anyway?" with three answers. An agent gets the
// same refusal text and the same two ways through in the authority's fix (throughLock, or unlock first).

/** The verb a lock refusal asks about: what the request would do to the locked thing. */
export function lockVerb(req) {
  if (req?.verb === "undo") return "Undo";
  const ops = req?.verb === "batch" ? (req.args?.requests ?? []) : [req];
  const comp = (o) => o?.args?.component;
  if (ops.some((o) => o?.verb === "delete" && comp(o) === undefined)) return "Delete";
  if (ops.some((o) => o?.verb === "set" && comp(o) === "model")) return "Replace";
  if (ops.some((o) => o?.verb === "place" || ((o?.verb === "set" || o?.verb === "delete") && ["transform", "parent"].includes(comp(o))))) return "Move";
  return "Change";
}
export const lockQuestion = (verb) => `This is locked. ${verb} anyway?`;
/** The lock question's one line for a person: who locked it, and which thing when the lock is on a parent.
 *  The authority's full refusal (with its teaching for agents) stays in the log and the console. */
export function lockBody(r, id, nameOf = null) {
  const k = r?.refused?.lock; const by = r?.refused?.by;
  const who = by ? ` by ${readable(by)}` : "";
  return k && id && k !== id ? `It rides ${(nameOf && nameOf(k)) || readable(k)}, which is locked${who}.` : `Locked${who}.`;
}
/** The three answers, in order. `through` re-sends with throughLock (one act, the lock stays on); `cancel` writes
 *  nothing and puts the thing back; `unlock` removes the lock and then does it (two acts; Ctrl+Z undoes the edit first). */
export const lockChoices = (verb) => [
  { v: "through", label: `✓ ${verb} anyway` },
  { v: "cancel", label: "✕ Cancel" },
  { v: "unlock", label: `🔓 Unlock, then ${verb}` },
];

/** An authority warning ({id, kind, …}) as one sentence for a person or an agent. */
export function warningText(w, nameOf = null) {
  if (!w || typeof w !== "object") return String(w);
  const readable = (x) => (nameOf ? namedFor(x, nameOf) : readable0(x));
  const id = readable(w.id ?? "?");
  switch (w.kind) {
    case "overlap": return `${id} overlaps ${readable(w.with)} by ${w.by} m`;
    case "sunk": return `${id} sinks ${w.depth} m into ${readable(w.into)}`;
    case "floating": return `${id} floats ${w.gap} m above ${readable(w.above)}`;
    case "part-acts": return `${id} is a part of ${readable(w.object)}. A click, use or grab on it acts on ${readable(w.object)}, so its ${(w.comps ?? []).join(", ")} never run. Move them to ${readable(w.object)}`;
    case "dynamic-parts": return `${id} is dynamic, and physics can't move a dynamic object with parts yet. Make each part an object by itself, or make ${id} kinematic`;
    case "out-of-bounds": return w.bounds ? `${id} is outside the world's bounds (x ${w.bounds.min[0]}…${w.bounds.max[0]}, y ${w.bounds.min[1]}…${w.bounds.max[1]}, z ${w.bounds.min[2]}…${w.bounds.max[2]} m)` : `${id} is outside the world's bounds`;
    default: return `${id}: ${w.kind ?? JSON.stringify(w)}`;
  }
}

/** How long ago, in words a person reads at a glance. */
export function agoWords(ts, now = Date.now()) {
  const s = Math.max(0, (now - ts) / 1000);
  return s < 60 ? "just now" : s < 3600 ? `${Math.round(s / 60)} min ago` : s < 86400 ? `${Math.round(s / 3600)} h ago` : new Date(ts).toISOString().slice(0, 10);
}
/** One component's provenance from the authority's inspect `touched`, the same words in
 *  the Inspector's card tooltip and an agent's inspect: "set by Rowan · 3 min ago", "as made by Ann · 2 h ago", or, past
 *  the recent window, "unchanged since before act #N — history for older". Never claims more than the window saw. */
export function touchWords(t, now = Date.now()) {
  if (!t) return null;
  if (t.beyond !== undefined) return `unchanged since before act #${t.beyond} — history for older`;
  return `${t.created ? "as made by" : "set by"} ${readable(t.by)} · ${agoWords(t.ts, now)}`;
}
