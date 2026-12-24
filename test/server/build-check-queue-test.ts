// bun test/server/build-check-queue-test.ts — the build check's queue (server/
// build-check-queue.ts) answers for the bytes it checked, and always gets its
// worker back:
//   - a file replaced in place — same path, same size, its mtime put back —
//     is checked again, not served the old file's report;
//   - a worker that floods stderr and then answers is heard (its stderr is
//     drained to a bounded tail: Bun buffers an unread pipe itself, so this
//     bounds the sequencer's memory rather than unblocking the child);
//   - a worker that ignores SIGTERM and never answers is killed after the
//     grace, the ask fails, the process is gone, and the next check runs;
//   - output past the cap is no report.
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, statSync, utimesSync, rmSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
const dir = mkdtempSync(join(tmpdir(), "checkq-"));
process.env.OPT_DIR = join(dir, "opt");
const Q = await import("../../server/build-check-queue.ts");
const { boxes, buildGlb } = await import("../fixtures/two-storey-fixture.ts");
const { mkCheck } = await import("../harness/harness.ts");
const { until, tryUntil } = await import("../gate/wait.ts");
const { check, tally } = mkCheck();

const real = Q.checkConfig.runner;
const worker = (name: string, body: string) => { const f = join(dir, `${name}.ts`); writeFileSync(f, body); return f; };
const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };
// a worker's wait for a gate file the test writes (a condition, in the child; no fixed sleep)
const gated = (g: string) => `await new Promise((go) => { const t = setInterval(() => { if (require("node:fs").existsSync(${JSON.stringify(g)})) { clearInterval(t); go(0); } }, 20); });`;
const outcome = (p: Promise<unknown>) => p.then((r: any) => ({ ok: true as const, r }), (e: Error) => ({ ok: false as const, e: e.message }));

