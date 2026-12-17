// Sub-object motion — headless checks for client/lib/motion.js's part tier.
//
// Orrery's segmented exports name their parts (tripo_part_N); a component
// `motion:<slot>` with the node in `value.node` animates that node alone. The
// fixtures use the OLDER stored forms the reader still takes (shared/protocol/
// names.js motionNode): the key as the node, and `motion.part`; the authority
// refuses both in a new write. These checks pin the contract: the root never moves for a part
// motion, the pivot point is a real hinge (fixed in the parent frame),
// several parts move independently, a vanished part-motion restores the rest
// pose, and whole-entity motion is untouched by any of it.
//
// Run: bun run test/client/parts-test.ts   (no servers, no GPU)

import { plugin } from 'bun';
import { stubResolve, stubModule } from '../harness/stub.ts';
import { fileURLToPath } from 'node:url';
import { suite } from "../gate/suite.ts";

// Bun 1.3.x caches transpiled module graphs globally by content. A failed
// plugin-resolved path can therefore survive into a later checkout and bypass
// onResolve entirely. Tests need deterministic resolver behavior; production
// runtime keeps Bun's normal cache. Re-exec once because this setting is read
// at process startup.
if (process.env.__EIDO_TEST_CACHE_OFF !== '1') {
  const child = Bun.spawnSync({
    cmd: [process.execPath, import.meta.path, ...process.argv.slice(2)],
    env: {
      ...process.env,
      BUN_RUNTIME_TRANSPILER_CACHE_PATH: '0',
      __EIDO_TEST_CACHE_OFF: '1',
    },
    stdout: 'inherit',
    stderr: 'inherit',
  });
  process.exit(child.exitCode ?? 1);
}

const CORE = fileURLToPath(new URL('../stubs/core-stub.mjs', import.meta.url));
const PARTS = fileURLToPath(new URL('../stubs/parts-stub.mjs', import.meta.url));
const COLLIDERS = fileURLToPath(new URL('../stubs/colliders-stub.mjs', import.meta.url));
plugin({
  name: 'parts-stub',
  setup(build) {
    // one specifier, one file — './colliders.js' goes through a re-export
    // shim over parts-stub rather than to parts-stub itself. Two specifiers
    // resolving to one plugin-returned path is the configuration that breaks
    // on macOS Bun 1.3.14 (see colliders-stub.mjs for the evidence).
    stubResolve(build, /^(\.\.?\/)+core\.js$/, () => ({ path: CORE }));
    stubResolve(build, /^(\.\.?\/)+world\.js$/, () => ({ path: PARTS }));
    stubResolve(build, /^(\.\.?\/)+colliders\.js$/, () => ({ path: COLLIDERS }));
    // motion.js reads one clock from remotes.js; lookats.js walks remotes and reads bus/CONFIG/identityOf
    stubModule(build, /^(\.\.?\/)+(?:client\/lib\/)?(player\/)?remotes\.js$/, "export const serverNow = () => Date.now(), remotes = new Map();");
    stubModule(build, /^(\.\.?\/)+base\.js$/, "export const bus = { on() {}, emit() {} }, CONFIG = { name: 'me' };");
    stubModule(build, /^(\.\.?\/)+net\.js$/, "export const identityOf = () => null;");
    stubModule(build, /^(\.\.?\/)+xr\/xrbody\.js$/, "export const xrHandWorld = () => null;");
    stubModule(build, /^\.\/socksignals\.js$/, "export const socketSignals = () => ({});");
  },
});

const { THREE } = await import('../stubs/core-stub.mjs');
const { entities, comps } = await import('../stubs/parts-stub.mjs');
const { tickMotion } = await import('../../client/lib/motion.js');

const S = suite("parts");
const check = (name: string, ok: unknown, detail?: unknown) => S.check(name, ok, detail);
const v = (...a: number[]) => new THREE.Vector3(...a);

