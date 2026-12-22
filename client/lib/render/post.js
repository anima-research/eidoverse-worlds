// post — the passes after the scene: the post-processing pipeline. Glow is its first pass: Godot 4's Environment glow
// (the `environment` component's glow* fields; defaults are Godot's latest, which changed after 4.4), on three's
// BloomNode. The world owns the look; each viewer owns the cost and their comfort (settings.js post.enabled, post.glow:
// a percentage of the world's intensity, VRChat's users asked for years). R: "the world owner should control *what*
// lighting, and the user should only control perf/quality of said lighting so they can run it".
// Re-homed from the render lab's sky.bloom (hep/sky-bloom-v2): its pipeline, its failure handling, its tests.
//
// One three RenderPipeline (TSL): pass(scene, camera) → BloomNode → the pipeline's output pass, which applies the tone
// curve and the output colour space once, after the glow: the same place the plain path applies them.
//
// Ambient occlusion (render/ao.js, Godot 4's ssao_*) is drawn BEFORE that pipeline each frame, by a pipeline of its own
// (pre-pass → GTAO → its target), and read inside the scene pass's lighting, on the ambient light only. It keeps the pipeline
// alive without glow, like auto exposure; the viewer's post.ao is a share of its intensity (0% builds nothing).
// Screen-space indirect light (render/ssil.js, Godot 4's ssil_*) reads the same pre-pass and the scene pass's colour and
// albedo, and its bounce is added into the scene colour (a pass of its own) before TAA, exposure and glow; the viewer's post.ssil is a share of it.
// TAA (render/taa.js, render.screenSpaceAA 'taa') resolves that lit colour (bounce included), jittered and with velocity, before exposure and glow.
//
// Godot's glow, mapped (servers/rendering/renderer_rd/shaders/effects/copy.glsl and tonemap.glsl, master):
//   · first pass, on the EXPOSED colour: × strength, then feedback = max(smoothstep(threshold, threshold + scale,
//     max(r, g, b)), bloom), then min(colour × feedback, cap). three applies exposure later, in its output pass, so the
//     high pass multiplies by the live exposure itself (uExp) and the composite divides it back out.
//   · levels: Godot's glow level k sits at 1/2^(k+1) of the screen, as BloomNode's mip k does (1/2 … 1/32), and each
//     downsample multiplies by strength again, so level k (from 0) weighs glow_levels[k] × strength^k (the first × strength
//     is in the high pass). Godot latest's levels 1-5 are 0, 0.8, 0.4, 0.1, 0 (6 and 7 are 0, and BloomNode has five);
//     they go through BloomNode's per-mip tint, divided by its own fixed factors. Reserved: the levels are fixed here.
//   · intensity: BloomNode's strength. The viewer's percentage multiplies it.
//   · blend: additive (colour + glow) or Screen, Godot's pre-tone-curve form normalised by the curve's white:
//     colour + glow − colour × glow / white, the glow clamped to [0, white] (tonemap.js screenWhite), and never below the
//     colour (Godot's darkens a colour above white: we differ, see the composite).
// What differs from Godot: three's blur kernels (6..22-tap gaussians per mip, not Godot's 9-tap per level), three thresholds
// the full-colour half-res copy before blurring where Godot blurs first, and Godot's Karis firefly weighting is not done.
//
// Auto exposure (render/autoexposure.js, Godot 3's auto_exposure_*) is the pipeline's other pass: while the world asks for it
// (autoExposureEnabled) and the viewer has not turned it off (post.enabled, post.autoExposure), the pipeline is built even with
// no glow, since the measurement needs the scene's colour before exposure, which the plain path never holds. Its factor
// multiplies the scene colour ahead of the output pass, so the picture is exposed at tonemapExposure × the sky's (the output
// pass's toneMappingExposure) × scale / the adapted luminance, and glow's high pass reads the same factor: Godot's glow
// threshold is on the exposed colour, so auto exposure moves what glows. A headset draws plain (no auto exposure: exposure is
// tonemapExposure × the sky's, which every world must look right at); the in-world VR quads are kept out of the
// curve by the plain path's output pass (panelmark.js keepPanels), so a headset that ever draws this pipeline needs that here too.
//
// The plain path stays the plain path: with no glow asked for (glowEnabled absent or false, intensity 0) or the viewer's
// post effects off or glow at 0%, nothing is built and the frame is renderer.render(); losing the last pass disposes the
// pipeline and its targets. Every edit moves a uniform; only a pass appearing or going builds. While an XR session presents
// the eye pass is the plain render (no glow in a headset yet); the pipeline is kept for the desktop after exit.
// A pipeline that fails (a throw building or drawing it; a WebGPU validation error in its first frames) is dropped for
// the rest of the page, the frame drawn plain, a clientlog line written; postDebug() says why. A reload tries again.
import { THREE } from '../core.js';
import { tee } from '../base.js';
import { settings } from '../settings.js';
import { screenWhite } from './tonemap.js';
import { COMPONENTS } from '../../../shared/protocol/componentspec.js';
import { pass, mrt, output, diffuseColor, texture, Fn, smoothstep, max, min, vec3, vec4, uniform, clamp, mix, float, renderOutput } from 'three/tsl';
import { bloom as bloomNode } from 'three/addons/tsl/display/BloomNode.js';
import { smaa as smaaNode } from 'three/addons/tsl/display/SMAANode.js';
import { autoExposure, AE_ABSENT, exposureOf } from './autoexposure.js';
import { makePrePass } from './prepass.js';
import { makeAo, aoContext, aoVisibility, SSAO_ABSENT } from './ao.js';
import { makeSsil, SSIL_ABSENT } from './ssil.js';
import { makeTaa, taaVelocityOutput, taaReactiveOutput, TAA_SAMPLES } from './taa.js';
import { deband } from './deband.js';

