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
import crypto from "node:crypto";
import { ENGINE, scratch } from "../gate/common.ts";
import { tryUntil, pause } from "../gate/wait.ts";
import { suite } from "../gate/suite.ts";
import { startServer } from "../harness/harness.ts";
import { helloOf } from "../../shared/protocol/hello.js";
import { makeReplica } from "../../shared/protocol/replica.js";
import { readLog } from "../../shared/protocol/fold.js";
import { auditScripts } from "../../shared/protocol/script-audit.js";
import { runScript } from "../../shared/protocol/sandbox.js";
import { SpeechGate } from "../../server/speech-gate.ts";
import { openLive } from "../../server/live-host.ts";
import { request as authRequest } from "../../shared/protocol/authority.js";
import { WorldAgent } from "../../mcpl/agent.ts";

const root = scratch("presence");
const { ok, done } = suite("presence-check", { quiet: true, cap: 500 });
const W = path.join(root, "w"); fs.mkdirSync(W, { recursive: true });
const env = (extra = {}) => ({ ...process.env, WORLDS_DIR: W, OPT_DIR: path.join(root, "opt"), SKIP_OPT_SWEEP: "1", HOST: "127.0.0.1",
  BUN_RUNTIME_TRANSPILER_CACHE_PATH: "0", JOIN_TOKEN: "", SERVER_OPERATORS: "", TRUST_NAMES: "1", SESSIONS_PATH: path.join(root, "sessions.json"), ...extra });
const r0 = Bun.spawnSync(["bun", "tools/world.ts", "found", "glade", "--owner", "Ann"], { cwd: ENGINE, env: env() });
ok(r0.exitCode === 0, "(setup) found glade, Ann owns it", r0.stderr.toString().slice(-300));
Bun.spawnSync(["bun", "tools/world.ts", "found", "dell", "--owner", "Ann"], { cwd: ENGINE, env: env() });
const { port, proc, dead } = await startServer(env(), root, { from: 9420 });
process.on("exit", () => { try { proc.kill(); } catch {} });
ok(!dead, "(setup) the server is up");

