// avatar — the clip/limp lifecycle, run headless.
//
//   bun test/client/avatar-test.ts
//
// This exists because the ragdoll suite tests the SIM against a mock avatar
// whose setLimp is a one-line stub, so the real seam between the locomotion
// mixer and the ragdoll was never exercised at all — and a single wrong line
// there (mixer.stopAllAction) broke three separate things in production:
// nothing animated again after getting up, the head integrated one pitch per
// frame into a spinning flywheel, and every tumble began with a T-pose flash
// that the Ragdoll constructor then measured as the body's starting pose.
//
// The Avatar constructor needs a canvas (nameplates, blob shadows), which Bun
// has no business providing, so these drive the real METHODS against a real
// THREE.AnimationMixer bound to a real skeleton. That is where the contract
// lives: actions are play()ed at load and cross-faded by WEIGHT ever after (an
// eased switch resets and replays the incoming one), so anything that deactivates one stops it until an eased switch to
// it replays it.

import { plugin } from 'bun';
import { stubResolve } from '../harness/stub.ts';
import { fileURLToPath } from 'node:url';
const here = (f: string) => fileURLToPath(new URL(f, import.meta.url));
plugin({
  name: 'client-stubs',
  setup(b) {
    stubResolve(b, /^(\.\.?\/)+core\.js$/, () => ({ path: here('../stubs/core-stub.mjs') }));
    stubResolve(b, /^(\.\.?\/)+assets\.js$/, () => ({ path: here('../stubs/assets-stub.mjs') }));
    stubResolve(b, /^(\.\.?\/)+(render\/)?load-work\.js$/, () => ({ path: here('../stubs/load-work-stub.mjs') }));
  },
});

const { THREE } = await import('../stubs/core-stub.mjs');
const { Avatar, BLINK } = await import('../../client/lib/avatar/avatar.js');
const { Wings } = await import('../../client/lib/avatar/wings.js');
const { Face } = await import('../../client/lib/avatar/face.js');
const { Nameplate } = await import('../../client/lib/avatar/nameplate.js');
const { DRIVEN_BONES } = await import('../../client/lib/ragdoll/ragdoll.js');

let pass = 0, fail = 0;
const check = (name: string, ok: boolean, detail = '') => {
  if (ok) { pass++; console.log(`  \x1b[32m✓\x1b[0m ${name}`); }
  else { fail++; console.log(`  \x1b[31m✗\x1b[0m ${name}${detail ? ` — ${detail}` : ''}`); }
};

const BONES = [
  ...DRIVEN_BONES,
  'head', 'leftShoulder', 'rightShoulder', 'upperChest',
  'leftHand', 'rightHand', 'leftFoot', 'rightFoot', 'leftIndexProximal',
];
const UNDRIVEN = BONES.filter((b) => !DRIVEN_BONES.includes(b));

/** A skeleton, a mixer, and a clip that animates EVERY bone — set up exactly
 *  the way Avatar's constructor does it: play() once, weight 0, cross-fade
 *  after. Plus the minimum `this` the lifecycle methods reach for. */
function stand({ constant = false, pivot = false } = {}) {
  const root = new THREE.Object3D();
  const nodes: Record<string, any> = {};
  // `pivot`: the bones hang off a scaled, half-turned node, as a VRM0 rig at a chosen body size hangs off vrm.scene
  const parent = pivot ? new THREE.Object3D() : root;
  if (pivot) { parent.scale.setScalar(1.4); parent.rotation.y = Math.PI; root.add(parent); }
  for (const b of BONES) {
    const n = new THREE.Object3D(); n.name = b;
    parent.add(n); nodes[b] = n;
  }
  // A clip that genuinely MOVES, because a real locomotion clip does and the
  // difference matters: three.js only writes a bone when the value it computes
  // changes, so a constant track is written once and never again.
  const key = (a: number) => {
    const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), a);
    return [q.x, q.y, q.z, q.w];
  };
  // `constant` is the case three.js writes exactly ONCE: a single-key finger,
  // a head that does not move in idle. Everything composed after the mixer has
  // to behave identically either way, and none of it used to.
  const tracks = BONES.map((b) => new THREE.QuaternionKeyframeTrack(
    `${b}.quaternion`, [0, 0.5, 1],
    constant ? [...key(0.3), ...key(0.3), ...key(0.3)]
             : [...key(0.3), ...key(0.9), ...key(0.3)]));
  const clip = new THREE.AnimationClip('idle', 1, tracks);
  const mixer = new THREE.AnimationMixer(root);
  const action = mixer.clipAction(clip);
  action.enabled = true; action.setEffectiveWeight(0); action.play();   // as Avatar does
  action.setEffectiveWeight(1);                                          // ...then selected

  const self: any = {
    _limp: false, _parked: null, _override: null, onceAnim: null, pitch: 0,
    root, mixer, actions: { idle: action }, current: action, currentSlot: 'idle',
    head: nodes.head,
    vrm: {
      humanoid: {
        humanBones: Object.fromEntries(BONES.map((b) => [b, {}])),
        getNormalizedBoneNode: (b: string) => nodes[b] ?? null,
      },
    },
    cancelOnce() { this.onceAnim = null; },
  };
  self._composed = new Map();
  self.wings = new Wings(self);
  self.face = new Face(self);
  // setLimp reaches into the eyes and the wings on the way past. Both find
  // NOTHING on this fixture (no vrm.scene to traverse) and say so, which is the
  // behaviour a rig without lids or wings needs anyway — but they have to be
  // real methods, or setLimp throws and the whole suite stops at test two.
  for (const m of ['setLimp', '_park', '_resolveBones', '_humanoidBones', 'setPose',
                   'clearPose', '_applyOverride', '_reachOwned', '_composeBegin', '_composeEnd',
                   '_applyPoseSlot', '_applyAnimSlot', '_handBack', '_rawBegin', '_rawEnd', '_rawRelease', 'playAnimation', '_sampleTrack',
                   'setEyes', '_releaseHair', '_combHair', 'bakeHipsIntoRoot', '_hipsRest', 'setPuppetScale']) {
    self[m] = (Avatar.prototype as any)[m];
  }
  // the slice of update() that matters here, in its real order
  self.tick = function (dt = 1 / 60, now = 0) {
    this.mixer.update(dt);
    if (this._limp) this._park();
    if (this.head && !this._limp) {
      const r = this._composeBegin(this.head);
      if (this.pitch) {
        this.head.quaternion.premultiply(new THREE.Quaternion()
          .setFromAxisAngle(new THREE.Vector3(1, 0, 0), THREE.MathUtils.clamp(this.pitch, -0.5, 0.6)));
      }
      this._composeEnd(this.head, r);
    }
    if (this._override || this._anims?.length) this._applyOverride(dt, now);
  };
  return { self, nodes, action };
}
const moved = (n: any) => Math.abs(n.quaternion.y) > 1e-6;

console.log('avatar clip/limp lifecycle, headless:\n');

console.log('going limp:');
{
  const { self, nodes, action } = stand();
  self.tick();
  check('the clip drives every bone before anything happens',
    BONES.every((b) => moved(nodes[b])));

  self.setLimp(true);
  // THE regression: stopping the mixer deactivates actions that are never
  // play()ed again, and restoreOriginalState snaps the skeleton to bind pose
  check('the mixer is NOT stopped — actions stay active', action.isRunning());
  check('...so no bone was snapped to its bind pose (the T-pose flash)',
    DRIVEN_BONES.every((b: string) => moved(nodes[b])),
    DRIVEN_BONES.filter((b: string) => !moved(nodes[b])).join(' '));
  check('undriven bones are parked at rest', UNDRIVEN.every((b) => !moved(nodes[b])),
    UNDRIVEN.filter((b) => moved(nodes[b])).join(' '));

  self.tick();
  check('...and stay parked after the next mixer write',
    UNDRIVEN.every((b) => !moved(nodes[b])),
    UNDRIVEN.filter((b) => moved(nodes[b])).join(' '));
}

console.log('\nthe tumble owns the driven bones from frame one:');
{
  const { self, nodes } = stand();
  self.setLimp(true);
  const target = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), 1.2);
  self.setPose({ hips: [target.x, target.y, target.z, target.w] });
  check('a pose applied while limp starts at FULL weight, not ramping from the clip',
    self._override.weight === 1, `weight ${self._override.weight}`);
  self.tick();
  check('...so the first rendered frame is the sim, not a blend',
    nodes.hips.quaternion.angleTo(target) < 1e-3,
    `off by ${nodes.hips.quaternion.angleTo(target).toFixed(3)} rad`);

  const held = stand();
  held.self.setPose({ hips: [target.x, target.y, target.z, target.w] });
  check('a held pose arriving over the wire still eases in',
    held.self._override.weight === 0);
}

console.log('\ngetting up:');
{
  const { self, nodes, action } = stand();
  self.setLimp(true);
  self.tick();
  self.setLimp(false);
  self.tick();
  check('the clip animates the body again', BONES.every((b) => moved(nodes[b])),
    BONES.filter((b) => !moved(nodes[b])).join(' '));
  check('...because the action was never deactivated', action.isRunning());

  // head pitch composes with += on the assumption the mixer rewrote the bone
  // first. If the mixer ever goes silent this integrates forever — which is
  // exactly what a spinning head looked like.
  self.pitch = 0.3;
  const seen = new Set<string>();
  for (let i = 0; i < 240; i++) { self.tick(); seen.add(nodes.head.rotation.x.toFixed(4)); }
  check('head pitch does not accumulate frame over frame', seen.size <= 2,
    `${seen.size} distinct values, last ${nodes.head.rotation.x.toFixed(2)} rad`);
  check('...and stays inside its clamp', Math.abs(nodes.head.rotation.x) < 1.6,
    `${nodes.head.rotation.x.toFixed(2)} rad`);
}
{
  // eyes: a fall closes open eyes and getting up reopens them, but eyes the player shut (/eyes close) stay shut
  const { self } = stand();
  self.face._lids = [];                          // a rig with lids (the list's contents don't matter to setEyes)
  self.setLimp(true);
  check('going limp closes open eyes', self.face._eyesGoal === 1);
  self.setLimp(false);
  check('...and getting up opens them again', self.face._eyesGoal === 0);
  self.setEyes(true);                            // /eyes close
  self.setLimp(true); self.setLimp(false);
  check('eyes closed before the fall stay closed after getting up', self.face._eyesGoal === 1,
    `goal ${self.face._eyesGoal}`);
  // …and so do eyes the player shuts WHILE limp, after the fall had shut them itself (bot #391 24)
  self.setEyes(false);
  self.setLimp(true); self.setEyes(true); self.setLimp(false);   // /eyes close while down
  check('eyes closed while limp stay closed after getting up', self.face._eyesGoal === 1, `goal ${self.face._eyesGoal}`);
}

console.log('\ncomposing on a clip that holds still:');
for (const constant of [false, true]) {
  const tag = constant ? 'still track' : 'animated track';

  // three.js only writes a bone when the clip's computed value CHANGES, so on
  // a still track nothing puts back what we composed on top. Head pitch used
  // to integrate one pitch per frame — 54 radians in three seconds.
  {
    const { self, nodes } = stand({ constant });
    self.pitch = 0.3;
    for (let i = 0; i < 180; i++) self.tick();
    const base = stand({ constant });
    for (let i = 0; i < 180; i++) base.self.tick();
    const applied = nodes.head.quaternion.angleTo(base.nodes.head.quaternion);
    check(`${tag}: head pitch holds at its value instead of integrating`,
      Math.abs(applied - 0.3) < 0.02, `${applied.toFixed(2)} rad of pitch after 3s`);
  }

  // ...and clearPose used to be a one-way door: the bone never walked back to
  // the clip, so a body could stand up still holding the pose it landed in.
  {
    const { self, nodes } = stand({ constant });
    for (let i = 0; i < 30; i++) self.tick();
    const clipPose = nodes.hips.quaternion.clone();
    const t = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), 1.2);
    self.setPose({ hips: [t.x, t.y, t.z, t.w] });
    for (let i = 0; i < 60; i++) self.tick();
    check(`${tag}: a held pose reaches its target`,
      nodes.hips.quaternion.angleTo(t) < 1e-3);
    self.clearPose();
    for (let i = 0; i < 60; i++) self.tick();
    check(`${tag}: ...and releasing it returns the bone to the clip`,
      nodes.hips.quaternion.angleTo(clipPose) < 1e-3,
      `${nodes.hips.quaternion.angleTo(clipPose).toFixed(3)} rad off`);
  }
}

