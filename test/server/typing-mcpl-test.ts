// The MCPL typing bridge, integrated: the host's typing signal (channels/typing) must surface as an in-world typing
// signal, kept up while the host says the agent's turn runs and let go at `stop`. Own world + MCPL servers on
// kernel-picked ports, a raw MCP websocket host, and a raw world-WS watcher reading `{type:"typing", id:<agent>}`.
// The relay's own clock (re-assert, overdue, a lost stop) is typing-relay-test's, on a short clock; this file is the
// wire: the door, the body and the world, with the rows only a live session shows (a say ends the dots, an unknown op,
// another channel, a refresh through a long walk, a disconnect mid-walk). Waits: test/gate/wait.ts.

import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createTestWorlds, saysIn, startServer, startMcpl, kernelPort } from "../harness/harness.ts";
import { helloOf } from "../../shared/protocol/hello.js";
import { until, came, pause } from "../gate/wait.ts";
import { suite } from "../gate/suite.ts";
import { TYPING_OVERDUE_MS, TYPING_REASSERT_MS } from "../../mcpl/typing-relay.ts";
import { TOOLS } from "../../mcpl/tools.ts";
import { LIMITS } from "../../server/limits.ts";
import { WorldAgent } from "../../mcpl/agent.ts";

const worldsDir = mkdtempSync(join(tmpdir(), "eido-typing-"));
createTestWorlds(worldsDir, ["commons"]);   // joining never founds a world
// 🔴 the token registry REJECTS any key in the tracked example ("dev-token" among them): a scratch registry with a
// test-only token is the fixture
const tokensPath = join(worldsDir, "tokens.json");
await Bun.write(tokensPath, JSON.stringify({
  "typing-test-token": { id: "claude", name: "Claude", world: "commons" },
  "flood-test-token": { id: "flooder", name: "Flooder", world: "commons" },
  "second-agent-token": { id: "otherbot", name: "OtherBot", world: "commons" },
  "quiet-agent-token": { id: "quietbot", name: "QuietBot", world: "commons", talkAt: false },
}));
// a "no dots" row: a whole re-assert period, and a second more, with no signal IS the test (the relay re-asserts every
// TYPING_REASSERT_MS, so a relay left running shows at least once in it)
const QUIET_MS = TYPING_REASSERT_MS + 1000;
const quiet = (why: string, grace = 0) => pause(`no typing signal for a whole re-assert period ${why} is the test`, QUIET_MS + grace);
const S = suite("typing-mcpl");
const check = (name: string, ok: boolean, extra = "") => S.check(name, ok, extra);

let startedWorld: Awaited<ReturnType<typeof startServer>> | null = null;
let startedDoor: Awaited<ReturnType<typeof startMcpl>> | null = null;

// ended from outside (SIGTERM, a timeout), the finally below never runs: end both children here too (the gate kills the
// process group; a run by hand had left them on their ports)
for (const sig of ["SIGINT", "SIGTERM"] as const) process.on(sig, () => { startedWorld?.proc.kill(); startedDoor?.proc.kill(); process.exit(1); });

