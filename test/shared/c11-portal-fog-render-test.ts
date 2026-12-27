// test/shared/c11-portal-fog-render-test.ts — C-11 portal, fog-volume, picture.sheet, particle-effect:<k>, and render extensions.
// @ts-nocheck
import assert from "node:assert/strict";
import {
  checkPortalDef,
  checkFogVolumeDef,
  checkPictureSheetDef,
  evalPictureSheetFrame,
  checkParticleEffectKey,
  checkRenderExtras,
  evalRenderMaxDistance,
  RENDER_STAND_IN_MODES,
} from "../../shared/c11-validate.js";

let passed = 0;
function check(name: string, cond: boolean, detail?: any) {
  assert.equal(cond, true, `${name}: ${JSON.stringify(detail)}`);
  passed++;
  console.log(`ok   ${name}`);
}

// 1. portal: self-loop refused, missing `to` refused, empty `layers: []` refused, valid portal accepted
{
  const selfLoop = checkPortalDef("e-door.portal", { to: "e-door" }, { entityId: "e-door" });
  const missingTo = checkPortalDef("e-door.portal", { reach: 10 }, { entityId: "e-door" });
  const emptyLayers = checkPortalDef("e-door.portal", { to: "e-dest", layers: [] }, { entityId: "e-door" });
  const badReach = checkPortalDef("e-door.portal", { to: "e-dest", reach: 50 }, { entityId: "e-door" });
  const badPriority = checkPortalDef("e-door.portal", { to: "e-dest", priority: 20 }, { entityId: "e-door" });
  const badTint = checkPortalDef("e-door.portal", { to: "e-dest", tint: 0x1000000 }, { entityId: "e-door" });
  const valid = checkPortalDef(
    "e-door.portal",
    { to: "e-dest", reach: 15, tint: 0x1b2438, layers: ["structure", "props", 7], important: true, priority: 4 },
    { entityId: "e-door" },
  );

  check(
    "1. portal refuses self-loop (loop), missing to (schema), empty layers (shape), out-of-range bounds, and accepts valid portal",
    selfLoop?.code === "loop" &&
      missingTo?.code === "schema" &&
      emptyLayers?.code === "shape" &&
      badReach?.code === "bounds" &&
      badPriority?.code === "bounds" &&
      badTint?.code === "bounds" &&
      valid === null,
    { selfLoop, missingTo, emptyLayers, badReach, badPriority, badTint, valid },
  );
}

// 2. fog-volume: missing sibling zone refused `needs`, bounds checked, valid fog-volume accepted
{
  const noZone = checkFogVolumeDef("e-fog.fog-volume", { density: 0.5 }, { hasZone: false });
  const badDensity = checkFogVolumeDef("e-fog.fog-volume", { density: 12 }, { hasZone: true });
  const badEdgeFade = checkFogVolumeDef("e-fog.fog-volume", { edgeFade: 0.001 }, { hasZone: true });
  const badFalloff = checkFogVolumeDef("e-fog.fog-volume", { heightFalloff: -15 }, { hasZone: true });
  const badEmissive = checkFogVolumeDef("e-fog.fog-volume", { emissiveStrength: 11 }, { hasZone: true });
  const badColor = checkFogVolumeDef("e-fog.fog-volume", { color: -1 }, { hasZone: true });
  const valid = checkFogVolumeDef(
    "e-fog.fog-volume",
    { density: 0.4, color: 0x88aacc, emissive: 0x112233, emissiveStrength: 1.5, edgeFade: 0.3, heightFalloff: -2.5 },
    { hasZone: true },
  );
  const validDefaults = checkFogVolumeDef("e-fog.fog-volume", {}, { hasZone: true });

  check(
    "2. fog-volume refuses missing sibling zone (needs), enforces bounds, and accepts valid configs",
    noZone?.code === "needs" &&
      badDensity?.code === "bounds" &&
      badEdgeFade?.code === "bounds" &&
      badFalloff?.code === "bounds" &&
      badEmissive?.code === "bounds" &&
      badColor?.code === "bounds" &&
      valid === null &&
      validDefaults === null,
    { noZone, badDensity, badEdgeFade, badFalloff, badEmissive, badColor, valid, validDefaults },
  );
}