// absent = Godot latest's default for each field (the registry's absentMeans say the same)
export const GLOW_ABSENT = Object.freeze({ enabled: false, intensity: 0.3, strength: 1, bloom: 0, blendMode: 'screen', hdrThreshold: 1, hdrScale: 2, hdrLuminanceCap: 12 });
export const GLOW_LEVELS = Object.freeze([0, 0.8, 0.4, 0.1, 0]);   // Godot latest's glow_levels/1..5 (reserved: fixed)
const BLOOM_FACTORS = [1, 0.8, 0.6, 0.4, 0.2];                       // BloomNode's own per-mip factors at radius 0
const FIELD = { intensity: 'glowIntensity', strength: 'glowStrength', bloom: 'glowBloom', hdrThreshold: 'glowHdrThreshold', hdrScale: 'glowHdrScale', hdrLuminanceCap: 'glowHdrLuminanceCap' };
const RANGES = COMPONENTS.environment.ranges, MODES = COMPONENTS.environment.enums.glowBlendMode;
const WATCH_FRAMES = 3;   // a new pipeline's first frames run inside a WebGPU error scope

const num = (e, k) => { const v = e?.[FIELD[k]], r = RANGES[FIELD[k]]; return typeof v === 'number' && Number.isFinite(v) ? Math.min(r.max, Math.max(r.min, v)) : GLOW_ABSENT[k]; };
let G = { ...GLOW_ABSENT };
/** The world's glow, from its environment (sky.js applyWorldEnvironment, beside the exposure; null = none). Fields out of
 *  the registry's ranges are held to them; an unknown blend mode draws Screen (the door refuses both: a stale log). */
export function setGlow(e) {
  G = { enabled: e?.glowEnabled === true, blendMode: MODES.includes(e?.glowBlendMode) ? e.glowBlendMode : GLOW_ABSENT.blendMode,
    ...Object.fromEntries(Object.keys(FIELD).map((k) => [k, num(e, k)])) };
  if (built) tune(built);
}