// A swing the shape Orrery ships: a scaled wrapper, a frame, a seat.
function makeSwing() {
  const root = new THREE.Object3D(); root.name = 'orrery_scale';
  const frame = new THREE.Object3D(); frame.name = 'tripo_part_fused_0';
  const seat = new THREE.Object3D(); seat.name = 'tripo_part_3';
  seat.position.set(0.014, -0.307, -0.012);
  const chains = new THREE.Object3D(); chains.name = 'tripo_part_2';
  chains.position.set(0.005, -0.163, -0.176);
  root.add(frame); root.add(seat); root.add(chains);
  return { root, frame, seat, chains };
}

console.log('\n━━ part motion: the named node moves, the entity does not ━━');
{
  const { root, seat } = makeSwing();
  entities.set('swing', root);
  // t0 = now → theta(0) = amp exactly: deterministic
  comps.set('swing', { 'motion:tripo_part_3': { type: 'pendulum', axis: [0, 0, 1], pivot: [0, 0.6, 0], amp: 0.5, period: 3, damp: 0, t0: Date.now() } });
  const seatBasePos = seat.position.clone(), pivot = v(0, 0.6, 0);
  const pivotBefore = seatBasePos.clone().add(pivot); // base quat = identity
  tickMotion();
  const angle = 2 * Math.acos(Math.min(1, Math.abs(seat.quaternion.w)));
  check('seat rotated by ~amp', Math.abs(angle - 0.5) < 0.02, `angle=${angle.toFixed(3)}`);
  check('root untouched', root.position.lengthSq() === 0 && root.quaternion.w === 1);
  const pivotAfter = seat.position.clone().add(pivot.clone().applyQuaternion(seat.quaternion));
  check('pivot is a real hinge (fixed in parent frame)', pivotAfter.distanceTo(pivotBefore) < 1e-6,
    `drift=${pivotAfter.distanceTo(pivotBefore).toExponential(2)}`);
}

console.log('\n━━ several parts, one entity — and vanishing motion restores rest ━━');
{
  const { root, seat, chains } = makeSwing();
  entities.set('swing2', root);
  const bag: Record<string, unknown> = {
    'motion:tripo_part_3': { type: 'pendulum', axis: [0, 0, 1], amp: 0.4, period: 2, damp: 0, t0: Date.now() },
    'motion:tripo_part_2': { type: 'spin', axis: [0, 1, 0], degPerSec: 90, phase: 1, t0: Date.now() },
  };
  comps.set('swing2', bag);
  const seatRest = seat.position.clone(), chainsRest = chains.position.clone();
  tickMotion();
  const seatMoved = 2 * Math.acos(Math.min(1, Math.abs(seat.quaternion.w))) > 0.1;
  const chainsMoved = 2 * Math.acos(Math.min(1, Math.abs(chains.quaternion.w))) > 0.1;
  check('both parts animate independently', seatMoved && chainsMoved);
  delete bag['motion:tripo_part_3'];
  tickMotion();
  check('removed part motion → rest pose restored',
    seat.position.distanceTo(seatRest) < 1e-9 && Math.abs(seat.quaternion.w - 1) < 1e-9,
    `pos drift=${seat.position.distanceTo(seatRest)}`);
  check('the other part keeps moving', 2 * Math.acos(Math.min(1, Math.abs(chains.quaternion.w))) > 0.1);
  check('restored part has no stale base', !(seat.userData as Record<string, unknown>).mbase);
}

