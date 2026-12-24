// bun test/water/splash-test.ts — which bodies ring the water and throw it, and how hard (shared/splash-logic.js). Pure.
// Ported from socketteer's splash test in #265.
import { makeSplashTracker, SPLASH, SPLASH_EFFECT, weakestRing } from "../../shared/splash-logic.js";
import { effectProblem } from "../../shared/particle-effects.js";
import { suite } from "../gate/suite.ts";
const { check, done } = suite("splash");

const surfaceAt = (x: number) => (x < 50 ? 0 : null);   // water at x < 50, its surface at 0; dry land beyond
const run = (frames: (i: number) => any[], n: number, dt = 1 / 60) => {
  const out = { ripples: [] as number[][], splashes: [] as number[][], at: [] as number[] };
  const T = makeSplashTracker(surfaceAt, {
    ripple: (x: number, z: number, s: number) => { out.ripples.push([x, z, s]); out.at.push(i * dt); },
    splash: (x: number, y: number, z: number, p: number, vx: number, vz: number) => out.splashes.push([x, y, z, p, vx, vz]),
  });
  let i = 0;
  for (; i < n; i++) T.update(frames(i), dt);
  return { ...out, T };
};
const body = (key: string, root: number[], parts: Record<string, number[]> = {}, swimming = false) => ({ key, root, height: 1.7, parts, swimming });

