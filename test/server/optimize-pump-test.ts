// bun test/server/optimize-pump-test.ts — the optimizer pump with a FAKE child (OPT_CMD): estimate defer with queue
// continuation, success (+ stale .deferred retired), 'not smaller' marker, capped child death → .deferred (its retry
// by a later boot sweep isn't driven here), wrapper 126 → environmental (no marker, queue dropped), stale-marker retirement when the variant
// exists already, and both boot sweeps skipped under SKIP_OPT_SWEEP (subprocess). Each case owns its store.
import { mkdtempSync, mkdirSync, writeFileSync, existsSync, readFileSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, basename } from "node:path";
import { spawnSync } from "node:child_process";
const ok = (v: unknown, why: string) => { if (!v) { console.error("FAIL", why); process.exit(1); } };
const root = mkdtempSync(join(tmpdir(), "optpump-"));
const fake = join(root, "fake-optimizer.ts");   // TS, run by bun (upload.ts OPT_CMD): a #!/bin/sh fake is no executable on Windows
// the fake child reads its verdict from a file beside the source: "0" writes dest, "2" exits 2, "sig" dies by a signal
writeFileSync(fake, `import { readFileSync, appendFileSync, mkdirSync, writeFileSync, writeSync, existsSync } from "node:fs";
import { dirname } from "node:path";
const [src, dest] = process.argv.slice(2).filter((a) => !a.startsWith("--"));
let v = "0"; try { v = readFileSync(src + ".verdict", "utf8").trim(); } catch { /* none: success */ }
if (process.env.OPT_RECEIPTS) appendFileSync(process.env.OPT_RECEIPTS, dest + "\\n");   // every invocation leaves a receipt the harness can count
const err = (s: string) => writeSync(2, s + "\\n");
if (v === "sig") process.kill(process.pid, "SIGKILL");   // a signal death; SIGSEGV made bun dump core (~13 s a run). Linux-only row
if (v === "hang") { setInterval(() => {}, 1 << 30); await new Promise(() => {}); }   // never answers
if (v === "late") {   // answers only once its pipe closes (the child timeout's stop), then finishes inside the grace: exit 0
  for await (const _ of Bun.stdin.stream()) { /* only EOF is read */ }
  mkdirSync(dirname(dest), { recursive: true }); writeFileSync(dest, "tiny"); process.exit(0);
}
if (v === "orphan" && !existsSync(src + ".orphan")) {   // first run: a grandchild keeps our stderr open past our exit
  const { spawn } = await import("node:child_process");
  const g = spawn(process.execPath, ["-e", "setTimeout(() => {}, 60000)"], { detached: true, stdio: ["ignore", "ignore", "inherit"] }); g.unref();   // win32 too, to outlive us: a leaf, so no window
  writeFileSync(src + ".orphan", String(g.pid)); mkdirSync(dirname(dest), { recursive: true }); writeFileSync(dest, "tiny"); process.exit(0);
} else if (v === "orphan") v = "0";
if (v === "0") { mkdirSync(dirname(dest), { recursive: true }); writeFileSync(dest, "tiny"); process.exit(0); }
if (v === "long") {
  for (let i = 0; i < 30; i++) err(\`[optimize] per-texture note \${i}: no sharp to resize it — a long line padded out to well over one hundred characters of text\`);
  err("[optimize] not smaller (1.00x) recipe=texel1024 __TOOLS__"); process.exit(2);
}
err("fake verdict " + v); process.exit(Number(v));
`);
process.env.SKIP_OPT_SWEEP = "1";   // the parent's own boot timers must not sweep the real library through the fake
process.env.WORLDS_DIR = join(root, "worlds"); process.env.OPT_DIR = join(root, "opt"); process.env.JOIN_TOKEN = "t"; process.env.OPT_CMD = fake;   // OPT_DIR: NEVER the checkout's store
process.env.OPT_MEM_BUDGET_MB = "4000"; process.env.OPT_COST_FACTOR = "1000";   // a cap bun itself starts under (the fake is a bun)
 process.env.KTX2_TOKTX = "";
