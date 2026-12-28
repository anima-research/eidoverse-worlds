// plateanchor — where a nameplate hangs (client/lib/avatar/plate-anchor.js, the functions nameplate.js calls; this drives those very
// functions, then nameplate.js's own _measurePlateRest/_placePlate/_measureOwnClear against a real THREE rig).
//
//   BUN_RUNTIME_TRANSPILER_CACHE_PATH=0 bun test/client/plate-anchor-test.ts
//
// What must hold (Basis's constants):
//   the crown — eye + 1.35·(eye − head); no eyes → head + 0.45·(head − hips); the mesh top counts, capped at
//     head + 1.8·(that span); no head/hips → nothing;
//   the gap — 5% of height, 3–15 cm;
//   standing / sitting — over the live hips at the rest hips→crown height; sitting lowers it with the hips; a head
//     raised above where the hips say wins; ground-sitting is not lying;
//   lying — under 50% of rest head height it blends over the head (head + head span + gap), fully by 30%, continuously;
//   smoothing — Y chases at 1 − exp(−dt/τ) with a 2 cm dead zone, frame-rate independent, never overshoots;
//   standing is rigid — idle/walk/run/jump (setClip's slot) hang it at the rest crown over the root whatever the hips
//     do; only a posture change eases; a gesture, held pose or ragdoll keeps the live anchor;
//   the real Nameplate methods (on an Avatar) — the rest crown measured in model units, scaled live, written in the ROOT's frame (turned,
//     moved, scaled), the old 1.95 with nothing to measure, and the own-body clearance measured from the new anchor;
//   the plate's size and fade (plate-size.js) — see its section at the end.

import { plugin } from 'bun';
import { stubResolve } from '../harness/stub.ts';
import { fileURLToPath } from 'node:url';
import { suite } from "../gate/suite.ts";
const here = (f: string) => fileURLToPath(new URL(f, import.meta.url));
plugin({
  name: 'client-stubs',
  setup(b) {
    stubResolve(b, /^(\.\.?\/)+core\.js$/, () => ({ path: here('../stubs/core-stub.mjs') }));
    stubResolve(b, /^(\.\.?\/)+assets\.js$/, () => ({ path: here('../stubs/assets-stub.mjs') }));
    stubResolve(b, /^(\.\.?\/)+(render\/)?load-work\.js$/, () => ({ path: here('../stubs/load-work-stub.mjs') }));
  },
});

const PA: any = await import('../../client/lib/avatar/plate-anchor.js');
const { crownEstimate, plateGap, plateAnchor, lieAmount, smoothY, TAU, DEAD } = PA;

const S = suite("plateanchor");
const check = (name: string, ok: unknown, detail?: unknown) => S.check(name, ok, detail);
const near = (a: number, b: number, eps = 1e-9) => Math.abs(a - b) <= eps;
const J = (x: any) => JSON.stringify(x, (_k, v) => typeof v === 'number' ? +v.toFixed(4) : v);

console.log('crown:');
{
  // a 1.7 m-ish human: hips 0.95, head bone 1.50, eyes 1.58 → eye crown 1.58 + 1.35·0.08 = 1.688
  const c = crownEstimate({ hips: 0.95, head: 1.5, eye: 1.58 });
  check('eyes: crown = eye + 1.35·(eye − head)', !!c && near(c.crown, 1.688), J(c));
  check('...headSpan = crown − head, hipsToCrown = crown − hips', !!c && near(c.headSpan, 0.188) && near(c.hipsToCrown, 0.738), J(c));
  const n = crownEstimate({ hips: 0.95, head: 1.5 });
  check('no eyes: crown = head + 0.45·(head − hips)', !!n && near(n.crown, 1.5 + 0.45 * 0.55), J(n));
  const under = crownEstimate({ hips: 0.95, head: 1.5, eye: 1.45 });
  check('eyes at/under the head bone are ignored (the no-eye fallback)', !!under && near(under.crown, n.crown), J(under));
  const low = crownEstimate({ hips: 0.95, head: 1.5, eye: 1.58, boundsTop: 1.65 });
  check('a mesh top under the eye crown does not lower it', !!low && near(low.crown, 1.688), J(low));
  const hair = crownEstimate({ hips: 0.95, head: 1.5, eye: 1.58, boundsTop: 1.78 });
  check('big hair within the cap raises it to the mesh top', !!hair && near(hair.crown, 1.78), J(hair));
  // cap = head + 1.8·(1.688 − 1.5) = 1.8384
  const tent = crownEstimate({ hips: 0.95, head: 1.5, eye: 1.58, boundsTop: 2.4 });
  check('a crown of tentacles is capped at head + 1.8·span', !!tent && near(tent.crown, 1.5 + 1.8 * 0.188), J(tent));
  check('no hips / no head / head under hips → null', crownEstimate({ hips: null, head: 1.5 }) === null
    && crownEstimate({ hips: 0.9, head: undefined }) === null && crownEstimate({ hips: 1, head: 0.5 }) === null);
}

console.log('gap:');
check('5% of a 1.7 m body = 8.5 cm', near(plateGap(1.7), 0.085));
check('a 40 cm body gets the 3 cm floor', near(plateGap(0.4), 0.03));
check('a 5 m body gets the 15 cm ceiling', near(plateGap(5), 0.15));

const rest = { ...crownEstimate({ hips: 0.95, head: 1.5, eye: 1.58 }), restHeadAboveFeet: 1.5 - 0.08 };
const gap = plateGap(1.688);

console.log('standing / sitting:');
{
  const a = plateAnchor({ hips: [0.1, 0.95, -0.2], head: [0.1, 1.5, -0.18], feetY: 0.08, rest, s: 1, gap });
  check('standing at rest: y = crown + gap', near(a.p[1], 1.688 + gap), J(a));
  check('...x/z are the HIPS\', not the head\'s', near(a.p[0], 0.1) && near(a.p[2], -0.2), J(a));
  check('...and it is not lying', a.lie === 0);
  const bob = plateAnchor({ hips: [0, 0.95, 0], head: [0.03, 1.47, 0.04], feetY: 0.08, rest, s: 1, gap });
  check('a nod (head down/forward, hips still) does not move it', near(bob.p[1], a.p[1]) && near(bob.p[0], 0) && near(bob.p[2], 0), J(bob));
  // ground-sitting (sitting_on_ground): hips ~0.2, head ~0.8 above the floor; feet on the floor
  const sit = plateAnchor({ hips: [0, 0.2, 0.05], head: [0, 0.78, 0.1], feetY: 0.06, rest, s: 1, gap });
  // the legs fold, so the hips drop 0.75 but the head only 0.72: here the head term (head + span) is the higher by 3 cm
  check('sitting on the ground: comes down with the body (max(hips + hips→crown, head + span) + gap)',
    near(sit.p[1], Math.max(0.2 + rest.hipsToCrown, 0.78 + rest.headSpan) + gap) && sit.p[1] < 1.1, J(sit));
  check('...and ground-sitting is NOT lying (head ~51% of rest height)', sit.lie === 0, J(sit));
  const reach = plateAnchor({ hips: [0, 0.95, 0], head: [0, 1.75, 0], feetY: 0.08, rest, s: 1, gap });
  check('a head raised above where the hips put it wins (head + span + gap)', near(reach.p[1], 1.75 + rest.headSpan + gap), J(reach));
  const big = plateAnchor({ hips: [0, 1.9, 0], head: [0, 3.0, 0], feetY: 0.16, rest, s: 2, gap: plateGap(1.688 * 2) });
  check('scale 2: every rest length doubles', near(big.p[1], 1.9 + 2 * rest.hipsToCrown + plateGap(3.376)), J(big));
}

