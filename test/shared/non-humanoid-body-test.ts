// non-humanoid-body-test — Unit invariants + live Three-Cloud Acceptance Test (#14, PR #555).
//
//   bun test/shared/non-humanoid-body-test.ts
//
// Proves the Non-Humanoid Resident-Body Contract end-to-end:
//   1. BodyTagMap parsing, VRM auto-tag adapter (root != hips), duplicate singular/repeatable refusal,
//      reserved-tag typo warnings, MAX_CHAINS/MAX_CLIPS enforcement, and SHA-256 digest-bound sidecar conflict refusal.
//   2. Unified reach & gaze primitives (shared/bodyreach.js): floating-mitten IK with `stretch: "free"`,
//      hard metre cap, and 2-axis palm + cuff-toward-cloud orientation; unstretched `stretch: 1.0` vs
//      creator-declared stretchy articulated IK; weighted multi-aim FK antenna with per-joint clamps
//      (zero stretch, exact 3D worldQ); and clamped gaze.
//   3. Strict bodydrag target validation (refuses typos instead of silently dragging `root`).
//   4. Live Three-Cloud Acceptance: uploads `test/fixtures/dumb-cloud.glb`, spawns three dumb clouds
//      (rab-cloud, tycho-cloud, hesperus-cloud) in a real world server, verifies move, missing-clip
//      honesty (gesture error vs locomotion `clip: "none"`), unknown-limb refusal, and mutual IK-mitten +
//      FK-antenna reaches flowing through real consent gates and touch events.

import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { glbJson } from "../../shared/rig.js";
import { bodyTagsFromGltf, advertisedReachNames, validateDragTarget, gltfMeshBounds } from "../../shared/bodytags.js";
import { solveAimChain, solvePositionIK, solveTaggedChain, solveGazeAim } from "../../shared/bodyreach.js";
import { contactsFromGltf } from "../../shared/contact.js";
import { suite } from "../gate/suite.ts";
import { foundWorlds, scratchState, startServer } from "../harness/harness.ts";
import { tryUntil } from "../gate/wait.ts";
import { WorldAgent } from "../../mcpl/agent.ts";
import { handleTool, type ToolCtx } from "../../mcpl/tools.ts";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const CLOUD_GLB_PATH = join(ROOT, "test/fixtures/dumb-cloud.glb");
const CLOUD_SINGLE_PATH = join(ROOT, "test/fixtures/dumb-cloud-single.glb");

const S = suite("non-humanoid-body");
const check = S.check;

const qApply = (q: number[], v: number[]) => {
  const [qx, qy, qz, qw] = q;
  const [vx, vy, vz] = v;
  const tx = 2 * (qy * vz - qz * vy);
  const ty = 2 * (qz * vx - qx * vz);
  const tz = 2 * (qx * vy - qy * vx);
  return [
    vx + qw * tx + (qy * tz - qz * ty),
    vy + qw * ty + (qz * tx - qx * tz),
    vz + qw * tz + (qx * ty - qy * tx),
  ];
};

