// test/protocol/presence-check.ts — presence by identity, not by a typed name (security pass 3, H2; pass 2's H-B,
// the half that wasn't fixed). Against a real sequencer: scratch port, scratch WORLDS_DIR, TRUST_NAMES (a typed name is
// its own account, local:<name>), never 8968/8970. usage: bun test/protocol/presence-check.ts
//   PN  nobody appears under a name another ACCOUNT has claimed in the directory, present or not: an account-holder
//       arriving as an absent person's name (or one that folds to it) is shown with a disambiguator, as a present
//       collision already was; the claimant themself still arrives as themself
//   BC  body consent at the server (tools audit 10-07 "Body consent"): a puppet (ragdoll → shove, pose/anim → pose) and a
//       bodydrag grab (→ displace) are checked against the TARGET's consent (shared/protocol/consent.js: their lists, then
//       their move gate for shove and displace, their touch gate for pose) and a range when the world sets one (body-default.range;
//       none by default) BEFORE they're forwarded; the
//       authority's body inbox (acts delivered, revocations) is pushed to its person's socket
//   PR  puppet / bodydrag / typing reach the IDENTITY the sender named (targetActor / toActor, the opaque u-… id every
//       arrive carries), not whoever wears a name: the actor wins over the name; a puppet to an actor who isn't here is
//       refused (a bodydrag to one is dropped silently, the drag being moot; typing goes out with to: null); a
//       sender with no actor id still reaches by name. (whisper did too until it was removed, R 10-18: now it reaches nobody)
//   UW  a 3D pose on the wire (from underwater-wire-test): orientation and locomotion relay as sent and reach a late
//       joiner's snapshot; a zero quaternion is neither relayed nor stored, and a spectator's pose is never relayed; movement writes nothing to the log;
//       an observer is sent the diver's chat and told when it leaves
// @ts-nocheck
import fs from "node:fs";
import path from "node:path";
import { ENGINE, scratch } from "../gate/common.ts";
import { tryUntil, pause } from "../gate/wait.ts";
import { suite } from "../gate/suite.ts";
import { startServer } from "../harness/harness.ts";
import { helloOf } from "../../shared/protocol/hello.js";

const root = scratch("presence");
const { ok, done } = suite("presence-check", { quiet: true, cap: 500 });
const W = path.join(root, "w"); fs.mkdirSync(W, { recursive: true });
const env = (extra = {}) => ({ ...process.env, WORLDS_DIR: W, OPT_DIR: path.join(root, "opt"), SKIP_OPT_SWEEP: "1", HOST: "127.0.0.1",
  BUN_RUNTIME_TRANSPILER_CACHE_PATH: "0", JOIN_TOKEN: "", SERVER_OPERATORS: "", TRUST_NAMES: "1", SESSIONS_PATH: path.join(root, "sessions.json"), ...extra });
const r0 = Bun.spawnSync(["bun", "tools/world.ts", "found", "glade", "--owner", "Ann"], { cwd: ENGINE, env: env() });
ok(r0.exitCode === 0, "(setup) found glade, Ann owns it", r0.stderr.toString().slice(-300));
const { port, proc, dead } = await startServer(env(), root, { from: 9420 });
process.on("exit", () => { try { proc.kill(); } catch {} });
ok(!dead, "(setup) the server is up");

