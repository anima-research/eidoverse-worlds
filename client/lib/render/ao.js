// ao — the world's ambient occlusion: Godot 4's Environment SSAO (the `environment` component's ssao* fields, Godot's
// defaults), drawn as three's GTAO. Part of the post pipeline (render/post.js), which decides when it is drawn; this file is
// what it draws and how the scene's lighting reads it.
//
// Where the occlusion goes (Godot's scene shader, forward_clustered, ssao_light_affect 0 and ssao_ao_channel_affect 0, its
// defaults): ao = min(the material's own AO, SSAO), and only the AMBIENT light is multiplied by it, i.e. three's indirect
// diffuse and indirect specular (the sky's hemisphere and image light, the environment's ambient), the specular by Godot's
// specular occlusion (below: smooth metal keeps its reflections). Direct light and its
// shadows are never darkened twice. three's hook for this is the builder context's getAO (its builtinAOContext), read where
// a lit material sets up its ambientOcclusion. Unlit materials (MeshBasic: pictures, text, screens, the sky dome) and
// transparent ones are left alone (but a decal, realize/decals.js, whose pixels are an opaque surface's): Godot's SSAO reads an opaque depth pre-pass, and an unlit surface has no ambient term.
//
// Each frame, in this order and never nested inside another pass (render/post.js draw):
//   1. the screen-space pre-pass (render/prepass.js): the opaque scene's depth and view-space normals, one override material,
//      lighting off.
//   2. GTAO (three's GTAONode) at half resolution on that depth and those normals, then a box blur matched to its noise tile
//      (tileBlur, depth- and normal-aware, which is also the upsample) and Godot's mapping from obscurance to visibility (ssao.glsl):
//        visibility = pow(clamp(1 − min(intensity × obscurance, 0.98), 0, 1), power),  obscurance = (1 − GTAO's visibility) × 0.5
//      into the pre-pass's full-resolution one-channel target. So visibility is in [0, 1] by construction: an occlusion pass never
//      brightens (post-pixels PXO1).
//   3. the scene pass reads that target at its own pixel (screenUV) through the getAO context below.
// The context is ONE node for the page (made once per renderer contextNode), so turning AO, glow or auto exposure on and
// off reuses each material's two builds (with AO and without) instead of making new ones: three keys a material's build by
// the context's id, and the render lab's per-pipeline context made a new build of every material on every change, never
// freed (V8 out of memory on the third change, 11-28; post-pixels PXO6 pins it).
//
// What differs from Godot: three's GTAO is not Godot's ASSAO; its obscurance is halved (GTAO_TO_GODOT) so the same intensity
// and power darken about as Godot's do, a calibration inferred from ASSAO's maths, unchecked against a Godot render; Godot's horizon, detail and sharpness have no GTAO dial (reserved names); the
// blur is ours. ssao_light_affect and ssao_ao_channel_affect are held at Godot's default 0 (reserved).
import { THREE } from '../core.js';
import { screenUV, context, float, pow, clamp, min, max, abs, dot, length, floor, vec2, vec3, ivec2, uniform, texture, textureSize, Fn, Loop, getViewPosition, roughness, metalness, PI } from 'three/tsl';
import { unlit } from './prepass.js';
import { ao as gtao } from 'three/addons/tsl/display/GTAONode.js';

// absent = Godot 4's default for each field (the registry's absentMeans say the same)
export const SSAO_ABSENT = Object.freeze({ enabled: false, radius: 1, intensity: 2, power: 1.5 });
export const SSAO_CLAMP = 0.98;          // Godot's shadow_clamp: the darkest any pixel gets, 1 − 0.98
export const AO_RESOLUTION = 0.5;        // GTAO at half the drawing buffer, Godot's default (ssao half_size)
// GTAO's obscurance × this = Godot ASSAO's, so Godot's numbers give Godot's look (inferred from ASSAO's maths, which counts about
// half of a true visibility loss; NOT checked against a Godot render). At 1, Godot's intensity 2 crushed a ball's underside black
export const GTAO_TO_GODOT = 0.5;
export const AO_TILE = 5;   // GTAO's rotation tile in texels: a box this wide cancels it (GTAONode generateMagicSquareNoise)

// three's builtinAOContext, less the unlit materials (BasicLightingModel multiplies its indirect term by the AO), and
// Godot's min in place of three's product with the material's own AO
let CTX = null, TEX = null;
const aoTexture = () => (TEX ??= texture(new THREE.Texture()));   // the scene's read of whichever view's AO drew last
/** The AO's visibility at this pixel (for SSIL: Godot occludes its bounce by the SSAO too). */
export const aoVisibility = () => aoTexture().sample(screenUV).r;
/** The scene pass's context while AO or reflections (render/ssr.js) are drawn: one for each set, per renderer contextNode, for the page (see the header). */
export function sceneContext(renderer, { ao: withAo, reflection = null }) {
  if (CTX?.base !== renderer.contextNode) CTX = { base: renderer.contextNode, nodes: new Map() };
  const key = `${!!withAo}${!!reflection}`; if (CTX.nodes.has(key)) return CTX.nodes.get(key);
  const ao = withAo ? aoTexture().sample(screenUV).r : null;
  const node = context(renderer.contextNode, {
    ...(withAo && { getAO: (input, { material }) => ((material?.transparent === true && !material.userData?.onSurface) || unlit(material) ? input : input !== null ? min(input, ao) : ao), godotSpecularOcclusion: true }),
    ...(reflection && { getScreenReflection: reflection }),
  });
  CTX.nodes.set(key, node); return node;
}
export const aoContext = (renderer) => sceneContext(renderer, { ao: true });