// auto exposure: absent = Godot 3's default for each field; out of range held to the registry's ranges
const AE_FIELD = { scale: 'autoExposureScale', speed: 'autoExposureSpeed', minLuma: 'autoExposureMinLuma', maxLuma: 'autoExposureMaxLuma' };
const aeNum = (e, k) => { const v = e?.[AE_FIELD[k]], r = RANGES[AE_FIELD[k]]; return typeof v === 'number' && Number.isFinite(v) ? Math.min(r.max, Math.max(r.min, v)) : AE_ABSENT[k]; };
let AE = { ...AE_ABSENT };
/** The world's auto exposure, from its environment (sky.js applyWorldEnvironment, beside glow; null = none). */
export function setAutoExposure(e) {
  AE = { enabled: e?.autoExposureEnabled === true, ...Object.fromEntries(Object.keys(AE_FIELD).map((k) => [k, aeNum(e, k)])) };
  if (built?.ae) built.ae.setParams(AE);
}
// ambient occlusion (render/ao.js, Godot 4's ssao_*): absent = Godot's default for each field; out of range held to the registry's
const SSAO_FIELD = { radius: 'ssaoRadius', intensity: 'ssaoIntensity', power: 'ssaoPower' };
const ssaoNum = (e, k) => { const v = e?.[SSAO_FIELD[k]], r = RANGES[SSAO_FIELD[k]]; return typeof v === 'number' && Number.isFinite(v) ? Math.min(r.max, Math.max(r.min, v)) : SSAO_ABSENT[k]; };
let SSAO = { ...SSAO_ABSENT };
/** The world's ambient occlusion, from its environment (sky.js applyWorldEnvironment, beside glow; null = none). */
export function setSsao(e) {
  SSAO = { enabled: e?.ssaoEnabled === true, ...Object.fromEntries(Object.keys(SSAO_FIELD).map((k) => [k, ssaoNum(e, k)])) };
  if (built) tune(built);
}
// screen-space indirect light (render/ssil.js, Godot 4's ssil_*): absent = Godot's default; out of range held to the registry's
const SSIL_FIELD = { radius: 'ssilRadius', intensity: 'ssilIntensity', normalRejection: 'ssilNormalRejection' };
const ssilNum = (e, k) => { const v = e?.[SSIL_FIELD[k]], r = RANGES[SSIL_FIELD[k]]; return typeof v === 'number' && Number.isFinite(v) ? Math.min(r.max, Math.max(r.min, v)) : SSIL_ABSENT[k]; };
let SSIL = { ...SSIL_ABSENT };
/** The world's screen-space indirect light, from its environment (sky.js applyWorldEnvironment, beside the AO; null = none). */
export function setSsil(e) {
  SSIL = { enabled: e?.ssilEnabled === true, ...Object.fromEntries(Object.keys(SSIL_FIELD).map((k) => [k, ssilNum(e, k)])) };
  if (built) tune(built);
}
/** A still: one draw, or under TAA TAA_SAMPLES draws averaged (the first unjittered; taa.js still), so a capture is antialiased
 *  as SMAA's or better (TS1). When TAA is not built yet, one draw more comes first, the one that builds it (or draws plain): 17.
 *  The average ends early when a draw does not reach the pipeline (a headset, the curtain, a held world, a lost GPU) or rebuilds it. */
export function drawStill(draw) {
  if (!built?.taa) draw();
  const t = built?.taa; if (!t) return;
  try {
    for (let k = 0; k < TAA_SAMPLES && built?.taa === t; k++) { t.still(k); const n = drawn; draw(); if (drawn === n) break; }
  } finally { t.still(null); }
}
/** The next frame takes the converged exposure at once (a still or an agent's snapshot: capture.js; a new world). */
export function settleExposure() { built?.ae?.settle(); built?.taa?.reset(); }

const viewerGlow = () => (settings.effective('post.enabled') ? settings.effective('post.glow') / 100 : 0);
const viewerAo = () => (settings.effective('post.enabled') ? (settings.effective('post.ao') ?? 100) / 100 : 0);
const viewerSsil = () => (settings.effective('post.enabled') ? (settings.effective('post.ssil') ?? 100) / 100 : 0);
let built = null;          // { pipe, scenePass, glow, ae, pre, ao, ssil, litPass, taa, explicit, u, scene, camera, key, frames, smaaCurve, aa, encode }
let failed = null;
let builds = 0, active = false, why = 'no pass asked: the world\'s environment sets no glowEnabled';

