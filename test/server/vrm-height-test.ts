// vrmheight-test — a body's stature read from its VRM file (server/vrm-height.ts,
// through shared/rig.js's stature()), the door's bodyHeightFor reading the same
// rule, and the roster's height ladder (server/routes.ts avatarRoster).
//
//   bun test/server/vrm-height-test.ts
//
// The VRMs are synthesized: hips at 0.9 m under an armature node, the head
// joint 0.47 m above them, and a mesh whose box reaches 2.2 m, as the default
// claude.vrm's crown of tentacles does. Stature is the head joint plus 0.13 m,
// the browser's portrait rule, so the mesh doesn't count and these bodies read
// 1.50 m. Temp dirs and a local HTTP server; no sequencer.
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, utimesSync, readFileSync, existsSync } from "node:fs";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { suite } from "../gate/suite.ts";
import { pause } from "../gate/wait.ts";

const S = suite("vrmheight");
const check = (name: string, ok: unknown, detail?: unknown) => S.check(name, ok, detail);
const near = (got: number | null | undefined, want: number) => got != null && Math.abs(got - want) < 1e-6;

const root = mkdtempSync(join(tmpdir(), "vrmheight-"));
process.on("exit", () => rmSync(root, { recursive: true, force: true }));   // a throw mid-test too
Object.assign(process.env, { SKIP_OPT_SWEEP: "1", WORLDS_DIR: join(root, "worlds"), OPT_DIR: join(root, "opt"),
  EIDOVERSE_DIR: join(root, "lib"), DEFS_DIR: join(root, "defs"), PATCH_DIR: join(root, "patch"), JOIN_TOKEN: "t0k", KTX2_TOKTX: "" });

// ---- synthesized bodies ------------------------------------------------------
/** A GLB holding just a JSON chunk: stature reads nodes and the humanoid
 *  extension, never vertex data. */
function glb(json: unknown, extra = 0): Uint8Array {
  const je = new TextEncoder().encode(JSON.stringify(json));
  const pad = (4 - (je.length % 4)) % 4 + extra, total = 20 + je.length + pad;
  const out = new Uint8Array(total), dv = new DataView(out.buffer);
  dv.setUint32(0, 0x46546c67, true); dv.setUint32(4, 2, true); dv.setUint32(8, total, true);
  dv.setUint32(12, je.length + pad, true); dv.setUint32(16, 0x4e4f534a, true);
  out.set(je, 20); out.fill(0x20, 20 + je.length);
  return out;
}
const V1 = { VRMC_vrm: { specVersion: "1.0", humanoid: { humanBones: { hips: { node: 1 }, head: { node: 2 } } } } };
const V0 = { VRM: { humanoid: { humanBones: [{ bone: "hips", node: 1 }, { bone: "head", node: 2 }] } } };
function body(humanoid: object | null, { headY = 0.47, scale = 1, extra = 0 } = {}): Uint8Array {
  return glb({
    asset: { version: "2.0" },
    scenes: [{ nodes: [0, 3] }],
    nodes: [
      { name: "Armature", scale: [scale, scale, scale], children: [1] },
      { name: "hips", translation: [0, 0.9, 0], children: [2] },
      { name: "head", translation: [0, headY, 0] },
      { name: "crown", mesh: 0 },
    ],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }],
    accessors: [{ componentType: 5126, count: 3, type: "VEC3", min: [0, 0, 0], max: [0.2, 2.2, 0] }],
    ...(humanoid ? { extensions: humanoid } : {}),
  }, extra);
}

const vdir = join(root, "lib", "eidoverse/assets/vrms");
mkdirSync(vdir, { recursive: true });
const put = (name: string, bytes: Uint8Array | string, at = 1_700_000_000_000) => {
  const f = join(vdir, `${name}.vrm`);
  writeFileSync(f, bytes);
  utimesSync(f, new Date(at), new Date(at));
  return f;
};

// ---- 1. the file's stature ---------------------------------------------------
console.log("the file's stature (server/vrm-height.ts)");
const { vrmHeightFor, taggedMeshHeightFor, avatarProfileFor } = await import("../../server/vrm-height.ts");
// stature for a target height: the head joint sits 1.37 m up, times the armature's scale
const sized = (m: number) => body(V1, { scale: (m - 0.13) / 1.37 });
const notGlb = body(V1);
new DataView(notGlb.buffer).setUint32(0, 0x12345678, true);   // a whole file, but not glTF's magic
const cases: [string, Uint8Array][] = [
  ["plain", body(V1)], ["worn", body(V0)], ["declared", body(V1)], ["scaled", body(V1, { scale: 1.651 })],
  ["headless", body(null)], ["nothing", body(null)], ["giant", body(V1, { headY: 9 })], ["notglb", notGlb],
  ["small", sized(0.55)], ["tiny", sized(0.45)], ["tall", sized(3.95)], ["toolong", sized(4.05)],
  ["my body", body(null)],
  ["holey1", body({ VRMC_vrm: { specVersion: "1.0", humanoid: { humanBones: { ...V1.VRMC_vrm.humanoid.humanBones, leftEye: null } } } })],
  ["holey0", body({ VRM: { humanoid: { humanBones: [V0.VRM.humanoid.humanBones[0], null, V0.VRM.humanoid.humanBones[1]] } } })],
  ["tagged_cloud", glb({
    asset: { version: "2.0" },
    scenes: [{ nodes: [0] }],
    nodes: [{ name: "Cloud", mesh: 0, extras: { eidoverse: { tags: ["root", "head"] } } }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }],
    accessors: [{ componentType: 5126, count: 3, type: "VEC3", min: [-0.4, 0, -0.4], max: [0.4, 2.2, 0.4] }],
  })],
  ["tagged_cloud_posted", glb({
    asset: { version: "2.0" },
    scenes: [{ nodes: [0] }],
    nodes: [{ name: "Cloud", mesh: 0, extras: { eidoverse: { tags: ["root", "head"] } } }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }],
    accessors: [{ componentType: 5126, count: 3, type: "VEC3", min: [-0.4, 0, -0.4], max: [0.4, 2.2, 0.4] }],
  })],
];
for (const [name, bytes] of cases) put(name, bytes);
const files = Object.fromEntries(cases.map(([n]) => [n, join(vdir, `${n}.vrm`)]));
check("a VRM 1.0 body reads its head joint plus 0.13 m, not its mesh's 2.2 m box", near(vrmHeightFor(files.plain, "1"), 1.5), vrmHeightFor(files.plain, "1"));
check("a VRM 0.x body reads the same", near(vrmHeightFor(files.worn, "1"), 1.5), vrmHeightFor(files.worn, "1"));
check("a humanoid map with a null entry (VRM 1.0 or 0.x) still reads its stature: the entry is skipped, not a throw",
  near(vrmHeightFor(files.holey1, "1"), 1.5) && near(vrmHeightFor(files.holey0, "1"), 1.5), [vrmHeightFor(files.holey1, "1"), vrmHeightFor(files.holey0, "1")]);
