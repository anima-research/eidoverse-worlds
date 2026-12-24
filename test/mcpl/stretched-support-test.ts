/**
 * A stretched thing holds a body up where it is drawn (a mirrored axis: where its size puts it, below).
 *
 * Run: bun test/mcpl/stretched-support-test.ts
 *
 * A thing's per-axis scale (scale3) stretches it along its own axes, as the
 * browser's applyScale does. The colliders' readers take one scale for all
 * three axes, so the door fits a stretched support at scale 1 with the stretch
 * in its own numbers: its box, its heightfield, its triangles. A thing lying
 * down is stretched along its own axes first and turned after. A mirrored axis
 * (a negative scale) is read as its size, as componentspec says physics does,
 * a mirror the same on every axis included. Each fixture carries the one-number
 * scale a record's transform gives beside its per-axis one (view.js tf: the
 * y axis's, when stretched), as the door receives it.
 *
 * Each case asks standOn for the ground just above where the stretched top is
 * drawn, so it answers that top or, if the stretch was lost, something lower.
 * An open door is held the same way: where its swing draws it, not where it was shut.
 */
import { WorldAgent } from "../../mcpl/agent.ts";
import { noWorldUrl } from "../harness/no-world.ts";
import { tryUntil } from "../gate/wait.ts";
import { registerSupport, registerSupportGrid, registerMeshSupport, removeSupport, standOn, inWorld, supportShape } from "../../mcpl/physics.ts";
import { boxMesh } from "../fixtures/two-storey-fixture.ts";
import { LIE_GRID, TOPGRID_VERSION } from "../../shared/support-class.js";

let failures = 0;
const check = (label: string, ok: boolean, detail?: string) => {
  console.log(ok ? `  \x1b[32m✓\x1b[0m ${label}` : `  \x1b[31m✗ ${label}${detail ? ` — ${detail}` : ""}\x1b[0m`);
  if (!ok) failures++;
};
const near = (a: number | null, b: number) => a !== null && Math.abs(a - b) < 0.02;
const flat = () => 0;
/** The ground standOn finds at (x, z) for a body whose feet are at y, in world W. */
const groundAt = (x: number, y: number, z: number) => inWorld("w", () => standOn({ x, y, z }, flat));
const HOLDER = "stretched-support-test";
const at = { position: [0, 0, 0], yaw: 0 };

console.log("data boxes");
{
  // a 2 × 1 × 2 box, stretched ×2 in height: drawn 2 m tall
  await registerSupport(HOLDER, "w/tall", [-1, 0, -1], [1, 1, 1], { ...at, scale: 2, scale3: [1, 2, 1] });
  const g = groundAt(0, 2.05, 0);
  check("a box stretched in height holds a body at its drawn top", near(g, 2), String(g));
  await removeSupport(HOLDER, "w/tall");
}
{
  // stretched ×3 in depth: its footprint reaches z = 3
  await registerSupport(HOLDER, "w/deep", [-1, 0, -1], [1, 1, 1], { ...at, scale: 1, scale3: [1, 1, 3] });
  const g = groundAt(0, 1.05, 2.5);
  check("a box stretched in depth holds a body over its drawn footprint", near(g, 1), String(g));
  await removeSupport(HOLDER, "w/deep");
}
{
  // mirrored in x and stretched ×2 in height
  await registerSupport(HOLDER, "w/mirror", [-1, 0, -1], [1, 1, 1], { ...at, scale: 2, scale3: [-1, 2, 1] });
  const g = groundAt(0, 2.05, 0);
  check("a mirrored, stretched box still holds a body, at its drawn top", near(g, 2), String(g));
  await removeSupport(HOLDER, "w/mirror");
}
{
  // mirrored in y alone, the same size on every axis: no stretch, and the one-number scale is −1
  await registerSupport(HOLDER, "w/flip", [-1, 0, -1], [1, 1, 1], { ...at, scale: -1, scale3: [1, -1, 1] });
  const g = groundAt(0, 1.05, 0);
  check("a box mirrored to the same size on every axis holds a body at its top", near(g, 1), String(g));
  await removeSupport(HOLDER, "w/flip");
  await registerSupport(HOLDER, "w/neg", [-1, 0, -1], [1, 1, 1], { ...at, scale: -1 });
  const g2 = groundAt(0, 1.05, 0);
  check("...and so does one whose one-number scale is −1", near(g2, 1), String(g2));
  await removeSupport(HOLDER, "w/neg");
}

