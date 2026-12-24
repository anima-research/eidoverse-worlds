// The ENGINE-SELECTION SEAM, tested — for the first time.
//
//   bun test/client/body-sim-test.ts
//
// Every fall in the shipped client goes through bodysim.makeRagdoll, and that
// seam had zero coverage: the parity suites construct the engines directly,
// which is exactly why the dropped-seedVel incident (2026-08-04) lived for a
// month — makeRagdoll's 3-parameter signature silently ate the drag-release
// handover, both engines' seed paths were unreachable in the shipped client,
// and every suite stayed green. This file asserts the seam itself: selection,
// the verlet floor while wasm warms, the stored choice, and — the centerpiece
// — that a handover snapshot passed through the door actually lands in
// whichever engine answers.

import { fileURLToPath } from "node:url";
import { plugin } from 'bun';
import { stubResolve } from '../harness/stub.ts';
import { tryUntil } from "../gate/wait.ts";
import { suite } from "../gate/suite.ts";
const STUB = fileURLToPath(new URL('../stubs/core-stub.mjs', import.meta.url));
plugin({
  name: 'core-stub',
  setup(build) {
    stubResolve(build, /^(\.\.?\/)+core\.js$/, () => ({ path: STUB }));
  },
});

// bodysim reads localStorage at import time (the stored engine choice); bun
// has none, so the seam gets the same kind of store the browser gives it
const _ls = new Map<string, string>();
(globalThis as any).localStorage ??= {
  getItem: (k: string) => _ls.get(k) ?? null,
  setItem: (k: string, v: string) => { _ls.set(k, String(v)); },
  removeItem: (k: string) => { _ls.delete(k); },
};

const { THREE } = await import('../stubs/core-stub.mjs');
const bs = await import('../../client/lib/ragdoll/body-sim.js');
const { Ragdoll } = await import('../../client/lib/ragdoll/ragdoll.js');
const { AmmoRagdoll } = await import('../../client/lib/ragdoll/ammo-ragdoll.js');
const { BodyEngineBase } = await import('../../client/lib/ragdoll/body-engine.js');
const { rigs, makeAvatar, toppleLean, fixtureRig, VRM_DIR } = await import('../../tools/assets/rig-load.mjs');

const S = suite("bodysim");
const check = (name: string, ok: unknown, detail?: unknown) => S.check(name, ok, detail);

// the avatar library (assets/opt, untracked) when it is on disk; else the rig the repo carries (test/fixtures), so a clean
// checkout runs this suite instead of throwing ENOENT (#260 house I438)
const { existsSync } = await import('node:fs');
const FLEET = existsSync(VRM_DIR) ? rigs().filter((r: any) => !r.err) : [fixtureRig('ammodoll')];
if (!existsSync(VRM_DIR)) console.log(`(no avatar library at ${VRM_DIR}: using the tracked ammodoll rig fixture)`);
const rig: any = FLEET[0];
if (!rig) { console.error('no rigs in the fleet'); process.exit(1); }

console.log('selection and the verlet floor:');
{
  // no stored choice: the default is ammo, and the wasm is still warming —
  // the FLOOR must answer, not an error and not a wait
  check('default engine is ammo', bs.currentBodyEngine() === 'ammo');
  const av = makeAvatar(rig.P);
  const rd: any = bs.makeRagdoll(av, null, av.restBonePositions());
  check('while wasm warms, makeRagdoll answers with the verlet', rd instanceof Ragdoll);
  check('...and the status string says so',
    /loading|meanwhile/.test(bs.bodyEngine()), bs.bodyEngine());
  check('engines list in panel-cycle order',
    JSON.stringify(bs.listBodyEngines()) === '["verlet","ammo"]');
}

