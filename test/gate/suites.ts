// test/gate/suites.ts — glob discovery of gate suites under test/, in-file `// gate:` header tags,
// and the local files a suite pulls in. run.ts runs them; hygiene-check reads the same list, so the
// two can't disagree about what "the gate" is.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { ENGINE } from "./common.ts";

export type Lane = "core" | "main" | "browser";
export type SuiteMeta = {
  name: string;
  file: string;
  source: string;
  lane: Lane;
  needs: string | null;
  timeout: number | null;
  tail: number;
  meter: "native" | null;
  /** `os=linux` (or a comma list): the OSes the gate runs it on; null: every OS. Elsewhere it is listed "not run on <os>". */
  os: string[] | null;
};

const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const SKIP_DIRS = new Set(["labs", "stubs", "fixtures", "node_modules"]);
const SUITE_GLOB = /-(test|check|probe)\.(ts|mjs|js)$/;
const BUN_TEST_RUNNER = "harness/bun-runner.ts";
const VALID_LANES = new Set<Lane>(["core", "main", "browser"]);
const VALID_NEEDS = new Set(["EIDOVERSE_DIR", "python3", "python3 + cryptography"]);
/** The OSes CI runs the gate on, as process.platform names them (shard.ts's PLATFORMS): what `os=` may name. */
export const GATE_OSES = ["linux", "darwin", "win32"] as const;
const GATE_LIKE = /^\s*(?:\/\/|\/\*+|\*)\s*gate(?:\s*:|\s+[a-z][a-z0-9_-]*=)/i;

/** Derive the suite name from a test/-relative path: strip `-(test|check).<ext>`, keep `-probe` for `*-probe.<ext>`. */
export function suiteNameOf(rel: string): string {
  const base = path.posix.basename(rel);
  if (/-(test|check)\.(ts|mjs|js)$/.test(base)) return base.replace(/-(test|check)\.(ts|mjs|js)$/, "");
  return base.replace(/\.(ts|mjs|js)$/, "");
}

function parseSuffixArgs(spec: string): { suffix: string; args: string } | null {
  const m = /^([a-z0-9][a-z0-9-]*):(?:"([^"]+)"|([^\s",]+))$/.exec(spec);
  return m ? { suffix: m[1], args: (m[2] ?? m[3]).trim() } : null;
}

