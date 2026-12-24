// test/shared/rot-test.ts — pure shared/ unit contracts consolidated from rot, rand, role-grammar, layers,
// own-names, text, replica-freeze, and replica-hierarchy.
//   BUN_RUNTIME_TRANSPILER_CACHE_PATH=0 bun test/shared/rot-test.ts
// @ts-nocheck
import "../harness/fixture-ids.ts";
import fs from "node:fs";
import path from "node:path";
import * as THREE from "three";
import { qNorm, qFromYaw, qMul, qRotate, qHeading, qWithHeading } from "../../shared/rot.js";
import { mulberry32, seededBytes } from "../../shared/rand.js";
import * as R from "../../shared/protocol/roles.js";
import { checkGrabbable } from "../../shared/grab.js";
import { checkStation } from "../../shared/socket-body.js";
import { layerOf } from "../../shared/layers.js";
import { inspectSchema, editOps } from "../../shared/edit-schema.js";
import { canonicalBone, validatePose, validateTracks, mergePose, puppetPose } from "../../shared/humanoid.js";
import { canonicalPoint } from "../../shared/contact.js";
import { canonicalLimb } from "../../shared/reach-wire.js";
import { rigFromGltf } from "../../mcpl/rig-bones.ts";
import { directionOf, layoutLines } from "../../shared/text.js";
import { scratchWorld, socketChild } from "../harness/scratch-world.ts";
import { makeReplica, wireState } from "../../shared/protocol/replica.js";
import { digest } from "../../shared/protocol/fold.js";
import { suite } from "../gate/suite.ts";

const S = suite("rot", { quiet: true });
const check = (name: string, cond: unknown, detail?: unknown) => S.check(name, cond, detail);

// ---- 1. rot (shared/rot.js vs three.js) ----
{
  const near = (a: number[] | undefined, b: number[], eps = 1e-12) => !!a && a.length === b.length && a.every((v, i) => Math.abs(v - b[i]) <= eps);
  const sameRot = (a: number[] | undefined, b: number[], eps = 1e-12) => !!a && (near(a, b, eps) || near(a, b.map((v) => -v), eps));
  const rnd = (() => { let s = 12345; return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296) - 0.5; })();
  const bad: Record<string, string | null> = {
    mul: null, rotate: null, yaw: null, heading: null, setHeading: null, keepTilt: null,
  };
  const wrap = (x: number) => Math.atan2(Math.sin(x), Math.cos(x));
  const up = (q: number[]) => qRotate(q, [0, 1, 0])[1];
  for (let i = 0; i < 200; i++) {
    const a = qNorm([rnd(), rnd(), rnd(), rnd()])!, b = qNorm([rnd(), rnd(), rnd(), rnd()])!, v = [rnd() * 9, rnd() * 9, rnd() * 9];
    const ta = new THREE.Quaternion(...a), tb = new THREE.Quaternion(...b);
    const m = new THREE.Quaternion().multiplyQuaternions(ta, tb);
    const gotMul = qMul(a, b), wantMul = [m.x, m.y, m.z, m.w];
    if (!bad.mul && !near(gotMul, wantMul, 1e-14)) bad.mul = `#${i} got=${JSON.stringify(gotMul)} want=${JSON.stringify(wantMul)}`;
    const tv = new THREE.Vector3(...v).applyQuaternion(ta);
    const gotRot = qRotate(a, v), wantRot = [tv.x, tv.y, tv.z];
    if (!bad.rotate && !near(gotRot, wantRot, 1e-12)) bad.rotate = `#${i} got=${JSON.stringify(gotRot)} want=${JSON.stringify(wantRot)}`;
    const yaw = rnd() * 12;
    const ty = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), yaw);
    const gotYaw = qFromYaw(yaw), wantYaw = [ty.x, ty.y, ty.z, ty.w];
    if (!bad.yaw && !sameRot(gotYaw, wantYaw, 1e-14)) bad.yaw = `#${i} yaw=${yaw} got=${JSON.stringify(gotYaw)} want=${JSON.stringify(wantYaw)}`;
    const f = new THREE.Vector3(0, 0, 1).applyQuaternion(ta);
    const gotHead = qHeading(a), wantHead = Math.atan2(f.x, f.z);
    if (!bad.heading && !(Math.abs(gotHead - wantHead) < 1e-13)) bad.heading = `#${i} got=${gotHead} want=${wantHead}`;
    const turned = qWithHeading(a, yaw)!;
    const gotTurnHead = qHeading(turned);
    if (!bad.setHeading && !(Math.abs(wrap(gotTurnHead - yaw)) < 1e-12)) bad.setHeading = `#${i} yaw=${yaw} got=${gotTurnHead}`;
    const upBefore = up(a), upAfter = up(turned);
    if (!bad.keepTilt && !(Math.abs(upAfter - upBefore) < 1e-12)) bad.keepTilt = `#${i} before=${upBefore} after=${upAfter}`;
  }
  check("qMul == three.multiply (200 random pairs)", bad.mul === null, bad.mul ?? "");
  check("qRotate == three.applyQuaternion (200 random vectors)", bad.rotate === null, bad.rotate ?? "");
  check("qFromYaw == axis-angle about +Y (200 random yaws)", bad.yaw === null, bad.yaw ?? "");
  check("qHeading == atan2 of facing (200 random quaternions)", bad.heading === null, bad.heading ?? "");
  check("qWithHeading sets heading (200 random samples)", bad.setHeading === null, bad.setHeading ?? "");
  check("qWithHeading keeps tilt (200 random samples)", bad.keepTilt === null, bad.keepTilt ?? "");
  for (const [name, q] of [["face down", qNorm([-Math.SQRT1_2, 0, 0, Math.SQRT1_2])!], ["on its back", qNorm([Math.SQRT1_2, 0, 0, Math.SQRT1_2])!]] as const)
    for (const yaw of [-2, 0.3, 3]) check(`heading of a thing ${name}, turned to ${yaw}`, Math.abs(qHeading(qWithHeading(q, yaw)!) - yaw) < 1e-12);
  check("qNorm refuses junk", [null, [1, 2, 3], [0, 0, 0, 0], [NaN, 0, 0, 1], "q", [1, 0, 0, Infinity]].every((q) => qNorm(q as any) === null));
}

