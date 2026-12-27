// client/lib/realize/timelines.js — Client-side zero-packet One-Clock timeline:<k> value-track evaluator.

import { evalTimelineValues, timelineTimeAt, evalValueTrack } from '../../../shared/timeline.js';
import { getPlayValue } from '../play-values.js';

export { evalTimelineValues, timelineTimeAt, evalValueTrack };

/** Evaluate all value tracks of all `timeline:<k>` components in `st` at `nowMs` (0 network packets).
 *  Returns `Map<targetEntityId, Record<normalizedField, value>>`. */
export function evaluateAllTimelines(st, nowMs = Date.now(), playReader = getPlayValue) {
  const byTarget = new Map();
  if (!st?.entities) return byTarget;
  for (const [id, ent] of Object.entries(st.entities)) {
    if (!ent?.c) continue;
    for (const [comp, def] of Object.entries(ent.c)) {
      if (!comp.startsWith('timeline:') || !def || typeof def !== 'object') continue;
      const slug = comp.slice(9);
      const clock = playReader(`${id}/timeline:${slug}.clock`, null);
      if (!clock) continue;
      const updates = evalTimelineValues(def, clock, nowMs, id);
      for (const u of updates) {
        let bucket = byTarget.get(u.id);
        if (!bucket) { bucket = {}; byTarget.set(u.id, bucket); }
        bucket[u.field] = u.value;
      }
    }
  }
  return byTarget;
}