try {
  console.log("the bytes, not the timestamps:");
  {
    const f = join(dir, "model.glb");
    const good = await buildGlb(boxes as any);
    writeFileSync(f, good);
    // a whole-millisecond mtime, so putting it back is exact
    const pinned = new Date(Math.floor(Date.now() / 1000) * 1000 - 60_000);
    utimesSync(f, pinned, pinned);
    const first = await outcome(Q.checkFile(f));
    check("a model is checked", first.ok && Array.isArray((first as any).r.levels), JSON.stringify(first).slice(0, 160));
    const { atime, mtime } = statSync(f);
    // the same length, not a GLB, and the old mtime put back
    writeFileSync(f, new Uint8Array(good.length).fill(0x41));
    utimesSync(f, atime, mtime);
    check("(the replacement has the same size and mtime)", statSync(f).size === good.length && statSync(f).mtimeMs === pinned.getTime());
    const second = await outcome(Q.checkFile(f));
    check("the replaced file is checked again — and fails, rather than getting the old file's clean report", !second.ok, JSON.stringify(second).slice(0, 160));
    writeFileSync(f, good);
    Q.checkConfig.runner = worker("rerun", `console.log(JSON.stringify({ levels: ["re-run"] }));`);   // a fresh check would answer this
    const third = await outcome(Q.checkFile(f)); Q.checkConfig.runner = real;
    check("putting the original back answers from the cache at once", third.ok && JSON.stringify((third as any).r) === JSON.stringify((first as any).r), JSON.stringify(third).slice(0, 160));
  }

  console.log("\nthe bytes that were asked about, not the bytes there later:");
  {
    // a worker that reports what it read, held until the test lets it go so the next ask queues behind
    const seerGate = join(dir, "seer-gate");
    Q.checkConfig.runner = worker("seer", `${gated(seerGate)} console.log(JSON.stringify({ seen: await Bun.file(process.argv[2]).text() }));`);
    const f = join(dir, "mutable.glb"), jobs = join(dir, "opt", "checks", "jobs");
    writeFileSync(f, "PPPP");
    const ahead = Q.checkFile(f, 4);           // occupies the worker
    await until("P's snapshot is taken", () => existsSync(jobs) && readdirSync(jobs).length === 1, { ms: 3000, step: 10 });
    writeFileSync(f, "AAAA");
    const askA = Q.checkFile(f, 4.5);          // A is hashed now, its check waits in the queue
    await until("A's snapshot is taken", () => readdirSync(jobs).length === 2, { ms: 3000, step: 10 });
    writeFileSync(f, "BBBB");                  // replaced before A's worker starts
    writeFileSync(seerGate, "go");
    const [, first] = await Promise.all([outcome(ahead), outcome(askA)]);
    writeFileSync(f, "AAAA");                  // the original back
    const second = await outcome(Q.checkFile(f, 4.5));
    check("a file replaced while its check is queued: the report is of the bytes that were asked about",
      first.ok && (first as any).r.seen === "AAAA", JSON.stringify(first));
    check("...so the original's bytes, put back, get the original's report — never the replacement's",
      second.ok && (second as any).r.seen === "AAAA", JSON.stringify(second));
    Q.checkConfig.runner = real;
  }

  console.log("\na snapshot that can't be written:");
  {
    // the write starts when the ask is queued and is first awaited when its turn comes: a failure in between must be
    // the ask's failure, not a rejection nobody holds (the process treats one of those as fatal)
    const { sha256Bytes } = await import("../../shared/protocol/hash.js");
    const holdGate = join(dir, "hold-gate"), jobs = join(dir, "opt", "checks", "jobs");
    Q.checkConfig.runner = worker("hold", `${gated(holdGate)} console.log(JSON.stringify({ levels: [] }));`);
    const holdFile = join(dir, "hold.glb"); writeFileSync(holdFile, "HOLD");
    const ahead = outcome(Q.checkFile(holdFile, 6));
    await until("the queue is busy", () => existsSync(jobs) && readdirSync(jobs).length === 1, { ms: 3000, step: 10 });
    const bytes = new TextEncoder().encode("UNWRITABLE");
    const blocked = join(jobs, `${sha256Bytes(bytes)}.glb`);
    mkdirSync(blocked);   // a directory where the snapshot goes: the write rejects
    const loose: unknown[] = []; const onLoose = (e: unknown) => loose.push(e);
    process.on("unhandledRejection", onLoose);
    const asked = outcome(Q.checkFile(holdFile, 6.5, bytes));
    // the write's rejection settles while the ask still waits behind the held worker; two macrotask turns let it surface
    await new Promise((r) => setImmediate(r)); await new Promise((r) => setImmediate(r));
    const looseBefore = loose.length;
    writeFileSync(holdGate, "go");
    const [, r] = await Promise.all([ahead, asked]);
    await new Promise((r2) => setImmediate(r2));
    process.off("unhandledRejection", onLoose);
    check("a snapshot write that fails while the check waits its turn is not an unhandled rejection", looseBefore === 0 && loose.length === 0, String(loose[0] ?? ""));
    check("...and the ask fails", !r.ok, JSON.stringify(r).slice(0, 160));
    rmSync(blocked, { recursive: true, force: true });
    Q.checkConfig.runner = real;
  }

  console.log("\nthe worker, owned to the end:");
  Q.checkConfig.timeoutMs = 1500; Q.checkConfig.graceMs = 500;
  const pidFile = join(dir, "pid");
  const f2 = join(dir, "model2.glb");
  writeFileSync(f2, await buildGlb([[-3, 0, -3, 3, 0.2, 3]] as any));
  {
    // 1MB on stderr — far past a pipe's buffer — then a report
    Q.checkConfig.timeoutMs = 30_000;   // this row is about the drain, not the kill: a cold bun on a Windows runner can take >1.5 s to start
    Q.checkConfig.runner = worker("loud", `process.stderr.write("x".repeat(1 << 20)); console.log(JSON.stringify({ loud: true, levels: [] }));`);
    const r = await outcome(Q.checkFile(f2, 1.5));
    check("a worker that floods stderr before answering is heard (its stderr is drained)", r.ok && (r as any).r.loud === true, JSON.stringify(r).slice(0, 160));
  }
  {
    Q.checkConfig.timeoutMs = 8000;   // long enough for a cold bun to start and write its pid before the kill it is testing
    Q.checkConfig.runner = worker("stuck", `require("node:fs").writeFileSync(${JSON.stringify(pidFile)}, String(process.pid));
process.on("SIGTERM", () => {});   // won't stop when asked
process.stderr.write("y".repeat(1 << 20));
setInterval(() => {}, 1000);`);
    const t0 = performance.now();
    const r = await outcome(Q.checkFile(f2, 2.5));
    const ms = performance.now() - t0, pid = existsSync(pidFile) ? Number(readFileSync(pidFile, "utf8")) : NaN;   // no pid: the worker never started, and the rows below fail rather than the file
    check("a worker that ignores SIGTERM and never answers: the ask fails as timed out, within timeout + grace",
      !r.ok && /timed out/.test((r as any).e) && ms < 8000 + 500 + 1500, `${ms.toFixed(0)}ms ${JSON.stringify(r)}`);
    check("...and the worker is gone (killed after the grace)", Number.isFinite(pid) && !alive(pid), `pid ${pid}`);
  }
  {
    Q.checkConfig.runner = worker("chatty", `process.stdout.write("z".repeat(6 << 20)); console.log("{}");`);
    const r = await outcome(Q.checkFile(f2, 3.5));
    check("output past the cap is no report", !r.ok && /not a report/.test((r as any).e), JSON.stringify(r).slice(0, 160));
  }
  {
    Q.checkConfig.runner = real; Q.checkConfig.timeoutMs = 90_000;
    const r = await outcome(Q.checkFile(f2));
    check("the next ordinary check runs and answers", r.ok && Array.isArray((r as any).r.levels), JSON.stringify(r).slice(0, 160));
  }
  {
    // twenty concurrent asks for one uncached model read and hash its bytes once, not twenty times
    Q.checkConfig.runner = worker("quick15", `console.log(JSON.stringify({ levels: [] }));`);
    const f15 = join(dir, "once.glb"); writeFileSync(f15, new Uint8Array(1 << 20).fill(9));
    const o = Bun.file; let reads = 0;
    (Bun as any).file = (p: any, ...a: any[]) => { if (String(p) === f15) reads++; return (o as any)(p, ...a); };
    try { await Promise.all(Array.from({ length: 20 }, () => outcome(Q.checkFile(f15, 2)))); } finally { (Bun as any).file = o; }
    Q.checkConfig.runner = real;
    check("twenty concurrent asks for one uncached model read it once", reads === 1, `${reads} reads`);
  }
  console.log("\nbounded (review r3 F1): a public door can't fill the disk or the queue:");
  {
    const jobsDir = join(dir, "opt", "checks", "jobs");
    // a worker that waits to be let go: the queue holds still while we look at it
    const gate = join(dir, "gate");
    Q.checkConfig.runner = worker("held", `${gated(gate)} console.log(JSON.stringify({ levels: [], scale: Number(process.argv[3]) }));`);
    const big = join(dir, "big.glb");
    writeFileSync(big, new Uint8Array(1 << 20).fill(7));
    Q.resetCheckBudget();
    // one address, a burst of distinct scales: the first CHECK_PER_ADDRESS are taken, the next is refused
    const burst = Array.from({ length: Q.CHECK_PER_ADDRESS + 1 }, (_, i) => outcome(Q.checkFile(big, 0.05 + i * 0.01, undefined, { address: "10.9.9.9" })));
    const settled: any[] = [];
    burst.forEach((p) => p.then((r) => settled.push(r)));
    // the refusal comes after every ask of the burst has read the file (they share one read)
    await tryUntil("the ask past the limit is refused, and a snapshot is on disk", () => settled.some((r) => !r.ok) && existsSync(jobsDir) && readdirSync(jobsDir).length > 0, { ms: 5000, step: 10 });
    const snaps = readdirSync(jobsDir).length;
    check("queued jobs of one model share ONE snapshot on disk, whatever their scales", snaps === 1, `${snaps} snapshot files for ${Q.CHECK_PER_ADDRESS} queued scales of one model`);
    // (never wait on the held worker: a refusal is at once, an accepted ask waits behind the gate; which ask of the
    // burst is the one past the limit is whichever finished reading the file last)
    const limited = settled.filter((r) => !r.ok);
    check(`a burst from one address: the one ask past ${Q.CHECK_PER_ADDRESS} a minute is refused, in words, with a retry`,
      limited.length === 1 && /rate limit .* try again in \d+s/.test(limited[0].e), JSON.stringify(settled));
    // many addresses: the queue fills to its cap, then 503s
    const more: Promise<any>[] = [];
    const moreDone: any[] = [];
    for (let i = 0; i < Q.checkConfig.queueMax + 4; i++) more.push(Q.checkFile(big, 5 + i * 0.01, undefined, { address: `10.8.0.${i}` }).then((r) => ({ ok: true, r }), (e: any) => ({ ok: false, e: e.message, status: e.status })));
    more.forEach((p) => p.then((r) => moreDone.push(r)));
    await tryUntil("the asks past the queue's cap are refused before the worker is let go", () => moreDone.length >= 4, { ms: 5000, step: 10 });
    writeFileSync(gate, "go");
    const all = await Promise.all([...burst, ...more]);
    const full = all.filter((r: any) => !r.ok && r.status === 503);
    check("the queue has a cap: past it a check is refused 503, saying the queue is full", full.length > 0 && full.every((r: any) => /queue is full/.test(r.e)), JSON.stringify(full[0] ?? all.slice(-1)));
    const lost = all.filter((r: any) => !r.ok && r.status !== 503 && !/rate limit/.test(r.e));   // neither answered nor refused at the door
    check("...and the jobs it took all answered", !lost.length && all.filter((r: any) => r.ok).length >= Q.CHECK_PER_ADDRESS, `${all.filter((r: any) => r.ok).length} answered; ${JSON.stringify(lost.slice(0, 2))}`);
    check("an address that was refused is still answered from the cache (a cached answer is never refused)",
      (await outcome(Q.checkFile(big, (all.find((r: any) => r.ok && r.r.scale < 1) as any).r.scale, undefined, { address: "10.9.9.9" }))).ok);
    // the report cache is bounded: fill past the cap, memory and disk stay under it
    const memoMax = Q.checkConfig.memoMax, diskMax = Q.checkConfig.diskMax;
    Q.checkConfig.memoMax = 5; Q.checkConfig.diskMax = 8;
    Q.checkConfig.runner = worker("quick", `console.log(JSON.stringify({ levels: [] }));`);
    for (let i = 0; i < 14; i++) await outcome(Q.checkFile(big, 12 + i * 0.01));
    const onDisk = readdirSync(join(dir, "opt", "checks")).filter((n) => n.endsWith(".json")).length;
    check("the report cache stays under its bound: in memory and on disk", Q.checkStats().memo <= 5 && onDisk <= 8, JSON.stringify({ ...Q.checkStats(), onDisk }));
    Q.checkConfig.memoMax = memoMax; Q.checkConfig.diskMax = diskMax;
    // queueBytes is the cap even for an idle queue (a single over-cap snapshot is refused)
    { const queueBytes = Q.checkConfig.queueBytes; Q.checkConfig.queueBytes = 1 << 10; Q.resetCheckBudget();
      const r = await outcome(Q.checkFile(big, 19.99));
      check("an idle queue refuses one snapshot over queueBytes (503, the queue is full)", !r.ok && (r as any).e.includes("queue is full"), JSON.stringify(r));
      Q.checkConfig.queueBytes = queueBytes; }
    // the per-path digest memo is bounded
    { const digestMax = Q.checkConfig.digestMax; Q.checkConfig.digestMax = 3;
      for (let i = 0; i < 6; i++) { const p = join(dir, `many-${i}.glb`); writeFileSync(p, "same bytes"); await outcome(Q.checkFile(p, 1)); }
      check("the per-path digest memo stays under digestMax", Q.checkStats().digests <= 3, JSON.stringify(Q.checkStats()));
      Q.checkConfig.digestMax = digestMax; }
    // E-187: race timers are cancelled once a worker finishes, so a caller exits naturally right after DONE without waiting for timeoutMs + graceMs
    {
      const tiny = join(dir, "tiny.glb"); writeFileSync(tiny, "glTF");
      const exitRunner = worker("fast-exit", `console.log(JSON.stringify({ levels: [] }));`);
      const driver = worker("natural-exit", `
        process.env.OPT_DIR = ${JSON.stringify(join(dir, "opt-exit"))};
        const Q = await import(${JSON.stringify(new URL("../../server/build-check-queue.ts", import.meta.url).href)});
        Q.checkConfig.runner = ${JSON.stringify(exitRunner)};
        Q.checkConfig.timeoutMs = 30_000; Q.checkConfig.graceMs = 5_000;
        const r = await Q.checkFile(${JSON.stringify(tiny)}, 21.5);
        console.log("DONE", Array.isArray((r as any)?.levels));
      `);
      const child = Bun.spawn([process.execPath, driver], { stdout: "pipe", stderr: "pipe", env: { ...process.env, BUN_RUNTIME_TRANSPILER_CACHE_PATH: "0" } });
      let out = "", tDone: number | null = null;
      const readOut = (async () => {
        const rd = (child.stdout as ReadableStream<Uint8Array>).getReader(), dec = new TextDecoder();
        for (;;) { const { done, value } = await rd.read(); if (done) break; out += dec.decode(value, { stream: true }); if (tDone === null && /DONE true/.test(out)) tDone = performance.now(); }
      })();
      const readErr = new Response(child.stderr).text();
      let guard!: ReturnType<typeof setTimeout>;
      const raced = await Promise.race([
        child.exited.then((code) => ({ done: true as const, code, at: performance.now() })),
        new Promise<{ done: false; code: null; at: number }>((r) => { guard = setTimeout(() => r({ done: false, code: null, at: performance.now() }), 30_000); })
      ]).finally(() => clearTimeout(guard));
      if (!raced.done) { try { child.kill("SIGKILL"); } catch { } }
      await Promise.all([readOut.catch(() => {}), readErr.catch(() => "")]);
      const lag = tDone === null ? Infinity : raced.at - tDone;
      const errTxt = (await readErr.catch(() => "")).trim();
      check("a finished check leaves no uncancelled sleep timer keeping the process alive (exits naturally right after DONE)",
        raced.done && raced.code === 0 && tDone !== null && lag < 3000, `lag=${Number.isFinite(lag) ? lag.toFixed(0) + "ms" : "never"} ${JSON.stringify({ done: raced.done, code: raced.code })} out=${out.trim()} err=${errTxt}`);
    }
    Q.checkConfig.runner = real;
  }

  const left = readdirSync(join(dir, "opt", "checks", "jobs"));
  check("no job snapshots are left behind, finished or failed", left.length === 0, left.join(","));
} finally {
  rmSync(dir, { recursive: true, force: true });
}
console.log(`\n${tally.passed} passed, ${tally.failed} failed`);
process.exit(tally.failed ? 1 : 0);
