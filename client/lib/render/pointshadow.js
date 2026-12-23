// three r186's point-shadow filter closes its near/far uniforms over the NodeBuilder, and its bind-group cache never lets go (~0.8 GB a rebuild): this is that filter (MIT, THIRD-PARTY.md) reading them by reference().
// Delete when mrdoob/three.js#35741 is fixed. It is r186's filter: at any three bump re-copy it from the new pointShadowFilter (r187 rewrote it; test/client/point-shadow-leak-test.mjs's pixel rows go red). Every casting PointLight needs it: lightrig's casting slots are the only ones.
import { castsInto } from './layers.js';   // the shadow cache reads the same rule
import { pointReceiverZ } from './shadowfilter.js';
const classes = new WeakMap();

/** A PointShadowNode for `light` whose filter frees its builders, or null when this three has none (THREE, TSL passed in: the test drives real three). */
export function leanPointShadow(THREE, TSL, light) {
  const Base = THREE?.PointShadowNode;
  if (typeof Base !== 'function') return null;
  let Lean = classes.get(Base);
  if (!Lean) {
    const { Fn, float, If, reference, renderGroup, viewZToPerspectiveDepth, viewZToLogarithmicDepth, viewZToReversedPerspectiveDepth } = TSL;
    const filter = Fn(({ filterFn, depthTexture, shadowCoord, shadow }, builder) => {
      const shadowPosition = shadowCoord.xyz.toConst();
      const shadowPositionAbs = shadowPosition.abs().toConst();
      let viewZ = shadowPositionAbs.x.max(shadowPositionAbs.y).max(shadowPositionAbs.z);
      if (shadow.kernelReach) viewZ = pointReceiverZ(viewZ, shadowPosition, shadow);   // ours, not r186's: the kernel's slope bias (shadowfilter.js)
      const shadowCameraNear = reference('near', 'float', shadow.camera).setGroup(renderGroup);
      const shadowCameraFar = reference('far', 'float', shadow.camera).setGroup(renderGroup);
      const bias = reference('bias', 'float', shadow).setGroup(renderGroup);
      const result = float(1.0).toVar();
      If(viewZ.sub(shadowCameraFar).lessThanEqual(0.0).and(viewZ.sub(shadowCameraNear).greaterThanEqual(0.0)), () => {
        let dp;
        if (builder.renderer.reversedDepthBuffer) {
          dp = viewZToReversedPerspectiveDepth(viewZ.negate(), shadowCameraNear, shadowCameraFar);
          dp.subAssign(bias);
        } else if (builder.renderer.logarithmicDepthBuffer) {
          dp = viewZToLogarithmicDepth(viewZ.negate(), shadowCameraNear, shadowCameraFar);
          dp.addAssign(bias);
        } else {
          dp = viewZToPerspectiveDepth(viewZ.negate(), shadowCameraNear, shadowCameraFar);
          dp.addAssign(bias);
        }
        const bd3D = shadowPosition.normalize();
        result.assign(filterFn({ depthTexture, bd3D, dp, shadow, ray: shadowPosition }));   // ray: ours, for a lamp with a size (softshadow.js)
      });
      return result;
    });
    const skipping = new WeakMap();
    Lean = class LeanPointShadowNode extends Base {
      setupShadowFilter(builder, { filterFn, depthTexture, shadowCoord, shadow }) {
        return filter({ filterFn, depthTexture, shadowCoord, shadow });
      }
      // Godot's Light3D.shadow_caster_mask (4.4+; tested against each instance's render layers in its shadow cull,
      // servers/rendering/renderer_scene_cull.cpp): an object casts into this light's map only if its render layers
      // (userData.renderLayers, default 1) meet the light's userData.shadowCasterMask (default all). three decides per
      // object here; its own `layers` stay as they are (they also filter raycasts and cameras). casters.js has the layers.
      getShadowRenderObjectFunction(renderer, shadow) {
        const base = super.getShadowRenderObjectFunction(renderer, shadow);
        let f = skipping.get(base);
        if (!f) {
          const light = this.light;
          f = (object, ...rest) => { if (castsInto(object, light)) base(object, ...rest); };
          f.shadowType = base.shadowType; f.useVelocity = base.useVelocity;
          skipping.set(base, f);
        }
        return f;
      }
    };
    classes.set(Base, Lean);
  }
  return new Lean(light);
}
