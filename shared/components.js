import { recordOf, recordComponents } from './protocol/view.js';
import { materialize, COMPONENTS, spotConeRefusal, lightDefault } from './protocol/component-spec.js';
import { DESCRIPTORS, editorDefault, AXES } from './descriptors.js';
import { ESSENTIAL_NAMES } from './particle-effects.js';
import { qNorm, qFromYaw } from './rot.js';
import { WEATHERS, CLOUDS } from './forecast.js';
import { ROOM_BOX } from './zone.js';
import { mediaTier } from './media-src.js';

// ------------------------------------------------------------ canonical bytes
// RFC 8785 (JCS) for the JSON this module produces: object keys sorted by UTF-16
// code units, no whitespace, numbers in ECMAScript's shortest round-trip form
// (which JSON.stringify already emits), strings JSON-escaped. Non-finite numbers are refused, as JCS requires; so is a
// bare undefined, while an undefined-valued key inside an object is dropped, as JSON.stringify does.
export function canon(v) {
  if (v === null || typeof v === 'boolean') return JSON.stringify(v);
  if (typeof v === 'number') {
    if (!Number.isFinite(v)) throw new Error('canon: non-finite number');
    return JSON.stringify(v);
  }
  if (typeof v === 'string') return JSON.stringify(v);
  if (Array.isArray(v)) return `[${v.map(canon).join(',')}]`;
  if (typeof v === 'object') {
    const keys = Object.keys(v).filter((k) => v[k] !== undefined).sort();
    return `{${keys.map((k) => `${JSON.stringify(k)}:${canon(v[k])}`).join(',')}}`;
  }
  throw new Error(`canon: unsupported ${typeof v}`);
}

import { sha256hex, sha256hexBytes } from './sha256.js';
export { sha256hex, sha256hexBytes };

const UNIT_OF = { vec3: 'vec3', bool: 'bool', number: 'num', int: 'num', string: 'text', array: 'json', object: 'json', ref: 'ref', refs: 'list', target: 'ref', axis: 'choice', any: 'json', people: 'list', person: 'ref' };
const WIDGET_OF = { color: 'color', check: 'bool', enum: 'choice', ref: 'ref', text: 'text', num: 'num' };
const AXIS_LETTERS = Object.keys(AXES);
function paramsOf(card, hand = {}) {
  const d = DESCRIPTORS[card]; if (!d) return hand;
  const def = COMPONENTS[d.key]; const out = {};
  for (const f of d.fields) {
    if (f.path == null) { out[f.param] = hand[f.param] ?? { t: 'json', default: {} }; continue; }
    const h = hand[f.param] ?? {};
    for (const k of ['min', 'max', 'unit', 'hint']) if (k in h) throw new Error(`components: ${card}.${f.param} restates ${k}; it is the registry's (componentspec ${d.key}.${f.path})`);
    if ('t' in h && !((h.t === 'asset' && f.t === 'string') || (h.t === 'list' && f.t === 'array'))) throw new Error(`components: ${card}.${f.param} restates t; it is the registry's (componentspec ${d.key}.${f.path})`);
    const dflt = editorDefault(card, f.k);
    const p = { t: h.t ?? (f.ui?.t ? WIDGET_OF[f.ui.t] ?? f.ui.t : UNIT_OF[f.t] ?? 'json'), default: dflt !== undefined ? dflt : (h.default ?? null) };
    if (h.of) p.of = h.of;
    if (f.t === 'vec3' && !h.t) p.t = 'vec3';
    if (f.t === 'axis') { p.t = 'choice'; p.options = AXIS_LETTERS; p.custom = 'vec3'; }
    else if (def.enums?.[f.path]) { p.t = 'choice'; p.options = [...def.enums[f.path]]; }
    if ((def.required ?? []).includes(f.path)) p.required = true;
    if (f.range) Object.assign(p, f.range);
    if (f.unit) p.unit = f.unit;
    if (f.doc) p.hint = f.doc;
    for (const k of ['default', 'partDefault', 'wire', 'options', 'custom']) if (k in h && !(k === 'default' && dflt !== undefined)) p[k] = h[k];
    out[f.param] = p;
  }
  for (const [k, v] of Object.entries(hand)) if (!(k in out)) out[k] = v;
  return out;
}
function worldParams(key, hand) {
  const def = COMPONENTS[key]; const out = {};
  for (const [name, h] of Object.entries(hand)) {
    const t = def.fields?.[name];
    for (const k of ['t', 'min', 'max', 'unit', 'hint']) if (t && k in h) throw new Error(`components: ${key}.${name} restates ${k}; it is the registry's`);
    if ('default' in h && def.defaults && name in def.defaults) throw new Error(`components: ${key}.${name} restates its default; it is the registry's`);
    const p = { ...h, t: h.t ?? (t ? UNIT_OF[t] ?? 'json' : 'json'), ...(def.defaults && name in def.defaults ? { default: def.defaults[name] } : {}) };
    if (h.options) p.t = 'choice';
    const r = def.ranges?.[name]; if (r && r.maxLen === undefined) { if (r.min !== undefined) p.min = r.min; else if (r.gt !== undefined) p.min = r.gt; if (r.max !== undefined) p.max = r.max; }
    if (def.units?.[name]) p.unit = def.units[name]; if (def.docs?.[name]) p.hint = def.docs[name];
    out[name] = p;
  }
  return out;
}
const deg = { t: 'num', deg: true };
const part = { default: null };

