// gate: timeout=420 also=mutants:"--mutants"
// test/protocol/perceive-check.ts — perception on the wire (PROTOCOL §7, Perception and inspection; server/sight.ts).
// Against a real server: scratch port, scratch WORLDS_DIR, TRUST_NAMES. Ann owns the world (she inspects); Vic holds the
// basic role (he doesn't). usage: bun test/protocol/perceive-check.ts [--mutants]
//   WB1 one batch makes a visible door (with a script, a drawn draft and a look-at aimed at the trigger), a hidden trigger,
//       a switched-off lamp and an unknown @world component: nothing Vic is sent (his join snapshot, the live log, a later
//       joiner's snapshot) names the trigger, the lamp, the @world secret, or the door's script, not even its slot; his
//       replica folds the door with the draft and without the look-at
//   WB2 filtering changes nothing stored: the log's chain heads all verify, and Ann's stream is the stored entries
//   WB3 a hidden floor reaches Vic's agent as a proxy his body stands on, which his look and hierarchy never show; a hidden
//       prop with its collider off isn't sent at all
//   WB4 a burst of hidden flips sends Vic at most one fresh cut per frame, and the last one is the world as it ends
//   WB5 rights change what a connection may perceive: made a builder, Vic is sent a fresh cut with the trigger in it;
//       made basic again, what changes on the trigger right after isn't sent to him, and his next cut leaves it out
//   WB6 the /geom route answers Vic with what he may perceive only, a seen thing without its inspection components
//   WB7 frames beside the log (holds, a builder's drag, the join's model files) name only what the log would
//   WB8 a hidden thing's script speaks as @world's own (script:@world), and a bare undo's refusal names no one; a scripted use answers and logs without how it ran; a say beside a
//       hidden change goes out without it
//   WB9 a spectator, a connection with no identity yet, and a world without proximity speech, are filtered like everyone else
//   WB10 until a connection's fresh cut goes, it is sent only says: the write that shows a hidden thing and relabels it
//       reaches Vic in his cut, not on the log before it
//   WB11 the body-inbox frame a server pushes a viewer without inspect is the inbox verb's projection (a hidden thing's script is script:@world)
//   WB12 the debug frame's scripts roster, a script's log, others' debug lines and its own from before a demotion aren't
//        told a viewer without inspect
//   WB13 a person's pose names no thing a viewer without inspect can't perceive (a seat, a held thing pressed use on, a
//        climbed route), in the frame broadcast and in a late joiner's `present`; a thing they can see is still named
//   WB14 a hidden private booth a viewer without inspect stands in is "this space" in their speech-state (its privacy
//        notice still goes), never its label; the owner standing there is told its label
//   WB15 a video-offer on a screen a viewer without inspect doesn't perceive (a hidden proxy, one hidden after they saw
//        it) is answered byte for byte as an id that isn't there (no-video); a session closes when its screen is hidden,
//        as one whose video came down, and so does an offer whose screen is hidden while it connects; the owner's
//        offer on the hidden screen is answered
//   WB16 (no server) a physics entry, a proxy whose simulation stops reading a collider or mesh, a keyed motion and a
//        water-exclusion's bodies all go through the one projection (perceive.js wireValue, entryFor, flipsBetween)
//   WB17 (no server) the join snapshot's physics (lifted, launched, the sim's statics, boxes and contacts) too (physicsFor)
//   WB18 (#161) read-only `see` view wire-byte leak test: every raw byte a basic client receives in read-only mode matches
//        what an agent's `look` sees — flat alphabetical list, zero transforms, zero raw components, zero history, zero
//        parent/child nesting, zero hidden/proxy/disabled ids (byte-identical miss vs hidden/proxy/disabled), zero secret actions
// @ts-nocheck
import fs from "node:fs";
import path from "node:path";
import { ENGINE, scratch } from "../gate/common.ts";
import { tryUntil, pause } from "../gate/wait.ts";
import { suite } from "../gate/suite.ts";
import { runMutants, mutantTree } from "../gate/mutants.ts";
import { startServer } from "../harness/harness.ts";
import { helloOf } from "../../shared/protocol/hello.js";