// ---- eyelids: where "closed" comes from -------------------------------------
// THREE sources, in descending authority, and the middle one failed silently.
//
// Janus removed the Limit Rotation constraints from the upper lids -- a
// reasonable edit to a rig -- and the blink driver, which INFERRED the closing
// angle from those constraints, found nothing and fell through to the generic
// BLINK.closed of 1.2 rad (69 deg). His rig closes at 38-42. The lids swung
// nearly 30 degrees too far and drove through the eye, and nothing anywhere
// said so: a fallback that is reached by absence cannot announce itself.
//
// So: an authored POSE wins, a constraint is second, the dial is last. Each is
// asserted here, including that the dial is still reached when a rig offers
// neither -- the fallback is correct behaviour, it just must not be silent
// about a rig that HAS an answer.
{
  const lidNode = (name: string, extras: Record<string, unknown>) => {
    const o = new THREE.Object3D();
    o.name = name;
    o.userData = { gltfExtras: extras };
    return o;
  };
  const lidsOf = (extras: Record<string, unknown>) => {
    const scene = new THREE.Object3D();
    scene.add(lidNode('L_Eyelid_Upper', extras));
    const face = new Face({ vrm: { scene } });
    face._findLids();
    return face._lids?.[0] ?? null;
  };

  // source order: an authored pose verbatim (it outranks constraints beside it), else a Limit Rotation as closed MINUS
  // the range centre (absolute angles), else null (the dial); nonsense is refused rather than driven through the eye
  const LIM = { limit_min_x: 2.618, limit_max_x: 4.189 };
  const LIDS: [string, Record<string, unknown>, number | null][] = [
    ['an authored closed pose is used verbatim (nowhere near the 1.2 rad dial)', { blink_closed_src: 'pose', blink_closed_x: 0.6593 }, 0.6593],
    ['an authored pose outranks the constraints beside it', { blink_closed_src: 'pose', blink_closed_x: 0.6593, ...LIM }, 0.6593],
    ['a Limit Rotation is closed minus the range centre (a lid sweep, not 240°)', { ...LIM, blink_closed_x: 4.189 }, 4.189 - (2.618 + 4.189) / 2],
    ['a rig with no closed angle falls back to the dial', {}, null],
    ['an implausible pose angle is refused', { blink_closed_src: 'pose', blink_closed_x: 2.9 }, null],
    ['an inverted constraint range is refused', { limit_min_x: 4.189, limit_max_x: 2.618, blink_closed_x: 4.189 }, null],
  ];
  for (const [label, extras, want] of LIDS) {
    const got = lidsOf(extras)?.exported;
    check(`eyelids: ${label}`, want === null ? got === null : Math.abs((got ?? 99) - want) < 1e-3, `exported=${got} want ${want}`);
  }
  check('eyelids: the authored pose is not the dial', Math.abs(0.6593 - BLINK.closed) > 0.4);
}

// ---- wings ------------------------------------------------------------------
// The flap is geometry, and geometry is exactly the kind of thing that "runs
// without throwing" while pointing the wrong way — the eyelids shipped rotating
// about the wrong axis and passed every check there was, because every check
// asked whether a number had changed. So these ask where the WING TIP went.
//
// The rest pose below is mythos's own, read out of mythos-wings.blend and
// converted to glTF's Y-up (x, z, -y): wings that leave the shoulder blades and
// sweep out, up and back.
//
// THREE bones per chain since 08-17, and the fixture is a list per chain rather
// than named _1/_tip slots so that growing a chain again is a data edit. A
// fixture that hard-codes the chain length cannot catch a depth bug — which is
// exactly what happened: `_1` and `_2` both parsed as depth 1 (an underscore
// COUNT, not the index), and with only two-bone chains in the fixture nothing
// had a third segment to disagree about.
const WING_REST: Record<string, [number, number, number][]> = {
  // chain: [seg 0, seg 1, seg 2, ..., end of the last segment]
  L_Wing_Upper: [
    [0.0369, 0.7923, -0.067], [0.1696, 0.9047, -0.1645],
    [0.2307, 0.9479, -0.2038], [0.4386, 1.0227, -0.3627],
  ],
  R_Wing_Upper: [
    [-0.0432, 0.7923, -0.067], [-0.1786, 0.9047, -0.1623],
    [-0.2361, 0.9471, -0.2026], [-0.4469, 1.0162, -0.3524],
  ],
  L_Wing_Lower: [
    [0.0409, 0.7771, -0.067], [0.1466, 0.7004, -0.133],
    [0.2224, 0.5254, -0.1626], [0.2554, 0.3382, -0.1864],
  ],
  R_Wing_Lower: [
    [-0.0432, 0.7754, -0.067], [-0.1466, 0.7066, -0.1155],
    [-0.2339, 0.5265, -0.1617], [-0.2599, 0.3393, -0.1884],
  ],
};

function wingStand() {
  const root = new THREE.Object3D();
  const chest = new THREE.Object3D(); chest.name = 'upperChest';
  root.add(chest);
  const nodes: Record<string, any> = { upperChest: chest };
  for (const [chain, pts] of Object.entries(WING_REST)) {
    const V = (i: number) => new THREE.Vector3(...pts[i]);
    let parent = chest;
    for (let i = 0; i < pts.length - 1; i++) {
      const n = new THREE.Object3D();
      n.name = i === 0 ? chain : `${chain}_${i}`;
      n.position.copy(V(i)).sub(i === 0 ? new THREE.Vector3() : V(i - 1));
      parent.add(n);
      nodes[n.name] = n;
      parent = n;
    }
    // not a bone — a marker at the end of the outermost segment, so a test can
    // ask where the WING went rather than what a quaternion contains
    const tip = new THREE.Object3D();
    tip.name = `${chain}_tip#marker`;
    tip.position.copy(V(pts.length - 1)).sub(V(pts.length - 2));
    parent.add(tip);
    nodes[`${chain}_tip`] = tip;
  }
  const self: any = {
    _limp: false, root, onceAnim: null, _parked: null,
    vrm: {
      scene: root,
      humanoid: {
        humanBones: {},
        getNormalizedBoneNode: (n: string) => nodes[n] ?? null,
      },
    },
    cancelOnce() { this.onceAnim = null; },
  };
  for (const m of ['setLimp', 'setEyes',
                   '_resolveBones', '_humanoidBones', '_park', '_releaseHair', '_combHair']) {
    self[m] = (Avatar.prototype as any)[m];
  }
  self.wings = new Wings(self);
  self.face = new Face(self);
  self.wings._findWings();
  self.tick = function (dt = 1 / 60) {
    this.wings.update(dt);   // the real per-frame entry: its own limp guard
    root.updateMatrixWorld(true);
  };
  const tipY = (n: string) => {
    root.updateMatrixWorld(true);
    return nodes[n].getWorldPosition(new THREE.Vector3()).y;
  };
  const tipPos = (n: string) => {
    root.updateMatrixWorld(true);
    return nodes[n].getWorldPosition(new THREE.Vector3());
  };
  return { self, nodes, tipY, tipPos };
}

console.log('\nan animation over a held pose (wave while crouching):');
{
  // A clip that HOLDS STILL is the case that bit: nothing rewrites a bone
  // the pose tilted, so whatever is left there stays.
  const { self, nodes } = stand({ constant: true });
  self.tick();
  const clipHips = nodes.hips.quaternion.clone(), clipArm = nodes.leftUpperArm.quaternion.clone();
  const tilt = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), 0.54);
  const wave = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), -1.2);
  const q = (x: any) => [x.x, x.y, x.z, x.w];
  self.setPose({ hips: q(tilt) });
  for (let i = 0; i < 60; i++) self.tick();
  check('the pose holds the hips', nodes.hips.quaternion.angleTo(tilt) < 1e-3);

  self.playAnimation({ dur: 1, tracks: { leftUpperArm: [{ t: 0, q: q(wave) }, { t: 1, q: q(wave) }] } });
  self._anims[0].start = 0;
  let now = 0;
  for (let i = 0; i < 40; i++) self.tick(1 / 60, now += 1000 / 60);   // past the ~120ms ease-in, inside the 1s
  check('while the wave plays, the crouch keeps its hips', nodes.hips.quaternion.angleTo(tilt) < 1e-3,
    `${nodes.hips.quaternion.angleTo(tilt).toFixed(3)} rad off`);
  check('...and the arm is the wave\'s', nodes.leftUpperArm.quaternion.angleTo(wave) < 1e-2,
    `${nodes.leftUpperArm.quaternion.angleTo(wave).toFixed(3)} rad off`);
  check('...in its own slot — the pose was not displaced', self._override?.kind === 'pose' && self._anims?.[0]?.kind === 'anim');

  for (let i = 0; i < 120; i++) self.tick(1 / 60, now += 1000 / 60);
  check('when the wave ends it lets go', self._anims.length === 0);
  check('...the arm goes back to the clip, not the last frame of the wave', nodes.leftUpperArm.quaternion.angleTo(clipArm) < 1e-3,
    `${nodes.leftUpperArm.quaternion.angleTo(clipArm).toFixed(3)} rad off`);
  check('...and the crouch is still held', nodes.hips.quaternion.angleTo(tilt) < 1e-3);

  self.clearPose();
  for (let i = 0; i < 90; i++) self.tick(1 / 60, now += 1000 / 60);
  check('releasing the pose leaves NO tilt on a still clip', nodes.hips.quaternion.angleTo(clipHips) < 1e-3,
    `${nodes.hips.quaternion.angleTo(clipHips).toFixed(3)} rad off`);
}
{
  const { self, nodes } = stand({ constant: true });
  self.tick();
  const clipHips = nodes.hips.quaternion.clone();
  const tilt = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), 0.54);
  self.setPose({ hips: [tilt.x, tilt.y, tilt.z, tilt.w] });
  for (let i = 0; i < 60; i++) self.tick();
  self.setPose({ leftUpperArm: [0, 0, 0.38, 0.92] });
  for (let i = 0; i < 5; i++) self.tick();
  check('a pose REPLACED by one without hips hands the hips back (the tilt that outlived the crouch)',
    nodes.hips.quaternion.angleTo(clipHips) < 1e-3, `${nodes.hips.quaternion.angleTo(clipHips).toFixed(3)} rad off`);
}

console.log('\nanimation layers (merge) and replace:');
{
  const { self, nodes } = stand({ constant: true });
  self.tick();
  const clipHead = nodes.head.quaternion.clone();
  const A = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), -1.0);
  const B = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), 0.8);
  const q = (x: any) => [x.x, x.y, x.z, x.w];
  const hold = (x: any, d = 3) => [{ t: 0, q: q(x) }, { t: d, q: q(x) }];
  let now = 0;
  const run = (n: number) => { for (let i = 0; i < n; i++) self.tick(1 / 60, now += 1000 / 60); };
  self.playAnimation({ dur: 3, replace: false, tracks: { leftUpperArm: hold(A), head: hold(B) } });
  self._anims[0].start = now;
  run(30);
  const C = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), 1.0);
  self.playAnimation({ dur: 3, replace: false, tracks: { leftUpperArm: hold(C) } });
  self._anims.at(-1).start = now;
  run(30);
  check('a second animation takes only its bones: the arm is the new one', nodes.leftUpperArm.quaternion.angleTo(C) < 1e-2,
    `${nodes.leftUpperArm.quaternion.angleTo(C).toFixed(3)} rad off`);
  check('...and the first keeps playing on the rest (head)', nodes.head.quaternion.angleTo(B) < 1e-2,
    `${nodes.head.quaternion.angleTo(B).toFixed(3)} rad off`);
  check('...as two layers', self._anims.length === 2);
  self.playAnimation({ dur: 3, replace: true, tracks: { leftUpperArm: hold(A) } });
  self._anims.at(-1).start = now;
  run(30);
  check('replace ends every other layer', self._anims.length === 1);
  check('...and hands the head back to the clip', nodes.head.quaternion.angleTo(clipHead) < 1e-3,
    `${nodes.head.quaternion.angleTo(clipHead).toFixed(3)} rad off`);
}

