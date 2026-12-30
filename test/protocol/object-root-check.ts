// object-root-check — an object is a root and its parts (the object-root component, shared/protocol/objects.js): the
// door is the root at its hinge, carrying the id, label and openable; its leaf is a part offset beside it. What starts
// at a part resolves up to its object (R1); the object's shape reads down through its parts (R2); tree operations walk
// down from the root (publish, duplicate, delete); and a cup made on a tray has its own root, so it stays its own object.
//   BUN_RUNTIME_TRANSPILER_CACHE_PATH=0 bun test/protocol/object-root-check.ts
// Through the real authority (scratch world, test/harness/scratch-world.ts). No server, no browser.
import { suite } from "../gate/suite.ts";
import { scratchWorld } from "../harness/scratch-world.ts";
import { objectIn, clickPick } from "../../shared/protocol/objects.js";

const { check, done } = suite("object-root");
const W = scratchWorld("objroot");   // founded naming no requires: a new world has objects (features.js NEW_WORLD_FEATURES, R 12-10)
check("a world founded naming no features declares object roots in its genesis (R 12-10: a new world has them from the start)",
  JSON.stringify(W.world().entries[0]?.body?.requires) === JSON.stringify(["eidoverse:object-root@1"]), JSON.stringify(W.world().entries[0]?.body));
const LEAF = { shape: "box", size: [1, 2, 0.1] };
const mk = (id: string, components: any, part = false) => { const r = W.call("create", { id, components, ...(part ? { part: true } : {}) }); if (!r.ok) throw new Error(`create ${id}: ${JSON.stringify(r.refused)}`); return r; };
const T = (pos: number[]) => ({ pos, q: [0, 0, 0, 1], scale: [1, 1, 1] });
// the door: an empty at its hinge line, with the leaf as a part 0.5 m along its +X
mk("door", { transform: T([0, 0, -5]), label: "door", openable: {} });
mk("door-leaf", { transform: T([0.5, 0, 0]), mesh: LEAF, parent: { to: "door" } }, true);
// cargo: a cup riding a tray that opens (a lid), with no action of its own
mk("tray", { transform: T([6, 0, -5]), mesh: { shape: "box", size: [1, 0.8, 1] }, openable: {} });
mk("cup", { transform: T([0, 0.8, 0]), mesh: { shape: "box", size: [0.1, 0.1, 0.1] }, parent: { to: "tray" } });
mk("crate", { transform: T([-6, 0, -5]), mesh: { shape: "box", size: [0.06, 0.06, 0.06] } });   // small enough to stand on the leaf's 0.1 m top

const st = () => W.state();
const c = (id: string) => st().entities[id]?.c;

console.log("\nthe mark");
check("the mark is on the root: the door and the tray carry object-root, and so does the cup made on the tray; the leaf made as a part doesn't",
  !!c("door")?.["object-root"] && !!c("tray")?.["object-root"] && !!c("cup")?.["object-root"] && c("door-leaf")?.["object-root"] === undefined, JSON.stringify([c("door"), c("door-leaf")]));
check("objectOf: the leaf belongs to the door; the door, the cup and the tray are objects of their own",
  objectIn(st(), "door-leaf") === "door" && objectIn(st(), "door") === "door" && objectIn(st(), "cup") === "cup" && objectIn(st(), "tray") === "tray");

console.log("\nbuild mode's click (objects.js clickPick, as client/lib/edit/build.js calls it)");
const pickOn = (hit: string, sel: string | null) => clickPick(hit, sel, (k: string) => objectIn(st(), k));
check("a first click on the leaf selects the door", pickOn("door-leaf", null) === "door" && pickOn("door-leaf", "tray") === "door");
check("clicked again, with the door selected, it selects the leaf; and the leaf stays picked", pickOn("door-leaf", "door") === "door-leaf" && pickOn("door-leaf", "door-leaf") === "door-leaf");
check("control: a click on the cup on the tray selects the cup: its own root is the nearest", pickOn("cup", null) === "cup");

console.log("\nR1: what starts at a part goes to its object");
const used = W.call("use", { id: "door-leaf", action: "open" });
check("use on the leaf opens the door", used.ok && c("door")?.openable?.open === true, JSON.stringify(used.refused ?? c("door")?.openable));
W.call("use", { id: "door", action: "open" });   // shut again (a toggle)
const cupUse = W.call("use", { id: "cup", action: "open" });
check("control: use on the cup doesn't climb to the tray it rides (it offers nothing of its own)", !cupUse.ok && c("tray")?.openable?.open !== true, JSON.stringify(cupUse.refused?.code));

console.log("\nR2: an object's shape reads down through its parts");
const m = W.call("measure", { id: "door" });
check("measure on the door gives the leaf's box", m.ok && Math.abs(m.bounds?.min[0] - 0) < 1e-6 && Math.abs(m.bounds?.max[0] - 1) < 1e-6 && Math.abs(m.bounds?.max[1] - 2) < 1e-6, JSON.stringify(m.bounds ?? m.refused));
const onDoor = W.call("place", { id: "crate", on: "door" });
const crateY = st().entities.crate?.c.transform?.pos?.[1];
check("place on the door sets the crate on the leaf's top", onDoor.ok && Math.abs(crateY - 2) < 0.05, JSON.stringify(onDoor.refused ?? crateY));
const look = W.call("look", {});
const rows = (look.things ?? []).map((t: any) => t.id);
check("look shows the door once, and the leaf not as an object of its own", rows.includes("door") && !rows.includes("door-leaf"), JSON.stringify(rows));
check("control: look still shows the cup on the tray as its own object", rows.includes("cup"), JSON.stringify(rows));

// a lantern you can pick up, its glass a part; the owner's body stands beside it
mk("lantern", { transform: T([3, 0, -2]), grabbable: {} });
mk("lantern-glass", { transform: T([0, 0, 0]), mesh: { shape: "box", size: [0.2, 0.3, 0.2] }, parent: { to: "lantern" } }, true);
W.call("arrive", {}); W.call("move", { to: [3, 0, -1.5] });
const g = W.call("grab", { id: "lantern-glass" });
const holds = W.world().presence.holds;
check("grab on the glass picks up the lantern", g.ok && holds.lantern?.by === W.owner && !holds["lantern-glass"], JSON.stringify(g.refused ?? Object.keys(holds)));
W.call("drop", { id: "lantern" });

// a frame, and a swing that hangs from it: its root at the tie, its seat a part below
mk("frame", { transform: T([10, 0, -10]), mesh: { shape: "box", size: [2, 2.5, 0.2] } });
mk("swing", { transform: T([20, 2.5, -10]) });
mk("swing-seat", { transform: T([0, 0, 0]), mesh: { shape: "box", size: [0.6, 0.05, 0.3] }, parent: { to: "swing" } }, true);
const hung = W.call("place", { id: "crate", hang: "swing", height: 0.5 });
const crateAt = () => W.call("inspect", { id: "crate" }).world?.pos;
check("hang below a thing with no geometry of its own hangs below its seat: its hinge at the seat's underside (2.5 m), its box at 0.5 m",
  hung.ok && Math.abs(crateAt()?.[1] - 2.5) < 1e-3 && Math.abs(W.call("measure", { id: "crate" }).bounds?.min[1] - 0.5) < 1e-3, JSON.stringify([hung.refused ?? null, crateAt(), W.call("measure", { id: "crate" }).bounds]));

console.log("\nlint");
mk("bad-leaf", { transform: T([1, 0, 0]), mesh: LEAF, reactions: { knock: { kind: "script", script: "knock" } }, parent: { to: "frame" } }, true);
mk("ball", { transform: T([-10, 0, -10]), mesh: { shape: "sphere", size: [0.3, 0.3, 0.3] }, physics: { kind: "dynamic" } });
mk("ball-skin", { transform: T([0, 0, 0]), mesh: { shape: "sphere", size: [0.31, 0.31, 0.31] }, parent: { to: "ball" } }, true);
const lint = W.call("lint", {}).warnings ?? [];
const acts = lint.find((x: any) => x.kind === "part-acts");
check("lint names a part's reactions as never acting, and the object they'd go to", acts?.id === "bad-leaf" && acts.object === "frame" && acts.comps?.includes("reactions"), JSON.stringify(acts ?? lint));
check("lint names a dynamic object with parts (no compound shapes yet)", lint.some((x: any) => x.kind === "dynamic-parts" && x.id === "ball"), JSON.stringify(lint.map((x: any) => x.kind)));
// the swing stands 2.5 m up with nothing under it: lint says so of the swing, measured by its seat, not of the seat
check("lint says an object with parts floats, by its parts' box, and not its part", lint.some((x: any) => x.kind === "floating" && x.id === "swing") && !lint.some((x: any) => ["floating", "sunk"].includes(x.kind) && x.id === "swing-seat"),
  JSON.stringify(lint.filter((x: any) => ["floating", "sunk"].includes(x.kind)).map((x: any) => x.id)));
check("control: lint says nothing of the door's plain leaf, or the cup", !lint.some((x: any) => ["part-acts", "dynamic-parts"].includes(x.kind) && ["door-leaf", "door", "cup", "tray"].includes(x.id)));

console.log("\nset origin here (objects.js originPlan): the object keeps its id and everything stays where it is");
const OPm: any = await import("../../shared/requests.js");
const { editOps } = await import("../../shared/edit-schema.js");
const kidsOf = (id: string) => Object.keys(st().entities).filter((k) => st().entities[k].c.parent?.to === id).map((k) => [k, st().entities[k].c]);
const wpos = (id: string) => { const m = W.call("measure", { id }); return m.ok ? m.bounds : null; };
mk("gate", { transform: { pos: [-15, 0, 5], q: [0, Math.sin(0.3), 0, Math.cos(0.3)], scale: [2, 1, 1] }, label: "gate", mesh: { shape: "box", size: [1, 2, 0.1] }, openable: {}, pivot: { pos: [0.2, 0, 0] } });
mk("gate-sign", { transform: T([0, 2.2, 0]), mesh: { shape: "box", size: [0.3, 0.2, 0.05] }, parent: { to: "gate" } });
const signAt = () => W.call("inspect", { id: "gate-sign" }).world?.pos;
const before = { gate: wpos("gate"), sign: signAt() };
const so = OPm.setOrigin("gate", st().entities.gate.c, kidsOf("gate"), [-0.5, 0, 0]);
const sent = so.request ? W.send(so.request) : null;
const body = Object.keys(st().entities).find((k) => st().entities[k].c.parent?.to === "gate" && st().entities[k].c["object-root"] === undefined);
const near3 = (a: number[] | undefined, b: number[] | undefined) => !!a && !!b && a.every((v, i) => Math.abs(v - b[i]) < 1e-3);
check("one gesture: the gate's mesh moves to a new part (no root of its own), its pivot goes, and it keeps its id, label and openable",
  !!sent?.ok && !!body && !!st().entities[body].c.mesh && !st().entities.gate.c.mesh && !st().entities.gate.c.pivot && st().entities.gate.c.openable && st().entities.gate.c.label === "gate",
  JSON.stringify(sent?.refused ?? so.refused ?? null));