// ---- 2. rand (shared/rand.js + LCG tripwire) ----
{
  const ROOT = path.join(import.meta.dir, "../..");
  { const r = mulberry32(12345), seen = new Set<number>(); let low = 0;
    for (let i = 0; i < 200_000; i++) { const v = r(); seen.add(v); if (Math.floor(v * 8) === 0) low++; }
    check("200,000 draws from seed 12345 are distinct but for birthday collisions (~5 expected): no short cycle", seen.size > 199_950, seen.size);
    check("…and an eighth of them fall in the lowest eighth (the old stream put 99.5% of seed % 8 at 0)", Math.abs(low / 200_000 - 1 / 8) < 0.005, low); }
  check("the stream is in [0, 1) and repeats from its seed", (() => { const a = mulberry32(7), b = mulberry32(7); for (let i = 0; i < 1000; i++) { const v = a(); if (!(v >= 0 && v < 1) || v !== b()) return false; } return true; })());
  check("mulberry32(1)'s first draw is the reference value (integer arithmetic, the same on every engine)", mulberry32(1)() === 0.6270739405881613, mulberry32(1)());
  { const b = seededBytes(3), x = b(4096), c = new Set(x);
    check("seededBytes gives n bytes per call, spread over all 256 values", x.length === 4096 && c.size === 256 && b(3).length === 3, c.size); }

  const M = "1103" + "515245";
  const LCG = new RegExp(String.raw`[\w)\]]\s*\*\s*${M}\b|\b${M}\s*\*\s*[\w(]`);
  const hits: string[] = [];
  const walk = (dir: string) => { for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.name === "node_modules" || e.name.startsWith(".") || e.name === "frozen") continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p);
    else if (/\.(ts|js|mjs|html)$/.test(e.name)) fs.readFileSync(p, "utf8").split("\n").forEach((l, n) => { if (LCG.test(l)) hits.push(`${path.relative(ROOT, p)}:${n + 1}`); });
  } };
  walk(ROOT);
  check("no product with glibc's multiplier outside Math.imul in the tree, frozen/ aside (it passes 2^53): use shared/rand.js", hits.length === 0, hits.join(", "));
  check("…and the scan catches the shape either way round and leaves Math.imul alone", LCG.test("seed = (seed * 1103" + "515245 + 12345) & 0x7fffffff") && LCG.test("seed = (1103" + "515245 * seed + 12345) & 0x7fffffff") && !LCG.test("Math.imul(seed, 1103" + "515245)"));
}

