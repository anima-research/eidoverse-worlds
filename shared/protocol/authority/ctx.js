export const CTX = {
  cat: null, through: false, isAnon: () => false, knownId: (_id) => true, nameOf: null, mintW: null,
  work: { left: Infinity, until: Infinity, k: 0 }, forking: false, operator: false,
};
export const UP = {};
export const clockMs = () => globalThis.performance?.now?.() ?? Date.now();
/** Run fn (a durable write) off the request's work clock: its time moves CTX.work.until along with it. */
export function offClock(fn) {
  const work = CTX.work, t0 = clockMs();
  try { return fn(); } finally { work.until += clockMs() - t0; }
}
