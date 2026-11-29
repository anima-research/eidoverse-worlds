// The gate finds and kills a suite's processes on Linux, macOS and Windows (review #260, rereview blocker 2;
// server/procgroup.ts, under the gate's name test/gate/procgroup.ts).
// PG1 runs for real on whatever OS this is. PG2 checks the macOS path (ps) agrees with what the OS reports, on any POSIX
// host (on macOS the OS's table IS ps, so there it's no independent proof). PG3/PG4 prove the Windows path's parsing and tree walk on fixed tables, including an orphan whose
// parent already exited (Windows keeps the dead parent's id on the child). PG5–PG12, PG14, PG16 and PG17: zombies, the async
// table and kill, and the Windows sweep after a root exited. PG13, PG15 and PG18–PG22 are the gate's own habits: a FAIL's
// evidence kept, leftover files set aside, sibling builds, the output cut, OPTIONAL rows, the preflight. PG23: deploy retries.
// PG24: a runner's at-exit kill ends its suite's whole tree.
//   bun test/protocol/procgroup-check.ts
import { spawn, spawnSync } from "node:child_process";
import { processTable, parsePsTable, parseWinTable, suiteMembers, killSuite } from "../gate/procgroup.ts";
import * as PG from "../gate/procgroup.ts";
import { tryUntil } from "../gate/wait.ts";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
const { check, na, done } = suite("procgroup-check", { cap: Infinity });
import { suite } from "../gate/suite.ts";
const win = process.platform === "win32";

// PG1: a suite's child that starts a grandchild, spawned as run-client and run.ts spawn one (detached on POSIX only: on Windows
// a detached child has no console and the grandchild opened a window); both are found, then both are gone after killSuite
{
  const script = "const {spawn}=require('node:child_process'); spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{stdio:'ignore'}); setInterval(()=>{},1000);";
  const child = spawn(process.execPath, ["-e", script], { detached: !win, windowsHide: true, stdio: "ignore" });
  await tryUntil("the suite's process and the one it starts are both running", () => suiteMembers(child.pid!).length >= 2, { ms: 7500 });
  const before = suiteMembers(child.pid!);
  killSuite(child.pid!, "SIGKILL");
  let after = suiteMembers(child.pid!); await tryUntil("none of the suite's processes is left", () => !(after = suiteMembers(child.pid!)).length, { ms: 3000, step: 150 });
  check(`PG1 (${process.platform}) a suite's process and the one it started are both found (${before.length}), and none is left after the kill`, before.length >= 2 && after.length === 0, { before, after });
}

// PG2: on POSIX, the ps reading (the macOS path) agrees with the OS's own table for a live group
if (!win && spawnSync("ps", ["-A", "-o", "pid="]).status === 0) {
  const child = spawn(process.execPath, ["-e", "setInterval(()=>{},1000)"], { detached: true, stdio: "ignore" });   // POSIX only (the block's !win)
  await tryUntil("the child is in the OS's table", () => suiteMembers(child.pid!, processTable(process.platform), process.platform).length >= 1, { ms: 4000 });
  const viaOs = suiteMembers(child.pid!, processTable(process.platform), process.platform).sort();
  const viaPs = suiteMembers(child.pid!, parsePsTable(spawnSync("ps", ["-A", "-o", "pid=,pgid=,ppid=,stat="], { encoding: "utf8" }).stdout), "darwin").sort();
  killSuite(child.pid!, "SIGKILL");
  check("PG2 the macOS reading (ps -A -o pid,pgid,ppid,stat) finds the same group members as this OS's own table", viaPs.length >= 1 && JSON.stringify(viaPs) === JSON.stringify(viaOs), { viaOs, viaPs });
} else na("PG2 the macOS reading (ps -A -o pid,pgid,ppid,stat)", "the POSIX ps path is not this OS's; PG3/PG4 cover Windows");

// PG3: the Windows table parses CRLF output from Win32_Process
const W = parseWinTable("100 4\r\n200 100\r\n300 200\r\n400 999\r\n\r\n");
check("PG3 the Windows process table parses (pid, parent) rows from CRLF output", W.length === 4 && W[2].pid === 300 && W[2].ppid === 200, W);