console.log("heightfield");
const gridOf = (cell: (gx: number, gz: number) => number | null) => ({
  version: TOPGRID_VERSION, n: LIE_GRID, minXZ: [-1, -1], sizeXZ: [2, 2], lie: 0.2, certSpread: 0.01,
  cells: Array.from({ length: LIE_GRID * LIE_GRID }, (_, k) => cell(k % LIE_GRID, Math.floor(k / LIE_GRID))),
});
{
  // a 2 × 2 m grid whose tops are 0.5 on its −x half and 0.8 on its +x half, with one empty cell; stretched ×3 along x,
  // ×2 in height and ×1.5 along z, it is drawn 6 × 3 m, its tops at 1 and 1.6
  const HOLE = [18, 12];
  const grid = gridOf((gx, gz) => gx === HOLE[0] && gz === HOLE[1] ? null : gx < LIE_GRID / 2 ? 0.5 : 0.8);
  const ok = await registerSupportGrid(HOLDER, "w/grid", grid, { ...at, scale: 2, scale3: [3, 2, 1.5] });
  check("a stretched heightfield is fitted", ok === true);
  const right = groundAt(2.5, 1.65, 0), left = groundAt(-2.5, 1.05, 1.2);
  check("...and holds a body at its drawn cell tops, out along its stretched width", near(right, 1.6), String(right));
  check("...and across its stretched depth", near(left, 1), String(left));
  // the empty cell's middle, where it is drawn: [-3 + 18.5/24 × 6, -1.5 + 12.5/24 × 3]
  const hole = groundAt(-3 + (HOLE[0] + 0.5) / LIE_GRID * 6, 1.65, -1.5 + (HOLE[1] + 0.5) / LIE_GRID * 3);
  check("...and its empty cell holds nothing, where it is drawn", near(hole, 0), String(hole));
  await removeSupport(HOLDER, "w/grid");
}
{
  // every top at 0.5, under a one-number scale of −1: read as its size
  const ok = await registerSupportGrid(HOLDER, "w/grid-neg", gridOf(() => 0.5), { ...at, scale: -1 });
  const g = groundAt(0, 0.55, 0);
  check("a heightfield whose one-number scale is −1 is fitted at its size", ok === true && near(g, 0.5), `${ok} ${g}`);
  await removeSupport(HOLDER, "w/grid-neg");
}

console.log("triangles");
{
  const { pos, idx } = boxMesh([[-1, 0, -1, 1, 1, 1]]);
  const mesh = { positions: new Float32Array(pos), indices: new Uint32Array(idx) };
  // stretched ×3 along x and ×2 in height: drawn 6 m wide and 2 m tall
  const ok = await registerMeshSupport(HOLDER, "w/mesh", mesh, { ...at, scale: 2, scale3: [3, 2, 1], collide: "exact", model: "zz/box.glb" });
  const g = groundAt(2.5, 2.05, 0);
  check("a stretched mesh is fitted", ok === true);
  check("...and holds a body at its drawn top, out along its stretched width", near(g, 2), String(g));
  // the same model unstretched, beside it, still stands at its own height: the stretch stayed in its copy
  const ok2 = await registerMeshSupport(HOLDER, "w/mesh-plain", mesh, { position: [10, 0, 0], yaw: 0, scale: 1, collide: "exact", model: "zz/box.glb" });
  const g2 = groundAt(10, 1.05, 0);
  check("...and the same model unstretched stands at its own height", ok2 === true && near(g2, 1), String(g2));
  await removeSupport(HOLDER, "w/mesh");
  await removeSupport(HOLDER, "w/mesh-plain");
  // a one-number scale of −1: read as its size, not turned inside out below the ground
  const ok3 = await registerMeshSupport(HOLDER, "w/mesh-neg", mesh, { position: [20, 0, 0], yaw: 0, scale: -1, collide: "exact", model: "zz/box.glb" });
  const g3 = groundAt(20, 1.05, 0);
  check("a mesh whose one-number scale is −1 holds a body at its top", ok3 === true && near(g3, 1), `${ok3} ${g3}`);
  await removeSupport(HOLDER, "w/mesh-neg");
}

