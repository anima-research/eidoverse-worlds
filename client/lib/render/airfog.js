// airfog — the air's fog: one curve for every surface, as Godot has one. The distance part is three's FogExp2 (scene.fog:
// its colour and density). A world may add a layer that lies below a height (environment.fogHeight, fogHeightDensity).
//
// The layer is even fog of `density` per metre under `top`; what it takes from a surface is 1 − exp(−density × the metres of
// the way from the eye to it that lie in the layer). Straight down from above that is Godot's fog_height number for number
// (1 − exp(−depth × density)). Godot stops there and reads only the surface's height, so inside the layer your own hands
// and the person beside you are as fogged as the far bank; three's exponentialHeightFogFactor has the same gap. Unreal and
// Unity HDRP measure along the view, as here. The two parts are two fogs in a row, so what they let through multiplies
// (Godot takes the greater of the two, which leaves a crease where they cross).
//
// In every program from boot, and passed over at density 0: added when a world first asked, it rebuilt them all in one frame.
import * as TSL from 'three/tsl';

const top = TSL.uniform(0).setGroup(TSL.renderGroup), density = TSL.uniform(0).setGroup(TSL.renderGroup);
let wanted = 0, muted = false;
/** The world's layer: the height of its top, metres, and its density per metre below it (negative: above it; 0: none). */
export function setFogLayer(height, perMetre) {
  top.value = height; wanted = perMetre; density.value = muted ? 0 : wanted;
}
/** While the eye is under water there is no air for the layer to lie in: the water's own optics are what is seen. */
export function muteFogLayer(mute) { muted = !!mute; density.value = muted ? 0 : wanted; }
/** The share of the light from `at` that the layer takes on its way to the eye, 0..1. */
export function fogLayerShare(at) {
  const eye = TSL.cameraPosition, side = TSL.sign(density);
  const a = top.sub(eye.y).mul(side).toVar(), b = top.sub(at.y).mul(side).toVar();   // how deep in the layer each end is
  const inside = TSL.max(a, b).div(TSL.max(a.sub(b).abs(), 1e-4)).clamp(0, 1);         // the share of the way that is in it
  return TSL.float(1).sub(TSL.exp(TSL.abs(density).mul(TSL.distance(eye, at)).mul(inside).negate()));
}
/** `gone` (the distance fog's share) with the layer's added. */
export const withFogLayer = (gone) => TSL.Fn(() => { const g = TSL.float(gone).toVar();
  TSL.If(density.notEqual(0), () => { g.assign(TSL.float(1).sub(TSL.float(1).sub(g).mul(TSL.float(1).sub(fogLayerShare(TSL.positionWorld))))); }); return g; })();
let air = null;
/** The whole of the air's fog as the scene's fogNode over its `fog` (a FogExp2): one node for the page, so putting it back rebuilds nothing. */
export function airFogNode(fog) {
  const ref = (k, t) => TSL.reference(k, t, fog).setGroup(TSL.renderGroup);
  return air ??= TSL.fog(ref('color', 'color'), withFogLayer(TSL.densityFogFactor(ref('density', 'float'))));
}