// each pass: null = drawn, else why not
function glowWhyNot() {
  if (!G.enabled) return 'no pass asked: the world\'s environment sets no glowEnabled';
  if (!settings.effective('post.enabled')) return 'off: this viewer\'s post effects';
  if (!(viewerGlow() > 0)) return 'off: this viewer\'s glow at 0%';
  if (!(G.intensity > 0)) return 'no pass asked: glowIntensity 0';
  return null;
}
function aeWhyNot() {
  if (!AE.enabled) return 'no auto exposure asked: autoExposureEnabled';
  if (!settings.effective('post.enabled')) return 'off: this viewer\'s post effects';
  if (!settings.effective('post.autoExposure')) return 'off: this viewer\'s auto exposure';
  return null;
}
function aoWhyNot() {
  if (!SSAO.enabled) return 'no ambient occlusion asked: ssaoEnabled';
  if (!settings.effective('post.enabled')) return 'off: this viewer\'s post effects';
  if (!(viewerAo() > 0)) return 'off: this viewer\'s ambient occlusion at 0%';
  if (!(SSAO.intensity > 0)) return 'no ambient occlusion asked: ssaoIntensity 0';
  return null;
}
function ssilWhyNot() {
  if (!SSIL.enabled) return 'no indirect light asked: ssilEnabled';
  if (!settings.effective('post.enabled')) return 'off: this viewer\'s post effects';
  if (!(viewerSsil() > 0)) return 'off: this viewer\'s indirect light at 0%';
  if (!(SSIL.intensity > 0)) return 'no indirect light asked: ssilIntensity 0';
  return null;
}
// screen-space AA is the viewer's quality setting, not a world effect: post.enabled (the comfort switch) does not gate it
const aaWhyNot = (k) => (settings.effective('render.screenSpaceAA') === k ? null : 'off: this viewer\'s screen-space antialiasing');
/** [key, why]: key names the passes ('ao', 'ssil', 'taa', 'glow', 'ae', 'smaa', joined by '+' in that order), '' for none */
function wanted() {
  if (failed) return ['', `failed: ${failed}`];
  const o = aoWhyNot(), i = ssilWhyNot(), t = aaWhyNot('taa'), g = glowWhyNot(), a = aeWhyNot(), m = aaWhyNot('smaa');
  const key = [!o && 'ao', !i && 'ssil', !t && 'taa', !g && 'glow', !a && 'ae', !m && 'smaa'].filter(Boolean).join('+');
  return [key, key ? null : [...new Set([o, i, t, g, a, m])].join('; ')];
}
// the scene pass's outputs (albedo for SSIL, velocity for TAA), one MRT per set for the page so builds are reused (as ao.js's context)
const MRTS = new Map();
const sceneMrt = (albedo, vel) => {
  const k = `${albedo}${vel}`; if (MRTS.has(k)) return MRTS.get(k);
  const m = mrt({ output, ...(albedo && { diffuseColor }), ...(vel && { velocity: taaVelocityOutput(), reactive: taaReactiveOutput() }) });
  if (vel) for (const k of ['velocity', 'reactive']) m.setBlendMode(k, new THREE.BlendMode(THREE.MaterialBlending));   // a transparent surface's 0 blends to no change (TV7)
  MRTS.set(k, m); return m;
};

// what three multiplies the scene colour by before its curve: toneMappingExposure, or nothing with no curve (ToneMappingNode)
const exposure = (r) => (r.toneMapping === THREE.NoToneMapping ? 1 : Math.max(r.toneMappingExposure ?? 1, 1e-4));
function tune(b) {
  if (b.ae) b.ae.setParams(AE);
  if (b.ao) b.ao.set({ ...SSAO, intensity: SSAO.intensity * viewerAo() });
  if (b.ssil) b.ssil.set({ ...SSIL, intensity: SSIL.intensity * viewerSsil() });
  if (!b.glow) return;
  b.glow.strength.value = G.intensity * viewerGlow();
  b.glow.threshold.value = G.hdrThreshold; b.glow.smoothWidth.value = G.hdrScale;
  b.u.strength.value = G.strength; b.u.bloom.value = G.bloom; b.u.cap.value = G.hdrLuminanceCap; b.u.screen.value = G.blendMode === 'screen' ? 1 : 0;
  b.glow.bloomTintColors.forEach((t, k) => t.setScalar(GLOW_LEVELS[k] * G.strength ** k / BLOOM_FACTORS[k]));
}

function teardown() {
  const b = built; built = null;
  if (!b) return;
  b.pipe.dispose(); b.glow?.dispose(); b.ae?.dispose(); b.ao?.dispose(); b.ssil?.dispose(); b.litPass?.dispose(); b.pre?.dispose(); b.aa?.dispose(); b.taa?.dispose(); b.scenePass.dispose();
}