console.log("lying down");
{
  // A 2 × 0.5 × 1 box, stretched ×4 in depth (4 m along its own z), tipped forward a quarter turn about x: its own z
  // stands up, so it is drawn 4 m tall, from y −2 to 2. Stretched after the turn instead, the ×4 would land on what
  // is now its 0.5 m thickness.
  const ag: any = new WorldAgent({ name: "lier", world: "w", url: noWorldUrl() });
  const s = Math.SQRT1_2;
  ag.entities.set("log", { id: "log", model: "zz/log.glb", kind: "thing", pos: [0, 0, 0], yaw: 0, actor: "x", scale: 1, scale3: [1, 1, 4], q: [s, 0, 0, s] });
  ag.ground.geomFor = async () => ({ bbox: { min: [-1, 0, -0.5], max: [1, 0.5, 0.5], size: [2, 0.5, 1] } });
  ag.ground.meshFor = async () => null;
  await ag.ground.syncSupport("log");
  let g: number | null = null;
  await tryUntil("the ground under 0, 2.05, 0.25 reads 2 m", () => near(g = groundAt(0, 2.05, 0.25), 2), { ms: 500, step: 10 });
  check("a stretched thing lying down is stretched along its own axes, then turned", near(g, 2), String(g));
  ag.ground.dropSupport("log");
  // A stump whose box runs from its base (z 0) to 1 m along its own z, stretched ×4 and mirrored along that axis, tipped
  // back a quarter turn so its own z stands up. A mirrored axis is read as its size, as every support reads it, so it
  // stands 4 m tall from the ground; read signed, its 4 m would run below the ground instead.
  ag.ground.geomFor = async (model: string) => model === "zz/stump.glb"
    ? { bbox: { min: [-0.5, -0.5, 0], max: [0.5, 0.5, 1], size: [1, 1, 1] } }
    : { bbox: { min: [-1, 0, -0.5], max: [1, 0.5, 0.5], size: [2, 0.5, 1] } };
  ag.entities.set("stump", { id: "stump", model: "zz/stump.glb", kind: "thing", pos: [6, 0, 0], yaw: 0, actor: "x", scale: 1, scale3: [1, 1, -4], q: [-s, 0, 0, s] });
  await ag.ground.syncSupport("stump");
  let g2: number | null = null;
  await tryUntil("the ground under 6, 4.05, 0 reads 4 m", () => near(g2 = groundAt(6, 4.05, 0), 4), { ms: 500, step: 10 });
  check("...and one mirrored along its length stands at its size, as unmirrored", near(g2, 4), String(g2));
  ag.ground.dropSupport("stump");
  // unstretched: a 1 × 2 × 0.5 slab on its side lies along x in [18, 20], 1 m tall. Built from its position and yaw
  // alone it would stand as a 2 m column at its origin
  ag.ground.geomFor = async () => ({ bbox: { min: [-0.5, 0, -0.25], max: [0.5, 2, 0.25], size: [1, 2, 0.5] } });
  ag.entities.set("slab", { id: "slab", model: "zz/slab.glb", kind: "thing", pos: [20, 0.5, 0], yaw: 0, actor: "x", scale: 1, q: [0, 0, s, s] });
  await ag.ground.syncSupport("slab");
  let g3: number | null = null;
  await tryUntil("the ground under 19, 1.05, 0 reads 1 m", () => near(g3 = groundAt(19, 1.05, 0), 1), { ms: 500, step: 10 });
  check("an unstretched slab lying on its side holds a body at its true top (y 1)", near(g3, 1), String(g3));
  const ph = groundAt(20.3, 2.05, 0);
  check("...and nothing stands where its yaw alone would put a 2 m deck", near(ph, 0), String(ph));
  ag.ground.dropSupport("slab");
}

