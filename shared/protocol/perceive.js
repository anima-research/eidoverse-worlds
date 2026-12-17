// Perception and inspection: the one rule every reader of a world goes through (PROTOCOL §7, Perception and inspection).
//
// PERCEPTION is what a body standing in the room could notice: what is drawn and switched on, where it is, how big, what
// it says, how it moves, glows and sounds, what it visibly offers, and what you find by acting on it. Everyone has it.
// INSPECTION is how a thing was made: its components as stored, scripts, hidden and switched-off things, authoring locks,
// provenance, the change history. Only those who may inspect have it (inspects).
//
// ONE projection: perceivedRecord. Every reader without inspection reads a thing through it: the authority's look and
// refusals (authority/reads.js, use.js, the dispatch in authority.js), the agent's senses and tools (mcpl/), the /geom
// route, the Hierarchy, and the wire (server/sight.ts: the join snapshot and the live log, per viewer). The wire is the part
// that makes it hold: a client is never sent what its viewer may not perceive (Roblox's ServerStorage and Godot's per-peer
// visibility draw the line at replication, not in a UI). Which component is which lives on the registry itself
// (componentspec.js: `perceived: true`, `sim: "<file:line that reads it>"`); a name the registry doesn't mark is inspection.
import { isObj } from "./is.js";
import { sha256 } from "./hash.js";
import { jcs, opsOf, REDACTED } from "./fold.js";
import { baseOf, defOf, isNamespaced, mapRefs, refsOf } from "./componentspec.js";
import { DRAWN } from "../drafts.js";
import { MINTED } from "./ids.js";

/** Is component `k` of entity `id` perception (true) or inspection (false)? A registered name is perception only when
 *  the registry marks it `perceived` (on @world too: an allow-list); a namespaced draft only when this engine's client
 *  draws it (drafts.js DRAWN). Anything else, unknown names included, is inspection: a secret fails closed. */
export function perceivedComp(_id, k) {
  const d = defOf(k);
  if (d) return d.perceived === true;
  return isNamespaced(k) && Object.hasOwn(DRAWN, baseOf(k));
}
/** The file:line a client's own simulation reads this component at (componentspec `sim`), or undefined. */
const simOf = (k) => defOf(k)?.sim;

/** The thing itself, or what it hangs from, that is hidden or switched off (the nearest), or null. Hidden and switched-off
 *  things don't exist for perception, and neither does anything under them. */
export function unseenBy(st, id) {
  for (let k = id, n = 0; k && n < 33; k = st.entities[k]?.c.parent?.to, n++) { const c = st.entities[k]?.c;
    if (c && (c.hidden === true || c.disabled === true)) return k; }
  return null;
}
/** Could a body in the room notice this thing? It exists, and neither it nor anything it hangs from is hidden or
 *  switched off. @world is the room itself. */
export const perceivable = (st, id) => !!st.entities[id] && (id === "@world" || unseenBy(st, id) === null);

/** May this person inspect? `eff` is roles.js effectiveOf's result: its resolved inspect, nothing else. Inspect reads as
 *  build wherever a role's or a person's `can` stores none (roles.js PARENT), so a world that gave a role build before
 *  inspect existed keeps every right it had; a stored inspect: false wins for everyone. You can't change (or pause) what
 *  you can't read, so without it you build nothing and pause nothing, and inspect nothing, not even what you placed. */
export const inspects = (eff) => eff?.can?.inspect === true;

/** What a viewer may see of a thing's `reactions`: the action names whose handler doesn't opt out (hint: false), with
 *  only what a use prompt reads (who may, and an openable's toggle so the prompt says open or close). A hidden
 *  trigger's actions are gone with the thing; a visible bell still says "ring". */
export function reactionsSeen(v) {
  if (!isObj(v)) return v;
  const out = {};
  for (const [act, h] of Object.entries(v)) { if (!isObj(h) || h.hint === false) continue;
    const opens = h.kind === "toggle" && (h.component ?? "openable") === "openable";
    out[act] = { ...(opens ? { kind: "toggle", ...(h.component ? { component: h.component } : {}), ...(h.field ? { field: h.field } : {}), ...(h.unless ? { unless: h.unless } : {}) } : {}), ...(h.who !== undefined ? { who: h.who } : {}) }; }
  return out;
}

