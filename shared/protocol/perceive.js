// Perception and inspection: the one rule every reader of a world goes through (PROTOCOL §7, Perception and inspection).
//
// PERCEPTION is what a body standing in the room could notice: what is drawn and switched on, where it is, how big, what
// it says, how it moves, glows and sounds, what it visibly offers, and what you find by acting on it. Everyone has it.
// INSPECTION is how a thing was made: its components as stored, scripts, hidden and switched-off things, authoring locks,
// provenance, the change history. Only those who may inspect have it (mayInspect).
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

/** May this person inspect? `eff` is roles.js effectiveOf's result. The inspect permission, or build, editOthers or
 *  pauseScripts: you can't change (or pause) what you can't read, and a world that gave a role one of them before inspect
 *  existed keeps every right it had. Without one of them you inspect nothing, not even what you placed. */
export const inspects = (eff) => eff?.can?.inspect === true || eff?.can?.build === true || eff?.can?.editOthers === true || eff?.can?.pauseScripts === true;
/** May `actor` inspect thing `id`? Today the same answer for every thing: inspects(eff).
 *  RESERVED: a body's wearer inspecting their own avatar, once avatars are editable (a `bodyOf(id) === actor` arm here). */
export const mayInspect = (eff, _actor, _id) => inspects(eff);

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

/** How a reply field reaches a reader without inspection: "plain" goes as it is (still through the scrub below), a
 *  function projects it (undefined: not told). A field not listed isn't told: a reply grows a field for such a reader
 *  only by being listed here, so a new one fails closed (as the registry's `perceived` does). */
const REPLY = (() => {
  const plain = "plain";
  const fields = { ok: plain, dry: plain, recorded: plain, seq: plain, head: plain, act: plain, txn: plain, ids: plain, at: plain, carrying: plain,
    holding: plain, inHandAt: plain, hand: plain, second: plain, note: plain, settled: plain, handled: plain, release: plain, flying: plain,
    from: plain, v: plain, volley: plain, next: plain, more: plain, left: plain, dropped: plain, cameToRest: plain, unsettled: plain,
    held: plain, attach: plain, pose: plain, driver: plain, consent: plain, outcome: plain, delivered: plain, touching: plain, class: plain,
    messages: plain, table: plain, of: plain, ended: plain, now: plain, warned: plain, muted: plain, channels: plain, until: plain, kicked: plain,
    banned: plain, unmuted: plain, unbanned: plain, logged: plain, records: plain, things: plain, truncated: plain, total: plain, bodies: plain,
    entries: plain, id: plain, bounds: plain, size: plain, front: plain, surfaces: plain, models: plain, blueprints: plain, components: plain,
    statuses: plain, server: plain, effects: plain, src: plain, name: plain, effect: plain, undid: plain, vacates: plain, resettles: plain,
    wakes: plain, lifts: plain, you: plain, verbs: plain, verb: plain, doc: plain, oneOf: plain, args: plain, example: plain, sculpted: plain,
    grip: plain, offset: plain, state: plain, cleared: plain, attempts: plain, blocked: plain,
    // help's world is the world's card (perceived); a use's world is what @world's scripts made of it (inspection)
    world: (v) => (Array.isArray(v) ? undefined : v),
    // the one reply field keyed by things (wait's poses of what is in the air): every other key in a reply is a field's name
    inFlight: (v, sees) => (isObj(v) ? Object.fromEntries(Object.entries(v).filter(([id]) => sees(id))) : v),
    refs: (v, sees) => (Array.isArray(v) ? v.filter((x) => sees(x?.id)) : v),
    after: (v, sees) => (isObj(v) ? Object.fromEntries(Object.entries(v).filter(([id]) => sees(id)).map(([id, c]) => [id, isObj(c)
      ? Object.fromEntries(Object.entries(c).filter(([k]) => perceivedComp(id, k)).map(([k, x]) => [k, perceivedValue(k, x, sees)]).filter(([, x]) => x !== undefined)) : c])) : v),
    would: (v, sees) => (Array.isArray(v) ? v.filter((o) => isObj(o) && sees(o.id) && (o.comp === undefined || perceivedComp(o.id, o.comp)))
      .map((o) => ("value" in o ? { ...o, value: perceivedValue(o.comp, o.value, sees) } : o)) : v) };
  return fields;
})();
/** Who a script acting from a thing the reader can't perceive is to them: @world's own script, so the two can't be told
 *  apart (actorSeen, refuse.js said). */
