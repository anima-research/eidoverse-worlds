// put-settle-test.ts — a thing leaving a hand eases from where it was drawn to where the fold puts it (R 10-11 23:17,
// WISHLIST-desktop-test-2026-10-10.md: "Lerp on put/attach: presentation-only easing from the hand to the rest/attach
// pose over ~120 ms"). Headless, through the real client/lib/hand-actions.js with the real bus (base.js) and the real
// fold view + change events (state.js); the renderer, socket and DOM modules are stubbed (test/stubs/put-settle-stub.mjs).
// The realizer's part (models.js refreshModel: the change writes the fold's pose onto the object) is played here by a
// subscriber registered AFTER thingphysics', the order main.js gives them (its import precedes initModelsRealizer()).
//
//   BUN_RUNTIME_TRANSPILER_CACHE_PATH=0 bun test/client/put-settle-test.ts
//   … --mutant      the duration set to 0 through the lab knob: the pin must go red
//
// What must hold, after a rest row for a held thing (a 'pose' change while the authority's holds still name it):
//   t=0      the drawn pose is the hand's (position and rotation), not the rest's
//   t=60     between the two, on the segment, part way round
//   t≥120    exactly the rest pose, the object's own transform restored bit for bit (the truth never carried the ease)
//   a second authoritative move at t=30 restarts the ease from what was drawn, toward the new truth, with its own 120 ms
//   a grab at t=30 ends it: the hand's pull takes over from what was drawn
//   'gone' at t=30 ends it
//   the collider sits out the ease and comes back at the end; whereIs (what a request reads) is the truth throughout
import { plugin } from 'bun';
import { stubResolve } from '../harness/stub.ts';
import { fileURLToPath } from 'node:url';
import { suite } from "../gate/suite.ts";
import { until } from "../gate/wait.ts";
const here = (f: string) => fileURLToPath(new URL(f, import.meta.url));
const STUB = here('../stubs/put-settle-stub.mjs');
plugin({
  name: 'put-settle-stubs',
  setup(b) {
    stubResolve(b, /^(\.\.?\/)+core\.js$/, () => ({ path: here('../stubs/core-stub.mjs') }));
    for (const m of ['world', '(player/)?remotes', 'colliders', '(render/)?auto-hooks', 'shared/body-scale', 'net', '(ui/)?ui', '(ui/)?chat', '(ui/)?actions', 'realize/emitters', 'server-clock', '(ui/)?entity-names', '(ui/)?markup', '(xr/)?xr-ask'])
      stubResolve(b, new RegExp(`^(\\.\\.?/)+${m}\\.js$`), () => ({ path: STUB }));
  },
});
const MUTANT = process.argv.includes('--mutant');
const store = new Map<string, string>();
(globalThis as any).localStorage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => { store.set(k, String(v)); } };

const SU = suite("put-settle");
const check = (name: string, ok: unknown, detail?: unknown) => SU.check(name, ok, detail);
const J = (x: any) => JSON.stringify(x, (_k, v) => typeof v === 'number' ? +v.toFixed(4) : v);

const S: any = await import('../stubs/put-settle-stub.mjs');
const { THREE } = await import('../stubs/core-stub.mjs');
const state: any = await import('../../client/lib/state.js');
const { bus }: any = await import('../../client/lib/base.js');
let T = 0;
const tick = (t: number) => { T = t; S.setClock(t); };
(globalThis.performance as any).now = () => T;
const tp: any = await import('../../client/lib/hand-actions.js');
if (MUTANT) { check('the lab knob exists (physicsApi.settle)', typeof tp.physicsApi.settle === 'function'); tp.physicsApi.settle?.(0); }

// the realizer's part: a 'pose' change writes the fold's pose onto the object; 'gone' takes the object away
state.onWorldChange((ev: any) => {
  if (ev.type !== 'change') return;
  const obj = S.entities.get(ev.id), ent = state.state.st.entities[ev.id];
  if (ev.what === 'gone') { S.entities.delete(ev.id); return; }
  if (ev.what === 'pose' && obj && ent) { obj.position.set(...ent.pos); if (ent.q) obj.quaternion.set(...ent.q); obj.userData.base = { pos: [...ent.pos], q: [...(ent.q ?? [0, 0, 0, 1])] }; }
});

// …and models.js's 'pose-revert' (the fold's pose re-asserted on request)
bus.on('pose-revert', ({ id }: any) => { const obj = S.entities.get(id), ent = state.state.st.entities[id];
  if (obj && ent) { obj.position.set(...ent.pos); if (ent.q) obj.quaternion.set(...ent.q); } });

