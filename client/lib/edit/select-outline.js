// Depth-tested DCC rim-select highlight for read-only inspection ('see' mode): Fresnel rim + inverted-hull silhouette,
// strictly occluded by foreground geometry (depthTest: true, depthWrite: false; no boxes, wireframes, or see-through X-ray).
import { THREE } from '../core.js';
import { positionLocal, normalLocal, positionWorld, cameraPosition, modelScale, normalView, positionViewDirection, dot, abs, float } from 'three/tsl';

const OUTLINE_COLOR = 0x8fe8c8;
let rimFrontMat = null;
let rimDoubleMat = null;
let hullMat = null;

function rimMatFor(doubleSide) {
  if (doubleSide && rimDoubleMat) return rimDoubleMat;
  if (!doubleSide && rimFrontMat) return rimFrontMat;
  const Mat = THREE.MeshBasicNodeMaterial ?? THREE.MeshBasicMaterial;
  const m = new Mat({
    color: new THREE.Color(OUTLINE_COLOR),
    transparent: true,
    side: doubleSide ? THREE.DoubleSide : THREE.FrontSide,
    depthTest: true,
    depthWrite: false,
    toneMapped: false,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2,
  });
  if (m.isNodeMaterial) {
    const ndv = abs(dot(normalView.normalize(), positionViewDirection.normalize())).clamp(0, 1);
    m.opacityNode = float(1).sub(ndv).max(1e-4).pow(2.4).mul(0.72).add(0.08);
  } else {
    m.opacity = 0.28;
  }
  m.name = doubleSide ? 'select-outline-rim-double' : 'select-outline-rim';
  if (doubleSide) rimDoubleMat = m; else rimFrontMat = m;
  return m;
}

function hullMatFor() {
  if (hullMat) return hullMat;
  const Mat = THREE.MeshBasicNodeMaterial ?? THREE.MeshBasicMaterial;
  // transparent: true ensures the depth-tested, depthWrite: false halo draws in the transparent pass AFTER all
  // opaque background geometry has written depth (so farther walls/floors never overwrite the silhouette).
  const m = new Mat({
    color: new THREE.Color(OUTLINE_COLOR),
    transparent: true,
    opacity: 0.92,
    side: THREE.BackSide,
    depthTest: true,
    depthWrite: false,
    toneMapped: false,
  });
  if (m.isNodeMaterial) {
    const dist = cameraPosition.sub(positionWorld).length();
    const w = dist.mul(0.0045).clamp(0.002, 0.08);
    const invS = modelScale.abs().max(1e-4);
    const nWorld = normalLocal.div(invS);
    const nLen = nWorld.length().max(1e-6);
    m.positionNode = positionLocal.add(nWorld.div(nLen).div(invS).mul(w));
  }
  m.name = 'select-outline-hull';
  hullMat = m;
  return m;
}

function isDoubleSided(mesh) {
  const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
  return mats.some((m) => m?.side === THREE.DoubleSide);
}

function hullable(mesh) {
  if (!mesh.geometry?.attributes?.normal) return false;
  if (mesh.matrixWorld.determinant() <= 0) return false;
  const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
  return mats.every((m) => !m || !(m.transparent || m.alphaTest > 0 || m.alphaHash || m.alphaToCoverage || m.depthWrite === false || m.side === THREE.DoubleSide));
}

function collectMeshes(root, rootId, out) {
  if (!root || !root.visible) return;
  const walk = (node) => {
    if (!node || !node.visible) return;
    const ud = node.userData;
    if (ud?.selectOutline || ud?.perfscopeIgnore || ud?.emptyMarker || ud?.isGizmo || ud?.emitterOf != null) return;
    if (node !== root && ud?.entityId != null && ud.entityId !== rootId && ud.part !== true) return;
    if ((node.isMesh || node.isSkinnedMesh) && node.geometry?.attributes?.position) out.push(node);
    const kids = node.children;
    if (!kids?.length) return;
    for (let i = 0; i < kids.length; i++) walk(kids[i]);
  };
  walk(root);
}

