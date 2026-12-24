import { SEGMENTS } from './rig-measure.js';

export const DEG = Math.PI / 180;

export const MASS_FRAC = {
  torso: 0.14 + 0.14 + 0.16,
  pelvis: 0.14, spineSeg: 0.14, chestSeg: 0.16,
  head: 0.081,
  upperArm: 0.028, lowerArm: 0.016, hand: 0.006,
  upperLeg: 0.100, lowerLeg: 0.047, foot: 0.015,
};
export const TRUNK_DEPTH = 0.88;
export const REAL_H = 1.70;
export const BODY_KG = 62.0;
export const FINGER_MASS_FRAC = 0.0016;

export const FINGER_STIFFNESS = 12.0;
export const FINGER_DAMPING = 0.9;
export const FINGER_TENDON = 8.0;

export const ERP_LIMIT = 0.35;
export const BT_CONSTRAINT_STOP_ERP = 3;
export const ACTIVE_TAG = 1;
// Bullet's own enum values (ammo.js does not export them)
export const CF_KINEMATIC = 2;
export const DISABLE_DEACTIVATION = 4;

export const LIN_DAMP = 0.12;
export const ANG_DAMP = 0.7;
export const ANG_DAMP_FINGER = 0.95;
export const LIN_DAMP_FINGER = 0.3;
export const FRICTION = 0.85;
export const RESTITUTION = 0.03;

export const FIXED_DT = 1 / 120;
export const MAX_SUBSTEPS = 8;
export const SETTLE_V = 0.07;
export const SETTLE_W = 0.6;
export const SETTLE_TIME = 0.45;
export const DEADLINE = 8;
export const ANG_CEIL = 20;
export const BUILD_WIDEN = 0.12;
export const PIN_TAU = 0.9;
export const PIN_CLAMP_X = 8;
export const GRAB_TAU = 0.4;
export const GRAB_CLAMP_X = 1.2;

export const HAIR_TUNING = {
  mass: 0.003,
  tension: 7.25,
  damping: 0.31,
  gravity: 0.45,
  limit: 25,
  rootExp: 1.2,
};

export const WING_TUNING = {
  mass: 0.55,
  tension: 8,
  damping: 0.15,    // the spring's and the body's angular damping (Bullet's spring damping is a velocity gain: more = snappier)
  gravity: 1.0,
  limit: 70,
  rootExp: 1.0,
};

export const JOINT_SPECS = {
  spine: { ref: 'fwd', x: [-10, 10], twist: 0, z: [-4, 4] },
  chest: { ref: 'fwd', x: [-20, 20], twist: 0, z: [-6, 6] },
  head: { ref: 'fwd', x: [-33, 33], twist: 24, z: [-19, 19] },
  upperArm: { ref: 'fwd', x: [-85, 85], twist: 56, z: [-85, 85] },
  lowerArm: { ref: 'fwd', flex: 145, ext: 2, want: 'fwd', twist: 5, z: [-5, 5] },
  hand: { ref: 'palm', flex: 45, ext: 45, want: 'palm', twist: 8, z: [-15, 15] },
  upperLeg: { ref: 'fwd', flex: 90, ext: 8, want: 'fwd', twist: 0, z: [-13, 13] },
  lowerLeg: { ref: 'fwd', flex: 123, ext: 0, want: 'back', twist: 3, z: [0, 0] },
  foot: { ref: 'up', x: [-35, 35], twist: 12, z: [-12, 12] },
  fingerProx: { ref: 'palm', flex: 90, ext: 6, want: 'palm', twist: 8, z: [-12, 12] },
  fingerMid: { ref: 'palm', flex: 100, ext: 0, want: 'palm', twist: 4, z: [-4, 4] },
  thumb: { ref: 'pinky', flex: 55, ext: 10, want: 'pinky', twist: 12, z: [-25, 25] },
};

export const TORSO_KEYS = new Set(['hips|spine', 'spine|chest', 'chest|neck']);
export const CORE_SEGMENTS = SEGMENTS;
export const EXTRA_SEGMENTS = [
  { a: 'leftHand', b: 'leftMiddleProximal', part: 'hand' },
  { a: 'rightHand', b: 'rightMiddleProximal', part: 'hand' },
  { a: 'leftFoot', b: 'leftToes', part: 'foot' },
  { a: 'rightFoot', b: 'rightToes', part: 'foot' },
];
export const CORE_JOINTS = [
  { at: 'spine', parent: 'hips|spine', child: 'spine|chest', spec: 'spine' },
  { at: 'chest', parent: 'spine|chest', child: 'chest|neck', spec: 'chest' },
  { at: 'neck', parent: 'chest', child: 'neck|head', spec: 'head' },
  { at: 'leftUpperArm', parent: 'chest', child: 'leftUpperArm|leftLowerArm', spec: 'upperArm' },
  { at: 'rightUpperArm', parent: 'chest', child: 'rightUpperArm|rightLowerArm', spec: 'upperArm' },
  { at: 'leftLowerArm', parent: 'leftUpperArm|leftLowerArm', child: 'leftLowerArm|leftHand', spec: 'lowerArm' },
  { at: 'rightLowerArm', parent: 'rightUpperArm|rightLowerArm', child: 'rightLowerArm|rightHand', spec: 'lowerArm' },
  { at: 'leftHand', parent: 'leftLowerArm|leftHand', child: 'leftHand|leftMiddleProximal', spec: 'hand' },
  { at: 'rightHand', parent: 'rightLowerArm|rightHand', child: 'rightHand|rightMiddleProximal', spec: 'hand' },
  { at: 'leftUpperLeg', parent: 'hips', child: 'leftUpperLeg|leftLowerLeg', spec: 'upperLeg' },
  { at: 'rightUpperLeg', parent: 'hips', child: 'rightUpperLeg|rightLowerLeg', spec: 'upperLeg' },
  { at: 'leftLowerLeg', parent: 'leftUpperLeg|leftLowerLeg', child: 'leftLowerLeg|leftFoot', spec: 'lowerLeg' },
  { at: 'rightLowerLeg', parent: 'rightUpperLeg|rightLowerLeg', child: 'rightLowerLeg|rightFoot', spec: 'lowerLeg' },
  { at: 'leftFoot', parent: 'leftLowerLeg|leftFoot', child: 'leftFoot|leftToes', spec: 'foot' },
  { at: 'rightFoot', parent: 'rightLowerLeg|rightFoot', child: 'rightFoot|rightToes', spec: 'foot' },
];
export const FINGERS = ['Index', 'Middle', 'Ring', 'Little'];

// Collision filter bits: (groupA & maskB) && (groupB & maskA), frozen at addRigidBody. ammo.js declares group and
// mask as SHORT, so the budget is 15 bits: bit 0 statics, bits 1..12 the core bodies that self-collide (3 trunk +
// head + 8 limb segments; hands and feet ride their parent limb's bit), bit 14 everything that only wants the
// ground. A group above bit 14 truncates to 0 and collides with nothing.
export const G_STATIC = 1;
export const G_FINGER = 1 << 14;
export const BODY_BITS = 12;
export const FILTER_MAX = 1 << 14;
