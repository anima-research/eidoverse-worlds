// editcommit — inspect.js commitEdit, headless, against the real authority.
//
//   BUN_RUNTIME_TRANSPILER_CACHE_PATH=0 bun test/client/edit-commit-test.ts
//
// The client's half of the shared schema: a live call is shown over the log's
// view and never written; the final call sends ONE door request whose
// `expect` names what it changes AS IT STOOD WHEN THE GESTURE BEGAN — the
// form of the "a scrub's before leaked into the next selection" bug the first
// review round found (v1 computed an undo inverse from it; now it is sent as
// expect, and the door refuses `changed` if someone wrote it since).
// test/harness/inspect-harness.ts stubs the page (the realized world, the wire to the
// scratch door, the dialogs); inspect.js, edit/writes.js, the schema and the door are real.
//
// Undo is the door's, by act (a lamp is a light COMPONENT edited with set): a check reads either the expect the request
// carries (what it started from) or the door's undo of the act, read back.
import { inspectHarness } from "../harness/inspect-harness.ts";
import { qFromEuler, sameRotation } from "../../shared/euler.js";
import { qFromYaw } from "../../shared/rot.js";
import { pause } from "../gate/wait.ts";
const H = inspectHarness("editcommit");
const { commitEdit, registerHandler, endGesture, schemaFor } = await import("../../client/lib/edit/inspect.js");
const Edits = await import("../../client/lib/edit/writes.js");

let pass = 0, fail = 0;
const check = (name: string, ok: boolean, detail = "") => {
  if (ok) { pass++; console.log(`  \x1b[32m✓\x1b[0m ${name}`); }
  else { fail++; console.log(`  \x1b[31m✗\x1b[0m ${name}${detail ? ` — ${detail}` : ""}`); }
};
const { loggedView } = await import("../../client/lib/state.js");
/** one step of a drag: its own event, as a pointer's is (the channels said in one turn are shown together after it) */
const live = async (id: any, key: string, v: any, more = {}) => { commitEdit(id, key, v, { live: true, ...more }); await 0; };
const shown = (id: string) => H.state.st.entities[id];
registerHandler("sockets", (_id: string, _obj: any, k: string) => k === "add");   // a viewport gesture: handled, never sent
const { Object3D } = await import("../../client/node_modules/three/build/three.module.js");
const realized = () => new Object3D();   // a pos edit is a live drag for everyone else: inspect.js reads the object's world pose
const c = (id: string) => H.W.state().entities[id]?.c;
const last = () => H.sent.at(-1);
const seatOf = (host: string) => Object.keys(H.W.state().entities).find((k) => c(k).parent?.to === host && c(k).socket?.name === "seat");
const expectOf = (req: any, comp: string) => req?.args?.expect?.find((x: any) => x.component === comp);

H.W.seed({
  lamp: { pos: [0, 2, 0], light: { color: 0xff8800, intensity: 16, range: 6 } },
  c1: { model: "chair.glb", pos: [1, 0, 2], yaw: 0 },
  "c1-seat": { parent: { to: "c1", offset: [0, 0.5, 0] }, socket: { name: "seat" }, station: {} },   // its seat: a socket child
});
H.sync();
H.entities.set("lamp", realized()); H.entities.set("c1", realized()); H.entities.set(seatOf("c1")!, realized());

console.log("\nlive → preview only; final → one request whose expect is the gesture's start:");
{
  await live("lamp", "light.intensity", 20);
  await live("lamp", "light.intensity", 24);
  check("LE1 a dragged value is what is drawn, while the log's record and every request stay as they were", shown("lamp").light.intensity === 24 && loggedView().entities.lamp.light.intensity === 16 && c("lamp").light.intensity === 16 && H.sent.length === 0, JSON.stringify([shown("lamp").light, H.sent]));
  check("LE2 …and the others are sent it, whole, as the log would hold it", JSON.stringify(H.samples[0]) === JSON.stringify({ ops: [{ id: "lamp", comp: "light", value: { ...c("lamp").light, intensity: 20 } }], end: false }), JSON.stringify(H.samples));
  H.other("set", { id: "lamp", component: "light", value: { ...c("lamp").light, intensity: 22 } });   // someone else writes mid-drag
  const r = commitEdit("lamp", "light.intensity", 24);
  await H.flush();
  const req = last();
  check("the final is ONE set light (intensity 24)", r.ok && H.sent.length === 1 && req.verb === "set" && req.args.component === "light" && req.args.value.intensity === 24, JSON.stringify(H.sent));
  check("its expect is the PRE-DRAG light (16), not the mid-drag one (22)", expectOf(req, "light")?.value?.intensity === 16, JSON.stringify(req.args.expect));
  check("LE3 …and once it is refused, what is drawn is what the log has", shown("lamp").light.intensity === 22, JSON.stringify(shown("lamp").light));
  check("…so the door refuses it `changed`, naming who wrote it, and nothing is written", c("lamp").light.intensity === 22 && H.toasts.some((t: string) => /changed/.test(t) && /bob/.test(t)), JSON.stringify(H.toasts));
}

console.log("\na gesture belongs to one id:");
{
  H.sent.length = 0;
  commitEdit("lamp", "light.range", 9, { live: true });       // a drag begins on the lamp
  commitEdit(seatOf("c1")!, "pos.yaw", 1);                     // …and c1's seat (a thing of its own) is edited before it ends (heading 1 rad)
  await H.flush();
  const req = last();
  check("the seat's expect is computed from the seat's own transform (before: identity), never the lamp's", req?.args.id === seatOf("c1") && req.args.component === "transform" && JSON.stringify(expectOf(req, "transform")?.value?.q) === "[0,0,0,1]" && req.args.expect.every((x: any) => x.id === seatOf("c1")), JSON.stringify(req));
  check("…and the sent transform keeps the seat's pos with heading 1, accepted", Math.abs(req.args.value.q?.[1] - Math.sin(0.5)) < 1e-6 && req.args.value.pos[1] === 0.5 && Math.abs(c(seatOf("c1")!).transform.q[1] - Math.sin(0.5)) < 1e-6, JSON.stringify(c(seatOf("c1")!)));
  endGesture();
  H.other("set", { id: "lamp", component: "light", value: { ...c("lamp").light, range: 7 } });
  commitEdit("lamp", "light.range", 9);
  await H.flush();
  check("after endGesture (a selection change) the expect reads the CURRENT record (range 7), and the door takes it", expectOf(last(), "light")?.value?.range === 7 && c("lamp").light.range === 9, JSON.stringify([last(), c("lamp")]));
}

