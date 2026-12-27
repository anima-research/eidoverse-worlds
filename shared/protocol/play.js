// shared/protocol/play.js — Law 1 Pure-JS Play Overlay (`w.play`).
// Shared between pure authority logic (authority.js, scratchWorld) and server persistence/WS (server/play-values.ts).
// Zero Node/DOM dependencies.

import { isComponent, isEntityId, isIdentity, jcs, utf8Len } from "./fold.js";
import { sha256 } from "./hash.js";
import { COMPONENTS, baseOf } from "./component-spec.js";
import { RANK } from "./roles.js";

export const PLAY_CAPS = Object.freeze({
  SHARED_MAX_KEYS: 16_384,
  SHARED_MAX_BYTES: 4 * 1024 * 1024,
  PERSON_MAX_KEYS: 512,
  PERSON_MAX_BYTES: 128 * 1024,
  SCALAR_MAX_BYTES: 1024,
  COMPLEX_MAX_BYTES: 4096,
  SPAWNS_MAX_BYTES: 8192,
  DRAIN_DEFAULT_LIMIT: 100,
});

export const KEEP_MODES = Object.freeze(["world", "live", "local"]);
export const PER_MODES = Object.freeze(["world", "person"]);

const FIELD_RE = /^[a-zA-Z][a-zA-Z0-9_-]*(?:\.[a-zA-Z][a-zA-Z0-9_-]*)*$/;
const SHA256_MEDIA_RE = /^sha256:[0-9a-f]{64}(?:\.[a-z0-9]{1,8})?$/i;
const LIVE_FEED_RE = /^(?:camera|canvas|paint|ink|video|audio):/;

/** Security check for runtime `w.play` writes on `*.src` / `*.texture` (Law 1 §2.1):
 *  accepts only sha256 content hashes, eidoverse/assets/... paths, and internal live feeds — never external URLs. */
export function isSafePlayMediaSrc(v) {
  if (typeof v !== "string" || v.length === 0 || v.length > 2048) return false;
  if (SHA256_MEDIA_RE.test(v)) return true;
  if (v.startsWith("eidoverse/assets/")) return !v.includes("..");
  if (LIVE_FEED_RE.test(v)) return true;
  return false;
}

/** Parse a canonical play address `<id>/<comp[:key]>.<field>`. Returns null if invalid. */
export function parsePlayAddress(address) {
  if (typeof address !== "string" || address.length === 0 || address.length > 256) return null;
  const slash = address.indexOf("/");
  if (slash <= 0 || address.indexOf("/", slash + 1) !== -1) return null;
  const id = address.slice(0, slash);
  const rest = address.slice(slash + 1);
  const dot = rest.indexOf(".");
  if (dot <= 0 || dot === rest.length - 1) return null;
  const comp = rest.slice(0, dot);
  const field = rest.slice(dot + 1);
  if (!FIELD_RE.test(field) || field.length > 64) return null;

  let isPersonTags = false;
  let personId = null;
  if (id.startsWith("@person:")) {
    personId = id.slice("@person:".length);
    if (!isIdentity(personId)) return null;
    if (comp !== "tags" || field !== "value") return null;
    isPersonTags = true;
  } else {
    if (!isEntityId(id)) return null;
    if (!isComponent(comp)) return null;
  }

  const base = isPersonTags ? "tags" : baseOf(comp);
  const colon = comp.indexOf(":");
  const key = colon >= 0 ? comp.slice(colon + 1) : null;

  return {
    address,
    id,
    comp,
    base,
    key,
    field,
    personId,
    isPersonTags,
    isPose: field === "pose",
    isClock: field === "clock",
    isLeaderboard: id === "@world" && base === "leaderboard" && field === "entries",
    isSpawns: base === "spawner" && field === "spawns",
  };
}

export function isPlayAddress(address) {
  return parsePlayAddress(address) !== null;
}

export function formatPlayAddress(id, comp, field) {
  return `${id}/${comp}.${field}`;
}