check("…and nothing moves in the world: its shape (now its part's) and its sign stand where they did", near3(wpos("gate")?.min, before.gate?.min) && near3(wpos("gate")?.max, before.gate?.max) && near3(signAt(), before.sign),
  JSON.stringify([before, wpos("gate"), signAt()]));
const t2 = st().entities.gate.c.transform;
// (to within 3 mm: the shift is chosen on the millimetre grid of both frames, objects.js snapShift)
check("…its origin is where the old -X edge was, turned and scaled as the gate is: 0.5 × 2 m along its turned x", [-15 - Math.cos(0.6) * 1, 0, 5 + Math.sin(0.6) * 1].every((v, i) => Math.abs(v - t2.pos[i]) < 3e-3), JSON.stringify(t2.pos));
const again = OPm.setOrigin("gate", st().entities.gate.c, kidsOf("gate"), [0.25, 0, 0]);
W.send(again.request);
check("set again: no second part; the part and the sign shift instead", kidsOf("gate").filter(([, c]: any) => c["object-root"] === undefined).length === 1 && near3(wpos("gate")?.min, before.gate?.min) && near3(signAt(), before.sign),
  JSON.stringify(kidsOf("gate").map(([k]: any) => k)));
check("a dynamic thing's origin can't move yet: it says why, and the caller keeps a pivot", /dynamic/.test(OPm.setOrigin("ball", st().entities.ball.c, kidsOf("ball"), [0, 0.1, 0]).refused ?? ""));
// the openable's hinge buttons (the Inspector's planner, editschema.editOps) write the same gesture
mk("hatch", { transform: T([-15, 0, 15]), mesh: { shape: "box", size: [1, 0.1, 1] }, openable: {} });
const v = W.view();
const ed = editOps(v.entities.hatch, "hatch", { "openable.hingeL": true }, { world: v.entities, box: [[-0.5, 0, -0.5], [0.5, 0.1, 0.5]], objects: true });   // this world declares object roots
const hb = ed.ops?.[0] ? W.send(ed.ops[0]) : null;
check("the hinge-on-its-left-edge button moves the hatch's origin to that edge, not a pivot", !!hb?.ok && !st().entities.hatch.c.pivot && Math.abs(st().entities.hatch.c.transform.pos[0] + 15.5) < 1e-6,
  JSON.stringify([ed.errors, hb?.refused, st().entities.hatch.c.transform?.pos, st().entities.hatch.c.pivot]));
// hang: the swing's origin goes to the tie under the beam
mk("beam", { transform: T([10, 2.5, -14]), mesh: { shape: "box", size: [2, 0.2, 0.2] } });
mk("seat2", { transform: T([25, 0, -12]), mesh: { shape: "box", size: [0.6, 0.05, 0.3] }, motion: { type: "pendulum", axis: [1, 0, 0], amp: 0.3, period: 2.4 } });
const hs = W.call("place", { id: "seat2", hang: "beam", height: 0.5 });
const sb = kidsOf("seat2").find(([, c]: any) => c["object-root"] === undefined);
const seatBox = wpos("seat2");
check("hang under a beam puts the seat's origin at the beam's underside, its mesh a part below, and writes no pivot",
  hs.ok && !!sb && !st().entities.seat2.c.pivot && !st().entities.seat2.c.mesh && Math.abs(W.call("inspect", { id: "seat2" }).world.pos[1] - (W.call("measure", { id: "beam" }).bounds.min[1])) < 1e-3 && Math.abs(seatBox?.min[1] - 0.5) < 0.05,
  JSON.stringify([hs.refused ?? hs.notes?.find((n: any) => n.hinge), W.call("inspect", { id: "seat2" }).world?.pos, seatBox]));

const placedNote = hs.notes?.find((x: any) => x.placed)?.placed;
check("…and its placed note says where it stands now, its new origin", near3(placedNote?.pos, W.call("inspect", { id: "seat2" }).world?.pos), JSON.stringify([placedNote, W.call("inspect", { id: "seat2" }).world?.pos]));
const moved = W.call("place", { id: "seat2", at: [15, -18] });
check("an object whose origin moved is still placed by its shape: the seat's part lands on the ground", moved.ok && Math.abs(wpos("seat2")?.min[1]) < 1e-3, JSON.stringify(moved.refused ?? wpos("seat2")));

console.log("\ntree operations walk down from the object's root");
const pub = W.call("publish", { from: "door", name: "door" });
const rec: any = pub.ok ? W.getBlob(pub.notes?.find((n: any) => n.record)?.record) : null;
const leafPart = rec?.parts?.find((p: any) => p.components?.mesh);
check("publish from the door carries the leaf, still a part (only the door's record has a root)", !!leafPart && leafPart.components["object-root"] === undefined && rec.parts.filter((p: any) => p.components?.["object-root"]).length === 1,
  JSON.stringify(rec?.parts?.map((p: any) => [p.components?.parent ?? null, p.components?.["object-root"] ?? null])));
W.call("delete", { id: "door" });
check("delete the door: the leaf goes with it", !st().entities.door && !st().entities["door-leaf"]);

console.log("\nevery reader of an object goes through one helper: its shape (spatial.js object*), its name (objects.js objectName), its frame (componentspec frame)");
const fsm = await import("node:fs"); const pth = await import("node:path");
const ROOT = pth.resolve(import.meta.dir, "../..");
// paths are repo-relative with "/" on every host (the allowances below name them so): pth.join would write "\\" on Windows
const filesIn = (dir: string, exts: RegExp): string[] => fsm.readdirSync(pth.join(ROOT, dir), { withFileTypes: true }).flatMap((d: any) =>
  d.name === "node_modules" ? [] : d.isDirectory() ? filesIn(pth.posix.join(dir, d.name), exts) : exts.test(d.name) ? [pth.posix.join(dir, d.name)] : []);
/** Lines matching `re` in `files` that no allowance covers: [file, snippet ("" = the whole file), why]. */
const unexplained = (files: string[], re: RegExp, ok: [string, string, string][], passes = (l: string) => false) => files.flatMap((f) =>
  fsm.readFileSync(pth.join(ROOT, f), "utf8").split("\n").map((l: string, i: number) => [f, i + 1, l] as const)
    .filter(([, , l]) => re.test(l) && !passes(l) && !ok.some(([of, snip]) => of === f && (snip === "" || l.includes(snip)))).map(([f, n, l]) => `${f}:${n}: ${l.trim().slice(0, 120)}`));
