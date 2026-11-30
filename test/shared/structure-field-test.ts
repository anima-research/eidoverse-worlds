// shared/structure.js — the griddled-building planner, tested headless.
//
//   bun test/shared/structure-field-test.ts
//
// The load-bearing claims:
//  - walls on EDGES cannot be double-counted: one wall between two rooms;
//  - rooms are DERIVED by flood fill, and a wall stops the fill;
//  - a DOOR DOES NOT MERGE two rooms (Sims semantics) — only an absent wall does;
//  - an aperture is a hole made of ABSENT boxes (a door's or arch's walkable, a window's above its sill; a
//    diagonal wall opens for a door or arch only) with no change to the movement solver, and one aperture's own boxes never overlap
//    each other (wallBoxes; across the whole plan, corners and diagonal steps do overlap);
//  - portals resolve to the two rooms they join, null meaning outdoors;
//  - the planner is pure, deterministic and TOTAL — malformed data yields the plan
//    of what is valid in it (junk dimensions fall back), never a throw (house rule 3, one layer down).

import {
  planStructure, normalize, wallBoxes, deriveRooms, derivePortals, roomAt, levelAt,
  edgeCells, edgeBetween, edgeKey, cellKey, APERTURES, GRID_DEFAULTS,
  describeHere, describeStructure, localizePoint, levelParts, TRIM, cornerFills, wallRuns, wallPolylines, sweepProfile, wallProfile, levelSweeps, capProfile, clipProfileV, refineProfile, makeShader, diagOf, halfTriangle, triPrism, halfFloored, segmentEnds, nodeAtPoint, nodeGraph, cellNodes, prepareRouteLocal, ROUTE_STEP_METRES,
} from "../../shared/structure.js";
import { suite } from "../gate/suite.ts";
// The router as the agent calls it: a terrain walk at height y, or a walk on one identified floor.
const onTerrain = (plan: any, y = 0) => prepareRouteLocal(plan, { kind: "terrain", heightAt: () => y, step: ROUTE_STEP_METRES });
const onFloor = (plan: any, level: number) => prepareRouteLocal(plan, { kind: "floor", level, height: plan.levels[level].y, step: ROUTE_STEP_METRES });
const routeLocal = (plan: any, fx: number, fz: number, tx: number, tz: number, y = 0) => {
  const r = onTerrain(plan, y).route(fx, fz, tx, tz); return r.kind === "blocked" ? null : r.points;
};

const S = suite("structure-field");
const check = (name: string, ok: unknown, detail?: unknown) => S.check(name, ok, detail);

console.log(`\nstructure_field — the griddled-building planner\n`);

// A two-room house, 4×2 cells, split down the middle by a wall with a door,
// and a window in room A's north wall.
//
//        x=0   1   2   3   4
//   z=0   ┌───┬───╥───┬───┐
//         │ A   A ║ B   B │
//   z=1   │       ║       │      ║ = the dividing wall (door at z=0..1)
//         │ A   A ║ B   B │      ─ │ = exterior
//   z=2   └───┴───╨───┴───┘
const HOUSE = {
  labels: { "0,0": "kitchen", "2,0": "hall" },
  levels: [{
    y: 0,
    tiles: [
      [0, 0], [1, 0], [2, 0], [3, 0],
      [0, 1], [1, 1], [2, 1], [3, 1],
    ],
    walls: [
      // north (z=0) and south (z=2) runs
      [0, 0, 0], [0, 1, 0], [0, 2, 0], [0, 3, 0],
      [0, 0, 2], [0, 1, 2], [0, 2, 2], [0, 3, 2],
      // west (x=0) and east (x=4) runs
      [1, 0, 0], [1, 0, 1],
      [1, 4, 0], [1, 4, 1],
      // the dividing wall at x=2
      [1, 2, 0], [1, 2, 1],
    ],
    apertures: [
      [1, 2, 0, "door"],      // between the two rooms
      [0, 0, 0, "window"],    // room A's north wall, to the outside
    ],
  }],
};

// 1. edge algebra is canonical — one name per edge, and it inverts
{
  check("an X-edge separates north from south",
    JSON.stringify(edgeCells(0, 3, 5)) === JSON.stringify([[3, 4], [3, 5]]));
  check("a Z-edge separates west from east",
    JSON.stringify(edgeCells(1, 3, 5)) === JSON.stringify([[2, 5], [3, 5]]));
  // the same pair of cells names the SAME edge from either direction — this is
  // what makes double-counting structurally impossible rather than merely
  // avoided by a de-dup pass
  const ab = edgeBetween(1, 0, 1, 1)!;
  const ba = edgeBetween(1, 1, 1, 0)!;
  check("edgeBetween is symmetric", edgeKey(ab[0], ab[1], ab[2]) === edgeKey(ba[0], ba[1], ba[2]),
    `${edgeKey(ab[0], ab[1], ab[2])} vs ${edgeKey(ba[0], ba[1], ba[2])}`);
  check("non-neighbours share no edge", edgeBetween(0, 0, 2, 2) === null);
  const [axis, ex, ez] = edgeBetween(1, 0, 2, 0)!;
  check("edgeBetween inverts edgeCells",
    JSON.stringify(edgeCells(axis, ex, ez).sort()) === JSON.stringify([[1, 0], [2, 0]].sort()));
}

// 2. the shared wall is ONE wall
{
  const g = normalize(HOUSE);
  check("14 walls, not 16 (the divider is shared)", g.levels[0].walls.size === 14,
    `got ${g.levels[0].walls.size}`);
  check("8 floor cells", g.levels[0].tiles.size === 8);
}

// 3. rooms are derived, and the wall stops the fill
{
  const plan = planStructure(HOUSE);
  const rooms = plan.levels[0].rooms;
  check("two rooms", rooms.length === 2, `got ${rooms.length}`);
  check("four cells each", rooms.every((r) => r.cells.length === 4));
  check("area is metric", rooms[0].area === 4, `got ${rooms[0].area}`);
  check("labels come through", rooms.map((r) => r.label).sort().join() === "hall,kitchen",
    rooms.map((r) => r.label).join());
}

// 4. A DOOR DOES NOT MERGE ROOMS — remove the wall and they become one
{
  const noDivider = structuredClone(HOUSE);
  noDivider.levels[0].walls = noDivider.levels[0].walls.filter(
    (w) => !(w[0] === 1 && w[1] === 2));
  noDivider.levels[0].apertures = [[0, 0, 0, "window"]];
  const merged = planStructure(noDivider).levels[0].rooms;
  check("absent wall merges the rooms", merged.length === 1 && merged[0].cells.length === 8,
    `${merged.length} rooms`);
  // ...while the doored version stays two. The door is a hole in a wall, and a
  // wall is what a room is made of.
  check("a door leaves them separate", planStructure(HOUSE).levels[0].rooms.length === 2);
}

// 5. portals resolve to the rooms they join; outdoors is null
{
  const plan = planStructure(HOUSE);
  const { rooms, portals } = plan.levels[0];
  const byId = Object.fromEntries(rooms.map((r) => [r.id, r.label]));
  check("two portals", portals.length === 2, `got ${portals.length}`);
  const door = portals.find((p) => p.kind === "door")!;
  const win = portals.find((p) => p.kind === "window")!;
  check("the door joins kitchen and hall",
    door.between.map((id) => (id ? byId[id] : "outside")).sort().join() === "hall,kitchen",
    door.between.map((id) => (id ? byId[id] : "outside")).join());
  check("the window faces outdoors",
    win.between.includes(null) && win.between.some((id) => id && byId[id] === "kitchen"),
    JSON.stringify(win.between));
}

