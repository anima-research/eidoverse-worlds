import { bodyOf, socketQ } from "../components.js";
import { MOVER, TRACK, bodyBox, bodyScale, floorStep, sweep, tokensAfter } from "../mover.js";
import { checkSocket, checkStation, inOccupyReach, OCCUPY_REACH } from "../socket-body.js";
import { DEFAULT_WHO, grabOf, homeOf, checkGrabbable, wantsHome, fitsSocket, socketRadius, pickGrip, offsetOk, describeGrab } from "../grab.js";
import { fold, opsOf, applyOps, cowState, applyCow, checkIJSON, isEntityId, isComponent, isIdentity, jcs, sha256, REDACTED, DIALECT, VERSION, keyOk } from "./fold.js";
import { mintId, PERSON_ID, isPlaceholder } from "./ids.js";
import { COMPONENTS, PENDULUM, defOf, registered, baseOf, isNamespaced, materialize, mapRefs, refsOf, refFields, outOfRange, rangeWords, resolveVersioned, statusOf, canonicalName, STATUSES } from "./component-spec.js";
import { validate, verbHelp, isEphemeralVerb, VERBSPEC, RESERVED_VERBS, REMOVED_VERBS } from "./verb-spec.js";
import { dec, partSlot } from "./names.js";
import { READ_ONLY } from "./verb-classes.js";
import { isRefusalCode } from "./refusal-codes.js";
import { FEATURE_VERBS, KNOWN_FEATURES, featureDecision, declaredBefore, undeclared } from "./features.js";
import { NEWER_ENGINE } from "./hello.js";
import { foldSkyEntry } from "../forecast.js";
import { normalizeCaptionArgs, captionRefusal, foldCaption } from "../captions.js";
import * as C from "./consent.js";
import * as SR from "./script-rules.js";
import * as R from "./roles.js";
import { graphemes, cleanText } from "../text.js";
import { mediaTier, tierWords } from "../media-src.js";
import { saysOf } from "../says.js";
import { readOut } from "../a11y.js";
import { instanceProblem, effectFor, effectBlobName, effectProblem, EFFECT_KIND, ESSENTIAL_NAMES, isEssential, LEGACY_FIELDS } from "../particle-effects.js";
import { livePoses, digestOf, restEta, ENGINES, carried, worldPose, TICK_MS, offChain, simSnapshotOf } from "./sim-layer.js";
import { atWrite } from "./asset-ref.js";
import { eidoHex } from "../eido.js";
import { trustRefusal } from "../drafts.js";
import { planLaunch } from "./launch-plan.js";
import { REACH, HAND_Y, MAX_HELD, KICK, SHOVE, BODY_REACH } from "./phys-const.js";
import { reachTo, massOf, shoveCap, feetOn, sweptCovers } from "../shove.js";
import { r3, noNeg0, unNegZero } from "./round.js";
import { shapeError, isBoxShape } from "./shapes.js";
import { CTX, UP } from "./authority/ctx.js";
import { SOCKETS_PER_HOST, isSocketC, socketRules, actionRules, socketsOf, allSockets, socketPoint, socketRole } from "./authority/sockets.js";
import { Refusal, notRun, refuse, said } from "./authority/refuse.js";
import { NO_CATALOGUE, modelOf, geomOf, boxOfM, geomE, withCatalogue, meshShape } from "./authority/catalogue.js";
export { NO_CATALOGUE, withCatalogue, MESH_SIZE, meshSize, meshGeom, meshShape } from "./authority/catalogue.js";
import { readback } from "./authority/storage.js";
import { CHANGE, FOLLOW_UP, IMPORTED_ONLY, VOLATILE, clone, createOps, delOp, followUp, cascadeOf, isE, lockedC, nonce16, opsQuiet, qr3, scratch, setOp, versionOf, versionSeq } from "./authority/storage.js";
export { posAt, worldOf, seal, readback } from "./authority/storage.js";
import { NONE, ancestors, descendants, localFrom, qYaw, qinv, qmul, qrot, satCost, satDepth, worldT, yawQ } from "./authority/math.js";
import { SPATIAL, WORK_BUDGET, clockMs, familyOf, groundOf, groundReady, hitsIx, kidsMap, near, spatial, spend, supportBelow, supportUnder } from "./authority/spatial.js";
export { WORK_BUDGET, indexAudit } from "./authority/spatial.js";
import { RANK, RESERVED, backward, banOf, creatorOf, effective, entryBy, inForce, inForceOf, isBanned, isScriptActor, lastSetterOf, madeBy, may, modHolder, muteOf, ownersOf, rankOf, roleOf, sanctionsNow, wcOf, whoRank, youHold } from "./authority/rights.js";
export { effectiveIn, roleIn, inForceOf, banOf, isBanned, muteOf, sanctionsNow, creatorOf, lastSetterOf } from "./authority/rights.js";
import { BODY_VERBS, bodyGate, forgetReaches, inboxPush, shieldOf } from "./authority/body-consent.js";
export { reachAdmits, reachLetGo, noteRefused, revokeAfter } from "./authority/body-consent.js";
import { MOD_VERBS } from "./authority/moderation.js";
import { USE_VERBS, actionsOf, offersFor, pivotOf, reactionCap, toggleOf } from "./authority/use.js";
import { buildCreateFrom, buildPublish, buildUpdate, thingSaid } from "./authority/blueprints.js";
import { READ_VERBS } from "./authority/reads.js";
import { requestIndexOf, buildSky, buildUndo, buildWeather } from "./authority/undo.js";
export { requestIndexFresh, requestIndexOf, entityBefore, undoDepth } from "./authority/undo.js";
import { DRY, DUTY, allScripts, budgetOf, dutyLeft, dutyLog, installCheck, logRt, overCpu, particlesCheck, pauseOnly, pausedBy, presentOf, rtKey, rtOf, sampleOf, scopeIds, scriptCeiling, scriptDefaults, scriptDepth, scriptMemo, scriptRights, scriptsCfg, sponsorOf, uploadEffect } from "./authority/scripts.js";
export { DUTY, scriptCeiling, scriptDefaults, setScriptConfig, setScriptDuty, unpaused } from "./authority/scripts.js";
import { SCRIPT_VERBS, activate, drainAll, heldEvent } from "./authority/script-run.js";
export { ORPHANS, checkpointNow, expireRoles, presenceEvent, scriptsView, settle, settleOrphans, tick } from "./authority/script-run.js";
import { clearOccupant, leftOccupied, occupiedRefuse, occupantOf, occupyRights, setOccupant, occupantOn, vacateAt, vacateWhy, vacatesFor } from "./authority/occupants.js";
import { arrivalBox, body, buildEpoch, dist, gripPoint, gripOf, lawOf, pathBlocked, restampEngine, settleSim, shearFree, sizeOf, solidAt } from "./authority/physics.js";
import { fliesIn, flyingWorld, gripHow, homeScale, launch, recentRests, releasePos, returnDue, returnHome, returnPlan, sameHome, secondGrip, shaped, shoveGate, snapTarget, stampHomes, stampResetHomes, vec3s } from "./authority/manipulate.js";
import { EMBODIED_VERBS } from "./authority/body-verbs.js";
import { DRIVE_VERBS } from "./authority/drive.js";
export { drives, hullHit } from "./authority/drive.js";
import { CAPACITY, CAPACITY_CEILING, capacityCheck } from "./authority/capacity.js";
export { CAPACITY, CAPACITY_CEILING } from "./authority/capacity.js";
import { isLookAt, isNum, nearMiss, restCheck, unknownKeys, valueCheck } from "./authority/checks.js";
export { schemaRefusal } from "./authority/checks.js";
import { Admitted, REPAIR_COMP, SAY_MAX, admit, countRefused, lacks, lockCheck, needWords, rateCheck, spokenOf } from "./authority/gate.js";
export { keyKind, seniorOwnerOf } from "./authority/gate.js";
import { clearRefsTo, danglingRefs, historyDiff, holdsRefs, lastTouch, opsTouching, stampMedia, stampModelHash, stampShapes, touched, touchedOf, warnOrNot, warnings, withoutRefs } from "./authority/follow-ups.js";
export { TOUCH_HORIZON } from "./authority/follow-ups.js";
import { requestEntry, requestOf, boundsOf, buildCreate, buildDelete, buildPlace, buildSet, buildTurn, changeEntry, changeShape, commit, letGoEdited, mint, needEntity, refuseSocket, offRefuse, outsideWorld, resolve, serverWritten } from "./authority/writes.js";
import { BATCH_VERBS, FOUNDING_VERBS, PLAY_VERBS, SAY_VERBS, SCHEMA_VERBS, WRITE_VERBS } from "./authority/verbs.js";
import { objectIn } from "./objects.js";
import { inspects, perceivable, perceivedReply } from "./perceive.js";


