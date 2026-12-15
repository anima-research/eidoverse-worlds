// gate: timeout=210
// The door's typing relay (mcpl/typing-relay.ts) on a short clock: signals at `start`, keeps on while the host re-says
// `start`, stops at `stop` or when the refresh is overdue (a lost `stop` can't leave the dots up), and only through the
// body the latest `start` named. The wire is typing-mcpl-test.ts. Waits: test/gate/wait.ts.

import { TypingRelay, TYPING_REASSERT_MS, TYPING_OVERDUE_MS } from "../../mcpl/typing-relay.ts";
import { StreamRelay, STREAM_CADENCE_MS, STREAM_OVERDUE_MS, STREAM_COMMIT_GRACE_MS } from "../../mcpl/stream-relay.ts";
import { suite } from "../gate/suite.ts";
import { came, pause } from "../gate/wait.ts";
import { withFakeClock } from "../harness/fake-clock.ts";

const S = suite("typing-relay");
const check = (name: string, ok: unknown, extra?: unknown) => S.check(name, ok, extra);

const REASSERT = 40, OVERDUE = 200, DEADLINE = 2000;
const body = () => { const b = { signals: 0, typing() { b.signals++; } }; return b; };
const relay = () => new TypingRelay(REASSERT, OVERDUE);

// defaults sit between the two clocks around the relay: the client draws dots 4 s after a signal; agent-framework re-starts every 7 s
check("the default re-assert is under the client's 4 s window", TYPING_REASSERT_MS < 4000, `${TYPING_REASSERT_MS}`);
check("the default overdue window is over the host's 7 s refresh", TYPING_OVERDUE_MS > 7000, `${TYPING_OVERDUE_MS}`);
check("and leaves a re-assert's worth of margin over it", TYPING_OVERDUE_MS - 7000 >= TYPING_REASSERT_MS, `${TYPING_OVERDUE_MS}`);

{
  const r = relay(), b = body();
  r.start(b);
  check("start signals at once", b.signals === 1, `signals=${b.signals}`);
  check("it keeps signalling while the host's start is fresh", await came(() => b.signals >= 3, { ms: DEADLINE, step: 5 }), `signals=${b.signals}`);
  r.stop();
  const atStop = b.signals;
  await pause("no signal may come for three re-asserts after stop", REASSERT * 3);
  check("stop ends the signals", b.signals === atStop && !r.active, `signals ${atStop} -> ${b.signals}`);
}

{
  const r = relay(), b = body();
  const t0 = performance.now();
  r.start(b);
  check("with no refresh, it stops by itself once the refresh is overdue", await came(() => !r.active, { ms: DEADLINE, step: 5 }));
  const took = performance.now() - t0;
  check("no sooner than the overdue window", took >= OVERDUE, `stopped after ${took.toFixed(0)} ms`);
  // the stop comes at the first re-assert past the window (a loaded machine only lowers the count)
  check("at the first re-assert past the window", b.signals <= OVERDUE / REASSERT + 1, `signals=${b.signals}`);
  const after = b.signals;
  await pause("no signal may come for three re-asserts after the overdue stop", REASSERT * 3);
  check("and signals no more", b.signals === after, `signals ${after} -> ${b.signals}`);
}

{
  // the default clock is monotonic: a wall clock stepped back an hour must not hold off the overdue stop
  const r = new TypingRelay(REASSERT, OVERDUE), b = body();
  try {
    r.start(b);
    await withFakeClock({ date: (wall) => wall() - 3_600_000 }, async () => {
      check("a wall clock stepped back doesn't hold off the overdue stop", await came(() => !r.active, { ms: DEADLINE, step: 5 }));
    });
  } finally {
    r.stop();
  }
}

