import * as OP from './requests.js';
import { RECORDS } from './components.js';
import { WEATHERS, CLOUDS, hoursAt, ratedHoursAt, effectiveSky } from './forecast.js';
import { terrainArgs, grassArgs, groundChoice, paletteDefaults } from './ground-defs.js';
import { fieldAt, parseEntry, limitsOf } from './edit-schema.js';
import { R2D } from './euler.js';
import { isGradient } from './gradient.js';
import { TRUSTED } from './drafts.js';
import { COMPONENTS as SPEC, materialize } from './protocol/component-spec.js';
import { isObj } from './protocol/is.js';

export const WORLD_ID = '@world';
export const isWorldId = (id) => id === WORLD_ID;

const WEATHER_KEYS = ['weather', 'weatherIntensity', 'transition', 'forecast', 'override'];
const SKY_STAMPS = ['ts', 'seq', 'by'];
const DEFAULT_TZ = 'America/Los_Angeles';

const pick = (o, keys) => Object.fromEntries(keys.filter((k) => o[k] !== undefined).map((k) => [k, o[k]]));
const omit = (o, keys) => Object.fromEntries(Object.entries(o).filter(([k]) => !keys.includes(k)));
const round = (v, dp = 3) => +(+v).toFixed(dp);
const clone = (v) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));

/** The world's part of the fold, absent = null (the fold's own empty value). */
export function worldState(st) {
  return { sky: st?.sky ?? null, environment: st?.environment ?? null, ground: st?.ground ?? null, terrain: st?.terrain ?? null, grass: st?.grass ?? null };
}

/** Read the fold's world as an entity: { id, components: [{type, key, params}], stamps }.
 *  `key` names the fold slot a component lives in (sky / environment / ground / terrain / grass). Sky and
 *  Weather share state.sky and partition its keys; a slot holding something that is
 *  not an object (no verb writes one, but a log is a log) rides `raw`, verbatim. */
export function worldComponents(st) {
  const { sky, environment, ground, terrain, grass } = worldState(st);
  const components = [];
  const stamps = {};
  if (isObj(sky)) {
    components.push({ type: 'Sky', key: 'sky', params: omit(sky, [...WEATHER_KEYS, ...SKY_STAMPS]) });
    const w = pick(sky, WEATHER_KEYS);
    if (Object.keys(w).length) components.push({ type: 'Weather', key: 'sky', params: w });
    const s = pick(sky, SKY_STAMPS);
    if (Object.keys(s).length) stamps.sky = s;
  } else if (sky != null) components.push({ type: 'Sky', key: 'sky', raw: sky });
  if (environment != null) components.push(isObj(environment) ? { type: 'Environment', key: 'environment', params: { ...environment } } : { type: 'Environment', key: 'environment', raw: environment });
  if (ground != null) components.push(isObj(ground) ? { type: 'Ground', key: 'ground', params: { ...ground } } : { type: 'Ground', key: 'ground', raw: ground });
  if (terrain != null) components.push(isObj(terrain) ? { type: 'Terrain', key: 'terrain', params: { ...terrain } } : { type: 'Terrain', key: 'terrain', raw: terrain });
  if (grass != null) components.push(isObj(grass) ? { type: 'Grass', key: 'grass', params: { ...grass } } : { type: 'Grass', key: 'grass', raw: grass });
  return { id: WORLD_ID, components, stamps };
}

/** Write the world entity back in the fold's spelling: the exact inverse of
 *  worldComponents (canon-equal to worldState(st) for every state). */
export function worldOf({ components = [], stamps = {} } = {}) {
  const out = { sky: null, environment: null, ground: null, terrain: null, grass: null };
  for (const c of components) {
    if ('raw' in c) { out[c.key] = c.raw; continue; }
    switch (c.type) {
      case 'Sky': case 'Weather': out.sky = { ...(out.sky ?? {}), ...c.params }; break;
      case 'Environment': out.environment = { ...c.params }; break;
      case 'Ground': out.ground = { ...c.params }; break;
      case 'Terrain': out.terrain = { ...c.params }; break;
      case 'Grass': out.grass = { ...c.params }; break;
      default: throw new Error(`worldOf: ${c.type} is not a world component`);
    }
  }
  if (stamps.sky) out.sky = { ...(out.sky ?? {}), ...stamps.sky };
  return out;
}

/** The skies a world can have, by the name people know them by. */
const SKY_KINDS = [{ v: 'skymesh', label: 'Default' }, { v: 'eidoverse', label: 'Eanpa Sky' }];
/** The timezone meant by `text`: its full name, or its city alone ("los angeles"); null when there is no such place. */
function zoneNamed(text) {
  const t = String(text).trim().replace(/\s+/g, '_'); if (t.toUpperCase() === 'UTC') return 'UTC';
  // a short name (PST, EST) is a zone to one program and unknown to another, so the page and the server would tell different times
  if (!t.includes('/')) return Intl.supportedValuesOf('timeZone').find((z) => z.toLowerCase().endsWith(`/${t.toLowerCase()}`)) ?? null;
  try { return new Intl.DateTimeFormat('en-US', { timeZone: t }).resolvedOptions().timeZone; } catch { return null; }
}
const realClock = (sky) => isObj(sky) && typeof sky.tz === 'string';
/** sky-verb args that re-author `sky` with `patch` applied (undefined in the patch deletes a key). The sky verb folds
 *  WHOLESALE, so everything standing rides along (the Weather component included), minus what the fold stamps itself
 *  (ts/seq/by, the override, a forecast's epoch/seq/by). A rated clock is re-anchored at `now` (unless the patch sets
 *  hours), so the day doesn't snap back to the hour it was last authored at: the weather fold's own rule. */
