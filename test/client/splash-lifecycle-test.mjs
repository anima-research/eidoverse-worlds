// The splash rays worker (client/lib/boot.js) is one resource with three parts — the Worker, its window
// resize listener, the harness handle globalThis.__raysWorker — and one owner. Review 2026-09-10 #3:
// stopRays posted 'stop' and nulled the local only; the listener and the public handle outlived the splash,
// and a stopRays that abandoned the worker without 'stop' passed every committed test. This drives the real
// module under happy-dom with a recording Worker: normal finish, repeated finish, nogl, failed creation, a throw
// mid-start, a double start, the ready / nogl / silence receipts, ?rays=0.
import { GlobalRegistrator } from '@happy-dom/global-registrator';
// ?rays=0 is read from location.search at module scope, so that case runs in a CHILD process registered at
// that URL (SPLASH_RAYS0=1); happy-dom's replaceState does not rewrite location.search.
const RAYS0 = process.env.SPLASH_RAYS0 === '1';
GlobalRegistrator.register({ url: RAYS0 ? 'http://localhost/?rays=0' : 'http://localhost/' });
import { plugin } from 'bun';
import { stubResolve } from '../harness/stub.ts';
import { suite } from "../gate/suite.ts";
import { pause } from '../gate/wait.ts';
const HERE = import.meta.dir; const here = (p) => `${HERE}/${p.replace(/^\.\//, '')}`;
plugin({ name: 'core-stub', setup(build) {
  stubResolve(build, /^(\.\.?\/)+base\.js$/, () => ({ path: here('../stubs/core-stub.mjs') }));
} });

// ---- the world the splash lives in
document.body.innerHTML = `<div id="splash"><canvas class="sp-rays"></canvas><div class="sp-status"><div class="sp-world"></div><div class="sp-name"></div></div>
  <div class="sp-bar"><div class="sp-bar-fill"></div></div><div class="sp-phase"></div><div class="sp-detail"></div><div class="sp-items"></div><div class="sp-tip"></div><button class="sp-skip"></button></div>`;
const splash = document.getElementById('splash'), cv = splash.querySelector('.sp-rays');
globalThis.OffscreenCanvas = class {};
HTMLCanvasElement.prototype.transferControlToOffscreen = function () { return { offscreen: true }; };
globalThis.matchMedia = () => ({ matches: false });
const workers = [];
let ctorThrows = false;
class RecordingWorker {
  constructor(url, opts) { if (ctorThrows) throw new Error('no worker here'); this.url = String(url); this.opts = opts; this.msgs = []; this.onmessage = null; workers.push(this); }
  postMessage(m) { this.msgs.push(m); }
}
globalThis.Worker = RecordingWorker;
const resizeListeners = new Set();
const _add = globalThis.addEventListener.bind(globalThis), _rm = globalThis.removeEventListener.bind(globalThis);
globalThis.addEventListener = (t, fn, o) => { if (t === 'resize') resizeListeners.add(fn); return _add(t, fn, o); };
globalThis.removeEventListener = (t, fn, o) => { if (t === 'resize') resizeListeners.delete(fn); return _rm(t, fn, o); };

const { initBoot, finishBoot, refuseBoot, waitBoot, markPhase, bootDone, startRays, stopRays, raysActive } = await import('../../client/lib/boot.js');

const S = suite("splash-lifecycle");
const check = (name, ok, note) => S.check(name, ok, note);
const stops = (w) => w.msgs.filter((m) => m.type === 'stop').length;

if (RAYS0) {
  console.log('SPLASH — ?rays=0 (child process)');
  startRays(splash);
  check('the A/B flag starts no worker', workers.length === 0 && resizeListeners.size === 0 && raysActive() === false && !globalThis.__raysWorker);
  S.done();
}

console.log('SPLASH — normal boot');
let ceiling = null;   // the 45 s ceiling: armed or not
const realSet = globalThis.setTimeout, realClear = globalThis.clearTimeout;
globalThis.setTimeout = (f, ms, ...a) => (ms === 45000 ? (ceiling = f, 'ceiling') : realSet(f, ms, ...a));
globalThis.clearTimeout = (t) => (t === 'ceiling' ? void (ceiling = null) : realClear(t));
initBoot({ world: 'w', name: 'n' });
check('one worker started, module type, from splashrays.worker.js', workers.length === 1 && workers[0].opts?.type === 'module' && /splash-rays\.worker\.js/.test(workers[0].url), workers[0]?.url);
check('init carries the offscreen canvas', workers[0].msgs[0]?.type === 'init' && workers[0].msgs[0].canvas?.offscreen === true);
check('resize listener registered', resizeListeners.size === 1);
check('harness handle advertised', globalThis.__raysWorker === workers[0]);
check('raysActive while the splash is up', raysActive() === true);
resizeListeners.forEach((fn) => fn());
check('a resize forwards a size message', workers[0].msgs.some((m) => m.type === 'size'));
const staleResize = [...resizeListeners][0];   // held past teardown: a late resize event still reaches it
console.log('SPLASH — a full world: its words stay until the wait is over');
{ const line = () => splash.querySelector('.sp-phase').textContent;
  waitBoot('w is full'); markPhase('body', 0.5);
  check('a repaint (a body arriving) leaves the words up', line() === 'w is full', line());
  check('no ceiling lifts the splash onto a world that has not let us in', ceiling === null);
  markPhase('connect', 1);
  check('let in: the splash is about loading again, with a whole ceiling to do it in', line() === 'folding the world log' && ceiling !== null && !splash.classList.contains('waiting'), line()); }
