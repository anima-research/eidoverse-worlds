import { checkSocket, checkStation } from "../socket-body.js";
import { checkGrabbable } from "../grab.js";
import { forecastSpellingRefusal } from "../forecast.js";
import { isEntityId, isIdentity } from "./fold.js";
import { COMPONENTS, registered, baseOf, isNamespaced, materialize, outOfRange, rangeWords } from "./component-spec.js";
import { graphemes, cleanText } from "../text.js";
import { mediaTier } from "../media-src.js";
import { sourceIdProblem } from "../video.js";
import { shapeError } from "./shapes.js";
import { isNum } from "./is.js";
import { Refusal, refuse } from "./refusal.js";

const TYPES = { number: isNum, int: Number.isInteger, string: (x) => typeof x === "string", bool: (x) => typeof x === "boolean", any: () => true,
  sha256: (x) => typeof x === "string" && /^sha256:[0-9a-f]{64}$/.test(x),
  vec3: (x) => Array.isArray(x) && x.length === 3 && x.every(isNum),
  axis: (x) => (Array.isArray(x) && x.length === 3 && x.every(isNum)) || x === "x" || x === "y" || x === "z",
  array: Array.isArray, object: (x) => x && typeof x === "object" && !Array.isArray(x),
  ref: (x) => isEntityId(x), refs: (x) => Array.isArray(x) && x.every((y) => isEntityId(y)), person: (x) => isIdentity(x), people: (x) => Array.isArray(x) && x.every((y) => isIdentity(y)),
  target: (x) => typeof x === "string" && (isEntityId(x) || /^@[a-z]+$/.test(x)), scope: (x) => x === "self" || x === "subtree" || (Array.isArray(x) && x.every((y) => y === "self" || isEntityId(y))) };

export function guessKey(k, allowed) {
  const lev = (a, b) => { const m = Array.from({ length: a.length + 1 }, (_, i) => [i]); for (let j = 1; j <= b.length; j++) m[0][j] = j;
    for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) m[i][j] = Math.min(m[i-1][j] + 1, m[i][j-1] + 1, m[i-1][j-1] + (a[i-1] === b[j-1] ? 0 : 1)); return m[a.length][b.length]; };
  const x = k.toLowerCase();
  return allowed.map((a) => { const y = a.toLowerCase(); const pre = Math.min(x.length, y.length) >= 2 && (y.startsWith(x) || x.startsWith(y));
    return [a, pre ? Math.abs(y.length - x.length) / 100 : lev(x, y)]; })
    .filter(([a, d]) => d < 1 || d <= Math.max(1, Math.floor(Math.max(k.length, a.length) / 3))).sort((p, q) => p[1] - q[1]).slice(0, 3).map(([a]) => a);
}

