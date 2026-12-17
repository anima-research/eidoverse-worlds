// test/gate/shard.ts — the gate split over N CI jobs: which suites shard I/N runs (1-based: 1/6 … 6/6), and whether
// N shard receipts add up to the gate (merge-receipts.ts). Suites are LPT bin-packed by suite-times.json, by the times of the
// OS the shard runs on (water-cross is ~4 min on Linux and ~17 s on Windows); a time only moves a suite between shards,
// never in or out of the gate. shard-check.ts holds the rows.
//   bun test/gate/shard.ts --times <receipt.json | dir>…   rewrite suite-times.json from shard receipts (a dir is walked for *.json): each OS's median of each suite that passed
//   bun test/gate/shard.ts --fetch-times [runs]           the same from the shard receipts of the last [8] green protocol-gate runs upstream (gh)
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { ENGINE } from "./common.ts";
import { SUITES, ORDER, suiteNamesOn } from "./suites.ts";

export const TIMES_FILE = ENGINE + "test/gate/suite-times.json";
export const DEFAULT_SECONDS = 30;   // a suite the timings don't know yet
export const NAMES = () => SUITES.map(([n]) => n);
/** The OSes CI runs the gate on, as process.platform names them: suite-times.json has one table each. */
export const PLATFORMS = ["linux", "darwin", "win32"] as const;

/** One OS's times from suite-times.json ({<platform>: {<suite>: seconds}}); {} when the file or the OS's table is missing. */
export function loadTimes(platform: string = process.platform, file = TIMES_FILE): Record<string, number> {
  try { const t = JSON.parse(fs.readFileSync(file, "utf8"))?.[platform]; return t && typeof t === "object" && !Array.isArray(t) ? t : {}; } catch { return {}; }
}

/** "I/N" → {index, of}, 1 ≤ I ≤ N ≤ 64; else the reason it isn't one. */
export function parseShard(s: string | null): { index: number; of: number } | string {
  const m = /^(\d+)\/(\d+)$/.exec(s ?? "");
  if (!m) return `--shard takes I/N, 1-based (1/4 … 4/4), not "${s ?? ""}"`;
  const index = +m[1], of = +m[2];
  return of >= 1 && of <= 64 && index >= 1 && index <= of ? { index, of } : `--shard ${s}: need 1 ≤ I ≤ N ≤ 64`;
}

/** A suite's seconds in `times`, or null when it has none to be packed by (no entry, not a number, negative). */
export const timed = (times: Record<string, number>, k: string): number | null => { const t = Object.hasOwn(times, k) ? Number(times[k]) : NaN; return Number.isFinite(t) && t >= 0 ? t : null; };
/** The suites `times` doesn't time: the ones partition weighs at DEFAULT_SECONDS. */
export const untimed = (names: string[], times: Record<string, number>) => names.filter((k) => timed(times, k) === null);
/** LPT: heaviest first (ties by name) onto the lightest bin (ties to the lowest index). Every name lands in exactly one bin. */
export function partition(names: string[], times: Record<string, number>, n: number): string[][] {
  const w = (k: string) => timed(times, k) ?? DEFAULT_SECONDS;
  const bins = Array.from({ length: n }, () => ({ load: 0, names: [] as string[] }));
  for (const k of [...names].sort((a, b) => w(b) - w(a) || (a < b ? -1 : a > b ? 1 : 0))) {
    let b = bins[0]; for (const c of bins) if (c.load < b.load) b = c;
    b.load += w(k); b.names.push(k);
  }
  return bins.map((b) => b.names);
}
export const partitionHash = (bins: string[][]) => createHash("sha256").update(JSON.stringify(bins)).digest("hex");

export type SuiteResult = { name: string; lane: string; status: string; why?: string; ms: number; leftovers: number; outSha256?: string };
export type Receipt = { v: number; verdict: string; head: string; dirty: boolean; os: { platform: string; release: string; arch: string };
  runtimes: unknown; library: unknown; scratch: { dir: string | null; kept: boolean } | null; seconds: number;
  tally: Record<string, { pass: number; fail: number; skip: number }>; notSelected: number; suites: SuiteResult[]; logSha256: string;
  shard?: { index: number; of: number; hash: string; assigned: string[] }; prHead?: string | null; mergeOf?: string[] | null;
  /** run.ts's OPTIONAL lines, one per name: an extension that did not run, or a row that can't be observed on this host */
  optional?: Record<string, string>;
  /** run.ts's FLAKY lines, keyed by <suite>/<row>: in-row retries after named inconclusive attempts */
  flaky?: Record<string, string>;
  /** GITHUB_RUN_ATTEMPT as a positive integer on CI (1 on first try, >1 on a rerun), or null locally */
  runAttempt?: number | null };