/** Default `keep` policy for a parsed play address per §2.1. */
export function defaultKeepFor(parsed) {
  if (!parsed) return "live";
  if (parsed.isClock || parsed.isPersonTags) return "live";
  if (parsed.base === "trigger" && parsed.field === "count") return "live";
  if (parsed.base === "live-pose" && parsed.field === "pose") return "live";
  if (parsed.base === "var" || parsed.base === "state-machine" || parsed.base === "spawner") return "live";
  return "world";
}

/** Does changing this address affect spatial collision/visibility indexing (`solidRev` / `dirtySolidIds`)? */
export function isSpatialPlayAddress(parsed) {
  if (!parsed) return false;
  if (parsed.isPose || parsed.isSpawns) return true;
  if (parsed.base === "disabled" && parsed.field === "value") return true;
  if (parsed.base === "openable" && parsed.field === "open") return true;
  if (parsed.base === "collider" && parsed.field === "enabled") return true;
  if ((parsed.base === "stops" || parsed.base === "motion") && parsed.field === "stop") return true;
  if (parsed.base === "water" && parsed.field === "level") return true;
  return false;
}

/** Per-value UTF-8 byte cap for a parsed play address and value. */
export function valueByteCap(parsed, value) {
  if (parsed?.isSpawns) return PLAY_CAPS.SPAWNS_MAX_BYTES;
  if (parsed?.isLeaderboard) return PLAY_CAPS.COMPLEX_MAX_BYTES;
  if (Array.isArray(value) || (value !== null && typeof value === "object")) return PLAY_CAPS.COMPLEX_MAX_BYTES;
  return PLAY_CAPS.SCALAR_MAX_BYTES;
}

/** Canonical schema signature for persisted variables (§2.1.5). */
export function schemaSigOf({ type, keep, per, seenBy }) {
  return `sha256:${sha256(jcs({ type, keep, per, seenBy }))}`;
}

/** Resolve the authored/default value for `parsed` in folded state `st` (used for auto-pruning). */
export function authoredDefaultFor(st, parsed) {
  if (!parsed) return undefined;
  const e = st?.entities?.[parsed.id];
  const c = e?.c;
  if (parsed.base === "disabled" && parsed.field === "value") {
    return c?.disabled === true;
  }
  const compVal = c?.[parsed.comp];
  if (compVal !== undefined && compVal !== null && typeof compVal === "object" && !Array.isArray(compVal)) {
    if (parsed.field in compVal) return compVal[parsed.field];
  }
  const def = COMPONENTS[parsed.base];
  if (def?.defaults && parsed.field in def.defaults) return def.defaults[parsed.field];
  if (parsed.base === "collider" && parsed.field === "enabled") return true;
  if (parsed.base === "openable" && (parsed.field === "open" || parsed.field === "locked")) return false;
  if (parsed.base === "render" && parsed.field === "visible") return true;
  if (parsed.base === "render" && parsed.field === "opacity") return 1;
  return undefined;
}

/** Unified read authorization (`mayRead`) for WS `play` tuples and `inspect`.
 *  Fails closed on `"team"` / `"tag:team:*"` whenever `viewerTeam == null`. */
export function mayRead(entry, viewerId, viewerRole = null, viewerTeam = null, viewerTags = null) {
  if (!entry) return false;
  const seenBy = entry.seenBy ?? "everyone";
  if (seenBy === "everyone") return true;
  if (seenBy === "nobody") return false;
  if (seenBy === "self") {
    return typeof viewerId === "string" && viewerId.length > 0 && entry.actorId === viewerId;
  }
  if (seenBy === "team") {
    if (viewerTeam == null || viewerTeam === "") return false;
    const entryTeam = entry.team ?? null;
    if (entryTeam == null || entryTeam === "") return false;
    return viewerTeam === entryTeam;
  }
  if (typeof seenBy === "string" && seenBy.startsWith("tag:")) {
    const tag = seenBy.slice(4);
    if (tag.startsWith("team:") || tag === "team") {
      if (viewerTeam == null || viewerTeam === "") return false;
      const want = tag.startsWith("team:") ? tag.slice(5) : tag;
      return viewerTeam === want || `team:${viewerTeam}` === tag;
    }
    if (!viewerTags) return false;
    return viewerTags instanceof Set ? viewerTags.has(tag) : Array.isArray(viewerTags) && viewerTags.includes(tag);
  }
  if (typeof seenBy === "string") {
    if (typeof viewerRole !== "string") return false;
    if (viewerRole === "owner") return true;
    const req = RANK[seenBy];
    const have = RANK[viewerRole];
    if (req === undefined || have === undefined) return false;
    return have >= req;
  }
  if (seenBy && typeof seenBy === "object") {
    if (viewerRole === "owner") return true;
    if (Array.isArray(seenBy.roles)) {
      return typeof viewerRole === "string" && seenBy.roles.includes(viewerRole);
    }
    return false;
  }
  return false;
}