console.log("\nrefusals, gestures, and the door's undo of the other edits:");
{
  const n0 = H.sent.length;
  const r = commitEdit("c1", "sockets.add", 1);
  check("a viewport gesture is handled by the module and never sent", r.handled === true && H.sent.length === n0);
  H.W.call("set", { id: "c1", component: "lock", value: true }); H.sync();
  const asked = H.asked.length; H.choose = "cancel";
  const rl = commitEdit("c1", "pos.x", 3);
  await H.flush();
  check("a locked pose: the door refuses `locked`, I'm asked first, and cancel writes nothing", rl.ok && H.asked.length === asked + 1 && c("c1").transform.pos[0] === 1 && H.hints.some((t: string) => /cancelled/.test(t)), JSON.stringify({ rl, asked: H.asked.length, pos: c("c1").transform.pos }));
  H.W.call("delete", { id: "c1", component: "lock" }); H.sync();
  // two locks: unlock the first, cancel the second's question: the hint says a lock was lifted
  H.W.call("create", { id: "tbl", model: "crate", components: { transform: { pos: [5, 0, 5] } } });
  H.W.call("create", { id: "cup", model: "crate", components: { parent: { to: "tbl" }, transform: { pos: [0, 1, 0] } } });
  for (const id of ["cup", "tbl"]) H.W.call("set", { id, component: "lock", value: true }); H.sync();
  H.entities.set("cup", realized());
  const answers = ["unlock", "cancel"], asked2 = H.asked.length, hints0 = H.hints.length;
  Object.defineProperty(H, "choose", { get: () => answers.shift() ?? "cancel", set: () => {}, configurable: true });
  commitEdit("cup", "pos.x", 0.3); await H.flush(); await H.flush();
  Object.defineProperty(H, "choose", { value: "cancel", writable: true, configurable: true });
  const hint2 = H.hints.slice(hints0).join(" | ");
  check("a later lock's question cancelled after an unlock says the lock was lifted, not 'nothing written'", H.asked.length === asked2 + 2 && [c("cup").lock, c("tbl").lock].filter((l) => l !== undefined).length === 1 && c("cup").transform.pos[0] === 0 && /lifted/.test(hint2) && !/nothing written/.test(hint2), JSON.stringify({ asked: H.asked.length - asked2, cup: c("cup"), hint2 }));
  const rz = commitEdit("zz", "pos.x", 1);
  check("an id not in the fold refuses", !rz.ok && /not in the fold/.test(rz.errors[0]));
  // a component of my own carries a namespace (PROTOCOL §4): a bare name is refused at the door
  commitEdit("c1", "comp.example.org/recipe", '{"wood":2}');
  await H.flush();
  check("a new comp: one set recipe whose expect says it was ABSENT (no value)", last().args.component === "example.org/recipe" && expectOf(last(), "example.org/recipe") && !("value" in expectOf(last(), "example.org/recipe")) && c("c1")["example.org/recipe"]?.wood === 2, JSON.stringify(last()));
  commitEdit("c1", "comp.example.org/recipe", null);   // what the 'remove recipe' button sends
  await H.flush();
  check("removing it: delete recipe", last().verb === "delete" && last().args.component === "example.org/recipe" && c("c1")["example.org/recipe"] === undefined, JSON.stringify(last()));
  const u = await Edits.undo();
  check("…and Ctrl+Z (the door's undo of that act) restores {wood: 2}", u.ok && c("c1")["example.org/recipe"]?.wood === 2, JSON.stringify([u.refused, c("c1")]));
  H.W.call("set", { id: "c1", component: "motion", value: { type: "spin", degPerSec: 30, t0: 5 } }); H.sync();
  commitEdit("c1", "motion.rest", 1);
  await H.flush();
  const u2 = await Edits.undo();
  check("resting a motion is delete motion; its undo re-issues the whole motion with its t0", H.sent.some((x: any) => x.verb === "delete" && x.args.component === "motion") && u2.ok && c("c1").motion?.t0 === 5 && c("c1").motion.degPerSec === 30, JSON.stringify([u2.refused, c("c1").motion]));
  H.W.call("set", { id: seatOf("c1"), component: "transform", value: { pos: [0, 0.5, 0], q: [0, 0, 0, 1], scale: [1, 1, 1] } }); H.sync();
  commitEdit(seatOf("c1")!, "pos.yaw", Math.PI / 2);   // the panel commits RADIANS (heading)
  await H.flush();
  check("a numeric deg value from the panel is radians: π/2 lands as π/2, not π/2/57", Math.abs(c(seatOf("c1")!).transform.q[1] - Math.SQRT1_2) < 1e-3, JSON.stringify(c(seatOf("c1")!)));
  const rc = commitEdit("c1", "comp.example.org/recipe", "");
  check("a cleared JSON box refuses instead of removing (the button is the deliberate act)", !rc.ok && /remove example.org\/recipe/.test(rc.errors[0]));
  check("schemaFor reads the fold record", schemaFor("lamp").groups.some((g: any) => g.group === "light") && schemaFor("nope").groups.length === 0);
}

console.log("\nthe channel box (step 3): rotations undo by q, and the editor reads back what it typed:");
{
  H.W.seed({ t1: { model: "crate.glb", pos: [0, 0, 0], yaw: 0.5 } }); H.sync();
  H.entities.set("t1", realized());
  const was = JSON.stringify(c("t1").transform);
  const r = commitEdit("t1", "rot.x", 30 * Math.PI / 180);   // the panel speaks radians for a deg field
  await H.flush();
  check("tilting a yaw-only thing sends ONE set transform with a tilted q", r.ok && last().verb === "set" && last().args.component === "transform" && Math.abs(last().args.value.q[0]) > 1e-3, JSON.stringify(last()));
  check("…its expect is the old transform (the q of its old yaw), and the door took it", JSON.stringify(expectOf(last(), "transform")?.value) === was && sameRotation(c("t1").transform.q, qFromEuler([30 * Math.PI / 180, 0.5, 0], "XYZ"), 1e-9), JSON.stringify([last().args.expect, c("t1").transform]));
  const u = await Edits.undo();
  check("…and its undo restores exactly the old q of its yaw (a bare yaw would keep the tilt)", u.ok && JSON.stringify(c("t1").transform) === was && sameRotation(c("t1").transform.q, qFromYaw(0.5), 1e-9), JSON.stringify([u.refused, c("t1").transform]));
  commitEdit("t1", "rot.x", 30 * Math.PI / 180); await H.flush();
  // drive it into gimbal lock through the panel: Y to 90°
  const r2 = commitEdit("t1", "rot.y", Math.PI / 2);
  await H.flush();
  const val = (k: string) => schemaFor("t1").groups.find((g: any) => g.group === "rot").fields.find((f: any) => f.k === k).value;
  check("at gimbal lock the editor reads back exactly what it typed (30°, 90°, 0) — its hint", Math.abs(val("x") - 30 * Math.PI / 180) < 1e-9 && Math.abs(val("y") - Math.PI / 2) < 1e-9 && Math.abs(val("z")) < 1e-9, `${val("x")} ${val("y")} ${val("z")}`);
  check("…the hint is the triple that was composed, and its q is what the door holds", !!r2.euler && [30 * Math.PI / 180, Math.PI / 2, 0].every((v, i) => Math.abs(r2.euler.e[i] - v) < 1e-12)
    && sameRotation(r2.euler.q, qFromEuler([30 * Math.PI / 180, Math.PI / 2, 0], "XYZ"), 1e-12) && sameRotation(r2.euler.q, H.state.st.entities.t1.q, 1e-9), JSON.stringify(r2.euler));
  // someone else turns it: the hint is void, the fresh (canonical) reading returns
  H.other("set", { id: "t1", component: "transform", value: { ...c("t1").transform, q: qFromEuler([0, Math.PI / 2, 0.7], "XYZ") } });
  check("…and is void once someone else's turn lands (inner channel back to 0)", val("x") === 0, String(val("x")));
  // a compound edit (remove-both: two ops, a model and the collider under it) is ONE request, so ONE act and one Ctrl+Z
  H.W.seed({ r1: { model: "swing.glb", pos: [0, 0, 0], yaw: 0, collider: { shape: "box" } } }); H.sync();
  H.entities.set("r1", realized());
  const before = Edits.stacks().undo.length;
  const rr = commitEdit("r1", "remove.model", "both");
  await H.flush();
  check("a held compound edit is ONE request, one act on my undo stack", rr.ops.length === 2 && last().verb === "batch" && last().args.requests.length === 2 && Edits.stacks().undo.length === before + 1 && !c("r1").model && !c("r1").collider, JSON.stringify([rr, last()]));
  const ub = await Edits.undo();
  check("…and one Ctrl+Z brings both back", ub.ok && c("r1").model === "swing.glb" && c("r1").collider?.shape === "box", JSON.stringify([ub.refused, c("r1")]));
}

