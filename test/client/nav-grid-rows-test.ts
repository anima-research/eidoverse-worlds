// bun test/client/nav-grid-rows-test.ts — routes on a world of built boxes (client/lib/colliders.js headless → shared/nav-grid.js),
// and named places on scaled things (shared/places.js destinationOf). A route ends where a body can stand or is refused
// with its reason; a scaled thing scales its places' coordinates and extents, never the walking body's tolerances.
import { fileURLToPath } from "node:url";
import { plugin } from "bun";
import { stubResolve } from "../harness/stub.ts";
const STUB = fileURLToPath(new URL("../stubs/core-stub.mjs", import.meta.url));
plugin({ name: "core-stub", setup(b) { stubResolve(b, /^(\.\.?\/)+core\.js$/, () => ({ path: STUB })); } });
const { THREE } = await import(STUB);
const { mergeGeometries } = await import("../../client/node_modules/three/examples/jsm/utils/BufferGeometryUtils.js");
const C: any = await import("../../client/lib/colliders.js");
const { makeNavGrid, NAV_NUDGE, NAV_MAX_PROBES, NAV_SIDESTEP_PROBES, navStats } = await import("../../shared/nav-grid.js");
const P = await import("../../shared/places.js");
const { mkCheck } = await import("../harness/harness.ts");
const { check, tally } = mkCheck();

