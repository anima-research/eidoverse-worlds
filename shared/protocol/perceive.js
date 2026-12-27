// Perception and inspection (PROTOCOL §7): perception is what a body in the room could notice, and everyone has it;
// inspection is how a thing was made (stored components, scripts, hidden things, locks, history), only for those who
// inspect. Every reader without inspection reads through perceivedRecord, and the wire (server/sight.ts) sends a client
// nothing else. Which component is which is the registry's (component-spec.js `perceived`, `sim`); unmarked is inspection.
import { isObj } from "./is.js";
import { sha256 } from "./hash.js";
import { jcs, opsOf, REDACTED } from "./fold.js";
import { baseOf, defOf, isNamespaced, mapRefs, refsOf } from "./component-spec.js";
import { DRAWN } from "../drafts.js";
import { MINTED } from "./ids.js";

/** Is component `k` perception? Registered: when marked `perceived`; a namespaced draft: when drafts.js DRAWN draws it;
 *  anything else is inspection (fails closed). */
export function perceivedComp(_id, k) {
  const d = defOf(k);
  if (d) return d.perceived === true;
  return isNamespaced(k) && Object.hasOwn(DRAWN, baseOf(k));
}
/** The file:line a client's own simulation reads this component at (componentspec `sim`), or undefined. */
const simOf = (k) => defOf(k)?.sim;

/** The nearest of the thing and what it hangs from that is hidden or switched off, or null. */
export function unseenBy(st, id) {
  for (let k = id, n = 0; k && n < 33; k = st.entities[k]?.c.parent?.to, n++) { const c = st.entities[k]?.c;
    if (c && (c.hidden === true || c.disabled === true)) return k; }
  return null;
}
/** Could a body in the room notice this thing? @world is the room itself. */
export const perceivable = (st, id) => !!st.entities[id] && (id === "@world" || unseenBy(st, id) === null);

/** May this person inspect? The resolved inspect of roles.js effectiveOf, which reads as build where none is stored
 *  (roles.js PARENT). Without it you build, pause and inspect nothing (PROTOCOL §7). */
export const inspects = (eff) => eff?.can?.inspect === true;

/** The four per-thing access levels (PROTOCOL §7):
 *    "none"    — missing, unseen (hidden/disabled or under one), or a hidden proxy: never listed, picked, or named
 *    "see"     — perceived only: name, description, visible actions/state/sockets (no transforms, components, history, scripts)
 *    "inspect" — full read-only inspection (components, transforms, history, hidden things)
 *    "edit"    — full builder access (inspect + build)
 *  Own-avatar inspection plugs into this single function later without changing any view. */
const LEVEL_RANK = Object.freeze({ none: 0, see: 1, inspect: 2, edit: 3 });
export const hasLevel = (level, min) => (LEVEL_RANK[level] ?? 0) >= (LEVEL_RANK[min] ?? 4);
export function levelFor(st, eff, id, _actor = null) {
  if (!st?.entities || !Object.hasOwn(st.entities, id)) return "none";
  if (inspects(eff)) return eff?.can?.build === true ? "edit" : "inspect";
  return perceivable(st, id) ? "see" : "none";
}

/** A thing's `reactions` as perceived: the actions without hint: false, each with only what a use prompt reads. */
export function reactionsSeen(v) {
  if (!isObj(v)) return v;
  const out = {};
  for (const [act, h] of Object.entries(v)) { if (!isObj(h) || h.hint === false) continue;
    const opens = h.kind === "toggle" && (h.component ?? "openable") === "openable";
    out[act] = { ...(opens ? { kind: "toggle", ...(h.component ? { component: h.component } : {}), ...(h.field ? { field: h.field } : {}), ...(h.unless ? { unless: h.unless } : {}) } : {}), ...(h.who !== undefined ? { who: h.who } : {}) }; }
  return out;
}

/** A thing's `rule:<k>` as perceived: keeps only `{ on: "use", from?, action?, who? }` clauses where `hint !== false`
 *  (and `from`, if a thing id, passes `sees`), stripping `if` passcodes, `inputs`, `do`, and `enabled: false` rules. */
