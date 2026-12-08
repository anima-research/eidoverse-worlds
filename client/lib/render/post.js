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
import { pass, Fn, smoothstep, max, min, vec3, vec4, uniform, clamp, mix } from 'three/tsl';
import { bloom as bloomNode } from 'three/addons/tsl/display/BloomNode.js';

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

const viewerGlow = () => (settings.effective('post.enabled') ? settings.effective('post.glow') / 100 : 0);
let built = null;          // { pipe, scenePass, glow, u, scene, camera, key, frames }
let failed = null;
let builds = 0, active = false, why = 'no pass asked: the world\'s environment sets no glowEnabled';

function wanted() {
  if (failed) return ['', `failed: ${failed}`];
  if (!G.enabled) return ['', 'no pass asked: the world\'s environment sets no glowEnabled'];
  if (!settings.effective('post.enabled')) return ['', 'off: this viewer\'s post effects'];
  if (!(viewerGlow() > 0)) return ['', 'off: this viewer\'s glow at 0%'];
  if (!(G.intensity > 0)) return ['', 'no pass asked: glowIntensity 0'];
  return ['glow', null];
}

// what three multiplies the scene colour by before its curve: toneMappingExposure, or nothing with no curve (ToneMappingNode)
const exposure = (r) => (r.toneMapping === THREE.NoToneMapping ? 1 : Math.max(r.toneMappingExposure ?? 1, 1e-4));
function tune(b) {
  b.glow.strength.value = G.intensity * viewerGlow();
  b.glow.threshold.value = G.hdrThreshold; b.glow.smoothWidth.value = G.hdrScale;
  b.u.strength.value = G.strength; b.u.bloom.value = G.bloom; b.u.cap.value = G.hdrLuminanceCap; b.u.screen.value = G.blendMode === 'screen' ? 1 : 0;
  b.glow.bloomTintColors.forEach((t, k) => t.setScalar(GLOW_LEVELS[k] * G.strength ** k / BLOOM_FACTORS[k]));
}

function teardown() {
  const b = built; built = null;
  if (!b) return;
  b.pipe.dispose(); b.glow?.dispose(); b.scenePass.dispose();
}

function build(renderer, scene, camera, key) {
  const pipe = new THREE.RenderPipeline(renderer);
  const scenePass = pass(scene, camera);
  scenePass.renderTarget.isWorldPass = true;   // the world's own pass for syncgate: a WebGL link met here defers a frame
  const color = scenePass.getTextureNode('output');
  const u = { exp: uniform(1), strength: uniform(1), bloom: uniform(0), cap: uniform(12), screen: uniform(1), white: uniform(1) };
  const glow = bloomNode(color, 1, 0, 1);
  // Godot's first pass (copy.glsl FLAG_GLOW_FIRST_PASS) in place of three's luminance high pass; read at the node's first frame
  glow.highPassFn = Fn(({ input, threshold, smoothWidth }) => {
    const c = input.rgb.mul(u.exp).mul(u.strength);
    const feedback = max(smoothstep(threshold, threshold.add(smoothWidth), max(c.r, max(c.g, c.b))), u.bloom);
    return vec4(min(c.mul(feedback), vec3(u.cap)), 1);
  });
  // the composite, back in scene-linear units (÷ exposure): additive c + g/e; Screen (Godot's, exposed) c + gc/e − c·gc/white,
  // never below c. WE DIFFER FROM GODOT HERE: its formula assumes the colour is at most white, so a colour above it is pulled
  // DOWN toward white (an emitter's white-hot core under a full glow went lavender-grey, 12-08); Screen should only brighten
  const g = glow.rgb, gc = clamp(g, 0, u.white);
  const screened = max(color.rgb, color.rgb.add(gc.div(u.exp)).sub(color.rgb.mul(gc).div(u.white)));
  const blended = mix(color.rgb.add(g.div(u.exp)), screened, u.screen);
  pipe.outputNode = vec4(blended, color.a);
  builds++;
  built = { pipe, scenePass, glow, u, scene, camera, key, frames: 0 };
  tune(built);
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
];

function draw(renderer, scene, camera, key) {
  const saved = STATE.map(([get]) => get(renderer));
  try {
    if (!built) build(renderer, scene, camera, key);
    const b = built, device = renderer.backend?.device;
    b.u.exp.value = exposure(renderer); b.u.white.value = screenWhite(renderer.toneMapping);
    b.glow.strength.value = G.intensity * viewerGlow();
    const watch = !!device?.pushErrorScope && b.frames++ < WATCH_FRAMES;
    if (watch) device.pushErrorScope('validation');
    try { b.pipe.render(); }
    finally { if (watch) device.popErrorScope().then((err) => { if (err && built === b) fail(err); }, () => {}); }
    active = true; why = null;
  } catch (e) {
    STATE.forEach(([, set], i) => set(renderer, saved[i]));   // a pass that threw can leave its target bound and the output transform swapped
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
  if (renderer.xr?.isPresenting) { active = false; why = 'xr: the headset\'s eye pass draws plain'; return null; }
  if (built && (built.key !== key || built.scene !== scene || built.camera !== camera)) teardown();
  return () => draw(renderer, scene, camera, key);
}

/** Debug readout (EW.post): is the pipeline drawing, why not, the world's glow, the viewer's share. `_pipe`: live objects, for tests. */
export const postDebug = () => ({
  active, why, glow: { ...G }, viewer: viewerGlow(), built: !!built, passes: built?.key ?? '', builds, failed,
  target: built ? [built.scenePass.renderTarget.width, built.scenePass.renderTarget.height] : null,
  _pipe: built,
});
