// test/gate/common.ts — what the protocol suites share: where the engine is, a scratch root per run, and the optional
// control arm.
//
// The suites came from the protocol lab (the protocol lab @ 11db981). There, each attack/probe ran twice: through the lab's
// door or fold BEFORE the fix (a commit extracted from the lab's git) and through today's. The "before" run is the
// control: it shows the probe really is an attack. Those commits live in the lab's repository, not this one, so
// here the control arm runs only when PROTOCOL_LAB points at a lab checkout; without it the suites check today's code
// alone and say the control was skipped. Today's side is the gate either way.
//
// Locks (PROTOCOL §4 `lock`, its rules under §7 Locks): the engine's door calls the edit lock `lock` and refuses with code `locked`; the
// lab's doors called it `pinned` and refused with `pinned`. The control arm stays meaningful WITHOUT a name map,
// because both lab doors the control extracts (4f62913 and c9b4a67) already read `lock` as their legacy alias of
// `pinned` (`pinnedC = c?.pinned === true || c?.lock === true`). So every suite sends the same `lock` request to both
// arms and it locks the thing in both. Only the refusal CODE differs, and no baseline predicate reads a code: they
// ask whether the attack was accepted (`ok`) or refused at all; the `now` predicates ask for `locked`. One case
// changed meaning twice: H1c (motion on a lock) was a guard under v1's matrix and is an attack again since 10-11
// (a lock covers every component; attack-check.ts).
import { fileURLToPath } from "node:url";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export const ENGINE = path.resolve(fileURLToPath(new URL("../../", import.meta.url))) + "/";
export const LAB = process.env.PROTOCOL_LAB ? path.resolve(process.env.PROTOCOL_LAB) + "/" : null;

/** A fresh scratch directory for one suite run (worlds/, store/ and probe files live here, never in the repo). */
export function scratch(tag: string) {
  const base = process.env.PROTOCOL_SCRATCH ?? os.tmpdir();
  fs.mkdirSync(base, { recursive: true });
  const d = fs.mkdtempSync(path.join(base, `proto-${tag}-`)) + "/";
  fs.mkdirSync(d + "worlds", { recursive: true }); fs.mkdirSync(d + "store", { recursive: true });
  if (!process.env.PROTOCOL_KEEP) process.on("exit", () => fs.rmSync(d, { recursive: true, force: true })); // also when a suite throws part-way (PROTOCOL_KEEP=1 keeps it to read)
  return d;
}

/** `git archive <commit> <files…> | tar -x -C <dir>`, with every value passed as an argument to sh, never pasted into its
 *  script: a Windows path's backslashes are shell escapes, and a space splits a word (scale G3, CI Windows 10-22). */
export function archiveTo(cwd: string, commit: string, files: string[], dir: string) {
  try { return Bun.spawnSync(["sh", "-c", 'c=$1; d=$2; shift 2; git archive "$c" "$@" | tar -x -C "$d"', "sh", commit, dir, ...files], { cwd }); }
  catch (e) {   // a plain Windows PATH has no sh: say which one, rather than a bare ENOENT
    if ((e as NodeJS.ErrnoException).code === "ENOENT") throw new Error("archiveTo needs `sh` (and `tar`) on PATH to extract a base commit. On Windows they come with Git for Windows: put its usr\\bin on PATH (e.g. C:\\Program Files\\Git\\usr\\bin)");
    throw e;
  }
}

/** Extract lab files at a commit into a scratch dir (the control arm). Null when PROTOCOL_LAB isn't set. */
export function labAt(commit: string, files: string[], tag: string) {
  if (!LAB) return null;
  const d = scratch(`lab-${tag}`);
  const r = archiveTo(LAB, commit, files, d);
  if (r.exitCode !== 0) throw new Error(`PROTOCOL_LAB: git archive ${commit} failed: ${r.stderr.toString().slice(0, 200)}`);
  return d;
}

// an OPTIONAL line (the gate counts and lists these: an optional extension that did not run, never a skip of the gate)
export const controlNote = () => (LAB ? `control arm: lab ${LAB}` : "OPTIONAL control-arm: not run (set PROTOCOL_LAB=<protocol lab checkout> to run the pre-fix control arm)");

/** Copy a source dir into a scratch tree without any node_modules (thousands of files: minutes per copy on Windows),
 *  then link the root's node_modules back to the original (nested ones are dropped), so packages resolve as in the real tree.
 *  "junction" lets Windows link a directory without admin rights; POSIX ignores the type. */
export function copyTree(src: string, dst: string) {
  fs.cpSync(src, dst, { recursive: true, filter: (p) => !p.split(/[\\/]/).includes("node_modules") });
  const nm = path.join(src, "node_modules");
  if (fs.existsSync(nm) && !fs.existsSync(path.join(dst, "node_modules"))) fs.symlinkSync(nm, path.join(dst, "node_modules"), "junction");
}

