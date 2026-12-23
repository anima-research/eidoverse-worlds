// post-test — the post-processing pipeline (client/lib/render/post.js) as the live frame meets it: the REAL render.js
// renderWorld, the REAL draw_batches.js, settings.js and post.js, real three r186 node objects (RenderPipeline, pass,
// BloomNode), and a recording renderer in place of the GPU. What a pipeline DRAWS is post-pixels' (a real headless
// browser). What is pinned here is the shape of every frame, and the numbers handed to the GPU:
//   · environment glow (Godot's Environment glow_*) absent / glowEnabled false / junk, or the viewer's post effects off or
//     glow at 0%: the frame is renderer.render(scene, camera), and no pipeline is built
//   · a world that enables it: one pipeline; Godot's numbers in its uniforms (threshold, scale, cap, bloom on the exposed
//     colour; strength compounding per level; levels 2-4 at Godot's 0.8/0.4/0.1); intensity × the viewer's percentage;
//     every edit (blend mode too) moves a uniform and builds nothing; back to none disposes the pipeline and its targets
//   · Screen blends as Godot's, pre-tone-curve, normalised by the curve's white (agx: 16.29, three's AgX ceiling)
//   · an XR session draws plain and keeps the pipeline for the desktop after it
//   · tone mapping and the output colour space are applied once, in the pipeline's output pass
//   · a pipeline that throws, or whose first frame raises a WebGPU validation error, is dropped and the frame drawn plain
//   · on WebGL, the pipeline's scene pass is the world's own pass for syncgate (its links defer, as the plain frame's do)
// Adapted from the render lab's (hep/sky-bloom-v2), whose bloom was sky.bloom, one strength.
//   BUN_RUNTIME_TRANSPILER_CACHE_PATH=0 bun test/client/post-test.mjs
// Mutations (each must go red, run by hand): build when glowEnabled is absent (P1); ignore post.enabled (P1c) or post.glow
// (P1c, P2v); rebuild on an edit (P2b); strength not compounded (P2w); exposure left out of the high pass (P9b); Screen's
// white ignored (P11); XR through the pipeline (P3); no fallback on a throw (P6); state not put back after a throw (P6d).
import { fileURLToPath } from "node:url";
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { mock } from 'bun:test';
import { suite } from "../gate/suite.ts";
GlobalRegistrator.register({ url: 'http://localhost/?world=t&name=p' });
const S = suite("post");
const check = (n, ok, d) => S.check(n, ok, d);
const lib = (f) => fileURLToPath(new URL(`../../client/lib/${f}`, import.meta.url));
// the client's own three (the root install is a second copy): the nodes post.js builds and the pipeline class below must be one instance
const THREE_RAW = await import('../../client/node_modules/three/build/three.webgpu.js');

let pipelinesMade = 0;
class RenderPipeline extends THREE_RAW.RenderPipeline { constructor(...a) { super(...a); pipelinesMade++; } }
const THREE = { ...THREE_RAW, RenderPipeline };

const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera();
let bound = null, throwOnQuad = null;
const draws = [];
const device = { scopes: 0, nextError: null, pushErrorScope() { this.scopes++; }, popErrorScope() { this.scopes--; const e = this.nextError; this.nextError = null; return Promise.resolve(e); } };
const renderer = {
  backend: { isWebGPUBackend: true, device },
  xr: { enabled: false, isPresenting: false, updateCamera() {}, getCamera: () => null },
  toneMapping: THREE.ACESFilmicToneMapping, outputColorSpace: THREE.SRGBColorSpace, toneMappingExposure: 1,
  info: { render: { drawCalls: 0, triangles: 0, points: 0, lines: 0, calls: 0 } },
  getRenderTarget: () => bound, setRenderTarget(t) { bound = t; },
  render(sc, cam) {
    draws.push({ sc, cam, toneMapping: this.toneMapping, colorSpace: this.outputColorSpace, xr: this.xr.enabled, target: bound });
    if (sc?.isQuadMesh && sc.name === 'Render Pipeline' && throwOnQuad) { const e = throwOnQuad; throwOnQuad = null; bound = { stale: true }; throw e; }
  },
  compileAsync: async () => {},
  getDrawingBufferSize: (v) => v.set(320, 180),   // the AO target follows the drawing buffer (render/ao.js)
  // what three's PassNode.updateBefore reads when post.js draws the scene pass itself (under SSIL or TAA)
  getOutputRenderTarget: () => null, getPixelRatio: () => 1, getSize: (v) => v.set(320, 180), getMRT() { return this._mrt ?? null; }, setMRT(m) { this._mrt = m; },
  autoClear: true, autoClearColor: true, autoClearDepth: true, autoClearStencil: true, transparent: true, opaque: true, lighting: null, contextNode: null,
  setClearColor() {}, getClearColor: (c) => c, getClearAlpha: () => 1, getRenderObjectFunction: () => null, setRenderObjectFunction() {}, getActiveCubeFace: () => 0, getActiveMipmapLevel: () => 0, getScissorTest: () => false, setScissorTest() {}, setPixelRatio() {},
  domElement: { toDataURL: () => 'data:image/png;base64,' + 'A'.repeat(3000) },   // capture.js reads the canvas back
};
const tees = [];
mock.module(lib('core.js'), () => ({ THREE, TSL: {}, scene, renderer, camera }));
mock.module(lib('base.js'), () => ({ bus: { on() {}, emit() {} }, tee: (l) => tees.push(String(l)), teeNow: (l) => tees.push(String(l)), report() {}, CONFIG: { params: new URLSearchParams('') } }));
mock.module(lib('render/warmqueue.js'), () => ({ warm: async (_n, fn) => fn(), warmDepth: async () => {}, P_AMBIENT: 2 }));
mock.module(lib('debug/gputime.js'), () => ({ gpuBegin() {}, gpuEnd() {} }));
mock.module(lib('xr/quadcolour.js'), () => ({ quadMaterial() {} }));

let post = {}, R = {}, settings = null, SETTINGS = null, imported = null;
try { post = await import(lib('render/post.js')); } catch (e) { imported = `post.js: ${e?.message ?? e}`; }
try { R = await import(lib('render/render.js')); } catch (e) { imported = (imported ? imported + '; ' : '') + `render.js: ${e?.message ?? e}`; }
try { ({ settings, SETTINGS } = await import(lib('settings.js'))); } catch (e) { imported = (imported ? imported + '; ' : '') + `settings.js: ${e?.message ?? e}`; }
check('P0 post.js, render.js and settings.js import headless', !imported, imported);

