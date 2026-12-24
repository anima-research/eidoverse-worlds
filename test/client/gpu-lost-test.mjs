// gpulost's decisions + render.js unit gates, census, and renderAside (folded from gpulost, render-census, render-aside).
//   BUN_RUNTIME_TRANSPILER_CACHE_PATH=0 bun test/client/gpu-lost-test.mjs
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { plugin } from 'bun';
import { readFileSync } from 'node:fs';
import { stubResolve } from '../harness/stub.ts';
import { gpuLostAction, recoveryUrl, recentGpuLosses, installGpuLostRecovery, takeGpuRecovered, GPU_LOST_KEY, GPU_RECOVERED_KEY, GPU_LOST_WINDOW_MS, GPU_LOST_LONG_MS } from '../../client/lib/render/gpu-lost.js';
import { suite } from '../gate/suite.ts';

const S = suite('gpulost');
const check = (name, cond, detail) => S.check(name, cond, detail);

// ---- 1. gpulost pure decisions ----
const now = 1_000_000;
check('first loss reloads', gpuLostAction(now, []).reload === true);
check('…and records it', JSON.stringify(gpuLostAction(now, []).recent) === `[${now}]`);
check('a second loss inside the window does NOT reload (no loop)', gpuLostAction(now, [now - 5000]).reload === false);
check('a loss outside the window reloads again', gpuLostAction(now, [now - GPU_LOST_WINDOW_MS - 1]).reload === true);
check('stale and junk history is dropped', JSON.stringify(gpuLostAction(now, [now - GPU_LOST_LONG_MS - 1, 'x', null, now + 99999]).recent) === `[${now}]`);
check('…a loss inside 15 min is kept (the long window counts it)', JSON.stringify(gpuLostAction(now, [now - GPU_LOST_WINDOW_MS - 1]).recent) === `[${now - GPU_LOST_WINDOW_MS - 1},${now}]`);
{ let hist = [], t = now, reloads = 0, stoppedAt = 0;
  for (let i = 1; i <= 6 && !stoppedAt; i++) { const a = gpuLostAction(t, hist); hist = a.recent; if (a.reload) reloads++; else stoppedAt = i; t += 130000; }
  check('a loss loop 130 s apart stops by the third loss', stoppedAt === 3 && reloads === 2, JSON.stringify({ stoppedAt, reloads }));
  check('…and says why', /3 losses inside 15 min/.test(gpuLostAction(now + 260000, [now, now + 130000]).why ?? ''), gpuLostAction(now + 260000, [now, now + 130000]).why); }
check('control: two losses 16 min apart both reload (the long window forgets)', gpuLostAction(now + GPU_LOST_LONG_MS + 60000, [now]).reload === true);
check('recovery drops ?xr and ?why, keeps world/name/key', recoveryUrl('https://h:1/?world=commons&name=Ada&key=K&xr=1&why=vr-webgl&vrprobe=1') === 'https://h:1/?world=commons&name=Ada&key=K&vrprobe=1');
{ const m = new Map([[GPU_RECOVERED_KEY, 'webgl context lost']]); const win = { sessionStorage: { getItem: (k) => m.get(k) ?? null, removeItem: (k) => m.delete(k) } };
  const first = takeGpuRecovered(win), second = takeGpuRecovered(win);
  check('a recovery\'s reason is taken once: the next boot reads it, the one after reads nothing', first === 'webgl context lost' && second === null, JSON.stringify({ first, second }));
  m.set(GPU_RECOVERED_KEY, 'x'); check('…and a page whose own GPU was lost this boot takes nothing', takeGpuRecovered({ ...win, __gpuLost: { fired: true } }) === null && m.has(GPU_RECOVERED_KEY)); }
{ const store = (v) => ({ sessionStorage: { getItem: (k) => (k === GPU_LOST_KEY ? v : null) } });
  check('recentGpuLosses counts the losses inside 15 min', recentGpuLosses(store(JSON.stringify([now - 1000, now - 60000])), now) === 2);
  check('…not stale, future or junk entries', recentGpuLosses(store(JSON.stringify([now - GPU_LOST_LONG_MS - 1, now + 5, 'x', now])), now) === 1);
  check('…and 0 for nothing or garbage', recentGpuLosses(store(null), now) === 0 && recentGpuLosses(store('{bad'), now) === 0 && recentGpuLosses({}, now) === 0); }
{ const fakeWin = () => ({ sessionStorage: { getItem: () => '[]', setItem: () => {} }, localStorage: { removeItem: () => {} }, location: { href: 'https://h/?world=w', search: '?world=w', replace: () => {} }, setTimeout: () => {} });
  const fakeDevice = () => { let res; const d = { lost: new Promise((r) => { res = r; }), destroy() { res({ reason: 'destroyed', message: 'Device was destroyed.' }); } }; d.loseExternally = () => res({ reason: 'destroyed', message: 'Device was destroyed.' }); return d; };
  const d1 = fakeDevice(); const r1 = installGpuLostRecovery({ renderer: { backend: { device: d1 } }, win: fakeWin() });
  d1.loseExternally(); await new Promise((r) => setImmediate(r));
  check("a device the BROWSER destroyed (reason 'destroyed', no destroy() from us) is a loss: recovery fires", r1.fired === true);
  const d2 = fakeDevice(); const r2 = installGpuLostRecovery({ renderer: { backend: { device: d2 } }, win: fakeWin() });
  d2.destroy(); await new Promise((r) => setImmediate(r));
  check("…a device the PAGE destroyed (its own destroy()) is not", r2.fired === false);
  const d3 = { lost: Promise.resolve({ reason: 'unknown', message: 'GPU process crashed' }) }; const r3 = installGpuLostRecovery({ renderer: { backend: { device: d3 } }, win: fakeWin() });
  await new Promise((r) => setImmediate(r));
  check("control: reason 'unknown' still fires", r3.fired === true); }

