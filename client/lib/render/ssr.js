// ssr — the world's screen-space reflections: Godot 4's Environment ssr_enabled. A polished floor shows what stands on it, a
// chrome ball the person beside it: what the reflection-probe's still picture and the sky cannot, from what is on screen.
//
// It goes where the probe's reflection goes, and in its place: inside the material's own lighting, before the frame's scene
// pass, the light coming down the reflected ray is mixed from the probe's (or the sky's) to what the ray met on screen, by how
// sure the ray is. So how strongly a surface reflects, and in what colour, is the surface's own (wood a little, chrome all), and
// where a ray finds nothing the probe shows as if there were no SSR. The same hook as the AO (ao.js), one context for both.
//
// Each frame, from the screen-space pre-pass (prepass.js: depth, normals, and which surfaces are polished):
//   1. a ray a pixel, for polished surfaces only, STEPS steps along its line on screen, then halved REFINE times to where it
//      crosses; a surface met from behind, or passed more than a hand behind, is no hit (a hand: what a thin thing, whose far side no screen holds, is taken to be thick).
//   2. the colour there from the LAST frame's scene pass, at the place that point had in it (Godot reads its last frame too). So
//      a reflection holds reflections, and what moves is one frame late in it.
//   3. the target's mips are the blur: a rougher surface reads a smaller one, and past ROUGH none.
// Not three's SSRNode (r186, tried on paper and left): it adds its picture over a finished frame, on top of the probe's reflection
// already in it, and weighs it by metalness, so a glossy floor of wood or stone reflects nothing; its other mode wants a
// denoiser over time. What differs from Godot: its fades, step count and depth tolerance are fixed here (reserved names).
// Not in a headset: post.js draws no pipeline there. What it cannot show is what no camera sees: the underside of a table, what
// is off screen (it fades out towards the edges), what is hidden behind something, and what faces away from the eye (a floor looked down on).
import { THREE } from '../core.js';
import { CONFIG } from '../base.js';
import { isPolished } from './prepass.js';
import { Fn, If, Loop, Break, float, int, vec2, vec3, vec4, uv, screenUV, ivec2, uniform, texture, min, max, clamp, mix, abs, dot, length, normalize, reflect, smoothstep, getViewPosition, roughness } from 'three/tsl';

export const SSR_ROUGH = Object.freeze([0.3, 0.6]);   // full below the first, none past the second
const STEPS = 56, REFINE = 6, RAY_M = 30;   // RAY_M: how far a ray goes
const ONWARD = [0, 0.4];   // cosine between the way we look and the way it goes on
const LINES = 1080;   // the blur is the same share of the screen at any size

let TEX = null; const uLod = uniform(0);
const picture = () => (TEX ??= texture(new THREE.Texture()));   // the scene's read of whichever view drew last (as ao.js's)
// Its texture is one more in a lit material: the last of the 16 a program may read (lightrig.js counts them), and only if no light
// has been miscounted. So a material with every one of its own six maps keeps the probe's reflection, and any other reads this.
const FULLY_MAPPED = 6; let units = 0;
const spare = (material, renderer) => {
  const b = renderer.backend; units ||= Number(CONFIG.params.get('texunits')) || (b?.isWebGLBackend ? b.gl.getParameter(b.gl.MAX_TEXTURE_IMAGE_UNITS) : b?.device?.limits?.maxSampledTexturesPerShaderStage ?? 16);
  return units > 16 || new Set(Object.values(material).filter((v) => v?.isTexture)).size < FULLY_MAPPED;
};
/** For the scene pass's context (ao.js sceneContext): the reflection at this pixel, premultiplied by how sure it is, or null (a see-through surface, no texture to spare). */
export const screenReflection = ({ material, renderer }) => {
  if (!material || material.transparent === true || !spare(material, renderer)) return null;
  return picture().sample(screenUV).level(max(roughness.mul(8).add(uLod), 0)).mul(smoothstep(SSR_ROUGH[0], SSR_ROUGH[1], roughness).oneMinus());
};
if (THREE.PhysicalLightingModel) {
  const threeSpecular = THREE.PhysicalLightingModel.prototype.indirectSpecular;
  THREE.PhysicalLightingModel.prototype.indirectSpecular = function (builder) {
    const s = builder.context.getScreenReflection?.(builder);
    if (s) { const hit = s.toVar(), { radiance } = builder.context; radiance.assign(radiance.mul(hit.a.oneMinus()).add(hit.rgb)); }
    return threeSpecular.call(this, builder);
  };
}

