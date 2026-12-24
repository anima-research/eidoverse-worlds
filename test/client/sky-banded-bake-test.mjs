// gate: lane=browser
// sky-banded-bake-test — the REAL bandedBakeRender (client/lib/sky/sky-baked.js) on real three and a software GPU, on a
// bare page (core.js, base.js, warm-queue.js stubbed): strips are byte-identical to one full-quad draw, one per frame,
// budgeted, between XR frames, cancelled at teardown. Why: owner 09-23, an 89 s one-draw boot bake lost the context.
// One sky across strips: sky-domes-test's refresh block.
// Mutations (must go red): strip uvs a texel off; four equal strips; every strip in one frame; xr.enabled not restored
// after a strip; no tick() at the frame's start (no frame ever rolls, so no strip waits for aging); renderBetweenXRFrames
// draws without its setTimeout (the band lands inside the frame callback).
//   bun test/client/sky-banded-bake-test.mjs
import { raw3Page, RAW3_IMPORTMAP } from '../harness/probe-harness.mjs';
import { suite } from '../gate/suite.ts';

const STUBS = {
  '/lib/core.js': `import * as THREE from 'three'; import * as TSL from 'three/tsl'; export { THREE, TSL };
export const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera(), renderer = null;`,
  '/lib/base.js': `export const tee = () => {}, teeNow = tee, report = () => {};
export const bus = { on: () => () => {}, emit() {} };
export const CONFIG = { params: new URLSearchParams('') };`,
  '/lib/render/warm-queue.js': `export const P_AMBIENT = 0; export const warm = async (_n, fn) => fn();`,
};