const argv = process.argv.slice(2), opt = (k) => { const i = argv.indexOf(`--${k}`); return i >= 0 ? argv[i + 1] : null; };
// [name, file, find, replace, rows it must turn red]: the wrong edit each row exists to catch
const MUTANTS = [
  ["the log sent to everyone as it is", "server/world.ts", "this.speechGate.broadcastEntries(from, entries, names, this.sight.prepare(entries))", "this.speechGate.broadcastEntries(from, entries, names)", ["WB1"]],
  ["the join snapshot sent whole", "server/server.ts", "...w.sight.snapshotFor(c, w.log.clientSnapshot(actorIdOf(c))),", "...w.log.clientSnapshot(actorIdOf(c)),", ["WB1"]],
  ["others' request bodies sent as they are", "shared/protocol/perceive.js", ": { ...e, body: { commitment: bodyCommitment(e.body) } };", ": e;", ["WB1"]],
  ["an inspection component sent to a viewer of the thing", "shared/protocol/perceive.js", "  : perceivedComp(id, k) || !!simOf(k));", "  : true);", ["WB1"]],
  ["an unknown or namespaced component is perception", "shared/protocol/perceive.js", "  return isNamespaced(k) && Object.hasOwn(DRAWN, baseOf(k));", "  return true;", ["WB1"]],
  ["a draft the client draws withheld", "shared/drafts.js", "  'antra/instances': 'client/lib/realize/instances-draft.js:38 (its copies are drawn)',\n", "", ["WB1"]],
  ["a value's reference to a hidden thing kept", "shared/protocol/perceive.js", "if (kind === \"seen\" && perceivedComp(id, k)) return perceivedValue(k, v, sees);", "if (kind === \"seen\" && perceivedComp(id, k)) return v;", ["WB1"]],
  ["an inspector's stream filtered too", "server/sight.ts", "      if (all) return wired;", "      if (false) return wired;", ["WB2"]],
  ["no proxies: a hidden thing is never sent", "shared/protocol/perceive.js", "    if (offOf(st, id) || !simActive(c).length) continue;", "    continue;", ["WB3"]],
  ["a hidden thing with its collider off is a proxy", "shared/protocol/perceive.js", " && !(isObj(c.collider) && c.collider.enabled === false)) on.push(", ") on.push(", ["WB3"]],
  ["the agent's look lists what it can't perceive", "mcpl/agent-senses.ts", " && !this.a.isPart(e.id) && this.a.seesThing(e.id));", " && !this.a.isPart(e.id));", ["WB3"]],
  ["the agent's hierarchy lists what it can't perceive", "mcpl/tools.ts", "const ents = ([...ag.entities.values()] as any[]).filter((e) => ag.seesThing(e.id));", "const ents = ([...ag.entities.values()] as any[]);", ["WB3"]],
  ["a fresh cut per flip, not per frame", "server/sight.ts", "    this.timer ??= setTimeout(() => this.flush(), VIEW_MS);", "    queueMicrotask(() => { this.owed.add(c); this.flush(); });", ["WB4"]],
  ["a flip never sends a fresh cut", "server/sight.ts", "      if (flipsBetween(before, after).length) for (const c of this.w.clients) if (c.sightAll === false) this.owe(c);", "", ["WB4"]],
  ["a rights change sends no fresh cut", "server/sight.ts", "      else if (all !== c.sightAll) { this.owe(c); return saysOnly(); }", "      else if (all !== c.sightAll) return saysOnly();", ["WB5"]],
  ["the right a connection had at its last cut decides", "server/sight.ts", "      if (this.owed.has(c)) return saysOnly();\n      const all = this.inspects(c);", "      const all = c.sightAll ?? this.inspects(c);", ["WB5"]],
  ["/geom answers everyone with everything", "server/routes.ts", "const view = all ? w.state : viewState(perceivedState(w.log.live.state()));", "const view = w.state;", ["WB6"]],
  ["a delete of a thing never sent is sent", "shared/protocol/perceive.js", "    if (o.op === \"delete\" && o.comp === undefined) { if (before(id)) keep(i, raw[i]); return; }", "    if (o.op === \"delete\" && o.comp === undefined) { keep(i, raw[i]); return; }", ["WB1"]],
  ["every component of a proxy is sent", "shared/protocol/perceive.js", "(kind === \"proxy\" ? PLACES.has(baseOf(k)) || (c ? simActive(c).includes(k) : !!simOf(k))", "(kind === \"proxy\" ? true", ["WB3"]],
  ["a debug line written while its reader inspected told after a demotion", "server/messages.ts", " && e.inspects === false", "", ["WB12"]],
  ["the join snapshot's physics spread as it is", "server/sight.ts", "const physics = physicsFor(ph,", "const physics = ph; void (physicsFor, ph,", ["WB17"]],
  ["a flight's thrower told as stored in the join snapshot", "shared/protocol/perceive.js", "...(l.by !== undefined ? { by: who(l.by) } : {})", "...(l.by !== undefined ? { by: l.by } : {})", ["WB17"]],
  ["the snapshot's statics told whole", "shared/protocol/perceive.js", "statics = things(sim.statics),", "statics = sim.statics,", ["WB17"]],
  ["a physics entry names a thing the viewer gets nothing of", "shared/protocol/perceive.js", "    if (typeof b.id === \"string\" && !after(b.id) && !before(b.id)) return { ...e, body: {} };\n", "", ["WB16"]],
  ["a physics entry names who handled it as stored", "shared/protocol/perceive.js", "const h = Array.isArray(b.handled) ? b.handled.map((a) => actorSeen(a, seen)) : null;", "const h = null;", ["WB16"]],
  ["a proxy's simulated set changing is no flip", "shared/protocol/perceive.js", "(before.get(id) !== k || (k === \"proxy\" && before.sims?.get(id) !== after.sims?.get(id)))", "before.get(id) !== k", ["WB16"]],
  ["a keyed motion doesn't place a proxy", "shared/protocol/perceive.js", "PLACES.has(baseOf(k))", "PLACES.has(k)", ["WB16"]],
  ["a simulated component's references sent as stored", "shared/protocol/perceive.js", "return pv === REDACTED || !refsOf(k, pv).some((r) => !gets(r.id)) ? pv :", "return true ? pv :", ["WB16"]],
  ["a proxy's components go whole", "shared/protocol/perceive.js", "const proxyValue = (k, v) => (Object.hasOwn(PROXY_FIELDS, k) &&", "const proxyValue = (k, v) => (false &&", ["WB3"]],
  ["holds sent to everyone", "server/world.ts", "const m = this.sight.frameFor(c, msg);", "const m = msg;", ["WB7"]],
  ["the join's holds sent whole", "server/sight.ts", ", ...(snap.holds ? { holds: this.holdsFor(c, snap.holds) } : {}) };", " };", ["WB7"]],
  ["the join's model files read from the whole world", "server/server.ts", "const libs = modelsOf(state);", "const libs = new Set<string>(Object.values(w.state.entities).map((e: any) => e.model).filter(Boolean));", ["WB7"]],
  ["a thing hidden in your hand drops out of your holds", "server/sight.ts", "sees(id) || (!!c.actorId && h?.by === c.actorId)", "sees(id)", ["WB7"]],
  ["a hidden thing's script named by its id", "shared/protocol/perceive.js", "  if (who !== e.actor) e = { ...e, actor: who };\n", "", ["WB8"]],
  ["chat history names a hidden thing's script", "server/messages.ts", "entries: c.world.sight.chatFor(c, r.entries) }", "}", ["WB8"]],
  ["a use's script run told", "shared/protocol/perceive.js", "  script: NO,", "  script: W,", ["WB8"]],
  ["a say goes out as stored beside a filtered write", "server/speech-gate.ts", "          runEntries.push(mine[i]);   // as this connection", "          runEntries.push(wired[i]);   // as this connection", ["WB8"]],
  ["a write carrying a say sends raw entries", "server/speech-gate.ts", "        } else {\n          if (runStart < 0) runStart = seq;\n          runEntries.push(mine[i]);", "        } else {\n          if (runStart < 0) runStart = seq;\n          runEntries.push(wired[i]);", ["WB8"]],
  ["an owed connection is sent the log before its cut", "server/sight.ts", "      if (this.owed.has(c)) return saysOnly();\n      const all = this.inspects(c);", "      const all = this.inspects(c);", ["WB10"]],
  ["a hidden thing's script told as a name of its own", "shared/protocol/perceive.js", "!sees(actor.slice(7)) ? WORLD_SCRIPT : actor);", "!sees(actor.slice(7)) ? \"world\" : actor);", ["WB8"]],
  ["a world without proximity speech gets the raw log", "server/speech-gate.ts", "        if (mine !== wired) { this.sendRuns(c, from, entries, mine, allNames); continue; }", "", ["WB9"]],
  ["a connection with no identity inspects", "server/sight.ts", "  inspects(c: Client): boolean { return !!c.actorId && inspects(", "  inspects(c: Client): boolean { return !c.actorId || inspects(", ["WB9"]],
  ["the body-inbox frame sent raw", "server/worldlog.ts", "messages: inboxSeen(this.live, who, fresh) }", "messages: fresh }", ["WB11"]],
  ["the debug frame's scripts roster told to everyone", "server/messages.ts", "events: (all ? c.world.scripts.list() : []).map(", "events: c.world.scripts.list().map(", ["WB12"]],
  ["a script's debug log told to everyone", "server/messages.ts", "const b = all ? c.world.scripts.inspect(", "const b = true ? c.world.scripts.inspect(", ["WB12"]],
  ["others' debug lines told to everyone", "server/messages.ts", " && (all || (!!c.actorId && e.actor === c.actorId && e.inspects === false)))", ")", ["WB12"]],
  ["the frame broadcast's poses sent as they are", "server/server.ts", "c.ws.send(seen !== data && !w.sight.inspects(c) ? seen : data);", "c.ws.send(data);", ["WB13"]],
  ["the join's present poses sent as they are", "server/server.ts", "pose: w.sight.poseFor(c, settledPose(o.lastPose)),", "pose: settledPose(o.lastPose),", ["WB13"]],
  ["a booth's label told to a listener who doesn't perceive it", "server/speech-gate.ts", "const named = (v: any) => (v && this.w.sight && !this.w.sight.perceives(c, v.id) ?", "const named = (v: any) => (false ?", ["WB14"]],
  ["a viewer is offered video of a screen it doesn't perceive", "server/videosources.ts", "  const v = perceives(c, c.world, msg.id) ? videoOf(c.world, msg.id) : undefined;", "  const v = videoOf(c.world, msg.id);", ["WB15"]],
  ["a session outlives its screen being hidden", "server/videosources.ts", "boundOf(s.world, s.entity) !== s.bound || !perceives(s.client, s.world, s.entity)) await", "boundOf(s.world, s.entity) !== s.bound) await", ["WB15"]],
  ["an offer whose screen is hidden while it connects is answered", "server/videosources.ts", "boundOf(world, msg.id) !== bound || !perceives(c, world, msg.id) ||", "boundOf(world, msg.id) !== bound ||", ["WB15"]],
  ["WB18 see leaks transforms on the wire", "shared/protocol/authority/reads.js", "    level: lvl,\n    ...(desc ? { description: desc } : {}),", "    level: lvl,\n    at: e.c.transform?.pos,\n    ...(desc ? { description: desc } : {}),", ["WB18"]],
  ["WB18 see leaks raw components on the wire", "shared/protocol/authority/reads.js", "    level: lvl,\n    ...(desc ? { description: desc } : {}),", "    level: lvl,\n    components: e.c,\n    ...(desc ? { description: desc } : {}),", ["WB18"]],
  ["WB18 see leaks history/born provenance on the wire", "shared/protocol/authority/reads.js", "    level: lvl,\n    ...(desc ? { description: desc } : {}),", "    level: lvl,\n    born: e.born,\n    ...(desc ? { description: desc } : {}),", ["WB18"]],
  ["WB18 see leaks parent/child nesting on the wire", "shared/protocol/authority/reads.js", "    level: lvl,\n    ...(desc ? { description: desc } : {}),", "    level: lvl,\n    ...(e.c.parent ? { in: e.c.parent.to } : {}),\n    ...(desc ? { description: desc } : {}),", ["WB18"]],
  ["WB18 see skips perceivedRecord projection (leaks secret actions)", "shared/protocol/authority/reads.js", "    const seenSt = seenAround(st, told);", "    const seenSt = st;", ["WB18"]],
  ["WB18 see ignores CTX.isAnon for anonymous guests", "shared/protocol/authority/reads.js", "  CTX.isAnon = (x) => w.kindOf?.(x) === \"anon\";", "  CTX.isAnon = () => false;", ["WB18"]],
  ["WB18 see coerces invalid msg.id into full list dump", "server/requestwire.ts", "    if (msg.id !== undefined && (typeof msg.id !== \"string\" || !msg.id.length || msg.id.length > LIMITS.ID_LEN)) {", "    if (false && (typeof msg.id !== \"string\" || !msg.id.length || msg.id.length > LIMITS.ID_LEN)) {", ["WB18"]],
  ["CONTROL (no-op: must stay green)", "server/sight.ts", "export const VIEW_MS = 66;", "export const VIEW_MS = 66;", []],
];
if (argv.includes("--mutants")) {
  await runMutants("perceive-check", MUTANTS, {
    tree: () => mutantTree("pmut", { copy: ["shared", "server", "mcpl", "test"], linkRest: true }),
    run: (tree, only) => { const r = Bun.spawnSync(["bun", path.join(tree, "test/protocol/perceive-check.ts"), ...(only ? ["--only", only.join(",")] : [])], { cwd: tree, env: { ...process.env, BUN_RUNTIME_TRANSPILER_CACHE_PATH: "0" } });
      return { code: r.exitCode ?? 1, out: r.stdout.toString() + r.stderr.toString() }; },
  });
  process.exit(0);
}
const ONLY = opt("only")?.split(",") ?? null; const runs = (...ids) => !ONLY || ids.some((x) => ONLY.includes(x));

const { WorldAgent } = await import(ENGINE + "/mcpl/agent.ts");
const { handleTool } = await import(ENGINE + "/mcpl/tools.ts");
const { makeReplica } = await import(ENGINE + "/shared/protocol/replica.js");
const { readLog, REDACTED } = await import(ENGINE + "/shared/protocol/fold.js");
const { chainStep } = await import(ENGINE + "/shared/protocol/authority/storage.js");
const { wireEntry } = await import(ENGINE + "/server/worldlog.ts");
const { VIEW_MS } = await import(ENGINE + "/server/sight.ts");

