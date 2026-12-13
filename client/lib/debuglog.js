const RING = 5;
const topics = new Map();

export function why(topic, msg) {
  let ring = topics.get(topic);
  if (!ring) { ring = []; topics.set(topic, ring); }
  ring.push({ t: Date.now(), msg: String(msg) });
  if (ring.length > RING) ring.shift();
}

/** The most recent narration for a topic, or a fixed absent-marker, so a probe can tell a real message from silence.
 *  A quiet subsystem and an unknown topic read the same: no registry of topics exists to tell them apart. */
export function lastWhy(topic) {
  const ring = topics.get(topic);
  return ring?.length ? ring[ring.length - 1].msg : '(nothing logged)';
}

if (typeof window !== 'undefined') {
  window.__why = (topic) => {
    if (!topic) return [...topics.keys()];
    const now = Date.now();
    return (topics.get(topic) ?? []).map((e) => `${((now - e.t) / 1000).toFixed(1)}s ago: ${e.msg}`);
  };
}
