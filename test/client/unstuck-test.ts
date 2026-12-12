// unstuck-test — where /unstuck puts a body (shared/unstuck.js findFreeSpot): its own rules on a fake resolver (U rows),
// then on the REAL resolver (client/lib/colliders.js) through colliderProbes, the glue the browser (controller.js
// unstickMe) and an agent's headless body (mcpl/physics.ts freeSpotFor) both use (R rows): exact meshes, structure
// floors, support grids, single-sided planes, thin plates, and what counts as inside a box, a mesh or a grid.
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
const { findFreeSpot, colliderProbes, RINGS, REACH } = await import("../../shared/unstuck.js");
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

const { check: ok, done } = suite("unstuck");
const unmoved = (s: any, p: { x: number; z: number }) => Math.abs(s.x - p.x) < 1e-9 && Math.abs(s.z - p.z) < 1e-9;
const plane = (w: number, y: number) => { const g = new THREE.PlaneGeometry(w, w); g.rotateX(-Math.PI / 2); g.translate(0, y, 0); return g; };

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


  const roof: Box = { x0: -5, x1: 5, z0: -5, z1: 5, bottom: 4, top: 5 };
  let s = findFreeSpot(makeProbe([roof]), { x: 1, y: 4.1, z: 1 });
  ok("U1 sunk deeper than a step into a roof → on top of it, where you stood across", s?.how === "on-top" && Math.abs(s.y - 5) < 1e-9 && unmoved(s, { x: 1, z: 1 }), s);

  s = findFreeSpot(makeProbe([{ x0: -5, x1: 5, z0: -5, z1: 5, bottom: 2.2, top: 2.5 }]), { x: 0, y: 0, z: 0 });
  ok("U3 walled in under a roof, but nothing holds you → left alone, not lifted onto the roof", s?.how === "free" && s.y === 0, s);

  const storeys: Box[] = [{ x0: -5, x1: 5, z0: -5, z1: 5, bottom: 1, top: 2.8 }, { x0: -5, x1: 5, z0: -5, z1: 5, bottom: 5.4, top: 5.6 }];
  s = findFreeSpot(makeProbe(storeys), { x: 0, y: 1.5, z: 0 });
  ok("U4 caught inside the lower of two slabs → onto the NEAREST top (2.8), not the one above it", s?.how === "on-top" && Math.abs(s.y - 2.8) < 1e-9, s);

  s = findFreeSpot(makeProbe([{ x0: -6, x1: 6, z0: -6, z1: 6, bottom: 0, top: 30 }]), { x: 0, y: 0, z: 0 });
  ok(`U9 the nearby search ends at the last ring (${RINGS.at(-1)} m, the authority's one-step walk): inside a 12 m block → null`, s === null, s);

  s = findFreeSpot(makeProbe([{ x0: -9, x1: 9, z0: -9, z1: 9, bottom: 1, top: 6.5 }]), { x: 0, y: 2, z: 0 });
  ok(`U10 a top more than REACH (${REACH} m) up isn't taken: caught inside a block whose top is 4.5 m up, nothing near → null`, s === null, s);

  s = findFreeSpot(makeProbe([storeys[0], { x0: -5, x1: 5, z0: -5, z1: 5, bottom: 4.4, top: 4.6 }]), { x: 0, y: 1.5, z: 0 }, { room: (_x, y) => y > 3 });
  ok("U13 a top with no room on it is skipped (room is asked at each top): 2.8 refused, 4.6 taken", s?.how === "on-top" && Math.abs(s.y - 4.6) < 1e-9, s);

  const lowRoof = makeProbe([{ x0: -5, x1: 5, z0: -5, z1: 5, bottom: 2.2, top: 2.5 }]);
  s = findFreeSpot(lowRoof, { x: 0, y: 0, z: 0 }, { inside: (_x, y) => y < 1, room: (_x, y) => y > 1 });
  ok("U14 inside something where you stand: the search runs (onto the roof over you)", s?.how === "on-top" && Math.abs(s.y - 2.5) < 1e-9, s);
  s = findFreeSpot(lowRoof, { x: 0, y: 0, z: 0 }, { inside: () => false, room: (_x, y) => y > 1 });
  ok("U14b no room over your head alone (a low lintel) isn't stuck: the walker lets you stand, so you stay", s?.how === "free" && s.y === 0, s);

  s = findFreeSpot(makeProbe([{ x0: -0.6, x1: 0.6, z0: -0.6, z1: 0.6, bottom: 2.5, top: 3 }, { x0: -0.5, x1: 0.5, z0: -0.5, z1: 0.5, bottom: 3, top: 40 }]), { x: 0.1, y: 3, z: 0 });
  ok("U15 'nearby' stays within a step of your height: inside a post on a small deck 3 m up, every spot off the deck is a fall → null", s === null, s);

  s = findFreeSpot(makeProbe([], 1), { x: 0, y: 0.5, z: 0 });
  ok("U16 feet below the ground (half a metre into it) aren't free → sideways to the nearest spot standing on it ('nearby', a step up)", s?.how === "nearby" && Math.abs(s.y - 1) < 1e-9, s);

  s = findFreeSpot(makeProbe([]), { x: 0, y: 2, z: 0 });
  ok("U17 a body hanging 2 m over the ground isn't standing: not 'free'", s?.how !== "free", s);

  s = findFreeSpot(makeProbe([{ x0: 0, x1: 2, z0: -2, z1: 2, bottom: 0, top: 3 }]), { x: -0.25, y: 0, z: 0 });
  ok("U18 a body the wall shoves even 7 cm isn't free → the nearest spot that isn't shoved", s?.how === "nearby", s);

  s = findFreeSpot(makeProbe([{ x0: -9, x1: 9, z0: -9, z1: 9, bottom: 0, top: 0.85 }, { x0: -0.5, x1: 0.5, z0: -0.5, z1: 0.5, bottom: 0, top: 40 }]), { x: 0.1, y: 0, z: 0 });
  ok("U19 'nearby' climbs no more than a step: inside a post sunk in a deck 0.85 m high (a step is 0.8), the deck all round is too high → null", s === null, s);
}

