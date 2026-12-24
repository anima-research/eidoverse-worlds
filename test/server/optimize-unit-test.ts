// test/server/optimize-unit-test.ts — GLB/VRM optimization and KTX2 purge unit contracts consolidated from
// vrm-ktx2-mark, blank-part-uvs, and ktx2-tf-purge (ktx2-resize stays standalone because it self-re-execs).
//   BUN_RUNTIME_TRANSPILER_CACHE_PATH=0 bun test/server/optimize-unit-test.ts
import { Document, NodeIO } from "@gltf-transform/core";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { PNG } from "pngjs";
import { transcodeVrmKtx2, KTX2_TF_MARK, getSharp, optimizeGlb } from "../../server/optimize.ts";
import { parseGlb } from "../../server/glb-parse.ts";
import { KTX2_TEXEL_CAP } from "../../server/store-variants.ts";
import { convertedLinear, overCap, staleOversize } from "../../tools/assets/ktx2-tf-purge.ts";
import { fakeKtx2Encoder } from "../fixtures/fake-ktx2.ts";
import { suite } from "../gate/suite.ts";

const S = suite("optimize-unit");
const check = (name: string, ok: unknown, detail?: unknown) => S.check(name, ok, detail);

// ---- 1. vrm-ktx2-mark (transcodeVrmKtx2 stamps KTX2_TF_MARK) ----
{
  const { path: enc, dir } = fakeKtx2Encoder("toktx");
  try {
    const { sharp } = await getSharp();
    const png = new Uint8Array(await sharp({ create: { width: 64, height: 64, channels: 4, background: { r: 200, g: 90, b: 40, alpha: 1 } } }).png().toBuffer());
    const doc = new Document(); const buf = doc.createBuffer();
    const mat = doc.createMaterial("m").setBaseColorTexture(doc.createTexture("base").setImage(png).setMimeType("image/png"));
    const prim = doc.createPrimitive().setMaterial(mat)
      .setAttribute("POSITION", doc.createAccessor().setType("VEC3").setBuffer(buf).setArray(new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0])))
      .setAttribute("TEXCOORD_0", doc.createAccessor().setType("VEC2").setBuffer(buf).setArray(new Float32Array([0, 0, 1, 0, 0, 1])));
    doc.createScene("s").addChild(doc.createNode("n").setMesh(doc.createMesh("g").addPrimitive(prim)));
    const r = await transcodeVrmKtx2(await new NodeIO().writeBinary(doc), enc);
    const ims = (parseGlb(r.out).json.images ?? []);
    check(`the avatar arm converted the image (${r.converted})`, r.converted === 1 && ims[0]?.mimeType === "image/ktx2", ims);
    const ktx2 = ims.filter((i: any) => i.mimeType === "image/ktx2");
    check("…and stamped the transfer mark on it", ktx2.length > 0 && ktx2.every((i: any) => i.extras?.[KTX2_TF_MARK] === "assigned"), ims.map((i: any) => i.extras));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// ---- 2. blank-part-uvs (optimizeGlb preserves TEXCOORD_0 on untextured blank parts) ----
{
  function pngBytes(size = 64): Uint8Array {
    const png = new PNG({ width: size, height: size });
    for (let i = 0; i < size * size * 4; i += 4) { png.data[i] = i & 0xff; png.data[i + 1] = 90; png.data[i + 2] = 200; png.data[i + 3] = 255; }
    return new Uint8Array(PNG.sync.write(png));
  }
  const doc = new Document();
  const buf = doc.createBuffer();
  const quadPos = () => doc.createAccessor().setType("VEC3").setBuffer(buf).setArray(new Float32Array([0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0]));
  const quadUv = () => doc.createAccessor().setType("VEC2").setBuffer(buf).setArray(new Float32Array([0, 0, 1, 0, 1, 1, 0, 1]));
  const quadIdx = () => doc.createAccessor().setType("SCALAR").setBuffer(buf).setArray(new Uint16Array([0, 1, 2, 0, 2, 3]));
  const framed = doc.createMaterial("frameMat").setBaseColorTexture(doc.createTexture("base").setImage(pngBytes()).setMimeType("image/png"));
  const blank = doc.createMaterial("picture").setBaseColorFactor([0.9, 0.9, 0.9, 1]);
  doc.createMaterial("orphan");
  const frame = doc.createMesh("frame").addPrimitive(doc.createPrimitive().setMaterial(framed).setAttribute("POSITION", quadPos()).setAttribute("TEXCOORD_0", quadUv()).setIndices(quadIdx()));
  const picture = doc.createMesh("picture").addPrimitive(doc.createPrimitive().setMaterial(blank).setAttribute("POSITION", quadPos()).setAttribute("TEXCOORD_0", quadUv()).setIndices(quadIdx()));
  doc.createScene("s").addChild(doc.createNode("frame").setMesh(frame)).addChild(doc.createNode("picture").setMesh(picture));
  const bytes = await new NodeIO().writeBinary(doc);

  const out = await optimizeGlb(bytes);
  const draco3d = (await import("draco3dgltf")).default;
  const io = new NodeIO().registerExtensions((await import("@gltf-transform/extensions")).ALL_EXTENSIONS)
    .registerDependencies({ "draco3d.decoder": await draco3d.createDecoderModule() });
  const back = await io.readBinary(out);
  const prims = Object.fromEntries(back.getRoot().listMeshes().map((m) => [m.getName(), m.listPrimitives()[0]]));
  const attrs = (n: string) => prims[n]?.listSemantics().sort().join(",") ?? "(no mesh)";
  check("the blank `picture` part keeps TEXCOORD_0 through the store pass", /TEXCOORD_0/.test(attrs("picture")), attrs("picture"));
  check("…and POSITION", /POSITION/.test(attrs("picture")), attrs("picture"));
  check("the textured `frame` part keeps its UVs as before", /TEXCOORD_0/.test(attrs("frame")), attrs("frame"));
  check("the blank material survives (the comp will clone it)", back.getRoot().listMaterials().some((m) => m.getName() === "picture"));
  check("prune still prunes: the unreferenced material is gone", !back.getRoot().listMaterials().some((m) => m.getName() === "orphan"), back.getRoot().listMaterials().map((m) => m.getName()).join(","));
  check("both named nodes survive", ["frame", "picture"].every((n) => back.getRoot().listNodes().some((x) => x.getName() === n)));
}