// 6. aperture decomposition: a door is a hole you can walk through
{
  const g = normalize(HOUSE);
  const edge = g.levels[0].walls.get(edgeKey(1, 2, 0))!;
  const solid = wallBoxes(edge, null, g, 0);
  const doored = wallBoxes(edge, "door", g, 0);
  const windowed = wallBoxes(edge, "window", g, 0);
  check("a plain wall is one box", solid.length === 1);
  check("a door is a lintel alone — no sill, no jambs", doored.length === 1
    && doored[0].kind === "lintel", doored.map((b) => b.kind).join());
  check("a window has a sill AND a lintel", windowed.length === 2
    && windowed.some((b) => b.kind === "sill")
    && windowed.some((b) => b.kind === "lintel"), windowed.map((b) => b.kind).join());
  // No box may be thinner than a body can be ejected through. This is the
  // regression that killed side jambs: a 5cm sliver ejects a 32cm body
  // sideways ALONG the wall, so it slides through the opening.
  const SLIVER = 0.32;
  const thin = [...doored, ...windowed].filter(
    (b) => Math.min(b.x1 - b.x0, b.z1 - b.z0) < g.wallT - 1e-9
        || (b.x1 - b.x0 < SLIVER && b.z1 - b.z0 < SLIVER));
  check("no aperture box is a body-thin sliver", thin.length === 0,
    thin.map((b) => `${b.kind} ${(b.x1 - b.x0).toFixed(2)}×${(b.z1 - b.z0).toFixed(2)}`).join(", "));
  check("apertures span the full segment",
    doored.every((b) => Math.abs((b.z1 - b.z0) - g.tile) < 1e-9));

  const inside = (b: any, x: number, y: number, z: number) =>
    x > b.x0 && x < b.x1 && y > b.y0 && y < b.y1 && z > b.z0 && z < b.z1;
  // The doorway itself: mid-segment, at chest height. Absent from every box —
  // which is precisely why the movement solver needs no concept of a hole.
  check("the doorway is empty at body height",
    !doored.some((b) => inside(b, 2.0, 1.0, 0.5)));
  check("the lintel above it is solid",
    doored.filter((b) => inside(b, 2.0, 2.5, 0.5)).length === 1);
  check("a plain wall IS solid at body height",
    solid.filter((b) => inside(b, 2.0, 1.0, 0.5)).length === 1);
  check("a window is glassless-open at eye height",
    !windowed.some((b) => inside(b, 2.0, 1.5, 0.5)));
  check("but solid below the sill",
    windowed.filter((b) => inside(b, 2.0, 0.4, 0.5)).length === 1);

  // Non-overlap: the partition is exact, so no two boxes share volume (every
  // pair is tested): a sliver from bad arithmetic would show up as a
  // double-count long before it showed up as a visible seam.
  for (const set of [doored, windowed]) {
    let overlaps = 0;
    for (let i = 0; i < set.length; i++) {
      for (let j = i + 1; j < set.length; j++) {
        const a = set[i], b = set[j];
        if (a.x0 < b.x1 && b.x0 < a.x1 && a.y0 < b.y1 && b.y0 < a.y1 && a.z0 < b.z1 && b.z0 < a.z1) overlaps++;
      }
    }
    check(`${set === doored ? "door" : "window"} boxes never overlap`, overlaps === 0, `${overlaps} pairs`);
  }
}

// 7. wall thickness straddles the edge; the foundation rests ON the ground
{
  const g = normalize(HOUSE);
  const edge = g.levels[0].walls.get(edgeKey(1, 2, 0))!;
  const [b] = wallBoxes(edge, null, g, 0);
  check("wall straddles its edge line",
    Math.abs((b.x0 + b.x1) / 2 - 2.0) < 1e-9 && Math.abs((b.x1 - b.x0) - g.wallT) < 1e-9,
    `centre ${(b.x0 + b.x1) / 2}, thickness ${b.x1 - b.x0}`);
  const plan = planStructure(HOUSE);
  const slab = plan.boxes.find((x) => x.kind === "floor")!;
  const walk = plan.levels[0].y;

  // THE Z-FIGHT REGRESSION. A level-0 floor whose top sits at y=0 is exactly
  // coplanar with terrain of height 0, and the whole floor shimmers. The slab
  // must rest ON its level's base and put its top ABOVE it — then no floor is
  // coplanar with ground at its own base (terrain as high as the slab's top still is).
  check("the foundation rests on the level base, top above it",
    slab.y0 === 0 && slab.y1 === g.slabT, `${slab.y0}..${slab.y1}`);
  check("the walk surface is the slab's top, never the ground plane",
    walk === g.slabT && walk > 0, `walk=${walk}`);
  check("walls rise FROM the walk surface, not from the base",
    plan.boxes.filter((x) => x.kind === "wall").every((x) => x.y0 === walk && x.y1 === walk + g.wallH),
    `${b.y0}..${b.y1} vs walk ${walk}`);
}

// 8. box census — geometry and collision come from one decomposition
{
  const plan = planStructure(HOUSE);
  const n = (k: string) => plan.boxes.filter((b) => b.kind === k).length;
  // 8 floors + 5 wall RUNS + 4 corner fills + 1 door lintel + (window sill + lintel).
  // Collinear segments merge: the 12 solid segments are 5 stretches of wall,
  // which is what they are in the world. Fewer boxes, no interior seams, and a
  // skirting that is one board instead of several that happen to abut.
  check("20 boxes total", plan.boxes.length === 20, `got ${plan.boxes.length}`);
  check("8 floor slabs", n("floor") === 8, `got ${n("floor")}`);
  check("12 solid segments merge to 5 runs", n("wall") === 5, `got ${n("wall")}`);
  check("4 corners get their own quadrant fill", n("corner") === 4, `got ${n("corner")}`);
  check("no jambs anywhere", n("jamb") === 0, `got ${n("jamb")}`);
  check("2 lintels, 1 sill", n("lintel") === 2 && n("sill") === 1,
    `${n("lintel")} lintels, ${n("sill")} sills`);

  // the merge is a property of the RUN grouping, asserted directly so a
  // regression reads as "runs broke" rather than as a mysterious box count
  const g2 = normalize(HOUSE);
  const runs = wallRuns(g2.levels[0], g2);
  check("the south wall is one run of four", runs.some((r) => r.axis === 0
    && r.cross === 2 && r.lo === 0 && r.hi === 3), JSON.stringify(runs));
  check("the window breaks the north wall into one run of three",
    runs.some((r) => r.axis === 0 && r.cross === 0 && r.lo === 1 && r.hi === 3));
  check("an apertured segment is never inside a run",
    !runs.some((r) => r.axis === 0 && r.cross === 0 && r.lo === 0));
}

// 9. roomAt — "which room am I in" is a lookup, not a geometric query
{
  const plan = planStructure(HOUSE);
  check("a point in room A finds the kitchen", roomAt(plan, 0.5, 0.5)?.label === "kitchen");
  check("a point in room B finds the hall", roomAt(plan, 2.5, 0.5)?.label === "hall");
  check("a point outside finds nothing", roomAt(plan, -3, -3) === null);
  check("a point near the far corner floors into the hall", roomAt(plan, 3.9, 1.9)?.label === "hall");
  check("negative coords floor correctly (-0.5 is cell -1, not 0)", roomAt(plan, -0.5, 0.5) === null);
}

// 10. determinism — same log, same house, for every agent standing in it
{
  const a = JSON.stringify(planStructure(HOUSE).levels[0].rooms);
  const b = JSON.stringify(planStructure(structuredClone(HOUSE)).levels[0].rooms);
  check("room derivation is deterministic", a === b);
  // and independent of the order the cells were authored in
  const shuffled = structuredClone(HOUSE);
  shuffled.levels[0].tiles.reverse();
  shuffled.levels[0].walls.reverse();
  const c = JSON.stringify(planStructure(shuffled).levels[0].rooms);
  check("room ids don't depend on author order", a === c);
}

// 11. totality — a broken house plans what is valid in it, never a thrown fold
{
  const bad: any[] = [
    null, undefined, 42, "house", [],
    { levels: "nope" },
    { levels: [null, 7] },
    { levels: [{ tiles: [[0.5, 1], ["a", "b"], null], walls: [[9, 0, 0]] }] },
    { tile: -1, wallH: 0, levels: [{ tiles: [[0, 0]] }] },
  ];
  let threw = 0, boxes = 0;
  for (const d of bad) {
    try { const p = planStructure(d); boxes += p.boxes.length; } catch { threw++; }
  }
  check("no malformed payload throws", threw === 0, `${threw} threw`);
  // the last case has one VALID tile and junk dimensions — dimensions fall back
  // to defaults, so it draws exactly its one slab
  check("junk yields near-nothing", boxes === 1, `${boxes} boxes`);
  check("bad dimensions fall back to the contract",
    normalize({ tile: -1, wallH: 0 }).tile === GRID_DEFAULTS.tile);
}

// 12. an aperture with no wall to sit in is dropped, not drawn
{
  const orphan = { levels: [{ tiles: [[0, 0]], walls: [], apertures: [[0, 0, 0, "door"]] }] };
  const plan = planStructure(orphan);
  check("orphan aperture makes no portal", plan.levels[0].portals.length === 0);
  check("orphan aperture makes no boxes", plan.boxes.filter((b) => b.kind !== "floor").length === 0);
  const unknown = { levels: [{ tiles: [[0, 0]], walls: [[0, 0, 0]], apertures: [[0, 0, 0, "portcullis"]] }] };
  check("unknown aperture kind is ignored, wall stays whole",
    planStructure(unknown).boxes.filter((b) => b.kind === "wall").length === 1);
}