{
  // a refreshing host keeps the relay up through a window ten refresh intervals wide: only a missed refresh can end it.
  // The relay's clock is the host's: each step moves it one refresh on, waits for the relay's own timer to run, refreshes
  const WIDE = 1000, REFRESH = 100;
  let t = 0, timers = 0;
  const realSetInterval = globalThis.setInterval;
  globalThis.setInterval = ((...a: Parameters<typeof setInterval>) => { timers++; return realSetInterval(...a); }) as typeof setInterval;
  const r = new TypingRelay(REASSERT, WIDE, () => t), b = body();
  let lapsed = false, ran = true, steps = 0;
  try {
    r.start(b);
    for (; t < WIDE * 1.5; steps++) {
      t += REFRESH;
      const before = b.signals;
      if (!(ran = await came(() => b.signals > before || !r.active, { ms: DEADLINE, step: 5 }))) break;
      if (!r.active) lapsed = true;
      r.start(b);
    }
  } finally {
    globalThis.setInterval = realSetInterval;
  }
  check("a host that keeps refreshing keeps it up past the overdue window, without a lapse", ran && !lapsed && steps === 15, ran ? `lapsed ${lapsed} after ${steps} refreshes` : `the relay's timer didn't run after refresh ${steps + 1}`);
  check("a start while it runs adds no second timer", timers === 1, `timers=${timers}`);
  r.stop();
}

{
  // a start for another body (the session travelled) moves the signals there: the old body gets no more
  const r = relay(), a = body(), b = body();
  r.start(a);
  r.start(b);
  const aAt = a.signals;
  check("after a start for a new body, the signals go to it", await came(() => b.signals >= 3, { ms: DEADLINE, step: 5 }), `new body signals=${b.signals}`);
  check("and the old body gets none", a.signals === aAt, `old body ${aAt} -> ${a.signals}`);
  r.stop();
}

{
  // WorldAgent.typing's one-a-second throttle is monotonic too: with the wall clock stepped back, it still signals after the second
  const { WorldAgent } = await import("../../mcpl/agent.ts");
  const ag = new WorldAgent({ name: "throttle-test", world: "nowhere", url: "ws://127.0.0.1:1/ws" });
  let sent = 0;
  ag.joined = true;
  ag.ws = { readyState: 1, send() { sent++; } } as unknown as WebSocket;
  ag.typing();
  await withFakeClock({ date: (wall) => wall() - 3_600_000 }, async () => {
    ag.typing();
    check("the body sends at most one typing signal a second", sent === 1, `sent=${sent}`);
    await pause("past the body's one-a-second throttle", 1100);
    ag.typing();
    check("a wall clock stepped back doesn't hold the body's next signal", sent === 2, `sent=${sent}`);
  });
}