function wire(args) {
  const walk = (v) => { if (typeof v === "number" && !Number.isFinite(v)) refuse("shape", `numbers must be finite, got ${v}`, "I-JSON: finite numbers only");
    if (v && typeof v === "object") Object.values(v).forEach(walk); };
  walk(args); const out = JSON.parse(JSON.stringify(args ?? {}));
  try { checkIJSON(out); } catch (x) { refuse("shape", `the request isn't I-JSON (${x.code})`, "RFC 7493: UTF-8, no duplicate keys, finite numbers, integers within 2^53"); }
  return out;
}

const workOf = (w) => ({ left: WORK_BUDGET.units, until: clockMs() + (w.workClockMs ?? WORK_BUDGET.ms), k: 0 });
function enter(w, actor) {
  const outer = { ...CTX }, wq = { changedQ: w.changedQ, sayQ: w.sayQ, heldQ: w.heldQ, now: w.now, pinTs: w.pinTs };
  CTX.cat = w.catalogue ?? NO_CATALOGUE; CTX.through = false; CTX.nameOf = w.nameOf ?? null; CTX.mintW = w; CTX.work = workOf(w);
  CTX.isAnon = (id) => w.kindOf?.(id) === "anon"; CTX.knownId = (id) => (actor != null && id === actor) || !w.kindOf || w.kindOf(id) != null;
  return () => { Object.assign(CTX, outer); w.changedQ = wq.changedQ; w.sayQ = wq.sayQ; w.heldQ = wq.heldQ; w.now = wq.now; w.pinTs = wq.pinTs; };
}
export function request(w, actor, verb, args = {}) {
  const exit = enter(w, actor);
  // ONE clock per request (§2.1: ts is the authority's admission time). A wall clock read twice in one request could put a
  // rest's digest (computed where the engine stood at the first read) under a later ts, across a tick boundary, and every
  // carrier re-folding the log would then call the authority's own digest wrong.
  const clock = w.now; const t0 = clock(); w.now = () => t0;
  try {
    if (!isIdentity(actor) || RESERVED.has(actor)) refuse("identity", `'${actor}' isn't an identity the authority can stamp`, "identities are a–z, 0–9 and '-', up to 64 (§3.1); system, sim and world are the authority's own");
    const h = Object.hasOwn(VERBS, verb) ? VERBS[verb] : undefined;
    if (h && !w.exists && !["create-world", "help"].includes(verb)) refuse("no-world", `there is no world called '${w.name}' yet`, `create-world {title: '…'} founds it (you become its owner); or pick a world that exists`);
    // §2.4: chain points are signed by the key genesis names (or the latest handoff). An authority holding another key would
    // write lines its own verifier calls forged (a moved dir, a lost or swapped custody file): it refuses instead.
    if (h && w.exists && w.custody()?.sign && w.custody().sequencer() !== w.entries[0]?.body?.sequencer && !READ_ONLY.has(verb))
      refuse("custody", "this server doesn't hold the key that signs this world's log, so it can't write to it", "only this server's operator can fix this, by restoring the world's signing key or handing the world over to this server; asking again won't change it, and reads still work");
    if (h && w.exists && w.state().status !== "ok") refuse("unreadable", `${["unknown-version", "unsupported-feature"].includes(w.state().status) ? `${NEWER_ENGINE}\n` : ""}this world's log can't be read here ('${w.state().status}': ${w.state().status === "unknown-version" ? "it's written in a protocol version this server doesn't read" : w.state().status === "unsupported-feature" ? "it requires a feature this server doesn't implement" : "its first entry isn't a genesis this server can read"}), and the authority won't act on a log it can't read`, "only this server's operator can fix this, by repairing the log or serving it with a server that reads its version; asking again won't change it until then");
    if (!h && Object.hasOwn(REMOVED_VERBS, verb)) refuse("removed", `'${verb}' was removed: ${REMOVED_VERBS[verb].why}`, REMOVED_VERBS[verb].fix);
    if (!h && Object.hasOwn(RESERVED_VERBS, verb)) refuse("reserved", `'${verb}' is a reserved request: ${RESERVED_VERBS[verb].why}`, "help lists every verb");
    if (!h) refuse("unknown-verb", `there is no '${verb}'`, "help lists every verb", { didYouMean: guess(verb, Object.keys(VERBS)) });
    if (w.exists && FEATURE_VERBS.has(verb) && !declaredBefore(featureDecision(w.entries, KNOWN_FEATURES), FEATURE_VERBS.get(verb), w.entries.length))
      { const u = undeclared([FEATURE_VERBS.get(verb)]); refuse("unsupported-feature", u.reason, u.fix, { features: [FEATURE_VERBS.get(verb)], verb }); }
    if (w.exists && verb !== "help" && verb !== "leave" && CTX.operator !== actor && isBanned(w, actor)) refuse("banned", `${said(actor)} is banned from this world`, "the moderator log says so; ask a moderator");
    CTX.seen = askerSees(w, actor); CTX.alias = null;
    w.changedQ = []; w.sayQ = []; w.heldQ = [];
    const own = !CTX.forking;
    if (h && w.exists && own) { CTX.work = { left: Infinity, until: Infinity, k: 0 }; restampEngine(w); settleSim(w); returnDue(w); CTX.work = workOf(w); }
    args = wire(args);
    const minted = h && w.exists && own ? placeholders(w, verb, args) : null; if (minted) args = minted.args;
    if (CTX.seen) CTX.alias = unseenAsMissing(w, verb, args, new Set(Object.values(minted?.ids ?? {})));
    const { throughLock, expect, ...plain } = args;
    if (throughLock !== undefined && typeof throughLock !== "boolean") refuse("shape", `throughLock is true or false, got ${JSON.stringify(throughLock)}`, "send throughLock: true to act through a lock you may remove");
    CTX.through = throughLock === true;
    const bad = validate(verb, plain); if (bad) { const { code, reason, fix, ...rest } = bad; refuse(code, reason, fix, rest); }
    // after the request's own shape (which reads nothing of the world), before anything it names is read (BUILD_VERBS)
    if (w.exists && CTX.seen && changesTheWorld(verb, args))
      refuse("rights", `${verb} changes how the world is made, which needs builder; ${youHold(w.state(), actor)}`, "ask a moderator or an owner for build; help shows your role and permissions", { needs: "build" });
    if (expect !== undefined) expectCheck(w, expect);
    if (verb === "create" && args.place) { const b2 = validate("place", { ...args.place, id: "x" }); if (b2) { const { code, reason, fix, ...rest } = b2; refuse(code, `place: ${reason}`, fix, rest); } }
    if (UP_TO_OBJECT.has(verb) && w.exists && typeof args.id === "string") { const t = objectIn(w.state(), args.id); if (t !== args.id) args = { ...args, id: t }; }   // R1: the object a part belongs to (objects.js)
    const seen = CTX.seen; let r = h(w, actor, args);
    if (seen) r = perceivedReply(r, w.state(), seen);   // the asker's own reply, ok or refused, through the projection (perceive.js)
    if (minted && r && (r.ok || r.dry)) r.ids = minted.ids;
    if (own) drainAll(w);
    if (w.presenceDirty) { w.savePresence(); w.presenceDirty = false; }
    if (r && r.refused && !r.refused.fix) r.refused.fix = verbHelp(verb) ? `help {verb: '${verb}'} shows its arguments with examples` : "help lists every verb";
    if (r && r.refused) noteCode(r.refused.code);
    return unalias(r);
  } catch (e) {
    if (w.presenceDirty) { w.savePresence(); w.presenceDirty = false; }
    if (e instanceof Refusal) { noteCode(e.code); if (!UNCOUNTED_REFUSALS.has(e)) noteRefusal(w, actor, verb, unalias(args), e.code);
      // a lock and who set it are inspection: to a reader without inspect, any lock answers notRun's one line
      if (CTX.seen && e.code === "locked") e = notRun(typeof args?.id === "string" ? args.id : null, verb, "locked");
      const { code, reason, fix, ...rest } = e;
      const r = { ok: false, refused: { code, reason, fix: fix || (Object.hasOwn(VERBSPEC, verb) ? `help {verb: '${verb}'} shows its arguments with examples` : "help lists every verb"), ...pick(rest) } };
      const told = unalias(CTX.seen && w.exists ? perceivedReply(r, w.state(), CTX.seen) : r);
      if (e.real && told?.refused) Object.defineProperty(told.refused, "real", { value: e.real });   // for the authority's records only (refuse.js notRun)
      return told; }
    throw e;
  } finally { exit(); }
}
/** Would these set ops, as one write of `actor`'s, be taken? Everything a write is asked (rights, locks, key ownership, every
 *  value rule) and nothing written, counted or told. A lock the asker may lift passes: they are asked about it when they let go. */
