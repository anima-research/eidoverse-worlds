// bun test/client/xr-entry-effects-test.mjs — the ENTRY EFFECT OWNER, executed, not source-checked.
//
// WHY THIS EXISTS. A mutated xr.js where every busy verdict entered the retry branch, including give-up:
//     if (true) { // MUTANT: every busy verdict retries
// still passed the policy's own test, which checked the WIRING with regexes.
//
// This suite imports client/lib/xr/xr-entry-effects.js — the same module xr.js imports — and runs it
// with fake timers. Breaking the scheduling breaks this.
import { makeEntryEffects, handleEntryFailure } from '../../client/lib/xr/xr-entry-effects.js';
import { decideEntryFailure, retryIsCurrent, BUSY_RETRY_MS } from '../../client/lib/xr/xr-entry-policy.js';
import { makeSessionAsk, ANSWER_MS } from '../../client/lib/xr/xr-entry-wait.js';
import { readFileSync } from 'node:fs';
import { suite } from "../gate/suite.ts";

const S = suite("xr-entry-effects");
const check = (n, ok, extra) => S.check(n, ok, extra);

// a fake clock: timers fire only when we say so, so "1.5 s later" is a function call
function rig() {
  const log = { tee: [], toast: [], enters: [], absent: [] };
  let seq = 0; const timers = new Map();
  const eff = makeEntryEffects({
    setTimer: (fn, ms) => { const id = ++seq; timers.set(id, { fn, ms }); return id; },
    clearTimer: (id) => timers.delete(id),
    tee: (m) => log.tee.push(m), toast: (m, k) => log.toast.push([m, k]),
    enter: (o) => log.enters.push(o), markAbsent: (v) => log.absent.push(v),
  });
  return { eff, log, timers,
    fire: () => { const live = [...timers.entries()]; timers.clear(); live.forEach(([, t]) => t.fn()); return live.length; } };
}
const busy = () => Object.assign(new Error('there is already an active, immersive XRSession'), { name: 'InvalidStateError' });
const noDev = () => Object.assign(new Error('no XR device found'), { name: 'NotFoundError' });
const weird = () => Object.assign(new Error('something else entirely'), { name: 'DataError' });
// the REAL policy drives the effects, so the two are bound end to end
const onBusy = (isRetry) => decideEntryFailure(busy(), { isRetry, gpu: false });

// ── 0. the policy's own verdicts (xr-entry-policy.js), the rows §1–4 don't already prove through the effects. Mutations
// that turn a row red: busy detection drops the message test · absent detection dropped (either arm) · the gpu branch
// moved AFTER the absent branch · retryIsCurrent `===` → `!==` or ignoring null
console.log('\n— 0. the policy, on its own —');
{
  const notSupported = () => Object.assign(new Error('immersive-vr not supported'), { name: 'NotSupportedError' });
  const first = decideEntryFailure(busy(), { isRetry: false });
  check('a busy retry waits 1.5 s, not immediately', first.delayMs === 1500 && BUSY_RETRY_MS === 1500, `delayMs=${first.delayMs}`);
  check('…and says so', /retrying/i.test(first.toast ?? ''));
  const second = decideEntryFailure(busy(), { isRetry: true });
  check('giving up tells the user what to do about it', /another tab|click the visor/i.test(second.toast ?? ''), second.toast ?? 'no toast');
  check('…and does not mark the headset absent (it is held, not missing)', second.markAbsent === false);
  // the name alone must not be the busy test: an InvalidStateError for any other reason is not retried
  const otherInvalid = Object.assign(new Error('The renderer is in an invalid state'), { name: 'InvalidStateError' });
  const v = decideEntryFailure(otherInvalid, { isRetry: false });
  check('an InvalidStateError that is not "already an active" is NOT retried', v.action !== 'retry-once' && v.retry === false, `action=${v.action}`);
  const alreadyOther = Object.assign(new Error('the renderer is already reserved for something else'), { name: 'InvalidStateError' });
  check('an InvalidStateError that says "already" but not "already an active" is NOT busy',
    decideEntryFailure(alreadyOther, { isRetry: false }).action === 'surface', decideEntryFailure(alreadyOther, { isRetry: false }).action);
  const b = decideEntryFailure(notSupported(), { isRetry: false });
  check('not supported: absent, no retry', b.action === 'absent' && b.retry === false);
  // each arm of isAbsent on its own (#197 review 09-20): a fixture matching both name and message masks either arm
  check('an absent-shaped MESSAGE is absent even under a generic error name',
    decideEntryFailure(Object.assign(new Error('no XR runtime available'), { name: 'Error' }), { isRetry: false }).action === 'absent');
  for (const name of ['NotSupportedError', 'NotFoundError'])
    check(`an absent NAME is absent even when the message says nothing (${name})`, decideEntryFailure(Object.assign(new Error('nope'), { name }), { isRetry: false }).action === 'absent');
  check('an unknown error carries no invented toast', decideEntryFailure(weird(), { isRetry: false }).toast === null);
  const gBusy = decideEntryFailure(busy(), { isRetry: false, gpu: true });
  check('a BUSY session on WebGPU still retries — busy outranks the backend', gBusy.action === 'retry-once', `action=${gBusy.action}`);
  // gpu before absent: 'webgpu' is a REQUIRED feature, refused with NotSupportedError, so absent-first marks a present headset absent
  for (const [label, err] of [['NotFoundError', noDev()], ['NotSupportedError', notSupported()]]) {
    const ga = decideEntryFailure(err, { isRetry: false, gpu: true });
    check(`a WebGPU refusal reloads even when the error is absent-shaped (${label})`, ga.action === 'reload-webgl', `action=${ga.action}`);
    check(`…and does NOT mark a present headset absent (${label})`, ga.markAbsent === false);
  }
  check('a retry armed by this intent is current', retryIsCurrent(4, 4) === true);
  check('a retry armed by an OLDER intent is stale (a later click supersedes it)', retryIsCurrent(3, 4) === false);
  check('no pending retry is never current', retryIsCurrent(null, 4) === false);
  check('…not even against a null intent', retryIsCurrent(null, null) === false);
}

