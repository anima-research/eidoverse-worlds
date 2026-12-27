// client/lib/play-values.js — Lightweight client play-overlay store applying WS `play` tuples.
// Wire message: { type: "play", values: [[address, value, actorId?], ...], at: epochMs, more?: bool }

import { parsePlayAddress, formatPlayAddress } from "../../shared/protocol/play.js";

export function createClientPlayStore() {
  /** Shared (`per: "world"`) overrides: address -> value */
  const world = new Map();
  /** Per-person (`per: "person"`) overrides: actorId -> Map<address, value> */
  const person = new Map();
  /** Entity index: entityId -> Set<address> (world-scoped only) */
  const byEntity = new Map();
  const listeners = new Set();

  function applyTuple(tuple) {
    if (!Array.isArray(tuple) || tuple.length < 2) return null;
    const [address, value, actorId] = tuple;
    const parsed = parsePlayAddress(address);
    if (!parsed) return null;

    if (tuple.length >= 3 && typeof actorId === "string" && actorId.length > 0) {
      if (value === null || value === undefined) {
        const pm = person.get(actorId);
        if (pm) {
          pm.delete(address);
          if (pm.size === 0) person.delete(actorId);
        }
      } else {
        let pm = person.get(actorId);
        if (!pm) { pm = new Map(); person.set(actorId, pm); }
        pm.set(address, value);
      }
      return { address, value: value ?? null, actorId, per: "person", parsed };
    }

    if (value === null || value === undefined) {
      world.delete(address);
      const s = byEntity.get(parsed.id);
      if (s) {
        s.delete(address);
        if (s.size === 0) byEntity.delete(parsed.id);
      }
    } else {
      world.set(address, value);
      let s = byEntity.get(parsed.id);
      if (!s) { s = new Set(); byEntity.set(parsed.id, s); }
      s.add(address);
    }
    return { address, value: value ?? null, actorId: null, per: "world", parsed };
  }

  return {
    get size() {
      let n = world.size;
      for (const pm of person.values()) n += pm.size;
      return n;
    },

    applyMessage(msg) {
      if (!msg || !Array.isArray(msg.values)) return [];
      const cleared = msg.full === true;
      if (cleared) {
        world.clear();
        person.clear();
        byEntity.clear();
      }
      const changes = [];
      for (const tuple of msg.values) {
        const c = applyTuple(tuple);
        if (c) changes.push(c);
      }
      if ((cleared || changes.length > 0) && listeners.size > 0) {
        for (const fn of listeners) {
          try { fn(changes, msg); } catch { }
        }
      }
      return changes;
    },

    get(address, actorId = null) {
      if (actorId != null) return person.get(actorId)?.get(address);
      return world.get(address);
    },

    getField(id, comp, field, fallback = undefined, actorId = null) {
      const v = this.get(formatPlayAddress(id, comp, field), actorId);
      return v !== undefined ? v : fallback;
    },

    forEntity(id) {
      const out = {};
      const s = byEntity.get(id);
      if (!s) return out;
      for (const addr of s) out[addr] = world.get(addr);
      return out;
    },

    forPerson(actorId) {
      const out = {};
      const pm = person.get(actorId);
      if (!pm) return out;
      for (const [addr, val] of pm) out[addr] = val;
      return out;
    },

    onChange(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },

    clear() {
      world.clear();
      person.clear();
      byEntity.clear();
    },
  };
}

export const clientPlay = createClientPlayStore();
