// shared/unstuck.js on the REAL resolver (client/lib/colliders.js) through colliderProbes, the glue the browser
// (controller.js unstickMe) and an agent's headless body (mcpl/physics.ts freeSpotFor) both use: exact meshes,
// structure floors, support grids, single-sided planes, thin plates, and what counts as inside a box, a mesh or a grid.
//   BUN_RUNTIME_TRANSPILER_CACHE_PATH=0 bun test/client/unstuck-colliders-test.ts
import { suite } from "../gate/suite.ts";
import { plugin } from "bun";
import { stubResolve } from "../harness/stub.ts";
import { fileURLToPath } from "node:url";
const STUB = fileURLToPath(new URL("../stubs/core-stub.mjs", import.meta.url));
plugin({ name: "core-stub", setup(b) { stubResolve(b, /^(\.\.?\/)+core\.js$/, () => ({ path: STUB })); } });
const { THREE } = await import("../stubs/core-stub.mjs");
const { mergeGeometries } = await import("../../client/node_modules/three/examples/jsm/utils/BufferGeometryUtils.js");
const C: any = await import("../../client/lib/colliders.js");
const { findFreeSpot, colliderProbes } = await import("../../shared/unstuck.js");
const { colliderFor } = await import("../../shared/bodyscale.js");
const { MOVER } = await import("../../shared/mover.js");

const flat = () => 0;
const P = colliderProbes(C, THREE.Vector3, flat, colliderFor(1));
const find = (pos: { x: number; y: number; z: number }, o: Record<string, unknown> = {}) => findFreeSpot(P.probe, pos, { ...P, ...o });
const clear = () => { for (const id of [...C.colliders.keys()]) C.removeCollider(id); };
const box = (w: number, h: number, d: number, x: number, y: number, z: number) => { const g = new THREE.BoxGeometry(w, h, d); g.translate(x, y, z); return g; };
function fit(id: string, geoms: any[], collide?: string) {
  const m = new THREE.Mesh(mergeGeometries(geoms, false), undefined); m.updateMatrixWorld(true);
  C.fitCollider(id, m, { collide }); m.updateMatrixWorld(true); C.reindexCollider(id); return C.colliders.get(id);
}
const temple = (thick: number) => [
  box(9, 0.2, 9, 0, -0.1, 0),
  box(0.5, 3, 9, -4.25, 1.5, 0), box(0.5, 3, 9, 4.25, 1.5, 0), box(9, 3, 0.5, 0, 1.5, -4.25), box(9, 3, 0.5, 0, 1.5, 4.25),
  box(9, thick, 9, 0, 3 + thick / 2, 0),
];
const walkGround = (s: any) => P.probe(s.x, s.y, s.z).ground;

const { check: ok, done } = suite("unstuck-colliders");
const unmoved = (s: any, p: { x: number; z: number }) => Math.abs(s.x - p.x) < 1e-9 && Math.abs(s.z - p.z) < 1e-9;
const plane = (w: number, y: number) => { const g = new THREE.PlaneGeometry(w, w); g.rotateX(-Math.PI / 2); g.translate(0, y, 0); return g; };

for (const thick of [0.3, 0.6, 1.2]) {
  clear(); const e = fit("temple", temple(thick), "exact");
  const s = find({ x: 1, y: 2, z: 1 });
  ok(`R1 exact temple, roof 3..${3 + thick}: your head through the roof → on-top, onto its TOP (not its underside) where you stood across, and the walk resolve agrees`,
    !!e.exact && s?.how === "on-top" && unmoved(s, { x: 1, z: 1 }) && Math.abs(s.y - (3 + thick)) < 0.02 && Math.abs(walkGround(s) - s.y) < 0.02, { exact: !!e.exact, s, walk: s && walkGround(s) });
}
{ const s = find({ x: 1, y: 0, z: 1 });
  ok("R1b on the temple's floor, walled in under its roof: nothing holds you → left alone, not lifted", s?.how === "free" && s.y === 0, s); }

clear(); fit("block", [box(13, 7, 13, 0, 5.5, 0)], "exact");
let s = find({ x: 1, y: 2, z: 1 });
ok("R2 caught inside an exact block (2..9): its top is 7 m up, past one authority step, and nothing within 4 m across is free → null, so respawn", s === null, s);

