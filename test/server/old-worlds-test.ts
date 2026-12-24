// test/server/old-worlds-test.ts — a world saved by the old protocol is FOUND, not skipped (the owner: "when someone tries to
// open a world saved by the old protocol, ping them with 'use the translator'").
//   O1–O4  oldWorldsIn(dir) over a scratch WORLDS_DIR holding a current world, a first-protocol world (log.jsonl), a
//          pre-names world and an empty directory: exactly the two old ones, each with its kind, a new name that collides
//          with nothing, and a command in world.ts's own usage
//   O5     the printed command WORKS: run as printed (the report hash filled in), it translates the
//          world IN PLACE (it keeps its name; the original log is kept beside it, the same bytes), and the world is no longer
//          old (run after O6 and O7: it consumes the old world they read)
//   O6     the boot notice: one block per world, NOT served, the command with this WORLDS_DIR, the "kept untouched" line,
//          and one summary line
//   O7     what a participant is told, for both kinds: plain words, no command line
//   O8     an ownerless world's printed commands claim it for the operator who runs them (EIDO_UPGRADER_ACCOUNT, --claim)
//   O9     shellWord: bash reads each word back as it was (no ~ expansion)
// usage: BUN_RUNTIME_TRANSPILER_CACHE_PATH=0 bun test/server/old-worlds-test.ts
// @ts-nocheck
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { oldWorldsIn, oldWorldAt, bootNotice, visitorText, shellWord } from "../../server/old-worlds.ts";
import { isWorldDir } from "../../server/live-host.ts";

const ROOT = path.resolve(import.meta.dir, "..", "..");
let pass = 0, fail = 0;
const ok = (cond: unknown, label: string, detail?: unknown) => {
  if (cond) { pass++; console.log(`  ok  ${label}`); }
  else { fail++; console.log(`  FAIL ${label}${detail !== undefined ? `\n       ${typeof detail === "string" ? detail : JSON.stringify(detail)}` : ""}`); }
};
const base = fs.mkdtempSync(path.join(process.env.PROTOCOL_SCRATCH ?? os.tmpdir(), "oldworlds sp-"));   // a space on purpose: the printed commands must quote WORLDS_DIR, and asRun must keep it whole (G4-184)
process.on("exit", () => { if (!process.env.PROTOCOL_KEEP) fs.rmSync(base, { recursive: true, force: true }); });
const W = path.join(base, "worlds"), OPT = path.join(base, "opt");
fs.mkdirSync(W, { recursive: true }); fs.mkdirSync(OPT, { recursive: true });
const tool = (args: string[], worlds = W) => { const r = Bun.spawnSync([process.execPath, "tools/world.ts", ...args], { cwd: ROOT,   // this bun, not PATH's (G2-089)
  env: { ...process.env, TRUST_NAMES: "1", WORLDS_DIR: worlds, OPT_DIR: OPT, BUN_RUNTIME_TRANSPILER_CACHE_PATH: "0" } });
  return { code: r.exitCode, out: r.stdout.toString() + r.stderr.toString() }; };

// a current world
ok(tool(["found", "garden", "--owner", "Ann"]).code === 0, "setup: a current world (garden)");
// a world saved by the first protocol: a log.jsonl of its verbs (the shape test/protocol/server-check.ts S6 translates)
const T0 = 1790000000000;
const L = [
  { actor: "world", verb: "grant", args: { id: "Ann", role: "owner", gen: true } },
  { actor: "Ann", verb: "spawn", args: { id: "lamp_1", lib: "test/table.glb", pos: [1, 0, 1], yaw: 0.5 } },
  { actor: "Ann", verb: "say", args: { text: "hello from the old days" } }];