// me: a body at the origin facing +z (no VRM: the hand is in front of the chest, handOf's fallback)
const me = { root: new THREE.Object3D(), vrm: null };
tp.initThingPhysics({ myPos: () => me.root.position, me: () => me, camera: null, editing: () => false, myState: () => ({ yaw: 0 }) });
const frame = () => { for (const fn of S.hostHooks) fn(); };
const scene = new THREE.Scene();
const crate = new THREE.Group(); crate.name = 'crate'; scene.add(crate);
S.entities.set('crate', crate);
S.replica.st.entities.crate = { c: {} };
const q0 = [0, 0, 0, 1], qRest = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), 1.2).toArray();
const view = (pos: number[], q = q0) => ({ entities: { crate: { kind: 'model', lib: 'x.glb', pos, q } } });
state.applyView(view([0, 0, 0]));
crate.position.set(0, 0, 0);
const world = (o: any) => { o.updateWorldMatrix(true, false); return { p: o.getWorldPosition(new THREE.Vector3()), q: o.getWorldQuaternion(new THREE.Quaternion()) }; };
const same = (a: any, b: any, eps = 1e-6) => a.p.distanceTo(b.p) <= eps && Math.abs(Math.abs(a.q.dot(b.q)) - 1) <= eps;
const between = (x: any, a: any, b: any) => { const d = a.p.distanceTo(b.p), da = x.p.distanceTo(a.p), db = x.p.distanceTo(b.p);
  return da > 1e-3 && db > 1e-3 && Math.abs(da + db - d) < 1e-6 && x.q.angleTo(a.q) > 1e-3 && x.q.angleTo(b.q) > 1e-3; };

// ---- pick it up, and let the pull into the hand finish
tick(0); bus.emit('holds', { crate: { by: 'me' } });
for (let t = 0; t <= 600; t += 16) { tick(t); frame(); }
const HAND = world(crate);
check('held: drawn in the hand, off the floor', HAND.p.y > 0.5 && HAND.p.z > 0.1, J(HAND.p.toArray()));
const T0 = 1000;

// ---- the rest row: the fold moves it while the authority still says it's held
const REST = [2, 0, 2];
tick(T0); state.applyView(view(REST, qRest));
const restTruth = { p: new THREE.Vector3(...REST), q: new THREE.Quaternion(...qRest) };
check('the hold is over for this client as soon as the row lands', !tp.physicsApi.holds().crate);
check('the truth took the rest at once (the object\'s own transform, before any frame)', crate.position.distanceTo(restTruth.p) < 1e-9);
frame();
const at0 = world(crate);
check('t=0: drawn where the hand had it', same(at0, HAND, 1e-4), `drawn ${J(at0.p.toArray())} hand ${J(HAND.p.toArray())}`);
check('t=0: whereIs (what a request reads) is the rest, not the drawn pose', J(tp.physicsApi.whereIs?.('crate') ?? null) === J(REST), J(tp.physicsApi.whereIs?.('crate')));
check('t=0: the collider sits the ease out', S.suspended.has('crate'), J(S.colliderLog.slice(-3)));
tick(T0 + 60); frame();
const at60 = world(crate);
check('t=60: between the hand and the rest (on the segment, part way round)', between(at60, HAND, restTruth), `drawn ${J(at60.p.toArray())} q ${J(at60.q.toArray())} hand q ${J(HAND.q.toArray())} angles ${at60.q.angleTo(HAND.q).toFixed(3)} ${at60.q.angleTo(restTruth.q).toFixed(3)}`);
check('t=60: more than half-way (ease-out)', at60.p.distanceTo(restTruth.p) < at60.p.distanceTo(HAND.p), `${at60.p.distanceTo(HAND.p).toFixed(3)} gone, ${at60.p.distanceTo(restTruth.p).toFixed(3)} left`);
tick(T0 + 90); frame();
const at90 = world(crate);
check('t=90: still closing (monotone)', at90.p.distanceTo(restTruth.p) < at60.p.distanceTo(restTruth.p));
tick(T0 + 120); frame();
const at120 = world(crate);
check('t=120: exactly the rest pose', same(at120, restTruth, 1e-9), `drawn ${J(at120.p.toArray())}`);
check('t=120: the object\'s own transform is the truth bit for bit', crate.position.equals(restTruth.p) && crate.quaternion.equals(restTruth.q));
check('t=120: the collider is back', !S.suspended.has('crate') && S.colliderLog.at(-1)?.[1] === false, J(S.colliderLog.slice(-3)));
check('t=120: the ease is over (nothing left settling)', !(tp.physicsApi.settling?.() ?? []).length, J(tp.physicsApi.settling?.()));
tick(T0 + 400); frame();
check('t=400: nothing moves it after', same(world(crate), restTruth, 1e-9));
check('nothing was sent', S.sent.length === 0, J(S.sent));