// While AO draws, Godot's specular occlusion, not three's: smooth metal keeps its reflections (scene_forward_clustered.glsl reflective_f)
if (THREE.PhysicalLightingModel) {
  const threeAo = THREE.PhysicalLightingModel.prototype.ambientOcclusion;
  THREE.PhysicalLightingModel.prototype.ambientOcclusion = function (builder) {
    const { ambientOcclusion: ao, irradiance, iblIrradiance, reflectedLight, godotSpecularOcclusion } = builder.context;
    if (godotSpecularOcclusion !== true || !irradiance || !iblIrradiance) return threeAo.call(this, builder);
    const lum = min(dot(irradiance.add(iblIrradiance).mul(ao).div(PI), vec3(0.3, 0.59, 0.11)).mul(8), 1);   // Godot's ambient_light: three's two irradiances / π
    const so = max(min(roughness.oneMinus().mul(metalness).mul(lum).mul(10), 1), lum);
    if (this.clearcoat === true) this.clearcoatSpecularIndirect.mulAssign(ao);
    if (this.sheen === true) this.sheenSpecularIndirect.mulAssign(ao);
    reflectedLight.indirectDiffuse.mulAssign(ao);
    reflectedLight.indirectSpecular.mulAssign(so);
  };
}

/** GTAO at this pixel: an AO_TILE-wide box of its texels on this pixel's surface (blur and upsample; Godot: ssao_blur.glsl) */
function tileBlur(ao, depth, normal, camera) {
  const projInv = uniform(camera.projectionMatrixInverse), R = AO_TILE / 2;
  return Fn(() => {
    const half = vec2(textureSize(ao, 0)), full = vec2(textureSize(depth, 0));
    const p0 = getViewPosition(screenUV, depth.sample(screenUV).r, projInv).toConst();
    const n0 = normal.sample(screenUV).xyz, n0n = n0.div(max(length(n0), 1e-4)).toConst();
    const tol = p0.z.negate().mul(0.02).add(0.01).toConst();   // off this pixel's plane by more than 2% of its distance + 1 cm: another surface
    const c = screenUV.mul(half).toConst(), lo = floor(c.sub(R)).toConst();
    const sum = float(0).toVar(), wsum = float(0).toVar();
    Loop({ start: 0, end: AO_TILE + 1, type: 'int', name: 'j' }, ({ j }) => {
      Loop({ start: 0, end: AO_TILE + 1, type: 'int', name: 'i' }, ({ i }) => {
        const t = lo.add(vec2(float(i), float(j))).toConst();
        const cov = clamp(min(t.add(1), c.add(R)).sub(max(t, c.sub(R))), 0, 1);
        const uvT = t.add(0.5).div(half).toConst(), at = ivec2(clamp(uvT.mul(full), vec2(0), full.sub(1)));
        const pT = getViewPosition(uvT, depth.load(at).r, projInv), nT = normal.load(at).xyz;
        const w = cov.x.mul(cov.y).mul(max(float(1).sub(abs(dot(pT.sub(p0), n0n)).div(tol)), 0))
          .mul(max(dot(nT, n0n).div(max(length(nT), 1e-4)), 0).pow(4));
        sum.addAssign(ao.load(ivec2(clamp(t, vec2(0), half.sub(1)))).r.mul(w)); wsum.addAssign(w);
      });
    });
    return wsum.greaterThan(1e-3).select(sum.div(wsum), ao.sample(screenUV).r);
  })();
}

/** One view's AO, read from its pre-pass (render/prepass.js): GTAO, its blur and Godot's mapping, written into the pre-pass's
 *  target. Made when AO starts drawing for a scene + camera; disposed when it stops (the pre-pass then writes 1). */
export function makeAo(pre, camera) {
  const occl = gtao(pre.depth, pre.normal, camera);
  occl.resolutionScale = AO_RESOLUTION; occl.scale.value = 1;
  occl.updateBeforeType = THREE.NodeUpdateType.RENDER;   // once per draw, as the pre-pass (PXO8)
  const u = { radius: occl.radius, intensity: uniform(SSAO_ABSENT.intensity), power: uniform(SSAO_ABSENT.power) };
  const smooth = tileBlur(occl.getTextureNode(), pre.depth, pre.normal, camera);
  const obscurance = float(1).sub(smooth).mul(GTAO_TO_GODOT);
  pre.setOutput(pow(clamp(float(1).sub(min(u.intensity.mul(obscurance), SSAO_CLAMP)), 0, 1), u.power));
  return {
    occl, u,
    set(p) { u.radius.value = p.radius; u.intensity.value = p.intensity; u.power.value = p.power; },
    /** After the pre-pass drew: the scene's context reads this view's AO. */
    bind() { aoTexture().value = pre.target.texture; },
    dispose() { occl.dispose(); },
  };
}
