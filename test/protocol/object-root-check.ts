// object-root-check — a thing built as a root with pieces (parent {to, piece: true}, componentspec's parent.piece):
// the door is the root at its hinge, carrying the id, label and openable; its leaf is a piece offset beside it. What
// starts at a piece resolves up to the thing (R1); the thing's shape reads down through its pieces (R2); tree
// operations already walk down from the root (publish, duplicate, delete), and cargo stays a thing of its own.
//   BUN_RUNTIME_TRANSPILER_CACHE_PATH=0 bun test/protocol/object-root-check.ts
// Through the real authority (scratch world, test/harness/scratchworld.ts). No server, no browser.
import { suite } from "../gate/suite.ts";
import { scratchWorld } from "../harness/scratchworld.ts";
import { thingIn, clickPick } from "../../shared/protocol/pieces.js";

const { check, done } = suite("object-root");
const W = scratchWorld("objroot");
const LEAF = { shape: "box", size: [1, 2, 0.1] };
const mk = (id: string, components: any) => { const r = W.call("create", { id, components }); if (!r.ok) throw new Error(`create ${id}: ${JSON.stringify(r.refused)}`); return r; };
const T = (pos: number[]) => ({ pos, q: [0, 0, 0, 1], scale: [1, 1, 1] });
// the door: an empty at its hinge line, with the leaf as a piece 0.5 m along its +X
mk("door", { transform: T([0, 0, -5]), label: "door", openable: {} });
mk("door-leaf", { transform: T([0.5, 0, 0]), mesh: LEAF, parent: { to: "door", piece: true } });
// cargo: a cup riding a tray that opens (a lid), with no action of its own
mk("tray", { transform: T([6, 0, -5]), mesh: { shape: "box", size: [1, 0.8, 1] }, openable: {} });
mk("cup", { transform: T([0, 0.8, 0]), mesh: { shape: "box", size: [0.1, 0.1, 0.1] }, parent: { to: "tray" } });
mk("crate", { transform: T([-6, 0, -5]), mesh: { shape: "box", size: [0.06, 0.06, 0.06] } });   // small enough to stand on the leaf's 0.1 m top

const st = () => W.state();
const c = (id: string) => st().entities[id]?.c;

console.log("\nthe mark");
check("the leaf's piece mark is stored on its parent component", c("door-leaf")?.parent?.piece === true, JSON.stringify(c("door-leaf")?.parent));
check("thingOf: the leaf is part of the door; the door, the cup and the tray are their own things",
  thingIn(st(), "door-leaf") === "door" && thingIn(st(), "door") === "door" && thingIn(st(), "cup") === "cup" && thingIn(st(), "tray") === "tray");

console.log("\nbuild mode's click (pieces.js clickPick, as client/lib/edit/build.js calls it)");
const pickOn = (hit: string, sel: string | null) => clickPick(hit, sel, (k: string) => thingIn(st(), k));
check("a first click on the leaf selects the door", pickOn("door-leaf", null) === "door" && pickOn("door-leaf", "tray") === "door");
check("clicked again, with the door selected, it selects the leaf; and the leaf stays picked", pickOn("door-leaf", "door") === "door-leaf" && pickOn("door-leaf", "door-leaf") === "door-leaf");
check("control: a click on cargo selects the cargo", pickOn("cup", null) === "cup");

console.log("\nR1: what starts at a piece goes to its thing");
const used = W.call("use", { id: "door-leaf", action: "open" });
check("use on the leaf opens the door", used.ok && c("door")?.openable?.open === true, JSON.stringify(used.refused ?? c("door")?.openable));
W.call("use", { id: "door", action: "open" });   // shut again (a toggle)
const cupUse = W.call("use", { id: "cup", action: "open" });
check("control: use on cargo doesn't climb to the tray it rides (it offers nothing of its own)", !cupUse.ok && c("tray")?.openable?.open !== true, JSON.stringify(cupUse.refused?.code));

