// bodytags — Non-Humanoid Resident-Body Tag Contract (#14, docs/design/NON-HUMANOID-BODY-CONTRACT.md).
//
// Pure, engine-neutral parser shared by browser (`client/lib/assets.js`, `avatar.js`), server (`upload.ts`,
// `vrmheight.ts`), and headless MCPL (`rigbones.ts`, `physics.ts`, `body-state.ts`).
//
// Core principles:
//  1. No privileged body categories (`isHumanoid`, `quadruped`, `avian`, etc.) — only tags.
//  2. VRM 1.0 `VRMC_vrm.humanoid.humanBones` is simply one automatic tag provider populating the same BodyTagMap.
//  3. Singular tags (`root`, `head`, `gaze`, `seat`, `pelvis`, `nameplate`) refuse duplicates naming both nodes.
//  4. Repeatable tags (`reach:<name>`, `foot:<name>`) compose freely on the same node, refuse duplicate `<name>`s.
//  5. Near-miss typos on reserved core tags emit loud upload warnings naming the node and closest reserved tag.
//  6. Digest-bound sidecars verify exact SHA-256 and refuse loudly on any conflict with embedded tags, chains, or clips.

import { humanBones } from './rig.js';
import { gltfMeshBox } from './contact.js';

export const SINGULAR_TAGS = Object.freeze(['root', 'head', 'gaze', 'seat', 'pelvis', 'nameplate']);
export const REPEATABLE_PREFIXES = Object.freeze(['reach', 'foot']);
export const REACH_MODES = Object.freeze(['ik', 'aim']);
export const MAX_REACH_EXTEND_M = 3.0;
export const DEFAULT_FREE_EXTEND_M = 2.0;
export const MAX_STRETCH_FACTOR = 4.0;
export const DEFAULT_AIM_BEND_DEG = 75;
export const MAX_CHAIN_NODES = 32;
export const MAX_CHAINS = 16;
export const MAX_CLIPS = 64;

export const TAG_NAME_RE = /^[a-zA-Z][a-zA-Z0-9_]{0,47}$/;
export const CLIP_SLOT_RE = /^[a-zA-Z][a-zA-Z0-9_-]{0,47}$/;
const SHA256_RE = /^[0-9a-f]{64}$/;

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

function levenshtein(a, b) {
  if (a === b) return 0;
  const m = a.length, n = b.length;
  if (!m) return n;
  if (!n) return m;
  let prev = Array.from({ length: n + 1 }, (_, i) => i);
  for (let i = 1; i <= m; i++) {
    const cur = [i];
    for (let j = 1; j <= n; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + cost);
    }
    prev = cur;
  }
  return prev[n];
}

/** Detect near-miss typos (edit distance 1–2) against reserved core tags/prefixes so typos never silently vanish. */
export function reservedTagTypoHint(rawTag) {
  if (typeof rawTag !== 'string') return null;
  const s = rawTag.trim();
  if (!s) return null;
  const colon = s.indexOf(':');
  if (colon > 0) {
    const prefix = s.slice(0, colon);
    if (REPEATABLE_PREFIXES.includes(prefix)) return null;
    let best = null, bestD = 3;
    for (const p of REPEATABLE_PREFIXES) {
      const d = levenshtein(prefix.toLowerCase(), p);
      if (d > 0 && d <= 2 && d < bestD) { best = `${p}:${s.slice(colon + 1)}`; bestD = d; }
    }
    if (best) return best;
    return null;
  }
  if (SINGULAR_TAGS.includes(s)) return null;
  // Exact-case mismatch on a singular tag (e.g. "Head" instead of "head")
  const lower = s.toLowerCase();
  if (SINGULAR_TAGS.includes(lower)) return lower;
  let best = null, bestD = 3;
  for (const t of SINGULAR_TAGS) {
    const d = levenshtein(lower, t);
    // Avoid false positives on very short unrelated words (require length >= 3)
    const maxD = t.length <= 4 ? 1 : 2;
    if (d > 0 && d <= maxD && d < bestD) { best = t; bestD = d; }
  }
  // Also catch missing colon like "reach_l" or "foot_l"
  if (!best) {
    for (const p of REPEATABLE_PREFIXES) {
      if (lower.startsWith(`${p}_`) || lower.startsWith(`${p}-`)) return `${p}:${s.slice(p.length + 1)}`;
    }
  }
  return best;
}