/** A perceived component's value as a viewer without inspection gets it: `reactions` as its listed names, and every
 *  reference to a thing they can't perceive (`sees(id)` false) taken out (a look-at aimed at a hidden trap, a story's
 *  mark on one). undefined: nothing of the value is left (its one required reference was to such a thing). */
export function perceivedValue(k, v, sees) {
  if (v === REDACTED) return v;
  const pv = k === "reactions" ? reactionsSeen(v) : v;
  if (!sees || !refsOf(k, pv).some((r) => !sees(r.id))) return pv;
  return mapRefs(k, pv, (x) => (sees(x) ? x : null)).value;
}

/** THE projection: thing `id` as `viewer` ({all: true} inspects; else {all: false}) may know it. For a viewer who
 *  inspects, the record as stored. Else null when they can't perceive it, or its perceived components only, each through
 *  perceivedValue. Every reader without inspection reads this, never the record. */
export function perceivedRecord(st, id, viewer) {
  const e = st.entities[id]; if (!e) return null;
  if (viewer?.all) return e.c;
  if (!perceivable(st, id)) return null;
  const sees = (x) => perceivable(st, x), c = {};
  for (const k of Object.keys(e.c)) { if (!perceivedComp(id, k)) continue;
    const v = perceivedValue(k, e.c[k], sees); if (v !== undefined) c[k] = v; }
  return c;
}
/** The fold as a viewer may know it: only what they perceive, each through perceivedRecord (the fold itself for a
 *  viewer who inspects). Readers that walk the world (look, a refusal's offers) walk this. */
export function perceivedState(st, viewer) {
  if (viewer?.all) return st;
  const entities = Object.create(null);
  for (const id of Object.keys(st.entities)) { const c = perceivedRecord(st, id, viewer); if (c) entities[id] = { born: st.entities[id].born, c }; }
  return { ...st, entities };
}

// ── a reply to a reader without inspection: where it names a thing ───────────────────────────────────────────────────

/** What a string in a reply is, by where it stands (REPLY, REFUSED): a thing's id, who acted (a person, or a script
 *  acting from a thing), a word, or what the verb chose from what the reader perceives (S: a guess among the things they
 *  perceive, authority.js guessThing; what a thing they perceive rests on; what stopped them, when they perceive it),
 *  a thing or a word ("ground"), and read as neither. */
const T = "thing", A = "actor", S = "seen", W = "word";
/** A field a record of the table doesn't list: not told (fails closed), and loud in tests (untypedLoud). */
const U = "untyped";
let LOUD = false;
/** Tests only (test/harness/fixture-ids.ts; ids-check G1 keeps runtime files off it): an untyped field throws instead. */
export function untypedLoud(on = true) { LOUD = !!on; }
/** A field told as the verb built it: already projected for this reader (history's entries: entryFor; a component's
 *  value: perceivedValue). */
const TOLD = "told";
/** A field the projection rewrites before it is read by its shape. */
class Via { constructor(project, shape) { this.project = project; this.shape = shape; } }
/** The fields a note, a warning, a refusal's problem or a skip may name things or people in (they share field names,
 *  and each name means one thing in all of them). */
const NAMES = { id: T, with: T, above: T, into: T, in: T, to: T, socket: T, carried: T, fell: T, setDown: T, flying: T, frozen: T,
  stamped: T, unstamped: T, ids: T, cleared: T, removed: T, kept: T, keptYours: T, orphaned: T, copied: T, as: T, snapped: { to: T }, passedOver: { to: T, why: W },
  unwired: [{ to: T }], unbound: [{ to: T }], takenFrom: A, tookFromHand: A, madeBy: A, who: A, by: A, overwrote: { by: A, seq: W },
  why: W, kind: W, field: W, component: W, comp: W, thrown: W, pulled: W, sent: W, goesHome: W, reset: W, vacated: W, gap: W, bounds: W, depth: W, at: W };
