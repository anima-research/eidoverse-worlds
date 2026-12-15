// gate: timeout=210
// The door's typing relay (mcpl/typing-relay.ts) on a short clock: signals at `start`, keeps on while the host re-says
// `start`, stops at `stop` or when the refresh is overdue (a lost `stop` can't leave the dots up), and only through the
// body the latest `start` named. The wire is typing-mcpl-test.ts. Waits: test/gate/wait.ts.

import { TypingRelay, TYPING_REASSERT_MS, TYPING_OVERDUE_MS } from "../../mcpl/typing-relay.ts";
import { StreamRelay, STREAM_CADENCE_MS, STREAM_OVERDUE_MS } from "../../mcpl/stream-relay.ts";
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

// ---- StreamRelay (#33: RFC-017 tools/input/* and dumb advisory channels/outgoing/* -> ephemeral caption presence) ----
{
  const mkBody = () => {
    const sent: { text: string; utt: number; state?: string }[] = [];
    return { sent, caption(text: string, utt: number, state?: string) { sent.push({ text, utt, state }); } };
  };

  // 1. RFC-017 tool streaming: first chunk immediate, stops typing, ignores non-say / wrong argument / dup index,
  //    coalesces bursts, `last: true` flushes immediately, and consumeToolCall returns exact paired utt
  let t = 1000, typingStopped = 0;
  const r = new StreamRelay(40, 200, 500, () => t);
  const b = mkBody();
  r.toolChunk({ toolCallId: "tc-wrong", name: "move", argument: "text", index: 0, delta: "ignored" }, b, () => typingStopped++);
  r.toolChunk({ toolCallId: "tc-wrong2", name: "say", argument: "to", index: 0, delta: "ignored" }, b, () => typingStopped++);
  r.toolChunk({ toolCallId: "tc-1", name: "say", argument: "text", index: 0, delta: "Hello" }, b, () => typingStopped++);
  const utt1 = b.sent[0]?.utt ?? 0;
  check("stream: RFC-017 first say/text chunk emits immediately with state streaming, stops typing, and ignores other tools/args",
    b.sent.length === 1 && b.sent[0]!.text === "Hello" && b.sent[0]!.state === "streaming" && utt1 >= 1_700_000_000_000 && typingStopped === 1,
    JSON.stringify({ sent: b.sent, typingStopped }));
  r.toolChunk({ toolCallId: "tc-1", name: "say", argument: "text", index: 0, delta: "DUP" }, b);
  r.toolChunk({ toolCallId: "tc-1", name: "say", argument: "text", index: 1, delta: " brave" }, b);
  check("stream: burst inside cadence coalesces instead of emitting per token", b.sent.length === 1, JSON.stringify(b.sent));
  r.toolChunk({ toolCallId: "tc-1", name: "say", argument: "text", index: 2, delta: " world!", last: true }, b);
  check("stream: last:true flushes final buffered argument text immediately",
    b.sent.length === 2 && b.sent[1]!.text === "Hello brave world!" && b.sent[1]!.utt === utt1,
    JSON.stringify(b.sent));
  const pairedUtt = r.consumeToolCall("tc-1");
  check("stream: consumeToolCall returns exact paired utt, clears stream without emitting aborted, and returns null for unknown ids",
    pairedUtt === utt1 && !r.active && b.sent.length === 2 && r.consumeToolCall("tc-unknown") === null,
    JSON.stringify({ pairedUtt, utt1, active: r.active, sent: b.sent }));

  // 2. RFC-017 tools/input/abort emits empty-text aborted seam with matching utt (never leaks buffered tail)
  const b2 = mkBody();
  r.toolChunk({ toolCallId: "tc-2", name: "say", argument: "text", index: 0, delta: "Wait, I—" }, b2);
  const utt2 = b2.sent[0]?.utt ?? 0;
  r.toolChunk({ toolCallId: "tc-2", name: "say", argument: "text", index: 1, delta: " UNSHOWN TAIL" }, b2);
  r.toolAbort({ toolCallId: "tc-2", name: "say" });
  check("stream: RFC-017 toolAbort emits empty-text aborted seam with matching utt",
    b2.sent.length === 2 && b2.sent[1]!.state === "aborted" && b2.sent[1]!.text === "" && b2.sent[1]!.utt === utt2 && utt2 > utt1 && !r.active,
    JSON.stringify(b2.sent));

  // 3. RFC-017 §3.4: overdue timeout aborts the bubble AND remembers toolCallId so a late tools/call still reconciles by utt ID
  const b3 = mkBody();
  r.toolChunk({ toolCallId: "tc-late", name: "say", argument: "text", index: 0, delta: "Slow finish" }, b3);
  const lateUtt = b3.sent[0]?.utt ?? 0;
  check("stream: overdue RFC-017 stream aborts itself with empty text",
    await came(() => b3.sent.length === 2, { ms: DEADLINE, step: 5 }) && b3.sent[1]!.state === "aborted" && b3.sent[1]!.text === "",
    JSON.stringify(b3.sent));
  const lateConsumed = r.consumeToolCall("tc-late");
  check("stream: late consumeToolCall after timeout still returns the timed-out utt once (RFC-017 §3.4)",
    lateConsumed === lateUtt && r.consumeToolCall("tc-late") === null,
    JSON.stringify({ lateConsumed, lateUtt }));

  // 4. Dumb & explicit channels/outgoing/* (zero text matching): complete([]) -> aborted, complete([text]) -> silent clear
  const b4 = mkBody();
  r.chunk({ inferenceId: "inf-a", index: 0, delta: "Advisory line" }, b4);
  const chanUtt = b4.sent[0]?.utt ?? 0;
  r.complete({ inferenceId: "inf-a", content: [{ type: "text", text: "Advisory line" }] });
  check("stream: channels/outgoing/complete with text clears silently (no false abort, no text matching)",
    b4.sent.length === 1 && !r.active, JSON.stringify({ sent: b4.sent, active: r.active }));
  const b5 = mkBody();
  r.chunk({ inferenceId: "inf-b", index: 0, delta: "Cut short—" }, b5);
  r.complete({ inferenceId: "inf-b", content: [] });
  check("stream: channels/outgoing/complete with empty content emits empty-text aborted seam",
    b5.sent.length === 2 && b5.sent[1]!.state === "aborted" && b5.sent[1]!.text === "" && b5.sent[1]!.utt > chanUtt && !r.active,
    JSON.stringify(b5.sent));

  // 5. Single stream per session + stopKind isolation + stop("abort")
  const bSup = mkBody();
  r.toolChunk({ toolCallId: "tc-old", name: "say", argument: "text", index: 0, delta: "Old turn" }, bSup);
  r.stopKind("chan", "abort"); // revoking channels.streaming must NOT abort an active RFC-017 tool stream
  check("stream: stopKind(chan) leaves active RFC-017 tool stream untouched", r.active && bSup.sent.length === 1, JSON.stringify(bSup.sent));
  r.toolChunk({ toolCallId: "tc-new", name: "say", argument: "text", index: 0, delta: "New turn" }, bSup);
  check("stream: new stream supersedes and aborts the prior open stream",
    bSup.sent.length === 3 && bSup.sent[1]!.state === "aborted" && bSup.sent[1]!.text === "" && bSup.sent[2]!.text === "New turn",
    JSON.stringify(bSup.sent));
  r.stop("abort");
  check("stream: stop(abort) emits empty-text aborted seam and clears active stream",
    bSup.sent.length === 4 && bSup.sent[3]!.state === "aborted" && bSup.sent[3]!.text === "" && !r.active,
    JSON.stringify({ sent: bSup.sent, active: r.active }));

  // Defaults stay well under server CAPTION_RATE (10/s) and client 18 s streaming bubble TTL
  check("stream: default cadence <= 10/s server rate and overdue < 18 s bubble window",
    STREAM_CADENCE_MS >= 100 && STREAM_OVERDUE_MS < 18000,
    JSON.stringify({ STREAM_CADENCE_MS, STREAM_OVERDUE_MS }));
}

S.done();
