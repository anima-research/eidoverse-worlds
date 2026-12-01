// test/protocol/physics-volume-check.ts — physics-volume {kind: speed, factor} on a zone (R 10-28 item 50; Godot Area3D, Unreal
// Physics Volume): the door, shared/zone.js's reader, the one mover (walk, wade, swim, the 3D stroke) and the authority's track.
// The old name physics-area is refused, pointing to physics-volume (A10: renamed before deploy, R 11-09; no alias).
//   bun test/protocol/physics-volume-check.ts                 every case
//   bun test/protocol/physics-volume-check.ts --only A1,A3    just those
//   bun test/protocol/physics-volume-check.ts --tree <dir>    against another checkout's shared/ (a mutant, or the base); server/
//                                                            durable.ts and custody.ts stay this checkout's
//   bun test/protocol/physics-volume-check.ts --mutants       remove each rule in turn (a copy of the tree): its cases must go red
// @ts-nocheck
import "../harness/fixture-ids.ts";
import fs from "node:fs";
import path from "node:path";
import { ENGINE, scratch, copyTree } from "../gate/common.ts";
import { readLogBytes, appendDurable, putBlobFile } from "../../server/durable.ts";
import { custodyAt, modLogAt } from "../../server/custody.ts";
import { labClock, pinned } from "../gate/clock.ts";
import { LAB_CATALOGUE, MODELS as LAB_MODELS } from "../harness/labmodels.js";

const argv = process.argv.slice(2);
const opt = (k: string) => { const i = argv.indexOf(`--${k}`); return i >= 0 ? argv[i + 1] : undefined; };
const MUTANTS: [string, string, string, string, string[]][] = [
  ["the walk ignores the volume", "mover.js", "const k = env.speedAt ? volumeFactor(env.speedAt(pos, st0?.swimming ? \"swim\" : \"walk\")) : 1;", "const k = 1;", ["A3", "A5"]],
  ["the 3D stroke ignores the volume", "mover.js", "* volumeFactor(water.factor) *", "*", ["A3"]],
  ["the track never widens", "protocol/authority/bodyverbs.js", "tokensAfter(me.tokens, now - (me.ts ?? now), k)", "tokensAfter(me.tokens, now - (me.ts ?? now))", ["A4", "A5"]],
  ["the track narrows in mud", "mover.js", "k = Math.max(1, volumeFactor(factor));", "k = volumeFactor(factor);", ["A4"]],
  ["the lowest priority wins", "zone.js", "for (let i = (volumes?.length ?? 0) - 1; i >= 0; i--) { const a = volumes[i];", "for (let i = 0; i < (volumes?.length ?? 0); i++) { const a = volumes[i];", ["A2"]],
  ["any zone holds a volume", "protocol/authority/checks.js", "if (c[\"physics-volume\"] !== undefined && !(c.zone?.shape === \"box\" || c.zone?.global === true)) return", "if (false) return", ["A1"]],
  ["modes are ignored", "zone.js", "if (a.kind !== \"speed\" || (mode && a.modes && !a.modes.includes(mode))) continue;", "if (a.kind !== \"speed\") continue;", ["A6"]],
  ["the walk asks no mode", "mover.js", "env.speedAt(pos, st0?.swimming ? \"swim\" : \"walk\")", "env.speedAt(pos)", ["A6"]],
  ["any modes pass the door", "protocol/authority/checks.js", "if (pa?.modes !== undefined && !(Array.isArray(pa.modes) && pa.modes.length && pa.modes.every((m) => VOLUME_MODES.includes(m)))) {", "if (false) {", ["A7"]],
  ["the old name gets no pointer", "protocol/authority/checks.js", "name === \"physics-area\" ? [\"physics-volume\"] :", "false ? [] :", ["A10"]],
  ["CONTROL (no-op: must stay green)", "zone.js", "export function zonesOf(st, { poseOf = (id) => worldPose(st, id) } = {}) {", "export function  zonesOf(st, { poseOf = (id) => worldPose(st, id) } = {}) {", []],
];
async function runSelf(tree: string, only: string[] | null) {
  const r = Bun.spawnSync(["bun", path.join(ENGINE, "test/protocol/physics-volume-check.ts"), "--tree", tree, ...(only ? ["--only", only.join(",")] : [])], { cwd: ENGINE, env: { ...process.env, BUN_RUNTIME_TRANSPILER_CACHE_PATH: "0" } });
  return { code: r.exitCode, out: r.stdout.toString() + r.stderr.toString() };
}
if (argv.includes("--mutants")) {
  let bad = 0, ran = 0;
  for (const [name, file, find, repl, cases] of MUTANTS) {
    ran++; const d = scratch("pamut"); for (const sub of ["shared", "server"]) copyTree(path.join(ENGINE, sub), path.join(d, sub));
    const f = path.join(d, "shared", file); const src = fs.readFileSync(f, "utf8");
    if (src.split(find).length !== 2) { bad++; console.log(`FAIL mutant '${name}': its text isn't found exactly once in ${file} (the rule moved?)`); continue; }
    fs.writeFileSync(f, src.replace(find, repl));
    const r = await runSelf(d, cases.length ? cases : null);
    const redIds = [...r.out.matchAll(/^FAIL (\S+)/gm)].map((m) => m[1]);
    const good = cases.length ? r.code !== 0 && cases.every((c) => redIds.includes(c)) : r.code === 0;
    if (!good) bad++;
    console.log(`${good ? "ok  " : "FAIL"} mutant '${name}' → ${cases.length ? `red: ${redIds.join(",") || "(none)"} (want ${cases.join(",")})` : `exit ${r.code} (want 0)`}`);
    if (!good) console.log(r.out.split("\n").slice(-12).join("\n"));
  }
  console.log(`[physics-volume-check --mutants] ${ran} mutations run, ${bad} wrong (each must turn its cases red; the control must stay green)`); process.exit(bad ? 1 : 0);
}

