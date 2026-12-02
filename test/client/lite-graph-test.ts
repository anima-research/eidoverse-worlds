// lite-graph-test — the lite client's static import graph never reaches the engine (house I10 / config I1, #260).
//
//   BUN_RUNTIME_TRANSPILER_CACHE_PATH=0 bun test/client/lite-graph-test.ts
//
// lite.js exists so a phone that can't draw the world never downloads the renderer. This checks that off the source, no browser: walk every static
// import/export-from and every import('…') from client/lite.js (a dynamic import is fetched the moment it runs) and check that none reaches core.js (which constructs the WebGPU renderer at
// import), world.js (which imports core.js), or a bare three/three-vrm specifier. net.js reached core.js through
// world.js for one Map (avatarMounts), which lives in the leaf mounts.js now.
// @ts-nocheck
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

let passed = 0, failed = 0;
const check = (name, ok, detail = "") => {
  if (ok) { passed++; console.log(`  \x1b[32m✓\x1b[0m ${name}`); }
  else { failed++; console.log(`  \x1b[31m✗\x1b[0m ${name}${detail ? `\n      ${detail}` : ""}`); }
};

const ROOT = path.resolve(fileURLToPath(new URL("../../", import.meta.url)));
const entry = path.join(ROOT, "client/lite.js");
const RE = /(?:^|\n)\s*(?:import|export)\s+(?:[^'"]*?\s+from\s+)?['"]([^'"]+)['"]/g;
const DYN = /\bimport\s*\(\s*(?:(['"])([^'"\n]*)\1\s*\)|([^)\n]*))/g;
// JavaScript source with its comments blanked: strings, template literals and regex literals are kept as they are
const stripComments = (s) => {
  let out = "", prev = "";
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === "/" && s[i + 1] === "/") { while (i < s.length && s[i] !== "\n") i++; out += "\n"; continue; }
    if (c === "/" && s[i + 1] === "*") { const e = s.indexOf("*/", i + 2); i = e < 0 ? s.length : e + 1; out += " "; continue; }
    const regex = c === "/" && (prev === "" || "(,=:[!&|?{};+-*%<>~^".includes(prev) || /\b(return|typeof|case|in|of|void)$/.test(out));
    if (c === "'" || c === '"' || c === "`" || regex) {
      let j = i + 1, cls = false;
      for (; j < s.length; j++) {
        if (s[j] === "\\") { j++; continue; }
        if (regex && s[j] === "[") cls = true; else if (regex && s[j] === "]") cls = false;
        else if (s[j] === c && !cls) break;
        else if (c !== "`" && s[j] === "\n") break;
      }
      out += s.slice(i, j + 1); i = j; prev = c; continue;
    }
    out += c;
    if (!/\s/.test(c)) prev = c;
  }
  return out;
};
const PACKAGE = /^(@[\w.-]+\/)?[\w.-]+(\/[\w.\/-]*)?$/;
const parent = new Map([[entry, null]]), bare = [], computed = [], unwalked = [];
const q = [entry];
while (q.length) {
  const f = q.shift();
  const src = stripComments(fs.readFileSync(f, "utf8"));
  const dyn = [];
  for (const m of src.matchAll(DYN)) if (m[1]) dyn.push(m[2]); else computed.push(`import(${m[3]}) in ${path.relative(ROOT, f)}`);
  for (const sp of [...[...src.matchAll(RE)].map((m) => m[1]), ...dyn]) {
    if (!sp.startsWith("./") && !sp.startsWith("../")) {
      (PACKAGE.test(sp) ? bare : unwalked).push(`${sp} (from ${path.relative(ROOT, f)})`);
      continue;
    }
    const r = path.resolve(path.dirname(f), sp);
    if (!parent.has(r)) { parent.set(r, f); q.push(r); }
  }
}
const chain = (f) => { const c = []; for (let x = f; x; x = parent.get(x)) c.unshift(path.relative(ROOT, x)); return c.join(" -> "); };
check("the walk found the graph (lite.js reaches net.js)", parent.has(path.join(ROOT, "client/lib/net.js")), `${parent.size} files`);
for (const bad of ["client/lib/core.js", "client/lib/world.js"]) {
  const f = path.join(ROOT, bad);
  check(`lite never imports ${bad}`, !parent.has(f), parent.has(f) ? chain(f) : "");
}
check("Every import() in the lite graph names a literal path that the walk can follow.", computed.length === 0, computed.join(", "));
check("Every import path in the lite graph starts with ./ or ../, or is a bare package name, because the walk cannot follow an absolute path or a URL.", unwalked.length === 0, unwalked.join(", "));
const engine = bare.filter((b) => /^three(\/|\s|$)|three-vrm|three-mesh-bvh/.test(b));   // bare holds "spec (from file)"
check("lite imports no three / three-vrm module", engine.length === 0, engine.join(", "));
// index.html's boot: a lite page returns before the modulepreload loop, so it never fetches the renderer's bytes
const html = fs.readFileSync(path.join(ROOT, "client/index.html"), "utf8");
const ret = html.indexOf("if (lite) return;"), pre = html.indexOf("l.rel = 'modulepreload'");
check("index.html returns for lite before it preloads a single engine module", ret > 0 && pre > ret, `return at ${ret}, preload at ${pre}`);

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
