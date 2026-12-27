// test/shared/c14-anim-avatar-camera-test.ts — C-14 clip-def, anim-layer, evalAnimLayerStack,
// avatar/locomotion/face/control/spring-bone/ragdoll/morphs, rope/line/trail/cloth, and camera tests.
// @ts-nocheck
import assert from "node:assert/strict";
import { checkClipDef, checkAnimLayerDef, evalAnimLayerStack } from "../../shared/anim-layers.js";
import {
  checkAvatarDef,
  checkLocomotionDef,
  checkFaceDef,
  checkControlDef,
  applyControlGroup,
  checkSpringBoneDef,
  checkRagdollDef,
  checkMorphsDef,
  checkRopeDef,
  checkLineDef,
  checkTrailDef,
  checkClothDef,
  checkCameraDef,
  capCameraFeeds,
} from "../../shared/c14-validate.js";

let passed = 0;
function check(name: string, cond: boolean, detail?: any) {
  assert.equal(cond, true, `${name}: ${JSON.stringify(detail)}`);
  passed++;
  console.log(`ok   ${name}`);
}

const approx = (a: number, b: number, eps = 1e-6) => Math.abs(a - b) <= eps;
const vec3Approx = (a: number[], b: number[], eps = 1e-6) =>
  a.length === 3 && b.length === 3 && approx(a[0], b[0], eps) && approx(a[1], b[1], eps) && approx(a[2], b[2], eps);
const qApprox = (a: number[], b: number[], eps = 1e-5) => {
  const dot = Math.abs(a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3]);
  return Math.abs(1 - dot) <= eps;
};

// 1. clip-def:scuttle & anim-layer states (@self.speed > 0.2) validation
{
  const scuttleOk = checkClipDef("clip-def:scuttle", {
    duration: 0.8,
    fps: 30,
    loop: "loop",
    tracks: [
      {
        bone: "leg_L1",
        channel: "euler.x",
        order: "XYZ",
        keys: [{ t: 0, v: -0.3 }, { t: 0.4, v: 0.3 }, { t: 0.8, v: -0.3 }],
      },
      {
        morph: "antenna_twitch",
        channel: "weight",
        keys: [{ t: 0, v: 0 }, { t: 0.4, v: 0.8 }],
      },
    ],
  }, "clip-def:scuttle");

  const clipBadDur = checkClipDef("clip-def:scuttle", {
    duration: 0.01,
    blob: `sha256:${"a".repeat(64)}`,
  }, "clip-def:scuttle");

  const clipBadBlob = checkClipDef("clip-def:scuttle", {
    duration: 1.0,
    blob: "sha256:not-a-hash",
  }, "clip-def:scuttle");

  const statesOk = checkAnimLayerDef("anim-layer:loco", {
    kind: "states",
    order: 0,
    fadeIn: 0.2,
    fadeOut: 0.2,
    start: "idle",
    states: {
      idle: {
        clip: "idle",
        go: [{ to: "scuttle", if: "@self.speed > 0.2", fade: 0.15 }],
      },
      scuttle: {
        clip: "scuttle",
        go: [{ to: "idle", if: "@self.speed <= 0.2", fade: 0.15 }],
      },
    },
  }, "anim-layer:loco");

  const statesBadExpr = checkAnimLayerDef("anim-layer:loco", {
    kind: "states",
    states: {
      idle: {
        clip: "idle",
        go: [{ to: "idle", if: "@self.speed >>" }],
      },
    },
  }, "anim-layer:loco");

  const blendOk = checkAnimLayerDef("anim-layer:gait", {
    kind: "blend",
    by: "@self.speed",
    blend: [{ at: 0, clip: "idle" }, { at: 2, clip: "walk" }, { at: 5, clip: "run" }],
  }, "anim-layer:gait");

  check(
    "1. clip-def:scuttle & anim-layer states (@self.speed > 0.2) + blend validate cleanly and refuse bad bounds/expr",
    scuttleOk === null &&
      clipBadDur?.code === "bounds" &&
      clipBadBlob?.code === "shape" &&
      statesOk === null &&
      statesBadExpr !== null &&
      blendOk === null,
    { scuttleOk, clipBadDur, clipBadBlob, statesOk, statesBadExpr, blendOk },
  );
}

