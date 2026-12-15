// gate: tail=2
// test/protocol/oracle-check.ts — runs tools/import-v1/snapshot-oracle.ts against the old engine's folded snapshots.
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const oracle = fileURLToPath(new URL("../../tools/import-v1/snapshot-oracle.ts", import.meta.url));
const r = spawnSync(process.execPath, [oracle, ...process.argv.slice(2)], { stdio: "inherit" });
process.exit(r.status ?? 1);
