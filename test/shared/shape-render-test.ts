// shape-render-test — the shape audit's wave 2, render-media-env family (the owner's audit notes and plan, not in this
// repo). Each row is a behaviour the audit changes, through the real door (a scratch world), the pure
// reader that carries it, or the v1 importer's rules (tools/import-v1/shapes.js).
//   usage: BUN_RUNTIME_TRANSPILER_CACHE_PATH=0 bun test/shared/shape-render-test.ts
// @ts-nocheck
import { fileURLToPath } from "node:url";
import "../harness/fixture-ids.ts";   // fixtures seed the ids they read (R 10-17: writers never choose ids)
import fs from 'node:fs';
import { scratchWorld } from '../harness/scratchworld.ts';
import { COMPONENTS, statusOf, pinOf, materialize } from '../../shared/protocol/componentspec.js';
import { lightOf } from '../../shared/components.js';
import { isMeshBag } from '../../shared/components.js';
import * as PE from '../../shared/particle_effects.js';
import { terrainParams } from '../../shared/terrainmath.js';
import { hoursAt, effectiveSky, foldSkyEntry } from '../../shared/forecast.js';
import { translate } from '../../tools/import-v1/translate-v1.js';

let pass = 0, fail = 0;
const check = (name: string, ok: boolean, detail: any = '') => { if (ok) pass++; else fail++; console.log(`${ok ? '✓' : '✗'} ${name}${!ok && detail !== '' ? `  — ${JSON.stringify(detail).slice(0, 300)}` : ''}`); };
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const code = (r: any) => r?.refused?.code ?? (r?.ok ? 'ok' : 'error');
const tryRow = async (name: string, f: () => any) => { try { await f(); } catch (e) { check(`${name} (threw)`, false, String(e?.stack ?? e).slice(0, 300)); } };
const ENGINE = fileURLToPath(new URL('../../', import.meta.url));
const read = (p: string) => fs.readFileSync(ENGINE + p, 'utf8');
// the authority is authority.js and its leaves under authority/ (refactor split, 2026-10-17): a source check reads them all
const readAuthority = () => ['shared/protocol/authority.js', ...fs.readdirSync(ENGINE + 'shared/protocol/authority').filter((f) => f.endsWith('.js')).sort().map((f) => 'shared/protocol/authority/' + f)].map(read).join('\n');
const keys = (o: any) => JSON.stringify(Object.keys(o ?? {}).sort());
const repairMod = async () => await import('../../tools/import-v1/shapes.js');
const v1 = (...rest: any[]) => [{ seq: 0, ts: 1, actor: 'world', verb: 'genesis', args: { v: 2, dialect: 'eidoverse-log', roles: { ann: { role: 'owner' } } } },
  ...rest.map((e, i) => ({ seq: i + 1, ts: i + 2, actor: 'ann', ...e }))];

// ===================================================================== light: +decay, −shadows, day → daytime, on thing
await tryRow('LI', async () => {
  const L = COMPONENTS.light;
  check('LI1 light: on thing; fields kind, color, intensity, range, angle, inner, projector, decay, important, daytime, shadows, size, bakeMode, skyMode, atmosphere, angularDistance (no day)', L.on === 'thing' && keys(L.fields) === keys({ kind: 1, color: 1, intensity: 1, range: 1, angle: 1, inner: 1, projector: 1, decay: 1, important: 1, daytime: 1, shadows: 1, size: 1, bakeMode: 1, skyMode: 1, atmosphere: 1, angularDistance: 1 }), [L.on, Object.keys(L.fields)]);
  check('LI1 …shadows is a bool with no default (absent = no shadows: a new light stores none), its meaning written, and no longer dropped', L.fields.shadows === 'bool' && !('shadows' in (L.defaults ?? {})) && !!L.absentMeans?.shadows && !!L.docs?.shadows && /shadows/.test(L.help ?? '') && !('shadows' in (L.dropped ?? {})), [L.defaults, L.absentMeans?.shadows, L.docs?.shadows, L.dropped]);
  check('LI1 …decay default 2 (inverse square: glTF, Godot), 0..4; daytime dim | full, default dim; what an older value without them meant is written', materialize('light', {}).value.decay === 2 && L.ranges?.decay?.min === 0 && L.ranges?.decay?.max === 4 && JSON.stringify(L.enums?.daytime) === '["dim","full"]' && materialize('light', {}).value.daytime === 'dim' && /1\.7/.test(L.absentMeans?.decay ?? '') && !!L.absentMeans?.daytime, [L.defaults, L.enums, L.absentMeans]);
  const W = scratchWorld('w2r-light').seed({ lamp: { pos: [0, 2, 0] }, porch: { pos: [3, 2, 0] } });
  const C = (id: string) => W.state().entities[id].c;
  let r = W.call('set', { id: 'lamp', component: 'light', value: { color: 0xffffff } });
  check('LI2 a new light stores decay 2 and daytime dim', r.ok && C('lamp').light.decay === 2 && C('lamp').light.daytime === 'dim' && !('shadows' in C('lamp').light) && !('day' in C('lamp').light), [r.refused, C('lamp').light]);
  r = W.call('set', { id: 'porch', component: 'light', value: { day: false } });
  check('LI3 a light written with day is refused: the field is daytime (nothing deployed wrote day; the v1 translator writes daytime)', code(r) === 'schema' && /day is gone: renamed daytime/.test(r.refused?.reason ?? '') && !/taken/.test(r.refused?.reason ?? ''), r.refused);
  r = W.call('set', { id: 'porch', component: 'light', value: { daytime: 'full' } });
  check('LI3 …daytime full is taken', r.ok && C('porch').light.daytime === 'full', [r.refused, C('porch')?.light]);
  r = W.call('set', { id: 'lamp', component: 'light', value: { shadows: true } });
  check('LI4 shadows is stored as written (the rig reads it: the world says which lights cast)', r.ok && C('lamp').light.shadows === true, [r.refused, C('lamp')?.light]);
  r = W.call('set', { id: 'lamp', component: 'light', value: { shadows: 'yes' } });
  check('LI4 …and a non-bool is refused', !r.ok && /shadows/.test(r.refused?.reason ?? ''), [code(r), r.refused]);
  r = W.call('set', { id: 'lamp', component: 'light', value: { bakeMode: 'disabled' } }); const mode = C('lamp').light.bakeMode, sun = W.call('set', { id: 'porch', component: 'light', value: { kind: 'directional', bakeMode: 'disabled' } });
  const stat = W.call('set', { id: 'lamp', component: 'light', value: { bakeMode: 'static' } }), fixed = C('lamp').light.bakeMode, odd = W.call('set', { id: 'lamp', component: 'light', value: { bakeMode: 'baked' } });
  check('LI14 bakeMode is stored as written, on a lamp: Godot\'s three, static among them; another word is refused with the three there are; a sun, in no bake, keeps none', r.ok && mode === 'disabled' && stat.ok && fixed === 'static' && lightOf(C('lamp'))?.bakeMode === 'static' && !odd.ok && /dynamic/.test(JSON.stringify(odd.refused)) && /static/.test(JSON.stringify(odd.refused)) && C('lamp').light.bakeMode === 'static' && sun.ok && !('bakeMode' in C('porch').light), [r.refused, mode, stat.refused, odd.refused, sun.refused, C('porch').light]);
  { // a picture a spotlight shines through is judged as a picture's own src is, and only a spot keeps one
    const set = (value) => W.call('set', { id: 'lamp', component: 'light', value }), src = 'store/images/leaves.png';
    const spot = set({ kind: 'spot', projector: src }), kept = C('lamp').light.projector, bad = ['http://10.0.0.1/x.png', 'javascript:alert(1)', 'store/audio/x.mp3', '../x.png'].map((x) => set({ kind: 'spot', projector: x })), point = set({ kind: 'point', projector: src });
    check('LI15 light.projector takes what a picture may show and refuses the rest at the door; a point light keeps none', spot.ok && kept === src && bad.every((x) => !x.ok && /projector/.test(x.refused.reason)) && point.ok && !('projector' in C('lamp').light), [spot.refused, kept, bad.map((x) => x.refused?.reason ?? 'taken'), point.refused, C('lamp').light]);
  }
  r = W.call('set', { id: '@world', component: 'light', value: {} });
  check('LI5 a light on @world is refused (on: thing)', code(r) === 'thing-only', r.refused);
  check('LI6 the old spelling day: false is read no more (S6): dim, as an absent daytime (components-corpus owns lightOf\'s defaults)', lightOf({ light: { day: false } })?.daytime === 'dim', lightOf({ light: { day: false } }));
  check('LI13 lightOf carries shadows to the rig as the owner wrote it: true casts; absent, false or not a bool does not', lightOf({ light: { shadows: true } })?.shadows === true && lightOf({ light: {} })?.shadows === false && lightOf({ light: { shadows: false } })?.shadows === false && lightOf({ light: { shadows: 'yes' } })?.shadows === false && lightOf({ light: { shadows: 1 } })?.shadows === false, [lightOf({ light: { shadows: true } }), lightOf({ light: { shadows: 'yes' } })]);
  check('LI7 an unknown kind is that light absent (one rule with isMeshBag)', lightOf({ light: { kind: 'area' } }) === null && !isMeshBag({ shape: 'torus' }), lightOf({ light: { kind: 'area' } }));
  check('LI7b …but an unknown daytime drops only daytime: the light is there, at its meaning of absence (dim), with the rest read (PROTOCOL §9.2: a field that says what the component is goes whole; any other unknown member drops the field)', lightOf({ light: { daytime: 'twilight', intensity: 5 } })?.daytime === 'dim' && lightOf({ light: { daytime: 'twilight', intensity: 5 } })?.intensity === 5, lightOf({ light: { daytime: 'twilight', intensity: 5 } }));
  check('LI8 the realizer passes decay and daytime to the rig', /decay: L\.decay/.test(read('client/lib/realize/models.js')) && /L\.daytime/.test(read('client/lib/realize/models.js')), '');
  const { repairComps } = await repairMod();
  const R = repairComps({ light: { kind: 'point', color: 1, intensity: 16, range: 10, shadows: false, important: false, day: false } }).c;
  check('LI9 repair: a stored light keeps its look (decay 1.7), day → daytime, shadows dropped', JSON.stringify(R.light) === JSON.stringify({ kind: 'point', color: 1, intensity: 16, range: 10, important: false, decay: 1.7, daytime: 'full' }), R.light);
  check('LI9 …a second run finds nothing', repairComps(R).set.length === 0, '');
  const Ld = materialize('light', {}).value.intensity, at5 = (I: number, d: number) => I / 5 ** d;
  check('LI11 a new default light (decay 2) is as bright as main\'s default (16 cd, decay 1.7) at half the default range, 5 m: 16 × 5^0.3; every new-light path writes it', Ld === +(16 * (materialize('light', {}).value.range / 2) ** 0.3).toPrecision(4) && Math.abs(at5(Ld, 2) / at5(16, 1.7) - 1) < 1e-3
    && lightOf({ light: { decay: 2 } })?.intensity === Ld && !/intensity: 16/.test(read('client/lib/edit/build.js')) && !/intensity: 16/.test(read('mcpl/tools.ts')), [Ld, at5(Ld, 2), at5(16, 1.7)]);
  const Ro = repairComps({ light: { color: 1 } }).c.light, Rn = repairComps({ light: { color: 1, decay: 2, daytime: 'dim' } });
  check('LI12 an older light (no decay) wrote no intensity and read 16: the repair writes 16 beside decay 1.7; a light with its decay is left at the default', Ro?.intensity === 16 && Ro?.decay === 1.7 && Rn.set.length === 0, [Ro, Rn.set]);
  const t = translate(v1({ verb: 'light', args: { id: 'l1', pos: [0, 2, 0], color: '#ffeedd', intensity: 8, range: 6, day: false } }));
  const tl = t.final.translated.l1?.light;
  check('LI10 translate-v1 writes a v1 light at decay 2, brightened to main\'s at half its range (@24, R 10-28), daytime', tl?.decay === 2 && tl?.intensity === +(8 * 3 ** 0.3).toPrecision(4) && tl?.daytime === 'full' && !('day' in (tl ?? {})) && !t.stats.divergences, [tl, t.stats.divergences]);
});

