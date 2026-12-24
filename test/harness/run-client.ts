// test/harness/run-client.ts — every *-{test,check} under test/ but the NOT_TESTS dirs (and any left at tools/ root), one command (refactor plan 2, D5).
//
//   BUN_RUNTIME_TRANSPILER_CACHE_PATH=0 bun test/harness/run-client.ts --import-only    each file loads: no SyntaxError, no
//                                                                                 "Export named … not found", no missing module
//   BUN_RUNTIME_TRANSPILER_CACHE_PATH=0 bun test/harness/run-client.ts                  every file run to the end, sorted pass / red /
//                                                                                 dead at import / timed out / env / skipped
//                                                                                 (a bun:test file, test()/describe, runs under `bun test`, as the gate's harness/bun-runner.ts)
//   … --jobs 4  --timeout 90  --slow (run the SLOW table too)  --unreached (list only)  <name-fragment> … (only those)
//
// A test whose stub or import graph broke dies before its first check and says nothing a person reads (six "stub missing
// export X" commits on 10-12 alone; settings-panels-test was dead for a day). Bun fails the import loudly, so loading each
// file is the whole stub-contract test. Exit 1 on any dead-at-import file (and, in the full mode, on any red or timed-out one:
// a hang is usually a broken feature, #260 review I65; a file that is merely long belongs in the SLOW table).
// Every run lists the files no other runner reaches (test/gate/run.ts, package.json scripts): this one is theirs.
// gate: launches a browser — even --import-only RUNS each file (up to 15 s), and some test files start a headless
// Chromium at their top level. So the files that launch one (the file or a local module it imports calls scratchBench,
// playwright, puppeteer, a --remote-debugging-port Chrome) run one at a time in their own lane, beside the --jobs others:
// never two Chromiums at once from here. test/gate/run.ts keeps this runner in its browser lane.
import { readdirSync, readFileSync, existsSync } from "node:fs";
import { join, relative, basename } from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { ALL_SUITES as SUITES, browserLauncher, bunTestCall, suitePath } from "../gate/suites.ts";   // every OS's gate rows
import { killSuiteAsync, killSuiteAtExit } from "../gate/proc-group.ts";

const ROOT = join(import.meta.dir, "..", "..");
const args = process.argv.slice(2);
const flag = (f: string) => args.includes(f);
const opt = (f: string, d: number) => { const i = args.indexOf(f); return i >= 0 ? Number(args[i + 1]) : d; };
const importOnly = flag("--import-only");
const strictEnv = flag("--strict-env");   // a dependency missing here is a red, not an env note (the gate's client-tools)
// a load failure comes before a test does any work (a stub plugin, then its import); one later than this is the full run's
const JOBS = opt("--jobs", importOnly ? 6 : 2);
const TIMEOUT_S = opt("--timeout", importOnly ? 15 : 90);
const only = args.filter((a, i) => !a.startsWith("--") && !["--jobs", "--timeout", "--dir"].includes(args[i - 1]));
const DIR = args.includes("--dir") ? args[args.indexOf("--dir") + 1] : null;   // test files from this dir alone (test/protocol/run-client-settle-check.ts)

// longer than any sane per-file budget on this box (the 10-12 sweep: still running at 40 s); run with --slow
const SLOW: Record<string, string> = {
  "audio-upload-test.ts": "uploads through a real server and transcodes",
  "image-upload-test.ts": "uploads through a real server and runs libvips",
  "store-variants-test.ts": "builds every image variant",
  "hierarchy-test.ts": "657 cases through the real door (~60 s)",
  "look-test.ts": "a real server and agent",
  "object-lod-test.ts": "decimates real models",
  "seat-lifecycle-test.ts": "a real server, seat by seat",
};

