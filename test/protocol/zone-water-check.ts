// test/protocol/zone-water-check.ts — zone + water (on @world or a thing) + water-exclusion: the door's refusals, the bodies
// shared/zone.js reads in world space (priority, pockets, a moving carrier), @world.water as it was, the client's rebuild rule,
// and the water math's expectations on bodies built through zone.js.
//   bun test/protocol/zone-water-check.ts                 every case
//   bun test/protocol/zone-water-check.ts --only Z1,Z3    just those
//   bun test/protocol/zone-water-check.ts --tree <dir>    against another checkout's shared/ (a mutant)
//   bun test/protocol/zone-water-check.ts --mutants       remove each rule in turn (a copy of the tree): its cases must go red;
//                                                         a no-op control must stay green
// @ts-nocheck
import "../harness/fixture-ids.ts";   // fixtures seed the ids they read (R 10-17: writers never choose ids)
import fs from "node:fs";
import path from "node:path";
import { ENGINE, scratch, copyTree } from "../gate/common.ts";
import { runMutants, mutantTree, selfRunner } from "../gate/mutants.ts";
import { readLogBytes, appendDurable, putBlobFile } from "../../server/durable.ts";
import { custodyAt, modLogAt } from "../../server/custody.ts";
import { labClock, pinned } from "../gate/clock.ts";
import { LAB_CATALOGUE, MODELS as LAB_MODELS } from "../harness/lab-models.js";

const argv = process.argv.slice(2);
const opt = (k: string) => { const i = argv.indexOf(`--${k}`); return i >= 0 ? argv[i + 1] : undefined; };

const MUTANTS: [string, string, string, string, string[]][] = [
  ["no zone, no refusal", "protocol/authority/checks.js", "if (c.zone === undefined) return { code: \"needs\"", "if (false) return { code: \"needs\"", ["Z2"]],
  ["global water on a thing", "protocol/authority/checks.js", "const g = globalWater(id, c); if (g) return g;", "", ["Z2g"]],
  ["a zone's geometry", "protocol/authority/checks.js", "if (need && v.global !== true) for (const k of need)", "if (false) for (const k of need)", ["Z2"]],
  ["@world's level is required", "protocol/authority/checks.js", "if (comp === \"water\" && obj && id === \"@world\" && v.level === undefined) refuse(", "if (false) refuse(", ["Z6"]],
  ["priority orders the bodies", "zone.js", "const cmp = (a, b) => a.priority - b.priority ||", "const cmp = (a, b) =>", ["Z3"]],
  ["an exclusion's priority", "water.js", "&& !(w.priority > b.priority);", ";", ["Z4"]],
  ["an exclusion's bodies", "water.js", "(!Array.isArray(b.bodies) || b.bodies.includes(w.id))", "true", ["Z4"]],
  ["the carrier's pose", "zone.js", "  const pose = poseOf(id); if (!pose) return null;\n  const scale = v3(pose.scale) ? pose.scale.map(Math.abs) : [1, 1, 1];", "  const t = st.entities[id].c.transform, pose = { pos: t?.pos ?? [0, 0, 0], q: t?.q, scale: t?.scale };\n  const scale = v3(pose.scale) ? pose.scale.map(Math.abs) : [1, 1, 1];", ["Z5"]],
  ["rebuild on every change (the old bug)", "zone.js", "if (ev?.type !== \"change\") return false;", "return true;", ["Z7"]],
  ["a pocket beats @world's level", "zone.js", "&& !volumes.airs.some((a) => inZoneShape(p, a) && excludes(a, AT_WORLD))", "", ["Z4w"]],
  ["ties by id", "zone.js", "|| (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)", "", ["Z3t"]],
  ["attenuation as σ", "zone.js", "return c.map((x) => -Math.log(Math.max(1e-6, Math.min(1, x))) / d);", "return c.map((x) => 1 - x);", ["Z8"]],
  ["the fog's mask is the law", "zone.js", "(excludes(a, w) ? m | (1 << i) : m)", "(m | (1 << i))", ["Z10"]],
  ["the level asks the pockets", "zone.js", "return volumes.airs.some((a) => inZoneShape(q, a) && excludes(a, AT_WORLD)) ? null : level;", "return level;", ["Z11"]],
  ["a body world-axis-aligned (mediumAt)", "water.js", "const q = toLocal ? toLocal(p) : p.map", "const q = p.map", ["Z12", "Z13"]],
  ["a body's own frame dropped", "zone.js", "return { ...p, toLocal, zoneToLocal: b.toLocal,", "return { ...p, zoneToLocal: b.toLocal,", ["Z12", "Z13"]],
  ["CONTROL (no-op: must stay green)", "zone.js", "export function zonesOf(st, { poseOf, now = null } = {}) {", "export function  zonesOf(st, { poseOf, now = null } = {}) {", []],
];
if (argv.includes("--mutants")) await runMutants("zone-water-check", MUTANTS, {
  base: "shared",
  tree: () => mutantTree("zmut", { copy: ["shared", "server", "mcpl"] }),
  run: selfRunner("test/protocol/zone-water-check.ts"),
});

const TREE = path.resolve(opt("tree") ?? ENGINE) + "/";
const D = await import(TREE + "shared/protocol/authority.js");
D.fixtureIds?.(true);   // fixture-ids.ts opened ENGINE's seam; a --tree run imports another instance
const F = await import(TREE + "shared/protocol/fold.js");
const Z = await import(TREE + "shared/zone.js");
const W = await import(TREE + "shared/water.js");
const TS = await import(TREE + "shared/terrain-shape.js");
const MV = await import(TREE + "shared/mover.js");
const ONLY = opt("only")?.split(",") ?? null;
const root = scratch("zone");

function openWorld(name: string) {
  const logPath = path.join(root, "worlds", `${name}.jsonl`), storeDir = path.join(root, "store");
  const entries = F.readLog(readLogBytes(logPath)).map(D.posAt);
  const blobPath = (h: string) => path.join(storeDir, `${String(h).replace(/[^a-z0-9]/g, "-")}.json`);
  return D.worldOf({ catalogue: LAB_CATALOGUE, simModels: LAB_MODELS, name, entries,
    getBlob: (h: string) => JSON.parse(fs.readFileSync(blobPath(h), "utf8")),
    putBlob: (v: unknown) => { const s = F.jcs(v); const h = `sha256:${F.sha256(s)}`; putBlobFile(blobPath(h), s, h); return h; },
    now: () => pinned(), writeLine: (line: string) => appendDurable(logPath, line),
    presence: { bodies: {}, holds: {} }, savePresence: () => {}, scripts: null,
    custody: custodyAt(path.join(root, "keys", "custody.json")), ...modLogAt(path.join(root, "worlds", `${name}.mod.jsonl`)) });
}
const clock = labClock(); let N = 0;
function session() {
  const name = `z${++N}`; let w: any = null; const Wd = () => (w ??= openWorld(name));
  const call = (verb: string, args: any = {}, actor = "olive") => { clock.advance(1000);
    try { return D.request(Wd(), actor, verb, args); } catch (e) { return { crashed: `${e?.constructor?.name}: ${e?.message}`.slice(0, 200) }; } };
  call("create-world", { title: name });
  return { call, st: () => Wd().state(), w: () => Wd() };
}
const show = (r: any) => (r?.crashed ? `CRASH ${r.crashed}` : r?.ok ? "ok" : `${r?.refused?.code}: ${String(r?.refused?.reason).slice(0, 160)} | fix: ${String(r?.refused?.fix).slice(0, 120)}`);
const box = (size: number[], extra = {}) => ({ shape: "box", size, ...extra });
const tf = (pos: number[], q = [0, 0, 0, 1], scale = [1, 1, 1]) => ({ pos, q, scale });