const DEFS = [
  { name: 'Transform', category: 'Core', builtin: true, summary: 'where it is: position, heading, size',
    params: paramsOf('Transform', { yaw: { ...deg, default: 0 } }),   // no rotOrder: the rotate order is the viewer's (spec/PROTOCOL.md §9.1; client/lib/edit/view-prefs.js)
    fallback: { text: 'at (x, y, z)' } },
  { name: 'Pivot', category: 'Core', summary: 'where it turns and scales from (its own frame); never moves it',
    params: paramsOf('Pivot', { pos: { default: [0, 0, 0] } }),
    fallback: { text: 'turns about <pos>' } },
  { name: 'Model', category: 'Rendering', summary: 'a 3D model from the library',
    params: { lib: { t: 'asset', default: null, required: true } },
    fallback: { visual: 'placeholder box until the model loads', text: 'a <file stem>' } },
  { name: 'Collider', category: 'Physics', needs: ['Model'], summary: 'how bodies bump into it',
    params: paramsOf('Collider', { shape: { default: 'mesh' } }),
    fallback: { text: '(none)' }, note: 'wire: comp.collider {shape} (written by comp), or the spawn verb\'s legacy `collide`; comp.collider wins when both are present. Absent = the browser decides by size' },
  { name: 'Physics', category: 'Physics', needs: ['Model'], summary: 'falls, rolls, tumbles and gets pushed by the physics engine',
    params: { kind: { t: 'choice', options: [...COMPONENTS.physics.enums.kind], default: 'dynamic', required: true },
      who: { t: 'choice', options: ['basic', 'builder', 'owner'], default: 'basic' },
      mass: { t: 'num', default: null } },
    fallback: { text: 'physics (<kind>)' }, note: 'wire: comp.physics {kind, who?, mass?}' },
  { name: 'Light', category: 'Rendering', summary: 'a point, spot or directional light',
    params: paramsOf('Light'),
    fallback: { visual: 'a glowing gizmo when the slot pool is spent', text: '(light)' },
    note: 'wire: comp.light {color, intensity, range, decay, important, daytime}, on any thing (beside a model or a mesh too); Add Component ▸ Light on a model or a mesh puts it on a child (a metre up on a model, half a metre over a mesh\'s top), so its pose is its own' },
  { name: 'Pendulum', category: 'Motion', summary: 'swings back and forth about an axis',
    params: paramsOf('Pendulum', { part, pivot: { default: [0, 0, 0], partDefault: [0, 0, 0] } }),
    fallback: { visual: 'stands still', text: 'in motion (pendulum)' } },
  { name: 'Spin', category: 'Motion', summary: 'turns steadily about an axis',
    params: paramsOf('Spin', { part, pivot: { default: [0, 0, 0] } }),
    fallback: { visual: 'stands still', text: 'in motion (spin)' } },
  { name: 'Orbit', category: 'Motion', summary: 'circles a point',
    params: paramsOf('Orbit', { part, radius: { partDefault: 1 }, center: { default: null } }),
    fallback: { visual: 'stands still', text: 'in motion (orbit)' } },
  { name: 'Oscillate', category: 'Motion', summary: 'moves back and forth along an axis (up and down: a float)',
    params: paramsOf('Oscillate', { part }),
    fallback: { visual: 'stands still', text: 'in motion (oscillate)' } },
  { name: 'Path', category: 'Motion', summary: 'follows a list of points',
    params: paramsOf('Path', { part, points: { t: 'list', of: 'vec3', default: [] }, duration: { default: null } }),
    fallback: { visual: 'stands still', text: 'in motion (path)' } },
  { name: 'Sockets', category: 'Interaction', needs: ['Model'], summary: 'attachment points: child socket entities a person attaches to (a chair, a swing, a saddle)',
    params: paramsOf('Sockets', { slots: { t: 'list', of: 'seat', default: {}, hint: 'child socket entities under this host (socket + optional station)' } }),
    seat: { bodyDefault: [0, 0.5, 0], cargoDefault: [0, 0, 0], pose: 'sitchair' }, fallback: { text: 'attach points: <slots>' } },
  { name: 'Grabbable', category: 'Interaction', needs: ['Model'], summary: 'it can be picked up and carried: who may, how it is held (grips), where it goes when let go, what using it while held does',
    params: paramsOf('Grabbable', { spec: { t: 'json', default: {}, hint: '{who, enabled, steal, range, priority, hold, pose, grips, twoHanded, throw, release, returnAfter, home, fits, use, prompt, fx}' } }),
    fallback: { text: 'can be picked up' }, note: 'wire: the grabbable component; a dynamic thing with no grabbable is carryable by physics.who (the migration fallback)' },
  { name: 'Openable', category: 'Interaction', summary: 'opens and closes when someone uses it: a door, a gate, a lid, a hatch',
    params: paramsOf('Openable', { spec: { t: 'json', default: {}, hint: '{open, locked, angle, axis, slide, time, part}' } }),
    fallback: { visual: 'drawn closed until a client animates it', text: 'opens (open or shut)' } },
  { name: 'Parent', category: 'Interaction', summary: 'what it rides: its parent (wire: parent {to}; local pose lives on transform)',
    params: paramsOf('Parent', { to: { default: null }, slot: { default: null } }),
    fallback: { text: 'on <to>' } },
  { name: 'Reactions', category: 'Interaction', summary: 'what a `use` does: its actions (toggle, set, play, reset, script); an Openable brings its own',
    params: paramsOf('Reactions', { actions: { t: 'json', default: {} } }), fallback: { text: 'reacts to: <actions>' } },
  { name: 'Particles', category: 'Effects', summary: 'an effect: fire, smoke, sparks… or a stored effect document',
    params: paramsOf('Particles', { effect: { options: [...ESSENTIAL_NAMES], default: null }, part: { default: null }, seed: { default: null }, params: { default: null } }),
    fallback: { visual: 'an effect this client doesn\'t know draws nothing', text: 'described by its effect' } },
  { name: 'Picture', category: 'Rendering', summary: 'an image: a framed picture of its own, its height from the image',
    params: paramsOf('Picture', { src: { t: 'asset', default: null } }),
    fallback: { visual: 'nothing hung', text: 'not shown: <why>' } },
  { name: 'Decal', category: 'Rendering', summary: 'a picture laid on the surfaces inside its box: a stain, a poster on a curved wall, an arrow on the ground',
    params: paramsOf('Decal', { texture: { t: 'asset', default: null }, modulate: { default: null }, opacity: { default: null }, description: { default: null } }),
    fallback: { visual: 'the surface without it', text: 'not shown: <why>' } },
  { name: 'Sound', category: 'Audio', summary: 'positional audio, silent past its radius',
    params: paramsOf('Sound', { src: { t: 'asset', default: null }, t0: { default: null } }),
    fallback: { visual: 'silent', text: 'not heard: <why>' } },
  { name: 'Video', category: 'Media', summary: 'a live stream on a screen of its own, from a source this server admits',
    params: paramsOf('Video', { source: { default: null }, description: { default: null } }),
    fallback: { visual: 'a dark screen', text: 'not shown: <why>' } },
  { name: 'Story', category: 'Info', summary: 'why it is here: a title and a few paragraphs (shown on Inspect, read by agents)',
    params: paramsOf('Story', { title: { default: null }, text: { default: null }, marks: { default: null } }),
    fallback: { text: 'story «<title>»' } },
  { name: 'Text', category: 'Rendering', summary: 'words in the world: a sign',
    params: paramsOf('Text', { text: { default: null }, background: { default: null }, outlineColor: { default: null } }),
    fallback: { visual: 'a placeholder plate', text: 'a sign reading «<text>»' } },
  { name: 'Structure', category: 'Building', summary: 'walls, floors, doors and windows on a grid',
    params: { plan: { t: 'json', default: { levels: [] } } },
    fallback: { visual: 'the anchor crate', text: 'a building' }, note: 'rides a hidden anchor model today; ignores motion, mount and hidden' },
  { name: 'LookAt', category: 'Interaction', summary: 'turns to face something: a thing, the viewer, whoever is nearest',
    params: paramsOf('LookAt', { target: { default: null }, yaw: { default: null }, pitch: { default: null } }),
    fallback: { visual: 'stays at rest', text: 'turns to face <target>' } },
  { name: 'Lock', category: 'Rules', summary: "Nobody can move, change or delete this until it's unlocked. Sitting and using still work.", params: {}, fallback: { text: '🔒 locked' } },
  { name: 'Hidden', category: 'Rendering', summary: 'not drawn, still there', params: {}, fallback: { text: '(hidden)' } },
  { name: 'Label', category: 'Core', summary: 'a display name people see', params: paramsOf('Label', { text: { t: 'text', default: '', max: COMPONENTS.label.maxLen } }), fallback: { text: 'the label' } },
  { name: 'Description', category: 'Core', summary: 'how it is described to anyone who reads it', params: paramsOf('Description', { text: { t: 'text', default: '', max: COMPONENTS.description.maxLen } }), fallback: { text: 'the description' } },
  { name: 'Captions', category: 'Media', readOnly: true, summary: 'live captions (written by the caption verb)', params: paramsOf('Captions', { feed: { t: 'json', default: null } }), fallback: { text: 'captions' } },
  { name: 'Stage', category: 'Media', summary: 'who is speaking (captionbot)', params: paramsOf('Stage', { speaker: { default: null } }), fallback: { text: 'speaking stage' } },
  { name: 'Mesh', category: 'Rendering', summary: 'a parametric body with no model: a box, sphere, cylinder, plane or capsule, sized in metres',
    params: paramsOf('Mesh', { size: { default: [1, 1, 1] } }),
    fallback: { visual: 'a grey body', text: '(a <shape>)' },
    note: 'wire: comp.mesh {shape, size}; it may sit beside a model or a light. Its one material slot is \'surface\'' },
  { name: 'Zone', category: 'Volumes', summary: 'a volume other effects ride on (a GI volume, water, a physics volume): a box, sphere, capsule or cylinder about its origin, before its scale; blend and weight fade a look effect at its edge (Unity Volume)',
    params: paramsOf('Zone', { size: { t: 'vec3', default: [...ROOM_BOX] } }),
    fallback: { visual: 'nothing drawn (builder mode draws a GI volume\'s box)', text: 'a <shape> zone' }, note: 'wire: comp.zone {shape, size?, radius?, height?, priority?, blend?, weight?, global?}' },
  { name: 'GiVolume', category: 'Volumes', needs: ['Zone'], summary: 'baked bounce light for a still room inside its box zone: its lamps\' light off the walls, floor and furniture (Godot\'s VoxelGI, Unity\'s Adaptive Probe Volume)',
    params: paramsOf('GiVolume'),
    fallback: { visual: 'lit as if it had none', text: 'a GI volume' }, note: 'wire: comp[\'gi-volume\'] {energy?, spacing?, bounces?, bake?}; its zone is the thing\'s own zone (a box)' },
  { name: 'ReflectionProbe', category: 'Volumes', needs: ['Zone'], summary: 'metal and glass inside its box zone reflect the room instead of the sky (Godot\'s, Unity\'s and Resonite\'s ReflectionProbe)',
    params: paramsOf('ReflectionProbe'),
    fallback: { visual: 'reflections as outdoors', text: 'a reflection probe' }, note: 'wire: comp[\'reflection-probe\'] {}; its zone is the thing\'s own zone (a box)' },
  { name: 'Mirror', category: 'Rendering', needs: ['Mesh'], summary: 'the upper face of a flat plane mesh is a mirror (VRChat\'s mirror, Resonite\'s CameraPortal)',
    params: paramsOf('Mirror'),
    fallback: { visual: 'polished metal', text: 'a mirror' }, note: 'wire: comp.mirror {}; it reads the thing\'s own mesh, a plane' },
  { name: 'Annotation', category: 'Data', summary: 'any other data a world invents (recipe, notice, tag…)',
    params: { type: { t: 'text', default: null, required: true }, data: { t: 'json', default: null } }, fallback: { text: 'components: <type>' } },
  { name: 'Sky', category: 'World', world: true, summary: 'the time of day, the clock, clouds and light',
    params: worldParams('sky', { hours: {}, rate: {}, tz: { default: null },
      clouds: { options: [...CLOUDS] },
      azimuth: {}, ambient: {} }),
    fallback: { text: 'the sky at <hour>' }, note: 'wire: the sky verb, folded wholesale into state.sky; presets are authoring conveniences (defs/sky/_presets.json), never logged by name' },
  { name: 'Weather', category: 'World', world: true, summary: 'what the sky is doing: rain, storm, clear — or a forecast policy',
    params: worldParams('sky', { weather: { options: [...WEATHERS], default: null },
      weatherK: { default: 1 }, transition: { default: null }, forecast: { default: null }, override: { default: null } }),
    fallback: { text: 'weather <state>' }, note: 'wire: the weather verb (merges onto state.sky), and the sky verb\'s forecast policy' },
  { name: 'Environment', category: 'World', world: true, summary: 'the world\'s look, whatever lights it: the tone curve and exposure, auto exposure, fog, light that is not the sky\'s, glow, ambient occlusion, bounce light and colour adjustments',
    params: worldParams('environment', { tonemapMode: { options: [...COMPONENTS.environment.enums.tonemapMode], default: null }, tonemapExposure: { default: null }, fogDensity: { default: null }, fogLightColor: { default: null }, fogHeight: { default: null }, fogHeightDensity: { default: null }, ambientLightColor: { default: null },
      ambientLightEnergy: { default: null }, ambientLightSkyContribution: { default: null },
      glowEnabled: { default: null }, glowIntensity: { default: null }, glowStrength: { default: null }, glowBloom: { default: null },
      glowBlendMode: { options: [...COMPONENTS.environment.enums.glowBlendMode], default: null }, glowHdrThreshold: { default: null }, glowHdrScale: { default: null }, glowHdrLuminanceCap: { default: null },
      autoExposureEnabled: { default: null }, autoExposureScale: { default: null }, autoExposureSpeed: { default: null }, autoExposureMinLuma: { default: null }, autoExposureMaxLuma: { default: null },
      ssaoEnabled: { default: null }, ssaoRadius: { default: null }, ssaoIntensity: { default: null }, ssaoPower: { default: null },
      ssilEnabled: { default: null }, ssilRadius: { default: null }, ssilIntensity: { default: null }, ssilNormalRejection: { default: null },
      adjustmentEnabled: { default: null }, adjustmentBrightness: { default: null }, adjustmentContrast: { default: null }, adjustmentSaturation: { default: null } }),
    fallback: { text: 'the world\'s environment' }, note: 'wire: set @world environment (merge: true changes only the fields sent); absent fields are the look every world had. Godot\'s Environment, not three\'s scene.environment' },
  { name: 'Ground', category: 'World', world: true, summary: 'how the default floor looks, where a world has a sky and no terrain',
    params: worldParams('ground', { style: { options: [...COMPONENTS.ground.enums.style], default: null } }),
    fallback: { text: 'the default floor' }, note: 'wire: set @world ground {style}; absent, plain under a sky' },
  { name: 'Terrain', category: 'World', world: true, summary: 'the terrain: its shape, size and colour',
    params: worldParams('terrain', { seed: {}, size: {}, segments: { default: 200 }, amplitude: {},
      flatRadius: {}, layers: { default: [] } }),
    fallback: { text: 'the ground' }, note: 'wire: the terrain verb, folded wholesale into state.terrain' },
  { name: 'Grass', category: 'World', world: true, summary: 'what grows on the ground',
    params: worldParams('grass', { species: { default: null }, width: { default: null }, depth: { default: null },
      density: { default: 1 }, height: { default: null }, strokes: { default: null } }),
    fallback: { text: 'grass' }, note: 'wire: the grass verb, folded wholesale into state.grass; grass {clear:true} mows it' },
];