// ---- StreamRelay (#33: MCPL §14.3 channels/outgoing/chunk & complete -> ephemeral caption presence) ----
{
  const mkBody = () => {
    const sent: { text: string; utt: number; state?: string }[] = [];
    return { sent, caption(text: string, utt: number, state?: string) { sent.push({ text, utt, state }); } };
  };

  // 1. Pre-publish stream: first chunk immediate, stops typing, bursts coalesce at cadence, dedups index, notePublished + complete closes cleanly
  let t = 1000, typingStopped = 0;
  const r = new StreamRelay(40, 200, 60, 500, () => t);
  const b = mkBody();
  r.chunk({ inferenceId: "inf-a", index: 0, delta: "Hello" }, b, () => typingStopped++);
  const utt1 = b.sent[0]?.utt ?? 0;
  check("stream: first chunk emits immediately with state streaming and stops typing",
    b.sent.length === 1 && b.sent[0]!.text === "Hello" && b.sent[0]!.state === "streaming" && utt1 >= 1_700_000_000_000 && typingStopped === 1,
    JSON.stringify({ sent: b.sent, typingStopped }));
  // duplicate/out-of-order index ignored; burst inside cadence coalesces into one flush
  r.chunk({ inferenceId: "inf-a", index: 0, delta: "DUP" }, b);
  r.chunk({ inferenceId: "inf-a", index: 1, delta: " brave" }, b);
  r.chunk({ inferenceId: "inf-a", index: 2, delta: " world!" }, b);
  check("stream: burst inside cadence coalesces instead of emitting per token", b.sent.length === 1, JSON.stringify(b.sent));
  t += 50;
  check("stream: coalesced burst flushes accumulated text once",
    await came(() => b.sent.length === 2, { ms: DEADLINE, step: 5 }) && b.sent[1]!.text === "Hello brave world!" && b.sent[1]!.utt === utt1,
    JSON.stringify(b.sent));
  // canonical durable publish hands off cleanly; complete emits no cancelled seam
  r.notePublished("Hello brave world!");
  r.noteSayResult(true);
  r.complete({ inferenceId: "inf-a", content: [{ type: "text", text: "Hello brave world!" }] });
  check("stream: publish + complete closes cleanly without cancelled seam",
    b.sent.length === 2 && !r.active, JSON.stringify({ sent: b.sent, active: r.active }));

  // 2. Barge-in / cancellation: empty complete emits one empty-text cancelled seam (never leaks text to latecomers)
  const b2 = mkBody();
  r.chunk({ inferenceId: "inf-b", index: 0, delta: "Wait, I—" }, b2);
  const utt2 = b2.sent[0]?.utt ?? 0;
  r.chunk({ inferenceId: "inf-b", index: 1, delta: " UNSHOWN TAIL" }, b2); // still buffered in cadence
  r.complete({ inferenceId: "inf-b", content: [] });
  check("stream: barge-in (empty complete) emits empty-text cancelled seam with matching utt",
    b2.sent.length === 2 && b2.sent[1]!.state === "cancelled" && b2.sent[1]!.text === "" && b2.sent[1]!.utt === utt2 && utt2 > utt1 && !r.active,
    JSON.stringify(b2.sent));

  // 3. Complete-before-publish grace: non-empty complete waits commitGraceMs; publish inside grace suppresses cancel, absent publish cancels
  const b3 = mkBody();
  r.chunk({ inferenceId: "inf-c", index: 0, delta: "Almost done" }, b3);
  r.complete({ inferenceId: "inf-c", content: [{ type: "text", text: "Almost done" }] });
  check("stream: non-empty complete waits commitGraceMs before cancelling", b3.sent.length === 1, JSON.stringify(b3.sent));
  r.notePublished("Almost done");
  r.noteSayResult(true);
  await pause("past commitGraceMs after publish", 90);
  check("stream: paired publish inside grace suppresses cancel", b3.sent.length === 1 && !r.active, JSON.stringify(b3.sent));

  const b4 = mkBody();
  r.chunk({ inferenceId: "inf-d", index: 0, delta: "Orphaned stream" }, b4);
  r.complete({ inferenceId: "inf-d", content: [{ type: "text", text: "Orphaned stream" }] });
  check("stream: non-empty complete with NO publish cancels with empty text after commitGraceMs",
    await came(() => b4.sent.length === 2, { ms: DEADLINE, step: 5 }) && b4.sent[1]!.state === "cancelled" && b4.sent[1]!.text === "",
    JSON.stringify(b4.sent));

  // 4. Post-publish voice stream (agent-framework Pattern C): normalized bubble-length match covers > SPEECH_MAX (4000) publishes
  //    and whitespace differences, while a brand-new live turn merely starting with a short prefix still streams normally!
  const b5 = mkBody();
  const longText = ("Long published paragraph   with   spaces. ").repeat(120); // > 4800 chars (> SPEECH_MAX 4000)
  r.notePublished(longText.slice(0, 4000));
  r.chunk({ inferenceId: "inf-e", index: 0, delta: longText }, b5);
  r.complete({ inferenceId: "inf-e", content: [{ type: "text", text: longText }] });
  check("stream: post-publish stream > SPEECH_MAX with whitespace/cut diffs neither re-streams nor false-cancels",
    b5.sent.length === 0 && !r.active, JSON.stringify({ sent: b5.sent, active: r.active }));
  const b5b = mkBody();
  r.chunk({ inferenceId: "inf-e2", index: 0, delta: "Long" }, b5b);
  check("stream: new live turn starting with short prefix of earlier say still streams normally",
    b5b.sent.length === 1 && b5b.sent[0]!.text === "Long" && b5b.sent[0]!.state === "streaming",
    JSON.stringify(b5b.sent));
  r.notePublished("Long live reply!");
  r.noteSayResult(true);
  r.complete({ inferenceId: "inf-e2", content: [{ type: "text", text: "Long live reply!" }] });

  // 5. Refused durable say surfaces a cancel seam paired by utt (stale utt cannot cancel a newer stream)
  const bRef = mkBody();
  r.chunk({ inferenceId: "inf-ref", index: 0, delta: "Blocked line" }, bRef);
  const refUtt = r.notePublished("Blocked line");
  r.noteSayResult(false, (refUtt ?? 0) - 1); // stale utt ignored
  check("stream: stale utt say refusal does not cancel current stream", bRef.sent.length === 1, JSON.stringify(bRef.sent));
  r.noteSayResult(false, refUtt);
  r.complete({ inferenceId: "inf-ref", content: [{ type: "text", text: "Blocked line" }] });
  check("stream: authority-refused durable say emits empty-text cancel seam for matching utt",
    bRef.sent.length === 2 && bRef.sent[1]!.state === "cancelled" && bRef.sent[1]!.text === "" && bRef.sent[1]!.utt === refUtt && !r.active,
    JSON.stringify(bRef.sent));

  // 6. Single stream per session: a new inferenceId supersedes and cancels the previous un-published stream
  const bSup = mkBody();
  r.chunk({ inferenceId: "inf-old", index: 0, delta: "Old turn" }, bSup);
  r.chunk({ inferenceId: "inf-new", index: 0, delta: "New turn" }, bSup);
  check("stream: new inferenceId supersedes and cancels the prior un-published stream",
    bSup.sent.length === 3 && bSup.sent[1]!.state === "cancelled" && bSup.sent[1]!.text === "" && bSup.sent[2]!.text === "New turn",
    JSON.stringify(bSup.sent));
  r.stop("silent");

  // 7. Overdue silence watchdog and stop("cancel") both emit empty-text cancelled seam cleanly
  const b6 = mkBody();
  r.chunk({ inferenceId: "inf-f", index: 0, delta: "Dropped mid-turn" }, b6);
  check("stream: overdue stream closes itself as empty-text cancelled",
    await came(() => b6.sent.length === 2, { ms: DEADLINE, step: 5 }) && b6.sent[1]!.state === "cancelled" && b6.sent[1]!.text === "",
    JSON.stringify(b6.sent));

  const b7 = mkBody();
  r.chunk({ inferenceId: "inf-g", index: 0, delta: "Host disconnected" }, b7);
  r.stop("cancel");
  check("stream: stop(cancel) emits empty-text cancelled seam and clears active stream",
    b7.sent.length === 2 && b7.sent[1]!.state === "cancelled" && b7.sent[1]!.text === "" && !r.active,
    JSON.stringify({ sent: b7.sent, active: r.active }));

  // Defaults stay well under server CAPTION_RATE (10/s) and client 18 s streaming bubble TTL
  check("stream: default cadence <= 10/s server rate and overdue < 18 s bubble window",
    STREAM_CADENCE_MS >= 100 && STREAM_OVERDUE_MS < 18000 && STREAM_COMMIT_GRACE_MS > 0,
    JSON.stringify({ STREAM_CADENCE_MS, STREAM_OVERDUE_MS, STREAM_COMMIT_GRACE_MS }));
}

S.done();
