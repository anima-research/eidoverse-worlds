// test/protocol/reach-gate-check.ts — touch consent on the REAL path (design review 10-15, "spec vs code" item 1). A reach
// streams as a descriptor inside the presence packet (shared/reach-wire.js); the relay (server/messages.ts "pose") is the one
// place every packet passes, so that is where a hand on another body is held to that body's table: the real World, its real
// authority (consent verb, reach verb, the presence plane) and the real pose handler. Nothing here is a mock of the gate.
//   usage: BUN_RUNTIME_TRANSPILER_CACHE_PATH=0 bun test/protocol/reach-gate-check.ts
//   RG1  a stranger's hand on chest_front (both gates off): stripped from the relayed packet, the rest of the pose still
//        relays, and the reacher is told why (once per cooldown, not per frame)
//   RG2  a stranger's hand on a shoulder (touch gate off): stripped, told the general rule (refusalFix)
//   RG4  a person on the allow list: relayed, every point (an allow is every class); on the block list: it leaves at once
//   RG5  self-touch: relayed, whatever the point
//   RG6  a bare world point inside a stranger's torso: stripped; one in open air: relayed
//   RG7  a point in a stranger's own frame: inside them stripped, beside them relayed
//   RG8  a hand toward someone who isn't here: stripped (it would land on whoever arrives under the name)
//   RG9  the target opens touch: the reach verb's touch relays; closing it ends it again
//   RG10 the target is never told about a stripped reach as a touch, and nothing is appended to the log
//   RT1–RT3 a refused act says nothing to its target (R 12-13): a coalesced record they read, blocked people apart
//        (RT4, the asker never sent the target's notice, retired with the notice; RL1 holds the asker's uniform words)
// Retired ask rows (RG11–RG13, RG16–RG17 except RG16c, RL3) were removed when the ask tier was dropped.
// Retired, numbers not reused: RG3 (the friends tier is gone), AG3/AG4 (an allow is every class, so no one-limb split).
// @ts-nocheck
import fs from "node:fs";
import path from "node:path";
import { scratch } from "../gate/common.ts";
import { tryUntil } from "../gate/wait.ts";
import { suite } from "../gate/suite.ts";
import { helloOf } from "../../shared/protocol/hello.js";
import { scratchState, startServer } from "../harness/harness.ts";
const root = scratch("reachgate");
process.env.WORLDS_DIR = path.join(root, "w"); process.env.OPT_DIR = path.join(root, "opt"); process.env.SKIP_OPT_SWEEP = "1";
process.env.JOIN_TOKEN ??= "test-door";
fs.mkdirSync(process.env.WORLDS_DIR, { recursive: true });
const { foundWorld } = await import("../../server/world-log.ts");
const { World } = await import("../../server/world.ts");
const { MESSAGES } = await import("../../server/messages.ts");
const { reachHitsOf } = await import("../../server/reach-gate.ts");
const { bodyProfileForAvatarPath } = await import("../../server/vrm-height.ts");
const { refusalWords, refusalFix, setConsent } = await import("../../shared/protocol/consent.js");
const relayNo = (to, cls) => `${refusalWords(to, cls)}. ${refusalFix(cls)}`;
const { ok, done } = suite("reachgate-check", { cap: 500 });

const OWNER = foundWorld(path.join(process.env.WORLDS_DIR, "touch"), "touch", "olive").owner;
const w = new World("touch");
{ const box = w.log.requestSync(OWNER, "set", { id: "@world", component: "bounds", value: { min: [-20, -50, -20], max: [20, 12, 20] } }); if (!box?.ok) throw new Error("setup: the 40 m box these rows lean on wasn't set: " + JSON.stringify(box)); }   // set explicitly, not the founding default
const A = (k) => "u-" + k.repeat(20);   // actor ids in the directory's shape
const people = {}; let GEN = 0;   // each leg's session generation, as the join issues one (server.ts c.gen)
function person(id, key, at) {
  const c = { id, actorId: A(key), world: w, ws: null, lastPose: null, spectator: false, surface: "world", avatar: "", got: [], gen: ++GEN };
  c.ws = { send: (d) => c.got.push(JSON.parse(d)) };
  w.clients.add(c); people[id] = c;
  w.log.requestSync(c.actorId, "consent", { touch: false });   // the gate's mechanics run against touch off, set explicitly (never by leaning on the default)
  const mv = w.log.requestSync(c.actorId, "move", { to: at }); if (!mv?.ok) console.log("  (debug) move", id, JSON.stringify(mv));   // the authority's body (the reach verb needs one)
  pose(c, { p: at, yaw: 0 });
  commitFrames(c);
  return c;
}
function pose(c, p, now = Date.now()) { w.dirty.delete(c.id); MESSAGES["pose"]({ c, ws: c.ws, now, expel: () => {} }, { type: "pose", pose: structuredClone(p) }); return w.dirty.get(c.id); }
const commitFrames = (...cs) => { w.commitRelayedPoses?.(cs.map((c) => c.id)); };
const reachTo = (c, t, extra = {}) => pose(c, { p: c.lastPose?.p ?? [0, 0, 0], yaw: 0, reach: { rightHand: { t } }, ...extra });
const refusals = (c, k = 0) => c.got.slice(k).filter((m) => m.type === "body-inbox").flatMap((m) => m.messages).filter((m) => m.type === "reach-refused");
const req = (c, verb, args) => w.log.requestSync(c.actorId, verb, args);

const vic = person("Vic", "v", [0, 0, 0]), sly = person("Sly", "s", [0.6, 0, 0]);
const tom = person("Tom", "t", [-0.6, 0, 0]);
const ann = person("Ann", "a", [5, 0, 0]), bob = person("Bob", "b", [5.6, 0, 0]);
const head0 = w.log.seq;