try {
  startedWorld = await startServer({
    ...process.env, WORLDS_DIR: worldsDir, SKIP_OPT_SWEEP: "1", AGENT_TOKENS_PATH: tokensPath,
  }, worldsDir, { from: 9400, ms: 20_000, tag: "world" });
  if (startedWorld.dead) throw new Error(`world server failed to start (exit ${startedWorld.proc.exitCode}); logs at ${startedWorld.logPath}`);
  const WPORT = startedWorld.port;
  const MEDIA_PORT = kernelPort();
  startedDoor = await startMcpl({
    ...process.env, WORLD_URL: `ws://127.0.0.1:${WPORT}/ws`,
    MCPL_TOKENS: tokensPath, MCPL_STATE: tokensPath + ".state.json",
    EIDO_MEDIA_PORT: String(MEDIA_PORT),
  }, worldsDir, { from: WPORT + 10, ms: 20_000, tag: "door" });
  if (startedDoor.dead) throw new Error(`MCPL door failed to start (exit ${startedDoor.proc.exitCode}); logs at ${startedDoor.logPath}`);
  const MPORT = startedDoor.port;

  // a raw world-WS watcher, present in the world, listening for typing relays
  const seen: any[] = [], all: any[] = [];   // all: never cleared, so the stream's names (sent once per actor) stay read
  const frames: number[] = [];   // when each of the agent's typing frames was read, never cleared
  const watcher = new WebSocket(`ws://127.0.0.1:${WPORT}/ws`);
  await new Promise<void>((res, rej) => {
    const t = setTimeout(() => rej(new Error("watcher join timeout")), 6000);
    watcher.onmessage = (ev) => { const m = JSON.parse(String(ev.data)); seen.push(m); all.push(m);
      if (m.type === "typing" && m.id === "claude") frames.push(performance.now());
      if (m.type === "snapshot") { clearTimeout(t); res(); } };
    watcher.onopen = () => watcher.send(JSON.stringify({ type: "join", hello: helloOf(), world: "commons", id: "watcher", avatar: "a.vrm", replica: true }));
  });

  // a raw MCP host connecting to the MCPL door as the "claude" agent
  const host = new WebSocket(`ws://127.0.0.1:${MPORT}/?token=typing-test-token`);
  // each response the door sends, by request id, plus incoming channel deliveries and server->host methods
  const responses = new Map<number, any>(), answeredAt = new Map<number, number>();
  const incoming: any[] = [];
  const hostMethods: string[] = [];
  let doorRegistered = false, initDone = false;
  const rpc = (obj: any) => host.send(JSON.stringify(obj));
  await new Promise<void>((res, rej) => {
    const t = setTimeout(() => rej(new Error("mcpl init timeout")), 6000);
    host.onopen = () => rpc({ jsonrpc: "2.0", id: 1, method: "initialize",
      params: { protocolVersion: "2024-11-05", capabilities: { experimental: { mcpl: {} } }, clientInfo: { name: "test", version: "0" } } });
    host.onmessage = (ev) => {
      const m = JSON.parse(String(ev.data));
      if (typeof m.method === "string") hostMethods.push(m.method);
      if (m.method === "channels/register") {
        doorRegistered = true;
        if (m.id !== undefined) rpc({ jsonrpc: "2.0", id: m.id, result: {} });
      }
      if (m.method === "channels/incoming" && Array.isArray(m.params?.messages)) {
        incoming.push(...m.params.messages);
        if (m.id !== undefined) rpc({ jsonrpc: "2.0", id: m.id, result: {} });
      }
      if (m.id !== undefined && ("result" in m || "error" in m)) {
        responses.set(m.id, m); answeredAt.set(m.id, performance.now());
        if (!initDone && m.id === 1) { initDone = true; rpc({ jsonrpc: "2.0", method: "notifications/initialized" }); clearTimeout(t); res(); }
      }
    };
  });

  // the agent's body joins the world: wait until BOTH the watcher sees it arrive AND the MCPL door has registered its
  // channel (which runs only after onWorldAttached sets this.attached = true — waiting on watcher's arrive alone raced
  // slow Windows runs where arrive landed before claude's snapshot attached the door, dropping the first channels/typing)
  await until("the agent's body arrives and the door registers its channel",
    () => doorRegistered && seen.some((m) => m.type === "arrive" && m.id === "claude"), { ms: 15000 });

  const typingSeen = () => seen.filter((m) => m.type === "typing" && m.id === "claude").length;
  // chat is the log stream's say entries (opaque actors, named by the stream: harness.ts saysIn)
  const saidSeen = (text: string) => saysIn(all).some((x) => x.actor === "claude" && x.text === text);
  const typingFor = (channelId: string, op?: "start" | "stop") =>
    rpc({ jsonrpc: "2.0", method: "channels/typing", params: { channelId, ...(op ? { op } : {}) } });
  let nextId = 100;
  const sayInWorld = (text: string) => rpc({ jsonrpc: "2.0", id: nextId++, method: "channels/publish",
    params: { channelId: "world:commons", content: [{ type: "text", text }] } });
  // a say clears that throttle and ends the dots, and it is a marker: the door takes a host's messages in order and the
  // body's socket keeps them in order, so a typing frame raised by anything the host sent before a say reaches the
  // watcher ahead of that say
  let marksSaid = 0;
  const sayAt = (text: string, from: number) => all.findIndex((m, k) => k >= from && m.type === "log" && (m.entries ?? []).some((e: any) => e?.kind === "say" && e.body?.text === text));
  const mark = async () => {
    const text = `typing-test mark ${++marksSaid}`, from = all.length;
    sayInWorld(text);
    await until(`the say "${text}" reaches the world`, () => sayAt(text, from) >= 0, { ms: 5000 });
    return sayAt(text, from);
  };
  const framesIn = (from: number, to: number) => all.slice(from, to).filter((m) => m.type === "typing" && m.id === "claude").length;
  let clockSeq = 1;
  // Wait for a watcher pose to land on the server before cross-socket says/captions (clock replies in strict TCP order after pose)
  const syncWatcherPose = async (p: [number, number, number]) => {
    const t0 = clockSeq++, from = all.length;
    watcher.send(JSON.stringify({ type: "pose", pose: { p, yaw: 0 } }));
    watcher.send(JSON.stringify({ type: "clock", t0 }));
    await until(`watcher pose ${JSON.stringify(p)} processed`, () => all.slice(from).some((m) => m.type === "clock" && m.t0 === t0), { ms: 3000 });
  };
  // the body sends at most one typing signal a second, and a say clears that throttle: before a row that expects a
  // start to raise the dots at once, say a mark (it also ends any dots still up)
  const throttleClear = () => mark();
  // after a no-dots check, the host's start must raise them: the door handles notifications in order, so the one before
  // was taken and ignored, not lost
  const control = async (what: string) => {
    seen.length = 0;
    typingFor("world:commons", "start");
    check(`…and a start for this world then raises the dots (${what})`, await came(() => typingSeen() >= 1, { ms: 3000 }));
    typingFor("world:commons", "stop");
  };

  // the host says the agent's turn has begun for this world
  typingFor("world:commons", "start");
  check("the host's typing start surfaces as an in-world typing signal", await came(() => typingSeen() >= 1, { ms: 3000 }),
    `saw types: ${[...new Set(seen.map((m) => m.type))].join(",")}`);

  // the world's dots last 4 s and the host repeats start only every 7 s: the door keeps them up itself, about every 2.5 s
  seen.length = 0;
  check("the dots are kept up between the host's starts", await came(() => typingSeen() >= 2, { ms: 6500 }),
    `typing signals: ${typingSeen()}`);

  // the agent speaks: its bubble ends the dots, and the relay stays quiet until the host's next start. Count from once
  // the say reached the world, plus a moment for a signal in flight
  // the say is its own fence: a frame the relay raised before it reaches the watcher ahead of it
  const before = all.length;
  sayInWorld("hello from the typing test");
  check("the say reaches the world", await came(() => saidSeen("hello from the typing test"), { ms: 5000 }));
  const saidAt = sayAt("hello from the typing test", before);
  await quiet("after the say");
  check("speaking ends the dots: no typing signal follows the say", saidAt >= 0 && framesIn(saidAt, all.length) === 0, `typing signals after the say: ${framesIn(saidAt, all.length)}`);
  await control("after a say");

  // the same for a say sent as a raw world verb, the other route to speech
  const beforeRaw = await mark();
  typingFor("world:commons", "start");
  rpc({ jsonrpc: "2.0", id: nextId++, method: "tools/call",
    params: { name: "act", arguments: { verb: "say", args: { text: "a raw say from the typing test" } } } });   // (the general request tool; there is no raw world_verb)
  check("the raw say reaches the world", await came(() => saidSeen("a raw say from the typing test"), { ms: 5000 }));
  const rawAt = sayAt("a raw say from the typing test", beforeRaw);
  check("a start's frame goes out at once: the dots are up again ahead of a raw say sent right behind the start", framesIn(beforeRaw, rawAt) >= 1,
    `typing signals between the start and the raw say: ${framesIn(beforeRaw, rawAt)}`);
  await quiet("after the raw say");
  check("a say sent as a raw world verb ends the dots too", rawAt >= 0 && framesIn(rawAt, all.length) === 0, `typing signals after the raw say: ${framesIn(rawAt, all.length)}`);
  await control("after a raw say");

  // stop: no signal after it (a tick already in flight lands within the first second)
  await throttleClear();
  seen.length = 0;
  typingFor("world:commons", "start");
  check("the dots are up before the stop", await came(() => typingSeen() >= 1, { ms: 3000 }));
  // a tick already in flight when the stop lands is read within its first second: count from then
  const stopAt = performance.now();
  typingFor("world:commons", "stop");
  await quiet("from a second after the stop", 1000);
  const afterStop = frames.filter((t) => t > stopAt + 1000).length;
  check("after stop, no typing signal follows", afterStop === 0, `typing signals after stop: ${afterStop}`);

  // a start with no op is a start
  await throttleClear();
  seen.length = 0;
  typingFor("world:commons");
  check("a typing signal with no op starts the dots", await came(() => typingSeen() >= 1, { ms: 3000 }));
  typingFor("world:commons", "stop");

  // an op other than start or stop is ignored, not taken as a start
  let from = await mark();
  rpc({ jsonrpc: "2.0", method: "channels/typing", params: { channelId: "world:commons", op: "end" } });
  let to = await mark();
  check("a typing signal with an unknown op raises no dots", framesIn(from, to) === 0, `typing signals before the next say: ${framesIn(from, to)}`);
  await control("after an unknown op");

  // typing for a DIFFERENT channel must not light up this world
  from = await mark();
  typingFor("dm:someone", "start");
  to = await mark();
  check("typing for another channel does not type in this world", framesIn(from, to) === 0, `typing signals before the next say: ${framesIn(from, to)}`);
  typingFor("dm:someone", "stop");
  await control("after another channel's start");

  // the generation stream draws no dots: a host may hold it back until it publishes, and dots would mean "published"
  from = await mark();
  rpc({ jsonrpc: "2.0", method: "channels/outgoing/chunk",
    params: { inferenceId: "inf1", conversationId: "c1", channelId: "world:commons", index: 0, delta: "Hel" } });
  to = await mark();
  check("a chunk of the generation stream does not type in this world", framesIn(from, to) === 0, `typing signals before the next say: ${framesIn(from, to)}`);
  rpc({ jsonrpc: "2.0", method: "channels/outgoing/complete",
    params: { inferenceId: "inf1", conversationId: "c1", channelId: "world:commons", content: [] } });
  await control("after a chunk");

  // ---- #33: ephemeral speech streaming (MCPL RFC-017 tools/input/* -> server caption -> client bubble) ----
  {
    const listener = new WorldAgent({ name: "plain-agent", world: "commons", url: `ws://127.0.0.1:${WPORT}/ws`, token: "" });
    await listener.connect();
    const inboxStart = listener.inbox.length;

    // 0. Static RFC-017 advertisement check on `say` tool: _meta["mcpl/streamInput"] === "text" and `text` listed LAST
    const sayTool = TOOLS.find((t: any) => t.name === "say") as any;
    const propKeys = Object.keys(sayTool?.inputSchema?.properties ?? {});
    check("#33 RFC-017: say advertises _meta['mcpl/streamInput']='text' with text listed last in schema",
      sayTool?._meta?.["mcpl/streamInput"] === "text" && propKeys[propKeys.length - 1] === "text",
      JSON.stringify({ meta: sayTool?._meta, propKeys }));

    // 1. RFC-017 end-to-end two-say turn (zero `utt` in the durable log):
    //    stream A (last:true) + stream B (last:true) before either tools/call -> both durable says land with NO `utt`,
    //    ordinary WorldAgent inbox sees only the committed say, and post-call ghost drops.
    const capStart = all.length;
    rpc({ jsonrpc: "2.0", method: "tools/input/chunk",
      params: { toolCallId: "tc-live-1", name: "say", argument: "text", index: 0, delta: "Good ", arguments: {} } });
    const firstCap = await until("watcher gets first RFC-017 streaming caption", () =>
      all.slice(capStart).find((m) => m.type === "caption" && m.id === "claude" && m.state === "streaming" && m.text === "Good "), { ms: 3000 });
    rpc({ jsonrpc: "2.0", method: "tools/input/chunk",
      params: { toolCallId: "tc-live-1", name: "say", argument: "text", index: 1, delta: "morning!", last: true } });
    const secondCap = await until("watcher gets final RFC-017 streaming caption flushed on last:true", () =>
      all.slice(capStart).find((m) => m.type === "caption" && m.id === "claude" && m.state === "streaming" && m.text === "Good morning!"), { ms: 3000 });
    rpc({ jsonrpc: "2.0", method: "tools/input/chunk",
      params: { toolCallId: "tc-live-2", name: "say", argument: "text", index: 0, delta: "Lovely day.", last: true } });
    const turn2Cap = await until("watcher gets second say stream in same turn", () =>
      all.slice(capStart).find((m) => m.type === "caption" && m.id === "claude" && m.state === "streaming" && m.text === "Lovely day."), { ms: 3000 });
    const sayFrom = all.length;
    const callId1 = nextId++, callId2 = nextId++;
    rpc({ jsonrpc: "2.0", id: callId1, method: "tools/call",
      params: { name: "say", arguments: { text: "Good morning!" }, _meta: { "mcpl/toolCallId": "tc-live-1" } } });
    rpc({ jsonrpc: "2.0", id: callId2, method: "tools/call",
      params: { name: "say", arguments: { text: "Lovely day." }, _meta: { "mcpl/toolCallId": "tc-live-2" } } });
    const callRes1 = await until("paired say #1 tools/call answers", () => responses.get(callId1), { ms: 5000 });
    const callRes2 = await until("paired say #2 tools/call answers", () => responses.get(callId2), { ms: 5000 });
    await until("durable Good morning! lands", () => sayAt("Good morning!", sayFrom) >= 0, { ms: 5000 });
    await until("durable Lovely day. lands", () => sayAt("Lovely day.", sayFrom) >= 0, { ms: 5000 });
    const postCommitFrom = all.length;
    rpc({ jsonrpc: "2.0", method: "tools/input/chunk",
      params: { toolCallId: "tc-live-1", name: "say", argument: "text", index: 2, delta: "GHOST AFTER CALL" } });
    await pause("confirm no false abort and no post-call ghost caption", 150);
    const liveSays1 = saysIn(all).filter((s) => s.actor === "claude" && /Good/.test(s.text));
    const liveSays2 = saysIn(all).filter((s) => s.actor === "claude" && s.text === "Lovely day.");
    const gotFinalInbox = await until("ordinary WorldAgent receives final durable say", () =>
      listener.inbox.slice(inboxStart).some((m) => /Good morning!/.test(m.text)), { ms: 4000 });
    const partialInbox = listener.inbox.slice(inboxStart).some((m) => /Good /.test(m.text) && !/Good morning!/.test(m.text));
    const falseAbort = all.slice(capStart).some((m) => m.type === "caption" && m.id === "claude" && m.state === "aborted" && (m.utt === firstCap?.utt || m.utt === turn2Cap?.utt));
    const ghostCap = all.slice(postCommitFrom).some((m) => m.type === "caption" && m.id === "claude" && /GHOST/.test(String(m.text ?? "")));
    check("#33 RFC-017 two-say turn: durable says carry no utt, inbox gets committed say only, and post-call ghost drops",
      !callRes1?.result?.isError && !callRes2?.result?.isError && firstCap?.utt === 1 && secondCap?.utt === 1 && turn2Cap?.utt === 2
        && liveSays1.length === 1 && liveSays1[0]!.text === "Good morning!" && liveSays1[0]!.body?.utt === undefined
        && liveSays2.length === 1 && liveSays2[0]!.body?.utt === undefined
        && gotFinalInbox && !partialInbox && !falseAbort && !ghostCap,
      JSON.stringify({ utt1: firstCap?.utt, utt2: turn2Cap?.utt, liveSays1, liveSays2, gotFinalInbox, partialInbox, falseAbort, ghostCap }));

    // 3. RFC-017 tools/input/abort: emits one empty-text aborted seam with matching utt and writes zero durable say
    const abortFrom = all.length;
    rpc({ jsonrpc: "2.0", method: "tools/input/chunk",
      params: { toolCallId: "tc-abort-1", name: "say", argument: "text", index: 0, delta: "Wait, hold on—", arguments: {} } });
    const abortStart = await until("watcher sees streaming caption before tool abort", () =>
      all.slice(abortFrom).find((m) => m.type === "caption" && m.id === "claude" && m.state === "streaming" && m.text === "Wait, hold on—"), { ms: 3000 });
    rpc({ jsonrpc: "2.0", method: "tools/input/abort",
      params: { toolCallId: "tc-abort-1", name: "say" } });
    const abortEnd = await until("watcher sees aborted seam immediately from tools/input/abort", () =>
      all.slice(abortFrom).find((m) => m.type === "caption" && m.id === "claude" && m.state === "aborted" && m.utt === abortStart?.utt), { ms: 600 });
    await pause("confirm tool abort wrote no durable say", 120);
    const abortLogged = saysIn(all).some((s) => /Wait, hold on/.test(s.text));
    check("#33 RFC-017 tools/input/abort emits empty-text aborted seam with matching utt and zero durable say",
      !!abortStart && !!abortEnd && abortEnd.text === "" && !abortLogged,
      JSON.stringify({ start: abortStart, end: abortEnd, abortLogged }));

    // 3b. RFC-017 refused tools/call (e.g. empty text) emits empty-text aborted seam immediately (< 600 ms, before 1200 ms idle timer)
    const refFrom = all.length;
    rpc({ jsonrpc: "2.0", method: "tools/input/chunk",
      params: { toolCallId: "tc-ref-1", name: "say", argument: "text", index: 0, delta: "Refused line", arguments: {} } });
    const refStart = await until("watcher sees streaming caption before refused call", () =>
      all.slice(refFrom).find((m) => m.type === "caption" && m.id === "claude" && m.state === "streaming" && m.text === "Refused line"), { ms: 3000 });
    const refId = nextId++;
    rpc({ jsonrpc: "2.0", id: refId, method: "tools/call",
      params: { name: "say", arguments: { text: "" }, _meta: { "mcpl/toolCallId": "tc-ref-1" } } });
    const refRes = await until("refused say call answers", () => responses.get(refId), { ms: 3000 });
    const refEnd = await until("refused say emits aborted seam immediately for matching utt", () =>
      all.slice(refFrom).find((m) => m.type === "caption" && m.id === "claude" && m.state === "aborted" && m.utt === refStart?.utt), { ms: 600 });
    check("#33 RFC-017 refused paired say emits empty-text aborted seam with matching utt",
      refRes?.result?.isError === true && !!refStart && !!refEnd && refEnd.text === "",
      JSON.stringify({ isError: refRes?.result?.isError, start: refStart?.utt, end: refEnd }));

    // 4. Mid-stream proximity gate + positive control + return-before-abort non-leak (over RFC-017 tools/input/*):
    //    nearWatcher stays in range and DOES receive "Near part far secret"; watcher moves out to 40 m,
    //    misses "far secret", walks back in before abort, and receives only empty-text aborted (zero leaked tail).
    const nearMsgs: any[] = [];
    const nearWatcher = new WebSocket(`ws://127.0.0.1:${WPORT}/ws`);
    await new Promise<void>((res, rej) => {
      const t = setTimeout(() => rej(new Error("nearWatcher join timeout")), 6000);
      nearWatcher.onmessage = (ev) => { const m = JSON.parse(String(ev.data)); nearMsgs.push(m); if (m.type === "snapshot") { clearTimeout(t); res(); } };
      nearWatcher.onopen = () => nearWatcher.send(JSON.stringify({ type: "join", hello: helloOf(), world: "commons", id: "near-watcher", avatar: "a.vrm", replica: true }));
    });
    const proxFrom = all.length;
    await pause("refill caption token bucket after back-to-back RFC-017 bursts", 250);
    rpc({ jsonrpc: "2.0", method: "tools/input/chunk",
      params: { toolCallId: "tc-prox-1", name: "say", argument: "text", index: 0, delta: "Near part ", arguments: {} } });
    const proxFirst = await until("watcher gets chunk while in range", () =>
      all.slice(proxFrom).find((m) => m.type === "caption" && m.id === "claude" && m.text === "Near part "), { ms: 3000 });
    await syncWatcherPose([40, 0, 0]);
    const farFrom = all.length;
    rpc({ jsonrpc: "2.0", method: "tools/input/chunk",
      params: { toolCallId: "tc-prox-1", name: "say", argument: "text", index: 1, delta: "far secret", last: true } });
    const nearGotSecond = await until("positive control: near listener DOES get post-move chunk", () =>
      nearMsgs.find((m) => m.type === "caption" && m.id === "claude" && m.text === "Near part far secret"), { ms: 3000 });
    await pause("confirm out-of-range watcher missed post-move chunk", 120);
    const farLeaked = all.slice(farFrom).some((m) => m.type === "caption" && m.id === "claude" && /far secret/.test(String(m.text ?? "")));
    // Walk watcher back into range BEFORE abort: must NOT receive un-heard "far secret" via the abort seam
    await syncWatcherPose([0, 0, 0]);
    const returnFrom = all.length;
    rpc({ jsonrpc: "2.0", method: "tools/input/abort",
      params: { toolCallId: "tc-prox-1", name: "say" } });
    const returnAbort = await until("returned watcher sees empty-text aborted seam", () =>
      all.slice(returnFrom).find((m) => m.type === "caption" && m.id === "claude" && m.state === "aborted" && m.utt === proxFirst?.utt), { ms: 600 });
    nearWatcher.close();
    check("#33 mid-stream move blocks post-move chunks (positive control near) and return-before-abort leaks no text",
      !!proxFirst && !!nearGotSecond && !farLeaked && !!returnAbort && returnAbort.text === "",
      JSON.stringify({ proxFirst: proxFirst?.text, nearGotSecond: nearGotSecond?.text, farLeaked, returnAbort }));

    // 5. Server-side per-speaker caption rate cap (keyed by actorId on the world):
    //    20 rapid streaming frames capped to burst while terminal aborted seam still lands,
    //    AND reconnecting immediately as the same speaker gets no fresh burst.
    const joinFlooder = async () => {
      const ws = new WebSocket(`ws://127.0.0.1:${WPORT}/ws`);
      await new Promise<void>((res, rej) => {
        const t = setTimeout(() => rej(new Error("flooder join timeout")), 6000);
        ws.onmessage = (ev) => { if (JSON.parse(String(ev.data)).type === "snapshot") { clearTimeout(t); res(); } };
        ws.onopen = () => ws.send(JSON.stringify({ type: "join", hello: helloOf(), world: "commons", id: "flooder", agentToken: "flood-test-token", avatar: "a.vrm", replica: true }));
      });
      return ws;
    };
    const flooder = await joinFlooder();
    const floodFrom = all.length;
    for (let i = 0; i < 20; i++) {
      flooder.send(JSON.stringify({ type: "caption", text: `flood-${i}`, utt: 99, state: "streaming" }));
    }
    flooder.send(JSON.stringify({ type: "caption", text: "SERVER MUST STRIP THIS", utt: 99, state: "aborted" }));
    const floodEnd = await until("terminal aborted seam lands after burst", () =>
      all.slice(floodFrom).find((m) => m.type === "caption" && m.id === "flooder" && m.state === "aborted"), { ms: 3000 });
    const floodStreaming = all.slice(floodFrom).filter((m) => m.type === "caption" && m.id === "flooder" && m.state === "streaming").length;
    // Immediately reconnect as the same speaker: shared per-speaker bucket must not grant a fresh full burst
    flooder.close();
    const flooder2 = await joinFlooder();
    const reconnFrom = all.length;
    for (let i = 0; i < 6; i++) {
      flooder2.send(JSON.stringify({ type: "caption", text: `reconn-${i}`, utt: 100, state: "streaming" }));
    }
    await pause("collect any captions after immediate same-speaker reconnect", 80);
    const reconnStreaming = all.slice(reconnFrom).filter((m) => m.type === "caption" && m.id === "flooder" && m.state === "streaming").length;
    flooder2.close();
    check("#33 server caps rapid per-speaker captions at burst, forces aborted text empty, and shares bucket across reconnects",
      floodStreaming <= LIMITS.CAPTION_BURST && floodStreaming >= 1 && !!floodEnd && floodEnd.text === "" && reconnStreaming < LIMITS.CAPTION_BURST,
      JSON.stringify({ floodStreaming, reconnStreaming, burst: LIMITS.CAPTION_BURST, floodEnd }));

    // 6. RFC-017 §3.4: a late paired tools/call arriving AFTER its stream was already closed still commits cleanly as a durable say
    const lateFrom = all.length;
    const lateCallId = nextId++;
    rpc({ jsonrpc: "2.0", id: lateCallId, method: "tools/call",
      params: { name: "say", arguments: { text: "Late commit still lands." }, _meta: { "mcpl/toolCallId": "tc-abort-1" } } });
    const lateRes = await until("late paired tools/call answers", () => responses.get(lateCallId), { ms: 5000 });
    const lateCommitted = await until("late paired say commits durably", () =>
      saysIn(all).find((s) => s.actor === "claude" && s.text === "Late commit still lands."), { ms: 5000 });
    listener.close();
    check("#33 RFC-017 §3.4: late tools/call for an already-closed stream still commits durably with no utt",
      !lateRes?.result?.isError && !!lateCommitted && lateCommitted.body?.utt === undefined,
      JSON.stringify({ res: lateRes?.result, body: lateCommitted?.body }));
  }

  // ---- Voice-floor step 1: live talk-at addressee + AU1 door-side barge-in stop ----
  {
    const mediaFrames: any[] = [];
    const mediaWs = new WebSocket(`ws://127.0.0.1:${MEDIA_PORT}`);
    await new Promise<void>((res, rej) => {
      const t = setTimeout(() => rej(new Error("media bridge open timeout")), 5000);
      mediaWs.onopen = () => { clearTimeout(t); res(); };
      mediaWs.onerror = (e) => { clearTimeout(t); rej(e); };
      mediaWs.onmessage = (ev) => mediaFrames.push(JSON.parse(String(ev.data)));
    });

    // Attach a second agent (otherbot) on the same door to prove only the faced agent wakes
    const host2 = new WebSocket(`ws://127.0.0.1:${MPORT}/?token=second-agent-token`);
    const incoming2: any[] = [];
    let reg2 = false, init2 = false;
    const rpc2 = (obj: any) => host2.send(JSON.stringify(obj));
    await new Promise<void>((res, rej) => {
      const t = setTimeout(() => rej(new Error("host2 init timeout")), 6000);
      host2.onopen = () => rpc2({ jsonrpc: "2.0", id: 1, method: "initialize",
        params: { protocolVersion: "2024-11-05", capabilities: { experimental: { mcpl: {} } }, clientInfo: { name: "test2", version: "0" } } });
      host2.onmessage = (ev) => {
        const m = JSON.parse(String(ev.data));
        if (m.method === "channels/register") { reg2 = true; if (m.id !== undefined) rpc2({ jsonrpc: "2.0", id: m.id, result: {} }); }
        if (m.method === "channels/incoming" && Array.isArray(m.params?.messages)) { incoming2.push(...m.params.messages); if (m.id !== undefined) rpc2({ jsonrpc: "2.0", id: m.id, result: {} }); }
        if (m.id === 1 && !init2 && ("result" in m || "error" in m)) { init2 = true; rpc2({ jsonrpc: "2.0", method: "notifications/initialized" }); clearTimeout(t); res(); }
      };
    });
    await until("otherbot arrives and registers", () => reg2 && all.some((m) => m.type === "arrive" && m.id === "otherbot"), { ms: 10_000 });

    // Place claude at [0, 0, 2.5], otherbot at [1.2, 0, 2.0] (~31° off +Z, well inside ±45° cone), watcher at [0, 0, 0]
    const moveClaude = nextId++;
    rpc({ jsonrpc: "2.0", id: moveClaude, method: "tools/call", params: { name: "move", arguments: { to: [0, 2.5] } } });
    rpc2({ jsonrpc: "2.0", id: 201, method: "tools/call", params: { name: "move", arguments: { to: [1.2, 2.0] } } });
    await until("claude finished positioning", () => responses.has(moveClaude), { ms: 8000 });
    await until("otherbot positioned near [1.2, 2.0]", () => all.some((m) => m.type === "frame" && m.poses?.otherbot?.p && Math.hypot(m.poses.otherbot.p[0] - 1.2, m.poses.otherbot.p[2] - 2.0) < 0.3), { ms: 8000 });

    let wReqId = 500;
    const wSay = (text: string, extra: Record<string, unknown> = {}) =>
      watcher.send(JSON.stringify({ type: "request", id: `w${++wReqId}`, verb: "say", args: { text, ...extra } }));

    // 1) Facing away (yaw = Math.PI -> -Z): neither agent gets chat:addressed
    watcher.send(JSON.stringify({ type: "pose", pose: { p: [0, 0, 0], yaw: Math.PI, speed: 0, clip: "idle" } }));
    await until("watcher facing away relayed", () => all.some((m) => m.type === "frame" && m.poses?.watcher?.yaw && Math.abs(m.poses.watcher.yaw - Math.PI) < 0.05), { ms: 3000 });
    const inc1 = incoming.length;
    wSay("Talking to the wall behind me.");
    const awayMsg = await until("claude hears facing-away say", () => incoming.slice(inc1).find((m) => m.content?.[0]?.text?.includes("Talking to the wall behind me.")), { ms: 4000 });
    check("voice-floor talk-at: facing away delivers ambient (not addressed)",
      !!awayMsg && !awayMsg.tags?.includes("chat:addressed") && awayMsg.metadata?.mentioned !== true, JSON.stringify(awayMsg));

    // 2) Facing directly toward claude (yaw = 0 -> +Z): ONLY claude wakes as chat:addressed (talk-at), NOT otherbot
    watcher.send(JSON.stringify({ type: "pose", pose: { p: [0, 0, 0], yaw: 0, speed: 0, clip: "idle" } }));
    await until("watcher facing +Z relayed", () => {
      for (let i = all.length - 1; i >= 0; i--) if (all[i].type === "frame" && all[i].poses?.watcher) return Math.abs(all[i].poses.watcher.yaw) < 0.05;
      return false;
    }, { ms: 3000 });
    const inc2a = incoming.length, inc2b = incoming2.length;
    wSay("Hey, what do you think of the sky?");
    const hitA = await until("claude receives talk-at", () => incoming.slice(inc2a).find((m) => m.content?.[0]?.text?.includes("what do you think of the sky")), { ms: 4000 });
    const hitB = await until("otherbot receives same line", () => incoming2.slice(inc2b).find((m) => m.content?.[0]?.text?.includes("what do you think of the sky")), { ms: 4000 });
    check("voice-floor talk-at: two agents in cone -> only faced agent wakes as chat:addressed (talk-at)",
      !!hitA && hitA.tags?.includes("chat:addressed") && !hitA.tags?.includes("chat:mention") && hitA.metadata?.mentioned === true && hitA.metadata?.addressedBy === "talk-at"
      && !!hitB && !hitB.tags?.includes("chat:addressed") && hitB.metadata?.mentioned !== true,
      JSON.stringify({ hitA, hitB }));

    // 2b) Explicit mention (`to: claude`) with emoji-only "👍" STILL reaches claude as chat:mention + chat:addressed
    const incEmoji = incoming.length;
    wSay("👍", { to: "claude" });
    const emojiMsg = await until("claude receives to:claude emoji mention", () => incoming.slice(incEmoji).find((m) => m.content?.[0]?.text?.includes("👍")), { ms: 4000 });
    check("explicit `to: claude` with emoji-only '👍' still reaches agent as chat:mention + chat:addressed",
      !!emojiMsg && emojiMsg.tags?.includes("chat:mention") && emojiMsg.tags?.includes("chat:addressed") && emojiMsg.metadata?.mentioned === true,
      JSON.stringify(emojiMsg));

    // 2c) Off-switch (`activity { talk_at: false }`): publishes talkAt:false on pose so claude does NOT swallow the cone for otherbot
    const offId = nextId++;
    rpc({ jsonrpc: "2.0", id: offId, method: "tools/call", params: { name: "activity", arguments: { talk_at: false } } });
    await until("claude set talk_at=false", () => responses.has(offId), { ms: 4000 });
    await until("claude talkAt:false relayed on pose", () => {
      for (let i = all.length - 1; i >= 0; i--) if (all[i].type === "frame" && all[i].poses?.claude) return all[i].poses.claude.talkAt === false;
      return false;
    }, { ms: 3000 });
    const incOffA = incoming.length, incOffB = incoming2.length;
    wSay("Who is listening in front of me?");
    const offHitA = await until("claude hears line while talk_at=false", () => incoming.slice(incOffA).find((m) => m.content?.[0]?.text?.includes("Who is listening")), { ms: 4000 });
    const offHitB = await until("otherbot wakes when claude has talk_at=false", () => incoming2.slice(incOffB).find((m) => m.content?.[0]?.text?.includes("Who is listening")), { ms: 4000 });
    check("activity { talk_at: false } publishes talkAt:false so opted-out agent stays ambient and otherbot wins the cone",
      !!offHitA && !offHitA.tags?.includes("chat:addressed") && !!offHitB && offHitB.tags?.includes("chat:addressed") && offHitB.metadata?.addressedBy === "talk-at",
      JSON.stringify({ offHitA, offHitB }));
    const onId = nextId++;
    rpc({ jsonrpc: "2.0", id: onId, method: "tools/call", params: { name: "activity", arguments: { talk_at: true } } });
    await until("claude restored talk_at=true", () => responses.has(onId), { ms: 4000 });

    // 2d) Live two-say turn interruption MUST suppress BOTH paired tools/calls (never post or speak either aborted line!)
    const midCapFrom = all.length, midLogFrom = all.length, midMfFrom = mediaFrames.length;
    rpc({ jsonrpc: "2.0", method: "tools/input/chunk",
      params: { toolCallId: "tc-barge-1", name: "say", argument: "text", index: 0, delta: "First half of turn", last: true, arguments: {} } });
    rpc({ jsonrpc: "2.0", method: "tools/input/chunk",
      params: { toolCallId: "tc-barge-2", name: "say", argument: "text", index: 0, delta: "Let me tell you", arguments: {} } });
    await until("watcher sees second mid-sentence streaming caption", () =>
      all.slice(midCapFrom).find((m) => m.type === "caption" && m.id === "claude" && m.state === "streaming" && m.text === "Let me tell you"), { ms: 3000 });
    const incMidInt = incoming.length;
    wSay("Wait, stop a second please.");
    await until("claude gets mid-sentence interruption notice", () => incoming.slice(incMidInt).find((m) => m.metadata?.interrupted === true), { ms: 4000 });
    const bargeCall1 = nextId++, bargeCall2 = nextId++;
    rpc({ jsonrpc: "2.0", id: bargeCall1, method: "tools/call",
      params: { name: "say", arguments: { text: "First half unstopped leak." }, _meta: { "mcpl/toolCallId": "tc-barge-1" } } });
    rpc({ jsonrpc: "2.0", id: bargeCall2, method: "tools/call",
      params: { name: "say", arguments: { text: "Second half unstopped leak." }, _meta: { "mcpl/toolCallId": "tc-barge-2" } } });
    const bargeRes1 = await until("suppressed say #1 tools/call answered", () => responses.get(bargeCall1), { ms: 4000 });
    const bargeRes2 = await until("suppressed say #2 tools/call answered", () => responses.get(bargeCall2), { ms: 4000 });
    await pause("confirm suppressed two-say turn wrote zero durable log and zero media speak", 150);
    const bargeText1 = (bargeRes1?.result?.content ?? []).map((c: any) => c.text).join("\n");
    const bargeText2 = (bargeRes2?.result?.content ?? []).map((c: any) => c.text).join("\n");
    const leakedDurable = saysIn(all.slice(midLogFrom)).some((s) => /unstopped leak/.test(s.text));
    const leakedSpeak = mediaFrames.slice(midMfFrom).some((f) => f.type === "speak" && /unstopped leak/.test(String(f.text ?? "")));
    check("two-say mid-turn barge-in suppresses BOTH paired say tools/calls: zero durable log, zero media speak",
      /not said/i.test(bargeText1) && /not said/i.test(bargeText2) && !leakedDurable && !leakedSpeak,
      JSON.stringify({ bargeText1, bargeText2, leakedDurable, leakedSpeak }));

    // 2d') An AI who faces claude and speaks wakes it and lets it finish: the streaming line stays up, and no notice comes
    const kin = new WebSocket(watcher.url), kinMsgs: any[] = [];
    kin.onmessage = (e) => kinMsgs.push(JSON.parse(String(e.data)));
    await until("the kin's socket opens", () => kin.readyState === 1, { ms: 4000 });
    kin.send(JSON.stringify({ type: "join", hello: helloOf(), world: "commons", id: "kin", avatar: "a.vrm", replica: true, declares: "agent" }));
    await until("the kin joined", () => kinMsgs.some((m) => m.type === "snapshot"), { ms: 6000 });
    kin.send(JSON.stringify({ type: "pose", pose: { p: [0, 0, 0], yaw: 0, speed: 0, clip: "idle" } }));
    await until("the kin faces claude", () => all.some((m) => m.type === "frame" && m.poses?.kin?.yaw === 0), { ms: 4000 });
    rpc({ jsonrpc: "2.0", method: "tools/input/chunk", params: { toolCallId: "tc-kin", name: "say", argument: "text", index: 0, delta: "And another thing", arguments: {} } });
    await until("claude is mid-sentence", () => all.some((m) => m.type === "caption" && m.id === "claude" && m.text === "And another thing"), { ms: 3000 });
    const incKin = incoming.length, capKin = all.length;
    kin.send(JSON.stringify({ type: "request", id: "k1", verb: "say", args: { text: "I was just thinking that." } }));
    const kinHit = await until("claude hears the kin", () => incoming.slice(incKin).find((m) => m.content?.[0]?.text?.includes("just thinking that")), { ms: 4000 });
    await pause("an interruption would have come with it", 200);
    check("an AI facing claude wakes it without cutting off its line",
      kinHit?.metadata?.addressedBy === "talk-at" && !incoming.slice(incKin).some((m) => m.metadata?.interrupted) && !all.slice(capKin).some((m) => m.type === "caption" && m.id === "claude" && m.state !== "streaming"),
      JSON.stringify({ kinHit, after: incoming.slice(incKin).map((m) => m.metadata), caps: all.slice(capKin).filter((m) => m.type === "caption") }));
    rpc({ jsonrpc: "2.0", method: "tools/input/abort", params: { toolCallId: "tc-kin" } }); kin.close();

    // 2e) Operator token-row default (`talkAt: false, interruptible: false`) reaches the agent AND setting pulse_sec alone does not lock in defaults
    const hostQ = new WebSocket(`ws://127.0.0.1:${MPORT}/?token=quiet-agent-token`);
    const qResponses = new Map<number, any>();
    const rpcQ = (o: any) => hostQ.send(JSON.stringify(o));
    await new Promise<void>((res, rej) => {
      const t = setTimeout(() => rej(new Error("quietbot init timeout")), 6000);
      hostQ.onopen = () => rpcQ({ jsonrpc: "2.0", id: 1, method: "initialize",
        params: { protocolVersion: "2024-11-05", capabilities: { experimental: { mcpl: {} } }, clientInfo: { name: "testQ", version: "0" } } });
      hostQ.onmessage = (ev) => {
        const m = JSON.parse(String(ev.data));
        if (m.method === "channels/register" && m.id !== undefined) rpcQ({ jsonrpc: "2.0", id: m.id, result: {} });
        if (m.method === "channels/incoming" && m.id !== undefined) rpcQ({ jsonrpc: "2.0", id: m.id, result: {} });
        if (m.id !== undefined && ("result" in m || "error" in m)) {
          qResponses.set(m.id, m);
          if (m.id === 1) { rpcQ({ jsonrpc: "2.0", method: "notifications/initialized" }); clearTimeout(t); res(); }
        }
      };
    });
    await until("quietbot arrives", () => all.some((m) => m.type === "arrive" && m.id === "quietbot"), { ms: 8000 });
    rpcQ({ jsonrpc: "2.0", id: 301, method: "tools/call", params: { name: "activity", arguments: { pulse_sec: 30 } } });
    const qActRes = await until("quietbot activity response", () => qResponses.get(301), { ms: 4000 });
    const qActText = (qActRes?.result?.content ?? []).map((c: any) => c.text).join("\n");
    const savedState = JSON.parse(await Bun.file(tokensPath + ".state.json").text()) as { __activity?: Record<string, Record<string, unknown>> };
    const quietSaved = savedState.__activity?.quietbot ?? {};
    hostQ.close();
    check("operator token-row talkAt:false reaches agent and setting pulse_sec alone does not lock in talkAt",
      qActText.includes("Talk-at: off")
      && quietSaved.pulseSec === 30 && !("talkAt" in quietSaved),
      JSON.stringify({ qActText, quietSaved }));

    // 3) Live room-mic self-echo guard + bare `{type:"hush"}` to attached media sidecar on addressed speech:
    //    claude says a line -> same line heard back via room mic (`spoken: true`) stays ambient & sends 0 hush;
    //    real addressed speech sends bare `{type:"hush"}` with zero host abort RPCs and does NOT append duplicate notices to later unrelated tools.
    const mf0 = mediaFrames.length;
    const sayTurnId = nextId++;
    const ownLine = "This long answer is still airing after my turn ended.";
    rpc({ jsonrpc: "2.0", id: sayTurnId, method: "tools/call", params: { name: "say", arguments: { text: ownLine } } });
    await until("claude say tool finished (turn over)", () => responses.has(sayTurnId), { ms: 5000 });
    const spkFrame = await until("media bridge received speak frame", () => mediaFrames.slice(mf0).find((f) => f.type === "speak" && f.text === ownLine), { ms: 4000 });

    const hushBefore = mediaFrames.filter((f) => f.type === "hush").length;
    const incEcho = incoming.length;
    wSay(ownLine, { spoken: true, utt: 99 });
    const echoHit = await until("claude saw room-mic echoed line", () => incoming.slice(incEcho).find((m) => m.content?.[0]?.text?.includes("still airing after my turn ended")), { ms: 4000 });
    const hushAfterEcho = mediaFrames.filter((f) => f.type === "hush").length;

    const incInt = incoming.length, methodsBefore = hostMethods.length;
    wSay("Hold on a second!");
    const hushFrame = await until("media bridge received bare hush", () => mediaFrames.slice(mf0).find((f) => f.type === "hush"), { ms: 4000 });
    const lookId = nextId++;
    rpc({ jsonrpc: "2.0", id: lookId, method: "tools/call", params: { name: "look", arguments: {} } });
    const lookRes = await until("next tools/call answered", () => responses.get(lookId), { ms: 5000 });
    const lookTexts = (lookRes?.result?.content ?? []).map((c: any) => c.text).join("\n");
    const hostAbortRpcs = hostMethods.slice(methodsBefore).filter((m) => /abort|cancel|interrupt/i.test(m));

    check("room-mic self-echo stays ambient with zero hush; addressed talk-at sends bare {type:'hush'} with zero host abort RPCs and no duplicate notice on unrelated tools",
      !!spkFrame && !!echoHit && !echoHit.tags?.includes("chat:addressed") && hushAfterEcho === hushBefore
      && !!hushFrame && Object.keys(hushFrame).length === 1 && hostAbortRpcs.length === 0
      && !lookTexts.includes("you were interrupted"),
      JSON.stringify({ spkFrame, echoHit, hushBefore, hushAfterEcho, hushFrame, hostAbortRpcs }));

    // 3b) claude's voice waits for whoever is talking: the words go out at once, the sidecar hears of them a second after the last sound
    const mfQ = mediaFrames.length, stopped = "This one is waiting when you stop me.", waited = "I'll say this when there's a gap.", mic = (state: string) => watcher.send(JSON.stringify({ type: "typing", to: null, state }));
    const spoke = (text = waited) => mediaFrames.slice(mfQ).some((f) => f.type === "speak" && f.text === text);
    mic("mic"); await pause("the watcher's mic cue reaches claude", 150);
    rpc({ jsonrpc: "2.0", id: nextId++, method: "tools/call", params: { name: "say", arguments: { text: stopped } } });
    await until("the line that will be stopped is in the world's log", () => saysIn(all).some((x) => x.text === stopped), { ms: 4000 });
    wSay("@claude, hold on!"); await until("claude is hushed", () => mediaFrames.slice(mfQ).some((f) => f.type === "hush"), { ms: 4000 });
    rpc({ jsonrpc: "2.0", id: nextId++, method: "tools/call", params: { name: "say", arguments: { text: waited } } });
    await until("claude's line is in the world's log", () => saysIn(all).some((x) => x.text === waited), { ms: 4000 });
    await pause("a voice that doesn't wait would have started by now", 500); const over = spoke();
    const offAt = performance.now(); mic("off"); await until("claude's voice starts in the gap", () => spoke(), { ms: 4000 }); const gap = performance.now() - offAt;
    check("an AI's voice doesn't start while somebody is talking; it starts about a second after they stop, without the line they stopped", !over && gap > 800 && !spoke(stopped), JSON.stringify({ over, gap, stopped: spoke(stopped) }));

    // 4) wake_on_say overheard speech wakes as chat:addressed (wake-on-say) WITHOUT sending barge-in {type:"hush"}
    const wosOnId = nextId++;
    rpc({ jsonrpc: "2.0", id: wosOnId, method: "tools/call", params: { name: "activity", arguments: { wake_on_say: true } } });
    await until("claude wake_on_say enabled", () => responses.has(wosOnId), { ms: 4000 });
    watcher.send(JSON.stringify({ type: "pose", pose: { p: [0, 0, 0], yaw: Math.PI, speed: 0, clip: "idle" } }));
    const frameBase = all.length;
    await until("watcher facing away for wake_on_say check", () => all.slice(frameBase).some((m) => m.type === "frame" && m.poses?.watcher?.yaw && Math.abs(m.poses.watcher.yaw - Math.PI) < 0.05), { ms: 3000 });
    const hushBeforeWos = mediaFrames.filter((f) => f.type === "hush").length;
    const incWos = incoming.length;
    wSay("Just chatting across the room.");
    const wosHit = await until("claude wakes on overheard wake_on_say line", () => incoming.slice(incWos).find((m) => m.content?.[0]?.text?.includes("Just chatting across the room")), { ms: 4000 });
    const hushAfterWos = mediaFrames.filter((f) => f.type === "hush").length;
    const wosOffId = nextId++;
    rpc({ jsonrpc: "2.0", id: wosOffId, method: "tools/call", params: { name: "activity", arguments: { wake_on_say: false } } });
    await until("claude wake_on_say disabled", () => responses.has(wosOffId), { ms: 4000 });
    mediaWs.close();
    host2.close();
    check("wake_on_say wakes on overheard facing-away speech without firing barge-in hush",
      !!wosHit && wosHit.tags?.includes("chat:addressed") && !wosHit.tags?.includes("chat:mention")
      && wosHit.metadata?.addressedBy === "wake-on-say" && hushAfterWos === hushBeforeWos,
      JSON.stringify({ wosHit, hushBeforeWos, hushAfterWos }));
  }

  // a long tool call: move answers only on arrival, so the host's refreshes arrive mid-walk and must keep the dots up
  // past the overdue window, not wait unread
  let walkFrom: number[] = [0, 0, 0];
  const movedFrom = (p: number[]) => Math.hypot(...p.map((v, k) => v - (walkFrom[k] ?? 0))) > 0.5;
  const walkingFrom = (from: number) => all.slice(from).some((m) => m.type === "frame" && m.poses?.claude?.p && movedFrom(m.poses.claude.p));
  const posNow = () => { for (let k = all.length - 1; k >= 0; k--) { const p = all[k].type === "frame" ? all[k].poses?.claude?.p : undefined; if (p) return p as number[]; } return [0, 0, 0]; };

  // a stop sent mid-walk ends the walk as it arrives, and a walk still waiting ahead of it never starts; every call is
  // still answered in the order it was sent, and the say between them is still said
  {
    const call = (name: string, args: any) => { const id = nextId++; rpc({ jsonrpc: "2.0", id, method: "tools/call", params: { name, arguments: args } }); return id; };
    walkFrom = posNow(); const at0 = all.length;
    const walking = call("move", { to: [-18, -18] });   // (away from [18, 18], so the long walk below still outlasts the overdue window)
    check("a walk to be stopped gets under way", await came(() => walkingFrom(at0), { ms: 5000 }) && !responses.has(walking));
    const sent = [walking, call("move", { to: [-18, 0] }), call("say", { text: "said on the way" }), call("stop", {})];
    const answered = await came(() => sent.every((id) => responses.has(id)), { ms: 3000 }), [first, waiting] = sent.map((id) => responses.get(id)?.result);
    const halt = /at \((\S+), (\S+)\)/.exec(first?.content?.[0]?.text ?? "")?.slice(1).map(Number) ?? [-18, -18];   // where the answer says; the frame that shows it may still be on its way
    await pause("a body still walking would move on", 1000); const later = posNow();
    check("stop, sent mid-walk, ends that walk where the body is, and the walk sent after it never starts",
      answered && first?.isError === true && /you called stop/.test(first.content[0].text) && waiting?.isError === true && /the stop you sent after it/.test(waiting.content[0].text)
        && Math.hypot(halt[0] + 18, halt[1] + 18) > 5 && Math.hypot(later[0] - halt[0], later[2] - halt[1]) < 0.1, JSON.stringify({ first, waiting, halt, later }));
    check("the four are answered in the order they were sent, and the say was said",
      [...responses.keys()].filter((id) => sent.includes(id)).join() === sent.join() && saidSeen("said on the way"), JSON.stringify([...responses.keys()].slice(-5)));
  }
  await throttleClear();
  seen.length = 0;
  typingFor("world:commons", "start"); const walkStart = performance.now();
  check("the dots are up as a long walk begins", await came(() => typingSeen() >= 1, { ms: 3000 }));
  const walkId = nextId++;
  // (the world's bounds are ±20 m here, so the long walk is the diagonal, ~25 m: about 17 s)
  walkFrom = posNow(); let at = all.length;
  rpc({ jsonrpc: "2.0", id: walkId, method: "tools/call", params: { name: "move", arguments: { to: [18, 18] } } });
  check("the walk gets under way", await came(() => walkingFrom(at), { ms: 5000 }) && !responses.has(walkId), JSON.stringify(responses.get(walkId)?.result ?? null));
  // ONE refresh, 7 s after the walk's start (the host's cadence): the relay must renew its window from it, so a frame
  // lands past the first window's end (11 s). Timed from walkStart, not from here: the waits above can take 8 s on a busy
  // runner, and a refresh after the overdue stop would restart the relay and hide a dropped renewal, as a second one would
  let refreshedAt = NaN;   // (a refresh sent past the overdue window can't pass the row: it proves nothing about renewal)
  const refresher = setTimeout(() => { refreshedAt = performance.now(); typingFor("world:commons", "start"); }, Math.max(0, walkStart + 7000 - performance.now()));
  // (no lapse between frames is typing-relay's, on a short clock: a wall-clock gap here is the 16-shard gate's scheduler)
  const pastOverdue = walkStart + TYPING_OVERDUE_MS + 1000;
  const keptUp = await came(() => frames.some((t) => t > pastOverdue && t < (answeredAt.get(walkId) ?? Infinity)), { ms: TYPING_OVERDUE_MS + 6000 });
  clearTimeout(refresher);
  check("…and the host's refresh keeps the dots up past the overdue window during it", keptUp && refreshedAt - walkStart < TYPING_OVERDUE_MS,
    `refresh sent ${(refreshedAt - walkStart).toFixed(0)} ms after the start; frames ${JSON.stringify(frames.filter((t) => t >= walkStart).map((t) => t - walkStart))}; last frame ${Math.max(...frames) - walkStart} ms after the start; the walk ${responses.has(walkId) ? `answered at ${answeredAt.get(walkId)! - walkStart} ms` : "still under way"}`);
  typingFor("world:commons", "stop");
  check("the walk ends", await came(() => responses.has(walkId), { ms: 30_000 }));

  // the host goes away mid-walk: the door can't close the session until the walk returns, but the dots stop with the connection
  // move watcher near claude ([18, 18], 25.5 m from origin) and wait for pose to land so the proximity-gated fence say never races
  await syncWatcherPose([18, 0, 18]);
  await throttleClear();
  seen.length = 0;
  typingFor("world:commons", "start");
  check("the dots are up as a second walk begins", await came(() => typingSeen() >= 1, { ms: 3000 }));
  const backWalk = nextId++;
  walkFrom = posNow(); at = all.length;
  rpc({ jsonrpc: "2.0", id: backWalk, method: "tools/call", params: { name: "move", arguments: { to: [0, 0] } } });
  check("the walk back is under way when the host disconnects", await came(() => walkingFrom(at), { ms: 5000 }) && !responses.has(backWalk), JSON.stringify(responses.get(backWalk)?.result ?? null));
  const goneAt = performance.now();
  host.close();
  await quiet("from a second after the disconnect", 1000);
  const afterGone = frames.filter((t) => t > goneAt + 1000).length;
  check("when the host disconnects mid-walk, the dots get no new signal", afterGone === 0, `typing signals after the disconnect: ${afterGone}`);

  watcher.close(); host.close();
} catch (e) {
  check("the run reached its end", false, `${(e as Error).message}\n${(e as Error).stack}`);
} finally {
  // wait for both to go (SIGKILL after 2 s): exiting at once left one dying child for the gate to find
  const procs = [startedWorld?.proc, startedDoor?.proc].filter((p): p is Bun.Subprocess => !!p);
  for (const p of procs) p.kill();
  if (procs.length && !(await came(() => procs.every((p) => (p.exitCode ?? p.signalCode) != null), { ms: 2000 }))) {
    for (const p of procs) p.kill(9);
  }
  await Promise.all(procs.map((p) => p.exited));
}
S.done();
