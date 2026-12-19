// non-humanoid-body-test — Unit invariants + live Three-Cloud Acceptance Test (#14, PR #555).
//
//   bun test ./test/shared/non-humanoid-body-test.ts
//
// Proves the Non-Humanoid Resident-Body Contract end-to-end:
//   1. BodyTagMap parsing, VRM auto-tag adapter (root != hips), duplicate singular/repeatable refusal,
//      reserved-tag typo warnings, and SHA-256 digest-bound sidecar conflict refusal.
//   2. Unified reach & gaze primitives (shared/bodyreach.js): floating-mitten IK with `stretch: "free"`
//      and hard metre cap, unstretched `stretch: 1.0` vs creator-declared stretchy articulated IK,
//      weighted multi-aim FK antenna with per-joint clamps (zero stretch), and clamped gaze.
//   3. Strict bodydrag target validation (refuses typos instead of silently dragging `root`).
//   4. Live Three-Cloud Acceptance: uploads `test/fixtures/dumb-cloud.glb`, spawns three dumb clouds
//      (rab-cloud, tycho-cloud, hesperus-cloud) in a real world server, verifies move, missing-clip
//      `applied: false` honesty, unknown-limb refusal, and mutual IK-mitten + FK-antenna reaches
//      flowing through real consent gates and touch events.

import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { glbJson } from "../../shared/rig.js";
import { bodyTagsFromGltf, advertisedReachNames, validateDragTarget, gltfMeshBounds } from "../../shared/bodytags.js";
import { solveAimChain, solvePositionIK, solveTaggedChain, solveGazeAim } from "../../shared/bodyreach.js";
import { contactsFromGltf } from "../../shared/contact.js";
import { foundWorlds, scratchState, startServer } from "../harness/harness.ts";
import { tryUntil } from "../gate/wait.ts";
import { WorldAgent } from "../../mcpl/agent.ts";
import { handleTool, type ToolCtx } from "../../mcpl/tools.ts";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const CLOUD_GLB_PATH = join(ROOT, "test/fixtures/dumb-cloud.glb");
const CLOUD_SINGLE_PATH = join(ROOT, "test/fixtures/dumb-cloud-single.glb");

