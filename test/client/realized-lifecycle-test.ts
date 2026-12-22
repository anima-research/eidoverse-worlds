// realized-lifecycle-test — the four "realized" registries agree about every id, at every seam of a thing's life.
//
//   BUN_RUNTIME_TRANSPILER_CACHE_PATH=0 bun test/client/realized-lifecycle-test.ts
//
// The realizer (client/lib/realize/models.js, REAL here) hands an id to world.js `entities`, its own `tracked`, the
// collider registry and the caster registry at different moments: tracked + a null reservation at create, the object
// at realize, collider + caster at the promote tail. A `remove` (or a demote, a same-id re-create, a world reset) can
// land between any two of those. The survey (DEBT-SURVEY-2026-10-12 §2.13) read the mechanism and named the drift —
// a remove landing mid-GLB-load leaving `entities` holding null, `tracked` a gen, `casters` warm — without
// reproducing it. This pins it either way: after each seam, ALL FOUR registries are empty for a removed id, and all
// four hold it after a full realize. Same cone as lod-client-test (test/stubs/lod-client-stub.mjs: a loader the test holds
// open and releases by hand; colliders and casters recorded, never built).
import "../harness/fixture-ids.ts";   // fixtures seed the ids they read (R 10-17: writers never choose ids)
import { plugin } from 'bun';
import { stubResolve } from '../harness/stub.ts';
import { fileURLToPath } from 'node:url';
import { suite } from '../gate/suite.ts';

const STUB = fileURLToPath(new URL('../stubs/lod-client-stub.mjs', import.meta.url));
plugin({
  name: 'lod-client-stub',
  setup(b) {
    for (const f of ['^\\.\\./core\\.js$', '^\\.\\./assets\\.js$', '^\\.\\./colliders\\.js$',
      '^(\\.\\.?/)+(render/)?lightrig\\.js$', '^(\\.\\.?/)+(render/)?lightgizmo\\.js$', '^\\.\\./world\\.js$', '^(\\.\\.?/)+(render/)?materials\\.js$']) {
      stubResolve(b, new RegExp(f), () => ({ path: STUB }));
    }
  },
});
const store = new Map<string, string>();
(globalThis as any).localStorage = {
  getItem: (k: string) => store.get(k) ?? null,
  setItem: (k: string, v: string) => { store.set(k, v); },
  removeItem: (k: string) => { store.delete(k); },
};

const stub: any = await import('../stubs/lod-client-stub.mjs');
const M: any = await import('../../client/lib/realize/models.js');
const S: any = await import('../../client/lib/state.js');
const H: any = await import('../../client/lib/arrivalhold.js');
const { groundStep } = await import('../../client/lib/player/groundstep.js');
const { scratchWorld } = await import('../harness/scratchworld.ts');
const { emptyView } = await import('../../shared/protocol/view.js');
const { qFromYaw } = await import('../../shared/rot.js');
const { bus } = await import('../../client/lib/base.js');

const SU = suite('realized-lifecycle');
const check = (label: string, cond: unknown, detail?: unknown) => SU.check(label, cond, detail);
// the realizer's work is microtasks (the scheduler pumps on queueMicrotask): a few loop turns, no timer
const settle = async () => { for (let i = 0; i < 24; i++) await new Promise((r) => setImmediate(r)); };

const lib = (id: string) => `eidoverse/assets/models/${id}.glb`;
const GEOM = { bbox: { size: [1, 1, 1], center: [0, 0.5, 0] } };
const W = scratchWorld('realized');
const door = (tool: string, args: any) => { const r = W.call(tool, args); if (!r.ok) throw new Error(`${tool} ${JSON.stringify(args)} refused: ${JSON.stringify(r.refused)}`); S.applyView(structuredClone(W.view())); return r; };
const spawnAt = (id: string, z: number, model = lib(id)) => {
  bus.emit('lib-geom', { [model]: GEOM });
  door('create', { id, model, components: { transform: { pos: [0, 0, z] } } });
};
const drain = () => { for (let i = 0; i < 50 && M.promoteTailPending() > 0; i++) M.drainPromoteTail(); };
/** What each registry says about an id — the one shape every check reads. */
const held = (id: string) => ({
  entities: stub.entities.has(id) ? (stub.entities.get(id) === null ? 'null' : stub.entities.get(id).userData?.placeholder ? 'placeholder' : 'object') : '-',
  tracked: M.realizedAs(id) ? 'yes' : '-',
  colliders: stub.colliders.has(id) ? 'yes' : '-',
  casters: stub.casters.has(id) ? 'yes' : '-',
});
const gone = (id: string) => { const h = held(id); return h.entities === '-' && h.tracked === '-' && h.colliders === '-' && h.casters === '-'; };
const full = (id: string) => { const h = held(id); return h.entities === 'object' && h.tracked === 'yes' && h.colliders === 'yes' && h.casters === 'yes'; };
const releaseAll = async () => { for (const h of stub.held.splice(0)) h.release(); await settle(); };
const noErrors = (label: string) => { check(`${label}: no realizer error reported`, stub.reports.length === 0, JSON.stringify(stub.reports.map((r: any) => [r.where, String(r.e?.message ?? r.e)]))); stub.reports.length = 0; };