const PAGE = `<!doctype html><html><body>${RAW3_IMPORTMAP}
<script type="module">
import * as THREE from 'three';
import * as TSL from 'three/tsl';
import { bandedBakeRender, bandCuts } from './lib/sky/sky-baked.js';
import * as fb from './lib/render/frame-budget.js';
const WEBGPU = new URLSearchParams(location.search).get('backend') === 'webgpu';
async function run() {
  const renderer = new THREE.WebGPURenderer({ canvas: document.createElement('canvas'), forceWebGL: !WEBGPU, antialias: false });
  renderer.setSize(64, 64); await renderer.init();
  let gpuGone = null;
  if (renderer.backend.isWebGPUBackend) renderer.backend.device.lost.then((i) => { gpuGone = { reason: i.reason, message: i.message }; });
  const W = 256, H = 128, PASSES = 8, BUDGET = 16000;   // cost-weighted cuts (sky_bands.js): 14 strips here
  const mat = new THREE.NodeMaterial();
  mat.fragmentNode = TSL.Fn(() => { const u = TSL.uv(); return TSL.vec4(u.x, u.y, TSL.sin(u.x.mul(37.0)).mul(TSL.cos(u.y.mul(23.0))).mul(0.5).add(0.5), 1); })();
  const scene = new THREE.Scene(); scene.add(new THREE.Mesh(new THREE.PlaneGeometry(2, 2), mat));
  const cam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  const mk = () => new THREE.RenderTarget(W, H, { type: THREE.UnsignedByteType, depthBuffer: false });
  const magenta = (T) => { const clr = new THREE.Scene(); clr.background = new THREE.Color(1, 0, 1); renderer.setRenderTarget(T); renderer.render(clr, cam); renderer.setRenderTarget(null); };
  await renderer.compileAsync(scene, cam);
  const A = mk(); renderer.setRenderTarget(A); renderer.render(scene, cam); renderer.setRenderTarget(null);
  const a = await renderer.readRenderTargetPixelsAsync(A, 0, 0, W, H);
  // bytes that differ from the one-draw bake, and on which rows (a target starts magenta, so a missed strip shows)
  const differ = async (T) => { const b = await renderer.readRenderTargetPixelsAsync(T, 0, 0, W, H); let d = 0; const rows = new Set();
    for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) { d++; rows.add(Math.floor(i / 4 / W)); } return { d, rows: [...rows].slice(0, 12) }; };
  const isBand = (s) => s.children?.some((m) => m.material === mat);
  const out = { backend: renderer.backend.isWebGPUBackend ? 'webgpu' : 'webgl', total: a.length, cuts: bandCuts(W, H, PASSES, BUDGET).map((v) => Math.round(v * H)) };

  // same + bands: plain strips, one per frame (each strip's draw records the frame it ran in)
  { const B = mk(); magenta(B); let frames = 0; const drawnAt = []; const origRender = renderer.render;
    renderer.render = function (s, c) { if (isBand(s)) drawnAt.push(frames); return origRender.call(this, s, c); };
    const nextFrame = () => new Promise((res) => requestAnimationFrame(() => { frames++; res(); }));
    let n;
    try { n = await bandedBakeRender(renderer, scene, cam, B, { cloudPasses: PASSES, passTexelBudget: BUDGET, nextFrame }); } finally { renderer.render = origRender; }
    out.plain = { n, frames, drawnAt, ...(await differ(B)) }; }

  // every frame starts as the render loop starts one: framebudget's tick() first, then, while hog is set, a hog takes the
  // frame's free grant and overruns it. "Inside a frame callback": set by every rAF callback (its microtasks included),
  // cleared at the start of every timer callback, a task of its own. Not by a timer queued from the frame: after a
  // main-thread stall over 100 ms Blink runs the next frame's rAF ahead of timers queued before it (rendering-starvation
  // prevention), so the bake's own timer then ran under the next frame's mark (the loaded-gate red, 12-14).
  const origRAF = globalThis.requestAnimationFrame, origTimeout = globalThis.setTimeout; let inRaf = false, hog = false, lastT = -1;
  const frameHead = (t) => { if (t === lastT) return; lastT = t; fb.tick(t); if (hog && fb.ask('probe-hog')) fb.spent('probe-hog', 40); };
  globalThis.requestAnimationFrame = (cb) => origRAF((t) => { frameHead(t); inRaf = true; cb(t); });
  globalThis.setTimeout = (fn, ...rest) => origTimeout((...a) => { inRaf = false; return fn(...a); }, ...rest);
  try {
    // budgeted: the hog holds every frame, so each strip waits until aging (framebudget AGE_FRAMES = 8) lets it in
    { const B = mk(); magenta(B); let boundSeen = 0, sampling = true; hog = true;
      (function samp() { if (!sampling) return; if (renderer.getRenderTarget() === B) boundSeen++; requestAnimationFrame(samp); })();
      const d0 = fb.budgetStats().lanes.sky?.denied ?? 0;
      let n;
      try { n = await bandedBakeRender(renderer, scene, cam, B, { cloudPasses: PASSES, passTexelBudget: BUDGET, budget: true }); } finally { sampling = false; hog = false; }
      out.budgeted = { n, waits: (fb.budgetStats().lanes.sky?.denied ?? 0) - d0, boundSeen, ...(await differ(B)) }; }
    // presenting: the renderer as a session would show it to this function
    { const C = mk(); magenta(C); const fakeXr = { isPresenting: true, get enabled() { return renderer.xr.enabled; }, set enabled(v) { renderer.xr.enabled = v; } };
      const rp = new Proxy(renderer, { get(t, k) { if (k === 'xr') return fakeXr; const v = t[k]; return typeof v === 'function' ? v.bind(t) : v; } });
      const calls = []; const origRender = renderer.render;
      renderer.render = function (s, c) { if (isBand(s)) calls.push({ xr: renderer.xr.enabled, inRaf }); return origRender.call(this, s, c); };
      const xrWas = renderer.xr.enabled; renderer.xr.enabled = true;   // a session has it on
      let n, xrAfter;
      try { n = await bandedBakeRender(rp, scene, cam, C, { cloudPasses: PASSES, passTexelBudget: BUDGET, budget: true }); xrAfter = renderer.xr.enabled; }
      finally { renderer.render = origRender; renderer.xr.enabled = xrWas; }
      out.presenting = { n, xrAfter, calls: calls.length, bad: calls.filter((c) => c.xr || c.inRaf).length, ...(await differ(C)) }; }
  } finally { globalThis.requestAnimationFrame = origRAF; globalThis.setTimeout = origTimeout; }

  // teardown mid-bake: alive() goes false after 3 strips — the bake stops and says so
  { const D = mk(); let drawn = 0, err = null; const origRender = renderer.render;
    renderer.render = function (s, c) { if (isBand(s)) drawn++; return origRender.call(this, s, c); };
    try { await bandedBakeRender(renderer, scene, cam, D, { cloudPasses: PASSES, passTexelBudget: BUDGET, alive: () => drawn < 3 }); }
    catch (e) { err = String(e?.message ?? e); } finally { renderer.render = origRender; }
    out.teardown = { drawn, err }; }

  out.gpuGone = gpuGone;
  return out;
}
window.__probe = run().catch((e) => ({ error: String(e && e.stack || e) }));
</script></body></html>`;