const _db = new THREE.Vector2();
/** One view's reflections. `last`: the scene pass's colour, which still holds the last frame when render() is called. */
export function makeSsr(pre, last, camera) {
  const rt = new THREE.RenderTarget(1, 1, { depthBuffer: false, type: THREE.HalfFloatType, generateMipmaps: true, minFilter: THREE.LinearMipmapLinearFilter, magFilter: THREE.LinearFilter }); rt.texture.name = 'ssr';
  const u = { proj: uniform(new THREE.Matrix4()), projInv: uniform(new THREE.Matrix4()), world: uniform(new THREE.Matrix4()), lastVP: uniform(new THREE.Matrix4()), near: uniform(0.1), size: uniform(new THREE.Vector2(1, 1)), known: uniform(0) };
  const at = (p, d) => getViewPosition(p, d, u.projInv), depthAt = (p) => pre.depth.load(ivec2(clamp(p, 0, 0.99999).mul(u.size))).r;   // loaded: GLSL reads a depth texture's level as a vec4
  const march = Fn(() => {
    const p0 = uv().toConst(), d0 = depthAt(p0).toConst(), n0 = pre.normal.sample(p0).level(0).toConst(), out = vec4(0).toVar();
    // a polished lit surface (prepass.js: the normal's length), and a frame to read
    If(d0.lessThan(1).and(isPolished(n0)).and(u.known.greaterThan(0.5)), () => {
      const P = at(p0, d0).toConst(), N = normalize(n0.xyz).toConst(), R = normalize(reflect(normalize(P), N)).toConst();
      // A ray that turns back toward the eye would need the side of things the eye doesn't see: from above, a floor showed torn scraps of
      // whoever stood on it (R 12-23). So it fades as it turns, and the probe's picture shows: a floor seen at 33° keeps it whole, at 45° has none.
      const onward = smoothstep(ONWARD[0], ONWARD[1], dot(R, normalize(P))).toConst();
      // the ray's end, before the eye's near plane; its line on screen, cut at the screen's edge
      const len = R.z.greaterThan(0).select(min(float(RAY_M), P.z.negate().sub(u.near).div(max(R.z, 1e-4)).mul(0.98)), float(RAY_M)).toConst();
      const h0 = u.proj.mul(vec4(P, 1)).toConst(), h1 = u.proj.mul(vec4(P.add(R.mul(len)), 1)).toConst();
      const toUv = (h) => h.xy.div(h.w).mul(vec2(0.5, -0.5)).add(0.5), a = toUv(h0).toConst(), ab = toUv(h1).sub(a).toConst();
      const room = (p, d) => d.greaterThan(0).select(p.oneMinus(), p).div(max(abs(d), 1e-6)), end = clamp(min(room(a.x, ab.x), room(a.y, ab.y)), 0, 1).toConst();
      const k0 = float(1).div(h0.w).toConst(), k1 = float(1).div(h1.w).toConst(), rayZ = (s) => float(1).div(mix(k0, k1, s));   // depth in front of the eye, straight in 1/z along the line
      const sceneZ = (s) => { const q = a.add(ab.mul(s)); return at(q, depthAt(q)).z.negate(); };
      const lo = float(0).toVar(), hi = float(0).toVar(), was = P.z.negate().toVar(), found = float(0).toVar();
      Loop({ start: int(1), end: int(STEPS), type: 'int', condition: '<=' }, ({ i }) => {
        const s = float(i).div(STEPS).pow(1.6).mul(end).toConst(), z = rayZ(s).toConst(), gap = z.sub(sceneZ(s)).toConst();   // closer together near the surface
        // past the surface there, by no more than this step went and a hand
        If(gap.greaterThan(z.mul(0.004)).and(gap.lessThan(abs(z.sub(was)).mul(1.5).add(0.2))), () => { hi.assign(s); found.assign(1); Break(); });
        lo.assign(s); was.assign(z);
      });
      If(found.greaterThan(0.5), () => {
        Loop({ start: int(0), end: int(REFINE), type: 'int', name: 'j' }, () => { const m = lo.add(hi).mul(0.5).toConst(); If(rayZ(m).greaterThan(sceneZ(m)), () => { hi.assign(m); }).Else(() => { lo.assign(m); }); });
        const q = a.add(ab.mul(hi)).toConst(), dq = depthAt(q).toConst(), Q = at(q, dq).toConst(), nq = pre.normal.sample(q).level(0).xyz.toConst(), z = rayZ(hi).toConst();
        const close = z.sub(Q.z.negate()).lessThan(z.mul(0.02).add(0.15)), front = dot(nq, R).lessThan(0.05);
        const w = u.lastVP.mul(u.world.mul(vec4(Q, 1))).toConst(), lq = toUv(w).toConst();
        const inside = w.w.greaterThan(0).and(lq.x.greaterThan(0)).and(lq.x.lessThan(1)).and(lq.y.greaterThan(0)).and(lq.y.lessThan(1));
        If(dq.lessThan(1).and(close).and(front).and(inside), () => {
          const edge = min(min(q.x, q.x.oneMinus()), min(q.y, q.y.oneMinus())), far = length(Q.sub(P)).div(RAY_M);
          const sure = smoothstep(0, 0.08, edge).mul(smoothstep(0.6, 1, far).oneMinus()).mul(onward).toConst();
          out.assign(vec4(clamp(last.sample(lq).level(0).rgb, vec3(0), vec3(64)).mul(sure), sure));
        });
      });
    });
    return out;
  });
  const mat = new THREE.NodeMaterial(); mat.name = 'SSR'; mat.fragmentNode = march();
  const quad = new THREE.QuadMesh(mat); quad.name = 'SSR'; let state, scale = 1, seen = '';
  return {
    rt, u,
    set(how) { scale = how === 'half' ? 0.5 : 1; },
    /** After the pre-pass, before the scene pass draws over the last frame. */
    render(r) {
      const { x, y } = r.getDrawingBufferSize(_db), W = Math.max(1, Math.round(x * scale)), H = Math.max(1, Math.round(y * scale));
      if (seen !== `${x}x${y}`) { seen = `${x}x${y}`; u.known.value = 0; }   // the scene pass's target is made again: nothing in it
      if (rt.width !== W || rt.height !== H) rt.setSize(W, H);
      u.size.value.set(x, y); u.proj.value.copy(camera.projectionMatrix); u.projInv.value.copy(camera.projectionMatrixInverse); u.world.value.copy(camera.matrixWorld); u.near.value = camera.near;
      uLod.value = Math.log2(H / LINES); picture().value = rt.texture;
      state = THREE.RendererUtils.resetRendererState(r, state);
      try { r.setRenderTarget(rt); quad.render(r); } finally { THREE.RendererUtils.restoreRendererState(r, state); }
    },
    /** After the scene pass: what it drew is the next frame's last, seen from here. */
    drawn() { u.lastVP.value.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse); u.known.value = 1; },
    reset() { u.known.value = 0; },
    dispose() { rt.dispose(); mat.dispose(); },
  };
}
