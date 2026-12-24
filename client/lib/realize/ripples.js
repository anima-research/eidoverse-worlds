// ripples — rings on the level water, summed in its shader (water.js) from a small ring buffer of sources. Normals only.
// From socketteer's #265; analytic rings, not a render-target sim (the PR description says why).

import { THREE, TSL } from '../core.js';
import { weakestRing } from '../../../shared/splash-logic.js';

const { uniform, uniformArray, Fn, Loop, If, Continue, int, float, vec2, vec3, length, exp, cos, sqrt, max, smoothstep } = TSL;

export const MAX_RIPPLES = 48;
export const RIPPLE = {
  LIFE: 3.5,                  // s a ring lasts
  SPEED: 0.6,                 // m/s its front runs out
  K: (2 * Math.PI) / 0.3,     // crests 30 cm apart
  AMP: 0.022,                 // m of height at strength 1
  DECAY: 1.1,                 // 1/s
};

const slots = Array.from({ length: MAX_RIPPLES }, () => new THREE.Vector4(0, 0, -1e6, 0));   // x, z, born, strength
const ripplesU = uniformArray(slots);
const rippleTime = uniform(0);
let added = 0;
const t0 = performance.now();

const rippleNow = () => (performance.now() - t0) / 1000;
/** Ring the water at (x, z), strength 0..1; the ring with the least left gives up its slot (splashlogic weakestRing). */
export function addRipple(x, z, strength) {
  if (!(Number.isFinite(x) && Number.isFinite(z) && Number.isFinite(strength))) return;   // one NaN ring poisons the whole sheet's shader
  const now = rippleNow();
  slots[weakestRing(slots, now, RIPPLE)].set(x, z, now, Math.max(0, Math.min(1, strength)));
  added++;
}
/** Advance the shader's clock (the water's onBeforeRender). */
export function tickRipples() { rippleTime.value = rippleNow(); }
/** Rings live now, and made ever (probes: a count a slow frame can't age away). */
export const liveRipples = () => { const t = rippleNow(); return slots.filter((v) => v.w > 0 && t - v.z < RIPPLE.LIFE).length; };
export const ripplesMade = () => added;
/** Forget every ring (a world change). */
export function clearRipples() { for (const v of slots) v.set(0, 0, -1e6, 0); }

/** The rings at world (px, pz): vec3(−∂h/∂x, −∂h/∂z, crown foam). */
export const rippleField = Fn(([px, pz]) => {
  const acc = vec3(0, 0, 0).toVar();
  const { LIFE, SPEED, K, AMP, DECAY } = RIPPLE;
  Loop({ start: int(0), end: int(MAX_RIPPLES), type: 'int', name: 'i' }, ({ i }) => {
    const R = ripplesU.element(i);
    const age = rippleTime.sub(R.z);
    If(age.lessThan(0).or(age.greaterThan(LIFE)).or(R.w.lessThanEqual(0)), () => { Continue(); });
    const dx = px.sub(R.x), dz = pz.sub(R.y);
    const width = age.mul(0.3).add(0.15);                                   // the packet widens as it runs
    const reach = age.mul(SPEED).add(width.mul(3));                         // past three widths the ring adds nothing
    If(dx.mul(dx).add(dz.mul(dz)).greaterThan(reach.mul(reach)), () => { Continue(); });   // the cheap test before exp/cos
    const r = max(length(vec2(dx, dz)), float(0.02));
    const off = r.sub(age.mul(SPEED));
    const q = off.div(width);
    const env = exp(q.mul(q).negate()).mul(exp(age.mul(-DECAY))).div(sqrt(r.mul(1.5).add(1)));
    const slope = cos(off.mul(K)).mul(env).mul(R.w).mul(AMP * K);           // ∂h/∂r of AMP·w·env·sin(K·off)
    acc.x.subAssign(slope.mul(dx).div(r));
    acc.y.subAssign(slope.mul(dz).div(r));
    const c = off.div(0.12);                                                // a strong ring's white crown, early on
    acc.z.addAssign(exp(c.mul(c).negate()).mul(exp(age.mul(-3.5))).mul(smoothstep(0.45, 1.0, R.w)));
  });
  return acc;
});
