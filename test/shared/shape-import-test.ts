// test/shared/shape-import-test.ts — shared/ geometry, shape, instances, view & sky stamp unit checks consolidated
// from shape-import, axes, route-shape, instances, picture-look, and skystamp.
//   BUN_RUNTIME_TRANSPILER_CACHE_PATH=0 bun test/shared/shape-import-test.ts
// @ts-nocheck
import "../harness/fixture-ids.ts";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { scratchWorld } from "../harness/scratch-world.ts";
import { scratchSequencer } from "../harness/harness.ts";
import { idAliases } from "../harness/id-alias.ts";
import { noWorldUrl } from "../harness/no-world.ts";
import { agentOnDoor } from "../harness/agent-scratch.ts";
import { tryUntil } from "../gate/wait.ts";
import { isComponent, fold } from "../../shared/protocol/fold.js";
import { partSlot } from "../../shared/protocol/names.js";
import { repairComps, repairWorld, repairMotion, AXIS_VECTORS } from "../../tools/import-v1/shapes.js";
import { translate } from "../../tools/import-v1/translate-v1.js";
import * as A from "../../shared/protocol/authority.js";
import { REFUSAL_CODES } from "../../shared/protocol/refusal-codes.js";
import { AXES, POSITIVE_AXES } from "../../shared/axes.js";
import * as D from "../../shared/descriptors.js";
import * as ES from "../../shared/edit-schema.js";
import * as LA from "../../shared/look-at.js";
import * as ME from "../../shared/motion-eval.js";
import { makeReplica, wireState } from "../../shared/protocol/replica.js";
import { viewOf } from "../../shared/protocol/view.js";
import { helloOf } from "../../shared/protocol/hello.js";
import { readInstances, describeInstances, countInstances, seedOf, INSTANCE_MAX, SCATTER_SHAPES, INSTANCES } from "../../shared/instances.js";
import { effectiveSky } from "../../shared/forecast.js";
import { WorldAgent } from "../../mcpl/agent.ts";
import { suite } from "../gate/suite.ts";

const SU = suite("shape-import");
const check = (name: string, ok: unknown, detail?: unknown) => SU.check(name, ok, detail);
const ENGINE = fileURLToPath(new URL("../../", import.meta.url));
const J = (v: unknown) => JSON.stringify(v);

