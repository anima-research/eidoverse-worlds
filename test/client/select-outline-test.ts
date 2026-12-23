// Depth-tested DCC rim-select highlight (client/lib/edit/select-outline.js), driven with REAL Three.js against
// perfscope-stub.mjs: smooth-normal inverted-hull silhouette (no face tint) on opaque FrontSide & DoubleSide 3D
// meshes, Fresnel rim fallback on transparent / alphaTest / flat 2D / mirrored-scale meshes, SkinnedMesh &
// InstancedMesh support, multi-part inclusion vs mounted-child exclusion, exclusion flags (noMaterialOverride /
// perfscopeIgnore / isGizmo / noCamCollide / raycast no-op), geometry swap rebuild, and full teardown with dispose.
//
//   BUN_RUNTIME_TRANSPILER_CACHE_PATH=0 bun test/client/select-outline-test.ts
import { fileURLToPath } from "node:url";
import { plugin } from "bun";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { stubResolve } from "../harness/stub.ts";

const here = (f: string) => fileURLToPath(new URL(f, import.meta.url));
plugin({
  name: "select-outline-stubs",
  setup(b) {
    stubResolve(b, /^(\.\.?\/)+core\.js$/, () => ({ path: here("../stubs/perfscope-stub.mjs") }));
  },
});
GlobalRegistrator.register();

const stub = await import("../stubs/perfscope-stub.mjs");
const { THREE, scene, entities } = stub;
const { syncSelectOutline, clearSelectOutline, selectOutlineDebug } = await import("../../client/lib/edit/select-outline.js");
const { suite } = await import("../gate/suite.ts");

const S = suite("select-outline");
const check = (name: string, ok: unknown, detail?: unknown) => S.check(name, ok, detail);

const ovChildren = (mesh: any) => mesh.children.filter((c: any) => c.userData?.selectOutline === true);

// 1. Opaque FrontSide & DoubleSide 3D meshes get watertight smooth-normal BackSide hull ONLY (no mint face tint),
// with exclusion flags, part-child inclusion, and hidden/gizmo/emitter/mounted-child exclusion.
{
  const g = new THREE.Group();
  const box = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial());
  const dsBox = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial({ side: THREE.DoubleSide }));
  const hidden = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial());
  hidden.visible = false;
  const gizmo = new THREE.Mesh(new THREE.BoxGeometry(0.2, 0.2, 0.2), new THREE.MeshBasicMaterial());
  gizmo.userData.isGizmo = true;
  const emitter = new THREE.Mesh(new THREE.BoxGeometry(0.2, 0.2, 0.2), new THREE.MeshBasicMaterial());
  emitter.userData = { emitterOf: "crate", entityId: "crate" };
  const partChild = new THREE.Group(); partChild.userData = { entityId: "p1", part: true };
  const partMesh = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.5, 0.5), new THREE.MeshStandardMaterial({ side: THREE.DoubleSide }));
  partChild.add(partMesh);
  const mountedChild = new THREE.Group(); mountedChild.userData = { entityId: "kid1" };
  const mountedMesh = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.5, 0.5), new THREE.MeshStandardMaterial());
  mountedChild.add(mountedMesh);
  g.add(box, dsBox, hidden, gizmo, emitter, partChild, mountedChild);
  scene.add(g);
  entities.set("crate", g);

  syncSelectOutline(["crate"], entities);
  const ovs = ovChildren(box);
  const dsOvs = ovChildren(dsBox);
  const hull = ovs.find((c: any) => c.material?.name === "select-outline-hull");
  const dsHull = dsOvs.find((c: any) => c.material?.name === "select-outline-hull");
  // Hard-edged BoxGeometry corner normals are averaged to (±1,±1,±1)/√3 so corners never split.
  const sn = hull?.geometry?.attributes?.normal;
  const smoothOk = !!sn && Math.abs(Math.abs(sn.getX(0)) - Math.SQRT1_2 * Math.sqrt(2 / 3)) < 1e-3
    && Math.abs(Math.abs(sn.getY(0)) - Math.sqrt(1 / 3)) < 1e-3
    && Math.abs(Math.abs(sn.getZ(0)) - Math.sqrt(1 / 3)) < 1e-3
    && hull.geometry.attributes.position === box.geometry.attributes.position;
  const flagsOk = [...ovs, ...dsOvs].every((c: any) =>
    c.material.depthTest === true && c.material.depthWrite === false
    && c.userData.noMaterialOverride === true && c.userData.perfscopeIgnore === true
    && c.userData.isGizmo === true && c.userData.noCamCollide === true && c.userData.noDrawBatch === true
    && c.castShadow === false && c.receiveShadow === false);
  const rayHits: any[] = [];
  hull?.raycast(new THREE.Raycaster(), rayHits);
  check("opaque FrontSide & DoubleSide 3D meshes get watertight smooth-normal BackSide hull only (no rim wash); includes part children, skips hidden/gizmo/emitter/mounted children",
    ovs.length === 1 && dsOvs.length === 1 && !!hull && !!dsHull
    && hull.material.transparent === true && hull.material.side === THREE.BackSide && hull.material.positionNode != null
    && smoothOk && flagsOk && rayHits.length === 0
    && ovChildren(partMesh).length === 1 && ovChildren(hidden).length === 0
    && ovChildren(gizmo).length === 0 && ovChildren(emitter).length === 0 && ovChildren(mountedMesh).length === 0
    && selectOutlineDebug().meshes === 3 && selectOutlineDebug().hulls === 3 && selectOutlineDebug().rims === 0,
    JSON.stringify({ debug: selectOutlineDebug(), smoothOk, flagsOk, part: ovChildren(partMesh).length, emitter: ovChildren(emitter).length, mounted: ovChildren(mountedMesh).length }));
  clearSelectOutline();
  scene.remove(g); entities.delete("crate");
}