// house review of #260, client/lib I23: a scrubbed RUN of channels (edit/field-panels.js commitRun → edit/panels.js __run) went to
// commitMany for the primary thing only, and a World run was dropped. commitMany takes the multi-select (each thing from
// its own record) and the world (worldEditOps over every field at once: two sky fields are ONE sky, where two planEdits
// would each re-author the whole sky and the second undo the first) — one request, one Ctrl+Z, either way.
// Mutation (must go red): make commitMany take only a single id again.
console.log("\nI23. a scrubbed run edits the whole selection, and the world:");
{
  const { commitMany } = await import("../../client/lib/edit/inspect.js");
  H.W.seed({ m1: { model: "chair.glb", pos: [0, 0, 5], yaw: 0 }, m2: { model: "chair.glb", pos: [3, 0, 5], yaw: 0 } }); H.sync();
  H.entities.set("m1", realized()); H.entities.set("m2", realized());
  const n0 = H.sent.length, u0 = Edits.stacks().undo.length;
  const r = commitMany(["m1", "m2"], { "pos.y": 2 }, "channels");
  await H.flush();
  check("a run over two selected things moves both, in ONE request", r.ok && H.sent.length === n0 + 1 && c("m1").transform?.pos?.[1] === 2 && c("m2").transform?.pos?.[1] === 2 && Edits.stacks().undo.length === u0 + 1,
    JSON.stringify([r.errors, H.sent.slice(n0), c("m1")?.transform, c("m2")?.transform]));
  const { WORLD_ID } = await import("../../shared/world-entity.js");
  const n1 = H.sent.length;
  const w = commitMany(WORLD_ID, { "sky.ambient": 0.8, "sky.rate": 2 }, "channels");
  await H.flush();
  const t = H.W.state().entities["@world"]?.c?.sky;
  check("a World run is ONE request, and both fields land", w.ok && H.sent.length === n1 + 1 && t?.ambient === 0.8 && t?.rate === 2, JSON.stringify([w.errors, H.sent.slice(n1), t]));
}

console.log("\na group with more locked members than the old round bound (8), each answered unlock:");
{
  const OP = await import("../../shared/requests.js");
  const ids = Array.from({ length: 10 }, (_, i) => `lk${i}`);
  H.W.seed(Object.fromEntries(ids.map((id, i) => [id, { model: "crate.glb", pos: [i, 0, 9], yaw: 0 }]))); H.sync();
  for (const id of ids) H.W.call("set", { id, component: "lock", value: true }); H.sync();
  const asked0 = H.asked.length;
  Object.defineProperty(H, "choose", { value: "unlock", writable: true, configurable: true });
  const r = await Edits.sendOps(ids.map((id, i) => OP.set(id, "transform", { pos: [i, 1, 9], q: [0, 0, 0, 1], scale: [1, 1, 1] })), { what: "move 10 things" });
  H.choose = "cancel";
  const asked = H.asked.length - asked0, left = ids.filter((id) => c(id).lock !== undefined), moved = ids.filter((id) => c(id).transform?.pos?.[1] === 1);
  check("the door names one lock per refusal: ten locked members, ten questions", asked === 10, JSON.stringify({ asked }));
  check("…and ten unlocks later the group's move is written: every lock lifted, all ten moved", r.ok && left.length === 0 && moved.length === 10, JSON.stringify({ ok: r.ok, refused: r.refused?.code, left, moved: moved.length }));
}

console.log("\nan edit landing while an undo is in flight (house I162, #260):");
{
  H.W.seed({ u1: { model: "chair.glb", pos: [0, 0, 5], yaw: 0 } }); H.sync();
  await Edits.send({ verb: "set", args: { id: "u1", component: "example.org/note", value: { n: 1 } } }, { what: "note 1" });
  const target = Edits.stacks().undo.at(-1);
  // the edit goes out after the undo is sent and before its reply: its act lands on the stack above the one being undone
  const call = H.W.call; let racer: any = null;
  H.W.call = (verb: string, args: any, actor: string) => { if (verb === "undo" && !racer) racer = Edits.send({ verb: "set", args: { id: "u1", component: "example.org/note", value: { n: 2 } } }, { what: "note 2" }); return call(verb, args, actor); };
  const u = await Edits.undo(); await racer; H.W.call = call;
  const st = Edits.stacks().undo;
  check("the undo took its own act off the stack", u.ok && !st.includes(target), JSON.stringify({ target, st }));
  check("…and the racing edit's act is still there to undo", st.length > 0 && st.at(-1) !== target && st.at(-1) > target, JSON.stringify({ target, st }));
}

// SWEEP-3 N4: a lamp's brightness and range are sliders
{  const lg = schemaFor("lamp").groups.find((g: any) => g.group === "light"); const f = (k: string) => lg?.fields.find((x: any) => x.k === k);
  check("the light card's brightness and range are sliders (t: range, a soft end that stretches to what is typed; range's floor is the registry's > 0, its slider starts at softMin 1)", f("intensity")?.t === "range" && f("intensity").softMax >= 64 && f("intensity").max === undefined && f("range")?.t === "range" && f("range").min === 0 && f("range").softMin === 1 && f("range").softMax >= 40, JSON.stringify([f("intensity"), f("range")]));
 }

