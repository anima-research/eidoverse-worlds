/** Central registry of active visual/shader simplifications (sky fallbacks, shader-budget stand-ins,
 *  governor frame-budget cuts). Pure leaf module (no DOM or window globals): every cut writes here,
 *  and the single "shaders simplified" chip reads only this list. */
const cuts = new Map();
const listeners = new Set();

function notify() {
  for (const fn of listeners) {
    try { fn(); } catch { }
  }
}

export function onSimplifiedChange(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function reportSimplified(id, { what, why }) {
  if (!id || !what || !why) return;
  const prev = cuts.get(id);
  if (prev && prev.what === what && prev.why === why) return;
  cuts.set(id, { id, what, why });
  notify();
}

export function clearSimplified(id) {
  if (!cuts.delete(id)) return;
  notify();
}

export function clearSimplifiedPrefix(prefix) {
  let changed = false;
  for (const id of [...cuts.keys()]) {
    if (id.startsWith(prefix)) { cuts.delete(id); changed = true; }
  }
  if (changed) notify();
}

export const simplifiedCuts = () => [...cuts.values()];

/** Pure builder for the single "shaders simplified" chip, or null when nothing is cut or the chip is dismissed.
 *  Short user words only (one line per cut: "<what> — <why>"), no KB figures or engine internals. */
export function graphicsNotice({ cuts: list = simplifiedCuts(), dismissed = new Set() } = {}) {
  if (!Array.isArray(list) || list.length === 0) return null;
  if (dismissed.has('simplified')) return null;
  const lines = list.map((c) => `${c.what} — ${c.why}`);
  return {
    id: 'simplified',
    label: 'shaders simplified',
    title: 'Shaders simplified',
    lines,
    body: lines.join('\n'),
    dismissAs: ['simplified'],
  };
}
