// unstuck-test — where /unstuck puts a body (shared/unstuck.js findFreeSpot): its own rules on a fake resolver (U rows),
// then on the REAL resolver (client/lib/colliders.js) through colliderProbes, the glue the browser (controller.js
// unstickMe) and an agent's headless body (mcpl/physics.ts freeSpotFor) both use (R rows): exact meshes, structure
// floors, support grids; a box holds the feet inside it, a closed mesh never does; where a body may land.
//   BUN_RUNTIME_TRANSPILER_CACHE_PATH=0 bun test/client/unstuck-test.ts
import { suite } from "../gate/suite.ts";
import { plugin } from "bun";
import { stubResolve } from "../harness/stub.ts";
import { fileURLToPath } from "node:url";
const STUB = fileURLToPath(new URL("../stubs/core-stub.mjs", import.meta.url));
plugin({ name: "core-stub", setup(b) { stubResolve(b, /^(\.\.?\/)+core\.js$/, () => ({ path: STUB })); } });
const { THREE } = await import("../stubs/core-stub.mjs");
const { mergeGeometries } = await import("../../client/node_modules/three/examples/jsm/utils/BufferGeometryUtils.js");
const C: any = await import("../../client/lib/colliders.js");
const { findFreeSpot, colliderProbes, REACH } = await import("../../shared/unstuck.js");
const { colliderFor } = await import("../../shared/body-scale.js");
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

const { check: ok, done } = suite("unstuck");
const unmoved = (s: any, p: { x: number; z: number }) => Math.abs(s.x - p.x) < 1e-9 && Math.abs(s.z - p.z) < 1e-9;