console.log('\npose teardown and legacy animation compatibility:');
{
  const { self, nodes } = stand({ constant: true });
  self.tick();
  const idle = nodes.leftUpperArm.quaternion.clone();
  const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), 1).toArray();
  self.playAnimation({ dur: 1, loop: true, replace: false, tracks: { leftUpperArm: [{ t: 0, q }] } });
  self._anims[0].start = 0;
  for (let i = 0; i < 60; i++) self.tick(1 / 60, i * 1000 / 60);
  // The mesh survives a same-avatar takeover; only unrelated UI seams are stubbed.
  for (const name of ['setTyping', 'clearReach', 'setGazeTarget', 'setClip']) self[name] = () => {};
  self.plate = {};   // resetTransients stops the bubble's clock on it (nameplate.js)
  Avatar.prototype.resetTransients.call(self);
  for (let i = 60; i < 300; i++) self.tick(1 / 60, i * 1000 / 60);
  check('a takeover ends the predecessor’s looping animation', !self._anims?.length);
  check('...and hands its bones back to the idle clip', nodes.leftUpperArm.quaternion.angleTo(idle) < 1e-3);
}
{
  const { self, nodes } = stand({ constant: true });
  self.tick();
  const idle = nodes.leftUpperArm.quaternion.clone();
  const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), 1).toArray();
  const tracks = { leftUpperArm: [{ t: 0, q }] };
  self.playAnimation({ dur: 1, loop: true, tracks }); // legacy wire: no replace flag
  self._anims[0].start = 0;
  for (let i = 0; i < 60; i++) self.tick(1 / 60, i * 1000 / 60);
  self.playAnimation({ dur: 1, tracks: { head: [{ t: 0, q }] } });
  check('an omitted wire replace flag ends older animation layers', self._anims.length === 1);
  check('...including bones absent from the new animation', nodes.leftUpperArm.quaternion.angleTo(idle) < 1e-3);
}
{
  // Drive setPose -> raw writes -> REAL dispose -> another wearer on the same
  // nodes. Pool reset only knows humanoid rotations/positions, not these TRS.
  const scene = new THREE.Group(), head = new THREE.Bone(), custom = new THREE.Bone();
  head.name = 'Head'; custom.name = 'Custom'; scene.add(head); head.add(custom);
  head.scale.set(1.2, 1.2, 1.2); custom.position.set(0, .2, 0);
  custom.matrixAutoUpdate = false; custom.updateMatrix();
  const rest = {};
  scene.traverse((n: any) => { if (n.isBone) rest[n.name] = { p: n.position.toArray(), q: n.quaternion.toArray(), s: n.scale.toArray() }; });
  const vrm = { scene, userData: { boneRest: rest }, humanoid: {
    getNormalizedBoneNode: (n: string) => n === 'head' ? head : null,
    getRawBoneNode: (n: string) => n === 'head' ? head : null,
  } };
  const wearer = () => {
    const w = Object.assign(Object.create(Avatar.prototype), {
      vrm, root: scene, gaze: new THREE.Object3D(),
      mixer: new THREE.AnimationMixer(scene), _composed: new Map(),
    });
    w.plate = Object.assign(Object.create(Nameplate.prototype), { a: w, label: new THREE.Sprite() });
    return w;
  };
  const first = wearer();
  first.setPose({ head: { s: 2 }, Custom: { q: [0, 0, Math.sin(.3), Math.cos(.3)], t: [.25, 0, 0] } });
  first._override.weight = 1; first._applyRawPose();
  check('fixture really scales and moves the raw bones', head.scale.x > 2 && custom.position.x > .1);
  first.dispose();
  check('dispose restores the authored scale before pooling', Math.abs(head.scale.x - 1.2) < 1e-9);
  check('dispose restores custom translation and rotation', custom.position.distanceTo(new THREE.Vector3(0, .2, 0)) < 1e-9 && custom.quaternion.angleTo(new THREE.Quaternion()) < 1e-6);
  check('dispose rebuilds manually updated bone matrices', new THREE.Vector3().setFromMatrixPosition(custom.matrix).distanceTo(custom.position) < 1e-9);
  const second = wearer();
  second.setPose({ head: { s: 2 } }); second._override.weight = 1; second._applyRawPose();
  check('the next wearer scales from rest, without compounding the previous pose', Math.abs(head.scale.x - 2.4) < 1e-9);
  first.dispose();
  check('repeated disposal cannot clear the next wearer’s pose', Math.abs(head.scale.x - 2.4) < 1e-9);
  second.dispose();
}

console.log('\nwings:');
{
  const { self, nodes } = wingStand();
  check('every wing bone is found (4 chains x 3)', self.wings._wings?.length === 12,
    `${self.wings._wings?.length ?? 0} found`);
  check('...at the depth its NAME says, not a count of underscores',
    JSON.stringify(self.wings._wings.map((w: any) => w.depth).sort()) === '[0,0,0,0,1,1,1,1,2,2,2,2]',
    self.wings._wings.map((w: any) => `${w.node.name}=${w.depth}`).join(' '));
  check('roots are visited before tips',
    self.wings._wings.every((w: any, i: number) => i === 0
      || w.depth >= self.wings._wings[i - 1].depth));
  check('sides are read off the name',
    self.wings._wings.filter((w: any) => w.side === 1).length === 6
    && self.wings._wings.filter((w: any) => w.side === -1).length === 6);
  // WHEN a client first looks at a body must not change what it thinks rest is.
  // Wings are springbones, so three-vrm has posed them before the first
  // update(); capturing the live pose meant an observer who arrived while the
  // body was ragdolled froze a FALLEN pose as rest and twisted every flap after
  // — visible only to that observer, which is how Janus described it.
  {
    const posed = wingStand();
    const authored = new Map();
    for (const w of posed.self.wings._wings) authored.set(w.node, w.rest.clone());
    // now pretend three-vrm has bent every wing, as it would on a fallen body,
    // and hand the rig a springBoneManager that remembers the authored pose
    const bent = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), 1.2);
    const joints = new Set();
    for (const [node, q] of authored) {
      node.quaternion.copy(bent);
      joints.add({ bone: node, _initialLocalRotation: q.clone() });
    }
    posed.self.vrm.springBoneManager = { joints };
    posed.self.wings._wings = undefined;
    posed.self.wings._findWings();
    const worst = Math.max(...posed.self.wings._wings.map((w: any) =>
      w.rest.angleTo(authored.get(w.node))));
    check('rest is the AUTHORED pose even when the bones are already bent',
      worst < 1e-6, `${(worst * 180 / Math.PI).toFixed(1)}° off`);
  }

  check('the authored pose is shared with the ragdoll',
    self.__wingRest instanceof Map && self.__wingRest.size === 12);
  // nodes are referenced so the fixture cannot be optimised into nothing
  check('the marker hangs off the OUTERMOST segment',
    nodes.L_Wing_Upper_tip.parent === nodes.L_Wing_Upper_2);
}

{
  // Sweep a whole cycle and record where each tip goes.
  const { self, tipY, tipPos } = wingStand();
  const { WING_IDLE } = await import('../../client/lib/avatar/avatar.js');
  const dt = 1 / 120;
  const frames = Math.round(1 / (WING_IDLE.hz * dt));      // one full flap
  const track: Record<string, number[]> = {};
  const p0: Record<string, any> = {};
  for (const n of ['L_Wing_Upper_tip', 'R_Wing_Upper_tip',
                   'L_Wing_Lower_tip', 'R_Wing_Lower_tip']) {
    track[n] = []; p0[n] = tipPos(n).clone();
  }
  for (let i = 0; i <= frames; i++) {
    self.tick(dt);
    for (const n of Object.keys(track)) track[n].push(tipY(n));
  }
  const span = (n: string) => Math.max(...track[n]) - Math.min(...track[n]);
  check('the tips actually move', Object.keys(track).every((n) => span(n) > 0.02),
    Object.keys(track).map((n) => `${n} ${span(n).toFixed(3)}m`).join(' '));

  // THE AXIS test — asked as "which axis", not "which direction the tip went".
  //
  // The first version asserted the swing was VERTICAL, which held while every
  // wing pointed outward and broke the moment the lower chain was re-authored
  // to hang DOWN: rotate a drooping wing about the body's forward axis and its
  // tip travels sideways, correctly. That test was reading the rig's geometry
  // and calling it the code's axis.
  //
  // What the flap actually promises is that it turns about the body's FORWARD
  // axis, and a rotation about forward moves nothing along forward. So with the
  // sweep off, every tip must stay in the frontal plane, whatever direction its
  // bone happens to point. Geometry can change freely under this.
  {
    const sweep0 = WING_IDLE.sweep;
    WING_IDLE.sweep = 0;
    const rep = wingStand();
    const fore: Record<string, number[]> = {};
    for (const n of Object.keys(track)) fore[n] = [];
    for (let i = 0; i <= frames; i++) {
      rep.self.tick(dt);
      for (const n of Object.keys(track)) fore[n].push(rep.tipPos(n).z);
    }
    WING_IDLE.sweep = sweep0;
    const rng = (a: number[]) => Math.max(...a) - Math.min(...a);
    const worst = Math.max(...Object.keys(fore).map((n) => rng(fore[n])));
    check('the flap turns about the body FORWARD axis (no fore/aft without sweep)',
      worst < 0.001, `${(worst * 1000).toFixed(2)}mm of fore/aft leaked in`);
  }

  // Symmetry: both sides must rise together. A sign error here gives one wing
  // up while the other goes down, which is the single most likely mistake in
  // the whole file and looks deliberate enough to survive a glance.
  const corr = (a: string, b: string) => {
    const A = track[a], B = track[b];
    const ma = A.reduce((s, v) => s + v, 0) / A.length;
    const mb = B.reduce((s, v) => s + v, 0) / B.length;
    let num = 0, da = 0, db = 0;
    for (let i = 0; i < A.length; i++) {
      num += (A[i] - ma) * (B[i] - mb); da += (A[i] - ma) ** 2; db += (B[i] - mb) ** 2;
    }
    return num / Math.sqrt(da * db);
  };
  check('left and right rise TOGETHER (mirrored, not opposed)',
    corr('L_Wing_Upper_tip', 'R_Wing_Upper_tip') > 0.99,
    `r=${corr('L_Wing_Upper_tip', 'R_Wing_Upper_tip').toFixed(3)}`);
  check('the upper and lower pairs are in sync',
    corr('L_Wing_Upper_tip', 'L_Wing_Lower_tip') > 0.9,
    `r=${corr('L_Wing_Upper_tip', 'L_Wing_Lower_tip').toFixed(3)}`);
}

