// test/shared/pose-idle-test.ts — idle pose suppression for browser (client/lib/net.js) and /mcpl (mcpl/agent.ts)
//   BUN_RUNTIME_TRANSPILER_CACHE_PATH=0 bun test/shared/pose-idle-test.ts
import {
  createPoseIdleGate, posesEquivalent,
  POSE_POS_EPS, POSE_ANGLE_EPS, POSE_KEEPALIVE_MS,
} from "../../shared/pose-idle.js";
import { WorldAgent } from "../../mcpl/agent.ts";
import { suite } from "../gate/suite.ts";

const S = suite("pose-idle", { cap: Infinity });
const { check, done } = S;

const basePose = (over: Record<string, unknown> = {}) => ({
  p: [1, 0, 2],
  yaw: 0.5,
  pitch: 0,
  speed: 0,
  clip: "idle",
  clipTime: 0.25,
  clipTimeSlot: "idle",
  clipRate: 1,
  presence: "present",
  mic: false,
  hear: true,
  ...over,
});

// ---- 1. Pure gate: motionless suppression, deadbands, and every state change ----
{
  const gate = createPoseIdleGate();
  check("P1 first pose always sends", gate.shouldSend(basePose(), 0) === true);
  check("P2 identical motionless pose suppresses", gate.shouldSend(basePose(), 66) === false);
  check("P3 free-running clipTime, t, and seq advance suppress while motionless",
    gate.shouldSend(basePose({ clipTime: 1.9, t: 9999, seq: 42 }), 132) === false);
  check("P4 sub-deadband jitter (<1 mm pos, <0.003 rad yaw/pitch) suppresses",
    gate.shouldSend(basePose({ p: [1 + POSE_POS_EPS * 0.4, 0, 2 - POSE_POS_EPS * 0.4], yaw: 0.5 + POSE_ANGLE_EPS * 0.5, pitch: POSE_ANGLE_EPS * 0.5 }), 198) === false);
  check("P5 yaw wrap around ±π within deadband suppresses",
    posesEquivalent(basePose({ yaw: Math.PI - 0.0005 }), basePose({ yaw: -Math.PI + 0.0005 })) === true);
  check("P6 quaternion double-cover (-q) suppresses",
    posesEquivalent(basePose({ q: [0, 0, 0, 1] }), basePose({ q: [0, 0, 0, -1] })) === true);

  // Real changes send immediately
  check("P7 position move (>1 mm) sends immediately",
    gate.shouldSend(basePose({ p: [1.01, 0, 2] }), 264) === true);
  check("P8 yaw turn (>0.003 rad) sends immediately",
    gate.shouldSend(basePose({ p: [1.01, 0, 2], yaw: 0.52 }), 330) === true);
  check("P9 pitch change sends immediately",
    gate.shouldSend(basePose({ p: [1.01, 0, 2], yaw: 0.52, pitch: 0.1 }), 396) === true);
  check("P10 clip change sends immediately",
    gate.shouldSend(basePose({ p: [1.01, 0, 2], yaw: 0.52, pitch: 0.1, clip: "walk", clipTimeSlot: "walk" }), 462) === true);
  check("P11 speed transition 0 -> tiny non-zero sends immediately",
    gate.shouldSend(basePose({ p: [1.01, 0, 2], yaw: 0.52, pitch: 0.1, clip: "walk", clipTimeSlot: "walk", speed: 0.002 }), 528) === true);
  check("P12 paused clipTime change (clipRate=0) sends immediately",
    gate.shouldSend(basePose({ p: [1.01, 0, 2], yaw: 0.52, pitch: 0.1, clip: "walk", clipTimeSlot: "walk", speed: 0.002, clipRate: 0, clipTime: 0.25 }), 594) === true
    && gate.shouldSend(basePose({ p: [1.01, 0, 2], yaw: 0.52, pitch: 0.1, clip: "walk", clipTimeSlot: "walk", speed: 0.002, clipRate: 0, clipTime: 0.40 }), 660) === true);
  check("P13 presence / voice / posture / seat / reach / held pose / future field changes send immediately",
    !posesEquivalent(basePose(), basePose({ presence: "away" }))
    && !posesEquivalent(basePose(), basePose({ mic: true }))
    && !posesEquivalent(basePose(), basePose({ wingsFolded: true }))
    && !posesEquivalent(basePose(), basePose({ bodyMode: "fly" }))
    && !posesEquivalent(basePose(), basePose({ seat: { to: "chair-1", pose: "sit", at: 0 } }))
    && !posesEquivalent(basePose(), basePose({ reach: { right: { target: "cup-1" } } }))
    && !posesEquivalent(basePose(), basePose({ pose: { head: [0, 0.2, 0, 0.98] } }))
    && !posesEquivalent(basePose(), basePose({ talkAt: false }))
    && !posesEquivalent(basePose(), basePose({ futureField: "abc" })));

  // XR pose checks
  const xrBase = { h: [0, 0, 0, 1], l: [0.2, 1.0, 0.3, 0, 0, 0, 1], r: [-0.2, 1.0, 0.3, 0, 0, 0, 1], c: [0, 0, 0, 0] };
  check("P14 XR sub-deadband hand/head jitter suppresses",
    posesEquivalent(basePose({ xr: xrBase }), basePose({ xr: { ...xrBase, l: [0.2005, 1.0, 0.3, 0, 0, 0, 1], c: [0.005, 0, 0, 0] } })) === true);
  check("P15 XR hand move (>2 mm), head turn, or curl change sends immediately",
    !posesEquivalent(basePose({ xr: xrBase }), basePose({ xr: { ...xrBase, l: [0.21, 1.0, 0.3, 0, 0, 0, 1] } }))
    && !posesEquivalent(basePose({ xr: xrBase }), basePose({ xr: { ...xrBase, h: [0, 0.05, 0, 0.9987] } }))
    && !posesEquivalent(basePose({ xr: xrBase }), basePose({ xr: { ...xrBase, c: [0.2, 0, 0, 0] } })));
}