// ---- 3. role-grammar (shared/protocol/roles.js, grab.js, socket-body.js) ----
{
  check("roles.js exports isRoleId", typeof (R as any).isRoleId === "function");
  const isRoleId = (R as any).isRoleId ?? (() => null);
  const grabTakes = (who: any) => checkGrabbable({ who }) === null;
  const seatTakes = (who: any) => checkStation({ who }) === null;
  const CORPUS = ["basic", "member", "builder", "moderator", "owner", "dj", "stage-crew", "a", "a".repeat(24), "a".repeat(25), "none", "guest", "everyone", "ghost", "banned",
    "Builder", "9lives", "-x", "", "with space", 3, null];
  for (const id of CORPUS) {
    const want = isRoleId(id);
    check(`${JSON.stringify(id)}: isRoleId ${want} = a grabbable's who ${grabTakes(id)} = a seat's who ${seatTakes(id)}`, typeof want === "boolean" && grabTakes(id) === want && seatTakes(id) === want);
  }
  check("the built-in ids are roles; a custom role's id is roles.js's grammar", R.BUILTIN_IDS.every((x: string) => isRoleId(x)) && isRoleId("dj") && isRoleId("none") && !isRoleId("banned"));
}

// ---- 4. layers (shared/layers.js + edit-schema.js) ----
{
  const W = {
    floor: { model: "m/floor.glb", physics: { kind: "static", shape: [[-1, 0, -1], [1, 0.1, 1]] }, transform: { pos: [0, 0, 0], scale: [30, 1, 30] } },
    crate: { model: "m/crate.glb", physics: { kind: "dynamic", shape: [[-1, 0, -1], [1, 2, 1]] }, transform: { pos: [0, 0, 0], scale: [0.25, 0.25, 0.25] } },
    lamp: { model: null, light: { kind: "point" } },
    sign: { model: null, text: { text: "hi" } },
    npc: { model: "avatars/bee.vrm" },
    hat: { model: "m/hat.glb", parent: { to: "npc" } },
    wall: { model: null, structure: { tile: 1 } },
    told: { model: "m/crate.glb", "hesperus/layer": "environment" },
    ground: { model: null, mesh: { shape: "plane", size: [200, 0.05, 200] }, physics: { kind: "static", shape: [[-100, 0, -100], [100, 0.05, 100]] }, transform: { pos: [0, 0, 0] } },
    cube: { model: null, mesh: { shape: "box", size: [1, 1, 1] }, physics: { kind: "static", shape: [[-0.5, 0, -0.5], [0.5, 1, 0.5]] }, transform: { pos: [0, 0, 0] } },
  };
  const got = Object.fromEntries(Object.keys(W).map((k) => [k, layerOf(W, k)]));
  check("defaults by kind: a 60 m floor is environment, a crate props, a lone light lights, text signs, an avatar people, a structure structure",
    got.floor === "environment" && got.crate === "props" && got.lamp === "lights" && got.sign === "signs" && got.npc === "people" && got.wall === "structure", JSON.stringify(got));
  check("what rides an avatar is on people with it", got.hat === "people", got.hat);
  check("a builder's hesperus/layer wins", got.told === "environment", got.told);
  check("a 200 m mesh plane is environment and a 1 m mesh box is props (a mesh thing takes the size test, not the Empties' 'other')", got.ground === "environment" && got.cube === "props", JSON.stringify([got.ground, got.cube]));
  const s = inspectSchema({ ...W.crate, id: "crate" }, "crate", {}); const f = s.groups.flatMap((g) => g.fields).find((x) => x.k === "layer");
  check("the layer row offers auto (its default) and every layer", f?.value === "auto" && f.options[0].label === "auto (props)" && f.options.length === 8, JSON.stringify(f?.options));
  const e = editOps({ ...W.crate, id: "crate" }, "crate", { "flags.layer": "environment" }, {});
  check("choosing a layer writes hesperus/layer; auto removes it", e.ops.length === 1 && e.ops[0].args?.component === "hesperus/layer" && e.ops[0].args?.value === "environment"
    && editOps({ ...W.told, id: "told" }, "told", { "flags.layer": "auto" }, {}).ops[0]?.verb === "delete", JSON.stringify(e));
}