console.log("a summary's floors");
{
  // A 6 × 3 × 6 m building whose summary has one deck at 1.5 m, mirrored in x. A mirrored axis is its size, so the
  // building is room-scale and its deck holds a body; read signed, it was a 3 m pillar where its floor is.
  const ag: any = new WorldAgent({ name: "visitor", world: "w", url: noWorldUrl() });
  ag.entities.set("hall", { id: "hall", model: "zz/hall.glb", kind: "thing", pos: [30, 0, 0], yaw: 0, actor: "x", scale: 1, scale3: [-1, 1, 1] });
  ag.ground.geomFor = async () => ({ bbox: { min: [-3, 0, -3], max: [3, 3, 3], size: [6, 3, 6] }, topSurfaces: [{ x: [-3, 3], z: [-3, 3], y: 1.5, area: 36 }] });
  ag.ground.meshFor = async () => null;
  await ag.ground.syncSupport("hall");
  let g: number | null = null;
  await tryUntil("the ground under 32, 1.55, 2 reads 1.5 m", () => near(g = groundAt(32, 1.55, 2), 1.5), { ms: 500, step: 10 });
  check("a mirrored building's summary deck holds a body on its floor", near(g, 1.5), String(g));
  ag.ground.dropSupport("hall");
  // mirrored in height: its height is its size too, so it is still room-scale, and its deck holds
  ag.entities.set("hall2", { id: "hall2", model: "zz/hall.glb", kind: "thing", pos: [40, 0, 0], yaw: 0, actor: "x", scale: -1, scale3: [1, -1, 1] });
  await ag.ground.syncSupport("hall2");
  let g2: number | null = null;
  await tryUntil("the ground under 42, 1.55, 2 reads 1.5 m", () => near(g2 = groundAt(42, 1.55, 2), 1.5), { ms: 500, step: 10 });
  check("...and so does one mirrored in height", near(g2, 1.5), String(g2));
  ag.ground.dropSupport("hall2");
}
{
  // A rubble pile (2 × 0.4 × 2 m, its box top 0.4 m above cells at 0.15 m, lie 0.2 m) mirrored in height. Its lie is its
  // size, so it is uneven and gets its heightfield, never its box top, which floats a body over the rubble.
  const ag: any = new WorldAgent({ name: "visitor", world: "w", url: noWorldUrl() });
  const pile = (certSpread: number) => ({
    bbox: { min: [-1, 0, -1], max: [1, 0.4, 1], size: [2, 0.4, 2] }, lie: 0.2,
    topGrid: { ...gridOf(() => 0.15), certSpread },
  });
  ag.ground.meshFor = async () => null;
  ag.ground.geomFor = async () => pile(0.01);
  ag.entities.set("rubble", { id: "rubble", model: "zz/rubble.glb", kind: "thing", pos: [50, 0, 0], yaw: 0, actor: "x", scale: -1, scale3: [1, -1, 1] });
  await ag.ground.syncSupport("rubble");
  let g: number | null = null;
  await tryUntil("the ground under 50, 0.45, 0 reads 0.15 m", () => near(g = groundAt(50, 0.45, 0), 0.15), { ms: 500, step: 10 });
  check("rubble mirrored in height stands a body on its cells, not its box top", near(g, 0.15), String(g));
  ag.ground.dropSupport("rubble");
  // stretched ×2 in height and mirrored, a grid certified to 3 cm is 6 cm in the world, past the agreed 5 cm: abstain
  ag.ground.geomFor = async () => pile(0.03);
  ag.entities.set("rubble2", { id: "rubble2", model: "zz/rubble.glb", kind: "thing", pos: [60, 0, 0], yaw: 0, actor: "x", scale: -2, scale3: [1, -2, 1] });
  await ag.ground.syncSupport("rubble2");   // a heightfield is fitted before syncSupport returns, so its absence is final here
  const g2 = groundAt(60, 0.85, 0);
  check("...and one stretched past its certification in height abstains, as unmirrored", near(g2, 0), String(g2));
  ag.ground.dropSupport("rubble2");
}

