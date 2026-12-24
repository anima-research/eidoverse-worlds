// gate: timeout=460
// bun test/mcpl/agent-mesh-collision-test.ts — an agent's body collides against
// the same fitted colliders a browser's does.
//
// The agent fits client/lib/colliders.js from each model's own triangles
// (server/geometry.ts collisionTriangles, decoded from the bytes /library
// serves) and steps its feet the way client/lib/player/controller.js steps a
// person's. This checks:
//   1. collisionTriangles: node transforms applied, orphans excluded, and a
//      draco-compressed copy (what /library usually serves) decodes so each
//      triangle's vertices lie within 1 cm of a distinct uncompressed
//      triangle's (winding not compared);
//   2. against an isolated sequencer, a real WorldAgent in a two-storey
//      building — standing on a raised floor, climbing a stair to the upper
//      floor and back down, staying downstairs under the upper floor,
//      standing up and rejoining upstairs, and stopping (saying so) at
//      something solid that appears in its way. Routing round things is
//      test/server/nav-grid-test.ts's subject;
//   3. model downloads are governed (a few at a time, none over the size limit);
//   4. a walk into a thing whose shape is still downloading waits for it.
process.env.AGENT_BODY_ENGINE = "verlet";
process.env.WORLD_TOKEN = "";
const { collisionTriangles } = await import("../../server/geometry.ts");
const { FLOOR, UPPER, boxes, buildGlb, boxMesh } = await import("../fixtures/two-storey-fixture.ts");
const { Document, NodeIO } = await import("@gltf-transform/core");
const { ALL_EXTENSIONS } = await import("@gltf-transform/extensions");
type Box = [number, number, number, number, number, number];
const { scratchSequencer, mkCheck, legacyVerb, sceneId, trackTicks } = await import("../harness/harness.ts");
const { tryUntil, until, pause } = await import("../gate/wait.ts");
const { supportShape } = await import("../../mcpl/physics.ts");
const { check, tally } = mkCheck();

const bounds = (p: Float32Array) => {
  const mn = [Infinity, Infinity, Infinity], mx = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < p.length; i += 3) for (let a = 0; a < 3; a++) { mn[a] = Math.min(mn[a], p[i + a]); mx[a] = Math.max(mx[a], p[i + a]); }
  return [mn, mx];
};