const TREE = path.resolve(opt("tree") ?? ENGINE) + "/";
const imp = async (p: string) => { try { return await import(TREE + p); } catch (e) { return { __missing: String(e?.message ?? e).slice(0, 160) }; } };
const D = await import(TREE + "shared/protocol/authority.js");
D.fixtureIds?.(true);
const F = await import(TREE + "shared/protocol/fold.js");
const M = await import(TREE + "shared/mover.js");
const Z = await imp("shared/zone.js");
const ONLY = opt("only")?.split(",") ?? null;
const root = scratch("pvol");

function openWorld(name: string) {
  const logPath = path.join(root, "worlds", `${name}.jsonl`), storeDir = path.join(root, "store");
  const blobPath = (h: string) => path.join(storeDir, `${String(h).replace(/[^a-z0-9]/g, "-")}.json`);
  return D.worldOf({ catalogue: LAB_CATALOGUE, simModels: LAB_MODELS, name, entries: F.readLog(readLogBytes(logPath)).map(D.posAt), getBlob: (h: string) => JSON.parse(fs.readFileSync(blobPath(h), "utf8")),
    putBlob: (v: unknown) => { const s = F.jcs(v); const h = `sha256:${F.sha256(s)}`; putBlobFile(blobPath(h), s, h); return h; },
    now: () => pinned(), writeLine: (line: string) => appendDurable(logPath, line), presence: { bodies: {}, holds: {} }, savePresence: () => {}, scripts: null,
    custody: custodyAt(path.join(root, "keys", "custody.json")), ...modLogAt(path.join(root, "worlds", `${name}.mod.jsonl`)) });
}
const clock = labClock(); let N = 0;
const tf = (pos: number[], q = [0, 0, 0, 1], scale = [1, 1, 1]) => ({ pos, q, scale });
// a speed volume: a 40 × 4 × 40 m box centred at [0, 1, 0]
const PVOL = (factor: number, zone: any = { shape: "box", size: [40, 4, 40] }, pos = [0, 1, 0]) => ({ transform: tf(pos), zone, "physics-volume": { kind: "speed", factor } });
function session() {
  const name = `a${++N}`; let w: any = null; const Wd = () => (w ??= openWorld(name));
  const call = (verb: string, args: any = {}, actor = "olive", ms = 1000) => { clock.advance(ms);
    try { return D.request(Wd(), actor, verb, args); } catch (e) { return { crashed: `${e?.constructor?.name}: ${e?.message}`.slice(0, 200) }; } };
  call("create-world", { title: name });
  call("set", { id: "@world", component: "roles:vic", value: { role: "member" } });
  return { call, st: () => Wd().state(), w: Wd };
}
const show = (r: any) => (r?.crashed ? `CRASH ${r.crashed}` : r?.ok ? "ok" : `${r?.refused?.code}: ${String(r?.refused?.reason).slice(0, 160)}`);
const near = (a: number, b: number, e = 1e-9) => Math.abs(a - b) <= e;

