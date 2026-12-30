// particles-host-test — the ACTUAL browser host (client/lib/realize/emitters.js) with a stand-in GPU half (particle-fx.js
// buildEmitter) and real THREE transforms. Ported from upstream #256's host test to this protocol's shapes (an instance
// names an effect document; a thing carries one `particles`). What it pins:
//
//   1. `scale` is the emitter's own frame: set on the emitter group, composing with the thing's own scale, leaving `at`
//      a thing-frame offset (upstream's section 2, as it was);
//   2. several emitters: a stored document's emitters each build their own, with their own random stream, hung on one
//      group; an emitter lit and put out on its own is a CHILD thing's `particles` (the translator writes upstream's
//      particles:<name> that way), and it lives and dies apart from its host's;
//   3. a thing's removal / demotion / late arrival handles its emitter, with no hook growth and nothing leaked.
//
// Not ported (cannot exist here): upstream's section 1 (each preset override reaching makeParticles: a document's modules
// replace the override bag, and particlefx builds from the resolved document) and its particles:<name> keys (one
// particles per thing; see 2).
//
//   bun test/client/particles-host-test.ts
import { mock } from 'bun:test';
// three by explicit client path (test/stubs/core-stub.mjs's convention): the SAME module instance the client modules resolve.
import * as THREE from '../../client/node_modules/three/build/three.module.js';
import { suite } from "../gate/suite.ts";

const S = suite("particles-host");
const check = (name: string, ok: unknown, detail?: unknown) => S.check(name, ok, detail);

const handlers = new Map<string, Function[]>();
const bus = { on(k: string, f: Function) { handlers.set(k, [...(handlers.get(k) ?? []), f]); } };
const emit = (k: string, v: unknown) => handlers.get(k)?.forEach((f) => f(v));
const entities = new Map<string, THREE.Object3D | null>();
const scene = new THREE.Scene();
const base = `${import.meta.dir}/../../client/lib/`;
// a stored document with two emitters (the world's `effect` request answers it)
const HEX = 'ab'.repeat(32);
const DOC = { kind: 'particle-effect', v: 1, name: 'hearth', reads: 'a hearth fire and its smoke', emitters: [
  { spawn: { amount: 40, lifetime: 1 }, size: { base: 0.3 }, render: { blend: 'add' } },
  { spawn: { amount: 20, lifetime: 3 }, size: { base: 0.6 }, forces: { gravity: [0, 0.5, 0] }, render: { blend: 'alpha' } }] };
// a later authority's document: emitter 0's only sub-emitter fires on a trigger this build doesn't know
const LATER_HEX = 'cd'.repeat(32);
const LATER = { kind: 'particle-effect', v: 1, name: 'later', emitters: [
  { spawn: { amount: 8, lifetime: 0.5 }, sub: [{ emitter: 1, on: 'trigger' }] }, { spawn: { amount: 8, lifetime: 0.5 }, velocity: { speed: [1, 1] } }] };
// a source and its sub-emitter's target in the other space: the target's first burst is where the source is
const subDoc = (src: string, tgt: string) => ({ kind: 'particle-effect', v: 1, name: `${src} to ${tgt}`, emitters: [
  { space: src, spawn: { amount: 1, lifetime: 9, explosiveness: 1 }, velocity: { speed: [0, 0] }, forces: { gravity: [0, 0, 0] }, sub: [{ emitter: 1, on: 'birth' }] },
  { space: tgt, spawn: { amount: 4, lifetime: 9 }, velocity: { speed: [0, 0] }, forces: { gravity: [0, 0, 0] } }] });
