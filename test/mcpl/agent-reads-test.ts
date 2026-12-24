// agent-reads-test: the agent's roster, terrain, heightmap, geometry, body-bone, rig and skeleton reads have a deadline
// (AbortSignal), and a geometry or skeleton read that threw or timed out isn't cached, so the next walk or body asks
// again; an answer is kept, a 4xx one too (a 5xx is the server's trouble: asked again).
//   bun test/mcpl/agent-reads-test.ts
process.env.WORLD_TOKEN = "";
import { suite } from "../gate/suite.ts";
import { tryUntil } from "../gate/wait.ts";
const { WorldAgent } = await import("../../mcpl/agent.ts");

const { check, done } = suite("agent-reads");

type Seen = { url: string; signal: unknown; range?: string };
const seen: Seen[] = [];
let answer: (url: string) => Promise<Response> = async () => new Response("no", { status: 404 });
const realFetch = globalThis.fetch;
globalThis.fetch = (async (u: any, init?: any) => { seen.push({ url: String(u), signal: init?.signal, range: init?.headers?.Range }); return answer(String(u)); }) as typeof fetch;
const readOf = (part: string) => seen.find((s) => s.url.includes(part));
// a deadline is a timeout signal (AbortSignal.timeout), not just any signal
// of at most a minute: an hour-long one is no deadline for an agent's turn
const timed = new WeakMap<AbortSignal, number>(); const realTimeout = AbortSignal.timeout.bind(AbortSignal);
AbortSignal.timeout = ((ms: number) => { const s = realTimeout(ms); timed.set(s, ms); return s; }) as typeof AbortSignal.timeout;
// ...and so is a signal that combines one (AbortSignal.any), at its shortest timeout
const realAny = AbortSignal.any.bind(AbortSignal);
AbortSignal.any = ((ss: AbortSignal[]) => { const s = realAny(ss), ms = Math.min(...ss.map((x) => timed.get(x) ?? Infinity)); if (ms < Infinity) timed.set(s, ms); return s; }) as typeof AbortSignal.any;
const bounded = (s: Seen | undefined) => s?.signal instanceof AbortSignal && (timed.get(s.signal) ?? Infinity) <= 60_000;