// ---- 2. One-shot anim, keepalive, reset, and mutation safety ----
{
  const gate = createPoseIdleGate();
  const p = basePose();
  check("P16 initial send + mutation of caller pose array does not corrupt cached state",
    gate.shouldSend(p, 1000) === true && ((p.p as number[])[0] = 99, gate.shouldSend(p, 1066) === true));

  gate.reset();
  check("P17 reset() forces immediate send of identical pose",
    gate.shouldSend(basePose(), 2000) === true
    && gate.shouldSend(basePose(), 2066) === false
    && (gate.reset(), gate.shouldSend(basePose(), 2132) === true));

  check("P18 one-shot anim sends immediately, sends one clearing frame after, then stays quiet",
    gate.shouldSend(basePose({ anim: "wave" }), 2200) === true
    && gate.shouldSend(basePose({ anim: "wave" }), 2266) === true
    && gate.shouldSend(basePose(), 2332) === true
    && gate.shouldSend(basePose(), 2398) === false);

  check("P19 keepalive fires once after POSE_KEEPALIVE_MS then stays quiet again",
    gate.shouldSend(basePose(), 2332 + POSE_KEEPALIVE_MS - 1) === false
    && gate.shouldSend(basePose(), 2332 + POSE_KEEPALIVE_MS) === true
    && gate.shouldSend(basePose(), 2332 + POSE_KEEPALIVE_MS + 66) === false);
}

// ---- 3. /mcpl WorldAgent integration ----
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
  check("M2 WorldAgent movement sends immediately", sent.length === 2 && sent[1].pose.p[0] === ag.pos.x, { sent: sent.length });

  ag.sendPoseNow({ now: 3200 });
  check("M3 WorldAgent goes quiet again after stopping", sent.length === 2, { sent: sent.length });

  ag.setTalkAt(false);
  check("M4 WorldAgent talkAt toggle sends immediately", sent.length === 3 && sent[2].pose.talkAt === false, { sent: sent.length });

  ag.sendPoseNow({ force: true, now: 3300 });
  check("M5 WorldAgent force=true (syncPoseFence) always flushes", sent.length === 4, { sent: sent.length });

  ag.sendPoseNow({ now: 3300 + POSE_KEEPALIVE_MS });
  check("M6 WorldAgent keepalive fires after POSE_KEEPALIVE_MS", sent.length === 5, { sent: sent.length });

  ag.poseGate.reset();
  ag.sendPoseNow({ now: 3300 + POSE_KEEPALIVE_MS + 100 });
  check("M7 WorldAgent poseGate.reset() (reconnect/snapshot) sends immediately", sent.length === 6, { sent: sent.length });
}

// ---- 4. Browser client/lib/net.js integration ----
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
    for (let i = 1; i <= 30; i++) {
      avatar.current.time += 0.066;
      sendPose(1000 + i * 66);
    }
    check("B1 motionless browser sends once and suppresses 30 idle 15 Hz ticks even as clipTime advances",
      sent.length === 1, { sent: sent.length });

    state.pos.x = 0.25;
    sendPose(3000);
    check("B2 browser movement sends immediately", sent.length === 2 && sent[1].pose.p[0] === 0.25, { sent: sent.length });

    state.clip = "sit";
    sendPose(3070);
    check("B3 browser clip change sends immediately", sent.length === 3 && sent[2].pose.clip === "sit", { sent: sent.length });

    state.anim = "wave";
    sendPose(3140);
    check("B4 browser one-shot anim sends and clears s.anim", sent.length === 4 && sent[3].pose.anim === "wave" && state.anim === null, { sent: sent.length });

    sendPose(3210);
    sendPose(3280);
    check("B5 browser sends one clearing frame after anim, then suppresses", sent.length === 5 && sent[4].pose.anim === undefined, { sent: sent.length });

    sendPose(3210 + POSE_KEEPALIVE_MS);
    check("B6 browser keepalive fires after POSE_KEEPALIVE_MS", sent.length === 6, { sent: sent.length });

    resetPoseGate();
    sendPose(3210 + POSE_KEEPALIVE_MS + 66);
    check("B7 browser resetPoseGate() (reconnect/snapshot) sends immediately", sent.length === 7, { sent: sent.length });
  } finally {
    net.ws = prevWs;
    net.joined = prevJoined;
    resetPoseGate();
  }
}

done();
