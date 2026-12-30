// gate: timeout=320
// bun test/server/nav-grid-test.ts — walk_to routes through placed models.
//
// shared/nav-grid.js plans against the same colliders the feet are moved by
// (agent-mesh-collision-test covers the feet). Here a real WorldAgent, on an
// isolated sequencer, is given ONE walk_to per destination and has to find
// its own way: in through the door, up the stair, along the upper floor, down
// again, out and round the building; to stay on its own storey unless told
// otherwise; to be refused — with a reason — where there is no way (a sealed
// room); and to keep the single straight leg it always had on open ground.
process.env.AGENT_BODY_ENGINE = "verlet";
process.env.WORLD_TOKEN = "";
const { MOVER } = await import("../../shared/mover.js");
const { navStats, NAV_MAX_PROBES } = await import("../../shared/nav-grid.js");   // the agent's grids count here: a plan's work, not its ms
const { FLOOR, UPPER, RISE, GOING, STAIR_FOOT, boxes, buildGlb } = await import("../fixtures/two-storey-fixture.ts");
const { scratchSequencer, mkCheck, sleep, legacyVerb, sceneId, trackTicks } = await import("../harness/harness.ts");
const { tryUntil } = await import("../gate/wait.ts");
const { supportShape } = await import("../../mcpl/physics.ts");
const { check, tally } = mkCheck();
const OPEN_PROBES = 1000, LONG_PROBES = 10_000;   // ~5× the probes these plans make (195, 1906 on 11-16): a plan doing 5× the work is a finding
const OPEN_READS = 6000, LONG_READS = 175_000;     // the same for the collider entries those probes read (1224, 34664 on 12-02)

