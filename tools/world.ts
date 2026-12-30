import fs from "node:fs";
import crypto from "node:crypto";
import path from "node:path";
import { WORLDS_DIR } from "../server/config.ts";
import { directoryFor } from "../server/directory.ts";
import { foundWorld, isWorldSaved } from "../server/world-log.ts";
import { syncDir, syncTree } from "../server/durable.ts";
import { translateV1World, reportV1World, warmHulls, guardsNamed, approvalProblem, makeApproval, ownerWarning, ownerRecognised, oldOwners, ownerlessRefusal, NO_FOUNDER, translatorProvenance, type Approval } from "./import-v1/world.ts";
import { contentAddressOf } from "../server/eido-index.ts";
import { nameShown, escapedText } from "../shared/protocol/names.js";
import { custodyAt } from "../server/custody.ts";
import { custodyFileIn } from "../server/key-files.ts";
import { openLive, isWorldDir, SWAP_MARKER, isSwapUnfinished, worldDirConflict, isWorldBearing } from "../server/live-host.ts";
import { digest, keyOk } from "../shared/protocol/fold.js";
import { ENGINE_CATALOGUE } from "../server/model-catalogue.ts";
import { backupWorld, type Backup } from "../server/backups.ts";
import { isCacheFile } from "../server/state-cache.ts";
import { shellWord, forOperator, CLAIMER } from "../server/old-worlds.ts";
import { frameAtExit } from "../server/one-shot.ts";
import { WORLD_CLI_RE, WORLD_CREATE_RE, caseVariantsIn } from "../shared/world-name.js";
import { caseConflictOperatorText } from "../server/role-conflict.ts";

const [cmd, ...argv0] = process.argv.slice(2);
const DD = argv0.indexOf("--"), rest = DD < 0 ? argv0 : argv0.slice(0, DD), AFTER_DD = DD < 0 ? [] : argv0.slice(DD + 1);
const flag = (k: string) => { const i = rest.indexOf(`--${k}`); return i >= 0 ? rest[i + 1] : undefined; };
const die = (m: string) => { console.error(m); process.exit(1); };
const dieStuck = (m: string) => { console.error(m); process.exit(2); };
frameAtExit();


const ORIGINAL = { log: "log.original.jsonl", snapshot: "snapshot.original.json", poses: "poses.original.json" } as const;
const SOURCE = ".source.json";
const IDENTITIES = ".identities.json";
const putIdentities = (planned: Record<string, any>) => { const dir = directoryFor(WORLDS_DIR);
  const fresh = Object.entries(planned).filter(([id]) => !dir.entry(id));
  const worn = fresh.filter(([, e]) => e.subs?.some((sub: string) => dir.idOfSub(sub)));
  if (worn.length) console.log(`NOTE: ${worn.length} planned identit${worn.length === 1 ? "y" : "ies"} not added: the account already wears another id here (${worn.map(([id, e]) => `${e.name}: planned ${id}, wears ${dir.idOfSub(e.subs.find((sub: string) => dir.idOfSub(sub)))}`).join("; ")}); the log names the planned id`);
  const add = Object.fromEntries(fresh.filter((f) => !worn.includes(f)));
  if (Object.keys(add).length) dir.put(add); return Object.keys(add).length; };
const inTheWay = (from: string, to: string): string[] => !fs.existsSync(to) ? [] : fs.readdirSync(from).flatMap((f) => { const a = path.join(from, f), b = path.join(to, f);
  if (!fs.existsSync(b)) return []; return fs.statSync(a).isDirectory() && fs.statSync(b).isDirectory() ? inTheWay(a, b).map((x) => `${f}/${x}`) : [f]; });
const TEMP_ONLY = new Set([SOURCE, IDENTITIES]);
const MANIFEST = "translation.json";
const APPROVAL_TEXT = "approval";
const hostContent = (p: string) => { const h = contentAddressOf(p); return h ? `sha256:${h}` : null; };
const CLAIM = rest.includes("--claim") ? { account: process.env.EIDO_UPGRADER_ACCOUNT ?? "", name: process.env.EIDO_UPGRADER_NAME ?? "" } : undefined;
const cli = (args: string) => `WORLDS_DIR=${shellWord(WORLDS_DIR)} bun tools/world.ts ${args}`;
const claimer = !CLAIM ? "" : `${CLAIMER} ${CLAIM.name ? "EIDO_UPGRADER_NAME=<your-name> " : ""}`;
const translateCli = (args: string) => `${claimer}${cli(`translate ${args}${CLAIM ? " --claim" : ""}`)}`;
if (CLAIM && !CLAIM.account) die("--claim needs EIDO_UPGRADER_ACCOUNT (the account that becomes the owner of a world that has none). Nothing was changed.");
const reportNow = (D: string, name: string) => { try { return reportV1World(D, { name, content: hostContent, claim: CLAIM }); }
  catch (x) { die(`refused: the report of "${name}" can't be made: ${(x as Error).message}. Nothing was changed.`); throw 0; } };
/** The approval of THIS translation, or a refusal (PROTOCOL §14). Bound to the dry-run report's hash: the report is
 *  recomputed from the old log as it stands and must hash to what was approved. No owner can sign (NO_FOUNDER: nothing
 *  can yet bind a key to the v1 owner), so the approval is the operator's countersignature alone (this host's custody
 *  operator key), and only with --operator-only-no-owner; the act and translation.json record that no owner was
 *  attested. A report that refuses (deferred features, watch-only grants, role collisions) can't be approved. */