// ---- a second authoritative move at t=30 restarts the ease from what was drawn, with its own 120 ms
const T1 = 5000;
tick(T1 - 1000); bus.emit('holds', { crate: { by: 'me' } });
for (let t = T1 - 1000; t < T1; t += 16) { tick(t); frame(); }
const HAND1 = world(crate);
tick(T1); state.applyView(view([4, 0, 1], q0)); frame();
tick(T1 + 30); frame();
const drawn30 = world(crate);
const REST2 = [6, 0, -2];
state.applyView(view(REST2, qRest)); frame();
const rest2 = { p: new THREE.Vector3(...REST2), q: new THREE.Quaternion(...qRest) };
const at30b = world(crate);
check('second move at t=30: drawn where it was (no jump)', same(at30b, drawn30, 1e-4), `drawn ${J(at30b.p.toArray())} was ${J(drawn30.p.toArray())}`);
tick(T1 + 90); frame();
const at90b = world(crate);
check('second move: 60 ms in, between what was drawn and the new truth', between(at90b, drawn30, rest2), `drawn ${J(at90b.p.toArray())}`);
tick(T1 + 149); frame();
check('second move: 119 ms in, not there yet', !same(world(crate), rest2, 1e-6));
tick(T1 + 150); frame();
check('second move: 120 ms in, exactly the new truth', same(world(crate), rest2, 1e-9), J(world(crate).p.toArray()));
check('…and nothing left settling', !(tp.physicsApi.settling?.() ?? []).length);

// ---- a grab at t=30 ends the ease: the hand's pull takes over from what was drawn
const T2 = 9000;
tick(T2 - 1000); bus.emit('holds', { crate: { by: 'me' } });
for (let t = T2 - 1000; t < T2; t += 16) { tick(t); frame(); }
tick(T2); state.applyView(view([1, 0, 3], q0)); frame();
tick(T2 + 30); frame();
const drawnG = world(crate);
bus.emit('holds', { crate: { by: 'me' } }); frame();
check('grab at t=30: the ease is gone', !(tp.physicsApi.settling?.() ?? []).length, J(tp.physicsApi.settling?.()));
check('grab at t=30: drawn where it was (the pull starts there)', same(world(crate), drawnG, 1e-4), J(world(crate).p.toArray()));
for (let t = T2 + 30; t <= T2 + 600; t += 16) { tick(t); frame(); }
check('grab at t=30: in the hand again after the pull (its turn is the one it was taken with: heldTurn)', world(crate).p.distanceTo(HAND.p) < 1e-4, J(world(crate).p.toArray()));

// ---- a component change mid-ease is not a move: the ease goes on
const T4 = 11000;
tick(T4 - 1000); bus.emit('holds', { crate: { by: 'me' } });
for (let t = T4 - 1000; t < T4; t += 16) { tick(t); frame(); }
tick(T4); state.applyView(view([1, 0, 4], q0)); frame();
tick(T4 + 30); frame();
state.applyView({ entities: { crate: { kind: 'model', lib: 'x.glb', pos: [1, 0, 4], q: q0, comp: { label: { text: 'hi' } } } } }); frame();
check('a comp change mid-ease: still easing', (tp.physicsApi.settling?.() ?? []).includes('crate'), J(tp.physicsApi.settling?.()));
tick(T4 + 120); frame();
check('a comp change mid-ease: arrives at the truth', same(world(crate), { p: new THREE.Vector3(1, 0, 4), q: new THREE.Quaternion() }, 1e-9), J(world(crate).p.toArray()));
state.applyView(view([1, 0, 4], q0));

// ---- gone at t=30 ends it
const T3 = 12000;
tick(T3 - 1000); bus.emit('holds', { crate: { by: 'me' } });
for (let t = T3 - 1000; t < T3; t += 16) { tick(t); frame(); }
tick(T3); state.applyView(view([1, 0, 5], q0)); frame();
tick(T3 + 30); frame();
check('gone: an ease was on', (tp.physicsApi.settling?.() ?? []).length === 1);
state.applyView({ entities: {} }); frame();
check('gone at t=30: the ease is gone with the thing', !(tp.physicsApi.settling?.() ?? []).length, J(tp.physicsApi.settling?.()));

