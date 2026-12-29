// eyeease-test — the follow camera's eye without pops (client/lib/player/eye-ease.js; R 12-23: "a huge *bonk* on the camera going up that
// little step", and one overshooting move on sitting down). Each path is what the body does, at 30, 60 and 144 fps:
//   EE1 a pop never reaches the eye in one frame, it never passes where it is going, and it is there within half a second
//   EE2 motion that explains itself is followed exactly: no lag on a slope, in a jump, a fall and its landing, on a cart
// Red when: the spring starts with the pop's speed (overshoots), SLACK 0.02 → 1 (the bonk back), the `raw` line gone (the lift leaves the eye behind).
import { suite } from '../gate/suite.ts';
import { easeEye, makeEyeEase, restEye, makeEyeRest } from '../../client/lib/player/eye-ease.js';
const S = suite('eyeease');
type P = [number, number, number]; type Body = (t: number) => { p: P; speed?: number; vy?: number; carried?: boolean };
function run(body: Body, secs: number, fps: number) {
  const s = makeEyeEase(), out: { t: number; p: P; eye: P }[] = [];
  for (let i = 0; i <= secs * fps; i++) { const t = i / fps, b = body(t); out.push({ t, p: b.p, eye: easeEye(s, b.p, 1 / fps, b) as P }); }
  return out;
}
const all = (f: (fps: number) => unknown) => Object.fromEntries([30, 60, 144].map((fps) => [fps, f(fps)]));
const every = (r: Record<string, any>, ok: (x: any) => boolean) => Object.values(r).every(ok);
const round = (x: number) => +x.toFixed(3);

// ---- EE1: pops ----
const step = (h: number, speed: number): Body => (t) => ({ p: [speed * t, t < 0.5 ? 1.5 : 1.5 + h, 0], speed });
const sit: Body = (t) => ({ p: t < 0.5 ? [0, 1.5, 0] : [0.6, 1.05, 0.3], speed: 0 });
for (const [name, body, axis, size] of [['a 10 cm step at a walk', step(0.1, 1.6), 1, 0.1], ['an 80 cm rise at a run', step(0.8, 6), 1, 0.8], ['sitting down 60 cm away', sit, 0, 0.6], ['sitting down 45 cm lower', sit, 1, 0.45]] as const) {
  const r = all((fps) => { const o = run(body, 1.5, fps), end = o.at(-1)!.p[axis], dir = Math.sign(end - o[0].p[axis]); let biggest = 0, over = 0;
    for (let i = 1; i < o.length; i++) { biggest = Math.max(biggest, Math.abs(o[i].eye[axis] - o[i - 1].eye[axis])); over = Math.max(over, dir * (o[i].eye[axis] - end)); }
    const there = o.find((x) => x.t >= 1)!; return { biggest: round(biggest / size), over: round(over), left: round(Math.abs(there.eye[axis] - there.p[axis]) / size) }; });
  S.check(`EE1 ${name}: spread over many frames, never past it, there in half a second`, every(r, (x) => x.biggest <= 0.2 && x.over <= 0.002 && x.left <= 0.02), r);
}

// ---- EE2: motion ----
const G = 16, jump = (t: number) => { const v0 = 5.6, T = 2 * v0 / G, a = t - 0.3; return a <= 0 || a >= T ? { y: 0, vy: 0 } : { y: v0 * a - G * a * a / 2, vy: v0 - G * a }; };
for (const [name, body] of [
  ['a run up and down a 40° slope', (t) => ({ p: [6 * t, 5 * Math.abs(((t + 1) % 2) - 1), 0], speed: 6 })],
  ['a jump and its landing', (t) => { const j = jump(t); return { p: [3 * t, 1.5 + j.y, 0], speed: 3, vy: j.vy }; }],
  ['a cart that pulls away at 8 m/s² to 20 m/s, its rider at speed 0', (t) => ({ p: [t < 2.5 ? 4 * t * t : 25 + 20 * (t - 2.5), 1, 0], speed: 0 })],
  ['a run started and stopped at once', (t) => ({ p: [t < 0.3 ? 0 : t < 1.2 ? 6 * (t - 0.3) : 5.4, 1.5, 0], speed: t < 0.3 || t >= 1.2 ? 0 : 6 })],
] as [string, Body][]) {
  const r = all((fps) => round(Math.max(...run(body, 4, fps).map((x) => Math.hypot(...x.p.map((v, i) => v - x.eye[i]))))));
  S.check(`EE2 ${name}: the eye is where the body puts it`, every(r, (x) => x <= 0.01), r);
}
{ const r = all((fps) => { const x = run((t) => ({ p: [t < 0.5 ? 0 : 5 * (t - 0.5), 1, 0], speed: 0 }), 2, fps).at(-1)!; return round(Math.abs(x.p[0] - x.eye[0])); });
  S.check('EE2 a lift that goes from still to 5 m/s in one frame, its rider at speed 0: the eye has caught up, and stays', every(r, (x) => x <= 0.01), r); }
// ---- EE3: what Tycho's cold read found (12-23) ----
{ const s = makeEyeEase(), dt = 1 / 60; easeEye(s, [0, 1, 0], dt); easeEye(s, [2, 1, 0], dt); const one = easeEye(s, [3, 1, 0], dt)[0];
  S.check('EE3 a second pop right after the first (the seat, then the seated head) is eased as well', one < 0.5, { one }); }
{ const x = run((t) => ({ p: [Math.floor(t / 0.066) * 0.92, 1, 0], speed: 0, carried: true }), 3, 60).at(-1)!; S.check('EE3 a passenger moved 15 times a second is not left behind their own head', Math.abs(x.p[0] - x.eye[0]) < 0.01, x); }
{ const s = makeEyeEase(), dt = 1 / 60; easeEye(s, [0, 1, 0], dt); easeEye(s, [0, 1.5, 0], dt); const held = easeEye(s, [0, 1.5, 0], 0)[1]; easeEye(s, [0, NaN, 0], dt); const after = easeEye(s, [0, 1.5, 0], dt)[1];
  S.check('EE3 a frame of no time keeps the glide, and a bad number lasts its own frame only', held < 1.1 && after > 1 && after < 1.2, { held, after }); }
{ const s = makeEyeEase(); easeEye(s, [0, 1.5, 0], 1 / 60); S.check('EE2 a teleport takes the view along', easeEye(s, [30, 1.5, 0], 1 / 60)[0] === 30, null); }
// ---- EE4: the resting eye (sitting, lying, a held pose) ----
{ const s = makeEyeRest(), dt = 1 / 60, sit = ['sit'], head = (y: number) => () => [0, y, 0]; let at: number[] | null = null;
  for (let i = 0; i < 90; i++) at = restEye(s, sit, head(1 + 0.05 * Math.sin(i)), dt);
  const still = restEye(s, sit, head(1.4), dt)![1], along = restEye(s, sit, head(1.4), dt, true)![1];
  for (let i = 0; i < 90; i++) at = restEye(s, ['lie'], head(0.3), dt);
  const lying = at![1], bad = restEye(s, ['lie', 2], () => [NaN, 0, 0], dt)?.[1], none = restEye(s, ['headless'], () => null, dt);
  S.check('EE4 at rest the eye holds still while the head sways, and goes with it while it is really moving', still < 1.06 && along === 1.4, { still, along });
  S.check('EE4 another pose takes the eye to its head; a bad number keeps the last one; a body without a head has none', Math.abs(lying - 0.3) < 0.01 && bad === lying && none === null, { lying, bad, none }); }
S.done();