console.log('\n━━ verb sugar + safety ━━');
{
  const { root, seat } = makeSwing();
  entities.set('swing3', root);
  // the old `motion` verb's shape (part IN the data): refused at the door now, still read from a stored world
  comps.set('swing3', { motion: { type: 'spin', part: 'tripo_part_3', axis: [0, 1, 0], degPerSec: 90, phase: 1, t0: Date.now() } });
  tickMotion();
  check('motion {part} targets the part', 2 * Math.acos(Math.min(1, Math.abs(seat.quaternion.w))) > 0.1);
  check('root untouched by sugared part motion', root.quaternion.w === 1 && root.position.lengthSq() === 0);

  const { root: r4 } = makeSwing();
  entities.set('swing4', r4);
  comps.set('swing4', { 'motion:no_such_part': { type: 'spin', degPerSec: 90, t0: Date.now() } });
  tickMotion();
  check('unknown part name: silent, nothing moves, no crash', r4.quaternion.w === 1);
}

console.log('\n━━ regression: whole-entity motion unchanged ━━');
{
  const { root } = makeSwing();
  entities.set('swing5', root);
  comps.set('swing5', { motion: { type: 'oscillate', axis: [0, 1, 0], amp: 0.3, period: 4, phase: Math.PI / 2, t0: Date.now() } });
  tickMotion();
  check('root bob still works', Math.abs(root.position.y - 0.3) < 0.02, `y=${root.position.y.toFixed(3)}`);
}

// house review of #260, client/lib I37: every parented thing carries userData.mountedTo (models.js execMount), and a
// parent record is only ever the hierarchy (sitting and holding are presence), so skipping mountedTo froze every child's
// own motion. A child moves in its parent's frame: its base is the local pose the mount gave it.
// Mutation (must go red): restore `|| obj.userData.mountedTo` in motion.js's skip.
console.log('\n━━ a parented thing keeps its own motion, in its parent\'s frame ━━');
{
  const parent = new THREE.Object3D(); parent.position.set(40, 0, 0);
  const child = new THREE.Object3D(); child.position.set(1, 2, 0);
  parent.add(child); child.userData.mountedTo = 'carrier';
  child.userData.base = { pos: [1, 2, 0], yaw: 0, q: [0, 0, 0, 1] };
  entities.set('kid', child);
  comps.set('kid', { motion: { type: 'oscillate', axis: [0, 1, 0], amp: 0.3, period: 4, phase: Math.PI / 2, t0: Date.now() } });
  tickMotion();
  check('the child oscillates about its LOCAL base (not frozen, not thrown to a world pose)', Math.abs(child.position.y - 2.3) < 0.02 && Math.abs(child.position.x - 1) < 1e-9, `pos=${child.position.toArray()}`);
  // the distance gate reads where it IS: a child 1 m from a carrier 200 m away is far, though its local pos is near
  parent.position.set(200, 0, 0); child.position.set(1, 2, 0); parent.updateMatrixWorld(true);
  tickMotion();
  check('…and the 90 m gate reads its world position', child.position.y === 2, `pos=${child.position.toArray()}`);
}

// I37, the openable half (openable.js skipped userData.mountedTo the same way): a lid parented to its box still opens
// Mutation (must go red): restore `|| obj.userData.mountedTo` in openable.js apply().
{
  const { tickOpenables } = await import('../../client/lib/realize/openable.js');
  const box = new THREE.Object3D(); const lid = new THREE.Object3D(); lid.position.set(0, 1, 0);
  box.add(lid); lid.userData.mountedTo = 'box'; lid.userData.base = { pos: [0, 1, 0], yaw: 0, q: [0, 0, 0, 1] };
  entities.set('lid', lid);
  const bag: Record<string, any> = { openable: { open: false, angle: Math.PI / 2, axis: [1, 0, 0], time: 0 } };
  comps.set('lid', bag);
  tickOpenables(0); bag.openable.open = true; tickOpenables(1);
  const turned = 2 * Math.acos(Math.min(1, Math.abs(lid.quaternion.w)));
  check('a parented lid opens (turned about its local hinge)', Math.abs(turned - Math.PI / 2) < 0.02, `angle=${turned.toFixed(3)}`);
  comps.delete('lid'); entities.delete('lid');
}