// ---- a put back to the very pose it had: no row moves it (the fold didn't change), the hold just ends — eased all the same
const T5 = 15000;
state.applyView(view([3, 0, 3], q0)); S.entities.set('crate', crate); crate.position.set(3, 0, 3); crate.quaternion.identity();   // born again after the 'gone' above
tick(T5 - 1000); bus.emit('holds', { crate: { by: 'me' } });
for (let t = T5 - 1000; t < T5; t += 16) { tick(t); frame(); }
const HAND5 = world(crate);
tick(T5); bus.emit('holds', {}); frame();
check('same-pose put: an ease starts when the hold ends with no row', (tp.physicsApi.settling?.() ?? []).includes('crate'), J(tp.physicsApi.settling?.()));
check('same-pose put: t=0 drawn in the hand', same(world(crate), HAND5, 1e-4), J(world(crate).p.toArray()));
tick(T5 + 60); frame();
check('same-pose put: t=60 between', between(world(crate), HAND5, { p: new THREE.Vector3(3, 0, 3), q: new THREE.Quaternion() }) || world(crate).p.distanceTo(new THREE.Vector3(3, 0, 3)) < HAND5.p.distanceTo(new THREE.Vector3(3, 0, 3)), J(world(crate).p.toArray()));
tick(T5 + 120); frame();
check('same-pose put: t=120 exactly the fold\'s pose (it never stays drawn in the hand)', same(world(crate), { p: new THREE.Vector3(3, 0, 3), q: new THREE.Quaternion() }, 1e-9), J(world(crate).p.toArray()));

// ---- S1 (review round 2): a throw by anyone — the launch entry lands in the CANONICAL fold before the holds message,
// the presentation copy only on the next frame. The hold's end must not ask the realizer to revert to the pre-grab pose.
{
  const T6 = 18000; const reverts: string[] = []; const off = bus.on('pose-revert', ({ id }: any) => reverts.push(id));
  tick(T6 - 1000); bus.emit('holds', { crate: { by: 'me' } });
  for (let t = T6 - 1000; t < T6; t += 16) { tick(t); frame(); }
  S.replica.sim = { sim: { bodies: { crate: { p: [0, 1, 0.35] } } }, foreign: false, launched: { crate: {} } };
  tick(T6); bus.emit('holds', {});
  check('a throw (canonical body, copy not yet refreshed): no pose-revert', reverts.length === 0, J(reverts));
  check('a throw: nothing settling', !(tp.physicsApi.settling?.() ?? []).length, J(tp.physicsApi.settling?.()));
  off(); S.replica.sim = null; frame();
}
// ---- S2.1: a put row for a hold this client never drew (no hand pose): the old snap, never a slide from the old rest
{
  const T7 = 20000;
  state.applyView(view([10, 0, 10], q0)); crate.position.set(10, 0, 10); crate.quaternion.identity();
  tick(T7 - 100); bus.emit('holds', { crate: { by: 'nobody-here' } });   // a holder with no avatar: drawHeld draws nothing
  for (let t = T7 - 100; t < T7; t += 16) { tick(t); frame(); }
  tick(T7); state.applyView(view([0, 0, 0], q0)); frame();
  check('never drawn in a hand: nothing settling', !(tp.physicsApi.settling?.() ?? []).length, J(tp.physicsApi.settling?.()));
  tick(T7 + 60); frame();
  check('never drawn in a hand: t=60 is the new rest (a snap, not a slide along the floor)', world(crate).p.distanceTo(new THREE.Vector3(0, 0, 0)) < 1e-9, J(world(crate).p.toArray()));
}

// ---- a launch (a throw/drop: the engine's flight owns it) is not a put: left to the flight's own smoothing
// (no row here: pres.bodies is the flight's and this harness runs no engine; the guard itself is S1's throw, above)