/** Normalize authored contact frame `{ normal, forward, standoffM }` for a `reach:*` effector. */
export function normalizeContactFrame(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const normal = normVec3(src.normal, [0, 1, 0]);
  const forward = normVec3(src.forward, [0, 0, 1]);
  const rawS = Number(src.standoffM);
  const standoffM = Number.isFinite(rawS) && rawS >= 0 ? Math.min(0.3, rawS) : 0;
  return { normal, forward, standoffM };
}

/** Normalize creator-declared `stretch`: default `1.0` (no stretch), numeric `(1.0..4.0]`, or `"free"`. */
export function normalizeStretch(raw, floating = false) {
  if (raw === 'free') return 'free';
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    if (raw <= 1.0) return 1.0;
    return Math.min(MAX_STRETCH_FACTOR, Math.round(raw * 1000) / 1000);
  }
  return floating ? 'free' : 1.0;
}

/** Normalize per-joint weights for an FK aim chain (positive, normalized to sum 1.0, weighted toward tip by default). */
export function normalizeAimWeights(raw, count) {
  if (count <= 0) return [];
  if (Array.isArray(raw) && raw.length === count && raw.every((w) => typeof w === 'number' && Number.isFinite(w) && w >= 0)) {
    const sum = raw.reduce((a, b) => a + b, 0);
    if (sum > 1e-9) return raw.map((w) => w / sum);
  }
  // Default linear ramp favoring the tip (neck base a little, head/tip the most)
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
  // Attached 1-node effectors default to 'aim' (rotate in place, never detach); floating/multi-node chains default to 'ik'.
  const mode = explicitMode ?? (nodes.length === 1 && !floating && stretch !== 'free' ? 'aim' : 'ik');
  const rawMax = Number(src.maxExtendM);
  const maxExtendM = Number.isFinite(rawMax) && rawMax > 0
    ? Math.min(MAX_REACH_EXTEND_M, rawMax)
    : (stretch === 'free' || floating ? DEFAULT_FREE_EXTEND_M : null);
  const restLengths = Array.isArray(src.restLengths) && src.restLengths.length === Math.max(0, nodes.length - 1)
    && src.restLengths.every((l) => typeof l === 'number' && Number.isFinite(l) && l > 0)
    ? [...src.restLengths]
    : null;

  return {
    name,
    nodes,
    mode,
    floating,
    stretch,
    ...(maxExtendM !== null ? { maxExtendM } : {}),
    ...(restLengths ? { restLengths } : {}),
    weights: normalizeAimWeights(src.weights, nodes.length),
    limits: { maxBendDeg: normalizeBendLimits(src.limits, nodes.length) },
    contact: normalizeContactFrame(src.contact),
  };
}

/** Parse embedded `extras.eidoverse` tags, chains, and clips plus automatic VRM 1.0 tag adapter from glTF JSON.
 *  Returns `{ ok: true, tags, feet, chains, clips, availableClips, unknownTags, warnings, fromVrm, embedded, nodeNames }`
 *  or `{ ok: false, error, warnings }` when a duplicate singular or repeatable tag violates cardinality rules. */
