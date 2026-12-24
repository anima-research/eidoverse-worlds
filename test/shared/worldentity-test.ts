// worldentity-test — the world entity `@world` (shared/worldentity.js).
//
//   BUN_RUNTIME_TRANSPILER_CACHE_PATH=0 bun test/shared/worldentity-test.ts
//
// 1. the alias both ways, on REAL states (a synthetic world through the real
//    door, then every spec fixture translated): after every entry the
//    world reads as Sky / Weather / Terrain / Grass and writes back
//    canon-identical; Sky and Weather partition state.sky; each component at most once
// 2. picking a sky REPLACES the Sky (no leftovers from the old one) and keeps
//    the Weather; a ground/grass pick changes only its own dial
// 3. edits: every card field address resolves; a representative edit per card commits as the door
//    requests (the sky and weather tools, set/delete @world terrain|grass) and reads back as typed;
//    the door's undo puts the world back; the owner gate
// 4. the text tier: inspect / edit / hierarchy speak @world (the agent's edit sent to a real door)
//
// the world is read from the view (shared/protocol/view.js viewState); results and `undo` are the door's
// (test/harness/scratchworld.ts).
import { rigOf } from '../../shared/defaultrig.js';
import { noWorldUrl } from '../harness/no-world.ts';
import "../harness/fixture-ids.ts";   // fixtures seed the ids they read: writers never choose ids
import { readFileSync, readdirSync, existsSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { canon, RECORDS, addable, componentsOf } from '../../shared/components.js';
import { fieldAt, describeSchema } from '../../shared/editschema.js';
import { terrainArgs, grassArgs, paletteDefaults } from '../../shared/grounddefs.js';
import { WORLD_ID, describeWorld, worldComponents, worldOf, worldState, worldSchema, worldEditOps, worldPick, worldChoice, skyPresetOf, pickSky } from '../../shared/worldentity.js';
import { viewState, emptyView } from '../../shared/protocol/view.js';
import { translate } from '../../tools/import-v1/translate-v1.js';
import { emptyState, applyInPlace, opsOf } from '../../shared/protocol/fold.js';
import { v1FoldBuild } from '../../tools/import-v1/build.ts';
import { scratchWorld, flat } from '../harness/scratchworld.ts';
import { COMPONENTS as SPEC } from '../../shared/protocol/componentspec.js';
import { pinned } from "../gate/clock.ts";
import { suite } from "../gate/suite.ts";
const SKY_DEFAULTS = SPEC.sky.defaults;
const hexInt = (x: any) => (typeof x === 'string' && /^#[0-9a-f]{6}$/i.test(x) ? parseInt(x.slice(1), 16) : x);   // a layer colour is stored as an int (shape audit 10-16)

const S = suite("worldentity");
const check = (name: string, ok: unknown, detail?: unknown) => S.check(name, ok, detail);
const now = () => pinned(Date.now()) + 500;   // the authority's clock (scratchworld steps it per request)
const ROOT = join(import.meta.dir, '..', '..');
const PRESETS = JSON.parse(readFileSync(join(ROOT, 'defs/sky/_presets.json'), 'utf8'));
const PAL = JSON.parse(readFileSync(join(ROOT, 'defs/ground/_palette.json'), 'utf8'));
// one world change, as worldentity.js spells it, sent to the door
const terrainReq = (v: any) => ['set', { id: WORLD_ID, component: 'terrain', value: v }] as const;
const grassReq = (v: any) => (v == null ? ['delete', { id: WORLD_ID, component: 'grass' }] : ['set', { id: WORLD_ID, component: 'grass', value: v }]) as const;

/** The alias law on one state: round trip exact, Sky/Weather partition state.sky, one of each. */
function aliasBad(st: any): string | null {
  const view = worldComponents(st);
  if (canon(worldOf(view)) !== canon(worldState(st))) return `round trip: was ${canon(worldState(st)).slice(0, 200)} got ${canon(worldOf(view)).slice(0, 200)}`;
  const types = view.components.map((c: any) => c.type);
  if (types.some((t: string) => !['Sky', 'Weather', 'Terrain', 'Grass', 'Environment', 'Ground'].includes(t))) return `a non-world component: ${types}`;
  if (new Set(types).size !== types.length) return `a component twice: ${types}`;
  const sky = view.components.find((c: any) => c.type === 'Sky'); const wx = view.components.find((c: any) => c.type === 'Weather');
  if (sky?.params && wx?.params && Object.keys(wx.params).some((k) => k in sky.params)) return 'a key in both Sky and Weather';
  if (wx && !sky) return 'Weather without its Sky';
  return null;
}

// ------------------------------------------------------------ 1. the alias, on real states
console.log('1. the alias both ways, through the real door:');
const FOUNDED = rigOf().environment;   // what a founding adds to @world.environment beside its tone curve
{
  const W = scratchWorld('worldentity');
  const bad: string[] = [];
  let n = 0;
  const refusals: string[] = [];
  const step = (verb: string, args: any) => { const r = W.call(verb, args); n++; if (!r.ok) { refusals.push(`${verb} ${JSON.stringify(args).slice(0, 50)}: ${r.refused?.reason}`); return; } const b = aliasBad(W.view()); if (b) bad.push(`${verb} ${JSON.stringify(args).slice(0, 60)}: ${b}`); };
  check('a new world is an entity whose components are its tiled floor and its starter environment, the Neutral tone curve (R 12-09) and the founding light\'s ambient (shared/defaultrig.js), and round-trips', canon(worldComponents(W.view()).components.map((c: any) => [c.type, c.params])) === canon([['Environment', { tonemapMode: 'neutral', ...FOUNDED }], ['Ground', { style: 'tiles' }]]) && aliasBad(W.view()) === null, canon(worldComponents(W.view()).components));
  const greyOf = (hex: number) => ((hex >> 16) & 255) === ((hex >> 8) & 255) && ((hex >> 8) & 255) === (hex & 255);
  check('a founding lights a new world neutrally: its light and its ambient have no tint, so a grey thing is grey in the light and in the shade (R 12-22)', greyOf(rigOf().components.light.color) && greyOf(FOUNDED.ambientLightColor), JSON.stringify([rigOf().components.light.color, FOUNDED.ambientLightColor]));
  step('weather', { weather: 'rain' });                                          // weather before any sky: the door makes a sky of it
  step('sky', { hours: 8, rate: 24, clouds: 'cumulus', ambient: 0.8 });
  step('weather', { weather: 'storm', transition: 12 });                     // a storm, easing in over 12 s
  step('sky', { hours: 9, clouds: 'stratus', forecast: { seed: 7, states: ['clear', 'fair', 'rain'], dwell: [600, 1800], transition: 45 } });
  step('weather', { weather: 'overcast' });                                      // a manual override under the forecast
  step('sky', { tz: 'Europe/Paris', hours: 10, rate: 2 });                      // the wall clock; hours/rate stay as the fallback
  step(...terrainReq({ seed: 7, size: 160, segments: 200, amplitude: 2.6, flatRadius: 16, layers: [{ color: 0x4a5d33, repeat: 16 }] }));
  step(...grassReq({ species: 'grass', width: 90, depth: 80, center: [0, 0], height: 0.42, density: 1 }));
  step(...grassReq(null));                                                       // mow: delete @world grass
  step(...grassReq({ preset: 'mojave', width: 90, depth: 80, center: [0, 0], density: 1.4 }));
  step('weather', { weather: 'clear', keepSky: false });                         // discards the standing sky
  step('sky', {});
  check('the door takes every request of the synthetic world', refusals.length === 0, refusals.join(' | '));
  check(`the alias round-trips exactly after every request of a synthetic world (${n} states)`, bad.length === 0, bad.join(' | '));
  const W2 = scratchWorld('worldentity');
  W2.call('sky', { hours: 8, rate: 24, clouds: 'cirrus', forecast: { seed: 3, states: ['clear', 'rain'], dwell: [600, 900], transition: 30 } });
  const ov = W2.call('weather', { weather: 'storm' });   // the override
  const types = worldComponents(W2.view()).components.map((c: any) => `${c.type}:${Object.keys(c.params).sort().join(',')}`);
  check('…and reads as Sky (the day, the clouds) + Weather (weather, forecast, override) — not one opaque bag',
    canon(types) === canon(['Sky:ambient,azimuth,clouds,hours,rate', 'Weather:forecast,override,weather', `Environment:${[...Object.keys(FOUNDED), 'tonemapMode'].sort().join(',')}`, 'Ground:style']), /* the registry's defaults are written (shape audit 10-16) */ `${types.join(' | ')} ${ov.ok ? '' : `(weather refused: ${ov.refused?.reason})`}`);
  check('the world records are components (one engine record each), never addable to a thing',
    ['Sky', 'Weather', 'Terrain', 'Grass'].every((t) => /^[0-9a-f]{64}$/.test((RECORDS as any)[t]?.hash ?? '') && (RECORDS as any)[t].category === 'World')
    && !addable(componentsOf({ pos: [0, 0, 0] }).components).some((a: any) => (RECORDS as any)[a.name]?.world));

  // every spec fixture, translated (tools/import-v1/translate-v1.js, as a world is migrated), state by state
  const logs: string[] = [];
  const walk = (d: string) => { if (!existsSync(d)) return; for (const x of readdirSync(d)) { const p = join(d, x); if (statSync(p).isDirectory()) walk(p); else if (x === 'log.jsonl') logs.push(p); } };
  walk(join(ROOT, 'test/fixtures/v1-worlds')); walk(join(ROOT, 'spec/fixtures'));
  let states = 0, worldStates = 0, translated = 0; const fbad: string[] = [];
  for (const p of logs) {
    const old: any[] = [];
    for (const line of readFileSync(p, 'utf8').split('\n').filter(Boolean)) { try { old.push(JSON.parse(line)); } catch { /* a fixture of a malformed line */ } }
    let r: any; try { r = translate(old, { foldBuild: v1FoldBuild() }); } catch (e) { fbad.push(`${p.split('/').slice(-2).join('/')}: translate threw ${String(e).slice(0, 80)}`); continue; }
    translated++;
    const s: any = emptyState();
    r.out.forEach((e: any, seq: number) => {
      if (e.kind !== 'change') return;
      applyInPlace(s, opsOf(e), seq);
      const v = viewState(s);
      states++; if (v.sky || v.terrain || v.grass) worldStates++;
      const b = aliasBad(v); if (b && fbad.length < 5) fbad.push(`${p.split('/').slice(-2).join('/')} @${seq}: ${b}`);
    });
  }
  check(`…and after every state of every spec fixture translated (${translated}/${logs.length} logs, ${states} states, ${worldStates} with a world — the fixtures grow terrain but author no sky)`, fbad.length === 0 && worldStates > 0 && translated === logs.length, fbad.join(' | '));
}

// ------------------------------------------------------------ 2. picking replaces
console.log('\n2. picking a sky replaces the Sky; the Weather stays:');
{
  const W = scratchWorld('worldentity');
  // the storm is authored with the sky (section 1 :77 covers a weather override under the forecast)
  const s0 = W.call('sky', { hours: 8, rate: 24, clouds: 'stratus', ambient: 0.7, fill: 2, azimuth: Math.PI / 2, weather: 'storm', forecast: { seed: 7, states: ['clear', 'rain'], dwell: [600, 1800], transition: 45 } });
  check('(setup) a sky with a storm and a forecast', s0.ok && W.view().sky.weather === 'storm' && !!W.view().sky.forecast, JSON.stringify(s0.refused));
  const st = () => W.view();
  const policy = (s: any) => { const { epoch: _e, seq: _s, by: _b, ...p } = s.forecast ?? {}; return canon(p); };
  const before = { weather: st().sky.weather, policy: policy(st().sky) };
  const r = worldPick(st(), 'sky', 'golden', { presets: PRESETS, now: now() });
  check('a sky pick is ONE door request, the door\'s sky tool', r.errors.length === 0 && r.ops.length === 1 && r.ops[0].verb === 'sky', JSON.stringify(r));
  const skyBefore = st().sky;
  const sent = W.sendAll(r.ops);
  const sky = () => worldComponents(st()).components.find((c: any) => c.type === 'Sky');
  const { doc: _d, ...golden } = PRESETS.golden;
  check('…the door takes it; after it, the Sky IS the preset: no rate, ambient, fill or azimuth left from the old sky', sent.ok && canon(sky()?.params) === canon({ ...SKY_DEFAULTS, ...golden }), JSON.stringify([sent.refused, sky()?.params]));
  check('…there is one Sky (one per entity, one world entity)', worldComponents(st()).components.filter((c: any) => c.type === 'Sky').length === 1);
  check('…the Weather component keeps its weather and its forecast policy', st().sky.weather === before.weather && policy(st().sky) === before.policy, `${st().sky.weather} ${policy(st().sky)}`);
  check('…and the world reads the preset by name', skyPresetOf(st().sky, PRESETS) === 'golden' && worldChoice(st(), { presets: PRESETS, now: now() }).sky === 'golden');
  const u0 = W.call('undo', {});
  check('the door\'s undo puts the whole sky back as it was (the Weather included)', u0.ok && canon(st().sky) === canon(skyBefore), JSON.stringify([u0.refused, st().sky, skyBefore]));
  W.sendAll(worldPick(st(), 'sky', 'golden', { presets: PRESETS, now: now() }).ops);   // and forward again
  // two presets with different keys: the second must not inherit the first's
  const P = { lit: { hours: 6, clouds: 'stratus', ambient: 0.8, fill: 0.4 }, bare: { hours: 12 } };
  W.sendAll(worldPick(st(), 'sky', 'lit', { presets: P, now: now() }).ops);
  W.sendAll(worldPick(st(), 'sky', 'bare', { presets: P, now: now() }).ops);
  check('picking "bare" after "lit" leaves {hours: 12} over the registry\'s defaults — the old clouds, ambient and fill are replaced, not merged', canon(sky()?.params) === canon({ ...SKY_DEFAULTS, hours: 12 }), canon(sky()?.params));   /* + the registry's defaults, written (shape audit 10-16) */
  check('…and the weather is still the storm', st().sky.weather === 'storm');
  check('a preset that names weather itself wins over the carried one', pickSky(st().sky, { hours: 3, weather: 'clear' }).weather === 'clear');
  check('an unknown preset is refused by name, nothing sent', worldPick(st(), 'sky', 'nope', { presets: P }).ops.length === 0 && /nope/.test(worldPick(st(), 'sky', 'nope', { presets: P }).errors[0]));

  console.log('  the ground and grass picks:');
  const G = scratchWorld('worldentity');
  const g = () => G.view();
  const pk = (kind: string, v: string) => { const r = worldPick(g(), kind, v, { pal: PAL, now: now() }); const s = G.sendAll(r.ops); if (!s.ok) check(`the door takes the ${kind} pick`, false, JSON.stringify(s.refused)); return r; };
  const shape = pk('shape', 'rugged');
  check('a ground pick is ONE set @world terrain', shape.ops.length === 1 && shape.ops[0].verb === 'set' && shape.ops[0].args.id === WORLD_ID && shape.ops[0].args.component === 'terrain', JSON.stringify(shape.ops));
  check('a shape on a world with no ground grows the panel\'s ground in that shape (the default tint)', g().terrain?.amplitude === PAL.shapes.rugged && g().terrain.layers[0].color === hexInt(PAL.tints.meadow.layer) && g().terrain.size === 160, canon(g().terrain));
  pk('tint', 'arid');
  check('…a tint pick changes the colour and keeps the shape', g().terrain.amplitude === PAL.shapes.rugged && g().terrain.layers[0].color === hexInt(PAL.tints.arid.layer), canon(g().terrain));
  G.call(...terrainReq({ ...g().terrain, size: 300 }));
  pk('shape', 'flat');
  check('…a shape pick keeps a hand-authored size', g().terrain.size === 300 && g().terrain.amplitude === PAL.shapes.flat);
  pk('plant', 'meadow');
  G.call(...grassReq({ ...g().grass, height: PAL.grassHeight.tall, density: PAL.grassDensity.lush }));
  pk('plant', 'tufts');
  check('…a planting pick replaces what grows but keeps the height and density dials', g().grass.species === PAL.plantings.tufts.args.species && g().grass.height === PAL.grassHeight.tall && g().grass.density === PAL.grassDensity.lush, canon(g().grass));
  const mow = pk('mow', '');
  check('…mow is delete @world grass, and clears the field', mow.ops[0]?.verb === 'delete' && mow.ops[0].args.component === 'grass' && g().grass === null, JSON.stringify([mow.ops, g().grass]));
  check('the panel\'s args and the World tiles\' are one recipe: terrainArgs = what groundpanel wrote',
    canon(terrainArgs(PAL, { seed: 7, shape: 'hills', tint: 'meadow' })) === canon({ seed: 7, size: 160, segments: 200, amplitude: PAL.shapes.hills, flatRadius: 16, layers: [{ color: hexInt(PAL.tints.meadow.layer), repeat: 16 }] })
    && canon(grassArgs(PAL, { ...paletteDefaults(PAL), plant: 'meadow' })) === canon({ ...PAL.plantings.meadow.args, height: PAL.grassHeight.meadow, density: PAL.grassDensity.normal }));
  { const night = { tints: { night: { layer: '#000000' } } }, t = terrainArgs(night, { tint: 'night' });
    check('a black tint is a tint: #000000 writes colour 0 on the layer', t.layers?.[0]?.color === 0, canon(t)); }
  check('weather picks are the authority\'s weather verb, and only real weathers', canon(worldPick(g(), 'weather', 'rain').ops) === canon([{ verb: 'weather', args: { weather: 'rain' } }]) && worldPick(g(), 'weather', 'hail').errors.length === 1);
}

// ------------------------------------------------------------ 3. edits, undo, the owner gate
console.log('\n3. the cards: their fields commit as door requests and read back (a sample of each card):');
{
  const W = scratchWorld('worldentity');
  W.call('sky', { hours: 9, rate: 24, clouds: 'cumulus' });
  W.call(...terrainReq(terrainArgs(PAL, { seed: 7, shape: 'hills', tint: 'meadow' })));
  W.call(...grassReq(grassArgs(PAL, { ...paletteDefaults(PAL), plant: 'meadow' })));
  const st = () => W.view();
  const sc = worldSchema(st(), { now: now() });
  const own = new Map<string, string>(); const bad: string[] = [];
  for (const sec of sc.sections.list) for (const a of sec.fields) { if (!fieldAt(sc, a)) bad.push(`${a} is no field`); if (own.has(a)) bad.push(`${a} twice`); own.set(a, sec.title); }
  check('six cards (Sky with its weather, Environment, Ground, Terrain, Grass, Trusted components — R 10-12, 12-23), every field address resolves and is owned once', canon(sc.sections.list.map((s: any) => s.title)) === canon(['Sky', 'Environment', 'Ground', 'Terrain', 'Grass', 'Trusted components']) && own.get('weather.state') === 'Sky' && !bad.length && own.size > 12, bad.join(' · '));
  // one edit is ONE request (inspect.js commitEdit / the agent's edit send OP.batch(ops)); `acts` counts what undo must take back
  const edit = (set: any) => {
    const r = worldEditOps(st(), set, { now: now() }); const was = JSON.parse(JSON.stringify(worldState(st())));
    const one = W.sendAll(r.ops); let acts = r.ops.length ? 1 : 0;
    // the gesture as one request was refused: send its ops one by one so the readback checks below still run
    if (!one.ok) { for (const o of r.ops) W.send(o); acts = r.ops.length; }
    return { ...r, was, one, acts };
  };
  const readBack = (addr: string) => fieldAt(worldSchema(st(), { now: now() }), addr)?.value;
  const e1 = edit({ 'sky.hours': 17, 'sky.clouds': 'cirrus', 'sky.ambient': '+=0.25' });
  check('three sky fields are ONE sky request, and the door takes it', e1.ops.length === 1 && e1.ops[0].verb === 'sky' && e1.one.ok, JSON.stringify([e1.ops, e1.one.refused]));
  check('…and read back as typed (hours 17 now, on a turning day)', Math.abs(readBack('sky.hours') - 17) < 0.05 && readBack('sky.clouds') === 'cirrus' && readBack('sky.ambient') === 1.25, `${readBack('sky.hours')} ${readBack('sky.clouds')} ${readBack('sky.ambient')}`);
  // the world's environment (its own component, 12-07): only the fields edited, merged; absent ones stay absent
  const e1e = edit({ 'environment.tonemapExposure': '+=0.25', 'environment.ambientLightSkyContribution': 0.5 });
  check('environment fields are ONE set @world environment, merged (only those fields), and the door takes it', e1e.ops.length === 1 && e1e.ops[0].verb === 'set' && e1e.ops[0].args.component === 'environment' && e1e.ops[0].args.merge === true && e1e.one.ok, JSON.stringify([e1e.ops, e1e.one.refused]));
  check('…read back as typed, merged onto the founding\'s Neutral, and nothing else is written into it', readBack('environment.tonemapExposure') === 1.25 && readBack('environment.ambientLightSkyContribution') === 0.5 && canon(st().environment) === canon({ tonemapMode: 'neutral', ...FOUNDED, tonemapExposure: 1.25, ambientLightSkyContribution: 0.5 }), canon(st().environment));
  // the ambient's colour is editable (without it the energy slider moves nothing: absent colour is black, Godot's default);
  // stored as every colour here is, 0xRRGGBB; and the fog's own can be handed back to the sky
  const e1c = edit({ 'environment.ambientLightColor': '#808080', 'environment.fogLightColor': '#ced7e2' }), c1 = { ...st().environment };
  const e1f = edit({ 'environment.fogFollowsSky': true }), f1 = { ...st().environment }, row = fieldAt(worldSchema(st(), { now: now() }), 'environment.ambientLightColor');
  const e1u = edit({ 'environment.ambientUnset': true }), u1 = { ...st().environment }; edit({ 'environment.ambientLightColor': '#808080' });
  check('the environment\'s colours are colour fields: #808080 is stored as 0x808080 and reads back so; "follow the sky" takes the fog\'s colour out again and leaves the rest; "take it away" unsets the ambient\'s, and no reset arrow offers black in its place',
    e1c.one.ok && c1.ambientLightColor === 0x808080 && c1.fogLightColor === 0xced7e2 && readBack('environment.ambientLightColor') === 0x808080 && e1f.one.ok && !('fogLightColor' in f1) && f1.ambientLightColor === 0x808080 && e1u.one.ok && !('ambientLightColor' in u1) && u1.ambientLightEnergy === 1 && row.def === undefined,
    JSON.stringify({ errors: [e1c.errors, e1f.errors, e1u.errors], c1, f1, u1, row, now: st().environment }));
  // the default floor (@world.ground): one enum, one set
  const fl0 = readBack('ground.style'), e1fl = edit({ 'ground.style': 'plain' }), e1flx = edit({ 'ground.style': 'grass' });
  check('ground.style is an enum row reading the founding\'s tiles; a pick is one set, taken and read back; an unknown style is refused before sending',
    fl0 === 'tiles' && e1fl.one.ok && e1fl.ops.length === 1 && canon(st().ground) === canon({ style: 'plain' }) && readBack('ground.style') === 'plain' && e1flx.errors.length === 1 && !e1flx.ops.length, JSON.stringify([fl0, e1fl, e1flx.errors]));
  // the tone curve (environment.tonemapMode): an enum row of the registry's five, absent shown as aces; a pick is one merge
  const tmF = fieldAt(worldSchema(st(), { now: now() }), 'environment.tonemapMode');
  const e1t = edit({ 'environment.tonemapMode': 'agx' }), e1x = edit({ 'environment.tonemapMode': 'filmic' });
  check('environment.tonemapMode is an enum row (linear | reinhard | aces | agx | neutral; a new world shows its founding\'s neutral, absent reads aces); a pick is one merge, read back; filmic is refused before sending',
    tmF?.t === 'enum' && canon(tmF.options?.map((o: any) => o.v)) === canon(['linear', 'reinhard', 'aces', 'agx', 'neutral']) && tmF.value === 'neutral' && tmF.def === 'aces'
      && e1t.one.ok && e1t.ops.length === 1 && e1t.ops[0].args.merge === true && st().environment?.tonemapMode === 'agx' && readBack('environment.tonemapMode') === 'agx' && e1x.errors.length === 1 && !e1x.ops.length,
    JSON.stringify({ tmF, errs: e1x.errors, env: st().environment }));
  // glow: a check (glowEnabled, absent off), Godot's numbers, the blend mode an enum; one merge
  const sg = worldSchema(st(), { now: now() }), gf = (k: string) => fieldAt(sg, `environment.${k}`);
  const e1g = edit({ 'environment.glowEnabled': true, 'environment.glowIntensity': 0.8, 'environment.glowBlendMode': 'additive', 'environment.glowHdrThreshold': 0.9 });
  check('environment glow rows: glowEnabled a check (off when absent), intensity 0.3 / threshold 1 / cap 12 shown when absent, strength dragged 0.8..1.25 and typed up to 2, blend mode additive | screen (screen); an edit is one merge, read back',
    gf('glowEnabled')?.t === 'check' && gf('glowEnabled')?.value === false && gf('glowIntensity')?.value === 0.3 && gf('glowHdrThreshold')?.value === 1 && gf('glowHdrLuminanceCap')?.value === 12 && gf('glowStrength')?.value === 1 && gf('glowStrength')?.softMin === 0.8 && gf('glowStrength')?.softMax === 1.25 && gf('glowStrength')?.max === 2 && gf('glowBloom')?.value === 0 && gf('glowHdrScale')?.value === 2
      && canon(gf('glowBlendMode')?.options?.map((o: any) => o.v)) === canon(['additive', 'screen']) && gf('glowBlendMode')?.value === 'screen'
      && e1g.one.ok && e1g.ops.length === 1 && st().environment?.glowEnabled === true && st().environment?.glowIntensity === 0.8 && st().environment?.glowBlendMode === 'additive' && readBack('environment.glowEnabled') === true,
    JSON.stringify({ f: ['glowEnabled', 'glowIntensity', 'glowBlendMode'].map(gf), errs: e1g.errors, env: st().environment }));
  // auto exposure: a check (autoExposureEnabled, absent off), Godot 3's numbers shown when absent; one merge
  const sa = worldSchema(st(), { now: now() }), af = (k: string) => fieldAt(sa, `environment.${k}`);
  const e1a = edit({ 'environment.autoExposureEnabled': true, 'environment.autoExposureScale': 0.6, 'environment.autoExposureMaxLuma': 4 });
  check('environment auto exposure rows: autoExposureEnabled a check (off when absent), scale 0.4 / speed 0.5 / min luma 0.16 / max luma 8 shown when absent, the registry\'s limits; an edit is one merge, read back',
    af('autoExposureEnabled')?.t === 'check' && af('autoExposureEnabled')?.value === false && af('autoExposureScale')?.value === 0.4 && af('autoExposureSpeed')?.value === 0.5 && af('autoExposureMinLuma')?.value === 0.16 && af('autoExposureMaxLuma')?.value === 8
      && af('autoExposureScale')?.min === 0.01 && af('autoExposureMaxLuma')?.max === 16
      && e1a.one.ok && e1a.ops.length === 1 && st().environment?.autoExposureEnabled === true && st().environment?.autoExposureScale === 0.6 && st().environment?.autoExposureMaxLuma === 4 && readBack('environment.autoExposureEnabled') === true,
    JSON.stringify({ f: ['autoExposureEnabled', 'autoExposureScale', 'autoExposureMaxLuma'].map(af), errs: e1a.errors, env: st().environment }));
  // ambient occlusion: a check (ssaoEnabled, absent off), Godot's numbers shown when absent; one merge
  const so = worldSchema(st(), { now: now() }), of = (k: string) => fieldAt(so, `environment.${k}`);
  const e1o = edit({ 'environment.ssaoEnabled': true, 'environment.ssaoRadius': 0.5, 'environment.ssaoPower': 2 });
  check('environment ambient occlusion rows: ssaoEnabled a check (off when absent), radius 1 / intensity 2 / power 1.5 shown when absent, the registry\'s limits; an edit is one merge, read back',
    of('ssaoEnabled')?.t === 'check' && of('ssaoEnabled')?.value === false && of('ssaoRadius')?.value === 1 && of('ssaoIntensity')?.value === 2 && of('ssaoPower')?.value === 1.5
      && of('ssaoRadius')?.min === 0.01 && of('ssaoIntensity')?.max === 16
      && e1o.one.ok && e1o.ops.length === 1 && st().environment?.ssaoEnabled === true && st().environment?.ssaoRadius === 0.5 && st().environment?.ssaoPower === 2 && readBack('environment.ssaoEnabled') === true,
    JSON.stringify({ f: ['ssaoEnabled', 'ssaoRadius', 'ssaoIntensity'].map(of), errs: e1o.errors, env: st().environment }));
  // indirect light: a check (ssilEnabled, absent off), Godot's numbers shown when absent; one merge
  const si = worldSchema(st(), { now: now() }), ilf = (k: string) => fieldAt(si, `environment.${k}`);
  const e1i = edit({ 'environment.ssilEnabled': true, 'environment.ssilRadius': 2 });
  check('environment indirect light rows: ssilEnabled a check (off when absent), radius 5 / intensity 1 / normal rejection 1 shown when absent, the registry\'s limits; an edit is one merge, read back',
    ilf('ssilEnabled')?.t === 'check' && ilf('ssilEnabled')?.value === false && ilf('ssilRadius')?.value === 5 && ilf('ssilIntensity')?.value === 1 && ilf('ssilNormalRejection')?.value === 1
      && ilf('ssilNormalRejection')?.max === 1 && e1i.one.ok && e1i.ops.length === 1 && st().environment?.ssilEnabled === true && st().environment?.ssilRadius === 2 && readBack('environment.ssilEnabled') === true,
    JSON.stringify({ f: ['ssilEnabled', 'ssilRadius', 'ssilNormalRejection'].map(ilf), errs: e1i.errors, env: st().environment }));
  const e2 = edit({ 'terrain.amplitude': '*=2', 'terrain.color': '#112233', 'grass.density': 1.4, 'weather.state': 'rain' });
  check('ground, grass and weather edits: one set terrain, one set grass, one weather request', canon(e2.ops.map((o: any) => o.verb === 'set' ? `set ${o.args.component}` : o.verb).sort()) === canon(['set grass', 'set terrain', 'weather']), JSON.stringify(e2.ops));
  check('…and the door takes the edit as ONE request (one act, one undo)', e2.one.ok, JSON.stringify(e2.one.refused));
  check('…read back as typed', readBack('terrain.amplitude') === PAL.shapes.hills * 2 && readBack('terrain.color') === 0x112233 && readBack('grass.density') === 1.4 && readBack('weather.state') === 'rain'
    && st().terrain.size === 160 && st().terrain.layers[0].repeat === 16, canon(st().terrain));
  const undo = (e: any) => { let ok = true; for (let i = 0; i < e.acts; i++) ok = W.call('undo', {}).ok && ok; return ok; };
  const u2 = undo(e2);
  check('the door\'s undo puts the ground and grass back exactly, and the weather back', u2 && canon(st().terrain) === canon(e2.was.terrain) && canon(st().grass) === canon(e2.was.grass) && (st().sky.weather ?? 'clear') === (e2.was.sky.weather ?? 'clear'), JSON.stringify([st().terrain, st().sky.weather]));
  const e3 = edit({ 'grass.mow': true });
  check('grass.mow mows (delete @world grass); undo grows the same field back', e3.ops[0]?.verb === 'delete' && st().grass === null && (undo(e3), canon(st().grass) === canon(e3.was.grass)), JSON.stringify(e3.ops));
  check('grass.mow on a world with nothing growing sends nothing', (() => { const M = scratchWorld('worldentity'); return worldEditOps(M.view(), { 'grass.mow': true }, { now: now() }).ops.length === 0; })());
  const e4 = edit({ 'sky.tz': 'America/Los_Angeles' });
  check('a timezone (sky.tz; R 10-17: was sky.clock real) → the hour becomes read-only and says whose clock it is (the rate row isn\'t checked here)', fieldAt(worldSchema(st(), { now: now() }), 'sky.hours')?.disabled === true && /Los_Angeles/.test(fieldAt(worldSchema(st(), { now: now() }), 'sky.hours')?.hint ?? '') && e4.ops[0].args.tz === 'America/Los_Angeles' && e4.one.ok);
  edit({ 'sky.tz': 'new york' }); const city = st().sky?.tz, none = worldEditOps(st(), { 'sky.tz': 'PST' }, { now: now() });
  check('a city alone is enough, and a name nobody knows is said so instead of being stored', city === 'America/New_York' && !none.ops?.length && /no place called/.test(none.errors?.join() ?? ''), JSON.stringify([city, none]));
  edit({ 'sky.system': 'skymesh' }); const plain = worldSchema(st(), { now: now() });
  check('a sky says its kind and can be switched; the default one has no clouds to pick and no weather', fieldAt(plain, 'sky.system')?.value === 'skymesh' && st().sky?.system === 'skymesh' && /default sky/.test(fieldAt(plain, 'sky.clouds')?.hint) && !fieldAt(plain, 'weather.state'), JSON.stringify(st().sky));
  edit({ 'sky.system': 'eidoverse' });
  const e5 = edit({ 'sky.tz': '' });
  check('…and an empty timezone (was sky.clock authored) hands the parked rated clock back (rate 24)', st().sky.clock === undefined && st().sky.rate === 24 && e5.errors.length === 0 && e5.one.ok, canon(st().sky));
  check('a refused edit says why and sends nothing for it (unknown field, bad enum, bad colour); the good edit beside them still goes', (() => {
    const r = worldEditOps(st(), { 'sky.nope': 1, 'sky.clouds': 'fluffy', 'terrain.color': 'red', 'weather.state': 'rain' }, { now: now() });
    return r.errors.length === 3 && r.ops.length === 1 && r.ops[0].verb === 'weather';
  })());
  const ro = worldSchema(st(), { now: now(), mayShape: false, mayGround: false });
  check('the gates: for someone known to hold neither editWorld nor build every field is read-only, saying which it takes, and an edit or a pick sends nothing',
    ro.groups.every((g: any) => g.fields.filter((f: any) => f.k != null).every((f: any) => f.disabled && (g.group === 'terrain' ? /build/ : /owner/).test(f.hint)))
    && worldEditOps(st(), { 'sky.hours': 3 }, { mayShape: false }).ops.length === 0 && worldPick(st(), 'sky', 'golden', { presets: PRESETS, mayShape: false }).ops.length === 0
    && worldEditOps(st(), { 'terrain.amplitude': 3 }, { mayGround: false }).ops.length === 0 && worldPick(st(), 'shape', 'hills', { pal: PAL, mayGround: false }).ops.length === 0);
  const rb = worldSchema(st(), { now: now(), mayShape: false, mayGround: true });
  check('…the ground is a builder\'s: with build and no editWorld the Terrain card is open, a terrain edit and a shape pick go, and the sky, weather and grass stay read-only',
    rb.groups.every((g: any) => g.fields.filter((f: any) => f.k != null).every((f: any) => (g.group === 'terrain' ? !f.disabled : f.disabled)))
    && worldEditOps(st(), { 'terrain.amplitude': 3 }, { mayShape: false, mayGround: true }).ops.length === 1 && worldPick(st(), 'shape', 'hills', { pal: PAL, mayShape: false, mayGround: true }).ops.length === 1
    && worldEditOps(st(), { 'grass.density': 1 }, { mayShape: false, mayGround: true }).ops.length === 0);
  W.call('set', { id: WORLD_ID, component: 'roles:bob', value: { role: 'builder' } });
  const asBob = W.send(worldEditOps(st(), { 'sky.hours': 3 }, { now: now() }).ops[0], {}, 'bob');
  check('…and the door is the gate: a builder\'s sky request is refused (rights)', asBob.ok === false && asBob.refused?.code === 'rights', JSON.stringify(asBob));
  const ampBefore = st().terrain.amplitude, bobOps = worldEditOps(st(), { 'terrain.amplitude': '+=1' }, { now: now() }).ops;
  const bobGround = W.send(bobOps[0], {}, 'bob');
  check('…while a builder\'s terrain request is written (one request, not the harness\'s no-op, and the relief moved)', bobOps.length === 1 && bobGround.ok === true && bobGround.noop !== true && st().terrain.amplitude === ampBefore + 1, JSON.stringify([bobOps.length, bobGround.refused ?? null, st().terrain.amplitude]));
  check('unknown rights disable nothing (the door decides, as for things)', worldSchema(st(), { now: now() }).groups.every((g: any) => g.fields.every((f: any) => !f.disabled || /clock is real/.test(f.hint ?? ''))));
  const txt = describeSchema(sc, { verbsHint: false });
  check('describeSchema reads it (what an agent\'s inspect prints)', /sky\.hours = /.test(txt) && /weather\.state = /.test(txt) && /terrain\.amplitude = /.test(txt) && /grass\.mow: action/.test(txt), txt.slice(0, 200));
  const empty = worldSchema(emptyView(), {});
  check('an empty world still shows six cards, defaults marked, saying how to grow ground and grass', empty.sections.list.length === 6 && empty.sections.list.every((s: any) => s.present === false)
    && /Build ▸ World/.test(empty.sections.list.find((s: any) => s.type === 'Terrain').info[0][1]));
}

// ------------------------------------------------------------ 4. the text tier
console.log('\n4. the text tier (mcpl/tools.ts): inspect, edit and hierarchy speak @world:');
{
  const { WorldAgent } = await import('../../mcpl/agent.ts');
  const { HANDLERS } = await import('../../mcpl/tools.ts');
  const W = scratchWorld('worldentity');
  W.call('sky', { hours: 17.6, clouds: 'cumulus' });
  W.call(...terrainReq(terrainArgs(PAL, { seed: 7, shape: 'hills', tint: 'meadow' })));
  W.call('create', { id: 'pivot', components: { transform: { pos: [1, 0, 1] } } });
  const ag = new WorldAgent({ url: noWorldUrl(), name: 'eye' });
  const A = ag as any;
  // the agent's world is the view; its door is this scratch world's real door (dry runs answered by the door itself)
  const sync = () => { A.st = W.view(); A.replica = { st: W.state() }; A.reconcileFromFold(); };   // componentsOf (edit's expect pins) reads the replica's state
  sync();
  A.door = async (verb: string, args: any) => W.call(verb, args);
  // edit goes sendOps → request, which answers not-joined for an agent that never joined: answer it from the same door (#260 house I457)
  A.request = async (verb: string, args: any) => W.call(verb, args);
  const out = (r: any) => (r?.content ?? []).map((c: any) => c.text).join('\n');
  A.myRights = { permissions: ["build", "inspect", "editWorld"] };   // inspect @world is inspection (mcpl/tools.ts inspect)
  const insp = out(await HANDLERS.inspect(ag as any, { id: WORLD_ID }));
  check('inspect @world: its components and its fields by address (five sampled), the environment\'s as stored', /\[@world\] the world entity/.test(insp) && /components: Sky, Environment, Ground, Terrain, Grass \(none\)/.test(insp) && /environment\.tonemapMode = neutral/.test(insp) && /sky\.clouds = cumulus/.test(insp) && /terrain\.amplitude = 2\.6/.test(insp), insp.slice(0, 300));
  const one = out(await HANDLERS.edit(ag as any, { id: WORLD_ID, set: { 'sky.hours': 6 }, dry: true }));
  check('edit @world (dry), one group: the sky tool carrying everything standing, and the door answers the dry run', /would send sky \{"hours":6,"clouds":"cumulus"[,}]/.test(one) && !/refused/.test(one), one);
  const ed = out(await HANDLERS.edit(ag as any, { id: WORLD_ID, set: { 'sky.hours': 6, 'terrain.amplitude': '+=1' }, dry: true }));
  check('edit @world (dry), two groups: ONE request with the sky verb and set terrain (amplitude 3.6)', /would send batch .*"verb":"sky".*"hours":6.*"component":"terrain".*"amplitude":3\.6/.test(ed), ed);
  // reported 2026-10-06 as refused (sky couldn't go in a batch); answered by the real door it is accepted
  check('…and the door accepts that request (the sky tool inside a batch)', !/refused|can't go in a batch/.test(ed), ed);
  const bad = out(await HANDLERS.edit(ag as any, { id: WORLD_ID, set: { 'pos.x': 1 }, dry: true }));
  check('…an address the world has not is refused by name', /refused: pos\.x: no such field on @world/.test(bad), bad);
  const wet = out(await HANDLERS.edit(ag as any, { id: WORLD_ID, set: { 'terrain.amplitude': '+=1' } }));
  sync();
  check('edit @world for real: the door accepts it and the world reads back the new amplitude', /the authority accepted it/.test(wet) && A.st.terrain?.amplitude === 3.6, wet);
  const hier = out(await HANDLERS.hierarchy(ag as any, {}));
  check('hierarchy pins the world first, then the things', /^\[@world\] World — sky /.test(hier) && hier.split('\n').slice(1).some((l: string) => /\[pivot\]/.test(l)), hier.split('\n').slice(0, 2).join(' / '));
  const filtered = out(await HANDLERS.hierarchy(ag as any, { filter: 'zzz' }));
  check('…even under a filter that matches nothing else', /^\[@world\]/.test(filtered) && /no placed thing matches "zzz"/.test(filtered), filtered);
}

// ------------------------------------------------------------ house review of #260, client/lib I95
// Removing Weather (the Hierarchy row's ✕, edit/panels.js removeEnv) wrote `weather.state: clear`: under a forecast that is
// a manual override the next segment undoes, so the Weather never went. `weather.remove` takes the weather off: the forecast stops too (a sky request that keeps
// every sky field but the weather's), and Ctrl+Z (the door's undo) brings the forecast back. With no forecast it is the
// clear weather it always was.
// Mutation (must go red): in shared/worldentity.js make weather.remove send weatherOp('clear') under a forecast too.
console.log('\nI95. removing the Weather removes it, forecast and all:');
{
  const W = scratchWorld('worldentity');
  const s0 = W.call('sky', { hours: 8, clouds: 'stratus', ambient: 0.7, weather: 'storm', forecast: { seed: 7, states: ['clear', 'rain'], dwell: [600, 1800], transition: 45 } });
  check('(setup) a sky with a storm and a forecast', s0.ok && !!W.view().sky.forecast, JSON.stringify(s0.refused));
  const sch = worldSchema(W.view(), { now: Date.now() });
  check('the Weather card offers remove', fieldAt(sch, 'weather.remove')?.t === 'btn', JSON.stringify(fieldAt(sch, 'weather.remove')));
  const r = worldEditOps(W.view(), { 'weather.remove': true }, { now: Date.now() });
  check('under a forecast it is ONE sky request, with no forecast and no weather in it', r.errors.length === 0 && r.ops.length === 1 && r.ops[0].verb === 'sky' && r.ops[0].args.forecast === undefined && r.ops[0].args.weather === undefined, JSON.stringify(r));
  const sent = W.sendAll(r.ops);
  const sky = W.view().sky;
  check('the door takes it: no forecast, clear, and the sky\'s own fields kept', sent.ok && !sky.forecast && (sky.weather ?? 'clear') === 'clear' && sky.clouds === 'stratus' && sky.ambient === 0.7, JSON.stringify([sent.refused, sky]));
  check('…and the Weather row has nothing to remove', fieldAt(worldSchema(W.view(), { now: Date.now() }), 'weather.remove') == null);
  check('the door\'s undo brings the forecast back', W.call('undo', {}).ok && !!W.view().sky?.forecast && W.view().sky?.weather === 'storm', JSON.stringify(W.view().sky));
  const M = scratchWorld('worldentity'); M.call('weather', { weather: 'rain' });
  const r2 = worldEditOps(M.view(), { 'weather.state': 'clear' }, { now: Date.now() });
  check('with no forecast there is nothing to stop: clear is picked like any other, and no button offers it twice', !fieldAt(worldSchema(M.view(), { now: Date.now() }), 'weather.remove') && canon(r2.ops) === canon([{ verb: 'weather', args: { weather: 'clear' } }]), JSON.stringify(r2));
}

// 12-23 (R): rain could be on or off and nothing between
console.log('\nthe Weather has a strength:');
{
  const W = scratchWorld('worldentity'), at = () => W.view().sky?.ts ?? Date.now(), K = () => fieldAt(worldSchema(W.view(), { now: at() }), 'weather.weatherK'), set = (e: any) => { const r = worldEditOps(W.view(), e, { now: at() }); W.sendAll(r.ops); return r; };
  W.call('sky', { hours: 8, clouds: 'stratus' });
  check('clear weather has none to set', K() == null);
  set({ 'weather.state': 'rain' });
  check('rain starts at 1', K()?.value === 1, JSON.stringify(K()));
  const r = set({ 'weather.weatherK': 0.4 });
  check('its strength is one weather request that keeps the kind', canon(r.ops) === canon([{ verb: 'weather', args: { weather: 'rain', weatherK: 0.4 } }]) && K()?.value === 0.4 && W.view().sky.weather === 'rain' && W.view().sky.clouds === 'stratus', JSON.stringify([r, W.view().sky]));
  W.call('sky', { hours: 8, forecast: { seed: 7, states: ['rain'], dwell: [600, 1800], transition: 1 } });
  set({ 'weather.weatherK': 0.7 });
  check('under a forecast it holds until the next segment, as a pick does', W.view().sky.override?.state === 'rain' && W.view().sky.override?.k === 0.7 && K()?.value === 0.7, JSON.stringify(W.view().sky));
}

{ const at = (sky: any) => describeWorld({ sky }, 0, { presets: {}, clock: false }), stored = { clouds: 'cumulus', weather: 'rain', hours: 12, rate: 0, ts: 0 };
  check("a world on the default sky is not said to have the clouds and rain it kept from Eanpa Sky", /cumulus/.test(at(stored)) && /rain/.test(at(stored)) && !/cumulus|rain/.test(at({ ...stored, system: 'skymesh' })), [at(stored), at({ ...stored, system: 'skymesh' })]); }

S.done();
