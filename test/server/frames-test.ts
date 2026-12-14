// test/server/frames-test.ts — server/frames.ts: stage-frame segments rotate, gzip, trim, and pause under the disk floor or a failed write (#155).
//   BUN_RUNTIME_TRANSPILER_CACHE_PATH=0 bun test/server/frames-test.ts
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { suite } from "../gate/suite.ts";

const S = suite("frames");
const scratch = mkdtempSync(join(resolve(import.meta.dir, "..", ".."), ".frames-test-"));
const said: string[] = [];
const orig = { log: console.log, warn: console.warn, error: console.error };
// the recorder's log lines are kept to be read, not printed
const hush = async (fn: () => unknown) => { for (const k of ["log", "warn", "error"] as const) console[k] = (...a: unknown[]) => { said.push(`${k} ${a.join(" ")}`); };
  try { await fn(); } finally { Object.assign(console, orig); } };
try {
  Object.assign(process.env, { RECORD_FRAMES: "1", SKIP_OPT_SWEEP: "1", WORLDS_DIR: join(scratch, "worlds"), OPT_DIR: join(scratch, "opt"), EIDOVERSE_DIR: join(scratch, "lib") });
  const { FrameRecorder, segments, framesConfig, framesDisk, framesIdle, framesStatus } = await import("../../server/frames.ts");
  let free = 1e12;
  framesDisk.free = () => free;
  Object.assign(framesConfig, { segmentBytes: 1000, keepBytes: 1e12, minFreeBytes: 2_000_000 });
  const world = (name: string) => { const d = join(scratch, "worlds", name); mkdirSync(d, { recursive: true }); return d; };
  const frame = (i: number) => JSON.stringify({ type: "frame", seq: i, t: 1000 + i, poses: { a: { p: [i, 0, i % 7] } } });
  const lines = (d: string, name: string) => (name.endsWith(".gz") ? new TextDecoder().decode(Bun.gunzipSync(readFileSync(join(d, name)))) : readFileSync(join(d, name), "utf8")).split("\n").filter(Boolean);

  const since = (n: number, kind: string, has: string) => said.slice(n).filter((l) => l.startsWith(kind) && l.includes(has));
  const closedOrder = (n: number) => since(n, "log", "closed stage-frame segment").map((l) => /segment \S*[/\\](frames-\S+)/.exec(l)![1]);
  let route!: typeof import("../../server/routes.ts").route;
  await hush(async () => { ({ route } = await import("../../server/routes.ts")); });
  const health = async () => (await (await route(new Request("http://x/health"), {} as never))!.json()) as { recording: string; recordingStopped?: string };

  // a crash leaves raw segments and a half-made .gz.tmp; a pre-#155 server left frames-<boot>.jsonl
  const A = world("a");
  for (const n of ["frames-5.jsonl", "frames-3.jsonl", "frames-4-0002.jsonl", "frames-4-0001.jsonl"]) writeFileSync(join(A, n), frame(-1) + "\n");
  writeFileSync(join(A, "frames-5-0002.jsonl.gz.tmp"), "half");
  const a = new FrameRecorder(A, "a", 7);
  await hush(() => { for (let i = 0; i < 60; i++) a.append(i < 30 ? '[{"id":"x"}]' : '[{"id":"x"},{"id":"y"}]', frame(i), 1e6 + i); return framesIdle(); });
  const ours = segments(A).map((s) => s.name).filter((n) => n.startsWith("frames-7-"));
  const sizes = ours.map((n) => lines(A, n).join("\n").length + lines(A, n).length);
  S.check("F1 a segment closes once it reaches FRAMES_SEGMENT_MB, numbered in order", ours.length >= 2 && sizes.every((n) => n >= 1000 && n < 1000 + 120)
    && ours.every((n, i) => n === `frames-7-${String(i + 1).padStart(4, "0")}.jsonl.gz`), { ours, sizes });
  const open = readdirSync(A).filter((n) => n.endsWith(".jsonl"));
  const all = [...ours, ...open].flatMap((n) => lines(A, n));
  S.check("F2 closed segments are gzip that decompresses to exactly the frames written, in order, each opening with a roster",
    JSON.stringify(all.filter((l) => l.includes('"frame"'))) === JSON.stringify(Array.from({ length: 60 }, (_, i) => frame(i)))
      && [...ours, ...open].every((n) => lines(A, n)[0].includes('"roster"')) && open.length === 1, { open, first: ours.map((n) => lines(A, n)[0].slice(0, 30)) });
  const order = closedOrder(0).filter((n) => !n.startsWith("frames-7-"));
  S.check("F3 a crash's leftovers are gzipped oldest first (boot, then segment) and the .gz.tmp is gone",
    order.join() === "frames-3.jsonl.gz,frames-4-0001.jsonl.gz,frames-4-0002.jsonl.gz,frames-5.jsonl.gz"
      && !readdirSync(A).some((n) => n.endsWith(".tmp") || /^frames-[345][-.].*jsonl$/.test(n)), { order, dir: readdirSync(A) });

  const B = world("b");
  framesConfig.keepBytes = 600;
  const b = new FrameRecorder(B, "b", 9), nB = said.length;
  await hush(() => { for (let i = 0; i < 200; i++) b.append("[]", frame(i), 2e6 + i); return framesIdle(); });
  const kept = segments(B), dels = since(nB, "warn", "FRAMES_KEEP_MB");
  const total = kept.reduce((s, x) => s + x.size, 0);
  S.check("F4 past FRAMES_KEEP_MB the oldest segments are deleted, each with a log line; the newest stay",
    !kept.some((s) => s.name === "frames-9-0001.jsonl.gz") && kept.length >= 2 && total <= 600 && dels.length >= 1 && dels.some((l) => l.includes("frames-9-0001.jsonl.gz")),
    { kept, total, dels: dels.length });
  framesConfig.keepBytes = 1e12;

  const C = world("c"), D = world("d");
  const c = new FrameRecorder(C, "c", 11), d = new FrameRecorder(D, "d", 11), nC = said.length;
  let under!: Awaited<ReturnType<typeof health>>;
  await hush(async () => {
    c.append("[]", frame(0), 3e6); d.append("[]", frame(0), 3e6);
    free = 1_000_000;
    for (let t = 1000; t <= 3000; t += 1000) { c.append("[]", frame(1), 3e6 + t); d.append("[]", frame(1), 3e6 + t); }
    await framesIdle(); under = await health();
    free = 1e12;
    c.append("[]", frame(2), 3e6 + 4000); d.append("[]", frame(2), 3e6 + 4000);
  });
  const paused = since(nC, "error", "PAUSED"), resumed = since(nC, "log", "resumed"), over = await health();
  S.check("F5 under FRAMES_MIN_FREE_MB recording pauses in every world (one error line, /health says why; the closed segment waits raw) and resumes once space returns",
    paused.length === 1 && paused[0].includes("FRAMES_MIN_FREE_MB") && under.recording === "stopped" && !!under.recordingStopped && resumed.length === 1 && over.recording === "on" && !over.recordingStopped
      && [C, D].every((x) => readdirSync(x).sort().join() === "frames-11-0001.jsonl,frames-11-0002.jsonl" && lines(x, "frames-11-0001.jsonl").length === 2),
    { c: readdirSync(C), d: readdirSync(D), over: over.recording, resumed: resumed.length });

  // directories squat on segments 1-4 (a partial write's file would too): each write throws EISDIR, and a number whose
  // file exists is never used again, so the retries walk on until segment 5 takes the write
  const E = world("e"), e = new FrameRecorder(E, "e", 13), nE = said.length;
  for (let n = 1; n <= 4; n++) mkdirSync(join(E, `frames-13-000${n}.jsonl`));
  let threw: unknown = null, mid!: Awaited<ReturnType<typeof health>>;
  await hush(async () => {
    try { for (let t = 0; t < 4000; t += 500) e.append("[]", frame(t), 4e6 + t); } catch (err) { threw = err; }
    mid = await health();
    e.append("[]", frame(9), 4e6 + 4000); await framesIdle();
  });
  const wPaused = since(nE, "error", "PAUSED");
  S.check("F6 a failing write never throws into the tick: one error line, /health says why, and it retries on a new segment until a write lands",
    threw === null && wPaused.length === 1 && wPaused[0].includes("EISDIR") && mid.recording === "stopped" && (mid.recordingStopped ?? "").includes("EISDIR")
      && since(nE, "log", "resumed").length === 1 && existsSync(join(E, "frames-13-0005.jsonl")) && lines(E, "frames-13-0005.jsonl").at(-1) === frame(9),
    { threw: String(threw), wPaused: wPaused.length, mid, dir: readdirSync(E) });

  // just above the floor, but with no room for a gzip of raw/4: the segment stays raw until there is
  const G = world("g"), g = new FrameRecorder(G, "g", 15), nG = said.length;
  await hush(async () => {
    free = framesConfig.minFreeBytes + 100;
    for (let i = 0; i < 20; i++) g.append("[]", frame(i), 5e6 + i); await framesIdle();
  });
  const leftRaw = readdirSync(G).sort(), warned = since(nG, "warn", "left frames-15-0001.jsonl raw");
  await hush(async () => { free = 1e12; for (let i = 20; i < 40; i++) g.append("[]", frame(i), 5e6 + i); await framesIdle(); });
  S.check("F7 a gzip waits for room above FRAMES_MIN_FREE_MB (raw/4): the segment stays raw, logged, and is gzipped at a later close",
    leftRaw.join() === "frames-15-0001.jsonl,frames-15-0002.jsonl" && warned.length >= 1 && segments(G).map((s) => s.name).join().startsWith("frames-15-0001.jsonl.gz,frames-15-0002.jsonl.gz"),
    { leftRaw, warned: warned.length, after: readdirSync(G) });

  // H's 5 MB leftover is queued before I's small segment: one server-wide queue finishes H first
  const H = world("h"), I = world("i"), nH = said.length;
  writeFileSync(join(H, "frames-1.jsonl"), (frame(0) + "\n").repeat(80_000));
  const h = new FrameRecorder(H, "h", 17), i2 = new FrameRecorder(I, "i", 17);
  await hush(async () => { h.append("[]", frame(0), 6e6); for (let i = 0; i < 20; i++) i2.append("[]", frame(i), 6e6 + i); await framesIdle(); });
  const hi = closedOrder(nH);
  S.check("F8 one gzip at a time across the server: a world's small segment waits behind another world's big one",
    hi.indexOf("frames-1.jsonl.gz") === 0 && hi.includes("frames-17-0001.jsonl.gz"), hi);

  // J's directory vanishes before its queued job runs: that job fails alone, logged, and K's still runs
  const J = world("j"), K = world("k"), nJ = said.length;
  const j = new FrameRecorder(J, "j", 19), k = new FrameRecorder(K, "k", 19);
  await hush(async () => { j.append("[]", frame(0), 7e6); rmSync(J, { recursive: true }); for (let i = 0; i < 20; i++) k.append("[]", frame(i), 7e6 + i); await framesIdle(); });
  S.check("F9 one failed job can't stop the queue: it is logged and the next world's gzip still runs",
    since(nJ, "error", "[world:j] stage-frame compaction failed").length >= 1 && segments(K).some((s) => s.name === "frames-19-0001.jsonl.gz"), { said: said.slice(nJ).map((l) => l.slice(0, 80)), k: readdirSync(K) });
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
S.done();