console.log("an open door");
{
  // a 1 × 2 × 0.4 m door at x 80 hinged on its -X edge. Shut it spans x 79.5–80.5 at z 0; open a quarter turn about the
  // hinge it stands at (79.5, 0, -0.5) turned π/2, spanning x 79.3–79.7 and z -1–0, as the browser draws and fits it
  const ag: any = new WorldAgent({ name: "visitor", world: "w", url: noWorldUrl() });
  ag.ground.geomFor = async () => ({ bbox: { min: [-0.5, 0, -0.2], max: [0.5, 2, 0.2], size: [1, 2, 0.4] } });
  ag.ground.meshFor = async () => null;
  const door = (open: boolean) => ({ id: "door", model: "zz/door.glb", kind: "thing", pos: [80, 0, 0], yaw: 0, actor: "x", pivot: { pos: [-0.5, 0, 0] }, openable: { open, angle: Math.PI / 2 } });
  ag.entities.set("door", door(true));
  await ag.ground.syncSupport("door");
  let g: number | null = null;
  await tryUntil("the ground over the open leaf reads 2 m", () => near(g = groundAt(79.5, 2.05, -0.8), 2), { ms: 500, step: 10 });
  check("an open door's support stands where it swung to", near(g, 2), String(g));
  const was = groundAt(80.3, 2.05, 0);
  check("...and nothing stands where it was shut", near(was, 0), String(was));
  ag.ground.dropSupport("door");
  ag.entities.set("door", { ...door(true), openable: { open: true, angle: Math.PI / 2, part: "" } });
  await ag.ground.syncSupport("door");
  let gb: number | null = null;
  await tryUntil("the ground over the open leaf reads 2 m", () => near(gb = groundAt(79.5, 2.05, -0.8), 2), { ms: 500, step: 10 });
  const wasB = groundAt(80.3, 2.05, 0);
  check("an open door with an empty part name swings whole, as the browser reads it", near(gb, 2) && near(wasB, 0), `leaf ${gb}, shut spot ${wasB}`);
  ag.ground.dropSupport("door");
  ag.entities.set("door", door(false));
  await ag.ground.syncSupport("door");
  const shutFit = await tryUntil("the ground over the shut door reads 2 m", () => near(groundAt(80.3, 2.05, 0), 2), { ms: 500, step: 10 });
  const shutLeaf = groundAt(79.5, 2.05, -0.8);
  check("setup: the shut door's support stands where it is shut before it opens", !!shutFit && near(shutLeaf, 0), `shut spot ${groundAt(80.3, 2.05, 0)}, leaf ${shutLeaf}`);
  const prev = ag.entities.get("door");
  ag.entities.set("door", door(true));
  ag.onThingChange({ id: "door", what: "comp", comp: "openable" }, prev, true, "x", 0);
  let g2: number | null = null;
  await tryUntil("the ground over the opened leaf reads 2 m", () => near(g2 = groundAt(79.5, 2.05, -0.8), 2), { ms: 1000, step: 10 });
  const left = groundAt(80.3, 2.05, 0);
  check("a door opened while the agent watches moves its support with it", near(g2, 2) && near(left, 0), `leaf ${g2}, shut spot ${left}`);
  // its hinge moved to the +X edge, the open door stands at (80.5, 0, 0.5): x 80.3–80.7, z 0–1
  const hinged = ag.entities.get("door");
  ag.entities.set("door", { ...hinged, pivot: { pos: [0.5, 0, 0] } });
  ag.onThingChange({ id: "door", what: "comp", comp: "pivot" }, hinged, true, "x", 0);
  let g3: number | null = null;
  await tryUntil("the ground over the rehinged leaf reads 2 m", () => near(g3 = groundAt(80.5, 2.05, 0.8), 2), { ms: 1000, step: 10 });
  const old = groundAt(79.5, 2.05, -0.8);
  check("an open door whose hinge moves refits its support at the new swing", near(g3, 2) && near(old, 0), `new leaf ${g3}, old leaf ${old}`);
  // its pivot deleted, it turns about its origin: (80, 0, 0), x 79.8–80.2, z -0.5–0.5
  const rehinged = ag.entities.get("door");
  const { pivot: _gone, ...unpivoted } = rehinged;
  ag.entities.set("door", unpivoted);
  ag.onThingChange({ id: "door", what: "comp", comp: "pivot" }, rehinged, true, "x", 0);
  let g4: number | null = null;
  await tryUntil("the ground over the unpivoted leaf reads 2 m", () => near(g4 = groundAt(80, 2.05, 0.4), 2), { ms: 1000, step: 10 });
  const stale = groundAt(80.5, 2.05, 0.8);
  check("...and one whose pivot is deleted refits it about its origin", near(g4, 2) && near(stale, 0), `origin leaf ${g4}, last leaf ${stale}`);
  ag.ground.dropSupport("door");
}