// 3. picture.sheet validation + evalPictureSheetFrame for once, loop, pingpong, hold
{
  const overflow = checkPictureSheetDef("e-sprite.picture.sheet", {
    cols: 4,
    rows: 2,
    clips: { run: { from: 6, count: 4, fps: 8, loop: "loop" } },
  });
  const badDir = checkPictureSheetDef("e-sprite.picture.sheet", {
    cols: 4,
    rows: 4,
    directions: 2,
    clips: { idle: { from: 0, count: 2 } },
  });

  const validSheet = {
    cols: 4,
    rows: 4,
    directions: 4,
    clips: {
      "clip-loop": { from: 2, count: 4, fps: 4, loop: "loop" },
      "clip-once": { from: 4, count: 3, fps: 2, loop: "once" },
      "clip-hold": { from: 8, count: 3, fps: 2, loop: "hold" },
      "clip-ping": { from: 0, count: 4, fps: 4, loop: "pingpong" },
    },
  };
  const sheetOk = checkPictureSheetDef("e-sprite.picture.sheet", validSheet);

  // loop: from=2, count=4, fps=4 -> frames at t=0, 0.25, 0.5, 0.75, 1.0, 1.25 => 2, 3, 4, 5, 2, 3
  const loopFrames = [0, 0.25, 0.5, 0.75, 1.0, 1.25].map((t) => evalPictureSheetFrame(validSheet, "clip-loop", t));
  // once: from=4, count=3, fps=2 -> frames at t=0, 0.5, 1.0, 5.0 => 4, 5, 6, 6
  const onceFrames = [0, 0.5, 1.0, 5.0].map((t) => evalPictureSheetFrame(validSheet, "clip-once", t));
  // hold: from=8, count=3, fps=2 -> frames at t=0, 0.5, 1.0, 10.0 => 8, 9, 10, 10
  const holdFrames = [0, 0.5, 1.0, 10.0].map((t) => evalPictureSheetFrame(validSheet, "clip-hold", t));
  // pingpong: from=0, count=4, fps=4 -> period=6 steps: 0, 1, 2, 3, 2, 1, 0, 1
  const pingFrames = [0, 0.25, 0.5, 0.75, 1.0, 1.25, 1.5, 1.75].map((t) => evalPictureSheetFrame(validSheet, "clip-ping", t));

  check(
    "3. picture.sheet refuses from+count > cols*rows (bounds) & bad directions, and evalPictureSheetFrame handles loop/once/hold/pingpong",
    overflow?.code === "bounds" &&
      badDir?.code === "shape" &&
      sheetOk === null &&
      JSON.stringify(loopFrames) === JSON.stringify([2, 3, 4, 5, 2, 3]) &&
      JSON.stringify(onceFrames) === JSON.stringify([4, 5, 6, 6]) &&
      JSON.stringify(holdFrames) === JSON.stringify([8, 9, 10, 10]) &&
      JSON.stringify(pingFrames) === JSON.stringify([0, 1, 2, 3, 2, 1, 0, 1]),
    { overflow, badDir, sheetOk, loopFrames, onceFrames, holdFrames, pingFrames },
  );
}

// 4. particle-effect:<k>: "inherit" and "clear" refused `conflict`, slug format checked
{
  const inheritErr = checkParticleEffectKey("@world.particle-effect:inherit", "inherit");
  const clearErr = checkParticleEffectKey("@world.particle-effect:clear", "clear");
  const badSlug = checkParticleEffectKey("@world.particle-effect:Bad_Key", "Bad_Key");
  const validSlug = checkParticleEffectKey("@world.particle-effect:ember-burst", "ember-burst");

  check(
    "4. particle-effect:<k> refuses reserved weather keys 'inherit' and 'clear' (conflict), rejects invalid slugs, accepts valid slug",
    inheritErr?.code === "conflict" &&
      clearErr?.code === "conflict" &&
      badSlug?.code === "schema" &&
      validSlug === null,
    { inheritErr, clearErr, badSlug, validSlug },
  );
}

