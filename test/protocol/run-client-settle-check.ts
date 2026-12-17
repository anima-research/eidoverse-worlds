// test/protocol/run-client-settle-check.ts — run-client settles a file on its own exit (plus a grace for output), never
// WAITING on its pipes closing (a normal close settles it at once): a test whose grandchild keeps stdout open is reported promptly, as a pass when it passed and as a
// timeout when it hung (never wedged until the gate's kill).
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { ENGINE, scratch } from "../gate/common.ts";
import { suite } from "../gate/suite.ts";
import { SUITES } from "../gate/suites.ts";
import { tryUntil } from "../gate/wait.ts";

const { ok, na, done, flaky } = suite("run-client-settle");
const root = scratch("rcsettle"), dir = path.join(root, "tests"); fs.mkdirSync(dir);
const pids = path.join(root, "grandchildren.txt"); fs.writeFileSync(pids, "");
// a grandchild in its own process group (beyond the runner's group kill) that inherits the test's stdout and stderr
const LEAF = '{ detached: true, stdio: ["ignore", "inherit", "inherit"] }';   // win32 too, to outlive the test's job: a leaf, it starts nothing, so no window
const fixture = (tail: string) => `import { spawn } from "node:child_process"; import fs from "node:fs";
const g = spawn(process.execPath, ["-e", "setTimeout(() => {}, 90000)"], ${LEAF}); g.unref();
fs.appendFileSync(${JSON.stringify(pids)}, g.pid + "\\n");
console.log("fixture ran");
${tail}
`;
fs.writeFileSync(path.join(dir, "a-holds-pipes-passes-test.ts"), fixture("process.exit(0);"));
fs.writeFileSync(path.join(dir, "b-holds-pipes-hangs-test.ts"), fixture("setInterval(() => {}, 1 << 30);"));
fs.writeFileSync(path.join(dir, "c-browser-test.ts"), `// ${"pup" + "peteer"}: the mark suites.ts reads as "launches a browser" (bot #412: the report counts it after its lane drained the queue)\nconsole.log("fixture ran"); process.exit(0);\n`);

const t0 = performance.now();
const rc = spawn(process.execPath, [path.join(ENGINE, "test/harness/run-client.ts"), "--dir", dir, "--jobs", "1", "--timeout", "3"],
  { cwd: ENGINE, env: { ...process.env, BUN_RUNTIME_TRANSPILER_CACHE_PATH: "0" }, stdio: ["ignore", "pipe", "pipe"] });
let out = ""; rc.stdout.on("data", (d) => { out += d; }); rc.stderr.on("data", (d) => { out += d; });
const finished = await new Promise<boolean>((res) => { const t = setTimeout(() => res(false), 45_000); rc.on("exit", () => { clearTimeout(t); res(true); }); });
const s = (performance.now() - t0) / 1000;
if (!finished) rc.kill("SIGKILL");
rc.stdout.destroy(); rc.stderr.destroy();
const alive = fs.readFileSync(pids, "utf8").split("\n").filter(Boolean).filter((p) => { try { process.kill(Number(p), 0); return true; } catch { return false; } });
for (const p of alive) try { process.kill(Number(p), "SIGKILL"); } catch { /* gone */ }
// win32: the timeout's tree kill (taskkill /T) also reaches the hung fixture's detached grandchild; the passing fixture's survivor still holds the pipes
const want = process.platform === "win32" ? 1 : 2;
ok(alive.length >= want, `${want === 2 ? "both grandchildren were" : "the passing fixture's grandchild was"} still alive when run-client settled (the pipes really were held)`, alive);