fs.mkdirSync(path.join(W, "oldtown"));
const oldLog = path.join(W, "oldtown", "log.jsonl");
fs.writeFileSync(oldLog, L.map((e, k) => JSON.stringify({ seq: k, ts: T0 + k * 1000, ...e })).join("\n") + "\n");
const oldBytes = fs.readFileSync(oldLog);
// a log of the current family saved before the 2026-10-07 names pass: its genesis stated its number in its own field
ok(tool(["found", "prenamed", "--owner", "Ann"]).code === 0, "setup: a world to age into a pre-names one");
{ const f = path.join(W, "prenamed", "world.jsonl"); const lines = fs.readFileSync(f, "utf8").split("\n");
  const g = JSON.parse(lines[0]); const { v, ...rest } = g.body; g.body = { ...rest, version: v }; lines[0] = JSON.stringify(g);
  fs.writeFileSync(f, lines.join("\n")); }
// an empty directory, named where the first suggestion for oldtown would land
fs.mkdirSync(path.join(W, "oldtown-2"));

ok(isWorldDir(path.join(W, "garden")) && !isWorldDir(path.join(W, "prenamed")), "setup: garden is a current world, prenamed is not");

// ---- O1–O4 ----
const found = oldWorldsIn(W);
ok(JSON.stringify(found.map((o) => [o.name, o.kind]).sort()) === JSON.stringify([["oldtown", "translatable"], ["prenamed", "pre-names"]]),
  "O1 oldWorldsIn finds exactly the two old worlds, each with its kind (the current world, the empty dir and keys/ are not old worlds)", found.map((o) => [o.name, o.kind]));
const ot = found.find((o) => o.name === "oldtown"), pn = found.find((o) => o.name === "prenamed");
ok(ot?.file === path.join(W, "oldtown", "log.jsonl") && pn?.file === path.join(W, "prenamed", "world.jsonl"), "O2 each names the file it found", [ot?.file, pn?.file]);
ok(ot?.suggestedName === "oldtown-3" && pn?.suggestedName === "prenamed-2" && !fs.existsSync(path.join(W, ot.suggestedName)),
  "O3 the suggested new name collides with nothing on disk (oldtown-2 is taken, even though it is empty)", [ot?.suggestedName, pn?.suggestedName]);
{ // freeName lowercases legacy uppercase names and skips case-variant dirs on Linux too
  fs.mkdirSync(path.join(W, "UpperOld"));
  fs.writeFileSync(path.join(W, "UpperOld", "log.jsonl"), JSON.stringify({ seq: 0, ts: T0, actor: "Ann", verb: "say", args: { text: "hi" } }) + "\n");
  fs.mkdirSync(path.join(W, "UpperOld-2"));
  const uo = oldWorldAt(W, "UpperOld");
  ok(uo?.suggestedName === "upperold-3", "O3b freeName lowercases legacy uppercase names and skips case-variant dirs (UpperOld-2 → upperold-3)", uo?.suggestedName);
  fs.rmSync(path.join(W, "UpperOld"), { recursive: true, force: true });
  fs.rmSync(path.join(W, "UpperOld-2"), { recursive: true, force: true });
}
const unq = (x?: string) => x?.replace(/^'(.*)'$/s, "$1").replace(/'\\''/g, "'");   // sh() quotes a dir outside its safe set (any Windows path: "\\")
const CMD = /^EIDO_UPGRADER_ACCOUNT=<your-account> WORLDS_DIR=('(?:[^']|'\\'')*'|\S+) bun tools\/world\.ts translate ([a-z0-9_-]{1,64}) --dry-run --no-founder-key --claim$/i;
const m = CMD.exec(ot?.command ?? "");
ok(m && unq(m[1]) === W && m[2] === "oldtown", "O4 the command is world.ts's own usage, in place (R 10-17: links keep working), the DRY RUN first (review of PR #260 item 6), with this WORLDS_DIR filled in (no founder key: a translation names none, #260 rereview blocker 1)", ot?.command);
const APPROVE = /^EIDO_UPGRADER_ACCOUNT=<your-account> WORLDS_DIR=('(?:[^']|'\\'')*'|\S+) bun tools\/world\.ts translate ([a-z0-9_-]{1,64}) --no-founder-key --approved <[^>]+> --operator-only-no-owner --claim$/i;
const am = APPROVE.exec(ot?.approve ?? "");
ok(am && unq(am[1]) === W && am[2] === "oldtown", "O4 …and the second command translates bound to the approved report hash (a placeholder), on the operator's countersignature alone (no owner can be attested)", ot?.approve);
const pm = /^EIDO_UPGRADER_ACCOUNT=<your-account> WORLDS_DIR=('(?:[^']|'\\'')*'|\S+) bun tools\/world\.ts translate (<[a-z-]+>) ([a-z0-9_-]{1,64}) --dry-run --no-founder-key --claim$/i.exec(pn?.command ?? "");
ok(pm && unq(pm[1]) === W && pm[3] === "prenamed-2" && pm[2] !== "prenamed" && /found prenamed-2 --owner/.test(pn?.refound ?? "") && /translate <[a-z-]+> prenamed-2 --no-founder-key --approved <[^>]+> --operator-only-no-owner --claim$/.test(pn?.approve ?? ""),
  "O4 a pre-names world's command re-translates from its ORIGINAL old log (not itself), dry run then approved, and a refound is offered", [pn?.command, pn?.approve, pn?.refound]);
