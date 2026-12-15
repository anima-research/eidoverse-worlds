// The MCPL typing bridge, integrated: the host's typing signal (channels/typing) must surface as an in-world typing
// signal, kept up while the host says the agent's turn runs and let go at `stop`. Own world + MCPL servers on
// kernel-picked ports, a raw MCP websocket host, and a raw world-WS watcher reading `{type:"typing", id:<agent>}`.
// The relay's own clock (re-assert, overdue, a lost stop) is typing-relay-test's, on a short clock; this file is the
// wire: the door, the body and the world, with the rows only a live session shows (a say ends the dots, an unknown op,
// another channel, a refresh through a long walk, a disconnect mid-walk). Waits: test/gate/wait.ts.

import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { foundWorlds, saysIn, startServer, startDoor } from "../harness/harness.ts";
import { helloOf } from "../../shared/protocol/hello.js";
import { until, came, pause } from "../gate/wait.ts";
import { suite } from "../gate/suite.ts";
import { TYPING_OVERDUE_MS, TYPING_REASSERT_MS } from "../../mcpl/typing-relay.ts";
import { LIMITS } from "../../server/limits.ts";
import { WorldAgent } from "../../mcpl/agent.ts";

const worldsDir = mkdtempSync(join(tmpdir(), "eido-typing-"));
foundWorlds(worldsDir, ["commons"]);   // joining never founds a world
// 🔴 the token registry REJECTS any key in the tracked example ("dev-token" among them): a scratch registry with a
// test-only token is the fixture
const tokensPath = join(worldsDir, "tokens.json");
await Bun.write(tokensPath, JSON.stringify({
  "typing-test-token": { id: "claude", name: "Claude", world: "commons" },
  "flood-test-token": { id: "flooder", name: "Flooder", world: "commons" },
}));
// a "no dots" row: a whole re-assert period, and a second more, with no signal IS the test (the relay re-asserts every
// TYPING_REASSERT_MS, so a relay left running shows at least once in it)
const QUIET_MS = TYPING_REASSERT_MS + 1000;
const quiet = (why: string, grace = 0) => pause(`no typing signal for a whole re-assert period ${why} is the test`, QUIET_MS + grace);
const S = suite("typing-mcpl");
const check = (name: string, ok: boolean, extra = "") => S.check(name, ok, extra);

let startedWorld: Awaited<ReturnType<typeof startServer>> | null = null;
let startedDoor: Awaited<ReturnType<typeof startDoor>> | null = null;

// ended from outside (SIGTERM, a timeout), the finally below never runs: end both children here too (the gate kills the
// process group; a run by hand had left them on their ports)
for (const sig of ["SIGINT", "SIGTERM"] as const) process.on(sig, () => { startedWorld?.proc.kill(); startedDoor?.proc.kill(); process.exit(1); });