M.initModelsRealizer();
S.hydrate(emptyView());
stub.camera.position.set(0, 0, 0);

// ---- 0. arrival hold (folded from arrivalhold-test.ts; runs FIRST before any lib-geom sets geomLanded)
{
  const Wah = scratchWorld('arrivalhold');
  const ahDoor = (tool: string, args: any) => { const r = Wah.call(tool, args); if (!r.ok) throw new Error(`${tool} ${JSON.stringify(args)} refused: ${JSON.stringify(r.refused)}`); S.applyView(structuredClone(Wah.view())); return r; };
  const BLDG = { bbox: { size: [4, 4, 4], center: [0, 2, 0] } };
  const at = (id: string) => S.state.st.entities[id];
  const said = (id: string) => JSON.stringify({ rec: { pos: at(id)?.pos, parent: at(id)?.parent }, arriving: M.modelArriving(id), foot: M.modelFootprint(id, at(id)) });

  stub.setHold(true);
  console.log('\narrival hold — a restored body at the origin, a building still loading near it or not\n');

  {
    ahDoor('create', { id: 'far', model: lib('far'), components: { transform: { pos: [500, 0, 0] } } });
    await settle();
    check('AH0 setup: tracked, nothing loading', M.realizedAs('far') && !stub.held.some((x: any) => x.model === lib('far')), said('far'));
    check('AH0a before the geom follow-up, an unsized model far off holds the body', M.modelArriving('far') && H.solidArriving(0, 0), said('far'));
    bus.emit('lib-geom', {});
    check('AH0b after an empty follow-up, it no longer does', !M.modelArriving('far') && !H.solidArriving(0, 0), said('far'));
    ahDoor('delete', { id: 'far' });
  }
  {
    bus.emit('lib-geom', { [lib('home')]: BLDG });
    ahDoor('create', { id: 'cart', components: { transform: { pos: [200, 0, 0], q: qFromYaw(Math.PI / 2), scale: [2, 2, 2] } } });
    ahDoor('create', { id: 'home', model: lib('home'), components: { parent: { to: 'cart' }, transform: { pos: [0, 0, -100] } } });
    await settle();
    check('AH1 setup: the building is still loading, parented, its own pos 100 m from the body',
      M.modelArriving('home') && at('home')?.parent?.to === 'cart' && Math.hypot(at('home').pos[0], at('home').pos[2]) === 100, said('home'));
    check('AH1 a building whose carrier puts it under the body holds the body, however far its local pos is', H.solidArriving(0, 0), said('home'));
    ahDoor('delete', { id: 'home' }); ahDoor('delete', { id: 'cart' });
  }
  {
    bus.emit('lib-geom', { [lib('shed')]: BLDG });
    stub.camera.position.set(200, 0, 0);
    ahDoor('create', { id: 'dray', components: { transform: { pos: [200, 0, 0] } } });
    ahDoor('create', { id: 'shed', model: lib('shed'), components: { parent: { to: 'dray' }, transform: { pos: [0, 0, 0] } } });
    await settle();
    stub.camera.position.set(0, 0, 0);
    check('AH2 setup: the building is still loading, its own pos at the body', M.modelArriving('shed') && at('shed')?.pos?.join() === '0,0,0', said('shed'));
    check('AH2 a building whose carrier puts it 200 m off does not hold the body, though its local pos is at it', !H.solidArriving(0, 0), said('shed'));
    ahDoor('delete', { id: 'shed' }); ahDoor('delete', { id: 'dray' });
  }
  {
    bus.emit('lib-geom', { [lib('deck')]: { bbox: { size: [1, 0.2, 1], center: [0, 0.1, 0] } } });
    ahDoor('create', { id: 'deck', model: lib('deck'), components: { transform: { pos: [-45, 0, 0], scale: [100, 1, 1] } } });
    await settle();
    check('AH3 setup: the floor is still loading, scaled per axis', M.modelArriving('deck') && Array.isArray(at('deck')?.scale3), said('deck'));
    check('AH3 a floor stretched 100× along x, its far end 5 m from the body, holds it', H.solidArriving(0, 0), said('deck'));
    ahDoor('delete', { id: 'deck' });
  }
  {
    bus.emit('lib-geom', { [lib('mast')]: { bbox: { size: [0.5, 60, 0.5], center: [0, 30, 0] } } });
    const s = Math.SQRT1_2;
    ahDoor('create', { id: 'mast', model: lib('mast'), components: { transform: { pos: [40, 0, 0], q: [0, 0, s, s] } } });
    await settle();
    check('AH4 setup: the mast is still loading', M.modelArriving('mast'), said('mast'));
    check('AH4 a mast lying across the body\'s spot holds it, though it stands 40 m off', H.solidArriving(0, 0), said('mast'));
    ahDoor('delete', { id: 'mast' });
  }
  {
    bus.emit('lib-geom', { [lib('hut')]: BLDG });
    stub.camera.position.set(200, 0, 0);
    ahDoor('create', { id: 'raft', components: { transform: { pos: [200, 0, 0] }, motion: { type: 'spin', degPerSec: 30 } } });
    ahDoor('create', { id: 'hut', model: lib('hut'), components: { parent: { to: 'raft' }, transform: { pos: [0, 0, 0] } } });
    await settle();
    stub.camera.position.set(0, 0, 0);
    check('AH5 setup: the building is still loading, its carrier moving, itself not', M.modelArriving('hut') && at('raft')?.motion?.type === 'spin' && !at('hut')?.motion, said('hut'));
    check('AH5 a building on a moving carrier holds the body wherever the carrier is folded', H.solidArriving(0, 0), said('hut'));
    ahDoor('delete', { id: 'hut' }); ahDoor('delete', { id: 'raft' });
  }
  {
    const realNow = performance.now.bind(performance);
    let now = realNow();
    (performance as any).now = () => now;
    const warned: string[] = [];
    const realWarn = console.warn;
    console.warn = (...a: unknown[]) => { warned.push(a.join(' ')); };
    try {
      bus.emit('lib-geom', { [lib('pad')]: BLDG });
      ahDoor('create', { id: 'pad', model: lib('pad'), components: { transform: { pos: [0, 0, 0] } } });
      await settle();
      const body = { x: 0, y: 3, z: 0 };
      check('AH6 setup: a building loads under the body; the world is hydrated', M.modelArriving('pad') && S.state.hydrated, said('pad'));
      check('AH6 with no restore, nothing is held', !H.heightHeld(body));
      H.holdHeightUntilSolid(1000);
      now += 5000;
      const first = H.heightHeld(body);
      now += 900;
      const late = H.heightHeld(body);
      check('AH7 a restore holds the body while the building loads; its bound runs from the first step, not the restore', first && late, JSON.stringify({ first, late }));
      now += 200;
      check('AH8 at its bound the hold gives up, and says once what was still on its way',
        !H.heightHeld(body) && warned.length === 1 && /gave up .* 1s .*still on its way near it: pad/.test(warned[0]), JSON.stringify(warned));
      check('AH8 ...and holds nothing after', !H.heightHeld(body) && warned.length === 1, JSON.stringify(warned));
      ahDoor('delete', { id: 'pad' });
      H.holdHeightUntilSolid(1000);
      check('AH9 with nothing near on its way, a restore lets go at the first step', !H.heightHeld(body));
      ahDoor('create', { id: 'pad2', model: lib('pad'), components: { transform: { pos: [0, 0, 0] } } });
      await settle();
      check('AH9 ...and a model that starts loading under it later does not hold it again', M.modelArriving('pad2') && !H.heightHeld(body), said('pad2'));
      ahDoor('delete', { id: 'pad2' });
      S.reset();
      H.holdHeightUntilSolid(1000);
      check('AH10 before the world is hydrated, a restore holds: nothing is known to have arrived', !S.state.hydrated && H.heightHeld(body));
      now += 1100;
      check('AH10 ...up to its bound', !H.heightHeld(body) && /the world never hydrated/.test(warned.at(-1) ?? ''), JSON.stringify(warned.at(-1)));
      // AH11 (#339 #6): virtual safety floor — jump rises & returns to heldY, higher collider steps up, and once the
      // arriving collider finishes loading (before timeout) heldFloor turns null so a lower real floor drops immediately.
      S.hydrate(emptyView());
      bus.emit('lib-geom', { [lib('pad')]: BLDG });
      ahDoor('create', { id: 'pad3', model: lib('pad'), components: { transform: { pos: [0, 0, 0] } } });
      await settle();
      const restored = { x: 0, y: 3.3, z: 0 };
      H.holdHeightUntilSolid(120_000);
      const hy = H.heldFloor(restored);
      let st = { y: restored.y, vy: 5.6, grounded: false }, apex = restored.y;
      for (let i = 0; i < 60; i++) {
        const fl = Math.max(0, H.heldFloor({ x: 0, y: st.y, z: 0 }) ?? 0);
        st = groundStep(st, fl, 1 / 60, 0, { floor: fl });
        if (st.y > apex) apex = st.y;
      }
      const jumpedAndLanded = apex > 4.0 && Math.abs(st.y - 3.3) < 1e-6 && st.grounded;
      const steppedUp = groundStep({ y: 3.3, vy: 0, grounded: true }, Math.max(3.6, H.heldFloor(restored) ?? 0), 1 / 60, 0.2, { floor: 3.6 }).y === 3.6;
      // Finish loading pad3 AND fit its collider (drain) well before the 120 s timeout; real floor is lower (1.8 < 3.3).
      stub.setHold(false);
      await releaseAll();
      const beforeCollider = H.heldFloor(restored);
      drain();
      const afterLoad = H.heldFloor(restored);
      let fall = { y: 3.3, vy: 0, grounded: true };
      for (let i = 0; i < 60; i++) fall = groundStep(fall, 1.8, 1 / 60, 0, { floor: 1.8 });
      check('AH11 virtual floor lets jump/step-up run while held, then ends as soon as the collider fits so a lower floor drops immediately',
        hy === 3.3 && jumpedAndLanded && steppedUp && beforeCollider === 3.3 && afterLoad === null && Math.abs(fall.y - 1.8) < 1e-6 && fall.grounded,
        JSON.stringify({ hy, apex: +apex.toFixed(2), stY: +st.y.toFixed(2), steppedUp, beforeCollider, afterLoad, fallY: +fall.y.toFixed(2) }));
      ahDoor('delete', { id: 'pad3' });
      // AH12 (#339 #13): releaseHeightHold disarms a pending or active hold while a collider is still loading.
      stub.setHold(true);
      ahDoor('create', { id: 'pad4', model: lib('pad'), components: { transform: { pos: [0, 0, 0] } } });
      await settle();
      H.holdHeightUntilSolid(120_000);
      H.releaseHeightHold();
      check('AH12 releaseHeightHold disarms a pending hold even while a solid model is still loading',
        M.modelArriving('pad4') && H.heldFloor(restored) === null && !H.heightHeld(restored), said('pad4'));
      ahDoor('delete', { id: 'pad4' });
    } finally {
      (performance as any).now = realNow;
      console.warn = realWarn;
    }
  }
  stub.setHold(false);
  await releaseAll();
  stub.reports.length = 0;
  stub.camera.position.set(0, 0, 0);
  S.hydrate(emptyView());
  Wah.close?.();
}