let pass = 0, fail = 0;
async function C(id: string, what: string, fn: () => any) {
  if (ONLY && !ONLY.includes(id)) return;
  let r: any; try { r = await fn(); } catch (e) { r = [false, `threw: ${e?.stack ?? e}`]; }
  const [good, info] = Array.isArray(r) ? r : [r, undefined];
  if (good) { pass++; console.log(`ok   ${id} ${what}`); } else { fail++; console.log(`FAIL ${id} ${what}`); if (info !== undefined) console.log("     ", JSON.stringify(info).slice(0, 900)); }
}

await C("A1", "the door: physics-volume needs a sibling box (or global) zone, kind speed, factor 0.05..10; deleting the zone under one is refused", () => {
  const s = session(); const mk = (id: string, components: any) => s.call("create", { id, components });
  const r: any = { bare: mk("a", { transform: tf([0, 0, 0]), "physics-volume": { kind: "speed", factor: 2 } }), ball: mk("b", PVOL(2, { shape: "sphere", radius: 3 })),
    kind: mk("c", { ...PVOL(2), "physics-volume": { kind: "wind" } }), zero: mk("d", PVOL(0)), huge: mk("e", PVOL(20)),
    box: mk("f", PVOL(0.5)), global: mk("g", PVOL(1.5, { shape: "box", size: [1, 1, 1], global: true })), plain: mk("h", { ...PVOL(1), "physics-volume": { kind: "speed" } }) };
  r.unzone = s.call("delete", { id: "f", component: "zone" });
  return [!r.bare.ok && r.bare.refused?.code === "needs" && !r.ball.ok && !r.kind.ok && !r.zero.ok && !r.huge.ok && r.box.ok && r.global.ok && r.plain.ok && !r.unzone.ok,
    Object.fromEntries(Object.entries(r).map(([k, v]) => [k, show(v)]))]; });

await C("A2", "shared/zone.js: inside a box volume its factor, outside 1; the higher priority wins where two overlap; a turned, scaled box is read in its own frame; a global volume is everywhere; a switched-off one is nothing", () => {
  if (Z.__missing || !Z.physicsVolumesOf) return [false, Z.__missing ?? "no physicsVolumesOf"];
  const q45 = [0, Math.sin(Math.PI / 8), 0, Math.cos(Math.PI / 8)];
  const st = { entities: {
    mud: { c: PVOL(0.5, { shape: "box", size: [10, 4, 10] }) },
    pad: { c: { ...PVOL(3, { shape: "box", size: [2, 4, 2], priority: 5 }) } },
    low: { c: { ...PVOL(7, { shape: "box", size: [2, 4, 2], priority: -5 }) } },
    turned: { c: { transform: tf([50, 1, 0], q45, [2, 1, 1]), zone: { shape: "box", size: [4, 4, 1] }, "physics-volume": { kind: "speed", factor: 2 } } },
    off: { c: { ...PVOL(9, { shape: "box", size: [4, 4, 4] }, [100, 1, 0]), disabled: true } } } };
  const A = Z.physicsVolumesOf(st), at = (p: number[]) => Z.speedFactorAt(A, p);
  const r = { mud: at([4, 0.5, 4]), pad: at([0, 0.5, 0]), out: at([20, 0.5, 0]), above: at([0, 4, 0]), alongTurned: at([50 + 3 * Math.SQRT1_2, 1, -3 * Math.SQRT1_2]), acrossTurned: at([50 + 3 * Math.SQRT1_2, 1, 3 * Math.SQRT1_2]), off: at([100, 1, 0]),
    global: Z.speedFactorAt(Z.physicsVolumesOf({ entities: { g: { c: PVOL(1.5, { shape: "box", size: [1, 1, 1], global: true }) } } }), [999, 999, 999]) };
  return [r.mud === 0.5 && r.pad === 3 && r.out === 1 && r.above === 1 && r.alongTurned === 2 && r.acrossTurned === 1 && r.off === 1 && r.global === 1.5, r]; });