const root = scratch("perceive");
const { ok, done } = suite("perceive-check", { quiet: true, cap: 400 });
const W = path.join(root, "w"); fs.mkdirSync(W, { recursive: true });
const env = { ...process.env, WORLDS_DIR: W, OPT_DIR: path.join(root, "opt"), SKIP_OPT_SWEEP: "1", HOST: "127.0.0.1",
  BUN_RUNTIME_TRANSPILER_CACHE_PATH: "0", JOIN_TOKEN: "", SERVER_OPERATORS: "", TRUST_NAMES: "1", SESSIONS_PATH: path.join(root, "sessions.json") };
const r0 = Bun.spawnSync(["bun", "tools/world.ts", "found", "keep", "--owner", "Ann"], { cwd: ENGINE, env });
ok(r0.exitCode === 0, "(setup) found keep, Ann owns it", r0.stderr.toString().slice(-300));
// WB15: a WHEP appliance that answers every offer, and a registry admitting its screens' sources
// (/slow holds its answer until the row lets it go: the screen is hidden while that offer connects)
const SLOW = { hits: 0, go: null as Promise<void> | null };
const whep = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: async (req) => { if (new URL(req.url).pathname === "/slow") { SLOW.hits++; await SLOW.go; } return new Response("v=0\r\n", { status: 201, headers: { location: `http://127.0.0.1:${whep.port}/s/1`, "content-type": "application/sdp" } }); } });
process.on("exit", () => whep.stop(true));
{ const vs = path.join(root, "video-sources.json"); env.VIDEO_SOURCES = vs;
  fs.writeFileSync(vs, JSON.stringify({ sources: Object.fromEntries(["wb15-hid", "wb15-was", "wb15-seen"].map((id) => [id, { whep: `http://127.0.0.1:${whep.port}/whep` }]).concat([["wb15-slow", { whep: `http://127.0.0.1:${whep.port}/slow` }]])) })); }
const { port, proc, dead } = await startServer(env, root, { from: 9460 });
process.on("exit", () => { try { proc.kill(); } catch {} });
ok(!dead, "(setup) the server is up");

/** A connection that folds the log as a browser does (a replica), keeping every message it was sent. */
async function sock(name, extra = {}) {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`); const msgs = [], pending = new Map(), rep = makeReplica({ freeze: false });
  ws.onmessage = (ev) => { const m = JSON.parse(String(ev.data)); msgs.push(m);
    if (m.type === "snapshot" || m.type === "view") rep.adopt(m);
    if (m.type === "log") rep.ingest(m.entries ?? [], m.from ?? -1, m.names, m.after);
    if (m.type === "reply" && pending.has(m.id)) { pending.get(m.id)(m.reply); pending.delete(m.id); } };
  await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
  ws.send(JSON.stringify({ type: "join", hello: helloOf(), world: "keep", id: name, avatar: "", replica: true, ...extra }));
  await tryUntil(`${name}'s join is answered`, () => msgs.some((m) => m.type === "snapshot" || m.type === "error"), { ms: 4000, step: 25 });
  let n = 0;
  return { ws, msgs, rep, actor: msgs.find((m) => m.type === "snapshot")?.actor ?? null, text: (k = 0) => JSON.stringify(msgs.slice(k)), send: (m) => ws.send(JSON.stringify(m)),
    req: (verb, args = {}) => new Promise((resolve) => { const id = `q${++n}`; const t = setTimeout(() => { if (pending.delete(id)) resolve({ ok: false, timeout: true }); }, 6000);
      pending.set(id, (r) => { clearTimeout(t); resolve(r); }); ws.send(JSON.stringify({ type: "request", id, verb, args })); }),
    close: () => ws.close() };
}
const tf = (pos) => ({ pos, q: [0, 0, 0, 1], scale: [1, 1, 1] });
const settled = (s, k, ms = 1500) => tryUntil("the log reaches this connection", () => s.rep.seq >= k, { ms, step: 20 }).then(() => true, () => false);

const ann = await sock("Ann");
ok(!!ann.actor, "(setup) Ann joins");
// a world founded since 10-21 lets newcomers build: make it a game world, where newcomers play
const dr = await ann.req("set", { id: "@world", component: "default-role", value: { role: "basic" } });
ok(dr.ok, "(setup) newcomers hold the basic role", dr);
const vic = await sock("Vic");
ok(!!vic.actor, "(setup) Vic joins, basic");