console.log('per frame, no allocation (review 09-30 N2):');
{
  const args = { hips: [0, 0.15, 0], head: [0.7, 0.18, 0.02], feetY: 0.1, rest, s: 1, gap, lift: 0.1 };
  const want = plateAnchor(args), out = { p: [9, 9, 9], lie: 9 };
  const got = (plateAnchor as any)(args, out);
  check('an `out` is written and returned (the caller reuses one per body)', got === out && J(out) === J(want), `${J(got)} vs ${J(want)}`);
}

console.log('lying:');
{
  // lying on the back along +x: head at x=0.7, 0.18 above the floor; hips at x=0, 0.15
  const lie = plateAnchor({ hips: [0, 0.15, 0], head: [0.7, 0.18, 0.02], feetY: 0.1, rest, s: 1, gap });
  check('lying (head 6% of rest): fully over the head', lie.lie === 1 && near(lie.p[0], 0.7) && near(lie.p[2], 0.02), J(lie));
  check('...at head + head span + gap, not a torso-length above', near(lie.p[1], 0.18 + rest.headSpan + gap), J(lie));
  check('...which is well under the Basis answer (hips + hips→crown)', lie.p[1] < 0.15 + rest.hipsToCrown + gap - 0.3, J(lie));
  check('lieAmount: 0 at ≥50%, 1 at ≤30%, between in between', lieAmount(0.5, 1) === 0 && lieAmount(0.3, 1) === 1
    && lieAmount(0.4, 1) > 0.4 && lieAmount(0.4, 1) < 0.6 && lieAmount(0.9, 1) === 0 && lieAmount(0, 1) === 1);
  // MEASURED on sitting_on_ground: the head sits at ~40% of its rest height above the
  // feet — inside the head-height band — but the torso is upright (head over hips ~0.9 of rest)
  const gsit = plateAnchor({ hips: [0, 0.1, 0.05], head: [0, 0.58, 0.1], feetY: 0.06, rest, s: 1, gap });
  check('sitting on the ground with the head at 37% of rest is NOT lying (the torso is upright)', gsit.lie === 0 && near(gsit.p[0], 0) && near(gsit.p[2], 0.05), J(gsit));
  const bow = plateAnchor({ hips: [0, 0.95, 0], head: [0.5, 1.0, 0], feetY: 0.08, rest, s: 1, gap });
  check('a deep bow (torso over, head still high) is not lying', bow.lie === 0, J(bow));
  check('lieAmount with the torso gate: low head + fallen torso = 1; low head + upright torso = 0',
    lieAmount(0.2, 1, 0.1, 0.55) === 1 && lieAmount(0.2, 1, 0.5, 0.55) === 0);
  // lying down as a continuous motion: head drops and slides out to x=0.7 while hips drop — the anchor must glide
  let prev: number[] | null = null, worst = 0, mono = true, lastLie = 0;
  for (let i = 0; i <= 400; i++) {
    const t = i / 400;
    const hips = [0, 0.95 - 0.8 * t, 0], head = [0.7 * t, 1.5 - 1.32 * t, 0];
    const a = plateAnchor({ hips, head, feetY: 0.08, rest, s: 1, gap });
    if (prev) worst = Math.max(worst, Math.hypot(a.p[0] - prev[0], a.p[1] - prev[1], a.p[2] - prev[2]));
    if (a.lie < lastLie - 1e-12) mono = false;
    prev = a.p; lastLie = a.lie;
  }
  // a hard switch at 50% would jump by the whole stand→lie difference at that frame (~0.3–0.4 m)
  const at50 = (lieState: number) => { const t = (1.5 - 0.08 - 0.5 * 1.42) / 1.32;
    const hips = [0, 0.95 - 0.8 * t, 0], head = [0.7 * t, 1.5 - 1.32 * t, 0];
    const st = Math.max(hips[1] + rest.hipsToCrown, head[1] + rest.headSpan) + gap, ly = head[1] + rest.headSpan + gap;
    return Math.hypot(head[0] - hips[0], ly - st) * lieState; };
  check('lying down is a glide: no step > 2 cm across 400 frames (a snap would be one big step)', worst < 0.02,
    `worst ${worst.toFixed(4)} m; a snap at 50% would step ${at50(1).toFixed(3)} m`);
  check('...and the blend only ever grows as the head goes down', mono);
}

console.log('smoothing:');
{
  check('first frame lands on the target', smoothY(null, 1.3, 1 / 60) === 1.3);
  check('inside the 2 cm dead zone it holds still', smoothY(1.0, 1.0 + DEAD * 0.9, 1 / 60) === 1.0 && smoothY(1.0, 1.0 - 0.019, 1 / 60) === 1.0);
  const one = smoothY(0, 1, TAU, { dead: 0 });
  check('one τ closes 1 − 1/e of the gap (dead 0)', near(one, 1 - Math.exp(-1), 1e-12), `${one}`);
  let y = 0; for (let i = 0; i < 10; i++) y = smoothY(y, 1, TAU / 10, { dead: 0 });
  check('frame-rate independent: 10 steps of τ/10 = one step of τ', near(y, one, 1e-12), `${y} vs ${one}`);
  let z = 0, over = false; for (let i = 0; i < 600; i++) { z = smoothY(z, -0.5, 1 / 60); if (z < -0.5) over = true; }
  check('never overshoots, and settles within the dead zone', !over && Math.abs(z + 0.5) <= DEAD + 1e-9, `${z}`);
  const edgeIn = smoothY(0, DEAD, 1 / 60), edgeOut = smoothY(0, DEAD + 1e-7, 1 / 60);
  check('continuous at the dead zone\'s edge (no pop)', near(edgeIn, edgeOut, 1e-6), `${edgeIn} ${edgeOut}`);
  let q = 1.688, frames = 0; while (Math.abs(q - 1.0) > 0.05 && frames < 600) { q = smoothY(q, 1.0, 1 / 90); frames++; }
  check('a sit (−0.69 m) is within 5 cm in under half a second', frames / 90 < 0.5, `${(frames / 90).toFixed(3)} s`);
}