// ===================================================================== model: its library path as written; the bytes' hash rides beside it
// (R 10-17, binding: "definitely serve path again alongside hash"; review r7 F3/F4, Fable #3)
await tryRow('MD', async () => {
  const A = await import('../../shared/protocol/assetref.js');
  const HEX = 'a'.repeat(64);
  const cat = { get: (n: string) => (n === 'props/ball.glb' ? { label: 'ball', surfaces: [], sha256: HEX } : undefined), list: () => [] };
  const out = A.atWrite('model', 'props/ball.glb', { catalogue: cat });
  check('MD1 the door keeps a model as written: its library path, no rewrite, no note', out.value === 'props/ball.glb' && out.notes.length === 0, out);
  const MC = read('server/modelcatalogue.ts');
  check('MD2 the engine\'s catalogue never turns a path into an address (no address()), and hashes at measure, off the authority (a stream, never readFileSync of the original)', !/\baddress\(name/.test(MC) && !/contentAddressOf/.test(MC) && /createReadStream/.test(MC), '');
  check('MD3 model\'s help says a library path; model-hash is registered: on thing, a sha256:<64 hex>, written by the server', /library path/.test(COMPONENTS.model.help) && !/resolved at write to its content address/.test(COMPONENTS.model.help) && COMPONENTS['model-hash']?.on === 'thing' && COMPONENTS['model-hash']?.type === 'sha256' && COMPONENTS['model-hash']?.writtenBy === 'server', [COMPONENTS.model.help, COMPONENTS['model-hash']]);
  const MCAT = { get: (n: string) => (n === 'props/ball.glb' ? { label: 'ball', size: [1, 1, 1], surfaces: [], sha256: HEX } : n === 'props/odd.glb' ? { label: 'odd', size: [1, 1, 1], surfaces: [] } : undefined), list: () => [] };
  const W = scratchWorld('w2r-mhash', { catalogue: MCAT });
  const C = () => W.state().entities.b?.c ?? {};
  let r = W.call('create', { id: 'b', model: 'props/ball.glb', components: { transform: { pos: [0, 0, 0] } } });
  check('MH1 a create stores the path and the server stamps model-hash sha256:<hex> beside it when its catalogue knows the bytes', r.ok && C().model === 'props/ball.glb' && C()['model-hash'] === `sha256:${HEX}`, [r.refused, C()]);
  r = W.call('set', { id: 'b', component: 'model', value: 'props/odd.glb' });
  check('MH2 a model whose bytes the catalogue can\'t name carries no hash: the old one (other bytes) goes with the old model', r.ok && C().model === 'props/odd.glb' && !('model-hash' in C()), [r.refused, C()]);
  r = W.call('set', { id: 'b', component: 'model', value: 'props/ball.glb' });
  check('MH3 …and is stamped again with a model it can name', r.ok && C()['model-hash'] === `sha256:${HEX}`, [r.refused, C()]);
  r = W.call('set', { id: 'b', component: 'model-hash', value: 'abc' });
  check('MH4 a model-hash that isn\'t sha256:<64 hex> is refused', code(r) === 'shape', r.refused);
  r = W.call('delete', { id: 'b', component: 'model' });
  check('MH5 deleting the model deletes its hash', r.ok && !('model' in C()) && !('model-hash' in C()), [r.refused, C()]);
  const W2 = scratchWorld('w2r-mhash-lab');
  r = W2.call('create', { id: 'c', model: 'crate', components: { transform: { pos: [0, 0, 0] } } });
  check('MH6 a catalogue that hashes nothing (the lab\'s) stamps nothing: the hash is optional', r.ok && W2.state().entities.c.c.model === 'crate' && !('model-hash' in W2.state().entities.c.c), [r.refused, W2.state().entities.c?.c]);
});

// ===================================================================== the readers of a model: a path is its own word; an address stored before
// 10-17 still loads and reads as "thing" (never its hex), with no host-local registry
await tryRow('AD', async () => {
  const E = await import('../../shared/eido.js');
  const H = 'c'.repeat(64), ADDR = `eido:sha256/${H}`, CW = 'eidoverse/assets/models/crate_wood.glb';
  const hx = E.hexOfLibRel;
  check('AD1 an address stored before 10-17 still fetches: /library/<model> takes eido:sha256/<hex> (the colon raw or %3A) and libRelOf\'s spelling',
    hx(`eido:sha256/${H}`) === H && hx(`eido%3Asha256/${H}`) === H && hx(E.libRelOf(ADDR)) === H && hx(`eido:sha256/${H}.glb`) === null && hx('props/crate.glb') === null, [hx(`eido:sha256/${H}`), hx(`eido%3Asha256/${H}`)]);
  check('AD1 …and the learned address→path registry and its x-library-path header are gone (they only recovered the path the door threw away)',
    !('learnModelPath' in E) && !('learnedModelPath' in E) && !/x-library-path/.test(read('server/routes.ts')) && !/x-library-path/.test(read('client/lib/assets.js')) && !/x-library-path|learnModelPath/.test(fs.readdirSync(ENGINE + 'mcpl').filter((f) => /^agent(-[a-z]+)?\.ts$/.test(f)).map((f) => read('mcpl/' + f)).join('\n')), Object.keys(E));
  check('AD2 one word for a model (shared/eido.js modelWord): a path is its file\'s name, a name given wins, an address nobody names is "thing", never its hex',
    E.modelWord(ADDR) === 'thing' && E.modelWord(ADDR, () => H) === 'thing' && E.modelWord(ADDR, () => ADDR) === 'thing' && E.modelWord(CW) === 'crate_wood' && E.modelWord(CW, () => 'Wooden crate') === 'Wooden crate' && E.modelWord('props/ball.glb') === 'ball', [E.modelWord(ADDR), E.modelWord(CW)]);
  const { kindHint } = await import('../../shared/hierarchy.js');
  const { libLabel } = await import('../../shared/editschema.js');
  check('AD3 the shared readers: the Hierarchy\'s kind hint and the inspector\'s lib label (a path by its file, an old address "thing")',
    kindHint({ model: ADDR, c: { model: ADDR } }) === 'thing' && libLabel(ADDR) === 'thing' && kindHint({ model: CW, c: { model: CW } }) === 'crate wood' && libLabel(CW) === 'crate wood', [kindHint({ model: ADDR, c: { model: ADDR } }), libLabel(ADDR), libLabel(CW)]);
  const { defaultLayer } = await import('../../shared/layers.js');
  check('AD3 …and the layer guess knows a VRM by its path', defaultLayer({ model: 'avatars/statue.vrm', c: { model: 'avatars/statue.vrm' } }) === 'people', defaultLayer({ model: 'avatars/statue.vrm', c: { model: 'avatars/statue.vrm' } }));
  const W = scratchWorld('w2r-addr').seed({ box: { model: ADDR, pos: [0, 0, 0] }, cr: { model: CW, pos: [3, 0, 0] } });
  const ids0 = new Set(Object.keys(W.state().entities));
  let r = W.call('create', { from: 'box' });
  const dup = Object.keys(W.state().entities).find((k) => !ids0.has(k));
  check('AD4 a copy of a thing with an old address gets an opaque id, never the hash (create {from}; R 10-17: no word either)', r.ok && /^[a-z2-7]{26}$/.test(dup ?? ''), [r.refused, dup]);
  const ids1 = new Set(Object.keys(W.state().entities));
  r = W.call('create', { from: 'cr' });
  const dup2 = Object.keys(W.state().entities).find((k) => !ids1.has(k));
  check('AD4 …a copy of one with a path too (its name is its label, never its id)', r.ok && /^[a-z2-7]{26}$/.test(dup2 ?? ''), [r.refused, dup2]);
  const ids2 = new Set(Object.keys(W.state().entities));
  r = W.call('create', { model: ADDR, components: { transform: { pos: [6, 0, 0] } } });
  const mk = Object.keys(W.state().entities).find((k) => !ids2.has(k));
  check('AD4 …and so does a create that names an address and no id', r.ok && /^[a-z2-7]{26}$/.test(mk ?? ''), [r.refused, mk]);
  check('AD5 a script\'s api-1 world.create (an older act re-run) still mints from a word (no lookups: a re-run mints the same id)', /isEido\(comps\.model\)/.test(read('shared/protocol/sandbox.js')), '');
  const { ENGINE_CATALOGUE } = await import('../../server/modelcatalogue.ts');
  const cold = ENGINE_CATALOGUE.get(`eido:sha256/${'f'.repeat(64)}`);
  check('AD6 the engine\'s catalogue never labels an address by its hex (a cold entry: "thing")', cold && !/[0-9a-f]{16}/.test(cold.label), cold);
  // the client and agent readers can't run headless here: each is held to the shared word (and not to the value's file name)
  const OLD = /model\??\.split\(['"]\/['"]\)|\(meta\?\.model \?\? meta\?\.kind[^)]*\)\.split|libLabels\.get\(one\.model\) \?\? libLabel|String\(lib \?\? ''\)\.split\('\/'\)|String\(ghost\.lib \?\? ''\)\.split|String\(e?\.?model\)\.split\(["']\/["']\)|String\(rec\.model\)\.split|String\(meta\.model\)\.split|String\(a\.model\)\.split|libLabels\.get\(libPath\) \?\? libPath\.split/;
  const FILES = ['client/lib/edit/build.js', 'client/lib/edit/socketedit.js', 'client/lib/edit/panels.js', 'client/lib/ui/plainwords.js', 'client/lib/debug/perfscope.js', 'client/lib/assets.js', 'mcpl/agent.ts', 'mcpl/agent-senses.ts', 'mcpl/tools.ts', 'shared/hierarchy.js', 'shared/editschema.js'];   // worldquad and the authority minted from a word: R 10-17, they mint nothing readable now
  const stale = FILES.filter((f) => OLD.test(read(f)) || !/modelWord|modelName/.test(read(f)));
  check('AD7 every client and agent reader that names a thing by its model goes through the shared word', stale.length === 0, stale);
  // the sim (shiplist FL1, 10-16): an addressed dynamic thing is stamped, punted, and flies in the authority and in a client's fold
  {
    const { request } = await import('../../shared/protocol/authority.js'); const { LAB_CATALOGUE } = await import('../harness/labmodels.js');
    const { readLog } = await import('../../shared/protocol/fold.js');
    const { openLive } = await import('../harness/labhost.ts');
    const { makeReplica, clientSnapshotOf } = await import('../../shared/protocol/replica.js');
    const { scratch } = await import('../gate/common.ts');
    const CA = `eido:sha256/${'5'.repeat(64)}`;
    const cat = { get: (n: string) => LAB_CATALOGUE.get(n === CA ? 'crate' : n), list: (q: string) => LAB_CATALOGUE.list(q) };
    const dir = `${scratch('w2r-addr-fly')}w/`; fs.mkdirSync(dir, { recursive: true }); let now = 1800000000000;
    const lw = openLive(dir, 'w', { now: () => ++now, catalogue: cat, custodyFile: `${dir}../custody.json`, nameOf: () => null, kindOf: () => 'human' });
    const lc = (a: string, v: string, x: any = {}, st = 100) => { now += st; return request(lw, a, v, x); };
    const LL = () => readLog(fs.readFileSync(dir + 'world.jsonl'));
    lc('rowan', 'create-world', { title: 'fly' });
    lc('rowan', 'set', { id: '@world', component: 'physics-engine', value: { engine: 'eidosim@1.0.0' } });
    lc('rowan', 'create', { id: 'cuball', model: CA, components: { physics: { kind: 'dynamic', who: 'basic' }, transform: { pos: [0, 0, 0], scale: 0.3 } } });
    lc('rowan', 'move', { to: [0, 0, -0.5] });
    const rep = makeReplica(); rep.adopt(JSON.parse(JSON.stringify({ ...clientSnapshotOf(lw), you: 'vic' })));
    const from = LL().length; const pr = lc('rowan', 'punt', { id: 'cuball', power: 6 }); rep.ingest(LL().slice(from), from);
    const flown: string[] = []; for (let t = 0; t < 40; t++) { const b = rep.simAt?.(now + t * 33)?.bodies?.cuball; if (b) flown.push(b.p.join()); }
    const c0 = lw.state().entities.cuball.c;
    check('AD8 a thing with an old address (written as it is) is stamped with its measured shape, punted, and flies in a client\'s fold (guard: the shared sim keys by the stored model)',
      c0.model === CA && Array.isArray(c0.physics?.shape) && pr.ok && new Set(flown).size > 10, [c0.model, c0.physics, pr.refused, new Set(flown).size]);
  }
});

// ===================================================================== particles: an Essential by its name (an address stored before 10-17 still reads), legacy list dropped, on thing
await tryRow('PT', async () => {
  const P = COMPONENTS.particles;
  check('PT1 particles: on thing; its fields are the instance only (the ten first-protocol fields and retired at are gone from the registry)', P.on === 'thing' && keys(P.fields) === keys({ effect: 1, part: 1, seed: 1, playing: 1, scale: 1, params: 1 }) && !P.legacy && typeof P.dropped?.at === 'string', [P.on, Object.keys(P.fields), P.legacy, P.dropped]);
  const fire = PE.essentialAddress?.('fire');
  check('PT2 each Essential has a content address (eido:sha256/<hash of its canonical document>), pinned in code', /^eido:sha256\/[0-9a-f]{64}$/.test(fire ?? '') && PE.ESSENTIAL_NAMES.every((k) => PE.essentialAddress(k) === `eido:sha256/${PE.effectAddress(PE.ESSENTIALS[k]).slice(7)}` && PE.ESSENTIAL_ADDRESSES?.[k] === PE.essentialAddress(k)), [fire, PE.ESSENTIAL_ADDRESSES]);
  check('PT3 an Essential\'s address reads as that Essential (its document, its name)', PE.effectFor(fire) === PE.ESSENTIALS.fire && PE.essentialNameOf?.(fire) === 'fire', '');
  const a = PE.resolveParticles({ effect: 'fire' }, { entityId: 'h' }), b = PE.resolveParticles({ effect: fire }, { entityId: 'h' });
  check('PT3 …and draws the same as the name did (the derived seed too)', a.ok && b.ok && a.seed === b.seed && JSON.stringify(a.emitters) === JSON.stringify(b.emitters) && a.reads === b.reads, [a.seed, b.seed, a.why, b.why]);
  const W = scratchWorld('w2r-particles').seed({ torch: { model: 'crate', pos: [0, 0, 0] } });
  let r = W.call('set', { id: 'torch', component: 'particles', value: { effect: 'fire' } });
  check('PT4 effect: fire is stored as written, by its name (R 10-17: a reference is its name or path; the code that ships the Essential is what resolves it)', r.ok && W.state().entities.torch.c.particles.effect === 'fire', [r.refused, W.state().entities.torch.c.particles]);
  r = W.call('set', { id: 'torch', component: 'particles', value: { effect: 'fire', params: { count: 40 } } });
  { const bad = W.call('set', { id: 'torch', component: 'particles', value: { effect: 'fire', params: { nope: 1 } } });
    check('PT4 …its params are still checked against fire\'s own', r.ok && code(bad) === 'shape' && /fire has no param 'nope'/.test(bad.refused?.reason ?? ''), bad.refused); }
  { const old = W.call('set', { id: 'torch', component: 'particles', value: { preset: 'fire' } });
    check('PT5 the first protocol\'s spelling is still refused at write', code(old) === 'shape' && /preset is the first protocol's spelling/.test(old.refused?.reason ?? ''), old.refused); }
  check('PT6 particles on @world is refused (on: thing)', code(W.call('set', { id: '@world', component: 'particles', value: { effect: 'fire' } })) === 'thing-only');
  const { repairComps } = await repairMod();
  const R = repairComps({ particles: { effect: 'smoke', scale: 2 } }).c;
  check('PT7 repair: a stored Essential name stays its name; a stored document address is left alone', R.particles?.effect === 'smoke' && repairComps({ particles: { effect: 'smoke' } }).set.length === 0 && repairComps({ particles: { effect: `sha256:${'b'.repeat(64)}` } }).set.length === 0, R);
});

// ===================================================================== grass: one spelling, a preset kept by its name (Fable #4), seed/size registered
await tryRow('GR', async () => {
  const G = COMPONENTS.grass;
  check('GR1 grass\'s fields are the flora spelling (no bladeHeight, spacing, perCell, colorTip); preset is stored as written; seed, size and strokes registered', ['bladeHeight', 'spacing', 'perCell', 'colorTip'].every((k) => !(k in G.fields)) && G.fields.preset === 'string' && !('preset' in (G.dropped ?? {})) && G.fields.seed === 'int' && G.fields.size === 'number' && G.fields.strokes === 'array', Object.keys(G.fields));
  const FA = await import('../../shared/flora_args.js');
  const P = await import('../../shared/flora-presets.js');
  { const { doc: _d, ...defs } = JSON.parse(read('defs/flora/_presets.json'));
    check('GR2 the presets the door checks a name against are the defs file\'s (shared/flora-presets.js = defs/flora/_presets.json)', JSON.stringify(P.FLORA_PRESETS) === JSON.stringify(defs), Object.keys(defs).filter((k) => !(k in P.FLORA_PRESETS))); }
  const W = scratchWorld('w2r-grass');
  let r = W.call('set', { id: '@world', component: 'grass', value: { preset: 'mojave', width: 40, depth: 30, seed: 5 } });
  const g = W.state().entities['@world'].c.grass;
  check('GR3 a preset is kept by its name at write (expanding later is cheap; un-expanding is impossible)', r.ok && JSON.stringify(g) === JSON.stringify({ preset: 'mojave', width: 40, depth: 30, seed: 5 }), [r.refused, g]);
  check('GR3 …and the reader composes its strokes from the name', JSON.stringify(FA.presetStrokes(g, P.FLORA_PRESETS)).length > 2 && FA.presetStrokes(g, P.FLORA_PRESETS)[0].species === 'galleta_dry', '');
  const S = FA.presetStrokes(g, P.FLORA_PRESETS);
  check('GR4 the reader draws stored strokes as they are', JSON.stringify(FA.presetStrokes({ width: 40, depth: 30, strokes: S })) === JSON.stringify(S), '');
  r = W.call('set', { id: '@world', component: 'grass', value: { width: 20, depth: 20, bladeHeight: 0.5, spacing: 0.26, perCell: 4, color: 0x557733 } });
  const g2 = W.state().entities['@world'].c.grass;
  check('GR5 the old makeGrass knobs are taken and stored in the flora spelling (the reader\'s own mapping, once)', r.ok && JSON.stringify(g2) === JSON.stringify(FA.mapGrassArgs({ width: 20, depth: 20, bladeHeight: 0.5, spacing: 0.26, perCell: 4, color: 0x557733 })), [r.refused, g2]);
  r = W.call('set', { id: '@world', component: 'grass', value: { species: 'grass', width: 10, depth: 10, seed: 3, size: 12 } });
  check('GR6 seed and size are taken (the reader honours both)', r.ok, r.refused);
  { const tundra = W.call('set', { id: '@world', component: 'grass', value: { preset: 'tundra' } });
    check('GR6 …an unknown preset is refused at write (it would throw in every reader)', code(tundra) === 'shape' && /unknown preset 'tundra'/.test(tundra.refused?.reason ?? ''), tundra.refused); }
  const { repairWorld } = await repairMod();
  const R1 = repairWorld({ grass: { preset: 'mojave', width: 40, depth: 30, seed: 5 } }).c.grass;
  const R2 = repairWorld({ grass: { width: 20, bladeHeight: 0.5, color: 0x557733 } }).c.grass;
  check('GR7 repair: a stored preset is kept by its name, stored makeGrass knobs mapped', JSON.stringify(R1) === JSON.stringify({ preset: 'mojave', width: 40, depth: 30, seed: 5 }) && JSON.stringify(R2) === JSON.stringify(FA.mapGrassArgs({ width: 20, bladeHeight: 0.5, color: 0x557733 })), [R1, R2]);
});

// ===================================================================== picture: −part −flip (to material)
await tryRow('PI', () => {
  const P = COMPONENTS.picture;
  check('PI1 picture is {src, width, description, lit}', keys(P.fields) === keys({ src: 1, width: 1, description: 1, lit: 1 }) && !('flip' in (P.defaults ?? {})), [Object.keys(P.fields), P.defaults]);
  const W = scratchWorld('w2r-picture').seed({ frame: { model: 'crate', pos: [0, 0, 0] } });
  const r = W.call('set', { id: 'frame', component: 'picture', value: { src: 'store/images/0123456789abcdef.png', part: 'canvas' } });
  check('PI2 part (and flip) are refused, saying an image on a model\'s node is material\'s', code(r) === 'schema' && /material/.test(`${r.refused?.reason} ${r.refused?.fix}`), r.refused);
  check('PI2 …material is a trial component now (R 10-27), and the fix names it', statusOf('material') === 'trial' && /material.*\{node, texture\}/.test(`${r.refused?.reason} ${r.refused?.fix}`) && !/reserved/.test(`${r.refused?.reason} ${r.refused?.fix}`), r.refused);
});

// ===================================================================== description: the describing text on a picture and a sound (R 10-27)
await tryRow('DS', async () => {
  const Pi = await import('../../shared/picture.js'), So = await import('../../shared/sound.js');
  check('DS1 sound stores description, never alt', 'description' in COMPONENTS.sound.fields && !('alt' in COMPONENTS.sound.fields) && COMPONENTS.sound.ranges?.description?.maxLen === 200, Object.keys(COMPONENTS.sound.fields));
  check('DS1 …neither help names alt', !/\balt\b/i.test(COMPONENTS.picture.help + COMPONENTS.sound.help + JSON.stringify(COMPONENTS.picture.docs) + JSON.stringify(COMPONENTS.sound.docs)), [COMPONENTS.picture.help, COMPONENTS.sound.help]);
  const np = Pi.normalizePicture({ src: 'store/images/0123456789abcdef.png', description: 'the hearth at dusk' }), ns = So.normalizeSound({ src: 'store/audio/0123456789abcdef.ogg', description: 'rain', t0: 1 });
  check('DS2 normalize keeps description', np.ok && np.picture.description === 'the hearth at dusk' && ns.ok && ns.sound.description === 'rain' && !np.notes.length && !ns.notes.length, [np, ns]);
  check('DS2 …look reads it', /«the hearth at dusk»/.test(Pi.describePicture(np.picture)) && /«rain»/.test(So.describeSound(ns.sound)), [Pi.describePicture(np.picture), So.describeSound(ns.sound)]);
  const oldP = Pi.normalizePicture({ src: 'store/images/0123456789abcdef.png', alt: 'x', look: 'y' });
  check('DS3 no live read alias: a bag\'s alt or look is not read', oldP.ok && !('description' in oldP.picture) && !/«/.test(Pi.describePicture({ src: 'store/images/a.png', alt: 'x' }) + So.describeSound({ src: 'store/audio/a.ogg', alt: 'x' })), oldP);
  const W = scratchWorld('ds-door').seed({ frame: { pos: [0, 0, 0] }, radio: { pos: [1, 0, 0] } });
  const r1 = W.call('set', { id: 'frame', component: 'picture', value: { src: 'store/images/0123456789abcdef.png', description: 'a print' } });
  const r2 = W.call('set', { id: 'radio', component: 'sound', value: { src: 'store/audio/0123456789abcdef.ogg', alt: 'rain' } });
  check('DS4 the door takes description and refuses alt', r1.ok && W.state().entities.frame.c.picture.description === 'a print' && code(r2) === 'schema', [r1.refused, r2.refused]);
  { // an over-long stored description is clipped on read, as main did (a world written before the cap still shows); a write refuses it
    const long = 'é'.repeat(250), lp = { src: 'store/images/0123456789abcdef.png', description: long }, ls = { src: 'store/audio/0123456789abcdef.ogg', description: long, t0: 1 };
    const wp = Pi.normalizePicture(lp), ws = So.normalizeSound(ls), rp = Pi.normalizePicture(lp, { clip: true }), rs = So.normalizeSound(ls, { clip: true });
    check('DS7 an over-long description: a write refuses it, a read clips it to the cap with a note', !wp.ok && !ws.ok && rp.ok && rp.picture.description === 'é'.repeat(Pi.PICTURE_DESCRIPTION_MAX) && rs.ok && rs.sound.description === 'é'.repeat(So.SOUND_DESCRIPTION_MAX) && rp.notes.some((n) => /clipped/.test(n)) && rs.notes.some((n) => /clipped/.test(n)), [wp, rp.ok && rp.notes, rs.ok && rs.notes]);
    const src = (f) => read(`client/lib/realize/${f}`);
    check('DS7 …the realizers read a stored bag that way, so it isn\'t torn down', /function applyFrom[\s\S]{0,200}normalizePicture\(data, \{ clip: true \}\)/.test(src('pictures.js')) && /function applyFrom[\s\S]{0,200}normalizeSound\(data, \{ clip: true \}\)/.test(src('sounds.js'))); }
  const { renameFields } = await import('../../tools/import-v1/shapes.js');
  const rp = renameFields('picture', { src: 'store/images/a.png', alt: 'a print' }), rs = renameFields('sound', { src: 'store/audio/a.ogg', alt: 'rain', description: 'kept' }), rl = renameFields('picture', { src: 'store/images/a.png', look: 'older' });
  check('DS5 repair: a stored alt (or the look before it) is description (one time); description already there wins', rp.value.description === 'a print' && !('alt' in rp.value) && rs.value.description === 'kept' && !('alt' in rs.value) && rl.value.description === 'older' && !('look' in rl.value), [rp, rs, rl]);
  const src = ['shared/descriptors.js', 'shared/editschema.js', 'shared/components.js', 'client/lib/realize/pictures.js', 'client/lib/realize/sounds.js'].map(read).join('\n');
  check('DS6 alt leaves the editors (descriptors, editschema, components, the picture and sound realizers)', !/['"]alt['"]|\.alt\b|\balt:|ALT_/.test(src), (src.match(/.{0,40}(['"]alt['"]|\.alt\b|\balt:|ALT_).{0,40}/g) ?? []).slice(0, 5));
});

// ===================================================================== material: an image on a named node of a model (R 10-27)
await tryRow('MA', async () => {
  const M = COMPONENTS.material;
  check('MA1 material: trial, on thing, {node, texture, description?, lit?}, node and texture required, lit scene | self', statusOf('material') === 'trial' && M.on === 'thing' && keys(M.fields) === keys({ node: 1, texture: 1, description: 1, lit: 1 }) && keys(M.required) === keys({ 0: 1, 1: 1 }) && M.required.includes('node') && M.required.includes('texture') && JSON.stringify(M.enums?.lit) === '["scene","self"]' && M.ranges?.description?.maxLen === 200, [M.status, M.fields, M.required]);
  const W = scratchWorld('ma-door').seed({ tv: { model: 'crate', pos: [0, 0, 0] } });
  const r1 = W.call('set', { id: 'tv', component: 'material', value: { node: 'screen', texture: 'store/images/0123456789abcdef.png', description: 'static', lit: 'self' } });
  check('MA2 the door takes a material on a node', r1.ok && W.state().entities.tv.c.material?.node === 'screen' && W.state().entities.tv.c.material?.description === 'static', r1.refused);
  const r2 = W.call('set', { id: 'tv', component: 'material', value: { node: 'screen', texture: 'http://example.com/x.png' } });
  const r3 = W.call('set', { id: 'tv', component: 'material', value: { texture: 'store/images/0123456789abcdef.png' } });
  check('MA2 …refuses a texture nobody may fetch (the picture rule) and a missing node', code(r2) === 'shape' && /texture/.test(r2.refused?.reason ?? '') && code(r3) === 'schema' && /material needs node/.test(r3.refused?.reason ?? ''), [r2.refused, r3.refused]);
  const Ma = await import('../../shared/material.js'), { saysOf } = await import('../../shared/says.js');
  check('MA3 look reads it: what the author said, on which node', Ma.describeMaterial({ node: 'screen', texture: 'store/images/a.png', description: 'static' }) === 'an image on its screen: «static»' && saysOf({ material: { node: 'screen', texture: 'store/images/a.png' } }).includes('an image on its screen (a.png)'), saysOf({ material: { node: 'screen', texture: 'store/images/a.png' } }));
  const host = read('client/lib/realize/material.js');
  check('MA4 the client wears it: imported by main, a prepared clone per mesh of the node, the original put back on removal', /import '\.\/lib\/realize\/material\.js'/.test(read('client/main.js')) && /original\.clone\(\)/.test(host) && /prepareMaterial\(clone/.test(host) && /mesh\.material = original/.test(host) && /findPart\(root, m\.node\)/.test(host), '');
});

// ===================================================================== Create ▸ Picture: a non-technical way in (R 10-27)
await tryRow('CP', () => {
  const menu = read('client/lib/edit/layout.js'), build = read('client/lib/edit/build.js');
  check('CP1 the Create menu offers Picture, which picks an image and places it', /label: 'Picture…', run: \(\) => createPictureAtLook\(\)/.test(menu) && /export async function createPictureAtLook\(/.test(build), '');
  check('CP2 …and placing it creates a thing with a picture {src, width} (its height follows the image)', /pictureOf\(ghost\.lib\)[^\n]*components: \{ picture: \{ src: pictureOf\(ghost\.lib\), width:/.test(build), '');
});

// ===================================================================== the translator: main's media in today's shapes (R 10-27; audit B1, B2)
await tryRow('TR', async () => {
  const spawn = (id: string, lib: string) => ({ verb: 'spawn', args: { id, lib, pos: [0, 0, 0] } });
  const comp = (id: string, type: string, data: any) => ({ verb: 'comp', args: { id, type, data } });
  const t = translate(v1(spawn('radio', 'props/radio.glb'), comp('radio', 'sound', { src: 'eidoverse/assets/a.ogg', look: 'rain on the awning' })));
  const r = t.final.translated.radio;
  check('TR1 (B1) main\'s sound look is description, not lost to imported:sound', r?.sound?.description === 'rain on the awning' && !('imported:sound' in (r ?? {})) && !t.stats.divergences, [r, t.stats.divergences]);
  const t2 = translate(v1(spawn('tv', 'props/tv.glb'), comp('tv', 'picture', { src: 'eidoverse/assets/p.png', part: 'screen', look: 'static', lit: 'self', flip: false }),
    spawn('frame', 'props/frame.glb'), comp('frame', 'picture', { src: 'eidoverse/assets/q.png', part: 'canvas', flip: true })));
  const tv = t2.final.translated.tv, fr = t2.final.translated.frame;
  check('TR2 (B2) main\'s picture on a part is a material on that node (look → description), never a floating quad', !('picture' in (tv ?? {})) && keys(tv?.material) === keys({ node: 1, texture: 1, lit: 1, description: 1 }) && tv.material.node === 'screen' && tv.material.texture === 'eidoverse/assets/p.png' && tv.material.lit === 'self' && tv.material.description === 'static' && !('imported:picture' in (tv ?? {})) && !t2.stats.divergences, [tv, t2.stats.divergences]);
  check('TR3 a flip the material can\'t say is carried (imported:material) and listed with its reason, never dropped', !('picture' in (fr ?? {})) && fr?.material?.node === 'canvas' && fr?.['imported:material']?.flip === true && (t2.stats.unmapped ?? []).some((u: any) => u.component === 'picture' && u.id === 'frame' && u.fields.includes('flip') && /material/.test(u.why ?? '')) && (t2.stats.mapped ?? []).some((m: any) => m.component === 'picture' && m.id === 'tv'), [fr, t2.stats.unmapped, t2.stats.mapped]);
});

// ===================================================================== captions: the current cue only
await tryRow('CA', () => {
  const C = COMPONENTS.captions;
  check('CA1 captions stores {session, n, gen, title?, line}: no window, no mediaTime', keys(C.fields) === keys({ session: 1, n: 1, gen: 1, title: 1, line: 1 }), Object.keys(C.fields));
});

// ===================================================================== sky: its 18 fields, radians, stamped fields refused, defaults in the registry
await tryRow('SK', async () => {
  const K = COMPONENTS.sky;
  const want = ['hours', 'rate', 'ts', 'tz', 'clouds', 'weather', 'weatherK', 'transition', 'azimuth', 'ambient', 'sun', 'fill', 'forecast', 'override', 'color', 'system', 'colors', 'audio'];   // color: a flat colour or a gradient (12-23; the old gradient is read as one); system, colors, audio: main's (10-28); exposure, fog → environment (12-07)
  check('SK1 sky has 18 fields (color, system, colors, audio joined; sun and fill kept, as main stored them (R 10-30); clock, dormantRated, world cut; weatherSeconds → transition; exposure and fog moved to environment)', keys(K.fields) === keys(Object.fromEntries(want.map((k) => [k, 1]))), Object.keys(K.fields));
  check('SK1 …azimuth in radians (default π), defaults and enums in the registry, units written', K.units?.azimuth === 'rad' && K.defaults?.azimuth === Math.PI && K.defaults?.hours === 12 && K.defaults?.clouds === 'cumulus' && K.enums?.weather?.includes('storm') && K.enums?.clouds?.includes('cirrus') && K.units?.ts === 'ms' && K.units?.transition === 's', [K.units, K.defaults]);
  {
    const { gradientReader, skyBrightness, hexOf } = await import('../../shared/gradient.js'), A = 0xff7ab8, B = 0x4a2a8a, C = 0x12c2a0;
    const at = (g: any, x: number) => hexOf(gradientReader(g)(x)).toString(16), two = (o: any) => ({ stops: [{ at: 0, color: A }, { at: 1, color: B }], ...o });
    const cases: [string, any, number, string][] = [['a flat colour is one colour', A, 0.7, 'ff7ab8'], ['the ends hold', { stops: [{ at: 0.4, color: A }, { at: 0.6, color: B }] }, 0.1, 'ff7ab8'], ['…both', { stops: [{ at: 0.4, color: A }, { at: 0.6, color: B }] }, 0.9, '4a2a8a'],
      ['two stops at one place are a hard edge: from it on, the later written', { stops: [{ at: 0, color: A }, { at: 0.5, color: B }, { at: 0.5, color: C }] }, 0.5, '12c2a0'], ['…just under it, the earlier', { stops: [{ at: 0, color: B }, { at: 0.5, color: B }, { at: 0.5, color: C }] }, 0.499, '4a2a8a'],
      ['step holds a colour to the next', two({ blend: 'step' }), 0.99, 'ff7ab8'], ['srgb mixes the numbers as written', two({ space: 'srgb' }), 0.5, 'a452a1'], ['smooth eases', two({ space: 'srgb', blend: 'smooth' }), 0.25, 'e36eb1'], ['stops written out of order are read in order', { stops: [{ at: 1, color: B }, { at: 0, color: A }], space: 'srgb' }, 0.5, 'a452a1'],
      ['grey between black and white is even to the eye in oklab', { stops: [{ at: 0, color: 0 }, { at: 1, color: 0xffffff }] }, 0.5, '636363']];
    const off = cases.filter(([, g, x, want]) => at(g, x) !== want).map(([n, g, x, want]) => `${n}: ${at(g, x)}, not ${want}`);
    check('SK3 a sky colour is read as its docs say: ends hold, hard edges, step, smooth, and each mixing space', !off.length, off);
    check('SK3 …and it is as picked with the sun 10° up or more, a twentieth from 8° under the horizon, and never brighter on the way down', skyBrightness(10) === 1 && skyBrightness(62) === 1 && skyBrightness(-8) === 0.05 && skyBrightness(-60) === 0.05 && Array.from({ length: 40 }, (_, i) => skyBrightness(15 - i)).every((v, i, a) => !i || v <= a[i - 1]), skyBrightness(0));
  }
  const W = scratchWorld('w2r-sky');
  let r = W.call('set', { id: '@world', component: 'sky', value: { hours: 9, ts: 5 } });
  check('SK2 a stamped field (ts) is refused from a writer', code(r) === 'stamped' || code(r) === 'derived', r.refused);
  r = W.call('set', { id: '@world', component: 'sky', value: { hours: 9, override: { state: 'rain', ts: 1 } } });
  check('SK2 …override too (the weather act stamps it)', code(r) === 'stamped' || code(r) === 'derived', r.refused);
  r = W.call('set', { id: '@world', component: 'sky', value: { hours: 9, forecast: { seed: 1, states: ['rain'], epoch: 3 } } });
  check('SK2 …and a forecast\'s epoch', code(r) === 'stamped' || code(r) === 'derived', r.refused);
  const old = [W.call('sky', { hours: 8, clock: 'real', tz: 'Europe/Paris' }), W.call('sky', { hours: 8, tz: 'Europe/Paris', weatherSeconds: 12 })];
  r = W.call('sky', { hours: 8, tz: 'Europe/Paris', transition: 12 });
  const s = W.state().entities['@world'].c.sky;
  check('SK3 the sky act refuses the old spellings (unknown-arg), the fix naming today\'s: clock → tz, weatherSeconds → transition; today\'s are stored as sent', code(old[0]) === 'unknown-arg' && /tz/.test(old[0].refused?.fix ?? '') && code(old[1]) === 'unknown-arg' && /transition/.test(old[1].refused?.fix ?? '')
    && r.ok && s.tz === 'Europe/Paris' && !('clock' in s) && !('dormantRated' in s) && s.transition === 12 && !('weatherSeconds' in s) && s.hours === 8, [old.map((x) => x.refused), r.refused, s]);
  const fw = [W.call('sky', { hours: 8, forecast: { seed: 1, states: ['rain'], dwellSec: [600, 900] } }), W.call('weather', { forecast: { seed: 1, states: ['rain'], transitionSec: 40 } }),
    W.call('set', { id: '@world', component: 'sky', value: { hours: 9, forecast: { seed: 1, states: ['rain'], dwellSec: [600, 900] } } })];
  check('SK3b …and a forecast\'s old field names (sky, weather, set): refused (schema), naming dwell / transition; nothing stored', fw.every((x) => code(x) === 'schema')
    && fw[0].refused?.didYouMean?.[0] === 'dwell' && fw[1].refused?.didYouMean?.[0] === 'transition' && fw[2].refused?.didYouMean?.[0] === 'dwell'
    && JSON.stringify(W.state().entities['@world'].c.sky) === JSON.stringify(s), fw.map((x) => x.refused ?? x.ok));
  check('SK3 …tz present means the wall clock governs', Math.abs(hoursAt({ tz: 'UTC', hours: 3, rate: 0, ts: 0 }, Date.UTC(2026, 0, 1, 15, 30)) - 15.5) < 1e-9, hoursAt({ tz: 'UTC', hours: 3, rate: 0, ts: 0 }, Date.UTC(2026, 0, 1, 15, 30)));
  check('SK4 the sky reader turns the sun by azimuth in radians', /sunPlace\(hours, a\.azimuth\)/.test(read('client/lib/sky/sky.js')) && /azimuth \?\? Math\.PI/.test(read('client/lib/sky/sky.js')) && !/degToRad\(a\.azimuth/.test(read('client/lib/sky/sky.js')), '');
  check('SK5 a forecast reads dwell and transition', effectiveSky({ forecast: { seed: 1, states: ['rain', 'clear'], dwell: [600, 600], transition: 20, epoch: 1 } }, 2).seconds === 20, effectiveSky({ forecast: { seed: 1, states: ['rain', 'clear'], dwell: [600, 600], transition: 20, epoch: 1 } }, 2));
  const { repairWorld } = await repairMod();
  const R = repairWorld({ sky: { clock: 'real', tz: 'America/Los_Angeles', dormantRated: { hours: 7, rate: 2, ts: 100 }, ts: 500, azimuth: 90, weatherSeconds: 20, sun: 1.3, fill: 0.7, world: 'earth', forecast: { seed: 2, states: ['rain'], dwellSec: [600, 900], transitionSec: 40, epoch: 9 } } }).c.sky;
  check('SK6 repair: clock real + dormantRated → tz with hours/rate/ts the parked clock; azimuth ×π/180; weatherSeconds → transition; forecast dwell/transition; world dropped; sun and fill kept', R && R.tz === 'America/Los_Angeles' && R.hours === 7 && R.rate === 2 && R.ts === 100 && Math.abs(R.azimuth - Math.PI / 2) < 1e-12 && R.transition === 20 && keys(R.forecast) === keys({ seed: 2, states: ['rain'], dwell: [600, 900], transition: 40, epoch: 9 }) && JSON.stringify(R.forecast.dwell) === '[600,900]' && R.forecast.transition === 40 && ['clock', 'dormantRated', 'world', 'weatherSeconds'].every((k) => !(k in R)) && R.sun === 1.3 && R.fill === 0.7, R);
  const Rm = repairWorld({ sky: { hours: 9, exposure: 0.85, fog: 0.6 } }).c, Rd = repairWorld({ sky: { hours: 9, exposure: 1, fog: 1 } }).c;
  check('SK6 …main\'s sky.exposure and sky.fog move to environment once, at translation (fog × 0.018: a density per metre); at main\'s default (1) nothing is written; the sky keeps neither',
    same(Rm.environment, { tonemapExposure: 0.85, fogDensity: 0.0108 }) && !('exposure' in Rm.sky) && !('fog' in Rm.sky) && Rd.environment === undefined && !('exposure' in Rd.sky) && !('fog' in Rd.sky), [Rm, Rd]);
  const R2 = repairWorld({ sky: { tz: 'Europe/Paris', hours: 4, ts: 1 } }).c.sky;
  check('SK6 …a tz with no clock is today\'s spelling: kept (it governs; no stored sky held the pre-#65 tz-without-clock)', R2 && R2.tz === 'Europe/Paris' && R2.hours === 4, R2);
  const Wa = scratchWorld('w2r-sky-audio'); const sa = () => Wa.state().entities['@world'].c.sky;
  const a1 = Wa.call('set', { id: '@world', component: 'sky', value: { hours: 9, audio: true } }), a1v = sa()?.audio, a2 = Wa.call('sky', { audio: false }), a3 = Wa.call('set', { id: '@world', component: 'sky', value: { hours: 9, audio: 'yes' } });
  check('SK7 sky.audio (main\'s weather sounds) is a bool: set and the sky act store it, a non-bool is refused, absent means off, and the client reads it', a1.ok && a1v === true && a2.ok && sa()?.audio === false && code(a3) === 'shape'
    && K.fields.audio === 'bool' && /off/.test(K.absentMeans?.audio ?? '') && !!K.docs?.audio && /Boolean\(a\.audio\)/.test(read('client/lib/sky/sky.js')), [a1.refused, a1v, a2.refused, sa(), a3.refused]);
});

// ===================================================================== environment: the world's look (Godot's Environment), split from sky (12-07)
await tryRow('EN', async () => {
  const K = COMPONENTS.environment;
  const live = ['tonemapMode', 'tonemapExposure', 'fogDensity', 'fogLightColor', 'fogHeight', 'fogHeightDensity', 'ambientLightColor', 'ambientLightEnergy', 'ambientLightSkyContribution',
    'glowEnabled', 'glowIntensity', 'glowStrength', 'glowBloom', 'glowBlendMode', 'glowHdrThreshold', 'glowHdrScale', 'glowHdrLuminanceCap',
    'autoExposureEnabled', 'autoExposureScale', 'autoExposureSpeed', 'autoExposureMinLuma', 'autoExposureMaxLuma',
    'ssaoEnabled', 'ssaoRadius', 'ssaoIntensity', 'ssaoPower', 'ssilEnabled', 'ssilRadius', 'ssilIntensity', 'ssilNormalRejection',
    'ssrEnabled', 'adjustmentEnabled', 'adjustmentBrightness', 'adjustmentContrast', 'adjustmentSaturation'];
  check('EN1 environment is on @world, its thirty-five live fields (Godot\'s names camelCased), no defaults (absent = as before, so nothing is written into a stored value), each absence said',
    K?.on === 'world' && keys(K.fields) === keys(Object.fromEntries(live.map((k) => [k, 1]))) && !K.defaults && live.every((k) => !!K.absentMeans?.[k] && !!K.docs?.[k]), [K?.on, K && Object.keys(K.fields), K?.defaults]);
  check('EN1 …the slots the tone curve\'s white and Godot\'s other SSAO dials will use are reserved names (refused until a reader lands); tonemapMode and ssaoIntensity are no longer reserved',
    ['tonemapWhite', 'ssaoDetail', 'ssaoHorizon', 'ssaoSharpness', 'ssaoLightAffect', 'ssaoAoChannelAffect'].every((k) => K.reservedFields?.includes(k)) && !K.reservedFields?.includes('tonemapMode') && !K.reservedFields?.includes('ssaoIntensity'), K.reservedFields);
  const W = scratchWorld('w2r-environment'); const e = () => W.state().entities['@world'].c.environment;
  const r1 = W.call('set', { id: '@world', component: 'environment', value: { tonemapExposure: 1.4, fogDensity: 0.03 } });
  check('EN2 a world with no sky takes an environment, stored exactly as sent (no defaults written in)', r1.ok && same(e(), { tonemapExposure: 1.4, fogDensity: 0.03 }) && W.state().entities['@world'].c.sky === undefined, [r1.refused, e()]);
  const r2 = W.call('set', { id: '@world', component: 'environment', value: { ambientLightColor: 0x7c95bc, ambientLightSkyContribution: 0.25 }, merge: true });
  check('EN2 …a merge changes only the fields it sends', r2.ok && same(e(), { tonemapExposure: 1.4, fogDensity: 0.03, ambientLightColor: 0x7c95bc, ambientLightSkyContribution: 0.25 }), [r2.refused, e()]);
  const before = JSON.stringify(e());
  const bad = ([['exposure above 16', { tonemapExposure: 17 }, 'bounds'], ['fog below 0', { fogDensity: -0.1 }, 'bounds'], ['fog above 1', { fogDensity: 2 }, 'bounds'], ['a fog layer above 16', { fogHeightDensity: 17 }, 'bounds'], ['a fog colour as [r, g, b]', { fogLightColor: [1, 0, 0] }, 'shape'],
    ['a colour above 0xffffff', { ambientLightColor: 0x1000000 }, 'bounds'], ['a colour as [r, g, b]', { ambientLightColor: [0.1, 0.2, 0.3] }, 'shape'],
    ['energy above 16', { ambientLightEnergy: 17 }, 'bounds'], ['share above 1', { ambientLightSkyContribution: 1.5 }, 'bounds'], ['share a string', { ambientLightSkyContribution: '1' }, 'shape'],
    ['a reserved name (the tone curve\'s white)', { tonemapWhite: 6 }, 'reserved'], ['an unknown name', { exposure: 1 }, 'schema']] as const)
    .map(([what, v, want]) => { const r = W.call('set', { id: '@world', component: 'environment', value: v }); return { what, want, got: code(r) }; });
  check('EN3 a bad value is refused at the door (bounds out of range, shape wrong type, reserved, unknown), and nothing stored', bad.every((b) => b.got === b.want) && JSON.stringify(e()) === before, bad.filter((b) => b.got !== b.want));
  const ws = W.call('set', { id: '@world', component: 'sky', value: { hours: 9, exposure: 1.2 } }), wf = W.call('set', { id: '@world', component: 'sky', value: { hours: 9, fog: 2 } }), wv = W.call('sky', { hours: 9, exposure: 1.2 });
  check('EN4 a write of sky.exposure or sky.fog is refused, saying where it went (environment), by set and by the sky act',
    code(ws) === 'schema' && ws.refused?.didYouMean?.[0] === 'environment' && /tonemapExposure/.test(ws.refused?.fix ?? '') && code(wf) === 'schema' && /fogDensity/.test(wf.refused?.fix ?? '')
    && code(wv) === 'unknown-arg' && /environment\.tonemapExposure/.test(wv.refused?.fix ?? ''), [ws.refused, wf.refused, wv.refused]);
  // a sky stored before the move carries the old defaults (exposure 1, fog 1): a weather change or a merge onto it is not
  // refused for them, and they do not ride forward (at 1 and 1 they are absent's look)
  const Wo = scratchWorld('w2r-environment-old'); Wo.call('sky', { hours: 9, clouds: 'stratus' });
  const sk = () => Wo.state().entities['@world'].c.sky; Object.assign(sk(), { exposure: 1, fog: 1 });
  const ow = Wo.call('weather', { weather: 'rain' }), afterW = { ...sk() };
  Object.assign(sk(), { exposure: 1, fog: 1 });
  const om = Wo.call('set', { id: '@world', component: 'sky', value: { ambient: 0.5 }, merge: true }), afterM = { ...sk() };
  check('EN5 a sky stored with the old exposure and fog: a weather change and a merge onto it are taken, and the old fields go (not carried into the new value)',
    ow.ok && afterW.weather === 'rain' && !('exposure' in afterW) && !('fog' in afterW) && om.ok && afterM.ambient === 0.5 && afterM.clouds === 'stratus' && !('exposure' in afterM) && !('fog' in afterM), [ow.refused, afterW, om.refused, afterM]);
  // …and with a look of their own (production's liminal-thoughts: exposure 1, fog 0.444) that look moves to environment in the same
  // change, whoever writes the sky; a value environment sets stays, one sent in the same batch too (undo, and a script's write: authority-check SK1)
  { const fog = 0.007992, out: Record<string, unknown> = {}, note: unknown[] = [];
    const run = (name: string, act: (W: any) => any, env?: object, old: object = { exposure: 1, fog: 0.444 }) => { const w = scratchWorld(`w2r-environment-carry-${name}`); w.call('sky', { hours: 9 });
      w.call(env ? 'set' : 'delete', { id: '@world', component: 'environment', ...(env ? { value: env } : {}) }); Object.assign(w.state().entities['@world'].c.sky, old);
      const r = act(w), c = w.state().entities['@world'].c; if (!r.ok) note.push([name, r.refused]); out[name] = r.ok && !('fog' in (c.sky ?? {})) ? c.environment ?? null : 'refused, or the sky kept it'; return w; };
    const rain = (w: any) => w.call('weather', { weather: 'rain' });
    run('weather', rain); run('merge', (w) => w.call('set', { id: '@world', component: 'sky', value: { ambient: 0.5 }, merge: true })); run('sky', (w) => w.call('sky', { hours: 15 })); run('delete', (w) => w.call('delete', { id: '@world', component: 'sky' }));
    run('exposure', rain, undefined, { exposure: 1.4, fog: 1 }); run('defaults', rain, undefined, { exposure: 1, fog: 1 });
    run('explicit', rain, { fogDensity: 0.03, tonemapMode: 'agx' }); run('partial', rain, { tonemapMode: 'agx' });
    const batch = (value: object) => (w: any) => w.call('batch', { requests: [{ verb: 'sky', args: { hours: 15 } }, { verb: 'set', args: { id: '@world', component: 'environment', value, merge: true } }] });
    run('batch', batch({ tonemapExposure: 1.2 })); run('batchFog', batch({ fogDensity: 0.05 }));
    check('EN5b a write that drops a stored sky\'s old fog 0.444 or exposure 1.4 moves it to environment (a weather change, a merge, a whole sky, a delete, a batch); 1 and 1 write nothing; a fog environment sets, before or in the same batch, wins',
      same(out, { weather: { fogDensity: fog }, merge: { fogDensity: fog }, sky: { fogDensity: fog }, delete: { fogDensity: fog }, exposure: { tonemapExposure: 1.4 }, defaults: null,
        explicit: { fogDensity: 0.03, tonemapMode: 'agx' }, partial: { tonemapMode: 'agx', fogDensity: fog }, batch: { tonemapExposure: 1.2, fogDensity: fog }, batchFog: { fogDensity: 0.05 } }), [out, note]); }
  check('EN6 the client reads it: sky.js applies the environment (exposure, fog density, the ambient mix), not sky.exposure or sky.fog',
    /e\.tonemapExposure \?\? 1/.test(read('client/lib/sky/sky.js')) && /e\.fogDensity \?\? (0\.018|REST\.fog)/.test(read('client/lib/sky/sky.js')) && !/a\.exposure|a\.fog\b/.test(read('client/lib/sky/sky.js')), '');
  // tonemapMode (Godot's tonemap_mode; the lab's sky.tonemap re-homed, 12-08): one of five of three's curves, like any enum.
  // filmic is Godot's Hable, which three has none of: refused until we write it. Absent stores nothing (absent = aces, today's)
  const Wt = scratchWorld('w2r-environment-tonemap'); const et = () => Wt.state().entities['@world'].c.environment;
  const okAll = ['linear', 'reinhard', 'aces', 'agx', 'neutral'].map((m) => { const r = Wt.call('set', { id: '@world', component: 'environment', value: { tonemapMode: m }, merge: true }); return r.ok && et()?.tonemapMode === m; });
  const t1 = Wt.call('set', { id: '@world', component: 'environment', value: { tonemapMode: 'filmic' }, merge: true }), t2 = Wt.call('set', { id: '@world', component: 'environment', value: { tonemapMode: 3 }, merge: true });
  const t3 = Wt.call('set', { id: '@world', component: 'environment', value: { tonemapExposure: 1.2 } });
  check('EN7 tonemapMode: linear | reinhard | aces | agx | neutral stored as sent; filmic and a number refused (shape), naming the five; absent stores none and means aces',
    okAll.every(Boolean) && code(t1) === 'shape' && /linear \| reinhard \| aces \| agx \| neutral/.test(t1.refused?.message ?? JSON.stringify(t1.refused)) && code(t2) === 'shape'
      && t3.ok && !('tonemapMode' in (et() ?? {})) && JSON.stringify(K.enums?.tonemapMode) === '["linear","reinhard","aces","agx","neutral"]' && /^aces\b/.test(K.absentMeans?.tonemapMode ?? ''), [okAll, t1.refused, t2.refused, t3.refused, et()]);
  // glow (Godot's Environment glow_*, latest defaults; render stack 7a): eight live fields, the levels and the rest reserved
  const Wg = scratchWorld('w2r-environment-glow'); const eg = () => Wg.state().entities['@world'].c.environment;
  const G = { glowEnabled: true, glowIntensity: 0.8, glowStrength: 1.2, glowBloom: 0.1, glowBlendMode: 'additive', glowHdrThreshold: 0.9, glowHdrScale: 1.5, glowHdrLuminanceCap: 20 };
  const g1 = Wg.call('set', { id: '@world', component: 'environment', value: G });
  const gbad = ([['enabled a string', { glowEnabled: 'yes' }, 'shape'], ['intensity above 8', { glowIntensity: 9 }, 'bounds'], ['strength above 2', { glowStrength: 3 }, 'bounds'], ['bloom above 1', { glowBloom: 2 }, 'bounds'],
    ['threshold above 4', { glowHdrThreshold: 5 }, 'bounds'], ['scale below 0', { glowHdrScale: -1 }, 'bounds'], ['cap above 256', { glowHdrLuminanceCap: 300 }, 'bounds'], ['blend softlight', { glowBlendMode: 'softlight' }, 'shape'],
    ['levels (reserved)', { glowLevels: [0, 1, 0, 0, 0, 0, 0] }, 'reserved'], ['mix (reserved)', { glowMix: 0.1 }, 'reserved'], ['map (reserved)', { glowMap: 'x' }, 'reserved']] as const)
    .map(([what, v, want]) => { const r = Wg.call('set', { id: '@world', component: 'environment', value: v, merge: true }); return { what, want, got: code(r) }; });
  const ABS = { glowEnabled: /^false/, glowIntensity: /^0\.3\b/, glowStrength: /^1\b/, glowBloom: /^0\b/, glowBlendMode: /^screen\b/, glowHdrThreshold: /^1\b/, glowHdrScale: /^2\b/, glowHdrLuminanceCap: /^12\b/ } as Record<string, RegExp>;
  check('EN8 glow: the eight fields stored as sent; bad values refused (shape, bounds), the levels, mix and map reserved; absent says Godot latest\'s default for each',
    g1.ok && same(eg(), G) && gbad.every((b) => b.got === b.want) && Object.entries(ABS).every(([k, re]) => re.test(K.absentMeans?.[k] ?? '')) && K.fields.glowEnabled === 'bool' && JSON.stringify(K.enums?.glowBlendMode) === '["additive","screen"]',
    { g1: g1.refused, stored: eg(), bad: gbad.filter((b) => b.got !== b.want), absent: Object.fromEntries(Object.keys(ABS).map((k) => [k, K.absentMeans?.[k]])) });
  check('EN8 …the client reads it beside the exposure (sky.js applyWorldEnvironment hands the environment to render/post.js setGlow)', /setGlow\(e\)/.test(read('client/lib/sky/sky.js')), '');
  // auto exposure (Godot 3's auto_exposure_*, luminance units, not ISO; render stack 7a): five live fields; the EV100 slots are gone
  const Wa = scratchWorld('w2r-environment-ae'); const ea = () => Wa.state().entities['@world'].c.environment;
  const AEV = { autoExposureEnabled: true, autoExposureScale: 0.6, autoExposureSpeed: 2, autoExposureMinLuma: 0.1, autoExposureMaxLuma: 4 };
  const a1 = Wa.call('set', { id: '@world', component: 'environment', value: AEV });
  const abad = ([['enabled a string', { autoExposureEnabled: 'yes' }, 'shape'], ['scale 0', { autoExposureScale: 0 }, 'bounds'], ['scale above 64', { autoExposureScale: 65 }, 'bounds'], ['speed 0', { autoExposureSpeed: 0 }, 'bounds'],
    ['min below 0', { autoExposureMinLuma: -0.1 }, 'bounds'], ['max above 16', { autoExposureMaxLuma: 17 }, 'bounds']] as const)
    .map(([what, v, want]) => { const r = Wa.call('set', { id: '@world', component: 'environment', value: v, merge: true }); return { what, want, got: code(r) }; });
  const ev = ['ev100Night', 'ev100Day'].map((k) => ({ k, got: code(Wa.call('set', { id: '@world', component: 'environment', value: { [k]: 10 }, merge: true })) }));
  const AABS = { autoExposureEnabled: /^false/, autoExposureScale: /^0\.4\b/, autoExposureSpeed: /^0\.5\b/, autoExposureMinLuma: /^0\.16\b/, autoExposureMaxLuma: /^8\b/ } as Record<string, RegExp>;
  check('EN9 auto exposure: the five fields stored as sent (Godot 3\'s names and ranges: scale and speed 0.01..64, luma 0..16); bad values refused; absent says Godot 3\'s default for each but min luma (0.16: a lift of at most ×2.5, R 12-09)',
    a1.ok && same(ea(), AEV) && abad.every((b) => b.got === b.want) && Object.entries(AABS).every(([k, re]) => re.test(K.absentMeans?.[k] ?? '')) && K.fields.autoExposureEnabled === 'bool',
    { a1: a1.refused, stored: ea(), bad: abad.filter((b) => b.got !== b.want), absent: Object.fromEntries(Object.keys(AABS).map((k) => [k, K.absentMeans?.[k]])) });
  check('EN9 …the EV100 slots (ev100Night, ev100Day) are no longer reserved: tonemapExposure is the world\'s one manual exposure, and a write of either is refused as no field of environment',
    !K.reservedFields?.includes('ev100Night') && !K.reservedFields?.includes('ev100Day') && ev.every((e) => e.got && e.got !== 'reserved') && !/ev100/i.test(K.help ?? ''), { ev, reserved: K.reservedFields });
  check('EN9 …its docs pin the behaviour: × tonemapExposure × the sky\'s, one value per viewer\'s head, never stored or sent, a still takes the settled value, a client may skip it', ['tonemapExposure × the sky', 'per viewer\'s head', 'never stored or sent', 'still', 'skip'].every((w) => (K.docs?.autoExposureEnabled ?? '').includes(w)), K.docs?.autoExposureEnabled);
  // ambient occlusion (Godot 4's ssao_*, render stack 7b): four live fields, Godot's names, ranges and defaults
  const Wss = scratchWorld('w2r-environment-ssao'); const eo = () => Wss.state().entities['@world'].c.environment;
  const OV = { ssaoEnabled: true, ssaoRadius: 0.5, ssaoIntensity: 3, ssaoPower: 2 };
  const o1 = Wss.call('set', { id: '@world', component: 'environment', value: OV });
  const obad = ([['enabled a string', { ssaoEnabled: 'yes' }, 'shape'], ['radius 0', { ssaoRadius: 0 }, 'bounds'], ['radius above 16', { ssaoRadius: 17 }, 'bounds'], ['intensity below 0', { ssaoIntensity: -1 }, 'bounds'],
    ['intensity above 16', { ssaoIntensity: 17 }, 'bounds'], ['power 0', { ssaoPower: 0 }, 'bounds'], ['a reserved dial', { ssaoLightAffect: 0.5 }, 'reserved']] as const)
    .map(([what, v, want]) => { const r = Wss.call('set', { id: '@world', component: 'environment', value: v, merge: true }); return { what, want, got: code(r) }; });
  const OABS = { ssaoEnabled: /^false/, ssaoRadius: /^1 m\b/, ssaoIntensity: /^2\b/, ssaoPower: /^1\.5\b/ } as Record<string, RegExp>;
  check('EN10 ambient occlusion: the four fields stored as sent (Godot\'s names and ranges: radius 0.01..16 m, intensity 0..16, power 0.01..16); bad values and the reserved dials refused; absent says Godot\'s default for each',
    o1.ok && same(eo(), OV) && obad.every((b) => b.got === b.want) && Object.entries(OABS).every(([k, re]) => re.test(K.absentMeans?.[k] ?? '')) && K.fields.ssaoEnabled === 'bool',
    { o1: o1.refused, stored: eo(), bad: obad.filter((b) => b.got !== b.want), absent: Object.fromEntries(Object.keys(OABS).map((k) => [k, K.absentMeans?.[k]])) });
  check('EN10 …its docs pin the behaviour: only the ambient light, never direct light, unlit and see-through surfaces left alone, three\'s GTAO under Godot\'s mapping, a client may skip it',
    ['ambient light is occluded', 'never the sun', 'unlit', 'GTAO', 'skip'].every((w) => (K.docs?.ssaoEnabled ?? '').includes(w)), K.docs?.ssaoEnabled);
  check('EN10 …the client reads it beside the glow (sky.js applyWorldEnvironment hands the environment to render/post.js setSsao)', /setSsao\(e\)/.test(read('client/lib/sky/sky.js')), '');
  // screen-space indirect light (Godot 4's ssil_*): four live fields, ssilSharpness reserved
  const Wil = scratchWorld('w2r-environment-ssil'); const ei = () => Wil.state().entities['@world'].c.environment;
  const IV = { ssilEnabled: true, ssilRadius: 3, ssilIntensity: 1.5, ssilNormalRejection: 0.5 };
  const i1 = Wil.call('set', { id: '@world', component: 'environment', value: IV });
  const ibad = ([['enabled a string', { ssilEnabled: 'yes' }, 'shape'], ['radius 0', { ssilRadius: 0 }, 'bounds'], ['intensity above 16', { ssilIntensity: 17 }, 'bounds'],
    ['normal rejection above 1', { ssilNormalRejection: 1.5 }, 'bounds'], ['the reserved sharpness', { ssilSharpness: 0.5 }, 'reserved']] as const)
    .map(([what, v, want]) => { const r = Wil.call('set', { id: '@world', component: 'environment', value: v, merge: true }); return { what, want, got: code(r) }; });
  const IABS = { ssilEnabled: /^false/, ssilRadius: /^5 m\b/, ssilIntensity: /^1\b/, ssilNormalRejection: /^1\b/ } as Record<string, RegExp>;
  check('EN11 indirect light: the four fields stored as sent (Godot\'s names and ranges: radius 0.01..16 m, intensity 0..16, normal rejection 0..1); bad values and ssilSharpness refused; absent says Godot\'s default for each',
    i1.ok && same(ei(), IV) && ibad.every((b) => b.got === b.want) && Object.entries(IABS).every(([k, re]) => re.test(K.absentMeans?.[k] ?? '')) && K.fields.ssilEnabled === 'bool',
    { i1: i1.refused, stored: ei(), bad: ibad.filter((b) => b.got !== b.want), absent: Object.fromEntries(Object.keys(IABS).map((k) => [k, K.absentMeans?.[k]])) });
  check('EN11 …its docs pin the behaviour: only what the view holds bounces, never onto unlit surfaces, three\'s SSGI, a client may skip it; the client reads it (sky.js setSsil)',
    ['what the view holds', 'never to unlit', 'SSGI', 'skip'].every((w) => (K.docs?.ssilEnabled ?? '').includes(w)) && /setSsil\(e\)/.test(read('client/lib/sky/sky.js')), K.docs?.ssilEnabled);
  // screen-space reflections (Godot 4's ssr_enabled alone) and colour adjustments (Godot's adjustment_*, but its lookup table)
  const Wr = scratchWorld('w2r-environment-ssr'); const er = () => Wr.state().entities['@world'].c.environment, setR = (v: any, merge = false) => Wr.call('set', { id: '@world', component: 'environment', value: v, ...(merge ? { merge } : {}) });
  const RV = { ssrEnabled: true, adjustmentEnabled: true, adjustmentBrightness: 1.1, adjustmentContrast: 0.9, adjustmentSaturation: 0 }, sent = setR(RV);
  const rbad = ([['ssr a number', { ssrEnabled: 1 }, 'shape'], ['Godot\'s steps: the viewer\'s quality', { ssrMaxSteps: 64 }, 'reserved'], ['its depth tolerance', { ssrDepthTolerance: 0.5 }, 'reserved'], ['a lookup table', { adjustmentColorCorrection: 'x' }, 'reserved'],
    ['saturation below 0', { adjustmentSaturation: -1 }, 'bounds'], ['brightness above 4', { adjustmentBrightness: 5 }, 'bounds']] as const).map(([what, v, want]) => ({ what, want, got: code(setR(v, true)) }));
  check('EN12 reflections and colour adjustments: five fields stored as sent; what we do not draw, and Godot\'s quality dials, refused; absent changes nothing',
    sent.ok && same(er(), RV) && rbad.every((b) => b.got === b.want) && /^false/.test(K.absentMeans?.ssrEnabled ?? '') && ['Brightness', 'Contrast', 'Saturation'].every((k) => /^1: no change/.test(K.absentMeans?.[`adjustment${k}`] ?? '')), { sent: sent.refused, stored: er(), bad: rbad.filter((b) => b.got !== b.want) });
  check('EN9 …the client reads it beside the exposure (sky.js applyWorldEnvironment hands the environment to render/post.js setAutoExposure)', /setAutoExposure\(e\)/.test(read('client/lib/sky/sky.js')), '');
  check('EN7 …the client reads it beside the exposure (sky.js applyWorldEnvironment sets the curve through render/tonemap.js)', /setTonemap\(renderer, e\.tonemapMode\)/.test(read('client/lib/sky/sky.js')), '');
});

// ===================================================================== reflection-probe: a room's reflections (Godot's, Unity's, Resonite's ReflectionProbe)
await tryRow('RF', async () => {
  const W = scratchWorld('w2r-rf').seed({ room: { pos: [0, 1.5, 0] }, ball: { pos: [5, 1, 0] } }), put = (id: string, component: string, value: any) => W.call('set', { id, component, value });
  const none = put('room', 'reflection-probe', {}); put('ball', 'zone', { shape: 'sphere', radius: 2 }); const round = put('ball', 'reflection-probe', {});
  put('ball', 'zone', { shape: 'box', size: [2, 2, 2], global: true }); const everywhere = put('ball', 'reflection-probe', {});
  put('room', 'zone', { shape: 'box', size: [6, 3, 6] }); const held = put('room', 'reflection-probe', { interior: true }), ok = put('room', 'reflection-probe', {});
  check('RF1 a reflection-probe needs a box zone of its own, not a round or a global one; Godot\'s other fields are held', code(none) === 'needs' && code(round) === 'shape' && code(everywhere) === 'shape' && code(held) === 'reserved' && ok.ok, [none.refused, round.refused, everywhere.refused, held.refused, ok.refused]);
  // who wins where boxes overlap: read from the world alone, so every viewer has the same answer
  const { reflectionProbesOf } = await import('../../shared/zone.js');
  const E = (size: number[], z: any = {}, scale = [1, 1, 1]) => ({ c: { transform: { pos: [0, 0, 0], q: [0, 0, 0, 1], scale }, zone: { shape: 'box', size, ...z }, 'reflection-probe': {} } });
  const order = (entities: any) => reflectionProbesOf({ entities }).map((p: any) => p.id).join();
  const got = [order({ hall: E([9, 9, 9]), cupboard: E([1, 1, 1]) }), order({ cupboard: E([1, 1, 1]), hall: E([9, 9, 9], { priority: 1 }) }), order({ a: E([2, 2, 2]), b: E([2, 2, 2]) }), order({ b: E([2, 2, 2]), a: E([2, 2, 2]) }), order({ a: E([1, 1, 1], {}, [9, 9, 9]), b: E([3, 3, 3]) }), order({ a: E([1, 1, 1]), off: { c: { ...E([1, 1, 1]).c, disabled: true } } })];
  check('RF2 where boxes overlap: the higher priority, then the smaller as it stands (its thing\'s scale counted), then the later id, whatever order the world lists them in', JSON.stringify(got) === JSON.stringify(['cupboard,hall', 'hall,cupboard', 'b,a', 'b,a', 'b,a', 'a']), got);
});

// ===================================================================== mirror: a flat thing whose upper face is a mirror (VRChat's VRC_MirrorReflection, Resonite's CameraPortal)
await tryRow('MI', async () => {
  const W = scratchWorld('w2r-mi').seed({ a: { pos: [0, 1, 0] } }), put = (component: string, value: any) => W.call('set', { id: 'a', component, value });
  const none = put('mirror', {}); put('mesh', { shape: 'box', size: [1, 1, 1] }); const boxy = put('mirror', {}); put('mesh', { shape: 'plane', size: [1, 0.05, 2] }); const ok = put('mirror', {}), bent = put('mesh', { shape: 'sphere', size: [1, 1, 1] });
  check('MI1 a mirror needs a plane mesh beside it, and the plane stays one while it is a mirror', code(none) === 'needs' && code(boxy) === 'shape' && ok.ok && code(bent) === 'shape', [none.refused, boxy.refused, ok.refused, bent.refused]);
  // the camera behind the glass (render/mirrorview.js): where the line from an eye to a thing's reflection crosses the glass, the picture holds that thing
  const THREE = await import('three'), { mirrorView } = await import('../../client/lib/render/mirrorview.js');
  let seed = 7; const rnd = (a: number, b: number) => a + (b - a) * ((seed = (seed * 16807) % 2147483647) / 2147483647), V = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);
  let worst = 0, depth = 0, seen = 0; const wrong: any[] = [];
  for (let i = 0; i < 400; i++) {
    const at = new THREE.Matrix4().compose(V(rnd(-3, 3), rnd(-3, 3), rnd(-3, 3)), new THREE.Quaternion(rnd(-1, 1), rnd(-1, 1), rnd(-1, 1), rnd(-1, 1)).normalize(), V(1, 1, 1)), zeroToOne = i % 2 === 0;
    const glass = [[-1, 1], [1, 1], [1, -1], [-1, -1]].map(([x, z]) => V(x, 0, z).applyMatrix4(at)), eye = new THREE.PerspectiveCamera(70, 1.6, 0.1, 500);
    if (zeroToOne) { eye.coordinateSystem = THREE.WebGPUCoordinateSystem; eye.updateProjectionMatrix(); }
    if (i % 3 === 0) { eye.projectionMatrix.elements[8] = 0.6; eye.projectionMatrixInverse.copy(eye.projectionMatrix).invert(); }   // a headset's eye looks to one side
    eye.position.copy(V(rnd(-2, 2), rnd(0.3, 4), rnd(-2, 2)).applyMatrix4(at)); eye.up.copy(V(rnd(-1, 1), rnd(-1, 1), rnd(-1, 1)).normalize()); eye.lookAt(V(rnd(-0.6, 0.6), 0, rnd(-0.6, 0.6)).applyMatrix4(at)); eye.updateMatrixWorld(true);
    const cam = new THREE.PerspectiveCamera(), lookup = new THREE.Matrix4(), v = mirrorView(cam, eye, glass, lookup, { zeroToOne }); if (!v) { wrong.push([i, 'not seen']); continue; }
    const inv = at.clone().invert(), e = eye.position.clone().applyMatrix4(inv);
    for (let k = 0; k < 10; k++) {
      const x = V(rnd(-4, 4), rnd(0.05, 6), rnd(-4, 4)), t = e.y / (e.y + x.y), hit = V(e.x + (x.x - e.x) * t, 0, e.z + (x.z - e.z) * t); if (Math.abs(hit.x) > 1 || Math.abs(hit.z) > 1) continue;
      const g = hit.clone().applyMatrix4(at), n = g.clone().project(eye); if (Math.abs(n.x) > 1 || Math.abs(n.y) > 1) continue; seen++;
      const thing = x.clone().applyMatrix4(at).applyMatrix4(cam.matrixWorldInverse).applyMatrix4(cam.projectionMatrix), look = g.applyMatrix4(lookup), behind = new THREE.Vector4(...V(x.x, -x.y, x.z).applyMatrix4(at).toArray(), 1).applyMatrix4(cam.matrixWorldInverse).applyMatrix4(cam.projectionMatrix);
      worst = Math.max(worst, Math.abs(thing.x - look.x), Math.abs(thing.y - look.y)); const lo = zeroToOne ? 0 : -1;
      if (Math.abs(look.x) > 1.0001 || Math.abs(look.y) > 1.0001 || thing.z < lo || thing.z > 1 || (behind.w > 0 && behind.z >= lo * behind.w)) depth++;
    }
  }
  check('MI2 the glass holds, at every point, the thing a real mirror would show there; what is in front of it is in the picture, what is behind it is cut away (both depth ranges, a headset\'s lopsided eye)', wrong.length === 0 && seen > 300 && worst < 1e-3 && depth === 0, { seen, worst, depth, wrong: wrong.slice(0, 3) });
  const flat = [[-1, 1], [1, 1], [1, -1], [-1, -1]].map(([x, z]) => V(x, 0, z)), from = (p: any, to: any) => { const c = new THREE.PerspectiveCamera(60, 1, 0.1, 100); c.position.copy(p); c.lookAt(to); c.updateMatrixWorld(true); return mirrorView(new THREE.PerspectiveCamera(), c, flat, new THREE.Matrix4()); };
  const far = from(V(0, 10, 0.01), V(0, 0, 0)), near = from(V(0, 2, 0.01), V(0, 0, 0));
  check('MI3 nothing is drawn from behind the glass or looking away from it, and a far one takes a smaller part of the picture', from(V(0, -2, 0), V(0, 0, 0)) === null && from(V(0, 2, 0), V(0, 9, 1)) === null && far.w < near.w / 3 && Math.abs(far.distance - 10) < 0.01, [far, near]);
});

// ===================================================================== gi-volume: the world's baked bounce in a zone (an irradiance probe volume: Godot LightmapGI's probes, Bevy)
await tryRow('GV', async () => {
  const V = COMPONENTS['gi-volume'];
  check('GV1 gi-volume: on a thing; energy (0..16, Godot\'s word for a bake\'s scale), spacing (m, 0.25..8), bounces (int 0..2); absent meanings written, no stored defaults', V?.on === 'thing' && keys(V?.fields) === keys({ energy: 1, spacing: 1, bounces: 1, bake: 1 }) && V.fields.bounces === 'int'
    && V.ranges?.energy?.min === 0 && V.ranges?.energy?.max === 16 && V.ranges?.spacing?.min === 0.25 && V.ranges?.spacing?.max === 8 && V.ranges?.bounces?.min === 0 && V.ranges?.bounces?.max === 2 && V.units?.spacing === 'm'
    && ['energy', 'spacing', 'bounces', 'bake'].every((k) => !!V.absentMeans?.[k] && !!V.docs?.[k]) && !V.defaults, V);
  check('GV1 …its help and PROTOCOL §4 spell it energy, and neither says strength', /energy\?/.test(V?.help ?? '') && !/strength/.test(JSON.stringify([V?.help, V?.docs, V?.absentMeans])) && /`gi-volume \{energy\?, spacing\?, bounces\?, bake\?\}`/.test(read('spec/PROTOCOL.md')), V?.help);
  const W = scratchWorld('w2r-gi').seed({ room: { pos: [0, 1.5, 0] }, ball: { pos: [5, 1, 0] }, sky2: { pos: [9, 1, 0] } });
  const C = (id: string) => W.state().entities[id].c;
  let r = W.call('set', { id: 'room', component: 'gi-volume', value: {} });
  check('GV2 a gi-volume with no zone is refused (needs its extent), the fix naming a box zone', code(r) === 'needs' && /zone/.test(r.refused?.reason ?? '') && /box/.test(r.refused?.fix ?? ''), r.refused);
  W.call('set', { id: 'ball', component: 'zone', value: { shape: 'sphere', radius: 2 } });
  r = W.call('set', { id: 'ball', component: 'gi-volume', value: {} });
  check('GV2 …and on a sphere zone (it reads a box)', code(r) === 'shape', r.refused);
  W.call('set', { id: 'sky2', component: 'zone', value: { shape: 'box', size: [4, 4, 4], global: true } });
  r = W.call('set', { id: 'sky2', component: 'gi-volume', value: {} });
  check('GV2 …and on a global zone (a grid needs an extent)', code(r) === 'shape', r.refused);
  r = W.call('set', { id: 'room', component: 'zone', value: { shape: 'box', size: [6, 3, 9] } });
  const r2 = W.call('set', { id: 'room', component: 'gi-volume', value: { energy: 1.5, spacing: 1, bounces: 2 } });
  check('GV3 on a box zone it is stored as written', r.ok && r2.ok && JSON.stringify(C('room')['gi-volume']) === JSON.stringify({ energy: 1.5, spacing: 1, bounces: 2 }), [r.refused, r2.refused, C('room')['gi-volume']]);
  const r3 = W.call('set', { id: 'room', component: 'gi-volume', value: {} });
  check('GV3 …an empty one too, and nothing is filled in (absent means the default)', r3.ok && JSON.stringify(C('room')['gi-volume']) === '{}', [r3.refused, C('room')['gi-volume']]);
  const bad = [{ spacing: 0.1 }, { spacing: 9 }, { bounces: 3 }, { bounces: 1.5 }, { energy: -1 }, { energy: 17 }, { energy: 'bright' }].map((value) => code(W.call('set', { id: 'room', component: 'gi-volume', value })));
  check('GV4 out of range, not an int or not a number is refused (spacing 0.1 / 9, bounces 3 / 1.5, energy −1 / 17 / a string), and the stored one is kept', bad.every((c) => c === 'shape' || c === 'bounds') && JSON.stringify(C('room')['gi-volume']) === '{}', bad);
  // a stored bake: an address and nothing else, written by whoever may edit the volume
  const A = `sha256:${'a'.repeat(64)}`, put = (value: any, who?: string) => W.call('set', { id: 'room', component: 'gi-volume', value, merge: true }, who);
  const wrong = [{ bake: [1, 2, 3] }, { bake: 'store/gi/a.gi' }, { bake: 'sha256:abc' }].map((v) => code(put(v)));
  W.call('set', { id: '@world', component: 'default-role', value: { role: 'basic' } }); const guest = put({ bake: A }, 'mallory'), was = C('room')['gi-volume'].bake, owner = put({ bake: A });
  check('GV7 bake takes a content address, never the numbers or a path; somebody with no build rights is refused, dry or not, and the owner is not', wrong.every((c) => c === 'shape') && !guest.ok && !put({ bake: A }, 'mallory').ok && was === undefined && owner.ok && C('room')['gi-volume'].bake === A, [wrong, guest, owner.refused]);
  const unk = W.call('set', { id: 'room', component: 'gi-volume', value: { strength: 2 } });
  check('GV4 …an unknown field is refused (schema): the old spelling strength among them (renamed while trial, no alias)', code(unk) === 'schema', unk.refused);
  const dz = W.call('delete', { id: 'room', component: 'zone' });
  check('GV4 …and its zone can\'t be taken from under it', !dz.ok && C('room').zone !== undefined, [dz.refused, C('room').zone]);
  r = W.call('set', { id: '@world', component: 'gi-volume', value: {} });
  check('GV5 a gi-volume on @world is refused (on: thing)', code(r) === 'thing-only', r.refused);
  check('GV6 the client reads it (client/lib/render/gi.js), and PROTOCOL §4 names it', /'gi-volume'/.test(read('client/lib/render/gi.js')) && /`gi-volume`/.test(read('spec/PROTOCOL.md')), '');
});

// ===================================================================== terrain: the sim's defaults, raster reserved, layer colours ints, water split out
await tryRow('TE', async () => {
  const T = COMPONENTS.terrain; const sim = terrainParams({}); const ND = { ...T.defaults, ...(T.when ?? []).find((r) => r.if?.kind === 'noise')?.set };
  check('TE1 terrain\'s noise defaults are the sim\'s law (shared/terrainmath.js)', ND.kind === 'noise' && ND.seed === sim.seed && ND.size === sim.size && ND.amplitude === sim.amplitude && ND.octaves === sim.octaves && ND.frequency === sim.frequency && ND.flatRadius === sim.flatRadius && ND.flatHeight === sim.flatHeight, [ND, sim]);
  const CJ = read('shared/components.js'); const tr = CJ.slice(CJ.indexOf("name: 'Terrain'"), CJ.indexOf("name: 'Grass'"));
  check('TE2 the inspector\'s Terrain reads its defaults from the registry (no seed 7 / size 160 / amplitude 0 / flatRadius 16 of its own)', !/seed: \{ default: 7 \}/.test(tr) && !/size: \{ default: 160 \}/.test(tr) && !/amplitude: \{ default: 0 \}/.test(tr) && !/flatRadius: \{ default: 16 \}/.test(tr), tr.slice(0, 300));
  check('TE3 kind raster is reserved; water is not a terrain field; layers hold int colours', !('water' in T.fields) && !('blob' in T.fields) && JSON.stringify(T.enums?.kind) === '["noise","flat"]' && /raster/.test(JSON.stringify(T.reservedKinds ?? T.reservedFields ?? {})), [Object.keys(T.fields), T.enums]);
  const W = scratchWorld('w2r-terrain');
  let r = W.call('set', { id: '@world', component: 'terrain', value: { kind: 'raster', blob: 'x', w: 2, h: 2 } });
  check('TE4 a raster terrain is refused as reserved', code(r) === 'reserved', r.refused);
  const rh = W.call('set', { id: '@world', component: 'terrain', value: { seed: 4, layers: [{ color: '#4a5d33', repeat: 16 }] } });
  r = W.call('set', { id: '@world', component: 'terrain', value: { seed: 4, layers: [{ color: 0x4a5d33, repeat: 16 }] } });
  const t = W.state().entities['@world'].c.terrain;
  check('TE5 a layer colour "#rrggbb" is refused (a colour is an int); an int is taken and the sim\'s defaults are written', code(rh) === 'shape' && r.ok && t.layers[0].color === 0x4a5d33 && t.amplitude === 3 && t.size === 80 && t.octaves === 4 && t.frequency === 2.5 && t.flatHeight === 0, [r.refused, t]);
  r = W.call('set', { id: '@world', component: 'terrain', value: { seed: 4, water: { level: 1 } } });
  check('TE6 terrain.water is refused: water is its own component', code(r) === 'schema' && /water/.test(`${r.refused?.reason} ${r.refused?.fix}`), r.refused);
  const Wa = COMPONENTS.water;
  check('TE7 water: on @world or a thing (no `on`), {level (m), color (int), opacity, kind, flow, waves, attenuationColor/Distance, scatterColor, density}, trial', Wa?.on === undefined && keys(Wa.fields) === keys({ level: 1, color: 1, opacity: 1, kind: 1, flow: 1, waves: 1, attenuationColor: 1, attenuationDistance: 1, scatterColor: 1, density: 1 }) && Wa.fields.color === 'int' && Wa.units?.level === 'm' && statusOf('water') === 'trial', Wa);
  r = W.call('set', { id: '@world', component: 'water', value: { level: 0.5, color: 0x1d5a6e } });
  check('TE8 the door takes a water', r.ok, r.refused);
  const levelless = W.call('set', { id: '@world', component: 'water', value: { color: 0x1d5a6e } });
  check('TE8 …@world needs its level; on a thing, a sibling zone (shared/zone.js)', code(levelless) === 'schema' && /@world\.water needs level/.test(levelless.refused?.reason ?? '') && /sibling zone/.test(W.call('create', { components: { transform: { pos: [0, 0, 0] }, water: {} } }).refused?.fix ?? ''));
  const S = read('shared/protocol/authority/spatial.js');
  check('TE9 the authority\'s ground reads its water level from the water component', /\bworldWater\(\s*\w/.test(S), S.match(/.*worldWater.*/g));   // the call, not the import
  const { repairWorld } = await repairMod();
  const R = repairWorld({ terrain: { seed: 3, size: 100, segments: 64, flatRadius: 4, amplitude: 2, layers: [{ color: '#112233', repeat: 8 }], water: { level: 1, color: '#204060' } } }).c;
  check('TE10 repair: layer colours to ints, the sim\'s defaults written, a stored terrain.water moved to water (its colour an int)', R.terrain.layers[0].color === 0x112233 && R.terrain.octaves === 4 && R.terrain.frequency === 2.5 && R.terrain.flatHeight === 0 && !('water' in R.terrain) && JSON.stringify(R.water) === JSON.stringify({ level: 1, color: 0x204060 }), R);
});

// ===================================================================== label/mesh/sound/text: who may attach; pinned facts
await tryRow('OT', () => {
  check('OT1 label: on thing', COMPONENTS.label.on === 'thing');
  check('OT2 mesh pins its origin (the centre of its base) as a fact', /centre of its base|center of its base/.test(JSON.stringify(COMPONENTS.mesh.absentMeans ?? {}) + (COMPONENTS.mesh.docs?.shape ?? '')), COMPONENTS.mesh.absentMeans);
  check('OT3 sound pins its gain law (inverse distance from near, (1−t)² taper over the last 5%, silent at radius) and that volume is linear gain', /inverse/.test(COMPONENTS.sound.absentMeans?.law ?? COMPONENTS.sound.help) && /5%/.test(COMPONENTS.sound.help) && /linear/.test(COMPONENTS.sound.docs?.volume ?? ''), COMPONENTS.sound.docs?.volume);
  check('OT4 text pins its anchor (where the block sits on its origin)', /anchor|centred|centered/.test(JSON.stringify(COMPONENTS.text.absentMeans ?? {}) + COMPONENTS.text.help), COMPONENTS.text.absentMeans);
  check('OT5 water joins the world look (editWorld)', /WORLD_LOOK = new Set\(\[[^\]]*"water"/.test(readAuthority()), '');
});

// ===================================================================== the importer's rules, and the translator applies them
await tryRow('LD', async () => {
  const { repairWorld, repairComps } = await repairMod();
  const t = translate(v1({ verb: 'sky', args: { hours: 9, azimuth: 90 } }, { verb: 'terrain', args: { seed: 2, layers: [{ color: '#010203', repeat: 4 }] } }));
  const w = t.final.translated['@world'];
  check('LD2 translate-v1@12 writes @world by those rules (sky radians and the registry\'s defaults, terrain colours and the sim\'s defaults)', Math.abs((w?.sky?.azimuth ?? 0) - Math.PI / 2) < 1e-12 && w?.sky?.ambient === 1 && !('fog' in (w?.sky ?? {})) && w?.terrain?.layers?.[0]?.color === 0x010203 && w?.terrain?.octaves === 4 && !t.stats.divergences, [w?.sky, w?.terrain, t.stats.divergences]);
});

console.log(`${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
