import { fromBody } from './joints.js';
import { humanBones } from './rig.js';

/** @typedef {{bone?: string, node?: string, nodeIndex?: number, offset?: number[], normal?: number[], from?: number[], tier: 'social'|'familiar'|'intimate', tags?: string[], declared?: boolean, how?: 'declared'|'bounds', of?: string, toward?: string, extendFrom?: string, along?: number, radius?: number, atBone?: string, fallbackOffset?: number[]}} ContactPoint */

export const MAX_CONTACT_POINTS = 64;
export const MAX_CONTACT_TAGS = 16;
export const MAX_CONTACT_EXTENT_M = 2.5;
export const MIN_CONTACT_Y_M = -0.5;
export const MAX_CONTACT_Y_M = 3.5;
export const DEFAULT_RECEIVER_RADIUS = 0.20;
export const MIN_RECEIVER_RADIUS = 0.05;
export const MAX_RECEIVER_RADIUS = 1.0;
export const TIERS = ['social', 'familiar', 'intimate'];
export const CONTACT_NAME_RE = /^[a-z][a-z0-9_]{0,47}$/;
export const CONTACT_TAG_RE = /^[a-z][a-z0-9_-]{0,31}$/;

const BAD_KEYS = new Set([
  '__proto__', 'constructor', 'prototype',
  'tostring', 'valueof', 'hasownproperty', 'isprototypeof',
  'propertyisenumerable', 'tolocalestring',
]);

const fin3 = (v) => Array.isArray(v) && v.length === 3 && v.every((n) => typeof n === 'number' && Number.isFinite(n));
const normVec3 = (v) => {
  if (!fin3(v)) return null;
  const l = Math.hypot(v[0], v[1], v[2]);
  return l > 1e-9 ? [v[0] / l, v[1] / l, v[2] / l] : null;
};