export function skyReissue(sky, patch = {}, now = 0) {
  const base = isObj(sky) ? omit(sky, [...SKY_STAMPS, 'override', ...Object.keys(SPEC.sky.dropped ?? {})]) : {};
  if (isObj(base.forecast)) base.forecast = omit(base.forecast, ['epoch', 'seq', 'by']);
  if (isObj(sky) && (sky.rate ?? 0) !== 0 && !('hours' in patch)) base.hours = round(ratedHoursAt(sky, now), 4);
  for (const [k, v] of Object.entries(patch)) { if (v === undefined) delete base[k]; else base[k] = clone(v); }
  return base;
}

/** The sky preset a world's Sky currently IS, by name, or null: every preset
 *  key matches and the Sky holds nothing the preset doesn't say. */
export function skyPresetOf(sky, presets) {
  if (!isObj(sky) || !isObj(presets)) return null;
  const own = omit(sky, [...WEATHER_KEYS, ...SKY_STAMPS]);
  for (const [name, p] of Object.entries(presets)) {
    if (name === 'doc' || !isObj(p)) continue;
    const keys = Object.keys(p).filter((k) => !WEATHER_KEYS.includes(k));
    if (keys.every((k) => own[k] === p[k]) && Object.keys(own).every((k) => keys.includes(k) || own[k] === SPEC.sky.defaults?.[k])) return name;
  }
  return null;
}

/** Picking a sky REPLACES the Sky: the new Sky's params are the
 *  preset's and nothing else. The Weather component is carried (the sky verb
 *  would otherwise wipe it); a preset that names weather itself wins. */
export function pickSky(sky, preset) {
  const weather = isObj(sky) ? pick(sky, ['weather', 'weatherIntensity', 'transition', 'forecast']) : {};
  if (isObj(weather.forecast)) weather.forecast = omit(weather.forecast, ['epoch', 'seq', 'by']);
  return { ...clone(weather), ...omit(clone(preset) ?? {}, ['doc']) };
}

const skyOp = (args) => ({ verb: 'sky', args });
const weatherOp = (weather, weatherIntensity) => ({ verb: 'weather', args: { weather, ...(weatherIntensity != null ? { weatherIntensity } : {}) } });
const terrainOp = (args) => OP.set(WORLD_ID, 'terrain', args);
const grassOp = (args) => (args == null ? OP.unset(WORLD_ID, 'grass') : OP.set(WORLD_ID, 'grass', args));

