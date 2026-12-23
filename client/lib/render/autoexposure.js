// autoexposure — Godot 3's auto exposure (Environment auto_exposure_*: the `environment` component's autoExposure* fields),
// measured and adapted on the GPU, read by the output pass on the GPU: nothing is read back to the CPU, so nothing stalls.
// render/post.js builds one of these into the post pipeline while a world asks for it and the viewer has not turned it off.
//
// Godot's chain (drivers/gles3/shaders/exposure.glsl and rasterizer_scene_gles3.cpp, 3.x; Godot 4's
// luminance_reduce.glsl and renderer_scene_render_rd.cpp do the same with a compute reduction), with a log average in it:
//   · measure: the scene's colour BEFORE exposure (scene-linear), the brightest channel max(r, g, b), held
//     to [minLuma, maxLuma], then exp2(the mean of its log2) over the whole view. By Godot 3's raster path: shrink the view to
//     243 × 243, each texel the mean of its block of the view, then 3 × 3 means down to 81, 27, 9, 3 and 1.
//   · adapt, in luminance: lum = clamp(prev + (measured − prev) × k, minLuma, maxLuma); the first frame (and after more than
//     a second without one) takes the measured value at once.
//   · apply: exposure × scale / lum, in the tone map pass, where tonemapExposure is applied: the adapted exposure multiplies with
//     tonemapExposure × the sky's. Glow (post.js) reads the same factor, since Godot's glow threshold is on the exposed colour.
// Where we differ from Godot, each on purpose:
//   · a log average, as Unreal's and Unity's, where Godot takes a plain mean: the average counts stops. The basic sky's dome is 9
//     to 20 at noon over ground of 0.02 to 0.09, and in a plain mean it set the exposure alone and the ground went black.
//   · each pixel is held to the world's bounds before it is averaged, not only the average after: a sun or a black corner weighs
//     no more than the brightest and darkest view the world adapts to.
//   · k = 1 − exp(−speed × dt), not Godot's speed × dt: the same for small steps (0.5/s at 60 Hz: 0.00830 vs 0.00833), but it
//     never passes 1, so a high speed at a low frame rate cannot overshoot and ring (Godot's can, up to 64× past the target).
//   · a forced set is clamped to [minLuma, maxLuma] too (Godot's EXPOSURE_FORCE_SET skips the clamp): a still and the live view
//     it settles into agree. minLuma above maxLuma: the two are taken in order.
//   · a still (capture.js), a new world and a view's first frame are forced; Godot 3 forces only the first frame and after a
//     gap (Godot 4 also on any edit of its camera attributes: an edit here eases, as Godot 3's does; scale and the bounds act at once).
//   · a luminance below LUMA_FLOOR counts as LUMA_FLOOR (Godot divides by whatever it measured; a black view with minLuma 0
//     made infinity there).
// What others do (not copied): Unreal and Unity HDRP can meter a log histogram with percentiles, and adapt in EV
// per second with separate up and down speeds; three's old AdaptiveToneMappingPass (removed r1xx) took a mipmapped luminance
// and 1 − exp(−dt × tau). The fields are Godot's, so the meaning of scale, speed and the luma bounds is Godot's.
//
// State: one adapted value per AutoExposureNode, i.e. per pipeline, per (scene, camera): the viewer's head. A mirror or a screen
// that ever gets its own pipeline gets its own. Runtime only: never logged, never synced.
import { FloatType, RenderTarget, TempNode, QuadMesh, NodeMaterial, RendererUtils, NodeUpdateType, Vector2 } from 'three/webgpu';
import { Fn, Loop, ivec2, int, float, vec2, vec4, uniform, texture, screenCoordinate, max, clamp, mix, log2, exp2, nodeObject } from 'three/tsl';