// ---- shared render.js stub setup (delegating hooks installed BEFORE render.js imports) ----
GlobalRegistrator.register();
const HERE = import.meta.dir; const here = (p) => `${HERE}/${p.replace(/^\.\//, '')}`;
plugin({ name: 'core-stub', setup(build) {
  stubResolve(build, /^(\.\.?\/)+core\.js$/, () => ({ path: here('../stubs/core-stub.mjs') }));
  stubResolve(build, /^(\.\.?\/)+base\.js$/, () => ({ path: here('../stubs/core-stub.mjs') }));
  stubResolve(build, /^(\.\.?\/)+(render\/)?load-work\.js$/, () => ({ path: here('../stubs/load-work-stub.mjs') }));
} });

const { renderer, scene, camera } = await import('../stubs/core-stub.mjs');
const hooks = {
  render: () => {},
  compileAsync: async () => {},
  getRenderTarget: () => null,
  setRenderTarget: () => {},
  updateCamera: () => {},
};
const stubRender = (...a) => hooks.render(...a);
const stubCompile = async (...a) => hooks.compileAsync(...a);
renderer.render = stubRender;
renderer.compileAsync = stubCompile;
renderer.getRenderTarget = () => hooks.getRenderTarget();
renderer.setRenderTarget = (t) => hooks.setRenderTarget(t);
renderer.xr = { enabled: false, isPresenting: false, updateCamera: (c) => hooks.updateCamera(c), getCamera: () => null, addEventListener() {}, removeEventListener() {} };
const xr = renderer.xr;

const R = await import('../../client/lib/render/render.js');
const { renderWorld, renderAside } = R;