// a bun:test file: an import at a line's start that takes test, it or describe from bun:test (any alias), or the namespace
const isBunTestFile = (src: string) => /^\s*import\s+\*\s+as\s+\w+\s+from\s*["']bun:test["']/m.test(src)
  || [...src.matchAll(/^\s*import\s*\{([^}]*)\}\s*from\s*["']bun:test["']/gm)].some((m) => m[1].split(",").some((n) => /^\s*(?:test|it|describe)\b/.test(n)));
const isTest = (n: string) => /-(test|check)\.(ts|mjs|js)$/.test(n);
const NOT_TESTS = new Set(["harness", "stubs", "fixtures", "labs", "water", "node_modules"]);
const under = (d: string): string[] => readdirSync(d, { withFileTypes: true }).flatMap((e) =>
  e.isDirectory() ? (NOT_TESTS.has(e.name) ? [] : under(join(d, e.name))) : isTest(e.name) ? [join(d, e.name)] : []);
const files = (DIR ? readdirSync(DIR).filter(isTest).map((n) => join(DIR, n)) : [...readdirSync(join(ROOT, "tools")).filter(isTest).map((n) => join(ROOT, "tools", n)), ...under(join(ROOT, "test"))]).sort();
const rel = (p: string) => relative(ROOT, p);
const launchesBrowser = (f: string) => browserLauncher(f) !== null;

// what the other runners reach
const reached = new Set<string>();
// a row's runner and each file argument it takes (bun-runner.ts plus a test file), as hygiene-check's ungatedTests reads them
const rowFiles = (file: string) => [rel(suitePath(file)), ...file.split(" ").slice(1).filter((a) => /\.(?:ts|mjs|js)$/.test(a)).map((a) => rel(join(ROOT, a)))];
for (const [, file] of SUITES) for (const f of rowFiles(file)) reached.add(f);
const pkg = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8"));
for (const s of Object.values(pkg.scripts ?? {}) as string[]) for (const m of s.matchAll(/(?:tools|test)\/[\w./-]+/g)) reached.add(m[0]);
const unreached = files.map(rel).filter((p) => !reached.has(p));
// --skip-suites: the gate runs each of its own suites in full (a load error fails that suite), so loading them here
// again is the same check twice; on windows-latest those 26 files, each run to the 15 s cap, were what pushed the lane
// past its budget (358 s, 478 s, then >1010 s on three runs, 10-23)
const gateSuite = new Map<string, string>(); for (const [n, file] of SUITES) for (const f of rowFiles(file)) gateSuite.set(f, n);

if (flag("--unreached")) {
  console.log(`${unreached.length} of ${files.length} test files are reached by no other runner (test/gate/run.ts, package.json):`);
  for (const p of unreached) console.log(`  ${p}`);
  process.exit(0);
}

// a load failure, as bun reports it at the start of a line before a module's first line runs (or at a dynamic import
// behind a stub plugin); a JSON.parse SyntaxError is a test's own failure, not a load
const LINK = /^(SyntaxError: (?!JSON Parse).+|error: Cannot find (?:module|package) .+|error: Could not resolve.+|error: (?:Unexpected|Expected|Unterminated|Invalid assignment target|The symbol "[^"]+" has already been declared|Multiple exports|Duplicate) .*)$/m;
const linkError = (out: string) => LINK.exec(out)?.[1].split(ROOT + "/").join("") ?? null;
const mcplDeps = !process.env.RUN_CLIENT_NO_MCPL && existsSync(join(ROOT, "mcpl/node_modules"));   // RUN_CLIENT_NO_MCPL: a test's stand-in for its absence
const needsMcpl = (src: string) => /from\s+["'][^"']*\.\.\/mcpl\//.test(src) || /["'][^"']*mcpl\/[\w/-]+\.ts["']/.test(src);

const OUTPUT_GRACE_MS = 2000;
// live: on Windows a child that has exited but not closed is skipped at exit, since Windows may already have reused its pid.
// Not on POSIX: there the group outlives its leader while a member runs (one holding the pipes, in the output grace), and
// kill(-pid) reaches only that group (run-client-settle's at-exit row)
const live = new Map<number, ReturnType<typeof spawn>>(), inFlight = new Map<number, [string, number]>();
// CI: every 60 s, stderr names the files still running, so a lane killed from outside says where it stuck (#260 run 41014925239: 1010 s, no output)
if (process.env.CI || process.env.RUN_CLIENT_HEARTBEAT) setInterval(() => { if (inFlight.size) process.stderr.write(`[run-client] still running: ${[...inFlight.values()].map(([f, t]) => `${f} ${((performance.now() - t) / 1000).toFixed(0)} s`).join(", ")}\n`); }, Number(process.env.RUN_CLIENT_HEARTBEAT) || 60_000).unref();
for (const sig of ["SIGINT", "SIGTERM", "SIGHUP"] as const) process.on(sig, () => { killSuiteAtExit([...live].filter(([, c]) => process.platform !== "win32" || (c.exitCode == null && c.signalCode == null)).map(([p]) => p)); process.exit(130); });
type Res = { file: string; kind: "pass" | "red" | "dead" | "timeout" | "env" | "skip" | "loaded" | "flaky"; why?: string; ms: number; tail?: string };
const run = (file: string): Promise<Res> => new Promise((done) => {
  const t0 = performance.now(); const name = basename(file); const src = readFileSync(file, "utf8");
  if (!importOnly && SLOW[name] && !flag("--slow")) return done({ file, kind: "skip", why: `slow: ${SLOW[name]} (--slow runs it)`, ms: 0 });
  if (importOnly && flag("--skip-suites") && gateSuite.has(rel(file))) return done({ file, kind: "skip", why: `the gate runs it in full as ${gateSuite.get(rel(file))}`, ms: 0 });
  if (needsMcpl(src) && !mcplDeps) return done({ file, kind: strictEnv ? "red" : "env", why: "mcpl/node_modules missing: ln -s <a checkout with deps>/mcpl/node_modules mcpl/", ms: 0 });
  // `bun <file>` refuses test() outside the runner: a bun:test file (one importing test, it or describe from it, under any
  // name: test.skip, test.each and `test as check` too) runs under `bun test`, pointed at it as suites.ts bunTestCall says
  const bunTest = isBunTestFile(src), call = bunTest ? bunTestCall(ROOT, file) : { cwd: ROOT, arg: file };
  // detached on POSIX only (a group to kill), as run.ts: on Windows a detached child has no console, so every console program
  // a test starts opened a window of its own, left open when it failed (~50 a run on one Windows laptop, 11-28). The kill walks parent links there.
  // windowsHide with no inherited stdio is CREATE_NO_WINDOW: the test gets a console of its own, with no window (shared by
  // the children it starts without windowsHide), so a console Ctrl+C in ours never reaches the test (PG24, Rookery #387)
  const ch = spawn(process.execPath, bunTest ? ["test", call.arg] : [file], { cwd: call.cwd, detached: process.platform !== "win32", windowsHide: true, env: { ...process.env, BUN_RUNTIME_TRANSPILER_CACHE_PATH: "0" }, stdio: ["ignore", "pipe", "pipe"] });
  live.set(ch.pid!, ch); inFlight.set(ch.pid!, [rel(file), t0]); let out = "", so = "", se = ""; let timedOut = false;
  // `out` is both pipes in arrival order (the tail a red prints); each pipe is kept on its own too, for the rules below
  // decoded as a stream, so a "✓" split across two chunks stays a "✓"
  ch.stdout.setEncoding("utf8"); ch.stderr.setEncoding("utf8");
  ch.stdout.on("data", (d: string) => { out += d; so += d; }); ch.stderr.on("data", (d: string) => { out += d; se += d; });
  // killSuiteAsync, not process.kill(-pid): a negative pid throws on Windows, so a child past its budget was never killed,
  // its pipes stayed open, "close" never came and the lane wedged (client-tools, windows-latest, 10-23).
  // On Windows a kill costs a process-table (WMI) query, so only a timed-out file pays it: sweeping after every one of
  // 424 files, six at a time, swamped WMI and the run died (10-23). A finished file's debris goes with the gate's own sweep.
  const gone = () => ch.exitCode != null || ch.signalCode != null;
  const kill = (exited: boolean | (() => boolean) = gone) => { void killSuiteAsync(ch.pid!, "SIGKILL", process.platform, { exited }).catch(() => {}); };
  // SIGTERM first, so a test with an exit handler cleans up what it wrote; whatever is left a moment later is killed
  // …and if even that never ends it, the file settles as a timeout anyway a few seconds on
  let grace: ReturnType<typeof setTimeout> | undefined;
  const timer = setTimeout(() => { timedOut = true; void killSuiteAsync(ch.pid!, "SIGTERM", process.platform, { exited: gone }).catch(() => {}); setTimeout(() => kill(), 2000); grace = setTimeout(() => settle(null), 8000); }, TIMEOUT_S * 1000);
  // settle on the file's own exit plus a grace for its output, never on "close" alone: a grandchild holding the pipes
  // holds "close" off for as long as it lives (client-tools, windows-latest, #260 run 41128035464)
  ch.on("exit", (code) => { clearTimeout(grace); grace = setTimeout(() => settle(code), OUTPUT_GRACE_MS); });
  ch.on("close", (code) => settle(code));
  let settled = false;
  const settle = (code: number | null) => {
    if (settled) return; settled = true; clearTimeout(grace); ch.stdout.destroy(); ch.stderr.destroy();
    clearTimeout(timer); if (process.platform !== "win32") kill(true); live.delete(ch.pid!); inFlight.delete(ch.pid!);
    const ms = performance.now() - t0; const tail = out.trim().split("\n").slice(-3).join("\n");
    // every rule reads each pipe on its own, never `out`: the two pipes' chunks interleave there mid-line, not only between
    // lines, so a line's start or a phrase in it can be split (bot #389 1). On windows-latest bun writes a crash's GitHub
    // annotation ("::error file=…") to stderr in pieces, and a check line printed on stdout in between landed inside it
    // ("::error file=  ✓ a row…"), so the file read as dead: run-client-settle's q row, 3 of 10 Windows runs after #375
    const pipes = [se, so], find = (re: RegExp, texts = pipes) => { for (const t of texts) { const m = re.exec(t); if (m) return m; } return null; };
    const dead = linkError(se) ?? linkError(so);
    if (dead && /^error: Cannot find (?:module|package) '[^./]/.test(dead)) return done({ file, kind: strictEnv ? "red" : "env", why: `a dependency isn't installed here: ${dead.slice(7)}`, ms, tail });
    if (dead) return done({ file, kind: "dead", why: `${dead} (at ${(ms / 1000).toFixed(1)} s)`, ms, tail });
    if (timedOut) return done({ file, kind: "timeout", why: `still running at ${TIMEOUT_S} s`, ms, tail });   // before loaded: a hung top-level await never loaded (#260 187)
    // a stub that never applied loaded the wrong module (stub.ts verifyStubs prints FAIL and exits 1): dead, not loaded
    const stub = find(/^FAIL stub (?:never applied|applied to a path that isn't there)[^\n]*/m)?.[0];
    if (importOnly && stub) return done({ file, kind: "dead", why: stub.slice(5), ms, tail });
    // an uncaught TypeError/ReferenceError (an incomplete stub's missing function; a test's own thrown Error is its red, not a
    // load) with the runner's crash mark (a script's "Bun v…" trailer; `bun test`'s "Unhandled error between tests") and no
    // check line or test result anywhere in the output: it died loading, not loaded. Anywhere, not "before the crash":
    // a check on stdout may reach us before or after the crash on stderr (review #375 2, 7). Read with colour codes
    // taken out: harness.ts mkCheck prints its mark as "  \x1b[32m✓" (Rookery #375). PASS too: a dozen tests print "PASS …" rows
    const plain = pipes.map((t) => t.replace(/\x1b\[[0-9;]*m/g, ""));
    const crash = code ? find(/^(?:TypeError|ReferenceError): .+$/m, plain) : null;
    const mark = bunTest ? /^# Unhandled error between tests$/m : /^Bun v\d/m, ran = bunTest ? /^\s*[1-9]\d* pass$|^\((?:pass|fail)\) /m : /^\s*(?:✓|✗|ok\s|FAIL\s|PASS\b)/m;
    if (importOnly && crash && find(mark, plain) && !find(ran, plain)) return done({ file, kind: "dead", why: `${crash[0]} (uncaught, at ${(ms / 1000).toFixed(1)} s)`, ms, tail });
    if (importOnly) return done({ file, kind: "loaded", ms });
    if (code === 0) return done({ file, kind: "pass", ms });
    // its reason is the last matching whole line on its own pipe (stderr before stdout on a tie): an early banner may name chromium/webgpu before the real exit-2 reason
    const env = code === 2 ? pipes.map((t) => t.match(/^.*(?:no browser|no chrome|chromium|no gpu|webgpu).*$/gim)?.at(-1)?.trim()).find(Boolean) ?? null : null;
    if (env) return done({ file, kind: "env", why: env, ms, tail });
    // the avatar corpus is gitignored (assets/opt/eidoverse/assets/vrms): a worktree has none until it is linked, and no
    // host here has every rig a suite names (princess0)
    const corpus = find(/ENOENT[^\n]*assets\/opt\/eidoverse|(\w+) fixture required/);
    if (corpus) return done({ file, kind: "env", why: corpus[1] ? `the avatar corpus lacks ${corpus[1]}` : "no avatar corpus: ln -s <an asset root>/assets assets/opt/eidoverse/assets", ms, tail });
    done({ file, kind: "red", why: `exit ${code}`, ms, tail });
  };
});

// a test killed at its time limit can't clean up: say what the run left in the tree (nothing here deletes it)
const untracked = () => new Set(spawnSync("git", ["status", "--porcelain", "--untracked-files=all"], { cwd: ROOT, encoding: "utf8" }).stdout.split("\n").filter((l) => l.startsWith("?? ")).map((l) => l.slice(3)));
const before = untracked();
const todo = files.filter((f) => !only.length || only.some((o) => rel(f).includes(o)));
const results: Res[] = [];
const t0 = performance.now();
const browserQ = todo.filter(launchesBrowser), otherQ = todo.filter((f) => !browserQ.includes(f));
const browserSet = new Set(browserQ);   // the lane drains browserQ; the report reads this (bot #412)
const lane = async (q: string[]) => { while (q.length) {
    const f = q.shift()!; const r = await run(f); results.push(r);
    const mark = { pass: "ok   ", loaded: "ok   ", red: "RED  ", dead: "DEAD ", timeout: "SLOW ", env: "ENV  ", skip: "skip ", flaky: "RED-BESIDE-OTHERS" }[r.kind];
    console.log(`${mark} ${rel(f)}${browserSet.has(f) ? " [browser, alone]" : ""}${r.why ? `  — ${r.why}` : ""}${r.kind === "red" && r.tail ? `\n        ${r.tail.replace(/\n/g, "\n        ")}` : ""}`);
  } };
await Promise.all([lane(browserQ), ...Array.from({ length: Math.max(1, JOBS - (browserQ.length ? 1 : 0)) }, () => lane(otherQ))]);

// diagnostic re-run alone when running in parallel: a file that failed beside others and passed alone is reported RED-BESIDE-OTHERS and still fails the run
if (!importOnly && JOBS > 1) for (const r of results.filter((x) => x.kind === "red" || x.kind === "timeout")) {
  const again = await run(r.file);
  if (again.kind === "pass") { r.kind = "flaky"; r.why = `red beside others (${r.why}), passes alone`; console.log(`RED-BESIDE-OTHERS ${rel(r.file)}: ${r.why}, 2 attempts`); }
}

const by = (k: Res["kind"]) => results.filter((r) => r.kind === k).map((r) => rel(r.file)).sort();
console.log(`\n${results.length} files in ${((performance.now() - t0) / 1000).toFixed(0)} s (${importOnly ? "import-only" : "full"}, ${JOBS} at a time, ${TIMEOUT_S} s each; ${browserSet.size} launch a browser: one at a time)`);
for (const [k, label] of [["dead", "dead at import"], ["red", "red"], ["timeout", "timed out"], ["flaky", "red only beside others (pass alone)"], ["env", "need what this host lacks"], ["skip", "skipped"]] as const) {
  const l = by(k); if (l.length) console.log(`  ${label}: ${l.length}\n    ${l.join("\n    ")}`);
}
console.log(`  ${importOnly ? "loaded" : "passed"}: ${by(importOnly ? "loaded" : "pass").length}`);
const left = [...untracked()].filter((p) => !before.has(p));
if (left.length) console.log(`\n  left in the tree by this run (a killed test's debris; check, then delete): ${left.length}\n    ${left.slice(0, 20).join("\n    ")}${left.length > 20 ? "\n    …" : ""}`);
const unRun = unreached.filter((p) => todo.some((f) => rel(f) === p));
console.log(`\n${unreached.length} of ${files.length} files are reached by no runner but this one${only.length ? ` (${unRun.length} in this run)` : ""}; --unreached lists them`);
// import-only RUNS each file, so a long top-level test and a hung await both read "still running": reported SLOW, not a
// failure (17 real suites take > 15 s); the full run fails on timeouts and RED-BESIDE-OTHERS diagnostic reruns, and --strict-env's missing package is red in both
process.exit(by("dead").length || by("red").length || by("flaky").length || (!importOnly && by("timeout").length) ? 1 : 0);