console.log('\nrealized lifecycle — four registries, one id, every seam\n');

// ---- 1. the full life, as the baseline the races are measured against
{
  spawnAt('a', 5); await settle(); drain();
  check('realized + tail drained: all four hold it', full('a'), JSON.stringify(held('a')));
  door('delete', { id: 'a' });
  check('remove after a full realize: all four empty', gone('a'), JSON.stringify(held('a')));
  noErrors('full life');
}

// ---- 2. the survey's race: remove while the GLB is in flight
{
  stub.setHold(true);
  spawnAt('b', 5); await settle();
  check('mid-load: a placeholder stands, tracked holds it, no collider, no caster', held('b').entities === 'placeholder' && held('b').tracked === 'yes' && held('b').colliders === '-' && held('b').casters === '-', JSON.stringify(held('b')));
  check('…and the load is held open', stub.held.some((h: any) => h.model === lib('b')));
  door('delete', { id: 'b' });
  check('remove lands mid-load: all four empty BEFORE the bytes land', gone('b'), JSON.stringify(held('b')));
  stub.setHold(false);
  await releaseAll(); drain();
  check('the bytes land for a gone id: all four STILL empty (the completion re-read state and stood down)', gone('b'), JSON.stringify(held('b')));
  check('nothing was added to the scene for it', !stub.scene.children.some((o: any) => o.userData?.entityId === 'b'));
  noErrors('remove mid-load');
}