// ---- 2. lost-GPU gates (render.js + capture.js) ----
{
  const n = { render: 0, compile: 0, target: 0, read: 0 };
  hooks.render = () => { n.render++; };
  hooks.compileAsync = async () => { n.compile++; };
  hooks.getRenderTarget = () => { n.target++; return null; };
  hooks.setRenderTarget = () => {};
  hooks.updateCamera = () => {};
  renderer.domElement = { toDataURL: () => { n.read++; return 'data:image/png;base64,' + 'A'.repeat(4000); } };
  const { captureFrame } = await import('../../client/lib/render/capture.js');
  const zero = () => { for (const k in n) n[k] = 0; };
  let threw = null;
  const legs = {
    'renderer.render': async () => { renderer.render(scene, camera); return n.render; },
    'renderer.compileAsync': async () => { await renderer.compileAsync(scene, camera, scene); return n.compile; },
    'renderWorld()': async () => { renderWorld(); return n.render + n.target; },
    'renderAside()': async () => { renderAside(scene, camera); return n.render; },
    'captureFrame()': async () => { threw = null; let url = null; try { url = captureFrame(); } catch (e) { threw = e; } return typeof url === 'string' && n.read === 1 && n.render > 0 ? 1 : 0; },
  };
  check('render.js wrapped both methods (the test drives the shipping wrappers)', renderer.render !== stubRender && renderer.compileAsync !== stubCompile);
  try {
    for (const [name, leg] of Object.entries(legs)) {
      globalThis.__gpuLost = { fired: false }; zero();
      const down = await leg();
      check(`flag down: ${name} reaches the renderer`, down > 0, `entries ${down}`);
      globalThis.__gpuLost = { fired: true }; zero();
      const up = await leg();
      check(`loss handled: ${name} reaches nothing`, up === 0 && n.read === 0 && n.render === 0, `entries ${up}`);
      if (name === 'captureFrame()') check('…and says why: GPU lost', /GPU lost/.test(String(threw?.message)), String(threw?.message));
      globalThis.__gpuLost = { fired: false }; zero();
      const again = await leg();
      check(`flag down again: ${name} reaches the renderer again`, again > 0, `entries ${again}`);
    }
  } finally {
    delete globalThis.__gpuLost;
  }
}

// ---- 3. render census (render-census) ----
{
  hooks.render = () => {};
  hooks.getRenderTarget = () => null;
  hooks.setRenderTarget = () => {};
  hooks.updateCamera = () => {};
  xr.isPresenting = false; xr.enabled = false;
  R.renderCensusReset?.();

  const desktop = (n) => { xr.isPresenting = false; for (let i = 0; i < n; i++) renderer.render(null, camera); };
  const vrFrame = (n, cam = camera) => { xr.isPresenting = true; R.renderCensusTick(); for (let i = 0; i < n; i++) renderer.render(null, cam); };
  const line = () => { xr.isPresenting = true; R.renderCensusTick(); return R.renderCensusTake(); };
  const enter = () => { xr.isPresenting = xr.enabled = true; R.renderCensusReset?.(); };
  const other = { type: 'OrthographicCamera' };

  desktop(5000);
  enter();
  vrFrame(3);
  check('the first VR line counts only that frame (3), not the desktop renders before it', line().max === 3, JSON.stringify(R.renderCensus));
  vrFrame(2); vrFrame(9); vrFrame(4);
  check('later lines report the busiest frame since the last line (9)', line().max === 9);
  vrFrame(2); vrFrame(12);
  { const tail = R.renderCensusTake();
    check('the tail taken at session end counts the final, unticked frame (12)', tail.max === 12, JSON.stringify(tail)); }
  desktop(800);
  enter(); vrFrame(7); vrFrame(1, other);
  desktop(800);
  check('(the last session did leave a foreign camera behind, so the next check means something)', R.renderCensusPeek() !== null);
  enter();
  check("a new session doesn't inherit the last one's foreign camera", R.renderCensusPeek() === null, JSON.stringify(R.renderCensusPeek()));
  vrFrame(2);
  check("a new session's first line is its own frame (2): neither the desktop nor the last session's half-frame", line().max === 2, JSON.stringify(R.renderCensus));
  { vrFrame(1, other); xr.enabled = false; for (let i = 0; i < 7; i++) renderer.render(null, { type: 'a lamp' }); xr.enabled = true; const eyes = R.renderCensusPeek()?.cam, n = line().max;
    check('a lamp\'s shadow or a mirror, drawn with the headset switched off round it, is not counted and hides no camera that reached the eyes', n === 1 && eyes === other.type, JSON.stringify([eyes, n])); }
  check('the desktop never counts while not presenting', (() => { line(); desktop(50); return line().max === 0; })());
  { const src = readFileSync(`${HERE}/../../client/lib/xr/xr.js`, 'utf8');
    const i = src.indexOf('await renderer.xr.setSession(session);'), j = src.indexOf('renderCensusReset()', i);
    check('xr.js resets the census right after setSession resolves (source binding)', i > 0 && j > i && j - i < 400 && !src.slice(i + 39, j).includes('await'), JSON.stringify({ i, j }));
    const e = src.indexOf("tee('[xr] session end — teardown begins')"), k = src.indexOf('renderCensusTake()', e);
    check('xr.js reports the census tail as a session ends (source binding)', e > 0 && k > e && k - e < 500, JSON.stringify({ e, k })); }
}

