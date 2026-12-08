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
    draws.push({ sc, cam, toneMapping: this.toneMapping, colorSpace: this.outputColorSpace, xr: this.xr.enabled });
    if (sc?.isQuadMesh && sc.name === 'Render Pipeline' && throwOnQuad) { const e = throwOnQuad; throwOnQuad = null; bound = { stale: true }; throw e; }
  },
  compileAsync: async () => {},
};
const tees = [];
mock.module(lib('core.js'), () => ({ THREE, TSL: {}, scene, renderer, camera }));
mock.module(lib('base.js'), () => ({ bus: { on() {}, emit() {} }, tee: (l) => tees.push(String(l)), teeNow: (l) => tees.push(String(l)), report() {}, CONFIG: { params: new URLSearchParams('') } }));
mock.module(lib('render/warmqueue.js'), () => ({ warm: async (_n, fn) => fn(), warmDepth: async () => {}, P_AMBIENT: 2 }));
mock.module(lib('debug/gputime.js'), () => ({ gpuBegin() {}, gpuEnd() {} }));
mock.module(lib('xr/quadcolour.js'), () => ({ quadMaterial() {} }));

let post = {}, R = {}, settings = null, imported = null;
try { post = await import(lib('render/post.js')); } catch (e) { imported = `post.js: ${e?.message ?? e}`; }
try { R = await import(lib('render/render.js')); } catch (e) { imported = (imported ? imported + '; ' : '') + `render.js: ${e?.message ?? e}`; }
try { ({ settings } = await import(lib('settings.js'))); } catch (e) { imported = (imported ? imported + '; ' : '') + `settings.js: ${e?.message ?? e}`; }
check('P0 post.js, render.js and settings.js import headless', !imported, imported);

const frame = () => { draws.length = 0; try { R.renderWorld?.(); } catch (e) { draws.push({ threw: e?.message ?? String(e) }); } return draws.slice(); };
const plain = (d) => d.length === 1 && d[0].sc === scene && d[0].cam === camera;
const viaPipe = (d) => d.length >= 1 && d.every((x) => x.sc?.isQuadMesh && x.sc.name === 'Render Pipeline') && !d.some((x) => x.sc === scene);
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
  check('P2t tone mapping and colour space once, after glow: the pipeline\'s output transform is on, with the renderer\'s curve', p?.pipe?.outputColorTransform === true && p.pipe._toneMapping === THREE.ACESFilmicToneMapping && p.pipe._outputColorSpace === THREE.SRGBColorSpace,
    p?.pipe && [p.pipe.outputColorTransform, p.pipe._toneMapping, p.pipe._outputColorSpace]);
  check('P2t …and the renderer\'s own output transform is off while the quad draws (not applied twice)', d.length > 0 && d.every((x) => x.toneMapping === THREE.NoToneMapping && x.colorSpace === THREE.ColorManagement.workingColorSpace), d.map((x) => [x.toneMapping, x.colorSpace]));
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
