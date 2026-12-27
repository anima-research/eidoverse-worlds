import { readLog, fold, opsOf, cascadeOf, applyInPlace, cloneState, cowState, applyCow, checkEntry, jcs, sha256, utf8Len, worldIdOf, Malformed, REDACTED, redactedBodies, isE, opsQuiet } from "../fold.js";
import { sha256Bytes, hexBytes } from "../hash.js";
import * as R from "../roles.js";
import { simFold } from "../sim-layer.js";
import { r3 } from "../round.js";
import { refuse } from "./refuse.js";
import { offClock } from "./ctx.js";
import { migratePresence } from "../consent.js";
import { createPlayStore } from "../../play.js";
const VOLATILE = new WeakSet();
const CHANGE = Symbol("admitted change write");
export const posAt = (e, i) => { if (e && typeof e === "object") Object.defineProperty(e, "seq", { value: i, enumerable: false, configurable: true }); return e; };
/**
 * A world over injected storage.
 * @param {{ name: string, entries: any[], getBlob: (h: string) => any, putBlob: (v: any) => string,
 *   writeLine: (line: string) => void, now: () => number,
 *   presence?: { bodies: object, holds: object }, savePresence?: (p: object) => void }} io
 *   entries: what readLog returned for the log so far, each with its seq attached by posAt (unenumerable).
 *   getBlob must verify a blob against its name and throw if it doesn't match (§2.2).
 *   writeLine appends one already-checked line (no trailing LF) to durable storage.
 *   now: the authority's clock in ms (§2.1 ts); pace (optional): a monotonic ms clock the speed track measures elapsed
 *   time by (a stepped-back wall clock holds `now` still); presence: the unlogged presence plane (P1, P2).
 *   workClockMs (optional): one request's work clock (default WORK_BUDGET.ms); log, presence and blob writes run off it.
 *   scriptWallMs (optional): an activation's wall-clock backstop (default scriptrules LIMITS.wallMs): the operator's, never recorded.
 */
