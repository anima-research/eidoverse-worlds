// test/protocol/agent-shove-check.ts — body shove for an agent's body: a real mcpl/agent.ts WorldAgent walking (the move
// tool, walk_to's new name) against a real sequencer running eidosim. Its walk pushes loose things it walks into through the
// same punt {contact: true} a person's client sends (shared/shove.js decides, the authority admits). Scratch port, scratch
// WORLDS_DIR/OPT_DIR, never 8968/8970.   usage: BUN_RUNTIME_TRANSPILER_CACHE_PATH=0 bun test/protocol/agent-shove-check.ts
//   AS1  a low crate (the authority's body steps over it) in the path: shoved along the walk, the walk arrives
//   AS2  a tall crate (solid to the authority): the walk goes up against it instead of stopping short, shoves it, and asks
//        again; bounded tries, then it stops as any refused walk does
//   AS3  walking along a crate's face and standing still beside it: no punt
//   AS4  a locked crate in the path: no punt (walked through: it is low)
//   AS5  a STATIC tall crate (the same size as AS2's) in the path: the planner routes round it — no punt, it stays put,
//        the walk arrives, and the body left the straight line to get there (the navgrid's value for what isn't shoveable)
//   AS6  a HEAVY dynamic tall crate (2000 kg: a walking body's shove slides it less than the shover's own "it moved") in
//        the path: routed round as AS5's is — no shove, the walk arrives off the straight line (review r4 F1a)
//   AS7  a light crate, passable when the walk is planned, locked just after the authority refused the step into it: no shove
//        may come, so the walk re-plans round it as soon as it is there, and arrives (review r4 F1b)
//   AS8  AS7's re-planned walk superseded by a new move, which is then stopped: neither walk reports the first walk's
//        crate (the re-plan's answer is written only while it is still the walk under way; review r5 F1)
//   AS9  AS7's crate, unlocked where it stands: the walk plans through it again (a misjudged mark holds only while its lock, physics and
//        mass do; review r5 F5)
//   AS10 a light long crate backed against two locked posts: the walk presses it, it doesn't budge, the walk stalls, re-plans
//        round it and arrives (the stall branch's row; review r5 F5)
//   AS11 a stall blames only a thing the stride presses into, not one it grazes (pure; review r5 F5)
//   AS12 a cup on a table: move {to: "cup"} is accepted and ends beside the table on the floor (review r6 L1)
//   AS13 a child thing with no physics shape: its destination is its world position; a label two things share is refused with both (r6 L2; R 10-17)
//   AS14 a misjudged crate rescaled in place is judged afresh (pure; review r6 L3)
//   AS15 a rejoin keeps the gates the agent chose with consent: what it closed stays closed
//   AS17 a heavy loose lamp (a thin post under a wide cap: the feet fit beside the post, the authority's box is solid): the feet never pass what
//        the authority allowed, and no walk says it arrived where the world doesn't have the body
//   AS18 a crate made where the body stands pushes it out, and the next walk meets its corner: nothing to shove, so it goes round without waiting
//   AS16 a walk asked while the track's speed allowance is spent waits for it to refill and arrives
// @ts-nocheck
import fs from "node:fs";
import path from "node:path";
import { ENGINE, scratch } from "../gate/common.ts";
import { readLog } from "../../shared/protocol/fold.js";
import { suite } from "../gate/suite.ts";
import { until, tryUntil, pause } from "../gate/wait.ts";
import { startServer } from "../harness/harness.ts";
import { idAliases } from "../harness/id-alias.ts";
import { helloOf } from "../../shared/protocol/hello.js";
import { TRACK } from "../../shared/mover.js";

const root = scratch("agentshove");
const S = suite("agentshove-check", { cap: 700 }), { ok } = S;
const T = (r) => r?.content?.[0]?.text ?? "";
const { supportShape } = await import("../../mcpl/physics.ts");

async function writeBoxGlb(file, ...sizes) {   // each [x, y, z] standing at the origin, or [x, y, z, up]
  const { Document, NodeIO } = await import("@gltf-transform/core");
  const doc = new Document(); const buf = doc.createBuffer();
  const P = [], F = [];
  for (const [sx, sy, sz, up = 0] of sizes) { const x = sx / 2, z = sz / 2, b = P.length;
    P.push([-x, up, -z], [x, up, -z], [x, up + sy, -z], [-x, up + sy, -z], [-x, up, z], [x, up, z], [x, up + sy, z], [-x, up + sy, z]);
    F.push(...[[0, 2, 1], [0, 3, 2], [4, 5, 6], [4, 6, 7], [0, 1, 5], [0, 5, 4], [3, 7, 6], [3, 6, 2], [0, 4, 7], [0, 7, 3], [1, 2, 6], [1, 6, 5]].map((f) => f.map((k) => k + b))); }
  const pos = doc.createAccessor().setType("VEC3").setArray(new Float32Array(P.flat())).setBuffer(buf);
  const idx = doc.createAccessor().setType("SCALAR").setArray(new Uint16Array(F.flat())).setBuffer(buf);
  doc.createScene().addChild(doc.createNode("box").setMesh(doc.createMesh().addPrimitive(doc.createPrimitive().setAttribute("POSITION", pos).setIndices(idx))));
  fs.mkdirSync(path.dirname(file), { recursive: true });
  await new NodeIO().write(file, doc);
}