ok(oldWorldAt(W, "garden") === null && oldWorldAt(W, "oldtown-2") === null && oldWorldAt(W, "nowhere") === null && oldWorldAt(W, "oldtown")?.kind === "translatable",
  "O4 oldWorldAt answers one name: null for a current world, an empty dir and a missing one");

// ---- O6: the boot notice ----
{ const n = bootNotice(W); const blocks = n.split(/\n(?=\[boot\] old-format world)/);
  ok(blocks.length === 2 && /"oldtown"/.test(blocks[0] + blocks[1]) && /"prenamed"/.test(blocks[0] + blocks[1]), "O6 one block per old world", n);
  const b1 = blocks.find((b) => /"oldtown"/.test(b)) ?? "", b2 = blocks.find((b) => /"prenamed"/.test(b)) ?? "";
  ok(/NOT being served/.test(b1) && /NOT being served/.test(b2), "O6 each says it is NOT being served");
  ok(b1.includes(`EIDO_UPGRADER_ACCOUNT=<your-account> WORLDS_DIR=${shellWord(W)} bun tools/world.ts translate oldtown --dry-run --no-founder-key --claim`)
    && b1.includes(`EIDO_UPGRADER_ACCOUNT=<your-account> WORLDS_DIR=${shellWord(W)} bun tools/world.ts translate oldtown --no-founder-key --approved <the report hash the dry run printed> --operator-only-no-owner --claim`)
    && /<your-account> is your account as SERVER_OPERATORS lists it/.test(b1)
    && /no owner was attested/.test(b1) && !/--founder-key </.test(b1) && !/approve-sig/.test(b1)
    && /dry run writes nothing/.test(b1) && b1.indexOf("--dry-run") < b1.indexOf("--approved"), "O6 the translatable block carries both exact commands (in place): the dry run, then the translation bound to its approved hash", b1);
  ok(/re-translate/i.test(b2) && /refound/.test(b2) && b2.includes(`found prenamed-2 --owner`), "O6 the pre-names block says re-translate from its original, or refound", b2);
  ok(b1.includes("It keeps its name, so links to it keep working; the original log is kept untouched beside it as log.original.jsonl.")
    && b2.includes("the original log is kept untouched; translate into a new name, then point links at it (or rename the directories)"), "O6 each carries its kept-untouched line (in place: the name and links are kept)", [b1, b2]);
  ok(/^\[boot\] 2 world\(s\) need translating — see above$/m.test(n) && n.trimEnd().endsWith("see above"), "O6 one summary line, last", n.split("\n").at(-1));
  const empty = path.join(base, "none"); fs.mkdirSync(empty); tool(["found", "only", "--owner", "Ann"], empty);
  ok(bootNotice(empty) === "" && oldWorldsIn(empty).length === 0, "O6 a dir with no old world prints nothing");
  const ccNote = bootNotice(empty, [], [["Lampfall", "lampfall"]]);
  ok(/\[boot\] worlds "Lampfall" and "lampfall" are NOT being served/.test(ccNote) && /nothing was deleted/.test(ccNote) && /Rename or move\/archive/.test(ccNote),
    "O6b bootNotice prints the case-collision line naming both siblings, nothing deleted, and the operator next step", ccNote); }

