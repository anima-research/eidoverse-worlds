import { emptyState as v1Empty, foldEntry } from "./fold.js";
import { featureOfOp, NEW_WORLD_FEATURES } from "../../shared/protocol/features.js";
import { emptyState as v4Empty, applyInPlace, opsOf, worldIdOf, DIALECT, VERSION } from "../../shared/protocol/fold.js";
import { unNegZero } from "../../shared/protocol/round.js";
import { canonRoles } from "../../shared/protocol/old-roles.js";
import { encRaw as enc, encNameRaw as encName, dec, partSlot } from "../../shared/protocol/names.js";
import { motionType } from "./shapes.js";
import { qNorm, qRotate } from "../../shared/rot.js";
import { waterParams } from "../../shared/water.js";
import { sha256 } from "../../shared/protocol/hash.js";
import { checkProvenance } from "../../shared/protocol/provenance.js";
import { COMPONENTS, registered } from "../../shared/protocol/componentspec.js";
import { modernize as newParticles, hashSeed, isLegacy, legacyOffsetOf, derivedEffect, effectAddress, effectProblem, EFFECT_LIMITS } from "../../shared/particle_effects.js";
import { CSS_NAMES } from "./cssnames.js";
import { mapGrassArgs } from "../../shared/flora_args.js";
import { repairComps, repairWorld, OLD_LIGHT_DECAY, legacyHosts, liftHostOps, renameFields } from "./shapes.js";
import { checkSocket, checkStation } from "../../shared/sockbody.js";
const PERSON24 = /^u-[a-z2-7]{24}$/;
import * as eidosim from "./eidosim-v1.js";
import { ENGINES, DEFAULT_ENGINE } from "../../shared/protocol/simlayer.js";

export const hexColor = (x) => { if (typeof x !== "string") return x; const m = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(x.trim());
  if (!m) return Object.hasOwn(CSS_NAMES, x.trim().toLowerCase()) ? CSS_NAMES[x.trim().toLowerCase()] : x;
  const h = m[1].length === 3 ? [...m[1]].map((d) => d + d).join("") : m[1]; return parseInt(h, 16); };
function splitUnknown(c, said = null) {
  if (c.light && typeof c.light === "object" && "color" in c.light) c.light = { ...c.light, color: hexColor(c.light.color) };
  if (c.light && typeof c.light === "object" && !Array.isArray(c.light) && "keep" in c.light) { const { keep, ...l } = c.light; c.light = { ...l, important: keep }; }
  for (const [k, v] of Object.entries(c)) {
    const name = k.split(":")[0], def = COMPONENTS[name];
    if (!def?.fields || name === "imported" || !v || typeof v !== "object" || Array.isArray(v)) continue;
    const extra = Object.keys(v).filter((f) => !(f in def.fields));
    if (!extra.length) continue;
    const lk = keyed("imported", dec(k));
    if (lk in c) continue;
    const keep = { ...v }, left = {};
    for (const f of extra) { left[f] = v[f]; delete keep[f]; }
    c[k] = keep; c[lk] = left;
    said?.(dec(k), extra);
  }
}
function newSockets(S, c) {
  if (!S || typeof S !== "object" || Array.isArray(S)) return S;
  const out = {}, left = {};
  for (const [slot, s] of Object.entries(S)) {
    if (!s || typeof s !== "object" || Array.isArray(s)) { out[slot] = s; continue; }
    const { pos, yaw: yaw0, part, pose, seatAnchor, ...rest } = s;
    if (seatAnchor !== undefined && seatAnchor !== "surface") rest.seatAnchor = seatAnchor;
    // v1's renderer turned the seat by `yaw ?? 0` through three.js, which coerces ("1.5" turns it); what can't turn is carried
    const yaw = yaw0 == null ? 0 : Number(yaw0);
    if (!Number.isFinite(yaw)) rest.yaw = yaw0;
    out[slot] = { pos: pos ?? [0, 0.5, 0], ...(Number.isFinite(yaw) && yaw !== 0 ? { q: yawQ(yaw) } : {}), ...(part !== undefined ? { part } : {}), body: { ...(pose !== undefined ? { pose } : {}), ...(seatAnchor === "surface" ? { anchor: "surface" } : {}) } };
    if (Object.keys(rest).length) left[slot] = rest;
  }
  if (Object.keys(left).length) c[keyed("imported", "sockets")] = left;
  return out;
}
function newCaptions(v) {
  if (!v || typeof v !== "object" || Array.isArray(v) || !Array.isArray(v.window) || !v.window.length) return v;
  const { window, mediaTime: _m, ...rest } = v;
  return { ...rest, line: window[window.length - 1] };
}
function newStory(v) {
  const out = { ...v };
  if (typeof v.practice === "string" && v.practice.trim()) out.text = (typeof v.text === "string" && v.text ? `${v.text}\n\n` : "") + v.practice.trim();
  if (typeof v.markedEntity === "string" && v.markedEntity) out.marks = [enc(v.markedEntity)];
  return out;
}
function newMotion(m0) {
  if (!m0 || typeof m0 !== "object" || Array.isArray(m0)) return m0;
  const m = motionType(m0) === m0.type ? m0 : { ...m0, type: motionType(m0) };
  if (!("rpm" in m)) return m;
  const { rpm, ...rest } = m;
  if (rest.degPerSec !== undefined) return rest;
  const rate = (rpm ?? 6) * 6;
  return Number.isFinite(rate) ? { ...rest, degPerSec: rate } : m;
}
function shapeRepaired(c) {
  return repairComps(c).c;
}
function newReactions(rx) {
  if (!rx || typeof rx !== "object") return rx;
  const out = {};
  for (const [k, h] of Object.entries(rx)) {
    if (h && typeof h === "object" && h.kind == null && typeof h.impulse === "number") {
      const { impulse, ...rest } = h;
      out[k] = { ...rest, kind: "impulse", angular: impulse };
    } else if (h && typeof h === "object" && h.component === "door") out[k] = { ...h, component: "openable" };
    else out[k] = h;
  }
  return out;
}

export const TRANSLATOR = "eidoverse/translate-v1@54";
/** The version number in a translator name ("eidoverse/translate-v1@20" → 20), or NaN. Compare numbers, never a regex
 *  of version digits: `@(1[4-9])` quietly stopped matching at @20 and broke four suites (10-22). */
export const translatorVersion = (name) => { const m = /@(\d+)$/.exec(String(name ?? "")); return m ? Number(m[1]) : NaN; };
export const TRANSLATOR_SIM = "eidoverse/translate-v1@54";
export const LAB_DOOR_KEY = "ed25519:rRoIPhqlc8rDxC1GZlfHOe1IBJYWQ8MDNg9QuZzMsic";
const b64url = (bytes) => { let s = ""; for (const x of bytes) s += String.fromCharCode(x); return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, ""); };
export function translatedGenesis(oldEntries, { key = LAB_DOOR_KEY, operator = key, nonce, provenance } = {}) {
  if (!nonce) { const h = sha256(oldEntries.map((e) => JSON.stringify(e)).join("\n")); nonce = b64url(Uint8Array.from(h.slice(0, 32).match(/../g), (x) => parseInt(x, 16))); }
  return { dialect: DIALECT, v: VERSION, nonce, owners: [[], [operator]], sequencer: key, requires: [...NEW_WORLD_FEATURES], ...(provenance ? { provenance } : {}) };   // a translated world is a new world (R 12-10)
}
export { enc, encName, dec };
const yawQ = (y) => [0, Math.sin(y / 2), 0, Math.cos(y / 2)];
const clone = (v) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));
const keyed = (prefix, k) => `${prefix}:${enc(k)}`;

const ENTITY_SKIP = new Set(["actor", "ts", "born"]);
export const DROPPED = {
  "entity.actor / entity.ts": "last writer and time: in v4 these are the entry envelope's actor and the act's at, not state",
  "entity.born": "incarnation seq: re-derived from the v4 log (the translated create's seq)",
  "mounts": "bodies sitting: presence in v4, never history (00:50 ruling 1); their old entries survive as acts",
  "recentChat / chatTotal": "the chat window: a reader of `say` entries does this in v4, not world state",
  "sky.by / sky.seq": "who set the sky (a display name) and at which seq, echoed into the value (and its forecast's): derived, and a person's name inside a value; the log says who set the sky (round-2 R8)",
  "placer": "who placed it: a view over the log in v4 (L2: no stored derived values); the old value survives in the old entry",
  "roles.<person> spectator / none": "there is no rung below the basic role (@17, R 10-21): the grant is carried as @world imported-roles:<id> as it was, and the person holds the world's newcomer role; v1's visitor and member are written basic (@52); in an owned world a `none` is also written @world imported-bans:<id>, so the door keeps them out (@36)",
  "roles['*']": "becomes @world `default-role` (the declared role for anyone not named); '*' is not an identity (§2.3); a `*` of none / spectator (upstream world access) becomes @world `access` {join: listed (, watch: anyone)}",
  "comp.guard": "merged into `lock` (PROTOCOL-v4 §5, R 19:58): a truthy guard becomes lock {rank: 'builder'} (@12; was true), which binds everyone (the placer too) and any builder may lift; the guard's authorship protection is dropped by design. stats.guards counts the things this happened to, so the world's owners can be told",
  "roles.<person>.caption": "a v1 caption deed (to caption one thing while it is the incarnation the deed was granted for) becomes the person's place in that thing's captioners {ids}; a deed on a timed grant, or for a thing replaced or gone, stays carried in imported:roles:<id> (captioners has no end)",
  "captions.window / captions.mediaTime": "v1's bag kept the session's newest lines and the playhead; v4's captions holds the current line (the window's last). The earlier lines are the log's own caption acts",
  "comp.door": "renamed `openable` (R 10-07), and a reaction's component 'door' with it: the same value under v4's name (@5)",
  "roles.sub / bans.sub": "an account subject is person data (PROTOCOL §9.2): never written into a value (@12). With an identity mapper it is how the person's id is found (the key); without one it is dropped. A ban's `by`, who banned, stays as v1 kept it, unless it is itself an account: then it is that person's id (@19), or dropped without a mapper",
  "behaviors.authorSub, and any other account in a value": "the binding's author's account (the v1 server's bySub), and any account-shaped sub or *Sub a value carries: never written into a value (@16). With an identity mapper the binding's is how its author's id is found; without one it is dropped. A sub or *Sub that isn't account-shaped is ordinary data and stays, except a grant's or a ban's own top-level sub, the server's stamp of the person's account (roles.sub / bans.sub)",
  "an entry keyed by an account in a value, and a component an account names and fills": "an entry keyed by an account in a value, or a component whose name has an account's (`ownerSub`) and whose whole value is one, is person data (PROTOCOL §9.2): in the state it is dropped with what it held (@19); in a copied request (the translated act's genesis, an old request) an entry keyed by one is keyed by its person's id, and a comp request's data becomes it, each dropped without an identity mapper. A role or ban kept by its account isn't a value: it is kept, keyed by its person's id (with a mapper) or by its account, encoded (without one)",
  "comp['particles:<name>']": "a thing's second (third, …) emitter (upstream #256) becomes a child thing carrying it: parent {to: the thing}, label <name>, its own `particles`, its seed the one v1 drew it with (@15). v4 keeps one particles per thing",
  "particles.wobble / up / spread / gravity / grow / swirl / twinkle / converge / rotate / color / blending": "upstream #256's preset overrides (the old builder's table) become a DERIVED effect document (@24): the Essential with those knobs read as the builder read them, stored in the world by its content address and named by the particles component (particlesOf); a knob with no faithful reading stays in imported:particles, listed. Gravity is the world frame now, as every Essential's. `scale` is the instance's own scale",
  "sound.look": "renamed description (@21, R 10-27): the same words under today's name",
  "picture.flip false": "main's default (the node's own UVs): the material's own reading, so nothing is written (@22)",
  "motion.rpm": "becomes degPerSec = rpm × 6 (@5): the rate the renderer drew, under the authority's one name for it",
  "motion.type": "the back-and-forth along an axis is written oscillate (@14, R 10-17 21:40; shared/protocol/names.js OLD_MOTION_TYPES holds the old word): the same motion under today's name",
  "motion.part": "a bare motion naming a part becomes motion:<slot> {node: <the part's name>} (@12; the slot is shared/protocol/names.js partSlot of the name: the name itself when it is a §2.3 tag, else a sanitized form with 8 hex of its sha256): when the thing already has a motion on that node, that one wins and the bare one is dropped (the renderer drew both on one node, the keyed one last). A keyed motion carries node (its key's tag, the old reading)",
  "physics.layers / physics.mask / physics.ccd": "cut (./shapes.js, the shape audit): main's sim never read them, so they reach neither physics nor imported:physics",
  "a mounted thing's own pos/yaw/q": "v1 keeps a riding thing's pre-mount pose, unused until a dismount; v4's transform IS the pose it rides at (local to its parent: v1's offset, or its socket's pos, and q/yaw). The parent's offset/yaw/q are that transform, not a second copy (L2)",
};
export const DEFERRED = {};
export const CARRIED = {
  traversal: { feature: "climb route", to: "one child per route: climb {points (path), reach (radius), speed} + label (name)" },
  collision: { feature: "collision on/off toggle", to: "collider {enabled}" },
  vehicle: { feature: "vehicle", to: "drive {maxSpeed: speed, turnRate, climbRate: speed} on the host + a helm child (socket at helm, station {action: 'drive', input: {move: 'drive'}, exit}); minY/maxY → two hidden walls only this vehicle meets (collider {blocks: ['hulls'], layer: [its own band layer]}, its host's collider {mask: [1, that layer]}: Godot's collision layers), set off by the hull's measured box so its origin keeps main's band (the floor's top at minY less the hull's reach below its origin, the ceiling's bottom at maxY plus its reach above; a hull this host can't measure: at minY/maxY themselves, the whole hull in the band); walls stand at [0, y, 0] and span 200 km (every legal x/z), so the vehicle meets its band wherever it moves, and another vehicle passes through it; each is locked (builder strength, as every translated lock: no edit moves or deletes it by accident, a builder may lift it knowingly); probes → imported:vehicle, listed with what becomes of it (FATES)" },
  picture: { feature: "picture on a model's part", to: "material {node: part, texture: src, description: look, lit} (flip: true has no field there: imported:material, listed); with no part: imported:picture, listed" },
  environment: { feature: "environment", to: "spawn → @world.spawn (else a spawn-point thing), bounds → @world.bounds (its min.y lowered to 2 m below a flat floor under it), floor → @world.terrain {kind: 'flat', height} (unless the world has a terrain: then listed, unmapped), sky → @world.sky.gradient + a directional light thing (the sun), particles → a particles child naming a derived dust document (main's count, range and colour, within the effect limits); the rest imported:environment, listed" },
};
/** main's picture (an image on a named part of its model) → {material, left (imported:material), whole (imported:picture,
 *  when there is no part to put it on: main drew nothing then)}. A flip of false is main's default, the material's own. */
