// test/shared/c10-shader-instances-lod-test.ts — C-10 pure-JS validation & runtime tests for lod-group, shader, and instances.
// @ts-nocheck
import assert from "node:assert/strict";
import { checkLodGroupDef, selectLodLevel } from "../../shared/lod-group.js";
import { checkShaderDef, checkInstancesDef, scatterRecipe1 } from "../../shared/c10-validate.js";

let passed = 0;
function check(name: string, cond: boolean, detail?: any) {
  assert.equal(cond, true, `${name}: ${JSON.stringify(detail)}`);
  passed++;
  console.log(`ok   ${name}`);
}

// ---------------------------------------------------------------------------
// 1. lod-group validation & selectLodLevel transitions
// ---------------------------------------------------------------------------
{
  const valid = {
    levels: [
      { model: "sha256:" + "a".repeat(64), size: 0.25 },
      { model: "sha256:" + "b".repeat(64), size: 0.08 },
    ],
    cullBelow: 0.02,
    bias: 1.0,
    crossfade: true,
  };
  check("1a. lod-group valid definition accepted", checkLodGroupDef("e.lod-group", valid) === null);

  const nonDescAsc = {
    levels: [
      { model: "m1", size: 0.1 },
      { model: "m2", size: 0.2 },
    ],
  };
  const rAsc = checkLodGroupDef("e.lod-group", nonDescAsc);
  const nonDescEq = {
    levels: [
      { model: "m1", size: 0.15 },
      { model: "m2", size: 0.15 },
    ],
  };
  const rEq = checkLodGroupDef("e.lod-group", nonDescEq);
  check(
    "1b. lod-group non-descending levels (ascending & equal) refused with code 'shape'",
    rAsc?.code === "shape" && rEq?.code === "shape",
    { rAsc, rEq },
  );

  const cullEq = { levels: [{ model: "m1", size: 0.1 }], cullBelow: 0.1 };
  const cullGt = { levels: [{ model: "m1", size: 0.1 }], cullBelow: 0.2 };
  const rCullEq = checkLodGroupDef("e.lod-group", cullEq);
  const rCullGt = checkLodGroupDef("e.lod-group", cullGt);
  check(
    "1c. lod-group cullBelow >= levels[last].size refused with code 'shape'",
    rCullEq?.code === "shape" && rCullGt?.code === "shape",
    { rCullEq, rCullGt },
  );

  // Transitions: Level 0 -> Level 1 -> Level 2 -> culled
  const def = {
    levels: [
      { model: "lod1.glb", size: 0.3 },
      { model: "lod2.glb", size: 0.1 },
    ],
    cullBelow: 0.02,
    bias: 1,
  };
  const s0 = selectLodLevel(def, 0.5);
  const s1 = selectLodLevel(def, 0.3);
  const s1mid = selectLodLevel(def, 0.15);
  const s2 = selectLodLevel(def, 0.1);
  const s2mid = selectLodLevel(def, 0.05);
  const sCulledAtEdge = selectLodLevel(def, 0.02);
  const sCulledBelow = selectLodLevel(def, 0.005);
  check(
    "1d. selectLodLevel transitions Level 0 -> Level 1 -> Level 2 -> culled",
    s0.level === 0 && s0.model === null && !s0.culled &&
      s1.level === 1 && s1.model === "lod1.glb" && !s1.culled &&
      s1mid.level === 1 && s1mid.model === "lod1.glb" && !s1mid.culled &&
      s2.level === 2 && s2.model === "lod2.glb" && !s2.culled &&
      s2mid.level === 2 && s2mid.model === "lod2.glb" && !s2mid.culled &&
      sCulledAtEdge.level === -1 && sCulledAtEdge.model === null && sCulledAtEdge.culled &&
      sCulledBelow.level === -1 && sCulledBelow.model === null && sCulledBelow.culled,
    { s0, s1, s1mid, s2, s2mid, sCulledAtEdge, sCulledBelow },
  );

  // cullBelow: 0 keeps coarsest level even at eff = 0
  const defNoCull = {
    levels: [
      { model: "lod1.glb", size: 0.3 },
      { model: "lod2.glb", size: 0.1 },
    ],
    cullBelow: 0,
  };
  const keepTiny = selectLodLevel(defNoCull, 0.0001);
  const keepZero = selectLodLevel(defNoCull, 0);
  check(
    "1e. selectLodLevel with cullBelow: 0 keeps coarsest level",
    keepTiny.level === 2 && keepTiny.model === "lod2.glb" && !keepTiny.culled &&
      keepZero.level === 2 && keepZero.model === "lod2.glb" && !keepZero.culled,
    { keepTiny, keepZero },
  );

  // bias & viewerLodBias scaling (eff = frac * def.bias * viewerLodBias)
  const biasedDef = { ...def, bias: 2 };
  // frac = 0.2, bias = 2, viewerLodBias = 1 -> eff = 0.4 > 0.3 -> Level 0
  const bHi = selectLodLevel(biasedDef, 0.2, 1);
  // frac = 0.2, bias = 2, viewerLodBias = 0.5 -> eff = 0.2 -> Level 1
  const bMid = selectLodLevel(biasedDef, 0.2, 0.5);
  // frac = 0.04, bias = 2, viewerLodBias = 0.2 -> eff = 0.016 <= 0.02 -> culled
  const bCull = selectLodLevel(biasedDef, 0.04, 0.2);
  check(
    "1f. selectLodLevel applies def.bias and viewerLodBias multiplicatively",
    bHi.level === 0 && bMid.level === 1 && bMid.model === "lod1.glb" && bCull.level === -1 && bCull.culled,
    { bHi, bMid, bCull },
  );
}