const W = path.join(root, "w"), OPT = path.join(root, "opt"); fs.mkdirSync(W, { recursive: true });
await Promise.all([
  writeBoxGlb(path.join(OPT, "test/lowcrate.glb"), [0.6, 0.5, 0.6]),
  writeBoxGlb(path.join(OPT, "test/tallcrate.glb"), [0.6, 1.2, 0.6]),
  writeBoxGlb(path.join(OPT, "test/longcrate.glb"), [3, 1.2, 0.6]),
  writeBoxGlb(path.join(OPT, "test/post.glb"), [0.3, 1.2, 0.3]),
  writeBoxGlb(path.join(OPT, "test/table.glb"), [2, 0.8, 2]),
  writeBoxGlb(path.join(OPT, "test/cup.glb"), [0.1, 0.12, 0.1]),
  writeBoxGlb(path.join(OPT, "test/lamp.glb"), [0.12, 2.8, 0.12], [1.4, 0.4, 1.4, 2.6]),
]);
const env = (extra = {}) => ({ ...process.env, WORLDS_DIR: W, OPT_DIR: OPT, SKIP_OPT_SWEEP: "1", HOST: "127.0.0.1",
  BUN_RUNTIME_TRANSPILER_CACHE_PATH: "0", JOIN_TOKEN: "", SERVER_OPERATORS: "", TRUST_NAMES: "1", EIDO_FLIGHT_REHEARSAL: "", SESSIONS_PATH: path.join(root, "sessions.json"), ...extra });
// 4 parallel scratch worlds on ONE shared server: independent scenario groups run concurrently with deterministic row replay
const YARDS = ["yard-1", "yard-2", "yard-3", "yard-4"];
const founded = YARDS.map((w) => Bun.spawnSync(["bun", "tools/world.ts", "found", w, "--owner", "Ann"], { cwd: ENGINE, env: env() }));
ok(founded.every((r) => r.exitCode === 0), "(setup) found yard, Ann owns it", founded.find((r) => r.exitCode !== 0)?.stderr.toString().slice(-300));

const srv = await startServer(env(), root, { from: 9640 }), { port, proc } = srv;
const closers: (() => void)[] = [];
const done = (code) => { for (const c of closers) try { c(); } catch {} try { proc.kill(); } catch {} S.done("", code !== 0); };
process.on("exit", () => { try { proc.kill(); } catch {} });

type RecEvent = { kind: "ok"; args: any[] } | { kind: "na"; args: any[] } | { kind: "log"; args: any[] };
const mkRec = () => {
  const evs: RecEvent[] = [];
  return {
    ok: (...args: any[]) => evs.push({ kind: "ok", args }),
    na: (...args: any[]) => evs.push({ kind: "na", args }),
    log: (...args: any[]) => evs.push({ kind: "log", args }),
    replay: () => { for (const e of evs) { if (e.kind === "ok") ok(...e.args); else if (e.kind === "na") S.na(...e.args); else console.log(...e.args); } },
  };
};