export function materialOf(d) {
  const v = d && typeof d === "object" && !Array.isArray(d) ? d : {};
  if (typeof v.part !== "string" || !v.part.trim()) return { material: null, left: null, whole: d };
  const { part, src, look, flip, ...rest } = v;
  return { material: { ...rest, node: part.trim(), texture: src, ...(look !== undefined ? { description: look } : {}) }, left: flip === undefined || flip === false ? null : { flip }, whole: null };
}
export const climbChildId = (host, i) => `climb-${i}-${sha256(`eido-climb\0${host}\0${i}`).slice(0, 26)}`;
export const helmChildId = (host) => `helm-${sha256(`eido-helm\0${host}`).slice(0, 26)}`;
/** main's vehicle {helm, exit, speed, turnRate, minY?, maxY?, probes} → {drive, helm: [id, components] | null, walls: [[id, components]], mask (the
 *  host's collider.mask, null with no walls), left (no home: imported:vehicle)}; main's clamps. The walls stand at [0, y, 0] spanning every legal x/z, so a
 *  moved host re-places nothing (review delta-260 L-C); they are on the host's own layer (bandLayerOf), which only its mask scans (Basil 1.1) */
export function vehiclePartsOf(host, d, hull = null) {
  const v = d && typeof d === "object" && !Array.isArray(d) ? d : {}, v3 = (a) => Array.isArray(a) && a.length === 3 && a.every(Number.isFinite);
  const { helm, exit, speed, turnRate, minY, maxY, ...rest } = v, s = clampN(speed, 0.1, 15, 4);
  const below = hull?.below ?? 0, above = hull?.above ?? 0;
  const wall = (y, which, said) => [wallChildId(host, which), { transform: { pos: [0, y, 0], q: [0, 0, 0, 1], scale: [WALL_SPAN / 200, WALL_T, WALL_SPAN / 200] },
    mesh: { shape: "box", size: [200, 1, 200] }, hidden: true, clickthrough: true, lock: true, collider: { shape: "box", blocks: ["hulls"], layer: [bandLayerOf(host)] }, label: `${said} (main's vehicle ${which === "floor" ? "minY" : "maxY"})` }];
  const walls = [...(Number.isFinite(minY) ? [wall(minY - below - WALL_T, "floor", "vehicle floor")] : []), ...(Number.isFinite(maxY) ? [wall(maxY + above, "ceiling", "vehicle ceiling")] : [])];
  const drive = { maxSpeed: s, turnRate: clampN(turnRate, 0.1, 2, 0.45), climbRate: s };
  const kid = v3(helm) ? [helmChildId(host), { transform: ID_POSE([...helm]), parent: { to: host }, socket: { name: "helm" }, label: "helm",
    station: { action: "drive", input: { move: "drive" }, leaveBy: "menu", ...(v3(exit) ? { exit: [...exit] } : {}) } }] : null;
  const left = { ...rest, ...(kid ? {} : { helm, ...(exit !== undefined ? { exit } : {}) }), ...(kid && exit !== undefined && !v3(exit) ? { exit } : {}), ...(minY !== undefined && !Number.isFinite(minY) ? { minY } : {}), ...(maxY !== undefined && !Number.isFinite(maxY) ? { maxY } : {}) };
  return { drive, helm: kid, walls, mask: walls.length ? [1, bandLayerOf(host)] : null, left };
}
/** the collision layer a banded vehicle's walls are in: its own, so no other hull's mask scans it (componentspec collider.layer) */
export const bandLayerOf = (host) => `band-${sha256(`eido-vehicle-band\0${host}`).slice(0, 26)}`;
/** How far a hull's measured box (model frame [[min], [max]]) reaches below and above its origin once posed (q, scale): {below, above} m, or null unmeasured */
export function hullExtentOf(box, q = [0, 0, 0, 1], scale = [1, 1, 1]) {
  if (!Array.isArray(box) || box.length !== 2 || ![...box[0], ...box[1]].every(Number.isFinite)) return null;
  const ys = []; for (const x of [0, 1]) for (const y of [0, 1]) for (const z of [0, 1]) ys.push(qRotate(q, [box[x][0] * scale[0], box[y][1] * scale[1], box[z][2] * scale[2]])[1]);
  return { below: Math.max(0, -Math.min(...ys)), above: Math.max(0, Math.max(...ys)) };
}
export const wallChildId = (host, which) => `${which}-${sha256(`eido-vehicle-${which}\0${host}`).slice(0, 26)}`;
const WALL_SPAN = 200000, WALL_T = 10;
export const envChildId = (host, part) => `${part}-${sha256(`eido-environment\0${host}\0${part}`).slice(0, 26)}`;
const clampN = (x, lo, hi, d) => (Number.isFinite(x) ? Math.min(hi, Math.max(lo, x)) : d);
/** main's traversal {routes} → {children: [[id, components]], left (routes no climb can hold: carried on the host)} */
export function climbPartsOf(host, d) {
  const children = [], left = [];
  (Array.isArray(d?.routes) ? d.routes : []).forEach((r, i) => {
    const pts = r?.path, ok = Array.isArray(pts) && pts.length >= 2 && pts.length <= 16 && pts.every((p) => Array.isArray(p) && p.length === 3 && p.every((x) => Number.isFinite(x) && Math.abs(x) <= 1e4));
    if (!ok) { left.push(r); return; }
    const { name, path, radius, speed, ...rest } = r;
    children.push([climbChildId(host, i), { transform: ID_POSE([0, 0, 0]), parent: { to: host }, label: typeof name === "string" && name ? name.slice(0, 80) : "ladder",
      climb: { points: path.map((p) => [...p]), reach: clampN(radius, 0.3, 3, 1.4), speed: clampN(speed, 0.3, 4, 1.3) }, ...(Object.keys(rest).length ? { [keyed("imported", "climb")]: rest } : {}) }]); });
  return { children, left };
}
const srgbLin = (c, d) => { const n = typeof c === "string" && /^#[0-9a-f]{6}$/i.test(c) ? parseInt(c.slice(1), 16) : Number.isInteger(c) ? c : d;
  return [16, 8, 0].map((k) => { const x = ((n >> k) & 255) / 255; return +(x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4).toFixed(6); }); };