/** @type {Record<string, ContactPoint>} */
export const CONTACT_POINTS = {
  hand_l:      { bone: 'leftHand',      from: [1, 0.2, 0.3],   toward: 'leftMiddleProximal', extendFrom: 'leftLowerArm', radius: 0.22, tier: 'social',   tags: ['hand', 'limb', 'left'] },
  hand_r:      { bone: 'rightHand',     from: [-1, 0.2, 0.3],  toward: 'rightMiddleProximal', extendFrom: 'rightLowerArm', radius: 0.22, tier: 'social', tags: ['hand', 'limb', 'right'] },
  shoulder_l:  { bone: 'leftUpperArm',  from: [0.6, 1, 0],     tier: 'social',   tags: ['shoulder', 'arm', 'left'] },
  shoulder_r:  { bone: 'rightUpperArm', from: [-0.6, 1, 0],    tier: 'social',   tags: ['shoulder', 'arm', 'right'] },
  forearm_l:   { bone: 'leftLowerArm',  from: [0, 0.3, 1],     toward: 'leftHand', radius: 0.28, tier: 'social', tags: ['arm', 'forearm', 'limb', 'left'] },
  forearm_r:   { bone: 'rightLowerArm', from: [0, 0.3, 1],    toward: 'rightHand', radius: 0.28, tier: 'social', tags: ['arm', 'forearm', 'limb', 'right'] },
  wrist_l:     { bone: 'leftLowerArm', toward: 'leftHand', along: 1, from: [0, 1, 0], radius: 0.16, tier: 'social', tags: ['wrist', 'hand', 'limb', 'left'] },
  wrist_r:     { bone: 'rightLowerArm', toward: 'rightHand', along: 1, from: [0, 1, 0], radius: 0.16, tier: 'social', tags: ['wrist', 'hand', 'limb', 'right'] },
  upper_back:  { bone: 'chest',         from: [0, 0.2, -1],    tier: 'social',   tags: ['back', 'torso'] },

  head_top:    { bone: 'head',          from: [0, 1, 0.05],    tier: 'familiar', tags: ['head', 'top'] },
  back:        { bone: 'spine',         from: [0, 0, -1],      tier: 'familiar', tags: ['back', 'torso'] },
  arm_l:       { bone: 'leftUpperArm',  from: [0, 0.1, 1],     toward: 'leftLowerArm', radius: 0.28, tier: 'familiar', tags: ['arm', 'limb', 'left'] },
  arm_r:       { bone: 'rightUpperArm', from: [0, 0.1, 1],    toward: 'rightLowerArm', radius: 0.28, tier: 'familiar', tags: ['arm', 'limb', 'right'] },
  knee_l:      { bone: 'leftLowerLeg',  from: [0.2, 0.2, 1],   tier: 'familiar', tags: ['leg', 'knee', 'limb', 'left'] },
  knee_r:      { bone: 'rightLowerLeg', from: [-0.2, 0.2, 1],  tier: 'familiar', tags: ['leg', 'knee', 'limb', 'right'] },

  foot_l:      { bone: 'leftFoot', toward: 'leftToes', fallbackOffset: [0, 0, 0.10], from: [0, 1, 0], radius: 0.25, tier: 'familiar', tags: ['foot', 'limb', 'left'] },
  foot_r:      { bone: 'rightFoot', toward: 'rightToes', fallbackOffset: [0, 0, 0.10], from: [0, 1, 0], radius: 0.25, tier: 'familiar', tags: ['foot', 'limb', 'right'] },
  neck_back:   { bone: 'neck', toward: 'head', along: 0.35, from: [0, 0, -1], radius: 0.25, tier: 'familiar', tags: ['neck', 'back'] },

  eye_l:       { bone: 'head', atBone: 'leftEye', fallbackOffset: [0.055, 0.16, 0.12], from: [0, 0, 1], radius: 0.16, tier: 'intimate', tags: ['eye', 'face', 'head', 'left'] },
  eye_r:       { bone: 'head', atBone: 'rightEye', fallbackOffset: [-0.055, 0.16, 0.12], from: [0, 0, 1], radius: 0.16, tier: 'intimate', tags: ['eye', 'face', 'head', 'right'] },
  cheek_l:     { bone: 'head',          from: [1, 0.15, 0.5],  tier: 'intimate', tags: ['cheek', 'face', 'head', 'left'] },
  cheek_r:     { bone: 'head',          from: [-1, 0.15, 0.5], tier: 'intimate', tags: ['cheek', 'face', 'head', 'right'] },
  chest_front: { bone: 'chest',         from: [0, 0.1, 1],     tier: 'intimate', tags: ['chest', 'torso', 'front'] },
  waist_l:     { bone: 'spine',         from: [1, -0.1, 0.2],  tier: 'intimate', tags: ['waist', 'torso', 'left'] },
  waist_r:     { bone: 'spine',         from: [-1, -0.1, 0.2], tier: 'intimate', tags: ['waist', 'torso', 'right'] },
  hip_l:       { bone: 'leftUpperLeg',  from: [1, 0.4, 0],     tier: 'intimate', tags: ['hip', 'torso', 'left'] },
  hip_r:       { bone: 'rightUpperLeg', from: [-1, 0.4, 0],    tier: 'intimate', tags: ['hip', 'torso', 'right'] },
};

const hasKey = (bag, k) => (bag instanceof Map ? bag.has(k) : (!!bag && Object.hasOwn(bag, k)));

/** Normalize a contact point identifier (case/whitespace/hyphen folded), or null if malformed or prototype-unsafe. */
export function normalizeContactName(name) {
  if (typeof name !== 'string') return null;
  const k = name.trim().toLowerCase().replace(/[\s-]+/g, '_');
  if (!CONTACT_NAME_RE.test(k) || BAD_KEYS.has(k) || k in Object.prototype) return null;
  return k;
}

/** Normalize a VRChat-style tag list (lowercase, unique, max MAX_CONTACT_TAGS). */
export function normalizeContactTags(raw) {
  if (!Array.isArray(raw)) return [];
  const out = [];
  const seen = new Set();
  for (const item of raw) {
    if (typeof item !== 'string') continue;
    const t = item.trim().toLowerCase().replace(/\s+/g, '_');
    if (!CONTACT_TAG_RE.test(t) || BAD_KEYS.has(t) || seen.has(t)) continue;
    seen.add(t);
    out.push(t);
    if (out.length >= MAX_CONTACT_TAGS) break;
  }
  return out;
}

/** Normalize one authored contact point spec from glTF `extras.eidoverse.contacts`.
 *  Fail-closed: an omitted or unrecognized `tier` defaults to `'intimate'`. */