function build(renderer, scene, camera, key) {
  const pipe = new THREE.RenderPipeline(renderer);
  const passes = key.split('+');
  // single-sampled under TAA, as Godot's: the jitter antialiases, and the resolve loads the pass's texels
  const scenePass = pass(scene, camera, { samples: passes.includes('taa') ? 0 : renderer.samples });   // set now: draw() may draw it before the pipeline sets it up
  scenePass.renderTarget.isWorldPass = true;   // the world's own pass for syncgate: a WebGL link met here defers a frame
  // every draw renews the passes: three runs FRAME nodes once per ANIMATION frame, and a still is a second draw inside one
  // (capture.js renders from a socket message, outside the loop), which composited the loop's last scene pass from the last
  // pose (glow since 41b8b9d77). RENDER: once per render of the output quad, i.e. once per draw (post-pixels PXA9)
  scenePass.updateBeforeType = THREE.NodeUpdateType.RENDER;
  // …except under SSIL or TAA, where draw() draws it itself, then the lit colour, then the resolve (Godot's and Bevy's order),
  // and nothing that reads it draws it again
  const explicit = passes.includes('taa') || passes.includes('ssil');
  if (explicit) scenePass.updateBeforeType = THREE.NodeUpdateType.NONE;
  const color = scenePass.getTextureNode('output');
  const u = { exp: uniform(1), strength: uniform(1), bloom: uniform(0), cap: uniform(12), screen: uniform(1), white: uniform(1) };
  // ambient occlusion (render/ao.js): drawn before this pipeline each frame (draw below), read inside the scene pass's
  // lighting through the page's one AO context. Set on the renderer around the scene pass only, not as the pass's
  // contextNode: a PassNode merges its contextNode into a context of its own, a new id per pipeline, and every material
  // is built again for each (the render lab's out-of-memory, 11-28). Restored after, so the post passes never read it
  // the screen-space pre-pass (render/prepass.js: depth, normals) is drawn first, by its own pipeline, for AO and SSIL both
  const pre = passes.includes('ao') || passes.includes('ssil') ? makePrePass(renderer, scene, camera) : null;
  const ao = passes.includes('ao') ? makeAo(pre, camera) : null;
  if (ao) {
    const up = scenePass.updateBefore.bind(scenePass);
    scenePass.updateBefore = (frame) => {
      const r = frame.renderer, prev = r.contextNode;
      r.contextNode = aoContext(r);
      try { return up(frame); } finally { r.contextNode = prev; }
    };
  }
  // auto exposure: its factor × the colour it measures (the scene's, the lit colour, or TAA's), ahead of the output pass's
  // toneMappingExposure. ORDER MATTERS: three runs updateBefore nodes in the order the output graph first meets them, so `ac`
  // (this node) is met before the glow below, whose high pass reads this frame's adapted value (post-pixels PXA8 goes red if not)
  // screen-space indirect light (render/ssil.js): the bounce added into the scene colour, in a pass of its own (the scene pass
  // also writes albedo, one MRT for the page), as Godot adds SSIL inside the lit colour: TAA, auto exposure and glow all see it
  let ssil = null, taa = null, litPass = null, seen = color;
  if (passes.includes('ssil') || passes.includes('taa')) scenePass.setMRT(sceneMrt(passes.includes('ssil'), passes.includes('taa')));
  if (passes.includes('ssil')) {
    ssil = makeSsil(scenePass, pre, camera, ao ? aoVisibility() : null);
    litPass = makeLitPass(vec4(color.rgb.add(ssil.bounce), color.a)); seen = litPass.out;
  }
  // TAA (render/taa.js) on that colour, before auto exposure and glow, as Godot's
  if (passes.includes('taa')) {
    scenePass.getTexture('reactive').type = THREE.UnsignedByteType;   // a coverage: one byte
    taa = makeTaa(renderer, seen, scenePass.getTextureNode('velocity'), scenePass.getTextureNode('reactive'));
    seen = taa.out;
  }
  const lit = seen.rgb;
  const ae = passes.includes('ae') ? autoExposure(seen) : null;
  const ac = ae ? lit.mul(ae) : lit;
  let out = ac, glow = null;
  if (passes.includes('glow')) {
    glow = bloomNode(seen, 1, 0, 1);
    glow.updateBeforeType = THREE.NodeUpdateType.RENDER;   // once per draw, as the scene pass
    const F = ae ? ae.factor : float(1);   // the factor alone in the high pass's own material (no second updateBefore)
    // Godot's first pass (copy.glsl FLAG_GLOW_FIRST_PASS) in place of three's luminance high pass; read at the node's first frame
    glow.highPassFn = Fn(({ input, threshold, smoothWidth }) => {
      const c = input.rgb.mul(u.exp).mul(F).mul(u.strength);
      const feedback = max(smoothstep(threshold, threshold.add(smoothWidth), max(c.r, max(c.g, c.b))), u.bloom);
      return vec4(min(c.mul(feedback), vec3(u.cap)), 1);
    });
    // the composite, back in scene-linear units (÷ exposure): additive c + g/e; Screen (Godot's, exposed) c + gc/e − c·gc/white,
    // never below c (c here already × the auto exposure factor). WE DIFFER FROM GODOT HERE: its formula assumes the colour is at
    // most white, so a colour above it is pulled DOWN toward white (an emitter's white-hot core under a full glow went
    // lavender-grey, 12-08); Screen should only brighten
    const g = glow.rgb, gc = clamp(g, 0, u.white);
    const screened = max(ac, ac.add(gc.div(u.exp)).sub(ac.mul(gc).div(u.white)));
    out = mix(ac.add(g.div(u.exp)), screened, u.screen);
  }
  // the pipeline's own output transform, then the dither after its encode (render/deband.js); the curve stays the context's
  pipe.outputColorTransform = false;
  let encode = renderOutput(vec4(out, color.a));
  pipe.outputNode = deband(encode);
  // screen-space AA (Godot's screen_space_aa, SMAA 1x medium): on the tone-mapped picture before its sRGB encode, as three's
  // SMAANode asks. The pipeline's own output transform is replaced by the two halves around it, with the curve named at build
  // (a curve change rebuilds: postPass); exposure stays live (ToneMappingNode reads renderer.toneMappingExposure)
  const smaaCurve = passes.includes('smaa') ? renderer.toneMapping : null;
  let aa = null;
  if (smaaCurve !== null) {
    aa = smaaNode(renderOutput(vec4(out, color.a), smaaCurve, THREE.LinearSRGBColorSpace));
    for (const n of [aa, aa.textureNode]) n.updateBeforeType = THREE.NodeUpdateType.RENDER;   // SMAA and the picture it reads: once per draw, as the scene pass (a still: PXA10)
    encode = renderOutput(aa, THREE.NoToneMapping, renderer.outputColorSpace);
    pipe.outputNode = deband(encode);   // Godot dithers in SMAA's blend, last
  }
  builds++;
  built = { pipe, scenePass, glow, ae, pre, ao, ssil, litPass, taa, explicit, u, scene, camera, key, frames: 0, smaaCurve, aa, encode };
  tune(built);
}