// ============================================================ 1. Dumb Cloud Fixtures & BodyTagMap
{
  const cloudBytes = readFileSync(CLOUD_GLB_PATH);
  const cloudJson = glbJson(cloudBytes);
  check("dumb-cloud.glb has zero VRM extensions, zero humanBones, and zero animation clips",
    cloudJson.extensions === undefined && (cloudJson.animations ?? []).length === 0);

  const bt = bodyTagsFromGltf(cloudJson);
  check("dumb-cloud.glb parses cleanly into BodyTagMap with root/head/gaze/seat/nameplate tags",
    bt.ok === true && bt.fromVrm === false && bt.warnings.length === 0
    && bt.tags.root === "CloudRoot" && bt.tags.head === "CloudHead"
    && bt.tags.gaze === "CloudHead" && bt.tags.seat === "CloudRoot" && bt.tags.nameplate === "NameplateAnchor",
    bt);

  const reachNames = advertisedReachNames(bt).sort();
  check("dumb-cloud.glb advertises antenna (aim, stretch 1.0) and mitten_l/mitten_r (ik, floating, stretch free, cap 2.0m)",
    JSON.stringify(reachNames) === JSON.stringify(["antenna", "mitten_l", "mitten_r"])
    && bt.chains.antenna?.mode === "aim" && bt.chains.antenna?.stretch === 1.0 && bt.chains.antenna?.nodes.length === 3
    && bt.chains.mitten_l?.mode === "ik" && bt.chains.mitten_l?.floating === true
    && bt.chains.mitten_l?.stretch === "free" && bt.chains.mitten_l?.maxExtendM === 2.0
    && bt.chains.mitten_r?.mode === "ik" && bt.chains.mitten_r?.stretch === "free",
    bt.chains);

  const contacts = contactsFromGltf(cloudJson);
  check("dumb-cloud.glb declares cloud_top (social), core (intimate), and no forged humanoid hand_l",
    contacts.cloud_top?.tier === "social" && contacts.core?.tier === "intimate" && contacts.hand_l === undefined,
    Object.keys(contacts));

  const box = gltfMeshBounds(cloudJson);
  check("dumb-cloud.glb computes sane bounds height (> 1.4m)",
    !!box && box.max[1] > 1.4 && box.max[1] < 2.2, box);

  const singleJson = glbJson(readFileSync(CLOUD_SINGLE_PATH));
  const sbt = bodyTagsFromGltf(singleJson);
  check("dumb-cloud-single.glb advertises only a single reach:antenna effector (pairing never assumed)",
    sbt.ok === true && JSON.stringify(advertisedReachNames(sbt)) === JSON.stringify(["antenna"]),
    advertisedReachNames(sbt));
}

// ============================================================ 2. VRM 1.0 Auto-Tag Adapter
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
            hips: { node: 1 },
            head: { node: 2 },
            leftUpperArm: { node: 3 },
            leftLowerArm: { node: 4 },
            leftHand: { node: 5 },
            leftFoot: { node: 6 },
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
    && JSON.stringify(bt.chains.leftHand?.nodes) === JSON.stringify(["LeftUpperArm", "LeftLowerArm", "LeftHand"])
    && bt.chains.leftHand?.mode === "ik" && bt.chains.leftHand?.stretch === 1.0,
    bt);
}

// ============================================================ 3. Duplicate Refusal, Typos, Caps, & Sidecars
{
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

  const typoGltf = bodyTagsFromGltf({
    asset: { version: "2.0" },
    nodes: [
      { name: "MyNoggin", extras: { eidoverse: { tags: ["headd", "custom_fluff"] } } },
    ],
  });
  check("near-miss reserved tag emits upload warning while unknown custom tag survives",
    typoGltf.ok === true
    && typoGltf.warnings.some((w: string) => w.includes("headd") && w.includes("head"))
    && JSON.stringify(typoGltf.unknownTags.custom_fluff) === JSON.stringify(["MyNoggin"]),
    typoGltf);

  // MAX_CHAINS enforcement across per-node tags
  const manyNodes = Array.from({ length: 18 }, (_, i) => ({
    name: `N${i}`,
    extras: { eidoverse: { tags: [`reach:arm_${i}`] } },
  }));
  const overChains = bodyTagsFromGltf({ asset: { version: "2.0" }, nodes: manyNodes });
  check("per-node reach:* declarations exceeding MAX_CHAINS (16) refuse loudly",
    overChains.ok === false && overChains.error.includes("maximum of 16 reach chains"), overChains);

  // Digest-bound sidecar verification & conflict refusal across tags, chains, and clips
  const bytes = readFileSync(CLOUD_GLB_PATH);
  const sha = createHash("sha256").update(bytes).digest("hex");
  const json = glbJson(bytes);

  const wrongDigest = bodyTagsFromGltf(json, {
    glbSha256: sha,
    sidecar: { sha256: "0".repeat(64), body: { tags: { pelvis: "CloudRoot" } } },
  });
  check("sidecar with wrong SHA-256 digest refuses loudly",
    wrongDigest.ok === false && wrongDigest.error.includes("sha256 mismatch"), wrongDigest);

  const goodSidecar = bodyTagsFromGltf(json, {
    glbSha256: sha,
    sidecar: { sha256: sha, body: { tags: { pelvis: "CloudRoot" } } },
  });
  check("digest-matched non-conflicting sidecar merges cleanly",
    goodSidecar.ok === true && goodSidecar.tags.pelvis === "CloudRoot", goodSidecar);

  const tagConflict = bodyTagsFromGltf(json, {
    glbSha256: sha,
    sidecar: { sha256: sha, body: { tags: { head: "CloudRoot" } } },
  });
  check("sidecar conflicting with embedded singular tag refuses loudly",
    tagConflict.ok === false && tagConflict.error.includes("sidecar conflict"), tagConflict);

  const chainConflict = bodyTagsFromGltf(json, {
    glbSha256: sha,
    sidecar: { sha256: sha, body: { chains: { antenna: { nodes: ["CloudRoot", "Antenna_Tip"], mode: "ik" } } } },
  });
  check("sidecar conflicting with embedded chain refuses loudly",
    chainConflict.ok === false && chainConflict.error.includes("sidecar conflict"), chainConflict);

  const scReachConflict = bodyTagsFromGltf(
    { asset: { version: "2.0" }, nodes: [{ name: "MittenA", extras: { eidoverse: { tags: ["reach:mitten_l"] } } }, { name: "MittenB" }] },
    { glbSha256: sha, sidecar: { sha256: sha, body: { tags: { "reach:mitten_l": "MittenB" } } } },
  );
  check("sidecar reach:* tag conflict refuses loudly",
    scReachConflict.ok === false && scReachConflict.error.includes("sidecar conflict"), scReachConflict);

  const withEmbeddedClip = {
    asset: { version: "2.0", extras: { eidoverse: { body: { clips: { wave: "WaveA" } } } } },
    nodes: [{ name: "Root" }],
    animations: [{ name: "WaveA" }, { name: "WaveB" }],
  };
  const clipConflict = bodyTagsFromGltf(withEmbeddedClip, {
    glbSha256: sha,
    sidecar: { sha256: sha, body: { clips: { wave: "WaveB" } } },
  });
  check("sidecar clip slot conflict refuses loudly",
    clipConflict.ok === false && clipConflict.error.includes("sidecar conflict"), clipConflict);
}