export function normalizeContactSpec(raw, { defaultNode = null, defaultNodeIndex = undefined } = {}) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const tier = typeof raw.tier === 'string' && TIERS.includes(raw.tier) ? raw.tier : 'intimate';
  const tags = normalizeContactTags(raw.tags);
  const bone = typeof raw.bone === 'string' && raw.bone.trim().length > 0 && raw.bone.trim().length <= 64 ? raw.bone.trim() : undefined;
  const node = !bone && typeof raw.node === 'string' && raw.node.trim().length > 0 && raw.node.trim().length <= 128
    ? raw.node.trim()
    : (!bone && typeof defaultNode === 'string' && defaultNode.length > 0 ? defaultNode : undefined);
  const nodeIndex = !bone && !node && Number.isInteger(defaultNodeIndex) && defaultNodeIndex >= 0 ? defaultNodeIndex : undefined;

  /** @type {ContactPoint} */
  const spec = { tier, tags, declared: true };
  if (bone) spec.bone = bone;
  else if (node) spec.node = node;
  else if (nodeIndex !== undefined) spec.nodeIndex = nodeIndex;

  if (fin3(raw.offset) && Math.hypot(raw.offset[0], raw.offset[1], raw.offset[2]) <= 20) {
    spec.offset = [raw.offset[0], raw.offset[1], raw.offset[2]];
    spec.normal = normVec3(raw.normal) ?? [0, 1, 0];
    if (typeof raw.radius === 'number' && Number.isFinite(raw.radius) && raw.radius > 0) {
      spec.radius = Math.min(MAX_RECEIVER_RADIUS, Math.max(MIN_RECEIVER_RADIUS, raw.radius));
    }
    spec.how = 'declared';
  } else if (bone && normVec3(raw.from)) {
    spec.from = [raw.from[0], raw.from[1], raw.from[2]];
    if (typeof raw.toward === 'string' && raw.toward.trim()) spec.toward = raw.toward.trim();
    if (typeof raw.extendFrom === 'string' && raw.extendFrom.trim()) spec.extendFrom = raw.extendFrom.trim();
    if (typeof raw.atBone === 'string' && raw.atBone.trim()) spec.atBone = raw.atBone.trim();
    if (typeof raw.along === 'number' && Number.isFinite(raw.along) && raw.along >= 0 && raw.along <= 2) spec.along = raw.along;
    if (typeof raw.radius === 'number' && Number.isFinite(raw.radius) && raw.radius > 0 && raw.radius <= 5) spec.radius = raw.radius;
    if (fin3(raw.fallbackOffset) && Math.hypot(raw.fallbackOffset[0], raw.fallbackOffset[1], raw.fallbackOffset[2]) <= 5) {
      spec.fallbackOffset = [raw.fallbackOffset[0], raw.fallbackOffset[1], raw.fallbackOffset[2]];
    }
  } else {
    // Node-anchored or root-anchored contact with no explicit offset sits directly at the anchor origin.
    spec.offset = [0, 0, 0];
    spec.normal = normVec3(raw.normal) ?? normVec3(raw.from) ?? [0, 1, 0];
    if (typeof raw.radius === 'number' && Number.isFinite(raw.radius) && raw.radius > 0) {
      spec.radius = Math.min(MAX_RECEIVER_RADIUS, Math.max(MIN_RECEIVER_RADIUS, raw.radius));
    }
    spec.how = 'declared';
  }
  return spec;
}

/** @typedef {{name: string, pts: number[][], radius: number, cls: 'touch'|'intimate'}} ContactReceiver */
/** @typedef {{humanoid: boolean, receivers: ContactReceiver[], meshBox?: {min: number[], max: number[]} | null}} BodyBounds */

const clampNum = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
const inBodyClamp = (p) => fin3(p)
  && Math.abs(p[0]) <= MAX_CONTACT_EXTENT_M
  && Math.abs(p[2]) <= MAX_CONTACT_EXTENT_M
  && p[1] >= MIN_CONTACT_Y_M
  && p[1] <= MAX_CONTACT_Y_M;

/** Shared anchor resolver used by browser `landmarks.js`, MCPL `ReachBody`, and server `bodyProfileFromGltf`. */
export function resolveContactAnchor(spec, { boneNode, rawNode, rootNode }) {
  if (!spec || typeof spec !== 'object') return null;
  if (spec.bone) return boneNode ? boneNode(spec.bone) : null;
  if (spec.nodeIndex !== undefined || spec.node) return rawNode ? rawNode(spec.node, spec.nodeIndex) : null;
  return rootNode ? rootNode() : null;
}

