// A store/ blob's original bytes are found wherever /library serves them from, minus the patch rung (a patch is not the
// original): the upload overlay first, then the asset library, which carries a store/ of its own. Before, originalOf()
// (server/eidoindex.ts) looked only in the overlay, so a translated world kept library store/ models as plain paths
// ("no bytes on this host") although the server served them.
//   BUN_RUNTIME_TRANSPILER_CACHE_PATH=0 bun test/server/eidoindex-store-test.ts
// Mutations (each must go red): the rungs swapped; the patch rung added; ".." refused anywhere in the name.
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { mkCheck } from "../harness/harness.ts";

const { check, tally } = mkCheck();
const root = mkdtempSync(join(tmpdir(), "eidoindex-store-"));
const lib = join(root, "library"), opt = join(root, "opt"), patch = join(root, "patched");
for (const d of [lib, opt, patch]) mkdirSync(join(d, "store"), { recursive: true });
process.env.EIDOVERSE_DIR = lib; process.env.OPT_DIR = opt; process.env.PATCH_DIR = patch;

const blob = (bytes: string) => { const hex = createHash("sha256").update(bytes).digest("hex"); return { bytes, hex, rel: `store/${hex.slice(0, 16)}.glb` }; };
const inLib = blob("glTF library-store bytes"), inOpt = blob("glTF overlay-store bytes"), both = blob("glTF in both");
writeFileSync(join(lib, inLib.rel), inLib.bytes);
writeFileSync(join(opt, inOpt.rel), inOpt.bytes);
writeFileSync(join(opt, both.rel), both.bytes); writeFileSync(join(lib, both.rel), "glTF a different copy");
const onlyPatched = blob("glTF patched only"); writeFileSync(join(patch, onlyPatched.rel), onlyPatched.bytes);
mkdirSync(join(lib, "models"), { recursive: true }); writeFileSync(join(lib, "models", "robot..v2.glb"), "glTF a name with two dots");

try {
  const { originalOf, contentAddressOf, storeNameMatches } = await import("../../server/eidoindex.ts");
  const { PATCH_DIR } = await import("../../server/config.ts");
  check("the test's patch rung is the one the server uses", PATCH_DIR === patch, `PATCH_DIR=${PATCH_DIR}`);
  check("a store/ blob only the asset library carries is found", originalOf(inLib.rel) === join(lib, inLib.rel), String(originalOf(inLib.rel)));
  check("…and content-addresses to its own bytes", contentAddressOf(inLib.rel) === inLib.hex);
  check("…and its name matches its bytes", storeNameMatches(inLib.rel));
  check("an overlay store/ blob is still found", originalOf(inOpt.rel) === join(opt, inOpt.rel));
  check("the overlay outranks the library, as on /library", originalOf(both.rel) === join(opt, both.rel), String(originalOf(both.rel)));
  check("a patched copy is never taken for an original", originalOf(onlyPatched.rel) === null, String(originalOf(onlyPatched.rel)));
  check("a missing blob is still null", originalOf("store/0000000000000000.glb") === null);
  check("\"..\" inside a name is a name (robot..v2.glb), as /library reads it (libfile.ts)", originalOf("models/robot..v2.glb") === join(lib, "models/robot..v2.glb"), String(originalOf("models/robot..v2.glb")));
  check("…while a \"..\" segment is still refused", originalOf("models/../../x.glb") === null && originalOf("store/../store/" + inLib.rel.slice(6)) === null);
} finally { rmSync(root, { recursive: true, force: true }); }
console.log(`${tally.passed} passed, ${tally.failed} failed`);
process.exit(tally.failed ? 1 : 0);