export function worldOf(io) {
  const { name, entries, getBlob, putBlob } = io;
  const w = { name, entries, getBlob, putBlob: typeof putBlob === "function" ? (v) => offClock(() => putBlob(v)) : putBlob, exists: entries.length > 0, catalogue: io.catalogue ?? null };
  const simModels = io.simModels ?? {};
  w.worldId = entries[0] && !(entries[0] instanceof Malformed) ? worldIdOf(entries[0]) : null;
  w.random = io.random ?? null;
  w.kindOf = io.kindOf ?? null;
  w.nameOf = io.nameOf ?? null;
  w.now = io.now;
  w.rate = io.rate ?? null;
  w.pace = io.pace ?? null;
  w.scripts = io.scripts ?? null;
  w.present = io.present ?? null;
  w.sayFloor = io.sayFloor ?? null;
  w.sayAudible = io.sayAudible ?? null;
  w.scriptHearsSay = io.scriptHearsSay ?? null;
  w.sayIsPrivate = io.sayIsPrivate ?? null;
  w.bodyProfileOf = io.bodyProfileOf ?? null;
  w.clearIncomingReaches = io.clearIncomingReaches ?? null;
  w.play = io.play ?? createPlayStore();
  w.playValues = io.playValues ?? null;
  w.knownActor = io.knownActor ?? null;
  w.onEvent = io.onEvent ?? null;
  w.emitEvent = (ev) => {
    if (!ev || typeof ev !== "object") return null;
    const from = ev.from ?? "@world";
    const payload = {
      event: ev.event,
      from,
      thing: ev.thing !== undefined ? ev.thing : (from !== "@world" ? from : null),
      by: ev.by ?? null,
      data: ev.data ?? {},
      ts: Number.isFinite(ev.ts) ? Math.floor(ev.ts) : Math.floor(w.now()),
    };
    if (typeof w.onEvent === "function") w.onEvent(payload);
    return payload;
  };
  w.workClockMs = io.workClockMs ?? null;
  w.scriptWallMs = io.scriptWallMs ?? null;
  w.presence = io.presence ?? { bodies: {}, holds: {} };
  if (w.presence.seats && !w.presence.occupants) w.presence.occupants = w.presence.seats;
  delete w.presence.seats;
  if (migratePresence(w.presence)) w.presenceDirty = true;
  w.savePresence = () => offClock(() => io.savePresence?.(w.presence));
  w.custody = () => io.custody ?? null;
  if (io.provenance) w.provenance = io.provenance;
  // §2.1: moderation lives in a SEPARATE moderator log with the authority's enforcement, never in the world log
  w.mod = io.mod ?? [];
  // Persist before publishing: a line reaches memory only after durable storage took it. A failed write may have left part
  // of a line on disk, so the file's state is unknown: it is WEDGED and refuses every later write until reopened from
  // disk. Each file wedges on its own. wedgedAt: the seq whose disk state is unknown (txnOutcome reports it as `from`).
  w.wedged = {}; w.wedgedAt = null;
  const durably = (what, write) => {
    if (w.wedged[what]) throw Object.assign(new Error(`storage: ${name}'s ${what} is not written: an earlier write failed (${w.wedged[what]}), so what is on disk is unknown; reopen the world from disk`), { wedged: what });
    try { offClock(write); } catch (x) { w.wedged[what] = String(x?.message ?? x); if (what === "log") w.wedgedAt = entries.length; throw x; } };
  w.appendMod = (e) => { const r = { ts: Math.floor(w.now()), ...e }; durably("moderator log", () => io.appendMod?.(r)); w.mod.push(r); };
  let cache = null;
  w.state = () => { if (cache?.n === entries.length) return cache.st;
    const fresh = entries.slice(cache?.n ?? 0);
    if (cache && cache.st.status === "ok" && fresh.every((e) => isE(e) && ["change", "request", "physics", "say"].includes(e.kind))) {
      const st = cloneState(cache.st);
      try { fresh.forEach((e, k) => { if (e.kind === "change") applyInPlace(st, opsOf(e), cache.n + k); });
        return (cache = { n: entries.length, st }).st; } catch (x) { if (!(x instanceof Malformed)) throw x; } }
    return (cache = { n: entries.length, st: fold(entries) }).st; };
  // §2.4 chain heads as a view over the log (the lab authority doesn't sign them): head(i) = sha256(head(i-1) ‖
  // sha256(JCS(skeleton(i)))), exactly as spec/conformance/chain.py computes them. A version is {seq, head} (§3d M7).
  // heads[k] is head(hb + k); a host that knows head(at) (server/state-cache.ts) seeds hb = at, and heads below it are chained
  // from genesis only when one is asked for (low)
  let hb = 0, low = null; const heads = [];
  const lowHeads = () => { if (!low) { low = []; for (let i = 0; i < hb; i++) { const e = entries[i], prev = i === 0 ? "00".repeat(32) : low[i - 1]; low[i] = isE(e) && prev ? chainStep(prev, e) : null; } } return low; };
  w.headAt = (seq) => { if (seq < 0) return null; if (seq < hb) return lowHeads()[seq] ?? null;
    for (let i = hb + heads.length; i <= seq && i < entries.length; i++) { const e = entries[i], prev = i === 0 ? "00".repeat(32) : heads[i - 1 - hb];
      heads[i - hb] = isE(e) && prev ? chainStep(prev, e) : null; } return heads[seq - hb] ?? null; };
  w.seedHead = (seq, head) => { low = null; heads.length = 0; if (seq < 0) hb = 0; else { hb = seq; heads.push(head); } };
  // §3d H7: every id this world has ever created (a log view, kept incrementally): an id is never reused
  const ever = { n: 0, ids: new Set() }; w.__ever = ever;
  w.everIds = () => { for (; ever.n < entries.length; ever.n++) { const e = entries[ever.n]; if (isE(e) && e.kind === "change") for (const o of opsQuiet(e)) if (o.op === "create") ever.ids.add(o.id); } return ever.ids; };
  w.sim = () => simFold(entries, w.now(), { models: simModels });
  w.stateAt = (seq) => fold(entries, { until: seq });
  // The authority re-reads every line it writes with the strict reader: it can never write what a reader would refuse.
  // §2.1: ts = the authority's admission time, an integer that never decreases along the log (a clock that steps back,
  // an NTP slew or a VM restore, must not make the authority write a line every reader refuses)
  w.nextTs = () => { let lastTs = 0; for (let i = entries.length - 1; i >= 0; i--) if (isE(entries[i]) && Number.isInteger(entries[i].ts)) { lastTs = entries[i].ts; break; }
    return Math.max(Math.floor(w.now()), lastTs); };
  // §2.4 the chain: "the authority signs at least every write it commits". When custody can sign, every entry after
  // genesis is a chain point {head, sig} (genesis can't be: the world id is the hash of genesis itself). head(i) is
  // over the skeleton, which leaves head/sig out, so headAt reads a signed log and an unsigned one alike.
  const render = (e, seq, chained = false) => {
    const obj = { ...(e.kind === "genesis" ? {} : { world: w.worldId }), ...e, ts: w.pinTs ?? w.nextTs() };
    // §2.4: the chain commits a request/say/physics body as sha256(body.salt ‖ JCS(rest)). Unsalted, a purged chat line (most of
    // the personal data a world holds) can be recovered by guessing it against the commit. So in a chained log every such
    // body carries 16 random bytes. Readers take bodies by field, so the salt is invisible to them.
    if (io.custody?.sign && ["request", "say", "physics"].includes(e.kind) && obj.body && typeof obj.body === "object" && !Array.isArray(obj.body) && !("salt" in obj.body))
      obj.body = { ...obj.body, salt: nonce16(w) };
    if (chained && e.kind !== "genesis" && io.custody?.sign && w.worldId) {
      const head = chained === "size" ? "0".repeat(64) : chainStep(seq === 0 ? "00".repeat(32) : w.headAt(seq - 1), obj);
      obj.head = head; obj.sig = io.custody.sign(`eidoverse-head:${w.worldId}:${seq}:${head}`); }
    const line = JSON.stringify(obj);
    const [parsed] = readLog(line); let bad = parsed instanceof Malformed ? parsed : null;
    if (!bad) try { checkEntry(parsed, seq); } catch (x) { bad = x; }
    return { line, parsed, bad };
  };
  w.fits = (...es) => { for (const [k, e] of es.entries()) { const { bad } = render(e, entries.length + k, "size"); if (!bad) continue;
    if (/^cap-/.test(bad.code)) refuse("too-big", `that would be a ${bad.code === "cap-size" ? `${bad.detail}-byte` : "too deeply nested"} ${e.kind} entry; a log line is at most 1 MiB, 64 deep (§1)`, "split it into smaller requests, or put big data in a blob and store its hash");
    throw new Error(`authority bug: would write a malformed entry (${bad.code} ${bad.detail})`); } };
  w.append = (e, token) => {
    if (e.kind === "change" && token !== CHANGE) throw new Error("authority bug: a change entry must come from changeEntry (§7: one gate)");
    // §2.4: an authority that doesn't hold the key genesis names would sign lines its own verifier calls forged. Every path
    // that writes comes here (requests, timers, settles), so this is where it stops
    if (e.kind !== "genesis" && io.custody?.sign && entries.length && io.custody.sequencer() !== entries[0]?.body?.sequencer)
      refuse("custody", "this server doesn't hold the key that signs this world's log, so it can't write to it", "only this server's operator can fix this, by restoring the world's signing key or handing the world over to this server; asking again won't change it, and reads still work");
    w.fits(e); const { line, parsed, bad } = render(e, entries.length, true); const seq = entries.length;
    if (bad) throw new Error(`authority bug: would write a malformed entry (${bad.code} ${bad.detail})`);
    durably("log", () => io.writeLine(line));
    entries.push(posAt(parsed, seq)); Object.defineProperty(parsed, "bytes", { value: utf8Len(line), enumerable: false });
    if (e.kind === "genesis") w.worldId = worldIdOf(parsed);
    w.exists = true; return seq;
  };
  return w;
}
// The transaction outcome (PROTOCOL §7, "Every request ends in one of three outcomes"). A request
// ends in exactly one of:
//   {outcome: "committed", from, to}       it was answered ok and every line it asked for is durable and in entries
//                                          (to = the last seq + 1; a read writes nothing, from = to)
//   {outcome: "rolled-back"}               none of what it asked for reached disk or entries: a refusal, or a throw before
//                                          any line of it was written. The authority's own lines (rests that were
//                                          due) may still be written; they are published
//                                          like any line and are not the asker's.
//   {outcome: "ambiguous", from, wedged}   the asker can't treat it as either: a durable write threw (its bytes may be on
//                                          disk; the file is wedged), or
//                                          the request was cut off after part of it was written. Lines below `from` stand
//                                          (they were durable and are published); from `from` on, history says what holds.
// An ambiguous request is never reported as ok, nor as a plain failure. `wedgedBefore`: wedgedOf(w) when the request began,
// which files were already wedged. A throw that wedged no new file is the old wedge's refusal, before any write: rolled
// back; one that wedged a file not wedged before is ambiguous, whichever file was wedged first. The MODERATOR log counts
// too: a ban, mute or kick writes world.mod.jsonl only, and a throw there is as ambiguous as one from the world log's.
/** whether this authority may write this world: it holds the sequencer key genesis names (or can't sign at all) */
export const holdsCustody = (w) => !w.custody?.()?.sign || w.custody().sequencer() === w.entries[0]?.body?.sequencer;
export const anyWedged = (w) => !!(w.wedged?.log || w.wedged?.["moderator log"]);
export const wedgedOf = (w) => ({ log: !!w.wedged?.log, mod: !!w.wedged?.["moderator log"] });
export function txnOutcome(w, from, { threw = false, error = null, refused = false, wedgedBefore = { log: false, mod: false } } = {}) {
  const grew = w.entries.length > from;
  if (!threw) return refused ? { outcome: "rolled-back" } : { outcome: "committed", from, to: w.entries.length };
  const now = wedgedOf(w), newLog = now.log && !wedgedBefore.log, newMod = now.mod && !wedgedBefore.mod;
  if (newLog || newMod) return { outcome: "ambiguous", from: newLog ? w.wedgedAt ?? w.entries.length : w.entries.length, wedged: true, ...(newLog ? {} : { file: "moderator log" }) };
  if (grew) return { outcome: "ambiguous", from: w.entries.length, wedged: anyWedged(w) };
  const wedge = error && typeof error === "object" ? error.wedged : undefined;
  return { outcome: "rolled-back", ...(wedge ? { wedged: true, ...(wedge === "log" ? {} : { file: wedge }) } : {}) };
}
const REOPEN_FIX = "only whoever runs this server can reopen it from disk, and asking again won't change that until they do";
/** The reply a request gets when it did not end committed or refused (txnOutcome): never ok, always a registered code.
 *  A reply names its outcome as `txn` (never `outcome`: the body verbs' replies already say asked | allowed there). */
