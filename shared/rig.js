/** A VRM's JSON chunk is well under a megabyte for any real body; a header claiming more is refused unparsed. */
export const GLB_MAX_JSON = 16 * 1024 * 1024;
/** Upper bound on glTF nodes for synchronous authoritative body profiling (well above any real avatar). */
export const MAX_GLTF_NODES = 8192;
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

/** The humanoid map as bone name -> node index.
 *  - Null / absent bone entries (`null` or VRM0 `node: -1`) are skipped in both modes.
 *  - With `strict: true` (used by authoritative body profiling), any off-spec non-integer or out-of-range node index
 *    (e.g. string `"17"`) throws so the caller fails closed rather than disagreeing with `three-vrm`. */
export function humanBones(g, { strict = false } = {}) {
  const nLen = Array.isArray(g?.nodes) ? g.nodes.length : null;
  const badIdx = (idx) => !Number.isInteger(idx) || idx < 0 || (nLen !== null && idx >= nLen);
  const v1 = g?.extensions?.VRMC_vrm?.humanoid?.humanBones;
  if (v1 !== undefined) {
    if (!v1 || typeof v1 !== 'object' || Array.isArray(v1)) {
      if (strict) throw new Error('off-spec VRMC_vrm humanBones');
      return null;
    }
    const out = {};
    for (const [b, v] of Object.entries(v1)) {
      if (v == null || v.node == null) continue;
      if (badIdx(v.node)) {
        if (strict) throw new Error(`off-spec VRMC_vrm humanBone index for ${b}`);
        continue;
      }
      out[b] = v.node;
    }
    return out;
  }
  const v0 = g?.extensions?.VRM?.humanoid?.humanBones;
  if (v0 !== undefined) {
    if (!Array.isArray(v0)) {
      if (strict) throw new Error('off-spec VRM humanBones');
      return null;
    }
    // Match three-vrm's VRM0 -> normalized VRM1 humanoid vocabulary. Keeping
    // the old thumb names shifts every thumb rotation onto the wrong joint.
    const rename = { leftThumbProximal: 'leftThumbMetacarpal', leftThumbIntermediate: 'leftThumbProximal',
      rightThumbProximal: 'rightThumbMetacarpal', rightThumbIntermediate: 'rightThumbProximal' };
    const out = {};
    for (const h of v0) {
      if (h == null || h.node == null || h.node === -1) continue;
      if (typeof h.bone !== 'string' || badIdx(h.node)) {
        if (strict) throw new Error(`off-spec VRM humanBone entry`);
        continue;
      }
      out[rename[h.bone] ?? h.bone] = h.node;
    }
    return out;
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

/** One shared, iterative, cycle-safe glTF node graph walker (shared by rig.js, contact.js, and physics.ts).
 *  - With `strict: true` (authoritative body profiling): enforces `MAX_GLTF_NODES` (8192) and throws on any off-spec
 *    graph structure (`nodes`/`children`/`scene.nodes` non-array, non-integer or out-of-range child/scene/mesh indices,
 *    multi-parent, cycle, or out-of-scene parent of a scene node) so callers fail closed rather than disagreeing with
 *    the browser loader.
 *  - With `strict: false` (default, for stature / non-authoritative readers): skips malformed entries safely without
 *    throwing and terminates on cycles via a visited set. */
export function walkGltfGraph(g, { strict = false } = {}) {
  if (strict && g?.nodes !== undefined && !Array.isArray(g.nodes)) throw new Error('off-spec glTF nodes');
  const nodes = Array.isArray(g?.nodes) ? g.nodes : [];
  if (strict && nodes.length > MAX_GLTF_NODES) throw new Error(`glTF node count ${nodes.length} exceeds limit ${MAX_GLTF_NODES}`);
  const parentOf = new Map();
  const byName = new Map();
  const order = [];
  const seen = new Set();

  if (strict && g?.scene !== undefined) {
    if (!Number.isInteger(g.scene) || g.scene < 0 || !Array.isArray(g.scenes) || g.scene >= g.scenes.length) {
      throw new Error('off-spec glTF scene index');
    }
  }
  const sceneIdx = Number.isInteger(g?.scene) ? g.scene : 0;
  const sceneObj = Array.isArray(g?.scenes) ? g.scenes[sceneIdx] : null;
  if (strict && sceneObj?.nodes !== undefined && !Array.isArray(sceneObj.nodes)) {
    throw new Error('off-spec glTF scene.nodes');
  }
  const roots = Array.isArray(sceneObj?.nodes) ? sceneObj.nodes : null;

  if (strict) {
    const rootSeen = new Set();
    if (roots) {
      for (const r of roots) {
        if (!Number.isInteger(r) || r < 0 || r >= nodes.length) throw new Error('off-spec glTF scene root index');
        if (rootSeen.has(r)) throw new Error('duplicate glTF scene root');
        rootSeen.add(r);
      }
    }
    const meshCount = Array.isArray(g?.meshes) ? g.meshes.length : 0;
    for (let i = 0; i < nodes.length; i++) {
      const n = nodes[i];
      if (!n || typeof n !== 'object' || Array.isArray(n)) throw new Error(`off-spec glTF node ${i}`);
      if (n.mesh !== undefined && (!Number.isInteger(n.mesh) || n.mesh < 0 || n.mesh >= meshCount)) throw new Error(`off-spec glTF mesh index on node ${i}`);
      if (n.children === undefined) continue;
      if (!Array.isArray(n.children)) throw new Error(`off-spec glTF children on node ${i}`);
      for (const ch of n.children) {
        if (!Number.isInteger(ch) || ch < 0 || ch >= nodes.length) throw new Error(`off-spec glTF child index on node ${i}`);
        if (ch === i) throw new Error(`glTF self-cycle on node ${i}`);
        if (parentOf.has(ch)) throw new Error(`glTF multi-parent node ${ch}`);
        parentOf.set(ch, i);
      }
    }
    if (roots) {
      for (const r of roots) {
        if (parentOf.has(r)) throw new Error(`glTF out-of-scene parent of scene root ${r}`);
      }
    }
    const walkStrict = (rootIdx) => {
      if (seen.has(rootIdx)) return;
      const stack = [rootIdx];
      while (stack.length) {
        const idx = stack.pop();
        if (seen.has(idx)) throw new Error(`glTF cycle at node ${idx}`);
        seen.add(idx);
        order.push(idx);
        const n = nodes[idx];
        if (typeof n.name === 'string' && n.name && !byName.has(n.name)) byName.set(n.name, idx);
        if (!Array.isArray(n.children)) continue;
        for (let k = n.children.length - 1; k >= 0; k--) stack.push(n.children[k]);
      }
    };
    if (roots) for (const r of roots) walkStrict(r);
    for (let i = 0; i < nodes.length; i++) if (!seen.has(i) && !parentOf.has(i)) walkStrict(i);
    // Every node has in-degree <= 1 (no multi-parent), so any node still unvisited belongs to a directed cycle.
    if (order.length !== nodes.length) throw new Error('glTF node cycle');
    return { nodes, parentOf, byName, order };
  }

  const visitFrom = (rootIdx) => {
    if (!Number.isInteger(rootIdx) || rootIdx < 0 || rootIdx >= nodes.length || seen.has(rootIdx)) return;
    const stack = [rootIdx];
    while (stack.length) {
      const idx = stack.pop();
      if (seen.has(idx) || !nodes[idx] || typeof nodes[idx] !== 'object') continue;
      seen.add(idx);
      order.push(idx);
      const n = nodes[idx];
      if (typeof n.name === 'string' && n.name && !byName.has(n.name)) byName.set(n.name, idx);
      if (!Array.isArray(n.children)) continue;
      for (let k = n.children.length - 1; k >= 0; k--) {
        const ch = n.children[k];
        if (!Number.isInteger(ch) || ch < 0 || ch >= nodes.length) continue;
        if (!parentOf.has(ch) && ch !== idx) parentOf.set(ch, idx);
        if (!seen.has(ch)) stack.push(ch);
      }
    }
  };
  if (roots) {
    for (const r of roots) visitFrom(r);
  }
  const childSet = new Set();
  for (let i = 0; i < nodes.length; i++) {
    const ch = nodes[i]?.children;
    if (!Array.isArray(ch)) continue;
    for (const c of ch) if (Number.isInteger(c) && c >= 0 && c < nodes.length) childSet.add(c);
  }
  for (let i = 0; i < nodes.length; i++) if (!seen.has(i) && !childSet.has(i)) visitFrom(i);
  for (let i = 0; i < nodes.length; i++) if (!seen.has(i)) visitFrom(i);
  return { nodes, parentOf, byName, order };
}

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

  function worldMatrices(g, preGraph = null) {
    const { nodes, parentOf } = preGraph ?? walkGltfGraph(g);
    const memo = new Map();
    const finArr = (a, len) => Array.isArray(a) && a.length === len && a.every(Number.isFinite);
    const localMatrix = (n) => {
      if (!n || typeof n !== 'object') return new THREE.Matrix4();
      if (finArr(n.matrix, 16)) return new THREE.Matrix4().fromArray(n.matrix);
      const t = finArr(n.translation, 3) ? n.translation : [0, 0, 0];
      const r = finArr(n.rotation, 4) ? n.rotation : [0, 0, 0, 1];
      const s = finArr(n.scale, 3) ? n.scale : [1, 1, 1];
      return new THREE.Matrix4().compose(
        new THREE.Vector3(t[0], t[1], t[2]),
        new THREE.Quaternion(r[0], r[1], r[2], r[3]),
        new THREE.Vector3(s[0], s[1], s[2]),
      );
    };
    const world = (i) => {
      if (memo.has(i)) return memo.get(i);
      // Iterative ancestor chain (no recursion depth cap, cycle-safe)
      const chain = [];
      const seen = new Set();
      let cur = i;
      while (cur != null && !memo.has(cur) && !seen.has(cur) && cur >= 0 && cur < nodes.length) {
        seen.add(cur);
        chain.push(cur);
        cur = parentOf.get(cur);
      }
      let acc = (cur != null && memo.has(cur)) ? memo.get(cur) : null;
      for (let k = chain.length - 1; k >= 0; k--) {
        const idx = chain[k];
        const m = localMatrix(nodes[idx]);
        acc = acc ? acc.clone().multiply(m) : m;
        memo.set(idx, acc);
      }
      return memo.get(i) ?? new THREE.Matrix4();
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
  function makeContactAnchorCtx(av, g, P = {}, { strict = false, graph: preGraph = null, wm: preWm = null } = {}) {
    const rawProxies = new Map();
    const normProxies = new Map();
    const ancMemo = new Map();
    const tmp = new THREE.Vector3();
    let graph = null;
    let nodeParent = null;
    let hbMap = null;
    let humanoidByIdx = null;
    let wm = null;
    const ensureGraph = () => {
      if (nodeParent) return;
      graph = preGraph ?? walkGltfGraph(g, { strict });
      nodeParent = graph.parentOf;
      hbMap = g && typeof g === 'object' ? (humanBones(g, { strict }) ?? {}) : {};
      humanoidByIdx = new Map();
      for (const [bName, bIdx] of Object.entries(hbMap)) if (Number.isInteger(bIdx)) humanoidByIdx.set(bIdx, bName);
      wm = preWm ?? (Array.isArray(g?.nodes) ? worldMatrices(g, graph) : null);
    };
    const nearestAvAncestor = (startIdx) => {
      if (startIdx == null) return null;
      if (ancMemo.has(startIdx)) return ancMemo.get(startIdx);
      const path = [];
      const seen = new Set();
      let res = null;
      for (let p = startIdx; p != null && !seen.has(p); p = nodeParent.get(p)) {
        if (ancMemo.has(p)) { res = ancMemo.get(p); break; }
        seen.add(p);
        path.push(p);
        const bn = humanoidByIdx.get(p);
        if (bn && av.nodes[bn]) { res = bn; break; }
      }
      for (const p of path) ancMemo.set(p, res);
      return res;
    };
    const boneProxy = (b) => {
      if (av.nodes[b]) return av.nodes[b];
      if (normProxies.has(b)) return normProxies.get(b);
      if (!g || !Array.isArray(g.nodes)) return null;
      ensureGraph();
      const idx = hbMap[b];
      if (!Number.isInteger(idx) || !g.nodes[idx] || !wm) return null;
      const ancBone = nearestAvAncestor(nodeParent.get(idx));
      const proxy = new THREE.Object3D();
      proxy.name = b;
      const pos = new THREE.Vector3().setFromMatrixPosition(wm(idx));
      const base = ancBone && P[ancBone] ? P[ancBone] : new THREE.Vector3(0, 0, 0);
      proxy.position.copy(pos).sub(base);
      // Normalized humanoid bones carry identity local rest rotation (only VRM0's scene/pivot π-turn applies).
      (ancBone ? av.nodes[ancBone] : av.pivot).add(proxy);
      proxy.updateWorldMatrix(true, false);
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
      proxy.updateWorldMatrix(true, false);
      rawProxies.set(idx, proxy);
      return proxy;
    };
    return {
      graph: preGraph,
      strict,
      boneNode: (b) => boneProxy(b),
      rawNode: (n, idx) => {
        if (Number.isInteger(idx)) return proxyForIndex(idx);
        if (n && g && Array.isArray(g.nodes)) {
          ensureGraph();
          const found = graph.byName.get(n);
          return found !== undefined ? proxyForIndex(found) : null;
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

  /** Build a rest-pose `makeAvatar` rig for a glTF/VRM JSON object and return its contact anchor context.
   *  Defaults to `strict: true` so authoritative body profiling fails closed on off-spec glTF graphs or > 8192 nodes. */
  function contactAnchorCtxForGltf(g, { strict = true } = {}) {
    const graph = walkGltfGraph(g, { strict });
    const hb = g && typeof g === 'object' ? humanBones(g, { strict }) : null;
    const wm = Array.isArray(g?.nodes) ? worldMatrices(g, graph) : null;
    const P = {};
    if (hb && wm) {
      for (const [b, idx] of Object.entries(hb)) if (Number.isInteger(idx) && g.nodes[idx]) P[b] = new THREE.Vector3().setFromMatrixPosition(wm(idx));
    }
    const av = makeAvatar(P, { vrm0: !!(g && typeof g === 'object' && isVrm0(g)) });
    return makeContactAnchorCtx(av, g, P, { strict, graph, wm });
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