console.log("\nR2: a thing's shape reads down through its pieces");
const m = W.call("measure", { id: "door" });
check("measure on the door gives the leaf's box", m.ok && Math.abs(m.bounds?.min[0] - 0) < 1e-6 && Math.abs(m.bounds?.max[0] - 1) < 1e-6 && Math.abs(m.bounds?.max[1] - 2) < 1e-6, JSON.stringify(m.bounds ?? m.refused));
const onDoor = W.call("place", { id: "crate", on: "door" });
const crateY = st().entities.crate?.c.transform?.pos?.[1];
check("place on the door sets the crate on the leaf's top", onDoor.ok && Math.abs(crateY - 2) < 0.05, JSON.stringify(onDoor.refused ?? crateY));
const look = W.call("look", {});
const rows = (look.things ?? []).map((t: any) => t.id);
check("look shows the door once and the leaf not as a thing of its own", rows.includes("door") && !rows.includes("door-leaf"), JSON.stringify(rows));
check("control: look still shows the cup on the tray as its own thing", rows.includes("cup"), JSON.stringify(rows));

// a lantern you can pick up, its glass a piece; the owner's body stands beside it
mk("lantern", { transform: T([3, 0, -2]), grabbable: {} });
mk("lantern-glass", { transform: T([0, 0, 0]), mesh: { shape: "box", size: [0.2, 0.3, 0.2] }, parent: { to: "lantern", piece: true } });
W.call("arrive", {}); W.call("move", { to: [3, 0, -1.5] });
const g = W.call("grab", { id: "lantern-glass" });
const holds = W.world().presence.holds;
check("grab on the glass picks up the lantern", g.ok && holds.lantern?.by === W.owner && !holds["lantern-glass"], JSON.stringify(g.refused ?? Object.keys(holds)));
W.call("drop", { id: "lantern" });

// a frame, and a swing that hangs from it: its root at the tie, its seat a piece below
mk("frame", { transform: T([10, 0, -10]), mesh: { shape: "box", size: [2, 2.5, 0.2] } });
mk("swing", { transform: T([20, 2.5, -10]) });
mk("swing-seat", { transform: T([0, 0, 0]), mesh: { shape: "box", size: [0.6, 0.05, 0.3] }, parent: { to: "swing", piece: true } });
const hung = W.call("place", { id: "crate", hang: "swing", height: 0.5 });
check("hang below a thing with no geometry of its own hangs below its seat", hung.ok, JSON.stringify(hung.refused ?? null));

console.log("\nlint");
mk("bad-leaf", { transform: T([1, 0, 0]), mesh: LEAF, reactions: { knock: { kind: "script", script: "knock" } }, parent: { to: "frame", piece: true } });
mk("ball", { transform: T([-10, 0, -10]), mesh: { shape: "sphere", size: [0.3, 0.3, 0.3] }, physics: { kind: "dynamic" } });
mk("ball-skin", { transform: T([0, 0, 0]), mesh: { shape: "sphere", size: [0.31, 0.31, 0.31] }, parent: { to: "ball", piece: true } });
const lint = W.call("lint", {}).warnings ?? [];
const acts = lint.find((x: any) => x.kind === "piece-acts");
check("lint names a piece's reactions as never acting, and the thing they'd go to", acts?.id === "bad-leaf" && acts.thing === "frame" && acts.comps?.includes("reactions"), JSON.stringify(acts ?? lint));
check("lint names a dynamic thing with pieces (no compound shapes yet)", lint.some((x: any) => x.kind === "dynamic-pieces" && x.id === "ball"), JSON.stringify(lint.map((x: any) => x.kind)));
// the swing stands 2.5 m up with nothing under it: lint says so of the swing, measured by its seat, not of the seat
check("lint says a thing with pieces floats, by its pieces' box, and not its piece", lint.some((x: any) => x.kind === "floating" && x.id === "swing") && !lint.some((x: any) => ["floating", "sunk"].includes(x.kind) && x.id === "swing-seat"),
  JSON.stringify(lint.filter((x: any) => ["floating", "sunk"].includes(x.kind)).map((x: any) => x.id)));