export function bodyTagsFromGltf(gltf, { sidecar = null, glbSha256 = null } = {}) {
  const warnings = [];
  const unknownTags = Object.create(null);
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

  // Embedded declarations (canonical)
  const embeddedSingular = Object.create(null); // tag -> { node, source }
  const embeddedFeet = Object.create(null);     // name -> { node, source }
  const embeddedChains = Object.create(null);   // name -> { chain, source }
  const embeddedClips = Object.create(null);    // slot -> clipName

  const registerSingular = (target, tag, nodeName, source) => {
    if (Object.hasOwn(target, tag)) {
      if (target[tag].node === nodeName) return null; // idempotent same-node declaration
      return `duplicate singular tag "${tag}" declared on both "${target[tag].node}" (${target[tag].source}) and "${nodeName}" (${source})`;
    }
    target[tag] = { node: nodeName, source };
    return null;
  };
  const registerFoot = (target, name, nodeName, source) => {
    if (Object.hasOwn(target, name)) {
      if (target[name].node === nodeName) return null;
      return `duplicate tag "foot:${name}" declared on both "${target[name].node}" (${target[name].source}) and "${nodeName}" (${source})`;
    }
    target[name] = { node: nodeName, source };
    return null;
  };
  const registerChain = (target, name, chain, source) => {
    if (Object.hasOwn(target, name)) {
      const prev = target[name].chain;
      const sameNodes = prev.nodes.length === chain.nodes.length && prev.nodes.every((v, i) => v === chain.nodes[i]);
      if (sameNodes) return null;
      // Allow asset.extras.eidoverse.body.chains to enrich a 1-node reach:<name> from node:* or asset.body.tags when that node is the chain's tip
      if (source === 'asset.body.chains' && (target[name].source.startsWith('node:') || target[name].source === 'asset.body.tags')
        && prev.nodes.length === 1 && chain.nodes[chain.nodes.length - 1] === prev.nodes[0]) {
        target[name] = { chain, source };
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
        const err = registerSingular(embeddedSingular, t, nm, `node:${nm}`);
        if (err) return { ok: false, error: err, warnings };
      } else if (t.startsWith('reach:')) {
        const name = t.slice(6).trim();
        if (!TAG_NAME_RE.test(name) || !isSafeKey(name)) {
          return { ok: false, error: `invalid reach tag "${t}" on node "${nm}"`, warnings };
        }
        const ch = normalizeReachChain(name, ev.reach, nm);
        if (!ch) return { ok: false, error: `empty reach chain for "${t}" on node "${nm}"`, warnings };
        const err = registerChain(embeddedChains, name, ch, `node:${nm}`);
        if (err) return { ok: false, error: err, warnings };
      } else if (t.startsWith('foot:')) {
        const name = t.slice(5).trim();
        if (!TAG_NAME_RE.test(name) || !isSafeKey(name)) {
          return { ok: false, error: `invalid foot tag "${t}" on node "${nm}"`, warnings };
        }
        const err = registerFoot(embeddedFeet, name, nm, `node:${nm}`);
        if (err) return { ok: false, error: err, warnings };
      } else {
        const hint = reservedTagTypoHint(t);
        if (hint) {
          warnings.push(`possible reserved-tag typo "${t}" on node "${nm}" (did you mean "${hint}"?)`);
        }
        if (isSafeKey(t)) {
          unknownTags[t] ??= [];
          if (!unknownTags[t].includes(nm)) unknownTags[t].push(nm);
        }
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
        if (SINGULAR_TAGS.includes(tag)) {
          const err = registerSingular(embeddedSingular, tag, nm, 'asset.body.tags');
          if (err) return { ok: false, error: err, warnings };
        } else if (tag.startsWith('foot:')) {
          const name = tag.slice(5).trim();
          if (!TAG_NAME_RE.test(name) || !isSafeKey(name)) return { ok: false, error: `invalid foot tag "${tag}" in asset.body.tags`, warnings };
          const err = registerFoot(embeddedFeet, name, nm, 'asset.body.tags');
          if (err) return { ok: false, error: err, warnings };
        } else if (tag.startsWith('reach:')) {
          const name = tag.slice(6).trim();
          if (!TAG_NAME_RE.test(name) || !isSafeKey(name)) return { ok: false, error: `invalid reach tag "${tag}" in asset.body.tags`, warnings };
          const ch = normalizeReachChain(name, null, nm);
          const err = registerChain(embeddedChains, name, ch, 'asset.body.tags');
          if (err) return { ok: false, error: err, warnings };
        } else {
          const hint = reservedTagTypoHint(tag);
          if (hint) warnings.push(`possible reserved-tag typo "${tag}" in asset.body.tags (did you mean "${hint}"?)`);
          if (isSafeKey(tag)) {
            unknownTags[tag] ??= [];
            if (!unknownTags[tag].includes(nm)) unknownTags[tag].push(nm);
          }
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
        const err = registerChain(embeddedChains, name, ch, 'asset.body.chains');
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

  // 3) Optional digest-bound sidecar merge (§3.5 — strict SHA-256 verification + conflict refusal across tags/chains/clips)
  const mergedSingular = Object.create(null);
  const mergedFeet = Object.create(null);
  const mergedChains = Object.create(null);
  const mergedClips = Object.create(null);
  for (const [k, v] of Object.entries(embeddedSingular)) mergedSingular[k] = v.node;
  for (const [k, v] of Object.entries(embeddedFeet)) mergedFeet[k] = v.node;
  for (const [k, v] of Object.entries(embeddedChains)) mergedChains[k] = v.chain;
  for (const [k, v] of Object.entries(embeddedClips)) mergedClips[k] = v;

  if (sidecar != null) {
    if (typeof sidecar !== 'object' || Array.isArray(sidecar)) {
      return { ok: false, error: 'sidecar must be a JSON object', warnings };
    }
    const scSha = typeof sidecar.sha256 === 'string' ? sidecar.sha256.trim().toLowerCase() : '';
    const actualSha = typeof glbSha256 === 'string' ? glbSha256.trim().toLowerCase() : '';
    if (!SHA256_RE.test(scSha)) {
      return { ok: false, error: 'sidecar is missing a valid lowercase 64-hex sha256 digest', warnings };
    }
    if (!SHA256_RE.test(actualSha) || scSha !== actualSha) {
      return { ok: false, error: `sidecar sha256 mismatch (sidecar=${scSha}, asset=${actualSha || 'missing'})`, warnings };
    }
    const scBody = sidecar.body ?? sidecar.extras?.eidoverse?.body ?? sidecar;
    if (scBody?.tags && typeof scBody.tags === 'object') {
      for (const [tag, nodeRef] of Object.entries(scBody.tags)) {
        if (typeof nodeRef !== 'string' || !nodeRef.trim()) continue;
        const nm = nodeRef.trim();
        if (SINGULAR_TAGS.includes(tag)) {
          if (Object.hasOwn(mergedSingular, tag) && mergedSingular[tag] !== nm) {
            return { ok: false, error: `sidecar conflict on tag "${tag}": embedded declares "${mergedSingular[tag]}" while sidecar declares "${nm}"`, warnings };
          }
          mergedSingular[tag] = nm;
        } else if (tag.startsWith('foot:')) {
          const name = tag.slice(5).trim();
          if (!TAG_NAME_RE.test(name) || !isSafeKey(name)) return { ok: false, error: `invalid sidecar foot tag "${tag}"`, warnings };
          if (Object.hasOwn(mergedFeet, name) && mergedFeet[name] !== nm) {
            return { ok: false, error: `sidecar conflict on tag "foot:${name}": embedded declares "${mergedFeet[name]}" while sidecar declares "${nm}"`, warnings };
          }
          mergedFeet[name] = nm;
        } else if (tag.startsWith('reach:')) {
          const name = tag.slice(6).trim();
          if (!TAG_NAME_RE.test(name) || !isSafeKey(name)) return { ok: false, error: `invalid sidecar reach tag "${tag}"`, warnings };
          const ch = normalizeReachChain(name, null, nm);
          if (Object.hasOwn(mergedChains, name)) {
            const prev = mergedChains[name];
            const prevTip = prev.nodes[prev.nodes.length - 1];
            if (prevTip !== nm) {
              return { ok: false, error: `sidecar conflict on tag "reach:${name}": embedded tip is "${prevTip}" while sidecar declares "${nm}"`, warnings };
            }
          } else {
            if (Object.keys(mergedChains).length >= MAX_CHAINS) {
              return { ok: false, error: `sidecar exceeds maximum of ${MAX_CHAINS} reach chains (offending tag "reach:${name}")`, warnings };
            }
            mergedChains[name] = ch;
          }
        } else {
          const hint = reservedTagTypoHint(tag);
          if (hint) warnings.push(`possible reserved-tag typo "${tag}" in sidecar (did you mean "${hint}"?)`);
        }
      }
    }
    if (scBody?.chains && typeof scBody.chains === 'object') {
      for (const [name, raw] of Object.entries(scBody.chains)) {
        if (!TAG_NAME_RE.test(name) || !isSafeKey(name)) return { ok: false, error: `invalid sidecar chain "${name}"`, warnings };
        const ch = normalizeReachChain(name, raw);
        if (!ch) return { ok: false, error: `sidecar chain "${name}" has no nodes`, warnings };
        if (Object.hasOwn(mergedChains, name)) {
          if (JSON.stringify(mergedChains[name]) !== JSON.stringify(ch)) {
            return { ok: false, error: `sidecar conflict on chain "${name}": embedded and sidecar declarations differ`, warnings };
          }
        } else {
          if (Object.keys(mergedChains).length >= MAX_CHAINS) {
            return { ok: false, error: `sidecar exceeds maximum of ${MAX_CHAINS} reach chains (offending chain "${name}")`, warnings };
          }
          mergedChains[name] = ch;
        }
      }
    }
    if (scBody?.clips && typeof scBody.clips === 'object') {
      for (const [slot, clipName] of Object.entries(scBody.clips)) {
        if (!CLIP_SLOT_RE.test(slot) || !isSafeKey(slot) || typeof clipName !== 'string' || !clipName.trim()) continue;
        const trimmed = clipName.trim();
        if (Object.hasOwn(mergedClips, slot) && mergedClips[slot] !== trimmed) {
          return { ok: false, error: `sidecar conflict on clip slot "${slot}": embedded declares "${mergedClips[slot]}" while sidecar declares "${trimmed}"`, warnings };
        }
        if (!Object.hasOwn(mergedClips, slot) && Object.keys(mergedClips).length >= MAX_CLIPS) {
          return { ok: false, error: `sidecar exceeds maximum of ${MAX_CLIPS} clip slots (offending slot "${slot}")`, warnings };
        }
        mergedClips[slot] = trimmed;
        if (!clipSet.has(trimmed)) {
          warnings.push(`sidecar clip slot "${slot}" references missing glTF animation "${trimmed}" (available: ${availableClips.join(', ') || 'none'})`);
        }
      }
    }
  }

  // 4) Automatic VRM 1.0 tag adapter (§3.4 — explicit embedded/sidecar tags take precedence; scene root -> root, NEVER hips)
  const hb = humanBones(gltf);
  const fromVrm = Boolean(hb && Object.keys(hb).length > 0);
  if (fromVrm) {
    const nodeNameOf = (boneKey) => {
      const idx = hb[boneKey];
      return Number.isInteger(idx) && idx >= 0 && idx < nodeNames.length ? nodeNames[idx] : null;
    };
    const sceneIdx = Number.isInteger(gltf?.scene) ? gltf.scene : 0;
    const rootNodes = Array.isArray(gltf?.scenes?.[sceneIdx]?.nodes) ? gltf.scenes[sceneIdx].nodes : [];
    const sceneRootName = Number.isInteger(rootNodes[0]) && rootNodes[0] < nodeNames.length ? nodeNames[rootNodes[0]] : null;
    if (!mergedSingular.root && sceneRootName) mergedSingular.root = sceneRootName;
    const hipsName = nodeNameOf('hips');
    if (!mergedSingular.pelvis && hipsName) mergedSingular.pelvis = hipsName;
    if (!mergedSingular.seat && hipsName) mergedSingular.seat = hipsName;
    const headName = nodeNameOf('head');
    if (!mergedSingular.head && headName) mergedSingular.head = headName;
    if (!mergedSingular.gaze && headName) mergedSingular.gaze = headName;

    const addVrmChain = (chainName, boneKeys) => {
      if (Object.hasOwn(mergedChains, chainName)) return;
      const chainNodes = boneKeys.map(nodeNameOf).filter(Boolean);
      if (chainNodes.length === boneKeys.length) {
        mergedChains[chainName] = normalizeReachChain(chainName, { nodes: chainNodes, mode: 'ik', stretch: 1.0 });
      }
    };
    addVrmChain('leftHand', ['leftUpperArm', 'leftLowerArm', 'leftHand']);
    addVrmChain('rightHand', ['rightUpperArm', 'rightLowerArm', 'rightHand']);
    addVrmChain('leftFoot', ['leftUpperLeg', 'leftLowerLeg', 'leftFoot']);
    addVrmChain('rightFoot', ['rightUpperLeg', 'rightLowerLeg', 'rightFoot']);
    const lf = nodeNameOf('leftFoot'), rf = nodeNameOf('rightFoot');
    if (lf && !Object.hasOwn(mergedFeet, 'left')) mergedFeet.left = lf;
    if (rf && !Object.hasOwn(mergedFeet, 'right')) mergedFeet.right = rf;
  }

  // Fallback root to first scene root if still absent
  if (!mergedSingular.root) {
    const sceneIdx = Number.isInteger(gltf?.scene) ? gltf.scene : 0;
    const rootNodes = Array.isArray(gltf?.scenes?.[sceneIdx]?.nodes) ? gltf.scenes[sceneIdx].nodes : [];
    if (Number.isInteger(rootNodes[0]) && rootNodes[0] < nodeNames.length) {
      mergedSingular.root = nodeNames[rootNodes[0]];
    }
  }
  // Default gaze to head if head is present and gaze is absent
  if (!mergedSingular.gaze && mergedSingular.head) mergedSingular.gaze = mergedSingular.head;
  // Default seat to pelvis if pelvis is present and seat is absent
  if (!mergedSingular.seat && mergedSingular.pelvis) mergedSingular.seat = mergedSingular.pelvis;

  return {
    ok: true,
    tags: mergedSingular,
    feet: mergedFeet,
    chains: mergedChains,
    clips: mergedClips,
    availableClips,
    unknownTags,
    warnings,
    fromVrm,
    nodeNames,
    nodeIndexByName,
  };
}

/** Resolve a body's advertised reach effector/chain names (for refusals and tool discovery). */
export function advertisedReachNames(bodyTags) {
  if (!bodyTags?.chains || typeof bodyTags.chains !== 'object') return [];
  return Object.keys(bodyTags.chains);
}

/**
 * Validate a `bodydrag` target node/tag against a body's advertised `BodyTagMap` (§4).
 * - Omitted or `"root"` resolves cleanly to `'root'`.
 * - Any explicitly named unknown target MUST refuse (`ok: false`, listing advertised targets) — never silently drag `root` on a typo.
 */
export function validateDragTarget(bodyTags, targetName, { humanoidJoints = null } = {}) {
  if (targetName == null || targetName === '' || targetName === 'root') {
    return { ok: true, target: 'root', node: bodyTags?.tags?.root ?? 'root' };
  }
  if (typeof targetName !== 'string') {
    return { ok: false, error: 'bodydrag target must be a string tag or node name', available: ['root'] };
  }
  const want = targetName.trim();
  const available = new Set(['root']);
  if (bodyTags?.ok) {
    for (const [tag, nm] of Object.entries(bodyTags.tags ?? {})) {
      available.add(tag);
      if (typeof nm === 'string' && nm) available.add(nm);
    }
    for (const [name, ch] of Object.entries(bodyTags.chains ?? {})) {
      available.add(name);
      available.add(`reach:${name}`);
      for (const nm of ch.nodes ?? []) available.add(nm);
    }
    for (const [name, nm] of Object.entries(bodyTags.feet ?? {})) {
      available.add(`foot:${name}`);
      if (typeof nm === 'string' && nm) available.add(nm);
    }
  }
  if (Array.isArray(humanoidJoints)) {
    for (const j of humanoidJoints) available.add(j);
  }
  if (available.has(want)) {
    const bareReach = want.startsWith('reach:') ? want.slice(6) : want;
    const node = bodyTags?.tags?.[want]
      ?? bodyTags?.chains?.[bareReach]?.nodes?.at(-1)
      ?? (want.startsWith('foot:') ? bodyTags?.feet?.[want.slice(5)] : null)
      ?? want;
    return { ok: true, target: want, node };
  }
  const list = [...available];
  return {
    ok: false,
    error: `unknown bodydrag target "${want}" (advertised targets: ${list.slice(0, 16).join(', ')})`,
    available: list,
  };
}

/** Compute rest-pose mesh bounds `{ min, max }` of a glTF asset via the shared `gltfMeshBox` walker. */
export function gltfMeshBounds(gltf) {
  return gltfMeshBox(gltf);
}
