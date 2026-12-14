// test/gate/mutants.ts — the `--mutants` arm the protocol suites share: remove one gate in a copy of the tree, run the suite
// there, and its named rows must go red (a no-op CONTROL row, cases [], must stay green). mutant-anchors-check reads the
// same tables statically: every find text must occur exactly once in its file.
import fs from "node:fs";
import path from "node:path";
import { ENGINE, copyTree, linkInto, readLF, scratch } from "./common.ts";

/** [name, file, find, replace, rows that must turn red]; find may be [find, replace, file?][] for a gate held in two places. */
export type Mutant = [string, string, string | [string, string, string?][], string, string[]];
type Run = { code: number | null; out: string };

/** A row's edits as [file from the tree root, find, replace]; `base` is where the table's file names live ("" = the root). */
export const editsOf = ([, file, find, repl]: Mutant, base = ""): [string, string, string][] =>
  (Array.isArray(find) ? find : [[find, repl] as [string, string]]).map(([a, b, g]) => [path.join(base, g ?? file), a, b]);

/** Verify every `find` occurs exactly once inside `dir` and apply all literal replacements.
 *  Returns null on success, or `{ file, count }` for the first anchor that did not occur once. */
export function applyEdits(dir: string, edits: [string, string, string][]): { file: string; count: number } | null {
  for (const [f, a] of edits) {
    const count = readLF(path.join(dir, f)).split(a).length - 1;
    if (count !== 1) return { file: f, count };
  }
  for (const [f, a, b] of edits) {
    const p = path.join(dir, f);
    fs.writeFileSync(p, readLF(p).replace(a, () => b));
  }
  return null;
}

/** Copy a scratch subset of ENGINE for a mutant run (directories, top-level files, optional client/lib or selective
 *  client files, mcpl without node_modules, tools/import-v1, node_modules symlink, or linking remaining root entries). */
export function mutantTree(tag: string, o: {
  dirs?: string[];
  files?: string[];
  clientLib?: boolean;
  copyClient?: string[];
  mcpl?: boolean;
  toolsImportV1?: boolean;
  linkNodeModules?: boolean;
  linkRest?: boolean;
  skipRest?: string[];
} = {}): string {
  const d = scratch(tag);
  for (const sub of o.dirs ?? []) {
    const src = path.join(ENGINE, sub);
    if (fs.existsSync(src)) copyTree(src, path.join(d, sub));
  }
  if (o.mcpl) {
    fs.cpSync(path.join(ENGINE, "mcpl"), path.join(d, "mcpl"), { recursive: true, filter: (s) => !s.includes(`${path.sep}node_modules`) });
    try { linkInto(path.join(ENGINE, "mcpl", "node_modules"), path.join(d, "mcpl", "node_modules")); } catch { /* none */ }
  }
  if (o.clientLib) {
    fs.mkdirSync(path.join(d, "client"), { recursive: true });
    for (const k of fs.readdirSync(path.join(ENGINE, "client"))) if (k !== "lib") linkInto(path.join(ENGINE, "client", k), path.join(d, "client", k));
    fs.cpSync(path.join(ENGINE, "client", "lib"), path.join(d, "client", "lib"), { recursive: true });
  } else if (o.copyClient?.length) {
    const copied = new Set(o.copyClient);
    const linkAllBut = (rel: string) => {
      fs.mkdirSync(path.join(d, rel), { recursive: true });
      for (const k of fs.readdirSync(path.join(ENGINE, rel))) {
        const p = `${rel}/${k}`;
        if (copied.has(p)) fs.cpSync(path.join(ENGINE, p), path.join(d, p));
        else if ([...copied].some((f) => f.startsWith(p + "/"))) linkAllBut(p);
        else linkInto(path.join(ENGINE, p), path.join(d, p));
      }
    };
    linkAllBut("client");
  }
  if (o.toolsImportV1) {
    fs.mkdirSync(path.join(d, "tools"), { recursive: true });
    for (const k of fs.readdirSync(path.join(ENGINE, "tools"))) if (k !== "import-v1") linkInto(path.join(ENGINE, "tools", k), path.join(d, "tools", k));
    fs.cpSync(path.join(ENGINE, "tools", "import-v1"), path.join(d, "tools", "import-v1"), { recursive: true });
  }
  for (const f of o.files ?? []) {
    const src = path.join(ENGINE, f);
    if (fs.existsSync(src)) { fs.mkdirSync(path.dirname(path.join(d, f)), { recursive: true }); fs.copyFileSync(src, path.join(d, f)); }
  }
  if (o.linkNodeModules) linkInto(fs.realpathSync(path.join(ENGINE, "node_modules")), path.join(d, "node_modules"));
  if (o.linkRest) {
    const skip = new Set([".git", ...(o.skipRest ?? [])]);
    for (const k of fs.readdirSync(ENGINE)) if (!skip.has(k) && !fs.existsSync(path.join(d, k))) try { linkInto(path.join(ENGINE, k), path.join(d, k)); } catch { /* best effort */ }
  }
  return d;
}