// ---- 1. shape-import (v1 importer rules & no repair-shapes machinery) ----
{
  const TF = { pos: [0, 0, 0], q: [0, 0, 0, 1], scale: [1, 1, 1] };
  const genesis = { seq: 0, ts: 1, actor: "world", verb: "genesis", args: { v: 2, dialect: "eidoverse-log", roles: { ann: { role: "owner" } } } };

  { const r = repairComps({ motion: { type: "spin", part: "tripo_part_3", degPerSec: 10 } });
    const keys = Object.keys(r.c).filter((k) => k.startsWith("motion:"));
    check("SI1 a bare motion naming tripo_part_3 becomes motion:<slot> {node: \"tripo_part_3\"}, its key in the §2.3 grammar; a second run finds nothing",
      keys.length === 1 && isComponent(keys[0]) && r.c[keys[0]].node === "tripo_part_3" && !r.c.motion && repairComps(r.c).set.length === 0, r.c);
    const k3 = repairComps({ motion: { type: "spin", part: "Seat Plank" }, "motion:p0": { type: "oscillate", node: "Seat Plank" } }).c;
    check("SI1 …a motion already on that node wins (the bare one is dropped)", !k3.motion && k3["motion:p0"].type === "oscillate", k3);
    const m = repairMotion({ amplitude: "0.4", axis: "-y", type: "pendulum" });
    check("SI2 amplitude → amp (a numeric string read as its number), a letter axis → its vector, a pendulum's unwritten readings written", m.amp === 0.4 && JSON.stringify(m.axis) === "[0,-1,0]" && m.period === 3.5 && m.damp === 0 && m.maxAmp === 1.1, m);
    const w = repairWorld({ sky: { hours: 10, azimuth: 400, weatherSeconds: 0 } }).c.sky;
    check("SI3 a v1 sky's azimuth in degrees becomes radians (400° wraps to 40°); weatherSeconds 0 is dropped", Math.abs(w.azimuth - 40 * Math.PI / 180) < 1e-12 && !("weatherSeconds" in w) && !("transition" in w), w); }

  { const old = [genesis,
      { seq: 1, ts: 2, actor: "ann", verb: "spawn", args: { id: "swing", lib: "crate", pos: [0, 0, 0] } },
      { seq: 2, ts: 3, actor: "ann", verb: "comp", args: { id: "swing", type: "motion", data: { type: "pendulum", part: "tripo_part_3", amp: 0.2, period: 2, damp: 0 } } },
      { seq: 3, ts: 4, actor: "ann", verb: "spawn", args: { id: "bench", lib: "crate", pos: [3, 0, 0] } },
      { seq: 4, ts: 5, actor: "ann", verb: "comp", args: { id: "bench", type: "sockets", data: { seat: { pos: [0, 0.5, 0], body: { action: "sit" } } } } },
      { seq: 5, ts: 6, actor: "ann", verb: "spawn", args: { id: "cup", lib: "crate", pos: [1, 0, 0] } },
      { seq: 6, ts: 7, actor: "ann", verb: "motion", args: { id: "cup", type: "pendulum", axis: [1, 0, 0], amp: 0.3 } }];
    const t = translate(old); const ks = `motion:${partSlot("tripo_part_3")}`;
    const f = t.final.translated;
    check("SI4 the translation writes motion:<slot> {node} for a bare part, and the old swing readings (3.5 s, 0, 1.1)",
      f.swing?.[ks]?.node === "tripo_part_3" && !f.swing?.motion && f.cup?.motion?.period === 3.5 && f.cup?.motion?.damp === 0 && f.cup?.motion?.maxAmp === 1.1, [f.swing, f.cup]);
    check("SI5 …and writes no repair-shapes marker (a translated world is in today's spelling; nothing reads a marker)", !t.out.some((e) => e?.verb === "repair-shapes"), t.out.slice(0, 3).map((e) => e.verb ?? e.kind));
    const lift = t.out.findIndex((e) => e?.verb === "lift-sockets");
    const g = Object.fromEntries(Object.entries(fold(t.out).entities).map(([id, e]) => [id, e.c])); const kids = Object.entries(g).filter(([, c]) => c?.parent?.to === "bench" && c?.socket?.name === "seat");
    check("SI6 a v1 sockets map is lifted by the translation itself: one lift-sockets act and its change at the tail, the seat a socket child with a station, the map gone",
      lift > 0 && t.out[lift + 1]?.kind === "change" && t.out[lift + 1].cause === lift && kids.length === 1 && kids[0][1].station?.action === "sit" && g.bench?.sockets === undefined && !!f.bench?.sockets && t.stats.lifted === 1, [lift, kids, g.bench]); }

  { const bad = [genesis, { seq: 1, ts: 2, actor: "ann", verb: "spawn", args: { id: "a-cart", lib: "crate", pos: [0, 0, 0] } },
      { seq: 2, ts: 3, actor: "ann", verb: "comp", args: { id: "a-cart", type: "sockets", data: { "front seat": { pos: [0, 0.5, 0], body: { action: "sit" } } } } }];
    let threw = ""; try { translate(bad); } catch (e) { threw = String(e?.message ?? e); }
    check("SI11 a v1 seat today's door refuses (a name that isn't one word) refuses the translation, naming the host: never a socket child the door wouldn't write", /a-cart's v1 seat can't be a socket child/.test(threw), threw); }

  { const W = scratchWorld("shape-import");
    check("SI7 a founding writes no repair-shapes act and no `shapes` in its create-world body", !W.entries().some((e) => e?.verb === "repair-shapes") && W.entries().every((e) => e?.verb !== "create-world" || !("shapes" in (e.body ?? {}))), W.entries().map((e) => e?.verb ?? e?.kind));
    const r = W.call("create", { id: "seat", model: "crate", components: { transform: TF } });
    check("SI8 …and takes writes from its first (no repair-needed gate)", r.ok, r.refused);
    check("SI9 the maintenance machinery is gone: no maintain, repairShapes, liftWorld or maintenanceNeeds export; operator repair has no repair verb; no repair-needed code",
      !("maintain" in A) && !("repairShapes" in A) && !("liftWorld" in A) && !("maintenanceNeeds" in A) && !Object.hasOwn(REFUSAL_CODES, "repair-needed")
      && A.operatorRepair(W.world(), "olive", "repair", {})?.refused?.code === "rights", Object.keys(A).filter((k) => /repair|maintain|lift/i.test(k)));
    check("SI10 no runtime file names the shape repair (shaperepair.js is gone; the world CLI has no repair command)", !fs.existsSync(path.join(ENGINE, "shared/protocol/shaperepair.js")) && !/cmd === "repair"/.test(fs.readFileSync(path.join(ENGINE, "tools/world.ts"), "utf8")), "");
    W.close?.(); }
}

