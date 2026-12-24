// environment-realizer-test — the world-scope realizer (client/lib/realize/environment.js) hands world.js what the fold says,
// including what it no longer says (house review of #260, client/lib I8, I55).
//   BUN_RUNTIME_TRANSPILER_CACHE_PATH=0 bun test/client/environment-realizer-test.ts
// world.js (the builders) is stood in and records each call; state.js and the realizer are real.
// Mutation (must go red): in environment.js make groundArgs return null without st.terrain (I8), or apply terrain/grass in
// reconcileEnvironment only when present (I55); make skyOf answer a clear day over a terrain
// (CS1, CS2); go by environment.tonemapMode in plainGroundOf (PG1, PG3).
import { mock } from 'bun:test';
import { fileURLToPath } from 'node:url';
const calls: [string, any][] = [];
mock.module(fileURLToPath(new URL('../../client/lib/world.js', import.meta.url)), () => ({
  applyTerrainState: (a: any) => calls.push(['terrain', a]), applyGrassState: (a: any) => calls.push(['grass', a]),
  applySkyFolded: (a: any) => calls.push(['sky', a]), applyEnvironmentState: (a: any) => calls.push(['env', a]), applyAssetState: (a: any) => calls.push(['asset', a]), applyGroundLook: (a: any) => calls.push(['look', a]), previewLook: (k: string, a: any) => calls.push(['preview', [k, a]]),
}));
const S: any = await import('../../client/lib/state.js');
const { emptyView, viewState } = await import('../../shared/protocol/view.js');
const { initEnvironmentRealizer } = await import('../../client/lib/realize/environment.js');
initEnvironmentRealizer();

let pass = 0, fail = 0;
const check = (name: string, ok: boolean, detail = '') => { if (ok) pass++; else fail++; console.log(`${ok ? '✓' : '✗'} ${name}${!ok && detail ? `  — ${detail}` : ''}`); };
const last = (k: string) => calls.filter(([c]) => c === k).at(-1);
const water = { level: 0.4, color: 0x2a6f8f };

// I8: water in a world with no terrain reaches the ground's builder (the flat ground), at join and when it changes
calls.length = 0; S.hydrate({ ...emptyView(), water });
check('a flat world with water: the join hands the ground builder its water', JSON.stringify(last('terrain')?.[1]) === JSON.stringify({ stageFloor: true, water }), JSON.stringify(calls));
calls.length = 0; S.applyView({ ...emptyView(), water: { ...water, level: 0.8 } });
check('…and a water change in a flat world does too', JSON.stringify(last('terrain')?.[1]) === JSON.stringify({ stageFloor: true, water: { ...water, level: 0.8 } }), JSON.stringify(calls));
calls.length = 0; S.applyView({ ...emptyView(), terrain: { size: 160 }, water });
check('with terrain, the water rides on the terrain\'s args as before', JSON.stringify(last('terrain')?.[1]) === JSON.stringify({ size: 160, water }), JSON.stringify(calls));

// the world's environment (12-07): the join and a change hand it over; a world without one hands null (every field as before)
const env = { tonemapExposure: 1.4, ambientLightSkyContribution: 0.5 };
calls.length = 0; S.hydrate({ ...emptyView(), environment: env });
check('a join with an environment hands it to the renderer', JSON.stringify(last('env')?.[1]) === JSON.stringify(env), JSON.stringify(calls));
calls.length = 0; S.applyView({ ...emptyView(), environment: { ...env, fogDensity: 0.03 } });
check('…a change hands the new one, and nothing else is rebuilt (no sky, no ground)', JSON.stringify(last('env')?.[1]) === JSON.stringify({ ...env, fogDensity: 0.03 }) && !last('sky') && !last('terrain'), JSON.stringify(calls));
calls.length = 0; S.preview('bob', '@world', { environment: { fogDensity: 0.05 } }); const seenDrag = [last('preview')?.[1], last('env')];
S.endPreview('bob', '@world');
check('an environment being dragged is a preview, never handed over as the log\'s; let go, the log\'s is', JSON.stringify(seenDrag) === JSON.stringify([['environment', { fogDensity: 0.05 }], undefined]) && JSON.stringify(last('env')?.[1]) === JSON.stringify({ ...env, fogDensity: 0.03 }), JSON.stringify(calls));
S.applyView({ ...emptyView(), terrain: { size: 160 }, grass: { density: 1 }, water }); calls.length = 0; S.preview('bob', '@world', { terrain: { size: 90 }, grass: { density: 2 } });
const dragged = JSON.stringify(calls); calls.length = 0; S.endPreview('bob', '@world');
check('…and so are the ground (with the world\'s water) and the grass; let go with nothing written, both get the log\'s', dragged === JSON.stringify([['preview', ['terrain', { size: 90, water }]], ['preview', ['grass', { density: 2 }]]]) && JSON.stringify([last('terrain')?.[1], last('grass')?.[1]]) === JSON.stringify([{ size: 160, water }, { density: 1 }]), dragged + JSON.stringify(calls));
calls.length = 0; S.hydrate(emptyView());
check('…and a rejoin with no environment hands null, so the last world\'s look does not linger', last('env') !== undefined && last('env')![1] === null, JSON.stringify(calls));

