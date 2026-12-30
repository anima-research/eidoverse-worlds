// gate: lane=core
// The gate finds and kills a suite's processes on Linux, macOS and Windows (review #260, rereview blocker 2;
// server/proc-group.ts, under the gate's name test/gate/proc-group.ts).
// PG1 runs for real on whatever OS this is. PG2 checks the macOS path (ps) agrees with what the OS reports, on any POSIX
// host (on macOS the OS's table IS ps, so there it's no independent proof). PG3/PG4 prove the Windows path's parsing and tree walk on fixed tables, including an orphan whose
// parent already exited (Windows keeps the dead parent's id on the child). PG5–PG12, PG14, PG16 and PG17: zombies, the async
// table and kill, and the Windows sweep after a root exited. PG13, PG15 and PG18–PG22 are the gate's own habits: a FAIL's
// evidence kept, leftover files set aside, sibling builds, the output cut, OPTIONAL rows, the preflight. PG23: deploy retries.
// PG24: run-client's Ctrl+C (a real console Ctrl+C on Windows) ends its test's whole tree.
// PG25–PG26: the gate's environment filter and the record a receipt hashes (review #375).
// PG30: the at-exit wait through ps: a failed or stalled read is unknown, never "gone" (review #395).
// PG31: glob discovery & in-file // gate: tags (--manifest format/order, duplicate names, unknown keys, invalid values, unlabelled browser launcher).
// PG31c: `// gate: os=` — a suite for another OS is not this OS's gate (not in --manifest), is said by name when asked for, and
//        is listed "not run on <os>" in the tally; one for this OS is an ordinary suite; an OS that isn't one is refused.
// PG43: a deploy starts again an optional bot unit that stopped itself with 78 (a refused join).
// PG44: run.ts collects FLAKY lines into tally+receipt, records GITHUB_RUN_ATTEMPT, and fails on --strict-flaky / GATE_STRICT_FLAKY=1.
// Whether `taskkill /T` itself spares strangers is asked by hand: test/labs/win-tree-kill.lab.ts.
//   bun test/protocol/proc-group-check.ts
import { spawn, spawnSync } from "node:child_process";
import { processTable, parsePsTable, parseWinTable, suiteMembers, killSuite } from "../gate/proc-group.ts";
import * as PG from "../gate/proc-group.ts";
import { tryUntil, pause } from "../gate/wait.ts";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
// PG40's stand-in suite, under the real run.ts: it leaves a process no walk by parent ids reaches, then exits or hangs. Never a pass (exit 3)
if (process.env.PG40_STANDIN) {
  const mid = "const {spawn}=require('node:child_process'); const g=spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{stdio:'ignore',detached:true,windowsHide:true}); require('node:fs').writeFileSync(process.env.PG40_OUT,String(g.pid)); setTimeout(()=>process.exit(0),300);";   // win32 leaf: it must outlive its parent (attached, it would die in Bun's kill-on-close job); PG40 is Windows-only
  const m = spawn(process.execPath, ["-e", mid], { stdio: "ignore", detached: true, windowsHide: true });   // win32: detached so the leaf's parent can exit under it (PG40, Windows-only)
  await new Promise((r) => m.on("exit", r));
  if (process.env.PG40_STANDIN === "hang") { setInterval(() => {}, 1000); await new Promise(() => {}); }
  process.exit(3);
}
const { check, na, done, flaky } = suite("procgroup-check", { cap: Infinity });
import { suite } from "../gate/suite.ts";
import { linkInto } from "../gate/common.ts";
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
  if (after.length && (process.platform !== "win32" || after.includes(child.pid!))) killSuite(child.pid!, "SIGKILL");   // on Windows only from a root that still lives: a walk from a dead id can reach a stranger (the row is red either way)
  check(`PG7 (${process.platform}) the async kill ends a suite's process and the one it started`, before.length >= 2 && after.length === 0, { before, after });
}

