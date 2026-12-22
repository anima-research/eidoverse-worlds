// @ts-nocheck
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { spawnSync } from "node:child_process";
import { provenanceOf } from "../shared/protocol/provenance.js";
import { VERSION } from "../shared/protocol/fold.js";
import { sha256Bytes } from "../shared/protocol/hash.js";

/** git's leading arguments for the checkout at `root`, named safe by its physical path (the path git checks, with forward
 *  slashes on Windows), so git reads a checkout another user owns, as under the units in deploy/: this process already
 *  runs that checkout's code. */
export const gitAt = (root) => ["-c", `safe.directory=${fs.realpathSync(root).replaceAll("\\", "/")}`, "-C", root];
/** sha256 over the working tree at `root`, as git sees it (tracked and untracked-unignored files, sorted paths, each path and
 *  its content hash): the exact source that ran. */
export function sourceTreeSha256(root) {
  const ls = spawnSync("git", [...gitAt(root), "ls-files", "-z", "--cached", "--others", "--exclude-standard"], { encoding: "utf8", maxBuffer: 1 << 28 });
  if (ls.status !== 0) throw new Error(`git ls-files in ${root}: ${ls.stderr.trim()}`);
  const h = crypto.createHash("sha256");
  for (const rel of ls.stdout.split("\0").filter(Boolean).sort()) {
    const f = path.join(root, rel); if (!fs.statSync(f, { throwIfNoEntry: false })?.isFile()) continue;
    h.update(rel); h.update("\0"); h.update(crypto.createHash("sha256").update(fs.readFileSync(f)).digest()); h.update("\n");
  }
  return h.digest("hex");
}
/** git's HEAD at `root` as a sourceRevision, and whether the tree differs from it. One git call: every translation runs this. */
export function sourceRevisionOf(root) {
  const r = spawnSync("git", [...gitAt(root), "status", "--porcelain=v2", "--branch"], { encoding: "utf8" });
  const lines = r.status === 0 ? r.stdout.split("\n").filter(Boolean) : [];
  const head = lines.find((l) => l.startsWith("# branch.oid "))?.slice("# branch.oid ".length);
  if (!head || !/^[0-9a-f]{40}([0-9a-f]{24})?$/.test(head)) throw new Error(`no git revision at ${root}`);
  return { sourceRevision: `git:${head.length === 64 ? "sha256" : "sha1"}:${head}`, dirty: lines.some((l) => !l.startsWith("#")) };
}
/** The provenance of writer `name`@`version` running from the source tree at `root` (its registry pin, revision and tree). */
export function provenanceAt(root, name, version) {
  const registrySha256 = sha256Bytes(fs.readFileSync(path.join(root, "spec/registry-pin.json")));
  return provenanceOf({ registrySha256, name, version, ...sourceRevisionOf(root), sourceTreeSha256: sourceTreeSha256(root) });
}
let SERVER;
export function serverProvenance() {
  if (SERVER === undefined) try { SERVER = provenanceAt(path.resolve(import.meta.dir, ".."), "eidoverse-server", `${VERSION}.0.0`); }
  catch (e) { SERVER = null; console.warn(`[provenance] ${e?.message ?? e}: worlds founded by this process carry no genesis provenance`); }
  return SERVER;
}