{
  // THE SWEEP: tips have to travel FORWARD and BACK too, not only up and down.
  // Rotating about the forward axis alone confines every tip to the frontal
  // plane — "rotating on the X-Z plane", as Janus put it — and that reads as a
  // hinge. Three things have to hold, and a silent no-op passes none of them.
  const { WING_IDLE } = await import('../../client/lib/avatar/avatar.js');
  const { self, tipPos } = wingStand();
  const dt = 1 / 120;
  const frames = Math.round(1 / (WING_IDLE.hz * dt));
  const ys: Record<string, number[]> = {}, zs: Record<string, number[]> = {};
  const names = ['L_Wing_Upper_tip', 'R_Wing_Upper_tip'];
  for (const n of names) { ys[n] = []; zs[n] = []; }
  for (let i = 0; i <= frames; i++) {
    self.tick(dt);
    for (const n of names) { const p = tipPos(n); ys[n].push(p.y); zs[n].push(p.z); }
  }
  const rng = (a: number[]) => Math.max(...a) - Math.min(...a);
  const corr = (A: number[], B: number[]) => {
    const ma = A.reduce((s, v) => s + v, 0) / A.length;
    const mb = B.reduce((s, v) => s + v, 0) / B.length;
    let num = 0, da = 0, db = 0;
    for (let i = 0; i < A.length; i++) {
      num += (A[i] - ma) * (B[i] - mb); da += (A[i] - ma) ** 2; db += (B[i] - mb) ** 2;
    }
    return num / Math.sqrt(da * db);
  };
  const fa = rng(zs.L_Wing_Upper_tip);
  check('the tips also travel FORE AND AFT, not only in the frontal plane',
    fa > 0.02, `${(fa * 100).toFixed(1)}cm fore/aft`);
  check('...both wings sweeping forward together',
    corr(zs.L_Wing_Upper_tip, zs.R_Wing_Upper_tip) > 0.99,
    `r=${corr(zs.L_Wing_Upper_tip, zs.R_Wing_Upper_tip).toFixed(3)}`);
  // quadrature is what opens the path into an ellipse. In phase (r near ±1) the
  // tip runs up and down a tilted straight line, which is still just a hinge —
  // a sweep that "works" by every other measure and changes nothing to look at.
  const q = Math.abs(corr(ys.L_Wing_Upper_tip, zs.L_Wing_Upper_tip));
  check('...and the tip path is an ellipse, not a tilted straight line',
    q < 0.4, `|r(up, fore)|=${q.toFixed(3)} — 1.0 would be a line`);
}

{
  // Does not integrate. Every frame rebuilds from the captured rest, so after
  // any number of whole cycles the pose is the pose it started in — the failure
  // this prevents is a wing that winds slowly around its own axis over an hour
  // and is invisible for the first ten minutes.
  const { self, nodes } = wingStand();
  const { WING_IDLE } = await import('../../client/lib/avatar/avatar.js');
  // dt chosen so a cycle is a WHOLE number of frames. With a round dt the last
  // frame of each cycle lands short, and 300 cycles of that rounding is a
  // quarter turn of phase — which the first version of this test dutifully
  // reported as 30° of drift in the code. The test was the thing drifting.
  const perCycle = 600;
  const dt = 1 / (WING_IDLE.hz * perCycle);
  self.tick(dt);
  const q0 = nodes.L_Wing_Upper.quaternion.clone();
  for (let c = 0; c < 300; c++) for (let i = 0; i < perCycle; i++) self.tick(dt);
  const drift = nodes.L_Wing_Upper.quaternion.angleTo(q0);
  check('300 cycles later the wing is where it started (no integration)',
    drift < 1e-3, `${(drift * 180 / Math.PI).toFixed(3)}° of drift`);
}

{
  // The handover. While limp the flap must not write — the ragdoll owns these
  // bones — and standing up must ease out of the pose the fall left, not cut.
  const { self, nodes } = wingStand();
  for (let i = 0; i < 40; i++) self.tick();
  (Avatar.prototype as any).setLimp.call(self, true);
  const fallen = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), 1.1);
  nodes.L_Wing_Upper.quaternion.copy(fallen);
  for (let i = 0; i < 40; i++) self.tick();
  check('while limp the flap writes nothing',
    nodes.L_Wing_Upper.quaternion.angleTo(fallen) < 1e-9);

  // through the real setLimp — assigning _limp first would make it return at
  // its own `on === this._limp` guard, and the test would be asserting on a
  // method that never ran
  (Avatar.prototype as any).setLimp.call(self, false);
  check('standing up captures where the sim left each wing',
    self.wings._wings.every((w: any) => w.from) && self.wings._wingBlend === 0);
  self.tick();
  const moved1 = nodes.L_Wing_Upper.quaternion.angleTo(fallen);
  check('...and the first frame back is a step, not a teleport',
    moved1 > 0 && moved1 < 0.25, `${(moved1 * 180 / Math.PI).toFixed(1)}° in one frame`);
  for (let i = 0; i < 120; i++) self.tick();
  check('...and the blend completes', self.wings._wingBlend === 1);
}

// ---- one author per hair bone ----------------------------------------------
// A rig with Hair_* chains has TWO simulators: ammodoll's Bullet bodies (system
// 'me-drive') and three-vrm's springBoneManager, which runs inside vrm.update
// one system later in 'me-update' and therefore always wrote last. The Bullet
// boxes swung and the rendered hair did not follow.
//
// Nothing else can catch this: every bone is finite, every quaternion is
// written, both sims are "working". The only observable is WHICH ran last.
{
  console.log('\nhair ownership while the sim drives it:');
  const mk = () => {
    const calls: string[] = [];
    const self: any = {
      _limp: false, _wings: null, _lids: null, _eyes: null, __simHair: false,
      vrm: {
        springBoneManager: { update: () => calls.push('spring'), reset: () => calls.push('reset') },
        update: function (d: number) { this.springBoneManager?.update(d); },
      },
    };
    // the slice of Avatar.update that decides the question
    self._vrmUpdate = (Avatar.prototype as any)._vrmUpdate;
    self.tick = function (dt = 1 / 60) { this._vrmUpdate(dt); };
    return { self, calls };
  };
  const a = mk();
  a.self.tick();
  check('a standing body runs three-vrm springbones (hair moves while walking)',
    a.calls.includes('spring'));

  const b = mk();
  b.self._limp = true; b.self.__simHair = true;
  b.calls.length = 0;
  for (let i = 0; i < 10; i++) b.self.tick();
  check('...but not while a local sim owns those same bones',
    !b.calls.includes('spring'), `${b.calls.length} springbone updates ran`);
  check('...and the manager is restored, not lost',
    b.self.vrm.springBoneManager?.update != null);

  // Handing the hair back must not COMB it. joint.reset() restores each bone's
  // _initialLocalRotation, so the fallen shape would snap to default — which is
  // exactly what it did, a few seconds into every fall.
  {
    const q = (x: number) => new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), x);
    const bone = { quaternion: q(1.1) };                 // where the tumble left it
    const joint = { bone, _initialLocalRotation: q(0) }; // combed
    const self: any = {
      __simHair: true, _limp: true,
      vrm: {
        scene: { updateMatrixWorld() {} },
        springBoneManager: {
          joints: new Set([joint]),
          reset() { bone.quaternion.copy(joint._initialLocalRotation); },
        },
      },
    };
    self._releaseHair = (Avatar.prototype as any)._releaseHair;
    self._combHair = (Avatar.prototype as any)._combHair;
    self._releaseHair();
    check('releasing the hair KEEPS the pose the fall left',
      bone.quaternion.angleTo(q(1.1)) < 1e-6,
      `moved ${(bone.quaternion.angleTo(q(1.1)) * 180 / Math.PI).toFixed(1)}°`);
    check('...and puts the combed rest back, so it still combs out afterwards',
      joint._initialLocalRotation.angleTo(q(0)) < 1e-6);
    check('...and ownership is released', self.__simHair === false);
  }

  // A limp body with NO sim of its own must hang its hair on the world. The
  // springs are authored for standing — gravity near zero, stiffness pulling
  // toward a rest direction that rotates WITH the body — so on a body lying on
  // its side the hair is pulled sideways and gravity cannot argue.
  {
    const { LIMP_SPRINGS } = await import('../../client/lib/avatar/avatar.js');
    const hips = { name: 'Hip' };
    const joint: any = {
      settings: { stiffness: 1.0, gravityPower: 0.02 }, _center: hips,
      bone: { quaternion: new THREE.Quaternion() },
      _initialLocalRotation: new THREE.Quaternion(),
    };
    let resets = 0;
    const self: any = {
      _limp: false, __simHair: false,
      vrm: {
        scene: { updateMatrixWorld() {} },
        springBoneManager: { joints: new Set([joint]), reset() { resets++; } },
      },
    };
    self._springsLimp = (Avatar.prototype as any)._springsLimp;
    self._springsResync = (Avatar.prototype as any)._springsResync;
    self._springsLimp(false);
    check('a standing body keeps the rig\'s own spring settings',
      joint.settings.stiffness === 1.0 && joint.settings.gravityPower === 0.02);
    self._springsLimp(true);
    check('a limp body with no sim lets gravity win',
      joint.settings.gravityPower >= LIMP_SPRINGS.gravity
      && joint.settings.stiffness < 1.0,
      `stiffness ${joint.settings.stiffness}, gravity ${joint.settings.gravityPower}`);
    check('...and gravity is a FLOOR, not a replacement',
      joint.settings.gravityPower === Math.max(0.02, LIMP_SPRINGS.gravity));
    self._springsLimp(false);
    check('...restored exactly on standing, so nothing accumulates',
      joint.settings.stiffness === 1.0 && joint.settings.gravityPower === 0.02);
    // the CENTER is why a carried body's hair rotates rigidly with it: the tail
    // state lives in hip space, so turning the body is invisible to the springs
    self._springsLimp(true);
    check('a limp body simulates its hair in the WORLD, not in its hips',
      joint._center === null);
    check('...re-deriving the tails, which lived in the frame just changed',
      resets > 0);
    self._springsLimp(false);
    check('...and the hips center comes back on standing',
      joint._center === hips);
    // and it must be idempotent — update() calls it every frame
    for (let i = 0; i < 5; i++) self._springsLimp(true);
    check('...and repeated calls do not compound the factor',
      Math.abs(joint.settings.stiffness - 1.0 * LIMP_SPRINGS.stiffness) < 1e-9,
      `stiffness ${joint.settings.stiffness}`);

    // A-31: disposing a limp, uncombed avatar restores springbone settings and hair rest before handing the VRM back
    const restQ = joint._initialLocalRotation.clone();
    self._releaseHair = (Avatar.prototype as any)._releaseHair;
    self._combHair = (Avatar.prototype as any)._combHair;
    self.__simHair = true;
    joint.bone.quaternion.setFromAxisAngle(new THREE.Vector3(1, 0, 0), 0.7);
    self._releaseHair({ adopt: true });   // leaves _initialLocalRotation tilted like a fallen body
    const wasTilted = !joint._initialLocalRotation.equals(restQ);
    self.root = new THREE.Object3D(); self.gaze = new THREE.Object3D();
    self.plate = { dispose() {} }; self.mixer = { stopAllAction() {} }; self._composed = new Map();
    (Avatar.prototype as any).dispose.call(self);
    check('A-31 dispose() restores limp spring settings, hips center, and combed hair rest before releasing VRM',
      wasTilted && joint.settings.stiffness === 1.0 && joint.settings.gravityPower === 0.02
      && joint._center === hips && joint._initialLocalRotation.equals(restQ),
      JSON.stringify({ wasTilted, s: joint.settings.stiffness, g: joint.settings.gravityPower, c: joint._center === hips, q: joint._initialLocalRotation.toArray() }));
  }

  // Letting go of a DRAGGED body disposes its doll mid-tumble. Adopting the
  // fallen shape hands the hair back live; not handing it back at all left it
  // owned by a sim that no longer existed and frozen in mid-air — seen on a
  // dragged dummy, never on a body going limp on its own, because that one
  // keeps its doll until it settles.
  {
    const q = (x: number) => new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), x);
    const bone = { quaternion: q(0.9) };
    const joint = { bone, _initialLocalRotation: q(0) };
    const self: any = {
      __simHair: true, _limp: true,
      vrm: {
        scene: { updateMatrixWorld() {} },
        springBoneManager: {
          joints: new Set([joint]),
          reset() { bone.quaternion.copy(joint._initialLocalRotation); },
        },
      },
    };
    self._releaseHair = (Avatar.prototype as any)._releaseHair;
    self._combHair = (Avatar.prototype as any)._combHair;
    self._releaseHair({ adopt: true });
    check('a doll disposing mid-tumble hands the hair back LIVE, not frozen',
      self.__simHair === false);
    check('...keeping the pose it was dropped in',
      bone.quaternion.angleTo(q(0.9)) < 1e-6);
    check('...with the springs now resting THERE, so it falls on with her',
      joint._initialLocalRotation.angleTo(q(0.9)) < 1e-6);
    self._combHair();
    check('...and getting up restores the authored shape (no ratchet)',
      joint._initialLocalRotation.angleTo(q(0)) < 1e-6);
  }

  // a REMOTE body goes limp with no doll of its own — suppressing there would
  // freeze its hair completely, which is worse than the bug
  const c = mk();
  c.self._limp = true;            // limp, but nothing claimed the hair
  c.calls.length = 0;
  c.self.tick();
  check('a limp REMOTE (no local sim) keeps its springbone hair',
    c.calls.includes('spring'));
}