// ---- R 10-17 20:14 ("holding this crate from far away"): a crate the physics stacked on another is that one's scene child,
// and its own scale is LOCAL (1 under a 0.25 host). A held thing is drawn by its centre and its size (localCentre, sizeOf),
// and both read obj.scale: 4x too big for a child, so it was drawn a metre off the hand. Held, a child and a root of the same
// world size are drawn at the same world place.
{
  const box = { min: new THREE.Vector3(-1.25, 0, -0.75), max: new THREE.Vector3(1.25, 2, 0.75) };
  const host = new THREE.Group(); host.scale.setScalar(0.25); host.position.set(-3, 0, 0); scene.add(host);
  const kid = new THREE.Group(); kid.position.set(0, 2, 0); host.add(kid);
  const solo = new THREE.Group(); solo.scale.setScalar(0.25); solo.position.set(3, 0, 0); scene.add(solo);
  for (const [id, o] of [['kid', kid], ['solo', solo]] as const) { S.entities.set(id, o); S.colliders.set(id, { box }); S.replica.st.entities[id] = { c: { grabbable: {} } }; }
  const drawnAt = (id: string, t0: number) => { tick(t0); bus.emit('holds', { [id]: { by: 'me' } }); for (let t = t0; t <= t0 + 600; t += 16) { tick(t); frame(); } const w = world(S.entities.get(id)); bus.emit('holds', {}); return w; };
  const a = drawnAt('solo', 30000), b = drawnAt('kid', 31000);
  check('held: a stacked crate (a scene child, local scale 1 under a 0.25 host) is drawn where the same crate unstacked is', a.p.distanceTo(b.p) < 1e-6, `root ${J(a.p.toArray())} child ${J(b.p.toArray())}`);
  // …and carried in both arms (a body with hand bones: the crate is 0.625 m, a carry), where its SIZE sets how far out in
  // front of the body it sits: the same place again, against the body (not a metre out)
  const bones: any = {}; for (const [n, x] of [['rightHand', -0.18], ['leftHand', 0.18]] as const) { const o = new THREE.Object3D(); o.position.set(x, 1.0, 0.3); me.root.add(o); bones[n] = o; }
  (me as any).vrm = { humanoid: { getRawBoneNode: (n: string) => bones[n] ?? null, getNormalizedBoneNode: (n: string) => bones[n] ?? null }, userData: {} };
  const c = drawnAt('solo', 32000), d = drawnAt('kid', 33000);
  (me as any).vrm = null; for (const o of Object.values(bones)) me.root.remove(o as any);
  check('carried in both arms: the stacked crate sits where the unstacked one does, against the body', c.p.distanceTo(d.p) < 1e-6 && Math.abs(c.p.z) < 0.6, `root ${J(c.p.toArray())} child ${J(d.p.toArray())}`);
  for (const id of ['kid', 'solo']) { S.entities.delete(id); S.colliders.delete(id); delete S.replica.st.entities[id]; }
}

// ---- R 10-17 20:21/20:22: carrying a barrel, it swung ~1 m away when she turned, worst strafing A-D-A. The barrel's model
// sits 1.95 m from its own origin (its box z -2.25..-1.65), so it is held by its centre: drawn at hand - q * centre. The
// centre was turned by the q it was drawn with LAST frame, and the body's new turn applied after: every frame the body
// turned, the barrel was drawn 2 x 1.95 x sin(turn/2) off the hand. Turned, its centre is still in the hand, that frame.
{
  const box = { min: new THREE.Vector3(-0.3, 0, -2.25), max: new THREE.Vector3(0.3, 1, -1.65) };
  const barrel = new THREE.Group(); barrel.position.set(5, 0, 5); scene.add(barrel);
  S.entities.set('barrel', barrel); S.colliders.set('barrel', { box }); S.replica.st.entities.barrel = { c: { grabbable: {} } };
  const centreAt = () => { barrel.updateWorldMatrix(true, false); const c = new THREE.Vector3((box.min.x + box.max.x) / 2, (box.min.y + box.max.y) / 2, (box.min.z + box.max.z) / 2); return c.applyQuaternion(barrel.getWorldQuaternion(new THREE.Quaternion())).add(barrel.getWorldPosition(new THREE.Vector3())); };
  const handAt = () => { me.root.updateWorldMatrix(true, false); const f = new THREE.Vector3(); me.root.getWorldDirection(f); f.y = 0; f.normalize(); return me.root.getWorldPosition(new THREE.Vector3()).addScaledVector(f, 0.35); };   // in the ground plane (handOf's fallback: 0.35 m in front of the chest)
  const offXZ = () => { const c = centreAt(), hnd = handAt(); return Math.hypot(c.x - hnd.x, c.z - hnd.z); };
  tick(40000); bus.emit('holds', { barrel: { by: 'me' } }); for (let t = 40000; t <= 40600; t += 16) { tick(t); frame(); }
  const before = offXZ();
  const errs: number[] = [];
  for (const [k, yaw] of [[1, Math.PI / 2], [2, -Math.PI / 2], [3, Math.PI / 2], [4, 0]] as const) { me.root.rotation.y = yaw; tick(40600 + 16 * k); frame(); errs.push(offXZ()); }
  check('a carried barrel held by its far-off centre stays in the hand as the body turns (A-D-A): its centre is where the hand is, every frame', before < 0.05 && errs.every((e) => e < 0.05), `still ${before.toFixed(3)} m, turning ${J(errs)} m`);
  bus.emit('holds', {}); me.root.rotation.y = 0; for (let t = 40700; t <= 40900; t += 16) { tick(t); frame(); }
  S.entities.delete('barrel'); S.colliders.delete('barrel'); delete S.replica.st.entities.barrel;
}