const storageKey = (address, per, actorId) => (per === "person" ? `${actorId}\0${address}` : address);
const wireTupleOf = (address, value, per, actorId) => (per === "person" ? [address, value, actorId] : [address, value]);

/** Create a new pure-JS Play Overlay store (`w.play`). */
export function createPlayStore() {
  /** Shared (`per: "world"`) entries: address -> entry */
  const shared = new Map();
  let sharedBytes = 0;

  /** Per-person (`per: "person"`) entries: actorId -> Map<address, entry> */
  const people = new Map();
  /** Per-person byte totals: actorId -> number */
  const personBytes = new Map();

  /** Fast index: entityId -> Set<storageKey> for O(1) entity lookup & clear */
  const byEntity = new Map();

  /** Two-priority-lane dirty queues:
   *  - dirtyDiscrete: Map<storageKey, { address, value, per, actorId, entry }>
   *  - dirtyPose: Map<storageKey, { address, value, per, actorId, entry }> (FIFO / round-robin) */
  const dirtyDiscrete = new Map();
  const dirtyPose = new Map();

  /** Change listeners */
  const listeners = new Set();

  /** Single RAM restore point for reset-play */
  let restorePoint = null;

  /** Disconnected actors awaiting 120 s grace sweep for per:"person" keep:"live" entries: actorId -> disconnectedAt */
  const disconnectedAt = new Map();

  const store = {
    solidRev: 0,
    dirtySolidIds: new Set(),

    get size() {
      let n = shared.size;
      for (const m of people.values()) n += m.size;
      return n;
    },
    get sharedCount() { return shared.size; },
    get sharedBytes() { return sharedBytes; },
    personCount(actorId) { return people.get(actorId)?.size ?? 0; },
    personBytes(actorId) { return personBytes.get(actorId) ?? 0; },
    get hasRestorePoint() { return restorePoint !== null; },

    onChange(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },

    get(address, actorId = null) {
      if (actorId != null) return people.get(actorId)?.get(address) ?? null;
      return shared.get(address) ?? null;
    },

    getValue(address, actorId = null) {
      const e = store.get(address, actorId);
      return e ? e.value : undefined;
    },

    entriesWorld() {
      return shared.values();
    },

    entriesForActor(actorId) {
      return people.get(actorId)?.values() ?? [][Symbol.iterator]();
    },

    actorIds() {
      return [...people.keys()];
    },

    entriesForEntity(entityId) {
      const keys = byEntity.get(entityId);
      if (!keys || keys.size === 0) return [];
      const out = [];
      for (const k of keys) {
        const sep = k.indexOf("\0");
        const entry = sep >= 0 ? people.get(k.slice(0, sep))?.get(k.slice(sep + 1)) : shared.get(k);
        if (entry) out.push(entry);
      }
      return out;
    },

    /** Set (or auto-prune if equal to authored default) a play value. */
    set(address, value, opts = {}) {
      const parsed = parsePlayAddress(address);
      if (!parsed) return { ok: false, code: "shape", reason: `invalid play address '${address}'` };

      const per = opts.per ?? "world";
      if (!PER_MODES.includes(per)) return { ok: false, code: "shape", reason: `invalid per '${per}'` };
      const keep = opts.keep ?? defaultKeepFor(parsed);
      if (!KEEP_MODES.includes(keep)) return { ok: false, code: "shape", reason: `invalid keep '${keep}'` };
      const seenBy = opts.seenBy ?? "everyone";
      const actorId = per === "person" ? opts.actorId : null;
      if (per === "person" && (!actorId || !isIdentity(actorId))) {
        return { ok: false, code: "shape", reason: `per: "person" entry requires valid actorId` };
      }

      if ((parsed.field === "src" || parsed.field === "texture") && value !== null && value !== undefined) {
        if (!isSafePlayMediaSrc(value)) {
          return { ok: false, code: "shape", reason: `play ${parsed.comp}.${parsed.field} accepts only sha256 hashes, eidoverse/assets/... paths, or internal live feeds` };
        }
      }

      // Check auto-pruning against default / authored start
      const hasDefault = "defaultValue" in opts;
      const defVal = hasDefault ? opts.defaultValue : (opts.state ? authoredDefaultFor(opts.state, parsed) : undefined);
      const shouldPrune = value === undefined || value === null || (defVal !== undefined && jcs(value) === jcs(defVal));

      if (shouldPrune) {
        const res = store.delete(address, { per, actorId, seenBy });
        return { ok: true, changed: res.deleted, pruned: true, address, per, actorId };
      }

      let serialized;
      try { serialized = jcs(value); } catch {
        return { ok: false, code: "shape", reason: `play value for '${address}' is not I-JSON serializable` };
      }
      const bytes = utf8Len(serialized);
      const valCap = valueByteCap(parsed, value);
      if (bytes > valCap) {
        return { ok: false, code: "too-big", reason: `play value for '${address}' is ${bytes} bytes (cap ${valCap})` };
      }

      const sk = storageKey(address, per, actorId);
      const map = per === "person" ? people.get(actorId) : shared;
      const prev = map?.get(address) ?? null;
      const prevBytes = prev ? prev._bytes : 0;

      if (per === "person") {
        const curKeys = map?.size ?? 0;
        const nextKeys = prev ? curKeys : curKeys + 1;
        const nextBytes = (personBytes.get(actorId) ?? 0) - prevBytes + bytes;
        if (nextKeys > PLAY_CAPS.PERSON_MAX_KEYS) {
          return { ok: false, code: "full", reason: `person play store cap reached (${PLAY_CAPS.PERSON_MAX_KEYS} keys)` };
        }
        if (nextBytes > PLAY_CAPS.PERSON_MAX_BYTES) {
          return { ok: false, code: "full", reason: `person play store byte cap reached (${PLAY_CAPS.PERSON_MAX_BYTES} bytes)` };
        }
        let pm = map;
        if (!pm) { pm = new Map(); people.set(actorId, pm); }
        const entry = {
          address,
          id: parsed.id,
          comp: parsed.comp,
          base: parsed.base,
          field: parsed.field,
          value,
          keep,
          per,
          seenBy,
          actorId,
          ...(opts.team !== undefined ? { team: opts.team } : prev?.team !== undefined ? { team: prev.team } : {}),
          ...(opts.schemaSig !== undefined ? { schemaSig: opts.schemaSig } : prev?.schemaSig !== undefined ? { schemaSig: prev.schemaSig } : {}),
          ...(opts.by !== undefined ? { by: opts.by } : {}),
          ...(opts.ts !== undefined ? { ts: opts.ts } : {}),
          _bytes: bytes,
        };
        const changed = !prev || jcs(prev.value) !== serialized || prev.keep !== keep || jcs(prev.seenBy) !== jcs(seenBy);
        pm.set(address, entry);
        personBytes.set(actorId, nextBytes);
        indexAdd(parsed.id, sk);
        if (changed) markDirty(parsed, sk, entry, value, opts.silent);
        return { ok: true, changed, pruned: false, address, entry };
      } else {
        const nextKeys = prev ? shared.size : shared.size + 1;
        const nextBytes = sharedBytes - prevBytes + bytes;
        if (nextKeys > PLAY_CAPS.SHARED_MAX_KEYS) {
          return { ok: false, code: "full", reason: `world play store cap reached (${PLAY_CAPS.SHARED_MAX_KEYS} keys)` };
        }
        if (nextBytes > PLAY_CAPS.SHARED_MAX_BYTES) {
          return { ok: false, code: "full", reason: `world play store byte cap reached (${PLAY_CAPS.SHARED_MAX_BYTES} bytes)` };
        }
        const entry = {
          address,
          id: parsed.id,
          comp: parsed.comp,
          base: parsed.base,
          field: parsed.field,
          value,
          keep,
          per: "world",
          seenBy,
          ...(opts.team !== undefined ? { team: opts.team } : prev?.team !== undefined ? { team: prev.team } : {}),
          ...(opts.schemaSig !== undefined ? { schemaSig: opts.schemaSig } : prev?.schemaSig !== undefined ? { schemaSig: prev.schemaSig } : {}),
          ...(opts.by !== undefined ? { by: opts.by } : {}),
          ...(opts.ts !== undefined ? { ts: opts.ts } : {}),
          _bytes: bytes,
        };
        const changed = !prev || jcs(prev.value) !== serialized || prev.keep !== keep || jcs(prev.seenBy) !== jcs(seenBy);
        shared.set(address, entry);
        sharedBytes = nextBytes;
        indexAdd(parsed.id, sk);
        if (changed) markDirty(parsed, sk, entry, value, opts.silent);
        return { ok: true, changed, pruned: false, address, entry };
      }
    },

    /** Delete a play override (emits `null` on wire so clients fall back to authored default). */
    delete(address, { per = "world", actorId = null, silent = false } = {}) {
      const parsed = parsePlayAddress(address);
      if (!parsed) return { deleted: false };
      const sk = storageKey(address, per, actorId);
      if (per === "person") {
        const pm = people.get(actorId);
        const prev = pm?.get(address);
        if (!prev) return { deleted: false };
        pm.delete(address);
        const nextB = Math.max(0, (personBytes.get(actorId) ?? 0) - prev._bytes);
        if (pm.size === 0) { people.delete(actorId); personBytes.delete(actorId); }
        else personBytes.set(actorId, nextB);
        indexDel(parsed.id, sk);
        markDirty(parsed, sk, prev, null, silent);
        return { deleted: true, prev };
      } else {
        const prev = shared.get(address);
        if (!prev) return { deleted: false };
        shared.delete(address);
        sharedBytes = Math.max(0, sharedBytes - prev._bytes);
        indexDel(parsed.id, sk);
        markDirty(parsed, sk, prev, null, silent);
        return { deleted: true, prev };
      }
    },

    /** Two-priority-lane dirty drain (discrete non-pose keys first, then round-robin pose keys). */
    drainDirty(limit = PLAY_CAPS.DRAIN_DEFAULT_LIMIT, { withMeta = false } = {}) {
      const cap = Math.max(1, Math.floor(limit));
      const values = [];
      const items = withMeta ? [] : null;

      // Lane 1: discrete non-pose keys first
      for (const [sk, item] of dirtyDiscrete) {
        if (values.length >= cap) break;
        dirtyDiscrete.delete(sk);
        values.push(wireTupleOf(item.address, item.value, item.per, item.actorId));
        if (items) items.push(item);
      }

      // Lane 2: round-robin pose keys with remaining capacity
      if (values.length < cap && dirtyPose.size > 0) {
        for (const [sk, item] of dirtyPose) {
          if (values.length >= cap) break;
          dirtyPose.delete(sk);
          values.push(wireTupleOf(item.address, item.value, item.per, item.actorId));
          if (items) items.push(item);
        }
      }

      const more = dirtyDiscrete.size + dirtyPose.size > 0;
      return withMeta ? { values, items, more } : { values, more };
    },

    get dirtyCount() {
      return dirtyDiscrete.size + dirtyPose.size;
    },

    drainDirtySolidIds() {
      const out = new Set(store.dirtySolidIds);
      store.dirtySolidIds.clear();
      return out;
    },

    /** Reset runtime play overrides, keeping one RAM restore point. */
    resetPlay({ id = null, ids = null, saves = false, boards = false } = {}) {
      const targetIds = ids ? (ids instanceof Set ? ids : new Set(ids)) : (id && id !== "@world" ? new Set([id]) : null);
      const snapshot = [];

      const matchWorld = (entry) => {
        if (targetIds && !targetIds.has(entry.id)) return false;
        if (!boards && entry.id === "@world" && entry.base === "leaderboard" && entry.field === "entries") return false;
        return true;
      };

      const worldToClear = [];
      for (const entry of shared.values()) {
        if (matchWorld(entry)) worldToClear.push(entry);
      }
      for (const entry of worldToClear) {
        snapshot.push(entry);
        store.delete(entry.address, { per: "world" });
      }

      if (saves) {
        for (const [actorId, pm] of [...people.entries()]) {
          const toClear = [];
          for (const entry of pm.values()) {
            if (targetIds && !targetIds.has(entry.id)) continue;
            toClear.push(entry);
          }
          for (const entry of toClear) {
            snapshot.push(entry);
            store.delete(entry.address, { per: "person", actorId });
          }
        }
      }

      restorePoint = snapshot;
      return { cleared: snapshot.length, canRestore: snapshot.length > 0 };
    },

    /** Undo the most recent resetPlay() from the single RAM restore point. */
    undoResetPlay() {
      if (!restorePoint || restorePoint.length === 0) {
        restorePoint = null;
        return { restored: 0 };
      }
      const snap = restorePoint;
      restorePoint = null;
      let restored = 0;
      for (const entry of snap) {
        const r = store.set(entry.address, entry.value, {
          per: entry.per,
          keep: entry.keep,
          seenBy: entry.seenBy,
          actorId: entry.actorId,
          team: entry.team,
          schemaSig: entry.schemaSig,
        });
        if (r.ok && !r.pruned) restored++;
      }
      return { restored };
    },

    /** Sweep all play keys owned by or referencing deleted entity IDs. */
    clearEntities(ids) {
      const gone = ids instanceof Set ? ids : new Set(ids);
      let removed = 0;
      for (const id of gone) {
        const entries = store.entriesForEntity(id);
        for (const e of entries) {
          const r = store.delete(e.address, { per: e.per, actorId: e.actorId });
          if (r.deleted) removed++;
        }
      }
      // Also sweep poses referencing a deleted parent or socket
      for (const entry of [...shared.values()]) {
        if (entry.field === "pose" && entry.value && typeof entry.value === "object") {
          if ((entry.value.parent && gone.has(entry.value.parent)) || (entry.value.socket && gone.has(entry.value.socket))) {
            const r = store.delete(entry.address, { per: "world" });
            if (r.deleted) removed++;
          }
        }
      }
      return removed;
    },

    /** Clear any play override on a single field `<id>/<comp>.<field>` (e.g. after a builder edits it). */
    clearField(id, comp, field) {
      const addr = formatPlayAddress(id, comp, field);
      let removed = 0;
      if (store.delete(addr, { per: "world" }).deleted) removed++;
      for (const actorId of [...people.keys()]) {
        if (store.delete(addr, { per: "person", actorId }).deleted) removed++;
      }
      return removed;
    },

    /** Clear all play overrides on `<id>/<comp>.*` (e.g. after a builder replaces or deletes a component). */
    clearComponent(id, comp) {
      const entries = store.entriesForEntity(id).filter((e) => e.comp === comp);
      let removed = 0;
      for (const e of entries) {
        if (store.delete(e.address, { per: e.per, actorId: e.actorId }).deleted) removed++;
      }
      return removed;
    },

    /** Mark an actor disconnected so their per:"person" keep:"live" entries survive brief drops for `graceMs` (120 s). */
    markDisconnected(actorId, now = Date.now()) {
      if (!actorId) return;
      disconnectedAt.set(actorId, now);
    },

    /** Cancel any pending disconnect grace when an actor reconnects. */
    markConnected(actorId) {
      if (!actorId) return;
      disconnectedAt.delete(actorId);
    },

    /** Sweep per:"person" keep:"live" entries for actors disconnected for >= `graceMs` (default 120 s). */
    sweepDisconnected(now = Date.now(), graceMs = 120_000) {
      const sweptActors = [];
      let removedEntries = 0;
      for (const [actorId, since] of [...disconnectedAt.entries()]) {
        if (now - since < graceMs) continue;
        disconnectedAt.delete(actorId);
        sweptActors.push(actorId);
        const pm = people.get(actorId);
        if (!pm) continue;
        for (const entry of [...pm.values()]) {
          if (entry.keep !== "live") continue;
          if (store.delete(entry.address, { per: "person", actorId }).deleted) removedEntries++;
        }
      }
      return { sweptActors, removedEntries };
    },

    /** Purge all RAM entries for `actorId` (`per: "person"` and `@person:<actorId>/*`). */
    forgetActor(actorId) {
      disconnectedAt.delete(actorId);
      let removed = 0;
      const pm = people.get(actorId);
      if (pm) {
        for (const entry of [...pm.values()]) {
          const r = store.delete(entry.address, { per: "person", actorId });
          if (r.deleted) removed++;
        }
        people.delete(actorId);
        personBytes.delete(actorId);
      }
      const prefix = `@person:${actorId}/`;
      for (const entry of [...shared.values()]) {
        if (entry.address.startsWith(prefix)) {
          const r = store.delete(entry.address, { per: "world" });
          if (r.deleted) removed++;
        }
      }
      // Also strip actor from restore point so an erased actor cannot be resurrected by undoResetPlay
      if (restorePoint) {
        restorePoint = restorePoint.filter((e) => e.actorId !== actorId && !e.address.startsWith(prefix));
      }
      return removed;
    },
  };

  function indexAdd(entityId, sk) {
    let s = byEntity.get(entityId);
    if (!s) { s = new Set(); byEntity.set(entityId, s); }
    s.add(sk);
  }

  function indexDel(entityId, sk) {
    const s = byEntity.get(entityId);
    if (!s) return;
    s.delete(sk);
    if (s.size === 0) byEntity.delete(entityId);
  }

  function markDirty(parsed, sk, entry, wireValue, silent) {
    if (isSpatialPlayAddress(parsed)) {
      store.solidRev++;
      store.dirtySolidIds.add(parsed.id);
    }
    if (silent) return;
    const item = {
      address: parsed.address,
      value: wireValue,
      per: entry.per,
      actorId: entry.actorId ?? null,
      entry,
    };
    if (parsed.isPose) {
      // Keep round-robin position if already queued; update latest value in place
      dirtyPose.set(sk, item);
    } else {
      dirtyDiscrete.set(sk, item);
    }
    if (listeners.size > 0) {
      for (const fn of listeners) {
        try { fn(item); } catch { }
      }
    }
  }

  return store;
}

