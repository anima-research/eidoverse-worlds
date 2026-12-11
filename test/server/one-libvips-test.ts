// One libvips per optimize process (#122).
//
//   bun test/server/one-libvips-test.ts
//
// @gltf-transform/functions reaches sharp through ndarray-pixels (`^0.35.0`). When the root manifest's range doesn't
// intersect it, two copies land on disk and a bare `import("sharp")` inside optimize.ts loads a SECOND native libvips
// beside gltf-transform's. They disagree about libvips' enums, and the encode either throws (win32: "colourspace:
// parameter space not set") or, with no throw, returns uninitialized memory that gltf-transform stamps `image/webp`:
// the store serves an image that is not an image.
//
// Case 1 is the encode end to end. An install with one copy passes it whatever optimize.ts does, so case 2 asserts the
// STRUCTURE: the resolver reaches the copy gltf-transform itself resolves, nested or not. Case 3 censuses the native
// binaries this process actually mapped after a real optimizeGlb run: "avoids the bare specifier" and "loads one
// libvips" are different claims, and only the second is the fix. Case 4: a nested copy that fails to import never
// falls back to the bare specifier.

import { readFileSync, readdirSync } from "node:fs";
import { join, dirname, relative, sep } from "node:path";
import { Document, NodeIO } from "@gltf-transform/core";
import { optimizeGlb } from "../../server/optimize.ts";
import { suite } from "../gate/suite.ts";

// getSharp doesn't exist on a tree from before this fix — pull it dynamically
// so this file still RUNS there and demonstrates the failure, rather than
// dying at import and proving nothing (the fail-on-main convention, cf.
// test/mcpl/effective-mcpl-test.ts).
const OPT = await import("../../server/optimize.ts") as {
  getSharp?: () => Promise<{ sharp: any; from: string }>;
};
const getSharp = OPT.getSharp
  ?? (async () => ({ sharp: (await import("sharp")).default, from: "sharp (bare specifier)" }));

const { check, done } = suite("one-libvips");

const MAGIC: [number[], string][] = [
  [[0x89, 0x50, 0x4e, 0x47], "image/png"],
  [[0xff, 0xd8, 0xff], "image/jpeg"],
];
/** Declared mimeType vs actual container magic — compared against what the
 *  image CLAIMS to be, never against one hardcoded format (an untouched PNG
 *  is not a corrupt webp). */
function sniff(b: Uint8Array): string {
  if (b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46
      && b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50) return "image/webp";
  for (const [m, name] of MAGIC) if (m.every((v, i) => b[i] === v)) return name;
  return `UNKNOWN(${[...b.slice(0, 8)].map((x) => x.toString(16).padStart(2, "0")).join(" ")})`;
}

function imagesOf(glb: Uint8Array): { mime: string; bytes: Uint8Array }[] {
  const dv = new DataView(glb.buffer, glb.byteOffset, glb.byteLength);
  let off = 12, json: any = null, bin: Uint8Array | null = null;
  while (off < glb.length) {
    const len = dv.getUint32(off, true), ty = dv.getUint32(off + 4, true);
    const chunk = glb.subarray(off + 8, off + 8 + len);
    if (ty === 0x4e4f534a) json = JSON.parse(new TextDecoder().decode(chunk));
    else if (ty === 0x004e4942) bin = chunk;
    off += 8 + len;
  }
  return (json.images ?? []).map((im: any) => {
    const v = json.bufferViews[im.bufferView];
    const start = v.byteOffset ?? 0;
    return { mime: im.mimeType, bytes: bin!.subarray(start, start + v.byteLength) };
  });
}

console.log("\none libvips per optimize process (#122):\n");