// the lit colour (scene colour + SSIL's bounce) drawn into a target of its own each draw, so TAA, auto exposure and glow read a texture
function makeLitPass(node) {
  const rt = new THREE.RenderTarget(1, 1, { depthBuffer: false, type: THREE.HalfFloatType }); rt.texture.name = 'lit';
  const mat = new THREE.NodeMaterial(); mat.name = 'lit colour'; mat.fragmentNode = node;
  const quad = new THREE.QuadMesh(mat), out = texture(rt.texture); let state;
  return {
    out,
    render(r) {
      r.getDrawingBufferSize(_buf); if (rt.width !== _buf.x || rt.height !== _buf.y) rt.setSize(_buf.x, _buf.y);
      state = THREE.RendererUtils.resetRendererState(r, state);
      try { r.setRenderTarget(rt); quad.render(r); } finally { THREE.RendererUtils.restoreRendererState(r, state); }
    },
    dispose() { rt.dispose(); mat.dispose(); },
  };
}

function fail(e) {
  failed = String(e?.message ?? e).slice(0, 300);
  tee(`[post] the post pipeline failed, drawing plain for this page: ${failed}`);
  teardown();
}

// The renderer state a pipeline frame changes and puts back only when nothing throws (three's RenderPipeline.render and
// PassNode.updateBefore have no try/finally). Read before the frame; written back if it throws.
const STATE = [
  [(r) => r.getRenderTarget?.() ?? null, (r, v) => r.setRenderTarget?.(v)],
  [(r) => r.toneMapping, (r, v) => { r.toneMapping = v; }],
  [(r) => r.outputColorSpace, (r, v) => { r.outputColorSpace = v; }],
  [(r) => r.xr?.enabled, (r, v) => { if (r.xr) r.xr.enabled = v; }],
  // what the AO adds round its passes (render/ao.js, the scene pass's wrapper above): the scene's context, the pre-pass's
  // object hook, and what three's PassNode sets round any pass (its MRT, override material and flags)
  [(r) => r.contextNode, (r, v) => { if (v) r.contextNode = v; }],
  [(r) => r.getRenderObjectFunction?.() ?? null, (r, v) => r.setRenderObjectFunction?.(v)],
  [(r) => r.getMRT?.() ?? null, (r, v) => r.setMRT?.(v)],
  ...['transparent', 'opaque', 'lighting'].map((k) => [(r) => r[k], (r, v) => { if (k in r) r[k] = v; }]),
];

