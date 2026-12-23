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
  const realDir = fs.realpathSync(dir);
  for (const [f, a] of edits) {
    const p = path.join(dir, f);
    const real = fs.realpathSync(p);
    if (real !== realDir && !real.startsWith(realDir + path.sep)) {
      throw new Error(`applyEdits: refusing to mutate ${f} outside scratch tree (resolved to ${real})`);
    }
    const count = readLF(p).split(a).length - 1;
    if (count !== 1) return { file: f, count };
  }
  for (const [f, a, b] of edits) {
    const p = path.join(dir, f);
    fs.writeFileSync(p, readLF(p).replace(a, () => b));
  }
  return null;
}

/** Copy a scratch subset of ENGINE for a mutant run. `copy` lists repo-relative dirs or files to copy (dirs omit nested
 *  node_modules and link their own node_modules back via copyTree). Root `node_modules` is linked when not copied; with
 *  `linkRest: true`, every remaining entry (and every sibling alongside a nested copied path, e.g. `client/lib`) is linked
 *  back except `.git` and dirs `scratch()` already created (`worlds`, `store`). */
export function mutantTree(tag: string, o: { copy: string[]; linkRest?: boolean }): string {
  const d = scratch(tag);
  const copied = new Set(o.copy.map((p) => p.replace(/^\/+|\/+$/g, "")));
  const copyEntry = (rel: string) => {
    const src = path.join(ENGINE, rel), dst = path.join(d, rel);
    if (!fs.existsSync(src)) return;
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    if (fs.statSync(src).isDirectory()) copyTree(src, dst);
    else fs.copyFileSync(src, dst);
  };
  if (o.linkRest) {
    const linkAllBut = (rel: string) => {
      const dir = rel ? path.join(ENGINE, rel) : ENGINE;
      fs.mkdirSync(rel ? path.join(d, rel) : d, { recursive: true });
      for (const k of fs.readdirSync(dir)) {
        if (!rel && k === ".git") continue;
        const p = rel ? `${rel}/${k}` : k, dst = path.join(d, p);
        if (copied.has(p)) copyEntry(p);
        else if ([...copied].some((c) => c.startsWith(p + "/"))) linkAllBut(p);
        else if (!fs.existsSync(dst)) {
          try { linkInto(fs.realpathSync(path.join(ENGINE, p)), dst); } catch { /* best effort */ }
        }
      }
    };
    linkAllBut("");
  } else {
    for (const p of copied) copyEntry(p);
    const nm = path.join(ENGINE, "node_modules"), dstNm = path.join(d, "node_modules");
    if (!fs.existsSync(dstNm) && fs.existsSync(nm)) linkInto(fs.realpathSync(nm), dstNm);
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

/** Lines to print when a mutant or CONTROL row disagrees: every FAIL/✗ line (plus up to 3 indented detail lines under each)
 *  so an early red in a long suite is never lost above the last-12 tail; falls back to the last 12 lines when no FAIL line
 *  was printed (e.g. a crash/throw before any check). */
export function failureLines(out: string, per = 3): string[] {
  const lines = out.trimEnd().split("\n");
  const picked: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    if (!/^\s*FAIL\b|✗/.test(lines[i])) continue;
    picked.push(lines[i]);
    for (let k = 1; k <= per && i + k < lines.length && /^\s{2,}\S/.test(lines[i + k]) && !/^\s*(FAIL\b|ok\b)|✗|✓/.test(lines[i + k]); k++) {
      picked.push(lines[i + k].slice(0, 1200));
    }
  }
  return picked.length ? picked : lines.slice(-12);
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
      console.log(`${good ? "ok  " : "FAIL"} mutant '${name}' → ${cases.length ? `red: ${[...new Set(red)].join(",") || "(none)"} (want ${cases.join(",")})` : `exit ${r.code} (want 0)${red.length ? `, red: ${[...new Set(red)].join(",")}` : ""}`}${more ? ` · ${more.note}` : ""}`);
      if (!good) console.log(failureLines(r.out).join("\n"));
    } finally {
      fs.rmSync(d, { recursive: true, force: true });
    }
  }
  console.log(`[${tag} --mutants] ${ran} mutations run, ${bad} wrong (each must turn its cases red; the control must stay green)`);
  process.exit(bad || !ran ? 1 : 0);
}