NAMES.skipped = [NAMES];
/** Every field a reply may carry to a reader without inspection, and where its things and people are. A string's place
 *  says what it is: T and A (a list of them too, item by item), W a word (and all under it), [shape] a list, {field:
 *  shape} a record, "*" every other field of one, "*keys" an object keyed by things. A field the table doesn't list,
 *  at the top or in a record, isn't told (U: fails closed, and throws in tests), so a reply grows one for such a reader
 *  only by being listed here, as the registry's `perceived` does. NO: told only to those who inspect. A string at W is
 *  a word, never read as an id, whatever a thing is called ("sit", "ball", "ann"). */
const NO = "not told";
const REPLY = {
  ok: W, dry: W, recorded: W, seq: W, head: W, act: W, txn: W, at: W, inHandAt: W, hand: W, second: W, note: W, release: W, from: W, v: W, volley: W,
  next: W, more: W, left: W, pose: W, driver: W, consent: W, outcome: W, delivered: W, class: W, table: W, now: W, channels: W, until: W, logged: W,
  truncated: W, total: W, bounds: W, size: W, front: W, surfaces: W, models: W, blueprints: W, components: W, statuses: W, server: W, effects: W,
  src: W, name: W, effect: W, undid: W, sculpted: W, grip: W, offset: W, state: W, attempts: W, blocked: W, verbs: W, verb: W, doc: W, oneOf: W,
  args: W, example: W, held: W, target: W, operator: W,
  script: NO,
  id: T, holding: T, flying: T, carrying: T, resettles: T,
  settled: { id: T, in: T, pos: W, home: { parent: { to: T }, pos: W, q: W, scale: W } },
  attach: { to: T, host: T, socket: W, action: W, who: W, sync: W, reach: W, poses: W, pose: W, look: W, leave: W, leaveBy: W, input: W, hold: W,
    fromSeat: W, exit: W, enter: W, approach: W, anchor: W },
  cameToRest: [{ id: T, on: S, at: W, secondsAgo: W, lost: W }], unsettled: [{ id: T, at: W, launch: W, why: W }], dropped: [{ id: T, ok: W, refused: W }],
  vacates: [{ who: A, socket: T }],
  things: [{ id: T, in: T, heldBy: A, sockets: [{ id: T, name: W, as: W }], name: W, description: W, can: W, state: W, at: W, moving: W, atRest: W,
    heldAt: W, heldIn: W, grab: W, actions: W, openable: W, says: W, notForYou: W, depth: W }],
  bodies: [{ id: A, posedBy: A, draggedBy: A, touchedBy: A, at: W, shield: W }],
  handled: A, of: A, touching: A, warned: A, muted: A, kicked: A, banned: A, unmuted: A, unbanned: A, you: { id: A, role: W, rank: W, permissions: W },
  ended: [{ actor: A, class: W }], cleared: [{ from: A, target: A, state: W, point: W, name: W, limb: W }],
  records: [{ who: A, by: A, actor: A, at: W, channels: W, inForce: W, name: W, reason: W, role: W, seq: W, src: W, ts: W, until: W, verb: W }],
  messages: [{ socket: T, host: T, by: A, from: A, to: A, type: W, n: W, why: W, at: W, kind: W, cls: W, class: W, consent: W, spec: W, limb: W, point: W,
    fix: W, code: W }],
  notes: [NAMES], warnings: [NAMES], refs: [{ id: T, born: W }], inFlight: { "*keys": T, "*": W },
  entries: TOLD,
  // help's world is the world's card (perceived); a use's world is what @world's scripts made of it (inspection)
  world: new Via((v) => (Array.isArray(v) ? undefined : v), W),
  after: new Via((v, sees) => (isObj(v) ? Object.fromEntries(Object.entries(v).filter(([id]) => sees(id)).map(([id, c]) => [id, isObj(c)
    ? Object.fromEntries(Object.entries(c).filter(([k]) => perceivedComp(id, k)).map(([k, x]) => [k, perceivedValue(k, x, sees)]).filter(([, x]) => x !== undefined)) : c])) : v),
  { "*keys": T, "*": TOLD }),
  would: new Via((v, sees) => (Array.isArray(v) ? v.filter((o) => isObj(o) && sees(o.id) && (o.comp === undefined || perceivedComp(o.id, o.comp)))
    .map((o) => ("value" in o ? { ...o, value: perceivedValue(o.comp, o.value, sees) } : o)) : v), [{ id: T, value: TOLD, op: W, comp: W }]) };