let pass = 0, fail = 0;
async function C(id: string, what: string, fn: () => any) {
  if (ONLY && !ONLY.includes(id)) return;
  let r: any; try { r = await fn(); } catch (e) { r = [false, `threw: ${e?.stack ?? e}`]; }
  const [good, info] = Array.isArray(r) ? r : [r, undefined];
  if (good) { pass++; console.log(`ok   ${id} ${what}`); } else { fail++; console.log(`FAIL ${id} ${what}`); if (info !== undefined) console.log("     ", JSON.stringify(info).slice(0, 900)); }
}

await C("Z1", "a thing with zone {box} + water and a child with zone + water-exclusion are taken, as is a zone of every shape (later rows read them as a body and a pocket)", () => {
  const s = session();
  const r = [s.call("create", { id: "pool", components: { transform: tf([0, -2, 0]), zone: box([10, 4, 10]), water: { kind: "pool", color: 0x2a6070 } } }),
    s.call("create", { id: "pocket", components: { transform: tf([0, 0, 0]), parent: { to: "pool" }, zone: box([2, 2, 2], { priority: 1 }), "water-exclusion": {} } }),
    ...[{ shape: "sphere", radius: 2 }, { shape: "capsule", radius: 0.5, height: 2 }, { shape: "cylinder", radius: 1, height: 3, blend: 2, weight: 0.5 }, { shape: "box", global: true }]
      .map((z, i) => s.call("create", { id: `z${i}`, components: { transform: tf([i, 0, 0]), zone: z } }))].map(show);
  return [r.every((x) => x === "ok"), r]; });

await C("Z2", "the door refuses: water or water-exclusion with no zone (fix: it needs a sibling zone {shape, size}), the zone deleted under one, both on one thing, a non-box zone under gi-volume/reflection-probe, a box with no size, a sphere with a size, @world-only flow on a thing's [x, y, z] kept, malformed waves", () => {
  const s = session();
  const noZone = s.call("create", { id: "a", components: { transform: tf([0, 0, 0]), water: {} } });
  const noZoneX = s.call("create", { id: "b", components: { transform: tf([0, 0, 0]), "water-exclusion": {} } });
  s.call("create", { id: "c", components: { transform: tf([0, 0, 0]), zone: box([2, 2, 2]), water: {} } });
  const dropZone = s.call("delete", { id: "c", component: "zone" });
  const both = s.call("create", { id: "d", components: { transform: tf([0, 0, 0]), zone: box([2, 2, 2]), water: {}, "water-exclusion": {} } });
  const sphereWater = s.call("create", { id: "e", components: { transform: tf([0, 0, 0]), zone: { shape: "sphere", radius: 2 }, water: {} } });
  const sphereGi = s.call("create", { id: "e-gi", components: { transform: tf([0, 0, 0]), zone: { shape: "sphere", radius: 2 }, "gi-volume": {} } });
  const noSize = s.call("create", { id: "f", components: { transform: tf([0, 0, 0]), zone: { shape: "box" } } });
  const sizedSphere = s.call("create", { id: "g", components: { transform: tf([0, 0, 0]), zone: { shape: "sphere", radius: 1, size: [1, 1, 1] } } });
  const flow3 = s.call("create", { id: "h", components: { transform: tf([0, 0, 0]), zone: box([2, 2, 2]), water: { flow: [0, 0.5, 1] } } });
  const waves = s.call("create", { id: "i", components: { transform: tf([0, 0, 0]), zone: box([2, 2, 2]), water: { waves: [{ amplitude: 1, wavelength: 4, direction: [0, 0] }] } } });
  const onWorld = s.call("set", { id: "@world", component: "zone", value: box([1, 1, 1]) });
  const o = { noZone: show(noZone), noZoneX: show(noZoneX), dropZone: show(dropZone), both: show(both), sphereWater: show(sphereWater), sphereGi: show(sphereGi), noSize: show(noSize), sizedSphere: show(sizedSphere), flow3: show(flow3), waves: show(waves), onWorld: show(onWorld) };
  const fixed = (r: any) => !r.ok && /on a thing needs a sibling zone \{shape, size\}/.test(r.refused?.fix ?? "");
  return [fixed(noZone) && fixed(noZoneX) && fixed(dropZone) && !both.ok && sphereWater.ok && !sphereGi.ok && sphereGi.refused?.code === "shape" && /box/.test(sphereGi.refused?.reason) && !noSize.ok && /needs size/.test(noSize.refused?.reason)
    && !sizedSphere.ok && flow3.ok && !waves.ok && onWorld.refused?.code === "thing-only", o]; });

await C("Z2g", "world-wide water is @world's: a thing whose zone is global and carries water is refused with the fix that says so; a global zone alone is taken", () => {
  const s = session();
  const r = s.call("create", { id: "sea", components: { transform: tf([0, 0, 0]), zone: { shape: "box", global: true }, water: {} } });
  const alone = s.call("create", { id: "everywhere", components: { transform: tf([0, 0, 0]), zone: { shape: "box", global: true } } });
  return [!r.ok && r.refused?.fix?.startsWith("world-wide water goes on @world: set {id:'@world', component:'water'") && alone.ok, { r: show(r), alone: show(alone) }]; });

await C("Z3", "priority orders overlapping bodies: the higher wins whatever the ids; equal priority, the later id; the list runs lowest first", () => {
  const s = session();
  s.call("create", { id: "a-high", components: { transform: tf([0, -5, 0]), zone: box([10, 10, 10], { priority: 5 }), water: { kind: "lake" } } });
  s.call("create", { id: "b-low", components: { transform: tf([0, -5, 0]), zone: box([10, 10, 10]), water: { kind: "pool" } } });
  s.call("create", { id: "c-tie", components: { transform: tf([20, -5, 0]), zone: box([10, 10, 10]), water: {} } });
  s.call("create", { id: "d-tie", components: { transform: tf([20, -5, 0]), zone: box([10, 10, 10]), water: {} } });
  const z = Z.zonesOf(s.st()), v = Z.waterVolumes(z);
  const at = W.mediumAt([0, -5, 0], v.waters, v.airs)?.id, tie = W.mediumAt([20, -5, 0], v.waters, v.airs)?.id;
  const order = z.bodies.map((b) => b.id);
  return [at === "a-high" && tie === "d-tie" && order.indexOf("a-high") > order.indexOf("b-low"), { at, tie, order }]; });