console.log("\nan answer to an old edit never puts back a newer one:");
{
  const OP = await import("../../shared/requests.js");
  const { bus } = await import("../../client/lib/base.js");
  H.W.seed({ g1: { model: "crate.glb", pos: [0, 0, 12], yaw: 0 }, g2: { model: "crate.glb", pos: [2, 0, 12], yaw: 0 } }); H.sync();
  H.entities.set("g1", realized()); H.entities.set("g2", realized());
  const reverts: string[] = []; bus.on("pose-revert", (e: any) => reverts.push(e.id));
  const call = H.W.call; let release = () => {};
  const refuseLater = () => { H.W.call = () => { H.W.call = call; return new Promise((res) => { release = () => res({ ok: false, refused: { code: "rate", reason: "slow down" } }); }); }; };
  const answered = async (p: any) => { release(); await p; await H.flush(); };

  reverts.length = 0; refuseLater();
  const older = commitEdit("g1", "pos.x", 3).reply;
  // (the authority answers in order; an old edit outlives a newer one while its lock question is open, and by then it is on nobody's way: no expect)
  await Edits.sendOps([OP.setTransform(c("g1"), "g1", { pos: [4, 0, 12] })], { what: "move g1", expect: false }); await H.flush();
  await answered(older);
  check("GEN1 an inspector edit refused AFTER a newer inspector edit of the same thing went through leaves it alone (no put-back)",
    !reverts.includes("g1") && c("g1").transform?.pos?.[0] === 4, JSON.stringify({ reverts, pos: c("g1").transform?.pos }));

  reverts.length = 0; refuseLater();
  await answered(commitEdit("g1", "pos.x", 5).reply);
  check("GEN2 …and an edit refused while it is still the newest puts its thing back where the log has it", reverts.includes("g1"), JSON.stringify(reverts));

  const hold = Edits.hold;
  reverts.length = 0; refuseLater();
  const beforeDrag = commitEdit("g1", "pos.x", 6).reply;
  hold(["g1"]);
  await answered(beforeDrag);
  check("GEN3 an inspector edit refused while a newer drag holds the thing leaves it to the drag", !reverts.includes("g1"), JSON.stringify(reverts));

  reverts.length = 0; refuseLater();
  const move = commitEdit("g1", "pos.x", 7).reply;
  await Edits.sendOps([OP.set("g1", "label", "crate")], { what: "label g1" }); await H.flush();
  await answered(move);
  check("GEN4 a move refused after a newer LABEL edit of the same thing still puts the move back (a label doesn't take the pose)", reverts.includes("g1"), JSON.stringify(reverts));

  reverts.length = 0; refuseLater();
  await answered(Edits.sendOps([OP.set("g2", "transform", { pos: [2, 1, 12], q: [0, 0, 0, 1], scale: [1, 1, 1] })], { what: "move g2" }));
  check("GEN5 a refused pose write sent through the shared path puts its thing back with no revert of the caller's", reverts.includes("g2"), JSON.stringify(reverts));
  reverts.length = 0; refuseLater();
  const olderRaw = Edits.sendOps([OP.set("g2", "transform", { pos: [2, 2, 12], q: [0, 0, 0, 1], scale: [1, 1, 1] })], { what: "move g2" });
  await Edits.sendOps([OP.set("g2", "transform", { pos: [2, 3, 12], q: [0, 0, 0, 1], scale: [1, 1, 1] })], { what: "move g2 again", expect: false }); await H.flush();
  await answered(olderRaw);
  check("GEN6 …and its late refusal after a newer pose write of the same thing leaves the newer one", !reverts.includes("g2"), JSON.stringify(reverts));

  reverts.length = 0;
  const p1 = Edits.hold(["g1", "g2"]), p2 = Edits.hold(["g2"]);
  Edits.putBack(p1, ["g1", "g2"]);
  check("GEN7 a put-back of an older gesture leaves a thing a newer gesture holds", reverts.join() === "g1", JSON.stringify(reverts));
  Edits.putBack(p2, ["g2"]);
  check("GEN7 …and the newer gesture's own put-back puts it back", reverts.join() === "g1,g2", JSON.stringify(reverts));
  H.W.call = call;
}

console.log("\nRV: an older refusal mid-scrub:");
{
  const { bus } = await import("../../client/lib/base.js");
  const reverts: string[] = []; bus.on("pose-revert", (e: any) => reverts.push(e.id));
  const call = H.W.call; let release = () => {};
  H.W.call = () => { H.W.call = call; return new Promise((res) => { release = () => res({ ok: false, refused: { code: "rate", reason: "slow down" } }); }); };
  const older = commitEdit("g1", "pos.x", 8).reply;
  const obj = H.entities.get("g1"); obj.position.x = 9; obj.updateMatrixWorld(true);
  await live("g1", "pos.x", 9);
  const d0 = H.drags.length;
  release(); await older; await H.flush();
  const ends = H.drags.slice(d0).filter((a: any) => a[0] === "g1" && a[4]?.end);
  check("RV1 an older edit refused mid-scrub leaves the scrubbed thing alone: no put-back (pose-revert), no end sample closing its claim",
    !reverts.includes("g1") && ends.length === 0, JSON.stringify({ reverts, ends }));
  commitEdit("g1", "pos.x", 9); await H.flush();
  check("RV2 (the scrub's own release still writes 9)", c("g1").transform?.pos?.[0] === 9, JSON.stringify(c("g1").transform));
}