export function wouldTake(w, actor, ops) {
  if (!w.exists || !isIdentity(actor) || RESERVED.has(actor)) return false;
  const exit = enter(w, actor);
  try {
    if (w.state().status !== "ok" || isBanned(w, actor) || !inspects(effective(w.state(), actor))) return false;
    CTX.seen = CTX.alias = null; CTX.through = true;
    admit(w, w.state(), { actor }, ops.map(({ id, comp, value }) => ({ op: "set", id, comp, value })));
    return true;
  } catch (e) { if (e instanceof Refusal) return false; throw e; } finally { exit(); }
}
/** What the asker may name (perceive.js): null when they inspect, or the request isn't one person's (an operator, a
 *  fork); else whether a thing id is one they perceive. Refusals read it (guess, and the checks below): for a
 *  reader without inspect, a thing they can't perceive answers exactly like a thing that isn't there. */
function askerSees(w, actor) { return CTX.forking || CTX.operator === actor ? null : readerSees(w, actor); }
/** askerSees for one person, outside a request (a frame the server pushes them): null when they inspect. */
function readerSees(w, actor) {
  if (!w.exists || inspects(effective(w.state(), actor))) return null;
  // a thing in your own hand stays yours to perceive, so you can still put it down when it is hidden
  return (id) => perceivable(w.state(), id) || w.presence?.holds?.[id]?.by === actor;
}
UP.readerSees = readerSees;
/** A person's inbox messages as the inbox verb tells them (perceivedReply): server/world-log.ts forwardInbox's body-inbox. */
export function inboxSeen(w, actor, messages) { const sees = readerSees(w, actor);
  return sees ? perceivedReply({ ok: true, messages }, w.state(), sees).messages ?? [] : messages; }