// look-at's 90 m gate reads where the thing IS, as motion's does: a child beside the camera under a far parent turns
{
  const { tickLookAt, _lookats } = await import('../../client/lib/realize/lookats.js');
  const parent = new THREE.Object3D(); parent.position.set(-100, 0, 0);
  const child = new THREE.Object3D(); child.position.set(100, 0, 0); child.userData.mountedTo = 'far';
  parent.add(child); parent.updateMatrixWorld(true);
  entities.set('gazer', child); comps.set('gazer', { 'look-at': { target: '@viewer' } });
  tickLookAt();
  check('a parented look-at beside the camera (local x=100, world x=0) is not skipped as 100 m away', _lookats.has('gazer\u0000look-at'));
  parent.position.set(200, 0, 0); child.position.set(1, 0, 0); parent.updateMatrixWorld(true); _lookats.clear();
  tickLookAt();
  check('…and one 201 m away though its local pos is near is', !_lookats.has('gazer\u0000look-at'));
  comps.delete('gazer'); entities.delete('gazer');
}

// a remote look-at target is that body's head, not its root + 1.5 m: a seated body is looked down at
{
  const { tickLookAt } = await import('../../client/lib/realize/lookats.js');
  const { remotes } = await import('../../client/lib/player/remotes.js');
  const root = new THREE.Object3D(); root.position.set(0, 0, -7);
  remotes.set('sitter', { avatar: { root, headWorldPosition: (out: any) => out.set(0, 0.9, -7) } });
  const gazer = new THREE.Object3D(); gazer.position.set(0, 1.2, -5); gazer.updateMatrixWorld(true);
  new THREE.Object3D().add(gazer);
  entities.set('gazer', gazer); comps.set('gazer', { 'look-at': { target: '@nearest', mode: 'aim', speed: 0 } });
  tickLookAt();
  const fwd = v(0, 0, 1).applyQuaternion(gazer.quaternion), want = v(0, -0.3, -2).normalize();
  check('a remote look-at aims at the head (a seated body is looked down at)', fwd.angleTo(want) < 0.01,
    `forward ${fwd.toArray().map((x: number) => x.toFixed(3))}`);
  comps.delete('gazer'); entities.delete('gazer'); remotes.delete('sitter');
}