const SKY_NUMS = [
  ['hours', 'time of day', 0, 24, 0.1, 12, 'h'], ['rate', 'rate', 0, 48, 0.5, 0, '×'],
  ['azimuth', 'sun azimuth', 0, 360, 5, 180, '°'], ['ambient', 'ambient', 0, 2.5, 0.05, 1],
];
// the world's environment (its own component): exposure, fog density and the ambient mix, each absent = the look before it
const ENV_NUMS = [
  ['tonemapExposure', 'exposure', 0.3, 1.8, 0.05, 1, '×'], ['fogDensity', 'fog density', 0, 0.06, 0.001, 0.018, '1/m'],
  ['ambientLightEnergy', 'ambient light', 0, 4, 0.05, 1], ['ambientLightSkyContribution', 'sky\'s share of ambient', 0, 1, 0.05, 1],
];
// the fog layer (Godot's fog_height*): dragged over the useful span, typed to the registry's
const FOG_NUMS = [['fogHeight', 'fog layer top', -5, 20, 0.1, 'm'], ['fogHeightDensity', 'fog layer density', 0, 0.5, 0.005, '1/m']];
const AMBIENT_COLOR_SHOWN = 0x808080;   // what a picker opens on while none is stored: not black, or picking black would change nothing and send nothing
const FOG_COLOR_SHOWN = 0x848d9b;   // Godot's fog_light_color, what a picker opens on while the fog is the sky's own colour
// glow: Godot's numbers, absent shown at Godot latest's defaults (the registry's absentMeans); strength drags 0.8..1.25, typed 0..2
const GLOW_NUMS = [
  ['glowIntensity', 'glow intensity', 2, 0.05, 0.3], ['glowStrength', 'glow strength', 1.25, 0.05, 1, 0.8], ['glowBloom', 'glow bloom', 1, 0.01, 0],
  ['glowHdrThreshold', 'glow threshold', 4, 0.05, 1], ['glowHdrScale', 'glow scale', 4, 0.05, 2], ['glowHdrLuminanceCap', 'glow cap', 64, 1, 12],
];
// auto exposure: Godot 3's numbers, absent shown at the registry's absentMeans (min luma 0.16, not Godot 3's 0.05)
const AE_NUMS = [
  ['autoExposureScale', 'auto exposure scale', 2, 0.05, 0.4], ['autoExposureSpeed', 'auto exposure speed', 4, 0.05, 0.5],
  ['autoExposureMinLuma', 'auto exposure min luma', 1, 0.01, 0.16], ['autoExposureMaxLuma', 'auto exposure max luma', 16, 0.1, 8],
];
// ambient occlusion: Godot's ssao_* numbers, absent shown at its defaults (the registry's absentMeans)
const SSIL_NUMS = [['ssilRadius', 'bounce radius', 8, 0.1, 5], ['ssilIntensity', 'bounce intensity', 4, 0.05, 1], ['ssilNormalRejection', 'bounce normal rejection', 1, 0.05, 1]];
const SSAO_NUMS = [['ssaoRadius', 'AO radius', 4, 0.05, 1], ['ssaoIntensity', 'AO intensity', 8, 0.05, 2], ['ssaoPower', 'AO power', 4, 0.05, 1.5]];
const hex = (n) => `#${(n >>> 0 & 0xffffff).toString(16).padStart(6, '0')}`;
const colorInt = (s) => (typeof s === 'string' && /^#[0-9a-f]{6}$/i.test(s) ? parseInt(s.slice(1), 16) : null);

/** A one-line reading of the world, for the Hierarchy's pinned row and the text tier. */
export function describeWorld(st, now = 0, { presets = null, clock = true } = {}) {
  const { sky, terrain, grass } = worldState(st);
  const parts = [];
  if (isObj(sky)) {
    const h = hoursAt(sky, now);
    const name = skyPresetOf(sky, presets);
    const hm = clock ? ` ${String(Math.floor(h)).padStart(2, '0')}:${String(Math.floor((h % 1) * 60)).padStart(2, '0')}` : '';
    const eanpa = sky.system !== 'skymesh';   // clouds and weather are Eanpa Sky's
    parts.push(`sky${name ? ` ${name}` : ''}${hm}${eanpa && sky.clouds ? ` ${sky.clouds}` : ''}`.replace(/^sky$/, 'sky authored'));
    const e = eanpa ? effectiveSky(sky, now) : {};
    if (e.weather) parts.push(`${e.weather}${e.source !== 'authored' ? ` (${e.source})` : ''}`);
  } else parts.push('no sky');
  parts.push(isObj(terrain) ? `ground ${terrain.amplitude ?? 0} m relief` : 'flat ground');
  if (isObj(grass)) parts.push(`${grass.preset ?? grass.species ?? (Array.isArray(grass.strokes) ? grass.strokes[0]?.species : null) ?? 'grass'} growing`);
  return parts.join(' · ');
}

/** The world entity's inspector schema — the same shape inspectSchema returns
 *  ({ id, groups, sections }), so edit/panels.js' cards, the VR quad, describeSchema
 *  and fieldAt all read it unchanged. Addresses: sky.* weather.state environment.* ground.style terrain.*
 *  grass.* (grass.mow mows).
 *  @param live { now?: number, mayShape?: boolean, mayGround?: boolean } — mayShape false = this viewer
 *  is known not to hold editWorld (an owner's always; an owner may grant it to a role: client/lib/edit/inspect.js mayShape);
 *  mayGround false = known not to hold build, which is what the ground takes (the terrain is a builder's to shape);
 *  undefined = unknown: nothing is disabled on its account and the authority decides. */
export function worldSchema(st, live = {}) {
  const { sky, environment, ground, terrain, grass } = worldState(st);
  const now = live.now ?? 0;
  const ro = live.mayShape === false ? { disabled: true, hint: 'sky, weather and grass take the editWorld permission (an owner\'s; an owner can grant it to a role)' } : {};
  const rg = live.mayGround === false ? { disabled: true, hint: 'shaping the ground takes the build permission' } : {};
  const groups = [];

  const real = realClock(sky);
  const s = isObj(sky) ? sky : {};
  const plain = s.system === 'skymesh', noClouds = plain ? { disabled: true, hint: 'the default sky draws no clouds: pick Eanpa above for them' } : ro;
  const skyFields = [
    { t: 'enum', k: 'system', label: 'kind', value: plain ? 'skymesh' : 'eidoverse', def: 'eidoverse', options: SKY_KINDS, ...ro, hint: ro.hint ?? 'Eanpa: clouds, weather and stars, and a heavier sky to draw (a server without it shows the default one). Default: a clear sky with a sun' },
    { t: 'text', k: 'tz', label: 'timezone', value: real ? (s.tz ?? DEFAULT_TZ) : '', suggest: 'timezone', placeholder: 'none: the hour below', ...ro,
      hint: ro.hint ?? `the time of day follows the real clock in this place (e.g. ${DEFAULT_TZ}, or just the city). Empty: the hour and rate below` },
  ];
  for (const [k, label, min, softMax, step, def, unit] of SKY_NUMS) {
    const clocked = real && (k === 'hours' || k === 'rate');
    const value = k === 'hours' ? round(isObj(sky) ? hoursAt(sky, now) : def, 2) : k === 'azimuth' ? (typeof s.azimuth === 'number' ? round(s.azimuth * R2D, 2) : def) : (typeof s[k] === 'number' ? s[k] : def);
    skyFields.push({ t: 'num', k, label, value, def, min, ...(k === 'hours' ? { max: 24 } : { softMax }), step, dp: step < 0.1 ? 2 : 1, ...(unit ? { unit } : {}),
      ...(clocked ? { disabled: true, hint: `the clock is real: the hour is ${s.tz ?? DEFAULT_TZ}'s` } : ro),
      ...(k === 'hours' && !clocked && (s.rate ?? 0) !== 0 ? { hint: ro.hint ?? 'the hour now — the day turns at the rate below; setting it re-anchors the day here' } : {}) });
    if (k === 'rate') skyFields.push({ t: 'enum', k: 'clouds', label: 'clouds', value: s.clouds ?? 'cumulus', def: 'cumulus', options: CLOUDS.map((v) => ({ v, label: v })), ...noClouds });
  }
  if (s.color != null) skyFields.push({ t: 'info', label: 'colour', value: isGradient(s.color) ? `horizon to straight up: ${s.color.stops.map((x) => `${hex(x.color)} at ${x.at}`).join(', ')} (${s.color.blend}, ${s.color.space})` : hex(s.color),
    hint: 'the sky panel edits it; as a request, set {id: \'@world\', component: \'sky\', value: {color}, merge: true}' });
  if (sky != null) skyFields.push({ t: 'btn', k: 'remove', label: 'remove the sky', danger: true, hint: 'back to no sky: the dark (weather goes with it)', ...ro });
  groups.push({ group: 'sky', label: 'Sky', fields: skyFields });

  const eff = isObj(sky) ? effectiveSky(sky, now) : null;
  const f = isObj(sky?.forecast) ? sky.forecast : null;
  const wxFields = [
    { t: 'enum', k: 'state', label: 'weather', value: eff?.weather ?? 'clear', def: 'clear', options: WEATHERS.map((v) => ({ v, label: v })), ...ro,
      ...(f && !ro.hint ? { hint: 'a forecast governs: a pick holds until the next segment boundary, then the forecast resumes' } : {}) },
    ...(eff?.weather && eff.weather !== 'clear' ? [{ t: 'num', k: 'weatherIntensity', label: 'weather strength', value: eff.k ?? 1, def: 1, min: 0, max: 1, step: 0.05, dp: 2, ...ro, hint: ro.hint ?? 'how much of this weather there is: a light rain at 0.4. For more than rain, pick a storm' }] : []),
    ...(f ? [{ t: 'info', label: 'weather now', value: `${eff.weather ?? 'clear'} — ${eff.source === 'manual' ? `set by ${eff.by ?? '?'} until the next segment` : 'the forecast\'s'}` }] : []),
    ...(f ? [{ t: 'info', label: 'forecast', value: `seed ${f.seed ?? '?'} · ${(f.states ?? []).map((x) => (typeof x === 'string' ? x : x?.state)).join(', ')} · by ${f.by ?? '?'} — set or cleared by the authority's sky tool (its forecast)` }] : []),
    ...(f ? [{ t: 'btn', k: 'remove', label: 'stop the forecast', danger: true, hint: 'and back to clear weather', ...ro }] : []),
  ];
  if (!plain) groups.push({ group: 'weather', label: 'Weather', fields: wxFields });   // the Eanpa sky's, shown on its card; the default one has none

  const en = isObj(environment) ? environment : {};
  const envFields = ENV_NUMS.map(([k, label, min, softMax, step, def, unit]) => ({ t: 'num', k, label, value: typeof en[k] === 'number' ? en[k] : def, def,
    min, max: limitsOf('environment', k).max ?? softMax, softMax, step, dp: step < 0.01 ? 3 : 2, ...(unit ? { unit } : {}), ...ro }));
  const ownAmbient = Number.isInteger(en.ambientLightColor);
  envFields.splice(2, 0, { t: 'color', k: 'ambientLightColor', label: 'ambient colour', value: ownAmbient ? en.ambientLightColor : AMBIENT_COLOR_SHOWN, ...ro,
    hint: ro.hint ?? 'light from all round that is not the sky\'s. With no sky, setting it turns off the plain lights an older world is lit by' },
    ...(ownAmbient ? [{ t: 'btn', k: 'ambientUnset', label: 'ambient colour: take it away', hint: 'not black: unset. With no sky, the scene\'s own plain lights light the world again', ...ro }] : []));
  const ownFog = Number.isInteger(en.fogLightColor);
  envFields.splice(envFields.findIndex((x) => x.k === 'fogDensity') + 1, 0,
    { t: 'color', k: 'fogLightColor', label: 'fog colour', value: ownFog ? en.fogLightColor : FOG_COLOR_SHOWN, ...ro,
      hint: ro.hint ?? (ownFog ? 'drawn as set at every hour, so with a turning day pick one that suits the night too' : 'not set: the fog takes the sky\'s own colour, which follows the hour. Pick one to set it') },
    ...(ownFog ? [{ t: 'btn', k: 'fogFollowsSky', label: 'fog colour: follow the sky', hint: 'take the set colour away: the fog follows the sky\'s hour again', ...ro }] : []),
    ...FOG_NUMS.map(([k, label, softMin, softMax, step, unit]) => ({ t: 'num', k, label, value: typeof en[k] === 'number' ? en[k] : 0, def: 0, ...limitsOf('environment', k), softMin, softMax, step, dp: step < 0.01 ? 3 : 1, unit, ...ro })));
  // the tone curve first, as Godot's inspector lists it (Tonemap: mode, exposure, white); absent shows the absent curve
  const TM = SPEC.environment.enums.tonemapMode, TM_ABSENT = 'aces';
  envFields.unshift({ t: 'enum', k: 'tonemapMode', label: 'tone curve', value: TM.includes(en.tonemapMode) ? en.tonemapMode : TM_ABSENT, def: TM_ABSENT, options: TM.map((v) => ({ v, label: v })), ...ro,
    hint: ro.hint ?? 'how the lit picture is brought to the screen: aces (every world\'s), agx keeps hue in bright light, neutral keeps authored colours, reinhard is soft, linear clips' });
  // glow (Godot's Environment glow_*): off unless enabled, absent numbers shown at Godot latest's defaults
  const GM = SPEC.environment.enums.glowBlendMode;
  envFields.push({ t: 'check', k: 'glowEnabled', label: 'glow', value: en.glowEnabled === true, def: false, ...ro,
    hint: ro.hint ?? 'what is brighter than white glows round its edges (lamps, fire, the sun on metal). Each viewer may turn it down for themselves' },
  ...GLOW_NUMS.map(([k, label, softMax, step, def, softMin]) => ({ t: 'num', k, label, value: typeof en[k] === 'number' ? en[k] : def, def,
    ...limitsOf('environment', k), ...(softMin != null ? { softMin } : {}), softMax, step, dp: 2, ...ro })),
  { t: 'enum', k: 'glowBlendMode', label: 'glow blend', value: GM.includes(en.glowBlendMode) ? en.glowBlendMode : 'screen', def: 'screen', options: GM.map((v) => ({ v, label: v })), ...ro });
  // auto exposure (Godot 3's auto_exposure_*): off unless enabled, absent numbers shown at Godot 3's defaults
  envFields.push({ t: 'check', k: 'autoExposureEnabled', label: 'auto exposure', value: en.autoExposureEnabled === true, def: false, ...ro,
    hint: ro.hint ?? 'the brightness adapts to what each viewer looks at, as an eye does. It averages the view in stops, with every point first held between min luma and max luma, so a bright sky doesn\'t turn the ground black. Each viewer may turn it off, and headsets skip it, so the world should look right without it' },
  ...AE_NUMS.map(([k, label, softMax, step, def]) => ({ t: 'num', k, label, value: typeof en[k] === 'number' ? en[k] : def, def,
    ...limitsOf('environment', k), softMax, step, dp: 2, ...ro })));
  // ambient occlusion (Godot's ssao_*): off unless enabled, absent numbers shown at Godot's defaults
  envFields.push({ t: 'check', k: 'ssaoEnabled', label: 'ambient occlusion', value: en.ssaoEnabled === true, def: false, ...ro,
    hint: ro.hint ?? 'soft darkening where things meet, in the ambient light only. Each viewer may turn it down or off, and headsets skip it, so the world should look right without it' },
  ...SSAO_NUMS.map(([k, label, softMax, step, def]) => ({ t: 'num', k, label, value: typeof en[k] === 'number' ? en[k] : def, def,
    ...limitsOf('environment', k), softMax, step, dp: 2, ...ro })));
  // screen-space indirect light (Godot's ssil_*): off unless enabled, absent numbers shown at Godot's defaults
  envFields.push({ t: 'check', k: 'ssilEnabled', label: 'bounce light', value: en.ssilEnabled === true, def: false, ...ro,
    hint: ro.hint ?? 'one bounce of the light on screen onto what is near it. Each viewer may turn it down or off, and headsets and lower quality skip it, so the world should look right without it' },
  ...SSIL_NUMS.map(([k, label, softMax, step, def]) => ({ t: 'num', k, label, value: typeof en[k] === 'number' ? en[k] : def, def,
    ...limitsOf('environment', k), softMax, step, dp: 2, ...ro })));
  if (environment != null) envFields.push({ t: 'btn', k: 'remove', label: 'remove the environment', danger: true, hint: 'back to the look every world had (ACES at exposure 1, fog 0.018 in the sky\'s colour and no layer, all ambient the sky\'s, or with no sky the scene\'s own plain lights, no glow, no auto exposure, no ambient occlusion, no bounce light)', ...ro });
  groups.push({ group: 'environment', label: 'Environment', fields: envFields });

  const GS = SPEC.ground.enums.style;
  groups.push({ group: 'ground', label: 'Ground', fields: [{ t: 'enum', k: 'style', label: 'default floor', value: GS.includes(ground?.style) ? ground.style : 'plain', def: 'plain', options: GS.map((v) => ({ v, label: v })), ...ro,
    hint: ro.hint ?? 'how the default floor looks in a world with a sky and no terrain. With no sky it is always tiles' }] });

  const t = isObj(terrain) ? terrain : null;
  const lc = Array.isArray(t?.layers) ? t.layers[0]?.color : null; const layerColor = Number.isInteger(lc) ? lc : colorInt(lc);
  const T = (k) => limitsOf('terrain', k), G = (k) => limitsOf('grass', k), TD = materialize('terrain', { kind: 'noise' }).value;
  const terrainFields = t?.kind === 'flat' ? [{ t: 'info', label: 'flat ground', value: `level at ${t.height ?? 0} m` }] : t ? [
    { t: 'num', k: 'amplitude', label: 'relief', value: t.amplitude ?? TD.amplitude, def: TD.amplitude, ...T('amplitude'), softMin: 0, softMax: 12, step: 0.1, dp: 1, ...rg },
    { t: 'num', k: 'seed', label: 'seed', value: t.seed ?? TD.seed, step: 1, dp: 0, ...rg },
    { t: 'num', k: 'size', label: 'size', value: t.size ?? TD.size, ...T('size'), softMin: 1, softMax: 1000, step: 10, dp: 0, ...rg },
    { t: 'num', k: 'segments', label: 'segments', value: t.segments ?? 200, ...T('segments'), step: 1, dp: 0, ...rg },
    { t: 'num', k: 'flatRadius', label: 'flat within', value: t.flatRadius ?? TD.flatRadius, ...T('flatRadius'), softMax: 200, step: 1, dp: 0, ...rg },
    ...(layerColor != null ? [{ t: 'color', k: 'color', label: 'colour', value: layerColor, ...rg }] : []),
  ] : [{ t: 'info', label: '', value: 'no terrain authored: the default flat ground. Pick a shape in Build ▸ World' }];
  if (terrain != null) terrainFields.push({ t: 'btn', k: 'remove', label: 'remove the terrain', danger: true, hint: 'back to the default flat ground', ...rg });
  groups.push({ group: 'terrain', label: 'Terrain', fields: terrainFields });

  const g = isObj(grass) ? grass : null;
  const grassFields = g ? [
    { t: 'info', label: 'planting', value: String(g.preset ?? g.species ?? (Array.isArray(g.strokes) ? g.strokes.map((x) => x?.species).filter(Boolean).join(', ') : null) ?? '?') },
    { t: 'num', k: 'density', label: 'density', value: g.density ?? 1, def: 1, ...G('density'), softMin: 0.05, softMax: 3, step: 0.05, dp: 2, ...ro },
    ...(g.height != null ? [{ t: 'num', k: 'height', label: 'blade height', value: g.height, ...G('height'), softMin: 0.02, softMax: 2, step: 0.01, dp: 2, ...ro }] : []),
    ...(g.width != null ? [{ t: 'num', k: 'width', label: 'width', value: g.width, ...G('width'), softMin: 1, softMax: 400, step: 1, dp: 0, ...ro }] : []),
    ...(g.depth != null ? [{ t: 'num', k: 'depth', label: 'depth', value: g.depth, ...G('depth'), softMin: 1, softMax: 400, step: 1, dp: 0, ...ro }] : []),
    { t: 'btn', k: 'mow', label: 'mow', danger: true, ...ro },
  ] : [{ t: 'info', label: '', value: 'nothing growing. Pick a planting in Build ▸ World' }];
  groups.push({ group: 'grass', label: 'Grass', fields: grassFields });

  const trusted = Array.isArray(live.trusted) ? live.trusted : [];
  const trustedFields = trusted.length ? trusted.flatMap((n) => [{ t: 'info', label: 'trusted', value: n, hint: 'a draft used and trusted in this world: a blue chip, offered in the main Add Component list. The engine still doesn\'t read it' },
    ...(live.mayTrust === true ? [{ t: 'btn', k: `remove|${n}`, label: `stop trusting ${n}`, danger: true, hint: 'back to a plain draft (amber, under "drafts"). Nothing stored changes' }] : [])])
    : [{ t: 'info', label: '', value: 'none: every draft here is unproven. An owner trusts one from its card on a thing' }];
  groups.push({ group: TRUSTED, label: 'Trusted components', fields: trustedFields });

  const have = new Set(worldComponents(st).components.map((c) => c.type));
  const list = groups.map(({ group, fields }) => {
    const type = { sky: 'Sky', weather: 'Weather', environment: 'Environment', ground: 'Ground', terrain: 'Terrain', grass: 'Grass' }[group];
    if (!type) return { type: 'Trusted', key: group, title: 'Trusted components', hash: null, category: 'World', summary: 'the drafts this world\'s owner trusts here (@world.trusted-components): not engine-official, but used and trusted in this world',
      fields: fields.filter((x) => x.k != null).map((x) => `${group}.${x.k}`), removable: false, info: fields.filter((x) => x.t === 'info' && x.value).map((x) => [x.label, x.value]), present: trusted.length > 0 };
    const rec = RECORDS[type];
    return { type, key: group, title: type, hash: rec.hash, category: rec.category, summary: rec.summary,
      fields: fields.filter((x) => x.k != null).map((x) => `${group}.${x.k}`), removable: false,
      info: fields.filter((x) => x.t === 'info' && x.value).map((x) => [x.label, x.value]), present: have.has(type) };
  });
  const wx = list.findIndex((x) => x.key === 'weather');   // rows of the sky's card, under its clouds
  if (wx >= 0) { const [w] = list.splice(wx, 1), sky = list.find((x) => x.key === 'sky'); sky.fields.splice(sky.fields.indexOf('sky.clouds') + 1, 0, ...w.fields); sky.info.push(...w.info); }
  return { id: WORLD_ID, world: true, groups, sections: { header: [], list, add: [], lib: null, libLabel: 'the world' } };
}

/** Turn `edit @world` edits into the fewest requests: every sky.* edit is
 *  ONE re-authored sky, weather.state ONE weather, terrain.* ONE terrain set, grass.*
 *  ONE grass set (grass.mow: delete @world grass). Relative math works on numbers, as
 *  on any entity. Pure: never sends, never mutates `st`. */
export function worldEditOps(st, edits, live = {}) {
  const { sky, environment, terrain, grass } = worldState(st);
  const now = live.now ?? 0;
  const schema = worldSchema(st, live);
  const errors = [];
  let skyPatch = null, weather = null, weatherIntensity = null, ground = null, grassPatch = null, mow = false, noSky = false, noGround = false, noWeather = false;
  let untrust = null, envPatch = null, noEnv = false, floor = null;
  for (const [key, raw] of Object.entries(edits ?? {})) {
    const f = fieldAt(schema, key);
    if (!f || f.t === 'info') { errors.push(`${key}: no such field on ${WORLD_ID} (sky.* weather.* environment.* ground.style terrain.* grass.* ${TRUSTED}.*; inspect @world lists them)`); continue; }
    if (f.disabled) { errors.push(`${key}: ${f.hint ?? 'read-only'}`); continue; }
    const group = key.slice(0, key.indexOf('.')); const k = key.slice(key.indexOf('.') + 1);
    let v = raw;
    if (f.t === 'num') {
      v = parseEntry(raw, +f.value, { unit: f.unit });
      if (v == null) { errors.push(`${f.label}: not a number (${JSON.stringify(raw)})`); continue; }
      v = Math.min(f.max ?? Infinity, Math.max(f.min ?? -Infinity, v));
    } else if (f.t === 'enum') {
      if (!f.options.some((o) => o.v === v)) { errors.push(`${f.label}: one of ${f.options.map((o) => o.v).join('|')} (got ${JSON.stringify(raw)})`); continue; }
    } else if (f.t === 'color') {
      v = typeof raw === 'string' ? colorInt(raw.startsWith('#') ? raw : `#${raw.replace(/^0x/i, '')}`) : raw;
      if (!Number.isInteger(v)) { errors.push(`${f.label}: a colour (#rrggbb or 0xrrggbb)`); continue; }
    } else if (f.t === 'check') {
      v = raw === true || raw === 'true' || raw === 1 || raw === 'on' ? true : raw === false || raw === 'false' || raw === 0 || raw === 'off' ? false : null;
      if (v == null) { errors.push(`${f.label}: on or off (got ${JSON.stringify(raw)})`); continue; }
    } else if (f.t === 'text') v = String(raw ?? '').trim();
    if (f.suggest === 'timezone' && v) { const zone = zoneNamed(v); if (!zone) { errors.push(`timezone: no place called "${v}". Try a city, like ${DEFAULT_TZ}`); continue; } v = zone; }
    switch (group) {
      case 'sky':
        if (k === 'remove') { noSky = true; break; }
        skyPatch ??= {};
        if (k === 'tz') {
          if (v) skyPatch.tz = v;
          else {
            Object.assign(skyPatch, { tz: undefined });
          }
        }
        else if (k === 'azimuth') skyPatch.azimuth = round(v / R2D, 6);
        else skyPatch[k] = v;
        break;
      case 'weather': if (k === 'remove') noWeather = true; else if (k === 'weatherIntensity') weatherIntensity = v; else weather = v; break;
      case 'environment': if (k === 'remove') noEnv = true; else if (k === 'fogFollowsSky') (envPatch ??= {}).fogLightColor = null; else if (k === 'ambientUnset') (envPatch ??= {}).ambientLightColor = null;
        else (envPatch ??= {})[k] = v; break;
      case 'ground': floor = { style: v }; break;
      case 'terrain':
        if (k === 'remove') { noGround = true; break; }
        ground ??= {};
        if (k === 'color') ground.layers = (Array.isArray(terrain?.layers) ? terrain.layers : [{ repeat: 16 }]).map((l, i) => (i ? l : { ...l, color: v }));
        else ground[k] = v;
        break;
      case 'grass': if (k === 'mow') mow = true; else (grassPatch ??= {})[k] = v; break;
      case TRUSTED: if (k.startsWith('remove|')) (untrust ??= new Set()).add(k.slice(7)); break;
    }
  }
  const ops = [];
  const dropForecast = noWeather && !noSky && isObj(sky?.forecast);
  if (noWeather) weather = dropForecast || noSky ? null : 'clear';
  if (noSky) { if (sky != null) ops.push(OP.unset(WORLD_ID, 'sky')); }
  else if (skyPatch || dropForecast) ops.push(skyOp(skyReissue(sky, dropForecast ? { ...skyPatch, ...Object.fromEntries(WEATHER_KEYS.map((k) => [k, undefined])) } : skyPatch, now)));
  if (weatherIntensity != null && !noWeather && !noSky) weather ??= effectiveSky(sky, now).weather;
  if (weather != null) ops.push(weatherOp(weather, noWeather ? null : weatherIntensity));
  if (noEnv) { if (environment != null) ops.push(OP.unset(WORLD_ID, 'environment')); }
  else if (envPatch) ops.push(OP.set(WORLD_ID, 'environment', envPatch, { merge: true }));
  if (floor) ops.push(OP.set(WORLD_ID, 'ground', floor));
  if (noGround) { if (terrain != null) ops.push(OP.unset(WORLD_ID, 'terrain')); }
  else if (ground) ops.push(terrainOp({ ...clone(terrain), ...ground }));
  if (mow) { if (isObj(grass)) ops.push(grassOp(null)); }
  else if (grassPatch) ops.push(grassOp({ ...clone(grass), ...grassPatch }));
  if (untrust) { const next = (Array.isArray(live.trusted) ? live.trusted : []).filter((n) => !untrust.has(n)); ops.push(next.length ? OP.set(WORLD_ID, TRUSTED, { components: next }) : OP.unset(WORLD_ID, TRUSTED)); }
  return { ops, errors };
}

/** A preset pick from Build ▸ World, as one request: picking replaces the current
 *  choice of that kind.
 *    kind 'sky'     v = a sky preset name (ctx.presets, defs/sky/_presets.json) → sky (pickSky)
 *    kind 'weather' v = one of WEATHERS                                          → weather
 *    kind 'shape' | 'tint'  v = a ground-palette name (ctx.pal)                  → terrain (only that dial changes)
 *    kind 'plant'   v = a planting name                                           → grass (height/density/tint kept)
 *    kind 'mow'                                                                   → delete @world's grass
 *  ctx: { pal, presets, now, mayShape, mayGround } */
export function worldPick(st, kind, v, ctx = {}) {
  const { sky, terrain, grass } = worldState(st);
  if (kind === 'shape' || kind === 'tint') { if (ctx.mayGround === false) return { ops: [], errors: ['shaping the ground takes the build permission'] }; }
  else if (ctx.mayShape === false) return { ops: [], errors: ['sky, weather and grass take the editWorld permission (an owner\'s; an owner can grant it to a role)'] };
  const pal = ctx.pal; const def = paletteDefaults(pal);
  let op = null;
  switch (kind) {
    case 'sky': {
      const p = ctx.presets?.[v];
      if (!isObj(p) || v === 'doc') return { ops: [], errors: [`no sky preset "${v}"`] };
      op = skyOp(pickSky(sky, p));
      break;
    }
    case 'weather':
      if (!WEATHERS.includes(v)) return { ops: [], errors: [`weather: one of ${WEATHERS.join('|')}`] };
      op = weatherOp(v);
      break;
    case 'shape': case 'tint': {
      if (!(kind === 'shape' ? pal?.shapes?.[v] != null : pal?.tints?.[v])) return { ops: [], errors: [`no ground ${kind} "${v}"`] };
      op = terrainOp(isObj(terrain) ? terrainArgs(pal, { [kind]: v }, terrain) : terrainArgs(pal, { shape: def.shape, tint: def.tint, seed: def.seed, [kind]: v }));
      break;
    }
    case 'plant': {
      const c = groundChoice(pal, terrain, grass);
      const args = grassArgs(pal, { plant: v, height: c.height ?? def.height, density: c.density ?? def.density, tint: c.tint ?? def.tint });
      if (!args) return { ops: [], errors: [`no planting "${v}"`] };
      op = grassOp(args);
      break;
    }
    case 'mow': op = grassOp(null); break;
    default: return { ops: [], errors: [`nothing to pick for "${kind}"`] };
  }
  return { ops: [op], errors: [] };
}

/** Which World tile reads as armed, per row: the current choice by name. */
export function worldChoice(st, { pal, presets, now = 0 } = {}) {
  const { sky, terrain, grass } = worldState(st);
  const c = groundChoice(pal, terrain, grass);
  return { sky: skyPresetOf(sky, presets), weather: isObj(sky) ? (effectiveSky(sky, now).weather ?? null) : null,
    shape: c.shape, tint: c.tint, plant: isObj(grass) ? c.plant : null };
}