{
  // A rig with no wings must not cost anything or throw.
  const root = new THREE.Object3D();
  const self: any = { _limp: false, root, vrm: { scene: root, humanoid: {} } };
  const wings = new Wings(self);
  wings._findWings();
  check('a wingless rig finds nothing and says so', wings._wings === null);
}

console.log('\neased crossfade, interrupted (pre-review B2):');
{
  // walk → (eased, 0.5 s) jump → (linear) idle inside the ease: walk must NOT stay parked at a half weight
  const { self } = stand();
  const mk = (name: string) => { const c = new THREE.AnimationClip(name, 1, [new THREE.QuaternionKeyframeTrack('hips.quaternion', [0, 1], [0, 0, 0, 1, 0, 0, 0, 1])]); const a = self.mixer.clipAction(c); a.enabled = true; a.setEffectiveWeight(0); a.play(); return a; };
  self.actions.walk = mk('walk'); self.actions.jump = mk('jump'); self.actions.idle = self.actions.idle;
  for (const m of ['setClip', '_setAction', '_stepXfade']) self[m] = (Avatar.prototype as any)[m];
  self.update = function (dt: number) { this._stepXfade(dt); this.mixer.update(dt); };   // update()'s crossfade, then the mixer
  self.setClip('walk'); for (let i = 0; i < 30; i++) self.update(1 / 60);
  self.setClip('jump', 0, { fade: 0.5, ease: true }); for (let i = 0; i < 12; i++) self.update(1 / 60);   // 0.2 s into the ease
  const w = (a: any) => +a.getEffectiveWeight().toFixed(2);
  const before = { walk: w(self.actions.walk), jump: w(self.actions.jump), idle: w(self.actions.idle) };
  self.setClip('walk'); const cut = { ...self._xfade }; self.update(1 / 60);   // LANDED inside the ease, still holding forward — back into WALK, the clip mid-fade-out: one frame later nothing may jump by more than 0.1 and the weights still sum to ~1 (round 4 S1b)
  const after = { walk: w(self.actions.walk), jump: w(self.actions.jump), idle: w(self.actions.idle) };
  const maxMove = Math.max(...(['walk', 'jump', 'idle'] as const).map((k) => Math.abs(after[k] - before[k])));
  const sum = after.walk + after.jump + after.idle;
  check('a landing inside the ease moves no weight by more than 0.1 in one frame', maxMove <= 0.1, `before ${JSON.stringify(before)} after ${JSON.stringify(after)}`);
  check('...and the weights still sum to ~1', sum > 0.95 && sum < 1.05, `sum ${sum.toFixed(2)}`);
  // the cut continues LINEAR from where the ease left it (a smoothstep there would start flat and dip the sum)
  const lin = cut.in0 + (1 - cut.in0) * Math.min(1, (1 / 60) / cut.dur);
  check('...and the cut continues linear, not smoothstepped', cut.linear === true && Math.abs(self.actions.walk.getEffectiveWeight() - lin) < 1e-6,
    `walk ${self.actions.walk.getEffectiveWeight().toFixed(6)} want ${lin.toFixed(6)} (in0 ${cut.in0?.toFixed(3)}, dur ${cut.dur})`);
  for (let i = 0; i < 59; i++) self.update(1 / 60);                                                    // 1 s later
  self.setClip('idle'); for (let i = 0; i < 60; i++) self.update(1 / 60);   // then stop: 1 s later
  check('walk faded out after the ease was cut short', w(self.actions.walk) < 0.05, `walk ${w(self.actions.walk)} jump ${w(self.actions.jump)} idle ${w(self.actions.idle)}`);
  check('idle owns the body', w(self.actions.idle) > 0.95, `idle ${w(self.actions.idle)}`);
}

console.log('\nthe capsule stand-in can be measured and reached (round 2 N1):');
{
  const { makeCapsuleVrm } = await import('../../client/lib/avatar/capsule-body.js');
  const v: any = makeCapsuleVrm(); v.scene.updateMatrixWorld(true);
  const self: any = { vrm: v, root: v.scene, _reach: new Map(), _limp: false };
  for (const m of ['setReach', '_measureChain', 'clearReach', 'reachStatus', 'restBonePositions', '_humanoidBones', '_resolveBones']) self[m] = (Avatar.prototype as any)[m];
  let threw: any = null, got: any = null;
  try { got = self.setReach('rightHand', [0.3, 1.2, 0.4]); } catch (e) { threw = e; }
  check('setReach on the capsule does not throw', !threw, threw ? String(threw?.message).slice(0, 80) : 'no throw');
  check('...and the chain measured (setReach returned true)', got === true, `returned ${got}`);
  const chain: any = threw ? null : self._measureChain('rightHand');
  check('upper/lower arm lengths read off the puppet', !!chain && chain.L1 > 0.2 && chain.L2 > 0.2, chain ? `L1 ${chain.L1?.toFixed(2)} L2 ${chain.L2?.toFixed(2)}` : 'no chain');
}

console.log('\nmeasured jump take-off (#196 review B2):');
{
  // The jump clip does not start at frame 0: it starts where the body actually LEAVES the ground —
  // the hips coming back UP through rest height after the anticipation dip. Starting at 0 plays the
  // squat while already airborne (the mid-air-squat bug). The measurement is read off the clip's own
  // hips track, so it is bound here against synthetic tracks with known answers rather than constants.
  //
  // clipTakeoff is module-private; its consumer is setClip('jump') → `a.time = clipTakeoff(...)`,
  // so driving the real setClip binds the measurement AND its wiring together.
  // Each case needs its OWN clip object: the result is cached on clip.userData.takeoff.
  //
  // Red on: deleting the measurement (`a.time = 0`); clipTakeoff returning a constant — including
  // 0.50, the CORRECT answer for the headline fixture, because the cases carry different shapes with
  // different right answers; starting at the squat bottom instead of the rise; dropping the 1 cm
  // noise guard; searching the whole clip instead of its first half; and removing the `slot ===
  // 'jump'` gate so every clip gets re-timed.
  // (The first-half search is bound by the synthetic 7-key track with a deeper landing crouch, in CASES below.)
  // ONE declared survivor: deleting the `clip.userData.takeoff` memo write. Without it the function
  // recomputes and returns the same value, so it is a perf regression, not a behavioural one —
  // genuinely equivalent. Poisoning the memo IS behavioural and is bound (the repeated-jump case).
  const hips = (times: number[], ys: number[]) =>
    new THREE.VectorKeyframeTrack('hips.position', times, ys.flatMap((y) => [0, y, 0]));
  const jumpClip = (times: number[], ys: number[], name = 'jump') =>
    new THREE.AnimationClip(name, 1, [hips(times, ys)]);

  const timeFor = (clip: THREE.AnimationClip) => {
    const { self } = stand();
    for (const m of ['setClip', '_setAction']) self[m] = (Avatar.prototype as any)[m];
    const a = self.mixer.clipAction(clip); a.enabled = true; a.setEffectiveWeight(0); a.play();
    self.actions.jump = a;
    self.setClip('jump');
    return a.time;
  };

  // [label, hips times, hips heights, the take-off a.time must read]; rest is the first key (.864, the real jump.vrma's)
  const R = [0, 0.33, 0.50, 0.75], RY = [0.864, 0.494, 0.870, 1.20];
  const SIX = [0, 0.1, 0.2, 0.3, 0.4, 0.5];
  const CASES: [string, number[], number[], number][] = [
    ['the real shape: where the hips rise back through rest, not frame 0 nor the squat\'s bottom', R, RY, 0.50],
    ['a clip that only rises has no take-off to find', [0, 0.2, 0.4], [0.864, 0.9, 1.3], 0],
    // the dip is sought in the FIRST HALF, so the track needs enough keys: with 3, `half` is 1 and the 1 cm guard never runs
    ['a sub-centimetre wobble is not a dip (the 1 cm guard, exercised)', SIX, [0.864, 0.860, 0.858, 0.870, 1.10, 1.30], 0],
    ['…while the same shape with a real dip finds the rise', SIX, [0.864, 0.700, 0.494, 0.870, 1.10, 1.30], 0.3],
    ['a later, deeper landing crouch is not the take-off (the first-half search)', [...R, 0.95, 1.10, 1.30], [...RY, 0.700, 0.400, 0.870], 0.50],
    // the guard is bound from above too: 10 cm would call a small character's jump noise
    ['a shallow (4 cm) real dip is still a take-off', [0, 0.1, 0.2, 0.33, 0.50, 0.75], [0.864, 0.836, 0.820, 0.870, 1.10, 1.30], 0.33],
    ['a key exactly at rest height IS the take-off (`<` vs `<=`)', SIX, [0.864, 0.700, 0.494, 0.864, 1.10, 1.30], 0.3],
  ];
  for (const [label, times, ys, want] of CASES) {
    const got = timeFor(jumpClip(times, ys));
    check(`take-off: ${label}`, Math.abs(got - want) < 1e-6, `a.time = ${got}, want ${want}`);
  }
  const noHips = timeFor(new THREE.AnimationClip('jump', 1, [new THREE.QuaternionKeyframeTrack('hips.quaternion', [0, 1], [0, 0, 0, 1, 0, 0, 0, 1])]));
  check('take-off: a clip with no hips track starts at 0 rather than throwing', noHips === 0, `a.time = ${noHips}`);

  // THE CACHE ships: production reuses one loaded jump.vrma clip, so from the second jump only the memo reaches the mixer
  const shared = jumpClip(R, RY), times = [timeFor(shared), timeFor(shared), timeFor(shared)];
  check('a second and third jump on the same clip start at the same take-off (a poisoned memo can\'t ship)',
    times.every((t) => Math.abs(t - 0.50) < 1e-6), JSON.stringify(times));

  // only the jump slot is re-timed: every other slot starts at 0, even with a findable dip in its hips track
  const { CLIP_SLOTS } = await import('../../shared/clip-defs.js');
  for (const slot of CLIP_SLOTS.filter((x: string) => x !== 'jump')) {
    const { self } = stand();
    for (const m of ['setClip', '_setAction']) self[m] = (Avatar.prototype as any)[m];
    const wa = self.mixer.clipAction(jumpClip([0, 0.1, 0.2, 0.33, 0.50, 0.75], [0.864, 0.700, 0.494, 0.500, 0.870, 1.20], slot));
    wa.enabled = true; wa.setEffectiveWeight(0); wa.play();
    self.actions[slot] = wa; self.setClip(slot);
    check(`the ${slot} slot is not re-timed`, wa.time === 0, `${slot} time = ${wa.time}`);
  }
}

// house review of #260, client/lib I2: setSeatBlend clears currentSlot, and occupants.js gated the seat profile on it, so
// a seated body never met the gate (seatGate: currentSlot !== pose). playingSlot is the slot actually carrying the body:
// currentSlot outside a blend, the blend's heaviest clip (by the slot it really is) inside one.
// Mutation (must go red): make playingSlot return this.currentSlot always.
{
  const sitchair = { n: 'sitchair' }, sit = { n: 'sit' }, idle = { n: 'idle' };
  const play = (Avatar.prototype as any).playingSlot;
  const off = { currentSlot: 'walk', _sb: null, actions: { sitchair, sit, idle } };
  check('no seat blend: playingSlot is currentSlot', play.call(off) === 'walk');
  const on = { currentSlot: null, _sb: { w: new Map<any, number>([[idle, 0.2], [sitchair, 0.8]]) }, actions: { sitchair, sit, idle } };
  check('in a seat blend: the heaviest clip\'s slot', play.call(on) === 'sitchair', String(play.call(on)));
  const fell = { currentSlot: null, _sb: { w: new Map<any, number>([[sit, 1]]) }, actions: { sitchair: undefined, sit, idle } };
  check('…a fallback reads as the slot it really is (the gate then says pose fallback)', play.call(fell) === 'sit');
  check('…and a blend with nothing in it yet is no slot', play.call({ currentSlot: null, _sb: { w: new Map() }, actions: {} }) === null);
}