console.log('\n━━ nested animated parts (carousel: spinning wheel -> bobbing horse -> unanimated bridle) ━━');
{
  const { restChainMatrix, liveWorldToHostRestPoint, liveDirToHostRestYaw, hostRestToLivePartWorld } = await import('../../client/lib/parts.js');
  const { thingPoint } = await import('../../client/lib/avatar/occupybody.js');
  const carousel = new THREE.Object3D(); carousel.position.set(10, 0, -4); carousel.rotation.y = 0.4;
  // Non-identity rest pose on wheel so skipping wheel in restChainMatrix breaks both position and orientation
  const wheel = new THREE.Object3D(); wheel.name = 'wheel'; wheel.position.set(0, 0.5, 0); wheel.rotation.y = 0.6;
  const horse = new THREE.Object3D(); horse.name = 'horse'; horse.position.set(3, 1, 0);
  const bridle = new THREE.Object3D(); bridle.name = 'bridle'; bridle.position.set(0, 0.3, 0.5);
  carousel.add(wheel); wheel.add(horse); horse.add(bridle);
  carousel.updateMatrixWorld(true);

  // Rest-space coordinates & orientation measured directly from the static rest scene graph (independent of parts.js)
  const saddleLocal = v(0, 0.2, -0.1);
  const saddleRestInHost = carousel.worldToLocal(horse.localToWorld(saddleLocal.clone()));
  const bridleRestInHost = carousel.worldToLocal(bridle.localToWorld(v(0, 0, 0)));
  const bridleRestQInHost = carousel.getWorldQuaternion(new THREE.Quaternion()).invert().multiply(bridle.getWorldQuaternion(new THREE.Quaternion())).toArray();

  // Spin wheel by 90 deg and bob horse by +0.4 m via real tickMotion
  entities.set('carousel', carousel);
  comps.set('carousel', {
    'motion:wheel': { type: 'spin', axis: [0, 1, 0], degPerSec: 0, phase: Math.PI / 2, t0: Date.now() },
    'motion:horse': { type: 'oscillate', axis: [0, 1, 0], amp: 0.4, period: 4, phase: Math.PI / 2, t0: Date.now() },
  });
  tickMotion();
  carousel.updateMatrixWorld(true);

  // Live world hit on the moving horse and on its unanimated child bridle
  const liveSaddleWorld = horse.localToWorld(saddleLocal.clone());
  const liveBridleWorld = bridle.localToWorld(v(0, 0, 0));
  const backSaddle = liveWorldToHostRestPoint(carousel, horse, liveSaddleWorld);
  const backBridle = liveWorldToHostRestPoint(carousel, bridle, liveBridleWorld);
  check('liveWorldToHostRestPoint un-rides BOTH spinning wheel (non-identity rest) and bobbing horse back to exact host rest',
    backSaddle.distanceTo(saddleRestInHost) < 1e-6,
    `got=${backSaddle.toArray().map((x: number) => +x.toFixed(4))} want=${saddleRestInHost.toArray().map((x: number) => +x.toFixed(4))}`);
  check('liveWorldToHostRestPoint un-rides an unanimated child (bridle) under animated ancestors',
    backBridle.distanceTo(bridleRestInHost) < 1e-6,
    `got=${backBridle.toArray().map((x: number) => +x.toFixed(4))} want=${bridleRestInHost.toArray().map((x: number) => +x.toFixed(4))}`);

  // Live world facing vector -> host-rest yaw un-rides both carousel yaw and wheel 90 deg spin (leaves wheel's rest 0.6 rad yaw)
  const liveForward = v(0, 0, 1).applyQuaternion(horse.getWorldQuaternion(new THREE.Quaternion()));
  const restYaw = liveDirToHostRestYaw(carousel, horse, liveForward, liveSaddleWorld);
  check('liveDirToHostRestYaw un-rides host yaw + nested spinning ancestor back to rest yaw (0.6 rad)',
    Math.abs(restYaw - 0.6) < 1e-5, `restYaw=${restYaw}`);

  // Real occupybody.js:thingPoint maps host-rest target onto unanimated leaf bridle under spinning+bobbing ancestors
  const outPos = new THREE.Vector3(), outQ = new THREE.Quaternion();
  thingPoint('carousel', bridleRestInHost.toArray(), 'bridle', outPos, bridleRestQInHost, outQ);
  const wantQ = bridle.getWorldQuaternion(new THREE.Quaternion());
  check('occupybody.js thingPoint tracks an unanimated leaf under spinning+bobbing ancestors (position & rotation)',
    outPos.distanceTo(liveBridleWorld) < 1e-6 && Math.abs(outQ.dot(wantQ)) > 1 - 1e-6,
    `posDrift=${outPos.distanceTo(liveBridleWorld).toExponential(2)} qDot=${outQ.dot(wantQ).toFixed(6)}`);

  // Sheared ancestor (non-uniform scale [2,1,1] + rotated horse) -> exact position AND unit orthonormal rotation
  wheel.scale.set(2, 1, 1);
  if ((wheel.userData as any).mbase) (wheel.userData as any).mbase.scale = [2, 1, 1];
  horse.rotation.z = 0.5;
  carousel.updateMatrixWorld(true);
  const scaledBridleRest = v(0, 0, 0).applyMatrix4(restChainMatrix(carousel, bridle)!);
  const scaledBridleLive = bridle.localToWorld(v(0, 0, 0));
  hostRestToLivePartWorld(carousel, bridle, scaledBridleRest.toArray(), [0, 0, 0, 1], outPos, outQ);
  const upOut = v(0, 1, 0).applyQuaternion(outQ);
  const upLive = v(0, 1, 0).applyMatrix4(new THREE.Matrix4().extractRotation(bridle.matrixWorld));
  check('hostRestToLivePartWorld preserves exact position and unit orthonormal rotation under sheared non-uniform scale',
    outPos.distanceTo(scaledBridleLive) < 1e-6 && Math.abs(outQ.length() - 1) < 1e-6 && upOut.length() > 0.999 && upLive.length() > 0,
    `posDrift=${outPos.distanceTo(scaledBridleLive).toExponential(2)} qLen=${outQ.length().toFixed(6)}`);

  // Negative-scale reflection [-1, 1, 1] preserves +Y up and +Z forward (no 180 deg Y flip)
  const mirror = new THREE.Object3D(); mirror.scale.set(-1, 1, 1); mirror.updateMatrixWorld(true);
  hostRestToLivePartWorld(mirror, null, [1, 2, 3], [0, 0, 0, 1], outPos, outQ);
  const mY = v(0, 1, 0).applyQuaternion(outQ), mZ = v(0, 0, 1).applyQuaternion(outQ);
  check('hostRestToLivePartWorld preserves +Y and +Z under negative-scale reflection (det < 0)',
    outPos.distanceTo(v(-1, 2, 3)) < 1e-6 && mY.distanceTo(v(0, 1, 0)) < 1e-6 && mZ.distanceTo(v(0, 0, 1)) < 1e-6,
    JSON.stringify({ pos: outPos.toArray(), mY: mY.toArray(), mZ: mZ.toArray() }));

  // Near-zero X scale with 90 deg Z rotation (collinear fallback): stays unit quaternion with +Y = (-1, 0, 0)
  const flat = new THREE.Object3D(); flat.scale.set(1e-7, 1, 1); flat.rotation.z = Math.PI / 2; flat.updateMatrixWorld(true);
  hostRestToLivePartWorld(flat, null, [0, 1, 0], [0, 0, 0, 1], outPos, outQ);
  const fY = v(0, 1, 0).applyQuaternion(outQ);
  check('hostRestToLivePartWorld collinear degeneracy (scale=[1e-7,1,1], rotZ=pi/2) yields unit quaternion with exact +Y',
    Math.abs(outQ.length() - 1) < 1e-6 && fY.distanceTo(v(-1, 0, 0)) < 1e-6,
    JSON.stringify({ qLen: outQ.length(), fY: fY.toArray() }));

  // Detach/outside-host partNode falls back cleanly to host frame in both directions
  const stray = new THREE.Object3D(); stray.position.set(50, 0, 0); stray.updateMatrixWorld(true);
  const strayBack = liveWorldToHostRestPoint(carousel, stray, carousel.localToWorld(v(1, 2, 3)));
  check('liveWorldToHostRestPoint falls back to host when partNode is not under host',
    strayBack.distanceTo(v(1, 2, 3)) < 1e-6, `got=${strayBack.toArray()}`);

  comps.delete('carousel'); entities.delete('carousel');
  tickMotion();
}