console.log('seen from above (owner, 10-01: "offsets away from the avatar when seen from above"):');
{
  // A pinhole camera at `eye` looking at the plate, no roll. Screen y of a point = (X − eye)·up / (X − eye)·fwd —
  // the same projection the renderer makes, written out here so the test does not borrow the function's own algebra.
  const sub = (a: number[], b: number[]) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
  const dot = (a: number[], b: number[]) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const norm = (a: number[]) => { const l = Math.hypot(a[0], a[1], a[2]); return [a[0] / l, a[1] / l, a[2] / l]; };
  const cross = (a: number[], b: number[]) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  // a 1.7 m body: plate 8.5 cm over the crown, head ~19 cm tall (radius 9.4), a world-size pill 0.134 m tall
  const plate = [0.3, 1.773, -0.2], drop = 0.085, headR = 0.094, halfH = 0.067;
  const view = (pitchDeg: number, yawDeg = 30, dist = 3) => {
    const p = pitchDeg * Math.PI / 180, y = yawDeg * Math.PI / 180;
    const eye = [plate[0] + dist * Math.cos(p) * Math.sin(y), plate[1] + dist * Math.sin(p), plate[2] + dist * Math.cos(p) * Math.cos(y)];
    const fwd = norm(sub(plate, eye));
    const right = norm(cross(fwd, [0, 1, 0])), up = cross(right, fwd);
    return { eye, up, fwd };
  };
  const lift = (v: any, o: any = {}) => PA.plateViewLift?.({ ...v, plate, drop, headR, halfH, ...o });
  // the clearance it promises, measured independently: the lifted plate's bottom edge vs the head's top on screen, less
  // the stand-off it has at eye level (drop − halfH: positive for a near plate, an overlap for one grown for range)
  const margin = (v: any, d: number, hh = halfH) => {
    const P = [plate[0] + v.up[0] * d, plate[1] + v.up[1] * d, plate[2] + v.up[2] * d];
    const H = [plate[0], plate[1] - drop - headR, plate[2]];   // the head, a ball under the crown
    const rp = sub(P, v.eye), rh = sub(H, v.eye);
    return (dot(rp, v.up) - hh) / dot(rp, v.fwd) - (dot(rh, v.up) + headR + drop - hh) / dot(rh, v.fwd);
  };
  check('plateViewLift exists', typeof PA.plateViewLift === 'function');
  check('eye level: no lift at all', lift(view(0)) === 0, String(lift(view(0))));
  check('a grown plate (taller than the gap) at eye level: still no lift — eye level is left exactly as it was',
    lift(view(0), { halfH: 0.2 }) === 0, String(lift(view(0), { halfH: 0.2 })));
  check('looking UP at a plate: no lift', lift(view(-25)) === 0);
  const l45 = lift(view(45)), l89 = lift(view(89));
  check('45° down: lifted, and the bottom edge stands off the head by its eye-level gap exactly (the least lift that does)',
    l45 > 0.01 && Math.abs(margin(view(45), l45)) < 1e-9, `lift ${l45} margin ${margin(view(45), l45)}`);
  check('near-vertical: lifted about a head-radius + the gap (and clears it)',
    l89 > 0.15 && l89 < headR + drop + 0.01 && Math.abs(margin(view(89), l89)) < 1e-9, `lift ${l89}`);
  check('...and without the lift the plate WOULD overlap the head there', margin(view(89), 0) < -0.05 && margin(view(45), 0) < 0);
  let mono = true, worst = 0, prev = 0, okAll = true;
  for (let i = 0; i <= 890; i++) {
    const v = view(i / 10), d = lift(v);
    if (d < prev - 1e-12) mono = false;
    worst = Math.max(worst, Math.abs(d - prev)); prev = d;
    if (margin(v, d) < -1e-9) okAll = false;
  }
  check('0° → 89°: grows only, in steps under 2 mm per 0.1° (no pop), clearing the head at every pitch', mono && worst < 0.002 && okAll,
    `mono ${mono} worst ${worst} clears ${okAll}`);
  let spread = 0; const ref = lift(view(60, 0));
  for (let yd = 0; yd < 360; yd += 7) spread = Math.max(spread, Math.abs(lift(view(60, yd)) - ref));
  check('orbiting around the body at a fixed pitch: the lift does not change (no jitter)', spread < 1e-9, String(spread));
  check('a closer camera above (1.2 m) still clears', Math.abs(margin(view(70, 30, 1.2), lift(view(70, 30, 1.2)))) < 1e-9);
  const behind = view(45); behind.fwd = behind.fwd.map((x: number) => -x);
  check('plate behind the camera: no lift', lift(behind) === 0);
}