// ---- O7: what a participant is told ----
{ const v1 = visitorText("oldtown", "translatable"), v2 = visitorText("prenamed", "pre-names");
  ok(v1 === `"oldtown" was saved by an older version of Eidoverse and needs a one-time conversion by whoever runs this server or the world's owner. Nothing is lost — the world's log is kept as it was.`, "O7 the translatable visitor text, verbatim", v1);
  ok(/^"prenamed" /.test(v2) && /whoever runs this server/.test(v2) && /kept as it was/.test(v2) && v2 !== v1.replace("oldtown", "prenamed"), "O7 the pre-names visitor text, in its own words", v2);
  ok([v1, v2].every((t) => !/\bbun\b|tools\/|world\.ts|translate |--/.test(t)), "O7 neither carries a command line", [v1, v2]);
  ok(oldWorldAt(W, "oldtown")?.visitor === v1 && oldWorldAt(W, "prenamed")?.visitor === v2, "O7 oldWorldAt carries the visitor text the join sends"); }

// ---- O5: the printed command, run ----
/** sh's word splitting for what shellWord prints: spaces split, '…' is literal (a spaced WORLDS_DIR stays one word: G4-184), \x is x */
const shWords = (cmd: string) => { const out: string[] = []; let w: string | null = null, q = false;
  for (let i = 0; i < cmd.length; i++) { const c = cmd[i];
    if (q) { if (c === "'") q = false; else w += c; }
    else if (c === " ") { if (w !== null) out.push(w); w = null; }
    else { w ??= ""; if (c === "'") q = true; else if (c === "\\" && i + 1 < cmd.length) w += cmd[++i]; else w += c; } }
  if (w !== null) out.push(w); return out; };
/** a printed command as a shell runs it: its leading NAME=value words are the environment (<your-account> filled in) */
const asRun = (cmd: string, account = "human:test:op") => { const argv = shWords(cmd.replaceAll("<your-account>", account)), env: Record<string, string> = {};
  while (/^[A-Z_]+=/.test(argv[0] ?? "")) { const [k, ...v] = argv.shift()!.split("="); env[k] = v.join("="); }
  return { argv, env }; };
