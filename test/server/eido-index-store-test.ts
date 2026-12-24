// test/server/eido-index-store-test.ts — server/eido-index.ts originalOf rungs & traversal checks.
//   BUN_RUNTIME_TRANSPILER_CACHE_PATH=0 bun test/server/eido-index-store-test.ts
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { suite } from "../gate/suite.ts";

const S = suite("eidoindex-store");
const check = (name: string, ok: unknown, detail?: unknown) => S.check(name, ok, detail);

const root = mkdtempSync(join(tmpdir(), "eidoindex-store-"));
try {
  const optDir = join(root, "opt"), libDir = join(root, "lib"), patchDir = join(root, "patched");
  for (const d of [join(libDir, "store"), join(optDir, "store"), join(patchDir, "store"), join(libDir, "models")]) {
    mkdirSync(d, { recursive: true });
  }
  Object.assign(process.env, { OPT_DIR: optDir, EIDOVERSE_DIR: libDir, PATCH_DIR: patchDir });
  const { originalOf, contentAddressOf, storeNameMatches } = await import("../../server/eido-index.ts");
  const { PATCH_DIR } = await import("../../server/config.ts");

  const blob = (bytes: string) => { const hex = createHash("sha256").update(bytes).digest("hex"); return { bytes, hex, rel: `store/${hex.slice(0, 16)}.glb` }; };
  const inLib = blob("glTF library-store bytes"), inOpt = blob("glTF overlay-store bytes"), both = blob("glTF in both");
  writeFileSync(join(libDir, inLib.rel), inLib.bytes);
  writeFileSync(join(optDir, inOpt.rel), inOpt.bytes);
  writeFileSync(join(optDir, both.rel), both.bytes); writeFileSync(join(libDir, both.rel), "glTF a different copy");
  const onlyPatched = blob("glTF patched only"); writeFileSync(join(patchDir, onlyPatched.rel), onlyPatched.bytes);
  writeFileSync(join(libDir, "models", "robot..v2.glb"), "glTF a name with two dots");

  check("the test's patch rung is the one the server uses", PATCH_DIR === patchDir, `PATCH_DIR=${PATCH_DIR}`);
  check("a store/ blob only the asset library carries is found", originalOf(inLib.rel) === join(libDir, inLib.rel), String(originalOf(inLib.rel)));
  check("…and content-addresses to its own bytes", contentAddressOf(inLib.rel) === inLib.hex);
  check("…and its name matches its bytes", storeNameMatches(inLib.rel));
  check("an overlay store/ blob is still found", originalOf(inOpt.rel) === join(optDir, inOpt.rel));
  check("the overlay outranks the library, as on /library", originalOf(both.rel) === join(optDir, both.rel), String(originalOf(both.rel)));
  check("a patched copy is never taken for an original", originalOf(onlyPatched.rel) === null, String(originalOf(onlyPatched.rel)));
  check("a missing blob is still null", originalOf("store/0000000000000000.glb") === null);
  check("\"..\" inside a name is a name (robot..v2.glb), as /library reads it (libfile.ts)", originalOf("models/robot..v2.glb") === join(libDir, "models/robot..v2.glb"), String(originalOf("models/robot..v2.glb")));
  check("…while a \"..\" segment is still refused", originalOf("models/../../x.glb") === null && originalOf("store/../store/" + inLib.rel.slice(6)) === null);
} finally {
  rmSync(root, { recursive: true, force: true });
}

S.done();