/** Standard `--tree <dir> [--only …]` child runner for protocol `--mutants` suites. */
export function selfRunner(suiteFile: string, extraArgs: string[] = []): (tree: string, only: string[] | null, more?: string[]) => Run {
  const abs = path.isAbsolute(suiteFile) ? suiteFile : path.join(ENGINE, suiteFile);
  return (tree, only, more = []) => {
    const r = Bun.spawnSync(["bun", abs, "--tree", tree, ...extraArgs, ...(only ? ["--only", only.join(",")] : []), ...more],
      { cwd: ENGINE, env: { ...process.env, BUN_RUNTIME_TRANSPILER_CACHE_PATH: "0" } });
    return { code: r.exitCode, out: r.stdout.toString() + r.stderr.toString() };
  };
}

/** Runs every row (or those --only names: a row naming one of them, or CONTROL for the no-op), prints one line per row and
 *  the `[tag --mutants] N mutations run, M wrong` summary, and exits 1 when any row is wrong. */
export async function runMutants(tag: string, table: Mutant[], o: {
  base?: string;
  tree: () => string;                                                  // a fresh copy of the tree to mutate
  run: (tree: string, only: string[] | null) => Run | Promise<Run>;   // the suite, against that tree
  skip?: (m: Mutant) => string | null;                                 // skip reason when a row cannot apply on this host
  also?: (m: Mutant, tree: string) => { good: boolean; note: string } | null;   // a row's extra proof (grab M1: other suites go red too)
}): Promise<never> {
  const argv = process.argv.slice(2), i = argv.indexOf("--only");
  const only = i >= 0 ? (argv[i + 1] ?? "").split(",") : null;
  let bad = 0, ran = 0;
  for (const m of table) {
    const [name, , , , cases] = m;
    if (only && !cases.some((c) => only.includes(c)) && !(only.includes("CONTROL") && !cases.length)) continue;
    const why = o.skip?.(m);
    if (why) { console.log(`skip mutant '${name}': ${why}`); continue; }
    ran++; const d = o.tree();
    try {
      const miss = applyEdits(d, editsOf(m, o.base));
      if (miss) { bad++; console.log(`FAIL mutant '${name}': its text isn't found exactly once in ${miss.file} (the gate moved?)`); continue; }
      const r = await o.run(d, cases.length ? cases : null);
      const red = [...r.out.matchAll(/^\s*FAIL (\S+)/gm)].map((x) => x[1]);
      let good = cases.length ? r.code !== 0 && cases.every((c) => red.includes(c)) : r.code === 0 && !red.length;
      const more = o.also?.(m, d) ?? null; if (more && !more.good) good = false;
      if (!good) bad++;
      console.log(`${good ? "ok  " : "FAIL"} mutant '${name}' → ${cases.length ? `red: ${[...new Set(red)].join(",") || "(none)"} (want ${cases.join(",")})` : `exit ${r.code} (want 0)`}${more ? ` · ${more.note}` : ""}`);
      if (!good) console.log(r.out.split("\n").slice(-12).join("\n"));
    } finally {
      fs.rmSync(d, { recursive: true, force: true });
    }
  }
  console.log(`[${tag} --mutants] ${ran} mutations run, ${bad} wrong (each must turn its cases red; the control must stay green)`);
  process.exit(bad || !ran ? 1 : 0);
}
