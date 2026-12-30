// gate: timeout=200
// test/protocol/server-check.ts — the server: real sequencer processes, real WebSockets, scratch ports and a
// scratch WORLDS_DIR (never the repo's worlds, never ports 8968/8970). usage: bun test/protocol/server-check.ts
//   S1  found a world (tools/world.ts), join it: the snapshot says {dialect, v}, the founder is its owner
//   SB  a ban through the authority refuses the join too
//   S2  writes are requests: create (a measured GLB), place ON it (the engine catalogue), every client sees it
//   S3  refusals reach the asker: a locked edit, an old-style verb (writes nothing), a basic-role participant's create, a spectator's write
//   S4  undo through the authority; the log on disk is strictly readable, and every client's own fold = the log
//   SY  a bare yaw through the door (create at, a copy's at, set transform): a number turns the thing; null is a shape
//       refusal that writes no change (#324)
//   S5  an agent's building tools (mcpl/tools.ts HANDLERS) wait for the authority: accepted, and refused with the reason
//   CM  moderation people can see, whois, refusals in the flight recorder, the agent's history, look and say
//   DR  a live drag is relayed with who is dragging        RN  the rename cooldown; a rename reconnect is a takeover
//   S6  the importer translates an old world once into a new world: the old log's bytes are untouched, the copy is
//       visitable, and the old directory itself is not served
//   S8  clients fold the log: the cut, then `log` messages of entries only (never v1 `args`); a client that doesn't fold it is refused (3c)
//   SP  physics: holds to everyone, a joiner's cut carries holds and the sim, leaving while holding drops it
//   MR  a burst of requests is always answered (run, or refused 'rate')
//   CB  the captioner bot through the authority's caption tool (the screen's captioners; the server-stamped generation)
//   S7  joining never founds a world (H3)
//   SH  chat history across a restart: the owner pages back through all of it, anyone else only since they arrived
//   SK  a server killed while someone holds a thing: the next load settles it
// @ts-nocheck
import fs from "node:fs";
import path from "node:path";
import { ENGINE, scratch } from "../gate/common.ts";
import { tryUntil, pause, WAIT_SCALE } from "../gate/wait.ts";
import { readLog, fold, digest } from "../../shared/protocol/fold.js";
import { makeReplica, stateFromWire } from "../../shared/protocol/replica.js";
import { wireStateFor, inspects } from "../../shared/protocol/perceive.js";
/** A log's fold as a connection is sent it, by the rights the server last told it: the fold itself to one who inspects,
 *  the perceived fold to one who doesn't (PROTOCOL §7, Perception and inspection). Either way it holds no drift. */
const asHeld = (c: any, st: any) => { const r = c.of("your-rights").at(-1)?.rights ?? c.snapshot?.yourRights;
  const all = inspects({ can: Object.fromEntries((r?.permissions ?? []).map((k: string) => [k, true])) });
  return all ? digest(st) : digest(stateFromWire(wireStateFor(st))); };
import { viewState } from "../../shared/protocol/view.js";
import { enc } from "../../shared/protocol/names.js";
import { worldPose } from "../../shared/hierarchy.js";
import { idAliases } from "../harness/id-alias.ts";
import { scratchState, startServer as startServerIn } from "../harness/harness.ts";
import { shellWord } from "../../server/old-worlds.ts";
import { suite } from "../gate/suite.ts";
import { helloOf } from "../../shared/protocol/hello.js";
const IDS = idAliases();


const root = scratch("server");
const S = suite("server-check", { quiet: true, cap: 500 }), { done } = S;
// progress, one line per row and per tool child: a timed-out run's tail (run.ts) then says where it stopped
const T0 = performance.now(), at = (s: string) => console.log(`[server-check] ${((performance.now() - T0) / 1000).toFixed(1)} s ${s.slice(0, 100)}`);
const ok = (cond: any, what: string, detail?: any) => { const p = S.pass; S.ok(cond, what, detail); if (S.pass > p) at(`ok ${what}`); };
/** Close a client and wait until its socket has closed (the server has had the close). */
const bye = async (...cs: any[]) => { for (const c of cs) c.close(); await tryUntil("the sockets are closed", () => cs.every((c) => c.ws.readyState === 3), { ms: 3000, step: 20 }); };

// ---- a measured model: a 1.2 × 0.75 × 0.8 m box, origin at its base centre, written as a real GLB ----
async function writeBoxGlb(file: string, [sx, sy, sz]: number[]) {
  const { Document, NodeIO } = await import("@gltf-transform/core");
  const doc = new Document(); const buf = doc.createBuffer();
  const x = sx / 2, z = sz / 2;
  const P = [[-x, 0, -z], [x, 0, -z], [x, sy, -z], [-x, sy, -z], [-x, 0, z], [x, 0, z], [x, sy, z], [-x, sy, z]];
  const F = [[0, 2, 1], [0, 3, 2], [4, 5, 6], [4, 6, 7], [0, 1, 5], [0, 5, 4], [3, 7, 6], [3, 6, 2], [0, 4, 7], [0, 7, 3], [1, 2, 6], [1, 6, 5]];
  const pos = doc.createAccessor().setType("VEC3").setArray(new Float32Array(P.flat())).setBuffer(buf);
  const idx = doc.createAccessor().setType("SCALAR").setArray(new Uint16Array(F.flat())).setBuffer(buf);
  const mesh = doc.createMesh().addPrimitive(doc.createPrimitive().setAttribute("POSITION", pos).setIndices(idx));
  doc.createScene().addChild(doc.createNode("box").setMesh(mesh));
  fs.mkdirSync(path.dirname(file), { recursive: true });
  await new NodeIO().write(file, doc);
}

// ---- servers ----
const procs: any[] = [];
// (#376 review 14) a throw before S* skips it: the servers' logs are still read at exit, so their failures are said
let sReached = false;
process.on("exit", () => { for (const p of procs) try { p.kill(); } catch {}
  if (!sReached) { const f = serverFailures(); console.log(`S* not reached (the suite stopped early); the ${started.length} servers' logs at exit: ${f.length ? f.slice(0, 5).join(" | ") : "no server-side failure"}`); } });
// S6's operator (an enrolled agent): an old-format world is said only to the operator and its owner (F23, Mica 11-05)
const OPTOK = path.join(root, "op-tokens.json"); fs.writeFileSync(OPTOK, JSON.stringify({ "tok-opal": { id: "Opal" } }));
async function startServer(tree: string, worlds: string, opt: string, tag: string) {
  const s = await startServerIn({ ...process.env, WORLDS_DIR: worlds, OPT_DIR: opt, SKIP_OPT_SWEEP: "1", TRUST_NAMES: "1", RENAME_COOLDOWN_DAYS: "0.001",
    BUN_RUNTIME_TRANSPILER_CACHE_PATH: "0", JOIN_TOKEN: "", SERVER_OPERATORS: "agent:token:opal", AGENT_TOKENS_PATH: OPTOK, EIDO_FLIGHT_REHEARSAL: "" },
    root, { from: 8990, probe: "/worlds", ms: 115_000, cwd: tree, tag });
  const p: any = s.proc;
  { const k = p.kill.bind(p); p.kill = (...a: any[]) => { p.signalled = true; return k(...a); }; }   // S*: a second SIGTERM cuts a shutdown short
  procs.push(p); started.push({ tag, log: s.logPath });
  if (!s.dead) return { port: s.port, proc: p, log: s.logPath };
  const tail = (f: string) => (fs.existsSync(f) ? fs.readFileSync(f, "utf8").slice(-600) : "");
  throw new Error(`${tag} server didn't come up (exit ${p.exitCode}): ${tail(s.errPath)}${tail(s.logPath)}`);
}

// G4-130: every server this suite starts; S* reads all their logs at the end (server.ts and request-wire.ts say "failed server-side")
const started: { tag: string; log: string }[] = [];
const serverFailures = () => started.flatMap(({ tag, log }) => [log, log + ".err"].filter((f) => fs.existsSync(f))
  .flatMap((f) => fs.readFileSync(f, "utf8").split("\n").filter((l) => /failed server-side/.test(l)).map((l) => `${tag}: ${l.slice(0, 200)}`)));

// ---- a client: joins, keeps every message, sends requests ----
async function client(port: number, world: string, id: string, extra: any = {}) {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`);
  const msgs: any[] = []; const waiters = new Map(); let n = 0;
  ws.onmessage = (ev) => { const m = JSON.parse(String(ev.data)); msgs.push(m); if (m.type === "reply") { const f = waiters.get(m.id); if (f) { waiters.delete(m.id); f(m.reply); } } };
  await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
  ws.send(JSON.stringify({ type: "join", hello: helloOf(), world, id, avatar: "", ...extra }));
  await tryUntil(`${id}'s join is answered`, () => msgs.some((m) => m.type === "snapshot" || m.type === "error"), { ms: 3000, step: 50 });
  const c = {
    id, ws, msgs, snapshot: msgs.find((m) => m.type === "snapshot"),
    // R 10-17: the suite's names for things ride as placeholders and minted ids (test/harness/id-alias.ts)
    req: (verb: string, args: any = {}) => new Promise<any>((res) => { const rid = `${id}-${++n}`; waiters.set(rid, (r: any) => res(IDS.back(r))); ws.send(JSON.stringify({ type: "request", id: rid, verb, args: IDS.out(verb, args) })); setTimeout(() => { if (waiters.delete(rid)) res({ ok: false, refused: { code: "timeout" } }); }, 6000); }),
    send: (m: any) => ws.send(JSON.stringify(m)),
    of: (type: string) => msgs.filter((m) => m.type === type),
    close: () => ws.close(),
  };
  return c;
}
/** What this client holds now: its own fold (shared/protocol/replica.js) of its snapshot's cut and every log it was
 *  sent, restarting at each snapshot. */
function heldBy(c: any) {
  let k = null;
  for (const m of c.msgs) {
    if (m.type === "snapshot" && m.state) { k = makeReplica(); k.adopt(JSON.parse(JSON.stringify(m))); }
    else if (m.type === "view" && k) k.adopt(JSON.parse(JSON.stringify(m)));   // a fresh cut, as a client adopts it (client/lib/net.js onView)
    else if (m.type === "log" && k) k.ingest(JSON.parse(JSON.stringify(m.entries)), m.from, undefined, m.after);
  }
  return k;
}
const REPLICA = { replica: true };   // every client in a world folds the log

// ================= the protocol =================
const W4 = path.join(root, "w4"), OPT = path.join(root, "opt");
fs.mkdirSync(W4, { recursive: true });
await writeBoxGlb(path.join(OPT, "test/table.glb"), [1.2, 0.75, 0.8]);
await writeBoxGlb(path.join(OPT, "test/cup.glb"), [0.1, 0.12, 0.1]);
const tool = (args: string[], worlds = W4) => { at(`tool ${args.join(" ")}: started`); const t0 = performance.now(), r = Bun.spawnSync(["bun", "tools/world.ts", ...args], { cwd: ENGINE, env: { ...process.env, TRUST_NAMES: "1", WORLDS_DIR: worlds, ...scratchState(OPT), BUN_RUNTIME_TRANSPILER_CACHE_PATH: "0" } });
  at(`tool ${args[0]}: exit ${r.exitCode ?? r.signalCode} in ${Math.round(performance.now() - t0)} ms`); return { code: r.exitCode, out: r.stdout.toString() + r.stderr.toString() }; };

const f = tool(["found", "garden", "--owner", "Ann", "--title", "a test garden"]);
ok(f.code === 0 && /founded world "garden"/.test(f.out), "S1 tools/world.ts found makes a world", f.out);
ok(tool(["found", "garden", "--owner", "Ann"]).code !== 0, "S1 founding over an existing world is refused");
const srv = await startServer(ENGINE, W4, OPT, "main");
{ const ws0 = await (await fetch(`http://127.0.0.1:${srv.port}/worlds`)).json();
  ok(ws0.worlds?.some((w) => w.name === "garden" && w.loaded === false), "S1 /worlds lists the world on disk before anyone loads it (travel discovery)", ws0); }
const ann = await client(srv.port, "garden", "Ann", REPLICA);
ok(ann.snapshot?.dialect === "eidoverse-log" && ann.snapshot?.v === 4, "S1 the snapshot says which log this is and which protocol reads it: {dialect, v}", { dialect: ann.snapshot?.dialect, v: ann.snapshot?.v, errors: ann.of("error") });
ok(ann.snapshot?.yourRights?.role === "owner", "S1 the founder is the owner (the tool's account local:ann is the name Ann joins as on a TRUST_NAMES server)", ann.snapshot?.yourRights);
const ANN = ann.snapshot?.actor;
ok(/^u-[a-z2-7]{20}$/.test(ANN ?? ""), "S1 a joiner is told its identity: an opaque directory id, not its name (round-2 R1)", ann.snapshot?.actor);
ok(!fs.existsSync(path.join(W4, "garden", "log.jsonl")), "S1 no v1 log appears beside the new one (no genesis, no land-rush grant)");
const bob = await client(srv.port, "garden", "Bob", REPLICA), vic = await client(srv.port, "garden", "Vic", REPLICA);
// an owner grants a PERSON: the id their arrival carries (presence knows people; roles know ids), never a typed name
const idSeen = (name: string) => ann.msgs.find((m: any) => m.type === "arrive" && m.id === name)?.actorId;
await tryUntil("Ann sees Bob and Vic arrive", () => idSeen("Bob") && idSeen("Vic"), { ms: 2000 });
const BOB = idSeen("Bob"), VIC = idSeen("Vic");
ok(BOB && BOB === bob.snapshot?.actor && VIC === vic.snapshot?.actor, "S1 an arrival carries the person's identity, the same one they're told", [BOB, VIC]);
for (const [who, id, role] of [["Bob", BOB, "builder"], ["Vic", VIC, "basic"]]) ok((await ann.req("set", { id: "@world", component: `roles:${id}`, value: { role } })).ok, `S1 Ann makes ${who} a ${role}`);
// SB: a ban (the moderator log, by id) refuses the JOIN too, not only later requests: a banned person can't walk in,
// be seen and look around
{ const mal = await client(srv.port, "garden", "Mal", REPLICA);
  const MAL = mal.snapshot?.actor; await bye(mal);
  ok((await ann.req("ban", { who: MAL, reason: "test" })).ok, "SB1 Ann bans Mal through the authority");
  const again = await client(srv.port, "garden", "Mal", REPLICA);
  ok(!again.snapshot && again.of("error").some((m) => /banned/.test(m.error)), "SB2 a door-banned person can't join (no snapshot, told why)", again.msgs.map((m) => m.type));
  again.close(); }