/** The verbs that change how the world is made: refused `rights` to a reader without inspect before anything named is read (PROTOCOL §7). */
export const BUILD_VERBS = new Set(["create", "set", "delete", "place", "turn", "publish", "update", "batch", "adopt", "sculpt", "sky", "weather", "upload", "force"]);
/** Does this request need inspect (BUILD_VERBS, a script's dry run), short of the one write without it (withoutBuild)? */
const changesTheWorld = (verb, a) => !isEphemeralVerb(verb) && (BUILD_VERBS.has(verb) || (verb === "scripts" && a?.test !== undefined)) && !withoutBuild(verb, a);
/** The one write a reader without inspect may still make, read as usual: a role on @world (grantRoles; @world is the
 *  room, perceived by all), one at a time (a batch is a build verb: its requests are never read for such a reader).
 *  A pause is a set on a thing: a reader without inspect is refused it with the build verbs. */
const withoutBuild = (verb, a) => (verb === "set" || verb === "delete") && a?.id === "@world" && String(a.component ?? "").startsWith("roles:");
/** Every thing id a request names in an argument the verb spec types as one, and in expect, for a reader without
 *  inspect: each one they can't perceive is swapped, in `args`, for a fresh id that names nothing, so the verb answers
 *  exactly as for a thing that isn't there. The map (fresh → named) is how the answer, guess and the request's own
 *  entry (requestEntry) speak of it again by the name the asker gave (unalias); null when nothing was swapped. Ids this
 *  request mints are skipped. The build verbs don't get here for such a reader (BUILD_VERBS), but for a role on @world. */
