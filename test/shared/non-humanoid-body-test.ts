// non-humanoid-body-test — Unit invariants + live Three-Cloud Acceptance Test (#14, PR #555).
//
//   bun test/shared/non-humanoid-body-test.ts
//
// Proves the Non-Humanoid Resident-Body Contract end-to-end:
//   1. BodyTagMap parsing, VRM auto-tag adapter (root != hips), duplicate singular/repeatable refusal,
//      flat unrecognised-tag warnings, and MAX_CHAINS enforcement.
//   2. Unified reach primitives (shared/body-reach.js): floating-mitten IK (`stretch: "free"`, hard cap,
//      2-axis palm + cuff orientation), weighted multi-aim FK antenna with per-joint clamps (zero stretch,
//      exact 3D worldQ), 1-joint gaze aim, and articulated multi-joint CCD IK (2-bone to N-joint chains).
//   3. Creator gesture layering (Bug 2): separate gesture AnimationMixer applies 100% weight on shared
//      joints while un-animated joints pass through the underlying base clip cleanly.
//   4. Live Three-Cloud Acceptance: uploads `test/fixtures/dumb-cloud.glb` (plus Bug 1 regression proving
//      a tagged GLB with Tripo bone names is never converted to VRM), spawns three dumb clouds
//      (rab-cloud, tycho-cloud, hesperus-cloud), verifies move, jump, occupy/vacate seat, positive creator
//      clip playback (`puff`), missing-clip honesty, unknown-limb refusal, relay reach-limb stripping, and
//      mutual IK-mitten + FK-antenna reaches flowing through real consent gates and touch events.

import * as THREE from "three";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { glbJson } from "../../shared/rig.js";
import { bodyTagsFromGltf, advertisedReachNames } from "../../shared/body-tags.js";
import { solveAimChain, solvePositionIK } from "../../shared/body-reach.js";
import { contactsFromGltf, gltfMeshBox } from "../../shared/contact.js";
import { qRotate } from "../../shared/rot.js";
import { suite } from "../gate/suite.ts";
import { createTestWorlds, scratchState, startServer } from "../harness/harness.ts";
import { tryUntil } from "../gate/wait.ts";
import { WorldAgent } from "../../mcpl/agent.ts";
import { ReachBody } from "../../mcpl/physics.ts";
import { handleTool, type ToolCtx } from "../../mcpl/tools.ts";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const CLOUD_GLB_PATH = join(ROOT, "test/fixtures/dumb-cloud.glb");
const CLOUD_SINGLE_PATH = join(ROOT, "test/fixtures/dumb-cloud-single.glb");

const S = suite("non-humanoid-body");
const check = S.check;

function makeGlbFromJson(obj: unknown): Uint8Array {
  const raw = new TextEncoder().encode(JSON.stringify(obj));
  const pad = (4 - (raw.byteLength % 4)) % 4;
  const out = new Uint8Array(20 + raw.byteLength + pad);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, 0x46546c67, true);
  dv.setUint32(4, 2, true);
  dv.setUint32(8, out.byteLength, true);
  dv.setUint32(12, raw.byteLength + pad, true);
  dv.setUint32(16, 0x4e4f534a, true);
  out.set(raw, 20);
  for (let i = 0; i < pad; i++) out[20 + raw.byteLength + i] = 0x20;
  return out;
}