console.log('\n— 1. exactly one automatic retry per entry intent (the reviewer’s mutation) —');
{
  const { eff, log, fire, timers } = rig();
  check('a first busy failure schedules exactly one delayed retry',
    eff.apply(onBusy(false), { intent: 101 }) === 'retried' && eff.hasPending);
  // THE BACKOFF VALUE, not merely that a timer exists (mutation sweep: `}, 0)` survived green —
  // the rig recorded `ms` and nothing ever read it, so an immediate re-request loop, the exact thing
  // the backoff prevents, was invisible).
  check('the timer is armed with the POLICY’s delay, not zero or a literal',
    [...timers.values()][0].ms === BUSY_RETRY_MS, `ms=${[...timers.values()][0]?.ms}`);
  const fired = fire();
  check('…and the timer, when it fires, re-enters carrying its intent',
    fired === 1 && log.enters.length === 1 && log.enters[0].retryOf === 101, JSON.stringify(log.enters));
  check('…and clears its own pending bookkeeping', eff.pendingFor === null && !eff.hasPending);
  // the retry's own failure is the SECOND one on this intent
  const second = eff.apply(onBusy(true), { intent: 101 });
  check('the SECOND busy failure on the same intent gives up', second === 'gave-up', `got ${second}`);
  check('…and schedules NOTHING (the mutation that kept the old suite green)', !eff.hasPending);
  check('…and says so out loud, once', log.toast.filter(([, k]) => k === 'warn').length === 1);
}