// ---- WB1 / WB2: a mixed batch ----
let trig = null, door = null;
if (runs("WB1", "WB2", "WB5", "WB6")) {
  const up = await ann.req("upload", { text: "world.on(\"use\", () => {});\n" });
  const src = up.src ?? null; if (!src) console.log("upload:", JSON.stringify(up).slice(0, 300));
  const k0 = vic.msgs.length;
  const r = await ann.req("batch", { requests: [
    { verb: "create", args: { id: "$trig", components: { transform: tf([4, 0, 0]), hidden: true, label: "SECRET-TRIGGER", description: "the spikes come up here" } } },
    { verb: "create", args: { id: "$door", components: { transform: tf([0, 0, 2]), label: "oak door", "look-at": { target: "$trig" }, "antra/instances": { copies: [{ pos: [1, 0, 0] }] }, ...(src ? { "script:greet": { src, scope: { ids: "self", comps: [] }, on: ["use"] } } : {}) } } },
    { verb: "create", args: { id: "$lamp", components: { transform: tf([-4, 0, 0]), disabled: true, label: "OFF-LAMP" } } },
    { verb: "set", args: { id: "@world", component: "example.org/answer", value: { word: "PLUGH" } } },
  ] });
  door = r.ids?.$door ?? null; trig = r.ids?.$trig ?? null;
  ok(r.ok && !!door && !!trig && !!src, "(WB1 setup) one batch makes the door, with a script, the hidden trigger, the switched-off lamp and the @world secret", { ok: r.ok, refused: r.refused, door, trig, src });
  const atSeq = ann.rep.seq;
  await settled(vic, atSeq);
  const late = await sock("Lou");
  const sent = vic.text(0) + late.text(0);
  const leaks = [trig, "SECRET-TRIGGER", "spikes come up", "OFF-LAMP", "PLUGH", "example.org/answer", src, "script:greet"].filter((x) => x && sent.includes(x));
  const d = vic.rep.st?.entities?.[door]?.c ?? {};
  ok(leaks.length === 0 && d.label === "oak door" && Array.isArray(d["antra/instances"]?.copies) && !("look-at" in d) && vic.rep.seq >= atSeq && !vic.rep.st?.entities?.[trig],
    "WB1 nothing a viewer without inspect is sent (join snapshot, live log, a later joiner's snapshot) names the hidden trigger, the switched-off lamp, an unknown @world component, or the door's script, not even its slot; his replica folds the door with the draft its client draws and without its look-at at the trigger",
    { leaks, label: d.label, keys: Object.keys(d), seq: vic.rep.seq, atSeq, k0 });
  late.close();
  // …and the switched-off lamp's delete: nothing of it was ever sent, so neither is its going
  const lamp = r.ids?.$lamp, kd = vic.msgs.length, del = await ann.req("delete", { id: lamp }); await settled(vic, ann.rep.seq);
  ok(del.ok && !!lamp && !vic.text(kd).includes(lamp), "WB1 …and deleting a thing a viewer without inspect was never sent sends them nothing of it", { del: del.ok, lamp, named: vic.text(kd).includes(lamp ?? "?") });
  // WB2: stored chain and Ann's stream
  const stored = readLog(fs.readFileSync(path.join(W, "keep", "world.jsonl")));
  let prev = "00".repeat(32), bad = [];
  stored.forEach((e, i) => { prev = chainStep(prev, e); if (e?.head !== undefined && e.head !== prev) bad.push(i); });
  const annLog = new Map(); for (const m of ann.msgs) if (m.type === "log") (m.entries ?? []).forEach((e, i) => annLog.set(m.from + i, e));
  const differ = [...annLog].filter(([q, e]) => JSON.stringify(e) !== JSON.stringify(wireEntry(stored[q]))).map(([q]) => q);
  // …and the server's own log in memory: a withheld set, read back through history (which reads memory, not the file)
  const lk = await ann.req("batch", { requests: [{ verb: "set", args: { id: door, component: "home", value: { pos: [0, 0, 2] } } }, { verb: "set", args: { id: door, component: "description", value: "it creaks" } }] }); await settled(vic, ann.rep.seq);
  const onDisk = readLog(fs.readFileSync(path.join(W, "keep", "world.jsonl"))), q = onDisk.length - 1;
  const row = (await ann.req("history", { after: q - 1, limit: 5 }))?.entries?.find((x) => x.seq === q);
  const memory = row?.body === JSON.stringify(onDisk[q].body).slice(0, 160) && /"comp":"home","value":\{"pos"/.test(row?.body ?? "");
  ok(lk.ok && bad.length === 0 && stored.some((e) => e?.head) && annLog.size > 3 && differ.length === 0 && memory,
    "WB2 filtering changes nothing stored: every chain head in the log verifies, an inspector's stream is the stored entries (less the wire's usual salt and head), and the server's log in memory still holds a value it withheld from a viewer", { bad, heads: stored.filter((e) => e?.head).length, got: annLog.size, differ, row: row?.body, disk: JSON.stringify(onDisk[q]?.body).slice(0, 160) });
}

// ---- WB3: a hidden floor is a proxy for the body, never for the senses ----
if (runs("WB3")) {
  const fl = await ann.req("create", { components: { transform: tf([20, 0, 20]), hidden: true, label: "HIDDEN-LEDGE", structure: { levels: [{ y: 2, tiles: [[0, 0]] }] } } });
  const ledge = fl.refs?.[0]?.id ?? fl.ids?.[Object.keys(fl.ids ?? {})[0]] ?? null;
  ok(fl.ok && !!ledge, "(WB3 setup) Ann makes a hidden floor 2 m up", fl);
  const gh = await ann.req("create", { components: { transform: tf([22, 0, 20]), hidden: true, label: "GHOST-PROP", mesh: { shape: "box", size: [1, 1, 1] }, collider: { enabled: false } } });
  const ghost = gh.refs?.[0]?.id ?? null;
  const ag = new WorldAgent({ name: "Vee", world: "keep", url: `ws://127.0.0.1:${port}/ws`, token: "" });
  await ag.connect();
  await tryUntil("Vee's fold holds the floor", () => !!ag.replica?.st?.entities?.[ledge], { ms: 4000, step: 25 }).catch(() => {});
  const proxied = ag.replica?.st?.entities?.[ledge]?.c?.hidden === true && !ag.replica.st.entities[ledge].c.label;
  let under = null; try { await tryUntil("the floor holds Vee up", () => !!(under = ag.ground.storeyUnder(20, 20, 3)), { ms: 4000, step: 50 }); } catch {}
  const look = ag.look(), tree = (await handleTool({ agent: ag }, "hierarchy", {})).content[0].text, insp = (await handleTool({ agent: ag }, "inspect", { id: ledge })).content[0].text;
  const named = [look, tree].filter((t) => t.includes(ledge) || t.includes(ag.handle?.(ledge) ?? ledge) || t.includes("HIDDEN-LEDGE"));
  const ghostSent = !ghost || !!ag.replica?.st?.entities?.[ghost];
  ok(proxied && !!under && Math.abs(under.height - 2) < 0.25 && named.length === 0 && /no placed thing/.test(insp) && !ghostSent,
    "WB3 a hidden floor reaches a viewer without inspect as a proxy (its id, no label) that his body stands on, and his look, hierarchy and inspect never show it; a hidden prop with its collider off isn't sent at all",
    { proxied, under, named: named.length, insp: insp.slice(0, 120), ghost, ghostSent });
  // a proxy is sent only what the body's simulation reads, live too: a relabel isn't sent, and a hidden booth goes without its label
  const kp = vic.msgs.length;
  const rl = await ann.req("set", { id: ledge, component: "label", value: "RELABELLED-LEDGE" });
  const bo = await ann.req("create", { components: { transform: tf([24, 0, 20]), hidden: true, label: "BOOTH", zone: { shape: "box", size: [2, 2, 2] }, "audio-volume": { label: "SECRET-BOOTH", inOut: 0.2 } } });
  const booth = bo.refs?.[0]?.id ?? null; await settled(vic, ann.rep.seq);
  const av = vic.rep.st?.entities?.[booth]?.c?.["audio-volume"];
  ok(rl.ok && bo.ok && !vic.text(kp).includes("RELABELLED-LEDGE") && !vic.text(kp).includes("SECRET-BOOTH") && av?.inOut === 0.2 && !("label" in (av ?? {})),
    "WB3 …and a proxy is sent only what the body's simulation reads, live as at join: a relabel of the hidden floor isn't sent, and a hidden booth's audio volume reaches the viewer without its label",
    { rl: rl.ok, bo: bo.ok, relabel: vic.text(kp).includes("RELABELLED-LEDGE"), booth: vic.text(kp).includes("SECRET-BOOTH"), av });
  ag.close?.();
}

// ---- WB4: a burst of flips, one fresh cut per frame ----
if (runs("WB4")) {
  const mk = await ann.req("create", { components: { transform: tf([8, 0, 0]), label: "blinker" } });
  const b = mk.refs?.[0]?.id ?? Object.values(mk.ids ?? {})[0];
  await pause("the blinker's own cut settles", VIEW_MS * 3);
  const k = vic.msgs.length, N = 40, t0 = Date.now();
  const replies = await Promise.all(Array.from({ length: N }, (_, i) => ann.req("set", { id: b, component: "hidden", value: i % 2 === 0 })));
  const t1 = Date.now(); await pause("the burst's last cut goes out", VIEW_MS * 4);
  const views = vic.msgs.slice(k).filter((m) => m.type === "view").length;
  const allowed = Math.ceil((t1 - t0) / VIEW_MS) + 1;
  // the world as the burst left it: the last write the authority took (a burst may meet the write rate limit)
  const last = replies.map((r, i) => (r.ok ? i : -1)).reduce((a, b) => Math.max(a, b), -1), final = last % 2 === 0;
  const took = replies.filter((r) => r.ok).length;
  const seen = !!vic.rep.st?.entities?.[b];
  ok(took >= N / 2 && views >= 1 && views <= allowed && views < took && seen === !final,
    "WB4 a builder flipping hidden in a burst sends a viewer without inspect at most one fresh cut per frame, and the last one is the world as the burst left it", { flips: N, took, views, allowed, ms: t1 - t0, seen, final });
}

// ---- WB5: rights change what a connection is sent ----
if (runs("WB5") && trig) {
  const k = vic.msgs.length;
  const g = await ann.req("set", { id: "@world", component: `roles:${vic.actor}`, value: { role: "builder" } });
  await tryUntil("Vic is sent a fresh cut", () => vic.msgs.slice(k).some((m) => m.type === "view"), { ms: 3000, step: 20 }).catch(() => {});
  const v = vic.msgs.slice(k).find((m) => m.type === "view");
  // made basic again, and the trigger changes at once: nothing of it reaches him, and his next cut leaves it out
  const k2 = vic.msgs.length;
  const dm = await ann.req("set", { id: "@world", component: `roles:${vic.actor}`, value: { role: "basic" } });
  const rl = await ann.req("set", { id: trig, component: "label", value: "RELABELLED-TRIGGER" });
  await tryUntil("Vic is sent his cut as basic", () => vic.msgs.slice(k2).some((m) => m.type === "view"), { ms: 3000, step: 20 }).catch(() => {});
  const after = vic.text(k2), v2 = vic.msgs.slice(k2).find((m) => m.type === "view");
  ok(g.ok && !!v && !!v.state?.[trig] && dm.ok && rl.ok && !!v2 && !v2.state?.[trig] && !after.includes("RELABELLED") && !vic.rep.st?.entities?.[trig],
    "WB5 made a builder, a connection is sent a fresh cut of the world with the hidden trigger in it; made basic again, a change to the trigger right after isn't sent to it, and its next cut leaves the trigger out",
    { granted: g.ok, view: !!v, has: !!v?.state?.[trig], demoted: dm.ok, view2: !!v2, has2: !!v2?.state?.[trig], leak: after.includes("RELABELLED") });
}

// ---- WB6: the /geom route ----
if (runs("WB6") && trig) {
  const as = async (who, q = "") => (await fetch(`http://127.0.0.1:${port}/geom?world=keep&boxes=0${q}`, { headers: { cookie: "", "x-test-name": who } }));
  const pub = await (await as("")).json();
  const ids = (pub.entities ?? []).map((e) => e.id), d = (pub.entities ?? []).find((e) => e.id === door) ?? {};
  const one = await as("", `&id=${trig}`);
  ok(Array.isArray(pub.entities) && ids.includes(door) && !ids.includes(trig) && !JSON.stringify(pub).includes("SECRET-TRIGGER") && !Object.keys(d).some((k) => k.startsWith("script:")) && one.status === 404,
    "WB6 the /geom route answers a reader without inspect with what they may perceive: the door without its script, never the hidden trigger (in the list or by id)", { n: ids.length, door: ids.includes(door), trig: ids.includes(trig), keys: Object.keys(d), byId: one.status });
}

// ---- WB7: frames beside the log name only what the log would ----
if (runs("WB7")) {
  const glb = path.join(root, "opt", "test", "wb7-idol.glb");
  { const { Document, NodeIO } = await import("@gltf-transform/core"); const doc = new Document(); const buf = doc.createBuffer();
    const pos = doc.createAccessor().setType("VEC3").setArray(new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0])).setBuffer(buf);
    doc.createScene().addChild(doc.createNode("n").setMesh(doc.createMesh().addPrimitive(doc.createPrimitive().setAttribute("POSITION", pos))));
    fs.mkdirSync(path.dirname(glb), { recursive: true }); await new NodeIO().write(glb, doc); }
  const box = { shape: "box", size: [0.3, 0.3, 0.3] };
  const mk = await ann.req("batch", { requests: [
    { verb: "create", args: { id: "$gem", components: { transform: tf([0, 0, 0.5]), hidden: true, label: "WB7-GEM", mesh: box, collider: { enabled: false }, grabbable: { who: "basic" } } } },
    { verb: "create", args: { id: "$idol", components: { transform: tf([-3, 0, 0]), hidden: true, label: "WB7-IDOL", model: "test/wb7-idol.glb", collider: { enabled: false } } } },
    { verb: "create", args: { id: "$crate", components: { transform: tf([1.6, 0, 0]), label: "crate", mesh: box, collider: { enabled: false }, grabbable: { who: "basic" } } } },
  ] });
  const { $gem: gem, $idol: idol, $crate: crate } = mk.ids ?? {};
  await ann.req("move", { to: [0, 0, 0] }); await vic.req("move", { to: [1, 0, 0] });
  const k = vic.msgs.length;
  const g = await ann.req("grab", { id: gem }); ann.send({ type: "drag", id: idol, pos: [-3, 0, 0.5], yaw: 0 });
  const vg = await vic.req("grab", { id: crate }); const hid = await ann.req("set", { id: crate, component: "hidden", value: true });
  await settled(vic, ann.rep.seq);
  const kh = vic.msgs.length; const dg = await ann.req("drop", { id: gem });   // a fresh holds frame, sent after the crate went hidden
  await pause("the frames go out", 300);
  const lou = await sock("Lou7"); await pause("the join's geom follow-up", 600);
  const frames = vic.text(k), joined = lou.text(0);
  const holdsNow = vic.msgs.slice(kh).reverse().find((m) => m.type === "holds")?.holds ?? {};
  ok(mk.ok && g.ok && vg.ok && hid.ok && dg.ok && !frames.includes(gem) && !frames.includes(idol) && !joined.includes(crate) && !joined.includes("wb7-idol") && holdsNow[crate]?.by === vic.actor,
    "WB7 frames beside the log name only what the log would: a builder holding or dragging a hidden thing nothing collides with sends a viewer without inspect no holds or drag naming it, a later joiner's holds and model files leave out what they can't perceive, and a thing hidden in the viewer's own hand is still listed as theirs",
    { made: mk.ok, grab: g.ok, vgrab: vg.ok, hid: hid.ok, dropped: dg.ok, gem: frames.includes(gem ?? "?"), idol: frames.includes(idol ?? "?"), joinCrate: joined.includes(crate ?? "?"), joinModel: joined.includes("wb7-idol"), own: holdsNow[crate] });
  lou.close();
}