for (const thick of [0.3, 0.6, 1.2]) {
  clear(); const e = fit("temple", temple(thick), "exact");
  const s = find({ x: 1, y: 2, z: 1 });
  ok(`R1 exact temple, roof 3..${3 + thick}: your head through the roof → on-top, onto its TOP (not its underside) where you stood across, and the walk resolve agrees`,
    !!e.exact && s?.how === "on-top" && unmoved(s, { x: 1, z: 1 }) && Math.abs(s.y - (3 + thick)) < 0.02 && Math.abs(walkGround(s) - s.y) < 0.02, { exact: !!e.exact, s, walk: s && walkGround(s) });
}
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
  ["a box lintel at 2.0 m, a 1.2-scale body", 1.2, () => C.fitSupportBox("lintel", [-1, 0, -0.2], [1, 0.3, 0.2], { position: [0, 2.0, 0] })],
];
for (const [what, scale, build] of lintels) {
  clear(); build(); const Q = colliderProbes(C, THREE.Vector3, flat, colliderFor(scale));
  const d = findFreeSpot(Q.probe, { x: 0, y: 0, z: 0 }, Q);
  ok(`R17 standing under ${what}: the walker lets you stand there, so /unstuck leaves you (no lift onto the wall)`, d?.how === "free" && d.y === 0, d);
}

clear(); { const m = new THREE.Mesh(box(6, 2.5, 6, 0, 3.25, 0), undefined); const root = new THREE.Group(); m.scale.set(-1, 1, 1); root.add(m); root.updateMatrixWorld(true);
  C.fitCollider("mslab", root, { collide: "exact" }); C.reindexCollider("mslab"); }
s = find({ x: 0, y: 2, z: 0 });
ok("R18b caught inside a mirrored exact slab (2..4.5) → still inside: on-top at 4.5", s?.how === "on-top" && Math.abs(s.y - 4.5) < 0.02, s);

clear(); { const g = new THREE.PlaneGeometry(9, 9); g.rotateX(Math.PI / 2); g.translate(0, 3, 0); fit("ceil", [g, box(0.2, 0.2, 0.2, 4, 0.1, 4)], "exact"); }
s = find({ x: 0, y: 3, z: 0 });
ok("R19 standing on a down-facing plane (a ceiling used as a roof) → left alone: a lone plane has no inside", s?.how === "free" && Math.abs(s.y - 3) < 1e-6, s);

clear(); fit("ridge", [box(6, 2.5, 6, 0, 3.25, 0), box(6, 1, 0.6, 0, 4.4, 0)], "exact");
s = find({ x: 0, y: 2, z: 0 });
ok("R20 caught inside a slab with a ridge beam sunk into it from above (one mesh): still inside → onto the beam's top", s?.how === "on-top" && Math.abs(s.y - 4.9) < 0.02, s);

clear(); fit("hall", [box(1.2, 3, 6, 0, 1.5, 0), box(6, 0.3, 6, 2, 3.1, 0)], "exact");
s = find({ x: 0, y: 0, z: 0 });
ok("R21 deep in a thick exact wall whose roof rests 5 cm into its top → inside → onto the roof", s?.how === "on-top" && Math.abs(s.y - 3.25) < 0.02, s);