const flat = () => 0;
const v = new THREE.Vector3();
const probe = {
  surfaceUnder: (x: number, z: number, maxY: number) => C.surfaceUnder(x, z, flat, maxY).y,
  stand: (x: number, y: number, z: number) => { v.set(x, y, z); const ground = C.resolveColliders(v, flat, 0.32, 1.9, true); return { ground, push: Math.hypot(v.x - x, v.z - z) }; },
};
/** Boxes [x0,y0,z0,x1,y1,z1] as one fitted collider, and the nav grid over it. */
function boxWorld(boxes: number[][], collide = "exact") {
  C.clearColliders();
  const geom = mergeGeometries(boxes.map(([x0, y0, z0, x1, y1, z1]) => {
    const g = new THREE.BoxGeometry(x1 - x0, y1 - y0, z1 - z0);
    g.translate((x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2);
    return g.index ? g.toNonIndexed() : g;
  }), false);
  const m = new THREE.Mesh(geom, undefined); m.updateMatrixWorld(true);
  C.fitCollider("w", m, { collide });
  return makeNavGrid(probe);
}
/** Step each leg the way the feet would (3cm): never pushed, never more than a step up or down. */
function walks(from: any, points: any[]) {
  let { x, y, z } = from;
  for (const p of points) {
    const n = Math.max(1, Math.ceil(Math.hypot(p.x - x, p.z - z) / 0.03));
    for (let k = 1; k <= n; k++) {
      const px = x + (p.x - x) * k / n, pz = z + (p.z - z) * k / n, st = probe.stand(px, y, pz);
      if (st.push > NAV_NUDGE || Math.abs(st.ground - y) > 0.55) return `blocked near (${px.toFixed(2)}, ${pz.toFixed(2)})`;
      y = st.ground;
    }
    x = p.x; z = p.z;
  }
  return null;
}

// a place on a thing at the origin, yaw 0
const thing = (scale: number) => ({ id: `x${scale}`, pos: [0, 0, 0] as P.Vec3, yaw: 0, scale });
const LOFT = { name: "loft", kind: "region" as const, min: [-0.3, 1.0, -0.3] as P.Vec3, max: [0.3, 1.5, 0.3] as P.Vec3, source: "component" as const };
const NOOK = { name: "nook", kind: "region" as const, min: [-40, 6, -40] as P.Vec3, max: [40, 50, 40] as P.Vec3, source: "component" as const };
const THRONE = { name: "throne", kind: "seat" as const, at: [0, 1.0, 0] as P.Vec3, source: "component" as const };
const SPOT = { name: "spot", kind: "point" as const, at: [0.2, 0.5, -0.1] as P.Vec3, source: "component" as const };
const GATE = { name: "gate", kind: "door" as const, at: [-0.4, 0, 0.3] as P.Vec3, source: "component" as const };

// destinationOf over every kind × scale: coordinates scale with the thing, the body's tolerances don't
for (const scale of [0.05, 1, 20]) for (const p of [LOFT, NOOK, THRONE, SPOT, GATE]) {
  const d: any = P.destinationOf(thing(scale), p as any);
  const at = `${p.kind} ${p.name} at ${scale}×`;
  const local = p.kind === "region" ? [(p.min[0] + p.max[0]) / 2, p.min[1], (p.min[2] + p.max[2]) / 2] : (p as any).at;
  const yWant = local[1] * scale - (p.kind === "seat" ? 0.05 * Math.max(1, scale) : 0);
  check(`${at}: its coordinates scale with the thing`, Math.abs(d.x - local[0] * scale) < 1e-9 && Math.abs(d.y - yWant) < 1e-9 && Math.abs(d.z - local[2] * scale) < 1e-9, JSON.stringify([d.x, d.y, d.z]));
  const want = p.kind === "region" ? { reach: Math.max(0.6, Math.hypot((p.max[0] - p.min[0]) * scale, (p.max[2] - p.min[2]) * scale) / 2), above: P.ROOM_FLOOR_EPS, below: P.ROOM_FLOOR_EPS }
    : p.kind === "seat" ? { reach: P.SEAT_STANDOFF + P.SEAT_HALF * scale, above: 0, below: undefined }
    : { reach: 0.6, above: undefined, below: undefined };
  check(`${at}: reach ${p.kind === "seat" ? "is the standoff plus its scaled half-width" : p.kind === "region" ? "covers the scaled room" : "is the body's"}; floor tolerance is the body's, in metres`,
    Math.abs(d.reach - want.reach) < 1e-9 && (p.kind !== "seat" || scale !== 20 || d.reach < 8) && d.above === want.above && d.below === want.below, JSON.stringify({ reach: d.reach, above: d.above, below: d.below }));
}

// a ring of wall 8–8.3 m out, 25 m tall, with an optional doorway on +x
const ring = (door: boolean) => [[-8.3, 0, -8.3, 8.3, 25, -8], [-8.3, 0, 8, 8.3, 25, 8.3], [-8.3, 0, -8, -8, 25, 8],
  ...(door ? [[8, 0, -8, 8.3, 25, -1], [8, 0, 1, 8.3, 25, 8]] : [[8, 0, -8, 8.3, 25, 8]])];
const steps: number[][] = [];
for (let k = 1; k <= 37; k++) steps.push([-20 + k * 0.3, 0, -1, -20 + (k + 1) * 0.3, k * 0.5, 1]);
const CRATE = [[-0.5, 0, -0.5, 0.5, 1, 0.5]];
type Row = { name: string; boxes: number[][]; collide?: string; from: number[]; to: any;
  refused?: RegExp; maxProbes?: number; arrives?: (end: any, r: any, from: any) => string | null };
const ROWS: Row[] = [
  // the gap sits between two lattice columns (x = 0.0131, 0.2131): both stand at 1 m, only the floor BETWEEN says no
  { name: "two platforms at one height with a gap between them are no path across", boxes: [[-3, 0.8, -1, 0.04, 1.0, 1], [0.19, 0.8, -1, 3, 1.0, 1]],
    from: [-2, 1.0, 0], to: { x: 2, z: 0, y: 1.0 }, refused: /./ },
  { name: "a route round a tight corner keeps the corner: every leg walkable at 3 cm steps", boxes: [[0, 0.8, 0, 5, 1.0, 0.9], [4.1, 0.8, 0, 5, 1.0, 5]],
    from: [0.45, 1.0, 0.45], to: { x: 4.55, z: 4.55, y: 1.0 }, arrives: (_e, r, from) => r.points.length >= 2 ? walks(from, r.points) : "one point" },
  { name: "a destination a hand's width inside a crate's reach ends where a body can stand, snapped", boxes: CRATE, collide: "box",
    from: [3, 0, 0], to: { x: 0.5 + 0.32 - 0.07, z: 0, y: 0 }, arrives: (e, r) => { const st = probe.stand(e.x, e.y, e.z); return st.push < NAV_NUDGE && r.snapped ? null : `push ${st.push.toFixed(3)} snapped ${r.snapped}`; } },
  { name: "a destination 100 km away is refused for its size, inside the probe budget (not after searching it all)", boxes: CRATE, collide: "box",
    from: [3, 0, 0], to: { x: 100_000, z: 0 }, refused: /too far to plan/, maxProbes: NAV_MAX_PROBES },
  { name: "a 20× room whose declared floor (20 m) isn't there is refused, not reached on the platform 1.5 m beneath it", boxes: [[-8, 0, -8, 8, 18.5, 8], ...steps],
    from: [-6, 18.5, 0], to: P.destinationOf(thing(20), LOFT), refused: /on its floor/ },
  { name: "a 0.05× room whose floor is 4 cm off its declared height is still reached (the tolerance doesn't shrink to 5 mm)", boxes: [[-3, 0, -3, 3, 0.26, 3]],
    from: [-2.5, 0.26, -2.5], to: P.destinationOf(thing(0.05), NOOK), arrives: (e) => Math.abs(e.y - 0.26) < 0.02 ? null : `y ${e.y}` },
  { name: "a 20× seat walled off from the walker is refused, not 'reached' from outside the wall", boxes: [[-6, 0, -6, 6, 19.9, 6], ...ring(false)],
    from: [14, 0, 0], to: P.destinationOf(thing(20), THRONE), refused: /./ },
  { name: "the same ring with a doorway: the 20× seat is reached, beside the chair", boxes: [[-6, 0, -6, 6, 19.9, 6], ...ring(true)],
    from: [14, 0, 0], to: P.destinationOf(thing(20), THRONE), arrives: (e) => Math.max(Math.abs(e.x), Math.abs(e.z)) < 6 + 0.7 + 0.2 && Math.abs(e.y) < 0.05 ? null : JSON.stringify(e) },
];
for (const row of ROWS) {
  const g = boxWorld(row.boxes, row.collide);
  const from = { x: row.from[0], y: row.from[1], z: row.from[2] };
  const t0 = performance.now(), n0 = navStats.probes; const r: any = g.route(from, row.to); const ms = performance.now() - t0, probes = navStats.probes - n0;
  const said = "points" in r ? `arrived at ${JSON.stringify(r.points.at(-1))}` : r.refusal;
  if (row.refused) check(row.name, "refusal" in r && row.refused.test(r.refusal) && (row.maxProbes === undefined || probes <= row.maxProbes), `${probes} probes, ${ms.toFixed(0)} ms: ${said}`);
  else { const why = "points" in r ? row.arrives!(r.points.at(-1), r, from) : "refused"; check(row.name, why === null, `${said} ${why ?? ""}`); }
}
{
  // floors finished with a thin layer: a slab 3.1–3.28 under a 2cm skin to
  // 3.3, and the same at 6.1–6.3 — a hidden face 2cm below each floor. The
  // floor scan steps 2cm under every surface it finds, onto that hidden face.
  const g = boxWorld([[-4, 3.1, -4, 4, 3.28, 4], [-4, 3.28, -4, 4, 3.3, 4], [-4, 6.1, -4, 4, 6.28, 4], [-4, 6.28, -4, 4, 6.3, 4]]);
  const ls = g.layers(g.cell(0.5), g.cell(0.5)).map((y: number) => +y.toFixed(2));
  check("floors finished with a thin layer are all floors: the roof, the storey under it, the ground",
    [6.3, 3.3, 0].every((y) => ls.some((v: number) => Math.abs(v - y) < 0.02)), JSON.stringify(ls));
  const under = C.surfaceUnder(0.5, 0.5, flat, 6.28).y;
  check("...because a surface just above the limit no longer hides the rest of the thing below it",
    under < 6.2 && under > 3, `surfaceUnder(maxY 6.28) = ${under.toFixed(3)}`);
}
{
  // 20× scale: ten thin layers strictly inside the 1 world cm head start
  // (6.2805–6.2885m) over a slab topped at 6.2795m — kills both a cast cap
  // (>8 faces above maxY) and any local-unit step-down epsilon at 20× scale.
  const S = 20, layers: number[][] = [[-4, 6.0, -4, 4, 6.2795, 4]];
  for (let k = 0; k < 10; k++) layers.push([-4, 6.2805 + 0.0008 * k, -4, 4, 6.2813 + 0.0008 * k, 4]);
  C.clearColliders();
  const geom = mergeGeometries(layers.map(([x0, y0, z0, x1, y1, z1]) => {
    const b = new THREE.BoxGeometry((x1 - x0) / S, (y1 - y0) / S, (z1 - z0) / S);
    b.translate((x0 + x1) / 2 / S, (y0 + y1) / 2 / S, (z0 + z1) / 2 / S);
    return b.index ? b.toNonIndexed() : b;
  }), false);
  const m = new THREE.Mesh(geom, undefined); m.scale.setScalar(S); m.updateMatrixWorld(true);
  C.fitCollider("scaled", m, { collide: "exact" });
  const r = C.surfaceUnder(0.5, 0.5, flat, 6.28);
  check("at 20× scale, a stack of thin layers above the limit doesn't hide the slab beneath them",
    r.onto === "scaled" && r.y > 6.27 && r.y <= 6.28 + 1e-6, JSON.stringify(r));
}
{
  const { BODY_AVOID_R, autoWalkStep } = await import("../../shared/spawn.js");
  // Dynamic body avoidance in open space: route curves around a standing person at (0, 0, 0)
  C.clearColliders();
  const gOpen = makeNavGrid(probe);
  const blocker = { x: 0, y: 0, z: 0 };
  const segMinDist = (pts: { x: number; z: number }[], o: { x: number; z: number }) => {
    let best = Infinity;
    for (let i = 0; i < pts.length - 1; i++) {
      const a = pts[i], b = pts[i + 1], dx = b.x - a.x, dz = b.z - a.z, l2 = dx * dx + dz * dz;
      const t = l2 > 1e-12 ? Math.max(0, Math.min(1, ((o.x - a.x) * dx + (o.z - a.z) * dz) / l2)) : 0;
      best = Math.min(best, Math.hypot(a.x + dx * t - o.x, a.z + dz * t - o.z));
    }
    return best;
  };
  const rDetour: any = gOpen.route({ x: -3, y: 0, z: 0 }, { x: 3, z: 0, y: 0, avoid: [blocker] });
  const minClear = "points" in rDetour ? segMinDist([{ x: -3, z: 0 }, ...rDetour.points], blocker) : -1;
  check("navgrid avoid: routes around a standing body in open space instead of walking through them",
    "points" in rDetour && rDetour.points.length >= 2 && minClear >= BODY_AVOID_R - 0.05,
    JSON.stringify({ pts: rDetour.points, minClear }));

  // Target right on top of a standing body: expands goal search and lands cleanly beside them
  const rTarget: any = gOpen.route({ x: -3, y: 0, z: 0 }, { x: 0, z: 0, y: 0, avoid: [blocker] });
  const end = "points" in rTarget ? rTarget.points.at(-1) : null;
  const endSep = end ? Math.hypot(end.x - blocker.x, end.z - blocker.z) : -1;
  check("navgrid avoid: destination right on top of a person lands beside them outside BODY_AVOID_R",
    !!end && endSep >= BODY_AVOID_R - 1e-6 && endSep <= 1.25,
    JSON.stringify({ end, endSep }));

  // Intentional close approach (0.35 m, outside CORE_RADIUS_M): from the far side curves around the person's core
  // instead of cutting through their middle (0.000 m), and lands cleanly at (0, 0.35).
  const rClose: any = gOpen.route({ x: 0, y: 0, z: -2 }, { x: 0, z: 0.35, y: 0, avoid: [blocker] });
  const endClose = "points" in rClose ? rClose.points.at(-1) : null;
  const closePass = "points" in rClose ? segMinDist([{ x: 0, z: -2 }, ...rClose.points], blocker) : -1;
  check("navgrid avoid: far-side close approach (0.35 m) curves around the person's core instead of cutting through (0,0)",
    !!endClose && Math.hypot(endClose.x, endClose.z - 0.35) < 0.05 && closePass >= 0.25,
    JSON.stringify({ pts: rClose.points, endClose, closePass }));

  // No dead band just past BODY_AVOID_R (0.66 m lands at 0.66 m, not snapped to 0.81 m)
  const rEdge: any = gOpen.route({ x: 0, y: 0, z: 3 }, { x: 0, z: 0.66, y: 0, avoid: [blocker] });
  const endEdge = "points" in rEdge ? rEdge.points.at(-1) : null;
  check("navgrid avoid: destination just outside BODY_AVOID_R (0.66 m) lands at 0.66 m without dead-band snap",
    !!endEdge && Math.hypot(endEdge.x, endEdge.z - 0.66) < 0.05,
    JSON.stringify(endEdge));

  // Long 130 m open-field walk with TWO distant bystanders on the line: sidesteps both cleanly
  const b1 = { x: 40, y: 0, z: 0 }, b2 = { x: 90, y: 0, z: 0 };
  const rLong: any = gOpen.route({ x: 0, y: 0, z: 0 }, { x: 130, z: 0, y: 0, avoid: [b1, b2] });
  const longPts = "points" in rLong ? [{ x: 0, z: 0 }, ...rLong.points] : [];
  const longClear1 = longPts.length ? segMinDist(longPts, b1) : -1;
  const longClear2 = longPts.length ? segMinDist(longPts, b2) : -1;
  check("navgrid sidestep: 130 m walk with two distant bystanders sidesteps both cleanly",
    "points" in rLong && Math.hypot(rLong.points.at(-1).x - 130, rLong.points.at(-1).z) < 0.05 && longClear1 >= BODY_AVOID_R - 0.05 && longClear2 >= BODY_AVOID_R - 0.05,
    JSON.stringify({ pts: rLong.points?.length, longClear1, longClear2 }));

  // Ring of 8 bodies at 1.0 m radius around (0,0): sidestep tier 1 (CORE_RADIUS_M) reaches center without cutting through any core
  const ring = Array.from({ length: 8 }, (_, k) => {
    const a = (k * Math.PI * 2) / 8;
    return { x: Math.cos(a), y: 0, z: Math.sin(a) };
  });
  const rRing: any = gOpen.route({ x: -3, y: 0, z: 0 }, { x: 0, z: 0, y: 0, avoid: ring });
  const ringMinCore = "points" in rRing
    ? Math.min(...ring.map((b) => segMinDist([{ x: -3, z: 0 }, ...rRing.points], b)))
    : -1;
  check("navgrid sidestep: ring of 8 bodies at 1 m falls back to CORE_RADIUS_M tier, keeping clear of every core",
    "points" in rRing && Math.hypot(rRing.points.at(-1).x, rRing.points.at(-1).z) < 0.25 && ringMinCore >= 0.25,
    JSON.stringify({ pts: rRing.points, ringMinCore }));

  // 130 m walk across a line of 25 bystanders: bounded probe cost (no stall) and never refuses
  let crowdProbes = 0;
  const gCrowd = makeNavGrid({
    surfaceUnder: () => 0,
    stand: () => { crowdProbes++; return { ground: 0, push: 0 }; },
  });
  const line25 = Array.from({ length: 25 }, (_, i) => ({ x: 65, y: 0, z: (i - 12) * 0.9 }));
  const rCrowd: any = gCrowd.route({ x: 0, y: 0, z: 0 }, { x: 130, y: 0, z: 0, avoid: line25 });
  check("navgrid sidestep: 130 m walk across a line of 25 bystanders succeeds with bounded probe cost",
    "points" in rCrowd && Math.hypot(rCrowd.points.at(-1).x - 130, rCrowd.points.at(-1).z) < 0.3 && crowdProbes <= 20_000,
    JSON.stringify({ crowdProbes, ok: "points" in rCrowd, pts: rCrowd.points?.length }));

  // Enclosed 10x10 m walled yard with ONE 1.0 m doorway (no way around outside): bystander in doorway does not trap or stall
  const gYard = boxWorld([
    [-5.2, 0, -5.2, -4.8, 3, 5.2], // west wall
    [-5.2, 0, -5.2, 5.2, 3, -4.8], // north wall
    [-5.2, 0, 4.8, 5.2, 3, 5.2],   // south wall
    [4.8, 0, -5.2, 5.2, 3, -0.5],  // east wall north of 1.0 m door
    [4.8, 0, 0.5, 5.2, 3, 5.2],    // east wall south of 1.0 m door
  ], "exact");
  const pBefore = navStats.probes;
  const rDoor: any = gYard.route({ x: 0, y: 0, z: 0 }, { x: 7, z: 0, y: 0, avoid: [{ x: 5, y: 0, z: 0 }] });
  const yardProbes = navStats.probes - pBefore;
  check("navgrid sidestep: bystander sealing the only 1 m doorway of an enclosed 10 m yard falls straight through with low probe cost (< 2000)",
    "points" in rDoor && Math.hypot(rDoor.points.at(-1).x - 7, rDoor.points.at(-1).z) < 0.3 && yardProbes < 2000,
    JSON.stringify({ rDoor, yardProbes }));

  // Sidestep budget fallback: an 80 m x 1.0 m narrow corridor with 14 bystanders naturally exhausts NAV_SIDESTEP_PROBES;
  // route() must fall back to the plain static route instead of refusing.
  const gCorridor = boxWorld([
    [-2, 0, -1.0, 82, 3, -0.5], // north wall
    [-2, 0, 0.5, 82, 3, 1.0],   // south wall
  ], "exact");
  const corridorCrowd = Array.from({ length: 14 }, (_, k) => ({ x: 5 + k * 5, y: 0, z: 0 }));
  const pCorridor0 = navStats.probes;
  const rCorridor: any = gCorridor.route({ x: 0, y: 0, z: 0 }, { x: 80, z: 0, y: 0, avoid: corridorCrowd });
  const corridorProbes = navStats.probes - pCorridor0;
  check("navgrid sidestep: exceeding NAV_SIDESTEP_PROBES falls back to the plain static route (never refuses)",
    corridorProbes >= NAV_SIDESTEP_PROBES && "points" in rCorridor && rCorridor.points.length === 1 && Math.hypot(rCorridor.points[0].x - 80, rCorridor.points[0].z) < 0.3,
    JSON.stringify({ corridorProbes, limit: NAV_SIDESTEP_PROBES, rCorridor }));

  // Browser click-to-walk (autoWalkStep + wall-aware sidestep) through an occupied doorway: never pushed into doorframe,
  // arrives cleanly across 0.9–1.4 m doorway sweep, sidesteps in open space, while a solid wall still reports "blocked".
  {
    const simDoorWalk = (doorWidth: number, startZ: number, personX: number, personZ: number, solid = false, speed = 2.6, dt = 1 / 60) => {
      const half = doorWidth / 2, bodyR = 0.2, wallHalfT = 0.15;
      const clampWall = (x: number, z: number): [number, number] => {
        const inWallZ = Math.abs(z) < wallHalfT + bodyR;
        if (!inWallZ) return [x, z];
        const inOpening = !solid && Math.abs(x) <= half - bodyR;
        if (inOpening) return [x, z];
        const dzOut = (wallHalfT + bodyR) - Math.abs(z);
        if (!solid && Math.abs(x) < half) {
          const dxIn = Math.abs(x) - (half - bodyR);
          if (dxIn < dzOut) return [Math.sign(x || 1) * (half - bodyR), z];
        }
        return [x, Math.sign(z || -1) * (wallHalfT + bodyR)];
      };
      const ok = (p: any, q: any) => {
        const dist = Math.hypot(q.x - p.x, q.z - p.z), steps = Math.max(1, Math.ceil(dist / 0.15));
        for (let i = 1; i <= steps; i++) {
          const t = i / steps, x = p.x + (q.x - p.x) * t, z = p.z + (q.z - p.z) * t;
          const [cx, cz] = clampWall(x, z);
          if (Math.hypot(cx - x, cz - z) >= 0.05) return null;
        }
        return { x: q.x, y: q.y, z: q.z };
      };
      let x = 0, z = startZ, minBodyDist = Infinity;
      const a: any = { x: 0, z: 2.5, t0: 0, ms: 10_000, best: Math.hypot(0 - x, 2.5 - z), bestAt: 0 };
      const occupied = [[personX, 0, personZ]];
      const maxSteps = Math.ceil(10 / dt);
      for (let step = 0; step < maxSteps; step++) {
        const now = step * dt * 1000;
        minBodyDist = Math.min(minBodyDist, Math.hypot(x - personX, z - personZ));
        const r = autoWalkStep(a, [x, 0, z], occupied, now, ok);
        if (r.done) return { done: r.done, minBodyDist, endDist: Math.hypot(a.x - x, a.z - z) };
        [x, z] = clampWall(x + r.dir[0] * speed * dt, z + r.dir[1] * speed * dt);
      }
      return { done: "timeout", minBodyDist, endDist: Math.hypot(a.x - x, a.z - z) };
    };
    const door1m = simDoorWalk(1.0, -2.5, 0, 0);
    const solidWall = simDoorWalk(1.0, -2.5, 0, 0, true);
    const openSpace = simDoorWalk(20, -2.5, 0, 0);
    let sweepTotal = 0, sweepBlocked = 0;
    for (const w of [0.9, 1.0, 1.2, 1.4]) {
      for (const sz of [-2.5, -1.6, -1.0]) {
        for (const px of [-0.25, 0, 0.25]) {
          for (const pz of [-0.3, 0, 0.3]) {
            sweepTotal++;
            if (simDoorWalk(w, sz, px, pz).done !== "arrived") sweepBlocked++;
          }
        }
      }
    }
    check("autoWalkStep (sidestep): 1 m doorway & 0.9–1.4 m sweep never block, open space sidesteps (>= 0.6 m), solid wall still blocks",
      door1m.done === "arrived" && solidWall.done === "blocked" && sweepBlocked === 0 && openSpace.done === "arrived" && openSpace.minBodyDist >= 0.6,
      JSON.stringify({ door1m, solidWall, openSpace, sweepTotal, sweepBlocked }));

    // Low-fps (10–15 fps at 4 m/s, step size 27–40 cm > 12 cm): passing a detour waypoint must advance past it
    // instead of oscillating around the waypoint and stalling partway as "blocked".
    const fps15 = simDoorWalk(20, -2.5, 0, 0, false, 4.0, 1 / 15);
    const fps12 = simDoorWalk(20, -2.5, 0, 0, false, 4.0, 1 / 12);
    const fps10 = simDoorWalk(20, -2.5, 0, 0, false, 4.0, 1 / 10);
    const lowFpsOk = (r: any) => (r.done === "arrived" || r.endDist < 0.5) && r.minBodyDist >= 0.55;
    check("autoWalkStep (sidestep): 10–15 fps steps at 4 m/s pass detour waypoints cleanly without stalling partway",
      lowFpsOk(fps15) && lowFpsOk(fps12) && lowFpsOk(fps10),
      JSON.stringify({ fps15, fps12, fps10 }));
  }

  // findSeat with occupied bodies: someone standing next to a chair on the floor (y=0) does NOT block sitting,
  // while someone seated on the chair (y=topY) skips it and picks a free lateral slot on a wide bench.
  C.clearColliders();
  const chair = new THREE.Mesh(new THREE.BoxGeometry(0.6, 0.5, 0.6), undefined);
  chair.position.set(0, 0.25, 0); chair.updateMatrixWorld(true);
  C.fitCollider("chair1", chair, { collide: "box" });
  const freeChair = C.findSeat({ x: 0.4, y: 0, z: 0 }, 1.2, null, []);
  const bystanderStanding = C.findSeat({ x: 0.4, y: 0, z: 0 }, 1.2, null, [[0.55, 0, 0]]);
  const takenChair = C.findSeat({ x: 0.4, y: 0, z: 0 }, 1.2, null, [[0, freeChair?.y ?? 0.75, 0]]);
  check("findSeat: someone standing beside a 0.6 m chair does not block sitting, while someone seated on it does",
    freeChair?.id === "chair1" && bystanderStanding?.id === "chair1" && takenChair === null,
    JSON.stringify({ freeChair, bystanderStanding, takenChair }));

  C.clearColliders();
  const bench = new THREE.Mesh(new THREE.BoxGeometry(2.2, 0.5, 0.6), undefined);
  bench.position.set(0, 0.25, 0); bench.updateMatrixWorld(true);
  C.fitCollider("bench1", bench, { collide: "box" });
  const benchFree = C.findSeat({ x: 0.7, y: 0, z: 0.2 }, 1.2, null, []);
  const benchSlot = C.findSeat({ x: 0.7, y: 0, z: 0.2 }, 1.2, null, [[0, benchFree?.y ?? 0.75, 0]]);
  check("findSeat: picks a free lateral slot on a wide bench when the center is occupied",
    benchSlot?.id === "bench1" && Math.hypot(benchSlot.x - 0, benchSlot.z - 0) >= BODY_AVOID_R,
    JSON.stringify(benchSlot));

  // Avatar-size-aware clearance (Item 10): real horizontal width × scale, capped at BODY_AVOID_MAX_R.
  const { bodyHalfWidthFromGltf } = await import("../../shared/contact.js");
  const { bodyAvoidRadius, BODY_AVOID_MIN_R, BODY_AVOID_MAX_R, BODY_SIT_STEP_M, pickSpawnPos, pickBesidePos } = await import("../../shared/spawn.js");
  const { readFileSync } = await import("node:fs");
  const claudeRig = JSON.parse(readFileSync(new URL("../fixtures/claude-rig.json", import.meta.url), "utf8"));
  // Attach wide T-pose outstretched-arm mesh bounds to claudeRig so falling back to meshBounds would fail (~0.85 m instead of ~0.30 m).
  const meshedHuman = {
    ...claudeRig,
    meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }],
    accessors: [{ min: [-0.85, 0, -0.15], max: [0.85, 1.6, 0.15] }],
    nodes: claudeRig.nodes.map((n: any, i: number) => (i === 0 ? { ...n, mesh: 0 } : n)),
  };
  const humanHw = bodyHalfWidthFromGltf(meshedHuman);
  const cloudGltf = {
    nodes: [{ mesh: 0 }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }],
    accessors: [{ min: [-0.668, 0.603, -0.23], max: [0.668, 1.782, 0.32] }],
  };
  const cloudHw = bodyHalfWidthFromGltf(cloudGltf);
  const rDef = bodyAvoidRadius(undefined, 1), rFloor = bodyAvoidRadius(0.1, 0.5), rSmall = bodyAvoidRadius(0.3, 0.5), rBig = bodyAvoidRadius(0.3, 2.0);
  const rCloud = bodyAvoidRadius(cloudHw!, 1.0), rGiant = bodyAvoidRadius(cloudHw!, 2.0), rHuge = bodyAvoidRadius(5.0, 2.0);
  check("avatar-width clearance: humanoid uses shoulder span (no T-pose inflation), non-humanoid uses mesh width, floor/cap enforced",
    humanHw != null && humanHw >= 0.25 && humanHw <= 0.40
    && cloudHw != null && Math.abs(cloudHw - 0.668) < 1e-3
    && rDef === BODY_AVOID_R && rFloor === BODY_AVOID_MIN_R && rSmall >= BODY_AVOID_MIN_R && rSmall < BODY_AVOID_R
    && rBig > BODY_AVOID_R && rBig < BODY_AVOID_MAX_R
    && rCloud > rBig && rGiant === BODY_AVOID_MAX_R && rHuge === BODY_AVOID_MAX_R,
    JSON.stringify({ humanHw, cloudHw, rDef, rFloor, rSmall, rBig, rCloud, rGiant, rHuge }));

  // Open space gives wide/scaled bodies wider clearance, caps giant avoidance near BODY_AVOID_MAX_R (not 4.0 m),
  // and a giant in a 1 m doorway still lets walkers pass straight through.
  C.clearColliders();
  const gOpen2 = makeNavGrid(probe);
  const rWideNav: any = gOpen2.route({ x: -4, y: 0, z: 0 }, { x: 4, z: 0, y: 0, avoid: [{ x: 0, y: 0, z: 0, r: 1.05 }] });
  const wideMinD = segMinDist([{ x: -4, y: 0, z: 0 }, ...rWideNav.points], { x: 0, z: 0 });
  const rCappedNav: any = gOpen2.route({ x: -6, y: 0, z: 0 }, { x: 6, z: 0, y: 0, avoid: [{ x: 0, y: 0, z: 0, r: 4.0 }] });
  const cappedMinD = segMinDist([{ x: -6, y: 0, z: 0 }, ...rCappedNav.points], { x: 0, z: 0 });
  const gGiantDoor = boxWorld([[4.8, 0, -6, 5.2, 3, -0.5], [4.8, 0, 0.5, 5.2, 3, 6]], "exact");
  const rGiantDoor: any = gGiantDoor.route({ x: 0, y: 0, z: 0 }, { x: 8, z: 0, y: 0, avoid: [{ x: 5, y: 0, z: 0, r: 4.0 }] });
  check("navgrid avatar-width: 1.05 m body clears wide, giant r=4.0 is capped near BODY_AVOID_MAX_R, and 1 m doorway walks straight through",
    !rWideNav.refusal && wideMinD >= 1.0
    && !rCappedNav.refusal && cappedMinD >= BODY_AVOID_MAX_R - 0.05 && cappedMinD < 2.2
    && !rGiantDoor.refusal && Math.hypot(rGiantDoor.points.at(-1).x - 8, rGiantDoor.points.at(-1).z) < 0.2,
    JSON.stringify({ wideMinD, cappedMinD, rGiantDoor }));

  // pickSpawnPos, pickBesidePos (including bare-sit fallback sep preservation), and findSeat honor per-body { x, y, z, r }.
  const spawnWide = pickSpawnPos({ pos: [0, 0, 0], radius: 2.0 }, { occupied: [{ x: 0, y: 0, z: 0, r: 1.1 }] });
  const besideWide = pickBesidePos([0.5, 0, 0], { occupied: [{ x: 0, y: 0, z: 0, r: 1.1 }], maxRadius: 2.0 });
  // Direct step blocked by wall -> spiral fallback MUST preserve bare-sit sep (0.60 m), not jump to 0.95 m!
  const besideSitFallback = pickBesidePos([0, 0, 0], {
    occupied: [{ x: 0, y: 0, z: 0, r: BODY_AVOID_R }],
    triggerDist: 0.3, minSep: BODY_SIT_STEP_M, maxRadius: 2.0,
    isClear: (p: number[]) => p[0] < 0.2,
  });
  const sitFallbackDist = Math.hypot(besideSitFallback[0], besideSitFallback[2]);
  C.clearColliders();
  const wideBench = new THREE.Mesh(new THREE.BoxGeometry(2.8, 0.5, 0.6), undefined);
  wideBench.position.set(0, 0.25, 0); wideBench.updateMatrixWorld(true);
  C.fitCollider("wideBench", wideBench, { collide: "box" });
  const wbFree = C.findSeat({ x: 0.7, y: 0, z: 0.2 }, 1.5, null, []);
  const wbTakenByGiant = C.findSeat({ x: 0.7, y: 0, z: 0.2 }, 1.5, null, [{ x: 0, y: wbFree?.y ?? 0.75, z: 0, r: 1.2 }]);
  check("pickSpawnPos, pickBesidePos (preserving bare-sit sep on fallback), and findSeat honor per-body {x,y,z,r}",
    Math.hypot(spawnWide[0], spawnWide[2]) >= 1.35
    && Math.hypot(besideWide[0], besideWide[2]) >= 1.35
    && sitFallbackDist >= BODY_SIT_STEP_M - 0.01 && sitFallbackDist < 0.85
    && wbTakenByGiant === null,
    JSON.stringify({ spawnWide, besideWide, besideSitFallback, sitFallbackDist, wbTakenByGiant }));
}
console.log(`\n${tally.passed} passed, ${tally.failed} failed`);
process.exit(tally.failed ? 1 : 0);