// ---- 2. axes (shared/axes.js single table & door/editor axis rules) ----
{
  check("AX1 every reader's table is shared/axes.js's own object (descriptors, editschema, lookat, motioneval, the v1 importer)",
    D.AXES === AXES && ES.AXES === AXES && LA.AXIS === AXES && ME.AXES === AXES && AXIS_VECTORS === AXES && Object.keys(AXES).join() === "x,y,z,-x,-y,-z" && Object.keys(POSITIVE_AXES).join() === "x,y,z");
  const W = fs.readFileSync(ENGINE + "shared/protocol/authority/writes.js", "utf8");
  check("AX1 …and the door holds no table of its own (motion: AXES; look-at and turn: POSITIVE_AXES)", /MOTION_AXES = AXES;/.test(W) && /AXV = POSITIVE_AXES;/.test(W) && /AX = POSITIVE_AXES;/.test(W) && !/\[-1, 0, 0\]/.test(W));

  const S = scratchWorld("axes"); S.call("create", { id: "fan", model: "crate", components: { transform: { pos: [0, 0, 0] } } });
  const m = S.call("set", { id: "fan", component: "motion", value: { type: "spin", axis: "-y", degPerSec: 10 } });
  check("AX2 a motion takes a negative letter at the door and stores its vector", m.ok && JSON.stringify(S.state().entities.fan.c.motion.axis) === "[0,-1,0]", m.refused ?? S.state().entities.fan.c.motion);
  S.call("create", { id: "eye", model: "crate", components: { transform: { pos: [3, 0, 0] } } });
  const lp = S.call("set", { id: "eye", component: "look-at", value: { target: "@viewer", forward: "x" } });
  const ln = S.call("set", { id: "eye", component: "look-at", value: { target: "@viewer", forward: "-x" } });
  check("AX3 look-at's door takes a positive letter as its vector and refuses a negative one (as before the table was one)", lp.ok && JSON.stringify(S.state().entities.eye.c["look-at"].forward) === "[1,0,0]" && JSON.stringify(S.state().entities.eye.c["look-at"].up) === "[0,1,0]" && !ln.ok, [lp.refused ?? S.state().entities.eye.c["look-at"], ln.refused]);
  const tn = S.call("turn", { id: "fan", axis: "-x", deg: 30 }), tp = S.call("turn", { id: "fan", axis: "x", deg: 30 });
  check("AX4 turn takes x, y, z and refuses a negative letter (as before)", tp.ok && !tn.ok && tn.refused?.code === "shape", [tp.refused, tn.refused]);
  check("AX5 the readers read negative letters: descriptors' axisVector, motioneval's axisOf reading, look-at's reader table",
    JSON.stringify(D.axisVector("-z")) === "[0,0,-1]" && JSON.stringify(ME.AXES["-y"]) === "[0,-1,0]" && JSON.stringify(LA.AXIS["-x"]) === "[-1,0,0]");
  check("AX6 the table can't be changed under its readers (frozen, the vectors too)", Object.isFrozen(AXES) && Object.isFrozen(AXES.x) && Object.isFrozen(POSITIVE_AXES));

  const spin = { model: "crate", pos: [0, 0, 0], yaw: 0, actor: "r", ts: 1, motion: { type: "spin", axis: [0, 1, 0], rpm: 10 } };
  const hinge = { model: "door.glb", pos: [0, 0, 0], yaw: 0, actor: "r", ts: 1, openable: { angle: Math.PI / 2 } };
  const SIX = ["x", "y", "z", "-x", "-y", "-z"];
  const em = SIX.map((a) => [a, ES.editOps(spin, "fan", { "motion.axis": a })] as const), hg = SIX.map((a) => [a, ES.editOps(hinge, "door", { "openable.axis": a })] as const);
  check("AX7 the editor: a motion's axis field writes all six letters; the hinge axis takes x, y, z and refuses -x, -y, -z before the door",
    em.every(([a, r]) => !r.errors.length && r.ops[0]?.args.value.axis === a)
    && hg.every(([a, r]) => (a.startsWith("-") ? !r.ops.length && /axis must be x, y, z/.test(r.errors.join()) : !r.errors.length && r.ops[0]?.args.value.axis === a)), [em, hg]);
  S.close?.();
}

