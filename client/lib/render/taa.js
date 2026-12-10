// taa — Godot 4's TAA resolve (renderer_rd/shaders/effects/taa_resolve.glsl) with Bevy's history taps and YCoCg box (bevy_anti_alias/src/taa/taa.wesl), plus a depth disocclusion, a reactive mask for transparent sprites and 16-draw stills; rows: test/client/taa-pixels-check.ts
import { THREE } from '../core.js';
import { Fn, uniform, uv, vec2, vec3, vec4, ivec2, float, max, min, clamp, mix, smoothstep, abs, floor, texture } from 'three/tsl';
import { velocityOutput, reactiveOutput, makeVelocityNode, cameraPositionPrevious, cameraMotion } from './velocity.js';

export const TAA_SAMPLES = 16;              // Godot's jitter count and blend (RPC_16)
export const TAA_BLEND = 1 / TAA_SAMPLES;
export const TAA_MOTION_COLLAPSE = 0.02;   // Godot: the box is gone once the nearest motion is 2% of the screen a frame
export const TAA_DISOCCLUSION = 0.05;      // nearer by 5% of the depth: another surface (TG2)
const halton = (i, b) => { let f = 1, r = 0; while (i > 0) { f /= b; r += f * (i % b); i = Math.floor(i / b); } return r; };
export const TAA_JITTER = Object.freeze(Array.from({ length: TAA_SAMPLES }, (_, i) => [halton(i + 1, 2) - 0.5, halton(i + 1, 3) - 0.5]));
/** Godot's variance_dynamic: 1.1 × 1080 / lines, held to [0.75, 1] */
export const taaGamma = (lines) => Math.min(1, Math.max(0.75, 1.1 * 1080 / Math.max(1, lines)));

// one velocity node for the page (so toggling TAA reuses each material's build, as ao.js's context), through the unjittered projection
const UNJITTERED = new THREE.Matrix4();
let VELOCITY = null;
export const taaVelocity = () => {
  VELOCITY ??= makeVelocityNode(UNJITTERED);
  return VELOCITY;
};
let VOUT = null;
export const taaVelocityOutput = () => (VOUT ??= velocityOutput(taaVelocity()));
let ROUT = null;
export const taaReactiveOutput = () => (ROUT ??= reactiveOutput(taaVelocity()));

const _db = new THREE.Vector2(), _q = new THREE.Quaternion();
const CAMERA_DEPTH = 4;   // metres: the depth a camera's translation is read at, for the reactive gate
const smoothstep01 = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
const max3 = (c) => max(c.x, max(c.y, c.z));
const compress = (c) => c.div(max3(c).add(1));                       // Bevy's reversible tonemap
const expand = (c) => c.div(max(float(1).sub(max3(c)), 1e-4));
const toYCoCg = (c) => vec3(c.x.mul(0.25).add(c.y.mul(0.5)).add(c.z.mul(0.25)), c.x.mul(0.5).sub(c.z.mul(0.5)), c.x.mul(-0.25).add(c.y.mul(0.5)).sub(c.z.mul(0.25)));
const fromYCoCg = (c) => vec3(c.x.add(c.y).sub(c.z), c.x.add(c.z), c.x.sub(c.y).sub(c.z));

/** One view's TAA on `color` (the lit scene colour, scene-linear: post.js's lit pass, or the scene pass's), the scene pass's `vel`
 *  (its z the view depth) and `reactive`. post.js draws, in order: jitter, the pre-pass, the scene pass, the lit colour,
 *  resolve(), the pipeline, unjitter (Godot's and Bevy's order); `out` is the picture after the resolve. */