try {
  startedWorld = await startServer({
    ...process.env, WORLDS_DIR: worldsDir, SKIP_OPT_SWEEP: "1", AGENT_TOKENS_PATH: tokensPath,
  }, worldsDir, { from: 9400, ms: 20_000, tag: "world" });
  if (startedWorld.dead) throw new Error(`world server failed to start (exit ${startedWorld.proc.exitCode}); logs at ${startedWorld.logPath}`);
  const WPORT = startedWorld.port;
  startedDoor = await startDoor({
    ...process.env, WORLD_URL: `ws://127.0.0.1:${WPORT}/ws`,
    MCPL_TOKENS: tokensPath, MCPL_STATE: tokensPath + ".state.json",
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
  // each response the door sends, by request id
  const responses = new Map<number, any>(), answeredAt = new Map<number, number>();
  const rpc = (obj: any) => host.send(JSON.stringify(obj));
  await new Promise<void>((res, rej) => {
    const t = setTimeout(() => rej(new Error("mcpl init timeout")), 6000);
    host.onopen = () => rpc({ jsonrpc: "2.0", id: 1, method: "initialize",
      params: { protocolVersion: "2024-11-05", capabilities: { experimental: { mcpl: {} } }, clientInfo: { name: "test", version: "0" } } });
    host.onmessage = (ev) => {
      const m = JSON.parse(String(ev.data));
      if (m.id !== undefined && ("result" in m || "error" in m)) { responses.set(m.id, m); answeredAt.set(m.id, performance.now()); }
      if (m.id === 1) { rpc({ jsonrpc: "2.0", method: "notifications/initialized" }); clearTimeout(t); res(); }
    };
  });

  // the agent's body joins the world: wait until the watcher sees it arrive
  await until("the agent's body arrives in the world", () => seen.some((m) => m.type === "arrive" && m.id === "claude"), { ms: 15000 });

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

  // ---- #33: ephemeral speech streaming (MCPL §14.3 channels/outgoing/chunk + complete -> caption bubbles) ----
  {
    const listener = new WorldAgent({ name: "plain-agent", world: "commons", url: `ws://127.0.0.1:${WPORT}/ws`, token: "" });
    await listener.connect();
    const inboxStart = listener.inbox.length;
    const capStart = all.length;

    // 1. Live growing bubble -> one canonical durable say -> clean complete (zero duplicate says, zero chunks to ordinary agent)
    rpc({ jsonrpc: "2.0", method: "channels/outgoing/chunk",
      params: { inferenceId: "inf-live-1", conversationId: "c1", channelId: "world:commons", index: 0, delta: "Good " } });
    const firstCap = await until("watcher gets first streaming caption", () =>
      all.slice(capStart).find((m) => m.type === "caption" && m.id === "claude" && m.state === "streaming" && m.text === "Good "), { ms: 3000 });
    await pause("past 120 ms stream coalescing cadence", 150);
    rpc({ jsonrpc: "2.0", method: "channels/outgoing/chunk",
      params: { inferenceId: "inf-live-1", conversationId: "c1", channelId: "world:commons", index: 1, delta: "morning!" } });
    const secondCap = await until("watcher gets growing streaming caption", () =>
      all.slice(capStart).find((m) => m.type === "caption" && m.id === "claude" && m.state === "streaming" && m.text === "Good morning!"), { ms: 3000 });
    const sayFrom = all.length;
    sayInWorld("Good morning!");
    await until("durable Good morning! lands", () => sayAt("Good morning!", sayFrom) >= 0, { ms: 5000 });
    rpc({ jsonrpc: "2.0", method: "channels/outgoing/complete",
      params: { inferenceId: "inf-live-1", conversationId: "c1", channelId: "world:commons", content: [{ type: "text", text: "Good morning!" }] } });
    await pause("confirm complete emits no second say or false cancel", 150);
    const liveSays = saysIn(all).filter((s) => s.actor === "claude" && /Good/.test(s.text));
    const gotFinalInbox = await until("ordinary WorldAgent receives final durable say", () =>
      listener.inbox.slice(inboxStart).some((m) => /Good morning!/.test(m.text)), { ms: 4000 });
    const partialInbox = listener.inbox.slice(inboxStart).some((m) => /Good /.test(m.text) && !/Good morning!/.test(m.text));
    const falseCancel = all.slice(sayFrom).some((m) => m.type === "caption" && m.id === "claude" && m.state === "cancelled" && m.utt === firstCap?.utt);
    check("#33 live stream grows one bubble by utt, commits exactly one durable say, and sends no chunks to ordinary agents",
      !!firstCap && !!secondCap && firstCap.utt === secondCap.utt && liveSays.length === 1 && liveSays[0]!.text === "Good morning!"
        && gotFinalInbox && !partialInbox && !falseCancel,
      JSON.stringify({ utt1: firstCap?.utt, utt2: secondCap?.utt, liveSays, gotFinalInbox, partialInbox, falseCancel }));

    // 2. Reconnect/replay history contains only durable says, zero partial captions
    const histFrom = all.length;
    watcher.send(JSON.stringify({ type: "history", limit: 20, reqId: "h-stream-33" }));
    const histMsg = await until("history reply for #33", () => all.slice(histFrom).find((m) => m.type === "history" && m.reqId === "h-stream-33"), { ms: 3000 });
    const histTexts = (histMsg?.entries ?? []).filter((e: any) => e.verb === "say" || e.kind === "say").map((e: any) => String(e.args?.text ?? e.body?.text ?? ""));
    check("#33 history replay shows durable say only, never partial captions",
      histTexts.includes("Good morning!") && !histTexts.includes("Good "), JSON.stringify(histTexts));

    // 3. Barge-in / cancellation: empty complete emits one empty-text cancelled seam and writes zero durable say
    const cancelFrom = all.length;
    rpc({ jsonrpc: "2.0", method: "channels/outgoing/chunk",
      params: { inferenceId: "inf-cancel-1", conversationId: "c1", channelId: "world:commons", index: 0, delta: "Wait, hold on—" } });
    const cancelStart = await until("watcher sees streaming caption before cancel", () =>
      all.slice(cancelFrom).find((m) => m.type === "caption" && m.id === "claude" && m.state === "streaming" && m.text === "Wait, hold on—"), { ms: 3000 });
    rpc({ jsonrpc: "2.0", method: "channels/outgoing/complete",
      params: { inferenceId: "inf-cancel-1", conversationId: "c1", channelId: "world:commons", content: [] } });
    const cancelEnd = await until("watcher sees cancelled seam with matching utt", () =>
      all.slice(cancelFrom).find((m) => m.type === "caption" && m.id === "claude" && m.state === "cancelled" && m.utt === cancelStart?.utt), { ms: 3000 });
    await pause("confirm barge-in wrote no durable say", 120);
    const cancelLogged = saysIn(all).some((s) => /Wait, hold on/.test(s.text));
    check("#33 barge-in emits empty-text cancelled seam with matching utt and zero durable say",
      !!cancelStart && !!cancelEnd && cancelEnd.text === "" && !cancelLogged,
      JSON.stringify({ start: cancelStart, end: cancelEnd, cancelLogged }));

    // 4. Mid-stream proximity gate + positive control + return-before-cancel non-leak:
    //    nearWatcher stays in range and DOES receive "Near part far secret"; watcher moves out to 40 m,
    //    misses "far secret", walks back in before cancel, and receives only empty-text cancelled (zero leaked tail).
    const nearMsgs: any[] = [];
    const nearWatcher = new WebSocket(`ws://127.0.0.1:${WPORT}/ws`);
    await new Promise<void>((res, rej) => {
      const t = setTimeout(() => rej(new Error("nearWatcher join timeout")), 6000);
      nearWatcher.onmessage = (ev) => { const m = JSON.parse(String(ev.data)); nearMsgs.push(m); if (m.type === "snapshot") { clearTimeout(t); res(); } };
      nearWatcher.onopen = () => nearWatcher.send(JSON.stringify({ type: "join", hello: helloOf(), world: "commons", id: "near-watcher", avatar: "a.vrm", replica: true }));
    });
    const proxFrom = all.length;
    rpc({ jsonrpc: "2.0", method: "channels/outgoing/chunk",
      params: { inferenceId: "inf-prox-1", conversationId: "c1", channelId: "world:commons", index: 0, delta: "Near part " } });
    const proxFirst = await until("watcher gets chunk while in range", () =>
      all.slice(proxFrom).find((m) => m.type === "caption" && m.id === "claude" && m.text === "Near part "), { ms: 3000 });
    watcher.send(JSON.stringify({ type: "pose", pose: { p: [40, 0, 0], yaw: 0 } }));
    await pause("let watcher pose land out of 20 m speech radius", 150);
    const farFrom = all.length;
    rpc({ jsonrpc: "2.0", method: "channels/outgoing/chunk",
      params: { inferenceId: "inf-prox-1", conversationId: "c1", channelId: "world:commons", index: 1, delta: "far secret" } });
    const nearGotSecond = await until("positive control: near listener DOES get post-move chunk", () =>
      nearMsgs.find((m) => m.type === "caption" && m.id === "claude" && m.text === "Near part far secret"), { ms: 3000 });
    await pause("confirm out-of-range watcher missed post-move chunk", 120);
    const farLeaked = all.slice(farFrom).some((m) => m.type === "caption" && m.id === "claude" && /far secret/.test(String(m.text ?? "")));
    // Walk watcher back into range BEFORE cancel: must NOT receive un-heard "far secret" via the cancel seam
    watcher.send(JSON.stringify({ type: "pose", pose: { p: [0, 0, 0], yaw: 0 } }));
    await pause("restore watcher to origin before cancel", 80);
    const returnFrom = all.length;
    rpc({ jsonrpc: "2.0", method: "channels/outgoing/complete",
      params: { inferenceId: "inf-prox-1", conversationId: "c1", channelId: "world:commons", content: [] } });
    const returnCancel = await until("returned watcher sees empty-text cancelled seam", () =>
      all.slice(returnFrom).find((m) => m.type === "caption" && m.id === "claude" && m.state === "cancelled" && m.utt === proxFirst?.utt), { ms: 3000 });
    nearWatcher.close();
    check("#33 mid-stream move blocks post-move chunks (positive control near) and return-before-cancel leaks no text",
      !!proxFirst && !!nearGotSecond && !farLeaked && !!returnCancel && returnCancel.text === "",
      JSON.stringify({ proxFirst: proxFirst?.text, nearGotSecond: nearGotSecond?.text, farLeaked, returnCancel }));

    // 5. Server-side per-speaker caption rate cap (keyed by actorId on the world):
    //    20 rapid streaming frames capped to burst while terminal cancelled seam still lands,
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
    flooder.send(JSON.stringify({ type: "caption", text: "", utt: 99, state: "cancelled" }));
    const floodEnd = await until("terminal cancelled seam lands after burst", () =>
      all.slice(floodFrom).find((m) => m.type === "caption" && m.id === "flooder" && m.state === "cancelled"), { ms: 3000 });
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
    listener.close();
    check("#33 server caps rapid per-speaker captions at burst, delivers terminal cancel, and shares bucket across reconnects",
      floodStreaming <= LIMITS.CAPTION_BURST && floodStreaming >= 1 && !!floodEnd && reconnStreaming < LIMITS.CAPTION_BURST,
      JSON.stringify({ floodStreaming, reconnStreaming, burst: LIMITS.CAPTION_BURST, gotCancel: !!floodEnd }));
  }

  // a long tool call: move answers only on arrival, so the host's refreshes arrive mid-walk and must keep the dots up
  // past the overdue window, not wait unread
  let walkFrom: number[] = [0, 0, 0];
  const movedFrom = (p: number[]) => Math.hypot(...p.map((v, k) => v - (walkFrom[k] ?? 0))) > 0.5;
  const walkingFrom = (from: number) => all.slice(from).some((m) => m.type === "frame" && m.poses?.claude?.p && movedFrom(m.poses.claude.p));
  const posNow = () => { for (let k = all.length - 1; k >= 0; k--) { const p = all[k].type === "frame" ? all[k].poses?.claude?.p : undefined; if (p) return p as number[]; } return [0, 0, 0]; };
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
  // move watcher near claude ([18, 18], 25.5 m from origin) so the proximity-gated fence say still lands on watcher
  watcher.send(JSON.stringify({ type: "pose", pose: { p: [18, 0, 18], yaw: 0 } }));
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