console.log('\n— 2. a stale callback can never request a session —');
{
  const { eff, log, fire, timers } = rig();
  eff.apply(onBusy(false), { intent: 101 });
  eff.apply(onBusy(false), { intent: 102 });          // a NEW click supersedes the first
  check('a newer entry intent takes ownership of the pending retry', eff.pendingFor === 102);
  // THE OLD TIMER MUST BE CLEARED, not merely out-voted by the intent guard (mutation sweep:
  // dropping cancel() survived, because the guard suppressed the stale entry while the timer leaked).
  check('…and the superseded timer is CLEARED, not left to fire and no-op', timers.size === 1, `${timers.size} timers live`);
  fire();
  check('only ONE re-entry happens, and it belongs to the newer intent',
    log.enters.length === 1 && log.enters[0].retryOf === 102, JSON.stringify(log.enters));
}
{
  const { eff, log, fire } = rig();
  eff.apply(onBusy(false), { intent: 101 });
  eff.cancel('leave');                                // leaveVR's path
  check('cancel clears the pending flag', !eff.hasPending && eff.pendingFor === null);
  check('…and a fired stale timer requests nothing', fire() === 0 && log.enters.length === 0);
}
{
  // the nastiest ordering: the timer fires but a newer intent took over in between
  const { eff, log } = rig();
  const captured = [];   // keep EVERY scheduled callback, so intent 1's can fire after intent 2 exists
  const eff2 = makeEntryEffects({
    setTimer: (fn) => { captured.push(fn); return captured.length; }, clearTimer: () => {},
    tee: (m) => log.tee.push(m), toast: () => {}, enter: (o) => log.enters.push(o), markAbsent: () => {},
  });
  eff2.apply(onBusy(false), { intent: 101 });
  eff2.apply(onBusy(false), { intent: 102 });   // intent 2 now owns it
  captured[0]();                               // intent 1's timer fires late — it must NOT enter
  check('a late timer from a superseded intent drops instead of entering',
    log.enters.length === 0, JSON.stringify(log.enters));
  check('…and says why', log.tee.some((m) => /dropped/.test(m)));
}

console.log('\n— 3. an explicit click after give-up starts a fresh budget —');
{
  const { eff, log, fire } = rig();
  eff.apply(onBusy(false), { intent: 101 }); fire();
  eff.apply(onBusy(true), { intent: 101 });                 // gave up
  const again = eff.apply(onBusy(false), { intent: 102 });  // the user clicks the visor again
  check('a new click retries again (retryOf is null, so it is a first failure)', again === 'retried');
  check('…and it is the new intent that owns it', eff.pendingFor === 102);
  fire();
  check('…and it re-enters once more', log.enters.length === 2);
}

console.log('\n— 4. the other three verdicts are ACTED ON, not just decided —');
{
  const { eff, log } = rig();
  const err = noDev();
  check('an absent verdict marks the headset absent',
    eff.apply(decideEntryFailure(err, { gpu: false }), { intent: 1, error: err }) === 'absent' && log.absent[0] === true);
  check('…and carries the policy’s wording onto the error for the outer catch',
    /no headset detected/.test(err.userMessage ?? ''));
  const e2 = weird();
  check('a WebGPU refusal reloads and does NOT mark absent',
    eff.apply(decideEntryFailure(e2, { gpu: true }), { intent: 1, error: e2 }) === 'reload' && log.absent.length === 1);
  // …AND SAYS SO. The suite pinned that xr.js must not re-emit this toast, but never that it is
  // emitted at all — so deleting it from the owner passed, and the page reloaded with NO explanation.
  check('…and the user is TOLD why the page is about to reload',
    log.toast.some(([m, k]) => k === 'info' && /webgl/i.test(m ?? '')), JSON.stringify(log.toast));
  const e3 = weird();
  check('an unknown error on WebGL surfaces', eff.apply(decideEntryFailure(e3, { gpu: false }), { intent: 1, error: e3 }) === 'surface');
  check('…and surfacing schedules nothing', !eff.hasPending);
  // hasPending reads the TIMER (leaveVR gates on it). A superseded intent's callback that runs late
  // nulls only its own handle, so the newer retry stays pending and a leave still cancels it (below).
  { const { eff: e2, fire: f2, timers } = rig();
    e2.apply(onBusy(false), { intent: 101 });
    check('hasPending is true while a timer is armed', e2.hasPending === true);
    e2.apply(onBusy(false), { intent: 102 });     // intent 2 supersedes; its timer is now the live one
    f2();                                        // it fires and re-enters, clearing the timer
    check('after the live retry fires, no timer is pending', e2.hasPending === false && timers.size === 0);
    e2.apply(onBusy(false), { intent: 103 });
    e2.cancel('leave');                          // cancel clears the timer AND the intent
    check('…and a cancel leaves nothing pending', e2.hasPending === false && e2.pendingFor === null); }
  { // a superseded intent's callback, run late anyway, is not the live timer: it must not forget 102's (G2-051)
    const { eff: e3, timers, log: l3 } = rig();
    e3.apply(onBusy(false), { intent: 101 });
    const stale = [...timers.values()][0].fn;
    e3.apply(onBusy(false), { intent: 102 });   // supersedes 101
    stale();                                    // 101's callback: dropped, and 102's timer is still the live one
    check('a stale retry callback leaves the newer retry pending (it nulls only its own timer)',
      e3.hasPending === true && e3.pendingFor === 102 && l3.enters.length === 0, `hasPending=${e3.hasPending} pendingFor=${e3.pendingFor} enters=${l3.enters.length}`);
    e3.cancel('leave');                         // so a leave still clears the newer timer
    check('…and a leave after it cancels the newer retry', timers.size === 0 && e3.hasPending === false, `timers=${timers.size}`); }
}