const frame = () => { draws.length = 0; try { R.renderWorld?.(); } catch (e) { draws.push({ threw: e?.message ?? String(e) }); } return draws.slice(); };
const plain = (d) => d.length === 1 && d[0].sc === scene && d[0].cam === camera;
// the scene once, into the pipeline's own target, then its output quad
const viaPipe = (d) => d.length === 2 && d[0].sc === scene && !!d[0].target && d[1].sc?.isQuadMesh && d[1].sc.name === 'Render Pipeline';
const dbg = () => { try { const { _pipe, ...r } = post.postDebug(); return r; } catch (e) { return { error: e?.message ?? String(e) }; } };
const live = () => { try { return post.postDebug()._pipe ?? null; } catch { return null; } };
const show = (d) => d.map((x) => x.threw ? `threw ${x.threw}` : x.sc === scene ? 'scene' : x.sc?.name ?? x.sc?.type ?? '?');
const glow = (e) => { try { post.setGlow(e); } catch (err) { return err; } };
const ON = { glowEnabled: true };
const near = (a, b, e = 1e-6) => Math.abs(a - b) <= e;
const viewer = (id, v) => { try { settings.set(id, v); } catch (e) { return e; } };
const u = (k) => live()?.u?.[k]?.value;
const weights = () => { const g = live()?.glow; if (!g) return null; const F = [1, 0.8, 0.6, 0.4, 0.2]; return g.bloomTintColors.map((t, i) => Math.round(F[i] * t.x * 1e6) / 1e6); };

if (process.argv.includes('--case')) {
  const rows = [];
  const row = (n, ok, d) => rows.push([n, !!ok, d]);
  glow(ON); renderer.xr.enabled = true; frame();
  throwOnQuad = new Error('simulated: the output pass failed');
  const d = frame();
  row('P6 the pipeline throws mid-frame: that same frame is drawn plain (renderer.render(scene, camera) after it)', d.some((x) => x.sc === scene && x.cam === camera) && !d.some((x) => x.threw), show(d));
  row('P6 …into the canvas: the target the failed pass left bound is unbound first', bound === null, String(bound));
  row('P6 …the readout: not active, failed, with the message; a clientlog line said it', dbg().active === false && /fail/i.test(String(dbg().why)) && /output pass failed/.test(String(dbg().why)) && tees.some((l) => /post/.test(l) && /output pass failed/.test(l)), { why: dbg().why, tees });
  { const fb = d.find((x) => x.sc === scene);
    row('P6d the fallback frame is drawn with the renderer\'s tone curve and colour space (not the ones the pipeline swapped in)', fb?.toneMapping === THREE.ACESFilmicToneMapping && fb?.colorSpace === THREE.SRGBColorSpace, [fb?.toneMapping, fb?.colorSpace]);
    row('P6d …and xr.enabled as it was before the frame (true) while it draws', fb?.xr === true, fb?.xr);
    row('P6d …and the renderer keeps all three after it', renderer.toneMapping === THREE.ACESFilmicToneMapping && renderer.outputColorSpace === THREE.SRGBColorSpace && renderer.xr.enabled === true, [renderer.toneMapping, renderer.outputColorSpace, renderer.xr.enabled]); }
  const made = pipelinesMade, d2 = frame();
  row('P6 …later frames are plain and build nothing (dropped for this page)', plain(d2) && pipelinesMade === made && !live(), { d: show(d2), pipelinesMade });
  glow({ ...ON, glowIntensity: 2 }); const d3 = frame();
  row('P6 …an environment edit after the failure builds nothing either', plain(d3) && pipelinesMade === made, show(d3));
  console.log('CASE ' + JSON.stringify({ rows }));
  process.exit(0);
}

console.log('ABSENT — every existing world: the plain frame, no pipeline');
{
  let d = frame();
  check('P1 no environment (the boot value): the frame is renderer.render(scene, camera), once, and no pipeline was built', plain(d) && pipelinesMade === 0 && !live(), { d: show(d), pipelinesMade });
  for (const e of [null, {}, { glowEnabled: false, glowIntensity: 3 }, { glowIntensity: 3 }, { glowEnabled: 'yes' }, { glowEnabled: 1 }, { ...ON, glowIntensity: 0 }]) {
    glow(ON); glow(e); d = frame();
    check(`P1b ${JSON.stringify(e)} asks for no glow: plain, nothing built`, plain(d) && pipelinesMade === 0, { d: show(d), pipelinesMade, dbg: dbg() });
  }
  check('P1d the readout says no pipeline, and why (the world\'s environment asks for none)', dbg().active === false && /environment|glowEnabled|glowIntensity/i.test(String(dbg().why)), dbg());
}

console.log('VIEWER — post effects off, or glow at 0%: the viewer pays nothing, whatever the world asks');
{
  check('P1e the viewer\'s rows: post effects on and glow at 100% by default', settings?.effective('post.enabled') === true && settings?.effective('post.glow') === 100, [settings?.effective('post.enabled'), settings?.effective('post.glow')]);
  glow(ON);
  viewer('post.enabled', false); let d = frame();
  check('P1c glowEnabled with this viewer\'s post effects off: plain, nothing built, the readout names the setting', plain(d) && pipelinesMade === 0 && /post effects/.test(String(dbg().why)), { d: show(d), pipelinesMade, why: dbg().why });
  viewer('post.enabled', null); viewer('post.glow', 0); d = frame();
  check('P1c …glow at 0%: plain too, the readout names it', plain(d) && pipelinesMade === 0 && /glow/.test(String(dbg().why)), { d: show(d), pipelinesMade, why: dbg().why });
  viewer('post.glow', null);
}