check("control: lint says nothing of the door's plain leaf, or the cup", !lint.some((x: any) => ["piece-acts", "dynamic-pieces"].includes(x.kind) && ["door-leaf", "door", "cup", "tray"].includes(x.id)));

console.log("\nset origin here (pieces.js originPlan): the thing keeps its id and everything stays where it is");
const OPm: any = await import("../../shared/requests.js");
const { editOps } = await import("../../shared/editschema.js");
const kidsOf = (id: string) => Object.keys(st().entities).filter((k) => st().entities[k].c.parent?.to === id).map((k) => [k, st().entities[k].c]);
const wpos = (id: string) => { const m = W.call("measure", { id }); return m.ok ? m.bounds : null; };
mk("gate", { transform: { pos: [-15, 0, 5], q: [0, Math.sin(0.3), 0, Math.cos(0.3)], scale: [2, 1, 1] }, label: "gate", mesh: { shape: "box", size: [1, 2, 0.1] }, openable: {}, pivot: { pos: [0.2, 0, 0] } });
mk("gate-sign", { transform: T([0, 2.2, 0]), mesh: { shape: "box", size: [0.3, 0.2, 0.05] }, parent: { to: "gate" } });
const signAt = () => W.call("inspect", { id: "gate-sign" }).world?.pos;
const before = { gate: wpos("gate"), sign: signAt() };
const so = OPm.setOrigin("gate", st().entities.gate.c, kidsOf("gate"), [-0.5, 0, 0]);
const sent = so.request ? W.send(so.request) : null;
const body = Object.keys(st().entities).find((k) => st().entities[k].c.parent?.to === "gate" && st().entities[k].c.parent.piece === true);
const near3 = (a: number[] | undefined, b: number[] | undefined) => !!a && !!b && a.every((v, i) => Math.abs(v - b[i]) < 1e-3);
check("one gesture: the gate's mesh moves to a new piece, its pivot goes, and it keeps its id, label and openable",
  !!sent?.ok && !!body && !!st().entities[body].c.mesh && !st().entities.gate.c.mesh && !st().entities.gate.c.pivot && st().entities.gate.c.openable && st().entities.gate.c.label === "gate",
  JSON.stringify(sent?.refused ?? so.refused ?? null));
check("…and nothing moves in the world: its shape (now its piece's) and its sign stand where they did", near3(wpos("gate")?.min, before.gate?.min) && near3(wpos("gate")?.max, before.gate?.max) && near3(signAt(), before.sign),
  JSON.stringify([before, wpos("gate"), signAt()]));
const t2 = st().entities.gate.c.transform;
check("…its origin is where the old -X edge was, turned and scaled as the gate is: 0.5 × 2 m along its turned x", near3(t2.pos, [-15 - Math.cos(0.6) * 1, 0, 5 + Math.sin(0.6) * 1]), JSON.stringify(t2.pos));
const again = OPm.setOrigin("gate", st().entities.gate.c, kidsOf("gate"), [0.25, 0, 0]);
W.send(again.request);
check("set again: no second piece; the piece and the sign shift instead", kidsOf("gate").filter(([, c]: any) => c.parent.piece === true).length === 1 && near3(wpos("gate")?.min, before.gate?.min) && near3(signAt(), before.sign),
  JSON.stringify(kidsOf("gate").map(([k]: any) => k)));
