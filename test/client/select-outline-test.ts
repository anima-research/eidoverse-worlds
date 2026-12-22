// Depth-tested DCC rim-select highlight (client/lib/edit/select-outline.js), driven with REAL Three.js against
// perfscope-stub.mjs: Fresnel rim + inverted-hull silhouette on opaque meshes, hull skipped on transparent /
// double-sided / mirrored-scale meshes, SkinnedMesh & InstancedMesh support, multi-part inclusion vs mounted-child
// exclusion, exclusion flags (noMaterialOverride / perfscopeIgnore / isGizmo / noCamCollide / raycast no-op),
// geometry swap rebuild, and full teardown with dispose events.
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

// 1. Opaque solid mesh gets depth-tested Fresnel rim + inverted-hull BackSide outline with TSL nodes and exclusion flags.
{
  const g = new THREE.Group();
  const box = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial());
  const hidden = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial());
  hidden.visible = false;
  const gizmo = new THREE.Mesh(new THREE.BoxGeometry(0.2, 0.2, 0.2), new THREE.MeshBasicMaterial());
  gizmo.userData.isGizmo = true;
  const emitter = new THREE.Mesh(new THREE.BoxGeometry(0.2, 0.2, 0.2), new THREE.MeshBasicMaterial());
  emitter.userData = { emitterOf: "crate", entityId: "crate" };
  const partChild = new THREE.Group(); partChild.userData = { entityId: "p1", part: true };
  const partMesh = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.5, 0.5), new THREE.MeshStandardMaterial());
  partChild.add(partMesh);
  const mountedChild = new THREE.Group(); mountedChild.userData = { entityId: "kid1" };
  const mountedMesh = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.5, 0.5), new THREE.MeshStandardMaterial());
  mountedChild.add(mountedMesh);
  g.add(box, hidden, gizmo, emitter, partChild, mountedChild);
  scene.add(g);
  entities.set("crate", g);

  syncSelectOutline(["crate"], entities);
  const ovs = ovChildren(box);
  const rim = ovs.find((c: any) => c.material?.name === "select-outline-rim");
  const hull = ovs.find((c: any) => c.material?.name === "select-outline-hull");
  const flagsOk = ovs.every((c: any) =>
    c.material.depthTest === true && c.material.depthWrite === false
    && c.userData.noMaterialOverride === true && c.userData.perfscopeIgnore === true
    && c.userData.isGizmo === true && c.userData.noCamCollide === true && c.userData.noDrawBatch === true
    && c.castShadow === false && c.receiveShadow === false);
  const rayHits: any[] = [];
  rim?.raycast(new THREE.Raycaster(), rayHits);
  check("opaque mesh gets transparent depth-tested Fresnel rim + BackSide hull; includes part children, skips hidden/gizmo/emitter/mounted children",
    !!rim && !!hull && rim.material.transparent === true && rim.material.opacityNode != null
    && hull.material.transparent === true && hull.material.side === THREE.BackSide && hull.material.positionNode != null
    && flagsOk && rayHits.length === 0
    && ovChildren(partMesh).length === 2 && ovChildren(hidden).length === 0
    && ovChildren(gizmo).length === 0 && ovChildren(emitter).length === 0 && ovChildren(mountedMesh).length === 0
    && selectOutlineDebug().meshes === 2,
    JSON.stringify({ debug: selectOutlineDebug(), flagsOk, part: ovChildren(partMesh).length, emitter: ovChildren(emitter).length, mounted: ovChildren(mountedMesh).length }));
  clearSelectOutline();
  scene.remove(g); entities.delete("crate");
}

// 2. Transparent, DoubleSide, and mirrored negative-scale meshes get Fresnel rim only (never inside-out/solid BackSide hull).
{
  const g = new THREE.Group();
  const glass = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial({ transparent: true, opacity: 0.4 }));
  const poster = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.MeshStandardMaterial({ side: THREE.DoubleSide }));
  const mirrored = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial());
  mirrored.scale.set(-1, 1, 1);
  g.add(glass, poster, mirrored);
  scene.add(g);
  entities.set("special", g);

  syncSelectOutline(["special"], entities);
  const d = selectOutlineDebug();
  const posterRim = ovChildren(poster)[0];
  check("transparent, DoubleSide, and negative-scale mirrored meshes attach Fresnel rim only (no BackSide hull)",
    d.meshes === 3 && d.rims === 3 && d.hulls === 0 && posterRim?.material?.side === THREE.DoubleSide,
    JSON.stringify({ d, posterSide: posterRim?.material?.side }));
  clearSelectOutline();
  scene.remove(g); entities.delete("special");
}

// 3. SkinnedMesh, InstancedMesh, geometry swap, empty entity, and full teardown with dispose events.
{
  const g = new THREE.Group();
  const bone = new THREE.Bone();
  const skel = new THREE.Skeleton([bone]);
  const skinned = new THREE.SkinnedMesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial());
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

  // Swap geometry on instanced mesh: old overlays drop with dispose, new overlays adopt new geometry.
  const nextGeo = new THREE.SphereGeometry(0.5, 8, 6);
  inst.geometry = nextGeo;
  syncSelectOutline(["rigged"], entities);
  const swappedCount = disposed;
  const swappedOvs = ovChildren(inst);
  for (const ov of swappedOvs) ov.addEventListener("dispose", () => { disposed++; });

  clearSelectOutline();
  check("SkinnedMesh and InstancedMesh share skeleton/instanceMatrix, rebuild on geometry swap, and fire dispose on teardown",
    skOvs.length === 2 && skOvs.every((o: any) => o.isSkinnedMesh && o.skeleton === skel && o.frustumCulled === false)
    && inOvs.length === 2 && inOvs.every((o: any) => o.isInstancedMesh && o.instanceMatrix === inst.instanceMatrix)
    && swappedCount === 2 && swappedOvs.length === 2 && swappedOvs.every((o: any) => o.geometry === nextGeo)
    && disposed === 6 && selectOutlineDebug().count === 0
    && ovChildren(skinned).length === 0 && ovChildren(inst).length === 0,
    JSON.stringify({ sk: skOvs.length, inst: inOvs.length, swappedCount, disposed, after: selectOutlineDebug() }));
  scene.remove(g, empty); entities.delete("rigged"); entities.delete("empty");
}

S.done();
