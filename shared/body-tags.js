// bodytags — Non-Humanoid Resident-Body Tag Contract (#14, docs/design/NON-HUMANOID-BODY-CONTRACT.md).
//
// Pure, engine-neutral parser shared by browser (`client/lib/assets.js`, `avatar.js`), server (`upload.ts`,
// `vrm-height.ts`), and headless MCPL (`rig-bones.ts`, `physics.ts`, `body-state.ts`).
//
// Core principles:
//  1. No privileged body categories (`isHumanoid`, `quadruped`, `avian`, etc.) — only tags.
//  2. VRM 1.0 `VRMC_vrm.humanoid.humanBones` is simply one automatic tag provider populating the same BodyTagMap.
//  3. Singular tags (`root`, `head`, `gaze`, `seat`, `pelvis`, `nameplate`) refuse duplicates naming both nodes.
//  4. Repeatable tags (`reach:<name>`, `foot:<name>`) compose freely on the same node, refuse duplicate `<name>`s.
//  5. Unrecognised tags emit flat warnings naming the tag and node rather than failing closed or vanishing silently.

import { humanBones } from './rig.js';

export const SINGULAR_TAGS = Object.freeze(['root', 'head', 'gaze', 'seat', 'pelvis', 'nameplate']);
export const REPEATABLE_PREFIXES = Object.freeze(['reach', 'foot']);
export const REACH_MODES = Object.freeze(['ik', 'aim']);
export const MAX_REACH_EXTEND_M = 3.0;
export const DEFAULT_FREE_EXTEND_M = 2.0;
export const DEFAULT_AIM_BEND_DEG = 75;
export const MAX_CHAIN_NODES = 32;
export const MAX_CHAINS = 16;
export const MAX_CLIPS = 64;

export const TAG_NAME_RE = /^[a-zA-Z][a-zA-Z0-9_]{0,47}$/;
export const CLIP_SLOT_RE = /^[a-zA-Z][a-zA-Z0-9_-]{0,47}$/;

const BAD_KEYS = new Set([
  '__proto__', 'constructor', 'prototype',
  'toString', 'valueOf', 'hasOwnProperty', 'isPrototypeOf',
  'propertyIsEnumerable', 'toLocaleString',
]);

const isSafeKey = (k) => typeof k === 'string' && k.length > 0 && !BAD_KEYS.has(k) && !(k in Object.prototype);
const fin3 = (v) => Array.isArray(v) && v.length === 3 && v.every((n) => typeof n === 'number' && Number.isFinite(n));
const normVec3 = (v, fallback) => {
  if (!fin3(v)) return [...fallback];
  const l = Math.hypot(v[0], v[1], v[2]);
  return l > 1e-9 ? [v[0] / l, v[1] / l, v[2] / l] : [...fallback];
};

/** Normalize authored contact frame `{ normal, forward, standoffM }` for a `reach:*` effector. */
export function normalizeContactFrame(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const normal = normVec3(src.normal, [0, 1, 0]);
  const forward = normVec3(src.forward, [0, 0, 1]);
  const rawS = Number(src.standoffM);
  const standoffM = Number.isFinite(rawS) && rawS >= 0 ? Math.min(0.3, rawS) : 0;
  return { normal, forward, standoffM };
}

/** Normalize creator-declared `stretch`: `1.0` (no stretch, default) or `"free"` (floating effector). */
export function normalizeStretch(raw, floating = false) {
  if (raw === 'free') return 'free';
  if (typeof raw === 'number' && Number.isFinite(raw) && raw <= 1.0) return 1.0;
  return floating ? 'free' : 1.0;
}

/** Normalize per-joint weights for an FK aim chain (positive, normalized to sum 1.0, weighted toward tip by default). */
export function normalizeAimWeights(raw, count) {
  if (count <= 0) return [];
  if (Array.isArray(raw) && raw.length === count && raw.every((w) => typeof w === 'number' && Number.isFinite(w) && w >= 0)) {
    const sum = raw.reduce((a, b) => a + b, 0);
    if (sum > 1e-9) return raw.map((w) => w / sum);
  }
  const rawRamp = Array.from({ length: count }, (_, i) => i + 1);
  const sum = rawRamp.reduce((a, b) => a + b, 0);
  return rawRamp.map((w) => w / sum);
}