export function rulesSeen(v, sees = null) {
  if (!isObj(v) || v.enabled === false) return undefined;
  const clauses = Array.isArray(v.when) ? v.when : (isObj(v.when) ? [v.when] : []);
  const kept = [];
  for (const cl of clauses) {
    if (!isObj(cl) || cl.on !== "use" || cl.hint === false) continue;
    if (sees && typeof cl.from === "string" && cl.from !== "self" && !cl.from.startsWith("@") && !sees(cl.from)) continue;
    kept.push({
      on: "use",
      ...(cl.from !== undefined ? { from: cl.from } : {}),
      ...(cl.action !== undefined ? { action: cl.action } : {}),
      ...(cl.who !== undefined ? { who: cl.who } : {}),
    });
  }
  if (!kept.length) return undefined;
  return { when: kept };
}

/** A thing's `state-machine:<k>` as perceived: exposes only `start` and state names (empty `{}` per state),
 *  stripping transition `go`, `if`, `after`, `enter`, `leave`, and `inputs` so `<fsm_slug>.state` binds work
 *  for every visitor without leaking guards or actions. */
export function fsmSeen(v) {
  if (!isObj(v)) return undefined;
  const states = isObj(v.states)
    ? Object.fromEntries(Object.keys(v.states).map((s) => [s, {}]))
    : {};
  return {
    ...(typeof v.start === "string" ? { start: v.start } : {}),
    states,
  };
}

/** A perceived component's value without its references to things `sees` says no to; undefined when nothing is left. */
export function perceivedValue(k, v, sees) {
  if (v === REDACTED) return v;
  const base = baseOf(k);
  const pv = k === "reactions" ? reactionsSeen(v)
    : base === "rule" ? rulesSeen(v, sees)
    : base === "state-machine" ? fsmSeen(v)
    : v;
  if (pv === undefined) return undefined;
  if (!sees || !refsOf(k, pv).some((r) => !sees(r.id))) return pv;
  return mapRefs(k, pv, (x) => (sees(x) ? x : null)).value;
}

/** Components `c` of thing `id` as perceived: the perceived ones, each through perceivedValue. */
const perceivedComps = (id, c, sees) => {
  const out = {};
  for (const k of Object.keys(c)) { if (!perceivedComp(id, k)) continue; const v = perceivedValue(k, c[k], sees); if (v !== undefined) out[k] = v; }
  return out;
};
/** THE projection: thing `id` as a reader without inspection knows it (null when they can't perceive it). Such a reader
 *  reads this, never the record. */
export function perceivedRecord(st, id) {
  return perceivable(st, id) ? perceivedComps(id, st.entities[id].c, (x) => perceivable(st, x)) : null;
}
/** The fold as a reader without inspection knows it, each thing through perceivedRecord. */
export function perceivedState(st) {
  const entities = Object.create(null);
  for (const id of Object.keys(st.entities)) { const c = perceivedRecord(st, id); if (c) entities[id] = { born: st.entities[id].born, c }; }
  return { ...st, entities };
}

// ── a reply to a reader without inspection: where it names a thing ───────────────────────────────────────────────────

/** What a string in a reply is, by where it stands: a thing's id, who acted, a word, or what the verb already chose from
 *  what the reader perceives (S: a guess, a rest, a blocker); U: a field not listed, not told (loud in tests). */