// ---- 4. renderAside & renderWorld (render-aside) ----
{
  const log = [];
  let target = null, throwNext = null;
  xr.enabled = false; xr.isPresenting = false;
  hooks.getRenderTarget = () => target;
  hooks.setRenderTarget = (t) => { target = t; log.push(['target', t?.name ?? null]); };
  hooks.render = (sc, cam) => { log.push(['render', cam?.name ?? null, 'xr=' + renderer.xr.enabled, 'target=' + (target?.name ?? null)]); if (throwNext) { const e = throwNext; throwNext = null; throw e; } return 'rendered'; };
  hooks.updateCamera = (c) => log.push(['updateCamera', c === camera ? 'rig-camera' : 'other']);

  const sc = {}, cam = { name: 'aside-cam' }, rt = { name: 'bake-rt' }, prior = { name: 'prior-rt' };

  console.log('RENDER ASIDE — not presenting');
  { target = prior; log.length = 0;
    const r = renderAside(sc, cam, rt);
    const rendered = log.find((l) => l[0] === 'render');
    check('renders into the requested target', rendered && rendered[3] === 'target=bake-rt', JSON.stringify(log));
    check('restores the prior render target', target === prior);
    check('returns the renderer\'s result', r === 'rendered');
    check('does not touch the eyes off-XR', !log.some((l) => l[0] === 'updateCamera')); }
  console.log('RENDER ASIDE — presenting');
  { renderer.xr.isPresenting = true; renderer.xr.enabled = true; target = null; log.length = 0;
    renderAside(sc, cam, rt);
    const rendered = log.find((l) => l[0] === 'render');
    check('XR is OFF during the aside pass', rendered && rendered[2] === 'xr=false', JSON.stringify(log));
    check('the pass targets the requested render target', rendered && rendered[3] === 'target=bake-rt');
    check('xr.enabled restored after', renderer.xr.enabled === true);
    check('render target restored after', target === null);
    const i = log.findIndex((l) => l[0] === 'updateCamera');
    check('the eyes are rebuilt from the RIG camera after the pass', i > log.findIndex((l) => l[0] === 'render') && log[i][1] === 'rig-camera', JSON.stringify(log)); }
  console.log('RENDER ASIDE — presenting, the render THROWS');
  { renderer.xr.isPresenting = true; renderer.xr.enabled = true; target = prior; log.length = 0;
    throwNext = new Error('pipeline lost'); let caught = null;
    try { renderAside(sc, cam, rt); } catch (e) { caught = e; }
    check('the error propagates', caught?.message === 'pipeline lost');
    check('xr.enabled restored despite the throw', renderer.xr.enabled === true);
    check('render target restored despite the throw', target === prior);
    check('the eyes are still rebuilt', log.some((l) => l[0] === 'updateCamera' && l[1] === 'rig-camera')); }
  console.log('RENDER WORLD — presenting: the eyes are rebuilt from the rig BEFORE the main pass');
  { renderer.xr.isPresenting = true; renderer.xr.enabled = true; target = null; log.length = 0;
    let threw = null; try { renderWorld(); } catch (e) { threw = e; }
    const iU = log.findIndex((l) => l[0] === 'updateCamera'), iR = log.findIndex((l) => l[0] === 'render');
    check('renderWorld ran', !threw, threw?.message);
    check('updateCamera(rig camera) precedes the main render', iU >= 0 && iR > iU && log[iU][1] === 'rig-camera', JSON.stringify(log)); }
  console.log('RENDER WORLD — not presenting: a stale bound target is unbound at frame start');
  { renderer.xr.isPresenting = false; target = { name: 'stale-rt', constructor: { name: 'RenderTarget' }, width: 8, height: 8 }; log.length = 0;
    renderWorld();
    const iR = log.findIndex((l) => l[0] === 'render');
    check('the main pass renders to the canvas, not the stale target', iR >= 0 && log[iR][3] === 'target=null', JSON.stringify(log));
    check('no eye rebuild off-XR', !log.some((l) => l[0] === 'updateCamera')); }
}