/** A copy of the engine at `dir`, for a canary to edit under a running process, so that the checkout is never written.
 *  The `copied` top-level dirs are real copies. A module's import.meta.dir resolves inside them, so server/config.ts's
 *  ROOT is the copy. Every other top-level dir is linked back (linkInto), and the root's files are copied. `dir` must not
 *  exist yet: a checkout can hold a dir that scratch() also makes (worlds/, once a server has run there). A server
 *  run from the copy must be handed WORLDS_DIR and OPT_DIR, or it writes to the checkout's worlds/ and assets/ through
 *  the links. */
export function engineCopy(dir: string, copied: string[]) {
  fs.mkdirSync(dir);
  for (const e of fs.readdirSync(ENGINE)) {
    if (e.startsWith(".")) continue;
    const from = path.join(ENGINE, e), to = path.join(dir, e);
    if (copied.includes(e)) fs.cpSync(from, to, { recursive: true, filter: (p) => !p.split(/[\\/]/).includes("node_modules") });
    else if (fs.statSync(from).isDirectory()) linkInto(fs.realpathSync(from), to);
    else fs.copyFileSync(from, to);
  }
  return dir;
}

/** A symlink to a FILE (a junction is a directory link on Windows; a file symlink there needs Developer Mode). */
export const linkFile = (target: string, at: string) => fs.symlinkSync(target, at, "file");
/** Whether this process may make file symlinks: Windows without Developer Mode throws EPERM (a junction still works). */
export function canLinkFiles(): boolean {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "canlink-"));
  try { fs.writeFileSync(path.join(d, "t"), ""); linkFile(path.join(d, "t"), path.join(d, "l")); return true; }
  catch (e: any) { if (e?.code === "EPERM") return false; throw e; }
  finally { fs.rmSync(d, { recursive: true, force: true }); }
}

/** A list of directories from one environment variable, split on the platform's own separator (`:` on POSIX, `;` on
 *  Windows, like PATH). Splitting on ":" cut `C:\\…` at its drive letter (pretrans K21, CI Windows 10-22). */
/** The commit a sibling's dist/ was built from (dist/.built-at, written by run.ts --siblings), or null: a dist/ from another
 *  commit is stale even when the checkout is at the pin. */
export const siblingBuiltAt = (at: string): string | null => { try { return fs.readFileSync(path.join(at, "dist", ".built-at"), "utf8").trim() || null; } catch { return null; } };
export function pathList(v: string | undefined): string[] {

  return (v ?? "").split(path.delimiter).filter(Boolean);
}
/** A native path with `/` separators, so it can be compared with a `/` literal on every OS (hygiene slash-path). */
export const slashed = (p: string) => p.split(path.sep).join("/");
/** Regex source for "a path ending in `rel`" (`rel` written with `/`), whichever separator the OS uses: for a filter
 *  (a bun plugin's onLoad) that sees the native path before anything can convert it. */
export const pathEnd = (rel: string) => `(?:^|[\\\\/])${rel.split("/").map((s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("[\\\\/]")}$`;

/** Link `at` to `target` in a scratch tree, on every OS. A directory becomes a junction (Windows links a directory that way
 *  without admin rights or Developer Mode; POSIX ignores the type and makes an ordinary symlink). A file becomes a file
 *  symlink, which Windows refuses (EPERM) without one of those, so there the file is COPIED instead, and the first copy in a
 *  run says so in one line: a copy doesn't follow later edits to its original, and must never be mistaken for a link. */
let copiedNoted = false;
export function linkInto(target: string, at: string): "linked" | "copied" {
  const abs = path.resolve(target);
  if (fs.statSync(abs).isDirectory()) { fs.symlinkSync(abs, at, "junction"); return "linked"; }
  try { fs.symlinkSync(abs, at, "file"); return "linked"; }
  catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "EPERM") throw e;
    fs.copyFileSync(abs, at);
    if (!copiedNoted) { copiedNoted = true; console.log(`note: linkInto COPIED files into this run's scratch trees: this host can't make a file symlink (EPERM), so a copy won't follow edits to its original (first: ${path.basename(at)})`); }
    return "copied";
  }
}

/** A mutant's source with CRLF read as LF. A find that spans a line is written with `\n`, so on a checkout whose files
 *  end lines in CRLF (Windows, core.autocrlf) it would never match. Write the result back only into a scratch copy (it
 *  lands there as LF); a tree a gate reads is never rewritten. */
export const readLF = (file: string) => fs.readFileSync(file, "utf8").replace(/\r\n/g, "\n");
