// test/shared/clock-pure-test.ts — server clock slew, authority-clock readers, and paced latestRead/backoff unit checks
// consolidated from sclock, server-clock-readers, and latestread.
//   BUN_RUNTIME_TRANSPILER_CACHE_PATH=0 bun test/shared/clock-pure-test.ts
// @ts-nocheck
import { inspectHarness } from "../harness/inspect-harness.ts";
import { latestRead } from "../../client/lib/edit/latest-read.js";
import { backoff } from "../../client/lib/edit/backoff.js";
import { suite } from "../gate/suite.ts";
import { withFakeClock } from "../harness/fake-clock.ts";
import { makeClock, playhead, pauseClock, resumeClock, seekClock, setClockSpeed, isClock } from "../../shared/play-clock.js";

const S = suite("clock-pure", { cap: Infinity });
const { check, done } = S;

// ---- 1. sclock (client/lib/server-clock.js slew, step retirement, floor doubt) ----
await withFakeClock({ perf: true }, async (clk) => {
  const advance = (ms: number) => clk.advance(ms);
  let resetDoubt: (() => void) | null = null;
  try {
    const { noteRoundTrip, serverNow, localNow, clockDebug, noteServerFloor, onClockDoubt } = await import("../../client/lib/server-clock.js");
    resetDoubt = () => onClockDoubt(null);
    const t = localNow();
    noteRoundTrip(t - 20, t + 1000 - 10, t);
    serverNow(); const a = clockDebug();
    noteRoundTrip(t - 10, t + 1100 - 5, t);
    serverNow(); const b = clockDebug();
    check("C1 a 100 ms correction is not taken in one read", Math.abs(b.best - 1100) < 1 && Math.abs(b.shown - 1000) < 5, { a, b });
    advance(300); serverNow(); const c = clockDebug();
    check("C2 …after 300 ms it has moved 15 ms (5% of elapsed)", Math.abs(c.shown - 1015) < 0.01, c);
    advance(1699); serverNow(); const c2 = clockDebug();
    check("C2b …a millisecond short of the 2 s a 100 ms correction takes, it is not yet there", c2.shown < 1100 - 0.01, c2);
    advance(1); serverNow(); const d = clockDebug();
    check("C3 …and at 2 s it is there", Math.abs(d.shown - 1100) < 1, d);
    noteRoundTrip(t - 8, t + 3000 - 4, t);
    serverNow(); const e = clockDebug();
    check("C4 a correction over half a second is taken at once", Math.abs(e.shown - 3000) < 1, e);
    const s0 = localNow();
    for (let i = 0; i < 8; i++) noteRoundTrip(s0 - 2, s0 + 3000 - 1, s0);
    noteRoundTrip(s0 - 2.4, s0 + 4620 - 1.2, s0);
    serverNow(); const f = clockDebug();
    check("C5 a sample that contradicts the older ones by more than half their round trips summed plus STEP_SLACK_MS retires them (a clock step is taken at the next ask)", Math.abs(f.best - 4620) < 1 && Math.abs(f.shown - 4620) < 1, f);
    noteRoundTrip(s0 - 40, s0 + 4620 + 15 - 20, s0);
    serverNow(); const g = clockDebug();
    check("C6 …while a slow sample that agrees within its own round trip changes nothing", Math.abs(g.best - 4620) < 1, g);
    let asks = 0; onClockDoubt(() => asks++);
    const h0 = localNow();
    noteServerFloor(h0 + 4620 - 30);
    check("C7 a floor the estimate already clears asks nothing", asks === 0, { asks });
    noteServerFloor(localNow() + 4620 + 1620);
    check("C8 a floor above the estimate asks for a round trip at once", asks === 1, { asks });
    noteServerFloor(localNow() + 4620 + 1620); noteServerFloor(localNow() + 4620 + 1700);
    check("C9 …once, not per entry (one ask a second)", asks === 1, { asks });
  } finally {
    resetDoubt?.();
  }
});

// ---- 2. server-clock-readers (worldLive().now reads authority clock, not wall clock) ----
{
  inspectHarness("server-clock-readers");
  const { worldLive } = await import("../../client/lib/edit/inspect.js");
  const { serverNow, noteRoundTrip, localNow } = await import("../../client/lib/server-clock.js");
  const t = localNow(); noteRoundTrip(t, t + 5, t + 10);
  const SKEW = 2 * 3600e3;
  withFakeClock({ date: (real) => real() + SKEW }, () => {
    check("the setup: the wall clock reads two hours off the authority's", Math.abs(Date.now() - serverNow() - SKEW) < 1000, `${Date.now() - serverNow()}`);
    const now = worldLive().now;
    check("the world panel's now (sky preset, forecast cursor) is the authority's", Math.abs(now - serverNow()) < 1000, `off by ${Math.round((now - serverNow()) / 1000)} s`);
  });
}