// RG1 (Vic's gates set, never by leaning on a default)
{ const sw = req(vic, "consent", { move: false, touch: false }); ok(sw?.ok, "(RG1 setup) Vic turns both gates off", sw);
  const k = sly.got.length, kv = vic.got.length;
  const out = reachTo(sly, { who: "Vic", point: "chest_front" });
  ok(out && !out.reach, "RG1 a stranger's hand on Vic's chest_front is stripped from the relayed packet", out);
  ok(out && Array.isArray(out.p) && out.p[0] === 0.6 && sly.lastPose && !sly.lastPose.reach, "RG1 …the rest of the pose still relays, and what joiners are handed is stripped too", { out, last: sly.lastPose });
  const r = refusals(sly, k);
  ok(r.length === 1 && r[0].class === "intimate" && r[0].to === vic.actorId && /nobody|isn't taking/.test(r[0].why), "RG1 …and Sly is told why, through the body inbox", sly.got.slice(k));
  const k2 = sly.got.length;
  for (let i = 0; i < 5; i++) reachTo(sly, { who: "Vic", point: "chest_front" });
  ok(refusals(sly, k2).length === 0 && !reachTo(sly, { who: "Vic", point: "chest_front" })?.reach, "RG1 …once per cooldown, not once per frame (and every frame is still stripped)", sly.got.slice(k2));
  ok(!vic.got.slice(kv).some((m) => m.type === "body-inbox" && m.messages.some((x) => x.type === "body")), "RG10 Vic is never told she was touched", vic.got.slice(kv)); }

// RG2
{ req(vic, "consent", { move: true, touch: false }); const k = sly.got.length;
  const out = reachTo(sly, { who: "Vic", point: "shoulder_l" });
  const r = refusals(sly, k);
  ok(out && !out.reach, "RG2 a stranger's hand on Vic's shoulder (Vic: touch off, move on) is stripped", out);
  ok(r.length === 1 && r[0].class === "touch" && /^Touch is opt-in here\. .*`consent \{touch: true\}`/.test(r[0].fix) && !/gate|Vic/.test(r[0].fix) && !/ask/.test(JSON.stringify(r[0])), "RG2 …and Sly is told the general rule (nothing asks)", r); }

// RG4
{ const r = req(vic, "consent", { allow: sly.actorId });
  ok(r?.ok, "(RG4 setup) Vic puts Sly on her allow list (her touch gate stays off)", r);
  const out = reachTo(sly, { who: "Vic", point: "hand_r" });
  ok(out?.reach?.rightHand?.t?.point === "hand_r", "RG4 an allowed person: Sly's hand on Vic's hand relays though her touch gate is off", out);
  const out2 = reachTo(sly, { who: "Vic", point: "chest_front" });
  ok(out2?.reach?.rightHand?.t?.point === "chest_front", "RG4 …an allow is every class: intimate too (R 10-28: always yes)", out2);
  const out3 = reachTo(tom, { who: "Vic", point: "hand_r" });
  ok(out3 && !out3.reach, "RG4 …and only for Sly: Tom's hand is still stripped", out3);
  // RG25 (review of #260): a touch the table allowed (no body-revoked: nothing was granted) leaves Sly's
  // standing pose the moment Vic's table closes. Sly is told once, and it isn't recorded as an attempt of his
  reachTo(sly, { who: "Vic", point: "hand_r" });
  const ks = sly.got.length, triesOf = () => JSON.stringify(req(vic, "consent", {}).attempts), tried = triesOf();
  req(vic, "consent", { block: sly.actorId }); w.regateReaches();
  ok(!sly.lastPose?.reach && w.dirty.has(sly.id) && !w.dirty.get(sly.id)?.reach, "RG25 a table-allowed touch leaves the standing pose and the next frame when Vic blocks Sly", { last: sly.lastPose?.reach, dirty: w.dirty.get(sly.id)?.reach });
  const ended = refusals(sly, ks); req(vic, "consent", { unlist: sly.actorId });   // read with Sly off the list again: a blocked asker's row is listed apart
  ok(ended.length === 1 && ended[0].why === refusalWords(vic.actorId, "touch") && triesOf() === tried, "RG25 …and Sly is told so once, in the words of any consent no, with no attempt recorded", { said: sly.got.slice(ks), tried, now: triesOf() });
  req(vic, "consent", { block: sly.actorId });
  req(vic, "consent", { touch: true }); const out4 = reachTo(sly, { who: "Vic", point: "hand_r" });
  ok(out4 && !out4.reach, "RG4b a block beats Vic's touch gate on: Sly's hand is still stripped", out4);
  req(vic, "consent", { touch: false }); req(vic, "consent", { unlist: sly.actorId }); }

// RG27: touch on is not a yes to intimate places. Only the allow list is, and it ends with the list
{ const iva = person("Iva", "iv", [0, 0, -5]), jon = person("Jon", "jn", [0.5, 0, -5]);
  const at = (point) => !!reachTo(jon, { who: "Iva", point })?.reach, verb = (point) => req(jon, "reach", { who: iva.actorId, point });
  req(iva, "consent", { touch: true }); const k = jon.got.length;
  const open = { shoulder: at("shoulder_l"), chest: at("chest_front"), cheek: at("cheek_l"), middle: !!reachTo(jon, { p: [0, 1.2, -5] })?.reach, verb: verb("hip_l")?.refused?.class, pose: req(jon, "body", { to: iva.actorId, kind: "pose", spec: {} })?.ok };
  const said = refusals(jon, k).find((m) => m.class === "intimate" && m.point === "chest_front");
  req(iva, "consent", { allow: jon.actorId }); const listed = { chest: at("chest_front"), verb: verb("hip_l")?.ok }; at("chest_front");
  const k2 = jon.got.length; req(iva, "consent", { unlist: jon.actorId }); w.regateReaches(); const after = { standing: !!jon.lastPose?.reach, told: refusals(jon, k2).map((m) => m.class).join(), shoulder: at("shoulder_l") };
  ok(open.shoulder && !open.chest && !open.cheek && !open.middle && open.verb === "intimate" && open.pose && /always allow/.test(said?.fix ?? "") && !/touch: true/.test(said?.fix ?? ""),
    "RG27 with Iva's touch on, a stranger's hand rests on her shoulder and not on her chest, cheek, hip or a bare point in her middle, and is told the rule for those; posing still goes by touch", { open, said });
  ok(listed.chest && listed.verb && !after.standing && after.told === "intimate" && after.shoulder, "RG27 …once she always allows Jon he may, and taking him off the list ends that hand at once, and only that", { listed, after });
  // hands held out open the hand only
  req(iva, "consent", { touch: false }); pose(iva, { p: [0, 0, -5], yaw: 0, reach: { rightHand: { t: { who: "Jon", point: "hand_l" } } } }); req(jon, "consent", { touch: true }); pose(iva, { p: [0, 0, -5], yaw: 0, reach: { rightHand: { t: { who: "Jon", point: "hand_l" } } } });
  const hand = !!pose(jon, { p: [0.5, 0, -5], yaw: 0, reach: { leftHand: { t: { who: "Iva", point: "hand_r" } } } })?.reach, chest = !!pose(jon, { p: [0.5, 0, -5], yaw: 0, reach: { leftHand: { t: { who: "Iva", point: "chest_front" } } } })?.reach;
  ok(hand && !chest, "RG27 …and a hand she holds out is taken by the hand as ever, and by nothing else", { hand, chest });
  w.clients.delete(iva); w.clients.delete(jon); }

// RG29: a hand aimed at a place, however it is said, gets to nobody's intimate places with touch on. Each row: what she does, a place
// one of her intimate points can then be (measured on the shipped avatars and clips), and one that is clear of her
{ const { rigMath } = await import("../../shared/rig.js"), { bodyProfileFromGltf } = await import("../../shared/contact.js"), { FAIL_CLOSED_BODY_BOUNDS } = await import("../../shared/contact.js");
  const { contactAnchorCtxForGltf } = rigMath(await import("three")), her = [10, 0, -10];
  const rig = (headY, contacts = {}, body = null) => { const g = { asset: { version: "2.0", extras: { eidoverse: { contacts, ...(body ? { body } : {}) } } }, scenes: [{ nodes: [0] }], nodes: [{ name: "Hips", translation: [0, headY / 2, 0], children: [1] }, { name: "Head", translation: [0, headY / 2, 0] }],
    extensions: { VRMC_vrm: { humanoid: { humanBones: { hips: { node: 0 }, head: { node: 1 } } } } } }; return bodyProfileFromGltf(g, contactAnchorCtxForGltf(g)); };
  const pia = person("Pia", "pi", her), max = person("Mab", "mb", [her[0] + 1.2, 0, her[2]]), ted = person("Ted", "td", [her[0] + 1.2, 0, her[2] + 1.2]), lie = [-Math.SQRT1_2, 0, 0, Math.SQRT1_2];
  req(pia, "consent", { touch: true }); max.contacts = ted.contacts = rig(1.6, { lure: { offset: [-1.2, 1.3, 0.1], tier: "social" }, clear: { offset: [0.8, 1.3, 0], tier: "social" }, off: { offset: [-0.8, 1.3, 0], normal: [-1, 0, 0], tier: "social" } }).contacts;
  const seat = "chair:seat"; w.log.live.state().entities[seat] = { c: { station: { action: "sit" } } };   // the relay reads what a seat says from the state; nothing here is about the log
  const ROWS: [string, any, number[], number[]][] = [
    ["stands: cheek", {}, [0.07, 1.6, 0.06], [0.75, 1, 0]], ["stands: side of the chest", {}, [0.17, 1.3, 0.14], [0.75, 1, 0]], ["stands: hip", {}, [0.22, 0.95, 0.02], [0.75, 1, 0]],
    ["runs: eye", { clip: "run" }, [0, 1.55, 0.37], [0.75, 1, 0]], ["sits on the ground: chest", { clip: "sit" }, [0, 0.4, 0.1], [0.75, 0.3, 0]], ["on a chair: eye", { clip: "sitchair" }, [0, 1.2, 0.44], [0.75, 1, 0]],
    ["lies: face, and a cup by the bed", { clip: "lie" }, [0, 0.3, -0.6], [0.75, 0.5, 0]], ["jumps: eye", { clip: "jump" }, [0.4, 1.9, 0.5], [1.5, 1, 0]], ["a clip nobody knows", { clip: "somersault" }, [0, 0.9, 1], [1.5, 1, 0]],
    ["a gesture in this packet", { anim: "cheer" }, [0, 1.6, -0.43], [1.5, 1, 0]], ["holds a pose", { pose: { spine: [0.5, 0, 0, 0.87] } }, [0, 1.3, 0.6], [1.5, 1, 0]], ["swims by locomotion", { locomotion: { mode: "swim", medium: "water" } }, [0, 1.2, 0.6], [1.5, 1, 0]],
    ["a joint is nailed", { pins: [{ j: "head", at: [10, 1, -9.4] }] }, [0, 1.2, 0.6], [1.5, 1, 0]],
    ["lies by her own turn: chest", { q: lie }, [0, 1.3, 0.1], [0, 0.3, 1.5]], ["the seat says how she sits", { seat: { to: seat } }, [0, 1.2, 0.44], [0.75, 1, 0]]];
  const shown = (t) => { const r = !!reachTo(max, t)?.reach; idle0(max); return r; }, idle0 = (c) => pose(c, { p: c.lastPose.p, yaw: 0 }), bad: string[] = [];
  const world = (p, more) => { const [x, y, z] = p; const q = more.q, r = q ? [x, y * (1 - 2 * q[0] * q[0]) - z * 2 * q[0] * q[3], y * 2 * q[0] * q[3] + z * (1 - 2 * q[0] * q[0])] : [x, y, z]; return r.map((v, i) => v + her[i]); };
  /** Everything one place can be asked by: the world, her frame, and the authority's verb. */
  const ask = (what, more, p, want) => { const got = { world: shown({ p: world(p, more) }), "her frame": shown({ p, space: "Pia" }), verb: req(max, "reach", { at: world(p, more) })?.ok === true };
    for (const [how, yes] of Object.entries(got)) if (yes !== want) bad.push(`${what}, ${how}: ${yes ? "shown" : "refused"}`); };
  const put = (more) => pose(pia, { p: her, yaw: 0, ...more });
  for (const [what, more, on, off] of ROWS) { pia.playingUntil = 0; put(more); ask(what, more, on, false); ask(`${what} (beside her)`, more, off, true); }
  // a gesture is sent once and plays on; a track of her own until it is stopped
  const now = Date.now; let t = now(); Date.now = () => t; pia.playingUntil = 0; try { put({ anim: "cheer" }); put({}); t += 5000; ask("a gesture, 5 s on", {}, [0, 1.6, -0.43], false); t += 9000; ask("a gesture, over", {}, [0, 1.6, -0.43 - 0.3], true);
    const play = (m) => MESSAGES["anim"]({ c: pia, ws: pia.ws, now: t, expel() {} }, { type: "anim", ...m }); reachTo(max, { p: world([0, 1.3, 0.73], {}) }); const rested = !!max.lastPose.reach; play({ dur: 2, tracks: {}, loop: true }); if (!rested || max.lastPose.reach) bad.push("a hand rests beside her, then a track of hers starts: it stays"); idle0(max); t += 60_000; ask("a loop of her own", {}, [0, 1.3, 0.6], false); play({ stop: true }); t += 1000; ask("...stopped", {}, [0, 1.3, 0.73], true);
  } finally { Date.now = now; pia.playingUntil = 0; max.reachPoints = []; }
  // bodies of other sizes and makers
  const wearing = (what, prof, on, off) => { Object.assign(pia, { contacts: prof.contacts, bounds: prof.bounds }); put({}); ask(what, {}, on, false); if (off) ask(`${what} (beside)`, {}, off, true); };
  wearing("3 m tall: hip", rig(2.87), [0.4, 1.6, 0], [1, 1.6, 0]); wearing("an idle of its own", rig(1.6, {}, { clips: { idle: "Bow" } }), [0, 1.2, 0.7], [1.5, 1, 0]);
  wearing("a file that can't be read", { contacts: {}, bounds: FAIL_CLOSED_BODY_BOUNDS }, [0.5, 1.2, 0.3], null);
  Object.assign(pia, { contacts: undefined, bounds: undefined }); put({});
  // a point some avatar's maker put beside its body: my own, or somebody else's
  req(ted, "consent", { touch: true }); pose(ted, { p: [her[0] + 1.2, 0, her[2]], yaw: 0 }); commitFrames(ted); req(ted, "move", { to: [her[0] + 1.2, 0, her[2]] });
  for (const [who, point, want] of [["Mab", "lure", false], ["Ted", "lure", false], ["Mab", "clear", true], ["Ted", "clear", true], ["Mab", "chest_front", true]] as any)
    for (const [door, yes] of [["relay", shown({ who, point })], ["verb", req(max, "reach", { who: people[who].actorId, point })?.ok === true]] as any) if (yes !== want) bad.push(`${who}'s point ${point}, ${door}: ${yes ? "shown" : "refused"}`);
  // the hand may stay off a point by up to 20 cm along its normal: clear of her, and into her
  for (const [standoff, want] of [[0.02, true], [0.2, false]] as any) if (shown({ who: "Mab", point: "off", standoff }) !== want) bad.push(`a point 40 cm from her, ${standoff} m off it`);
  // a place counts for whoever else is there: a point of hers goes by its name, however she bends; and nobody's space is asked about by name
  Object.assign(pia, { contacts: rig(1.6, { off: { offset: [-0.8, 1.3, 0], tier: "social" } }).contacts }); put({ clip: "somersault" }); if (!shown({ who: "Pia", point: "off" })) bad.push("a friendly point of hers, by name, while she bends: refused"); pia.contacts = undefined; put({});
  req(pia, "consent", { touch: false }); if (!shown({ who: "Mab", point: "off" })) bad.push("my own point in her personal space: refused"); req(pia, "consent", { touch: true });
  // a reach that is refused leaves no touch on record behind it
  req(max, "reach", { who: pia.actorId, point: "shoulder_l" }); const onRecord = () => w.log.live.presence.reaches?.[max.actorId]?.to, was = onRecord(); req(max, "reach", { who: pia.actorId, point: "chest_front" }); if (was !== pia.actorId || onRecord()) bad.push(`the record after a refused reach: ${was} then ${onRecord()}`);
  // allowed while she stands, then she does something else: asked again at once, by nothing but her own packet
  for (const [what, more] of [...ROWS.filter(([w]) => /^(runs|sits|on a|lies: |jumps|a clip|a gesture|holds|swims|a joint|the seat)/.test(w)).map(([w, m]) => [w, m]), ["grows", { scale: 1.8 }]] as any) {
    pia.playingUntil = 0; put({}); reachTo(max, { p: world([0, 1, 0.34], {}) }); const rested = !!max.lastPose.reach; put(more); if (!rested || max.lastPose.reach) bad.push(`a hand rests beside her, then she ${what}: ${rested ? "it stays" : "it never rested"}`); idle0(max); }
  pia.playingUntil = 0; put({});
  ok(!bad.length, "RG29 touch on, by coordinates or by a point beside some body: her intimate places are refused however she stands, sits, lies or moves, and what is clear of her is not", bad);
  // touch off, as everybody starts: the space she keeps doesn't grow when she lies down or swims
  req(pia, "consent", { touch: false }); const cup = [{ clip: "lie" }, { clip: "swim" }].map((more, i) => { put(more); return shown({ p: world(i ? [0, 0.5, -1.25] : [0.75, 0.5, 0], {}) }); });
  ok(cup.every(Boolean), "RG29 …and with touch off a cup by her bed can still be reached for", cup);
  delete w.log.live.state().entities[seat]; for (const c of [pia, max, ted]) w.clients.delete(c); }

// RG1b: a door can't read an answer out of silence, so every new try is answered, a yes included, and a repeat isn't
{ const ilse = person("Ilse", "il", [0, 0, 15]), max = person("Mox", "mo", [0.6, 0, 15]), hand = { who: "Ilse", point: "hand_l" };
  const send = (n) => reachTo(max, {}, { reach: { rightHand: { t: hand, n } } });
  const heard = (k) => max.got.slice(k).filter((m) => m.type === "body-inbox").flatMap((m) => m.messages).map((m) => `${m.type} ${m.n}`).join();
  const k = max.got.length; for (let i = 0; i < 4; i++) send(1); send(2);
  const n = (req(ilse, "consent", {})?.attempts ?? []).find((t) => t.from === max.actorId)?.n;
  ok(heard(k) === "reach-refused 1,reach-refused 2" && n === 1, "RG1b a reach sent over and over is refused aloud once, a new try is refused aloud again, and the record still counts one", { heard: heard(k), n });
  req(ilse, "consent", { touch: true }); const k2 = max.got.length, out = send(2); send(2); send(3);
  ok(heard(k2) === "reach-shown 2,reach-shown 3" && out?.reach && !("n" in out.reach.rightHand), "RG1b …once Ilse opens up a yes is said the same way, and the number stays between the two of them", { heard: heard(k2), out }); }
{ // a tracked hand sends a new point every packet, under one number: one try, so one answer (RED if a try is told by its coordinates)
  const k = sly.got.length;
  for (let i = 0; i < 5; i++) reachTo(sly, {}, { reach: { rightHand: { t: { p: [30 + i / 100, 1, 30] }, n: 900 } } });
  const said = sly.got.slice(k).flatMap((m) => m.type === "body-inbox" ? m.messages : []).filter((m) => m.type?.startsWith("reach-"));
  ok(said.length === 1 && said[0].type === "reach-shown" && said[0].n === 900, "RG1c a hand that keeps moving under one number is answered once, not every packet", said); }

{ // bare points are answered 4 times in 15 s and then held back, a yes like a no (RED if either kind of answer skips the count)
  const real = Date.now; let at = real(); Date.now = () => at;
  try {
    const dotty = person("Dotty", "7d", [0, 0, -15]), dabs = person("Dabs", "7b", [0.6, 0, -15]); let n = 0;
    const said = (pts) => { const k = dabs.got.length; for (const p of pts) reachTo(dabs, {}, { reach: { rightHand: { t: { p }, n: ++n } } });
      return dabs.got.slice(k).flatMap((m) => m.type === "body-inbox" ? m.messages : []).map((m) => `${m.type} ${m.n}`).join(); };
    const inside = [0, 1.2, -15], open = [0.6, 1, -11], first = said([open, inside, open, inside]), more = said([open]) + said([inside]);
    at += 15_001; const k = dabs.got.length; pose(dabs, { p: dabs.lastPose.p, yaw: 0, reach: { rightHand: { t: { p: inside }, n } } });
    const late = dabs.got.slice(k).flatMap((m) => m.messages ?? []).map((m) => `${m.type} ${m.n}`).join();
    ok(first === "reach-shown 1,reach-refused 2,reach-shown 3,reach-refused 4" && more === "" && late === "reach-refused 6",
      "RG1d a fifth bare point in 15 s waits for its answer, whether it would be a yes or a no, and gets it from a later packet", { first, more, late });
  } finally { Date.now = real; } }
{ // a client from before numbered tries reads every reach-refused as a consent no
  const k = sly.got.length; reachTo(sly, { who: "Nobody", point: "hand_l" }); const old = refusals(sly, k).length;
  reachTo(sly, {}, { reach: { rightHand: { t: { who: "Nobody", point: "hand_l" }, n: 901 } } });
  ok(old === 0 && refusals(sly, k)[0]?.code === "not-here", "RG1e a reach without a number hears no refusal but a consent one", refusals(sly, k));
  sly.reachPoints = []; const k2 = sly.got.length, at = vic.lastPose.p; for (let i = 0; i < 6; i++) reachTo(sly, { p: [30 + i, 1, 30] }); reachTo(sly, { p: [at[0], 1.2, at[2]] });
  ok(refusals(sly, k2).length === 1, "RG1e …and six yeses it can't read don't hold back the no", sly.got.slice(k2)); }

// RT (R 2026-12-13, replacing the once-a-minute notice to the target): a refused act on my body pushes ME nothing; I read
// the tries when I choose (bare consent), one row per asker and kind, and those of people I block apart
{ const rav = person("Rav", "rv", [0, 0, 20]), ike = person("Ike", "ik", [0.6, 0, 20]);
  req(rav, "consent", { move: false, touch: false }); const k = rav.got.length;
  const shove = () => MESSAGES["puppet"]({ c: ike, ws: ike.ws, now: Date.now(), expel: () => {} }, { type: "puppet", target: "Rav", ragdoll: true });
  for (let i = 0; i < 5; i++) shove();
  reachTo(ike, { who: "Rav", point: "shoulder_l" }); for (let i = 0; i < 3; i++) req(ike, "body", { to: rav.actorId, kind: "pose" });
  reachTo(tom, { who: "Rav", point: "shoulder_l" });
  ok(!rav.got.slice(k).some((m) => m.type === "body-inbox"), "RT1 Rav is sent nothing for any of it: shoves, a hand, the body verb, from two people", rav.got.slice(k));
  const read = req(rav, "consent", {}), mine = (read?.attempts ?? []).filter((t) => t.from === ike.actorId);
  const n = Object.fromEntries(mine.map((t) => [t.cls, t.n]));
  ok(mine.length === 3 && n.pose === 3 && n.shove === 1 && n.touch === 1 && (read?.attempts ?? []).some((t) => t.from === tom.actorId), "RT2 …her own read shows one row per asker and kind, counted (repeats coalesce; the relay records one per REACH_NOTE_MS)", read?.attempts);
  req(rav, "consent", { block: ike.actorId }); req(ike, "body", { to: rav.actorId, kind: "pose" });
  const ikes = (l) => (l ?? []).filter((t) => t.from === ike.actorId).map((t) => `${t.cls}${t.n}`).sort().join(), read2 = req(rav, "consent", {});
  req(rav, "consent", { unlist: ike.actorId }); const read3 = req(rav, "consent", {});
  ok(ikes(read2?.blocked) === "pose4,shove1,touch1" && ikes(read2?.attempts) === "" && ikes(read3?.attempts) === "pose4,shove1,touch1" && ikes(read3?.blocked) === "",
    "RT3 once she blocks Ike, all his tries (earlier ones too, one row per kind) read in a list of their own; unlisted, back again", { read2, read3 });
  for (let i = 0; i < 40; i++) w.log.noteRefused(`u-cap${i}`, rav.actorId, "shove");
  const kept = w.log.live.presence.tried?.[rav.actorId] ?? [];
  ok(kept.length === 32 && kept[31].from === "u-cap39" && !kept.some((t) => t.from === ike.actorId), "RT2 …at most 32 rows per body: forty more askers push the oldest out", kept.map((t) => t.from));
  for (let i = 0; i < 40; i++) { setConsent(w.log.live.presence, rav.actorId, { block: `u-shut${i}` }); w.log.noteRefused(`u-shut${i}`, rav.actorId, "shove"); }
  const after = (w.log.live.presence.tried?.[rav.actorId] ?? []).map((t) => t.from);
  ok(after.length === 32 && after.every((f) => f.startsWith("u-cap")), "RT2 …and forty askers she blocks push out none of the open rows", after); }

// RG5
{ const out = reachTo(sly, { who: "Sly", point: "chest_front" });
  ok(out?.reach?.rightHand?.t?.who === "Sly", "RG5 self-touch relays", out);
  const out2 = reachTo(sly, { p: [0.1, 1.2, 0.05], space: "self" });
  ok(out2?.reach?.rightHand?.t?.space === "self", "RG5 …a point in your own frame, outside a neighbor's bubble, too", out2);
  // Lead call 2: no volumetric self-touch exemption — [0.6, 1.2, 0.05] is inside Sly's chest AND Vic's 0.35 m bubble
  const selfInBubble = reachTo(sly, { p: [0, 1.2, 0.05], space: "self" });
  const worldInBubble = reachTo(sly, { p: [0.6, 1.2, 0.05] });
  const authInBubble = req(sly, "reach", { at: [0.6, 1.2, 0.05] });
  ok(selfInBubble && !selfInBubble.reach && worldInBubble && !worldInBubble.reach
    && authInBubble?.ok === false && authInBubble.refused?.class === "near" && authInBubble.refused?.reason === `that's too close to ${vic.actorId}`,
    "RG5 …but a coordinate reach inside your own body still counts against a neighbor's bubble on relay (self & world) and authority",
    { selfInBubble: selfInBubble?.reach, worldInBubble: worldInBubble?.reach, authInBubble }); }

// RG6
{ const out = reachTo(sly, { p: [0.02, 1.2, 0.05] });
  ok(out && !out.reach, "RG6 a bare world point inside Vic's torso is stripped", out);
  const out2 = reachTo(sly, { p: [2.5, 1.2, 2.5] });
  ok(Array.isArray(out2?.reach?.rightHand?.t?.p), "RG6 …one in open air relays", out2);
  const out3 = reachTo(sly, { p: [-0.62, 1.2, 0.05], space: "self" });   // Sly stands at x 0.6, yaw 0: that is Vic's middle
  ok(out3 && !out3.reach, "RG6 …and a point in Sly's own frame that lands inside Vic is stripped", out3); }

// RG6b: a body turned by q (a swimmer lying flat) is held to its own turned capsule
{ const s = Math.SQRT1_2; pose(ann, { p: [5, 0, 0], q: [s, 0, 0, s] });   // 90° about +x: her local +y (head) points to world +z
  ok(Array.isArray(ann.lastPose?.q), "(RG6b setup) Ann's relayed pose keeps its q", ann.lastPose);
  const out = reachTo(bob, { p: [5, 0, 1.6] });
  ok(out && !out.reach, "RG6b a bare world point on lying Ann's head (outside the upright capsule) is stripped", out);
  const out2 = reachTo(bob, { p: [5, 1.6, 0] });
  ok(Array.isArray(out2?.reach?.rightHand?.t?.p), "RG6b …and where her head would be upright is open air, and relays", out2);
  pose(ann, { p: [5, 0, 0], yaw: 0 }); }

// RG7
{ const out = reachTo(sly, { p: [0, 1.2, 0.05], space: "Vic" });
  ok(out && !out.reach, "RG7 a point in Vic's own frame, inside her, is stripped", out);
  const out2 = reachTo(sly, { p: [0, 1.2, 2], space: "Vic" });
  ok(out2?.reach?.rightHand?.t?.space === "Vic", "RG7 …one two metres in front of her relays", out2); }

// RG8
{ const out = reachTo(sly, { who: "Nobody", point: "chest_front" });
  ok(out && !out.reach, "RG8 a hand toward someone who isn't here is stripped", out); }

// RG21 (review of #260): a point in one body's frame is drawn where it lands in the world (reach-net.js resolves it
// in their frame), so a point given in Vic's frame that rests inside Tom is held to Tom's table
{ const out = reachTo(sly, { p: [-0.62, 1.2, 0.05], space: "Vic" });   // Vic stands at the origin, yaw 0: that is Tom's middle
  ok(out && !out.reach, "RG21 a point in Vic's frame that lands inside Tom is stripped", out);
  const out2 = reachTo(sly, { p: [0, 1.2, 2], space: "Vic" });
  ok(out2?.reach?.rightHand?.t?.space === "Vic", "RG21 …one in Vic's frame in open air still relays", out2); }

// RG22 (review of #260): receivers turn a body by its pose's q when it has one (remotes.js), so the gate does too.
// Sly at x 0.6, turned half round by q while yaw stays 0: her own +x is the world's -x, so [0.62, 1.2, 0.05] is Vic's middle
{ const out = reachTo(sly, { p: [0.62, 1.2, 0.05], space: "self" }, { q: [0, 1, 0, 0] });
  ok(out && !out.reach, "RG22 a point in Sly's own frame, turned by q, that lands inside Vic is stripped", out);
  pose(sly, { p: [0.6, 0, 0], yaw: 0 }); }

// RG23: a `space` point is metres at any body size (docs/guide/BODY-STATE.md; reach-net.js localToWorld on the unscaled root);
// only the frame's own capsule grows with the body. Vic at 2×
{ const big = pose(vic, { p: [0, 0, 0], yaw: 0, scale: 2 });
  ok(big?.scale === 2, "(RG23 setup) Vic stands at 2×", big);
  const out = reachTo(sly, { p: [-0.62, 1.2, 0.05], space: "Vic" });   // 0.62 m out is Tom's middle, not 1.24 m
  ok(out && !out.reach, "RG23 a point 0.62 m out in a 2× Vic's frame lands 0.62 m out, inside Tom, and is stripped", out);
  const out2 = reachTo(tom, { p: [0, 1.2, 0.5], space: "Vic" });   // halved, 0.25 m: inside her 2× capsule
  ok(out2 && !out2.reach, "RG23 …and her own capsule is judged at her size: a point 0.5 m in front of a 2× Vic is on her", out2);
  const out3 = reachTo(tom, { p: [0, 1.2, 1.5], space: "Vic" });
  ok(out3?.reach?.rightHand?.t?.space === "Vic", "RG23 …one 1.5 m in front of her relays", out3);
  pose(vic, { p: [0, 0, 0], yaw: 0 }); }

// RG10 (everything above went through the relay only)
ok(w.log.seq === head0, "RG10 nothing about a reach is appended to the log", w.log.live.entries.slice(head0 + 1).map((e) => e.verb));


// RG9 (Tom: a stranger neither of Vic's lists names)
{ req(vic, "consent", { touch: true });
  const r = req(tom, "reach", { who: vic.actorId, point: "upper_back" });
  ok(r?.ok && r.outcome === "allowed", "(RG9 setup) Vic opens touch; Tom reaches for her through the authority's reach verb", r);
  const out = reachTo(tom, { who: "Vic", point: "upper_back" });
  ok(out?.reach?.rightHand?.t?.point === "upper_back", "RG9 a touch Vic's open gate admits relays", out);
  const k = tom.got.length;   // from before the change: the revocation is what Tom hears, whenever it reaches him
  req(vic, "consent", { touch: false });
  // review of #260: the hand already resting on her leaves at once, from the pose joiners are handed and the
  // next frame, without Tom sending another packet
  ok(!tom.lastPose?.reach && w.dirty.has(tom.id) && !w.dirty.get(tom.id)?.reach, "RG24 …and the hand Tom already holds there leaves his standing pose and the next frame at once", { last: tom.lastPose?.reach, dirty: w.dirty.get(tom.id)?.reach });
  const heard = tom.got.slice(k).filter((m) => m.type === "body-inbox").flatMap((m) => m.messages);
  ok(heard.map((m) => m.type).join() === "body-revoked,reach-refused", "RG24 …and Tom hears once that the touch he asked for ended, and once that his hand is no longer shown", heard);
  const out2 = reachTo(tom, { who: "Vic", point: "upper_back" });
  ok(out2 && !out2.reach, "RG9 …and Vic closing touch ends it at the relay too", out2); }

const live = w.log.live;
const rf = (r) => (r?.ok === false ? r.refused ?? r : r);
const shoulder = (c, who) => reachTo(c, { who, point: "shoulder_l" });
const idle = (c) => pose(c, { p: c.lastPose?.p ?? [0, 0, 0], yaw: 0 });

// HH: a hand held out may be taken. Hol's touch gate is shut; Tak's is open.
{ const hol = person("Hol", "ho", [-10, 0, -10]), tak = person("Tak", "ta", [-9.4, 0, -10]);
  req(hol, "consent", { touch: false }); req(tak, "consent", { touch: true });
  const take = (point = "hand_r") => pose(tak, { p: [-9.4, 0, -10], yaw: 0, reach: { leftHand: { t: { who: "Hol", point } } } });
  const hold = () => pose(hol, { p: [-10, 0, -10], yaw: 0, reach: { rightHand: { t: { who: "Tak", point: "hand_l" } } } });
  const shown = (r) => !!r?.reach?.leftHand, tries = () => JSON.stringify(req(hol, "consent", {}).attempts);
  const before = shown(take()), n0 = tries(); pose(tak, { p: [-9.4, 0, -10], yaw: 0 }); hold();
  const met = shown(take()), elsewhere = shown(take("shoulder_r")), n1 = tries();
  take(); const k = tak.got.length; pose(hol, { p: [-10, 0, -10], yaw: 0 }); const after = shown(take()), told = tak.got.slice(k).flatMap((m) => m.messages ?? []).map((m) => m.type), n2 = tries();
  req(hol, "consent", { block: tak.actorId }); hold(); const blocked = shown(take());
  ok(!before && met && !elsewhere && !after && told.includes("reach-revoked") && !told.includes("reach-refused") && n2 === n1 && !blocked,
    "HH1 with a shut touch gate, the hand you hold out may be taken, and only that hand; when you let go they hear that, not a refusal, and no try is noted; somebody you block can't take it", { before, met, elsewhere, after, told, n0, n1, n2, blocked });
  w.clients.delete(hol); w.clients.delete(tak); }
{ const hol = person("Hol", "ho2", [-10, 0, -10]), tak = person("Tak", "ta2", [-9.4, 0, -10]);
  req(tak, "consent", { touch: true });
  let n = 0;
  const take = () => !!pose(tak, { p: [-9.4, 0, -10], yaw: 0, reach: { leftHand: { t: { who: "Hol", point: "hand_r" }, n: ++n } } })?.reach?.leftHand;
  const hold = (at: number) => pose(hol, { p: [-10, 0, -10], yaw: 0, reach: { rightHand: { t: { who: "Tak", point: "hand_l" }, n: at } } });
  const stop = () => { req(hol, "consent", { touch: false }); return !tak.lastPose?.reach; };
  req(hol, "consent", { touch: true }); hold(1); const open = take();
  const left = stop(), again = take(); hold(1); const later = take();   // their page hasn't heard yet and still sends the old hand
  hold(2); const anew = take(), leftAgain = stop(), after = take();     // held out anew, and stopped with the gate shut already
  pose(hol, { p: [-10, 0, -10], yaw: 0 }); hold(2); const lowered = take();
  ok(open && left && !again && !later && anew && leftAgain && !after && lowered,
    "HH2 turning touch off lets go of a held-out hand too, and the hand that was out then is no yes to a new try, until it's lowered or held out anew", { open, left, again, later, anew, leftAgain, after, lowered });
  w.clients.delete(hol); w.clients.delete(tak); }
// ---- F5: every contact point is classed by the reach verb as the relay classes it ----
{ const { CONTACT_POINTS } = await import("../../shared/contact.js");
  const fay = person("Fay", "f", [0, 0, 10]), gil = person("Gil", "g", [0.6, 0, 10]);
  req(gil, "consent", { touch: false });   // every point refused, so both the verb and the relay say the class they judged
  const bad = [];
  for (const point of Object.keys(CONTACT_POINTS)) {
    const v = rf(req(fay, "reach", { who: gil.actorId, point }));
    const verbCls = v?.code === "consent" ? v.class : `not refused for consent: ${v?.code}: ${v?.reason}`;
    const k = fay.got.length;
    reachTo(fay, { who: "Gil", point }); idle(fay);
    const relayCls = refusals(fay, k)[0]?.class ?? "relayed";
    if (verbCls !== relayCls) bad.push({ point, verb: verbCls, relay: relayCls }); }
  ok(Object.keys(CONTACT_POINTS).length === 27 && bad.length === 0, "RG14 each of the 27 contact points: the reach verb's class is the relay's (one classifier)", bad); }
// ---- #14: body-advertised contact points (per-target contacts at both relay and authority, fail-closed tier) ----
{ const { contactsFromGltf } = await import("../../shared/contact.js");
  const crowContacts = contactsFromGltf({
    asset: { version: "2.0", extras: { eidoverse: { contacts: {
      wing_l: { offset: [0.3, 1.0, 0], tier: "social", tags: ["wing"] },
      beak: { offset: [0, 1.4, 0.2], tags: ["face"] },   // omitted tier -> fails closed to intimate
    } } } },
    nodes: [{ name: "CrowRoot" }],
  });
  const reacher = person("Ren", "rn", [0, 0, 14]), crow = person("Crow", "cw", [0.6, 0, 14]);
  crow.contacts = crowContacts;
  req(crow, "consent", { touch: false });
  const vWing = rf(req(reacher, "reach", { who: crow.actorId, point: "wing_l" }));
  const vBeak = rf(req(reacher, "reach", { who: crow.actorId, point: "beak" }));
  const vHand = rf(req(reacher, "reach", { who: crow.actorId, point: "hand_l" }));
  const k1 = reacher.got.length;
  reachTo(reacher, { who: "Crow", point: "wing_l" }); idle(reacher);
  const rWingCls = refusals(reacher, k1)[0]?.class ?? "relayed";
  const k2 = reacher.got.length;
  reachTo(reacher, { who: "Crow", point: "beak" }); idle(reacher);
  const rBeakCls = refusals(reacher, k2)[0]?.class ?? "relayed";
  req(crow, "consent", { touch: true });
  const allowedWing = reachTo(reacher, { who: "Crow", point: "wing_l" });
  const droppedHand = reachTo(reacher, { who: "Crow", point: "hand_l" });
  idle(reacher);
  ok(vWing?.code === "consent" && vWing.class === "touch" && rWingCls === "touch"
    && vBeak?.code === "consent" && vBeak.class === "intimate" && rBeakCls === "intimate"
    && vHand?.code === "shape" && allowedWing?.reach?.rightHand?.t?.point === "wing_l" && !droppedHand?.reach,
    "RG15 #14 custom body contacts: relay and reach verb agree on touch, fail-closed intimate, and absent points",
    { vWing, rWingCls, vBeak, rBeakCls, vHand, allowedWing: allowedWing?.reach, droppedHand: droppedHand?.reach }); }
// ---- #14 M1 + S3: VRM0 node-anchored tail tip & mid-tail gated by coordinates + per-target wire canonicalization ----
{ const THREE = await import("three");
  const { rigMath } = await import("../../shared/rig.js");
  const { contactAnchorCtxForGltf } = rigMath(THREE);
  const { bodyProfileFromGltf } = await import("../../shared/contact.js");
  const profileOf = (g: any) => bodyProfileFromGltf(g, contactAnchorCtxForGltf(g));
  const draProf = profileOf({
    asset: { version: "2.0", extras: { eidoverse: { contacts: {
      nape: { offset: [0, 1.5, -0.1], tier: "social", tags: ["neck"] },
    } } } },
    scenes: [{ nodes: [0] }],
    nodes: [
      { name: "Hips", translation: [0, 0.95, 0], children: [1] },
      // VRM0 raw +z = 0.9 -> browser rotateVRM0 draws tail behind wearer at z = -0.9!
      { name: "TailTip", translation: [0, -0.45, 0.9], extras: { eidoverse: { contact: { name: "tail_tip", tier: "intimate", tags: ["tail"] } } } },
    ],
    extensions: { VRM: { humanoid: { humanBones: [{ bone: "hips", node: 0 }] } } },
  });
  const reacher = person("Ren2", "r2", [0, 0, 18]), dra = person("Dra", "dr", [0.4, 0, 18.6]);
  dra.contacts = draProf.contacts; dra.bounds = draProf.bounds;
  req(dra, "consent", { touch: false });
  const tailTipWorld = [0.4, 0.5, 18.6 - 0.9];
  const midTailWorld = [0.4, 0.78, 18.6 - 0.5];
  const rSpaceTip = reachTo(reacher, { space: "Dra", p: [0, 0.5, -0.9] });
  const rSpaceMid = reachTo(reacher, { space: "Dra", p: [0, 0.78, -0.5] });
  const rWorldTip = reachTo(reacher, { p: tailTipWorld });
  const rWorldMid = reachTo(reacher, { p: midTailWorld });
  const vAtTip = rf(req(reacher, "reach", { at: tailTipWorld }));
  const vAtMid = rf(req(reacher, "reach", { at: midTailWorld }));
  idle(reacher);
  req(dra, "consent", { touch: true });
  const rNape = reachTo(reacher, { who: "Dra", point: "nape" });
  const hum = person("Hum", "hm", [-0.4, 0, 18]);
  req(hum, "consent", { touch: true });
  const rAlias = reachTo(reacher, { who: "Hum", point: "left shoulder" });
  idle(reacher);
  ok(!rSpaceTip?.reach && !rSpaceMid?.reach && !rWorldTip?.reach && !rWorldMid?.reach
    && vAtTip?.code === "consent" && vAtTip.class === "intimate"
    && vAtMid?.code === "consent" && vAtMid.class === "intimate"
    && rNape?.reach?.rightHand?.t?.point === "nape" && rAlias?.reach?.rightHand?.t?.point === "shoulder_l",
    "RG15b #14 VRM0 node-anchored tail tip & mid-tail are gated by coordinates at relay and authority, and wire aliases resolve per target",
    { rSpaceTip: rSpaceTip?.reach, rSpaceMid: rSpaceMid?.reach, rWorldTip: rWorldTip?.reach, rWorldMid: rWorldMid?.reach, vAtTip, vAtMid, rNape: rNape?.reach, rAlias: rAlias?.reach }); }
// ---- #14 M3 + R5 M1: authority & relay gate EVERY overlapping body hit (no masking hole) ----
{ const THREE = await import("three");
  const { rigMath } = await import("../../shared/rig.js");
  const { contactAnchorCtxForGltf } = rigMath(THREE);
  const { bodyProfileFromGltf } = await import("../../shared/contact.js");
  const wingGltf = {
    asset: { version: "2.0" },
    scenes: [{ nodes: [0] }],
    nodes: [
      { name: "Chest", translation: [0, 1.3, 0], children: [1, 2] },
      { name: "WingL", translation: [1.5, 0.0, 0.0], extras: { eidoverse: { contact: { name: "wing_l", tier: "social", radius: 0.3 } } } },
      { name: "WingR", translation: [-1.5, 0.0, 0.0], extras: { eidoverse: { contact: { name: "wing_r", tier: "social", radius: 0.3 } } } },
    ],
    extensions: { VRMC_vrm: { humanoid: { humanBones: { chest: { node: 0 } } } } },
  };
  const wingProf = bodyProfileFromGltf(wingGltf, contactAnchorCtxForGltf(wingGltf));
  const pWg = person("PWg", "wg", [4, 0, 14]), pCb = person("PCb", "cb", [5, 0, 14]), pCa = person("PCa", "ca", [5, 0, 14.6]);
  pWg.contacts = wingProf.contacts; pWg.bounds = wingProf.bounds;
  req(pWg, "consent", { touch: true });
  req(pCb, "consent", { touch: false });
  const vMulti = rf(req(pCa, "reach", { at: [5, 1.3, 14] }));
  ok(vMulti?.code === "consent" && vMulti.class === "intimate",
    "RG15c #14 M3 authority reach {at} gates every overlapping body (consenting winged neighbour cannot bypass non-consenting chest)",
    vMulti);
  // R5 M1 (no masking hole): a consenting body standing inside a touch:false body's wing must NOT unlock the wing
  req(pWg, "consent", { touch: false });
  req(pCb, "consent", { touch: true });
  const vNoMask = rf(req(pCa, "reach", { at: [5, 1.3, 14] }));
  const rNoMask = reachTo(pCa, { p: [5, 1.3, 14] });
  const rSpaceNoMask = reachTo(pCa, { space: "PCb", p: [0, 1.3, 0] });
  idle(pCa);
  ok(vNoMask?.code === "consent" && !rNoMask?.reach && !rSpaceNoMask?.reach,
    "RG15c #14 R5 M1 consenting body standing inside touch:false wing cannot mask the wing at authority or relay (world or space)",
    { vNoMask, rNoMask: rNoMask?.reach, rSpaceNoMask: rSpaceNoMask?.reach });
  // R7 S4: same overlap with creation order reversed (consenting core created BEFORE touch:false wing -> kills bodiesAt first-hit-only)
  const pCbRev = person("PCbR", "cr", [10, 0, 14]);
  const pWgRev = person("PWgR", "wr", [9, 0, 14]);
  const pCaRev = person("PCaR", "ar", [10, 0, 13.4]);
  pWgRev.contacts = wingProf.contacts; pWgRev.bounds = wingProf.bounds;
  req(pCbRev, "consent", { touch: true }); req(pWgRev, "consent", { touch: false });
  const vNoMaskRev = rf(req(pCaRev, "reach", { at: [10, 1.3, 14] }));
  const rNoMaskRev = reachTo(pCaRev, { p: [10, 1.3, 14] });
  idle(pCaRev);
  ok(vNoMaskRev?.code === "consent" && !rNoMaskRev?.reach,
    "RG15c #14 R7 S4 reversed creation order (consenting core first, touch:false wing second) still refuses both authority and relay",
    { vNoMaskRev, rNoMaskRev: rNoMaskRev?.reach });
  // R4 SHOULD 2 (S3): overlapping consenting wings record `primary` in P.reaches so revoking `primary` emits body-revoked
  const pWg2 = person("PWg2", "w2", [3.6, 0, 14]);
  pWg2.contacts = wingProf.contacts; pWg2.bounds = wingProf.bounds;
  req(pWg, "consent", { touch: true }); req(pWg2, "consent", { touch: true });
  const vTwoWings = req(pCa, "reach", { at: [4.6, 1.3, 14] }); // closer to pWg (0.6 m) than pWg2 (1.0 m), both non-core
  const kRev = pCa.got.length;
  req(pWg, "consent", { touch: false });
  const gotRev = pCa.got.slice(kRev).filter((m) => m.type === "body-inbox").flatMap((m) => m.messages).some((m) => m.type === "body-revoked" && m.by === pWg.actorId);
  ok(vTwoWings?.ok && vTwoWings.touching === pWg.actorId && gotRev,
    "RG15c #14 R4 S3 multi-hit reach {at} records the same primary body it reports so revoking primary emits body-revoked",
    { vTwoWings, gotRev });
  // R4 N3: plain humanoid lying pose uses pose q in world.ts bodyProfileOf for authority reach {at}
  const pLie = person("PLie", "li", [2, 0, 14]);
  pose(pLie, { p: [2, 0, 14], q: [-Math.SQRT1_2, 0, 0, Math.SQRT1_2] });
  req(pLie, "consent", { touch: false });
  const pLieA = person("PLieA", "la", [2, 0, 12.6]);
  const vLie = rf(req(pLieA, "reach", { at: [2, 0.05, 12.8] }));
  ok(vLie?.code === "consent",
    "RG15c #14 R4 N3 authority reach {at} honors lying plain-humanoid pose rotation via bodyProfileOf",
    vLie); }

// ---- consent refusals don't say WHY to the asker (10-13 consent research; coordinator 10-15) ----
const lu = person("Lu", "l", [0, 0, -10]), mo = person("Mo", "m", [0.6, 0, -10]);
const ned = person("Ned", "n", [-0.6, 0, -10]), kit = person("Kit", "k", [0.3, 0, -9.5]);
const said = () => { const v = rf(req(lu, "reach", { who: mo.actorId, point: "chest_front" }));   // whole objects: a field added for one cause is a leak
  idle(lu); const k0 = lu.got.length; const g = w.log.reachAdmits(lu.actorId, mo.actorId, "intimate"); reachTo(lu, { who: "Mo", point: "chest_front" }); const inbox = refusals(lu, k0);
  const k = lu.got.length; MESSAGES["puppet"]({ c: lu, ws: lu.ws, now: Date.now(), expel: () => {} }, { type: "puppet", target: "Mo", pose: { head: [0, 0, 0, 1] } });
  const puppet = lu.got.slice(k).find((m) => m.type === "error");   // the relay's own puppet path (server/messages.ts bodyRefusal), not the authority's body verb
  return { verb: v, relay: g, inbox, pose: rf(req(lu, "body", { to: mo.actorId, kind: "pose" })), puppet }; };
let tierNobody, perPerson;   // the two ways to be refused: a gate off, and a block
{ req(mo, "consent", { touch: false }); tierNobody = said(); const r1 = rf(req(mo, "consent", {}));
  req(mo, "consent", { touch: true });
  req(mo, "consent", { block: lu.actorId });
  perPerson = said();
  const same = (k) => JSON.stringify(tierNobody[k]) === JSON.stringify(perPerson[k]) && perPerson[k] != null;
  ok(same("verb") && perPerson.verb.code === "consent", "RL1 the reach verb's refusal is byte-identical for a closed touch gate and a block", { tierNobody, perPerson });
  ok(same("relay") && same("inbox") && perPerson.inbox.length === 1, "RL1 …so is what the relay tells a stripped reacher (its answer and its inbox message)", { tierNobody, perPerson });
  ok(same("pose"), "RL1 …and the body verb's (pose)", { tierNobody, perPerson });
  ok(same("puppet") && perPerson.puppet.error === relayNo("Mo", "pose"), "RL1 …and the relay's puppet path (posing someone: server/messages.ts bodyRefusal) says the one uniform sentence", { tierNobody, perPerson, want: relayNo("Mo", "pose") });
  ok(![tierNobody, perPerson].some((s) => /gate|never allows|block|from Lu|u-l|from you|their consent|is off/.test(JSON.stringify(s))), "RL1 …neither mentions a gate or a block", perPerson);
  const r2 = rf(req(mo, "consent", {})), why = (r) => [...(r?.attempts ?? []), ...(r?.blocked ?? [])].filter((a) => a.from === lu.actorId).map((a) => a.why);
  ok(why(r1).length && why(r1).every((x) => /touch gate is off|intimate is only for people/.test(x)) && why(r1).some((x) => /touch gate is off/.test(x)) && why(r2).length && why(r2).every((x) => /never allows/.test(x)),
    "RL2 Mo's own record of tries still keeps the real cause (the latest, per row)", { r1: why(r1), r2: why(r2) }); }

// RG26 (review of #260): pulling a nail (unpin) and a drag's stream are held to the target's displace consent (her move
// gate) like the grab is; the agent runtime applies an unpin on the word that the server checked it
{ req(vic, "consent", { move: false });
  const drag = (m) => MESSAGES["bodydrag"]({ c: sly, ws: sly.ws, now: Date.now(), expel: () => {} }, { type: "bodydrag", target: "Vic", ...m });
  const kv = vic.got.length, ks = sly.got.length;
  drag({ unpin: { joint: "hand_l" } }); drag({ pose: { p: [0, 1, 0] } });
  const reached = vic.got.slice(kv).filter((m) => m.type === "bodydrag");
  ok(reached.length === 0, "RG26 with Vic's move gate off, Sly's unpin and drag samples never reach her", reached);
  ok(sly.got.slice(ks).some((m) => m.type === "error"), "RG26 …and Sly is told the unpin was refused", sly.got.slice(ks));
  drag({ end: true });
  ok(vic.got.slice(kv).some((m) => m.type === "bodydrag" && m.end != null), "RG26 …an end still goes through", vic.got.slice(kv));
  // RG26b (house 6340433633 Q3): an unpin riding an end is checked too; the end goes through without it
  const kv2 = vic.got.length, ks2 = sly.got.length;
  drag({ end: true, unpin: { joint: "hand_l" } });
  const got2 = vic.got.slice(kv2).filter((m) => m.type === "bodydrag");
  ok(got2.length === 1 && got2[0].end != null && got2[0].unpin === undefined && sly.got.slice(ks2).some((m) => m.type === "error"),
    "RG26b an unpin sent with an end is refused like any unpin (Sly is told); the end still reaches Vic, without it", { got2, sly: sly.got.slice(ks2) });
  // RG26c (review of the house fixes): a nail (pinAt) riding an end is the same act: refused, dropped, the end goes bare
  const kv3 = vic.got.length, ks3 = sly.got.length;
  drag({ end: true, pinAt: { joint: "head", at: [0, 1.9, 0] } });
  const got3 = vic.got.slice(kv3).filter((m) => m.type === "bodydrag");
  ok(got3.length === 1 && got3[0].end != null && got3[0].pinAt === undefined && sly.got.slice(ks3).some((m) => m.type === "error"),
    "RG26c a nail (pinAt) sent with an end is refused (Sly is told); the end still reaches Vic, without it", { got3, sly: sly.got.slice(ks3) }); }

{ const drag = (m) => MESSAGES["bodydrag"]({ c: sly, ws: sly.ws, now: Date.now(), expel: () => {} }, { type: "bodydrag", target: "Vic", ...m });
  const final = { end: true, pose: { hips: [0, 0, 0, 1] }, p: [8, 0, 0], yaw: 0.7, sim: { j: ["hips"], p: [8, 1, 0], v: [0, 1, 0] } };
  req(vic, "consent", { move: true });
  const kg = vic.got.length; drag({ grab: { joint: "hips" } });
  ok(vic.got.slice(kg).some((m) => m.type === "bodydrag" && m.grab?.joint === "hips"), "Vic allows Sly's grab before closing move", vic.got.slice(kg));
  const sample = { pose: { hips: [0, 0, 0, 1] }, p: [1, 0, 0], yaw: 0.2 };
  const ks = vic.got.length; drag(sample);
  const ongoing = vic.got.slice(ks).filter((m) => m.type === "bodydrag");
  ok(ongoing.length === 1 && ongoing[0].end === undefined
    && JSON.stringify(ongoing[0].pose) === JSON.stringify(sample.pose)
    && JSON.stringify(ongoing[0].p) === JSON.stringify(sample.p) && ongoing[0].yaw === sample.yaw,
    "An allowed ongoing drag sample reaches Vic without ending the drag", ongoing);
  const ka = vic.got.length; drag(final);
  const allowed = vic.got.slice(ka).find((m) => m.type === "bodydrag");
  ok(allowed?.end === true && JSON.stringify(allowed.pose) === JSON.stringify(final.pose)
    && JSON.stringify(allowed.p) === JSON.stringify(final.p) && allowed.yaw === final.yaw
    && JSON.stringify(allowed.sim) === JSON.stringify(final.sim), "An allowed release carries the final handover", allowed);
  req(vic, "consent", { move: false });
  for (const [name, release] of [["final sample", final], ["final sample and nail", { ...final, pinAt: { joint: "hips", at: [8, 1, 0] } }]]) {
    const k = vic.got.length; drag(release);
    const got = vic.got.slice(k).filter((m) => m.type === "bodydrag");
    ok(got.length === 1 && got[0].end === true && Object.keys(got[0]).sort().join(",") === "by,byActor,end,type",
      `Once Vic closes move, Sly's ${name} becomes a bare release`, got);
  }
  const kb = vic.got.length; drag({ end: true });
  const bare = vic.got.slice(kb).filter((m) => m.type === "bodydrag");
  ok(bare.length === 1 && bare[0].end === true && Object.keys(bare[0]).sort().join(",") === "by,byActor,end,type",
    "A bare release still reaches Vic while her move gate is closed", bare);
}

// RG16c (review of the house fixes): a touch the allow list admitted is let go: once its hand has landed and leaves, it is
// no longer under way (touchedBy, and no body-revoked later for a hand that isn't there)
{ const rho = person("Rho", "h3", [-16, 0, -16]), sam = person("Sam", "j3", [-16.6, 0, -16]);
  req(rho, "consent", { allow: sam.actorId });
  ok(req(sam, "reach", { who: rho.actorId, point: "shoulder_l" })?.ok === true && !!shoulder(sam, "Rho")?.reach, "(RG16c setup) Rho allows Sam; Sam's hand lands and relays");
  const during = !!live.presence.reaches?.[sam.actorId];
  idle(sam);
  ok(during && !live.presence.reaches?.[sam.actorId], "RG16c after Sam lets go, the allowed touch is no longer under way", { during, after: live.presence.reaches?.[sam.actorId] }); }
// LM1–LM4 (#555 relay limb-name validation): advertised limb list enforced in gateReach & reachHitsOf,
// missing list defaults to the 4 humanoid limbs (never fails open), refused/unreadable body fails closed (empty set),
// and MAX_REACH_LIMBS (16) caps per-packet limbs.
{ const tgt = person("LmTgt", "lt", [-10, 0, -10]);
  const cloud = person("LmCloud", "lc", [-10.5, 0, -10]);
  req(tgt, "consent", { touch: true });
  const sh = { who: "LmTgt", point: "shoulder_l" };

  cloud.reachLimbs = new Set(["antenna", "mitten_l"]);
  const out1 = pose(cloud, { p: [-10.5, 0, -10], yaw: 0, reach: { mitten_l: { t: sh }, rightHand: { t: sh }, tentacle99: { t: sh } } });
  const hits1 = reachHitsOf(cloud, { p: [-10.5, 0, -10], yaw: 0, reach: { mitten_l: { t: sh }, rightHand: { t: sh } } });
  ok(JSON.stringify(Object.keys(out1?.reach ?? {})) === JSON.stringify(["mitten_l"])
    && hits1.has("mitten_l") && !hits1.has("rightHand"),
    "LM1 gateReach and reachHitsOf keep advertised non-humanoid limb (mitten_l) and drop unadvertised rightHand / made-up names",
    { relayed: Object.keys(out1?.reach ?? {}), hits: [...hits1.keys()] });

  cloud.reachLimbs = null;
  const openBag: Record<string, any> = { rightHand: { t: sh } };
  for (let i = 0; i < 16; i++) openBag[`tentacle_${i}`] = { t: sh };
  const out2 = pose(cloud, { p: [-10.5, 0, -10], yaw: 0, reach: openBag });
  ok(JSON.stringify(Object.keys(out2?.reach ?? {})) === JSON.stringify(["rightHand"]),
    "LM2 missing limb list (null) falls back to the 4 humanoid defaults and never fails open to made-up names",
    Object.keys(out2?.reach ?? {}));

  cloud.reachLimbs = new Set();
  const out3 = pose(cloud, { p: [-10.5, 0, -10], yaw: 0, reach: { rightHand: { t: sh }, leftHand: { t: sh } } });
  const badDir = path.join(root, "opt", "eidoverse", "assets", "vrms");
  fs.mkdirSync(badDir, { recursive: true });
  const corruptPath = path.join(badDir, "corrupt_lm3.glb");
  fs.writeFileSync(corruptPath, new Uint8Array([0x00, 0x01, 0x02, 0x03]));
  const corruptProf = bodyProfileForAvatarPath("eidoverse/assets/vrms/corrupt_lm3.glb");
  ok(!out3?.reach && corruptProf.reachLimbs !== null && corruptProf.reachLimbs.size === 0,
    "LM3 empty limb list (refused tags or unreadable body file) fails closed with 0 admitted limbs",
    { relayed: out3?.reach, corruptSize: corruptProf.reachLimbs?.size ?? null });

  const twenty = Array.from({ length: 20 }, (_, i) => `arm_${i}`);
  cloud.reachLimbs = new Set(twenty);
  const bigBag: Record<string, any> = {};
  for (const k of twenty) bigBag[k] = { t: sh };
  const out4 = pose(cloud, { p: [-10.5, 0, -10], yaw: 0, reach: bigBag });
  ok(Object.keys(out4?.reach ?? {}).length === 16,
    "LM4 per-packet MAX_REACH_LIMBS (16) caps limbs even when more are advertised",
    Object.keys(out4?.reach ?? {}).length);
  w.clients.delete(tgt); w.clients.delete(cloud); }

// RR (R 10-28 13:44, "lift caps in general"): the relay forwards a puppet or a grab from any distance unless the world sets a
// range (@world.body-default.range, m); consent still decides
{ const P = await import("../../shared/protocol/phys-const.js");
  const una = person("Una", "un", [40, 0, 40]), far = person("Fen", "fe", [70, 0, 40]);   // 30 m apart
  req(una, "consent", { move: true, touch: true });
  const puppet = (m) => { const k = una.got.length, kf = far.got.length; MESSAGES["puppet"]({ c: far, ws: far.ws, now: Date.now(), expel: () => {} }, { type: "puppet", target: "Una", ...m });
    return { got: una.got.slice(k).filter((x) => x.type === "puppet").length, err: far.got.slice(kf).find((x) => x.type === "error")?.error ?? null }; };
  const g = (m) => { const k = una.got.length; MESSAGES["bodydrag"]({ c: far, ws: far.ws, now: Date.now(), expel: () => {} }, { type: "bodydrag", target: "Una", grab: { joint: "hips" } }); return una.got.slice(k).filter((x) => x.type === "bodydrag").length; };
  const a = puppet({ ragdoll: true }), b = puppet({ pose: { head: [0, 0, 0, 1] } });
  ok(P.BODY_RANGE === null && a.got === 1 && b.got === 1 && g() === 1, "RR1 no range by default: Fen's knock-over, pose and grab reach Una from 30 m (her consent allows them)", { a, b, range: P.BODY_RANGE });
  MESSAGES["bodydrag"]({ c: far, ws: far.ws, now: Date.now(), expel: () => {} }, { type: "bodydrag", target: "Una", end: true });   // Fen lets go: no drag under way below
  const set = w.log.requestSync(OWNER, "set", { id: "@world", component: "body-default", value: { range: 5 } });
  const c = puppet({ ragdoll: true }), d = puppet({ pose: { head: [0, 0, 0, 1] } });
  ok(set?.ok && c.got === 0 && /30\.0 m away/.test(c.err ?? "") && /5 m/.test(c.err ?? "") && d.got === 0 && g() === 0, "RR2 a world that sets range 5 refuses them from 30 m, saying how far and the world's range", { set, c, d });
  let rrT = Date.now();
  const moveRelay = (c, p) => {
    const cur = c.lastPose?.p ?? p;
    const d = Math.hypot(p[0] - cur[0], p[1] - cur[1], p[2] - cur[2]);
    const steps = Math.max(1, Math.ceil(d / 3));   // honest client steps (<= TRACK.cap = 4 m each)
    for (let i = 1; i <= steps; i++) {
      const f = i / steps;
      rrT += 600;   // 3 m / 0.6 s = 5 m/s, within TRACK.speed (6 m/s)
      pose(c, { p: [cur[0] + (p[0] - cur[0]) * f, cur[1] + (p[1] - cur[1]) * f, cur[2] + (p[2] - cur[2]) * f], yaw: 0 }, rrT);
      commitFrames(c);
    }
  };
  moveRelay(far, [44, 0, 40]);
  ok(puppet({ ragdoll: true }).got === 1, "RR3 …and forwards them within it");
  req(una, "consent", { move: false }); ok(puppet({ ragdoll: true }).got === 0, "RR4 …where consent still decides");
  moveRelay(far, [70, 0, 40]); const shut = puppet({ ragdoll: true });
  req(una, "consent", { move: true }); const open = puppet({ ragdoll: true });
  ok(shut.got === 0 && open.got === 0 && /get closer/.test(shut.err ?? "") && shut.err === open.err, "RR5 …and out of range the answer is the same whatever her gates, so distance can't read them", { shut, open });
  // RR6–RR9: the same rule at the other three sites. Each act runs once with Una's gates open and once shut (the arms);
  // RR9 runs them within range, where the arms must differ, so the shut arm really was shut
  const gates = (on) => { req(una, "consent", { move: on, touch: on }); const t = req(una, "consent", {})?.table; return t?.move === on && t?.touch === on; };
  const nail = (from, tgt) => { const k = tgt.got.length, kf = from.got.length;
    MESSAGES["bodydrag"]({ c: from, ws: from.ws, now: Date.now(), expel: () => {} }, { type: "bodydrag", target: tgt.id, pinAt: { joint: "hips", at: [40, 1, 40] } });
    return { got: tgt.got.slice(k).filter((x) => x.type === "bodydrag").length, err: from.got.slice(kf).find((x) => x.type === "error")?.error ?? null }; };
  let tries = 0;
  const farBoth = (a, b) => a.length === 1 && /get closer$/.test(a[0]) && a[0] === b[0];   // said once to each, in the same words
  const hand = (from, tgt) => { const k = from.got.length, out = reachTo(from, {}, { reach: { rightHand: { t: { who: tgt.id, point: "shoulder_l" }, n: ++tries } } });
    return { relayed: !!out?.reach, notes: refusals(from, k).map((r) => r.why) }; };
  const verb = (from, tgt) => { const r = req(from, "body", { to: tgt.actorId, kind: "pose" }), x = rf(r); return { ok: r?.ok === true, code: x?.code ?? null, reason: x?.reason ?? null }; };
  const arms = (f) => { const on = gates(true) ? f() : "setup: gates didn't open"; const off = gates(false) ? f() : "setup: gates didn't shut"; return { on, off }; };
  { const { on, off } = arms(() => nail(far, una));
    ok(on.got === 0 && off.got === 0 && /get closer/.test(on.err ?? "") && on.err === off.err, "RR6 a non-grab bodydrag nail from 30 m forwards nothing and says the range, the same whatever her move gate", { on, off }); }
  { const { on, off } = arms(() => hand(far, una));
    ok(!on.relayed && !off.relayed && farBoth(on.notes, off.notes), "RR7 a reach descriptor on Una's shoulder from 30 m is stripped and says the range, the same whatever her touch gate", { on, off }); }
  // the authority keeps its own bodies, inside this world's bounds (x, z ±20): the same 30 m pair there
  const placed = [[una, [-15, 0, 15]], [far, [15, 0, 15]]].every(([c, p]) => req(c, "move", { to: p })?.ok === true);
  { const { on, off } = placed ? arms(() => verb(far, una)) : { on: "setup: bodies not placed", off: null };
    ok(!on.ok && !off.ok && on.code === "out-of-reach" && off.code === "out-of-reach" && on.reason === off.reason, "RR8 the authority's body {kind: pose} from 30 m is refused out-of-reach, the same whatever her touch gate", { on, off }); }
  { const nia = person("Nia", "ni", [43, 0, 40]);   // 3 m from Una, inside range 5, at the relay and the authority
    ok(req(nia, "move", { to: [-12, 0, 15] })?.ok === true, "(RR9 setup) Nia's authority body stands 3 m from Una's");
    gates(true); const on = { nail: nail(nia, una), hand: hand(nia, una), verb: verb(nia, una) };
    gates(false); const off = { nail: nail(nia, una), hand: hand(nia, una), verb: verb(nia, una) };
    ok(on.nail.got === 1 && !on.nail.err && on.hand.relayed && on.verb.ok, "RR9 within range, with her gates open, the nail, the hand and the body verb all go through", on);
    ok(off.nail.got === 0 && off.nail.err === relayNo("Una", "displace") && !off.hand.relayed && off.hand.notes.length === 1 && !/get closer|away/.test(off.hand.notes[0])
      && off.verb.code === "consent", "RR9 …with them shut, all three get the consent words, so the shut arm of RR6–RR8 was really shut", off); }
  // RR10–RR11: a drag starts in range, follows past it, and ends past the break distance (range × BODY_BREAK), told to both
  { const nia = people.Nia, at = (c, x) => { moveRelay(c, [x, 0, 40]); return c.lastPose?.p?.[0] === x; };   // Una stands at x 40
    const send = (from, tgt, m, now = Date.now()) => { const k = tgt.got.length, kf = from.got.length;
      MESSAGES["bodydrag"]({ c: from, ws: from.ws, now, expel: () => {} }, { type: "bodydrag", target: tgt.id, ...m });
      return { tgt: tgt.got.slice(k).filter((x) => x.type === "bodydrag"), from: from.got.slice(kf).filter((x) => x.type === "bodydrag" || x.type === "error") }; };
    const sample = { pose: { hips: [0, 0, 0, 1] }, p: [40, 0.3, 40], yaw: 0 }, past = 5 * (P.BODY_BREAK ?? 1) + 1, band = 5.5;
    const placed = [gates(true), at(nia, 43)], g0 = Date.now(); const grab = send(nia, una, { grab: { joint: "hips" } }, g0);
    placed.push(at(nia, 40 + band)); const mid = send(nia, una, sample, g0 + 1000), late = send(nia, una, sample, g0 + 2000);   // each sample keeps it under way
    ok(placed.every(Boolean) && grab.tgt.length === 1 && [mid, late].every((x) => x.tgt.length === 1 && x.tgt[0].pose && x.from.length === 0),
      "RR10 a drag grabbed at 3 m still streams at 5.5 m, past range 5 but inside the break distance, for longer than 1.2 s while samples keep coming", { placed, grab, mid, late });
    placed.push(at(nia, 40 + past)); const broke = send(nia, una, sample, g0 + 2100);
    const told = (l, by) => l.length === 1 && l[0].end === true && l[0].reason === "out-of-reach" && l[0].by === by && !l[0].pose;
    placed.push(at(nia, 40 + band)); const after = send(nia, una, sample, g0 + 2200);
    placed.push(at(nia, 43)); const t0 = g0 + 3000, regrab = send(nia, una, { grab: { joint: "hips" } }, t0);
    placed.push(at(nia, 40 + band)); const quiet = send(nia, una, sample, t0 + P.DRAG_SILENCE_MS + 1);   // the owner's silence rule: no drag under way
    send(nia, una, { end: true }, t0 + P.DRAG_SILENCE_MS + 1);
    ok(placed.every(Boolean) && told(broke.tgt, "Nia") && told(broke.from, "Una") && after.tgt.length === 0 && regrab.tgt.length === 1 && quiet.tgt.length === 0,
      "RR11 …past it the drag ends: both are told it was released out of reach; a sample back at 5.5 m is dropped (no drag left), as is one after 1.2 s of quiet", { placed, broke, after, regrab, quiet }); }
  // RR12: the reach verb at a range under BODY_REACH (range 1, bodies 1.2 m apart), both shapes; RR13: no pose to measure from fails closed
  { const ola = person("Ola", "ol", [10, 0, -10]), pim = person("Pim", "pm", [11.2, 0, -10]);
    const one = w.log.requestSync(OWNER, "set", { id: "@world", component: "body-default", value: { range: 1 } });
    const pimGates = (on) => { req(pim, "consent", { move: on, touch: on }); return req(pim, "consent", {})?.table?.touch === on; };
    const both = () => [req(ola, "reach", { who: pim.actorId, point: "shoulder_l" }), req(ola, "reach", { at: [10.95, 1.6, -10] })].map((r) => (r?.ok ? "ok" : `${rf(r)?.code}|${rf(r)?.reason}`));
    const open = pimGates(true) ? both() : "setup", shut = pimGates(false) ? both() : "setup";
    ok(one?.ok && JSON.stringify(open) === JSON.stringify(shut) && open.every((x) => /^out-of-reach\|\S+ is 1\.2 m away/.test(x)), "RR12 at range 1, reach {who, point} and reach {at} on Pim 1.2 m away are refused out-of-reach, the same whatever his touch gate", { one, open, shut });
    w.log.requestSync(OWNER, "set", { id: "@world", component: "body-default", value: { range: 5 } });
    const ghost = person("Gus", "gu", [41, 0, 40]); ghost.lastPose = null;   // 1 m from Una, but no pose at the relay
    const shove = () => { const k = una.got.length, kg = ghost.got.length; MESSAGES["puppet"]({ c: ghost, ws: ghost.ws, now: Date.now(), expel: () => {} }, { type: "puppet", target: "Una", ragdoll: true });
      return { got: una.got.slice(k).filter((x) => x.type === "puppet").length, err: ghost.got.slice(kg).find((x) => x.type === "error")?.error ?? null }; };
    const on = gates(true) ? shove() : "setup", off = gates(false) ? shove() : "setup";
    ok(on.got === 0 && off.got === 0 && /can't tell where/.test(on.err ?? "") && on.err === off.err, "RR13 a knock-over from someone with no pose yet is refused the same whatever her move gate (nothing to measure from)", { on, off }); }
  // RR14: a drag under way is one (dragger session, target session) pair: refreshed only by a pose sample, one per target,
  // gone with either session, and the owner's side of it answers under the same break distance. Range 5, Una at x 40.
  { const nia = people.Nia, at = (c, x, z = 40) => { moveRelay(c, [x, 0, z]); return c.lastPose?.p?.[0] === x; };
    const send = (from, tgt, m, now) => { const k = tgt.got.length, kf = from.got.length;
      MESSAGES["bodydrag"]({ c: from, ws: from.ws, now, expel: () => {} }, { type: "bodydrag", target: tgt.id, ...m });
      return { tgt: tgt.got.slice(k).filter((x) => x.type === "bodydrag"), err: from.got.slice(kf).find((x) => x.type === "error")?.error ?? null }; };
    const sample = { pose: { hips: [0, 0, 0, 1] }, p: [40, 0.3, 40], yaw: 0 }, nailAt = { pinAt: { joint: "hips", at: [40, 1, 40] } };
    const grabbed = (tgt, t) => { const placed = gates(true) && at(nia, 43); return placed && send(nia, tgt, { grab: { joint: "hips" } }, t).tgt.length === 1; };
    const far = (e) => /get closer/.test(e ?? ""), bye = (t) => send(nia, una, { end: true }, t);
    // (a) a message without a pose doesn't keep it under way: 2 s after the grab, past the silence rule, a nail in the band gets the range words
    { const t = Date.now(); const g = grabbed(una, t); at(nia, 45.5); send(nia, una, {}, t + 1000); gates(false); const r = send(nia, una, nailAt, t + 2000); bye(t + 2000);
      ok(g && r.tgt.length === 0 && far(r.err), "RR14 a bodydrag with no pose doesn't refresh a drag: once its samples stop for 1.2 s, a nail in the band gets the range words", { g, r }); }
    // (b) a second grab doesn't end the first
    { const vex = person("Vex", "vx", [43, 0, 43]); const t = Date.now(); const g1 = grabbed(una, t), g2 = send(nia, vex, { grab: { joint: "hips" } }, t).tgt.length === 1;
      at(nia, 45.5); const s = send(nia, una, sample, t + 100); bye(t + 100); send(nia, vex, { end: true }, t + 100);
      ok(g1 && g2 && s.tgt.length === 1 && s.tgt[0].pose, "RR14 grabbing a second body leaves the first drag under way: its sample in the band still streams", { g1, g2, s }); }
    // (c) the target's new session (a takeover, a rejoin) was never grabbed
    { const t = Date.now(); const g = grabbed(una, t); const una2 = { ...una, ws: null, got: [], gen: ++GEN }; una2.ws = { send: (d) => una2.got.push(JSON.parse(d)) };
      w.clients.delete(una); w.clients.add(una2); at(nia, 45.5); gates(false); const r = send(nia, una2, nailAt, t + 100);
      w.clients.delete(una2); w.clients.add(una); bye(t + 100);
      ok(g && r.tgt.length === 0 && far(r.err), "RR14 after the target's session is taken over, a nail in the band gets the range words (the drag was the old session's)", { g, r }); }
    // (d) the dragger's own new session (travel and rejoin issue a new gen, server.ts) holds no drag
    { const t = Date.now(); const g = grabbed(una, t), was = nia.gen; nia.gen = ++GEN; at(nia, 45.5); gates(false); const r = send(nia, una, nailAt, t + 100); nia.gen = was; bye(t + 100);
      ok(g && r.tgt.length === 0 && far(r.err), "RR14 after the dragger's session changes (travel, rejoin), a nail in the band gets the range words", { g, r }); }
    // (e) the owner's reply in the band (its other nails, on accepting) reaches the dragger
    { const t = Date.now(); const g = grabbed(una, t); at(nia, 45.5); const r = send(una, nia, { pins: [{ j: "head", at: [40, 1.6, 40] }] }, t + 100); bye(t + 100);
      ok(g && r.tgt.length === 1 && Array.isArray(r.tgt[0].pins) && !r.err, "RR14 the owner's pins reply from the band reaches the dragger (the drag is consulted from either side)", { g, r }); }
    // (f) the owner's reply is the owner's own session's: the dragger's move gate doesn't decide it (targetActor as client/lib/net.js sends it)
    const niaMove = (on) => { req(nia, "consent", { move: on }); return req(nia, "consent", {})?.table?.move === on; };   // read back, as gates() does
    { const t = Date.now(); const shut = niaMove(false); const g = grabbed(una, t);
      const pins = { targetActor: nia.actorId, pins: [{ j: "head", at: [40, 1.6, 40] }] }, near = send(una, nia, pins, t + 50); at(nia, 45.5); const band = send(una, nia, pins, t + 100);
      bye(t + 100); niaMove(true);
      ok(shut && g && [near, band].every((r) => r.tgt.length === 1 && Array.isArray(r.tgt[0].pins) && !r.err), "RR14 with the dragger's own move gate shut, the owner's pins reply reaches it in range and in the band", { shut, g, near, band }); }
    // (g) …but only pins and end: anything else the owner sends acts on the dragger's body, and its gate decides
    { const t = Date.now(); const shut = niaMove(false); const g = grabbed(una, t); const r = send(una, nia, { unpin: { joint: "hand_l" } }, t + 50);
      bye(t + 50); niaMove(true);
      ok(shut && g && r.tgt.length === 0 && r.err === relayNo("Nia", "displace"), "RR14 with the dragger's move gate shut, the owner's unpin (an act on the dragger's body) is refused with the consent words", { shut, g, r }); }
    at(nia, 43); }
    // RR15–RR17 (#344): the relay's body-range check never trusts a spoofed sub-tick or instant-teleport pose packet
  {
    const baseT = rrT + 20_000;
    const spoofer = person("Spoof", "sp", [46, 0, 40]);   // 6 m from Una (outside range 5)
    // RR15: sub-tick invisible lunge (6 m → 4.5 m → act → 6 m before any stage-frames tick relays the pose)
    const subTickProbe = () => {
      pose(spoofer, { p: [44.5, 0, 40], yaw: 0 }, baseT + 10);   // NO commitFrames: sub-tick spoof
      const kp = una.got.length, ksp = spoofer.got.length;
      MESSAGES["puppet"]({ c: spoofer, ws: spoofer.ws, now: baseT + 10, expel: () => {} }, { type: "puppet", target: "Una", ragdoll: true });
      const pup = { got: una.got.slice(kp).filter((x) => x.type === "puppet").length, err: spoofer.got.slice(ksp).find((x) => x.type === "error")?.error ?? null };
      const dn = nail(spoofer, una);
      const rh = hand(spoofer, una);
      pose(spoofer, { p: [46, 0, 40], yaw: 0 }, baseT + 20);
      commitFrames(spoofer);   // peers only ever see [46, 0, 40]
      return { pup, dn, rh };
    };
    const r15 = arms(subTickProbe);
    ok(r15.on.pup.got === 0 && r15.off.pup.got === 0 && /get closer/.test(r15.on.pup.err ?? "") && r15.on.pup.err === r15.off.pup.err
      && r15.on.dn.got === 0 && r15.off.dn.got === 0 && /get closer/.test(r15.on.dn.err ?? "") && r15.on.dn.err === r15.off.dn.err
      && !r15.on.rh.relayed && !r15.off.rh.relayed && farBoth(r15.on.rh.notes, r15.off.rh.notes),
      "RR15 (#344) sub-tick invisible lunge (6 m → 4.5 m → act → 6 m before tick): puppet, drag nail, and reach all refused out-of-range identically regardless of gates", r15);

    // RR16: instant 30 m teleport spoof (even waiting for a frame tick!) — speed-bounded rangeTrack never snaps 26 m in 1 packet
    const jumpProbe = (tag, key) => {
      const jumper = person(tag, key, [70, 0, 40]);   // fresh 30 m attacker per arm so both arms start from identical tokens
      pose(jumper, { p: [44, 0, 40], yaw: 0 }, baseT + 100);
      commitFrames(jumper);
      const kp = una.got.length, kj = jumper.got.length;
      MESSAGES["puppet"]({ c: jumper, ws: jumper.ws, now: baseT + 100, expel: () => {} }, { type: "puppet", target: "Una", ragdoll: true });
      const pup = { got: una.got.slice(kp).filter((x) => x.type === "puppet").length, err: jumper.got.slice(kj).find((x) => x.type === "error")?.error ?? null };
      const dn = nail(jumper, una);
      const rh = hand(jumper, una);
      pose(jumper, { p: [70, 0, 40], yaw: 0 }, baseT + 110);
      commitFrames(jumper);
      return { pup, dn, rh };
    };
    const r16 = { on: gates(true) ? jumpProbe("JumpOn", "j1") : null, off: gates(false) ? jumpProbe("JumpOff", "j2") : null };
    const r16Refused = (e: string | null) => /get closer|can't tell where/.test(e ?? "");
    ok(r16.on.pup.got === 0 && r16.off.pup.got === 0 && r16Refused(r16.on.pup.err) && r16.on.pup.err === r16.off.pup.err
      && r16.on.dn.got === 0 && r16.off.dn.got === 0 && r16Refused(r16.on.dn.err) && r16.on.dn.err === r16.off.dn.err
      && !r16.on.rh.relayed && !r16.off.rh.relayed && farBoth(r16.on.rh.notes, r16.off.rh.notes),
      "RR16 (#344) instant 30 m pose spoof across a tick: speed-bounded rangeTrack refuses puppet, drag nail, and reach identically regardless of gates", r16);

    // RR17: honest controls — (a) smooth walking + frame tick lands in range; (b) authority-approved teleport + pose + frame tick lands in range
    gates(true);
    let wt = baseT + 5000;
    pose(spoofer, { p: [44, 0, 40], yaw: 0 }, wt);
    commitFrames(spoofer);
    const kp1 = una.got.length;
    MESSAGES["puppet"]({ c: spoofer, ws: spoofer.ws, now: wt, expel: () => {} }, { type: "puppet", target: "Una", ragdoll: true });
    const walkedOk = una.got.slice(kp1).filter((x) => x.type === "puppet").length === 1;
    const tpTgt = person("TpTgt", "2", [0, 0, 0]), tpAsk = person("TpAsk", "3", [18, 0, 0]);
    req(tpTgt, "consent", { move: true, touch: true });
    const tpMove = req(tpAsk, "move", { to: [2, 0, 0], teleport: true });
    const tpNow = Date.now() + 50;
    pose(tpAsk, { p: [2, 0, 0], yaw: 0 }, tpNow);
    commitFrames(tpAsk);
    const kp2 = tpTgt.got.length;
    MESSAGES["puppet"]({ c: tpAsk, ws: tpAsk.ws, now: tpNow, expel: () => {} }, { type: "puppet", target: "TpTgt", ragdoll: true });
    const tpOk = tpMove?.ok === true && tpTgt.got.slice(kp2).filter((x) => x.type === "puppet").length === 1;
    ok(walkedOk && tpOk, "RR17 (#344 controls) honest step + tick and authority-approved teleport + pose + tick both succeed within range", { walkedOk, tpOk, tpMove });

    // RR18 (#344): unprivileged clip:"fly" does NOT grant flight speed/cap; authorized fly permission DOES
    {
      const { directoryFor } = await import("../../server/directory.ts");
      const noFly = person("NoFly", "4", [70, 0, 40]);
      const tFly = Date.now();
      pose(noFly, { p: [44, 0, 40], yaw: 0, clip: "fly" }, tFly + 100);
      commitFrames(noFly);
      const nfDist = Math.abs((noFly.rangeTrack?.relayed?.[0] ?? 70) - 70);
      const yesFly = person("YesFly", "5", [70, 0, 40]);
      yesFly.actorId = directoryFor(process.env.WORLDS_DIR).resolve({ sub: "local:yesfly", name: "YesFly" });
      const grantFly = w.log.requestSync(OWNER, "set", { id: "@world", component: `roles:${yesFly.actorId}`, value: { role: "basic", can: { fly: true } } });
      pose(yesFly, { p: [64, 0, 40], yaw: 0, clip: "fly" }, tFly + 400);
      commitFrames(yesFly);
      const yfDist = Math.abs((yesFly.rangeTrack?.relayed?.[0] ?? 70) - 70);
      ok(grantFly?.ok && nfDist <= 4.7 && yfDist >= 5.9, "RR18 (#344) unprivileged clip:'fly' stays at ground cap/speed while fly-permitted client moves at flight speed", { grantFly, nfDist, yfDist });
    }

    // RR19 (#344): personal-space (`near`) probes from 30 m away (self-space spoof, bare world point, target-space) are stripped before reachAdmits
    {
      const prb = person("NearPrb", "6", [70, 0, 70]);   // empty air, >30 m from Una and Fen
      req(una, "consent", { touch: false, space: 0.50 });
      const kPrb = prb.got.length;
      const tP = Date.now() + 50;
      const pSelf = pose(prb, { p: [40.1, 0, 40], yaw: 0, reach: { rightHand: { t: { p: [0.3, 1.0, 0], space: "self" } } } }, tP);
      const pWorld = pose(prb, { p: [40.1, 0, 40], yaw: 0, reach: { rightHand: { t: { p: [40.3, 1.0, 40] }, n: 2 } } }, tP + 10);
      const pTarget = pose(prb, { p: [40.1, 0, 40], yaw: 0, reach: { rightHand: { t: { p: [0.3, 1.0, 0], space: "Una" }, n: 3 } } }, tP + 20);
      const prbNotes = refusals(prb, kPrb);
      ok(!!pSelf?.reach && !pWorld?.reach && !pTarget?.reach && prbNotes.length === 2 && prbNotes.every((m) => m.code === "out-of-range"),
        "RR19 (#344) 30 m personal-space (near) probes: self-space resolves at real position (misses Una), while world-point and target-space are stripped before reachAdmits",
        { pSelf: pSelf?.reach, pWorld: pWorld?.reach, pTarget: pTarget?.reach, prbNotes });
    }

    // RR20 (#344): distant physics-volume boost, stale/wide teleport permits, and ±1e308 overflow never break rangeTrack
    {
      const cr = w.log.requestSync(OWNER, "create", {
        components: {
          transform: { pos: [0, 0, 0], q: [0, 0, 0, 1], scale: [1, 1, 1] },
          zone: { shape: "box", size: [4, 4, 4] },
          "physics-volume": { kind: "speed", factor: 10, modes: ["walk"] },
        },
      });
      const volAtt = person("VolAtt", "7", [30, 0, 0]);
      const tV = Date.now();
      pose(volAtt, { p: [0, 0, 0], yaw: 0 }, tV + 50);
      commitFrames(volAtt);
      const volJump = Math.abs((volAtt.rangeTrack?.relayed?.[0] ?? 30) - 30);
      w.clients.delete(volAtt);
      const crId = cr?.refs?.[0]?.id;
      if (crId) w.log.requestSync(OWNER, "delete", { id: crId });

      // Wide snap outside TRACK.spawnR (2 m) and expired permit (> 10 s) both fail to snap
      const permAtt = person("PermAtt", "c", [70, 0, 40]);
      req(permAtt, "move", { to: [50, 0, 40], teleport: true });
      const tPerm = Date.now();
      pose(permAtt, { p: [44, 0, 40], yaw: 0, scale: 2 }, tPerm + 50); // 6 m from authAt [50,0,40] > spawnR 2 m
      commitFrames(permAtt);
      const wideSnapped = (permAtt.rangeTrack?.relayed?.[0] ?? 70) < 60;
      pose(permAtt, { p: [50, 0, 40], yaw: 0 }, tPerm + 15_000); // 15 s later: permit expired!
      commitFrames(permAtt);
      const expiredSnapped = (permAtt.rangeTrack?.relayed?.[0] ?? 70) < 60;

      // Extreme ±1e308 coordinates never produce NaN in rangeTrack.at
      const ovf = person("OvfAtt", "d", [-1e308, 0, 0]);
      pose(ovf, { p: [1e308, 0, 0], yaw: 0 }, Date.now() + 50);
      commitFrames(ovf);
      const finiteAt = ovf.rangeTrack?.at?.every(Number.isFinite) === true;

      ok(cr?.ok && volJump <= 4.5 && !wideSnapped && !expiredSnapped && finiteAt,
        "RR20 (#344) distant speed volume cannot grant 40 m lunge, wide/expired teleport permits do not snap, and ±1e308 never produces NaN",
        { cr, volJump, wideSnapped, expiredSnapped, finiteAt, ovfAt: ovf.rangeTrack?.at });
    }

    // RR21 (#344 honest controls): downward freefall, actively dragged victim, and driven hull rider advance without false clamping
    {
      const faller = person("Faller", "e", [40, 30, 40]);
      const tFall = Date.now();
      pose(faller, { p: [40, 22, 40], yaw: 0 }, tFall + 200); // 8 m straight down in 200 ms (freefall)
      commitFrames(faller);
      const fallY = faller.rangeTrack?.relayed?.[1];

      const dragger = person("DrgHon", "h", [40, 0, 40]);
      const victim = person("VicHon", "i", [41, 0, 40]);
      req(victim, "consent", { move: true, touch: true });
      const tDrag = Date.now();
      MESSAGES["bodydrag"]({ c: dragger, ws: dragger.ws, now: tDrag, expel: () => {} }, { type: "bodydrag", target: "VicHon", grab: { joint: "hips" } });
      pose(victim, { p: [47, 0, 40], yaw: 0 }, tDrag + 100); // pulled 6 m within breakR (7.5 m)
      commitFrames(victim);
      const dragX = victim.rangeTrack?.relayed?.[0];
      MESSAGES["bodydrag"]({ c: dragger, ws: dragger.ws, now: tDrag + 150, expel: () => {} }, { type: "bodydrag", target: "VicHon", end: true });

      const boat = w.log.requestSync(OWNER, "create", {
        components: {
          transform: { pos: [0, 0, 0], q: [0, 0, 0, 1], scale: [1, 1, 1] },
          mesh: { shape: "box", size: [2, 1, 4] },
          drive: { maxSpeed: 30, turnRate: 1, climbRate: 0 },
        },
      });
      const boatId = boat?.refs?.[0]?.id;
      const seat = boatId ? w.log.requestSync(OWNER, "create", {
        components: {
          parent: { to: boatId },
          transform: { pos: [0, 0, 0], q: [0, 0, 0, 1], scale: [1, 1, 1] },
          socket: { name: "helm", accepts: ["body"] },
          station: { action: "drive", input: { move: "drive" } },
        },
      }) : null;
      const seatId = seat?.refs?.[0]?.id;
      const driver = person("Driver", "j", [0, 0, 0]);
      const tDrive = Date.now();
      if (boatId && seatId) {
        (w.log.live.presence.occupants ??= {})[driver.actorId] = { to: seatId, since: 1, t: tDrive };
        (w.log.live.presence.drives ??= {})[boatId] = { by: driver.actorId, pose: { pos: [12, 0, 0], q: [0, 0, 0, 1] } };
      }
      pose(driver, { p: [12, 0, 0], yaw: 0 }, tDrive + 400); // 30 m/s hull drive -> 12 m in 400 ms
      commitFrames(driver);
      const driveX = driver.rangeTrack?.relayed?.[0];
      if (boatId) delete w.log.live.presence.drives?.[boatId];
      delete w.log.live.presence.occupants?.[driver.actorId];
      if (seatId) w.log.requestSync(OWNER, "delete", { id: seatId });
      if (boatId) w.log.requestSync(OWNER, "delete", { id: boatId });

      ok(fallY === 22 && dragX === 47 && boat?.ok && seat?.ok && driveX === 12,
        "RR21 (#344 honest controls) freefall, active drag follow, and driven hull rider advance cleanly without false clamping",
        { fallY, dragX, driveX, boat, seat });
    }

    // RR22 (Caller's shown-vs-ranged probe, #344): two poses per frame — first beside target spending budget,
    // second 60 m away so peers see 60 m on 150/150 frames while track stays near; puppet, drag, and reach MUST fail closed.
    {
      const phantom = person("Phantom", "k", [40.8, 0, 40]); // starts 0.8 m from Una [40,0,40]
      let t22 = Date.now() + 10_000;
      let farFrames = 0;
      for (let f = 0; f < 150; f++) {
        t22 += 67;
        // Spend the frame's movement budget beside Una, then immediately send a far pose 60 m away before commitFrames
        pose(phantom, { p: [40.8 + (f % 2 ? 0.45 : -0.45), 0, 40], yaw: 0 }, t22);
        pose(phantom, { p: [100, 0, 40], yaw: 0 }, t22);
        commitFrames(phantom);
        if (phantom.rangeTrack?.shown?.[0] === 100) farFrames++;
      }
      const probe22 = () => {
        const kp = una.got.length, kj = phantom.got.length;
        MESSAGES["puppet"]({ c: phantom, ws: phantom.ws, now: t22, expel: () => {} }, { type: "puppet", target: "Una", ragdoll: true });
        const pup = { got: una.got.slice(kp).filter((x) => x.type === "puppet").length, err: phantom.got.slice(kj).find((x) => x.type === "error")?.error ?? null };
        const dn = nail(phantom, una);
        const rh = hand(phantom, una);
        return { pup, dn, rh };
      };
      const r22 = arms(probe22);
      ok(farFrames === 150
        && r22.on.pup.got === 0 && r22.off.pup.got === 0 && /60\.0 m away/.test(r22.on.pup.err ?? "") && r22.on.pup.err === r22.off.pup.err
        && r22.on.dn.got === 0 && r22.off.dn.got === 0 && /60\.0 m away/.test(r22.on.dn.err ?? "") && r22.on.dn.err === r22.off.dn.err
        && !r22.on.rh.relayed && !r22.off.rh.relayed && farBoth(r22.on.rh.notes, r22.off.rh.notes),
        "RR22 (#344 Caller's probe) 2-pose-per-frame near-track / far-shown spoof (150/150 frames shown 60 m away) gets true 60.0 m refusal on puppet, drag, and reach",
        { farFrames, r22 });
    }

    // RR23 (#344 honest link controls): honest runner surviving a 1.5 s stall + burst (measured gap ~1.77 m)
    // and an honest runner on a slow 1 Hz link BOTH succeed with no tolerance constant because both tracked and shown are inside range.
    {
      req(tpTgt, "consent", { move: true, touch: true });
      const staller = person("StallRun", "p", [-12, 0, 0]); // 12 m from TpTgt [0,0,0], inside world bounds
      let tS = Date.now() + 30_000;
      let sx = -12;
      // Run smoothly 4 m (1 s at 4 m/s), then stall 1.5 s while running 6 m, then deliver 22 buffered poses in 1 ms each to x=-2 (2 m from TpTgt)
      for (let i = 0; i < 15; i++) { tS += 67; sx += 4 * 0.067; pose(staller, { p: [sx, 0, 0], yaw: 0 }, tS); commitFrames(staller); }
      const nBurst = 22;
      for (let i = 0; i < nBurst; i++) {
        tS += i === 0 ? 1500 : 1;
        sx += 6 / nBurst;
        pose(staller, { p: [sx, 0, 0], yaw: 0 }, tS);
        commitFrames(staller);
      }
      const stallGap = Math.hypot((staller.rangeTrack?.relayed?.[0] ?? 0) - (staller.rangeTrack?.shown?.[0] ?? 0), 0);
      const ks = tpTgt.got.length;
      MESSAGES["puppet"]({ c: staller, ws: staller.ws, now: tS, expel: () => {} }, { type: "puppet", target: "TpTgt", ragdoll: true });
      const stallOk = tpTgt.got.slice(ks).filter((x) => x.type === "puppet").length === 1;

      const slow = person("SlowLink", "q", [-12, 0, 0]); // 12 m from TpTgt [0,0,0], inside world bounds
      let tL = Date.now() + 60_000;
      let lx = -12;
      // 1 Hz slow link (1000 ms cadence at 4 m/s -> 4 m per packet) arriving at x=-4 (4 m from TpTgt)
      for (let i = 0; i < 2; i++) {
        tL += 1000; lx += 4;
        pose(slow, { p: [lx, 0, 0], yaw: 0 }, tL);
        commitFrames(slow);
      }
      const slowGap = Math.hypot((slow.rangeTrack?.relayed?.[0] ?? 0) - (slow.rangeTrack?.shown?.[0] ?? 0), 0);
      const kl = tpTgt.got.length;
      MESSAGES["puppet"]({ c: slow, ws: slow.ws, now: tL, expel: () => {} }, { type: "puppet", target: "TpTgt", ragdoll: true });
      const slowOk = tpTgt.got.slice(kl).filter((x) => x.type === "puppet").length === 1;

      ok(stallOk && stallGap > 0.5 && slowOk,
        "RR23 (#344 honest link controls) 1.5 s runner stall+burst and 1 Hz slow link both succeed when both tracked and shown are in range",
        { stallOk, stallGap, slowOk, slowGap });
    }

    // RR24 (#344 Caller's small-range 0.8 m world + drawn-hand agreement):
    // In a 0.8 m world, a spoofer with tracked at 0.5 m and shown at 2.4 m (gap 1.9 m) is refused with "2.4 m away",
    // an honest body with both at 0.5 m succeeds, and a self-space reach placed from shown still hits and strips against Una.
    {
      w.log.requestSync(OWNER, "set", { id: "@world", component: "body-default", value: { range: 0.8 } });
      req(una, "consent", { move: true, touch: true });
      const nearSpoof = person("SmallSpf", "r", [40.5, 0, 40]); // 0.5 m from Una [40,0,40]
      let t24 = Date.now() + 90_000;
      // Spend budget beside Una, then show 2.4 m away (gap 1.9 m)
      for (let f = 0; f < 5; f++) {
        t24 += 67;
        pose(nearSpoof, { p: [40.5 + (f % 2 ? 0.3 : -0.3), 0, 40], yaw: 0 }, t24);
        pose(nearSpoof, { p: [42.4, 0, 40], yaw: 0 }, t24);
        commitFrames(nearSpoof);
      }
      const kp = una.got.length, kj = nearSpoof.got.length;
      MESSAGES["puppet"]({ c: nearSpoof, ws: nearSpoof.ws, now: t24, expel: () => {} }, { type: "puppet", target: "Una", ragdoll: true });
      const spfPup = { got: una.got.slice(kp).filter((x) => x.type === "puppet").length, err: nearSpoof.got.slice(kj).find((x) => x.type === "error")?.error ?? null };
      const spfDrag = nail(nearSpoof, una);
      const spfReach = hand(nearSpoof, una);

      // Honest body at 0.5 m from Una (both tracked and shown inside 0.8 m) succeeds
      const nearHon = person("SmallHon", "w", [40.5, 0, 40]);
      const kh = una.got.length;
      MESSAGES["puppet"]({ c: nearHon, ws: nearHon.ws, now: t24 + 100, expel: () => {} }, { type: "puppet", target: "Una", ragdoll: true });
      const honOk = una.got.slice(kh).filter((x) => x.type === "puppet").length === 1;

      // Self-space reach places the hand from `shown`, not `tracked`:
      // even when tracked is 6.5 m left of Una (33.5) and shown is 0.5 m left of Una (39.5), a self-space reach
      // aimed +0.5 m right lands on Una's drawn body (40.0) and MUST be stripped (not missed because tracked is at 33.5).
      w.log.requestSync(OWNER, "set", { id: "@world", component: "body-default", value: {} }); // no range limit: purely consent check on drawn hand
      req(una, "consent", { move: false, touch: false });
      const handSpf = person("HandSpf", "x", [37.5, 0, 40]); // tracked starts at 37.5 (2.5 m from Una)
      const tH24 = t24 + 200;
      pose(handSpf, { p: [33.5, 0, 40], yaw: 0 }, tH24); // drain 4 m cap
      pose(handSpf, { p: [39.5, 0, 40], yaw: 0 }, tH24 + 1); // shown jumps to 39.5 while tracked stays at 33.5
      commitFrames(handSpf);
      const selfReach = pose(handSpf, { p: [39.5, 0, 40], yaw: 0, reach: { rightHand: { t: { space: "self", p: [0.5, 1.0, 0] } } } }, tH24 + 10);
      w.clients.delete(nearSpoof); w.clients.delete(nearHon); w.clients.delete(handSpf);

      ok(spfPup.got === 0 && /2\.4 m away/.test(spfPup.err ?? "") && /0\.8 m/.test(spfPup.err ?? "")
        && spfDrag.got === 0 && /2\.4 m away/.test(spfDrag.err ?? "")
        && !spfReach.relayed && /get closer$/.test(String(spfReach.notes))
        && honOk
        && !selfReach?.reach?.rightHand,
        "RR24 (#344 small-range 0.8 m + drawn-hand agreement) 2.4 m shown spoof fails with '2.4 m away' in 0.8 m world, honest 0.5 m passes, and self-space reach from shown hits and strips against Una",
        { spfPup, spfDrag, spfReach, honOk, selfReach: selfReach?.reach, tracked: handSpf.rangeTrack?.relayed, shown: handSpf.rangeTrack?.shown });
    }
  }
  w.log.requestSync(OWNER, "set", { id: "@world", component: "body-default", value: {} }); }

// ---- RC (#183): target-side clear of incoming reaches without altering standing consent ----
{
  // Vic allows both Sly and Tom; Sly aims both hands at Vic, Tom aims rightHand at Vic
  ok(req(vic, "consent", { touch: false })?.ok && req(vic, "consent", { allow: sly.actorId })?.ok && req(vic, "consent", { allow: tom.actorId })?.ok, "(RC setup) Vic allows Sly and Tom");
  const both = pose(sly, { p: [0.6, 0, 0], yaw: 0, reach: { rightHand: { t: { who: "Vic", point: "shoulder_l" } }, leftHand: { t: { who: "Vic", point: "hand_r" } } } });
  const tomOut = reachTo(tom, { who: "Vic", point: "head_top" });
  ok(both?.reach?.rightHand && both?.reach?.leftHand && tomOut?.reach?.rightHand, "(RC setup) Sly (both hands) and Tom (rightHand) reach Vic", { both: both?.reach, tom: tomOut?.reach });
  const seq0 = w.log.seq, ks = sly.got.length, kt = tom.got.length;
  // RC1: one-limb clear (case-insensitive name match) removes only rightHand, preserves leftHand and standing consent, sends private reach-revoked, logs nothing
  const c1 = req(vic, "consent", { clear: "sly", limb: "rightHand" });
  const revSly = sly.got.slice(ks).filter((m) => m.type === "body-inbox").flatMap((m) => m.messages).filter((m) => m.type === "reach-revoked");
  ok(c1?.ok && c1.state === "released" && c1.cleared?.length === 1 && c1.cleared[0].limb === "rightHand" && c1.cleared[0].from === sly.actorId
    && !sly.lastPose?.reach?.rightHand && !!sly.lastPose?.reach?.leftHand && c1.table?.allow?.includes(sly.actorId)
    && revSly.length === 1 && revSly[0].by === vic.actorId && revSly[0].limb === "rightHand" && w.log.seq === seq0,
    "RC1 target-side one-limb clear strips rightHand, keeps leftHand and standing allow, notifies reacher privately, logs nothing", { c1, last: sly.lastPose?.reach, revSly, seqDiff: w.log.seq - seq0 });
  // RC2: stale frames from Sly on the same leg stay stripped silently until Sly sends a frame without rightHand (even after quiet regateReaches or target reload)
  w.regateReaches();
  const ks2 = sly.got.length;
  const stale = pose(sly, { p: [0.6, 0, 0], yaw: 0, reach: { rightHand: { t: { who: "Vic", point: "shoulder_l" } }, leftHand: { t: { who: "Vic", point: "hand_r" } } } });
  ok(!stale?.reach?.rightHand && !!stale?.reach?.leftHand && refusals(sly, ks2).length === 0,
    "RC2 stale frames carrying the cleared limb stay stripped silently with no reattachment or consent refusal noise", { stale: stale?.reach });
  // RC2b (review F1): target leaves and rejoins (reload) while reacher keeps streaming the cleared limb -> barrier holds and stays stripped
  w.clients.delete(vic);
  pose(sly, { p: [0.6, 0, 0], yaw: 0, reach: { rightHand: { t: { who: "Vic", point: "shoulder_l" } }, leftHand: { t: { who: "Vic", point: "hand_r" } } } });
  w.clients.add(vic);
  const afterReload = pose(sly, { p: [0.6, 0, 0], yaw: 0, reach: { rightHand: { t: { who: "Vic", point: "shoulder_l" } }, leftHand: { t: { who: "Vic", point: "hand_r" } } } });
  ok(!afterReload?.reach?.rightHand && !!afterReload?.reach?.leftHand,
    "RC2b target leaves and rejoins while reacher keeps streaming the cleared limb -> still stripped", afterReload?.reach);
  // Once Sly drops rightHand from the raw bag, the barrier lifts and a subsequent deliberate reach works under standing consent
  pose(sly, { p: [0.6, 0, 0], yaw: 0, reach: { leftHand: { t: { who: "Vic", point: "hand_r" } } } });
  const fresh = pose(sly, { p: [0.6, 0, 0], yaw: 0, reach: { rightHand: { t: { who: "Vic", point: "shoulder_l" } }, leftHand: { t: { who: "Vic", point: "hand_r" } } } });
  ok(!!fresh?.reach?.rightHand, "RC2 …once Sly drops the cleared limb, the barrier lifts and a fresh reach relays under standing consent", fresh?.reach);
  // RC3: clear all incoming reaches across multiple actors + idempotence
  const cAll = req(vic, "consent", { clear: true });
  const revTom = tom.got.slice(kt).filter((m) => m.type === "body-inbox").flatMap((m) => m.messages).filter((m) => m.type === "reach-revoked");
  ok(cAll?.ok && cAll.state === "released" && cAll.cleared?.length === 3 && !sly.lastPose?.reach && !tom.lastPose?.reach && revTom.length === 1,
    "RC3 consent {clear: true} clears all incoming limbs across multiple actors immediately", { cAll, sly: sly.lastPose?.reach, tom: tom.lastPose?.reach, revTom });
  const ks3 = sly.got.length;
  const cIdem = req(vic, "consent", { clear: true });
  ok(cIdem?.ok && cIdem.state === "released" && cIdem.cleared?.length === 0 && sly.got.length === ks3,
    "RC3 …and repeating clear is idempotent with empty receipt and no duplicate notices", { cIdem, extra: sly.got.length - ks3 });
  // RC4: reconnect on a new leg generation lifts any stale barrier from the old leg
  sly.gen = ++GEN;
  const reconnected = reachTo(sly, { who: "Vic", point: "shoulder_l" });
  ok(!!reconnected?.reach?.rightHand, "RC4 reconnecting on a new leg generation allows a fresh consented reach", reconnected?.reach);
  req(vic, "consent", { clear: true });
  pose(sly, { p: [0.6, 0, 0], yaw: 0 }); pose(tom, { p: [-0.6, 0, 0], yaw: 0 });
  // shape refusals
  const badLimb = req(vic, "consent", { limb: "rightHand" });
  const badClear = req(vic, "consent", { clear: 123 });
  ok(badLimb?.ok === false && badLimb.refused?.code === "shape" && badClear?.ok === false && badClear.refused?.code === "shape",
    "RC shape refusals: limb without clear and non-boolean/string clear are refused", { badLimb, badClear });

  // ---- PS-NEAR (#14 Slice 2): wearer-owned personal-space bubble for coordinate reaches ----
  // Vic at [0,0,0], Sly at [1.0,0,0] (outside Vic's 0.65 m default bubble so Sly's self body doesn't overlap).
  req(vic, "consent", { unlist: sly.actorId });
  req(vic, "consent", { touch: false });
  pose(vic, { p: [0, 0, 0], yaw: 0 });
  pose(sly, { p: [1.0, 0, 0], yaw: 0 });
  req(vic, "move", { to: [0, 0, 0] });
  req(sly, "move", { to: [1.0, 0, 0] });
  // 1) Default space=0.35 m: 0.50 m from Vic is refused as `near` ("that's too close to <who>") on both relay & authority; 0.80 m passes!
  const kNear1 = sly.got.length; sly.reachPoints = [];   // the rows above spent her answers about bare points
  const nearRelayRef = reachTo(sly, { p: [0.50, 1.0, 0] });
  const nearRelayMsgs = refusals(sly, kNear1);
  const nearAuthRef = req(sly, "reach", { at: [0.50, 1.0, 0] });
  const openRelayOk = reachTo(sly, { p: [0.80, 1.0, 0] });
  const openAuthOk = req(sly, "reach", { at: [0.80, 1.0, 0] });
  ok(nearRelayRef && !nearRelayRef.reach && nearRelayMsgs.some((m) => m.class === "near" && m.why === `that's too close to ${vic.actorId}`)
    && nearAuthRef?.ok === false && nearAuthRef.refused?.class === "near" && nearAuthRef.refused?.reason === `that's too close to ${vic.actorId}`
    && !!openRelayOk?.reach?.rightHand && openAuthOk?.ok === true && openAuthOk.touching === null,
    "PS-NEAR1 default 0.35 m bubble refuses 0.50 m on relay & authority with uniform 'that's too close' wording while 0.80 m passes",
    { nearRelay: nearRelayRef?.reach, nearRelayMsgs, nearAuthRef, openRelayOk: openRelayOk?.reach, openAuthOk });
  // 2) space=0 turns bubble off (0.50 m passes as touching:null), while direct body hit (0.15 m) stays refused!
  const setZero = req(vic, "consent", { space: 0 });
  const zeroRelayOk = reachTo(sly, { p: [0.50, 1.0, 0] });
  const zeroAuthOk = req(sly, "reach", { at: [0.50, 1.0, 0] });
  const zeroBodyRef = req(sly, "reach", { at: [0.15, 1.0, 0] });
  ok(setZero?.ok && setZero.table?.space === 0 && !!zeroRelayOk?.reach?.rightHand && zeroAuthOk?.ok === true && zeroAuthOk.touching === null
    && zeroBodyRef?.ok === false && zeroBodyRef.refused?.class === "intimate",
    "PS-NEAR2 space: 0 turns off personal space (0.50 m passes) while keeping direct body hits gated",
    { setZero: setZero?.table, zeroAuthOk, zeroBodyRef });
  // 3) allow list (or touch:true) lets 0.50 m pass WITHOUT fabricating a touch (touching:null, zero inbox touch, consent{clear} ignores it),
  //    AND sliding a hand from direct touch on Vic into Vic's allowed near bubble clears the held touch record via reachLetGo (D2),
  //    while a denied near against another body does NOT clear an unrelated held touch record (D4).
  req(vic, "consent", { space: 0.35 });
  req(vic, "consent", { allow: sly.actorId });
  const directTouchAuth = req(sly, "reach", { who: vic.actorId, point: "shoulder_l" });
  reachTo(sly, { who: "Vic", point: "shoulder_l" }); // marks P.reaches[sly].seen = true
  const heldBeforeSlide = w.log.live.presence.reaches?.[sly.actorId]?.to === vic.actorId;
  const allowRelay = reachTo(sly, { p: [0.50, 1.0, 0] }); // slide from Vic's body into Vic's allowed bubble -> must clear held touch!
  const heldAfterSlide = w.log.live.presence.reaches?.[sly.actorId];
  req(vic, "inbox"); // drain direct touch notice before checking allowed near leaves zero inbox event
  const allowAuth = req(sly, "reach", { at: [0.50, 1.0, 0] });
  const vicInboxAfterAllow = req(vic, "inbox");
  const clearNear = req(vic, "consent", { clear: true });
  // D4: denied near (from Vic with touch:false after unlist) does not delete an existing held touch record for Vic while another limb wasn't touching
  req(sly, "reach", { who: vic.actorId, point: "shoulder_l" });
  const beforeDeniedNear = w.log.live.presence.reaches?.[sly.actorId]?.to === vic.actorId;
  w.log.live.presence.consent[vic.actorId].allow = {}; // directly clear allow without revokeAfter so held record remains for D4 probe
  const deniedNearDirect = w.log.reachAdmits(sly.actorId, vic.actorId, "near", { limb: "leftHand", quiet: true });
  const stillHeldAfterDeniedNear = w.log.live.presence.reaches?.[sly.actorId]?.to === vic.actorId;
  delete w.log.live.presence.reaches?.[sly.actorId];
  req(vic, "consent", { allow: sly.actorId });
  ok(directTouchAuth?.ok && heldBeforeSlide && !!allowRelay?.reach?.rightHand && !heldAfterSlide
    && allowAuth?.ok === true && allowAuth.touching === null && (vicInboxAfterAllow?.messages?.length ?? 0) === 0
    && clearNear?.ok && clearNear.cleared?.length === 0
    && beforeDeniedNear && !deniedNearDirect.ok && stillHeldAfterDeniedNear,
    "PS-NEAR3 allowed near passes without fabricating a touch, sliding out of touch into allowed near clears reachLetGo (D2), and denied near keeps held touch (D4)",
    { heldBeforeSlide, heldAfterSlide, allowAuth, vicInboxAfterAllow, clearNear, beforeDeniedNear, deniedNearDirect, stillHeldAfterDeniedNear });
  // 4) block list beats touch:true with the exact same uniform "that's too close" wording
  req(vic, "consent", { touch: true });
  req(vic, "consent", { block: sly.actorId });
  const blkNear = req(sly, "reach", { at: [0.50, 1.0, 0] });
  ok(blkNear?.ok === false && blkNear.refused?.class === "near" && blkNear.refused?.reason === `that's too close to ${vic.actorId}`,
    "PS-NEAR4 block list beats touch:true with uniform 'that's too close' refusal", blkNear);
  // 5) Mid-reach target scale change (0.5 -> 2.0): constant world-metre margin at 0.5x (0.15+0.35=0.50 m -> 0.55/0.70 m pass on BOTH relay & authority!),
  //    then when Vic scales to 2.0x (0.60+0.35=0.95 m!), regateReaches() immediately strips Sly's standing reach at 0.70 m and authority refuses 0.70 m (C3)!
  req(vic, "consent", { unlist: sly.actorId });
  req(vic, "consent", { touch: false, space: 0.35 });
  pose(vic, { p: [0, 0, 0], yaw: 0, scale: 0.5 });
  const halfInside = reachTo(sly, { p: [0.45, 0.5, 0] }); // 0.15 + 0.35 = 0.50 m -> stripped!
  const halfOutside = reachTo(sly, { p: [0.70, 0.5, 0] }); // > 0.50 m -> relays!
  const halfAuthIn = req(sly, "reach", { at: [0.45, 0.5, 0] }); // local 0.90 (0.60 > 0.35 unscaled, <= 0.70 scaled) -> authority refuses (C3)!
  pose(vic, { p: [0, 0, 0], yaw: 0, scale: 2.0 }); // regateReaches() runs immediately: 0.60 + 0.35 = 0.95 m -> strips Sly's standing 0.70 m reach!
  const afterGrow = !sly.lastPose?.reach?.rightHand;
  const growAuthOut = req(sly, "reach", { at: [1.10, 0.5, 0] }); // local 0.55 (0.25 <= 0.35 unscaled, > 0.175 scaled) -> authority allows (C3)!
  // 6) Privacy: look shows Vic's own shield.space (0.35) and NEVER exposes Vic's space to Sly
  const vicLook = req(vic, "look"), slyLook = req(sly, "look");
  const vicSelf = (vicLook?.bodies ?? []).find((b) => b.id === vic.actorId);
  const vicBodyInSly = (slyLook?.bodies ?? []).find((b) => b.id === vic.actorId);
  ok(halfInside && !halfInside.reach && !!halfOutside?.reach?.rightHand && afterGrow
    && halfAuthIn?.ok === false && halfAuthIn.refused?.class === "near"
    && growAuthOut?.ok === true && growAuthOut.touching === null
    && vicSelf?.shield?.space === 0.35 && !("space" in (vicBodyInSly ?? {})) && !("shield" in (vicBodyInSly ?? {})),
    "PS-NEAR5 world-metre scaling on relay & authority (C3), mid-reach pose.scale regateReaches strip, and look privacy (own shield.space only)",
    { halfInside: halfInside?.reach, halfOutside: halfOutside?.reach, afterGrow, halfAuthIn, growAuthOut, vicShield: vicSelf?.shield, vicBodyInSly });
  // 7) Range skip for `near` (E3, E4): in a ranged world (range=0.8 m), reaching a point 1.2 m from Sly beside an allowing friend at 1.6 m
  //    (0.4 m from friend's root = inside friend's 0.5 m bubble, outside 0.8 m body range) succeeds on BOTH authority & relay!
  pose(vic, { p: [1.6, 0, 0], yaw: 0 });
  pose(sly, { p: [0, 0, 0], yaw: 0 });
  commitFrames(vic, sly);
  req(vic, "move", { to: [1.6, 0, 0] });
  req(sly, "move", { to: [0, 0, 0] });
  req(vic, "consent", { touch: true, space: 0.50 });
  w.log.requestSync(OWNER, "set", { id: "@world", component: "body-default", value: { range: 0.8 } });
  const rangeAuthNear = req(sly, "reach", { at: [1.0, 1.0, 0] }); // 1.0 m from Sly (in REACH 1.2 m), 0.6 m from Vic (0.3+0.5=0.8 -> near!), 1.6 m > 0.8 m world range
  const rangeRelayNear = reachTo(sly, { p: [1.0, 1.0, 0] });
  w.log.requestSync(OWNER, "set", { id: "@world", component: "body-default", value: {} });
  req(vic, "consent", { touch: false, space: 0.35 });
  ok(rangeAuthNear?.ok === true && rangeAuthNear.touching === null && !!rangeRelayNear?.reach?.rightHand,
    "PS-NEAR6 ranged world skips body-range check for near on both authority (E3) and relay (E4)",
    { rangeAuthNear, rangeRelayNear: rangeRelayNear?.reach });
  pose(vic, { p: [0, 0, 0], yaw: 0 });
  pose(sly, { p: [0.6, 0, 0], yaw: 0 });
  commitFrames(vic, sly);
  req(vic, "move", { to: [0, 0, 0] });
  req(sly, "move", { to: [0.6, 0, 0] });
}

let skipped = null; const SKIP = Symbol("skip");
// ---- AG: an agent's reach through a real server (a real mcpl/agent.ts WorldAgent): the reply says what the world showed ----
//   AG1  a stranger agent's hand on a person's chest_front: no frame the person receives carries it, and the reach reply
//        says it wasn't shown and why
//   AG2  once the person puts the agent on her allow list (touch gate still off), a hand on their shoulder relays and the reply doesn't claim a refusal
{ const { ENGINE } = await import("../gate/common.ts");
  const W = path.join(root, "ag"), OPT = path.join(root, "agopt"), LIB = path.join(root, "aglib");
  fs.mkdirSync(W, { recursive: true }); fs.mkdirSync(OPT, { recursive: true });
  fs.mkdirSync(path.join(LIB, "eidoverse/assets/vrms"), { recursive: true });
  const mkGlb = (obj) => {
    const jb = new TextEncoder().encode(JSON.stringify(obj));
    const pad = (4 - (jb.length % 4)) % 4, jl = jb.length + pad;
    const out = new Uint8Array(20 + jl), dv = new DataView(out.buffer);
    dv.setUint32(0, 0x46546c67, true); dv.setUint32(4, 2, true); dv.setUint32(8, out.length, true);
    dv.setUint32(12, jl, true); dv.setUint32(16, 0x4e4f534a, true);
    out.set(jb, 20); out.fill(0x20, 20 + jb.length);
    return out;
  };
  const crowV1 = mkGlb({
    asset: { version: "2.0", extras: { eidoverse: { contacts: {
      wing_l: { offset: [0.3, 1.0, 0], tier: "social", tags: ["wing"] },
      beak: { offset: [0, 1.4, 0.2], tags: ["face"] },
    } } } },
    scenes: [{ nodes: [0] }],
    nodes: [
      { name: "CrowRoot", mesh: 0, children: [1] },
      { name: "TailTip", translation: [0, 0.5, -0.9], extras: { eidoverse: { contact: { name: "tail_tip", tier: "intimate", tags: ["tail"] } } } },
    ],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }],
    accessors: [{ min: [-0.3, 0, -0.4], max: [0.3, 1.5, 0.4] }],
  });
  fs.writeFileSync(path.join(LIB, "eidoverse/assets/vrms/crow.vrm"), crowV1);
  // R7 MUST: malformed `children: {}` on a node (which GLTFLoader ignores) must NOT fail open on the drawn wing,
  // and a corrupt GLB must fail closed to the full body clamp rather than falling back to bare core cylinder.
  const badChildrenVrm = mkGlb({
    asset: { version: "2.0" },
    scenes: [{ nodes: [0] }],
    nodes: [
      { name: "Hips", translation: [0, 1.0, 0], children: [1, 2] },
      { name: "Malformed", translation: [0, 0.2, 0], children: {} },
      { name: "Wing_L", translation: [0.9, 0.6, -0.15], extras: { eidoverse: { contact: { name: "wing_l", tier: "intimate" } } } },
    ],
    extensions: { VRMC_vrm: { humanoid: { humanBones: { hips: { node: 0 } } } } },
  });
  fs.writeFileSync(path.join(LIB, "eidoverse/assets/vrms/bad-children.vrm"), badChildrenVrm);
  fs.writeFileSync(path.join(LIB, "eidoverse/assets/vrms/corrupt-body.vrm"), Buffer.from("not-a-valid-glb"));
  const env = (extra = {}) => ({ ...process.env, WORLDS_DIR: W, ...scratchState(OPT), EIDOVERSE_DIR: LIB, SKIP_OPT_SWEEP: "1", HOST: "127.0.0.1",
    BUN_RUNTIME_TRANSPILER_CACHE_PATH: "0", JOIN_TOKEN: "", SERVER_OPERATORS: "", TRUST_NAMES: "1", EIDO_FLIGHT_REHEARSAL: "", SESSIONS_PATH: path.join(root, "sessions.json"), ...extra });
  const r0 = Bun.spawnSync(["bun", "tools/world.ts", "found", "yard", "--owner", "Ann"], { cwd: ENGINE, env: env() });
  ok(r0.exitCode === 0, "(AG setup) found yard", r0.stderr.toString().slice(-300));
  const srv = await startServer(env(), root, { from: 9740, cwd: ENGINE });
  const { port } = srv;
  let ag = null, vs = null, cws = null;
  let msgs: any[] = [], vreq: any = null, vicPose: any = null;
  try {
    ok(!srv.dead, "(AG setup) the server is up");
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`); msgs = [];
    ws.onmessage = (ev) => msgs.push(JSON.parse(String(ev.data)));
    await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
    ws.send(JSON.stringify({ type: "join", hello: helloOf(), world: "yard", id: "Vic", avatar: "", replica: true }));
    await tryUntil("Vic's join is answered", () => msgs.some((m) => m.type === "snapshot" || m.type === "error"), { ms: 4000, step: 50 });
    let rn = 0; vreq = async (verb, args = {}) => { const id = `q${++rn}`; ws.send(JSON.stringify({ type: "request", id, verb, args }));
      const r = await tryUntil(`the reply to Vic's ${verb}`, () => msgs.find((m) => m.type === "reply" && m.id === id), { ms: 4000, step: 50 }); return r ? r.reply : { ok: false, timeout: true }; };
    vs = ws; if (!msgs.some((m) => m.type === "snapshot")) console.log("  (debug) Vic join:", JSON.stringify(msgs).slice(0, 400));
    vicPose = () => ws.send(JSON.stringify({ type: "pose", pose: { p: [0, 0, 0], yaw: 0, speed: 0, clip: "idle" } }));
    vicPose();
    // AG4 (#14 S6 + S2 + S3/M1b): runs BEFORE the optional WorldAgent import so it is never skipped.
    // Verifies server reads contacts AND node-anchored receiver bounds from disk GLB at admitJoin and refreshes live on upload.
    cws = new WebSocket(`ws://127.0.0.1:${port}/ws`); const cmsgs = [];
    cws.onmessage = (ev) => cmsgs.push(JSON.parse(String(ev.data)));
    await new Promise((r, j) => { cws.onopen = r; cws.onerror = j; });
    cws.send(JSON.stringify({ type: "join", hello: helloOf(), world: "yard", id: "Crow", avatar: "crow", replica: true }));
    await tryUntil("Crow join answered", () => cmsgs.some((m) => m.type === "snapshot" || m.type === "error"), { ms: 4000, step: 50 });
    let crn = 0; const creq = async (verb, args = {}) => { const id = `cq${++crn}`; cws.send(JSON.stringify({ type: "request", id, verb, args }));
      const r = await tryUntil(`Crow ${verb}`, () => cmsgs.find((m) => m.type === "reply" && m.id === id), { ms: 4000, step: 50 }); return r ? r.reply : { ok: false, timeout: true }; };
    await vreq("move", { to: [0, 0, 0] });
    await creq("move", { to: [0.5, 0, 0] });
    cws.send(JSON.stringify({ type: "pose", pose: { p: [0.5, 0, 0], yaw: 0, speed: 0, clip: "idle" } }));
    await creq("consent", { touch: false });
    const crowActor = await tryUntil("Vic learns Crow actorId", () => {
      for (const m of msgs) {
        if (m.id === "Crow" && typeof m.actorId === "string") return m.actorId;
        for (const p of m.present ?? []) if (p.id === "Crow" && typeof p.actorId === "string") return p.actorId;
      }
      return null;
    }, { ms: 3000, step: 25 });
    const jWing = rf(await vreq("reach", { who: crowActor, point: "wing_l" }));
    const jBeak = rf(await vreq("reach", { who: crowActor, point: "beak" }));
    const jHand = rf(await vreq("reach", { who: crowActor, point: "hand_l" }));
    // Coordinate reach on Crow's node-anchored TailTip (kills M1b) and undeclared torso meshBox (kills R4 M2)
    const jTailCoord = rf(await vreq("reach", { at: [0.5, 0.5, -0.9] }));
    const jTorsoCoord = rf(await vreq("reach", { at: [0.5, 0.8, 0] }));
    const crowV2 = mkGlb({
      asset: { version: "2.0", extras: { eidoverse: { contacts: {
        wing_l: { offset: [0.3, 1.0, 0], tier: "intimate", tags: ["wing"] },
        beak: { offset: [0, 1.4, 0.2], tags: ["face"] },
      } } } },
      nodes: [{ name: "CrowRoot" }],
    });
    const upRes = await fetch(`http://127.0.0.1:${port}/upload?as=avatar&name=crow`, { method: "POST", body: crowV2 });
    const jWingAfter = rf(await vreq("reach", { who: crowActor, point: "wing_l" }));
    ok(jWing?.code === "consent" && jWing.class === "touch"
      && jBeak?.code === "consent" && jBeak.class === "intimate"
      && jHand?.code === "shape"
      && jTailCoord?.code === "consent" && jTailCoord.class === "intimate"
      && jTorsoCoord?.code === "consent" && jTorsoCoord.class === "touch"
      && upRes.status === 200 && jWingAfter?.code === "consent" && jWingAfter.class === "intimate",
      "AG4 #14 admitJoin reads body contacts, meshBox & node-anchored receiver bounds from disk GLB and live avatar upload refreshes them",
      { jWing, jBeak, jHand, jTailCoord, jTorsoCoord, upStatus: upRes.status, jWingAfter });
    try { cws.close(); } catch {} cws = null;
    // AG4b (#14 R7/R8): strict throw (`bad-children`) and outer catch (`corrupt-body`) both fail closed across the full body clamp.
    for (const [id, avName] of [
      ["BadCh", "bad-children"],
      ["Corrupt", "corrupt-body"],
    ] as const) {
      const mws = new WebSocket(`ws://127.0.0.1:${port}/ws`); const mmsgs: any[] = [];
      mws.onmessage = (ev) => mmsgs.push(JSON.parse(String(ev.data)));
      await new Promise((r, j) => { mws.onopen = r; mws.onerror = j; });
      mws.send(JSON.stringify({ type: "join", hello: helloOf(), world: "yard", id, avatar: avName, replica: true }));
      await tryUntil(`${id} join answered`, () => mmsgs.some((m) => m.type === "snapshot" || m.type === "error"), { ms: 4000, step: 50 });
      let mrn = 0; const mreq = async (verb: string, args: any = {}) => { const rid = `mq${++mrn}`; mws.send(JSON.stringify({ type: "request", id: rid, verb, args }));
        const r = await tryUntil(`${id} ${verb}`, () => mmsgs.find((m) => m.type === "reply" && m.id === rid), { ms: 4000, step: 50 }); return r ? r.reply : { ok: false, timeout: true }; };
      await mreq("move", { to: [0.5, 0, 0] });
      mws.send(JSON.stringify({ type: "pose", pose: { p: [0.5, 0, 0], yaw: 0, speed: 0, clip: "idle" } }));
      await mreq("consent", { touch: false });
      const jWingHit = rf(await vreq("reach", { at: [1.4, 1.6, -0.15] }));
      ok(jWingHit?.code === "consent" && jWingHit.class === "intimate",
        `AG4b #14 R8 ${avName}: coordinate reach on drawn wing [0.9, 1.6, -0.15] fails closed (refused, never ungated)`,
        jWingHit);
      try { mws.close(); } catch {}
      await tryUntil(`${id} left yard`, () => msgs.some((m) => m.type === "leave" && m.id === id), { ms: 3000, step: 25 });
    }
    // the agent pulls client/lib/avatar/pose-clips.js, whose @pixiv/three-vrm-animation not every checkout's node_modules has: then this
    // part says SKIP (counted in the tail line, never as a pass); NODE_PATH=<a node_modules that has it> runs it
    let WorldAgent, HANDLERS;
    try { ({ WorldAgent } = await import("../../mcpl/agent.ts")); ({ HANDLERS } = await import("../../mcpl/tools.ts")); }
    catch (e) { if (!/Cannot find module/.test(String(e))) throw e; skipped = String(e).replace(/^.*Cannot find module /, "").slice(0, 120); throw SKIP; }
    ag = new WorldAgent({ url: `ws://127.0.0.1:${port}/ws`, name: "Hep", world: "yard", avatar: "" });
    await ag.connect(); await tryUntil("the agent has its cut", () => ag.snapshot, { ms: 3000, step: 50 });
    await tryUntil("the agent knows Vic's identity", () => ag.actorIds.get("Vic") || (vicPose(), false), { ms: 2000, step: 50 });
    ok(!!ag.actorIds.get("Vic"), "(AG setup) the agent knows Vic's identity");
    const call = (name, a = {}) => HANDLERS[name](ag, a, { agent: ag, canPush: () => false, heldActivity: [], cursor: { caughtUpTo: null } }, name);
    const T = (r) => r?.content?.[0]?.text ?? "";
    const seenReach = (k, point) => msgs.slice(k).some((m) => m.type === "frame" && m.poses?.Hep?.reach && JSON.stringify(m.poses.Hep.reach).includes(point));
    const hepId = () => { for (const m of msgs) { if (m.id === "Hep" && typeof m.actorId === "string") return m.actorId;
      for (const p of m.present ?? []) if (p.id === "Hep" && typeof p.actorId === "string") return p.actorId; } return null; };
    // AG1 (Vic's touch gate off; the agent alone is let in by her allow list in AG2)
    const sw = await vreq("consent", { touch: false }); ok(sw?.ok, "(AG1 setup) Vic turns her touch gate off", sw);
    let k = msgs.length;
    const r1 = await call("reach", { who: "Vic", point: "chest_front" });
    // the delivery barrier: the refusal in r1 came from the relay, which had the pose by then; a reply to Vic's own request lands
    // after anything the relay sent her directly. Frames go out on the stage-frames tick, so one still due after it isn't covered
    const barrier = await vreq("whois", { id: hepId() }); ok(barrier && !barrier.timeout, "(AG1 barrier) Vic's own request is answered after the relay handled the reach", barrier);
    // and a stage-frames tick after it: a frame of the agent's next pose reaching Vic came from a tick run after the barrier,
    // when any queued chest_front pose had gone out
    { const kb = msgs.length; ag.sendPoseNow({ force: true }); ok(await tryUntil("a frame of the agent after the barrier", () => msgs.slice(kb).some((m) => m.type === "frame" && m.poses?.Hep), { ms: 5000, step: 25 }),
      "(AG1 barrier) a stage-frames tick has run since"); }
    ok(!seenReach(k, "chest_front"), "AG1 Vic receives no frame carrying the agent's hand on her chest_front", msgs.slice(k).filter((m) => m.type === "frame" && m.poses?.Hep).map((m) => m.poses.Hep.reach).slice(-3));
    ok(/not shown/.test(T(r1)) && /intimate/.test(T(r1)) && !ag.reaches.has("rightHand"), "AG1 the reach reply says the hand was not shown and why, and the agent stops streaming it", { text: T(r1), reaches: [...ag.reaches.keys()] });
    // AG2
    const hep = hepId();
    const op = await vreq("consent", { allow: hep });
    ok(op?.ok, "(AG2 setup) Vic puts the agent on her allow list", { op, hep });
    k = msgs.length;
    const r2 = await call("reach", { who: "Vic", point: "shoulder_l" }); await tryUntil("Vic receives the agent's hand on her shoulder", () => seenReach(k, "shoulder_l"), { ms: 3000 });
    ok(seenReach(k, "shoulder_l"), "AG2 allowed by name, the agent's hand on Vic's shoulder relays", msgs.slice(k).filter((m) => m.type === "frame" && m.poses?.Hep).map((m) => m.poses.Hep.reach).slice(-2));
    ok(!/not shown/.test(T(r2)) && ag.reaches.has("rightHand"), "AG2 …and the reply claims no refusal", T(r2));
    // AG3 (#183): Vic clears Hep's incoming rightHand without removing Hep from Vic's allow list; Hep drops its local reach and stops streaming it
    const clr = await vreq("consent", { clear: "Hep", limb: "rightHand" });
    const dropped = await tryUntil("agent drops cleared reach locally", () => !ag.reaches.has("rightHand"), { ms: 3000, step: 25 });
    const kAfter = msgs.length;
    await tryUntil("a frame after target clear shows no reach", () => msgs.slice(kAfter).some((m) => m.type === "frame" && m.poses?.Hep && !m.poses.Hep.reach), { ms: 4000, step: 25 });
    ok(clr?.ok && clr.state === "released" && clr.cleared?.length === 1 && clr.table?.allow?.includes(hep) && !!dropped && !seenReach(kAfter, "shoulder_l"),
      "AG3 target-side consent {clear} strips the reach on the wire, drops the agent's local descriptor, and keeps standing allow intact",
      { clr, reaches: [...ag.reaches.keys()], frames: msgs.slice(kAfter).filter((m) => m.type === "frame" && m.poses?.Hep).map((m) => m.poses.Hep.reach).slice(-2) });
  } catch (e) { if (e !== SKIP) ok(false, "AG threw", String(e?.stack ?? e).slice(0, 600)); else console.log(`  SKIP AG1-AG3: the agent can't load here (${skipped}); NODE_PATH=<node_modules with it> runs them`); }
  // AG5 (#344): runs unconditionally (outside SKIP): real-server WebSocket checks against stage-frames for
  // (a) sub-tick 30 m spoof (puppet + bodydrag nail + reach frame check), (b) sameIdTakeover, and (c) leave/rejoin
  try {
    const openWs = async (id: string) => {
      const s = new WebSocket(`ws://127.0.0.1:${port}/ws`); const m: any[] = [];
      s.onmessage = (ev) => m.push(JSON.parse(String(ev.data)));
      await new Promise((r, j) => { s.onopen = r; s.onerror = j; });
      s.send(JSON.stringify({ type: "join", hello: helloOf(), world: "yard", id, avatar: "", replica: true }));
      await tryUntil(`${id} join answered`, () => m.some((x) => x.type === "snapshot"), { ms: 4000, step: 50 });
      return { ws: s, msgs: m };
    };
    const ann = await openWs("Ann");
    ann.ws.send(JSON.stringify({ type: "request", id: "rset", verb: "set", args: { id: "@world", component: "body-default", value: { range: 5 } } }));
    await tryUntil("Ann set range 5", () => ann.msgs.some((m) => m.type === "reply" && m.id === "rset" && m.reply?.ok), { ms: 4000, step: 25 });
    const runArm = async (tag: string, openGates: boolean) => {
      await vreq("consent", { move: openGates, touch: openGates });
      const sp = await openWs(tag);
      const kInit = msgs.length;
      vicPose();
      sp.ws.send(JSON.stringify({ type: "pose", pose: { p: [30, 0, 0], yaw: 0, speed: 0, clip: "idle" } }));
      await tryUntil(`${tag} initial far frame`, () => msgs.slice(kInit).some((m) => m.type === "frame" && m.poses?.[tag]?.p?.[0] === 30), { ms: 3000, step: 25 });
      const kv = msgs.length, ks = sp.msgs.length;
      sp.ws.send(JSON.stringify({ type: "pose", pose: { p: [0.5, 0, 0], yaw: 0, speed: 0, clip: "idle", reach: { rightHand: { t: { who: "Vic", point: "shoulder_l" } } } } }));
      sp.ws.send(JSON.stringify({ type: "puppet", target: "Vic", ragdoll: true }));
      sp.ws.send(JSON.stringify({ type: "bodydrag", target: "Vic", pinAt: { joint: "hips", at: [0, 1, 0] } }));
      sp.ws.send(JSON.stringify({ type: "pose", pose: { p: [30, 0, 0], yaw: 0, speed: 0, clip: "idle" } }));
      await tryUntil(`${tag} receives 2 error replies`, () => sp.msgs.slice(ks).filter((m) => m.type === "error").length >= 2, { ms: 3000, step: 25 });
      const kFrame = msgs.length;
      sp.ws.send(JSON.stringify({ type: "pose", pose: { p: [30, 0, 0], yaw: 0, speed: 0, clip: "idle" } }));
      await tryUntil(`${tag} post-attack frame`, () => msgs.slice(kFrame).some((m) => m.type === "frame" && m.poses?.[tag]), { ms: 3000, step: 25 });
      const errs = sp.msgs.slice(ks).filter((m) => m.type === "error").map((m) => m.error);
      const delivered = msgs.slice(kv).filter((m) => (m.type === "puppet" || m.type === "bodydrag") && m.by === tag);
      const leakedReach = msgs.slice(kv).some((m) => m.type === "frame" && m.poses?.[tag]?.reach);
      try { sp.ws.close(); } catch {}
      return { errs: errs.slice(0, 2), delivered: delivered.length, leakedReach };
    };
    const armOpen = await runArm("SpoofOpen", true), armShut = await runArm("SpoofShut", false);
    ok(armOpen.delivered === 0 && armShut.delivered === 0 && !armOpen.leakedReach && !armShut.leakedReach
      && armOpen.errs.length === 2 && JSON.stringify(armOpen.errs) === JSON.stringify(armShut.errs)
      && armOpen.errs.every((e) => /get closer/.test(e)),
      "AG5a (#344 real-server WS) sub-tick 30 m pose spoof -> puppet + drag nail + reach -> pose back refused identically regardless of Vic's gates with no reach leaked",
      { armOpen, armShut });

    // AG5b: sameIdTakeover and leave/rejoin do NOT reset kinematic rangeTrack (TRUST_NAMES accounts match by name)
    await vreq("consent", { move: true, touch: true });
    const tk1 = await openWs("Takeover");
    const kTk = msgs.length;
    tk1.ws.send(JSON.stringify({ type: "pose", pose: { p: [30, 0, 0], yaw: 0, speed: 0, clip: "idle" } }));
    await tryUntil("Takeover far frame", () => msgs.slice(kTk).some((m) => m.type === "frame" && m.poses?.Takeover?.p?.[0] === 30), { ms: 3000, step: 25 });
    const tk2 = await openWs("Takeover"); // sameIdTakeover!
    const kTk2 = tk2.msgs.length, kVicTk = msgs.length;
    tk2.ws.send(JSON.stringify({ type: "pose", pose: { p: [0.5, 0, 0], yaw: 0, speed: 0, clip: "idle" } }));
    await tryUntil("Takeover2 frame", () => msgs.slice(kVicTk).some((m) => m.type === "frame" && m.poses?.Takeover), { ms: 3000, step: 25 });
    tk2.ws.send(JSON.stringify({ type: "puppet", target: "Vic", ragdoll: true }));
    await tryUntil("Takeover2 error", () => tk2.msgs.slice(kTk2).some((m) => m.type === "error"), { ms: 3000, step: 25 });
    const tkErr = tk2.msgs.slice(kTk2).find((m) => m.type === "error")?.error ?? null;
    const tkDel = msgs.slice(kVicTk).filter((m) => m.type === "puppet" && m.by === "Takeover").length;
    try { tk1.ws.close(); } catch {} try { tk2.ws.close(); } catch {}
    await tryUntil("Takeover leave broadcast", () => msgs.slice(kVicTk).some((m) => m.type === "leave" && m.id === "Takeover"), { ms: 3000, step: 25 });
    // Now rejoin immediately after leave and try to spoof [0.5, 0, 0]
    const rj = await openWs("Takeover");
    const kRj = rj.msgs.length, kVicRj = msgs.length;
    rj.ws.send(JSON.stringify({ type: "pose", pose: { p: [0.5, 0, 0], yaw: 0, speed: 0, clip: "idle" } }));
    await tryUntil("Rejoin frame", () => msgs.slice(kVicRj).some((m) => m.type === "frame" && m.poses?.Takeover), { ms: 3000, step: 25 });
    rj.ws.send(JSON.stringify({ type: "puppet", target: "Vic", ragdoll: true }));
    await tryUntil("Rejoin error", () => rj.msgs.slice(kRj).some((m) => m.type === "error"), { ms: 3000, step: 25 });
    const rjErr = rj.msgs.slice(kRj).find((m) => m.type === "error")?.error ?? null;
    const rjDel = msgs.slice(kVicRj).filter((m) => m.type === "puppet" && m.by === "Takeover").length;
    try { rj.ws.close(); } catch {} try { ann.ws.close(); } catch {}
    const ag5bRefused = (e: string | null) => /get closer|can't tell where/.test(e ?? "");
    ok(tkDel === 0 && ag5bRefused(tkErr) && rjDel === 0 && ag5bRefused(rjErr),
      "AG5b (#344 real-server WS) neither sameIdTakeover nor immediate leave/rejoin resets kinematic rangeTrack",
      { tkDel, tkErr, rjDel, rjErr });
  } catch (e) { ok(false, "AG5 threw", String((e as any)?.stack ?? e).slice(0, 600)); }
  try { ag?.close(); } catch {} try { vs?.close(); } catch {} try { cws?.close(); } catch {} await srv.close(); }

done(`${skipped ? ", AG skipped (agent can't load)" : ""}`);