const _buf = new THREE.Vector2();
let drawn = 0;   // draws through the pipeline (drawStill counts them)
function draw(renderer, scene, camera, key) {
  drawn++;
  const saved = STATE.map(([get]) => get(renderer)), savedOverride = scene.overrideMaterial;   // the pre-pass sets the scene's
  try {
    if (!built) build(renderer, scene, camera, key);
    const b = built, device = renderer.backend?.device;
    b.u.exp.value = exposure(renderer); b.u.white.value = screenWhite(renderer.toneMapping);
    if (b.glow) b.glow.strength.value = G.intensity * viewerGlow();
    tune(b);   // the viewer's shares may have moved since the last frame
    // TAA's jitter round the pre-pass too, so AO and SSIL read the pixels the scene pass draws
    if (b.taa) { renderer.getDrawingBufferSize(_buf); b.taa.u.exp.value = b.u.exp.value; b.taa.jitter(camera, _buf.x, _buf.y); }
    const watch = !!device?.pushErrorScope && b.frames++ < WATCH_FRAMES;
    if (watch) device.pushErrorScope('validation');
    try {
      if (b.pre) { b.pre.render(renderer); b.ao?.bind(); }   // the pre-pass (and AO) before the scene pass reads them
      if (b.explicit) { b.scenePass.updateBefore({ renderer }); b.litPass?.render(renderer); b.taa?.resolve(renderer); }   // scene pass, lit colour, resolve, then the rest
      b.pipe.render();
    } finally {
      b.taa?.unjitter(camera);
      if (watch) device.popErrorScope().then((err) => { if (err && built === b) fail(err); }, () => {});
    }
    active = true; why = null;
  } catch (e) {
    STATE.forEach(([, set], i) => set(renderer, saved[i])); scene.overrideMaterial = savedOverride;   // a pass that threw can leave its target bound and the output transform swapped
    fail(e);
    active = false; why = `failed: ${failed}`;
    renderer.render(scene, camera);
  }
}

/** The live frame's main pass through the pipeline, or null for the plain renderer.render (render.js renderWorld,
 *  through DrawBatches.render's `draw`). Builds, keeps or disposes the pipeline as the world and viewer ask. */
export function postPass(renderer, scene, camera) {
  const [key, whyNot] = wanted();
  if (!key) { teardown(); active = false; why = whyNot; return null; }
  if (renderer.xr?.isPresenting) { built?.taa?.reset(); active = false; why = 'xr: the headset\'s eye pass draws plain'; return null; }   // TAA's history is stale after a session
  if (built && (built.key !== key || built.scene !== scene || built.camera !== camera || (built.smaaCurve !== null && built.smaaCurve !== renderer.toneMapping))) teardown();
  return () => draw(renderer, scene, camera, key);
}

/** Debug readout (EW.post): is the pipeline drawing, why not, the world's glow, the viewer's share, the world's auto exposure
 *  and this view's adaptation (k: the last frame's share of the way; frames, forced: frames adapted and set at once).
 *  `_pipe`: live objects, for tests. The adapted value itself: postExposure(). */
export const postDebug = () => ({
  active, why, glow: { ...G }, viewer: viewerGlow(), ssao: { ...SSAO, viewer: viewerAo() }, ssil: { ...SSIL, viewer: viewerSsil() }, built: !!built, passes: built?.key ?? '', builds, failed,
  autoExposure: { ...AE, viewer: !!settings.effective('post.enabled') && !!settings.effective('post.autoExposure'),
    view: built?.ae ? { k: built.ae.k, frames: built.ae.frames, forced: built.ae.forced } : null },
  target: built ? [built.scenePass.renderTarget.width, built.scenePass.renderTarget.height] : null,
  _pipe: built,
});

/** This view's adapted luminance and the exposure factor it gives, read back from the GPU (debug and tests; the frame never
 *  waits on it), or null with no auto exposure drawn. */
export async function postExposure(renderer) {
  const ae = built?.ae; if (!ae) return null;
  const lum = await ae.read(renderer);
  return lum == null ? null : { lum, factor: exposureOf(ae.uScale.value, lum) };
}
