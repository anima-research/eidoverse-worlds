import { THREE } from '../core.js';
import { tee } from '../base.js';
import { settings } from '../settings.js';
import { screenWhite } from './tonemap.js';
import { pass, mrt, output, texture, vec4, float, renderOutput } from 'three/tsl';
import { bloom as bloomNode } from 'three/addons/tsl/display/BloomNode.js';
import { smaa as smaaNode } from 'three/addons/tsl/display/SMAANode.js';
import { sharpen } from 'three/addons/tsl/display/SharpenNode.js';
import { autoExposure, AE_ABSENT, exposureOf } from './auto-exposure.js';
import { makePrePass } from './prepass.js';
import { makeAo, aoContext, aoVisibility, SSAO_ABSENT } from './ao.js';
import { makeSsil, albedoOutput, SSIL_ABSENT } from './ssil.js';
import { makeTaa, taaVelocityOutput, taaReactiveOutput, TAA_SAMPLES } from './taa.js';
import { makeHelperPass } from './helpers.js';
import { deband } from './deband.js';
import { adjust, adjustDebug } from './adjust.js';
import { held, viewerGlow, glowOf, glowUniforms, tuneGlow, glowHighPass, glowOver } from './glow.js';
import { eyeGlowPass, dropEyeGlow, eyeGlowDebug } from './vr-glow.js';

export { GLOW_ABSENT, GLOW_LEVELS } from './glow.js';
const WATCH_FRAMES = 3;

let G = glowOf(null);
/** Set world glow parameters from the `environment` component (null disables). */
export function setGlow(e) { G = glowOf(e); if (built) tune(built); }

const AE_FIELD = { scale: 'autoExposureScale', speed: 'autoExposureSpeed', minLuma: 'autoExposureMinLuma', maxLuma: 'autoExposureMaxLuma' };
let AE = { ...AE_ABSENT };
/** Set world auto-exposure parameters from the `environment` component (null disables). */
export function setAutoExposure(e) {
  AE = { enabled: e?.autoExposureEnabled === true, ...held(e, AE_FIELD, AE_ABSENT) };
  if (built?.ae) built.ae.setParams(AE);
}
const SSAO_FIELD = { radius: 'ssaoRadius', intensity: 'ssaoIntensity', power: 'ssaoPower' };
let SSAO = { ...SSAO_ABSENT };
/** Set world ambient-occlusion parameters from the `environment` component (null disables). */
export function setSsao(e) {
  SSAO = { enabled: e?.ssaoEnabled === true, ...held(e, SSAO_FIELD, SSAO_ABSENT) };
  if (built) tune(built);
}
const SSIL_FIELD = { radius: 'ssilRadius', intensity: 'ssilIntensity', normalRejection: 'ssilNormalRejection' };
let SSIL = { ...SSIL_ABSENT };
/** Set world screen-space indirect-light parameters from the `environment` component (null disables). */
export function setSsil(e) {
  SSIL = { enabled: e?.ssilEnabled === true, ...held(e, SSIL_FIELD, SSIL_ABSENT) };
  if (built) tune(built);
}
/** Render a still frame, averaging `TAA_SAMPLES` jittered passes when TAA is active. */
export function drawStill(draw) {
  if (!built?.taa) draw();
  const t = built?.taa; if (!t) return;
  try {
    for (let k = 0; k < TAA_SAMPLES && built?.taa === t; k++) { t.still(k); const n = drawn; draw(); if (drawn === n) break; }
  } finally { t.still(null); }
}
/** Snap auto-exposure adaptation and reset TAA history for the next frame. */
export function settleExposure() { built?.ae?.settle(); built?.taa?.reset(); }

const viewerAo = () => (settings.effective('post.enabled') ? (settings.effective('post.ao') ?? 100) / 100 : 0);
const viewerSsil = () => (settings.effective('post.enabled') ? (settings.effective('post.ssil') ?? 100) / 100 : 0);
const TAA_SHARPEN = 0.2;
let built = null;
let failed = null;
let builds = 0, active = false, why = 'no pass asked: the world\'s environment sets no glowEnabled';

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
const aaWhyNot = (k) => (settings.effective('render.screenSpaceAA') === k ? null : 'off: this viewer\'s screen-space antialiasing');
function wanted() {
  if (failed) return ['', `failed: ${failed}`];
  const o = aoWhyNot(), i = ssilWhyNot(), t = aaWhyNot('taa'), g = glowWhyNot(), a = aeWhyNot(), m = aaWhyNot('smaa');
  const key = [!o && 'ao', !i && 'ssil', !t && 'taa', !g && 'glow', !a && 'ae', !m && 'smaa'].filter(Boolean).join('+');
  return [key, key ? null : [...new Set([o, i, t, g, a, m])].join('; ')];
}
const MRTS = new Map();
const sceneMrt = (albedo, vel) => {
  const k = `${albedo}${vel}`; if (MRTS.has(k)) return MRTS.get(k);
  const m = mrt({ output, ...(albedo && { diffuseColor: albedoOutput() }), ...(vel && { velocity: taaVelocityOutput(), reactive: taaReactiveOutput() }) });
  for (const k of [albedo && 'diffuseColor', vel && 'velocity', vel && 'reactive']) if (k) m.setBlendMode(k, new THREE.BlendMode(THREE.MaterialBlending));
  MRTS.set(k, m); return m;
};