// ---- 5. own-names (prototype-safe bone/contact/limb/rig lookup) ----
{
  const q = [0, 0, 0, 1];
  const INHERITED = ["constructor", "__proto__", "toString", "valueOf", "hasOwnProperty"];
  for (const n of INHERITED) check(`canonicalBone(${n}) is null`, canonicalBone(n) === null, String(canonicalBone(n)));
  check("canonicalBone still folds a real bone and an alias", canonicalBone("Head") === "head" && canonicalBone("left_elbow") === "leftLowerArm");
  for (const n of INHERITED) check(`canonicalPoint(${n}) is null`, canonicalPoint(n) === null, canonicalPoint(n));
  for (const n of ["left constructor", "right_toString"]) check(`canonicalPoint(${n}) is null`, canonicalPoint(n) === null, canonicalPoint(n));
  check("canonicalPoint still resolves a real point", canonicalPoint("nape") === "neck_back" && canonicalPoint("neck back") === "neck_back");
  for (const n of INHERITED) check(`canonicalLimb(${n}) is null`, canonicalLimb(n) === null, String(canonicalLimb(n)));
  check("canonicalLimb still folds a real limb", canonicalLimb("left hand") === "leftHand");

  const v1 = validatePose({ constructor: q });
  check("validatePose keeps constructor as a written custom bone", JSON.stringify(v1.accepted) === '["constructor"]' && Object.hasOwn(v1.pose, "constructor") && Object.keys(v1.pose).length === 1, { accepted: v1.accepted.map(String), keys: Object.keys(v1.pose) });
  for (const n of ["toString", "valueOf"]) {
    const v = validatePose({ [n]: q });
    check(`validatePose accepts ${n} (no clash with an inherited name)`, v.rejected.length === 0 && v.accepted[0] === n, v.rejected);
    const r = validatePose(JSON.parse(`{"${n}": null}`));
    check(`validatePose releases ${n}`, r.rejected.length === 0 && r.released[0] === n, r.rejected);
  }
  const vr = validatePose(JSON.parse('{"__proto__": null}'));
  check("validatePose releases __proto__ as an own key, not the pose's prototype", Object.getPrototypeOf(vr.pose) === Object.prototype && Object.hasOwn(vr.pose, "__proto__") && vr.released[0] === "__proto__", { keys: Object.keys(vr.pose), released: vr.released });
  const rig = { bones: ["constructor", "Hips_jnt"], humanoidOf: { Hips_jnt: "hips" } };
  const vg = validatePose({ constructor: q, Hips_jnt: q }, { rig });
  check("validatePose with a rig keeps its node named constructor as a custom bone", vg.rejected.length === 0 && Object.hasOwn(vg.pose, "constructor") && Object.hasOwn(vg.pose, "hips") && Object.keys(vg.pose).length === 2, { rejected: vg.rejected, absent: vg.absent?.map(String), keys: Object.keys(vg.pose) });
  const g = { nodes: [{ name: "__proto__", children: [1] }, { name: "Head_jnt" }], skins: [{ joints: [0, 1] }],
    extensions: { VRMC_vrm: { humanoid: { humanBones: { hips: { node: 0 }, head: { node: 1 } } } } } };
  const rg = rigFromGltf(g);
  check("rigFromGltf maps a node named __proto__ as an own key, not the map's prototype", !!rg && Object.getPrototypeOf(rg.humanoidOf) === Object.prototype && Object.hasOwn(rg.humanoidOf, "__proto__") && rg.humanoidOf.__proto__ === "hips", rg && { keys: Object.keys(rg.humanoidOf) });
  const vh = rg && validatePose(JSON.parse('{"__proto__": {"t": [0, 0.1, 0]}}'), { rig: rg });
  check("…so validatePose reads it as hips", !!vh && Object.hasOwn(vh.pose, "hips") && !vh.custom.length, vh && { keys: Object.keys(vh.pose), custom: vh.custom, rejected: vh.rejected });
  { const src = JSON.stringify({ ...g, nodes: [{ name: "__proto__", children: [1, 2] }, { name: "Head_jnt" }, { name: "constructor" }], skins: [{ joints: [0, 1, 2] }] });
    const json = new TextEncoder().encode(src.padEnd(Math.ceil(src.length / 4) * 4, " "));
    const glb = new Uint8Array(20 + json.length), dv = new DataView(glb.buffer);
    dv.setUint32(0, 0x46546c67, true); dv.setUint32(4, 2, true); dv.setUint32(8, glb.length, true); dv.setUint32(12, json.length, true); dv.setUint32(16, 0x4e4f534a, true); glb.set(json, 20);
    const srv = Bun.serve({ port: 0, fetch: () => new Response(glb) });
    try {
      const { HANDLERS } = await import("../../mcpl/tools.ts");
      const r = await HANDLERS.anim({ httpBase: `http://127.0.0.1:${srv.port}`, avatar: "own-names-rig.vrm", people: new Map() }, {}, {});
      const said = r?.content?.[0]?.text ?? "";
      check("the agent's bone listing names a custom bone called constructor", /Other bones \(by their own name\): constructor\b/.test(said), said);
    } finally { srv.stop(true); } }
  const vp = validatePose(JSON.parse('{"__proto__": [0, 0, 0, 1]}'));
  check("validatePose keeps __proto__ as an own key, not the pose's prototype", Object.getPrototypeOf(vp.pose) === Object.prototype && Object.hasOwn(vp.pose, "__proto__") && vp.accepted[0] === "__proto__", { keys: Object.keys(vp.pose), accepted: vp.accepted });
  const vt = validateTracks({ toString: [{ t: 0, q }], head: [{ t: 0, q }] });
  check("validateTracks refuses toString as not a bone, keeps head", Object.keys(vt.tracks).join() === "head" && vt.rejected[0]?.name === "toString", vt);
  const delta = JSON.parse('{"__proto__": [0, 0, 0, 1]}');
  const merged = mergePose({ head: q }, delta);
  check("mergePose keeps __proto__ as a key and the prototype plain", Object.getPrototypeOf(merged) === Object.prototype && Object.keys(merged).sort().join() === "__proto__,head", { keys: Object.keys(merged ?? {}) });
  check("mergePose(null, {__proto__}) holds it", mergePose(null, delta) !== null && Object.hasOwn(mergePose(null, delta), "__proto__"));
  const rep = puppetPose(delta, true);
  check("puppetPose replace with only __proto__ is not a release-all", Object.keys(rep.pose).length === 1, rep);
  check("mergePose still releases a null bone", mergePose({ head: q, neck: q }, { head: null })?.head === undefined);
}

