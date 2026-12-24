// panelmark — UI drawn in the world (the VR panels, the curtain, the mic plate: xr/quad-colour.js) keeps the colour its design
// tokens say, whatever tone curve and exposure the world has. The curve runs in one pass over the finished frame, so no
// material can opt out of it by itself, and undoing it in the panel's shader only works for colours the curve can make:
// Khronos Neutral has no input that comes out as a bright orange, so #ffc46b came out white. Drawing panels in a pass of
// their own after the curve (Unity's overlay UI) would lose the scene's depth, its MSAA and what is drawn over a panel.
// So a panel writes its colour as it should be shown (linear) and a mark, and the output pass leaves marked pixels alone.
// The mark is the frame's alpha, 1 wherever the scene is: a panel's coverage c is taken off it twice, so 1 − 2c is there after
// blending, after a see-through thing in front, and after MSAA, and the pass mixes by the c it reads back. (three's own output
// node clamps alpha and divides by it, so it is handed an opaque colour.) A pixel nothing was drawn on stays empty.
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
