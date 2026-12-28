// client/lib/play-values.js — client-side store for server-pushed `{ type: "play", full?, values }` frames.

const values = new Map();
const names = new Map();   // identity → display name, for people a leaderboard names who may not be here
const listeners = new Set();
const byThing = new Map();   // thing → Set(slot key)
const thingOf = (addr) => addr.slice(0, addr.indexOf('/'));

const slotKey = (addr, actor) => `${addr}\0${actor ?? ''}`;

/** Apply a `play` message from the server (`{ type: 'play', full?: true, values: [...] }`). */
export function applyPlayMessage(msg) {
  if (!msg || !Array.isArray(msg.values)) return;
  if (msg.full === true) { values.clear(); byThing.clear(); }
  if (msg.names && typeof msg.names === 'object') for (const [id, n] of Object.entries(msg.names)) if (typeof n === 'string') names.set(id, n);
  for (const item of msg.values) {
    if (!item || typeof item.addr !== 'string') continue;
    const key = slotKey(item.addr, item.actor ?? null);
    if (item.deleted === true) {
      values.delete(key); byThing.get(thingOf(item.addr))?.delete(key);
    } else {
      const t = thingOf(item.addr); let of = byThing.get(t); if (!of) byThing.set(t, of = new Set()); of.add(key);
      values.set(key, {
        addr: item.addr,
        value: item.value,
        ...(item.actor ? { actor: item.actor } : {}),
      });
    }
  }
  for (const fn of listeners) {
    try { fn(msg); } catch { }
  }
}

/** Read a play value by address (and optional actor for per: 'person' vars), or undefined if not set. */
export function getPlayValue(addr, actor = null) {
  const entry = values.get(slotKey(addr, actor));
  return entry ? entry.value : undefined;
}

/** The name that came with a value for somebody who may have left (a leaderboard's people), or null. */
export const nameSent = (id) => names.get(id) ?? null;

/** Whether a play value is currently present in the client store. */
export function hasPlayValue(addr, actor = null) {
  return values.has(slotKey(addr, actor));
}

/** Clear all client-side play values (e.g. on world disconnect/switch). */
export function resetPlayValues() {
  values.clear(); names.clear(); byThing.clear();
}

/** Subscribe to incoming play updates. Returns an unsubscribe function. */
export function onPlayChange(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

/** The values held for one thing (or for all), as they came: {addr, value, actor?}. */
export function* playEntries(id = null) {
  if (id === null) { yield* values.values(); return; }
  for (const k of byThing.get(id) ?? []) { const e = values.get(k); if (e) yield e; }
}
