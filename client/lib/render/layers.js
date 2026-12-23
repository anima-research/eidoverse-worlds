// Render layers, Godot's VisualInstance3D.layers as a light's shadow_caster_mask reads them (userData.renderLayers on a
// mesh, default RENDER_LAYER_DEFAULT; userData.shadowCasterMask on a light, default every layer). Bodies are on
// RENDER_LAYER_BODY, which world point lamps leave out (lightrig.js POINT_CASTER_MASK). No imports: pointshadow.js's
// test drives it with real three, and the shadow cache and the point shadow node must apply the one rule.
export const RENDER_LAYER_DEFAULT = 1, RENDER_LAYER_BODY = 1 << 1;
/** The alpha cuts lightrig's shadow hook builds, each → the mask it was built on (a clone copies maskShadowNode by reference). */
export const shadowCuts = new WeakMap();
/** A material's shadow mask with any cut of ours taken off: what others should wrap. */
export const shadowMaskBase = (n) => (shadowCuts.has(n) ? shadowCuts.get(n) : n);
/** Whether `o` casts into `light`'s shadow map. */
export const castsInto = (o, light) => ((o.userData?.renderLayers ?? RENDER_LAYER_DEFAULT) & (light?.userData?.shadowCasterMask ?? 0xFFFFFFFF)) !== 0;
/** Drawn for this viewer alone, over the world and not in it: name labels, panels, an editor's lines and boxes. A mirror leaves
 *  it out. Said by the thing (userData.isGizmo, userData.overlay) on it or on anything it hangs under, or by a material that
 *  draws through walls. */
export function isOverlay(o, material) {
  if (material?.depthTest === false) return true;
  for (let n = o, k = 0; n && k < 64; n = n.parent, k++) if (n.userData?.isGizmo || n.userData?.overlay) return true;
  return false;
}
/** An overlay TAA must not resolve, drawn after it (helpers.js): one with colours of its own. A model's ghost is lit by the world's
 *  lamps and stays among them, and so does a name label: its occlusion query asks what stands before it there. */
export const drawnLast = (o, material) => !!(material?.isMeshBasicMaterial || material?.isLineBasicMaterial || material?.isSpriteMaterial)
  && o.occlusionTest !== true && isOverlay(o, material);
/** Part of somebody's body, or hung on one (avatar.js marks its root). */
export function onBody(o) { for (let n = o, k = 0; n && k < 64; n = n.parent, k++) if (n.userData?.isBody) return true; return false; }