ok(finished, `run-client finished while both grandchildren still held the pipes (${s.toFixed(1)} s; they live 90 s)`, out.slice(-400));
ok(/^ok\s+\S*a-holds-pipes-passes-test\.ts/m.test(out), "the file that exited 0 is a pass", out.slice(-400));
ok(/^SLOW\s+\S*b-holds-pipes-hangs-test\.ts/m.test(out), "the file that hung is a timeout", out.slice(-400));
ok(/^ok\s+\S*c-browser-test\.ts \[browser, alone\]/m.test(out) && /; 1 launch a browser/.test(out), "the browser-marked file is reported [browser, alone] and counted once the lanes have drained the queue (bot #412)", out.slice(-600));
// --import-only: a file whose top-level await never resolves is a timeout, not loaded; a missing package is a red under
// --strict-env (the gate's client-tools row) and fails the run; a timeout alone doesn't (rc3 below)
const dir2 = path.join(root, "imports"); fs.mkdirSync(dir2);
fs.writeFileSync(path.join(dir2, "c-hangs-at-import-test.ts"), `await new Promise(() => {});\n`);
fs.writeFileSync(path.join(dir2, "d-missing-package-test.ts"), `import "no-such-package-zz-${Date.now()}";\n`);
const rc2 = Bun.spawnSync([process.execPath, path.join(ENGINE, "test/harness/run-client.ts"), "--dir", dir2, "--jobs", "1", "--timeout", "3", "--import-only", "--strict-env"],
  { cwd: ENGINE, env: { ...process.env, BUN_RUNTIME_TRANSPILER_CACHE_PATH: "0" }, timeout: 45_000 });
const out2 = rc2.stdout.toString() + rc2.stderr.toString();
ok(/^SLOW\s+\S*c-hangs-at-import-test\.ts/m.test(out2), "--import-only: a hung top-level await is a timeout, not loaded", out2.slice(-400));
ok(/^RED\s+\S*d-missing-package-test\.ts/m.test(out2), "--strict-env: a missing package is a red, not an env note", out2.slice(-400));
ok(rc2.exitCode === 1, "…and the import-only run exits 1 on the missing package", { code: rc2.exitCode });
// the mcpl pre-check is the same missing dependency: under --strict-env a red too (#474); RUN_CLIENT_NO_MCPL stands in for its absence
const dir4 = path.join(root, "mcpl"); fs.mkdirSync(dir4);
fs.writeFileSync(path.join(dir4, "f-mcpl-test.ts"), `import "../../mcpl/agent.ts";\n`);
const rc4 = Bun.spawnSync([process.execPath, path.join(ENGINE, "test/harness/run-client.ts"), "--dir", dir4, "--jobs", "1", "--timeout", "3", "--import-only", "--strict-env"],
  { cwd: ENGINE, env: { ...process.env, BUN_RUNTIME_TRANSPILER_CACHE_PATH: "0", RUN_CLIENT_NO_MCPL: "1" }, timeout: 45_000 });
const out4 = rc4.stdout.toString() + rc4.stderr.toString();
ok(rc4.exitCode === 1 && /^RED\s+\S*f-mcpl-test\.ts/m.test(out4), "--strict-env: missing mcpl/node_modules is a red too, and fails the run", { code: rc4.exitCode, out: out4.slice(-400) });
// --import-only: a file that loaded but whose stubs never applied (test/harness/stub.ts verifyStubs prints FAIL and exits 1)
// is dead at import, not loaded (bot #333 r2 157)
const dir5 = path.join(root, "deadstub"); fs.mkdirSync(dir5);
fs.writeFileSync(path.join(dir5, "f-dead-stub-test.ts"), `console.log("FAIL stub never applied: /x\\.js$/ (registered at here); its module moved or the import is gone"); process.exitCode = 1;\n`);
const rc5 = Bun.spawnSync([process.execPath, path.join(ENGINE, "test/harness/run-client.ts"), "--dir", dir5, "--jobs", "1", "--timeout", "10", "--import-only", "--strict-env"],
  { cwd: ENGINE, env: { ...process.env, BUN_RUNTIME_TRANSPILER_CACHE_PATH: "0" }, timeout: 45_000 });
const out5 = rc5.stdout.toString() + rc5.stderr.toString();
ok(/^DEAD\s+\S*f-dead-stub-test\.ts/m.test(out5) && rc5.exitCode === 1, "--import-only: a stub that never applied is dead at import and fails the run, not loaded", { code: rc5.exitCode, out: out5.slice(-300) });
const dir3 = path.join(root, "slowonly"); fs.mkdirSync(dir3);
fs.writeFileSync(path.join(dir3, "e-slow-test.ts"), `await new Promise(() => {});\n`);
const rc3 = Bun.spawnSync([process.execPath, path.join(ENGINE, "test/harness/run-client.ts"), "--dir", dir3, "--jobs", "1", "--timeout", "3", "--import-only", "--strict-env"],
  { cwd: ENGINE, env: { ...process.env, BUN_RUNTIME_TRANSPILER_CACHE_PATH: "0" }, timeout: 45_000 });