console.log("\nscrub exits and groups:");
{
  const { bus } = await import("../../client/lib/base.js");
  H.W.seed({ g3: { pos: [4, 0, 12], mesh: { shape: "box", size: [1, 1, 1] } } }); H.sync(); H.entities.set("g3", realized());
  const reverts: string[] = []; bus.on("pose-revert", (e: any) => reverts.push(e.id));
  const call = H.W.call; let release = () => {};
  const refuseLater = () => { H.W.call = () => { H.W.call = call; return new Promise((res) => { release = () => res({ ok: false, refused: { code: "rate", reason: "slow down" } }); }); }; };
  const answered = async (p: any) => { release(); await p; await H.flush(); };
  const x0 = c("g1").transform.pos[0];

  refuseLater(); const older = commitEdit("g1", "pos.x", x0 + 1).reply;
  await live("g1", "pos.x", x0 + 2);
  reverts.length = 0; commitEdit("g1", "pos.x", x0, { live: true, end: true });
  const atEnd = [...reverts];
  await answered(older);
  check("RV3 a scrub that ends writing nothing (Esc, back at the start) puts its thing back where the log has it: it had taken it from the older edit",
    atEnd.includes("g1"), JSON.stringify({ atEnd, after: reverts }));

  refuseLater(); const olderMesh = commitEdit("g3", "pos.x", 5).reply;
  await live("g3", "mesh.size.x", 2);
  const rv4: any[] = []; const offRv4 = bus.on("pose-revert", (e: any) => rv4.push(e));
  reverts.length = 0; await answered(olderMesh); offRv4();
  const g3 = rv4.filter((e) => e.id === "g3");
  check("RV4 a mesh-card scrub holds its thing's mesh: an older move refused mid-scrub puts back the move but not (and doesn't lose) the previewed geometry",
    g3.length > 0 && g3.every((e) => Array.isArray(e.only) && !e.only.includes("mesh")), JSON.stringify(rv4));
  commitEdit("g3", "mesh.size.x", 1, { live: true, end: true });

  refuseLater(); const olderLamp = commitEdit("lamp", "pos.x", 1).reply;
  await live("lamp", "light.intensity", 30);
  reverts.length = 0; await answered(olderLamp);
  check("RV5 a light scrub takes nothing (not a pose): an older move refused mid-scrub still puts the move back", reverts.includes("lamp"), JSON.stringify(reverts));
  commitEdit("lamp", "light.intensity", 16, { live: true, end: true });

  await live("g1", "pos.x", x0 + 3);
  reverts.length = 0; const d1 = H.drags.length;
  commitEdit("g2", "flags.hidden", true); await H.flush();
  const endsG1 = H.drags.slice(d1).filter((a: any) => a[0] === "g1" && a[4]?.end);
  check("RV6 a commit of ANOTHER thing mid-scrub leaves the scrubbed thing alone (no put-back, no end sample)", !reverts.includes("g1") && endsG1.length === 0, JSON.stringify({ reverts, endsG1 }));
  reverts.length = 0; commitEdit("g1", "flags.hidden", true); await H.flush();
  check("RV6 …and so does a commit of another FIELD of the scrubbed thing (a hide hotkey on it)", !reverts.includes("g1"), JSON.stringify(reverts));
  commitEdit("g1", "pos.x", x0, { live: true, end: true });
  check("RV6 …while the scrub's own end still gives it back", reverts.includes("g1"), JSON.stringify(reverts));
  commitEdit("g1", "flags.hidden", false); commitEdit("g2", "flags.hidden", false); await H.flush();

  for (const [field, a, b] of [["pos.y", 0.5, 0.25], ["rot.y", 0.3, 0.6]] as const) {
    await live("g1", "pos.x", x0 + 3);
    await commitEdit("g1", field, a).reply; await H.flush();
    await live("g1", "pos.x", x0 + 4);
    reverts.length = 0; commitEdit("g1", "pos.x", x0, { live: true, end: true });
    check(`RV7 scrub pos.x, commit ${field}, scrub on, end writing nothing: the end still puts g1 back`, reverts.includes("g1"), JSON.stringify(reverts));

    await live("g1", "pos.x", x0 + 3);
    await commitEdit("g1", field, b).reply; await H.flush();
    await live("g1", "pos.x", x0 + 5);
    const t0 = H.toasts.length;
    await commitEdit("g1", "pos.x", x0 + 5).reply; await H.flush();
    check(`RV7 …a release after a ${field} commit mid-scrub writes: its base is the log after that commit, not before it`, c("g1").transform.pos[0] === x0 + 5, JSON.stringify({ t: c("g1").transform, toasts: H.toasts.slice(t0) }));

    await live("g1", "pos.x", x0 + 3);
    refuseLater(); const other = commitEdit("g1", field, a).reply;
    await live("g1", "pos.x", x0 + 4);
    reverts.length = 0; await answered(other);
    check(`RV7 …and ${field} refused mid-scrub (after the scrub sampled on) leaves the scrub's preview alone`, !reverts.includes("g1"), JSON.stringify(reverts));
    commitEdit("g1", "pos.x", x0, { live: true, end: true });
  }
  for (const [field, v] of [["rot.order", "ZXY"], ["pos.y", "abc"]] as const) {
    await live("g1", "pos.x", x0 + 3);
    reverts.length = 0; const n0 = H.sent.length; commitEdit("g1", field, v); await H.flush();
    check(`RV7 …a ${field} commit that sends nothing mid-scrub leaves the scrub's preview alone`, H.sent.length === n0 && !reverts.includes("g1"), JSON.stringify({ reverts, sent: H.sent.slice(n0) }));
    commitEdit("g1", "pos.x", x0, { live: true, end: true });
    check(`RV7 …and the scrub's own end after it still puts g1 back`, reverts.includes("g1"), JSON.stringify(reverts));
  }
  commitEdit("g1", "rot.order", "XYZ"); await H.flush();
  H.W.call = call;
}


console.log("\nGEN8: generations are per property (cold read):");
{
  const { bus } = await import("../../client/lib/base.js");
  H.W.seed({ x9: { pos: [8, 0, 12], mesh: { shape: "box", size: [1, 1, 1] } } }); H.sync(); H.entities.set("x9", realized());
  const reverts: string[] = []; bus.on("pose-revert", (e: any) => reverts.push(e.id));
  const call = H.W.call; let release = () => {};
  H.W.call = () => { H.W.call = call; return new Promise((res) => { release = () => res({ ok: false, refused: { code: "rate", reason: "slow down" } }); }); };
  const olderMove = Edits.sendOps([{ verb: "set", args: { id: "x9", component: "transform", value: { pos: [9, 0, 12], q: [0,0,0,1], scale: [1,1,1] } } }], { what: "move x9" });
  await commitEdit("x9", "mesh.size.x", 2).reply; await H.flush();
  release(); await olderMove; await H.flush();
  check("GEN8 an older move refused after a newer MESH edit of the same thing still puts the move back", reverts.includes("x9"), JSON.stringify({ reverts, t: c("x9").transform, mesh: c("x9").mesh }));
  H.W.call = call;
}

console.log("\nGEN9: a put-back of the geometry alone moves nothing (fresh reader of d76c9fc41):");
{
  const { bus } = await import("../../client/lib/base.js");
  H.W.seed({ m9: { pos: [5, 0, 5], mesh: { shape: "box", size: [1, 1, 1] } } }); H.sync(); H.entities.set("m9", realized());
  const evs: any[] = []; const off = bus.on("pose-revert", (e: any) => evs.push(e));
  const call = H.W.call; let release = () => {};
  H.W.call = () => { H.W.call = call; return new Promise((res) => { release = () => res({ ok: false, refused: { code: "rate", reason: "slow down" } }); }); };
  const olderMesh = Edits.sendOps([{ verb: "set", args: { id: "m9", component: "mesh", value: { shape: "box", size: [2, 1, 1] } } }], { what: "size m9" });
  Edits.hold(["m9"]);
  const d0 = H.drags.length;
  release(); await olderMesh; await H.flush();
  const ends = H.drags.slice(d0).filter((a: any) => a[0] === "m9" && a[4]?.end);
  check("GEN9 an older mesh edit refused while a newer drag holds the thing puts back the geometry alone, and sends no end sample (the drag's claim stays open)",
    evs.length === 1 && JSON.stringify(evs[0].only) === JSON.stringify(["mesh"]) && ends.length === 0, JSON.stringify({ evs, ends }));
  off(); H.W.call = call;
}

