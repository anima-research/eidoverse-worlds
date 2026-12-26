// test/shared/pose-idle-test.ts — idle pose suppression for browser (client/lib/net.js), /mcpl (mcpl/agent.ts),
// and first-step interpolation anchor in client/lib/player/remotes.js
//   BUN_RUNTIME_TRANSPILER_CACHE_PATH=0 bun test/shared/pose-idle-test.ts
import { sampleTime } from "../../shared/presence-wire.js";
import { createPoseIdleGate, posesEquivalent, POSE_EPS, POSE_KEEPALIVE_MS } from "../../shared/pose-idle.js";
import { WorldAgent } from "../../mcpl/agent.ts";
import { suite } from "../gate/suite.ts";

const S = suite("pose-idle", { cap: Infinity });
const { check, done } = S;

const basePose = (over: Record<string, unknown> = {}) => ({
  p: [1, 0, 2], yaw: 0.5, pitch: 0, speed: 0, clip: "idle",
  clipTime: 0.25, clipTimeSlot: "idle", clipRate: 1,
  presence: "present", mic: false, hear: true,
  ...over,
});

// ---- 1. Pure gate: motionless suppression, deadband, changes, reach, anim, keepalive, reset ----
{
  const gate = createPoseIdleGate();
  check("P1 first pose sends; identical pose, free-running clipTime/t/seq, and sub-deadband jitter suppress",
    gate.shouldSend(basePose(), 0) === true
    && gate.shouldSend(basePose(), 66) === false
    && gate.shouldSend(basePose({ clipTime: 1.9, t: 9999, seq: 42 }), 132) === false
    && gate.shouldSend(basePose({ p: [1 + POSE_EPS * 0.5, 0, 2 - POSE_EPS * 0.5], yaw: 0.5 + POSE_EPS * 0.5 }), 198) === false);

  const xrBase = { h: [0, 0, 0, 1], l: [0.2, 1.0, 0.3, 0, 0, 0, 1], c: [0, 0, 0, 0] };
  const changes: [string, Record<string, unknown>, Record<string, unknown>][] = [
    ["pos", basePose(), basePose({ p: [1.01, 0, 2] })],
    ["yaw", basePose(), basePose({ yaw: 0.52 })],
    ["pitch", basePose(), basePose({ pitch: 0.1 })],
    ["speed", basePose(), basePose({ speed: 0.05 })],
    ["clip", basePose(), basePose({ clip: "walk", clipTimeSlot: "walk" })],
    ["paused clipTime", basePose({ clipRate: 0, clipTime: 0.25 }), basePose({ clipRate: 0, clipTime: 0.4 })],
    ["presence", basePose(), basePose({ presence: "away" })],
    ["mic", basePose(), basePose({ mic: true })],
    ["wingsFolded", basePose(), basePose({ wingsFolded: true })],
    ["support", basePose({ support: "ground" }), basePose({ support: "none" })],
    ["seat", basePose(), basePose({ seat: { to: "chair-1", pose: "sit", at: 0 } })],
    ["held pose", basePose(), basePose({ pose: { head: [0, 0.2, 0, 0.98] } })],
    ["talkAt", basePose(), basePose({ talkAt: false })],
    ["xr hand", basePose({ xr: xrBase }), basePose({ xr: { ...xrBase, l: [0.21, 1.0, 0.3, 0, 0, 0, 1] } })],
    ["xr curl", basePose({ xr: xrBase }), basePose({ xr: { ...xrBase, c: [0.2, 0, 0, 0] } })],
    ["future field", basePose(), basePose({ futureField: "abc" })],
  ];
  const missed = changes.filter(([, a, b]) => posesEquivalent(a, b)).map(([name]) => name);
  check("P2 every state change triggers an immediate send", missed.length === 0, { missed });

  const reachPose = basePose({ reach: { right: { target: "cup-1" } } });
  const rGate = createPoseIdleGate();
  check("P3 active pose.reach keeps sending every tick and sends the clearing frame on withdrawal",
    rGate.shouldSend(reachPose, 0) === true
    && rGate.shouldSend(reachPose, 66) === true
    && rGate.shouldSend(reachPose, 132) === true
    && rGate.shouldSend(basePose(), 198) === true
    && rGate.shouldSend(basePose(), 264) === false);

  const g2 = createPoseIdleGate();
  const p = basePose();
  check("P4 caller mutation does not corrupt cached pose; reset() forces immediate send",
    g2.shouldSend(p, 1000) === true
    && ((p.p as number[])[0] = 99, g2.shouldSend(p, 1066) === true)
    && (g2.reset(), g2.shouldSend(basePose(), 1132) === true)
    && g2.shouldSend(basePose(), 1198) === false
    && (g2.reset(), g2.shouldSend(basePose(), 1264) === true));

  check("P5 one-shot anim sends immediately, sends one clearing frame after, then stays quiet until keepalive",
    g2.shouldSend(basePose({ anim: "wave" }), 2000) === true
    && g2.shouldSend(basePose({ anim: "wave" }), 2066) === true
    && g2.shouldSend(basePose(), 2132) === true
    && g2.shouldSend(basePose(), 2198) === false
    && g2.shouldSend(basePose(), 2132 + POSE_KEEPALIVE_MS - 1) === false
    && g2.shouldSend(basePose(), 2132 + POSE_KEEPALIVE_MS) === true
    && g2.shouldSend(basePose(), 2132 + POSE_KEEPALIVE_MS + 66) === false);
}

