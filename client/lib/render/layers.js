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
/** A builder's helper (userData.isHelper): an aid drawn for whoever is editing, not part of the world. Under TAA it is drawn after
 *  the resolve (helpers.js); in every other way it is an ordinary object. Marks `root` and what hangs under it now. */
export function markHelper(root) { root.traverse((o) => { o.userData.isHelper = true; }); return root; }
export const isHelper = (o) => o?.userData?.isHelper === true;