// 13a. multi-storey perception and routing (ew#140) — the storey a body stands
// on must be the storey the describer and the router reason about. Both bugs
// only show with two levels: cell keys are x,z, so a first-match level lookup
// always answers with the ground floor.
{
  // Identical footprints. Ground: kitchen|hall with a door in the divider.
  // Upstairs: the same divider with NO aperture — two sealed rooms.
  const TWO = structuredClone(HOUSE) as typeof HOUSE & { levels: any[] };
  const up = structuredClone(HOUSE.levels[0]) as any;
  up.y = 3; up.apertures = [];
  TWO.levels.push(up);
  const plan = planStructure(TWO);
  check("two storeys planned", plan.levels.length === 2, String(plan.levels.length));
  const upY = plan.levels[1].y + 0.1;
  const ground = describeHere(plan, 0.5, 0.5, 0.1)!;
  check("ground floor kitchen has its door", /a door on its east to hall/.test(ground), ground);
  const upstairs = describeHere(plan, 0.5, 0.5, upY)!;
  check("upstairs kitchen is sealed — it must NOT report the ground floor's door",
    /This room has no doors out, and it is sealed/.test(upstairs) && !/door on its east/.test(upstairs), upstairs);

  // The other direction: open-plan ground, upstairs divided with the door at
  // the SOUTH end. Upstairs must say it has a door, not that it is sealed …
  const OPEN = structuredClone(HOUSE) as any;
  OPEN.levels[0].walls = OPEN.levels[0].walls.filter(([a, x]: number[]) => !(a === 1 && x === 2));
  OPEN.levels[0].apertures = [[0, 0, 0, "window"]];
  const upper = structuredClone(HOUSE.levels[0]) as any;
  upper.y = 3; upper.apertures = [[1, 2, 1, "door"]];
  OPEN.levels.push(upper);
  const plan2 = planStructure(OPEN);
  const upY2 = plan2.levels[1].y + 0.1;
  const up2 = describeHere(plan2, 0.5, 0.5, upY2)!;
  check("upstairs room with a south door is not reported sealed", /a door on its east/.test(up2), up2);
  // … and the router must detour through that door instead of walking the
  // ground floor's open plan straight through the upstairs wall.
  const groundRoute = routeLocal(plan2, 0.5, 0.5, 3.5, 0.5, 0.1)!;
  check("open-plan ground floor routes straight", groundRoute.length === 2, JSON.stringify(groundRoute));
  const upRoute = routeLocal(plan2, 0.5, 0.5, 3.5, 0.5, upY2)!;
  check("upstairs route detours through the south door (more than two points)",
    !!upRoute && upRoute.length > 2, JSON.stringify(upRoute));
}

// 13. perception — the whole reason the grid exists
{
  const plan = planStructure(HOUSE);
  const here = describeHere(plan, 0.5, 0.5)!;
  check("describeHere names the room", /You are in the kitchen/.test(here), here);
  check("...with its size", /2×2m, 4m²/.test(here), here);
  check("...and the way out, by side and destination",
    /a door on its east to hall/.test(here), here);
  check("...and the window, to outside", /a window on its north to outside/.test(here), here);

  const inHall = describeHere(plan, 2.5, 0.5)!;
  check("the hall's door points back west", /a door on its west to kitchen/.test(inHall), inHall);
  check("the hall has no window", !/window/.test(inHall), inHall);
  check("outdoors describes nothing", describeHere(plan, -5, -5) === null);

  // a sealed room must SAY so — silence would read as "no exits mentioned"
  const sealed = planStructure({
    levels: [{
      tiles: [[0, 0]],
      walls: [[0, 0, 0], [0, 0, 1], [1, 0, 0], [1, 1, 0]],
    }],
  });
  check("a sealed room says it is sealed", /This room has no doors out, and it is sealed/.test(describeHere(sealed, 0.5, 0.5)!));

  const label = describeStructure(HOUSE);
  check("describeStructure counts what a mesh cannot",
    label === "a building: 2 rooms, 14 walls, 1 door, 1 window", label);
}

// 14. localizePoint — non-orthogonal grids are the point of grid-local coords
{
  const plan = planStructure(HOUSE);
  // the same physical spot, reached through four different building poses
  const cases = [
    { ent: { pos: [0, 0, 0], yaw: 0, scale: 1 }, world: [0.5, 0, 0.5] },
    { ent: { pos: [10, 0, -4], yaw: 0, scale: 1 }, world: [10.5, 0, -3.5] },
    // rotated 90°: grid-local +x runs along world -z
    { ent: { pos: [0, 0, 0], yaw: Math.PI / 2, scale: 1 }, world: [0.5, 0, -0.5] },
    // and an off-axis grid, which is the case that has no orthogonal excuse
    { ent: { pos: [3, 0, 7], yaw: 0.7, scale: 1 }, world: null as any },
  ];
  // for the off-axis case, compute the world point by forward-rotating a known
  // local point — then localizePoint must invert it exactly
  {
    const { pos, yaw } = cases[3].ent as any;
    const lx = 0.5, lz = 0.5;
    cases[3].world = [
      pos[0] + lx * Math.cos(yaw) + lz * Math.sin(yaw), 0,
      pos[2] - lx * Math.sin(yaw) + lz * Math.cos(yaw),
    ];
  }
  let ok = 0;
  for (const c of cases) {
    const [lx, , lz] = localizePoint(c.ent as any, c.world[0], c.world[1], c.world[2]);
    if (Math.abs(lx - 0.5) < 1e-9 && Math.abs(lz - 0.5) < 1e-9) ok++;
  }
  check("localizePoint inverts any pos/yaw", ok === 4, `${ok}/4`);
  const off = cases[3];
  check("a rotated building still knows its own kitchen",
    /kitchen/.test(describeHere(plan,
      localizePoint(off.ent as any, off.world[0], off.world[1], off.world[2])[0],
      localizePoint(off.ent as any, off.world[0], off.world[1], off.world[2])[2])!));
  // scale composes too — a building at ×2 has 2m tiles in world terms
  const scaled = { pos: [0, 0, 0], yaw: 0, scale: 2 };
  const [sx, , sz] = localizePoint(scaled as any, 1.0, 0, 1.0);
  check("scale divides out", Math.abs(sx - 0.5) < 1e-9 && Math.abs(sz - 0.5) < 1e-9);
}

// 15. trim: the skirting is part of the swept profile; floor and roof parts
{
  const g = normalize(HOUSE);
  const lv = g.levels[0];
  const floorY = lv.y + g.slabT;
  const parts = levelParts(lv, g, floorY);
  const base = parts.filter((p) => p.kind === "base");

  // The skirting is a step in the swept PROFILE, not a box — so it mitres
  // by construction and cannot come apart from its wall (boxes standing proud
  // of a swept surface could never agree with it).
  const prof0 = wallProfile(g);
  check("the skirting lives in the profile", Math.min(...prof0.map((q) => q[0])) < -g.wallT / 2);
  check("no skirting boxes remain", base.length === 0, `${base.length}`);

  // and the rest of the kit is present
  const kinds = new Set(parts.map((p) => p.kind));
  for (const k of ["floor", "roof"]) {
    check(`parts include ${k}`, kinds.has(k), [...kinds].join(","));
  }
  check("the roof overhangs the footprint",
    parts.some((p) => p.kind === "roof" && p.x0 < 0 && p.x1 > 4));
}