check("a scale on the armature scales the stature", near(vrmHeightFor(files.scaled, "1"), 1.37 * 1.651 + 0.13), vrmHeightFor(files.scaled, "1"));
check("a file with no humanoid head has none", vrmHeightFor(files.headless, "1") === null);
{
  const cJson: any = {
    asset: { version: "2.0", extras: { eidoverse: { contacts: {
      wing_l: { offset: [0.3, 1.0, 0], tier: "social", tags: ["wing"] },
      beak: { offset: [0, 1.4, 0.2], tags: ["face"] },
    } } } },
    nodes: [{ name: "Crow" }],
  };
  const cf = put("crow-contacts", glb(cJson));
  const c1 = avatarProfileFor(cf, "1").contacts;
  cJson.asset.extras.eidoverse.contacts.wing_l.tier = "intimate";
  put("crow-contacts", glb(cJson));
  const c2 = avatarProfileFor(cf, "2").contacts;
  check("#14 avatarProfileFor reads declared contacts from disk GLB and refreshes on version bump",
    c1?.wing_l?.tier === "social" && c2?.wing_l?.tier === "intimate" && !c1?.hand_l,
    { c1: c1 && Object.keys(c1), c2Tier: c2?.wing_l?.tier });
  // R7 MUST + NIT: corrupt GLB fails closed to literal full body clamp [-2.5,-0.5,-2.5]..[2.5,3.5,2.5] rather than null
  const { MAX_GLTF_NODES } = await import("../../shared/rig.js");
  const isFailClosed = (prof: any) =>
    prof?.bounds?.humanoid === false
    && Array.isArray(prof?.bounds?.receivers) && prof.bounds.receivers.length === 0
    && JSON.stringify(prof?.bounds?.meshBox?.min) === JSON.stringify([-2.5, -0.5, -2.5])
    && JSON.stringify(prof?.bounds?.meshBox?.max) === JSON.stringify([2.5, 3.5, 2.5])
    && Object.keys(prof?.contacts ?? {}).length === 0;
  const badProf = avatarProfileFor(files.notglb, "1");
  check("#14 R7/R8 corrupt GLB fails closed to literal [-2.5,-0.5,-2.5]..[2.5,3.5,2.5] clamp (never failing open to null)",
    isFailClosed(badProf), badProf);

  // R8 MUST 1: 8000-node chain scales linearly vs 1000-node chain (<= 16x; quadratic is 20-64x) and > MAX_GLTF_NODES fails closed
  const mkChainJson = (n: number) => {
    const nodes: any[] = [];
    for (let i = 0; i < n; i++) {
      nodes.push({
        name: i === n - 1 ? "TailTip" : `j${i}`,
        translation: i === 0 ? [0, 1.0, 0] : [0, 0, -0.0002],
        ...(i < n - 1 ? { children: [i + 1] } : {}),
      });
    }
    return {
      scene: 0, scenes: [{ nodes: [0] }], nodes,
      extensions: { VRMC_vrm: { humanoid: { humanBones: { hips: { node: 0 } } } } },
      asset: { version: "2.0", extras: { eidoverse: { contacts: { tail_tip: { node: "TailTip", offset: [0, 0, 0], tier: "intimate" } } } } },
    };
  };
  const fChainSmall = put("chain-1000", glb(mkChainJson(1000)));
  const fChainOk = put("chain-8000", glb(mkChainJson(8000)));
  const fChainOver = put("chain-over", glb(mkChainJson(MAX_GLTF_NODES + 1)));
  avatarProfileFor(fChainSmall, "warm");
  const tSmall0 = performance.now();
  avatarProfileFor(fChainSmall, "timed");
  const chainSmallMs = performance.now() - tSmall0;
  const tChain0 = performance.now();
  const pChainOk = avatarProfileFor(fChainOk, "timed");
  const chainMs = performance.now() - tChain0;
  const pChainOver = avatarProfileFor(fChainOver, "1");
  check("#14 R8 MUST 1: 8000-node chain scales linearly vs 1000-node chain (<= 16x, < 1000 ms) and > 8192 nodes fails closed",
    chainMs < 1000 && chainMs <= Math.max(chainSmallMs * 16, 80) && (pChainOk.bounds?.receivers?.length ?? 0) === 1 && isFailClosed(pChainOver),
    { chainSmallMs: Number(chainSmallMs.toFixed(1)), chainMs: Number(chainMs.toFixed(1)), ratio: Number((chainMs / Math.max(chainSmallMs, 0.1)).toFixed(1)), okRecv: pChainOk.bounds?.receivers?.length });

  // R9 MUST: mesh fan-out (8000 nodes referencing one 10,000-primitive mesh, with multi-primitive union) stays O(primitives + nodes)
  const fanNodes: any[] = [];
  for (let i = 0; i < 8000; i++) fanNodes.push({ name: `n${i}`, mesh: 0, translation: [0, i === 7999 ? 1.5 : 0.2, 0] });
  const fanPrims = Array.from({ length: 10_000 }, (_, i) => ({ attributes: { POSITION: i === 9999 ? 1 : 0 } }));
  const fanJson = {
    asset: { version: "2.0" },
    scene: 0, scenes: [{ nodes: fanNodes.map((_, i) => i) }],
    nodes: fanNodes,
    meshes: [{ primitives: fanPrims }],
    accessors: [
      { min: [-0.2, 0, -0.2], max: [0.2, 0.4, 0.2] },
      { min: [-0.5, 0, -0.2], max: [0.2, 0.4, 0.2] },
    ],
  };
  const fFan = put("mesh-fanout", glb(fanJson));
  avatarProfileFor(fFan, "warm");
  const tFan0 = performance.now();
  const pFan = avatarProfileFor(fFan, "timed");
  const fanMs = performance.now() - tFan0;
  check("#14 R9 MUST: 8000-node x 10k-primitive mesh fan-out profiles in O(primitives + nodes) with multi-primitive transformed meshBox union",
    fanMs < 1000 && pFan.bounds?.humanoid === false
      && Math.abs((pFan.bounds?.meshBox?.max?.[1] ?? 0) - 1.9) < 1e-6
      && Math.abs((pFan.bounds?.meshBox?.min?.[0] ?? 0) + 0.5) < 1e-6,
    { fanMs: Number(fanMs.toFixed(1)), meshBox: pFan.bounds?.meshBox });

  // R8 MUST 2: strict-or-closed validation fails closed on every off-spec graph / humanoid index case
  const strictCases: [string, any][] = [
    ["string child index", {
      scene: 0, scenes: [{ nodes: [0] }],
      nodes: [{ name: "Hips", translation: [0, 1, 0], children: ["1"] }, { name: "Wing", translation: [0.9, 0.6, -0.15] }],
      extensions: { VRMC_vrm: { humanoid: { humanBones: { hips: { node: 0 } } } } },
      asset: { version: "2.0", extras: { eidoverse: { contacts: { wing: { node: "Wing", tier: "intimate" } } } } },
    }],
    ["out-of-scene parent of scene root", {
      scene: 0, scenes: [{ nodes: [0] }],
      nodes: [
        { name: "Hips", translation: [0, 1, 0], children: [1] },
        { name: "Wing", translation: [0.9, 0.6, -0.15] },
        { name: "Rogue", translation: [40, 0, 0], children: [0] },
      ],
      extensions: { VRMC_vrm: { humanoid: { humanBones: { hips: { node: 0 } } } } },
      asset: { version: "2.0", extras: { eidoverse: { contacts: { wing: { node: "Wing", tier: "intimate" } } } } },
    }],
    ["string VRMC_vrm humanBone index", {
      scene: 0, scenes: [{ nodes: [0] }],
      nodes: [{ name: "Hips", translation: [0, 1, 0], children: [1] }, { name: "Head", translation: [0, 0.5, 0] }],
      extensions: { VRMC_vrm: { humanoid: { humanBones: { hips: { node: 0 }, head: { node: "1" } } } } },
      asset: { version: "2.0" },
    }],
    ["string VRM0 humanBone index", {
      scene: 0, scenes: [{ nodes: [0] }],
      nodes: [{ name: "Hips", translation: [0, 1, 0], children: [1] }, { name: "Head", translation: [0, 0.5, 0] }],
      extensions: { VRM: { humanoid: { humanBones: [{ bone: "hips", node: 0 }, { bone: "head", node: "1" }] } } },
      asset: { version: "2.0" },
    }],
    ["multi-parent node", {
      scene: 0, scenes: [{ nodes: [0, 1] }],
      nodes: [{ name: "A", children: [2] }, { name: "B", children: [2] }, { name: "C" }],
      asset: { version: "2.0" },
    }],
    ["cycle", {
      scene: 0, scenes: [{ nodes: [0] }],
      nodes: [{ name: "Root" }, { name: "A", children: [2] }, { name: "B", children: [1] }],
      asset: { version: "2.0" },
    }],
    ["non-array children {}", {
      scene: 0, scenes: [{ nodes: [0] }],
      nodes: [{ name: "A", children: {} }],
      asset: { version: "2.0" },
    }],
    ["string mesh index", {
      scene: 0, scenes: [{ nodes: [0] }],
      nodes: [{ name: "Body", mesh: "0" }],
      meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }],
      accessors: [{ min: [-0.5, 0, -0.5], max: [0.5, 1.5, 0.5] }],
      asset: { version: "2.0" },
    }],
    ["out-of-range mesh index", {
      scene: 0, scenes: [{ nodes: [0] }],
      nodes: [{ name: "Body", mesh: 99 }],
      meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }],
      asset: { version: "2.0" },
    }],
    ["string scene index", {
      scene: "0", scenes: [{ nodes: [0] }], nodes: [{ name: "A" }], asset: { version: "2.0" },
    }],
    ["out-of-range scene index", {
      scene: 5, scenes: [{ nodes: [0] }], nodes: [{ name: "A" }], asset: { version: "2.0" },
    }],
    ["non-array scene.nodes", {
      scene: 0, scenes: [{ nodes: {} }], nodes: [{ name: "A" }], asset: { version: "2.0" },
    }],
    ["string scene root index", {
      scene: 0, scenes: [{ nodes: ["0"] }], nodes: [{ name: "A" }], asset: { version: "2.0" },
    }],
    ["duplicate scene root", {
      scene: 0, scenes: [{ nodes: [0, 0] }], nodes: [{ name: "A" }], asset: { version: "2.0" },
    }],
    ["non-object node entry", {
      scene: 0, scenes: [{ nodes: [0] }], nodes: [null], asset: { version: "2.0" },
    }],
    ["wrong VRMC_vrm humanBones shape", {
      scene: 0, scenes: [{ nodes: [0] }], nodes: [{ name: "Hips" }],
      extensions: { VRMC_vrm: { humanoid: { humanBones: [] } } }, asset: { version: "2.0" },
    }],
    ["out-of-range VRMC_vrm humanBone index", {
      scene: 0, scenes: [{ nodes: [0] }], nodes: [{ name: "Hips" }],
      extensions: { VRMC_vrm: { humanoid: { humanBones: { hips: { node: 99 } } } } }, asset: { version: "2.0" },
    }],
    ["wrong VRM0 humanBones shape", {
      scene: 0, scenes: [{ nodes: [0] }], nodes: [{ name: "Hips" }],
      extensions: { VRM: { humanoid: { humanBones: {} } } }, asset: { version: "2.0" },
    }],
    ["out-of-range VRM0 humanBone index", {
      scene: 0, scenes: [{ nodes: [0] }], nodes: [{ name: "Hips" }],
      extensions: { VRM: { humanoid: { humanBones: [{ bone: "hips", node: 99 }] } } }, asset: { version: "2.0" },
    }],
  ];
  for (const [label, json] of strictCases) {
    const f = put(`strict-${label.replace(/[^a-z0-9]+/gi, "-")}`, glb(json));
    const p = avatarProfileFor(f, "1");
    check(`#14 R8/R9 strict-or-closed: ${label} fails closed to full body clamp`, isFailClosed(p), p);
  }
  // R7 NIT: MCPL physics __vrm0 uses isVrm0(g) (dual VRMC_vrm + VRM asset is VRM1, not VRM0)
  const { ReachBody } = await import("../../mcpl/physics.ts");
  const dualJson = {
    asset: { version: "2.0", extras: { eidoverse: { contacts: { nose_fwd: { bone: "head", offset: [0, 0, 0.3], tier: "social" } } } } },
    scenes: [{ nodes: [0] }],
    nodes: [
      { name: "Hips", translation: [0, 1.0, 0], children: [1] },
      { name: "Head", translation: [0, 0.5, 0] },
    ],
    extensions: {
      VRMC_vrm: { specVersion: "1.0", humanoid: { humanBones: { hips: { node: 0 }, head: { node: 1 } } } },
      VRM: { humanoid: { humanBones: [{ bone: "hips", node: 0 }, { bone: "head", node: 1 }] } },
    },
  };
  const badRbJson = {
    asset: { version: "2.0", extras: { eidoverse: { contacts: { wing: { node: "Wing", tier: "intimate" } } } } },
    scene: 0, scenes: [{ nodes: [0] }],
    nodes: [{ name: "Hips", translation: [0, 1.0, 0], children: ["1"] }, { name: "Wing", translation: [0.9, 0.5, 0] }],
    extensions: { VRMC_vrm: { specVersion: "1.0", humanoid: { humanBones: { hips: { node: 0 } } } } },
  };
  const dualSrv = Bun.serve({
    port: 0,
    fetch: (req) => new Response(glb(req.url.includes("bad.vrm") ? badRbJson : dualJson)),
  });
  try {
    const rb = await ReachBody.create(`http://127.0.0.1:${dualSrv.port}`, "eidoverse/assets/vrms/dual.vrm?v=1");
    const tgt = rb?.contact("nose_fwd", 0);
    check("#14 R7 NIT MCPL ReachBody __vrm0 uses isVrm0(g) (dual VRMC_vrm+VRM stays +Z VRM1)",
      !!rb && !!tgt && tgt.pos[2] > 0.25,
      { pos: tgt?.pos });
    const badRb = await ReachBody.create(`http://127.0.0.1:${dualSrv.port}`, "eidoverse/assets/vrms/bad.vrm?v=1");
    check("#14 R9 SHOULD MCPL ReachBody strict mode fails closed on off-spec glTF",
      !!badRb && isFailClosed({ bounds: badRb.bounds, contacts: badRb.contactSpecs }),
      { bounds: badRb?.bounds, contacts: badRb?.contactSpecs });
  } finally { dualSrv.stop(true); }
}
check("a head joint far out of range has none", vrmHeightFor(files.giant, "1") === null, vrmHeightFor(files.giant, "1"));
check("the range is 0.5 to 4 m: 0.55 and 3.95 are kept, 0.45 and 4.05 have none",
  near(vrmHeightFor(files.small, "1"), 0.55) && near(vrmHeightFor(files.tall, "1"), 3.95)
    && vrmHeightFor(files.tiny, "1") === null && vrmHeightFor(files.toolong, "1") === null,
  [files.small, files.tall, files.tiny, files.toolong].map((f) => vrmHeightFor(f, "1")));