clear(); fit("temple", temple(0.3), "exact");
s = find({ x: 1, y: 3.3, z: 1 });
ok("R4 standing on an exact roof → left alone", s?.how === "free" && Math.abs(s.y - 3.3) < 1e-6, s);

clear(); fit("post", [box(1, 25, 1, 0, 12.5, 0)]);
s = find({ x: 0.1, y: 0, z: 0 });
ok("R6 inside a post too tall to top (25 m) → beside it on the ground, where the walk resolve shoves nothing",
  s?.how === "nearby" && s.y < 0.01 && (() => { const p = P.probe(s.x, s.y, s.z); return Math.hypot(p.x - s.x, p.z - s.z) < 1e-3; })(), s);

clear(); fit("slab", [box(6, 2.5, 6, 0, 3.25, 0)], "exact");
s = find({ x: 0, y: 2, z: 0 });
ok("R7 caught inside an exact slab thicker than a body (2..4.5), feet on its underside → on-top at 4.5 (the surface under your feet is a back face)", s?.how === "on-top" && unmoved(s, { x: 0, z: 0 }) && Math.abs(s.y - 4.5) < 0.02, s);
s = find({ x: 0, y: 0, z: 0 });
ok("R7b under that slab on open ground → left alone", s?.how === "free" && s.y === 0, s);

clear(); C.fitStructureBoxes("bunk", [{ x0: -4, y0: 3, z0: -4, x1: 4, y1: 3.3, z1: 4, kind: "floor" }, { x0: -4, y0: 4, z0: -4, x1: 4, y1: 4.4, z1: 4, kind: "floor" }], { position: [0, 0, 0] });
s = find({ x: 1, y: 2, z: 1 });
ok("R9 head through a floor (3..3.3) with another floor 0.7 m over it (4..4.4): no room on the first top, so onto the second", s?.how === "on-top" && Math.abs(s.y - 4.4) < 1e-6, s);
C.removeStructureBoxes("bunk");
clear(); fit("bunk2", [box(8, 1, 8, 0, 2.5, 0), box(8, 0.3, 8, 0, 4.15, 0)], "exact");
s = find({ x: 1, y: 2, z: 1 });
ok("R9b the same with exact slabs: caught inside one (2..3) under another 1.0 m over it (4.0..4.3) → no room on 3.0: onto 4.3", s?.how === "on-top" && Math.abs(s.y - 4.3) < 0.02, s);

clear(); fit("hut", [box(9, 0.2, 9, 0, -0.1, 0), box(0.5, 3, 9, -4.25, 1.5, 0), box(0.5, 3, 9, 4.25, 1.5, 0), box(9, 3, 0.5, 0, 1.5, -4.25), box(9, 3, 0.5, 0, 1.5, 4.25), plane(9, 3)], "exact");
s = find({ x: 1, y: 0, z: 1 });
ok("R11 (E3) a hut's floor under a one-plane roof → left alone, not lifted 3 m", s?.how === "free" && s.y === 0, s);

clear(); fit("wall", [box(1.2, 3, 6, 0, 1.5, 0)], "exact"); C.fitSupportBox("lamp", [-0.2, 0, -0.2], [0.2, 0.3, 0.2], { position: [0, 6, 0] });
s = find({ x: 0, y: 0, z: 0 });
ok("R13 (F3) deep in a 1.2 m exact wall with a lamp box over it → inside: onto the wall's top", s?.how === "on-top" && Math.abs(s.y - 3) < 0.02, s);

clear(); C.fitSupportGrid("rug", { version: 1, n: 24, minXZ: [-3, -3], sizeXZ: [6, 6], lie: 0, certSpread: 0.02, cells: Array.from({ length: 24 * 24 }, (_, i) => ((i % 24) < 12 ? 0.1 : 1.0)) }, { position: [0, 0, 0] });
const lo = find({ x: -2, y: 0.1, z: 0 }), hi = find({ x: 2, y: 1.0, z: 0 });
ok("R14 (F4) standing on an uneven support grid, low cell or high, is read by its own cell, not the grid's box → left alone", lo?.how === "free" && hi?.how === "free", { lo, hi });
s = find({ x: 2, y: 0.4, z: 0 });
ok("R14b …and feet under the top of the cell they stand in are inside it → up onto that cell", s !== null && s.how !== "free" && Math.abs(s.y - 1) < 0.02, s);