ok(rc3.exitCode === 0 && /^SLOW\s+\S*e-slow-test\.ts/m.test(rc3.stdout.toString()), "--import-only: a file still running is reported SLOW but doesn't fail the run (it can't tell a long test from a hang)", { code: rc3.exitCode });
// --import-only: an uncaught TypeError before the first check (an incomplete stub's missing function) is dead, not loaded;
// a file that ran its checks and exited 1 is a red for the full run, still loaded here (#333 backlog G4-223)
const dir6 = path.join(root, "toperr"); fs.mkdirSync(dir6);
fs.writeFileSync(path.join(dir6, "g-top-typeerror-test.ts"), `const stubbed: any = {};\nstubbed.notExported();\n`);
// …and throws a TypeError after its first check line: the crash comes too late to be an import failure
fs.writeFileSync(path.join(dir6, "h-red-checks-test.ts"), `console.log("  ✗ a row that failed");\nconst late: any = {};\nlate.notExported();\n`);
const rc6 = Bun.spawnSync([process.execPath, path.join(ENGINE, "test/harness/run-client.ts"), "--dir", dir6, "--jobs", "1", "--timeout", "10", "--import-only", "--strict-env"],
  { cwd: ENGINE, env: { ...process.env, BUN_RUNTIME_TRANSPILER_CACHE_PATH: "0" }, timeout: 45_000 });
const out6 = rc6.stdout.toString() + rc6.stderr.toString();
ok(/^DEAD\s+\S*g-top-typeerror-test\.ts\s+—\s+TypeError/m.test(out6) && rc6.exitCode === 1, "--import-only: a top-level uncaught TypeError is dead at import and fails the run", { code: rc6.exitCode, out: out6.slice(-400) });
ok(/^ok\s+\S*h-red-checks-test\.ts/m.test(out6), "--import-only: …while a file that ran a check and then threw a TypeError still loaded", out6.slice(-400));
// the full run: a bun:test file (test() blocks) runs under `bun test`, as the gate's harness/bun-runner.ts runs it; `bun <file>`
// refuses test() outside the runner, so a passing file read red (#333 backlog G4-112)
const dir7 = path.join(root, "buntest"); fs.mkdirSync(dir7);
fs.writeFileSync(path.join(dir7, "i-buntest-passes-test.ts"), `import { test, expect } from "bun:test";\ntest("one", () => { expect(1).toBe(1); });\n`);
fs.writeFileSync(path.join(dir7, "j-buntest-fails-test.ts"), `import { test, expect } from "bun:test";\ntest("one", () => { expect(1).toBe(2); });\n`);
const rc7 = Bun.spawnSync([process.execPath, path.join(ENGINE, "test/harness/run-client.ts"), "--dir", dir7, "--jobs", "1", "--timeout", "20"],
  { cwd: ENGINE, env: { ...process.env, BUN_RUNTIME_TRANSPILER_CACHE_PATH: "0" }, timeout: 60_000 });