console.log('WORLD — glowEnabled: one pipeline, Godot\'s numbers');
{
  glow(ON);
  let d = frame();
  check('P2 glowEnabled: the frame goes through one RenderPipeline (its output quad), not a bare scene render', viaPipe(d) && pipelinesMade === 1, { d: show(d), pipelinesMade });
  const p = live();
  check('P2 …the pipeline\'s scene pass draws the live scene through the live camera', p?.scenePass?.isPassNode && p.scenePass.scene === scene && p.scenePass.camera === camera, p && Object.keys(p));
  check('P2 …absent fields are Godot\'s latest defaults: intensity 0.3, strength 1, bloom 0, threshold 1, scale 2, cap 12, Screen',
    p?.glow && near(p.glow.strength.value, 0.3) && near(u('strength'), 1) && near(u('bloom'), 0) && near(p.glow.threshold.value, 1) && near(p.glow.smoothWidth.value, 2) && near(u('cap'), 12) && u('screen') === 1,
    p?.glow && { I: p.glow.strength.value, s: u('strength'), b: u('bloom'), t: p.glow.threshold.value, k: p.glow.smoothWidth.value, cap: u('cap'), screen: u('screen') });
  check('P2w …its five levels weigh Godot latest\'s glow_levels 1-5 (0, 0.8, 0.4, 0.1, 0) at strength 1', JSON.stringify(weights()) === JSON.stringify([0, 0.8, 0.4, 0.1, 0]), weights());
  check('P2 …the readout: active, no reason', dbg().active === true && dbg().why == null, dbg());
  // the pipeline's own transform is replaced by one explicit encode reading the curve from its context, then the dither (render/deband.js)
  check('P2t tone mapping and colour space once, after glow: one encode with the renderer\'s curve (the pipeline\'s context), and the dither after it', p?.pipe?.outputColorTransform === false
    && p.encode?.isRenderOutputNode && p.encode.getToneMapping() === null && p.encode.outputColorSpace === null && p.pipe.outputNode !== p.encode
    && p.pipe._contextData?.toneMapping === THREE.ACESFilmicToneMapping && p.pipe._contextData?.outputColorSpace === THREE.SRGBColorSpace,
    p?.pipe && [p.pipe.outputColorTransform, p.encode?.constructor?.name, p.encode?.getToneMapping?.(), p.pipe._contextData?.toneMapping, p.pipe._contextData?.outputColorSpace]);
  check('P2t …and the renderer\'s own output transform is off while the quad draws (not applied twice)', d.length > 0 && d.slice(-1).every((x) => x.toneMapping === THREE.NoToneMapping && x.colorSpace === THREE.ColorManagement.workingColorSpace), d.map((x) => [x.toneMapping, x.colorSpace]));
  check('P2t …and put back after', renderer.toneMapping === THREE.ACESFilmicToneMapping && renderer.outputColorSpace === THREE.SRGBColorSpace);

  glow({ ...ON, glowIntensity: 1.5, glowStrength: 1.5, glowBloom: 0.2, glowHdrThreshold: 0.8, glowHdrScale: 1, glowHdrLuminanceCap: 20, glowBlendMode: 'additive' }); d = frame();
  check('P2b every field edited live: uniforms move, nothing is built', viaPipe(d) && pipelinesMade === 1 && live() === p
    && near(p.glow.strength.value, 1.5) && near(u('strength'), 1.5) && near(u('bloom'), 0.2) && near(p.glow.threshold.value, 0.8) && near(p.glow.smoothWidth.value, 1) && near(u('cap'), 20) && u('screen') === 0,
    { pipelinesMade, same: live() === p, I: p?.glow?.strength.value, s: u('strength'), b: u('bloom'), t: p?.glow?.threshold.value, k: p?.glow?.smoothWidth.value, cap: u('cap'), screen: u('screen') });
  const w = weights(), want = [0, 0.8, 0.4, 0.1, 0].map((l, k) => Math.round(l * 1.5 ** k * 1e6) / 1e6);
  check('P2w glowStrength compounds per level, as Godot\'s × strength in every downsample: level k (from 0) weighs level × strength^k after the high pass\'s × strength', JSON.stringify(w) === JSON.stringify(want), { w, want });
  glow({ ...ON, glowIntensity: 99, glowStrength: -1, glowHdrLuminanceCap: 1e9, glowBlendMode: 'softlight' }); frame();
  check('P2r out of range (a stale or hand-edited log): held to the registry\'s ranges; an unknown blend mode draws Screen', near(p.glow.strength.value, 8) && near(u('strength'), 0) && near(u('cap'), 256) && u('screen') === 1, { I: p.glow.strength.value, s: u('strength'), cap: u('cap'), screen: u('screen') });
  glow({ ...ON, glowIntensity: 2 }); viewer('post.glow', 50); d = frame();
  check('P2v the viewer\'s glow 50% halves the world\'s intensity, live, nothing built', viaPipe(d) && live() === p && near(p.glow.strength.value, 1), { I: p.glow.strength.value, same: live() === p });
  viewer('post.glow', null);

  const disposed = [];
  p?.scenePass?.renderTarget?.addEventListener('dispose', () => disposed.push('scene'));
  p?.glow?._renderTargetBright?.addEventListener('dispose', () => disposed.push('bright'));
  glow({ glowEnabled: false }); d = frame();
  check('P2c back to none: the frame is plain again, the pipeline gone, its scene target and glow targets disposed', plain(d) && !live() && disposed.includes('scene') && disposed.includes('bright'), { d: show(d), built: !!live(), disposed });
  glow(ON); frame();
  const p2 = live(); let gone = false; p2?.scenePass?.renderTarget?.addEventListener('dispose', () => { gone = true; });
  viewer('post.enabled', false); d = frame();
  check('P2d the viewer turns post effects off live: plain at once, the pipeline disposed', plain(d) && !live() && gone, { d: show(d), built: !!live(), gone });
  viewer('post.enabled', null); d = frame();
  check('P2d …and on again: through a new pipeline', viaPipe(d) && pipelinesMade === 3, { pipelinesMade });
}

console.log('EXPOSURE — Godot\'s first pass is on the exposed colour');
{
  glow(ON); frame();
  const at = (e, tm = THREE.ACESFilmicToneMapping) => { renderer.toneMappingExposure = e; renderer.toneMapping = tm; frame(); return u('exp'); };
  const p = live(), made = pipelinesMade, e2 = at(2), eHalf = at(0.5), none = at(2, THREE.NoToneMapping), e1 = at(1);
  renderer.toneMappingExposure = 1; renderer.toneMapping = THREE.ACESFilmicToneMapping; frame();
  check('P9b the high pass multiplies by the live exposure (2, 0.5), and by 1 with no tone curve (three applies none then)', near(e2, 2) && near(eHalf, 0.5) && near(none, 1) && near(e1, 1), { e2, eHalf, none, e1 });
  check('P9b …an exposure edit moves a uniform and builds nothing', live() === p && pipelinesMade === made, { built: pipelinesMade - made });
  const { bloom: bloomNode } = await import('../../client/node_modules/three/examples/jsm/tsl/display/BloomNode.js');
  const { vec4 } = await import('../../client/node_modules/three/build/three.tsl.js');
  const stockNode = bloomNode(vec4(0), 1, 0, 0), stock = stockNode.highPassFn; stockNode.dispose();
  check('P9 …and the live BloomNode\'s high pass is ours (Godot\'s), not three\'s stock luminance one', !!p?.glow && typeof p.glow.highPassFn === 'function' && p.glow.highPassFn !== stock, typeof p?.glow?.highPassFn);
}

