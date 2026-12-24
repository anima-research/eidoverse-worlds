// capsule-recovery-test — the capsule is a FLOOR, not a verdict (#196 review B1).
//
// The review's required evidence: a product-path test proving fail → capsule → SAME body recovery,
// including same-path remote reannouncement and authority takeover. Drives the REAL
// client/lib/player/remotes.js (renderer-side imports stubbed; the recovery logic itself is the product).
//
// Run: BUN_RUNTIME_TRANSPILER_CACHE_PATH=0 bun test/client/capsule-recovery-test.mjs
//
// Each of these mutations of the PRODUCT must turn a named check red:
//   remotes.js: never set `r.capsuleFor` on the fallback    → nothing knows a debt is owed
//   remotes.js: `retryBody` body removed (early return)     → the debt is never paid
//   remotes.js: same-path reannounce stops calling retryBody → the reannounce path stays terminal
//   remotes.js: takeover drops `fresh.capsuleFor`            → takeover makes the substitution permanent
//   remotes.js: drop the POST-load `remotes.get(id) !== r`   → a mid-flight body lands on a superseded record
//
// One mutant SURVIVES this suite and is declared, not hidden (RETRY_MAX → 9999, once listed here, is caught by the
// cap section below):
//   • dropping the PRE-load guard (top of the timer) — EQUIV here: every scenario that supersedes
//     during the backoff is caught one line later by the post-load guard, which this suite does bind.
//     It is belt-and-braces against a supersede between timer fire and the first await.
//
// The retry timers run on a virtual clock (remotes.js __setRetryBackoffForTest's timer): `advance(ms)` fires each timer
// due by then, in order, to its end. The shipped backoff is kept, and no row waits on the wall clock.
import { plugin } from 'bun';
import { stubResolve } from '../harness/stub.ts';
import { fileURLToPath } from 'node:url';
const here = (f) => fileURLToPath(new URL(f, import.meta.url));

// One shared control object with the avatar stub (see recovery-avatar-stub.mjs):
//   .failing — whether a real-body load rejects;  .attempts — how many were requested.
const probe = (globalThis.__avatarProbe ||= { failing: true, attempts: 0, made: [], bodies: [] });
probe.reset = () => { probe.failing = true; probe.attempts = 0; probe.made = []; probe.bodies = []; };

plugin({
  name: 'recovery-stubs',
  setup(b) {
    stubResolve(b, /^(\.\.?\/)+core\.js$/, () => ({ path: here('../stubs/core-stub.mjs') }));
    stubResolve(b, /^(\.\.?\/)+(avatar\/)?avatar(-thumbnail)?\.js$/, () => ({ path: here('../stubs/recovery-avatar-stub.mjs') }));
    stubResolve(b, /^(\.\.?\/)+world\.js$/, () => ({ path: here('../stubs/recovery-empty-stub.mjs') }));
    stubResolve(b, /^(\.\.?\/)+(player\/)?occupants\.js$/, () => ({ path: here('../stubs/recovery-empty-stub.mjs') }));
    stubResolve(b, /^(\.\.?\/)+(player\/)?reach-net\.js$/, () => ({ path: here('../stubs/recovery-empty-stub.mjs') }));
    stubResolve(b, /^(\.\.?\/)+(avatar\/)?pose-clips\.js$/, () => ({ path: here('../stubs/recovery-empty-stub.mjs') }));
    stubResolve(b, /wing-presence\.js$/, () => ({ path: here('../stubs/recovery-empty-stub.mjs') }));
    stubResolve(b, /^(\.\.?\/)+(xr\/)?xr-body\.js$/, () => ({ path: here('../stubs/recovery-empty-stub.mjs') }));
    stubResolve(b, /presence-wire\.js$/, () => ({ path: here('../stubs/recovery-empty-stub.mjs') }));
    stubResolve(b, /^(\.\.?\/)+base\.js$/, () => ({ path: here('../stubs/core-stub.mjs') }));
  },
});

const R = await import('../../client/lib/player/remotes.js');
const timers = []; let vnow = 0;
const asked = [];
R.__setRetryBackoffForTest(null, (fn, ms) => { asked.push(ms); timers.push({ at: vnow + ms, fn }); });
/** The virtual clock moves `ms`: each retry timer due by then runs, in order (awaited to its end unless `wait: false`). */
async function advance(ms, { wait = true } = {}) {
  const end = vnow + ms, ran = [];
  for (;;) {
    timers.sort((a, b) => a.at - b.at);
    if (!timers.length || timers[0].at > end) break;
    const t = timers.shift(); vnow = t.at; const p = t.fn(); ran.push(p); if (wait) await p;
  }
  vnow = end; return Promise.all(ran);
}