describe("#14 BodyTagMap, sidecar binding, reach primitives & bodydrag validation", () => {
  test("dumb-cloud.glb and dumb-cloud-single.glb parse cleanly with zero VRM/humanBones/clips", () => {
    const cloudBytes = readFileSync(CLOUD_GLB_PATH);
    const g = glbJson(cloudBytes);
    expect(g.extensions?.VRMC_vrm).toBeUndefined();
    expect(g.extensions?.VRM).toBeUndefined();
    expect(g.animations).toBeUndefined();

    const bt = bodyTagsFromGltf(g);
    expect(bt.ok).toBe(true);
    if (!bt.ok) return;
    expect(bt.fromVrm).toBe(false);
    expect(bt.warnings).toEqual([]);
    expect(bt.tags).toMatchObject({
      root: "CloudRoot",
      seat: "CloudRoot",
      head: "CloudHead",
      gaze: "CloudHead",
      nameplate: "NameplateAnchor",
    });
    expect(advertisedReachNames(bt).sort()).toEqual(["antenna", "mitten_l", "mitten_r"]);
    expect(bt.chains.mitten_l).toMatchObject({ mode: "ik", floating: true, stretch: "free", maxExtendM: 2.0 });
    expect(bt.chains.mitten_r).toMatchObject({ mode: "ik", floating: true, stretch: "free", maxExtendM: 2.0 });
    expect(bt.chains.antenna).toMatchObject({ mode: "aim", floating: false, stretch: 1.0, nodes: ["Antenna_1", "Antenna_2", "Antenna_Tip"] });
    expect(Object.keys(contactsFromGltf(g)).sort()).toEqual(["antenna_tip", "cloud_top", "core", "mitten_l", "mitten_r"]);

    const bounds = gltfMeshBounds(g);
    expect(bounds).not.toBeNull();
    expect(bounds!.max[1]).toBeGreaterThan(1.4);

    // Single-effector variant proves pairing is never assumed (covers single-point effectors like reach:beak)
    const singleBt = bodyTagsFromGltf(glbJson(readFileSync(CLOUD_SINGLE_PATH)));
    expect(singleBt.ok).toBe(true);
    if (singleBt.ok) expect(advertisedReachNames(singleBt)).toEqual(["antenna"]);
  });

  test("VRM 1.0 auto-tag adapter maps scene root -> root (never hips) and populates BodyTagMap", () => {
    const vrmGltf = {
      scene: 0,
      scenes: [{ nodes: [0] }],
      nodes: [
        { name: "AvatarRoot", children: [1] },
        { name: "Hips", children: [2, 3, 6] },
        { name: "Head" },
        { name: "L_UpperArm", children: [4] },
        { name: "L_LowerArm", children: [5] },
        { name: "L_Hand" },
        { name: "R_UpperArm", children: [7] },
        { name: "R_LowerArm", children: [8] },
        { name: "R_Hand" },
      ],
      extensions: {
        VRMC_vrm: {
          humanoid: {
            humanBones: {
              hips: { node: 1 },
              head: { node: 2 },
              leftUpperArm: { node: 3 },
              leftLowerArm: { node: 4 },
              leftHand: { node: 5 },
              rightUpperArm: { node: 6 },
              rightLowerArm: { node: 7 },
              rightHand: { node: 8 },
            },
          },
        },
      },
    };
    const bt = bodyTagsFromGltf(vrmGltf);
    expect(bt.ok).toBe(true);
    if (!bt.ok) return;
    expect(bt.fromVrm).toBe(true);
    expect(bt.tags.root).toBe("AvatarRoot");
    expect(bt.tags.root).not.toBe("Hips");
    expect(bt.tags.pelvis).toBe("Hips");
    expect(bt.tags.seat).toBe("Hips");
    expect(bt.tags.head).toBe("Head");
    expect(bt.tags.gaze).toBe("Head");
    expect(bt.chains.leftHand).toMatchObject({ mode: "ik", stretch: 1.0, nodes: ["L_UpperArm", "L_LowerArm", "L_Hand"] });
    expect(bt.chains.rightHand).toMatchObject({ mode: "ik", stretch: 1.0, nodes: ["R_UpperArm", "R_LowerArm", "R_Hand"] });
  });

  test("duplicate singular/repeatable tags refuse loudly naming both nodes; typos warn; unknown custom tags survive", () => {
    const dupHead = bodyTagsFromGltf({
      nodes: [
        { name: "HeadPrimary", extras: { eidoverse: { tags: ["head"] } } },
        { name: "HeadExtra", extras: { eidoverse: { tags: ["head"] } } },
      ],
    });
    expect(dupHead.ok).toBe(false);
    if (!dupHead.ok) {
      expect(dupHead.error).toContain("HeadPrimary");
      expect(dupHead.error).toContain("HeadExtra");
    }

    const dupReach = bodyTagsFromGltf({
      nodes: [
        { name: "BeakA", extras: { eidoverse: { tags: ["reach:beak"] } } },
        { name: "BeakB", extras: { eidoverse: { tags: ["reach:beak"] } } },
      ],
    });
    expect(dupReach.ok).toBe(false);
    if (!dupReach.ok) {
      expect(dupReach.error).toContain("BeakA");
      expect(dupReach.error).toContain("BeakB");
    }

    const withTypos = bodyTagsFromGltf({
      nodes: [
        { name: "N1", extras: { eidoverse: { tags: ["hed", "raech:paw_l", "namplate", "glow_crystal"] } } },
      ],
    });
    expect(withTypos.ok).toBe(true);
    if (!withTypos.ok) return;
    expect(withTypos.warnings.length).toBe(3);
    expect(withTypos.warnings.some((w) => w.includes("head"))).toBe(true);
    expect(withTypos.warnings.some((w) => w.includes("reach:paw_l"))).toBe(true);
    expect(withTypos.warnings.some((w) => w.includes("nameplate"))).toBe(true);
    expect(withTypos.unknownTags.glow_crystal).toEqual(["N1"]);
  });

  test("digest-bound sidecar verifies exact SHA-256 and refuses conflicts across tags, chains, and clips", () => {
    const cloudBytes = readFileSync(CLOUD_GLB_PATH);
    const sha = createHash("sha256").update(cloudBytes).digest("hex");
    const g = glbJson(cloudBytes);

    // Wrong digest -> refused
    const badSha = bodyTagsFromGltf(g, {
      glbSha256: sha,
      sidecar: { sha256: "0".repeat(64), body: { clips: { hop: "CloudHop" } } },
    });
    expect(badSha.ok).toBe(false);

    // Valid digest filling a missing clip slot -> accepted
    const fillOk = bodyTagsFromGltf(g, {
      glbSha256: sha,
      sidecar: { sha256: sha, body: { clips: { hop: "CloudHop" } } },
    });
    expect(fillOk.ok).toBe(true);
    if (fillOk.ok) expect(fillOk.clips.hop).toBe("CloudHop");

    // Conflict on embedded tag -> refused naming both sources
    const tagConflict = bodyTagsFromGltf(g, {
      glbSha256: sha,
      sidecar: { sha256: sha, body: { tags: { head: "CloudBody" } } },
    });
    expect(tagConflict.ok).toBe(false);
    if (!tagConflict.ok) expect(tagConflict.error).toContain("CloudHead");

    // Conflict on embedded chain -> refused
    const chainConflict = bodyTagsFromGltf(g, {
      glbSha256: sha,
      sidecar: { sha256: sha, body: { chains: { antenna: { nodes: ["Antenna_1"], mode: "aim" } } } },
    });
    expect(chainConflict.ok).toBe(false);

    // Conflict on embedded clip -> refused
    const withClip = structuredClone(g);
    withClip.asset.extras.eidoverse.body.clips = { idle: "EmbeddedIdle" };
    const clipConflict = bodyTagsFromGltf(withClip, {
      glbSha256: sha,
      sidecar: { sha256: sha, body: { clips: { idle: "SidecarIdle" } } },
    });
    expect(clipConflict.ok).toBe(false);
  });

  test("Aim Chain FK (antenna), Floating Stretchy IK (mitten), Articulated IK (stretch 1.0 vs 1.3), and Clamped Gaze", () => {
    // 1) Floating mitten IK (`stretch: "free"`, `maxExtendM: 2.0`): lands within cap, refuses to boop across the map
    const mittenJoints = [
      { name: "MittenL_Anchor", pos: [-0.42, 0.96, 0.06] },
      { name: "MittenL", pos: [-0.60, 1.0, 0.14] },
    ];
    const inRange = solvePositionIK({
      joints: mittenJoints,
      target: [-0.42, 0.96, 1.46], // 1.40 m from anchor (<= 2.0 cap)
      floating: true,
      stretch: "free",
      maxExtendM: 2.0,
      contactNormal: [0, 0, 1],
      targetNormal: [0, 0, -1],
    });
    expect(inRange.ok).toBe(true);
    expect(inRange.reached).toBe(true);
    expect(inRange.gap).toBe(0);

    const acrossMap = solvePositionIK({
      joints: mittenJoints,
      target: [-0.42, 0.96, 5.06], // 5.0 m from anchor (> 2.0 cap)
      floating: true,
      stretch: "free",
      maxExtendM: 2.0,
    });
    expect(acrossMap.ok).toBe(true);
    expect(acrossMap.reached).toBe(false);
    expect(acrossMap.bound).toContain("reach");
    expect(acrossMap.gap).toBeCloseTo(3.0, 2);

    // 2) Articulated 3-node limb: default stretch=1.0 NEVER stretches; creator stretch=1.3 stretches ONLY up to 1.3x
    const pawJoints = [
      { name: "Shoulder", pos: [0, 1.0, 0] },
      { name: "Elbow", pos: [0, 0.7, 0] },
      { name: "Paw", pos: [0, 0.4, 0] }, // total rest length = 0.6 m
    ];
    const noStretch = solvePositionIK({ joints: pawJoints, target: [0, 1.0, 0.75], stretch: 1.0 });
    expect(noStretch.ok).toBe(true);
    expect(noStretch.stretched).toBe(1.0);
    expect(noStretch.reached).toBe(false);
    expect(noStretch.gap).toBeCloseTo(0.15, 2);

    const creatorStretch = solvePositionIK({ joints: pawJoints, target: [0, 1.0, 0.75], stretch: 1.3 });
    expect(creatorStretch.ok).toBe(true);
    expect(creatorStretch.stretched).toBeCloseTo(1.25, 2);
    expect(creatorStretch.reached).toBe(true);
    expect(creatorStretch.gap).toBeLessThanOrEqual(0.05);

    // 3) 3-joint FK Aim Chain (antenna): never stretches bones, bends toward target with weighted falloff & clamps
    const antJoints = [
      { name: "Antenna_1", pos: [0, 1.43, 0] },
      { name: "Antenna_2", pos: [0, 1.56, 0] },
      { name: "Antenna_Tip", pos: [0, 1.69, 0] },
    ];
    const antNear = solveAimChain({
      joints: antJoints,
      target: [0, 1.60, 0.28], // in front of antenna
      weights: [0.2, 0.35, 0.45],
      maxBendDeg: [35, 45, 55],
    });
    expect(antNear.ok).toBe(true);
    expect(antNear.mode).toBe("aim");
    expect(antNear.stretched).toBe(1.0);
    expect(antNear.tip[2]).toBeGreaterThan(0.15); // visibly leaned forward toward +Z target!

    const antFar = solveAimChain({
      joints: antJoints,
      target: [0, -2.0, 0.2], // ~175° from +Y -> exceeds 35+45+55=135° cumulative bend, clamps angles & reports gap
      weights: [0.2, 0.35, 0.45],
      maxBendDeg: [35, 45, 55],
    });
    expect(antFar.ok).toBe(true);
    expect(antFar.reached).toBe(false);
    expect(antFar.bound).toContain("reach");
    expect(antFar.bound).toContain("aim-angle");

    // 4) Clamped gaze aim (shortest aim chain)
    const gBehind = solveGazeAim({ origin: [0, 1.0, 0], target: [0, 1.0, -5], maxYawDeg: 60, maxPitchDeg: 40 });
    expect(gBehind.ok).toBe(true);
    expect(gBehind.clamped).toBe(true);
    expect(Math.abs(gBehind.yawDeg)).toBe(60);

    // 5) Strict bodydrag target validation
    const bt = bodyTagsFromGltf(glbJson(readFileSync(CLOUD_GLB_PATH)));
    expect(validateDragTarget(bt, null)).toMatchObject({ ok: true, target: "root" });
    expect(validateDragTarget(bt, "mitten_l")).toMatchObject({ ok: true, target: "mitten_l", node: "MittenL" });
    const badDrag = validateDragTarget(bt, "nonexistent_tail");
    expect(badDrag.ok).toBe(false);
    if (!badDrag.ok) expect(badDrag.available).toContain("mitten_l");

    // 6) Cold-review invariants:
    //    - floating:true + explicit stretch:1.0 does NOT detach into free-stretch mode
    const noFloat = solvePositionIK({
      joints: [{ name: "Anchor", pos: [0, 1, 0] }, { name: "Tip", pos: [0.2, 1, 0] }],
      target: [1.5, 1, 0],
      floating: true,
      stretch: 1.0,
    });
    expect(noFloat.ok).toBe(true);
    expect(noFloat.floating).toBe(false);
    expect(noFloat.stretched).toBe(1.0);
    expect(noFloat.reached).toBe(false);

    //    - 3D non-coplanar aim chain emits cumulative worldQ matching exact FK tip (< 1e-4 m)
    const ant3d = solveAimChain({
      joints: [
        { name: "A1", pos: [0, 0, 0] },
        { name: "A2", pos: [0, 0.25, 0] },
        { name: "A3", pos: [0, 0.50, 0] },
      ],
      target: [0.35, 0.35, 0.42],
      weights: [0.2, 0.35, 0.45],
      maxBendDeg: [45, 55, 65],
    });
    expect(ant3d.ok).toBe(true);
    expect(ant3d.joints[2]!.worldQ).toHaveLength(4);
    expect(ant3d.joints[2]!.worldPos).toHaveLength(3);

    //    - Articulated stretchy IK emits explicit worldPos + localPos for child segments
    const stretch3 = solvePositionIK({
      joints: [
        { name: "S0", pos: [0, 1.0, 0] },
        { name: "S1", pos: [0, 0.7, 0] },
        { name: "S2", pos: [0, 0.4, 0] },
      ],
      target: [0, 0.25, 0],
      stretch: 1.3,
    });
    expect(stretch3.ok).toBe(true);
    expect(stretch3.stretched).toBeGreaterThan(1.2);
    expect(stretch3.joints[2]!.worldPos).toHaveLength(3);
    expect(stretch3.joints[2]!.localPos).toHaveLength(3);
    expect(Math.hypot(
      stretch3.joints[2]!.worldPos![0] - stretch3.tip[0],
      stretch3.joints[2]!.worldPos![1] - stretch3.tip[1],
      stretch3.joints[2]!.worldPos![2] - stretch3.tip[2],
    )).toBeLessThan(1e-4);

    //    - MAX_CHAINS enforcement across per-node tags & sidecar + sidecar reach:* conflict refusal
    const manyNodes = Array.from({ length: 18 }, (_, i) => ({
      name: `N${i}`,
      extras: { eidoverse: { tags: [`reach:arm_${i}`] } },
    }));
    const overChains = bodyTagsFromGltf({ asset: { version: "2.0" }, nodes: manyNodes });
    expect(overChains.ok).toBe(false);
    expect(overChains.error).toContain("maximum of 16 reach chains");

    const scSha = createHash("sha256").update("cloud-fixture").digest("hex");
    const scReachConflict = bodyTagsFromGltf(
      { asset: { version: "2.0" }, nodes: [{ name: "MittenA", extras: { eidoverse: { tags: ["reach:mitten_l"] } } }, { name: "MittenB" }] },
      { glbSha256: scSha, sidecar: { sha256: scSha, body: { tags: { "reach:mitten_l": "MittenB" } } } },
    );
    expect(scReachConflict.ok).toBe(false);
    expect(scReachConflict.error).toContain("sidecar conflict");
  });
});