// PG4: the Windows tree walk finds children and grandchildren, keeps orphans of a root that already exited, and nothing else
{
  const live = suiteMembers(100, W, "win32").sort((a, b) => a - b);
  const orphaned = suiteMembers(100, W.filter((r) => r.pid !== 100), "win32").sort((a, b) => a - b);
  check("PG4 on Windows a suite is the tree under its root: root, child, grandchild — and after the root exits its orphans still count; an unrelated process never does",
    JSON.stringify(live) === "[100,200,300]" && JSON.stringify(orphaned) === "[200,300]", { live, orphaned });
}

// PG5: the POSIX ps parse skips zombies (their group id stays, but they hold nothing)
check("PG5 a zombie in the group is not counted as left running", suiteMembers(7, parsePsTable(" 7 7 1 S\n 8 7 7 Z+\n 9 7 7 R\n 10 10 1 S\n"), "darwin").join() === "7,9");

// PG6: the Windows table, asked asynchronously, gives up within its bound when the query never answers, and the event loop runs
// meanwhile (a synchronous WMI query in the kill path freezes the gate past every timeout it has)
{
  let ticks = 0; const tick = setInterval(() => ticks++, 50);
  const t0 = Date.now(); const hung = await (PG as any).processTableAsync?.("win32", { ms: 600, query: () => new Promise(() => {}) });
  const took = Date.now() - t0; clearInterval(tick);
  check("PG6 the async Windows table gives up within its bound on a query that never answers (an empty table, not a hang), and the gate's loop keeps ticking meanwhile",
    Array.isArray(hung) && hung.length === 0 && took < 1500 && ticks >= 5, { hung, took, ticks });
}

// PG7: the async kill ends a suite and the process it started, on this OS, without blocking
{
  const script = "const {spawn}=require('node:child_process'); spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{stdio:'ignore'}); setInterval(()=>{},1000);";
  const child = spawn(process.execPath, ["-e", script], { detached: !win, windowsHide: true, stdio: "ignore" });
  await tryUntil("the suite's process and the one it starts are both running", async () => ((await (PG as any).suiteMembersAsync?.(child.pid!)) ?? []).length >= 2, { ms: 7500 });
  const before = await (PG as any).suiteMembersAsync?.(child.pid!) ?? [];
  await (PG as any).killSuiteAsync?.(child.pid!, "SIGKILL");
  let after = await (PG as any).suiteMembersAsync?.(child.pid!) ?? ["none"]; if (after.length) await tryUntil("none of the suite's processes is left", async () => !(after = await (PG as any).suiteMembersAsync(child.pid!)).length, { ms: 3000, step: 150 });
  if (after.length) killSuite(child.pid!, "SIGKILL");
  check(`PG7 (${process.platform}) the async kill ends a suite's process and the one it started`, before.length >= 2 && after.length === 0, { before, after });
}