// ---- 3. remove between realize and the promote tail (the heavy tail is a later frame)
{
  spawnAt('c', 5); await settle();
  check('realized, tail pending: object + tracked, no collider, no caster yet', held('c').entities === 'object' && held('c').tracked === 'yes' && held('c').colliders === '-' && held('c').casters === '-' && M.promoteTailPending() === 1, JSON.stringify({ ...held('c'), tail: M.promoteTailPending() }));
  door('delete', { id: 'c' });
  drain();
  check('remove before the tail drained: all four empty, the tail never registered a caster or fitted a collider', gone('c') && M.promoteTailPending() === 0, JSON.stringify(held('c')));
  noErrors('remove before tail');
}

// ---- 4. the same id re-modelled (set model) over a load still in flight: the OLD completion must leave nothing
{
  stub.setHold(true);
  spawnAt('d', 5); await settle();
  const oldHeld = stub.held.find((h: any) => h.model === lib('d'));
  bus.emit('lib-geom', { [lib('d2')]: GEOM });
  door('set', { id: 'd', component: 'model', value: lib('d2') }); await settle();
  // the aborted old job still occupies the scheduler's net lane until its bytes land, so the new load waits behind it
  check('re-modelled mid-load: a new reservation stands; the old load is still held and the new one queued behind it',
    held('d').entities === 'placeholder' && held('d').tracked === 'yes' && stub.held.length === 1 && oldHeld && !stub.loads.some((l: any) => l.model === lib('d2')), JSON.stringify({ ...held('d'), held: stub.held.map((h: any) => h.model) }));
  oldHeld.release(); await settle(); drain();
  check('the OLD bytes land: still a placeholder, for the NEW lib — the stale completion neither realized nor cleared the reservation; the new load is now held too',
    held('d').entities === 'placeholder' && held('d').tracked === 'yes' && held('d').colliders === '-' && held('d').casters === '-' && stub.held.some((h: any) => h.model === lib('d2')), JSON.stringify({ ...held('d'), held: stub.held.map((h: any) => h.model) }));
  stub.setHold(false);
  await releaseAll(); drain();
  check('the NEW bytes land: all four hold it, wearing the new lib', full('d') && stub.entities.get('d').userData.lib === lib('d2'), JSON.stringify({ ...held('d'), lib: stub.entities.get('d')?.userData?.lib }));
  door('delete', { id: 'd' });
  check('removed: all four empty', gone('d'), JSON.stringify(held('d')));
  noErrors('re-model over a held load');
}