// ---- 5. captureFrame oneShot + prepareCapture (SHOULD 1 & 3) ----
{
  const { captureFrame, prepareCapture } = await import('../../client/lib/render/capture.js');
  const events = [];
  let inOneShot = false;
  hooks.render = () => { events.push(inOneShot ? 'draw:oneShot' : 'draw:plain'); };
  hooks.getRenderTarget = () => null;
  hooks.setRenderTarget = () => {};
  hooks.updateCamera = () => {};
  xr.isPresenting = false; xr.enabled = false;
  renderer.domElement = { toDataURL: () => { events.push('readback'); return 'data:image/png;base64,' + 'A'.repeat(4000); } };
  try {
    globalThis.__syncGate = { oneShot(fn) { inOneShot = true; try { return fn(); } finally { inOneShot = false; } } };
    events.length = 0;
    captureFrame();
    check('captureFrame draws inside __syncGate.oneShot before readback', JSON.stringify(events) === '["draw:oneShot","readback"]', JSON.stringify(events));

    delete globalThis.__syncGate;
    events.length = 0;
    captureFrame();
    check('captureFrame falls back to a plain draw when __syncGate is absent', JSON.stringify(events) === '["draw:plain","readback"]', JSON.stringify(events));

    // prepareCapture: one compileAsync at a time, then awaits whenGiantLinked before settling
    let compileCalls = 0, giantCalls = 0;
    const compileResolvers = [], giantResolvers = [];
    hooks.compileAsync = (s, c) => {
      compileCalls++;
      events.push(s === scene && c === camera ? 'compile' : 'compile:?');
      return new Promise((r) => { compileResolvers.push(r); });
    };
    globalThis.__syncGate = { whenGiantLinked: () => { giantCalls++; events.push('giant'); return new Promise((r) => { giantResolvers.push(r); }); } };
    events.length = 0;
    const p1 = prepareCapture(), p2 = prepareCapture();
    let settled = false;
    const done = Promise.all([p1, p2]).then(() => { settled = true; });
    await Promise.resolve();
    const duringCompile = !settled && compileCalls === 1;
    while (compileResolvers.length) compileResolvers.shift()();
    await new Promise((r) => setImmediate(r));
    const duringGiant = !settled && giantCalls === 1;
    while (giantResolvers.length) giantResolvers.shift()();
    await done;
    // A subsequent call starts fresh (proves `compiling` was cleared in finally)
    const p3 = prepareCapture();
    await Promise.resolve();
    while (compileResolvers.length) compileResolvers.shift()();
    await new Promise((r) => setImmediate(r));
    while (giantResolvers.length) giantResolvers.shift()();
    await p3;
    check('prepareCapture shares one compileAsync(scene, camera) across concurrent callers, waits for whenGiantLinked, and clears in-flight state',
      p1 === p2 && p3 !== p1 && compileCalls === 2 && giantCalls === 2 && duringCompile && duringGiant && JSON.stringify(events) === '["compile","giant","compile","giant"]',
      JSON.stringify({ same: p1 === p2, fresh: p3 !== p1, compileCalls, giantCalls, duringCompile, duringGiant, events }));

    // failed compileAsync still runs whenGiantLinked, and rejections from either resolve cleanly
    let giantOnFail = 0;
    hooks.compileAsync = () => Promise.reject(new Error('driver refused'));
    globalThis.__syncGate = { whenGiantLinked: () => { giantOnFail++; return Promise.reject(new Error('giant failed')); } };
    let err = null;
    try { await prepareCapture(); } catch (e) { err = e; }
    check('prepareCapture resolves on failed compile/giant wait and still waits giant links',
      !err && giantOnFail === 1, JSON.stringify({ err: String(err), giantOnFail }));

    // a hung compileAsync clears at the ceiling so the page recovers on its own (next capture starts fresh)
    let stuckCalls = 0;
    hooks.compileAsync = () => { stuckCalls++; return stuckCalls === 1 ? new Promise(() => {}) : Promise.resolve(); };
    delete globalThis.__syncGate;
    const h1 = prepareCapture(20), h2 = prepareCapture(20);
    await Promise.all([h1, h2]);
    const h3 = prepareCapture(20);
    await h3;
    check('prepareCapture clears a hung compile after its ceiling so subsequent captures recover on their own',
      h1 === h2 && h3 !== h1 && stuckCalls === 2,
      JSON.stringify({ same: h1 === h2, fresh: h3 !== h1, stuckCalls }));
  } finally {
    delete globalThis.__syncGate;
  }
}

S.done();