/** Single position evaluator shared by browser (`landmarks.js`), MCPL (`ReachBody`), and server (`bodyProfileFromGltf`).
 *  Resolves the contact's anchor through `resolveContactAnchor` and transforms `spec.offset` via `anchorCtx.localToWorld`. */
export function contactAnchorPosition(spec, anchorCtx) {
  if (!anchorCtx || typeof anchorCtx.localToWorld !== 'function') return null;
  const node = resolveContactAnchor(spec, anchorCtx);
  if (!node) return null;
  const off = fin3(spec?.offset) ? spec.offset : [0, 0, 0];
  const at = anchorCtx.localToWorld(node, off);
  if (!fin3(at)) return null;
  const base = (spec.bone || spec.node || spec.nodeIndex !== undefined)
    ? anchorCtx.localToWorld(node, [0, 0, 0])
    : null;
  return { at, base: fin3(base) ? base : null };
}

/** Walk a glTF scene graph once (cycle-safe) for mesh bounds, parent links, and node rest-pose world transforms. */
function walkGltfScene(gltf) {
  const accessors = Array.isArray(gltf?.accessors) ? gltf.accessors : [];
  const meshes = Array.isArray(gltf?.meshes) ? gltf.meshes : [];
  const nodes = Array.isArray(gltf?.nodes) ? gltf.nodes : [];
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  const nodeWorlds = new Array(nodes.length).fill(null);
  const parentOf = new Map();
  const byName = new Map();
  const grow = (x, y, z) => {
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) return;
    if (x < min[0]) min[0] = x; if (x > max[0]) max[0] = x;
    if (y < min[1]) min[1] = y; if (y > max[1]) max[1] = y;
    if (z < min[2]) min[2] = z; if (z > max[2]) max[2] = z;
  };
  const applyMat = (m, x, y, z) => [
    m[0] * x + m[4] * y + m[8] * z + m[12],
    m[1] * x + m[5] * y + m[9] * z + m[13],
    m[2] * x + m[6] * y + m[10] * z + m[14],
  ];
  const mulMat = (a, b) => {
    const out = new Array(16);
    for (let c = 0; c < 4; c++) {
      for (let r = 0; r < 4; r++) {
        out[c * 4 + r] = a[r] * b[c * 4] + a[4 + r] * b[c * 4 + 1] + a[8 + r] * b[c * 4 + 2] + a[12 + r] * b[c * 4 + 3];
      }
    }
    return out;
  };
  const nodeMat = (n) => {
    if (Array.isArray(n?.matrix) && n.matrix.length === 16 && n.matrix.every(Number.isFinite)) return n.matrix;
    const t = fin3(n?.translation) ? n.translation : [0, 0, 0];
    const s = fin3(n?.scale) ? n.scale : [1, 1, 1];
    const q = Array.isArray(n?.rotation) && n.rotation.length === 4 && n.rotation.every(Number.isFinite) ? n.rotation : [0, 0, 0, 1];
    const ql = Math.hypot(q[0], q[1], q[2], q[3]) || 1;
    const x = q[0] / ql, y = q[1] / ql, z = q[2] / ql, w = q[3] / ql;
    const x2 = x + x, y2 = y + y, z2 = z + z;
    const xx = x * x2, xy = x * y2, xz = x * z2, yy = y * y2, yz = y * z2, zz = z * z2;
    const wx = w * x2, wy = w * y2, wz = w * z2;
    return [
      (1 - (yy + zz)) * s[0], (xy + wz) * s[0], (xz - wy) * s[0], 0,
      (xy - wz) * s[1], (1 - (xx + zz)) * s[1], (yz + wx) * s[1], 0,
      (xz + wy) * s[2], (yz - wx) * s[2], (1 - (xx + yy)) * s[2], 0,
      t[0], t[1], t[2], 1,
    ];
  };
  const addMesh = (meshIdx, m) => {
    const mesh = meshes[meshIdx];
    if (!mesh || !Array.isArray(mesh.primitives)) return;
    for (const prim of mesh.primitives) {
      const acc = accessors[prim?.attributes?.POSITION];
      if (!acc || !fin3(acc.min) || !fin3(acc.max)) continue;
      const xs = [acc.min[0], acc.max[0]], ys = [acc.min[1], acc.max[1]], zs = [acc.min[2], acc.max[2]];
      for (const x of xs) for (const y of ys) for (const z of zs) {
        const p = applyMat(m, x, y, z);
        grow(p[0], p[1], p[2]);
      }
    }
  };
  const ID = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
  const seen = new Set();
  const visit = (idx, parentM, depth) => {
    if (depth > 64 || seen.has(idx) || !nodes[idx]) return;
    seen.add(idx);
    const m = mulMat(parentM, nodeMat(nodes[idx]));
    nodeWorlds[idx] = m;
    if (typeof nodes[idx].name === 'string' && nodes[idx].name && !byName.has(nodes[idx].name)) byName.set(nodes[idx].name, idx);
    if (Number.isInteger(nodes[idx].mesh)) addMesh(nodes[idx].mesh, m);
    for (const ch of Array.isArray(nodes[idx].children) ? nodes[idx].children : []) {
      if (!parentOf.has(ch)) parentOf.set(ch, idx);
      visit(ch, m, depth + 1);
    }
  };
  const sceneIdx = Number.isInteger(gltf?.scene) ? gltf.scene : 0;
  const roots = Array.isArray(gltf?.scenes?.[sceneIdx]?.nodes) ? gltf.scenes[sceneIdx].nodes : null;
  if (roots) {
    for (const r of roots) visit(r, ID, 0);
  } else if (nodes.length) {
    const childSet = new Set();
    for (const n of nodes) for (const ch of Array.isArray(n?.children) ? n.children : []) childSet.add(ch);
    for (let i = 0; i < nodes.length; i++) if (!childSet.has(i)) visit(i, ID, 0);
  } else {
    for (let i = 0; i < meshes.length; i++) addMesh(i, ID);
  }
  const meshBounds = Number.isFinite(min[0])
    ? {
      min: [clampNum(min[0], -MAX_CONTACT_EXTENT_M, MAX_CONTACT_EXTENT_M), clampNum(min[1], MIN_CONTACT_Y_M, MAX_CONTACT_Y_M), clampNum(min[2], -MAX_CONTACT_EXTENT_M, MAX_CONTACT_EXTENT_M)],
      max: [clampNum(max[0], -MAX_CONTACT_EXTENT_M, MAX_CONTACT_EXTENT_M), clampNum(max[1], MIN_CONTACT_Y_M, MAX_CONTACT_Y_M), clampNum(max[2], -MAX_CONTACT_EXTENT_M, MAX_CONTACT_EXTENT_M)],
    }
    : null;
  return { meshBounds, nodeWorlds, parentOf, byName, applyMat };
}