// the verdict names the tools it was measured with (tools-stamp.ts) — THIS process's, the stamp the pump reads verdicts by
const { toolsStamp } = await import("../../server/tools-stamp.ts");
writeFileSync(fake, readFileSync(fake, "utf8").replace("__TOOLS__", toolsStamp()));
const { queueOptimize, optIdle } = await import("../../server/upload.ts");
const { STORE_MIN } = await import("../../server/config.ts");
const src = (name: string, bytes: number, verdict: string) => {
  const dir = join(root, "src"); mkdirSync(dir, { recursive: true });
  const p = join(dir, name); writeFileSync(p, Buffer.alloc(bytes, 1)); writeFileSync(p + ".verdict", verdict); return p;
};
const storeDest = (p: string) => join(STORE_MIN, basename(p));
// 1. estimate defer: 20 MB × factor 1000 > 4000 MB budget → .deferred, and the NEXT item still runs
const big = src("big.glb", 20_000_000, "0"), small = src("small.glb", 1000, "0");
queueOptimize(big); queueOptimize(small); await optIdle();
ok(existsSync(storeDest(big) + ".deferred") && /budget/.test(readFileSync(storeDest(big) + ".deferred", "utf8")), "over-budget item deferred with the reason");
ok(existsSync(storeDest(small)) && readFileSync(storeDest(small), "utf8") === "tiny", "queue continued: the small item after it succeeded");
// 2. success retires a stale .deferred
const s2 = src("s2.glb", 1000, "0"); writeFileSync(storeDest(s2) + ".deferred", "old");
queueOptimize(s2); await optIdle();
ok(existsSync(storeDest(s2)) && !existsSync(storeDest(s2) + ".deferred"), "success removed the stale .deferred");
// 3. exit 2 = not smaller → .failed marker, no .deferred
const s3 = src("s3.glb", 1000, "2"); queueOptimize(s3); await optIdle();
ok(existsSync(storeDest(s3) + ".failed") && !existsSync(storeDest(s3)), "exit 2 → .failed marker, no variant");
// 3b. a long stderr (per-texture notes, then the verdict LAST): the marker keeps the TAIL, so the stamped verdict stands
const { verdictStands } = await import("../../server/store-variants.ts");
const s3b = src("s3b.glb", 1000, "long"); queueOptimize(s3b); await optIdle();
const m3b = existsSync(storeDest(s3b) + ".failed") ? readFileSync(storeDest(s3b) + ".failed", "utf8") : "";
let r3b: any = null; try { r3b = JSON.parse(m3b); } catch { /* not a record */ }
ok(r3b?.kind === "size" && r3b.recipe === "texel1024" && r3b.tail.trimEnd().endsWith(`recipe=texel1024 ${toolsStamp()}`) && verdictStands(m3b), `long stderr → the marker keeps the verdict tail (${m3b.length} chars, ends: ${m3b.slice(-50)})`);
// 4. a variant that exists already (done elsewhere) retires a stale .deferred without spawning
const s4 = src("s4.glb", 1000, "0"); mkdirSync(STORE_MIN, { recursive: true }); writeFileSync(storeDest(s4), "done-elsewhere"); writeFileSync(storeDest(s4) + ".deferred", "stale");
queueOptimize(s4); await optIdle();
ok(!existsSync(storeDest(s4) + ".deferred") && readFileSync(storeDest(s4), "utf8") === "done-elsewhere", "existing variant: stale .deferred retired, variant untouched");
// 5. capped child death (Linux only: the cap wrapper) → .deferred with 'child died', queue continues
if (process.platform === "linux") {
  const s5 = src("s5.glb", 1000, "sig"), s6 = src("s6.glb", 1000, "0"); queueOptimize(s5); queueOptimize(s6); await optIdle();
  ok(existsSync(storeDest(s5) + ".deferred") && /died/.test(readFileSync(storeDest(s5) + ".deferred", "utf8")), "signalled child under the cap → .deferred 'child died'");
  ok(existsSync(storeDest(s6)), "queue continued after the death");
  // 6. wrapper 126 (a hard RLIMIT_DATA below the budget) → environmental: no marker, queue dropped
  // a 2 GB HARD data limit (soft first — dash refuses to drop the hard limit below the soft one) makes the wrapper's
  // `ulimit -d <budget>` fail: the 126 path. bun itself must still start under it, or the case is skipped.
  const canLimit = spawnSync("/bin/sh", ["-c", "ulimit -S -d 2000000 && ulimit -H -d 2000000 && /bin/sh -c 'ulimit -d 4000000000' 2>/dev/null; echo $?"], { encoding: "utf8" }).stdout.trim();   // a 2 GB hard limit (bun starts) that a 4 TB budget cannot raise
  if (canLimit !== "0") {
    const sh = spawnSync("/bin/sh", ["-c", `ulimit -S -d 2000000 && ulimit -H -d 2000000; exec "${process.execPath}" -e 'process.env.OPT_MEM_BUDGET_MB="4000000000"; const {queueOptimize,optIdle}=await import("./server/upload.ts"); const {STORE_MIN}=await import("./server/config.ts"); const fs=await import("node:fs"); const p=${JSON.stringify(join(root, "src", "s8.glb"))}; fs.writeFileSync(p, Buffer.alloc(1000,1)); fs.writeFileSync(p+".verdict","0"); queueOptimize(p); await optIdle(); console.log(JSON.stringify({variant:fs.existsSync(STORE_MIN+"/s8.glb"), deferred:fs.existsSync(STORE_MIN+"/s8.glb.deferred"), failed:fs.existsSync(STORE_MIN+"/s8.glb.failed")}))'`],
      { env: { ...process.env, OPT_MEM_BUDGET_MB: "4000000000" }, cwd: import.meta.dir + "/../..", encoding: "utf8" });
    const line = sh.stdout.split("\n").find((l) => l.startsWith("{")) ?? "{}";   // the boot-sweep timers log after the JSON
    try { const v = JSON.parse(line); const loud = /cap wrapper failed/.test(sh.stderr + sh.stdout);
      if (v.variant || v.deferred || v.failed || !loud) console.error("126 case saw", JSON.stringify(v), "loud=" + loud, "| tail:", (sh.stderr + sh.stdout).trim().split("\n").slice(-3).join(" // ").slice(0, 400));
      ok(!v.variant && !v.deferred && !v.failed && loud, "wrapper 126: no variant, no marker, loud"); console.log("(126 case ran: wrapper refused under the hard limit, nothing marked)"); }
    catch { console.log("(126 case: bun could not start under the hard limit — skipped: " + (sh.stderr + sh.stdout).split("\n").pop() + ")"); }
  } else console.log("(126 case: cannot set a hard data limit here — skipped)");
} else console.log("(non-Linux: capped-death and 126 cases skipped)");
// 6b. the pump never waits forever on a child (it would hold optIdle and every pass behind it): one that never answers is
//     killed at OPT_CHILD_TIMEOUT_MS and deferred; one whose grandchild keeps its stderr open is read up to a grace past
//     its exit; one that cannot start marks nothing. Each settles, and the item queued behind it runs.
const settles = async () => { let t: any; const r = await Promise.race([optIdle().then(() => true), new Promise<boolean>((res) => { t = setTimeout(() => res(false), 30_000); })]); clearTimeout(t); return r; };
{ process.env.OPT_CHILD_TIMEOUT_MS = "1500"; process.env.OPT_STOP_GRACE_MS = "200";   // the fake ignores its pipe: SIGKILL ends it
  const s9 = src("s9.glb", 1000, "hang"), s10 = src("s10.glb", 1000, "0"); queueOptimize(s9); queueOptimize(s10);
  ok(await settles(), "a child that never answers: optIdle still resolves");
  ok(existsSync(storeDest(s9) + ".deferred") && /no answer/.test(readFileSync(storeDest(s9) + ".deferred", "utf8")) && !existsSync(storeDest(s9) + ".failed"), "…it is killed and deferred (no verdict)");
  ok(existsSync(storeDest(s10)), "…and the item behind it ran");
  delete process.env.OPT_CHILD_TIMEOUT_MS; delete process.env.OPT_STOP_GRACE_MS; }