/** Normalize per-joint bend limits in degrees for a chain. */
export function normalizeBendLimits(raw, count, defaultDeg = DEFAULT_AIM_BEND_DEG) {
  const clampDeg = (v) => Math.max(1, Math.min(180, Number(v)));
  const lim = raw && typeof raw === 'object' ? raw.maxBendDeg : raw;
  if (typeof lim === 'number' && Number.isFinite(lim)) {
    return Array.from({ length: count }, () => clampDeg(lim));
  }
  if (Array.isArray(lim) && lim.length > 0) {
    return Array.from({ length: count }, (_, i) => {
      const v = lim[Math.min(i, lim.length - 1)];
      return typeof v === 'number' && Number.isFinite(v) ? clampDeg(v) : defaultDeg;
    });
  }
  return Array.from({ length: count }, () => defaultDeg);
}

/** Normalize one `reach:<name>` chain/effector declaration. */
export function normalizeReachChain(name, raw, fallbackNode = null) {
  const src = raw && typeof raw === 'object' ? raw : {};
  let nodes = Array.isArray(src.nodes)
    ? src.nodes.filter((n) => typeof n === 'string' && n.trim().length > 0).map((n) => n.trim()).slice(0, MAX_CHAIN_NODES)
    : [];
  if (!nodes.length && typeof fallbackNode === 'string' && fallbackNode.trim()) {
    nodes = [fallbackNode.trim()];
  }
  if (!nodes.length) return null;

  const rawFloating = src.floating === true;
  const stretch = normalizeStretch(src.stretch, rawFloating);
  const floating = rawFloating && stretch !== 1.0;
  const explicitMode = typeof src.mode === 'string' && REACH_MODES.includes(src.mode.toLowerCase())
    ? src.mode.toLowerCase()
    : null;
  const mode = explicitMode ?? (nodes.length === 1 && !floating && stretch !== 'free' ? 'aim' : 'ik');
  const rawMax = Number(src.maxExtendM);
  const maxExtendM = Number.isFinite(rawMax) && rawMax > 0
    ? Math.min(MAX_REACH_EXTEND_M, rawMax)
    : (stretch === 'free' || floating ? DEFAULT_FREE_EXTEND_M : null);

  return {
    name,
    nodes,
    mode,
    floating,
    stretch,
    ...(maxExtendM !== null ? { maxExtendM } : {}),
    weights: normalizeAimWeights(src.weights, nodes.length),
    limits: { maxBendDeg: normalizeBendLimits(src.limits, nodes.length) },
    contact: normalizeContactFrame(src.contact),
  };
}

/** Parse embedded `extras.eidoverse` tags, chains, and clips plus automatic VRM 1.0 tag adapter from glTF JSON.
 *  Returns `{ ok: true, tags, feet, chains, clips, availableClips, warnings, fromVrm, nodeNames, nodeIndexByName }`
 *  or `{ ok: false, error, warnings }` when a duplicate singular or repeatable tag violates cardinality rules. */