function freeze(o) { if (o && typeof o === 'object') { Object.values(o).forEach(freeze); Object.freeze(o); } return o; }
function meaningOf(rec) {
  const { summary: _s, note: _n, hint: _h, hash: _x, ...out } = rec;
  if (out.params) out.params = Object.fromEntries(Object.entries(out.params).map(([k, p]) => {
    if (!p || typeof p !== 'object') return [k, p];
    const { hint: _ph, ...rest } = p;
    return [k, rest];
  }));
  if (out.fallback && typeof out.fallback === 'object') { const { text: _t, ...rest } = out.fallback; out.fallback = rest; }
  return out;
}
/** The content hash of a component record: SHA-256 of the canonical JSON of
 *  its meaning (meaningOf). Exported so a test can show what does and does
 *  not move it. */
export const recordHash = (rec) => sha256hex(canon(meaningOf(rec)));
export const RECORDS = freeze(Object.fromEntries(DEFS.map((d) => {
  const rec = { kind: 'eido.component', v: 1, rung: 'engine', ...d };
  return [d.name, { ...rec, hash: recordHash(rec) }];
})));
export const CATEGORIES = [...new Set(DEFS.map((d) => d.category))];
export const recordFor = (name) => RECORDS[name] ?? null;

const MOTION = { pendulum: 'Pendulum', spin: 'Spin', orbit: 'Orbit', oscillate: 'Oscillate', path: 'Path' };
const MOTION_TYPE = Object.fromEntries(Object.entries(MOTION).map(([k, v]) => [v, k]));
const MOTION_STAMPS = ['t0', 'cause', 'by'];
const STAMPS = ['placer', 'born', 'actor', 'ts', 'box'];
const FLAG = { lock: 'Lock' };