export const WORLD_SCRIPT = "script:@world";
/** The ids in a value that name a thing the reader can't perceive (`hides`), matched exactly, never as a word inside
 *  text: a string that is one isn't told (an object's field with it, a list's item), and a string that is
 *  a script acting from a thing they don't perceive ("script:<id>", the thing there or gone: `scriptHides`) is told as
 *  WORLD_SCRIPT. Text names a thing through refuse.js idSaid and said (and blueprints.js thingSaid), which say
 *  "something" themselves: a world's ids can be words ("door", "around"), and the text around them is the reader's to read
 *  as it is. */
/** The fields the authority fills from its own vocabulary or the catalogue (a model, a hand, a kind, a component's name):
 *  a string there is a word, never a thing's id, even when a thing is called that ("ball" is a model too), so it is never
 *  dropped. */
export const WORD_FIELDS = new Set(["model", "hand", "kind", "code", "clip", "component", "shape", "status", "label", "title", "description"]);
function scrub(v, hides, scriptHides) {
  if (typeof v === "string") { if (hides(v)) return undefined;
    return v.startsWith("script:") && scriptHides(v.slice(7)) ? WORLD_SCRIPT : v; }
  if (Array.isArray(v)) return v.map((x) => scrub(x, hides, scriptHides)).filter((x) => x !== undefined);
  // a key is a field's name, never a thing's, even when a thing is called that ("note"): dropping it would tell the reader
  // such a thing is there (wait's inFlight, the one reply keyed by things, is filtered by REPLY)
  if (isObj(v)) { const o = {}; for (const [k, x] of Object.entries(v)) { const y = WORD_FIELDS.has(k) && typeof x === "string" ? x : scrub(x, hides, scriptHides); if (y !== undefined) o[k] = y; } return o; }
  return v;
}
/** The fields a reply or a refusal echoes a free argument in, as the asker sent it (help {verb: <a word>}, use's action, a
 *  seat's socket name): each gives back the argument of its own name only (at the top of the request, or in use's args),
 *  as it would a word that names nothing. Anywhere else (a note, the thing a refusal met), and in an echo field holding
 *  what another argument said, the same string is the authority naming what it found, and goes like any other. Top level
 *  only. */
export const ECHO = new Set(["verb", "action", "socket", "word", "name", "text"]);
/** What each echo field may give back as sent (perceivedReply's `named`): field → the string its own argument held. */
export function echoesIn(args) {
  const out = new Map();
  for (const k of ECHO) { const s = new Set(); for (const v of [args?.[k], args?.args?.[k]]) if (typeof v === "string") s.add(v); if (s.size) out.set(k, s); }
  return out;
}
/** A reply to a reader without inspection, ok or refused, through the same projection. An ok reply keeps only the fields
 *  REPLY lists, each projected: `refs`, `after` and a dry run's `would` only for things they perceive, `after` with only
 *  perceived components (perceivedValue). Then everything left, and a refusal whole, goes through scrub: no id of a thing
 *  they can't perceive, in any field (a blocker, an overlap, a note), and no script acting from one. `sees` is the dispatch's
 *  test (authority.js askerSees: perceivable, or in the asker's own hand); a thing the act deleted isn't in the fold any
 *  more, so it isn't told either. `named` is echoesIn(the request's args): what an ECHO field may give back as sent.
 *  `ever` is the world's every id (a deleted thing's script is @world's too). */