/** absent = Godot 3's default for each field but minLuma: 0.16 lifts a dark view at most ×2.5, not Godot 3's ×8 (R 12-09; the registry's absentMeans) */
export const AE_ABSENT = Object.freeze({ enabled: false, scale: 0.4, speed: 0.5, minLuma: 0.16, maxLuma: 8 });
export const SHRINK = Object.freeze([243, 81, 27, 9, 3]);   // Godot 3's exposure_shrink sizes above the final 1 × 1
export const FORCE_AFTER_S = 1;      // Godot 3: a frame more than a second after the last takes the measured value at once
export const LUMA_FLOOR = 1e-4;

// the shader's twins (test/client/post-test.mjs holds the GPU to them through post-pixels)
/** this frame's share of the way to the measured value */
export const adaptK = (speed, dt) => (dt > 0 ? 1 - Math.exp(-speed * dt) : 0);
/** one frame of adaptation: Godot's lerp, then its clamp (the bounds taken in order) */
export function adaptStep(prev, measured, k, minLuma, maxLuma) {
  const lo = Math.min(minLuma, maxLuma), hi = Math.max(minLuma, maxLuma);
  return Math.min(hi, Math.max(lo, prev + (measured - prev) * k));
}
/** the exposure factor for an adapted luminance (× tonemapExposure × the sky's) */
export const exposureOf = (scale, lum) => scale / Math.max(lum, LUMA_FLOOR);

const target = (s) => { const t = new RenderTarget(s, s, { depthBuffer: false, type: FloatType }); t.texture.name = `AutoExposure.${s}`; t.texture.generateMipmaps = false; return t; };
const _quad = new QuadMesh();
let _state;   // RendererUtils defaults an undefined state, not a null one

export class AutoExposureNode extends TempNode {
  static get type() { return 'AutoExposureNode'; }

  /** @param inputNode the scene pass's colour (a texture node): scene-linear, before exposure */
  constructor(inputNode) {
    super('float');
    this.inputNode = inputNode;
    this.updateBeforeType = NodeUpdateType.RENDER;   // once per draw, not per animation frame: a still is a second draw in one (post.js)
    this.uScale = uniform(AE_ABSENT.scale); this.uK = uniform(1); this.uLo = uniform(AE_ABSENT.minLuma); this.uHi = uniform(AE_ABSENT.maxLuma);
    this.uSrc = uniform(new Vector2(1, 1));
    this.speed = AE_ABSENT.speed;
    this.shrink = SHRINK.map(target);
    this.adapted = [target(1), target(1)]; this.cur = 0;
    this.force = true;          // the next frame takes the measured value at once (a new view, a still: settle())
    this.last = null;           // the last frame's time, ms
    this.clock = () => performance.now();
    this.frames = 0; this.k = null; this.forced = 0;
    this._src = texture(null); this._prev = texture(null); this._lastLum = texture(this.adapted[0].texture);
    this._read = texture(this.adapted[0].texture);   // what the output pass reads: the frame's adapted luminance
    /** the exposure factor as a node, for other materials of the same pipeline (glow's high pass): no updateBefore of its own */
    this.factor = this.uScale.div(max(this._read.load(ivec2(0, 0)).r, LUMA_FLOOR));
    this._mats = null;
  }

  /** The world's fields (post.js setAutoExposure; already held to the registry's ranges). */
  setParams({ scale, speed, minLuma, maxLuma }) {
    this.uScale.value = scale; this.speed = speed;
    this.uLo.value = Math.min(minLuma, maxLuma); this.uHi.value = Math.max(minLuma, maxLuma);
  }

  /** The next frame takes the converged value at once: a still, an agent's screenshot, a new world. */
  settle() { this.force = true; }