await C("Z3t", "a tie is never undefined: equal priority goes by entity id order (the later id wins), whatever order the things were made in", () => {
  const s = session();
  for (const id of ["m-tie", "c-tie", "x-tie", "a-tie"]) s.call("create", { id, components: { transform: tf([0, -5, 0]), zone: box([10, 10, 10], { priority: 3 }), water: {} } });
  const z = Z.zonesOf(s.st()), v = Z.waterVolumes(z), m = Z.mediumOf([0, -5, 0], z);
  return [m.body === "x-tie" && W.mediumAt([0, -5, 0], v.waters, v.airs)?.id === "x-tie" && z.bodies.map((b) => b.id).join() === "a-tie,c-tie,m-tie,x-tie", { m, order: z.bodies.map((b) => b.id) }]; });

await C("Z4w", "an exclusion beats @world's level too: a pocket below sea level is dry, the sea beside it wet; a pocket naming only a thing body leaves the sea wet", () => {
  const s = session();
  s.call("set", { id: "@world", component: "water", value: { level: 0, flow: [0.5, 0] } });
  s.call("create", { id: "hull", components: { transform: tf([0, -6, 0]), zone: box([4, 4, 4]), "water-exclusion": {} } });
  s.call("create", { id: "picky", components: { transform: tf([20, -6, 0]), zone: box([4, 4, 4], { priority: 5 }), "water-exclusion": { bodies: ["somewhere"] } } });
  const z = Z.zonesOf(s.st());
  const o = { hull: Z.mediumOf([0, -6, 0], z), sea: Z.mediumOf([6, -6, 0], z), picky: Z.mediumOf([20, -6, 0], z), above: Z.mediumOf([6, 1, 0], z) };
  return [o.hull.medium === "air" && o.hull.body === null && o.sea.medium === "water" && o.sea.body === "@world" && o.sea.level === 0 && JSON.stringify(o.sea.flow) === "[0.5,0,0]"
    && o.picky.body === "@world" && o.above.medium === "air", o]; });

await C("Z9", "the one reader: {medium, level, flow, body, priority}; a thing body above the sea decides there (the sea is lowest), its flow turned into the world by its own rotation, and it inherits nothing from @world's", () => {
  const s = session();
  s.call("set", { id: "@world", component: "water", value: { level: 0, flow: [9, 0], kind: "ocean" } });
  s.call("create", { id: "river", components: { transform: tf([0, -1, 0], [0, Math.SQRT1_2, 0, Math.SQRT1_2]), zone: box([10, 4, 10], { blend: 3, weight: 0.2 }), water: { level: 1.5, flow: [1, 0] } } });
  const m = Z.mediumOf([1, -1, 1], Z.zonesOf(s.st()));
  const near = (a: number[], b: number[]) => Array.isArray(a) && a.every((x, i) => Math.abs(x - b[i]) < 1e-9);
  return [JSON.stringify(Object.keys(m)) === JSON.stringify(["medium", "level", "flow", "body", "priority"]) && m.medium === "water" && m.body === "river" && m.priority === 0 && m.level === 0.5 && near(m.flow, [0, 0, -1]), m]; });

await C("Z4", "an exclusion inside a body makes mediumAt dry; one below the body's priority, or naming another body, leaves it wet", () => {
  const s = session();
  s.call("create", { id: "tank", components: { transform: tf([0, -10, 0]), zone: box([100, 20, 100], { priority: 2 }), water: {} } });
  s.call("create", { id: "room", components: { transform: tf([0, -5, 0]), zone: box([4, 4, 4], { priority: 2 }), "water-exclusion": {} } });
  s.call("create", { id: "weak", components: { transform: tf([20, -5, 0]), zone: box([4, 4, 4], { priority: 1 }), "water-exclusion": {} } });
  s.call("create", { id: "other", components: { transform: tf([-20, -5, 0]), zone: box([4, 4, 4], { priority: 9 }), "water-exclusion": { bodies: ["nothing-here"] } } });
  const v = Z.waterVolumes(Z.zonesOf(s.st()));
  const o = { room: W.mediumAt([0, -5, 0], v.waters, v.airs)?.id ?? null, beside: W.mediumAt([4, -5, 0], v.waters, v.airs)?.id ?? null,
    weak: W.mediumAt([20, -5, 0], v.waters, v.airs)?.id ?? null, other: W.mediumAt([-20, -5, 0], v.waters, v.airs)?.id ?? null };
  return [o.room === null && o.beside === "tank" && o.weak === "tank" && o.other === "tank", o]; });

await C("Z5", "a moving parent carries both: its body and the pocket under it move with it (world space through the parent chain), the old spot goes dry", () => {
  const s = session();
  s.call("create", { id: "sub", components: { transform: tf([0, 0, 0]) } });
  s.call("create", { id: "ballast", components: { transform: tf([0, -3, 0]), parent: { to: "sub" }, zone: box([6, 4, 6]), water: {} } });
  s.call("create", { id: "cabin", components: { transform: tf([0, -3, 0]), parent: { to: "sub" }, zone: box([2, 2, 2], { priority: 1 }), "water-exclusion": {} } });
  const before = Z.waterVolumes(Z.zonesOf(s.st()));
  const moved = s.call("set", { id: "sub", component: "transform", value: tf([50, -10, 0], [0, Math.SQRT1_2, 0, Math.SQRT1_2]) });
  const z = Z.zonesOf(s.st()), v = Z.waterVolumes(z);
  const o = { moved: show(moved), body: z.bodies.find((b) => b.id === "ballast")?.center, cabin: z.exclusions.find((x) => x.id === "cabin")?.center,
    wetBeside: W.mediumAt([52, -13, 0], v.waters, v.airs)?.id ?? null, dryCabin: W.mediumAt([50, -13, 0], v.waters, v.airs)?.id ?? null,
    oldWet: W.mediumAt([2, -3, 0], before.waters, before.airs)?.id ?? null, oldNow: W.mediumAt([2, -3, 0], v.waters, v.airs)?.id ?? null };
  const near = (a: number[], b: number[]) => a && a.every((x, i) => Math.abs(x - b[i]) < 1e-9);
  return [moved.ok && near(o.body, [50, -13, 0]) && near(o.cabin, [50, -13, 0]) && o.wetBeside === "ballast" && o.dryCabin === null && o.oldWet === "ballast" && o.oldNow === null, o]; });