// Winifred on #400: a hold that arrives before the realizer has reserved the id, then state.reset(). Its one client caller
// is net.js 'world-reset' (the world reset to zero), which reloads the page 1.8 s later. The realizer retires only what it
// tracks, so thingphysics, which forgets the hold, ends the suspension it started.
{
  state.applyView(view([0, 0, 0])); crate.position.set(0, 0, 0);
  let t = 50000; tick(t); bus.emit('holds', { crate: { by: 'me' } }); for (const e = t + 600; t <= e; t += 16) { tick(t); frame(); }
  tick(t += 200); state.applyView(view([1, 0, 1])); frame();   // put down: the ease out of the hand begins
  check('(setup) The crate slides from my hand to its place, and it does not block me yet.', S.suspended.has('crate') && tp.physicsApi.settling().includes('crate'), J({ susp: [...S.suspended], settling: tp.physicsApi.settling() }));
  bus.emit('holds', { 'not-yet-here': { by: 'someone' } });
  check('(setup) Someone holds a crate that my page has not drawn yet. The crate does not block me.', S.suspended.has('not-yet-here'));
  state.reset();
  check('I put a crate down, and then the world is reset to zero. The crate no longer counts as held.', !S.suspended.has('crate'), J({ susp: [...S.suspended] }));
  check('Someone holds a crate that I cannot see yet, and then the world is reset to zero. The crate no longer counts as held.', !S.suspended.has('not-yet-here'), J(S.colliderLog.filter((e: any) => e[0] === 'not-yet-here')));
  bus.emit('holds', { 'held-at-cut': { by: 'someone' } });
  bus.emit('cut-adopted');   // a fresh cut forgets every hold too (the authority resends them after it)
  check('I load a new copy of the world while someone holds a crate. After that, the crate blocks me.', !S.suspended.has('held-at-cut'), J(S.colliderLog.filter((e: any) => e[0] === 'held-at-cut')));
}

// ---- physics-off (folded from physics-off-test.ts): per-client "object physics off" switch (ew-phys)
{
  const pCrate = new THREE.Group(); new THREE.Scene().add(pCrate); S.entities.set('p-crate', pCrate);
  S.replica.st.entities['p-crate'] = { c: { physics: { kind: 'dynamic' } } };
  let clones = 0;
  S.replica.sim = { sim: { bodies: { 'p-crate': {} } }, launched: { 'p-crate': 1 }, foreign: false };
  S.replica.simVersion = 1;
  S.replica.simClone = () => { clones++; return { bodies: { 'p-crate': { p: [5, 1, 5], resting: false } }, epoch: { ts: 0, tickMs: 66 }, tick: 1e9, terrain: {} }; };
  const reverted: string[] = [];
  const offRev = bus.on('pose-revert', ({ id }: any) => { reverted.push(id); if (id === 'p-crate') pCrate.position.set(0, 0, 0); });
  S.sent.length = 0;
  const pFrame = () => { for (const fn of S.hostHooks) fn(5000); };

  check('on by default (nothing stored)', tp.physicsEnabled() === true);
  pFrame();
  check('on: the flight is drawn where the engine has it, its collider sat out', pCrate.position.x === 5 && pCrate.position.y === 1 && S.suspended.has('p-crate'), JSON.stringify([pCrate.position.toArray(), [...S.suspended]]));
  tp.setPhysicsEnabled(false);
  check('switched off mid-flight: drawn back at its committed pose, collider back', reverted.includes('p-crate') && pCrate.position.x === 0 && !S.suspended.has('p-crate'), JSON.stringify([reverted, pCrate.position.toArray(), [...S.suspended]]));
  check('…and the choice is kept on this device (ew-phys)', store.get('ew-phys') === '0');
  const c0 = clones; S.replica.simVersion = 2; pFrame(); pFrame();
  check('off: no copy of the sim is folded or drawn; the thing stays at its committed pose', clones === c0 && pCrate.position.x === 0 && !S.suspended.has('p-crate'), JSON.stringify({ clones: clones - c0, at: pCrate.position.toArray() }));
  const thingSends = S.sent.filter(([v]: any) => v !== 'move');
  check('…and nothing was sent (harmless to everyone else)', thingSends.length === 0, JSON.stringify(thingSends));
  tp.setPhysicsEnabled(true); pFrame();
  check('on again: the flight is drawn again', pCrate.position.x === 5 && clones > c0 && store.get('ew-phys') === '1', JSON.stringify([pCrate.position.toArray(), clones - c0]));
  offRev();
  S.replica.sim = null; S.entities.delete('p-crate'); delete S.replica.st.entities['p-crate'];
}