const T = "thing", A = "actor", S = "seen", W = "word", U = "untyped";
let LOUD = false;
/** Tests only (test/harness/fixture-ids.ts; ids-check G1 keeps runtime files off it): an untyped field throws instead. */
export function untypedLoud(on = true) { LOUD = !!on; }
/** A field the verb already projected for this reader (history's entries, a component's value). */
const TOLD = "told";
/** A field the projection rewrites before it is read by its shape. */
class Via { constructor(project, shape) { this.project = project; this.shape = shape; } }
/** The fields of a note, a warning, a refusal's problem or a skip (one meaning per name in all of them). */
const NAMES = { id: T, with: T, above: T, into: T, in: T, to: T, socket: T, carried: T, fell: T, setDown: T, flying: T, frozen: T,
  stamped: T, unstamped: T, ids: T, cleared: T, removed: T, kept: T, keptYours: T, orphaned: T, copied: T, as: T, snapped: { to: T }, passedOver: { to: T, why: W },
  unwired: [{ to: T }], unbound: [{ to: T }], takenFrom: A, tookFromHand: A, madeBy: A, who: A, by: A, overwrote: { by: A, seq: W },
  why: W, kind: W, field: W, component: W, comp: W, thrown: W, pulled: W, sent: W, goesHome: W, reset: W, vacated: W, gap: W, bounds: W, depth: W, at: W };
NAMES.skipped = [NAMES];
/** Every field a reply may carry to a reader without inspection: [shape] a list, {field: shape} a record, "*" its other
 *  fields, "*keys" keys that are things, NO told only to those who inspect. A field not listed isn't told (U). A string
 *  at W is a word, never read as an id, whatever a thing is called. */
const NO = "not told";
const REPLY = {
  ok: W, dry: W, recorded: W, seq: W, head: W, act: W, txn: W, at: W, inHandAt: W, hand: W, second: W, note: W, release: W, from: W, v: W, volley: W,
  next: W, more: W, floored: W, left: W, vacated: W, pose: W, driver: W, consent: W, outcome: W, delivered: W, class: W, table: W, now: W, channels: W, until: W, logged: W,
  truncated: W, total: W, bounds: W, size: W, front: W, surfaces: W, models: W, blueprints: W, components: W, statuses: W, server: W, effects: W,
  src: W, name: W, effect: W, undid: W, sculpted: W, grip: W, offset: W, state: W, attempts: W, blocked: W, verbs: W, verb: W, doc: W, ephemeral: W, oneOf: W,
  args: W, example: W, held: W, target: W, operator: W,
  address: W, changed: W, value: TOLD, action: W, hit: { point: W, normal: W, uv: W },
  teleport: { pos: W, yaw: W, transition: W },
  doorCard: { world: W, server: W, spawn: W, url: W, title: W, confirmRequired: W },
  itemHash: W, itemJson: TOLD, noteJson: TOLD, parts: W, inlinedPresets: W,
  velocity: W, phase: W, released: W, releasedNotes: [{ id: T, note: W }],
  script: NO,
  id: T, foundOn: T, socket: T, holding: T, flying: T, carrying: T, resettles: T,
  for: A,
  settled: { id: T, in: T, pos: W, home: { parent: { to: T }, pos: W, q: W, scale: W } },
  attach: { to: T, host: T, socket: W, action: W, who: W, sync: W, reach: W, poses: W, pose: W, look: W, leave: W, leaveBy: W, input: W, hold: W,
    fromSeat: W, exit: W, enter: W, approach: W, anchor: W },
  cameToRest: [{ id: T, on: S, at: W, secondsAgo: W, lost: W }], unsettled: [{ id: T, at: W, launch: W, why: W }], dropped: [{ id: T, ok: W, refused: W }],
  vacates: [{ who: A, socket: T }],
  things: [{ id: T, in: T, heldBy: A, sockets: [{ id: T, name: W, as: W }], name: W, asset: NO, description: W, can: W, state: W, at: W, moving: W, atRest: W,
    heldAt: W, heldIn: W, grab: W, actions: W, openable: W, says: W, notForYou: W, depth: W, level: W }],
  bodies: [{ id: A, posedBy: A, draggedBy: A, touchedBy: A, at: W, shield: W }],
  handled: A, of: A, touching: A, warned: A, muted: A, kicked: A, banned: A, unmuted: A, unbanned: A, you: { id: A, role: W, rank: W, permissions: W },
  ended: [{ actor: A, class: W }], cleared: [{ from: A, target: A, state: W, point: W, name: W, limb: W }],
  records: [{ who: A, by: A, actor: A, at: W, channels: W, inForce: W, name: W, reason: W, role: W, seq: W, src: W, ts: W, until: W, verb: W }],
  messages: [{ socket: T, host: T, by: A, from: A, to: A, type: W, n: W, why: W, at: W, kind: W, cls: W, class: W, consent: W, spec: W, limb: W, point: W,
    fix: W, code: W, text: W, rule: W, ts: W }],
  notes: [NAMES], warnings: [NAMES], refs: [{ id: T, born: W }], inFlight: { "*keys": T, "*": W },
  entries: TOLD,
  // help's world is the world's card (perceived); a use's world is what @world's scripts made of it (inspection)
  world: new Via((v) => (Array.isArray(v) ? undefined : v), W),
  after: new Via((v, sees) => (isObj(v) ? Object.fromEntries(Object.entries(v).filter(([id]) => sees(id)).map(([id, c]) => [id, isObj(c) ? perceivedComps(id, c, sees) : c])) : v),
    { "*keys": T, "*": TOLD }),
  would: new Via((v, sees) => (Array.isArray(v) ? v.filter((o) => isObj(o) && sees(o.id) && (o.comp === undefined || perceivedComp(o.id, o.comp)))
    .map((o) => ("value" in o ? { ...o, value: perceivedValue(o.comp, o.value, sees) } : o)) : v), [{ id: T, value: TOLD, op: W, comp: W }]) };