clear(); C.fitStructureBoxes("plinth", [{ x0: -2, y0: 0, z0: -2, x1: 2, y1: 3, z1: 2, kind: "floor" }], { position: [0, 0, 0] });
s = find({ x: 0, y: 0, z: 0 });
ok("R15 feet inside a floor-kind box (a 3 m plinth: floors hold you up, never shove) → inside by containment: onto its top", s?.how === "on-top" && Math.abs(s.y - 3) < 1e-6, s);
C.removeStructureBoxes("plinth");

clear(); fit("crawl", [box(6, 0.3, 6, 0, 1.35, 0)], "exact");
s = find({ x: 0, y: 0, z: 0 });
ok("R16 on the ground under an exact slab at 1.2..1.5 m (your head through it): the walker lets you stand there, so you stay", s?.how === "free" && s.y === 0, s);

const lintels: [string, number, () => void][] = [
  ["an exact wall's 1.6 m doorway", 1, () => fit("doorwall", [box(1, 3, 0.3, -1.5, 1.5, 0), box(1, 3, 0.3, 1.5, 1.5, 0), box(2, 1.4, 0.3, 0, 2.3, 0), box(9, 0.2, 9, 0, -0.1, 0)], "exact")],
  ["an exact 2.0 m lintel, a 1.2-scale body", 1.2, () => fit("lintel", [box(2, 0.3, 0.4, 0, 2.15, 0)], "exact")],
  ["a box lintel at 1.62 m", 1, () => C.fitSupportBox("lintel", [-1, 0, -0.2], [1, 0.3, 0.2], { position: [0, 1.62, 0] })],
  ["a box lintel at 2.0 m, a 1.2-scale body", 1.2, () => C.fitSupportBox("lintel", [-1, 0, -0.2], [1, 0.3, 0.2], { position: [0, 2.0, 0] })],
];
for (const [what, scale, build] of lintels) {
  clear(); build(); const Q = colliderProbes(C, THREE.Vector3, flat, colliderFor(scale));
  const d = findFreeSpot(Q.probe, { x: 0, y: 0, z: 0 }, Q);
  ok(`R17 standing under ${what}: the walker lets you stand there, so /unstuck leaves you (no lift onto the wall)`, d?.how === "free" && d.y === 0, d);
}

clear(); { const m = new THREE.Mesh(box(9, 0.2, 9, 0, -0.1, 0), undefined); const root = new THREE.Group(); m.scale.set(-1, 1, 1); root.add(m); root.updateMatrixWorld(true);
  C.fitCollider("mirror", root, { collide: "exact" }); C.reindexCollider("mirror"); }
s = find({ x: 1, y: 0, z: 1 });
ok("R18 standing on a mirrored (scale.x = -1) exact floor → left alone: the mirror doesn't turn its faces inside out", s?.how === "free" && s.y === 0, s);
clear(); { const m = new THREE.Mesh(box(6, 2.5, 6, 0, 3.25, 0), undefined); const root = new THREE.Group(); m.scale.set(-1, 1, 1); root.add(m); root.updateMatrixWorld(true);
  C.fitCollider("mslab", root, { collide: "exact" }); C.reindexCollider("mslab"); }
s = find({ x: 0, y: 2, z: 0 });
ok("R18b caught inside a mirrored exact slab (2..4.5) → still inside: on-top at 4.5", s?.how === "on-top" && Math.abs(s.y - 4.5) < 0.02, s);

clear(); { const g = new THREE.PlaneGeometry(9, 9); g.rotateX(Math.PI / 2); g.translate(0, 3, 0); fit("ceil", [g, box(0.2, 0.2, 0.2, 4, 0.1, 4)], "exact"); }
s = find({ x: 0, y: 3, z: 0 });
ok("R19 standing on a down-facing plane (a ceiling used as a roof) → left alone: a lone plane has no inside", s?.how === "free" && Math.abs(s.y - 3) < 1e-6, s);

clear();
done();
