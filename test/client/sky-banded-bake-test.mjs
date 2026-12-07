// sky-banded-bake-test — bandedBakeRender (client/lib/sky/sky_baked.js) writes THE SAME TEXELS as one full-quad draw, and draws
// every strip of a bake at ONE sky state.
//
// Owner's machine 2026-09-23: `[load] sky bake — 89951ms over 1 frame`, then CONTEXT_LOST_WEBGL. sky.js re-issues the
// boot bake's single full-screen renderAsync as cost-weighted strips across frames (bandedBakeRender). This binds what
// makes that safe, with the REAL sky_baked.js and the real three on a real (software) GPU, on a bare page: no world
// server and no client boot (the old sky-band-probe booted the whole client for this, 60 s+). Only sky_baked.js's
// neighbours core.js, base.js and warmqueue.js are stubs (it needs THREE/TSL from core and nothing else of them here);
// framebudget.js is real.
//   same      a deterministic bake material (uv-only) rendered as one quad and as bands gives byte-identical pixels,
//             seam rows included
//   bands     the cost-weighted cuts (14 strips here), each strip drawn in a frame of its own
//   budgeted  bands wait their turn in the frame budget, no frame callback finds the bake target bound, and
//             are still byte-identical
//   presenting  with a session up, every band renders between frames with xr off, and is byte-identical
//   teardown  alive() going false mid-bake stops the strips and rejects as cancelled
//   one sky   (from the old sky-bake-time-probe, owner 09-27: VR sky 'banding') every strip of a bake draws at the sky
//             time and sun it was called with, though the live ones move between strips. bandedBakeRender snapshots the
//             sky after its compile and link awaits; a sky that moves during them is not covered (nothing moves it here).
// The cadence bakes' own strips (renderBand) are sky-domes-test's rows; the real client's boot bake interception
// (sky.js) is the owner's console line '[sky] boot bake banded: N bands over M ms' (and ?skyband=0 to compare).
//   bun test/client/sky-banded-bake-test.mjs
// Mutations (must go red): in bandedBakeRender, map the strip uvs one texel off (`uv.setY(j, v0 + 0.01 + …)`): same,
// budgeted, presenting; draw with r.render directly instead of atSkySnapshot(pinSnap, …), or move the sun before the
// snapshot: one sky; four equal strips: bands; every strip in one frame, then the frame waits: each in its own frame.
import { raw3Page, RAW3_IMPORTMAP } from '../harness/probe-harness.mjs';
import { suite } from '../gate/suite.ts';

const STUBS = {
  '/lib/core.js': `import * as THREE from 'three'; import * as TSL from 'three/tsl'; export { THREE, TSL };
export const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera(), renderer = null;`,
  '/lib/base.js': `export const tee = () => {}, teeNow = tee, report = () => {};
export const bus = { on: () => () => {}, emit() {} };
export const CONFIG = { params: new URLSearchParams('') };`,
  '/lib/render/warmqueue.js': `export const P_AMBIENT = 0; export const warm = async (_n, fn) => fn();`,
};

const PAGE = `<!doctype html><html><body>${RAW3_IMPORTMAP}
<script type="module">
import * as THREE from 'three';
import * as TSL from 'three/tsl';
import { bandedBakeRender, bandCuts } from './lib/sky/sky_baked.js';
import * as fb from './lib/render/framebudget.js';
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

  // "inside a frame callback": set by every rAF callback, cleared by a timer queued from it (timers run after the frame task)
  const origRAF = globalThis.requestAnimationFrame; let inRaf = false;
  globalThis.requestAnimationFrame = (cb) => origRAF((t) => { inRaf = true; setTimeout(() => { inRaf = false; }, 0); cb(t); });
  try {
    // budgeted: a hog takes each frame's free grant and overruns, so bands really WAIT for their turn (aging lets them in)
    { const B = mk(); magenta(B); let boundSeen = 0, sampling = true;
      (function samp() { if (!sampling) return; if (renderer.getRenderTarget() === B) boundSeen++; if (fb.ask('probe-hog')) fb.spent('probe-hog', 40); origRAF(samp); })();
      const d0 = fb.budgetStats().lanes.sky?.denied ?? 0;
      const n = await bandedBakeRender(renderer, scene, cam, B, { cloudPasses: PASSES, passTexelBudget: BUDGET, budget: true });
      sampling = false;
      out.budgeted = { n, waits: (fb.budgetStats().lanes.sky?.denied ?? 0) - d0, boundSeen, ...(await differ(B)) }; }
    // presenting: the renderer as a session would show it to this function
    { const C = mk(); magenta(C); const fakeXr = { isPresenting: true, get enabled() { return renderer.xr.enabled; }, set enabled(v) { renderer.xr.enabled = v; } };
      const rp = new Proxy(renderer, { get(t, k) { if (k === 'xr') return fakeXr; const v = t[k]; return typeof v === 'function' ? v.bind(t) : v; } });
      const calls = []; const origRender = renderer.render;
      renderer.render = function (s, c) { if (isBand(s)) calls.push({ xr: renderer.xr.enabled, inRaf }); return origRender.call(this, s, c); };
      const xrWas = renderer.xr.enabled; renderer.xr.enabled = true;   // a session has it on
      let n;
      try { n = await bandedBakeRender(rp, scene, cam, C, { cloudPasses: PASSES, passTexelBudget: BUDGET, budget: true }); }
      finally { renderer.render = origRender; renderer.xr.enabled = xrWas; }
      out.presenting = { n, calls: calls.length, bad: calls.filter((c) => c.xr || c.inRaf).length, ...(await differ(C)) }; }
  } finally { globalThis.requestAnimationFrame = origRAF; }

  // teardown mid-bake: alive() goes false after 3 strips — the bake stops and says so
  { const D = mk(); let drawn = 0, err = null; const origRender = renderer.render;
    renderer.render = function (s, c) { if (isBand(s)) drawn++; return origRender.call(this, s, c); };
    try { await bandedBakeRender(renderer, scene, cam, D, { cloudPasses: PASSES, passTexelBudget: BUDGET, alive: () => drawn < 3 }); }
    catch (e) { err = String(e?.message ?? e); } finally { renderer.render = origRender; }
    out.teardown = { drawn, err }; }

  // one sky: the live time and sun move after every strip; each strip must draw with the values the bake began with
  { const T = mk(); const sys = { uniforms: { time: { value: 10 }, sunDir: { value: new THREE.Vector3(0.3, 0.8, 0.1) } } };
    const seen = []; const origRender = renderer.render;
    renderer.render = function (s, c) { if (isBand(s)) { const d = sys.uniforms.sunDir.value; seen.push(sys.uniforms.time.value.toFixed(4) + '|' + d.x.toFixed(5) + ',' + d.y.toFixed(5)); } return origRender.call(this, s, c); };
    const nextFrame = () => new Promise((res) => requestAnimationFrame(() => { sys.uniforms.time.value += 0.5; sys.uniforms.sunDir.value.x += 0.001; res(); }));
    let n;
    try { n = await bandedBakeRender(renderer, scene, cam, T, { cloudPasses: PASSES, passTexelBudget: BUDGET, nextFrame, sys }); } finally { renderer.render = origRender; }
    out.oneSky = { n, distinct: [...new Set(seen)], first: seen[0], live: sys.uniforms.time.value.toFixed(4) }; }
  out.gpuGone = gpuGone;
  return out;
}
window.__probe = run().catch((e) => ({ error: String(e && e.stack || e) }));
</script></body></html>`;