// 16. EXTERNAL CORNERS ARE SOLID — the notch bug
//
// A wall straddles its edge, so an X-edge covers z ∈ [-t/2, +t/2] and its
// perpendicular neighbour covers x ∈ [-t/2, +t/2]. Their INNER quadrant is
// covered twice; the OUTER one is covered by neither, leaving a t/2 square
// notch the full height of every external corner. It reads in-world as a
// vertical groove down the outside of the building, and no test above could
// see it — every one of them asked about a single segment in isolation.
{
  const g = normalize(HOUSE);
  const lv = g.levels[0];
  const floorY = lv.y + g.slabT;
  const h = g.wallT / 2;
  const solidAt = (boxes: any[], x: number, y: number, z: number) =>
    boxes.some((b) => x > b.x0 - 1e-9 && x < b.x1 + 1e-9 && y > b.y0 - 1e-9
      && y < b.y1 + 1e-9 && z > b.z0 - 1e-9 && z < b.z1 + 1e-9);

  // the REAL plan, corner fills included — testing wallBoxes in isolation is
  // how the notch survived a "corner is solid" check in the first place
  const withJoin = planStructure(HOUSE).boxes as any[];
  const without: any[] = [];
  for (const [k, edge] of lv.walls) without.push(...wallBoxes(edge, lv.apertures.get(k) ?? null, g, floorY));

  const [cx, cy, cz] = [-h / 2, floorY + 1.2, -h / 2];
  check("control: walls ALONE leave a corner notch", !solidAt(without, cx, cy, cz),
    "the bug this test exists for is no longer reachable");
  check("an external corner is solid", solidAt(withJoin, cx, cy, cz));
  const corners: [number, number][] = [[-h / 2, -h / 2], [4 + h / 2, -h / 2],
    [-h / 2, 2 + h / 2], [4 + h / 2, 2 + h / 2]];
  check("every external corner is solid",
    corners.every(([x, z]) => solidAt(withJoin, x, floorY + 1.2, z)),
    corners.filter(([x, z]) => !solidAt(withJoin, x, floorY + 1.2, z)).join(" | "));
  check("solid up the corner's whole height",
    [0.1, 0.9, 1.8, 2.7].every((dy) => solidAt(withJoin, cx, floorY + dy, cz)));

  // NOTHING MAY REACH PAST ANY OUTER FACE, and the check must cover VISUAL
  // parts too. Watching one plane is how an interior door's casing punched out
  // through the north face while the test guarded the south; watching only
  // collision boxes would have missed it regardless, since casing is visual.
  const shell = { x0: -h, x1: 4 + h, z0: -h, z1: 2 + h };
  const vis = levelParts(lv, g, floorY).filter((b: any) => b.kind !== "roof");
  const escapes = [...withJoin, ...vis].filter((b: any) =>
    b.x0 < shell.x0 - 1e-9 || b.x1 > shell.x1 + 1e-9
    || b.z0 < shell.z0 - 1e-9 || b.z1 > shell.z1 + 1e-9);
  check("nothing reaches past ANY outer face", escapes.length === 0,
    escapes.map((b: any) => `${b.kind} x[${b.x0.toFixed(2)},${b.x1.toFixed(2)}] z[${b.z0.toFixed(3)},${b.z1.toFixed(3)}]`).join(" | "));

  // no two boxes fight for the same outer plane
  let clash = 0;
  for (const plane of [shell.z0, shell.z1]) {
    const on = withJoin.filter((b: any) => Math.abs(b.z0 - plane) < 1e-9 || Math.abs(b.z1 - plane) < 1e-9);
    for (let i = 0; i < on.length; i++) {
      for (let j = i + 1; j < on.length; j++) {
        const A = on[i], B = on[j];
        if (A.x0 < B.x1 - 1e-9 && B.x0 < A.x1 - 1e-9 && A.y0 < B.y1 - 1e-9 && B.y0 < A.y1 - 1e-9) clash++;
      }
    }
  }
  check("no overlapping coplanar faces on an outer plane (z-fight)", clash === 0, `${clash} pairs`);

  // a free end grows nothing
  const stub = normalize({ levels: [{ tiles: [[0, 0]], walls: [[0, 0, 0]] }] });
  check("a wall ending in open space grows no fill",
    cornerFills(stub.levels[0], stub, 0, stub.wallH).length === 0);
  // an L-corner is closed by exactly one quadrant box
  const ell = normalize({ levels: [{ tiles: [[0, 0]], walls: [[0, 0, 0], [1, 0, 0]] }] });
  const fills = cornerFills(ell.levels[0], ell, 0, ell.wallH);
  check("an L-corner gets exactly one quadrant fill", fills.length === 1, `${fills.length}`);
  check("the fill is a half-thickness square",
    fills.every((f) => Math.abs(f.x1 - f.x0 - ell.wallT / 2) < 1e-9
      && Math.abs(f.z1 - f.z0 - ell.wallT / 2) < 1e-9));
  // A T-JUNCTION NEEDS NOTHING — the crossing wall already spans ±t/2, and
  // anything added reappears on its far face.
  const tee = normalize({ levels: [{ tiles: [[0, 0]], walls: [[0, 0, 0], [0, -1, 0], [1, 0, 0]] }] });
  check("a T-junction grows no fill",
    cornerFills(tee.levels[0], tee, 0, tee.wallH).length === 0,
    JSON.stringify(cornerFills(tee.levels[0], tee, 0, tee.wallH)));
  const cross = normalize({ levels: [{ tiles: [[0, 0]],
    walls: [[0, 0, 0], [0, -1, 0], [1, 0, 0], [1, 0, -1]] }] });
  check("a crossing grows no fill", cornerFills(cross.levels[0], cross, 0, cross.wallH).length === 0);
}

// 17. ROUTING: test/shared/structure-route-test.ts (the house, sealed and window cases, every axis × opening, the oracle)

// 18. exterior AO — the outside gets modelled too
{
  const g = normalize(HOUSE);
  const lv = g.levels[0];
  const floorY = lv.y + g.slabT;
  const sh = makeShader(lv, g, floorY);
  const lum = (y: number) => sh(0.5, y, -g.wallT / 2, 0, 0, -1)[0];
  check("the eaves throw shade down the wall top", lum(floorY + 2.65) < lum(floorY + 1.5) * 0.92,
    `${lum(floorY + 2.65).toFixed(3)} vs ${lum(floorY + 1.5).toFixed(3)}`);
  check("the ground darkens the wall base", lum(floorY + 0.12) < lum(floorY + 1.5) * 0.95,
    `${lum(floorY + 0.12).toFixed(3)} vs ${lum(floorY + 1.5).toFixed(3)}`);
  check("mid-wall stays bright outside", lum(floorY + 1.5) > 0.85, `${lum(floorY + 1.5).toFixed(3)}`);
  // an interior face of the SAME wall must read darker than its exterior face
  const inFace = sh(0.5, floorY + 1.5, g.wallT / 2, 0, 0, 1)[0];
  check("inside is dimmer than outside on one wall", inFace < lum(floorY + 1.5),
    `${inFace.toFixed(3)} vs ${lum(floorY + 1.5).toFixed(3)}`);
}

// 19. SWEPT WALLS — built from the wall's direction, not the world's axes
{
  const g = normalize(HOUSE);
  const lv = g.levels[0];
  const floorY = lv.y + g.slabT;
  const lines = wallPolylines(lv, g);

  check("solid walls chain into polylines", lines.length > 0);
  // The divider meets the shell at a T. The shell must run THROUGH that node
  // as one line while the divider ends against it — three stubs meeting at a
  // point is what "straightest continuation" exists to prevent.
  const lens = lines.map((l) => l.pts.length).sort((a, b) => b - a);
  check("the shell chains into one long run, the divider is its own stub",
    lines.length === 2 && lens[0] >= 8 && lens[1] === 2, JSON.stringify(lens));
  const stub = lines.find((l) => l.pts.length === 2);
  check("the divider stub ends ON the shell",
    !!stub && stub.pts.some(([, z]) => Math.abs(z - 2) < 1e-9), JSON.stringify(stub?.pts));
  // the window (0,0,0) spans (0,0)-(1,0); the door (1,2,0) spans (2,0)-(2,1)
  const spans = (l: any, a: number[], b: number[]) => l.pts.some((p: number[], i: number) => i > 0
    && [[l.pts[i - 1], p], [p, l.pts[i - 1]]].some(([u, v]) => u[0] === a[0] && u[1] === a[1] && v[0] === b[0] && v[1] === b[1]));
  check("apertured segments are excluded from runs",
    !lines.some((l) => spans(l, [0, 0], [1, 0]) || spans(l, [2, 0], [2, 1])), JSON.stringify(lines.map((l) => l.pts)));

  // a closed ring must wrap, or its last corner is left unmitred
  const ring = normalize({ levels: [{ tiles: [[0, 0]],
    walls: [[0, 0, 0], [1, 0, 0], [0, 0, 1], [1, 1, 0]] }] });
  const rl = wallPolylines(ring.levels[0], ring);
  check("a closed room is one wrapped ring", rl.length === 1
    && rl[0].pts.length === 5
    && rl[0].pts[0][0] === rl[0].pts[4][0] && rl[0].pts[0][1] === rl[0].pts[4][1],
    JSON.stringify(rl.map((l) => l.pts)));

  // the profile carries the skirting and the chamfer
  const prof = wallProfile(g);
  check("the profile is a plinth, a wall and a chamfered top, refined",
    prof.length > 10 && prof.filter((q) => Math.abs(q[1]) < 1e-9).length === 2, `${prof.length}`);
  check("the plinth stands proud of the wall face",
    Math.min(...prof.map((q) => q[0])) < -g.wallT / 2);
  check("the top is chamfered, not square",
    prof.filter((q) => Math.abs(q[1] - g.wallH) < 1e-9).length === 2);

  // THE MITRE. At a 90° corner the outer face must reach exactly the corner
  // point — 1/cos(45°) = √2 times the half-thickness. A naive (unmitred) sweep
  // falls short by that factor and leaves a notch, which is the whole defect
  // the box model kept reproducing.
  const L = [[0, 0], [2, 0], [2, 2]];
  const sw = sweepProfile(L, [[-g.wallT / 2, 0], [g.wallT / 2, 0]], 0);
  const xs: number[] = [], zs: number[] = [];
  for (let i = 0; i < sw.positions.length; i += 3) { xs.push(sw.positions[i]); zs.push(sw.positions[i + 2]); }
  const outer = Math.max(...xs);
  check("a 90° mitre reaches the full corner",
    Math.abs(outer - (2 + g.wallT / 2)) < 1e-6, `outer x = ${outer}`);

  // and a 45° turn mitres too — this is what makes diagonals possible
  const D = [[0, 0], [2, 0], [3, 1]];
  const sd = sweepProfile(D, [[-g.wallT / 2, 0], [g.wallT / 2, 0]], 0);
  check("a 45° turn produces finite, mitred geometry",
    sd.positions.every((v: number) => Number.isFinite(v)) && sd.positions.length > 0);
  const widths: number[] = [];
  for (let r = 0; r < sd.rings; r++) {
    const a = r * 2 * 3, b = a + 3;
    widths.push(Math.hypot(sd.positions[b] - sd.positions[a], sd.positions[b + 2] - sd.positions[a + 2]));
  }
  check("the mitre widens at the turn, never pinches",
    widths.every((w) => w >= g.wallT - 1e-9), widths.map((w) => w.toFixed(3)).join(", "));

  // the level plan carries sweeps
  const plan = planStructure(HOUSE);
  check("the plan carries swept walls", (plan.levels[0] as any).sweeps.length > 0);
  check("swept geometry is well-formed", (plan.levels[0] as any).sweeps.every((s2: any) =>
    s2.positions.length % 3 === 0 && s2.indices.length % 3 === 0
    && s2.indices.every((i: number) => i >= 0 && i < s2.positions.length / 3)));
}