async function sock(name, extra = {}) {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`); const msgs = [];
  ws.onmessage = (ev) => msgs.push(JSON.parse(String(ev.data)));
  await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
  ws.send(JSON.stringify({ type: "join", hello: helloOf(), world: "glade", id: name, avatar: "", replica: true, ...extra }));
  await tryUntil(`${name}'s join is answered`, () => msgs.some((m) => m.type === "snapshot" || m.type === "error"), { ms: 4000, step: 50 });
  const snap = msgs.find((m) => m.type === "snapshot");
  let rn = 0;
  return { ws, msgs, snap, actor: snap?.actor ?? null, send: (m) => ws.send(JSON.stringify(m)), close: () => ws.close(),
    since: (k) => msgs.slice(k),
    at: (x, z) => ws.send(JSON.stringify({ type: "pose", pose: { p: [x, 0, z], yaw: 0, speed: 0, clip: "idle" } })),
    req: async (verb, args = {}) => { const id = `q${++rn}`; ws.send(JSON.stringify({ type: "request", id, verb, args }));
      const r = await tryUntil(`the reply to ${verb}`, () => msgs.find((m) => m.type === "reply" && m.id === id), { ms: 4000, step: 50 }); return r ? r.reply : { ok: false, timeout: true }; } };
}
const named = (s) => s.snap?.you;   // the display name the server settled on
const leave = async (s) => { s.close(); await tryUntil("the socket is closed", () => s.ws.readyState === 3, { ms: 3000, step: 20 }); };

// ---- PN: no one appears under a name another account claimed ----
{ const ann = await sock("Ann"); ok(named(ann) === "Ann", "(PN setup) Ann arrives as Ann", named(ann)); await leave(ann);
  const imp = await sock("Ann.");   // folds to "ann"; a different account (local:ann.)
  ok(!!imp.snap && named(imp) !== "Ann." && /^Ann\./.test(named(imp)) && named(imp).length > 4, "PN an account arriving as an absent person's name (folded) is shown with a disambiguator", named(imp));
  await leave(imp);
  const ann2 = await sock("Ann"); ok(named(ann2) === "Ann", "PN …and the claimant still arrives as herself", named(ann2)); await leave(ann2); }