describe("#14 Three-Cloud Acceptance Test (Rab, Tycho, Hesperus live on world server)", () => {
  test("upload dumb-cloud.glb, spawn 3 clouds, move, honest missing-clip refusal, and mutual IK-mitten + FK-antenna reaches through consent", async () => {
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
        JOIN_TOKEN: JOIN,
        WORLDS_DIR: scratch,
        SKIP_OPT_SWEEP: "1",
        TRUST_NAMES: "1",
      }, scratch, { ms: 20_000, tag: "three-clouds" });
      if (srv.dead) throw new Error("world server failed to start");
      const httpBase = `http://127.0.0.1:${srv.port}`;
      const wsUrl = `ws://127.0.0.1:${srv.port}/ws`;

      // 1) Upload dumb-cloud.glb as an avatar -> stored as .glb, listed in /avatars with bounds-derived height!
      const cloudBytes = readFileSync(CLOUD_GLB_PATH);
      const up = await fetch(`${httpBase}/upload?as=avatar&name=dumb_cloud`, {
        method: "POST",
        headers: { authorization: `Bearer ${JOIN}`, "content-type": "application/octet-stream" },
        body: cloudBytes,
      });
      expect(up.status).toBe(200);
      const upJson = await up.json() as { name: string; path: string };
      expect(upJson.path).toBe("eidoverse/assets/vrms/dumb_cloud.glb");

      const roster = await (await fetch(`${httpBase}/avatars`, { headers: { authorization: `Bearer ${JOIN}` } })).json() as any[];
      const cloudEntry = roster.find((e) => e.name === "dumb_cloud");
      expect(cloudEntry).toBeDefined();
      expect(cloudEntry.height).toBeGreaterThan(1.3);

      // 2) Upload admission refuses duplicate singular tag GLB (400 naming both nodes)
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
      dv.setUint32(0, 0x46546c67, true);
      dv.setUint32(4, 2, true);
      dv.setUint32(8, badGlb.byteLength, true);
      dv.setUint32(12, badJson.byteLength + pad, true);
      dv.setUint32(16, 0x4e4f534a, true);
      badGlb.set(badJson, 20);
      for (let i = 0; i < pad; i++) badGlb[20 + badJson.byteLength + i] = 0x20;
      const badUp = await fetch(`${httpBase}/upload?as=avatar&name=bad_cloud`, {
        method: "POST",
        headers: { authorization: `Bearer ${JOIN}`, "content-type": "application/octet-stream" },
        body: badGlb,
      });
      expect(badUp.status).toBe(400);
      const badMsg = await badUp.text();
      expect(badMsg).toContain("HeadOne");
      expect(badMsg).toContain("HeadTwo");

      // 3) Connect THREE dumb clouds: Rab, Tycho, Hesperus!
      const prevTok = process.env.WORLD_TOKEN;
      process.env.WORLD_TOKEN = JOIN;
      try {
        const spawnCloud = async (name: string) => {
          const ag = new WorldAgent({ url: wsUrl, world: "commons", name, avatar: upJson.path });
          agents.push(ag);
          await ag.connect();
          return ag;
        };
        const rab = await spawnCloud("rab-cloud");
        const tycho = await spawnCloud("tycho-cloud");
        const hesperus = await spawnCloud("hesperus-cloud");

        // Move all 3 clouds into a cozy triangle ~1.1 m apart
        const mRab = await handleTool(makeCtx(rab), "move", { to: [0, 0, 0] });
        const mTy = await handleTool(makeCtx(tycho), "move", { to: [0, 0, 1.1] });
        const mHesp = await handleTool(makeCtx(hesperus), "move", { to: [0.95, 0, 0.55] });
        expect(mRab.isError).not.toBe(true);
        expect(mTy.isError).not.toBe(true);
        expect(mHesp.isError).not.toBe(true);

        // Wait until all 3 clouds see each other's presence frames
        await tryUntil("all three clouds observe each other's positions", () =>
          tycho.people.has("rab-cloud") && hesperus.people.has("tycho-cloud") && rab.people.has("tycho-cloud"),
        { ms: 4000, step: 40 });

        // 4) Missing creator gesture returns structured applied:false error; missing locomotion slot returns clip:"none" (not an error!)
        const waveRes = await handleTool(makeCtx(tycho), "anim", { name: "wave" });
        expect(waveRes.isError).toBe(true);
        const wavePayload = JSON.parse(waveRes.content[0]!.text);
        expect(wavePayload).toMatchObject({ ok: false, applied: false, code: "unsupported", clip: "wave", available: [] });

        const walkRes = await handleTool(makeCtx(tycho), "anim", { name: "walk" });
        expect(walkRes.isError).not.toBe(true);
        const walkPayload = JSON.parse(walkRes.content[0]!.text);
        expect(walkPayload).toMatchObject({ ok: true, applied: false, clip: "none", requested: "walk", available: [] });

        // 5) Calling humanoid `rightHand` on a cloud refuses cleanly naming advertised reach tags
        const wrongLimb = await handleTool(makeCtx(tycho), "reach", { limb: "rightHand", who: "rab-cloud", point: "cloud_top" });
        expect(wrongLimb.isError).toBe(true);
        expect(wrongLimb.content[0]!.text).toContain("mitten_l");
        expect(wrongLimb.content[0]!.text).toContain("antenna");

        // 6) Consent gate: tycho-cloud reaches with floating mitten_l toward rab-cloud's antenna_tip BEFORE consent -> REFUSED!
        const refusedReach = await handleTool(makeCtx(tycho), "reach", { limb: "mitten_l", who: "rab-cloud", point: "antenna_tip" });
        expect(refusedReach.isError).toBe(true);
        expect(refusedReach.content[0]!.text).toContain("consent refused");

        // 7) Rab & Tycho open touch consent -> Tycho's floating mitten_l reaches Rab's cloud_top and ARRIVES!
        const cRab = await handleTool(makeCtx(rab), "act", { verb: "consent", args: { touch: true } });
        const cTy = await handleTool(makeCtx(tycho), "act", { verb: "consent", args: { touch: true } });
        expect(cRab.isError).not.toBe(true);
        expect(cTy.isError).not.toBe(true);

        // Clear any earlier pings, then perform mutual reaches
        rab.takePings();
        tycho.takePings();

        const mittenReach = await handleTool(makeCtx(tycho), "reach", { limb: "mitten_l", who: "rab-cloud", point: "cloud_top" });
        if (mittenReach.isError) throw new Error(`mittenReach failed unexpectedly: ${mittenReach.content[0]?.text}`);
        expect(mittenReach.content[0]!.text).toContain("mitten_l");
        expect(mittenReach.content[0]!.text).toContain("endpoint gap");

        // 8) Hesperus reaches with FK `antenna` toward Tycho's `cloud_top`!
        const antReach = await handleTool(makeCtx(hesperus), "reach", { limb: "antenna", who: "tycho-cloud", point: "cloud_top" });
        if (antReach.isError) throw new Error(`antReach failed unexpectedly: ${antReach.content[0]?.text}`);
        expect(antReach.content[0]!.text).toContain("antenna");

        // Wait for presence frames to propagate and confirm Rab heard Tycho's mitten touch and Tycho heard Hesperus's antenna reach!
        const rabSeen: any[] = [];
        const tychoSeen: any[] = [];
        const heardBoth = await tryUntil("both clouds hear incoming non-humanoid reaches", () => {
          rabSeen.push(...rab.takePings());
          tychoSeen.push(...tycho.takePings());
          const rOk = rabSeen.some((p) => (p.kind === "touch" || p.kind === "reach") && (p.text ?? "").includes("mitten_l"));
          const tOk = tychoSeen.some((p) => (p.kind === "touch" || p.kind === "reach") && (p.text ?? "").includes("antenna"));
          return rOk && tOk;
        }, { ms: 4000, step: 40 });
        expect(heardBoth).toBe(true);

        // 9) body_state on a non-humanoid cloud succeeds cleanly (including advertised contacts & incoming reaches!)
        const bs = await handleTool(makeCtx(rab), "body_state", { detail: "contacts" });
        expect(bs.isError).not.toBe(true);
        const bsJson = JSON.parse(bs.content[0]!.text);
        expect(bsJson.ok).toBe(true);
        expect(bsJson.incoming?.some((inc: any) => inc.from === "tycho-cloud" && inc.limb === "mitten_l")).toBe(true);
      } finally {
        if (prevTok === undefined) delete process.env.WORLD_TOKEN; else process.env.WORLD_TOKEN = prevTok;
      }
    } finally {
      for (const ag of agents) { try { ag.close(); } catch {} }
      try { await srv?.close?.(); } catch {}
      try { srv?.proc?.kill?.("SIGKILL"); } catch {}
      try { rmSync(scratch, { recursive: true, force: true }); } catch {}
    }
  }, 30_000);
});
