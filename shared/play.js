// shared/play.js — play-overlay store (server) and cache (browser + MCPL).
// Holds ephemeral and persisted play values keyed by (address, scopeActor).
// Never auto-prunes explicit zero/default values: "set to 0" is distinct from "never set".
import { PERSON_ID } from "./protocol/ids.js";
import { isEntityId, isComponent, isIdentity, utf8Len } from "./protocol/fold.js";
import * as R from "./protocol/roles.js";

export const MAX_ADDR_BYTES = 256;
export const MAX_TEXT_CHARS = 1024;
export const MAX_LIST_ITEMS = 64;
export const MAX_ENTRY_BYTES = 16384;

const FORBIDDEN_SEG = new Set(["..", ".", "__proto__", "constructor", "prototype"]);
const FIELD_RE = /^[a-zA-Z][a-zA-Z0-9_-]{0,31}$/;

/** Parse and validate a play address: "<entityId>/<comp>" or "<entityId>/<comp>.<field>". */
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
  if (dot < 0) return isComponent(rest) ? { id, comp: rest, field: null, ...(person ? { person } : {}) } : null;
  if (dot !== rest.lastIndexOf(".")) return null;
  const comp = rest.slice(0, dot), field = rest.slice(dot + 1);
  if (!comp || !field || FORBIDDEN_SEG.has(comp) || FORBIDDEN_SEG.has(field)) return null;
  if (!isComponent(comp) || !FIELD_RE.test(field)) return null;
  return { id, comp, field, ...(person ? { person } : {}) };
}

/** Whether `viewerActor` may read a play entry under the current world state `st`. */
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
const wireItem = (entry) => ({ addr: entry.addr, value: entry.value, ...(entry.actor ? { actor: entry.actor } : {}) });

/** Server-side in-memory play overlay store with per-viewer delta tracking and per-actor indexing. */
export function createPlayStore() {
  const entries = new Map();
  const byActor = new Map();
  const pending = new Map();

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
    if (nextOp.op === "del" && !prevEntry) { pending.delete(key); return; }
    pending.set(key, { ...nextOp, prevEntry });
  }

  function get(addr, actor = null) { return entries.get(slotKey(addr, actor)) ?? null; }

  function set(addr, value, opts = {}) {
    if (!parsePlayAddr(addr)) throw new Error(`invalid play address: ${String(addr)}`);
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
    const entry = { addr, value: cloned, actor, keep, seenBy, by, ts };
    entries.set(key, entry);
    indexAdd(actor, key);
    if (!opts.silent) recordPending(key, { op: "set", addr, actor, value: cloned, seenBy, prevEntry: prev });
    return { changed, entry, prev };
  }

  function del(addr, actor = null, opts = {}) {
    const key = slotKey(addr, actor);
    const prev = entries.get(key);
    if (!prev) return false;
    entries.delete(key);
    indexDel(actor, key);
    if (!opts.silent) recordPending(key, { op: "del", addr, actor, prevEntry: prev });
    return true;
  }

  function clearWhere(pred, opts = {}) {
    const removed = [];
    for (const [key, entry] of entries) {
      if (!pred(entry)) continue;
      entries.delete(key);
      indexDel(entry.actor, key);
      removed.push(entry);
      if (!opts.silent) recordPending(key, { op: "del", addr: entry.addr, actor: entry.actor, prevEntry: entry });
    }
    return removed;
  }

  const clearAddr = (addr, opts) => clearWhere((e) => e.addr === addr, opts);
  const clearEntity = (entityId, opts) => { const p = `${entityId}/`; return clearWhere((e) => e.addr.startsWith(p), opts); };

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

  function entriesFor(addr) { const out = []; for (const e of entries.values()) if (e.addr === addr) out.push(e); return out; }
  function entriesForActor(actorId) {
    const keys = byActor.get(actorId);
    if (!keys) return [];
    const out = [];
    for (const k of keys) { const e = entries.get(k); if (e) out.push(e); }
    return out;
  }
  function entriesForEntity(entityId) { const p = `${entityId}/`, out = []; for (const e of entries.values()) if (e.addr.startsWith(p)) out.push(e); return out; }

  function snapshotFor(viewerActor, st, viewerAnon = false) {
    const values = [];
    for (const entry of entries.values()) if (mayRead(entry, viewerActor, st, viewerAnon)) values.push(wireItem(entry));
    return { type: "play", full: true, values };
  }

  const hasPending = () => pending.size > 0;
  function takePending() { const list = [...pending.values()]; pending.clear(); return list; }

  function filterPendingFor(list, viewerActor, st, viewerAnon = false) {
    const values = [];
    for (const ev of list) {
      if (ev.op === "set") {
        const cur = { addr: ev.addr, actor: ev.actor, seenBy: ev.seenBy, value: ev.value };
        const canNow = mayRead(cur, viewerActor, st, viewerAnon);
        const couldBefore = ev.prevEntry ? mayRead(ev.prevEntry, viewerActor, st, viewerAnon) : false;
        if (canNow) values.push({ addr: ev.addr, value: ev.value, ...(ev.actor ? { actor: ev.actor } : {}) });
        else if (couldBefore) values.push({ addr: ev.addr, deleted: true, ...(ev.actor ? { actor: ev.actor } : {}) });
      } else if (ev.op === "del" && ev.prevEntry && mayRead(ev.prevEntry, viewerActor, st, viewerAnon)) {
        values.push({ addr: ev.addr, deleted: true, ...(ev.actor ? { actor: ev.actor } : {}) });
      }
    }
    return values;
  }

  const allEntries = () => [...entries.values()];
  return { get, set, del, clearAddr, clearEntity, forgetActor, entriesFor, entriesForActor, entriesForEntity, allEntries, snapshotFor, hasPending, takePending, filterPendingFor };
}

/** Client-side cache for server-pushed `{ type: "play", full?, values, names? }` frames (shared by browser and MCPL). */
export function createPlayCache() {
  const values = new Map();
  const names = new Map();
  const listeners = new Set();
  return {
    apply(msg) {
      if (!msg || !Array.isArray(msg.values)) return;
      if (msg.full === true) values.clear();
      if (msg.names && typeof msg.names === "object") {
        for (const [id, n] of Object.entries(msg.names)) if (typeof n === "string") names.set(id, n);
      }
      for (const item of msg.values) {
        if (!item || typeof item.addr !== "string") continue;
        const key = slotKey(item.addr, item.actor ?? null);
        if (item.deleted === true) values.delete(key);
        else values.set(key, item.value);
      }
      for (const fn of listeners) { try { fn(msg); } catch { } }
    },
    get: (addr, actor = null) => values.get(slotKey(addr, actor)),
    has: (addr, actor = null) => values.has(slotKey(addr, actor)),
    nameOf: (id) => names.get(id) ?? null,
    reset() { values.clear(); names.clear(); },
    onChange(fn) { listeners.add(fn); return () => listeners.delete(fn); },
  };
}

/** The people play values name (a person variable's value or list of people), for one reader ({actorId, hides: Set of who they blocked}). */
export function namedIn(values, reader = {}, others = []) {
  const ids = new Set(); const take = (x) => { if (typeof x === "string" && PERSON_ID.test(x)) ids.add(x); };
  for (const { value } of values) { if (!Array.isArray(value)) { take(value); continue; } for (const x of value) take(x); }
  for (const id of reader.hides ?? []) ids.delete(id);
  if (reader.actorId) for (const o of others) if (o.actorId !== reader.actorId && o.hides?.has(reader.actorId)) ids.delete(o.actorId);
  return ids;
}