function approvalFor(D: string, name: string, words = name): { approval: Approval; source: { size: number; sha256: string } } {
  const approved = flag("approved"), noOwner = rest.includes("--operator-only-no-owner");
  if (!approved) die(`translating "${name}" needs the operator's approval of its dry-run report first:
  1. ${translateCli(`${words} --dry-run --no-founder-key`)}   (writes no world, only this host's custody key on first use; prints the report and its hash)
  2. read it: what is dropped by design, what would be refused, how many entries, guards, models
  3. ${translateCli(`${words} --no-founder-key --approved <hash> --operator-only-no-owner`)}   (no owner can sign: ${NO_FOUNDER}; this host's custody operator key countersigns, and the act records that no owner was attested)
Nothing was changed.`);
  if (!/^[0-9a-f]{64}$/.test(approved!)) die(`--approved ${approved}: not a report hash (64 hex, as --dry-run prints it). Nothing was changed.`);
  const { report, hash } = reportNow(D, name);
  if (report.refused) die(`${report.refused}
(The approval of ${approved} can't override this: a refusal is not a loss to approve.)`);
  if (hash !== approved) die(`the dry-run report of "${name}" is not the one that was approved: approved ${approved}, but the report of log.jsonl as it stands now hashes to ${hash} `
    + `(${report.source.size} bytes, sha256 ${report.source.sha256.slice(0, 16)}…; translator ${report.translator}, fold ${report.fold}). `
    + `The old log, the tool or the model bytes changed since it was read, so what would be written (the report's output digest) isn't what was approved: a report reviewed under an earlier translator than ${report.translator} is never approvable (each version translates differently). Run --dry-run again, read the new report, and approve THAT hash. If log.jsonl is still being written to (an old server running), stop it first. Nothing was changed.`);
  if (!noOwner) die(`"${name}": ${NO_FOUNDER}, so no owner can sign this approval. A translation runs on the operator's countersignature alone, and only when you say so: `
    + `${translateCli(`${words} --no-founder-key --approved ${approved} --operator-only-no-owner`)}. The act will record that no owner was attested. Nothing was changed.`);
  const cust = custodyAt(custodyFileIn(WORLDS_DIR));
  const approval = makeApproval(name, approved!, { operator: { key: cust.operator(), sign: (m) => cust.signOperator(m) } });
  const bad = approvalProblem(name, approval); if (bad) die(`the approval is refused: ${bad}. Nothing was changed.`);
  return { approval, source: report.source };
}
const unapproved = (got: { size: number; sha256: string }, approved: { size: number; sha256: string }) => got.size === approved.size && got.sha256 === approved.sha256 ? null
  : `the old log the translation read is not the bytes the approved report hashed (approved ${approved.size} bytes, sha256 ${approved.sha256.slice(0, 16)}…; read ${got.size} bytes, sha256 ${got.sha256.slice(0, 16)}…): something wrote to it after the approval was checked. If an old server is running, stop it, then run --dry-run again and approve the new report.`;
const approvalWords = (a: Approval) => `approved by the operator alone (${a.operator.key}, signature verified): no owner was attested — nothing can yet bind a key to the old world's owner, and --operator-only-no-owner was given; the act records this, and tier 0 is empty`;
const sha = (f: string): string => fs.statSync(f).isDirectory()
  ? crypto.createHash("sha256").update(fs.readdirSync(f).sort().map((n) => `${n}\0${sha(path.join(f, n))}\n`).join("")).digest("hex")
  : crypto.createHash("sha256").update(fs.readFileSync(f)).digest("hex");
function sayPeople(people: any[] = []) {
  for (const p of people) console.log(p.account ? `${p.role} ${nameShown(p.name)}: bound to their account (${p.account}:…, from ${p.from})`
    : `${p.role} ${nameShown(p.name)} has no account yet (${p.why}): bind with ${forOperator(p.bind, WORLDS_DIR)}`);
}
function dryRun(D: string, name: string, words = name) {
  const { report, hash } = reportNow(D, name);
  console.log(`dry-run report of "${name}" (nothing written to the world; this host's custody key is minted on first use, and a key file still under its pre-2026-10-07 name is renamed once):`); console.log(JSON.stringify(report, null, 1));
  console.log(`trial period: ${report.trial}`);
  sayPeople(report.people);
  for (const b of report.bans ?? []) console.log(b.account ? `banned ${nameShown(b.name)}: holds against their account (${b.account}:…, from ${b.from})${b.check ? `; check it: ${b.check}` : ""}` : `banned ${nameShown(b.name)} has no account yet (${b.why}), so the ban holds against no one who signs in: bind with ${forOperator(b.bind, WORLDS_DIR)}`);
  if (report.ownerWarning) console.log(`WARNING: ${forOperator(escapedText(report.ownerWarning), WORLDS_DIR)}`);
  console.log(`report-hash ${hash}`);
  if (rest.includes("--json")) console.log(`report-json ${JSON.stringify({ report, hash })}`);
  if (report.refused) { console.error(report.refused); process.exit(1); }
  console.log(`to translate: approve exactly this report. ${translateCli(`${words} --no-founder-key --approved ${hash} --operator-only-no-owner`)}   (no owner can sign: ${NO_FOUNDER}; this host's operator key countersigns, the act records that no owner was attested, and tier 0 stays empty)`);
}
const sourceOf = (f: string) => { const b = fs.readFileSync(f); return { size: b.length, sha256: crypto.createHash("sha256").update(b).digest("hex") }; };
const sourceChanged = (f: string, was: { size: number; sha256: string }) => { const now = sourceOf(f); return now.size !== was.size || now.sha256 !== was.sha256 ? now : null; };
const stillWriting = (f: string, was: { size: number }, now: { size: number }) => `${f} changed while it was being translated (${was.size} bytes when it was read, ${now.size} now): something — an old server — is still writing to it, and the translation would leave out what it wrote. Stop the old server, then translate again.`;

function report(src: string, dest: string, r: ReturnType<typeof translateV1World>, where = "a dry run of the old world lists them all") {
  console.log(`translated "${src}" (${r.stats.in} old entries) → world "${dest}" (${r.entries} entries, ${r.stats.change} change, `
    + `0 divergences, ${r.stats.renamed} actor names escaped, ${r.stats.tsClamped ?? 0} ts clamped); digest ${r.digest}`);
  if (r.posesUnread) console.log(`NOTE: no remembered place was carried over: ${r.posesUnread}`);
  if (r.renamedBlobs?.length) console.log(`NOTE: ${r.renamedBlobs.length} store blob(s) no longer hash to their names (rewritten after upload); their addresses are of the bytes this host has: ${r.renamedBlobs.join(", ")}`);
  if (r.stats.modelsHashed !== undefined) console.log(`models: kept as library paths; ${r.stats.modelsHashed} with model-hash (sha256:…) beside them${r.stats.modelsUnhashed.length ? `; ${r.stats.modelsUnhashed.length} without (no bytes on this host): ${r.stats.modelsUnhashed.join(", ")}` : ""}`);
  if (r.sim) console.log(`physics: ${r.sim.engine?.engine ?? "the epoch was left"} — ${r.sim.launches} punt(s) set a body flying (each kept as its imported act; no launch is written), ${r.sim.rests} rest(s) logged where her sim rests them; the authority's sim layer re-checked ${r.sim.agree}/${r.sim.rests}`);
  sayPeople(r.people);
  if (r.claimed) console.log(`claimed: "${dest}" had no owner; ${r.claimed.name} (${r.claimed.account}:…), who upgraded it, is now its owner`);
  { const w = ownerWarning(dest, r.people); if (w) console.log(`WARNING: ${forOperator(escapedText(w), WORLDS_DIR)}`); }
  if (r.stats.guards) { const g = r.stats.guards, live = r.stats.guardsLive;
    console.log(`NOTE for the owners: the old world had ${g === 1 ? "1 guarded entity, and the translation turned its guard" : `${g} guarded entities, and the translation turned each guard`} into a lock.`
      + (live ? ` ${live === 1 && g === 1 ? "That entity" : `${live} of those entities`} ended with only a guard${guardsNamed(r.stats.guardIds, where)}.` : " No guarded entity ended with only a guard, so there is no list.")
      + ` A lock binds everyone, even whoever placed the entity. To lift a lock, you must be allowed to delete the lock. Your rank must also be at least builder and at least that of whoever set it. `
      + `A guard used to let only the placer or an owner change an entity. That rule is gone (§7 Locks).`); }
}

