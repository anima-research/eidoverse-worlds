import { envNumber } from "./limits.ts";
export const METER_SCALE = envNumber("EIDO_METER_SCALE", 1, (n) => n >= 1);
/** A time cap × METER_SCALE, kept under its window: a cap past it never refuses (Carbon 12-16, ruling 1). */
export const scaledMs = (ms: number, window: number) => Math.min(ms * METER_SCALE, 0.8 * window);
export const READ = { n: 300, ms: scaledMs(1500, 10_000), window: 10_000 };

/** The authority's own time for one request's reply (server/world-log.ts requestSync sets it; never sent to anyone). */
export const authorityTime = new WeakMap<object, number>();

type Mark = { t: number; ms: number };
class ReadMark implements Mark { t: number; #ms = 0; constructor(t: number, private readonly clock: () => number) { this.t = t; }
  get ms() { return this.#ms; } set ms(v: number) { this.#ms = v; this.t = this.clock(); } }
export function readMeter(limits = READ, clock: () => number = Date.now) {
  const seen = new WeakMap<object, Mark[]>();
  const recent = (who: object, now: number) => { const a = (seen.get(who) ?? []).filter((m) => now - m.t < limits.window); seen.set(who, a); return a; };
  return {
    /** null when this connection may read now, else the refusal to send */
    check(who: object, now: number, { timeOnly = false } = {}) {
      const a = recent(who, now); const ms = a.reduce((s, m) => s + m.ms, 0);
      if (!timeOnly && a.length >= limits.n) return { code: "rate", reason: `this connection has made ${a.length} reads in ${limits.window / 1000} s (at most ${limits.n})`, fix: "slow down: a read answers until something changes (the world's updates arrive on their own)" };
      if (ms >= limits.ms) return { code: "rate", reason: `this connection's ${limits.n === Infinity ? "requests" : "reads"} took ${Math.round(ms)} ms of the server's time in ${limits.window / 1000} s (at most ${limits.ms}; every world shares it)`, fix: "ask about less at once (check {id}, look {limit}), and less often" };
      return null;
    },
    /** count one read as it arrives (a burst is counted before any of it runs); set .ms on the mark when the authority answers */
    record(who: object, now: number): Mark { const m = new ReadMark(now, clock); recent(who, now).push(m); return m; },
  };
}