// ---- 5. demote (residency sweep): the stand-in holds no collider and no caster; promote brings both back
{
  spawnAt('e', 5); await settle(); drain();
  check('near: full', full('e'), JSON.stringify(held('e')));
  stub.camera.position.set(0, 0, -500);
  M.residencySweep(); await settle();
  check('demoted: entities holds the placeholder, tracked holds it, collider and caster are RELEASED', held('e').entities === 'placeholder' && held('e').tracked === 'yes' && held('e').colliders === '-' && held('e').casters === '-', JSON.stringify(held('e')));
  stub.camera.position.set(0, 0, 0);
  M.residencySweep(); await settle(); drain();
  check('promoted again: all four hold it', full('e'), JSON.stringify(held('e')));
  door('delete', { id: 'e' });
  check('removed: all four empty', gone('e'), JSON.stringify(held('e')));
  noErrors('demote / promote');
}

// ---- 6. a world reset with a load in flight and a realized thing standing: nothing survives in any registry
{
  stub.setHold(true);
  spawnAt('f', 5); await settle();
  stub.setHold(false);
  spawnAt('g', 5); await settle(); drain();
  check('one mid-load, one full', held('f').entities === 'placeholder' && full('g'), JSON.stringify({ f: held('f'), g: held('g') }));
  S.reset();
  check('reset: all four empty for both', gone('f') && gone('g'), JSON.stringify({ f: held('f'), g: held('g') }));
  await releaseAll(); drain();
  check('the held bytes land after the reset: still empty', gone('f'), JSON.stringify(held('f')));
  noErrors('reset');
}

// ---- 7. sockets (PLAN-sockets-entities): a socket child is an Empty frame on its host — no collider, no caster, no box —
// and a socket that rides a part goes into the part's node at rest, so what sits on it rides the part
{
  const T = stub.THREE;
  spawnAt('sw', 5, lib('swing')); await settle(); drain();
  door('create', { id: 'sw-seat', components: { parent: { to: 'sw' }, transform: { pos: [0, 0.5, 0.1], scale: [1, 1, 1] }, socket: { name: 'seat', part: 'plank' }, station: { action: 'sit' } } });
  door('create', { id: 'sw-hook', components: { parent: { to: 'sw' }, transform: { pos: [0.4, 1, 0], scale: [1, 1, 1] }, socket: { name: 'hook', accepts: ['coat'] } } });
  const kids = Object.keys(S.state.st.entities).filter((k) => S.state.st.entities[k].parent?.to === 'sw');
  const seat = kids.find((k) => S.state.st.entities[k].socket?.name === 'seat'), hook = kids.find((k) => S.state.st.entities[k].socket?.name === 'hook');
  const so = seat && stub.entities.get(seat), ho = hook && stub.entities.get(hook);
  check('a socket child is realized: a frame (a Group, no model) marked socket', !!so && so.isGroup && so.userData.socket === true && M.realizedAs(seat)?.kind === 'host' && !M.realizedAs(seat)?.model, JSON.stringify({ seat, as: M.realizedAs(seat ?? '') }));
  check('…with no collider, no caster and no box', !stub.colliders.has(seat) && !stub.casters.has(seat) && M.boxOf(seat) === null && !stub.colliders.has(hook), JSON.stringify({ seat: held(seat), box: M.boxOf(seat) }));
  check('a plain socket hangs on its host at its own pose', !!ho && ho.parent === stub.entities.get('sw') && ho.position.toArray().join() === '0.4,1,0', JSON.stringify({ parent: ho?.parent?.userData, pos: ho?.position?.toArray() }));
  const host = stub.entities.get('sw'); const plank = host.getObjectByName('plank'); const pivot = host.getObjectByName('pivot');
  host.updateMatrixWorld(true);
  const wp = (o: any) => { o.updateWorldMatrix(true, false); return new T.Vector3().setFromMatrixPosition(o.matrixWorld); };
  const want = new T.Vector3(0, 0.5, 0.1).applyMatrix4(host.matrixWorld);
  check('a part socket goes INTO the part\'s node, where the part at rest puts it on the host', so?.parent === plank && wp(so).distanceTo(want) < 1e-9, JSON.stringify({ parent: so?.parent?.name, at: wp(so).toArray(), want: want.toArray() }));
  // I37: its rest (what motion.js and openable.js compose onto) is that pose in the part's node, not its pose on the host
  // Mutation (must go red): drop the `child.userData.base = …` line in models.js execMount.
  check('…and its rest is its pose in that node', JSON.stringify(so?.userData?.base?.pos) === JSON.stringify(so?.position?.toArray()), JSON.stringify({ base: so?.userData?.base, local: so?.position?.toArray() }));
  door('create', { id: 'cup', model: lib('cup'), components: { parent: { to: seat }, transform: { pos: [0, 0.1, 0] } } }); await settle(); drain();
  const cup = stub.entities.get('cup');
  check('cargo on the part socket rides inside it', cup?.parent === so, JSON.stringify({ parent: cup?.parent?.userData }));
  door('set', { id: 'cup', component: 'transform', value: { pos: [0, 0.1, 0], scale: [3, 3, 3] } }); await settle(); drain();
  check('a scale-only edit on a parented thing applies (sc in relKey)', Math.abs(cup.scale.x - 3) < 1e-6, JSON.stringify({ scale: cup.scale.toArray() }));
  door('set', { id: 'cup', component: 'transform', value: { pos: [0, 0.1, 0], scale: [1, 1, 1] } }); await settle(); drain();
  // the swing swings (motion.js keeps the rest pose as mbase and turns the pivot): the seat and its cargo go with it
  pivot.userData.mbase = { pos: pivot.position.toArray(), quat: pivot.quaternion.toArray() };
  const before = wp(cup).clone();
  pivot.quaternion.setFromAxisAngle(new T.Vector3(1, 0, 0), 0.5);
  const pivotW = wp(pivot), swung = before.clone().sub(pivotW).applyAxisAngle(new T.Vector3(1, 0, 0), 0.5).add(pivotW);
  check('the part swings: the cargo on its socket swings with it (about the pivot)', wp(cup).distanceTo(swung) < 1e-6 && wp(cup).distanceTo(before) > 0.1, JSON.stringify({ before: before.toArray(), now: wp(cup).toArray(), want: swung.toArray() }));
  // re-attaching mid-swing (a reconnect's reconcile) still seats it at REST, not at the swing's current phase
  delete so.userData.mountRel; M.reconcileModels();
  pivot.quaternion.set(0, 0, 0, 1); host.updateMatrixWorld(true);
  check('re-attached mid-swing, the socket still sits where the part at rest puts it', wp(so).distanceTo(want) < 1e-9, JSON.stringify({ at: wp(so).toArray(), want: want.toArray() }));
  // pose update on a part-attached socket under a scaled GLB node keeps attachAtRest's compensated scale (refreshModel must not clobber it)
  pivot.scale.setScalar(0.5);
  delete so.userData.mountRel; M.reconcileModels();
  door('set', { id: seat, component: 'transform', value: { pos: [0, 0.5, 0.15], q: [0, 0, 0, 1], scale: [1, 1, 1] } }); await settle(); drain();
  check('pose update on a part-attached socket under a 0.5x GLB node keeps its compensated 2x local scale',
    Math.abs(so.scale.x - 2) < 1e-6 && Math.abs(so.scale.y - 2) < 1e-6 && Math.abs(so.scale.z - 2) < 1e-6,
    JSON.stringify({ scale: so.scale.toArray() }));
  pivot.scale.setScalar(1);
  delete so.userData.mountRel; M.reconcileModels();
  // residency: a host whose sockets are bare frames still demotes (they move onto its stand-in); a part socket keeps it real
  spawnAt('bench', 6); await settle(); drain();
  door('create', { id: 'bench-rest', components: { parent: { to: 'bench' }, transform: { pos: [0, 0.5, 0], scale: [1, 1, 1] }, socket: { name: 'rest' }, station: {} } });
  const rest = Object.keys(S.state.st.entities).find((k) => S.state.st.entities[k].parent?.to === 'bench');
  stub.camera.position.set(0, 0, -500); M.residencySweep(); await settle();
  check('far: a host with a bare socket demotes, and its socket rides the stand-in', held('bench').entities === 'placeholder' && stub.entities.get(rest)?.parent === stub.entities.get('bench'), JSON.stringify({ bench: held('bench'), on: stub.entities.get(rest)?.parent?.userData }));
  check('…while a host with a part socket stays real (a stand-in has no named nodes)', held('sw').entities === 'object', JSON.stringify(held('sw')));
  stub.camera.position.set(0, 0, 0); M.residencySweep(); await settle(); drain();
  check('near again: the real bench carries its socket', full('bench') && stub.entities.get(rest)?.parent === stub.entities.get('bench'), JSON.stringify(held('bench')));
  door('delete', { id: 'bench' });
  door('delete', { id: 'sw' });
  check('deleting the host takes its sockets (and what rides them) with it, from every registry', gone('sw') && gone(seat) && gone(hook) && gone('cup'), JSON.stringify({ sw: held('sw'), seat: held(seat), hook: held(hook), cup: held('cup') }));
  noErrors('sockets');
}