// ---- 3. ktx2-tf-purge (detectors & --apply marker cleanup) ----
{
  function ktx2({ w, h, tf, writer }: { w: number; h: number; tf: number; writer: string }): Uint8Array {
    const kv = new TextEncoder().encode(`KTXwriter\0${writer}\0`);
    const dfd = 104, kvd = dfd + 48, b = new Uint8Array(kvd + kv.length + 8), dv = new DataView(b.buffer);
    b.set([0xab, 0x4b, 0x54, 0x58, 0x20, 0x32, 0x30, 0xbb, 0x0d, 0x0a, 0x1a, 0x0a]);
    dv.setUint32(20, w, true); dv.setUint32(24, h, true);
    dv.setUint32(48, dfd, true); dv.setUint32(56, kvd, true); dv.setUint32(60, kv.length, true);
    b[dfd + 4 + 10] = tf;
    b.set(kv, kvd); return b;
  }
  const lin = ktx2({ w: 1024, h: 1024, tf: 1, writer: "ktx create v4.4" }), srgb = ktx2({ w: 1024, h: 1024, tf: 2, writer: "ktx create v4.4" });
  const big = ktx2({ w: 2048, h: 2048, tf: 2, writer: "ktx create v4.4" }), atCap = ktx2({ w: KTX2_TEXEL_CAP, h: 512, tf: 2, writer: "toktx" });
  check("a ktx-create LINEAR image is a converted data map", convertedLinear(lin));
  check("…an sRGB one is not (colour was never affected)", !convertedLinear(srgb));
  check("a 2048² image is over the cap; one AT the cap is not", overCap(big) && !overCap(atCap), [overCap(big), overCap(atCap)]);
  check("…and a 1024² linear map is not over the cap (the detectors are independent)", !overCap(lin));
  check("a non-KTX2 buffer is neither", !convertedLinear(new Uint8Array(100)) && !overCap(new Uint8Array(100)));
  check("an UNMARKED over-cap image in a GLB variant is purged for size", staleOversize("store/x.glb.ktx2.glb", [{ marked: false, bytes: big }]));
  check("…a MARKED over-cap image is not (today's encoder kept it; purging would loop)", !staleOversize("store/x.glb.ktx2.glb", [{ marked: true, bytes: big }]));
  check("…and an avatar variant never is (the VRM arm does not resize)", !staleOversize("a/b.vrm.ktx2.vrm", [{ marked: false, bytes: big }]));

  const root = mkdtempSync(`${tmpdir()}/purge-`);
  try {
    writeFileSync(`${root}/a.ktx2`, lin); writeFileSync(`${root}/a.ktx2.failed`, "kind=failure\n"); writeFileSync(`${root}/a.ktx2.deferred`, "budget");
    writeFileSync(`${root}/b.ktx2`, srgb); writeFileSync(`${root}/b.ktx2.failed`, "kind=failure\n");
    const r = Bun.spawnSync(["bun", fileURLToPath(new URL("../../tools/assets/ktx2-tf-purge.ts", import.meta.url)), root, "--apply"]);
    const gone = (f: string) => !existsSync(`${root}/${f}`);
    check("--apply removes a purged variant AND its .failed/.deferred (so the sweep rebuilds it)", gone("a.ktx2") && gone("a.ktx2.failed") && gone("a.ktx2.deferred"),
      { out: new TextDecoder().decode(r.stdout).slice(-300), left: ["a.ktx2", "a.ktx2.failed", "a.ktx2.deferred"].filter((f) => !gone(f)) });
    check("…and leaves a variant it didn't purge, and that variant's marker, alone", !gone("b.ktx2") && !gone("b.ktx2.failed"));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

S.done();
