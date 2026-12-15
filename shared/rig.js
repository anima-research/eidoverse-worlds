/** A VRM's JSON chunk is well under a megabyte for any real body; a header claiming more is refused unparsed. */
export const GLB_MAX_JSON = 16 * 1024 * 1024;
/** The JSON chunk of a .glb / .vrm. */
export function glbJson(buf) {
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  if (dv.getUint32(0, true) !== 0x46546c67) throw new Error('not a GLB');
  let off = 12;
  while (off < dv.byteLength) {
    const len = dv.getUint32(off, true), type = dv.getUint32(off + 4, true);
    if (type === 0x4e4f534a) {
      return JSON.parse(new TextDecoder().decode(buf.subarray(off + 8, off + 8 + len)));
    }
    off += 8 + len + ((4 - (len % 4)) % 4);
  }
  throw new Error('no JSON chunk');
}

/** VRM0 normalized bones have a half-turn about Y relative to the root,
 * matching the browser's conversion from -Z-facing VRM0 to +Z-facing VRM1. */
export function isVrm0(g) {
  return !g.extensions?.VRMC_vrm && !!g.extensions?.VRM;
}

/** The humanoid map as bone name -> node index; an entry with no integer node (null, malformed) is skipped. */
export function humanBones(g) {
  const v1 = g.extensions?.VRMC_vrm?.humanoid?.humanBones;
  if (v1) return Object.fromEntries(Object.entries(v1).filter(([, v]) => Number.isInteger(v?.node)).map(([b, v]) => [b, v.node]));
  const v0 = g.extensions?.VRM?.humanoid?.humanBones;
  if (v0) {
    // Match three-vrm's VRM0 -> normalized VRM1 humanoid vocabulary. Keeping
    // the old thumb names shifts every thumb rotation onto the wrong joint.
    const rename = { leftThumbProximal: 'leftThumbMetacarpal', leftThumbIntermediate: 'leftThumbProximal',
      rightThumbProximal: 'rightThumbMetacarpal', rightThumbIntermediate: 'rightThumbProximal' };
    return Object.fromEntries((Array.isArray(v0) ? v0 : []).filter((h) => typeof h?.bone === 'string' && Number.isInteger(h.node))
      .map((h) => [rename[h.bone] ?? h.bone, h.node]));
  }
  return null;
}

export const PARENT = {
  hips: null, spine: 'hips', chest: 'spine', neck: 'chest', head: 'neck',
  leftUpperArm: 'chest', leftLowerArm: 'leftUpperArm', leftHand: 'leftLowerArm',
  rightUpperArm: 'chest', rightLowerArm: 'rightUpperArm', rightHand: 'rightLowerArm',
  leftUpperLeg: 'hips', leftLowerLeg: 'leftUpperLeg', leftFoot: 'leftLowerLeg',
  rightUpperLeg: 'hips', rightLowerLeg: 'rightUpperLeg', rightFoot: 'rightLowerLeg',
};