// Somebody else's body has only idle and walk; every other clip loads when they first use it, and idle stands in.
// Mutations (each must go red): ensureClip refuses the slot names; a loaded clip is switched to when it lands.
{
  const { setClipFor } = await import('../stubs/assets-stub.mjs');
  const asked: string[] = []; let land = () => {};
  const { self } = stand();
  for (const m of ['setClip', '_setAction', 'ensureClip', 'hydrateClips']) self[m] = (Avatar.prototype as any)[m];
  setClipFor((_vrm: any, file: string) => { asked.push(file); return new Promise((r) => { land = () => r(new THREE.AnimationClip(file, 1, [])); }); });
  const landed = async () => { land(); for (let i = 0; i < 4; i++) await null; };
  self.setClip('sitchair'); self.setClip('sitchair');
  check('a first sit asks for its file once, and idle stands in', asked.join() === 'sitting_normal_chair' && self.currentSlot === 'idle', `${asked} / ${self.currentSlot}`);
  await landed(); self.setClip('sitchair');
  check('…and sits when it lands', self.currentSlot === 'sitchair', self.currentSlot);
  self.setClip('lie'); self.setClip('idle'); await landed(); self.setClip('idle');
  check('a clip that lands after they moved on stays silent', self.currentSlot === 'idle' && self.actions.lie?.getEffectiveWeight() === 0, `${self.currentSlot} ${self.actions.lie?.getEffectiveWeight()}`);
  // Mutation: setSeatBlend starts every clip at weight 0. Somebody seated when I came would rise out of their rest pose.
  for (const m of ['setSeatBlend', '_applySeatBlend', '_seatAction']) self[m] = (Avatar.prototype as any)[m];
  self.setClip('sitchair', 0, { fade: 0 }); self.mixer.update(1 / 60);
  self.setSeatBlend([['sitchair', 1]]); self._applySeatBlend(1 / 60); self.mixer.update(1 / 60);
  check('a body already in the seat\'s clip stays in it', self.actions.sitchair.getEffectiveWeight() > 0.99, String(self.actions.sitchair.getEffectiveWeight()));
  self.setSeatBlend(null);
  // Mutation: setSeatBlend counts only a loaded clip as already playing. On a first sit the idle that stands in dropped to 1/6 and climbed back.
  self.mixer.update(1); self.actions.idle.time = 0.4;
  self.setSeatBlend([['sit', 1]]); self._applySeatBlend(1 / 60);
  check('a first seat still loading: the idle that stands in keeps its weight and its place', self.actions.idle.getEffectiveWeight() > 0.99 && self.actions.idle.time === 0.4, `${self.actions.idle.getEffectiveWeight()} at ${self.actions.idle.time}`);
  await landed(); self._applySeatBlend(1 / 60);
  check('…and hands over smoothly when the clip lands', Math.abs(self.actions.idle.getEffectiveWeight() + self.actions.sit.getEffectiveWeight() - 1) < 1e-6 && self.actions.sit.getEffectiveWeight() > 0, `${self.actions.idle.getEffectiveWeight()} + ${self.actions.sit?.getEffectiveWeight()}`);
  self.setSeatBlend(null);
  // Mutation: the failed load is kept. One lost download and nobody on that page sits until it's reloaded.
  const later = globalThis.setTimeout, said = console.warn; let again = () => {}; (globalThis as any).setTimeout = (f: any) => { again = f; }; console.warn = () => {};
  asked.length = 0; setClipFor(async (_v: any, file: string) => { asked.push(file); throw new Error('offline'); });
  self.setClip('fall'); for (let i = 0; i < 6; i++) await null; self.setClip('fall'); again(); self.setClip('fall');
  globalThis.setTimeout = later; console.warn = said;
  check('a clip whose download failed is asked for again a little later, not every frame', asked.length === 2, asked.join());
  asked.length = 0; self.setClip('swim'); self.setClip('tread');
  check('swimming is drawn, so no file is asked for', asked.length === 0, asked.join());
  setClipFor(async () => null);
}

// #282: a clip that LOWERS the hips (sit, lie) — the drop belongs to the root, on every screen. A watcher keeps
// the last clip it saw playing under a limp remote; an agent's sim has no clip and measures its root from rest
// hips. Without the hold, a watcher drew an agent fallen from lying 0.74 m under the floor.
console.log('\na lowering clip under a limp body (#282):');
for (const { constant, pivot } of [{ constant: false, pivot: false }, { constant: true, pivot: false }, { constant: true, pivot: true }]) {
  const REST = 0.9, LOW = 0.1, S = pivot ? 1.4 : 1;
  const { self, nodes } = stand({ constant, pivot });
  self.vrm.humanoid.normalizedRestPose = { hips: { position: [0, REST, 0] } };
  // the lie clip: hips held low (constant: written once by three.js and never again)
  const hipsTrack = new THREE.VectorKeyframeTrack('hips.position', [0, 0.5, 1],
    constant ? [0, LOW, 0, 0, LOW, 0, 0, LOW, 0] : [0, LOW, 0, 0, LOW + 0.02, 0, 0, LOW, 0]);
  const clip = new THREE.AnimationClip('lie', 1, [hipsTrack]);
  const lie = self.mixer.clipAction(clip); lie.play(); lie.setEffectiveWeight(1);
  self.tick();
  const label = pivot ? ' (scaled, half-turned parent)' : constant ? ' (a constant track)' : '';
  const hipsWorldY = () => { self.root.updateMatrixWorld(true); return nodes.hips.getWorldPosition(new THREE.Vector3()).y; };

  // a REMOTE going limp: its root comes off the wire, so nothing is baked
  {
    const r = stand({ constant, pivot });
    r.self.vrm.humanoid.normalizedRestPose = { hips: { position: [0, REST, 0] } };
    const a = r.self.mixer.clipAction(clip); a.play(); a.setEffectiveWeight(1);
    r.self.tick();
    r.self.setLimp(true);
    r.self.tick();
    check(`a remote's hips are held at REST while limp${label}`, Math.abs(r.nodes.hips.position.y - REST) < 1e-9,
      `hips y ${r.nodes.hips.position.y}`);
    check(`...and its root is left to the wire${label}`, r.self.root.position.y === 0, `root y ${r.self.root.position.y}`);
  }

  // YOUR OWN body going limp: the drop moves onto the root, and nothing on screen moves
  const before = hipsWorldY();
  self.setLimp(true, { bake: true });
  check(`your own body: the clip's drop moves onto the root${label}`,
    Math.abs(self.root.position.y - (before - S * REST)) < 1e-6 && Math.abs(before - S * LOW) < 0.03 * S,
    `root y ${self.root.position.y} (want ${before - S * REST}), hips ${nodes.hips.position.y}`);
  check(`...and the hips do not move on screen as it does${label}`, Math.abs(hipsWorldY() - before) < 1e-6,
    `${before} -> ${hipsWorldY()}`);
  self.tick(); self.tick(0.3);
  check(`...and stay at rest after the mixer writes again${label}`, Math.abs(nodes.hips.position.y - REST) < 1e-9,
    `hips y ${nodes.hips.position.y}`);
  self.setLimp(false);
  check(`getting up hands the clip's hips back${label}`, Math.abs(nodes.hips.position.y - LOW) < 0.03,
    `hips y ${nodes.hips.position.y}`);
}

console.log('\nwings: rest is the rest recorded at load, so a rebuild while folded does not fold twice:');
{
  // Rests that are real rotations about varied axes, so a wrong rest source or composition order shows.
  const SHARED_L_UPPER = [-0.61553, +0.10840, -0.23210, +0.74532];
  // springs: give every wing bone a spring joint holding its rest, as three-vrm does for real wings (springbones).
  const make = (springs = false) => {
    const st = wingStand();
    const names = Object.keys(st.nodes).filter((n) => /^[LR]_Wing_(Upper|Lower)(_\d+)?$/.test(n));
    names.forEach((n, i) => st.nodes[n].quaternion.setFromAxisAngle(new THREE.Vector3(0.3, 1, 0.2 * i).normalize(), 0.4 + 0.1 * i));
    st.self.vrm.userData = { boneRest: Object.fromEntries(names.map((n) => [n, { q: st.nodes[n].quaternion.toArray(),
      p: st.nodes[n].position.toArray(), s: st.nodes[n].scale.toArray() }])) };
    const joints = new Set(springs ? names.map((n) => ({ bone: st.nodes[n], _initialLocalRotation: st.nodes[n].quaternion.clone() })) : []);
    if (springs) st.self.vrm.springBoneManager = { joints };
    st.self.wings._wings = undefined; st.self.wings._findWings();
    return { st, names, joints };
  };
  const { st, names } = make(), { st: twin } = make();
  const loadedQ = (n: string) => new THREE.Quaternion().fromArray(st.self.vrm.userData.boneRest[n].q);
  const want = loadedQ('L_Wing_Upper').multiply(new THREE.Quaternion(...SHARED_L_UPPER));
  const off = () => st.nodes.L_Wing_Upper.quaternion.angleTo(want);
  const tick = (n: number) => { for (let i = 0; i < n; i++) { st.self.tick(); twin.self.tick(); } };
  st.self.wingsFolded = true; tick(360);
  check('the shared fold lands on loaded rest * WING_FOLDED (L_Wing_Upper)', off() < 1e-3, `${off().toFixed(5)} rad`);
  st.self.wings._wings = undefined; st.self.wings._findWings();
  const restOff = Math.max(...st.self.wings._wings.map((w: any) => w.rest.angleTo(loadedQ(w.node.name))));
  check('...rest after a rebuild while folded is still the loaded rest', restOff < 1e-6, `${restOff.toExponential(2)} rad`);
  tick(360);
  check('...and the fold still lands on loaded rest * WING_FOLDED, not folded twice', off() < 1e-3, `${off().toFixed(5)} rad`);
  st.self.wingsFolded = false; tick(600);
  const back = Math.max(...names.map((n) => st.nodes[n].quaternion.angleTo(twin.nodes[n].quaternion)));
  check('...unfolding returns to the pose of a body that never folded', back < 1e-4, `${back.toExponential(2)} rad`);

  // The lasting way a spring rest comes to hold the folded pose: _releaseHair({ adopt: true }) copies each live
  // bone into its joint's _initialLocalRotation. A rebuild after that must still take the loaded rest, not the spring's.
  const sp = make(true), loadedSp = (n: string) => new THREE.Quaternion().fromArray(sp.st.self.vrm.userData.boneRest[n].q);
  const spTick = (n: number) => { for (let i = 0; i < n; i++) sp.st.self.tick(); };
  sp.st.self.wingsFolded = true; spTick(360);
  const folded = sp.st.nodes.L_Wing_Upper.quaternion.clone();
  for (const j of sp.joints) j._initialLocalRotation.copy(j.bone.quaternion);   // as _releaseHair({ adopt: true })
  sp.st.self.wings._wings = undefined; sp.st.self.wings._findWings();
  const spRestOff = Math.max(...sp.st.self.wings._wings.map((w: any) => w.rest.angleTo(loadedSp(w.node.name))));
  check('with spring rests holding the folded pose, rest after a rebuild is still the loaded rest', spRestOff < 1e-6, `${spRestOff.toExponential(2)} rad`);
  spTick(360);
  const spOff = sp.st.nodes.L_Wing_Upper.quaternion.angleTo(folded);
  check('...and the fold does not land twice', spOff < 1e-3, `${spOff.toFixed(5)} rad`);
}