const pick = (o, keys) => Object.fromEntries(keys.filter((k) => o[k] !== undefined).map((k) => [k, o[k]]));
const omit = (o, keys) => Object.fromEntries(Object.entries(o).filter(([k]) => !keys.includes(k)));

const isBag = (v) => v != null && typeof v === 'object' && !Array.isArray(v);
const COMP_WIRE = { Light: { color: 'color', intensity: 'intensity', range: 'range', decay: 'decay', important: 'important' }, Collider: { shape: 'shape' } };
function compInstance(type, key, data) {
  const params = {}; const extra = {}; let wire;
  for (const [k, v] of Object.entries(data)) {
    if (COMP_WIRE[type][k]) params[COMP_WIRE[type][k]] = v;
    else if (type === 'Light' && k === 'daytime') { if (v === 'full') params.burnsAtNoon = true; else wire = { ...(wire ?? {}), daytime: v }; }
    else (extra.unknown ??= {})[k] = v;
  }
  return { type, key, params, ...(wire ? { wire } : {}), ...(Object.keys(extra).length ? { extra } : {}) };
}
function compBag(inst) {
  const p = inst.params ?? {}; const bag = {};
  for (const [k, v] of Object.entries(p)) {
    if (k === 'burnsAtNoon') { if (v === true) bag.daytime = 'full'; } else bag[k] = v;
  }
  if (inst.wire?.daytime !== undefined && bag.daytime === undefined) bag.daytime = inst.wire.daytime;
  return Object.assign(bag, inst.extra?.unknown ?? {});
}