const GRID_REF = /^store\/heightmaps\/[0-9a-f]{16}\.json$/, FEATURE_TYPES = ["hill", "ridge", "flatten"];
const fin = (x) => typeof x === "number" && Number.isFinite(x);
function terrainShapeCheck(at, v, def) {
  if (Array.isArray(v.features)) v.features.forEach((f, i) => {
    const here = `${at}.features[${i}]`;
    if (!f || typeof f !== "object" || !FEATURE_TYPES.includes(f.type)) refuse("shape", `${here} must be {type: hill | ridge | flatten, …}`, def.help);
    const pts = f.type === "ridge" ? ["x1", "z1", "x2", "z2"] : ["x", "z"];
    for (const k of [...pts, "radius", "height", ...(f.edge !== undefined ? ["edge"] : [])]) if (!fin(f[k])) refuse("shape", `${here}.${k} must be a finite number`, def.help);
    if (!(f.radius > 0.05 && f.radius <= 2000)) refuse("bounds", `${here}.radius is ${f.radius}; it must be 0.05 < radius ≤ 2000 (m)`, def.help);
    if (Math.abs(f.height) > 500) refuse("bounds", `${here}.height is ${f.height}; it must be within ±500 (m)`, def.help);
    for (const k of pts) if (Math.abs(f[k]) > 100000) refuse("bounds", `${here}.${k} is ${f[k]}; it must be within ±100000 (m)`, def.help); });
  const h = v.heightmap;
  if (h != null) {
    if (typeof h !== "object" || Array.isArray(h)) refuse("shape", `${at}.heightmap must be {grid, min, max} or null`, def.help);
    if (typeof h.grid !== "string" || !GRID_REF.test(h.grid)) refuse("shape", `${at}.heightmap.grid must be store/heightmaps/<16 hex>.json (POST /upload?as=heightmap)`, def.help);
    for (const k of ["min", "max"]) if (h[k] !== undefined && !fin(h[k])) refuse("shape", `${at}.heightmap.${k} must be a finite number`, def.help);
    const min = h.min ?? 0, max = h.max ?? 10;
    if (Math.abs(min) > 500 || Math.abs(max) > 500) refuse("bounds", `${at}.heightmap min/max are ${min}/${max}; each must be within ±500 (m), the ground every client builds`, def.help);
    if (!(min < max)) refuse("bounds", `${at}.heightmap.min (${min}) must be below max (${max})`, def.help);
  }
  if (Array.isArray(v.layers)) v.layers.forEach((l, i) => { const here = `${at}.layers[${i}]`;
    if (!l || typeof l !== "object" || Array.isArray(l) || Object.keys(l).some((k) => k !== "color" && k !== "repeat")) refuse("shape", `${here} must be {color?: 0xRRGGBB, repeat?: tiles across its size}`, def.help);
    if (l.color !== undefined && !(Number.isInteger(l.color) && l.color >= 0 && l.color <= 0xffffff)) refuse("shape", `${here}.color is an int 0xRRGGBB (sRGB)`, def.help);
    if (l.repeat !== undefined && !(fin(l.repeat) && l.repeat > 0 && l.repeat <= 4096)) refuse("bounds", `${here}.repeat is how many times it tiles across the ground, 0 < repeat ≤ 4096`, def.help); });
}

const DROPPED_FIX = {
  "motion.amplitude": "amp is the one spelling: {type: 'pendulum', amp: 0.3}",
  "motion.part": "a node of its model moves as its own component: set {id, component: 'motion:<slot>', value: {node: <the node's name, as its file spells it>, type, …}} (<slot>: any short tag [a-z0-9-]; the editors use the node's name, or a sanitized form of it)",
  "physics.material": "physics.surface names a surface:<name> (reserved until an engine reads surfaces)",
  "physics.layers": "collision filters come back as named groups; leave it out",
  "physics.mask": "collision filters come back as named groups; leave it out",
  "physics.ccd": "eidosim sweeps every body; leave it out",
  "parent.order": "leave it out: siblings have no stored order",
  "picture.part": "a picture is a quad of its own; an image on a node of a model is set {id, component: 'material', value: {node, texture}}",
  "picture.flip": "an image on a node of a model is set {id, component: 'material', value: {node, texture}}",
  "terrain.water": "set {id: '@world', component: 'water', value: {level, color?, opacity?, kind?, flow?}}",
  "sky.clock": "a tz present is the wall clock: {tz: 'Europe/Paris'}",
  "sky.gradient": "color: {stops: [{at: 0, color: 0xff7ab8}, {at: 1, color: 0x4a2a8a}], blend: 'linear', space: 'oklab'}: at 0 is the horizon, 1 straight up",
  "sky.weatherSeconds": "transition (seconds) is the one spelling",
  "sky.weatherK": "weatherIntensity is the one spelling",
  "sky.exposure": "set {id: '@world', component: 'environment', value: {tonemapExposure}, merge: true} (the same × before the tone curve)",
  "sky.fog": "set {id: '@world', component: 'environment', value: {fogDensity}, merge: true}: a density per metre, 0.018 × the old number",
};
const DROPPED_DYM = { "motion.amplitude": ["amp"], "physics.material": ["surface"], "light.day": ["daytime"], "light.projector": ["cookie"], "sky.weatherSeconds": ["transition"], "sky.weatherK": ["weatherIntensity"], "sky.clock": ["tz"], "sky.gradient": ["color"], "terrain.water": ["water"], "sky.exposure": ["environment"], "sky.fog": ["environment"] };