/** Whether `got` (shard receipts, any order, unparseable ones as null) is the whole gate at `head`, split `of` ways as this
 *  checkout's SUITES and timings split it; and the merged receipt (run.ts's shape, plus `shards`). Any problem fails. */
export function merge(got: { file: string; receipt: Receipt | null }[], o: { of: number; head: string | null; names?: string[]; times?: (platform: string) => Record<string, number>; bins?: string[][]; strictFlaky?: boolean }) {
  const problems: string[] = [];
  for (const g of got) if (!g.receipt) problems.push(`${g.file}: not a receipt`);
  const rs = got.filter((g) => g.receipt?.shard).map((g) => ({ file: g.file, r: g.receipt! }));
  for (const g of got) if (g.receipt && !g.receipt.shard) problems.push(`${g.file}: not a shard receipt (no shard field)`);
  const byIndex = new Map<number, { file: string; r: Receipt }>();
  for (const x of rs) {
    const s = x.r.shard!;
    if (s.of !== o.of) { problems.push(`${x.file}: shard ${s.index}/${s.of}, but this gate is ${o.of} shards`); continue; }
    if (byIndex.has(s.index)) { problems.push(`shard ${s.index}/${o.of} reported twice (${byIndex.get(s.index)!.file}, ${x.file})`); continue; }
    if (!x.r.os?.platform) problems.push(`${x.file}: shard ${s.index}/${s.of} doesn't say which OS it ran on (os.platform), so whose times packed it isn't known`);
    byIndex.set(s.index, x);
  }
  // the split is recomputed with the times of the OS these shards ran on (they must all agree on it: checked below). Only the
  // shards counted above choose it: a stray receipt from another OS is refused by name, and doesn't re-pack the rest
  const platform = [...byIndex.values()].map((x) => x.r.os?.platform).find(Boolean) ?? process.platform;
  const names = o.names ?? suiteNamesOn(platform);   // the shards' OS decides which suites belong, not the merging runner's
  const bins = o.bins ?? partition(names, (o.times ?? loadTimes)(platform), o.of), hash = partitionHash(bins);   // bins, times: a test's stand-ins
  for (let i = 1; i <= o.of; i++) {
    const x = byIndex.get(i);
    if (!x) { problems.push(`shard ${i}/${o.of} left no receipt (refused at preflight, crashed, timed out or never ran)`); continue; }
    const s = x.r.shard!, ran = x.r.suites.map((r) => r.name);
    if (s.hash !== hash) problems.push(`shard ${i}/${o.of}: partition ${s.hash.slice(0, 12)}, this checkout's is ${hash.slice(0, 12)}`);
    if (JSON.stringify(s.assigned) !== JSON.stringify(bins[i - 1])) problems.push(`shard ${i}/${o.of}: assigned ${s.assigned.length} suite(s), not the ${bins[i - 1].length} this checkout assigns it`);
    if (JSON.stringify([...ran].sort()) !== JSON.stringify([...s.assigned].sort())) problems.push(`shard ${i}/${o.of}: its results are not the suites it was assigned`);
  }
  // the coverage, from SUITES itself and not from the partition: every suite exactly once, and passed
  const seen = new Map<string, SuiteResult[]>();
  for (const x of byIndex.values()) for (const r of x.r.suites) seen.set(r.name, [...(seen.get(r.name) ?? []), r]);
  for (const n of names) { const c = seen.get(n)?.length ?? 0; if (c !== 1) problems.push(`${n}: ran ${c} time(s) across the shards, not once`); }
  for (const n of seen.keys()) if (!names.includes(n)) problems.push(`${n}: ran, but is not a suite in this checkout`);
  for (const [n, rr] of seen) for (const r of rr) if (r.status !== "pass") problems.push(`${n}: ${r.status.toUpperCase()}${r.why ? ` (${r.why})` : ""}`);
  const heads = new Set([...byIndex.values()].map((x) => x.r.head));
  if (heads.size > 1) problems.push(`the shards ran different heads: ${[...heads].map((h) => h.slice(0, 12)).join(", ")}`);
  if (o.head && heads.size && !heads.has(o.head)) problems.push(`the shards ran ${[...heads][0].slice(0, 12)}, not this checkout's ${o.head.slice(0, 12)}`);
  const plats = new Set([...byIndex.values()].map((x) => x.r.os?.platform).filter(Boolean));
  if (plats.size > 1) problems.push(`the shards ran on different OSes: ${[...plats].join(", ")}`);

  const shards = [...byIndex.entries()].sort(([a], [b]) => a - b).map(([, x]) => x.r);
  const at = new Map(ORDER.map((n, i) => [n, i]));
  const suites = shards.flatMap((r) => r.suites).sort((a, b) => (at.get(a.name) ?? 1e9) - (at.get(b.name) ?? 1e9));
  const tally: Receipt["tally"] = {};
  for (const r of shards) for (const [l, t] of Object.entries(r.tally)) { const m = (tally[l] ??= { pass: 0, fail: 0, skip: 0 }); m.pass += t.pass; m.fail += t.fail; m.skip += t.skip; }
  const first = shards[0];
  // every shard's OPTIONAL lines, one per name as run.ts keeps them (the lowest shard's text wins; each shard's own stay
  // under shards[]): a suite's N/A evidence on one shard must not vanish at the merge
  const optional: Record<string, string> = {};
  for (const r of shards) for (const [k, v] of Object.entries(r.optional ?? {})) if (!Object.hasOwn(optional, k)) optional[k] = v;
  const flaky: Record<string, string> = {};
  for (const r of shards) for (const [k, v] of Object.entries(r.flaky ?? {})) if (!Object.hasOwn(flaky, k)) flaky[k] = v;
  if (o.strictFlaky) for (const [k, v] of Object.entries(flaky)) problems.push(`flaky ${k}: ${v}`);
  const attempts = shards.map((r) => r.runAttempt).filter((a): a is number => typeof a === "number" && Number.isInteger(a) && a >= 1);
  const runAttempt = attempts.length ? Math.max(...attempts) : null;
  const merged = {
    v: 1, verdict: problems.length ? "FAILED" : "PASS", head: first?.head ?? null, prHead: first?.prHead ?? null, mergeOf: first?.mergeOf ?? null, dirty: shards.some((r) => r.dirty),
    os: first?.os ?? null, runtimes: first?.runtimes ?? null, library: first?.library ?? null,
    scratch: { dir: null, kept: shards.every((r) => r.scratch?.kept) },   // per shard: shards[].scratch
    seconds: Math.max(0, ...shards.map((r) => r.seconds)), tally, notSelected: names.length - suites.length, suites, optional, flaky, runAttempt,
    logSha256: createHash("sha256").update(suites.map((x) => `${x.name}\t${x.outSha256 ?? ""}`).join("\n")).digest("hex"),
    shards: shards.map((r) => ({ index: r.shard!.index, of: o.of, hash: r.shard!.hash, verdict: r.verdict, head: r.head, prHead: r.prHead ?? null, seconds: r.seconds, suites: r.suites.length, scratch: r.scratch, logSha256: r.logSha256, optional: r.optional ?? {}, flaky: r.flaky ?? {}, runAttempt: r.runAttempt ?? null })),
    partition: { of: o.of, hash }, problems,
  };
  return { problems, merged };
}