console.log('SCREEN — Godot\'s white per curve');
{
  glow(ON);
  const white = (tm) => { renderer.toneMapping = tm; frame(); return u('white'); };
  const W = { aces: white(THREE.ACESFilmicToneMapping), linear: white(THREE.LinearToneMapping), reinhard: white(THREE.ReinhardToneMapping), agx: white(THREE.AgXToneMapping), neutral: white(THREE.NeutralToneMapping) };
  renderer.toneMapping = THREE.ACESFilmicToneMapping; frame();
  check('P11 Screen normalises by the curve\'s white, as Godot\'s environment_get_white: 1 for aces, linear, reinhard and neutral, 2^4.026069 = 16.29 for agx (three\'s AgX ceiling, Godot\'s tonemap_agx_white)',
    near(W.aces, 1) && near(W.linear, 1) && near(W.reinhard, 1) && near(W.neutral, 1) && near(W.agx, 2 ** 4.026069, 1e-4), W);
}

console.log('REBUILDS — exactly which changes build a pipeline');
{
  glow({ glowEnabled: false }); frame(); glow(ON); frame();
  const steps = [
    ['intensity 0.3 → 2', () => glow({ ...ON, glowIntensity: 2 }), 0],
    ['Screen → additive → Screen', () => { glow({ ...ON, glowBlendMode: 'additive' }); frame(); glow(ON); }, 0],
    ['the viewer\'s glow 100 → 25 → 100', () => { viewer('post.glow', 25); frame(); viewer('post.glow', null); }, 0],
    ['XR in and out', () => { renderer.xr.isPresenting = true; frame(); renderer.xr.isPresenting = false; }, 0],
    ['batching off and on', () => { R.setDrawBatching?.(false); frame(); R.setDrawBatching?.(true); }, 0],
    ['the world loses glow and gains it again', () => { glow({ glowEnabled: false }); frame(); glow(ON); }, 1],
    ['the viewer turns post effects off and on', () => { viewer('post.enabled', false); frame(); viewer('post.enabled', null); }, 1],
  ];
  const got = steps.map(([name, act, want]) => { const n = pipelinesMade; act(); frame(); return [name, pipelinesMade - n, want]; });
  check('P8 edits, XR and batching build nothing; a world gaining glow or the viewer\'s switch builds exactly one', got.every(([, n, want]) => n === want), got);
}

console.log('XR — the eye pass is plain; the pipeline waits for the desktop');
{
  glow(ON); frame();
  const p = live(), made = pipelinesMade; let gone = false;
  p?.scenePass?.renderTarget?.addEventListener('dispose', () => { gone = true; });
  renderer.xr.isPresenting = true;
  const d = frame();
  check('P3 presenting: renderWorld draws the scene with renderer.render (three\'s XR eye pass), not the pipeline; the readout says why', plain(d) && /xr|headset/i.test(String(dbg().why)), { d: show(d), why: dbg().why });
  check('P3b entering XR keeps the pipeline (not disposed, not rebuilt)', live() === p && !gone && pipelinesMade === made, { same: live() === p, gone, pipelinesMade });
  renderer.xr.isPresenting = false;
  const d2 = frame();
  check('P3b leaving XR: the next desktop frame is through the SAME pipeline', viaPipe(d2) && live() === p && pipelinesMade === made, { d: show(d2), pipelinesMade });
}