console.log("\nPAR: a reparent writes the parent and the transform under it, one property (fresh reader of d76c9fc41):");
{
  const { bus } = await import("../../client/lib/base.js");
  H.W.seed({ k1: { pos: [3, 0, 3] }, p1: { pos: [0, 0, 0] } }); H.sync(); H.entities.set("k1", realized()); H.entities.set("p1", realized());
  const evs: any[] = []; const off = bus.on("pose-revert", (e: any) => evs.push(e));
  const call = H.W.call; let release = () => {};
  const refuseLater = () => { H.W.call = () => { H.W.call = call; return new Promise((res) => { release = () => res({ ok: false, refused: { code: "rate", reason: "slow down" } }); }); }; };
  const reparent = () => Edits.sendOps([{ verb: "set", args: { id: "k1", component: "parent", value: { to: "p1" } } },
    { verb: "set", args: { id: "k1", component: "transform", value: { pos: [3, 0, 3], q: [0, 0, 0, 1], scale: [1, 1, 1] } } }], { what: "parent k1" });
  refuseLater(); const older = reparent();
  Edits.hold(["k1"]);
  release(); await older; await H.flush();
  check("PAR1 a reparent refused while a newer drag holds the thing puts nothing back (the parent is part of the transform's property)", !evs.some((e) => e.id === "k1"), JSON.stringify(evs));
  evs.length = 0; refuseLater(); const alone = reparent();
  release(); await alone; await H.flush();
  check("PAR2 …and a reparent refused with nothing newer puts the thing back", evs.some((e) => e.id === "k1"), JSON.stringify(evs));
  off(); H.W.call = call;
}

console.log("\na drag, over several things and the world, and somebody else's (docs/reference/WIRE.md `drag`):");
{
  const { bus } = await import("../../client/lib/base.js");
  const { commitMany } = await import("../../client/lib/edit/inspect.js");
  const { WORLD_ID } = await import("../../shared/world-entity.js");
  const CLAIM = (await import("../../shared/live-edit.js")).CLAIM_MS;
  const light = { kind: "point", color: 0xffffff, intensity: 5, range: 6 };
  H.W.seed({ s1: { pos: [0, 0, 20], light }, s2: { pos: [3, 0, 20], light }, base1: { pos: [50, 0, 50] }, kid1: { parent: { to: "base1", offset: [1, 0, 0] } }, sign: { pos: [0, 0, 25], text: { text: "Hello", size: 0.3 } } }); H.sync();
  for (const id of ["s1", "s2", "base1", "kid1", "sign"]) H.entities.set(id, realized());
  const samples = (k: number) => H.samples.slice(k);

  let k = H.samples.length, n = H.sent.length;
  commitEdit(["s1", "s2"], "light.intensity", 9, { live: true }); await live(["s1", "s2"], "light.range", 3);
  check("LE4 two channels dragged together over two things: both show both, and the others are told in one sample", ["s1", "s2"].every((id) => shown(id).light.intensity === 9 && shown(id).light.range === 3) && samples(k).length === 1 && samples(k)[0].ops.length === 2, JSON.stringify(samples(k)));
  commitMany(["s1", "s2"], { "light.intensity": 9, "light.range": 3 }, "channels"); await H.flush();
  check("LE5 …and letting go writes both in one request, after one last sample that says so", H.sent.length === n + 1 && c("s2").light.range === 3 && samples(k).filter((s: any) => s.end).length === 1 && samples(k).at(-1).ops.length === 2 && loggedView() === H.state.st, JSON.stringify(samples(k)));

  k = H.samples.length; n = H.sent.length;
  await live("s1", "light.intensity", 20); await live("s1", "light.intensity", 9, { end: true });
  check("LE6 Esc: what the log has is drawn again, nothing is written, and the others are told to drop it", shown("s1").light.intensity === 9 && H.sent.length === n && JSON.stringify(samples(k).at(-1)) === '{"ops":[],"end":true}', JSON.stringify(samples(k)));

  k = H.samples.length;
  await live("kid1", "pos.x", 2);
  check("LE7 a child's drag is said in its parent's frame, as its record is", samples(k)[0]?.ops[0]?.value.pos[0] === 2 && shown("kid1").pos[0] === 2, JSON.stringify(samples(k)));
  endGesture();

  await live(WORLD_ID, "environment.fogDensity", 0.05);
  check("LE8 the world's environment shows while it is dragged", H.state.st.environment?.fogDensity === 0.05 && loggedView().environment?.fogDensity !== 0.05, JSON.stringify(H.state.st.environment));
  endGesture();
  check("LE8 …and goes back", H.state.st.environment?.fogDensity !== 0.05, JSON.stringify(H.state.st.environment));

  // Bob's drags, as net.js hands them on
  const bob = (ops: any[], end = false) => bus.emit("drag", { type: "drag", by: "bob", ops, ...(end ? { end: true } : {}) });
  const text = (size: number) => [{ id: "sign", comp: "text", value: { text: "Hello", size } }];
  const size = () => shown("sign").text.size;
  bob([{ id: WORLD_ID, comp: "sky", value: { ...c(WORLD_ID)?.sky, ambient: 2.2 } }]);
  commitEdit(WORLD_ID, "sky.hours", 9); await H.flush();
  check("LE9 my edit of the sky while Bob drags it is planned from the log: his ambient isn't written with it", c(WORLD_ID).sky.hours === 9 && c(WORLD_ID).sky.ambient !== 2.2, JSON.stringify(c(WORLD_ID).sky));
  bob([], true);

  bob(text(1)); const during = size(); bob([], true);
  check("LE10 Bob's drag shows here, and his Esc takes it back at once", during === 1 && size() === 0.3, JSON.stringify([during, size()]));
  bob(text(1)); bob(text(1.2), true); const held = size();
  H.other("set", { id: "sign", component: "text", value: { text: "Hello", size: 1.2 } });
  check("LE11 let go, it stays until the log says it: never the old size between", held === 1.2 && size() === 1.2 && loggedView() === H.state.st, JSON.stringify([held, size()]));
  bob(text(2), true); const waiting = size(); await pause("a second of silence from the log is what is tested", 1100);
  check("LE12 let go but refused, so the log says nothing: back within about a second", waiting === 2 && size() === 1.2, JSON.stringify([waiting, size()]));
  const carol = () => bus.emit("drag", { type: "drag", by: "carol", ops: [{ id: "sign", comp: "transform", value: { pos: [7, 0, 25], q: [0, 0, 0, 1], scale: [1, 1, 1] } }] });
  bob(text(3)); carol(); await pause("Bob silent, his claim not yet over", CLAIM - 300); const still = size(); carol(); await pause("…and over, while Carol drags the same sign", 500);
  check("LE13 Bob gone in the middle of a drag: back once he has been silent as long as a claim lasts", still === 3 && size() === 1.2 && shown("sign").pos[0] === 7, JSON.stringify([still, size(), shown("sign").pos]));

  bob(text(3)); bus.emit("participant-teardown", "bob");
  check("LE16 Bob gone from the world in the middle of a drag: back at once", size() === 1.2, JSON.stringify(size()));
  // a hidden thing with a solid shape reaches somebody who may not inspect as that shape alone: it moves under them, and is neither boxed nor named
  const { claimsNow } = await import("../../client/lib/edit/live-edit.js"), rights = H.myRights, named = () => Object.keys(claimsNow());
  bob(text(3)); const seen = named(); bob([], true);
  H.W.call("set", { id: "sign", component: "hidden", value: true }); H.sync();
  H.myRights = { role: "basic", permissions: [] }; bob(text(3)); const [moved, told] = [size(), named()]; bob([], true); H.myRights = rights;
  H.W.call("delete", { id: "sign", component: "hidden" }); H.sync();
  check("LE17 a hidden thing's drag names nothing to somebody who can't inspect", seen.join() === "sign" && moved === 3 && told.length === 0, JSON.stringify([seen, moved, told]));

  k = H.samples.length; await live("s1", "light.intensity", 30); await pause("a drag held still for a while", 1200); const said = samples(k).length;
  endGesture();
  check("LE14 a drag held still is said again, so nobody takes it for gone", said >= 3 && said <= 4, JSON.stringify(said));
}

