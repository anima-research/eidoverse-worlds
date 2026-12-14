// test/harness/fake-clock.ts — controllable performance.now() and/or Date.now() with guaranteed restoration.
// Each clock spec is a number (fixed & steppable via set/advance), true (frozen at current reading), or (realNow) => ms.
export type ClockSpec = number | true | ((realNow: () => number) => number);
export type FakeClockOpts = { perf?: ClockSpec; date?: ClockSpec };
export type FakeClock = {
  now: () => number;
  perf: () => number;
  date: () => number;
  set: (ms: number, opts?: { perf?: number; date?: number }) => void;
  advance: (ms: number) => void;
  restore: () => void;
};

export function fakeClock(opts: FakeClockOpts | number = {}): FakeClock {
  const cfg: FakeClockOpts = typeof opts === "number" ? { perf: opts } : opts.perf === undefined && opts.date === undefined ? { perf: true } : opts;
  const perfObj = globalThis.performance;
  const origPerfDesc = Object.getOwnPropertyDescriptor(perfObj, "now");
  const origDateDesc = Object.getOwnPropertyDescriptor(Date, "now");
  const realPerf = perfObj.now, realPerfBound = realPerf.bind(perfObj), realDate = Date.now;
  let perfVal = typeof cfg.perf === "number" ? cfg.perf : cfg.perf === true ? realPerfBound() : 0;
  let dateVal = typeof cfg.date === "number" ? cfg.date : cfg.date === true ? realDate() : 0;
  const patchPerf = cfg.perf !== undefined, patchDate = cfg.date !== undefined;
  const perfFn = typeof cfg.perf === "function" ? () => (cfg.perf as (r: () => number) => number)(realPerfBound) : () => perfVal;
  const dateFn = typeof cfg.date === "function" ? () => (cfg.date as (r: () => number) => number)(realDate) : () => dateVal;
  if (patchPerf) Object.defineProperty(perfObj, "now", { value: perfFn, configurable: true, writable: true });
  if (patchDate) Object.defineProperty(Date, "now", { value: dateFn, configurable: true, writable: true });
  let restored = false;
  return {
    now: () => (patchPerf ? perfFn() : dateFn()),
    perf: () => (patchPerf ? perfFn() : realPerfBound()),
    date: () => (patchDate ? dateFn() : realDate()),
    set(ms, o) {
      if (patchPerf && typeof cfg.perf !== "function") perfVal = o?.perf ?? ms;
      if (patchDate && typeof cfg.date !== "function") dateVal = o?.date ?? ms;
    },
    advance(ms) {
      if (patchPerf && typeof cfg.perf !== "function") perfVal += ms;
      if (patchDate && typeof cfg.date !== "function") dateVal += ms;
    },
    restore() {
      if (restored) return;
      restored = true;
      if (patchPerf) {
        if (origPerfDesc) Object.defineProperty(perfObj, "now", origPerfDesc);
        else delete (perfObj as Record<string, unknown>).now;
      }
      if (patchDate) {
        if (origDateDesc) Object.defineProperty(Date, "now", origDateDesc);
        else Object.defineProperty(Date, "now", { value: realDate, configurable: true, writable: true });
      }
    },
  };
}

/** Run `fn(clock)` with a fake clock installed, always restoring on return, throw, or rejection. */
export function withFakeClock<T>(opts: FakeClockOpts | number, fn: (clock: FakeClock) => T): T {
  const c = fakeClock(opts);
  try {
    const out = fn(c);
    if (out && typeof (out as PromiseLike<unknown>).then === "function") {
      return (out as unknown as Promise<unknown>).finally(() => c.restore()) as unknown as T;
    }
    c.restore();
    return out;
  } catch (e) {
    c.restore();
    throw e;
  }
}