console.log('AUTO EXPOSURE — Godot 3\'s auto_exposure_*: a pass of the same pipeline, each viewer\'s own');
{
  const ae = (e) => { try { post.setAutoExposure(e); } catch (err) { return err; } };
  const AEON = { autoExposureEnabled: true };
  const node = () => live()?.ae ?? null;
  glow({ glowEnabled: false }); ae(null); frame();
  let made = pipelinesMade, d;
  for (const e of [null, {}, { autoExposureEnabled: false, autoExposureScale: 2 }, { autoExposureScale: 2 }, { autoExposureEnabled: 'yes' }, { autoExposureEnabled: 1 }]) {
    ae(AEON); ae(e); d = frame();
    check(`AE1 ${JSON.stringify(e)} asks for no auto exposure (and no glow): plain, nothing built`, plain(d) && pipelinesMade === made, { d: show(d), dbg: dbg() });
  }
  check('AE1 …the readout says why, naming the field', /autoExposureEnabled/.test(String(dbg().why)), dbg().why);
  ae(AEON); d = frame();
  const n = node();
  check('AE2 autoExposureEnabled alone (no glow): the frame goes through one pipeline, its passes \'ae\', no glow built', viaPipe(d) && pipelinesMade === made + 1 && dbg().passes === 'ae' && !!n && live()?.glow == null, { d: show(d), passes: dbg().passes, glow: !!live()?.glow });
  check('AE2 …absent fields are Godot 3\'s defaults (scale 0.4, speed 0.5, max luma 8) but min luma 0.16, a lift of at most ×2.5', !!n && near(n.uScale.value, 0.4) && near(n.speed, 0.5) && near(n.uLo.value, 0.16) && near(n.uHi.value, 8),
    n && { scale: n.uScale.value, speed: n.speed, lo: n.uLo.value, hi: n.uHi.value });
  check('AE2 …the readout: the world\'s auto exposure and this view\'s adaptation', dbg().autoExposure?.enabled === true && dbg().autoExposure?.viewer === true && !!dbg().autoExposure?.view, dbg().autoExposure);
  ae({ ...AEON, autoExposureScale: 1.2, autoExposureSpeed: 3, autoExposureMinLuma: 0.2, autoExposureMaxLuma: 4 }); d = frame();
  check('AE3 every field edited live: uniforms move, nothing is built', !!n && viaPipe(d) && node() === n && pipelinesMade === made + 1 && near(n.uScale.value, 1.2) && near(n.speed, 3) && near(n.uLo.value, 0.2) && near(n.uHi.value, 4),
    { same: node() === n, scale: n?.uScale.value, speed: n?.speed, lo: n?.uLo.value, hi: n?.uHi.value });
  ae({ ...AEON, autoExposureScale: 1000, autoExposureSpeed: 0, autoExposureMinLuma: 9, autoExposureMaxLuma: -3 }); frame();
  check('AE3 out of range (a stale or hand-edited log): held to the registry\'s ranges (scale ≤ 64, speed ≥ 0.01, luma 0..16); min above max taken in order',
    !!n && near(n.uScale.value, 64) && near(n.speed, 0.01) && near(n.uLo.value, 0) && near(n.uHi.value, 9), { scale: n?.uScale.value, speed: n?.speed, lo: n?.uLo.value, hi: n?.uHi.value });
  ae(AEON); glow(ON); d = frame();
  check('AE4 with glow too: one pipeline holding both (passes \'glow+ae\')', viaPipe(d) && dbg().passes === 'glow+ae' && !!live()?.glow && !!node(), { passes: dbg().passes });
  check('AE4 …glow\'s high pass multiplies by the exposure factor too (its threshold is on the exposed colour; the pixels are post-pixels AE5\'s)', /input\.rgb\.mul\(u\.exp\)\.mul\(F\)/.test(await Bun.file(lib('render/post.js')).text()), '');
  glow({ glowEnabled: false }); frame();

  // the viewer: post effects off, or auto exposure off, or the low tier: no auto exposure, and with no glow nothing built
  const SET = (await import(lib('settings.js'))).SETTINGS;
  check('AE5 the viewer\'s row: auto exposure on by default (medium), off on the low tier (a client may skip it)', settings?.effective('post.autoExposure') === true && SET['post.autoExposure']?.tiers?.low === false,
    [settings?.effective('post.autoExposure'), SET['post.autoExposure']]);
  made = pipelinesMade;
  viewer('post.autoExposure', false); d = frame();
  check('AE5 the viewer turns auto exposure off: plain at once, the pipeline disposed, the readout names the setting', plain(d) && !live() && /auto exposure/.test(String(dbg().why)) && dbg().autoExposure?.viewer === false, { d: show(d), why: dbg().why });
  viewer('post.autoExposure', null); viewer('post.enabled', false); d = frame();
  check('AE5 …post effects off covers it too', plain(d) && !live() && /post effects/.test(String(dbg().why)), { d: show(d), why: dbg().why });
  viewer('post.enabled', null); viewer('tier', 'low'); d = frame();
  check('AE5 …the low tier skips it: plain', plain(d) && !live(), { d: show(d), tier: settings?.tier?.(), ae: settings?.effective('post.autoExposure') });
  viewer('tier', null); d = frame();
  check('AE5 …and back to medium: through a new pipeline', viaPipe(d) && !!node() && pipelinesMade === made + 1, { d: show(d), made: pipelinesMade - made });

  // XR: the eye pass draws plain, so a headset has the exposure tonemapExposure × the sky's
  renderer.xr.isPresenting = true; d = frame(); renderer.xr.isPresenting = false;
  check('AE6 presenting: the headset\'s eye pass is plain (no auto exposure there yet)', plain(d) && /xr|headset/i.test(String(dbg().why)), { d: show(d), why: dbg().why });
  frame();

  // the clock: Godot 3's force on the first frame and after a second's gap; our k = 1 − exp(−speed × dt); settle() forces
  const A = await import(lib('render/autoexposure.js'));
  const st = { toneMapping: 0, toneMappingExposure: 1, outputColorSpace: 'srgb', autoClear: true, _rt: null, getRenderTarget() { return this._rt; }, setRenderTarget(t) { this._rt = t; }, getActiveCubeFace: () => 0, getActiveMipmapLevel: () => 0,
    getRenderObjectFunction: () => null, setRenderObjectFunction() {}, getPixelRatio: () => 1, setPixelRatio() {}, getMRT: () => null, setMRT() {}, getClearColor: (c) => c, setClearColor() {}, getClearAlpha: () => 1,
    getScissorTest: () => false, setScissorTest() {}, quads: [], render(q) { this.quads.push(q.name); } };
  const src = new THREE.Texture(); src.image = { width: 640, height: 360 };
  const a = new A.AutoExposureNode({ value: src }); a.setParams({ scale: 0.4, speed: 0.5, minLuma: 0.05, maxLuma: 8 });
  let t = 1000; a.clock = () => t;
  const step = (ms) => { t += ms; st.quads.length = 0; a.updateBefore({ renderer: st }); return { k: a.k, forced: a.forced, quads: st.quads.slice() }; };
  const s0 = step(0), s1 = step(16), s2 = step(1500), s3 = step(16); a.settle(); const s4 = step(16), s5 = step(0);
  check('AE7 the first frame takes the measured value at once (k 1)', s0.k === 1 && s0.forced === 1, s0);
  check('AE7 …each later frame closes 1 − exp(−speed × dt) of the way (0.5/s, 16 ms: 0.00797)', near(s1.k, 1 - Math.exp(-0.5 * 0.016), 1e-9) && s1.forced === 1, s1);
  check('AE7 …a frame more than a second after the last is set at once (Godot 3), and the next adapts again', s2.k === 1 && s2.forced === 2 && s3.k < 0.01, [s2, s3]);
  check('AE7 …settle() (a still, a new world) sets the next frame at once; a second render in the same instant moves nothing (k 0)', s4.k === 1 && s4.forced === 3 && s5.k === 0, [s4, s5]);
  check('AE7 …each frame is Godot 3\'s chain: measure to 243², shrink 81, 27, 9, 3, then adapt into 1 × 1', JSON.stringify(s1.quads) === JSON.stringify(['AutoExposure [ measure ]', 'AutoExposure [ 81 ]', 'AutoExposure [ 27 ]', 'AutoExposure [ 9 ]', 'AutoExposure [ 3 ]', 'AutoExposure [ adapt ]']), s1.quads);
  check('AE7 …and the renderer\'s target and curve are put back after it', st._rt === null && st.toneMapping === 0, [st._rt, st.toneMapping]);
  a.dispose();
  check('AE8 the twins: one step is Godot\'s lerp then clamp (0.1 → 0.4 at k 0.25: 0.175), bounds taken in order; exposure is scale / luminance, a black view floored at 1e-4',
    near(A.adaptStep(0.1, 0.4, 0.25, 0.05, 8), 0.175) && near(A.adaptStep(0.1, 20, 1, 0.05, 8), 8) && near(A.adaptStep(0.1, 0.001, 1, 0.05, 8), 0.05) && near(A.adaptStep(1, 1, 1, 8, 0.05), 1) && near(A.adaptStep(10, 10, 1, 8, 0.05), 8)
      && near(A.exposureOf(0.4, 0.1), 4) && near(A.exposureOf(0.4, 0), 4000) && near(A.adaptK(64, 1), 1 - Math.exp(-64)) && A.adaptK(64, 1) <= 1,
    [A.adaptStep(0.1, 0.4, 0.25, 0.05, 8), A.exposureOf(0.4, 0)]);
  // a still: capture.js's captureFrame, the real one (the snap and the screenshot command), on the recording renderer, which
  // runs no node updates, so the flag it leaves is the one the GPU frame would read
  const live0 = node(); if (live0) live0.force = false;
  let cap = null; try { cap = (await import(lib('render/capture.js'))).captureFrame(); } catch (e) { cap = `threw ${e?.message ?? e}`; }
  check('AE9 a still (capture.js captureFrame) settles the live view: the frame it draws takes the converged exposure at once', !!live0 && live0.force === true && String(cap).startsWith('data:image/png'), { force: live0?.force, cap: String(cap).slice(0, 60) });
  ae(null); frame();
}

