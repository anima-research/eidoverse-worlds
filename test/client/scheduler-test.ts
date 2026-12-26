// client/lib/render/scheduler.js — the one loader (TEL0S_NOTES §11.3), tested
// headless: pumping rides queueMicrotask, so Bun drives it without a
// renderer.
//
//   bun test/client/scheduler-test.ts
//
// The load-bearing claims: band priority decides dequeue order (FIFO
// within a band); function priorities are re-read at dequeue; a re-
// scheduled key keeps ONE job and orphans no caller's await; owners
// cancel queued and running work; onIdle observes a band draining and
// never needs a timeout.

import { schedule, cancelOwner, pending, onIdle, loadStats, P } from "../../client/lib/render/scheduler.js";
import { pause, tryUntil } from "../gate/wait.ts";
import { suite } from "../gate/suite.ts";

const S = suite("scheduler");
const check = (name: string, ok: unknown, detail?: unknown) => S.check(name, ok, detail);
const tick = () => new Promise((r) => setImmediate(r));
/** A job whose completion the test holds. */
const gate = () => { let open: () => void; const p = new Promise<void>((r) => { open = r; }); return { open: open!, p }; };
/** Take every slot, so whatever comes next must queue. */
const fill = async (run: () => Promise<void>) => { for (let i = 0; i < loadStats().max; i++) schedule({ key: `block${i}`, priority: P.NEAR, run }); await tick(); };

console.log(`\nscheduler.js — the one loader\n`);

// 1. priority order across bands, FIFO within one
{
  const order: string[] = [];
  const g = gate();
  await fill(() => g.p);
  schedule({ key: "far", priority: P.FAR, run: async () => { order.push("far"); } });
  schedule({ key: "near-a", priority: P.NEAR, run: async () => { order.push("near-a"); } });
  schedule({ key: "visible", priority: P.VISIBLE, run: async () => { order.push("visible"); } });
  schedule({ key: "near-b", priority: P.NEAR, run: async () => { order.push("near-b"); } });
  g.open();
  await tick(); await tick(); await tick();
  check("bands dequeue high-to-low, FIFO within a band",
    order.join(",") === "near-a,near-b,visible,far", order.join(","));
}

// 2. function priority re-read at dequeue
{
  const order: string[] = [];
  const g = gate();
  let hot = false;
  await fill(() => g.p);
  schedule({ key: "steady", priority: P.VISIBLE, run: async () => { order.push("steady"); } });
  schedule({ key: "walker", priority: () => (hot ? P.NEAR : P.FAR), run: async () => { order.push("walker"); } });
  hot = true;                     // the camera moved before a slot freed
  g.open();
  await tick(); await tick(); await tick();
  check("function priority is re-evaluated at dequeue",
    order.join(",") === "walker,steady", order.join(","));
}

// 3. re-scheduling a queued key: one run (the newer), both awaits settle
{
  const g = gate();
  let runs = 0;
  await fill(() => g.p);
  const h1 = schedule({ key: "dup", priority: P.VISIBLE, run: async () => { runs++; return "old"; } });
  const h2 = schedule({ key: "dup", priority: P.FAR, run: async () => { runs++; return "new"; } });
  g.open();
  const [v1, v2] = await Promise.all([h1.done, h2.done]);
  check("deduped key runs once, newer run wins", runs === 1 && v1 === "new" && v2 === "new", `runs=${runs} v1=${v1} v2=${v2}`);
}

// 4. cancelOwner: queued jobs reject, running jobs see their signal
{
  const g = gate();
  let sawAbort = false;
  schedule({ key: "victim-running", owner: "entity:x", priority: P.NEAR,
    run: (signal: AbortSignal) => new Promise<void>((res) => {
      signal.addEventListener("abort", () => { sawAbort = true; res(); });
      g.p.then(res);
    }) });
  await tick();
  const q = schedule({ key: "victim-queued", owner: "entity:x", priority: P.FAR, run: async () => {} });
  let queuedRejected = false;
  q.done.catch(() => { queuedRejected = true; });
  cancelOwner("entity:x");
  g.open();
  await tick(); await tick();
  check("cancelOwner rejects queued work", queuedRejected);
  check("cancelOwner aborts running work's signal", sawAbort);
}

// 5. onIdle observes a band, indifferent to lower bands still queued
{
  const g = gate();
  let idleAt = -1;
  let cosmeticsDone = false;
  schedule({ key: "important", priority: P.NEAR, run: () => g.p });
  schedule({ key: "cosmetic", priority: P.FAR, run: async () => { await pause("a slow cosmetic job", 20); cosmeticsDone = true; } });
  await tick();
  onIdle(() => { idleAt = pending(P.NEAR); }, P.NEAR);
  g.open();
  await tick(); await tick();
  check("onIdle(band) fires when the band drains", idleAt === 0);
  await tryUntil("the cosmetic straggler drains", () => cosmeticsDone, { ms: 2000 });
}

// 6. at most six run at once
{
  const gates = [...Array(7)].map(() => gate());
  for (let i = 0; i < 7; i++) schedule({ key: `cap${i}`, priority: P.NEAR, run: () => gates[i].p });
  await tick();
  const s = loadStats();
  check("seven jobs: six run and one queues", s.running === 6 && s.queued === 1, JSON.stringify(s));
  gates.forEach((g) => g.open());
  await tick(); await tick();
  check("drained clean", pending() === 0, String(pending()));
}

console.log(`\n${S.pass} passed, ${S.fail} failed`);
if (S.fail) process.exit(1);
