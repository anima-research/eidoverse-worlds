import { fileURLToPath } from "node:url";
import fs from "node:fs";
import path from "node:path";
import { sha256 } from "../../shared/protocol/hash.js";

const ROOT = path.resolve(fileURLToPath(new URL("../../", import.meta.url)));
/** The importer's fold.js and its import closure, repo-relative, sorted. */
export function v1FoldFiles(entry = "tools/import-v1/fold.js"): string[] {
  const seen = new Set<string>(); const stack = [entry];
  while (stack.length) {
    const f = stack.pop()!; if (seen.has(f)) continue; seen.add(f);
    const src = fs.readFileSync(path.join(ROOT, f), "utf8");
    for (const m of src.matchAll(/^\s*(?:import|export)\s[^'"]*?from\s+['"](\.[^'"]+)['"]/gm))
      stack.push(path.posix.normalize(path.posix.join(path.posix.dirname(f), m[1])));
  }
  return [...seen].sort();
}
let cached: string | null = null;
export function v1FoldBuild(): string {
  return (cached ??= sha256(v1FoldFiles().map((f) => fs.readFileSync(path.join(ROOT, f), "utf8")).join("\0")).slice(0, 16));
}
