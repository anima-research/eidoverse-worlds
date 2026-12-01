/** Priority bands. FIFO within a band; a function priority is re-read at
 *  dequeue so "near" can follow the camera without rescheduling. */
export const P = Object.freeze({
  BODY_SELF: 100,
  BODY: 80,
  NEAR: 60,
  VISIBLE: 40,
  FAR: 20,
  COSMETIC: 10,
});

const LANES = { net: { max: 6, running: 0 }, cpu: { max: 2, running: 0 }, gpu: { max: 2, running: 0 } };

const queued = new Map();
const running = new Map();
const idleWaiters = [];
let pumping = false;

const prioOf = (job) => (typeof job.priority === 'function' ? Number(job.priority()) || 0 : job.priority ?? 0);

/** Schedule work. Returns {cancel(), done}. Re-scheduling a queued key keeps
 *  ONE job at the higher of the two priorities (a number from then: a function
 *  priority is no longer re-read), with the newer run; a key
 *  currently running finishes, and the new job queues behind it. */
export function schedule({ key, owner = null, lane = 'cpu', priority = P.VISIBLE, run }) {
  if (!LANES[lane]) throw new Error(`[scheduler] unknown lane "${lane}"`);
  if (typeof run !== 'function') throw new Error('[scheduler] run must be a function');
  key ??= `anon-${Math.random().toString(36).slice(2)}`;

  const prev = queued.get(key);
  const job = {
    key, owner, lane, priority, run,
    ctrl: new AbortController(),
    seq: nextSeq++,
    resolve: null, reject: null,
  };
  job.done = new Promise((res, rej) => { job.resolve = res; job.reject = rej; });
  job.done.catch(() => {});

  if (prev) {
    job.priority = Math.max(prioOf(prev), prioOf(job));
    job.done.then(prev.resolve, prev.reject);
  }
  queued.set(key, job);
  pump();
  return { cancel: () => cancelJob(job, 'cancelled'), done: job.done };
}

let nextSeq = 1;

function cancelJob(job, why) {
  if (queued.get(job.key) === job) {
    queued.delete(job.key);
    job.reject(new DOMException(why, 'AbortError'));
    settleIdle();
    return;
  }
  if (running.get(job.key) === job) job.ctrl.abort(why);
}

/** Cancel everything under an owner — entity removed, world switched. */
export function cancelOwner(owner) {
  for (const job of [...queued.values()]) if (job.owner === owner) cancelJob(job, `owner ${owner} cancelled`);
  for (const job of [...running.values()]) if (job.owner === owner) job.ctrl.abort(`owner ${owner} cancelled`);
}

/** Outstanding jobs at or above a band (queued + running). The curtain
 *  asks pending(P.FAR) === 0 (main.js checkReady); the loading tray reads the rest. */
export function pending(minPriority = -Infinity) {
  let n = 0;
  for (const j of queued.values()) if (prioOf(j) >= minPriority) n++;
  for (const j of running.values()) if (prioOf(j) >= minPriority) n++;
  return n;
}

/** Calls fn once when everything at or above the band has drained (on a microtask if already idle); returns nothing. */
export function onIdle(fn, minPriority = -Infinity) {
  if (pending(minPriority) === 0) { queueMicrotask(fn); return; }
  idleWaiters.push({ fn, minPriority });
}

function settleIdle() {
  for (let i = idleWaiters.length - 1; i >= 0; i--) {
    if (pending(idleWaiters[i].minPriority) === 0) {
      const { fn } = idleWaiters.splice(i, 1)[0];
      queueMicrotask(fn);
    }
  }
}

function pump() {
  if (pumping) return;
  pumping = true;
  queueMicrotask(() => {
    pumping = false;
    for (const lane of Object.keys(LANES)) {
      const L = LANES[lane];
      while (L.running < L.max) {
        const job = takeBest(lane);
        if (!job) break;
        start(L, job);
      }
    }
  });
}

function takeBest(lane) {
  let best = null;
  for (const job of queued.values()) {
    if (job.lane !== lane) continue;
    if (running.has(job.key)) continue;
    if (!best || prioOf(job) > prioOf(best) || (prioOf(job) === prioOf(best) && job.seq < best.seq)) best = job;
  }
  if (best) queued.delete(best.key);
  return best;
}

function start(L, job) {
  L.running++;
  running.set(job.key, job);
  Promise.resolve()
    .then(() => job.run(job.ctrl.signal))
    .then(job.resolve, job.reject)
    .finally(() => {
      L.running--;
      running.delete(job.key);
      settleIdle();
      pump();
    });
}

/** Test/debug introspection — counts only, never the jobs. */
export function laneStats() {
  const out = {};
  for (const [name, L] of Object.entries(LANES)) {
    let q = 0;
    for (const j of queued.values()) if (j.lane === name) q++;
    out[name] = { running: L.running, queued: q, max: L.max };
  }
  return out;
}