// PG8: the gate's kill path is asynchronous end to end: run.ts never calls the synchronous killSuite or suiteMembers
{
  const run = fs.readFileSync(new URL("../gate/run.ts", import.meta.url), "utf8");
  const sync = run.split("\n").map((l, i) => [i + 1, l] as const).filter(([, l]) => /\b(killSuite|suiteMembers)\(/.test(l) && !/^\s*\/\//.test(l)).map(([n, l]) => `${n}: ${l.trim().slice(0, 90)}`);
  check("PG8 run.ts's kill path never blocks: no synchronous killSuite/suiteMembers call, and a suite that won't die is left behind after a bound (a watchdog), not waited on forever",
    sync.length === 0 && /killSuiteAsync/.test(run) && /suiteMembersAsync/.test(run) && /wouldn't die/.test(run), { sync });
}

// PG9–PG12, PG14: the gate sweeps every suite's tree AFTER the suite
// exited, and Windows reuses process ids, so a tree kill aimed at the dead root's id can land on whoever holds it now.
{
  const plan = (PG as any).winKillPlan as undefined | ((root: number, t: { pid: number; ppid: number; pgid: number; zombie: boolean }[], exited: boolean) => number[]);
  const T = parseWinTable("4 0\r\n50 4\r\n100 50\r\n200 100\r\n300 200\r\n");          // 100 (the root) is alive, with 200 → 300 under it
  const reused = parseWinTable("4 0\r\n50 4\r\n100 50\r\n777 100\r\n");                  // the root exited; 100 now belongs to someone else, with 777 under it
  const gone = parseWinTable("4 0\r\n50 4\r\n200 100\r\n300 200\r\n");                   // the root exited and its id is free; 200 → 300 are its orphans
  check("PG9 a live suite's tree is killed children first, the root last", !!plan && JSON.stringify(plan(100, T, false)) === JSON.stringify([300, 200, 100]), plan && plan(100, T, false));
  check("PG10 after the suite exited, an id that's in the table again is someone else's: nothing is killed", !!plan && plan(100, reused, true).length === 0, plan && plan(100, reused, true));
  check("PG11 after the suite exited, its orphans are killed and the dead root's id never is", !!plan && JSON.stringify(plan(100, gone, true)) === JSON.stringify([300, 200]), plan && plan(100, gone, true));
  // PG14: the gate (900) was started by a shell (60)
  // whose own parent id is 100 — a long-dead process's number, now the dead suite root's too. 60 → 900 → 950 look like
  // 100's orphans; the gate and its shell must never be in the plan, and neither must anything below them
  const stale = parseWinTable("4 0\r\n60 100\r\n900 60\r\n950 900\r\n200 100\r\n");
  const plan14 = plan && (plan as any)(100, stale, true, 900);
  check("PG14 an exited root's sweep never kills the gate, its shell, or anything under them (a reused id as a stale parent)",
    !!plan14 && JSON.stringify(plan14) === JSON.stringify([200]), plan14);
  const pg = fs.readFileSync(new URL("../../server/procgroup.ts", import.meta.url), "utf8"), rs = fs.readFileSync(new URL("../gate/run.ts", import.meta.url), "utf8");
  const kc = pg.slice(pg.indexOf("export function killChild")), kcBody = kc.slice(0, kc.indexOf("\n}") + 2);
  check("PG12 the sweep after a suite exits says so (exited), and killChild never blocks or kills an exited child",
    /killGroup\(child\.pid, "SIGKILL", \{ exited: \(\) => !stuck \|\| gone\(\) \}\)/.test(rs) && !/killSuite\(/.test(kcBody) && /exitCode/.test(kcBody), kcBody);
}

{ // a table that never answers falls back to the running root's tree (taskkill /T), and to nothing once it exited
  const calls: string[][] = [], never = () => new Promise<string | null>(() => {}), rec = async (a: string[]) => { calls.push(a); };
  await (PG as any).killSuiteAsync(100, "SIGKILL", "win32", { exited: false, ms: 300, query: never, taskkill: rec }); const live = calls.splice(0);
  await (PG as any).killSuiteAsync(100, "SIGKILL", "win32", { exited: true, ms: 300, query: never, taskkill: rec }); const dead = calls.splice(0);
  check("PG17 the Windows table timing out kills the still-running root's tree (taskkill /PID root /T /F); an exited root's id is left alone",
    JSON.stringify(live) === JSON.stringify([["/PID", "100", "/T", "/F"]]) && dead.length === 0, { live, dead });
}
{ // --siblings rebuilds a dist/ made at another commit, and preflight reads the build's own commit, not dist/'s presence
  const siblingBuiltAt = (await import("../gate/common.ts") as any).siblingBuiltAt ?? (() => "no helper"); const at = fs.mkdtempSync(path.join(os.tmpdir(), "pg14-")), pin = "e17f773a9247c41d5c872d760aac7f243748d134";
  fs.mkdirSync(path.join(at, "dist")); const bare = siblingBuiltAt(at);
  fs.writeFileSync(path.join(at, "dist", ".built-at"), "0000000000000000000000000000000000000000\n"); const other = siblingBuiltAt(at);
  fs.writeFileSync(path.join(at, "dist", ".built-at"), pin + "\n"); const same = siblingBuiltAt(at); fs.rmSync(at, { recursive: true, force: true });
  const rs = fs.readFileSync(new URL("../gate/run.ts", import.meta.url), "utf8");
  check("PG18 a sibling's dist/ counts as built only at the pin (dist/.built-at): none or another commit's is rebuilt by --siblings, and preflight refuses a consumer's node_modules copy built elsewhere",
    bare === null && other !== pin && same === pin && /if \(build && siblingBuiltAt\(at\) !== commit\)/.test(rs) && /\.built-at"\), commit/.test(rs) && /const builtCopy = \(c: [^)]*\) => siblingBuiltAt\(path\.join\(ENGINE, c\.pkg, "node_modules", c\.name\)\)/.test(rs) && /else if \(c\.build && builtCopy\(c\) !== c\.commit\)/.test(rs), { bare, other, same });
}
{ let answered = false, readAfter: boolean | null = null;
  await (PG as any).killSuiteAsync(100, "SIGKILL", "win32", { exited: () => { readAfter = answered; return true; }, query: async () => { answered = true; return "4 0\r\n50 4\r\n100 50\r\n777 100\r\n"; } });
  const src = (f: string) => fs.readFileSync(new URL(f, import.meta.url), "utf8");
  const pg = src("../../server/procgroup.ts"), rs = src("../gate/run.ts"), rc = src("../harness/run-client.ts");
  const kc = pg.slice(pg.indexOf("export function killChild")), kcBody = kc.slice(0, kc.indexOf("\n}") + 2);
  const live = {
    killChild: /exited: \(\) => p\.exitCode != null \|\| p\.signalCode != null/.test(kcBody),
    gate: /const gone = \(\) => child\.exitCode != null \|\| child\.signalCode != null/.test(rs) && (rs.match(/killGroup\(child\.pid!?, "SIG(?:TERM|KILL)", \{ exited: (?:gone|\(\) => !stuck \|\| gone\(\)) \}\)/g) ?? []).length === 3,
    client: /const gone = \(\) => ch\.exitCode != null \|\| ch\.signalCode != null/.test(rc) && /"SIGTERM", process\.platform, \{ exited: gone \}/.test(rc) && /\(exited: boolean \| \(\(\) => boolean\) = gone\)/.test(rc),
  };
  check("PG16 a Windows sweep reads whether its suite has exited once the process table has answered, and each caller hands it a reading of its own child (killChild, the gate's three sweeps, run-client's two)",
    readAfter === true && Object.values(live).every(Boolean), { readAfter, live }); }

// PG13: the gate keeps what a failed check SAW, not only its name;
// a verdict the output cut dropped keeps only its own line (outputKeeper, PG19)
{ const { failLines } = await import("../gate/suites.ts");
  const out = ["ok   A1 fine", "FAIL I2   a whole request", '       {"said":true,"ms":1400}', "ok   I3 next", "  \u2717 HIS1 history", "    History\u2715 reading the log", "[x] 1 passed, 2 failed"];
  const kept = failLines(out);
  check("PG13 the gate keeps the evidence line under each FAIL / \u2717 (and not the next ok row or the tally)",
    kept.length === 4 && kept[1].includes('"ms":1400') && kept[3].includes("reading the log") && !kept.some((l) => /^ok|passed,/.test(l.trim())), kept); }

{ const { setAside } = (await import("../gate/suites.ts")) as any;
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pg15-")), root = path.join(tmp, "checkout"), base = path.join(tmp, "residue");
  fs.mkdirSync(path.join(root, "client"), { recursive: true });
  for (const [f, s] of [["a.txt", "one"], ["client/b.txt", "two"], ["client/c.txt", "three"]]) fs.writeFileSync(path.join(root, f), s);
  const fd = fs.openSync(path.join(root, "a.txt"), "a");
  const r = typeof setAside === "function" ? setAside(root, ["a.txt", "client/b.txt", "gone.txt"], base, "suite-") : null;
  fs.writeSync(fd, " and more"); fs.closeSync(fd);
  fs.writeFileSync(path.join(tmp, "a-file"), "");
  const r2 = typeof setAside === "function" ? setAside(root, ["client/c.txt"], path.join(tmp, "a-file", "residue"), "suite-") : null;
  const read = (d: string, f: string) => { try { return fs.readFileSync(path.join(d, f), "utf8"); } catch { return null; } };
  const a = r?.moved?.includes("a.txt") ? read(r.dir, "a.txt") : read(root, "a.txt");
  check("PG15 a suite's leftover files are moved out of the checkout by rename, each keeping its path and what's written to it later; one that can't be moved stays and is named, and one already gone is in neither list",
    !!r && a === "one and more" && read(r.dir, "client/b.txt") === "two" && read(root, "client/b.txt") === null && !r.moved.includes("gone.txt") && !r.failed.includes("gone.txt")
      && !!r2 && r2.moved.length === 0 && JSON.stringify(r2.failed) === '["client/c.txt"]' && read(root, "client/c.txt") === "three",
    { r, r2, a });
  fs.rmSync(tmp, { recursive: true, force: true }); }

{ // a suite's early FAIL / SKIP survives the output cut; the gate reads them from the kept lines
  const { outputKeeper, failLines } = (await import("../gate/suites.ts")) as any; const k = typeof outputKeeper === "function" ? outputKeeper(4000, 2000) : null;
  k?.add("ok   A1 fine\nFAIL B2 early red\n       {\"saw\":1}\nSKIP C3 not here\n"); for (let i = 0; i < 400; i++) k?.add("ok   filler row ".padEnd(40, "x") + "\n");
  const lines: string[] = k?.lines() ?? [];
  check("PG19 the gate's output keeper drops the middle, never a FAIL or SKIP line: an early red is still in the lines the gate greps and in its evidence",
    !!k && k.out.length <= 4000 && !k.out.includes("B2 early red") && lines.some((l) => /^FAIL B2/.test(l)) && lines.some((l) => /^SKIP C3/.test(l)) && failLines(lines).some((l) => /^FAIL B2/.test(l)) && !lines.some((l) => /^xx/.test(l)),
    { tail: k?.out.length, dropped: k?.dropped }); }
{ // an isolation row a host can't run is OPTIONAL on the receipt (run.ts `optional`), never a silent n/a
  const r = spawnSync(process.execPath, [path.join(path.dirname(fileURLToPath(import.meta.url)), "scripts-check.ts"), "--only", "I1", "--no-server"], { encoding: "utf8", env: { ...process.env, EIDO_SANDBOX: "inprocess", BUN_RUNTIME_TRANSPILER_CACHE_PATH: "0" }, timeout: 120_000 });
  const out = (r.stdout ?? "") + (r.stderr ?? ""), optional = out.split("\n").filter((l) => /^\s*OPTIONAL\b/.test(l));
  check("PG20 scripts-check without isolation (EIDO_SANDBOX=inprocess) prints its I rows as OPTIONAL lines the gate's receipt keeps, not n/a",
    r.status === 0 && optional.some((l) => /OPTIONAL I1\b/.test(l)) && !/^n\/a/m.test(out), { status: r.status, optional, tail: out.slice(-300) }); }

// PG21/PG22 (tel0s #260 11-06): the preflight's word holds for what the suites then do
{ // a python3 whose `cryptography` imports but lacks ed25519 was "accepted", and conformance then died on ModuleNotFoundError
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "pg21-")); fs.mkdirSync(path.join(d, "cryptography")); fs.writeFileSync(path.join(d, "cryptography", "__init__.py"), '__version__ = "0.0-pg21"\n');
  const e: Record<string, string | undefined> = { ...process.env, PYTHONPATH: d }; delete e.PYTHON;
  const r = spawnSync(process.execPath, [fileURLToPath(new URL("../gate/run.ts", import.meta.url)), "conformance"], { cwd: fileURLToPath(new URL("../../", import.meta.url)), env: e as any, encoding: "utf8", timeout: 120000 });
  const out = (r.stdout ?? "") + (r.stderr ?? ""); fs.rmSync(d, { recursive: true, force: true });
  check("PG21 a python3 whose cryptography lacks what the suites import (ed25519, serialization) is refused by the preflight, before any suite runs",
    r.status === 1 && /FAILED before any suite ran/.test(out) && /can't import what the suites need from 'cryptography'/.test(out), out.slice(-600)); }
{ // the siblings are the gate's: every file: spec that takes one points into .siblings/ (gitignored), the lockfiles
  // agree, run.ts never resolves beside the checkout, and the deploy installs through the same --siblings
  const src = (f: string) => fs.readFileSync(new URL(f, import.meta.url), "utf8"), root = fileURLToPath(new URL("../../", import.meta.url));
  const dirs = ["agent-framework", "mcpl-core-ts", "voice-kit"], bad: string[] = [];
  for (const pkg of ["mcpl", "services/captionbot"]) { const j = JSON.parse(src(`../../${pkg}/package.json`));
    for (const [name, spec] of Object.entries({ ...j.dependencies, ...j.optionalDependencies } as Record<string, string>)) if (spec.startsWith("file:") && dirs.includes(path.basename(spec))
      && path.resolve(root, pkg, spec.slice(5)) !== path.join(root, ".siblings", path.basename(spec))) bad.push(`${pkg}: ${name} ${spec}`);
    if (/file:(?:\.\.\/)+(?:agent-framework|mcpl-core-ts|voice-kit)\b/.test(src(`../../${pkg}/bun.lock`))) bad.push(`${pkg}/bun.lock still names a sibling beside the checkout`); }
  const rs = src("../gate/run.ts"), dv = src("../../deploy/deploy-vps.sh");
  check("PG22 mcpl/ and services/captionbot/ take the siblings from .siblings/ (gitignored), never beside the checkout, and deploy-vps.sh installs mcpl/ through run.ts --siblings",
    !bad.length && !/path\.resolve\(ENGINE, "\.\."/.test(rs) && /^\/\.siblings\/$/m.test(src("../../.gitignore"))
    && /^"\$BUN" test\/gate\/run\.ts --siblings$/m.test(dv) && !/cd mcpl && "\$BUN" install/.test(dv), bad); }

{ // PG23: deploy installs are keyed to the last deploy that finished, so a retry after a failed install redoes it
  const dv = fs.readFileSync(new URL("../../deploy/deploy-vps.sh", import.meta.url), "utf8");
  const fn = dv.match(/^changed\(\) \{.*\}$/m)?.[0];
  if (win || !fn) { if (win) na("PG23 deploy installs keyed to the last finished deploy", "bash and a POSIX git fixture"); else check("PG23 deploy-vps.sh defines changed()", false); }
  else {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pg23-"));
    const sh = (c: string) => spawnSync("bash", ["-c", c], { cwd: dir, encoding: "utf8" });
    sh("git init -q && echo a>package.json && git add . && git -c user.email=t@t -c user.name=t commit -qm a && echo b>package.json && git -c user.email=t@t -c user.name=t commit -qam b");
    const B = sh("git rev-parse --short HEAD").stdout.trim(), A = sh("git rev-parse --short HEAD~1").stdout.trim();
    const run = (done_at: string, p = "package.json") => sh(`${fn}\nafter=${B}; done_at='${done_at}'; changed ${p} && echo changed || echo same`).stdout.trim();
    const got = { none: run(""), same: run(B), older: run(A), unknown: run("deadbee"), untouched: run(A, "other.txt") };
    fs.rmSync(dir, { recursive: true, force: true });
    const installs = (dv.match(/^if changed /gm) ?? []).length, stamp = /^git rev-parse --short HEAD > \.deploy-done$/m.test(dv.split("\n").slice(-4).join("\n"));
    check("PG23 deploy installs are keyed to the last finished deploy (.deploy-done, written last): none or an unknown stamp installs, a matching one skips",
      got.none === "changed" && got.same === "same" && got.older === "changed" && got.unknown === "changed" && got.untouched === "same" && installs === 3 && stamp,
      { got, installs, stamp });
  }
}

{ // PG24 (cold read 11-28): the at-exit kill (a runner's Ctrl+C / SIGTERM path) takes a suite's whole tree with it, the suite
  // spawned as run-client spawns it. On Windows that child is in Bun's kill-on-close job and dies with the runner, so a
  // taskkill /T started and left running found nothing, and the suite's non-Bun grandchild and its detached leaf lived on.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pg24-")), pids = path.join(dir, "pids.json");
  const PGURL = new URL("../gate/procgroup.ts", import.meta.url).href;
  // the stand-in suite: a grandchild that isn't bun (cmd → ping; sh → sleep), and on Windows a detached bun leaf. It writes
  // the pids only once the grandchild's own child (ping, sleep) is running, so the row can't pass with nothing to kill (bot
  // #387 3), and writes them whole (tmp + rename), so the runner never reads a torn file (bot #387 4)
  fs.writeFileSync(path.join(dir, "suite.ts"), `import { spawn, spawnSync } from "node:child_process"; import fs from "node:fs";
import { processTable } from ${JSON.stringify(PGURL)};
const win = process.platform === "win32";
const g = win ? spawn("cmd.exe", ["/c", "ping -n 60 127.0.0.1 >nul"], { stdio: "ignore", windowsHide: true }) : spawn("sh", ["-c", "sleep 60; :"], { stdio: "ignore" });
const leaf = win ? spawn(process.execPath, ["-e", "setTimeout(() => {}, 60000)"], { detached: win, stdio: "ignore" }) : null; leaf?.unref();
const grand = () => win ? Number(spawnSync("powershell.exe", ["-NoProfile", "-Command", "(Get-CimInstance Win32_Process -Filter \\"ParentProcessId=" + g.pid + " AND Name='PING.EXE'\\").ProcessId"], { encoding: "utf8", windowsHide: true, timeout: 15000 }).stdout.trim()) || null
  : processTable().find((r) => r.ppid === g.pid)?.pid ?? null;
const t0 = Date.now(); const look = () => { const k = grand(); if (k || Date.now() - t0 > 20000) { const out = ${JSON.stringify(pids)};
  fs.writeFileSync(out + ".tmp", JSON.stringify({ suite: process.pid, g: g.pid, gg: k, leaf: leaf?.pid ?? null })); fs.renameSync(out + ".tmp", out); } else setTimeout(look, 200); };
look();
setInterval(() => {}, 1000);
`);
  // the runner: run-client's spawn, then its signal handler (killSuiteAtExit, then exit at once)
  fs.writeFileSync(path.join(dir, "runner.ts"), `import { spawn } from "node:child_process"; import fs from "node:fs";
import { killSuiteAtExit } from ${JSON.stringify(PGURL)};
const ch = spawn(process.execPath, [${JSON.stringify(path.join(dir, "suite.ts"))}], { detached: process.platform !== "win32", windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
await new Promise<void>((go) => { const t = setInterval(() => { if (fs.existsSync(${JSON.stringify(pids)})) { clearInterval(t); go(); } }, 50); });
killSuiteAtExit([ch.pid]); process.exit(130);
`);
  spawnSync(process.execPath, [path.join(dir, "runner.ts")], { stdio: "ignore", windowsHide: true, timeout: 40_000, env: { ...process.env, BUN_RUNTIME_TRANSPILER_CACHE_PATH: "0" } });
  let p: any = null; try { p = JSON.parse(fs.readFileSync(pids, "utf8")); } catch { /* none or torn: the check below fails */ }
  // what's left: the suite, its grandchild, whatever the grandchild started (parent links outlive the parent), its leaf
  const left = (t = processTable(process.platform)) => !p ? [] : t.filter((r) => !r.zombie && (r.pid === p.suite || r.pid === p.g || r.pid === p.gg || r.pid === p.leaf || r.ppid === p.g)).map((r) => r.pid);
  let after = left(); if (p) await tryUntil("the suite's tree is gone", () => !(after = left()).length, { ms: win ? 12_000 : 4000, step: win ? 1000 : 100 });
  for (const pid of after) { if (win) spawnSync("taskkill", ["/PID", String(pid), "/F"], { stdio: "ignore", windowsHide: true, timeout: 10_000 }); else try { process.kill(pid, "SIGKILL"); } catch { /* gone */ } }   // a red run leaves nothing behind
  fs.rmSync(dir, { recursive: true, force: true });
  check(`PG24 (${process.platform}) a runner's at-exit kill ends its suite's whole tree before the runner exits: nothing the suite started outlives it (a grandchild that isn't bun${win ? ", a detached leaf" : ""})`,
    !!p && !!p.gg && after.length === 0, { pids: p, left: after, why: !p ? "no pids file" : !p.gg ? "the grandchild's child never started" : undefined });
}

done();
