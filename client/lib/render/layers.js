// Render layers, Godot's VisualInstance3D.layers as a light's shadow_caster_mask reads them (userData.renderLayers on a
// mesh, default RENDER_LAYER_DEFAULT). Bodies are on RENDER_LAYER_BODY, which world point lamps leave out (light-rig.js
// POINT_CASTER_MASK). The shadow cache and the drawing of the maps (lamp-shadows.js) apply the one rule.
export const RENDER_LAYER_DEFAULT = 1, RENDER_LAYER_BODY = 1 << 1;
/** The alpha cuts lightrig's shadow hook builds, each → the mask it was built on (a clone copies maskShadowNode by reference). */
export const shadowCuts = new WeakMap();
/** A material's shadow mask with any cut of ours taken off: what others should wrap. */
export const shadowMaskBase = (n) => (shadowCuts.has(n) ? shadowCuts.get(n) : n);
/** Whether `o` casts into the shadow map of a lamp with this caster mask. */
export const castsInto = (o, mask) => ((o.userData?.renderLayers ?? RENDER_LAYER_DEFAULT) & mask) !== 0;
/** How much of `o` the sun's map shows, 0 to 1: castShadow is the sun's list, and shadowFade how far a thing has faded onto it or off (casters.js).
 *  A lamp's map shows more (shadow-cache.js showsIn). */
export const sunShows = (o) => (o.castShadow === true ? o.userData.shadowFade ?? 1 : 0);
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

/** Nodes shared by every material that would otherwise make the same ones: three names a program by its nodes' ids, so nodes made per
 *  material are the same shader built once per material. Kept for as long as `owner` is. */
const shared = new WeakMap();
export function sharedNodes(owner, key, make) { const by = shared.get(owner) ?? shared.set(owner, new Map()).get(owner); if (!by.has(key)) by.set(key, make()); return by.get(key); }