// findFreeSpot's own rules (U rows), on a fake resolver with resolveColliders' contract: a box is a FLOOR to a body
// within 8 cm of its top (or above it, within a step), a WALL (shoved out on x/z) when the body's span overlaps it;
// terrain is 0
{
  const STEP = MOVER.body.step, TALL = 1.9, R = 0.32;
  type Box = { x0: number; x1: number; z0: number; z1: number; bottom: number; top: number };
  function makeProbe(boxes: Box[], terrain = 0) {
    return (x: number, y: number, z: number) => {
      let ground = terrain, px = x, pz = z;
      for (const b of boxes) {
        const inXZ = px > b.x0 - R && px < b.x1 + R && pz > b.z0 - R && pz < b.z1 + R;
        const strictXZ = px > b.x0 && px < b.x1 && pz > b.z0 && pz < b.z1;
        if (!inXZ) continue;
        if (y >= b.top - 0.08) { if (strictXZ && b.top <= y + STEP && b.top > ground) ground = b.top; continue; }
        if (y + TALL > b.bottom) {
          const d = ([[px - (b.x0 - R), "x", b.x0 - R], [(b.x1 + R) - px, "x", b.x1 + R],
            [pz - (b.z0 - R), "z", b.z0 - R], [(b.z1 + R) - pz, "z", b.z1 + R]] as [number, string, number][]).sort((a, c) => a[0] - c[0])[0];
          if (d[1] === "x") px = d[2]; else pz = d[2];
        }
      }
      return { x: px, z: pz, ground };
    };
  }

  let s = findFreeSpot(makeProbe([{ x0: -5, x1: 5, z0: -5, z1: 5, bottom: 2.2, top: 2.5 }]), { x: 0, y: 0, z: 0 });
  ok("U3 walled in under a roof, but nothing holds you → left alone, not lifted onto the roof", s?.how === "free" && s.y === 0, s);

  const storeys: Box[] = [{ x0: -5, x1: 5, z0: -5, z1: 5, bottom: 1, top: 2.8 }, { x0: -5, x1: 5, z0: -5, z1: 5, bottom: 4.9, top: 5.1 }];   // both tops within REACH
  s = findFreeSpot(makeProbe(storeys), { x: 0, y: 1.5, z: 0 });
  ok("U4 caught inside the lower of two slabs, both tops in reach → onto the NEAREST top (2.8), not the one above it (5.1)", s?.how === "on-top" && Math.abs(s.y - 2.8) < 1e-9, s);

  const lowRoof = makeProbe([{ x0: -5, x1: 5, z0: -5, z1: 5, bottom: 2.2, top: 2.5 }]);
  s = findFreeSpot(lowRoof, { x: 0, y: 0, z: 0 }, { inside: () => false, room: (_x, y) => y > 1 });
  ok("U14 no room over your head alone (a low lintel) isn't stuck: the walker lets you stand, so you stay", s?.how === "free" && s.y === 0, s);

  s = findFreeSpot(makeProbe([{ x0: -0.6, x1: 0.6, z0: -0.6, z1: 0.6, bottom: 2.5, top: 3 }, { x0: -0.5, x1: 0.5, z0: -0.5, z1: 0.5, bottom: 3, top: 40 }]), { x: 0.1, y: 3, z: 0 });
  ok("U15 'nearby' stays within a step of your height: inside a post on a small deck 3 m up, every spot off the deck is a fall → null", s === null, s);

  s = findFreeSpot(makeProbe([], 1), { x: 0, y: 0.5, z: 0 });
  ok("U16 feet half a metre into the ground (a top within a step, as a low slab in an alcove) aren't free → straight up onto it ('on-top'), not sideways", s?.how === "on-top" && unmoved(s, { x: 0, z: 0 }) && Math.abs(s.y - 1) < 1e-9, s);

  s = findFreeSpot(makeProbe([]), { x: 0, y: 2, z: 0 });
  ok("U17 a body hanging 2 m over the ground isn't standing: not 'free'", s?.how !== "free", s);

  s = findFreeSpot(makeProbe([{ x0: 0, x1: 2, z0: -2, z1: 2, bottom: 0, top: 3 }]), { x: -0.25, y: 0, z: 0 });
  ok("U18 a body the wall shoves even 7 cm isn't free → the nearest spot that isn't shoved", s?.how === "nearby", s);

  const pillar = makeProbe([{ x0: -3.5, x1: 3.5, z0: -3.5, z1: 3.5, bottom: 0, top: 5 }]);   // free only past it, on the last ring
  s = findFreeSpot(pillar, { x: 0, y: 0, z: 0 }, { from: { x: -0.3, y: 0, z: 0 } });
  ok("U19 the authority has you 0.3 m behind your feet: the last ring's first spoke (+x, 4.2 m from there) is past one walk from it, so a spoke within one", s?.how === "nearby" && s.x < 1 && Math.hypot(s.x + 0.3, s.y, s.z) <= REACH, s);
}

for (const thick of [0.3, 0.6, 1.2]) {
  clear(); const e = fit("temple", temple(thick), "exact");
  const s = find({ x: 1, y: 2, z: 1 });
  ok(`R1 exact temple, roof 3..${3 + thick}: your head through the roof → on-top, onto its TOP (not its underside) where you stood across, and the walk resolve agrees`,
    !!e.exact && s?.how === "on-top" && unmoved(s, { x: 1, z: 1 }) && Math.abs(s.y - (3 + thick)) < 0.02 && Math.abs(walkGround(s) - s.y) < 0.02, { exact: !!e.exact, s, walk: s && walkGround(s) });
}
clear(); fit("room", [box(4, 3, 4, 0, 1.5, 0)], "exact");
let s = find({ x: 0, y: 0, z: 0 });
ok("R7 standing inside a closed shell (one box mesh, normals out: a one-shell room, or a slab you're caught in) → not stuck, you stay: a mesh never holds the feet, /respawn is the way out", s?.how === "free" && s.y === 0, s);