export function unknownKeys(at, v, allowed, what) {
  for (const k of Object.keys(v)) if (!allowed.includes(k)) { const dym = guessKey(k, allowed);
    refuse("schema", `${at}: unknown key '${k}'${dym.length ? `; did you mean '${dym[0]}'?` : ""}`, `${what} takes: ${allowed.join(", ")}`, { didYouMean: dym }); }
}

function lev(a, b) { const d = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) { let prev = d[0]; d[0] = i; for (let j = 1; j <= b.length; j++) { const t = d[j]; d[j] = Math.min(d[j] + 1, d[j - 1] + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1)); prev = t; } }
  return d[b.length]; }

export const nearMiss = (name) => name === "physics-area" ? ["physics-volume"] : Object.keys(COMPONENTS).filter((k) => k !== name && Math.abs(k.length - name.length) <= 2 && lev(k, name) <= (k.length > 4 ? 2 : 1));

export function mediaValueCheck(comp, v, at, obj) {
  if ((comp === "picture" || comp === "sound") && obj && v.src !== undefined) { const t = mediaTier(v.src, comp === "picture" ? "image" : "audio");
    if (t.tier === "bad") refuse("shape", `${at}.src: ${t.why}`, t.fix); }
  if ((comp === "material" || comp === "decal") && obj && v.texture !== undefined) { const t = mediaTier(v.texture, "image"); if (t.tier === "bad") refuse("shape", `${at}.texture: ${t.why}`, t.fix); }
  if (comp === "light" && obj && v.cookie !== undefined) { const t = mediaTier(v.cookie, "image"); if (t.tier === "bad") refuse("shape", `${at}.cookie: ${t.why}`, t.fix); }
  if (comp === "video" && obj && v.source !== undefined) { const bad = sourceIdProblem(v.source);
    if (bad) refuse("shape", `${at}.source: ${bad}`, "schema {component: 'video'}"); }
  if ((comp === "sound" || comp === "video") && obj && isNum(v.near) && isNum(v.radius) && v.near > v.radius) refuse("bounds", `${at}.near (${v.near}) is past radius (${v.radius})`, "near is where it's at full volume; radius is where it goes silent");
}

/** Why the catalogue would refuse this value (its shape only: no state, no rights), or null. For tools that ask
 *  whether a translated world is one the authority takes as it is (sweep), and editors validating writes. */
export function schemaRefusal(comp, v) { try {
    const ob = v && typeof v === "object" && !Array.isArray(v);
    mediaValueCheck(comp, ob ? materialize(comp, v).value : v, comp, ob);
    for (const [f, allowed] of Object.entries(COMPONENTS[comp.split(":")[0]]?.enums ?? {})) if (ob && v[f] !== undefined && !allowed.includes(v[f])) return `shape: ${comp}.${f} must be one of ${allowed.join(" | ")}, got ${JSON.stringify(v[f])}`;
    schemaCheck(comp, comp, v);
    return null; } catch (e) { if (e instanceof Refusal) return `${e.code}: ${e.reason}`; throw e; } }