// ---- WB8: a script's identity and how it ran are inspection ----
if (runs("WB8")) {
  const box = { shape: "box", size: [0.4, 0.4, 0.4] };
  const up = await ann.req("upload", { text: "world.on(\"say\", (e) => { if (e.text === \"wb8\") world.say(\"CLICK\"); });\n" });
  const mk = await ann.req("batch", { requests: [
    { verb: "create", args: { id: "$trap", components: { transform: tf([0, 0, -6]), hidden: true, label: "WB8-TRAP", "script:click": { src: up.src, scope: { ids: "self", comps: [], say: true }, on: ["say"] } } } },
    { verb: "create", args: { id: "$safe", components: { transform: tf([3, 0, -6]), hidden: true, label: "WB8-SAFE", mesh: box } } },
  ] });
  const { $trap: trap, $safe: safe } = mk.ids ?? {};
  const up2 = await ann.req("upload", { text: `world.on("use", (e) => { world.set("${safe}", "label", "WB8-NEWSECRET"); world.say("the lever clicks"); });\n` });
  const lev = await ann.req("create", { components: { transform: tf([2, 0, -4]), label: "lever", mesh: box, reactions: { pull: { kind: "script", script: "open" } }, "script:open": { src: up2.src, scope: { ids: [safe], comps: ["label"], say: true }, on: ["use"] } } });
  const lever = lev.refs?.[0]?.id; await settled(vic, ann.rep.seq);
  let k = vic.msgs.length; await ann.req("say", { text: "wb8" }); await tryUntil("the trap's say reaches Vic", () => vic.text(k).includes("CLICK"), { ms: 3000, step: 25 }).catch(() => {});
  vic.send({ type: "history", reqId: "wb8" }); await tryUntil("Vic's chat history", () => vic.msgs.slice(k).some((m) => m.type === "history"), { ms: 3000, step: 25 }).catch(() => {});
  const heard = vic.text(k);
  // the latest change is the hidden trap's script's: bare undo says whose, as @world's
  const undone = await vic.req("undo", {});
  await vic.req("move", { to: [2, 0, -3.5] }); k = vic.msgs.length;
  const pull = await vic.req("use", { id: lever, action: "pull" }); await tryUntil("the lever's say reaches Vic", () => vic.text(k).includes("the lever clicks"), { ms: 3000, step: 25 }).catch(() => {});
  const own = vic.msgs.slice(k).filter((m) => m.type === "log").flatMap((m) => m.entries).find((e) => e?.kind === "request" && e.actor === vic.actor);
  const asWorld = (heard.match(/"actor":"script:@world"/g) ?? []).length;
  ok(mk.ok && lev.ok && heard.includes("CLICK") && !heard.includes(trap) && asWorld >= 2 && !/"actor":"world"/.test(heard) && undone?.refused?.reason === "nothing of yours to undo" && pull.ok && !("script" in pull) && !("world" in pull) && !!own && !/runs|script:open|sponsor/.test(JSON.stringify(own)) && vic.text(k).includes("the lever clicks") && !vic.text(k).includes("WB8-NEWSECRET"),
    "WB8 a script's identity and how it ran are inspection: a hidden thing's script speaks to a viewer without inspect as the world (live and in chat history); their use of a scripted lever answers without the script's run and logs their own request without it; and the say that write carries goes out without the hidden change beside it",
    { made: mk.ok, lever: lev.ok, click: heard.includes("CLICK"), trapNamed: heard.includes(trap ?? "?"), asWorld, undone: undone?.refused?.reason ?? JSON.stringify(undone).slice(0, 160), pull: Object.keys(pull ?? {}), own: JSON.stringify(own ?? null).slice(0, 200), said: vic.text(k).includes("the lever clicks"), leak: vic.text(k).includes("WB8-NEWSECRET") });
}

// ---- WB10: until its fresh cut goes, a connection owed one is sent only says ----
if (runs("WB10")) {
  const mk = await ann.req("create", { components: { transform: tf([-8, 0, 0]), hidden: true, label: "WB10-HIDDEN" } });
  const x = mk.refs?.[0]?.id ?? Object.values(mk.ids ?? {})[0];
  await pause("its own cut settles", VIEW_MS * 3);
  const k = vic.msgs.length;
  // one write shows it and relabels it: that write is the flip, so it is the first one Vic is owed a cut for
  const b = await ann.req("batch", { requests: [{ verb: "delete", args: { id: x, component: "hidden" } }, { verb: "set", args: { id: x, component: "label", value: "WB10-SHOWN" } }] });
  await tryUntil("Vic's fresh cut", () => vic.msgs.slice(k).some((m) => m.type === "view"), { ms: 3000, step: 20 }).catch(() => {});
  const msgs = vic.msgs.slice(k), vi = msgs.findIndex((m) => m.type === "view"), early = JSON.stringify(vi < 0 ? msgs : msgs.slice(0, vi));
  ok(mk.ok && b.ok && vi >= 0 && !early.includes("WB10-SHOWN") && JSON.stringify(msgs[vi]?.state?.[x] ?? null).includes("WB10-SHOWN"),
    "WB10 until a connection's fresh cut goes it is sent only says: a write that shows a hidden thing and relabels it reaches a viewer without inspect in the cut, not on the log before it",
    { made: mk.ok, batch: b.ok, view: vi, early: early.includes("WB10-SHOWN") });
}

// ---- WB9: every path to a connection without inspect is filtered ----
if (runs("WB9")) {
  const mk = await ann.req("create", { components: { transform: tf([0, 0, 9]), hidden: true, label: "WB9-TRAP" } });
  const t9 = mk.refs?.[0]?.id;
  const spec = await sock("Sue9", { spectate: true });
  // no proximity speech and no audio volume: the gate's legacy path (speech-gate.ts isActive), past its 1 s grace
  for (const [id, e] of Object.entries(ann.rep.st?.entities ?? {})) if (e?.c?.["audio-volume"]) await ann.req("delete", { id });
  const sp = await ann.req("delete", { id: "@world", component: "speech" }); await settled(vic, ann.rep.seq); await pause("the speech gate's grace runs out", 1300);
  const k = vic.msgs.length, ks = spec.msgs.length;
  const ed = await ann.req("set", { id: t9, component: "description", value: "WB9-LIVE" }); await pause("the write goes out", 300);
  // every joined connection has an identity (directory.resolve); before it does (a rejoin's first moments) it never
  // inspects, whatever the world would give
  const { Sight } = await import(ENGINE + "/server/sight.ts");
  const noId = new Sight({ log: { rightsOf: () => ({ can: { build: true, inspect: true } }) } } as any).inspects({} as any);
  ok(mk.ok && sp.ok && ed.ok && !spec.text(0).includes("WB9-TRAP") && !spec.text(ks).includes("WB9-LIVE") && !vic.text(k).includes("WB9-LIVE") && noId === false,
    "WB9 a spectator is sent the world as perceived, a connection with no identity yet never inspects, and in a world without proximity speech the live log to a viewer without inspect is filtered too",
    { made: mk.ok, speechOff: sp.ok, ed: ed.ok, specJoin: spec.text(0).includes("WB9-TRAP"), specLive: spec.text(ks).includes("WB9-LIVE"), vicLive: vic.text(k).includes("WB9-LIVE"), noId });
  spec.close();
}