// ---- 8. (house review of #260, client/lib I37) a thing parented after it was realized: its rest (userData.base, what
// motion.js and openable.js compose onto) is now its LOCAL pose in the parent, not the world pose it had at the root.
{
  spawnAt('crate8', 5); spawnAt('toy8', 9); await settle(); drain();
  const toy = stub.entities.get('toy8');
  check('(setup) at the root its rest is its world pose', JSON.stringify(toy?.userData?.base?.pos) === JSON.stringify([0, 0, 9]), JSON.stringify(toy?.userData?.base));
  door('set', { id: 'toy8', component: 'parent', value: { to: 'crate8' } }); await settle(); drain();
  const local = toy.position.toArray();
  check('parented: it hangs in the crate, and its rest is the local pose the mount gave it', toy.parent === stub.entities.get('crate8') && JSON.stringify(toy.userData.base?.pos) === JSON.stringify(local), JSON.stringify({ base: toy.userData.base, local }));
  door('delete', { id: 'crate8' }); if (S.state.st.entities.toy8) door('delete', { id: 'toy8' });
  noErrors('re-parent rest');
}

// ---- 9. (house review of #260, client/lib I4) residency distance reads where a parented thing IS: its pos is parent-local
// (view.js), so a cup 1 m along a crate 40 m away read as 1 m away and was never demoted, loaded at full detail.
// Mutation (must go red): make entDist read ent.pos alone again.
{
  spawnAt('far9', 40); await settle(); drain();
  door('create', { id: 'cup9', model: lib('cup9'), components: { parent: { to: 'far9' }, transform: { pos: [0, 0, 1] } } }); await settle(); drain();
  const v = S.state.st.entities.cup9;
  check('(setup) the child\'s pos is parent-local', JSON.stringify(v?.pos) === JSON.stringify([0, 0, 1]), JSON.stringify(v?.pos));
  const d = M.residencyDistance(v);
  check('its residency distance is from where it stands in the world (~41 m), not its local offset', Math.abs(d - 41) < 1e-6, `d = ${d}`);
  door('delete', { id: 'far9' });
  noErrors('parented residency');
}