/** Pure axis-aligned bounds from glTF POSITION accessors (clamped to sane body size, cycle-safe). */
function gltfBounds(gltf) {
  return walkGltfScene(gltf).meshBounds ?? { min: [-0.35, 0, -0.35], max: [0.35, 1.4, 0.35] };
}

/** Root/bounds fallback contacts for a non-humanoid GLB with no declared `extras.eidoverse.contacts`. */
export function boundsFallbackContacts(gltf) {
  const { min, max } = gltfBounds(gltf);
  const cx = (min[0] + max[0]) / 2, cy = (min[1] + max[1]) / 2, cz = (min[2] + max[2]) / 2;
  const out = Object.create(null);
  out.center = { offset: [cx, cy, cz], normal: [0, 0, 1], tier: 'social', tags: ['body', 'center'], declared: false, how: 'bounds' };
  out.top    = { offset: [cx, max[1], cz], normal: [0, 1, 0], tier: 'familiar', tags: ['top', 'head'], declared: false, how: 'bounds' };
  out.front  = { offset: [cx, cy, max[2]], normal: [0, 0, 1], tier: 'social', tags: ['body', 'front'], declared: false, how: 'bounds' };
  out.back   = { offset: [cx, cy, min[2]], normal: [0, 0, -1], tier: 'social', tags: ['body', 'back'], declared: false, how: 'bounds' };
  return out;
}