/** Where a refusal to such a reader names things and people, and its words; the same rule (U for a field not listed). */
const REFUSED = { code: W, reason: W, fix: W, needs: W, example: W, pose: W, at: W, class: W, until: W, offers: W, stripped: W, features: W, verb: W,
  component: W, act: W, acts: W, cause: W, status: W, index: W, limit: W, name: W, version: W, missingBlobs: [W],
  id: T, thing: T, blockedBy: T, by: A, didYouMean: S, blocker: S,
  skipped: [NAMES], problems: [NAMES], ops: [{ id: T, index: W, op: W, component: W, lift: W }] };
/** Who a script acting from a thing the reader can't perceive is to them: @world's own (actorSeen). */
export const WORLD_SCRIPT = "script:@world";
/** Who acted, as a reader without inspection is told: a script acting from a thing they can't perceive (there or not) is @world's. */
export const actorSeen = (actor, sees) => (typeof actor === "string" && actor.startsWith("script:") && actor !== WORLD_SCRIPT && !sees(actor.slice(7)) ? WORLD_SCRIPT : actor);

/** `v` read by its shape: `at(string, kind, path)` says what goes out for each string (undefined: not told). A list item
 *  whose own id isn't told goes whole. */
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
/** A reply read by the table (REPLY; REFUSED for a refusal), each string through `at`; perceivedReply's reader and the
 *  tests' (roles-check IN16). */
export function readReply(r, at, sees = () => true) {
  if (!isObj(r)) return r;
  const out = {};
  for (const [k, v] of Object.entries(r)) { if (k === "refused" && isObj(v)) { out.refused = byShape(v, REFUSED, at, ".refused"); continue; }
    if (!Object.hasOwn(REPLY, k)) { at(v, U, `.${k}`); continue; } let s = REPLY[k], x = v;
    if (s instanceof Via) { x = s.project(v, sees); s = s.shape; } if (x === undefined) continue;
    const y = byShape(x, s, at, `.${k}`); if (y !== undefined) out[k] = y; }
  return out;
}
/** A reply to a reader without inspection, ok or refused: a thing they can't perceive isn't told where the reply names a
 *  thing, who acted goes through actorSeen, and every other string goes as it is (ids by place, never by searching
 *  text: text names things through refuse.js idSaid and said). `sees`: authority.js askerSees. */
