import fs, { writeFileSync, renameSync } from "node:fs";
import fsp from "node:fs/promises";
import { dirname } from "node:path";
import { randomBytes } from "node:crypto";
import { writeAll, syncDir, syncFile } from "./durable.ts";

export type AtomicFs = {
  writeFileSync: typeof writeFileSync;
  renameSync: typeof renameSync;
};

/** Write-then-rename: readers never see a half-written file; a crash leaves at most an orphan .tmp, overwritten next time.
 *  No fsync unless `durable` (the temp synced before the rename, its directory after); without it a power loss can still
 *  lose or empty the file. */
export function atomicWrite(
  path: string,
  data: string | Uint8Array,
  opts: { mode?: number; fs?: AtomicFs; durable?: boolean } = {},
) {
  const fs: AtomicFs = opts.fs ?? { writeFileSync, renameSync };
  fs.writeFileSync(`${path}.tmp`, data, opts.mode != null ? { mode: opts.mode } : undefined);
  if (opts.durable) syncFile(`${path}.tmp`);
  fs.renameSync(`${path}.tmp`, path);
  if (opts.durable) syncDir(dirname(path));
}

function rejectSymlink(path: string) {
  let link = false; try { link = fs.lstatSync(path).isSymbolicLink(); } catch { }
  if (link) throw new Error(`${path} is a symlink: refused (remove it, then try again)`);
}
const privateTmp = (path: string) => `${path}.${randomBytes(8).toString("hex")}.tmp`;

/** A private file (0600), written atomically: a fresh random temp made with "wx" (a planted temp or symlink is never followed),
 *  and a symlink at the target refused rather than replaced. */
export function writePrivate(path: string, data: string | Uint8Array) {
  rejectSymlink(path);
  const tmp = privateTmp(path), fd = fs.openSync(tmp, "wx", 0o600);
  try { writeAll(fd, typeof data === "string" ? Buffer.from(data, "utf8") : Buffer.from(data)); fs.fsyncSync(fd); fs.closeSync(fd); fs.renameSync(tmp, path); }
  catch (e) { try { fs.closeSync(fd); } catch { } try { fs.unlinkSync(tmp); } catch { } throw e; }
  syncDir(dirname(path));
}

/** Async counterpart of `writePrivate`: writes and fsyncs the exclusive 0600 temp file off-thread, then checks `abort()`
 *  synchronously right before `renameSync` so a shutdown or retire can never be overwritten by an older in-flight write. */
export async function writePrivateAsync(path: string, data: string | Uint8Array, abort: () => boolean = () => false): Promise<boolean> {
  await fsp.mkdir(dirname(path), { recursive: true, mode: 0o700 });
  if (abort()) return false;
  rejectSymlink(path);
  const tmp = privateTmp(path), fh = await fsp.open(tmp, "wx", 0o600);
  try {
    await fh.writeFile(typeof data === "string" ? Buffer.from(data, "utf8") : Buffer.from(data));
    await fh.sync();
  } catch (e) {
    try { await fh.close(); } catch { }
    try { await fsp.unlink(tmp); } catch { }
    throw e;
  }
  await fh.close();
  if (process.platform !== "win32") { try { await fsp.chmod(tmp, 0o600); } catch { } }
  if (abort()) { try { fs.unlinkSync(tmp); } catch { } return false; }
  fs.renameSync(tmp, path);
  return true;
}