/**
 * Parse a body's advertised contact points from its glTF JSON (`asset.extras.eidoverse.contacts`
 * and/or per-node `nodes[i].extras.eidoverse.contact(s)`).
 *
 * Merge rules:
 * - Humanoid VRMs start with the 27 default `CONTACT_POINTS`; declared entries override defaults and
 *   explicit `null` hides a default.
 * - Non-humanoid GLBs use only their declared entries, or fall back to root/bounds `{ center, top, front, back }`
 *   when none are declared.
 * - Declared points with no `tier` fail closed to `'intimate'`.
 *
 * @returns {Record<string, ContactPoint>}
 */
export function contactsFromGltf(gltf) {
  const humanoid = !!(gltf && typeof gltf === 'object' && humanBones(gltf));
  /** @type {Array<[string, ContactPoint | null]>} */
  const declared = [];

  const pushEntry = (rawName, rawSpec, opts) => {
    const name = normalizeContactName(rawName);
    if (!name) return;
    if (rawSpec === null) { declared.push([name, null]); return; }
    const spec = normalizeContactSpec(rawSpec, opts);
    if (spec) declared.push([name, spec]);
  };

  const rootTable = gltf?.asset?.extras?.eidoverse?.contacts;
  if (rootTable && typeof rootTable === 'object' && !Array.isArray(rootTable)) {
    for (const [k, v] of Object.entries(rootTable)) pushEntry(k, v, {});
  }

  const nodes = Array.isArray(gltf?.nodes) ? gltf.nodes : [];
  for (let i = 0; i < nodes.length; i++) {
    const n = nodes[i];
    const ex = n?.extras?.eidoverse;
    if (!ex || typeof ex !== 'object') continue;
    const opts = { defaultNode: typeof n.name === 'string' && n.name.trim() ? n.name.trim() : null, defaultNodeIndex: i };
    if (ex.contact && typeof ex.contact === 'object' && !Array.isArray(ex.contact)) {
      pushEntry(ex.contact.name, ex.contact, opts);
    }
    if (Array.isArray(ex.contacts)) {
      for (const item of ex.contacts) {
        if (item && typeof item === 'object') pushEntry(item.name, item, opts);
      }
    } else if (ex.contacts && typeof ex.contacts === 'object') {
      for (const [k, v] of Object.entries(ex.contacts)) pushEntry(k, v, opts);
    }
  }

  const out = Object.create(null);
  if (humanoid) {
    for (const [k, v] of Object.entries(CONTACT_POINTS)) {
      out[k] = { ...v, tags: [...(v.tags ?? [])], declared: false };
    }
    for (const [name, spec] of declared) {
      if (spec === null) { delete out[name]; continue; }
      if (!(name in out) && Object.keys(out).length >= MAX_CONTACT_POINTS) continue;
      out[name] = spec;
    }
    return out;
  }

  for (const [name, spec] of declared) {
    if (spec === null) { delete out[name]; continue; }
    if (!(name in out) && Object.keys(out).length >= MAX_CONTACT_POINTS) continue;
    out[name] = spec;
  }
  if (Object.keys(out).length === 0) return boundsFallbackContacts(gltf);
  return out;
}

const receiverRadius = (spec) => (typeof spec?.radius === 'number' && Number.isFinite(spec.radius) && spec.radius > 0
  ? clampNum(spec.radius, MIN_RECEIVER_RADIUS, MAX_RECEIVER_RADIUS)
  : DEFAULT_RECEIVER_RADIUS);

/** Derive clamped sphere receivers from root-anchored declared contact offsets (fallback when full glTF scene isn't cached). */
export function extentFromContacts(contacts) {
  if (!contacts) return null;
  /** @type {ContactReceiver[]} */
  const receivers = [];
  const entries = contacts instanceof Map ? [...contacts.entries()] : Object.entries(contacts);
  for (const [name, spec] of entries) {
    if (!spec?.declared || spec.bone || spec.node || spec.nodeIndex !== undefined) continue;
    if (!fin3(spec.offset) || !inBodyClamp(spec.offset)) continue;
    receivers.push({
      name,
      pts: [spec.offset.slice()],
      radius: receiverRadius(spec),
      cls: spec.tier === 'intimate' ? 'intimate' : 'touch',
    });
    if (receivers.length >= MAX_CONTACT_POINTS) break;
  }
  if (!receivers.length) return null;
  return { humanoid: true, receivers };
}