export function perceivedReply(r, st, sees = (x) => perceivable(st, x)) {
  const hides = (x) => x !== "@world" && Object.hasOwn(st.entities, x) && !sees(x);
  return readReply(r, (s, kind, path) => (kind === U ? untold(path) : kind === A ? actorSeen(s, sees)
    : (kind === T || MINTED.test(s)) && hides(s) ? undefined : s), sees);
}
/** A field the table doesn't type: untold; in a test (untypedLoud) it throws, naming where it stands. */
const untold = (path) => { if (LOUD) throw new Error(`perceive.js: ${path} reaches a reader without inspect untyped; list it in REPLY or REFUSED`);
  // in production, warn once per field's shape, in the operator's own console
  const k = path.replace(/\[\d+\]/g, "[]"); if (UNTOLD.has(k) || UNTOLD.size >= 256) return; UNTOLD.add(k);
  console.warn(`perceive.js: ${k} not told to a reader without inspect: REPLY and REFUSED don't list it`); };
const UNTOLD = new Set();
/** The fields of a reader's own request entry they are told; how it ran (script, grant, sponsor) is inspection. */
const OWN_BODY = new Set(["args", "held", "action", "undoes", "inverse", "handled", "release", "socket", "volley", "radius", "power", "tiles", "clamped",
  "teleport", "reason",
  // a translated act (tools/import-v1/translate-v1.js): its old verb and seq
  "verb", "from"]);
const ownBody = (b) => (isObj(b) ? Object.fromEntries(Object.entries(b).filter(([k]) => OWN_BODY.has(k))) : b);

/** perceivedState for `ids` only, what they hang from and what is under them (`kidsOf`): enough to describe them. */
export function perceivedAround(st, ids, kidsOf) {
  const entities = Object.create(null), put = (id) => { if (entities[id] || !st.entities[id]) return false; const c = perceivedRecord(st, id); if (!c) return false; entities[id] = { born: st.entities[id].born, c }; return true; };
  for (const id of ids) {
    for (let k = st.entities[id]?.c.parent?.to, n = 0; k && n < 33; k = st.entities[k]?.c.parent?.to, n++) put(k);
    const todo = [id]; let n = 0; while (todo.length && n++ < 4096) { const k = todo.pop(); if (put(k) || entities[k]) for (const x of kidsOf(k) ?? []) if (!entities[x]) todo.push(x); } }
  return { ...st, entities };
}

// ── the wire (layer B): what a client is sent, per viewer ────────────────────────────────────────────────────────────

/** What places a proxy (and keeps it undrawn): sent with whatever the simulation reads of it. */
const PLACES = new Set(["transform", "parent", "hidden", "object-root", "motion", "pivot"]);
/** The components of an unseen thing the simulation reads now (a solid shape with its collider on, a volume, a climbing
 *  route); empty: no proxy. */
function simActive(c) {
  const on = [];
  if ((c.model != null || c.mesh != null || c.structure != null) && !(isObj(c.collider) && c.collider.enabled === false)) on.push("model", "mesh", "structure", "collider", "physics");
  if (c.zone != null && ["water", "water-exclusion", "physics-volume", "audio-volume"].some((k) => c[k] != null)) on.push("zone", "water", "water-exclusion", "physics-volume", "audio-volume");
  if (c.climb != null) on.push("climb");
  return on.filter((k) => c[k] !== undefined);
}

/** For a proxy, the fields of a component the simulation reads (zone.js, buoyancy.js, structure.js); unlisted goes whole. */
const PROXY_FIELDS = { water: ["level", "kind", "flow", "waves", "density", "speed"], "audio-volume": ["inOut", "outIn", "near", "radius"],
  structure: ["tile", "wallH", "wallT", "slabT", "levels"], physics: ["kind", "shape", "mass", "density"] };
const proxyValue = (k, v) => (Object.hasOwn(PROXY_FIELDS, k) && isObj(v) ? Object.fromEntries(Object.entries(v).filter(([f]) => PROXY_FIELDS[k].includes(f))) : v);

/** How a reader without inspection gets each entity: "seen" (perceived, plus what the simulation reads), "proxy" (unseen
 *  but met by the simulation: what places it and simActive) or "none". The same for every such reader. */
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