/** Where a refusal to such a reader names things and people, and its words; the same rule (U for a field not listed). */
const REFUSED = { code: W, reason: W, fix: W, needs: W, example: W, pose: W, at: W, class: W, until: W, offers: W, stripped: W, features: W, verb: W,
  component: W, act: W, acts: W, cause: W, status: W, index: W, limit: W, name: W, version: W,
  id: T, thing: T, by: A, didYouMean: S, blocker: S,
  skipped: [NAMES], problems: [NAMES], ops: [{ id: T, index: W, op: W, component: W, lift: W }] };
/** Who a script acting from a thing the reader can't perceive is to them: @world's own script, so the two can't be told
 *  apart (actorSeen, refuse.js said). */
export const WORLD_SCRIPT = "script:@world";

/** `v` read by its shape: `at(string, kind, path)` is what goes out for each string (undefined: not told). A list item
 *  whose own id isn't told goes whole (a note on a thing they can't perceive, its rest), as a field holding one does. */
function byShape(v, shape, at, path) {
  if (shape === TOLD) return v;
  if (shape === U) { at(v, U, path); return undefined; }
  if (shape === NO) return undefined;
  if (typeof v === "string") return at(v, typeof shape === "string" ? shape : W, path);
  if (Array.isArray(v)) { const s = Array.isArray(shape) ? shape[0] : typeof shape === "string" ? shape : W, out = [];
    v.forEach((x, i) => { const p = `${path}[${i}]`;
      if (isObj(x) && isObj(s) && s.id === T && typeof x.id === "string" && at(x.id, T, `${p}.id`) === undefined) return;
      const y = byShape(x, s, at, p); if (y !== undefined) out.push(y); });
    return out; }
  if (isObj(v)) { const rec = isObj(shape) && !Array.isArray(shape), s = rec ? shape : {}, o = {};
    for (const [k, x] of Object.entries(v)) { const p = `${path}.${k}`;
      if (s["*keys"] && at(k, s["*keys"], `${p}:key`) === undefined) continue;
      const y = byShape(x, Object.hasOwn(s, k) ? s[k] : s["*"] ?? (rec ? U : W), at, p); if (y !== undefined) o[k] = y; }
    return o; }
  return v;
}
/** A reply read by the table (REPLY, or REFUSED for a refusal): each string goes through `at(string, kind, path)`. An ok
 *  reply keeps only the fields REPLY lists, each projected first where REPLY says (`sees`: whether they perceive a
 *  thing). perceivedReply's reader, and the tests' (roles-check IN16 checks every id a reply carries sits where the table
 *  says a thing does). */
export function readReply(r, at, sees = () => true) {
  if (!isObj(r)) return r;
  const out = {};
  for (const [k, v] of Object.entries(r)) { if (k === "refused" && isObj(v)) { out.refused = byShape(v, REFUSED, at, ".refused"); continue; }
    if (!Object.hasOwn(REPLY, k)) { at(v, U, `.${k}`); continue; } let s = REPLY[k], x = v;
    if (s instanceof Via) { x = s.project(v, sees); s = s.shape; } if (x === undefined) continue;
    const y = byShape(x, s, at, `.${k}`); if (y !== undefined) out[k] = y; }
  return out;
}
/** A reply to a reader without inspection, ok or refused (readReply): a thing they can't perceive isn't told where the
 *  reply names a thing (the field, the list item, the note), a script acting from one is @world's where it names who
 *  acted, and every other string goes as it is. Text names a thing through refuse.js idSaid and said (and blueprints.js
 *  thingSaid), which say "something" themselves. `sees` is the dispatch's test (authority.js askerSees: perceivable, or
 *  in the asker's own hand); a thing the act deleted isn't in the fold any more, so it isn't told either. `ever` is the
 *  world's every id (a deleted thing's script is @world's too). Ids by place, as GitHub's 404 and Unreal's NetGUIDs are
 *  decided where the object is resolved, never by searching what is said. */