// PG8: the gate's kill path is asynchronous end to end: run.ts never calls the synchronous killSuite or suiteMembers
{
  const run = fs.readFileSync(new URL("../gate/run.ts", import.meta.url), "utf8");
  const sync = run.split("\n").map((l, i) => [i + 1, l] as const).filter(([, l]) => /\b(killSuite|suiteMembers)\(/.test(l) && !/^\s*\/\//.test(l)).map(([n, l]) => `${n}: ${l.trim().slice(0, 90)}`);
  check("PG8 run.ts's kill path never blocks: no synchronous killSuite/suiteMembers call, and a suite that won't die is left behind after a bound (a watchdog), not waited on forever",
    sync.length === 0 && /killSuiteAsync/.test(run) && /stillRunning\(/.test(run) && /wouldn't die/.test(run), { sync });
}

// PG9–PG12, PG14: the gate sweeps every suite's tree AFTER the suite
// exited, and Windows reuses process ids, so a tree kill aimed at the dead root's id can land on whoever holds it now.
{
  const plan = (PG as any).winKillPlan as undefined | ((root: number, t: { pid: number; ppid: number; pgid: number; zombie: boolean }[], exited: boolean, self?: number) => number[]);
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
  const plan14 = plan && plan(100, stale, true, 900);
  check("PG14 an exited root's sweep never kills the gate, its shell, or anything under them (a reused id as a stale parent)",
    !!plan14 && JSON.stringify(plan14) === JSON.stringify([200]), plan14);
  // PG55: the root holds (or held) a number a long-dead process once had: 60 was that one's child, so its parent id says 100
  // (CI runs 46055310133 and 52543384672: over 100 strangers in a suite's tree). 50 is us, who started the root
  const born = parseWinTable("4 0 1\r\n50 4 400\r\n60 100 10\r\n61 60 600\r\n100 50 500\r\n200 100 500\r\n300 200 520\r\n"), left = born.filter((r) => r.pid !== 100);
  const got55 = [suiteMembers(100, born, "win32", 50).sort((a, b) => a - b), plan?.(100, born, false, 50), suiteMembers(100, left, "win32", 50).sort((a, b) => a - b), plan?.(100, left, true, 50)];
  check("PG55 a process older than the one its parent id names isn't its child, and once that one has gone nobody older than us is: such a stranger and what it started are in neither the suite's tree nor its kill plan; a child born in the same instant is",
    JSON.stringify(got55) === "[[100,200,300],[300,200,100],[200,300],[300,200]]", got55);
  const pg = fs.readFileSync(new URL("../../server/proc-group.ts", import.meta.url), "utf8"), rs = fs.readFileSync(new URL("../gate/run.ts", import.meta.url), "utf8");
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
  const pg = src("../../server/proc-group.ts"), rs = src("../gate/run.ts"), rc = src("../harness/run-client.ts");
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

{ const { failureLines } = await import("../gate/mutants.ts");
  const buried = ["ok   P1 fine", "FAIL P2 early control red", '       {"saw":"stale"}', ...Array.from({ length: 25 }, (_, i) => `ok   P${i + 3} fine`), "[p] 26 passed, 1 failed"].join("\n");
  const kept = failureLines(buried);
  const crash = Array.from({ length: 18 }, (_, i) => `line ${i}`).join("\n");
  const tail = failureLines(crash);
  check("PG13b runMutants failureLines surfaces early FAIL rows + detail buried above the 12-line tail, and falls back to the 12-line tail on a crash with no FAIL line",
    kept.length === 2 && kept[0] === "FAIL P2 early control red" && kept[1].includes('"stale"') && tail.length === 12 && tail[0] === "line 6" && tail[11] === "line 17",
    { kept, tail }); }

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
  k?.add("ok   A1 fine\nFAIL B2 early red\n       {\"saw\":1}\nSKIP C3 not here\nFLAKY D4 starved, 2 attempts\n"); for (let i = 0; i < 400; i++) k?.add("ok   filler row ".padEnd(40, "x") + "\n");
  const lines: string[] = k?.lines() ?? [];
  check("PG19 the gate's output keeper drops the middle, never a FAIL, SKIP or FLAKY line: an early red or retry is still in the lines the gate greps and in its evidence",
    !!k && k.out.length <= 4000 && !k.out.includes("B2 early red") && lines.some((l) => /^FAIL B2/.test(l)) && lines.some((l) => /^SKIP C3/.test(l)) && lines.some((l) => /^FLAKY D4/.test(l)) && failLines(lines).some((l) => /^FAIL B2/.test(l)) && !lines.some((l) => /^xx/.test(l)),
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
{ // PG56: an older bun was "accepted" as the same major, and this suite then died on a bug of its own (1.3.14's rmSync on a Windows
  // junction). The declared version is moved around the bun that runs this, so the row says the same under any bun
  const root = fileURLToPath(new URL("../../", import.meta.url)), tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pg56-")), [M, m, p] = Bun.version.match(/\d+/g)!.map(Number);
  const ask = (want: string) => { const j = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8")); j.engines.bun = want; fs.writeFileSync(path.join(tmp, "package.json"), JSON.stringify(j));
    const r = spawnSync(process.execPath, [path.join(tmp, "test/gate/run.ts"), "hygiene"], { encoding: "utf8", timeout: 60_000, env: { ...process.env, BUN_RUNTIME_TRANSPILER_CACHE_PATH: "0" } }), out = (r.stdout ?? "") + (r.stderr ?? "");
    const line = out.match(/^  bun .*$/m)?.[0] ?? `no bun line: ${out.slice(-300)}`, refused = out.match(/^  - bun \S+ (is older than the declared \S+: run `bun upgrade`|does not match the declared)/m)?.[1];
    return refused && /MISMATCH/.test(line) ? (/upgrade/.test(refused) ? "upgrade" : "refused") : refused || /MISMATCH/.test(line) ? `half: ${line}` : /accepted\)/.test(line) ? "noted" : /declared/.test(line) ? "exact" : line; };
  let got: string[] = [];
  try { for (const f of ["test/gate", "mcpl/package.json", "services/caption-bot/package.json", "server/proc-group.ts"]) fs.cpSync(path.join(root, f), path.join(tmp, f), { recursive: true });
    got = [`${M}.${m}.${p}`, `${M}.${m}.${p + 1}`, `${M}.${m + 1}.0`, `${M}.0.0`, `${M + 1}.0.0`, `${M - 1}.99.99`].map(ask); } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
  check("PG56 the preflight takes the declared bun or a newer one of its major (said in a note), and refuses another major and an older one, saying to upgrade when it's older",
    JSON.stringify(got) === JSON.stringify(["exact", "upgrade", "upgrade", "noted", "upgrade", "refused"]), got); }
{ // the siblings are the gate's: every file: spec that takes one points into .siblings/ (gitignored), the lockfiles
  // agree, run.ts never resolves beside the checkout, and the deploy installs through the same --siblings
  const src = (f: string) => fs.readFileSync(new URL(f, import.meta.url), "utf8"), root = fileURLToPath(new URL("../../", import.meta.url));
  const dirs = ["agent-framework", "mcpl-core-ts", "voice-kit"], bad: string[] = [];
  for (const pkg of ["mcpl", "services/caption-bot"]) { const j = JSON.parse(src(`../../${pkg}/package.json`));
    for (const [name, spec] of Object.entries({ ...j.dependencies, ...j.optionalDependencies } as Record<string, string>)) if (spec.startsWith("file:") && dirs.includes(path.basename(spec))
      && path.resolve(root, pkg, spec.slice(5)) !== path.join(root, ".siblings", path.basename(spec))) bad.push(`${pkg}: ${name} ${spec}`);
    if (/file:(?:\.\.\/)+(?:agent-framework|mcpl-core-ts|voice-kit)\b/.test(src(`../../${pkg}/bun.lock`))) bad.push(`${pkg}/bun.lock still names a sibling beside the checkout`); }
  const rs = src("../gate/run.ts"), dv = src("../../deploy/deploy-vps.sh");
  check("PG22 mcpl/ and services/caption-bot/ take the siblings from .siblings/ (gitignored), never beside the checkout, and deploy-vps.sh installs mcpl/ through run.ts --siblings",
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

{ // PG24 (cold read 11-28, Rookery #387): run-client's own Ctrl+C path, end to end, takes every running test's whole tree with
  // it. The real runner runs two stand-in tests at once (--jobs 2: the handler must name every root, bot #387 2); on Windows
  // a real console Ctrl+C (GenerateConsoleCtrlEvent to the runner's console, what a keypress sends), on POSIX a SIGINT (kill()
  // on Windows ends a process without running its handler). The runner has a console of its own here (windowsHide, no
  // inherited stdio: CREATE_NO_WINDOW), and the sender refuses to send if this check is in it. On Windows the row needs the
  // test OUT of the runner's console: without windowsHide on run-client's spawn the test shares it, the Ctrl+C ends the test
  // first, /T walks from a gone root, and ping and the detached leaf live on (measured, Rookery #387). Red too with a taskkill
  // started and left running (the test dies with the runner, in Bun's kill-on-close job), and on POSIX with no group signal.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pg24-")), names = ["pg24a", "pg24b"], pidsOf = (n: string) => path.join(dir, `${n}.json`);
  const PGURL = new URL("../gate/proc-group.ts", import.meta.url).href;
  // the stand-in test: a grandchild that isn't bun (cmd → ping; sh → sleep), and on Windows a detached bun leaf. It writes
  // the pids only once the grandchild's own child (ping, sleep) is running, so the row can't pass with nothing to kill (bot
  // #387 3), and writes them whole (tmp + rename) (bot #387 4). Everything in it ends by itself within 90 s, so an
  // interrupted check leaves nothing running for long (Rookery #387)
  for (const n of names) fs.writeFileSync(path.join(dir, `${n}-test.ts`), `import { spawn, spawnSync } from "node:child_process"; import fs from "node:fs";
import { processTable } from ${JSON.stringify(PGURL)};
const win = process.platform === "win32";
const g = win ? spawn("cmd.exe", ["/c", "ping -n 60 127.0.0.1 >nul"], { stdio: "ignore", windowsHide: true }) : spawn("sh", ["-c", "sleep 60; :"], { stdio: "ignore" });
const leaf = win ? spawn(process.execPath, ["-e", "setTimeout(() => {}, 60000)"], { detached: win, stdio: "ignore" }) : null; leaf?.unref();
const grand = () => win ? Number(spawnSync("powershell.exe", ["-NoProfile", "-Command", "(Get-CimInstance Win32_Process -Filter \\"ParentProcessId=" + g.pid + " AND Name='PING.EXE'\\").ProcessId"], { encoding: "utf8", windowsHide: true, timeout: 15000 }).stdout.trim()) || null
  : processTable().find((r) => r.ppid === g.pid)?.pid ?? null;
const t0 = Date.now(); const look = () => { const k = grand(); if (k || Date.now() - t0 > 20000) { const out = ${JSON.stringify(pidsOf(n))};
  fs.writeFileSync(out + ".tmp", JSON.stringify({ suite: process.pid, g: g.pid, gg: k, leaf: leaf?.pid ?? null })); fs.renameSync(out + ".tmp", out); } else setTimeout(look, 200); };
look();
setTimeout(() => process.exit(0), 90_000);
`);
  // Windows: attach to the runner's console and send it a Ctrl+C, ignoring it here. Refuses (sent 0) unless it read the
  // console's whole list with the runner in it, and when a process it must never reach (this check, its parent) is in it
  fs.writeFileSync(path.join(dir, "ctrlc.js"), `import { dlopen, FFIType } from "bun:ffi";
const k = dlopen("kernel32.dll", { FreeConsole: { returns: FFIType.i32, args: [] }, AttachConsole: { returns: FFIType.i32, args: [FFIType.u32] },
  SetConsoleCtrlHandler: { returns: FFIType.i32, args: [FFIType.ptr, FFIType.i32] }, GenerateConsoleCtrlEvent: { returns: FFIType.i32, args: [FFIType.u32, FFIType.u32] },
  GetConsoleProcessList: { returns: FFIType.u32, args: [FFIType.ptr, FFIType.u32] }, GetLastError: { returns: FFIType.u32, args: [] } });
const never = process.argv.slice(3).map(Number);
k.symbols.FreeConsole(); const attached = k.symbols.AttachConsole(Number(process.argv[2])); const attachErr = attached ? 0 : k.symbols.GetLastError(); k.symbols.SetConsoleCtrlHandler(null, 1);
const b = new Uint32Array(64), n = k.symbols.GetConsoleProcessList(b, 64), inIt = [...b.slice(0, Math.min(n, 64))].filter((p) => p !== process.pid);
// fail closed: 0 is a failed read and more than 64 an undersized buffer, and neither list holds a real id (bot #387 9)
const listed = n >= 1 && n <= 64 && inIt.includes(Number(process.argv[2])), refused = inIt.filter((p) => never.includes(p));
const sent = attached && listed && !refused.length ? k.symbols.GenerateConsoleCtrlEvent(0, 0) : 0;
console.log(JSON.stringify({ attached, attachErr, count: n, listed, sent, refused, console: inIt }));
k.symbols.FreeConsole(); process.exit(0);
`);
  // a tree that ignores CTRL+C (CREATE_NEW_PROCESS_GROUP, or SetConsoleCtrlHandler(NULL, TRUE)) passes that on to its
  // children. windows-latest's red fits that (run 46226620072: sent, and run-client never saw it), and a parent that ignores
  // CTRL+C gives the same red here (measured, Windows 11). The runner gets normal processing back first (NULL, FALSE), in its
  // own process only (green under that parent, and in a plain console); run-client itself keeps whatever its parent chose
  fs.writeFileSync(path.join(dir, "ctrl-normal.js"), `import { dlopen, FFIType } from "bun:ffi";
if (process.platform === "win32") dlopen("kernel32.dll", { SetConsoleCtrlHandler: { returns: FFIType.i32, args: [FFIType.ptr, FFIType.i32] } }).symbols.SetConsoleCtrlHandler(null, 0);
`);
  const env = { ...process.env, BUN_RUNTIME_TRANSPILER_CACHE_PATH: "0" };
  const runner = spawn(process.execPath, ["--preload", path.join(dir, "ctrl-normal.js"), fileURLToPath(new URL("../harness/run-client.ts", import.meta.url)), "--dir", dir, "--jobs", "2", "--timeout", "120"], { cwd: fileURLToPath(new URL("../../", import.meta.url)), env, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
  let runnerOut = ""; runner.stdout!.on("data", (d) => { runnerOut += d; }); runner.stderr!.on("data", (d) => { runnerOut += d; });
  const ended = () => runner.exitCode != null || runner.signalCode != null;
  const ready = (await tryUntil("both stand-in tests wrote their pids", () => names.every((n) => fs.existsSync(pidsOf(n))), { ms: 40_000, step: 100 })) !== undefined;
  let ctrl: any = null;
  const early = ready && ended();   // the runner ended before the signal: its id may be someone else's, so nothing is sent
  if (ready && win && !early) { const r = spawnSync(process.execPath, [path.join(dir, "ctrlc.js"), String(runner.pid), String(process.pid), String(process.ppid)], { encoding: "utf8", env, windowsHide: true, stdio: ["ignore", "pipe", "pipe"], timeout: 15_000 }); try { ctrl = JSON.parse(r.stdout.trim().split("\n").pop()!); } catch { ctrl = { out: r.stdout, err: r.stderr }; } }
  else if (ready && !early) { try { process.kill(runner.pid!, "SIGINT"); ctrl = { sent: 1 }; } catch (e) { ctrl = { err: String(e) }; } }
  if (ctrl?.sent) await tryUntil("run-client exits", ended, { ms: 20_000 });
  const code = ended() ? runner.exitCode : "running";
  if (!ended()) { if (win) spawnSync("taskkill", ["/PID", String(runner.pid), "/T", "/F"], { stdio: "ignore", windowsHide: true, timeout: 10_000 }); else try { runner.kill("SIGKILL"); } catch { /* gone */ } }
  const ps: any[] = names.map((n) => { try { return JSON.parse(fs.readFileSync(pidsOf(n), "utf8")); } catch { return null; } });   // none or torn: the check below fails
  // what's left: each test, its grandchild, whatever the grandchild started (parent links outlive the parent), its leaf.
  // null when the process table didn't answer (it then lacks this check itself): no reading, never "nothing left" (bot #387 11)
  const ids = (p: any) => [p.suite, p.g, p.gg, p.leaf].filter(Boolean);
  const left = (t = processTable(process.platform)): number[] | null => !t.some((r) => r.pid === process.pid) ? null
    : t.filter((r) => !r.zombie && ps.some((p) => p && (ids(p).includes(r.pid) || r.ppid === p.g))).map((r) => r.pid);
  const first = left(); let after = first;   // after: the last reading that answered
  if (first === null || first.length) await tryUntil("the tests' trees are gone", () => { const now = left(); if (now !== null) after = now; return now !== null && !now.length; }, { ms: win ? 12_000 : 4000, step: win ? 1000 : 100 });
  // a red run leaves nothing behind. With no table reading, nothing is killed: a recorded id may be another program's by
  // now (bot #387 1), and everything the tests started ends by itself within 90 s
  for (const pid of after ?? []) { if (win) spawnSync("taskkill", ["/PID", String(pid), "/F"], { stdio: "ignore", windowsHide: true, timeout: 10_000 }); else try { process.kill(pid, "SIGKILL"); } catch { /* gone */ } }
  const inConsole = win && Array.isArray(ctrl?.console) ? ps.filter((p) => p && ctrl.console.includes(p.suite)).map((p) => p.suite) : [];
  check(`PG24 (${process.platform}) ${win ? "a real console Ctrl+C" : "a SIGINT"} to run-client, two tests running, ends both tests' whole trees by the time run-client has exited (130)${win ? "; the Ctrl+C never reaches a test, which has a console of its own" : ""}: nothing a test started outlives it (a grandchild that isn't bun${win ? ", a detached leaf" : ""})`,
    ps.every((p) => p?.gg) && !!ctrl?.sent && code === 130 && !inConsole.length && Array.isArray(first) && first.length === 0 && after !== null && after.length === 0,
    { pids: ps, left: after, firstReading: first, code, ctrl, testsInRunnersConsole: inConsole, runner: runnerOut.slice(-300),
      why: !ps.every(Boolean) ? "a test wrote no pids file" : !ps.every((p) => p.gg) ? "a grandchild's child never started" : ctrl?.refused?.length ? "the runner's console holds this check: refused to send" : early ? "run-client had already exited before the signal" : !ctrl?.sent ? "the Ctrl+C was never sent" : inConsole.length ? "a test is in the runner's console: a Ctrl+C reaches it" : code !== 130 ? `run-client didn't exit 130 (${code}): its handler didn't run, or this tree ignores Ctrl+C` : after === null ? "the process table didn't answer: no reading of what's left" : after.length ? `${after.length} left` : first === null ? "the first reading after run-client exited didn't answer" : first.length ? `${first.length} still running when run-client had exited` : undefined });
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* a file Windows still holds: the row's verdict stands */ }
}

{ // PG25 (G4-103): a live server's address or credential exported in the shell never reaches a suite; everything else does
  const { inheritedEnv, LIVE_TARGET } = (await import("../gate/suites.ts")) as any, rs = fs.readFileSync(new URL("../gate/run.ts", import.meta.url), "utf8");
  const got = typeof inheritedEnv === "function" ? inheritedEnv({ WORLD_URL: "ws://live/ws", JOIN_TOKEN: "j", WORLD_TOKEN: "w", WORLD: "real", PORT: "8940", JOIN_KEY: "door", URL: "ws://live/ws", TOKEN: "t", world_url: "ws://win/ws", KEEP: "yes", GONE: undefined }) : null;
  // URL and TOKEN: tools/operator/smoke.ts joins URL with TOKEN (Rookery #375)
  // …and the suite's spawn takes that env, not process.env (review #375 25: the env built is the env used)
  check("PG25 the gate hands a suite the shell's environment without WORLD_URL, JOIN_TOKEN, WORLD_TOKEN, WORLD, PORT, JOIN_KEY, URL or TOKEN (any case), and run.ts builds every suite's env from that and spawns the suite with it",
    !!got && JSON.stringify(got) === '{"KEEP":"yes"}' && LIVE_TARGET.includes("WORLD_URL") && /const env: Record<string, string> = \{ \.\.\.inheritedEnv\(process\.env\),/.test(rs) && !/\.\.\.process\.env as Record/.test(rs)
      && /const child = spawn\(cmd\[0\], cmd\.slice\(1\), \{ cwd: ENGINE, env, /.test(rs) && !/env: process\.env/.test(rs), got); }
{ // PG26 (G4-105): a suite's outSha256 covers the verdict lines the output cut dropped, not only the kept tail
  const { outputKeeper } = (await import("../gate/suites.ts")) as any, rs = fs.readFileSync(new URL("../gate/run.ts", import.meta.url), "utf8");
  const feed = (early: string) => { const k = outputKeeper(4000, 2000); k.add(`ok   A1 fine\n${early}\n`); for (let i = 0; i < 400; i++) k.add("ok   filler row ".padEnd(40, "x") + "\n"); return k; };
  const red = feed("FAIL B2 early red"), other = feed("FAIL B2 another red");
  const rec = (k: any) => typeof k.record === "function" ? k.record() : k.out;
  check("PG26 the record a receipt hashes holds every verdict line the cut dropped, then the tail (two runs that differ only in a dropped FAIL hash apart), and run.ts hashes that record",
    red.out === other.out && rec(red) !== rec(other) && rec(red).startsWith("FAIL B2 early red\n") && rec(red).endsWith(red.out) && /out: kept\.record\(\)/.test(rs) && /createHash\("sha256"\)\.update\(r\.out\)/.test(rs),
    { dropped: red.dropped, recorded: typeof red.record === "function" }); }
{ // PG30 (review #395): the at-exit wait through `ps` (macOS, other POSIX; run here as "darwin") is judged by what it counted,
  // never by a clock. A fake `ps` first on PATH counts its own calls: in "counted" it fails twice, then says the member is
  // alive twice, then hands over to the real `ps`, so the wait must read the table at least 5 times and end with the group
  // gone (its 60 s bound costs nothing: the wait ends at the 5th read). "stalls" sleeps 20 s and would then answer an empty
  // table, so a `ps` given 20 s or more of a 1 s bound reads as "gone". "alive" answers once that the member is alive and
  // then fails, so the count kept is the last read that answered. A bound that runs out says so on stderr, naming the groups.
  // Each case passes two roots and the fakes list only the first: "alive" must name that one alone. The sleeps outlive every
  // bound, so a wait that never killed them can't pass by outwaiting them (they are killed after the reading). "counted" and
  // "stalls" run again as a Linux without /proc (its existsSync says no), which reads through `ps` too (r3 1). Unchecked: that
  // each `ps` gets only the time left (a clock would be the only witness)
  if (win) na("PG30 the at-exit wait through ps: a failed or stalled read isn't 'gone', and a bound that runs out says so", "POSIX ps");
  else {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pg30-")), PGURL = new URL("../gate/proc-group.ts", import.meta.url).href;
    const realPs = (process.env.PATH ?? "").split(path.delimiter).map((d) => path.join(d, "ps")).find((f) => fs.existsSync(f)) ?? "/bin/ps";
    const call = `n=$(( $(cat "$0.n" 2>/dev/null || echo 0) + 1 )); echo $n > "$0.n"`, alive = `echo "99999 $PG30_GROUP 1 S"`;
    const run = (name: string, ps: string, ms: number, noProc = false) => {
      const bin = path.join(dir, name); fs.mkdirSync(bin);
      fs.writeFileSync(path.join(bin, "ps"), `#!/bin/sh\n${call}\n${ps}\n`); fs.chmodSync(path.join(bin, "ps"), 0o755);
      const script = `import { spawn } from "node:child_process"; import fs from "node:fs"; import { killSuiteAtExit, suiteMembers } from ${JSON.stringify(PGURL)};
const [g, g2] = [0, 0].map(() => spawn("sleep", ["600"], { detached: process.platform !== "win32", stdio: "ignore" }));   // groups exist once spawn returns
const PATH = process.env.PATH; process.env.PATH = ${JSON.stringify(bin)} + ":" + PATH; process.env.PG30_GROUP = String(g.pid);
const exists = fs.existsSync; ${noProc ? `fs.existsSync = (f) => f !== "/proc/self/stat" && exists(f);` : ""}
const w = killSuiteAtExit([g.pid, g2.pid], ${JSON.stringify(noProc ? "linux" : "darwin")}, ${ms}); process.env.PATH = PATH; fs.existsSync = exists;
console.log(JSON.stringify({ ...w, group: g.pid, group2: g2.pid, after: suiteMembers(g.pid).length + suiteMembers(g2.pid).length }));
for (const c of [g, g2]) try { process.kill(-c.pid, "SIGKILL"); } catch { /* gone */ }   // a broken wait leaves nothing behind`;
      // the bound + 30 s: a hang backstop only; no case is judged by how long it took
      const r = spawnSync(process.execPath, ["-e", script], { encoding: "utf8", timeout: ms + 30_000, env: { ...process.env, BUN_RUNTIME_TRANSPILER_CACHE_PATH: "0" } });
      try { return { ...JSON.parse((r.stdout ?? "").trim().split("\n").pop()!), err: (r.stderr ?? "").trim() }; } catch { return { noAnswer: r.error?.message ?? (r.stderr ?? "").slice(-200) }; }
    };
    const counts = `[ $n -le 2 ] && exit 1; [ $n -le 4 ] && { ${alive}; exit 0; }; exec ${JSON.stringify(realPs)} "$@"`;
    const got: Record<string, any> = { counted: run("counted", counts, 60_000), stalls: run("stalls", "exec sleep 20", 1000) };
    got.countedNoProc = run("counted-noproc", counts, 60_000, true); got.stallsNoProc = run("stalls-noproc", "exec sleep 20", 1000, true);
    // "alive" says something only once the wait has read twice: its first read then answered (a read the bound cuts off ends
    // the wait). On a starved runner one fake `ps` can take seconds (5-7 s measured at nice 19 under 8x load), so a run with
    // one read is no verdict, and the bound doubles until a run has two (review #395 r3)
    let attempts = 0;
    for (let ms = 1500; ms <= 24_000; ms *= 2) { attempts++; got.alive = { ...run(`alive-${ms}`, `[ $n -le 1 ] && { ${alive}; exit 0; }; exit 1`, ms), ms }; if (!(got.alive.polls < 2)) break; }
    if (attempts > 1 && got.alive.polls >= 2) flaky("PG30", "starved ps got fewer than 2 polls", attempts);
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* left in tmp */ }
    const said = (c: any, re: RegExp) => typeof c.err === "string" && re.test(c.err);
    const counted = (c: any) => c.left === 0 && c.polls >= 5 && c.after === 0 && !said(c, /\[procgroup\]/);
    const stalled = (c: any) => c.left === null && said(c, new RegExp(`the process table gave no answer in the 1000 ms wait\\. Process groups ${c.group} ${c.group2} may still`));
    check("PG30 the at-exit wait through ps, by its own count (also on a Linux without /proc): failed reads are unknown and read again, a live member is counted and read again, and the wait ends with the group gone (the table agrees) and says nothing; a stalled read is unknown, not an empty table; at a bound that runs out, the count is the last read that answered, and stderr says so with the group ids",
      counted(got.counted) && counted(got.countedNoProc) && stalled(got.stalls) && stalled(got.stallsNoProc)
        && got.alive.left === 1 && got.alive.polls >= 2 && said(got.alive, new RegExp(`the ${got.alive.ms} ms wait ran out\\. The last successful read found members in 1 of 2 process groups: ${got.alive.group}\\.`)), got);
  }
}

{ // PG31: glob discovery & in-file // gate: tags. --manifest prints one row per discovered suite in run order (no row numbers
  // or totals). Duplicate derived suite names, unknown // gate: keys, invalid lane/timeout values, and a browser launcher
  // missing // gate: lane=browser are all refused loudly by run.ts in a scratch copy of the engine.
  const { SUITES, ORDER } = (await import("../gate/suites.ts")) as any, runTs = fileURLToPath(new URL("../gate/run.ts", import.meta.url));
  const E = { encoding: "utf8" as const, timeout: 60_000, env: { ...process.env, BUN_RUNTIME_TRANSPILER_CACHE_PATH: "0" } };
  const m = spawnSync(process.execPath, [runTs, "--manifest"], E);
  const lines = (m.stdout ?? "").trim().split("\n"), names = lines.slice(2).map((l) => l.split(" | ")[0].replace(/^\| /, ""));
  const ENG = path.resolve(path.dirname(runTs), "../.."), tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pg31-"));
  const ev = (r: ReturnType<typeof spawnSync>) => ({ status: r.status, signal: r.signal, err: String(r.stderr ?? "").trim().slice(-600), out: String(r.stdout ?? "").trim().slice(-400), ...(r.error ? { error: String(r.error) } : {}) });
  const callTmp = (a: string[], extraEnv: Record<string, string | undefined> = {}) => {
    const env: Record<string, string | undefined> = { ...E.env, ...extraEnv };
    for (const [k, v] of Object.entries(env)) if (v === undefined) delete env[k];
    return spawnSync(process.execPath, [path.join(tmp, "test/gate/run.ts"), ...a], { ...E, env });
  };
  const combined = (r: ReturnType<typeof spawnSync>) => (r.stdout ?? "") + (r.stderr ?? "");
  let runs: Record<string, any> = {}, nearMiss: Record<string, any> = {}, osKey: Record<string, any> = {}, flakyRun: any = null, control: any = null;
  try {
    for (const f of ["test/gate", "package.json", "mcpl/package.json", "services/caption-bot/package.json", "server/proc-group.ts"]) fs.cpSync(path.join(ENG, f), path.join(tmp, f), { recursive: true });
    control = ev(callTmp(["--manifest"]));
    const plant = (files: [string, string][], cases: [string, string[], RegExp][]) => {
      for (const [rel, body] of files) { const at = path.join(tmp, rel); fs.mkdirSync(path.dirname(at), { recursive: true }); fs.writeFileSync(at, body); }
      const out = Object.fromEntries(cases.map(([label, a, re]) => { const r = callTmp(a); return [label, { ...ev(r), said: re.test(combined(r)) }]; }));
      for (const [rel] of files) fs.rmSync(path.join(tmp, rel), { force: true });
      return out;
    };
    const p = (...a: string[]) => a.join("/"), esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const dupA = p("test", "client", "dup-x-test.ts"), dupB = p("test", "shared", "dup-x-test.ts");
    const badKey = p("test", "shared", "bad-key-test.ts"), badVal = p("test", "shared", "bad-val-test.ts"), sneaky = p("test", "client", "sneaky-browser-test.ts");
    const nm = p("test", "shared", "near-miss-test.ts");
    runs = {
      ...plant([[dupA, "console.log('a');\n"], [dupB, "console.log('b');\n"]],
        [["dup --manifest", ["--manifest"], new RegExp(`duplicate suite name "dup-x".*${esc(dupA)}.*${esc(dupB)}`)],
         ["dup preflight", ["hygiene"], /duplicate suite name "dup-x"/]]),
      ...plant([[badKey, "// gate: lnae=browser\nconsole.log('x');\n"]],
        [["bad-key --manifest", ["--manifest"], /bad-key-test\.ts.*unknown \/\/ gate: key "lnae"/],
         ["bad-key preflight", ["hygiene"], /bad-key-test\.ts.*unknown \/\/ gate: key "lnae"/]]),
      ...plant([[badVal, "// gate: lane=bogus timeout=abc\nconsole.log('x');\n"]],
        [["bad-lane --manifest", ["--manifest"], /bad-val-test\.ts.*invalid \/\/ gate: lane="bogus"/],
         ["bad-timeout --manifest", ["--manifest"], /bad-val-test\.ts.*invalid \/\/ gate: timeout="abc"/]]),
      // split the call name so procgroup-check itself does not match BROWSER_MARK
      ...plant([[sneaky, `${"scratch" + "Bench"}("x");\n`]],
        [["unlabelled-browser preflight", ["hygiene"], /sneaky-browser launches a Chromium.*not in the BROWSER lane/]]),
    };
    nearMiss = {
      ...plant([[nm, "// Gate: lane=core\nconsole.log('x');\n"]],
        [["case-mismatch", ["--manifest"], /near-miss-test\.ts:1: malformed \/\/ gate: header/]]),
      ...plant([[nm, "// gate lane=core\nconsole.log('x');\n"]],
        [["missing-colon", ["--manifest"], /near-miss-test\.ts:1: malformed \/\/ gate: header/]]),
      ...plant([[nm, "/* gate: lane=core */\nconsole.log('x');\n"]],
        [["block-comment", ["--manifest"], /near-miss-test\.ts:1: malformed \/\/ gate: header/]]),
      ...plant([[nm, "\n".repeat(24) + '// gate: also=mutants:"--mutants"\nconsole.log("x");\n']],
        [["below-line-20", ["--manifest"], /near-miss-test\.ts:25: \/\/ gate: header must be in the top 20 lines/]]),
    };
    const other = ["linux", "darwin", "win32"].find((o) => o !== process.platform)!, elsewhere = p("test", "shared", "elsewhere-test.ts"), here = p("test", "shared", "here-test.ts");
    // the tally row runs a suite in the scratch copy, so its preflight wants the checkout's installs there (linked, and gone after)
    const links = ["node_modules", "client/node_modules"].filter((d) => fs.existsSync(path.join(ENG, d)) && !fs.existsSync(path.join(tmp, d)));
    for (const d of links) { fs.mkdirSync(path.dirname(path.join(tmp, d)), { recursive: true }); linkInto(fs.realpathSync(path.join(ENG, d)), path.join(tmp, d)); }
    osKey = {
      ...plant([[elsewhere, `// gate: os=${other}\nconsole.log('x');\n`]],
        [["other-os --manifest", ["--manifest"], /^(?![\s\S]*\| elsewhere \|)/],
         ["other-os asked for", ["elsewhere"], new RegExp(`elsewhere is not run on ${process.platform}: its // gate: os=${other}`)],
         ["other-os tally", ["hygiene"], new RegExp(`^\\s+elsewhere: not run on ${process.platform}: its // gate: os=${other}$`, "m")]]),
      ...plant([[here, `// gate: os=${process.platform},${other}\nconsole.log('x');\n`]],
        [["this-os --manifest", ["--manifest"], /\| here \| main \|/]]),
      ...plant([[badVal, "// gate: os=plan9\nconsole.log('x');\n"]],
        [["bad-os --manifest", ["--manifest"], /bad-val-test\.ts.*invalid \/\/ gate: os="plan9"/]]),
    };
    const flakySuite = p("test", "shared", "flaky-demo-test.ts"), exhaustSuite = p("test", "shared", "flaky-exhaust-test.ts"), fRec1 = path.join(tmp, "r1.json"), fRec2 = path.join(tmp, "r2.json");
    fs.mkdirSync(path.dirname(path.join(tmp, flakySuite)), { recursive: true });
    fs.writeFileSync(path.join(tmp, flakySuite), `import { suite } from "../gate/suite.ts";
const S = suite("flaky-demo");
const r = await S.retry("F1", "starved", { max: 3, inconclusive: (n) => n < 2 }, (a) => a);
S.flaky("F1", "starved again", 3);
S.ok(r === 2, "F1 recovered on attempt 2");
S.done();
`);
    fs.writeFileSync(path.join(tmp, exhaustSuite), `import { suite } from "../gate/suite.ts";
const S = suite("flaky-exhaust");
let seen9 = 0, seen0 = 0;
const r9 = await S.retry("F2", "always starved", { max: 9, inconclusive: () => true }, (a) => (seen9 = a));
const r0 = await S.retry("F3", "zero cap", { max: 0, inconclusive: () => false }, (a) => (seen0 = a));
S.ok(seen9 === 3 && r9 === 3 && seen0 === 1 && r0 === 1, "F3 clamp check", { seen9, r9, seen0, r0 });
S.done();
`);
    const rNormal = callTmp(["flaky-demo", "--receipt", fRec1], { GITHUB_RUN_ATTEMPT: "2", GATE_STRICT_FLAKY: undefined });
    const rStrictFlag = callTmp(["flaky-demo", "--strict-flaky", "--receipt", fRec2], { GITHUB_RUN_ATTEMPT: undefined, GATE_STRICT_FLAKY: undefined });
    const rStrictEnv = callTmp(["flaky-demo"], { GITHUB_RUN_ATTEMPT: undefined, GATE_STRICT_FLAKY: "1" });
    const rExhaust = callTmp(["flaky-exhaust"], { GITHUB_RUN_ATTEMPT: undefined, GATE_STRICT_FLAKY: undefined });
    flakyRun = {
      normal: { status: rNormal.status, out: combined(rNormal), rec: fs.existsSync(fRec1) ? JSON.parse(fs.readFileSync(fRec1, "utf8")) : null },
      strictFlag: { status: rStrictFlag.status, out: combined(rStrictFlag), rec: fs.existsSync(fRec2) ? JSON.parse(fs.readFileSync(fRec2, "utf8")) : null },
      strictEnv: { status: rStrictEnv.status, out: combined(rStrictEnv) },
      exhaust: { status: rExhaust.status, out: combined(rExhaust) },
    };
    fs.rmSync(path.join(tmp, flakySuite), { force: true });
    fs.rmSync(path.join(tmp, exhaustSuite), { force: true });
    for (const d of links) fs.rmSync(path.join(tmp, d), { force: true });
  } finally { try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* left in tmp */ } }
  const refused = (r: any) => r.status === 1 && r.said;
  const got = { header: lines[0], rows: names.length, suites: SUITES.length, inOrder: JSON.stringify(names) === JSON.stringify(ORDER), extra: lines.filter((l) => !l.startsWith("|")),
    runs: Object.fromEntries(Object.entries(runs).map(([k, r]) => [k, refused(r) ? "refused" : r])), control: control?.status === 0 ? "clean" : control,
    ...(m.status === 0 ? {} : { manifest: ev(m) }) };
  check("PG31 --manifest prints one row per discovered suite, in run order, with no # column and no totals line; duplicate discovered suite names, unknown // gate: keys, invalid lane/timeout values, and a browser launcher without lane=browser are all refused loudly",
    m.status === 0 && got.header === "| suite | lane | file | needs | timeout |" && got.rows === got.suites && got.inOrder && got.extra.length === 0
      && got.control === "clean" && Object.keys(runs).length === 7 && Object.values(runs).every(refused), got);
  // the other OS's suite: --manifest clean and without it, asked for by name it is said (exit 2), and the tally lists it
  // (whatever the planted run's own verdict); this OS's is listed as usual; plan9 is refused
  const osOk: Record<string, (r: any) => boolean> = { "other-os --manifest": (r) => r.status === 0 && r.said, "other-os asked for": (r) => r.status === 2 && r.said,
    "other-os tally": (r) => r.said, "this-os --manifest": (r) => r.status === 0 && r.said, "bad-os --manifest": refused };
  check("PG31c // gate: os= — another OS's suite is not this OS's gate (not in --manifest), is named with its os when asked for, and the tally lists it as not run on this OS; one naming this OS is an ordinary suite; an OS that isn't one is refused",
    Object.keys(osKey).length === 5 && Object.entries(osOk).every(([k, f]) => osKey[k] && f(osKey[k])), Object.fromEntries(Object.entries(osKey).map(([k, r]) => [k, osOk[k]?.(r) ? "ok" : r])));
  const gotNM = Object.fromEntries(Object.entries(nearMiss).map(([k, r]) => [k, refused(r) ? "refused" : r]));
  check("PG31b near-miss and misplaced gate comments across the whole file (case mismatch, missing colon, block comment, and // gate: below line 20) are all refused loudly",
    Object.keys(nearMiss).length === 4 && Object.values(nearMiss).every(refused), gotNM);
  check("PG44 run.ts collects FLAKY lines emitted via suite().flaky / suite().retry into tally+receipt (keeping duplicates under #2), records GITHUB_RUN_ATTEMPT (and prints rerun when > 1), fails on --strict-flaky or GATE_STRICT_FLAKY=1, and suite().retry clamps max to 1..3 and fails by name on exhaustion",
    flakyRun?.normal?.status === 0 && /attempt\s+2 \(rerun/.test(flakyRun.normal.out) && /flaky, retried: 2/.test(flakyRun.normal.out)
      && flakyRun.normal.rec?.runAttempt === 2 && flakyRun.normal.rec?.flaky?.["flaky-demo/F1"] === "starved, 2 attempts" && flakyRun.normal.rec?.flaky?.["flaky-demo/F1#2"] === "starved again, 3 attempts"
      && flakyRun?.strictFlag?.status === 1 && flakyRun.strictFlag.rec?.verdict === "FAILED" && flakyRun.strictFlag.rec?.runAttempt === null
      && flakyRun.strictFlag.rec?.suites?.[0]?.status === "fail" && flakyRun.strictFlag.rec?.flaky?.["flaky-demo/F1"] === "starved, 2 attempts"
      && flakyRun?.strictEnv?.status === 1
      && flakyRun?.exhaust?.status === 1 && /FAIL F2: inconclusive on all 3 attempts \(always starved\)/.test(flakyRun.exhaust.out) && /\[flaky-exhaust\] 1 passed, 1 failed/.test(flakyRun.exhaust.out) && !/flaky, retried: [1-9]/.test(flakyRun.exhaust.out),
    { normal: flakyRun?.normal && { status: flakyRun.normal.status, rec: flakyRun.normal.rec && { verdict: flakyRun.normal.rec.verdict, runAttempt: flakyRun.normal.rec.runAttempt, flaky: flakyRun.normal.rec.flaky } },
      strictFlag: flakyRun?.strictFlag && { status: flakyRun.strictFlag.status, rec: flakyRun.strictFlag.rec && { verdict: flakyRun.strictFlag.rec.verdict, runAttempt: flakyRun.strictFlag.rec.runAttempt, suiteStatus: flakyRun.strictFlag.rec.suites?.[0]?.status, flaky: flakyRun.strictFlag.rec.flaky } },
      strictEnv: flakyRun?.strictEnv?.status, exhaust: flakyRun?.exhaust && { status: flakyRun.exhaust.status, out: flakyRun.exhaust.out.slice(-400) } }); }

{ // PG41: the kernel's process list is read at its offsets (next 0, start 32, id 80, parent 88), whatever the fields around them hold, to its last entry
  const dv = new DataView(new ArrayBuffer(600));
  for (const [e, next, born, pid, ppid] of [[0, 264, 5000n, 4242n, 777n], [264, 0, 6000n, 4246n, 4242n]] as const) {
    for (let at = 8; at < 256; at += 8) dv.setBigUint64(e + at, BigInt(at), true);
    dv.setUint32(e, next, true); dv.setBigUint64(e + 32, born, true); dv.setBigUint64(e + 80, pid, true); dv.setBigUint64(e + 88, ppid, true); }
  const r = PG.decodeProcesses(dv).map((x) => [x.pid, x.ppid, x.born]);
  check("PG41 a Windows process list is read to its last entry, each as its own id, parent and start, not a neighbouring field", JSON.stringify(r) === "[[4242,777,5000],[4246,4242,6000]]", r); }
if (win) { // PG32: the in-process snapshot is what answers on Windows, and it sees a suite's tree as Win32_Process does
  // the child names the process it started once it has: the tree is whole from then on (its console host may still be arriving)
  const script = "const {spawn}=require('node:child_process'); const g=spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{stdio:'ignore'}); console.log('grandchild '+g.pid); setInterval(()=>{},1000);";
  const child = spawn(process.execPath, ["-e", script], { stdio: ["ignore", "pipe", "ignore"], windowsHide: true });
  let said = ""; child.stdout!.on("data", (b) => { said += b.toString(); });
  await tryUntil("the suite's process has started its own", () => /grandchild \d+/.test(said), { ms: 10_000 });
  const grand = Number(said.match(/grandchild (\d+)/)?.[1] ?? NaN);   // NaN when it never said: the row then fails below, after the kill
  // the snapshot itself, never [] standing in for a table that didn't answer: a read that fails is no evidence of anything
  const table = () => { const t = PG.kernelTable(); if (!t?.some((r) => r.pid === process.pid)) throw new Error("the snapshot gave no table with this process in it"); return t; };
  const tree = (t: PG.Row[]) => suiteMembers(child.pid!, t, "win32").sort((a, b) => a - b);
  await tryUntil("the snapshot sees the process the suite started", () => tree(table()).includes(grand), { ms: 5000 });
  const t0 = performance.now(); const snap = await PG.processTableAsync("win32"); const ms = performance.now() - t0, source = PG.winTable.source;
  const viaSnap = tree(snap);
  const ps = spawnSync("powershell.exe", ["-NoProfile", "-Command", "Get-CimInstance Win32_Process | ForEach-Object { \"$($_.ProcessId) $($_.ParentProcessId) $(if ($_.CreationDate) { $_.CreationDate.ToFileTimeUtc() })\" }"], { encoding: "utf8", timeout: 60_000 });
  const viaWmi = tree(parseWinTable(ps.stdout ?? ""));
  // read after WMI's. Nothing here kills any of the tree, so it only grows (a console host may join between any two reads):
  // snapshot ⊆ WMI ⊆ the next snapshot holds exactly when neither reader misses a process the other sees
  let later: number[] = []; try { later = tree(table()); } catch { /* later stays [], and the row fails */ }
  const me = snap.find((r) => r.pid === process.pid), within = (x: number[], y: number[]) => x.every((p) => y.includes(p));
  const bornOf = (p: number) => snap.find((r) => r.pid === p)?.born, bornInOrder = bornOf(process.pid)! < bornOf(child.pid!)! && bornOf(child.pid!)! < bornOf(grand)!;   // false when any birth wasn't read
  await PG.killSuiteAsync(child.pid!, "SIGKILL", "win32");
  let after: number[] | null = null; await tryUntil("none of the suite's processes is left", () => !(after = tree(table())).length, { ms: 5000, step: 200 });
  check("PG32 (win32) the process table is the kernel's snapshot, read in process (not PowerShell); it finds a suite's whole tree as Win32_Process does (snapshot ⊆ WMI ⊆ the next snapshot), it knows when each was born, and the kill it drives leaves none of it in a snapshot that answered",
    source === "kernel" && viaSnap.includes(child.pid!) && viaSnap.includes(grand) && within(viaSnap, viaWmi) && within(viaWmi, later) && me?.ppid === process.ppid && bornInOrder && after !== null && (after as number[]).length === 0,
    { source, ms: Math.round(ms), grand, viaSnap, viaWmi, later, bornInOrder, after, me, ppid: process.ppid });
} else na("PG32 the Windows process table read in process", "Windows only; PG41 checks the entry's layout here");

{ // PG34: what a suite left running is asked again until it is gone or `ms` is up (a process still leaving is not a leftover)
  const S = (PG as any).stillRunning as undefined | ((read: () => number[] | null | Promise<number[] | null>, o?: { ms?: number; step?: number }) => Promise<number[]>);
  const reads = (seq: (number[] | null)[]) => { let n = 0; return { read: () => seq[Math.min(n++, seq.length - 1)], n: () => n }; };
  const going = reads([[7, 8], [8], []]), staying = reads([[9]]), clean = reads([[]]), unread = reads([null]);
  const t0 = performance.now(), a = await S?.(going.read, { ms: 2000, step: 5 }), aMs = performance.now() - t0;
  const t1 = performance.now(), b = await S?.(staying.read, { ms: 150, step: 5 }), bMs = performance.now() - t1;
  const c = await S?.(clean.read, { ms: 2000, step: 5 }), d = await S?.(unread.read, { ms: 2000, step: 5 }), once = await S?.(reads([[7, 8], []]).read, { ms: 0 });
  check("PG34 a suite's leftovers are read again until none is left or the wait is up: a process on its way out as the suite ends is not one, a process that stays is; a suite that left nothing is asked once, a group that can't be read counts none, and with no wait (POSIX) the first reading stands",
    a?.length === 0 && going.n() === 3 && aMs < 1000 && JSON.stringify(b) === "[9]" && bMs >= 150 && c?.length === 0 && clean.n() === 1 && d?.length === 0 && unread.n() === 1 && JSON.stringify(once) === "[7,8]",
    { a, asked: going.n(), aMs: Math.round(aMs), b, bMs: Math.round(bMs), cleanAsked: clean.n(), d, once }); }
{ // PG42: a leftover read that gives null (a job too big or too broken to list) counts none, and says so once on stderr
  const mod = fileURLToPath(new URL("../../server/proc-group.ts", import.meta.url));
  const src = `const P=require(${JSON.stringify(mod)}); (async()=>{ const a=await P.stillRunning(()=>[],{ms:0}); const b=await P.stillRunning(()=>null,{ms:0}); const c=await P.stillRunning(()=>null,{ms:0}); console.log(JSON.stringify([a,b,c])); })();`;
  const r = spawnSync(process.execPath, ["-e", src], { encoding: "utf8", env: { ...process.env, BUN_RUNTIME_TRANSPILER_CACHE_PATH: "0" }, timeout: 30_000 });
  const said = (r.stderr ?? "").split("\n").filter((l) => l.startsWith("[procgroup]"));
  check("PG42 a suite's processes that can't be listed count as none and say so on stderr, once per process; a list that reads empty says nothing",
    r.status === 0 && r.stdout.trim() === "[[],[],[]]" && said.length === 1 && /could not be listed/.test(said[0]), { status: r.status, out: r.stdout.trim(), said }); }

// ---- PG35–PG39: the job object, on real Windows processes ----
const J = (PG as any).winJob as undefined | ((pid: number, o?: { killOnClose?: boolean }) => null | { members(): number[] | null; kill(): void; close(): void });
const snapshot = () => { const t = PG.kernelTable(); if (!t?.some((r) => r.pid === process.pid)) throw new Error("the snapshot gave no table with this process in it"); return t; };
const running = (pid: number) => snapshot().some((r) => r.pid === pid);
const IDLE = "setInterval(()=>{},1000)";
/** A stand-in suite: starts `kid` detached, says its id, and exits after `ms` (or stays, ms 0). */
const suiteScript = (kid: string, ms: number) => `const {spawn}=require('node:child_process'); const g=spawn(process.execPath,['-e',${JSON.stringify(kid)}],{stdio:'ignore',detached:true,windowsHide:true}); console.log('kid '+g.pid); ${ms ? `setTimeout(()=>process.exit(0),${ms})` : IDLE};`;   // win32 leaf: it must outlive the suite (attached, it would die in Bun's kill-on-close job); PG35-PG38, PG40 are Windows-only
const startSuite = (script: string) => { const c = spawn(process.execPath, ["-e", script], { stdio: ["ignore", "pipe", "ignore"], windowsHide: true });
  let said = ""; c.stdout!.on("data", (b) => { said += b.toString(); }); const closed = new Promise((r) => c.on("close", r));
  return { c, closed, kid: () => Number(said.match(/kid (\d+)/)?.[1] ?? NaN), say: () => said }; };
if (win) { // PG35: a process still leaving as its suite exits is in the job at once and not a leftover once gone; one that stays is, and the job's kill takes it
  const S = (PG as any).stillRunning as (read: () => number[] | null, o?: { ms?: number; step?: number }) => Promise<number[]>;
  const leaving = startSuite(suiteScript("setTimeout(()=>{},3000)", 300)), lj = J?.(leaving.c.pid!); await leaving.closed;
  const atOnce = lj?.members() ?? null, settled = lj ? await S?.(() => lj.members(), { ms: 20_000 }) : undefined; lj?.close();
  const staying = startSuite(suiteScript(IDLE, 300)), sj = J?.(staying.c.pid!); await staying.closed;
  const left = sj ? await S?.(() => sj.members(), { ms: 400 }) : undefined; sj?.kill();
  const gone = await tryUntil("the process that stayed is killed", () => !running(staying.kid()), { ms: 5000, step: 100 }); sj?.close();
  if (!gone && Number.isFinite(staying.kid())) spawnSync("taskkill", ["/PID", String(staying.kid()), "/F"], { stdio: "ignore" });   // the row has failed; nothing of it outlives the suite
  check("PG35 (win32) a process still leaving as its suite exits is in the suite's job at once and is not a leftover once it has gone; one that stays is, and the job's kill takes it",
    !!atOnce?.includes(leaving.kid()) && settled?.length === 0 && JSON.stringify(left) === JSON.stringify([staying.kid()]) && !!gone, { leaving: leaving.kid(), atOnce, settled, staying: staying.kid(), left, gone });
} else na("PG35 a leaving process is not a leftover, on real Windows processes", "Windows only; PG34 checks the rule here");

if (win) { // PG36: the suite exits, the process it started exits, and what THAT started stays: no walk by parent ids from the suite reaches it
  const mid = `const {spawn}=require('node:child_process'); const g=spawn(process.execPath,['-e',${JSON.stringify(IDLE)}],{stdio:'ignore',detached:true,windowsHide:true}); require('node:fs').writeFileSync(process.env.PG36_OUT,String(g.pid)); setTimeout(()=>process.exit(0),300);`;   // win32 leaf: it must outlive its parent (PG36, Windows-only)
  const out = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "pg36-")), "pid"); process.env.PG36_OUT = out;
  const s = startSuite(suiteScript(mid, 200)), job = J?.(s.c.pid!); await s.closed;
  await tryUntil("the process the suite started has started its own and left", () => fs.existsSync(out) && !running(s.kid()), { ms: 10_000, step: 100 });
  const great = Number(fs.existsSync(out) ? fs.readFileSync(out, "utf8") : NaN), byWalk = suiteMembers(s.c.pid!, snapshot(), "win32"), inJob = job?.members() ?? null, alive = running(great);
  job?.kill(); const gone = await tryUntil("the job's kill takes it", () => !running(great), { ms: 5000, step: 100 }); job?.close();
  if (!gone && Number.isFinite(great)) spawnSync("taskkill", ["/PID", String(great), "/F"], { stdio: "ignore" });
  check("PG36 (win32) a process whose parent and grandparent (the suite) have both exited is still in the suite's job, though the walk by parent ids from the suite no longer reaches it; the job's kill takes it",
    alive && !byWalk.includes(great) && JSON.stringify(inJob) === JSON.stringify([great]) && !!gone, { suite: s.c.pid, kid: s.kid(), great, byWalk, inJob, alive, gone });
} else na("PG36 a leftover out of reach of the parent-id walk is in the job", "Windows only");

if (win) { // PG37: a bystander whose parent id is a dead process's. A suite that came to hold that id would own it by the walk; it is in no suite's job
  const launcher = startSuite(suiteScript(IDLE, 200)); await launcher.closed;   // not a suite: it starts the bystander and exits, leaving its id on it
  const bystander = launcher.kid(), deadId = launcher.c.pid!;
  const s = startSuite(suiteScript(IDLE, 0)), job = J?.(s.c.pid!);
  await tryUntil("the suite has started its own process", () => Number.isFinite(s.kid()), { ms: 10_000 });
  const t = snapshot(), claimedByWalk = suiteMembers(deadId, t, "win32"), inJob = [...(job?.members() ?? [])].sort((a, b) => a - b), want = [s.c.pid!, s.kid()].sort((a, b) => a - b);
  // (the job may also hold a console host the suite's process was given: the suite's two are in it, the bystander is not)
  job?.kill(); const suiteGone = await tryUntil("the job's kill takes the suite and what it started", () => !running(s.c.pid!) && !running(s.kid()), { ms: 5000, step: 100 }); job?.close();
  const bystanderAlive = running(bystander);
  for (const p of [...(bystanderAlive ? [bystander] : []), ...(suiteGone ? [] : [s.c.pid!, s.kid()].filter(running))]) if (Number.isFinite(p)) spawnSync("taskkill", ["/PID", String(p), "/F"], { stdio: "ignore" });   // by its own id: this row started each of them
  check("PG37 (win32) a process that was running before the suite, whose parent id is a dead process's, is what a walk from that id calls its own; it is not in the suite's job and the job's kill leaves it running",
    claimedByWalk.includes(bystander) && want.every((p) => inJob.includes(p)) && !inJob.includes(bystander) && !!suiteGone && bystanderAlive, { deadId, bystander, claimedByWalk, inJob, want, suiteGone, bystanderAlive });
} else na("PG37 a bystander under a dead parent id is not the suite's", "Windows only");

if (win) { // PG38: a gate that dies takes its suite with it: the job is killed when its last handle closes
  const holder = `const PG=require(${JSON.stringify(fileURLToPath(new URL("../gate/proc-group.ts", import.meta.url)))}); const {spawn}=require('node:child_process'); const c=spawn(process.execPath,['-e',${JSON.stringify(IDLE)}],{stdio:'ignore',windowsHide:true,detached:true}); console.log('kid '+c.pid); let j=null; try { j=PG.winJob(c.pid,{killOnClose:process.argv[1]==='close'}); } catch {} console.log('job '+!!j); setTimeout(()=>process.exit(0),300);`;   // win32: the stand-in suite outlives its holder unless the job kills it (PG38, Windows-only)
  const run1 = async (mode: string) => { const c = spawn(process.execPath, ["-e", holder, mode], { stdio: ["ignore", "pipe", "ignore"], windowsHide: true }); let said = ""; c.stdout!.on("data", (b) => { said += b.toString(); });
    await new Promise((r) => c.on("close", r)); const kid = Number(said.match(/kid (\d+)/)?.[1] ?? NaN), made = /job true/.test(said);
    const gone = Number.isFinite(kid) && !!(await tryUntil("the suite goes with its gate", () => !running(kid), { ms: 3000, step: 100 }).catch(() => false));
    if (Number.isFinite(kid) && !gone) spawnSync("taskkill", ["/PID", String(kid), "/F"], { stdio: "ignore" }); return { kid, made, gone }; };
  const withLimit = await run1("close"), without = await run1("keep");
  check("PG38 (win32) a job made with killOnClose is killed when the process holding it exits (a gate that dies takes its suite with it); made without, as the server's one-shots are, its processes are left running",
    withLimit.made && withLimit.gone && without.made && !without.gone, { withLimit, without });
} else na("PG38 a dying gate's job is killed with it", "Windows only");

if (win) { // PG40: the real run.ts on a stand-in suite (top of this file) whose leftover's parent has exited: the count and both kills are the job's
  const RUN = fileURLToPath(new URL("../gate/run.ts", import.meta.url)), root = fileURLToPath(new URL("../../", import.meta.url));
  const launcher = startSuite(suiteScript(IDLE, 200)); await launcher.closed; const bystander = launcher.kid();   // running before either gate, under a dead parent id
  const gate = async (mode: "exit" | "hang") => {
    const out = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "pg40-")), "pid");
    const c = spawn(process.execPath, [RUN, "proc-group"], { cwd: root, env: { ...process.env, PG40_STANDIN: mode, PG40_OUT: out, PROTOCOL_TIMEOUT_SCALE: "0.04" }, stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
    let said = ""; c.stdout!.on("data", (b) => { said += b.toString(); }); c.stderr!.on("data", (b) => { said += b.toString(); });
    const code = await new Promise((r) => c.on("close", r));
    const left = Number(fs.existsSync(out) ? fs.readFileSync(out, "utf8") : NaN), line = said.split("\n").find((l) => /^== proc-group /.test(l))?.trim() ?? said.slice(-300);
    const gone = Number.isFinite(left) && !!(await tryUntil("what the stand-in left is gone once its gate has ended", () => !running(left), { ms: 5000, step: 100 }));
    if (Number.isFinite(left) && !gone) spawnSync("taskkill", ["/PID", String(left), "/F"], { stdio: "ignore" });   // the row has failed; nothing of it outlives the suite
    return { code, left, gone, line, counted: Number(line.match(/killed (\d+) leftover/)?.[1] ?? 0), noJob: /could not create Windows job object/.test(said) };
  };
  const ended = await gate("exit"), hung = await gate("hang"), bystanderAlive = running(bystander);
  if (Number.isFinite(bystander) && bystanderAlive) spawnSync("taskkill", ["/PID", String(bystander), "/F"], { stdio: "ignore" });   // only while it lives: a dead id may already be someone else's
  check("PG40 (win32) under the real run.ts, a suite that exits leaving a process whose parent has gone has it counted as a leftover and killed; one that hangs has it killed with it at the timeout, so none is left to count; neither run says it had no job, and a process that ran before both is still running",
    ended.gone && ended.counted >= 1 && / FAIL \(exit 3\)/.test(ended.line) && hung.gone && hung.counted === 0 && /timed out after/.test(hung.line) && !ended.noJob && !hung.noJob && bystanderAlive, { ended, hung, bystander, bystanderAlive });
} else na("PG40 the real run.ts counts and kills a leftover through the suite's job", "Windows only; PG39 checks run.ts's text here");

{ // PG39: run.ts keeps each suite in a job on Windows, and with no job does what main does. Each pin is a whole statement, so one left in a dead branch doesn't pass
  const text = (rel: string) => fs.readFileSync(new URL(rel, import.meta.url), "utf8").replace(/\r\n/g, "\n");   // a Windows checkout may carry CRLF
  const rs = text("../gate/run.ts"), pg = text("../../server/proc-group.ts"), os1 = text("../../server/one-shot.ts");
  const pins: [string, boolean][] = [
    ["the job is made right after the spawn (Windows, killOnClose)", /const child = spawn\([^\n]*\n\s*const job = process\.platform === "win32" && child\.pid \? winJob\(child\.pid, \{ killOnClose: true \}\) : null;/.test(rs)],
    ["a suite with no job says so", rs.split("could not create Windows job object").length === 2 && /\n  currentJob = job;\n  if \(!job && process\.platform === "win32" && child\.pid\) console\.log\(`\[gate\] \$\{name\}: could not create Windows job object/.test(rs)],
    ["the timeout's kill is the job's, and only with no job the walk's", /setTimeout\(\(\) => \{ timedOut = true; if \(job\) return job\.kill\(\); void killGroup\(child\.pid!, "SIGTERM", \{ exited: gone \}\);/.test(rs)],
    ["the gate's own exit kills the job, and only with no job starts a kill by the suite's id", /const c = current; current = null; if \(c && c\.exitCode == null && c\.signalCode == null\) \{ if \(currentJob\) currentJob\.kill\(\); else killSuiteAtExit\(c\.pid\); \}/.test(rs)],
    ["the leftovers are the job's members, and only with no job the walk's", /const left = !child\.pid \? \[\] : job \? await stillRunning\(\(\) => job\.members\(\)\) : await stillRunning\(\(\) => suiteMembersAsync\(child\.pid!\), /.test(rs)],
    ["the job is killed, closed and forgotten in one step; with no job the sweep is main's", /\n  if \(job\) \{ job\.kill\(\); job\.close\(\); currentJob = current = null; \}[^\n]*\n  else if \(child\.pid\) await killGroup\(child\.pid, "SIGKILL", \{ exited: \(\) => !stuck \|\| gone\(\) \}\);/.test(rs)],
    ["nothing kills a leftover by an id of its own", !/killGroup\(p,/.test(rs) && !/startedSince|before: was/.test(rs + pg)],
    ["the server's one-shots use the same winJob", /export function winJob\(/.test(pg) && /import \{[^}]*\bwinJob\b[^}]*\} from "\.\/proc-group\.ts"/.test(os1) && !/function winJob/.test(os1)],
  ];
  check("PG39 run.ts makes the job right after the spawn (Windows, killOnClose) and says so when it can't; the timeout's kill, the gate's own exit, the leftover count and the last kill are the job's, which is forgotten as it is closed; with no job each is main's, from the suite's id, and nothing kills a leftover by an id of its own; the server's one-shots use the same winJob",
    pins.every(([, ok]) => ok), { missing: pins.filter(([, ok]) => !ok).map(([what]) => what) });
}

{ // PG43: a deploy starts again an optional bot unit that stopped itself with 78 (EX_CONFIG: a refused join; its unit has
  // RestartPreventExitStatus=78), and checks it is up; a unit the operator stopped, or one that failed another way, stays as it is.
  // Runs the script's own restart block with systemctl and sudo shims on PATH that record each call and report the states set here.
  const dv = fs.readFileSync(new URL("../../deploy/deploy-vps.sh", import.meta.url), "utf8").split("\n");
  const i0 = dv.indexOf("sudo systemctl restart eidoverse eidoverse-mcpl"), i1 = dv.findIndex((l, i) => i > i0 && l.startsWith('for name in "${units[@]}"'));
  if (win || i0 < 0 || i1 < 0) { if (win) na("PG43 deploy revives a bot that exited 78", "bash"); else check("PG43 deploy-vps.sh's restart block is found", false, { i0, i1 }); }
  else {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pg43-")), bin = path.join(dir, "bin"), st = path.join(dir, "state"); fs.mkdirSync(bin); fs.mkdirSync(st);
    // state/<unit> = "active" | "inactive" | "failed <status>"; calls.log = every systemctl call
    fs.writeFileSync(path.join(bin, "sudo"), '#!/usr/bin/env bash\nexec "$@"\n', { mode: 0o755 });
    fs.writeFileSync(path.join(bin, "sleep"), "#!/usr/bin/env bash\n", { mode: 0o755 });
    fs.writeFileSync(path.join(bin, "systemctl"), `#!/usr/bin/env bash
S=${JSON.stringify(st)}; echo "$*" >> ${JSON.stringify(path.join(dir, "calls.log"))}
get() { cat "$S/$1" 2>/dev/null || echo inactive; }
case "$1" in
  restart) shift; for u in "$@"; do echo active > "$S/$u"; done ;;
  try-restart) shift; for u in "$@"; do [ "$(get "$u")" = active ] && echo active > "$S/$u"; done; exit 0 ;;
  start) echo active > "$S/$2" ;;
  reset-failed) echo inactive > "$S/$2" ;;
  is-active) u="\${@: -1}"; [ "$(get "$u")" = active ] ;;
  is-failed) u="\${@: -1}"; s=$(get "$u"); [ "\${s%% *}" = failed ] && { echo failed; exit 0; }; echo "\${s%% *}"; exit 1 ;;
  show) u="\${@: -1}"; s=$(get "$u"); [ "\${s%% *}" = failed ] && echo "\${s#* }" || echo 0 ;;
esac
`, { mode: 0o755 });
    for (const [u, v] of Object.entries({ "eido-chatbridge": "failed 78", "eido-stopped": "inactive", "eido-crashed": "failed 1" })) fs.writeFileSync(path.join(st, u), v + "\n");
    const block = dv.slice(i0, i1 + 1).join("\n");
    const r = spawnSync("bash", ["-c", `set -euo pipefail\nunits=(eidoverse eidoverse-mcpl); optional=(eido-chatbridge eido-stopped eido-crashed)\n${block}\necho "units: \${units[*]}"`],
      { cwd: dir, encoding: "utf8", env: { ...process.env, PATH: `${bin}:${process.env.PATH}` } });
    const calls = fs.existsSync(path.join(dir, "calls.log")) ? fs.readFileSync(path.join(dir, "calls.log"), "utf8").trim().split("\n") : [];
    const state = (u: string) => fs.readFileSync(path.join(st, u), "utf8").trim();
    const got = { status: r.status, calls, bridge: state("eido-chatbridge"), stopped: state("eido-stopped"), crashed: state("eido-crashed"), out: (r.stdout + r.stderr).slice(-300) };
    fs.rmSync(dir, { recursive: true, force: true });
    check("PG43 a deploy reset-fails and starts an optional unit that exited 78, checks it is up, and leaves an operator-stopped or otherwise-failed unit alone",
      r.status === 0 && calls.includes("reset-failed eido-chatbridge") && calls.includes("start eido-chatbridge") && got.bridge === "active"
      && /units: .*eido-chatbridge/.test(r.stdout) && calls.some((c) => /^is-active .*eido-chatbridge$/.test(c))
      && !calls.some((c) => /^(start|reset-failed) eido-(stopped|crashed)$/.test(c)) && got.stopped === "inactive" && got.crashed === "failed 1", got);
  }
}

{ // PG45–PG50: pure (no-spawn) unit rows for harness serverHealthy and doorHealthy
  const { serverHealthy, doorHealthy } = await import("../harness/harness.ts");
  const mockFetch = (fn: (url: string) => Response | Promise<Response>) =>
    ((input: string | URL | Request) => Promise.resolve(fn(typeof input === "string" ? input : input instanceof URL ? input.href : input.url))) as typeof fetch;

  const r1Server = await serverHealthy(9999, "n-ours", { fetchFn: mockFetch(() => Response.json({ ok: true, nonce: "n-ours", pid: 42 })) });
  const r1Probe = await serverHealthy(9999, "n-ours", { probe: "/version", fetchFn: mockFetch((u) => u.endsWith("/health") ? Response.json({ ok: true, nonce: "n-ours" }) : new Response("{}")) });
  const r1Door = await doorHealthy(9999, "n-ours", { fetchFn: mockFetch(() => new Response("ok n-ours\n")) });
  check("PG45 serverHealthy and doorHealthy return 'ours' when the nonce matches (and optional secondary probe is 200)",
    r1Server === "ours" && r1Probe === "ours" && r1Door === "ours", { r1Server, r1Probe, r1Door });

  const r2Server = await serverHealthy(9999, "n-ours", { fetchFn: mockFetch(() => Response.json({ ok: true, nonce: "n-other", pid: 99 })) });
  const r2Door = await doorHealthy(9999, "n-ours", { fetchFn: mockFetch(() => new Response("ok n-other\n")) });
  const r2Bare = await doorHealthy(9999, "n-ours", { fetchFn: mockFetch(() => new Response("ok\n")) });
  const r2SamePid = await serverHealthy(9999, "n-ours", { pid: 42, fetchFn: mockFetch(() => Response.json({ ok: true, nonce: "n-other", pid: 42 })) });
  check("PG46 serverHealthy and doorHealthy return 'other' for a foreign or missing nonce, and serverHealthy returns an Error when our own pid echoes another nonce",
    r2Server === "other" && r2Door === "other" && r2Bare === "other" && r2SamePid instanceof Error && /another sequencer's nonce/.test(r2SamePid.message),
    { r2Server, r2Door, r2Bare, r2SamePid: r2SamePid instanceof Error ? r2SamePid.message : r2SamePid });

  const r3Server = await serverHealthy(9999, "n-ours", { fetchFn: mockFetch(() => new Response("<html>200 ok</html>", { headers: { "content-type": "text/html" } })) });
  const r3Door = await doorHealthy(9999, "n-ours", { fetchFn: mockFetch(() => new Response("<html>200 ok</html>")) });
  check("PG47 serverHealthy and doorHealthy return 'other' on a non-JSON / HTML 200 response body",
    r3Server === "other" && r3Door === "other", { r3Server, r3Door });

  let r4Err: string | null = null;
  let r4Server: unknown = null;
  try {
    r4Server = await serverHealthy(9999, "n-ours", { fetchFn: mockFetch(() => new Response("null", { headers: { "content-type": "application/json" } })) });
  } catch (e) { r4Err = String(e); }
  check("PG48 serverHealthy returns 'other' on a JSON null response body (never throws TypeError on h?.nonce)",
    r4Err === null && r4Server === "other", { r4Server, r4Err });

  const r5Server = await serverHealthy(9999, "n-ours", { fetchFn: mockFetch(() => new Response("Internal Server Error", { status: 500 })) });
  const r5Door = await doorHealthy(9999, "n-ours", { fetchFn: mockFetch(() => new Response("Internal Server Error", { status: 500 })) });
  const r5Probe500 = await serverHealthy(9999, "n-ours", { probe: "/version", fetchFn: mockFetch((u) => u.endsWith("/health") ? Response.json({ ok: true, nonce: "n-ours" }) : new Response("booting", { status: 500 })) });
  check("PG49 HTTP 500 on /health or /healthz returns 'other'; HTTP 500 on the secondary probe after our nonce matched returns 'starting'",
    r5Server === "other" && r5Door === "other" && r5Probe500 === "starting", { r5Server, r5Door, r5Probe500 });

  const failFetch = mockFetch(() => Promise.reject(new Error("ECONNREFUSED")));
  const r6Server = await serverHealthy(9999, "n-ours", { fetchFn: failFetch });
  const r6Door = await doorHealthy(9999, "n-ours", { fetchFn: failFetch });
  check("PG50 connection refused / fetch throws returns 'starting' for both serverHealthy and doorHealthy",
    r6Server === "starting" && r6Door === "starting", { r6Server, r6Door });
}

{ // PG51: ownChild signal reaping — SIGINT (130), SIGTERM (143), SIGHUP (129) exit with 128+sig, run beforeSignalExit hooks, and reap owned sleepers
  if (win) na("PG51 ownChild signal reaping (SIGINT 130, SIGTERM 143, SIGHUP 129) and beforeSignalExit hook", "POSIX signals");
  else {
    const HURL = new URL("../harness/harness.ts", import.meta.url).href;
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pg51-"));
    const childScript = path.join(tmp, "owner.ts");
    fs.writeFileSync(childScript, `import fs from "node:fs";
import { ownChild, beforeSignalExit } from ${JSON.stringify(HURL)};
const hookOut = process.env.PG51_HOOK;
if (hookOut) beforeSignalExit((sig, code) => { fs.writeFileSync(hookOut, sig + ":" + code); });
const sleeper = ownChild(Bun.spawn([process.execPath, "-e", "setInterval(() => {}, 1000)"], { stdin: "ignore", stdout: "ignore", stderr: "ignore" }));
console.log("SLEEPER " + sleeper.pid);
await new Promise(() => {});
`);
    // processTable() skips zombies: in a container/PID namespace where PID 1 does not reap orphans immediately,
    // a SIGKILL'd grandchild stays <defunct> (Z) and still answers kill(pid, 0), even though it is already dead.
    const live = (pid: number) => processTable().some((r) => r.pid === pid && !r.zombie);
    const results: Record<string, any> = {};
    try {
      for (const [sig, wantCode, withHook] of [["SIGINT", 130, false], ["SIGTERM", 143, true], ["SIGHUP", 129, false]] as const) {
        const hookFile = withHook ? path.join(tmp, `hook-${sig}.txt`) : "";
        const p = Bun.spawn([process.execPath, childScript], {
          stdout: "pipe", stderr: "pipe",
          env: { ...process.env, BUN_RUNTIME_TRANSPILER_CACHE_PATH: "0", ...(hookFile ? { PG51_HOOK: hookFile } : {}) },
        });
        let out = "", err = "";
        void (async () => { for await (const c of p.stdout) out += new TextDecoder().decode(c); })();
        void (async () => { for await (const c of p.stderr) err += new TextDecoder().decode(c); })();
        const pidStr = await tryUntil(`owner prints sleeper pid (${sig})`, () => /SLEEPER (\d+)/.exec(out)?.[1] ?? (p.exitCode != null ? "EXITED" : null), { ms: 10_000 });
        const sleeperPid = pidStr && pidStr !== "EXITED" ? Number(pidStr) : 0;
        const aliveBefore = sleeperPid > 0 && live(sleeperPid);
        p.kill(sig);
        const code = await p.exited;
        const gone = sleeperPid > 0 && !!(await tryUntil(`sleeper reaped on ${sig}`, () => !live(sleeperPid), { ms: 5000, step: 50 }));
        if (sleeperPid > 0 && live(sleeperPid)) { try { process.kill(sleeperPid, "SIGKILL"); } catch { /* gone */ } }
        const hookSaw = hookFile && fs.existsSync(hookFile) ? fs.readFileSync(hookFile, "utf8") : null;
        results[sig] = { code, wantCode, sleeperPid, aliveBefore, gone, ...(withHook ? { hookSaw } : {}), ...(err ? { err: err.trim().slice(-200) } : {}) };
      }
    } finally { try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* best effort */ } }
    const okAll = (["SIGINT", "SIGTERM", "SIGHUP"] as const).every((s) => results[s]?.code === results[s]?.wantCode && results[s]?.aliveBefore && results[s]?.gone)
      && results.SIGTERM?.hookSaw === "SIGTERM:143";
    check("PG51 ownChild reaps owned children on SIGINT (130), SIGTERM (143) and SIGHUP (129), running beforeSignalExit hooks before exit",
      okAll, results);
  }
}

{ // PG52 (D-175): outputKeeper.addPipe buffers stdout and stderr per pipe so interleaved mid-line chunks never weld together and split verdicts
  const { outputKeeper } = await import("../gate/suites.ts");
  const k = outputKeeper(1000, 500);
  k.addPipe("stdout", "FAIL row1 ");
  k.addPipe("stderr", "unrelated stderr warn\n");
  k.addPipe("stdout", "expected x\n");
  k.addPipe("stderr", "trailing no newline");
  k.flush();
  const lines = k.lines();
  check("PG52 outputKeeper.addPipe keeps interleaved stdout and stderr chunks on separate lines and flushes trailing partials",
    lines.includes("FAIL row1 expected x") && lines.includes("unrelated stderr warn") && lines.includes("trailing no newline")
      && !lines.some((l) => l.includes("FAIL row1 unrelated")), { lines });
}

{ // PG53 (E-28): removeScratch retries transient Windows EBUSY handles and unlocks read-only dirs on POSIX
  const { removeScratch } = await import("../gate/suites.ts");
  const roRoot = fs.mkdtempSync(path.join(os.tmpdir(), "pg53-ro-"));
  const roSub = path.join(roRoot, "sub");
  fs.mkdirSync(roSub); fs.writeFileSync(path.join(roSub, "locked.txt"), "locked");
  let removed = false;
  if (process.platform === "win32") {
    const holder = Bun.spawn([process.execPath, "-e", "console.log('ready'); setTimeout(() => {}, 250)"], { cwd: roRoot, stdout: "pipe", stderr: "ignore" });
    await holder.stdout.getReader().read();
    removed = removeScratch(roRoot, { label: "pg53", maxRetries: 25, retryDelay: 50 });
    await holder.exited;
  } else {
    fs.chmodSync(roSub, 0o555);
    removed = removeScratch(roRoot, { label: "pg53", maxRetries: 2, retryDelay: 10 });
  }
  const gone = !fs.existsSync(roRoot);
  if (!gone) { try { fs.chmodSync(roSub, 0o700); fs.rmSync(roRoot, { recursive: true, force: true }); } catch { /* best effort */ } }
  check("PG53 removeScratch removes a read-only subdir (POSIX) or transiently busy dir (Windows)",
    removed && gone, { removed, gone });
}

{ // PG54 (reapAtExit Chromium helper race, #541 Ubuntu shard 4): on POSIX a browser's helper grandchild outlives a plain
  // child.kill('SIGKILL') and can write back into the profile dir after rmSync finishes. reapAtExit must kill the child's
  // entire descendant tree and wait for every killed process to exit before removing the profile.
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pg54-"));
  const profile = path.join(tmp, "profile");
  fs.mkdirSync(profile);
  const chromeUrl = new URL("../gate/chrome.ts", import.meta.url).href;
  const helperFile = path.join(tmp, "helper.js");
  const parentFile = path.join(tmp, "parent.js");
  const probeFile = path.join(tmp, "probe.ts");
  const readyFile = path.join(tmp, "ready.json");
  // Helper simulates a Chromium GPU/storage subprocess that writes into `profile` 180 ms after the probe exits if still alive.
  fs.writeFileSync(helperFile, `const fs = require("node:fs"), path = require("node:path");
const profile = process.argv[2], ready = process.argv[3];
fs.writeFileSync(ready + ".tmp", JSON.stringify({ helperPid: process.pid }));
fs.renameSync(ready + ".tmp", ready);
setTimeout(() => { try { fs.mkdirSync(profile, { recursive: true }); fs.writeFileSync(path.join(profile, "late.txt"), "recreated"); } catch {} }, 180);
setTimeout(() => process.exit(0), 30_000);
`);
  fs.writeFileSync(parentFile, `const { spawn } = require("node:child_process");
spawn(process.execPath, [process.argv[2], process.argv[3], process.argv[4]], { stdio: "ignore", windowsHide: true });
setTimeout(() => process.exit(0), 30_000);
`);
  const waitUrl = new URL("../gate/wait.ts", import.meta.url).href;
  fs.writeFileSync(probeFile, `import { spawn } from "node:child_process"; import fs from "node:fs";
import { reapAtExit } from ${JSON.stringify(chromeUrl)};
import { tryUntil } from ${JSON.stringify(waitUrl)};
const child = spawn(process.execPath, [${JSON.stringify(parentFile)}, ${JSON.stringify(helperFile)}, ${JSON.stringify(profile)}, ${JSON.stringify(readyFile)}], { stdio: "ignore", windowsHide: true });
reapAtExit(child, ${JSON.stringify(profile)});
await tryUntil("helper writes ready file", () => fs.existsSync(${JSON.stringify(readyFile)}), { ms: 10_000, step: 20 });
process.exit(0);
`);
  let helperPid = 0, profileLeft = true, helperAlive = true, exitCode = -1;
  try {
    const r = spawnSync(process.execPath, [probeFile], { encoding: "utf8", timeout: 30_000, windowsHide: true, env: { ...process.env, BUN_RUNTIME_TRANSPILER_CACHE_PATH: "0" } });
    exitCode = r.status ?? -1;
    try { helperPid = JSON.parse(fs.readFileSync(readyFile, "utf8")).helperPid || 0; } catch {}
    // Give any surviving helper past its 180 ms timer to recreate the profile
    await pause("surviving helper would recreate profile within 180 ms", 320);
    profileLeft = fs.existsSync(profile);
    helperAlive = helperPid > 0 && processTable().some((r) => r.pid === helperPid && !r.zombie);
    if (helperAlive) {
      if (process.platform === "win32") spawnSync("taskkill", ["/PID", String(helperPid), "/F"], { stdio: "ignore", windowsHide: true, timeout: 10_000 });
      else try { process.kill(helperPid, "SIGKILL"); } catch {}
    }
  } finally {
    try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {}
  }
  check("PG54 reapAtExit kills descendant helper processes before removing the profile so no surviving helper recreates it",
    exitCode === 0 && helperPid > 0 && !helperAlive && !profileLeft,
    { exitCode, helperPid, helperAlive, profileLeft });
}

done();