// ============================================================ 1. Dumb Cloud Fixtures & BodyTagMap
{
  const cloudJson = glbJson(readFileSync(CLOUD_GLB_PATH));
  check("dumb-cloud.glb has zero VRM extensions and includes creator clip PuffBounce",
    cloudJson.extensions === undefined && cloudJson.animations?.some((a: any) => a.name === "PuffBounce"));

  const bt = bodyTagsFromGltf(cloudJson);
  check("dumb-cloud.glb parses into BodyTagMap with root/head/gaze/seat/nameplate tags and puff clip slot",
    bt.ok === true && bt.fromVrm === false && bt.warnings.length === 0
    && bt.tags.root === "CloudRoot" && bt.tags.head === "CloudHead"
    && bt.tags.gaze === "CloudHead" && bt.tags.seat === "CloudRoot" && bt.tags.nameplate === "NameplateAnchor"
    && bt.clips.puff === "PuffBounce",
    bt);

  const reachNames = advertisedReachNames(bt).sort();
  check("dumb-cloud.glb advertises antenna (aim) and mitten_l/mitten_r (floating ik, cap 2.0m)",
    JSON.stringify(reachNames) === JSON.stringify(["antenna", "mitten_l", "mitten_r"])
    && bt.chains.antenna?.mode === "aim" && bt.chains.antenna?.stretch === 1.0 && bt.chains.antenna?.nodes.length === 3
    && bt.chains.mitten_l?.mode === "ik" && bt.chains.mitten_l?.floating === true
    && bt.chains.mitten_l?.stretch === "free" && bt.chains.mitten_l?.maxExtendM === 2.0,
    bt.chains);

  const contacts = contactsFromGltf(cloudJson);
  check("dumb-cloud.glb declares cloud_top (social), core (intimate), and no forged humanoid hand_l",
    contacts.cloud_top?.tier === "social" && contacts.core?.tier === "intimate" && contacts.hand_l === undefined,
    Object.keys(contacts));

  const box = gltfMeshBox(cloudJson);
  check("dumb-cloud.glb computes sane bounds height (> 1.4m)",
    !!box && box.max[1] > 1.4 && box.max[1] < 2.2, box);

  const singleJson = glbJson(readFileSync(CLOUD_SINGLE_PATH));
  const sbt = bodyTagsFromGltf(singleJson);
  check("dumb-cloud-single.glb advertises only a single reach:antenna effector and zero clips",
    sbt.ok === true && JSON.stringify(advertisedReachNames(sbt)) === JSON.stringify(["antenna"])
    && (singleJson.animations ?? []).length === 0,
    advertisedReachNames(sbt));
}

// ============================================================ 2. VRM 1.0 Auto-Tag Adapter & Cardinality Refusals
{
  const fakeVrm = {
    asset: { version: "2.0" },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [
      { name: "AvatarSceneRoot", children: [1] },
      { name: "HipsBone", children: [2, 3, 6] },
      { name: "HeadBone" },
      { name: "LeftUpperArm", children: [4] },
      { name: "LeftLowerArm", children: [5] },
      { name: "LeftHand" },
      { name: "LeftFoot" },
    ],
    extensions: {
      VRMC_vrm: {
        specVersion: "1.0",
        humanoid: {
          humanBones: {
            hips: { node: 1 }, head: { node: 2 },
            leftUpperArm: { node: 3 }, leftLowerArm: { node: 4 }, leftHand: { node: 5 }, leftFoot: { node: 6 },
          },
        },
      },
    },
  };
  const bt = bodyTagsFromGltf(fakeVrm);
  check("VRM 1.0 auto-tag adapter maps scene root -> root (never hips) and populates pelvis/seat/head/feet/chains",
    bt.ok === true && bt.fromVrm === true
    && bt.tags.root === "AvatarSceneRoot" && bt.tags.pelvis === "HipsBone" && bt.tags.seat === "HipsBone"
    && bt.tags.head === "HeadBone" && bt.tags.gaze === "HeadBone" && bt.feet.left === "LeftFoot"
    && JSON.stringify(bt.chains.leftHand?.nodes) === JSON.stringify(["LeftUpperArm", "LeftLowerArm", "LeftHand"]),
    bt);

  const dupHead = bodyTagsFromGltf({
    asset: { version: "2.0" },
    nodes: [
      { name: "HeadA", extras: { eidoverse: { tags: ["head"] } } },
      { name: "HeadB", extras: { eidoverse: { tags: ["head"] } } },
    ],
  });
  check("duplicate singular tag refuses loudly naming both nodes",
    dupHead.ok === false && dupHead.error.includes("HeadA") && dupHead.error.includes("HeadB"), dupHead);

  const dupReach = bodyTagsFromGltf({
    asset: { version: "2.0" },
    nodes: [
      { name: "Claw1", extras: { eidoverse: { tags: ["reach:claw"] } } },
      { name: "Claw2", extras: { eidoverse: { tags: ["reach:claw"] } } },
    ],
  });
  check("duplicate repeatable reach:* tag refuses loudly naming both nodes",
    dupReach.ok === false && dupReach.error.includes("Claw1") && dupReach.error.includes("Claw2"), dupReach);

  const unrec = bodyTagsFromGltf({
    asset: { version: "2.0" },
    nodes: [{ name: "MyNoggin", extras: { eidoverse: { tags: ["headd"] } } }],
  });
  check("unrecognised tag emits flat warning naming tag and node",
    unrec.ok === true && unrec.warnings.some((w: string) => w.includes("headd") && w.includes("MyNoggin")), unrec);

  const dupSameName = bodyTagsFromGltf({
    asset: { version: "2.0" },
    nodes: [
      { name: "Head", extras: { eidoverse: { tags: ["head"] } } },
      { name: "Head", extras: { eidoverse: { tags: ["head"] } } },
    ],
  });
  check("two distinct nodes sharing the same name both tagged head refuse loudly",
    dupSameName.ok === false && dupSameName.error.includes("duplicate singular tag"), dupSameName);

  // Real mcpl/physics.ts ReachBody solving Blender-named `Mitten.L` AND an unnamed tagged node by glTF index (Hesperus #2)
  const blenderJson = {
    asset: {
      version: "2.0",
      extras: {
        eidoverse: {
          body: {
            chains: {
              mitten_l: { nodes: ["MittenAnchor", "Mitten.L"], mode: "ik", floating: true, stretch: "free", maxExtendM: 2.0 },
            },
          },
          contacts: {
            mitten_dot: { node: "Mitten.L", offset: [0, 0, 0.05], normal: [0, 0, 1], tier: "social" },
          },
        },
      },
    },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [
      { name: "CloudRoot", children: [1, 3], extras: { eidoverse: { tags: ["root"] } } },
      { name: "MittenAnchor", translation: [-0.4, 1.0, 0], children: [2] },
      { name: "Mitten.L", translation: [-0.1, 0, 0], extras: { eidoverse: { tags: ["reach:mitten_l"] } } },
      { translation: [0, 1.5, 0], extras: { eidoverse: { tags: ["head", "reach:unnamed_tip"], reach: { mode: "ik", floating: true, stretch: "free", maxExtendM: 2.0 } } } },
    ],
  };
  const rb = await ReachBody.fromSkeleton({}, null, blenderJson);
  const rbMitten = rb?.solve("mitten_l", [-1.2, 1.0, 0]);
  const rbUnnamed = rb?.solve("unnamed_tip", [0, 2.0, 0.4]);
  check("headless ReachBody solves reaches on both Blender Mitten.L and an unnamed tagged node by glTF index",
    !!rb && rbMitten?.ok === true && rbMitten.gap === 0 && rbUnnamed?.ok === true && rbUnnamed.gap === 0,
    { rbMitten, rbUnnamed });

  const manyNodes = Array.from({ length: 18 }, (_, i) => ({
    name: `N${i}`,
    extras: { eidoverse: { tags: [`reach:arm_${i}`] } },
  }));
  const overChains = bodyTagsFromGltf({ asset: { version: "2.0" }, nodes: manyNodes });
  check("per-node reach:* declarations exceeding MAX_CHAINS (16) refuse loudly",
    overChains.ok === false && overChains.error.includes("maximum of 16 reach chains"), overChains);
}