check("a file whose header isn't glTF's has none, though its JSON would read", vrmHeightFor(files.notglb, "1") === null, vrmHeightFor(files.notglb, "1"));
{
  // a JSON chunk that claims 2 GB in a file of a few hundred bytes: read at its
  // claimed length, it would be decoded as 2 GB of text before failing to parse
  const lying = body(V1), dv = new DataView(lying.buffer);
  dv.setUint32(12, 0x7fffffff, true);
  const f = put("lying", lying);
  const before = process.memoryUsage().rss;
  const h = vrmHeightFor(f, "1");
  const grew = process.memoryUsage().rss - before;
  check("a header that claims a 2 GB JSON chunk gives none, without decoding it", h === null && grew < 500e6,
    { h, grewMB: Math.round(grew / 1e6) });
}
{
  // a humanoid whose JSON chunk, padded with JSON's own whitespace, runs past
  // 16 MiB: no real VRM's does, and it isn't decoded
  const f = put("padded", body(V1, { extra: 16 * 1024 * 1024 }));
  check("a JSON chunk past 16 MiB isn't read, though it would parse", vrmHeightFor(f, "1") === null, vrmHeightFor(f, "1"));
}
{
  // a read that fails (here the path is a directory: EISDIR) isn't remembered,
  // so once the file is readable at the same version, it reads
  const f = join(vdir, "flaky.vrm");
  mkdirSync(f);
  const first = vrmHeightFor(f, "1");
  rmSync(f, { recursive: true });
  writeFileSync(f, body(V1));
  check("a failed read isn't remembered: the same version reads once it can", first === null && near(vrmHeightFor(f, "1"), 1.5),
    { first, then: vrmHeightFor(f, "1") });
}
{
  const f = put("changing", body(V1));
  const first = vrmHeightFor(f, "1");
  writeFileSync(f, body(V1, { headY: 0.6 }));
  check("the same version answers from memory, without reading the file again", near(vrmHeightFor(f, "1"), 1.5) && near(first, 1.5), vrmHeightFor(f, "1"));
  check("a new version reads the file again", near(vrmHeightFor(f, "2"), 1.63), vrmHeightFor(f, "2"));
}

