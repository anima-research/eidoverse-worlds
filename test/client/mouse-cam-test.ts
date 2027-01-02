// mouse-cam-test.ts — pure unit contract for client/lib/player/mouse-cam.js:
// dynamic over-the-shoulder offset (scales with zoom and drawn avatar width), drawn-width measurement & caching,
// smooth lerp convergence on M toggle, and camera-to-body ray distance filtering.
//   BUN_RUNTIME_TRANSPILER_CACHE_PATH=0 bun test/client/mouse-cam-test.ts
import { suite } from '../gate/suite.ts';
import {
  DEFAULT_HALF_WIDTH,
  MIN_HALF_WIDTH,
  MAX_HALF_WIDTH,
  createWidthCache,
  measureAvatarHalfWidth,
  orbitShoulderOffset,
  mouseCamShoulderOffset,
  stepMouseCamBlend,
  cameraShoulderFrame,
  minAimRayDistance,
} from '../../client/lib/player/mouse-cam.js';

const S = suite('mouse-cam');
const check = (name: string, ok: unknown, detail?: unknown) => S.check(name, ok, detail);

// ---- Drawn-width measurement, caching, scale refresh, and fallback
{
  const cache = createWidthCache();
  const box = { min: { x: 0, y: 0, z: 0 }, max: { x: 0, y: 0, z: 0 } };
  let calls = 0;
  const sceneA = {};
  const humanoid = {
    userScale: 1,
    vrm: { scene: sceneA },
    bodyHalfWidth: () => 0.35,
    visualBounds: (b: typeof box) => {
      calls++;
      b.min = { x: -0.45, y: 0, z: -0.25 };
      b.max = { x: 0.45, y: 1.7, z: 0.25 };
      return b;
    },
  };
  const hw1 = measureAvatarHalfWidth(humanoid, cache, box);
  const hw2 = measureAvatarHalfWidth(humanoid, cache, box);
  check('drawn width reads visualBounds horizontal half-extent and caches per avatar/scene/scale',
    Math.abs(hw1 - 0.45) < 1e-6 && hw2 === hw1 && calls === 1,
    JSON.stringify({ hw1, hw2, calls }));

  // Changing userScale invalidates the cache and re-measures
  humanoid.userScale = 2;
  humanoid.visualBounds = (b: typeof box) => {
    calls++;
    b.min = { x: -0.9, y: 0, z: -0.5 };
    b.max = { x: 0.9, y: 3.4, z: 0.5 };
    return b;
  };
  const hwScaled = measureAvatarHalfWidth(humanoid, cache, box);
  check('drawn width refreshes when userScale changes',
    Math.abs(hwScaled - 0.9) < 1e-6 && calls === 2,
    JSON.stringify({ hwScaled, calls }));

  // Wide non-humanoid avatar (e.g. cloud / worm / tigerbee): uses max(dx, dz) / 2
  const wide = {
    userScale: 1,
    vrm: { scene: {} },
    bodyHalfWidth: () => 0.35,
    visualBounds: (b: typeof box) => {
      b.min = { x: -0.6, y: 0, z: -1.4 };
      b.max = { x: 0.6, y: 1.2, z: 1.4 };
      return b;
    },
  };
  const hwWide = measureAvatarHalfWidth(wide, cache, box);
  check('drawn width handles wide/long avatars via max horizontal half-extent',
    Math.abs(hwWide - 1.4) < 1e-6, JSON.stringify({ hwWide }));

  // Unloaded mesh falls back to bodyHalfWidth * scale and does not lock cache as measured
  const unloaded = {
    userScale: 1.5,
    vrm: { scene: {} },
    bodyHalfWidth: () => 0.4,
    visualBounds: () => null,
  };
  const hwFallback = measureAvatarHalfWidth(unloaded, cache, box);
  check('missing mesh bounds falls back to bodyHalfWidth * scale without sticking cache',
    Math.abs(hwFallback - 0.6) < 1e-6 && cache.measured === false,
    JSON.stringify({ hwFallback, measured: cache.measured }));

  // Null avatar falls back to DEFAULT_HALF_WIDTH, and extreme values are clamped
  const huge = { userScale: 1, vrm: { scene: {} }, visualBounds: (b: typeof box) => { b.min = { x: -10, y: 0, z: -10 }; b.max = { x: 10, y: 2, z: 10 }; return b; } };
  const tiny = { userScale: 1, vrm: { scene: {} }, visualBounds: (b: typeof box) => { b.min = { x: -0.06, y: 0, z: -0.06 }; b.max = { x: 0.06, y: 0.2, z: 0.06 }; return b; } };
  check('null avatar uses default and extreme widths clamp to [MIN_HALF_WIDTH, MAX_HALF_WIDTH]',
    measureAvatarHalfWidth(null) === DEFAULT_HALF_WIDTH
    && measureAvatarHalfWidth(huge, createWidthCache(), box) === MAX_HALF_WIDTH
    && measureAvatarHalfWidth(tiny, createWidthCache(), box) === MIN_HALF_WIDTH);
}