// 5. render extensions: mask: "hide-behind" inside plot refused `plot-restricted`, standIn 4 modes, view/shadows/maxDistance
{
  const maskInPlot = checkRenderExtras("e-occluder.render", { mask: "hide-behind" }, { inPlot: true });
  const maskOutsidePlot = checkRenderExtras("e-occluder.render", { mask: "hide-behind" }, { inPlot: false });
  const maskNoneInPlot = checkRenderExtras("e-occluder.render", { mask: "none" }, { inPlot: true });

  const standInResults = RENDER_STAND_IN_MODES.map((m) => checkRenderExtras("e-prop.render", { standIn: m }));
  const badStandIn = checkRenderExtras("e-prop.render", { standIn: "wireframe" });
  const badView = checkRenderExtras("e-prop.render", { view: "ghost" });
  const badCast = checkRenderExtras("e-prop.render", { castShadows: true });
  const badReceive = checkRenderExtras("e-prop.render", { receiveShadows: "on" });
  const badDist = checkRenderExtras("e-prop.render", { maxDistance: 0.1 });
  const validFull = checkRenderExtras("e-prop.render", {
    standIn: "fade",
    view: "wearer-hidden",
    castShadows: "double-sided",
    receiveShadows: true,
    mask: "none",
    maxDistance: 120,
  }, { inPlot: true });

  check(
    "5. render extensions refuse mask:'hide-behind' in plots (plot-restricted), accept all 4 standIn modes, and validate enums/bounds",
    maskInPlot?.code === "plot-restricted" &&
      maskOutsidePlot === null &&
      maskNoneInPlot === null &&
      standInResults.every((r) => r === null) &&
      badStandIn?.code === "shape" &&
      badView?.code === "shape" &&
      badCast?.code === "shape" &&
      badReceive?.code === "shape" &&
      badDist?.code === "bounds" &&
      validFull === null,
    { maskInPlot, maskOutsidePlot, maskNoneInPlot, standInResults, badStandIn, badView, badCast, badReceive, badDist, validFull },
  );
}

// 6. evalRenderMaxDistance: sphere-surface distance check invariant under entity scale
{
  const maxD = 20;
  // Base entity: center at (0,0,0), radius 2.
  // Surface distance 19.5 -> cam at x = 2 + 19.5 = 21.5 -> visible (true)
  // Surface distance 20.5 -> cam at x = 2 + 20.5 = 22.5 -> culled (false)
  const baseIn = evalRenderMaxDistance([21.5, 0, 0], [0, 0, 0], 2, maxD);
  const baseOut = evalRenderMaxDistance([22.5, 0, 0], [0, 0, 0], 2, maxD);

  // Scaled 5x entity: center at (0,0,0), radius 10.
  // Same surface distances 19.5 (cam at x = 29.5) and 20.5 (cam at x = 30.5) -> identical results!
  const scaledIn = evalRenderMaxDistance([29.5, 0, 0], [0, 0, 0], 10, maxD);
  const scaledOut = evalRenderMaxDistance([30.5, 0, 0], [0, 0, 0], 10, maxD);

  // Camera inside bounding sphere -> always visible
  const inside = evalRenderMaxDistance([1, 0, 0], [0, 0, 0], 10, maxD);

  check(
    "6. evalRenderMaxDistance uses sphere-surface distance (dist - r <= maxDistance), invariant under entity scale",
    baseIn === true && baseOut === false && scaledIn === true && scaledOut === false && inside === true,
    { baseIn, baseOut, scaledIn, scaledOut, inside },
  );
}

console.log(`\n${passed} c11-portal-fog-render checks passed`);