// ---- 3. instances (shared/instances.js) ----
{
  const copy = (r: any, i: number) => Array.from(r.copies.slice(i * 8, i * 8 + 8)) as number[];
  const all = (r: any) => Array.from({ length: r.count }, (_, i) => copy(r, i));
  const near = (a: number, b: number, e = 1e-5) => Math.abs(a - b) < e;
  const unit = (c: number[]) => near(Math.hypot(c[3], c[4], c[5], c[6]), 1);
  const heading = (c: number[]) => { const [x, y, z, w] = c.slice(3, 7); return Math.atan2(2 * (x * z + w * y), 1 - 2 * (x * x + y * y)); };

  {
    const r = readInstances({ at: [[1, 2, 3], [4, 5, 6, Math.PI / 2], [7, 8, 9, 0, 2], [1, 1, 1, 0, 0.3826834, 0, 0.9238795], [2, 2, 2, 0, 0, 0, 2, 0.5]] })!;
    check("H1 a row is [x, y, z], then yaw, then scale; or a quaternion, then scale", r.count === 5 && JSON.stringify(copy(r, 0)) === JSON.stringify([1, 2, 3, 0, 0, 0, 1, 1]) && near(heading(copy(r, 1)), Math.PI / 2) && copy(r, 2)[7] === 2 && near(heading(copy(r, 3)), Math.PI / 4) && copy(r, 4)[7] === 0.5);
    check("H2 a quaternion is normalized (a doubled one is the same turn)", near(copy(r, 4)[6], 1) && all(r).every(unit));
    check("H3 a row that isn't numbers, or of a length that means nothing, is skipped; the rest still draw", readInstances({ at: [[1, 2], [1, 2, 3], ["a", 0, 0], [1, 2, 3, 4, 5, 6], [0, 0, 0, 0, 0, 0, 0], null, [9, 9, 9]] })!.count === 2);
    check("H4 the thing itself is drawn too unless original is false", readInstances({ at: [[1, 0, 0]] })!.original === true && readInstances({ at: [[1, 0, 0]], original: false })!.original === false);
  }
  {
    const v = { scatter: { count: 200, shape: "disc", radius: 10, seed: 42 } };
    const a = readInstances(v, "thing-a")!, b = readInstances(JSON.parse(JSON.stringify(v)), "thing-b")!;
    check("D1 the same value gives the same copies, whoever reads it (a seed outranks the id)", JSON.stringify(all(a)) === JSON.stringify(all(b)));
    const noSeed = { scatter: { count: 50, shape: "disc", radius: 10 } };
    check("D2 with no seed each thing scatters its own way, the same every time", JSON.stringify(all(readInstances(noSeed, "one")!)) === JSON.stringify(all(readInstances(noSeed, "one")!)) && JSON.stringify(all(readInstances(noSeed, "one")!)) !== JSON.stringify(all(readInstances(noSeed, "two")!)) && seedOf("one") !== seedOf("two"));
    const big = readInstances({ scatter: { ...v.scatter, scale: [0.5, 2], tilt: 0.3 } })!;
    check("D3 changing one option (scale, tilt) leaves every copy where it was", all(a).every((c, i) => near(c[0], copy(big, i)[0]) && near(c[2], copy(big, i)[2])));
    const grown = (shape: string, extra: any = {}) => { const one = all(readInstances({ scatter: { count: 40, shape, radius: 6, size: [8, 3, 6], seed: 9, ...extra } })!), more = all(readInstances({ scatter: { count: 60, shape, radius: 6, size: [8, 3, 6], seed: 9, ...extra } })!); return one.every((c, i) => JSON.stringify(c) === JSON.stringify(more[i])); };
    check("D4 a scattered shape (disc, box, sphere) keeps its copies where they are when more are asked for", grown("disc") && grown("box") && grown("sphere") && all(readInstances({ scatter: { ...v.scatter, count: 300 } })!).slice(0, 200).every((c, i) => JSON.stringify(c) === JSON.stringify(copy(a, i))));
    check("D5 an evenly spaced shape (ring, grid, line) is respaced by its count: the guide says which is which", !grown("ring") && !grown("grid") && !grown("line", { to: [8, 0, 0] }));
  }
  {
    const disc = all(readInstances({ scatter: { count: 500, shape: "disc", radius: 10, inner: 4, seed: 1 } })!);
    check("G1 disc: on the ground plane, between inner and radius, spread over it", disc.every((c) => c[1] === 0 && Math.hypot(c[0], c[2]) >= 4 - 1e-6 && Math.hypot(c[0], c[2]) <= 10 + 1e-6) && disc.filter((c) => c[0] > 0).length > 180 && disc.filter((c) => c[0] > 0).length < 320);
    const ring = all(readInstances({ scatter: { count: 12, shape: "ring", radius: 5 } })!);
    check("G2 ring: evenly round the circle, the first in front (+Z), each facing out", ring.every((c) => near(Math.hypot(c[0], c[2]), 5)) && near(ring[0][0], 0) && near(ring[0][2], 5) && near(ring[3][0], 5) && near(ring[3][2], 0) && ring.every((c) => near(Math.sin(heading(c)), c[0] / 5) && near(Math.cos(heading(c)), c[2] / 5)));
    const ringIn = all(readInstances({ scatter: { count: 4, shape: "ring", radius: 5, yaw: "in" } })!);
    check("G3 yaw: in faces the middle; a number is one heading for all", near(Math.cos(heading(ringIn[0])), -1) && all(readInstances({ scatter: { count: 6, shape: "disc", radius: 3, yaw: 1.25 } })!).every((c) => near(heading(c), 1.25)));
    const box = all(readInstances({ scatter: { count: 400, shape: "box", size: [10, 4, 6], seed: 2 } })!);
    check("G4 box: centred on the origin, from the ground up to its height", box.every((c) => Math.abs(c[0]) <= 5 && c[1] >= 0 && c[1] <= 4 && Math.abs(c[2]) <= 3) && box.some((c) => c[1] > 3) && box.some((c) => c[1] < 1));
    const grid = all(readInstances({ scatter: { count: 12, shape: "grid", size: [8, 0, 6] } })!);
    const xs = [...new Set(grid.map((c) => c[0].toFixed(4)))], zs = [...new Set(grid.map((c) => c[2].toFixed(4)))];
    check("G5 grid: rows and columns filling its size, cell-centred, all facing front", xs.length * zs.length === 12 && grid.every((c) => Math.abs(c[0]) < 4 && Math.abs(c[2]) < 3 && near(heading(c), 0)), `${xs.length} × ${zs.length}`);
    const line = all(readInstances({ scatter: { count: 5, shape: "line", to: [8, 2, 0] } })!);
    check("G6 line: evenly from the origin to `to`, both ends included", near(line[0][0], 0) && near(line[4][0], 8) && near(line[4][1], 2) && near(line[2][0], 4) && near(line[2][1], 1));
    const ball = all(readInstances({ scatter: { count: 300, shape: "sphere", radius: 6, seed: 3 } })!);
    check("G7 sphere: on its surface, above and below", ball.every((c) => near(Math.hypot(c[0], c[1], c[2]), 6, 1e-4)) && ball.some((c) => c[1] > 3) && ball.some((c) => c[1] < -3));
    const sized = all(readInstances({ scatter: { count: 200, shape: "disc", radius: 5, scale: [0.5, 2], tilt: 0.4, seed: 5 } })!);
    check("G8 scale: each copy between min and max; tilt: each leans at most that far; every turn a unit quaternion", sized.every((c) => c[7] >= 0.5 && c[7] <= 2 && unit(c) && Math.acos(Math.min(1, 1 - 2 * (c[3] * c[3] + c[5] * c[5]))) <= 0.4 + 1e-4) && sized.some((c) => c[7] > 1.5) && sized.some((c) => c[7] < 0.8));
    check("G9 an unknown shape is a disc; every listed shape draws", JSON.stringify(all(readInstances({ scatter: { count: 5, shape: "blob", seed: 1 } })!)) === JSON.stringify(all(readInstances({ scatter: { count: 5, seed: 1 } })!)) && SCATTER_SHAPES.every((shape) => readInstances({ scatter: { count: 3, shape } })?.count === 3));
  }
  {
    check("M1 a value that draws nothing is null, never a throw", [null, undefined, 5, "x", [], {}, { at: [] }, { at: "no" }, { scatter: null }, { scatter: { count: 0 } }, { scatter: { count: -5 } }, { scatter: { count: "many" } }, { scatter: [] }].every((v) => readInstances(v as any) === null));
    check("M2 junk in a scatter's fields falls back to what absence means", readInstances({ scatter: { count: 4, radius: "wide", size: [1, 2], scale: "big", tilt: {}, yaw: "sideways", seed: "s" } } as any, "id")?.count === 4);
    check(`M3 at most ${INSTANCE_MAX} copies, by hand and scattered together`, readInstances({ scatter: { count: 10 * INSTANCE_MAX } })!.count === INSTANCE_MAX && readInstances({ at: [[0, 0, 0], [1, 0, 0]], scatter: { count: INSTANCE_MAX } })!.count === INSTANCE_MAX);
    check("M4 hand-placed copies come first, then the scatter", (() => { const r = readInstances({ at: [[9, 9, 9]], scatter: { count: 3, shape: "ring", radius: 1 } })!; return r.count === 4 && copy(r, 0)[0] === 9; })());
    check("M6 a place past a million metres is no place: the row is skipped (a 32-bit float couldn't hold it)", readInstances({ at: [[1e300, 0, 0], [0, -1e7, 0], [1, 2, 3]] })!.count === 1 && all(readInstances({ at: [[1e300, 0, 0], [1, 2, 3]] })!).every((c) => c.every(Number.isFinite)));
    const vals: any[] = [{ at: [[1, 2, 3], ["x"], [1e300, 0, 0], [4, 5, 6, 1]] }, { scatter: { count: 77, shape: "grid" } }, { at: [[0, 0, 0]], scatter: { count: 10 * INSTANCE_MAX } }, { scatter: { count: 2.9 } }, {}, null, { scatter: [] }];
    check("M7 countInstances says how many without working any out, and agrees with readInstances for every value", vals.every((v) => countInstances(v) === (readInstances(v)?.count ?? 0)));
    check("M5 ground is only ever the word true", readInstances({ at: [[0, 0, 0]], ground: true })!.ground === true && readInstances({ at: [[0, 0, 0]], ground: 1 } as any)!.ground === false);
  }
  {
    check("W1 a ring", describeInstances({ scatter: { count: 14, shape: "ring", radius: 4 } }) === "drawn 15 times, spaced round a ring of radius 4 m");
    check("W2 only the copies, on the ground", describeInstances({ scatter: { count: 60, shape: "disc", radius: 16 }, ground: true, original: false }) === "drawn 60 times, scattered in a disc of radius 16 m, standing on the ground");
    check("W3 by hand; and nothing to say of a value that draws nothing", describeInstances({ at: [[1, 0, 0], [2, 0, 0]] }) === "drawn 3 times, placed by hand" && describeInstances({}) === null);
    check("W4 the component's name", INSTANCES === "antra/instances");
  }
}

