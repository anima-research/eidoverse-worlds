// geom-retry-test: an agent's support sync whose /geom ask meets the server's rate limit (429, server/routes.ts geomGate)
// asks again on a timer, backing off, instead of waiting for the thing to change. A join's replay syncs every model at
// once, which is just when the limit is met; a floor refused then would otherwise stay missing for good.
// The join's barrier (joinReady, which ends the feet's hold: agent.ts feetSettling) waits for such a retry, as it waits for
// every /geom answer: a floor refused at the join is still on its way, and a body must not stand on the terrain under it.
// The plain barrier (supportReady: walks, falls, flights) does not: the server's wait can be most of a minute.
// A stub server: /geom answers 429 (Retry-After 1) the first times it is asked, then the model's box; /library 404s (no mesh)
// except for mesh.glb, a box with triangles (the exact collider).
//   BUN_RUNTIME_TRANSPILER_CACHE_PATH=0 bun test/mcpl/geom-retry-test.ts
import { suite } from "../gate/suite.ts";
import { WorldAgent } from "../../mcpl/agent.ts";
import { supportHolders } from "../../mcpl/physics.ts";
import { tryUntil } from "../gate/wait.ts";
import { buildGlb } from "../fixtures/two-storey-fixture.ts";

const S = suite("geom-retry");
const deck = { bbox: { min: [-1, 0, -1], max: [1, 1, 1], size: [2, 1, 2] }, topSurfaces: [] };
let refuseLeft = 2, asked = 0; const askedFor = new Map<string, number>();
// a model of its own: refused `refuse` times (Retry-After `wait` s, default 1), each answer held until `after` settles (R3
// orders two models' answers)
const scripted = new Map<string, { refuse: number; after?: Promise<unknown>; wait?: number }>();
const glb = await buildGlb([[-1, 0, -1, 1, 1, 1]]);
const srv = Bun.serve({ port: 0, hostname: "127.0.0.1", async fetch(req) {
  const u = new URL(req.url);
  if (u.pathname === "/library/mesh.glb") return new Response(glb, { headers: { "content-type": "model/gltf-binary" } });
  if (u.pathname !== "/geom") return new Response("", { status: 404 });
  asked++; const lib = u.searchParams.get("lib") ?? ""; askedFor.set(lib, (askedFor.get(lib) ?? 0) + 1);
  const sc = scripted.get(lib);
  if (sc) { if (sc.after) await sc.after.catch(() => {});
    if (sc.refuse > 0) { sc.refuse--; const w = sc.wait ?? 1; return new Response(JSON.stringify({ error: "geometry rate limit", retryAfter: w }), { status: 429, headers: { "retry-after": String(w), "content-type": "application/json" } }); }
    return Response.json({ lib, ...deck }); }
  if (refuseLeft > 0) { refuseLeft--; return new Response(JSON.stringify({ error: "geometry rate limit", retryAfter: 1 }), { status: 429, headers: { "retry-after": "1", "content-type": "application/json" } }); }
  return Response.json({ lib: u.searchParams.get("lib"), ...deck });
} });

