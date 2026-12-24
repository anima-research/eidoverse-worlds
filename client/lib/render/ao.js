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
//   2. GTAO at half resolution on that depth and those normals (gather below, in three's GTAONode: its target, its size, its dials),
//      then a box blur matched to its tile (tileBlur, depth- and normal-aware, which is also the upsample) and Godot's mapping from obscurance to visibility (ssao.glsl):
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
import { screenUV, screenCoordinate, context, float, pow, clamp, min, max, abs, dot, cross, length, normalize, floor, mod, mix, sin, cos, acos, vec2, vec3, vec4, ivec2, uniform, texture, textureSize, Fn, Loop, getViewPosition, roughness, metalness, PI } from 'three/tsl';
import { unlit } from './prepass.js';
import { ao as gtao } from 'three/addons/tsl/display/GTAONode.js';

// absent = Godot 4's default for each field (the registry's absentMeans say the same)
export const SSAO_ABSENT = Object.freeze({ enabled: false, radius: 1, intensity: 2, power: 1.5 });
export const SSAO_CLAMP = 0.98;          // Godot's shadow_clamp: the darkest any pixel gets, 1 − 0.98
export const AO_RESOLUTION = 0.5;        // GTAO at half the drawing buffer, Godot's default (ssao half_size)
// GTAO's obscurance × this = Godot ASSAO's, so Godot's numbers give Godot's look (inferred from ASSAO's maths, which counts about
// half of a true visibility loss; NOT checked against a Godot render). At 1, Godot's intensity 2 crushed a ball's underside black
export const GTAO_TO_GODOT = 0.5;
const SLICES = 4, STEPS = 12;   // lines through the pixel, and samples to each side along a line: with 3 lines, faint bands beside a long straight edge
export const AO_TILE = 5;   // the gather's tile in texels, 25 different sets of samples: a box this wide holds each of them once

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

/** The full-size pixel an AO texel stands on: the gather and the blur ask of the same one. */
const pixelOf = (texel, half, full) => floor(texel.add(0.5).div(half).mul(full));

/** GTAO (Jimenez et al. 2016), as XeGTAO writes it (Intel, MIT), in place of three's gather. Three's starts each texel's steps at a random
 *  number of its own, which no tile cancels: the blur left blotches, still on the screen while the room slid under them (R 12-23: "goopy", 4080).
 *  Here a texel's turn and start are its place in the tile, as Hammersley's points in base 5: 25 spread over both, so the blur has no noise to leave. */
function gather(occl, depth, normal, camera) {
  const proj = uniform(camera.projectionMatrix), projInv = uniform(camera.projectionMatrixInverse);
  return Fn(() => {
    const full = vec2(textureSize(depth, 0)).toConst(), here = pixelOf(floor(screenCoordinate), occl._resolution, full).toConst();
    const at = (px) => getViewPosition(px.add(0.5).div(full), depth.load(ivec2(clamp(px, vec2(0), full.sub(1)))).r, projInv);   // past the screen's edge: as deep as at the edge
    depth.load(ivec2(here)).r.greaterThanEqual(1).discard();
    const P = at(here).toConst(), V = normalize(P.negate()).toConst(), N = normalize(normal.load(ivec2(here)).xyz).toConst();
    const c = floor(screenCoordinate).toConst(), a = mod(c.x.add(c.y.mul(2)), AO_TILE), b = mod(c.x.mul(2).add(c.y), AO_TILE);
    const turn = a.mul(AO_TILE).add(b).div(AO_TILE * AO_TILE).toConst(), start = b.mul(AO_TILE).add(a).add(0.5).div(AO_TILE * AO_TILE).toConst();
    const reach = occl.radius.mul(proj[1][1]).mul(full.y).mul(0.5).div(proj.mul(vec4(P, 1)).w).toConst();   // the radius in pixels, here
    const sum = float(0).toVar();
    Loop({ start: 0, end: SLICES, type: 'int', name: 'i' }, ({ i }) => {
      const angle = float(i).add(turn).mul(Math.PI / SLICES).toConst(), dir = vec2(cos(angle), sin(angle)).toConst();   // y up in view, down on screen
      const D = vec3(dir, 0).toConst(), T = normalize(D.sub(V.mul(dot(D, V)))).toConst(), axis = normalize(cross(T, V)).toConst();
      const pn = N.sub(axis.mul(dot(N, axis))).toConst(), len = length(pn).toConst(), nCos = clamp(dot(pn, V).div(max(len, 1e-4)), 0, 1).toConst();
      const g = acos(nCos).mul(dot(pn, T).lessThan(0).select(-1, 1)).toConst();   // the normal's angle from the view, towards T
      const low = vec2(sin(g).negate(), sin(g)).toConst(), top = low.toVar();   // cosines of the surface's own horizons: along T, and back
      Loop({ start: 0, end: STEPS, type: 'int', name: 'j' }, ({ j }) => {
        const off = (sign) => { const t = float(j).add(start).div(STEPS); return dir.mul(vec2(sign, -sign)).mul(t.mul(t).mul(reach).add(1)); };   // closer together near the pixel, and never the pixel
        const one = (sign, k) => {
          const d = at(floor(here.add(0.5).add(off(sign)))).sub(P).toConst(), l = length(d).toConst();
          const far = max(l.div(occl.radius), abs(d.z)).toConst();   // faded out at the radius, and at a metre nearer or farther (three's thickness, without its edge)
          top[k].assign(max(top[k], mix(low[k], dot(d, V).div(max(l, 1e-4)), max(far.mul(far).oneMinus(), 0))));
        };
        one(1, 'x'); one(-1, 'y');
      });
      const h1 = acos(top.x).toConst(), h2 = acos(top.y).negate().toConst(), arc = (h) => nCos.sub(cos(h.mul(2).sub(g))).add(h.mul(2).mul(sin(g)));
      sum.addAssign(len.mul(arc(h1).add(arc(h2))).mul(0.25));
    });
    return clamp(sum.div(SLICES), 0, 1);
  });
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
        const px = pixelOf(t, half, full).toConst(), at = ivec2(clamp(px, vec2(0), full.sub(1)));
        const pT = getViewPosition(px.add(0.5).div(full), depth.load(at).r, projInv), nT = normal.load(at).xyz;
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
  const setup = occl.setup.bind(occl);
  occl.setup = (builder) => { const out = setup(builder); occl._ao = gather(occl, pre.depth, pre.normal, camera); occl._material.fragmentNode = occl._ao(); return out; };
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