// ---- 6. text (shared/text.js bidi directionOf & layoutLines) ----
{
  check("Arabic reads right to left", directionOf("مرحبا بالعالم") === "rtl");
  check("Hebrew reads right to left", directionOf("שלום עולם") === "rtl");
  check("Latin reads left to right", directionOf("hello") === "ltr");
  check("no strong letter at all: left to right", directionOf("123 ٣٤٥ ۶۷") === "ltr", directionOf("123 ٣٤٥ ۶۷"));
  check("Arabic-Indic digits are skipped: the Latin after them decides", directionOf("١٢٣ apples") === "ltr", directionOf("١٢٣ apples"));
  check("extended Arabic-Indic digits are skipped too", directionOf("۱۲۳ apples") === "ltr", directionOf("۱۲۳ apples"));
  check("the Arabic decimal and thousands separators are skipped", directionOf("١٬٠٠٠٫٥ kg") === "ltr", directionOf("١٬٠٠٠٫٥ kg"));
  check("Arabic after Arabic-Indic digits still reads right to left", directionOf("٣ تفاحات") === "rtl");
  check("European digits before Arabic: right to left", directionOf("3 تفاحات") === "rtl");
  const dirs: [string, string, string][] = [
    ["\u060c", "ltr", "the Arabic comma (CS) is skipped"], ["\u066a", "ltr", "the Arabic percent sign (ET) is skipped"],
    ["\u066d", "rtl", "the Arabic five-pointed star (AL) is strong"], ["\u061b", "rtl", "the Arabic semicolon (AL) is strong"],
    ["\u061f", "rtl", "the Arabic question mark (AL) is strong"], ["\u064b", "ltr", "an Arabic vowel mark (NSM) is skipped"],
    ["\u05be", "rtl", "the Hebrew maqaf (R) is strong"], ["\ufd3e", "ltr", "the ornate parenthesis (ON) is skipped"],
    ["\u0600", "ltr", "the Arabic number sign (AN) is skipped"], ["\ufeff", "ltr", "a byte-order mark (U+FEFF, BN) is skipped"], ["\u200f", "rtl", "a right-to-left mark (R) is strong"],
  ];
  for (const [c, want, why] of dirs) check(`${why}: "${c} apples" reads ${want}`, directionOf(`${c} apples`) === want, directionOf(`${c} apples`));
  const EDGE_STRONG = [0x0608, 0x060b, 0x060d, 0x066d, 0x06ef, 0x06fa, 0x07f5, 0x07fa, 0xfb28, 0xfb2a, 0xfd3d, 0xfd50, 0xfdfc, 0x10920, 0x10b40];
  const EDGE_SKIPPED = [0x0600, 0x0607, 0x0609, 0x060a, 0x060c, 0x060e, 0x060f, 0x0660, 0x066c, 0x06dd, 0x06de, 0x06e9, 0x06f0, 0x06f9, 0x07f6, 0x07f9,
    0x0890, 0x0891, 0x08e2, 0xfb29, 0xfd3e, 0xfd4f, 0xfdcf, 0xfdfd, 0xfdff, 0xfeff, 0x1091f, 0x10b39, 0x10b3f, 0x10d30, 0x10d39, 0x10e60, 0x10e7e, 0x1eef0, 0x1eef1,
    0x0610, 0x065f, 0x06dc, 0x06df, 0x06e8, 0x06ea, 0x08e1, 0x08e3, 0xfe00];
  const hexOf = (c: number) => `U+${c.toString(16).toUpperCase().padStart(4, "0")}`;
  const wrongStrong = EDGE_STRONG.filter((c) => directionOf(`${String.fromCodePoint(c)} apples`) !== "rtl");
  check(`each strong neighbour of a skipped range reads right to left (${EDGE_STRONG.length})`, !wrongStrong.length, wrongStrong.map(hexOf));
  const wrongSkip = EDGE_SKIPPED.filter((c) => directionOf(`${String.fromCodePoint(c)} apples`) !== "ltr" || directionOf(`${String.fromCodePoint(c)} مرحبا`) !== "rtl");
  check(`each edge of a skipped range is skipped: the letter after it decides, Latin or Arabic (${EDGE_SKIPPED.length})`, !wrongSkip.length, wrongSkip.map(hexOf));
  check("the review's comma, before Arabic: \"، مرحبا\" reads right to left", directionOf("، مرحبا") === "rtl", directionOf("، مرحبا"));
  check("the review's case: \"١، apples\" (digit, comma, then Latin) reads left to right", directionOf("١، apples") === "ltr", directionOf("١، apples"));
  check("a left-to-right mark before Arabic: left to right", directionOf("\u200e مرحبا") === "ltr");
  check("a letter of any left-to-right script decides (Devanagari before Arabic)", directionOf("नमस्ते مرحبا") === "ltr", directionOf("नमस्ते مرحبا"));
  check("a symbol is no letter: × before Arabic still reads right to left", directionOf("× مرحبا") === "rtl", directionOf("× مرحبا"));
  const lines = layoutLines("١٢٣ apples\nمرحبا", 1000, (s: string) => s.length);
  check("layoutLines carries each paragraph's own direction", lines.map((l) => l.dir).join(",") === "ltr,rtl", JSON.stringify(lines));
  const dirsOf = (t: string) => layoutLines(t, 1000, (s: string) => s.length).map((l) => l.dir).join(",");
  check("digits under an Arabic heading read right to left, as the heading", dirsOf("قائمة الأسعار\n١٢٣\n45") === "rtl,rtl,rtl", dirsOf("قائمة الأسعار\n١٢٣\n45"));
  check("...under a Latin line they read left to right, and the Arabic after still reads right to left", dirsOf("Prices\n١٢٣\nمرحبا\n٤٥") === "ltr,ltr,rtl,rtl", dirsOf("Prices\n١٢٣\nمرحبا\n٤٥"));
  check("...a blank line keeps the paragraph before it, not the sign's first", dirsOf("Prices\nمرحبا\n\n٣") === "ltr,rtl,rtl,rtl", dirsOf("Prices\nمرحبا\n\n٣"));
  check("...before any strong paragraph, the sign's own (its first strong character's)", dirsOf("١٢٣\nمرحبا") === "rtl,rtl" && dirsOf("١٢٣\nhello") === "ltr,ltr", [dirsOf("١٢٣\nمرحبا"), dirsOf("١٢٣\nhello")]);
  check("...and a sign with no strong character at all reads left to right", dirsOf("١٢٣\n45") === "ltr,ltr", dirsOf("١٢٣\n45"));
}

