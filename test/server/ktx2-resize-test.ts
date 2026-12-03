// bun test/server/ktx2-resize-test.ts — what optimize.ts asks a `ktx create` encoder for, on the stand-in encoder
// (test/fixtures/fake-ktx2.ts writes a KTX2 at the size it is handed). `ktx create` has no --resize, so optimize.ts
// resizes through sharp first to keep the 1024² texel budget; toktx's --resize argv is store-variants' row.
//   capped   — a 2048² base-colour PNG comes out of optimizeGlbKtx2 as a 1024² KTX2
//   aspect   — a 2048x1024 texture keeps its aspect (1024x512)
//   small    — a 512² texture is untouched (512²)
//   no sharp — with sharp off (KTX2_NO_SHARP=1), an over-cap texture is skipped, not shipped full-size
//   transfer — a data map is ASSIGNED linear (R8G8B8A8_UNORM --assign-tf linear), never converted from sRGB; a colour map srgb;
//              and toktx's argv, on its own stand-in: --assign_oetf linear / srgb
import { Document, NodeIO } from "@gltf-transform/core";
import { rmSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { optimizeGlbKtx2, getSharp } from "../../server/optimize.ts";
import { fakeKtx2Encoder } from "../fixtures/fake-ktx2.ts";
import { suite } from "../gate/suite.ts";

const S = suite("ktx2-resize");
const check = (name: string, ok: unknown, detail?: unknown) => S.check(name, ok, detail);

const { path: encoder, dir: FAKE_DIR } = fakeKtx2Encoder("ktx");
process.on("exit", () => rmSync(FAKE_DIR, { recursive: true, force: true }));
const { sharp } = await getSharp();
const NO_SHARP_CHILD = process.argv.includes("--no-sharp-child");   // the child run below, spawned with KTX2_NO_SHARP=1

async function png(w: number, h: number): Promise<Uint8Array> {
  const raw = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = (y * w + x) * 4; raw[i] = (x * 255 / w) | 0; raw[i + 1] = (y * 255 / h) | 0; raw[i + 2] = ((x >> 5) & 1) * 255; raw[i + 3] = 255;
  }
  return new Uint8Array(await sharp(Buffer.from(raw), { raw: { width: w, height: h, channels: 4 } }).png().toBuffer());
}

async function glbWith(w: number, h: number, normal = false): Promise<Uint8Array> {
  const doc = new Document();
  const buf = doc.createBuffer();
  const tex = doc.createTexture(normal ? "normal" : "albedo").setImage(await png(w, h)).setMimeType("image/png");
  const mat = normal ? doc.createMaterial("m").setNormalTexture(tex) : doc.createMaterial("m").setBaseColorTexture(tex);
  const pos = doc.createAccessor().setType("VEC3").setArray(new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0])).setBuffer(buf);
  const uv = doc.createAccessor().setType("VEC2").setArray(new Float32Array([0, 0, 1, 0, 0, 1])).setBuffer(buf);
  const prim = doc.createPrimitive().setAttribute("POSITION", pos).setAttribute("TEXCOORD_0", uv).setMaterial(mat);
  doc.createScene().addChild(doc.createNode("n").setMesh(doc.createMesh("mesh").addPrimitive(prim)));
  return new NodeIO().writeBinary(doc);
}

function ktx2Dims(glb: Uint8Array): [number, number][] {
  const dv = new DataView(glb.buffer, glb.byteOffset, glb.byteLength);
  const jsonLen = dv.getUint32(12, true);
  const json = JSON.parse(new TextDecoder().decode(glb.subarray(20, 20 + jsonLen)));
  const bin = 20 + jsonLen + 8;
  const out: [number, number][] = [];
  for (const im of json.images ?? []) {
    const bv = json.bufferViews[im.bufferView]; const o = bin + (bv.byteOffset ?? 0);
    if (im.mimeType !== "image/ktx2") { out.push([-1, -1]); continue; }
    out.push([dv.getUint32(o + 20, true), dv.getUint32(o + 24, true)]);   // KTX2 header: pixelWidth @20, pixelHeight @24
  }
  return out;
}