// ---- 10. (house review of #260, client/lib I34) a switched-off thing casts no light: syncCompLight re-ran on a light edit
// (and on born/pose) after retire had dropped it, and requested the light again.
// Mutation (must go red): drop the offIn check in models.js syncCompLight.
{
  door('create', { id: 'lamp10', components: { light: { color: 0xffcc88, intensity: 4, range: 6 }, transform: { pos: [0, 1, 5] } } }); await settle(); drain();
  check('(setup) a lit thing requests its light', stub.lightRequests.has('complight:lamp10'));
  door('set', { id: 'lamp10', component: 'disabled', value: true }); await settle(); drain();
  check('switched off: its light is released', !stub.lightRequests.has('complight:lamp10'));
  door('set', { id: 'lamp10', component: 'light', value: { color: 0x88aaff, intensity: 4, range: 6 } }); await settle(); drain();
  check('…and a light edit while it is off requests nothing', !stub.lightRequests.has('complight:lamp10'), JSON.stringify(stub.lightRequests.get('complight:lamp10')));
  door('delete', { id: 'lamp10' });
  noErrors('disabled light');
}

// ---- 10b. a casting spot is declared to the rig whether or not it is switched on, so the world's spot slots are shaped at
// its arrival and nothing recompiles when the lamp turns on (lightrig.js declareSpotCaster; render-tiers LAB.md, "s7 spot
// slots, revised"). Mutation (must go red): drop the declaration in models.js syncCompLight.
{
  door('create', { id: 'spot10', components: { light: { kind: 'spot', shadows: true, color: 0xffffff, intensity: 8, range: 6 }, disabled: true, transform: { pos: [0, 3, 5] } } }); await settle(); drain();
  door('create', { id: 'pt10', components: { light: { shadows: true, color: 0xffffff, intensity: 8, range: 6 }, disabled: true, transform: { pos: [1, 3, 5] } } }); await settle(); drain();
  door('create', { id: 'plain10', components: { light: { kind: 'spot', color: 0xffffff, intensity: 8, range: 6 }, transform: { pos: [2, 3, 5] } } }); await settle(); drain();
  check('(setup) the switched-off spot requests no light', S.state.st.entities.spot10?.light?.kind === 'spot' && !stub.lightRequests.has('complight:spot10'), JSON.stringify(S.state.st.entities.spot10));
  check('a switched-off spot that asks for shadows is declared to the rig as a casting spot', stub.spotCasters.has('complight:spot10'), JSON.stringify([...stub.spotCasters]));
  check('…a switched-off point light that asks is not (point slots are born casting), nor a spot that does not ask', !stub.spotCasters.has('complight:pt10') && !stub.spotCasters.has('complight:plain10'), JSON.stringify([...stub.spotCasters]));
  for (const id of ['spot10', 'pt10', 'plain10']) door('delete', { id });
  noErrors('declared casting spot');
}

// ---- 11. a sun is the rig's: a directional light requests no point light of its own (lightOf kept no kind)
{
  door('create', { id: 'sun11', components: { light: { kind: 'directional', color: 0xffffff, intensity: 3 }, transform: { pos: [0, 10, 0] } } }); await settle(); drain();
  door('create', { id: 'lamp11', components: { light: { color: 0xffcc88, intensity: 4, range: 6 }, transform: { pos: [0, 1, 6] } } }); await settle(); drain();
  check('(setup) the sun stands in the view as a directional light', S.state.st.entities.sun11?.light?.kind === 'directional', JSON.stringify(S.state.st.entities.sun11?.light));
  check('(setup) a point light beside it requests its light', stub.lightRequests.has('complight:lamp11'));
  check('a directional light requests none', !stub.lightRequests.has('complight:sun11'), JSON.stringify(stub.lightRequests.get('complight:sun11')));
  door('delete', { id: 'sun11' }); door('delete', { id: 'lamp11' });
  noErrors('directional light');
}