console.log('\nthe loaded engine answers:');
{
  await tryUntil('the ammo engine loads', () => bs.bodyEngine() === 'ammo', { ms: 30_000, step: 100 });
  check('ammo finishes loading', bs.bodyEngine() === 'ammo', bs.bodyEngine());
  const av = makeAvatar(rig.P);
  const rd: any = bs.makeRagdoll(av, null, av.restBonePositions());
  check('makeRagdoll now answers with the bullet engine', rd instanceof AmmoRagdoll);
  check('...which extends the shared spine', rd instanceof BodyEngineBase);
  rd.dispose?.();

  // a Bullet constructor that throws falls back to verlet for that fall and the status says so; Bullet is still tried
  // on the next fall, and a success clears the note (G2-032)
  const ammoNs: any = await import('../../client/lib/ragdoll/ammo-load.js');
  const Real = ammoNs.AMMO.btDefaultCollisionConfiguration;
  ammoNs.AMMO.btDefaultCollisionConfiguration = function () { throw new Error('rig-specific'); };
  let fb: any;
  const err = console.error, warn = console.warn; console.error = () => {}; console.warn = () => {};
  try { const av2 = makeAvatar(rig.P); fb = bs.makeRagdoll(av2, null, av2.restBonePositions()); }
  finally { ammoNs.AMMO.btDefaultCollisionConfiguration = Real; console.error = err; console.warn = warn; }
  check('a Bullet constructor that throws falls back to verlet', fb instanceof Ragdoll);
  check('...and the status says the last fall fell back', /fell back to verlet/.test(bs.bodyEngine()), bs.bodyEngine());
  fb?.dispose?.();
  const av3 = makeAvatar(rig.P);
  const again: any = bs.makeRagdoll(av3, null, av3.restBonePositions());
  check('...the next fall tries Bullet again, and its success clears the note',
    again instanceof AmmoRagdoll && bs.bodyEngine() === 'ammo', bs.bodyEngine());
  again?.dispose?.();

  // a constructor that throws PARTWAY (here at its last step, after the world, bodies, hair and wings) frees what it
  // already built and hands the hair back, or a rig that throws would leak a Bullet world on every fall
  const A = ammoNs.AMMO, RealDestroy = A.destroy, RealWorld = A.btDiscreteDynamicsWorld;
  const destroyed = new Set<any>(); let world: any = null;
  A.destroy = (o: any) => { destroyed.add(o); return RealDestroy(o); };
  A.btDiscreteDynamicsWorld = function (...a: any[]) { world = new RealWorld(...a); return world; };
  (AmmoRagdoll.prototype as any)._measureHipsLocal = function () { throw new Error('late, rig-specific'); };
  const av4: any = makeAvatar(rig.P);
  av4._releaseHair = () => { av4.__simHair = false; };   // the stand-in carries Avatar's one hand-back method
  let late: any;
  console.error = () => {}; console.warn = () => {};
  try { av4.__simHair = true; late = bs.makeRagdoll(av4, null, av4.restBonePositions()); }   // as buildHair claims it
  finally {
    A.destroy = RealDestroy; A.btDiscreteDynamicsWorld = RealWorld; delete (AmmoRagdoll.prototype as any)._measureHipsLocal;
    console.error = err; console.warn = warn;
  }
  check('a Bullet constructor that throws partway destroys the world it built', late instanceof Ragdoll && !!world && destroyed.has(world),
    `world ${!!world}, ${destroyed.size} destroyed`);
  check('...and hands the hair back for the verlet fall', av4.__simHair === false);
  late?.dispose?.();

  // a throw MID-build (the first dynamic body's add, after the static ground is in the world and before any joint)
  // takes every body out of the world before anything is destroyed: a body freed while still in the world is read
  // by ~btCollisionWorld after it is gone
  const inWorld = new Set<any>(); let leftAtWorldDestroy = -1, w2: any = null;
  A.btDiscreteDynamicsWorld = function (...a: any[]) {
    w2 = new RealWorld(...a);
    const add = w2.addRigidBody.bind(w2), rem = w2.removeRigidBody.bind(w2);
    w2.addRigidBody = (b: any, g: number, m: number) => { if (m !== -1) throw new Error('mid-build, rig-specific'); inWorld.add(b); return add(b, g, m); };
    w2.removeRigidBody = (b: any) => { inWorld.delete(b); return rem(b); };
    return w2;
  };
  A.destroy = (o: any) => { if (o === w2) leftAtWorldDestroy = inWorld.size; return RealDestroy(o); };
  const av5: any = makeAvatar(rig.P);
  let mid: any;
  console.error = () => {}; console.warn = () => {};
  try { mid = bs.makeRagdoll(av5, null, av5.restBonePositions()); }
  finally { A.destroy = RealDestroy; A.btDiscreteDynamicsWorld = RealWorld; console.error = err; console.warn = warn; }
  check('a throw mid-build empties the world before destroying it (no freed body left inside)',
    mid instanceof Ragdoll && leftAtWorldDestroy === 0, `${leftAtWorldDestroy} bodies still in the world when it was destroyed`);
  mid?.dispose?.();

  // a hair hand-back that throws must not stop the Bullet frees (or replace the error a failed build is rethrowing)
  const av6: any = makeAvatar(rig.P);
  const live6: any = bs.makeRagdoll(av6, null, av6.restBonePositions());
  av6._releaseHair = () => { throw new Error('hair hand-back failed'); };
  let threw6: any = null;
  console.warn = () => {};
  try { live6.dispose(); } catch (e) { threw6 = e; } finally { console.warn = warn; }
  check('a throwing hair hand-back still frees the doll, and dispose does not throw',
    live6 instanceof AmmoRagdoll && !threw6 && live6._refs.length === 0 && live6.world === null, String(threw6?.message ?? ''));

  // "last fall fell back" is about the last fall: switching engines starts over, so a Bullet fallback, then a verlet
  // fall, then back to Bullet doesn't still report the old fallback (bot #391 17)
  A.btDefaultCollisionConfiguration = function () { throw new Error('rig-specific'); };
  console.error = () => {}; console.warn = () => {};
  let fb7: any;
  try { const av7 = makeAvatar(rig.P); fb7 = bs.makeRagdoll(av7, null, av7.restBonePositions()); }
  finally { A.btDefaultCollisionConfiguration = Real; console.error = err; console.warn = warn; }
  const noted = /fell back/.test(bs.bodyEngine());
  fb7?.dispose?.();
  bs.setBodyEngine('verlet'); const av8 = makeAvatar(rig.P); bs.makeRagdoll(av8, null, av8.restBonePositions())?.dispose?.();
  bs.setBodyEngine('ammo');
  check('an engine switch clears the last fall\'s fallback note', noted && bs.bodyEngine() === 'ammo', bs.bodyEngine());
}

