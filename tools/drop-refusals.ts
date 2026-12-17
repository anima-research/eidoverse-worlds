// tools/drop-refusals.ts — take the refused requests out of current-dialect world logs (R 2026-12-16: "stop appending
// refusals"; tools/import-v1/drop-refusals.js does the renumbering). Run with the server stopped.
//   bun tools/drop-refusals.ts <world dir>…            report what it would do, write nothing
//   bun tools/drop-refusals.ts <world dir>… --apply    write it: world.jsonl.before-drop-refusals keeps the original
// Each world is re-sealed with its sequencer key from this worlds dir's custody (a world whose sequencer key isn't held
// here is skipped), and is written only when the new log reads ok (spec/conformance/reader.py), its chain verifies
// (chain.py), and it folds to the same world, every thing born at its renumbered seq. The fold cache is dropped.
// A world forked from one this rewrites keeps a merge base (genesis.parent {world, seq, head}) that no longer names a
// head here: nothing reads it yet (PROTOCOL §13), and each one found in the worlds dir is listed.
import fs from "node:fs";
import path from "node:path";
import { readLog, fold, digest, worldIdOf } from "../shared/protocol/fold.js";
import { seal } from "../shared/protocol/authority.js";
import { dropRefusals } from "./import-v1/drop-refusals.js";
import { custodyAt } from "../server/custody.ts";
import { custodyFileIn } from "../server/keyfiles.ts";
import { syncDir, syncFile } from "../server/durable.ts";
import { dropCache } from "../server/statecache.ts";
import { ENGINE } from "../test/gate/common.ts";

const apply = process.argv.includes("--apply");
const dirs = process.argv.slice(2).filter((a) => !a.startsWith("--"));
const PY = process.env.PYTHON || "python3";
const BACKUP = "world.jsonl.before-drop-refusals";
const out: Record<string, unknown>[] = [];
const py = (args: string[]) => { try { return JSON.parse(Bun.spawnSync([PY, "-B", ...args]).stdout.toString()); } catch { return {}; } };
for (const dir of dirs) {
  const f = path.join(dir, "world.jsonl");
  if (!fs.existsSync(f)) { out.push({ dir, skipped: "no world.jsonl" }); continue; }
  if (fs.existsSync(path.join(dir, BACKUP))) { out.push({ dir, skipped: `${BACKUP} is already here: this world was done before` }); continue; }
  const old: any[] = readLog(fs.readFileSync(f)); const oldSt = fold(old);
  if (oldSt.status !== "ok") { out.push({ dir, skipped: `folds to ${oldSt.status}` }); continue; }
  const worlds = path.dirname(path.resolve(dir));
  const cust = custodyAt(custodyFileIn(worlds));
  const seqKey = apply ? cust.sequencer() : (() => { try { return JSON.parse(fs.readFileSync(custodyFileIn(worlds), "utf8")).sequencer?.pub; } catch { return undefined; } })();
  if (seqKey !== old[0].body.sequencer) { out.push({ dir, skipped: "this worlds dir's custody doesn't hold the world's sequencer key" }); continue; }
  let r: ReturnType<typeof dropRefusals>;
  try { r = dropRefusals(old); } catch (x) { out.push({ dir, refused: (x as Error).message }); continue; }
  if (!r) { out.push({ dir, skipped: "no refused requests here" }); continue; }
  const sealed = seal(r.entries, { sign: (m: string) => cust.sign(m) });
  const text = sealed.map((e: any) => JSON.stringify(e)).join("\n") + "\n";
  const newSt = fold(readLog(text));
  const want = JSON.parse(JSON.stringify(oldSt));
  for (const e of Object.values<any>(want.entities)) if (Number.isInteger(e.born)) e.born = r.map[e.born] ?? e.born;
  const same = newSt.status === "ok" && digest(newSt) === digest(want);
  const tmp = f + ".drop-tmp"; fs.writeFileSync(tmp, text);
  const rd = py([path.join(ENGINE, "spec/conformance/reader.py"), tmp, "--json"]), ch = py([path.join(ENGINE, "spec/conformance/chain.py"), "verify", tmp]);
  const good = same && rd.status === "ok" && ch.status === "ok" && ch.unsigned_tail === 0;
  const wid = worldIdOf(old[0]);
  const children = fs.readdirSync(worlds).filter((d) => d !== path.basename(dir)).filter((d) => { try {
    const g = readLog(fs.readFileSync(path.join(worlds, d, "world.jsonl")))[0] as any; return g?.body?.parent?.world === wid; } catch { return false; } });
  if (good && apply) {
    fs.copyFileSync(f, path.join(dir, BACKUP), fs.constants.COPYFILE_EXCL); syncFile(path.join(dir, BACKUP)); syncDir(dir);
    syncFile(tmp); fs.renameSync(tmp, f); dropCache(dir); syncDir(dir);
  } else fs.rmSync(tmp, { force: true });
  out.push({ dir, entries: old.length, dropped: r.dropped.length, same, reader: rd.status, chain: ch.status, written: good && apply,
    ...(children.length ? { forksWithStaleMergeBase: children } : {}) });
}
for (const o of out) console.log(JSON.stringify(o));
process.exit(out.every((o: any) => o.skipped || o.written || (!apply && o.same && o.reader === "ok" && o.chain === "ok")) ? 0 : 1);