// LE15: every number and colour the inspector has is seen while it is dragged, by whoever drags it and by the others
{
  const { DESCRIPTORS } = await import("../../shared/descriptors.js"), { WORLD_ID } = await import("../../shared/world-entity.js");
  const PNG = "eidoverse/assets/particle_textures/circle_01.png", box = { shape: "box", size: [1, 1, 1] }, zone = { shape: "box", size: [3, 3, 3] }, DRAG = ["num", "range", "color"];
  const things: any = {
    v_box: { yaw: 0.5, mesh: box, "hesperus/material": { color: 0x808080 }, pivot: { pos: [0, 0, 0] } }, v_point: { light: { kind: "point", range: 8 } }, v_spot: { light: { kind: "spot", range: 8, angle: 0.6, inner: 0.2 } }, v_sun: { light: { kind: "directional" } },
    v_gi: { zone, "gi-volume": {} }, v_ball: { zone: { shape: "sphere", radius: 2 } }, v_drum: { zone: { shape: "cylinder", radius: 2, height: 2 } }, v_pool: { zone, water: { color: 0x2266aa } },
    v_spin: { mesh: box, motion: { type: "spin", degPerSec: 10 } }, v_swing: { mesh: box, motion: { type: "pendulum", amp: 0.4, period: 2 } }, v_orbit: { mesh: box, motion: { type: "orbit", radius: 1, degPerSec: 10 } }, v_bob: { mesh: box, motion: { type: "oscillate", amp: 0.2, period: 2 } },
    v_path: { mesh: box, motion: { type: "path", points: [[0, 0, 0], [1, 0, 0]], speed: 1 } }, v_timed: { mesh: box, motion: { type: "path", points: [[0, 0, 0], [1, 0, 0]], duration: 3 } },
    v_door: { mesh: box, openable: { open: false, angle: 1 } }, v_drawer: { mesh: box, openable: { open: false, slide: [0, 0, 0.4] } }, v_look: { mesh: box, "look-at": { target: "@viewer", speed: 2, range: 9 } },
    v_cup: { mesh: box, grabbable: {}, home: { pos: [0, 0, 0], q: [0, 0, 0, 1], scale: [1, 1, 1] } }, v_fire: { particles: { effect: "fire" } }, v_pic: { picture: { src: PNG } }, v_decal: { decal: { texture: PNG } }, v_song: { sound: { src: "eidoverse/assets/audio/crow_caw_says_claude.wav" } },
    v_sign: { text: { text: "Hi", outline: true, outlineColor: 0, background: 0x101010 } }, v_tv: { video: { source: "solstice", width: 2 } } };
  const { admitVideoSources } = await import("../../shared/video.js"); admitVideoSources(["solstice"]);
  H.W.seed(Object.fromEntries(Object.entries(things).map(([k, v]: any, i) => [k, { pos: [i, 0, 60], ...v }])));
  for (const [component, value] of Object.entries({ environment: { ambientLightColor: 0x808080, fogLightColor: 0x808080 }, terrain: { kind: "noise", seed: 1, size: 80, amplitude: 2, segments: 100, flatRadius: 3, layers: [{ color: 0x557733, repeat: 16 }] }, grass: { species: "grass", width: 20, depth: 20, height: 0.4, density: 1 } })) H.W.call("set", { id: WORLD_ID, component, value });
  H.W.call("sky", { hours: 9 }); H.sync();
  const { wouldTake } = await import("../../shared/protocol/authority.js"), { showable } = await import("../../shared/live-edit.js"), W = H.W.world();
  const relayed = (s: any) => s.ops.every((o: any) => showable(W.state().entities[o.id]?.c, o)) && wouldTake(W, H.W.owner, s.ops);   // server/messages.ts drag
  const unseen: string[] = [], stopped: string[] = [], walked = new Set<string>(); let n = 0;
  for (const id of [...Object.keys(things), WORLD_ID]) for (const g of schemaFor(id).groups) for (const f of g.fields) {
    if (!DRAG.includes(f.t) || f.disabled) continue;
    if (id !== WORLD_ID && /^(pos|rot)$/.test(g.group) && id !== "v_box") continue;
    n++; const lo = f.min ?? -Infinity, hi = f.max ?? Infinity, by = (f.step ?? 0.1) * (f.deg ? Math.PI / 180 : 1), at = +f.value, v = f.t === "color" ? at ^ 0x3f3f3f : at + by <= hi ? at + by : Math.max(lo, at - by);
    walked.add(`${g.group}.${String(f.k).split(/[.|]/).at(f.k.startsWith("param|") ? 1 : 0)}`);
    const k = H.samples.length, was = JSON.stringify(H.state.st.entities[id] ?? H.state.st); await live(id, `${g.group}.${f.k}`, v);
    if (!H.samples.slice(k).some((s: any) => s.ops.length) || JSON.stringify(H.state.st.entities[id] ?? H.state.st) === was) unseen.push(`${id} ${g.group}.${f.k}`);
    if (!H.samples.slice(k).filter((s: any) => s.ops.length).every(relayed)) stopped.push(`${id} ${g.group}.${f.k}`);
    endGesture();
  }
  check("LE15 every number and colour field of the inspector is shown while it is dragged, and said to the others", n > 150 && unseen.length === 0, `${n} walked; unseen: ${unseen.join(", ")}`);
  check("LE15 …and the server passes every one of them on", stopped.length === 0, stopped.join(", "));
  const groupOf: any = { "gi-volume": "gi", "look-at": "look-at", "hesperus/material": "hmat" };
  const missed = Object.values(DESCRIPTORS).flatMap((d: any) => d.fields.filter((f: any) => DRAG.includes(f.ui?.t)).map((f: any) => `${groupOf[d.key] ?? d.key}.${String(f.k).split(".")[0]}`)).filter((x: string) => !walked.has(x));
  check("LE15 …with none left out of the walk: a new component's numbers need a thing above that has them", missed.length === 0, missed.join(", "));
}