// ---- 2. /mcpl WorldAgent integration ----
{
  const ag: any = new WorldAgent({ name: "still-bot", world: "commons", url: "ws://127.0.0.1:1/ws" });
  const sent: any[] = [];
  ag.ws = { readyState: 1, send: (raw: string) => sent.push(JSON.parse(raw)) };
  ag.joined = true;

  ag.sendPoseNow({ now: 1000 });
  for (let i = 1; i <= 20; i++) ag.sendPoseNow({ now: 1000 + i * 100 });
  check("M1 motionless WorldAgent sends once and suppresses 20 idle 10 Hz ticks", sent.length === 1, { sent: sent.length });

  ag.pos.x += 0.5;
  ag.sendPoseNow({ now: 3100 });
  ag.sendPoseNow({ now: 3200 });
  check("M2 WorldAgent movement sends immediately then goes quiet again", sent.length === 2 && sent[1].pose.p[0] === ag.pos.x, { sent: sent.length });

  ag.setTalkAt(false);
  ag.sendPoseNow({ force: true, now: 3300 });
  ag.sendPoseNow({ now: 3300 + POSE_KEEPALIVE_MS });
  ag.poseGate.reset();
  ag.sendPoseNow({ now: 3300 + POSE_KEEPALIVE_MS + 100 });
  check("M3 WorldAgent talkAt, force=true (syncPoseFence), keepalive, and reset each send immediately",
    sent.length === 6 && sent[2].pose.talkAt === false, { sent: sent.length });

  // the server's clock is an hour ahead of this machine's, and its frames take 40 ms to arrive
  const HOUR = 3_600_000, server = () => ag.localNow() + HOUR;
  ag.noteServerTime(server() - 40);
  ag.pos.x += 0.5; ag.sendPoseNow({ now: 20000 });
  const p = sent.at(-1).pose, frameT = server();
  check("M4 a WorldAgent pose carries its count, and its capture time on the server's clock once that is known: one a receiver takes",
    sent.slice(0, 6).every((m, i) => m.pose.seq === i + 1 && !("t" in m.pose)) && p.seq === 7 && sampleTime(p, frameT) === p.t && p.t <= frameT && p.t > frameT - 200, { seq: sent.map((m) => m.pose.seq), t: p.t - frameT });
}