// ---- 3. latestread & backoff (client/lib/edit/latest-read.js + backoff.js) ----
{
  let t = 0; let timers: { at: number; f: () => void }[] = [];
  const later = (f: () => void, ms: number) => { timers.push({ at: t + ms, f }); return timers.length; };
  const flush = async () => { for (let i = 0; i < 10; i++) await Promise.resolve(); };
  const tick = async (to: number) => { while (true) { timers.sort((a, b) => a.at - b.at); const n = timers[0]; if (!n || n.at > to) break; timers.shift(); t = n.at; n.f(); await flush(); } t = to; await flush(); };
  const reset = () => { t = 0; timers = []; };

  const reads: { key: string; tag: string; answer: () => void; refuse: () => void }[] = [];
  const read = (key: string, tag: string) => () => new Promise<void>((okRes, no) => { reads.push({ key, tag, answer: okRes, refuse: () => no(new Error("refused")) }); });

  { reset(); reads.length = 0; const paced = latestRead(250, () => t, later);
    paced("a", read("a", "1"));
    for (let i = 2; i <= 30; i++) paced("a", read("a", String(i)));
    await flush();
    check("L1 thirty asks while one read is in flight start ONE read", reads.length === 1 && reads[0].tag === "1", reads.map((r) => r.tag));
    reads[0].answer(); await flush(); await tick(250);
    check("L2 when it answers, only the NEWEST wish runs (not the 28 between), and not before the gap", reads.length === 2 && reads[1].tag === "30", reads.map((r) => r.tag));
    reads[1].answer(); await tick(10_000);
    check("L3 nothing more runs once the newest has been read", reads.length === 2, reads.map((r) => r.tag)); }

  { reset(); reads.length = 0; const paced = latestRead(250, () => t, later);
    paced("a", read("a", "1")); reads[0].answer(); await flush();
    await tick(100); paced("a", read("a", "2")); await flush();
    check("L4 an ask 100 ms after a read began waits for the 250 ms gap", reads.length === 1, reads.map((r) => r.tag));
    await tick(249); check("L4 …still waiting at 249 ms", reads.length === 1);
    await tick(250); check("L4 …and runs at 250 ms", reads.length === 2 && reads[1].tag === "2", reads.map((r) => r.tag)); }

  { reset(); reads.length = 0; const paced = latestRead(250, () => t, later);
    paced("a", read("a", "1")); paced("b", read("b", "1")); await flush();
    check("L5 different keys don't wait on each other", reads.length === 2 && reads.map((r) => r.key).join() === "a,b", reads.map((r) => r.key)); }

  { reset(); reads.length = 0; const paced = latestRead(250, () => t, later);
    paced("a", read("a", "1")); paced("a", read("a", "2")); await flush();
    reads[0].refuse(); await tick(250);
    check("L6 a refused read doesn't wedge the key: the waiting wish still runs", reads.length === 2 && reads[1].tag === "2", reads.map((r) => r.tag));
    let threw = 0; paced("c", () => { threw++; throw new Error("sync"); }); paced("c", read("c", "after")); await tick(1000);
    check("L6 …nor does a read that throws before it starts", threw === 1 && reads.at(-1)?.tag === "after", { threw, last: reads.at(-1)?.tag }); }

  { reset(); reads.length = 0; const paced = latestRead(250, () => t, later);
    paced("a", read("a", "slow")); await flush(); await tick(2000);
    paced("a", read("a", "2")); paced("a", read("a", "3")); await flush();
    check("L7 past the gap, a read still in flight still holds the key: nothing new starts", reads.length === 1, reads.map((r) => r.tag));
    reads[0].answer(); await tick(2001);
    check("L7 …and when it answers the newest runs at once (the gap has passed)", reads.length === 2 && reads[1].tag === "3", reads.map((r) => r.tag)); }

  { const b = backoff(2000, 30000); const w = [b.next(), b.next(), b.next(), b.next(), b.next(), b.next(), b.next()];
    check("B1 refusals back off: 2, 4, 8, 16 s, then held at 30 s", JSON.stringify(w) === "[2000,4000,8000,16000,30000,30000,30000]", w);
    b.reset(); check("B2 …and a success (or another thing) starts over at 2 s", b.next() === 2000); }
}

// ---- 4. One Clock (shared/play-clock.js pause/resume & speed-change continuity < 1e-6 s) ----
{
  const t0 = 1_700_000_000_000;
  let c = makeClock({ t0, offset: 1.25, playing: true, speed: 1 });
  const tPause = t0 + 3_456;
  const beforePause = playhead(c, tPause);
  c = pauseClock(c, tPause);
  const atPause = playhead(c, tPause);
  const laterWhilePaused = playhead(c, tPause + 60_000);
  const tResume = tPause + 60_000;
  c = resumeClock(c, tResume);
  const atResume = playhead(c, tResume);
  const afterResume = playhead(c, tResume + 2_500);
  const jumpPause = Math.abs(atPause - beforePause);
  const driftPaused = Math.abs(laterWhilePaused - atPause);
  const jumpResume = Math.abs(atResume - laterWhilePaused);
  const errAdvance = Math.abs(afterResume - (atResume + 2.5));
  check("OC1 One Clock pause/resume holds playhead frozen while paused and jumps < 1e-6 s at every transition",
    isClock(c) && jumpPause < 1e-6 && driftPaused < 1e-6 && jumpResume < 1e-6 && errAdvance < 1e-6,
    { jumpPause, driftPaused, jumpResume, errAdvance });
}
{
  const t0 = 1_700_000_100_000;
  let c = makeClock({ t0, offset: 0, playing: true, speed: 1 });
  let maxJump = 0;
  for (const [now, nextSpeed] of [[t0 + 2_000, 2.5], [t0 + 5_200, -0.5], [t0 + 9_000, 0], [t0 + 12_000, 1.75]] as [number, number][]) {
    const before = playhead(c, now);
    c = setClockSpeed(c, nextSpeed, now);
    const after = playhead(c, now);
    maxJump = Math.max(maxJump, Math.abs(after - before));
  }
  const tSeek = t0 + 15_000;
  c = seekClock(c, 42.0, tSeek);
  const atSeek = playhead(c, tSeek);
  const afterSeek = playhead(c, tSeek + 4_000);
  const seekErr = Math.abs(atSeek - 42.0) + Math.abs(afterSeek - 49.0);
  check("OC2 One Clock speed changes (1 -> 2.5 -> -0.5 -> 0 -> 1.75) and seek re-stamp { offset, t0 } with < 1e-6 s jump",
    maxJump < 1e-6 && seekErr < 1e-6,
    { maxJump, seekErr, atSeek, afterSeek });
}

done();