/** Read a folded entity (shared/protocol/fold.js) as { components, stamps }.
 *  Every key of the record lands in exactly one place: a component instance
 *  (`{ type, key?, params, extra? }`, `key` = the comp-bag key it came from),
 *  or `stamps`. `extra` holds a bag's keys the record has no parameter for, so
 *  nothing is dropped; test/shared/components-corpus-test.ts counts them. */
export function componentsOf(ent) {
  if (!ent || typeof ent !== 'object') return { components: [], stamps: {} };
  ent = recordOf(ent);
  const out = [];
  const tf = pick(ent, ['pos', 'q', 'yaw', 'scale', 'scale3']);
  out.push({ type: 'Transform', params: tf });
  if (ent.model !== undefined) out.push({ type: 'Model', params: { lib: ent.model } });
  if (ent.collide !== undefined) out.push({ type: 'Collider', params: { shape: ent.collide } });
  if (ent.parent !== undefined) out.push({ type: 'Parent', params: { ...ent.parent } });
  const c = recordComponents(ent);
  for (const key of Object.keys(c)) {
    const data = c[key];
    if (key === 'model' || key === 'parent') continue;
    if (key in FLAG) { out.push({ type: FLAG[key], key, params: {}, wire: { value: data } }); continue; }
    if (key === 'hidden') { out.push({ type: 'Hidden', key, params: {}, wire: { value: data } }); continue; }
    if (key === 'label') { out.push({ type: 'Label', key, params: { text: data } }); continue; }
    if (key === 'description' && typeof data === 'string') { out.push({ type: 'Description', key, params: { text: data } }); continue; }
    if ((key === 'motion' || key.startsWith('motion:')) && data && typeof data === 'object' && MOTION[data.type]) {
      const type = MOTION[data.type];
      const known = Object.keys(RECORDS[type].params);
      const params = {}; const extra = {};
      for (const [k, v] of Object.entries(data)) {
        if (k === 'type') continue;
        if (k === 'node' && key.startsWith('motion:') && typeof v === 'string') { params.part = v; continue; }
        if (known.includes(k)) params[k] = v;
        else if (type === 'Spin' && (k === 'degPerSec' || k === 'rpm')) { params.rate = v; (extra.rateKey ??= k); }
        else if (type === 'Orbit' && k === 'degPerSec') { params.rate = v; extra.rateKey = k; }
        else if ((type === 'Pendulum' || type === 'Oscillate') && k === 'amplitude') { params.amp = v; extra.ampKey = k; }
        else if (MOTION_STAMPS.includes(k)) (extra.stamps ??= {})[k] = v;
        else (extra.unknown ??= {})[k] = v;
      }
      const inst = { type, key, params };
      if (Object.keys(extra).length) inst.extra = extra;
      out.push(inst);
      continue;
    }
    if ((key === 'light' || key === 'collider') && isBag(data)) { out.push(compInstance(key === 'light' ? 'Light' : 'Collider', key, data)); continue; }
    if (key === 'physics' && isBag(data)) { out.push({ type: 'Physics', key, params: { ...data } }); continue; }
    if (key === 'mesh' && isBag(data)) { out.push({ type: 'Mesh', key, params: { ...data } }); continue; }
    if (key === 'zone' && isBag(data)) { out.push({ type: 'Zone', key, params: { ...data } }); continue; }
    if (key === 'gi-volume' && isBag(data)) { out.push({ type: 'GiVolume', key, params: { ...data } }); continue; }
    if (key === 'reflection-probe' && isBag(data)) { out.push({ type: 'ReflectionProbe', key, params: { ...data } }); continue; }
    if (key === 'mirror' && isBag(data)) { out.push({ type: 'Mirror', key, params: { ...data } }); continue; }
    if (key === 'pivot' && isBag(data) && Array.isArray(data.pos) && data.pos.length === 3 && Object.keys(data).every((k) => k === 'pos')) { out.push({ type: 'Pivot', key, params: { pos: data.pos } }); continue; }
    const simple = { sockets: ['Sockets', 'slots'], reactions: ['Reactions', 'actions'], structure: ['Structure', 'plan'], captions: ['Captions', 'feed'], grabbable: ['Grabbable', 'spec'], openable: ['Openable', 'spec'] };
    if (simple[key]) { out.push({ type: simple[key][0], key, params: { [simple[key][1]]: data } }); continue; }
    if ((key === 'look-at' || key.startsWith('look-at:')) && isBag(data)) { out.push({ type: 'LookAt', key, params: { ...data } }); continue; }
    if (key === 'story' && isBag(data)) { out.push({ type: 'Story', key, params: { ...data } }); continue; }
    if (key === 'text' && isBag(data)) { out.push({ type: 'Text', key, params: { ...data } }); continue; }
    if (key === 'stage' && data && typeof data === 'object' && !Array.isArray(data)) { out.push({ type: 'Stage', key, params: { ...data } }); continue; }
    if ((key === 'particles' || key === 'picture' || key === 'decal' || key === 'sound' || key === 'video') && data && typeof data === 'object' && !Array.isArray(data)) {
      const type = { particles: 'Particles', picture: 'Picture', decal: 'Decal', sound: 'Sound', video: 'Video' }[key];
      const rec = RECORDS[type];
      const params = {}; const extra = {};
      for (const [k, v] of Object.entries(data)) {
        const pk = Object.entries(rec.params).find(([name, s]) => (s.wire ?? name) === k)?.[0];
        if (pk) params[pk] = v; else (extra.unknown ??= {})[k] = v;
      }
      out.push({ type, key, params, ...(Object.keys(extra).length ? { extra } : {}) });
      continue;
    }
    out.push({ type: 'Annotation', key, params: { type: key, data } });
  }
  return { components: out, stamps: pick(ent, STAMPS) };
}