console.log('\nwings: a rig\'s own fold, from its one-frame wings-folded clip (via rigPosesOf):');
{
  const { GLTFLoader } = await import('../../client/node_modules/three/examples/jsm/loaders/GLTFLoader.js');
  const { glbOf } = await import('../fixtures/body-fixture.ts');
  const { WINGS_FOLDED } = await import('../../shared/wing-presence.js');
  const { rigPosesOf, MAX_RIG_POSES, MAX_POSE_BONES } = await import('../../shared/rig-poses.js');

  const NAMES = ['L_Wing_Upper', 'L_Wing_Upper_1', 'L_Wing_Upper_2', 'L_Wing_Lower', 'L_Wing_Lower_1', 'L_Wing_Lower_2',
    'R_Wing_Upper', 'R_Wing_Upper_1', 'R_Wing_Upper_2', 'R_Wing_Lower', 'R_Wing_Lower_1', 'R_Wing_Lower_2'];
  const delta: Record<string, THREE.Quaternion> = {};
  for (const n of NAMES) {
    const depth = n.endsWith('_1') ? 1 : n.endsWith('_2') ? 2 : 0;
    delta[n] = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), [70, 160, 150][depth] * (n.startsWith('L_') ? 1 : -1) * Math.PI / 180);
  }
  const clipOf = (keys: Record<string, THREE.Quaternion | number[]>, name = WINGS_FOLDED) => new THREE.AnimationClip(name, 0,
    Object.entries(keys).map(([n, q]) => new THREE.QuaternionKeyframeTrack(`${n}.quaternion`, [0], Array.isArray(q) ? q : q.toArray())));
  const restOf = (st: any, n: string) => (st.self.vrm.userData?.boneRest?.[n] ? new THREE.Quaternion().fromArray(st.self.vrm.userData.boneRest[n].q) : st.nodes[n].quaternion.clone());
  const keysFor = (st: any, only = (_n: string) => true) => Object.fromEntries(NAMES.filter(only).map((n) => [n, restOf(st, n).multiply(delta[n])]));
  const withClip = (st: any, clips: THREE.AnimationClip[]) => {
    st.self.vrm.userData ??= {};
    st.self.vrm.userData.rigPoses = rigPosesOf(clips);
    st.self.wings._wings = undefined; st.self.wings._findWings();
  };
  const settle = (st: any, folded: boolean, secs = 6) => { st.self.wingsFolded = folded; for (let i = 0; i < secs * 60; i++) st.self.tick(); };
  const off = (st: any, n: string, want: THREE.Quaternion) => st.nodes[n].quaternion.angleTo(want);
  const reach = (st: any, chain: string) => { st.self.root.updateMatrixWorld(true);
    return st.nodes[chain].getWorldPosition(new THREE.Vector3()).distanceTo(st.tipPos(`${chain}_tip`)); };
  const SHARED_L_UPPER = new THREE.Quaternion(-0.61553, +0.10840, -0.23210, +0.74532);

  // 1. Own clip found by name among sibling clips (both kept in rigPoses), compacts chain, lands on keys
  const own = wingStand(); const ownKeys = keysFor(own);
  withClip(own, [clipOf({ L_Wing_Upper: [0, 0, 0, 1] }, 'wave'), clipOf(ownKeys)]);
  const open = reach(own, 'L_Wing_Upper'); settle(own, true);
  const worst = Math.max(...NAMES.map((n) => off(own, n, ownKeys[n] as THREE.Quaternion)));
  const shut = reach(own, 'L_Wing_Upper');
  check('wings-folded clip found among sibling clips (both kept in rigPoses): every bone lands on its key and chain compacts',
    own.self.wings.foldSource === 'clip' && !!own.self.vrm.userData.rigPoses.wave?.bones?.L_Wing_Upper
    && worst < 1e-3 && shut < open * 0.8,
    `${(worst * 180 / Math.PI).toFixed(3)} deg off, ${open.toFixed(3)} -> ${shut.toFixed(3)} m`);

  // 3. Unnamed wing bone stays at rest; non-wing and non-rotation tracks are ignored alongside a real wing track
  const part = wingStand(); const partKeys = keysFor(part, (n) => n.startsWith('L_'));
  const rRest = restOf(part, 'R_Wing_Upper'), chestBefore = part.nodes.upperChest.quaternion.clone();
  const mixed = clipOf({ ...partKeys, upperChest: [0, 0, 1, 0] });
  mixed.tracks.push(new THREE.VectorKeyframeTrack('L_Wing_Upper.position', [0], [9, 9, 9]));
  withClip(part, [mixed]); settle(part, true);
  check('unnamed wing stays at rest; non-wing and non-rotation tracks are ignored alongside a valid wing track',
    part.self.wings.foldSource === 'clip' && off(part, 'R_Wing_Upper', rRest) < 1e-3
    && off(part, 'L_Wing_Upper', partKeys.L_Wing_Upper as THREE.Quaternion) < 1e-3
    && part.nodes.upperChest.quaternion.angleTo(chestBefore) < 1e-9 && part.nodes.L_Wing_Upper.position.x < 9);

  // 4. Ten fold/unfold cycles have no drift; side-by-side bodies keep independent folds
  const twin = wingStand(); withClip(twin, [clipOf(keysFor(twin))]);
  const cyc = wingStand(); withClip(cyc, [clipOf(keysFor(cyc))]);
  for (let c = 0; c < 10; c++) { cyc.self.wingsFolded = c % 2 === 0; for (let i = 0; i < 90; i++) { cyc.self.tick(); twin.self.tick(); } }
  cyc.self.wingsFolded = false; for (let i = 0; i < 600; i++) { cyc.self.tick(); twin.self.tick(); }
  const drift = Math.max(...NAMES.map((n) => cyc.nodes[n].quaternion.angleTo(twin.nodes[n].quaternion)));
  const bPlain = wingStand(); const bRest = restOf(bPlain, 'L_Wing_Upper');
  const aOwn = wingStand(); const aKeys = keysFor(aOwn); withClip(aOwn, [clipOf(aKeys)]);
  aOwn.self.wingsFolded = true; bPlain.self.wingsFolded = true; for (let i = 0; i < 360; i++) { aOwn.self.tick(); bPlain.self.tick(); }
  check('ten fold/unfold cycles do not drift, and side-by-side bodies keep independent folds',
    drift < 1e-4 && bPlain.self.wings.foldSource === 'default'
    && off(bPlain, 'L_Wing_Upper', bRest.multiply(SHARED_L_UPPER)) < 1e-3
    && off(aOwn, 'L_Wing_Upper', aKeys.L_Wing_Upper as THREE.Quaternion) < 1e-3, `${drift.toExponential(2)} rad`);

  // 5. Refused clips fall back to default (NaN, zero-length, |q|=3, 0 wing rotation tracks, duplicate bone track, duplicate clip)
  const nan = wingStand(); const nanKeys: any = keysFor(nan); nanKeys.L_Wing_Lower = [NaN, 0, 0, 1];
  withClip(nan, [clipOf(nanKeys)]); settle(nan, true);
  const zero = wingStand(); const zeroKeys: any = keysFor(zero); zeroKeys.L_Wing_Lower = [0, 0, 0, 0];
  withClip(zero, [clipOf(zeroKeys)]);
  const big = wingStand(); const bigKeys: any = keysFor(big); bigKeys.L_Wing_Lower = [3, 0, 0, 0];
  withClip(big, [clipOf(bigKeys)]);
  const emptyClip = wingStand();
  withClip(emptyClip, [new THREE.AnimationClip(WINGS_FOLDED, 0, [new THREE.VectorKeyframeTrack('L_Wing_Upper.position', [0], [9, 9, 9])])]);
  const dupTrack = wingStand(); const dtClip = clipOf(keysFor(dupTrack));
  dtClip.tracks.push(new THREE.QuaternionKeyframeTrack('L_Wing_Upper.quaternion', [0], [0, 0, 0, 1]));
  withClip(dupTrack, [dtClip]);
  const dupClip = wingStand(); withClip(dupClip, [clipOf(keysFor(dupClip)), clipOf(keysFor(dupClip))]);
  check('refused clips (NaN/zero/oversize key, 0 wing rotation tracks, duplicate bone track, duplicate clip) fall back cleanly to default',
    nan.self.wings.foldSource === 'default' && NAMES.every((n) => Number.isFinite(nan.nodes[n].quaternion.w))
    && zero.self.wings.foldSource === 'default'
    && big.self.wings.foldSource === 'default'
    && emptyClip.self.wings.foldSource === 'default'
    && dupTrack.self.wings.foldSource === 'default'
    && dupClip.self.wings.foldSource === 'default');

  // 6. Rotated loaded boneRest (#457) lands on absolute key initially and after rebuild while folded
  const rot = wingStand();
  NAMES.forEach((n, i) => rot.nodes[n].quaternion.setFromAxisAngle(new THREE.Vector3(1, 0.5, 0.2 * i).normalize(), 0.5 + 0.07 * i));
  rot.self.vrm.userData = { boneRest: Object.fromEntries(NAMES.map((n) => [n, { q: rot.nodes[n].quaternion.toArray(), p: rot.nodes[n].position.toArray(), s: rot.nodes[n].scale.toArray() }])) };
  const rotKeys = keysFor(rot); withClip(rot, [clipOf(rotKeys)]); settle(rot, true);
  const rotOff = () => Math.max(...NAMES.map((n) => off(rot, n, rotKeys[n] as THREE.Quaternion)));
  const rotFirst = rotOff();
  rot.self.wings._wings = undefined; rot.self.wings._findWings(); settle(rot, true);
  check('rotated loaded boneRest lands on absolute key initially and after rebuild while folded',
    rotFirst < 1e-3 && rotOff() < 1e-3, `${rotFirst.toFixed(5)} / ${rotOff().toFixed(5)} rad`);

  // 7. 170 deg fold under idle sweep moves smoothly without branch-flip jump and lands on key
  const half = wingStand(); const h = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), 170 * Math.PI / 180);
  const halfKeys = Object.fromEntries(NAMES.map((n) => [n, restOf(half, n).multiply(h)])); withClip(half, [clipOf(halfKeys)]);
  for (let i = 0; i < 300; i++) half.self.tick();
  half.self.wingsFolded = true; let jump = 0;
  for (let i = 0; i < 360; i++) {
    const was = NAMES.map((n) => half.nodes[n].quaternion.clone()); half.self.tick();
    NAMES.forEach((n, k) => { jump = Math.max(jump, half.nodes[n].quaternion.angleTo(was[k])); });
  }
  const halfOff = Math.max(...NAMES.map((n) => off(half, n, halfKeys[n] as THREE.Quaternion)));
  check('170 deg fold under idle sweep moves smoothly frame-to-frame and lands on its key',
    jump < 0.15 && halfOff < 1e-3, `${jump.toFixed(3)} rad max step, ${halfOff.toFixed(5)} rad off`);

  // 7. Real GLTFLoader CUBICSPLINE ([inTangent, value, outTangent]) through rigPosesOf + MAX_RIG_POSES & MAX_POSE_BONES caps
  const q90 = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.PI / 2);
  const cubicBin = new Uint8Array(4 + 48), cdv = new DataView(cubicBin.buffer);
  cdv.setFloat32(0, 0, true);
  [0, 0, 0, 1, ...q90.toArray(), 0, 0, 0, 0].forEach((v, k) => cdv.setFloat32(4 + k * 4, v, true));
  const cubicJson = {
    asset: { version: '2.0' }, scene: 0, scenes: [{ nodes: [0] }],
    nodes: [{ name: 'Chest', children: [1] }, { name: 'L_Wing_Upper', rotation: [0, 0, 0, 1] }],
    buffers: [{ byteLength: cubicBin.length }],
    bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: 4 }, { buffer: 0, byteOffset: 4, byteLength: 48 }],
    accessors: [
      { bufferView: 0, componentType: 5126, count: 1, type: 'SCALAR', min: [0], max: [0] },
      { bufferView: 1, componentType: 5126, count: 3, type: 'VEC4' },
    ],
    animations: [{ name: WINGS_FOLDED, samplers: [{ input: 0, output: 1, interpolation: 'CUBICSPLINE' }], channels: [{ sampler: 0, target: { node: 1, path: 'rotation' } }] }],
  };
  const cubicGlb = glbOf(cubicJson, cubicBin);
  const cubicGltf: any = await new Promise((res, rej) => new GLTFLoader().parse(cubicGlb.slice().buffer, '', res, rej));
  const cubicStand = wingStand(); withClip(cubicStand, cubicGltf.animations); settle(cubicStand, true);
  const flood = rigPosesOf(Array.from({ length: MAX_RIG_POSES + 20 }, (_, i) => ({ name: `pose_${i}`, tracks: [] })));
  const mkTracks = (n: number, pfx: string) => Array.from({ length: n }, (_, i) => ({ name: `${pfx}_${i}.quaternion`, times: [0], values: [0, 0, 0, 1] }));
  const atMax = rigPosesOf([
    { name: 'heavy', tracks: mkTracks(MAX_POSE_BONES, 'a') },
    { name: WINGS_FOLDED, tracks: [{ name: 'L_Wing_Upper.quaternion', times: [0], values: q90.toArray() }] },
  ]);
  const overMax = rigPosesOf([{ name: WINGS_FOLDED, tracks: [{ name: 'L_Wing_Upper.quaternion', times: [0], values: q90.toArray() }, ...mkTracks(MAX_POSE_BONES, 'b')] }]);
  const overStand = wingStand();
  overStand.self.vrm.userData = { rigPoses: overMax }; overStand.self.wings._wings = undefined; overStand.self.wings._findWings();
  check('GLTFLoader CUBICSPLINE reads value through rigPosesOf; clip-count and per-clip bone caps refuse cleanly without starving sibling clips',
    cubicStand.self.wings.foldSource === 'clip' && off(cubicStand, 'L_Wing_Upper', q90) < 1e-3
    && Object.keys(flood).length === MAX_RIG_POSES
    && Object.keys(atMax.heavy?.bones ?? {}).length === MAX_POSE_BONES && !!atMax[WINGS_FOLDED]?.bones?.L_Wing_Upper
    && typeof overMax[WINGS_FOLDED]?.error === 'string' && overStand.self.wings.foldSource === 'default',
    `src=${cubicStand.self.wings.foldSource}, cap=${Object.keys(flood).length}, heavy=${Object.keys(atMax.heavy?.bones ?? {}).length}, over=${overMax[WINGS_FOLDED]?.error}`);
}

