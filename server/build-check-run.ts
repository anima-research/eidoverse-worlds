import { plugin } from "bun";
import { fileURLToPath } from "node:url";
const STUB = fileURLToPath(new URL("./three.mjs", import.meta.url));
plugin({ name: "headless-core", setup(b) { b.onResolve({ filter: /^\.\/core\.js$/ }, () => ({ path: STUB })); } });
const { THREE } = await import(STUB);
const C = await import("../client/lib/colliders.js");
const { checkModel } = await import("./build-check.ts");
const file = process.argv[2], scale = Number(process.argv[3] ?? 1);
if (!file) { console.error("usage: bun server/build-check-run.ts <model.glb> [scale]"); process.exit(2); }
try {
  console.log(JSON.stringify(await checkModel(file, C, THREE, { scale: Number.isFinite(scale) && scale > 0 ? scale : 1 })));
} catch (err) {
  console.log(JSON.stringify({ error: String((err as Error)?.message ?? err) }));
  process.exit(1);
}