const openBottom = (w: number, h: number, d: number, cy: number) => { const g = new THREE.BoxGeometry(w, h, d); g.translate(0, cy, 0); const n = g.toNonIndexed(); const p = n.getAttribute("position"); const keep: number[] = [];
  const bottom = cy - h / 2; for (let t = 0; t < p.count; t += 3) { if ([0, 1, 2].every((k) => Math.abs(p.getY(t + k) - bottom) < 1e-6)) continue; for (let k = 0; k < 3; k++) keep.push(p.getX(t + k), p.getY(t + k), p.getZ(t + k)); }
  const ng = new THREE.BufferGeometry(); ng.setAttribute("position", new THREE.Float32BufferAttribute(keep, 3)); return ng; };
clear(); fit("shed", [openBottom(4, 3, 4, 1.5)], "exact");
s = find({ x: 0, y: 0, z: 0 });
ok("R22 standing inside a floorless shed (a shell with no bottom face) → left alone: with no face under you a mesh has no inside", s?.how === "free" && s.y === 0, s);

clear(); fit("cross", [box(6, 2.5, 6, 0, 3.25, 0), box(6, 1, 0.6, 0, 4.4, 0), box(0.6, 0.6, 6, 1, 2.3, 0)], "exact");
s = find({ x: 0, y: 2, z: 0 });
ok("R24 inside a slab with a beam sunk from above and another beside you (only four of six rays meet a back) → still inside", s?.how === "on-top", s);

for (const [scale, deck, climbs] of [[1.2, 0.85, true], [0.5, 0.45, false], [1, 0.45, true]] as [number, number, boolean][]) {
  clear(); fit("post", [box(1, 25, 1, 0, 12.5, 0)]); fit("deck", [box(12, deck, 12, 0, deck / 2, 0)], "exact");
  const Q = colliderProbes(C, THREE.Vector3, flat, colliderFor(scale));
  const d = findFreeSpot(Q.probe, { x: 0.1, y: 0, z: 0 }, Q);
  ok(`R23 inside a post sunk in a ${deck} m deck, scale ${scale} (its step ${(MOVER.body.step * scale).toFixed(2)} m): ${climbs ? "climbs onto the deck" : "won't climb it → null"}`,
    climbs ? d?.how === "nearby" && Math.abs(d.y - deck) < 0.02 : d === null, d);
}

clear(); fit("deck", [box(8, 2.5, 8, 0, 3.25, 0), box(0.3, 7, 6, -2, 3.5, 0), box(0.3, 7, 6, 2, 3.5, 0), box(6, 7, 0.3, 0, 3.5, -2), box(6, 7, 0.3, 0, 3.5, 2)], "exact");
s = find({ x: 0, y: 2, z: 0 });
ok("R25 caught inside a floor slab with four walls running through it (one mesh) → still inside: onto the slab's top", s?.how === "on-top" && Math.abs(s.y - 4.5) < 0.02, s);

const shell = (drop: (ys: number[], xs: number[], zs: number[]) => boolean) => { const n = box(4, 2, 4, 0, 1, 0).toNonIndexed(); const p = n.getAttribute("position"); const keep: number[] = [];
  for (let t = 0; t < p.count; t += 3) { const xs = [0, 1, 2].map((k) => p.getX(t + k)), ys = [0, 1, 2].map((k) => p.getY(t + k)), zs = [0, 1, 2].map((k) => p.getZ(t + k)); if (drop(ys, xs, zs)) continue; for (let k = 0; k < 3; k++) keep.push(xs[k], ys[k], zs[k]); }
  const g = new THREE.BufferGeometry(); g.setAttribute("position", new THREE.Float32BufferAttribute(keep, 3)); return g; };
const at = (a: number[], v: number) => a.every((q) => Math.abs(q - v) < 1e-6);
clear(); fit("tray", [shell((ys) => at(ys, 2))], "exact");
s = find({ x: 0, y: 0, z: 0 });
ok("R26 standing on the floor of a roofless single-shell room (its top face deleted, normals out) → left alone", s?.how === "free" && s.y === 0, s);
clear(); fit("tray", [shell((ys, xs, zs) => at(ys, 2) || at(xs, 2) || at(zs, 2))], "exact");
s = find({ x: 0, y: 0, z: 0 });
ok("R27 standing in a corner nook (a single-shell floor and two walls) → left alone", s?.how === "free" && s.y === 0, s);
clear(); fit("tray", [shell((ys, xs, zs) => at(ys, 2) || at(xs, 2) || at(zs, 2)), (() => { const g = new THREE.BufferGeometry(); g.setAttribute("position", box(6, 0.3, 6, 0, 2.65, 0).toNonIndexed().getAttribute("position")); return g; })()], "exact");
s = find({ x: 0, y: 0, z: 0 });
ok("R27b the same nook under a canopy (a closed slab at 2.5 m): three rays meet backs, the one up a front → left alone", s?.how === "free" && s.y === 0, s);

clear();
done();