/** What of `id` is sent ("seen" or "proxy"), or undefined: nothing. */
export const kindFor = (base, id) => { const b = base.get(id); return b === "none" ? undefined : b; };

/** Is component `k` sent at all: perceived, or what the simulation reads now (`c` null: anything it could)? PROTOCOL §7 "On the wire". */
const wireSent = (kind, id, k, c) => (kind === "proxy" ? PLACES.has(baseOf(k)) || (c ? simActive(c).includes(k) : !!simOf(k))
  : perceivedComp(id, k) || !!simOf(k));
/** `k`'s value on the wire, the snapshot's and the log's one rule: perceivedValue, or what the simulation reads less refs to what isn't sent (`gets`). */
function wireValue(kind, id, k, v, c, sees, gets) {
  if (!wireSent(kind, id, k, c)) return undefined;
  if (kind === "seen" && perceivedComp(id, k)) return perceivedValue(k, v, sees);
  const pv = kind === "proxy" ? proxyValue(k, v) : v;
  return pv === REDACTED || !refsOf(k, pv).some((r) => !gets(r.id)) ? pv : mapRefs(k, pv, (x) => (gets(x) ? x : null)).value;
}

/** The fold on the wire for a reader without inspection (replica.js wireState's shape). */
export function wireStateFor(st, base = baseKinds(st)) {
  const out = {}, sees = (x) => base.get(x) === "seen", gets = (x) => kindFor(base, x) !== undefined;
  for (const id of Object.keys(st.entities)) { const kind = kindFor(base, id); if (!kind) continue;
    const e = st.entities[id], c = {};
    for (const k of Object.keys(e.c)) { const v = wireValue(kind, id, k, e.c[k], e.c, sees, gets);
      if (v !== undefined) c[k] = v === REDACTED ? { redacted: true } : { v }; }
    out[id] = { born: e.born, c }; }
  return out;
}

const bodyCommitment = (b) => { const ks = Object.keys(b); if (ks.length === 1 && ks[0] === "commitment") return b.commitment; const { salt, ...rest } = b; return sha256((salt ?? "") + jcs(rest)); };

/** One log entry as `actor` (a reader without inspection) is sent it, given each thing's kindFor before and after it: each
 *  op through wireValue (an op on what isn't sent is dropped; a value with nothing left becomes a delete), someone else's
 *  request body as its §12 {commitment}, a say as it is. `st`: the fold after it (a proxy's simActive). */
export function entryFor(e, actor, before, after, st = null) {
  if (!isObj(e)) return e;
  const seen = (x) => after(x) === "seen" || before(x) === "seen", who = actorSeen(e.actor, seen);
  if (who !== e.actor) e = { ...e, actor: who };
  if (e.kind === "request") return !isObj(e.body) ? e : e.actor === actor ? { ...e, body: ownBody(e.body) } : { ...e, body: { commitment: bodyCommitment(e.body) } };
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

/** The physics snapshot (sim-layer.js simSnapshotOf) for a reader without inspection; a field not listed isn't sent.
 *  `gets`: kindFor; `seen`: perceives; `entry`: entryFor; `models`: the model files their fold names. */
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

/** The ids whose kind changed between two base maps, and proxies whose simulated set changed (not created or deleted
 *  ones): such a reader gets a fresh cut (server/sight.ts), since ops can't add or take back what was or wasn't sent. */
export function flipsBetween(before, after) {
  const out = [];
  for (const [id, k] of after) if (before.has(id) && (before.get(id) !== k || (k === "proxy" && before.sims?.get(id) !== after.sims?.get(id)))) out.push(id);
  return out;
}
/** Does this change entry touch anything that can change how things are seen (so the base map needs recomputing)? */
export const touchesSight = (ops, base) => ops.some((o) => o.op === "create" || (o.op === "delete" && o.comp === undefined)
  || o.comp === "hidden" || o.comp === "disabled" || o.comp === "parent"
  || (base.get(o.id) !== "seen" && !!simOf(o.comp)));
