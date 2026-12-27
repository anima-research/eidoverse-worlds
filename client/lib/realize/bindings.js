// client/lib/realize/bindings.js — Client-side zero-packet bind:<k> evaluator.
// Evaluates entity & @world bindings on play-overlay updates (`sky`, `environment`, `water` looks,
// `text.text`, `light.{on,intensity,color}`, `render.{visible,offset}`, etc.).

import { evalBindingsFor, applyBindingsToComponents, splitBindField } from '../../../shared/bindings.js';
import { getPlayValue, onPlayChange } from '../play-values.js';

export { evalBindingsFor, applyBindingsToComponents, splitBindField };

const lastApplied = new Map(); // entityId -> Record<field, value>

/** Evaluate all `bind:<k>` components across `@world` and all entities in `st` (0 network packets). */
export function evaluateAllBindings(st, viewerContext = {}, playReader = getPlayValue) {
  const results = new Map();
  if (!st?.entities) return results;
  for (const [id, ent] of Object.entries(st.entities)) {
    if (!ent?.c) continue;
    let hasBind = false;
    for (const k of Object.keys(ent.c)) {
      if (k.startsWith('bind:')) { hasBind = true; break; }
    }
    if (!hasBind) continue;
    const bound = evalBindingsFor(st, playReader, id, viewerContext);
    results.set(id, bound);
    lastApplied.set(id, bound);
  }
  return results;
}

/** Get the last evaluated bound field values for `entityId` (or `{}` if none). */
export function getBoundValues(entityId) {
  return lastApplied.get(entityId) ?? {};
}

/** Clear cached bound values (e.g. on world disconnect/switch). */
export function resetBindingsCache() {
  lastApplied.clear();
}

/** Subscribe to client play-overlay updates and invoke `onUpdate(results)` whenever play values change. */
export function attachBindingsRealizer({ getState, getViewerContext, onUpdate }) {
  return onPlayChange(() => {
    const st = typeof getState === 'function' ? getState() : null;
    if (!st) return;
    const viewerCtx = typeof getViewerContext === 'function' ? getViewerContext() : {};
    const results = evaluateAllBindings(st, viewerCtx, getPlayValue);
    if (results.size > 0) onUpdate?.(results);
  });
}
