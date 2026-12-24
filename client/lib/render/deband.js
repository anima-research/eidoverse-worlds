// deband: Godot's use_debanding / Bevy's DebandDither, ±½ an 8-bit step of per-pixel noise after the output encode (Godot tonemap.glsl screen_space_dither).
// Drawn by three's output quad (installOutput, the plain path) and by the post pipeline's (post.js); each viewer's render.debanding.
import * as THREE from 'three';
import { Fn, vec2, vec3, vec4, dot, fract, uniform, screenCoordinate } from 'three/tsl';
import { settings } from '../settings.js';
import { keepPanels } from './ui-tonemap-bypass.js';

const uDeband = uniform(settings.effective('render.debanding') ? 1 : 0);
settings.subscribe('render.debanding', (v) => { uDeband.value = v ? 1 : 0; });

const dither = Fn(() => fract(vec3(dot(vec2(171, 231), screenCoordinate.xy)).div(vec3(103, 71, 97))).sub(0.5).div(255));
/** An encoded (display-space) colour with the dither added; alpha untouched. */
export const deband = (color) => vec4(color.rgb.add(dither().mul(uDeband)), color.a);

let eyeOutput = null;
/** Something that may stand in for one output pass (vr-glow.js): (renderer, target) => true when it drew it. */
export function setEyeOutput(fn) { eyeOutput = fn; }

/** The plain path: three's output quad leaves the in-world panels' colours alone (ui-tonemap-bypass.js) and gets the dither after its
 *  encode (patched lazily: three builds its NodeManager in init()). */
export function installOutput(renderer) {
  const out = renderer._renderOutput;
  if (typeof out !== 'function') return false;
  renderer._renderOutput = function (rt) {
    if (eyeOutput?.(this, rt)) return;
    const n = this._nodes;
    if (n && !n.__debanded && typeof n.getOutputNode === 'function') {
      const get = n.getOutputNode.bind(n);
      // only an sRGB encode lands in 8 bits here; getOutputCacheKey rebuilds the quad when the colour space moves
      n.getOutputNode = (t) => { const o = keepPanels(get(t).colorNode, this.toneMapping, this.currentColorSpace); return this.currentColorSpace === THREE.SRGBColorSpace ? deband(o) : o; };
      n.__debanded = true;
    }
    return out.call(this, rt);
  };
  return true;
}