// ---- 4. picture-look (agent look() for picture component) ----
{
  const GOOD = "eidoverse/assets/pictures/hearth_at_dusk.png";
  const ag = new WorldAgent({ url: noWorldUrl(), name: "reader" }); ag.myRights = { permissions: ["build", "inspect"] };   // written for a builder's full view (perceive.js)
  const { seed, act } = agentOnDoor(ag, "picture");
  await seed({ console: { model: "store/8efae885a443a323.glb", pos: [1, 0, 1] } });
  const r1 = await act("set", { id: "console", component: "picture", value: { src: GOOD, description: "a print of the hearth at dusk" } }, { who: "antra" });
  let out = ag.look();
  const line = () => out.split("\n").find((l) => l.includes("console")) ?? out;
  check("the door takes a well-formed picture", r1.ok, JSON.stringify(r1.refused));
  check("look() names the picture on the owning entity, by the author's line", /\[console\][^\n]*a picture: «a print of the hearth at dusk»/.test(out), line());
  check("…and does not fall through to `components: picture`", !/components: picture/.test(out), line());
  await act("set", { id: "console", component: "picture", value: { src: GOOD, description: "the same print, re-hung" } }, { who: "antra" });
  out = ag.look();
  check("a replace reads as the new line, not both", /re-hung/.test(out) && !/hearth at dusk/.test(out), line());
  const bad = await act("set", { id: "console", component: "picture", value: { src: "http://example.com/x.png", description: "smuggled" } }, { who: "antra" });
  out = ag.look();
  check("an invalid source is refused at the door and nothing changes (the re-hung picture still reads)", !bad.ok && bad.refused?.code === "shape" && !/smuggled/.test(out) && /re-hung/.test(out), JSON.stringify([bad.refused, line()]));
  await act("delete", { id: "console", component: "picture" }, { who: "antra" });
  out = ag.look();
  check("a removed picture is gone from look()", !/a picture/.test(out), line());
  const other = await act("set", { id: "console", component: "example.org/recipe", value: { x: 1 } }, { who: "antra" });
  out = ag.look();
  check("other component types still read as they did", /components: example\.org\/recipe/.test(out), JSON.stringify([other.refused, line()]));
  ag.close?.();
}