const spec = await client(srv.port, "garden", "Watcher", { spectate: true, ...REPLICA });
await tryUntil("Bob and Vic are told their roles", () => bob.of("your-rights").at(-1)?.rights?.role === "builder" && vic.of("your-rights").at(-1)?.rights?.role === "basic", { ms: 2000 });
ok(bob.of("your-rights").at(-1)?.rights?.role === "builder" && vic.of("your-rights").at(-1)?.rights?.role === "basic", "S1 roles set through the authority reach each client's rights", [bob.of("your-rights").at(-1), vic.of("your-rights").at(-1)]);

const t1 = await ann.req("create", { id: "tbl", model: "test/table.glb", place: { at: [0, 3] } });
ok(t1.ok, "S2 create a measured model", t1);
const c1 = await bob.req("create", { id: "cup", model: "test/cup.glb", place: { on: "tbl" } });
const placed = c1.notes?.find((n) => n.placed)?.placed;
ok(c1.ok && Math.abs(placed?.restsAt - 0.75) < 0.002 && placed?.on === IDS.of("tbl"), "S2 place ON it: the engine catalogue measured the GLB's top at 0.75 m", c1);
await tryUntil("the cup, parented to the table, is in Vic's own fold", () => heldBy(vic)?.view()?.entities?.[IDS.of("cup")]?.parent?.to === IDS.of("tbl"), { ms: 2000 });
ok(vic.of("log").length >= 2 && vic.of("log").every((m: any) => Array.isArray(m.entries) && m.entries.every((e: any) => typeof e.kind === "string" && typeof (e.verb ?? e.op) === "string" && !("args" in e))), "S2 another client is sent the raw entries (log), every one a typed entry (kind, verb, body; never a v1 {verb, args})", vic.of("log").map((m: any) => m.entries?.map((e: any) => e.kind)));
{ const cup = heldBy(vic)?.view()?.entities?.[IDS.of("cup")]; const loc = fold(readLog(fs.readFileSync(path.join(W4, "garden", "world.jsonl")))).entities[IDS.of("cup")].c.transform.pos;
  ok(cup?.parent?.to === IDS.of("tbl") && !("offset" in cup.parent) && Array.isArray(cup?.pos) && Math.abs(cup.pos[0] - loc[0]) < 1e-9 && Math.abs(cup.pos[2] - loc[2]) < 1e-9 && Math.abs(cup.pos[2]) < 0.5, "S2 in that client's own fold the cup hangs from the table at the authority's LOCAL transform (the table stands at z = 3; the cup's pos is near 0)", [cup?.parent, cup?.pos, loc]); }

ok((await bob.req("set", { id: "tbl", component: "lock", value: true })).ok, "S3 Bob locks the table (a builder's lock: recut B2, an owner's would be owners-only)");
const mv = await bob.req("set", { id: "cup", component: "transform", value: { pos: [0.2, 0.75, 0] } });
ok(mv.ok === false && mv.refused?.code === "locked" && /throughLock/.test(mv.refused.fix), "S3 Bob's move of the cup ON the locked table is refused, to Bob, with the reason and the way through", mv);
const headBefore = readLog(fs.readFileSync(path.join(W4, "garden", "world.jsonl"))).length;
bob.send({ type: "verb", verb: "remove", args: { id: "cup" } }); await pause("an old client's verb message has had its chance to change something (it must not)", 300);   // an old client's message: the server has no handler for it
{ const vr = await new Promise((res) => { const rid = "raw-1"; const on = (ev) => { const m = JSON.parse(String(ev.data)); if (m.type === "reply" && m.id === rid) { bob.ws.removeEventListener("message", on); res(m.reply); } }; bob.ws.addEventListener("message", on); bob.send({ type: "request", id: rid, tool: "remove", args: { id: "cup" } }); });
  ok(vr?.ok === false && readLog(fs.readFileSync(path.join(W4, "garden", "world.jsonl"))).length === headBefore && bob.ws.readyState === 1,
    "S3 an old-style request (a v1 verb message, or a request in the old {tool} spelling with no verb) writes nothing, and the connection stays up", vr); }
{ const { editOps } = await import("../../shared/edit-schema.js");
  const r = editOps({ pos: [0, 0.75, 0], q: [0, 0, 0, 1], scale: 1, model: "test/cup.glb" }, "cup", { "flags.guard": true });
  ok(!r.ops.length && /merged into `lock`/.test(r.errors.join(" ")), "S3 the old guard flag is refused by name by the shared planner every surface plans with: guard merged into lock (§7 Locks)", r); }
ok((await vic.req("create", { id: "vics", model: "test/cup.glb" })).refused?.code === "rights", "S3 a basic-role participant's create is refused (rights)");
ok((await spec.req("create", { id: "x" })).refused?.code === "spectator" && (await spec.req("look")).ok, "S3 a spectator may read, not write");
ok((await bob.req("set", { id: "cup", component: "label", value: "Bob's cup" })).refused?.code === "locked", "S3 a label is lock-guarded too (a lock covers everything, 10-11)");
ok((await bob.req("set", { id: "cup", component: "label", value: "Bob's cup", throughLock: true })).ok, "S3 …and Bob, who may lift it, labels through it");

const u = await bob.req("undo", { throughLock: true });   // the label sits on a locked table: undoing it is an edit too
ok(u.ok && u.after?.[IDS.of("cup")] && u.after[IDS.of("cup")].label === null, "S4 Bob undoes his own last act (the label goes)", u);
// F2 (decided 10-05): revert goes along rank, never upward. A basic-role participant (Vic) can't undo Bob's act; an owner may (here the
// table's lock still stops it, which is the lock doing its job, not rank)
const u2v = await vic.req("undo", { act: c1.act });
ok(u2v.ok === false && u2v.refused?.code === "rights", "S4 a basic-role participant can't undo someone else's act (rights: without inspect, before whose act it is is read)", u2v);
const u2 = await ann.req("undo", { act: c1.act });
ok(u2.refused?.code === "locked", "S4 …an owner may revert it (here only the lock decides)", u2);
const ins = await ann.req("inspect", { id: "cup" });
ok(ins.ok && ins.derived?.madeBy === BOB, "S4 inspect says who made it (a view over the log)", ins);
const diskFold = () => fold(readLog(fs.readFileSync(path.join(W4, "garden", "world.jsonl"))));
await tryUntil("every client's fold has caught up with the log on disk", () => [ann, bob, vic, spec].every((c) => digest(heldBy(c).st) === asHeld(c, diskFold())), { ms: 3000, step: 20 });
const L = readLog(fs.readFileSync(path.join(W4, "garden", "world.jsonl")));
const st = fold(L);
ok(st.status === "ok" && !st.diagnostics.some(([, k]) => String(k).startsWith("malformed")), "S4 the log on disk reads back strictly", st.diagnostics.slice(0, 3));
ok(L.every((e, i) => i === 0 || e.ts >= L[i - 1].ts) && L.filter((e) => e.kind === "request").length >= 6, "S4 ts never decreases; at least six acts are logged");
{ // G4-130: each act and its result pair up: a change's cause is an earlier act by the same actor, and every act causes at
  // least one change (a refused one appends nothing; a log entry's seq is its index)
  const causes = new Set(L.filter((e) => e.kind === "change").map((e) => e.cause));
  const orphan = L.map((e, i) => [e, i]).filter(([e, i]) => e.kind === "change" && !(L[e.cause]?.kind === "request" && L[e.cause].actor === e.actor && e.cause < i)).map(([e, i]) => ({ i, cause: e.cause }));
  const acts = L.map((e, i) => [e, i]).filter(([e]) => e.kind === "request");
  const silent = acts.filter(([e, i]) => !causes.has(i)).map(([e, i]) => `${i} ${e.verb}`);
  ok(causes.size > 0 && !orphan.length && !silent.length,
    "S4 each act pairs with its result: every change is caused by an earlier act of its actor, and every act causes at least one (a refused one appends nothing)", { orphan, silent }); }
ok(L.filter((e) => e.kind === "request").every((e) => [ANN, BOB].includes(e.actor) || (e.actor === "system" && e.verb === "repair-shapes")), "S4 acts are stamped with the connection's identity, never the payload's (Vic's attempts are all refused, and a refusal appends nothing; a system repair-shapes marker, where one is written, is the system's, review r8 M3)", [...new Set(L.map((e) => e.actor))]);
for (const c of [ann, bob, vic, spec]) ok(digest(heldBy(c).st) === asHeld(c, st), `S4 what ${c.id} holds (its own fold of what it was sent) = the log on disk as it may perceive it (digest)`);
ok([ann, bob, vic].every((c) => c.of("snapshot").length === 1), "S4 no resync was needed (one snapshot each)", [ann, bob, vic].map((c) => c.of("snapshot").length));
{ // the sky (which the v1 projection could only resync for) is just another entry in the stream now
  ok((await ann.req("set", { id: "@world", component: "sky", value: { hours: 18 } })).ok, "S4b Ann sets the sky (owner)");
  await tryUntil("every client's fold has the sky", () => [ann, bob, vic].every((c) => heldBy(c).view().sky?.hours === 18 && digest(heldBy(c).st) === asHeld(c, diskFold())), { ms: 3000, step: 20 });
  const t2 = fold(readLog(fs.readFileSync(path.join(W4, "garden", "world.jsonl"))));
  ok([ann, bob, vic].every((c) => c.of("snapshot").length === 1), "S4b no resync: no second snapshot to anyone", [ann, bob, vic].map((c) => c.of("snapshot").length));
  for (const c of [ann, bob, vic]) ok(digest(heldBy(c).st) === asHeld(c, t2) && heldBy(c).view().sky?.hours === 18, `S4b …and ${c.id} holds it (its fold = the log, sky included)`); }

// ---- SY: a bare yaw through the product door (#324, Mica): a number turns the thing; one that isn't (null) is a shape
//      refusal that writes no change. CA7 (authority-check.ts) is the pure unit row; this is the wire/authority/log seam ----
{ ok(tool(["found", "turns", "--owner", "Ann"]).code === 0, "SY (a fresh world for the yaw rows, founded by Ann)");
  const ya = await client(srv.port, "turns", "Ann", REPLICA);
  const WL = () => readLog(fs.readFileSync(path.join(W4, "turns", "world.jsonl")));
  const ents = () => fold(WL()).entities;
  const turned = (q: any, y: number) => Array.isArray(q) && [0, Math.sin(y / 2), 0, Math.cos(y / 2)].every((n, i) => Math.abs(q[i] - n) < 2e-3);
  const yawRefusal = (r: any) => r?.ok === false && r.refused?.code === "shape" && /\byaw\b/.test(r.refused?.reason ?? "");
  // after a refusal, the log gains nothing but the refused act itself (no change entry)
  const onlyRefused = (since: number) => WL().slice(since).every((e: any) => e.kind === "request" && e.body?.refused?.code === "shape");
  const mk = await ya.req("create", { id: "yawbox", model: "test/cup.glb", at: { pos: [-4, 0, -4], yaw: 0.5 } });
  ok(mk.ok && turned(ents()[IDS.of("yawbox")]?.c.transform?.q, 0.5), "SY1 create {at: {yaw: 0.5}} is accepted and the thing stands turned 0.5 rad", [mk.refused, ents()[IDS.of("yawbox")]?.c.transform]);
  const st = await ya.req("set", { id: "yawbox", component: "transform", value: { yaw: 1.2 } });
  ok(st.ok && turned(ents()[IDS.of("yawbox")]?.c.transform?.q, 1.2), "SY2 set transform {yaw: 1.2} is accepted and the thing turns to 1.2 rad", [st.refused, ents()[IDS.of("yawbox")]?.c.transform]);
  { const n0 = WL().length, ids0 = Object.keys(ents()).sort().join();
    const cn = await ya.req("create", { id: "yawnull", model: "test/cup.glb", at: { pos: [-5, 0, -5], yaw: null } }); await pause("a refused yaw has had its chance to land in the log (it must not)", 150);
    ok(yawRefusal(cn) && !IDS.map.has("yawnull"), "SY3 create {at: {yaw: null}} is refused as shape, the reason naming yaw (nothing minted)", cn);
    ok(onlyRefused(n0) && Object.keys(ents()).sort().join() === ids0, "SY3 …and the log gains no change entry: no thing exists that didn't before", WL().slice(n0)); }
  // a copy's at and a plain create's at share one shape check (authority/blueprints.js checkAtObject)
  const cp = await ya.req("create", { from: "yawbox", at: { pos: [-6, 0, -6], yaw: 0.3 } });
  const cpId = cp.notes?.find((n: any) => n.copied)?.as;
  ok(cp.ok && turned(ents()[cpId]?.c.transform?.q, 0.3), "SY4 create {from, at: {yaw: 0.3}} is accepted and the copy stands turned 0.3 rad", [cp.refused ?? cp.notes, ents()[cpId]?.c.transform]);
  { const n0 = WL().length, ids0 = Object.keys(ents()).sort().join();
    const cn = await ya.req("create", { from: "yawbox", at: { pos: [-7, 0, -7], yaw: null } }); await pause("a refused yaw has had its chance to land in the log (it must not)", 150);
    ok(yawRefusal(cn) && /yaw is a number/.test(cn.refused?.reason ?? ""), "SY5 create {from, at: {yaw: null}} is refused as shape: yaw is a number (never coerced to 0), as a plain create says it", cn);
    ok(onlyRefused(n0) && Object.keys(ents()).sort().join() === ids0, "SY5 …and the log gains no change entry: no copy exists", WL().slice(n0)); }
  { const n0 = WL().length, t0 = JSON.stringify(ents()[IDS.of("yawbox")]?.c.transform);
    const sn = await ya.req("set", { id: "yawbox", component: "transform", value: { yaw: null } }); await pause("a refused yaw has had its chance to land in the log (it must not)", 150);
    ok(yawRefusal(sn) && /must be a number/.test(sn.refused?.reason ?? ""), "SY6 set transform {yaw: null} is refused as shape: yaw must be a number (never coerced to 0)", sn);
    ok(onlyRefused(n0) && JSON.stringify(ents()[IDS.of("yawbox")]?.c.transform) === t0 && turned(ents()[IDS.of("yawbox")]?.c.transform?.q, 1.2), "SY6 …and the log gains no change entry: the transform is the one before (still 1.2 rad)", [WL().slice(n0), ents()[IDS.of("yawbox")]?.c.transform]); }
  ya.close(); }

