// shared/play.js — lean play-overlay store (shared by server and client).
// Holds ephemeral and persisted play values keyed by (address, scopeActor).
// Never auto-prunes explicit zero/default values: "set to 0" is distinct from "never set".
import { PERSON_ID } from "./protocol/ids.js";
import { isEntityId, isComponent, isIdentity, utf8Len } from "./protocol/fold.js";
import * as R from "./protocol/roles.js";

export const MAX_ADDR_BYTES = 256;
export const MAX_TEXT_BYTES = 1024;
export const MAX_LIST_ITEMS = 64;
export const MAX_ENTRY_BYTES = 16384;

const FORBIDDEN_SEG = new Set(["..", ".", "__proto__", "constructor", "prototype"]);
const FIELD_RE = /^[a-zA-Z][a-zA-Z0-9_-]{0,31}$/;

/** Parse and validate a play address:
 *  - "<entityId>/<comp>" (e.g. "board-1/var:score", "@world/var:score")
 *  - "<entityId>/<comp>.<field>" (e.g. "cup-1/trigger.count")
 *  - "@person:<actorId>/<comp>.<field>" (e.g. "@person:u-abc/tags.value") */
export function parsePlayAddr(addr) {
  if (typeof addr !== "string" || addr.length === 0 || utf8Len(addr) > MAX_ADDR_BYTES) return null;
  if (/[\x00-\x1f\x7f]/.test(addr)) return null;
  const slash = addr.indexOf("/");
  if (slash <= 0 || slash !== addr.lastIndexOf("/")) return null;
  const id = addr.slice(0, slash);
  const rest = addr.slice(slash + 1);
  if (!id || !rest || FORBIDDEN_SEG.has(id) || FORBIDDEN_SEG.has(rest)) return null;
  let person = null;
  if (id.startsWith("@person:")) {
    const actorId = id.slice(8);
    if (!isIdentity(actorId)) return null;
    person = actorId;
  } else if (!isEntityId(id)) {
    return null;
  }
  const dot = rest.indexOf(".");
  if (dot < 0) {
    if (!isComponent(rest)) return null;
    return { id, comp: rest, field: null, ...(person ? { person } : {}) };
  }
  if (dot !== rest.lastIndexOf(".")) return null;
  const comp = rest.slice(0, dot);
  const field = rest.slice(dot + 1);
  if (!comp || !field || FORBIDDEN_SEG.has(comp) || FORBIDDEN_SEG.has(field)) return null;
  if (!isComponent(comp) || !FIELD_RE.test(field)) return null;
  return { id, comp, field, ...(person ? { person } : {}) };
}

/** Whether `viewerActor` may read a play entry under the current world state `st`.
 *  Uses roles.js roleDef/rankOfRole so custom roles work accurately (never a static RANK table). */
export function mayRead(entry, viewerActor, st, viewerAnon = false) {
  if (!entry) return false;
  const seenBy = entry.seenBy ?? "everyone";
  if (seenBy === "everyone") return true;
  if (seenBy === "nobody") return false;
  if (seenBy === "self") return entry.actor != null && viewerActor != null && viewerActor === entry.actor;
  if (!viewerActor || !st?.entities?.["@world"]) return false;
  const wc = st.entities["@world"].c ?? {};
  const owners = Object.keys(wc).some((k) => k.startsWith("roles:") && R.isOwner(wc[k]));
  const role = R.roleIdOf(wc, viewerActor, { anon: !!viewerAnon, owners });
  const viewerRank = R.rankOfRole(wc, role);
  const needRank = R.roleDef(wc, seenBy)?.rank ?? R.RANK.owner;
  return viewerRank >= needRank;
}

const slotKey = (addr, actor) => `${addr}\0${actor ?? ""}`;

/** Wire representation of a play entry (never includes server-only `by` / `ts` / `seenBy` / `keep`). */
function wireItem(entry) {
  return {
    addr: entry.addr,
    value: entry.value,
    ...(entry.actor ? { actor: entry.actor } : {}),
  };
}