export function schemaCheck(at, comp, v, { carry = false, guess = guessKey, allowKeys = [] } = {}) {
  const base = baseOf(comp), name = registered(base) ?? base, def = COMPONENTS[name];
  // PROTOCOL §4: a bare name is the registry's. An unregistered one is refused: a typo of a registered name says "did
  // you mean"; a versioned one (light@2) says a new meaning is registered first; anything else is someone's own
  // component, which carries a namespace (example.org/heart), so a later registry word never rereads old values.
  // `carry`: a fork's copy of what its parent already holds (an old world's bare invention travels as it was).
  if (name === "door") refuse("schema", `${at}: the opening behaviour is called 'openable' (chests, gates, lids and hatches open too)`, "openable {open: false, locked?, angle?, slide?, time?}; schema {component: 'openable'} says the rest", { didYouMean: ["openable"] });
  if (name === "placer") refuse("derived", `${at}: who made a thing is a view over the log (§0 rule 2), never stored`, "inspect {id} → derived.madeBy");
  if (!def) { if (isNamespaced(base) || carry) return;
    const ver = /^(.*)@[1-9][0-9]*$/.exec(name);
    if (ver && COMPONENTS[ver[1]]) refuse("schema", `${at}: '${name}' isn't registered yet: a changed meaning of '${ver[1]}' is a new name, registered (saying what it supersedes) before anyone writes it`, `use '${ver[1]}' as it is defined (schema {component: '${ver[1]}'}), or propose ${name} for the registry (shared/protocol/component-spec.js); a meaning of your own goes under your namespace: 'example.org/${name}'`, { didYouMean: [ver[1]] });
    const near = nearMiss(name);
    if (near.length) refuse("schema", `${at}: '${name}' isn't a component; did you mean '${near[0]}'?`, `${near[0]}: ${COMPONENTS[near[0]].help ?? ""}. A component of your own carries a namespace (e.g. 'example.org/${name}')`, { didYouMean: near });
    refuse("schema", `${at}: '${name}' isn't a registered component; bare names belong to the registry (PROTOCOL §4)`, `a component of your own carries a namespace: '<your domain or handle>/${name}', e.g. 'example.org/${name}'. It's kept and shown as it is; schema lists the registered ones`, { didYouMean: [`example.org/${name}`] });
  }
  if (def.keyed !== "optional" && !!def.keyed !== comp.includes(":")) refuse("shape", def.keyed ? `${at}: ${name} is keyed (${name}:<key>)` : `${at}: ${name} isn't keyed; write '${name}', not '${comp}'`, def.help ?? "");
  if (def.type && !TYPES[def.type](v)) refuse("shape", `${at} must be a ${def.type}, got ${JSON.stringify(v).slice(0, 40)}`, def.help ?? "");
  if (def.type === "string" && typeof v === "string") {
    if (def.choices && !def.choices.includes(v)) refuse("shape", `${at} is one of ${def.choices.join(", ")}, got ${JSON.stringify(v).slice(0, 40)}`, def.help ?? "");
    if (def.maxLen !== undefined && graphemes(v) > def.maxLen) refuse("bounds", `${at} is ${graphemes(v).toLocaleString("en")} characters; it must be ≤ ${def.maxLen}`, def.help ?? "");
    if (def.cleanAs && !carry) { const bad = cleanText(v, { lines: def.cleanAs === "lines" }); if (bad) refuse("shape", `${at} ${bad.why}`, bad.fix); } }
  if (name === "sky") { const bad = forecastSpellingRefusal(v?.forecast, at); if (bad) refuse(bad.code, bad.reason, bad.fix, { didYouMean: bad.didYouMean }); }
  if (name === "socket") { const bad = checkSocket(v, at); if (bad) refuse(bad.code, bad.reason, bad.fix || COMPONENTS.socket.help, bad.didYouMean ? { didYouMean: bad.didYouMean } : undefined); }
  if (name === "station") { const bad = checkStation(v, at); if (bad) refuse(bad.code, bad.reason, bad.fix || COMPONENTS.station.help, { ...(bad.didYouMean ? { didYouMean: bad.didYouMean } : {}), ...(bad.code === "reserved" ? { status: "reserved" } : {}) }); }
  if (name === "places" && !carry && v && typeof v === "object" && !Array.isArray(v)) for (const [k, p] of Object.entries(v)) { if (p === null) continue; const pat = `${at}.${k}`;
    if (!(p && typeof p === "object" && !Array.isArray(p))) refuse("shape", `${pat} must be {at: [x, y, z]} or {min: [x, y, z], max: [x, y, z]} (+ label), or null`, def.help);
    unknownKeys(pat, p, ["at", "min", "max", "label", "description"], "a place");
    const v3 = (x) => Array.isArray(x) && x.length === 3 && x.every((n) => isNum(n) && Math.abs(n) <= 1e5);
    // words alone lie over the place the model declares under this name (shared/places.js placesOf)
    if (p.at === undefined && p.min === undefined && p.max === undefined) { if (p.label === undefined && p.description === undefined) refuse("shape", `${pat} says nothing: a place has a position, or words for one the model declares`, def.help); }
    else if (p.at !== undefined ? (!v3(p.at) || p.min !== undefined || p.max !== undefined) : !(v3(p.min) && v3(p.max))) refuse("shape", `${pat} is a spot {at: [x, y, z]} or a room {min: [x, y, z], max: [x, y, z]}, in the thing's own frame (metres)`, def.help);
    if (p.label !== undefined && !(typeof p.label === "string" && graphemes(p.label) <= 80)) refuse("bounds", `${pat}.label is a string of at most 80 characters`, def.help);
    if (typeof p.label === "string") { const bad = cleanText(p.label, { lines: false }); if (bad) refuse("shape", `${pat}.label ${bad.why}`, bad.fix); }
    if (p.description !== undefined && !(typeof p.description === "string" && graphemes(p.description) <= 500)) refuse("bounds", `${pat}.description is a string of at most 500 characters`, def.help);
    if (typeof p.description === "string") { const bad = cleanText(p.description, { lines: true }); if (bad) refuse("shape", `${pat}.description ${bad.why}`, bad.fix); } }
  if (name === "grabbable") { const bad = checkGrabbable(v, at); if (bad) refuse(bad.code, bad.reason, bad.fix || COMPONENTS.grabbable.help, bad.didYouMean ? { didYouMean: bad.didYouMean } : undefined); }
  if (def.map) { if (!(v && typeof v === "object" && !Array.isArray(v)) || Object.values(v).some((x) => !TYPES[def.map](x))) refuse("shape", `${at} must be {<name>: ${def.map}}`, def.help ?? "");
    if (def.keyPattern) { const re = new RegExp(def.keyPattern); const bad = Object.keys(v).find((k) => !re.test(k)); if (bad !== undefined) refuse("shape", `${at}: '${bad}' isn't a name here (${def.keyPattern})`, def.help ?? ""); }
    if (def.maxKeys !== undefined && Object.keys(v).length > def.maxKeys) refuse("bounds", `${at} has ${Object.keys(v).length} entries; at most ${def.maxKeys}`, def.help ?? ""); }
  if (!def.fields) return;
  const fields = Object.keys(def.fields);
  if (!(v && typeof v === "object" && !Array.isArray(v))) refuse("shape", `${at} must be an object {${fields.join(", ")}}`, def.help);
  if (!carry) { const held = def.reservedFields?.find((k) => k in v);
    if (held !== undefined && name !== "grabbable" && name !== "station") refuse("reserved", def.reservedWhy?.[held] ? `${at}.${held} is reserved: not built yet (${def.reservedWhy[held]}); nothing may write it` : `${at}.${held} is a reserved field: no engine here reads it yet, so nothing may write it (the name and its meaning are held: schema {component: '${name}'})`, def.help, { status: "reserved" });
    const gone = Object.keys(def.dropped ?? {}).find((k) => k in v && !allowKeys.includes(k));
    if (gone !== undefined) refuse("schema", `${at}.${gone} is gone: ${def.dropped[gone]}`, DROPPED_FIX[`${name}.${gone}`] ?? def.help, DROPPED_DYM[`${name}.${gone}`] ? { didYouMean: DROPPED_DYM[`${name}.${gone}`] } : undefined); }
  unknownKeys(at, v, carry ? [...fields, ...(def.reservedFields ?? []), ...Object.keys(def.dropped ?? {})] : [...fields, ...allowKeys], name);
  const kind = v.kind ?? def.defaultKind;
  if (def.byKind) { if (!def.byKind[kind]) refuse("schema", `${at}.kind must be one of ${Object.keys(def.byKind).join(" | ")}, got ${JSON.stringify(v.kind)}`, def.help, { didYouMean: guess(String(v.kind), Object.keys(def.byKind)) });
    unknownKeys(at, v, def.byKind[kind], `${name} {kind: '${kind}'}`); }
  for (const [k, t] of Object.entries(def.fields)) if (v[k] !== undefined && !(v[k] === null && def.nullable?.includes(k)) && !TYPES[t](v[k])) refuse("shape", `${at}.${k} must be ${t}, got ${JSON.stringify(v[k]).slice(0, 40)}`, def.help);
  for (const k of def.required ?? []) if (v[k] === undefined) refuse("schema", `${at} needs ${k}`, def.help);
  // a field's grammar narrows its pinned type (physics.shape is `any` in every value ever stored): spec/PHYSICS.md §3.1
  for (const [k, g] of Object.entries(def.grammar ?? {})) if (v[k] !== undefined && g === "sha256" && !(typeof v[k] === "string" && /^sha256:[0-9a-f]{64}$/.test(v[k])))
    refuse("shape", `${at}.${k} must be a content hash sha256:<64 hex>, got ${JSON.stringify(v[k]).slice(0, 40)}`, def.help);
  for (const [k, g] of Object.entries(def.grammar ?? {})) if (v[k] !== undefined && g === "source-id") { const why = sourceIdProblem(v[k]);
    if (why) refuse("shape", `${at}.${k}: ${why}`, def.help); }
  for (const [k, g] of Object.entries(def.grammar ?? {})) if (v[k] !== undefined && g === "shape") { const why = shapeError(v[k]);
    if (why) refuse("shape", `${at}.${k}: ${why}`, "PHYSICS §3.1: a box [[min], [max]] or {type: sphere|capsule|cylinder|box|convex|mesh|compound, …}; the authority stamps it from the model"); }
  for (const [k, r] of Object.entries(def.ranges ?? {})) { const x = v[k]; if (x === undefined) continue;
    if (r.maxLen !== undefined || r.maxItems !== undefined) { const n = typeof x === "string" ? graphemes(x) : Array.isArray(x) ? x.length : 0;
      const cap = typeof x === "string" ? r.maxLen : r.maxItems;
      if (cap !== undefined && n > cap) refuse("bounds", `${at}.${k} is ${n.toLocaleString("en")} ${typeof x === "string" ? "characters" : "items"}; it must be ≤ ${cap}`, def.help);
      continue; }
    const bad = Array.isArray(x) ? x.some((n) => typeof n === "number" && outOfRange(r, n)) : outOfRange(r, x);
    if (bad) refuse("bounds", `${at}.${k} is ${JSON.stringify(x)}; ${Array.isArray(x) ? "each" : "it"} must be ${rangeWords(r)}`, def.help); }
  if (name === "script" && v.scope) unknownKeys(`${at}.scope`, v.scope, Object.keys(def.scopeFields), "a script's scope");
  if (name === "terrain") terrainShapeCheck(at, v, def);
  if (!carry) for (const [k, how] of Object.entries(def.clean ?? {})) if (typeof v[k] === "string") { const bad = cleanText(v[k], { lines: how === "lines" });
    if (bad) refuse("shape", `${at}.${k} ${bad.why}`, bad.fix); }
}