// a held KNEEL (a pose's hips translation) over a clip that never writes the hips: going limp bakes the kneel and
// then the clip, and getting up must hand back the clip's hips, not the kneel nobody owns any more (PR #283 review)
{
  const REST = 0.9, KNEEL = -0.4;
  const { self, nodes } = stand({ constant: true });
  self.vrm.humanoid.normalizedRestPose = { hips: { position: [0, REST, 0] } };
  nodes.hips.position.set(0, REST, 0);   // the idle clip has no hips.position track: rest is the clip's value
  self.tick();
  self.setPose({ hips: { t: [0, KNEEL, 0] } });
  for (let i = 0; i < 60; i++) self.tick();
  check('a held kneel lowers the hips (the fixture)', Math.abs(nodes.hips.position.y - (REST + KNEEL)) < 1e-3,
    `hips y ${nodes.hips.position.y}`);
  self.setLimp(true, { bake: true });
  check('going limp from a kneel: the kneel is on the root', Math.abs(self.root.position.y - KNEEL) < 1e-6,
    `root y ${self.root.position.y}`);
  check('...and the hips are at rest', Math.abs(nodes.hips.position.y - REST) < 1e-9, `hips y ${nodes.hips.position.y}`);
  self.tick();
  self.setLimp(false);
  for (let i = 0; i < 5; i++) self.tick();
  check('getting up from a kneel hands back the clip\'s hips, not the kneel', Math.abs(nodes.hips.position.y - REST) < 1e-6,
    `hips y ${nodes.hips.position.y}`);
}

// Creator overlay gestures (#555): a held gesture pose must beat a moving base/idle mixer every frame
// (Three.js skips applying unchanged keyframes), and finishing before wall-clock `until` must never snap
// to rest/bind pose for a frame before returning cleanly to idle.
console.log('\ncreator overlay gesture over moving idle (#555):');
{
  const scene = new THREE.Group();
  const mitten = new THREE.Object3D();
  mitten.name = 'MittenR';
  mitten.position.set(0, 0, 0); // rest/bind pose = 0 (far from both idle [0.5..1.5] and held gesture 3.0)
  scene.add(mitten);
  const idleClip = new THREE.AnimationClip('IdleBob', 1.0, [
    new THREE.VectorKeyframeTrack('MittenR.position', [0, 0.5, 1.0], [0, 0.5, 0, 0, 1.5, 0, 0, 0.5, 0]),
  ]);
  // Gesture rises 0->0.2s, HOLDS STILL at y=3.0 from 0.2s..0.8s, returns to 2.5 at 1.0s
  const pointClip = new THREE.AnimationClip('Point', 1.0, [
    new THREE.VectorKeyframeTrack('MittenR.position', [0, 0.2, 0.8, 1.0], [0, 1.0, 0, 0, 3.0, 0, 0, 3.0, 0, 0, 2.5, 0]),
  ]);
  const mixer = new THREE.AnimationMixer(scene);
  const idleAction = mixer.clipAction(idleClip);
  idleAction.enabled = true; idleAction.setEffectiveWeight(1); idleAction.play();
  const pointAction = mixer.clipAction(pointClip);
  pointAction.enabled = true; pointAction.setEffectiveWeight(0);

  const av: any = Object.assign(Object.create(Avatar.prototype), {
    root: scene,
    vrm: { scene, humanoid: null, userData: { bodyTags: { ok: true, fromVrm: false, clips: { idle: 'IdleBob', point: 'Point' } } }, update() {} },
    mixer,
    actions: { idle: idleAction, point: pointAction },
    extraClips: new Map(),
    onceAnim: null,
    _composed: new Map(),
    _limp: false,
    _xfade: null,
    _sb: null,
    locomotion: null,
    postureSlot: 'idle',
    bodyRuntime: null,
    face: { update() {} },
    wings: { update() {} },
    plate: { update() {} },
    _applySwim: null,
    _reach: null,
    _override: null,
    _anims: null,
    _seatHold: null,
    _holdPose: null,
    _seatLook: null,
    _ghost: null,
    gaze: new THREE.Object3D(),
    pitch: 0,
    yaw: 0,
  });
  av._applyOverride = () => {};
  av._applyAnims = () => {};
  av._applyReach = () => {};
  av._applyBreath = () => {};
  av._vrmUpdate = () => {};
  av._springsLimp = () => {};

  // Warm up idle so mixer is actively moving MittenR in [0.5..1.5]
  let now = 10_000;
  for (let i = 0; i < 10; i++) { now += 16; av.update(0.016, now); }
  const idleBefore = mitten.position.y;
  check('fixture: moving idle lifts MittenR away from rest pose 0', idleBefore > 0.45 && idleBefore < 1.55, `y=${idleBefore}`);

  const res = await av.playOnce('point');
  av.onceAnim.until = now + 1500; // wall clock slightly behind dt sum, forcing LoopOnce to hit duration before `until`
  const holdYs: number[] = [];
  let minDuringGesture = Infinity;
  let elapsed = 0;
  const dt = 0.05;
  // Step 20 frames = 1.00s total; frame 20 crosses clip.duration (1.0s) while `now` (now0 + 1000) < `until` (now0 + 1500)
  for (let i = 0; i < 20; i++) {
    now += 50;
    elapsed += dt;
    av.update(dt, now);
    minDuringGesture = Math.min(minDuringGesture, mitten.position.y);
    if (elapsed >= 0.24 && elapsed <= 0.76) holdYs.push(mitten.position.y);
  }
  const endFrameY = mitten.position.y;
  const holdDrift = Math.max(...holdYs.map((y) => Math.abs(y - 3.0)));
  check('held creator gesture overrides moving idle on every plateau frame',
    res?.ok === true && holdYs.length >= 8 && holdDrift < 1e-4,
    `holdYs=${holdYs.map((y) => y.toFixed(3)).join(',')} maxDrift=${holdDrift.toExponential(2)}`);
  check('gesture finishing before wall-clock `until` holds its final pose instead of snapping to rest (y=0)',
    Math.abs(endFrameY - 2.5) < 1e-4 && minDuringGesture > 0.45,
    `endFrameY=${endFrameY.toFixed(4)} minDuringGesture=${minDuringGesture.toFixed(4)}`);

  // Next frame: paused overlay cancels cleanly and returns to moving idle (never rest 0)
  now += 50;
  av.update(dt, now);
  check('frame after overlay completion clears onceAnim and hands back to moving idle cleanly',
    av.onceAnim === null && mitten.position.y >= 0.49 && mitten.position.y <= 1.51,
    `onceAnim=${!!av.onceAnim} y=${mitten.position.y.toFixed(4)}`);
}

{ // a body is culled as one sphere made from its bones, so a pose that leaves its bind never takes it out of a view it is in
  const { cullAsOneBody } = await import('../../client/lib/avatar/body-bounds.js'), { renderer } = await import('../stubs/core-stub.mjs') as any;
  renderer.info = { ...renderer.info, frame: 1 };
  const geo = new THREE.BoxGeometry(0.4, 1.8, 0.4).translate(0, 0.9, 0), n = geo.attributes.position.count;   // the top half on the second bone
  geo.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(Array.from({ length: n }, (_, i) => [geo.attributes.position.getY(i) > 0.9 ? 1 : 0, 0, 0, 0]).flat(), 4));
  geo.setAttribute('skinWeight', new THREE.Float32BufferAttribute(Array.from({ length: n }, () => [1, 0, 0, 0]).flat(), 4));
  const hips = new THREE.Bone(), arm = new THREE.Bone(), root = new THREE.Group(), mesh = new THREE.SkinnedMesh(geo, new THREE.MeshBasicMaterial()); hips.position.y = 0.9; hips.add(arm); mesh.add(hips); root.add(mesh); root.updateMatrixWorld(true);
  mesh.bind(new THREE.Skeleton([hips, arm])); const on = cullAsOneBody(root, renderer), cam = new THREE.PerspectiveCamera(40, 1, 0.1, 100), view = new THREE.Frustum();
  const inView = (x: number, to: number) => { renderer.info.frame++; cam.position.set(x, 1, 0); cam.lookAt(x, 1, to); cam.updateMatrixWorld(true); view.setFromProjectionMatrix(new THREE.Matrix4().multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse)); return mesh.frustumCulled && mesh.intersectsFrustum(view); };
  root.position.set(0, 0, -8); root.updateMatrixWorld(true); const ahead = inView(0, -1), behind = inView(0, 1);
  arm.position.set(30, 0, 0); root.updateMatrixWorld(true); const thrown = inView(30, -1);   // a limb 30 m from where it was bound (a ragdoll, a stretched rig)
  check('a body in front is drawn, one behind the view is not, and one whose limb is far from its bind is drawn where the limb is', on && ahead && !behind && thrown, JSON.stringify({ on, ahead, behind, thrown }));
  const mitten = new THREE.BoxGeometry(0.1, 0.1, 0.1).translate(6, 1, 0), k = mitten.attributes.position.count, one = new THREE.Bone(), cloud = new THREE.Group();   // a hand floating 6 m from the one bone it hangs on
  mitten.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(new Array(k * 4).fill(0), 4)); mitten.setAttribute('skinWeight', new THREE.Float32BufferAttribute(Array.from({ length: k }, () => [1, 0, 0, 0]).flat(), 4));
  const hand = new THREE.SkinnedMesh(mitten, new THREE.MeshBasicMaterial()); hand.add(one); cloud.add(hand); cloud.position.z = -8; cloud.updateMatrixWorld(true); hand.bind(new THREE.Skeleton([one]), new THREE.Matrix4()); cullAsOneBody(cloud, renderer);
  inView(6, -1); check('a hand that floats far from its bone is drawn when you look at it', hand.intersectsFrustum(view));
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