console.log("collisionTriangles:");
{
  const raw = await collisionTriangles(await buildGlb(boxes, { lift: 2, shift: 0.5 }));
  check("reads a GLB into one triangle soup", !!raw && raw.indices.length === boxes.length * 36);
  const [mn, mx] = bounds(raw!.positions);
  check("applies the node chain's world matrix (parent lifted 2m, child shifted 0.5m along x)",
    Math.abs(mn[1] - 2) < 1e-6 && Math.abs(mx[1] - 8.3) < 1e-6 && Math.abs(mn[0] + 2.5) < 1e-6 && Math.abs(mx[0] - 3.5) < 1e-6,
    `y ${mn[1]}..${mx[1]}`);
  check("leaves out mesh nodes no scene reaches", mx[0] < 10, `max x ${mx[0]}`);
  const plain = await collisionTriangles(await buildGlb(boxes)), dr = await collisionTriangles(await buildGlb(boxes, { draco: true }));
  const tris = (m: { positions: Float32Array; indices: Uint32Array }) => Array.from({ length: m.indices.length / 3 }, (_, t) =>
    [0, 1, 2].map((k) => Array.from(m.positions.subarray(m.indices[3 * t + k] * 3, m.indices[3 * t + k] * 3 + 3))));
  const unmatched = (a: number[][][], b: number[][][]) => {
    const used = new Set<number>();
    return a.filter((ta) => {
      const j = b.findIndex((tb, i) => !used.has(i) && ta.every((v) => tb.some((w) => Math.hypot(v[0] - w[0], v[1] - w[1], v[2] - w[2]) < 0.01)));
      if (j >= 0) used.add(j);
      return j < 0;
    });
  };
  const missed = dr && plain ? unmatched(tris(dr), tris(plain)) : null;
  check("decodes a draco-compressed copy so each triangle's vertices lie within 1 cm of a distinct uncompressed triangle's (winding not compared)",
    !!missed && dr!.indices.length === plain!.indices.length && missed.length === 0,
    missed ? `${dr!.indices.length / 3} tris (uncompressed ${plain!.indices.length / 3}), ${missed.length} unmatched, first ${JSON.stringify(missed[0])}` : "null");
  check("answers null for bytes that are not a GLB", (await collisionTriangles(new Uint8Array([1, 2, 3]))) === null);
  {
    // a second scene the browser never shows: its wall must not become solid
    const doc = new Document(), buf = doc.createBuffer();
    const mk = (l: Box[]) => { const { pos, idx } = boxMesh(l); return doc.createMesh().addPrimitive(doc.createPrimitive()
      .setAttribute("POSITION", doc.createAccessor().setType("VEC3").setArray(pos).setBuffer(buf))
      .setIndices(doc.createAccessor().setType("SCALAR").setArray(idx).setBuffer(buf))); };
    const shown = doc.createScene("shown").addChild(doc.createNode("floor").setMesh(mk([[-2, 0, -2, 2, 0.2, 2]])));
    doc.createScene("hidden").addChild(doc.createNode("wall").setMesh(mk([[40, 0, 40, 41, 3, 41]])));
    doc.getRoot().setDefaultScene(shown);
    const io = new NodeIO().registerExtensions(ALL_EXTENSIONS);
    const t = await collisionTriangles(await io.writeBinary(doc));
    const [, tmx] = t ? bounds(t.positions) : [[0], [99]];
    check("only the scene a browser shows becomes solid (a second scene's wall does not)", !!t && tmx[0] < 10, `max x ${tmx[0]}`);
  }
}

console.log("\nmodel downloads, governed:");
{
  const { WorldAgent, meshGovernor } = await import("../../mcpl/agent.ts");
  const glb = await buildGlb([[-1, 0, -1, 1, 1, 1]]);
  const huge = new Uint8Array(49 * 1024 * 1024);
  let open = 0, most = 0, served = 0;
  const srv = Bun.serve({ port: 0, async fetch(req) {
    const u = new URL(req.url);
    if (u.pathname === "/library/huge.glb") return new Response(huge);
    open++; most = Math.max(most, open); served++;
    await pause("each fetch is held open, so loads overlap", 150);
    open--;
    return new Response(glb);
  } });
  const g: any = new WorldAgent({ name: "governed", world: "gov", url: `ws://127.0.0.1:${srv.port}/ws` });
  const t0 = performance.now();
  const meshes = await Promise.all(Array.from({ length: 64 }, (_, i) => g.ground.meshFor(`m${i}.glb`)));
  check("64 unique models replayed at once download a few at a time, and all decode",
    most <= 3 && meshGovernor.maxActive <= 3 && served === 64 && meshes.every((m: any) => m?.indices?.length > 0),
    `at most ${most} at once (governor ${meshGovernor.maxActive}), ${served} served, ${(performance.now() - t0).toFixed(0)}ms`);
  check("...and nothing is left queued", meshGovernor.active === 0 && meshGovernor.queued === 0, JSON.stringify({ active: meshGovernor.active, queued: meshGovernor.queued }));
  const big = await g.ground.meshFor("huge.glb");
  const why = [...meshGovernor.fallbacks].find(([k]) => k.endsWith("huge.glb"))?.[1];
  check("a model over the size limit is not decoded (no mesh), and the fallback says why (the /geom stand-in isn't driven here)", big === null && /over the 50MB exact-collision limit/.test(why ?? ""), String(why));
  srv.stop(true);
}

