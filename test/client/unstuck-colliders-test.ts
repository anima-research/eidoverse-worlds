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

clear(); C.fitStructureBoxes("house", [{ x0: -4, y0: 3, z0: -4, x1: 4, y1: 3.4, z1: 4, kind: "floor" }], { position: [0, 0, 0] });
s = find({ x: 1, y: 0, z: 1 });
ok("R5 under a structure floor (3..3.4), nothing holding you → left alone", s?.how === "free" && s.y === 0, s);
C.removeStructureBoxes("house");

clear(); fit("post", [box(1, 25, 1, 0, 12.5, 0)]);
s = find({ x: 0.1, y: 0, z: 0 });
ok("R6 inside a post too tall to top (25 m) → beside it on the ground, where the walk resolve shoves nothing",
  s?.how === "nearby" && s.y < 0.01 && (() => { const p = P.probe(s.x, s.y, s.z); return Math.hypot(p.x - s.x, p.z - s.z) < 1e-3; })(), s);

clear(); fit("slab", [box(6, 2.5, 6, 0, 3.25, 0)], "exact");
s = find({ x: 0, y: 2, z: 0 });
ok("R7 caught inside an exact slab thicker than a body (2..4.5), feet on its underside → on-top at 4.5 (the surface under your feet is a back face)", s?.how === "on-top" && unmoved(s, { x: 0, z: 0 }) && Math.abs(s.y - 4.5) < 0.02, s);
s = find({ x: 0, y: 0, z: 0 });
ok("R7b under that slab on open ground → left alone", s?.how === "free" && s.y === 0, s);
C.fitSupportBox("crate", [-0.5, 0, -0.5], [0.5, 0.5, 0.5], { position: [0, 20, 0] });
s = find({ x: 0, y: 2, z: 0 });
ok("R7c (E1b) …and with a box crate high over it (20 m) you're still inside the slab → on-top at 4.5", s?.how === "on-top" && Math.abs(s.y - 4.5) < 0.02, s);

clear(); C.fitStructureBoxes("bunk", [{ x0: -4, y0: 3, z0: -4, x1: 4, y1: 3.3, z1: 4, kind: "floor" }, { x0: -4, y0: 4, z0: -4, x1: 4, y1: 4.4, z1: 4, kind: "floor" }], { position: [0, 0, 0] });
s = find({ x: 1, y: 2, z: 1 });
ok("R9 head through a floor (3..3.3) with another floor 0.7 m over it (4..4.4): no room on the first top, so onto the second", s?.how === "on-top" && Math.abs(s.y - 4.4) < 1e-6, s);
C.removeStructureBoxes("bunk");

clear(); fit("awning", [plane(6, 5), box(0.2, 0.2, 0.2, 2.8, 0.1, 2.8)], "exact");
s = find({ x: 0, y: 0, z: 0 });
ok("R10 (E2) open ground under a single-sided exact plane (an awning at 5 m) → left alone", s?.how === "free" && s.y === 0, s);

clear(); fit("hut", [box(9, 0.2, 9, 0, -0.1, 0), box(0.5, 3, 9, -4.25, 1.5, 0), box(0.5, 3, 9, 4.25, 1.5, 0), box(9, 3, 0.5, 0, 1.5, -4.25), box(9, 3, 0.5, 0, 1.5, 4.25), plane(9, 3)], "exact");
s = find({ x: 1, y: 0, z: 1 });
ok("R11 (E3) a hut's floor under a one-plane roof → left alone, not lifted 3 m", s?.how === "free" && s.y === 0, s);

{ const bad: string[] = [];
  for (const th of [0.01, 0.02, 0.03, 0.04, 0.05, 0.06]) {
    clear(); C.fitSupportBox("plate", [-1, 0, -1], [1, th, 1], { position: [0, 2.5, 0] });
    const p = find({ x: 0, y: 0, z: 0 }); if (p?.how !== "free") bad.push(`${th}: ${JSON.stringify(p)}`);
  }
  ok("R12 thin box plates (1–6 cm) at 2.5 m over open ground → left alone every time", bad.length === 0, bad); }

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
ok("R16 on the ground with an exact slab at 1.2..1.5 m (your head through it) → no room: onto it", s?.how === "on-top" && Math.abs(s.y - 1.5) < 0.02, s);

clear();
done();