export function txnRefusal(o) {
  if (o.outcome === "ambiguous") return { ok: false, txn: "ambiguous", from: o.from, refused: o.wedged
    ? (o.file === "moderator log" ? { code: "ambiguous", reason: `the write's result is unknown: storage failed while writing the moderator log, so whether the record is on disk isn't known; this world refuses moderation writes until it is reopened from disk`, fix: `only whoever runs this server can reopen it from disk, and asking again won't change that until they do; once it is reopened, the moderator log says what stands` }
      : { code: "ambiguous", reason: `the write's result is unknown: storage failed while writing it, so whether line ${o.from} is on disk isn't known; this world refuses writes until it is reopened from disk`, fix: `only whoever runs this server can reopen it from disk, and asking again won't change that until they do; once it is reopened, history from seq ${o.from} says what stands` })
    : { code: "ambiguous", reason: `the request was cut off after part of it was written: lines before ${o.from} stand, the rest was not written`, fix: `history from seq ${o.from} says what stands; send what is missing again` } };
  if (o.wedged) return { ok: false, txn: "rolled-back", refused: { code: "server-error", reason: `nothing it asked for was written: an earlier write to this world's ${o.file ?? "log"} failed, so what is on disk is unknown, and the world refuses ${o.file ? "moderation writes" : "writes"} until it is reopened from disk (reads still work)`, fix: REOPEN_FIX } };
  return { ok: false, txn: "rolled-back", refused: { code: "server-error", reason: "the server failed while handling the request; nothing it asked for was written", fix: "send it again; if it keeps failing, whoever runs this server can find why in its log" } };
}
// READBACK (verb-classes.js): the act fields the authority reads back for meaning (an
// undo's chain, a use's capability, a script's sponsor, the request that named an engine build…). §12
// lets the WHOLE body of a request, say or physics entry be purged, so every such read goes through readback(): the body, or
// null when it is purged — named by a purge entry later in the log (the authority's in-memory entry still holds it), or
// already rewritten to its {commitment} stub on disk. Null is UNKNOWN, and each reader says what unknown means for it (never
// "the default": a purged cause act must not make an owner's chosen build look stamped, or a handler's write the participant's).
const purgeIx = new WeakMap();
/** Seed the purge index for a log whose first n lines hold no purge (server/fold-views.ts). */
export const seedPurgedSeqs = (w, n) => { purgeIx.set(w.entries, { n, seqs: new Set() }); };
export function purgedSeqs(w) {
  const E = w.entries; let c = purgeIx.get(E); if (!c) purgeIx.set(E, (c = { n: 0, seqs: new Set() }));
  let fresh = false; for (; c.n < E.length; c.n++) if (isE(E[c.n]) && E[c.n].kind === "redaction") fresh = true;
  if (fresh) c.seqs = redactedBodies(E);
  return c.seqs;
}
const isCommitStub = (b) => !!b && typeof b === "object" && !Array.isArray(b) && Object.keys(b).length === 1 && "commitment" in b;
/** An old entry's body as the authority may read it back, or null when it is purged (unknown). */
export function readback(w, seq) {
  const e = w.entries[seq]; if (!isE(e) || !e.body || typeof e.body !== "object") return null;
  if (!["request", "say", "physics"].includes(e.kind)) return e.body;
  if (purgedSeqs(w).has(seq)) return null;
  return isCommitStub(e.body) ? null : e.body;
}
const nonce16 = (w) => { const b = w?.random ? w.random(16) : globalThis.crypto.getRandomValues(new Uint8Array(16)); let s = ""; for (const x of b) s += String.fromCharCode(x); return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, ""); };
// §2.4 "The chain": the skeleton keeps each set's value and salt only as commitment = sha256(salt ‖ JCS(value)), and a
// request/say/physics body only as {commitment}; a body or op already {commitment} is purged and stays as it is.
const opCommit = (o) => ("commitment" in o && !("value" in o) ? o.commitment : sha256((o.salt ?? "") + jcs(o.value)));
const skelOp = (o) => { const { value, salt, commitment, ...rest } = o; return "value" in o || "commitment" in o ? { ...rest, commitment: opCommit(o) } : rest; };
const bodyCommit = (b) => { const ks = Object.keys(b); if (ks.length === 1 && ks[0] === "commitment") return b.commitment; const { salt, ...rest } = b; return sha256((salt ?? "") + jcs(rest)); };
function skeleton(e) {
  const { head, sig, ...s } = e;
  if (["request", "say", "physics"].includes(e.kind)) s.body = { commitment: bodyCommit(e.body) };
  else if (e.kind === "change") s.body = e.op === "batch" ? { ...e.body, ops: (e.body.ops ?? []).map((o) => (o?.op === "set" ? skelOp(o) : o)) } : e.op === "set" ? skelOp(e.body) : e.body;
  return s;
}
const chainStep = (prevHex, e) => { const b = new Uint8Array(64); b.set(hexBytes(prevHex), 0); b.set(hexBytes(sha256(jcs(skeleton(e)))), 32); return sha256Bytes(b); };
/** Seal a whole log the authority didn't write line by line (a translation): the same salts and chain points render gives
 *  each line it appends (§2.4). entries[0] is genesis (never a chain point: the world id is its
 *  hash); every later entry gets a salt on each set and on its request/say/physics body, then {head, sig}. Returns new objects;
 *  `sign(msg)` is the sequencer key's, `random(n)` optional. */