// 2. evalAnimLayerStack: chest-up wave over walk leaves leg bones untouched; weight 1 gives upper layer (not average); untouched bone stays at rest
{
  const restPose = {
    hips: { pos: [0, 0.9, 0], q: [0, 0, 0, 1], scale: [1, 1, 1] },
    leftLeg: { pos: [-0.1, 0.45, 0], q: [0, 0, 0, 1], scale: [1, 1, 1] },
    chest: { pos: [0, 1.3, 0], q: [0, 0, 0, 1], scale: [1, 1, 1] },
    rightArm: { pos: [0.3, 1.4, 0], q: [0, 0, 0, 1], scale: [1, 1, 1] },
    tail: { pos: [0, 0.85, -0.2], q: [0, 0, 0, 1], scale: [1, 1, 1] },
  };

  const walkLegQ = [0.258819, 0, 0, 0.965926]; // +30 deg X
  const walkChestQ = [0, 0.087156, 0, 0.996195]; // +10 deg Y
  const walkArmQ = [0.173648, 0, 0, 0.984808]; // +20 deg X
  const waveChestQ = [0, -0.173648, 0, 0.984808]; // -20 deg Y
  const waveArmQ = [0, 0, 0.707107, 0.707107]; // +90 deg Z

  const layers = [
    // Intentionally out of order in the array to test (order, key) sorting
    {
      key: "wave",
      order: 10,
      mix: "override",
      weight: 1,
      bones: { chest: 1, rightArm: 1 }, // chest-up mask
    },
    {
      key: "walk",
      order: 0,
      mix: "override",
      weight: 1,
    },
  ];

  const samples = {
    walk: {
      leftLeg: { pos: [-0.1, 0.5, 0.2], q: walkLegQ },
      chest: { pos: [0, 1.32, 0], q: walkChestQ },
      rightArm: { pos: [0.3, 1.4, 0.1], q: walkArmQ },
    },
    wave: {
      // Even if wave emits a leftLeg sample, chest-up mask excludes leftLeg!
      leftLeg: { pos: [-0.1, 0.99, 0.99], q: [0, 0, 0.707107, 0.707107] },
      chest: { pos: [0, 1.35, 0], q: waveChestQ },
      rightArm: { pos: [0.3, 1.6, 0], q: waveArmQ },
    },
  };

  const out = evalAnimLayerStack(layers, restPose, samples);

  // Additive layer check (from: "first" and from: "rest")
  const addOut = evalAnimLayerStack(
    [
      { key: "base", order: 0, mix: "override", weight: 1 },
      { key: "bob", order: 1, mix: "additive", from: "rest", weight: 0.5 },
    ],
    { hips: { pos: [0, 1, 0], q: [0, 0, 0, 1], scale: [1, 1, 1] } },
    {
      base: { hips: { pos: [0, 1.2, 0] } },
      bob: { hips: { pos: [0, 1.4, 0] } }, // delta from rest (1.0) is +0.4; *0.5 = +0.2 -> 1.4
    },
  );

  check(
    "2. evalAnimLayerStack: chest-up wave over walk leaves leg untouched, weight-1 override gives upper layer (not average), untouched bone stays at rest, additive works",
    // Leg bone keeps exact walk pose (wave excluded by chest-up mask)
    vec3Approx(out.leftLeg.pos, [-0.1, 0.5, 0.2]) &&
      qApprox(out.leftLeg.q, walkLegQ) &&
      // Chest & rightArm get wave's exact pose (upper layer wins at weight 1, NEVER average with walk)
      vec3Approx(out.chest.pos, [0, 1.35, 0]) &&
      qApprox(out.chest.q, waveChestQ) &&
      vec3Approx(out.rightArm.pos, [0.3, 1.6, 0]) &&
      qApprox(out.rightArm.q, waveArmQ) &&
      // Untouched bone (tail) stays exactly at restPose
      vec3Approx(out.tail.pos, restPose.tail.pos) &&
      qApprox(out.tail.q, restPose.tail.q) &&
      // Additive layer adds 0.5 * (1.4 - 1.0) = +0.2 onto base 1.2 -> 1.4
      vec3Approx(addOut.hips.pos, [0, 1.4, 0]),
    { out, addOut },
  );
}