function unseenAsMissing(w, verb, args, minted) {
  const st = w.state(), ever = w.everIds?.() ?? new Set(); let alias = null; const as = new Map();
  const swap = (o, k) => { const id = o[k]; if (typeof id !== "string" || !isEntityId(id) || id.startsWith("@") || minted.has(id) || !st.entities[id] || CTX.seen(id)) return;
    let t = as.get(id); if (!t) { do t = mintId(); while (st.entities[t] || ever.has(t)); as.set(id, t); (alias ??= new Map()).set(t, id); }
    o[k] = t; };
  const spec = Object.hasOwn(VERBSPEC, verb) ? VERBSPEC[verb].args ?? {} : {};
  for (const [k, t] of Object.entries(spec)) if (t?.type === "id") swap(args, k);
  if (Array.isArray(args.expect)) for (const x of args.expect) if (x && typeof x === "object") swap(x, "id");
  return alias;
}
/** An answer with every swapped id (unseenAsMissing) spoken by the name the asker gave. */
function unalias(r) {
  if (!CTX.alias || !r || typeof r !== "object") return r;
  let t = JSON.stringify(r); for (const [k, id] of CTX.alias) t = t.replaceAll(k, id); return JSON.parse(t);
}
UP.unalias = unalias;
/** Verbs that act on the object whose part was named (a hit leaf uses, grabs, punts or drives its door). */
const UP_TO_OBJECT = new Set(["use", "grab", "punt", "drive"]);
const UNSEEN_CODES = new Set();
const noteCode = (c) => { if (!isRefusalCode(c)) UNSEEN_CODES.add(String(c)); };
export function unregisteredCodes() { return [...UNSEEN_CODES]; }
let FIXTURE_IDS = false;
export function fixtureIds(on = true) { FIXTURE_IDS = !!on; }
const UNCOUNTED_REFUSALS = new WeakSet();
const REF_KEYS = new Set(["id", "to", "on", "beside", "hang", "against", "near", "from", "target", "copy", "facing", "attach"]);
const REF_LISTS = new Set(["targets", "marks", "ids", "refs"]);
function placeholders(w, verb, args) {
  const creates = verb === "create" ? [[null, args]]
    : verb === "batch" && Array.isArray(args?.requests) ? args.requests.map((o, i) => [i, o && o.verb === "create" && o.args && typeof o.args === "object" ? o.args : null]).filter(([, a]) => a) : [];
  const at = (i) => (i === null ? "" : `batch request ${i}: `);
  const no = (reason, fix) => { try { refuse("shape", reason, fix); } catch (e) { UNCOUNTED_REFUSALS.add(e); throw e; } };
  const keep = FIXTURE_IDS; const ids = {};
  const anyPh = creates.some(([, a]) => isPlaceholder(a.id));
  for (const [i, a] of creates) { if (a.id === undefined || a.id === null) continue;
    if (isPlaceholder(a.id)) { if (a.id in ids) no(`${at(i)}the placeholder '${a.id}' is defined twice in one request`, `each placeholder names one new thing: give the other create its own ('${a.id}-2'), and refer to either by its name elsewhere in the request`); ids[a.id] = null; continue; }
    if (!keep) { const word = String(a.id).replace(/[^A-Za-z0-9_-]+/g, "-").replace(/^[-_]+/, "").slice(0, 40) || "name";
      (anyPh ? no : (r, f) => refuse("shape", r, f))( `${at(i)}a thing's id isn't chosen by the writer: the authority mints it (an id never changes, so it carries no word; what a thing is called is its label)`, `leave id out (the reply's refs name the id it gets), or write '$${word}' as a placeholder: refs to '$${word}' in the same request resolve, and the reply's ids map gives the id it became`); } }
  const st = w.state(); const ever = w.everIds?.() ?? new Set(); const fresh = new Set();
  for (const k of Object.keys(ids)) { let id; do id = mintId(); while (st.entities[id] || ever.has(id) || fresh.has(id)); fresh.add(id); ids[k] = id; }
  const resolveRef = (id) => {
    if (id in ids && isPlaceholder(id)) return ids[id];
    if (isPlaceholder(id)) no(`'${id}' isn't defined in this request`, `a placeholder names a thing a create in the same request makes (create {id: '${id}', …}); a thing already here goes by its id (look lists them)`);
    return id;
  };
  const sub = (v, key) => {
    if (typeof v === "string") { if (v in ids && isPlaceholder(v)) return ids[v];
      if (isPlaceholder(v) && REF_KEYS.has(key)) no(`'${v}' isn't defined in this request`, `a placeholder names a thing a create in the same request makes (create {id: '${v}', …}); a thing already here goes by its id (look lists them)`);
      return v; }
    if (Array.isArray(v)) return v.map((x) => (typeof x === "string" && REF_LISTS.has(key) ? sub(x, "id") : sub(x, key)));
    if (v && typeof v === "object") { const o = {}; for (const [k, x] of Object.entries(v)) o[k] = sub(x, k); return o; }
    return v; };
  const subComp = (comp, val) => {
    const mapped = typeof comp === "string" && val && typeof val === "object" && !Array.isArray(val) && defOf(comp)
      ? mapRefs(comp, val, (id) => resolveRef(id)).value
      : val;
    return sub(mapped, null);
  };
  const subReq = (vVerb, vArgs) => {
    if (!vArgs || typeof vArgs !== "object" || Array.isArray(vArgs)) return sub(vArgs, null);
    if (vVerb === "batch" && Array.isArray(vArgs.requests)) {
      const o = {};
      for (const [k, x] of Object.entries(vArgs)) o[k] = k === "requests"
        ? x.map((r) => {
            if (!r || typeof r !== "object" || Array.isArray(r)) return sub(r, null);
            const ro = {};
            for (const [rk, rv] of Object.entries(r)) ro[rk] = rk === "args" ? subReq(r.verb, rv) : sub(rv, rk);
            return ro;
          })
        : sub(x, k);
      return o;
    }
    if (vVerb === "create" && vArgs.components && typeof vArgs.components === "object" && !Array.isArray(vArgs.components)) {
      const o = {};
      for (const [k, x] of Object.entries(vArgs)) o[k] = k === "components"
        ? Object.fromEntries(Object.entries(x).map(([c, v]) => [c, subComp(c, v)]))
        : sub(x, k);
      return o;
    }
    if (vVerb === "set" && typeof vArgs.component === "string" && "value" in vArgs) {
      const o = {};
      for (const [k, x] of Object.entries(vArgs)) o[k] = k === "value" ? subComp(vArgs.component, x) : sub(x, k);
      return o;
    }
    return sub(vArgs, null);
  };
  const out = subReq(verb, args);
  return Object.keys(ids).length ? { args: out, ids } : null;
}