const SUBS: Record<string, any> = { ['e1'.repeat(32)]: subDoc('local', 'world'), ['e2'.repeat(32)]: subDoc('world', 'local') };
const asked: string[] = [];
mock.module(`${base}core.js`, () => ({ THREE, scene }));
mock.module(`${base}base.js`, () => ({ bus }));
mock.module(`${base}world.js`, () => ({ entities, findPart: () => null }));
mock.module(`${base}assets.js`, () => ({ primeFiles: async () => {} }));
mock.module(`${base}net.js`, () => ({ sendRequest: async (verb: string, args: any) => { asked.push(`${verb}:${args?.name}`); return verb === 'effect' && args?.name === `sha256:${HEX}` ? { ok: true, effect: DOC } : verb === 'effect' && args?.name === `sha256:${LATER_HEX}` ? { ok: true, effect: LATER } : verb === 'effect' && SUBS[String(args?.name).slice(7)] ? { ok: true, effect: SUBS[String(args.name).slice(7)] } : { ok: false }; } }));
// the GPU half: one mesh per emitter, counted, with a dispose the host must call
const { makeSim } = await import('../../shared/particle-sim.js');
const built: { name: string; seed: number; em: any; fx?: any }[] = [];
let disposed = 0;
mock.module(`${base}realize/particle-fx.js`, () => ({
  buildEmitter: (em: any, { seed, name }: { seed: number; name: string }) => {
    const mesh = new THREE.Mesh(new THREE.BufferGeometry(), new THREE.MeshBasicMaterial()); mesh.name = name;
    let on = true;
    const sim = makeSim(em, { seed });   // the real sim, so linkSubEmitters drives what the host resolved
    // update as particlefx's: an idle one (a driven target between bursts) returns before it frames or steps
    const fx = { mesh, sim, retune(next: any) { sim.retune(next); }, update() { if (!sim.active && !sim.emitting && sim.liveCount() === 0) return; sim.setFrame(mesh.matrixWorld.elements); sim.step(1 / 60); }, setEmitting(v: boolean) { on = v; sim.setEmitting(v); }, get emitting() { return on; }, dispose() { disposed++; } };
    built.push({ name, seed, em, fx });
    return fx;
  },
}));

const hooks: Function[] = ((globalThis as any)._autoParticleSystems ||= []);
const { _registry: registry, clearEmitters, emitterCount } = await import('../../client/lib/realize/emitters.js');
const settle = async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); };
const comp = async (id: string, data: unknown) => { emit('comp', { id, type: 'particles', data }); await settle(); };
const groups = (root: THREE.Object3D) => root.children.filter((c) => c.userData.emitterOf);

// ---- 1. scale is the emitter's own frame ------------------------------------
console.log('\nscale — the emitter\'s frame, composing with the thing\'s\n');
const candle = new THREE.Group(); candle.position.set(1, 0.98, 2); candle.scale.setScalar(1.1); scene.add(candle);
entities.set('candle', candle);
await comp('candle', { effect: 'fire', at: [0, 0.11, 0], scale: 0.025, params: { size: 0.32, area: 0.03 } });
const flame = groups(candle)[0];
check('the emitter group carries the authored scale', flame?.scale.x === 0.025 && flame.scale.y === 0.025 && flame.scale.z === 0.025);
check('...`at` stays a thing-frame offset, unscaled by it', JSON.stringify(flame?.position.toArray()) === '[0,0.11,0]');
scene.updateMatrixWorld(true);
const ws = new THREE.Vector3(); flame?.getWorldScale(ws);
check('...and the thing\'s own scale composes on top (1.1 × 0.025)', Math.abs(ws.x - 0.0275) < 1e-9, String(ws.x));
const wp = new THREE.Vector3(); flame?.getWorldPosition(wp);
check('...placing it at the wick in world space', wp.distanceTo(new THREE.Vector3(1, 0.98 + 0.11 * 1.1, 2)) < 1e-9);
await comp('candle', { effect: 'fire', at: [0, 0.11, 0] });
check('no scale means scale 1 (an existing value renders exactly as before)', groups(candle)[0]?.scale.x === 1 && groups(candle).length === 1);