// a pass that finishes in the grace after its stop is a success: its bookkeeping runs (a stale .deferred is retired), and
// it isn't deferred as a pass that never answered
{ process.env.OPT_CHILD_TIMEOUT_MS = "500";
  const s15 = src("s15.glb", 1000, "late"); mkdirSync(STORE_MIN, { recursive: true }); writeFileSync(storeDest(s15) + ".deferred", "stale");
  queueOptimize(s15);
  ok(await settles(), "a pass that finishes inside its stop grace: optIdle still resolves");
  ok(existsSync(storeDest(s15)) && !existsSync(storeDest(s15) + ".deferred"), `…it is recorded as a success: the variant stays and the stale .deferred is retired (${existsSync(storeDest(s15) + ".deferred") ? readFileSync(storeDest(s15) + ".deferred", "utf8") : "no .deferred"})`);
  delete process.env.OPT_CHILD_TIMEOUT_MS; }
{ const s11 = src("s11.glb", 1000, "orphan"), s12 = src("s12.glb", 1000, "0"); queueOptimize(s11); queueOptimize(s12);
  const t0 = Date.now(), settled = await settles();
  try { process.kill(Number(readFileSync(s11 + ".orphan", "utf8"))); } catch { /* gone */ }
  ok(settled, `a child whose grandchild holds its stderr open: optIdle still resolves (${Date.now() - t0} ms)`);
  ok(existsSync(storeDest(s11)) && !existsSync(storeDest(s11) + ".failed") && existsSync(storeDest(s12)), "…its success is recorded, and the item behind it ran"); }
{ const real = process.env.OPT_CMD; process.env.OPT_CMD = join(root, "no-such-optimizer");
  const s13 = src("s13.glb", 1000, "0"); queueOptimize(s13);
  ok(await settles(), "a child that cannot start: optIdle still resolves");
  ok(!existsSync(storeDest(s13)) && !existsSync(storeDest(s13) + ".failed") && !existsSync(storeDest(s13) + ".deferred"), "…and nothing is marked");
  process.env.OPT_CMD = real; }