// 2. Transparent, alpha-cutout, open single-layer sheets (flat plane & curved leaf), and mirrored negative-scale meshes get Fresnel rim only (no BackSide hull).
{
  const g = new THREE.Group();
  const glass = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial({ transparent: true, opacity: 0.4 }));
  const cutout = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial({ alphaTest: 0.5, side: THREE.DoubleSide }));
  const poster = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.MeshStandardMaterial({ side: THREE.DoubleSide }));
  const leafGeo = new THREE.PlaneGeometry(1, 1, 4, 4);
  for (let i = 0; i < leafGeo.attributes.position.count; i++) {
    const x = leafGeo.attributes.position.getX(i);
    leafGeo.attributes.position.setZ(i, Math.sin(x * 2) * 0.2);
  }
  leafGeo.computeVertexNormals();
  const curvedLeaf = new THREE.Mesh(leafGeo, new THREE.MeshStandardMaterial({ side: THREE.DoubleSide }));
  const mirrored = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial());
  mirrored.scale.set(-1, 1, 1);
  g.add(glass, cutout, poster, curvedLeaf, mirrored);
  scene.add(g);
  entities.set("special", g);

  syncSelectOutline(["special"], entities);
  const d = selectOutlineDebug();
  const posterRim = ovChildren(poster)[0];
  check("transparent, alphaTest cutout, flat & curved open sheets, and negative-scale mirrored meshes attach Fresnel rim only (no BackSide hull)",
    d.meshes === 5 && d.rims === 5 && d.hulls === 0 && posterRim?.material?.side === THREE.DoubleSide && posterRim?.material?.opacityNode != null,
    JSON.stringify({ d, posterSide: posterRim?.material?.side }));
  clearSelectOutline();
  scene.remove(g); entities.delete("special");
}

// 3. SkinnedMesh, InstancedMesh, geometry swap, empty entity, and full teardown with dispose events.
{
  const g = new THREE.Group();
  const bone = new THREE.Bone();
  const skel = new THREE.Skeleton([bone]);
  const skGeo = new THREE.BoxGeometry(1, 1, 1);
  const vCount = skGeo.attributes.position.count;
  skGeo.setAttribute("skinIndex", new THREE.Uint16BufferAttribute(new Uint16Array(vCount * 4), 4));
  skGeo.setAttribute("skinWeight", new THREE.Float32BufferAttribute(new Float32Array(vCount * 4).fill(1), 4));
  const skinned = new THREE.SkinnedMesh(skGeo, new THREE.MeshStandardMaterial());
  skinned.add(bone); skinned.bind(skel);
  const inst = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial(), 4);
  g.add(skinned, inst);
  const empty = new THREE.Group();
  scene.add(g, empty);
  entities.set("rigged", g);
  entities.set("empty", empty);

  syncSelectOutline(["rigged", "empty"], entities);
  const skOvs = ovChildren(skinned);
  const inOvs = ovChildren(inst);
  let disposed = 0;
  for (const ov of [...skOvs, ...inOvs]) ov.addEventListener("dispose", () => { disposed++; });

  // Swap geometry on instanced mesh: old overlay drops with dispose, new overlay adopts new geometry's positions.
  const nextGeo = new THREE.SphereGeometry(0.5, 8, 6);
  inst.geometry = nextGeo;
  syncSelectOutline(["rigged"], entities);
  const swappedCount = disposed;
  const swappedOvs = ovChildren(inst);
  for (const ov of swappedOvs) ov.addEventListener("dispose", () => { disposed++; });

  clearSelectOutline();
  check("SkinnedMesh and InstancedMesh share skeleton/skinning/instanceMatrix, rebuild on geometry swap, and fire dispose on teardown",
    skOvs.length === 1 && skOvs[0].isSkinnedMesh && skOvs[0].skeleton === skel && skOvs[0].frustumCulled === false
    && skOvs[0].geometry.attributes.skinIndex === skGeo.attributes.skinIndex
    && skOvs[0].geometry.attributes.skinWeight === skGeo.attributes.skinWeight
    && inOvs.length === 1 && inOvs[0].isInstancedMesh && inOvs[0].instanceMatrix === inst.instanceMatrix
    && swappedCount === 1 && swappedOvs.length === 1 && swappedOvs[0].geometry.attributes.position === nextGeo.attributes.position
    && disposed === 3 && selectOutlineDebug().count === 0
    && ovChildren(skinned).length === 0 && ovChildren(inst).length === 0,
    JSON.stringify({ sk: skOvs.length, inst: inOvs.length, swappedCount, disposed, after: selectOutlineDebug() }));
  scene.remove(g, empty); entities.delete("rigged"); entities.delete("empty");
}

S.done();