// ---- 2. the door reads the same rule ---------------------------------------
console.log("the door's bodyHeightFor (mcpl/rig-bones.ts)");
const { bodyHeightFor } = await import("../../mcpl/rig-bones.ts");
const srv = Bun.serve({ port: 0, fetch: (req) => {
  const path = decodeURIComponent(new URL(req.url).pathname).replace(/^\/library\//, "");
  return new Response(Bun.file(join(root, "lib", path)));
} });
try {
  const base = `http://localhost:${srv.port}`;
  for (const name of ["plain", "worn", "scaled", "headless", "giant"]) {
    const door = await bodyHeightFor(base, `eidoverse/assets/vrms/${name}.vrm?v=1`);
    const file = vrmHeightFor(files[name], "1");
    check(`${name}: the door reads the stature the roster's vrmHeightFor reads (${file?.toFixed(3) ?? "none"})`, door === file, { door, file });
  }
} finally { srv.stop(true); }

// ---- 3. the roster's ladder ---------------------------------------------------
console.log("the roster's height (server/routes.ts avatarRoster)");
mkdirSync(join(root, "defs", "avatars"), { recursive: true });
writeFileSync(join(root, "defs", "avatars", "declared.json"), JSON.stringify({ height: 1.8 }));
mkdirSync(join(root, "opt", "thumbs"), { recursive: true });
// what wearers' browsers posted (POST /thumb): the portrait's framing height
writeFileSync(join(root, "opt", "thumbs", "meta.json"), JSON.stringify({ worn: { h: 2.21 }, headless: { h: 1.62 }, giant: { h: 4 }, my_body: { h: 1.7 }, tagged_cloud_posted: { h: 1.45 } }));
const { avatarRoster } = await import("../../server/routes.ts");
const height = (name: string) => avatarRoster().find((a) => a.name === name)?.height;
check("a body nobody has worn has its file's stature", near(height("plain"), 1.5), height("plain"));
check("a worn body keeps its file's stature, not the posted framing height", near(height("worn"), 1.5), height("worn"));
check("a def's declared height comes first", height("declared") === 1.8, height("declared"));
check("a posted height stands in for a file with no humanoid head", height("headless") === 1.62, height("headless"));
check("…and for a head out of range", height("giant") === 4, height("giant"));
check("a posted height is found under the name's safe form (my body → my_body)", height("my body") === 1.7, height("my body"));
check("with none of them, no height", height("nothing") === null, height("nothing"));
check("a tagged non-humanoid body falls back to its mesh estimate when no height was posted, and a posted height beats the mesh estimate",
  vrmHeightFor(files.tagged_cloud, "1") === null
    && near(taggedMeshHeightFor(files.tagged_cloud, "1"), 2.2)
    && near(height("tagged_cloud"), 2.2)
    && near(height("tagged_cloud_posted"), 1.45),
  { vrm: vrmHeightFor(files.tagged_cloud, "1"), mesh: taggedMeshHeightFor(files.tagged_cloud, "1"), cloud: height("tagged_cloud"), posted: height("tagged_cloud_posted") });
put("plain", body(V1, { headY: 0.6 }), 1_700_000_500_000);   // a re-export
check("a re-export's stature shows at once", near(height("plain"), 1.63), height("plain"));
{
  // a deliberate fork in PATCH_DIR is what /library serves, so the roster versions and measures it (#286)
  const pdir = join(root, "patch", "eidoverse/assets/vrms");
  mkdirSync(pdir, { recursive: true });
  put("forked", body(V1));
  for (const name of ["forked", "patchonly"]) {
    writeFileSync(join(pdir, `${name}.vrm`), body(V1, { headY: 0.6 }));
    utimesSync(join(pdir, `${name}.vrm`), new Date(1_700_000_900_000), new Date(1_700_000_900_000));
  }
  const entry = (name: string) => avatarRoster().find((a) => a.name === name);
  check("a patched body is listed at its patch's version, with its patch's stature",
    entry("forked")?.path.endsWith("?v=1700000900000") === true && near(entry("forked")?.height, 1.63), entry("forked"));
  check("a body only in PATCH_DIR is listed", near(entry("patchonly")?.height, 1.63), entry("patchonly") ?? "not listed");
  // the seat store agrees, and judges a profile against the patched bytes /library serves
  const { seatStore, CLIP_REL } = await import("../../server/seats.ts");
  const sha = (f: string) => createHash("sha256").update(readFileSync(f)).digest("hex");
  mkdirSync(join(root, "lib", CLIP_REL, ".."), { recursive: true });
  writeFileSync(join(root, "lib", CLIP_REL), "a sitting clip");
  const profile = (avatar: string) => ({ avatar, avatarSha256: sha(join(pdir, `${avatar}.vrm`)), pose: "sitchair",
    clipSha256: sha(join(root, "lib", CLIP_REL)), seatContactY: 0.2055,
    derivation: { toolVersion: "seatlab-4", method: "skinned-pelvis-contact-v1",
      winner: { mesh: "Body", vertexIndex: 42, rootLocal: [0, 0.2055, 0] },
      supportPatch: { count: 31, spreadY: 0.0184, radiusXZ: 0.1 }, runs: 3, deterministic: true },
    review: { status: "proposed" } });
  const proposed = seatStore.propose(profile("patchonly"), "test");
  check("a body only in PATCH_DIR is a roster avatar to the seat store too", proposed.ok, proposed);
  // a def pointing a name at a file the scan never finds (#326): the roster lists it, so the seat store must take it
  mkdirSync(join(root, "lib", "eidoverse/assets/bodies"), { recursive: true });
  writeFileSync(join(root, "lib", "eidoverse/assets/bodies", "elsewhere.vrm"), body(V1));
  writeFileSync(join(root, "defs", "avatars", "repointed.json"), JSON.stringify({ vrm: "eidoverse/assets/bodies/elsewhere.vrm" }));
  await pause("the def registry's TTL", 1100);
  const repointed = seatStore.propose({ ...profile("patchonly"), avatar: "repointed" }, "test");
  check("a def-repointed body is listed and is a roster avatar to the seat store (#326)",
    entry("repointed")?.path.startsWith("eidoverse/assets/bodies/elsewhere.vrm") === true && repointed.ok, { listed: entry("repointed"), repointed });
  seatStore.propose(profile("forked"), "test");
  check("a patched body's seat profile is judged against the patched bytes", entry("forked")?.seat?.status === "proposed", entry("forked")?.seat);
  // …and so does the operator's tool, over the same store
  const derivation = join(root, "patchonly-derivation.json");
  writeFileSync(derivation, JSON.stringify(profile("patchonly")));
  const tool = Bun.spawnSync([process.execPath, join(import.meta.dir, "../../tools/operator/seat-accept.ts"), "propose", derivation, "--operator", "test"], { env: process.env });
  check("the operator's seat tool takes a body only in PATCH_DIR too", tool.exitCode === 0, tool.stderr.toString().trim());
}

// ---- 4. the door through the real /library route ------------------------------
console.log("the door's bodyHeightFor through /library (server/routes.ts route)");
{
  const { route } = await import("../../server/routes.ts");
  const { rigBonesFor } = await import("../../mcpl/rig-bones.ts");
  const srv = Bun.serve({ port: 0, fetch: (req) => route(req, { upgrade: () => false, requestIP: () => ({ address: "127.0.0.1" }) } as any) });
  // what the door's own fetches receive, decoded
  const realFetch = globalThis.fetch;
  let received = 0, requests = 0;
  globalThis.fetch = (async (input: any, init?: any) => {
    const res = await realFetch(input, init);
    requests++;
    received += (await res.clone().arrayBuffer()).byteLength;
    return res;
  }) as typeof fetch;
  const base = `http://localhost:${srv.port}`, V = "eidoverse/assets/vrms";
  const door = async (name: string, v = 1_700_000_000_000) => { received = 0; return bodyHeightFor(base, `${V}/${name}.vrm?v=${v}`); };
  try {
    {
      // an upload of a name PATCH_DIR holds would be shadowed by the patch /library serves (#325): refused, nothing written
      const up = (name: string) => realFetch(`${base}/upload?as=avatar&name=${name}`, { method: "POST", body: body(V1), headers: { authorization: "Bearer t0k" } });
      const optVrm = (name: string) => join(root, "opt", V, `${name}.vrm`);
      const shadowed = await up("forked"), fresh = await up("unpatched");
      check("an upload of a patched body's name is refused and not written; another name is taken (#325)",
        shadowed.status === 409 && !existsSync(optVrm("forked")) && fresh.status === 200 && existsSync(optVrm("unpatched")),
        { shadowed: [shadowed.status, await shadowed.text()], fresh: fresh.status });
      // a def that claims the name (and resolves) outranks every scanned file on the roster: the same never-served case
      const claimed = await up("repointed");
      check("an upload of a name a def claims is refused and not written (#325 meets #326's def layer)",
        claimed.status === 409 && !existsSync(optVrm("repointed")), { claimed: [claimed.status, await claimed.text()] });
    }
    put("reexport", body(V1));
    const first = await door("reexport");
    put("reexport", body(V1, { headY: 0.6 }), 1_700_000_500_000);
    const second = await door("reexport", 1_700_000_500_000);
    check("a re-export at the same path is measured again at its new ?v=", near(first, 1.5) && near(second, 1.63), { first, second });
    const renamed = (name: string) => glb({ asset: { version: "2.0" }, scenes: [{ nodes: [0] }],
      nodes: [{ name: "Armature", children: [1] }, { name, translation: [0, 0.9, 0] }],
      extensions: { VRMC_vrm: { specVersion: "1.0", humanoid: { humanBones: { hips: { node: 1 } } } } } });
    put("rebones", renamed("Hips_v1"));
    const bonesBefore = await rigBonesFor(base, `${V}/rebones.vrm?v=1700000000000`);
    put("rebones", renamed("Hips_v2"), 1_700_000_500_000);
    const bonesAfter = await rigBonesFor(base, `${V}/rebones.vrm?v=1700000500000`);
    check("…and so is its rig", bonesBefore?.bones[0] === "Hips_v1" && bonesAfter?.bones[0] === "Hips_v2", { bonesBefore, bonesAfter });
    {
      // a real body's shape: a small JSON chunk, then a 2 MB BIN chunk that /library would gzip whole
      const j = body(V1), bin = new Uint8Array(2 * 1024 * 1024);
      const out = new Uint8Array(j.length + 8 + bin.length), dv = new DataView(out.buffer);
      out.set(j); dv.setUint32(8, out.length, true); dv.setUint32(j.length, bin.length, true); dv.setUint32(j.length + 4, 0x004e4942, true);
      out.set(bin, j.length + 8);
      put("big", out);
      const h = await door("big");
      // 20 bytes for the header request, then the header and JSON chunk (j) for the second
      check("a 2 MB body is measured from its header, not downloaded", near(h, 1.5) && received <= 20 + j.length, { h, received });
    }
    check("a JSON chunk past 16 MiB isn't measured, as the roster's read refuses it", await door("padded") === null, received);
    check("a header claiming a 2 GB JSON chunk isn't measured", await door("lying") === null, received);
    requests = 0;
    for (let i = 0; i < 3; i++) await door("headless");
    check("a body with nothing to measure is read once for its version", requests === 2, { requests });
    requests = 0;
    const oneRig = await rigBonesFor(base, `${V}/plain.vrm?v=7`), oneH = await bodyHeightFor(base, `${V}/plain.vrm?v=7`);
    check("its rig and its stature come from one read", requests === 2 && oneRig?.bones.includes("hips") === true && near(oneH, 1.63), { requests, oneRig, oneH });
    let down = true;
    const flaky = Bun.serve({ port: 0, fetch: () => down ? new Response("busy", { status: 503 }) : new Response(body(V1)) });
    try {
      const during = await bodyHeightFor(`http://localhost:${flaky.port}`, `${V}/plain.vrm?v=flaky`).catch(() => "failed");
      down = false;
      const after = await bodyHeightFor(`http://localhost:${flaky.port}`, `${V}/plain.vrm?v=flaky`);
      check("a failed download isn't remembered: the next call reads", during === "failed" && near(after, 1.5), { during, after });
    } finally { flaky.stop(true); }
    // a server that ignores Range answers 200 with the whole file: downloaded, but the same cap refuses parsing it
    const whole = Bun.serve({ port: 0, fetch: () => new Response(readFileSync(join(vdir, "padded.vrm"))) });
    try {
      check("a JSON chunk past 16 MiB isn't parsed from a whole-file answer either",
        await bodyHeightFor(`http://localhost:${whole.port}`, `${V}/padded.vrm?v=1`) === null);
    } finally { whole.stop(true); }
    // hips named on a node that is its own child: the walk above hips ends, and the separate head is measured
    put("cyclic", glb({ asset: { version: "2.0" }, scenes: [{ nodes: [1] }],
      nodes: [{ name: "Hips", children: [0] }, { name: "Head", translation: [0, 1.4, 0] }],
      extensions: { VRMC_vrm: { specVersion: "1.0", humanoid: { humanBones: { hips: { node: 0 }, head: { node: 1 } } } } } }));
    const cyclic = await door("cyclic"), cyclicRig = await rigBonesFor(base, `${V}/cyclic.vrm?v=1700000000000`);
    check("a node that is its own parent doesn't hang the read", near(cyclic, 1.53) && cyclicRig?.bones.includes("Hips") === true, { cyclic, cyclicRig });
    // two servers serving different bodies at one path and version: each is asked about its own
    const short = Bun.serve({ port: 0, fetch: () => new Response(body(V1)) }), tall = Bun.serve({ port: 0, fetch: () => new Response(body(V1, { headY: 0.6 })) });
    try {
      const a = await bodyHeightFor(`http://localhost:${short.port}`, `${V}/twin.vrm?v=1`), b = await bodyHeightFor(`http://localhost:${tall.port}`, `${V}/twin.vrm?v=1`);
      check("a reading is kept per server", near(a, 1.5) && near(b, 1.63), { a, b });
    } finally { short.stop(true); tall.stop(true); }
    // an empty file has no bytes 0-19 to range over (416): a file with nothing to read, kept like a short one
    put("empty", new Uint8Array(0));
    requests = 0;
    for (let i = 0; i < 3; i++) await door("empty");
    check("an empty file is asked about once for its version", requests === 1, { requests });
    // a head on a node the file doesn't have: no stature, but the rig is still read
    put("nohead", glb({ asset: { version: "2.0" }, nodes: [{ name: "Wing" }], skins: [{ joints: [0] }],
      extensions: { VRMC_vrm: { specVersion: "1.0", humanoid: { humanBones: { head: { node: 99 } } } } } }));
    const noheadRig = await rigBonesFor(base, `${V}/nohead.vrm?v=1`), noheadH = await bodyHeightFor(base, `${V}/nohead.vrm?v=1`);
    check("a stature that can't be read doesn't lose the rig", noheadRig?.bones.includes("Wing") === true && noheadH === null, { noheadRig, noheadH });
    // truncated file (same declared JSON length, short body): stable refusal kept for this version with a truthful reason
    {
      const short = body(V1).subarray(0, 30);
      let hits = 0, truncated = true;
      const srvT = Bun.serve({ port: 0, fetch: (req) => {
        hits++;
        const end = +(/bytes=0-(\d+)/.exec(req.headers.get("range") ?? "")?.[1] ?? -1);
        const src = truncated ? short : body(V1);
        return new Response(src.subarray(0, Math.min(src.length, end + 1)), { status: 206 });
      } });
      try {
        const at = `http://localhost:${srvT.port}`, p = `${V}/trunc.vrm?v=1`;
        const err1 = await bodyHeightFor(at, p).then(() => "", (e: Error) => e.message);
        const hitsAfter1 = hits;
        truncated = false;
        const err2 = await bodyHeightFor(at, p).then(() => "", (e: Error) => e.message);
        const rig2 = await rigBonesFor(at, p);
        check("a stably truncated file under the same header length is kept as a refusal with a truthful reason",
          err1 === "the file is shorter than its own header says" && err2 === err1 && rig2 === null && hitsAfter1 === 2 && hits === 2,
          { err1, err2, rig2, hitsAfter1, hits });
      } finally { srvT.stop(true); }
    }
    // the file is replaced between the header read and the JSON read (header length differs): dropped and retried
    for (const [label, during] of [["a second answer whose header declares a different JSON length", glb({ asset: { version: "2.0" }, nodes: [{ name: "Replaced" }] })],
      ["a second answer whose header claims more than the cap", readFileSync(join(vdir, "padded.vrm")).subarray(0, body(V1).length)]] as const) {
      let swapping = true;
      const swap = Bun.serve({ port: 0, fetch: (req) => {
        const end = +(/bytes=0-(\d+)/.exec(req.headers.get("range") ?? "")?.[1] ?? -1);
        return new Response(end > 19 && swapping ? during : body(V1).subarray(0, end + 1), { status: 206 });
      } });
      try {
        const at = `http://localhost:${swap.port}`, p = `${V}/swap.vrm?v=1`;
        const err = await bodyHeightFor(at, p).then(() => "", (e: Error) => e.message);
        swapping = false;
        const later = await bodyHeightFor(at, p);
        check(`${label} reports a mid-read change and is retried`, err === "the model changed while it was read" && near(later, 1.5), { err, later });
      } finally { swap.stop(true); }
    }
  } finally { globalThis.fetch = realFetch; srv.stop(true); }
}

// ---- 5. #330 Box 1: readings map LRU cap, path/glb invalidation, fresh ?v= on avatar-updated ----
{
  const RB: any = await import("../../mcpl/rig-bones.ts");
  const { WorldAgent } = await import("../../mcpl/agent.ts");
  // 5a. LRU cap bounds process-global readings across re-exports
  {
    let hits = 0;
    const srvL = Bun.serve({ port: 0, fetch: () => { hits++; return new Response(body(V1)); } });
    try {
      const at = `http://localhost:${srvL.port}`;
      const cap = typeof RB.READINGS_CAP === "number" ? RB.READINGS_CAP : 64;
      for (let i = 0; i <= cap; i++) await RB.bodyHeightFor(at, `eidoverse/assets/vrms/lru.vrm?v=${i}`);
      const afterFill = hits;
      await RB.bodyHeightFor(at, `eidoverse/assets/vrms/lru.vrm?v=${cap}`);   // newest: still cached
      const hitsAfterHot = hits;
      await RB.bodyHeightFor(at, `eidoverse/assets/vrms/lru.vrm?v=0`);        // oldest: evicted, must refetch
      check("readings map is bounded (LRU evicts oldest version past READINGS_CAP while keeping newest cached) (#330)",
        typeof RB.READINGS_CAP === "number" && afterFill === cap + 1 && hitsAfterHot === afterFill && hits === afterFill + 1,
        { cap: RB.READINGS_CAP, afterFill, hitsAfterHot, hits });
    } finally { srvL.stop(true); }
  }
  // 5b. forgetReadings matches def-repointed and .glb paths (not only basename .vrm)
  {
    let tall = false;
    const srvP = Bun.serve({ port: 0, fetch: () => new Response(tall ? body(V1, { headY: 0.6 }) : body(V1)) });
    try {
      const at = `http://localhost:${srvP.port}`, rel = "defs/avatars/custom-rig.glb";
      const h1 = await RB.bodyHeightFor(at, `${rel}?v=1`);
      tall = true;
      RB.forgetReadings(at, "repointed", rel);
      const h2 = await RB.bodyHeightFor(at, `${rel}?v=1`);
      check("forgetReadings invalidates def-repointed / .glb bodies by path, not only .vrm basename (#330)",
        near(h1, 1.5) && near(h2, 1.63), { h1, h2 });
    } finally { srvP.stop(true); }
  }
  // 5c. WorldAgent avatar-updated advances avatar to fresh ?v= and matches def-repointed .glb bodies
  {
    let tall = false, hits = 0;
    const srvA = Bun.serve({ port: 0, fetch: () => { hits++; return new Response(tall ? body(V1, { headY: 0.6 }) : body(V1)); } });
    try {
      const at = `http://localhost:${srvA.port}`, rel = "defs/avatars/custom-rig.glb";
      const ag: any = new WorldAgent({ url: `ws://localhost:${srvA.port}`, world: "test", name: "a", avatar: `${rel}?v=100` });
      ag.water = { level: 0 };
      await ag.measureStature();
      const hBefore = ag.stature();
      tall = true;
      ag.invalidateBodyAsset("repointed", rel, 200);
      await RB.bodyHeightFor(at, `${rel}?v=200`);
      await pause(20);
      const hAfter = ag.stature();
      check("avatar-updated updates a def-repointed .glb body to the new ?v= and re-measures at the new version (#330)",
        near(hBefore, 1.5) && ag.avatar === `${rel}?v=200` && ag.statureFor === `${rel}?v=200` && near(hAfter, 1.63) && hits === 2,
        { hBefore, avatar: ag.avatar, statureFor: ag.statureFor, hAfter, hits });
      ag.close();
    } finally { srvA.stop(true); }
  }
  // 5d. #330 Box 3: headerAndJson caps streaming reads on BOTH Range-ignoring 200 and oversized 206 responses
  {
    const base = body(V1), bin = new Uint8Array(4 * 1024 * 1024);
    const big = new Uint8Array(base.length + 8 + bin.length), dv = new DataView(big.buffer);
    big.set(base); dv.setUint32(8, big.length, true); dv.setUint32(base.length, bin.length, true); dv.setUint32(base.length + 4, 0x004e4942, true);
    let sent206 = 0, sent200 = 0;
    const makeStream = (src: Uint8Array, add: (n: number) => void) => {
      let off = 0, closed = false;
      return new ReadableStream<Uint8Array>({
        async pull(ctrl) {
          if (off >= src.length || closed) { ctrl.close(); return; }
          if (off > 0) await pause(1);
          if (closed) { ctrl.close(); return; }
          const chunk = src.subarray(off, Math.min(src.length, off + 16384));
          off += chunk.length; add(chunk.length); ctrl.enqueue(chunk);
        },
        cancel() { closed = true; },
      });
    };
    const srvBig = Bun.serve({ port: 0, fetch(req) {
      if (new URL(req.url).pathname.includes("over206")) return new Response(makeStream(big, (n) => { sent206 += n; }), { status: 206 });
      return new Response(makeStream(big, (n) => { sent200 += n; }), { status: 200 });
    } });
    try {
      const at = `http://localhost:${srvBig.port}`;
      const h206 = await RB.bodyHeightFor(at, "eidoverse/assets/vrms/over206.vrm?v=1");
      const h200 = await RB.bodyHeightFor(at, "eidoverse/assets/vrms/over200.vrm?v=1");
      check("header reader caps streamed bytes on both oversized 206 and Range-ignoring 200 responses without downloading the 4 MB BIN chunk (#330)",
        near(h206, 1.5) && sent206 < 512_000 && near(h200, 1.5) && sent200 < 512_000,
        { h206, sent206, h200, sent200 });
    } finally { srvBig.stop(true); }
  }
}

S.done();
