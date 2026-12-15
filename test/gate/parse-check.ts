// test/gate/parse-check.ts — every module under client/, shared/, mcpl/ and server/ parses.
// Bun's runtime forgives duplicate top-level bindings in some modules, so parsing goes through Bun.Transpiler directly.
//   C1  the parser refuses a duplicate top-level binding (so this check can't pass vacuously)
//   C2  the walk reaches the entry points, subdirectories and vendored htmlmesh
//   C3  every module parses: one FAIL row per file that doesn't, with :line when available
// usage: bun test/gate/parse-check.ts
import fs from "node:fs";
import path from "node:path";
import { suite } from "./suite.ts";

const ROOT = path.resolve(import.meta.dir, "../..");
const DIRS = ["client", "shared", "mcpl", "server"];
const SKIP_DIR = new Set(["node_modules", ".git"]);
const { check, done } = suite("parse");

const jsParser = new Bun.Transpiler({ loader: "js" });
const tsParser = new Bun.Transpiler({ loader: "ts" });
const parseError = (src: string, loader: "js" | "ts"): { line: number | null; message: string } | null => {
  try {
    (loader === "ts" ? tsParser : jsParser).scan(src);
    return null;
  } catch (e) {
    const err = e as { message?: string; position?: { line?: number } };
    return {
      line: typeof err?.position?.line === "number" ? err.position.line : null,
      message: String(err?.message ?? e).split("\n")[0],
    };
  }
};

function walk(dir: string, out: string[] = []): string[] {
  for (const d of fs.readdirSync(dir, { withFileTypes: true })) {
    if (d.isDirectory()) { if (!SKIP_DIR.has(d.name)) walk(path.join(dir, d.name), out); }
    else if (/\.(ts|m?js)$/.test(d.name)) out.push(path.join(dir, d.name));
  }
  return out;
}

const dupJs = parseError(`import { a } from "./x.js";\nimport { a } from "./y.js";\n`, "js");
const dupTs = parseError(`import { a } from "./x.ts";\nimport { a } from "./y.ts";\n`, "ts");
check("C1 the parser refuses a duplicate import binding (js and ts)",
  !!dupJs && /already been declared/.test(dupJs.message) && dupJs.line === 2
  && !!dupTs && /already been declared/.test(dupTs.message) && dupTs.line === 2,
  JSON.stringify({ dupJs, dupTs }));

const files = DIRS.flatMap((d) => walk(path.join(ROOT, d)));
const rel = files.map((f) => path.relative(ROOT, f).split(path.sep).join("/"));
check("C2 the walk reaches client/, shared/, mcpl/, server/ entry points and vendored htmlmesh",
  rel.includes("client/main.js")
  && rel.includes("client/lite.js")
  && rel.includes("client/vendor/three-addons/htmlmesh.js")
  && rel.some((f) => /^client\/lib\/[^/]+\//.test(f))
  && rel.some((f) => f.startsWith("shared/protocol/"))
  && rel.includes("mcpl/server.ts")
  && rel.includes("server/server.ts"),
  `${rel.length} files`);

let bad = 0;
for (let i = 0; i < files.length; i++) {
  const err = parseError(fs.readFileSync(files[i], "utf8"), files[i].endsWith(".ts") ? "ts" : "js");
  if (err) {
    bad++;
    const where = err.line != null ? `${rel[i]}:${err.line}` : rel[i];
    check(`C3 ${where} parses`, false, err.message);
  }
}
if (!bad) check(`C3 all ${files.length} modules under client/, shared/, mcpl/ and server/ parse`, true);
done(bad ? ` (${bad} of ${files.length} modules don't parse)` : "");
