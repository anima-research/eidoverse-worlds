export const DWELL_MS = 300;

/** A tracker. step(key, now) each frame (null: resting on nothing); ripe(now) once the same key has held DWELL_MS. */
export function makeDwell(ms = DWELL_MS) {
  const d = {
    key: null, since: 0, ms,
    step(key, now = performance.now()) { if (key !== d.key) { d.key = key ?? null; d.since = now; } return d; },
    ripe(now = performance.now()) { return d.key != null && now - d.since >= d.ms; },
    /** the key, if ripe — else null */
    ripeKey(now = performance.now()) { return d.ripe(now) ? d.key : null; },
    reset(now = performance.now()) { d.key = null; d.since = now; },
  };
  return d;
}
