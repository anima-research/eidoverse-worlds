import fs from "node:fs";
import path from "node:path";
import { isWorldDir, isPreNamesDir, isSwapUnfinished, swapRecovery, worldDirConflict } from "./live-host.ts";
import { notPlainIn, notPlainWords } from "./backups.ts";
import { roleConflictBootLine, caseConflictBootLine } from "./role-conflict.ts";
import { WORLD_CLI_RE, foldWorldName } from "../shared/world-name.js";

export type OldWorldKind = "translatable" | "pre-names";
export type OldWorld = {
  name: string;
  kind: OldWorldKind;
  /** the old log found (absolute path) */
  file: string;
  /** a world name that is free in this directory (nothing on disk under it): a pre-names world's re-translation goes there */
  suggestedName: string;
  /** the operator's first command (the dry run: the report and its hash, nothing written), WORLDS_DIR filled in */
  command: string;
  /** the second: the translation, bound to the approved report hash, on the operator's countersignature alone (no owner can be attested) */
  approve: string;
  /** pre-names only: refounding it empty under the suggested name, when its original log is gone */
  refound?: string;
  /** what a participant is told: plain words, no command line */
  visitor: string;
};

/** What a client that doesn't fold the log is told at join (the 4005 refusal). A native session (isNativeSession) is told its
 *  client hasn't been ported to this protocol yet; anyone else is told to reload or update. */
export function noFoldRefusal(world: string, native: boolean): string {
  return native
    ? `"${world}" is a world of the current protocol, and this Unreal build can't fold its log. Nothing is wrong with your sign-in or with the world: update the Unreal client (current builds join through their local bridge), or join from a browser.`
    : `"${world}" needs a client that folds its log, and this one doesn't — reload the page for the current client, or update the agent`;
}

const TOOL = "bun tools/world.ts";
export const HASH_PLACEHOLDER = "<the report hash the dry run printed>";
/** Who claims a world with no owner (tools/world.ts --claim): the operator running the commands, as the browser path's upgrader does. */
export const CLAIMER = "EIDO_UPGRADER_ACCOUNT=<your-account>";
const CLAIMS = "<your-account> is your account as SERVER_OPERATORS lists it (e.g. human:<provider>:<id>): a world with no owner becomes yours, and everyone else keeps building there as in main; a world with owners keeps them.";
const APPROVAL = "The dry run writes nothing: it prints what the translation would do (what is dropped by design, what it would refuse) and the report's hash. Read it; then translate it, bound to that hash:";
const KEPT_IN_PLACE = "It keeps its name, so links to it keep working; the original log is kept untouched beside it as log.original.jsonl.";
const KEPT = "the original log is kept untouched; translate into a new name, then point links at it (or rename the directories)";

/** A shell word as typed (a directory with spaces, quotes or a ~ is single-quoted). */
export const shellWord = (s: string): string => (/^[\w/.,:@%+=-]+$/.test(s) ? s : `'${s.replace(/'/g, `'\\''`)}'`);

/** The head of every operator-repair bind command an upgrade report advises. */
export const OPERATOR_BIND = "bun tools/operator/operator-repair.ts bind ";
/** Report text as printed for this host's operator: each bind command leads with the WORLDS_DIR operator-repair reads. */
export const forOperator = (s: string, worldsDir: string) => s.replaceAll(OPERATOR_BIND, () => `WORLDS_DIR=${shellWord(worldsDir)} ${OPERATOR_BIND}`);

function freeName(dir: string, name: string): string {
  const base = foldWorldName(name);
  for (let k = 2; ; k++) {
    const tail = `-${k}`;
    const cand = base.slice(0, 64 - tail.length) + tail;
    if (!worldDirConflict(dir, cand)) return cand;
  }
}

export function visitorText(name: string, kind: OldWorldKind): string {
  return kind === "translatable"
    ? `"${name}" was saved by an older version of Eidoverse and needs a one-time conversion by whoever runs this server or the world's owner. Nothing is lost — the world's log is kept as it was.`
    : `"${name}" was saved while this version of Eidoverse was still settling its names, and whoever runs this server needs to convert it again before it can open. Nothing is lost — the world's saved log is kept as it was.`;
}