// ---- 12. a thing that steps off its carrier (its dismount, or its carrier retiring) is fit root-local, as the promote
// tail fits it, and a re-modelled carrier's cargo keeps its world pose (R 10-17).
{
  const T = stub.THREE;
  const fitIsLocal = (id: string) => { const c = stub.colliders.get(id); if (!c) return false; if (c.opts?.localFrame) return true;
    c.obj.updateMatrixWorld(true); return c.obj.matrixWorld.equals(new T.Matrix4()); };
  bus.emit('lib-geom', { [lib('crate')]: GEOM });
  door('create', { id: 'base12', model: lib('crate'), components: { transform: { pos: [3, 0, 4], scale: [0.25, 0.25, 0.25] } } });
  door('create', { id: 'top12', model: lib('crate'), components: { transform: { pos: [3, 0.5, 4], scale: [0.25, 0.25, 0.25] } } });
  await settle(); drain();
  check('a root crate at 0.25 is fit root-local at its promote tail', fitIsLocal('top12'), JSON.stringify(stub.colliders.get('top12')?.opts));
  door('set', { id: 'top12', component: 'parent', value: { to: 'base12' } }); await settle(); drain();
  check('mounted on its carrier first (it rides, and owns no collider of its own)', stub.entities.get('top12')?.userData?.mountedTo === 'base12' && !stub.colliders.has('top12'), JSON.stringify(stub.entities.get('top12')?.userData?.mountedTo));
  door('delete', { id: 'top12', component: 'parent' }); await settle(); drain();
  const o = stub.entities.get('top12');
  check('taken off its carrier it stands in the scene again', !!o && o.parent === stub.scene, JSON.stringify({ parent: o?.parent?.userData }));
  check('…and its collider is fit root-local again (not its world box read as its own)', fitIsLocal('top12'), JSON.stringify({ opts: stub.colliders.get('top12')?.opts, pos: o?.position.toArray(), scale: o?.scale.toArray() }));
  // a re-modelled carrier retires; reconcileId re-mounts its cargo into the placeholder at once (models.js retire skip)
  door('set', { id: 'top12', component: 'parent', value: { to: 'base12' } }); await settle(); drain();
  bus.emit('lib-geom', { [lib('crate2')]: GEOM });
  const w12 = () => { const o = stub.entities.get('top12'); stub.scene.updateMatrixWorld(true); return new stub.THREE.Vector3().setFromMatrixPosition(o.matrixWorld).toArray(); };
  const before12 = w12();
  const mark12 = stub.colliderLog.length;
  door('set', { id: 'base12', component: 'model', value: lib('crate2') });
  const after12 = w12();
  const fits12 = stub.colliderLog.slice(mark12).filter((e: any) => e[0] === 'fit' && e[1] === 'top12');
  check('…and its carrier-local pos is never fit as a world pose on the way (the retire skip)', fits12.length === 0, JSON.stringify(stub.colliderLog.slice(mark12)));
  check('…and a re-modelled carrier\'s cargo stays where it stood in the world (its pos is carrier-local)', after12.every((v: number, i: number) => Math.abs(v - before12[i]) < 1e-6), JSON.stringify({ before12, after12 }));
  check('…riding the rebuilt carrier at once, with no collider of its own', stub.entities.get('top12')?.userData?.mountedTo === 'base12' && !stub.colliders.has('top12'), JSON.stringify({ m: stub.entities.get('top12')?.userData?.mountedTo, c: stub.colliders.get('top12')?.opts }));
  await settle(); drain();
  check('…and the rebuilt carrier does re-mount it', stub.entities.get('top12')?.parent === stub.entities.get('base12'), JSON.stringify(stub.entities.get('top12')?.parent?.userData));
  // one batch (a catch-up) folds the cargo's parent away and deletes its carrier: 'gone' runs first, so retire() steps it off
  const nx12: any = structuredClone(W.view());
  const wp12 = w12();
  delete nx12.entities.base12; delete nx12.entities.top12.parent; nx12.entities.top12.pos = wp12;
  S.applyView(nx12);
  const o12 = stub.entities.get('top12');
  check('…and cargo stepping off a retiring carrier stands at the fold\'s pose', !!o12 && o12.parent === stub.scene && o12.position.toArray().every((v: number, i: number) => Math.abs(v - wp12[i]) < 1e-6), JSON.stringify({ pos: o12?.position.toArray(), wp12 }));
  check('…fit root-local too (models.js retire)', fitIsLocal('top12'), JSON.stringify({ opts: stub.colliders.get('top12')?.opts, scale: o12?.scale.toArray() }));
  door('delete', { id: 'base12' });   // the fold still parents top12 here: the delete cascades
  noErrors('dismount');
}

// ---- 13. residency reads the camera's WORLD position (ported from camera-world-probe, 12-06). In XR the camera is a child of
// the rig (xr.js rig.add(camera)), so camera.position is the head's offset inside the rig: read that way, everything near
// spawn was ~1.6 m away in VR, loaded at full detail and never went to its LOD.
// Mutation (must go red): make models.js camWorld return camera.position.
{
  const cam = stub.camera, home = cam.parent;
  const rig = new stub.THREE.Group(); rig.position.set(200, 0, -300); stub.scene.add(rig);
  rig.add(cam); cam.position.set(0, 1.6, 0); rig.updateMatrixWorld(true);
  const origin = M.residencyDistance({ pos: [0, 0, 0] }), nearRig = M.residencyDistance({ pos: [203, 0, -300] });
  check('a camera in a rig 360 m out: a thing at the origin is ~360 m away (not the head\'s rig-local 1.6 m)', origin > 300, `d = ${origin}`);
  check('…and a thing beside the rig is close', nearRig < 5, `d = ${nearRig}`);
  rig.remove(cam); if (home) home.add(cam); stub.scene.remove(rig); cam.position.set(0, 0, 0); cam.updateMatrixWorld(true);
}

W.close?.();
SU.done();
