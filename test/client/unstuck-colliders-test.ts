// shared/unstuck.js on the REAL resolver (client/lib/colliders.js) through colliderProbes, the glue the browser
// (controller.js unstickMe) and an agent's headless body (mcpl/physics.ts freeSpotFor) both use: exact meshes,
// structure floors, a tall hall, the headroom over a thick mesh roof.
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

for (const thick of [0.3, 0.6, 1.2]) {
  clear(); const e = fit("temple", temple(thick), "exact");
  const s = find({ x: 1, y: 3 + thick / 2, z: 1 });
  ok(`R1 exact temple, roof 3..${3 + thick}: caught inside the roof → standing on its TOP (not its underside), and the walk resolve agrees`,
    !!e.exact && s?.how !== "free" && Math.abs(s.y - (3 + thick)) < 0.02 && Math.abs(walkGround(s) - s.y) < 0.02, { exact: !!e.exact, s, walk: s && walkGround(s) });
}
{ const s = find({ x: 1, y: 0, z: 1 });
  ok("R1b on the temple's floor, walled in under its roof: nothing holds you → left alone, not lifted", s?.how === "free" && s.y === 0, s); }

clear(); fit("block", [box(13, 7, 13, 0, 5.5, 0)], "exact");
let s = find({ x: 1, y: 2, z: 1 });
ok("R2 caught inside an exact block (2..9): the person's search (20 m up) finds its top", s?.how === "on-top" && Math.abs(s.y - 9) < 0.02, s);
s = find({ x: 1, y: 2, z: 1 }, { reach: MOVER.track.cap });
ok("R3 …an agent's (one authority step, 4 m up) doesn't, and nothing within 4 m across is free: null, so respawn", s === null, s);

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
ok("R7 caught inside an exact slab thicker than a body (2..4.5), feet on its underside → on its top at 4.5 (an odd count of faces over you is inside)", s?.how === "on-top" && Math.abs(s.y - 4.5) < 0.02, s);
s = find({ x: 0, y: 0, z: 0 });
ok("R7b under that slab on open ground → left alone (two faces over you: outside)", s?.how === "free" && s.y === 0, s);

s = find({ x: 0, y: 4.5, z: 0 });
ok("R8 standing on that thick slab's top → left alone (no face over it: outside)", s?.how === "free" && Math.abs(s.y - 4.5) < 1e-6, s);

clear(); C.fitStructureBoxes("bunk", [{ x0: -4, y0: 3, z0: -4, x1: 4, y1: 3.3, z1: 4, kind: "floor" }, { x0: -4, y0: 4, z0: -4, x1: 4, y1: 4.4, z1: 4, kind: "floor" }], { position: [0, 0, 0] });
s = find({ x: 1, y: 2, z: 1 });
ok("R9 your head through a floor (3..3.3), another floor within a body's height over that (4..4.4) → not the first top (no room to stand): the second whose top has another within a body's height over it (3..3.3, then 4..4.4) → not the first (no room to stand): the second", s?.how === "on-top" && Math.abs(s.y - 4.4) < 1e-6, s);
C.removeStructureBoxes("bunk");

clear();
done();