/** The helpers that need vector maths, bound to the host's THREE (so this file imports none). */
export function rigMath(THREE) {
  /** World rest position of any node, by walking the TRS tree. */
  function worldPositions(g) {
    const world = worldMatrices(g);
    return (i) => new THREE.Vector3().setFromMatrixPosition(world(i));
  }

  /** World rest rotation of any node (the axes its own scale acts in; rarely aligned with the model's on a skinned rig). */
  function worldRotations(g) {
    const world = worldMatrices(g);
    return (i) => {
      const q = new THREE.Quaternion();
      world(i).decompose(new THREE.Vector3(), q, new THREE.Vector3());
      return q;
    };
  }

  function worldMatrices(g) {
    const parent = new Map();
    g.nodes.forEach((n, i) => (n.children ?? []).forEach((c) => parent.set(c, i)));
    const memo = new Map();
    const localMatrix = (n) => (n.matrix
      ? new THREE.Matrix4().fromArray(n.matrix)
      : new THREE.Matrix4().compose(
        new THREE.Vector3(...(n.translation ?? [0, 0, 0])),
        new THREE.Quaternion(...(n.rotation ?? [0, 0, 0, 1])),
        new THREE.Vector3(...(n.scale ?? [1, 1, 1])),
      ));
    const world = (i) => {
      if (memo.has(i)) return memo.get(i);
      const m = localMatrix(g.nodes[i]);
      const p = parent.get(i);
      const out = p === undefined ? m : world(p).clone().multiply(m);
      memo.set(i, out);
      return out;
    };
    return world;
  }

  /** Build private normalized bone nodes from world rest positions. */
  function makeAvatar(P, { realParent = null, vrm0 = false } = {}) {
    const root = new THREE.Object3D();
    // three-vrm's half-turn for VRM0, as a pivot the bones hang from, so bones read against the root as in the browser
    const pivot = new THREE.Object3D();
    if (vrm0) pivot.rotation.y = Math.PI;
    root.add(pivot);
    const nodes = {};
    const par = realParent ?? PARENT;
    const order = Object.keys(realParent ? P : PARENT).filter((j) => P[j]);
    const depth = (j) => { let d = 0, k = j; while (par[k]) { k = par[k]; if (++d > 40) break; } return d; };
    order.sort((a, b) => depth(a) - depth(b));
    for (const j of order) {
      const n = new THREE.Object3D();
      n.name = j;
      const p = par[j];
      const base = p && P[p] ? P[p] : new THREE.Vector3(0, 0, 0);
      n.position.copy(P[j]).sub(base);
      ((p && nodes[p]) ? nodes[p] : pivot).add(n);
      nodes[j] = n;
    }
    root.updateMatrixWorld(true);

    const av = {
      root, pivot, nodes, poses: 0, limp: false,
      vrm: { meta: { metaVersion: vrm0 ? "0" : "1" }, humanoid: {
        normalizedRestPose: Object.fromEntries(Object.entries(nodes).map(([k, n]) => [k, { position: n.position.toArray(), rotation: [0, 0, 0, 1] } ])),
        humanBones: Object.fromEntries(Object.keys(nodes).map((k) => [k, {}])),
        getNormalizedBoneNode: (j) => nodes[j] ?? null,
      } },
      setPose() { this.poses++; },
      clearPose() {},
      setLimp(on) { this.limp = !!on; },
      restBonePositions() {
        const saved = Object.values(nodes).map((n) => [n, n.quaternion.clone()]);
        for (const [n] of saved) n.quaternion.identity();
        root.updateMatrixWorld(true);
        const out = {};
        for (const [k, n] of Object.entries(nodes)) out[k] = n.getWorldPosition(new THREE.Vector3());
        for (const [n, q] of saved) n.quaternion.copy(q);
        root.updateMatrixWorld(true);
        return out;
      },
    };

    return av;
  }

  /** Attach raw glTF node proxies (and normalized proxies for humanoid bones outside `PARENT`, e.g. `upperChest`,
   *  shoulders, fingers, toes, jaw, eyes) to a `makeAvatar` rig and return the single contact anchor context shared
   *  by MCPL `ReachBody` and server `bodyProfileFromGltf`, matching `three-vrm`'s `rotateVRM0` scene and normalized bones. */
  function makeContactAnchorCtx(av, g, P = {}) {
    const rawProxies = new Map();
    const normProxies = new Map();
    const tmp = new THREE.Vector3();
    let nodeParent = null;
    let hbMap = null;
    let humanoidByIdx = null;
    let wm = null;
    let wp = null;
    const ensureGraph = () => {
      if (nodeParent) return;
      nodeParent = new Map();
      if (Array.isArray(g?.nodes)) g.nodes.forEach((n, i) => (n?.children ?? []).forEach((c) => nodeParent.set(c, i)));
      hbMap = g && typeof g === 'object' ? (humanBones(g) ?? {}) : {};
      humanoidByIdx = new Map();
      for (const [bName, bIdx] of Object.entries(hbMap)) if (Number.isInteger(bIdx)) humanoidByIdx.set(bIdx, bName);
      wm = Array.isArray(g?.nodes) ? worldMatrices(g) : null;
      wp = Array.isArray(g?.nodes) ? worldPositions(g) : null;
    };
    const nearestAvAncestor = (startIdx) => {
      let ancBone = null;
      const seen = new Set();
      for (let p = startIdx; p != null && !seen.has(p); p = nodeParent.get(p)) {
        seen.add(p);
        const bn = humanoidByIdx.get(p);
        if (bn && av.nodes[bn]) { ancBone = bn; break; }
      }
      return ancBone;
    };
    const boneProxy = (b) => {
      if (av.nodes[b]) return av.nodes[b];
      if (normProxies.has(b)) return normProxies.get(b);
      if (!g || !Array.isArray(g.nodes)) return null;
      ensureGraph();
      const idx = hbMap[b];
      if (!Number.isInteger(idx) || !g.nodes[idx] || !wp) return null;
      const ancBone = nearestAvAncestor(nodeParent.get(idx));
      const proxy = new THREE.Object3D();
      proxy.name = b;
      const pos = wp(idx).clone();
      const base = ancBone && P[ancBone] ? P[ancBone] : new THREE.Vector3(0, 0, 0);
      proxy.position.copy(pos).sub(base);
      // Normalized humanoid bones carry identity local rest rotation (only VRM0's scene/pivot π-turn applies).
      (ancBone ? av.nodes[ancBone] : av.pivot).add(proxy);
      av.root.updateMatrixWorld(true);
      normProxies.set(b, proxy);
      return proxy;
    };
    const proxyForIndex = (idx) => {
      if (!g || !Array.isArray(g.nodes) || !g.nodes[idx]) return null;
      if (rawProxies.has(idx)) return rawProxies.get(idx);
      ensureGraph();
      if (!wm) return null;
      const pos = new THREE.Vector3(), quat = new THREE.Quaternion(), scale = new THREE.Vector3();
      wm(idx).decompose(pos, quat, scale);
      const ancBone = nearestAvAncestor(idx);
      const proxy = new THREE.Object3D();
      proxy.name = g.nodes[idx]?.name || `contact_node_${idx}`;
      const base = ancBone && P[ancBone] ? P[ancBone] : new THREE.Vector3(0, 0, 0);
      proxy.position.copy(pos).sub(base);
      proxy.quaternion.copy(quat);
      proxy.scale.copy(scale);
      (ancBone ? av.nodes[ancBone] : av.pivot).add(proxy);
      av.root.updateMatrixWorld(true);
      rawProxies.set(idx, proxy);
      return proxy;
    };
    return {
      boneNode: (b) => boneProxy(b),
      rawNode: (n, idx) => {
        if (Number.isInteger(idx)) return proxyForIndex(idx);
        if (n && g && Array.isArray(g.nodes)) {
          const found = g.nodes.findIndex((node) => node?.name === n);
          return found >= 0 ? proxyForIndex(found) : null;
        }
        return null;
      },
      rootNode: () => av.root,
      localToWorld: (node, off) => {
        node.updateWorldMatrix(true, false);
        return node.localToWorld(tmp.set(off[0], off[1], off[2])).toArray();
      },
    };
  }

  /** Build a rest-pose `makeAvatar` rig for a glTF/VRM JSON object and return its contact anchor context. */
  function contactAnchorCtxForGltf(g) {
    const hb = g && typeof g === 'object' ? humanBones(g) : null;
    const P = {};
    if (hb && Array.isArray(g.nodes)) {
      const wp = worldPositions(g);
      for (const [b, idx] of Object.entries(hb)) if (Number.isInteger(idx) && g.nodes[idx]) P[b] = wp(idx);
    }
    const av = makeAvatar(P, { vrm0: !!(g && typeof g === 'object' && isVrm0(g)) });
    return makeContactAnchorCtx(av, g, P);
  }

  /** A body's standing height in metres: its humanoid head joint at rest plus a forehead, the browser's rule
   *  (client/lib/avatar/avatar.js bodyHeight). Meshes don't count. Null without a humanoid head or outside 0.5..4 m. */
  function stature(g) {
    const hb = humanBones(g);
    if (!hb || !Number.isInteger(hb.head)) return null;
    const y = worldPositions(g)(hb.head).y + 0.13;
    return y > 0.5 && y < 4 ? y : null;
  }
  return { worldPositions, worldRotations, makeAvatar, makeContactAnchorCtx, contactAnchorCtxForGltf, stature };
}