// ---- 2. several emitters ----------------------------------------------------
console.log('\nseveral emitters — one document\'s, and a child thing\'s\n');
const hearth = new THREE.Group(); hearth.position.set(5, 0, -2); scene.add(hearth);
entities.set('hearth', hearth);
const hooksBefore = hooks.length, builtBefore = built.length;
await comp('hearth', { effect: `sha256:${HEX}`, at: [0, 0.25, 0], seed: 42 });
check('a stored document is asked for once', asked.filter((a) => a === `effect:sha256:${HEX}`).length === 1, asked.join(', '));
check('...and when it lands, each of its emitters builds, on one group', built.length === builtBefore + 2 && groups(hearth).length === 1
  && groups(hearth)[0].children.length === 2, `${built.length - builtBefore} built`);
const [e0, e1] = built.slice(-2);
check('...each with its own random stream (two emitters, not one drawn twice)', e0.seed !== e1.seed && e0.seed === 42, `${e0.seed} ${e1.seed}`);
check('...each its own modules', e0.em.size.base === 0.3 && e1.em.size.base === 0.6);
check('one per-frame hook for the thing, however many emitters it has', hooks.length === hooksBefore + 1, `${hooks.length} vs ${hooksBefore}`);
// sparks lit and put out on their own: a child thing (parent: the hearth) with its own particles
const sparks = new THREE.Group(); hearth.add(sparks); entities.set('hearth-sparks', sparks);
const hostGroup = groups(hearth)[0];
await comp('hearth-sparks', { effect: 'sparks', at: [0, 0.3, 0], params: { count: 40 } });
check('a child thing\'s emitter hangs off the child', groups(sparks).length === 1 && groups(hearth)[0] === hostGroup);
await comp('hearth-sparks', { effect: 'embers' });
check('replacing it rebuilds only that one', groups(hearth)[0] === hostGroup && groups(sparks).length === 1);
await comp('hearth-sparks', null);
check('putting it out leaves the hearth burning', groups(sparks).length === 0 && groups(hearth)[0] === hostGroup);
const before = built.length;
await comp('hearth', { effect: `sha256:${HEX}`, at: [0, 0.25, 0], seed: 42 });
check('an identical re-author is idempotent (no rebuild, no extra hook)', built.length === before && hooks.length === hooksBefore + 1);
await comp('hearth', { effect: `sha256:${HEX}`, at: [0, 0.25, 0], seed: 42, playing: false });
check('playing off stops spawning without a rebuild', built.length === before && groups(hearth)[0] === hostGroup
  && e0.fx.emitting === false && e1.fx.emitting === false);

// a dragged number goes on in the running effect; another effect, seed or sprite is another one
{ const lit = new THREE.Group(); scene.add(lit); entities.set('lit', lit); await comp('lit', { effect: 'fire' });
  const n = built.length, fx = built.at(-1)!.fx, g = groups(lit)[0];
  for (const params of [{ size: 0.9 }, { size: 0.9, count: 600 }, { size: 0.9, count: 20, area: [1, 2, 1], speed: 3 }]) await comp('lit', { effect: 'fire', scale: 2, params });
  check('other numbers (size, count up and down, area, speed, scale) are taken by the fire that burns', built.length === n && groups(lit)[0] === g && g.scale.x === 2 && fx.sim.amount === 20 && fx.sim.capacity >= 600, `${built.length - n} built`);
  await comp('lit', { effect: 'fire', params: { texture: 'eidoverse/assets/particle_textures/circle_01.png' } }); const sprite = built.length;
  await comp('lit', { effect: 'embers' });
  check('...a sprite or another effect makes a new one', sprite === n + 1 && built.length === n + 2 && groups(lit).length === 1, `${sprite - n} ${built.length - n}`);
  await comp('lit', null); }