type OracleSkipKind = "absent" | "duplicate" | "incomplete" | "physics-era";
type OracleResult =
  | { status: "absent"; kind: "absent" }
  | { status: "skipped"; kind: OracleSkipKind; why: string }
  | { status: "agreed"; entities: number; seats: number };
/** Words (with no "WARNING: " prefix, matching ownerWarning) when snapshot-oracle skipped comparison unexpectedly, else null. */
function oracleWarning(oracle: OracleResult | null | undefined): string | null {
  if (!oracle || oracle.status !== "skipped" || oracle.kind === "absent" || oracle.kind === "duplicate" || oracle.kind === "physics-era") return null;
  const hint = /snapshot\.(seq|bytes)/.test(oracle.why)
    ? " (a live server's snapshot lags behind log.jsonl; stop the old server cleanly so snapshot.json reaches the log tail before rehearsing)"
    : "";
  return `snapshot.json NOT compared: ${oracle.why} — the snapshot oracle did NOT verify this translation${hint}`;
}

function translateInPlace(name: string, approval: Approval, approvedSource: { size: number; sha256: string }) {
  const D = path.join(WORLDS_DIR, name), log = path.join(D, "log.jsonl");
  if (!fs.existsSync(log)) die(`"${name}" holds no old log (${log}): there's nothing to translate here. Nothing was changed.`);
  let kept = "";
  const fail = (why: string, T?: string): never => {
    if (T) fs.rmSync(T, { recursive: true, force: true });
    die(`${why}\nNothing was moved: "${name}" is exactly as it was (its log.jsonl untouched)${kept ? `. The verified backup made first is kept at ${kept} (each try makes another: delete the ones you don't need).` : ", and nothing was left behind."}`);
    throw 0; };
  const taken = [...Object.values(ORIGINAL), "world.jsonl", "world.mod.jsonl", MANIFEST].filter((f) => fs.existsSync(path.join(D, f)));
  if (taken.length) fail(`can't translate "${name}" in place: ${taken.join(", ")} already exist(s) in ${D}, where the translation would put its own.`);
  const before = fs.statSync(log);
  let oracle: OracleResult = { status: "absent", kind: "absent" };
  let oracleSaid = "no snapshot.json here, so nothing to compare with the old engine";
  if (fs.existsSync(path.join(D, "snapshot.json"))) {
    const o = Bun.spawnSync([process.execPath, path.join(import.meta.dir, "import-v1", "snapshot-oracle.ts"), D], { env: { ...process.env, ORACLE_SUMMARY: "1", ORACLE_PROVENANCE: JSON.stringify(translatorProvenance()) } });
    const out = o.stdout.toString() + o.stderr.toString();
    const line = out.split("\n").find((l) => l.startsWith("oracle-summary "));
    let w: any = null; try { w = JSON.parse(line!.slice("oracle-summary ".length))[0]; } catch { }
    if (!w) fail(`the snapshot check (import-v1/snapshot-oracle.ts) didn't run to the end:\n${out.slice(-2000)}`);
    if (w.error || (!w.skipped && !w.agree)) fail(`the translation doesn't agree with the old engine's own snapshot.json (snapshot-oracle: ${w.error ?? `${w.unexplained} unexplained difference(s)`}):\n${out.split("\n").filter((l) => /DIFF|FAIL|missing|extra/.test(l)).slice(0, 30).join("\n")}`);
    if (w.skipped) {
      const why = escapedText(String(w.skipped));
      const kind: OracleSkipKind = w.kind === "absent" || w.kind === "duplicate" || w.kind === "physics-era" ? w.kind : "incomplete";
      oracle = { status: "skipped", kind, why };
      oracleSaid = kind === "physics-era"
        ? `snapshot.json NOT compared (physics-era, by design): ${why}`
        : kind === "duplicate"
          ? `snapshot.json NOT compared (duplicate): ${why}`
          : `snapshot.json NOT compared: ${why}`;
    } else {
      oracle = { status: "agreed", entities: w.entities[1], seats: w.seats };
      oracleSaid = `snapshot.json agrees: the translation folds to the old engine's own state (${w.entities[1]} entities, ${w.seats} seat(s); snapshot-oracle)`;
    }
  }
  let backup: Backup;
  try { backup = backupWorld(WORLDS_DIR, name, process.env.WORLD_TS_CORRUPT_BACKUP ? { afterCopy: (b) => fs.appendFileSync(path.join(b, "log.jsonl"), "x") } : {}); }
  catch (x) { fail(`refused: ${(x as Error).message}`); throw 0; }
  kept = backup.dir;
  const T = path.join(WORLDS_DIR, `.translating-${name}-${crypto.randomBytes(4).toString("hex")}`);
  let r: ReturnType<typeof translateV1World>;
  try { r = translateV1World(D, T, { name, deferIdentities: true, approval, claim: CLAIM }); } catch (x) { fail(`the translation failed: ${(x as Error).message}`, T); throw 0; }
  { const why = unapproved(r.source, approvedSource); if (why) fail(why, T); }
  if (fs.existsSync(path.join(T, "blobs")) && fs.existsSync(path.join(D, "blobs"))) fail(`can't translate "${name}" in place: blobs/ already exists in ${D}, where the translation would put its derived particle effects.`, T);
  try { const live = openLive(T, name, { catalogue: ENGINE_CATALOGUE }); const st = live.state();
    if (!isWorldDir(T) || st.status !== "ok" || digest(st) !== r.digest) throw new Error(`opened as the server opens it: ${isWorldDir(T) ? "" : "not a world, "}status ${st.status}, digest ${digest(st)} (the importer said ${r.digest})`); }
  catch (x) { fail(`the translated world didn't verify: ${(x as Error).message}`, T); }
  fs.writeFileSync(path.join(T, SOURCE), JSON.stringify(r!.source)); fs.writeFileSync(path.join(T, IDENTITIES), JSON.stringify(r!.planned));
  { const now = sourceChanged(log, r!.source); if (now) fail(stillWriting(log, r!.source, now), T); }
  const steps: [string, string][] = [[path.join(T, "world.jsonl"), path.join(D, "world.jsonl")], [log, path.join(D, ORIGINAL.log)]];
  if (fs.existsSync(path.join(D, "snapshot.json"))) steps.push([path.join(D, "snapshot.json"), path.join(D, ORIGINAL.snapshot)]);
  if (fs.existsSync(path.join(D, "poses.json"))) steps.push([path.join(D, "poses.json"), path.join(D, ORIGINAL.poses)]);
  const made = fs.readdirSync(T).filter((f) => !TEMP_ONLY.has(f));
  const present = fs.readdirSync(D);
  const provenance = JSON.parse(fs.readFileSync(path.join(T, "world.jsonl"), "utf8").split("\n")[0]).body?.provenance ?? null;
  fs.writeFileSync(path.join(T, MANIFEST), JSON.stringify({ v: 2, world: name, at: Date.now(), provenance, report: approval.report, approval, present, backup: backup!.dir,
    source: r!.source, oracle, renamed: steps.slice(1).map(([a, b]) => [path.basename(a), path.basename(b)]), made: Object.fromEntries([...made, MANIFEST].map((f) => [f, f === MANIFEST ? null : sha(path.join(T, f))])),
    identities: r!.planned, eido: r!.addressed, guards: r!.stats.guardIds,
    note: "written by tools/world.ts translate (in place); read by `rollback <world>`, which puts the renamed files back, removes the made ones and forgets the identities. The content-address index (OPT_DIR/eido-index.json) is a cache of library bytes, not world state: a rollback leaves it." }, null, 1));
  for (const f of fs.readdirSync(T)) if (f !== "world.jsonl" && !TEMP_ONLY.has(f)) steps.push([path.join(T, f), path.join(D, f)]);
  syncTree(T);
  { const fd = fs.openSync(path.join(D, SWAP_MARKER), "wx"); fs.writeSync(fd, JSON.stringify({ temp: T, at: Date.now() })); fs.fsyncSync(fd); fs.closeSync(fd); }
  syncDir(D);
  const done: [string, string][] = []; let minted = false;
  const fault = Number(process.env.WORLD_TS_FAULT_AT_STEP ?? NaN);
  const death = Number(process.env.WORLD_TS_DIE_AT_STEP ?? NaN);
  const touch = Number(process.env.WORLD_TS_TOUCH_SOURCE_AT_STEP ?? NaN);
  try { for (const [a, b] of steps) { if (done.length === death) process.exit(9); if (done.length === fault) throw new Error(`(injected) step ${done.length} failed`);
      if (done.length === touch) fs.appendFileSync(fs.existsSync(log) ? log : path.join(D, ORIGINAL.log), '{"seq":999,"ts":1,"actor":"late","args":{"text":"written during the swap"}}\n');
      if (fs.existsSync(b)) throw new Error(`${b} appeared during the swap`); fs.renameSync(a, b); done.push([a, b]); }
    syncDir(D);
    { const now = sourceChanged(path.join(D, ORIGINAL.log), r!.source); if (now) throw new Error(stillWriting(path.join(D, ORIGINAL.log), r!.source, now)); }
    if (Number(process.env.WORLD_TS_FAULT_AT_STEP ?? NaN) === steps.length) throw new Error(`(injected) step ${steps.length} failed`);
    minted = true; putIdentities(r!.planned);
    if (Number(process.env.WORLD_TS_FAULT_AT_STEP ?? NaN) === steps.length + 1) throw new Error(`(injected) step ${steps.length + 1} failed`);
    fs.rmSync(path.join(D, SWAP_MARKER)); syncDir(D); }
  catch (x) {
    const stuck: string[] = [];
    if (minted) try { directoryFor(WORLDS_DIR).forgetPlanned(r!.planned); } catch (y) { stuck.push(`the identities it minted (${Object.keys(r!.planned).join(", ")}; forget them by hand: ${(y as Error).message})`); }
    for (const [a, b] of done.reverse()) { try { fs.renameSync(b, a); } catch (y) { stuck.push(`${b} (should be ${a}: ${(y as Error).message})`); } }
    if (!stuck.length) fs.rmSync(path.join(D, SWAP_MARKER), { force: true });
    if (stuck.length) dieStuck(`the swap failed (${(x as Error).message}) and these couldn't be put back; move them by hand:\n  ${stuck.join("\n  ")}\nThe translated files are in ${T}.`);
    fail(`the swap failed: ${(x as Error).message}; everything that had moved was put back.`, T);
  }
  fs.rmSync(T, { recursive: true, force: true });
  const after = fs.statSync(path.join(D, ORIGINAL.log));
  report(name, name, r!, `${MANIFEST}'s guards lists them all`);
  const ow = oracleWarning(oracle);
  if (ow) console.log(`WARNING: ${ow}`);
  else console.log(oracleSaid);
  console.log(`in place: "${name}" keeps its name, so links to it keep working. The old log is kept beside it as ${ORIGINAL.log} — the same file, renamed, never written `
    + `(${after.size} bytes, mtime unchanged: ${before.mtimeMs === after.mtimeMs && before.size === after.size && before.ino === after.ino})`
    + `${fs.existsSync(path.join(D, ORIGINAL.snapshot)) ? `, and the old snapshot as ${ORIGINAL.snapshot}` : ""}; ${r!.poses} remembered place(s) carried over by identity`);
  console.log(`approval: report ${approval.report} ${approvalWords(approval)}, recorded in world.jsonl as the system's translation-approved act. `
    + `${MANIFEST} records what the swap did; \`${cli(`rollback ${name}`)}\` undoes it.`);
  console.log(`backup: ${backup!.dir} (${backup!.files} file(s), ${backup!.bytes} bytes, each verified against its SHA256SUMS before anything moved; nothing writes to it again, and rollback leaves it)`);
  if (rest.includes("--json")) console.log(`result-json ${JSON.stringify({ world: name, backup: backup!.dir, report: approval.report, people: r!.people, ownerWarning: ownerWarning(name, r!.people), oracle, oracleWarning: ow, ...(r!.claimed ? { claimed: { name: r!.claimed.name, account: r!.claimed.account } } : {}), rollback: cli(`rollback ${name}`) })}`);
}

function rollback(name: string) {
  const D = path.join(WORLDS_DIR, name), mf = path.join(D, MANIFEST);
  if (isSwapUnfinished(D)) die(`"${name}"'s in-place translation was interrupted mid-swap (${SWAP_MARKER} is there): finish it first (${translateCli(`${name} --no-founder-key`)}), then roll it back. Nothing was changed.`);
  if (!fs.existsSync(mf)) die(`"${name}" holds no ${MANIFEST}: it wasn't translated in place by this tool (or the manifest is gone), so there is nothing here to roll back. Nothing was changed.`
    + (fs.existsSync(path.join(D, ORIGINAL.log)) ? ` (${ORIGINAL.log} is there: an older translation kept it, without a manifest; put it back by hand: rename it to log.jsonl and remove world.jsonl.)` : ""));
  let m: any; try { m = JSON.parse(fs.readFileSync(mf, "utf8")); } catch (x) { die(`${mf} doesn't parse: ${(x as Error).message}. Nothing was changed.`); }
  const discard = rest.includes("--discard-changes");
  const restored = new Set<string>(m.renamed.filter(([a, b]: string[]) => !fs.existsSync(path.join(D, b)) && fs.existsSync(path.join(D, a))).map(([, b]: string[]) => b));
  const isBack = (f: string) => m.renamed.some(([a, b]: string[]) => a === f && restored.has(b));
  const missing = m.renamed.filter(([a, b]: string[]) => !fs.existsSync(path.join(D, b)) && !fs.existsSync(path.join(D, a))).map(([, b]: string[]) => b);
  if (missing.length) die(`can't roll back "${name}": the kept original(s) ${missing.join(", ")} are gone from ${D}. Nothing was changed.`);
  const back = m.renamed.filter(([a, b]: string[]) => fs.existsSync(path.join(D, a)) && !restored.has(b) && !(a in m.made)).map(([a]: string[]) => a);
  if (back.length) die(`can't roll back "${name}": ${back.join(", ")} already exist(s) in ${D}, where the original(s) would go back. Nothing was changed.`);
  const origNow = restored.has(ORIGINAL.log) ? sourceChanged(path.join(D, "log.jsonl"), m.source) : sourceChanged(path.join(D, ORIGINAL.log), m.source);
  if (origNow) die(`can't roll back "${name}": ${ORIGINAL.log} no longer holds the bytes that were translated (${m.source.size} bytes then, ${origNow.size} now): it was written to, and the original is lost. Nothing was changed.`);
  const changed = Object.entries<string | null>(m.made).filter(([f, h]) => h && !isBack(f) && fs.existsSync(path.join(D, f)) && sha(path.join(D, f)) !== h).map(([f]) => f);
  const known = new Set([...Object.keys(m.made), ...m.renamed.flat(), ...(m.present ?? []), MANIFEST]);
  const since = fs.readdirSync(D).filter((f) => !known.has(f) && !isCacheFile(f));
  if ((changed.length || since.length) && !discard) die(`can't roll back "${name}" without losing history: ${[...changed.map((f) => `${f} changed since the translation made it`), ...since.map((f) => `${f} was made since the translation${f === "world.mod.jsonl" ? " (the moderator log: bans, mutes, kicks were filed)" : ""}`)].join("; ")} `
    + `(the server has written to the translated world: acts, places, bans). Rolling back deletes that; if that is what you want, say so: ${cli(`rollback ${name} --discard-changes`)}. Nothing was changed.`);
  const did: string[] = [];
  for (const f of Object.keys(m.made)) if (f !== MANIFEST && !isBack(f) && fs.existsSync(path.join(D, f))) { fs.rmSync(path.join(D, f), { recursive: true }); did.push(`removed ${f}${changed.includes(f) ? " (its changes since the translation discarded)" : ""}`); }
  for (const f of since) { fs.rmSync(path.join(D, f), { recursive: true, force: true }); did.push(`removed ${f} (made by the server since the translation; discarded)`); }
  for (const f of fs.readdirSync(D)) if (isCacheFile(f)) fs.rmSync(path.join(D, f));
  for (const [a, b] of m.renamed) { if (restored.has(b)) { did.push(`${a} was already back`); continue; } fs.renameSync(path.join(D, b), path.join(D, a)); did.push(`${b} → ${a}`); }
  const elsewhere = namedElsewhere(name, Object.keys(m.identities ?? {}));
  const ids = directoryFor(WORLDS_DIR).forgetPlanned(Object.fromEntries(Object.entries(m.identities ?? {}).filter(([id]) => !elsewhere.has(id))));
  if (elsewhere.size) did.push(`kept ${elsewhere.size} identit${elsewhere.size === 1 ? "y" : "ies"} the translation minted that another world's log names (${[...elsewhere].join(", ")})`);
  if (ids.removed.length) did.push(`forgot ${ids.removed.length} identit${ids.removed.length === 1 ? "y" : "ies"} the translation minted`);
  if (ids.kept.length) did.push(`kept ${ids.kept.length} identit${ids.kept.length === 1 ? "y" : "ies"} the translation minted but someone has bound or renamed since (${ids.kept.join(", ")})`);
  fs.rmSync(mf); did.push(`removed ${MANIFEST}`);
  console.log(`rolled back the translation of "${name}" (report ${m.report}, ${m.approval?.owner ? "approved by the owner and countersigned by the operator" : m.approval?.operator ? "approved by the operator alone, no owner attested" : `approved by the ${m.approval?.by ?? "unknown"}`}): ${did.join("; ")}. "${name}" is the old-format world it was, byte for byte (the same files, renamed back). `
    + `The content-address index (eido-index.json) is a cache of library bytes, not of this world, and was left. If a server was serving "${name}", restart it.`);
}

function namedElsewhere(name: string, ids: string[]): Set<string> {
  const found = new Set<string>(); if (!ids.length) return found;
  for (const w of fs.readdirSync(WORLDS_DIR)) { if (w === name || w.startsWith(".")) continue;
    for (const f of ["world.jsonl", "world.mod.jsonl", "poses.json"]) { const p = path.join(WORLDS_DIR, w, f); let b: Buffer;
      try { b = fs.readFileSync(p); } catch { continue; }
      for (const id of ids) if (!found.has(id) && b.includes(id)) found.add(id); } }
  return found;
}
function interruptedSwap(name: string): { D: string; temps: string[]; oldLog: boolean } | null {
  const D = path.join(WORLDS_DIR, name);
  if (!fs.existsSync(path.join(D, "world.jsonl"))) return null;
  const temps = fs.readdirSync(WORLDS_DIR).filter((f) => f.startsWith(`.translating-${name}-`) && /^[0-9a-f]{8}$/.test(f.slice(`.translating-${name}-`.length))
    && !fs.existsSync(path.join(WORLDS_DIR, f, "world.jsonl"))).map((f) => path.join(WORLDS_DIR, f));
  const oldLog = fs.existsSync(path.join(D, "log.jsonl")) && !fs.existsSync(path.join(D, ORIGINAL.log));
  return temps.length || oldLog || isSwapUnfinished(D) ? { D, temps, oldLog } : null;
}
function finishSwap(name: string, at: { D: string; temps: string[]; oldLog: boolean }) {
  const { D, temps } = at;
  if (temps.length > 1) die(`the in-place translation of "${name}" was interrupted, and more than one temporary directory is left (${temps.join(", ")}): `
    + `move the translated files from the one whose files match ${D}/world.jsonl by hand, and remove the others. log.jsonl, if it's still in ${D}, is the untouched original: rename it to ${ORIGINAL.log}.`);
  if (temps.length && fs.existsSync(path.join(temps[0], SOURCE))) {
    const was = JSON.parse(fs.readFileSync(path.join(temps[0], SOURCE), "utf8"));
    const orig = fs.existsSync(path.join(D, "log.jsonl")) ? path.join(D, "log.jsonl") : path.join(D, ORIGINAL.log);
    const now = fs.existsSync(orig) ? sourceChanged(orig, was) : null;
    if (now) die(`the in-place translation of "${name}" was interrupted, and ${stillWriting(orig, was, now)} Nothing was moved: remove ${D}/world.jsonl and ${temps[0]} (the interrupted translation), rename any ${ORIGINAL.log}, ${ORIGINAL.snapshot} or ${ORIGINAL.poses} in ${D} back to log.jsonl, snapshot.json, poses.json, then translate again.`);
  }
  const did: string[] = [], stuck: string[] = [];
  const mv = (a: string, b: string) => { if (!fs.existsSync(a)) return; if (fs.existsSync(b)) { stuck.push(`${a} (${b} is already there)`); return; } fs.renameSync(a, b); did.push(`${path.relative(WORLDS_DIR, a).split(path.sep).join("/")} → ${path.relative(WORLDS_DIR, b).split(path.sep).join("/")}`); };
  mv(path.join(D, "log.jsonl"), path.join(D, ORIGINAL.log));
  const mfAt = [...(temps[0] ? [temps[0]] : []), D].map((d) => path.join(d, MANIFEST)).find((f) => fs.existsSync(f));
  const manifest = mfAt ? (() => { try { return JSON.parse(fs.readFileSync(mfAt, "utf8")); } catch { return null; } })() : null;
  const renamed: [string, string][] = manifest?.renamed ?? [];
  if (renamed.length) { for (const [a, b] of renamed) if (a !== "log.jsonl" && !fs.existsSync(path.join(D, b))) mv(path.join(D, a), path.join(D, b)); }
  else if (temps.length || at.oldLog) { mv(path.join(D, "snapshot.json"), path.join(D, ORIGINAL.snapshot));
    if (fs.existsSync(path.join(D, "poses.json")) && !fs.existsSync(path.join(D, ORIGINAL.poses)) && (!temps.length || fs.existsSync(path.join(temps[0], "poses.json")))) mv(path.join(D, "poses.json"), path.join(D, ORIGINAL.poses)); }
  for (const T of temps) {
    if (process.env.WORLD_TS_DIE_IN_RECOVERY === "1") process.exit(9);
    if (fs.existsSync(path.join(T, IDENTITIES))) { const n = putIdentities(JSON.parse(fs.readFileSync(path.join(T, IDENTITIES), "utf8"))); fs.rmSync(path.join(T, IDENTITIES)); if (n) did.push(`${n} identit${n === 1 ? "y" : "ies"} added to the directory`); }
    for (const f of fs.readdirSync(T)) if (!TEMP_ONLY.has(f)) mv(path.join(T, f), path.join(D, f));
    if (!stuck.length) fs.rmSync(path.join(T, SOURCE), { force: true });
    if (!fs.readdirSync(T).length) { fs.rmSync(T, { recursive: true, force: true }); did.push(`removed ${path.relative(WORLDS_DIR, T).split(path.sep).join("/")}`); } }
  if (!stuck.length && isSwapUnfinished(D)) { fs.rmSync(path.join(D, SWAP_MARKER)); did.push(`removed ${SWAP_MARKER}`); }
  if (stuck.length) dieStuck(`the in-place translation of "${name}" was interrupted; finishing it moved ${did.length ? did.join(", ") : "nothing"}, but these are in the way; move them by hand:\n  ${stuck.join("\n  ")}\n`
    + `${ORIGINAL.log} (or log.jsonl) is the untouched original either way.`);
  console.log(`the in-place translation of "${name}" was interrupted after world.jsonl landed (the process stopped mid-swap); finished it now: ${did.join(", ") || "nothing left to move"}. `
    + `${ORIGINAL.log} is the untouched original log, renamed, never written. "${name}" is a translated world.`);
  { const ow = oracleWarning(manifest?.oracle); if (ow) console.log(`WARNING: ${ow}`); }
}

if (cmd === "found") {
  const name = rest[0], owner = flag("owner");
  if (!name || !owner) die("usage: found <name> --owner <your id> [--title …] [--requires <feature id>,… | none]");
  if (!WORLD_CREATE_RE.test(name)) die(`"${name}" can't be a new world name: 1 to 64 lowercase letters, digits, - or _, starting with a letter or digit. Nothing was changed.`);
  const dest = path.join(WORLDS_DIR, name);
  const conflict = worldDirConflict(WORLDS_DIR, name);
  if (conflict && conflict !== name) die(`${dest} exists under another spelling of its case ("${conflict}"): a world is one name. Nothing was changed.`);
  if (fs.existsSync(path.join(dest, "world.jsonl")) || fs.existsSync(path.join(dest, "log.jsonl"))) die(`${dest} already holds a world`);
  const tmp = path.join(WORLDS_DIR, `.founding-${name}-${crypto.randomBytes(4).toString("hex")}`);
  if (process.env.WORLD_TS_DIE_WHILE_FOUNDING) { const open = fs.openSync;
    (fs as any).openSync = (p: any, f: any, ...m: any[]) => { if (f === "a" && String(p).endsWith("world.jsonl") && (fs.statSync(p, { throwIfNoEntry: false })?.size ?? 0) > 0) process.exit(9); return open(p, f, ...m); }; }
  // absent: what a new world declares here (features.js NEW_WORLD_FEATURES: object roots); "none": no feature, so engines without them read it
  const requires = flag("requires") === "none" ? [] : flag("requires") ? [...new Set(flag("requires")!.split(",").map((x) => x.trim()).filter(Boolean))].sort() : null;
  let r; try { r = foundWorld(tmp, name, owner!, flag("title"), undefined, requires ? { requires } : {}); } catch (e: any) { fs.rmSync(tmp, { recursive: true, force: true }); die(String(e?.message ?? e)); }
  { const w = inTheWay(tmp, dest); if (w.length) { fs.rmSync(tmp, { recursive: true, force: true }); die(`${dest} already holds ${w.join(", ")}, where the new world's files would go. Nothing was changed.`); } }
  if (!fs.existsSync(dest)) fs.renameSync(tmp, dest);
  else { for (const f of fs.readdirSync(tmp).sort((a, b) => Number(a === "world.jsonl") - Number(b === "world.jsonl"))) fs.renameSync(path.join(tmp, f), path.join(dest, f)); fs.rmdirSync(tmp); }
  syncDir(WORLDS_DIR); syncDir(dest);
  console.log(`founded world "${name}" in ${WORLDS_DIR}: world id ${r.worldId}, owner ${r.owner}, ${r.entries} entries`);
} else if (cmd === "owner-key") {
  const [key, sig] = rest;
  if (!key || !sig) die("usage: owner-key <ed25519:…> <signature, base64 or base64url>");
  if (!keyOk(key)) die(`${key}: not a governance key (ed25519:<base64url of 32 bytes>, PROTOCOL §13)`);
  const raw = Buffer.from(key.slice(8), "base64url");
  const pub = crypto.createPublicKey({ key: Buffer.concat([Buffer.from("302a300506032b6570032100", "hex"), raw]), format: "der", type: "spki" });
  const msg = `eidoverse-owner-key:${key}`;
  let good = false; try { good = crypto.verify(null, Buffer.from(msg), pub, Buffer.from(sig.replace(/-/g, "+").replace(/_/g, "/"), "base64")); } catch { good = false; }
  if (!good) die(`the signature doesn't verify for ${key} over "${msg}": nothing is wrong with the world, but this key can't be used until it does`);
  console.log(`ok: ${key} signed "${msg}". Use it to found a new world: create-world {ownerKey: "${key}"} puts it in tier 0. (A translation takes no founder key: ${NO_FOUNDER}.)`);
} else if (cmd === "translate") {
  if (rest.includes("--founder-key") || rest.includes("--approve-sig")) die(`translate takes no founder key and no owner's signature: ${NO_FOUNDER}. `
    + `Translate with --no-founder-key --operator-only-no-owner: the new world's tier 0 stays empty, and the record says no owner was attested. `
    + `(Founding a brand-new world is different: create-world takes its founder's own key.) Nothing was changed.`);
  const VALUED = new Set(["--approved"]);
  const words = [...rest.filter((w, i) => !w.startsWith("--") && !VALUED.has(rest[i - 1])), ...AFTER_DD];
  const USAGE = "usage: translate <world> [<new name>] --dry-run --no-founder-key   (the report and its hash; nothing written)\n"
    + "       translate <world> --no-founder-key --approved <hash> --operator-only-no-owner   (in place: it keeps its name; the old log stays beside it as log.original.jsonl; the host's operator key countersigns; no owner attested, tier 0 empty)\n"
    + "       translate <old world> <new name> (the same flags)   (into a new name; the old directory is left as it was)";
  if (!words.length || words.length > 2 || !WORLD_CLI_RE.test(words[0])) die(USAGE);
  const [src, dest] = words;
  if (dest !== undefined && !WORLD_CREATE_RE.test(dest))
    die(`"${dest}" can't be a new world name: 1 to 64 lowercase letters, digits, - or _, starting with a letter or digit. Nothing was changed.`);
  if (dest === undefined) {
    let entries: string[] = []; try { entries = fs.readdirSync(WORLDS_DIR); } catch { }
    const variants = caseVariantsIn(entries, src);
    if (!entries.includes(src)) {
      if (variants.length) die(`"${src}" isn't on disk in ${WORLDS_DIR} (did you mean ${variants.map((v) => `"${v}"`).join(" or ")}?) — world names are exact-case. Nothing was changed.`);
    } else {
      const worldVariants = variants.filter((v) => isWorldBearing(path.join(WORLDS_DIR, v)));
      if (worldVariants.length) die(`${caseConflictOperatorText(src, [src, ...worldVariants].sort())} Nothing was changed.`);
    }
  } else {
    const conflict = worldDirConflict(WORLDS_DIR, dest);
    if (conflict && conflict !== dest) die(`"${dest}" exists under another spelling of its case ("${conflict}"): a world is one name. Nothing was changed.`);
  }
  for (const w of words) { try { if (fs.lstatSync(path.join(WORLDS_DIR, w)).isSymbolicLink()) die(`"${w}" in ${WORLDS_DIR} is a symlink: translate and its backup never follow one. Nothing was changed.`); } catch { } }
  const DRY = rest.includes("--dry-run"), stopped = (what: string) => die(`${what}. A dry run changes nothing, so it was left as it is: run the same translate without --dry-run to finish it.`);
  { const half = isWorldDir(path.join(WORLDS_DIR, src)) ? interruptedSwap(src) : null; if (half) { if (DRY) stopped(`the in-place translation of "${src}" was interrupted mid-swap`); finishSwap(src, half); process.exit(0); } }
  if (dest !== undefined && isWorldDir(path.join(WORLDS_DIR, dest)) && fs.existsSync(path.join(WORLDS_DIR, dest, IDENTITIES))) {
    if (DRY) stopped(`the translation into "${dest}" was interrupted after its world.jsonl landed`);
    const f = path.join(WORLDS_DIR, dest, IDENTITIES), n = putIdentities(JSON.parse(fs.readFileSync(f, "utf8"))); fs.rmSync(f);
    console.log(`the translation into "${dest}" was interrupted after its world.jsonl landed; finished it now: ${n} identit${n === 1 ? "y" : "ies"} added to the directory. "${dest}" is a translated world.`); process.exit(0); }
  { const D = path.join(WORLDS_DIR, src);
    if (isSwapUnfinished(D) && !fs.existsSync(path.join(D, "world.jsonl"))) { if (DRY) stopped(`the in-place translation of "${src}" stopped before its first rename (${SWAP_MARKER} is still there)`); let t = ""; try { t = JSON.parse(fs.readFileSync(path.join(D, SWAP_MARKER), "utf8")).temp ?? ""; } catch { }
      if (t && path.dirname(t) === WORLDS_DIR && path.basename(t).startsWith(`.translating-${src}-`)) fs.rmSync(t, { recursive: true, force: true });
      fs.rmSync(path.join(D, SWAP_MARKER));
      console.log(`the in-place translation of "${src}" stopped before its first rename: nothing had moved. Cleared ${SWAP_MARKER}${t ? ` and ${path.basename(t)}` : ""}; "${src}" is the old-format world it was. Translate it again (the dry run, then --approved).`); process.exit(0); } }
  if (isWorldSaved(src)) die(fs.existsSync(path.join(WORLDS_DIR, src, ORIGINAL.log))
    ? `"${src}" is already translated: it's a world in this protocol, and its original old log is kept beside it as ${ORIGINAL.log}. Nothing was changed.`
    : `"${src}" is already a world in this protocol: there's nothing to translate. Nothing was changed.`);
  if (!rest.includes("--no-founder-key")) die(`translate needs --no-founder-key, said knowingly: ${NO_FOUNDER}, so the new world's tier 0 stays empty (the reserved governance draft, §13, must allow one attested fill of it later). Nothing was changed.`);
  const srcDir = path.join(WORLDS_DIR, src);
  if (!fs.existsSync(path.join(srcDir, "log.jsonl"))) die(`"${src}" holds no old log (${path.join(srcDir, "log.jsonl")}): there's nothing to translate here. Nothing was changed.`);
  await warmHulls(srcDir);
  { const rep = reportNow(srcDir, dest ?? src).report; if (!rep.refused) { const no = ownerlessRefusal(dest ?? src, rep.people, CLAIM); if (no) die(no); } }
  if (rest.includes("--dry-run")) { dryRun(srcDir, dest ?? src, words.join(" ")); process.exit(0); }
  const { approval, source: approvedSource } = approvalFor(srcDir, dest ?? src, words.join(" "));
  if (process.env.WORLD_TS_TOUCH_SOURCE_AFTER_APPROVAL)
    fs.appendFileSync(path.join(srcDir, "log.jsonl"), '{"seq":999,"ts":1,"actor":"late","args":{"text":"written after the approval"}}\n');
  if (dest === undefined) translateInPlace(src, approval, approvedSource);
  else {
    const before = fs.statSync(path.join(WORLDS_DIR, src, "log.jsonl"));
    const destDir = path.join(WORLDS_DIR, dest);
    { const conflict = worldDirConflict(WORLDS_DIR, dest);
      if (conflict && conflict !== dest) die(`"${dest}" exists under another spelling of its case ("${conflict}"): a world is one name. Nothing was changed.`); }
    if (fs.existsSync(path.join(destDir, "world.jsonl")) || fs.existsSync(path.join(destDir, "log.jsonl"))) die(`${destDir} already holds a world. Nothing was changed.`);
    const T = path.join(WORLDS_DIR, `.translating-${dest}-${crypto.randomBytes(4).toString("hex")}`);
    let r: ReturnType<typeof translateV1World>;
    try { r = translateV1World(srcDir, T, { name: dest, approval, deferIdentities: true, claim: CLAIM }); }
    catch (x) { fs.rmSync(T, { recursive: true, force: true });
      die(`the translation failed: ${(x as Error).message}\nNothing was changed: "${src}" is as it was, and no identity was added.`); }
    { const why = unapproved(r.source, approvedSource);
      if (why) { fs.rmSync(T, { recursive: true, force: true }); die(`${why}\nNothing was changed: what this run wrote under "${dest}" was removed, and no identity was added.`); } }
    fs.writeFileSync(path.join(T, IDENTITIES), JSON.stringify(r.planned));
    { const w = inTheWay(T, destDir); if (w.length) { fs.rmSync(T, { recursive: true, force: true }); die(`can't translate into "${dest}": ${destDir} already holds ${w.join(", ")}, where the translation would put its own.\nNothing was changed: what this run wrote under "${dest}" was removed, and no identity was added.`); } }
    syncTree(T);
    if (!fs.existsSync(destDir)) fs.renameSync(T, destDir);
    else { const into = (from: string, to: string) => { for (const f of fs.readdirSync(from).sort((a, b) => Number(a === "world.jsonl") - Number(b === "world.jsonl"))) {
        if (fs.statSync(path.join(from, f)).isDirectory() && fs.existsSync(path.join(to, f))) { into(path.join(from, f), path.join(to, f)); fs.rmdirSync(path.join(from, f)); }
        else fs.renameSync(path.join(from, f), path.join(to, f)); } };
      into(T, destDir); fs.rmdirSync(T); }
    syncDir(WORLDS_DIR); syncDir(destDir);
    if (process.env.WORLD_TS_DIE_BEFORE_IDENTITIES) process.exit(9);
    putIdentities(r.planned); fs.rmSync(path.join(destDir, IDENTITIES), { force: true });
    const after = fs.statSync(path.join(WORLDS_DIR, src, "log.jsonl"));
    report(src, dest, r);
    console.log(`approval: report ${approval.report} ${approvalWords(approval)}, recorded in ${dest}/world.jsonl as the system's translation-approved act`);
    console.log(`the old log was read, not written: ${before.size} bytes, mtime unchanged: ${before.mtimeMs === after.mtimeMs}; ${r.poses} remembered place(s) carried over by identity`);
  }
} else if (cmd === "owner-of") {
  const name = AFTER_DD[0] ?? rest[0]; if (!name || !WORLD_CLI_RE.test(name)) die("usage: owner-of [--] <old world>   (EIDO_UPGRADER_ACCOUNT, EIDO_UPGRADER_NAME)");
  const D = path.join(WORLDS_DIR, name);
  if (fs.lstatSync(D, { throwIfNoEntry: false })?.isSymbolicLink() || !fs.existsSync(path.join(D, "log.jsonl"))) die(`"${name}" holds no old log here`);
  console.log(`owner-json ${JSON.stringify(ownerRecognised(D, process.env.EIDO_UPGRADER_ACCOUNT || null, process.env.EIDO_UPGRADER_NAME || null))}`);
} else if (cmd === "owners-of") {
  const name = AFTER_DD[0] ?? rest[0]; if (!name || !WORLD_CLI_RE.test(name)) die("usage: owners-of [--] <old world>");
  const D = path.join(WORLDS_DIR, name);
  if (fs.lstatSync(D, { throwIfNoEntry: false })?.isSymbolicLink() || !fs.existsSync(path.join(D, "log.jsonl"))) die(`"${name}" holds no old log here`);
  console.log(`owners-json ${JSON.stringify(oldOwners(D))}`);
} else if (cmd === "rollback") {
  const name = rest[0]; if (!name || !WORLD_CLI_RE.test(name)) die("usage: rollback <world> [--discard-changes]");
  rollback(name); process.exit(0);   // synchronous and done: exit now (windows-latest once sat 45 s after the last line, CI 10-29)
} else if (cmd === "info") {
  const name = rest[0]; if (!name || !WORLD_CLI_RE.test(name)) die("usage: info <name>");
  if (!isWorldSaved(name)) die(`${name} is not a world (no world.jsonl with a genesis)`);
  const w = openLive(path.join(WORLDS_DIR, name), name, { readOnly: true, catalogue: ENGINE_CATALOGUE });
  const st = w.state();
  console.log(JSON.stringify({ name, worldId: w.worldId, entries: w.entries.length, status: st.status,
    entities: Object.keys(st.entities).length - 1, entitiesNote: "not counting @world, the world's own entity",
    roles: Object.fromEntries(Object.entries(st.entities["@world"].c).filter(([k]) => k.startsWith("roles:"))), digest: digest(st) }, null, 1));
} else die("usage: found <name> --owner <id> [--title …] [--requires <feature id>,… | none] | translate <world> [<new name>] --dry-run … | translate <world> [<new name>] --no-founder-key --approved <hash> --operator-only-no-owner | rollback <world> [--discard-changes] | owner-key <key> <sig> | info <name>   (WORLDS_DIR=<dir>)");