// ---------------------------------------------- 1. the encode, end to end
// A JPEG source on purpose: JPEG and webp both route through the CONVERTING
// path, which is where the two libvips meet.
// The scaffolding resolves its OWN sharp — gltf-transform's copy, directly.
// It must not go through the module under test: on a tree from before this
// fix that returns the root copy, the fixture encode is then the first place
// the two libvips meet, and the file dies at setup instead of reporting which
// checks failed.
const fixtureSharp = await (async () => {
  try {
    const fd = dirname(Bun.resolveSync("@gltf-transform/functions", join(import.meta.dir, "../../server")));
    return (await import(Bun.resolveSync("sharp", dirname(Bun.resolveSync("ndarray-pixels", fd))))).default;
  } catch { return (await import("sharp")).default; }
})();
const { from } = await getSharp();
const sharp = fixtureSharp;
{
  // A 256² gradient, encoded as JPEG — real image data, deterministic. It has
  // to VARY: prune() folds a solid-colour texture into baseColorFactor and
  // drops it, which would leave the pass under test nothing to encode.
  const W = 256, px = Buffer.alloc(W * W * 3);
  for (let y = 0; y < W; y++)
    for (let x = 0; x < W; x++) {
      const i = (y * W + x) * 3;
      px[i] = x; px[i + 1] = y; px[i + 2] = (x ^ y) & 0xff;
    }
  const jpeg = await sharp(px, { raw: { width: W, height: W, channels: 3 } }).jpeg().toBuffer();

  const doc = new Document();
  const buf = doc.createBuffer();          // GLB resources need one, images included
  const tex = doc.createTexture("probe").setImage(new Uint8Array(jpeg)).setMimeType("image/jpeg");
  const mat = doc.createMaterial("probeMat").setBaseColorTexture(tex);
  const prim = doc.createPrimitive().setMaterial(mat)
    .setAttribute("POSITION",
      doc.createAccessor().setType("VEC3").setBuffer(buf)
        .setArray(new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0])))
    // TEXCOORD_0 is load-bearing: without UVs prune() reads the baseColor
    // texture as unreferenced and drops it, and the pass under test has
    // nothing left to encode.
    .setAttribute("TEXCOORD_0",
      doc.createAccessor().setType("VEC2").setBuffer(buf)
        .setArray(new Float32Array([0, 0, 1, 0, 0, 1])));
  const mesh = doc.createMesh("probeMesh").addPrimitive(prim);
  const node = doc.createNode("probeNode").setMesh(mesh);
  doc.createScene("probeScene").addChild(node);

  const io = new NodeIO();
  const src = await io.writeBinary(doc);

  let out: Uint8Array | null = null;
  let threw = "";
  try { out = await optimizeGlb(src); } catch (e) { threw = (e as Error).message; }
  check("optimizeGlb completes — two libvips make this throw on win32",
    out !== null, threw);

  if (out) {
    const imgs = imagesOf(out);
    check("the pass produced an image at all", imgs.length > 0, `${imgs.length} images`);
    for (const [i, im] of imgs.entries()) {
      const actual = sniff(im.bytes);
      check(`image ${i}: declared ${im.mime}, and actually is`, actual === im.mime,
        `actual ${actual}, ${im.bytes.length} bytes`);
      // decode the PIXELS (a header can be right over garbage) and compare them with the source, at the SOURCE's size: the
      // pass caps textures at 1024² (optimize.ts), so a 256² source keeps every pixel, and a smaller output has lost them (G6-088)
      let decoded = "", near = false;
      try {
        const { data, info } = await sharp(Buffer.from(im.bytes)).removeAlpha().raw().toBuffer({ resolveWithObject: true });
        const want = await sharp(jpeg).removeAlpha().raw().toBuffer();
        let sum = 0; for (let k = 0; k < data.length; k++) sum += Math.abs(data[k] - want[k]);
        const mad = info.width === W && info.height === W && data.length === want.length ? sum / data.length : Infinity;
        decoded = `${info.width}x${info.height} (source ${W}x${W}), mean |Δ| ${mad.toFixed(2)} vs the source`; near = mad <= 8;
      } catch (e) { decoded = `FAILED: ${(e as Error).message}`; }
      check(`image ${i}: decodes for real, not just the right header — its pixels are the source's`, near, decoded);
    }
  }
}

// ------------------------------------------- 2. the structure, not the luck
// Case 1 passes on a machine that happens to have one copy, for reasons that
// have nothing to do with the fix. This is what actually pins it: whatever
// the install's layout, optimize.ts takes the copy gltf-transform's own
// ndarray-pixels resolves, which is the root's only when there is one copy.
const fnDir = dirname(Bun.resolveSync("@gltf-transform/functions", join(import.meta.dir, "../../server")));
const npDir = dirname(Bun.resolveSync("ndarray-pixels", fnDir));
const resolveSharp = (dir: string): string => {
  try { return Bun.resolveSync("sharp", dir); } catch (e) { return `unresolved (${(e as Error).message})`; }
};
const gltfSharp = resolveSharp(npDir);
const bareSharp = resolveSharp(join(import.meta.dir, "../../server"));

check("the resolver reaches gltf-transform's OWN sharp",
  from === gltfSharp, `from=${from}, gltf-transform's=${gltfSharp}`);
console.log(gltfSharp === bareSharp
  ? "  \x1b[36m—\x1b[0m one sharp install: gltf-transform's copy is the root's"
  : `  \x1b[36m—\x1b[0m two sharp installs: a bare import would load ${bareSharp}`);