// ---- WB11: the body-inbox frame is the inbox verb's projection ----
if (runs("WB11")) {
  const box = { shape: "box", size: [1.2, 0.2, 1.2] };
  const pl = await ann.req("create", { components: { transform: tf([8, 0, 8]), label: "raft", mesh: box } });
  const plat = pl.refs?.[0]?.id ?? Object.values(pl.ids ?? {})[0];
  const seat = await ann.req("create", { components: { parent: { to: plat }, transform: { pos: [0, 0.2, 0] }, socket: { name: "deck" }, station: { action: "sit" } } });
  const up = await ann.req("upload", { text: `world.on("use", () => { world.set("${plat}", "transform", { pos: [8.5, 0, 8], q: [0, 0, 0, 1], scale: [1, 1, 1] }); });\n` });
  const tr = await ann.req("create", { components: { transform: tf([-8, 0, 8]), hidden: true, label: "WB11-TRAP", mesh: { shape: "box", size: [0.3, 0.3, 0.3] },
    reactions: { spring: { kind: "script", script: "spring" } }, "script:spring": { src: up.src, scope: { ids: [plat], comps: ["transform"] }, on: ["use"] } } });
  const trap = tr.refs?.[0]?.id ?? Object.values(tr.ids ?? {})[0];
  const sea = await sock("Sea11");   // a basic connection of its own: earlier rows leave Vic elsewhere
  const mv = await sea.req("move", { to: [8, 0, 8.6], teleport: true });
  const sat = await sea.req("use", { id: plat, action: "sit" });
  const k = sea.msgs.length; const fired = await ann.req("use", { id: trap, action: "spring" });
  await tryUntil("the body-inbox frame", () => sea.msgs.slice(k).some((m) => m.type === "body-inbox"), { ms: 3000, step: 25 }).catch(() => {});
  const frame = JSON.stringify(sea.msgs.slice(k).filter((m) => m.type === "body-inbox"));
  ok(pl.ok && seat.ok && tr.ok && sat.ok && fired.ok && frame.includes("vacated") && frame.includes("script:@world") && !frame.includes(trap ?? "?"),
    "WB11 the body-inbox frame a server pushes is the inbox verb's projection: a hidden thing's script that lets a viewer without inspect go from their seat is script:@world in it, and its id isn't in the frame",
    { made: [pl.ok, seat.ok, tr.ok], moved: mv.ok ? "ok" : JSON.stringify(mv).slice(0, 160), sat: sat.ok ? "ok" : JSON.stringify(sat).slice(0, 200), fired: fired.ok, frame: frame.slice(0, 300) });
  sea.close();
}

// ---- WB12: the debug frame's scripts roster, a script's log and others' debug lines are inspection ----
if (runs("WB12")) {
  const up = await ann.req("upload", { text: "world.on(\"use\", () => {});\n" });
  const tr = await ann.req("create", { components: { transform: tf([-9, 0, -9]), hidden: true, label: "WB12-TRAP", reactions: { spring: { kind: "script", script: "snap" } },
    "script:snap": { src: up.src, scope: { ids: "self", comps: [] }, on: ["use"] } } });
  const trap = tr.refs?.[0]?.id ?? Object.values(tr.ids ?? {})[0];
  const no = await ann.req("use", { id: trap, action: "zzwb12" });   // the owner's refusal names the trap: a debug line
  const dbg = async (s, m) => { const k = s.msgs.length, reqId = `d${k}`; s.send({ type: "debug", reqId, ...m });
    await tryUntil("the debug answer", () => s.msgs.slice(k).some((x) => x.type === "debug" && x.reqId === reqId), { ms: 3000, step: 25 }).catch(() => {});
    return JSON.stringify(s.msgs.slice(k).find((x) => x.type === "debug" && x.reqId === reqId) ?? null); };
  const v = [await dbg(vic, { scripts: true }), await dbg(vic, { script: trap }), await dbg(vic, {})], a = [await dbg(ann, { scripts: true }), await dbg(ann, { script: trap }), await dbg(ann, {})];
  const absent = await dbg(vic, { script: "zzwb12nothing" });
  const masked = (x, id) => x.replaceAll(id, "?").replace(/"reqId":"d\d+"/, "");
  // a builder's own line, written while he inspected (it names the trap), is no longer his to read once he is made basic
  const wes = await sock("Wes12"), role = (r) => ann.req("set", { id: "@world", component: `roles:${wes.actor}`, value: { role: r } });
  const up12 = await role("builder"), wNo = await wes.req("use", { id: trap, action: "zzwb12" }), wAs = await dbg(wes, {}), down12 = await role("basic"), wNow = await dbg(wes, {});
  wes.close();
  ok(tr.ok && !no.ok && up12.ok && !wNo.ok && down12.ok && wAs.includes(trap ?? "?") && !wNow.includes(trap ?? "?") && [v[0], v[2]].every((x) => x !== "null" && !x.includes(trap ?? "?")) && !v.some((x) => x.includes(up.src ?? "?"))
      && masked(v[1], trap ?? "?") === masked(absent, "zzwb12nothing") && a[0].includes(trap ?? "?") && a[2].includes(trap ?? "?"),
    "WB12 the debug frame tells a viewer without inspect no script (the roster is empty, a script by its id answers as one that isn't there) and only its own debug lines, written while it had no inspect (not a builder's line from before he was made basic); the owner reads the roster and the line naming the trap",
    { vic: v.map((x) => x.slice(0, 160)), ann: a.map((x) => x.includes(trap ?? "?")), absent: absent.slice(0, 120), wes: [up12.ok, wNo.ok, down12.ok, wAs.includes(trap ?? "?"), wNow.includes(trap ?? "?")] });
}

// ---- WB13: a pose names no thing the viewer can't perceive ----
if (runs("WB13")) {
  const mk = (label, hidden) => ann.req("create", { components: { transform: tf([5, 0, -5]), label, ...(hidden ? { hidden: true } : {}) } });
  const [h, v] = [await mk("WB13-HIDDEN-SEAT", true), await mk("WB13-SEEN-SEAT", false)];
  const hid = h.refs?.[0]?.id ?? Object.values(h.ids ?? {})[0], seen = v.refs?.[0]?.id ?? Object.values(v.ids ?? {})[0];
  // the pose the stock client sends while sat on it, pressing use on it in hand, on its route (client/lib/net.js sendPose)
  const pose = (id, x) => ({ p: [5, 0.4, x], yaw: 0, seat: { to: id }, use: { id, hand: "right" }, climb: { host: id, progress: 0.5 } });
  const frames = async (s, k, x) => { await tryUntil("Ann's pose reaches them", () => s.msgs.slice(k).some((m) => m.type === "frame" && m.poses?.Ann?.p?.[2] === x), { ms: 3000, step: 25 }).catch(() => {});
    return s.msgs.slice(k).filter((m) => m.type === "frame" && m.poses?.Ann); };
  let kv = vic.msgs.length; ann.send({ type: "pose", pose: pose(seen, -5.1) });
  const vSeen = (await frames(vic, kv, -5.1)).at(-1)?.poses?.Ann ?? null;
  kv = vic.msgs.length; const ka = ann.msgs.length; ann.send({ type: "pose", pose: pose(hid, -5.2) });
  const vf = await frames(vic, kv, -5.2), af = await frames(ann, ka, -5.2), vHid = vf.at(-1)?.poses?.Ann ?? null;
  const late = await sock("Zed13"), present = late.msgs.find((m) => m.type === "snapshot")?.present?.find((o) => o.id === "Ann")?.pose ?? null;
  ok(h.ok && v.ok && vSeen?.seat?.to === seen && vSeen?.use?.id === seen && vSeen?.climb?.host === seen
      && !!vHid && vHid.p?.[2] === -5.2 && !("seat" in vHid) && !("use" in vHid) && !("climb" in vHid) && !JSON.stringify(vf).includes(hid ?? "?")
      && JSON.stringify(af).includes(hid ?? "?") && !!present && !("seat" in present) && !late.text(0).includes(hid ?? "?"),
    "WB13 a person's pose names no thing a viewer without inspect can't perceive: sat on a hidden seat, pressing use on it and climbing it, the owner's frames reach Vic and a late joiner's present without its id (the pose still goes), the owner reads it, and a thing Vic can see is named as before",
    { made: [h.ok, v.ok], seen: JSON.stringify(vSeen).slice(0, 200), hid: JSON.stringify(vHid).slice(0, 200), vicNamed: JSON.stringify(vf).includes(hid ?? "?"), annNamed: JSON.stringify(af).includes(hid ?? "?"),
      present: JSON.stringify(present).slice(0, 200), lateNamed: late.text(0).includes(hid ?? "?") });
  late.close();
}

// ---- WB14: speech-state names a booth the listener doesn't perceive as a place ----
if (runs("WB14")) {
  const bo = await ann.req("create", { components: { transform: tf([30, 0, 30]), hidden: true, label: "WB14-BOOTH", zone: { shape: "box", size: [4, 4, 4] }, "audio-volume": { label: "WB14-SECRET-BOOTH", inOut: 0 } } });
  const booth = bo.refs?.[0]?.id ?? Object.values(bo.ids ?? {})[0];
  const enter = async (s, name) => { const k = s.msgs.length; s.send({ type: "pose", pose: { p: [30, 0.4, 30], yaw: 0 } });
    await tryUntil(`${name}'s speech-state in the booth`, () => s.msgs.slice(k).some((m) => m.type === "speech-state" && m.zone?.id === booth), { ms: 3000, step: 25 }).catch(() => {});
    return s.msgs.slice(k).filter((m) => m.type === "speech-state").at(-1) ?? null; };
  const v = await enter(vic, "Vic"), a = await enter(ann, "Ann");
  ok(bo.ok && v?.zone?.id === booth && v.zone.label === "this space" && /^Entered this space\. People outside can't hear or read you here/.test(v.zone.notice ?? "") && !/WB14/.test(JSON.stringify(v))
      && a?.zone?.label === "WB14-SECRET-BOOTH",
    "WB14 a hidden private booth a viewer without inspect stands in is \"this space\" in their speech-state, never its label, and its privacy notice still goes; the owner standing there is told its label",
    { made: bo.ok, vic: JSON.stringify(v?.zone ?? null).slice(0, 300), ann: a?.zone?.label ?? null });
  for (const s of [vic, ann]) s.send({ type: "pose", pose: { p: [0, 0.4, 0], yaw: 0 } });
}