// 20. NORMALS FACE OUT
//
// The geometric tests above ask about POSITIONS, and winding is not a
// position: they pass on an inside-out building. A swept surface has no
// natural orientation — the lateral offset is the left normal of travel, so
// the obvious quad order puts u=-t/2 faces back into the wall.
{
  const g = normalize(HOUSE);
  const faceNormals = (sw: any) => {
    const P = sw.positions, I = sw.indices, out: any[] = [];
    for (let t = 0; t < I.length; t += 3) {
      const q = (k: number) => [P[I[t + k] * 3], P[I[t + k] * 3 + 1], P[I[t + k] * 3 + 2]];
      const [p0, p1, p2] = [q(0), q(1), q(2)];
      const u = [p1[0] - p0[0], p1[1] - p0[1], p1[2] - p0[2]];
      const v = [p2[0] - p0[0], p2[1] - p0[1], p2[2] - p0[2]];
      out.push({
        n: [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]],
        c: [(p0[0] + p1[0] + p2[0]) / 3, (p0[1] + p1[1] + p2[1]) / 3, (p0[2] + p1[2] + p2[2]) / 3],
      });
    }
    return out;
  };
  // SIGNED VOLUME is the honest test. A centroid heuristic cannot judge a
  // stepped profile — the plinth's top ledge faces up but sits below the mesh
  // centre, so it reads as inward every time. For a CLOSED surface, consistent
  // outward winding gives positive volume and inside-out gives negative, with
  // no heuristic anywhere. Closing the profile makes the sweep a closed solid.
  const closedProf: [number, number][] = [[-0.075, 0], [-0.075, 2.8], [0.075, 2.8], [0.075, 0], [-0.075, 0]];
  const solid = sweepProfile([[0, 0], [3, 0]], closedProf, 0);
  const volume = (x: any) => {
    let vol = 0;
    for (let t = 0; t < x.indices.length; t += 3) {
      const q = (k: number) => [x.positions[x.indices[t + k] * 3], x.positions[x.indices[t + k] * 3 + 1], x.positions[x.indices[t + k] * 3 + 2]];
      const [p0, p1, p2] = [q(0), q(1), q(2)];
      vol += (p0[0] * (p1[1] * p2[2] - p1[2] * p2[1])
            - p0[1] * (p1[0] * p2[2] - p1[2] * p2[0])
            + p0[2] * (p1[0] * p2[1] - p1[1] * p2[0])) / 6;
    }
    return vol;
  };
  const vol = volume(solid);
  const expect = 3 * 0.15 * 2.8;
  check("a swept solid has POSITIVE volume (right-side-out)", vol > 0, `${vol.toFixed(4)}`);
  check("...and it is the volume it should be", Math.abs(vol - expect) < 1e-6,
    `${vol.toFixed(4)} vs ${expect.toFixed(4)}`);

  // control: reversed winding must go negative, or the test asserts nothing
  const flipped = { ...solid, indices: [] as number[] };
  for (let t = 0; t < solid.indices.length; t += 3) {
    flipped.indices.push(solid.indices[t], solid.indices[t + 2], solid.indices[t + 1]);
  }
  check("control: reversed winding IS detected", volume(flipped) < 0,
    `${volume(flipped).toFixed(4)}`);

  const sw = sweepProfile([[0, 0], [3, 0]], wallProfile(g), 0);
  // END CAPS. An open run without them is a hollow tube, and at a doorway you
  // look into the inside of the wall — which reads as a missing jamb, not as a
  // missing face. An uncapped sweep has strictly fewer triangles.
  const uncappedTris = (sw.rings - 1) * (wallProfile(g).length - 1) * 2;
  check("an open run is capped at both ends",
    sw.indices.length / 3 > uncappedTris, `${sw.indices.length / 3} vs ${uncappedTris}`);
  check("the caps are the profile, twice",
    sw.indices.length / 3 === uncappedTris + capProfile(wallProfile(g)).length / 3 * 2,
    `${sw.indices.length / 3}`);

  // and a closed room, where the ring wraps
  const ring = normalize({ levels: [{ tiles: [[0, 0]],
    walls: [[0, 0, 0], [1, 0, 0], [0, 0, 1], [1, 1, 0]] }] });
  const rsw = levelSweeps(ring.levels[0], ring, 0);
  const centre = [0.5, 0.5];
  const wrongWay = rsw.flatMap((s2: any) => faceNormals(s2)).filter((f: any) => {
    // side faces only: must face away from the room centre, in or out
    if (Math.abs(f.n[1]) > Math.max(Math.abs(f.n[0]), Math.abs(f.n[2]))) return false;
    const dx = f.c[0] - centre[0], dz = f.c[2] - centre[1];
    const dot = f.n[0] * dx + f.n[2] * dz;
    const outerFace = Math.hypot(dx, dz) > 0.5;
    return outerFace ? dot <= 0 : dot >= 0;
  });
  check("a closed room is right-side-out on both faces", rsw.length > 0 && rsw.some((s2: any) => faceNormals(s2).length > 0) && wrongWay.length === 0,
    `${rsw.length} sweeps, ${wrongWay.length} wrong`);
}

// 21. SHADING CONTINUITY AT OPENINGS
//
// The bake is sampled per VERTEX and interpolated between, and the shading is
// strongly non-linear in height, so a wall quad spanning the whole storey shows
// lerp(shade(0), shade(H)) at 2.1 while the lintel starting there samples
// shade(2.1) directly. Same point, two colours, a step at the opening.
{
  const g = normalize(HOUSE);
  const prof = wallProfile(g);
  const heights = [...new Set(prof.map((q) => +q[1].toFixed(6)))];

  for (const [name, v] of [["window sill", APERTURES.window.bottom],
    ["lintel", APERTURES.window.top], ["arch head", APERTURES.arch.top]] as [string, number][]) {
    check(`the profile samples exactly at the ${name} (${v}m)`, heights.includes(v),
      heights.join(", "));
  }
  check("and carries a ladder between them, not two lonely ends",
    heights.length >= 10, `${heights.length} sample heights`);

  // the real claim: at an aperture boundary, what a WALL shows and what the
  // LINTEL shows must agree.
  const lv = g.levels[0], floorY = lv.y + g.slabT;
  const shade = makeShader(lv, g, floorY);
  const at = (v: number) => shade(0.5, floorY + v, -g.wallT / 2, 0, 0, -1)[0];
  // The aperture lines are exact samples, so nothing interpolates ACROSS them.
  // What remains to prove is that the ladder is fine enough that interpolation
  // between adjacent samples tracks the real curve.
  const sorted = [...heights].sort((a, b) => a - b);
  let worst = 0, worstAt = 0;
  for (let i = 1; i < sorted.length; i++) {
    const lo = sorted[i - 1], hi = sorted[i], mid = (lo + hi) / 2;
    const err = Math.abs((at(lo) + at(hi)) / 2 - at(mid));
    if (err > worst) { worst = err; worstAt = mid; }
  }
  check("interpolation tracks the shading curve between samples", worst < 0.02,
    `worst ${worst.toFixed(4)} at ${worstAt.toFixed(2)}m`);

  // control: with only the two ends, the same measure must blow up — otherwise
  // this test cannot see the defect it exists for
  const crude = Math.abs((at(0) + at(g.wallH)) / 2 - at(g.wallH / 2));
  check("control: two lonely ends DO disagree", crude > 0.02, `${crude.toFixed(4)}`);

  check("refineProfile inserts on both up and down chains",
    refineProfile([[0, 0], [0, 2], [1, 2], [1, 0]], [1]).length === 6);
}