console.log('AMBIENT OCCLUSION — Godot\'s ssao_*: a pass drawn before the scene pass, each viewer\'s cost');
{
  const ssao = (e) => { try { post.setSsao(e); } catch (err) { return err; } };
  glow(null); post.setAutoExposure?.(null); ssao(null); frame();
  for (const e of [null, {}, { ssaoEnabled: false, ssaoIntensity: 4 }, { ssaoIntensity: 4 }, { ssaoEnabled: 'yes' }, { ssaoEnabled: true, ssaoIntensity: 0 }]) {
    ssao({ ssaoEnabled: true }); ssao(e); const made = pipelinesMade, d = frame();
    check(`AO1 ${JSON.stringify(e)} asks for no ambient occlusion: plain, nothing built`, plain(d) && pipelinesMade === made, { d: show(d), dbg: dbg() });
  }
  const row = (await import(lib('settings.js'))).SETTINGS['post.ao'];
  check('AO1b the viewer\'s row: ambient occlusion at 100% by default above the low tier, 0% on it (it draws the scene twice)', settings?.effective('post.ao') === 100 && row?.tiers?.low === 0 && row?.tiers?.medium === 100, { now: settings?.effective('post.ao'), tiers: row?.tiers });
  ssao({ ssaoEnabled: true }); const made = pipelinesMade; let d = frame(); const p = live();
  check('AO2 ssaoEnabled: a pipeline with passes "ao", and the AO\'s own pipeline made beside the main one', dbg().passes === 'ao' && pipelinesMade === made + 2 && !!p?.ao, { passes: dbg().passes, made: pipelinesMade - made });
  check('AO2 …absent fields are Godot\'s defaults: radius 1 m, intensity 2, power 1.5', near(p?.ao?.u.radius.value, 1) && near(p?.ao?.u.intensity.value, 2) && near(p?.ao?.u.power.value, 1.5), p?.ao && { r: p.ao.u.radius.value, i: p.ao.u.intensity.value, pw: p.ao.u.power.value });
  { const A = await import(lib('render/ao.js')), src = (await import('node:fs')).readFileSync(lib('render/ao.js'), 'utf8');
    check('AO2c GTAO\'s obscurance is halved before Godot\'s mapping (GTAO_TO_GODOT 0.5: Godot\'s numbers give about Godot\'s look; an inferred calibration, so a change to it must be deliberate)',
      A.GTAO_TO_GODOT === 0.5 && /float\(1\)\.sub\(smooth\)\.mul\(GTAO_TO_GODOT\)/.test(src), A.GTAO_TO_GODOT); }
  const quads = d.filter((x) => x.sc?.isQuadMesh);
  check('AO3 each frame the AO is drawn first, into its own target, then the main pipeline into the canvas (never nested inside the scene pass)',
    quads.length === 2 && quads[0].target === p?.pre?.target && quads[1].target === null && d.indexOf(quads[0]) < d.indexOf(quads[1]), d.map((x) => [x.sc?.name, x.target === null ? 'canvas' : x.target === p?.pre?.target ? 'pre-pass' : '?']));
  check('AO3 …the AO\'s pipeline writes a value, not a picture: no tone curve or output colour space', p?.pre?.pipe?.outputColorTransform === false, p?.pre?.pipe?.outputColorTransform);
  ssao({ ssaoEnabled: true, ssaoRadius: 99, ssaoIntensity: -3, ssaoPower: 0 }); frame();
  check('AO4 out of range is held to the registry\'s ranges (radius ≤ 16, power ≥ 0.01); a negative intensity is 0, which asks for none', dbg().passes === '' && near(dbg().ssao.radius, 16) && near(dbg().ssao.power, 0.01), dbg().ssao);
  ssao({ ssaoEnabled: true, ssaoRadius: 0.5, ssaoIntensity: 3, ssaoPower: 2 }); const m2 = pipelinesMade; frame(); const q = live();
  ssao({ ssaoEnabled: true, ssaoRadius: 0.25, ssaoIntensity: 1, ssaoPower: 1 }); frame();
  check('AO5 an edit moves uniforms and builds nothing', pipelinesMade === m2 + 2 && live() === q && near(q?.ao?.u.radius.value, 0.25) && near(q?.ao?.u.intensity.value, 1) && near(q?.ao?.u.power.value, 1), { made: pipelinesMade - m2 });
  viewer('post.ao', 25); frame();
  check('AO6 the viewer\'s share multiplies the intensity (25% of 1)', near(live()?.ao?.u.intensity.value, 0.25), live()?.ao?.u.intensity.value);
  viewer('post.ao', 0); d = frame();
  check('AO6 …0% draws plain and keeps nothing', plain(d) && !live() && /ambient occlusion at 0%/.test(String(dbg().why)), { d: show(d), why: dbg().why });
  viewer('post.ao', null); viewer('post.enabled', false); d = frame();
  check('AO6 …post effects off covers it', plain(d) && !live(), show(d));
  viewer('post.enabled', null);
  renderer.xr.isPresenting = true; d = frame(); renderer.xr.isPresenting = false;
  check('AO7 a headset draws plain (no AO there yet)', plain(d), show(d));
  glow(ON); frame();
  check('AO8 with glow too: one pipeline with passes "ao+glow"', dbg().passes === 'ao+glow', dbg().passes);
  ssao(null); glow(null); frame();
}