// ---- 3. the thing's lifecycle takes its emitter -----------------------------
console.log('\nlifecycle — removal, demotion, promotion, a late joiner\n');
emit('entity', { id: 'hearth', kind: 'demote' });
check('demotion retires the emitter', groups(hearth).length === 0 && !registry.has('hearth'));
const stand = new THREE.Group(); entities.set('hearth', stand);
emit('entity', { id: 'hearth', kind: 'spawn' });
await comp('hearth', { effect: 'fire' });
check('promotion re-announces and rebuilds on the new subtree', groups(stand).length === 1);
emit('entity', { id: 'hearth', kind: 'remove' });
check('removal retires it', groups(stand).length === 0 && !registry.has('hearth'));

// a late joiner: the component folds before the GLB lands
entities.set('lantern', null);
await comp('lantern', { effect: 'magic' });
check('an emitter waits for its thing instead of burning at the world origin', !registry.has('lantern')
  && !scene.children.some((c) => c.userData?.emitterOf === 'lantern'));
const lantern = new THREE.Group(); entities.set('lantern', lantern);
emit('entity', { id: 'lantern', kind: 'spawn' }); await settle();
check('...and attaches when it arrives', groups(lantern).length === 1);
{ const drawn: any[] = []; groups(lantern)[0].traverse((o: any) => { if (o.isMesh) drawn.push(o); });
  check('...and nothing it draws is offered as a shadow caster (casters.js)', drawn.length > 0 && drawn.every((o) => o.userData.emitterOf != null), drawn.length); }

// ---- 4. a target is driven as the author WROTE it, through the host's fetch and store ----------------------------
console.log('\nan unknown trigger leaves its target silent, through the host\n');
const brazier = new THREE.Group(); scene.add(brazier); entities.set('brazier', brazier);
const b0 = built.length;
await comp('brazier', { effect: `sha256:${LATER_HEX}` });
const [src, tgt] = built.slice(b0).map((b) => b.fx.sim);
for (let t = 0; t < 1; t += 1 / 60) { src?.step(1 / 60); tgt?.step(1 / 60); }
check('its source draws and its target, whose only trigger this build doesn\'t know, stays silent (never plays on its own)',
  built.length === b0 + 2 && src.liveCount() > 0 && tgt.liveCount() === 0 && tgt.driven === true, `${built.length - b0} built, ${src?.liveCount()} / ${tgt?.liveCount()} alive`);

// ---- 5. a sub-emitter's target knows where it is, idle or not, whichever space each is in ---------------------------
console.log('\nsub-emitter targets are framed before any emitter steps\n');
for (const [hex, what] of [['e1'.repeat(32), 'local → world'], ['e2'.repeat(32), 'world → local']]) {
  const thing = new THREE.Group(); thing.position.set(10, 2, -5); scene.add(thing); entities.set(`t-${hex}`, thing);
  const b0 = built.length; await comp(`t-${hex}`, { effect: `sha256:${hex}` }); const hook = hooks[hooks.length - 1];
  for (let k = 0; k < 3; k++) hook();
  const tg = built[b0 + 1]; const at = tg ? [0, 1, 2].map((c) => tg.fx.sim.pos[c]) : null;
  const w = at && new THREE.Vector3(...at).applyMatrix4(tg.fx.mesh.matrixWorld);
  check(`${what}: the target's burst starts at its source's place in the world (the thing at [10, 2, -5]), not at the origin or twice over`,
    tg?.fx.sim.liveCount() === 1 && w && w.distanceTo(new THREE.Vector3(10, 2, -5)) < 1e-6, w?.toArray().map((x: number) => +x.toFixed(3)));
}

clearEmitters();
check('world teardown takes every emitter and every hook back', emitterCount() === 0
  && hooks.length === 0 && groups(hearth).length + groups(candle).length + groups(lantern).length === 0, `${emitterCount()} ${hooks.length}`);
check('...disposing what each built', disposed === built.length, `${disposed} disposed of ${built.length} built`);

S.done();