export function bodyTagsFromGltf(gltf) {
  const warnings = [];
  const nodes = Array.isArray(gltf?.nodes) ? gltf.nodes : [];
  const nodeNames = [];
  const nodeIndexByName = new Map();
  for (let i = 0; i < nodes.length; i++) {
    const nm = typeof nodes[i]?.name === 'string' && nodes[i].name.trim() ? nodes[i].name.trim() : `node_${i}`;
    nodeNames.push(nm);
    if (!nodeIndexByName.has(nm)) nodeIndexByName.set(nm, i);
  }
  const availableClips = Array.isArray(gltf?.animations)
    ? gltf.animations.map((a, i) => (typeof a?.name === 'string' && a.name.trim() ? a.name.trim() : `clip_${i}`))
    : [];
  const clipSet = new Set(availableClips);

  const embeddedSingular = Object.create(null); // tag -> { node, nodeIdx, source }
  const embeddedFeet = Object.create(null);     // name -> { node, nodeIdx, source }
  const embeddedChains = Object.create(null);   // name -> { chain, source }
  const embeddedClips = Object.create(null);    // slot -> clipName

  const sameNodeRef = (prev, nodeName, nodeIdx) => (
    Number.isInteger(prev.nodeIdx) && Number.isInteger(nodeIdx)
      ? prev.nodeIdx === nodeIdx
      : prev.node === nodeName
  );
  const attachIndices = (chain, tipIdx = null) => {
    const idxs = chain.nodes.map((nm, k) => (
      k === chain.nodes.length - 1 && Number.isInteger(tipIdx)
        ? tipIdx
        : (nodeIndexByName.get(nm) ?? null)
    ));
    return { ...chain, nodeIndices: idxs };
  };

  const registerSingular = (target, tag, nodeName, nodeIdx, source) => {
    if (Object.hasOwn(target, tag)) {
      if (sameNodeRef(target[tag], nodeName, nodeIdx)) return null;
      return `duplicate singular tag "${tag}" declared on both "${target[tag].node}" (${target[tag].source}) and "${nodeName}" (${source})`;
    }
    target[tag] = { node: nodeName, nodeIdx: Number.isInteger(nodeIdx) ? nodeIdx : (nodeIndexByName.get(nodeName) ?? null), source };
    return null;
  };
  const registerFoot = (target, name, nodeName, nodeIdx, source) => {
    if (Object.hasOwn(target, name)) {
      if (sameNodeRef(target[name], nodeName, nodeIdx)) return null;
      return `duplicate tag "foot:${name}" declared on both "${target[name].node}" (${target[name].source}) and "${nodeName}" (${source})`;
    }
    target[name] = { node: nodeName, nodeIdx: Number.isInteger(nodeIdx) ? nodeIdx : (nodeIndexByName.get(nodeName) ?? null), source };
    return null;
  };
  const registerChain = (target, name, chain, source) => {
    if (Object.hasOwn(target, name)) {
      const prev = target[name].chain;
      const sameNodes = prev.nodes.length === chain.nodes.length && prev.nodes.every((v, i) => (
        Number.isInteger(prev.nodeIndices?.[i]) && Number.isInteger(chain.nodeIndices?.[i])
          ? prev.nodeIndices[i] === chain.nodeIndices[i]
          : v === chain.nodes[i]
      ));
      if (sameNodes) return null;
      if (source === 'asset.body.chains' && (target[name].source.startsWith('node:') || target[name].source === 'asset.body.tags')
        && prev.nodes.length === 1 && chain.nodes[chain.nodes.length - 1] === prev.nodes[0]) {
        const mergedIndices = [...(chain.nodeIndices ?? [])];
        if (Number.isInteger(prev.nodeIndices?.[0])) mergedIndices[mergedIndices.length - 1] = prev.nodeIndices[0];
        target[name] = { chain: { ...chain, nodeIndices: mergedIndices }, source };
        return null;
      }
      return `duplicate tag "reach:${name}" declared on both "${prev.nodes[prev.nodes.length - 1]}" (${target[name].source}) and "${chain.nodes[chain.nodes.length - 1]}" (${source})`;
    }
    if (Object.keys(target).length >= MAX_CHAINS) {
      return `body exceeds maximum of ${MAX_CHAINS} reach chains (offending chain "${name}" from ${source})`;
    }
    target[name] = { chain, source };
    return null;
  };

  // 1) Per-node `node.extras.eidoverse.tags`
  for (let i = 0; i < nodes.length; i++) {
    const n = nodes[i];
    const nm = nodeNames[i];
    const ev = n?.extras?.eidoverse;
    if (!ev || typeof ev !== 'object') continue;
    const rawTags = Array.isArray(ev.tags) ? ev.tags : [];
    for (const raw of rawTags) {
      if (typeof raw !== 'string') continue;
      const t = raw.trim();
      if (!t) continue;
      if (SINGULAR_TAGS.includes(t)) {
        const err = registerSingular(embeddedSingular, t, nm, i, `node:${nm}#${i}`);
        if (err) return { ok: false, error: err, warnings };
      } else if (t.startsWith('reach:')) {
        const name = t.slice(6).trim();
        if (!TAG_NAME_RE.test(name) || !isSafeKey(name)) {
          return { ok: false, error: `invalid reach tag "${t}" on node "${nm}"`, warnings };
        }
        const ch = normalizeReachChain(name, ev.reach, nm);
        if (!ch) return { ok: false, error: `empty reach chain for "${t}" on node "${nm}"`, warnings };
        const err = registerChain(embeddedChains, name, attachIndices(ch, i), `node:${nm}#${i}`);
        if (err) return { ok: false, error: err, warnings };
      } else if (t.startsWith('foot:')) {
        const name = t.slice(5).trim();
        if (!TAG_NAME_RE.test(name) || !isSafeKey(name)) {
          return { ok: false, error: `invalid foot tag "${t}" on node "${nm}"`, warnings };
        }
        const err = registerFoot(embeddedFeet, name, nm, i, `node:${nm}#${i}`);
        if (err) return { ok: false, error: err, warnings };
      } else {
        warnings.push(`unrecognised tag "${t}" on node "${nm}"`);
      }
    }
  }

  // 2) Asset-level `asset.extras.eidoverse.body`
  const assetBody = gltf?.asset?.extras?.eidoverse?.body;
  if (assetBody && typeof assetBody === 'object') {
    if (assetBody.tags && typeof assetBody.tags === 'object') {
      for (const [tag, nodeRef] of Object.entries(assetBody.tags)) {
        if (typeof nodeRef !== 'string' || !nodeRef.trim()) continue;
        const nm = nodeRef.trim();
        const idx = nodeIndexByName.get(nm) ?? null;
        if (SINGULAR_TAGS.includes(tag)) {
          const err = registerSingular(embeddedSingular, tag, nm, idx, 'asset.body.tags');
          if (err) return { ok: false, error: err, warnings };
        } else if (tag.startsWith('foot:')) {
          const name = tag.slice(5).trim();
          if (!TAG_NAME_RE.test(name) || !isSafeKey(name)) return { ok: false, error: `invalid foot tag "${tag}" in asset.body.tags`, warnings };
          const err = registerFoot(embeddedFeet, name, nm, idx, 'asset.body.tags');
          if (err) return { ok: false, error: err, warnings };
        } else if (tag.startsWith('reach:')) {
          const name = tag.slice(6).trim();
          if (!TAG_NAME_RE.test(name) || !isSafeKey(name)) return { ok: false, error: `invalid reach tag "${tag}" in asset.body.tags`, warnings };
          const ch = normalizeReachChain(name, null, nm);
          const err = registerChain(embeddedChains, name, attachIndices(ch, idx), 'asset.body.tags');
          if (err) return { ok: false, error: err, warnings };
        } else {
          warnings.push(`unrecognised tag "${tag}" on node "${nm}"`);
        }
      }
    }
    if (assetBody.chains && typeof assetBody.chains === 'object') {
      for (const [name, raw] of Object.entries(assetBody.chains)) {
        if (!TAG_NAME_RE.test(name) || !isSafeKey(name)) {
          return { ok: false, error: `invalid reach chain name "${name}" in asset.body.chains`, warnings };
        }
        const ch = normalizeReachChain(name, raw);
        if (!ch) return { ok: false, error: `reach chain "${name}" in asset.body.chains has no nodes`, warnings };
        const err = registerChain(embeddedChains, name, attachIndices(ch), 'asset.body.chains');
        if (err) return { ok: false, error: err, warnings };
      }
    }
    if (assetBody.clips && typeof assetBody.clips === 'object') {
      for (const [slot, clipName] of Object.entries(assetBody.clips)) {
        if (!CLIP_SLOT_RE.test(slot) || !isSafeKey(slot) || typeof clipName !== 'string' || !clipName.trim()) continue;
        if (Object.keys(embeddedClips).length >= MAX_CLIPS && !Object.hasOwn(embeddedClips, slot)) {
          return { ok: false, error: `body exceeds maximum of ${MAX_CLIPS} clip slots (offending slot "${slot}")`, warnings };
        }
        const trimmed = clipName.trim();
        embeddedClips[slot] = trimmed;
        if (!clipSet.has(trimmed)) {
          warnings.push(`clip slot "${slot}" references missing glTF animation "${trimmed}" (available: ${availableClips.join(', ') || 'none'})`);
        }
      }
    }
  }

  const tags = Object.create(null);
  const tagIndices = Object.create(null);
  const feet = Object.create(null);
  const footIndices = Object.create(null);
  const chains = Object.create(null);
  const clips = Object.create(null);
  for (const [k, v] of Object.entries(embeddedSingular)) {
    tags[k] = v.node;
    if (Number.isInteger(v.nodeIdx)) tagIndices[k] = v.nodeIdx;
  }
  for (const [k, v] of Object.entries(embeddedFeet)) {
    feet[k] = v.node;
    if (Number.isInteger(v.nodeIdx)) footIndices[k] = v.nodeIdx;
  }
  for (const [k, v] of Object.entries(embeddedChains)) chains[k] = v.chain;
  for (const [k, v] of Object.entries(embeddedClips)) clips[k] = v;

  // 3) Automatic VRM 1.0 tag adapter (§3.4 — explicit embedded tags take precedence; scene root -> root, NEVER hips)
  const hb = humanBones(gltf);
  const fromVrm = Boolean(hb && Object.keys(hb).length > 0);
  const sceneIdx = Number.isInteger(gltf?.scene) ? gltf.scene : 0;
  const rootNodes = Array.isArray(gltf?.scenes?.[sceneIdx]?.nodes) ? gltf.scenes[sceneIdx].nodes : [];
  const sceneRootIdx = Number.isInteger(rootNodes[0]) && rootNodes[0] < nodeNames.length ? rootNodes[0] : null;
  const sceneRootName = sceneRootIdx !== null ? nodeNames[sceneRootIdx] : null;

  if (fromVrm) {
    const nodeIdxOf = (boneKey) => {
      const idx = hb[boneKey];
      return Number.isInteger(idx) && idx >= 0 && idx < nodeNames.length ? idx : null;
    };
    const setVrmTag = (tag, idx) => {
      if (!tags[tag] && idx !== null) { tags[tag] = nodeNames[idx]; tagIndices[tag] = idx; }
    };
    setVrmTag('root', sceneRootIdx);
    const hipsIdx = nodeIdxOf('hips');
    setVrmTag('pelvis', hipsIdx);
    setVrmTag('seat', hipsIdx);
    const headIdx = nodeIdxOf('head');
    setVrmTag('head', headIdx);
    setVrmTag('gaze', headIdx);

    const addVrmChain = (chainName, boneKeys) => {
      if (Object.hasOwn(chains, chainName)) return;
      const chainIdxs = boneKeys.map(nodeIdxOf).filter((x) => x !== null);
      if (chainIdxs.length === boneKeys.length) {
        const ch = normalizeReachChain(chainName, { nodes: chainIdxs.map((idx) => nodeNames[idx]), mode: 'ik', stretch: 1.0 });
        chains[chainName] = { ...ch, nodeIndices: chainIdxs };
      }
    };
    addVrmChain('leftHand', ['leftUpperArm', 'leftLowerArm', 'leftHand']);
    addVrmChain('rightHand', ['rightUpperArm', 'rightLowerArm', 'rightHand']);
    addVrmChain('leftFoot', ['leftUpperLeg', 'leftLowerLeg', 'leftFoot']);
    addVrmChain('rightFoot', ['rightUpperLeg', 'rightLowerLeg', 'rightFoot']);
    const lfIdx = nodeIdxOf('leftFoot'), rfIdx = nodeIdxOf('rightFoot');
    if (lfIdx !== null && !Object.hasOwn(feet, 'left')) { feet.left = nodeNames[lfIdx]; footIndices.left = lfIdx; }
    if (rfIdx !== null && !Object.hasOwn(feet, 'right')) { feet.right = nodeNames[rfIdx]; footIndices.right = rfIdx; }
  }

  if (!tags.root && sceneRootIdx !== null) { tags.root = sceneRootName; tagIndices.root = sceneRootIdx; }
  if (!tags.gaze && tags.head) { tags.gaze = tags.head; if (tagIndices.head != null) tagIndices.gaze = tagIndices.head; }
  if (!tags.seat && tags.pelvis) { tags.seat = tags.pelvis; if (tagIndices.pelvis != null) tagIndices.seat = tagIndices.pelvis; }

  const hasExplicitTags = Object.keys(embeddedSingular).length > 0
    || Object.keys(embeddedFeet).length > 0
    || Object.keys(embeddedChains).length > 0
    || Object.keys(embeddedClips).length > 0;

  return {
    ok: true,
    tags,
    tagIndices,
    feet,
    footIndices,
    chains,
    clips,
    availableClips,
    warnings,
    fromVrm,
    hasExplicitTags,
    nodeNames,
    nodeIndexByName,
  };
}

/** Resolve a body's advertised reach effector/chain names (for refusals and tool discovery). */
export function advertisedReachNames(bodyTags) {
  if (!bodyTags?.chains || typeof bodyTags.chains !== 'object') return [];
  return Object.keys(bodyTags.chains);
}

/** Estimated standing height in metres from mesh bounds for explicitly tagged non-humanoid bodies (`!fromVrm && hasExplicitTags`), or null. */
export function taggedBodyMeshHeight(bodyTags, meshBox) {
  if (!bodyTags?.ok || !bodyTags.hasExplicitTags || bodyTags.fromVrm || !meshBox) return null;
  const span = meshBox.max[1] - Math.min(0, meshBox.min[1]);
  return Number.isFinite(span) && span > 0.05 && span <= 10 ? Math.round(span * 100) / 100 : null;
}