console.log('INDIRECT LIGHT — Godot\'s ssil_*: the same pre-pass, the bounce added before exposure');
{
  const ssil = (e) => { try { post.setSsil(e); } catch (err) { return err; } };
  const ssao = (e) => { try { post.setSsao(e); } catch (err) { return err; } };
  for (const e of [null, {}, { ssilIntensity: 2 }, { ssilEnabled: 1 }, { ssilEnabled: true, ssilIntensity: 0 }]) {
    ssil({ ssilEnabled: true }); ssil(e); const made = pipelinesMade, d = frame();
    check(`IL1 ${JSON.stringify(e)} asks for no indirect light: plain, nothing built`, plain(d) && pipelinesMade === made, { d: show(d), dbg: dbg() });
  }
  const row = (await import(lib('settings.js'))).SETTINGS['post.ssil'];
  check('IL1b the viewer\'s row: bounce light on at high and ultra, off below (the costliest screen effect)', row?.tiers?.low === 0 && row?.tiers?.medium === 0 && row?.tiers?.high === 100 && row?.tiers?.ultra === 100, row?.tiers);
  viewer('post.ssil', 100);
  ssil({ ssilEnabled: true }); const made = pipelinesMade; let d = frame(); const p = live();
  check('IL2 ssilEnabled: passes "ssil", the pre-pass\'s pipeline beside the main one, drawn first into its own target', dbg().passes === 'ssil' && pipelinesMade === made + 2 && !!p?.pre && !p?.ao && !!p?.ssil
    && d.filter((x) => x.sc?.isQuadMesh)[0]?.target === p?.pre?.target, { passes: dbg().passes, made: pipelinesMade - made });
  check('IL2 …absent fields are Godot\'s defaults: radius 5 m, intensity 1, normal rejection 1 (no light from a face turned away)', near(p?.ssil?.gi?.radius?.value, 5) && near(p?.ssil?.u?.intensity?.value, 1) && near(p?.ssil?.gi?.backfaceLighting?.value, 0),
    p?.ssil && [p.ssil.gi.radius.value, p.ssil.u.intensity.value, p.ssil.gi.backfaceLighting.value]);
  check('IL2 …the scene pass also writes albedo (its MRT holds output and diffuseColor); the radius is in metres (not screen space); no temporal filter (we draw no TAA)',
    !!p?.scenePass?.getMRT?.()?.has?.('diffuseColor') && p?.ssil?.gi?.useScreenSpaceSampling?.value === false && p?.ssil?.gi?.useTemporalFiltering === false, p?.scenePass?.getMRT?.() && Object.keys(p.scenePass.getMRT().outputNodes ?? {}));
  ssil({ ssilEnabled: true, ssilRadius: 2, ssilIntensity: 3, ssilNormalRejection: 0.25 }); const m2 = pipelinesMade; frame();
  check('IL3 an edit moves uniforms and builds nothing', pipelinesMade === m2 && near(p?.ssil?.gi?.radius?.value, 2) && near(p?.ssil?.u?.intensity?.value, 3) && near(p?.ssil?.gi?.backfaceLighting?.value, 0.75), { made: pipelinesMade - m2 });
  viewer('post.ssil', 50); frame();
  check('IL4 the viewer\'s share multiplies the intensity (50% of 3)', near(live()?.ssil?.u?.intensity?.value, 1.5), live()?.ssil?.u?.intensity?.value);
  viewer('post.ssil', 0); d = frame();
  check('IL4 …0% draws plain and keeps nothing', plain(d) && !live() && /indirect light at 0%/.test(String(dbg().why)), { d: show(d), why: dbg().why });
  viewer('post.ssil', 100); ssao({ ssaoEnabled: true }); frame();
  check('IL5 with AO too: one pre-pass for both ("ao+ssil")', dbg().passes === 'ao+ssil' && !!live()?.pre && !!live()?.ao && !!live()?.ssil, dbg().passes);
  ssao(null); ssil(null); viewer('post.ssil', null); frame();
}

console.log('REFLECTIONS — Godot\'s ssr_enabled: marched after the pre-pass, before the scene pass');
{
  const ssr = (e) => post.setSsr(e), row = (await import(lib('settings.js'))).SETTINGS['post.ssr'];
  viewer('post.ssr', 'full'); ssr({}); let d = frame(); const none = plain(d);
  ssr({ ssrEnabled: true }); d = frame(); const p = live(), iS = d.findIndex((x) => x.target === p?.ssr?.rt), iScene = d.findIndex((x) => x.target === p?.scenePass?.renderTarget);
  check('SR1 ssrEnabled draws "ssr" between the pre-pass and the scene pass, whose last frame it reads; a world that does not ask draws plain', none && dbg().passes === 'ssr' && !!p?.pre && !p?.ao && iS >= 0 && iScene > iS, { none, passes: dbg().passes, iS, iScene, d: show(d) });
  viewer('post.ssr', 'off'); d = frame(); const off = plain(d) && !live(); viewer('post.ssr', 'full'); renderer.xr.isPresenting = true; d = frame(); renderer.xr.isPresenting = false;
  check('SR2 the viewer\'s off, and a headset, draw plain; off on low and medium by itself', off && plain(d) && row.tiers.low === 'off' && row.tiers.medium === 'off' && row.tiers.high === 'half' && row.tiers.ultra === 'full', { off, row: row.tiers });
  ssr(null); viewer('post.ssr', null); frame();
}