/** Refusals that don't cost the asker rate (authority.js noteRefusal): about who they are, or the rate itself. */
const UNCOUNTED = new Set(["rate", "identity", "no-world", "custody", "unreadable", "busy", "banned", "muted"]);   // busy: the host's load or the world's moment, never the sender's doing (ruling 1)
const PRESENCE_VERBS = new Set(["move", "drive", "body", "reach", "consent", "inbox", "wait", "leave", "vacate"]);
/** A refused request: answered to the asker, never appended to the log.
 *  A refused write still costs its asker rate: one act in the window writeRateOf reads (gate.js countRefused), as
 *  its log entry did. Reads, dry runs, presence, a body's own grab, a contact punt and the codes in UNCOUNTED never did. */
function noteRefusal(w, actor, verb, args, code) {
  try {
    if (!w.exists || !(Object.hasOwn(VERBS, verb) || /^[a-z][a-z0-9-]{0,31}$/.test(String(verb))) || READ_ONLY.has(verb) || args?.dry === true || !isIdentity(actor) || RESERVED.has(actor)) return;
    if (isEphemeralVerb(verb) || PRESENCE_VERBS.has(verb) || (verb === "grab" && String(args?.id ?? "").startsWith("body:")) || (verb === "punt" && args?.contact === true) || UNCOUNTED.has(code)) return;
    countRefused(w, actor);
  } catch { }
}
const pick = (o) => Object.fromEntries(Object.entries(o).filter(([k]) => !["message", "stack"].includes(k)));
function expectCheck(w, list) {
  if (!Array.isArray(list) || !list.length || list.length > 256) refuse("shape", "expect is a list of {id, component, value?} (1–256 of them)", "e.g. expect: [{id: 'lamp-1', component: 'transform', value: {pos, q, scale}}]");
  const st = w.state();
  for (const x of list) {
    if (!x || typeof x !== "object" || Array.isArray(x) || typeof x.id !== "string" || typeof x.component !== "string" || Object.keys(x).some((k) => !["id", "component", "value"].includes(k)))
      refuse("shape", `expect entries are {id, component, value?}, got ${JSON.stringify(x)?.slice(0, 80)}`, "leave value out to expect the component to be absent");
    const e = st.entities[x.id]; const has = !!e && x.component in e.c; const cur = has ? e.c[x.component] : undefined;
    const same = "value" in x ? has && cur !== REDACTED && jcs(cur) === jcs(x.value) : !has;
    if (same) continue;
    const lt = lastTouch(w, x.id, x.component);
    const why = !e ? `${x.id} is gone` : lt ? `${said(lt.actor)} changed it at ${lt.seq}` : "it isn't what you started from";
    refuse("changed", `${x.id}.${x.component} changed since you started: ${why}`, "look again and redo it (nothing was written); or send it without expect to overwrite what's there",
      { id: x.id, component: x.component, ...(lt ? { by: lt.actor, at: lt.seq } : {}) });
  }
}
const GUESS_MAX = 80;
function guess(s, opts) {
  s = String(s).slice(0, GUESS_MAX);
  // a swapped id is guessed from by the name they gave (unseenAsMissing)
  if (CTX.alias?.has(s)) s = CTX.alias.get(s);
  const d = (a, b) => { let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
    for (let i = 1; i <= a.length; i++) { const row = [i]; for (let j = 1; j <= b.length; j++) row[j] = Math.min(prev[j] + 1, row[j-1] + 1, prev[j-1] + (a[i-1] === b[j-1] ? 0 : 1)); prev = row; } return prev[b.length]; };
  const toks = (x) => String(x).toLowerCase().split(/[-_\s/:]+/).filter(Boolean);
  const share = (o) => { const a = toks(s), b = toks(o); return a.filter((t) => b.some((u) => u.startsWith(t) || t.startsWith(u))).length; };
  return opts.map((o) => [o, d(String(s), o) - 2 * share(o)]).sort((a, b) => a[1] - b[1]).filter(([o, n]) => n <= 3 || share(o) >= Math.max(1, toks(s).length - 1)).slice(0, 3).map(([o]) => o);
}
/** A guess among the things in `st` (@world too, unless `room` is false): for a reader without inspect, only those they
 *  perceive (askerSees), so a thing they can't is never offered and never takes a place in the three. guess itself
 *  guesses among words, and leaves every word in. */