// ---- WB15: video on a screen the viewer doesn't perceive answers as an id that isn't there ----
if (runs("WB15")) {
  const mk = async (label, source, more = {}) => { const r = await ann.req("create", { components: { transform: tf([40, 0, 40]), label, video: { source }, ...more } }); return r.refs?.[0]?.id ?? Object.values(r.ids ?? {})[0]; };
  const hid = await mk("WB15-HIDDEN", "wb15-hid", { hidden: true, mesh: { shape: "box", size: [1, 1, 1] } });   // a proxy: its id reaches Vic
  const was = await mk("WB15-WAS", "wb15-was"), seen = await mk("WB15-SEEN", "wb15-seen");
  await settled(vic, ann.rep.seq);
  const hideWas = await ann.req("set", { id: was, component: "hidden", value: true });
  // one offer per connection (a connection may offer once every 2 s): each from a basic connection of its own
  const offer = async (s, id) => { const k = s.msgs.length; s.send({ type: "video-offer", id, sdp: "v=0", req: "wb15" });
    await tryUntil("the video answer", () => s.msgs.slice(k).some((m) => m.type === "video-error" || m.type === "video-answer"), { ms: 4000, step: 25 }).catch(() => {});
    return s.msgs.slice(k).find((m) => m.type === "video-error" || m.type === "video-answer") ?? null; };
  const [b1, b2, b3] = [await sock("Vee15a"), await sock("Vee15b"), await sock("Vee15c")];
  const absent = "zzwb15nothingzzzzzzzzzzzzz", same = (m, id) => JSON.stringify(m).replaceAll(id, "?");
  const oHid = await offer(vic, hid), oWas = await offer(b1, was), oAbs = await offer(b2, absent), oAnn = await offer(ann, hid);
  // a session on a screen Vic sees, then the screen hidden: it closes as one whose video came down
  const oSeen = await offer(b3, seen); const k3 = b3.msgs.length;
  const hideSeen = await ann.req("set", { id: seen, component: "hidden", value: true });
  await tryUntil("the session closes", () => b3.msgs.slice(k3).some((m) => m.type === "video-closed"), { ms: 4000, step: 25 }).catch(() => {});
  const closed = b3.msgs.slice(k3).find((m) => m.type === "video-closed") ?? null;
  // a screen hidden while its offer is connecting: answered as one whose video came down meanwhile
  const slow = await mk("WB15-SLOW", "wb15-slow"), b4 = await sock("Vee15d"); let go; SLOW.go = new Promise((r) => (go = r));
  const pending = offer(b4, slow); await tryUntil("the offer reaches the appliance", () => SLOW.hits > 0, { ms: 4000, step: 10 }).catch(() => {});
  const hideSlow = await ann.req("set", { id: slow, component: "hidden", value: true }); go(); const oSlow = await pending;
  ok(!!hid && hideWas.ok && hideSeen.ok && oAbs?.code === "no-video" && same(oHid, hid) === same(oAbs, absent) && same(oWas, was) === same(oAbs, absent)
      && oAnn?.type === "video-answer" && oSeen?.type === "video-answer" && closed?.code === "changed" && closed?.why === "the screen's video changed" && closed?.session === oSeen.session
      && hideSlow.ok && oSlow?.code === "changed" && oSlow?.why === "the screen changed while connecting",
    "WB15 a video-offer on a screen a viewer without inspect doesn't perceive (a hidden proxy, a screen hidden after they saw it) is answered byte for byte as an id that isn't there; a session closes when its screen is hidden, as one whose video came down, and an offer whose screen is hidden while it connects as one whose video came down meanwhile; the owner's offer on the hidden screen is answered",
    { hid: JSON.stringify(oHid).slice(0, 200), was: JSON.stringify(oWas).slice(0, 200), absent: JSON.stringify(oAbs).slice(0, 200), ann: oAnn?.type ?? null, seen: oSeen?.type ?? null, closed: JSON.stringify(closed).slice(0, 200), slow: JSON.stringify(oSlow).slice(0, 200) });
  for (const s of [b1, b2, b3, b4]) s.close();
}

// ---- WB16: the wire's one projection on each kind of entry, by hand (no server: perceive.js itself) ----
if (runs("WB16")) {
  const P = await import(ENGINE + "/shared/protocol/perceive.js");
  const st = (ents) => ({ entities: Object.fromEntries(Object.entries(ents).map(([id, c], i) => [id, { born: i, c: { transform: tf([i, 0, 0]), ...c } }])) });
  const live = (s0, s1, e) => { const b0 = P.baseKinds(s0), b1 = P.baseKinds(s1);
    return { cut: P.flipsBetween(b0, b1), e: JSON.stringify(P.entryFor(e, "u-vic", (id) => P.kindFor(b0, id), (id) => P.kindFor(b1, id), s1)), wire: P.wireStateFor(s1, b1) }; };
  const chg = (op, id, comp, value) => ({ seq: 9, kind: "change", actor: "u-ann", op, body: { id, comp, ...(value !== undefined ? { value } : {}) } });
  const box = { shape: "box", size: [1, 1, 1] }, climb = { points: [[0, 0, 0], [0, 2, 0]] }, zone = { shape: "box", size: [4, 2, 4] };
  const base = { gem: { hidden: true, mesh: box, collider: { enabled: false } }, rock: { hidden: true, mesh: box },
    wall: { hidden: true, mesh: box, climb }, gate: { hidden: true, mesh: box, "motion:hinge": { type: "hinge", axis: [0, 1, 0] } },
    "pool-a": { hidden: true, label: "dry" }, "pool-b": { hidden: true, zone, water: { level: 1 } }, hull: { mesh: box, "water-exclusion": { bodies: ["pool-a", "pool-b"] } } };
  const s0 = st(base), same = (patch) => st({ ...base, ...patch });
  const lift = live(s0, s0, { seq: 9, kind: "physics", actor: "u-ann", cause: 8, verb: "lift", body: { id: "gem" } }).e;
  const launch = live(s0, s0, { seq: 9, kind: "physics", actor: "u-ann", cause: 8, verb: "launch", body: { id: "rock", p: [0, 1, 0], v: [0, 0, 0], handled: ["u-ann", "script:gem"] } }).e;
  const off = live(s0, same({ wall: { ...base.wall, collider: { enabled: false } } }), chg("set", "wall", "collider", { enabled: false }));
  const gone = live(s0, same({ wall: { hidden: true, climb } }), chg("delete", "wall", "mesh"));
  const hinge = live(s0, same({ gate: { ...base.gate, "motion:hinge": { type: "hinge", axis: [1, 0, 0] } } }), chg("set", "gate", "motion:hinge", { type: "hinge", axis: [1, 0, 0] }));
  const excl = live(s0, s0, chg("set", "hull", "water-exclusion", { bodies: ["pool-a", "pool-b"] }));
  const o = { lift, launch, off: off.cut, offWall: Object.keys(off.wire.wall?.c ?? {}), gone: gone.cut, gate: Object.keys(hinge.wire.gate?.c ?? {}), hingeLive: hinge.e,
    exWire: JSON.stringify(excl.wire.hull?.c?.["water-exclusion"]), exLive: excl.e };
  ok(!lift.includes("gem") && launch.includes('"rock"') && launch.includes("script:@world") && !launch.includes("gem") && o.off.includes("wall") && !o.offWall.includes("mesh") && !o.offWall.includes("collider") && o.gone.includes("wall")
      && o.gate.includes("motion:hinge") && /"motion:hinge"/.test(o.hingeLive) && /"pool-b"/.test(o.exWire) && !/pool-a/.test(o.exWire) && /"pool-b"/.test(o.exLive) && !/pool-a/.test(o.exLive),
    "WB16 every entry a viewer without inspect is sent goes through the one projection: a physics entry names no thing they get nothing of (a proxy's launch still goes, a hidden thing's script handling it as @world's); a change to what a proxy's simulation reads sends a fresh cut; a keyed motion places a proxy; a reference in a simulated component (water-exclusion) to a thing they get nothing of is taken out", o);
}