// G3-029: a refused or cancelled gesture's revert tells the watchers the size too (a scale drag streams it live)
{ const o = H.entities.get("c1"); o.scale.set(1.5, 1.5, 1.5);   // where pose-revert puts it back to (the log's size)
  const n0 = H.drags.length;
  Edits.revertPose("c1");
  const d = H.drags.slice(n0).at(-1);
  check("G3-029 revertPose's drag carries the thing's scale, so a watcher of a scale drag sees it go back", !!d && JSON.stringify(d[4]?.scale) === JSON.stringify([1.5, 1.5, 1.5]), JSON.stringify(d));
  o.scale.set(1, 1, 1); }

// #547 R4: a basic visitor's move on a crate is refused on the real server with NO_BUILD_RIGHTS
{
  H.W.call("set", { id: "@world", component: "roles:guest-basic", value: { role: "basic" } }, H.actor);
  H.sync();
  const prevActor = H.actor, prevRights = H.myRights, t0 = H.toasts.length;
  H.actor = "guest-basic";
  H.myRights = { role: "basic", permissions: [] };
  const r = await Edits.sendOps([{ verb: "set", args: { id: "c1", component: "transform", value: { pos: [2, 0, 2], q: [0, 0, 0, 1], scale: [1, 1, 1] } } }], { what: "move c1" });
  H.actor = prevActor; H.myRights = prevRights;
  check("#547 R4 basic visitor move on a crate is refused on the real server with NO_BUILD_RIGHTS toast",
    !r.ok && r.refused?.code === "rights" && r.refused?.needs === "build" && H.toasts.slice(t0).includes(Edits.NO_BUILD_RIGHTS),
    JSON.stringify({ refused: r.refused, toasts: H.toasts.slice(t0) }));
}

// what this viewer has sent and not yet heard back about counts as there, for what is planned next and for its expect
console.log("\nOWN: a second edit sent before the first is answered:");
{
  const { WORLD_ID } = await import("../../shared/world-entity.js"), OP = await import("../../shared/requests.js");
  const { bus } = await import("../../client/lib/base.js");
  const fresh = () => { H.wire = null; H.W.call("set", { id: "o1", component: "light", value: { kind: "point", color: 0xffffff, intensity: 5, range: 6 } }); H.W.call("set", { id: "o1", component: "transform", value: { pos: [0, 0, 30], q: [0, 0, 0, 1], scale: [1, 1, 1] } }); H.sync(); H.toasts.length = 0; H.wire = []; };
  const land = async (n = 99) => { while (n-- > 0 && H.wire.length) { H.wire.shift()(); await H.flush(); } };
  H.W.seed({ o1: { pos: [0, 0, 30], light: { kind: "point", color: 0xffffff, intensity: 5, range: 6 } } }); H.sync(); H.entities.set("o1", realized());

  fresh(); commitEdit("o1", "light.color", 0x123456); commitEdit("o1", "light.intensity", 9); await land();
  check("OWN1 a lamp's colour then its brightness: both are kept, and nobody is told of a conflict", c("o1").light.color === 0x123456 && c("o1").light.intensity === 9 && !H.toasts.length, JSON.stringify([c("o1").light, H.toasts]));

  fresh(); void Edits.sendOps([OP.setTransform(c("o1"), "o1", { pos: [1.23456, 0, 30] })], { what: "drag o1" }); commitEdit("o1", "pos.y", 2); commitEdit("o1", "pos.z", 31); commitEdit("o1", "rot.x", 0.3); commitEdit("o1", "rot.y", 0.4); await land();
  check("OWN2 a drag let go finer than the log keeps it, then four channels typed: each lands, none puts another back", JSON.stringify(c("o1").transform.pos) === "[1.235,2,31]" && sameRotation(c("o1").transform.q, qFromEuler([0.3, 0.4, 0], "XYZ"), 1e-6) && !H.toasts.length, JSON.stringify([c("o1").transform, H.toasts]));

  fresh(); commitEdit(WORLD_ID, "sky.ambient", 0.7); commitEdit(WORLD_ID, "sky.azimuth", 90); void Edits.sendOps([{ verb: "weather", args: { weather: "rain" } }], { what: "weather", expect: false }); commitEdit(WORLD_ID, "sky.ambient", 0.9);
  commitEdit(WORLD_ID, "terrain.amplitude", 5); commitEdit(WORLD_ID, "terrain.seed", 44); await land();
  const { sky, terrain } = c(WORLD_ID); check("OWN3 the world's sky and ground, each written whole and with no expect: a second field doesn't put the first back", sky.ambient === 0.9 && Math.abs(sky.azimuth - Math.PI / 2) < 1e-5 && sky.weather === "rain" && terrain.amplitude === 5 && terrain.seed === 44, JSON.stringify([sky, terrain, H.toasts]));

  fresh(); commitEdit("o1", "light.color", 0x123456); commitEdit("o1", "light.intensity", 9); await land(1);
  H.W.call("set", { id: "o1", component: "light", value: { ...c("o1").light, range: 3 } }, "bob"); await land();
  check("OWN4 somebody else's change between the two: the second is refused, and theirs stands", c("o1").light.range === 3 && c("o1").light.intensity === 5 && H.toasts.length === 1 && /bob/.test(H.toasts[0]), JSON.stringify([c("o1").light, H.toasts]));

  fresh(); H.W.call("set", { id: "o1", component: "light", value: { ...c("o1").light, range: 3 } }, "bob");
  let dropped = 0; const off = bus.on("edit-dropped", () => dropped++);
  commitEdit("o1", "light.color", 0x123456); commitEdit("o1", "light.intensity", 9); const planned = schemaFor("o1").groups.find((g: any) => g.group === "light").fields.find((f: any) => f.k === "intensity").value;
  await land(); off();
  check("OWN5 the first refused: the second doesn't land either, and it is said once", c("o1").light.intensity === 5 && c("o1").light.color === 0xffffff && H.toasts.length === 1, JSON.stringify([c("o1").light, H.toasts]));
  check("OWN6 …the Inspector read 9 while it was on its way, and is told to read the log's 5 again", planned === 9 && dropped === 2 && schemaFor("o1").groups.find((g: any) => g.group === "light").fields.find((f: any) => f.k === "intensity").value === 5, JSON.stringify([planned, dropped]));
  H.wire = null;
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