/** Parse `// gate: ...` directives in the top 20 lines of a suite file, refusing misplaced/near-miss gate comments anywhere in the file, unknown keys, and malformed values. */
export function parseGateHeader(src: string, rel: string): {
  lane: Lane; needs: string | null; timeout: number | null; tail: number; runner: "bun-test" | null; meter: "native" | null;
  os: string[] | null; also: { suffix: string; args: string }[]; problems: string[];
} {
  let lane: Lane = "main", laneSet = false, needs: string | null = null, timeout: number | null = null, tail = 1, tailSet = false, runner: "bun-test" | null = null, meter: "native" | null = null;
  let os: string[] | null = null;
  const also: { suffix: string; args: string }[] = [], problems: string[] = [];
  const lines = src.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i], at = `test/${rel}:${i + 1}`;
    const m = /^\s*\/\/\s*gate:(.*)$/.exec(line);
    if (!m) {
      if (GATE_LIKE.test(line)) problems.push(`${at}: malformed // gate: header (expected "// gate: key=value" in the top 20 lines)`);
      continue;
    }
    const body = m[1].trim();
    if (i >= 20) { problems.push(`${at}: // gate: header must be in the top 20 lines`); continue; }
    if (/^launches a browser\b/.test(body)) continue;
    if (!body) { problems.push(`${at}: empty // gate: directive`); continue; }
    if ((body.match(/"/g)?.length ?? 0) % 2 !== 0) { problems.push(`${at}: unterminated quote in // gate: header`); continue; }
    const tokens = body.match(/(?:[^\s"]+|"[^"]*")+/g) ?? [];
    for (const tok of tokens) {
      const eq = tok.indexOf("=");
      if (eq <= 0) { problems.push(`${at}: invalid // gate: token ${JSON.stringify(tok)} (expected key=value)`); continue; }
      const key = tok.slice(0, eq), raw = tok.slice(eq + 1);
      const val = raw.startsWith('"') && raw.endsWith('"') && raw.length >= 2 ? raw.slice(1, -1) : raw;
      if (key === "lane") {
        if (laneSet) problems.push(`${at}: duplicate // gate: key "lane"`);
        else if (!VALID_LANES.has(val as Lane)) problems.push(`${at}: invalid // gate: lane=${JSON.stringify(val)} (expected core | main | browser)`);
        else { lane = val as Lane; laneSet = true; }
      } else if (key === "needs") {
        if (needs !== null) problems.push(`${at}: duplicate // gate: key "needs"`);
        else if (!VALID_NEEDS.has(val)) problems.push(`${at}: invalid // gate: needs=${JSON.stringify(val)} (expected ${[...VALID_NEEDS].join(" | ")})`);
        else needs = val;
      } else if (key === "timeout") {
        if (timeout !== null) problems.push(`${at}: duplicate // gate: key "timeout"`);
        else if (!/^[1-9]\d*$/.test(val)) problems.push(`${at}: invalid // gate: timeout=${JSON.stringify(val)} (expected positive integer seconds)`);
        else timeout = Number(val);
      } else if (key === "tail") {
        if (tailSet) problems.push(`${at}: duplicate // gate: key "tail"`);
        else if (!/^[1-9]\d*$/.test(val)) problems.push(`${at}: invalid // gate: tail=${JSON.stringify(val)} (expected positive integer)`);
        else { tail = Number(val); tailSet = true; }
      } else if (key === "runner") {
        if (runner !== null) problems.push(`${at}: duplicate // gate: key "runner"`);
        else if (val !== "bun-test") problems.push(`${at}: invalid // gate: runner=${JSON.stringify(val)} (expected bun-test)`);
        else runner = "bun-test";
      } else if (key === "meter") {
        if (meter !== null) problems.push(`${at}: duplicate // gate: key "meter"`);
        else if (val !== "native") problems.push(`${at}: invalid // gate: meter=${JSON.stringify(val)} (expected native)`);
        else meter = "native";
      } else if (key === "os") {
        const list = val.split(",");
        if (os !== null) problems.push(`${at}: duplicate // gate: key "os"`);
        else if (!list.length || list.some((o) => !(GATE_OSES as readonly string[]).includes(o)) || new Set(list).size !== list.length) problems.push(`${at}: invalid // gate: os=${JSON.stringify(val)} (expected one or more of ${GATE_OSES.join(", ")}, comma-separated)`);
        else os = list;
      } else if (key === "also") {
        const parsed = parseSuffixArgs(raw);
        if (!parsed || !parsed.args) problems.push(`${at}: invalid // gate: ${tok} (expected also=<suffix>:"<args>")`);
        else also.push(parsed);
      } else {
        problems.push(`${at}: unknown // gate: key ${JSON.stringify(key)} in ${JSON.stringify(tok)} (allowed: lane, needs, timeout, tail, runner, meter, os, also)`);
      }
    }
  }
  return { lane, needs, timeout, tail, runner, meter, os, also, problems };
}

/** Discover every gate suite under `<root>/test/` matching `-(test|check|probe).(ts|mjs|js)`. */
export function discoverSuites(root = ENGINE): { suites: SuiteMeta[]; problems: string[] } {
  const testDir = path.join(root, "test"), rels: string[] = [];
  const walk = (rel: string) => {
    const dir = rel ? path.join(testDir, rel) : testDir;
    if (!fs.existsSync(dir)) return;
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (e.name.startsWith(".") || SKIP_DIRS.has(e.name)) continue;
      const next = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) walk(next);
      else if (SUITE_GLOB.test(e.name)) rels.push(next);
    }
  };
  walk("");
  rels.sort(cmp);
  const suites: SuiteMeta[] = [], problems: string[] = [];
  for (const rel of rels) {
    const src = fs.readFileSync(path.join(testDir, rel), "utf8");
    const h = parseGateHeader(src, rel);
    problems.push(...h.problems);
    const base = suiteNameOf(rel), source = `test/${rel}`;
    const fileBase = h.runner === "bun-test" ? `${BUN_TEST_RUNNER} ${source}` : rel;
    suites.push({ name: base, file: fileBase, source, lane: h.lane, needs: h.needs, timeout: h.timeout, tail: h.tail, meter: h.meter, os: h.os });
    for (const a of h.also) suites.push({ name: `${base}-${a.suffix}`, file: `${fileBase} ${a.args}`, source, lane: h.lane, needs: h.needs, timeout: h.timeout, tail: h.tail, meter: h.meter, os: h.os });
  }
  const byName = new Map<string, string[]>();
  for (const s of suites) (byName.get(s.name) ?? (byName.set(s.name, []), byName.get(s.name)!)).push(s.source);
  for (const [name, sources] of byName) if (sources.length > 1)
    problems.push(`duplicate suite name "${name}": ${sources.join(" and ")} (rename one of the files)`);
  return { suites, problems };
}

const DISCOVERED = discoverSuites(ENGINE);
/** Every discovered suite, whatever OS it runs on (hygiene and the preflight read them all). */
export const SUITE_META: SuiteMeta[] = DISCOVERED.suites;
export const DISCOVER_PROBLEMS: string[] = DISCOVERED.problems;
export const META_BY_NAME: Map<string, SuiteMeta> = new Map(SUITE_META.map((s) => [s.name, s]));
/** Whether the gate runs `s` on `platform` (its `os=` key, or every OS). */
export const runsOn = (s: Pick<SuiteMeta, "os">, platform: string = process.platform) => !s.os || s.os.includes(platform);
/** The gate's suites on `platform`: what the shards split and the merge counts there. */
export const suiteNamesOn = (platform: string = process.platform) => SUITE_META.filter((s) => runsOn(s, platform)).map((s) => s.name);
/** The suites whose `os=` leaves this OS out: run.ts lists each as "not run on <os>", never as a pass. */
export const NOT_HERE: SuiteMeta[] = SUITE_META.filter((s) => !runsOn(s));
const HERE = SUITE_META.filter((s) => runsOn(s));
/** Every discovered suite as [name, file, tail], whatever its OS: what hygiene and run-client count as gated files. */
export const ALL_SUITES: [string, string, number][] = SUITE_META.map((s) => [s.name, s.file, s.tail]);
/** This OS's gate: [name, file, tail]. */
export const SUITES: [string, string, number][] = HERE.map((s) => [s.name, s.file, s.tail]);

// ---- lanes ----
// CORE runs first, and a failure there stops the gate
export const CORE: string[] = HERE.filter((s) => s.lane === "core").map((s) => s.name).sort(cmp);
export const BROWSER: string[] = HERE.filter((s) => s.lane === "browser").map((s) => s.name).sort(cmp);
export const laneOf = (name: string): Lane => META_BY_NAME.get(name)?.lane ?? (CORE.includes(name) ? "core" : BROWSER.includes(name) ? "browser" : "main");
// the order the gate runs them: core, then main (sorted), then browser (sorted)
export const ORDER: string[] = [...CORE, ...HERE.filter((s) => s.lane === "main").map((s) => s.name).sort(cmp), ...BROWSER];

/** Each name that `names` holds more than once, once each. */
const repeated = (names: string[]) => [...new Set(names.filter((n, i) => names.indexOf(n) !== i))];
/** What is wrong with the discovered suites or lane lists: invalid `// gate:` headers, duplicate names, or a lane naming no suite.
 *  `--manifest` and the gate's preflight both refuse these (PG31). */
export function shapeProblems(suites: [string, string, number][] = SUITES, core: string[] = CORE, browser: string[] = BROWSER, extra: string[] = DISCOVER_PROBLEMS): string[] {
  const alreadyDup = new Set(extra.map((p) => /^duplicate suite name "([^"]+)"/.exec(p)?.[1]).filter(Boolean));
  return [
    ...extra,
    ...repeated(suites.map(([n]) => n)).filter((n) => !alreadyDup.has(n)).map((n) => `SUITES has more than one suite named "${n}". Give each suite its own name`),
    ...repeated(core).filter((n) => !alreadyDup.has(n)).map((n) => `CORE lists "${n}" more than once`),
    ...repeated(browser).filter((n) => !alreadyDup.has(n)).map((n) => `BROWSER lists "${n}" more than once`),
    ...core.filter((n) => !suites.some(([s]) => s === n)).map((n) => `CORE names "${n}", which is not a suite`),
    ...browser.filter((n) => !suites.some(([s]) => s === n)).map((n) => `BROWSER names "${n}", which is not a suite`),
  ];
}

/** The local files `f` imports, transitively, itself included (tools/ and test/ only; harness.ts is a door, not the suite's code).
 *  Separators are matched either way: on Windows a resolved path uses `\\`, and a `/`-only test stopped the walk there. */
export function localImports(f: string, seen = new Set<string>()): Set<string> {
  if (seen.has(f) || !fs.existsSync(f)) return seen; seen.add(f);
  for (const m of fs.readFileSync(f, "utf8").matchAll(/(?:from|import\(|import)\s*["'`]([^"'`]+)["'`]/g)) {
    if (!m[1].startsWith(".")) continue; let p = path.resolve(path.dirname(f), m[1]);
    if (!fs.existsSync(p)) for (const e of [".ts", ".js", ".mjs"]) if (fs.existsSync(p + e)) { p += e; break; }
    if (fs.existsSync(p) && fs.statSync(p).isFile() && /[\\/](?:tools|test)[\\/]/.test(p) && path.basename(p) !== "harness.ts") localImports(p, seen);
  }
  return seen;
}

/** The shell's environment as a suite inherits it: a live server's address or credential exported there is dropped, so a
 *  suite that starts its own server unless WORLD_URL names one (knockdown) never reaches a live door from the gate (G4-103).
 *  These are the names the gate's code reads for one: the suites', JOIN_KEY (the door key an owned world otherwise takes
 *  from the shell: probe-harness ownedWorld, boot-check; review #375 27), and URL and TOKEN, an operator check's live
 *  target (tools/operator/smoke.ts; Rookery #375). */
export const LIVE_TARGET = ["WORLD_URL", "JOIN_TOKEN", "WORLD_TOKEN", "WORLD", "PORT", "JOIN_KEY", "URL", "TOKEN"];
export const inheritedEnv = (env: Record<string, string | undefined>): Record<string, string> =>
  Object.fromEntries(Object.entries(env).filter(([k, v]) => v !== undefined && !LIVE_TARGET.includes(k.toUpperCase()))) as Record<string, string>;

export function suitePath(file: string) { return path.resolve(ENGINE, "test", file.split(" ")[0]); }

/** How `bun test` is pointed at one file: a `./` path with `/` separators (bun reads anything else as a name filter), from
 *  `root`, or from the file's own folder when no relative path reaches it (another Windows drive: windows-latest's
 *  checkout is on D:, its temp dir on C:, and `./C:/…` matched nothing; review #375 1). `p` is path, or path.win32 in a test. */
export function bunTestCall(root: string, file: string, p: typeof path = path): { cwd: string; arg: string } {
  const r = p.relative(root, file);
  return p.isAbsolute(r) ? { cwd: p.dirname(file), arg: "./" + p.basename(file) } : { cwd: root, arg: "./" + r.split(p.sep).join("/") };
}

/** A file that launches a Chromium, directly or through the bench helpers (a helper counts where it is CALLED; a runner
 *  that starts other files says so with the marker comment `gate: launches a browser`). run.ts keeps every such suite in
 *  the browser lane, run-client.ts runs such files one at a time. */
const BROWSER_MARK = /\bscratchBench\s*\(|\bbrowserBench\s*\(|chromium\.launch|from ["']playwright["']|import\(["']playwright["']\)|puppeteer|--remote-debugging-port|gate: launches a browser/;

/** The first file `f` pulls in (itself included) that launches a Chromium, or null. This file is skipped: it holds the
 *  pattern's own text, so every suite importing it would read as a browser suite. */
export function browserLauncher(f: string): string | null {
  for (const d of localImports(f)) if (path.resolve(d) !== SELF && BROWSER_MARK.test(fs.readFileSync(d, "utf8"))) return d;
  return null;
}
const SELF = path.resolve(fileURLToPath(import.meta.url));

export function setAside(root: string, files: string[], base: string, prefix: string): { dir: string; moved: string[]; failed: string[] } {
  const moved: string[] = [], failed: string[] = [];
  let dir = "";
  for (const f of files) {
    try {
      if (!dir) { fs.mkdirSync(base, { recursive: true }); dir = fs.mkdtempSync(path.join(base, prefix)); }
      const to = path.join(dir, f);
      fs.mkdirSync(path.dirname(to), { recursive: true }); fs.renameSync(path.join(root, f), to); moved.push(f);
    } catch (e) { if ((e as NodeJS.ErrnoException).code !== "ENOENT") failed.push(f); }
  }
  return { dir, moved, failed };
}

/** The gate's record of a suite's output: the last `keep` chars once it passes `limit`, plus every verdict line (FAIL, SKIP,
 *  OPTIONAL, FLAKY, ✗) the cut dropped, so an early red or retry can't fall off the tail (the evidence lines under it are not kept).
 *  `addPipe(pipe, chunk)` buffers each pipe's partial line on its own so interleaved stdout/stderr chunks never weld together
 *  mid-line and split a verdict line; call `flush()` once both pipes have ended. */
export function outputKeeper(limit = 4e6, keep = 2e6) {
  let out = ""; const dropped: string[] = []; const MARK = /^\s*(FAIL|SKIP|OPTIONAL|FLAKY)\b|✗/;
  const parts = new Map<string, string>();
  const add = (s: string) => {
    out += s; if (out.length <= limit) return;
    let cut = out.length - keep; const nl = out.indexOf("\n", cut); if (nl >= 0) cut = nl + 1;   // on a line boundary: a kept half-line can't read as a verdict
    for (const l of out.slice(0, cut).split("\n")) if (MARK.test(l)) dropped.push(l);
    out = out.slice(cut);
  };
  const addPipe = (pipe: string, chunk: string) => {
    const s = (parts.get(pipe) ?? "") + chunk;
    const nl = s.lastIndexOf("\n");
    if (nl < 0) { parts.set(pipe, s); return; }
    const rest = s.slice(nl + 1);
    if (rest) parts.set(pipe, rest); else parts.delete(pipe);
    add(s.slice(0, nl + 1));
  };
  const flush = () => {
    for (const [k, s] of parts) { parts.delete(k); if (s) add(s.endsWith("\n") ? s : s + "\n"); }
  };
  return {
    add, addPipe, flush,
    get out() { return out; }, get dropped() { return dropped; },
    lines() { return [...dropped, ...out.trimEnd().split("\n")]; },
    /** what the gate keeps, as one text: the dropped verdict lines, then the tail (the receipt's outSha256; G4-105) */
    record() { return dropped.map((l) => l + "\n").join("") + out; },
  };
}

const unlockTree = (d: string) => {
  try {
    if (fs.lstatSync(d).isSymbolicLink()) return;
    fs.chmodSync(d, 0o700);
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      if (e.isSymbolicLink()) continue;
      const p = path.join(d, e.name);
      if (e.isDirectory()) unlockTree(p);
      else try { fs.chmodSync(p, 0o600); } catch { /* gone */ }
    }
  } catch { /* gone */ }
};

/** Remove a suite or gate scratch directory, tolerating read-only entries (a suite killed mid-test) and transient Windows
 *  EBUSY/EPERM handle-release windows (Bun's rmSync ignores maxRetries, so retry synchronously via Atomics.wait — works in
 *  process.on("exit") too). */
export function removeScratch(dir: string, { label = dir, maxRetries = 5, retryDelay = 100 } = {}): boolean {
  try { fs.rmSync(dir, { recursive: true, force: true }); return true; } catch { /* unlock and retry below */ }
  unlockTree(dir);
  const nap = new Int32Array(new SharedArrayBuffer(4));
  let lastErr: unknown;
  for (let i = 0; i <= maxRetries; i++) {
    try { fs.rmSync(dir, { recursive: true, force: true }); return true; } catch (e) { lastErr = e; }
    if (i < maxRetries) Atomics.wait(nap, 0, 0, retryDelay);
  }
  console.error(`[gate] couldn't remove ${label}: ${(lastErr as Error)?.message ?? lastErr}`);
  return false;
}

/** The lines the gate keeps from a failed suite's output: every FAIL / ✗ line, plus the indented lines right under it
 *  (where checks print what they saw), at most `per` each, so a FAIL says WHAT it saw as well as which row failed. */
export function failLines(lines: string[], per = 3): string[] {
  const out: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    if (!/^\s*FAIL\b|✗/.test(lines[i])) continue;
    out.push(lines[i]);
    for (let k = 1; k <= per && i + k < lines.length && /^\s{2,}\S/.test(lines[i + k]) && !/^\s*(FAIL\b|ok\b)|✗|✓/.test(lines[i + k]); k++) out.push(lines[i + k].slice(0, 1200));
  }
  return out;
}
