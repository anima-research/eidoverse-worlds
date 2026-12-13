export const REDIAL = Object.freeze({ first: 1200, ceiling: 60000, full: 5000 });

export function redialer(R = REDIAL) {
  let n = 0;
  return {
    /** The next wait, ms. `floor`: the least it may be; `rand`: [0, 1) (Math.random). */
    next(floor = 0, rand = Math.random) {
      const lo = Math.min(R.ceiling, Math.max(0, floor)), hi = Math.min(R.ceiling, Math.max(R.first, lo) * 2 ** Math.min(n, 30));
      n++;
      return Math.round(lo + (hi - lo) * Math.min(1, Math.max(0, rand())));
    },
    /** A join was accepted: the next drop starts over. */
    reset() { n = 0; },
    get tries() { return n; },
  };
}