// ---- nameplate.js's real methods on an Avatar, a real THREE rig ------------------------------------------------
console.log('avatar.js:');
{
  const { THREE } = await import('../stubs/core-stub.mjs');
  const { Avatar } = await import('../../client/lib/avatar/avatar.js');
  const { Nameplate } = await import('../../client/lib/avatar/nameplate.js');
  // a missing method is a no-op, so against the parent (a plate fixed at 1.95, set once) every check below reports
  // its own red instead of the section dying on the first call
  const call = (o: any, m: string, ...a: any[]) => (typeof o[m] === 'function' ? o[m](...a) : undefined);
  const sprite = () => { const l = new THREE.Sprite(); l.position.y = 1.95; return l; };
  const rig = ({ eyes = true, hair = 1.8, hipsHead = true } = {}) => {
    const root = new THREE.Group(), scene = new THREE.Group();
    root.add(scene);
    const B = (y: number, parent: any) => { const b = new THREE.Bone(); b.position.y = y; parent.add(b); return b; };
    const hips = B(0.95, scene), spine = B(0.3, hips), head = B(0.25, spine);
    const le = B(0.08, head), re = B(0.08, head); le.position.x = 0.03; re.position.x = -0.03;
    const lf = B(-0.87, hips), rf = B(-0.87, hips); lf.position.x = 0.1; rf.position.x = -0.1;
    // a plain mesh as the body's top (a 'hair' box whose top is at `hair`)
    const box = new THREE.Mesh(new THREE.BoxGeometry(0.3, 0.2, 0.3));
    box.position.y = hair - 0.1; scene.add(box);
    const bones: any = hipsHead ? { hips, head, leftEye: eyes ? le : null, rightEye: eyes ? re : null, leftFoot: lf, rightFoot: rf } : {};
    const humanoid = { getRawBoneNode: (n: string) => bones[n] ?? null, getNormalizedBoneNode: () => null };
    const self: any = Object.assign(Object.create(Avatar.prototype), { vrm: { scene, humanoid }, root });
    self.plate = Object.assign(Object.create(Nameplate.prototype), { a: self, label: sprite(), _plateOff: null });   // nameplate.js
    self.plate._plateRest = call(self.plate, '_measurePlateRest');
    return { self, root, scene, hips, head, spine };
  };
  const { self, root, hips } = rig();
  const r = self._plateRest;
  // eyes at 1.58 → eye crown 1.688; hair box top 1.8 ≤ cap 1.8384 → crown 1.8
  check('rest crown from the real rig: the hair top (within the cap)', !!r && near(r.crown, 1.8, 1e-6), J(r));
  check('...rest head above feet = head − feet', !!r && near(r.restHeadAboveFeet, 1.5 - 0.08, 1e-6), J(r));
  call(self.plate, '_placePlate', 1 / 60);
  const g = plateGap(1.8 - 0.08);
  check('standing: the plate hangs at crown + gap, over the hips', near(self.label.position.y, 1.8 + g, 1e-6) && near(self.label.position.x, 0, 1e-9), J(self.label.position));
  // walk the root away, turn it, scale it ×1.5: the plate stays in the root frame at the same local spot
  root.position.set(5, 2, -3); root.rotation.y = 1.1; root.scale.setScalar(1.5);
  self.plate._plateOff = null; call(self.plate, '_placePlate', 1 / 60);
  const gw = plateGap((1.8 - 0.08) * 1.5);
  check('root moved, turned, ×1.5: local y = crown + gap/1.5 (the gap is world metres)', near(self.label.position.y, 1.8 + gw / 1.5, 1e-6), J(self.label.position));
  check('...local x/z still over the hips', near(self.label.position.x, 0, 1e-6) && near(self.label.position.z, 0, 1e-6), J(self.label.position));
  root.position.set(0, 0, 0); root.rotation.y = 0; root.scale.setScalar(1); self.plate._plateOff = null;
  // sit: hips drop 0.6 and shift forward 0.1; the plate eases there (not a snap), and a root move does NOT ease
  call(self.plate, '_placePlate', 1 / 60);
  const standY = self.label.position.y;
  hips.position.set(0, 0.35, 0.1);
  call(self.plate, '_placePlate', 1 / 90);
  check('sit: x/z follow at once, y eases (not a snap)', near(self.label.position.z, 0.1, 1e-6) && self.label.position.y < standY && self.label.position.y > standY - 0.3,
    J(self.label.position));
  for (let i = 0; i < 120; i++) call(self.plate, '_placePlate', 1 / 90);
  check('...and settles to hips + hips→crown + gap (within the dead zone)', Math.abs(self.label.position.y - (0.35 + (1.8 - 0.95) + g)) <= DEAD + 1e-4, J(self.label.position));
  const settled = self.label.position.y;
  root.position.y = 3; call(self.plate, '_placePlate', 1 / 90); root.position.y = 0;
  check('a root move (stairs, a lift) does not make it trail', near(self.label.position.y, settled, 1e-6), `${self.label.position.y} vs ${settled}`);
  // lie: the whole body lies flat along +x, 0.15 above the floor (hips turned −90° about z; legs go to −x)
  hips.position.set(0, 0.15, 0); hips.rotation.z = -Math.PI / 2;
  for (let i = 0; i < 200; i++) call(self.plate, '_placePlate', 1 / 90);
  const headW = new THREE.Vector3(); self.vrm.humanoid.getRawBoneNode('head').getWorldPosition(headW);
  check('lying: over the head, at head + head span + gap', near(self.label.position.x, headW.x, 1e-6)
    && Math.abs(self.label.position.y - (headW.y + (1.8 - 1.5) + g)) <= DEAD + 1e-4 && headW.x > 0.5, `${J(self.label.position)} head ${J(headW)}`);
  // the own-body clearance is measured from where the plate hangs — its column, not the root's
  const clearRoot = (() => { self.label.position.set(0, 1.8 + g, 0); return self.plate._measureOwnClear(); })();
  const clearOff = (() => { self.label.position.set(0.6, 1.8 + g, 0); return self.plate._measureOwnClear(); })();
  check('own-body clearance is measured from the plate\'s own x/z (moved 0.6 m → the hair is farther)', clearOff > clearRoot + 0.2, `${clearRoot} → ${clearOff}`);

  // SEEN FROM ABOVE, on the real rig: _liftPlateForView slides the placed plate along THIS camera's up, in world, and
  // writes it back in the root's frame (turned and scaled here, so a local-vs-world slip shows)
  {
    const A = rig(); const a = A.self, rt = A.root;
    rt.position.set(2, 0, -1); rt.rotation.y = 0.7; rt.scale.setScalar(1.2);
    a.label.scale.set(0.9, 0.9 * 76 / 512, 1); a.label.userData.pillH = 64 / 512;
    call(a.plate, '_placePlate', 1 / 60);
    const placed = a.label.position.clone();
    const cam = new THREE.PerspectiveCamera(55, 16 / 9, 0.05, 500);
    const plateW = () => rt.localToWorld(a.label.position.clone());
    const aim = (pitchDeg: number, dist = 3) => {
      const P = rt.localToWorld(placed.clone()), p = pitchDeg * Math.PI / 180;
      cam.position.set(P.x + dist * Math.cos(p) * 0.6, P.y + dist * Math.sin(p), P.z + dist * Math.cos(p) * 0.8);
      cam.lookAt(P); cam.updateMatrixWorld(true);
    };
    aim(0); a.label.position.copy(placed); call(a.plate, '_liftPlateForView', cam);
    check('eye level: the real plate does not move', a.label.position.distanceTo(placed) < 1e-9, J(a.label.position));
    aim(80); a.label.position.copy(placed); const before = plateW(); call(a.plate, '_liftPlateForView', cam);
    const moved = plateW().sub(before), camUp = new THREE.Vector3(0, 1, 0).applyQuaternion(cam.quaternion);
    check('from 80° above: moved along the camera\'s up, in WORLD (root turned and ×1.2)', moved.length() > 0.1 && moved.clone().normalize().dot(camUp) > 1 - 1e-9,
      `${J(moved)} · up ${J(camUp)}`);
    // the screen check a browser probe once made (that probe is gone; this rig is synthetic): the pill's bottom edge
    // projects above the head bone
    const s = rt.getWorldScale(new THREE.Vector3()).y, hh = 0.9 * s * (64 / 512) / 2;
    const bottom = plateW().addScaledVector(camUp, -hh).project(cam);
    const headP = A.head.getWorldPosition(new THREE.Vector3()).project(cam);
    const crownP = rt.localToWorld(new THREE.Vector3(0, a._plateRest.crown, 0)).project(cam);
    check('...and its bottom edge is above the head on screen (the crown too)', bottom.y > headP.y && bottom.y > crownP.y - 1e-9,
      `bottom ${bottom.y.toFixed(4)} head ${headP.y.toFixed(4)} crown ${crownP.y.toFixed(4)}`);
    rt.position.set(0, 0, 0); rt.rotation.y = 0; rt.scale.setScalar(1);
  }

  // FIRST PERSON (owner, 10-01: "make it invisible in first-person mode"): your own plate is for other eyes — hidden
  // in a headset (hideLabel, xr.js) and in desktop first person (firstPersonView, controller.js)
  {
    const a = rig().self;
    check('third person: the own plate shows', a.ownPlateHidden === false, String(a.ownPlateHidden));
    a.firstPersonView = true;
    check('desktop first person: hidden', a.ownPlateHidden === true, String(a.ownPlateHidden));
    a.firstPersonView = false; a.hideLabel = true;
    check('presenting in VR: hidden', a.ownPlateHidden === true);
    a.hideLabel = false;
    check('back to third person: shows again', a.ownPlateHidden === false);
  }

  const none = rig({ hipsHead: false });
  call(none.self.plate, '_placePlate', 1 / 60);
  check('no hips/head bones: over the rest mesh top + gap', near(none.self.label.position.y, 1.8 + plateGap(1.8), 1e-6), J(none.self.label.position));
  const bare: any = Object.assign(Object.create(Avatar.prototype), { vrm: { scene: new THREE.Group() }, root: new THREE.Group() });
  bare.plate = Object.assign(Object.create(Nameplate.prototype), { a: bare, label: sprite() });
  bare.plate._plateRest = call(bare.plate, '_measurePlateRest'); call(bare.plate, '_placePlate', 1 / 60);
  check('nothing to measure at all: the old fixed 1.95', near(bare.label.position.y, 1.95), J(bare.label.position));
  const noeye = rig({ eyes: false, hair: 1.0 });
  check('no eye bones, mesh under the head: head + 0.45·(head − hips)', near(noeye.self._plateRest?.crown, 1.5 + 0.45 * 0.55, 1e-6), J(noeye.self._plateRest));

  // THE JUMP (owner, 10-01: "big noticeable lag on the nameplate on jumping"). Standing — idle, walking, running,
  // jumping, falling — the plate rides the REST crown over the root, rigidly: the jump clip's crouch, tuck and landing
  // move the hips under it and it does not move. Only a posture change (stand ↔ sit ↔ lie) eases. Driven through the
  // real setClip (the controller and remotes.js both call it with the wire's clip), so the slot it records is the one
  // the plate reads.
  {
    const J2 = rig(); const a = J2.self, hp = J2.hips, rt = J2.root;
    a.actions = {};
    const g2 = plateGap(1.8 - 0.08), restY = 1.8 + g2;
    call(a, 'setClip', 'idle'); call(a.plate, '_placePlate', 1 / 60);
    check('standing (idle): the plate at the rest crown + gap', near(a.label.position.y, restY, 1e-6), J(a.label.position));
    call(a, 'setClip', 'jump');
    let dev = 0, hipsMin = Infinity;
    for (let i = 0; i <= 72; i++) {   // 0.8 s at 90 Hz: crouch (hips −0.3), tuck (+0.1 over rest), land (−0.2), stand
      const t = i / 72;
      hp.position.y = 0.95 + (t < 0.2 ? -0.3 * Math.sin(t / 0.2 * Math.PI / 2) : t < 0.6 ? -0.3 + 0.4 * (t - 0.2) / 0.4 : t < 0.8 ? 0.1 - 0.3 * (t - 0.6) / 0.2 : -0.2 + 0.2 * (t - 0.8) / 0.2);
      hp.position.z = 0.05 * Math.sin(t * Math.PI);
      rt.position.y = 1.2 * Math.sin(Math.min(1, t / 0.9) * Math.PI);   // the root's own arc
      hipsMin = Math.min(hipsMin, hp.position.y);
      call(a.plate, '_placePlate', 1 / 90);
      dev = Math.max(dev, Math.abs(a.label.position.y - restY));
    }
    check('jump: the hips drop 0.3 m and rise again, the root arcs — the plate does not move relative to the root',
      dev <= 1e-6 && hipsMin <= 0.651, `max deviation ${dev.toFixed(4)} m (hips min ${hipsMin.toFixed(3)})`);
    for (const slot of ['walk', 'run']) {
      call(a, 'setClip', slot); hp.position.y = 0.95 - 0.08; call(a.plate, '_placePlate', 1 / 90);
      check(`${slot}: the stride's hip bob does not move it either`, near(a.label.position.y, restY, 1e-6), J(a.label.position));
    }
    rt.position.set(0, 0, 0);
    // stand → sit: eases down to the live sitting anchor
    call(a, 'setClip', 'sit'); hp.position.set(0, 0.35, 0.1);
    call(a.plate, '_placePlate', 1 / 90);
    check('stand → sit: y eases (not a snap)', a.label.position.y < restY - 0.01 && a.label.position.y > restY - 0.3, J(a.label.position));
    for (let i = 0; i < 120; i++) call(a.plate, '_placePlate', 1 / 90);
    const sitY = 0.35 + (1.8 - 0.95) + g2;
    check('...and settles over the sitting hips (within the dead zone)', Math.abs(a.label.position.y - sitY) <= DEAD + 1e-4, J(a.label.position));
    // sit → stand: eases back up, and lands ON the rest height (no dead-zone residual while standing)
    call(a, 'setClip', 'idle'); hp.position.set(0, 0.95, 0);
    call(a.plate, '_placePlate', 1 / 90);
    const up1 = a.label.position.y;
    check('sit → stand: y eases back up (not a snap)', up1 > sitY && up1 < restY - 0.05, `${up1}`);
    for (let i = 0; i < 200; i++) call(a.plate, '_placePlate', 1 / 90);
    check('...and lands on the rest crown + gap exactly (no 2 cm short)', near(a.label.position.y, restY, 1e-4), J(a.label.position));
    // a gesture, a held pose or a fall owns the body: those keep the live anchor (a bow, a crouch, a tumble)
    a.onceAnim = { action: null, until: Infinity }; hp.position.y = 0.95 - 0.4;
    for (let i = 0; i < 200; i++) call(a.plate, '_placePlate', 1 / 90);
    check('a gesture playing: the plate follows the live hips (it came down)', a.label.position.y < restY - 0.3, J(a.label.position));
    a.onceAnim = null; hp.position.y = 0.95;
    for (let i = 0; i < 200; i++) call(a.plate, '_placePlate', 1 / 90);
    a._limp = true; hp.position.y = 0.3;
    for (let i = 0; i < 200; i++) call(a.plate, '_placePlate', 1 / 90);
    check('limp (a ragdoll fall): the live anchor too', a.label.position.y < restY - 0.3, J(a.label.position));
    a._limp = false;
    call(a, 'setClip', 'lie');
    check('setClip records the asked-for slot even when the body has no clip for it (lie falls back to idle)', a.postureSlot === 'lie', String(a.postureSlot));
  }
}