// ============================================================ 3. Unified Reach & Two-Mixer Gesture Layering
{
  const mitJoints = [
    { name: "MittenL_Anchor", pos: [-0.42, 0.96, 0.06] },
    { name: "MittenL", pos: [-0.60, 1.00, 0.14] },
  ];
  const mitHit = solvePositionIK({
    joints: mitJoints,
    target: [-1.42, 1.42, 0.06],
    floating: true,
    stretch: "free",
    maxExtendM: 2.0,
    contactNormal: [0, 0, 1],
    contactForward: [0, 1, 0],
    targetNormal: [0, 1, 0],
  });
  const rotatedPalm = qRotate(mitHit.joints[0]!.q, [0, 0, 1]);
  const rotatedCuff = qRotate(mitHit.joints[0]!.q, [0, -1, 0]);
  check("floating mitten IK arrives (0mm gap), presses palm down (-Y), and points cream cuff back toward cloud (+X)",
    mitHit.ok === true && mitHit.mode === "ik" && mitHit.floating === true && mitHit.reached === true && mitHit.gap === 0
    && rotatedPalm[1]! < -0.99 && rotatedCuff[0]! > 0.90,
    { gap: mitHit.gap, rotatedPalm, rotatedCuff });

  const mitFar = solvePositionIK({
    joints: mitJoints,
    target: [-0.42, 0.96, 5.06],
    floating: true,
    stretch: "free",
    maxExtendM: 2.0,
  });
  const mitHardCap = solvePositionIK({
    joints: mitJoints,
    target: [-0.42, 0.96, 10.06],
    floating: true,
    stretch: "free",
    maxExtendM: 99,
  });
  check("floating mitten respects maxExtendM (2.0m) and engine hard cap MAX_REACH_EXTEND_M (3.0m)",
    mitFar.ok === true && mitFar.reached === false && Math.abs(mitFar.gap - 3.0) < 0.02
    && mitHardCap.ok === true && Math.abs(mitHardCap.tip[2] - 3.06) < 0.01,
    { mitFar, mitHardCap });

  // Articulated multi-joint CCD IK (2-bone arm, 5-joint tentacle, bend limits, unreachable target, collinear fold-back)
  const armJoints = [
    { name: "Shoulder", pos: [0, 1.0, 0] },
    { name: "Elbow", pos: [0, 0.7, 0] },
    { name: "Wrist", pos: [0, 0.4, 0] },
  ];
  const armHit = solvePositionIK({ joints: armJoints, target: [0.35, 0.75, 0.15], stretch: 1.0, maxBendDeg: 140 });
  const segLen = (a: number[], b: number[]) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
  const armLengthsOk = armHit.ok && Math.abs(segLen(armHit.joints[0].worldPos, armHit.joints[1].worldPos) - 0.3) < 1e-5
    && Math.abs(segLen(armHit.joints[1].worldPos, armHit.joints[2].worldPos) - 0.3) < 1e-5;
  check("articulated 2-bone non-humanoid IK reaches an in-range target with exact segment lengths and zero stretch",
    armHit.ok === true && armHit.mode === "ik" && armHit.floating === false && armHit.stretched === 1.0
    && armHit.reached === true && armHit.gap <= 0.01 && armLengthsOk,
    { gap: armHit.gap, bound: armHit.bound, armLengthsOk });

  const tentacleJoints = Array.from({ length: 5 }, (_, i) => ({ name: `Tent_${i}`, pos: [0, 1.0 + i * 0.2, 0] }));
  const tentHit = solvePositionIK({ joints: tentacleJoints, target: [0.45, 1.35, 0.25], stretch: 1.0, maxBendDeg: 90 });
  const tentSegsOk = tentHit.ok && [0, 1, 2, 3].every((i) => Math.abs(segLen(tentHit.joints[i].worldPos, tentHit.joints[i + 1].worldPos) - 0.2) < 1e-5);
  const tentFar = solvePositionIK({ joints: tentacleJoints, target: [0, 3.0, 0], stretch: 1.0, maxBendDeg: 90 });
  const tentStiff = solvePositionIK({ joints: tentacleJoints, target: [0.5, 1.0, 0], stretch: 1.0, maxBendDeg: 10 });
  const tentFold = solvePositionIK({ joints: armJoints, target: [0, 0.8, 0], stretch: 1.0, maxBendDeg: 160 });
  check("articulated N-joint IK solves a 5-joint tentacle, preserves bone lengths, handles collinear fold-back, and reports reach/joint-limit bounds",
    tentHit.ok && tentHit.reached && tentHit.gap <= 0.01 && tentSegsOk
    && tentFar.ok && !tentFar.reached && tentFar.bound.includes("reach") && Math.abs(tentFar.gap - 1.2) < 0.02
    && tentStiff.ok && !tentStiff.reached && tentStiff.bound.includes("joint-limit")
    && tentFold.ok && tentFold.reached && tentFold.gap <= 0.01,
    { tentHit: { gap: tentHit.gap, segs: tentSegsOk }, tentFar: { gap: tentFar.gap, bound: tentFar.bound }, tentStiff: { gap: tentStiff.gap, bound: tentStiff.bound }, tentFold: { gap: tentFold.gap, bound: tentFold.bound } });

  // End-to-end Three.js bone hierarchy check (mirrors avatar.js worldQ * baseRootQ application with non-identity rest poses)
  {
    const THREE = await import("../../client/node_modules/three/build/three.module.js");
    const root = new THREE.Group();
    const s = new THREE.Object3D(); s.name = "S"; s.position.set(0, 1.0, 0); s.rotation.set(0.2, 0.3, -0.1);
    const e = new THREE.Object3D(); e.name = "E"; e.position.set(0, -0.35, 0); e.rotation.set(-0.15, 0.1, 0.2);
    const w = new THREE.Object3D(); w.name = "W"; w.position.set(0, -0.35, 0);
    root.add(s); s.add(e); e.add(w); root.updateMatrixWorld(true);
    const nodes = [s, e, w];
    const baseQs = new Map(nodes.map((n) => [n, n.getWorldQuaternion(new THREE.Quaternion())]));
    const js = nodes.map((n) => ({ name: n.name, pos: n.getWorldPosition(new THREE.Vector3()).toArray() }));
    const tgt = [0.32, 0.72, 0.22];
    const out = solvePositionIK({ joints: js, target: tgt, stretch: 1.0, maxBendDeg: 140 });
    for (const sj of out.joints) {
      const n = nodes.find((x) => x.name === sj.name)!;
      const wantQ = new THREE.Quaternion(...sj.worldQ).multiply(baseQs.get(n)!);
      n.parent!.updateMatrixWorld(true);
      const pQ = n.parent!.getWorldQuaternion(new THREE.Quaternion());
      n.quaternion.copy(pQ.invert().multiply(wantQ).normalize());
      n.updateMatrixWorld(true);
    }
    const tipNow = w.getWorldPosition(new THREE.Vector3()).toArray();
    const err = segLen(tipNow, tgt);
    check("articulated IK worldQ rotates a real Three.js bone hierarchy (with non-identity rest poses) onto the target",
      out.ok && out.reached && err <= 0.01, { err, tipNow, tgt });
  }

  // Warm-start continuity: a 6-joint tentacle tracking a moving target with `start` remembers last frame's bend with 0 flips
  {
    const six = Array.from({ length: 6 }, (_, i) => ({ name: `T${i}`, pos: [0, 1.0 + i * 0.16, 0] }));
    let start: number[][] | null = null;
    let maxJumpDeg = 0;
    const qDeg = (a: number[], b: number[]) => 2 * Math.acos(Math.min(1, Math.abs(a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3]))) * (180 / Math.PI);
    for (let k = 0; k < 60; k++) {
      const th = (k / 59) * Math.PI * 1.2;
      const tgt = [0.35 * Math.cos(th), 1.32 + 0.18 * Math.sin(th * 2), 0.35 * Math.sin(th)];
      const res = solvePositionIK({ joints: six, target: tgt, stretch: 1.0, maxBendDeg: 140, start });
      if (start && res.ok) {
        for (let i = 0; i < 5; i++) maxJumpDeg = Math.max(maxJumpDeg, qDeg(start[i], res.joints[i].q));
      }
      start = res.ok ? res.joints.map((j) => j.q) : null;
    }
    check("warm-starting articulated IK from last frame's bend eliminates joint flips on a moving target (6 joints, 60 steps)",
      maxJumpDeg < 15, { maxJumpDeg: +maxJumpDeg.toFixed(2) });
  }

  const antJoints = [
    { name: "Antenna_1", pos: [0, 1.43, 0] },
    { name: "Antenna_2", pos: [0, 1.56, 0] },
    { name: "Antenna_Tip", pos: [0, 1.69, 0] },
  ];
  const antNear = solveAimChain({
    joints: antJoints,
    target: [0.18, 1.58, 0.28],
    weights: [0.2, 0.35, 0.45],
    maxBendDeg: [35, 45, 55],
  });
  const antFar = solveAimChain({
    joints: antJoints,
    target: [0, -2.0, 0.2],
    weights: [0.2, 0.35, 0.45],
    maxBendDeg: [35, 45, 55],
  });
  const gaze1 = solveAimChain({
    joints: [{ name: "CloudHead", pos: [0, 1.0, 0] }],
    target: [0, 1.0, -5],
    maxBendDeg: 60,
    tipOffset: [0, 0, 1],
  });
  check("Multi-Aim FK bends in 3D with zero stretch, emits worldQ, and 1-joint aim clamps gaze behind head",
    antNear.ok === true && antNear.mode === "aim" && antNear.stretched === 1.0 && antNear.tip[2] > 0.12
    && antNear.joints[2]?.worldQ?.length === 4
    && antFar.ok === true && antFar.bound.includes("aim-angle")
    && gaze1.ok === true && gaze1.bound.includes("aim-angle"),
    { antNear, antFar, gaze1 });

  // Two-mixer gesture layering check (Bug 2): higher gesture layer wins 100% on shared joints while
  // un-animated joints pass through the base state clip untouched, and stopping returns to base immediately.
  const root = new THREE.Group();
  const bodyNode = new THREE.Object3D(); bodyNode.name = "CloudBody"; root.add(bodyNode);
  const antNode = new THREE.Object3D(); antNode.name = "Antenna_1"; root.add(antNode);
  const baseClip = new THREE.AnimationClip("IdleBase", 1.0, [
    new THREE.VectorKeyframeTrack("CloudBody.position", [0, 1], [0, 0.10, 0, 0, 0.10, 0]),
    new THREE.VectorKeyframeTrack("Antenna_1.position", [0, 1], [0, 1.50, 0, 0, 1.50, 0]),
  ]);
  const gestureClip = new THREE.AnimationClip("PuffBounce", 0.4, [
    new THREE.VectorKeyframeTrack("CloudBody.position", [0, 0.2, 0.4], [0, 0, 0, 0, 0.22, 0, 0, 0, 0]),
  ]);
  const baseMixer = new THREE.AnimationMixer(root);
  const gestureMixer = new THREE.AnimationMixer(root);
  baseMixer.clipAction(baseClip).play();
  const gAct = gestureMixer.clipAction(gestureClip);
  gAct.setLoop(THREE.LoopOnce, 1);
  gAct.play();
  baseMixer.update(0.2);
  gestureMixer.update(0.2);
  const sharedDuring = bodyNode.position.y;
  const passthroughDuring = antNode.position.y;
  gAct.stop();
  gestureMixer.stopAllAction();
  for (const b of (baseMixer as any)._bindings ?? []) {
    if (b.useCount > 0) b.binding.setValue(b.buffer, 0);
  }
  baseMixer.update(0.1);
  const sharedAfter = bodyNode.position.y;
  check("dedicated gesture mixer plays at full strength (0.22, not 50/50 blend), preserves base pass-through, and hands back on stop",
    Math.abs(sharedDuring - 0.22) < 1e-4 && Math.abs(passthroughDuring - 1.50) < 1e-4 && Math.abs(sharedAfter - 0.10) < 1e-4,
    { sharedDuring, passthroughDuring, sharedAfter });
}

