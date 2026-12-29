// mic-gate.js makeOnsetGate, driven one 20ms tick at a time on a clock we hold. Two ticks in a row over the line open
// the gate: one is a key click. The gate's clock is performance.now (monotonic); the wall clock (Date.now) is stepped under it.
// Run: BUN_RUNTIME_TRANSPILER_CACHE_PATH=0 bun test/client/mic-gate-onset-test.mjs
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { fileURLToPath } from 'node:url';
import { fakeClock, withFakeClock } from '../harness/fake-clock.ts';
GlobalRegistrator.register({ url: "http://localhost/?world=t&name=p" });

const lib = (p) => fileURLToPath(new URL(`../../client/lib/${p}`, import.meta.url));
let ok = 0, bad = 0;
const t = (n, cond) => { cond ? ok++ : bad++; console.log(`${cond ? 'ok  ' : 'FAIL'} ${n}`); };

const { makeOnsetGate, HANG_MS } = await import(lib('audio/mic-gate.js'));
let tick = null, lv = 0.001, opened = 0;
const realSI = globalThis.setInterval;
const clk = fakeClock(1_000_000);
globalThis.setInterval = (fn) => { tick = fn; return 1; };
const g = makeOnsetGate({ level: () => lv, threshold: () => 0.25, drive(open) { if (open) opened++; } });
g.start();
t('setup: start() handed us its tick', typeof tick === 'function');
const step = (level, n = 1) => { for (let i = 0; i < n; i++) { lv = level; clk.advance(20); tick(); } };
step(0.001, 40);                                   // settle + learn a quiet room (800ms)
t('setup: a quiet room is closed', g.info().speaking === false);
for (let i = 0; i < 10; i++) { step(0.9, 1); step(0.001, 4); }   // ten keys, 100 ms apart
t('typing never opens it: a click is over the line for one tick', opened === 0 && g.info().speaking === false);
step(0.9, 1); step(0, 5); step(0.9, 1);            // a click, a mute, unmuted into a click
t('...nor two clicks with a mute between them', opened === 0);
step(0.001, 1); step(0.4, 2);
t('a word opens it on its second tick', g.info().speaking === true);
for (let i = 0; i < 5; i++) { step(0.001, 4); step(0.9, 1); }
t('typing after a word does not hold it open past the hang', g.info().speaking === false);
step(0.001, 1); step(0.4, 2);
step(0.001, (HANG_MS - 100) / 20);                 // quiet for 100ms less than the hang
t('the hang still holds through a pause', g.info().speaking === true);
step(0.001, 10);                                   // 100ms past it
t('and it closes after the hang', g.info().speaking === false);
step(0.4, 2); step(0.2, 30);                       // a word that trails off: 600 ms under the line, over the lower one (0.175)
step(0.001, (HANG_MS - 100) / 20);
const trailing = g.info().speaking;
step(0.001, 10);
t('a word that trails off under the line keeps its hang: its end is not clipped, and the gate still closes', trailing === true && g.info().speaking === false);
step(0.4, 2); step(0.2, 75);                       // a word, then a fan just under the line, for 1.5 s
t('a steady noise under the line, over the lower one, does not hold the mic open after a word', g.info().speaking === false);
// the wall clock stepping back inside the hang (NTP, a person): the hang ends when it would have, and the mic with it
step(0.001, 40);
step(0.4, 2);
withFakeClock({ date: (real) => real() - 30_000 }, () => {
  step(0.001, (HANG_MS - 100) / 20);
  t('The wall clock jumps back 30 s inside the hang, and the gate is still open 100 ms before the hang ends.', g.info().speaking === true);
  step(0.001, 10);
  t('...and closed after the hang, not 30 s later (the gate reads a monotonic clock)', g.info().speaking === false);
});
step(0.001, 40);
step(0.4, 2);
t('setup: open before the restart', g.info().speaking === true);
g.stop(); g.start();                               // release + reacquire inside the hang
t('a restarted gate starts closed, not inside the old hang', g.info().speaking === false);
clk.restore(); globalThis.setInterval = realSI; g.stop();
console.log(`${ok} ok, ${bad} failed`);
process.exit(bad ? 1 : 0);