const out7 = rc7.stdout.toString() + rc7.stderr.toString();
ok(/^ok\s+\S*i-buntest-passes-test\.ts/m.test(out7), "full run: a passing bun:test file is a pass", out7.slice(-500));
// …red because its test failed, not because `bun test` found no file to run ("had no matches" exits 1 too: windows-latest, #375)
ok(/^RED\s+\S*j-buntest-fails-test\.ts/m.test(out7) && /Ran 1 test across 1 file/.test(out7) && rc7.exitCode === 1, "full run: …and a failing one is red, its test having run", { code: rc7.exitCode, out: out7.slice(-300) });
// a bun:test file is one that imports test/it/describe from bun:test, under any alias, called any way (test.skip,
// test.each), not only a bare `test(` at a line's start (review #375 5)
const dir9 = path.join(root, "buntest-forms"); fs.mkdirSync(dir9);
fs.writeFileSync(path.join(dir9, "m-buntest-modifiers-test.ts"), `import { test, expect } from "bun:test";\ntest.skip("later", () => {});\ntest.each([1])("one %d", (n) => { expect(n).toBe(1); });\n`);
fs.writeFileSync(path.join(dir9, "n-buntest-alias-test.ts"), `import { test as check, expect } from "bun:test";\ncheck("one", () => { expect(1).toBe(1); });\n`);
const rc9 = Bun.spawnSync([process.execPath, path.join(ENGINE, "test/harness/run-client.ts"), "--dir", dir9, "--jobs", "1", "--timeout", "20"],
  { cwd: ENGINE, env: { ...process.env, BUN_RUNTIME_TRANSPILER_CACHE_PATH: "0" }, timeout: 60_000 });
const out9 = rc9.stdout.toString() + rc9.stderr.toString();
ok(/^ok\s+\S*m-buntest-modifiers-test\.ts/m.test(out9) && /^ok\s+\S*n-buntest-alias-test\.ts/m.test(out9) && rc9.exitCode === 0, "full run: a bun:test file that calls test.skip/test.each, or imports test under another name, runs under `bun test` and passes", { code: rc9.exitCode, out: out9.slice(-500) });
// the full run: an exit-2 reason ("no chrome") split by a chunk of the other pipe is still read whole, on its own pipe
// (bot #389 1). Timed as row t below: the runner has read "no chr" before the stderr line arrives
const dir11 = path.join(root, "env-split"); fs.mkdirSync(dir11);
fs.writeFileSync(path.join(dir11, "u-env-split-test.ts"), `import fs from "node:fs";\nfs.writeSync(1, "skipped: no chr");\nsetTimeout(() => {\n  fs.writeSync(2, "a line on the other pipe\\n");\n  setTimeout(() => { fs.writeSync(1, "ome here\\n"); process.exit(2); }, 400);\n}, 400);\n`);
const rc11 = Bun.spawnSync([process.execPath, path.join(ENGINE, "test/harness/run-client.ts"), "--dir", dir11, "--jobs", "1", "--timeout", "10"],
  { cwd: ENGINE, env: { ...process.env, BUN_RUNTIME_TRANSPILER_CACHE_PATH: "0" }, timeout: 60_000 });