console.log('SCREEN-SPACE AA — Godot\'s screen_space_aa beside MSAA: SMAA after the tone curve, before the sRGB encode');
{
  glow({ glowEnabled: false }); let d = frame();
  check('P13 screen-space AA is off at the medium tier (the default): the plain frame; on at high and ultra (measured 0.13-0.18 ms at 1080p)',
    settings?.tier?.() === 'medium' && settings?.effective('render.screenSpaceAA') === 'off' && plain(d) && !live()
      && SETTINGS?.['render.screenSpaceAA']?.tiers?.high === 'smaa' && SETTINGS?.['render.screenSpaceAA']?.tiers?.ultra === 'smaa' && SETTINGS?.['render.screenSpaceAA']?.tiers?.low === 'off',
    { tier: settings?.tier?.(), v: settings?.effective('render.screenSpaceAA'), d: show(d) });
  const made = pipelinesMade;
  viewer('render.screenSpaceAA', 'smaa'); d = frame();
  const p = live(), o = p?.encode, inner = p?.aa?.textureNode?.node;   // o: the encode, under the dither (render/deband.js)
  check('P13 smaa: the frame goes through one pipeline whose only pass is SMAA', viaPipe(d) && pipelinesMade === made + 1 && p?.key === 'smaa' && p?.aa?.constructor?.name === 'SMAANode', { d: show(d), key: p?.key, aa: p?.aa?.constructor?.name });
  check('P13b SMAA reads the tone-mapped picture in linear (the curve once, before it) and the encode comes after it (no curve twice)',
    p?.pipe?.outputColorTransform === false && o?.isRenderOutputNode && o.getToneMapping() === THREE.NoToneMapping && o.outputColorSpace === THREE.SRGBColorSpace
      && inner?.isRenderOutputNode && inner.getToneMapping() === THREE.ACESFilmicToneMapping && inner.outputColorSpace === THREE.LinearSRGBColorSpace,
    { oct: p?.pipe?.outputColorTransform, out: [o?.getToneMapping?.(), o?.outputColorSpace], inner: [inner?.constructor?.name, inner?.getToneMapping?.(), inner?.outputColorSpace] });
  viewer('post.enabled', false); d = frame();
  check('P13c post effects off (the comfort switch) leaves screen-space AA on: it is a quality setting, not a world effect', viaPipe(d) && live()?.key === 'smaa', { d: show(d), key: live()?.key });
  viewer('post.enabled', null);
  const before = pipelinesMade; renderer.toneMapping = THREE.AgXToneMapping; d = frame();
  check('P13d a new tone curve rebuilds the pipeline with it (the curve is named at build)', pipelinesMade === before + 1 && live()?.aa?.textureNode?.node?.getToneMapping?.() === THREE.AgXToneMapping, { made: pipelinesMade - before });
  renderer.toneMapping = THREE.ACESFilmicToneMapping; frame();
  glow(ON); d = frame();
  check('P13e with glow too: one pipeline, both passes, SMAA last', viaPipe(d) && live()?.key === 'glow+smaa' && live()?.glow && live()?.aa, live()?.key);
  viewer('render.screenSpaceAA', null); glow({ glowEnabled: false }); d = frame();
  check('P13f back off: plain, and the pipeline is gone', plain(d) && !live(), show(d));
}

console.log('BATCHING, GPU LOST');
{
  R.setDrawBatching?.(false); glow(ON); let d = frame();
  check('P4 batching off: still through the pipeline', viaPipe(d), show(d));
  R.setDrawBatching?.(true);
  glow({ glowEnabled: false }); frame(); const made = pipelinesMade;
  globalThis.__gpuLost = { fired: true }; glow(ON); d = frame();
  check('P5 a lost GPU: renderWorld draws nothing and builds no pipeline', d.length === 0 && pipelinesMade === made && !live(), { d: show(d), pipelinesMade });
  delete globalThis.__gpuLost;
}

console.log('SYNCGATE — the pipeline\'s scene pass is the world\'s own pass');
{
  glow(ON); frame();
  const sg = await import(lib('render/syncgate.js'));
  const asked = []; let rt = null;
  const be = { isWebGLBackend: true, parallel: { COMPLETION_STATUS_KHR: 1 }, createRenderPipeline(ro, promises) { asked.push(promises); if (promises) promises.push(Promise.resolve()); } };
  sg.installSyncGate({ backend: be, getRenderTarget: () => rt }, { tee() {} });
  const ro = { object: { name: 'thing', type: 'Mesh' }, material: { type: 'MeshStandardNodeMaterial' }, pipeline: { fragmentProgram: { code: 'x' } } };
  rt = null; be.createRenderPipeline(ro, null);
  rt = live()?.scenePass?.renderTarget ?? { stand: 'no pipeline' }; be.createRenderPipeline(ro, null);
  rt = { isRenderTarget: true, name: 'a bake' }; be.createRenderPipeline(ro, null);
  check('P7 a link met in the pipeline\'s scene pass defers as one on the canvas does; one in someone\'s own target still blocks', Array.isArray(asked[0]) && Array.isArray(asked[1]) && asked[2] === null, asked.map(Array.isArray));
}

console.log('STALE SCOPE, SCENE / CAMERA, WEBGPU ERROR');
{
  glow({ glowEnabled: false }); frame(); glow(ON);
  const pop0 = device.popErrorScope; let release = null; device.popErrorScope = function () { this.scopes--; return new Promise((q) => { release = q; }); };
  frame(); const a = live(); device.popErrorScope = pop0;
  glow({ glowEnabled: false }); frame(); glow(ON); frame(); const b = live();
  release?.({ message: 'simulated: a late validation error from the pipeline before' });
  for (let i = 0; i < 4; i++) await Promise.resolve();
  let d = frame();
  check('P6c a late error from a torn-down pipeline\'s scope leaves the newer pipeline drawing', !!a && !!b && a !== b && live() === b && viaPipe(d) && !dbg().failed, { d: show(d), failed: dbg().failed });
  const p = live(), made = pipelinesMade, cam2 = new THREE.PerspectiveCamera();
  let gone = false; p?.scenePass?.renderTarget?.addEventListener('dispose', () => { gone = true; });
  draws.length = 0; post.postPass(renderer, scene, cam2)?.();
  check('P10 another camera: the old pipeline is disposed and one new one draws through it', gone && live()?.scenePass?.camera === cam2 && pipelinesMade === made + 1, { gone, built: pipelinesMade - made });
  frame();
  glow({ glowEnabled: false }); frame(); glow(ON);
  device.nextError = { message: 'simulated: textureGather on a multisampled depth texture' };
  d = frame();
  check('P6b the first frame of a new pipeline is drawn inside a WebGPU validation error scope, popped', viaPipe(d) && device.scopes === 0 && device.nextError === null, { d: show(d), scopes: device.scopes });
  for (let i = 0; i < 4; i++) await Promise.resolve();
  const made2 = pipelinesMade; d = frame();
  check('P6b …the error drops the pipeline: the next frame is plain, nothing rebuilt; the readout and a clientlog line say why', plain(d) && !live() && pipelinesMade === made2 && /textureGather/.test(String(dbg().why)) && tees.some((l) => /textureGather/.test(l)), { d: show(d), why: dbg().why });
}

console.log('FALLBACK — a pipeline that throws is dropped, the frame drawn plain, and the readout says so (child)');
{
  const child = Bun.spawnSync([process.execPath, fileURLToPath(import.meta.url), '--case', 'throw'], { env: { ...process.env }, stdout: 'pipe', stderr: 'pipe' });
  const line = child.stdout.toString().split('\n').find((l) => l.startsWith('CASE '));
  let r = null; try { r = JSON.parse(line.slice(5)); } catch {}
  check('P6 the child ran', !!r, child.stdout.toString().slice(-400) + child.stderr.toString().slice(-400));
  for (const [name, ok, detail] of r?.rows ?? []) check(name, ok, detail);
}

S.done();
