// Shadow filtering without TAA: one fixed kernel for every light, no per-pixel noise (R 12-09, "popping … hashmark/frosted").
// three r186's PCF rotates 5 Vogel taps by screen-space IGN, made for TAA to average; there is none here. This is Castaño's
// "optimized PCF" 5×5 (The Witness, 2013; MJP's Shadows sample; Bevy's non-TAA default, ShadowFilteringMethod::Gaussian):
// a 5×5 tent from 9 bilinear compare taps whose offsets and weights follow the receiver's place in its texel, so a shadow
// edge slides smoothly with its caster. Point lamps run the same kernel on their cube face's own texel grid.
// The bias it needs: a lit plane's depth runs away across the kernel by reach × texel × tan(slope) (receiver-plane bias,
// Castaño part 1; Godot scales its lamps' normal bias by the slope too), so a lamp's depth bias grows with the slope.
import { Fn, abs, float, max, normalWorld, normalize, reference, renderGroup, shadowPositionWorld, sqrt, texture, cubeTexture, vec2, vec3, vec4 } from 'three/tsl';

/** The farthest texel centre the kernel reads from the receiver, per axis (test/client/render-shadow-test.mjs D3). */
export const REACH_TEXELS = 2.5;
/** The border a cascade tile keeps so the kernel never reads the next tile: REACH rounded up. */
export const FOOTPRINT_TEXELS = 3;
const TAN_MAX = 4;   // the slope term stops growing past ~76° from the light: a face that grazing is all but unlit

/** One axis of the tent at fraction s of a texel: 3 bilinear taps as [weight of 12, offset in texels]. `k` lifts a constant. */
const axis5 = (s, k) => {
  const w0 = k(4).sub(s.mul(3)), w2 = k(1).add(s.mul(3));
  return [[w0, k(3).sub(s.mul(2)).div(w0).sub(2)], [k(7), s.add(3).div(7)], [w2, s.div(w2).add(2)]];
};

/** The 9 taps around `uv` (in texels, centres at i + 0.5): [weight of 144, x, y]. Nodes or, in the test, numbers. */
export function taps5(uv, k) {
  const bx = uv.x.add(0.5).floor(), by = uv.y.add(0.5).floor();
  const U = axis5(uv.x.add(0.5).sub(bx), k), V = axis5(uv.y.add(0.5).sub(by), k);
  const out = [];
  for (const [wv, ov] of V) for (const [wu, ou] of U) out.push([wu.mul(wv), bx.sub(0.5).add(ou), by.sub(0.5).add(ov)]);
  return out;
}

/** A 2D map (the sun's atlas, a spot): Castaño's 5×5 over shadow.mapSize. */
export const pcf5 = Fn(({ depthTexture, shadowCoord, shadow, depthLayer }) => {
  const size = reference('mapSize', 'vec2', shadow).setGroup(renderGroup);
  let sum = float(0);
  for (const [w, x, y] of taps5(shadowCoord.xy.mul(size), float)) {
    let t = texture(depthTexture, vec2(x, y).div(size));
    if (depthTexture.isArrayTexture) t = t.depth(depthLayer);
    sum = sum.add(w.mul(t.compare(shadowCoord.z)));
  }
  return sum.div(144);
});

/** A point lamp's cube: the same kernel on the grid of the face `bd3D` falls on (face coords −1..1, n texels across). */
export const pointPcf5 = Fn(({ depthTexture, bd3D, dp, shadow }) => {
  const n = reference('mapSize', 'vec2', shadow).setGroup(renderGroup).x;
  const a = abs(bd3D);
  const onX = a.x.greaterThanEqual(a.y).and(a.x.greaterThanEqual(a.z));
  const onZ = onX.not().and(a.z.greaterThanEqual(a.y));
  const T1 = onX.select(vec3(0, 1, 0), vec3(1, 0, 0)), T2 = onZ.select(vec3(0, 1, 0), vec3(0, 0, 1));
  const p = bd3D.div(max(a.x, max(a.y, a.z))).toVar();   // on the unit cube
  const c = vec2(p.dot(T1), p.dot(T2)).toVar();
  let sum = float(0);
  for (const [w, x, y] of taps5(c.add(1).mul(n.mul(0.5)), float)) {
    const d = vec2(x, y).mul(2).div(n).sub(1).sub(c);
    sum = sum.add(w.mul(cubeTexture(depthTexture, p.add(T1.mul(d.x)).add(T2.mul(d.y))).compare(dp)));
  }
  return sum.div(144);
});

/** tan of the angle between the surface normal and the direction to the light, clamped. */
const slope = (toLight) => { const c = max(abs(normalWorld.dot(toLight)), 1 / Math.sqrt(1 + TAN_MAX * TAN_MAX)); return sqrt(c.mul(c).oneMinus()).div(c); };

/** A point lamp's receiver depth along the face's axis, pulled toward the lamp by the kernel's reach on its slope (pointshadow.js). */
export const pointReceiverZ = (viewZ, lightToFrag, shadow) => {
  const n = reference('mapSize', 'vec2', shadow).setGroup(renderGroup).x;
  return viewZ.mul(float(1).sub(slope(normalize(lightToFrag).negate()).mul(2 * shadow.kernelReach).div(n)));   // a face texel spans 2 viewZ / n
};

/** A spot's depth bias as three's shadow.biasNode: its own bias, plus the kernel's reach on the slope in [0,1] perspective depth. */
export function spotBiasNode(spot) {
  const sh = spot.shadow, cam = sh.camera;
  const view = reference('matrixWorldInverse', 'mat4', cam).setGroup(renderGroup);
  const near = reference('near', 'float', cam).setGroup(renderGroup), far = reference('far', 'float', cam).setGroup(renderGroup);
  const fov = reference('fov', 'float', cam).setGroup(renderGroup), n = reference('mapSize', 'vec2', sh).setGroup(renderGroup).x;
  const bias = reference('bias', 'float', sh).setGroup(renderGroup);
  const v = view.mul(vec4(shadowPositionWorld, 1)).xyz;
  const d = max(v.z.negate(), near);
  const toLight = normalize(view.transpose().mul(vec4(v.negate(), 0)).xyz);   // view space back to world (a rotation)
  // world: reach × texel (2 d tan(fov/2) / n) × slope; depth: × far near / ((far − near) d²)
  const texelPerD = fov.mul(Math.PI / 360).tan().mul(2).div(n);
  return bias.sub(slope(toLight).mul(sh.kernelReach).mul(texelPerD).mul(far).mul(near).div(far.sub(near).mul(d)));
}