await C("Z6", "@world.water is as it was: stored as sent, read by terrainshape's waterParams as before, one global body zonesOf leaves out of the volumes; a level is still required there, and its flow is still [x, z]", () => {
  const s = session();
  const value = { level: 1.5, color: 0x1d5a6e, opacity: 0.8, kind: "ocean", flow: [0.2, 0] };
  const r = s.call("set", { id: "@world", component: "water", value });
  const stored = s.st().entities["@world"].c.water; const z = Z.zonesOf(s.st());
  const noLevel = s.call("set", { id: "@world", component: "water", value: { color: 0x1d5a6e } });
  const flow3 = s.call("set", { id: "@world", component: "water", value: { level: 1, flow: [0, 0, 1] } });
  const o = { r: show(r), stored, read: TS.waterParams({ water: stored }), bodies: z.bodies.map((b) => `${b.id}:${b.global}:${b.top}`), volumes: Z.waterVolumes(z).waters.length, noLevel: show(noLevel), flow3: show(flow3) };
  return [r.ok && JSON.stringify(stored) === JSON.stringify(value) && JSON.stringify(o.read) === JSON.stringify({ level: 1.5, color: "#1d5a6e", opacity: 0.8 })
    && o.bodies.join() === "@world:true:1.5" && o.volumes === 0 && !noLevel.ok && /needs level/.test(noLevel.refused?.reason) && !flow3.ok, o]; });

await C("Z7", "the client rebuilds only on what the bodies read: a zone/water/water-exclusion change, a holder's or its carrier's pose or parent, @world.water, a reset; never an unrelated thing, a holder's label, or the sky", () => {
  const ents = { fresh: { zone: box([1, 1, 1]), water: {} }, pool: { zone: box([1, 1, 1]), water: {}, parent: { to: "boat" } }, boat: {}, chair: {}, room: { zone: box([1, 1, 1]), "water-exclusion": {} } };
  const owners = new Set(["pool", "room"]);
  const T = (ev: any) => Z.zoneChangeTouches(ev, ents, owners);
  const yes = [{ type: "reset" }, { type: "hydrated" }, { type: "world", key: "water" }, { type: "change", id: "pool", what: "comp", comp: "water" }, { type: "change", id: "fresh", what: "comp", comp: "zone" },
    { type: "change", id: "boat", what: "pose" }, { type: "change", id: "pool", what: "parent" }, { type: "change", id: "room", what: "gone" }, { type: "change", id: "pool", what: "comp", comp: "water-exclusion" }];
  const no = [{ type: "change", id: "chair", what: "pose" }, { type: "change", id: "chair", what: "comp", comp: "label" }, { type: "change", id: "pool", what: "comp", comp: "label" },
    { type: "world", key: "sky" }, { type: "change", id: "chair", what: "born" }];
  return [yes.every(T) && !no.some(T), { yes: yes.map(T), no: no.map(T) }]; });

await C("Z8", "attenuation converts to upstream's σ per metre exactly (σ = −ln(c) / d, KHR_materials_volume); scatterColor rides as the scatter; absent, waterParams' own", () => {
  const s = session();
  s.call("create", { id: "clear", components: { transform: tf([0, -2, 0]), zone: box([4, 4, 4]), water: { attenuationColor: [Math.exp(-0.16 * 10), Math.exp(-0.055 * 10), Math.exp(-0.025 * 10)], attenuationDistance: 10, scatterColor: [0.1, 0.2, 0.3] } } });
  s.call("create", { id: "plain", components: { transform: tf([10, -2, 0]), zone: box([4, 4, 4]), water: {} } });
  const v = Z.waterVolumes(Z.zonesOf(s.st())); const c = v.waters.find((w) => w.id === "clear"), p = v.waters.find((w) => w.id === "plain");
  const near = (a: number[], b: number[]) => a.every((x, i) => Math.abs(x - b[i]) < 1e-12);
  return [near(c.absorption, [0.16, 0.055, 0.025]) && near(c.scatter, [0.1, 0.2, 0.3]) && JSON.stringify(p.absorption) === JSON.stringify(W.waterParams({}).absorption), { clear: c.absorption, plain: p.absorption }]; });