async function sock(name, extra = {}) {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`); const msgs = [];
  const pending = new Map();
  ws.onmessage = (ev) => {
    const m = JSON.parse(String(ev.data));
    msgs.push(m);
    if (m.type === "reply" && m.id && pending.has(m.id)) {
      const resolve = pending.get(m.id);
      pending.delete(m.id);
      resolve(m.reply);
    }
  };
  await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
  ws.send(JSON.stringify({ type: "join", hello: helloOf(), world: "glade", id: name, avatar: "", replica: true, ...extra }));
  await tryUntil(`${name}'s join is answered`, () => msgs.some((m) => m.type === "snapshot" || m.type === "error"), { ms: 4000, step: 50 });
  const snap = msgs.find((m) => m.type === "snapshot");
  let rn = 0;
  return { ws, msgs, snap, actor: snap?.actor ?? null, send: (m) => ws.send(JSON.stringify(m)), close: () => ws.close(),
    since: (k) => msgs.slice(k),
    at: (x, z) => ws.send(JSON.stringify({ type: "pose", pose: { p: [x, 0, z], yaw: 0, speed: 0, clip: "idle" } })),
    req: (verb, args = {}) => new Promise((resolve) => {
      const id = `q${++rn}`;
      const timer = setTimeout(() => { if (pending.delete(id)) resolve({ ok: false, timeout: true }); }, 4000);
      pending.set(id, (reply) => { clearTimeout(timer); resolve(reply); });
      ws.send(JSON.stringify({ type: "request", id, verb, args }));
    }) };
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
  // hidden by Vic (`unheard`): his acts are refused as a block's are, though she allows him; nothing of it is kept, so a new
  // connection that hides nobody starts open, whatever became of the one that hid him
  { const push = async (v) => { const n = v.msgs.length, m = sly.msgs.length; sly.send({ type: "puppet", target: "Vic", targetActor: v.actor, pose: { head: [0, 0, 0, 1] } });
      await tryUntil("Sly's pose is forwarded or refused", () => v.since(n).some((x) => x.type === "puppet") || sly.since(m).some((x) => x.type === "error"), { ms: 2000 });
      return sly.since(m).find((x) => x.type === "error")?.error ?? "forwarded"; };
    const elsewhere = await sock("Vic", { world: "dell" }); const file = () => fs.readFileSync(path.join(W, "glade", "consent.json"), "utf8"), before = file();
    elsewhere.at(0, 0); await elsewhere.req("consent", { allow: sly.actor }); elsewhere.send({ type: "unheard", hidden: [sly.actor], muted: [] }); await elsewhere.req("help");
    const other = await push(vic);   // hidden in another world only
    vic.send({ type: "unheard", hidden: [], muted: [sly.actor] }); await vic.req("help"); const muted = await push(vic);
    vic.send({ type: "unheard", hidden: [sly.actor], muted: [] }); await vic.req("help"); const hid = await push(vic);
    await vic.req("consent", { touch: false, unlist: sly.actor }); vic.send({ type: "unheard", hidden: [], muted: [] }); await vic.req("help"); const off = await push(vic); await vic.req("consent", { allow: sly.actor });
    ok(other === "forwarded" && muted === "forwarded" && /isn't taking pose/.test(hid) && hid === off, "BC7 someone Vic hides is refused though she allows him, in the very words of a gate that is off; someone she only muted isn't", { other, muted, hid, off });
    vic.send({ type: "unheard", hidden: [sly.actor], muted: [] }); await vic.req("help"); await leave(vic);
    const back = await sock("Vic"); back.at(0, 0); await back.req("help");
    ok(await push(back) === "forwarded" && file() === before, "BC8 Vic hid him here, left and stopped elsewhere: back here he may, and the world's consent file never changed", { file: file() });
    // everything one person sends the others says whose it is, by identity: a hidden one's is dropped by that alone
    const n = back.msgs.length; for (const m of [{ type: "typing" }, { type: "caption", text: "x" }, { type: "anim", dur: 1, tracks: {} }, { type: "anim", stop: true }]) sly.send(m);
    await tryUntil("Vic is sent all four", () => back.since(n).filter((m) => m.id === "Sly").length >= 4, { ms: 2000 });
    ok(back.since(n).filter((m) => m.id === "Sly").length === 4 && back.since(n).every((m) => m.id !== "Sly" || m.byActor === sly.actor), "BC9 a typing cue, a caption and an animation each carry their sender's identity", back.since(n));
    vic.close = () => { back.close(); elsewhere.close(); }; Object.assign(vic, { msgs: back.msgs, since: back.since, send: back.send, req: back.req, at: back.at }); }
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
  const diver = await sock("Diver"), watch = await sock("Ann", { spectate: true });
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
  ok(!!barrier && frames(late, "Ann", k).length === 0, "UW4 a spectator's pose is never relayed", frames(late, "Ann", k));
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

// ---- SP: proximity speech, audio-volumes, zero live timing leak, after cursor, earmuffs (#67) ----
{ const ann = await sock("Ann"), spk = await sock("Speaker"), near = await sock("Near"), far = await sock("Far");
  const farRep = makeReplica(); farRep.adopt(far.snap);
  const feedFar = (k0) => {
    const res = [];
    for (const m of far.since(k0)) if (m.type === "log") res.push(farRep.ingest(m.entries ?? [], m.from ?? -1, m.names, m.after, m.speech));
    return res;
  };
  let kFarRep = 0;
  spk.at(0, 0); near.at(2, 0); far.at(40, 0);
  await Promise.all([spk.req("help"), near.req("help"), far.req("help")]);
  feedFar(kFarRep); kFarRep = far.msgs.length;

  // SP1: open-air proximity + zero live bytes on Far + loudness/distance on Near + `after` cursor advances cleanly + history filters out-of-range
  const kn = near.msgs.length, kf = far.msgs.length;
  const s1 = await spk.req("say", { text: "close-only" });
  const nearLog = await tryUntil("Near receives close-only", () => near.since(kn).find((m) => m.type === "log" && (m.entries ?? []).some((e) => e.body?.text === "close-only")), { ms: 3000, step: 20 });
  await pause("confirm zero live bytes to out-of-range Far", 150);
  const farLogDuringWithheld = far.since(kf).filter((m) => m.type === "log");
  const spMeta = nearLog?.speech?.[String(s1.seq)];
  ok(!!nearLog && spMeta?.loudness === 1 && spMeta?.distance === 2 && farLogDuringWithheld.length === 0,
    "SP1 open-air proximity delivers with loudness/distance to Near and sends 0 log bytes live to out-of-range Far",
    { spMeta, farLogCount: farLogDuringWithheld.length });
  // Move Speaker beside Far and speak again: Far gets `after` matching its previous head so replica advances without resync
  spk.at(38, 0); await spk.req("help");
  const kf2 = far.msgs.length;
  await spk.req("say", { text: "now-close" });
  const farClose = await tryUntil("Far receives now-close", () => far.since(kf2).find((m) => m.type === "log" && (m.entries ?? []).some((e) => e.body?.text === "now-close")), { ms: 3000, step: 20 });
  const farIngests = feedFar(kFarRep); kFarRep = far.msgs.length;
  const farHist = await far.req("history", { limit: 50 });
  const farHistTexts = (farHist.entries ?? []).map((e) => e.body?.text ?? e.text);
  ok(!!farClose && typeof farClose.after === "number" && farIngests.length === 1 && farIngests[0].resync === false
    && farHistTexts.includes("now-close") && !farHistTexts.includes("close-only"),
    "SP1b next audible say carries `after` cursor so replica advances with zero resync, and history never leaks withheld out-of-range says",
    { after: farClose?.after, farIngests, farHistTexts });

  // SP1c (review MUST #4): brand-new actor whose first log entry is a withheld say still delivers their display name on their next audible entry
  const newbie = await sock("Newbie");
  newbie.at(0, 0); await newbie.req("help");
  const kfNew = far.msgs.length;
  await newbie.req("say", { text: "newbie-far" });
  await pause("confirm zero bytes on newbie first withheld say", 100);
  const farSawNewbieFar = far.since(kfNew).some((m) => m.type === "log");
  newbie.at(39, 0); await newbie.req("help");
  const kfNew2 = far.msgs.length;
  await newbie.req("say", { text: "newbie-close" });
  const farNewbieLog = await tryUntil("Far receives newbie-close", () => far.since(kfNew2).find((m) => m.type === "log" && (m.entries ?? []).some((e) => e.body?.text === "newbie-close")), { ms: 3000, step: 20 });
  ok(!farSawNewbieFar && farNewbieLog?.names?.[newbie.actor] === "Newbie",
    "SP1c new actor whose first log entry was withheld still delivers their display name on their next audible entry",
    { farSawNewbieFar, names: farNewbieLog?.names, actor: newbie.actor });
  newbie.close();

  // SP1d (PA + PF + WS history + readableSays/chatTotal + performed gate + spectator earmuffs refusal):
  //   - non-readChat spectator & aux leg for Far (body at [40,0,0]) hear 0 bytes on open-air say at spawn [0,0,0]
  //   - typing follows the same proximity gate as say (Near gets it, Far gets 0 bytes)
  //   - WS history (worldlog.readHistory) and snapshot chatTotal (readableSays) both filter out withheld says
  //   - voice attest -> performed reaches Near (who heard the say) and sends 0 bytes to Far (who didn't)
  const proxSpec = await sock("ProxSpec", { spectate: true });
  const farAux = await sock("Far", { surface: "x" });
  const spkVoice = await sock("Speaker", { surface: "voice" });
  spk.at(0, 0); near.at(2, 0); far.at(40, 0);
  await Promise.all([spk.req("help"), near.req("help"), far.req("help")]);
  const ksP = proxSpec.msgs.length, kfa = farAux.msgs.length, knP = near.msgs.length, kfP = far.msgs.length;
  spk.send({ type: "typing", state: "mic" });
  const sayAtt = await spk.req("say", { text: "attested-close" });
  const nearGotTyp = await tryUntil("Near gets proximity typing", () => near.since(knP).some((m) => m.type === "typing" && m.id === "Speaker"), { ms: 2000, step: 20 });
  const nearGotAttSay = await tryUntil("Near hears attested-close", () => near.since(knP).find((m) => m.type === "log" && (m.entries ?? []).some((e) => e.body?.text === "attested-close")), { ms: 3000, step: 20 });
  const attIdx = (nearGotAttSay?.entries ?? []).findIndex((e) => e.body?.text === "attested-close");
  const attLogSeq = attIdx >= 0 && Number.isInteger(nearGotAttSay?.from) ? nearGotAttSay.from + attIdx : -1;
  if (attLogSeq >= 0 && spkVoice.snap?.gen != null) {
    const digest = crypto.createHash("sha256").update("attested-close").digest("hex");
    spkVoice.send({ type: "attest", seq: attLogSeq, digest, gen: spkVoice.snap.gen });
  }
  const nearGotPerf = await tryUntil("Near receives performed for audible say", () => near.since(knP).some((m) => m.type === "performed" && m.seq === attLogSeq), { ms: 2000, step: 20 });
  await pause("confirm PA/PF/performed zero leakage", 150);
  const specGotOpen = proxSpec.since(ksP).some((m) => m.type === "log" || m.type === "typing" || m.type === "performed" || m.type === "speech-state");
  const farAuxGotOpen = farAux.since(kfa).some((m) => m.type === "log" || m.type === "typing" || m.type === "performed");
  const farGotTypOrPerf = far.since(kfP).some((m) => m.type === "typing" || m.type === "performed" || m.type === "log");
  // WS history (worldlog.readHistory) + spectator snapshot chatTotal (readableSays) without displacing primary sockets
  const kfH = far.msgs.length;
  far.send({ type: "history", reqId: "ws-h1", limit: 50 });
  const wsHist = await tryUntil("Far receives WS history reply", () => far.since(kfH).find((m) => m.type === "history" && m.reqId === "ws-h1"), { ms: 2000, step: 20 });
  const wsHistTexts = (wsHist?.entries ?? []).map((e) => e.args?.text);
  const far2 = await sock("Far", { spectate: true });
  const ann2 = await sock("Ann", { spectate: true });
  ok(sayAtt.ok && !!nearGotTyp && !!nearGotPerf && !specGotOpen && !farAuxGotOpen && !farGotTypOrPerf
    && wsHistTexts.includes("now-close") && !wsHistTexts.includes("close-only") && !wsHistTexts.includes("attested-close")
    && typeof far2.snap?.chat?.chatTotal === "number" && typeof ann2.snap?.chat?.chatTotal === "number"
    && far2.snap.chat.chatTotal === 2 && far2.snap.chat.chatTotal < ann2.snap.chat.chatTotal,
    "SP1d PA spectator & aux leg hear 0 at spawn, PF typing gated, performed gated, WS history & chatTotal filtered",
    { nearGotTyp, nearGotPerf, specGotOpen, farAuxGotOpen, farGotTypOrPerf, wsHistTexts, farTot: far2.snap?.chat?.chatTotal, annTot: ann2.snap?.chat?.chatTotal });
  for (const s of [proxSpec, farAux, spkVoice, far2, ann2]) s.close();

  // SP2: privacy booth (inOut=0, outIn=0) + honest speech-state disclosure (private booth + PE attenuated room notice)
  const tf0 = (pos) => ({ pos, q: [0, 0, 0, 1], scale: [1, 1, 1] });
  const boothR = await ann.req("create", { components: { transform: tf0([60, 0, 0]), zone: { shape: "box", size: [4, 4, 4] }, "audio-volume": { label: "Confessional", inOut: 0, outIn: 0 } } });
  const studyR = await ann.req("create", { components: { transform: tf0([80, 0, 0]), zone: { shape: "box", size: [4, 4, 4] }, "audio-volume": { label: "Study", inOut: 0.3, outIn: 1 } } });
  const boothId = boothR.refs?.[0]?.id, studyId = studyR.refs?.[0]?.id;
  const inA = await sock("InA"), inB = await sock("InB"), out = await sock("Out"), spec = await sock("BoothSpec", { spectate: true });
  const kaSt = inA.msgs.length, koSt = out.msgs.length;
  inA.at(60, 0); inB.at(61, 0); out.at(80, 0);
  const boothState = await tryUntil("InA receives debounced booth speech-state", () => inA.since(kaSt).find((m) => m.type === "speech-state" && m.zone?.id === boothId), { ms: 2000, step: 30 });
  const studyState = await tryUntil("Out receives debounced study speech-state", () => out.since(koSt).find((m) => m.type === "speech-state" && m.zone?.id === studyId), { ms: 2000, step: 30 });
  const kaModOff = inA.msgs.length;
  await ann.req("set", { id: "@world", component: "role-defs", value: { moderator: { can: { readChat: false } } } });
  const boothOwnersOnly = await tryUntil("InA receives updated booth notice after role-defs removes moderator readChat", () => inA.since(kaModOff).find((m) => m.type === "speech-state" && m.zone?.id === boothId && /read all chat here \(owners, and anyone else the owners have given it to\)/i.test(m.zone?.notice ?? "")), { ms: 2000, step: 30 });
  const kaModOn = inA.msgs.length;
  await ann.req("set", { id: "@world", component: "role-defs", value: { moderator: { can: { readChat: true } } } });
  const boothModBack = await tryUntil("InA receives updated booth notice after role-defs restores moderator readChat", () => inA.since(kaModOn).find((m) => m.type === "speech-state" && m.zone?.id === boothId && /read all chat here \(owners, moderators, and anyone else the owners have given it to\)/i.test(m.zone?.notice ?? "")), { ms: 2000, step: 30 });
  ok(!!boothState && boothState.zone?.private === true && /read all chat here \(owners, moderators, and anyone else the owners have given it to\)/i.test(boothState.zone?.notice ?? "")
    && !!boothOwnersOnly && /^Confessional changed:.*read all chat here \(owners, and anyone else the owners have given it to\)/i.test(boothOwnersOnly.zone?.notice ?? "")
    && !!boothModBack && /^Confessional changed:.*read all chat here \(owners, moderators, and anyone else the owners have given it to\)/i.test(boothModBack.zone?.notice ?? "")
    && !!studyState && studyState.zone?.private === false && /Voice is quieter outside.*text still reaches/i.test(studyState.zone?.notice ?? ""),
    "SP2 speech-state gives honest live readChat-role notice for inOut===0 (S5) including role-defs edits, and attenuated text-range notice for 0<inOut<1 (PE)",
    { boothR, boothState, boothOwnersOnly, boothModBack, studyState });

  out.at(63, 0); await Promise.all([inA.req("help"), inB.req("help"), out.req("help")]);
  const kb2 = inB.msgs.length, ko2 = out.msgs.length, ks2 = spec.msgs.length;
  await inA.req("say", { text: "booth-secret" });
  inA.send({ type: "caption", text: "booth-caption" });
  inA.send({ type: "typing", state: "mic" });
  const inBGotSay = await tryUntil("InB hears booth-secret", () => inB.since(kb2).some((m) => m.type === "log" && (m.entries ?? []).some((e) => e.body?.text === "booth-secret")), { ms: 3000, step: 20 });
  const inBGotCap = await tryUntil("InB receives booth-caption", () => inB.since(kb2).some((m) => m.type === "caption" && m.text === "booth-caption"), { ms: 3000, step: 20 });
  const inBGotTyp = await tryUntil("InB receives booth typing", () => inB.since(kb2).some((m) => m.type === "typing" && m.id === "InA"), { ms: 3000, step: 20 });
  await pause("confirm zero bytes to Out (3 m away) and Spec", 150);
  const outGotSecret = out.since(ko2).some((m) => m.type === "log" || m.type === "caption" || (m.type === "typing" && m.id === "InA"));
  const specGotSecret = spec.since(ks2).some((m) => m.type === "log" || m.type === "caption" || (m.type === "typing" && m.id === "InA"));
  const outHist = await out.req("history", { limit: 50 });
  const annHist = await ann.req("history", { limit: 50 });
  const outTexts = (outHist.entries ?? []).map((e) => e.body?.text ?? e.text);
  const annTexts = (annHist.entries ?? []).map((e) => e.body?.text ?? e.text);
  ok(!!inBGotSay && !!inBGotCap && !!inBGotTyp && !outGotSecret && !specGotSecret && !outTexts.includes("booth-secret") && annTexts.includes("booth-secret"),
    "SP2b inOut=0 booth delivers live say+caption+typing inside, sends 0 bytes to Out (3 m) and spectator, hides from Out history, keeps owner readChat history",
    { inBGotSay, inBGotCap, inBGotTyp, outGotSecret, specGotSecret, outHas: outTexts.includes("booth-secret"), annHas: annTexts.includes("booth-secret") });

  // SP2d (PB): builder wraps booth in a larger higher-priority audio-volume (audio-volume stays a normal builder component per Rab) —
  //            booth stays private and notice stays private
  await ann.req("set", { id: "@world", component: `roles:${out.actor}`, value: { role: "builder" } });
  const wrapR = await out.req("create", { components: { transform: tf0([60, 0, 0]), zone: { shape: "box", size: [20, 4, 20], priority: 10 }, "audio-volume": { label: "Confessional", inOut: 1, outIn: 1 } } });
  const wrapId = wrapR.refs?.[0]?.id;
  const koPb = out.msgs.length;
  await inA.req("say", { text: "still-isolated-under-wrapper" });
  await pause("confirm PB wrapper does not dissolve booth", 150);
  const outGotWrapped = out.since(koPb).some((m) => m.type === "log" && (m.entries ?? []).some((e) => e.body?.text === "still-isolated-under-wrapper"));
  const inALastSt = [...inA.msgs].reverse().find((m) => m.type === "speech-state");
  ok(wrapR.ok && !outGotWrapped && inALastSt?.zone?.private === true && /read all chat here \(owners, moderators, and anyone else the owners have given it to\)/i.test(inALastSt?.zone?.notice ?? ""),
    "SP2d PB higher-priority enclosing volume authored by builder cannot dissolve an inOut===0 booth or spoof its privacy state",
    { wrapR: wrapR.ok, outGotWrapped, inALastSt });
  await out.req("delete", { id: wrapId });

  // SP2e (N-flicker + S4): stepping 1 frame outside the booth during the 250 ms debounce — even with an earmuffs update (S4) —
  //                        keeps the fail-private hold so Out standing right beside InA does NOT hear the say.
  //                        Send at(60, 0) immediately after the say request (not after awaiting disk fsync) so a slow CI
  //                        runner (>250 ms fsync) doesn't leave InA outside past the debounce before SP2c disables the booth.
  const koFlick = out.msgs.length;
  inA.at(63, 0);
  inA.send({ type: "earmuffs", radius: 10 });
  const flickP = inA.req("say", { text: "flicker-secret" });
  inA.at(60, 0);
  inA.send({ type: "earmuffs", radius: null });
  await flickP;
  await pause("confirm N-flicker + S4 fails private during 250 ms debounce", 120);
  const outGotFlicker = out.since(koFlick).some((m) => m.type === "log" && (m.entries ?? []).some((e) => e.body?.text === "flicker-secret"));
  ok(!outGotFlicker, "SP2e N-flicker + S4 stepping 1 frame outside booth + earmuffs keeps fail-private hold", { outGotFlicker });
  // Ensure InA's confirmed state is still private inside boothId before SP2c disables boothId
  await tryUntil("InA is confirmed private in booth before SP2c", () => {
    const last = [...inA.msgs].reverse().find((m) => m.type === "speech-state");
    return last?.zone?.id === boothId && last?.zone?.private === true;
  }, { ms: 2000, step: 20 });

  // SP2c (N-edit + privacyLost 1 s grace hold): disabled:true sends immediate privacyLost notice, holds in-flight say past
  //                                             180 ms (kills 1000→100 ms grace mutant), and delivers once 1 s expires
  const kaDis = inA.msgs.length;
  await ann.req("set", { id: boothId, component: "disabled", value: true });
  const lostSt = await tryUntil("InA receives immediate privacyLost notice when booth disabled", () => inA.since(kaDis).find((m) => m.type === "speech-state" && m.privacyLost === true), { ms: 2000, step: 20 });
  await pause("still inside 1 s grace hold (past 100 ms)", 180);
  const koGrace = out.msgs.length;
  await inA.req("say", { text: "in-flight-during-grace" });
  await pause("confirm in-flight say stays withheld during 1 s privacyLost grace hold", 150);
  const outGotGrace = out.since(koGrace).some((m) => m.type === "log" && (m.entries ?? []).some((e) => e.body?.text === "in-flight-during-grace"));
  await pause("let 1 s privacyLost grace hold expire", 780);
  const ko3 = out.msgs.length;
  await inA.req("say", { text: "door-open" });
  const outGotOpen = await tryUntil("Out hears door-open after privacyLost grace expires", () => out.since(ko3).some((m) => m.type === "log" && (m.entries ?? []).some((e) => e.body?.text === "door-open")), { ms: 3000, step: 20 });
  ok(!!lostSt && /no longer private/i.test(lostSt.notice ?? "") && !outGotGrace && !!outGotOpen,
    "SP2c N-edit disabling audio-volume sends immediate privacyLost notice, holds 1 s grace (past 250 ms), then opens the door",
    { lostSt, outGotGrace, outGotOpen });

  // SP3 (PD + #505 outIn=0): listening-bug script placed INSIDE a re-enabled inOut=0, outIn=0 booth (non-readChat builder sponsor)
  //                          gets 0 triggers on booth speech AND 0 triggers on outside speech; once moved outside it fires on public speech
  await ann.req("set", { id: boothId, component: "disabled", value: false });
  const upBug = await out.req("upload", { text: `world.on("say", (ev) => { world.set("self", "label", "heard:" + ev.text); });\n` });
  const bugR = await out.req("create", { components: { transform: tf0([60, 0, 0]), label: "silent", "script:bug": { src: upBug.src, scope: { ids: "self", comps: ["label"] }, on: ["say"] } } });
  const bugId = bugR.refs?.[0]?.id;
  await inA.req("say", { text: "still-private" });
  await pause("give any errant script trigger time to fire", 200);
  const bugBefore = (await out.req("inspect", { id: bugId }))?.components?.label ?? null;
  await out.req("say", { text: "blocked-by-outIn" });
  await pause("give any errant outIn=0 script trigger time to fire", 150);
  const bugOutIn = (await out.req("inspect", { id: bugId }))?.components?.label ?? null;
  await out.req("set", { id: bugId, component: "transform", value: tf0([63, 0, 0]) });
  await out.req("say", { text: "public-word" });
  const bugAfter = await tryUntil("listening-bug hears public speech once moved outside booth", async () => {
    const r = await out.req("inspect", { id: bugId });
    return r?.components?.label === "heard:public-word" ? r.components.label : null;
  }, { ms: 2000, step: 50 });
  await out.req("set", { id: bugId, component: "transform", value: tf0([60, 0, 0]) });
  ok(upBug.ok && bugR.ok && bugBefore === "silent" && bugOutIn === "silent" && bugAfter === "heard:public-word",
    "SP3 PD + #505 builder script inside an inOut=0,outIn=0 booth gets 0 booth & 0 outside triggers, then fires once moved outside",
    { bugBefore, bugOutIn, bugAfter, upBug: upBug.ok, bugR: bugR.ok });

  // SP3b + SP3c (PC + N-seq + N-audit): owner's readChat-sponsored script chain firing on booth speech redacts console ring for Out,
  //                                     anonymizes trigger/event.by/event.seq AND omits body.seq, and passes auditScripts with 0 flags
  const upLog = await ann.req("upload", { text: `world.on("say", (ev) => { console.log("secret-ring:" + ev.text); world.set("self", "label", "tick"); if (ev.text === "ring-secret") world.say("parrot-echo"); });\n` });
  const upParrot2 = await ann.req("upload", { text: `world.on("say", (ev) => { if (ev.text === "parrot-echo") world.set("self", "label", "chained"); });\n` });
  const inScrR = await ann.req("create", { components: { transform: tf0([60, 0, 0]), label: "init", "script:ear": { src: upLog.src, scope: { ids: "self", comps: ["label"], say: true }, on: ["say"] } } });
  const inScr2R = await ann.req("create", { components: { transform: tf0([60, 0, 0]), label: "init2", "script:ear2": { src: upParrot2.src, scope: { ids: "self", comps: ["label"] }, on: ["say"] } } });
  const inScrId = inScrR.refs?.[0]?.id, inScr2Id = inScr2R.refs?.[0]?.id;
  const koPc = out.msgs.length;
  await inA.req("say", { text: "ring-secret" });
  const annDbgSeen = await tryUntil("owner sees ring-secret in scripts ring", async () => {
    const r = await ann.req("scripts", { id: inScrId });
    return JSON.stringify(r).includes("secret-ring:ring-secret");
  }, { ms: 2000, step: 50 });
  const chainedSeen = await tryUntil("parrot chain ran second booth script", async () => {
    const r = await ann.req("inspect", { id: inScr2Id });
    return r?.components?.label === "chained";
  }, { ms: 2000, step: 50 });
  const outScrAct = await tryUntil("Out sees anonymized script request entry", () =>
    out.since(koPc).flatMap((m) => (m.type === "log" ? m.entries ?? [] : [])).find((e) => e.kind === "request" && e.verb === "script" && e.actor === `script:${inScrId}`),
    { ms: 2000, step: 20 });
  const outScripts = await out.req("scripts", { id: inScrId });
  const koDbg = out.msgs.length;
  out.send({ type: "debug", reqId: "d1", script: `${inScrId}/ear` });
  const outDbg = await tryUntil("Out receives debug script answer", () => out.since(koDbg).find((m) => m.type === "debug" && m.reqId === "d1"), { ms: 2000, step: 30 });
  const outScriptsStr = JSON.stringify(outScripts), outDbgStr = JSON.stringify(outDbg);
  // N-audit: run real auditScripts on this world's log (including the 2-step booth parrot chain) — 0 flags (no input, no depth mismatch)
  const wDir = path.join(W, "glade");
  const wLog = readLog(fs.readFileSync(path.join(wDir, "world.jsonl")));
  const getBlob = (h) => JSON.parse(fs.readFileSync(path.join(wDir, "blobs", `${String(h).replace(/[^a-z0-9]/g, "-")}.json`), "utf8"));
  const audit = auditScripts(wLog, getBlob, { run: runScript });
  // S7 + MUST #3: forging private:true with a trigger, non-readChat sponsor, tampered src, or expired timed grant MUST be
  //               flagged; a real sponsor granted timed readChat AFTER authoring their script MUST pass with 0 flags
  const privIdx = wLog.findIndex((e) => e?.kind === "request" && e?.verb === "script" && e?.body?.private === true);
  const forgedTrig = wLog.map((e, i) => (i === privIdx ? { ...e, body: { ...e.body, trigger: { actor: "u-fake", seq: i - 1 } } } : e));
  const forgedSpon = wLog.map((e, i) => (i === privIdx ? { ...e, body: { ...e.body, sponsor: out.actor } } : e));
  const forgedSrc = wLog.map((e, i) => (i === privIdx ? { ...e, body: { ...e.body, src: "sha256:" + "0".repeat(64) } } : e));
  const flagTrig = auditScripts(forgedTrig, getBlob, { run: runScript }).flags.some((f) => f.check === "private-trigger");
  const flagSpon = auditScripts(forgedSpon, getBlob, { run: runScript }).flags.some((f) => f.check === "private-sponsor");
  const flagSrc = auditScripts(forgedSrc, getBlob, { run: runScript }).flags.some((f) => f.check === "src");
  // Real late timed readChat grant to `out` (whose script `bugId` was authored earlier in SP3 without readChat)
  await ann.req("set", { id: "@world", component: `roles:${out.actor}`, value: { role: "builder", can: { readChat: true }, until: Date.now() + 60_000 } });
  await inA.req("say", { text: "late-grant-secret" });
  const lateRan = await tryUntil("late-granted sponsor booth script ran", async () => {
    const r = await ann.req("inspect", { id: bugId });
    return r?.components?.label === "heard:late-grant-secret";
  }, { ms: 2000, step: 50 });
  const wLog2 = readLog(fs.readFileSync(path.join(wDir, "world.jsonl")));
  const lateAudit = auditScripts(wLog2, getBlob, { run: runScript });
  const lateAct = [...wLog2].reverse().find((e) => e?.kind === "request" && e?.verb === "script" && e?.body?.private === true && e?.body?.sponsor === out.actor);
  const expLog = wLog2.map((e) => (e?.kind === "change" && e?.op === "set" && e?.body?.comp === `roles:${out.actor}` && e?.body?.value?.until
    ? { ...e, body: { ...e.body, value: { ...e.body.value, until: lateAct!.ts } } }
    : e));
  const expFlag = !!lateAct && auditScripts(expLog, getBlob, { run: runScript }).flags.some((f) => f.check === "private-sponsor");
  await ann.req("set", { id: "@world", component: `roles:${out.actor}`, value: { role: "builder" } });
  await out.req("delete", { id: bugId });
  ok(!!annDbgSeen && !!chainedSeen && !outScriptsStr.includes("ring-secret") && /could not hear/i.test(outScriptsStr)
    && !outDbgStr.includes("ring-secret") && /could not hear/i.test(outDbgStr)
    && !!outScrAct && outScrAct.body?.private === true && outScrAct.body?.trigger === undefined
    && outScrAct.body?.event?.by === undefined && outScrAct.body?.event?.seq === undefined && !("seq" in (outScrAct.body ?? {}))
    && audit.flags.length === 0 && audit.skipped.length >= 2 && flagTrig && flagSpon && flagSrc
    && !!lateRan && lateAudit.flags.length === 0 && expFlag,
    "SP3b/c owner booth script chain redacts ring, anonymizes trigger/event/seq (PC+N-seq), passes auditScripts, S7 catches forged/expired acts and accepts late readChat grants",
    { flagTrig, flagSpon, flagSrc, lateRan, lateFlags: lateAudit.flags, expFlag });
  await ann.req("delete", { id: inScrId });
  await ann.req("delete", { id: inScr2Id });

  // SP3d (#505 R2): carried scripted grabbable hears from its live held position, NOT its pick-up spot
  const carryR = await out.req("create", { components: { transform: tf0([0, 0, 0]), grabbable: { who: "basic" }, label: "init-carry", "script:ear": { src: upBug.src, scope: { ids: "self", comps: ["label"] }, on: ["say"] } } });
  const carryId = carryR.refs?.[0]?.id;
  out.at(0, 0);
  await out.req("move", { to: [0, 0, 0] });
  const carryGrab = await out.req("grab", { id: carryId });
  const carryMove = await out.req("move", { to: [3.5, 0, 0] });
  out.at(3.5, 0);
  // spk at [-18, 0, 0] is 18 m from the pick-up spot [0,0,0] (< 20 m) but 21.5 m from the carried spot [3.5,1.1,0] (> 20 m):
  // without liveWorldPose the carried script would still hear spk; with it, spk is silent and out (at [3.5,0,0]) is heard.
  spk.at(-18, 0);
  await spk.req("say", { text: "at-pickup-spot" });
  await pause("confirm carried script ignores speech within 20 m of pick-up spot but >20 m from holder", 150);
  const pickupSilent = ((await out.req("inspect", { id: carryId }))?.components?.label ?? null) === "init-carry";
  await out.req("say", { text: "at-holder-spot" });
  const holderHeard = await tryUntil("carried script hears speech beside holder", async () => {
    const r = await out.req("inspect", { id: carryId });
    return r?.components?.label === "heard:at-holder-spot";
  }, { ms: 2000, step: 50 });
  spk.at(0, 0);
  await out.req("drop", { id: carryId });
  await out.req("delete", { id: carryId });
  ok(carryR.ok && carryGrab.ok && carryMove.ok && pickupSilent && !!holderHeard,
    "SP3d #505 carried scripted grabbable stops hearing pick-up spot and hears beside holder",
    { carryGrab, carryMove, pickupSilent, holderHeard });

  // SP4 (M1 + S2 + S5a + M67): stage widening (60 m) sends reach-widening notice; moving listener updates stationary speaker's
  //                            inRange column (M67); earmuffs clears stale 1.10× hysteresis immediately (S2) & updates speaker column (S5a)
  await ann.req("create", { components: { transform: tf0([120, 0, 0]), zone: { shape: "box", size: [6, 4, 6] }, "audio-volume": { label: "Stage", inOut: 1, outIn: 1, near: 15, radius: 60 } } });
  const singer = await sock("Singer"), crowd = await sock("Crowd");
  const ksSt = singer.msgs.length;
  singer.at(120, 0); crowd.at(190, 0);
  const stageNotice = await tryUntil("Singer receives widening stage notice", () => singer.since(ksSt).find((m) => m.type === "speech-state" && /carry 60 m here/i.test(m.zone?.notice ?? "")), { ms: 2000, step: 30 });
  const ksCol1 = singer.msgs.length;
  crowd.at(125.25, 0);   // 5.25 m from Singer (inside 60 m, and inside 1.05× of a 5 m earmuffs band!)
  const singerGotColIn = await tryUntil("M67 Singer inRange column adds Crowd on Crowd move", () => singer.since(ksCol1).find((m) => m.type === "speech-state" && (m.inRange ?? []).includes("Crowd")), { ms: 2000, step: 20 });
  const kc1 = crowd.msgs.length;
  await singer.req("say", { text: "from-stage" });
  const heardStage = await tryUntil("Crowd hears from-stage (arms hysteresis)", () => crowd.since(kc1).some((m) => m.type === "log" && (m.entries ?? []).some((e) => e.body?.text === "from-stage")), { ms: 3000, step: 20 });
  const ksCol2 = singer.msgs.length;
  crowd.send({ type: "earmuffs", radius: 5 });   // Crowd is at 5.25 m = 1.05× of 5 m: S2 must clear stale hysteresis immediately!
  const singerGotColOut = await tryUntil("S5a Singer inRange column drops Crowd when Crowd narrows earmuffs", () => singer.since(ksCol2).find((m) => m.type === "speech-state" && !(m.inRange ?? []).includes("Crowd")), { ms: 2000, step: 20 });
  const kc2 = crowd.msgs.length;
  await singer.req("say", { text: "earmuffed-out" });
  await pause("confirm S2 earmuffs silences 1.05× hysteresis-band listener immediately", 150);
  const heardEarmuffed = crowd.since(kc2).some((m) => m.type === "log");
  ok(!!stageNotice && !!singerGotColIn && !!heardStage && !!singerGotColOut && !heardEarmuffed,
    "SP4 stage widening notice (M1), M67 column update on move, S2 earmuffs clears 1.05× hysteresis & S5a updates speaker inRange",
    { stageNotice: stageNotice?.zone?.notice, singerGotColIn: !!singerGotColIn, heardStage, singerGotColOut: !!singerGotColOut, heardEarmuffed });

  // SP4b (walked-in nested room removal/move/change + live widening/removal narrow holds + COAL1 same-tick + HC1 + G15 agent inbox):
  //   1. Walked-in speaker (joined at spawn, walked into Quiet) gets stationary-edit widening notice, nested removal notice
  //      (W2, inside neutral Hall), move-off notice (W6), and real WorldAgent inbox receives the same notice (G15) without "Left …"
  //   2. Live-server prevGeos narrow-hold wiring on room widen, room delete, and @world.speech widen (each firing ONE say
  //      immediately after the edit so Windows NTFS fsync stalls cannot age out the 1 s grace window; 17-edit CAP3 overflow &
  //      non-eviction assertions live on deterministic fake-clock SpeechGate in test/client/chat-speech-test.mjs PS10e)
  //   3. Moving an unrelated chair keeps warm 1.05× hysteresis; COAL1 same-tick world shrink (0 ms wait) & HC1 walked-in room
  //      shrink clear hysteresis immediately
  const inQ = await sock("InQ"), outQ = await sock("OutQ"), farQ = await sock("FarQ");
  // Connect a real WorldAgent (G15) to verify mcpl/agent.ts pushes top-level `notice` (no privacyLost) into inbox without "Left ..."
  const agNotice = new WorldAgent({ name: "AgNotice", world: "glade", url: `ws://127.0.0.1:${port}/ws`, token: "" });
  await agNotice.connect();
  // Walked-in speaker: InQ starts at spawn [0,0,0], then walks into Quiet at [160,0,0] AFTER Quiet already exists (tests no stale spawn key!)
  const qR = await out.req("create", { components: { transform: tf0([160, 0, 0]), zone: { shape: "box", size: [6, 4, 6] }, "audio-volume": { label: "Quiet", inOut: 1, outIn: 1, radius: 5 } } });
  const qId = qR.refs?.[0]?.id;
  inQ.at(0, 0); outQ.at(175, 0); farQ.at(220, 0);
  await pause("let InQ record spawn state before walking into Quiet", 60);
  inQ.at(160, 0);
  agNotice.pos = { x: 160, y: 0, z: 0 }; (agNotice as any).sendPose?.();
  await tryUntil("InQ walks into Quiet", () => inQ.msgs.find((m) => m.type === "speech-state" && m.zone?.id === qId), { ms: 2000, step: 20 });
  const kqWide = inQ.msgs.length, kfWide = farQ.msgs.length;
  await out.req("set", { id: qId, component: "audio-volume", value: { label: "Quiet", inOut: 1, outIn: 1, radius: 200 } });
  // Fire say immediately (1 fsync inside 1000 ms grace) before waiting on notices so Windows NTFS stalls can't age out prevGeos.
  await inQ.req("say", { text: "held-narrow-on-widen" });
  const wideNotice = await tryUntil("Walked-in InQ gets stationary-edit 200 m notice", () => inQ.since(kqWide).find((m) => m.type === "speech-state" && /Quiet changed:.*carry 200 m here/i.test(m.zone?.notice ?? "")), { ms: 1500, step: 20 });
  await pause("confirm widening hold blocks farQ at 60 m", 120);
  const farGotDuringWiden = farQ.since(kfWide).some((m) => m.type === "log" && (m.entries ?? []).some((e) => e.body?.text === "held-narrow-on-widen"));
  await pause("let 1 s widening hold expire", 960);
  const kfAfter = farQ.msgs.length;
  await inQ.req("say", { text: "after-widen-hold" });
  const farGotAfterWiden = await tryUntil("FarQ hears after widening hold expires", () => farQ.since(kfAfter).some((m) => m.type === "log" && (m.entries ?? []).some((e) => e.body?.text === "after-widen-hold")), { ms: 2500, step: 20 });
  // W6: move Quiet off walked-in InQ -> gets "Quiet no longer applies here"
  const kqMove = inQ.msgs.length;
  await out.req("set", { id: qId, component: "transform", value: tf0([300, 0, 0]) });
  const moveNotice = await tryUntil("W6 walked-in InQ gets move-off reach line", () => inQ.since(kqMove).find((m) => m.type === "speech-state" && /Quiet no longer applies here — you're heard within 20 m now\./.test(m.notice ?? "")), { ms: 1500, step: 20 });
  await out.req("delete", { id: qId });

  // W2 + MUST #2 + G15: walked-in InQ + real WorldAgent inside Quiet2 NESTED inside neutral Hall -> delete Quiet2
  const hallR = await out.req("create", { components: { transform: tf0([160, 0, 0]), zone: { shape: "box", size: [20, 6, 20], priority: 0 }, "audio-volume": { label: "Hall", inOut: 1, outIn: 1 } } });
  const hallId = hallR.refs?.[0]?.id;
  const q2R = await out.req("create", { components: { transform: tf0([160, 0, 0]), zone: { shape: "box", size: [6, 4, 6], priority: 5 }, "audio-volume": { label: "Quiet2", inOut: 1, outIn: 1, radius: 5 } } });
  const q2Id = q2R.refs?.[0]?.id;
  await tryUntil("InQ + AgNotice enter nested Quiet2", () => inQ.msgs.find((m) => m.type === "speech-state" && m.zone?.id === q2Id) && (agNotice as any).speechState?.zone?.id === q2Id, { ms: 2000, step: 20 });
  const kqDel = inQ.msgs.length, koDel = outQ.msgs.length, agInbox0 = agNotice.inbox.length;
  await out.req("delete", { id: q2Id });
  await inQ.req("say", { text: "held-narrow-on-delete" });
  const delNotice = await tryUntil("W2 InQ gets nested Quiet2 removal reach line while still in Hall", () => inQ.since(kqDel).find((m) => m.type === "speech-state" && m.zone?.id === hallId && /Quiet2 no longer applies here — you're heard within 20 m now\./.test(m.notice ?? "")), { ms: 1500, step: 20 });
  const agGotDel = await tryUntil("G15 WorldAgent inbox gets Quiet2 removal reach line", () => agNotice.inbox.slice(agInbox0).find((m) => /Quiet2 no longer applies here/.test(m.text)), { ms: 1500, step: 20 });
  const agGotLeft = agNotice.inbox.slice(agInbox0).some((m) => /^Left Quiet2\.$/.test(m.text));
  await pause("confirm removal hold blocks outQ at 15 m", 120);
  const outGotDuringDel = outQ.since(koDel).some((m) => m.type === "log" && (m.entries ?? []).some((e) => e.body?.text === "held-narrow-on-delete"));
  await out.req("delete", { id: hallId });
  agNotice.close();

  // Live-server wiring for @world.speech widening narrow hold: pause first so Quiet2's removal hold has expired and ONLY
  // @world.speech's own prevGeos snapshot blocks outQ at 15 m (just ONE say fsync inside the 1 s grace window).
  await pause("let Quiet2 removal hold expire before @world.speech widening wiring check", 1050);
  await ann.req("set", { id: "@world", component: "speech", value: { proximity: true, near: 2, radius: 5 } });
  const koWorldWiden = outQ.msgs.length;
  await ann.req("set", { id: "@world", component: "speech", value: { proximity: true, near: 3, radius: 20 } });
  await inQ.req("say", { text: "held-narrow-on-world-widen" });
  await pause("confirm live @world.speech widening hold blocks outQ at 15 m", 120);
  const worldWidenLeaked = outQ.since(koWorldWiden).some((m) => m.type === "log" && (m.entries ?? []).some((e) => e.body?.text === "held-narrow-on-world-widen"));

  const denR = await out.req("create", { components: { transform: tf0([160, 0, 0]), zone: { shape: "box", size: [6, 4, 6] }, "audio-volume": { label: "Den", inOut: 0.3, outIn: 1 } } });
  const denId = denR.refs?.[0]?.id;
  await tryUntil("InQ enters Den", () => inQ.msgs.find((m) => m.type === "speech-state" && m.zone?.id === denId), { ms: 2000, step: 20 });
  const kqDen = inQ.msgs.length;
  await out.req("set", { id: denId, component: "audio-volume", value: { label: "Den", inOut: 1, outIn: 1 } });
  const denNotice = await tryUntil("InQ gets Den changed reach line", () => inQ.since(kqDen).find((m) => m.type === "speech-state" && /Den changed — you're heard within 20 m now\./.test(m.notice ?? "")), { ms: 1500, step: 20 });
  await out.req("delete", { id: denId });

  // SHOULD #4 + COAL1 same-tick + HC1 walked-in listener:
  //   - unrelated chair move preserves warm 1.05× hysteresis
  //   - COAL1: world radius shrink 20->10 silences warm 10.5 m listener in the EXACT SAME TICK (0 ms wait!)
  //   - HC1: listener who walked into a 20 m room gets hysteresis cleared synchronously when room shrinks to 5 m
  await pause("let prevGeos expire before warming hysteresis", 1050);
  outQ.at(179, 0); // 19 m from InQ
  await inQ.req("say", { text: "warm-at-19" });
  await tryUntil("OutQ hears at 19 m", () => outQ.msgs.some((m) => m.type === "log" && (m.entries ?? []).some((e) => e.body?.text === "warm-at-19")), { ms: 2500, step: 20 });
  outQ.at(181, 0); // 21 m = 1.05× of 20 m
  const chairR = await out.req("create", { components: { transform: tf0([5, 0, 0]), label: "chair" } });
  const chairId = chairR.refs?.[0]?.id;
  await out.req("set", { id: chairId, component: "transform", value: tf0([6, 0, 0]) });
  const koChair = outQ.msgs.length;
  await inQ.req("say", { text: "chair-move-keeps-hyst" });
  const chairKeptHyst = await tryUntil("OutQ still hears at 21 m after unrelated chair move", () => outQ.since(koChair).some((m) => m.type === "log" && (m.entries ?? []).some((e) => e.body?.text === "chair-move-keeps-hyst")), { ms: 2500, step: 20 });
  await out.req("delete", { id: chairId });

  const hasSay = (ms) => ms.some((m) => m.type === "log" && (m.entries ?? []).some((e) => e.kind === "say"));
  outQ.at(170.5, 0); await outQ.req("help"); // 10.5 m = 1.05× of 10 m
  const koWarm = outQ.msgs.length;
  await inQ.req("say", { text: "warm-at-105" });
  const warmed = await tryUntil("OutQ hears at 10.5 m (arms hysteresis)", () => outQ.since(koWarm).some((m) => m.type === "log" && (m.entries ?? []).some((e) => e.body?.text === "warm-at-105")), { ms: 2500, step: 20 });
  await ann.req("set", { id: "@world", component: "speech", value: { proximity: true, near: 2, radius: 10 } });
  // COAL1: NO pause — say in exact same tick MUST be silenced because refresh() clears hysteresis synchronously!
  // Check for any `kind === "say"` entry (not bare `m.type === "log"`), because `ann.req("set")` emits a
  // `{ kind: "request" | "change" }` log broadcast on outQ's separate socket that can land right after `ann`'s reply.
  const koShrunk = outQ.msgs.length;
  await inQ.req("say", { text: "silenced-same-tick-coal1" });
  await pause("confirm COAL1 same-tick world shrink clears 1.05× hysteresis", 120);
  const heardAfterShrink = hasSay(outQ.since(koShrunk));
  await ann.req("set", { id: "@world", component: "speech", value: { proximity: true, near: 3, radius: 20 } });

  // HC1: walked-in listener inside a room narrowed from 20 -> 5 m has hysteresis cleared synchronously
  await pause("let world-radius restore hold expire", 1050);
  const hcRoomR = await out.req("create", { components: { transform: tf0([160, 0, 0]), zone: { shape: "box", size: [16, 4, 16] }, "audio-volume": { label: "HcRoom", inOut: 1, outIn: 1, radius: 20 } } });
  const hcRoomId = hcRoomR.refs?.[0]?.id;
  outQ.at(165.25, 0); await outQ.req("help"); // 5.25 m = 1.05× of 5 m, walked into HcRoom!
  const koHcWarm = outQ.msgs.length;
  await inQ.req("say", { text: "hc1-warm" });
  const hc1Warmed = await tryUntil("HC1 walked-in OutQ hears at 5.25 m", () => outQ.since(koHcWarm).some((m) => m.type === "log" && (m.entries ?? []).some((e) => e.body?.text === "hc1-warm")), { ms: 2500, step: 20 });
  await out.req("set", { id: hcRoomId, component: "audio-volume", value: { label: "HcRoom", inOut: 1, outIn: 1, radius: 5 } });
  const koHcShrunk = outQ.msgs.length;
  await inQ.req("say", { text: "hc1-silenced" });
  await pause("confirm HC1 walked-in room shrink clears hysteresis synchronously", 120);
  const hc1Leaked = hasSay(outQ.since(koHcShrunk));
  await out.req("delete", { id: hcRoomId });

  ok(!!wideNotice && !farGotDuringWiden && !!farGotAfterWiden && !!moveNotice && !!delNotice && !!agGotDel && !agGotLeft && !outGotDuringDel
    && !worldWidenLeaked && !!denNotice && !!chairKeptHyst && !!warmed && !heardAfterShrink && !!hc1Warmed && !hc1Leaked,
    "SP4b walked-in W2/W6 + nested removal + G15 agent inbox, live room/world narrow-hold wiring, chair-move hysteresis, COAL1 same-tick & HC1 walked-in hysteresis clear",
    { wideNotice: wideNotice?.zone?.notice, farGotDuringWiden, farGotAfterWiden, moveNotice: moveNotice?.notice, delNotice: delNotice?.notice, agGotDel: agGotDel?.text, agGotLeft, outGotDuringDel, worldWidenLeaked, denNotice: denNotice?.notice, chairKeptHyst, warmed, heardAfterShrink, hc1Warmed, hc1Leaked });

  // SP5 (N-evict + N-gain + M51): activeSince high-water mark preserves legacy/anonymous history (M51 + N-gain)
  //                               while failing closed forever on evicted booth says even after booth deletion & restart (N-evict)
  {
    const boothEnt = { c: { transform: { pos: [0, 0, 0], q: [0, 0, 0, 1], scale: [1, 1, 1] }, zone: { shape: "box", size: [4, 4, 4] }, "audio-volume": { label: "Booth", inOut: 0, outIn: 0 } } };
    let st: any = { entities: { "@world": { c: {} } } };
    const entries: any[] = [{ kind: "genesis", body: {} }];
    const mkClient = (id: string, actorId: string, pos: [number, number, number]) => ({
      id, actorId, surface: "world", spectator: false, lastPose: { p: pos }, ws: { send() {} },
    });
    const spkC = mkClient("A", "u-a", [0, 0, 0]), outC = mkClient("B", "u-b", [10, 0, 0]);
    const wMock: any = {
      name: "evictw",
      clients: new Set([spkC, outC]),
      isAdmin: () => false,
      log: { get seq() { return entries.length - 1; }, live: { entries, state: () => st } },
    };
    const gate = new SpeechGate(wMock);
    // M51: legacy world with no @world.speech or audio-volume — anonymous (null actor) reader sees history
    const legacyAnon = gate.sayAudible(null, 5);
    // N-gain: add booth at seq = 20; legacy say at seq = 5 (< activeSince 20) stays readable even after booth added
    while (entries.length < 20) entries.push({ kind: "say", actor: "u-a", body: { text: "old" } });
    entries.push({ kind: "change", op: "set", body: { id: "booth1", comp: "audio-volume", value: { inOut: 0, outIn: 0 } } });
    st = { entities: { "@world": { c: {} }, booth1: boothEnt } };
    const gainLegacyAfterAdd = gate.sayAudible(null, 5);
    // N-evict: speak inside booth at seq = 21, evict with 2050 more says, then delete the booth
    const boothSay = { kind: "say", actor: "u-a", body: { text: "booth-evict-secret" } };
    entries.push(boothSay);
    gate.broadcastEntries(21, [boothSay], null);
    const beforeEvict = gate.sayAudible("u-b", 21);
    for (let k = 0; k < 2050; k++) {
      const seq = 22 + k;
      const e = { kind: "say", actor: "u-a", body: { text: `pad-${k}` } };
      entries.push(e);
      gate.broadcastEntries(seq, [e], null);
    }
    // Delete the booth: during the 1 s grace hold isActive() stays true (MUST #2); once grace expires world becomes !isActive()
    entries.push({ kind: "change", op: "delete", body: { id: "booth1", comp: "audio-volume" } });
    st = { entities: { "@world": { c: {} } } };
    const afterEvictAndDelete = gate.sayAudible("u-b", 21);
    await pause("let 1 s booth-delete grace expire so world is truly !isActive()", 1050);
    // M62: new global say broadcast while inactive in a once-active world MUST still record audience so it stays readable
    const postBoothSeq = entries.length;
    const postBoothSay = { kind: "say", actor: "u-a", body: { text: "post-booth-global" } };
    entries.push(postBoothSay);
    gate.broadcastEntries(postBoothSeq, [postBoothSay], null);
    const postBoothReadable = gate.sayAudible("u-b", postBoothSeq);
    // Simulate server restart: fresh SpeechGate scanning the same log entries
    const restarted = new SpeechGate(wMock);
    const afterRestartEvicted = restarted.sayAudible("u-b", 21);
    const afterRestartLegacy = restarted.sayAudible(null, 5);
    gate.dispose(); restarted.dispose();
    ok(legacyAnon === true && gainLegacyAfterAdd === true && beforeEvict === false
      && afterEvictAndDelete === false && postBoothReadable === true && afterRestartEvicted === false && afterRestartLegacy === true,
      "SP5 N-evict/N-gain/M51/M62 activeSince keeps legacy & post-booth global says readable while failing closed on evicted booth says after delete & restart",
      { legacyAnon, gainLegacyAfterAdd, beforeEvict, afterEvictAndDelete, postBoothReadable, afterRestartEvicted, afterRestartLegacy });

    // SP5b (SHOULD #4): real openLive + statecache restart carries speechActiveSince in foldviews WITHOUT loading lazy prefix.
    // Delete @world.speech before restart so the reopened world is !isActive() — dropping speechActiveSince from the index or
    // cached views would leak seq 2 on restart!
    const cRoot = path.join(root, "cache-speech-restart");
    const cDir = path.join(cRoot, "cachew");
    fs.mkdirSync(cDir, { recursive: true });
    let cNow = 1800000000000;
    const cOpts = () => ({ now: () => (cNow += 100), custodyFile: path.join(cRoot, ".custody.json"), nameOf: () => null, kindOf: () => "human", scripts: null, stateCache: { every: 1 } });
    const live1 = openLive(cDir, "cachew", cOpts());
    authRequest(live1, "u-owner", "create-world", { title: "cachew" });                       // seq 0 genesis, 1 req, 2 speech: { proximity: true }
    const saySeq = live1.entries.length;
    authRequest(live1, "u-owner", "say", { text: "prox-secret-cached" });
    authRequest(live1, "u-owner", "delete", { id: "@world", component: "speech" });           // now !isActive() on reboot!
    authRequest(live1, "u-owner", "say", { text: "post-delete-pad" });
    live1.saveCache();
    const live2 = openLive(cDir, "cachew", cOpts());
    const bootedCached = live2.bootedFromCache !== null;
    const prefixBefore = live2.prefixOnDisk();
    const cachedGate = new SpeechGate({
      name: "cachew", clients: new Set(), isAdmin: () => false,
      log: { get seq() { return live2.entries.length - 1; }, live: live2 },
    } as any);
    const cachedSecretClosed = cachedGate.sayAudible("u-b", saySeq);
    const prefixAfter = live2.prefixOnDisk();
    cachedGate.dispose();
    ok(bootedCached && prefixBefore > 0 && prefixAfter === prefixBefore && live2.speechActiveSince() === 2
      && cachedSecretClosed === false,
      "SP5b real livehost + statecache restart carries speechActiveSince without loading lazy prefix and fails closed even after speech is deleted",
      { bootedCached, prefixBefore, prefixAfter, since: live2.speechActiveSince(), saySeq, cachedSecretClosed });
  }

  // L1 (#58): leave wire reasons (left | timed-out | replaced | kicked) + identical cleanup on goodbye vs crash
  {
    const obs = await sock("LeaveObs");
    const bye = await sock("ByePerson");
    const drop = await sock("DropPerson");
    const forged1001 = await sock("Clean1001");
    const hostLost = await sock("HostLost");
    const kickee = await sock("KickPerson");
    // Explicit { type: "leave" } -> replies { type: "left", world }, broadcasts reason: "left", idempotent on 2nd send,
    // and remembers pose identically to crash.
    bye.at(11, 22);
    drop.at(33, 44);
    await Promise.all([bye.req("help"), drop.req("help")]);
    const kObs1 = obs.msgs.length;
    const kBye = bye.msgs.length;
    bye.send({ type: "leave" });
    const leftAck1 = await tryUntil("ByePerson receives left ack", () => bye.since(kBye).find((m) => m.type === "left"), { ms: 2000, step: 20 });
    const byeLeave = await tryUntil("LeaveObs sees ByePerson reason=left", () => obs.since(kObs1).find((m) => m.type === "leave" && m.id === "ByePerson"), { ms: 2000, step: 20 });
    const kBye2 = bye.msgs.length;
    bye.send({ type: "leave" });
    const leftAck2 = await tryUntil("2nd leave ack is idempotent world:null", () => bye.since(kBye2).find((m) => m.type === "left"), { ms: 2000, step: 20 });
    bye.close();

    // Real abrupt drop (terminate -> 1006) -> broadcasts reason: "timed-out" and runs identical cleanup (pose remembered!)
    const kObs2 = obs.msgs.length;
    (drop.ws as any).terminate();
    const dropLeave = await tryUntil("LeaveObs sees DropPerson reason=timed-out", () => obs.since(kObs2).find((m) => m.type === "leave" && m.id === "DropPerson"), { ms: 2000, step: 20 });
    // Client-forged close(1001, "Server closed") is still a clean close ("left"); MCPL host-loss 4001 maps to "timed-out".
    const kObs2b = obs.msgs.length;
    forged1001.ws.close(1001, "Server closed");
    hostLost.ws.close(4001, "host lost");
    const clean1001Leave = await tryUntil("LeaveObs sees Clean1001 reason=left", () => obs.since(kObs2b).find((m) => m.type === "leave" && m.id === "Clean1001"), { ms: 2000, step: 20 });
    const hostLostLeave = await tryUntil("LeaveObs sees HostLost reason=timed-out", () => obs.since(kObs2b).find((m) => m.type === "leave" && m.id === "HostLost"), { ms: 2000, step: 20 });
    // Rejoin both ByePerson and DropPerson: both MUST restore their remembered poses (same cleanup on goodbye & crash!)
    const byeBack = await sock("ByePerson");
    const dropBack = await sock("DropPerson");
    const byeRestored = Array.isArray(byeBack.snap?.restore?.p) && Math.abs(byeBack.snap.restore.p[0] - 11) < 0.2;
    const dropRestored = Array.isArray(dropBack.snap?.restore?.p) && Math.abs(dropBack.snap.restore.p[0] - 33) < 0.2;
    byeBack.close(); dropBack.close();

    // Kick (expel) -> broadcasts reason: "kicked"
    const kObs3 = obs.msgs.length;
    await ann.req("kick", { who: kickee.actor, reason: "test-kick" });
    const kickLeave = await tryUntil("LeaveObs sees KickPerson reason=kicked", () => obs.since(kObs3).find((m) => m.type === "leave" && m.id === "KickPerson"), { ms: 2000, step: 20 });

    // Session takeover (same account, different display name) -> routes through departClient: broadcasts "replaced" + remembers pose,
    // WITHOUT calling departed(actorId) so the same account's authority body & holds stay intact.
    const kObs4 = obs.msgs.length;
    const repA = await sock("RepOld", { account: "local:rep-acct" });
    repA.at(8, 8);
    const cup = await ann.req("create", { components: { transform: tf0([8, 0, 8]), grabbable: { who: "basic" } } });
    const cupId = cup?.refs?.[0]?.id;
    await repA.req("move", { to: [8, 0, 8] });
    const grabbed = await repA.req("grab", { id: cupId });
    const repB = await sock("RepNew", { account: "local:rep-acct" });
    const repLeave = await tryUntil("LeaveObs sees RepOld reason=replaced", () => obs.since(kObs4).find((m) => m.type === "leave" && m.id === "RepOld"), { ms: 2000, step: 20 });
    const repRestored = Array.isArray(repB.snap?.restore?.p) && Math.abs(repB.snap.restore.p[0] - 8) < 0.2;
    const repKeptHold = await repB.req("drop", { id: cupId });
    await ann.req("delete", { id: cupId });
    repA.close(); repB.close(); obs.close();

    ok(leftAck1?.world === "glade" && leftAck2?.world === null && byeLeave?.reason === "left"
      && dropLeave?.reason === "timed-out" && clean1001Leave?.reason === "left" && hostLostLeave?.reason === "timed-out"
      && byeRestored && dropRestored
      && kickLeave?.reason === "kicked" && repLeave?.reason === "replaced" && repRestored
      && grabbed?.ok === true && repKeptHold?.ok === true,
      "L1 #58 leave wire reasons (left/timed-out/replaced/kicked), real 1006 drop, 4001 host-loss, takeover keeps holds, and goodbye-vs-crash parity",
      { repRestored, grabbed, repKeptHold, byeRestored, dropRestored, repLeave });
  }

  // C1: real server bodydrag wires present().carried into authority footing (midair grab succeeds while carried, fails once released)
  {
    const vic = await sock("CarryVic"), sly = await sock("CarrySly");
    await vic.req("consent", { move: true });
    const cup1 = await ann.req("create", { components: { transform: tf0([0, 4.5, 0.3]), grabbable: { who: "basic" } } });
    const cup2 = await ann.req("create", { components: { transform: tf0([0, 4.5, -0.3]), grabbable: { who: "basic" } } });
    const id1 = cup1?.refs?.[0]?.id, id2 = cup2?.refs?.[0]?.id;
    vic.at(0, 0); sly.at(0, 0);
    await vic.req("move", { to: [0, 0, 0] });
    await vic.req("move", { to: [0, 3.5, 0] });
    const beforeCarry = await vic.req("grab", { id: id1 });
    const kv1 = vic.msgs.length;
    sly.send({ type: "bodydrag", target: "CarryVic", targetActor: vic.actor, grab: { joint: "hips" } });
    const gotGrab = await tryUntil("CarryVic receives bodydrag grab", () => vic.since(kv1).find((m) => m.type === "bodydrag" && m.grab?.joint === "hips"), { ms: 2000, step: 20 });
    const whileCarried = await vic.req("grab", { id: id1 });
    const kv2 = vic.msgs.length;
    sly.send({ type: "bodydrag", target: "CarryVic", targetActor: vic.actor, end: true });
    const gotEnd = await tryUntil("CarryVic receives bodydrag end", () => vic.since(kv2).find((m) => m.type === "bodydrag" && m.end != null), { ms: 2000, step: 20 });
    const afterRelease = await vic.req("grab", { id: id2 });
    await ann.req("delete", { id: id1 }); await ann.req("delete", { id: id2 });
    vic.close(); sly.close();
    ok(!beforeCarry?.ok && beforeCarry?.refused?.code === "out-of-reach"
      && !!gotGrab && whileCarried?.ok === true
      && !!gotEnd && !afterRelease?.ok && afterRelease?.refused?.code === "out-of-reach",
      "C1 #701 real server bodydrag emits present().carried: midair grab refused alone, succeeds while carried, refused again once released",
      { beforeCarry, gotGrab: !!gotGrab, whileCarried, gotEnd: !!gotEnd, afterRelease });
  }

  for (const s of [ann, spk, near, far, inA, inB, out, spec, singer, crowd]) s.close(); }

try { proc.kill(); } catch {}
done();
