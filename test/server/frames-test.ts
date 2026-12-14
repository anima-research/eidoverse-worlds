// test/server/frames-test.ts — server/frames.ts: stage-frame segments rotate, gzip, trim and stop under the disk floor (#155).
//   BUN_RUNTIME_TRANSPILER_CACHE_PATH=0 bun test/server/frames-test.ts
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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
  const { FrameRecorder, closedSegments, framesConfig, framesDisk, framesStatus } = await import("../../server/frames.ts");
  let free = 1e12;
  framesDisk.free = () => free;
  Object.assign(framesConfig, { segmentBytes: 1000, keepBytes: 1e12, minFreeBytes: 2_000_000 });
  const world = (name: string) => { const d = join(scratch, "worlds", name); mkdirSync(d, { recursive: true }); return d; };
  const frame = (i: number) => JSON.stringify({ type: "frame", seq: i, t: 1000 + i, poses: { a: { p: [i, 0, i % 7] } } });
  const lines = (d: string, name: string) => (name.endsWith(".gz") ? new TextDecoder().decode(Bun.gunzipSync(readFileSync(join(d, name)))) : readFileSync(join(d, name), "utf8")).split("\n").filter(Boolean);

  // a crash leaves a raw segment and a half-made .gz.tmp; a pre-#155 server left frames-<boot>.jsonl
  const A = world("a");
  writeFileSync(join(A, "frames-5.jsonl"), frame(-1) + "\n"); writeFileSync(join(A, "frames-5-0002.jsonl.gz.tmp"), "half");
  const a = new FrameRecorder(A, "a", 7);
  await hush(() => { for (let i = 0; i < 60; i++) a.append(i < 30 ? '[{"id":"x"}]' : '[{"id":"x"},{"id":"y"}]', frame(i), i); return a.idle(); });
  const closed = closedSegments(A).map((s) => s.name), ours = closed.filter((n) => n.startsWith("frames-7-"));
  const sizes = ours.map((n) => lines(A, n).join("\n").length + lines(A, n).length);
  S.check("F1 a segment closes once it reaches FRAMES_SEGMENT_MB, numbered in order", ours.length >= 2 && sizes.every((n) => n >= 1000 && n < 1000 + 120)
    && ours.every((n, i) => n === `frames-7-${String(i + 1).padStart(4, "0")}.jsonl.gz`), { ours, sizes });
  const open = readdirSync(A).filter((n) => n.endsWith(".jsonl"));
  const all = [...ours, ...open].flatMap((n) => lines(A, n));
  S.check("F2 closed segments are gzip that decompresses to exactly the frames written, in order, each opening with a roster",
    JSON.stringify(all.filter((l) => l.includes('"frame"'))) === JSON.stringify(Array.from({ length: 60 }, (_, i) => frame(i)))
      && [...ours, ...open].every((n) => lines(A, n)[0].includes('"roster"')) && open.length === 1, { open, first: ours.map((n) => lines(A, n)[0].slice(0, 30)) });
  S.check("F3 a crash's leftovers: the raw pre-#155 file is gzipped (oldest first), the .gz.tmp is gone",
    closed[0] === "frames-5.jsonl.gz" && lines(A, closed[0])[0] === frame(-1) && !readdirSync(A).some((n) => n.endsWith(".tmp") || n === "frames-5.jsonl"), readdirSync(A));

  const B = world("b");
  framesConfig.keepBytes = 600;
  const b = new FrameRecorder(B, "b", 9);
  await hush(() => { for (let i = 0; i < 200; i++) b.append("[]", frame(i), i); return b.idle(); });
  const kept = closedSegments(B), dels = said.filter((l) => l.startsWith("warn") && l.includes("frames-9-") && l.includes("FRAMES_KEEP_MB"));
  const total = kept.reduce((s, x) => s + x.size, 0);
  S.check("F4 past FRAMES_KEEP_MB the oldest segments are deleted, each with a log line; the newest stay",
    !kept.some((s) => s.name === "frames-9-0001.jsonl.gz") && kept.length >= 2 && total <= 600 && dels.length >= 1 && dels.some((l) => l.includes("frames-9-0001.jsonl.gz")),
    { kept, total, dels: dels.length });
  framesConfig.keepBytes = 1e12;

  const C = world("c"), D = world("d");
  const c = new FrameRecorder(C, "c", 11), d = new FrameRecorder(D, "d", 11);
  await hush(async () => {
    c.append("[]", frame(0), 0); d.append("[]", frame(0), 0);
    free = 1_000_000;
    c.append("[]", frame(1), 2000); c.append("[]", frame(2), 2001); d.append("[]", frame(1), 2002);
    await c.idle(); await d.idle();
  });
  let route!: typeof import("../../server/routes.ts").route;
  await hush(async () => { ({ route } = await import("../../server/routes.ts")); });
  const health = await (await route(new Request("http://x/health"), {} as never))!.json();
  const loud = said.find((l) => l.startsWith("error") && l.includes("STOPPED") && l.includes("FRAMES_MIN_FREE_MB"));
  S.check("F5 under FRAMES_MIN_FREE_MB recording stops in every world, loudly (error line, /health), and nothing more is written",
    !!loud && framesStatus.stopped && health.recording === "stopped" && [C, D].every((x) => readdirSync(x).join() === "frames-11-0001.jsonl.gz" && lines(x, "frames-11-0001.jsonl.gz").length === 2),
    { loud, health, c: readdirSync(C), d: readdirSync(D) });
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
S.done();