const out11 = rc11.stdout.toString() + rc11.stderr.toString();
ok(/^ENV\s+\S*u-env-split-test\.ts\s+—\s+skipped: no chrome here$/m.test(out11), "full run: an exit-2 browser reason split by the other pipe's chunk is still env, not red, and its reason is the whole line", out11.split("\n").find((l) => l.includes("u-env-split-test.ts")) ?? out11.slice(-500));
// --import-only: a bun:test file that throws a TypeError at its top level is dead, as a script is; `bun test` prints no
// "Bun v…" crash trailer but "# Unhandled error between tests" with no test run (review #375 2). One whose TypeError
// is inside a test ran its tests: it loaded. And a check line that reaches the runner after the crash text (two pipes'
// chunks arrive in either order; a line printed on exit stands in for that here) means the file ran: loaded (review #375 7).
const dir10 = path.join(root, "toperr-forms"); fs.mkdirSync(dir10);
fs.writeFileSync(path.join(dir10, "o-buntest-toperr-test.ts"), `import { test, expect } from "bun:test";\nconst stubbed: any = {};\nstubbed.notExported();\ntest("one", () => { expect(1).toBe(1); });\n`);
fs.writeFileSync(path.join(dir10, "p-buntest-intest-err-test.ts"), `import { test } from "bun:test";\ntest("one", () => { const late: any = {}; late.notExported(); });\n`);
// (an exit handler prints it after the crash text: a grandchild's late line died with its parent on Windows, round 3)
fs.writeFileSync(path.join(dir10, "q-check-after-crash-test.ts"), `process.on("exit", () => { console.log("  ✓ a row that ran"); });\nconst late: any = {};\nlate.notExported();\n`);
// a check printed by harness.ts mkCheck, which puts a colour code between its indent and its mark, then a TypeError:
// that file ran its check, so it loaded (Rookery #375: the rule read only plain marks)
fs.writeFileSync(path.join(dir10, "r-coloured-check-test.ts"), `import { mkCheck } from ${JSON.stringify(new URL("../harness/harness.ts", import.meta.url).href)};\nmkCheck().check("a row that ran", true);\nconst late: any = {};\nlate.notExported();\n`);
// …and a file whose rows print "PASS …" (look-test, structure-route-test and about ten more), then throws (cold read #375)
fs.writeFileSync(path.join(dir10, "s-pass-row-test.ts"), `console.log("  PASS a row that ran");\nconsole.log("PASS: another");\nconst late: any = {};\nlate.notExported();\n`);
// …and a check line that lands inside a line of the other pipe, as bun's GitHub annotation of a crash ("::error file=…",
// written to stderr in pieces) took q's "✓" on windows-latest: the line rules read each pipe on its own. Synchronous
// writes 400 ms apart, so the runner has read the open stderr line before the check line arrives. A clock, as the
// other pipe's reads can't be observed from the fixture: a slow runner only merges them whole (the row can then miss
// the old rule, never fail the new one)
fs.writeFileSync(path.join(dir10, "t-check-mid-line-test.ts"), `import fs from "node:fs";\nfs.writeSync(2, "::error file=");\nsetTimeout(() => {\n  fs.writeSync(1, "  ✓ a row that ran\\n");\n  setTimeout(() => { fs.writeSync(2, "t-check-mid-line-test.ts::the rest of the line\\n"); const late: any = {}; late.notExported(); }, 400);\n}, 400);\n`);
const rc10 = Bun.spawnSync([process.execPath, path.join(ENGINE, "test/harness/run-client.ts"), "--dir", dir10, "--jobs", "1", "--timeout", "10", "--import-only", "--strict-env"],
  { cwd: ENGINE, env: { ...process.env, BUN_RUNTIME_TRANSPILER_CACHE_PATH: "0" }, timeout: 60_000 });
const out10 = rc10.stdout.toString() + rc10.stderr.toString();
const resultOf = (f: string) => out10.split("\n").find((l) => l.includes(f)) ?? out10.slice(-500);   // a row's evidence: its file's own line
ok(/^DEAD\s+\S*o-buntest-toperr-test\.ts\s+—\s+TypeError/m.test(out10) && rc10.exitCode === 1, "--import-only: a bun:test file's top-level TypeError is dead at import too", { code: rc10.exitCode, out: out10.slice(-500) });
ok(/^ok\s+\S*p-buntest-intest-err-test\.ts/m.test(out10), "--import-only: …while one whose TypeError is inside a test loaded", out10.slice(-500));
ok(/^ok\s+\S*q-check-after-crash-test\.ts/m.test(out10), "--import-only: a check line anywhere in the output means the file ran, whichever pipe's chunk came first", resultOf("q-check-after-crash-test.ts"));
ok(/^ok\s+\S*r-coloured-check-test\.ts/m.test(out10), "--import-only: …a coloured check mark too (mkCheck's): the file ran, then threw, and loaded", resultOf("r-coloured-check-test.ts"));
ok(/^ok\s+\S*s-pass-row-test\.ts/m.test(out10), "--import-only: …and a PASS row: the file ran, then threw, and loaded", resultOf("s-pass-row-test.ts"));
ok(/^ok\s+\S*t-check-mid-line-test\.ts/m.test(out10), "--import-only: …and a check line that landed inside the other pipe's line: each pipe is read on its own", resultOf("t-check-mid-line-test.ts"));
// a test file on another Windows drive than the checkout (windows-latest: the checkout on D:, the scratch on C:):
// relative() is then absolute and `./C:/…` a name filter matching nothing, so it runs from its own folder (review #375 1)
{ const { bunTestCall } = (await import("../gate/suites.ts")) as any;
  const got = typeof bunTestCall === "function" ? { other: bunTestCall("D:\\a\\repo", "C:\\Users\\t\\x-test.ts", path.win32), same: bunTestCall("D:\\a\\repo", "D:\\a\\repo\\test\\y-test.ts", path.win32), posix: bunTestCall("/r", "/r/test/z-test.ts", path.posix) } : null;
  ok(!!got && JSON.stringify(got) === JSON.stringify({ other: { cwd: "C:\\Users\\t", arg: "./x-test.ts" }, same: { cwd: "D:\\a\\repo", arg: "./test/y-test.ts" }, posix: { cwd: "/r", arg: "./test/z-test.ts" } }),
    "a bun:test file runs as a ./ path bun reads as a file: from the checkout, or from its own folder when it is on another drive (win32 paths)", got); }