// 22. DIAGONALS — Sims-style walls corner to corner across a cell
//
// Geometry needed nothing: a swept profile mitres at any angle, which is why
// the sweep had to land first. What diagonals break is the assumption that a
// CELL IS ATOMIC — a diagonal cuts one in two, and the halves are rooms.
{
  // one 2×1 space, cut by a ↘ diagonal in the left cell
  const D = { levels: [{ tiles: [[0, 0], [1, 0]], walls: [[2, 0, 0]] }] };
  const g = normalize(D);
  const lv = g.levels[0];
  check("a diagonal is folded", diagOf(lv, 0, 0) === 2);
  check("a cut cell contributes two nodes", cellNodes(lv, 0, 0).length === 2);
  check("an uncut cell contributes one", cellNodes(lv, 1, 0).length === 1);
  check("a point lands in the right half",
    nodeAtPoint(lv, g, 0.8, 0.2) === "0,0:A" && nodeAtPoint(lv, g, 0.2, 0.8) === "0,0:B");

  const rooms = planStructure(D).levels[0].rooms;
  check("the diagonal DIVIDES the space", rooms.length === 2, `${rooms.length} rooms`);
  const sw = rooms.find((r) => r.cells.includes("0,0:B"))!;
  check("the cut-off half is half a tile", sw.area === 0.5, `${sw.area}`);
  check("the other half keeps the cell it opens onto",
    rooms.find((r) => r.cells.includes("0,0:A"))!.cells.includes("1,0"));

  // routing must respect it, and go through it when it is holed
  check("no route across a solid diagonal", onFloor(planStructure(D), 0).route(0.2, 0.8, 1.5, 0.5).kind === "blocked");
  const holed = planStructure({ levels: [{ tiles: [[0, 0], [1, 0]],
    walls: [[2, 0, 0]], apertures: [[2, 0, 0, "door"]] }] });
  check("a doored diagonal is walkable",
    onFloor(holed, 0).route(0.2, 0.8, 1.5, 0.5).kind !== "blocked");
  check("...but it still divides the rooms",
    planStructure({ levels: [{ tiles: [[0, 0], [1, 0]],
      walls: [[2, 0, 0]], apertures: [[2, 0, 0, "door"]] }] }).levels[0].rooms.length === 2);
  // perception across a cut cell (G3-104): openingsOf matches a room's NODES (a half is "x,z:A"), as derivePortals does
  // (walled all round, so the half the door doesn't touch really is sealed)
  { const nook = planStructure({ labels: { "0,0:A": "nook", "0,0:B": "closet", "1,0": "hall" },
      levels: [{ tiles: [[0, 0], [1, 0]], walls: [[2, 0, 0], [1, 1, 0], [0, 0, 0], [0, 1, 0], [0, 0, 1], [0, 1, 1], [1, 0, 0], [1, 2, 0]],
        apertures: [[1, 1, 0, "door"]] }] });
    const inNook = describeHere(nook, 0.8, 0.2)!, inHall = describeHere(nook, 1.5, 0.5)!;
    check("a door between a half-cell and a whole one shows from the half's side too", /a door on its east to hall/.test(inNook), inNook);
    check("...and from the whole cell's, as before", /a door on its west to nook/.test(inHall), inHall);
    check("...and the half the door doesn't touch is sealed", /sealed/.test(describeHere(nook, 0.2, 0.8)!), describeHere(nook, 0.2, 0.8)); }
  for (const [axis, west, east] of [[2, "northeast", "southwest"], [3, "southeast", "northwest"]] as const) {
    const P = planStructure({ labels: { "-1,0": "study", "1,0": "hall" },
      levels: [{ tiles: [[-1, 0], [0, 0], [1, 0]], walls: [[axis, 0, 0]], apertures: [[axis, 0, 0, "door"]] }] });
    const inStudy = describeHere(P, -0.5, 0.5)!, inHall = describeHere(P, 1.5, 0.5)!;
    check(`a doored ${axis === 2 ? "↘" : "↗"} diagonal shows from the west room, on its ${west}, to the room beyond it`, new RegExp(`a door on its ${west} to hall`).test(inStudy) && !/to study/.test(inStudy), inStudy);
    check(`...and from the east room, on its ${east}`, new RegExp(`a door on its ${east} to study`).test(inHall) && !/to hall/.test(inHall), inHall); }
  // a lone floored half: its doored diagonal is a door to outside (derivePortals' null side), named by where the diagonal
  // lies from that half
  for (const [axis, half, side] of [[2, "A", "southwest"], [2, "B", "northeast"], [3, "A", "southeast"], [3, "B", "northwest"]] as const) {
    const P = planStructure({ labels: { [`0,0:${half}`]: "bay" }, levels: [{ tiles: [[0, 0, "floor", half]], walls: [[axis, 0, 0]], apertures: [[axis, 0, 0, "door"]] }] });
    const pt = P.levels[0].portals[0], here = describeHere(P, half === "A" ? (axis === 2 ? 0.8 : 0.2) : (axis === 2 ? 0.2 : 0.8), half === "A" ? 0.2 : 0.8)!;
    check(`a lone ${axis === 2 ? "↘" : "↗"} half ${half}'s doored diagonal is a door on its ${side} to outside`,
      P.levels[0].rooms.length === 1 && pt?.between.includes(null) && new RegExp(`a door on its ${side} to outside`).test(here) && !/to bay/.test(here), [pt?.between, here]); }
  // a room is sealed only when every side of it is walled. An unwalled edge is said as just that, "no wall on part of its
  // <side>", never a way out or "to the outside": openSidesOf reads no height and nothing beyond the edge (#377 house review)
  { const at = (data: any, x: number, z: number, y = 0) => describeHere(planStructure(data), x, z, y)!;
    const bare = at({ levels: [{ tiles: [[0, 0], [1, 0]] }] }, 0.5, 0.5);
    check("a room with no walls at all has no wall on part of every side, and is never sealed", /This room has no doors out, and it has no wall on part of its north, east, south and west\.$/.test(bare) && !/sealed|Ways out|outside/.test(bare), bare);
    const noEast = at({ levels: [{ tiles: [[0, 0]], walls: [[0, 0, 0], [0, 0, 1], [1, 0, 0]] }] }, 0.5, 0.5);
    check("...a room missing only its east wall has no wall on part of its east and nowhere else", /This room has no doors out, and it has no wall on part of its east\.$/.test(noEast), noEast);
    const half = at({ levels: [{ tiles: [[0, 0, "floor", "A"]], walls: [[2, 0, 0]] }] }, 0.8, 0.2);
    check("...a lone half has no wall on the two sides it touches, and its solid diagonal is no open side", /no wall on part of its north and east\.$/.test(half), half);
    // a tiled neighbour is not enough: the half of it this side meets is unfloored (↗, floored on B only), so it is outside
    const ledge = at({ levels: [{ tiles: [[0, 0], [1, 0, "floor", "B"]], walls: [[0, 0, 0], [0, 0, 1], [1, 0, 0], [3, 1, 0]] }] }, 0.5, 0.5);
    check("...a side facing a tiled cell's unfloored half has no wall on part of it", /no wall on part of its east\.$/.test(ledge), ledge);
    // bot finding 2 on 2a3dd891f: upstairs, an unwalled edge may be a drop the walk refuses, so it is never offered as a way out
    const upper = at({ levels: [{ y: 0, tiles: [[5, 5]] }, { y: 3, tiles: [[0, 0]], walls: [[0, 0, 0], [0, 0, 1], [1, 0, 0]] }] }, 0.5, 0.5, 3.1);
    check("...upstairs, a room missing its east wall isn't told a way out over the drop", /This room has no doors out, and it has no wall on part of its east\.$/.test(upper) && !/Ways out|outside/.test(upper), upper);
    // the house's case: one exposed edge beside a door on the same side gives the door, and the edge for what it is
    const both = at({ levels: [{ tiles: [[0, 0], [0, 1]], walls: [[0, 0, 0], [0, 0, 2], [1, 0, 0], [1, 0, 1], [1, 1, 0]], apertures: [[1, 1, 0, "door"]] }] }, 0.5, 0.5);
    check("...a door and an unwalled edge on one side: the door is the way out, the edge is only an edge", /Ways out: a door on its east to outside\. This room has no wall on part of its east\.$/.test(both), both); }
  // a freestanding doored diagonal inside one room joins the room to itself: it is no way out of it, and the room's
  // real way out (an exterior door, listed AFTER the diagonal, so a skip that ends the walk early drops it) is kept
  const ring3 = [0, 1, 2].flatMap((i) => [[0, i, 0], [0, i, 3], [1, 0, i], [1, 3, i]]);
  for (const axis of [2, 3]) {
    const tiles = [0, 1, 2].flatMap((x) => [0, 1, 2].map((z) => [x, z]));
    const P = planStructure({ labels: { "0,0": "hall" },
      levels: [{ tiles, walls: [[axis, 1, 1], ...ring3], apertures: [[axis, 1, 1, "door"], [0, 1, 0, "door"]] }] });
    const L = P.levels[0], id = L.rooms[0]?.id, here = describeHere(P, 0.5, 0.5)!;
    check(`a freestanding doored ${axis === 2 ? "↘" : "↗"} diagonal in one room: its portal joins the room to itself`,
      L.rooms.length === 1 && L.portals.length === 2 && L.portals[0].axis === axis && L.portals[0].between.every((r: any) => r === id), L.portals);
    check(`...and is not a way out of it, while the room's exterior door still is`, here.endsWith("Ways out: a door on its north to outside.") && !/to hall/.test(here), here);
    // bot finding 4 on 2a3dd891f: with the freestanding door its only door, the room is sealed, and the line doesn't deny the door
    const shut = describeHere(planStructure({ labels: { "0,0": "hall" }, levels: [{ tiles, walls: [[axis, 1, 1], ...ring3], apertures: [[axis, 1, 1, "door"]] }] }), 0.5, 0.5)!;
    check(`...walled all round with only that door, it is sealed: no door OUT, not "no doors"`, shut.endsWith("This room has no doors out, and it is sealed.") && !/to hall/.test(shut), shut);
    const open = describeHere(planStructure({ labels: { "0,0": "hall" }, levels: [{ tiles, walls: [[axis, 1, 1]], apertures: [[axis, 1, 1, "door"]] }] }), 0.5, 0.5)!;
    check(`...unwalled, the same room has no wall on part of every side, never sealed`, /no wall on part of its north, east, south and west/.test(open) && !/sealed|to hall/.test(open), open); }
  // an opening at or above wallH leaves no lintel, as an axis wall's (wallBoxes): never an inverted box
  for (const [wallH, kind] of [[2.0, "door"], [2.4, "arch"], [2.2, "door"]] as const) {
    const bx = planStructure({ wallH, levels: [{ tiles: [[0, 0]], walls: [[2, 0, 0]], apertures: [[2, 0, 0, kind]] }] }).boxes.filter((b: any) => b.kind === "wall");
    const bad = bx.filter((b: any) => !(b.y1 > b.y0));
    check(`a diagonal ${kind} under a ${wallH} m wall: no degenerate or inverted box, and a lintel only below wallH`,
      bad.length === 0 && (APERTURES[kind].top < wallH) === (bx.length > 0), JSON.stringify(bad[0] ?? { n: bx.length }));
  }

  // geometry: the sweep handles it, at 45°
  const sweeps = planStructure(D).levels[0].sweeps;
  check("a diagonal sweeps", sweeps.length === 1 && sweeps[0].positions.length > 0);
  const xs: number[] = [], zs: number[] = [];
  for (let i = 0; i < sweeps[0].positions.length; i += 3) { xs.push(sweeps[0].positions[i]); zs.push(sweeps[0].positions[i + 2]); }
  check("...corner to corner across the cell",
    Math.min(...xs) < 0.05 && Math.max(...xs) > 0.95
    && Math.min(...zs) < 0.05 && Math.max(...zs) > 0.95,
    `x ${Math.min(...xs).toFixed(2)}..${Math.max(...xs).toFixed(2)}`);

  // collision: stair-stepped, but with no gap a body could slip through
  const boxes = planStructure(D).boxes.filter((b: any) => b.kind === "wall");
  check("a diagonal is collided", boxes.length >= 8, `${boxes.length}`);
  const centres = boxes.map((b: any) => [(b.x0 + b.x1) / 2, (b.z0 + b.z1) / 2]).sort((p, q) => p[0] - q[0]);
  let biggestGap = 0;
  for (let i = 1; i < centres.length; i++) {
    biggestGap = Math.max(biggestGap, Math.hypot(centres[i][0] - centres[i - 1][0], centres[i][1] - centres[i - 1][1]));
  }
  const boxW = boxes[0].x1 - boxes[0].x0;
  check("no gap a body could slip through", biggestGap < boxW,
    `gap ${biggestGap.toFixed(3)} vs box ${boxW.toFixed(3)}`);

  // every diagonal × opening × tile × cell: authored cell, sweep and collider share the diagonal; an opening is open below
  // the lintel in collider and sweep alike, and a window keeps a solid collider and no sweep between sill and head
  for (const tile of [1, 2]) for (const [cx, cz] of [[0, 0], [4, -3]]) for (const axis of [2, 3]) for (const aperture of [null, "door", "window", "arch"]) {
    const at = `axis ${axis} ${aperture ?? "solid"} tile ${tile} cell ${cx},${cz}`;
    const plan = planStructure({ tile, levels: [{ tiles: [[cx, cz]], walls: [[axis, cx, cz]], apertures: aperture ? [[axis, cx, cz, aperture]] : [] }] });
    const level = plan.levels[0];
    const x0 = cx * tile, z0 = cz * tile, x1 = x0 + tile, z1 = z0 + tile;
    const ends = segmentEnds({ axis, x: cx, z: cz }, plan.grid);
    const want = axis === 2 ? [[x0, z0], [x1, z1]] : [[x1, z0], [x0, z1]];
    check(`${at}: segment ends on the cell's corners`, JSON.stringify(ends) === JSON.stringify(want), JSON.stringify(ends));
    const xs: number[] = [], ys: number[] = [], zs: number[] = [];
    for (const p of level.sweeps) for (let i = 0; i < p.positions.length; i += 3) { xs.push(p.positions[i]); ys.push(p.positions[i + 1]); zs.push(p.positions[i + 2]); }
    // the profile may protrude by its wall/skirting thickness, never shift into the next cell
    const lo = (v: number, e: number) => v > e - 0.3 && v < e + 0.2, hi = (v: number, e: number) => v > e - 0.2 && v < e + 0.3;
    check(`${at}: the sweep stays in its cell`, xs.length > 0 && lo(Math.min(...xs), x0) && hi(Math.max(...xs), x1) && Math.min(...zs) > z0 - 0.3 && Math.max(...zs) < z1 + 0.3,
      `x ${Math.min(...xs).toFixed(2)}..${Math.max(...xs).toFixed(2)} z ${Math.min(...zs).toFixed(2)}..${Math.max(...zs).toFixed(2)}`);
    const walls = plan.boxes.filter((b: any) => b.kind === "wall");
    const off = walls.map((b: any) => { const x = (b.x0 + b.x1) / 2 - x0, z = (b.z0 + b.z1) / 2 - z0; return axis === 2 ? x - z : x + z - tile; });
    const wantBoxes = 1 + Math.max(8, Math.ceil(Math.hypot(ends[1][0] - ends[0][0], ends[1][1] - ends[0][1]) / (plan.grid.wallT * 1.2)));   // shared/structure.js: steps ≤ 1.2 wallT (#287)
    check(`${at}: ${wantBoxes} collider boxes (steps ≤ 1.2 wallT), each centred on the diagonal`, walls.length === wantBoxes && off.every((r: number) => Math.abs(r) < 1e-9), `${walls.length} boxes, residual ${Math.max(...off.map(Math.abs))}`);
    const open = aperture === "door" || aperture === "arch";
    const lintel = level.y + (open ? APERTURES[aperture].top : 0);
    check(`${at}: collider and sweep start at the ${open ? "lintel" : "floor"}`, walls.every((b: any) => Math.abs(b.y0 - lintel) < 1e-9) && Math.abs(Math.min(...ys) - lintel) < 1e-9,
      `boxes ${walls.map((b: any) => b.y0)} sweep ${Math.min(...ys)}`);
    if (aperture === "window") {
      const sill = level.y + APERTURES.window.bottom, head = level.y + APERTURES.window.top;
      check(`${at}: no sweep between sill and head`, !ys.some((y) => y > sill + 1e-9 && y < head - 1e-9));
    }
  }
  // a diagonal wall's stair-stepped boxes overlap at a big tile too (#287): tile 10, wallT 0.15
  { const plan = planStructure({ tile: 10, wallT: 0.15, levels: [{ tiles: [[0, 0]], walls: [[2, 0, 0]] }] });
    const steps = plan.boxes.filter((b: any) => b.kind === "wall").sort((p: any, q: any) => p.x0 - q.x0);
    const gaps = steps.slice(1).filter((b: any, i: number) => b.x0 >= steps[i].x1 || Math.max(b.z0, steps[i].z0) >= Math.min(b.z1, steps[i].z1));
    check("diagonal boxes at tile 10 overlap step to step, so a body cannot slip between", steps.length > 1 && gaps.length === 0, `${steps.length} steps, ${gaps.length} gaps`); }
}