console.log("\nan agent in a two-storey building (isolated sequencer):");
const h = await scratchSequencer("agent-mesh-collision", { serverEnv: { SKIP_OPT_SWEEP: "1", TRUST_NAMES: "1" }, worlds: ["meshcollide", "meshcollide-empty"], owner: "walker", portFrom: 9420 });
const { WorldAgent } = await import("../../mcpl/agent.ts");
const URL_ = h.BASE.replace("http", "ws") + "/ws";
let a: any = new WorldAgent({ name: "walker", world: "meshcollide", url: URL_, tickEveryMs: trackTicks() });
const near = (v: number, want: number, tol = 0.03) => Math.abs(v - want) <= tol;
/** The server holds the body's pose as it stands now: a pose sent after this call, then a reply behind it on the same socket. */
const poseLanded = async () => { const t = Date.now(); await until("a pose sent after the walk", () => a.selfObservedAt > t, { ms: 3000, step: 20 }); await a.request("help"); };
/** Close the body and wait for its socket to finish closing (the server remembers the pose on close, server.ts). */
const leave = async () => { a.close(); await until("the walker's socket is closed", () => a.ws?.readyState === 3, { ms: 3000, step: 20 }); };
const fitted = (n: string) => supportShape(`${a.world}/${sceneId(a, n)}`);
try {
  await a.connect();
  // the protocol: a founded world has bounds (±20 m); the test ground is at x 19–21
  const widened = await a.request("set", { id: "@world", component: "bounds", value: { min: [-100, -20, -100], max: [100, 60, 100] } });
  if (!widened?.ok) throw new Error(`setup: widening @world's bounds was refused: ${JSON.stringify(widened?.refused ?? widened)}`);
  const up = await fetch(`${h.BASE}/upload?name=two-storey`, { method: "POST", body: await buildGlb(boxes) });
  const { path } = await up.json() as { path: string };
  // the building sits on the ground under its own origin, wherever that is
  const gy = a.heightAt(0, 0);
  await legacyVerb(a, "spawn", { id: "tower", lib: path, pos: [0, gy, 0], yaw: 0 });
  await tryUntil("the tower's support is registered", () => a.ground.supportIds?.get(sceneId(a, "tower")), { ms: 5000, step: 50 });
  await a.ground.supportReady();
  await until("the tower is fitted exact", () => fitted("tower") === "exact", { ms: 5000, step: 25 });   // the fit is a detached registration
  // y: which floor at the destination, where it has more than one (navgrid)
  const walk = async (x: number, z: number, y?: number) => a.walkTo(x, z, false, 30_000, 0.01, y);

  check("starts outside, on the terrain", await walk(0, 5) && near(a.pos.y, a.heightAt(0, 5)), `y ${a.pos.y}`);
  check("walks in through the doorway onto the raised floor — feet ON it, not 0.3m under",
    await walk(0, 2) && near(a.pos.y, gy + FLOOR), `y ${a.pos.y.toFixed(3)} want ${(gy + FLOOR).toFixed(3)}`);
  check("crosses the hall beneath the upper floor and stays downstairs",
    await walk(-1.5, -1.5) && near(a.pos.y, gy + FLOOR), `y ${a.pos.y.toFixed(3)}`);
  await walk(0, 2);
  check("reaches the foot of the stair", await walk(2.2, 2.4) && near(a.pos.y, gy + FLOOR), `y ${a.pos.y.toFixed(3)}`);
  check("climbs the stair to the upper floor", await walk(2.2, -2.4, gy + UPPER) && near(a.pos.y, gy + UPPER), `y ${a.pos.y.toFixed(3)} want ${(gy + UPPER).toFixed(3)}`);
  check("walks across the upper floor, still upstairs", await walk(0, -2.4) && near(a.pos.y, gy + UPPER), `y ${a.pos.y.toFixed(3)}`);
  a.setPosture("idle");
  { let ticks = 0; const tick = a.tick; a.tick = () => { ticks++; tick.call(a); };
    await until("ten ticks standing still", () => ticks >= 10, { ms: 5000, step: 10 }); delete a.tick; }
  check("standing still upstairs does not drop it to the ground floor", near(a.pos.y, gy + UPPER), `y ${a.pos.y.toFixed(3)}`);
  // a seat is a socket child of the tower (its station's anim is the pose)
  await a.request("create", { id: "$bench", components: { parent: { to: sceneId(a, "tower") }, transform: { pos: [-0.8, UPPER + 0.45, -2.4], q: [0, 0, 0, 1], scale: [1, 1, 1] }, socket: { name: "bench" }, station: { anim: "sitchair" } } });
  await legacyVerb(a, "mount", { id: "walker", to: "tower", slot: "bench" });
  await tryUntil("the walker is seated", () => !!a.myOccupancy, { ms: 2000, step: 50 });
  await pause("seated for a few ticks", 500);
  check("sits on an upstairs seat", !!a.myOccupancy);
  check("stands up from it upstairs, not on the ground floor beneath",
    await walk(-0.2, -2.4) && near(a.pos.y, gy + UPPER), `y ${a.pos.y.toFixed(3)}`);
  // leave upstairs, come back: the body wakes where it was, at that height,
  // and holds it until the building's collider is fitted again — not on the
  // terrain under the building, which is all a fresh process knows at first
  await poseLanded();
  await leave();
  a = new WorldAgent({ name: "walker", world: "meshcollide", url: URL_, tickEveryMs: trackTicks() });
  await a.connect();
  await a.ground.supportReady();
  await tryUntil("the rejoined body stands upstairs", () => near(a.pos.y, gy + UPPER) && fitted("tower") === "exact", { ms: 3000, step: 25 });
  check("rejoins upstairs, standing on the upper floor it left from",
    near(a.pos.y, gy + UPPER) && Math.hypot(a.pos.x + 0.2, a.pos.z + 2.4) < 0.1, `at (${a.pos.x.toFixed(2)}, ${a.pos.y.toFixed(3)}, ${a.pos.z.toFixed(2)})`);
  {
    // lying upstairs after a fall, the ragdoll's root is ~0.68m BELOW the
    // floor holding it up; getting up must find that floor, not the one under it
    a.clip = "ragdoll"; a.pos.y = gy + UPPER - 0.68;
    a.setPose(null);
    check("getting up from a ragdoll lying upstairs stands upstairs", near(a.pos.y, gy + UPPER), `y ${a.pos.y.toFixed(3)}`);
  }
  {
    // another world in the same process, nothing built in it: the tower's
    // walls and floors must not exist there
    const other: any = new WorldAgent({ name: "elsewhere", world: "meshcollide-empty", url: URL_ });
    await other.connect();
    await other.walkTo(0, 5, true);
    const through = await other.walkTo(0, -2, true, 20_000);
    check("an agent in another world walks straight through where this world's building stands, on its own terrain",
      through && Math.abs(other.pos.z + 2) < 0.05 && near(other.pos.y, other.heightAt(0, -2)), `at (${other.pos.x.toFixed(2)}, ${other.pos.y.toFixed(3)}, ${other.pos.z.toFixed(2)})`);
    other.close();
  }
  // Something solid that arrives AFTER the walk was planned: a barrier
  // spawned across the upper floor while the body is on its way. The feet
  // meet it (its collider is fitted like any other), and the walk ends
  // promptly, saying where — the route planner is not the only thing
  // standing between a body and a wall.
  // The body's ticks are held while the barrier is spawned and fitted, so the
  // row doesn't race the runner's clock: at 33 ms ticks the body would reach
  // the barrier about 290 ms after setting off.
  const bar = await (await fetch(`${h.BASE}/upload?name=barrier`, { method: "POST",
    body: await buildGlb([[-1.4, 0, -0.1, 1.4, 1.4, 0.1]]) })).json() as { path: string };
  const crossing = walk(0, 1.8);
  await until("the walk has set off (planned without the barrier)", () => a.pos.z > -2.3, { ms: 3000, step: 10 });
  clearInterval(a.ticker);
  const zHeld = a.pos.z;   // the barrier's near face is z -0.7; the body (radius 0.2) meets it at z -0.9
  await legacyVerb(a, "spawn", { id: "barrier", lib: bar.path, pos: [-1.3, gy + UPPER, -0.6], yaw: 0, collide: "box" });
  // a hang bound only, longer than the agent's own fetch limits (agent-ground.ts MESH_FETCH_MS 8 s, WORLD_READ_MS 10 s)
  await until("the barrier's collider is fitted", () => fitted("barrier"), { ms: 15_000, step: 10 });
  let ticks = 0;
  a.ticker = setInterval(() => { ticks++; a.tick(); }, a.tickEveryMs);
  // the authority's next walk permit, asked near z -1.4, starts about z -0.4, inside the barrier, and a body may walk out of
  // what it stands in (authority/physics.js pathBlocked): so the feet, not a refused permit, meet the barrier
  check("a walk that something solid blocks after it set off stops at it",
    !(await crossing) && zHeld < -0.9 && near(a.pos.z, -0.9, 0.15) && near(a.pos.y, gy + UPPER),
    `held at z ${zHeld.toFixed(2)}, stopped at (${a.pos.x.toFixed(2)}, ${a.pos.y.toFixed(2)}, ${a.pos.z.toFixed(2)})`);
  check("...says why it stopped", /blocked at .* something solid/.test(a.walkStall ?? ""), String(a.walkStall));
  // about 9 ticks of 0.1 s strides to reach the barrier, then 15 stalled ticks (agent.ts STALL_TICKS)
  check("...and promptly, not at the walk timeout", ticks < 60, `${ticks} ticks`);
  await legacyVerb(a, "remove", { id: "barrier" });
  await until("the barrier's collider is gone", () => fitted("barrier") === null && !a.ground.supportIds.has(sceneId(a, "barrier")), { ms: 3000, step: 25 });
  await walk(0, -2.4);
  check("goes back down the stair", await walk(2.2, -2.4) && await walk(2.2, 2.4) && near(a.pos.y, gy + FLOOR), `y ${a.pos.y.toFixed(3)}`);
  check("and out the door to the terrain", await walk(0, 2) && await walk(0, 5) && near(a.pos.y, a.heightAt(0, 5)), `y ${a.pos.y.toFixed(3)}`);
  console.log("\na thing removed while the body was away:");
  {
    // a box beside the path; the body drops off the network (not a close: it keeps what it holds up and dials again), a
    // second session of the same identity removes the box and leaves, and the body's rejoin snapshot no longer has it.
    // No "gone" is folded for it, so the rejoin itself must let go of its support (agent.ts, the snapshot path)
    const boxLib = ((await (await fetch(`${h.BASE}/upload?name=left-box`, { method: "POST", body: await buildGlb([[-0.5, 0, -0.5, 0.5, 0.8, 0.5]]) })).json()) as { path: string }).path;
    await legacyVerb(a, "spawn", { id: "leftbox", lib: boxLib, pos: [10, a.heightAt(10, 0), 0], yaw: 0, collide: "box" });
    const boxId = sceneId(a, "leftbox"), boxBid = `${a.world}/${boxId}`, mine = a.ground.supportHolder;
    const { supportHolders } = await import("../../mcpl/physics.ts");
    const holds = () => (supportHolders()[boxBid] ?? []).includes(mine);
    const heldUp = await tryUntil("the body holds the box up", holds, { ms: 5000, step: 25 });   // the row's precondition (#347 bot 20)
    // the tower, by its id (this body is a later instance than the one that named it: sceneId doesn't know "tower")
    const towerId = [...a.ground.supportIds.keys()].find((k) => k !== boxId), towerFit = () => supportShape(`${a.world}/${towerId}`);
    const towerBefore = towerFit();
    // the drop: its redial is held until the box is gone (the real one runs on the redial's timer)
    let dialled = 0; a.connect = () => { dialled++; return Promise.resolve(); };
    a.ws.close();
    await until("the body has dropped and tried to dial again", () => a.ws.readyState === 3 && dialled > 0, { ms: 10_000, step: 25 });
    delete a.connect;
    // (#347 bot 21) the tower's fit is taken out of the shared collider map while the body is away (its own records kept),
    // so only a fresh fit by the rejoin can bring it back: the old support kept across the drop can't pass the control
    const { removeSupport } = await import("../../mcpl/physics.ts");
    await removeSupport(mine, `${a.world}/${towerId}`); const towerOut = towerFit() == null;
    const other: any = new WorldAgent({ name: "walker", world: "meshcollide", url: URL_ });
    await other.connect();
    const gone = await legacyVerb(other, "remove", { id: boxId });
    other.close();
    await until("the other session's socket is closed", () => other.ws?.readyState === 3, { ms: 3000, step: 20 });
    await a.connect();
    await a.ground.supportReady();
    check("a body that rejoins after a thing was removed while it was away lets go of that thing's support",
      !!heldUp && !!gone && !a.entities.has(boxId) && await tryUntil("the box is let go", () => !holds() && !a.ground.supportIds.has(boxId), { ms: 3000, step: 25 }) !== undefined
,
      JSON.stringify({ heldUp, gone, holders: supportHolders()[boxBid], ids: a.ground.supportIds.get(boxId) }));
    const towerBack = await tryUntil("the tower is fitted again", () => towerFit() === "exact", { ms: 5000, step: 25 });
    check("...while what the cut still holds is fitted again (the tower)", towerBefore === "exact" && towerOut && !!towerBack && a.ground.supportIds.has(towerId),
      JSON.stringify({ towerId, before: towerBefore, towerOut, now: towerFit() }));
  }
  console.log("\nwalking while a placed thing's shape is still loading:");
  {
    const { forgetMeshCache } = await import("../../mcpl/agent.ts");
    // a closed pen 2m across, its model download held up until the walk is asked: there is no
    // way into it, so a walk planned against it is refused — and one planned
    // before it exists here walks straight in
    const penGlb = await buildGlb([
      [-1.1, 0, -1.1, 1.1, 3, -0.9], [-1.1, 0, 0.9, 1.1, 3, 1.1], [-1.1, 0, -1.1, -0.9, 3, 1.1], [0.9, 0, -1.1, 1.1, 3, 1.1]]);
    const wallUp = await fetch(`${h.BASE}/upload?name=pen`, { method: "POST", body: penGlb });
    const wallLib = ((await wallUp.json()) as { path: string }).path;
    // the door stores the model as its content address: the agent fetches /library/<that>, so the
    // held-up download is matched by either spelling — the path the upload answered or the address of its bytes
    const wallHex = new Bun.CryptoHasher("sha256").update(penGlb as any).digest("hex");
    const isWallFetch = (u: string) => u.includes(`/library/${wallLib}`) || (u.includes("/library/") && u.includes(wallHex));
    const realFetch = globalThis.fetch;
    let delayed = 0, release = () => {}, held = Promise.resolve();
    const hold = () => { held = new Promise<void>((r) => { release = r; }); };
    const downloading = () => until("the pen's shape is downloading", () => delayed > 0 && a.ground.supportPending.size > 0, { ms: 10_000, step: 10 });
    globalThis.fetch = (async (u: any, o?: any) => {
      if (isWallFetch(String(u))) { delayed++; await held; }
      return realFetch(u, o);
    }) as typeof fetch;
    try {
      // round the tower to the test ground east of it
      const there = await walk(-6, 0) && await walk(-6, 10) && await walk(19, 10);
      check("(at the test ground, x 19)", there && Math.abs(a.pos.x - 19) < 0.15, `at (${a.pos.x.toFixed(2)}, ${a.pos.z.toFixed(2)})`);
      const wy = a.heightAt(20, 10);
      hold();
      await legacyVerb(a, "spawn", { id: "wall", lib: wallLib, pos: [21, wy, 10], yaw: 0, collide: "mesh" });
      await tryUntil("the agent holds the wall", () => a.entities.get(sceneId(a, "wall")), { ms: 1000, step: 25 });
      const wallId = sceneId(a, "wall"), penFitted = () => supportShape(`${a.world}/${wallId}`);
      await downloading();
      const crossing = walk(21, 10); release();
      const crossed = await crossing, penFit = penFitted();
      check("a pen spawned just now, its shape still downloading: a walk into it waits for it, then is refused — never passes through its wall",
        // (the protocol merge: the authority walks this body too, and its own solids stop a walk at the pen's wall either
        // way — so the walk must be refused by its PLAN, before a step, from the pen's fitted shape: the barrier's work)
        !crossed && a.pos.x > 19 - 0.15 && a.pos.x < 19.9 && delayed > 0 && penFit === "exact" && /no walkable way|nowhere to stand/.test(a.walkRefusal ?? "") && !a.lastWalkRefusal,
        `ended at x ${a.pos.x.toFixed(2)}, ${delayed} delayed fetch(es), pen: ${penFit}, plan: ${a.walkRefusal}, authority: ${JSON.stringify(a.lastWalkRefusal)}`);

      // a cold join: a body that left beside the wall comes back, and its
      // first walk is through the wall while the wall's shape is downloading
      await poseLanded();
      await leave();
      forgetMeshCache();
      delayed = 0; hold();
      a = new WorldAgent({ name: "walker", world: "meshcollide", url: URL_, tickEveryMs: trackTicks() });
      await a.connect();
      await downloading();
      const pending = a.ground.supportPending.size, from = a.pos.x;
      const going = walk(21, 10); release();
      const back = await going, penBack = penFitted();
      check("rejoining beside it and walking into it at once: refused too",
        Math.abs(from - 19.3) < 0.7 && !back && a.pos.x < 19.9 && delayed > 0 && penBack === "exact" && /no walkable way|nowhere to stand/.test(a.walkRefusal ?? "") && !a.lastWalkRefusal,
        `ended at x ${a.pos.x.toFixed(2)}, ${pending} syncs pending at the first walk, ${delayed} delayed, pen: ${penBack}, plan: ${a.walkRefusal}, authority: ${JSON.stringify(a.lastWalkRefusal)}`);
    } finally { release(); globalThis.fetch = realFetch; }
  }
  // M-hold: a walk never strides while a join holds the feet (feetSettling: the tick moves x and z without the collider
  // step, agent.ts). At 6eedbd7bc the hold waited on a 429's retry and the walk's gate didn't, so a walk asked at once
  // strode through placed colliders (Rookery #517796, fault 1); the stride now has no room while the feet are held. Here
  // the tower's /geom meets the rate limit at the join and its exact mesh can't be read, so a retry waits.
  {
    const { forgetMeshCache } = await import("../../mcpl/agent.ts");
    await poseLanded();
    await leave();
    forgetMeshCache();
    const realFetch = globalThis.fetch; let refused = 0;
    globalThis.fetch = (async (input: any, init?: any) => {
      const u = String(input?.url ?? input);
      if (u.includes("/library/")) return new Response("", { status: 503 });
      if (u.includes("/geom?lib=") && refused++ === 0)
        return new Response(JSON.stringify({ error: "geometry rate limit", retryAfter: 2 }), { status: 429, headers: { "retry-after": "2", "content-type": "application/json" } });
      return realFetch(input, init);
    }) as typeof fetch;
    try {
      a = new WorldAgent({ name: "walker", world: "meshcollide", url: URL_, tickEveryMs: trackTicks() });
      // walking: ticks with a walk under way; waited: such a tick saw the tower's retry waiting (the case the row is about)
      let held = 0, strides = 0, walking = 0, waited = false; const tick0 = a.tickInWorld.bind(a);
      a.tickInWorld = () => {
        const x = a.pos.x, z = a.pos.z, hold = a.feetSettling && !!a.target;
        if (a.target) { walking++; if ((a.ground as any).supportRetry?.size) waited = true; }
        tick0(); if (hold) { held++; if (a.pos.x !== x || a.pos.z !== z) strides++; } };
      await a.connect();
      const x0 = a.pos.x;
      const ok = await walk(a.pos.x - 1.5, a.pos.z);   // asked at once, as an agent's first act after a join
      check("M-hold a walk asked right after a join (a 429 at the join, a retry waiting) walks, and never strides while the feet are held",
        refused > 0 && waited && ok === true && Math.abs(a.pos.x - (x0 - 1.5)) < 0.1 && strides === 0,
        `walked ${ok} to x ${a.pos.x.toFixed(2)} from ${x0.toFixed(2)}, ${strides} strides in ${held} ticks held, ${walking} walking ticks, a retry waiting: ${waited}, ${refused} /geom asks met`);
    } finally { globalThis.fetch = realFetch; }
  }
  // M-carried: a walk carried across a rejoin (the socket drops mid-walk; the body dials again, its target kept) doesn't
  // stride while the join holds the feet either: the guard is in the stride itself (tickInWorld: no room while
  // feetSettling), not in the walk's gate, which a carried walk never passes again. And it still arrives once the hold ends.
  // The tower's exact mesh is held back 2 s at the rejoin, so the hold lasts that long.
  {
    const { forgetMeshCache } = await import("../../mcpl/agent.ts");
    const realFetch = globalThis.fetch; let slow = false;
    globalThis.fetch = (async (input: any, init?: any) => {
      if (slow && String(input?.url ?? input).includes("/library/")) await pause("the tower's mesh held back at the rejoin", 2000);
      return realFetch(input, init);
    }) as typeof fetch;
    try {
      // past: held ticks whose walk gate had left "sync" (which already has no room): the ticks only the guard holds
      let held = 0, past = 0, strides = 0; const tick0 = a.tickInWorld.bind(a);
      a.tickInWorld = () => { const x = a.pos.x, z = a.pos.z, hold = a.feetSettling && !!a.target; if (hold && a.walkGate?.mode !== "sync") past++;
        tick0(); if (hold) { held++; if (a.pos.x !== x || a.pos.z !== z) strides++; } };
      const x0 = a.pos.x, z0 = a.pos.z, to = x0 - 6;
      const walking = walk(to, a.pos.z);
      await until("the walk is under way", () => a.pos.x < x0 - 0.5, { ms: 5000, step: 20 });
      forgetMeshCache(); slow = true;
      a.ws.close();   // a drop, not close(): the body dials again and keeps its walk
      await until("the body has rejoined", () => a.joined && a.ws?.readyState === 1 && a.feetSettling, { ms: 10_000, step: 10 });
      const ok = await walking;
      check("M-carried a walk carried across a rejoin never strides while the feet are held, and arrives after",
        held > 0 && past > 0 && strides === 0 && ok === true && Math.abs(a.pos.x - to) < 0.1 && Math.abs(a.pos.z - z0) < 0.1,
        `walked ${ok} to (${a.pos.x.toFixed(2)}, ${a.pos.z.toFixed(2)}) (wanted ${to.toFixed(2)}), ${strides} strides in ${held} ticks held (${past} past the gate's sync)`);
    } finally { globalThis.fetch = realFetch; }
  }
} finally {
  try { a.close(); } catch { /* gone */ }
  await h.cleanup(tally.failed || process.exitCode ? 1 : 0);
}
console.log(`${tally.passed} passed, ${tally.failed} failed`);
process.exit(tally.failed ? 1 : 0);