// ---- 3. Browser net.js + remotes.js first-step anchor after 5 s quiet ----
{
  const { GlobalRegistrator } = await import("@happy-dom/global-registrator");
  GlobalRegistrator.register();
  const stubs: any = await import("../stubs/remotes-stubs.mjs");
  const { mock } = await import("bun:test");
  for (const m of ["core", "assets", "world", "ui/chat", "avatar/fp-view", "boot", "ui/ui", "avatar/avatar", "xr/xr-body"]) {
    mock.module(`${import.meta.dir}/../../client/lib/${m}.js`, () => stubs);
  }
  const { net, wireNet, sendPose, resetPoseGate } = await import("../../client/lib/net.js");
  const prevWs = net.ws, prevJoined = net.joined;
  const sent: any[] = [];
  const state: any = { pos: { x: 0, y: 0, z: 0 }, yaw: 0, pitch: 0, speed: 0, clip: "idle", anim: null };
  const avatar: any = { userScale: 1, plateY: 0, onceAnim: false, _limp: false, currentSlot: "idle", current: { time: 0, paused: false, timeScale: 1 } };
  try {
    net.ws = { readyState: 1, send: (raw: string) => sent.push(JSON.parse(raw)) };
    net.joined = true;
    wireNet({ myState: state, me: () => avatar, myVoice: () => ({ mic: false, hear: true }) });
    resetPoseGate();

    sendPose(1000);
    for (let i = 1; i <= 30; i++) { avatar.current.time += 0.066; sendPose(1000 + i * 66); }
    check("B1 motionless browser sends once and suppresses 30 idle 15 Hz ticks as clipTime advances", sent.length === 1, { sent: sent.length });

    state.pos.x = 0.25; sendPose(3000);
    state.clip = "sit"; sendPose(3070);
    state.anim = "wave"; sendPose(3140);
    sendPose(3210); sendPose(3280);
    sendPose(3210 + POSE_KEEPALIVE_MS);
    resetPoseGate(); sendPose(3210 + POSE_KEEPALIVE_MS + 66);
    check("B2 browser movement, clip, one-shot anim + clearing frame, keepalive, and resetPoseGate all send",
      sent.length === 7 && sent[1].pose.p[0] === 0.25 && sent[2].pose.clip === "sit" && sent[3].pose.anim === "wave" && state.anim === null && sent[4].pose.anim === undefined,
      { sent: sent.length });
  } finally {
    net.ws = prevWs; net.joined = prevJoined; resetPoseGate();
  }

  // Quiet for 5 s, then a 0.60 m step: pushPose anchors the idle pose just before the step so no drawn 60 Hz frame
  // jumps more than ~0.10 m (instead of ~0.58 m across a 5 s span), and the anchor advances clipTime smoothly.
  const { ensureRemote, pushPose, updateRemotes, dropRemote, serverNow } = await import("../../client/lib/player/remotes.js");
  const origNow = performance.now.bind(performance);
  let fakeNow = 10_000;
  performance.now = () => fakeNow;
  try {
    const r: any = await ensureRemote("idle-walker", "/avatars/a.vrm", { authority: true });
    pushPose("idle-walker", { p: [0, 0, 0], yaw: 0, speed: 0, clip: "idle", clipTime: 0.5, clipTimeSlot: "idle", clipRate: 1 }, serverNow());
    updateRemotes(0.016, fakeNow);
    fakeNow = 15_000;
    pushPose("idle-walker", { p: [0.60, 0, 0], yaw: 0, speed: 3, clip: "walk", clipTime: 0, clipTimeSlot: "walk", clipRate: 1 }, serverNow());
    const anchor = r.buf[r.buf.length - 2];
    let prevX = r.avatar.root.position.x, maxJump = 0;
    for (let f = 0; f < 16; f++) {
      updateRemotes(1 / 60, fakeNow);
      const x = r.avatar.root.position.x;
      maxJump = Math.max(maxJump, Math.abs(x - prevX));
      prevX = x;
      fakeNow += 1000 / 60;
    }
    check("R1 quiet for 5 s then 0.60 m step: max per-frame jump <= 0.11 m and anchor advances clipTime smoothly",
      maxJump <= 0.11 && Math.abs(prevX - 0.60) < 0.01 && Math.abs(anchor.clipTime - 5.4) < 0.01,
      { maxJump: +maxJump.toFixed(4), finalX: +prevX.toFixed(4), anchorClipTime: anchor?.clipTime });
  } finally {
    performance.now = origNow;
    dropRemote("idle-walker");
  }

  // Server range-track catch-up during silence: 20 m behind, one pose, then silence — catches up within ~3 s on ticks.
  const { stepRangeTrack, commitRelayedPose, catchUpRangeTrack, rangePairOf } = await import("../../server/range-track.ts");
  const c: any = { id: "laggy", actorId: "a-laggy", lastPose: { p: [0, 0, 0] } };
  stepRangeTrack(c, c.lastPose, 1_000);
  commitRelayedPose(c);
  c.lastPose = { p: [20, 0, 0] };
  stepRangeTrack(c, c.lastPose, 1_050);
  commitRelayedPose(c);
  const afterOne = rangePairOf(c)?.tracked[0] ?? 0;
  let caughtAtMs: number | null = null;
  for (let ms = 50; ms <= 3_500; ms += 50) {
    catchUpRangeTrack(c, 1_050 + ms);
    if (caughtAtMs === null && Math.abs((rangePairOf(c)?.tracked[0] ?? 0) - 20) < 1e-3) caughtAtMs = ms;
  }
  check("S1 server rangeTrack 20 m behind catches up during silence within ~3 s on frame ticks",
    afterOne < 10 && caughtAtMs !== null && caughtAtMs <= 3_000 && Math.abs((rangePairOf(c)?.tracked[0] ?? 0) - 20) < 1e-3,
    { afterOne: +afterOne.toFixed(2), caughtAtMs, finalX: +(rangePairOf(c)?.tracked[0] ?? 0).toFixed(3) });
}

done();
