// ao — the world's ambient occlusion: Godot 4's Environment SSAO (the `environment` component's ssao* fields, Godot's
// defaults), drawn as three's GTAO. Part of the post pipeline (render/post.js), which decides when it is drawn; this file is
// what it draws and how the scene's lighting reads it.
//
// Where the occlusion goes (Godot's scene shader, forward_clustered, ssao_light_affect 0 and ssao_ao_channel_affect 0, its
// defaults): ao = min(the material's own AO, SSAO), and only the AMBIENT light is multiplied by it, i.e. three's indirect
// diffuse and indirect specular (the sky's hemisphere and image light, the environment's ambient). Direct light and its
// shadows are never darkened twice. three's hook for this is the builder context's getAO (its builtinAOContext), read where
// a lit material sets up its ambientOcclusion. Unlit materials (MeshBasic: pictures, text, screens, the sky dome) and
// transparent ones are left alone: Godot's SSAO reads an opaque depth pre-pass, and an unlit surface has no ambient term.
//
// Each frame, in this order and never nested inside another pass (render/post.js draw):
//   1. the pre-pass: the opaque scene through the view's camera, with ONE override material (three's scene.overrideMaterial,
//      through PassNode.overrideMaterial) and lighting off, writing view-space normals (MRT) and depth. One override means
//      one small graph per vertex layout, not every material's graph a second time (the render lab's lit per-material
//      pre-pass cost 1.48 GB of JS heap on the loft, 11-28). three copies each material's positionNode, alphaMap,
//      alphaTest and displacement onto the override, so animated and displaced surfaces occlude where they are drawn.
//   2. GTAO (three's GTAONode) at half resolution on that depth and those normals, then three's DenoiseNode (depth- and
//      normal-aware, one pass) and Godot's mapping from obscurance to visibility (ssao.glsl):
//        visibility = pow(clamp(1 − min(intensity × obscurance, 0.98), 0, 1), power),  obscurance = 1 − GTAO's visibility
//      into a full-resolution one-channel target. So visibility is in [0, 1] by construction: an occlusion pass never
//      brightens (post-pixels PXO1).
//   3. the scene pass reads that target at its own pixel (screenUV) through the getAO context below.
// The context is ONE node for the page (made once per renderer contextNode), so turning AO, glow or auto exposure on and
// off reuses each material's two builds (with AO and without) instead of making new ones: three keys a material's build by
// the context's id, and the render lab's per-pipeline context made a new build of every material on every change, never
// freed (V8 out of memory on the third change, 11-28; post-pixels PXO6 pins it).
//
// What differs from Godot: three's GTAO is not Godot's ASSAO, so the same intensity and power darken by a different amount
// (Godot's mapping, three's obscurance); Godot's horizon, detail and sharpness have no GTAO dial (reserved names); the
// denoise is three's. ssao_light_affect and ssao_ao_channel_affect are held at Godot's default 0 (reserved).
import { THREE } from '../core.js';
import { pass, mrt, normalView, screenUV, context, vec4, float, pow, clamp, min, uniform, texture } from 'three/tsl';
import { ao as gtao } from 'three/addons/tsl/display/GTAONode.js';
import { denoise } from 'three/addons/tsl/display/DenoiseNode.js';

// absent = Godot 4's default for each field (the registry's absentMeans say the same)
export const SSAO_ABSENT = Object.freeze({ enabled: false, radius: 1, intensity: 2, power: 1.5 });
export const SSAO_CLAMP = 0.98;          // Godot's shadow_clamp: the darkest any pixel gets, 1 − 0.98
export const AO_RESOLUTION = 0.5;        // GTAO at half the drawing buffer, Godot's default (ssao half_size)

// What the pre-pass draws: opaque surfaces a viewer sees. Not lines or points (grids, gizmo lines), sprites, a mesh that
// writes no depth or no colour (sky domes, overlay gizmos, masks), anything marked userData.noPrePass (sky.js marks the sky
// it owns), or an alpha-tested cutout (leaves, lace): the override would draw its card solid, and a solid card darkens
// everything round it. A cutout is not an occluder here, and its pixels read the occlusion of what is behind them.
export const inPrePass = (o, m) => !!o?.isMesh && !o.isLine2 && !o.isLineSegments2 && !o.isSprite && m?.depthWrite !== false
  && m?.colorWrite !== false && !(m?.alphaTest > 0) && o.userData?.noPrePass !== true;
