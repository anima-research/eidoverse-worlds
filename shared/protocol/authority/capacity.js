import { resolveVersioned } from "../component-spec.js";
import { CTX } from "./ctx.js";
import { refuse } from "./refuse.js";
import { isE, opsQuiet } from "./storage.js";
import { SOCKETS_PER_HOST, isSocketC } from "./sockets.js";
import { RESERVED, entryBy } from "./rights.js";
import { SHADER_KB } from "../../shader-budget.js";

export const CAPACITY = { entities: 10000, guestEntities: 500, avatar: 2000, shaderKB: SHADER_KB };
export const CAPACITY_CEILING = { entities: 50000, guestEntities: 50000, avatar: 5000 };
const capacityOf = (st) => { const ok = (x) => Number.isInteger(x) && x >= 0;
  const { name, value: v } = resolveVersioned(st.entities["@world"]?.c, "capacity"); const D = CAPACITY;
  return { ...Object.fromEntries(Object.keys(D).map((k) => [k, ok(v?.[k]) ? v[k] : D[k]])), name }; };
const guestKind = (w, id) => { if (typeof id !== "string" || !w.kindOf || RESERVED.has(id)) return null; const k = w.kindOf(id);
  return k === "anon" ? "anon" : k == null ? "unknown" : null; };
/** The scan behind guestMade: made (id → its creator's rights, while it stands) and the ids whose kind isn't read yet
 *  (pending). A host seeds {n, made} from its fold cache (server/fold-views.ts), every id pending, as a scan from genesis has it. */
export function guestScan(w, G = (w.__guests ??= { n: 0, made: new Map(), pending: new Map(), ids: new Map() })) {
  for (; G.n < w.entries.length; G.n++) { const e = w.entries[G.n]; if (!isE(e) || e.kind !== "change") continue; let rights;
    for (const o of opsQuiet(e)) { if (o.op === "create") { if (rights === undefined) rights = entryBy(w, e).rights; G.made.set(o.id, rights); G.pending.set(o.id, rights); } else if (o.op === "delete" && o.comp === undefined) { G.made.delete(o.id); G.pending.delete(o.id); G.ids.delete(o.id); } } }
  return G;
}
function guestMade(w, st, s = st) {
  const G = guestScan(w); G.seeded = false;
  for (const [id, r] of G.pending) { const kind = guestKind(w, r); if (kind) G.ids.set(id, kind); } G.pending.clear();
  let n = 0, unknown = 0, gone = 0; for (const [id, k] of G.ids) if (st.entities[id]) { n++; if (k === "unknown") unknown++; if (!s.entities[id]) gone++; }
  return { n, unknown, gone };
}
const entityCount = (st) => Object.keys(st.entities).length - (st.entities["@world"] ? 1 : 0);
function capacityCheck(w, st, s, who, norm) {
  const made = norm.filter((o) => o.op === "create" && s.entities[o.id]).length;
  const joined = new Set();
  for (const id of new Set(norm.map((o) => o.id))) { const now = s.entities[id]?.c, was = st.entities[id]?.c;
    const h = isSocketC(now) ? now.parent?.to : null; if (h && (!isSocketC(was) || was.parent?.to !== h)) joined.add(h); }
  if (!made && !joined.size) return;
  const cap = capacityOf(s);
  if (made) { const before = entityCount(st), after = entityCount(s);
    if (after > before && after > cap.entities) refuse("full", `this world holds ${before} entities and its limit is ${cap.entities} (@world.${cap.name}.entities): ${after - before} more won't fit (every entity counts, sockets too)`, `delete something first; the world's owner may raise it: set {id: '@world', component: '${cap.name}', value: {entities: <n>}, merge: true} (at most ${CAPACITY_CEILING.entities} on this server)`, { limit: cap.entities, entities: before }); }
  if (joined.size) { const per = new Map([...joined].map((h) => [h, [0, 0]]));
    for (const e of Object.values(s.entities)) { const h = isSocketC(e.c) ? e.c.parent?.to : null; if (per.has(h)) per.get(h)[1]++; }
    for (const e of Object.values(st.entities)) { const h = isSocketC(e.c) ? e.c.parent?.to : null; if (per.has(h)) per.get(h)[0]++; }
    for (const [h, [before, after]] of per) if (after > before && after > SOCKETS_PER_HOST) refuse("full", `${h} has ${before} sockets, and one thing holds at most ${SOCKETS_PER_HOST}: ${after - before} more won't fit`, "a thing with that many seats is several things: split it, or delete some of its sockets", { limit: SOCKETS_PER_HOST, sockets: before, host: h }); }
  if (!made) return;
  const holder = who.cap?.kind === "reaction" ? who.cap.author : who.cap?.kind === "script" ? who.cap.sponsor : who.actor;
  if (!CTX.isAnon(holder)) return;
  const { n: g, unknown, gone } = guestMade(w, st, s); if (made <= gone || g - gone + made <= cap.guestEntities) return;
  const whose = unknown ? `things by account-less people (guests), and ${unknown} by creators this server doesn't know (a guest from before a restart, or someone from before its directory or another server), together make ${g}` : `account-less people (guests) together have ${g} entities standing here`;
  refuse("full", `${whose}, and this world lets them have ${cap.guestEntities} (@world.${cap.name}.guestEntities), all of them together: ${made - gone} more won't fit`, `delete something the guests made first (a delete in the same request makes room), sign in to build more, or ask the world's owner to raise it: set {id: '@world', component: '${cap.name}', value: {guestEntities: <n>}, merge: true} (at most ${CAPACITY_CEILING.guestEntities} on this server)`, { limit: cap.guestEntities, entities: g });
}
export { capacityCheck };
