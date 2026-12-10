// bun test/server/vrm-ktx2-mark-test.ts — the avatar arm (optimize.ts transcodeVrmKtx2, a JSON-surgery rewrite, not the
// gltf-transform path) also stamps KTX2_TF_MARK on every image it converts: the purge tells fixed images from old by it.
// The stand-in encoder (test/fixtures/fake-ktx2.ts) and a minimal textured GLB: the surgery needs images, not VRM metadata.
import { Document, NodeIO } from "@gltf-transform/core";
import { rmSync } from "node:fs";
import { transcodeVrmKtx2, KTX2_TF_MARK, getSharp } from "../../server/optimize.ts";
import { fakeKtx2Encoder } from "../fixtures/fake-ktx2.ts";
import { suite } from "../gate/suite.ts";
import { parseGlb } from "../../server/glbparse.ts";
const S = suite("vrm-ktx2-mark");
const check = (n: string, ok: boolean, got?: unknown) => S.check(n, ok, got);
const { path: enc, dir } = fakeKtx2Encoder("toktx");
const { sharp } = await getSharp();   // gltf-transform's own copy: one libvips per process (optimize.ts)
{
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
}
rmSync(dir, { recursive: true, force: true });
S.done();
