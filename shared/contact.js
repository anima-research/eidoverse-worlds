import { fromBody } from './joints.js';

/** @typedef {{bone: string, from: number[], tier: 'social'|'familiar'|'intimate', of?: string, toward?: string, extendFrom?: string, along?: number, radius?: number, atBone?: string, fallbackOffset?: number[]}} ContactPoint */

/** @type {Record<string, ContactPoint>} */
export const CONTACT_POINTS = {
  hand_l:      { bone: 'leftHand',      from: [1, 0.2, 0.3],   toward: 'leftMiddleProximal', extendFrom: 'leftLowerArm', radius: 0.22, tier: 'social' },
  hand_r:      { bone: 'rightHand',     from: [-1, 0.2, 0.3],  toward: 'rightMiddleProximal', extendFrom: 'rightLowerArm', radius: 0.22, tier: 'social' },
  shoulder_l:  { bone: 'leftUpperArm',  from: [0.6, 1, 0],     tier: 'social' },
  shoulder_r:  { bone: 'rightUpperArm', from: [-0.6, 1, 0],    tier: 'social' },
  forearm_l:   { bone: 'leftLowerArm',  from: [0, 0.3, 1],     toward: 'leftHand', radius: 0.28, tier: 'social' },
  forearm_r:   { bone: 'rightLowerArm', from: [0, 0.3, 1],    toward: 'rightHand', radius: 0.28, tier: 'social' },
  wrist_l:     { bone: 'leftLowerArm', toward: 'leftHand', along: 1, from: [0, 1, 0], radius: 0.16, tier: 'social' },
  wrist_r:     { bone: 'rightLowerArm', toward: 'rightHand', along: 1, from: [0, 1, 0], radius: 0.16, tier: 'social' },
  upper_back:  { bone: 'chest',         from: [0, 0.2, -1],    tier: 'social' },

  head_top:    { bone: 'head',          from: [0, 1, 0.05],    tier: 'familiar' },
  back:        { bone: 'spine',         from: [0, 0, -1],      tier: 'familiar' },
  arm_l:       { bone: 'leftUpperArm',  from: [0, 0.1, 1],     toward: 'leftLowerArm', radius: 0.28, tier: 'familiar' },
  arm_r:       { bone: 'rightUpperArm', from: [0, 0.1, 1],    toward: 'rightLowerArm', radius: 0.28, tier: 'familiar' },
  knee_l:      { bone: 'leftLowerLeg',  from: [0.2, 0.2, 1],   tier: 'familiar' },
  knee_r:      { bone: 'rightLowerLeg', from: [-0.2, 0.2, 1],  tier: 'familiar' },

  foot_l:      { bone: 'leftFoot', toward: 'leftToes', fallbackOffset: [0, 0, 0.10], from: [0, 1, 0], radius: 0.25, tier: 'familiar' },
  foot_r:      { bone: 'rightFoot', toward: 'rightToes', fallbackOffset: [0, 0, 0.10], from: [0, 1, 0], radius: 0.25, tier: 'familiar' },
  neck_back:   { bone: 'neck', toward: 'head', along: 0.35, from: [0, 0, -1], radius: 0.25, tier: 'familiar' },

  eye_l:       { bone: 'head', atBone: 'leftEye', fallbackOffset: [0.055, 0.16, 0.12], from: [0, 0, 1], radius: 0.16, tier: 'intimate' },
  eye_r:       { bone: 'head', atBone: 'rightEye', fallbackOffset: [-0.055, 0.16, 0.12], from: [0, 0, 1], radius: 0.16, tier: 'intimate' },
  cheek_l:     { bone: 'head',          from: [1, 0.15, 0.5],  tier: 'intimate' },
  cheek_r:     { bone: 'head',          from: [-1, 0.15, 0.5], tier: 'intimate' },
  chest_front: { bone: 'chest',         from: [0, 0.1, 1],     tier: 'intimate' },
  waist_l:     { bone: 'spine',         from: [1, -0.1, 0.2],  tier: 'intimate' },
  waist_r:     { bone: 'spine',         from: [-1, -0.1, 0.2], tier: 'intimate' },
  hip_l:       { bone: 'leftUpperLeg',  from: [1, 0.4, 0],     tier: 'intimate' },
  hip_r:       { bone: 'rightUpperLeg', from: [-1, 0.4, 0],    tier: 'intimate' },
};

/** Shared anatomical seed for mesh calibration and headless approximations.
 * Offsets are body-frame fractions of hips-to-head size, never fixed metres. */
export function contactSeed(P, spec, F, scale) {
  const base = P[spec.bone];
  if (!base) return null;
  const exact = spec.atBone && P[spec.atBone];
  const at = [...(exact || base)];
  const next = spec.toward && P[spec.toward];
  const previous = spec.extendFrom && P[spec.extendFrom];
  let estimated = false;
  if (!exact) {
    if (next) for (let i = 0; i < 3; i++) at[i] += (next[i] - at[i]) * (spec.along ?? 0.5);
    else if (previous) for (let i = 0; i < 3; i++) at[i] += (at[i] - previous[i]) * 0.18;
    else if (spec.fallbackOffset) {
      const offset = fromBody(spec.fallbackOffset, F);
      for (let i = 0; i < 3; i++) at[i] += offset[i] * scale;
      estimated = true;
    }
  }
  return { at, estimated };
}

export const TIERS = ['social', 'familiar', 'intimate'];

/** Point names at or below a tier. A policy of 'social' admits only social. */
export function pointsUpTo(tier) {
  const max = TIERS.indexOf(tier);
  if (max < 0) return [];
  return Object.entries(CONTACT_POINTS)
    .filter(([, p]) => TIERS.indexOf(p.tier) <= max)
    .map(([n]) => n);
}

/** Resolve a written name, tolerating the obvious variants a person or an
 *  agent will actually type. Returns null rather than guessing wildly. */
export function canonicalPoint(name) {
  if (typeof name !== 'string') return null;
  const k = name.trim().toLowerCase().replace(/[\s-]+/g, '_');
  if (['back_of_the_neck', 'back_of_neck', 'nape', 'back_neck'].includes(k)) return 'neck_back';
  if (Object.hasOwn(CONTACT_POINTS, k)) return k;
  const side = /left/.test(name.toLowerCase()) ? '_l' : /right/.test(name.toLowerCase()) ? '_r' : '';
  const base = name.trim().toLowerCase().replace(/[\s-]+/g, '_').replace(/left_?|right_?|_l$|_r$/g, '');
  for (const cand of [base + side, base, base + '_l']) if (Object.hasOwn(CONTACT_POINTS, cand)) return cand;
  return null;
}