const guessEntity = (s, st, room = true) => guess(s, Object.keys(st.entities).filter((k) => (room || k !== "@world") && (!CTX.seen || CTX.seen(k))));


const VERBS = {
  ...EMBODIED_VERBS,
  ...DRIVE_VERBS,
  ...BODY_VERBS,
  ...FOUNDING_VERBS,
  ...READ_VERBS,
  ...SCHEMA_VERBS,
  ...WRITE_VERBS,
  ...USE_VERBS,
  ...MOD_VERBS,
  ...SAY_VERBS,
  ...SCRIPT_VERBS,
  ...BATCH_VERBS,
  ...PLAY_VERBS,
};
/** Every verb the authority answers (VERBSPEC must have a row for each: scars-check's verb-row check). */
export const VERB_NAMES = Object.freeze(Object.keys(VERBS));
/** Sends one act of a fork's copy (server/world-log.ts copyInto), as create, set and delete requests. It is logged as the verb fork-copy. */
export function forkCopy(w, actor, args) { const prev = CTX.forking; CTX.forking = true; try { return request(w, actor, "fork-copy", args); } finally { CTX.forking = prev; } }
/** A server operator's recorded repair. NARROW: set / delete of @world's access/role components (roles:<id>, access,
 *  default-role, role-defs) and unban; everything else is refused before the authority is entered.
 *  RECORDED: the act is the operator's own, its body carries `operator: true`. Not god mode: shape, value, roles and
 *  last-owner checks still apply. Only the server reaches it (operator-repair message); no request word does. */