// --skip-suites: a row's runner file argument (bun-runner.ts test/server/screenshots-test.ts) is the gate's too, so
// client-tools skips it rather than running its tests a second time (cold review of hep/pkg-test-infra F1)
const argRows = SUITES.flatMap(([n, f]) => f.split(" ").slice(1).filter((a) => /\.(?:ts|mjs|js)$/.test(a)).map((a) => [n, a] as const));
ok(argRows.length > 0, "some gate row passes its runner a test file (else this check has no subject)", argRows);
for (const [n, a] of argRows) {
  const rc8 = Bun.spawnSync([process.execPath, path.join(ENGINE, "test/harness/run-client.ts"), "--import-only", "--skip-suites", "--strict-env", path.basename(a).replace(/\.\w+$/, "")],
    { cwd: ENGINE, env: { ...process.env, BUN_RUNTIME_TRANSPILER_CACHE_PATH: "0" }, timeout: 45_000 });
  const out8 = rc8.stdout.toString() + rc8.stderr.toString();
  ok(new RegExp(`^skip\\s+\\S*${path.basename(a).replace(/[.]/g, "\\.")}\\s+—\\s+the gate runs it in full as ${n}$`, "m").test(out8) && /^\s*loaded: 0$/m.test(out8), `--skip-suites: ${a}, the ${n} row's runner argument, is skipped as gated, not loaded again`, out8.slice(-400));
}
// at-exit (bot #387 1): a Ctrl+C while a file is in its output grace (it exited; a member of its group still holds the
// pipes) still kills that member on POSIX. The group outlives its leader there, so the exited-child filter is Windows-only.
// The SIGINT must land before run-client settles the file (settling kills the group too): a try where the file's result
// was already printed proves nothing, and is tried again.
if (process.platform === "win32") na("run-client's Ctrl+C in a file's output grace kills its group's member", "a signal to a Windows process ends it without running its handler; PG24 covers the Windows at-exit kill");
else {
  let res: { member: number | null; alive: boolean; inWindow: boolean } = { member: null, alive: false, inWindow: false }, tries = 0;
  while (tries++ < 3) {
    const d = path.join(root, `atexit-${tries}`), info = path.join(root, `atexit-${tries}.json`); fs.mkdirSync(d);
    fs.writeFileSync(path.join(d, "g-exits-member-holds-test.ts"), `import { spawn } from "node:child_process"; import fs from "node:fs";
const m = spawn(process.execPath, ["-e", "setTimeout(() => {}, 60000)"], { stdio: ["ignore", "inherit", "inherit"] }); m.unref();
fs.writeFileSync(${JSON.stringify(info)} + ".tmp", JSON.stringify({ test: process.pid, member: m.pid })); fs.renameSync(${JSON.stringify(info)} + ".tmp", ${JSON.stringify(info)});
process.exit(0);
`);
    const r = spawn(process.execPath, [path.join(ENGINE, "test/harness/run-client.ts"), "--dir", d, "--jobs", "1", "--timeout", "30"],
      { cwd: ENGINE, env: { ...process.env, BUN_RUNTIME_TRANSPILER_CACHE_PATH: "0" }, stdio: ["ignore", "pipe", "pipe"] });
    let o = ""; r.stdout.on("data", (x) => { o += x; }); r.stderr.on("data", (x) => { o += x; });
    const exited = new Promise<void>((go) => r.on("exit", () => go()));
    const live = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };
    let pp: { test: number; member: number } | null = null;
    await tryUntil("the file has exited and its member holds the pipes", () => { if (!pp && fs.existsSync(info)) pp = JSON.parse(fs.readFileSync(info, "utf8")); return !!pp && !live(pp.test); }, { ms: 20_000, step: 20 });
    const inWindow = !/g-exits-member-holds-test\.ts/.test(o);   // run-client hasn't settled (and reported) the file yet
    r.kill("SIGINT"); await exited;
    let alive = !!pp && live(pp.member); if (alive) await tryUntil("the member is gone", () => !(alive = live(pp!.member)), { ms: 3000, step: 50 });
    if (pp && alive) try { process.kill(pp.member, "SIGKILL"); } catch { /* gone */ }   // a red run leaves nothing behind
    res = { member: pp?.member ?? null, alive, inWindow };
    if (inWindow) break;
  }
  if (res.inWindow && tries > 1) flaky("at-exit", "run-client settled before SIGINT", tries);
  ok(res.inWindow && !!res.member && !res.alive, "run-client's Ctrl+C in a file's output grace kills its group's member: the leader had exited, the member still held the pipes (POSIX)", { ...res, tries });
}
{ // B-109 Ruling 7: a file that fails beside others and passes on run-client's lone diagnostic re-run is reported RED-BESIDE-OTHERS and STILL exits 1
  const fd = path.join(root, "flaky-exit"), marker = path.join(root, "flaky-once.flag"); fs.mkdirSync(fd);
  fs.writeFileSync(path.join(fd, "flaky-once-test.ts"), `import fs from "node:fs"; const f = ${JSON.stringify(marker)}; if (!fs.existsSync(f)) { fs.writeFileSync(f, "1"); process.exit(1); } console.log("ok alone"); process.exit(0);\n`);
  const rf = Bun.spawnSync([process.execPath, path.join(ENGINE, "test/harness/run-client.ts"), "--dir", fd, "--jobs", "2", "--timeout", "15"],
    { cwd: ENGINE, env: { ...process.env, BUN_RUNTIME_TRANSPILER_CACHE_PATH: "0" }, timeout: 30_000 });
  const outf = rf.stdout.toString() + rf.stderr.toString();
  ok(rf.exitCode === 1 && /^RED-BESIDE-OTHERS \S*flaky-once-test\.ts: red beside others .*, 2 attempts$/m.test(outf) && /red only beside others \(pass alone\): 1/.test(outf),
    "run-client's diagnostic lone re-run prints RED-BESIDE-OTHERS and still exits 1 (never hides a parallel failure behind exit 0)", { exitCode: rf.exitCode, out: outf.slice(-500) });
}
{ // A-98: exit-2 env reason picks the last matching whole line on its pipe, and stderr wins a tie over stdout
  const ed = path.join(root, "env-last"); fs.mkdirSync(ed);
  fs.writeFileSync(path.join(ed, "env-last-line-test.ts"), `console.log("probing chromium setup...");\nconsole.log("skip: no webgpu adapter on this host");\nprocess.exit(2);\n`);
  fs.writeFileSync(path.join(ed, "env-stderr-tie-test.ts"), `console.error("stderr: no browser installed");\nconsole.log("stdout: chromium banner");\nprocess.exit(2);\n`);
  const re = Bun.spawnSync([process.execPath, path.join(ENGINE, "test/harness/run-client.ts"), "--dir", ed, "--jobs", "2", "--timeout", "15"],
    { cwd: ENGINE, env: { ...process.env, BUN_RUNTIME_TRANSPILER_CACHE_PATH: "0" }, timeout: 60_000 });
  const oute = re.stdout.toString() + re.stderr.toString();
  ok(re.exitCode === 0
    && /^ENV\s+\S*env-last-line-test\.ts\s+—\s+skip: no webgpu adapter on this host$/m.test(oute)
    && /^ENV\s+\S*env-stderr-tie-test\.ts\s+—\s+stderr: no browser installed$/m.test(oute),
    "exit-2 env reason picks the last matching whole line on its pipe, and stderr wins a tie over stdout (A-98)", oute.slice(-500));
}
done();
