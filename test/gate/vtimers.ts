// test/gate/vtimers.ts — a virtual clock for a suite that drives product timers itself: setTimeout, clearTimeout and
// (optionally) performance.now read it once installed, and nothing fires until the suite steps it.
const realSetTimeout = globalThis.setTimeout.bind(globalThis);
const realClearTimeout = globalThis.clearTimeout.bind(globalThis);

export class NeverSettles extends Error {}

type Timer = { at: number; id: number; fn: (...a: unknown[]) => unknown; a: unknown[] };

/** `stallMs`: a real-time watchdog, re-armed at every step; a step that takes longer prints `FAIL <name>: …` and exits 1.
 *  `capMs`: how far one runUntil or drive may move the clock before it gives up. */
export function virtualTimers({ name = "virtual clock", performanceNow = true, stallMs = 3000, capMs = 600_000 } = {}) {
  let now = 0, nextId = 0, step = "installing the clock";
  const timers = new Map<number, Timer>();
  let onStep: () => void = () => {};
  let dog: ReturnType<typeof setTimeout> | null = null;
  const kick = (what: string) => {
    step = what;
    if (dog) realClearTimeout(dog);
    dog = realSetTimeout(() => {
      console.log(`  FAIL ${name}: the test made no progress for ${stallMs} ms of real time. Its last step was ${step}, at virtual time ${now} ms.\n\nHUNG`);
      process.exit(1);
    }, stallMs);
    (dog as { unref?: () => void }).unref?.();
  };
  const drain = async () => { for (let i = 0; i < 3; i++) await new Promise((r) => setImmediate(r)); };
  const settle = async (what: string) => { kick(what); await drain(); onStep(); };

  async function fireNext(end = Infinity): Promise<boolean> {
    let t: Timer | null = null;
    for (const x of timers.values()) if (!t || x.at < t.at || (x.at === t.at && x.id < t.id)) t = x;
    if (!t || t.at > end) return false;
    timers.delete(t.id); now = Math.max(now, t.at);
    t.fn(...t.a);
    await settle(`running a timer due at ${t.at} ms`);
    return true;
  }
  async function until(pred: () => boolean, limit = capMs): Promise<boolean> {
    const end = now + limit;
    await settle("waiting for a condition");
    while (!pred() && await fireNext(end));
    return !!pred();
  }

  return {
    now: () => now,
    pending: () => timers.size,
    install() {
      globalThis.setTimeout = ((fn: Timer["fn"], ms = 0, ...a: unknown[]) => {
        const id = ++nextId; timers.set(id, { at: now + Math.max(0, Number(ms) || 0), id, fn, a }); return id;
      }) as unknown as typeof setTimeout;
      globalThis.clearTimeout = ((id: number) => { timers.delete(id); }) as typeof clearTimeout;
      if (performanceNow) performance.now = () => now;
      kick("a step of the suite's own");
    },
    /** Called after every step, between tasks (a frame sampler hangs here). */
    onStep(fn: () => void) { onStep = fn; },
    /** Moves the clock `ms`: each timer due by then fires in order, with a few real tasks after each for its promise chains. */
    async elapse(ms: number) { const end = now + ms; await settle(`elapsing ${ms} ms`); while (await fireNext(end)); now = end; await settle(`elapsing ${ms} ms`); },
    /** Steps timer by timer until `pred` holds; false when no timer is left or `limit` ms of clock have passed. */
    runUntil: until,
    /** Steps the clock until `p` settles, then returns it; throws NeverSettles when it can't. */
    async drive<T>(p: Promise<T>, what = "A promise"): Promise<T> {
      let done = false; p.then(() => { done = true; }, () => { done = true; });
      if (!await until(() => done)) throw new NeverSettles(`${what} never finished, ${timers.size ? `and was still waiting after ${capMs} ms of virtual time` : "because no timer was left to run"} (virtual time ${now} ms).`);
      return p;
    },
    /** Stops the watchdog (a suite calls this before its summary). */
    stop() { if (dog) realClearTimeout(dog); dog = null; },
  };
}
