// ssil — the world's screen-space indirect light: Godot 4's Environment SSIL (the `environment` component's ssil* fields,
// Godot's defaults), drawn as three's SSGINode. One bounce of the light already on screen: a sunlit floor tints the wall
// beside it, a lamp's pool lights the underside of a table, an emissive sign lights the street near it. Like Godot's, it is
// only what the screen holds (light from something off screen or behind something does not bounce) and short-range (radius).
//
// Where the bounce goes (Godot's scene shader: ambient_light += ssil, then ambient_light *= ao): the scene pass writes each
// pixel's albedo (MRT diffuseColor); SSGI gathers the lit colour round each pixel from the same frame's scene pass, with the
// screen-space pre-pass's depth and normals (render/prepass.js); the bounce added to the picture is
//     albedo × gathered irradiance × ssilIntensity × SSIL_SCALE × the pre-pass's "takes ambient" mark × the SSAO (if drawn)
// before exposure, so auto exposure and glow see it as they see any light. Unlit surfaces receive none.
//
// Godot reads the PREVIOUS frame, reprojected, and adds the bounce inside lighting; we read this frame after the scene pass
// and add it after: no lag or ghost when the view moves, and the bounce is diffuse only (Godot's SSIL is too). It does not
// light the next frame's bounce (one bounce, as Godot's).
//
// What differs from Godot: three's SSGI (visibility bitmask, SSILVB) is not Godot's SSIL, and it is denoised spatially
// (three's DenoiseNode) instead of temporally, so it is softer and costs more samples. ssilSharpness has no dial here
// (reserved). ssilNormalRejection is SSGI's backface lighting, inverted (1: a surface facing away gives no light).
import { THREE } from '../core.js';
import { mrt, output, diffuseColor, vec3, uniform } from 'three/tsl';
import { ssgi } from 'three/addons/tsl/display/SSGINode.js';
import { denoise } from 'three/addons/tsl/display/DenoiseNode.js';
import { receivesAmbient } from './prepass.js';

// absent = Godot 4's default for each field (the registry's absentMeans say the same)
export const SSIL_ABSENT = Object.freeze({ enabled: false, radius: 5, intensity: 1, normalRejection: 1 });
// SSGI's samples without temporal filtering, three's "medium" preset (3 slices × 8 steps × 2 sides = 48 per pixel)
export const SSIL_SLICES = 3, SSIL_STEPS = 8;
// what three's SSGI gathers × this = irradiance / π, so ssilIntensity 1 is one physical bounce. Measured (software WebGL 2,
// 12-08): a floor point at the foot of a wall of radiance 1, half its hemisphere, should gather 0.5; three's SSGI gave 0.70-0.88
// (its own giIntensity, 10, is a look, not a unit). post-pixels PXI2 holds the bounce to the analytic one within a quarter
export const SSIL_SCALE = 0.6;

// the scene pass's outputs while SSIL draws: the picture and the albedo. One MRT for the page, so a material's build with it
// is made once (as ao.js's context)
let MRT = null;
export const ssilMrt = () => (MRT ??= mrt({ output, diffuseColor }));

/** One view's SSIL, from the scene pass's colour and albedo and the pre-pass. `occlusion`: the SSAO's visibility node, or
 *  null. Returns the bounce (a vec3 to add to the scene colour, before exposure) and its dials. */
export function makeSsil(scenePass, pre, camera, occlusion = null) {
  const color = scenePass.getTextureNode('output'), albedo = scenePass.getTextureNode('diffuseColor');
  const gi = ssgi(color, pre.depth, pre.normal, camera);
  gi.useTemporalFiltering = false;
  gi.useScreenSpaceSampling.value = false;   // the radius in metres, as Godot's
  gi.sliceCount.value = SSIL_SLICES; gi.stepCount.value = SSIL_STEPS;
  gi.updateBeforeType = THREE.NodeUpdateType.RENDER;   // once per draw, not per animation frame (a still: PXA9, PXO8)
  const u = { intensity: uniform(SSIL_ABSENT.intensity) };
  const smooth = denoise(gi.getGINode(), pre.depth, pre.normal, camera);
  const receives = receivesAmbient(pre.normal);
  let bounce = albedo.rgb.mul(smooth.rgb).mul(u.intensity.mul(SSIL_SCALE)).mul(receives);
  if (occlusion) bounce = bounce.mul(occlusion);
  return {
    gi, u, bounce: vec3(bounce),
    set(p) { gi.radius.value = p.radius; u.intensity.value = p.intensity; gi.backfaceLighting.value = 1 - p.normalRejection; },
    dispose() { gi.dispose(); },
  };
}