function makeOverlay(mesh, mat, orderBump) {
  let ov;
  if (mesh.isSkinnedMesh) {
    ov = new THREE.SkinnedMesh(mesh.geometry, mat);
    ov.bindMode = mesh.bindMode;
    ov.bind(mesh.skeleton, mesh.bindMatrix);
    ov.frustumCulled = false;
  } else if (mesh.isInstancedMesh) {
    ov = new THREE.InstancedMesh(mesh.geometry, mat, 0);
    ov.instanceMatrix = mesh.instanceMatrix;
    ov.count = mesh.count;
    ov.frustumCulled = mesh.frustumCulled;
  } else {
    ov = new THREE.Mesh(mesh.geometry, mat);
    ov.frustumCulled = mesh.frustumCulled;
  }
  ov.userData = {
    selectOutline: true,
    perfscopeIgnore: true,
    noMaterialOverride: true,
    isGizmo: true,
    noCamCollide: true,
    collision: false,
    noWet: true,
    noCloudShadow: true,
    noDrawBatch: true,
  };
  ov.castShadow = false;
  ov.receiveShadow = false;
  ov.renderOrder = (mesh.renderOrder || 0) + orderBump;
  ov.raycast = () => {};
  mesh.add(ov);
  return ov;
}

const overlays = new Map();

function dropOverlay(mesh) {
  const o = overlays.get(mesh);
  if (!o) return;
  for (const ov of [o.rim, o.hull]) {
    if (!ov) continue;
    ov.removeFromParent();
    ov.dispatchEvent({ type: 'dispose' });
  }
  overlays.delete(mesh);
}

/** Reconcile depth-tested rim + inverted-hull selection overlays for the currently inspected entity ids. */
export function syncSelectOutline(ids, entities) {
  if (!ids?.length || !entities) { clearSelectOutline(); return; }
  const keep = new Set();
  for (const id of ids) {
    const root = entities.get(id);
    if (!root || !root.visible) continue;
    root.updateWorldMatrix(true, true);
    const meshes = [];
    collectMeshes(root, id, meshes);
    for (const mesh of meshes) {
      if (!mesh.parent) continue;
      keep.add(mesh);
      const wantHull = hullable(mesh);
      const doubleSide = isDoubleSided(mesh);
      const order = mesh.renderOrder || 0;
      let o = overlays.get(mesh);
      if (o && (o.geo !== mesh.geometry || o.n !== mesh.count || o.instMat !== mesh.instanceMatrix
        || o.skel !== mesh.skeleton || o.bindMode !== mesh.bindMode || o.order !== order
        || !!o.hull !== wantHull || o.doubleSide !== doubleSide)) {
        dropOverlay(mesh);
        o = null;
      }
      if (!o) {
        // Attach hull before rim at the same renderOrder so hull draws first and both sort behind closer foreground glass.
        const hull = wantHull ? makeOverlay(mesh, hullMatFor(), 0) : null;
        const rim = makeOverlay(mesh, rimMatFor(doubleSide), 0);
        overlays.set(mesh, {
          rim, hull, geo: mesh.geometry, n: mesh.count, instMat: mesh.instanceMatrix,
          skel: mesh.skeleton, bindMode: mesh.bindMode, order, doubleSide,
        });
      }
    }
  }
  for (const mesh of [...overlays.keys()]) {
    if (!keep.has(mesh) || !mesh.parent) dropOverlay(mesh);
  }
}

/** Tear down every active selection outline overlay and release its Three.js RenderObject. */
export function clearSelectOutline() {
  if (!overlays.size) return;
  for (const mesh of [...overlays.keys()]) dropOverlay(mesh);
}

/** Inspection helper for headless tests and browser probes. */
export function selectOutlineDebug() {
  let rims = 0, hulls = 0;
  for (const o of overlays.values()) {
    if (o.rim) rims++;
    if (o.hull) hulls++;
  }
  return { meshes: overlays.size, rims, hulls, count: rims + hulls };
}