await C("A3", "the one mover: a walk, a run, a wade and a swim (the level's stroke) cover factor × their metres where env.speedAt says so; the 3D stroke (stepSwim) eases toward factor × its speed; no volume changes nothing", () => {
  const walk = (env: any, extra: any = {}) => M.stepWalk({ pos: [0, 0, 0], dir: [1, 0], dt: 0.5, ...extra }, env).moved;
  const pool = (lvl: number) => ({ floorAt: () => 0, waterAt: () => lvl });
  const x2 = { speedAt: () => 2 }, half = { speedAt: () => 0.5 };
  const r = { walk: [walk({}), walk(x2)], run: [walk({}, { run: true }), walk(x2, { run: true })], wade: [walk(pool(0.85)), walk({ ...pool(0.85), ...half })], swim: [walk(pool(3)), walk({ ...pool(3), ...x2 })] };
  const sw = (factor?: number) => { let v = [0, 0, 0], p = [0, -5, 0]; for (let i = 0; i < 200; i++) { const n = M.stepSwim(p, v, { direction: [1, 0, 0], dive: true }, { speed: 2.4, factor, surfaceAt: () => 0 }, 0.05); p = n.pos; v = n.velocity; } return v[0]; };
  const stroke = [sw(), sw(2), sw(0)];
  return [near(r.walk[1], 2 * r.walk[0]) && near(r.run[1], 2 * r.run[0]) && near(r.wade[1], 0.5 * r.wade[0]) && r.wade[0] < r.walk[0] && near(r.swim[1], 2 * r.swim[0])
    && near(stroke[0], 2.4, 1e-3) && near(stroke[1], 4.8, 1e-3) && near(stroke[2], 2.4, 1e-3), { r, stroke }]; });

await C("A4", "the authority's track: in a ×2 volume a body may cover twice the track (an 8 m step after a rest is taken; outside it is refused too-fast); in a ×0.5 volume the track doesn't narrow (a 4 m step is taken)", () => {
  const s = session(); s.call("create", { id: "pad", components: PVOL(2) });
  const r: any = { in0: s.call("move", { to: [-4, 0, 0] }, "vic") }; r.in8 = s.call("move", { to: [4, 0, 0] }, "vic", 3000);
  const t = session(); t.call("create", { id: "pad", components: PVOL(2, { shape: "box", size: [4, 4, 4] }, [-15, 1, 0]) });
  r.out0 = t.call("move", { to: [2, 0, 0] }, "vic"); r.out8 = t.call("move", { to: [10, 0, 0] }, "vic", 3000);
  const u = session(); u.call("create", { id: "mud", components: PVOL(0.5) });
  r.mud0 = u.call("move", { to: [-2, 0, 0] }, "vic"); r.mud4 = u.call("move", { to: [2, 0, 0] }, "vic", 3000);
  return [r.in0.ok && r.in8.ok && r.out0.ok && r.out8.refused?.code === "too-fast" && r.mud0.ok && r.mud4.ok, Object.fromEntries(Object.entries(r).map(([k, v]) => [k, show(v)]))]; });