// ---- --times: suite-times.json from shard receipts (suites[].ms, os.platform) ----
/** Each OS's median seconds per suite over the receipts given (files, or dirs walked for *.json: a README or a log beside
 *  them is passed over). Only suites that passed count (a timeout's time is its cap, not the suite's), so an OS whose
 *  receipts passed nothing has an empty table; a merged receipt (it has `shards`) is skipped: its suites are its shards'
 *  again. Any other file is refused by name: a gate log given by name (it doesn't say which OS it ran on), JSON that isn't a receipt. */
export function timesFrom(inputs: string[], names = NAMES()): Record<string, Record<string, number>> {
  const files: string[] = [], walk = (p: string, named: boolean) => { if (fs.statSync(p).isDirectory()) for (const e of fs.readdirSync(p).sort()) walk(path.join(p, e), false); else if (named || p.endsWith(".json")) files.push(p); };
  for (const p of inputs) walk(p, true);
  const seen: Record<string, Record<string, number[]>> = {};
  for (const f of files) {
    if (!f.endsWith(".json")) throw new Error(`${f}: not a receipt (.json); a gate log doesn't say which OS it ran on`);
    let r: Receipt & { shards?: unknown }; try { r = JSON.parse(fs.readFileSync(f, "utf8")); } catch { throw new Error(`${f}: not JSON`); }
    if (!Array.isArray(r?.suites) || !r.os?.platform) throw new Error(`${f}: not a gate receipt (it needs suites and os.platform)`);
    if (r.shards) continue;
    const t = (seen[r.os.platform] ??= {});
    for (const s of r.suites) if (s.status === "pass" && names.includes(s.name) && Number.isFinite(s.ms)) (t[s.name] ??= []).push(s.ms / 1000);
  }
  const median = (v: number[]) => { const s = [...v].sort((a, b) => a - b), m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
  return Object.fromEntries(Object.keys(seen).sort().map((p) => [p, Object.fromEntries(names.filter((n) => seen[p][n]).map((n) => [n, Math.round(median(seen[p][n]) * 10) / 10]))]));
}
/** Write suite-times.json from `inputs`, whole or not at all; an OS they give no passing time for keeps the table it had.
 *  Says what each OS's table covers, and names any receipt OS the gate doesn't run on (its times go nowhere). */
export function writeTimes(inputs: string[], file = TIMES_FILE): string[] {
  const t = timesFrom(inputs), old = (() => {
    let text: string; try { text = fs.readFileSync(file, "utf8"); } catch (e) { if ((e as NodeJS.ErrnoException).code === "ENOENT") return {}; throw new Error(`${file}: unreadable (${(e as Error).message}); nothing written`); }
    try { return JSON.parse(text); } catch { throw new Error(`${file}: not JSON; nothing written (fix or delete it: its other OSes' tables would be lost)`); } })();
  const fresh = (p: string) => !!t[p] && Object.keys(t[p]).length > 0;
  const out = Object.fromEntries(PLATFORMS.map((p) => [p, fresh(p) ? t[p] : old?.[p] ?? {}]));
  const part = `${file}.${process.pid}.part`;   // written beside, then renamed over: a write cut short (a full disk) leaves the old file as it was
  try { fs.writeFileSync(part, JSON.stringify(out, null, 1) + "\n"); fs.renameSync(part, file); } catch (e) { fs.rmSync(part, { force: true }); throw e; }
  const lines = PLATFORMS.map((p) => { const missing = untimed(NAMES(), out[p]);
    return `${p.padEnd(6)} ${Object.keys(out[p]).length} suites${fresh(p) ? "" : t[p] ? " (kept: no suite passed in this OS's receipts)" : " (kept: no receipt from this OS)"}${missing.length ? `; ${missing.length} weigh the default ${DEFAULT_SECONDS} s: ${missing.join(" ")}` : ""}`; });
  const strangers = Object.keys(t).filter((p) => !(PLATFORMS as readonly string[]).includes(p));
  return strangers.length ? [...lines, `ignored: receipts from ${strangers.join(", ")} (the gate's tables are ${PLATFORMS.join(", ")})`] : lines;
}
if (import.meta.main) {
  const argv = process.argv.slice(2);
  let inputs: string[] = [];
  if (argv.includes("--fetch-times")) {
    // the upstream's green runs (a fork's main can be months stale); each run's shard receipts, every OS
    const a = argv[argv.indexOf("--fetch-times") + 1], runs = a === undefined ? 8 : /^[1-9]\d*$/.test(a) ? Number(a) : NaN, repo = "anima-research/eidoverse-worlds";
    if (!Number.isFinite(runs)) { console.log(`--fetch-times takes how many runs to read (1 or more; 8 when left out), not "${a}"`); process.exit(2); }
    const gh = (args: string[]) => spawnSync("gh", args, { encoding: "utf8" });
    const said = (r: ReturnType<typeof gh>) => r.error ? `gh could not be started (${r.error.message}): install the GitHub CLI (https://cli.github.com) and run \`gh auth login\`` : (r.stderr ?? "").trim().split("\n").at(-1) ?? "";
    const list = gh(["run", "list", "-R", repo, "-w", "protocol-gate", "-s", "success", "-L", String(runs), "--json", "databaseId", "-q", ".[].databaseId"]);
    if (list.error || list.status !== 0) { console.log(`gh run list failed: ${said(list)}`); process.exit(1); }
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "suite-times-"));
    process.on("exit", () => fs.rmSync(tmp, { recursive: true, force: true }));   // on each exit this process makes (process.exit skips a finally); a signal still leaves it
    for (const id of list.stdout.split("\n").filter(Boolean)) {
      const d = gh(["run", "download", id, "-R", repo, "-p", "gate-shard-receipt-*", "-D", path.join(tmp, id)]);
      console.log(`  run ${id}: ${d.status === 0 ? "receipts downloaded" : `no receipts (${said(d)})`}`);
      if (d.status === 0) inputs.push(path.join(tmp, id));
    }
  } else if (argv.includes("--times")) inputs = argv.slice(argv.indexOf("--times") + 1);
  if (!inputs.length) { console.log("bun test/gate/shard.ts --times <receipt.json | dir>…  |  --fetch-times [runs]"); process.exit(2); }
  try { for (const l of writeTimes(inputs)) console.log(`suite-times.json: ${l}`); }
  catch (e) { console.log(`suite-times.json: not written: ${(e as Error).message}`); process.exit(1); }
}