check("a dynamic thing's origin can't move yet: it says why, and the caller keeps a pivot", /dynamic/.test(OPm.setOrigin("ball", st().entities.ball.c, kidsOf("ball"), [0, 0.1, 0]).refused ?? ""));
// the openable's hinge buttons (the Inspector's planner, editschema.editOps) write the same gesture
mk("hatch", { transform: T([-15, 0, 15]), mesh: { shape: "box", size: [1, 0.1, 1] }, openable: {} });
const v = W.view();
const ed = editOps(v.entities.hatch, "hatch", { "openable.hingeL": true }, { world: v.entities, box: [[-0.5, 0, -0.5], [0.5, 0.1, 0.5]] });
const hb = ed.ops?.[0] ? W.send(ed.ops[0]) : null;
check("the hinge-on-its-left-edge button moves the hatch's origin to that edge, not a pivot", !!hb?.ok && !st().entities.hatch.c.pivot && Math.abs(st().entities.hatch.c.transform.pos[0] + 15.5) < 1e-6,
  JSON.stringify([ed.errors, hb?.refused, st().entities.hatch.c.transform?.pos, st().entities.hatch.c.pivot]));
// hang: the swing's origin goes to the tie under the beam
mk("beam", { transform: T([10, 2.5, -14]), mesh: { shape: "box", size: [2, 0.2, 0.2] } });
mk("seat2", { transform: T([25, 0, -12]), mesh: { shape: "box", size: [0.6, 0.05, 0.3] }, motion: { type: "pendulum", axis: [1, 0, 0], amp: 0.3, period: 2.4 } });
const hs = W.call("place", { id: "seat2", hang: "beam", height: 0.5 });
const sb = kidsOf("seat2").find(([, c]: any) => c.parent.piece === true);
const seatBox = wpos("seat2");
check("hang under a beam puts the seat's origin at the beam's underside, its mesh a piece below, and writes no pivot",
  hs.ok && !!sb && !st().entities.seat2.c.pivot && !st().entities.seat2.c.mesh && Math.abs(W.call("inspect", { id: "seat2" }).world.pos[1] - (W.call("measure", { id: "beam" }).bounds.min[1])) < 1e-3 && Math.abs(seatBox?.min[1] - 0.5) < 0.05,
  JSON.stringify([hs.refused ?? hs.notes?.find((n: any) => n.hinge), W.call("inspect", { id: "seat2" }).world?.pos, seatBox]));

const placedNote = hs.notes?.find((x: any) => x.placed)?.placed;
check("…and its placed note says where it stands now, its new origin", near3(placedNote?.pos, W.call("inspect", { id: "seat2" }).world?.pos), JSON.stringify([placedNote, W.call("inspect", { id: "seat2" }).world?.pos]));
const moved = W.call("place", { id: "seat2", at: [15, -18] });
check("a thing whose origin moved is still placed by its shape: the seat's piece lands on the ground", moved.ok && Math.abs(wpos("seat2")?.min[1]) < 1e-3, JSON.stringify(moved.refused ?? wpos("seat2")));

console.log("\ntree operations walk down from the thing (controls)");
const pub = W.call("publish", { from: "door", name: "door" });
const rec: any = pub.ok ? W.getBlob(pub.notes?.find((n: any) => n.record)?.record) : null;
const leafPart = rec?.parts?.find((p: any) => p.components?.mesh);
check("publish from the door carries the leaf, still a piece", !!leafPart && leafPart.components.parent?.piece === true, JSON.stringify(rec?.parts?.map((p: any) => p.components?.parent ?? null)));
const dup = W.call("create", { from: "door", at: { pos: [0, 0, -10], yaw: 0 } });
const copy = Object.entries(st().entities).find(([k, e]: any) => k !== "door-leaf" && e.c.parent?.piece === true && e.c.parent.to !== "door");
check("a duplicate of the door has its own leaf, a piece of the copy", dup.ok && !!copy, JSON.stringify(dup.refused ?? null));
W.call("delete", { id: "door" });
check("delete the door: the leaf goes with it", !st().entities.door && !st().entities["door-leaf"]);

done();
