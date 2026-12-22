#!/usr/bin/env bun
/**
 * Deterministic generator for `#14` non-humanoid resident-body test fixtures:
 *   - `test/fixtures/dumb-cloud.glb`: faceted low-poly white puff cloud with dark gem eyes, rosy cheeks,
 *     smile, two floating knit red-and-cream mittens (`reach:mitten_l`, `reach:mitten_r`, `mode: "ik"`,
 *     `stretch: "free"`, capped `maxExtendM: 2.0`), and a 3-joint top antenna (`reach:antenna`,
 *     `mode: "aim"`, weighted FK with per-joint clamps). Zero VRM, zero humanBones, zero animation clips.
 *   - `test/fixtures/dumb-cloud-single.glb`: minimal single-effector variant with only `reach:antenna`
 *     (proving pairing is never assumed).
 *
 * Run: bun tools/build-dumb-cloud.ts
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

// Base icosahedron (12 verts, 20 flat-shaded triangles = 60 verts) — crisp low-poly faceted look
const PHI = (1 + Math.sqrt(5)) / 2;
const ICO_V: [number, number, number][] = [
  [-1, PHI, 0], [1, PHI, 0], [-1, -PHI, 0], [1, -PHI, 0],
  [0, -1, PHI], [0, 1, PHI], [0, -1, -PHI], [0, 1, -PHI],
  [PHI, 0, -1], [PHI, 0, 1], [-PHI, 0, -1], [-PHI, 0, 1],
].map(([x, y, z]) => {
  const l = Math.hypot(x, y, z);
  return [x / l, y / l, z / l];
});

const ICO_F: [number, number, number][] = [
  [0, 11, 5], [0, 5, 1], [0, 1, 7], [0, 7, 10], [0, 10, 11],
  [1, 5, 9], [5, 11, 4], [11, 10, 2], [10, 7, 6], [7, 1, 8],
  [3, 9, 4], [3, 4, 2], [3, 2, 6], [3, 6, 8], [3, 8, 9],
  [4, 9, 5], [2, 4, 11], [6, 2, 10], [8, 6, 7], [9, 8, 1],
];

interface PrimData {
  positions: number[];
  normals: number[];
  material: number;
}

function addIco(p: PrimData, cx: number, cy: number, cz: number, rx: number, ry = rx, rz = rx) {
  for (const [ia, ib, ic] of ICO_F) {
    const va = ICO_V[ia]!, vb = ICO_V[ib]!, vc = ICO_V[ic]!;
    const ax = cx + va[0] * rx, ay = cy + va[1] * ry, az = cz + va[2] * rz;
    const bx = cx + vb[0] * rx, by = cy + vb[1] * ry, bz = cz + vb[2] * rz;
    const cxp = cx + vc[0] * rx, cyp = cy + vc[1] * ry, czp = cz + vc[2] * rz;
    const ux = bx - ax, uy = by - ay, uz = bz - az;
    const vx = cxp - ax, vy = cyp - ay, vz = czp - az;
    let nx = uy * vz - uz * vy;
    let ny = uz * vx - ux * vz;
    let nz = ux * vy - uy * vx;
    const nl = Math.hypot(nx, ny, nz) || 1;
    nx /= nl; ny /= nl; nz /= nl;
    p.positions.push(ax, ay, az, bx, by, bz, cxp, cyp, czp);
    p.normals.push(nx, ny, nz, nx, ny, nz, nx, ny, nz);
  }
}

function addBox(p: PrimData, cx: number, cy: number, cz: number, hx: number, hy: number, hz: number) {
  const faces: [[number, number, number], [number, number, number][]][] = [
    [[0, 0, 1], [[-1, -1, 1], [1, -1, 1], [1, 1, 1], [-1, 1, 1]]],
    [[0, 0, -1], [[1, -1, -1], [-1, -1, -1], [-1, 1, -1], [1, 1, -1]]],
    [[1, 0, 0], [[1, -1, 1], [1, -1, -1], [1, 1, -1], [1, 1, 1]]],
    [[-1, 0, 0], [[-1, -1, -1], [-1, -1, 1], [-1, 1, 1], [-1, 1, -1]]],
    [[0, 1, 0], [[-1, 1, 1], [1, 1, 1], [1, 1, -1], [-1, 1, -1]]],
    [[0, -1, 0], [[-1, -1, -1], [1, -1, -1], [1, -1, 1], [-1, -1, 1]]],
  ];
  for (const [n, q] of faces) {
    const pts = q.map(([sx, sy, sz]) => [cx + sx * hx, cy + sy * hy, cz + sz * hz]);
    for (const [i0, i1, i2] of [[0, 1, 2], [0, 2, 3]] as const) {
      p.positions.push(...pts[i0]!, ...pts[i1]!, ...pts[i2]!);
      p.normals.push(...n, ...n, ...n);
    }
  }
}

function buildCloudGlb({ withMittens }: { withMittens: boolean }): Uint8Array {
  // Materials (glTF 2.0 baseColorFactor is linear RGB):
  // 0=cloud white, 1=dark gem eye/smile, 2=rosy cheek, 3=knit crimson mitten, 4=cream cuff, 5=antenna stem, 6=gold bobble
  const materials = [
    { name: "CloudPuff", pbrMetallicRoughness: { baseColorFactor: [0.92, 0.94, 0.98, 1], metallicFactor: 0.0, roughnessFactor: 0.88 } },
    { name: "GemEye", pbrMetallicRoughness: { baseColorFactor: [0.025, 0.018, 0.02, 1], metallicFactor: 0.1, roughnessFactor: 0.25 } },
    { name: "RosyCheek", pbrMetallicRoughness: { baseColorFactor: [0.88, 0.24, 0.30, 1], metallicFactor: 0.0, roughnessFactor: 0.92 } },
    { name: "KnitMitten", pbrMetallicRoughness: { baseColorFactor: [0.58, 0.035, 0.03, 1], metallicFactor: 0.0, roughnessFactor: 0.94 } },
    { name: "CreamCuff", pbrMetallicRoughness: { baseColorFactor: [0.92, 0.82, 0.66, 1], metallicFactor: 0.0, roughnessFactor: 0.95 } },
    { name: "AntennaStem", pbrMetallicRoughness: { baseColorFactor: [0.68, 0.75, 0.86, 1], metallicFactor: 0.05, roughnessFactor: 0.72 } },
    { name: "StarBobble", pbrMetallicRoughness: { baseColorFactor: [0.94, 0.56, 0.06, 1], metallicFactor: 0.15, roughnessFactor: 0.35 } },
  ];

  // Mesh 0: CloudBody (puffy faceted cloud + cute face)
  const cloudWhite: PrimData = { positions: [], normals: [], material: 0 };
  addIco(cloudWhite, 0.0, 1.14, 0.0, 0.33, 0.31, 0.27);
  addIco(cloudWhite, -0.29, 0.97, 0.02, 0.27, 0.25, 0.24);
  addIco(cloudWhite, 0.29, 0.97, 0.02, 0.27, 0.25, 0.24);
  addIco(cloudWhite, -0.17, 0.79, 0.01, 0.25, 0.22, 0.23);
  addIco(cloudWhite, 0.17, 0.79, 0.01, 0.25, 0.22, 0.23);
  addIco(cloudWhite, 0.0, 0.92, 0.05, 0.31, 0.27, 0.26);

  const cloudFace: PrimData = { positions: [], normals: [], material: 1 };
  addIco(cloudFace, -0.13, 0.97, 0.29, 0.042, 0.048, 0.032);
  addIco(cloudFace, 0.13, 0.97, 0.29, 0.042, 0.048, 0.032);
  // Cute U-smile from 3 tiny faceted segments
  addBox(cloudFace, -0.035, 0.895, 0.305, 0.016, 0.014, 0.012);
  addBox(cloudFace, 0.0, 0.882, 0.308, 0.028, 0.011, 0.012);
  addBox(cloudFace, 0.035, 0.895, 0.305, 0.016, 0.014, 0.012);

  const cloudCheeks: PrimData = { positions: [], normals: [], material: 2 };
  addIco(cloudCheeks, -0.22, 0.90, 0.26, 0.052, 0.028, 0.018);
  addIco(cloudCheeks, 0.22, 0.90, 0.26, 0.052, 0.028, 0.018);

  // Mesh 1: Antenna stem segment (extends +Y from 0 to 0.13)
  const stemPrim: PrimData = { positions: [], normals: [], material: 5 };
  addBox(stemPrim, 0, 0.065, 0, 0.018, 0.065, 0.018);

  // Mesh 2: Antenna star/bobble tip
  const tipPrim: PrimData = { positions: [], normals: [], material: 6 };
  addIco(tipPrim, 0, 0.045, 0, 0.055, 0.055, 0.055);

  const meshDefs: { name: string; prims: PrimData[] }[] = [
    { name: "CloudBodyMesh", prims: [cloudWhite, cloudFace, cloudCheeks] },
    { name: "AntennaSegMesh", prims: [stemPrim] },
    { name: "AntennaTipMesh", prims: [tipPrim] },
  ];

  if (withMittens) {
    // Mesh 3: Left Mitten (thumb toward +X inward)
    const mitRedL: PrimData = { positions: [], normals: [], material: 3 };
    addIco(mitRedL, 0, 0.02, 0, 0.075, 0.105, 0.055);
    addIco(mitRedL, 0.065, 0.015, 0.015, 0.035, 0.045, 0.032);
    const mitCuffL: PrimData = { positions: [], normals: [], material: 4 };
    addBox(mitCuffL, 0, -0.075, 0, 0.068, 0.028, 0.052);
    meshDefs.push({ name: "MittenLMesh", prims: [mitRedL, mitCuffL] });

    // Mesh 4: Right Mitten (thumb toward -X inward)
    const mitRedR: PrimData = { positions: [], normals: [], material: 3 };
    addIco(mitRedR, 0, 0.02, 0, 0.075, 0.105, 0.055);
    addIco(mitRedR, -0.065, 0.015, 0.015, 0.035, 0.045, 0.032);
    const mitCuffR: PrimData = { positions: [], normals: [], material: 4 };
    addBox(mitCuffR, 0, -0.075, 0, 0.068, 0.028, 0.052);
    meshDefs.push({ name: "MittenRMesh", prims: [mitRedR, mitCuffR] });
  }

  // Pack geometry buffers
  const chunks: Uint8Array[] = [];
  const bufferViews: any[] = [];
  const accessors: any[] = [];
  const meshes: any[] = [];
  let byteOffset = 0;

  const pushScalar = (arr: number[], computeMinMax: boolean) => {
    const f32 = new Float32Array(arr);
    const bytes = new Uint8Array(f32.buffer);
    const viewIdx = bufferViews.length;
    bufferViews.push({ buffer: 0, byteOffset, byteLength: bytes.byteLength });
    chunks.push(bytes);
    byteOffset += bytes.byteLength;
    const acc: any = { bufferView: viewIdx, componentType: 5126, count: arr.length, type: "SCALAR" };
    if (computeMinMax) {
      acc.min = [Math.min(...arr)];
      acc.max = [Math.max(...arr)];
    }
    const accIdx = accessors.length;
    accessors.push(acc);
    return accIdx;
  };

  const pushVec3 = (arr: number[], computeMinMax: boolean, isAttr = true) => {
    const f32 = new Float32Array(arr);
    const bytes = new Uint8Array(f32.buffer);
    const viewIdx = bufferViews.length;
    bufferViews.push({ buffer: 0, byteOffset, byteLength: bytes.byteLength, ...(isAttr ? { target: 34962 } : {}) });
    chunks.push(bytes);
    byteOffset += bytes.byteLength;
    const count = arr.length / 3;
    const acc: any = { bufferView: viewIdx, componentType: 5126, count, type: "VEC3" };
    if (computeMinMax) {
      const min = [Infinity, Infinity, Infinity];
      const max = [-Infinity, -Infinity, -Infinity];
      for (let i = 0; i < arr.length; i += 3) {
        for (let k = 0; k < 3; k++) {
          if (arr[i + k]! < min[k]!) min[k] = arr[i + k]!;
          if (arr[i + k]! > max[k]!) max[k] = arr[i + k]!;
        }
      }
      acc.min = min;
      acc.max = max;
    }
    const accIdx = accessors.length;
    accessors.push(acc);
    return accIdx;
  };

  for (const md of meshDefs) {
    const primitives = md.prims.map((pr) => ({
      attributes: {
        POSITION: pushVec3(pr.positions, true),
        NORMAL: pushVec3(pr.normals, false),
      },
      material: pr.material,
    }));
    meshes.push({ name: md.name, primitives });
  }

  // Node hierarchy:
  // 0: CloudRoot (tags: root, seat)
  // 1: CloudBody (mesh 0)
  // 2: CloudHead (tags: head, gaze) @ (0, 0.97, 0.20)
  // 3: Antenna_1 (mesh 1) @ (0, 1.43, 0)
  // 4: Antenna_2 (mesh 1) @ (0, 0.13, 0) [child of 3]
  // 5: Antenna_Tip (mesh 2, tag reach:antenna) @ (0, 0.13, 0) [child of 4]
  // 6: NameplateAnchor (tag nameplate) @ (0, 1.92, 0)
  // If withMittens:
  // 7: MittenL_Anchor @ (-0.42, 0.96, 0.06)
  // 8: MittenL (mesh 3, tag reach:mitten_l) @ (-0.18, 0.04, 0.08) [child of 7]
  // 9: MittenR_Anchor @ (0.42, 0.96, 0.06)
  // 10: MittenR (mesh 4, tag reach:mitten_r) @ (0.18, -0.04, 0.08) [child of 9]
  const rootChildren = withMittens ? [1, 2, 3, 6, 7, 9] : [1, 2, 3, 6];
  const nodes: any[] = [
    { name: "CloudRoot", children: rootChildren, extras: { eidoverse: { tags: ["root", "seat"] } } },
    { name: "CloudBody", mesh: 0 },
    { name: "CloudHead", translation: [0, 0.97, 0.20], extras: { eidoverse: { tags: ["head", "gaze"] } } },
    { name: "Antenna_1", mesh: 1, translation: [0, 1.43, 0], children: [4] },
    { name: "Antenna_2", mesh: 1, translation: [0, 0.13, 0], children: [5] },
    { name: "Antenna_Tip", mesh: 2, translation: [0, 0.13, 0], extras: { eidoverse: { tags: ["reach:antenna"] } } },
    { name: "NameplateAnchor", translation: [0, 1.92, 0], extras: { eidoverse: { tags: ["nameplate"] } } },
  ];

  const chains: Record<string, any> = {
    antenna: {
      nodes: ["Antenna_1", "Antenna_2", "Antenna_Tip"],
      mode: "aim",
      stretch: 1.0,
      weights: [0.2, 0.35, 0.45],
      limits: { maxBendDeg: [35, 45, 55] },
      contact: { normal: [0, 1, 0], forward: [0, 0, 1], standoffM: 0.03 },
    },
  };
  const contacts: Record<string, any> = {
    cloud_top: { node: "CloudRoot", offset: [0, 1.42, 0], normal: [0, 1, 0], tier: "social", tags: ["head", "cloud"] },
    core: { node: "CloudRoot", offset: [0, 0.95, 0], normal: [0, 0, 1], tier: "intimate", tags: ["torso", "cloud"] },
    antenna_tip: { node: "Antenna_Tip", offset: [0, 0.045, 0], normal: [0, 1, 0], tier: "social", tags: ["antenna", "head"] },
  };

  if (withMittens) {
    nodes.push(
      { name: "MittenL_Anchor", translation: [-0.42, 0.96, 0.06], children: [8] },
      { name: "MittenL", mesh: 3, translation: [-0.18, 0.04, 0.08], extras: { eidoverse: { tags: ["reach:mitten_l"] } } },
      { name: "MittenR_Anchor", translation: [0.42, 0.96, 0.06], children: [10] },
      { name: "MittenR", mesh: 4, translation: [0.18, -0.04, 0.08], extras: { eidoverse: { tags: ["reach:mitten_r"] } } },
    );
    chains.mitten_l = {
      nodes: ["MittenL_Anchor", "MittenL"],
      mode: "ik",
      floating: true,
      stretch: "free",
      maxExtendM: 2.0,
      contact: { normal: [0, 0, 1], forward: [0, 1, 0], standoffM: 0.04 },
    };
    chains.mitten_r = {
      nodes: ["MittenR_Anchor", "MittenR"],
      mode: "ik",
      floating: true,
      stretch: "free",
      maxExtendM: 2.0,
      contact: { normal: [0, 0, 1], forward: [0, 1, 0], standoffM: 0.04 },
    };
    contacts.mitten_l = { node: "MittenL", offset: [0, 0, 0.05], normal: [0, 0, 1], tier: "social", tags: ["hand", "hand_l"] };
    contacts.mitten_r = { node: "MittenR", offset: [0, 0, 0.05], normal: [0, 0, 1], tier: "social", tags: ["hand", "hand_r"] };
  }

  const animations: any[] = [];
  const clips: Record<string, string> = {};
  if (withMittens) {
    // Minimal 3-keyframe creator gesture clip ("PuffBounce", slots "puff" & "cheer"): lifts CloudBody +0.22m and returns to rest.
    const timeAcc = pushScalar([0.0, 0.2, 0.4], true);
    const transAcc = pushVec3([0, 0, 0, 0, 0.22, 0, 0, 0, 0], false, false);
    animations.push({
      name: "PuffBounce",
      samplers: [{ input: timeAcc, output: transAcc, interpolation: "LINEAR" }],
      channels: [{ sampler: 0, target: { node: 1, path: "translation" } }],
    });
    clips.puff = "PuffBounce";
    clips.cheer = "PuffBounce";

    // Simple 1.2s creator dance clip ("CloudDance", slot "dance"): bobs/sways CloudBody while alternating MittenL/MittenR.
    const dTime = pushScalar([0.0, 0.3, 0.6, 0.9, 1.2], true);
    const dBody = pushVec3([
      0, 0, 0,
      -0.12, 0.18, 0,
      0, 0.04, 0,
      0.12, 0.18, 0,
      0, 0, 0,
    ], false, false);
    const dMittenL = pushVec3([
      -0.18, 0.04, 0.08,
      -0.22, 0.34, 0.14,
      -0.18, 0.04, 0.08,
      -0.14, -0.06, 0.06,
      -0.18, 0.04, 0.08,
    ], false, false);
    const dMittenR = pushVec3([
      0.18, -0.04, 0.08,
      0.14, -0.10, 0.06,
      0.18, -0.04, 0.08,
      0.22, 0.34, 0.14,
      0.18, -0.04, 0.08,
    ], false, false);
    animations.push({
      name: "CloudDance",
      samplers: [
        { input: dTime, output: dBody, interpolation: "LINEAR" },
        { input: dTime, output: dMittenL, interpolation: "LINEAR" },
        { input: dTime, output: dMittenR, interpolation: "LINEAR" },
      ],
      channels: [
        { sampler: 0, target: { node: 1, path: "translation" } },
        { sampler: 1, target: { node: 8, path: "translation" } },
        { sampler: 2, target: { node: 10, path: "translation" } },
      ],
    });
    clips.dance = "CloudDance";
  }

  const gltf: any = {
    asset: {
      version: "2.0",
      generator: "eidoverse build-dumb-cloud.ts",
      extras: {
        eidoverse: {
          body: {
            tags: {
              root: "CloudRoot",
              seat: "CloudRoot",
              head: "CloudHead",
              gaze: "CloudHead",
              nameplate: "NameplateAnchor",
            },
            chains,
            clips,
          },
          contacts,
        },
      },
    },
    scene: 0,
    scenes: [{ name: "DumbCloudScene", nodes: [0] }],
    nodes,
    meshes,
    materials,
    ...(animations.length ? { animations } : {}),
    accessors,
    bufferViews,
    buffers: [{ byteLength: byteOffset }],
  };

  const jsonBytesRaw = new TextEncoder().encode(JSON.stringify(gltf));
  const jsonPad = (4 - (jsonBytesRaw.byteLength % 4)) % 4;
  const jsonLen = jsonBytesRaw.byteLength + jsonPad;
  const binPad = (4 - (byteOffset % 4)) % 4;
  const binLen = byteOffset + binPad;
  const totalLen = 12 + 8 + jsonLen + 8 + binLen;

  const out = new Uint8Array(totalLen);
  const dv = new DataView(out.buffer);
  // GLB header
  dv.setUint32(0, 0x46546c67, true); // 'glTF'
  dv.setUint32(4, 2, true);          // version 2
  dv.setUint32(8, totalLen, true);
  // JSON chunk
  dv.setUint32(12, jsonLen, true);
  dv.setUint32(16, 0x4e4f534a, true); // 'JSON'
  out.set(jsonBytesRaw, 20);
  for (let i = 0; i < jsonPad; i++) out[20 + jsonBytesRaw.byteLength + i] = 0x20;
  // BIN chunk
  const binOff = 20 + jsonLen;
  dv.setUint32(binOff, binLen, true);
  dv.setUint32(binOff + 4, 0x004e4942, true); // 'BIN\0'
  let cur = binOff + 8;
  for (const c of chunks) { out.set(c, cur); cur += c.byteLength; }
  return out;
}

const outDir = join(ROOT, "test/fixtures");
mkdirSync(outDir, { recursive: true });
const full = buildCloudGlb({ withMittens: true });
const single = buildCloudGlb({ withMittens: false });
writeFileSync(join(outDir, "dumb-cloud.glb"), full);
writeFileSync(join(outDir, "dumb-cloud-single.glb"), single);
console.log(`wrote test/fixtures/dumb-cloud.glb (${full.byteLength} bytes)`);
console.log(`wrote test/fixtures/dumb-cloud-single.glb (${single.byteLength} bytes)`);
