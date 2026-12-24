export const CTX = {
  cat: null, through: false, isAnon: () => false, knownId: (_id) => true, nameOf: null, mintW: null,
  work: { left: Infinity, until: Infinity, k: 0 }, forking: false, operator: false,
  /** what the request's asker may name (authority.js askerSees): null, or a test of a thing id */
  seen: null,
  /** fresh ids the dispatch swapped in for things the asker can't perceive, to the names they gave (authority.js) */
  alias: null,
};
export const UP = {};
export const clockMs = () => globalThis.performance?.now?.() ?? Date.now();
/** The time durable writes have waited on the disk so far, in ms (a running sum): the busy meter bills the authority's time
 *  less this (server/world-log.ts requestSync), as the work clock does, so a slow fsync is never billed as work (Carbon r3 MUST 2). */
export const DISK = { ms: 0 };
/** Run fn (a durable write) off the request's work clock: its time moves CTX.work.until along with it. `disk` false: not a
 *  disk wait (a script's run, which DUTY meters), so it stays on the busy meter. */
export function offClock(fn, disk = true) {
  const work = CTX.work; if (work.offClock) return fn();
  const t0 = clockMs(); work.offClock = true;
  try { return fn(); } finally { const ms = clockMs() - t0; work.offClock = false; work.until += ms; if (disk) DISK.ms += ms; }
}
