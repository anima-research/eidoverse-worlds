// import-tripo-avatar's spring stage on a synthetic Tripo rig (a node tree + a one-triangle skinned mesh), run headless.
//
//   bun test/shared/import-tripo-avatar-test.ts

import { join } from "node:path";
import { tmpdir } from "node:os";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { Document, NodeIO } from "@gltf-transform/core";
import { suite } from "../gate/suite.ts";

const { check, done } = suite("import-tripo-avatar");
const TOOL = join(import.meta.dir, "..", "..", "tools", "assets", "import-tripo-avatar.ts");
const dir = mkdtempSync(join(tmpdir(), "tripo-import-"));

const bones: [string, number[]][] = [
  ["Hip", [0, 1, 0]], ["Waist", [0, 1.1, 0]], ["Spine01", [0, 1.2, 0]], ["Spine02", [0, 1.3, 0]],
  ["NeckTwist01", [0, 1.5, 0]], ["Head", [0, 1.6, 0]],
];
for (const [s, x] of [["L", 1], ["R", -1]] as const) {
  bones.push([`${s}_Eye`, [0.03 * x, 1.65, 0.05]], [`${s}_Clavicle`, [0.05 * x, 1.45, 0]], [`${s}_Upperarm`, [0.15 * x, 1.45, 0]],
    [`${s}_Forearm`, [0.4 * x, 1.45, 0]], [`${s}_Hand`, [0.6 * x, 1.45, 0]],
    [`${s}_Thigh`, [0.1 * x, 0.95, 0]], [`${s}_Calf`, [0.1 * x, 0.5, 0]], [`${s}_Foot`, [0.1 * x, 0.1, 0]], [`${s}_ToeBase`, [0.1 * x, 0.02, 0.12]]);
  for (let i = 0; i < 3; i++) bones.push([`${s}_Thumb${i}`, [(0.62 + 0.02 * i) * x, 1.43, 0.03]]);
  for (const f of ["Index", "Middle", "Ring", "Pinky"]) for (let i = 1; i <= 3; i++) bones.push([`${s}_${f}${i}`, [(0.65 + 0.03 * i) * x, 1.45, 0]]);
}
const WINGS: [string, number[]][] = [["L_Wing_Upper", [0.1, 1.4, -0.1]], ["L_Wing_Upper_1", [0.4, 1.5, -0.15]], ["L_Wing_Upper_2", [0.7, 1.6, -0.2]]];

async function rig(path: string, opts: { hair: boolean; wings: boolean }) {
  const doc = new Document();
  doc.createBuffer();
  const all = [...bones, ...(opts.wings ? WINGS : []),
    ...(opts.hair ? [["Hair_0_0", [0, 1.7, -0.05]], ["Hair_0_1", [0, 1.62, -0.07]]] as [string, number[]][] : [])];
  const root = doc.createNode("Armature");
  const joints = all.map(([name, t]) => { const n = doc.createNode(name).setTranslation(t as [number, number, number]); root.addChild(n); return n; });
  const skin = doc.createSkin("skin");
  for (const j of joints) skin.addJoint(j);
  const ibm = new Float32Array(16 * joints.length);
  for (let i = 0; i < joints.length; i++) for (const e of [0, 5, 10, 15]) ibm[16 * i + e] = 1;
  skin.setInverseBindMatrices(doc.createAccessor().setType("MAT4").setArray(ibm));
  const acc = (type: "VEC3" | "VEC4", arr: Float32Array | Uint16Array) => doc.createAccessor().setType(type).setArray(arr);
  const prim = doc.createPrimitive()
    .setAttribute("POSITION", acc("VEC3", new Float32Array([0, 1, 0, 0.1, 1, 0, 0, 1.1, 0])))
    .setAttribute("JOINTS_0", acc("VEC4", new Uint16Array(12)))
    .setAttribute("WEIGHTS_0", acc("VEC4", new Float32Array([1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0])));
  const body = doc.createNode("Body").setMesh(doc.createMesh("body").addPrimitive(prim)).setSkin(skin);
  doc.createScene().addChild(root).addChild(body);
  await new NodeIO().write(path, doc);
}