/** Pure-JSON anchor context fallback when no Three.js headless rig (`shared/rig.js:contactAnchorCtxForGltf`) is passed.
 *  Matches `three-vrm`: both raw nodes and `humanoid.normalizedHumanBonesRoot` sit inside `vrm.scene` (VRM0 π-turned),
 *  normalized bones have identity local rotation so their `offset` is only π-turned on VRM0, and `avatar.root` sits outside. */
function gltfSceneAnchorCtx(scene, { vrm0 = false, hb = null } = {}) {
  const flip = (p) => (vrm0 ? [-p[0], p[1], -p[2]] : [p[0], p[1], p[2]]);
  return {
    boneNode: (b) => {
      const idx = hb?.[b];
      const m = Number.isInteger(idx) ? scene.nodeWorlds[idx] : null;
      return m ? { kind: 'bone', m } : null;
    },
    rawNode: (n, idx) => {
      const i = Number.isInteger(idx) ? idx : (n ? scene.byName.get(n) : undefined);
      const m = i != null ? scene.nodeWorlds[i] : null;
      return m ? { kind: 'raw', m } : null;
    },
    rootNode: () => ({ kind: 'root' }),
    localToWorld: (node, off) => {
      if (node.kind === 'bone') {
        const base = flip([node.m[12], node.m[13], node.m[14]]);
        const fo = flip(off);
        return [base[0] + fo[0], base[1] + fo[1], base[2] + fo[2]];
      }
      if (node.kind === 'raw') return flip(scene.applyMat(node.m, off[0], off[1], off[2]));
      return off.slice();
    },
  };
}

/** Resolve one contact spec's rest-pose position in the browser-drawn body-local frame. */
export function contactRestPosition(spec, scene, { vrm0 = false, hb = null, anchorCtx = null } = {}) {
  const ctx = anchorCtx ?? gltfSceneAnchorCtx(scene, { vrm0, hb });
  if (!spec?.bone && !spec?.node && spec?.nodeIndex === undefined && !fin3(spec?.offset)) return null;
  const pos = contactAnchorPosition(spec, ctx);
  if (!pos) return null;
  const nodeIdx = (!spec.bone && (spec.nodeIndex !== undefined || spec.node))
    ? (Number.isInteger(spec.nodeIndex) ? spec.nodeIndex : (spec.node ? (scene.byName.get(spec.node) ?? null) : null))
    : null;
  return { at: pos.at, base: pos.base, nodeIdx };
}

/** Parse both a body's advertised contacts and its browser-frame clamped contact receivers from glTF JSON in one pass.
 *  When `anchorCtx` is provided (from `shared/rig.js:contactAnchorCtxForGltf` / `makeContactAnchorCtx`), receiver
 *  positions come directly from the shared `makeAvatar` headless rig. Points outside `±2.5 m` horizontally or
 *  `[-0.5, 3.5] m` vertically are dropped and radii are clamped to `<= 1.0 m` so no asset can inflate a huge box.
 *  Non-humanoids always keep their clamped `meshBox` (or core cylinder fallback when meshless) alongside declared receivers.
 *  @returns {{ contacts: Record<string, ContactPoint>, bounds: BodyBounds | null }} */