export function perceivedReply(r, st, sees = (x) => perceivable(st, x), ever = null) {
  const hides = (x) => x !== "@world" && Object.hasOwn(st.entities, x) && !sees(x);
  // a thing they don't perceive, there or deleted (`ever`); anything else after "script:" is a name, and goes as sent
  const scriptHides = (x) => x !== "@world" && !sees(x) && (Object.hasOwn(st.entities, x) || !!ever?.has(x));
  return readReply(r, (s, kind, path) => (kind === U ? untold(path) : kind === A ? (s.startsWith("script:") && scriptHides(s.slice(7)) ? WORLD_SCRIPT : s)
    : (kind === T || MINTED.test(s)) && hides(s) ? undefined : s), sees);
}
/** A field the table doesn't type: untold; in a test (untypedLoud) it throws, naming where it stands. */
const untold = (path) => { if (LOUD) throw new Error(`perceive.js: ${path} reaches a reader without inspect untyped; list it in REPLY or REFUSED`);
  // in production it goes quietly, so say so once per field's shape (list places as []), where an operator or a CI log
  // sees it: failing closed drops a word a reader may have wanted. The path is field names; a record keyed by ids and
  // not typed *keys would put an id here, in the operator's own console only
  const k = path.replace(/\[\d+\]/g, "[]"); if (UNTOLD.has(k) || UNTOLD.size >= 256) return; UNTOLD.add(k);
  console.warn(`perceive.js: ${k} not told to a reader without inspect: REPLY and REFUSED don't list it`); };
const UNTOLD = new Set();
/** The fields of a viewer's own request entry they are told (its args as they sent them, and what the act was); how it
 *  ran (the script it ran, a handler's author and grant, a sponsor) is inspection. */
const OWN_BODY = new Set(["args", "held", "action", "undoes", "inverse", "handled", "release", "socket", "volley", "radius", "power", "tiles", "clamped",
  "teleport", "reason",
  // a translated act (tools/import-v1/translate-v1.js): its old verb and seq
  "verb", "from"]);
const ownBody = (b) => (isObj(b) ? Object.fromEntries(Object.entries(b).filter(([k]) => OWN_BODY.has(k))) : b);
/** Who acted, as a viewer without inspection is told: a script acting from a thing they can't perceive is @world's. */
export const actorSeen = (actor, sees) => (typeof actor === "string" && actor.startsWith("script:") && actor !== WORLD_SCRIPT && !sees(actor.slice(7)) ? WORLD_SCRIPT : actor);

/** perceivedState for a few things only: `ids`, what they hang from and every perceivable thing under them (`kidsOf(id)`
 *  lists a thing's children), each through perceivedRecord. Enough to describe those things (their parts, sockets and
 *  pose) without a pass over the whole world. */
export function perceivedAround(st, ids, kidsOf) {
  const entities = Object.create(null), put = (id) => { if (entities[id] || !st.entities[id]) return false; const c = perceivedRecord(st, id, { all: false }); if (!c) return false; entities[id] = { born: st.entities[id].born, c }; return true; };
  for (const id of ids) {
    for (let k = st.entities[id]?.c.parent?.to, n = 0; k && n < 33; k = st.entities[k]?.c.parent?.to, n++) put(k);
    const todo = [id]; let n = 0; while (todo.length && n++ < 4096) { const k = todo.pop(); if (put(k) || entities[k]) for (const x of kidsOf(k) ?? []) if (!entities[x]) todo.push(x); } }
  return { ...st, entities };
}

// ── the wire (layer B): what a client is sent, per viewer ────────────────────────────────────────────────────────────

/** What places a proxy (and keeps it undrawn): sent with whatever the simulation reads of it. */
const PLACES = new Set(["transform", "parent", "hidden", "object-root", "motion", "pivot"]);
/** The components of an unseen thing the simulation reads now: its solid shape when its collider is on, a volume's
 *  extent and kind, a climbing route. Empty: nothing a body could meet, so it isn't a proxy at all (a hidden prop with
 *  its collider off is sent as nothing). */
