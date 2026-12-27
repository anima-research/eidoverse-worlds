// client/lib/play-values.js — client-side store for server-pushed `{ type: "play", full?, values }` frames.

const values = new Map();
const listeners = new Set();

const slotKey = (addr, actor) => `${addr}\0${actor ?? ''}`;

/** Apply a `play` message from the server (`{ type: 'play', full?: true, values: [...] }`). */
export function applyPlayMessage(msg) {
  if (!msg || !Array.isArray(msg.values)) return;
  if (msg.full === true) values.clear();
  for (const item of msg.values) {
    if (!item || typeof item.addr !== 'string') continue;
    const key = slotKey(item.addr, item.actor ?? null);
    if (item.deleted === true) {
      values.delete(key);
    } else {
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

/** Whether a play value is currently present in the client store. */
export function hasPlayValue(addr, actor = null) {
  return values.has(slotKey(addr, actor));
}

/** Clear all client-side play values (e.g. on world disconnect/switch). */
export function resetPlayValues() {
  values.clear();
}

/** Subscribe to incoming play updates. Returns an unsubscribe function. */
export function onPlayChange(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}