// ---- 5. skystamp (sky provenance through replica & agent) ----
{
  const W = scratchWorld("skystamp").seed({});
  const r = makeReplica(); r.adopt(JSON.parse(JSON.stringify({ dialect: "eidoverse-log", v: 4, state: wireState(W.state()), seq: W.entries().length - 1 })));
  const from = W.entries().length;
  const res = W.send({ verb: "sky", args: { forecast: { seed: 7, states: ["clear", "rain"], dwell: [300, 900], transition: 20 } } });
  check("(setup) the owner sets a forecast", res?.ok === true, res);
  const got = r.ingest(JSON.parse(JSON.stringify(W.entries().slice(from))), from);
  const stored = r.st.entities["@world"]?.c.sky;
  check("the stored value carries no seq/by (the log does)", !!stored?.forecast && stored.forecast.seq === undefined && stored.forecast.by === undefined
    && stored.seq === undefined && stored.by === undefined, stored);
  check("the replica names the entry that wrote the sky: its seq and who", Number.isInteger(got.sky?.seq) && typeof got.sky?.by === "string" && got.sky.by.length > 0, got.sky);
  const eff = effectiveSky(stored, Date.now());
  check("the forecast is live from that value (so the stamp is what names it)", eff.source === "forecast", eff.source);
  { const at = W.entries().length;
    const set = W.send({ verb: "sky", args: { hours: 6, rate: 24 } });
    const setGot = r.ingest(JSON.parse(JSON.stringify(W.entries().slice(at))), at);
    const at2 = W.entries().length;
    const wet = W.send({ verb: "weather", args: { weather: "rain" } });
    const wetGot = r.ingest(JSON.parse(JSON.stringify(W.entries().slice(at2))), at2);
    check("a clock write is named as both the sky's and the clock's last change", set?.ok === true && !!setGot.clock && setGot.clock?.seq === setGot.sky?.seq, setGot);
    check("a weather write is the sky's last writer but not the clock's", wet?.ok === true && Number.isInteger(wetGot.sky?.seq) && wetGot.clock === undefined, wetGot); }
  { const RealWS = globalThis.WebSocket;
    class FakeWS { readyState = 1; onopen: any; onclose: any; onmessage: any; onerror: any; send() {} close() {} }
    (globalThis as any).WebSocket = FakeWS;
    let ag: any;
    try {
      ag = new WorldAgent({ url: noWorldUrl(), name: "watcher", world: "skystamp" }); ag.myRights = { permissions: ["build", "inspect"] };   // written for a builder's full view (perceive.js)
      ag.connect().catch(() => {});
    } finally {
      (globalThis as any).WebSocket = RealWS;
    }
    const base = W.entries().length - 1;
    await ag.ws.onmessage({ data: JSON.stringify({ type: "snapshot", present: [], dialect: "eidoverse-log", v: 4, state: wireState(W.state()), seq: base }) });
    const deliver = async (fromSeq: number) => { await ag.ws.onmessage({ data: JSON.stringify({ type: "log", from: fromSeq, entries: W.entries().slice(fromSeq) }) }); };
    const c0 = W.entries().length;
    const set = W.send({ verb: "sky", args: { hours: 6.37, rate: 17.5 } });
    await deliver(c0);
    const w0 = W.entries().length;
    const wet = W.send({ verb: "weather", args: { weather: "rain" } });
    await deliver(w0);
    ag.look();
    const ck = ag.worldInfo?.sky?.effectiveClock;
    check("the agent's own log handling: after a weather write, look()'s effectiveClock names the clock's entry (rate 17.5, hours 6.37)",
      set?.ok === true && wet?.ok === true && ag.replica?.active && ck?.mode === "rated" && ck?.rate === 17.5 && ck?.seq >= c0 && ck?.seq < w0 && typeof ck?.by === "string" && ck.by.length > 0 && ag.senses.skyStamp?.seq >= w0,
      { ck, stamp: ag.senses.skyStamp, c0, w0 });
    await ag.ws.onmessage({ data: JSON.stringify({ type: "snapshot", present: [], dialect: "eidoverse-log", v: 4, state: wireState(W.state()), seq: W.entries().length - 1 }) });
    ag.look();
    const fresh = ag.worldInfo?.sky?.effectiveClock;
    check("a fresh snapshot clears the clock and sky stamps: look() names no clock editor it didn't see in this view (#440 review 17)",
      fresh?.mode === "rated" && fresh?.seq === undefined && fresh?.by === undefined && ag.senses.skyStamp === null && ag.senses.clockStamp === null,
      { fresh, sky: ag.senses.skyStamp, clock: ag.senses.clockStamp });
    const d0 = W.entries().length;
    const gone = W.send({ verb: "delete", args: { id: "@world", component: "sky" } });
    await deliver(d0);
    ag.look();
    check("after the world's sky is deleted, look() reports no sky, not the old one with its clock author",
      gone?.ok === true && ag.worldInfo?.sky === undefined, { gone, sky: ag.worldInfo?.sky });
    ag.close?.(); }
  { const sk = W.send({ verb: "sky", args: { system: "skymesh", colors: { cloud: [1, 0.72, 0.55], star: [1, 0.8, 0.6] } } });
    const c = W.state().entities["@world"]?.c.sky;
    check("sky {system: 'skymesh', colors} is stored", sk?.ok === true && c?.system === "skymesh" && JSON.stringify(c?.colors?.cloud) === "[1,0.72,0.55]", { sk, c });
    const bad = W.send({ verb: "sky", args: { system: "ringworld" } });
    check("…and a system that isn't one is refused", bad?.ok === false, bad); }
  W.close?.();
}