await C("A5", "the mover and the authority agree: a run's strides in a ×2.5 volume (the shared mover's, 10 m/s, at 10 Hz for 2 s) are every one taken; the same strides outside the volume are refused once the track runs dry", () => {
  if (!Z.physicsVolumesOf) return [false, "no physicsVolumesOf"];
  const s = session(); s.call("create", { id: "jet", components: PVOL(2.5, { shape: "box", size: [80, 4, 20] }) });
  const A = Z.physicsVolumesOf(s.st()), env = { speedAt: (p: number[]) => Z.speedFactorAt(A, p) };
  let pos = [-10, 0, 0]; const path: number[][] = []; for (let i = 0; i < 20; i++) { pos = M.stepWalk({ pos, dir: [1, 0], dt: 0.1, run: true }, env).pos; path.push(pos); }
  const first = s.call("move", { to: [-10, 0, 0] }, "vic", 2000);
  const inside = path.map((p) => s.call("move", { to: p }, "vic", 100));
  const t = session(); t.call("create", { id: "jet", components: PVOL(2.5, { shape: "box", size: [80, 4, 20] }) });
  t.call("move", { to: [-10, 0, 15] }, "vic", 2000); const outside = path.map((p) => t.call("move", { to: [p[0], p[1], p[2] + 15] }, "vic", 100));
  const span = path.at(-1)[0] + 10;
  return [first.ok && near(span, 20, 1e-6) && inside.every((x) => x.ok) && outside.some((x) => x.refused?.code === "too-fast"),
    { span, inside: inside.filter((x) => !x.ok).map(show).slice(0, 3), outside: outside.filter((x) => !x.ok).length }]; });

await C("A6", "modes: a volume with modes ['swim'] slows a swim but not a walk or a wade (main's slow water: Mica 10-31, decision row 27); with no modes it answers every mode (walk and swim read it; climb and fly don't ask)", () => {
  const mk = (modes?: string[]) => Z.physicsVolumesOf({ entities: { p: { c: { ...PVOL(0.5, { shape: "box", size: [1, 1, 1], global: true }), "physics-volume": { kind: "speed", factor: 0.5, ...(modes ? { modes } : {}) } } } } });
  const swimOnly = mk(["swim"]), all = mk();
  const at = (A: any) => (p: number[], mode?: string) => Z.speedFactorAt(A, p, mode);
  const walk = (env: any) => M.stepWalk({ pos: [0, 0, 0], dir: [1, 0], dt: 0.5 }, env).moved;
  const pool = (lvl: number) => ({ floorAt: () => 0, waterAt: () => lvl });
  const r = { dry: [walk({}), walk({ speedAt: at(swimOnly) }), walk({ speedAt: at(all) })], wade: [walk(pool(0.85)), walk({ ...pool(0.85), speedAt: at(swimOnly) })],
    swim: [walk(pool(3)), walk({ ...pool(3), speedAt: at(swimOnly) })], reader: [at(swimOnly)([0, 0, 0], "swim"), at(swimOnly)([0, 0, 0], "walk"), at(all)([0, 0, 0], "walk")] };
  return [near(r.dry[1], r.dry[0]) && near(r.dry[2], 0.5 * r.dry[0]) && near(r.wade[1], r.wade[0]) && near(r.swim[1], 0.5 * r.swim[0])
    && r.reader[0] === 0.5 && r.reader[1] === 1 && r.reader[2] === 0.5, r]; });

await C("A7", "the door: modes is a non-empty list of walk | swim | fly | climb", () => {
  const s = session(); const mk = (id: string, modes: any) => s.call("create", { id, components: { ...PVOL(2), "physics-volume": { kind: "speed", factor: 2, modes } } });
  const r: any = { ok: mk("a", ["swim"]), two: mk("b", ["walk", "swim"]), empty: mk("c", []), bad: mk("d", ["dance"]), str: mk("e", "swim") };
  return [r.ok.ok && r.two.ok && !r.empty.ok && !r.bad.ok && !r.str.ok, Object.fromEntries(Object.entries(r).map(([k, v]) => [k, show(v)]))]; });