function simActive(c) {
  const on = [];
  if ((c.model != null || c.mesh != null || c.structure != null) && !(isObj(c.collider) && c.collider.enabled === false)) on.push("model", "mesh", "structure", "collider", "physics");
  if (c.zone != null && ["water", "water-exclusion", "physics-volume", "audio-volume"].some((k) => c[k] != null)) on.push("zone", "water", "water-exclusion", "physics-volume", "audio-volume");
  if (c.climb != null) on.push("climb");
  return on.filter((k) => c[k] !== undefined);
}

/** For a proxy, the fields of a component its simulation reads, where that is less than the whole value: what is drawn
 *  (water's colour, a structure's room labels) or only named (a booth's label) stays with the thing (zone.js waterBodies
 *  and audioVolumesOf, buoyancy.js, structure.js's colliders). A component not listed goes whole. */
const PROXY_FIELDS = { water: ["level", "kind", "flow", "waves", "density", "speed"], "audio-volume": ["inOut", "outIn", "near", "radius"],
  structure: ["tile", "wallH", "wallT", "slabT", "levels"], physics: ["kind", "shape", "mass", "density"] };
const proxyValue = (k, v) => (Object.hasOwn(PROXY_FIELDS, k) && isObj(v) ? Object.fromEntries(Object.entries(v).filter(([f]) => PROXY_FIELDS[k].includes(f))) : v);

/** How a viewer without inspection sees each entity: "seen" (its perceived record, plus what their body's simulation
 *  reads of it), "proxy" (they can't perceive it, but their body's simulation meets it: what places it and simActive)
 *  or "none" (nothing of it is sent). The map holds every entity and is the same for every such viewer; a viewer who
 *  inspects gets "full". */
export function baseKinds(st) {
  const kinds = new Map(), unseen = [], sims = new Map();
  for (const id of Object.keys(st.entities)) { if (perceivable(st, id)) kinds.set(id, "seen"); else unseen.push(id); }
  // a proxy is an unseen thing the simulation reads, or one that such a thing hangs from (its chain)
  for (const id of unseen) { const c = st.entities[id].c;
    if (offOf(st, id) || !simActive(c).length) continue;
    for (let k = id, n = 0; k && n < 33 && st.entities[k] && !kinds.has(k); k = st.entities[k].c.parent?.to, n++) kinds.set(k, "proxy"); }
  for (const id of unseen) if (!kinds.has(id)) kinds.set(id, "none"); else sims.set(id, simActive(st.entities[id].c).join());
  // each proxy's simulated set: a change to it is a flip (flipsBetween)
  return Object.assign(kinds, { sims });
}
// switched off (disabled) anywhere up the chain: no collider, no physics, no volume (componentspec disabled), so no proxy
const offOf = (st, id) => { for (let k = id, n = 0; k && n < 33; k = st.entities[k]?.c.parent?.to, n++) if (st.entities[k]?.c.disabled === true) return true; return false; };

/** A viewer: {all: true} (they inspect) or {all: false, actor}. */
export const kindFor = (viewer, base, id) => { const b = base.get(id); return b === undefined ? undefined : viewer.all ? "full" : b === "none" ? undefined : b; };

/** Is component `k` sent at all: perceived, or what the simulation reads now (`c` null: anything it could)? PROTOCOL §7 "On the wire". */
const wireSent = (kind, id, k, c) => kind === "full" || (kind === "proxy" ? PLACES.has(baseOf(k)) || (c ? simActive(c).includes(k) : !!simOf(k))
  : perceivedComp(id, k) || !!simOf(k));
/** `k`'s value on the wire, the snapshot's and the log's one rule: perceivedValue, or what the simulation reads less refs to what isn't sent (`gets`). */
function wireValue(kind, id, k, v, c, sees, gets) {
  if (kind === "full") return v;
  if (!wireSent(kind, id, k, c)) return undefined;
  if (kind === "seen" && perceivedComp(id, k)) return perceivedValue(k, v, sees);
  const pv = kind === "proxy" ? proxyValue(k, v) : v;
  return pv === REDACTED || !refsOf(k, pv).some((r) => !gets(r.id)) ? pv : mapRefs(k, pv, (x) => (gets(x) ? x : null)).value;
}