/** Write a component list back in today's spelling. The inverse of
 *  componentsOf: entityOf(componentsOf(e)) deep-equals e for every entity the
 *  corpus holds. Key order may differ: compare with sameRecord (canon() sorts keys). */
export function entityOf({ components, stamps = {} }) {
  const ent = {};
  const comp = {};
  for (const inst of components) {
    const p = inst.params ?? {};
    switch (inst.type) {
      case 'Transform': {
        Object.assign(ent, p);
        break;
      }
      case 'Light': {
        comp[inst.key ?? 'light'] = compBag(inst);
        break;
      }
      case 'Model': ent.model = p.lib; break;
      case 'Collider': if (inst.key != null) comp[inst.key] = compBag(inst); else ent.collide = p.shape; break;
      case 'Physics': comp[inst.key ?? 'physics'] = { ...p }; break;
      case 'Parent': ent.parent = { ...p }; break;
      case 'Pivot': comp[inst.key ?? 'pivot'] = { pos: p.pos }; break;
      case 'Lock': case 'Hidden': comp[inst.key] = inst.wire?.value ?? true; break;
      case 'Label': comp[inst.key ?? 'label'] = p.text; break;
      case 'Description': comp[inst.key ?? 'description'] = p.text; break;
      case 'Pendulum': case 'Spin': case 'Orbit': case 'Oscillate': case 'Path': {
        const x = inst.extra ?? {};
        const bag = { type: MOTION_TYPE[inst.type] };
        for (const [k, v] of Object.entries(p)) {
          if (k === 'rate') bag[x.rateKey ?? 'degPerSec'] = v;
          else if (k === 'amp' && x.ampKey) bag[x.ampKey] = v;
          else bag[k] = v;
        }
        Object.assign(bag, x.stamps ?? {}, x.unknown ?? {});
        comp[inst.key ?? 'motion'] = bag;
        break;
      }
      case 'Sockets': comp[inst.key ?? 'sockets'] = p.slots; break;
      case 'Grabbable': comp[inst.key ?? 'grabbable'] = p.spec; break;
      case 'Openable': comp[inst.key ?? 'openable'] = p.spec; break;
      case 'Reactions': comp[inst.key ?? 'reactions'] = p.actions; break;
      case 'Structure': comp[inst.key ?? 'structure'] = p.plan; break;
      case 'Captions': comp[inst.key ?? 'captions'] = p.feed; break;
      case 'LookAt': comp[inst.key ?? 'look-at'] = { ...p }; break;
      case 'Story': comp[inst.key ?? 'story'] = { ...p }; break;
      case 'Text': comp[inst.key ?? 'text'] = { ...p }; break;
      case 'Stage': comp[inst.key ?? 'stage'] = { ...p }; break;
      case 'Mesh': comp[inst.key ?? 'mesh'] = { ...p }; break;
      case 'Zone': comp[inst.key ?? 'zone'] = { ...p }; break;
      case 'GiVolume': comp[inst.key ?? 'gi-volume'] = { ...p }; break;
      case 'ReflectionProbe': comp[inst.key ?? 'reflection-probe'] = { ...p }; break;
      case 'Mirror': comp[inst.key ?? 'mirror'] = { ...p }; break;
      case 'Particles': case 'Picture': case 'Sound': case 'Video': {
        const rec = RECORDS[inst.type]; const bag = {};
        for (const [k, v] of Object.entries(p)) bag[rec.params[k]?.wire ?? k] = v;
        Object.assign(bag, inst.extra?.unknown ?? {});
        comp[inst.key ?? inst.type.toLowerCase()] = bag;
        break;
      }
      case 'Annotation': comp[inst.key ?? p.type] = p.data; break;
      default: throw new Error(`entityOf: no alias for ${inst.type}`);
    }
  }
  Object.assign(ent, comp);
  return { ...ent, ...stamps };
}