if (NO_SHARP_CHILD) {   // child: only the over-cap case. It must not come out as a full-size KTX2 under the texel1024 recipe
  const r = await optimizeGlbKtx2(await glbWith(2048, 2048), encoder);
  const dims = r.out ? ktx2Dims(r.out) : [];
  const ok = r.out === null && !dims.some(([w, h]) => w < 0 || w > 1024 || h > 1024) && r.converted === 0 && r.failed.includes("albedo");
  console.log(`NO_SHARP ${ok ? "OK" : "WRONG"} ${JSON.stringify({ dims, converted: r.converted, failed: r.failed })}`); process.exit(0);
}
for (const [w, h, want, name] of [[2048, 2048, [1024, 1024], "capped: 2048² → 1024²"], [2048, 1024, [1024, 512], "aspect: 2048x1024 → 1024x512"], [512, 512, [512, 512], "small: 512² untouched"]] as const) {
  const r = await optimizeGlbKtx2(await glbWith(w, h), encoder);
  const dims = r.out ? ktx2Dims(r.out) : [];
  check(name, dims.length === 1 && dims[0][0] === want[0] && dims[0][1] === want[1], `got ${JSON.stringify(dims)}${r.out ? "" : " (no output: " + JSON.stringify(r).slice(0, 160) + ")"}`);
}
{ const child = Bun.spawnSync([process.execPath, import.meta.path, "--no-sharp-child"], { env: { ...process.env, KTX2_NO_SHARP: "1" } });
  const line = new TextDecoder().decode(child.stdout).split("\n").find((l) => l.startsWith("NO_SHARP")) ?? "(no answer)";
  check("no sharp: a 2048² texture is skipped as failed, never shipped over the cap (Greptile #207)", /^NO_SHARP OK/.test(line), line); }
{ // ktx create given a UNORM format CONVERTS an untagged 8-bit PNG from sRGB unless told to assign: a flat normal (127) came out 54
  const log = join(FAKE_DIR, "argv.log"), logging = fakeKtx2Encoder("ktx", { FAKE_TOKTX_ARGLOG: log });
  await optimizeGlbKtx2(await glbWith(64, 64, true), logging.path);
  await optimizeGlbKtx2(await glbWith(64, 64), logging.path);
  rmSync(logging.dir, { recursive: true, force: true });
  const [data, colour] = readFileSync(log, "utf8").trim().split("\n");
  // a flag given once, its value right after it: a later copy of the flag would override the first
  const has = (line: string, ...pairs: string[]) => { const t = line.split(" ");
    for (let i = 0; i < pairs.length; i += 2) { const at = t.flatMap((x, k) => (x === pairs[i] ? [k] : []));
      if (at.length !== 1 || t[at[0] + 1] !== pairs[i + 1]) return false; }
    return true; };
  check("transfer: a data map is assigned linear, never converted from sRGB (R8G8B8A8_UNORM --assign-tf linear)",
    has(data, "--format", "R8G8B8A8_UNORM", "--assign-tf", "linear") && !/--convert/.test(data), data);
  check("transfer: a colour map is assigned sRGB (R8G8B8A8_SRGB --assign-tf srgb)",
    has(colour, "--format", "R8G8B8A8_SRGB", "--assign-tf", "srgb") && !/--convert/.test(colour), colour);
}
{ // toktx, the encoder findKtx2Encoder prefers, takes the transfer as --assign_oetf
  const log = join(FAKE_DIR, "argv-toktx.log"), logging = fakeKtx2Encoder("toktx", { FAKE_TOKTX_ARGLOG: log });
  await optimizeGlbKtx2(await glbWith(64, 64, true), logging.path);
  await optimizeGlbKtx2(await glbWith(64, 64), logging.path);
  rmSync(logging.dir, { recursive: true, force: true });
  const [data, colour] = readFileSync(log, "utf8").trim().split("\n");
  // a flag given once, its value right after it: a later copy of the flag would override the first
  const has = (line: string, ...pairs: string[]) => { const t = line.split(" ");
    for (let i = 0; i < pairs.length; i += 2) { const at = t.flatMap((x, k) => (x === pairs[i] ? [k] : []));
      if (at.length !== 1 || t[at[0] + 1] !== pairs[i + 1]) return false; }
    return true; };
  check("transfer (toktx): a normal map is assigned linear (--assign_oetf linear)", has(data, "--assign_oetf", "linear"), data);
  check("transfer (toktx): a colour map is assigned sRGB (--assign_oetf srgb)", has(colour, "--assign_oetf", "srgb"), colour);
}
S.done();