let pass = 0, fail = 0;
const check = (name, ok, detail = '') => {
  if (ok) { pass++; console.log(`  \x1b[32m✓\x1b[0m ${name}`); }
  else { fail++; console.log(`  \x1b[31m✗\x1b[0m ${name}${detail ? ` — ${detail}` : ''}`); }
};
const PATH = 'eidoverse/assets/vrms/somebody.vrm';

// ---------------------------------------------------------------- the floor
probe.reset();
let r = await R.ensureRemote('alice', PATH);
check('a failed body load leaves a capsule on screen', !!r.avatar?.isCapsule);
check('the record records the debt it still owes (capsuleFor)', r.capsuleFor === PATH);

// ---------------------------------------------------------------- the door back out
// The network comes back. A same-path reannounce is evidence the peer is live.
probe.failing = false;
const before = probe.attempts;
const same = await R.ensureRemote('alice', PATH);
check('a same-path reannounce returns the SAME record (no rebuild)', same === r);
// The retry is SCHEDULED here, not run: it fires after a backoff so a flapping peer cannot
// drive a load per announce. What must be true synchronously is that the record is now armed.
check('…and arms a retry rather than returning the capsule forever',
  r.retrying === true, `retrying=${r.retrying}`);
await advance(400);   // the first backoff
check('the armed retry actually asked for the real body',
  probe.attempts > before, `${probe.attempts - before} attempts`);
check('the real body replaces the capsule once the network recovers',
  r.avatar && !r.avatar.isCapsule, `avatar isCapsule=${r.avatar?.isCapsule}`);
check('the debt is cleared once paid', !r.capsuleFor);

// ---------------------------------------------------------------- takeover pays the debt too
probe.reset();          // failing again
const t0 = await R.ensureRemote('bob', PATH);
check('bob falls back to the capsule', !!t0.avatar?.isCapsule && t0.capsuleFor === PATH);
probe.failing = false;
const t1 = await R.ensureRemote('bob', PATH, { authority: true });
check('an authority takeover produces a FRESH record (identity guard, #97 B2)', t1 !== t0);
check('the takeover carries the debt forward rather than making it permanent',
  t1.capsuleFor === PATH || !t1.avatar?.isCapsule);
await advance(400);
check('the successor ends up in the real body', t1.avatar && !t1.avatar.isCapsule);

// ---------------------------------------------------------------- bounded, not a hot loop
probe.reset();          // failing, and stays failing
const c = await R.ensureRemote('carol', PATH);
check('carol falls back', !!c.avatar?.isCapsule);
const a0 = probe.attempts;
for (let i = 0; i < 8; i++) { await R.ensureRemote('carol', PATH); }
await advance(900);   // retries counted over a fixed window: the first backoff fires, the second (1600) not yet
const spent = probe.attempts - a0;
check('a dead asset costs a bounded number of retries, not one per announce',
  spent > 0 && spent <= 4, `${spent} attempts for 8 announces`);
check('carol keeps the capsule while the asset stays down', !!c.avatar?.isCapsule);

// The CAP itself. Each announce is followed by more than the longest backoff, so the latch has always cleared and the
// cap is the only thing that can stop the climb (with the latch still set, deleting `if (n >= RETRY_MAX) return`
// outright left this suite green: review round 2).
probe.reset();
const cap = await R.ensureRemote('cap', PATH);
check('the capped peer falls back', !!cap.avatar?.isCapsule);
const capStart = probe.attempts;
asked.length = 0;
for (let i = 0; i < 10; i++) { await R.ensureRemote('cap', PATH); await advance(5000); }
const capSpent = probe.attempts - capStart;
check('a dead asset stops at exactly RETRY_MAX fetches, however often it is announced',
  capSpent === 3, `${capSpent} fetches across 10 announces (cap is 3)`);
check('the counter rests at the cap', cap.retries === 3, `retries=${cap.retries}`);
check('the three retries wait the shipped backoff, 400, 1600 then 5000 ms', asked.join() === '400,1600,5000', asked.join());
check('the capped peer keeps the capsule and still knows what it owes',
  !!cap.avatar?.isCapsule && cap.capsuleFor === PATH);