export function makeTaa(renderer, color, vel, reactive) {
  const size = new THREE.Vector2(1, 1);
  const mk = (n) => { const t = new THREE.RenderTarget(1, 1, { depthBuffer: false, type: THREE.HalfFloatType }); t.texture.name = n; return t; };
  const rt = [mk('taa a'), mk('taa b')], prevVel = mk('taa velocity, last frame');
  let cur = 0, index = 0, fresh = true, stillK = null;
  const u = { exp: uniform(1), gamma: uniform(1), gammaScale: uniform(1), blend: uniform(TAA_BLEND), reset: uniform(1), collapse: uniform(TAA_MOTION_COLLAPSE) };   // gammaScale: tests, tuning
  const history = texture(rt[1].texture), pvel = texture(prevVel.texture), out = texture(rt[0].texture);
  const camPos = new THREE.Vector3(), lastPos = new THREE.Vector3(), saved = new THREE.Matrix4(), savedInv = new THREE.Matrix4(), lastQ = new THREE.Quaternion();
  let jittered = false;

  const resolve = Fn(() => {
    const res = vec2(color.size()).toConst(), p = floor(uv().mul(res)).toConst(), hi = res.sub(1).toConst();
    const ats = {}, at = (dx, dy) => (ats[`${dx},${dy}`] ??= ivec2(clamp(p.add(vec2(dx, dy)), vec2(0), hi)).toConst());   // once each, not per use
    // Godot: the velocity of the 3 × 3's nearest surface
    const best = float(1e30).toVar(), bestAt = ivec2(at(0, 0)).toVar();
    for (let y = -1; y <= 1; y++) for (let x = -1; x <= 1; x++) {
      const z = vel.load(at(x, y)).z, d = z.greaterThan(0).select(z, 1e30);   // view depth from the velocity target (0: nothing drawn, the far)
      bestAt.assign(d.lessThan(best).select(at(x, y), bestAt)); best.assign(min(d, best));
    }
    const vb = vel.load(bestAt).toConst(), vc = vel.load(at(0, 0)).toConst();
    const v = vb.xy.mul(vec2(0.5, -0.5)).toConst();   // NDC → UV (three's TRAANode's mapping; TG3 moves vertically)
    const huv = uv().sub(v).toConst();
    // disoccluded: last frame a nearer surface stood where the history is read (not at an edge, where jitter alone moves it; TG2)
    const was = pvel.load(ivec2(clamp(floor(huv.mul(res)), vec2(0), hi))).z;
    const edge = vb.z.lessThan(vc.z.mul(1 - TAA_DISOCCLUSION));
    const disoccluded = vc.z.greaterThan(0).and(was.greaterThan(0)).and(was.lessThan(vc.w.mul(1 - TAA_DISOCCLUSION))).and(edge.not());
    // Bevy's 5-tap Catmull-Rom
    const sp = huv.mul(res), tc = floor(sp.sub(0.5)).add(0.5), f = sp.sub(tc).toConst();
    const w0 = f.mul(f.mul(f.mul(-0.5).add(1)).add(-0.5)), w1 = f.mul(f).mul(f.mul(1.5).sub(2.5)).add(1);
    const w2 = f.mul(f.mul(f.mul(-1.5).add(2)).add(0.5)), w3 = f.mul(f).mul(f.mul(0.5).sub(0.5));
    const w12 = w1.add(w2), t0 = tc.sub(1).div(res), t3 = tc.add(2).div(res), t12 = tc.add(w2.div(w12)).div(res);
    const h = (x, y) => history.sample(vec2(x, y)).rgb;
    const hist = h(t12.x, t0.y).mul(w12.x.mul(w0.y)).add(h(t0.x, t12.y).mul(w0.x.mul(w12.y))).add(h(t12.x, t12.y).mul(w12.x.mul(w12.y)))
      .add(h(t3.x, t12.y).mul(w3.x.mul(w12.y))).add(h(t12.x, t3.y).mul(w12.x.mul(w3.y))).max(0);
    // Godot's variance box (γ collapsing under motion), in Bevy's YCoCg on the exposed, compressed colour (TG1)
    const cc = (c) => compress(c.clamp(0, 65504).mul(u.exp));   // clamped first: an Inf would make compress NaN
    const now = cc(color.load(at(0, 0)).rgb).toConst();
    const m1 = vec3(0).toVar(), m2 = vec3(0).toVar(), tent = vec3(0).toVar();
    for (let y = -1; y <= 1; y++) for (let x = -1; x <= 1; x++) {
      const s = ((x === 0 && y === 0) ? toYCoCg(now) : toYCoCg(cc(color.load(at(x, y)).rgb))).toConst();
      m1.addAssign(s); m2.addAssign(s.mul(s)); tent.addAssign(s.mul((2 - Math.abs(x)) * (2 - Math.abs(y)) / 16));
    }
    const mean = m1.div(9), dev = m2.div(9).sub(mean.mul(mean)).max(0).sqrt();
    const g = u.gamma.mul(u.gammaScale).mul(float(1).sub(smoothstep(0, u.collapse, v.length())));   // Godot's smoothstep(0.02, 0, |v|), ordered
    const e = dev.mul(g).add(1e-6), hv = toYCoCg(cc(hist)).sub(mean), k = max3(abs(hv).div(e));
    const clipped = fromYCoCg(k.greaterThan(1).select(mean.add(hv.div(k)), mean.add(hv))).clamp(0, 0.9999);
    const off = huv.x.lessThan(0).or(huv.y.lessThan(0)).or(huv.x.greaterThan(1)).or(huv.y.greaterThan(1));
    // history gone: restart from a 3 × 3 tent, not one jittered sample (a texture edge would take 16 frames to settle)
    const lost = off.or(disoccluded);
    const restart = lost.select(fromYCoCg(tent).clamp(0, 0.9999), now);
    const w = lost.select(float(1), max(max(u.blend, u.reset), reactive.load(at(0, 0)).r));   // a moving transparent sprite takes this frame (TR1)
    return vec4(expand(mix(clipped, restart, w)).div(u.exp), 1);
  });
  const material = new THREE.NodeMaterial(); material.name = 'TAA resolve';
  material.fragmentNode = resolve();
  // a still: draw k of TAA_SAMPLES averaged in, 1/(k+1), with no reprojection or clip (the camera moved inside one animation frame)
  const uK = uniform(1), accumulate = new THREE.NodeMaterial(); accumulate.name = 'TAA still';
  const ce = (c) => compress(c.clamp(0, 65504).mul(u.exp));   // averaged as the resolve blends: in the compressed, exposed colour, near what the eye sees (TS1)
  accumulate.fragmentNode = vec4(expand(mix(ce(history.sample(uv()).rgb), ce(color.sample(uv()).rgb), uK).clamp(0, 0.9999)).div(u.exp), 1);   // clamped as the resolve: no Inf
  const quad = new THREE.QuadMesh(material); quad.name = 'TAA';
  let state;   // undefined, not null: RendererUtils makes one

  return {
    u, out, prevVel,
    /** After the scene pass: this frame blended into the history; `out` then reads it. */
    resolve(r) {
      const { x: w, y: hgt } = r.getDrawingBufferSize(_db);
      if (size.x !== w || size.y !== hgt) { size.set(w, hgt); [...rt, prevVel].forEach((t) => { t.setSize(w, hgt); r.initRenderTarget(t); }); fresh = true; }   // init: a copy into a target never drawn fails
      u.reset.value = fresh ? 1 : 0; fresh = false; u.gamma.value = taaGamma(hgt);
      const dst = rt[cur]; history.value = rt[1 - cur].texture;
      quad.material = stillK === null ? material : accumulate; uK.value = 1 / ((stillK ?? 0) + 1);
      state = THREE.RendererUtils.resetRendererState(r, state);
      try { r.setRenderTarget(dst); quad.render(r); r.copyTextureToTexture(vel.value, prevVel.texture); } finally { THREE.RendererUtils.restoreRendererState(r, state); }
      out.value = dst.texture; cur = 1 - cur;
    },
    /** Round the pre-pass and scene pass: this frame's sub-pixel step (velocity reads the projection without it). */
    jitter(cam, w, h) {
      if (size.x !== w || size.y !== h) fresh = true;   // a new size: resolve() resizes, and this frame is drawn unjittered as a reset
      // the reactive mask's other gate: the camera's screen motion since last frame, in pixels (rotation × focal length, plus
      // translation over a nominal depth), through the sprite's own curve; an eased stop fades it out (TR4). This frame's matrix.
      // The translation term assumes a perspective camera: for an orthographic one focal is px per metre, so it should divide by 1, not CAMERA_DEPTH
      cam.updateMatrixWorld();
      _q.setFromRotationMatrix(cam.matrixWorld); camPos.setFromMatrixPosition(cam.matrixWorld);
      const focal = h / 2 * cam.projectionMatrix.elements[5], px =   // px per unit of tan: right under zoom; for an orthographic camera, px per metre
        fresh ? 0 : 2 * Math.acos(Math.min(1, Math.abs(_q.dot(lastQ)))) * focal + camPos.distanceTo(lastPos) / CAMERA_DEPTH * focal;
      cameraMotion.value = smoothstep01(0.25, 1, px); lastQ.copy(_q);
      cameraPositionPrevious.value.copy(fresh ? camPos : lastPos); lastPos.copy(camPos);
      UNJITTERED.copy(cam.projectionMatrix);
      saved.copy(cam.projectionMatrix); savedInv.copy(cam.projectionMatrixInverse);
      if (fresh) return;   // a reset frame is drawn unjittered
      const [jx, jy] = TAA_JITTER[index]; index = (index + 1) % TAA_SAMPLES;
      const e = cam.projectionMatrix.elements, dx = 2 * jx / w, dy = 2 * jy / h;
      if (cam.isOrthographicCamera) { e[12] += dx; e[13] += dy; } else { e[8] -= dx; e[9] -= dy; }
      cam.projectionMatrixInverse.copy(cam.projectionMatrix).invert(); jittered = true;
    },
    unjitter(cam) { if (!jittered) return; cam.projectionMatrix.copy(saved); cam.projectionMatrixInverse.copy(savedInv); jittered = false; },
    /** The next draw shows only itself (a still, a new world, and every frame an XR session presents: post.js). */
    reset() { fresh = true; index = 0; },   // and the jitter starts its sequence again: what follows a reset draws the same
    /** A still's draw k (0 … TAA_SAMPLES − 1; the first unjittered) averaged in through the accumulate material; null ends it. */
    still(k) { if (k === 0) fresh = true; stillK = k; },
    dispose() { [...rt, prevVel].forEach((t) => t.dispose()); material.dispose(); accumulate.dispose(); },
  };
}