export function perceivedReply(r, st, sees = (x) => perceivable(st, x), named = null, ever = null) {
  if (!isObj(r)) return r;
  const hides = (x) => typeof x === "string" && x !== "@world" && Object.hasOwn(st.entities, x) && !sees(x);
  // a thing they don't perceive, there or deleted (`ever`: every id the world has had); anything else after "script:" (an
  // id no thing ever had, text that starts "script: …") is words, and goes as sent
  const scriptHides = (x) => x !== "@world" && !sees(x) && (Object.hasOwn(st.entities, x) || !!ever?.has(x));
  // what the asker sent comes back as they sent it in an echo field, as for a word that names nothing (help {verb: <an
  // id>} echoes it): scrubbing it there would tell them it names something
  const top = (o) => { const out = {}; for (const [k, v] of Object.entries(o)) {
    const y = typeof v === "string" && (WORD_FIELDS.has(k) || (ECHO.has(k) && !!named?.get?.(k)?.has(v))) ? v : scrub(v, hides, scriptHides); if (y !== undefined) out[k] = y; }
    return out; };
  if (isObj(r.refused)) return { ...r, refused: top(r.refused) };
  const out = {};
  for (const [k, v] of Object.entries(r)) { const f = Object.hasOwn(REPLY, k) ? REPLY[k] : null; if (!f) continue;
    const x = f === "plain" ? v : f(v, sees); if (x !== undefined) out[k] = x; }
  for (const k of ["notes", "warnings"]) if (Array.isArray(r[k])) { const n = r[k].filter((x) => !(isObj(x) && typeof x.id === "string" && hides(x.id))); if (n.length) out[k] = n; }
  return top(out);
}
/** The fields of a viewer's own request entry they are told (its args as they sent them, and what the act was); how it
 *  ran (the script it ran, a handler's author and grant, a sponsor) is inspection. */