// ---- a wall hides a name, and who is looked at
console.log('walls and looking:');
{
  const { THREE, camera } = await import('../stubs/core-stub.mjs') as any, { Nameplate } = await import('../../client/lib/avatar/nameplate.js'), C = await import('../../client/lib/colliders.js'), { lookedAt } = await import('../../client/lib/avatar/looked-at.js'), { lookRamp } = await import('../../client/lib/avatar/plate-size.js');
  const root = new THREE.Group(), label = new THREE.Sprite(); label.position.y = 1.9;
  const from = (x: number, y: number, z: number) => { camera.position.set(x, y, z); camera.quaternion.identity(); camera.updateMatrixWorld(true); }, stand = (z: number) => { root.position.set(0, 0, z); root.updateMatrixWorld(true); };
  const seen = () => Object.assign(Object.create(Nameplate.prototype), { a: { root }, label, _sight: null, _sightAt: 0 })._inSight(1000);
  const mesh = (w: number, h: number, d: number, at: number[], more = {}) => { const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), new THREE.MeshBasicMaterial(more)); m.position.fromArray(at); return m; };
  const put = (parts: any[], z: number, how: any = {}) => { const g = new THREE.Group(); g.add(...parts); g.position.z = z; Object.assign(g.userData, how.userData); how.turn?.(g); if (how.scale) g.scale.fromArray(how.scale); if (how.hidden) g.visible = false; g.updateMatrixWorld(true); C.removeCollider('t'); C.fitCollider('t', g, { localFrame: true, collide: how.collide }); return seen(); };
  const GLASS = { transparent: true, opacity: 0.3, depthWrite: false };
  from(0, 1.7, 0); stand(-18); const open = seen();
  // a wall as a builder places one: a block (the camera goes through it), long and thin
  const block = { userData: { noCamCollide: true } }, wall = () => [mesh(60, 3, 0.1, [0, 1.5, 0])];
  const got: Record<string, any> = { behind: put(wall(), -17.6, block), half: put(wall(), -9, block), before: put(wall(), -18.6, block) };
  from(15.6, 1.7, -9); got.aslant = put(wall(), -17.6, block); from(0, 1.7, 0);
  got.low = put([mesh(60, 1.7, 0.1, [0, 0.85, 0])], -17.6, block); got.pane = put([mesh(6, 3, 0.1, [0, 1.5, 0], GLASS)], -9, block);
  // a house of one model, its front wall with a window in it: the walls stop the eye, the glass doesn't
  const house = (win: boolean) => [mesh(8, 0.1, 8, [0, 0, 0]), mesh(3, 3, 0.1, [-2.5, 1.5, 4]), mesh(3, 3, 0.1, [2.5, 1.5, 4]), mesh(2, 3, 0.1, [0, 1.5, 4], win ? GLASS : {})];
  got.window = put(house(true), -18, { collide: 'exact' }); got.houseWall = put(house(false), -18, { collide: 'exact' });
  got.chair = put([mesh(0.6, 0.1, 0.6, [0, 0.5, 0]), mesh(0.1, 2.4, 0.1, [0.25, 1.2, -0.25])], -18, { collide: 'box' });
  const ball = (r: number) => new THREE.Mesh(new THREE.SphereGeometry(r, 128, 128), new THREE.MeshBasicMaterial());   // 32,000 triangles: its box answers
  // a 1 m cube a builder stretched into a wall across the line, along x or (turned a quarter) along z; hidden; and one stretched far to the side of where it stands
  const cube = () => [mesh(1, 1, 1, [0, 0.5, 0])], turn = (g: any) => { g.rotation.y = Math.PI / 2; };
  got.stretched = put(cube(), -17.6, { ...block, scale: [10, 3, 0.1] }); got.stretchedAlongZ = put(cube(), -17.6, { ...block, scale: [0.1, 3, 10], turn }); got.hidden = put(wall(), -9, { ...block, hidden: true });
  { const g = new THREE.Group(); g.add(mesh(1, 1, 1, [0, 0.5, 0])); g.scale.set(0.1, 3, 60); g.position.set(0, 0, -45); g.updateMatrixWorld(true); C.removeCollider('t'); C.fitCollider('t', g, { localFrame: true }); from(6, 1.7, -18); stand(-18); root.position.x = -6; root.updateMatrixWorld(true); got.farEnd = seen(); from(0, 1.7, 0); stand(-18); }
  got.big = put([ball(3)], -9, { collide: 'box' }); got.inBig = put([ball(3)], -18, { collide: 'box' }); got.eyeInBig = put([ball(3)], 0, { collide: 'box' }); C.removeCollider('t');
  C.fitStructureBoxes('s', [{ x0: -4, x1: 4, y0: 0, y1: 3, z0: -0.1, z1: 0.1 }], { position: [0, 0, -17.6] }); got.structure = seen(); C.removeStructureBoxes('s');
  const want = { behind: false, half: false, before: true, aslant: false, low: true, pane: true, window: true, houseWall: false, chair: true, stretched: false, stretchedAlongZ: false, hidden: true, farEnd: false, big: false, inBig: true, eyeInBig: true, structure: false };
  check('a name is seen or not as a whole: walls near and far, straight on and aslant, hide it; glass, a low wall, a wall behind and the chair they sit in do not', open && J(got) === J(want), J(got));
  // the plate itself, through its own update(): each setting, near and far, looked at or not, with and without a wall
  { const { setNamesMode, namesMode, setReveal } = await import('../../client/lib/avatar/name-reveal.js'), was = performance.now, first = namesMode(); let t = 5e6; performance.now = () => t;
    const show = (x: number, z: number, more: any = {}) => { const body = new THREE.Group(); body.position.set(x, 0, z); body.updateMatrixWorld(true); const l = new THREE.Sprite(new THREE.SpriteMaterial()), dots = new THREE.Sprite(new THREE.SpriteMaterial()); l.position.y = 1.9; body.add(l);
      const p = Object.assign(Object.create(Nameplate.prototype), { a: { id: 'wren', root: body, userScale: 1 }, label: l, typing: dots, bubble: null, _typingUntil: Infinity, _typingDrawAt: Infinity, _ownClear: 0.4, _looked: 0, _sight: false, _sightAt: t, _shown: 0, _placePlate() {}, _liftPlateForView() {} });
      if (more.wall) C.fitStructureBoxes('s', [{ x0: -40, x1: 40, y0: 0, y1: 4, z0: -0.1, z1: 0.1 }], { position: [0, 0, z + 0.4] }); setReveal('key', !!more.held);
      for (let i = 0; i < 60; i++) { t += 16.7; p.update(1 / 60, t); } C.removeStructureBoxes('s'); setReveal('key', false); t += 1000;
      return `${l.visible && l.material.opacity > 0.9 ? 'name' : '-'} ${dots.visible && dots.material.opacity > 0 ? 'dots' : '-'} ${l.visible && l.userData.cardVis > 0.1 ? 'card' : '-'}`; };
    const table: Record<string, string[]> = {}; from(0, 1.7, 0);
    for (const m of ['always', 'range', 'looking', 'never']) { setNamesMode(m); t += 1000; table[m] = [show(3, -10), show(3, -10, { wall: true }), show(3, -10, { held: true }), show(3, -10, { held: true, wall: true }), show(6, -25 - 20, {}), show(0, -45)]; }
    setNamesMode(first); performance.now = was;
    const ALL = 'name dots card', NO = '- - -', CARD = '- - card', FAR = 'name - card';   // dots end at 38 m, as before
    const wantT = { always: [ALL, NO, ALL, NO, FAR, FAR], range: [ALL, NO, ALL, NO, NO, NO], looking: [CARD, NO, ALL, NO, NO, FAR], never: [CARD, NO, ALL, NO, NO, NO] };
    check('the plate in every setting: beside the crosshair at 10 m; that behind a wall; N held; N and a wall; 45 m off; 45 m off and looked at', J(table) === J(wantT), J(table)); }
  // the crosshair (no mouse has moved). Far bodies update every second or fourth frame (remotes.js)
  const run = (people: [number, number, number][], gone = 240) => { const at = people.map((p) => ({ p, v: 0, dt: 0 })), t0 = (run as any).t = ((run as any).t ?? 0) + 1e5; from(0, 1.7, 0);
    for (let f = 1; f <= 240; f++) at.forEach((o, i) => { const [x, d, every] = o.p; o.dt += 1 / 60; if (f % every || (i === 0 && f > gone)) return; o.v = lookRamp(o.v, lookedAt(o, new THREE.Vector3(x, 0, -d), new THREE.Vector3(x, 1.9, -d), d, 1, t0 + f * 16.7), o.dt); o.dt = 0; });
    return at.map((o) => +o.v.toFixed(2)); };
  const looks = [run([[0, 12, 2], [3, 5, 1]]), run([[0.2, 25, 4], [3, 12, 2]]), run([[0, 6, 1], [0, 12, 2]]), run([[0, 12, 1], [0, 6, 2]]), run([[0, 6, 1], [0, 12, 2]], 120).slice(1)];
  check('looked at: whoever is in line, however far and whoever else is about; of two in line the nearer; and when they go, the one behind', J(looks) === J([[1, 0], [1, 0], [1, 0], [0, 1], [1]]), J(looks));
}