// ---- 6. route-shape (GET /geom?world&id ships viewOf verbatim) ----
{
  const IDS = idAliases();
  async function client(port: number, world: string, id: string) {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`);
    const msgs: any[] = []; const waiters = new Map<string, (r: any) => void>(); let n = 0;
    const rep = makeReplica();
    ws.onmessage = (ev) => { const m = JSON.parse(String(ev.data)); msgs.push(m);
      if (m.type === "snapshot" && m.state) rep.adopt(m);
      if (m.type === "log") rep.ingest(m.entries, m.from, m.names);
      if (m.type === "reply") { const f = waiters.get(m.id); if (f) { waiters.delete(m.id); f(m.reply); } } };
    await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
    ws.send(J({ type: "join", hello: helloOf(), world, id, avatar: "", replica: true }));
    await tryUntil("a snapshot or an error", () => msgs.some((m) => m.type === "snapshot" || m.type === "error"), { ms: 3000, step: 50 });
    const err = msgs.find((m) => m.type === "error"); if (err) throw new Error(`join ${id}@${world}: ${err.error}`);
    return {
      rep,
      req: (verb: string, args: any = {}) => new Promise<any>((res) => { const rid = `${id}-${++n}`; waiters.set(rid, (r: any) => res(IDS.back(r))); ws.send(J({ type: "request", id: rid, verb, args: IDS.out(verb, args) })); setTimeout(() => { if (waiters.delete(rid)) res({ ok: false, refused: { code: "timeout" } }); }, 6000); }),
      close: () => ws.close(),
    };
  }
  const seq = await scratchSequencer("route-shape", { worlds: ["yard"], owner: "Ann", serverEnv: { SKIP_OPT_SWEEP: "1", TRUST_NAMES: "1" } });
  try {
    const port = seq.PORT;
    const ann = await client(port, "yard", "Ann");
    try {
      const made = await ann.req("create", { id: "crate", model: "test/crate.glb", components: { transform: { pos: [1, 0, 2], q: [0, 0, 0, 1], scale: [1, 2, 1] }, label: "tall crate" } });
      check("the owner makes a crate scaled [1,2,1]", made.ok === true, J(made.refused));
      await tryUntil("the crate reaches Ann's replica", () => ann.rep.st?.entities?.[IDS.of("crate")], { ms: 3000 });
      const cid = IDS.of("crate");
      const c = ann.rep.st?.entities?.[cid]?.c;
      check("…and this client's own fold has it", !!c && J(c.transform?.scale) === "[1,2,1]", J(c));
      {
        const r = await fetch(`http://127.0.0.1:${port}/geom?world=yard&id=${encodeURIComponent(cid)}`);
        const body = await r.json();
        check("200 json", r.status === 200 && typeof body === "object", String(r.status));
        check("A the body carries scale3 [1,2,1] (a stretched thing stays stretched over the route)", J(body.scale3) === "[1,2,1]", J({ scale: body.scale, scale3: body.scale3 }));
        const want = viewOf(cid, c);
        const diffs = Object.keys(want).filter((k) => J(want[k]) !== J(body[k]));
        check("B every field of viewOf(c) is in the body, equal (the route IS the view)", diffs.length === 0, J(Object.fromEntries(diffs.map((k) => [k, { view: want[k], route: body[k] }]))));
        check("…id, geometry and the note ride beside it", body.id === cid && "geometry" in body && typeof body.note === "string", J(Object.keys(body)));
      }
      {
        const r = await fetch(`http://127.0.0.1:${port}/geom?world=yard&boxes=0`);
        const body = await r.json();
        const row = (body.entities ?? []).find((e: any) => e.id === cid);
        check("the crate's row", !!row, J(body).slice(0, 200));
        const want = viewOf(cid, c);
        const diffs = row ? Object.keys(want).filter((k) => J(want[k]) !== J(row[k])) : ["(no row)"];
        check("C the row is the same record (scale3 included), and carries no kind (one word per thing is gone: read its components)", diffs.length === 0 && !!row && !("kind" in row), J(diffs));
      }
    } finally {
      ann.close();
    }
  } finally {
    await seq.cleanup();
  }
}

SU.done();