const h = await scratchSequencer("navgrid", { serverEnv: { SKIP_OPT_SWEEP: "1", TRUST_NAMES: "1" }, worlds: ["navgrid"], owner: "router", portFrom: 9460 });
const { WorldAgent } = await import("../../mcpl/agent.ts");
const a: any = new WorldAgent({ name: "router", world: "navgrid", url: h.BASE.replace("http", "ws") + "/ws", tickEveryMs: trackTicks(MOVER.walk.run) });
const near = (v: number, want: number, tol = 0.05) => Math.abs(v - want) <= tol;
const at = () => `(${a.pos.x.toFixed(2)}, ${a.pos.y.toFixed(3)}, ${a.pos.z.toFixed(2)})`;
try {
  await a.connect();
  const upload = async (name: string, list: any[]) =>
    ((await (await fetch(`${h.BASE}/upload?name=${name}`, { method: "POST", body: await buildGlb(list) })).json()) as { path: string }).path;
  const gy = a.heightAt(0, 0);
  await legacyVerb(a, "spawn", { id: "tower", lib: await upload("two-storey", boxes), pos: [0, gy, 0], yaw: 0 });
  // a sealed room 12m west: four walls, no door
  const SX = -12;
  await legacyVerb(a, "spawn", { id: "vault", lib: await upload("vault", [
    [-2.5, 0, -2.5, 2.5, 0.2, 2.5],
    [-2.5, 0.2, -2.5, -2.3, 3, 2.5], [2.3, 0.2, -2.5, 2.5, 3, 2.5],
    [-2.3, 0.2, -2.5, 2.3, 3, -2.3], [-2.3, 0.2, 2.3, 2.3, 3, 2.5],
  ]), pos: [SX, a.heightAt(SX, 0), 0], yaw: 0 });
  await tryUntil("the tower's and vault's supports are registered", () => a.ground.supportIds?.get(sceneId(a, "tower")) && a.ground.supportIds?.get(sceneId(a, "vault")), { ms: 5000, step: 50 });
  await a.ground.supportReady();
  await sleep(300);
  const { colliders } = await import("../../client/lib/colliders.js");
  let touches = 0;
  for (const e of colliders.values()) {
    let obj = e.obj;
    Object.defineProperty(e, "obj", { configurable: true, get: () => { touches++; return obj; }, set: (v) => { obj = v; } });
  }

  // each destination is ONE walk_to; the planner finds the way
  const go = async (x: number, z: number, y?: number) => {
    const ok = await a.walkTo(x, z, true, 60_000, 0.01, y);
    return { ok, refusal: a.walkRefusal, stall: a.walkStall ?? a.walkStopReason ?? (a.lastWalkRefusal ? JSON.stringify(a.lastWalkRefusal) : null) };
  };

  {
    // Starloft, 12-28: ivy hung from the ceiling, one box from 2.3 m up, and no agent could walk under it: the planner's look at the
    // head's band (physics.ts navProbe) reached half a body above the head. Each canopy covers its spot with room all round it
    const lib = await upload("canopy", [[-2, 0, -2, 2, 0.3, 2]]);
    const under = async (id: string, x: number, up: number) => {
      const y = a.heightAt(x, 12); await legacyVerb(a, "spawn", { id, lib, pos: [x, y + up, 12], yaw: 0, collide: "box" });
      await tryUntil(`${id} is fitted`, () => supportShape(`${a.world}/${sceneId(a, id)}`), { ms: 5000, step: 25 });
      const r = await go(x, 12, y); return { r, there: r.ok && Math.hypot(a.pos.x - x, a.pos.z - 12) < 0.05 && near(a.pos.y, y) };
    };
    const high = await under("canopy-high", 6, MOVER.body.height + 0.1), low = await under("canopy-low", -6, MOVER.body.height - 0.05);   // lower than 1.56 m the look at the feet has it already
    check("a body walks under a box that hangs just above its head", high.there, `${at()} ${high.r.refusal ?? high.r.stall ?? ""}`);
    check("...and not under one that hangs lower than its head", !low.r.ok && !!low.r.refusal, `${at()} ${low.r.refusal ?? low.r.stall ?? ""}`);
    for (const id of ["canopy-high", "canopy-low"]) await legacyVerb(a, "remove", { id });
    // the authority is asked for each stretch at a height on the line from the leg's start to its end: on a leg that is level and then
    // steps up, it stands above the floor before the step, and a box that clears the feet's own head stopped the walk halfway
    const y = a.heightAt(6, 12); await go(6, 5, y);
    await legacyVerb(a, "spawn", { id: "canopy-by-step", lib: await upload("canopy-short", [[-2, 0, -1.5, 2, 0.3, 1.5]]), pos: [6, y + MOVER.body.height + 0.1, 11.5], yaw: 0, collide: "box" });
    await legacyVerb(a, "spawn", { id: "kerb", lib: await upload("kerb", [[-3, 0, 0, 3, 0.28, 4]]), pos: [6, y, 14], yaw: 0, collide: "box" });
    for (const id of ["canopy-by-step", "kerb"]) await tryUntil(`${id} is fitted`, () => supportShape(`${a.world}/${sceneId(a, id)}`), { ms: 5000, step: 25 });
    const up = await go(6, 16, y + 0.28);
    check("a walk under a low box and then up a step arrives", up.ok && near(a.pos.y, y + 0.28), `${at()} ${up.refusal ?? up.stall ?? ""}`);
    for (const id of ["canopy-by-step", "kerb"]) await legacyVerb(a, "remove", { id });
  }
  await a.walkTo(0, 6, true);
  {
    const r = await go(-1.5, -2.2, UPPER);
    check("from outside, one walk_to with y reaches the upper floor — in at the door, up the stair",
      r.ok && near(a.pos.y, gy + UPPER) && Math.hypot(a.pos.x + 1.5, a.pos.z + 2.2) < 0.05, `${at()} ${r.refusal ?? r.stall ?? ""}`);
  }
  {
    const r = await go(-2.0, 2.0);
    check("a walk across the upper floor without y stays upstairs (the body's own storey)",
      r.ok && near(a.pos.y, gy + UPPER), `${at()} ${r.refusal ?? r.stall ?? ""}`);
  }
  {
    // (2.2, 0.1) is over the stair, mid-tread: that tread is where a body can stand there
    const tread = Math.ceil((STAIR_FOOT - 0.1) / GOING);
    const r = await go(2.2, 0.1);
    check("a point over the stairwell ends on the stair's tread there (the end pose only; the route isn't checked)",
      // the feet are the mover's capsule (r 0.2, shared/mover.js) on colliders.js's floor rule, which stands a
      // body on the highest tread its footprint overlaps within a step — at (2.2, 0.1) that can be the next tread up
      // (z 0 is its edge). Within one riser of the tread there, and a tread: never the floor below, never the landing
      r.ok && Math.abs(a.pos.y - (gy + FLOOR + tread * RISE)) <= RISE + 0.01 && Math.hypot(a.pos.x - 2.2, a.pos.z - 0.1) < 0.6, `${at()} want y ${(gy + FLOOR + tread * RISE).toFixed(3)} (± a riser) ${r.refusal ?? r.stall ?? ""}`);
  }
  {
    // from upstairs to a point with no upper storey: the lowest floor there
    const r = await go(0, 5);
    check("from upstairs, a point outside without y is reached on the ground (no floor there at the body's height)",
      r.ok && near(a.pos.y, a.heightAt(0, 5)), `${at()} ${r.refusal ?? r.stall ?? ""}`);
    await go(-1.5, -2.2, UPPER);
  }
  {
    const r = await go(-2.0, 2.0, 0);
    check("y picks the ground floor at a point with two storeys over it",
      r.ok && near(a.pos.y, gy + FLOOR), `${at()} ${r.refusal ?? r.stall ?? ""}`);
  }
  {
    const r = await go(-6, 0);
    check("from inside, a point outside the far wall is reached out the door and round the building",
      r.ok && near(a.pos.y, a.heightAt(-6, 0)) && Math.hypot(a.pos.x + 6, a.pos.z) < 0.05, `${at()} ${r.refusal ?? r.stall ?? ""}`);
  }
  {
    // from outside, (-2.9, 0) is inside the west wall: a body can stand just
    // outside it (two steps away) or just inside (round by the door)
    const r = await go(-2.9, 0);
    check("a destination inside a wall is reached on the side the body is on — not round by the door",
      r.ok && a.pos.x < -3.2 && Math.hypot(a.pos.x + 2.9, a.pos.z) < 0.7 && near(a.pos.y, a.heightAt(a.pos.x, a.pos.z)), `${at()} ${r.refusal ?? r.stall ?? ""}`);
  }
  {
    const before = at();
    const r = await go(SX, 0);
    check("a sealed room is refused, with the reason, and the body does not move",
      !r.ok && /no walkable way/.test(r.refusal ?? "") && at() === before, `${r.refusal} — ${at()}`);
  }
  {
    const r = await go(0, 0, 10);
    // y=10 is above everything: the surface at or below it is the upper floor
    check("y above the building picks its highest standing surface (the upper floor), not the roofless air",
      r.ok && near(a.pos.y, gy + UPPER), `${at()} ${r.refusal ?? r.stall ?? ""}`);
  }
  {
    await go(0, 6, 0);
    const t0 = performance.now(), n0 = navStats.probes, c0 = touches;
    const p = a.walkTo(6, 10, true);
    const legs = [a.target, ...a.legs].filter(Boolean);
    const planMs = performance.now() - t0, probes = navStats.probes - n0, tested = touches - c0;
    check("open ground keeps the single straight leg walk_to always walked", legs.length === 1, JSON.stringify(legs));
    check("...and planning it is cheap (few probes of the colliders)", probes < OPEN_PROBES, `${probes} probes, ${planMs.toFixed(0)}ms`);
    check("On the walk across open ground, each probe reads only a few collider entries", tested > 0 && tested < OPEN_READS, `${tested} reads for ${probes} probes`);
    await p;
  }
  {
    await go(0, 6, 0);
    const t0 = performance.now(), n0 = navStats.probes, c0 = touches;
    const p = a.walkTo(-1.5, -2.2, true, 60_000, 0.01, UPPER);
    const planMs = performance.now() - t0, probes = navStats.probes - n0, tested = touches - c0;
    // what one plan holds the process's event loop for (every agent in it waits), counted in probes of the colliders
    check("planning the longest route here (outside → door → stair → upper floor) is a bounded search, far inside the refusal budget",
      probes < LONG_PROBES && probes < NAV_MAX_PROBES, `${probes} probes, ${planMs.toFixed(0)}ms`);
    check("On the long route, the probes read a limited number of collider entries in total", tested > 0 && tested < LONG_READS, `${tested} reads for ${probes} probes`);
    const legs = [a.target, ...a.legs].filter(Boolean);
    check("...and is a handful of legs, not a cell-by-cell staircase", legs.length >= 3 && legs.length <= 12, `${legs.length} legs`);
    await p;
  }
  {
    // ledges: up to 0.4 m the feet step, whatever the thing collides as; over that, up to the body's height, they climb
    const slab = async (k: number, h2: number, collide: string) => { const x = 20 + 6 * k, id = `slab${k}`;
      await legacyVerb(a, "spawn", { id, lib: await upload(id, [[-1.2, 0, -1.2, 1.2, h2, 1.2]]), pos: [x, a.heightAt(x, 0), 0], yaw: 0, collide });
      await tryUntil(`${id}'s support is registered`, () => a.ground.supportIds?.get(sceneId(a, id)), { ms: 5000, step: 50 }); await a.ground.supportReady(); return x; };
    const rows: [string, number, string, "steps" | "climbs"][] = [["box", 1.2, "a stage", "climbs"], ["mesh", 1.2, "a stage", "climbs"], ["mesh", 0.45, "a low wall", "climbs"], ["box", 0.35, "a kerb", "steps"]];
    for (const [k, [shape, h2, what, want]] of rows.entries()) {
      const x = await slab(k, h2, shape), gy2 = a.heightAt(x, 0);
      const there = await go(x, 4, gy2);   // down off the last one
      check(`${k ? `...and down off the ${rows[k - 1][1]} m one, on to` : "to"} the next`, there.ok && near(a.pos.y, gy2), `${at()} ${there.refusal ?? there.stall ?? ""}`);
      const clips = new Set<string>(), tick = a.tick; a.tick = function () { tick.call(this); clips.add(this.clip); };
      const r = await go(x, 0, gy2 + h2); a.tick = tick;
      const up = near(a.pos.y, gy2 + h2) && Math.hypot(a.pos.x - x, a.pos.z) < 0.05;
      check(`${what} ${h2} m high, a ${shape}: the walk ${want} onto it, and the authority has the body there`,
        r.ok && up && clips.has("climb") === (want === "climbs") && !clips.has("jump") && Math.hypot(a.trackAt[1] - a.pos.y, a.trackAt[2] - a.pos.z) < 0.05,
        `${at()} track ${a.trackAt} ${[...clips]} ${r.refusal ?? r.stall ?? ""}`);
    }
  }
} finally {
  try { a.close(); } catch { /* gone */ }
  await h.cleanup(tally.failed || process.exitCode ? 1 : 0);
}
console.log(`${tally.passed} passed, ${tally.failed} failed`);
process.exit(tally.failed ? 1 : 0);