// ============================================================ the plate's size, fade and reveal against world distance (from platesize-test)
// client/lib/avatar/plate-size.js, the function nameplate.js calls every frame: world-sized up close, capitals held at TEXT_DEG, growth
// capped at MAX_GROW, full to 20 m and gone by 30; held (k = 1) holds TEXT_DEG uncapped to 50/60 m; the own-body clearance.
console.log('plate size:');
{
const PS: any = await import('../../client/lib/avatar/plate-size.js');
const { plateSize, PLATE_CAP_H, PLATE_W, TEXT_DEG, MAX_GROW } = PS as any;

// the angle the name's capitals subtend at distance d, at the width the function chose
const capDeg = (d: number) => 2 * Math.atan((PLATE_CAP_H * plateSize(d).lw / PLATE_W) / 2 / d) * 180 / Math.PI;
const nearRel = (a: number, b: number, tol: number) => Math.abs(a - b) <= tol * b;

check("cap height is the measured one (30 px at 0.9 m per 512 px, ~0.053 m)", nearRel(PLATE_CAP_H, 0.0527, 0.02), `${PLATE_CAP_H}`);
check("s = 1 at 2 m (world-sized up close)", plateSize(2).s === 1, JSON.stringify(plateSize(2)));
check("lw = 0.9 at 2 m", plateSize(2).lw === 0.9, JSON.stringify(plateSize(2)));
for (const d of [8, 12])
  check(`caps hold ${TEXT_DEG}° (±5%) at ${d} m`, nearRel(capDeg(d), TEXT_DEG, 0.05), `${capDeg(d).toFixed(3)}°, s=${plateSize(d).s.toFixed(3)}`);
check(`s = ${MAX_GROW} at 20 m (capped)`, Math.abs(plateSize(20).s - MAX_GROW) < 1e-9, JSON.stringify(plateSize(20)));
check("past the cap it shrinks with perspective again (angle at 25 m < at 12 m)", capDeg(25) < capDeg(12) * 0.9,
  `${capDeg(25).toFixed(3)}° vs ${capDeg(12).toFixed(3)}°`);
check("size never falls as you walk away (monotone s)", [0, 1, 3, 5, 7, 10, 15, 20, 40].every((d, i, a) => i === 0 || plateSize(d).s >= plateSize(a[i - 1]).s));
check("vis = 1 at 19 m", plateSize(19).vis === 1, JSON.stringify(plateSize(19)));
check("vis = 1 at 20 m (full to 20)", plateSize(20).vis === 1, JSON.stringify(plateSize(20)));
check("vis between 0 and 1 at 25 m (fading)", plateSize(25).vis > 0.3 && plateSize(25).vis < 0.7, JSON.stringify(plateSize(25)));
check("vis = 0 at 30 m", plateSize(30).vis === 0, JSON.stringify(plateSize(30)));
check("vis = 0 at 60 m (stays gone)", plateSize(60).vis === 0, JSON.stringify(plateSize(60)));

// ---- HOLD-TO-REVEAL -------------------------------------------------------------------------------------------
const P = PS as any;
const capDegK = (d: number, k: number) => 2 * Math.atan((PLATE_CAP_H * plateSize(d, k).lw / PLATE_W) / 2 / d) * 180 / Math.PI;
check("k = 0 is exactly the normal plate (2, 12, 25 m)", [2, 12, 25].every((d) => JSON.stringify(plateSize(d, 0)) === JSON.stringify(plateSize(d))));
for (const d of [20, 40, 55])
  check(`held: caps hold ${TEXT_DEG}° (±5%) at ${d} m — no MAX_GROW shrink`, nearRel(capDegK(d, 1), TEXT_DEG, 0.05), `${capDegK(d, 1).toFixed(3)}°`);
check("held: never under world size up close (s = 1 at 2 m)", plateSize(2, 1).s === 1, JSON.stringify(plateSize(2, 1)));
check("held: vis = 1 at 40 m and at 50 m (normal is gone by 30)", plateSize(40, 1).vis === 1 && plateSize(50, 1).vis === 1 && plateSize(40, 0).vis === 0);
check("held: fading at 55 m, gone at 60 m", plateSize(55, 1).vis > 0.3 && plateSize(55, 1).vis < 0.7 && plateSize(60, 1).vis === 0,
  JSON.stringify([plateSize(55, 1), plateSize(60, 1)]));
check("half-held sits between (size and fade at 40 m)", plateSize(40, 0.5).s > plateSize(40, 0).s && plateSize(40, 0.5).s < plateSize(40, 1).s
  && plateSize(40, 0.5).vis > 0 && plateSize(40, 0.5).vis < 1);
// the ramp and the ease
{
  const E = P.REVEAL_EASE_MS;
  check("REVEAL_EASE_MS ≈ 120 ms", E >= 80 && E <= 200, `${E}`);
  check("ramp: press from 0 → 0.5 at half the ease, 1 at the end, clamped after", P.revealRamp(true, 0, 0, E / 2) === 0.5
    && P.revealRamp(true, 0, 0, E) === 1 && P.revealRamp(true, 0, 0, E * 5) === 1);
  check("ramp: release from 1 → 0 at the end", P.revealRamp(false, 0, 1, E) === 0 && P.revealRamp(false, 0, 1, E / 4) === 0.75);
  check("ramp: a reversal continues from where it was (0.4 → back down)", Math.abs(P.revealRamp(false, 10, 0.4, 10 + E * 0.1) - 0.3) < 1e-9);
  check("ease: 0→0, ½→½, 1→1, monotone", P.revealEase(0) === 0 && P.revealEase(1) === 1 && Math.abs(P.revealEase(0.5) - 0.5) < 1e-9
    && [0, 0.1, 0.3, 0.6, 0.9, 1].every((r, i, a) => i === 0 || P.revealEase(r) >= P.revealEase(a[i - 1])));
}
// the own-body clearance
{
  check("clearance: an unmeasured body still clears a head (≥ 0.3 m)", P.ownClearance(0) >= 0.3 && P.ownClearance(NaN) >= 0.3);
  check("clearance: reach + margin in the middle", P.ownClearance(0.5) > 0.5 && P.ownClearance(0.5) < 0.75, `${P.ownClearance(0.5)}`);
  check("clearance: capped (a 5 m reach does not see through walls)", P.ownClearance(5) <= 1.25, `${P.ownClearance(5)}`);
  // the 'claude'-shaped head: joint 1.37, a crown of tentacles to 2.21 and 0.45 m out; T-pose hands at 1.35, feet at 0
  const pts = [0, 2.21, 0,  0.45, 2.0, 0.1,  -0.3, 1.8, -0.35,  0.8, 1.35, 0,  -0.8, 1.35, 0,  0.1, 0, 0.1];
  const r = P.reachAbove(pts, 1.95);
  const tent = Math.hypot(0.45, 0.05, 0.1), hind = Math.hypot(0.3, 0.15, 0.35);
  check("reachAbove: counts the crown around the plate (the farthest tentacle)", Math.abs(r - Math.max(tent, hind)) < 1e-9, `${r}`);
  check("reachAbove: skips hands and feet well under the plate", r < 0.8, `${r}`);
  check("reachAbove: empty → 0", P.reachAbove([], 1.95) === 0);
}
check("names off in range: nothing at 5 m, and holding still shows them out to 50 m", plateSize(5, 0, 0).vis === 0 && plateSize(5, 1, 0).vis === 1 && plateSize(50, 1, 0).vis === 1 && plateSize(60, 1, 0).vis === 0);
{ let v = 0; const at = (on: boolean, ms: number) => { for (let i = 0; i < ms / 10; i++) v = P.lookRamp(v, on, 0.01); return v; };
  const inn = at(true, 130), glance = at(false, 100), back = at(true, 40), out = at(false, 420);
  check("a name that shows while looked at: there in an eighth of a second, still there after a tenth away, gone after 0.4 s", inn === 1 && glance > 0.7 && back === 1 && out === 0, JSON.stringify([inn, glance, back, out])); }


// the plate's box (owner, 10-01: "only a whisper of room between the g's and the edge"): the pill is sized from the
// glyphs' measured ink, so the padding is the same above the tallest glyph and below the lowest descender, and a name
// of capitals and a name of descenders get the same height (the font's reference glyphs set it)
{
  const ref = { asc: 31.2, desc: 9.4 };   // ~ 'Hdgjpqy' at 600 40px system-ui, measured
  const g = P.plateBox({ asc: 22, desc: 9.4, width: 210.5 }, ref), H = P.plateBox({ asc: 29.1, desc: 0, width: 140 }, ref);
  const above = (b: any, asc: number) => b.baseline - Math.ceil(asc) - b.top, below = (b: any, desc: number) => b.top + b.pillH - (b.baseline + Math.ceil(desc));
  check("box: 'ggg' and 'HHH' plates are the same height", g.h === H.h && g.pillH === H.pillH, JSON.stringify({ g, H }));
  check(`box: ≥ ${P.PLATE_PAD_Y} px clear above the font's tallest ink and below its lowest descender, the same both ways`,
    above(g, ref.asc) >= P.PLATE_PAD_Y && below(g, ref.desc) >= P.PLATE_PAD_Y && above(g, ref.asc) === below(g, ref.desc), JSON.stringify(g));
  check(`box: ≥ ${P.PLATE_PAD_X} px either side of the name`, g.pillW >= Math.ceil(210.5) + 2 * P.PLATE_PAD_X, JSON.stringify(g));
  check("box: the pill sits inside the canvas with a margin all round", g.top > 0 && g.top + g.pillH < g.h && g.pillW < g.w, JSON.stringify(g));
  const tall = P.plateBox({ asc: 38, desc: 12, width: 100 }, ref);
  check("box: a name whose ink reaches past the font's (Å, emoji) grows its pill rather than touching the edge",
    above(tall, 38) >= P.PLATE_PAD_Y && below(tall, 12) >= P.PLATE_PAD_Y, JSON.stringify(tall));
  check("box: a long name is clamped to the canvas", P.plateBox({ asc: 30, desc: 9, width: 900 }, ref).pillW <= 512 - 2 * P.PLATE_MARGIN);
}
}

S.done();