// ------------------------------------------- 3. the process, not the resolver
// What the process actually LOADED: count the libvips.
//
// Under Node, process.report.getReport().sharedObjects lists the native
// binaries mapped into this process by absolute path. Under Bun it lists
// none, so on Linux this reads /proc/self/maps, which lists every file mapped
// into the process under either runtime. Two distinct install roots holding a
// sharp binding means two libvips, whatever the resolver intended. Measured
// AFTER case 1's real optimizeGlb run, so it covers the actual optimize path
// and not a synthetic import.
function mappedFiles(): string[] | null {
  const listed = (process as any).report?.getReport?.()?.sharedObjects;
  if (Array.isArray(listed) && listed.length > 0) return listed;
  try {
    return readFileSync("/proc/self/maps", "utf8").split("\n")
      .map((line) => line.trim().split(/\s+/).slice(5).join(" ").replace(/ \(deleted\)$/, ""))
      .filter((path) => path.startsWith("/"));
  } catch { return null; }
}
const mapped = mappedFiles();
if (!mapped) {
  console.log("  \x1b[36m—\x1b[0m this runtime lists no mapped native binaries; skipping the load census");
} else {
  const installs = [...new Set(mapped
    .filter((s) => /sharp/i.test(s) && s.endsWith(".node"))
    .map((s) => dirname(s)))];
  check("exactly one sharp install is loaded in this process",
    installs.length === 1,
    installs.length === 0
      ? "none loaded — the texture pass never ran, so this proves nothing"
      : `${installs.length} loaded:${installs.map((i) => `
     ${i}`).join("")}`);
}


// ----------------------------------------- 4. the fail-closed seam (#136 review)
// Resolution and import are different facts. A nested copy that RESOLVES but
// fails to IMPORT (ABI mismatch, missing dylib, damaged install) must not send
// the process to the bare specifier — that loads the root copy beside the one
// gltf-transform already has and rebuilds the two-libvips condition, in the
// one situation where things are already going wrong.
//
// Driven through pickSharp's injected effects, so this is deterministic on
// every box rather than dependent on an install actually being broken. The
// load hook RECORDS every specifier it is handed: the assertion is not merely
// that the call rejected, but that "sharp" was never reached for.
if (typeof (OPT as any).pickSharp !== "function") {
  check("pickSharp is exported (resolution split from import)", false, "absent — pre-#136 optimize.ts");
} else {
  const pickSharp = (OPT as any).pickSharp as (
    r: () => string | null, l: (s: string) => Promise<any>,
  ) => Promise<{ sharp: any; from: string }>;
  const NESTED = "/probe/ndarray-pixels/node_modules/sharp/index.js";

  const attempted: string[] = [];
  let rejection = "";
  try {
    await pickSharp(() => NESTED, async (spec) => {
      attempted.push(spec);
      throw new Error(`native import failed: ${spec}`);
    });
  } catch (e) { rejection = (e as Error).message; }

  check("a nested copy that fails to import REJECTS instead of falling back",
    /native import failed/.test(rejection),
    rejection || "returned a module instead of rejecting");
  check("...and the bare specifier is never even attempted",
    !attempted.includes("sharp"),
    `load() was handed: ${attempted.join(", ") || "(nothing)"}`);
  check("...having attempted exactly the nested path, once",
    attempted.length === 1 && attempted[0] === NESTED,
    `load() was handed: ${attempted.join(", ") || "(nothing)"}`);

  // The other side of the same rule: when nothing resolves from ndarray-pixels,
  // the bare specifier must still be used, or that machine loses its texture
  // pass for no reason.
  const bare: string[] = [];
  const picked = await pickSharp(() => null, async (spec) => { bare.push(spec); return { default: {} }; });
  check("nothing resolved from ndarray-pixels DOES fall back to the bare specifier",
    bare.length === 1 && bare[0] === "sharp" && picked.from === "sharp (bare specifier)",
    `load() was handed: ${bare.join(", ")}, from=${picked.from}`);
}


// Case 5, the same rule for every other process that runs optimize.ts: a test or tool that imports it and then imports
// sharp by its bare specifier loads the second libvips itself (a static scan; this file's own fallback above is for a tree
// from before getSharp, and is exempt).
{
  const ROOT = join(import.meta.dir, "../..");
  const files: string[] = [];
  const walk = (d: string) => { for (const e of readdirSync(d, { withFileTypes: true })) {
    if (e.name === "node_modules" || e.name.startsWith(".")) continue;
    const f = join(d, e.name);
    if (e.isDirectory()) walk(f); else if (/\.(ts|mjs|js)$/.test(e.name)) files.push(f);
  } };
  for (const d of ["server", "test", "tools", "mcpl"]) walk(join(ROOT, d));
  const bad = files.filter((f) => f !== import.meta.path).filter((f) => {
    const t = readFileSync(f, "utf8");
    return /["'][./]*(server\/)?optimize\.ts["']/.test(t) && /(from\s*|import\(\s*)["']sharp["']/.test(t);
  }).map((f) => relative(ROOT, f).split(sep).join("/"));
  check("no file that imports optimize.ts imports sharp by its bare specifier (getSharp() instead)", bad.length === 0, bad.join(", "));
}

done();