export function operatorRepair(w, actor, verb, args = {}) {
  const accessComp = (verb === "set" || verb === "delete") && args && args.id === "@world" && REPAIR_COMP(args.component);
  if (!(accessComp || verb === "unban"))
    return { ok: false, refused: { code: "rights", reason: `an operator's repair covers @world's roles, access, default-role and role-defs (set, delete), and lifting a ban or kick (unban); not ${String(verb).slice(0, 32)}${args?.component !== undefined ? ` ${String(args.component).slice(0, 64)}` : ""}`,
      fix: "anything else goes through the world's own roles: repair a role (set {id: '@world', component: 'roles:<id>', value: {role: 'owner'}}), then act as that person" } };
  CTX.operator = actor; try { return request(w, actor, verb, args); } finally { CTX.operator = false; }
}
Object.assign(UP, { workOf, requestEntry, requestOf, activate, admit, body, boundsOf, changeEntry, changeShape, commit, danglingRefs, dist, enter, guess, guessEntity, gripPoint, historyDiff, holdsRefs, homeScale, isNum, lacks, lastTouch, letGoEdited, lockCheck, mint, nearMiss, needEntity, needWords, refuseSocket, offRefuse, opsTouching, outsideWorld, rateCheck, request, resolve, restampEngine, returnDue, returnHome, returnPlan, sameHome, occupantOf, occupyRights, serverWritten, setOccupant, settleSim, occupantOn, touchedOf, unknownKeys, vec3s, warnings, withoutRefs });
