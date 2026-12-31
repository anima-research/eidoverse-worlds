// Bypass world tone mapping for world-space UI (VR panels, curtain, mic plate) while keeping scene depth and MSAA.
// Panels write linear RGB and encode coverage c into frame alpha as 1 - 2c via ReverseSubtract blending; keepPanels()
// recovers c and mixes un-tonemapped UI over the tonemapped scene (passing opaque alpha to Three's renderOutput).
import * as THREE from 'three';
import { Fn, vec4, float, max, mix, select, clamp, renderOutput } from 'three/tsl';
import { adjust } from './adjust.js';

/** Give a node material `rgb` (linear, as it should be shown) at `alpha`, marked; an opaque material's alpha is 1. */
export function markPanel(m, rgb, alpha) {
  m.outputNode = Fn((builder) => vec4(rgb, builder.material.transparent === true ? alpha : float(1)))();
  m.blending = THREE.CustomBlending;
  m.blendSrc = THREE.SrcAlphaFactor; m.blendDst = THREE.OneMinusSrcAlphaFactor; m.blendEquation = THREE.AddEquation;
  m.blendSrcAlpha = THREE.OneFactor; m.blendDstAlpha = THREE.OneMinusSrcAlphaFactor; m.blendEquationAlpha = THREE.ReverseSubtractEquation;   // frame × (1 − a) − a
  return m;
}
/** The frame `raw` through the output pass: the scene (`scene`: its colour, when something was laid over it: vr-glow.js) by the
 *  tone curve and the world's colour adjustments (adjust.js), the panels as they are, then the encode. */
export const keepPanels = (raw, toneMapping, colorSpace, scene = raw.rgb) => {
  const c = raw.a.oneMinus().mul(0.5).clamp(0, 1), empty = max(raw.r, max(raw.g, max(raw.b, raw.a.abs()))).equal(0);
  const lit = renderOutput(vec4(scene, 1), toneMapping, colorSpace), shown = renderOutput(vec4(clamp(raw.rgb, 0, 1), 1), THREE.NoToneMapping, colorSpace);
  return select(empty, vec4(0), vec4(mix(adjust(lit.rgb, colorSpace), shown.rgb, c), 1));
};