// the renderer's per-object hook while the pre-pass draws, for its own scene through its own camera only. Anything three
// draws from inside it (it draws nothing else today: lighting is off) goes through untouched. The render lab's hook dropped
// every depthless draw, the PMREM generator's quads included, and when the sky's image light regenerated inside its
// pre-pass the environment came out white: the loft 2.6× brighter on the RTX 4080 (11-28, DEBUG-ao-brightening).
const prePassObjects = (renderer, prev, own) => function (object, scene, camera, geometry, material, ...rest) {
  if (scene === own.scene && camera === own.camera && !inPrePass(object, material)) return;
  return prev ? prev.call(renderer, object, scene, camera, geometry, material, ...rest) : renderer.renderObject(object, scene, camera, geometry, material, ...rest);
};

// three's builtinAOContext, less the unlit materials (BasicLightingModel multiplies its indirect term by the AO), and
// Godot's min in place of three's product with the material's own AO
const unlit = (m) => m?.isMeshBasicMaterial === true;
let CTX = null, TEX = null;
const aoTexture = () => (TEX ??= texture(new THREE.Texture()));   // the scene's read of whichever view's AO drew last
/** The scene pass's context while AO is drawn: one per renderer contextNode for the page (see the header). */
export function aoContext(renderer) {
  if (CTX?.base === renderer.contextNode) return CTX.node;
  const ao = aoTexture().sample(screenUV).r;
  CTX = { base: renderer.contextNode, node: context(renderer.contextNode, {
    getAO: (input, { material }) => (material?.transparent === true || unlit(material) ? input : input !== null ? min(input, ao) : ao),
  }) };
  return CTX.node;
}

// the lighting the pre-pass draws with: none. Made at the first AO, not at import (the node test stubs have no Lighting)
let UNLIT = null;
const unlitLighting = () => { if (!UNLIT && THREE.Lighting) { UNLIT = new THREE.Lighting(); UNLIT.enabled = false; } return UNLIT; };

/** One view's AO: its pre-pass, GTAO and output target. Made when AO starts drawing for a scene + camera; disposed when it stops. */
export function makeAo(renderer, scene, camera) {
  const pre = pass(scene, camera, { samples: 0 });   // GTAO gathers depth, and a multisampled depth can't be gathered (lab 11-06)
  pre.renderTarget.isWorldPass = true;               // the world's own pass for syncgate, as the scene pass
  pre.transparent = false;
  pre.lighting = unlitLighting();
  const over = new THREE.MeshBasicNodeMaterial({ side: THREE.DoubleSide }); over.name = 'SSAO pre-pass';
  pre.overrideMaterial = over;
  pre.setMRT(mrt({ output: normalView }));
  const up = pre.updateBefore.bind(pre);
  pre.updateBefore = (frame) => {
    const r = frame.renderer, prev = r.getRenderObjectFunction();
    r.setRenderObjectFunction(prePassObjects(r, prev, pre));
    try { return up(frame); } finally { r.setRenderObjectFunction(prev); }
  };
  const depth = pre.getTextureNode('depth'), normal = pre.getTextureNode('output');
  const occl = gtao(depth, normal, camera);
  occl.resolutionScale = AO_RESOLUTION; occl.scale.value = 1;
  // once per draw, not once per animation frame: a still is a second draw inside one (capture.js), and three runs FRAME nodes
  // once per frame, so it would read the loop's last pose (post-pixels PXO8; the scene pass and glow do the same, PXA9)
  pre.updateBeforeType = occl.updateBeforeType = THREE.NodeUpdateType.RENDER;
  const u = { radius: occl.radius, intensity: uniform(SSAO_ABSENT.intensity), power: uniform(SSAO_ABSENT.power) };
  const smooth = denoise(occl.getTextureNode(), depth, normal, camera);
  const obscurance = float(1).sub(smooth.r);
  const vis = pow(clamp(float(1).sub(min(u.intensity.mul(obscurance), SSAO_CLAMP)), 0, 1), u.power);
  const pipe = new THREE.RenderPipeline(renderer);
  pipe.outputColorTransform = false;   // a value for the lighting, not a picture
  pipe.outputNode = vec4(vis, vis, vis, 1);
  const target = new THREE.RenderTarget(1, 1, { depthBuffer: false, format: THREE.RedFormat, type: THREE.UnsignedByteType });
  target.texture.name = 'SSAO';
  const size = new THREE.Vector2();
  return {
    pre, occl, pipe, target, u, scene, camera,
    set(p) { u.radius.value = p.radius; u.intensity.value = p.intensity; u.power.value = p.power; },
    /** Draws this frame's AO into its target and points the scene's context at it. Before the scene pass, never inside it. */
    render(r) {
      r.getDrawingBufferSize(size);
      if (target.width !== size.x || target.height !== size.y) target.setSize(size.x, size.y);
      const prev = r.getRenderTarget();
      r.setRenderTarget(target);
      try { pipe.render(); } finally { r.setRenderTarget(prev); }
      aoTexture().value = target.texture;
    },
    dispose() { pipe.dispose(); occl.dispose(); pre.dispose(); over.dispose(); target.dispose(); },
  };
}