await C("Z10", "the GPU fog's uniforms are the law's: each pocket's mask clears @world's level and exactly the bodies at or below its priority (only its bodies when named), slot for slot as excludes() says; the shader reads that mask", () => {
  const s = session();
  s.call("set", { id: "@world", component: "water", value: { level: 0 } });
  s.call("create", { id: "low", components: { transform: tf([0, -5, 0]), zone: box([20, 10, 20]), water: {} } });
  s.call("create", { id: "high", components: { transform: tf([0, -5, 0]), zone: box([20, 10, 20], { priority: 5 }), water: {} } });
  s.call("create", { id: "mid", components: { transform: tf([0, -5, 0]), zone: box([2, 2, 2], { priority: 2 }), "water-exclusion": {} } });
  s.call("create", { id: "named", components: { transform: tf([5, -5, 0]), zone: box([2, 2, 2], { priority: 9 }), "water-exclusion": { bodies: ["high"] } } });
  s.call("create", { id: "sealevel", components: { transform: tf([-5, -5, 0]), zone: box([2, 2, 2], { priority: 9 }), "water-exclusion": { bodies: ["@world"] } } });
  const z = Z.zonesOf(s.st()), v = Z.waterVolumes(z), f = Z.fogSlots(v), lim = Z.fogSlots(v, { maxWater: 1 });
  const law = (slots: any) => slots.airs.map((a: any) => [{ id: "@world", priority: -Infinity }, ...slots.waters].reduce((m: number, w: any, i: number) => (W.excludes(a, w) ? m | (1 << i) : m), 0));
  const src = fs.readFileSync(path.join(ENGINE, "client/lib/realize/water-volumes.js"), "utf8");
  const reads = ["const fogFn", "export const dryAt"].every((k) => { const i = src.indexOf(k); return i >= 0 && /clears\(/.test(src.slice(i, src.indexOf("\n});", i))); });
  const o = { airs: f.airs.map((a: any) => a.id), masks: f.masks, law: law(f), lim: { waters: lim.waters.map((w: any) => w.id), masks: lim.masks }, writes: /fogSlots\(/.test(src) && /dryExtent\.array\[i\]\.set\([^)]*mask/.test(src), reads };
  return [o.airs.join() === "mid,named,sealevel" && o.masks.join() === "3,4,1" && o.law.join() === o.masks.join() && o.lim.waters.join() === "high" && o.lim.masks.join() === "1,2,1" && o.writes && o.reads, o]; });

await C("Z11", "the client's level asks mediumOf: worldLevelAt is null in a pocket below sea level (a pocket naming only a thing body leaves it), the level beside it, above it and in a world with no pockets (unchanged)", () => {
  const s = session();
  s.call("set", { id: "@world", component: "water", value: { level: 0 } });
  const none = Z.zonesOf(s.st());
  s.call("create", { id: "room", components: { transform: tf([0, -6, 0]), zone: box([4, 4, 4]), "water-exclusion": {} } });
  s.call("create", { id: "picky", components: { transform: tf([20, -6, 0]), zone: box([4, 4, 4], { priority: 5 }), "water-exclusion": { bodies: ["somewhere"] } } });
  const z = Z.zonesOf(s.st()), L = (p: number[], zz = z) => Z.worldLevelAt(p, zz, 0);
  const o = { room: L([0, -7.5, 0]), beside: L([6, -7.5, 0]), above: L([0, 3, 0]), picky: L([20, -7.5, 0]), none: [L([0, -7.5, 0], none), L([0, 3, 0], none)], noLevel: Z.worldLevelAt([0, -7.5, 0], z, null) };
  return [o.room === null && o.beside === 0 && o.above === 0 && o.picky === 0 && o.none.join() === "0,0" && o.noLevel === null, o]; });

await C("Z15", "a thing's water in a pocket is not @world's: worldLevelAt is null where a pocket keeps @world out, even with a lower thing body inside it; a thing body over the open sea leaves the level as it is", () => {
  const s = session();
  s.call("set", { id: "@world", component: "water", value: { level: 10 } });
  s.call("create", { id: "dome", components: { transform: tf([0, 5, 0]), zone: box([10, 10, 10]), "water-exclusion": {} } });
  s.call("create", { id: "pool", components: { transform: tf([0, 1, 0]), zone: box([4, 2, 4], { priority: 5 }), water: {} } });
  s.call("create", { id: "lagoon", components: { transform: tf([30, 1, 0]), zone: box([4, 2, 4], { priority: 5 }), water: {} } });
  const z = Z.zonesOf(s.st());
  const o = { pool: Z.worldLevelAt([0, 1, 0], z, 10), poolMedium: Z.mediumOf([0, 1, 0], z).body, dry: Z.worldLevelAt([3, 1, 3], z, 10), lagoon: Z.worldLevelAt([30, 1, 0], z, 10), sea: Z.worldLevelAt([60, 1, 0], z, 10) };
  return [o.poolMedium === "pool" && o.pool === null && o.dry === null && o.lagoon === 10 && o.sea === 10, o]; });

await C("Z16", "the authority's walk reads the pockets: under @world's level 5, a dry dome over flat ground; a walk under a beam 5.7 m up inside it is taken (a walker's box), the same walk outside the dome is a swimmer's and meets the beam's twin", () => {
  const s = session();
  s.call("set", { id: "@world", component: "terrain", value: { amplitude: 0, size: 80 } });
  s.call("set", { id: "@world", component: "water", value: { level: 5 } });
  s.call("create", { id: "dome", components: { transform: tf([-10, 3, 0]), zone: box([12, 8, 12]), "water-exclusion": {} } });
  const beam = (id: string, x: number) => s.call("create", { id, components: { mesh: { shape: "box", size: [1, 0.4, 6] }, transform: { pos: [x, 5.7, 0] } } });
  const mk = [beam("beam", -10), beam("twin", 10)];
  const walk = (x0: number) => { const r = [s.call("move", { to: [x0 - 3, 0, 0], teleport: true })]; for (let x = x0 - 2.5; x <= x0 + 3; x += 0.5) r.push(s.call("move", { to: [x, 0, 0] })); return r; };
  const dome = walk(-10), sea = walk(10);
  return [mk.every((r) => r.ok) && dome.every((r) => r.ok) && sea.some((r) => r.refused?.code === "solid" && /twin/.test(r.refused.reason)),
    { mk: mk.map(show), dome: dome.filter((r) => !r.ok).map(show).slice(0, 2), sea: sea.filter((r) => !r.ok).map(show).slice(0, 2) }]; });

// the water math's expectations, on bodies and pockets built through zone.js (a thing's zone, not a hand-made box)
await C("ZM", "math-test on zone-built bodies: wet/dry boundaries, a pocket, a rotated pocket, ascent to the float, diving, a half-size body, waves", () => {
  const s = session(); const FLOAT = MV.floatDepth(MV.MOVER.body.height); const bad: string[] = [];
  const eq = (k: string, a: any, b: any) => { if (a !== b) bad.push(`${k}: ${a} != ${b}`); }, ok = (k: string, c: boolean) => { if (!c) bad.push(k); };
  s.call("create", { id: "sea", components: { transform: tf([0, -10, 0]), zone: box([100, 20, 100]), water: {} } });
  s.call("create", { id: "box1", components: { transform: tf([0, -5, 0]), zone: box([4, 4, 4]), "water-exclusion": {} } });
  const v = Z.waterVolumes(Z.zonesOf(s.st())), water = v.waters[0], [b1] = v.airs;
  { const bad = W.waterParams({ size: [NaN, 0, Infinity], waves: [null], absorption: [NaN, 0, 1] });
    ok("malformed size/absorption come out finite", bad.size.every(Number.isFinite) && bad.absorption.every(Number.isFinite)); }
  eq("above", W.mediumAt([0, 2, 0], [water], []), null); eq("outside", W.mediumAt([70, -5, 0], [water], []), null);
  eq("in the pocket", W.mediumAt([0, -5, 0], [water], [b1]), null); eq("beside it", W.mediumAt([4, -5, 0], [water], [b1]), water);
  s.call("create", { id: "turned", components: { transform: tf([0, -5, 0], [0, Math.SQRT1_2, 0, Math.SQRT1_2]), zone: box([8, 2, 2]), "water-exclusion": {} } });
  const air = (id: string) => Z.waterVolumes(Z.zonesOf(s.st())).airs.find((a) => a.id === id);
  eq("rotated: dry along its long side", W.mediumAt([0, -5, 3], [water], [air("turned")]), null);
  let st = { pos: [0, -4, 0], velocity: [0, 0, 0] } as any;
  for (let i = 0; i < 300; i++) st = W.swimStep(st.pos, st.velocity, { direction: [0, 1, 0], rise: true }, water, 1 / 60, i / 60);
  eq("surfaced", st.mode, "surface"); ok("floats at the mover's depth", Math.abs(st.pos[1] + FLOAT) < 1e-8);
  for (let i = 0; i < 60; i++) st = W.swimStep(st.pos, st.velocity, { direction: [0, -1, 0], dive: true }, water, 1 / 60, i / 60);
  ok("dived", st.pos[1] < -2); eq("swimming", st.mode, "swim");
  let half = { pos: [0, -4, 0], velocity: [0, 0, 0] } as any;
  for (let i = 0; i < 300; i++) half = W.swimStep(half.pos, half.velocity, { direction: [0, 1, 0], rise: true, stature: 0.5 }, water, 1 / 60, i / 60);
  eq("half surfaced", half.mode, "surface"); ok("half floats half as deep", Math.abs(half.pos[1] + FLOAT / 2) < 1e-8);
  s.call("set", { id: "sea", component: "water", value: { waves: [{ amplitude: 0.4, wavelength: 10, direction: [1, 0], phase: Math.PI / 2 }] } });
  const wavy = Z.waterVolumes(Z.zonesOf(s.st())).waters[0];
  ok("a wave crest", Math.abs(W.waveHeight(wavy, 0, 0, 0) - 0.4) < 1e-10);
  ok("the body's box spans its zone", water.top === 0 && water.bottom === -20);
  return [!bad.length, bad]; });

// a body is tested in its own frame, as a pocket is (review finding 2)
const YAW90 = [0, Math.SQRT1_2, 0, Math.SQRT1_2];
const longZ = (v: any, id: string) => { const w = v.waters.find((x: any) => x.id === id);
  return { alongZ: W.mediumAt([0, -1, 4], v.waters, v.airs)?.id ?? null, alongX: W.mediumAt([4, -1, 0], v.waters, v.airs)?.id ?? null, box: w && Z.waterBox?.(w), heading: w && Z.headingOf?.(w.q) }; };
const isLongZ = (o: any) => Math.abs(o.heading - Math.PI / 2) < 1e-9 && o.alongZ !== null && o.alongX === null
  && o.box && [[-1, -2, -5], [1, 0, 5]].every((want, k) => want.every((x, i) => Math.abs((k ? o.box.max : o.box.min)[i] - x) < 1e-9));
await C("Z12", "a yawed 10 × 2 × 2 body is wet along its own long axis and dry across it (mediumAt), and the fog's box (waterBox) is its world box", () => {
  const s = session(); s.call("create", { id: "trough", components: { transform: tf([0, -1, 0], YAW90), zone: box([10, 2, 2]), water: {} } });
  const o = longZ(Z.waterVolumes(Z.zonesOf(s.st())), "trough"); return [isLongZ(o), o]; });
await C("Z13", "a turning carrier turns its body: a 10 × 2 × 2 body on a raft yawed a quarter turn lies along the world's z", () => {
  const s = session(); s.call("create", { id: "raft", components: { transform: tf([0, 0, 0]) } });
  s.call("create", { id: "hold", components: { transform: tf([0, -1, 0]), parent: { to: "raft" }, zone: box([10, 2, 2]), water: {} } });
  const turned = s.call("set", { id: "raft", component: "transform", value: tf([0, 0, 0], YAW90) });
  const o = { turned: show(turned), ...longZ(Z.waterVolumes(Z.zonesOf(s.st())), "hold") }; return [turned.ok && isLongZ(o), o]; });

await C("Z14", "the doc says what the code does: water-exclusion.docs.bodies never says @world's level is kept out 'always' (a named list without @world leaves the level wet: Z4w, Z11)", async () => {
  const CS = await import(TREE + "shared/protocol/component-spec.js"); const doc = CS.COMPONENTS["water-exclusion"].docs.bodies;
  return [!/always/.test(doc) && /only those named/.test(doc) && /@world/.test(doc), doc]; });

await C("Z15", "audio-volume and @world.speech (#67): create-world seeds proximity defaults; audio-volume needs bounded zone, respects disabled, and validates shapes/bounds", () => {
  const s = session();
  const seeded = s.st().entities?.["@world"]?.c?.speech;
  const noZone = s.call("create", { id: "av-nozone", components: { transform: tf([0, 0, 0]), "audio-volume": { inOut: 0 } } });
  const globalAv = s.call("create", { id: "av-global", components: { transform: tf([0, 0, 0]), zone: { shape: "box", global: true }, "audio-volume": { inOut: 0 } } });
  const badInOut = s.call("create", { id: "av-bad", components: { transform: tf([0, 0, 0]), zone: box([4, 4, 4]), "audio-volume": { inOut: 2 } } });
  const badRange = s.call("create", { id: "av-range", components: { transform: tf([0, 0, 0]), zone: box([4, 4, 4]), "audio-volume": { near: 30, radius: 10 } } });
  const booth = s.call("create", { id: "booth", components: { transform: tf([10, 0, 0]), zone: box([4, 4, 4]), "audio-volume": { label: "Booth", inOut: 0, outIn: 0 } } });
  const sphere = s.call("create", { id: "dome", components: { transform: tf([30, 0, 0]), zone: { shape: "sphere", radius: 3 }, "audio-volume": { label: "Dome", inOut: 0.5, radius: 40 } } });
  const dropZone = s.call("delete", { id: "booth", component: "zone" });
  const vols1 = Z.audioVolumesOf(s.st());
  const inBooth = Z.audioVolumeAt(vols1, [10, 0, 0])?.id;
  const inDome = Z.audioVolumeAt(vols1, [32, 0, 0])?.id;
  const outDome = Z.audioVolumeAt(vols1, [34, 0, 0])?.id ?? null;
  s.call("set", { id: "booth", component: "disabled", value: true });
  const inDisabled = Z.audioVolumeAt(Z.audioVolumesOf(s.st()), [10, 0, 0])?.id ?? null;
  const badWorldSpeech = s.call("set", { id: "@world", component: "speech", value: { proximity: true, near: 30, radius: 10 } });
  const okWorldSpeech = s.call("set", { id: "@world", component: "speech", value: { proximity: false, near: 3, radius: 20 } });
  const o = { seeded, noZone: show(noZone), globalAv: show(globalAv), badInOut: show(badInOut), badRange: show(badRange), booth: show(booth), sphere: show(sphere), dropZone: show(dropZone), inBooth, inDome, outDome, inDisabled, badWorldSpeech: show(badWorldSpeech), okWorldSpeech: show(okWorldSpeech) };
  return [
    seeded?.proximity === true && seeded?.near === 3 && seeded?.radius === 20
    && noZone.refused?.code === "needs" && globalAv.refused?.code === "shape" && !badInOut.ok && !badRange.ok
    && booth.ok && sphere.ok && dropZone.refused?.code === "needs"
    && inBooth === "booth" && inDome === "dome" && outDome === null && inDisabled === null
    && !badWorldSpeech.ok && okWorldSpeech.ok,
    o,
  ]; });

await C("Z17", "C-0 moving 4-shape zones: mediumAt stays dry inside a cylinder water-exclusion parented to a moving motion boat, swims inside a sphere water zone, and refuses moving gi-volume/reflection-probe", () => {
  const s = session();
  const T0 = 1_000_000;
  s.call("create", { id: "sea", components: { transform: tf([0, -5, 0]), zone: box([100, 10, 100]), water: {} } });
  const boat = s.call("create", { id: "boat", components: { transform: tf([0, -2, 0]), motion: { type: "path", points: [[0, -2, 0], [20, -2, 0]], speed: 10, loop: "once", t0: T0 } } });
  const hull = s.call("create", { id: "hull", components: { transform: tf([0, 0, 0]), parent: { to: "boat" }, zone: { shape: "cylinder", radius: 2, height: 4, priority: 2 }, "water-exclusion": {} } });
  const orb = s.call("create", { id: "orb", components: { transform: tf([0, 10, 0]), zone: { shape: "sphere", radius: 3 }, water: {} } });
  // At T0 + 1000 ms, boat has moved 10 m along +X to [10, -2, 0]
  const zCached = Z.zonesOf(s.st()), zNow = Z.zonesAt(s.st(), zCached, T0 + 1000), vNow = Z.waterVolumes(zNow);
  const dryMoved = W.mediumAt([10, -2, 0], vNow.waters, vNow.airs)?.id ?? null;
  const wetCornerMoved = W.mediumAt([11.8, -2, 1.8], vNow.waters, vNow.airs)?.id ?? null; // outside cylinder radius 2 (1.8^2+1.8^2=6.48 > 4)
  const wetOldSpot = W.mediumAt([0, -2, 0], vNow.waters, vNow.airs)?.id ?? null;
  const wetOrbCenter = W.mediumAt([0, 10, 0], vNow.waters, vNow.airs)?.id ?? null;
  const dryOrbCorner = W.mediumAt([2.5, 12.5, 0], vNow.waters, vNow.airs)?.id ?? null; // outside sphere radius 3 (2.5^2+2.5^2=12.5 > 9)
  // Moving physics-volume and audio-volume advance via physicsVolumesAt / audioVolumesNow
  s.call("create", { id: "deck-slow", components: { transform: tf([0, 0, 0]), parent: { to: "boat" }, zone: box([4, 4, 4]), "physics-volume": { kind: "speed", factor: 0.4 } } });
  s.call("create", { id: "cabin-av", components: { transform: tf([0, 0, 0]), parent: { to: "boat" }, zone: box([4, 4, 4]), "audio-volume": { inOut: 0, label: "Cabin" } } });
  const pvCached = Z.physicsVolumesOf(s.st()), pvNow = Z.physicsVolumesAt(s.st(), pvCached, T0 + 1000);
  const slowMoved = Z.speedFactorAt(pvNow, [10, -2, 0]), slowOld = Z.speedFactorAt(pvNow, [0, -2, 0]);
  const avCached = Z.audioVolumesOf(s.st()), avNow = Z.audioVolumesNow(s.st(), avCached, T0 + 1000);
  const cabinMoved = Z.audioVolumeAt(avNow, [10, -2, 0])?.id ?? null, cabinOld = Z.audioVolumeAt(avNow, [0, -2, 0])?.id ?? null;
  // Static zones refused under whole-entity motion / openable, but allowed under part-only openable.part and motion:fan
  const giMoving = s.call("create", { id: "gi-bad", components: { transform: tf([0, 0, 0]), parent: { to: "boat" }, zone: box([4, 4, 4]), "gi-volume": {} } });
  s.call("create", { id: "door", components: { transform: tf([0, 0, 0]), openable: { open: false } } });
  const rpDoor = s.call("create", { id: "rp-bad", components: { transform: tf([0, 0, 0]), parent: { to: "door" }, zone: box([4, 4, 4]), "reflection-probe": {} } });
  s.call("create", { id: "house", components: { transform: tf([0, 0, 0]), openable: { part: "front-door", open: false }, "motion:fan": { type: "spin", axis: [0, 1, 0], speed: 1 } } });
  const giHouse = s.call("create", { id: "gi-house", components: { transform: tf([0, 0, 0]), parent: { to: "house" }, zone: box([4, 4, 4]), "gi-volume": {} } });
  const globalExcl = s.call("create", { id: "gx", components: { transform: tf([0, 0, 0]), zone: { shape: "box", global: true }, "water-exclusion": {} } });
  const o = { boat: show(boat), hull: show(hull), orb: show(orb), dryMoved, wetCornerMoved, wetOldSpot, wetOrbCenter, dryOrbCorner, slowMoved, slowOld, cabinMoved, cabinOld, giMoving: show(giMoving), rpDoor: show(rpDoor), giHouse: show(giHouse), globalExcl: show(globalExcl) };
  return [boat.ok && hull.ok && orb.ok && dryMoved === null && wetCornerMoved === "sea" && wetOldSpot === "sea"
    && wetOrbCenter === "orb" && dryOrbCorner === null
    && Math.abs(slowMoved - 0.4) < 1e-6 && slowOld === 1
    && cabinMoved === "cabin-av" && cabinOld === null
    && giMoving.refused?.code === "conflict" && rpDoor.refused?.code === "conflict" && giHouse.ok && globalExcl.refused?.code === "shape", o]; });

await C("Z18", "C-0 access.max 500, water splashes/ripples, non-humanoid splash fallback, and procedural mesh floor in mcpl/agent-ground.ts", async () => {
  const s = session();
  const accOk = s.call("set", { id: "@world", component: "access", value: { join: "anyone", max: 500, soft: 400 } });
  const accOver = s.call("set", { id: "@world", component: "access", value: { join: "anyone", max: 501 } });
  const wOk = s.call("create", { id: "pond", components: { transform: tf([0, -1, 0]), zone: { shape: "cylinder", radius: 3, height: 2 },
    water: { splashes: { scale: 1.5 }, ripples: { intensity: 2 } } } });
  const wOff = s.call("set", { id: "@world", component: "water", value: { level: 0, splashes: false, ripples: false } });
  const wBad = s.call("set", { id: "@world", component: "water", value: { level: 0, splashes: { scale: 9 } } });
  const wUnread = s.call("set", { id: "@world", component: "water", value: { level: 0, splashes: { color: 0xe6f2f8 } } });
  // Non-humanoid body (empty parts) plunging into water triggers both splash and ripple
  const SL = await import(TREE + "shared/splash-logic.js");
  const got = { ripples: 0, splashes: 0 };
  const T = SL.makeSplashTracker(() => 0, { ripple: () => { got.ripples++; }, splash: () => { got.splashes++; } });
  for (let i = 0; i < 20; i++) T.update([{ key: "cloud", root: [0, 1 - i * 0.15, 0], height: 0.6, parts: {} }], 1 / 60);
  // Procedural mesh box floor supports a walker in mcpl/agent-ground.ts
  const { AgentGround } = await import(ENGINE + "/mcpl/agent-ground.ts");
  const { navProbe, inWorld } = await import(ENGINE + "/mcpl/physics.ts");
  const world = "c0-mesh-test";
  const entities = new Map<string, any>([["deck", { id: "deck", model: "", pos: [0, 2, 0], yaw: 0, actor: "olive", mesh: { shape: "box", size: [6, 0.5, 6] } }]]);
  const ground = new AgentGround({ world, entities, mounts: new Map(), closed: false, isPart: () => false, eff: () => ({ ok: false }), serverNow: () => 0, noteMalformed: () => {}, heightAt: () => 0 } as any);
  await ground.syncSupport("deck");
  const probe = navProbe(() => 0);
  const topY = probe ? inWorld(world, () => probe.surfaceUnder(0, 0, 4)) : null;
  ground.dropSupport("deck");
  const o = { accOk: show(accOk), accOver: show(accOver), wOk: show(wOk), wOff: show(wOff), wBad: show(wBad), wUnread: show(wUnread), got, topY };
  return [accOk.ok && !accOver.ok && wOk.ok && wOff.ok && !wBad.ok && !wUnread.ok && got.ripples >= 1 && got.splashes >= 1 && topY != null && Math.abs(topY - 2.5) < 0.05, o]; });

await C("Z19", "C-0 pre-existing moving gi-volume doesn't lock boat/lamp renames, and SpeechGate updates standing listeners on moving private rooms while keeping the 250 ms hold", async () => {
  // 1. Old world with a pre-existing gi-volume under a moving boat: renaming boat or lamp succeeds, adding a new gi-volume still fails.
  const s = session();
  s.call("create", { id: "boat", components: { transform: tf([0, 0, 0]), motion: { type: "path", points: [[0, 0, 0], [20, 0, 0]], speed: 10, loop: "once", t0: 1_000_000 } } });
  // Simulate a pre-existing old-world lamp with gi-volume already under boat (via forkCopy, as an old log carries).
  D.forkCopy(s.w(), "olive", { requests: [{ verb: "create", args: { id: "lamp", components: { transform: tf([0, 0, 0]), parent: { to: "boat" }, zone: box([4, 4, 4]), "gi-volume": {} } } }] });
  const renameBoat = s.call("set", { id: "boat", component: "label", value: "Ferry" });
  const renameLamp = s.call("set", { id: "lamp", component: "label", value: "Lantern" });
  const newGi = s.call("create", { id: "lamp2", components: { transform: tf([0, 0, 0]), parent: { to: "boat" }, zone: box([4, 4, 4]), "gi-volume": {} } });

  // 2. SpeechGate: moving private room preserves 250 ms hold while moving, and notifies standing listener when it drifts off them.
  const { SpeechGate } = await import(ENGINE + "/server/speech-gate.ts");
  const T0 = 2_000_000;
  const s2 = session();
  s2.call("create", { id: "ferry", components: { transform: tf([0, 0, 0]), motion: { type: "path", points: [[0, 0, 0], [20, 0, 0]], speed: 10, loop: "once", t0: T0 } } });
  s2.call("create", { id: "booth", components: { transform: tf([0, 0, 0]), parent: { to: "ferry" }, zone: box([4, 4, 4]), "audio-volume": { inOut: 0, label: "Cabin" } } });
  const sent: any[] = [];
  const alice: any = { id: "alice", actorId: "alice", surface: "world", spectator: false, pose: { p: [0, 0, 0] }, ws: { readyState: 1, send: (raw: string) => sent.push(JSON.parse(raw)) } };
  const fakeWorld: any = {
    clients: new Set([alice]),
    log: { seq: 1, live: { state: () => s2.st(), entries: [] } },
    isAdmin: () => false,
    send: (c: any, msg: any) => sent.push(msg),
  };
  const gate = new SpeechGate(fakeWorld);
  try {
    // At T0, booth is centered at x=0 (covers [-2, 2]) → Alice at [0,0,0] is inside Cabin (private)
    gate.syncStates(T0, false);
    const enteredPriv = sent.at(-1)?.zone?.id === "booth" && sent.at(-1)?.zone?.inOut === 0;
    // At T0 + 100 ms, booth moved to x=1 (still covers Alice at x=0); Alice steps outside for 50 ms then check hold is NOT snapped (< 250 ms)
    alice.pose.p = [5, 0, 0];
    gate.syncStates(T0 + 100, false);
    const heldDuringFlicker = sent.at(-1)?.zone?.id === "booth" && sent.at(-1)?.zone?.inOut === 0;
    // Alice back at [0,0,0] at T0 + 150 ms (still inside booth at x=1.5), then stands still until booth drifts past her at T0 + 1000 ms (booth at x=10)
    alice.pose.p = [0, 0, 0];
    gate.syncStates(T0 + 150, false);
    gate.syncStates(T0 + 1000, false); // starts 250 ms debounce for exit
    gate.syncStates(T0 + 1300, false); // after 250 ms debounce, standing Alice is notified she left the private room!
    const leftAfterDrift = sent.at(-1)?.zone === null && sent.at(-1)?.privacyLost === true;

    // 3. Real-clock moveTimer: without any further syncStates calls, a fast moving private room drifting past a standing listener notifies them via moveTimer alone.
    const { until } = await import("../gate/wait.ts");
    const s3 = session();
    const realT0 = Date.now();
    s3.call("create", { id: "fast-ferry", components: { transform: tf([0, 0, 0]), motion: { type: "path", points: [[0, 0, 0], [30, 0, 0]], speed: 30, loop: "once", t0: realT0 } } });
    s3.call("create", { id: "fast-booth", components: { transform: tf([0, 0, 0]), parent: { to: "fast-ferry" }, zone: box([4, 4, 4]), "audio-volume": { inOut: 0, label: "FastCabin" } } });
    const sent3: any[] = [];
    const bob: any = { id: "bob", actorId: "bob", surface: "world", spectator: false, pose: { p: [0, 0, 0] }, ws: { readyState: 1, send: (raw: string) => sent3.push(JSON.parse(raw)) } };
    const gate3 = new SpeechGate({ clients: new Set([bob]), log: { seq: 1, live: { state: () => s3.st(), entries: [] } }, isAdmin: () => false, send: (_c: any, msg: any) => sent3.push(msg) } as any);
    let timerNotified = false;
    try {
      gate3.syncStates(realT0, false); // enters FastCabin and starts moveTimer; no more manual syncStates calls!
      await until("moveTimer notifies standing listener when moving room drifts away", () => sent3.some((m) => m.zone === null && m.privacyLost === true), { ms: 3000 });
      timerNotified = true;
    } finally {
      gate3.dispose();
    }
    const o = { renameBoat: show(renameBoat), renameLamp: show(renameLamp), newGi: show(newGi), enteredPriv, heldDuringFlicker, leftAfterDrift, timerNotified, lastMsg: sent.at(-1) };
    return [renameBoat.ok && renameLamp.ok && newGi.refused?.code === "conflict" && enteredPriv && heldDuringFlicker && leftAfterDrift && timerNotified, o];
  } finally {
    gate.dispose();
  }
});

console.log(`[zone-water-check] ${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