// ---- 7. replica-freeze (shared/protocol/replica.js dev freeze) ----
{
  const throws = (f: () => void) => { try { f(); return false; } catch { return true; } };
  const W = scratchWorld("freeze").seed({ crate: { model: "crate.glb", pos: [1, 0, 2], yaw: 0, label: "crate", "example.org/rack": { top: { pos: [0, 1, 0] } } } });
  const cutAt = () => JSON.parse(JSON.stringify({ dialect: "eidoverse-log", v: 4, state: wireState(W.state()), seq: W.entries().length - 1 }));
  {
    const r = makeReplica(); r.adopt(cutAt());
    const c = r.st.entities.crate.c;
    check("the bag is frozen", Object.isFrozen(c));
    check("…and so is every value under it", Object.isFrozen(c["example.org/rack"]) && Object.isFrozen(c["example.org/rack"].top) && Object.isFrozen(c["example.org/rack"].top.pos) && Object.isFrozen(c.transform.pos));
    check("a reader that writes a value throws (rack.top.pos[0] = 9)", throws(() => { c["example.org/rack"].top.pos[0] = 9; }));
    check("a reader that adds a key throws (c.stray = 1)", throws(() => { (c as any).stray = 1; }));
    check("a reader that deletes a key throws", throws(() => { delete (c as any).label; }));
    check("the fold is untouched", c["example.org/rack"].top.pos[0] === 0 && c.label === "crate" && !("stray" in c));

    const before = W.entries().length, worldBag = r.st.entities["@world"].c;
    const res = W.call("set", { id: "crate", component: "label", value: "tall crate" });
    check("the authority writes a label", res.ok === true, JSON.stringify(res.refused));
    const fresh = W.entries().slice(before);
    const ing = r.ingest(fresh, before);
    check("…the frozen replica folds it (the bag is thawed for the write, never mutated)", ing.changed === true && !ing.resync && r.st.entities.crate.c.label === "tall crate", JSON.stringify(ing));
    check("…and the record is frozen again, the digest the authority's", Object.isFrozen(r.st.entities.crate.c) && digest(r.st) === digest(W.state()));
    check("the other record stayed the same object (only the written entity's bag was copied)", r.st.entities["@world"].c === worldBag && r.st.entities.crate.c !== c);
    const r2 = makeReplica(); r2.adopt(cutAt());
    check("a create folds into a frozen state and the new record is frozen too", (() => { const n = W.entries().length; W.call("create", { id: "lamp", components: { transform: { pos: [0, 2, 0], q: [0, 0, 0, 1], scale: [1, 1, 1] }, light: { intensity: 4 } } }); r2.ingest(W.entries().slice(n), n); return Object.isFrozen(r2.st.entities.lamp?.c) && Object.isFrozen(r2.st.entities.lamp.c.light) && digest(r2.st) === digest(W.state()); })());
  }
  {
    const r = makeReplica({ freeze: false }); r.adopt(cutAt());
    check("nothing is frozen", !Object.isFrozen(r.st.entities.crate.c) && !Object.isFrozen(r.st.entities.crate.c["example.org/rack"]));
    check("the replica says which it is", r.frozen === false && makeReplica().frozen === true);
  }
  W.close?.();
}