/** Create an in-memory play overlay store with per-viewer delta tracking and per-actor indexing. */
export function createPlayStore() {
  /** @type {Map<string, { addr: string, value: any, actor: string | null, keep: "live" | "world", seenBy: string, by: string | null, ts: number, rev: number }>} */
  const entries = new Map();
  /** @type {Map<string | null, Set<string>>} */
  const byActor = new Map();
  /** @type {Map<string, { op: "set" | "del", addr: string, actor: string | null, value?: any, seenBy?: string, prevEntry: any }>} */
  const pending = new Map();
  let revSeq = 0;

  function indexAdd(actor, key) {
    let set = byActor.get(actor);
    if (!set) { set = new Set(); byActor.set(actor, set); }
    set.add(key);
  }
  function indexDel(actor, key) {
    const set = byActor.get(actor);
    if (!set) return;
    set.delete(key);
    if (set.size === 0) byActor.delete(actor);
  }

  function recordPending(key, nextOp) {
    const existing = pending.get(key);
    const prevEntry = existing ? existing.prevEntry : nextOp.prevEntry;
    if (nextOp.op === "del" && !prevEntry) {
      // Created and deleted before anyone ever received it: send nothing.
      pending.delete(key);
      return;
    }
    pending.set(key, { ...nextOp, prevEntry });
  }

  function get(addr, actor = null) {
    return entries.get(slotKey(addr, actor)) ?? null;
  }

  function getValue(addr, actor = null) {
    const e = entries.get(slotKey(addr, actor));
    return e ? e.value : undefined;
  }

  function set(addr, value, opts = {}) {
    const parsed = parsePlayAddr(addr);
    if (!parsed) throw new Error(`invalid play address: ${String(addr)}`);
    const actor = opts.actor ?? null;
    if (actor !== null && !isIdentity(actor)) throw new Error(`invalid play actor: ${String(actor)}`);
    const keep = opts.keep === "world" ? "world" : "live";
    const seenBy = typeof opts.seenBy === "string" && opts.seenBy ? opts.seenBy : "everyone";
    const by = opts.by ?? null;
    const ts = Number.isFinite(opts.ts) ? Math.floor(opts.ts) : 0;
    const key = slotKey(addr, actor);
    const prev = entries.get(key) ?? null;
    const cloned = value === undefined ? null : JSON.parse(JSON.stringify(value));
    const changed = !prev || JSON.stringify(prev.value) !== JSON.stringify(cloned) || prev.seenBy !== seenBy || prev.keep !== keep;
    const entry = { addr, value: cloned, actor, keep, seenBy, by, ts, rev: ++revSeq };
    entries.set(key, entry);
    indexAdd(actor, key);
    if (!opts.silent) {
      recordPending(key, { op: "set", addr, actor, value: cloned, seenBy, prevEntry: prev });
    }
    return { changed, entry, prev };
  }

  function del(addr, actor = null, opts = {}) {
    const key = slotKey(addr, actor);
    const prev = entries.get(key);
    if (!prev) return false;
    entries.delete(key);
    indexDel(actor, key);
    if (!opts.silent) {
      recordPending(key, { op: "del", addr, actor, prevEntry: prev });
    }
    return true;
  }

  function clearAddr(addr, opts = {}) {
    const removed = [];
    for (const [key, entry] of entries) {
      if (entry.addr === addr) {
        entries.delete(key);
        indexDel(entry.actor, key);
        removed.push(entry);
        if (!opts.silent) recordPending(key, { op: "del", addr: entry.addr, actor: entry.actor, prevEntry: entry });
      }
    }
    return removed;
  }

  function clearEntity(entityId, opts = {}) {
    const prefix = `${entityId}/`;
    const removed = [];
    for (const [key, entry] of entries) {
      if (entry.addr.startsWith(prefix)) {
        entries.delete(key);
        indexDel(entry.actor, key);
        removed.push(entry);
        if (!opts.silent) recordPending(key, { op: "del", addr: entry.addr, actor: entry.actor, prevEntry: entry });
      }
    }
    return removed;
  }

  function forgetActor(actorId, opts = {}) {
    const removed = [];
    const keys = byActor.get(actorId);
    if (!keys) return removed;
    for (const key of [...keys]) {
      const entry = entries.get(key);
      if (!entry) continue;
      entries.delete(key);
      removed.push(entry);
      if (!opts.silent) recordPending(key, { op: "del", addr: entry.addr, actor: entry.actor, prevEntry: entry });
    }
    byActor.delete(actorId);
    return removed;
  }

  function entriesForActor(actorId) {
    const keys = byActor.get(actorId);
    if (!keys) return [];
    const out = [];
    for (const key of keys) {
      const entry = entries.get(key);
      if (entry) out.push(entry);
    }
    return out;
  }

  function entriesFor(addr) {
    const out = [];
    for (const entry of entries.values()) if (entry.addr === addr) out.push(entry);
    return out;
  }

  function entriesForEntity(entityId) {
    const prefix = `${entityId}/`;
    const out = [];
    for (const entry of entries.values()) if (entry.addr.startsWith(prefix)) out.push(entry);
    return out;
  }

  function allEntries() {
    return [...entries.values()];
  }

  function snapshotFor(viewerActor, st, viewerAnon = false) {
    const values = [];
    for (const entry of entries.values()) {
      if (mayRead(entry, viewerActor, st, viewerAnon)) values.push(wireItem(entry));
    }
    return { type: "play", full: true, values };
  }

  function hasPending() {
    return pending.size > 0;
  }

  function takePending() {
    const list = [...pending.values()];
    pending.clear();
    return list;
  }

  function filterPendingFor(list, viewerActor, st, viewerAnon = false) {
    const values = [];
    for (const ev of list) {
      if (ev.op === "set") {
        const cur = { addr: ev.addr, actor: ev.actor, seenBy: ev.seenBy, value: ev.value };
        const canNow = mayRead(cur, viewerActor, st, viewerAnon);
        const couldBefore = ev.prevEntry ? mayRead(ev.prevEntry, viewerActor, st, viewerAnon) : false;
        if (canNow) {
          values.push({ addr: ev.addr, value: ev.value, ...(ev.actor ? { actor: ev.actor } : {}) });
        } else if (couldBefore) {
          values.push({ addr: ev.addr, deleted: true, ...(ev.actor ? { actor: ev.actor } : {}) });
        }
      } else if (ev.op === "del") {
        if (ev.prevEntry && mayRead(ev.prevEntry, viewerActor, st, viewerAnon)) {
          values.push({ addr: ev.addr, deleted: true, ...(ev.actor ? { actor: ev.actor } : {}) });
        }
      }
    }
    return values;
  }

  return {
    get,
    getValue,
    set,
    del,
    clearAddr,
    clearEntity,
    forgetActor,
    entriesFor,
    entriesForActor,
    entriesForEntity,
    allEntries,
    snapshotFor,
    hasPending,
    takePending,
    filterPendingFor,
  };
}