/** Canonical-JSON equality with key order ignored (the corpus test's oracle). */
export const sameRecord = (a, b) => canon(a) === canon(b);

/** The library, grouped for an "Add Component" menu: what may be added to
 *  this entity now (needs met, not already present unless repeatable).
 *  { unmet: true } also lists the ones whose needs are NOT met, each with
 *  `unmet: [names]` — the editor decides whether such a need is added for
 *  you or asked about (shared/edit-schema.js). `met(need)` may override the
 *  plain "a component of that type is present" test. */
const REPEATABLE = new Set(['Pendulum', 'Spin', 'Orbit', 'Oscillate', 'Path', 'Annotation']);
export function addable(components, { unmet = false, met = null } = {}) {
  const have = new Set(components.map((c) => c.type));
  const isMet = (n) => (met ? met(n) : have.has(n));
  const out = [];
  for (const d of DEFS) {
    if (d.builtin || d.readOnly || d.world || (!REPEATABLE.has(d.name) && have.has(d.name))) continue;
    const missing = (d.needs ?? []).filter((n) => !isMet(n));
    if (missing.length && !unmet) continue;
    out.push({ name: d.name, category: d.category, summary: d.summary, hash: RECORDS[d.name].hash, ...(missing.length ? { unmet: missing } : {}) });
  }
  return out;
}

export const LIGHT_DEFAULTS = Object.freeze((({ color, intensity, range }) => ({ color, intensity, range }))(materialize('light', {}).value));
const finite = (v) => typeof v === 'number' && Number.isFinite(v);

/** The light an entity casts, normalized, or null: a plain-object comp.light on any entity (a bare light, or an imported
 *  lamp that is a model too). A field of the wrong type reads as its default — never a throw, never NaN reaching the rig. */
export function lightOf(ent) {
  if (!ent || typeof ent !== 'object') return null;
  const src = isBag(ent?.light) ? ent.light : null;
  if (!src) return null;
  if (src.kind !== undefined && !COMPONENTS.light.enums.kind.includes(src.kind)) return null;
  // an unknown daytime drops only daytime (spec/PROTOCOL.md §9.2): it reads at its meaning of absence; kind says what the light IS, so an unknown kind is no light
  const daytime = COMPONENTS.light.enums.daytime.includes(src.daytime) ? src.daytime : undefined;
  const decay = finite(src.decay) && src.decay >= 0 && src.decay <= 4 ? src.decay : undefined;
  return {
    color: finite(src.color) && src.color >= 0 && src.color <= 0xffffff ? Math.round(src.color) : LIGHT_DEFAULTS.color,
    // absent: the kind's default (componentspec lightDefault); a lamp stored before decay existed (none written) read 16, main's
    intensity: finite(src.intensity) && src.intensity >= 0 ? src.intensity : src.kind !== 'directional' && decay === undefined ? 16 : lightDefault(src.kind).intensity,
    range: finite(src.range) && src.range > 0 ? src.range : LIGHT_DEFAULTS.range,
    important: src.important === true,
    shadows: src.shadows === true,
    ...(finite(src.size) && src.size > 0 ? { size: Math.min(src.size, COMPONENTS.light.ranges.size.max) } : {}),   // a point's when absent
    decay: decay ?? 1.7,
    daytime: daytime ?? 'dim',
    bakeMode: src.bakeMode === 'disabled' || src.bakeMode === 'static' ? src.bakeMode : 'dynamic',
    // a directional light's alone; absent or unknown reads light-only (componentspec absentMeans: what a sun did before the field)
    ...(src.kind === 'directional' ? { skyMode: COMPONENTS.light.enums.skyMode.includes(src.skyMode) ? src.skyMode : 'light-only' } : {}),
    ...(src.kind === 'spot' ? (() => { const angle = finite(src.angle) && src.angle > 0 && src.angle <= Math.PI / 2 ? src.angle : Math.PI / 4;
      return { kind: 'spot', angle, inner: finite(src.inner) && src.inner >= 0 && src.inner < angle ? src.inner : 0, ...(mediaTier(src.projector, 'image').tier !== 'bad' ? { projector: src.projector } : {}) }; })()
      : src.kind === 'directional' ? { kind: 'directional' } : {}),
  };
}