console.log('\n— 5. THE SEAM, executed: decide → act → what the caller must do —');
{
  // handleEntryFailure IS the catch body. The round-three mutation rewrote the shipping line as
  //   const did = false ? entryEffects.apply(...) : 'surface';
  // keeping the text for every regex while disabling retry, absence and reload. These rows run the seam itself;
  // a rewrite around its call can still pass the wiring regexes (the PRODUCT rows below), and xr-lifecycle-probe.mjs (mutation 1)
  // is what catches that in the shipping xr.js.
  const mk = () => { const r = rig(); return { ...r,
    run: (error, { intent = 101, retryOf = null, gpu = false } = {}) =>
      handleEntryFailure({ effects: r.eff, decide: decideEntryFailure, error, intent, retryOf, gpu }) }; };

  { const r = mk(); const out = r.run(busy());
    check('a first busy failure is HANDLED (the caller returns) and a retry is armed',
      out === 'handled' && r.eff.hasPending, `returned ${out}`);
    check('…with the policy’s backoff', [...r.timers.values()][0].ms === BUSY_RETRY_MS); }

  { const r = mk(); r.run(busy(), { intent: 101 });
    r.fire();   // the retry fires and re-enters; its own failure is the SECOND one on this intent
    const armedBefore = r.timers.size;
    const out = r.run(busy(), { intent: 101, retryOf: 101 });
    check('the retry’s own failure gives up rather than scheduling again',
      out === 'handled' && r.timers.size === armedBefore && !r.eff.hasPending,
      `returned ${out}, timers ${armedBefore} → ${r.timers.size}`);
    check('…and told the user once', r.log.toast.filter(([, k]) => k === 'warn').length === 1); }

  { const r = mk(); const err = noDev(); const out = r.run(err);
    check('a missing headset is THROWN to the outer catch', out === 'throw', `returned ${out}`);
    check('…after being marked absent', r.log.absent[0] === true);
    check('…and carries the policy’s wording', /no headset detected/.test(err.userMessage ?? '')); }

  { const r = mk(); const out = r.run(weird(), { gpu: true });
    check('a WebGPU refusal asks the caller to RELOAD (it owns `location`)', out === 'reload', `returned ${out}`);
    check('…and the user was told why', r.log.toast.some(([m, k]) => k === 'info' && /webgl/i.test(m ?? ''))); }

  { const r = mk(); const out = r.run(weird());
    check('an unknown error on WebGL is thrown, not swallowed', out === 'throw', `returned ${out}`);
    check('…and nothing was scheduled', !r.eff.hasPending); }

  { // THE ARGUMENT CONSTRUCTION the reviewer's other mutation targeted: retryOf → isRetry
    const r = mk(); const first = r.run(busy(), { intent: 101, retryOf: null });
    const r2 = mk(); const asRetry = r2.run(busy(), { intent: 101, retryOf: 101 });
    check('retryOf is what distinguishes a first failure from a retry’s failure',
      first === 'handled' && r.eff.hasPending && asRetry === 'handled' && !r2.eff.hasPending,
      `first pending=${r.eff.hasPending} retry pending=${r2.eff.hasPending}`); }
}