// ---- PR: presence targets resolve by identity ----
{ const bob = await sock("Bob"), carol = await sock("Carol"), mal = await sock("Mallory");
  // within reach, and both open pose and move to strangers (BC: the server checks a body's consent before forwarding)
  bob.at(0, 0); carol.at(1, 0); mal.at(0.5, 0.5);
  for (const s2 of [bob, carol]) await s2.req("consent", { move: true, touch: true });
  await mal.req("help");   // Mallory's pose is handled before this reply (Bob's and Carol's before their consent replies)
  ok(/^u-/.test(bob.actor ?? "") && /^u-/.test(carol.actor ?? ""), "(PR setup) every joiner knows its own actor id", [bob.actor, carol.actor]);
  const arrive = mal.msgs.find((m) => m.type === "arrive" && m.id === "Carol") ?? null;
  const carolActor = arrive?.actorId ?? carol.actor;
  // the actor wins over the name
  let kb = bob.msgs.length, kc = carol.msgs.length;
  mal.send({ type: "puppet", target: "Bob", targetActor: carolActor, pose: { head: [0, 0, 0, 1] } }); await tryUntil("Carol is sent the puppet", () => carol.since(kc).some((m) => m.type === "puppet"), { ms: 2000 });
  ok(carol.since(kc).some((m) => m.type === "puppet") && !bob.since(kb).some((m) => m.type === "puppet"), "PR a puppet goes to the identity named (targetActor), not whoever wears the typed name",
    { carol: carol.since(kc).map((m) => m.type), bob: bob.since(kb).map((m) => m.type) });
  kb = bob.msgs.length; kc = carol.msgs.length;
  mal.send({ type: "bodydrag", target: "Bob", targetActor: carolActor, grab: { joint: "hips" } }); await tryUntil("Carol is sent the bodydrag", () => carol.since(kc).some((m) => m.type === "bodydrag"), { ms: 2000 });
  ok(carol.since(kc).some((m) => m.type === "bodydrag") && !bob.since(kb).some((m) => m.type === "bodydrag"), "PR a bodydrag likewise", { carol: carol.since(kc).map((m) => m.type), bob: bob.since(kb).map((m) => m.type) });
  kb = bob.msgs.length; kc = carol.msgs.length;
  mal.send({ type: "typing", to: "Bob", toActor: carolActor }); await tryUntil("Bob is sent Mallory's typing", () => bob.since(kb).some((m) => m.type === "typing" && m.id === "Mallory"), { ms: 2000 });
  // typing is a broadcast; its `to` says who it's for — the identity named, by name and actor, not the typed name
  const ty = bob.since(kb).find((m) => m.type === "typing" && m.id === "Mallory");
  ok(ty && ty.to === "Carol" && ty.toActor === carolActor, "PR a typing-to names the identity (toActor), not whoever wears the typed name", { bob: bob.since(kb).filter((m) => m.type === "typing"), carol: carol.since(kc).filter((m) => m.type === "typing") });
  kb = bob.msgs.length; kc = carol.msgs.length;
  { const km0 = mal.msgs.length; mal.send({ type: "whisper", to: "Bob", toActor: carolActor, text: "for carol" }); await tryUntil("Mallory is told the whisper was removed", () => mal.since(km0).some((m) => m.type === "error" && m.refused?.code === "removed"), { ms: 2000 });
    const leaked = [...carol.since(kc), ...bob.since(kb)].some((m) => m.type === "whisper" || JSON.stringify(m).includes("for carol"));
    ok(!leaked && mal.since(km0).some((m) => m.type === "error" && m.refused?.code === "removed"), "PR a whisper (removed, R 10-18) reaches neither the identity named nor the name: the sender is told it was removed", { mal: mal.since(km0), leaked }); }
  // an actor who isn't here: refused, never re-routed by the name beside it
  kb = bob.msgs.length; const km = mal.msgs.length;
  mal.send({ type: "puppet", target: "Bob", targetActor: "u-aaaaaaaaaaaaaaaaaaaa", ragdoll: true }); await tryUntil("Mallory is told the actor isn't here", () => mal.since(km).some((m) => m.type === "error" && /isn't here/.test(m.error)), { ms: 2000 });
  ok(!bob.since(kb).some((m) => m.type === "puppet") && mal.since(km).some((m) => m.type === "error" && /isn't here/.test(m.error)), "PR an actor who isn't here is refused (the name beside it is not a fallback)", mal.since(km));
  // the old wire (an agent, an older client): a name alone still reaches its person
  kb = bob.msgs.length;
  mal.send({ type: "puppet", target: "Bob", pose: { head: [0, 0, 0, 1] } }); await tryUntil("Bob is sent Mallory's puppet", () => bob.since(kb).some((m) => m.type === "puppet" && m.by === "Mallory"), { ms: 2000 });
  ok(bob.since(kb).some((m) => m.type === "puppet" && m.by === "Mallory"), "PR a name alone (no actor id) still reaches its person", bob.since(kb).map((m) => m.type));
  ok(bob.since(kb).find((m) => m.type === "puppet")?.byActor === mal.actor, "PR the receiver is told the sender's identity too (byActor), not only a name", bob.since(kb).find((m) => m.type === "puppet"));
  bob.close(); carol.close(); mal.close(); }

// ---- BC: body consent and range at the server, before anything is forwarded ----
{ const vic = await sock("Vic"), sly = await sock("Sly");
  vic.at(0, 0); sly.at(1, 0); await vic.req("help"); await sly.req("help");   // each pose is handled before its socket's reply
  const got = (k, t) => vic.since(k).filter((m) => m.type === t);
  // the gates are exercised by Vic setting them, never by leaning on a default
  const r0 = await vic.req("consent", { move: false, touch: false }); ok(r0?.ok, "(BC1 setup) Vic turns both gates off", r0);
  let k = vic.msgs.length, ks = sly.msgs.length;
  sly.send({ type: "puppet", target: "Vic", targetActor: vic.actor, ragdoll: true }); await tryUntil("Sly is told the knock-over is refused", () => sly.since(ks).some((m) => m.type === "error" && /shove/.test(m.error)), { ms: 2000 });
  ok(got(k, "puppet").length === 0 && sly.since(ks).some((m) => m.type === "error" && /shove/.test(m.error) && /consent|isn't taking/.test(m.error)),
    "BC1 a stranger's knock-over of a body with move off is refused at the server, never forwarded", { vic: got(k, "puppet"), sly: sly.since(ks).filter((m) => m.type === "error") });
  k = vic.msgs.length; ks = sly.msgs.length;
  sly.send({ type: "puppet", target: "Vic", targetActor: vic.actor, pose: { head: [0, 0, 0, 1] } }); await tryUntil("Sly is told the pose is refused", () => sly.since(ks).some((m) => m.type === "error" && /pose/.test(m.error)), { ms: 2000 });
  ok(got(k, "puppet").length === 0 && sly.since(ks).some((m) => m.type === "error" && /pose/.test(m.error)), "BC1 …and a pose likewise", sly.since(ks));
  k = vic.msgs.length; ks = sly.msgs.length;
  sly.send({ type: "bodydrag", target: "Vic", targetActor: vic.actor, grab: { joint: "hips" } }); await tryUntil("Sly is told the grab is refused", () => sly.since(ks).some((m) => m.type === "error"), { ms: 2000 });
  ok(got(k, "bodydrag").length === 0 && sly.since(ks).some((m) => m.type === "error"), "BC1 …and a drag's grab likewise", { vic: got(k, "bodydrag"), sly: sly.since(ks) });
  // Vic turns move on: a knock-over and a grab are forwarded, within reach; a pose is touch, still off
  const r1 = await vic.req("consent", { move: true });
  ok(r1?.ok, "(BC setup) Vic turns her move gate on through the authority's consent verb", r1);
  k = vic.msgs.length;
  sly.send({ type: "puppet", target: "Vic", targetActor: vic.actor, ragdoll: true }); await tryUntil("Vic is sent the knock-over", () => got(k, "puppet").length, { ms: 2000 }); await pause("a second copy would arrive within the old window", 300);
  ok(got(k, "puppet").length === 1, "BC2 with Vic's move gate open (consent {move: true}), the knock-over is forwarded", vic.since(k).map((m) => m.type));
  k = vic.msgs.length;
  sly.send({ type: "bodydrag", target: "Vic", targetActor: vic.actor, grab: { joint: "hips" } }); await tryUntil("Vic is sent the grab", () => got(k, "bodydrag").length, { ms: 2000 }); await pause("a second copy would arrive within the old window", 300);
  ok(got(k, "bodydrag").length === 1, "BC2 …and the grab", vic.since(k).map((m) => m.type));
  k = vic.msgs.length; ks = sly.msgs.length;
  sly.send({ type: "puppet", target: "Vic", targetActor: vic.actor, pose: { head: [0, 0, 0, 1] } }); const told = await tryUntil("Sly is told the pose is refused", () => sly.since(ks).some((m) => m.type === "error" && /pose/.test(m.error)), { ms: 2000 });
  ok(!!told && got(k, "puppet").length === 0, "BC2b …but a pose is not: posing is behind the touch gate, never move (Sly is told so)", sly.since(ks));
  // range: none unless the world sets one (R 10-28 13:44; reachgate RR2 sets one)
  sly.at(20, 0); await sly.req("help"); k = vic.msgs.length;
  sly.send({ type: "puppet", target: "Vic", targetActor: vic.actor, ragdoll: true }); await tryUntil("Vic is sent the knock-over from 20 m", () => got(k, "puppet").length, { ms: 2000 });
  ok(got(k, "puppet").length === 1, "BC3 a knock-over from 20 m is forwarded: no range by default, consent decides", vic.since(k).map((m) => m.type));
  // the lists, at the server: block beats an open gate, allow beats a closed one
  sly.at(1, 0); await vic.req("consent", { block: sly.actor }); await sly.req("help");
  k = vic.msgs.length; ks = sly.msgs.length;
  sly.send({ type: "puppet", target: "Vic", targetActor: vic.actor, ragdoll: true }); await tryUntil("Sly is told the knock-over is refused", () => sly.since(ks).some((m) => m.type === "error" && /shove/.test(m.error)), { ms: 2000 });
  ok(got(k, "puppet").length === 0 && sly.since(ks).some((m) => m.type === "error" && /isn't taking shove/.test(m.error) && !/block|never/.test(m.error)), "BC4 Vic blocks Sly: his knock-over is refused though her move gate is on, in the one uniform sentence", sly.since(ks));
  await vic.req("consent", { allow: sly.actor }); k = vic.msgs.length;
  sly.send({ type: "puppet", target: "Vic", targetActor: vic.actor, pose: { head: [0, 0, 0, 1] } }); await tryUntil("Vic is sent Sly's pose", () => got(k, "puppet").length, { ms: 2000 });
  ok(got(k, "puppet").length === 1, "BC4b Vic allows Sly: his pose is forwarded though her touch gate is off", vic.since(k).map((m) => m.type));
  // an act the authority delivers: its inbox reaches Vic's socket
  const mv = [await vic.req("move", { to: [0, 0, 0] }), await sly.req("move", { to: [1, 0, 0] })];   // the authority's body track (a client's first move is its arrival)
  ok(mv.every((r) => r?.ok), "(BC5 setup) both bodies are on the authority's track", mv);
  k = vic.msgs.length;
  const acted = await sly.req("body", { to: vic.actor, kind: "pose", spec: { head: [0, 0, 0, 1] } });
  await tryUntil("the act reaches Vic's socket", () => vic.since(k).some((m) => m.type === "body-inbox" && m.messages?.some((x) => x.type === "body")), { ms: 2000 });
  ok(acted?.outcome === "allowed" && vic.since(k).some((m) => m.type === "body-inbox" && m.messages?.some((x) => x.type === "body" && x.kind === "pose" && x.from === sly.actor)), "BC5 an act the authority admits (body {to, kind}) reaches the person's socket (the inbox is forwarded)",
    { acted, vic: vic.since(k).filter((m) => m.type === "body-inbox") });
  // yourself: always
  k = vic.msgs.length;
  vic.send({ type: "puppet", target: "Vic", targetActor: vic.actor, ragdoll: true }); await tryUntil("Vic is sent her own knock-over", () => got(k, "puppet").length, { ms: 2000 }); await pause("a second copy would arrive within the old window", 300);
  ok(got(k, "puppet").length === 1, "BC6 your own body is always yours to knock over", vic.since(k).map((m) => m.type));
  vic.close(); sly.close(); }

// ---- UW: a 3D pose on the wire (moved from underwater-wire-test, #333 backlog G4-198, G6-148) ----
{ const jsonl = path.join(W, "glade", "world.jsonl"), logAt = fs.readFileSync(jsonl, "utf8").trim().split("\n").length;
  const frames = (s, id, k = 0) => s.since(k).filter((m) => m.type === "frame" && m.poses?.[id]).map((m) => m.poses[id]);
  const diver = await sock("Diver"), watch = await sock("Watcher", { spectate: true });
  const pose = { p: [12, -30, 8], yaw: 0.2, speed: 1.4, clip: "walk", q: [0, 0, 0, 1], locomotion: { mode: "swim", body: "diver", medium: "water" } };
  diver.send({ type: "pose", pose });
  await tryUntil("the diver's pose is relayed", () => frames(watch, "Diver").length, { ms: 4000, step: 20 });
  ok(JSON.stringify(frames(watch, "Diver")[0]) === JSON.stringify(pose), "UW1 a 3D pose (orientation q, locomotion metadata) is relayed as sent", frames(watch, "Diver"));
  const late = await sock("Late", { spectate: true });
  ok(JSON.stringify(late.snap?.present?.find((p) => p.id === "Diver")?.pose) === JSON.stringify(pose), "UW2 …and a late joiner's snapshot carries it", late.snap?.present);
  // the barrier, not a sleep: each socket's request is answered after its pose is handled, and a pose staged after both
  // rides the same frame or a later one, so once it arrives any frame carrying theirs has too
  const k = late.msgs.length, tick = await sock("Tick");
  // the invalid sample is marked (x = 13) so a frame carrying it in any form is seen, a q "repaired" to identity included
  diver.send({ type: "pose", pose: { ...pose, p: [13, -30, 8], q: [0, 0, 0, 0] } }); watch.send({ type: "pose", pose });
  // both replies must be real ones: req returns {timeout: true} at its deadline, and then the bad pose may not be handled
  // yet, though Tick's pose is relayed (#381 bot review 4)
  const synced = [await diver.req("help"), await watch.req("help")];
  ok(synced.every((r) => r?.ok === true), "(UW setup) the diver's and the watcher's help requests were answered ok: each pose before them was handled", synced);
  tick.at(1, 1);
  const barrier = synced.every((r) => r?.ok === true) && await tryUntil("a pose sent after both is relayed", () => frames(late, "Tick", k).length, { ms: 4000, step: 20 });
  ok(!!barrier && !frames(late, "Diver", k).some((p) => p.p?.[0] === 13 || p.q?.[3] === 0), "UW3 a pose with a zero quaternion is dropped, not relayed (in no form, repaired or not)", frames(late, "Diver", k));
  ok(!!barrier && frames(late, "Watcher", k).length === 0, "UW4 a spectator's pose is never relayed", frames(late, "Watcher", k));
  // UW3's stored side (underwater-wire W3): the dropped pose is not kept either, so a joiner after it gets the last valid one
  const later = await sock("Later", { spectate: true });
  const held = later.snap?.present?.find((p) => p.id === "Diver")?.pose;
  ok(!!barrier && JSON.stringify(held) === JSON.stringify(pose), "UW8 …nor stored: a later joiner's snapshot holds the diver's last valid pose", held);
  // the control: a say from the diver IS in the log, so the log was read and the actor ids match
  const kw = watch.msgs.length;
  await diver.req("say", { text: "underwater wire check" });
  const heard = await tryUntil("Watcher is sent the diver's say", () => watch.since(kw).some((m) => m.type === "log" && (m.entries ?? []).some((e) => e.kind === "say" && e.actor === diver.actor && e.body?.text === "underwater wire check")), { ms: 4000, step: 20 });
  ok(!!heard, "UW6 the observer is sent the diver's chat", watch.since(kw).map((m) => m.type));
  const entries = fs.readFileSync(jsonl, "utf8").trim().split("\n").slice(logAt).map((l) => JSON.parse(l));
  const ours = new Set([diver.actor, watch.actor, late.actor, tick.actor, later.actor].filter(Boolean)), theirs = entries.filter((e) => ours.has(e.actor));
  // every entry since logAt, whoever wrote it: a move logged with no actor, or as system, is caught too, and so is a second
  // say, which is not the control's (#381 bot review 10)
  const only = entries.length === 1 ? entries[0] : null;
  ok(ours.size === 5 && theirs.length === 1 && only?.kind === "say" && only.actor === diver.actor && only.body?.text === "underwater wire check",
    "UW5 movement is never authored: the only log entry is the control's say", entries.map((e) => [e.kind, e.op ?? e.verb, e.actor ?? null]));
  const kl = watch.msgs.length;
  diver.close();
  const left = await tryUntil("Watcher is told the diver left", () => watch.since(kl).some((m) => m.type === "leave" && m.id === "Diver"), { ms: 4000, step: 20 });
  ok(!!left, "UW7 the observer sees the diver leave", watch.since(kl).map((m) => [m.type, m.id]));
  for (const s of [watch, late, tick, later]) s.close(); }

try { proc.kill(); } catch {}
done();