console.log('\n━━ shared part rest ownership across motion, openable, and look-at ━━');
{
  const { tickOpenables } = await import('../../client/lib/realize/openable.js');
  const { tickLookAt, _lookats } = await import('../../client/lib/realize/lookats.js');
  const root = new THREE.Object3D();
  const door = new THREE.Object3D(); door.name = 'door'; door.position.set(1, 0, 0);
  const doorB = new THREE.Object3D(); doorB.name = 'doorB'; doorB.position.set(-1, 0, 0);
  root.add(door); root.add(doorB); root.updateMatrixWorld(true);
  root.userData.base = { pos: [0, 0, 0], yaw: 0, q: [0, 0, 0, 1] };
  entities.set('shared-rest', root);

  // Invalid motion (evalPart returns false) must not leak 'motion' ownership into restOwners
  const badBag: Record<string, any> = { 'motion:door': { type: 'path', points: [] } };
  comps.set('shared-rest', badBag);
  tickMotion();
  check('a failing evalPart (invalid path) does not leak mbase or rest ownership',
    !(door.userData as any).mbase, JSON.stringify((door.userData as any).mbase));

  // Shared ownership: motion:door + settled openable on same door; removing motion restores rest and openable re-applies cleanly
  const bag: Record<string, any> = {
    'motion:door': { type: 'oscillate', axis: [0, 1, 0], amp: 0.2, period: 4, phase: Math.PI / 2, t0: Date.now() },
    openable: { part: 'door', open: true, angle: Math.PI / 2, axis: [0, 1, 0], time: 0 },
  };
  comps.set('shared-rest', bag);
  tickMotion(); tickOpenables(10);
  delete bag['motion:door'];
  tickMotion();
  tickOpenables(20);
  const openAngle = 2 * Math.acos(Math.min(1, Math.abs(door.quaternion.w)));
  check('removing motion:door keeps mbase for openable and openable re-applies its open pose on next tick',
    !!(door.userData as any).mbase && Math.abs(door.position.y) < 1e-9 && Math.abs(openAngle - Math.PI / 2) < 1e-4,
    JSON.stringify({ mbase: !!(door.userData as any).mbase, y: door.position.y, openAngle }));

  // Switching openable.part from door -> doorB while open releases door cleanly
  bag.openable = { part: 'doorB', open: true, angle: Math.PI / 2, axis: [0, 1, 0], time: 0 };
  tickOpenables(30);
  check('switching openable.part while open restores old part and clears its mbase',
    !(door.userData as any).mbase && Math.abs(door.quaternion.w - 1) < 1e-9 && !!(doorB.userData as any).mbase,
    JSON.stringify({ doorMbase: !!(door.userData as any).mbase, doorQ: door.quaternion.toArray(), doorBMbase: !!(doorB.userData as any).mbase }));

  // Clearing openable.part while open releases doorB and switches cleanly to whole-entity openable + restore
  bag.openable = { open: true, angle: Math.PI / 2, axis: [0, 1, 0], time: 0 };
  tickOpenables(40);
  const wholeTurned = 2 * Math.acos(Math.min(1, Math.abs(root.quaternion.w)));
  delete bag.openable;
  tickOpenables(50);
  check('clearing openable.part while open releases old part, opens whole entity, and restores whole entity on delete',
    !(doorB.userData as any).mbase && Math.abs(doorB.quaternion.w - 1) < 1e-9 && Math.abs(wholeTurned - Math.PI / 2) < 1e-4 && Math.abs(root.quaternion.w - 1) < 1e-9,
    JSON.stringify({ doorBMbase: !!(doorB.userData as any).mbase, wholeTurned, rootQ: root.quaternion.toArray() }));

  // look-at:<part> shares canonical mbase and cleans it up when removed
  bag['look-at:door'] = { target: '@viewer', speed: 0 };
  tickLookAt();
  const hadMbase = !!(door.userData as any).mbase;
  delete bag['look-at:door'];
  tickLookAt();
  check('look-at:<part> claims canonical mbase and releases + restores rest when removed',
    hadMbase && !(door.userData as any).mbase && Math.abs(door.quaternion.w - 1) < 1e-9 && !_lookats.has('shared-rest\u0000look-at:door'),
    JSON.stringify({ hadMbase, mbase: (door.userData as any).mbase, q: door.quaternion.toArray() }));
  comps.delete('shared-rest'); entities.delete('shared-rest');
}

console.log(S.fail ? `\n\x1b[31m${S.fail} failure(s)\x1b[0m` : `\n\x1b[32mall ${S.pass} checks passed\x1b[0m`);
S.done();
