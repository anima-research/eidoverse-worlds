// velocity — three's VelocityNode, but last frame's vertex goes through this frame's morphs, displacement and positionNode (three takes raw geometry); rows TV1-TV8: test/client/taa-pixels-check.ts
// Not handled yet (a later PR): instanced and batched meshes keep three's per-slot previous matrices (a slot reordered across
// a frustum edge, or one written by the shadow pass first, reads another's), and an object culled for frames keeps a stale one.
import { THREE } from '../core.js';
import { Fn, vec4, uniform, output, screenSize, smoothstep, max, positionLocal, positionPrevious, normalLocal, modelViewMatrix, modelWorldMatrix, materialReference, morphReference, skinning, batch, instancedMesh, subBuild } from 'three/tsl';

/** The camera's position last frame (taa.js sets it), for a positionPreviousNode that rides the camera (sky/construct.js). */
export const cameraPositionPrevious = uniform(new THREE.Vector3());
/** The camera's screen motion since last frame, 0 … 1 through the sprite gate's own curve (taa.js sets it): a sprite still on
 *  screen over a moving background takes the mask (TR3), and an eased stop lets it go (TR4). */
export const cameraMotion = uniform(0);

// NodeMaterial.setupPosition (three r186) keeping last frame's vertex; three's own unless a velocity MRT is drawn
const NM = THREE.NodeMaterial?.prototype;
export const velocityPatched = !!NM?.setupPosition && !NM.setupPosition.__ewVelocity;
if (velocityPatched) {
  const threeSetup = NM.setupPosition;
  NM.setupPosition = function (builder) {
    if (!builder.needsPreviousData()) return threeSetup.call(this, builder);
    const { object, geometry } = builder;
    if (geometry.morphAttributes.position || geometry.morphAttributes.normal || geometry.morphAttributes.color) {
      morphReference(object);
      positionPrevious.assign(positionLocal);
    }
    if (object.isSkinnedMesh === true) skinning(object);
    if (this.displacementMap) {
      const map = materialReference('displacementMap', 'texture'), scale = materialReference('displacementScale', 'float'), bias = materialReference('displacementBias', 'float');
      const d = normalLocal.normalize().mul(map.x.mul(scale).add(bias)).toVar();
      positionLocal.addAssign(d); positionPrevious.addAssign(d);
    }
    if (object.isBatchedMesh) batch(object);
    if (object.isInstancedMesh && object.instanceMatrix && object.instanceMatrix.isInstancedBufferAttribute === true) instancedMesh(object);
    if (this.positionNode !== null) {
      // a displacement at rest is no motion (TV2); a material may name its own last-frame position (TV6)
      const before = positionLocal.toVar(), own = this.positionPreviousNode?.isNode ? subBuild(this.positionPreviousNode, 'POSITION', 'vec3').toVar() : null;
      positionLocal.assign(subBuild(this.positionNode, 'POSITION', 'vec3'));
      if (own) positionPrevious.assign(own);
      else positionPrevious.addAssign(positionLocal.sub(before));
    }
    return positionLocal;
  };
  NM.setupPosition.__ewVelocity = true;
}

/** vec4(NDC motion since last frame, view depth now, view depth then) through `projection`; the depths are taa.js's disocclusion test. */
export function makeVelocityNode(projection) {
  const v = new THREE.VelocityNode(); v.setProjectionMatrix(projection); v.nodeType = 'vec4';
  v.setup = function (builder) {
    // a skinned mesh's vertex goes to the world by its bones and comes back by the mesh's own inverse (bindMatrixInverse, this
    // frame's: three keeps no older one). So last frame's bones are taken to the world by this frame's matrix too: by last
    // frame's, a body that runs counted its step twice, and its history was read from the wrong place (TV9)
    const attached = builder.object?.isSkinnedMesh === true && builder.object.bindMode !== THREE.DetachedBindMode;
    const before = attached ? modelWorldMatrix : this.previousModelWorldMatrix;
    // per vertex, divided per fragment (per fragment, the matrix products cost 6.5 ms of the scene pass, 4080 12-10)
    const cur = uniform(this.projectionMatrix).mul(modelViewMatrix).mul(positionLocal).toVarying('v_velCur');
    const prev = this.previousProjectionMatrix.mul(this.previousCameraViewMatrix.mul(before)).mul(positionPrevious).toVarying('v_velPrev');
    return vec4(cur.xy.div(cur.w).sub(prev.xy.div(prev.w)), cur.w, prev.w);
  };
  return v;
}

/** The MRT output: opaque surfaces only (a transparent one's 0 blends to no change: post.js sceneMrt, TV7); z > 0 where written. */
export const velocityOutput = (velocityNode) => Fn((builder) => (builder.material?.transparent === true ? vec4(0) : velocityNode))();

/** TAA's reactive mask (FSR 2's): a transparent sprite (a nameplate, a label) rides a moving thing but writes no velocity, so
 *  its old place stayed in the history (doubled text while walking, TR1). Its coverage, through its own blending, makes the
 *  resolve take that much of this frame: capped at 0.9 as FSR asks of particles, and only while the sprite moves on screen
 *  (ramping in from a quarter to one pixel a frame) or the camera does, on the same curve (a plate held still on screen by a
 *  follow camera still has a moving background behind it, TR3; an eased stop lets it converge, TR4), so one at rest converges instead of showing each jittered sample (TR2). */
export const reactiveOutput = (velocityNode) => Fn((builder) => {
  if (builder.material?.transparent !== true) return vec4(0, 0, 0, 1);
  if (builder.object?.isSprite !== true && builder.object?.isSkinnedMesh !== true) return vec4(0);   // …nor does a body's glassy part: a wing, a veil (TR5)
  const moving = max(smoothstep(0.25, 1, velocityNode.xy.mul(screenSize).mul(0.5).length()), cameraMotion);
  return vec4(1, 1, 1, output.a.mul(4).min(0.9).mul(moving));
})();