// a reader of one entity's own box, boxes, surfaces or model: where each is allowed, and why that isn't a thing's shape
const SHAPE_OK: [string, string, string][] = [
  ["shared/protocol/authority/math.js", "", "the per-entity primitives themselves"],
  ["shared/protocol/authority/catalogue.js", "", "where a model's measurement is defined"],
  ["shared/protocol/authority/spatial.js", "", "the index (one record per entity) and the object helpers built on it"],
  ["shared/protocol/authority/physics.js", "const q = ix.rec.get(id).q", "a step's broad phase walks what the index filed"],
  ["shared/protocol/authority/footing.js", "unread = e.c.model", "asks only whether a model is measured here at all"],
  ["shared/protocol/authority/footing.js", "for (const id of near(st, feet.min", "what may hold a body up walks what the index filed"],
  ["shared/protocol/authority/occupants.js", "ownAabb(st, k)", "it unions every member of a family, parts included"],
  ["shared/protocol/authority/follow-ups.js", "ix.rec.get(p)", "lint reads each part of the object it judges"],
  ["shared/protocol/authority/follow-ups.js", "const go = ix.rec.get(o)", "an overlap is found per filed entity, and named by its object"],
  ["shared/protocol/authority/writes.js", "ixb.rec.get(g)", "a delete reads each deleted entity's surfaces, parts among them"],
  ["shared/protocol/authority/writes.js", "const q = ix.rec.get(id).q", "the place search walks what the index filed"],
  ["shared/protocol/authority/drive.js", "geoOf(st, k)", "a hull sweeps what the index filed"],
];
const shapeFiles = ["shared/protocol/authority.js", ...filesIn("shared/protocol/authority", /\.js$/)];
const strayShape = unexplained(shapeFiles, /\b(ownAabb|ownObbs|ownSurfaces|ownSolids|ownHits|geomE|geoOf)\(|\.rec\.get\(/, SHAPE_OK);
check("SH1 every read of one entity's own geometry in the authority is the index's, or says why it isn't an object's shape", shapeFiles.length > 20 && !strayShape.length, JSON.stringify(strayShape));
// a name built from a label and a model: objects.js objectName / drawnModel, or an entity's own row (said why)
const NAME_OK: [string, string, string][] = [
  ["mcpl/tools.ts", "return `[${ag.handle(e.id)}]${c.label", "a hierarchy row is one entity, and a part has its own row"],
  ["mcpl/tools.ts", "const hit = (e: any) =>", "the hierarchy's search matches each entity's row"],
  ["shared/describe.js", "hits = things.filter((t) => searchForm(`${rec(t.id)?.label", "look's search matches a thing's own label, or its model as drawnModel gives it (drawnWords)"],
  ["shared/protocol/sandbox.js", "slug(isEido(comps.model)", "a new id's slug, from the components being created"],
];
const nameFiles = [...filesIn("shared", /\.js$/), ...filesIn("client/lib", /\.js$/), ...filesIn("mcpl", /\.ts$/)];
const strayName = unexplained(nameFiles, /\.label\b.*(modelName\(|modelOf\(|modelWord\(|\.model\b)|(modelName\(|modelOf\(|modelWord\(|\.model\b).*\.label\b/, NAME_OK,
  (l) => /objectName|drawnModel|nameIn\(/.test(l));
check("NM1 every name built from a label and a model comes from objects.js objectName or drawnModel, or is one entity's own row", nameFiles.length > 100 && !strayName.length, JSON.stringify(strayName));

const isPartRec = ([, c]: any) => c["object-root"] === undefined;   // a child with no root of its own is a part
const go = (to: number[]) => W.call("move", { to, teleport: true });
// support: a book on a tray whose top is a part
mk("tray-p", { transform: T([-6, 0, 10]), grabbable: {} });
mk("tray-p-body", { transform: T([0, 0, 0]), mesh: { shape: "box", size: [0.6, 0.1, 0.4] }, parent: { to: "tray-p" } }, true);
mk("book-p", { transform: T([-6.1, 0.1, 10]), mesh: { shape: "box", size: [0.1, 0.05, 0.1] } });
// a lamp built of parts (a base plate and a post), standing on the tray, and its twin on a table
const lamp = (id: string, at: number[]) => { mk(id, { transform: T(at) });
  mk(`${id}-base`, { transform: T([0, 0, 0]), mesh: { shape: "box", size: [0.1, 0.05, 0.1] }, parent: { to: id } }, true);
  mk(`${id}-post`, { transform: T([0, 0.05, 0]), mesh: { shape: "box", size: [0.05, 0.2, 0.05] }, parent: { to: id } }, true); };
lamp("lamp-q", [-5.85, 0.1, 10]);
go([-5.7, 0, 10.4]);
const gt = W.call("grab", { id: "tray-p" });
check("what rests on a part rests on its object: picking up the tray sets the book and the lamp on it down", gt.ok && Math.abs(c("book-p")?.transform.pos[1]) < 1e-3 && Math.abs(c("lamp-q")?.transform.pos[1]) < 1e-3
  && (gt.notes ?? []).some((n: any) => n.setDown?.includes("book-p") && n.setDown.includes("lamp-q")), JSON.stringify([gt.refused, c("book-p")?.transform.pos, c("lamp-q")?.transform.pos, gt.notes]));
mk("table-d", { transform: T([-10, 0, 9]), mesh: { shape: "box", size: [1, 0.8, 1] } }); lamp("lamp-d", [-10, 0.8, 9]);
const dt = W.call("delete", { id: "table-d" });
check("an object whose shape is its parts stood on what was deleted: it is set down whole, onto the ground", dt.ok && Math.abs(c("lamp-d")?.transform.pos[1]) < 1e-3, JSON.stringify([dt.refused, dt.notes, c("lamp-d")?.transform.pos]));
mk("table-m", { transform: T([-12, 0, 13]), mesh: { shape: "box", size: [1, 0.8, 1] } }); mk("mat", { transform: T([-12, 0.8, 13]) });
mk("mat-body", { transform: { pos: [0, 0, 0], q: [0, 0, 0, 1], scale: [1, 0.3, 1] }, mesh: { shape: "box", size: [0.5, 0.05, 0.5] }, parent: { to: "mat" } }, true);
const dm = W.call("delete", { id: "table-m" });
check("DL1 an object whose bottom part is thinner than 2 cm, on what was deleted, is set down too: its own part never holds it up", dm.ok && Math.abs(c("mat")?.transform.pos[1]) < 1e-3, JSON.stringify([dm.refused, c("mat")?.transform.pos]));
mk("table-t", { transform: T([-14, 0, 9]) }); mk("table-t-top", { transform: T([0, 0, 0]), mesh: { shape: "box", size: [1, 0.8, 1] }, parent: { to: "table-t" } }, true);
mk("cup-t", { transform: T([-14, 0.8, 9]), mesh: { shape: "box", size: [0.1, 0.1, 0.1] } });
const dpt = W.call("delete", { id: "table-t-top" });
check("DL2 a part deleted alone, its object staying: what stood on that part is set down, onto the ground", dpt.ok && !!c("table-t") && Math.abs(c("cup-t")?.transform.pos[1]) < 1e-3, JSON.stringify([dpt.refused, dpt.notes, c("cup-t")?.transform.pos]));
W.call("drop", { id: "tray-p" });
// put: a lantern whose origin is its handle, 0.4 m above its glass
mk("lantern2", { transform: T([-3, 0.4, 10]), grabbable: {} });
mk("lantern2-glass", { transform: T([0, -0.4, 0]), mesh: { shape: "box", size: [0.2, 0.3, 0.2] }, parent: { to: "lantern2" } }, true);
go([-2.7, 0, 10.4]); W.call("grab", { id: "lantern2" });
const pt = W.call("put", { id: "lantern2" });
check("put sets a thing down by its shape, wherever its origin is: the lantern's glass lands on the ground", pt.ok && Math.abs(W.call("measure", { id: "lantern2" }).bounds?.min[1]) < 1e-3,
  JSON.stringify([pt.refused, W.call("measure", { id: "lantern2" }).bounds]));
// grab's reach: the glass 1.36 m from the hand, the lantern's origin 1.77 m (range 1.5)
mk("lantern3", { transform: T([0, 2.4, 10]), grabbable: {} });
mk("lantern3-glass", { transform: T([0, -2.4, 0]), mesh: { shape: "box", size: [0.2, 0.3, 0.2] }, parent: { to: "lantern3" } }, true);
go([1.2, 0, 10]);
const g3 = W.call("grab", { id: "lantern3" });
check("grab reaches a thing by its shape: its glass is in reach, though its origin isn't", g3.ok, JSON.stringify(g3.refused ?? null));
if (g3.ok) W.call("drop", { id: "lantern3" });
// beside, against and near an object whose shape is all its parts' (the door's twin, its leaf 0.5 m along +X: x 3.5–4.5)
mk("door2", { transform: T([3.5, 0, 13]) });
mk("door2-leaf", { transform: T([0.5, 0, 0]), mesh: LEAF, parent: { to: "door2" } }, true);
for (const k of ["b-beside", "b-against", "b-near"]) mk(k, { transform: T([8, 0, 18]), mesh: { shape: "box", size: [0.2, 0.2, 0.2] } });
const bx = (id: string) => W.call("measure", { id }).bounds;
const overlapsDoor = (id: string) => { const a = bx(id), b = bx("door2"); return !!a && !!b && [0, 1, 2].every((i) => a.min[i] < b.max[i] - 1e-3 && b.min[i] < a.max[i] - 1e-3); };
const pb = W.call("place", { id: "b-beside", beside: "door2" }), pa = W.call("place", { id: "b-against", against: "door2" }), pn = W.call("place", { id: "b-near", near: "door2" });
const fromDoor = (id: string) => { const a = bx(id), b = bx("door2"); return a && b ? Math.hypot((a.min[0] + a.max[0] - b.min[0] - b.max[0]) / 2, (a.min[2] + a.max[2] - b.min[2] - b.max[2]) / 2) : 0; };
check("beside, against and near measure the object by its parts: each lands clear of the leaf, beside it, and near it by the leaf's size",
  pb.ok && pa.ok && pn.ok && !["b-beside", "b-against", "b-near"].some(overlapsDoor) && bx("b-beside")?.min[0] > 4.5 - 1e-3 && fromDoor("b-near") > 0.85,
  JSON.stringify([pb.refused, pa.refused, pn.refused, bx("b-beside"), bx("b-against"), bx("b-near")]));
// a cup riding a table whose origin moves, then whose part is reshaped
mk("table-p", { transform: T([7, 0, 10]), mesh: { shape: "box", size: [1, 0.8, 1] } });
mk("cup-p", { transform: T([0, 0.8, 0]), mesh: { shape: "box", size: [0.1, 0.1, 0.1] }, physics: { kind: "dynamic" }, parent: { to: "table-p" } });
const cupW = () => W.call("inspect", { id: "cup-p" }).world?.pos;
const so2 = W.send(OPm.setOrigin("table-p", c("table-p"), kidsOf("table-p"), [0.5, 0, 0]).request);
check("moving a table's origin leaves the cup riding it where it was, still its cargo", !!so2.ok && c("cup-p")?.parent?.to === "table-p" && near3(cupW(), [7, 0.8, 10]),
  JSON.stringify([so2.refused, so2.notes, c("cup-p")?.parent, cupW()]));
const tb = kidsOf("table-p").find(isPartRec)?.[0] as string;
W.call("set", { id: tb, component: "mesh", value: { shape: "box", size: [1, 1.2, 1] } });
check("reshaping the table's part reshapes the table: the cup is set down onto its new top", Math.abs(cupW()?.[1] - 1.2) < 1e-3 && c("cup-p")?.parent?.to === "table-p", JSON.stringify(cupW()));
// its name, after its model moved to a part
mk("box-n", { model: "crate", transform: T([10, 0, 10]) });
const nameOf = (id: string) => (W.call("look", { limit: 400 }).things ?? []).find((t: any) => t.id === id)?.name;
const n0 = nameOf("box-n");
W.send(OPm.setOrigin("box-n", c("box-n"), kidsOf("box-n"), [0.2, 0, 0]).request);
check("an object whose model moved to its part is still called by that model's name", !!n0 && n0 !== "box-n" && !c("box-n")?.model && nameOf("box-n") === n0, JSON.stringify([n0, nameOf("box-n")]));
// own-frame fields (componentspec frame): a ladder's climb route, its place, its grip
mk("ladder", { transform: T([13, 0, 10]), mesh: { shape: "box", size: [0.5, 3, 0.1] }, climb: { points: [[0, 0, 0.3], [0, 3, 0.3]] }, places: { foot: { at: [0, 0, 0.6] } }, grabbable: { grips: { rung: { pos: [0, 1, 0] } } } });
const inWorld = () => { const o = W.call("inspect", { id: "ladder" }).world.pos, L = c("ladder"); const w = (p: number[]) => p.map((v, i) => r6(v + o[i]));
  return JSON.stringify([L.climb.points.map(w), w(L.places.foot.at), w(L.grabbable.grips.rung.pos)]); };
const r6 = (v: number) => Math.round(v * 1e6) / 1e6;
const l0 = inWorld(); const sl = W.send(OPm.setOrigin("ladder", c("ladder"), kidsOf("ladder"), [0.25, 0, 0]).request);
check("its climb route, its places and its grips are in its own frame: they move with its origin, so they stay where they were", !!sl.ok && c("ladder").transform.pos[0] === 13.25 && inWorld() === l0, JSON.stringify([sl.refused, l0, inWorld()]));
// what set origin can't carry yet, each said plainly (the caller keeps a pivot)
const { originPlan } = await import("../../shared/protocol/objects.js");
const R0 = { transform: T([0, 0, 0]), mesh: LEAF };
const CANT: [string, any, any[], RegExp][] = [
  ["dynamic", { ...R0, physics: { kind: "dynamic" } }, [], /dynamic/], ["an orbit", { ...R0, motion: { type: "orbit" } }, [], /an orbit/],
  ["a path", { ...R0, motion: { type: "path" } }, [], /a path/], ["an opening part", { ...R0, openable: { part: "lid" } }, [], /a part of its model moves/],
  ["a part's motion", { ...R0, motion: { type: "spin", part: "fan" } }, [], /a part of its model moves/], ["a building", { ...R0, structure: {} }, [], /a building/],
  ["a home", { ...R0, home: { pos: [0, 0, 0] } }, [], /home position/], ["a socket on a part", R0, [["s", { transform: T([0, 0, 0]), socket: { name: "s", part: "arm" } }]], /a socket rides a part/],
  ["collider settings", { ...R0, collider: { enabled: false } }, [], /collider settings/], ["a zone", { ...R0, zone: { shape: "box", size: [1, 1, 1] } }, [], /its zone is centred/],
  ["a grip on a part", { ...R0, grabbable: { grips: { h: { pos: [0, 0, 0], part: "handle" } } } }, [], /a grip is held on a part/],
  ["a reaction on its sound", { ...R0, sound: { src: "bell.ogg" }, reactions: { ring: { kind: "play" } } }, [], /'ring' reaction uses its sound/],
  ["a reaction on its light", { ...R0, light: { kind: "point" }, reactions: { dim: { kind: "set", component: "light", field: "intensity", value: 0 } } }, [], /'dim' reaction uses its light/]];
const wrong = CANT.filter(([, rec, kids, re]) => !re.test(originPlan(rec, kids, [0.5, 0, 0]).refused ?? "")).map(([n]) => n);
check(`set origin refuses what it can't carry yet, and says why: ${CANT.map(([n]) => n).join(", ")}`, !wrong.length && !originPlan(R0, [], [0.5, 0, 0]).refused, JSON.stringify(wrong));
const fan = originPlan({ ...R0, model: "fan", "motion:blade": { type: "spin", axis: [0, 1, 0], degPerSec: 30, part: "blade" } }, [], [0.5, 0, 0]);
check("a model part's keyed motion (motion:<slot>) goes to the body part with the model it moves", !fan.refused && !!fan.body?.["motion:blade"] && fan.drop.includes("motion:blade"), JSON.stringify(fan));
const head = originPlan({ ...R0, model: "owl", "look-at:head": { target: [0, 0, 1] } }, [], [0.5, 0, 0]);
check("OP2 a keyed look-at (look-at:<slot>, one node of its model) goes to the body part with the model too", !head.refused && !!head.body?.["look-at:head"] && head.drop.includes("look-at:head"), JSON.stringify(head));
// a bell whose ring plays its sound: hung, its origin stays and a pivot is kept, so ring still plays
mk("bell", { transform: T([12, 0, -18]), mesh: { shape: "box", size: [0.3, 0.3, 0.3] }, sound: { src: "https://example.org/bell.ogg" }, reactions: { ring: { kind: "play" } } });
const hb2 = W.call("place", { id: "bell", hang: "beam", height: 0.5 });
const rang = W.call("use", { id: "bell", action: "ring" });
check("OP1 a bell whose ring plays its own sound, hung: its origin can't move (it says why) and a pivot is kept, so ring still plays", hb2.ok && !!c("bell")?.pivot && !!c("bell")?.sound && rang.ok && c("bell")?.sound?.playing === true
  && /'ring' reaction uses its sound/.test(JSON.stringify(hb2.notes ?? [])), JSON.stringify([hb2.refused, hb2.notes?.find((n: any) => n.hinge), rang.refused]));
// a static thing's collision shape in the physics engine
const { engineViewM } = await import("../../shared/protocol/sim-layer.js");
mk("crate-s", { transform: T([16, 0, 10]), mesh: { shape: "box", size: [1, 1, 1] }, physics: { kind: "static" } });
const engAt = () => Object.entries(engineViewM(st(), {}).entities).filter(([k]) => objectIn(st(), k) === "crate-s").map(([, v]: any) => v.pos);
const e0 = engAt(); W.send(OPm.setOrigin("crate-s", c("crate-s"), kidsOf("crate-s"), [0.5, 0, 0]).request);
check("a static thing keeps its collision shape where it was: its physics goes to the part with its mesh", e0.length === 1 && engAt().length === 1 && near3(engAt()[0], e0[0]), JSON.stringify([e0, engAt()]));
// the millimetre: an unturned thing at scale 2, and a turned one, each with its origin moved the same way six times
const creep = (id: string, tr: any) => { mk(id, { transform: tr, mesh: { shape: "box", size: [1, 2, 0.1] } }); const g0 = wpos(id);
  for (let k = 0; k < 6; k++) W.send(OPm.setOrigin(id, c(id), kidsOf(id), [0.3337, 0, 0.0411]).request);
  const g6 = wpos(id); return { at: c(id).transform.pos, moved: g0 && g6 ? Math.max(...[0, 1, 2].flatMap((i) => [Math.abs(g6.min[i] - g0.min[i]), Math.abs(g6.max[i] - g0.max[i])])) : null }; };
const flat2 = creep("gate2", { pos: [-8, 0, 12], q: [0, 0, 0, 1], scale: [2, 1, 1] }), turned = creep("gate4", { pos: [-8, 0, 17], q: [0, Math.sin(0.3), 0, Math.cos(0.3)], scale: [2, 1, 1] });
check("moving the origin again and again doesn't creep what it draws: not at all for an unturned thing at scale 2, under 0.3 mm a move for a turned one",
  flat2.moved !== null && flat2.moved < 1e-6 && turned.moved !== null && turned.moved < 1.8e-3 && [...flat2.at, ...turned.at].every((v: number) => Math.abs(v * 1000 - Math.round(v * 1000)) < 1e-6), JSON.stringify([flat2, turned]));

console.log("\nan origin change is undone whole or not at all");
W.call("set", { id: "@world", component: "roles:bob", value: { role: "builder" } });
mk("gate3", { transform: T([4, 0, 16]), label: "gate3", mesh: { shape: "box", size: [1, 2, 0.1] }, openable: {} });
mk("gate3-sign", { transform: T([0, 2.2, 0]), mesh: { shape: "box", size: [0.3, 0.2, 0.05] }, parent: { to: "gate3" } });
const sorted = (v: any): any => (Array.isArray(v) ? v.map(sorted) : v && typeof v === "object" ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, sorted(v[k])])) : v);
const fam3 = () => JSON.stringify(sorted(Object.fromEntries(Object.keys(st().entities).filter((k) => k === "gate3" || st().entities[k].c.parent?.to === "gate3").map((k) => [k, st().entities[k].c]))));
const s0 = fam3(); const o3 = W.send(OPm.setOrigin("gate3", c("gate3"), kidsOf("gate3"), [-0.5, 0, 0]).request);
const u3 = W.call("undo", {});
check("control: undone with nobody in between, it comes back exactly: one record, its part gone", !!o3.ok && u3.ok && fam3() === s0, JSON.stringify([o3.refused, u3.refused]));
const o4 = W.send(OPm.setOrigin("gate3", c("gate3"), kidsOf("gate3"), [-0.5, 0, 0]).request);
W.call("set", { id: "gate3", component: "transform", value: { ...c("gate3").transform, pos: [7, 0, 16] } }, "bob");
const s4 = fam3(); const u4 = W.call("undo", {});
check("after bob moved the gate, undoing its origin change is refused, saying who changed what, and nothing is written",
  !!o4.ok && !u4.ok && u4.refused?.code === "conflict" && /gate3's origin/.test(u4.refused.reason) && /bob/.test(u4.refused.reason) && /gate3's transform/.test(u4.refused.reason) && fam3() === s4,
  JSON.stringify(u4.refused ?? u4));
const lab = W.call("set", { id: "gate3", component: "description", value: "a gate" });
const since = { seq: o4.act, head: W.world().headAt(o4.act) };
const rb = W.call("undo", { actor: W.owner, since });
const skip = (rb.notes ?? []).flatMap((n: any) => n.skipped ?? []).find((x: any) => x.act === o4.act);
check("a rollback leaves the origin change whole, says why, and rolls back the rest", rb.ok && !!lab.ok && c("gate3")?.description === undefined && fam3() !== s0 && kidsOf("gate3").some(isPartRec) && skip?.by === "bob" && /origin/.test(skip?.why ?? ""),
  JSON.stringify([rb.refused, rb.notes, c("gate3")?.description]));

mk("gate5", { transform: T([4, 0, 19]), label: "gate5", mesh: { shape: "box", size: [1, 2, 0.1] } });
const o5 = W.send(OPm.setOrigin("gate5", c("gate5"), kidsOf("gate5"), [-0.5, 0, 0]).request);
W.call("create", { id: "crate-b", components: { transform: T([4.8, 0, 19]), mesh: { shape: "box", size: [0.4, 0.4, 0.4] } } }, "bob");
const u5 = W.call("undo", { act: o5.act });
check("UN1 an origin change is undone when bob has set a crate down just clear of the gate: its root and its part go back together, so nothing lands on the crate",
  !!o5.ok && u5.ok && Math.abs(c("gate5")?.transform.pos[0] - 4) < 1e-6 && !!c("gate5")?.mesh, JSON.stringify([o5.refused, u5.refused ?? u5.notes]));

// main's undo (any batch that makes a parent and moves things under it): each moved thing's own parent comes back once
mk("table-u", { transform: T([-16, 0, 16]), mesh: { shape: "box", size: [1, 0.8, 1] } });
mk("cup-u1", { transform: T([0.2, 0.8, 0]), mesh: { shape: "box", size: [0.1, 0.1, 0.1] }, parent: { to: "table-u" } });
mk("cup-u2", { transform: T([-0.2, 0.8, 0]), mesh: { shape: "box", size: [0.1, 0.1, 0.1] }, parent: { to: "table-u" } });
mk("free-u", { transform: T([-14, 0, 16]), mesh: { shape: "box", size: [0.2, 0.2, 0.2] } });
const bu = W.call("batch", { requests: [{ verb: "create", args: { id: "$tray", components: { transform: T([0, 0.8, 0]), parent: { to: "table-u" } } } },
  { verb: "set", args: { id: "cup-u1", component: "parent", value: { to: "$tray" } } }, { verb: "set", args: { id: "cup-u2", component: "parent", value: { to: "$tray" } } }] });
const ub = W.call("undo", {});
const bu2 = W.call("batch", { requests: [{ verb: "create", args: { id: "$box", components: { transform: T([-14, 0, 16]) } } }, { verb: "set", args: { id: "free-u", component: "parent", value: { to: "$box" } } }] });
const ub2 = W.call("undo", {});
check("UN2 undoing a batch that made a parent and moved things under it puts each back once: cups that shared a table are on it again, and a thing that had no parent has none",
  bu.ok && ub.ok && c("cup-u1")?.parent?.to === "table-u" && c("cup-u2")?.parent?.to === "table-u" && bu2.ok && ub2.ok && c("free-u")?.parent === undefined,
  JSON.stringify([ub.refused, ub2.refused, c("cup-u1")?.parent, c("free-u")?.parent]));

// the whole undo is tried at once: a part is read beside its restored root, a child object under its root's restored origin
const doorAt = (id: string, x: number) => { mk(id, { transform: T([x, 0, -40]), label: id }); mk(`${id}-leaf`, { transform: T([0.5, 0, 0]), mesh: LEAF, parent: { to: id } }, true); };
doorAt("door-ua", 40); doorAt("door-ub", 44);
const dA = W.call("delete", { id: "door-ua" });
W.call("create", { id: "box-ua", components: { transform: T([0.5, 0, 0]), mesh: { shape: "box", size: [0.4, 0.4, 0.4] } } }, "bob");   // where the leaf would be with no door to hang on
const uA = W.call("undo", { act: dA.act });
const dB = W.call("delete", { id: "door-ub" });
W.call("create", { id: "box-ub", components: { transform: T([44.5, 0, -40]), mesh: { shape: "box", size: [0.4, 0.4, 0.4] } } }, "bob");   // where the leaf stood
const uB = W.call("undo", { act: dB.act });
check("UN3 undoing the delete of a door with a leaf reads the leaf beside its door: a box bob set 40 m off doesn't stop it, and a box where the leaf stood sets the door and its leaf aside together (no door comes back without its leaf)",
  !!dA.ok && uA.ok && !!c("door-ua") && c("door-ua-leaf")?.parent?.to === "door-ua" && !!dB.ok && !c("door-ub") && !c("door-ub-leaf"),
  JSON.stringify([uA.refused ?? uA.notes, uB.refused ?? uB.notes, !!c("door-ub"), !!c("door-ub-leaf")]));
mk("gate6", { transform: T([4, 0, 25]), label: "gate6", mesh: { shape: "box", size: [1, 2, 0.1] }, openable: {} });
mk("gate6-sign", { transform: T([0, 2.2, 0]), mesh: { shape: "box", size: [0.3, 0.2, 0.05] }, parent: { to: "gate6" } });   // an object of its own, riding the gate
const o6 = W.send(OPm.setOrigin("gate6", c("gate6"), kidsOf("gate6"), [-0.5, 0, 0]).request);
W.call("create", { id: "box-u6", components: { transform: T([3.5, 2.2, 25]), mesh: { shape: "box", size: [0.2, 0.2, 0.2] } } }, "bob");   // 25 cm clear of the sign, above the gate
const u6 = W.call("undo", { act: o6.act });
check("UN4 undoing an origin change reads a child object under its root's restored origin: a box bob set just clear of the gate's sign doesn't stop it",
  !!o6.ok && u6.ok && Math.abs(c("gate6")?.transform.pos[0] - 4) < 1e-6 && Math.abs(c("gate6-sign")?.transform.pos[0]) < 1e-6, JSON.stringify([o6.refused, u6.refused ?? u6.notes, c("gate6")?.transform.pos, c("gate6-sign")?.transform.pos]));

// what goes back with a thing is never what it lands on: its own parts and root, and a child object carried along
const undoAfterLabel = (move: () => any, labelled: string) => { const m = move(); W.call("set", { id: labelled, component: "label", value: "oak" }, "bob"); const u = W.call("undo", { act: m.act }); return { moved: !!m.ok, ok: !!u.ok, why: u.refused ?? null }; };
doorAt("door-ma", 48); doorAt("door-mb", 52); doorAt("door-mc", 56);
const mA = undoAfterLabel(() => W.call("set", { id: "door-ma", component: "transform", value: T([48, 0, -36]) }), "door-ma-leaf");   // the root moved, a part renamed
const mB = undoAfterLabel(() => W.send(OPm.setOrigin("door-mb", c("door-mb"), kidsOf("door-mb"), [-0.5, 0, 0]).request), "door-mb");   // an origin change, the root renamed
const mC = undoAfterLabel(() => W.call("set", { id: "door-mc-leaf", component: "transform", value: T([0.5, 0, 1]) }), "door-mc");   // a part moved alone, its root renamed
mk("post", { transform: T([60, 0, -40]), mesh: { shape: "box", size: [0.2, 2, 0.2] } });
mk("post-sign", { transform: T([0, 1.5, 0.05]), mesh: { shape: "box", size: [0.4, 0.2, 0.2] }, parent: { to: "post" } });   // its own object, bolted half into the post
const mD = undoAfterLabel(() => W.call("set", { id: "post", component: "transform", value: T([60, 0, -36]) }), "post-sign");   // the post moved, the sign it carries renamed
check("UN5 an undo never lands a thing on what goes back with it: a door moved with its leaf since renamed, an origin change with the door renamed, a leaf moved alone with its door renamed, and a post moved with the sign bolted into it renamed are each undone",
  [mA, mB, mC, mD].every((r) => r.moved && r.ok) && Math.abs(c("door-ma")?.transform.pos[2] + 40) < 1e-6 && Math.abs(c("post")?.transform.pos[2] + 40) < 1e-6,
  JSON.stringify([mA, mB, mC, mD]));

// a hit is a different object the undo newly puts into this one; what is set aside together is what goes back together
const box = (sz: number[]) => ({ shape: "box", size: sz });
const undoneAfter = (m: any, labelled: string) => { W.call("set", { id: labelled, component: "label", value: "oak" }, "bob"); const u = W.call("undo", { act: m.act }); return m.ok && u.ok ? "ok" : `refused ${u.refused?.code ?? JSON.stringify(m.refused)}`; };
const postAt = (p: string, x: number, under: "arm" | "bracket" | "hook") => { mk(p, { transform: T([x, 0, -60]), mesh: box([0.2, 2, 0.2]) });
  if (under === "arm") mk(`${p}-arm`, { transform: T([0.3, 1.5, 0]), mesh: box([0.6, 0.1, 0.1]), parent: { to: p } }, true);
  if (under === "bracket") mk(`${p}-bracket`, { transform: T([0, 1.5, 0]), parent: { to: p } });   // an object of its own, between
  if (under === "hook") W.call("create", { id: `${p}-hook`, part: true, components: { parent: { to: p }, transform: T([0, 1.5, 0]), socket: { name: "hook" } } });
  mk(`${p}-sign`, { transform: T([0, 0, 0.05]), mesh: box([0.4, 0.2, 0.2]), parent: { to: `${p}-${under}` } }); };   // its own object, sunk into what carries it
postAt("pa", 70, "arm"); postAt("pb", 74, "arm"); postAt("pc", 78, "bracket"); postAt("pd", 82, "hook");
const nA = undoneAfter(W.call("set", { id: "pa", component: "transform", value: T([70, 0, -56]) }), "pa-sign");
const nB = undoneAfter(W.call("set", { id: "pb-arm", component: "transform", value: T([0.3, 1.0, 0]) }), "pb-sign");
const nC = undoneAfter(W.call("set", { id: "pc", component: "transform", value: T([78, 0, -56]) }), "pc-sign");
const nD = undoneAfter(W.call("set", { id: "pd", component: "transform", value: T([82, 0, -56]) }), "pd-sign");
check("UN7 a sign carried below what an undo moves is never what it lands on, however it hangs: on the moved post's arm, on an arm moved alone, under an object between, under a socket",
  [nA, nB, nC, nD].every((r) => r === "ok"), JSON.stringify({ nA, nB, nC, nD }));
mk("house", { transform: T([90, 0, -60]), mesh: box([4, 0.1, 4]) }); mk("house-chair", { transform: T([1, 0.5, 0]), mesh: box([0.5, 0.8, 0.5]), parent: { to: "house" } });
const hm = W.call("batch", { requests: [{ verb: "set", args: { id: "house", component: "transform", value: T([90, 0, -52]) } }, { verb: "set", args: { id: "house-chair", component: "transform", value: T([-1, 0.5, 0]) } }] });
const hc = W.call("create", { id: "house-cup", components: { transform: T([1, 0.5, 0]), mesh: box([0.2, 0.2, 0.2]), parent: { to: "house" } } }, "bob");   // in the house, where the chair goes back
const hu = W.call("undo", { act: hm.act });
check("UN8 a house and the chair in it moved in one act, and bob's cup set in the house where the chair goes back: the chair would land on the cup, so neither comes back and the chair doesn't land on the cup",
  !!hm.ok && !!hc.ok && !hu.ok && hu.refused?.code === "conflict" && Math.abs(c("house")?.transform.pos[2] + 52) < 1e-6 && Math.abs(c("house-chair")?.transform.pos[0] + 1) < 1e-6,
  JSON.stringify([hm.refused, hc.refused, hu.refused ?? hu.notes]));
// an origin change creeps what it carries by under a millimetre: a child sunk about 2 cm into its root (either side of the
// hit bar) still reads as already there, so the undo goes through
// where (the creep rounds world positions to the millimetre) and how deep: three that a 2 cm "already" bar refused
const grazes = ([[260, 200, 0, 0.0201], [278, 200, 0, 0.0205], [254, 206, 0.3, 0.0199]] as const).map(([x, z, turn, d], i) => { const p = `graze${i}`;
  mk(p, { transform: { pos: [x, 0, z], q: [0, Math.sin(turn / 2), 0, Math.cos(turn / 2)], scale: [1, 1, 1] }, mesh: box([0.2, 2, 0.2]) });
  mk(`${p}-c`, { transform: T([0.3 - d, 1, 0]), mesh: box([0.4, 0.2, 0.2]), parent: { to: p } });
  return { p, d, turn, r: undoneAfter(W.send(OPm.setOrigin(p, c(p), kidsOf(p), [0.3337, 0, 0.0411]).request), `${p}-c`) }; });
check("UN6 an origin change undone after bob renamed a child grazing its root: the child, sunk 2 cm either side of the bar, is already touching, not landed on, every time",
  grazes.every((g) => g.r === "ok"), JSON.stringify(grazes.filter((g) => g.r !== "ok")));

// an act that hung an unparented thing: undoing it takes the parent off, which moves the thing, so it is tried for what it
// lands on like any move, and set aside with its transform
const vaseAt = (id: string, pos: number[]) => W.call("create", { id, components: { transform: T(pos), mesh: box([0.4, 0.4, 0.4]) } }, "bob");
const wAt = (id: string) => { const m = W.call("measure", { id }); return m.ok ? m.bounds.min.map((v: number, i: number) => (v + m.bounds.max[i]) / 2) : null; };
mk("host9", { transform: T([120, 0, -70]), mesh: box([1, 0.8, 1]) }); mk("cup9", { transform: T([110, 0, -70]), mesh: box([0.4, 0.4, 0.4]) });
const h9 = W.call("batch", { requests: [{ verb: "set", args: { id: "cup9", component: "parent", value: { to: "host9" } } }, { verb: "set", args: { id: "cup9", component: "transform", value: T([0, 1, 0]) } }] });
const v9 = vaseAt("vase9", [110, 0, -70]); const at9 = wAt("cup9"); const u9 = W.call("undo", { act: h9.act });
mk("free9", { transform: T([130, 0, -70]), mesh: box([0.4, 0.4, 0.4]) });   // hung under a box the same act makes
const b9 = W.call("batch", { requests: [{ verb: "create", args: { id: "$box", components: { transform: T([140, 0, -70]) } } }, { verb: "set", args: { id: "free9", component: "parent", value: { to: "$box" } } },
  { verb: "set", args: { id: "free9", component: "transform", value: T([0, 1, 0]) } }] });
const bv9 = vaseAt("vase9b", [130, 0, -70]); const atB = wAt("free9"); const ub9 = W.call("undo", { act: b9.act });
const near3b = (a: any, b: any) => !!a && !!b && a.every((v: number, i: number) => Math.abs(v - b[i]) < 1e-3);
check("UN9 undoing a hang of an unparented thing, with bob's vase where it stood: onto a table, refused and left hanging there (the parent isn't taken off without its transform); onto a box the same act made, the box goes and the thing stays where it stands",
  !!h9.ok && !!v9.ok && !u9.ok && u9.refused?.code === "conflict" && c("cup9")?.parent?.to === "host9" && near3b(wAt("cup9"), at9)
  && !!b9.ok && !!bv9.ok && ub9.ok && c("free9")?.parent === undefined && near3b(wAt("free9"), atB),
  JSON.stringify({ u9: u9.refused?.code ?? "ok", cup9: [c("cup9")?.parent, wAt("cup9"), at9], ub9: ub9.refused?.code ?? "ok", free9: [c("free9")?.parent, wAt("free9"), atB] }));
// renaming a child isn't moving it: an act that moved an object and renamed its child is undone, the root moved back and
// the label bob changed since left as his
mk("house10", { transform: T([160, 0, -70]), mesh: box([2, 0.1, 2]) }); mk("house10-chair", { transform: T([0.5, 0.5, 0]), mesh: box([0.5, 0.8, 0.5]), parent: { to: "house10" } });
const m10 = W.call("batch", { requests: [{ verb: "set", args: { id: "house10", component: "transform", value: T([160, 0, -64]) } }, { verb: "set", args: { id: "house10-chair", component: "label", value: "oak" } }] });
W.call("set", { id: "house10-chair", component: "label", value: "pine" }, "bob"); const u10 = W.call("undo", { act: m10.act });
mk("house11", { transform: T([170, 0, -70]), mesh: box([2, 0.1, 2]) }); mk("house11-chair", { transform: T([0.5, 0.5, 0]), mesh: box([0.5, 0.8, 0.5]), parent: { to: "house11" } });
const m11 = W.call("batch", { requests: [{ verb: "set", args: { id: "house11", component: "transform", value: T([170, 0, -64]) } }, { verb: "set", args: { id: "house11-chair", component: "transform", value: T([-0.5, 0.5, 0]) } },
  { verb: "set", args: { id: "house11", component: "label", value: "oak" } }] });   // moved with its chair, and renamed
W.call("set", { id: "house11", component: "label", value: "pine" }, "bob"); const u11 = W.call("undo", { act: m11.act });
mk("house12", { transform: T([180, 0, -70]), mesh: box([2, 0.1, 2]) }); mk("house12-chair", { transform: T([0.5, 0.5, 0]), mesh: box([0.5, 0.8, 0.5]), parent: { to: "house12" } });
const m12 = W.call("batch", { requests: [{ verb: "set", args: { id: "house12", component: "transform", value: T([180, 0, -64]) } }, { verb: "set", args: { id: "house12-chair", component: "label", value: "oak" } }] });
W.call("set", { id: "house12", component: "transform", value: T([180, 0, -58]) }, "bob"); const u12 = W.call("undo", { act: m12.act });   // bob moved the house since
check("UN10 a rename isn't a move: an act that moved a house and renamed its chair, or moved it with its chair and renamed the house, each renamed again by bob, is undone, the house and chair back and bob's name kept, said so; and one bob has moved the house since gives the chair its old name back, the house where bob put it",
  !!m10.ok && u10.ok && Math.abs(c("house10")?.transform.pos[2] + 70) < 1e-6 && c("house10-chair")?.label === "pine" && (u10.notes ?? []).some((n: any) => (n.skipped ?? []).some((x: any) => x.id === "house10-chair" && x.component === "label"))
  && !!m11.ok && u11.ok && Math.abs(c("house11")?.transform.pos[2] + 70) < 1e-6 && Math.abs(c("house11-chair")?.transform.pos[0] - 0.5) < 1e-6 && c("house11")?.label === "pine"
  && !!m12.ok && u12.ok && c("house12-chair")?.label === undefined && Math.abs(c("house12")?.transform.pos[2] + 58) < 1e-6,
  JSON.stringify([m10.refused, u10.refused ?? u10.notes, m11.refused, u11.refused ?? u11.notes, m12.refused, u12.refused ?? u12.notes, c("house12-chair")?.label]));

// what an origin change carries (objects.js originCoupled: what it moves to the body part, what it shifts in the thing's
// frame) can't be left behind: bob's later mesh or places on the door make the undo whole or nothing
const originThen = (id: string, x: number, comps: any, edit: [string, any]) => { mk(id, { transform: T([x, 0, -80]), ...comps });
  const o = W.send(OPm.setOrigin(id, c(id), kidsOf(id), [-0.5, 0, 0]).request); const was = c(id)?.transform.pos[0];
  W.call("set", { id, component: edit[0], value: edit[1] }, "bob"); const u = W.call("undo", { act: o.act });
  const body = kidsOf(id).find(([, kc]: any) => kc["object-root"] === undefined && kc.mesh);
  return { moved: !!o.ok, undone: !!u.ok, code: u.refused?.code ?? null, body: !!body, stays: Math.abs(c(id)?.transform.pos[0] - was) < 1e-6 }; };
const oMesh = originThen("door11", 190, { mesh: box([1, 2, 0.1]) }, ["mesh", box([0.1, 0.1, 0.1])]);
const oPlaces = originThen("door11b", 194, { mesh: box([1, 2, 0.1]), places: { front: { at: [0, 0, 1] } } }, ["places", { front: { at: [0.5, 0, 1.2] } }]);
const { originCoupled } = await import("../../shared/protocol/objects.js");
const richPlan = originPlan({ transform: T([0, 0, 0]), mesh: box([1, 1, 1]), material: { color: "#fff" }, light: { kind: "point" }, pivot: { pos: [0, 0, 0] }, label: "x",
  places: { front: { at: [0, 0, 1] } }, grabbable: { grips: { h: { pos: [0, 1, 0] } } }, climb: { points: [[0, 0, 0], [0, 1, 0]] } }, [["k", { transform: T([1, 0, 0]), station: { exit: [0, 0, 1] }, label: "k" }]], [0.25, 0, 0]);
const uncoupled = richPlan.refused ? [richPlan.refused] : [...richPlan.drop.filter((k: string) => !originCoupled(k)), ...richPlan.comps.map(([k]: any) => k).filter((k: string) => !originCoupled(k)),
  ...richPlan.kidComps.map(([, k]: any) => k).filter((k: string) => !originCoupled(k, true)), ...["label"].filter((k) => originCoupled(k) || originCoupled(k, true))];
check("UN11a everything an origin change writes off its thing or shifts in its children is origin-coupled (objects.js originCoupled, from originPlan's tables), and a label isn't",
  !richPlan.refused && richPlan.drop.length >= 4 && richPlan.comps.length >= 3 && richPlan.kidComps.length >= 1 && uncoupled.length === 0, JSON.stringify([uncoupled, richPlan.drop, richPlan.comps?.map(([k]: any) => k), richPlan.kidComps?.map(([, k]: any) => k)]));
check("UN11 an origin change bob has built on since (a mesh on the door where its origin now is, or its places in the new frame) isn't half undone: refused, its body part kept, the origin where it is",
  [oMesh, oPlaces].every((r) => r.moved && !r.undone && r.code === "conflict" && r.body && r.stays), JSON.stringify({ oMesh, oPlaces }));
// a whole delete puts nothing anywhere: undoing the act that made a box lets go of what hangs under it in place, and that
// letting go never ties two things into one family (lamp2 goes back though lamp1 can't)
mk("tray12", { transform: T([20, 0, -100]), mesh: box([0.4, 0.4, 0.4]) });
mk("lamp12a", { transform: T([-30, 0, 40]), mesh: box([0.4, 0.4, 0.4]) }); mk("lamp12b", { transform: T([-25, 0, 40]), mesh: box([0.4, 0.4, 0.4]) });
const a12 = W.call("batch", { requests: [{ verb: "create", args: { id: "$box", components: { transform: T([10, 0, -100]) } } },
  { verb: "set", args: { id: "lamp12a", component: "transform", value: T([-30, 0, 42]) } }, { verb: "set", args: { id: "lamp12b", component: "transform", value: T([-25, 0, 42]) } }] });
const box12 = a12.ids?.$box;
const p12 = W.call("batch", { requests: [{ verb: "set", args: { id: "tray12", component: "parent", value: { to: box12 } } },
  { verb: "set", args: { id: "lamp12a", component: "parent", value: { to: "tray12" } } }, { verb: "set", args: { id: "lamp12b", component: "parent", value: { to: "tray12" } } }] });
const v12 = W.call("create", { id: "vase12", components: { transform: T([-10, 0, -60]), mesh: box([0.4, 0.4, 0.4]) } }, "bob");   // where lamp12a's old place lands, under the tray
const u12b = W.call("undo", { act: a12.act });
const skip12 = (u12b.notes ?? []).flatMap((n: any) => n.skipped ?? []).map((x: any) => x.id);
check("UN12 undoing the act that made a box and moved two lamps, since hung on a tray on that box, with bob's vase where one lamp goes back: that lamp is set aside, the other goes back",
  !!a12.ok && !!p12.ok && !!v12.ok && u12b.ok && skip12.includes("lamp12a") && !skip12.includes("lamp12b") && JSON.stringify(c("lamp12b")?.transform.pos) === "[-25,0,40]" && !c(box12),
  JSON.stringify([u12b.refused ?? u12b.notes, c("lamp12b")?.transform.pos]));

console.log("\na world founded without object roots (features.js OBJECT_ROOTS) works as it always has");
const W0 = scratchWorld("objroot-plain", { requires: [] });   // requires: [] founds without the engine's defaults
const st0 = () => W0.state(), c0 = (id: string) => st0().entities[id]?.c;
const mk0 = (id: string, components: any) => { const r = W0.call("create", { id, components }); if (!r.ok) throw new Error(`create ${id}: ${JSON.stringify(r.refused)}`); return r; };
mk0("beam", { transform: T([0, 2.5, 0]), mesh: { shape: "box", size: [2, 0.2, 0.2] } });
mk0("seat", { transform: T([5, 0, 5]), mesh: { shape: "box", size: [0.6, 0.05, 0.3] } });
const h0 = W0.call("place", { id: "seat", hang: "beam", height: 0.5 });
check("there, what is made has no root, and a hang writes a pivot at the hinge and makes no part, as before", h0.ok && Array.isArray(c0("seat")?.pivot?.pos) && !!c0("seat")?.mesh && !Object.values(st0().entities).some((e: any) => e.c["object-root"] !== undefined) && Object.keys(st0().entities).length === 4,   // @world, the founded key light, beam, seat
  JSON.stringify([h0.refused, c0("seat")?.pivot]));
const p0 = W0.call("set", { id: "beam", component: "object-root", value: {} });
const { OBJECT_ROOTS } = await import("../../shared/protocol/features.js");
check("a root written there is refused, saying the world was made before object roots, and nothing is written", !p0.ok && p0.refused?.code === "unsupported-feature" && p0.refused.reason === "This world was made before objects had roots, so nothing in it can be marked as the root of an object." && p0.refused.features?.includes(OBJECT_ROOTS) && c0("beam")?.["object-root"] === undefined,
  JSON.stringify(p0.refused));
mk0("lid", { transform: T([-5, 0, 5]), mesh: { shape: "box", size: [0.6, 0.05, 0.3] }, openable: {} });
const ed0 = editOps(W0.view().entities.lid, "lid", { "openable.hingeL": true }, { world: W0.view().entities, box: [[-0.3, 0, -0.15], [0.3, 0.05, 0.15]], objects: false });
check("the Inspector's hinge button there writes a pivot, not an origin change", !ed0.errors?.length && JSON.stringify(ed0.ops).includes('"pivot"') && !JSON.stringify(ed0.ops).includes('"create"'), JSON.stringify(ed0));

console.log("\na part belongs to the object it joins, so joining one is an edit of that object (as a socket is of its host)");
const Wr = scratchWorld("objroot-rights");
Wr.call("set", { id: "@world", component: "role-defs", value: { builder: { can: { editOthers: false } } } });
Wr.call("set", { id: "@world", component: "roles:bob", value: { role: "builder" } });
Wr.call("create", { id: "gate", components: { transform: T([0, 0, 0]), label: "gate", openable: {} } });
Wr.call("create", { id: "slat", components: { transform: T([3, 0, 0]), mesh: LEAF } }, "bob");
Wr.call("delete", { id: "slat", component: "object-root" }, "bob");   // on its own it is still its own object: nothing above it has a root
const pj = Wr.call("set", { id: "slat", component: "parent", value: { to: "gate" } }, "bob");
const pc = Wr.call("create", { id: "slat2", part: true, components: { transform: T([0.5, 0, 0]), mesh: LEAF, parent: { to: "gate" } } }, "bob");
const cg = Wr.call("create", { id: "parcel", components: { transform: T([0, 1, 0]), mesh: { shape: "box", size: [0.2, 0.2, 0.2] }, parent: { to: "gate" } } }, "bob");
check("PR1 a builder without editOthers can't make a thing of their own a part of another's object, by a move or a create; an object of its own riding it is unchanged",
  !pj.ok && pj.refused?.code === "rights" && /editOthers/.test(pj.refused.reason) && /a part belongs to its object/.test(pj.refused.reason) && !pc.ok && pc.refused?.code === "rights"
  && Wr.state().entities.slat.c.parent === undefined && !Wr.state().entities.slat2 && !!cg.ok, JSON.stringify([pj.refused, pc.refused, cg.refused]));
Wr.call("set", { id: "gate", component: "lock", value: true });
Wr.call("create", { id: "slat3", part: true, components: { transform: T([6, 0, 0]), mesh: LEAF } });
const pl = Wr.call("set", { id: "slat3", component: "parent", value: { to: "gate" } });
check("PR2 joining a locked object as a part is held by its lock, even for its owner", !pl.ok && pl.refused?.code === "locked" && Wr.state().entities.slat3.c.parent === undefined, JSON.stringify(pl.refused));

console.log("\na socket is never a root, and never a part: use {id: socket} takes that seat");
mk("bench", { transform: T([15, 0, -15]), mesh: { shape: "box", size: [1.2, 0.45, 0.4] } });
const seatIn = (id: string, x: number, part = false) => W.call("create", { id, ...(part ? { part: true } : {}), components: { parent: { to: "bench" }, transform: T([x, 0.45, 0]), socket: { name: id }, station: { action: "sit" } } });
seatIn("bench-l", -0.3, true); seatIn("bench-r", 0.3, true);   // made as a translated world's are: no root of their own
seatIn("bench-m", 0);
W.call("arrive", {}); W.call("move", { to: [15, 0, -14.2], teleport: true });
const satR = W.call("use", { id: "bench-r", action: "sit" });
check("SK1 a socket made by create carries no root, and a socket answers for itself: the bench's right seat, asked for, is the one sat on", c("bench-m")?.["object-root"] === undefined && objectIn(st(), "bench-r") === "bench-r" && satR.ok && satR.attach?.to === "bench-r",
  JSON.stringify([c("bench-m")?.["object-root"], objectIn(st(), "bench-r"), satR.refused ?? satR.attach ?? satR.notes]));
mk("trunk", { transform: T([12, 0, -15]), mesh: { shape: "box", size: [1, 0.5, 0.5] }, openable: {}, reactions: { open: { kind: "toggle" } } });
W.call("create", { id: "trunk-seat", part: true, components: { parent: { to: "trunk" }, transform: T([0, 0.5, 0]), socket: { name: "lid" }, station: { action: "sit" } } });
W.call("move", { to: [12, 0, -14.4], teleport: true });
const satT = W.call("use", { id: "trunk-seat" });
check("SK2 use on a trunk's seat with no action sits on that seat: it isn't sent to the trunk, which also opens and would ask which", satT.ok && satT.attach?.to === "trunk-seat", JSON.stringify(satT.refused ?? satT.attach));
W.call("leave", {});
// one rule for both directions (objects.js rootOf, partsOf read off it): what hangs under a socket is not a part of the
// object the socket hangs on, and a thing given a socket after it was made a root stops being one
mk("rack", { transform: T([18, 0, -15]), mesh: { shape: "box", size: [1, 1.5, 0.3] } });
W.call("create", { id: "rack-hook", part: true, components: { parent: { to: "rack" }, transform: T([0, 1.2, 0.2]), socket: { name: "hook" } } });
mk("rack-tag", { transform: T([0, -0.1, 0]), mesh: { shape: "box", size: [0.1, 0.1, 0.05] }, parent: { to: "rack-hook" } }, true);
mk("peg", { transform: T([0.4, 1.2, 0.2]), mesh: { shape: "box", size: [0.05, 0.05, 0.1] }, parent: { to: "rack" } });   // made an object (its root)
mk("peg-tag", { transform: T([0, -0.1, 0]), mesh: { shape: "box", size: [0.1, 0.1, 0.05] }, parent: { to: "peg" } }, true);
const sockPeg = W.call("set", { id: "peg", component: "socket", value: { name: "peg" } });
const { partsOf, rootOf } = await import("../../shared/protocol/objects.js");
const recS = (k: string) => st().entities[k]?.c, kidsS = (k: string) => Object.keys(st().entities).filter((x) => st().entities[x].c.parent?.to === k);
const ids = Object.keys(st().entities);
const disagree = ids.flatMap((y) => { const ps = new Set(partsOf(recS, kidsS, y)); return ids.filter((x) => ps.has(x) !== (rootOf(recS, x) === y && x !== y)).map((x) => [x, y]); });
check("SK3 a socket stops the climb both ways: a part hung under the rack's hook is its own object, not the rack's (and the rack's parts don't count it); a thing given a socket after it was made stops being a root, so its part is its own too; and x is a part of y exactly when y is x's object, for every pair",
  !!sockPeg.ok && objectIn(st(), "rack-tag") === "rack-tag" && !partsOf(recS, kidsS, "rack").includes("rack-tag") && objectIn(st(), "peg") === "peg" && objectIn(st(), "peg-tag") === "peg-tag" && partsOf(recS, kidsS, "peg").length === 0 && disagree.length === 0,
  JSON.stringify([sockPeg.refused, objectIn(st(), "rack-tag"), objectIn(st(), "peg-tag"), partsOf(recS, kidsS, "peg"), disagree.slice(0, 6)]));

const { MEMBERSHIP } = await import("../../shared/protocol/objects.js");
const readKeys = new Set<string>(); const spy = (c: any) => new Proxy(c, { get: (t, k) => { if (typeof k === "string") readKeys.add(k); return t[k]; } });
rootOf((k: string) => spy(k === "a" ? { parent: { to: "b" } } : { parent: { to: "c" } }), "a");   // a climb that never stops reads every key that could stop it
check("SK5 the components a live change re-reads membership on (objects.js MEMBERSHIP: the browser's colliders, an agent's ground) are exactly what rootOf reads besides parent",
  JSON.stringify([...readKeys].filter((k) => k !== "parent").sort()) === JSON.stringify([...MEMBERSHIP].sort()), JSON.stringify([[...readKeys], MEMBERSHIP]));
// what an undo sets aside together (objects.js movedWith), over every small tree: four things, each a root, a socket or
// neither, under any earlier one or none, with any of them moved. The key is its own key, and a thing shares it with the
// highest thing moved at or above it
const { movedWith } = await import("../../shared/protocol/objects.js");
const ukBad: any[] = []; let ukN = 0;
const nodes = ["a", "b", "c", "d"];
for (let pc = 0; pc < 24; pc++) { const par = [null, ...[1, 2, 3].map((i, j) => { const r = Math.floor(pc / [1, 2, 6][j]) % (i + 1); return r === i ? null : nodes[r]; })];
  for (let fc = 0; fc < 81; fc++) { const rec0: any = {}; nodes.forEach((k, i) => { const f = Math.floor(fc / 3 ** i) % 3;
      rec0[k] = { ...(par[i] ? { parent: { to: par[i] } } : {}), ...(f === 1 ? { "object-root": {} } : f === 2 ? { socket: { name: k } } : {}) }; });
    const rec = (k: string) => rec0[k];
    for (let mc = 0; mc < 16; mc++) { const moved = new Set(nodes.filter((_, i) => mc & (1 << i))); ukN++;
      for (const k of nodes) { const f = movedWith(rec, moved, k); let top: string | null = null;
        for (let at: string | undefined = k, n = 0; at && n < 8; at = rec0[at]?.parent?.to, n++) if (moved.has(at)) top = at;
        if (movedWith(rec, moved, f) !== f || (top !== null && movedWith(rec, moved, top) !== f)) { ukBad.push({ par, rec0, moved: [...moved], k, f, top }); break; } }
      if (ukBad.length > 2) break; } if (ukBad.length > 2) break; } if (ukBad.length > 2) break; }
check("UK1 what an undo sets aside together, over every tree of four (roots, sockets, any of them moved): each key is its own key, and a thing shares it with the highest thing moved above it",
  ukN === 24 * 81 * 16 && ukBad.length === 0, JSON.stringify([ukN, ukBad.slice(0, 2)]));
console.log("\na root added or taken away");
mk("stool-a", { transform: T([20, 0, 20]), mesh: { shape: "box", size: [0.4, 0.5, 0.4] } });
mk("stool-b", { transform: T([0.5, 0, 0]), mesh: { shape: "box", size: [0.4, 0.5, 0.4] }, parent: { to: "stool-a" } });
const off = W.call("delete", { id: "stool-b", component: "object-root" }); const mid = objectIn(st(), "stool-b");
const back = off.ok ? W.call("set", { id: "stool-b", component: "object-root", value: {} }) : null;
check("RT1 a root taken off a thing riding another object makes it a part of that object; put back, it is its own object again, still riding it",
  !!off.ok && mid === "stool-a" && !!back?.ok && objectIn(st(), "stool-b") === "stool-b" && c("stool-b")?.parent?.to === "stool-a", JSON.stringify([off.refused, mid, back?.refused]));
// a blueprint's copy is an object at its top, its parts still parts
mk("shelf", { transform: T([24, 0, 20]), label: "shelf" });
mk("shelf-board", { transform: T([0, 0, 0]), mesh: { shape: "box", size: [1, 0.05, 0.3] }, parent: { to: "shelf" } }, true);
const sp = W.call("publish", { from: "shelf", name: "shelf" });
const hash = sp.notes?.find((n: any) => n.record)?.record;
const inst = hash ? W.call("create", { from: hash, at: { pos: [26, 0, 20], yaw: 0 } }) : null;
const instTop = Object.keys(st().entities).find((k) => st().entities[k].c["copy-of"]?.from === hash && !st().entities[k].c.parent);
const instBoard = Object.keys(st().entities).find((k) => st().entities[k].c["copy-of"]?.from === hash && st().entities[k].c.parent?.to === instTop);
check("BP1 a blueprint's copy is an object: its top has a root, and its board is a part of it", !!inst?.ok && !!instTop && !!c(instTop)?.["object-root"] && !!instBoard && objectIn(st(), instBoard) === instTop,
  JSON.stringify([inst?.refused, instTop, instBoard]));
// a record whose top has no root (published from a part): its copy's top gets one
const bp2 = W.call("publish", { from: "shelf-board", name: "board" });
const hash2 = bp2.notes?.find((n: any) => n.record)?.record;
const inst2 = hash2 ? W.call("create", { from: hash2, at: { pos: [28, 0, 20], yaw: 0 } }) : null;
const top2 = Object.keys(st().entities).find((k) => st().entities[k].c["copy-of"]?.from === hash2);
check("BP2 a copy of a record whose top had no root (published from a part) is an object: its top gets one", !!inst2?.ok && !!top2 && !!c(top2)?.["object-root"] && objectIn(st(), top2) === top2,
  JSON.stringify([bp2.refused, inst2?.refused, top2 && c(top2)]));
const dupPart = W.call("create", { from: "shelf-board", at: { pos: [0, 0.5, 0], yaw: 0 } });
const dpId = Object.keys(st().entities).find((k) => k !== "shelf-board" && st().entities[k].c.parent?.to === "shelf" && st().entities[k].c.mesh);
check("DP1 a duplicate of a part is an object of its own at its top (its root written), riding the same parent", !!dupPart.ok && !!dpId && !!c(dpId)?.["object-root"] && objectIn(st(), dpId) === dpId,
  JSON.stringify([dupPart.refused, dpId, dpId && c(dpId)]));

console.log("\nwhat a person reads when this engine is too old for a world");
const { NEWER_ENGINE } = await import("../../shared/protocol/hello.js");
const { KNOWN_FEATURES } = await import("../../shared/protocol/features.js");
const PROBE = "acme:boats@1";
let unk: any = null; try { scratchWorld("objroot-unk2", { requires: [PROBE] }); } catch (e: any) { unk = JSON.parse(String(e.message).replace(/^[^{]*/, "")); }
check("founding a world with a feature this engine lacks: the sentence first, the feature after", unk?.code === "unsupported-feature" && unk.reason?.split("\n")[0] === NEWER_ENGINE && unk.reason.includes(PROBE), JSON.stringify(unk));
KNOWN_FEATURES.add(PROBE); let Wb: any; try { Wb = scratchWorld("objroot-unread", { requires: [PROBE] }); } finally { KNOWN_FEATURES.delete(PROBE); }
const AU: any = await import("../../shared/protocol/authority.js"), FH: any = await import("../harness/file-host.ts");
const rd = AU.request(FH.openWorld(Wb.root, Wb.name), Wb.owner, "set", { id: "@world", component: "label", value: "x" });
check("a world this engine can't read: the sentence first, what it couldn't read after", !rd.ok && rd.refused?.code === "unreadable" && rd.refused.reason.split("\n")[0] === NEWER_ENGINE && /unsupported-feature/.test(rd.refused.reason), JSON.stringify(rd.refused));

console.log("\nin a world running physics (last: it stamps shapes on everything made after)");
const { DEFAULT_ENGINE } = await import("../../shared/protocol/sim-layer.js");
const pe = W.call("set", { id: "@world", component: "physics-engine", value: { engine: DEFAULT_ENGINE } });
mk("table-e", { transform: T([-12, 0, -16]), mesh: { shape: "box", size: [1, 0.8, 1] } });
mk("cup-e", { transform: T([0, 0.8, 0]), mesh: { shape: "box", size: [0.1, 0.1, 0.1] }, physics: { kind: "dynamic" }, parent: { to: "table-e" } });
const se = W.send(OPm.setOrigin("table-e", c("table-e"), kidsOf("table-e"), [0.5, 0, 0]).request);
const launched = Object.keys(W.world().sim?.()?.launched ?? {});
check("moving a table's origin doesn't shake its cargo loose: the cup isn't launched, and still rides it", pe.ok && !!se.ok && c("cup-e")?.parent?.to === "table-e" && !launched.includes("cup-e"),
  JSON.stringify([pe.refused, se.refused, se.notes, c("cup-e")?.parent, launched]));
done();