// 23. HALF-FLOORED CELLS — a cut corner is a corner, not a wall on a floor
{
  const D = { levels: [{ tiles: [[0, 0, "floor", "B"], [1, 0]], walls: [[2, 0, 0]] }] };
  const g = normalize(D);
  const lv = g.levels[0];
  check("only the floored half is a node", cellNodes(lv, 0, 0).join() === "0,0:B");
  check("the unfloored half is outside the building",
    !halfFloored(lv, 0, 0, "A") && halfFloored(lv, 0, 0, "B"));

  const plan = planStructure(D);
  check("the outer half is not a room",
    !plan.levels[0].rooms.some((r) => r.cells.includes("0,0:A")),
    JSON.stringify(plan.levels[0].rooms.map((r) => r.cells)));
  check("the inner half is half a tile", plan.levels[0].rooms
    .find((r) => r.cells.includes("0,0:B"))!.area === 0.5);
  check("a half cell emits no box slab",
    plan.levels[0].parts.filter((b: any) => b.kind === "floor").length === 1);

  // the slab is a PRISM, and its orientation is derived rather than assumed:
  // hand-reasoning the winding per half of per diagonal is how a floor ends up
  // lit from underneath. Signed volume proves all four cases at once.
  const vol = (pr: any) => {
    let v = 0;
    for (let t = 0; t < pr.indices.length; t += 3) {
      const q = (k: number) => [pr.positions[pr.indices[t + k] * 3], pr.positions[pr.indices[t + k] * 3 + 1], pr.positions[pr.indices[t + k] * 3 + 2]];
      const [a, b, c] = [q(0), q(1), q(2)];
      v += (a[0] * (b[1] * c[2] - b[2] * c[1]) - a[1] * (b[0] * c[2] - b[2] * c[0]) + a[2] * (b[0] * c[1] - b[1] * c[0])) / 6;
    }
    return v;
  };
  const want = 0.5 * g.slabT;
  const cases: [number, string][] = [[2, "A"], [2, "B"], [3, "A"], [3, "B"]];
  check("every half of every diagonal is a right-side-out prism",
    cases.every(([d, h]) => Math.abs(vol(triPrism(halfTriangle(0, 0, d, h, g), 0, g.slabT)) - want) < 1e-9),
    cases.map(([d, h]) => `${d}${h}:${vol(triPrism(halfTriangle(0, 0, d, h, g), 0, g.slabT)).toFixed(4)}`).join(" "));
  // control: swapping two corners must NOT invert it (triPrism derives the orientation)
  const t0 = halfTriangle(0, 0, 2, "A", g);
  check("control: the prism builder CORRECTS a reversed triangle",
    Math.abs(vol(triPrism([t0[0], t0[2], t0[1]], 0, g.slabT)) - want) < 1e-9,
    "orientation is not being derived");
}