// ---- S5: an agent's tools (mcpl/tools.ts) over this connection ----
{ const { HANDLERS } = await import("../../mcpl/tools.ts");
  const { WorldAgent } = await import("../../mcpl/agent.ts");
  // the real MCPL body (mcpl/agent.ts), joined as Bob: its snapshot sets ag.snapshot, and its request() awaits reply
  const ag: any = new WorldAgent({ url: `ws://127.0.0.1:${srv.port}/ws`, name: "Bob", world: "garden", avatar: "" });
  await ag.connect(); await tryUntil("the agent has its cut", () => ag.snapshot, { ms: 2000, step: 50 });
  ok(ag.snapshot?.dialect === "eidoverse-log" && ag.snapshot?.v === 4 && !("minor" in (ag.snapshot ?? {})), "S5 the MCPL agent learns from its snapshot which log this is and which protocol reads it", ag.snapshot);
  // G4-166: WorldAgent has no verb() (a stub of one could never fire). The guard that can: every request frame the agent
  // sends must have a waiter for its answer (request() registers one first); one without is a fire-and-forget
  const sentReqs: string[] = [], unwaited: string[] = [];
  // (#376 review 11) a waiter alone doesn't show the tool awaited it: each request a tool starts must be answered before
  // the tool returns. (#376 review 12) and the guard watches one socket, so the agent must still be on it at the end
  const ws5 = ag.ws, inflight = new Set<number>(), late: string[] = []; let seq = 0;
  { const req = ag.request.bind(ag); ag.request = (verb: string, ...r: any[]) => { const k = ++seq; inflight.add(k); return Promise.resolve(req(verb, ...r)).finally(() => inflight.delete(k)); }; }
  const H5: any = new Proxy(HANDLERS, { get: (t: any, k: string) => async (...x: any[]) => { const before = new Set(inflight); const r = await t[k](...x);
    for (const id of inflight) if (!before.has(id)) late.push(k); return r; } });
  { const send = ag.ws.send.bind(ag.ws); ag.ws.send = (d: any) => { try { const m = JSON.parse(String(d)); if (m?.type === "request") { sentReqs.push(m.verb); if (!ag.pendingRequests?.has(m.id)) unwaited.push(m.verb); } } catch {} return send(d); }; }
  // R 10-17: the agent names what it makes with a placeholder; the reply says the handle and the id it became
  const sp = await H5.create(ag, { model: "test/cup.glb", place: { at: [2, 2] }, id: "$agentcup" }, {} as any, "create");
  { const m = / id ([a-z2-7]{26})/.exec(sp.content[0].text); if (m) IDS.map.set("agentcup", m[1]); }
  ok(!sp.isError && new RegExp(`created \\[${IDS.of("agentcup").slice(0, 4)}[a-z2-7]*\\]`).test(sp.content[0].text) && /^[a-z2-7]{26}$/.test(IDS.of("agentcup")), "S5 the agent's create waits for the authority and says what it made (its handle and minted id)", sp.content[0].text);
  const rm = await H5.act(ag, { verb: "delete", args: { id: IDS.of("cup") } }, {} as any, "act");
  ok(rm.isError && /locked/.test(rm.content[0].text), "S5 the agent's act delete of a locked thing comes back as an error naming the lock (PARITY (d)1)", rm.content[0].text);
  const dr = await H5.act(ag, { verb: "place", args: { id: IDS.of("agentcup"), on: IDS.of("tbl") } }, {} as any, "act");
  ok(!dr.isError && /"ok": true/.test(dr.content[0].text), "S5 the act tool exposes the protocol's vocabulary (relational place)", dr.content[0].text.slice(0, 200));
  const un0 = await H5.act(ag, { verb: "undo", args: {} }, {} as any, "act");
  ok(un0.isError && /locked/.test(un0.content[0].text), "S5 undoing that place is refused now (the inverse goes through admit: the table is locked)", un0.content[0].text.slice(0, 200));
  await H5.act(ag, { verb: "set", args: { id: IDS.of("agentcup"), component: "label", value: "mine", throughLock: true } }, {} as any, "act");
  const un = await H5.act(ag, { verb: "undo", args: { throughLock: true } }, {} as any, "act");
  ok(!un.isError && /"label": null/.test(un.content[0].text), "S5 …and an undo the agent may make goes through (agents had none: PARITY (b)1)", un.content[0].text.slice(0, 200));
  // the agent folds the log stream itself (joined replica), never the v1 projection
  ok(ag.replica?.active === true && ag.entities.has(IDS.of("agentcup")), "S5b the agent folds the authority's own stream, and sees what it made there", [ag.replica?.active, [...ag.entities.keys()]]);
  // R 10-17: the agent names its plank with a placeholder and a label; the set reaches it by that label
  const mk = await H5.act(ag, { verb: "create", args: { id: "$plank", model: "test/table.glb", components: { label: "plank" }, place: { at: [6, 6] } } }, {} as any, "act");
  await tryUntil("the agent knows the plank", () => "id" in ag.thingRef("plank"), { ms: 2000, step: 50 });
  { const t = ag.thingRef("plank"); if ("id" in t) IDS.map.set("plank", t.id); }
  const sc = await H5.act(ag, { verb: "set", args: { id: "plank", component: "transform", value: { pos: [6, 0, 6], q: [0, 0, 0, 1], scale: [2, 1, 0.5] } } }, {} as any, "act");
  ok(!mk.isError && !sc.isError, "S5b (the agent makes a plank and stretches it)", [mk.content[0].text.slice(0, 160), sc.content[0].text.slice(0, 160)]);
  await tryUntil("the agent holds the plank stretched", () => JSON.stringify(ag.entities.get(IDS.of("plank"))?.scale3) === "[2,1,0.5]", { ms: 2000, step: 50 });
  ok(JSON.stringify(ag.entities.get(IDS.of("plank"))?.scale3) === "[2,1,0.5]", "S5b a stretched thing stays stretched in what the agent holds (the v1 replay flattened it)", ag.entities.get(IDS.of("plank")));
  ok(JSON.stringify(ag.st.entities[IDS.of("plank")]?.scale3) === "[2,1,0.5]", "S5b …and in its view of the world (the record its look/inspect read)", ag.st.entities[IDS.of("plank")]);
  // the world's own keys and chat reach it from the stream too (a v1 world's agent got them as verbs)
  ok((await ann.req("set", { id: "@world", component: "sky", value: { hours: 7 } })).ok && (await ann.req("say", { text: "hello, agent" })).ok, "S5c (Ann sets the sky, then speaks)");
  await tryUntil("the agent has the sky at 7 and Ann's hello", () => ag.senses.skyState?.hours === 7 && ag.inbox.some((m) => m.text === "hello, agent"), { ms: 2000, step: 50 });
  ok(ag.senses.skyState?.hours === 7, "S5c the agent's sky follows a world's sky", ag.senses.skyState);
  ok(ag.inbox.some((m) => m.kind === "say" && m.who === "Ann" && m.text === "hello, agent") && ag.st.recentChat?.some((m) => m.text === "hello, agent"), "S5c …and a chat line lands in its inbox and its chat window", [ag.inbox.slice(-2), ag.st.recentChat?.slice(-1)]);
  // the agent's own voice and its reading of the log, with no v1 verb on the wire (3c: the server refuses them now)
  await H5.say(ag, { text: "hello, Ann" }, {} as any, "say");
  const saidOnDisk = async () => readLog(fs.readFileSync(path.join(W4, "garden", "world.jsonl"))).some((e) => e.kind === "say" && e.actor === BOB && e.body?.text === "hello, Ann");
  await tryUntil("the agent's say is on disk", saidOnDisk, { ms: 2000, step: 50 });
  ok(await saidOnDisk(), "S5d the agent's say reaches a world's log (as a request, spelled by the agent)");
  const wh = await H5.world_history(ag, { limit: 20 }, {} as any, "world_history");
  ok(!wh.isError && /⟨Bob⟩: set /.test(wh.content[0].text) && /say "hello, Ann"|hello, Ann/.test(wh.content[0].text), "S5d world_history in a world reads the log (acts and says), not v1's chat-only history", wh.content[0].text.slice(0, 400));
  // S5e: the agent at a thing's sockets (shared/socket-body.js; its seats are socket children): look says what each does;
  // occupy picks by action/socket, asks the authority (who), and keeps to how the seat lets you go (leaveBy) and whether
  // it takes you from another (fromSeat)
  const { addSocket } = await import("../../shared/requests.js");
  ok((await ann.req("batch", { requests: [{ verb: "create", args: { id: "carriage", model: "test/table.glb", place: { at: [9, 9] } } },
    addSocket("$carriage", { name: "throne" }, { pos: [0, 0.5, 0], station: { who: "owner" } }),
    addSocket("$carriage", { name: "box" }, { pos: [0.6, 0.5, 0], station: { action: "drive", leaveBy: "script" } }),
    addSocket("$carriage", { name: "rumble" }, { pos: [-0.6, 0.5, 0], station: { action: "ride", leaveBy: "menu" } })] })).ok, "S5e (Ann builds a carriage: an owner's throne, a driver's box that holds you, a rumble seat)");
  // wait for all three
  await tryUntil("the agent has the carriage's three seats", () => ag.socketsOf(IDS.of("carriage")).length >= 3, { ms: 2000, step: 50 });
  const seatId = (n: string) => ag.socketsOf(IDS.of("carriage")).find((x: any) => x.name === n)?.id;
  const lk = (await H5.look(ag, {}, {} as any, "look")).content[0].text;
  ok(/box: drive \(.*lets you go when the world does \(vacate \{escape: true\} gets you up anyway\)/.test(lk) && /throne: sit \([^·]*owners only/.test(lk), "S5e look says what each seat does (box holds you; the throne is owners only)", lk.split("\n").filter((l) => /carriage|throne:|box:|rumble:/.test(l)));
  // grabbable (slice 5): look says what a hand may do with a thing, the authority's own reading (shared/grab.js describeGrab)
  ok((await ann.req("create", { id: "lantern", model: "test/cup.glb", place: { at: [9, 7] }, components: { grabbable: { who: "basic", use: { down: "light" }, release: "return", prompt: "Take the lantern" } } })).ok, "S5g (Ann makes a lantern anyone may carry)");
  await tryUntil("the agent sees the lantern is grabbable", () => ag.entities.get(IDS.of("lantern"))?.grabbable, { ms: 2000, step: 50 });
  const lk2 = (await H5.look(ag, {}, {} as any, "look")).content[0].text;
  const lh = ag.handle(IDS.of("lantern"));   // look reads a thing by its handle (R 10-17)
  ok(lk2.split("\n").some((l) => l.includes(`[${lh}]`) && /«Take the lantern» \(anyone may pick it up;[^\n]*use while held: light;[^\n]*goes home when let go\)/.test(l) && l.includes(`act {verb: "grab", args: {id: "${lh}"}}`)), "S5g look says a grabbable thing can be picked up, by whom, what using it does and where it goes", lk2.split("\n").filter((l) => /lantern/.test(l)));
  ok(["throne", "box", "rumble"].every((n) => !!seatId(n) && !lk.includes(seatId(n)!)) && /Things \(\d+\)/.test(lk), "S5e look lists the seats under the carriage by name, never as things of their own (nor as things it carries)", lk.split("\n").filter((l) => /carriage|empty|throne/.test(l)));
  const thId = await H5.occupy(ag, { to: seatId("throne") }, {} as any, "occupy");
  ok(thId.isError && /rights/.test(thId.content[0].text) && !ag.myOccupancy, "S5e occupy takes a socket's own id too (the throne's: the authority still refuses a builder)", thId.content[0].text);
  const th = await H5.occupy(ag, { to: IDS.of("carriage"), socket: "throne" }, {} as any, "occupy");
  ok(th.isError && /rights/.test(th.content[0].text) && !ag.myOccupancy, "S5e occupy to the owner's throne: the authority refuses a builder", th.content[0].text);
  const dv = await H5.occupy(ag, { to: IDS.of("carriage"), action: "drive" }, {} as any, "occupy");
  ok(!dv.isError && !!seatId("box") && ag.myOccupancy?.to === seatId("box"), "S5e occupy {action: 'drive'} picks the driver's box (my seat is its socket child)", [dv.content[0].text, ag.myOccupancy]);
  const up = await H5.vacate(ag, {}, {} as any, "vacate"), wk = await H5.move(ag, { to: [0, 0, 0] }, {} as any, "move");
  ok(up.isError && wk.isError && ag.myOccupancy?.to === seatId("box"), "S5e …it holds you (leaveBy script): neither vacating nor walking gets you off", [up.content[0].text, wk.content[0].text]);
  const hop = await H5.occupy(ag, { to: IDS.of("carriage"), socket: "rumble" }, {} as any, "occupy");
  ok(hop.isError && /from another seat/.test(hop.content[0].text) && ag.myOccupancy?.to === seatId("box"), "S5e …and the rumble seat doesn't take you straight from another (no fromSeat)", hop.content[0].text);
  ok(sentReqs.includes("create") && sentReqs.includes("place") && !unwaited.length && !late.length && ag.ws === ws5,
    "S5 every request the agent's tools sent waited for the authority's answer before the tool returned (none fire-and-forget), all on the socket the guard watched", { sent: sentReqs.length, unwaited, late, sameSocket: ag.ws === ws5 });
  ag.close(); }

// (Bob's own socket was taken over by S5's agent, which joined as Bob: Vic and the watcher are the bystanders here)
// ---- CM: the Commons parity audit (old world → new) (10-06): moderation people can see, names not ids, a name → identity lookup,
// refusals in the flight recorder, the agent's history and look in door terms, a join and a chat line without dead weight ----
{ const { HANDLERS, historyLine } = await import("../../mcpl/tools.ts");
  const { WorldAgent } = await import("../../mcpl/agent.ts");
  const T = (r: any) => r?.content?.[0]?.text ?? "";
  // CM1 a kick: bystanders are told who removed whom (names), never the reason; the person removed is told the reason
  const kim = await client(srv.port, "garden", "Kim", REPLICA); const KIM = kim.snapshot?.actor;
  const nB = vic.of("moderated").length; const nS = spec.of("moderated").length;
  ok((await ann.req("kick", { who: KIM, reason: "the secret reason" })).ok, "CM1 (Ann kicks Kim, with a reason)");
  await tryUntil("both bystanders are told of the kick, and Kim is told why", () => vic.of("moderated").length > nB && spec.of("moderated").length > nS && kim.of("error").length, { ms: 3000, step: 50 });   // both bystanders, not just vic (waiting on vic alone raced under load)
  const ml = vic.of("moderated").at(-1);
  ok(ml?.text === "⟨Ann⟩ removed ⟨Kim⟩ from this world" && spec.of("moderated").at(-1)?.text === ml?.text, "CM1 bystanders see \"Ann removed Kim\" (v1 showed it; the port told nobody)", vic.of("moderated").slice(nB));
  ok(!/secret/.test(JSON.stringify([...vic.msgs, ...ann.msgs, ...spec.msgs].filter((m) => m.type === "moderated"))) && /secret reason/.test(kim.of("error").at(-1)?.error ?? "") && !kim.of("moderated").length,
    "CM1 …not the reason (that's the person's, and the moderator log's); the person removed gets it, and no bystander line", kim.of("error").at(-1));
  // …and a kick the authority accepts for someone who isn't here (a raw id: the agent skips whois for one) tells nobody anything
  const nK = vic.of("moderated").length;
  ok((await ann.req("kick", { who: KIM })).ok, "CM1 (Ann kicks Kim again, though Kim has gone)");
  // G6-124: a barrier, not a pause: the narration is sent in the kick's own turn, so a round trip of Vic's sent after Ann's
  // reply comes back behind any line it sent him
  ok((await vic.req("whois", { name: "Ann" })).ok, "(CM1) Vic's round trip after the kick is answered");
  ok(vic.of("moderated").length === nK, "CM1 …nobody is told \"Ann removed Kim\" when nobody was removed", vic.of("moderated").slice(nK));
  // CM2 role narration names the person: a role written for someone who never acted here carries their name to clients
  const nv = vic.of("log").length;
  ok((await ann.req("set", { id: "@world", component: `roles:${KIM}`, value: { role: "builder" } })).ok, "CM2 (Ann makes the absent Kim a builder)");
  await tryUntil("Vic is sent the next log message", () => vic.of("log").length > nv, { ms: 3000, step: 50 });
  ok(vic.of("log").slice(nv).some((m) => m.names?.[KIM] === "Kim"), "CM2 the log that carries a role for someone who never acted names them (narration said \"made u-…\")", vic.of("log").slice(nv).map((m) => m.names));
  // CM3 whois: a name → identity, scoped to this world; the authority's role; here or not
  const zed = await client(srv.port, "garden", "Zed", REPLICA); await zed.req("say", { text: "hi, I'm Zed" }); const ZED = zed.snapshot?.actor; await bye(zed);
  const wz = await vic.req("whois", { name: "zed" });
  ok(wz.ok && wz.people?.length === 1 && wz.people[0].id === ZED && wz.people[0].here === false && wz.people[0].role === "builder" /* a new world's newcomer role (R 10-21) */ && !("kind" in wz.people[0]) && !JSON.stringify(wz).includes("local:"),
    "CM3 whois finds someone absent by name (case-folded): their identity, role, not here, and never their account", wz);
  // ---- DR: a live drag is relayed with who is dragging, and its last sample says end (docs/reference/WIRE.md: a live drag is a claim) ----
  { const da = await client(srv.port, "garden", "Dana", REPLICA); const db = await client(srv.port, "garden", "Dev", REPLICA);
    // Dana builds as garden's newcomer role: a world founded since R 10-21 starts with builder (G4-130: setting it again was a no-op)
    ok(heldBy(ann)?.st?.entities?.["@world"]?.c?.["default-role"]?.role === "builder", "(DR setup) garden's newcomers build (its founding default-role)", heldBy(ann)?.st?.entities?.["@world"]?.c?.["default-role"]);
    const mk = await da.req("create", { id: "drg", model: "test/cup.glb", place: { at: [2, 2] } }), far = await da.req("create", { id: "drf", model: "test/cup.glb", place: { at: [6, 6] } });
    const k0 = db.msgs.length; da.send({ type: "drag", id: IDS.of("drg"), pos: [2.5, 0, 2], yaw: 0 });
    await tryUntil("Dev is sent the first sample", () => db.msgs.slice(k0).some((m) => m.type === "drag" && m.id === IDS.of("drg")), { ms: 2000, step: 20 }); da.send({ type: "drag", id: IDS.of("drg"), pos: [3, 0, 2], yaw: 0, end: true });
    await tryUntil("Dev is sent both drag samples", () => db.msgs.slice(k0).filter((m) => m.type === "drag" && m.id === IDS.of("drg")).length >= 2, { ms: 2000 });
    // G6-125: a barrier, not the old 400 ms: the relay is synchronous, so a second copy of either sample would reach Dev before
    // a later drag of Dana's does
    da.send({ type: "drag", id: IDS.of("drf"), pos: [6, 0, 7], yaw: 0, end: true });
    const fenced = await tryUntil("Dev is sent Dana's later drag", () => db.msgs.slice(k0).some((m) => m.type === "drag" && m.id === IDS.of("drf")), { ms: 2000, step: 20 });
    const got = db.msgs.slice(k0).filter((m) => m.type === "drag" && m.id === IDS.of("drg"));
    ok(mk?.ok && far?.ok && !!fenced && got.length === 2 && got[0].by === "Dana" && !got[0].end && got[1].by === "Dana" && got[1].end === true, "DR1 a drag reaches the others with by (the dragger's name) and its last sample carries end", { mk: mk?.ok, got });
    await ann.req("delete", { id: "@world", component: "default-role" });   // the later rows expect no default-role: a newcomer holds the basic role (CM4's whois)
    await bye(da, db); }
  // ---- RN: the rename cooldown is judged on the name a person will actually wear ----
  { const z1 = await client(srv.port, "garden", "zeph", { ...REPLICA, account: "acct-zp" }); const n1 = z1.snapshot?.you; await bye(z1);
    const z2 = await client(srv.port, "garden", "zeph-two", { ...REPLICA, account: "acct-zp" }); const n2 = z2.snapshot?.you, r2 = z2.snapshot?.renameRefused; await bye(z2);
    const z3 = await client(srv.port, "garden", "zeph-three", { ...REPLICA, account: "acct-zp" }); const n3 = z3.snapshot?.you, r3 = z3.snapshot?.renameRefused;
    ok(n1 === "zeph" && n2 === "zeph-two" && !r2 && n3 === "zeph-two" && r3?.tried === "zeph-three", "RN1 one rename is free; a second inside the cooldown is refused and the last name stands", { n1, n2, r2, n3, r3, e1: z1.of("error")[0], e2: z2.of("error")[0], e3: z3.of("error")[0] });
    // the trap: an account that typed a TAKEN name got a suffixed one it never asked for; that must not start its cooldown
    const y1 = await client(srv.port, "garden", "yan", { ...REPLICA, account: "acct-y" }); const m1 = y1.snapshot?.you; await bye(y1);
    const y2 = await client(srv.port, "garden", "zeph-two", { ...REPLICA, account: "acct-y" }); const m2 = y2.snapshot?.you, q2 = y2.snapshot?.renameRefused; await bye(y2);
    const y3 = await client(srv.port, "garden", "yan", { ...REPLICA, account: "acct-y" }); const m3 = y3.snapshot?.you, q3 = y3.snapshot?.renameRefused;
    ok(m1 === "yan" && m2 !== "zeph-two" && /^zeph-two/.test(String(m2)) && !q2, "RN2 a taken name is suffixed for the newcomer (zeph-two is worn by another account)", { m1, m2, q2 });
    ok(m3 === "yan" && !q3, "RN3 …and going back to their own name is not refused: the suffixed name was never their choice, so it started no cooldown", { m3, q3 });
    await bye(z3, y3);
    // the same account re-arriving under a new name is a takeover: the old socket's later close must not depart the body
    const t1 = await client(srv.port, "garden", "tango", { ...REPLICA, account: "acct-tk" }); await t1.req("move", { to: [1, 0, 1] });
    const t2 = await client(srv.port, "garden", "tango-two", { ...REPLICA, account: "acct-tk" }); const mv = await t2.req("move", { to: [1.2, 0, 1] });
    await bye(t1);
    const after = await t2.req("punt", { id: "no-such-thing" });
    ok(t2.snapshot?.you === "tango-two" && mv?.ok && after?.refused?.code !== "not-here", "RN4 a rename reconnect is a takeover: when the old socket closes, the body is still in the world", { you: t2.snapshot?.you, mv: mv?.refused, after: after?.refused });
    await bye(t2); }
  const wa = await vic.req("whois", { name: "Ann" }), wk = await vic.req("whois", { name: KIM });
  ok(wa.people?.[0]?.role === "owner" && wa.people[0].here === true && wk.people?.[0]?.name === "Kim" && wk.people[0].role === "builder", "CM3 …the authority's role (an owner reads as owner, not v1's visitor), and an identity works as the name", [wa, wk]);
  const ww = await vic.req("whois", { name: "Watcher" });
  ok(ww.ok && ww.people.length === 0 && /has been in this world/.test(ww.note ?? ""), "CM3 …scoped to this world: a spectator who never acted here, in the authority's directory all the same, isn't found", ww);
  ok((await spec.req("whois", { name: "Ann" })).ok, "CM3 …a spectator may ask (it's a read)");
  ok((await vic.req("whois", { name: "🙂" })).refused?.code === "shape", "CM3 …a name with no letters or digits is refused (it folded to \"\" and matched everyone whose name did too)");
  ok(tool(["found", "elsewhere", "--owner", "Una"]).code === 0, "CM3 (a second world, founded by Una, who has never been in this one)");
  { const una = await client(srv.port, "elsewhere", "Una", REPLICA); await una.req("say", { text: "only here" }); una.close(); }
  const wu = await vic.req("whois", { name: "Una" });
  ok(wu.ok && wu.people.length === 0, "CM3 …someone who acted only in another world on this server isn't found from this one", wu);
  // CM4 an agent owner bans an absent person by name, and lifts it; bystanders are told; a kick of someone absent says so
  const oz: any = new WorldAgent({ url: `ws://127.0.0.1:${srv.port}/ws`, name: "Oz", world: "garden", avatar: "" });
  await oz.connect(); await tryUntil("Oz's replica is active", () => oz.replica?.active, { ms: 2000, step: 50 });
  ok((await ann.req("set", { id: "@world", component: `roles:${oz.replica?.you}`, value: { role: "owner" } })).ok, "CM4 (Ann makes the agent Oz an owner)");
  const nb2 = vic.of("moderated").length;
  const ban = await HANDLERS.act(oz, { verb: "ban", args: { who: "Zed", reason: "test" } }, {} as any, "act");   // moderation rides act, by name (10-14)
  ok(!ban.isError && /done/.test(T(ban)), "CM4 the agent bans Zed, who isn't here, by name (it needed a u-… id it had no way to find)", T(ban));
  const back = await client(srv.port, "garden", "Zed", REPLICA);
  ok(!back.snapshot && back.of("error").some((m) => /banned/.test(m.error)), "CM4 …and Zed can't come back", back.msgs.map((m) => m.type)); back.close();
  await tryUntil("Vic is told of the ban", () => vic.of("moderated").length > nb2, { ms: 3000, step: 50 });
  ok(vic.of("moderated").at(-1)?.text === "⟨Oz⟩ banned ⟨Zed⟩ from this world", "CM4 …bystanders were told", vic.of("moderated").slice(nb2));
  const wi = HANDLERS.whois ? await HANDLERS.whois(oz, { name: "zed" }, {} as any, "whois") : { isError: true, content: [{ type: "text", text: "(no whois tool)" }] };
  ok(!wi.isError && new RegExp(`${ZED}: basic here, not here, BANNED`).test(T(wi)), "CM4 the agent's whois tool reads it back", T(wi));
  const kk = await HANDLERS.act(oz, { verb: "kick", args: { who: "Zed" } }, {} as any, "act");
  ok(kk.isError && /isn't here/.test(T(kk)), "CM4 kicking someone absent says they aren't here", T(kk));
  const ub = await HANDLERS.act(oz, { verb: "unban", args: { who: "Zed" } }, {} as any, "act");
  ok(!ub.isError && !!(await tryUntil("Vic is told Oz lifted the ban on Zed", () => vic.of("moderated").some((m) => m.text === "⟨Oz⟩ lifted the ban on ⟨Zed⟩"), { ms: 3000, step: 50 })), "CM4 …and unban by name works, told to bystanders", [T(ub), vic.of("moderated").slice(-2)]);
  const nU = vic.of("moderated").length; const again = await HANDLERS.act(oz, { verb: "unban", args: { who: "Zed" } }, {} as any, "act");
  // (#376 cold read) and the agent is told nothing changed, not "done"
  ok(!again.isError && /nothing changed/.test(T(again)) && !/: done/.test(T(again)), "CM4 (Oz unbans Zed again) and is told nothing changed: there was no ban to lift", T(again));
  ok((await vic.req("whois", { name: "Ann" })).ok, "(CM4) Vic's round trip after the second unban is answered");   // G6-124: CM1's barrier
  ok(vic.of("moderated").length === nU, "CM4 …a second unban changes nothing, and tells nobody anything", vic.of("moderated").slice(nU));
  // (#376 review 33) two moderators lift the same ban at once: one lift is told, the other (recorded: false) tells nobody
  ok(!(await HANDLERS.act(oz, { verb: "ban", args: { who: "Zed", reason: "again" } }, {} as any, "act")).isError, "CM4c (Oz bans Zed again)");
  await tryUntil("Vic is told of the second ban", () => vic.of("moderated").some((m, i) => i >= nU && /banned ⟨Zed⟩/.test(m.text)), { ms: 3000, step: 50 });
  const nC = vic.of("moderated").length;
  const [annU, ozU] = await Promise.all([ann.req("unban", { who: ZED }), HANDLERS.act(oz, { verb: "unban", args: { who: "Zed" } }, {} as any, "act")]);
  ok((await vic.req("whois", { name: "Ann" })).ok, "(CM4c) Vic's round trip after the two unbans is answered");
  const lifts = vic.of("moderated").slice(nC).filter((m) => /lifted the ban on ⟨Zed⟩/.test(m.text));
  // the authority side holds every run: both answered ok, exactly one lifted (the other recorded nothing)
  const noop = [annU?.recorded === false, /nothing changed/.test(T(ozU)) && /nothing to lift/.test(T(ozU))];
  ok(annU?.ok && !ozU.isError && noop.filter(Boolean).length === 1 && lifts.length === 1, "CM4c two unbans of one ban at once: both answered, one lifted it, and the lift is told once",
    { ann: annU, oz: T(ozU), told: vic.of("moderated").slice(nC) });
  // CM5 a refusal reaches the flight recorder (world_debug, /debug), with the authority's reason
  await vic.req("create", { id: "vics2", model: "test/cup.glb" });
  const dbg = await new Promise<any>((res) => { const id = "dbg1"; const on = (ev: any) => { const m = JSON.parse(String(ev.data)); if (m.type === "debug" && m.reqId === id) { vic.ws.removeEventListener("message", on); res(m); } }; vic.ws.addEventListener("message", on); vic.send({ type: "debug", reqId: id, limit: 50 }); setTimeout(() => res({ events: [], timeout: true }), 5000); });
  const rv = dbg.events?.filter((e: any) => e.kind === "refused" && e.who === "Vic" && e.code === "rights").at(-1);
  ok(rv && /Vic's create \$?vics2 was refused \(rights\)/.test(rv.line), "CM5 a refused request is in the flight recorder, in words (world_debug only had raw verb lines)", dbg.events?.slice(-3));
  // bounded: a shape refusal quotes what was sent; a megabyte of it mustn't sit in the ring (or go to everyone who asks)
  await vic.req("history", { limit: "x".repeat(200_000) });
  const dbg2 = await new Promise<any>((res) => { const id = "dbg2"; const on = (ev: any) => { const m = JSON.parse(String(ev.data)); if (m.type === "debug" && m.reqId === id) { vic.ws.removeEventListener("message", on); res(m); } }; vic.ws.addEventListener("message", on); vic.send({ type: "debug", reqId: id, limit: 50 }); setTimeout(() => res({ events: [], timeout: true }), 5000); });
  const big = dbg2.events?.filter((e: any) => e.kind === "refused" && e.verb === "history").at(-1);
  ok(big && JSON.stringify(big).length < 600 && /…$/.test(big.line), "CM5 a refusal quoting 200 KB is recorded in under 600 bytes", big ? JSON.stringify(big).length : dbg2.events?.slice(-2));
  const wd = await HANDLERS.world_debug(oz, { kinds: ["refused"] }, {} as any, "world_debug");
  ok(/Vic's create \$?vics2 was refused \(rights\)/.test(T(wd)), "CM5 …and the agent's world_debug reads it", T(wd).slice(0, 300));
  // CM6 the agent's history: verbs and before reach the authority; a refused attempt isn't there; a v1 entry its own verb
  const wh = await HANDLERS.world_history(oz, { verbs: ["say"], limit: 3 }, {} as any, "world_history");
  ok(!wh.isError && /⟨Zed⟩: say "hi, I'm Zed"/.test(T(wh)) && T(wh).split("\n").filter((l) => /^#\d+/.test(l)).every((l) => / say /.test(l)), "CM6 world_history {verbs: ['say']} returns only says (verbs never reached the authority)", T(wh));
  const whc = await HANDLERS.world_history(oz, { verbs: ["create"], limit: 50 }, {} as any, "world_history");
  ok(!whc.isError && !/Vic: /.test(T(whc)), "CM6 a refused create isn't in the history (a refusal appends nothing)", T(whc).slice(-500));
  const first = Number(/#(\d+)/.exec(T(wh))?.[1]);
  const whb = await HANDLERS.world_history(oz, { limit: 2, before: first }, {} as any, "world_history");
  ok(T(whb).split("\n").filter((l) => /^#\d+/.test(l)).every((l) => Number(/#(\d+)/.exec(l)[1]) < first) && /more before #/.test(T(whb)), "CM6 before pages back (it was ignored)", T(whb));
  // SWEEP-3 G2: kinds picks entry kinds (change lines too), a window takes before and after together, the page is 50 by default
  const seqs = (t: string) => t.split("\n").filter((l) => /^#\d+/.test(l)).map((l) => Number(/#(\d+)/.exec(l)[1]));
  const whk = await HANDLERS.world_history(oz, { kinds: ["change"], limit: 5 }, {} as any, "world_history");
  ok(!whk.isError && seqs(T(whk)).length > 0 && T(whk).split("\n").filter((l) => /^#\d+/.test(l)).every((l) => /: change /.test(l)), "CM6g world_history {kinds: ['change']} shows what acts wrote", T(whk).slice(0, 400));
  const whw = await HANDLERS.world_history(oz, { after: first - 6, before: first, limit: 50 }, {} as any, "world_history");
  ok(!whw.isError && seqs(T(whw)).length > 0 && seqs(T(whw)).every((n) => n > first - 6 && n < first), "CM6g before and after together read the window between them", T(whw).slice(0, 400));
  // G4-167: the page is 50 ENTRIES (an act's results print with it, so it shows fewer rows): read the request the tool sends and
  // what came back, not a row count ("> 30 rows" passed for any page over 30). garden's log is longer by now: there is more
  for (let i = 0; i < 6; i++) await oz.request("say", { text: `more history ${i}` });   // refusals no longer fill the log: past 50 entries by hand
  let asked: any = null, whd: any = null; { const req = oz.request.bind(oz); oz.request = async (verb: string, args: any) => { const r = await req(verb, args); if (verb === "history") asked = { limit: args?.limit, got: r?.entries?.length }; return r; };
    whd = await HANDLERS.world_history(oz, {}, {} as any, "world_history"); oz.request = req; }
  ok(asked?.limit === 50 && asked?.got === 50 && /more before/.test(T(whd)), "CM6g a page is 50 by default (the tool asks the authority for 50 entries, gets 50, and says there are more before)", { asked, rows: seqs(T(whd)).length });
  // SWEEP-3 G1a: body_state still says posture (main's name for the clip), beside bodyMode and clip
  const bst = JSON.parse(T(await HANDLERS.body_state(oz, {}, {} as any, "body_state")));
  ok("posture" in bst && bst.posture === bst.clip && "bodyMode" in bst, "CM6p body_state carries posture, a twin of clip", JSON.stringify({ posture: bst.posture, clip: bst.clip, bodyMode: bst.bodyMode }));
  ok(typeof historyLine === "function" && historyLine({ seq: 9, ts: 0, actor: "ann", kind: "request", verb: "imported", body: { verb: "comp", args: { id: "x", type: "label", data: "old" }, from: 4 } }) === `#9 ⟨ann⟩: comp {"id":"x","type":"label","data":"old"} (imported from the old log, #4)`, "CM6 an imported entry prints the verb and args it was written with, not `legacy {}`");
  // CM7 look speaks door terms: no world_verb, no comp {…}, no dismount
  ok((await ann.req("create", { id: "bell", model: "test/cup.glb", components: { reactions: { ring: { kind: "set", component: "label", value: "rung" } }, lock: true }, place: { at: [3, 3] } })).ok, "CM7 (Ann makes a bell that rings, locked)");
  await tryUntil("Oz holds the bell", () => oz.entities.has(IDS.of("bell")), { ms: 3000, step: 50 });
  const lk = oz.look();
  ok(!/world_verb|comp \{|dismount|mount \{/.test(lk) && /act \{verb: "use"/.test(lk) && /occupy \{to: id/.test(lk) && /throughLock/.test(lk), "CM7 look teaches act {verb: use}, the occupy tool and how a lock is lifted (it taught world_verb, which is gone)", lk.split("\n").filter((l) => /bell|use a thing|locked/.test(l)));
  // CM8 the agent's say: a spoken say keeps its trio on disk; a refused say is an error, not "said"
  const sp = await HANDLERS.say(oz, { text: "spoken line", spoken: true, utt: 11 }, {} as any, "say");
  await tryUntil("the spoken line is on disk", () => readLog(fs.readFileSync(path.join(W4, "garden", "world.jsonl"))).some((e: any) => e.kind === "say" && e.body?.text === "spoken line"), { ms: 2000 });
  const spk = readLog(fs.readFileSync(path.join(W4, "garden", "world.jsonl"))).filter((e: any) => e.kind === "say" && e.body?.text === "spoken line").at(-1);
  ok(!sp.isError && spk?.body?.spoken === true && spk.body.utt === 11, "CM8 the agent's spoken say reaches the log with spoken/utt (the port dropped them)", spk?.body);
  let lastSay: any = null; for (let i = 0; i < 25 && !lastSay?.isError; i++) lastSay = await HANDLERS.say(oz, { text: `flood ${i}` }, {} as any, "say");
  ok(lastSay?.isError && /rate|too many|slow/i.test(T(lastSay)), "CM8 a say refused by the rate limit comes back as an error in words (it said \"said\")", T(lastSay));
  oz.close();
  // CM9 the join and a chat line, without dead weight
  const st0 = ann.snapshot?.chat ?? {};
  ok(JSON.stringify(Object.keys(st0).sort()) === '["chatTotal","floored","recentChat"]' && ann.snapshot?.state?.["@world"], "CM9 a log-folding joiner's snapshot carries the chat window (`chat`) beside the fold, not a second, v1-shaped copy of the world", Object.keys(st0));
  const nl = vic.of("log").length; const raw: string[] = []; const on = (ev: any) => { if (String(ev.data).includes('"log"')) raw.push(String(ev.data)); }; vic.ws.addEventListener("message", on);
  ok((await ann.req("say", { text: "hi" })).ok, "CM9 (Ann says hi)"); await tryUntil("Vic is sent Ann's hi", () => vic.of("log").length > nl, { ms: 3000, step: 50 }); vic.ws.removeEventListener("message", on);
  const line = raw.find((d) => d.includes('"text":"hi"')) ?? ""; const e0 = JSON.parse(line || "{}").entries?.[0] ?? {};
  ok(line.length > 0 && line.length < 200 && !("sig" in e0) && !("head" in e0) && !("world" in e0) && !("salt" in (e0.body ?? {})), "CM9 a two-character say is under 200 bytes on the wire (488: the chain's world, head, sig and salt rode every line, unread)", [line.length, line]);
  ok(heldBy(vic) && digest(heldBy(vic).st) === asHeld(vic, fold(readLog(fs.readFileSync(path.join(W4, "garden", "world.jsonl"))))), "CM9 …and what Vic folds from the slimmer stream is still the log on disk as he may perceive it (digest)"); }

// ---- S6: translate a v1 world into a new world ----
{ // an old (v1) world's log, as one arrives for translation: the server has no v1 runtime, so it's written as a file
  // (the same verbs the old client sent: a grant, a spawn, a comp, a mount by offset and by socket, a say)
  const T0 = 1790000000000; const L = [
    { actor: "world", verb: "grant", args: { id: "Ann", role: "owner", gen: true } },
    { actor: "Ann", verb: "spawn", args: { id: "lamp_1", lib: "test/table.glb", pos: [1, 0, 1], yaw: 0.5 } },
    { actor: "Ann", verb: "comp", args: { id: "lamp_1", type: "label", data: "the old table" } },
    { actor: "Ann", verb: "spawn", args: { id: "cup_1", lib: "test/cup.glb", pos: [1, 0.75, 1] } },
    { actor: "Ann", verb: "mount", args: { id: "cup_1", to: "lamp_1", offset: [0, 0.75, 0] } },
    { actor: "Ann", verb: "comp", args: { id: "lamp_1", type: "sockets", data: { seat: { pos: [0.3, 0.75, 0.1], yaw: 1 } } } },
    { actor: "Ann", verb: "spawn", args: { id: "mug_1", lib: "test/cup.glb", pos: [7, 0, 7] } },
    { actor: "Ann", verb: "mount", args: { id: "mug_1", to: "lamp_1", slot: "seat" } },
    { actor: "Ann", verb: "say", args: { text: "hello from v1" } }];
  fs.mkdirSync(path.join(W4, "oldtown"), { recursive: true });
  fs.writeFileSync(path.join(W4, "oldtown", "log.jsonl"), L.map((e, k) => JSON.stringify({ seq: k, ts: T0 + k * 1000, ...e })).join("\n") + "\n");
  const v1log = path.join(W4, "oldtown", "log.jsonl"); const before = fs.readFileSync(v1log);
  // the approval is bound to the dry run's report hash (review of PR #260 item 6): the dry run first, nothing written
  const dry = tool(["translate", "oldtown", "oldtown-new", "--dry-run", "--no-founder-key"]); const hash = /^report-hash ([0-9a-f]{64})$/m.exec(dry.out)?.[1] ?? "no-hash";
  ok(dry.code === 0 && hash !== "no-hash" && !fs.existsSync(path.join(W4, "oldtown-new")), "S6 the dry run prints the report hash and writes nothing", dry.out.slice(-300));
  const tr = tool(["translate", "oldtown", "oldtown-new", "--no-founder-key", "--approved", hash, "--operator-only-no-owner"]);   // a test world: tier 0 left empty, knowingly (§13); no owner can sign, said so (§14)
  ok(tr.code === 0 && /0 divergences/.test(tr.out) && /mtime unchanged: true/.test(tr.out) && /approved by the operator/.test(tr.out), "S6 translate, approved, writes a new world and reports 0 divergences", tr.out);
  ok(Buffer.compare(before, fs.readFileSync(v1log)) === 0, "S6 the v1 log's bytes are unchanged (R9)");
  const [g, t1] = fs.readFileSync(path.join(W4, "oldtown-new", "world.jsonl"), "utf8").split("\n").slice(0, 2).map((l) => JSON.parse(l));
  ok(!("minor" in g.body) && typeof g.body.nonce === "string" && /^ed25519:/.test(g.body.sequencer) && !("translatedFrom" in g.body), "S6 genesis is §2.4's (nonce, sequencer; no minor, no translatedFrom)", g.body);
  ok(g.body.provenance?.writer?.name === "eidoverse-translate-v1" && /^\d+\.0\.0$/.test(g.body.provenance.writer.version) && t1.verb === "translated" && JSON.stringify(t1.body.provenance) === JSON.stringify(g.body.provenance) && !("translator" in (t1.body.from ?? {})) && /^[0-9a-f]{16}$/.test(t1.body.from?.fold),
    "S6 genesis carries the import tool's provenance (writer eidoverse-translate-v1), the act after it repeats it, and its from names the parent and the v1 fold build, no translator", { g: g.body.provenance, t1: t1.body });
  ok(tool(["translate", "oldtown", "oldtown-new"]).code !== 0, "S6 translating onto an existing world is refused");
  // the old world as the old fold reads its log (the translator's own reader; nothing serves v1 any more) vs the new copy
  const { emptyState: v1Empty, foldEntry: v1Fold } = await import("../../tools/import-v1/fold.js");
  const v1st = v1Empty(); for (const l of fs.readFileSync(v1log, "utf8").split("\n").filter(Boolean)) v1Fold(v1st, JSON.parse(l));
  // v1's mount names its socket `slot`; today's (and shared/hierarchy.js, the renderer's reading) `socket`
  const v1Translated = (st: any) => ({ ...st, entities: Object.fromEntries(Object.entries<any>(st.entities).map(([id, e]) => [id, e.parent && "slot" in e.parent ? { ...e, parent: (({ slot, ...p }) => ({ ...p, socket: slot }))(e.parent) } : e])) });
  const old = { snapshot: { state: v1Translated(v1st) } }, neu = await client(srv.port, "oldtown-new", "Ann", REPLICA);
  const oldv1 = await client(srv.port, "oldtown", "Opal", { agentToken: "tok-opal" });
  await tryUntil("the old world's joiner is closed", () => oldv1.ws.readyState === 3, { ms: 2000, step: 50 });
  const OLD_SAY = `"oldtown" was saved by an older version of Eidoverse and needs a one-time conversion by whoever runs this server or the world's owner. Nothing is lost — the world's log is kept as it was.`;
  ok(!oldv1.snapshot && oldv1.of("error").some((m) => m.error === OLD_SAY) && oldv1.ws.readyState === 3, "S6 the server doesn't serve the old world itself: the operator is told, in plain words, that it needs a one-time conversion and nothing is lost (owner 10-15; a stranger is told world-unavailable: F23, access-check O7)", oldv1.msgs.map((m) => m.type === "error" ? m.error : m.type));
  ok(oldv1.of("error").every((m) => !/\bbun\b|tools\/|world\.ts/.test(m.error)), "S6 …with no command line a participant can't run", oldv1.of("error").map((m) => m.error)); oldv1.close();
  { const { WorldAgent } = await import("../../mcpl/agent.ts");   // an agent is told the same, as its join's error (not a join timeout)
    const ag: any = new WorldAgent({ url: `ws://127.0.0.1:${srv.port}/ws`, name: "Opal", world: "oldtown", avatar: "", agentToken: "tok-opal" });
    let why = ""; try { await ag.connect(); } catch (e) { why = String((e as Error).message); } try { ag.close(); } catch {}
    // the world's words as the cause inside the agent's own sentence (upstream #247: "the world refused the join: …")
    ok(why.startsWith(`the world refused the join: ${OLD_SAY.replace(/\.+$/, "")}. `) && /server's operator/.test(why) && /TRANSLATING-OLD-WORLDS\.md/.test(why), "S6 an agent joining the old world is refused with the same words (its connect rejects with them; mcpl travel reports them), then who may upgrade it and the doc (upgrade-check US7)", why); }
  // a log of this protocol's family saved before the 2026-10-07 names pass: its genesis stated its number in its own field
  ok(tool(["found", "prenamed", "--owner", "Ann"]).code === 0, "S6 a world to age into a pre-names one");
  { const fp = path.join(W4, "prenamed", "world.jsonl"); const lines = fs.readFileSync(fp, "utf8").split("\n");
    const g = JSON.parse(lines[0]); const { v, ...rest } = g.body; g.body = { ...rest, version: v }; lines[0] = JSON.stringify(g); fs.writeFileSync(fp, lines.join("\n")); }
  const pre = await client(srv.port, "prenamed", "Opal", { ...REPLICA, agentToken: "tok-opal" }); await tryUntil("the prenamed world's joiner is closed", () => pre.ws.readyState === 3, { ms: 2000, step: 50 });
  const preSay = pre.of("error").at(-1)?.error ?? "";
  ok(!pre.snapshot && /^"prenamed" /.test(preSay) && /whoever runs this server/.test(preSay) && /kept as it was/.test(preSay) && !/\bbun\b|tools\/|world\.ts|translate /.test(preSay) && preSay !== OLD_SAY.replace("oldtown", "prenamed"),
    "S6 a pre-names world is refused in its own plain words (no command line)", preSay); pre.close();
  fs.mkdirSync(path.join(W4, "hollow"));   // a directory with no log in it: no world, not an old one
  const hol = await client(srv.port, "hollow", "Ann", REPLICA);
  ok(!hol.snapshot && /No accessible world named hollow\./.test(hol.of("error").at(-1)?.error ?? ""), "S6 an empty directory is no world (it was told it was an old-format one)", hol.of("error").map((m) => m.error)); hol.close();
  // what a person SEES: each thing's world pose as the renderer composes it (shared/hierarchy.js). A riding thing's own
  // v1 pos is its unused pre-mount pose, so comparing raw `pos` would compare a hidden field (translate-v1@2 DROPPED)
  const r6 = (v) => v.map((n) => Math.round(n * 1e6) / 1e6);
  // (since sockets are entities, the served world is lifted at its first load: a thing at a socket rides that socket's child,
  // so "at a socket" reads as the host and the child's name; the socket child itself is no thing of v1's)
  const E = (s) => Object.fromEntries(Object.entries(s.entities).filter(([, e]) => !e?.socket).map(([id, e]) => { const p = worldPose(s.entities, id);
    const via = s.entities[e.parent?.to]?.socket ? s.entities[e.parent.to] : null;
    return [id, { model: e.model, at: r6(p.pos), q: r6(p.q), label: e?.label, parent: via ? via.parent?.to : e.parent?.to, socket: via ? via.socket.name : e.parent?.socket }]; }));
  const neuView = viewState(stateFromWire(neu.snapshot.state));   // what the page draws: the view of its own fold of the cut
  // the old server's records keep the old spelling (lib, comp.*): lift them to today's flat record so worldPose reads both sides the same way
  const lift = (s) => ({ ...s, entities: Object.fromEntries(Object.entries(s.entities).map(([id, e]) => { const { comp, lib, ...rest } = e; return [id, { ...rest, ...(lib !== undefined ? { model: lib } : {}), ...(comp ?? {}) }]; })) });
  ok(JSON.stringify(E(lift(old.snapshot.state))) === JSON.stringify(E(neuView)), "S6 the new copy shows the same things to today's client, where they are (mounted at an offset and at a socket)", [E(lift(old.snapshot.state)), E(neuView)]);
  const replica = fold(readLog(fs.readFileSync(path.join(W4, "oldtown-new", "world.jsonl")))).entities;
  const seatC = replica[replica[enc("mug_1")].c.parent?.to]?.c;
  ok(seatC?.socket?.name === "seat" && seatC.parent?.to === enc("lamp_1") && JSON.stringify(seatC.transform.pos) === "[0.3,0.75,0.1]" && !("socket" in replica[enc("mug_1")].c.parent) && replica[enc("mug_1")].c.transform.pos.every((v) => Math.abs(v) < 1e-9),
    "S6 a translated mount is in the authority's shape once the world is loaded: the socket is lamp_1's child at the socket's pos, and the mug rides it (parent {to: <the socket>}, at its origin)", [replica[enc("mug_1")].c.parent, replica[enc("mug_1")].c.transform, seatC]);
  ok(neu.snapshot.dialect === "eidoverse-log" && neu.snapshot.v === 4 && neu.snapshot.yourRights?.role === "owner", "S6 the new copy says {dialect, v}, and Ann still owns it (the original log is read only by the translator)", [neu.snapshot.dialect, neu.snapshot.v, neu.snapshot.yourRights]);
  { const h = await neu.req("history", { verbs: ["say"], limit: 50 });   // arrival-only (R 10-18): no window on join; the owner reads the master log
    ok(JSON.stringify(neu.snapshot.chat.recentChat) === "[]" && (h.entries ?? []).some((e: any) => e.body?.text === "hello from v1"), "S6 the chat comes across into the log (its owner reads it back; nobody's join replays it)", [neu.snapshot.chat.recentChat, (h.entries ?? []).length]); }
  const ed = await neu.req("set", { id: enc("lamp_1"), component: "label", value: "the new table" });
  ok(ed.ok, "S6 the translated world takes edits from its owner", ed);
  void old; neu.close(); }

// ---- S8: clients that fold the log themselves: the cut at join, the log stream, no projection ----
{ ok(tool(["found", "meadow", "--owner", "Ann"]).code === 0, "S8 found a second world");
  const a = await client(srv.port, "meadow", "Ann", { replica: true });
  ok(a.snapshot?.state?.["@world"] && Number.isInteger(a.snapshot.seq) && Array.isArray(a.snapshot.mine), "S8 a log-folding client's snapshot carries the fold, its head and my undoable acts", Object.keys(a.snapshot ?? {}));
  await a.req("set", { id: "@world", component: "default-role", value: { role: "basic" } });   // meadow's newcomers play (R 10-21: a new world's build)
  const bv = await client(srv.port, "meadow", "Bob", { replica: true }); // Bob folds the log too: nobody reads the projection
  ok(bv.snapshot?.yourRights?.role === "basic", "S8 Bob arrives with the basic role", bv.snapshot?.yourRights);
  const r1 = await a.req("create", { id: "box", model: "test/table.glb", place: { at: [1, 1] } });
  ok((await a.req("set", { id: "@world", component: `roles:${bv.snapshot?.actor}`, value: { role: "builder" } })).ok, "S8 Ann makes Bob a builder");
  await tryUntil("Bob is told he is a builder", () => bv.of("your-rights").at(-1)?.rights?.role === "builder", { ms: 2000 });
  ok(bv.of("your-rights").at(-1)?.rights?.role === "builder", "S8 …and Bob is told at once (the authority's role, not v1's stranger default)", bv.of("your-rights").map((m) => m.rights?.role));
  { const g = await fetch(`http://127.0.0.1:${srv.port}/geom?world=meadow&id=${IDS.of("box")}`, { signal: AbortSignal.timeout(3000) });
    ok(g.status === 200, "S8 an HTTP reader of the world's view (/geom) sees a thing just made (the view is rebuilt for its reader, never stale)", g.status); }
  bv.close();
  ok(r1.ok && a.of("log").length >= 2 && a.of("log").every((m: any) => Array.isArray(m.entries) && m.entries.every((e: any) => typeof e.kind === "string" && typeof (e.verb ?? e.op) === "string" && !("args" in e))), "S8 it gets the log stream, entries only", a.of("log").length);
  const c = makeReplica(); c.adopt(a.snapshot);
  for (const m of a.of("log")) c.ingest(m.entries, m.from);
  const disk = fold(readLog(fs.readFileSync(path.join(W4, "meadow", "world.jsonl"))));
  ok(digest(c.st) === digest(disk), "S8 its own fold of the stream = the log on disk (digest)");
  // a client that doesn't fold the log (an old page, an old agent build) is refused, with the reason, and isn't redialed (4005)
  const b = await client(srv.port, "meadow", "Bob");
  await tryUntil("the joiner that doesn't fold is closed", () => b.ws.readyState === 3, { ms: 2000, step: 50 });
  ok(!b.snapshot && /needs a client that folds its log/.test(b.of("error").at(-1)?.error ?? "") && b.ws.readyState === 3, "S8 a joiner that doesn't fold the log is refused, told why, and closed", [b.of("error").at(-1), b.ws.readyState]);
  const r2 = await a.req("set", { id: "box", component: "label", value: "after the refusal" });
  const sentLive = await tryUntil("Ann is sent the label's entry", () => a.of("log").some((m: any) => JSON.stringify(m.entries).includes("after the refusal")), { ms: 3000, step: 20 });   // G6-123: asserted below
  ok(r2.ok && !!sentLive && a.of("log").every((m: any) => Array.isArray(m.entries) && m.entries.every((e: any) => typeof e.kind === "string" && typeof (e.verb ?? e.op) === "string" && !("args" in e))), "S8 …and the world carries on, still sending only entries", a.of("log").length);
  ok(a.snapshot.mine.length === 0 && (await client(srv.port, "meadow", "Ann", { replica: true })).snapshot.mine.includes(r2.act), "S8 a rejoin's undo stack holds my acts (Ctrl+Z survives a reload)");
  a.close(); }
// ---- SP: physics at the server: who holds what is sent to everyone; a joiner's cut carries it and the sim;
// a person who leaves while holding something drops it into the world ----
{ ok(tool(["found", "pitch", "--owner", "Ann"]).code === 0, "SP found a physics world");
  const a = await client(srv.port, "pitch", "Ann", REPLICA);
  ok((await a.req("set", { id: "@world", component: "physics-engine", value: { engine: "eidosim@1.0.0" } })).ok, "SP Ann turns physics on");
  ok((await a.req("create", { id: "ball", model: "test/cup.glb", components: { physics: { kind: "dynamic", who: "basic" } }, place: { at: [0, 1] } })).ok, "SP a cup anyone may carry");
  const b = await client(srv.port, "pitch", "Bob", REPLICA); const B = b.snapshot?.actor;
  ok((await b.req("move", { to: [0, 0, 0.5] })).ok && (await b.req("grab", { id: "ball" })).ok, "SP Bob arrives and picks it up");
  await tryUntil("Ann is told Bob holds the ball", () => a.of("holds").at(-1)?.holds?.[IDS.of("ball")]?.by === B, { ms: 2000 });
  ok(a.of("holds").at(-1)?.holds?.[IDS.of("ball")]?.by === B, "SP1 everyone is told who holds it (holds: presence, never logged)", a.of("holds"));
  const c = await client(srv.port, "pitch", "Cy", REPLICA);
  ok(c.snapshot?.holds?.[IDS.of("ball")]?.by === B, "SP2 a joiner's cut says who holds what", c.snapshot?.holds);
  ok(c.snapshot?.physics?.spec?.engine === "eidosim@1.0.0" && c.snapshot.physics.sim?.epoch, "SP2 …and carries the sim where the authority's clock stands (a joiner folds later launches with it)", c.snapshot?.physics?.spec);
  // the hold record (grabbable, slice 3): which hand rides the same presence message, so every client draws it there
  ok((await b.req("grab", { id: "ball", hand: "left" })).ok, "SP5 Bob moves it to his left hand (presence: nothing logged)"); await tryUntil("Ann is told the ball is in Bob's left hand", () => a.of("holds").at(-1)?.holds?.[IDS.of("ball")]?.hand === "left", { ms: 2000 });
  ok(a.of("holds").at(-1)?.holds?.[IDS.of("ball")]?.hand === "left" && a.of("holds").at(-1)?.holds?.[IDS.of("ball")]?.by === B, "SP5 …and everyone is told which hand holds it", a.of("holds").at(-1));
  const n = a.of("log").length; b.close();
  await tryUntil("Bob's leaving drops the ball (a launch, and nobody holds it)", () => a.of("log").slice(n).flatMap((m) => m.entries).some((e) => e?.kind === "physics" && e.verb === "launch" && e.body?.id === IDS.of("ball")) && a.of("holds").at(-1)?.holds?.[IDS.of("ball")] === undefined, { ms: 2000 });
  // G6-125: a barrier, not the old 400 ms: Ann's own later say is a later log entry, so once she has it she has every entry before it
  ok((await a.req("say", { text: "sp3 barrier" })).ok, "(SP3) Ann speaks after the drop");
  const fenced = await tryUntil("Ann is sent her own later say", () => a.of("log").slice(n).flatMap((m) => m.entries).some((e) => e?.kind === "say" && e.body?.text === "sp3 barrier"), { ms: 2000, step: 20 });
  const launched = a.of("log").slice(n).flatMap((m) => m.entries).filter((e) => e?.kind === "physics" && e.verb === "launch" && e.body?.id === IDS.of("ball"));
  ok(!!fenced && launched.length === 1 && a.of("holds").at(-1)?.holds?.[IDS.of("ball")] === undefined, "SP3 Bob leaves holding it: it's dropped into the world (a launch), and nobody holds it", [launched.length, a.of("holds").at(-1)]);
  // wait until the authority has it at rest: the authority's clock is the wall clock made monotonic (server/live-host.ts), so a
  // wall clock that steps back (seen under load) stalls physics time for as long (never reorders it)
  let wr = null; await tryUntil("the authority has it at rest", async () => { wr = await a.req("wait", {}); return !Object.keys(wr?.inFlight ?? {}).length; }, { ms: 10_000, step: 500 });
  let k = null; await tryUntil("Cy's fold agrees with the authority's rest", () => (k = heldBy(c))?.sim?.checks?.agree >= 1, { ms: 4000, step: 100 }); // (the rest's log reaching Cy)
  const rest = fold(readLog(fs.readFileSync(path.join(W4, "pitch", "world.jsonl")))).entities[IDS.of("ball")].c.transform.pos;
  // (a tumbling engine may land a cube on its side, so its origin needn't be at y 0: the authority's word is "on ground")
  ok(wr?.cameToRest?.some((r: any) => r.id === IDS.of("ball") && r.on === "ground") && k?.sim?.checks?.agree >= 1 && !k.sim.checks.disagree.length, "SP4 it rests on the ground, and Cy's own fold (from his cut) agrees with the authority's rest", [rest, k?.sim?.checks, wr]);
  a.close(); c.close(); }
// ---- MR: a burst of requests is always answered (client-check HT): 30 label sets, each followed by the history re-read
// an editor sends, as fast as replies come back. Past the connection's message cap a request is still answered (refused
// 'rate'), never dropped silently for its client to time out on ----
{ const mk = await ann.req("create", { id: "burst", components: { mesh: { shape: "box", size: [1, 1, 1] } } });
  const answers: string[] = [];
  for (let k = 0; k < 30; k++) { const s1 = await ann.req("set", { id: "burst", component: "label", value: `b ${k}` }); const h = await ann.req("history", { id: "burst", limit: 20 });
    answers.push(s1.ok ? "ok" : s1.refused?.code, h.ok ? "ok" : h.refused?.code); }
  ok(mk.ok && answers.length === 60 && !answers.includes("timeout") && answers.every((x) => x === "ok" || x === "rate"), "MR1 30 sets and 30 history reads, back to back: 60 answers (run, or refused 'rate'), never silence", answers.join(" "));
  await pause("the next rows start in a fresh message window", 1100); }
await bye(ann, bob, vic, spec);
// ================= CB: the captioner bot (services/caption-bot/world.ts) through a real server: the authority's caption tool, the
// screen's captioners list, the server-stamped leg generation, a duplicate read as a receipt (CB-R) =================
{ const { WorldClient } = await import("../../services/caption-bot/world.ts");
  const own = await client(srv.port, "garden", "Ann", REPLICA);
  ok((await own.req("create", { id: "screen1", model: "test/table.glb", place: { at: [6, 6] } })).ok, "CB (setup) a screen");
  const logs: string[] = [];
  const bot = new WorldClient({ url: `ws://127.0.0.1:${srv.port}/ws`, token: "", world: "garden", actor: "Capper", screenId: IDS.of("screen1"), title: "the talk", paceMs: 50, ackTimeoutMs: 2000, deedRetryMs: 300, log: (m: string) => logs.push(m) });
  bot.connect();
  await tryUntil("the bot knows its identity", () => bot.you, { ms: 3000, step: 50 });
  bot.caption({ t0: 0, t1: 1, text: "before the list" } as any);
  await tryUntil("the bot holds its line", () => logs.some((l) => /held/.test(l)), { ms: 3000, step: 20 });
  ok(bot.acked === 0 && bot.pendingCount === 1 && logs.some((l) => /held/.test(l)), "CB a bot that isn't one of the screen's captioners writes nothing; its line is held, not dropped", logs.slice(-3));
  ok((await own.req("set", { id: "screen1", component: "captioners", value: { ids: [bot.you] } })).ok, "CB the screen's owner lists the bot's identity", bot.you);
  await tryUntil("the bot's held lines are written", () => !bot.pendingCount, { ms: 4000, step: 100 });
  bot.caption({ t0: 1, t1: 2, text: "and after" } as any);
  await tryUntil("the bot's held lines are written", () => !bot.pendingCount, { ms: 4000, step: 100 });
  // G6-126: the bot's queue empties at its receipts; the owner's socket may not have the log yet: wait on what she holds
  await tryUntil("the owner holds both lines", () => heldBy(own)?.view()?.entities?.[IDS.of("screen1")]?.captions?.n === 2, { ms: 4000, step: 20 });
  const bag = heldBy(own)?.view()?.entities?.[IDS.of("screen1")]?.captions;
  ok(bot.acked === 2 && bag?.n === 2 && bag?.line?.text === "and after" && bag.title === "the talk" && bag.gen > 0, "CB once listed, the held line and the next land in order; the bag carries the server-stamped leg generation", [bot.acked, bag]);
  const forged = await own.req("caption", { id: "screen1", session: bag?.session, n: 9, t0: 2, t1: 3, text: "x", gen: 999999999999 });
  ok(!forged.ok && /newer leg/.test(forged.refused?.reason ?? "") && heldBy(own)?.view()?.entities?.[IDS.of("screen1")]?.captions?.gen < 999999999999, "CB a client's own gen is ignored: the server stamps its connection's (the owner's older leg is refused as superseded, however large a gen she sends)", [forged.refused, heldBy(own)?.view()?.entities?.[IDS.of("screen1")]?.captions?.gen]);
  // CB-R (G4-168): a line that landed but whose receipt was lost is resent; the door refuses the duplicate (at or below its
  // high-water), and the bot reads that refusal as the receipt: acked once, written once
  { const ws = bot.ws, real = ws.onmessage; let lost = 0;
    // (#376 review 13) the first caption receipt is lost whichever send it answers: under load it can come back after the
    // bot's 2 s ack timer has already resent (a new inflightId), and that receipt must still be the one lost
    ws.onmessage = (ev: any) => { const m = JSON.parse(String(ev.data)); if (!lost && m.type === "reply" && m.verb === "caption" && m.reply?.ok) { lost++; return; } return real.call(ws, ev); };
    const a0 = bot.acked, n0 = logs.length;
    bot.caption({ t0: 2, t1: 3, text: "a lost receipt" } as any);
    await tryUntil("the resend's dedupe is read as the receipt", () => bot.acked === a0 + 1 && !bot.pendingCount, { ms: 8000, step: 50 });
    ws.onmessage = real;
    const L = readLog(fs.readFileSync(path.join(W4, "garden", "world.jsonl"))).filter((e: any) => e.kind === "request" && e.verb === "caption");
    const wrote = L.filter((e: any) => !e.body?.refused && e.body?.args?.text === "a lost receipt").length, dup = L.at(-1);
    ok(lost === 1 && bot.acked === a0 + 1 && !bot.pendingCount && logs.slice(n0).some((l) => /no receipt .* resending/.test(l)) && wrote === 1 && L.filter((e: any) => e.body?.args?.text === "a lost receipt").length === 1,
      "CB-R a resent line that had already landed: the door refuses the duplicate, the bot reads that as its receipt (acked once), and the line is written once",
      { lost, acked: bot.acked - a0, pending: bot.pendingCount, wrote, last: dup?.body, said: logs.slice(n0) }); }
  bot.close(); await bye(own); }

// ================= S7: joining never founds a world (security review 10-06 H3) =================
{ const ghost = await client(srv.port, "nobodyhome", "Ann", REPLICA);
  ok(!ghost.snapshot && ghost.of("error").some((m) => m.code === "world-unavailable" && /No accessible world named nobodyhome\./.test(m.error)) && !fs.existsSync(path.join(W4, "nobodyhome")),
    "S7 joining a world name that doesn't exist is refused, and nothing is created on disk", [ghost.msgs.map((m) => m.type), fs.existsSync(path.join(W4, "nobodyhome"))]);
  ghost.close(); }

srv.proc.kill();

// ================= SH: chat history pages back through the whole log, across a restart (not only the 40-line chat
// window heard since load) =================
{ const lines = 50; const w = path.join(W4, "garden");
  const N0 = readLog(fs.readFileSync(path.join(w, "world.jsonl"))).filter((e) => e.kind === "say").length;
  const srvA = await startServer(ENGINE, W4, OPT, "sh");
  { const boot = fs.readFileSync(srvA.log, "utf8");   // the boot sweep TELLS the operator about the old worlds left on disk by S6 (owner 10-15)
    ok(boot.includes(`[boot] old-format world "oldtown" (oldtown/log.jsonl) is NOT being served.`) && boot.includes(`WORLDS_DIR=${shellWord(W4)} bun tools/world.ts translate oldtown --no-founder-key --approved <the report hash the dry run printed> --operator-only-no-owner`)
      && boot.includes(`[boot] old-format world "prenamed" (prenamed/world.jsonl) is NOT being served.`) && /\[boot\] 2 world\(s\) need translating — see above/.test(boot) && !/"hollow"/.test(boot),
      "SH0 at boot the operator is told, per old world, that it isn't served and the exact command (this WORLDS_DIR), and how many", boot.split("\n").filter((l) => /old-format|need translating|translate /.test(l))); }
  const t = await client(srvA.port, "garden", "Ann", REPLICA);
  // only the say rate's refusal is retried, and not forever: retrying any refusal would hang the suite on a server that stopped answering
  let said = 0, stuck: any = null;
  for (let i = 0; i < lines && !stuck; i++) {
    const r = await tryUntil(`say "line ${i}" gets past the say rate (20 in 10 s)`, async () => { const r = await t.req("say", { text: `line ${i}` }); return r.ok || r.refused?.code !== "rate" ? r : null; }, { ms: 30_000, step: 1100 });
    if (r?.ok) said++; else stuck = { line: i, refused: r?.refused ?? "still rate-refused after 30 s" };
  }
  ok(!stuck, `SH (setup) the ${lines} lines are said: a rate refusal waits out its window, anything else stops here and is named`, stuck);
  t.close(); srvA.proc.kill(); await srvA.proc.exited;
  const srvB = await startServer(ENGINE, W4, OPT, "sh2");   // a restart: only what's on disk
  // speech is arrival-only (R 10-18): the master log keeps every say; an admin (Ann owns garden) pages back through all of
  // it, anyone else reads back only what was said since they arrived
  const pager = (r: any) => (before?: number, verbs: string[] | null = ["say"]) => new Promise<any>((res) => { const id = `h${Math.random()}`; const on = (ev: any) => { const m = JSON.parse(String(ev.data)); if (m.type === "history" && m.reqId === id) { r.ws.removeEventListener("message", on); res(m); } };
    r.ws.addEventListener("message", on); r.send({ type: "history", reqId: id, limit: 25, ...(verbs ? { verbs } : {}), ...(before !== undefined ? { before } : {}) }); });
  const all = async (r: any) => { const page = pager(r); const got: any[] = []; let p = await page(); got.unshift(...p.entries); let guard = 0;
    while (p.hasMore && guard++ < 20) { p = await page(p.oldestSeq); got.unshift(...p.entries); } return { got, last: p }; };
  const r = await client(srvB.port, "garden", "Ann", REPLICA);
  { const { got, last: p } = await all(r); const texts = got.map((e) => e.args?.text);
    ok(got.length === N0 + lines && texts.slice(N0).every((x, i) => x === `line ${i}`) && !p.hasMore,
      "SH1 after a restart, an admin (the owner) paging back with history reaches every chat line ever said here, in order, and says when it's done", [got.length, N0 + lines, texts.slice(0, 3), p.hasMore]);
    ok(p.floored === false, "SH1b …and the admin's last page says it has no floor: it is the log's beginning (G3-028)", p.floored); }
  ok(r.snapshot?.chat?.chatTotal === N0 + lines && JSON.stringify(r.snapshot?.chat?.recentChat) === "[]", "SH2 the owner's join: no line replayed, and chatTotal counts every line the master log holds (not the ones since load)", [r.snapshot?.chat?.chatTotal, N0 + lines, r.snapshot?.chat?.recentChat?.length]);
  const bob = await client(srvB.port, "garden", "Bob", REPLICA);
  ok(JSON.stringify(bob.snapshot?.chat?.recentChat) === "[]" && bob.snapshot?.chat?.chatTotal === 0, "SH3 a non-admin's join carries no say from before it arrived (no backscroll) and no count of them", [bob.snapshot?.chat?.recentChat?.length, bob.snapshot?.chat?.chatTotal]);
  { const { got, last } = await all(bob); const unf = await pager(bob)(undefined, null);
    ok(got.length === 0 && unf.entries.length === 0, "SH4 a non-admin's history page (filtered by say, or not) holds no line said before it arrived", [got.length, unf.entries.length, got.slice(0, 2)]);
    ok(last.floored === true && !last.hasMore, "SH4b …and its last page is marked floored: the walk stopped at its arrival, not at the log's beginning (G3-028)", [last.floored, last.hasMore]); }
  { const hb = await bob.req("history", { verbs: ["say"], limit: 200 }); const ha = await r.req("history", { verbs: ["say"], limit: 200 });
    const hbAll = await bob.req("history", { limit: 200 }); const hbSet = await bob.req("history", { verbs: ["set"], limit: 200 });
    ok(hb.ok && (hb.entries ?? []).length === 0 && !(hbAll.entries ?? []).some((e: any) => e.kind === "say") && (ha.entries ?? []).filter((e: any) => e.kind === "say").length === Math.min(200, N0 + lines)
      && hb.floored === true && hbAll.floored === true && hbSet.floored !== true && ha.floored !== true,
      "SH5 the authority's history request: a non-admin reads no say body from before it arrived (by verbs or not) and gets floored: true when says are in scope; the owner reads them all without floored", [(hb.entries ?? []).length, (hbAll.entries ?? []).filter((e: any) => e.kind === "say").length, (ha.entries ?? []).length, hb.floored, hbAll.floored, hbSet.floored, ha.floored]); }
  ok((await r.req("say", { text: "after bob came" })).ok, "SH6 (Ann speaks once Bob is here)");
  const heardLive = await tryUntil("Bob is sent Ann's line", () => bob.of("log").some((m: any) => (m.entries ?? []).some((e: any) => e.kind === "say" && e.body?.text === "after bob came")), { ms: 3000, step: 50 });   // G6-123: asserted below
  { const { got } = await all(bob); const hb = await bob.req("history", { verbs: ["say"] });
    ok(!!heardLive && got.map((e) => e.args?.text).join("|") === "after bob came" && (hb.entries ?? []).map((e: any) => e.body?.text).join("|") === "after bob came",
      "SH6 what was said while Bob was present reaches him live and reads back in his history (both routes), and nothing older", [got.map((e) => e.args?.text), (hb.entries ?? []).map((e: any) => e.body?.text)]); }
  ok((await r.req("say", { text: "and again" })).ok, "SH7 (Ann speaks a second time)");
  await tryUntil("Bob is sent the second line", () => bob.of("log").some((m: any) => (m.entries ?? []).some((e: any) => e.kind === "say" && e.body?.text === "and again")), { ms: 3000, step: 50 });
  { const first = await pager(bob)(undefined); const one = await new Promise<any>((res) => { const id = `h${Math.random()}`; const on = (ev: any) => { const m = JSON.parse(String(ev.data)); if (m.type === "history" && m.reqId === id) { bob.ws.removeEventListener("message", on); res(m); } };
      bob.ws.addEventListener("message", on); bob.send({ type: "history", reqId: id, limit: 1, verbs: ["say"] }); });
    const own = await pager(r)(undefined);
    ok(first.entries.length === 2 && first.floored === true && one.entries.length === 1 && one.hasMore === true && one.floored === true && own.floored === false,
      "SH7 every history page says whether its reader has an arrival floor: Bob's full page and his page cut at one line both say floored, the owner's says not (G3-028)",
      [first.entries.length, first.floored, one.entries.length, one.hasMore, one.floored, own.floored]); }
  { const bob2 = await client(srvB.port, "garden", "Bob", { ...REPLICA, surface: "chat" }); const c = bob2.snapshot?.chat;   // a second leg: a world-surface join would take over the first
    ok(c?.chatTotal === 2 && c?.floored === true && JSON.stringify(c?.recentChat) === "[]" && r.snapshot?.chat?.floored === false,
      "SH8 a floored join counts only the speech its reader can page back to: Bob's second leg (a chat surface) counts the 2 lines since his first arrived, not the log's, and says floored; the owner's join says not (a resident's welcome note promised lines the floor refused)",
      [c?.chatTotal, c?.floored, N0 + lines, r.snapshot?.chat?.floored]);
    bob2.close(); }
  bob.close(); r.close(); srvB.proc.kill(); }

// ================= SK: the server is killed while someone holds a thing (no clean close: no leave, no drop) =================
// The live server keeps presence in memory, so the hold is gone after a restart, but in a world that runs physics the
// grab's `lift` took the thing out of the engine, and nothing settles it: it would stay a ghost (no body, no collider)
// until someone moved it. At load, the authority settles what the log still has lifted with nobody holding it, as leave does
// (door return-held: where the log last had it; a grabbable that returns goes home).
{ ok(tool(["found", "crash", "--owner", "Ann"]).code === 0, "SK found a physics world");
  const srvA = await startServer(ENGINE, W4, OPT, "sk");
  const a = await client(srvA.port, "crash", "Ann", REPLICA);
  await a.req("set", { id: "@world", component: "physics-engine", value: { engine: "eidosim@1.0.0" } });
  await a.req("create", { id: "ball", model: "test/cup.glb", components: { physics: { kind: "dynamic", who: "basic" } }, place: { at: [0, 1] } });
  await a.req("create", { id: "torch", model: "test/cup.glb", components: { physics: { kind: "dynamic" }, grabbable: { who: "basic", release: "return" } }, place: { at: [0.4, 1] } });
  const b = await client(srvA.port, "crash", "Bob", REPLICA);
  await b.req("move", { to: [0, 0, 0.5] }); const g1 = await b.req("grab", { id: "ball" }); const g2 = await b.req("grab", { id: "torch" });
  ok(g1.ok && g2.ok, "SK Bob holds the ball and the torch", [g1.refused, g2.refused]);
  await b.req("move", { to: [0, 0, 2] });   // presence, not logged (recorded: false): saved before its reply
  const dee = await client(srvA.port, "crash", "Dee", REPLICA); dee.send({ type: "pose", pose: { p: [0, 0, 1], yaw: 0, speed: 0, clip: "idle" } }); await dee.req("help"); dee.close();
  const slept = () => { try { return Object.values(JSON.parse(fs.readFileSync(path.join(W4, "crash", "poses.json"), "utf8"))) as any[]; } catch { return []; } };
  for (let i = 0; i < 50 && !slept().length; i++) await pause("Dee's place is saved", 100);
  ok(slept().length === 1 && Array.isArray(slept()[0]?.p), "SK0 where somebody stood as they left is on disk by the next tick, with no clean stop", slept());
  srvA.proc.kill(9); await srvA.proc.exited; a.ws.close(); b.ws.close();   // SIGKILL: no leave, no drop, no clean close
  const before = readLog(fs.readFileSync(path.join(W4, "crash", "world.jsonl"))).length;
  const srvB = await startServer(ENGINE, W4, OPT, "sk2");
  const c = await client(srvB.port, "crash", "Cy", REPLICA);   // the load's settling is logged before this join's snapshot
  const L = readLog(fs.readFileSync(path.join(W4, "crash", "world.jsonl")));
  const after = L.slice(before).map((e) => `${e.actor === "system" ? "system" : "?"}:${e.kind}:${e.verb ?? e.op}${e.body?.id ? `:${e.body.id}` : ""}`);
  const k = heldBy(c); const bodies = Object.keys(k?.sim?.sim?.statics ?? {});   // a thing at rest is a static in the engine (shared/sim.js)
  ok(after.includes(`system:request:return-held:${IDS.of("ball")}`) && after.includes(`system:request:return-home:${IDS.of("torch")}`), "SK1 after the restart, the authority settled both: the ball where the log had it (return-held), the torch home (release: return)", after);
  ok(!Object.keys(c.snapshot?.holds ?? {}).length && bodies.includes(IDS.of("ball")) && bodies.includes(IDS.of("torch")), "SK2 …nobody holds them, and a joiner's engine has them back (colliders again)", [c.snapshot?.holds, bodies]);
  c.close(); srvB.proc.kill(); }

// (#376 review 15) every server stopped and exited first: a log read right after kill() can miss what it was still writing.
// One already told to stop is only waited for: the server takes a second SIGTERM as "exit now", skipping its shutdown
for (const p of procs) if (!p.signalled) try { p.kill(); } catch {}
// bounded (cold read): a server that doesn't exit is named in S*'s row, never waited for until the suite's own cap
const stuck: string[] = [];
await Promise.all(procs.map((p, i) => Promise.race([p.exited, pause(`${started[i]?.tag} exits`, 15_000 * WAIT_SCALE).then(() => { stuck.push(started[i]?.tag ?? `#${i}`); })])));
sReached = true;
ok(started.length >= 5 && !serverFailures().length && !stuck.length, `S* none of the ${started.length} servers this suite started logged a server-side failure (and each exited)`, { failures: serverFailures().slice(0, 5), stuck });
done();