export function seal(entries, { sign, random } = {}) {
  if (typeof sign !== "function") throw new Error("seal needs the sequencer's sign()");
  const w = { random: random ?? null }; const out = []; let prev = "00".repeat(32); const wid = worldIdOf(entries[0]);
  for (let i = 0; i < entries.length; i++) {
    let e = JSON.parse(JSON.stringify(entries[i])); delete e.head; delete e.sig;
    if (i > 0) {
      if (e.kind === "change") { const salt = (o) => (o?.op === "set" && "value" in o && o.salt === undefined ? { ...o, salt: nonce16(w) } : o);
        e.body = e.op === "batch" ? { ...e.body, ops: (e.body.ops ?? []).map(salt) } : e.op === "set" ? salt({ op: "set", ...e.body }) : e.body;
        if (e.op === "set") { const { op: _v, ...b } = e.body; e.body = b; } }
      else if (["request", "say", "physics"].includes(e.kind) && e.body && typeof e.body === "object" && !Array.isArray(e.body) && !("salt" in e.body)) e.body = { ...e.body, salt: nonce16(w) };
    }
    prev = chainStep(prev, e);
    if (i > 0) { e.head = prev; e.sig = sign(`eidoverse-head:${wid}:${i}:${prev}`); }
    out.push(e);
  }
  return out;
}
// §3d M7: expect by version is {seq, head}, never a bare seq. A head this history doesn't have at that seq means the
// version was read on a branch that was rewound (or in another world): refused, never compared by seq alone.
function versionSeq(w, v, what) {
  if (!(v && typeof v === "object" && !Array.isArray(v) && Number.isInteger(v.seq) && typeof v.head === "string" && Object.keys(v).length === 2))
    refuse("shape", `${what} is a version {seq, head}, never a bare seq`, "inspect {id} → versions gives {seq, head} for each component; a write's result carries its own seq and head");
  if (v.seq < 0 || v.seq >= w.entries.length || w.headAt(v.seq) !== v.head)
    refuse("other-branch", `${what} {seq: ${v.seq}} names a head this world's history doesn't have at that seq: it was read on a branch that was rewound, or elsewhere`, "inspect again and redo the change on what's here");
  return v.seq;
}
const versionOf = (w, seq) => (seq === undefined || seq === null ? null : { seq, head: w.headAt(seq) });
const clone = (v) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));
// PROTOCOL §7 Locks: a lock is on when its value is truthy; the authority stores `true` (an old log's {rank} still reads as on;
// strength is the setter's rank, rights.js lockStrength). A purged value is absent, not a lock.
const lockedC = (c) => { const v = c?.lock; return v !== undefined && v !== REDACTED && !!v; };
const qr3 = (q) => { const r = q.map(r3); const n = Math.hypot(r[0], r[1], r[2], r[3]); return n > 0 ? r.map((v) => v / n) : [0, 0, 0, 1]; };
const setOp = (id, comp, value) => ({ op: "set", id, comp, value });
const IMPORTED_ONLY = (comp) => typeof comp === "string" && /^imported(?:-(?:behavior|bans))?(?::|$)/.test(comp);
const delOp = (id, comp) => (comp === undefined ? { op: "delete", id } : { op: "delete", id, comp });
const createOps = (id, comps) => [{ op: "create", id }, ...Object.entries(comps).map(([k, v]) => setOp(id, k, v))];
// how many object roots (object-root) a state's entities hold, where known without a pass over them: the spatial index
// files it for the states it indexes, and a scratch state carries its base's on by what its ops touched. A world with
// none has no parts, so nothing walks for them
const ROOTS = new WeakMap();
const isRoot = (e) => (e?.c["object-root"] !== undefined ? 1 : 0);
const carryRoots = (st, s, ops) => { const n = ROOTS.get(st.entities);
  if (n !== undefined) ROOTS.set(s.entities, n + [...new Set(ops.map((o) => o.id))].reduce((k, id) => k + isRoot(s.entities[id]) - isRoot(st.entities[id]), 0)); };
