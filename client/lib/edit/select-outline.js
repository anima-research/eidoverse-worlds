// Depth-tested DCC rim-select highlight for read-only inspection ('see' mode): smooth-normal inverted-hull
// silhouette for opaque closed 3D meshes (FrontSide and DoubleSide, no face tint), with Fresnel rim fallback for
// transparent, alpha-cutout, open single-layer sheets (flat or curved), and mirrored meshes. Strictly occluded by
// foreground geometry (depthTest: true, depthWrite: false; no boxes, wireframes, or see-through X-ray).
import { THREE } from '../core.js';
import { positionLocal, normalLocal, positionWorld, cameraPosition, modelScale, normalView, positionViewDirection, dot, abs, float } from 'three/tsl';

const OUTLINE_COLOR = 0x8fe8c8;
let rimFrontMat = null;
let rimDoubleMat = null;
let hullMat = null;
const sheetCache = new WeakMap();
const hullGeoCache = new WeakMap();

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
    m.opacityNode = float(1).sub(ndv).max(1e-4).pow(2.2).mul(0.68).add(0.14);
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
    opacity: 0.94,
    side: THREE.BackSide,
    depthTest: true,
    depthWrite: false,
    toneMapped: false,
  });
  if (m.isNodeMaterial) {
    const dist = cameraPosition.sub(positionWorld).length();
    const w = dist.mul(0.005).clamp(0.0025, 0.08);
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

// Gauss divergence check: for any closed 3D solid, the area-weighted sum of triangle normals cancels (~0),
// whereas an open single-layer sheet (flat poster, curved paper, leaf card) has coherent normals (~0.8–1.0)
// and produces no usable BackSide silhouette from its front face.
function isOpenSheet(geo) {
  let open = sheetCache.get(geo);
  if (open !== undefined) return open;
  const pos = geo.attributes?.position;
  if (!pos || pos.count < 3) { sheetCache.set(geo, true); return true; }
  const idx = geo.index;
  const n = idx ? idx.count : pos.count;
  let sx = 0, sy = 0, sz = 0, area = 0;
  for (let i = 0; i + 2 < n; i += 3) {
    const a = idx ? idx.getX(i) : i;
    const b = idx ? idx.getX(i + 1) : i + 1;
    const c = idx ? idx.getX(i + 2) : i + 2;
    const ax = pos.getX(a), ay = pos.getY(a), az = pos.getZ(a);
    const ux = pos.getX(b) - ax, uy = pos.getY(b) - ay, uz = pos.getZ(b) - az;
    const vx = pos.getX(c) - ax, vy = pos.getY(c) - ay, vz = pos.getZ(c) - az;
    const cx = uy * vz - uz * vy;
    const cy = uz * vx - ux * vz;
    const cz = ux * vy - uy * vx;
    const l = Math.hypot(cx, cy, cz);
    sx += cx; sy += cy; sz += cz; area += l;
  }
  open = area <= 1e-8 || Math.hypot(sx, sy, sz) / area > 0.7;
  sheetCache.set(geo, open);
  return open;
}

function hullable(mesh) {
  const geo = mesh.geometry;
  if (!geo?.attributes?.normal) return false;
  if (mesh.matrixWorld.determinant() <= 0) return false;
  if (isOpenSheet(geo)) return false;
  const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
  // DoubleSide is intentionally allowed: almost all library glTF solids export DoubleSide, and on any opaque
  // BackSide triangle (dot(N, V) < 0) extruding along +N moves strictly behind the surface so depthTest rejects
  // interior fill and only the outer silhouette edge shows. Transparent and alpha-cutout parts stay rim-only.
  return mats.every((m) => !m || !(m.transparent || m.alphaTest > 0 || m.alphaHash || m.alphaToCoverage || m.depthWrite === false));
}

// Build a lightweight BufferGeometry wrapper sharing vertex/index/skinning buffers with srcGeo but carrying
// position-averaged smooth normals so hard-edged boxes and furniture legs extrude watertight without corner splits.
function smoothHullGeometry(srcGeo) {
  let cached = hullGeoCache.get(srcGeo);
  if (cached) return cached;
  const pos = srcGeo.attributes.position;
  const norm = srcGeo.attributes.normal;
  const n = pos.count;
  if (!srcGeo.boundingBox) srcGeo.computeBoundingBox();
  const b = srcGeo.boundingBox;
  const span = b ? Math.max(b.max.x - b.min.x, b.max.y - b.min.y, b.max.z - b.min.z) : 1;
  const invEps = 1 / Math.max(span * 1e-5, 1e-5);

  const buckets = new Map();
  const vertBucket = new Array(n);
  for (let i = 0; i < n; i++) {
    const nx0 = norm.getX(i), ny0 = norm.getY(i), nz0 = norm.getZ(i);
    const nl = Math.hypot(nx0, ny0, nz0);
    if (nl < 1e-6) continue;
    const nx = nx0 / nl, ny = ny0 / nl, nz = nz0 / nl;
    const key = `${Math.round(pos.getX(i) * invEps)},${Math.round(pos.getY(i) * invEps)},${Math.round(pos.getZ(i) * invEps)}`;
    let bk = buckets.get(key);
    if (!bk) {
      bk = [nx, ny, nz, nx, ny, nz];
      buckets.set(key, bk);
    } else if (bk.length < 75) {
      // Deduplicate identical face normals at the same corner so non-indexed triangulation doesn't skew the miter.
      let dup = false;
      for (let j = 3; j < bk.length; j += 3) {
        if (bk[j] * nx + bk[j + 1] * ny + bk[j + 2] * nz > 0.999) { dup = true; break; }
      }
      if (!dup) {
        bk[0] += nx; bk[1] += ny; bk[2] += nz;
        bk.push(nx, ny, nz);
      }
    }
    vertBucket[i] = bk;
  }
  for (const bk of buckets.values()) {
    const l = Math.hypot(bk[0], bk[1], bk[2]);
    if (l > 1e-3) { bk[0] /= l; bk[1] /= l; bk[2] /= l; }
    else { bk[0] = 0; bk[1] = 0; bk[2] = 0; }
  }
  const out = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) {
    const bk = vertBucket[i];
    const o = i * 3;
    if (bk && (bk[0] || bk[1] || bk[2])) {
      out[o] = bk[0]; out[o + 1] = bk[1]; out[o + 2] = bk[2];
    } else {
      out[o] = norm.getX(i); out[o + 1] = norm.getY(i); out[o + 2] = norm.getZ(i);
    }
  }

  const g = new THREE.BufferGeometry();
  if (srcGeo.index) g.setIndex(srcGeo.index);
  g.setAttribute('position', pos);
  g.setAttribute('normal', new THREE.BufferAttribute(out, 3));
  if (srcGeo.attributes.skinIndex) g.setAttribute('skinIndex', srcGeo.attributes.skinIndex);
  if (srcGeo.attributes.skinWeight) g.setAttribute('skinWeight', srcGeo.attributes.skinWeight);
  if (srcGeo.morphAttributes?.position) {
    g.morphAttributes.position = srcGeo.morphAttributes.position;
    g.morphTargetsRelative = srcGeo.morphTargetsRelative;
  }
  if (srcGeo.drawRange) g.setDrawRange(srcGeo.drawRange.start, srcGeo.drawRange.count);
  g.boundingBox = srcGeo.boundingBox;
  g.boundingSphere = srcGeo.boundingSphere;
  hullGeoCache.set(srcGeo, g);
  srcGeo.addEventListener('dispose', () => {
    if (hullGeoCache.get(srcGeo) === g) hullGeoCache.delete(srcGeo);
    sheetCache.delete(srcGeo);
    g.dispose();
  });
  return g;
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

function makeOverlay(mesh, mat, geo, orderBump) {
  let ov;
  if (mesh.isSkinnedMesh) {
    ov = new THREE.SkinnedMesh(geo, mat);
    ov.bindMode = mesh.bindMode;
    ov.bind(mesh.skeleton, mesh.bindMatrix);
    ov.frustumCulled = false;
  } else if (mesh.isInstancedMesh) {
    ov = new THREE.InstancedMesh(geo, mat, 0);
    ov.instanceMatrix = mesh.instanceMatrix;
    ov.count = mesh.count;
    ov.frustumCulled = mesh.frustumCulled;
  } else {
    ov = new THREE.Mesh(geo, mat);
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

/** Reconcile depth-tested inverted-hull (or Fresnel rim fallback) selection overlays for inspected entity ids. */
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
        // Opaque 3D meshes get only the watertight BackSide hull (no face tint); rim is the fallback for
        // transparent, alpha-cutout, flat 2D, and mirrored meshes that cannot use an inverted hull.
        const hull = wantHull ? makeOverlay(mesh, hullMatFor(), smoothHullGeometry(mesh.geometry), 0) : null;
        const rim = wantHull ? null : makeOverlay(mesh, rimMatFor(doubleSide), mesh.geometry, 0);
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