/** The fold on the wire for one viewer ({id: {born, c: {comp: {v} | {redacted: true}}}}, replica.js wireState's shape). */
export function wireStateFor(st, viewer, base = baseKinds(st)) {
  const out = {}, sees = (x) => base.get(x) === "seen", gets = (x) => kindFor(viewer, base, x) !== undefined;
  for (const id of Object.keys(st.entities)) { const kind = kindFor(viewer, base, id); if (!kind) continue;
    const e = st.entities[id], c = {};
    for (const k of Object.keys(e.c)) { const v = wireValue(kind, id, k, e.c[k], e.c, sees, gets);
      if (v !== undefined) c[k] = v === REDACTED ? { redacted: true } : { v }; }
    out[id] = { born: e.born, c }; }
  return out;
}

const bodyCommitment = (b) => { const ks = Object.keys(b); if (ks.length === 1 && ks[0] === "commitment") return b.commitment; const { salt, ...rest } = b; return sha256((salt ?? "") + jcs(rest)); };

/** One log entry as one viewer is sent it, given how they saw each thing before it (`before`) and after (`after`), from
 *  kindFor. Each op goes through the fold's rule (wireValue): an op on a thing they don't get, or on a component they
 *  aren't sent, is dropped (its id and component name never leave); a perceived value is projected, and when nothing of
 *  it is left the op becomes that component's delete. Someone else's request body goes as its §12 {commitment} (a
 *  request's args carry whole components). A say, and every entry of a viewer who inspects, goes as it is. `st` is the
 *  fold after the entry (a proxy's simActive); without it a proxy keeps every component the simulation could read. */
export function entryFor(e, viewer, before, after, st = null) {
  if (!isObj(e) || viewer.all) return e;
  const seen = (x) => after(x) === "seen" || before(x) === "seen", who = actorSeen(e.actor, seen);
  if (who !== e.actor) e = { ...e, actor: who };
  if (e.kind === "request") return !isObj(e.body) ? e : e.actor === viewer.actor ? { ...e, body: ownBody(e.body) } : { ...e, body: { commitment: bodyCommitment(e.body) } };
  // a launch, lift or catch of a thing they get nothing of names nothing (an empty body: their simulation skips it)
  if (e.kind === "physics") { const b = e.body; if (!isObj(b)) return e;
    if (typeof b.id === "string" && !after(b.id) && !before(b.id)) return { ...e, body: {} };
    const h = Array.isArray(b.handled) ? b.handled.map((a) => actorSeen(a, seen)) : null;
    return h && h.some((a, i) => a !== b.handled[i]) ? { ...e, body: { ...b, handled: h } } : e; }
  if (e.kind !== "change") return e;
  let ops; try { ops = opsOf(e); } catch { return e; }
  const raw = e.op === "batch" ? e.body.ops : [{ op: e.op, ...e.body }];
  const sees = (x) => after(x) === "seen", gets = (x) => !!after(x);
  const kept = [], remap = new Map();
  const keep = (i, o) => { remap.set(i, kept.length); kept.push(o); };
  ops.forEach((o, i) => { const id = o.id;
    if (o.op === "create") { if (after(id)) keep(i, raw[i]); return; }
    if (o.op === "delete" && o.comp === undefined) { if (before(id)) keep(i, raw[i]); return; }
    const kind = after(id) ?? before(id); if (!kind) return;
    const c = st?.entities?.[id]?.c ?? null;
    if (o.op === "delete") { if (wireSent(kind, id, o.comp, c)) keep(i, raw[i]); return; }
    if (!("value" in raw[i]) || !wireSent(kind, id, o.comp, c)) return;   // a value stripped by a redaction (§12), or a component not sent
    const v = wireValue(kind, id, o.comp, raw[i].value, c, sees, gets);
    if (v === undefined) { keep(i, (({ value: _v, salt: _s, ...r }) => ({ ...r, op: "delete" }))(raw[i])); return; }
    keep(i, v === raw[i].value ? raw[i] : (({ salt: _s, ...r }) => ({ ...r, value: v }))(raw[i])); });
  if (kept.length === raw.length && kept.every((o, i) => o === raw[i])) return e;
  const cascade = Array.isArray(e.body?.cascade) ? e.body.cascade.filter((k) => remap.has(k)).map((k) => remap.get(k)) : [];
  return { ...e, op: "batch", body: { ops: kept.map((o) => (e.op === "batch" || o.op ? o : { op: e.op, ...o })), ...(cascade.length ? { cascade } : {}) } };
}