console.log('\n— 5b. a browser that never answers the request, or answers late —');
{
  const turn = () => new Promise((r) => setImmediate(r));
  const mk = () => {
    const w = { asks: 0, questions: 0, closed: 0, unwanted: [], waits: [], done: undefined };
    w.ask = makeSessionAsk({
      request: () => { w.asks++; return new Promise((ok, no) => { w.answer = ok; w.refuse = no; }); },
      stillWaiting: () => { w.questions++; return new Promise((r) => { w.say = r; }); },
      stopAsking: () => { w.closed++; }, unwanted: (s) => w.unwanted.push(s),
      setTimer: (fn, ms) => { w.waits.push(ms); w.late = fn; return fn; }, clearTimer: () => {},
    });
    w.go = () => { w.done = undefined; w.ask({}).then((s) => { w.done = s; }, (e) => { w.done = e.message; }); return turn(); };
    return w;
  };
  { const w = mk(); await w.go(); w.late(); await turn();
    check('no answer in 15 s: the person is asked, once', ANSWER_MS === 15000 && w.waits[0] === ANSWER_MS && w.questions === 1 && w.done === undefined, JSON.stringify(w));
    w.say(true); await turn(); w.late(); await turn();
    check('keep waiting: asked again after another 15 s, on the same request (the browser refuses a second)', w.questions === 2 && w.asks === 1, JSON.stringify(w));
    w.answer('S'); await turn();
    check('an answer with the question still up takes the question down and goes in', w.done === 'S' && w.closed === 1 && !w.unwanted.length, JSON.stringify(w)); }
  { const w = mk(); await w.go(); w.late(); await turn(); w.say(false); await turn();
    check('carry on without VR: the entry is over', w.done === null, String(w.done));
    await w.go(); w.answer('S'); await turn();
    check('…asked for again while the request is still out: it is that request that goes in', w.done === 'S' && w.asks === 1 && !w.unwanted.length, JSON.stringify(w)); }
  { const w = mk(); await w.go(); w.late(); await turn(); w.say(false); await turn(); w.answer('S'); await turn();
    check('a session granted after they carried on is handed back to be ended, never left live and never entered', w.unwanted[0] === 'S' && w.done === null, JSON.stringify(w));
    await w.go(); check('…and the next click asks afresh', w.asks === 2);
    w.refuse(new Error('no')); await turn(); check('a refusal is still the browser\'s own error', w.done === 'no', String(w.done)); }
}

console.log('\n— 6. The product itself uses this owner, so this tests the wiring that the reviewer broke —');
{
  const xr = readFileSync(new URL('../../client/lib/xr/xr.js', import.meta.url), 'utf8');
  check('xr.js imports the effect owner and the seam',
    /import \{ makeEntryEffects, handleEntryFailure \} from '\.\/xr-entry-effects\.js'/.test(xr));
  check('xr.js asks for its session through the wait (5b), nowhere else', /const got = await askSession\(/.test(xr) && (xr.match(/requestSession\(/g) ?? []).length === 1);
  check('xr.js constructs it with real timers', /makeEntryEffects\(\{[\s\S]*?setTimeout/.test(xr));
  check('the entry catch delegates through the tested seam',
    /handleEntryFailure\(\{ effects: entryEffects, decide: decideEntryFailure,/.test(xr));
  check('…and obeys its instruction rather than re-deriving one',
    /if \(next === 'handled'\) return;/.test(xr) && /if \(next === 'throw'\) throw e;/.test(xr));
  check('NO setTimeout survives in the entry catch path', !/busyTimer = setTimeout/.test(xr));
  // THE SEAM (agent review): apply() already tees and toasts for 'reload-webgl' and returns 'reload'.
  // xr.js had no 'reload' branch, so it fell through to an identical inline tee + toast and the user
  // got the 6-second toast TWICE. The module was tested; the caller's double-emission was not.
  check('xr.js does NOT re-emit the reload toast the owner already sent',
    !/toast\(verdict\.toast, 'info', 6000\)/.test(xr), 'the reload toast fires twice');
  check('…and does not re-tee the reload line either',
    !/tee\(`\[xr\] webgpu session refused/.test(xr));
  check('…but still owns the navigation, which needs `location`',
    /searchParams\.set\('webgl', '1'\)/.test(xr) && /location\.href = u/.test(xr));
  check('leaveVR cancels through the owner before its no-session return',
    /if \(entryEffects\.hasPending\) \{ cancelBusyRetry\(/.test(xr)
      && xr.indexOf('entryEffects.hasPending') < xr.indexOf("if (!session) { tee(`[xr] leave"));
  check('a new entry intent cancels the previous intent’s pending retry',
    /if \(retryOf === null\) cancelBusyRetry\(/.test(xr));
}

S.done();