// ============================================================ 4. Unified Reach & Gaze Primitives + Bodydrag Validation
{
  // Floating mitten IK (stretch: "free", capped at 2.0m, 2-axis palm + cuff orientation)
  const mitJoints = [
    { name: "MittenL_Anchor", pos: [-0.42, 0.96, 0.06] },
    { name: "MittenL", pos: [-0.60, 1.00, 0.14] },
  ];
  const mitHit = solvePositionIK({
    joints: mitJoints,
    target: [-1.42, 1.42, 0.06], // 1.1m to the left & slightly up (like Tycho reaching Rab's cloud_top!)
    floating: true,
    stretch: "free",
    maxExtendM: 2.0,
    contactNormal: [0, 0, 1],
    contactForward: [0, 1, 0],
    targetNormal: [0, 1, 0],
  });
  const rotatedPalm = qApply(mitHit.joints[0]!.q, [0, 0, 1]);
  const rotatedCuff = qApply(mitHit.joints[0]!.q, [0, -1, 0]); // -contactForward = cuff direction
  // Target is -X from anchor, so cuff (-Y) should point back toward +X (toward Tycho's cloud)!
  check("floating mitten IK arrives (0mm gap), presses palm down (-Y), and points cream cuff back toward cloud (+X)",
    mitHit.ok === true && mitHit.mode === "ik" && mitHit.floating === true && mitHit.reached === true && mitHit.gap === 0
    && rotatedPalm[1]! < -0.99 && rotatedCuff[0]! > 0.90,
    { gap: mitHit.gap, rotatedPalm, rotatedCuff });

  const mitFar = solvePositionIK({
    joints: mitJoints,
    target: [-0.42, 0.96, 5.06], // 5.0m away -> capped at 2.0m
    floating: true,
    stretch: "free",
    maxExtendM: 2.0,
  });
  check("floating mitten free-stretch strictly respects maxExtendM (2.0m) and reports honest shortfall",
    mitFar.ok === true && mitFar.reached === false && Math.abs(mitFar.gap - 3.0) < 0.02
    && mitFar.bound.includes("reach") && Math.abs(mitFar.tip[2] - 2.06) < 0.01,
    mitFar);

  const mitHardCap = solvePositionIK({
    joints: mitJoints,
    target: [-0.42, 0.96, 10.06],
    floating: true,
    stretch: "free",
    maxExtendM: 99,
  });
  check("floating mitten obeys engine hard ceiling MAX_REACH_EXTEND_M = 3.0m even if asset asks for 99m",
    mitHardCap.ok === true && Math.abs(mitHardCap.tip[2] - 3.06) < 0.01, mitHardCap);

  // floating:true + explicit stretch:1.0 does NOT detach into free-stretch mode
  const noFloat = solvePositionIK({
    joints: [{ name: "Anchor", pos: [0, 1, 0] }, { name: "Tip", pos: [0.2, 1, 0] }],
    target: [1.5, 1, 0],
    floating: true,
    stretch: 1.0,
  });
  check("explicit stretch: 1.0 opts out of floating detach even when floating: true is set",
    noFloat.ok === true && noFloat.floating === false && noFloat.stretched === 1.0 && noFloat.reached === false, noFloat);

  // Articulated 3-node IK: default stretch:1.0 NEVER stretches; creator stretch:1.3 stretches with worldPos + localPos
  const armJoints = [
    { name: "Shoulder", pos: [0, 1.0, 0] },
    { name: "Elbow", pos: [0, 0.7, 0] },
    { name: "Wrist", pos: [0, 0.4, 0] },
  ];
  const armRigid = solvePositionIK({ joints: armJoints, target: [0, 0.25, 0], stretch: 1.0 });
  const armStretch = solvePositionIK({ joints: armJoints, target: [0, 0.25, 0], stretch: 1.3 });
  check("articulated IK never stretches at default stretch:1.0, and stretches cleanly to 1.25x with worldPos/localPos at stretch:1.3",
    armRigid.ok === true && armRigid.stretched === 1.0 && armRigid.reached === false && Math.abs(armRigid.gap - 0.15) < 0.02
    && armStretch.ok === true && armStretch.stretched > 1.2 && armStretch.reached === true && armStretch.gap < 0.02
    && armStretch.joints[2]?.worldPos?.length === 3 && armStretch.joints[2]?.localPos?.length === 3
    && Math.hypot(
      armStretch.joints[2]!.worldPos![0] - armStretch.tip[0],
      armStretch.joints[2]!.worldPos![1] - armStretch.tip[1],
      armStretch.joints[2]!.worldPos![2] - armStretch.tip[2],
    ) < 1e-4,
    { armRigid, armStretch });

  // Multi-Aim FK (3-joint antenna): bends smoothly, zero stretch, 3D worldQ, clamps when exceeding bend sum
  const antJoints = [
    { name: "Antenna_1", pos: [0, 1.43, 0] },
    { name: "Antenna_2", pos: [0, 1.56, 0] },
    { name: "Antenna_Tip", pos: [0, 1.69, 0] },
  ];
  const antNear = solveAimChain({
    joints: antJoints,
    target: [0.18, 1.58, 0.28], // 3D non-coplanar target
    weights: [0.2, 0.35, 0.45],
    maxBendDeg: [35, 45, 55],
  });
  const antFar = solveAimChain({
    joints: antJoints,
    target: [0, -2.0, 0.2], // ~175 deg from +Y -> exceeds 135 deg bend sum
    weights: [0.2, 0.35, 0.45],
    maxBendDeg: [35, 45, 55],
  });
  check("3-joint Aim Chain FK bends in 3D with zero stretch, emits worldQ, and reports aim-angle clamp honestly",
    antNear.ok === true && antNear.mode === "aim" && antNear.stretched === 1.0 && antNear.tip[2] > 0.12
    && antNear.joints[2]?.worldQ?.length === 4 && antNear.joints[2]?.worldPos?.length === 3
    && antFar.ok === true && antFar.reached === false && antFar.bound.includes("reach") && antFar.bound.includes("aim-angle"),
    { antNear, antFar });

  // Clamped gaze aim
  const gBehind = solveGazeAim({ origin: [0, 1.0, 0], target: [0, 1.0, -5], maxYawDeg: 60, maxPitchDeg: 40 });
  check("clamped gaze aim refuses owl-head 180-degree spin",
    gBehind.ok === true && gBehind.clamped === true && Math.abs(gBehind.yawDeg) === 60, gBehind);

  // Strict bodydrag target validation
  const bt = bodyTagsFromGltf(glbJson(readFileSync(CLOUD_GLB_PATH)));
  const badDrag = validateDragTarget(bt, "nonexistent_tail");
  check("strict bodydrag validation accepts null/root and mitten_l, refuses unknown target listing advertised targets",
    validateDragTarget(bt, null).ok === true && validateDragTarget(bt, "mitten_l").node === "MittenL"
    && badDrag.ok === false && Array.isArray(badDrag.available) && badDrag.available.includes("mitten_l"),
    badDrag);
}