/** The physics snapshot (simlayer.js simSnapshotOf) for a viewer without inspection, each field read by where it stands
 *  and a field not listed here not sent, as a reply is (PROTOCOL §7 "On the wire"). `gets`: kindFor; `seen`: perceives;
 *  `entry`: a launch through entryFor; `models`: the model files the viewer's fold names. */
export function physicsFor(ph, gets, seen, entry, models) {
  if (!isObj(ph)) return ph;
  const things = (o) => (isObj(o) ? Object.fromEntries(Object.entries(o).filter(([id]) => gets(id))) : {});
  const who = (a) => actorSeen(a, seen), plain = (o) => Object.fromEntries(Object.entries(o).filter(([, v]) => typeof v === "number" || typeof v === "boolean"));
  const launched = Object.fromEntries(Object.entries(things(ph.launched)).map(([id, l]) => [id, !isObj(l) ? l
    : { ...plain(l), ...(l.by !== undefined ? { by: who(l.by) } : {}), ...(Array.isArray(l.handled) ? { handled: l.handled.map(who) } : {}) }]));
  const launches = Object.fromEntries(Object.entries(isObj(ph.launches) ? ph.launches : {}).map(([q, e]) => [q, entry(e)]));
  let sim = ph.sim;
  if (isObj(sim)) { const bodies = things(sim.bodies), statics = things(sim.statics), uids = new Set([...Object.values(bodies), ...Object.values(statics)].map((b) => b?.uid));
    // the contact cache, keyed "uid:uid": only pairs of bodies sent
    const pairs = (M) => (Array.isArray(M) ? M.filter((x) => Array.isArray(x) && String(x[0]).split(":").every((u) => uids.has(+u))) : []);
    const e2 = isObj(sim.e2) ? { nextUid: sim.e2.nextUid, stepNo: sim.e2.stepNo, impulses: pairs(sim.e2.impulses), manifolds: pairs(sim.e2.manifolds), pairs: pairs(sim.e2.pairs) } : sim.e2 ?? null;
    sim = { epoch: sim.epoch ?? null, tick: sim.tick, terrain: sim.terrain ?? null, bodies, statics, e2,
      boxes: Object.fromEntries(Object.entries(isObj(sim.boxes) ? sim.boxes : {}).filter(([m]) => models.has(m))) }; }
  return { clock: ph.clock, spec: ph.spec ?? null, foreign: !!ph.foreign, sim: sim ?? null, launched, launches,
    lifted: Array.isArray(ph.lifted) ? ph.lifted.filter((id) => gets(id)) : [], ...(ph.unknownEpoch ? { unknownEpoch: true } : {}), ...(ph.unknownHold ? { unknownHold: true } : {}) };
}

/** The ids whose kind changed for a viewer without inspection between two base maps (a thing hidden, shown, switched
 *  off or on, moved under or out of a hidden thing, or one that became or stopped being a proxy), and proxies whose
 *  simulation reads something else now (a collider switched off, a mesh deleted). Created and deleted ids are not flips:
 *  their own ops say so. Such a viewer gets a fresh cut of the world (server/sight.ts): the log's ops can't add a thing
 *  (or a component) they were never sent, take back what they were, or re-project a reference whose target flipped. */
export function flipsBetween(before, after) {
  const out = [];
  for (const [id, k] of after) if (before.has(id) && (before.get(id) !== k || (k === "proxy" && before.sims?.get(id) !== after.sims?.get(id)))) out.push(id);
  return out;
}
/** Does this change entry touch anything that can change how things are seen (so the base map needs recomputing)? */
export const touchesSight = (ops, base) => ops.some((o) => o.op === "create" || (o.op === "delete" && o.comp === undefined)
  || o.comp === "hidden" || o.comp === "disabled" || o.comp === "parent"
  || (base.get(o.id) !== "seen" && !!simOf(o.comp)));