const S = suite('sky-banded-bake');
const check = (n, ok, d) => S.check(n, ok, d);
const BACKEND = process.platform === 'win32' ? 'webgpu' : 'webgl';
const R = await raw3Page(PAGE);
// sky_baked.js's neighbours: later routes win over raw3Page's file route
for (const [path, body] of Object.entries(STUBS)) await R.page.route(`http://localhost${path}`, (route) => route.fulfill({ body, contentType: 'text/javascript' }));
let r;
try { r = await R.result(90_000, `backend=${BACKEND}`); } finally { await R.close(); }
if (r.error) check('the page ran', false, r.error + (R.errors.length ? ` | ${R.errors.slice(0, 3).join(' | ')}` : ''));
else {
  console.log('  ', JSON.stringify(r));
  const { plain, budgeted: b, presenting: p, teardown: t, oneSky: o } = r;
  check(`the page drew on the ${BACKEND} backend`, r.backend === BACKEND, r.backend);
  // the cost-weighted cuts for this size and budget (sky_bands.js; why they fall where they do: sky-bands-test)
  check('bands: bandCuts gives 14 cost-weighted strips and the bake draws 14, rows 0,13,24,33,41,47,51,55,57,59,61,62,63,64,128',
    plain.n === 14 && r.cuts.join(',') === '0,13,24,33,41,47,51,55,57,59,61,62,63,64,128', `${plain.n} strips, cuts at rows ${r.cuts.join(',')}`);
  check('…and each strip is drawn in a frame of its own', plain.drawnAt.length === plain.n && new Set(plain.drawnAt).size === plain.n, `drawn in frames ${plain.drawnAt.join(',')}`);
  check('same: banded pixels are byte-identical to the one-draw bake (seam rows included)', plain.d === 0, `${plain.d} of ${r.total} bytes differ; rows ${plain.rows.join(',') || '-'}`);
  check('(setup) the budget really made bands wait', b.waits > 0, String(b.waits));
  check('budgeted: no frame callback finds the bake target bound (sampled once per frame)', b.boundSeen === 0, `${b.boundSeen} frames saw it bound`);
  check('budgeted: byte-identical to the one-draw bake', b.n >= 4 && b.d === 0, `${b.d} bytes differ over ${b.n} strips`);
  check('presenting: every band renders between frames with xr off (never inside an XR frame)', p.calls >= 4 && p.bad === 0, `${p.bad} of ${p.calls} inside a frame or with xr on`);
  check('presenting: byte-identical to the one-draw bake', p.d === 0, `${p.d} bytes differ`);
  check('teardown mid-bake: no strip after the sky is gone, and the bake rejects as cancelled', t.drawn === 3 && /cancel/.test(t.err ?? ''), t);
  check('one sky: every strip draws at the sky time and sun the bake was called with (nothing moves them during its compile here), while the live ones move', o.n >= 4 && o.distinct.length === 1 && o.first === '10.0000|0.30000,0.80000' && o.live !== '10.0000', o);
  // as point-shadow-leak: three's dropped error scope is not a page error only once this page saw its WebGPU device lost (said, not swallowed)
  const DROPPED = 'Error: OperationError: Instance dropped in popErrorScope';
  const errs = R.errors.filter((e) => !(r.gpuGone && e === DROPPED));
  if (r.gpuGone) console.log(`  the WebGPU device was lost: ${r.gpuGone.reason} "${r.gpuGone.message}"; dropped ${R.errors.length - errs.length} × "${DROPPED}"`);
  check('no page errors', errs.length === 0, { gpuGone: r.gpuGone, kept: errs.slice(0, 3) });
}
S.done();