async function springsOf(label: string, opts: { hair: boolean; wings: boolean }, flags: string[] = []) {
  const inp = join(dir, `${label}.glb`);
  await rig(inp, opts);
  const p = Bun.spawn(["bun", TOOL, inp, "--name", label, "--out", dir, "--donor", join(dir, "none.glb"), ...flags], { stdout: "pipe", stderr: "pipe" });
  const [out, err] = [await new Response(p.stdout).text(), await new Response(p.stderr).text()];
  const passed = await p.exited === 0;
  let names: string[] = [], wrote = false, ext = false, colliders = 0, radius: number | undefined;
  try {
    const buf = readFileSync(join(dir, `${label}.vrm`));
    const g = JSON.parse(buf.subarray(20, 20 + buf.readUInt32LE(12)).toString());
    wrote = true;
    ext = !!g.extensions?.VRMC_springBone;
    names = (g.extensions?.VRMC_springBone?.springs ?? []).map((s: { name: string }) => s.name);
    colliders = g.extensions?.VRMC_springBone?.colliders?.length ?? 0;
    radius = g.extensions?.VRMC_springBone?.colliders?.[0]?.shape?.sphere?.radius;
  } catch { }
  return { passed, names, wrote, ext, colliders, radius, log: (out + err).trim().split("\n").slice(-6).join(" | ") };
}

console.log("wing springs are written with or without hair");
{
  const winged = await springsOf("winged", { hair: false, wings: true });
  check("G2-091 a hairless winged rig gets its wing spring", winged.passed && winged.names.includes("wing_L_Wing_Upper"), `${winged.names} ${winged.log}`);
  const both = await springsOf("both", { hair: true, wings: true });
  check("a haired winged rig gets both", both.passed && both.names.includes("wing_L_Wing_Upper") && both.names.includes("hair_0"), `${both.names} ${both.log}`);
  const bare = await springsOf("bare", { hair: false, wings: false });
  check("a rig with neither writes no VRMC_springBone", bare.passed && bare.wrote && !bare.ext, `${bare.names} ${bare.log}`);
  const noHair = await springsOf("nohair", { hair: true, wings: true }, ["--no-hair-springs"]);
  check("--no-hair-springs on a haired winged rig keeps the wing spring and drops the hair", noHair.passed && noHair.names.includes("wing_L_Wing_Upper") && !noHair.names.includes("hair_0"), `${noHair.names} ${noHair.log}`);
  const noWing = await springsOf("nowing", { hair: true, wings: true }, ["--no-wing-springs"]);
  check("--no-wing-springs keeps the hair and drops the wing", noWing.passed && noWing.names.includes("hair_0") && !noWing.names.includes("wing_L_Wing_Upper"), `${noWing.names} ${noWing.log}`);
}

console.log("the head collider is hair's alone");
{
  const winged = await springsOf("winged-c", { hair: false, wings: true });
  check("a wings-only rig gets no head collider", winged.passed && winged.ext && winged.colliders === 0, `${winged.colliders} colliders ${winged.log}`);
  const hair = await springsOf("hair-c", { hair: true, wings: false }), both = await springsOf("both-c", { hair: true, wings: true });
  check("wings beside hair leave the fitted head radius where hair alone puts it", hair.passed && both.passed && hair.radius !== undefined && both.radius === hair.radius, `hair r=${hair.radius}, hair+wings r=${both.radius}`);
}

{
  const p = Bun.spawnSync(["bun", TOOL], { stderr: "pipe" }), usage = p.stderr.toString();
  check("the usage lists --no-hair-springs and --no-wing-springs", p.exitCode === 2 && usage.includes("--no-hair-springs") && usage.includes("--no-wing-springs"), usage);
}

rmSync(dir, { recursive: true, force: true });
done();