/** Components whose play values are their own state, not something laid over a stored field. */
export const OWN_PLAY = /^var(:|$)/;
/** A write to the log ends what a rule had set over the very fields it changes ("openable.open"), so the newest word is what
 *  is seen; a field it leaves as it was keeps its rule's value. `touched`: addresses written on purpose though the stored value stays the same. */
export function clearWritten(play, before, after, ops, touched = []) {
  if (!play) return;
  const obj = (v) => (v && typeof v === "object" && !Array.isArray(v) ? v : {});
  for (const op of ops) { if (typeof op.comp !== "string" || OWN_PLAY.test(op.comp)) continue;
    const a = before?.entities?.[op.id]?.c?.[op.comp], b = after?.entities?.[op.id]?.c?.[op.comp];
    if (op.comp === "disabled") { if (a !== b) play.clearAddr(`${op.id}/disabled`); continue; }
    for (const f of new Set([...Object.keys(obj(a)), ...Object.keys(obj(b))])) if (JSON.stringify(obj(a)[f]) !== JSON.stringify(obj(b)[f])) play.clearAddr(`${op.id}/${op.comp}.${f}`); }
  for (const addr of touched) play.clearAddr(addr);
}

/** The people play values name (a person variable's value or list of people), for one reader ({actorId, hides: Set of who they blocked}): nobody they
 *  blocked, and nobody of `others` (who is here) who blocked them. */
export function namedIn(values, reader = {}, others = []) {
  const ids = new Set(); const take = (x) => { if (typeof x === "string" && PERSON_ID.test(x)) ids.add(x); };
  for (const { value } of values) { if (!Array.isArray(value)) { take(value); continue; } for (const x of value) take(x); }
  for (const id of reader.hides ?? []) ids.delete(id);
  if (reader.actorId) for (const o of others) if (o.actorId !== reader.actorId && o.hides?.has(reader.actorId)) ids.delete(o.actorId);
  return ids;
}