// ---------------------------------------------------------------- the bound must survive TAKEOVER
// The hole between the two scenarios above: `carol` never takes over, and `bob` recovers before his
// takeover, so neither covers a DEAD asset on a FLAPPING peer. A takeover builds a fresh record, and
// if the attempt count does not transplant with the debt, every reconnect re-arms at the shortest
// backoff and the cap is never reached — a bound that any reconnect resets is not a bound.
probe.reset();                               // failing, and stays failing
let fl = await R.ensureRemote('frank', PATH);
check('frank falls back', !!fl.avatar?.isCapsule);
const flStart = probe.attempts;
for (let i = 0; i < 6; i++) {                // six reconnects, each an authority takeover
  fl = await R.ensureRemote('frank', PATH, { authority: true });
  await advance(500);   // past the SHORTEST backoff, so a reset cap would refetch
}
await advance(600);   // the last takeover's backoff has had its time to fire
const flSpent = probe.attempts - flStart;
check('a dead asset on a flapping peer stays bounded across takeovers',
  flSpent <= 4, `${flSpent} fetches across 6 takeovers — the cap resets on reconnect`);
check('the attempt count transplants with the debt',
  (fl.retries ?? 0) >= 3, `retries=${fl.retries}`);

// ---------------------------------------------------------------- generation safety
// A retry in flight must not land on a record that has since been replaced.
probe.reset();
const d0 = await R.ensureRemote('dave', PATH);
check('dave falls back', !!d0.avatar?.isCapsule);
probe.failing = false;
await R.ensureRemote('dave', PATH);                 // schedules a retry on d0
const d1 = await R.ensureRemote('dave', 'other/body.vrm');   // different path → rebuild, d0 superseded
check('a body switch supersedes the pending record', d1 !== d0);
const d0Body = d0.avatar;                       // the capsule the superseded record holds
await advance(700);   // the stale retry has had its time to fire (it must not land)
check('the map still holds the successor', R.remotes.get('dave') === d1);
// The damage a missing identity guard does lands on the SUPERSEDED RECORD, not on the map: the
// stale retry resolves and writes its body into d0, leaving a live avatar nobody owns and nobody
// disposes (the ghost #95 exists to prevent). Assert where the write would land.
check('a stale retry never adopts a body into the superseded record (identity guard held)',
  d0.avatar === d0Body, 'the superseded record adopted a late body — undisposable ghost');
check('…and the successor keeps its own body',
  d1.avatar && d1.avatar !== d0.avatar);

// ---------------------------------------------------------------- superseded MID-LOAD
// The case above is caught by the guard at the top of the timer (the switch happens during the
// backoff). The guard AFTER the await is only reachable when the supersede lands while the body is
// genuinely in flight — hold the load open and switch underneath it.
probe.reset();
const e0 = await R.ensureRemote('erin', PATH);
check('erin falls back', !!e0.avatar?.isCapsule);
const e0Body = e0.avatar;
probe.failing = false;
let release; probe.hold = new Promise((r) => { release = r; });   // the retry's load is held open BEFORE it starts
await R.ensureRemote('erin', PATH);        // arms the retry (fires after the 400ms backoff)
const stale = advance(400, { wait: false });   // the timer fires; its load is now in flight
const e1p = R.ensureRemote('erin', 'other/body.vrm');   // supersede DURING that load (the record is swapped before any await)
release(); probe.hold = null;
await stale; const e1 = await e1p;         // the stale load finishes and is rejected
check('a mid-load switch supersedes the record', e1 !== e0);
check('a mid-flight body is not adopted by the superseded record',
  e0.avatar === e0Body, 'the superseded record adopted a mid-flight body');
// NOT adopted is only half of it: an orphaned body that is never disposed is the undisposable ghost
// #95 exists to prevent — it stays in the scene with no record owning it. Read the flag, or removing
// the `av.dispose()` leaves this suite green (found in review, 2026-09-19).
// The STALE body is the one the retry loaded, not the newest: the successor loads its own right
// after, so `.at(-1)` would read e1's live body and assert the opposite of the intent (measured).
const staleBody = probe.bodies.find((b) => b !== e1.avatar);
check('the retry did load a body for the superseded record', !!staleBody);
check('…and that body is DISPOSED rather than left in the scene',
  staleBody?.disposed === true, `stale body disposed=${staleBody?.disposed}`);
check('…while the successor keeps its own body undisposed',
  e1.avatar?.disposed === false);
check('the successor is unharmed by the stale completion',
  R.remotes.get('erin') === e1);

console.log(`\n${pass}/${pass + fail} passed`);
process.exit(fail ? 1 : 0);