  _materials() {
    if (this._mats) return this._mats;
    const mat = (name, fn) => { const m = new NodeMaterial(); m.name = name; m.fragmentNode = fn(); return m; };
    const p = () => ivec2(screenCoordinate.xy);
    // 243 × 243: each texel the mean over its block of the view (Godot 3's EXPOSURE_BEGIN, its "more precise" branch) of log2 of
    // a pixel's brightest channel, held to the world's bounds. A view smaller than 243 reads at least one pixel per texel
    const first = mat('AutoExposure.measure', () => Fn(() => {
      const src = ivec2(this.uSrc), q = p();
      const a = q.mul(src).div(SHRINK[0]);
      const b = max(q.add(1).mul(src).div(SHRINK[0]), a.add(1));
      const sum = float(0).toVar(), lo = max(this.uLo, LUMA_FLOOR), hi = max(this.uHi, LUMA_FLOOR);
      Loop({ start: a.x, end: b.x, type: 'int', name: 'i' }, ({ i }) => {
        Loop({ start: a.y, end: b.y, type: 'int', name: 'j' }, ({ j }) => { const c = this._src.load(ivec2(i, j)); sum.addAssign(log2(clamp(max(c.r, max(c.g, c.b)), lo, hi))); });
      });
      const n = float(b.x.sub(a.x).mul(b.y.sub(a.y)));
      return vec4(sum.div(n), 0, 0, 1);
    })());
    // 3 × 3 means (Godot 3's shrink passes); the last one leaves the log and adapts against the previous frame's value
    const mean9 = (tex) => { let s = float(0); const q = p().mul(3); for (let y = 0; y < 3; y++) for (let x = 0; x < 3; x++) s = s.add(tex.load(q.add(ivec2(x, y))).r); return s.div(9); };
    const shrink = mat('AutoExposure.shrink', () => Fn(() => vec4(mean9(this._prev), 0, 0, 1))());
    const adapt = mat('AutoExposure.adapt', () => Fn(() => {
      const measured = exp2(mean9(this._prev)), prev = this._lastLum.load(ivec2(0, 0)).r;
      return vec4(clamp(mix(prev, measured, this.uK), this.uLo, this.uHi), 0, 0, 1);
    })());
    return (this._mats = { first, shrink, adapt });
  }

  updateBefore(frame) {
    const { renderer } = frame;
    const src = this.inputNode.value;
    if (!src?.image?.width) return;
    const now = this.clock(), dt = this.last == null ? 0 : (now - this.last) / 1000;
    const force = this.force || this.last == null || dt > FORCE_AFTER_S;
    this.last = now; this.force = false;
    this.k = force ? 1 : adaptK(this.speed, dt); this.uK.value = this.k;
    if (force) this.forced++;
    _state = RendererUtils.resetRendererState(renderer, _state);
    try {
      const m = this._materials();
      this._src.value = src; this.uSrc.value.set(src.image.width, src.image.height);
      renderer.setRenderTarget(this.shrink[0]); _quad.material = m.first; _quad.name = 'AutoExposure [ measure ]'; _quad.render(renderer);
      for (let i = 1; i < this.shrink.length; i++) {
        this._prev.value = this.shrink[i - 1].texture;
        renderer.setRenderTarget(this.shrink[i]); _quad.material = m.shrink; _quad.name = `AutoExposure [ ${SHRINK[i]} ]`; _quad.render(renderer);
      }
      const next = 1 - this.cur;
      this._prev.value = this.shrink[this.shrink.length - 1].texture; this._lastLum.value = this.adapted[this.cur].texture;
      renderer.setRenderTarget(this.adapted[next]); _quad.material = m.adapt; _quad.name = 'AutoExposure [ adapt ]'; _quad.render(renderer);
      this.cur = next; this._read.value = this.adapted[next].texture;
      this.frames++;
    } finally { RendererUtils.restoreRendererState(renderer, _state); }
  }

  setup() { return this.factor; }

  /** The adapted luminance, read back (debug and tests only: the frame never waits on it). */
  async read(renderer) {
    const px = await renderer.readRenderTargetPixelsAsync(this.adapted[this.cur], 0, 0, 1, 1);
    return px?.[0] ?? null;
  }

  dispose() {
    for (const t of [...this.shrink, ...this.adapted]) t.dispose();
    if (this._mats) for (const m of Object.values(this._mats)) m.dispose();
    this._mats = null;
    super.dispose?.();
  }
}

/** the scene colour's exposure factor, adapted (a float node: scale / the adapted luminance) */
export const autoExposure = (node) => nodeObject(new AutoExposureNode(nodeObject(node)));