const hexInt = (c, d) => (typeof c === "string" && /^#[0-9a-f]{6}$/i.test(c) ? parseInt(c.slice(1), 16) : Number.isInteger(c) ? c : d);
function qZTo(d) { const n = Math.hypot(...d); if (!(n > 0)) return [0, 0, 0, 1]; const [x, y, z] = d.map((v) => v / n);
  if (z < -1 + 1e-9) return [0, 1, 0, 0]; const w = 1 + z, q = [-y, x, 0, w], m = Math.hypot(...q); return q.map((v) => +(v / m).toFixed(9)); }
/** main's environment {floor, spawn, bounds, sky, particles, …} on `host` → {world: {spawn?, bounds?, sky?, terrain?}, things, left (no home:
 *  imported:environment), fields (what went where, for the report)}. `has`: what @world already holds (spawn, bounds, terrain). Main's own
 *  readings (watervolumes.js) are the defaults: a sky lights a sun at [0.4, 0.8, 0.2], #fff4df, 3. */
export function environmentPartsOf(host, env, has = {}) {
  const world = {}, things = [], left = {}, fields = [], effects = [], clamped = [];
  const v3 = (a) => Array.isArray(a) && a.length === 3 && a.every(Number.isFinite);
  const { floor, spawn, bounds, sky, particles, ...rest } = env && typeof env === "object" && !Array.isArray(env) ? env : {};
  const B = bounds && v3(bounds.min) && v3(bounds.max) && [0, 1, 2].every((i) => bounds.min[i] < bounds.max[i]) ? bounds : null;
  if (B && !has.bounds) { world.bounds = { min: [...B.min], max: [...B.max] }; fields.push(["bounds", "@world.bounds"]); } else if (bounds !== undefined) { left.bounds = bounds; fields.push(["bounds", null]); }
  if (v3(spawn) && !has.spawn) { world.spawn = { pos: [...spawn] }; fields.push(["spawn", "@world.spawn"]); }
  else if (v3(spawn)) { const id = envChildId(host, "spawn"); things.push([id, { transform: ID_POSE([...spawn]), label: "arrival", "spawn-point": {} }]); fields.push(["spawn", id]); }
  else if (spawn !== undefined) { left.spawn = spawn; fields.push(["spawn", null]); }
  if (Number.isFinite(floor) && !has.terrain) { const h = Math.min(1e4, Math.max(-1e4, floor)); world.terrain = { kind: "flat", height: h }; fields.push(["floor", "@world.terrain"]);
    if (h !== floor) clamped.push({ field: "floor", was: floor, now: h, why: "a terrain height is within ±1e4 m" }); }
  else if (floor !== undefined) { left.floor = floor; fields.push([Number.isFinite(floor) ? "floor (the world already has a terrain)" : "floor", null]); }
  if (sky && typeof sky === "object" && !Array.isArray(sky)) { const { horizon, zenith, sunColor, sunIntensity, sunDirection, ...skyRest } = sky;
    world.sky = { gradient: { top: srgbLin(zenith, 0x3686b8), horizon: srgbLin(horizon, 0xb8d4e0) } }; fields.push(["sky.horizon, sky.zenith", "@world.sky.gradient"]);
    const id = envChildId(host, "sun"), dir = v3(sunDirection) && Math.hypot(...sunDirection) > 0 ? sunDirection : [0.4, 0.8, 0.2];
    things.push([id, { transform: ID_POSE([0, 0, 0], qZTo(dir)), label: "sun", light: { kind: "directional", color: hexInt(sunColor, 0xfff4df), intensity: Number.isFinite(sunIntensity) ? Math.max(0, sunIntensity) : 3, decay: 2, daytime: "full" } }]);
    fields.push(["sky.sunColor, sky.sunIntensity, sky.sunDirection", id]);
    if (Object.keys(skyRest).length) { left.sky = skyRest; fields.push([Object.keys(skyRest).map((k) => `sky.${k}`).join(", "), null]); } }
  else if (sky !== undefined) { left.sky = sky; fields.push(["sky", null]); }
  if (particles && typeof particles === "object" && !Array.isArray(particles)) { const id = envChildId(host, "particles"), p = particles;
    const count = clampN(Math.floor(Number(p.count) || 1200), 1, EFFECT_LIMITS.amount, 1200), size = clampN(Number(p.size) || 0.018, 0.005, 0.08, 0.018), area = clampN(Number(p.range) || 16, 2, EFFECT_LIMITS.extent, 16), hc = hexColor(p.color), color = Number.isInteger(hc) && hc >= 0 && hc <= 0xffffff ? hc : 0xaec8b4;
    const doc = derivedEffect("dust", { count, size, area, color }), effect = effectAddress(doc); effects.push([effect, doc]);
    things.push([id, { transform: ID_POSE([0, 0, 0]), parent: { to: host }, label: "particles", particles: { effect, seed: hashSeed(`${host}:environment:particles`) } }]); fields.push(["particles", id]);
    const kept = { count: p.count === count, size: p.size === size, range: p.range === area, color: p.color === undefined || color === hc };
    const lost = Object.fromEntries(Object.entries(p).filter(([k]) => !kept[k]));
    if (Object.keys(lost).length) { left.particles = lost; fields.push([Object.keys(lost).map((k) => `particles.${k}`).join(", "), null]); } }
  else if (particles !== undefined) { left.particles = particles; fields.push(["particles", null]); }
  if (Object.keys(rest).length) { Object.assign(left, rest); fields.push([Object.keys(rest).join(", "), null]); }
  return { world, things, left, fields, effects, clamped };
}
/** Every environment in a v1 state, as project() places it: [{id (as written), host, parts}]. Main drew only the first, by id in
 *  localeCompare order (watervolumes.js environmentSettings): it is mapped; any other rides whole as imported:environment, listed. */
export function environmentPlan(st) {
  const out = [], has = { terrain: st?.terrain != null };
  const ids = Object.keys(st?.entities ?? {}).filter((id) => st.entities[id]?.comp?.environment).sort((a, b) => a.localeCompare(b, "en"));
  for (const id of ids) { const env = st.entities[id].comp.environment;
    if (out.length) { out.push({ id, host: enc(id), parts: { world: {}, things: [], left: env && typeof env === "object" && !Array.isArray(env) ? { ...env } : { value: env }, fields: [[`all of it (main drew only the first environment, ${out[0].id})`, null]] } }); continue; }
    out.push({ id, host: enc(id), parts: environmentPartsOf(enc(id), env, { ...has }) }); }
  const b = out.find((x) => x.parts.world.bounds), t = out.find((x) => x.parts.world.terrain);
  const ground = t ? t.parts.world.terrain.height : st?.terrain?.kind === "flat" && Number.isFinite(st.terrain.height) ? st.terrain.height : undefined;
  if (b && Number.isFinite(ground) && ground < b.parts.world.bounds.min[1]) { const was = b.parts.world.bounds.min[1]; b.parts.world.bounds.min[1] = ground - 2; b.parts.lowered = { was, now: ground - 2 }; }
  return out;
}
const VOLUME_FIELDS = ["center", "size", "absorption", "scatter", "waves"];
const ON_WORLD = { water: { feature: "water volume on @world", since: "main #248 (Unreal native client) / #254" }, air: { feature: "air box on @world", since: "main #248" } };
export const VOLUMES = {
  water: { feature: "water volume", to: "zone {shape: 'box', size} + water, on the thing (no model or light, centred) or a child at its centre; main's speed → physics-volume {kind: 'speed', factor: speed / 2.4, modes: ['swim']} on that zone (2.4 m/s: the stroke a volume swims at here), which slows the swim only, as main did; a speed within 5% of 2.4 is dropped, and where another water has an area this one gets factor 1 (the water a body is in sets its stroke, as in main)" },
  air:   { feature: "air box (dry interior)", to: "one child per box: zone {shape: 'box', size, priority: 1} + water-exclusion {}, its centre and q its transform; anything else (another key, a box's other keys, an entry that is no box) imported:air, listed" },
};
export const AIR_PRIORITY = 1;
export const waterChildId = (host) => `water-${sha256(`eido-water\0${host}`).slice(0, 26)}`;
export const airChildId = (host, i) => `air-${i}-${sha256(`eido-air\0${host}\0${i}`).slice(0, 26)}`;
const vec3 = (v, d) => (Array.isArray(v) && v.length === 3 && v.every(Number.isFinite) ? [...v] : [...d]);
const ID_POSE = (pos, q = [0, 0, 0, 1]) => ({ pos, q, scale: [1, 1, 1] });
/** main's water {center, size, absorption?, scatter?, …} → {center, zone, water} (sizes as main's waterParams reads them) */
export function waterOfOld(d) {
  const { center, size, absorption, scatter, speed, ...rest } = d;
  const water = { ...rest };
  const raw = speed === undefined ? 1 : waterParams({ speed }).speed / waterParams({}).speed, f = clampN(raw, 0.05, 10, 1);
  const physics = speed !== undefined && Math.abs(f - 1) > SPEED_NEAR ? { kind: "speed", factor: f, modes: ["swim"] } : null;
  if (Array.isArray(absorption)) { water.attenuationColor = vec3(absorption, [0.16, 0.055, 0.025]).map((x) => Math.exp(-Math.max(0, x))); water.attenuationDistance = 1; }
  if (Array.isArray(scatter)) water.scatterColor = vec3(scatter, [0.015, 0.12, 0.18]).map((x) => Math.max(0, x));
  const sz = vec3(size, [200, 200, 200]), zone = { shape: "box", size: sz.map((x) => Math.max(0.01, Math.min(ZONE_MAX, Math.abs(x)))) };
  return { center: vec3(center, [0, 0, 0]), zone, water, ...(physics ? { physics } : {}), ...clampNote(sz, zone.size),
    ...(speed !== undefined ? { speed: physics ? { "physics-volume": physics, ...(f !== raw ? { clamped: { factorWas: +raw.toFixed(4), to: f, why: "a speed volume's factor is 0.05..10 (componentspec.js)" } } : {}) } : { dropped: `× ${f.toFixed(3)} of the stroke here, within ${SPEED_NEAR * 100}%` } } : {}) };
}
/** zone.size's bound per axis (componentspec.js zone); a main size past it is clamped and the report says so */
export const ZONE_MAX = 1e4;
const clampNote = (was, to) => (was.some((x) => Math.abs(x) > ZONE_MAX) ? { clamped: { size: was, to, why: `a zone is at most ${ZONE_MAX} m along each axis` } } : {});
/** A main water speed this close (as × the stroke) to the one a body swims at here is dropped, not written as a physics-volume. */
export const SPEED_NEAR = 0.05;
/** @42: the physics volume every other water gets where one water's speed is written, so the speed volumes overlap as the waters do (the
 *  last by priority, then id, wins both: shared/zone.js), and a body in this water strokes at its own pace, as in main. */
export const speedPin = () => ({ kind: "speed", factor: 1, modes: ["swim"] });
export const pinsSpeed = (st) => Object.values(st?.entities ?? {}).some((e) => { const w = e?.comp?.water; return !!(w && typeof w === "object" && !Array.isArray(w) && waterOfOld(w).physics); });
/** One old thing's water / air as [id, components] parts: `own` is merged into the thing's components, `children` are new
 *  things under it. `c` is the thing's components so far (its model, light). */
export function volumePartsOf(host, comp, c, { pin = false } = {}) {
  const own = {}, children = [];
  const w = comp?.water;
  if (w && typeof w === "object" && !Array.isArray(w)) {
    const m = waterOfOld(w), a = m.physics ? { "physics-volume": m.physics } : pin ? { "physics-volume": speedPin() } : {};
    const hq = Array.isArray(c.transform?.q) ? c.transform.q : [0, 0, 0, 1], turned = Math.abs(hq[0]) + Math.abs(hq[1]) + Math.abs(hq[2]) > 1e-12;
    if (!turned && c.model === undefined && c.light === undefined && m.center.every((x) => x === 0)) Object.assign(own, { zone: m.zone, water: m.water, ...a });
    else children.push([waterChildId(host), { transform: ID_POSE(m.center, turned ? qNorm([-hq[0], -hq[1], -hq[2], hq[3]]) : undefined), parent: { to: host }, label: "water", zone: m.zone, water: m.water, ...a }]);
  }
  const boxes = Array.isArray(comp?.air?.boxes) ? comp.air.boxes : [];
  boxes.forEach((b, i) => { if (!b || typeof b !== "object" || Array.isArray(b)) return;
    children.push([airChildId(host, i), { transform: ID_POSE(vec3(b.center, [0, 0, 0]), qNorm(b.q) ?? [0, 0, 0, 1]), parent: { to: host }, label: `dry box ${i + 1}`,
      zone: { shape: "box", size: vec3(b.size, [1, 1, 1]).map((x) => Math.max(0.001, Math.min(ZONE_MAX, Math.abs(x)))), priority: AIR_PRIORITY }, "water-exclusion": {} }]); });
  return { own, children };
}
/** What of main's air {boxes} no box child holds (@41): {left (imported:air), fields (for the report)}, or null. Main read only boxes[i].{center, size, q}. */
export function airLeftOf(a) {
  if (!a || typeof a !== "object" || Array.isArray(a)) return { left: a, fields: ["air"] };
  const { boxes, ...rest } = a, left = { ...rest }, fields = Object.keys(rest).map((k) => `air.${k}`);
  if (Array.isArray(boxes)) { const bl = {};
    boxes.forEach((b, i) => { if (!b || typeof b !== "object" || Array.isArray(b)) { bl[i] = b; fields.push(`air.boxes[${i}] (not a box)`); return; }
      const { center, size, q, ...x } = b; if (Object.keys(x).length) { bl[i] = x; fields.push(...Object.keys(x).map((k) => `air.boxes[${i}].${k}`)); } });
    if (Object.keys(bl).length) left.boxes = bl; }
  else if (boxes !== undefined) { left.boxes = boxes; fields.push("air.boxes"); }
  return fields.length ? { left, fields } : null;
}
export const STAGE = { half: 78, floor: -2, ceiling: 60, margin: 2 };
export function stageBoundsOf(st) {
  const plan = environmentPlan(st);
  if (st?.terrain != null || plan.some((x) => x.parts.world.bounds || x.parts.world.terrain)) return null;
  const ok = (a) => Array.isArray(a) && a.length === 3 && a.every(Number.isFinite);
  const pts = [...plan.map((x) => x.parts.world.spawn?.pos)];
  for (const e of Object.values(st?.entities ?? {})) { const p = ok(e?.pos) ? e.pos : [0, 0, 0], w = e?.comp?.water, v = e?.comp?.vehicle; pts.push(e?.pos);
    if (w && ok(w.center) && ok(w.size)) for (const k of [-0.5, 0.5]) pts.push(p.map((x, i) => x + w.center[i] + k * Math.abs(w.size[i])));
    for (const y of [v?.minY, v?.maxY]) if (Number.isFinite(y)) pts.push([p[0], y, p[2]]); }
  const m = STAGE.margin;
  pts.splice(0, pts.length, ...pts.filter(ok));
  const lo = [-STAGE.half, STAGE.floor, -STAGE.half], hi = [STAGE.half, STAGE.ceiling, STAGE.half];
  for (const p of pts) for (let i = 0; i < 3; i++) { lo[i] = Math.min(lo[i], p[i] - m); hi[i] = Math.max(hi[i], p[i] + m); }
  return { min: lo, max: hi };
}
/** The water volumes and air boxes a v1 state holds, as the report lists them: [{component, feature, id (as written), into (ids)}] */
export function volumeMappings(st) {
  const out = [], pin = pinsSpeed(st);
  for (const [id, e] of Object.entries(st?.entities ?? {})) for (const k of ["water", "air"]) {
    if (e?.comp?.[k] == null) continue;
    const c = { transform: transformOf(st, e), ...(e.lib !== undefined ? { model: e.lib } : {}), ...(e.kind === "light" ? { light: {} } : {}) };
    const { own, children } = volumePartsOf(enc(id), { [k]: e.comp[k] }, c);
    const m = k === "water" && e.comp.water && typeof e.comp.water === "object" && !Array.isArray(e.comp.water) ? waterOfOld(e.comp.water) : null;
    const sp = m && !m.physics && pin ? { "physics-volume": speedPin(), why: "another water here has a speed volume: factor 1 keeps this one's own stroke where they overlap (@42)" } : m?.speed;
    const boxes = k === "air" && Array.isArray(e.comp.air?.boxes) ? e.comp.air.boxes : [];
    const clamped = m ? m.clamped : boxes.flatMap((b, i) => { const ch = children.find(([cid]) => cid === airChildId(enc(id), i)); const n = ch && clampNote(vec3(b.size, [1, 1, 1]), ch[1].zone.size).clamped; return n ? [{ box: i, ...n }] : []; });
    out.push({ component: k, feature: VOLUMES[k].feature, id, into: [...(Object.keys(own).length ? [enc(id)] : []), ...children.map(([cid]) => cid)], ...(sp ? { speed: sp } : {}),
      ...(clamped && (!Array.isArray(clamped) || clamped.length) ? { clamped } : {}) });
  }
  return out;
}
/** main #248's climb routes, collision toggles and environments a v1 state holds, as the report lists them: [{component, feature, id, into}] */
export function carriedMappings(st) {
  const out = [], env = new Map(environmentPlan(st).map((x) => [x.id, x.parts]));
  { const x = grassExtras(st?.grass); if (x.length) out.push({ component: "grass", feature: "createFlora options the field has no field for (main passed them on)", id: "@world", into: ["@world.grass.strokes[0]"], fields: x }); }
  for (const id of Object.keys(st?.entities ?? {}).sort()) { const comp = st.entities[id]?.comp ?? {};
    if (comp.traversal != null) out.push({ component: "traversal", feature: CARRIED.traversal.feature, id, into: climbPartsOf(enc(id), comp.traversal).children.map(([cid]) => cid) });
    if (comp.vehicle != null) { const v = vehiclePartsOf(enc(id), comp.vehicle); out.push({ component: "vehicle", feature: CARRIED.vehicle.feature, id, into: [enc(id), ...(v.helm ? [v.helm[0]] : []), ...v.walls.map(([w]) => w)] }); }
    if (comp.collision != null) out.push({ component: "collision", feature: CARRIED.collision.feature, id, into: comp.collision?.enabled === false ? [enc(id)] : [] });
    if (comp.picture != null && materialOf(comp.picture).material) out.push({ component: "picture", feature: CARRIED.picture.feature, id, into: [enc(id)] });
    if (env.has(id)) out.push({ component: "environment", feature: CARRIED.environment.feature, id, into: [...new Set(env.get(id).fields.map(([, to]) => to).filter(Boolean))] });
    for (const p of particlesPlan(id, comp)) if (p.effect) out.push({ component: "particles", feature: "particle preset retuned by main's knobs", id, ...(p.emitter ? { emitter: p.emitter } : {}), into: [p.host], effect: p.effect, knobs: p.knobs });
    if (env.get(id)?.lowered) out.push({ component: "environment", feature: "bounds.min.y lowered to 2 m below the floor (the floor lay below the bounds)", id, into: ["@world.bounds"], ...env.get(id).lowered }); }
  { const sb = stageBoundsOf(st); if (sb) out.push({ component: "stage", id: "@world", into: ["@world.bounds"], bounds: sb,
    feature: `main's stage edge: with no bounds and no terrain, main kept walkers and swimmers within 78 m of the origin and fliers under 60 m; this world's only edge is @world.bounds, so it is written as the box x/z ±78 m, y ${STAGE.floor}..${STAGE.ceiling} m (2 m under the stage floor to main's flight ceiling), grown ${STAGE.margin} m past anything placed outside it` }); }
  return out;
}
/** The lamps main inferred from glowing models, as the report lists them (@31): [{component: "lamp", feature, id, into, lamps}] */
export function lampMappings(st, lampsOf) {
  const out = [];
  for (const id of Object.keys(st?.entities ?? {}).sort()) { const e = st.entities[id], L = e?.kind === "light" ? [] : lampsOf?.(e?.lib) ?? [];
    if (!Array.isArray(L)) { if (typeof L?.unmeasured === "string") out.push({ component: "lamp", id, into: [], lamps: 0, unmeasured: L.unmeasured, feature: "main may have lit this model with inferred lamps; this host could not read it, so none is written" }); continue; }
    if (L.length) out.push({ component: "lamp", id, into: lampPartsOf(enc(id), L).map(([cid]) => cid), lamps: L.length,
      feature: "main lit a glowing model with up to two lamps it inferred from its emissive surfaces; this protocol infers none (an emissive material glows, a light is a light component, as in Godot, Unity and Unreal), so each is a light child at its spot (fixed there; main's followed its node) with main's colour, range 12 m and brightness at half that range (decay 2)" }); }
  return out;
}
/** What becomes of a carried field this protocol retires (R 10-28, item 50): plain words for the report, never a silent carry. */
export const FATES = {
  "vehicle.probes": "retired: the authority's hull sweep (authority/drive.js) does what the probes did; carried only as the record",
};
/** What of them has no home here, carried as imported:<component> on its thing: [{component, id, fields, as}] */
export function unmappedOf(st) {
  const out = [];
  for (const { id, host, parts } of environmentPlan(st)) { const f = parts.fields.filter(([, to]) => to === null).map(([k]) => k); if (f.length) out.push({ component: "environment", id, fields: f, as: `${host} imported:environment` }); }
  for (const id of Object.keys(st?.entities ?? {}).sort()) { const comp = st.entities[id]?.comp ?? {};
    if (comp.traversal != null) { const n = climbPartsOf(enc(id), comp.traversal).left.length; if (n || !Array.isArray(comp.traversal?.routes)) out.push({ component: "traversal", id, fields: n ? [`${n} route(s) no climb holds (2–16 points)`] : ["routes"], as: `${enc(id)} imported:traversal` }); }
    if (comp.vehicle != null) { const f = Object.keys(vehiclePartsOf(enc(id), comp.vehicle).left); if (f.length) out.push({ component: "vehicle", id, fields: f, as: `${enc(id)} imported:vehicle`, ...fatesOf("vehicle", f) }); }
    for (const p of particlesPlan(id, comp)) if (p.carried.length) out.push({ component: "particles", id, ...(p.emitter ? { emitter: p.emitter } : {}), fields: p.carried.map((c) => c.field), as: `${p.host} imported:particles`, why: p.carried.map((c) => `${c.field}: ${c.why}`).join("; ") });
    if (comp.air != null) { const a = airLeftOf(comp.air); if (a) out.push({ component: "air", id, fields: a.fields, as: `${enc(id)} imported:air` }); }
    if (comp.collision != null && typeof comp.collision === "object") { const f = Object.keys(comp.collision).filter((k) => k !== "enabled"); if (f.length) out.push({ component: "collision", id, fields: f, as: `${enc(id)} imported:collision` }); }
    if (comp.picture != null) { const m = materialOf(comp.picture);
      if (m.left) out.push({ component: "picture", id, fields: Object.keys(m.left), as: `${enc(id)} imported:material`, why: "upside-down UVs: the material has no field for a texture transform yet (glTF's KHR_texture_transform)" });
      if (m.whole != null) out.push({ component: "picture", id, fields: ["part"], as: `${enc(id)} imported:picture`, why: "no part to put it on: main drew nothing" }); } }
  return out;
}
const fatesOf = (c, fields) => { const b = Object.fromEntries(fields.filter((f) => FATES[`${c}.${f}`]).map((f) => [f, FATES[`${c}.${f}`]])); return Object.keys(b).length ? { becomes: b } : {}; };
/** Every use in a v1 log of a feature v4 doesn't carry yet that still stands at its end: [{component, feature, id, seq,
 *  actor, ts}], in log order. A `comp` that removes one (data null), or a `remove` of its thing, ends the uses before it,
 *  so removing it on the old server (the refusal's remedy) clears the refusal. Empty for every old world on Burrow and every
 *  fixture (checked 2026-10-18). */
export function deferredFeatures(oldEntries) {
  const standing = new Map();
  oldEntries.forEach((e, k) => {
    if (e?.verb === "remove" && e.args?.id != null) { const pre = `${String(e.args.id)}\0`; for (const key of [...standing.keys()]) if (key.startsWith(pre)) standing.delete(key); return; }
    if (e?.verb !== "comp" || typeof e.args?.type !== "string") return;
    const t = e.args.type, d = e.args.data;
    const onWorld = e.args.id === "@world" && Object.hasOwn(ON_WORLD, t);
    if (!Object.hasOwn(DEFERRED, t) && !onWorld) return;
    const key = `${String(e.args.id)}\0${t}`;
    if (d == null) { standing.delete(key); return; }
    if (t === "water" && onWorld && !(d && typeof d === "object" && VOLUME_FIELDS.some((f) => f in d))) { standing.delete(key); return; }
    const uses = standing.get(key) ?? []; standing.set(key, uses);
    uses.push({ component: t, feature: (onWorld ? ON_WORLD : DEFERRED)[t].feature, id: String(e.args.id), seq: Number.isInteger(e.seq) ? e.seq : k, actor: String(e.actor ?? "?"), ...(Number.isInteger(e.ts) ? { ts: e.ts } : {}), at: k });
  });
  return [...standing.values()].flat().sort((x, y) => x.at - y.at).map(({ at: _a, ...u }) => u);
}
/** The people main held to watching on their own grant (owned, a live spectator grant, '*' not spectator): v4 has no watch-only
 *  grant for one person (access.js entryOf), so the translation is refused naming them (#260, Stella item 1). `st`: the v1 fold. */
export function watchGrants(st, now = null) {
  const roles = st?.roles ?? {};
  if (!ownedIn(st) || roles["*"]?.role === "spectator") return [];
  return Object.keys(roles).filter((k) => k !== "*" && roles[k]?.role === "spectator" && !(now != null && typeof roles[k].until === "number" && roles[k].until <= now)).sort();
}
/** watchGrants' refusal in words, with the owner's choices; null when there is none. */
export function watchRefusal(names, world = "this world") {
  if (!names.length) return null;
  const who = names.map((n) => `'${n}'`).join(", ");
  return `can't translate ${world}: main let ${who} only watch it, on their own spectator grant, and this protocol has no watch-only grant for one person. `
    + `Translating would either drop that or let them in with a body, wider than it was. Nothing was written. `
    + `On the old server, choose one and translate again: grant them visitor (they come in with a body), grant '*' spectator (everyone may watch), or revoke their grant (they come in as everyone else does, or not at all where '*' is none).`;
}
const fmtCollisionVal = (v) => (v == null ? "none" : typeof v === "object" ? JSON.stringify(v) : String(v));
const safeRoleKey = (k) => {
  if (typeof k !== "string" || !isAccount(k)) return String(k);
  const p = k.split(":");
  return `${(p.length > 2 ? p.slice(0, 2) : p.slice(0, 1)).join(":")}:…`;
};
/** Redact account-shaped old role keys before putting a collision in a dry-run report or error text (PROTOCOL §9.2). */
export const redactRoleCollision = (c) => ({ ...c, first: { ...c.first, key: safeRoleKey(c.first.key) }, second: { ...c.second, key: safeRoleKey(c.second.key) } });
/** One role collision in plain words: both old keys (account keys redacted), their projected roles (or full values when roles match), and the shared id. */
export function formatRoleCollision(c) {
  const k1 = safeRoleKey(c.first.key), k2 = safeRoleKey(c.second.key);
  const r1 = c.first.value?.role, r2 = c.second.value?.role;
  const sameRole = typeof r1 === "string" && r1 === r2;
  const a = sameRole ? `${k1} (${fmtCollisionVal(c.first.value)})` : `${k1} ${r1 ?? fmtCollisionVal(c.first.value)}`;
  const b = sameRole ? `${k2} (${fmtCollisionVal(c.second.value)})` : `${k2} ${r2 ?? fmtCollisionVal(c.second.value)}`;
  return `${a} and ${b} fold to one identity (${c.id})`;
}
/** Refusal in words when two old role keys fold to one identity with different grants (#469); null when there are none. */
export function roleCollisionRefusal(collisions, world = "this world") {
  if (!collisions?.length) return null;
  return `can't translate ${world}: two old role keys fold to one identity with different grants (${collisions.map(formatRoleCollision).join("; ")}), `
    + `and translating would let the later key overwrite the earlier one. Nothing was written. `
    + `On the old server, revoke or align the duplicate grant(s) so each person holds one grant, then translate again.`;
}
/** The refusal, in words: which feature, on what, by whom, when (seq). One line per use; null when nothing is deferred. */
export function deferredRefusal(uses, world = "this world") {
  if (!uses.length) return null;
  const kinds = [...new Set(uses.map((u) => u.feature))];
  return `can't translate ${world}: it uses ${uses.length} thing(s) this protocol does not carry yet — ${kinds.join(", ")} — and translating would drop them silently. `
    + `Nothing was written. Where:\n` + uses.map((u) => `  seq ${u.seq}: ${u.feature} (\`${u.component}\` component) on "${u.id}", set by ${u.actor}${u.ts ? ` at ${new Date(u.ts).toISOString()}` : ""}`).join("\n")
    + `\nThese came from main's merges (${[...new Set(uses.map((u) => (DEFERRED[u.component] ?? ON_WORLD[u.component]).since))].join("; ")}) and are deferred in this protocol. Either wait for the protocol to carry them, or remove them from the old world first (the old server's \`comp\` with data null) and translate again.`;
}

const fin = (n) => { n = Number(n); return Number.isFinite(n) ? n : 0; };
function transformOf(st, e) {
  const t = { pos: e.pos ?? [0, 0, 0], q: Array.isArray(e.q) ? e.q : yawQ(e.yaw ?? 0), scale: typeof e.scale === "number" ? [e.scale, e.scale, e.scale] : (e.scale ?? [1, 1, 1]) };
  const ride = rideOf(st, e); if (ride) { t.pos = ride.pos; t.q = ride.q; }
  return t;
}
function rideOf(st, e) {
  const rel = e.parent; if (!rel || typeof rel !== "object" || typeof rel.to !== "string" || !Object.hasOwn(st.entities ?? {}, rel.to)) return null;
  const socks = st.entities[rel.to]?.comp?.sockets; const s0 = rel.slot && socks && typeof socks === "object" && Object.hasOwn(socks, rel.slot) ? socks[rel.slot] : null;
  const sock = s0 && typeof s0 === "object" ? s0 : null;
  const pos = (Array.isArray(rel.offset) ? rel.offset : Array.isArray(sock?.pos) ? sock.pos : [0, 0, 0]).map(fin);
  const q = qNorm(rel.q) ?? yawQ(fin(rel.yaw ?? sock?.yaw ?? 0));
  return { pos, q };
}
const PARENT_POSE = new Set(["offset", "yaw", "q"]);
const SYSTEM = new Set(["door", "world", "sim"]);
export const isAccount = (s) => typeof s === "string" && /^(human|agent|aid1|local):/.test(s);
/** A NAME that is an account (a role or a ban keyed by it, an actor that is one): every shape but local:, which a private
 *  server gives a bare name in a sub position only, so a person may well be called `local:ann` and isn't an account. */
export const isAccountName = (s) => typeof s === "string" && /^(human|agent|aid1):/.test(s);
const ACCOUNT_KEY = /^sub$|Sub$/;
const accountNamed = (n) => typeof n === "string" && ACCOUNT_KEY.test(dec(n.slice(n.lastIndexOf("/") + 1)) ?? n);
/** `v` with every account subject in it, at any depth, replaced by what `map(sub)` gives, or dropped where that's undefined
 *  (the default). The same object when nothing in it is an account (the projection's values can be the old fold's own). */
export function withoutAccounts(v, map = () => undefined) {
  if (Array.isArray(v)) { let out = null; v.forEach((x, i) => { const y = withoutAccounts(x, map); if (y !== x) (out ??= v.slice())[i] = y; }); return out ?? v; }
  if (!v || typeof v !== "object") return v;
  let out = null;
  for (const [k, x] of Object.entries(v)) {
    if (ACCOUNT_KEY.test(k) && isAccount(x)) {
      out ??= { ...v }; const to = map(x);
      if (to === undefined) delete out[k]; else out[k] = to; continue; }
    if (isAccountName(k)) { out ??= { ...v }; delete out[k]; const to = map(k); if (to !== undefined && !Object.hasOwn(out, to)) out[to] = withoutAccounts(x, map); continue; }
    const y = withoutAccounts(x, map); if (y !== x) (out ??= { ...v })[k] = y;
  }
  return out ?? v;
}
/** The first account subject a log still carries, as {seq, path}, or null: the writer's check before anything is written
 *  (world.ts translateV1World). It reads what the scrub reads: a property named as above holding an account-shaped string;
 *  a key that is one; an id naming a person that is one (an old grant's, ban's or unban's, or a spawn's or light's
 *  placer's), and an imported ban's `by` that is one; and a component so named whose value is one (a change's op {comp, value}, an old comp request's {type,
 *  data}). Elsewhere an `id`, like any key not named as above, holds data. */
export function accountIn(entries) {
  const named = (v) => [["comp", "value"], ["component", "value"], ["type", "data"]].find(([n, x]) => accountNamed(v[n]) && isAccount(v[x]));
  const banBy = (v) => { const c = v.comp ?? v.component; return typeof c === "string" && c.startsWith("imported-bans:") && v.value && typeof v.value === "object" && isAccountName(v.value.by); };
  const person = (v) => (banBy(v) ? "value.by" : !v.args || typeof v.args !== "object" ? null : PERSON_REQUESTS.has(v.verb) && isAccountName(v.args.id) ? "args.id"
    : (v.verb === "spawn" || v.verb === "light") && v.args.placer && typeof v.args.placer === "object" && isAccountName(v.args.placer.id) ? "args.placer.id" : null);
  const find = (v, path) => {
    if (Array.isArray(v)) { for (let i = 0; i < v.length; i++) { const f = find(v[i], `${path}[${i}]`); if (f) return f; } return null; }
    if (!v || typeof v !== "object") return null;
    const n = named(v); if (n) return path ? `${path}.${n[1]}` : n[1];
    const pn = person(v); if (pn) return path ? `${path}.${pn}` : pn;
    for (const [k, x] of Object.entries(v)) { const p = path ? `${path}.${k}` : k;
      if ((ACCOUNT_KEY.test(k) && isAccount(x)) || isAccountName(k)) return p; const f = find(x, p); if (f) return f; }
    return null; };
  for (const [i, e] of entries.entries()) { const p = find(e, ""); if (p) return { seq: Number.isInteger(e?.seq) ? e.seq : i, path: p }; }
  return null;
}
export const actorOf = (a) => (a === "door" || a === "world" ? "system" : enc(a));
const asSub = (k) => (isAccountName(k) ? k : undefined);
const PERSON_REQUESTS = new Set(["grant", "ban", "unban"]);
export const NAMESPACE = "imported";
/** A world's name as a §3.1 namespace (lowercase letters, digits, '-', '.'), or the default. */
export const namespaceOf = (name) => { const s = String(name ?? "").toLowerCase().replace(/[^a-z0-9.-]+/g, "-").replace(/^[-.]+|[-.]+$/g, "").replace(/\.{2,}/g, "."); return /^[a-z0-9]/.test(s) ? s.slice(0, 63).replace(/[-.]+$/, "") : NAMESPACE; };
const V1_LIFTED = new Set(["sockets"]);
function namespaceUnknown(c, ns) {
  for (const k of Object.keys(c)) { const base = k.split(":")[0];
    if (base.includes("/") || registered(base) || V1_LIFTED.has(base)) continue;
    const to = `${ns}/${k}`; if (to in c) continue;
    c[to] = c[k]; delete c[k]; }
}
const hashOf = (a) => { if (typeof a !== "string") return null; const m = /^(?:sha256:|eido:sha256\/)([0-9a-f]{64})$/.exec(a); return m ? `sha256:${m[1]}` : null; };
const EMITTER_NAME = /^[A-Za-z0-9_-]{1,32}$/;
export const lampChildId = (host, i) => `lamp-${i}-${sha256(`eido-lamp\0${host}\0${i}`).slice(0, 26)}`;
export function lampPartsOf(host, lamps) {
  return (Array.isArray(lamps) ? lamps.slice(0, 2) : []).map((L, i) => [lampChildId(host, i), { transform: { pos: [...L.at], q: [0, 0, 0, 1], scale: [1, 1, 1] }, parent: { to: host }, label: "lamp",
    light: { kind: "point", color: L.color, intensity: parityIntensity(L.intensity, L.range), range: L.range, decay: 2, daytime: "dim" } }]);
}
export const emitterChildId = (host, name) => `${name.toLowerCase().replace(/[^a-z0-9-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 20).replace(/-+$/, "") || "emitter"}-${sha256(`eido-emitter\0${host}\0${name}`).slice(0, 26)}`;
const KNOBS = { wobble: [0, 4], up: [-8, 8], spread: [0, 8], grow: [-4, 8], swirl: [0, 8], twinkle: [0, 1], converge: [0, 1], rotate: [0, 8] };
const KNOB_NAMES = [...Object.keys(KNOBS), "gravity", "color", "blending"];
const mainColor = (v) => { if (Number.isInteger(v) && v >= 0 && v <= 0xffffff) return v; const m = typeof v === "string" ? /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(v.trim()) : null;
  return m ? parseInt(m[1].length === 3 ? m[1].replace(/./g, (c) => c + c) : m[1], 16) : null; };
const derivedMemo = new Map();
const nonZeroAt = (v) => { const a = legacyOffsetOf(v); return a && a.some((n) => n !== 0) ? a.slice() : null; };
/** main's particles bag → {value (today's instance, a retuned preset naming its derived effect; never carries `at`), at (nonzero local offset for child transform.pos, or null), effect, doc, knobs (translated),
 *  carried [{field, why}]}. `seedKey`: what main hashed for an unwritten seed (shared/particles.js emitterSeed). */
export function particlesOf(v, seedKey) {
  const rawAt = nonZeroAt(v);
  const adjusted = [];
  const baseCarried = [];
  let at = rawAt;
  const hasPart = typeof v?.part === "string" && v.part.length > 0;
  let droppedOrigin = null;
  if (rawAt && hasPart) {
    droppedOrigin = rawAt.slice();
    baseCarried.push({ field: "origin", why: "particles.part binds to a node of its host's model, so lifting an offset onto a model-less child would detach it from that node; kept on the host's part without the offset" });
    at = null;
  } else if (rawAt && rawAt.some((n) => Math.abs(n) > 8)) {
    at = rawAt.map((n) => Math.min(8, Math.max(-8, n)));
    adjusted.push({ field: "origin", was: rawAt, now: at, why: "main clamped a particle origin to ±8 m on each axis" });
  }
  let value = newParticles(v);
  if (value && typeof value === "object" && !Array.isArray(value) && "at" in value) { const { at: _a, ...rest } = value; value = rest; }
  if (at && seedKey && value && typeof value === "object" && !Array.isArray(value) && !Number.isFinite(value.seed)) value = { ...value, seed: hashSeed(seedKey) };
  if (isLegacy(v) && Number.isFinite(value.scale) && (value.scale < 0.01 || value.scale > 20)) {
    const now = Math.min(20, Math.max(0.01, value.scale)); adjusted.push({ field: "scale", was: value.scale, now, why: "main drew a scale within 0.01..20" }); value.scale = now; }
  if (!isLegacy(v)) return { value, at, droppedOrigin, effect: null, doc: null, knobs: [], carried: baseCarried, adjusted };
  const present = KNOB_NAMES.filter((k) => v[k] !== undefined && v[k] !== null);
  if (!present.length) return { value, at, droppedOrigin, effect: null, doc: null, knobs: [], carried: baseCarried, adjusted };
  if (!derivedEffect(v.preset)) return { value, at, droppedOrigin, effect: null, doc: null, knobs: [], adjusted, carried: [...baseCarried, ...present.map((field) => ({ field, why: `no Essential is called ${JSON.stringify(v.preset)}: main drew nothing` }))] };
  const over = {}, knobs = [], carried = [...baseCarried];
  for (const k of present) { const x = v[k];
    if (KNOBS[k]) { if (!Number.isFinite(x)) { carried.push({ field: k, why: "not a number: main drew the preset's own" }); continue; }
      const c = Math.min(KNOBS[k][1], Math.max(KNOBS[k][0], x));
      if (k === "wobble" && c > EFFECT_LIMITS.drift) { carried.push({ field: k, why: `a sway of ${c} m is past the effect document's drift limit (${EFFECT_LIMITS.drift} m)` }); continue; }
      over[k] = c; }
    else if (k === "gravity") { const g = typeof x === "number" ? [0, x, 0] : x;
      if (!(Array.isArray(g) && g.length === 3 && g.every(Number.isFinite))) { carried.push({ field: k, why: "not a number or [x, y, z]: main drew the preset's own" }); continue; }
      over.gravity = g.map((n) => Math.min(20, Math.max(-20, n))); }
    else if (k === "color") { const c = mainColor(x); if (c === null) { carried.push({ field: k, why: "not a colour: main drew the preset's own" }); continue; } over.color = c; }
    else if (x === "additive" || x === "normal") over.blend = x === "additive" ? "add" : "alpha";
    else { carried.push({ field: k, why: "not additive or normal: main drew the preset's own" }); continue; }
    knobs.push(k); }
  const rest = { ...value }; for (const k of present) delete rest[k];
  for (const { field } of carried) if (field !== "origin") rest[field] = v[field];
  if (!knobs.length) return { value: rest, at, droppedOrigin, effect: null, doc: null, knobs, carried, adjusted };
  const key = `${v.preset}\0${JSON.stringify(over)}`;
  let d = derivedMemo.get(key); if (!d) { const doc = derivedEffect(v.preset, over), bad = effectProblem(doc); d = bad ? { bad } : { doc, effect: effectAddress(doc) }; derivedMemo.set(key, d); }
  if (d.bad) return { value, at, droppedOrigin, effect: null, doc: null, knobs: [], adjusted, carried: [...baseCarried, ...present.map((field) => ({ field, why: `the retuned effect is out of bounds (${d.bad})` }))] };
  return { value: { ...rest, effect: d.effect, seed: Number.isFinite(v.seed) ? v.seed : hashSeed(seedKey) }, at, droppedOrigin, effect: d.effect, doc: d.doc, knobs, carried, adjusted };
}
/** A v1 thing's emitters as project() writes them: [{emitter (null: its own particles), host (the thing written), ...particlesOf}] */
export function particlesPlan(id, comp) {
  const out = [];
  for (const [k, v] of Object.entries(comp ?? {})) {
    if (v == null) continue;
    if (k === "particles") { const p = particlesOf(v, `${id}:${v?.preset ?? v?.effect ?? ""}`);
      out.push({ emitter: null, host: p.at ? emitterChildId(enc(id), "") : enc(id), ...p }); }
    else if (k.startsWith("particles:") && EMITTER_NAME.test(k.slice(10))) { const name = k.slice(10);
      const seeded = v && typeof v === "object" && !Array.isArray(v) && !Number.isFinite(v.seed) ? { ...v, seed: hashSeed(`${id}:particles:${name}:${v.preset ?? ""}`) } : v;
      out.push({ emitter: name, host: emitterChildId(enc(id), name), ...particlesOf(seeded, "") }); } }
  return out;
}
const brief = (x) => { const j = JSON.stringify(x); if (j === undefined || j.length <= 80) return x === undefined ? null : x; return Array.isArray(x) ? `${x.length} items` : typeof x === "string" ? `${[...x].length} characters` : `${j.slice(0, 77)}…`; };
/** main's grass keys the field doesn't hold but createFlora read (main drew a bag with no preset as one stroke of itself): a
 *  stroke hands its every key to createFlora (client/lib/vegetation/flora.js), so the bag becomes that one stroke. With a preset, none. */
export function grassExtras(g) {
  if (!g || typeof g !== "object" || Array.isArray(g) || g.preset != null || Array.isArray(g.strokes)) return [];
  const m = mapGrassArgs(g); return Object.keys(m).filter((k) => !(k in COMPONENTS.grass.fields));
}
/** Decay 2, as every new light (inverse square: three.js, glTF, Unreal, Godot), at main's brightness (R 10-28): main's rig fell
 *  off as d^-1.7, so intensity × (range/2)^0.3 lights the middle of the light's own reach as main did (range: main's 10 when unset). */
export const parityIntensity = (intensity, range) => +((Number.isFinite(intensity) ? intensity : 16) * ((Number.isFinite(range) && range > 0 ? range : 10) / 2) ** 0.3).toPrecision(4);
function lightParity(id, c, adjust) {
  const L = c.light; if (!L || typeof L !== "object" || L.kind === "directional" || L.decay !== OLD_LIGHT_DECAY) return;
  const now = parityIntensity(L.intensity, L.range);
  adjust(id, "light", "intensity", L.intensity ?? 16, now, `decay 2 (main's rig: 1.7), brightened to main's at ${(Number.isFinite(L.range) && L.range > 0 ? L.range : 10) / 2} m (half its range): × (range/2)^0.3`);
  c.light = { ...L, decay: 2, intensity: now };
}
function unscalePivot(id, c, adjust) {
  const s = c.transform?.scale, p = c.pivot?.pos;
  if (!Array.isArray(s) || !Array.isArray(p) || p.length !== 3 || s.every((x) => x === 1) || !s.every((x) => Number.isFinite(x) && x !== 0)) return;
  const now = p.map((x, i) => +(x / s[i]).toPrecision(12)); adjust(id, "pivot", "pos", p, now, "main didn't scale a pivot by its thing's scale; this protocol does"); c.pivot = { ...c.pivot, pos: now };
}
function toSpec(id, c, adjust) {
  for (const [k, v] of Object.entries(c)) { const base = k.split(":")[0], def = COMPONENTS[base];
    if (!def?.ranges || !v || typeof v !== "object" || Array.isArray(v)) continue;
    let o = null; const put = (f, x, why) => { adjust(id, k, f, v[f], x, why); (o ??= { ...v }); if (x === undefined) delete o[f]; else o[f] = x; };
    for (const [f, r] of Object.entries(def.ranges)) { const x = v[f]; if (x === undefined) continue;
      if (typeof x === "string" && r.maxLen !== undefined && [...x].length > r.maxLen) put(f, [...x].slice(0, r.maxLen).join(""), `longer than ${r.maxLen} characters: cut`);
      else if (Array.isArray(x) && r.maxItems !== undefined && x.length > r.maxItems) put(f, x.slice(0, r.maxItems), `more than ${r.maxItems} items: the first ${r.maxItems} kept`);
      else if (typeof x === "number" || (Array.isArray(x) && x.every((n) => typeof n === "number"))) {
        const one = (n) => (r.gt !== undefined && n <= r.gt ? undefined : Math.min(r.max ?? Infinity, Math.max(r.min ?? -Infinity, n)));
        const y = Array.isArray(x) ? x.map(one) : one(x);
        if (Array.isArray(y) ? y.some((n) => n === undefined) : y === undefined) put(f, undefined, `not above ${r.gt}: its default (${def.defaults?.[f] ?? "absent"})`);
        else if (JSON.stringify(y) !== JSON.stringify(x)) put(f, y, `outside ${r.min ?? "-∞"}..${r.max ?? "∞"}: clamped`); } }
    if (base === "motion" && v.type === "path" && Array.isArray(v.points) && v.points.length > 64) {
      const P = v.points, now = Array.from({ length: 64 }, (_, i) => P[Math.round((i * (P.length - 1)) / 63)]); put("points", now, `${P.length} points: resampled to 64 (every ~${((P.length - 1) / 63).toFixed(1)}th, both ends kept)`); }
    if (o) c[k] = o; }
}
const toCan = (v) => { if (!v || typeof v !== "object" || !("fly" in v || "gen" in v)) return v; const { fly, gen, ...rest } = v;
  const can = { ...(rest.can ?? {}), ...(fly === true ? { fly: true } : {}), ...(gen === true ? { generate: true } : {}) };
  return Object.keys(can).length ? { ...rest, can } : rest; };
const ownedIn = (st) => Object.entries(st?.roles ?? {}).some(([k, r]) => k !== "*" && r?.role === "owner");
/** main's effective rights as this protocol's @world components (R 10-28, item 22): {world, report}. Owned: newcomers and
 *  guests hold main's '*' (builder when none). Ownerless: everyone is builder, guests too (project lifts each grant below it),
 *  and builder's role-defs carry generate; the upgrader's claim is the owner (import-v1/world.ts refuses a translation without one). */
export function mainRights(st) {
  const roles = st?.roles ?? {}, owned = ownedIn(st);
  const DOOR_OF = { none: { join: "listed" }, spectator: { join: "listed", watch: "anyone" } };
  const world = {}, notes = [], star = roles["*"];
  if (owned && DOOR_OF[star?.role]) { world.access = { ...DOOR_OF[star.role] }; const { role: _r, until: _u, ...rest } = toCan(star); if (Object.keys(rest).length) world["default-role"] = { role: "basic", ...rest }; }
  else if (owned) { const { until: _u, ...dr } = toCan(star && typeof star === "object" && !DOOR_OF[star.role] ? star : { role: "builder" }) ?? {}; const role = dr.role === "visitor" || dr.role === "member" ? "basic" : dr.role;
    world["default-role"] = { ...dr, role, ...(role && role !== "owner" ? { guests: role } : {}) };
    if (dr.can && Object.keys(dr.can).length) notes.push(`main let guests (no account) ${Object.keys(dr.can).join(" and ")} here too; this protocol's default-role.can reaches people with an account only`); }
  else { world["default-role"] = { role: "builder", guests: "builder" }; world["role-defs"] = { builder: { can: { generate: true } } };
    notes.push("main gave everyone builder and generate in a world with no owner, whatever its grants said: here everyone is builder (newcomers, guests, and anyone granted less) and builder generates, never flies. "
      + "Every translation ends with an owner (the upgrader's claim: world.ts translate --claim), so these are ordinary grants under that owner");
    if (DOOR_OF[star?.role]) notes.push(`main ignored '*' ${star.role} while the world had no owner (everyone came in): no access is written`);
    else if (star) notes.push(`main ignored '*' while the world had no owner: it is not written`); }
  const dr = world["default-role"];
  return { world, report: { owned, newcomers: dr?.role ?? "basic", guests: world.access ? "listed only" : dr?.guests ?? "basic", ...(world.access ? { access: world.access } : {}), notes } };
}
export function project(st, seen = null, who = null, ns = NAMESPACE, content = null, col = null) {
  const effects = col?.effects, adjust = (id, component, field, was, now, why) => col?.adjusted?.set(`${id}\0${component}\0${field}`, { id, component, field, was: brief(was), now: brief(now), why });
  const out = {}, pinned = pinsSpeed(st);
  const person = (k, v, lowered = false) => (who && !SYSTEM.has(k) ? who(k, { sub: (v && typeof v === "object" && typeof v.sub === "string" ? v.sub : undefined) ?? (lowered ? undefined : asSub(k)), ...(lowered ? { lowered } : {}) }) : enc(k));
  const unsub = (v) => { if (!v || typeof v !== "object" || Array.isArray(v) || !("sub" in v)) return v; const { sub, ...rest } = v; return rest; };
  for (const [id, e] of Object.entries(st.entities ?? {})) {
    const t = transformOf(st, e), c = { transform: t };
    if (e.lib !== undefined) { c.model = e.lib; const h = content && typeof e.lib === "string" ? hashOf(content(e.lib)) : null; if (h) c["model-hash"] = h; }
    if (e.kind === "light") c.light = Object.fromEntries(["color", "intensity", "range", "keep", "day"].filter((k) => e[k] !== undefined).map((k) => [k, e[k]]));
    const emitters = [];
    const volumes = {};
    const carried = {};
    for (const [k, v] of Object.entries(e.comp ?? {})) if (k !== "guard") {
      if (accountNamed(k) && isAccount(v)) continue;
      if (k.startsWith("particles:") && EMITTER_NAME.test(k.slice(10))) { if (v != null) emitters.push([k.slice(10), v]); continue; }
      if ((k === "water" || k === "air") && v != null) { volumes[k] = v; continue; }
      if ((k === "traversal" || k === "collision" || k === "environment" || k === "vehicle") && v != null) { carried[k] = v; continue; }
      if (k === "picture" && v != null) { const m = materialOf(v); if (m.material) c.material = m.material; if (m.left) c[keyed("imported", "material")] = m.left; if (m.whole != null) c[keyed("imported", "picture")] = m.whole; continue; }
      if (k.startsWith("motion:") && v && typeof v === "object" && !Array.isArray(v)) { const node = k.slice(7); c[`motion:${partSlot(node)}`] = { ...newMotion(v), node: typeof v.node === "string" && v.node ? v.node : node }; continue; }
      if (k === "particles") { const p = particlesOf(v, `${id}:${v?.preset ?? v?.effect ?? ""}`);
        if (p.at) { emitters.push([null, v, p]); continue; }
        c.particles = p.value; if (p.droppedOrigin) c[keyed("imported", "particles")] = { ...(c[keyed("imported", "particles")] ?? {}), origin: p.droppedOrigin }; if (p.doc) effects?.set(p.effect, p.doc); for (const a of p.adjusted) adjust(enc(id), "particles", a.field, a.was, a.now, a.why); continue; }
      c[encName(k === "door" && !e.comp.openable ? "openable" : k)] = k === "reactions" ? newReactions(v) : k === "sockets" ? newSockets(v, c) : k === "motion" ? newMotion(v) : k === "captions" ? newCaptions(v) : k === "sound" ? renameFields("sound", v).value : v; }
    if (e.comp?.guard && !e.comp.lock) { c.lock = true; seen?.guards.add(id); }
    if (c.lock === true) c.lock = { rank: "builder" };
    if (c.story && typeof c.story === "object" && !Array.isArray(c.story)) c.story = newStory(c.story);
    if (e.parent) c.parent = typeof e.parent.to === "string"
      ? { to: enc(e.parent.to), ...Object.fromEntries(Object.entries(e.parent).filter(([k]) => k !== "to" && !PARENT_POSE.has(k)).map(([k, v]) => [k === "slot" ? "socket" : k, v])) }
      : e.parent;
    for (const [k, v] of Object.entries(e)) {
      if (["pos", "yaw", "q", "scale", "lib", "kind", "color", "intensity", "range", "keep", "day", "comp", "parent", "placer"].includes(k) || ENTITY_SKIP.has(k)) continue;
      if (k === "collide" && (v === "exact" || v === "box")) { if (!(c.collider && typeof c.collider === "object" && c.collider.shape)) c.collider = { ...(c.collider && typeof c.collider === "object" ? c.collider : {}), shape: v === "exact" ? "mesh" : "box" }; continue; }
      c[keyed("imported", k)] = v;
    }
    const vol = volumePartsOf(enc(id), volumes, c, { pin: pinned }); Object.assign(c, vol.own);
    const airLeft = volumes.air !== undefined ? airLeftOf(volumes.air) : null; if (airLeft && !(keyed("imported", "air") in c)) c[keyed("imported", "air")] = airLeft.left;
    if (carried.collision && typeof carried.collision === "object") { const { enabled, ...rest } = carried.collision;
      if (enabled === false) c.collider = { ...(c.collider && typeof c.collider === "object" ? c.collider : {}), enabled: false };
      if (Object.keys(rest).length || (enabled !== undefined && typeof enabled !== "boolean")) c[keyed("imported", "collision")] = carried.collision; }
    else if (carried.collision !== undefined) c[keyed("imported", "collision")] = carried.collision;
    const climbs = carried.traversal !== undefined ? climbPartsOf(enc(id), carried.traversal) : { children: [], left: [] };
    if (climbs.left.length || (carried.traversal !== undefined && !Array.isArray(carried.traversal?.routes))) c[keyed("imported", "traversal")] = climbs.left.length ? { routes: climbs.left } : carried.traversal;
    const veh = carried.vehicle !== undefined ? vehiclePartsOf(enc(id), carried.vehicle, hullExtentOf(col?.boxOf?.(e.lib), t.q, t.scale)) : null;
    if (veh) { c.drive = veh.drive; if (Object.keys(veh.left).length) c[keyed("imported", "vehicle")] = veh.left;
      if (veh.mask) c.collider = { ...(c.collider && typeof c.collider === "object" ? c.collider : {}), mask: veh.mask }; }
    const ownDecay = c.light && typeof c.light === "object" && c.light.decay !== undefined;
    out[enc(id)] = shapeRepaired(c); if (!ownDecay) lightParity(enc(id), out[enc(id)], adjust);
    for (const [cid, cc] of [...vol.children, ...climbs.children, ...(veh?.helm ? [veh.helm] : []), ...(veh?.walls ?? [])]) out[cid] = shapeRepaired(cc);
    if (e.kind !== "light") for (const [cid, cc] of lampPartsOf(enc(id), col?.lampsOf?.(e.lib))) out[cid] = shapeRepaired(cc);
    for (const [name, v, pre] of emitters) {
      const cid = emitterChildId(enc(id), name ?? "");
      const seeded = pre ? null : (v && typeof v === "object" && !Array.isArray(v) && !Number.isFinite(v.seed) ? { ...v, seed: hashSeed(`${id}:particles:${name}:${v.preset ?? ""}`) } : v);
      const p = pre ?? particlesOf(seeded, ""); if (p.doc) effects?.set(p.effect, p.doc); for (const a of p.adjusted) adjust(cid, "particles", a.field, a.was, a.now, a.why);
      out[cid] = shapeRepaired({ transform: { pos: p.at ? [...p.at] : [0, 0, 0], q: [0, 0, 0, 1], scale: [1, 1, 1] }, parent: { to: enc(id) }, label: name ?? "particles", particles: p.value });
    }
  }
  const w = {};
  for (const k of ["sky", "terrain", "grass"]) if (st[k] != null) w[k] = st[k];
  if (grassExtras(st.grass).length) { const g = mapGrassArgs(st.grass); w.grass = { ...Object.fromEntries(Object.entries(g).filter(([k]) => k in COMPONENTS.grass.fields)), strokes: [g] }; }
  if (w.sky && typeof w.sky === "object") { const { seq, by, ...sky } = w.sky;
    if (sky.forecast && typeof sky.forecast === "object") { const { seq: _s, by: _b, ...fc } = sky.forecast; sky.forecast = fc; }
    if ("audio" in sky) sky.audio = Boolean(sky.audio);
    w.sky = sky; }
  for (const a of st.assets ?? []) w[keyed("assets", typeof a === "string" ? a : a.path ?? JSON.stringify(a))] = typeof a === "string" ? {} : a;
  Object.assign(w, mainRights(st).world);
  const open = !ownedIn(st);
  const roleSeen = col?.collisions ? new Map() : null;
  for (const [k, v] of Object.entries(st.roles ?? {})) {
    let id, comp;
    if (k === "*") continue;
    else { let r = toCan(unsub(v)); id = person(k, v);
      const deed = r && typeof r === "object" ? r.caption : null, host = deed && typeof deed === "object" && typeof deed.id === "string" && Object.hasOwn(st.entities ?? {}, deed.id) ? st.entities[deed.id] : null;
      const screen = host && (deed.born == null || host.born === deed.born) && r.until == null ? out[enc(deed.id)] : null;
      if (screen && (screen.captioners === undefined || Array.isArray(screen.captioners?.ids))) {
        const ids = screen.captioners?.ids ?? []; screen.captioners = { ids: ids.includes(id) ? ids : [...ids, id] };
        const { caption: _c, ...rest } = r; r = rest; }
      if (r?.role === "none" && !open) w[`imported-bans:${id}`] ??= { reason: "main's role none kept this person out", ...(Number.isSafeInteger(r.until) ? { until: r.until } : {}) };
      comp = r && (r.role === "spectator" || r.role === "none") ? `imported-roles:${id}` : `roles:${id}`;
      if (r && (r.role === "spectator" || r.role === "none")) w[`imported-roles:${id}`] = r;
      else w[`roles:${id}`] = r && open && (r.role === undefined || r.role === "visitor" || r.role === "member") ? { ...r, role: "builder" } : r && (r.role === "visitor" || r.role === "member") ? { ...r, role: "basic" } : r; }
    if (roleSeen) {
      const val = withoutAccounts(w[comp]), prev = roleSeen.get(id);
      if (prev && (prev.comp !== comp || canon(prev.val) !== canon(val))) col.collisions.push({ kind: "roles", id, first: { key: prev.key, comp: prev.comp, value: prev.val }, second: { key: k, comp, value: val } });
      else if (!prev) roleSeen.set(id, { key: k, comp, val }); }
  }
  const unby = (v) => (!v || typeof v !== "object" || Array.isArray(v) || !isAccountName(v.by) ? v
    : who ? { ...v, by: who(v.by, {}) } : (({ by: _b, ...rest }) => rest)(v));
  for (const [k, v] of Object.entries(st.bans ?? {})) w[`imported-bans:${person(k, v, true)}`] = unby(unsub(v));
  for (const [k, v] of Object.entries(st.behaviors ?? {})) { const sub = isAccount(v?.authorSub) ? v.authorSub : undefined;
    w[keyed("imported-behavior", k)] = who && v && sub ? { ...v, author: who(sub, { sub }) }
      : who && v && typeof v.author === "string" && !SYSTEM.has(v.author) ? { ...v, author: who(v.author, {}) } : v; }
  const known = new Set(["entities", "sky", "terrain", "grass", "assets", "roles", "bans", "behaviors", "mounts", "recentChat", "chatTotal"]);
  for (const [k, v] of Object.entries(st)) if (!known.has(k) && v != null) w[keyed("imported", k)] = v;
  for (const { host, parts } of environmentPlan(st)) {
    if (parts.world.spawn) w.spawn = parts.world.spawn; if (parts.world.bounds) w.bounds = parts.world.bounds; if (parts.world.terrain) w.terrain = parts.world.terrain;
    if (parts.world.sky) w.sky = { ...(w.sky && typeof w.sky === "object" ? w.sky : {}), ...parts.world.sky };
    for (const [cid, cc] of parts.things) out[cid] = shapeRepaired(cc);
    for (const [a, d] of parts.effects ?? []) effects?.set(a, d);
    for (const a of parts.clamped ?? []) adjust(host, "environment", a.field, a.was, a.now, a.why);
    if (Object.keys(parts.left).length && out[host]) out[host][keyed("imported", "environment")] = parts.left; }
  { const sb = stageBoundsOf(st); if (sb) w.bounds = sb; }
  out["@world"] = repairWorld(w).c;
  for (const c of Object.values(out)) for (const [k, v] of Object.entries(c)) { const x = withoutAccounts(v); if (x !== v) c[k] = x; }
  for (const [id, c] of Object.entries(out)) { splitUnknown(c, col?.unknown && ((k, fields) => col.unknown.push({ component: k, id: dec(id) ?? id, fields, as: `${id} ${keyed("imported", k)}` }))); namespaceUnknown(c, ns); }
  for (const [id, c] of Object.entries(out)) { unscalePivot(id, c, adjust); toSpec(id, c, adjust); for (const [k, v] of Object.entries(c)) c[k] = canonRoles(id, k, v); }
  for (const [id, c] of Object.entries(out)) if (id !== "@world") c["object-root"] = {};   // every old thing is an object of its own (objects.js)
  return clone(out);
}

function physical(st, sim, recorded, out, dynamic = () => false) {
  if (!st.epoch && !recorded.size && !sim.boxes) return out;
  const w = out["@world"];
  if (sim.epoch && !sim.epoch.foreign) { delete w[keyed("imported", "epoch")]; w["physics-engine"] = { engine: DEFAULT_ENGINE, build: ENGINES[DEFAULT_ENGINE].build, tickMs: sim.epoch.tickMs }; }
  else if (sim.epoch?.foreign) { delete w[keyed("imported", "epoch")]; w["physics-engine"] = { engine: sim.epoch.sim, build: null, tickMs: sim.epoch.tickMs }; }
  for (const [id, p] of recorded) { const c = out[enc(id)]; if (sim.bodies[id] && c) c.transform = { ...c.transform, pos: p.slice() }; }
  if (sim.boxes) for (const [id, e] of Object.entries(st.entities ?? {})) { const c = out[enc(id)]; if (c && typeof e?.lib === "string" && sim.boxes[e.lib]) c.physics = { kind: dynamic(id) ? "dynamic" : "static", shape: clone(sim.boxes[e.lib]) }; }
  return out;
}
/** Which thing an id names, as the v1 fold tells them apart (fold.js bornOf): a spawn it accepts (an id, and a lib that's
 *  absent or real) is a NEW thing when the id was free (never spawned, or removed) or held a different lib or a light; a
 *  same-lib re-spawn is the same thing. `of(id)` is the id's life count. R 2026-10-08's "punted → dynamic" is per thing. */
export function lifeTracker() {
  const lib = new Map(), n = new Map();
  return { of: (id) => n.get(String(id)) ?? 0, step(e) { const raw = e?.args?.id;
    if (e?.verb === "remove") { lib.delete(String(raw)); return; }
    if (raw == null) return; const id = String(raw);
    if (!raw) return;
    else if (e.verb === "light") lib.set(id, "\0light");
    else if (e.verb === "spawn" && id && !(e.args.lib != null && !e.args.lib)) { const l = e.args.lib ?? null;
      if (!lib.has(id) || lib.get(id) !== l) n.set(id, (n.get(id) ?? 0) + 1); lib.set(id, l); } } };
}
/** The things (`id#life`) a v1 log ever punts: R 2026-10-08, these come across `dynamic`, every other collider `static`. */
export function puntedLives(entries) {
  const t = lifeTracker(), out = new Set();
  for (const e of entries) { t.step(e); const id = e?.args?.id; if (e?.verb === "punt" && id != null) out.add(`${String(id)}#${t.of(id)}`); }
  return out;
}
/** Whether a v1 log enters a physics epoch (the v1 fold's own test: a sim name and an integer tick). */
export const hasEpoch = (oldEntries) => oldEntries.some((e) => e?.verb === "epoch" && typeof e.args?.sim === "string" && Number.isInteger(e.args?.tickMs));

const eq = (a, b) => JSON.stringify(a) === JSON.stringify(b);
export function diff(prev, now) {
  const ops = [];
  for (const id of Object.keys(prev)) if (!(id in now)) ops.push({ op: "delete", id });
  for (const [id, comps] of Object.entries(now)) {
    if (!(id in prev)) { ops.push({ op: "create", id }); for (const [k, v] of Object.entries(comps)) ops.push({ op: "set", id, comp: k, value: clone(v) }); continue; }
    for (const k of Object.keys(prev[id])) if (!(k in comps)) ops.push({ op: "delete", id, comp: k });
    for (const [k, v] of Object.entries(comps)) if (!eq(prev[id][k], v)) ops.push({ op: "set", id, comp: k, value: clone(v) });
  }
  return ops;
}
export const v4project = (s) => Object.fromEntries(Object.keys(s.entities).map((id) => [id, { ...s.entities[id].c }]));
export const canon = (o) => JSON.stringify(o, (k, v) => (v && typeof v === "object" && !Array.isArray(v) ? Object.fromEntries(Object.keys(v).sort().map((x) => [x, v[x]])) : v));
export const changeBody = (ops) => (ops.length === 1 ? (({ op, ...body }) => ({ op, body }))(ops[0]) : { op: "batch", body: { ops } });
// I-JSON has no -0; an old log may hold one (the same number, written as 0)
export { unNegZero };

/** The first lone UTF-16 surrogate in any string (key or value) of the old entries: {at, seq, path, code}, or null (names.js: enc writes every lone surrogate as U+FFFD, so two names differing only there would merge). */
export function loneSurrogateIn(oldEntries) {
  const LONE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;
  const walk = (v, path) => { if (typeof v === "string") { const m = LONE.exec(v); return m ? { path, code: m[0].charCodeAt(0).toString(16) } : null; }
    if (v && typeof v === "object") for (const [k, x] of Array.isArray(v) ? v.map((x, i) => [i, x]) : Object.entries(v)) { const m = LONE.exec(String(k)); if (m) return { path: `${path}.${k}`, code: m[0].charCodeAt(0).toString(16) }; const r = walk(x, `${path}.${k}`); if (r) return r; }
    return null; };
  for (let at = 0; at < oldEntries.length; at++) { const r = walk(oldEntries[at], "entry"); if (r) return { at, seq: oldEntries[at]?.seq, ...r }; }
  return null;
}
export function translate(oldEntries, { onDivergence, foldBuild, key, operator, nonce, provenance, who, founder, namespace, content, approved, boxOf, lampsOf, allowRoleCollisions = false, worldName } = {}) {
  if (provenance !== undefined) { const bad = checkProvenance(provenance); if (bad) throw new Error(`provenance: ${bad.code}: ${bad.detail}`); }
  if (founder !== undefined) throw new Error("a translation names no founder: nothing can yet bind a key to the old world's owner (v1 logs record accounts, not keys); tier 0 stays empty");
  const lone = loneSurrogateIn(oldEntries); if (lone) throw new Error(`entry ${lone.at}${lone.seq !== undefined ? ` (seq ${lone.seq})` : ""}, ${lone.path}: a lone surrogate (U+${lone.code}); enc maps every lone surrogate alike, so this log isn't imported`);
  const ns = namespace === undefined ? NAMESPACE : namespaceOf(namespace);
  const seenModels = new Map();
  const addr = content ? (p) => { if (!seenModels.has(p)) seenModels.set(p, content(p) ?? null); return seenModels.get(p); } : null;
  const v1 = v1Empty(); const v4 = v4Empty(); const out = [];
  const stats = { in: oldEntries.length, out: 0, change: 0, verbs: {}, ops: 0, divergences: 0, firstDivergence: null, renamed: 0, guards: 0, guardsLive: 0, guardIds: [] };
  const seen = { guards: new Set(), renamed: new Set() };
  let world = null;
  let lastTs = -Infinity;
  const push = (e) => { if (e.kind !== "genesis") e = { world, ...e };
    if (Number.isInteger(e.ts)) { if (e.ts < lastTs) { e.ts = lastTs; stats.tsClamped = (stats.tsClamped ?? 0) + 1; } lastTs = e.ts; }
    const seq = out.length; out.push(e);
    if (e.kind === "genesis") world = worldIdOf(e);
    if (e.kind === "change") for (const o of opsOf(e)) { const f = featureOfOp(o);   // a feature's component is written only where the translated genesis declares it
      if (f && !(out[0]?.body?.requires ?? []).includes(f)) throw new Error(`translated seq ${seq} writes ${o.id}'s ${o.comp}, which uses the feature ${f}, and the translated genesis doesn't declare it`); }
    if (e.kind === "change") { for (const o of opsOf(e)) if (o.op === "create" && PERSON24.test(o.id)) throw new Error(`entity id ${o.id} (translated seq ${seq}) wears the reserved person shape u-[a-z2-7]{24} (P3): resolve it by hand. Nothing written`);
      applyInPlace(v4, opsOf(e), seq); }
    return seq; };
  const genesis = oldEntries[0]?.verb === "genesis" ? oldEntries[0].args : { v: 1, dialect: "eidoverse-log", implicit: true };
  const t0 = Number.isInteger(oldEntries[0]?.ts) ? { ts: oldEntries[0].ts } : {};
  push({ kind: "genesis", actor: "system", ...t0, body: translatedGenesis(oldEntries, { ...(key ? { key } : {}), ...(operator ? { operator } : {}), ...(nonce ? { nonce } : {}), ...(provenance ? { provenance } : {}) }) });
  const physics = hasEpoch(oldEntries);
  const mapAcct = who ? (sub) => who(sub, { sub }) : undefined;
  const translatedSeq = push({ kind: "request", actor: "system", verb: "translated", ts: t0.ts ?? 0, body: { from: unNegZero(withoutAccounts({ ...genesis, ...(foldBuild ? { fold: foldBuild } : {}) }, mapAcct)), ...(provenance ? { provenance } : {}) } });
  if (approved) push({ kind: "request", actor: "system", verb: "translation-approved", ts: t0.ts ?? 0, body: approved });
  const noAcct = (e, a) => { let x = a;
    if (x && typeof x === "object" && !Array.isArray(x)) {
      const pair = (e.verb === "grant" || e.verb === "ban") && typeof x.sub === "string";
      if ("sub" in x && (e.verb === "grant" || e.verb === "ban" || isAccount(x.sub))) {
        if (who && pair) { const id = who(typeof x.id === "string" ? x.id : x.sub, { sub: x.sub }); x = { ...x, sub: id, ...(isAccountName(x.id) ? { id } : {}) }; }
        else if (who && isAccount(x.sub)) x = { ...x, sub: who(x.sub, { sub: x.sub }) };
        else { const { sub: _s, ...rest } = x; x = rest; } }
      if (PERSON_REQUESTS.has(e.verb) && isAccountName(x.id) && !(who && pair)) {
        if (!who) { const { id: _i, ...rest } = x; x = rest; }
        else x = { ...x, id: e.verb === "grant" ? who(x.id, { sub: x.id }) : who(x.id.toLowerCase(), { lowered: true }) }; }
      const p = x.placer;
      if ((e.verb === "spawn" || e.verb === "light") && p && typeof p === "object" && !Array.isArray(p)) {
        if (who && isAccount(p.sub)) { const id = who(typeof p.id === "string" ? p.id : p.sub, { sub: p.sub }); x = { ...x, placer: { ...p, sub: id, ...(isAccountName(p.id) ? { id } : {}) } }; }
        else if (isAccountName(p.id)) { const { id: _i, ...q } = p; x = { ...x, placer: who ? { ...q, id: who(p.id, {}) } : q }; } }
      if (e.verb === "comp" && accountNamed(x.type) && isAccount(x.data)) {
        if (who) x = { ...x, data: who(x.data, { sub: x.data }) }; else { const { data: _d, ...rest } = x; x = rest; } }
      if (who && e.verb === "behavior" && isAccount(x.bySub))
        x = { ...x, bySub: who(typeof e.actor === "string" && !SYSTEM.has(e.actor) && !/^bhv:/i.test(e.actor) ? e.actor : x.bySub, { sub: x.bySub }) }; }
    return withoutAccounts(x, mapAcct); };
  const actorFor = (a) => (who && !SYSTEM.has(a ?? "door") ? who(String(a), {}) : actorOf(a ?? "door"));
  const sim = eidosim.emptySim();
  const recorded = new Map();
  const launchSeq = {};
  const restLogged = new Set();
  const restTicks = {};
  const lives = puntedLives(oldEntries); const lifeNow = lifeTracker(); const dynamic = (id) => lives.has(`${id}#${lifeNow.of(id)}`);
  if (physics) Object.assign(stats, { launches: 0, rests: 0, worldDivergences: 0 });
  const diverged = (kind, e, extra) => { stats.divergences++; if (physics) stats[kind]++;
    if (!stats.firstDivergence) { stats.firstDivergence = { oldSeq: e?.seq ?? null, verb: e?.verb ?? null, ...(physics ? { kind } : {}), ...extra }; } };
  const effects = new Map(), adjusted = new Map();
  const view = () => physical(v1, sim, recorded, project(v1, seen, who, ns, addr, { effects, adjusted, boxOf, lampsOf }), dynamic);
  const stepTo = (tick) => {
    while (sim.epoch && !sim.epoch.foreign && sim.tick < tick) {
      const flying = Object.keys(sim.bodies).filter((id) => !sim.bodies[id].resting);
      if (!flying.length) { eidosim.advanceSim(sim, tick); break; }
      eidosim.advanceSim(sim, sim.tick + 1);
      for (const id of flying) if (sim.bodies[id]?.resting) restTicks[id] = sim.tick;
    }
  };
  let prev = view();
  { const ops = diff(v4project(v4), prev); if (ops.length) { push({ kind: "change", actor: "system", cause: translatedSeq, ts: t0.ts ?? 0, ...changeBody(unNegZero(ops)) }); stats.change++; stats.ops += ops.length; } }
  const clock = () => (Number.isFinite(lastTs) ? lastTs : 0);
  const logRests = (ts) => {
    const fresh = Object.keys(sim.bodies).filter((id) => sim.bodies[id].resting && launchSeq[id] !== undefined && !restLogged.has(id))
      .sort((a, b) => restTicks[a] - restTicks[b]);
    for (const id of fresh) {
      recorded.set(id, sim.bodies[id].p.slice()); restLogged.add(id);
      const now = view(); const ops = diff(prev, now); prev = now;
      push({ kind: "change", actor: "sim", ts, cause: launchSeq[id], ...changeBody(unNegZero(ops)) }); stats.change++; stats.ops += ops.length;
      stats.rests++;
    }
  };
  for (const e of oldEntries) {
    if (e.verb === "genesis") continue;
    stats.verbs[e.verb] = (stats.verbs[e.verb] ?? 0) + 1;
    const ts = Number.isInteger(e.ts) ? e.ts : undefined;
    if (sim.epoch && ts !== undefined) { stepTo(eidosim.tickOf(sim, ts)); logRests(Math.max(ts, clock())); }
    foldEntry(v1, e); eidosim.simEntry(sim, e, v1);
    lifeNow.step(e);
    const actor = actorFor(e.actor); if (actor !== e.actor && !SYSTEM.has(e.actor)) seen.renamed.add(e.actor);
    const tl = push({ ...(e.verb === "say" ? { kind: "say", actor, body: unNegZero(((b) => (who && typeof b.to === "string" && !SYSTEM.has(b.to) ? { ...b, to: who(b.to, {}) } : b))(clone(e.args) ?? {})) }
      : { kind: "request", actor, verb: "imported", body: unNegZero({ verb: e.verb, args: noAcct(e, clone(e.args) ?? null), from: e.seq ?? null }) }), ...(ts !== undefined ? { ts } : {}) });
    const b = sim.bodies[e.args?.id];
    if (e.verb === "punt" && b && b.seq === e.seq) {
      launchSeq[e.args.id] = tl;
      restLogged.delete(e.args.id); stats.launches++;
    }
    for (const id of [...recorded.keys(), ...Object.keys(launchSeq), ...Object.keys(restTicks)]) if (!sim.bodies[id]) { recorded.delete(id); restLogged.delete(id); delete launchSeq[id]; delete restTicks[id]; }
    const now = view();
    const ops = diff(prev, now);
    if (ops.length) { push({ kind: "change", actor, cause: tl, ...changeBody(unNegZero(ops)), ...(ts !== undefined ? { ts } : {}) }); stats.change++; stats.ops += ops.length; }
    if (canon(v4project(v4)) !== canon(now)) { diverged("worldDivergences", e); if (stats.divergences === 1) onDivergence?.(e, now, v4project(v4)); }
    prev = now;
  }
  if (sim.epoch && !sim.epoch.foreign) {
    stepTo(sim.tick + 100000);
    const tsAt = (tick) => sim.epoch.ts + tick * sim.epoch.tickMs;
    logRests(Object.values(restTicks).reduce((m, t) => Math.max(m, tsAt(t)), clock()));
  }
  const projected = v4project(v4);
  { const ever = new Set(); for (const e of out) if (e.kind === "change") for (const o of opsOf(e)) if (o.op === "create") ever.add(o.id);
    for (const h of legacyHosts(v4)) { if (!v4.entities[h]) continue;
      const { ops, made, moved } = liftHostOps(v4, ever, h); if (!ops.length) continue;
      for (const o of ops) { const bad = o.op === "set" && (o.comp === "socket" ? checkSocket(o.value) : o.comp === "station" ? checkStation(o.value) : null);
        if (bad) throw new Error(`${h}'s v1 seat can't be a socket child: ${bad.reason ?? bad.code}. Nothing written`); }
      for (const o of ops) if (o.op === "create") ever.add(o.id);
      const lift = push({ kind: "request", actor: "system", verb: "lift-sockets", ts: clock(), body: { id: h, made, moved } });
      push({ kind: "change", actor: "system", cause: lift, ts: clock(), ...changeBody(unNegZero(ops)) }); stats.change++; stats.ops += ops.length; stats.lifted = (stats.lifted ?? 0) + 1; } }
  stats.out = out.length;
  if (addr) { stats.modelsHashed = [...seenModels.values()].filter(Boolean).length; stats.modelsUnhashed = [...seenModels].filter(([, a]) => !a).map(([p]) => p); }
  const mapped = [...volumeMappings(v1), ...carriedMappings(v1), ...lampMappings(v1, lampsOf)]; if (mapped.length) stats.mapped = mapped;
  const unknown = [], collisions = [], finalV1 = physical(v1, sim, recorded, project(v1, null, who, ns, addr, { boxOf, lampsOf, unknown, collisions }), dynamic);
  if (collisions.length && !allowRoleCollisions) throw new Error(roleCollisionRefusal(collisions, worldName ?? "this world"));
  if (collisions.length) stats.roleCollisions = collisions.map(redactRoleCollision);
  const unmapped = [...unmappedOf(v1), ...unknown]; if (unmapped.length) stats.unmapped = unmapped;
  stats.rights = mainRights(v1).report; if (effects.size) stats.effects = [...effects.keys()].sort();
  if (adjusted.size) stats.adjusted = [...adjusted.values()].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : `${a.component}.${a.field}` < `${b.component}.${b.field}` ? -1 : 1));
  stats.guardIds = Object.entries(v1.entities ?? {}).filter(([, e]) => e?.comp?.guard && !e.comp.lock).map(([id]) => enc(id)).sort();
  stats.guards = seen.guards.size; stats.guardsLive = stats.guardIds.length; stats.renamed = seen.renamed.size;
  return { out, stats, effects, final: { v1: finalV1, translated: projected }, ...(physics ? { theirs: sim } : {}) };
}
