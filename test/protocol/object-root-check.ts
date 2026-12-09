// object-root-check — a thing built as a root with pieces (parent {to, piece: true}, componentspec's parent.piece):
// the door is the root at its hinge, carrying the id, label and openable; its leaf is a piece offset beside it. What
// starts at a piece resolves up to the thing (R1); the thing's shape reads down through its pieces (R2); tree
// operations already walk down from the root (publish, duplicate, delete), and cargo stays a thing of its own.
//   BUN_RUNTIME_TRANSPILER_CACHE_PATH=0 bun test/protocol/object-root-check.ts
// Through the real authority (scratch world, test/harness/scratchworld.ts). No server, no browser.
import { suite } from "../gate/suite.ts";
import { scratchWorld } from "../harness/scratchworld.ts";
import { thingIn } from "../../shared/protocol/pieces.js";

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
mk("crate", { transform: T([-6, 0, -5]), mesh: { shape: "box", size: [0.4, 0.4, 0.4] } });

const st = () => W.state();
const c = (id: string) => st().entities[id]?.c;

console.log("\nthe mark");
check("the leaf's piece mark is stored on its parent component", c("door-leaf")?.parent?.piece === true, JSON.stringify(c("door-leaf")?.parent));
check("thingOf: the leaf is part of the door; the door, the cup and the tray are their own things",
  thingIn(st(), "door-leaf") === "door" && thingIn(st(), "door") === "door" && thingIn(st(), "cup") === "cup" && thingIn(st(), "tray") === "tray");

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