// ---------------------------------------------------------------------------
// 2. shader validation
// ---------------------------------------------------------------------------
{
  const okShader = {
    lang: 1,
    code: "color = mix(baseColor, vec3(0.2, 0.6, 1.0), 0.5);",
    lit: "scene",
    params: { speed: 1.5, tint: [0.2, 0.6, 1.0] },
    boundsPad: 1.5,
    fallback: "water-matte",
    description: "Gentle tinted surface",
  };
  check("2a. shader valid definition accepted", checkShaderDef("e.shader", okShader) === null);

  const lastInPlot = checkShaderDef("e.shader", { code: "color = vec3(1.0, 0.0, 0.0);", last: true }, { inPlot: true });
  const lastOutside = checkShaderDef("e.shader", { code: "color = vec3(1.0, 0.0, 0.0);", last: true }, { inPlot: false });
  check(
    "2b. shader last: true inside plot refused 'plot-restricted', allowed outside plot",
    lastInPlot?.code === "plot-restricted" && lastOutside === null,
    { lastInPlot, lastOutside },
  );

  const behindCol = checkShaderDef("e.shader", { code: "color = behindColor(uv);" }, { hasBodyOwner: true });
  const behindDep = checkShaderDef("e.shader", { code: "float d = behindDepth(uv); color = vec3(d);" }, { hasBodyOwner: true });
  check(
    "2c. shader behindColor()/behindDepth() on body-owner refused 'shape'",
    behindCol?.code === "shape" && behindDep?.code === "shape",
    { behindCol, behindDep },
  );

  const bigCode = "color = vec3(1.0);\n" + " ".repeat(32769);
  const rBig = checkShaderDef("e.shader", { code: bigCode });
  check(
    "2d. shader code > 32 KiB refused 'bounds'",
    rBig?.code === "bounds",
    rBig,
  );

  const badSyntax = "float x = 1.0;\ncolor = vec3(1.0, ;";
  const rBad = checkShaderDef("e.shader", { code: badSyntax });
  check(
    "2e. invalid shader returns { code: 'shader', line, col } with line/col",
    rBad?.code === "shader" && rBad.line === 2 && typeof rBad.col === "number" && rBad.col >= 1 && typeof rBad.why === "string",
    rBad,
  );
}

// ---------------------------------------------------------------------------
// 3. instances validation & scatterRecipe1 golden vectors
// ---------------------------------------------------------------------------
{
  const ok256 = checkInstancesDef("e.instances", {
    scatter: { recipe: 1, count: 256, shape: "disc", radius: 12 },
    collide: true,
  });
  const bad257 = checkInstancesDef("e.instances", {
    scatter: { recipe: 1, count: 257, shape: "disc", radius: 12 },
    collide: true,
  });
  const ok1000NoCollide = checkInstancesDef("e.instances", {
    scatter: { recipe: 1, count: 1000, shape: "disc", radius: 20 },
    collide: false,
  });
  const badAt257 = checkInstancesDef("e.instances", {
    at: Array.from({ length: 257 }, (_, i) => [i, 0, 0]),
    collide: true,
  });
  check(
    "3a. instances collide: true refuses 257 copies with 'bounds', accepts 256 copies",
    ok256 === null && bad257?.code === "bounds" && ok1000NoCollide === null && badAt257?.code === "bounds",
    { ok256, bad257, ok1000NoCollide, badAt257 },
  );

  const spec = { recipe: 1, count: 5, shape: "disc", radius: 10, scale: [0.8, 1.2], seed: 42 };
  const runA = scatterRecipe1(spec);
  const runB = scatterRecipe1(spec);
  const runDiff = scatterRecipe1({ ...spec, seed: 43 });

  const GOLDEN = [
    { id: "s0", pos: [-7.347467102684516, 0, 2.4748944153206147], yaw: 4.208063088889849, scale: 0.8699255594983697 },
    { id: "s1", pos: [-1.0553246383873596, 0, 7.179522555578767], yaw: 5.437937593985302, scale: 0.9889268220402301 },
    { id: "s2", pos: [3.6882508549569497, 0, -3.3747857789241773], yaw: 1.9289473984589016, scale: 0.878901535179466 },
    { id: "s3", pos: [-2.744386902214563, 0, -6.522368381598515], yaw: 0.02414597930838645, scale: 0.9883127694949507 },
    { id: "s4", pos: [8.681015432895103, 0, 2.8937369688398893], yaw: 0.19815881941307653, scale: 0.9067823947407305 },
  ];

  const approx = (a: number, b: number) => Math.abs(a - b) < 1e-12;
  const matchesGolden = runA.length === 5 && runA.every((item, i) =>
    item.id === GOLDEN[i].id &&
    approx(item.pos[0], GOLDEN[i].pos[0]) &&
    approx(item.pos[1], GOLDEN[i].pos[1]) &&
    approx(item.pos[2], GOLDEN[i].pos[2]) &&
    approx(item.yaw, GOLDEN[i].yaw) &&
    approx(item.scale, GOLDEN[i].scale)
  );
  check(
    "3b. scatterRecipe1 produces deterministic 's0'..'s4' golden vectors",
    matchesGolden && JSON.stringify(runA) === JSON.stringify(runB) && JSON.stringify(runA) !== JSON.stringify(runDiff),
    { runA, runDiff },
  );
}

console.log(`\nPASS: ${passed} checks`);