// OS1: a world stored before `environment` existed keeps its look: the view (view.js environmentWithOldSky) reads the sky's old
// exposure and fog where the environment sets no field for them. Mutation: drop that line from viewState.
const view = (c: any) => viewState({ entities: { '@world': { born: 0, c } } });
const prod = { hours: 12, exposure: 1, fog: 0.444 }, seen: any[] = [];   // the one hosted world with a tuned look (read from production, 12-21)
for (const c of [{ sky: prod }, { sky: { ...prod, exposure: 1.4 }, environment: { tonemapExposure: 0.7, tonemapMode: 'agx' } }, { sky: { exposure: 1.4 } }]) { S.hydrate(view(c)); seen.push(last('env')?.[1]); }
S.hydrate(view({ sky: prod })); calls.length = 0; S.applyView(view({ sky: { hours: 12 } }));
check('OS1 a stored sky\'s fog 0.444 reaches the renderer as fogDensity 0.007992 (× 0.018) and its exposure as tonemapExposure; a field the environment sets wins; a sky that drops them takes the look back at once',
  JSON.stringify(seen) === JSON.stringify([{ fogDensity: 0.007992 }, { tonemapExposure: 0.7, tonemapMode: 'agx', fogDensity: 0.007992 }, { tonemapExposure: 1.4 }]) && last('env')?.[1] === null, JSON.stringify({ seen, after: last('env') }));

// I55: a (re)join whose fold has no terrain or grass any more clears them, instead of keeping the last session's
S.hydrate({ ...emptyView(), terrain: { size: 160 }, grass: { density: 1 } });
calls.length = 0; S.hydrate(emptyView());
check('a rejoin with no terrain hands the builder null (the stage floor returns)', last('terrain') !== undefined && last('terrain')![1] === null, JSON.stringify(calls));
check('…and with no grass, a mow', JSON.stringify(last('grass')?.[1]) === JSON.stringify({ clear: true }), JSON.stringify(calls));

// CS: a world with no sky of its own is drawn with no sky at all, hills or not (the construct: the sky builder is handed
// null, which takes a drawn sky down); a sky of its own is always the one drawn
const noon = { hours: 12, rate: 0 };
calls.length = 0; S.hydrate(emptyView()); const bare = last('sky')?.[1];
S.hydrate({ ...emptyView(), terrain: { kind: 'flat', height: 2 } }); const flat = last('sky')?.[1];
S.hydrate({ ...emptyView(), terrain: { size: 160 } }); const hills = last('sky')?.[1];
S.hydrate({ ...emptyView(), sky: noon }); const own = last('sky')?.[1];
check('CS1 no sky stored: no sky is drawn, on level ground or hills; a sky of its own: that sky',
  last('sky') !== undefined && bare === null && flat === null && hills === null && JSON.stringify(own) === JSON.stringify(noon), JSON.stringify({ bare, flat, hills, own }));
S.hydrate({ ...emptyView(), sky: noon, terrain: { size: 160 } }); calls.length = 0; S.applyView({ ...emptyView(), terrain: { size: 160 } });
check('CS2 a sky deleted over hills is gone, at once', calls.some(([c]) => c === 'sky') && last('sky')![1] === null, JSON.stringify(calls));

// PG: a world made before the tiled ground keeps the plain one under its own sky. What marks a new world is the ground its founding
// stores (@world.ground), and nothing in `environment` moves the floor: a curve picked, changed or cleared, or the whole of it gone
const look = (c: any) => { calls.length = 0; S.hydrate(view(c)); return last('look')?.[1]; }, neutral = { tonemapMode: 'neutral' }, tiles = { style: 'tiles' };
const pg = { old: look({ sky: noon }), fogged: look({ sky: prod }), newWorld: look({ sky: noon, environment: neutral, ground: tiles }), noSky: look({}), hills: look({ sky: noon, terrain: { size: 160 } }), flat: look({ sky: noon, terrain: { kind: 'flat', height: 2 } }), chosen: look({ sky: noon, ground: { style: 'plain' } }) };
check('PG1 an old world with a sky and level ground stands on the plain ground; a new one, one with no sky, and one with a terrain do not; a stored plain is plain',
  JSON.stringify(pg) === JSON.stringify({ old: true, fogged: true, newWorld: false, noSky: false, hills: false, flat: true, chosen: true }), JSON.stringify(pg));
{ const after = (from: any, to: any) => { S.hydrate(view(from)); S.applyView(view(to)); return last('look')?.[1]; };   // the floor drawn last, whether or not the change drew it again
  const got = { oldPicks: after({ sky: noon }, { sky: noon, environment: neutral }), oldWeather: after({ sky: prod }, { sky: { hours: 12, weather: 'rain' }, environment: { fogDensity: 0.007992 } }),
    newClears: after({ sky: noon, environment: neutral, ground: tiles }, { sky: noon, ground: tiles }), newOther: after({ sky: noon, environment: neutral, ground: tiles }, { sky: noon, environment: { fogDensity: 0.03 }, ground: tiles }),
    laid: after({ sky: noon }, { sky: noon, ground: tiles }) };
  check('PG3 a tone curve picked in an old world, or cleared (alone or with the whole environment) in a new one, leaves the floor as it was; so does a weather change; storing the tiles changes it at once',
    JSON.stringify(got) === JSON.stringify({ oldPicks: true, oldWeather: true, newClears: false, newOther: false, laid: false }), JSON.stringify(got)); }

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
