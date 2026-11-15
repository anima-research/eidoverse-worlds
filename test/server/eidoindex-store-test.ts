// eidoindex-store-test: a store/ blob's original bytes are found wherever /library serves them from, minus the patch rung
// (a patch is not the original): the upload overlay first, then the asset library, which carries a store/ of its own.
// Before, originalOf() looked only in the overlay, so a translated world kept library store/ models as plain paths
// ("no bytes on this host") although the server served them.
//   BUN_RUNTIME_TRANSPILER_CACHE_PATH=0 bun test/server/eidoindex-store-test.ts
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { suite } from "../gate/suite.ts";
import { scratch } from "../gate/common.ts";
const { check, done } = suite("eidoindex-store");

const root = scratch("eidoindex-store");
const lib = join(root, "library"), opt = join(root, "opt"), patch = join(root, "patched");
for (const d of [lib, opt, patch]) mkdirSync(join(d, "store"), { recursive: true });
process.env.EIDOVERSE_DIR = lib; process.env.OPT_DIR = opt; process.env.PATCH_DIR = patch;

const blob = (bytes: string) => { const hex = createHash("sha256").update(bytes).digest("hex"); return { bytes, hex, rel: `store/${hex.slice(0, 16)}.glb` }; };
const inLib = blob("glTF library-store bytes"), both = blob("glTF in both"), onlyPatched = blob("glTF patched only");
writeFileSync(join(lib, inLib.rel), inLib.bytes);
writeFileSync(join(opt, both.rel), both.bytes); writeFileSync(join(lib, both.rel), "glTF a different copy");
writeFileSync(join(patch, onlyPatched.rel), onlyPatched.bytes);

const { originalOf, contentAddressOf } = await import("../../server/eidoindex.ts");
const { PATCH_DIR } = await import("../../server/config.ts");
check("(control) the test's patch rung is the one the server uses", PATCH_DIR === patch, `PATCH_DIR=${PATCH_DIR}`);
check("a store/ blob only the asset library carries is found, and content-addresses to its own bytes",
  originalOf(inLib.rel) === join(lib, inLib.rel) && contentAddressOf(inLib.rel) === inLib.hex, String(originalOf(inLib.rel)));
check("the overlay outranks the library, as on /library", originalOf(both.rel) === join(opt, both.rel), String(originalOf(both.rel)));
check("a patched copy is never taken for an original", originalOf(onlyPatched.rel) === null, String(originalOf(onlyPatched.rel)));
done();