const exposure = (r) => (r.toneMapping === THREE.NoToneMapping ? 1 : Math.max(r.toneMappingExposure ?? 1, 1e-4));
function tune(b) {
  if (b.ae) b.ae.setParams(AE);
  if (b.ao) b.ao.set({ ...SSAO, intensity: SSAO.intensity * viewerAo() });
  if (b.ssil) b.ssil.set({ ...SSIL, intensity: SSIL.intensity * viewerSsil() });
  if (!b.glow) return;
  tuneGlow(b.glow, b.u, G, viewerGlow());
}

function teardown() {
  const b = built; built = null;
  if (!b) return;
  b.pipe.dispose(); b.glow?.dispose(); b.ae?.dispose(); b.ao?.dispose(); b.ssil?.dispose(); b.litPass?.dispose(); b.pre?.dispose(); b.aa?.dispose(); b.taa?.dispose(); b.helpers?.dispose(); b.scenePass.dispose();
}

function build(renderer, scene, camera, key) {
  const pipe = new THREE.RenderPipeline(renderer);
  const passes = key.split('+');
  const scenePass = pass(scene, camera, { samples: passes.includes('taa') ? 0 : renderer.samples });
  scenePass.renderTarget.isWorldPass = true;
  // draw() invokes scenePass.updateBefore once manually so three does not re-render the scene per consumer pass
  scenePass.updateBeforeType = THREE.NodeUpdateType.NONE;
  const color = scenePass.getTextureNode('output');
  const u = glowUniforms();
  // Set AO context on renderer around scenePass only; PassNode.contextNode clones a new context ID per pipeline and rebuilds all materials
  const pre = ['ao', 'ssil'].some((k) => passes.includes(k)) ? makePrePass(renderer, scene, camera) : null;
  const ao = passes.includes('ao') ? makeAo(pre, camera) : null;
  if (ao) {
    const up = scenePass.updateBefore.bind(scenePass);
    scenePass.updateBefore = (frame) => {
      const r = frame.renderer, prev = r.contextNode;
      r.contextNode = aoContext(r);
      try { return up(frame); } finally { r.contextNode = prev; }
    };
  }
  let ssil = null, taa = null, litPass = null, seen = color;
  if (passes.includes('ssil') || passes.includes('taa')) scenePass.setMRT(sceneMrt(passes.includes('ssil'), passes.includes('taa')));
  if (passes.includes('ssil')) {
    ssil = makeSsil(scenePass, pre, camera, ao ? aoVisibility() : null);
    litPass = makeLitPass(vec4(color.rgb.add(ssil.bounce), color.a)); seen = litPass.out;
  }
  if (passes.includes('taa')) {
    scenePass.getTexture('reactive').type = THREE.UnsignedByteType;
    taa = makeTaa(renderer, seen, scenePass.getTextureNode('velocity'), scenePass.getTextureNode('reactive'));
    seen = taa.out;
  }
  // three runs updateBefore in output-graph traversal order, so `ac` must precede glow's high pass
  const lit = seen.rgb;
  const ae = passes.includes('ae') ? autoExposure(seen) : null;
  const ac = ae ? lit.mul(ae) : lit;
  let out = ac, glow = null;
  if (passes.includes('glow')) {
    glow = bloomNode(seen, 1, 0, 1);
    // NodeUpdateType.RENDER (not FRAME) so off-loop still captures recompute bloom
    glow.updateBeforeType = THREE.NodeUpdateType.RENDER;
    const F = ae ? ae.factor : float(1);
    glow.highPassFn = glowHighPass(u, (input) => input.rgb.mul(u.exp).mul(F));
    out = glowOver(ac, glow.rgb, u);
  }
  const helpers = taa ? makeHelperPass(renderer, scene, camera, scenePass) : null;
  if (helpers) out = helpers.over(out);
  pipe.outputColorTransform = false;
  const finish = (n) => deband(vec4(adjust(n.rgb, renderer.outputColorSpace), n.a));
  let encode = renderOutput(vec4(out, color.a));
  pipe.outputNode = finish(encode);
  const aaCurve = passes.includes('smaa') || taa ? renderer.toneMapping : null;
  let aa = null;
  if (taa) {
    aa = sharpen(renderOutput(vec4(out, color.a), aaCurve, renderer.outputColorSpace), TAA_SHARPEN);
    encode = aa;
  } else if (aaCurve !== null) {
    aa = smaaNode(renderOutput(vec4(out, color.a), aaCurve, THREE.LinearSRGBColorSpace));
    encode = renderOutput(aa, THREE.NoToneMapping, renderer.outputColorSpace);
  }
  if (aa) {
    for (const n of [aa, aa.textureNode]) n.updateBeforeType = THREE.NodeUpdateType.RENDER;
    pipe.outputNode = finish(encode);
  }
  builds++;
  built = { pipe, scenePass, glow, ae, pre, ao, ssil, litPass, taa, helpers, u, scene, camera, key, frames: 0, aaCurve, aa, encode };
  tune(built);
}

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