export function bodyProfileFromGltf(gltf, anchorCtx = null) {
  const contacts = contactsFromGltf(gltf);
  const hb = gltf && typeof gltf === 'object' ? humanBones(gltf) : null;
  const humanoid = !!hb;
  const vrm0 = !!(gltf && typeof gltf === 'object' && !gltf.extensions?.VRMC_vrm && gltf.extensions?.VRM);
  const scene = walkGltfScene(gltf);
  const ctx = anchorCtx ?? gltfSceneAnchorCtx(scene, { vrm0, hb });
  const humanoidNodes = new Set(hb ? Object.values(hb).filter(Number.isInteger) : []);
  const rawNodeOrigin = (idx) => {
    const n = ctx.rawNode ? ctx.rawNode(undefined, idx) : null;
    if (!n) return null;
    const p = ctx.localToWorld(n, [0, 0, 0]);
    return fin3(p) ? p : null;
  };
  /** @type {ContactReceiver[]} */
  const receivers = [];
  for (const [name, spec] of Object.entries(contacts)) {
    const include = !!spec?.declared || (!humanoid && spec?.how === 'bounds');
    if (!include) continue;
    const res = contactRestPosition(spec, scene, { vrm0, hb, anchorCtx: ctx });
    if (!res || !inBodyClamp(res.at)) continue;
    const pts = [res.at];
    if (res.nodeIdx !== null) {
      // Walk the full raw-node parent chain (cycle-guarded) up to the nearest humanoid ancestor so long tails/wings are
      // covered all the way to their base without claiming empty air beside them. On non-humanoid bodies (no humanoid
      // ancestor), the chain naturally terminates at the scene root.
      const seen = new Set([res.nodeIdx]);
      let cur = scene.parentOf.get(res.nodeIdx);
      while (cur != null && !seen.has(cur)) {
        seen.add(cur);
        const pp = rawNodeOrigin(cur);
        if (pp && inBodyClamp(pp)) pts.push(pp);
        if (humanoidNodes.has(cur)) break;
        cur = scene.parentOf.get(cur);
      }
    } else if (spec.bone && res.base && inBodyClamp(res.base)) {
      const dx = res.at[0] - res.base[0], dy = res.at[1] - res.base[1], dz = res.at[2] - res.base[2];
      if (Math.hypot(dx, dy, dz) > 0.05) pts.push(res.base);
    }
    const radius = (!spec.declared && spec.how === 'bounds' && name === 'center' && scene.meshBounds)
      ? clampNum(Math.max(
        (scene.meshBounds.max[0] - scene.meshBounds.min[0]) / 2,
        (scene.meshBounds.max[1] - scene.meshBounds.min[1]) / 2,
        (scene.meshBounds.max[2] - scene.meshBounds.min[2]) / 2,
      ), DEFAULT_RECEIVER_RADIUS, MAX_RECEIVER_RADIUS)
      : receiverRadius(spec);
    receivers.push({ name, pts, radius, cls: spec.tier === 'intimate' ? 'intimate' : 'touch' });
    if (receivers.length >= MAX_CONTACT_POINTS) break;
  }
  const meshBox = !humanoid && scene.meshBounds
    ? { min: scene.meshBounds.min.slice(), max: scene.meshBounds.max.slice() }
    : null;
  const bounds = (humanoid && receivers.length === 0) ? null : { humanoid, receivers, ...(meshBox ? { meshBox } : {}) };
  return { contacts, bounds };
}

/** Return point names from `specs` whose tags intersect any requested tag. */
export function contactsMatchingTags(specs, tags) {
  const want = new Set(normalizeContactTags(tags));
  if (!want.size || !specs) return [];
  const entries = specs instanceof Map ? [...specs.entries()] : Object.entries(specs);
  return entries.filter(([, s]) => Array.isArray(s?.tags) && s.tags.some((t) => want.has(t))).map(([n]) => n);
}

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

/** Point names at or below a tier. A policy of 'social' admits only social. */
export function pointsUpTo(tier, specs = CONTACT_POINTS) {
  const max = TIERS.indexOf(tier);
  if (max < 0) return [];
  const entries = specs instanceof Map ? [...specs.entries()] : Object.entries(specs ?? CONTACT_POINTS);
  return entries
    .filter(([, p]) => { const idx = TIERS.indexOf(p?.tier); return idx >= 0 && idx <= max; })
    .map(([n]) => n);
}

/** Resolve a written name against a body's available contact points (default: the 27 humanoid `CONTACT_POINTS`),
 *  tolerating the obvious variants a person or an agent will actually type. Returns null rather than guessing wildly. */
export function canonicalPoint(name, available = CONTACT_POINTS) {
  if (typeof name !== 'string' || !available) return null;
  const k = name.trim().toLowerCase().replace(/[\s-]+/g, '_');
  if (!k || BAD_KEYS.has(k) || k in Object.prototype) return null;
  if (hasKey(available, k)) return k;
  if (['back_of_the_neck', 'back_of_neck', 'nape', 'back_neck'].includes(k) && hasKey(available, 'neck_back')) return 'neck_back';
  const lower = name.toLowerCase();
  const side = /left/.test(lower) ? '_l' : /right/.test(lower) ? '_r' : '';
  const base = k.replace(/left_?|right_?|_l$|_r$/g, '');
  if (!base || BAD_KEYS.has(base) || base in Object.prototype) return null;
  for (const cand of [base + side, base, base + '_l']) {
    if (cand && !BAD_KEYS.has(cand) && !(cand in Object.prototype) && hasKey(available, cand)) return cand;
  }
  return null;
}