/** what a shell would exec for that argv: its `bun` is the bun running this suite, which PATH may not hold (G2-089) */
const execOf = (argv: string[]) => argv[0] === "bun" ? [process.execPath, ...argv.slice(1)] : argv;
ok(JSON.stringify(shWords(`A='/t/it'\\''s a dir' bun x.ts 'two words'`)) === JSON.stringify(["A=/t/it's a dir", "bun", "x.ts", "two words"]),
  "O9 shWords keeps a quoted word with a space whole and reads the '\\'' escape, as sh does", shWords(`A='/t/it'\\''s a dir' bun x.ts 'two words'`));
{ const { argv, env } = asRun(ot?.command ?? "x=y bun");
  ok(argv[0] === "bun" && argv[1] === "tools/world.ts", "O5 the command runs world.ts", argv);
  const before = fs.readdirSync(path.join(W, "oldtown")).sort();
  const d = Bun.spawnSync(execOf(argv), { cwd: ROOT, env: { ...process.env, ...env, OPT_DIR: OPT, TRUST_NAMES: "1", BUN_RUNTIME_TRANSPILER_CACHE_PATH: "0" } });
  const dout = d.stdout.toString() + d.stderr.toString(); const hash = /^report-hash ([0-9a-f]{64})$/m.exec(dout)?.[1];
  ok(d.exitCode === 0 && !!hash && JSON.stringify(fs.readdirSync(path.join(W, "oldtown")).sort()) === JSON.stringify(before) && !isWorldDir(path.join(W, "oldtown")), "O5 the first command (the dry run) prints the report hash and writes nothing", { code: d.exitCode, hash, out: dout.slice(-300) });
  const { argv: argv2 } = asRun((ot?.approve ?? "x=y bun").replace(`--approved <the report hash the dry run printed>`, `--approved ${hash}`));
  const r = Bun.spawnSync(execOf(argv2), { cwd: ROOT, env: { ...process.env, ...env, OPT_DIR: OPT, TRUST_NAMES: "1", BUN_RUNTIME_TRANSPILER_CACHE_PATH: "0" } });
  const out = r.stdout.toString() + r.stderr.toString();
  ok(r.exitCode === 0 && /0 divergences/.test(out) && /approved by the operator/.test(out), "O5 the second, run as printed (the dry run's hash filled in), translates", out.slice(-600));
  ok(isWorldDir(path.join(W, "oldtown")) && !fs.existsSync(oldLog), "O5 …in place: oldtown itself is now a current world");
  ok(Buffer.compare(oldBytes, fs.readFileSync(path.join(W, "oldtown", "log.original.jsonl"))) === 0, "O5 …and the original log is kept beside it as log.original.jsonl, its bytes unchanged");
  ok(oldWorldAt(W, "oldtown") === null && oldWorldsIn(W).map((o) => o.name).join() === "prenamed", "O5 …and it is no longer an old world (only prenamed is left)", oldWorldsIn(W).map((o) => o.name)); }

// ---- O8: an ownerless world, its printed commands run: the operator who runs them claims it (no lockout) ----
{ fs.mkdirSync(path.join(W, "barn")); fs.writeFileSync(path.join(W, "barn", "log.jsonl"), JSON.stringify({ seq: 0, ts: T0, actor: "Pip", verb: "spawn", args: { id: "shed", lib: "test/table.glb" } }) + "\n");
  const o = oldWorldAt(W, "barn"), run = (cmd: string) => { const { argv, env } = asRun(cmd); const r = Bun.spawnSync(execOf(argv), { cwd: ROOT, env: { ...process.env, ...env, OPT_DIR: OPT, TRUST_NAMES: "", BUN_RUNTIME_TRANSPILER_CACHE_PATH: "0" } }); return r.stdout.toString() + r.stderr.toString(); };
  const hash = /^report-hash ([0-9a-f]{64})$/m.exec(run(o?.command ?? "x"))?.[1] ?? "none";
  const out = run((o?.approve ?? "x").replace(`--approved <the report hash the dry run printed>`, `--approved ${hash}`));
  ok(/^claimed: "barn" had no owner/m.test(out) && isWorldDir(path.join(W, "barn")), "O8 an ownerless world's printed commands, run with the operator's account filled in, make that operator its owner (the browser path's claim)", out.slice(-500)); }


// ---- O9: a shell word reads back as itself, with or without a tilde ----
if (process.platform === "win32") console.log("  n/a O9 a shell word reads back as itself (bash runs it; not on Windows)");
else { const words = ["/srv/worlds", "/srv/worlds:~/old", "~/worlds", "a=~/b", "/srv/my worlds", "/srv/it's"];
  const back = words.map((w) => Bun.spawnSync(["bash", "-c", `WORLDS_DIR=${shellWord(w)}; printf '%s|' "$WORLDS_DIR" ${shellWord(w)}`], { env: { ...process.env, HOME: "/home/someone" } }).stdout.toString());
  ok(back.every((b, i) => b === `${words[i]}|${words[i]}|`), "O9 shellWord: bash reads each word back unchanged, as an argument and as WORLDS_DIR=<word> (no ~ is expanded)", words.map((w, i) => `${shellWord(w)} -> ${back[i]}`)); }

console.log(`oldworlds: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