console.log('\nthe stored choice wins:');
{
  bs.setBodyEngine('verlet');
  const av = makeAvatar(rig.P);
  const rd: any = bs.makeRagdoll(av, null, av.restBonePositions());
  check('setBodyEngine(verlet) answers verlet even with ammo loaded', rd instanceof Ragdoll);
  check('...and persists the choice', _ls.get('ew-bodysim') === 'verlet');
  check('...which extends the shared spine too', rd instanceof BodyEngineBase);
  bs.setBodyEngine('ammo');
  bs.setBodyEngine('nonsense');
  check('an unknown engine name falls to the verlet floor (from ammo)',
    bs.currentBodyEngine() === 'verlet', bs.currentBodyEngine());
}

console.log('\nseedVel THROUGH THE DOOR (the dropped-argument regression):');
for (const engine of ['verlet', 'ammo']) {
  bs.setBodyEngine(engine);
  // a handover snapshot whose hips are HALF A METRE from where the avatar's
  // bones say they are: if the 4th argument is dropped, the sim rebuilds from
  // the bones and the hips land at the avatar — unmistakably not the seed
  const av = makeAvatar(rig.P);
  const rest = av.restBonePositions();
  const donor: any = new Ragdoll(makeAvatar(rig.P), null, rest);
  const seed = donor.snapshot();
  for (let i = 0; i < seed.j.length; i++) seed.p[i * 3] += 0.5;   // shift x by 0.5
  const rd: any = bs.makeRagdoll(av, null, rest, seed);
  const want = seed.p[seed.j.indexOf('hips') * 3];
  const got = rd.p?.hips?.x;
  check(`${engine}: the seeded hips reach the sim (Δ=${Math.abs((got ?? 99) - want).toFixed(3)}m)`,
    got != null && Math.abs(got - want) < 0.05);
  rd.dispose?.();
}

console.log('\ninterface parity across the seam:');
{
  const surface = ['step', 'impulse', 'setPin', 'snapshot'];
  for (const [name, cls] of [['verlet', Ragdoll], ['ammo', AmmoRagdoll]] as any) {
    const missing = surface.filter((m) => typeof cls.prototype[m] !== 'function');
    check(`${name} carries the contract methods`, missing.length === 0, missing.join(' '));
    check(`${name} answers .pinned`, 'pinned' in cls.prototype
      || 'pinned' in BodyEngineBase.prototype);
  }
  // the shared spine really is shared — one impulse law, one settle clock,
  // one root-follow (a re-declared copy on either engine would shadow it)
  for (const m of ['impulse', '_settleTick', '_followRoot']) {
    check(`${m} has ONE owner (BodyEngineBase)`,
      !Object.hasOwn(Ragdoll.prototype, m) && !Object.hasOwn(AmmoRagdoll.prototype, m)
      && typeof (BodyEngineBase.prototype as any)[m] === 'function');
  }
}

S.done();