{ // hips dropping from 1 m, straight down, at 60 fps and through slow frames (the GPU look's 135 ms stall: a crossing
  // that ends deeper than DEEP, or farther than JUMP, is still a fall in)
  const bad = ([[6, 1 / 60], [6, 0.135], [16, 0.135]] as const).map(([v, dt]) => {
    const r = run((i) => [body("a", [0, 1 - i * v * dt - 0.9, 0], { hips: [0, 1 - i * v * dt, 0] })], Math.ceil(3 / (v * dt)) + 1, dt);
    const s = r.splashes[0];
    const ok = r.splashes.length === 1 && s[3] > 0.6 && Math.abs(s[1]) < 1e-9 && s[0] === 0 && r.ripples.some(([x, z, st]) => x === 0 && z === 0 && st > 0.8);
    return ok ? null : `${v} m/s in ${dt.toFixed(3)} s frames: ${JSON.stringify(r.splashes)}`; }).filter(Boolean);
  check("SP1 a body falling in splashes once, hard, at the surface where it went in, and rings it there, at 60 fps and in a 135 ms frame", bad.length === 0, bad);
}
{ // the same fall, the hips re-posed every 4th frame (a far body: remotes.js lodTick)
  const r = run((i) => { const k = i - (i % 4); return [body("a", [0, 1 - k * 0.1 - 0.9, 0], { hips: [0, 1 - k * 0.1, 0] })]; }, 20);
  check("SP2 …a far body re-posed every 4th frame splashes as hard, not 4× (its speed is over the time since its last pose)",
    r.splashes.length === 1 && r.splashes[0][3] > 0.6 && r.splashes[0][3] < 1, r.splashes);
}
{
  const r = run((i) => [body("a", [0, -0.9, 0], { hips: [0, 0.3 - i * 0.01, 0] })], 60);
  check("SP3 lowered slowly (wading in, sitting down): rings the water, throws none", r.splashes.length === 0 && r.ripples.length >= 1, r.splashes.length);
}
{ // a hand stroking down through the surface at 2.5 m/s, every 0.8 s
  const hand = (i: number) => { const ph = (i % 48) / 48; return [0, ph < 0.5 ? 0.3 - ph * 2.4 : -0.9 + (ph - 0.5) * 2.4, 0]; };
  const r = run((i) => [body("a", [0, -1.3, 0], { rightHand: hand(i) }, true)], 48 * 5);
  check("SP4 a swimmer's stroke throws a little water each time", r.splashes.length >= 4 && r.splashes.length <= 5 && r.splashes.every((s) => s[3] < 0.4), r.splashes.map((s) => +s[3].toFixed(2)));
}
{
  const quiet: [string, (i: number) => any[]][] = [
    ["a body snapping into the water (a load, a teleport)", (i) => [body("t", i < 10 ? [0, 3, 0] : [0, -0.9, 0], { hips: i < 10 ? [0, 3.9, 0] : [0, 0, 0], leftFoot: i < 10 ? [0, 3, 0] : [0, -0.9, 0] })]],
    ["a diver deep under the surface", (i) => [body("d", [0, -3, 0], { hips: [0, -2 - i * 0.1, 0] })]],
    ["a body falling on dry land", (i) => [body("l", [60, 1 - i * 0.1, 0], { hips: [60, 1.9 - i * 0.1, 0] })]],
    ["a body walking beside the water, feet above it", (i) => [body("x", [i * 0.03, 0.5, 0])]],
  ];
  const loud = quiet.map(([what, f]) => { const r = run(f, 30); return r.splashes.length + r.ripples.length ? `${what}: ${r.splashes.length} splashes, ${r.ripples.length} rings` : null; }).filter(Boolean);
  check("SP5 nothing troubles the water: a teleport into it, a diver deep under it, a fall on dry land, a walk beside it", loud.length === 0, loud);
}
{ // a swimmer at 1.2 m/s and at 3 m/s for 5 s
  const r = run((i) => [body("s", [i * 0.02, -1.3, 0], {}, true)], 300), fast = run((i) => [body("s", [i * 0.05, -1.3, 0], {}, true)], 300);
  const xs = r.ripples.map((p) => p[0]);
  check("SP6 a swimmer leaves a wake behind it, along its way, stronger when it goes faster",
    r.ripples.length >= 10 && r.ripples.length <= 16 && xs.every((x, i) => i === 0 || x > xs[i - 1]) && Math.min(...fast.ripples.map((p) => p[2])) > Math.max(...r.ripples.map((p) => p[2])) - 1e-9, r.ripples.length);
}
{ // a wader at 1.5 m/s, feet in the water; and running at 5 m/s, where the distance comes round every 0.09 s
  const r = run((i) => { const x = i * 0.025; return [body("w", [x, -0.5, 0], { leftFoot: [x, -0.45, 0.1], rightFoot: [x, -0.45, -0.1] })]; }, 240);
  const runr = run((i) => { const x = (i * 5) / 60; return [body("r", [x, -0.5, 0], { leftFoot: [x, -0.45, 0.1] })]; }, 120);
  const gap = Math.min(...runr.at.slice(1).map((v, i) => v - runr.at[i]));
  check(`SP7 a wader sheds rings at its legs, never closer than ${SPLASH.WAKE_MIN_GAP} s apart even running`,
    r.ripples.length >= 8 && r.ripples.some((p) => p[1] === 0.1) && r.ripples.some((p) => p[1] === -0.1) && runr.at.length >= 8 && gap >= SPLASH.WAKE_MIN_GAP - 1e-9, { gap });
}
{
  const r = run(() => [body("i", [0, -1, 0])], 60 * 10);
  check("SP8 a body standing in the water rings it faintly now and then", r.ripples.length >= 3 && r.ripples.length <= 9 && r.ripples.every((p) => p[2] < 0.25), r.ripples.length);
}
{
  const r = run((i) => (i < 30 ? [body("g", [0, -1, 0])] : []), 60);
  check("SP9 a body that leaves is forgotten", r.T.size === 0);
}
{ // the GPU look's fall (12-14): 5 impact rings, then ~143 faint landing rings over 1.6 s, into ripples.js's 48 slots
  const RIPPLE = { LIFE: 3.5, DECAY: 1.1 };   // ripples.js RIPPLE
  const slots = Array.from({ length: 48 }, () => ({ z: -1e6, w: 0, impact: false }));
  const add = (now: number, w: number, impact = false) => Object.assign(slots[weakestRing(slots, now, RIPPLE)], { z: now, w, impact });
  for (let k = 0; k < 5; k++) add(0, 1, true);
  for (let k = 0; k < 143; k++) add(0.2 + (1.4 * k) / 143, 0.25);
  const kept = slots.filter((r) => r.impact).length;
  check("SP10 a fall's strong impact rings outlast its many faint landing rings in the 48-ring buffer (the weakest gives up its slot, not the oldest)", kept === 5, { kept });
}
{ // a wader walking at 1.5 m/s, one frame each of a non-finite step and root, and a hand's non-finite x as it goes in: refused where they enter, the wake goes on
  const bad = (i: number) => (i === 10 ? NaN : 1 / 60);
  const out: number[][] = []; const T = makeSplashTracker(() => 0, { ripple: (x: number, z: number, s: number) => out.push([x, z, s]), splash: (...a: number[]) => out.push(a.slice(0, 6)) });
  for (let i = 0; i < 300; i++) { const x = i * 1.5 / 60;   // a hand going in on the frame its x is NaN; one standing still (idle rings) whose root is NaN from 1 s on
    T.update([body("a", i === 20 ? [NaN, -0.5, 0] : [x, -0.5, 0], { leftFoot: [x, -0.8, 0] }), body("b", [5, -0.5, 0], { rightHand: [i === 8 ? NaN : 5, 0.3 - i * 0.04, 0] }),
      body("c", i < 60 ? [-5, -0.5, 0] : [NaN, -0.5, 0])], bad(i)); if (i === 40) out.push([0, 0, -1]); }
  const after = out.slice(out.findIndex((r) => r[2] === -1) + 1);
  const { mock } = await import("bun:test"); mock.module(`${import.meta.dir}/../../client/lib/core.js`, () => import("../stubs/core-stub.mjs"));
  const R = await import("../../client/lib/realize/ripples.js"); const made = R.ripplesMade(); R.addRipple(NaN, 0, 1); R.addRipple(0, Infinity, 1); R.addRipple(0, 0, NaN); const refused = R.ripplesMade() === made; R.addRipple(1, 0, 0.5);
  check("SP12 a non-finite step, root or part is refused where it enters the tracker, and a non-finite ring where it enters the water's buffer: nothing non-finite reaches a ring, and the wake rings on after",
    out.every((r) => r.every(Number.isFinite)) && after.length >= 3 && refused && R.ripplesMade() === made + 1, { rings: out.length, after: after.length, refused });
}
check("SP11 the splash's drops are a particle-effect document the door accepts (the same rules as any stored effect)", effectProblem(SPLASH_EFFECT) === null, effectProblem(SPLASH_EFFECT));
done();