// ---- 8. replica-hierarchy (shared/protocol/replica.js parent/child index) ----
{
  const W = scratchWorld("hier").seed({
    truck: { model: "truck.glb", pos: [0, 0, 0], yaw: 0 },
    "truck-bed": { parent: { to: "truck", offset: [0, 1, 0] }, socket: { name: "bed" } },
    crate: { model: "crate.glb", pos: [0, 0, 0], yaw: 0, parent: { to: "truck", socket: "bed" } },
    lantern: { model: "lantern.glb", pos: [0, 0, 0], yaw: 0, parent: { to: "crate" } },
    rock: { model: "rock.glb", pos: [5, 0, 5], yaw: 0 },
  });
  const bed = socketChild(W.state(), "truck", "bed");
  const cutAt = () => JSON.parse(JSON.stringify({ dialect: "eidoverse-log", v: 4, state: wireState(W.state()), seq: W.entries().length - 1 }));
  const r = makeReplica(); r.adopt(cutAt());
  let head = W.entries().length;
  const write = (tool: string, args: any) => {
    const res = W.call(tool, args); if (!res.ok) throw new Error(`${tool} ${JSON.stringify(args)} refused: ${JSON.stringify(res.refused)}`);
    const n = W.entries().length; const ing = r.ingest(W.entries().slice(head), head); head = n;
    if (ing.resync) throw new Error(`resync: ${ing.why}`);
  };
  const scanKids = (id: string) => Object.keys(r.st.entities).filter((k) => r.st.entities[k].c?.parent?.to === id).sort();
  const scanParent = (id: string) => { const p = r.st.entities[id]?.c?.parent?.to; return typeof p === "string" ? p : null; };
  const scanAnc = (id: string) => { const out: string[] = []; const seen = new Set([id]); for (let p = scanParent(id); p && r.st.entities[p] && !seen.has(p); p = scanParent(p)) { out.push(p); seen.add(p); } return out; };
  const idsToAsk = () => { const s = new Set(Object.keys(r.st.entities)); for (const k of Object.keys(r.st.entities)) { const p = r.st.entities[k].c?.parent?.to; if (typeof p === "string") s.add(p); } s.delete("@world"); return [...s]; };
  const agree = (label: string) => {
    const diffs: string[] = [];
    for (const id of idsToAsk()) {
      const k = r.childrenOf(id), sk = scanKids(id); if (JSON.stringify(k) !== JSON.stringify(sk)) diffs.push(`childrenOf(${id}) ${JSON.stringify(k)} ≠ ${JSON.stringify(sk)}`);
      const p = r.parentOf(id), sp = scanParent(id); if (p !== sp) diffs.push(`parentOf(${id}) ${p} ≠ ${sp}`);
      const a = r.ancestors(id), sa = scanAnc(id); if (JSON.stringify(a) !== JSON.stringify(sa)) diffs.push(`ancestors(${id}) ${JSON.stringify(a)} ≠ ${JSON.stringify(sa)}`);
    }
    check(label, diffs.length === 0, diffs.join("; "));
  };

  agree("adopt: the cut's folded parents are indexed");
  check("the seed's tree reads as seeded", r.childrenOf("truck").join() === bed && r.childrenOf(bed).join() === "crate" && r.childrenOf("crate").join() === "lantern" && r.ancestors("lantern").join() === `crate,${bed},truck` && r.parentOf("rock") === null && r.childrenOf("rock").length === 0);
  write("set", { id: "rock", component: "parent", value: { to: "truck" } });
  agree("a root moves under a carrier");
  check("…and the carrier lists it, in id order", r.childrenOf("truck").join() === [bed, "rock"].sort().join());
  write("set", { id: "rock", component: "parent", value: { to: "crate" } });
  agree("a child moves to another carrier");
  check("…the old carrier forgets it, the new one lists it, its ancestors grow", r.childrenOf("truck").join() === bed && r.childrenOf("crate").join() === "lantern,rock" && r.ancestors("rock").join() === `crate,${bed},truck`);
  write("delete", { id: "rock", component: "parent" });
  agree("an unparent");
  check("…it is a root again", r.parentOf("rock") === null && r.childrenOf("crate").join() === "lantern");
  write("create", { id: "cup", model: "cup.glb", components: { transform: { pos: [0, 0, 0] }, parent: { to: "lantern" } } });
  agree("a create born under a carrier (one entry)");
  check("…five deep", r.ancestors("cup").join() === `lantern,crate,${bed},truck`);
  write("delete", { id: "crate" });
  agree("a delete that takes the children with it");
  check("…nothing names the gone carrier; truck keeps only its socket; what was under it is gone too", r.childrenOf("crate").length === 0 && r.childrenOf(bed).length === 0 && r.childrenOf("truck").join() === bed && !r.st.entities.lantern && !r.st.entities.cup && r.parentOf("lantern") === null);
  write("create", { id: "box", model: "box.glb", components: { transform: { pos: [1, 0, 1] } } });
  write("set", { id: "box", component: "parent", value: { to: "truck" } });
  write("set", { id: "rock", component: "parent", value: { to: "box" } });
  agree("a fresh chain built in three entries");
  check("…reads whole", r.ancestors("rock").join() === "box,truck" && r.childrenOf("truck").join() === [bed, "box"].sort().join());
  check("an id the world never had answers empty", r.childrenOf("nothing").length === 0 && r.parentOf("nothing") === null && r.ancestors("nothing").length === 0);
  { const r2 = makeReplica(); r2.adopt(cutAt());
    check("a second replica adopting the same cut indexes the same tree", JSON.stringify([r2.childrenOf("truck"), r2.ancestors("rock")]) === JSON.stringify([r.childrenOf("truck"), r.ancestors("rock")]));
    r2.reset();
    check("reset empties it", r2.childrenOf("truck").length === 0 && r2.parentOf("rock") === null); }
  { const ing = r.ingest([{ kind: "change", op: "delete", body: { id: "truck" }, ts: 0, actor: "u-hier" }], head); head++;
    if (ing.resync) throw new Error(`resync: ${ing.why}`); }
  agree("the index answers the dangling edge exactly as the scan does");
  check("…the gone carrier still lists its child, the child still names it, and the grandchild's ancestors stop at the gap",
    !r.st.entities.truck && r.childrenOf("truck").includes("box") && r.parentOf("box") === "truck" && r.ancestors("rock").join() === "box",
    JSON.stringify([r.childrenOf("truck"), r.parentOf("box"), r.ancestors("rock")]));
  W.close?.();
}

S.done();
