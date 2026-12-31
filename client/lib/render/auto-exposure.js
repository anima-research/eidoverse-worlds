// GPU auto-exposure (Godot 3 Environment auto_exposure_* fields, read by render/post.js without CPU readback).
// Uses log2-average luminance clamped to [minLuma, maxLuma] per pixel (with LUMA_FLOOR to avoid /0) and
// k = 1 - exp(-speed * dt) so low frame rates cannot overshoot. One adapted state per AutoExposureNode (runtime only).
import { FloatType, RenderTarget, TempNode, QuadMesh, NodeMaterial, RendererUtils, NodeUpdateType, Vector2 } from 'three/webgpu';
import { Fn, Loop, ivec2, int, float, vec4, uniform, texture, screenCoordinate, max, clamp, mix, log2, exp2, nodeObject } from 'three/tsl';

/** absent = Godot 3's default for each field but minLuma: 0.16 lifts a dark view at most ×2.5, not Godot 3's ×8 (the registry's absentMeans) */
export const AE_ABSENT = Object.freeze({ enabled: false, scale: 0.4, speed: 0.5, minLuma: 0.16, maxLuma: 8 });
const SHRINK = Object.freeze([243, 81, 27, 9, 3]);   // Godot 3's exposure_shrink sizes above the final 1 × 1
const FORCE_AFTER_S = 1;      // Godot 3: a frame more than a second after the last takes the measured value at once
const LUMA_FLOOR = 1e-4;

// the shader's twins (test/client/post-test.mjs holds the GPU to them through post-pixels)
/** this frame's share of the way to the measured value */
export const adaptK = (speed, dt) => (dt > 0 ? 1 - Math.exp(-speed * dt) : 0);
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