try {
  const ag: any = new WorldAgent({ name: "reader", world: "reads-bench", url: "ws://127.0.0.1:1/ws" });
  const GRID = "store/heightmaps/0123456789abcdef.json";
  answer = async (url) => url.endsWith("/library/eidoverse/terrain.js") ? new Response("") : new Response("no", { status: 404 });
  await ag.seatCache.init();
  await ag.ground.buildTerrain({ heightmap: { grid: GRID, min: 0, max: 1 } }).catch(() => {});
  await ag.ground.geomFor("store/a.glb");
  await ag.loadBodyBones();
  for (const [what, part] of [["the seat roster", "/avatars"], ["terrain.js", "/library/eidoverse/terrain.js"],
    ["a heightmap's grid", `/library/${GRID}`], ["a model's geometry", "/geom?lib="], ["the body's bones", `/library/${ag.avatar}`]]) {
    const s = readOf(part);
    check(`a read of ${what} has a deadline`, bounded(s), s ? `${s.url}: no signal` : `no read of ${part} was made`);
  }

  // a geometry read that timed out is asked again; one the server answered is kept
  seen.length = 0;
  answer = async () => { throw new DOMException("The operation timed out.", "TimeoutError"); };
  const first = await ag.ground.geomFor("store/slow.glb");
  answer = async () => new Response("no", { status: 404 });
  const second = await ag.ground.geomFor("store/slow.glb");
  const asked = seen.filter((s) => s.url.includes("slow.glb")).length;
  check("a geometry read that timed out isn't kept: the next walk asks again", first === null && second === null && asked === 2, `${asked} read(s)`);
  await ag.ground.geomFor("store/slow.glb");
  const kept = seen.filter((s) => s.url.includes("slow.glb")).length;
  check("...and the server's answer is kept: it isn't asked a third time", kept === 2, `${kept} read(s)`);
  // a 503 is the server's own trouble, not an answer about the model: asked again once it recovers (bot #333 r2 173)
  seen.length = 0;
  answer = async () => new Response("busy", { status: 503 });
  await ag.ground.geomFor("store/busy.glb");
  answer = async () => new Response(JSON.stringify({ bbox: [[0, 0, 0], [1, 1, 1]] }), { headers: { "content-type": "application/json" } });
  const back = await ag.ground.geomFor("store/busy.glb");
  check("a geometry read the server answered 503 isn't kept: the next one gets the geometry", !!back?.bbox && seen.filter((x) => x.url.includes("busy.glb")).length === 2, JSON.stringify(back));
  ag.close();

  // a terrain.js that came back an error page isn't cached: the next build asks again (bot #333 107)
  const ag2: any = new WorldAgent({ name: "reader2", world: "reads-bench", url: "ws://127.0.0.1:1/ws" });
  seen.length = 0;
  answer = async () => new Response("<html>503</html>", { status: 503 });
  await ag2.ground.buildTerrain({ seed: 1, size: 40 }).catch(() => {});
  answer = async (url) => url.endsWith("/library/eidoverse/terrain.js") ? new Response("") : new Response("no", { status: 404 });
  await ag2.ground.buildTerrain({ seed: 1, size: 40 }).catch(() => {});
  const tries = seen.filter((s) => s.url.endsWith("/library/eidoverse/terrain.js")).length;
  check("a terrain.js that answered 503 isn't kept: the next build fetches it again", tries === 2 && ag2.ground.terrainSrc === "", `${tries} read(s), cached ${JSON.stringify(ag2.ground.terrainSrc)}`);
  ag2.close();
  // a terrain build still loading when its body closes commits nothing: the height and water fields are the process's
  // (a successor's by then), so the departed world's ground must not land on them (bot #333 r2 171)
  { const ag3 = new WorldAgent({ url: "ws://127.0.0.1:1/ws", name: "closing", world: "w" } as any);
    let release!: () => void; const held = new Promise<void>((r) => { release = r; });
    answer = async (u) => { if (u.endsWith("/terrain.js")) { await held; return new Response("globalThis.makeTerrain = () => ({ heightAt: () => 7 });"); } return new Response("no", { status: 404 }); };
    (ag3 as any).ground.terrainSrc = null;
    const build = (ag3 as any).ground.buildTerrain({ kind: "noise" });
    ag3.close(); release(); await build.catch(() => {});
    check("a terrain build that finishes after its body closed commits no ground", !(ag3 as any).ground.terrain, String(!!(ag3 as any).ground.terrain)); }

  // G2-054: a terrain.js that failed to load is asked for again by the tick, not only by the world's next terrain change
  { const ag5: any = new WorldAgent({ url: "ws://127.0.0.1:1/ws", name: "regrounded", world: "w" } as any);
    answer = async () => new Response("<html>503</html>", { status: 503 });
    await ag5.ground.buildTerrain({ seed: 1, size: 40 }).catch(() => {});
    answer = async (u) => u.endsWith("/terrain.js") ? new Response("globalThis.makeTerrain = () => ({ heightAt: () => 7 });") : new Response("no", { status: 404 });
    ag5.joined = true;
    await tryUntil("the tick builds the ground again", () => { ag5.tick(); return !!ag5.ground.terrain; }, { ms: 6000, step: 100 });
    ag5.joined = false;
    check("a terrain.js that failed to load is fetched again by the tick, and the ground is built (G2-054)", ag5.ground.heightAt(0, 0) === 7, `ground ${ag5.ground.heightAt(0, 0)}`);
    ag5.close(); }
  // ...not on every tick: the wait doubles from 2 s to a minute, and a tick before it is up fetches nothing
  { const ag6: any = new WorldAgent({ url: "ws://127.0.0.1:1/ws", name: "backoff", world: "w" } as any);
    answer = async () => new Response("<html>503</html>", { status: 503 });
    const waits: number[] = [], leads: number[] = [];
    for (let i = 0; i < 7; i++) { await ag6.ground.buildTerrain({ seed: 1, size: 40 }).catch(() => {}); waits.push(ag6.ground.terrainRetry?.wait); leads.push(ag6.ground.terrainRetry?.at - Date.now()); }
    seen.length = 0; ag6.joined = true;
    for (let i = 0; i < 5; i++) ag6.tick();
    ag6.joined = false;
    check("a terrain.js retry backs off: 2 s, doubling, held at a minute, and a tick before its time asks nothing (G2-054)",
      JSON.stringify(waits) === JSON.stringify([2000, 4000, 8000, 16000, 32000, 60000, 60000]) && !seen.some((x) => x.url.endsWith("/terrain.js")),
      `${JSON.stringify(waits)}, ${seen.filter((x) => x.url.endsWith("/terrain.js")).length} early read(s)`);
    // ...and that wait is when the retry is due, not only a number kept beside it (bot #392 33)
    check("...each retry falls due its wait from now", leads.every((l, i) => l > waits[i] - 1000 && l <= waits[i]), JSON.stringify(leads));
    ag6.close(); }
  // a retry the tick makes that fails again says so in the door's log, with when it asks next (bot #392 18)
  { const ag8: any = new WorldAgent({ url: "ws://127.0.0.1:1/ws", name: "stillfailing", world: "w" } as any);
    answer = async () => new Response("<html>503</html>", { status: 503 });
    await ag8.ground.buildTerrain({ seed: 1, size: 40 }).catch(() => {});
    ag8.ground.terrainRetry.at = 0;
    const logged: string[] = [], realError = console.error;
    console.error = (...a: unknown[]) => { logged.push(a.map(String).join(" ")); };
    try { ag8.joined = true; ag8.tick(); ag8.joined = false;
      await tryUntil("the retry failed and was logged", () => ag8.ground.terrainRetry?.wait === 4000 && logged.length > 0, { ms: 3000 }).catch(() => {}); }
    finally { console.error = realError; }
    check("a terrain.js retry that fails again is logged, with its next wait (bot #392 18)", logged.some((l) => /terrain\.js/.test(l) && /4 s/.test(l)), JSON.stringify(logged));
    ag8.close(); }
  // a rejoin's snapshot without a terrain stands the body on the level floor: the cut is diffed from nothing, so no
  // removal reaches the ground the last visit built, nor a terrain.js retry still pending from it (bot #392 16)
  { const { makeReplica, wireState } = await import("../../shared/protocol/replica.js");
    const { emptyState } = await import("../../shared/protocol/fold.js");
    const cut = (world: Record<string, unknown>) => { const st: any = emptyState(); Object.assign(st.entities["@world"].c, world); return { type: "snapshot", dialect: "eidoverse-log", v: 4, state: wireState(st), seq: 0, world: "w", entries: [], present: [] }; };
    const rejoin = async (a: any, world: Record<string, unknown>) => { a.replica = makeReplica(); a.replica.adopt(cut(world)); await a.applyView(false, null, null); };
    const ag9: any = new WorldAgent({ url: "ws://127.0.0.1:1/ws", name: "rejoiner", world: "w" } as any);
    answer = async (u) => u.endsWith("/terrain.js") ? new Response("globalThis.makeTerrain = () => ({ heightAt: () => 7 });") : new Response("no", { status: 404 });
    ag9.ground.terrainSrc = null;
    await rejoin(ag9, { terrain: { seed: 1, size: 40 } });
    const before = ag9.ground.heightAt(0, 0);
    ag9.ground.terrainRetry = { args: { seed: 2, size: 40 }, rev: ag9.ground.terrainRev, at: 0, wait: 2000 };
    await rejoin(ag9, {});
    check("a rejoin to a world whose terrain went while the body was away stands on the level floor, its retry dropped (bot #392 16)",
      before === 7 && ag9.ground.heightAt(0, 0) === 0 && ag9.ground.terrainRetry === null, `${before} then ${ag9.ground.heightAt(0, 0)}, retry ${JSON.stringify(ag9.ground.terrainRetry)}`);
    ag9.close();
    // and a terrain.js that fails on a join's view doesn't cost that view its sky (bot #392 19)
    const ag10: any = new WorldAgent({ url: "ws://127.0.0.1:1/ws", name: "skyward", world: "w" } as any);
    answer = async () => new Response("<html>503</html>", { status: 503 });
    ag10.ground.terrainSrc = null;
    await rejoin(ag10, { terrain: { seed: 1, size: 40 }, sky: { preset: "dusk" } });
    check("a join's view whose terrain.js failed still takes its sky (bot #392 19)", ag10.senses.skyState?.preset === "dusk" && !!ag10.ground.terrainRetry, JSON.stringify(ag10.senses.skyState));
    // ...and a sky removed while the body was away is gone from its view too, not kept from the last visit (cold read)
    await rejoin(ag10, {});
    check("a rejoin to a world whose sky went while the body was away has no sky", ag10.senses.skyState == null, JSON.stringify(ag10.senses.skyState));
    ag10.close(); }

  // G2-062: the rig and skeleton reads have a deadline too, and a skeleton read that threw or met a 5xx isn't kept as
  // "this body has no skeleton": the next body asks again
  { const { rigBonesFor } = await import("../../mcpl/rig-bones.ts");
    const { HeadlessBody } = await import("../../mcpl/physics.ts");
    const { fixture } = await import("../fixtures/body-fixture.ts");
    const vrm = fixture();
    seen.length = 0;
    answer = async () => new Response(vrm);
    await rigBonesFor("http://rig.test", "store/rigged.vrm");
    check("a read of an avatar's rig has a deadline (rigbones.ts)", bounded(readOf("rigged.vrm")), readOf("rigged.vrm") ? "no signal" : "no read");
    seen.length = 0;
    answer = async () => new Response("busy", { status: 503 });
    const busy = await HeadlessBody.create("http://skel.test", "store/skel.vrm");
    check("a read of an avatar's skeleton has a deadline (physics.ts skeletonFor)", bounded(readOf("skel.vrm")), readOf("skel.vrm") ? "no signal" : "no read");
    answer = async () => new Response(vrm);
    const back = await HeadlessBody.create("http://skel.test", "store/skel.vrm");
    check("a skeleton read the server answered 503 isn't kept: the next body gets the skeleton", busy === null && back !== null && seen.filter((x) => x.url.includes("skel.vrm")).length === 2, `${busy} then ${back}`);
    answer = async () => { throw new DOMException("The operation timed out.", "TimeoutError"); };
    const slow = await HeadlessBody.create("http://skel.test", "store/slow.vrm");
    answer = async () => new Response(vrm);
    const after = await HeadlessBody.create("http://skel.test", "store/slow.vrm");
    check("...and nor is one that timed out", slow === null && after !== null, `${slow} then ${after}`);
    { const logged: string[] = [], realError = console.error;
      console.error = (...a: unknown[]) => { logged.push(a.map(String).join(" ")); };
      try { answer = async () => new Response("busy", { status: 503 }); await HeadlessBody.create("http://skel.test", "store/once.vrm"); }
      finally { console.error = realError; answer = async () => new Response(vrm); }
      const lines = logged.filter((l) => l.includes("store/once.vrm"));
      check("a skeleton read the server answered 503 is logged once, not also as a body that will slump (#392 r2 3)", lines.length === 1 && /will retry next fall/.test(lines[0]), JSON.stringify(logged)); }
    // G2-061: the skeleton is the server's file at that version: another server's file of the same path is read from
    // that server, and an avatar-updated event (invalidateBodyAsset) has it read again
    seen.length = 0;
    await HeadlessBody.create("http://other.test", "store/skel.vrm");
    check("a skeleton is read per server: the same path on another server is read from it (G2-061)", seen.some((x) => x.url.startsWith("http://other.test/")), JSON.stringify(seen.map((x) => x.url)));
    const ag4: any = new WorldAgent({ name: "reader4", world: "reads-bench", url: "ws://127.0.0.1:1/ws" });
    seen.length = 0;
    await HeadlessBody.create(ag4.httpBase, "store/skel.vrm");
    await HeadlessBody.create(ag4.httpBase, "store/skel.vrm");
    const once = seen.length;
    ag4.invalidateBodyAsset("skel");
    await HeadlessBody.create(ag4.httpBase, "store/skel.vrm");
    check("...kept for the next body, and read again once its avatar's bytes change (avatar-updated)", once === 1 && seen.length === 2, `${once} read(s), then ${seen.length}`);
    ag4.close();
    // a skeleton whose avatar changed while it downloaded isn't kept: the read in flight is what forgetReadings forgets
    // (the skeleton is built from rig-bones.ts's one read of the file's JSON, as the rig and stature are)
    const { forgetReadings } = await import("../../mcpl/rig-bones.ts");
    seen.length = 0;
    let release!: () => void; const held = new Promise<void>((r) => { release = r; });
    answer = async () => { await held; return new Response(vrm); };
    const during = HeadlessBody.create("http://held.test", "store/held.vrm");
    await tryUntil("the first skeleton read is under way", () => seen.length === 1, { ms: 3000 });
    forgetReadings("http://held.test", "held"); release(); await during;
    answer = async () => new Response(vrm);
    await HeadlessBody.create("http://held.test", "store/held.vrm");
    check("a skeleton read in flight when its avatar changed isn't kept: the next body reads the new bytes", seen.length === 2, `${seen.length} read(s)`);
    // ...and that old read failing afterwards doesn't drop the newer read cached in its place
    seen.length = 0;
    let fail!: () => void; const failing = new Promise<void>((r) => { fail = r; });
    let n = 0;
    answer = async () => { if (n++ === 0) { await failing; return new Response("busy", { status: 503 }); } return new Response(vrm); };
    const old = HeadlessBody.create("http://swap.test", "store/swap.vrm");
    await tryUntil("the old skeleton read is under way", () => seen.length === 1, { ms: 3000 });
    forgetReadings("http://swap.test", "swap");
    const fresh = await HeadlessBody.create("http://swap.test", "store/swap.vrm");
    fail(); await old;
    await HeadlessBody.create("http://swap.test", "store/swap.vrm");
    check("...and an old read that fails after the avatar changed leaves the new one cached: a third body reads nothing", fresh !== null && seen.length === 2, `${seen.length} read(s)`);
    // ...and the agent's own body (ensureBody) keeps none of those either: a fall whose skeleton read failed is followed by
    // one that reads it again, and a new avatar, or new bytes for this one, even mid-read, builds the next fall's body afresh
    // (bot #392 1, 2)
    { const ag7: any = new WorldAgent({ name: "faller", world: "reads-bench", url: "ws://127.0.0.1:1/ws" });
      ag7.avatar = "store/fall.vrm";
      const reads = (part: string) => seen.filter((x) => x.url.includes(part)).length;
      seen.length = 0;
      answer = async () => new Response("busy", { status: 503 });
      const failed = await ag7.ensureBody();
      answer = async () => new Response(vrm);
      const built = await ag7.ensureBody();
      check("an agent whose body's skeleton read failed reads it again at its next fall (bot #392 2)", failed === null && built !== null && reads("fall.vrm") === 2, `${failed} then ${built}, ${reads("fall.vrm")} read(s)`);
      check("...and keeps the body it built: a third fall reads nothing", (await ag7.ensureBody()) === built && reads("fall.vrm") === 2, `${reads("fall.vrm")} read(s)`);
      ag7.setAvatar("store/fall2.vrm");
      const worn = await ag7.ensureBody();
      check("a body that changed avatar falls as its new one (bot #392 1)", worn !== null && worn !== built && reads("fall2.vrm") === 1, `${reads("fall2.vrm")} read(s), same body ${worn === built}`);
      // avatar-updated for the file it wears, while a fall reads it
      ag7.invalidateBodyAsset("fall2");
      let go!: () => void; const gate = new Promise<void>((r) => { go = r; });
      answer = async () => { await gate; return new Response(vrm); };
      const during = ag7.ensureBody();
      await tryUntil("a fall's skeleton read is under way", () => reads("fall2.vrm") === 2, { ms: 3000 });
      ag7.invalidateBodyAsset("fall2"); go();
      const after = await during;
      check("...and one whose avatar's bytes changed while its fall read them builds from the new bytes, and keeps that body",
        after !== null && after !== worn && reads("fall2.vrm") === 3 && (await ag7.ensureBody()) === after && reads("fall2.vrm") === 3, `${reads("fall2.vrm")} read(s), new ${after !== worn}`);
      // a body built for an avatar worn before isn't reused once that avatar's bytes changed while another was worn
      // (cold read: A, then B, avatar-updated for A, then A again)
      answer = async () => new Response(vrm);
      ag7.setAvatar("store/fallA.vrm"); const a1 = await ag7.ensureBody();
      ag7.setAvatar("store/fallB.vrm"); ag7.invalidateBodyAsset("fallA"); ag7.setAvatar("store/fallA.vrm");
      const a2 = await ag7.ensureBody();
      check("...nor one built for an avatar whose bytes changed while another was worn", a1 !== null && a2 !== null && a2 !== a1 && reads("fallA.vrm") === 2, `${reads("fallA.vrm")} read(s), same ${a2 === a1}`);
      ag7.close(); }
    { const ag8: any = new WorldAgent({ name: "racer", world: "reads-bench", url: "ws://127.0.0.1:1/ws" });
      const spied = (b: any) => { if (b) { const stop = b.stop.bind(b); b.stops = 0; b.stop = () => { b.stops++; stop(); }; } return b; };
      seen.length = 0;
      let go!: () => void; const gate = new Promise<void>((r) => { go = r; });
      answer = async (u) => { if (u.includes("raceX.vrm")) await gate; return new Response(vrm); };
      ag8.avatar = "store/raceX.vrm";
      const stale = ag8.ensureBody(++ag8.bodyEpoch);
      await tryUntil("the stale fall's skeleton read is under way", () => seen.some((x) => x.url.includes("raceX.vrm")), { ms: 3000 });
      ag8.setAvatar("store/raceY.vrm");
      const newer = spied(await ag8.ensureBody(++ag8.bodyEpoch));
      ag8.invalidateBodyAsset("raceY");
      go(); await stale;
      check("a stale fall's body read that ends after a newer fall began on a changed avatar leaves the newer fall's body running (#392 r2 1)",
        newer !== null && newer.stops === 0 && ag8.body === newer, `${newer?.stops} stop(s), kept ${ag8.body === newer}`);
      answer = async () => new Response(vrm);
      ag8.setAvatar("store/raceP.vrm");
      const old = spied(await ag8.ensureBody());
      ag8.setAvatar("store/raceQ.vrm");
      answer = async () => new Response("busy", { status: 503 });
      const none = await ag8.ensureBody();
      check("a rebuild for a changed avatar that read nothing stops and drops the old avatar's body (#392 r2 1)",
        old !== null && none === null && old.stops === 1 && ag8.body === null, `${none}, ${old?.stops} stop(s), body kept ${ag8.body !== null}`);
      seen.length = 0;
      let open!: () => void; const both = new Promise<void>((r) => { open = r; });
      answer = async () => { await both; return new Response(vrm); };
      ag8.setAvatar("store/raceR.vrm");
      const one = ag8.ensureBody(), two = ag8.ensureBody();
      await tryUntil("the racing falls' skeleton read is under way", () => seen.some((x) => x.url.includes("raceR.vrm")), { ms: 3000 });
      open();
      const [b1, b2] = await Promise.all([one, two]);
      check("two falls reading the same avatar at once end on one body, the first built (#392 r2 1)",
        b1 !== null && b1 === b2 && ag8.body === b1 && (await ag8.ensureBody()) === b1, `same ${b1 === b2}, kept ${ag8.body === b1}`);
      ag8.close(); }
    // A VRM is many megabytes, and the skeleton, like the rig, is in its JSON chunk alone: a server that ignores Range
    // (200, the whole file) is read only up to the end of that chunk, and the stream is cancelled. Here the rest of the
    // file never arrives, as on a link too slow to finish it, and every timeout runs at 1/20 (the door's 10 s is 0.5 s)
    const jsonEnd = 20 + new DataView(vrm.buffer, vrm.byteOffset).getUint32(12, true);
    // the stream fails when its fetch's signal aborts, as a real download does
    const wholeFile = (cancelled: { n: number }) => () => { const signal = seen.at(-1)?.signal as AbortSignal | undefined; return Promise.resolve(new Response(new ReadableStream({
      start(c) { c.enqueue(vrm.slice(0, 7)); setTimeout(() => c.enqueue(vrm.slice(7, jsonEnd)), 20); signal?.addEventListener("abort", () => { try { c.error(signal.reason); } catch {} }); },   // ...then nothing more
      cancel() { cancelled.n++; },
    }))); };
    AbortSignal.timeout = ((ms: number) => { const sig = realTimeout(ms / 20); timed.set(sig, ms); return sig; }) as typeof AbortSignal.timeout;
    try {
      seen.length = 0;
      const cancelled = { n: 0 };
      answer = wholeFile(cancelled) as any;
      const [one, two] = await Promise.all([HeadlessBody.create("http://whole.test", "store/whole.vrm"), HeadlessBody.create("http://whole.test", "store/whole.vrm")]);
      check("a skeleton from a server that ignores Range is read up to its JSON chunk, never the rest, once for two bodies asking together",
        one !== null && two !== null && seen.length === 1 && cancelled.n === 1, `${one} ${two}, ${seen.length} read(s), ${cancelled.n} cancelled`);
      // the header comes first and the JSON in later chunks, the last running past its end (a real stream's first chunk
      // is often smaller than a VRM's JSON): read on to the chunk's end, then cancelled
      seen.length = 0;
      const split = { n: 0 };
      answer = (() => { const signal = seen.at(-1)?.signal as AbortSignal | undefined; return Promise.resolve(new Response(new ReadableStream({
        start(c) { c.enqueue(vrm.slice(0, 7)); c.enqueue(vrm.slice(7, 30)); setTimeout(() => c.enqueue(vrm.slice(30, jsonEnd + 100)), 20);
          signal?.addEventListener("abort", () => { try { c.error(signal.reason); } catch {} }); },
        cancel() { split.n++; },
      }))); }) as any;
      const parts = await HeadlessBody.create("http://whole.test", "store/split.vrm");
      check("...and one whose JSON arrives after its header, in chunks, is read on to its end before the stream is cancelled",
        parts !== null && split.n === 1, `${parts}, ${split.n} cancelled`);
      // a header that declares a JSON chunk past GLB_MAX_JSON is refused at byte 20, not read on to the deadline
      seen.length = 0;
      const huge = new Uint8Array(vrm.subarray(0, 20)); new DataView(huge.buffer).setUint32(12, 0xfffffff0, true);   // a copy: the fixture may be a Buffer, whose slice is a view
      const hugeCut = { n: 0 };
      answer = (() => { const signal = seen.at(-1)?.signal as AbortSignal | undefined; return Promise.resolve(new Response(new ReadableStream({
        start(c) { c.enqueue(huge); signal?.addEventListener("abort", () => { try { c.error(signal.reason); } catch {} }); }, cancel() { hugeCut.n++; } }))); }) as any;
      // "at once": refused before the read's deadline fired, whatever the box's load (bot #392 34: not a wall-clock bound)
      const hugeRig = await rigBonesFor("http://whole.test", "store/huge.vrm"), hugeSig = seen.at(-1)?.signal as AbortSignal | undefined;
      check("...and one whose header declares a JSON chunk past GLB_MAX_JSON is refused at once, its stream cancelled",
        hugeRig === null && hugeCut.n === 1 && hugeSig?.aborted === false, `${JSON.stringify(hugeRig)}, deadline fired ${hugeSig?.aborted}, ${hugeCut.n} cancelled`);
      seen.length = 0;
      answer = wholeFile({ n: 0 }) as any;
      const rig = await rigBonesFor("http://whole.test", "store/wholerig.vrm");
      check("...and so is a rig: the door's deadline covers the header and JSON, not the whole file", !!rig?.bones.length, JSON.stringify(rig));
      // a server that honours Range is asked for the header, then the header and JSON chunk: no read of the whole file
      seen.length = 0;
      answer = (async () => {
        const r = /bytes=0-(\d+)/.exec(seen.at(-1)?.range ?? "");
        if (!r) return new Response(vrm);
        const end = Math.min(Number(r[1]) + 1, vrm.length);
        return new Response(vrm.slice(0, end), { status: 206, headers: { "content-range": `bytes 0-${end - 1}/${vrm.length}` } });
      }) as any;
      const ranged = await HeadlessBody.create("http://ranged.test", "store/ranged.vrm");
      check("a skeleton from a server that honours Range asks for the header and JSON chunk only", ranged !== null && seen.length === 2 &&
        seen[0].range === "bytes=0-19" && seen[1].range === `bytes=0-${jsonEnd - 1}`, JSON.stringify(seen.map((x) => x.range)));
      // a server that never answers: the fetch is aborted at the door's deadline, not left to pull the file later
      seen.length = 0;
      answer = (() => { const sig = seen.at(-1)?.signal as AbortSignal | undefined; return new Promise<Response>((_, no) => sig?.addEventListener("abort", () => no(sig.reason))); }) as any;
      const silent = await HeadlessBody.create("http://slow.test", "store/silent.vrm");
      const sig = seen.at(-1)?.signal as AbortSignal | undefined;
      answer = async () => new Response(vrm);
      const again = await HeadlessBody.create("http://slow.test", "store/silent.vrm");
      check("...and one whose server never answers aborts its fetch at the deadline, and isn't kept", silent === null && sig?.aborted === true && again !== null, `${silent}, signal aborted ${sig?.aborted}, then ${again}`);
      // bot #392 5, 15: a 4xx is an answer about the file (none here), kept as nothing to read, as a geometry read keeps
      // one; a 5xx is asked again. Either way the error's body is let go unread, not left open to its deadline
      const errorAnswer = (status: number, cut: { n: number }) => () => Promise.resolve(new Response(new ReadableStream({
        start(c) { c.enqueue(new TextEncoder().encode("<html>no</html>")); }, cancel() { cut.n++; } }), { status }));
      seen.length = 0;
      const cut404 = { n: 0 };
      answer = errorAnswer(404, cut404) as any;
      await rigBonesFor("http://err.test", "store/gone.vrm"); await rigBonesFor("http://err.test", "store/gone.vrm");
      check("an avatar file the server answers 404 is kept as nothing to read: asked once, its body let go unread (bot #392 5, 15)",
        seen.length === 1 && cut404.n === 1, `${seen.length} read(s), ${cut404.n} cancelled`);
      seen.length = 0;
      const cut503 = { n: 0 };
      answer = errorAnswer(503, cut503) as any;
      await rigBonesFor("http://err.test", "store/busy.vrm"); await rigBonesFor("http://err.test", "store/busy.vrm");
      check("...and one it answers 503 is asked again, each answer's body let go unread", seen.length === 2 && cut503.n === 2, `${seen.length} read(s), ${cut503.n} cancelled`);
      seen.length = 0;
      answer = errorAnswer(429, { n: 0 }) as any;
      await rigBonesFor("http://err.test", "store/busy429.vrm"); await rigBonesFor("http://err.test", "store/busy429.vrm");
      check("...and so is one it answers 429: only 404, 410 and 416 say there is no file", seen.length === 2, `${seen.length} read(s)`);
      // bot #392 6: a server that answers the header's Range (206) but the JSON's with the whole file (200: a proxy, or a
      // server changed between the two) is read only to the JSON's end, as a first 200 is, not to the deadline
      seen.length = 0;
      const second = { n: 0 };
      answer = (() => { const sig2 = seen.at(-1)?.signal as AbortSignal | undefined;
        if (seen.length === 1) return Promise.resolve(new Response(vrm.slice(0, 20), { status: 206, headers: { "content-range": `bytes 0-19/${vrm.length}` } }));
        return Promise.resolve(new Response(new ReadableStream({ start(c) { c.enqueue(vrm.slice(0, jsonEnd)); sig2?.addEventListener("abort", () => { try { c.error(sig2.reason); } catch {} }); }, cancel() { second.n++; } }))); }) as any;
      const mixed = await rigBonesFor("http://mixed.test", "store/mixed.vrm");
      check("a JSON read answered 200 after a ranged header is read to the JSON's end and cancelled (bot #392 6)", !!mixed?.bones.length && second.n === 1, `${JSON.stringify(mixed)}, ${second.n} cancelled`);
      // bot #392 10: a whole-file answer that ends inside its declared JSON chunk was cut off: a failed read, asked again,
      // not kept as a file with nothing to read
      seen.length = 0;
      answer = async () => new Response(vrm.slice(0, jsonEnd - 10));
      const cutOff = await rigBonesFor("http://cut.test", "store/cut.vrm");
      answer = async () => new Response(vrm);
      const whole = await rigBonesFor("http://cut.test", "store/cut.vrm");
      check("a whole-file answer cut off inside its JSON chunk isn't kept: the next read gets the rig (bot #392 10)", cutOff === null && !!whole?.bones.length && seen.length === 2, `${JSON.stringify(cutOff)} then ${!!whole}, ${seen.length} read(s)`);
      // bot #392 13: a GLB whose JSON is a bare value (1) is no model: the body is null, not a rejected create
      const glbOf = (json: string) => { const j = new TextEncoder().encode(json.padEnd(Math.ceil(json.length / 4) * 4, " ")), b = new Uint8Array(20 + j.length), dv = new DataView(b.buffer);
        dv.setUint32(0, 0x46546c67, true); dv.setUint32(4, 2, true); dv.setUint32(8, b.length, true); dv.setUint32(12, j.length, true); dv.setUint32(16, 0x4e4f534a, true); b.set(j, 20); return b; };
      answer = async () => new Response(glbOf("1"));
      const bare = await HeadlessBody.create("http://bare.test", "store/bare.vrm").then((b) => ({ b }), (e) => ({ e: String(e) }));
      check("a GLB whose JSON is a bare number makes no body, and doesn't throw (bot #392 13)", !("e" in bare) && bare.b === null, JSON.stringify(bare));
      // bot #392 11: a file that isn't a model still says so in the door's log, for the body that slumps on it
      const logged: string[] = [], realError = console.error;
      console.error = (...a: unknown[]) => { logged.push(a.map(String).join(" ")); };
      try { answer = async () => new Response("<html><body>a page, not a model</body></html>"); await HeadlessBody.create("http://page.test", "store/page.vrm"); }
      finally { console.error = realError; }
      check("a body whose file isn't a model logs that it will slump, naming the file (bot #392 11)", logged.some((l) => l.includes("page.test/library/store/page.vrm") && /has no readable GLB\/VRM skeleton; falling back to slump/.test(l)), JSON.stringify(logged));
    } finally { AbortSignal.timeout = ((ms: number) => { const sig = realTimeout(ms); timed.set(sig, ms); return sig; }) as typeof AbortSignal.timeout; } }

  // G6-034: a posture clip roster (/animations) that failed to load isn't kept as empty for the body's life: the next
  // clip asks again, and finds the world's own path for it
  { const { PoseClips } = await import("../../mcpl/pose-clips.ts");
    const clips = new PoseClips("http://clips.test");
    seen.length = 0;
    answer = async (u) => { if (u.endsWith("/animations")) throw new DOMException("The operation timed out.", "TimeoutError"); return new Response("no", { status: 404 }); };
    await clips.load("sit").catch(() => {});
    answer = async (u) => u.endsWith("/animations") ? Response.json([{ name: "sit_laying_on_ground", path: "custom/lie.vrma" }]) : new Response("no", { status: 404 });
    await clips.load("lie").catch(() => {});
    check("a clip roster that failed to load is asked again by the next clip, which reads the world's path for it (G6-034)",
      seen.filter((x) => x.url.endsWith("/animations")).length === 2 && seen.some((x) => x.url.endsWith("/library/custom/lie.vrma")), JSON.stringify(seen.map((x) => x.url)));
    answer = async () => new Response("no", { status: 404 });
    await clips.load("idle").catch(() => {});
    check("...and one it read is kept: a third clip doesn't ask again", seen.filter((x) => x.url.endsWith("/animations")).length === 2, JSON.stringify(seen.map((x) => x.url))); }
  // a roster answered with JSON that isn't a list is an empty roster, kept, as before: not a throw that asks again at every clip (bot #392 28)
  { const { PoseClips } = await import("../../mcpl/pose-clips.ts");
    const clips = new PoseClips("http://oddroster.test");
    seen.length = 0;
    answer = async (u) => u.endsWith("/animations") ? Response.json({ clips: [] }) : new Response("no", { status: 404 });
    await clips.load("sit").catch(() => {}); await clips.load("lie").catch(() => {});
    check("a clip roster answered with JSON that isn't a list is kept as empty: asked once for two clips (bot #392 28)", seen.filter((x) => x.url.endsWith("/animations")).length === 1, JSON.stringify(seen.map((x) => x.url))); }
  for (const status of [408, 429]) {
    const { PoseClips } = await import("../../mcpl/pose-clips.ts");
    const clips = new PoseClips(`http://roster${status}.test`);
    seen.length = 0;
    answer = async (u) => u.endsWith("/animations") ? new Response("later", { status }) : new Response("no", { status: 404 });
    await clips.load("sit").catch(() => {});
    answer = async (u) => u.endsWith("/animations") ? Response.json([{ name: "sit_laying_on_ground", path: "custom/lie.vrma" }]) : new Response("no", { status: 404 });
    await clips.load("lie").catch(() => {});
    check(`a clip roster answered ${status} is asked again by the next clip, which reads the world's path for it (#392 r2 2)`,
      seen.filter((x) => x.url.endsWith("/animations")).length === 2 && seen.some((x) => x.url.endsWith("/library/custom/lie.vrma")), JSON.stringify(seen.map((x) => x.url)));
  }
  // #41: WorldAgent reads shared JOIN_TOKEN when WORLD_TOKEN is unset; an explicit WORLD_TOKEN (even "") wins
  { const prevW = process.env.WORLD_TOKEN, prevJ = process.env.JOIN_TOKEN;
    try {
      delete process.env.WORLD_TOKEN; process.env.JOIN_TOKEN = "shared-door";
      const agTok: any = new WorldAgent({ url: "ws://127.0.0.1:1/ws", name: "tok-test", agentToken: "" });
      const hFallback = agTok.readHeaders.authorization, jFallback = agTok.joinMsg().token;
      process.env.WORLD_TOKEN = "override-door";
      const hOverride = agTok.readHeaders.authorization, jOverride = agTok.joinMsg().token;
      process.env.WORLD_TOKEN = "";
      const hEmpty = agTok.readHeaders.authorization, jEmpty = agTok.joinMsg().token;
      agTok.close();
      check("WorldAgent falls back to JOIN_TOKEN when WORLD_TOKEN is unset, while explicit WORLD_TOKEN (even '') wins (#41)",
        hFallback === "Bearer shared-door" && jFallback === "shared-door"
        && hOverride === "Bearer override-door" && jOverride === "override-door"
        && hEmpty === undefined && jEmpty === "",
        JSON.stringify({ hFallback, jFallback, hOverride, jOverride, hEmpty, jEmpty }));
    } finally {
      if (prevW === undefined) delete process.env.WORLD_TOKEN; else process.env.WORLD_TOKEN = prevW;
      if (prevJ === undefined) delete process.env.JOIN_TOKEN; else process.env.JOIN_TOKEN = prevJ;
    } }
} finally {
  globalThis.fetch = realFetch;
}
done();
