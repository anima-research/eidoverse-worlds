// glb2vrm rig-family gate (#123), run headless.
//
//   bun test/shared/glb2vrm-test.ts
//
// The gate exists because a Mixamo rig fed to the converter used to die on
// its first missing Tripo bone ("node not found: Hip"), naming a bone the
// user never chose instead of the actual contract. These tests synthesize
// minimal GLBs (a JSON chunk is a valid GLB; no geometry needed to test
// name-based family detection) and drive the real CLI, asserting on the
// message and exit code. Real-rig provenance: the gate was verified by hand
// against three.js's Xbot.glb, a genuine Mixamo export with the colon kept.

import { join } from "node:path";
import { tmpdir } from "node:os";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { suite } from "../gate/suite.ts";

const { check, done } = suite("glb2vrm");

function makeGLB(nodeNames: string[]): Uint8Array {
  return glbOf({ asset: { version: "2.0" }, nodes: nodeNames.map((name) => ({ name })), scenes: [{ nodes: [] }] });
}
function glbOf(json: unknown): Uint8Array {
  const jsonBytes = new TextEncoder().encode(JSON.stringify(json));
  const pad = (4 - (jsonBytes.length % 4)) % 4;
  const total = 12 + 8 + jsonBytes.length + pad;
  const out = new Uint8Array(total);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, 0x46546c67, true);
  dv.setUint32(4, 2, true);
  dv.setUint32(8, total, true);
  dv.setUint32(12, jsonBytes.length + pad, true);
  dv.setUint32(16, 0x4e4f534a, true);
  out.set(jsonBytes, 20);
  out.fill(0x20, 20 + jsonBytes.length);
  return out;
}

const TRIPO_BONES = [
  "Hip", "Spine01", "Spine02", "NeckTwist01", "Head",
  "L_Clavicle", "L_Upperarm", "L_Forearm", "L_Hand",
  "R_Clavicle", "R_Upperarm", "R_Forearm", "R_Hand",
  "L_Thigh", "L_Calf", "L_Foot", "L_ToeBase",
  "R_Thigh", "R_Calf", "R_Foot", "R_ToeBase",
];

const MIXAMO_BONES = [
  "mixamorig:Hips", "mixamorig:Spine", "mixamorig:Spine1", "mixamorig:Spine2",
  "mixamorig:Neck", "mixamorig:Head",
  "mixamorig:LeftUpLeg", "mixamorig:LeftLeg", "mixamorig:LeftFoot", "mixamorig:LeftToeBase",
];

const dir = mkdtempSync(join(tmpdir(), "glb2vrm-test-"));
const write = (name: string, bones: string[]) => {
  const p = join(dir, name);
  writeFileSync(p, makeGLB(bones));
  return p;
};

async function run(file: string, ...args: string[]) {
  const proc = Bun.spawn(["bun", join(import.meta.dir, "../../tools/glb2vrm.ts"), file, ...args], {
    stdout: "pipe", stderr: "pipe",
  });
  const [out, err] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text()]);
  return { code: await proc.exited, out, err };
}

console.log("mixamo family is refused by name, both paths");
{
  const glb = write("mixamo.glb", MIXAMO_BONES);
  const convert = await run(glb, "--name", "t");
  check("convert exits 1", convert.code === 1);
  check("convert names the family", /Mixamo rig detected/.test(convert.err), convert.err.trim());
  check("convert says what to do", /Rerig using Tripo humanoid/.test(convert.err));
  check("convert never says 'node not found'", !/node not found/.test(convert.err), convert.err.trim());
  const measure = await run(glb, "--measure");
  check("--measure exits 1", measure.code === 1);
  check("--measure names the family", /Mixamo rig detected/.test(measure.err), measure.err.trim());
}

console.log("--measure on a VRM 1.0 reads its humanoid map by node index");
{
  // the head and node 0 are both unnamed: a lookup by name (undefined) lands on node 0 (#509)
  const at = (name: string | undefined, t: number[]) => ({ ...(name ? { name } : {}), translation: t });
  const nodes = [at(undefined, [0, 9, 0]), at(undefined, [0, 1.6, 0]), at("hips", [0, 1, 0]), at("lhand", [0.5, 1.2, 0]),
    at("lfoot", [0.1, 0.1, 0]), at("ltoe", [0.1, 0.05, 0.15]), at("rfoot", [-0.1, 0.1, 0]), at("rtoe", [-0.1, 0.05, 0.15])];
  const humanBones = { head: { node: 1 }, hips: { node: 2 }, leftHand: { node: 3 }, leftFoot: { node: 4 }, leftToes: { node: 5 }, rightFoot: { node: 6 }, rightToes: { node: 7 } };
  const p = join(dir, "indexed.vrm");
  writeFileSync(p, glbOf({ asset: { version: "2.0" }, nodes, scenes: [{ nodes: nodes.map((_, i) => i) }], extensions: { VRMC_vrm: { humanoid: { humanBones } } } }));
  const m = await run(p, "--measure");
  check("--measure reads head and hips by their humanoid node, not the first unnamed node (#509)", m.code === 0 && /head Y 1\.60\s+hips Y 1\.00/.test(m.out), m.out.trim() + m.err.trim());
}