const ag: any = new WorldAgent({ url: `ws://127.0.0.1:${srv.port}/ws`, name: "retry-bot", world: "retry" });
try {
  // what the join replay does for each placed model (agent.ts: trackSupport(syncSupport(id)))
  ag.entities.set("t", { id: "t", model: "crate.glb", pos: [10, 0, 0], yaw: 0, actor: "x" });
  { const first = ag.ground.syncSupport("t"); ag.ground.trackSupport(first); await first; }
  S.check("R1 setup: the first ask met the rate limit and registered nothing yet", asked === 1 && !ag.ground.supportIds.has("t"), { asked });
  // the join's own barrier, as agent.ts awaits it before the feet let go (joinReady): it ends with the floor registered, as
  // it does for a floor whose first answer came (a summary box is handed to physics unawaited, as on main)
  await ag.ground.joinReady();
  S.check("R1a a join's barrier waits for a floor refused by the rate limit: when it ends (the feet let go), the floor is registered",
    asked === 3 && ag.ground.supportIds.has("t"), { asked, ids: [...ag.ground.supportIds.keys()] });
  const got = await tryUntil("the crate's support registers after the limit lifts", () => ag.ground.supportIds.has("t") && supportHolders()["retry/t"], { ms: 15_000, step: 100 });
  S.check("R1b a 429 during the join replay still registers the support, asked again on a timer (nothing about the crate changed)", !!got && asked === 3, { asked, ids: [...ag.ground.supportIds.keys()] });

  // a thing re-modelled while its retry waits (the id now another model, its own sync not yet run): the retry, made for
  // the old model, asks about neither (retrySupport's model check; syncSupport alone would ask about the new one)
  refuseLeft = 1;
  ag.entities.set("m", { id: "m", model: "old.glb", pos: [20, 0, 0], yaw: 0, actor: "x" });
  await ag.ground.syncSupport("m");   // its first sync only: the barrier would wait for the retry too
  ag.entities.set("m", { id: "m", model: "new.glb", pos: [20, 0, 0], yaw: 0, actor: "x" });
  const remodelled = await tryUntil("a retry asking for a re-modelled thing", () => (askedFor.get("old.glb") ?? 0) > 1 || askedFor.has("new.glb"), { ms: 3000, step: 100 });
  S.check("R2 a thing re-modelled while its retry waits: the retry asks about neither model", remodelled === undefined, Object.fromEntries(askedFor));

  // a thing removed while its retry waits is not asked about again (syncSupport's own early return covers this one too)
  refuseLeft = 1; const before = asked;
  ag.entities.set("g", { id: "g", model: "gone.glb", pos: [30, 0, 0], yaw: 0, actor: "x" });
  await ag.ground.syncSupport("g");
  ag.entities.delete("g");
  const late = await tryUntil("a retry for a removed thing", () => asked > before + 1, { ms: 3000, step: 100 });
  S.check("R2b a thing removed while its retry waits is not asked about again", late === undefined && !ag.ground.supportIds.has("g"), { asked: asked - before });

  // R3: re-modelled while the OLD model's ask is still out: the old sync's 429 lands first and must not take the id's retry
  // slot (it would see the new model and give up), or the new model's 429, landing next, schedules nothing
  scripted.set("a.glb", { refuse: 1 });
  ag.entities.set("r3", { id: "r3", model: "a.glb", pos: [40, 0, 0], yaw: 0, actor: "x" });
  const oldSync = ag.ground.syncSupport("r3");
  // the new model's first answer waits until the old sync has handled its 429 to the end: that order, every run
  scripted.set("b.glb", { refuse: 1, after: oldSync });
  ag.entities.set("r3", { id: "r3", model: "b.glb", pos: [40, 0, 0], yaw: 0, actor: "x" });
  ag.ground.trackSupport(oldSync); ag.ground.trackSupport(ag.ground.syncSupport("r3"));
  await ag.ground.supportReady();
  const r3 = await tryUntil("the re-modelled thing's support registers", () => ag.ground.supportIds.has("r3") || null, { ms: 6000, step: 100 });
  S.check("R3 re-modelled while the old model's ask is out: the new model's 429 still asks again, and its support registers", r3 === true && (askedFor.get("b.glb") ?? 0) >= 2, Object.fromEntries(askedFor));

  // R4: measure meeting the geometry limit tells the agent when to ask again (the server's retryAfter), not only the 429
  { const { HANDLERS } = await import("../../mcpl/tools.ts");
    scripted.set("busy.glb", { refuse: 1 });
    const t = ((await HANDLERS.measure(ag, { lib: "busy.glb" }, {}, "measure")) as any).content?.[0]?.text ?? "";
    S.check("R4 measure refused by the geometry limit says when to try again", /429/.test(t) && /try again in 1 ?s/.test(t), t); }

  // R5: a thing removed (gone: dropSupport) while its retry waits holds no barrier: the wait is let go with it, so a join's
  // feet and a walk aren't kept waiting on a floor that is no longer there
  { scripted.set("slow.glb", { refuse: 1, wait: 4 });
    ag.entities.set("r5", { id: "r5", model: "slow.glb", pos: [50, 0, 0], yaw: 0, actor: "x" });
    await ag.ground.syncSupport("r5");
    ag.entities.delete("r5"); ag.ground.dropSupport("r5");   // what onThingChange does for "gone"
    const t0 = Date.now(); await ag.ground.joinReady(); const ms = Date.now() - t0;
    S.check("R5 a removed thing's waiting retry holds no barrier", ms < 1000 && ag.ground.supportPending.size === 0, { ms, pending: ag.ground.supportPending.size }); }

  // R6: a model whose exact mesh fitted needs no /geom answer: a 429 there schedules no retry (which would drop the working
  // collider and fit it again; Rookery's note on 99a677b89, agent-ground.ts:429)
  { scripted.set("mesh.glb", { refuse: 1 });
    ag.entities.set("r6", { id: "r6", model: "mesh.glb", pos: [60, 0, 0], yaw: 0, actor: "x" });
    ag.ground.trackSupport(ag.ground.syncSupport("r6"));
    await ag.ground.joinReady();
    const fitted = ag.ground.supportIds.has("r6");
    const again = await tryUntil("a second /geom ask for a model whose mesh fitted", () => (askedFor.get("mesh.glb") ?? 0) > 1 || null, { ms: 2500, step: 100 });
    S.check("R6 a 429 on /geom for a model whose exact mesh fitted asks no more", fitted && again === undefined, { fitted, asked: askedFor.get("mesh.glb") }); }
  // R8: the plain barrier (a walk's, a fall's, a flight's) does not wait for a retry: one floor refused by the rate limit
  // mustn't hold every walk in the world for the server's wait (up to a minute; a DoS PR mustn't add that). The retry lands.
  { scripted.set("later.glb", { refuse: 1, wait: 4 });
    ag.entities.set("r8", { id: "r8", model: "later.glb", pos: [80, 0, 0], yaw: 0, actor: "x" });
    await ag.ground.syncSupport("r8");
    const t0 = Date.now(); await ag.ground.supportReady(10_000); const ms = Date.now() - t0;
    const landed = await tryUntil("the waiting retry still fits the floor", () => ag.ground.supportIds.has("r8") || null, { ms: 8000, step: 100 });
    S.check("R8 a waiting retry holds no walk, fall or flight (supportReady), and still fits its floor", ms < 1000 && landed === true, { ms, landed }); }

  // R7: a body closed while a retry waits lets the wait go: nothing is left pending (a successor's barrier is its own, but a
  // closed body's must not keep a timer's promise open for up to a minute)
  { scripted.set("closing.glb", { refuse: 1, wait: 4 });
    const ag2: any = new WorldAgent({ url: `ws://127.0.0.1:${srv.port}/ws`, name: "retry-bot-2", world: "retry" });
    ag2.entities.set("c", { id: "c", model: "closing.glb", pos: [70, 0, 0], yaw: 0, actor: "x" });
    await ag2.ground.syncSupport("c");
    ag2.close();
    const t0 = Date.now(); await ag2.ground.joinReady(); const ms = Date.now() - t0;
    S.check("R7 a body closed while a retry waits leaves nothing pending", ms < 1000 && ag2.ground.supportPending.size === 0, { ms, pending: ag2.ground.supportPending.size }); }
} finally { ag.close(); srv.stop(true); }
S.done();