clear(); C.fitStructureBoxes("bunk", [{ x0: -4, y0: 3, z0: -4, x1: 4, y1: 3.3, z1: 4, kind: "floor" }, { x0: -4, y0: 4, z0: -4, x1: 4, y1: 4.4, z1: 4, kind: "floor" }], { position: [0, 0, 0] });
s = find({ x: 1, y: 2, z: 1 });
ok("R9 head through a floor (3..3.3) with another floor 0.7 m over it (4..4.4): no room on the first top, so onto the second", s?.how === "on-top" && Math.abs(s.y - 4.4) < 1e-6, s);
C.removeStructureBoxes("bunk");
clear(); fit("bunk2", [box(8, 0.5, 8, 0, 2.75, 0), box(8, 0.3, 8, 0, 4.15, 0)], "exact");
s = find({ x: 1, y: 2, z: 1 });
ok("R9b the same with exact slabs: your head through one (2.5..3) under another 1.0 m over it (4.0..4.3) → no room on 3.0: onto 4.3", s?.how === "on-top" && Math.abs(s.y - 4.3) < 0.02, s);
clear(); fit("bunk3", [box(8, 0.5, 8, 0, 2.75, 0), box(8, 3, 8, 0, 5.5, 0)], "exact");
s = find({ x: 1, y: 2, z: 1 });
ok("R9c …and under a thick one (4..7, its top out of reach): its underside, a back face from within, is never a landing spot → null, so respawn", s === null, s);

clear(); C.fitSupportGrid("rug", { version: 1, n: 24, minXZ: [-3, -3], sizeXZ: [6, 6], lie: 0, certSpread: 0.02, cells: Array.from({ length: 24 * 24 }, (_, i) => ((i % 24) < 12 ? 0.1 : 1.0)) }, { position: [0, 0, 0] });
const lo = find({ x: -2, y: 0.1, z: 0 }), hi = find({ x: 2, y: 1.0, z: 0 });
ok("R14 (F4) standing on an uneven support grid, low cell or high, is read by its own cell, not the grid's box → left alone", lo?.how === "free" && hi?.how === "free", { lo, hi });
s = find({ x: 2, y: 0.4, z: 0 });
ok("R14b …and feet under the top of the cell they stand in are inside it → up onto that cell", s !== null && s.how !== "free" && Math.abs(s.y - 1) < 0.02, s);

clear(); C.fitStructureBoxes("plinth", [{ x0: -2, y0: 0, z0: -2, x1: 2, y1: 3, z1: 2, kind: "floor" }], { position: [0, 0, 0] });
s = find({ x: 0, y: 0, z: 0 });
ok("R15 feet inside a floor-kind box (a 3 m plinth: floors hold you up, never shove) → inside by containment: onto its top", s?.how === "on-top" && Math.abs(s.y - 3) < 1e-6, s);
C.removeStructureBoxes("plinth");

clear(); { const m = new THREE.Mesh(mergeGeometries(temple(0.3), false), undefined); const root = new THREE.Group(); m.scale.set(-1, 1, 1); root.add(m); root.updateMatrixWorld(true);
  C.fitCollider("mtemple", root, { collide: "exact" }); C.reindexCollider("mtemple"); }
s = find({ x: 1, y: 2, z: 1 });
ok("R18b a mirrored temple (a child scaled −1): your head through its roof → onto the roof's top, still a front face (buildExact rewinds a mirror)", s?.how === "on-top" && Math.abs(s.y - 3.3) < 0.02, s);

for (const [scale, deck, climbs] of [[1.2, 0.85, true], [0.5, 0.45, false], [1, 0.45, true]] as [number, number, boolean][]) {
  clear(); fit("post", [box(1, 25, 1, 0, 12.5, 0)]); fit("deck", [box(12, deck, 12, 0, deck / 2, 0)], "exact");
  const Q = colliderProbes(C, THREE.Vector3, flat, colliderFor(scale));
  const d = findFreeSpot(Q.probe, { x: 0.1, y: 0, z: 0 }, Q);
  ok(`R23 inside a post sunk in a ${deck} m deck, scale ${scale} (its step ${(MOVER.body.step * scale).toFixed(2)} m): ${climbs ? "climbs onto the deck" : "won't climb it → null"}`,
    climbs ? d?.how === "nearby" && Math.abs(d.y - deck) < 0.02 : d === null, d);
}

clear();
done();