// three's RenderPipeline.render and PassNode.updateBefore lack try/finally; restore mutated renderer state on throw.
const STATE = [
  [(r) => r.getRenderTarget?.() ?? null, (r, v) => r.setRenderTarget?.(v)],
  [(r) => r.toneMapping, (r, v) => { r.toneMapping = v; }],
  [(r) => r.outputColorSpace, (r, v) => { r.outputColorSpace = v; }],
  [(r) => r.xr?.enabled, (r, v) => { if (r.xr) r.xr.enabled = v; }],
  [(r) => r.contextNode, (r, v) => { if (v) r.contextNode = v; }],
  [(r) => r.getRenderObjectFunction?.() ?? null, (r, v) => r.setRenderObjectFunction?.(v)],
  [(r) => r.getMRT?.() ?? null, (r, v) => r.setMRT?.(v)],
  ...['transparent', 'opaque', 'lighting'].map((k) => [(r) => r[k], (r, v) => { if (k in r) r[k] = v; }]),
];

const _buf = new THREE.Vector2();
let drawn = 0;
function draw(renderer, scene, camera, key) {
  drawn++;
  const saved = STATE.map(([get]) => get(renderer)), savedOverride = scene.overrideMaterial;
  try {
    if (!built) build(renderer, scene, camera, key);
    const b = built, device = renderer.backend?.device;
    b.u.exp.value = exposure(renderer); b.u.white.value = screenWhite(renderer.toneMapping);
    tune(b);
    if (b.taa) { renderer.getDrawingBufferSize(_buf); b.taa.u.exp.value = b.u.exp.value; b.taa.jitter(camera, _buf.x, _buf.y); }
    const watch = !!device?.pushErrorScope && b.frames++ < WATCH_FRAMES;
    if (watch) device.pushErrorScope('validation');
    try {
      const world = () => {
        if (b.pre) { b.pre.render(renderer); b.ao?.bind(); }
        b.scenePass.updateBefore({ renderer });
      };
      if (b.helpers) b.helpers.without(renderer, world); else world();
      b.litPass?.render(renderer); b.taa?.resolve(renderer);
      if (b.helpers) { b.taa.unjitter(camera); b.helpers.render(renderer); }
      b.pipe.render();
    } finally {
      b.taa?.unjitter(camera);
      if (watch) device.popErrorScope().then((err) => { if (err && built === b) fail(err); }, () => {});
    }
    active = true; why = null;
  } catch (e) {
    STATE.forEach(([, set], i) => set(renderer, saved[i])); scene.overrideMaterial = savedOverride;
    fail(e);
    active = false; why = `failed: ${failed}`;
    renderer.render(scene, camera);
  }
}

/** Return the post-processing draw callback for this frame, or null to use plain `renderer.render`. */
export function postPass(renderer, scene, camera) {
  const [key, whyNot] = wanted();
  if (!key) { teardown(); active = false; why = whyNot; }
  if (renderer.xr?.isPresenting) {
    built?.taa?.reset(); active = false; if (key) why = 'xr: the headset\'s eyes get glow alone (eyes)';
    return eyeGlowPass(scene, camera, G);
  }
  dropEyeGlow();
  if (!key) return null;
  if (built && (built.key !== key || built.scene !== scene || built.camera !== camera || (built.aaCurve !== null && built.aaCurve !== renderer.toneMapping))) teardown();
  return () => draw(renderer, scene, camera, key);
}

/** Return the active post pipeline's target, MRT, and shading context for pre-warming, or null when plain rendering. */
export const sceneDrawnWith = (renderer) => (built && !renderer.xr?.isPresenting
  ? { target: built.scenePass.renderTarget, mrt: built.scenePass.getMRT(), shading: built.ao ? aoContext(renderer) : renderer.contextNode } : null);

/** Return current post-processing pipeline diagnostics. */
export const postDebug = () => ({
  active, why, glow: { ...G }, viewer: viewerGlow(), ssao: { ...SSAO, viewer: viewerAo() }, ssil: { ...SSIL, viewer: viewerSsil() }, adjust: adjustDebug(), built: !!built, passes: built?.key ?? '', builds, failed,
  autoExposure: { ...AE, viewer: !!settings.effective('post.enabled') && !!settings.effective('post.autoExposure'),
    view: built?.ae ? { k: built.ae.k, frames: built.ae.frames, forced: built.ae.forced } : null },
  eyes: eyeGlowDebug(),
  target: built ? [built.scenePass.renderTarget.width, built.scenePass.renderTarget.height] : null,
  _pipe: built,
});

/** Read back adapted luminance and exposure factor from the GPU, or null when auto-exposure is inactive. */
export async function postExposure(renderer) {
  const ae = built?.ae; if (!ae) return null;
  const lum = await ae.read(renderer);
  return lum == null ? null : { lum, factor: exposureOf(ae.uScale.value, lum) };
}
