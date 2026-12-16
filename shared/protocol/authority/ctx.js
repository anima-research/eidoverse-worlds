export const CTX = {
  cat: null, through: false, isAnon: () => false, knownId: (_id) => true, nameOf: null, mintW: null,
  work: { left: Infinity, until: Infinity, k: 0 }, forking: false, operator: false,
  /** what the request's asker may name (authority.js askerSees): null, or a test of a thing id */
  seen: null,
  /** fresh ids the dispatch swapped in for things the asker can't perceive, to the names they gave (authority.js) */
  alias: null,
  /** the request's verb (a lock's one line to such an asker: refuse.js cantRun) */
  verb: null,
};
export const UP = {};
export const clockMs = () => globalThis.performance?.now?.() ?? Date.now();
/** Run fn (a durable write) off the request's work clock: its time moves CTX.work.until along with it. */
export function offClock(fn) {
  const work = CTX.work; if (work.offClock) return fn();
  const t0 = clockMs(); work.offClock = true;
  try { return fn(); } finally { work.offClock = false; work.until += clockMs() - t0; }
}
