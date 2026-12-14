// test/mcpl/body-state-unit-test.ts — headless-core export parity & MCPL entry-point bundle hygiene (folded from
// headless-core and body-state-bundle; body-state-rigs stays separate because it requires EIDOVERSE_DIR / READS_LIBRARY).
//   BUN_RUNTIME_TRANSPILER_CACHE_PATH=0 bun test/mcpl/body-state-unit-test.ts
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as headless from "../../mcpl/headless-core.mjs";
import { suite } from "../gate/suite.ts";

const S = suite("body-state-unit");
const ok = (c: unknown, what: string, got?: unknown) => S.ok(c, what, got);

// ---- 1. headless-core (export parity with client/lib/core.js) ----
{
  const core = readFileSync(new URL("../../client/lib/core.js", import.meta.url), "utf8");
  const fnName = /^export (?:async )?function (\w+)|^export const (\w+) = (?:async )?(?:\([^)]*\)|\w+) =>/gm;
  const coreFns = new Set([...core.matchAll(fnName)].map((m) => m[1] ?? m[2]));
  const coreNames = new Set([...core.matchAll(/^export (?:const|let|function|async function) (\w+)/gm)].map((m) => m[1]));
  for (const m of core.matchAll(/^export \{([^}]*)\}/gm)) for (const n of m[1].split(",")) { const name = n.trim().split(/\s+as\s+/).pop()!.trim(); if (name) coreNames.add(name); }
  ok(coreFns.has("backendName") && coreFns.has("installRenderListTolerance") && !coreFns.has("scene") && coreNames.has("scene"),
    "setup: the source scan reads core.js's functions and its values apart", [...coreFns].slice(0, 6));
  const shared = Object.keys(headless).filter((k) => coreNames.has(k));
  ok(shared.length >= 8 && shared.includes("THREE") && shared.includes("TSL"), "setup: the two share their names (THREE and TSL among them)", shared);
  for (const k of shared) ok((typeof (headless as any)[k] === "function") === coreFns.has(k),
    `${k}: ${coreFns.has(k) ? "a function" : "a value"} in both`, typeof (headless as any)[k]);
}

// ---- 2. body-state-bundle (MCPL entry points bundle closure & strict ES module parse) ----
{
  const out = mkdtempSync(join(tmpdir(), "body-state-bundles-"));
  try {
    for (const entry of ["mcpl/server.ts", "mcpl/net-server.ts"]) {
      const result = await Bun.build({ entrypoints: [entry], target: "bun", outdir: out });
      ok(result.success, `${entry}: builds cleanly`, result.logs.map(String).join("\n"));
      if (!result.success) continue;
      const code = (await Promise.all(result.outputs.map((o) => o.text()))).join("\n");
      ok(code.includes("body_state") && code.includes("posture_not_evaluated"), `${entry}: perception code present in bundle`);
      const leaked = ["tools/assets/rig-load.mjs", "test/stubs/core-stub.mjs", "VRM_DIR", "libraryRigs", "function rigs(", "assets/opt/eidoverse/assets/vrms/"].filter((t) => code.includes(t));
      ok(leaked.length === 0, `${entry}: no test rig module, corpus scanner or fixture path`, leaked);
    }
  } finally {
    rmSync(out, { recursive: true, force: true });
  }

  const bad: string[] = [];
  for (const f of readdirSync("mcpl").filter((n) => /\.(ts|m?js)$/.test(n) && !/-test\./.test(n))) {
    try { new Bun.Transpiler({ loader: f.endsWith(".ts") ? "ts" : "js" }).transformSync(readFileSync(join("mcpl", f), "utf8")); }
    catch (e) { bad.push(`mcpl/${f}: ${String((e as any)?.message ?? e).split("\n")[0]}`); }
  }
  ok(bad.length === 0, "every mcpl module parses as a strict ES module", bad);
}

S.done();
