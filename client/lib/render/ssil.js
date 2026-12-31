// Screen-space indirect light (Godot 4 Environment ssil* fields via Three's half-res SSGINode + spatial DenoiseNode).
// Samples same-frame colour at mip 5, multiplies by MRT albedo and SSAO, and adds the diffuse bounce before exposure.
import { THREE } from '../core.js';
import { Fn, vec3, vec4, uniform, diffuseColor } from 'three/tsl';
import { ssgi } from 'three/addons/tsl/display/SSGINode.js';
import { denoise } from 'three/addons/tsl/display/DenoiseNode.js';
import { receivesAmbient } from './prepass.js';

// absent = Godot 4's default for each field (the registry's absentMeans say the same)
export const SSIL_ABSENT = Object.freeze({ enabled: false, radius: 5, intensity: 1, normalRejection: 1 });
// SSGI's samples without temporal filtering, three's "medium" preset (3 slices × 8 steps × 2 sides = 48 per pixel)
const SSIL_SLICES = 3, SSIL_STEPS = 8;
// what three's SSGI gathers × this = irradiance / π, so ssilIntensity 1 is one physical bounce. Measured (software
// WebGL 2): a floor point at the foot of a wall of radiance 1, half its hemisphere, should gather 0.5; three's SSGI gave 0.70-0.88
// (its own giIntensity, 10, is a look, not a unit). post-pixels PXI2 holds the bounce to the analytic one within a quarter
const SSIL_SCALE = 0.6;
// Godot's ssil half_size default, and its gather's mip (5) scaled to the drawing buffer: 5 at 1080 lines, so the blur is the same share of the screen at any size
const SSIL_RESOLUTION = 0.5, SSIL_SOURCE_MIP = 5, SSIL_MIP_LINES = 1080;
const ssilSourceMip = (h) => Math.max(0, SSIL_SOURCE_MIP + Math.log2(h / SSIL_MIP_LINES));

let ALBEDO = null;
/** The albedo the scene pass writes beside the picture while SSIL draws (render/post.js sceneMrt, blended as the picture is): black for a
 *  surface that is not lit. A name label's whole card, clear edges and all, replaced the wall's, and a grey box stood round the name. */
export const albedoOutput = () => (ALBEDO ??= Fn((builder) => (builder.material?.lights === true ? diffuseColor : vec4(0, 0, 0, diffuseColor.a)))());

/** One view's SSIL, from the scene pass's colour and albedo and the pre-pass. `occlusion`: the SSAO's visibility node, or
 *  null. Returns the bounce (a vec3 to add to the scene colour, before exposure) and its dials. */
export function makeSsil(scenePass, pre, camera, occlusion = null) {
  const color = scenePass.getTextureNode('output'), albedo = scenePass.getTextureNode('diffuseColor');
  const tex = scenePass.renderTarget.textures[0];   // its mips are made after each scene pass (three's backend finishRender)
  tex.generateMipmaps = true; tex.minFilter = THREE.LinearMipmapLinearFilter;
  const mip = uniform(SSIL_SOURCE_MIP), gi = ssgi(color.level(mip), pre.depth, pre.normal, camera);
  const size = gi.setSize.bind(gi);   // SSGINode has no resolutionScale (GTAONode has one)
  gi.setSize = (w, h) => { mip.value = ssilSourceMip(h); size(Math.max(1, Math.round(w * SSIL_RESOLUTION)), Math.max(1, Math.round(h * SSIL_RESOLUTION))); };
  gi.useTemporalFiltering = false;
  gi.useScreenSpaceSampling.value = false;   // the radius in metres, as Godot's
  gi.sliceCount.value = SSIL_SLICES; gi.stepCount.value = SSIL_STEPS;
  gi.updateBeforeType = THREE.NodeUpdateType.RENDER;   // once per draw, not per animation frame (a still: PXA9, PXO8)
  const u = { intensity: uniform(SSIL_ABSENT.intensity) };
  const first = denoise(gi.getGINode(), pre.depth, pre.normal, camera), smooth = denoise(first, pre.depth, pre.normal, camera);
  smooth.index.value = 1;   // the second pass's kernel turned by another noise channel (DenoiseNode index)
  // once per draw, as the gather: a still is a second draw in one animation frame (PXA9); both denoises and what they read
  for (const d of [first, smooth]) { d.updateBeforeType = THREE.NodeUpdateType.RENDER; if (d.textureNode?.isRTTNode) d.textureNode.updateBeforeType = THREE.NodeUpdateType.RENDER; }
  const receives = receivesAmbient(pre.normal);
  let bounce = albedo.rgb.mul(smooth.rgb).mul(u.intensity.mul(SSIL_SCALE)).mul(receives);
  if (occlusion) bounce = bounce.mul(occlusion);
  return {
    gi, u, bounce: vec3(bounce),
    set(p) { gi.radius.value = p.radius; u.intensity.value = p.intensity; gi.backfaceLighting.value = 1 - p.normalRejection; },
    dispose() { gi.dispose(); smooth.textureNode.dispose(); first.dispose(); smooth.dispose(); },   // the second pass reads the first through a render target (convertToTexture)
  };
}