// ============================================================ 5. Live Three-Cloud Acceptance Test
{
  const scratch = mkdtempSync(join(tmpdir(), "eido-3clouds-"));
  foundWorlds(scratch, ["commons"]);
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

    // Upload admission refuses duplicate singular tag GLB (400 naming both nodes)
    const badJson = new TextEncoder().encode(JSON.stringify({
      asset: { version: "2.0" },
      nodes: [
        { name: "HeadOne", extras: { eidoverse: { tags: ["head"] } } },
        { name: "HeadTwo", extras: { eidoverse: { tags: ["head"] } } },
      ],
    }));
    const pad = (4 - (badJson.byteLength % 4)) % 4;
    const badGlb = new Uint8Array(20 + badJson.byteLength + pad);
    const dv = new DataView(badGlb.buffer);
    dv.setUint32(0, 0x46546c67, true); dv.setUint32(4, 2, true); dv.setUint32(8, badGlb.byteLength, true);
    dv.setUint32(12, badJson.byteLength + pad, true); dv.setUint32(16, 0x4e4f534a, true);
    badGlb.set(badJson, 20);
    for (let i = 0; i < pad; i++) badGlb[20 + badJson.byteLength + i] = 0x20;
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

      // Missing creator gesture returns structured applied:false error; missing locomotion slot returns clip:"none"
      const waveRes = await handleTool(makeCtx(tycho), "anim", { name: "wave" });
      const wavePayload = JSON.parse(waveRes.content[0]!.text);
      const walkRes = await handleTool(makeCtx(tycho), "anim", { name: "walk" });
      const walkPayload = JSON.parse(walkRes.content[0]!.text);
      check("missing gesture returns structured applied:false error while missing locomotion returns clip:none",
        waveRes.isError === true && wavePayload.ok === false && wavePayload.applied === false && wavePayload.code === "unsupported"
        && !walkRes.isError && walkPayload.ok === true && walkPayload.applied === false && walkPayload.clip === "none",
        { wavePayload, walkPayload });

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

      // Open touch consent -> Tycho's floating mitten_l reaches Rab's cloud_top & Hesperus's FK antenna aims at Tycho!
      const cRab = await handleTool(makeCtx(rab), "act", { verb: "consent", args: { touch: true } });
      const cTy = await handleTool(makeCtx(tycho), "act", { verb: "consent", args: { touch: true } });
      rab.takePings();
      tycho.takePings();

      const mittenReach = await handleTool(makeCtx(tycho), "reach", { limb: "mitten_l", who: "rab-cloud", point: "cloud_top" });
      const antReach = await handleTool(makeCtx(hesperus), "reach", { limb: "antenna", who: "tycho-cloud", point: "cloud_top" });
      check("after consent opens, Tycho's IK mitten_l arrives on Rab's cloud_top and Hesperus's FK antenna aims at Tycho",
        !cRab.isError && !cTy.isError && !mittenReach.isError && mittenReach.content[0]!.text.includes("endpoint gap")
        && !antReach.isError && antReach.content[0]!.text.includes("antenna"),
        { mitten: mittenReach.content[0]?.text, antenna: antReach.content[0]?.text });

      // Confirm Rab & Tycho hear live presence touch/reach events and body_state reports incoming mitten_l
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
      check("clouds hear live reach/touch events (mitten_l & antenna) and body_state reports incoming mitten_l",
        !!heardBoth && !bs.isError && bsJson.ok === true
        && bsJson.incoming?.some((inc: any) => inc.from === "tycho-cloud" && inc.limb === "mitten_l"),
        { heardBoth, incoming: bsJson.incoming });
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