// ---- track-teleport (folded from track-teleport-test.ts): forced track re-arrival throttle & noTeleport shove guard; moveTracked, the ask /unstuck and /respawn make
{
  const prevNow = (globalThis.performance as any).now;
  let tt = 0;
  (globalThis.performance as any).now = () => tt;
  try {
    S.sent.length = 0;
    bus.emit('cut-adopted');
    me.root.position.set(0, 0, 0);
    let arrivedYet = false;
    S.setReply((verb: string, a: any) => (verb !== 'move' || a.teleport || !arrivedYet ? { ok: true } : { ok: false, refused: { code: 'too-fast' } }));
    const teleports = () => S.sent.filter(([v, a]: any) => v === 'move' && a.teleport).length;
    tt = 10_000; arrivedYet = false;
    check('the first track arrives (one move, no teleport)', (await tp.physicsApi.track()) === true && tp.physicsApi.body().arrived && teleports() === 0, JSON.stringify(tp.physicsApi.body()));
    arrivedYet = true;
    me.root.position.set(1, 0, 0);
    tt = 10_100; await tp.physicsApi.track();
    check('a forced track whose step is refused too-fast re-arrives by teleport', tp.physicsApi.body().lastMove?.teleport === true && teleports() === 1, JSON.stringify(tp.physicsApi.body().lastMove));
    me.root.position.set(2, 0, 0);
    tt = 10_600; const n0 = S.sent.length; await tp.physicsApi.track();
    const steps = S.sent.slice(n0);
    check('0.5 s later a forced track sends its step, which the authority refuses too-fast (the setup)', steps[0]?.[0] === 'move' && !steps[0][1].teleport && arrivedYet, JSON.stringify(steps));
    check('…and does NOT teleport again inside 3 s', teleports() === 1, `${teleports()} teleports`);
    me.root.position.set(3, 0, 0);
    tt = 13_200; await tp.physicsApi.track();
    check('past 3 s since the last, a forced track teleports again', teleports() === 2, `${teleports()} teleports`);

    bus.emit('cut-adopted'); tt = 20_000; await tp.physicsApi.track({ noTeleport: true });
    check('a noTeleport track that has to arrive sends its move, refused, and does NOT teleport', tp.physicsApi.body().lastMove?.arrive === true && teleports() === 2, `${teleports()} teleports; ${JSON.stringify(tp.physicsApi.body().lastMove)}`);

    S.setReply((verb: string, a: any) => (verb === 'punt' ? { ok: false, refused: { code: 'not-here' } }
      : verb !== 'move' || a.teleport ? { ok: true } : { ok: false, refused: { code: 'too-fast' } }));
    tt = 40_000; const nP = S.sent.length;
    await tp.physicsApi.request('punt', { id: 'ball', v: [1, 0, 0], contact: true }, { noTeleport: true });
    check('a shove\'s punt refused not-here re-arrives without teleporting', teleports() === 2 && S.sent.slice(nP).some(([v, a]: any) => v === 'move' && !a.teleport),
      `${teleports()} teleports; ${JSON.stringify(S.sent.slice(nP))}`);

    const src = (await import('node:fs')).readFileSync(new URL('../../client/lib/hand-actions.js', import.meta.url), 'utf8');
    const body = src.slice(src.indexOf('async function shove('), src.indexOf('\n}\n', src.indexOf('async function shove('))).replace(/^\s*\/\/.*$/gm, '');
    check('shove sends its punt with noTeleport, so the not-here re-arrive cannot teleport', /sendRequest\(\s*'punt'\s*,\s*\{[^}]*\}\s*,\s*\{\s*noTeleport:\s*true\s*\}\s*,?\s*\)/.test(body), body.slice(0, 200));
    check('…and its first track, before the punt, is noTeleport too (bot #391 37)', /\btrack\(\s*true\s*,\s*\{\s*noTeleport:\s*true\s*\}\s*\)/.test(body), body.slice(0, 200));

    // moveTracked (/unstuck and /respawn): one ask, and the tracker makes no move of its own for it
    S.setReply(() => ({ ok: true })); bus.emit('cut-adopted');
    me.root.position.set(5, 0, 5); tt = 60_000; await tp.physicsApi.track();
    me.root.position.set(0, 0, 0); const n = S.sent.length;
    const r = await tp.moveTracked([0, 0, 0], { teleport: true }); tt = 61_000; await frame();
    const moves = S.sent.slice(n).filter(([v]: any) => v === 'move');
    check('P11 a /respawn the world agrees to is one teleport: the tracker takes the new place as its own and sends no move after it', r?.ok && moves.length === 1 && moves[0][1].teleport === true, JSON.stringify(moves));

    const answers: ((v: any) => void)[] = [];
    S.setReply((verb: string) => (verb === 'move' ? new Promise((res) => { answers.push(res); }) : { ok: true }));
    const n2 = S.sent.length; const asked = tp.moveTracked([1, 0, 0]);
    me.root.position.set(2.5, 0, 0); tt = 62_000; await frame();
    await until('the move is asked', () => answers.length || null, { ms: 2000 }); for (const a of answers) a({ ok: true }); await asked; await frame();
    const moves2 = S.sent.slice(n2).filter(([v]: any) => v === 'move');
    check('P12 while /unstuck\'s move waits for its answer, the tracker sends no move though the body has moved on', moves2.length === 1, JSON.stringify(moves2));

    const late = { ok: false, refused: { code: 'timeout', reason: "the authority didn't answer 'move' in 15 s", mayHaveLanded: true } };
    for (const [row, seen, ok] of [['P13 a timed-out move that look has landed counts as done', [3, 0, 0], true], ['P13b one that look has elsewhere didn\'t land, and says so', [1, 0, 0], false]] as [string, number[], boolean][]) {
      S.setReply((verb: string) => (verb === 'move' ? late : verb === 'look' ? { ok: true, bodies: [{ id: 'me', at: seen }] } : { ok: true }));
      const r3 = await tp.moveTracked([3, 0, 0]);
      check(row, ok ? r3?.ok === true && r3.late === true : r3?.ok === false && r3.refused?.didntLand === true && r3.refused?.mayHaveLanded === false && r3.refused?.at?.[0] === 1, JSON.stringify(r3));
    }

    // P14: while an explicit seat vacate is in flight (even if an earlier move was still in flight when
    // seat-vacating arrived), tickTrack holds off (no stale pre-seat move on Frame N+1), and once vacate
    // resolves with `at`, the next tracked move steps from the seat rather than from pre-seat [0, 0, 0].
    S.setReply(() => ({ ok: true })); bus.emit('cut-adopted');
    me.root.position.set(0, 0, 0); tt = 70_000; await tp.physicsApi.track();
    let resolveInFlightMove!: (v: any) => void;
    let resolveVacate!: (v: any) => void;
    S.setReply((verb: string) => (verb === 'move' ? new Promise((res) => { resolveInFlightMove = res; }) : { ok: true }));
    me.root.position.set(1, 0, 0); tt = 70_500;
    const prevMoveP = tp.physicsApi.track();
    await until('earlier move is in flight', () => resolveInFlightMove || null, { ms: 2000 });
    const vacateP = new Promise((res) => { resolveVacate = res; });
    const n4 = S.sent.length;
    bus.emit('seat-vacating', vacateP);
    // Earlier move finishes while vacate is still pending: its cleanup must NOT clear the vacate hold early.
    S.setReply(() => ({ ok: true }));
    resolveInFlightMove({ ok: true, at: [1, 0, 0] });
    await prevMoveP; for (let i = 0; i < 4; i++) await Promise.resolve();
    me.root.position.set(20, 0, 0); tt = 71_000; await frame();
    const movesDuringVacate = S.sent.slice(n4).filter(([v]: any) => v === 'move');
    resolveVacate({ ok: true, vacated: true, at: [20, 0.5, 0] });
    await vacateP; for (let i = 0; i < 4; i++) await Promise.resolve();
    me.root.position.set(21, 0, 0); tt = 72_000; await frame();
    const movesAfterVacate = S.sent.slice(n4).filter(([v]: any) => v === 'move');
    check('P14 seat-vacating holds tickTrack across an overlapping move until vacate resolves, then steps from vacate.at',
      movesDuringVacate.length === 0 && movesAfterVacate.length === 1 && Math.abs(movesAfterVacate[0][1].to[0] - 21) < 1e-3,
      JSON.stringify({ movesDuringVacate, movesAfterVacate }));
  } finally {
    (globalThis.performance as any).now = prevNow;
  }
}

SU.done();