// 3. avatar, locomotion, face, control, applyControlGroup, spring-bone, ragdoll, morphs
{
  const avOk = checkAvatarDef("avatar", {});
  const avBad = checkAvatarDef("avatar", { height: 1.7 });

  const locoNeeds = checkLocomotionDef("locomotion", { idle: "idle" }, { hasAvatar: false });
  const locoOk = checkLocomotionDef("locomotion", {
    idle: "idle",
    walk: "walk",
    run: "run",
    walkToRunSpeed: 3.2,
    groundShadow: "blob",
  });
  const locoBadSpeed = checkLocomotionDef("locomotion", { walkToRunSpeed: 0.1 });

  const faceNeeds = checkFaceDef("face", { gaze: true }, { hasAvatar: false });
  const faceOk = checkFaceDef("face", {
    gaze: true,
    blink: ["blinkL", "blinkR"],
    talkThreshold: 0.15,
  });
  const faceTooManyBlinks = checkFaceDef("face", {
    blink: ["b1", "b2", "b3", "b4", "b5", "b6", "b7", "b8", "b9"],
  });

  const jacketOk = checkControlDef("control:jacket", { label: "Jacket", show: ["jacket"] });
  const controlNeeds = checkControlDef("control:jacket", { label: "Jacket" }, { hasAvatar: false });

  const controls = {
    coat: { label: "Coat", show: ["coat"], group: "outerwear" },
    jacket: { label: "Jacket", show: ["jacket"], group: "outerwear" },
    hat: { label: "Hat", show: ["hat"] },
  };
  const s0 = { coat: true, jacket: false, hat: true };
  const s1 = applyControlGroup(controls, s0, "jacket"); // turns jacket ON, coat OFF, leaves hat ON
  const s2 = applyControlGroup(controls, s1, "jacket"); // turns jacket OFF

  const springOk = checkSpringBoneDef("spring-bone:hair", {
    v: 1,
    joints: ["hair_01", "hair_02"],
    stiffness: 1.5,
    gravityPower: 0.5,
    gravityDir: [0, -1, 0],
    dragForce: 0.4,
    hitRadius: 0.05,
  });
  const springNoV = checkSpringBoneDef("spring-bone:hair", { joints: ["hair_01"] });
  const springWrongV = checkSpringBoneDef("spring-bone:hair", { v: 2, joints: ["hair_01"] });

  const ragdollNeeds = checkRagdollDef("ragdoll", { enabled: false }, { hasAvatar: false });
  const ragdollOk = checkRagdollDef("ragdoll", { enabled: true, stiffness: 0.8, damping: 0.4 });

  const morphsOk = checkMorphsDef("morphs", { smile: 0.7, frown: -0.2 });
  const morphsBad = checkMorphsDef("morphs", { smile: 2.5 });

  check(
    "3. avatar refuses non-empty; needs enforced; control jacket accepted; applyControlGroup exclusive group toggles cleanly; spring-bone requires v:1",
    avOk === null &&
      avBad?.code === "schema" &&
      locoNeeds?.code === "needs" &&
      locoOk === null &&
      locoBadSpeed?.code === "bounds" &&
      faceNeeds?.code === "needs" &&
      faceOk === null &&
      faceTooManyBlinks?.code === "bounds" &&
      jacketOk === null &&
      controlNeeds?.code === "needs" &&
      s0.coat === true && // pure: s0 not mutated
      s1.jacket === true && s1.coat === false && s1.hat === true &&
      s2.jacket === false && s2.coat === false && s2.hat === true &&
      springOk === null &&
      springNoV?.code === "shape" &&
      springWrongV?.code === "shape" &&
      ragdollNeeds?.code === "needs" &&
      ragdollOk === null &&
      morphsOk === null &&
      morphsBad?.code === "bounds",
    { avOk, avBad, jacketOk, s1, s2, springNoV, springWrongV },
  );
}

// 4. rope, line, trail, cloth (pinned: "paint:hem"), and camera + capCameraFeeds
{
  const ropeOk = checkRopeDef("rope", { from: [0, 2, 0], to: [2, 2, 0], length: 2.4, segments: 12 });
  const lineOk = checkLineDef("line", { points: [[0, 0, 0], [1, 1, 0], [2, 0, 0]], width: 0.02 });
  const lineBad = checkLineDef("line", { points: [[0, 0, 0]] });
  const trailOk = checkTrailDef("trail", { lifetime: 1.5, width: 0.08, maxPoints: 64 });
  const clothHemOk = checkClothDef("cloth", { pinned: "paint:hem", stiffness: 0.85, wind: 1.2 });
  const clothTopOk = checkClothDef("cloth", { pinned: "top" });
  const clothBadPin = checkClothDef("cloth", { pinned: "bottom" });

  const camOk = checkCameraDef("camera", {
    projection: "perspective",
    fov: 1.05,
    near: 0.1,
    far: 500,
    view: { activeWhen: "@self.speed > 0.1", priority: 10, blend: 0.5, vrMode: "screen" },
    rig: { mode: "spring-arm", subject: "@viewer", distance: 4, height: 1.5, damping: 0.8, collideWalls: true },
  });
  const camBadFovLow = checkCameraDef("camera", { fov: 0.01 });
  const camBadFovHigh = checkCameraDef("camera", { fov: 2.5 });
  const camBadFarNear = checkCameraDef("camera", { near: 6, far: 5 });
  const camEqualFarNear = checkCameraDef("camera", { near: 5, far: 5 });
  const camBadActiveWhen = checkCameraDef("camera", { view: { activeWhen: "1 +" } });

  const capped = capCameraFeeds(["cam-a", "cam-b", "cam-c", "cam-d"]);
  const cappedDedup = capCameraFeeds(["cam-a", "cam-a", "cam-b", "cam-c"], 2);

  check(
    "4. rope/line/trail/cloth (pinned:'paint:hem') and camera (fov bounds, far<=near refused, view.activeWhen, capCameraFeeds 4->2)",
    ropeOk === null &&
      lineOk === null &&
      lineBad?.code === "bounds" &&
      trailOk === null &&
      clothHemOk === null &&
      clothTopOk === null &&
      clothBadPin?.code === "shape" &&
      camOk === null &&
      camBadFovLow?.code === "bounds" &&
      camBadFovHigh?.code === "bounds" &&
      camBadFarNear?.code === "bounds" &&
      camEqualFarNear?.code === "bounds" &&
      camBadActiveWhen !== null &&
      capped.length === 2 && capped[0] === "cam-a" && capped[1] === "cam-b" &&
      cappedDedup.length === 2 && cappedDedup[0] === "cam-a" && cappedDedup[1] === "cam-b",
    { ropeOk, lineOk, trailOk, clothHemOk, clothBadPin, camOk, camBadFovLow, camBadFarNear, camBadActiveWhen, capped },
  );
}

console.log(`[c14-anim-avatar-camera-test] ${passed} passed, 0 failed`);