/** The old world at `dir/name`, or null when that is a current world, holds no old log (an empty directory), or is missing. */
export function oldWorldAt(dir: string, name: string): OldWorld | null {
  if (!WORLD_CLI_RE.test(name)) return null;
  const d = path.join(dir, name);
  let st: fs.Stats; try { st = fs.lstatSync(d); } catch { return null; }
  if (!st.isDirectory() || isWorldDir(d) || isSwapUnfinished(d)) return null;
  const suggestedName = freeName(dir, name);
  const head = `WORLDS_DIR=${shellWord(dir)} ${TOOL}`, claimHead = `${CLAIMER} ${head}`;
  if (isPreNamesDir(d)) {
    const file = fs.readdirSync(d).filter((f) => f.endsWith(".jsonl")).sort((a, b) => (a === "world.jsonl" ? -1 : b === "world.jsonl" ? 1 : a.localeCompare(b)))[0]!;
    return { name, kind: "pre-names", file: path.join(d, file), suggestedName,
      command: `${claimHead} translate <its-original-old-world> ${suggestedName} --dry-run --no-founder-key --claim`,
      approve: `${claimHead} translate <its-original-old-world> ${suggestedName} --no-founder-key --approved ${HASH_PLACEHOLDER} --operator-only-no-owner --claim`,
      refound: `${head} found ${suggestedName} --owner <your id>`, visitor: visitorText(name, "pre-names") };
  }
  const file = path.join(d, "log.jsonl");
  if (!fs.existsSync(file)) return null;
  return { name, kind: "translatable", file, suggestedName,
    command: `${claimHead} translate ${name} --dry-run --no-founder-key --claim`,
    approve: `${claimHead} translate ${name} --no-founder-key --approved ${HASH_PLACEHOLDER} --operator-only-no-owner --claim`, visitor: visitorText(name, "translatable") };
}

/** Every old world in `dir`, by name. */
export function oldWorldsIn(dir: string): OldWorld[] {
  let names: string[]; try { names = fs.readdirSync(dir).sort(); } catch { return []; }
  return names.map((n) => oldWorldAt(dir, n)).filter((o): o is OldWorld => !!o);
}

/** Every world in `dir` whose in-place translation stopped mid-swap (it holds livehost's SWAP_MARKER), by name. */
export function interruptedSwapsIn(dir: string): string[] {
  let names: string[]; try { names = fs.readdirSync(dir).sort(); } catch { return []; }
  return names.filter((n) => WORLD_CLI_RE.test(n) && isSwapUnfinished(path.join(dir, n)));
}
export const interruptedVisitorText = (name: string) => `"${name}" is in the middle of a one-time conversion that was interrupted, so it can't open yet. Whoever runs this server needs to finish it. Nothing is lost.`;

/** `roleConflicts` / `caseConflicts`: the index's conflicted worlds (world-index.ts), so no log is read here. */
export function bootNotice(dir: string, roleConflicts: { name: string; ids: string[] }[] = [], caseConflicts: string[][] = []): string {
  const ccNames = new Set(caseConflicts.flat());
  const half = [...interruptedSwapsIn(dir).filter((n) => !ccNames.has(n)).map((n) => `[boot] world "${n}" is NOT being served: ${swapRecovery(n, `WORLDS_DIR=${shellWord(dir)} ${TOOL}`)}`),
    ...roleConflicts.filter((c) => !ccNames.has(c.name)).map((c) => roleConflictBootLine(c.name, c.ids)),
    ...caseConflicts.map((siblings) => caseConflictBootLine(siblings))].join("\n");
  const old = oldWorldsIn(dir).filter((o) => !ccNames.has(o.name));
  if (!old.length) return half;
  const blocks = old.map((o) => {
    const at = path.relative(dir, o.file).split(path.sep).join("/");
    let link: string | null = null; try { link = o.kind === "translatable" ? notPlainIn(path.join(dir, o.name)) : null; } catch { }
    return o.kind === "translatable"
      ? [`[boot] old-format world "${o.name}" (${at}) is NOT being served.`,
         `  It was saved by an older version of Eidoverse (a log.jsonl of the first protocol). Translate it once, in place. First the dry run:`,
         `    ${o.command}`,
         `  ${APPROVAL}`,
         `    ${o.approve}`,
         `  ${CLAIMS}`,
         `  A translation names no founder: nothing can yet bind a key to the old world's owner (an old-format log records accounts, not keys), so the world's top governance tier (tier 0) stays empty, the operator's countersignature is the only signature, and the record says no owner was attested.`,
         `  ${KEPT_IN_PLACE}`,
         `  The translation first copies the whole directory, verified, to BACKUPS_DIR (backups/ beside the worlds directory). Or open it in the browser signed in as a server operator (an account in SERVER_OPERATORS, or the one that opened the setup link): its splash offers Upgrade world…, the same steps.`,
         ...(link ? [`  It can't be upgraded as it stands: ${notPlainWords(`${o.name}/${link}`)}.`] : [])].join("\n")
      : [`[boot] old-format world "${o.name}" (${at}) is NOT being served.`,
         `  It was saved before this server's protocol names changed (2026-10-07), so it can't be translated as it stands. Re-translate it from its original old log (the directory its first-protocol log.jsonl is in) into a new world. First the dry run:`,
         `    ${o.command}`,
         `  ${APPROVAL}`,
         `    ${o.approve}`,
         `  ${CLAIMS}`,
         `  or, if that original is gone, refound it empty:`,
         `    ${o.refound}`,
         `  ${KEPT}`].join("\n");
  });
  return `${half ? `${half}\n` : ""}${blocks.join("\n")}\n[boot] ${old.length} world(s) need translating — see above`;
}