const S = suite('sky-banded-bake');
const check = (n, ok, d) => S.check(n, ok, d);
const BACKEND = process.platform === 'win32' ? 'webgpu' : 'webgl';
const R = await raw3Page(PAGE);
// sky-baked.js's neighbours: later routes win over raw3Page's file route
for (const [path, body] of Object.entries(STUBS)) await R.page.route(`http://localhost${path}`, (route) => route.fulfill({ body, contentType: 'text/javascript' }));
let r;
try { r = await R.result(90_000, `backend=${BACKEND}`); } finally { await R.close(); }
if (r.error) check('the page ran', false, r.error + (R.errors.length ? ` | ${R.errors.slice(0, 3).join(' | ')}` : ''));
else {
  console.log('  ', JSON.stringify(r));
  const { plain, budgeted: b, presenting: p, teardown: t } = r;
  check(`the page drew on the ${BACKEND} backend`, r.backend === BACKEND, r.backend);
  // the cost-weighted cuts for this size and budget (sky-bands.js; why they fall where they do: sky-bands-test)
  check('bands: bandCuts gives 14 cost-weighted strips and the bake draws 14, rows 0,13,24,33,41,47,51,55,57,59,61,62,63,64,128',
    plain.n === 14 && r.cuts.join(',') === '0,13,24,33,41,47,51,55,57,59,61,62,63,64,128', `${plain.n} strips, cuts at rows ${r.cuts.join(',')}`);
  check('…and each strip is drawn in a frame of its own', plain.drawnAt.length === plain.n && new Set(plain.drawnAt).size === plain.n, `drawn in frames ${plain.drawnAt.join(',')}`);
  check('same: banded pixels are byte-identical to the one-draw bake (seam rows included)', plain.d === 0, `${plain.d} of ${r.total} bytes differ; rows ${plain.rows.join(',') || '-'}`);
  // the first strip asks before any frame has started, so only the later ones meet the hog
  check('(setup) a hog holds every frame, so each strip after the first waits for aging (8 frames) before it draws', b.n >= 4 && b.waits >= 8 * (b.n - 1), `${b.waits} waits over ${b.n} strips`);
  check('budgeted: byte-identical, and no frame callback finds the bake target bound (sampled once per frame)',
    b.n >= 4 && b.d === 0 && b.boundSeen === 0, `${b.d} bytes differ over ${b.n} strips; ${b.boundSeen} frames saw it bound`);
  check('presenting: byte-identical, every band renders between frames with xr off (never inside an XR frame), and xr is on again after',
    p.calls >= 4 && p.bad === 0 && p.d === 0 && p.xrAfter === true, `${p.d} bytes differ; ${p.bad} of ${p.calls} inside a frame or with xr on; xr after: ${p.xrAfter}`);
  check('teardown mid-bake: no strip after the sky is gone, and the bake rejects as cancelled', t.drawn === 3 && /cancel/.test(t.err ?? ''), t);
  // as point-shadow-leak: three's dropped error scope is not a page error only once this page saw its WebGPU device lost (said, not swallowed)
  const DROPPED = 'Error: OperationError: Instance dropped in popErrorScope';
  const errs = R.errors.filter((e) => !(r.gpuGone && e === DROPPED));
  if (r.gpuGone) console.log(`  the WebGPU device was lost: ${r.gpuGone.reason} "${r.gpuGone.message}"; dropped ${R.errors.length - errs.length} × "${DROPPED}"`);
  check('no page errors', errs.length === 0, { gpuGone: r.gpuGone, kept: errs.slice(0, 3) });
}
S.done();