// 24. DIAGONAL GLASS AND MITRED APERTURE ENDS
{
  // a diagonal window: the pane must run along the diagonal, not axis-aligned
  const D = { levels: [{ tiles: [[0, 0, "floor", "B"], [1, 0]],
    walls: [[2, 0, 0]], apertures: [[2, 0, 0, "window"]] }] };
  const sweeps = planStructure(D).levels[0].sweeps;
  const glass = sweeps.filter((s2: any) => s2.kind === "glass");
  check("a diagonal window has glass", glass.length === 1, `${glass.length}`);
  const xs: number[] = [], zs: number[] = [];
  for (let i = 0; i < glass[0].positions.length; i += 3) { xs.push(glass[0].positions[i]); zs.push(glass[0].positions[i + 2]); }
  const spanX = Math.max(...xs) - Math.min(...xs), spanZ = Math.max(...zs) - Math.min(...zs);
  check("the pane runs diagonally, not along one axis",
    spanX > 0.8 && spanZ > 0.8, `span ${spanX.toFixed(2)} × ${spanZ.toFixed(2)}`);

  // aperture ends mitre against the run they interrupt. A butt joint keeps the
  // end ring square to its own segment; a mitred one leans into the neighbour.
  const g2 = normalize({ levels: [{ tiles: [[0, 0], [1, 0]],
    walls: [[0, 0, 0], [0, 1, 0]], apertures: [[0, 1, 0, "door"]] }] });
  const e = g2.levels[0].walls.get(edgeKey(0, 1, 0))!;
  const [a, b] = segmentEnds(e, g2);
  const prof = clipProfileV(wallProfile(g2), 2.10, g2.wallH);
  const butt = sweepProfile([a, b], prof, 0);
  const mitred = sweepProfile([a, b], prof, 0, { inDir: [1, 0], outDir: [1, 0] });
  check("a straight neighbour changes nothing",
    JSON.stringify(butt.positions.map((v: number) => +v.toFixed(6)))
      === JSON.stringify(mitred.positions.map((v: number) => +v.toFixed(6))));
  const angled = sweepProfile([a, b], prof, 0, { inDir: [0.7071, 0.7071], outDir: [1, 0] });
  check("a 45° neighbour DOES lean the end ring",
    JSON.stringify(angled.positions) !== JSON.stringify(butt.positions),
    "aperture ends are still butting");
}

// 25. MITRE SCALE AND JUNCTION CHAINING
{
  const g = normalize(HOUSE);

  // (a) an end mitre must lean, never explode. Using the ARRIVING direction at
  // a path's END reverses the outgoing normal, flips the bisector and drives
  // 1/cos(θ/2) from 1.08 to 2.6 — a diagonal overshot its own corner by 0.23m.
  const seg: [number, number][] = [[0, 0], [1, 1]];        // a 45° segment
  const thin: [number, number][] = [[-0.075, 0], [0.075, 0]];
  const good = sweepProfile(seg, thin, 0, { inDir: [1, 0], outDir: [0, 1] });
  const flipped = sweepProfile(seg, thin, 0, { inDir: [1, 0], outDir: [0, -1] });
  // only the LAST ring — the path's start is √2 away from (1,1) by
  // construction, and including it measures the segment, not the mitre
  const reach = (sw: any) => {
    let far = 0;
    const start = (sw.rings - 1) * sw.ringSize * 3;
    for (let i = start; i < sw.positions.length; i += 3) {
      far = Math.max(far, Math.hypot(sw.positions[i] - 1, sw.positions[i + 2] - 1));
    }
    return far;
  };
  // relative, not absolute: with a thin probe profile both numbers are small,
  // and what matters is the RATIO the bad bisector introduces
  check("a correct end mitre barely leans", reach(good) < g.wallT,
    `reaches ${reach(good).toFixed(3)}m past`);
  check("control: a reversed end direction DOES blow the mitre up",
    reach(flipped) > reach(good) * 1.8,
    `${reach(flipped).toFixed(3)} vs ${reach(good).toFixed(3)} — the sign error is no longer detectable`);

  // (b) a run may turn at a corner but must STOP at a junction, or it swallows
  // one arbitrary branch of a wall it merely meets.
  const tee = normalize({ levels: [{ tiles: [[0, 0], [1, 0], [0, 1], [1, 1]],
    walls: [[0, 0, 1], [0, 1, 1], [1, 2, 0], [1, 2, 1]] }] });
  const lines = wallPolylines(tee.levels[0], tee);
  // The STRAIGHT wall runs through; the stem meeting it must stop. Continuing
  // straight is what keeps a T from becoming three stubs at a point.
  const isJunction = ([x, z]: number[]) => Math.abs(x - 2) < 1e-9 && Math.abs(z - 1) < 1e-9;
  const through = lines.filter((l) => l.pts.some((p, i) => i > 0 && i < l.pts.length - 1 && isJunction(p)));
  check("exactly one run continues through the junction", through.length === 1,
    JSON.stringify(lines.map((l) => l.pts)));
  check("...and it is the straight one",
    through[0].pts.every(([x]) => Math.abs(x - 2) < 1e-9), JSON.stringify(through[0].pts));
  const stem = lines.find((l) => l !== through[0])!;
  check("the stem ENDS at the junction", isJunction(stem.pts[stem.pts.length - 1]),
    JSON.stringify(stem.pts));

  // ...while a plain corner still chains and mitres
  const ell = normalize({ levels: [{ tiles: [[0, 0]], walls: [[0, 0, 0], [1, 0, 0]] }] });
  const el = wallPolylines(ell.levels[0], ell);
  check("a plain corner still chains", el.length === 1 && el[0].pts.length === 3,
    JSON.stringify(el.map((l) => l.pts)));

  // (c) nothing anywhere may reach past the building's own outer faces
  const plan = planStructure(HOUSE);
  // the plinth legitimately stands proud of the wall face
  const h = g.wallT / 2 + TRIM.base.proud;
  const esc: string[] = [];
  for (const sw of (plan.levels[0] as any).sweeps) {
    for (let i = 0; i < sw.positions.length; i += 3) {
      const x = sw.positions[i], z = sw.positions[i + 2];
      if (x < -h - 1e-6 || x > 4 + h + 1e-6 || z < -h - 1e-6 || z > 2 + h + 1e-6) {
        esc.push(`${sw.kind} (${x.toFixed(2)},${z.toFixed(2)})`); break;
      }
    }
  }
  check("no swept piece reaches past the shell", esc.length === 0, esc.join(" | "));
}

console.log(`\n${S.pass} passed, ${S.fail} failed`);
if (S.fail) process.exit(1);