const OWN_BODY = new Set(["args", "held", "action", "undoes", "inverse", "handled", "release", "socket", "volley", "radius", "power", "tiles", "clamped",
  "argNames", "refused", "unknownArgs", "unrecorded", "teleport", "reason",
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
  const kinds = new Map(), unseen = [];
  for (const id of Object.keys(st.entities)) { if (perceivable(st, id)) kinds.set(id, "seen"); else unseen.push(id); }
  // a proxy is an unseen thing the simulation reads, or one that such a thing hangs from (its chain)
  for (const id of unseen) { const c = st.entities[id].c;
    if (offOf(st, id) || !simActive(c).length) continue;
    for (let k = id, n = 0; k && n < 33 && st.entities[k] && !kinds.has(k); k = st.entities[k].c.parent?.to, n++) kinds.set(k, "proxy"); }
  for (const id of unseen) if (!kinds.has(id)) kinds.set(id, "none");
  return kinds;
}
// switched off (disabled) anywhere up the chain: no collider, no physics, no volume (componentspec disabled), so no proxy
const offOf = (st, id) => { for (let k = id, n = 0; k && n < 33; k = st.entities[k]?.c.parent?.to, n++) if (st.entities[k]?.c.disabled === true) return true; return false; };

/** A viewer: {all: true} (they inspect) or {all: false, actor}. */
export const kindFor = (viewer, base, id) => { const b = base.get(id); return b === undefined ? undefined : viewer.all ? "full" : b === "none" ? undefined : b; };

/** One component's value on the wire for a thing of this kind, or undefined when it isn't sent. A seen thing's perceived
 *  component goes through perceivedValue; a component the simulation reads goes as stored (a proxy's real id and chain are
 *  how the body meets it); anything else is inspection and isn't sent at all, its name included. `c` is the thing's
 *  record (a proxy's simActive). */
function wireValue(kind, id, k, v, c, sees) {
  if (kind === "full") return v;
  if (kind === "proxy") return PLACES.has(k) || simActive(c).includes(k) ? proxyValue(k, v) : undefined;
  if (perceivedComp(id, k)) return perceivedValue(k, v, sees);
  return simOf(k) ? v : undefined;
}

/** The fold on the wire for one viewer ({id: {born, c: {comp: {v} | {redacted: true}}}}, replica.js wireState's shape). */
export function wireStateFor(st, viewer, base = baseKinds(st)) {
  const out = {}, sees = (x) => base.get(x) === "seen";
  for (const id of Object.keys(st.entities)) { const kind = kindFor(viewer, base, id); if (!kind) continue;
    const e = st.entities[id], c = {};
    for (const k of Object.keys(e.c)) { const v = wireValue(kind, id, k, e.c[k], e.c, sees);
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
  const who = actorSeen(e.actor, (x) => after(x) === "seen" || before(x) === "seen");
  if (who !== e.actor) e = { ...e, actor: who };
  if (e.kind === "request") return !isObj(e.body) ? e : e.actor === viewer.actor ? { ...e, body: ownBody(e.body) } : { ...e, body: { commitment: bodyCommitment(e.body) } };
  if (e.kind !== "change") return e;
  let ops; try { ops = opsOf(e); } catch { return e; }
  const raw = e.op === "batch" ? e.body.ops : [{ op: e.op, ...e.body }];
  const sees = (x) => after(x) === "seen";
  const kept = [], remap = new Map();
  const keep = (i, o) => { remap.set(i, kept.length); kept.push(o); };
  ops.forEach((o, i) => { const id = o.id;
    if (o.op === "create") { if (after(id)) keep(i, raw[i]); return; }
    if (o.op === "delete" && o.comp === undefined) { if (before(id)) keep(i, raw[i]); return; }
    const kind = after(id) ?? before(id); if (!kind) return;
    const c = st?.entities?.[id]?.c ?? null;
    const sent = (k) => (kind === "proxy" ? PLACES.has(k) || (c ? simActive(c).includes(k) : !!simOf(k)) : perceivedComp(id, k) || !!simOf(k));
    if (o.op === "delete") { if (sent(o.comp)) keep(i, raw[i]); return; }
    if (!("value" in raw[i]) || !sent(o.comp)) return;   // a value stripped by a redaction (§12), or a component not sent
    const v = kind === "seen" && perceivedComp(id, o.comp) ? perceivedValue(o.comp, raw[i].value, sees) : kind === "proxy" ? proxyValue(o.comp, raw[i].value) : raw[i].value;
    if (v === undefined) { keep(i, (({ value: _v, salt: _s, ...r }) => ({ ...r, op: "delete" }))(raw[i])); return; }
    keep(i, v === raw[i].value ? raw[i] : (({ salt: _s, ...r }) => ({ ...r, value: v }))(raw[i])); });
  if (kept.length === raw.length && kept.every((o, i) => o === raw[i])) return e;
  const cascade = Array.isArray(e.body?.cascade) ? e.body.cascade.filter((k) => remap.has(k)).map((k) => remap.get(k)) : [];
  return { ...e, op: "batch", body: { ops: kept.map((o) => (e.op === "batch" || o.op ? o : { op: e.op, ...o })), ...(cascade.length ? { cascade } : {}) } };
}

/** The ids whose kind changed for a viewer without inspection between two base maps (a thing hidden, shown, switched
 *  off or on, moved under or out of a hidden thing, or one that became or stopped being a proxy). Created and deleted
 *  ids are not flips: their own ops say so. Such a viewer gets a fresh cut of the world (server/sight.ts): the log's ops
 *  can't add a thing they were never sent, take back what they were, or re-project a reference whose target flipped. */
export function flipsBetween(before, after) {
  const out = [];
  for (const [id, k] of after) if (before.has(id) && before.get(id) !== k) out.push(id);
  return out;
}
/** Does this change entry touch anything that can change how things are seen (so the base map needs recomputing)? */
export const touchesSight = (ops, base) => ops.some((o) => o.op === "create" || (o.op === "delete" && o.comp === undefined)
  || o.comp === "hidden" || o.comp === "disabled" || o.comp === "parent"
  || (base.get(o.id) !== "seen" && !!simOf(o.comp)));