try {
  ok(!srv.dead, "(setup) the server is up"); if (srv.dead) done(1);
  const { WorldAgent } = await import("../../mcpl/agent.ts");
  const { HANDLERS } = await import("../../mcpl/tools.ts");

  async function openYard(world: string) {
    const IDS = idAliases();
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`); const msgs: any[] = [];
    ws.onmessage = (ev) => msgs.push(JSON.parse(String(ev.data)));
    await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
    ws.send(JSON.stringify({ type: "join", hello: helloOf(), world, id: "Ann", avatar: "", replica: true }));
    await tryUntil(`Ann's join (${world}) is answered`, () => msgs.some((m) => m.type === "snapshot" || m.type === "error"), { ms: 4000, step: 50 });
    let rn = 0;
    const ann = { ws, msgs, close: () => ws.close(),
      // R 10-17: the suite's names ride as placeholders and minted ids (test/harness/id-alias.ts)
      req: async (verb, args = {}) => { const id = `q${++rn}`; ws.send(JSON.stringify({ type: "request", id, verb, args: IDS.out(verb, args) }));
        const r = await tryUntil(`the reply to ${verb}`, () => msgs.find((m) => m.type === "reply" && m.id === id), { ms: 4000, step: 50 }); return r ? IDS.back(r.reply) : { ok: false, timeout: true }; } };
    const ag = new WorldAgent({ url: `ws://127.0.0.1:${port}/ws`, name: "Hep", world, avatar: "" });
    closers.push(() => { try { ag.close(); } catch {} try { ann.close(); } catch {} });
    await ag.connect(); await tryUntil(`the agent's snapshot (${world})`, () => ag.snapshot, { ms: 3000, step: 50 });
    const HEP = ag.replica?.you;
    const phys = await ann.req("set", { id: "@world", component: "physics-engine", value: { engine: "eidosim@1.0.0" } });
    // R 10-17: a writer never chooses an id: each thing is made with a placeholder and labelled with its scene name; the
    // authority mints its id; N(name) reads the scene name as that id (IDS.of)
    const N = (n) => IDS.of(n);
    const mk = (name, args) => ann.req("create", { ...args, id: `$${name}`, components: { label: name, ...(args.components ?? {}) } });
    const crate = (id, model, pos, extra = {}, mass = 20) => mk(id, { model, components: { transform: { pos, q: [0, 0, 0, 1], scale: [1, 1, 1] }, physics: { kind: "dynamic", who: "basic", mass }, ...extra } });
    const call = (name, a = {}) => HANDLERS[name](ag, a, { agent: ag, canPush: () => false, heldActivity: [], cursor: { caughtUpTo: null } }, name);
    const entries = () => readLog(fs.readFileSync(path.join(W, world, "world.jsonl")));
    const shoves = (id) => entries().filter((e) => e.kind === "request" && e.verb === "punt" && e.actor === HEP && !e.body?.refused && e.body?.args?.id === N(id) && e.body?.args?.contact === true);
    // G4-131: a refused punt is never appended, so the log can't say what one was
    // aimed at: anyPunt is every punt the agent SENT at it (its one route, request "punt") plus any logged by that id
    const sentPunts: any[] = []; { const req0 = ag.request.bind(ag); ag.request = (verb, args, ...rest) => { if (verb === "punt") sentPunts.push(args); return req0(verb, args, ...rest); }; }
    const anyPunt = (id) => [...sentPunts.filter((a) => a?.id === N(id)).map((a) => ({ sent: a })),
      ...entries().filter((e) => e.kind === "request" && e.verb === "punt" && e.actor === HEP && JSON.stringify(e.body ?? {}).includes(`"${N(id)}"`)).map((e) => ({ logged: e.body }))];
    const posOf = (id) => ag.replica?.st?.entities?.[N(id)]?.c?.transform?.pos ?? null;
    const settle = async (id) => { if (await tryUntil(`${id} comes to rest`, () => !ag.replica?.sim?.sim?.bodies?.[N(id)], { ms: 10_000 })) await ann.req("wait", {}); };
    const shaped = (ids) => tryUntil(`${ids.join(", ")} measured`, () => ids.every((id) => Array.isArray(ag.replica?.st?.entities?.[N(id)]?.c?.physics?.shape)), { ms: 4000, step: 50 });
    // the agent's own collider for each is fitted (the mesh fetched) before a walk plans: physics.ts supportShape
    const fitted = (ids) => until(`${ids.join(", ")} fitted`, () => ids.every((id) => supportShape(`${ag.world}/${N(id)}`)), { ms: 8000, step: 25 });
    // sample the body while a walk is under way (the walk's own timeout ends it)
    const whileWalking = (walking, each) => until("the walk ends", () => { each(); return !walking(); }, { ms: 120_000, step: 30 });
    // the walk went round what refused its step, with the time limit on waiting for a shove taken away: only the knowledge that none is coming ends it
    const goesRound = async () => {
      const b = await tryUntil("the walk is up against it", () => ag.walkGate?.blocker, { ms: 4000, step: 5 }); if (b) b.until = Infinity;
      const went = !!b && !!await tryUntil("the walk goes round", () => ag.walkPlan?.replanned, { ms: 8000, step: 10 });
      if (!went) await call("stop", {});
      return went; };
    return { goesRound, world, ag, ann, HEP, phys, N, mk, crate, call, shoves, anyPunt, posOf, settle, shaped, fitted, whileWalking };
  }

  const [y1, y2, y3, y4] = await Promise.all(YARDS.map(openYard));
  ok([y1, y2, y3, y4].every((y) => /^u-/.test(y.HEP ?? "") && y.ag.replica?.active), "(setup) the agent joins and folds the world");
  ok([y1, y2, y3, y4].every((y) => y.phys.ok), "(setup) the yard runs eidosim");
  // empty crates (20 and 30 kg): a body's push (BODY_MASS 70 kg, elastic) sends them well along; a full one wouldn't budge much
  const [rLow, rTall, rStill, rLocked] = await Promise.all([
    y1.crate("low", "test/lowcrate.glb", [0, 0, 2]),
    y2.crate("tall", "test/tallcrate.glb", [0, 0, 2], {}, 30),
    y2.crate("still", "test/lowcrate.glb", [4, 0, 2]),
    y1.crate("locked", "test/lowcrate.glb", [4, 0, 2], { lock: true }),
  ]);
  for (const [id, r] of [["low", rLow], ["tall", rTall], ["still", rStill], ["locked", rLocked]] as const) ok(r.ok, `(setup) ${id} crate`, r);
  await Promise.all([y1.shaped(["low", "locked"]), y2.shaped(["tall", "still"])]);
  ok(
    ["low", "locked"].every((id) => Array.isArray(y1.ag.replica?.st?.entities?.[y1.N(id)]?.c?.physics?.shape))
      && ["tall", "still"].every((id) => Array.isArray(y2.ag.replica?.st?.entities?.[y2.N(id)]?.c?.physics?.shape)),
    "(setup) the authority measured each crate's shape (the agent folds it)",
  );

  // Per-scenario buffers so parallel worlds replay in exact AS1..AS16 order
  const R = Object.fromEntries(["AS1", "AS2", "AS3", "AS4", "AS5", "AS6", "AS7", "AS8", "AS9", "AS10", "AS16", "AS15", "AS12", "AS13", "AS17", "AS18"].map((k) => [k, mkRec()]));

  const outcomes = await Promise.allSettled([
    // ---- yard-1: AS1, AS4, AS16, AS15 ----
    (async () => {
      const { ag, N, crate, call, shoves, anyPunt, posOf, settle, shaped, fitted, goesRound, whileWalking } = y1;
      // AS1
      { const rec = R.AS1;
        const m0 = await call("move", { to: [0, 0] }); rec.ok(!m0.isError, "(AS1 setup) the agent stands at the origin", T(m0));
        const w = await call("move", { to: [0, 4.5] }); await settle("low");
        await tryUntil("the low crate's shove is logged and folded", () => shoves("low").length >= 1 && posOf("low")?.[2] > 2.2, { ms: 3000, step: 50 });
        const s = shoves("low"), p = posOf("low");
        rec.ok(s.length >= 1, "AS1 a low crate in the walk's path is shoved: a punt {contact: true} by the agent", { n: s.length, sample: s[0] ?? null, any: anyPunt("low") });
        rec.ok(Array.isArray(p) && p[2] > 2.2, "AS1 …and it moved along the walk (+z)", p);
        rec.ok(!w.isError, "AS1 …and the walk arrived (the authority's body steps over a low crate)", T(w)); }
      // AS4
      { const rec = R.AS4;
        const m0 = await call("move", { to: [4, 0] }); rec.ok(!m0.isError, "(AS4 setup) the agent stands south of the locked crate", T(m0));
        // what the agent SENDS is watched too: a refused contact punt is counted, never written, so the log alone can't see one
        const sent: any[] = [], req = ag.request.bind(ag); ag.request = (verb, args, ...rest) => { if (verb === "punt" && args?.id === N("locked")) sent.push(args); return req(verb, args, ...rest); };
        let reach = 0, walking = true;
        const wp = call("move", { to: [4, 4] }).finally(() => { walking = false; });
        await whileWalking(() => walking, () => { reach = Math.max(reach, ag.pos.z); });
        // behind any punt on the agent's socket: logged before this reply, if it went through the queue (#376 review 8: a read
        // refused at arrival is answered ahead of it, so it is asked again)
        await wp; ag.request = req;
        const bar = await tryUntil("a wait answered in its turn", async () => { const r = await ag.request("wait", {}); return r?.ok === true ? r : undefined; }, { ms: 15000, step: 250 });
        rec.ok(bar?.ok === true, "(AS4 setup) the barrier was answered in its turn (ok, not a refusal at arrival)", bar);
        rec.ok(reach >= 0.9, "(AS4 setup) the walk reached the crate (the behaviour at it was exercised)", { reach });
        rec.ok(anyPunt("locked").length === 0 && sent.length === 0, "AS4 a locked crate in the path: the agent sends no punt at it, and none is in the log", { sent, logged: anyPunt("locked") }); }
      // AS16 (CI macOS, 10-22): a permit refused too-fast is "not yet". The track refills at its speed, so a walk asked while it
      // is spent (just after other walking; on a slow host, often) waits for it instead of ending refused. Spend it with two raw
      // steps out and back (net nowhere, ~3.9 m of allowance), then ask for an ordinary walk at once
      { const rec = R.AS16;
        const at = Array.isArray(ag.trackAt) ? ag.trackAt.slice() : null; rec.ok(!!at, "(AS16 setup) the authority has the body somewhere", { at });
        const out = [at[0] - 1.95, at[1], at[2]], t0 = performance.now();
        const s1 = await ag.request("move", { to: out }), s2 = await ag.request("move", { to: at });
        rec.ok(s1?.ok && s2?.ok, "(AS16 setup) two steps out and back spend the track", { s1: s1?.refused, s2: s2?.refused });
        // G6-093: the walk's own move requests are watched, so the row shows the track WAS spent (a "not yet" came back first)
        const slow: any[] = [], req1 = ag.request.bind(ag); let t1 = 0;
        ag.request = (verb, args, ...rest) => { const r = req1(verb, args, ...rest); if (verb === "move") r.then((x) => { t1 ||= performance.now(); if (x?.refused?.code === "too-fast") slow.push(x.refused); }); return r; };
        const t = T(await call("move", { to: [at[0] - 3, at[2]] })); ag.request = req1;
        // the setup leaves the track ≤ cap − 3.9 m, refilling at its speed; the first permit (TRACK.cap / 2, agent.ts) is refused
        // only while the refill is short of it. t1 − t0 bounds the authority's time from s1 to that permit: past it, none seen is n/a
        const gapMs = Math.round(t1 - t0), refillMs = Math.floor((TRACK.cap / 2 - (TRACK.cap - 3.9)) / TRACK.speed * 1000);
        rec.log("   AS16:", JSON.stringify({ gapMs, refillMs, tooFast: slow.length }));
        // (#376 review 21) when the not-yet path wasn't driven, the arrival row below is n/a too, never a pass; and a walk that
        // made no move request (t1 still 0) is no walk at all
        const driven = slow.length > 0 || (t1 > 0 && gapMs < refillMs);
        if (driven) rec.ok(slow.length >= 1, "(AS16 setup) the walk was told too-fast first (the track was spent when it was asked)", { slow, t, gapMs, refillMs });
        else rec.na("(AS16 setup) the walk was told too-fast first (the track was spent when it was asked)", t1 ? `the walk's first permit came ${gapMs} ms after the spend (the track refills its permit in ${refillMs} ms), so the not-yet path wasn't driven (too-fast seen: ${slow.length})` : "the walk made no move request");
        if (driven || t1 === 0) rec.ok(t1 > 0 && /^arrived/.test(t), "AS16 a walk asked while the track is spent waits for it to refill and arrives (never refused too-fast)", { t, t1 });
        else rec.na("AS16 a walk asked while the track is spent waits for it to refill and arrives (never refused too-fast)", "the not-yet path wasn't driven (see the setup row): its arrival proves nothing about the wait"); }
      // AS15 (review of #260): a rejoin resends what the agent chose with consent. The rejoin reads what the authority holds
      // and sets only what differs; the agent never sends the gate it closed open, and it is closed after. G4-216: the
      // replay's own first read (consent {}) is the authority's table between the join and the replay: closed there too
      { const rec = R.AS15;
        const closed = await ag.request("consent", { move: false });
        const sent: any[] = []; const orig = ag.request.bind(ag); let held = null;
        ag.request = (verb: string, args: any) => { if (verb === "consent") sent.push(args); const r = orig(verb, args);
          if (verb === "consent" && !Object.keys(args ?? {}).length && !held) held = r; return r; };
        let replay = null; const replayOrig = ag.replayConsent.bind(ag); ag.replayConsent = () => (replay = replayOrig());   // the arrival's resend, to await it
        ag.ws?.close();
        await tryUntil("the agent's socket drops", () => !ag.joined, { ms: 5000, step: 50 });
        await tryUntil("the agent rejoins", () => ag.joined, { ms: 15_000, step: 50 });
        await tryUntil("the rejoin's consent replay", () => replay, { ms: 2000, step: 20 }); await replay; delete ag.replayConsent;
        const after = await orig("consent", {}), between = await held;
        ag.request = orig;
        rec.ok(closed?.ok && ag.joined && sent.length > 0 && sent.every((a) => a?.move !== true) && after?.table?.move === false,
          "AS15 (R 10-28) a rejoin keeps the agent's gates: it never sends a closed one open, and it is closed after the replay", { closed, joined: ag.joined, sent, table: after?.table });
        rec.ok(between?.ok && between.table?.move === false, "AS15 …and closed before it: the authority's table, read by the replay before it sends anything, already has move false", { between: between?.table ?? between }); }
      // AS18
      { const rec = R.AS18;
        const m0 = await call("move", { to: [-8, 0] }), x0 = ag.pos.x, z0 = ag.pos.z; rec.ok(!m0.isError, "(AS18 setup) the agent stands where the crate goes", T(m0));
        const r = await crate("under", "test/tallcrate.glb", [x0 + 0.13, 0, z0 - 0.1], {}, 30); await shaped(["under"]); await fitted(["under"]);
        const out = await tryUntil("the crate pushes the body out", () => ag.pos.x < x0 - 0.3, { ms: 4000, step: 10 });
        rec.ok(r.ok && out, "(AS18 setup) a light tall crate made there pushes it out sideways", { r, at: ag.pos });
        const w = call("move", { to: [x0 + 0.13, z0 - 2.1] }), went = await goesRound(), t = T(await w);
        rec.ok(went && anyPunt("under").length === 0 && /^arrived/.test(t) && /under was in the way: you walked round it/.test(t), "AS18 a walk that meets its corner, with nothing to shove, goes round without waiting and doesn't speak of a shove", { went, t, punts: anyPunt("under") }); }
    })(),

    // ---- yard-2: AS2, AS3, AS12, AS13 ----
    (async () => {
      const { ag, N, mk, call, shoves, anyPunt, posOf, settle, shaped, fitted } = y2;
      // AS2
      { const rec = R.AS2;
        const m0 = await call("move", { to: [0, 0] }); rec.ok(!m0.isError, "(AS2 setup) the agent stands south of the tall crate", T(m0));
        const p0 = posOf("tall");
        const w = await call("move", { to: [0, 5] }); await settle("tall");
        await tryUntil("the tall crate's shove is logged and folded", () => shoves("tall").length >= 1 && posOf("tall")?.[2] > p0[2] + 0.1, { ms: 3000, step: 50 });
        const s = shoves("tall"), p = posOf("tall");
        rec.ok(s.length >= 1 && s.length <= 5, "AS2 a tall crate (solid to the authority) is walked up to and shoved, a bounded number of times", { n: s.length, text: T(w) });
        rec.ok(Array.isArray(p) && Array.isArray(p0) && p[2] > p0[2] + 0.1, "AS2 …and it moved along the walk", { p0, p });
        rec.ok(ag.pos.z > 1.0, "AS2 …and the body got up against it (not stopped a whole stretch short)", ag.pos); }
      // AS3
      { const rec = R.AS3;
        const m0 = await call("move", { to: [2.5, 1.36] }); rec.ok(!m0.isError, "(AS3 setup) the agent stands west of the third crate's face line", T(m0));
        const n0 = anyPunt("still").length;
        const w = await call("move", { to: [4, 1.36] }); await pause("standing beside it: no punt in this window", 2500);
        rec.ok(!w.isError && anyPunt("still").length === n0, "AS3 walking along its face, then standing beside it 2.5 s: no punt", { punts: anyPunt("still"), text: T(w) }); }
      // AS12 (review r6 L1) — a thing on a table: move {to: it} is accepted and ends beside the table, on the floor
      { const rec = R.AS12;
        const m0 = await call("move", { to: [0, -2] }); rec.ok(!m0.isError, "(AS12 setup) the agent stands at (0, -2)", T(m0));
        const tb = await mk("table", { model: "test/table.glb", components: { transform: { pos: [-4, 0, -2], q: [0, 0, 0, 1], scale: [1, 1, 1] }, physics: { kind: "static" } } });
        const cp = await mk("cup", { model: "test/cup.glb", components: { transform: { pos: [-4, 0.8, -2], q: [0, 0, 0, 1], scale: [1, 1, 1] }, physics: { kind: "static" } } });
        await shaped(["table", "cup"]); await fitted(["table", "cup"]);
        rec.ok(tb.ok && cp.ok && ["table", "cup"].every((id) => Array.isArray(ag.replica?.st?.entities?.[N(id)]?.c?.physics?.shape)), "(AS12 setup) a 2×2 m table, 0.8 m tall, and a cup on it (shapes measured)", { tb, cp });
        const t = T(await call("move", { to: "cup" }));
        rec.ok(/^arrived at \[cup\]/.test(t), "AS12 move {to: a cup on a table} is accepted and arrives", t);
        rec.ok(Math.abs(ag.pos.y) < 0.05 && ag.pos.x > -3 && ag.pos.x < -2 && Math.abs(ag.pos.z + 2) < 1.1, "AS12 …beside the table, on the floor", ag.pos); }
      // AS13 (review r6 L2) — a child thing with no physics shape, on an offset parent: aimed at where it IS (its world position),
      // and a label two things share is refused naming both (R 10-17), never resolved to the nearest
      { const rec = R.AS13;
        const me = { x: ag.pos.x, z: ag.pos.z }, L = [me.x + 1.5, 1.2, me.z + 1.5], P = [16, 0, 16], W_ = [P[0] + L[0], P[2] + L[2]];
        const pl = await mk("plinth", { model: "test/post.glb", components: { transform: { pos: P, q: [0, 0, 0, 1], scale: [1, 1, 1] }, physics: { kind: "static" } } });
        const lp = await mk("lamp", { components: { transform: { pos: L, q: [0, 0, 0, 1], scale: [1, 1, 1] }, parent: { to: N("plinth") }, label: "beacon" } });
        const mr = await mk("marker", { model: "test/post.glb", components: { transform: { pos: [me.x + 5, 0, me.z], q: [0, 0, 0, 1], scale: [1, 1, 1] }, label: "beacon" } });
        await tryUntil("plinth, lamp and marker are known", () => ["plinth", "lamp", "marker"].every((id) => ag.entities.get(N(id))), { ms: 4000, step: 50 });
        rec.ok(pl.ok && lp.ok && mr.ok && !ag.replica?.st?.entities?.[N("lamp")]?.c?.physics, "(AS13 setup) a lamp (no model, so no physics) on a plinth at (16, 16), parent-relative ~2 m from the body: it stands ~25 m off", { pl: pl.ok, lp, mk: mr.ok, L, W: W_, c: ag.replica?.st?.entities?.[N("lamp")]?.c });
        const d = ag.destination(ag.handle(N("lamp")));   // by its handle: its label is "beacon", which the marker wears too
        rec.ok(!("refusal" in d) && Math.hypot(d.x - W_[0], d.z - W_[1]) < 1.0, "AS13 move {to: the lamp} aims at its world position, not its offset from the plinth", { d, W: W_, me });
        // R 10-17 (binding): a label two things share is refused with both candidates, never resolved to the nearest
        const b = ag.destination("beacon");
        rec.ok("refusal" in b && /"beacon" is the label of 2 things/.test(b.refusal) && b.refusal.includes(`[${ag.handle(N("lamp"))}]`) && b.refusal.includes(`[${ag.handle(N("marker"))}]`), "AS13 …and of two things labelled \"beacon\", move {to: \"beacon\"} is refused with both (label, what, where, handle)", b); }
    })(),

    // ---- yard-3: AS5, AS6, AS8 ----
    (async () => {
      const { ag, ann, N, mk, crate, call, shoves, anyPunt, posOf, shaped, fitted, whileWalking } = y3;
      // AS5
      { const rec = R.AS5;
        const r = await mk("fixed", { model: "test/tallcrate.glb", components: { transform: { pos: [0, 0, 2], q: [0, 0, 0, 1], scale: [1, 1, 1] }, physics: { kind: "static" } } });
        rec.ok(r.ok, "(AS5 setup) a static tall crate", r);
        await shaped(["fixed"]); await fitted(["fixed"]);
        const m0 = await call("move", { to: [0, 0] }); rec.ok(!m0.isError, "(AS5 setup) the agent stands south of the static crate", T(m0));
        const p0 = posOf("fixed"); let off = 0, walking = true;
        const w = call("move", { to: [0, 5] }).finally(() => { walking = false; });
        await whileWalking(() => walking, () => { off = Math.max(off, Math.abs(ag.pos.x)); });
        const t = T(await w), p = posOf("fixed");
        rec.ok(anyPunt("fixed").length === 0, "AS5 a static crate of the same size in the path: no punt", anyPunt("fixed"));
        rec.ok(JSON.stringify(p) === JSON.stringify(p0), "AS5 …it stays put", { p0, p });
        rec.ok(/^arrived/.test(t), "AS5 …the walk arrives", t);
        rec.ok(off > 0.3, "AS5 …routed round it: the body left the straight line", { off });
        // the helper's control: a punt the authority refuses (a static thing) is still one anyPunt sees
        const n0 = anyPunt("fixed").length, rp = await ag.request("punt", { id: N("fixed"), v: [0, 0, 1], contact: true });
        // (#376 review 20) refused for what it is (not dynamic), not any failure (a timeout, a dropped socket)
        rec.ok(!rp?.ok && rp?.refused?.code === "not-dynamic" && anyPunt("fixed").length > n0, "(AS5 control) a refused punt (not-dynamic) at it is seen by anyPunt, which AS3-AS5's \"no punt\" reads", { refused: rp?.refused, punts: anyPunt("fixed") }); }
      // AS6
      { const rec = R.AS6;
        const r = await crate("heavy", "test/tallcrate.glb", [4, 0, 2], {}, 2000); rec.ok(r.ok, "(AS6 setup) a 2000 kg dynamic tall crate", r);
        await shaped(["heavy"]); await fitted(["heavy"]);
        const m0 = await call("move", { to: [4, 0] }); rec.ok(!m0.isError, "(AS6 setup) the agent stands south of the heavy crate", T(m0));
        let off = 0, walking = true;
        const w = call("move", { to: [4, 5] }).finally(() => { walking = false; });
        await whileWalking(() => walking, () => { off = Math.max(off, Math.abs(ag.pos.x - 4)); });
        const t = T(await w);
        rec.ok(/^arrived/.test(t), "AS6 a 2000 kg dynamic crate in the path: the walk arrives", t);
        rec.ok(shoves("heavy").length === 0, "AS6 …with no shove", shoves("heavy").map((e) => e.body));
        rec.ok(off > 0.3, "AS6 …routed round it: the body left the straight line", { off }); }
      // AS17
      { const rec = R.AS17;
        const r = await crate("lamp", "test/lamp.glb", [8.5, 0, 3], {}, 2000); rec.ok(r.ok, "(AS17 setup) a 2000 kg loose lamp", r);
        await shaped(["lamp"]); await fitted(["lamp"]);
        const m0 = await call("move", { to: [8, 0] }); rec.ok(!m0.isError, "(AS17 setup) the agent stands south of the lamp", T(m0));
        let past = 0, walking = true;
        const w = call("move", { to: [8, 3] }).finally(() => { walking = false; });
        await whileWalking(() => walking, () => { if (ag.trackAt) past = Math.max(past, ag.pos.z - Math.max(ag.trackAt[2], ag.walkGate?.permit?.[2] ?? -Infinity)); });
        const t = T(await w), apart = Math.hypot(ag.pos.x - ag.trackAt[0], ag.pos.z - ag.trackAt[2]);
        rec.ok(past < 0.05 && apart < 0.05 && !/^arrived/.test(t), "AS17 walking in beside the post: the feet stay where the world has the body, and the walk doesn't say it arrived", { past, apart, t }); }
      // AS8
      { const rec = R.AS8;
        // AS17 leaves the body where this crate goes: it steps clear first. A crate made on top of it pushes it out sideways, and the walk
        // to [8, 0] may then find the crate unmoveable before anything is locked
        const m0 = await call("move", { to: [8, 0] }); rec.ok(!m0.isError, "(AS8 setup) the agent stands south of where the crate goes", T(m0));
        const r = await crate("late2", "test/tallcrate.glb", [8, 0, 2], {}, 30); rec.ok(r.ok, "(AS8 setup) a light tall crate", r);
        await shaped(["late2"]); await fitted(["late2"]);
        // planned through the crate, and its first step isn't asked for until the agent has seen the lock: the order is held, not raced
        const send = ag.request; let release; const seen = new Promise((go) => { release = go; });
        ag.request = async (verb, args, ...rest) => { if (verb === "move") await seen; return send(verb, args, ...rest); };
        const wA = call("move", { to: [8, 5] });
        await tryUntil("the walk has a target", () => ag.target, { ms: 1000, step: 10 });
        const through = !!ag.target && !!ag.walkPlan?.passable.has(N("late2"));
        const lk = await ann.req("set", { id: "late2", component: "lock", value: true });
        await tryUntil("the agent sees the lock", () => ag.replica?.st?.entities?.[N("late2")]?.c?.lock, { ms: 4000, step: 10 });
        ag.request = send; release();
        const replanned = () => !!ag.walkDone && !!ag.walkPlan?.replanned && /late2 was in the way/.test(ag.lastWalkNote ?? "");
        await tryUntil("the re-planned walk is under way", replanned, { ms: 4000, step: 10 });
        rec.ok(through && lk.ok && replanned(), "(AS8 setup) locked mid-walk: the re-planned walk is under way", { through, lk, note: ag.lastWalkNote, walking: !!ag.walkDone, at: ag.pos });
        const wB = call("move", { to: [14, 0] });
        await tryUntil("the new move is the walk under way", () => ag.walkPlan?.x === 14 && ag.walkPlan?.z === 0, { ms: 2000, step: 5 });
        const state = { lastWalkRefusal: ag.lastWalkRefusal, walkStopReason: ag.walkStopReason };
        rec.ok(!state.lastWalkRefusal && !state.walkStopReason, "AS8 a move superseding the re-planned walk carries none of its answer", state);
        const tA = T(await wA);
        await call("stop", {});
        const tB = T(await wB);
        rec.ok(!/late2/.test(tB), "AS8 …and stopped, it does not report the first walk's crate", tB);
        rec.ok(!/solid|late2 is in the way/.test(tA), "AS8 …nor does the superseded walk claim the authority refused it", tA);
        // G6-092: and what each did say: neither arrived; each says what ended it (a newer walk, then stop)
        rec.ok(/^a newer walk took over/.test(tA) && /^you called stop, so the walk ended/.test(tB), "AS8 …the first says a newer walk took over, the second says that stop ended it", { tA, tB }); }
    })(),

    // ---- yard-4: AS7, AS9, AS10 ----
    (async () => {
      const { ag, ann, N, crate, call, shoves, posOf, shaped, fitted, goesRound, whileWalking } = y4;
      // AS7
      { const rec = R.AS7;
        const r = await crate("late", "test/tallcrate.glb", [0, 0, 2], {}, 30); rec.ok(r.ok, "(AS7 setup) a light tall crate", r);
        await shaped(["late"]); await fitted(["late"]);
        const m0 = await call("move", { to: [0, 0] }); rec.ok(!m0.isError, "(AS7 setup) the agent stands south of it", T(m0));
        // the step up to the crate, asked for once the first is refused, is held until the agent has seen the lock: the order is held, not raced
        const send = ag.request; let release; const seen = new Promise((go) => { release = go; });
        ag.request = async (verb, args, ...rest) => { if (verb === "move" && ag.walkGate?.blocker) await seen; return send(verb, args, ...rest); };
        let off = 0, walking = true;
        const w = call("move", { to: [0, 5] }).finally(() => { walking = false; });
        const planned = !!ag.target && Math.abs(ag.target.x) < 1e-6;   // planned straight through it (it was passable)
        const refused = await tryUntil("the step into it is refused", () => ag.walkGate?.blocker, { ms: 4000, step: 5 });
        const lk = await ann.req("set", { id: "late", component: "lock", value: true });
        await tryUntil("the agent sees the lock", () => ag.replica?.st?.entities?.[N("late")]?.c?.lock, { ms: 4000, step: 10 });
        ag.request = send; release();
        rec.ok(planned && refused && lk.ok, "(AS7 setup) the walk planned straight through it, its step into it was refused, then it was locked", { planned, target: ag.target, lk });
        const round = goesRound();
        await whileWalking(() => walking, () => { off = Math.max(off, Math.abs(ag.pos.x)); });
        const t = T(await w);
        const went = await round;
        rec.ok(went && /^arrived/.test(t), "AS7 a crate locked just after its step was refused: the walk re-plans round it without waiting, and arrives", { went, t });
        rec.ok(/late was in the way: you walked round it/.test(t), "AS7 …and says why it went round, without speaking of a shove", t);
        rec.ok(off > 0.3, "AS7 …the body left the straight line", { off }); }
      // AS9 (same world & agent as AS7: unlocks AS7's `late` crate in place)
      { const rec = R.AS9;
        const m0 = await call("move", { to: [0, 0] }); rec.ok(!m0.isError, "(AS9 setup) the agent stands south of AS7's crate, still locked", T(m0));
        const ul = await ann.req("delete", { id: "late", component: "lock" });
        await tryUntil("the unlock is folded", () => !ag.replica?.st?.entities?.[N("late")]?.c?.lock, { ms: 4000, step: 50 });
        rec.ok(ul.ok && !ag.replica?.st?.entities?.[N("late")]?.c?.lock, "(AS9 setup) unlocked where it stands", ul);
        const w = call("move", { to: [0, 5] });
        await tryUntil("the walk has a target", () => ag.target, { ms: 1000, step: 10 });
        const planned = !!ag.target && Math.abs(ag.target.x) < 1e-6;
        rec.ok(planned, "AS9 a crate once found solid, then unlocked where it stood, is planned through again (the walk's target straight through it)", { target: ag.target });
        await call("stop", {}); await w; }
      // AS10
      { const rec = R.AS10;
        const r = await crate("jam", "test/longcrate.glb", [4, 0, 2], {}, 30); rec.ok(r.ok, "(AS10 setup) a light long crate", r);
        for (const [id, x] of [["postw", 3], ["poste", 5]] as any) {
          const p = await ann.req("create", { id, model: "test/post.glb", components: { transform: { pos: [x, 0, 2.45], q: [0, 0, 0, 1], scale: [1, 1, 1] }, physics: { kind: "static" }, lock: true } });
          rec.ok(p.ok, `(AS10 setup) a locked post behind it (${id})`, p); }
        await shaped(["jam", "postw", "poste"]); await fitted(["jam", "postw", "poste"]);
        const m0 = await call("move", { to: [4, -1] }); rec.ok(!m0.isError, "(AS10 setup) the agent stands south of it", T(m0));
        let off = 0, walking = true;
        const w = call("move", { to: [4, 5] }).finally(() => { walking = false; });
        await tryUntil("the walk has a target", () => ag.target, { ms: 1000, step: 10 });
        const planned = !!ag.target && Math.abs(ag.target.x - 4) < 1e-6;
        await whileWalking(() => walking, () => { off = Math.max(off, Math.abs(ag.pos.x - 4)); });
        const t = T(await w);
        rec.log("   AS10:", t, JSON.stringify(posOf("jam")), shoves("jam").length);
        rec.ok(planned, "(AS10 setup) the walk planned straight through it (30 kg: its shove would move it)", { target: ag.target });
        rec.ok(/^arrived/.test(t) && /jam wouldn't move for your shove/.test(t), "AS10 a light crate backed against locked posts: the walk presses it, it doesn't budge, the walk re-plans round it and arrives", t);
        rec.ok(off > 1.2, "AS10 …round its end (the body left the straight line by more than half its length)", { off }); }
    })(),
  ]);

  // Replay all parallel results in exact original AS1..AS16 order, interleaved with pure AS11 and AS14
  for (const k of ["AS1", "AS2", "AS3", "AS4", "AS5", "AS6", "AS7", "AS8", "AS9", "AS10", "AS16", "AS15", "AS17", "AS18"]) R[k].replay();

  // AS11 (pure: a body that never joins) — a stall blames only a thing the stride presses INTO
  { const stallAgainst = (at) => {
      const b = new WorldAgent({ url: "ws://127.0.0.1:1/ws", name: "Bea", world: "w", avatar: "" });
      b.replica = { st: { entities: { "@world": { c: {} }, box: { c: { transform: { pos: at, q: [0, 0, 0, 1], scale: [1, 1, 1] }, physics: { kind: "dynamic", shape: [[-0.3, 0, -0.3], [0.3, 1.2, 0.3]] } } } } } };
      b.pos = { x: 0, y: 0, z: 0 }; b.target = { x: 0, z: 5, run: false, tolerance: 0.01 }; b.legs = [];
      b.walkPlan = { x: 0, z: 5, run: false, timeoutMs: 1000, tolerance: 0.01, y: undefined, near: {}, passable: new Set(["box"]), replanned: false };
      b.walkDone = () => {}; b.stallTicks = 1e6;
      try { b.noteWalkProgress(5, 1); } catch { /* the re-plan has no world to plan in: what it marked is what's read */ }
      const r = { blamed: b.misjudged.has("box"), stall: b.walkStall };
      try { b.close(); } catch {}
      return r; };
    const ahead = stallAgainst([0, 0, 0.5]), beside = stallAgainst([0.5, 0, 0]);
    ok(ahead.blamed, "(AS11 setup) a stall pressed into a passable crate ahead blames it (re-plans round it)", ahead);
    ok(!beside.blamed && /^blocked at/.test(beside.stall ?? ""), "AS11 a stall that only grazes a passable crate beside the stride doesn't blame it: the walk stops, saying so", beside); }

  R.AS12.replay();
  R.AS13.replay();

  // AS14 (pure; review r6 L3) — a misjudged crate rescaled in place (its mass goes with its size) is judged afresh
  { const b = new WorldAgent({ url: "ws://127.0.0.1:1/ws", name: "Bea", world: "w", avatar: "" });
    const box = { c: { transform: { pos: [0, 0, 2], q: [0, 0, 0, 1], scale: [1, 1, 1] }, physics: { kind: "dynamic", density: 40, shape: [[-0.3, 0, -0.3], [0.3, 1.2, 0.3]] } } };
    b.replica = { st: { entities: { "@world": { c: {} }, box } }, sim: { sim: {}, foreign: false } };
    b.misjudged.set("box", { at: [0, 2], sig: b.shoveState("box") });
    const before = b.mayWalkInto("box", false);
    box.c = { ...box.c, transform: { ...box.c.transform, scale: [0.5, 0.5, 0.5] } };
    const after = b.mayWalkInto("box", false);
    try { b.close(); } catch {}
    ok(before === false, "(AS14 setup) a crate found solid stays solid while nothing about it changes", { before });
    ok(after === true, "AS14 the same crate rescaled in place (its centre unmoved) is judged afresh: walked into again", { after }); }
  for (const r of outcomes) if (r.status === "rejected") ok(false, "parallel yard threw", String(r.reason?.stack ?? r.reason).slice(0, 600));
} catch (e) { ok(false, "threw", String(e?.stack ?? e).slice(0, 600)); }
done(S.fail ? 1 : 0);