// 7. SKIP_OPT_SWEEP: with it set, both sweeps queue NOTHING even with a GLB planted in the store; without it,
//    the same store queues the planted GLB (the positive control). Each direction is its own subprocess: the
//    flag is a config constant read at import.
const { OPT_DIR } = await import("../../server/config.ts");
mkdirSync(join(OPT_DIR, "store"), { recursive: true }); writeFileSync(join(OPT_DIR, "store", "planted.glb"), Buffer.alloc(500, 1));
const receipts = join(root, "sweep-receipts");
const sweep = (skip: boolean) => {
  const rf = join(receipts, skip ? "skip.txt" : "run.txt"); mkdirSync(receipts, { recursive: true }); writeFileSync(rf, "");
  const r = spawnSync(process.execPath, ["-e", 'const u = await import("./server/upload.ts"); u.sweepStore(); u.sweepLibrary(); await u.optIdle(); console.log(JSON.stringify(u.optStatus()))'],
    { env: { ...process.env, SKIP_OPT_SWEEP: skip ? "1" : "0", OPT_RECEIPTS: rf }, cwd: import.meta.dir + "/../..", encoding: "utf8" });
  const status = JSON.parse(r.stdout.split("\n").find((l) => l.startsWith("{")) || "{}");
  const invoked = readFileSync(rf, "utf8").split("\n").filter(Boolean);
  return { status, invoked };
};
// deterministic: the subprocess awaits optIdle() and the proof is the fake child's own receipts, not a queue snapshot
const skipped = sweep(true), ran = sweep(false);
ok(skipped.invoked.length === 0 && skipped.status.queued === 0, `SKIP_OPT_SWEEP=1: the child was never invoked (${skipped.invoked.length} receipts)`);
ok(ran.invoked.some((d) => d.includes("planted.glb")), `SKIP_OPT_SWEEP unset: the planted GLB reached the child (${ran.invoked.length} receipts)`);
// 8. the library sweep never queues a (source, mode) that is already waiting (Greptile #207): a second sweep, or a ↻
//    rebuild pressed before the boot sweep, must not run the same encode twice. The costly case: a ↻ queues both passes
//    FORCED (one starts, one waits), then the sweep adds the same passes unforced; the pump prefers unforced items, so the
//    waiting pass ran unforced AND forced (a plain unforced duplicate is harmless: the pump skips a fresh dest).
//    One planted library model: exactly one --ktx2 and one --lod invocation for it.
{ const lib = join(root, "lib"), models = join(lib, "eidoverse", "assets", "models"); mkdirSync(models, { recursive: true });
  writeFileSync(join(models, "dup.glb"), Buffer.alloc(500, 2));
  const rf = join(receipts, "dup.txt"); writeFileSync(rf, "");
  spawnSync(process.execPath, ["-e", 'const u = await import("./server/upload.ts"); u.rebuildAsset("eidoverse/assets/models/dup.glb"); u.sweepLibrary(); await u.optIdle();'],
    { env: { ...process.env, SKIP_OPT_SWEEP: "0", OPT_RECEIPTS: rf, EIDOVERSE_DIR: lib }, cwd: import.meta.dir + "/../..", encoding: "utf8" });
  const got = readFileSync(rf, "utf8").split("\n").filter((d) => d.includes("dup.glb"));
  ok(got.length === 2, `a ↻ then the boot sweep, one model: ${got.length} encode(s) for it (want 2: one --ktx2, one --lod) ${JSON.stringify(got)}`); }
import("node:fs").then((fs) => fs.rmSync(root, { recursive: true, force: true }));
console.log("optimize-pump: cases passed");