/** The collider preference the browser hands fitCollider: comp.collider.shape
 *  "mesh" (or the older "exact") as "exact", "box" as itself, else the legacy spawn `collide` verbatim (as
 *  the browser always passed it), else undefined (= decide by size). "sphere" is a physics request (spec/PHYSICS.md §3.1): to
 *  walk on, a ball is what its size decides. */
export function colliderOf(ent) {
  const s = isBag(ent?.collider) ? ent.collider.shape : undefined;
  if (s === 'mesh' || s === 'exact') return 'exact';
  if (s === 'box') return s;
  return ent?.collide;
}

/** A `mesh` component a reader may draw: a bag whose shape the registry names (a malformed mesh is absent, never a throw). */
export const isMeshBag = (m) => isBag(m) && COMPONENTS.mesh.enums.shape.includes(m.shape);

export const MESH_SHAPES = COMPONENTS.mesh.enums.shape;
/** Why a comp of type mesh/light/collider would be refused, or null; the inspector and blueprints ask here, so a
 *  refusal reads the same. `data: null` (removal) is always fine; keys a record does not name are allowed. */
export function compRefusal(type, data, ent = null) {
  if (data == null) return null;
  if (type === 'mesh') {
    if (!isBag(data) || !MESH_SHAPES.includes(data.shape)) return `a mesh component is {shape: ${MESH_SHAPES.join('|')}, size: [x, y, z]}`;
    if (data.size !== undefined && !(Array.isArray(data.size) && data.size.length === 3 && data.size.every((x) => finite(x) && x >= 0.05 && x <= 200))) return 'mesh size is [x, y, z] in metres, each 0.05 to 200';
    return null;
  }
  if (type === 'light') {
    if (!isBag(data)) return 'a light component is an object: {color?, intensity?, range?, decay?, important?, daytime?}';
    if (data.color !== undefined && !(Number.isInteger(data.color) && data.color >= 0 && data.color <= 0xffffff)) return 'light color is an integer 0…0xffffff (e.g. 16767392 for 0xffd9a0)';
    if (data.intensity !== undefined && !(finite(data.intensity) && data.intensity >= 0)) return 'light intensity is a number ≥ 0';
    if (data.range !== undefined && !(finite(data.range) && data.range > 0)) return 'light range is a number of metres > 0';
    if (data.important !== undefined && typeof data.important !== 'boolean') return 'light important is true or false';
    if (data.daytime !== undefined && !COMPONENTS.light.enums.daytime.includes(data.daytime)) return 'light daytime is dim (follows the day) or full (burns at noon too)';
    if (data.skyMode !== undefined && !COMPONENTS.light.enums.skyMode.includes(data.skyMode)) return 'light skyMode is light-only (it lights; the sky keeps its clock sun), light-and-sky (the sky’s sun follows it too) or sky-only (the sky’s sun, lighting nothing)';
    if (data.atmosphere !== undefined && typeof data.atmosphere !== 'boolean') return 'light atmosphere is true (the air colours a low sun) or false';
    if (data.bakeMode !== undefined && !COMPONENTS.light.enums.bakeMode.includes(data.bakeMode)) return 'light bakeMode is dynamic (its bounce light is baked), disabled (a bake leaves it out) or static (all of its light is baked)';
    if (data.projector !== undefined) { const t = mediaTier(data.projector, 'image'); if (t.tier === 'bad') return `light projector: ${t.why}. It takes ${t.fix}`; }
    if (data.size !== undefined && !(finite(data.size) && data.size >= 0 && data.size <= 10)) return 'light size is the lamp’s radius in metres, 0 to 10 (0: every shadow edge the same)';
    if (data.angularDistance !== undefined && !(finite(data.angularDistance) && data.angularDistance >= 0 && data.angularDistance <= Math.PI / 2)) return 'light angularDistance is how wide the sun looks, 0 to π/2 radians (the real sun: 0.0093)';
    if (data.decay !== undefined && !(finite(data.decay) && data.decay >= 0 && data.decay <= 4)) return 'light decay is a falloff exponent 0..4 (2 = inverse square)';
    return spotConeRefusal(materialize('light', data).value, isBag(ent?.light) ? ent.light : null);
  }
  if (type === 'collider') {
    if (!isBag(data) || (data.shape !== 'mesh' && data.shape !== 'exact' && data.shape !== 'box' && data.shape !== 'sphere')) return 'a collider component is {shape: "mesh"} (its triangles), {shape: "box"} (its bounding box) or {shape: "sphere"} (a ball, for physics); remove it (data: null) to let the size decide';
    return null;
  }
  return null;
}

/** A socket's body block (shared by the authority, the client and the agent): present = a person can attach there by
 *  using it. The whole shape and its defaults live in shared/socket-body.js; read here so every consumer has one name. */
export { bodyOf } from './socket-body.js';

/** A socket's full rotation in its thing's frame (Unreal sockets: a transform, not a heading): a rocket's seat lies
 *  on its back, a bunk lies flat. A socket written with a bare yaw is read the same way. */
export const socketQ = (sock) => qNorm(sock?.q) ?? qFromYaw(Number.isFinite(sock?.yaw) ? sock.yaw : 0);
