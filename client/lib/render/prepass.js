// Screen-space depth + view-space normal pre-pass for SSAO (ao.js) and SSIL (ssil.js), drawn in its own unnested pipeline.
// Uses one unlit overrideMaterial (avoids per-material shader duplication) and encodes receivesAmbient in normal length
// (1 lit, 0.5 unlit) so SSIL skips MeshBasic surfaces.
import { THREE } from '../core.js';
import { pass, mrt, normalView, screenUV, vec4, float, materialReference, step, length } from 'three/tsl';

// What the pre-pass draws: opaque surfaces a viewer sees. Not lines or points (grids, gizmo lines), sprites, a mesh that
// writes no depth or no colour (sky domes, overlay gizmos, masks), anything marked userData.noPrePass (sky.js marks the sky
// it owns), or an alpha-tested cutout (leaves, lace): the override would draw its card solid, and a solid card darkens
// everything round it. A cutout is not an occluder here, and its pixels read the occlusion of what is behind them.
const inPrePass = (o, m) => !!o?.isMesh && !o.isLine2 && !o.isLineSegments2 && !o.isSprite && m?.depthWrite !== false
  && m?.colorWrite !== false && !(m?.alphaTest > 0) && o.userData?.noPrePass !== true;
const UNLIT_MARK = 0.5;
/** 1 where the pre-pass drew a surface that takes ambient light, else 0 (unlit, or nothing drawn): from the normal's length. */
export const receivesAmbient = (normal) => step(0.75, length(normal.sample(screenUV).xyz));
export const unlit = (m) => m?.isMeshBasicMaterial === true;   // NodeMaterial copies the classic flag, so MeshBasicNodeMaterial has it too

// the renderer's per-object hook while the pre-pass draws, for its own scene through its own camera only. Anything three
// draws from inside it (it draws nothing else today: lighting is off) goes through untouched: dropping every
// depthless draw drops the PMREM generator's quads too, and when the sky's image light regenerated inside the pre-pass the
// environment came out white, a room 2.6× brighter.
const prePassObjects = (renderer, prev, own) => function (object, scene, camera, geometry, material, ...rest) {
  const draw = () => (prev ? prev.call(renderer, object, scene, camera, geometry, material, ...rest) : renderer.renderObject(object, scene, camera, geometry, material, ...rest));
  if (scene !== own.scene || camera !== own.camera) return draw();
  if (!inPrePass(object, material)) return;
  // the one override's mark, flipped for this draw (a material uniform, read per draw). A second override material swapped
  // in here was never drawn: three keeps one override for the pass (the unlit wall went missing from the pre-pass)
  own.over.receivesAmbient = unlit(material) ? UNLIT_MARK : 1;
  try { return draw(); } finally { own.over.receivesAmbient = 1; }
};

// the lighting the pre-pass draws with: none. Made at the first pre-pass, not at import (the node test stubs have no Lighting)
let UNLIT = null;
const unlitLighting = () => { if (!UNLIT && THREE.Lighting) { UNLIT = new THREE.Lighting(); UNLIT.enabled = false; } return UNLIT; };

/** One view's pre-pass: made when a screen-space effect starts drawing for a scene + camera; disposed when none does. */
export function makePrePass(renderer, scene, camera) {
  const pre = pass(scene, camera, { samples: 0 });   // GTAO gathers depth, and a multisampled depth can't be gathered
  pre.renderTarget.isWorldPass = true;               // the world's own pass for syncgate, as the scene pass
  pre.transparent = false;
  pre.lighting = unlitLighting();
  const mk = (name, receives) => { const m = new THREE.MeshBasicNodeMaterial({ side: THREE.DoubleSide }); m.name = name; m.receivesAmbient = receives; return m; };
  const own = { scene, camera, over: mk('screen-space pre-pass', 1) };
  pre.overrideMaterial = own.over;
  // the view-space normal, its LENGTH the mark: 1 where the surface takes ambient light, UNLIT_MARK where it is unlit, 0 where
  // nothing was drawn. Not in alpha: the write is multiplied by it (at 0 the unlit wall went missing; at 0.5 every normal was half as long, and matt walls lost their bounce light). GTAO and the denoise
  // normalise what they read, so the length is theirs to ignore
  pre.setMRT(mrt({ output: vec4(normalView.mul(materialReference('receivesAmbient', 'float')), 1) }));
  const up = pre.updateBefore.bind(pre);
  pre.updateBefore = (frame) => {
    const r = frame.renderer, prev = r.getRenderObjectFunction();
    r.setRenderObjectFunction(prePassObjects(r, prev, own)); const { fog, fogNode } = scene; scene.fog = scene.fogNode = null;   // it draws none, and a program's name says which fog the scene had
    try { return up(frame); } finally { r.setRenderObjectFunction(prev); scene.fog = fog; scene.fogNode = fogNode; }
  };
  // once per draw, not once per animation frame: a still is a second draw inside one (capture.js), and three runs FRAME nodes
  // once per frame, so it would read the loop's last pose (post-pixels PXO8; the scene pass and glow do the same, PXA9)
  pre.updateBeforeType = THREE.NodeUpdateType.RENDER;
  const depth = pre.getTextureNode('depth'), normal = pre.getTextureNode('output');
  const pipe = new THREE.RenderPipeline(renderer);
  pipe.outputColorTransform = false;   // a value for the lighting, not a picture
  const target = new THREE.RenderTarget(1, 1, { depthBuffer: false, format: THREE.RedFormat, type: THREE.UnsignedByteType });
  target.texture.name = 'screen-space';
  const size = new THREE.Vector2();
  const self = {
    pass: pre, depth, normal, pipe, target, scene, camera,
    /** What the pipeline writes into the target (AO's visibility); its graph must read the pre-pass, or the pre-pass won't run. */
    setOutput(v) { pipe.outputNode = vec4(v, v, v, 1); pipe.needsUpdate = true; },
    /** Draws this frame's pre-pass (and what reads it into the target). Before the scene pass, never inside it. */
    render(r) {
      r.getDrawingBufferSize(size);
      if (target.width !== size.x || target.height !== size.y) target.setSize(size.x, size.y);
      const prev = r.getRenderTarget();
      r.setRenderTarget(target);
      try { pipe.render(); } finally { r.setRenderTarget(prev); }
    },
    dispose() { pipe.dispose(); pre.dispose(); own.over.dispose(); target.dispose(); },
  };
  // with no AO: 1 everywhere, from a graph that reads the depth so three runs the pre-pass here (× 0: the value is 1)
  self.setOutput(float(1).add(depth.sample(screenUV).r.mul(0)));
  return self;
}