console.log("a door built as an object with a part (shared/protocol/objects.js)");
{
  // the same 1 × 2 × 0.4 m leaf, now a part 0.5 m along the +X of an empty door (an object root) at its hinge (99.5, 0, 0): shut it spans
  // x 99.5–100.5 at z 0; open a quarter turn, x 99.3–99.7 and z -1–0, as the browser fits it into the door's collider
  const ag: any = new WorldAgent({ name: "visitor", world: "w", url: noWorldUrl() });
  ag.ground.geomFor = async () => ({ bbox: { min: [-0.5, 0, -0.2], max: [0.5, 2, 0.2], size: [1, 2, 0.4] } });
  ag.ground.meshFor = async () => null;
  const door = (open: boolean) => ({ id: "door", kind: "thing", pos: [99.5, 0, 0], yaw: 0, actor: "x", openable: { open, angle: Math.PI / 2 }, "object-root": {} });
  ag.entities.set("door", door(false));
  ag.entities.set("leaf", { id: "leaf", model: "zz/leaf.glb", kind: "thing", pos: [0, 0, 0], yaw: 0, actor: "x" });
  ag.mounts.set("leaf", { to: "door", offset: [0.5, 0, 0] });
  await ag.ground.syncSupport("leaf");
  let s0: number | null = null;
  await tryUntil("the ground over the shut leaf reads 2 m", () => near(s0 = groundAt(100.3, 2.05, 0), 2), { ms: 500, step: 10 });
  check("a part of an object has support of its own, where its object puts it", near(s0, 2), String(s0));
  const prev = ag.entities.get("door");
  ag.entities.set("door", door(true));
  ag.onThingChange({ id: "door", what: "comp", comp: "openable" }, prev, true, "x", 0);
  let s1: number | null = null;
  await tryUntil("the ground over the opened leaf reads 2 m", () => near(s1 = groundAt(99.5, 2.05, -0.8), 2), { ms: 1000, step: 10 });
  const left = groundAt(100.3, 2.05, 0);
  check("its object opened while the agent watches: the part's support swings with it", near(s1, 2) && near(left, 0), `leaf ${s1}, shut spot ${left}`);
  ag.ground.dropSupport("leaf");
  // the agent reads which is a part from the view it folds: the root is on the door
  ag.st = { ...(ag.st ?? {}), entities: { door: { pos: [99.5, 0, 0], yaw: 0, "object-root": {} }, leaf: { model: "zz/leaf.glb", pos: [0, 0, 0], parent: { to: "door", offset: [0.5, 0, 0], q: [0, 0, 0, 1] } } } };
  ag.reconcileFromFold();
  check("the agent tells a part from the view it folds: the leaf belongs to the door", ag.mounts.get("leaf")?.to === "door" && ag.isPart("leaf") && !ag.isPart("door"), JSON.stringify(ag.mounts.get("leaf")));
  ag.mounts.set("leaf", { to: "door", offset: [0.5, 0, 0] }); ag.entities.set("door", door(false)); await ag.ground.syncSupport("leaf");
  await tryUntil("the leaf, a part, holds a body up again", () => near(groundAt(100.3, 2.05, 0), 2), { ms: 500, step: 10 });
  // a root put on the leaf while the agent watches (the view's comp change): it is an object riding the door now
  const was = ag.entities.get("leaf"); ag.entities.set("leaf", { ...was, "object-root": {} });
  ag.onThingChange({ id: "leaf", what: "comp", comp: "object-root" }, was, true, "x", 0);
  await tryUntil("the leaf's own support is gone", () => supportShape("w/leaf") === null, { ms: 1000, step: 10 });
  check("a root put on the leaf while the agent watches: it is an object riding the door, so no support of its own", supportShape("w/leaf") === null && near(groundAt(99.5, 2.05, -0.8), 0) && near(groundAt(100.3, 2.05, 0), 0), String(supportShape("w/leaf")));
}