console.log("--measure on a VRM 1.0 without toe bones (optional in VRM 1.0) still reports");
{
  const at = (name: string, t: number[]) => ({ name, translation: t });
  const nodes = [at("head", [0, 1.6, 0]), at("hips", [0, 1, 0]), at("lhand", [0.5, 1.2, 0]), at("lfoot", [0.1, 0.1, 0]), at("rfoot", [-0.1, 0.1, 0])];
  const humanBones = { head: { node: 0 }, hips: { node: 1 }, leftHand: { node: 2 }, leftFoot: { node: 3 }, rightFoot: { node: 4 } };
  const p = join(dir, "toeless.vrm");
  writeFileSync(p, glbOf({ asset: { version: "2.0" }, nodes, scenes: [{ nodes: nodes.map((_, i) => i) }], extensions: { VRMC_vrm: { humanoid: { humanBones } } } }));
  const m = await run(p, "--measure");
  check("G2-090 --measure on a toeless VRM 1.0 exits 0 and says the facing is unmeasured", m.code === 0 && /forward .*not measured/.test(m.out) && /head Y 1\.60\s+hips Y 1\.00/.test(m.out), m.out.trim() + m.err.trim());
  const q = join(dir, "one-toe.vrm");
  writeFileSync(q, glbOf({ asset: { version: "2.0" }, nodes: [...nodes, at("ltoe", [0.1, 0, 0.2])], scenes: [{ nodes: [...nodes.keys(), nodes.length] }], extensions: { VRMC_vrm: { humanoid: { humanBones: { ...humanBones, leftToes: { node: nodes.length } } } } } }));
  const o = await run(q, "--measure");
  check("G2-090 …with only leftToes, --measure says a toe bone is missing, not that there are none", o.code === 0 && /forward .*not measured without both toe bones/.test(o.out) && !/no toe bones/.test(o.out), o.out.trim() + o.err.trim());
}

console.log("prefix variants still identify as mixamo");
{
  for (const variant of ["mixamorigHips", "mixamorig1:Hips", "MixamoRig:Hips"]) {
    const glb = write(`v-${variant.replace(/[^a-z0-9]/gi, "")}.glb`, [variant, "Spine", "Head"]);
    const r = await run(glb, "--name", "t");
    check(`${variant} detected`, r.code === 1 && /Mixamo rig detected/.test(r.err), r.err.trim());
  }
}

console.log("an unknown rig gets the contract, not one bone");
{
  const glb = write("unknown.glb", ["Root", "Bone01", "Bone02"]);
  const r = await run(glb, "--name", "t");
  check("exits 1", r.code === 1);
  check("asks 'not a Tripo rig?'", /not a Tripo rig\?/.test(r.err), r.err.trim());
  check("lists Hip among the missing", /missing bones .*Hip/.test(r.err));
  check("never says 'node not found'", !/node not found/.test(r.err), r.err.trim());
}

console.log("a tripo-named rig passes the gate");
{
  // a skeleton with bone positions and no skin: --measure reads it by Tripo name, and conversion gets as far as the
  // inverse bind matrices, which need the BIN chunk a mesh brings
  const Y: Record<string, number[]> = { Hip: [0, 1, 0], Head: [0, 1.6, 0], L_Hand: [0.5, 1.2, 0], L_Foot: [0.1, 0.1, 0], L_ToeBase: [0.1, 0.05, 0.15], R_Foot: [-0.1, 0.1, 0], R_ToeBase: [-0.1, 0.05, 0.15] };
  const nodes = ["Armature", "Waist", "NeckTwist02", ...TRIPO_BONES].map((name) => ({ name, translation: Y[name] ?? [0, 0, 0] }));
  const glb = join(dir, "tripo.glb");
  writeFileSync(glb, glbOf({ asset: { version: "2.0" }, nodes, scenes: [{ nodes: nodes.map((_, i) => i) }] }));
  const m = await run(glb, "--measure");
  check("--measure exits 0 and reads the rig by its Tripo bone names", m.code === 0 && /vrm1=false/.test(m.out) && /head Y 1\.60\s+hips Y 1\.00/.test(m.out), m.out.trim() + m.err.trim());
  const r = await run(glb, "--name", "t", "--out", join(dir, "t.vrm"));
  check("convert gets past the gate to the skin rewrite, where a rig without a mesh stops (no BIN chunk)", r.code === 1 && /no BIN chunk/.test(r.err) && !/Mixamo rig detected|not a Tripo rig\?/.test(r.err), r.err.trim());
}

rmSync(dir, { recursive: true, force: true });
done();