// ---- WB17: the join snapshot's physics through the same rule (server/sight.ts snapshotFor, by hand: no server) ----
if (runs("WB17")) {
  const { Sight } = await import(ENGINE + "/server/sight.ts");
  const box = { shape: "box", size: [1, 1, 1] };
  const ents = { cup: { model: "cupmodel", physics: { kind: "dynamic" } }, gem: { hidden: true, model: "gemmodel", collider: { enabled: false }, physics: { kind: "dynamic", shape: "box" } },
    rock: { hidden: true, mesh: box } };
  const st = { entities: Object.fromEntries(Object.entries(ents).map(([id, c], i) => [id, { born: i, c: { transform: tf([i, 0, 0]), ...c } }])) };
  const w = { clients: new Set(), log: { live: { state: () => st }, rightsOf: () => ({ can: {} }) } };
  const ph = { clock: 5, spec: { engine: "eidosim@1.0.0" }, foreign: false, lifted: ["gem", "rock"], zz: "gem",
    launched: { cup: { seq: 9, cause: 8, by: "script:gem", handled: ["u-ann", "script:gem"], woken: true, zz: "gem" }, gem: { seq: 10, by: "u-ann" } },
    launches: { 9: { seq: 9, kind: "physics", actor: "script:gem", cause: 8, verb: "launch", body: { id: "cup", p: [0, 0, 0], v: [0, 0, 0], handled: ["script:gem"] } } },
    sim: { epoch: { engine: "eidosim@1.0.0" }, tick: 3, terrain: null, bodies: { cup: { uid: 1 }, gem: { uid: 2 } }, statics: { rock: { uid: 3 }, gem: { uid: 4 } },
      boxes: { cupmodel: { half: [1, 1, 1] }, gemmodel: { half: [1, 1, 1] } }, e2: { nextUid: 5, stepNo: 2, impulses: [["1:3", 0.1], ["1:4", 0.2]], manifolds: [], pairs: [["2:3", 1]] }, zz: "gem" } };
  const out = new Sight(w).snapshotFor({ actorId: "u-vic" }, { seq: 1, state: {}, physics: ph }).physics, told = JSON.stringify(out);
  ok(!told.includes("gem") && out?.lifted?.join() === "rock" && out?.launched?.cup?.by === "script:@world" && out?.launched?.cup?.handled?.join() === "u-ann,script:@world"
      && out?.launched?.cup?.woken === true && !!out?.sim?.statics?.rock && !!out?.sim?.bodies?.cup && !!out?.sim?.boxes?.cupmodel && out?.sim?.e2?.impulses?.length === 1 && out?.clock === 5,
    "WB17 the join snapshot's physics reaches a viewer without inspect through the same rule as the log: what is lifted, who threw a flight, the statics, the model boxes and the contact cache name nothing they get nothing of, and a field the rule doesn't list isn't sent", told.slice(0, 600));
}

// ---- WB18 (#161): read-only `see` view wire-byte leak test against live server + agent `look` parity ----
if (runs("WB18")) {
  const box = { shape: "box", size: [1, 1, 1] };
  const batch = await ann.req("batch", { requests: [
    { verb: "create", args: { id: "$tbl", components: { transform: tf([7.31, 0, -4.19]), mesh: box, collider: { shape: "box" }, label: "Cedar Table", description: "Hand-carved table", lock: true, openable: { open: false }, reactions: { open: { kind: "toggle" }, secret_knock: { kind: "toggle", hint: false } } } } },
    { verb: "create", args: { id: "$cup", components: { transform: tf([0.42, 0.85, -0.17]), mesh: box, parent: { to: "$tbl" }, label: "Blue Mug", description: "Warm tea" } } },
    { verb: "create", args: { id: "$sock", components: { transform: tf([0, 0.4, 0]), parent: { to: "$tbl" }, socket: { name: "bench" }, station: { action: "sit" } } } },
    { verb: "create", args: { id: "$hid", components: { transform: tf([3.14, 0, 2.71]), mesh: box, collider: { enabled: false }, hidden: true, label: "Hidden Gem" } } },
    { verb: "create", args: { id: "$prx", components: { transform: tf([-5.55, 0, 6.66]), mesh: box, hidden: true, label: "Secret Wall" } } },
    { verb: "create", args: { id: "$off", components: { transform: tf([9.99, 0, 1.11]), mesh: box, disabled: true, label: "Off Lamp" } } },
  ] });
  const tbl = batch.ids?.$tbl, cup = batch.ids?.$cup, sockId = batch.ids?.$sock, hid = batch.ids?.$hid, prx = batch.ids?.$prx, off = batch.ids?.$off;
  // Agent `look` baseline for basic-role Vic
  const lookRes = await vic.req("look", { limit: 500 });
  const lookIds = new Set((lookRes.things ?? []).map((t) => t.id));
  // Record EVERY raw wire byte Vic receives while exercising read-only `see` mode
  const rawSee: string[] = [];
  const askSee = (reqId: string, body: Record<string, unknown> = {}) => new Promise<any>((resolve) => {
    const onMsg = (ev: MessageEvent) => {
      const s = String(ev.data);
      const m = JSON.parse(s);
      if (m.type === "see" && m.reqId === reqId) {
        rawSee.push(s);
        vic.ws.removeEventListener("message", onMsg);
        resolve(m);
      }
    };
    vic.ws.addEventListener("message", onMsg);
    vic.ws.send(JSON.stringify({ type: "see", reqId, ...body }));
  });
  const listRes = await askSee("wb18-list");
  const tblRes = await askSee("wb18-tbl", { id: tbl });
  const cupRes = await askSee("wb18-cup", { id: cup });
  const hidRes = await askSee("wb18-hid", { id: hid });
  const prxRes = await askSee("wb18-prx", { id: prx });
  const offRes = await askSee("wb18-off", { id: off });
  const missRes = await askSee("wb18-miss", { id: "wb18-nonexistent" });
  const worldRes = await askSee("wb18-world", { id: "@world" });
  const badIdNum = await askSee("wb18-badnum", { id: 123 });
  const badIdLong = await askSee("wb18-badlong", { id: "x".repeat(80) });
  // MUST #1: anonymous guest (kind === "anon") in a world with elevated default-role: builder, guests: basic
  const { seeView } = await import(ENGINE + "/shared/protocol/authority.js");
  const anonWorld = {
    exists: true,
    kindOf: (id: string) => (id === "u-guest" ? "anon" : "human"),
    state: () => ({ entities: {
      "@world": { born: 0, c: { "roles:u-owner": { role: "owner" }, "default-role": { role: "builder", guests: "basic" } } },
      vis: { born: 1, c: { label: "Chair", transform: tf([1, 0, 0]) } },
      sec: { born: 2, c: { label: "Secret", hidden: true, transform: tf([2, 0, 0]) } },
    } }),
  };
  const anonList = seeView(anonWorld, "u-guest");
  const anonSec = seeView(anonWorld, "u-guest", { id: "sec" });
  const anonSafe = anonList.ok && anonList.things?.length === 1 && anonList.things[0].id === "vis"
    && anonList.things[0].level === "see" && anonSec.ok === false;
  const bytes = rawSee.join("\n");
  const seeIds = new Set((listRes.things ?? []).map((t) => t.id));
  const idsMatchLook = seeIds.size === lookIds.size && [...seeIds].every((id) => lookIds.has(id));
  const names = (listRes.things ?? []).map((t) => t.name);
  const flatOrder = names.indexOf("Blue Mug") >= 0 && names.indexOf("Cedar Table") > names.indexOf("Blue Mug");
  const norm = (r: any) => JSON.stringify({ ...r, reqId: null });
  const sameMiss = norm(hidRes) === norm(missRes) && norm(prxRes) === norm(missRes) && norm(offRes) === norm(missRes)
    && norm(worldRes) === norm(missRes) && norm(badIdNum) === norm(missRes) && norm(badIdLong) === norm(missRes) && missRes.ok === false;
  const noTransforms = !/"(transform|pos|scale|at|world|bounds|size|pivot)":/.test(bytes) && !/(7\.31|-4\.19|0\.42|0\.85|-0\.17)/.test(bytes);
  const noComponents = !/"(components|collider|lock|model|mesh|hidden|disabled|reactions|script)":/.test(bytes) && !bytes.includes("secret_knock");
  const noHistory = !/"(history|madeBy|touched|born|versions|seq|act)":/.test(bytes) && !bytes.includes("u-ann");
  const noNesting = !/"(parent|in|depth|children)":/.test(bytes) && !bytes.includes(sockId);
  const noHidden = ![hid, prx, off, "Hidden Gem", "Secret Wall", "Off Lamp"].some((s) => bytes.includes(s));
  const hasVisible = tblRes.ok && tblRes.thing?.id === tbl && tblRes.thing?.name === "Cedar Table"
    && tblRes.thing?.description === "Hand-carved table" && tblRes.thing?.level === "see"
    && tblRes.thing?.actions?.includes("open") && tblRes.thing?.sockets?.some((s) => s.name === "bench" && s.as === "station")
    && cupRes.ok && cupRes.thing?.id === cup && cupRes.thing?.level === "see";
  ok(batch.ok && idsMatchLook && flatOrder && sameMiss && anonSafe && noTransforms && noComponents && noHistory && noNesting && noHidden && hasVisible,
    "WB18 read-only `see` wire bytes match agent `look` ids, are sorted flat, keep anonymous guests at basic under elevated default-role, reject invalid/@world/hidden/proxy/disabled ids byte-identically to missing, and leak zero transforms, raw components, history, parent/child nesting, secret actions, or hidden/proxy ids",
    { idsMatchLook, lookOnly: [...lookIds].filter((x) => !seeIds.has(x)), seeOnly: [...seeIds].filter((x) => !lookIds.has(x)), flatOrder, sameMiss, anonSafe, noTransforms, noComponents, noHistory, noNesting, noHidden, hasVisible, sample: bytes.slice(0, 400) });
}

ann.close(); vic.close();
done();