await C("A7b", "the door's words: a bad modes refusal names what it got and the modes it takes; a missing zone's fix works for a create (it names the create carrying both), not only a set on a thing the refused create never made", () => {
  const s = session();
  const bad: any = s.call("create", { id: "m", components: { ...PVOL(2), "physics-volume": { kind: "speed", factor: 2, modes: ["walk", "dance"] } } });
  const bare: any = s.call("create", { id: "z", components: { transform: tf([0, 0, 0]), "physics-volume": { kind: "speed", factor: 2 } } });
  const wet: any = s.call("create", { id: "w", components: { transform: tf([0, 0, 0]), water: { level: 1 } } });
  const fixOf = (r: any) => String(r?.refused?.fix ?? "");
  return [/dance/.test(bad?.refused?.reason ?? "") && /walk \| swim \| fly \| climb/.test(bad?.refused?.reason ?? "")
    && /a create carries it beside \(components: \{…, zone:/.test(fixOf(bare)) && /a create carries it beside/.test(fixOf(wet)),
    { bad: bad?.refused, bare: bare?.refused, wet: wet?.refused }]; });

await C("A8", "the track grows with the body: a size-2 body's run (the mover's, 8 m/s) at 10 Hz for 3 s is every stride taken; the same strides at size 1 are refused once the track runs dry", () => {
  const strides = (scale?: number) => { const s = session(), sz = scale ? { scale } : {}; s.call("move", { to: [-15, 0, 0], ...sz }, "vic", 2000);
    return Array.from({ length: 30 }, (_, i) => s.call("move", { to: [-15 + (i + 1) * 0.8, 0, 0], ...sz }, "vic", 100)); };
  const big = strides(2), small = strides();
  return [M.walkSpeed({ run: true, scale: 2 }) === 8 && big.every((x) => x.ok) && small.some((x) => x.refused?.code === "too-fast"),
    { big: big.filter((x) => !x.ok).map(show).slice(0, 2), small: small.filter((x) => !x.ok).length }]; });

await C("A9", "the track reads every mode: a walk-only ×3 volume under a higher-priority fly-only ×1 volume still widens a walker's track (a 12 m step after a rest is taken)", () => {
  const s = session();
  s.call("create", { id: "walkpad", components: { ...PVOL(3), "physics-volume": { kind: "speed", factor: 3, modes: ["walk"] } } });
  s.call("create", { id: "flypad", components: { ...PVOL(1, { shape: "box", size: [40, 4, 40], priority: 5 }), "physics-volume": { kind: "speed", factor: 1, modes: ["fly"] } } });
  const r: any = { first: s.call("move", { to: [-6, 0, 0] }, "vic") }; r.twelve = s.call("move", { to: [6, 0, 0] }, "vic", 5000);
  return [r.first.ok && r.twelve.ok, Object.fromEntries(Object.entries(r).map(([k, v]) => [k, show(v)]))]; });

await C("A10", "the old name physics-area is refused, pointing to physics-volume (renamed before deploy, R 11-09; no alias): a create, a set and a batch carrying it are refused schema, with did-you-mean physics-volume (didYouMean [physics-volume]); no thing holds it and no change is logged", () => {
  const s = session(), old = { kind: "speed", factor: 2 }, log = path.join(root, "worlds", `a${N}.jsonl`), entries = () => fs.readFileSync(log, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
  s.call("create", { id: "pond", components: { transform: tf([0, 1, 0]), zone: { shape: "box", size: [40, 4, 40] } } }); const before = JSON.stringify(s.st().entities), n0 = entries().length;
  const r: any = { create: s.call("create", { id: "mud", components: { transform: tf([0, 1, 0]), zone: { shape: "box", size: [40, 4, 40] }, "physics-area": old } }),
    set: s.call("set", { id: "pond", component: "physics-area", value: old }), batch: s.call("batch", { requests: [{ verb: "set", args: { id: "pond", component: "physics-area", value: old } }] }) };
  const named = Object.values(r).every((x: any) => x.refused?.code === "schema" && /did you mean 'physics-volume'/.test(String(x.refused.reason)) && JSON.stringify(x.refused.didYouMean) === '["physics-volume"]');
  const changed = entries().slice(n0).some((e: any) => e.kind === "change");
  return [named && !changed && JSON.stringify(s.st().entities) === before, { ...Object.fromEntries(Object.entries(r).map(([k, v]) => [k, show(v)])), changed, dym: r.set.refused?.didYouMean }]; });

console.log(`[physics-volume-check] ${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