/** Read a single effective field value (checking `play` overlay first, then folded state `st`). */
export function effectiveValue(st, play, id, comp, field) {
  if (play) {
    const addr = formatPlayAddress(id, comp, field);
    const entry = play.get(addr);
    if (entry) return entry.value;
  }
  const c = st?.entities?.[id]?.c;
  if (!c) return undefined;
  if (comp === "disabled" && field === "value") return c.disabled === true;
  const cv = c[comp];
  if (cv && typeof cv === "object" && !Array.isArray(cv) && field in cv) return cv[field];
  return authoredDefaultFor(st, parsePlayAddress(formatPlayAddress(id, comp, field)));
}

/** Return an entity `{ born, c }` with active `per: "world"` play overrides merged onto `c`. */
export function effectiveEntity(st, play, id) {
  const e = st?.entities?.[id];
  if (!e) return null;
  if (!play || play.sharedCount === 0) return e;
  const entries = play.entriesForEntity(id).filter((x) => x.per === "world");
  if (entries.length === 0) return e;

  const c = { ...e.c };
  for (const entry of entries) {
    if (entry.comp === "disabled" && entry.field === "value") {
      if (entry.value === true) c.disabled = true;
      else delete c.disabled;
      continue;
    }
    const base = c[entry.comp];
    if (base && typeof base === "object" && !Array.isArray(base)) {
      c[entry.comp] = { ...base, [entry.field]: entry.value };
    } else {
      c[entry.comp] = { [entry.field]: entry.value };
    }
  }
  return { ...e, c };
}

/** Return a folded state view with all active `per: "world"` play overrides applied. */
export function effectiveState(st, play) {
  if (!st || !play || play.sharedCount === 0) return st;
  const touched = new Set();
  for (const entry of play.entriesWorld()) {
    if (st.entities && Object.hasOwn(st.entities, entry.id)) touched.add(entry.id);
  }
  if (touched.size === 0) return st;
  const entities = { ...st.entities };
  for (const id of touched) {
    entities[id] = effectiveEntity(st, play, id);
  }
  return { ...st, entities };
}
