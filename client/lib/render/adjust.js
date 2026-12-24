// adjust — the world's colour adjustments: Godot's Environment adjustment_enabled, _brightness, _contrast, _saturation. The owner's
// look, on the finished picture after the tone curve, with Godot's maths and order (tonemap.glsl): brightness multiplies the linear
// picture, contrast and saturation work on the encoded one, then the dither. In every output pass (the plain one and a headset's:
// ui-tonemap-bypass.js; the post pipeline's: post.js), so it costs no pass, and three plain numbers when a world asks for none. The panels
// in the world keep their colours. A viewer whose post effects are off sees the picture without it. Not the viewer's own
// view.brightness, which is an exposure, before the curve. Godot's adjustment_color_correction (a lookup table) is not here.
import * as THREE from 'three';
import { Fn, If, vec3, uniform, mix, dot, sRGBTransferEOTF, sRGBTransferOETF } from 'three/tsl';
import { settings } from '../settings.js';
import { held } from './glow.js';

const FIELD = { b: 'adjustmentBrightness', c: 'adjustmentContrast', s: 'adjustmentSaturation' }, NONE = { b: 1, c: 1, s: 1 };
const u = { b: uniform(1), c: uniform(1), s: uniform(1) };
let world = null;
function write() { const now = world?.adjustmentEnabled === true && settings.effective('post.enabled') ? held(world, FIELD, NONE) : NONE; for (const k in u) u[k].value = now[k]; }
/** The world's adjustments, from its environment (sky.js applyWorldEnvironment, beside the curve; null = none). */
export function setAdjustments(e) { world = e; write(); }
settings.subscribe('post.enabled', write);
/** An encoded picture (rgb, 0..1), adjusted; as it is in any other colour space. At 1, 1, 1 every step gives back what it was given. */
export const adjust = (rgb, colorSpace) => (colorSpace !== THREE.SRGBColorSpace ? rgb : Fn(() => {
  const c = vec3(rgb).toVar();
  If(u.b.notEqual(1), () => { c.assign(sRGBTransferOETF(sRGBTransferEOTF(c).mul(u.b))); });
  c.assign(mix(vec3(0.5), c, u.c));
  return mix(vec3(dot(c, vec3(1)).div(3)), c, u.s).clamp(0, 1);
})());
export const adjustDebug = () => ({ enabled: world?.adjustmentEnabled === true, brightness: u.b.value, contrast: u.c.value, saturation: u.s.value });