finishBoot('ready');
check('finishBoot marks done', bootDone() === true && splash.classList.contains('gone'));
check('the worker was told to stop — exactly once', stops(workers[0]) === 1, `${stops(workers[0])} stop(s)`);
check('resize listener removed', resizeListeners.size === 0);
check('harness handle cleared (a closed worker is not the instrument)', !globalThis.__raysWorker);
check('raysActive false after', raysActive() === false);
finishBoot('ready'); stopRays();
check('a repeated finish / stop is a no-op (still one stop)', stops(workers[0]) === 1 && resizeListeners.size === 0);
staleResize();
check('nothing posts after teardown, even from a listener held past it', !workers[0].msgs.slice(workers[0].msgs.findIndex((m) => m.type === 'stop') + 1).length);

console.log('SPLASH — the worker reports nogl');
{ const before = workers.length; startRays(splash);
  const w = workers[before]; check('a fresh worker starts', !!w && resizeListeners.size === 1 && globalThis.__raysWorker === w);
  w.onmessage({ data: { type: 'nogl' } });
  check('canvas hidden (static gradient shows through)', cv.style.display === 'none');
  check('nogl tears everything down', stops(w) === 1 && resizeListeners.size === 0 && !globalThis.__raysWorker && raysActive() === false); }

console.log('SPLASH — Worker construction throws');
{ cv.style.display = ''; ctorThrows = true; const before = workers.length; startRays(splash); ctorThrows = false;
  check('no worker, no listener, no handle', workers.length === before && resizeListeners.size === 0 && !globalThis.__raysWorker && raysActive() === false);
  check('canvas hidden', cv.style.display === 'none'); }

console.log('SPLASH — postMessage throws AFTER the worker exists (a throw mid-startRays)');
{ cv.style.display = ''; const before = workers.length; RecordingWorker.prototype.postMessage = function () { throw new Error('detached'); };
  startRays(splash); RecordingWorker.prototype.postMessage = function (m) { this.msgs.push(m); };
  check('the half-started worker is released: no handle, no listener, not active', workers.length === before + 1 && resizeListeners.size === 0 && !globalThis.__raysWorker && raysActive() === false);
  check('canvas hidden', cv.style.display === 'none'); }

console.log('SPLASH — startRays twice');
{ cv.style.display = ''; const before = workers.length; startRays(splash); startRays(splash);
  const [a, b] = workers.slice(before);
  check('the first worker was stopped and only the second is live', stops(a) === 1 && stops(b) === 0 && globalThis.__raysWorker === b && resizeListeners.size === 1, `stops=${stops(a)},${stops(b)} listeners=${resizeListeners.size}`);
  stopRays();
  check('one stop each, nothing left', stops(a) === 1 && stops(b) === 1 && resizeListeners.size === 0 && !globalThis.__raysWorker); }

// antra-tess #185 B4 (exact-head rereview): the boot receipt used to be main-thread-only —
// __raysStarted is set on the line after new Worker(), and constructing a Worker whose module
// fails to parse does NOT throw synchronously, so a dead worker read as healthy. The worker now
// posts {type:'ready'} after its first real drawArrays, and the three outcomes must stay APART.
const rays = () => ({ ack: globalThis.__raysAck === true, nogl: globalThis.__raysNoGl === true });
const clearRays = () => { globalThis.__raysAck = false; globalThis.__raysNoGl = false; globalThis.__raysStarted = false; };

console.log('SPLASH — the worker acknowledges (first-frame ready)');
{ cv.style.display = ''; clearRays(); const before = workers.length; startRays(splash);
  const w = workers[before];
  check('before any message: neither ack nor nogl', !rays().ack && !rays().nogl);
  w.onmessage({ data: { type: 'ready' } });
  check('ready sets the ack', rays().ack === true, JSON.stringify(rays()));
  check('ready does NOT set the nogl fallback', rays().nogl === false);
  check('ready does not tear the worker down', globalThis.__raysWorker === w && raysActive() === true && cv.style.display !== 'none');
  stopRays(); }

console.log('SPLASH — nogl is a DISTINCT outcome, not an ack');
{ cv.style.display = ''; clearRays(); const before = workers.length; startRays(splash);
  const w = workers[before];
  w.onmessage({ data: { type: 'nogl' } });
  check('nogl sets its own flag', rays().nogl === true);
  check('nogl does NOT count as an acknowledgment', rays().ack === false, JSON.stringify(rays()));
  check('nogl still tears down and hides the canvas', cv.style.display === 'none' && !globalThis.__raysWorker); }

console.log('SPLASH — SILENCE: what a broken module or a suppressed ack looks like');
{ cv.style.display = ''; clearRays(); const before = workers.length; startRays(splash);
  const w = workers[before];
  check('a worker that never speaks leaves BOTH flags false', !rays().ack && !rays().nogl, JSON.stringify(rays()));
  check('...while the main-thread start flag is unaffected — which is exactly why it could not catch this', globalThis.__raysStarted === true);
  stopRays(); }

console.log('SPLASH — a refusal inside the 620 ms fade stays up');
{ refuseBoot('the world said no');   // the normal-boot finishBoot's hide timer is still pending (no await since)
  await pause('past finishBoot\'s 620 ms fade timer', 700);
  check('the earlier fade timer does not hide the refusal', splash.style.display !== 'none' && splash.classList.contains('refused'), `display=${splash.style.display}`); }

console.log('SPLASH — ?rays=0');
{ const r = Bun.spawnSync(['bun', import.meta.path], { env: { ...process.env, SPLASH_RAYS0: '1' }, stdout: 'pipe', stderr: 'pipe' });
  const out = new TextDecoder().decode(r.stdout);
  check('the A/B flag starts no worker (child at ?rays=0)', r.exitCode === 0 && /1 passed, 0 failed/.test(out), out.trim().split('\n').slice(-3).join(' | ')); }

S.done();