// ============================================================ 4. Live Three-Cloud Acceptance Test
{
  const scratch = mkdtempSync(join(tmpdir(), "eido-3clouds-"));
  createTestWorlds(scratch, ["commons"]);
  const JOIN = "three-clouds-join-token";
  let srv: Awaited<ReturnType<typeof startServer>> | null = null;
  const agents: WorldAgent[] = [];

  const makeCtx = (ag: WorldAgent): ToolCtx => ({
    agent: ag,
    attached: () => ag.joined,
    canPush: () => false,
    heldActivity: [],
    cursor: { caughtUpTo: null },
  });

  try {
    srv = await startServer({
      ...process.env,
      ...scratchState(),
      EIDOVERSE_DIR: scratch, // zero -extras / zero idle.vrma on disk: non-humanoid bodies must never fetch humanoid VRMA!
      JOIN_TOKEN: JOIN,
      WORLDS_DIR: scratch,
      SKIP_OPT_SWEEP: "1",
      TRUST_NAMES: "1",
    }, scratch, { ms: 20_000, tag: "three-clouds" });
    if (srv.dead) throw new Error("world server failed to start");
    const httpBase = `http://127.0.0.1:${srv.port}`;
    const wsUrl = `ws://127.0.0.1:${srv.port}/ws`;

    // Upload dumb-cloud.glb -> stored as .glb, listed in /avatars with bounds-derived height
    const up = await fetch(`${httpBase}/upload?as=avatar&name=dumb_cloud`, {
      method: "POST",
      headers: { authorization: `Bearer ${JOIN}`, "content-type": "application/octet-stream" },
      body: readFileSync(CLOUD_GLB_PATH),
    });
    const upJson = up.status === 200 ? await up.json() as { name: string; path: string } : null;
    const roster = await (await fetch(`${httpBase}/avatars`, { headers: { authorization: `Bearer ${JOIN}` } })).json() as any[];
    const cloudEntry = roster.find((e) => e.name === "dumb_cloud");
    check("upload dumb-cloud.glb stores .glb on avatar roster with bounds-derived height > 1.3m",
      up.status === 200 && upJson?.path === "eidoverse/assets/vrms/dumb_cloud.glb" && cloudEntry?.height > 1.3,
      { status: up.status, upJson, cloudEntry });

    // Bug 1 regression (§5.5): a tagged native GLB that happens to contain Tripo bone names stays .glb (never converted!)
    const taggedTripoNamesGlb = makeGlbFromJson({
      asset: { version: "2.0", extras: { eidoverse: { body: { tags: { root: "Hip" } } } } },
      nodes: [
        { name: "Hip", extras: { eidoverse: { tags: ["root"] } } },
        { name: "L_Thigh" },
        { name: "L_Upperarm" },
      ],
    });
    const tripoSkipUp = await fetch(`${httpBase}/upload?as=avatar&name=tagged_quadruped`, {
      method: "POST",
      headers: { authorization: `Bearer ${JOIN}`, "content-type": "application/octet-stream" },
      body: taggedTripoNamesGlb,
    });
    const tripoSkipJson = tripoSkipUp.status === 200 ? await tripoSkipUp.json() as { path: string } : null;
    check("Bug 1 (§5.5): tagged native GLB with Hip/L_Thigh/L_Upperarm skips Tripo conversion and stores as .glb",
      tripoSkipUp.status === 200 && tripoSkipJson?.path === "eidoverse/assets/vrms/tagged_quadruped.glb",
      { status: tripoSkipUp.status, tripoSkipJson });

    // Upload admission refuses duplicate singular tag GLB (400 naming both nodes)
    const badGlb = makeGlbFromJson({
      asset: { version: "2.0" },
      nodes: [
        { name: "HeadOne", extras: { eidoverse: { tags: ["head"] } } },
        { name: "HeadTwo", extras: { eidoverse: { tags: ["head"] } } },
      ],
    });
    const badUp = await fetch(`${httpBase}/upload?as=avatar&name=bad_cloud`, {
      method: "POST",
      headers: { authorization: `Bearer ${JOIN}`, "content-type": "application/octet-stream" },
      body: badGlb,
    });
    const badMsg = await badUp.text();
    check("upload admission refuses duplicate singular tag GLB (400 naming both nodes)",
      badUp.status === 400 && badMsg.includes("HeadOne") && badMsg.includes("HeadTwo"),
      { status: badUp.status, badMsg });

    // Spawn THREE dumb clouds: Rab, Tycho, Hesperus!
    const prevTok = process.env.WORLD_TOKEN;
    process.env.WORLD_TOKEN = JOIN;
    try {
      const spawnCloud = async (name: string) => {
        const ag = new WorldAgent({ url: wsUrl, world: "commons", name, avatar: upJson!.path });
        agents.push(ag);
        await ag.connect();
        return ag;
      };
      const rab = await spawnCloud("rab-cloud");
      const tycho = await spawnCloud("tycho-cloud");
      const hesperus = await spawnCloud("hesperus-cloud");

      const mRab = await handleTool(makeCtx(rab), "move", { to: [0, 0, 0] });
      const mTy = await handleTool(makeCtx(tycho), "move", { to: [0, 0, 1.1] });
      const mHesp = await handleTool(makeCtx(hesperus), "move", { to: [0.95, 0, 0.55] });
      const sawEachOther = await tryUntil("all three clouds observe each other's positions", () =>
        tycho.people.has("rab-cloud") && hesperus.people.has("tycho-cloud") && rab.people.has("tycho-cloud"),
      { ms: 4000, step: 40 });
      check("three dumb clouds (rab, tycho, hesperus) join, move into triangle, and observe each other",
        !mRab.isError && !mTy.isError && !mHesp.isError && !!sawEachOther);

      // Positive creator clip (`puff`), missing gesture (`wave`), and missing locomotion (`jump`, `walk`)
      const puffRes = await handleTool(makeCtx(tycho), "anim", { name: "puff" });
      const waveRes = await handleTool(makeCtx(tycho), "anim", { name: "wave" });
      const wavePayload = JSON.parse(waveRes.content[0]!.text);
      const jumpRes = await handleTool(makeCtx(tycho), "anim", { name: "jump" });
      const jumpPayload = JSON.parse(jumpRes.content[0]!.text);
      check("creator clip puff plays positively, missing gesture wave refuses listing puff, and jump reports clip:none",
        !puffRes.isError && puffRes.content[0]!.text.includes('"playing":"puff"')
        && waveRes.isError === true && wavePayload.code === "unsupported" && wavePayload.available.includes("puff")
        && !jumpRes.isError && jumpPayload.ok === true && jumpPayload.applied === false && jumpPayload.clip === "none",
        { puff: puffRes.content[0]?.text, wavePayload, jumpPayload });

      // Rab's acceptance: sit/occupy on a real seat + vacate cleanly on a non-humanoid cloud
      const mkBench = await handleTool(makeCtx(rab), "act", {
        verb: "batch",
        args: {
          requests: [
            { verb: "create", args: { id: "$bench", components: { label: "cloud-bench", transform: { pos: [0, 0, -0.8], yaw: 0 } } } },
            { verb: "create", args: { components: { parent: { to: "$bench" }, transform: { pos: [0, 0.45, 0], yaw: 0 }, socket: { name: "seat" }, station: { action: "sit" } } } },
          ],
        },
      });
      const mkBenchJson = JSON.parse(mkBench.content[0]!.text);
      const benchId = mkBenchJson.refs?.[0]?.id ?? "cloud-bench";
      const seatId = mkBenchJson.refs?.[1]?.id ?? benchId;
      const occRes = await handleTool(makeCtx(rab), "occupy", { to: benchId, action: "sit" });
      const seatedOk = !occRes.isError && (rab.myOccupancy?.to === benchId || rab.myOccupancy?.to === seatId);
      const vacRes = await handleTool(makeCtx(rab), "vacate", {});
      check("cloud sits/occupies a seat socket cleanly and vacates back to standing",
        !mkBench.isError && seatedOk && !vacRes.isError && !rab.myOccupancy,
        { benchId, seatId, occ: occRes.content[0]?.text, occState: rab.myOccupancy, vac: vacRes.content[0]?.text });

      // Calling humanoid rightHand on a cloud refuses cleanly naming advertised reach tags
      const wrongLimb = await handleTool(makeCtx(tycho), "reach", { limb: "rightHand", who: "rab-cloud", point: "cloud_top" });
      check("calling humanoid rightHand on a cloud refuses cleanly naming mitten_l and antenna",
        wrongLimb.isError === true && wrongLimb.content[0]!.text.includes("mitten_l") && wrongLimb.content[0]!.text.includes("antenna"),
        wrongLimb.content[0]?.text);

      // Consent gate: mitten_l reach toward rab-cloud BEFORE consent -> REFUSED
      const refusedReach = await handleTool(makeCtx(tycho), "reach", { limb: "mitten_l", who: "rab-cloud", point: "antenna_tip" });
      check("non-humanoid floating mitten_l reach before consent is refused by real reachgate",
        refusedReach.isError === true && refusedReach.content[0]!.text.includes("consent refused"),
        refusedReach.content[0]?.text);

      // Open touch consent -> verify relay strips unadvertised limb (`rightHand`) while admitting `mitten_l` & `antenna`
      const cRab = await handleTool(makeCtx(rab), "act", { verb: "consent", args: { touch: true } });
      const cTy = await handleTool(makeCtx(tycho), "act", { verb: "consent", args: { touch: true } });
      rab.takePings();
      tycho.takePings();

      // Inject raw pose with unadvertised limb "rightHand" from cloud -> server reachgate must strip it!
      (tycho as any).ws?.send(JSON.stringify({
        type: "pose",
        pos: [0, 0, 1.1],
        yaw: 0,
        reach: { rightHand: { t: { who: "rab-cloud", point: "cloud_top" } } },
      }));
      const mittenReach = await handleTool(makeCtx(tycho), "reach", { limb: "mitten_l", who: "rab-cloud", point: "cloud_top" });
      const antReach = await handleTool(makeCtx(hesperus), "reach", { limb: "antenna", who: "tycho-cloud", point: "cloud_top" });
      check("after consent opens, Tycho's IK mitten_l arrives on Rab's cloud_top and Hesperus's FK antenna aims at Tycho",
        !cRab.isError && !cTy.isError && !mittenReach.isError && mittenReach.content[0]!.text.includes("endpoint gap")
        && !antReach.isError && antReach.content[0]!.text.includes("antenna"),
        { mitten: mittenReach.content[0]?.text, antenna: antReach.content[0]?.text });

      const rabSeen: any[] = [];
      const tychoSeen: any[] = [];
      const heardBoth = await tryUntil("both clouds hear incoming non-humanoid reaches", () => {
        rabSeen.push(...rab.takePings());
        tychoSeen.push(...tycho.takePings());
        const rOk = rabSeen.some((p) => (p.kind === "touch" || p.kind === "reach") && (p.text ?? "").includes("mitten_l"));
        const tOk = tychoSeen.some((p) => (p.kind === "touch" || p.kind === "reach") && (p.text ?? "").includes("antenna"));
        return rOk && tOk;
      }, { ms: 4000, step: 40 });
      const bs = await handleTool(makeCtx(rab), "body_state", { detail: "contacts" });
      const bsJson = JSON.parse(bs.content[0]!.text);
      const forgedLeaked = rabSeen.some((p) => (p.text ?? "").includes("rightHand"))
        || bsJson.incoming?.some((inc: any) => inc.limb === "rightHand");
      check("clouds hear live reach/touch events (mitten_l & antenna), body_state reports mitten_l, and relay stripped forged rightHand",
        !!heardBoth && !bs.isError && bsJson.ok === true && !forgedLeaked
        && bsJson.incoming?.some((inc: any) => inc.from === "tycho-cloud" && inc.limb === "mitten_l"),
        { heardBoth, forgedLeaked, incoming: bsJson.incoming });
    } finally {
      if (prevTok === undefined) delete process.env.WORLD_TOKEN; else process.env.WORLD_TOKEN = prevTok;
    }
  } finally {
    for (const ag of agents) { try { ag.close(); } catch {} }
    try { await srv?.close?.(); } catch {}
    try { srv?.proc?.kill?.("SIGKILL"); } catch {}
    try { rmSync(scratch, { recursive: true, force: true }); } catch {}
  }
}

S.done();