const scratch = (st, ops) => { const s = applyCow(cowState(st), ops); if (VOLATILE.has(st.entities)) VOLATILE.add(s.entities); carryRoots(st, s, ops); return s; };
const slug = (s) => String(s).toLowerCase().replace(/[^a-z0-9-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40) || "thing";

const FOLLOW_UP = Symbol("follow-up");
const followUp = (o) => { o[FOLLOW_UP] = true; return o; };
const COPIED_PREV = new WeakMap();
const markCopiedPrev = (o, prev) => { if (prev !== undefined) COPIED_PREV.set(o, prev); return o; };
const copiedPrevOf = (o) => COPIED_PREV.get(o);
// ops built whole from what is already stored (a copy, a blueprint, an undo): each set keeps what its own value holds
const stored = (ops) => { for (const o of ops) if (o.op === "set") COPIED_PREV.set(o, o.value); return ops; };
export { cascadeOf };
export { CHANGE, FOLLOW_UP, IMPORTED_ONLY, ROOTS, VOLATILE, carryRoots, copiedPrevOf, isRoot, bodyCommit, chainStep, clone, createOps, delOp, followUp, isE, lockedC, markCopiedPrev, nonce16, opCommit, opsQuiet, qr3, scratch, setOp, skelOp, skeleton, slug, stored, versionOf, versionSeq };