// ---- Dynamic over-the-shoulder offset: grows with zoom distance and drawn width, clears avatar at all zooms
{
  const narrowClose = mouseCamShoulderOffset(2.2, 0.35);
  const narrowMid = mouseCamShoulderOffset(4.2, 0.35);
  const narrowFar = mouseCamShoulderOffset(12.0, 0.35);
  const wideMid = mouseCamShoulderOffset(4.2, 1.3);
  const fpOffset = mouseCamShoulderOffset(0.35, 0.5);

  check('mouse-cam shoulder offset grows monotonically with zoom distance (close < mid < far)',
    narrowClose < narrowMid && narrowMid < narrowFar && narrowFar > 1.8,
    JSON.stringify({ narrowClose, narrowMid, narrowFar }));
  check('mouse-cam shoulder offset grows with avatar drawn width (wide > narrow) and clears wide half-width',
    wideMid > narrowMid && wideMid > 1.3 + 0.3,
    JSON.stringify({ narrowMid, wideMid }));
  check('mouse-cam shoulder offset fades to 0 at first-person distance',
    fpOffset === 0 && mouseCamShoulderOffset(0.8, 0.4) < mouseCamShoulderOffset(1.4, 0.4),
    JSON.stringify({ fpOffset, midFade: mouseCamShoulderOffset(0.8, 0.4), full: mouseCamShoulderOffset(1.4, 0.4) }));
  // Verify avatar right edge clears screen center across close/mid/far zoom for humanoid & wide avatars
  const clears = [
    [2.2, 0.4], [4.2, 0.4], [12.0, 0.4], [16.0, 0.4],
    [2.2, 0.7], [4.2, 0.7], [12.0, 0.7],
    [2.5, 1.3], [6.0, 1.3], [12.0, 1.3],
  ].every(([d, hw]) => mouseCamShoulderOffset(d, hw) > hw + 0.25);
  check('shoulder offset leaves > 0.25 m clearance past drawn right edge across close/mid/far zoom and wide bodies', clears);
}

// ---- Smooth lerp convergence on M toggle & cameraShoulderFrame blending
{
  let b = 0;
  const samples: number[] = [];
  for (let i = 0; i < 60; i++) {
    b = stepMouseCamBlend(b, true, 1 / 60);
    if (i === 0 || i === 10 || i === 59) samples.push(b);
  }
  const enteredSmoothly = samples[0] > 0 && samples[0] < 0.2 && samples[1] > samples[0] && samples[1] < 0.9 && samples[2] > 0.99;
  for (let i = 0; i < 90; i++) b = stepMouseCamBlend(b, true, 1 / 60);
  const snappedOn = b === 1;
  for (let i = 0; i < 150; i++) b = stepMouseCamBlend(b, false, 1 / 60);
  const snappedOff = b === 0;
  check('blend eases smoothly from 0 to 1 on entry and converges cleanly to 0 on exit',
    enteredSmoothly && snappedOn && snappedOff,
    JSON.stringify({ samples, snappedOn, snappedOff }));

  const f0 = cameraShoulderFrame({ camDist: 4.2, halfWidth: 0.7, blend: 0 });
  const f1 = cameraShoulderFrame({ camDist: 4.2, halfWidth: 0.7, blend: 1 });
  check('cameraShoulderFrame matches legacy orbit at blend=0 and full Mouse cam at blend=1',
    Math.abs(f0.offset - orbitShoulderOffset(4.2)) < 1e-6 && f0.lookFraction === 0.5
    && Math.abs(f1.offset - mouseCamShoulderOffset(4.2, 0.7)) < 1e-6 && f1.lookFraction === 1,
    JSON.stringify({ f0, f1 }));
}

// ---- Camera-to-body ray distance filtering
{
  const cam = { x: 1.2, y: 2.0, z: 4.2 };
  const dir = { x: 0, y: 0, z: -1 };
  const body = { x: 0, y: 0, z: 0 };
  const unlockedMin = minAimRayDistance(cam, dir, body, { locked: false, near: 0.15 });
  const lockedMin = minAimRayDistance(cam, dir, body, { locked: true, near: 0.15 });
  const fpMin = minAimRayDistance({ x: 0, y: 1.6, z: -0.16 }, dir, body, { locked: true, near: 0.15 });
  check('unlocked ray keeps NEAR=0.15; locked third-person skips occluders between camera and body; first-person keeps NEAR',
    unlockedMin === 0.15 && Math.abs(lockedMin - 4.05) < 1e-6 && fpMin === 0.15,
    JSON.stringify({ unlockedMin, lockedMin, fpMin }));

  // Looking down at a cup on a table from first person and from 60 deg above must not skip the cup
  const aimAt = (from: { x: number; y: number; z: number }, to: { x: number; y: number; z: number }) => {
    const dx = to.x - from.x, dy = to.y - from.y, dz = to.z - from.z;
    const dist = Math.hypot(dx, dy, dz);
    return { dir: { x: dx / dist, y: dy / dist, z: dz / dist }, dist };
  };
  const cup = { x: 0, y: 0.87, z: -0.7 };
  const fpCam = { x: 0, y: 1.6, z: -0.16 };
  const fpRay = aimAt(fpCam, cup);
  const fpCupMin = minAimRayDistance(fpCam, fpRay.dir, body, { locked: true, near: 0.15 });
  const aboveCam = { x: 1.2, y: 4.9, z: 2.3 };
  const aboveRay = aimAt(aboveCam, cup);
  const aboveCupMin = minAimRayDistance(aboveCam, aboveRay.dir, body, { locked: true, near: 0.15 });
  check('looking down at a cup in front of the player hits in first person and from 60 deg above',
    fpCupMin === 0.15 && fpCupMin < fpRay.dist && aboveCupMin < aboveRay.dist,
    JSON.stringify({ fpCupMin, fpDist: +fpRay.dist.toFixed(3), aboveCupMin: +aboveCupMin.toFixed(3), aboveDist: +aboveRay.dist.toFixed(3) }));
}

S.done();