console.log("a change to what a thing belongs to, seen live (objects.js MEMBERSHIP), syncs the support under it");
{
  // the same door and leaf: the leaf a part, holding a body up; then the door's root taken off, and a socket put on the leaf
  // and taken off again, each arriving as the view's comp change
  const ag: any = new WorldAgent({ name: "visitor", world: "w", url: noWorldUrl() });
  ag.ground.geomFor = async () => ({ bbox: { min: [-0.5, 0, -0.2], max: [0.5, 2, 0.2], size: [1, 2, 0.4] } });
  ag.ground.meshFor = async () => null;
  const leafUp = () => near(groundAt(100.3, 2.05, 0), 2), leafGone = () => supportShape("w/leaf") === null && near(groundAt(100.3, 2.05, 0), 0);
  const setUp = async () => { ag.entities.set("door", { id: "door", kind: "thing", pos: [99.5, 0, 0], yaw: 0, actor: "x", "object-root": {} });
    ag.entities.set("leaf", { id: "leaf", model: "zz/leaf.glb", kind: "thing", pos: [0, 0, 0], yaw: 0, actor: "x" });
    ag.mounts.set("leaf", { to: "door", offset: [0.5, 0, 0] }); await ag.ground.syncSupport("leaf");
    return !!await tryUntil("the leaf, a part, holds a body up", leafUp, { ms: 500, step: 10 }); };
  const change = (id: string, comp: string, edit: (e: any) => any) => { const was = ag.entities.get(id); ag.entities.set(id, edit({ ...was })); ag.onThingChange({ id, what: "comp", comp }, was, true, "x", 0); };
  const ready1 = await setUp();
  change("door", "object-root", (e) => { delete e["object-root"]; return e; });
  const rootOff = !!await tryUntil("the leaf's support is gone with the door's root", leafGone, { ms: 1000, step: 10 });
  ag.ground.dropSupport("leaf"); const ready2 = await setUp();
  change("leaf", "socket", (e) => ({ ...e, socket: { name: "leaf" } }));
  const sockOn = !!await tryUntil("the leaf's support is gone once it is a socket", leafGone, { ms: 1000, step: 10 });
  change("leaf", "socket", (e) => { delete e.socket; return e; });
  const sockOff = !!await tryUntil("the leaf holds a body up again, a part once more", leafUp, { ms: 1000, step: 10 });
  check("MB1 live, a door's root taken off drops its leaf's support (the leaf is carried now, no part); a socket put on the leaf drops it, and taken off brings it back",
    ready1 && rootOff && ready2 && sockOn && sockOff, JSON.stringify({ ready1, rootOff, ready2, sockOn, sockOff }));
  ag.ground.dropSupport("leaf");
}

console.log("a part of an object follows when what carries that object moves");
{
  // a tray carries a lantern (an object of its own), and the lantern's glass is a part of it: the glass has support of its own,
  // and when the tray moves, or the lantern moves to another tray, the glass's support goes with it
  const ag: any = new WorldAgent({ name: "visitor", world: "w", url: noWorldUrl() });
  ag.ground.geomFor = async () => ({ bbox: { min: [-0.5, 0, -0.2], max: [0.5, 2, 0.2], size: [1, 2, 0.4] } });
  ag.ground.meshFor = async () => null;
  const tray = (x: number) => ({ id: "tray", kind: "thing", pos: [x, 0, 0], yaw: 0, actor: "x" });
  ag.entities.set("tray", tray(120)); ag.entities.set("tray2", { id: "tray2", kind: "thing", pos: [140, 0, 0], yaw: 0, actor: "x" });
  ag.entities.set("lantern", { id: "lantern", kind: "thing", pos: [0, 0, 0], yaw: 0, actor: "x", "object-root": {} });
  ag.entities.set("glass", { id: "glass", model: "zz/glass.glb", kind: "thing", pos: [0, 0, 0], yaw: 0, actor: "x" });
  ag.mounts.set("lantern", { to: "tray", offset: [0, 0, 0] }); ag.mounts.set("glass", { to: "lantern", offset: [0, 0, 0] });
  await ag.ground.syncSupport("glass");
  await tryUntil("the glass holds a body up on the first tray", () => near(groundAt(120.2, 2.05, 0), 2), { ms: 500, step: 10 });
  const prev = ag.entities.get("tray"); ag.entities.set("tray", tray(130));
  ag.onThingChange({ id: "tray", what: "pose" }, prev, true, "x", 0);
  let moved: number | null = null;
  await tryUntil("the glass's support moved with the tray", () => near(moved = groundAt(130.2, 2.05, 0), 2), { ms: 1000, step: 10 });
  check("the tray moved: the glass, a part of the lantern it carries, holds a body up where it went, and not where it was", near(moved, 2) && near(groundAt(120.2, 2.05, 0), 0), `there ${moved}, left ${groundAt(120.2, 2.05, 0)}`);
  ag.mounts.set("lantern", { to: "tray2", offset: [0, 0, 0] });
  ag.onThingChange({ id: "lantern", what: "parent" }, ag.entities.get("lantern"), true, "x", 0);
  let onto: number | null = null;
  await tryUntil("the glass's support moved with the lantern", () => near(onto = groundAt(140.2, 2.05, 0), 2), { ms: 1000, step: 10 });
  check("the lantern moved to another tray: the glass's support followed it", near(onto, 2) && near(groundAt(130.2, 2.05, 0), 0), `there ${onto}, left ${groundAt(130.2, 2.05, 0)}`);
  ag.ground.dropSupport("glass");
}

console.log(failures ? `\x1b[31m${failures} failed\x1b[0m` : "\x1b[32mall checks passed\x1b[0m");
process.exit(failures ? 1 : 0);
