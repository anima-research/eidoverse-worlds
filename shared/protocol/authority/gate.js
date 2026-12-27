import { DEFAULT_WHO, grabOf } from "../../grab.js";
import { cowState, applyCow, checkIJSON, isEntityId, isComponent, jcs, utf8Len, REDACTED } from "../fold.js";
import { PERSON_ID } from "../ids.js";
import { COMPONENTS, defOf, baseOf, statusOf, canonicalName } from "../component-spec.js";
import * as R from "../roles.js";
const { lockWord } = R;
import { unNegZero } from "../round.js";
import { CTX, UP } from "./ctx.js";
import { Refusal, cantRun, idSaid, refuse, said, unseen } from "./refuse.js";
import { FOLLOW_UP, IMPORTED_ONLY, carryRoots, copiedPrevOf, isE, lockedC, markCopiedPrev, opsQuiet } from "./storage.js";
import { featureOfOp, undeclared, worldDeclares } from "../features.js";
import { ancestors } from "./math.js";
import { socketRules, actionRules } from "./sockets.js";
import { RANK, admits, backward, creatorOf, effective, lastSetterOf, lockStrength, may, muteOf, ownersOf, rankOf, roleOf, wcOf } from "./rights.js";
import { PLOT_CHAT_MUTED_COMPS, entityFitsPlot, plotAllowsComponent, plotConfig, plotOfEntity, plotsOf } from "../../plot.js";
import { descendants } from "./math.js";
import { whoWords } from "../roles.js";
import { installCheck, particlesCheck, pauseOnly, pausedBy, scriptRights, sponsorOf } from "./scripts.js";
import { vacateWhy, vacatesFor } from "./occupants.js";
import { capacityCheck } from "./capacity.js";
import { colliderRules, restCheck, valueCheck, writtenRoles, zoneRules } from "./checks.js";
import { checkRuleRights } from "../../rules.js";
import { checkStateMachineRights } from "../../state-machine.js";
import { isWorldPresetSharedWithOthers, PRESET_KINDS } from "../../presets.js";
const guess = (...a) => UP.guess(...a);
const guessEntity = (...a) => UP.guessEntity(...a);
const occupyRights = (...a) => UP.occupyRights(...a);
const serverWritten = (...a) => UP.serverWritten(...a);

const RELOCATES = new Set(["transform", "parent", "model"]);
const MAX_UTTER_MS = 300_000;
function spokenOf(a, now) {
  if (a.spoken !== true || !Number.isSafeInteger(a.utt) || a.utt < 0) return {};
  return { spoken: true, utt: a.utt, ...(typeof a.t0 === "number" && Number.isFinite(a.t0) ? { t0: Math.round(Math.min(now, Math.max(now - MAX_UTTER_MS, a.t0))) } : {}) };
}
// L7 rate: per actor, over a 10 s window by the authority's clock, in ENTRIES (talk, say, counted apart from building
// acts so neither starves the other's count) and in BYTES (one budget for both). An identity with no account (io.kindOf → "anon") gets less. Refused requests are
// logged inside the same byte budget. A fork's copy isn't counted, neither while it is written (CTX.forking) nor after,
// in the fork's log: it is the server's copy, not the forker's live writing, and the server's fork cap bounds it instead
// (server/config.ts FORK_MAX_BYTES).
// the defaults; a server injects its own policy (io.rate, server/config.ts RATE_POLICY): never process.env here (browsers run this)
export const RATE_DEFAULT = Object.freeze({ n: 600, says: 20, ms: 10000, bytes: 2048 * 1024, anonBytes: 32 * 1024 });
const SAY_MAX = 8192;
const bytesOf = (e) => e.bytes ?? utf8Len(JSON.stringify(e));
class Admitted { constructor(who, ops, after, notes = [], vacate = [], cascade = []) { this.who = who; this.ops = ops; this.after = after; this.notes = notes; this.vacate = vacate; this.cascade = cascade; Object.freeze(this); } }
const rated = (cap) => !cap || cap.kind === "reaction" || cap.kind === "handle" || cap.kind === "caption";
function rateCheck(w, actor, kind = "act", extra = 0) {
  if (w.leaving === actor || CTX.forking) return;
  const RATE = w.rate ?? RATE_DEFAULT, r = writeRateOf(w, actor, RATE.ms); const cap = w.kindOf?.(actor) === "anon" ? RATE.anonBytes : RATE.bytes;
  if (kind === "say" ? r.says >= RATE.says : r.acts >= RATE.n) refuse("rate", `${said(actor)} has made ${kind === "say" ? r.says : r.acts} ${kind === "say" ? "says" : "entries"} in ${RATE.ms / 1000} s`, kind === "say" ? "slow down" : `wait until the oldest of them is ${RATE.ms / 1000} s old (a batch is refused until then too); after that a batch {requests} counts as one`);
  if (r.bytes + extra > cap) refuse("rate", `${said(actor)} has written ${Math.round(r.bytes / 1024)} KiB in ${RATE.ms / 1000} s${extra ? `, and this would make it ${Math.round((r.bytes + extra) / 1024)} KiB` : ""} (at most ${cap / 1024} KiB)`, "slow down; keep values small (a script's source or an effect goes through upload {text|effect})");
}
const forkCopyAct = (e) => e?.kind === "request" && e.verb === "fork-copy";
const copiedByFork = (w, e) => forkCopyAct(e) || (e.kind === "change" && forkCopyAct(w.entries[e.cause]));
function writeRateOf(w, actor, ms) {
  const now = w.now(); let acts = 0, says = 0, bytes = 0;
  for (let i = w.entries.length - 1; i >= 0; i--) { const e = w.entries[i];
    if (isE(e) && Number.isInteger(e.ts) && now - e.ts > ms) break;
    if (!isE(e) || e.actor !== actor || copiedByFork(w, e)) continue;
    if (e.kind === "request") acts++; else if (e.kind === "say") says++;
    bytes += bytesOf(e); }
  const refused = refusedIn(w, actor, now, ms);
  return { acts: acts + refused, says, bytes: bytes + refused * REFUSED_BYTES };
}
/** Refused writes cost their asker rate as their log entries did, but nothing is logged (authority.js noteRefusal): their
 *  times are kept in memory, per world and asker, as long as the window. A restart forgets them, as it does every window.
 *  A refusal past the limit isn't counted (it would have found no room in the log either). */
const REFUSED_BYTES = 256;
function refusedIn(w, actor, now, ms) {
  const ts = w.refusedAt?.get(actor); if (!ts) return 0;
  while (ts.length && now - ts[0] > ms) ts.shift();
  if (!ts.length) w.refusedAt.delete(actor);
  return ts.length;
}
function countRefused(w, actor) {
  if (w.leaving === actor || CTX.forking) return;
  const RATE = w.rate ?? RATE_DEFAULT, r = writeRateOf(w, actor, RATE.ms), cap = w.kindOf?.(actor) === "anon" ? RATE.anonBytes : RATE.bytes;
  if (r.acts >= RATE.n || r.bytes + REFUSED_BYTES > cap) return;
  const m = (w.refusedAt ??= new Map()); let ts = m.get(actor); if (!ts) m.set(actor, ts = []);
  ts.push(w.now());
}
export const REPAIR_COMP = (c) => c === "access" || c === "default-role" || c === "role-defs" || (typeof c === "string" && c.startsWith("roles:"));
const operatorRepairs = (who, op) => !!CTX.operator && CTX.operator === who.actor && !who.cap && op.id === "@world" && REPAIR_COMP(op.comp) && (op.op === "set" || op.op === "delete");
/** To a reader without inspect, a handler's writes that admit refuses answer one line, whatever refused them: the reason
 *  (a rule a reset would break, a lock, a thing in flight, its author's rights) tells what the handler writes and what it
 *  meets, which is how the world is made. A rate refusal is about the reader, and goes as it is. */
function admit(w, st, who, ops) {
  if (who.cap?.kind !== "reaction" || !CTX.seen) return admitAll(w, st, who, ops);
  try { return admitAll(w, st, who, ops); }
  catch (e) { if (!(e instanceof Refusal) || e.code === "rate") throw e;
    cantRun(who.cap.ids[0], who.cap.action); }
}
function admitAll(w, st, who, ops) {
  const { actor, cap } = who;
  if (rated(cap)) rateCheck(w, actor);
  if (!ops.length) refuse("nothing", "that changes nothing", "");
  const role = roleOf(st, actor);
  const keysMade = new Set();
  const sf = st.entities["@world"]?.c["physics-engine"] && !(cap && ["rest", "system"].includes(cap.kind)) && !ops.some((o) => o.id === "@world" && o.comp === "physics-engine") ? w.sim() : null;
  const inFlight = (id) => !!(sf?.launched[id] && sf.sim?.bodies[id] && !sf.sim.bodies[id].resting);
  let s = cowState(st); const norm = []; const made = new Set();
  const prevOf = new Map();
  const fuOps = new Set();
  const plannedParent = new Map();
  for (const raw of ops) {
    if (raw.op === "set" && raw.comp === "parent" && raw.value && typeof raw.value === "object" && typeof raw.value.to === "string") {
      plannedParent.set(raw.id, raw.value.to);
    }
  }
  const plannedPlotOf = (state, id) => {
    const direct = plotOfEntity(state, id);
    if (direct) return direct;
    let p = plannedParent.get(id), n = 0;
    while (p && n++ < 33) {
      if (state.entities[p]?.c?.plot && typeof state.entities[p].c.plot === "object") return p;
      p = state.entities[p]?.c?.parent?.to ?? plannedParent.get(p);
    }
    return null;
  };
  ops.forEach((raw, i) => {
    const { op: word, ...rest } = raw; const op = { op: word, ...shapeOneOrRefuse(word, rest, i) };
    const fu = raw[FOLLOW_UP] === true; if (fu) fuOps.add(op);
    if (op.op === "set") markCopiedPrev(op, copiedPrevOf(raw) ?? st.entities[op.id]?.c?.[op.comp]);
    if ("value" in op) op.value = unNegZero(op.value);
    if (op.op === "set" && "value" in op) op.value = writtenRoles(op.id, op.comp, op.value);
    if (!CTX.forking && op.op === "set" && op.comp === "parent" && op.value && typeof op.value === "object" && !Array.isArray(op.value) && "order" in op.value) { const { order: _o, ...rest } = op.value; op.value = rest; }
    // a handler's write to a thing its user can't perceive names it as refuse.js idSaid does
    const at = unseen(op.id) ? `something${op.comp !== undefined ? "'s " + op.comp : ""}` : `${op.id}${op.comp !== undefined ? "." + op.comp : ""}`;
    if ("value" in op) { try { checkIJSON(op.value); } catch (x) { refuse("shape", `${at}: the value isn't I-JSON (${x.code} ${x.detail})`, "finite numbers, integers within 2^53, no -0"); }
      const vb = utf8Len(jcs(op.value)); if (vb > 65536) refuse("too-big", `${at} is ${vb} bytes; the authority keeps values to 64 KiB (65,536 bytes) at most`, "keep values small; a script's source or an effect goes through upload {text|effect}"); }
    const e = s.entities[op.id];
    if (word === "create") { if (e) refuse("exists", `'${op.id}' already exists`, "choose another id, or leave id out and the authority mints one");
      if (PERSON_ID.test(op.id)) refuse("shape", `'${op.id}' is shaped like a person's identity (u- + 20 or 24 characters): a thing can't wear one, or a reference to it could mean either`, "choose another id, or leave id out and the authority mints one");
      if ((w.everIds().has(op.id) && !who.restores?.has(op.id)) || made.has(op.id)) refuse("reused", `'${op.id}' existed before in this world; an id is never reused`, "choose another id, or leave id out and the authority mints a fresh one"); }
    else if (!e) refuse("not-found", `no thing called '${op.id}'`, "look lists what's here", { didYouMean: guessEntity(op.id, s) });
    else if (op.op === "delete" && op.comp === undefined && op.id === "@world") refuse("world", "@world can't be deleted", "§2: delete or change its components instead (owners only)");
    else if (op.op === "delete" && op.comp !== undefined && !(op.comp in e.c)) refuse("not-found", `${op.id} has no ${op.comp}`, `it has: ${Object.keys(e.c).join(", ")}`);
    else if (op.op === "set" && !("value" in op)) refuse("shape", `set ${at} needs a value`, "");
    if (op.op === "set" && statusOf(op.comp) === "reserved" && !CTX.forking) { const b = canonicalName(baseOf(op.comp));
      refuse("reserved", `${at}: '${b}' is a reserved name: it is held for a shape that isn't settled yet, and nothing may write it`, COMPONENTS[b].instead ?? `schema {component: '${b}'} says what it is held for`, { status: "reserved" }); }
    const pause = op.op === "set" && op.comp.startsWith("script:") && pauseOnly(op.value, s.entities[op.id]?.c[op.comp]);
    if (!fu && !operatorRepairs(who, op)) { rights(w, st, s, who, role, op, at, made, pause, plannedPlotOf);
      keyRights(w, st, s, who, op, at, keysMade, pause);
      seniority(w, st, who, op); }
    if (op.op === "delete" && op.comp === undefined && e) for (const c of Object.keys(e.c)) keyRights(w, st, s, who, { op: "delete", id: op.id, comp: c }, `${op.id}.${c}`, keysMade);
    if (op.id === "@world" && op.comp?.startsWith("schemas:") && e && op.comp in e.c && !(op.op === "set" && jcs(op.value) === jcs(e.c[op.comp])))
      refuse("schema-fixed", `@world.${op.comp} is set; a schema never changes (§4: a name never changes meaning)`, "a new meaning is a new name");
    if (inFlight(op.id) && !fu) refuse("in-flight", `${op.id} is in flight: the engine has it until it comes to rest`, "wait (or catch it: grab {id}); no write may touch a launched thing before its rest");
    if (op.id === "@world" && op.comp === "lock" && op.op === "set") refuse("world", "@world can't be locked", "§7: lock the things in it instead");
    if (!fu) lockLevelCheck(w, st, s, who, op, at);
    if (op.op === "create") made.add(op.id);
    else if (!fu && !made.has(op.id) && !["rest", "system"].includes(cap?.kind) && !(op.comp === "lock" && lockedC(s.entities[op.id]?.c))
      && (cap?.kind !== "reaction" || op.comp === undefined || RELOCATES.has(op.comp))) {
      const held = cap?.kind === "handle" && cap.ids.includes(op.id);
      const own = lockedC(s.entities[op.id]?.c) ? op.id : null; const anc = held ? null : ancestors(st, op.id).find((k) => lockedC(st.entities[k]?.c));
      const k = own ?? anc;
      if (k) lockCheck(w, st, who, role, k, op, at); }
    if (op.op === "set" && op.comp.startsWith("script:")) prevOf.set(op, s.entities[op.id]?.c[op.comp]);
    applyCow(s, [op]); norm.push(op);
  });
  occupyRights(w, st, s, who, role, norm.filter((o) => !fuOps.has(o)), made);
  const vacate = CTX.forking ? [] : vacatesFor(w, st, who, norm);
  capacityCheck(w, st, s, who, norm);
  for (const op of norm) if (op.op === "set") valueCheck(s, op, { carry: CTX.forking, now: w.now(), prev: copiedPrevOf(op) ?? null });
  { const bad = socketRules(s, new Set(norm.map((o) => o.id)), st); if (bad) { const { code, reason, fix, ...rest } = bad; refuse(code, reason, fix, rest); } }
  if (!CTX.forking) { const bad = actionRules(s, new Set(norm.map((o) => o.id))); if (bad) { const { code, reason, fix, ...rest } = bad; refuse(code, reason, fix, rest); } }
  if (!CTX.forking) { const bad = zoneRules(s, new Set(norm.map((o) => o.id))); if (bad) refuse(bad.code, bad.reason, bad.fix); }
  if (!CTX.forking) { const bad = colliderRules(s, new Set(norm.map((o) => o.id))); if (bad) refuse(bad.code, bad.reason, bad.fix); }
  if (!CTX.forking && !cap) plotSandboxCheck(w, st, s, actor, norm, made);
  rolesCheck(st, s, norm);
  for (const op of norm) if (op.op === "set" && op.comp.startsWith("script:") && !pauseOnly(op.value, prevOf.get(op))) installCheck(w, st, s, who, op);
  if (!CTX.forking) {
    const ruleAuthor = cap?.kind === "script" ? cap.sponsor : cap?.kind === "reaction" ? cap.author : actor;
    for (const op of norm) {
      if (op.op === "set" && baseOf(op.comp) === "rule") {
        const bad = checkRuleRights(w, s, op.id, op.comp, op.value, ruleAuthor);
        if (bad) refuse(bad.code, bad.reason, bad.fix);
      }
      if (op.op === "set" && baseOf(op.comp) === "state-machine") {
        const bad = checkStateMachineRights(w, s, op.id, op.comp, op.value, ruleAuthor);
        if (bad) refuse(bad.code, bad.reason, bad.fix);
      }
    }
  }
  if (!CTX.forking) for (const op of norm) if (op.op === "set") particlesCheck(w, op);
  if (cap?.kind === "script") for (const id of cap.made ?? []) if (s.entities[id] && !cap.ids.some((r) => r === id || ancestors(s, id).includes(r)))
    refuse("scope", `${cap.key} may create only inside its subtree; ${id} isn't under ${cap.ids[0]}`, "give it parent {to: <an entity in the scope>} in the same batch");
  if (ownersOf(st).length && !ownersOf(s).length && s.entities["@world"]?.c?.["keep-owner"] !== false) refuse("last-owner", "that would leave this world with no owner", "§7: add the new owner's role first (set {id: '@world', component: 'roles:<them>', value: {role: 'owner'}}), then change yours");
  if (cap?.kind === "rest") restCheck(w, cap, s);
  { const uses = [...new Set(norm.map(featureOfOp).filter(Boolean))];   // a feature's field is used only once the world declares it
    const missing = uses.filter((f) => !worldDeclares(w, f));
    if (missing.length) { const u = undeclared(missing); refuse("unsupported-feature", u.reason, u.fix, { features: missing }); } }
  carryRoots(st, s, norm);
  return new Admitted(who, norm, s, vacate.map((u) => ({ who: u.who, vacated: true, socket: u.socket, why: vacateWhy(u, idSaid) })), vacate,
    norm.flatMap((o, i) => (fuOps.has(o) ? [i] : [])));
}
function lockCheck(w, st, who, role, k, op, at) {
  const strength = lockStrength(w, st, k);
  const below = !who.cap && rankOf(st, who.actor) < strength;
  const miss = who.cap ? null : lacks(w, st, who.actor, { op: "delete", id: k, comp: "lock" });
  const mayUnlock = !who.cap && !miss && !below;
  if (CTX.through && mayUnlock) return;
  const by = lastSetterOf(w, k, "lock"); const whose = by && !by.deleted ? ` (locked by ${said(by.by)} at ${by.seq})` : "";
  const what = k === op.id ? `${op.id} is locked${whose}, so ${at} can't change` : `${op.id} is attached to ${k}, which is locked${whose}, so ${at} can't change`;
  const fix = CTX.through && who.cap ? `only your own edits can go through a lock, not a handler, a held thing or a script acting for you. To lift the lock, ask someone who may unlock it; the request: delete {id: '${k}', component: 'lock'}`
    : below ? `this lock can be lifted by ${lockWord(strength, wcOf(st))}, and you hold ${R.roleWords(wcOf(st), role)}. To unlock it, ask someone at that rank or above who may edit the thing; the request: delete {id: '${k}', component: 'lock'}`
    : mayUnlock ? `send the same request with throughLock: true, or unlock it first: delete {id: '${k}', component: 'lock'}. A lock stops accidents; history shows who lifted it`
    : who.cap ? `this request can't act through the lock. To lift the lock, ask someone who may unlock it; the request: delete {id: '${k}', component: 'lock'}`
    : `you hold ${R.roleWords(wcOf(st), role)}, and unlocking this needs ${miss === "build" ? "the build permission" : needWords(miss)} here; the request: delete {id: '${k}', component: 'lock'}`;
  refuse("locked", what, fix, { lock: k, rank: strength, ...(by && !by.deleted ? { by: by.by } : {}), mayLift: mayUnlock });
}
function lockLevelCheck(w, st, s, who, op, at) {
  if (op.comp !== "lock" || op.id === "@world") return;
  const { actor, cap } = who; if (cap && cap.kind !== "reaction" && cap.kind !== "script") return;
  const holder = cap?.kind === "reaction" ? cap.author : cap?.kind === "script" ? cap.sponsor : actor;
  const cur = st.entities[op.id]?.c.lock;
  if (cur !== undefined && cur !== REDACTED && rankOf(st, holder) < lockStrength(w, st, op.id)) {
    const by = lastSetterOf(w, op.id, "lock"); const strength = lockStrength(w, st, op.id);
    refuse("rank", `${op.id} is locked${by && !by.deleted ? ` by ${said(by.by)}` : ""}: ${lockWord(strength, wcOf(st))} may ${op.op === "delete" ? "unlock" : "change"} it`,
      `ask ${by && !by.deleted ? said(by.by) : "an owner"}`, { lock: op.id, rank: strength, needs: "rank" }); }
}
function shapeOneOrRefuse(verb, op, i) {
  if (!["create", "set", "delete"].includes(verb)) refuse("shape", `op ${i}: '${verb}' isn't a state operation`, "create, set and delete (batches are flat)");
  if (!isEntityId(op.id)) refuse("shape", `'${op.id}' isn't an entity id`, "§3.1: a–z, 0–9 and '-', up to 64, or @world", { didYouMean: guess(String(op.id), []) });
  if ((verb === "set" || op.comp !== undefined) && !isComponent(op.comp)) refuse("shape", `'${op.comp}' isn't a component name`, "§3.1: [a-z][a-z0-9-]*, optionally <domain>/ first, @<n> version and :<key> after (ASCII only)", { didYouMean: guess(String(op.comp), Object.keys(COMPONENTS)) });
  const out = { id: op.id }; if (op.comp !== undefined) out.comp = op.comp; if (verb === "set" && "value" in op) out.value = op.value;
  return out;
}
const WORLD_LOOK = new Set(["about", "sky", "environment", "ground", "terrain-grid", "grass", "water", "bounds", "spawn", "render-layers"]);
const WORLD_PRESETS = new Set(PRESET_KINDS);
const GROUND = new Set(["terrain", "terrain-feature", "terrain-tile"]);
const needOf = (op) => {
  if (op.id !== "@world") return "thing";
  const base = String(op.comp ?? "").split(":")[0];
  if (WORLD_PRESETS.has(base)) return "preset";
  if (base === "blueprints" || GROUND.has(base)) return "build";
  if (base === "assets") return "generate";
  if (WORLD_LOOK.has(base) || base === "terrain-paint") return "editWorld";
  if (base === "roles") return "grant";
  return "owner";
};
/** What `holder` lacks to make this op, or null if they may: "owner", or the permission name. `made` = ids this write
 *  creates. A capability's holder (a handler's author, a script's sponsor) is judged by the same rule; for them a
 *  roles:* write needs owner (a script never grants). */
function lacks(w, st, holder, op, made, { viaCap = false } = {}) {
  if (roleOf(st, holder) === "owner") return null;
  const n = needOf(op); const eff = effective(st, holder);
  if (n === "preset") {
    if (!eff.can.build) return "build";
    const present = op.comp in (st.entities["@world"]?.c ?? {});
    if (!present && op.op === "set") return null;
    if (eff.can.editOthers || eff.can.editWorld) return null;
    if (isWorldPresetSharedWithOthers(w, st, op.comp, holder, creatorOf)) return "editOthers";
    return null;
  }
  if (n === "owner" || (n === "grant" && viaCap)) return "owner";
  if (n === "grant") return eff.can.grantRoles ? null : "grantRoles";
  if (n !== "thing") return eff.can[n] ? null : n;
  if (!eff.can.build) return "build";
  if (eff.can.editOthers || op.op === "create" || made?.has(op.id)) return null;
  const c = creatorOf(w, op.id); return c && c.rights === holder ? null : "editOthers";
}
const needWords = (n) => (n === "owner" ? "owner" : n === "build" ? "builder" : n === "grantRoles" ? "owner or grantRoles" : `the ${n} permission`);
function rights(w, st, s, who, role, op, at, made, pause, plannedPlotOf = null) {
  const { actor, cap } = who;
  // Only world owners may create, edit, or delete a `plot` component or delete an entity carrying `plot` (spec §5.8).
  if (!CTX.forking && !["rest", "system"].includes(cap?.kind)) {
    const holder = cap?.kind === "reaction" ? cap.author : cap?.kind === "script" ? cap.sponsor : actor;
    const touchesPlotComp = op.comp === "plot";
    const deletesPlotEntity = op.op === "delete" && op.comp === undefined && !!st.entities[op.id]?.c?.plot;
    if ((touchesPlotComp || deletesPlotEntity) && roleOf(st, holder) !== "owner") {
      refuse("rights", `only a world owner may ${op.op === "delete" ? "delete" : "create or edit"} a plot (${at}); you hold ${R.roleWords(wcOf(st), role)}`, "ask the world's owner", { needs: "owner" });
    }
  }
  if (!cap && op.op === "set" && !R.isOwner(role) && IMPORTED_ONLY(op.comp)) refuse("imported", `${at} is an imported world's record, carried as it was; it isn't written by hand`, "what it meant lives elsewhere now: lock for a guard, the moderator log for bans (ban/unban), script:<name> for a behaviour");
  if (op.op === "set" && cap && ["reaction", "script"].includes(cap.kind) && defOf(op.comp)?.writtenBy === "server") serverWritten(at);
  if (!cap && op.comp === "captions" && op.op === "set" && !R.isOwner(role)) refuse("caption-only", `${at} is written by the caption request, one line at a time`, "caption {id, session, n, t0, t1, text, speaker?, title?} (or {id, session, end: true}); who may is the screen's captioners {ids}");
  if (cap?.kind === "caption") { if (!cap.ids.includes(op.id) || op.comp !== "captions") refuse("rights", `a caption writes only ${cap.ids.join(", ")}'s captions`, "");
    const ids = st.entities[op.id]?.c.captioners?.ids;
    if (!(Array.isArray(ids) && ids.includes(actor)) && lacks(w, st, actor, op, made)) refuse("rights", `${said(actor)} isn't one of ${op.id}'s captioners`, `whoever may edit ${op.id} names its captioners: set {id: '${op.id}', component: 'captioners', value: {ids: [<identity>]}}`);
    return; }
  if (!cap) {
    if (pause && may(st, actor, "pauseScripts")) return;
    const n = lacks(w, st, actor, op, made); if (!n) { if (needOf(op) === "grant") grantCheck(w, st, s, actor, op, at); return; }
    // Guest plot sandbox gate (spec §5.8): non-builders admitted by plot.who may create/edit their own entities inside a plot.
    if (n === "build" && op.id !== "@world") {
      const plotId = plannedPlotOf ? (plannedPlotOf(s, op.id) ?? plannedPlotOf(st, op.id)) : (plotOfEntity(s, op.id) ?? plotOfEntity(st, op.id));
      if (plotId && op.id !== plotId) {
        const plotDef = plotConfig(st.entities[plotId]?.c?.plot);
        if (!admits(st, actor, plotDef.who)) {
          refuse("rights", `plot '${plotId}' only allows ${whoWords(plotDef.who)} to build; you hold ${R.roleWords(wcOf(st), role)}`, "ask the world's owner", { needs: "build" });
        }
        if (op.op === "create" || made.has(op.id)) return;
        const c = creatorOf(w, op.id);
        if (c && c.rights === actor) return;
        refuse("rights", `${op.id} inside plot '${plotId}' was made by ${c?.rights ? said(c.rights) : "someone else"}; you may only edit or delete your own things here`, "edit your own things inside the plot, or ask an owner", { needs: "editOthers" });
      }
      if (!plotId && op.op === "create") {
        const openPlot = plotsOf(st).find((p) => admits(st, actor, p.plot.who));
        if (openPlot) {
          refuse("outside-plot", `that position lies outside every guest plot you can build in (nearest plot: '${openPlot.id}')`, `create inside plot '${openPlot.id}'s zone`);
        }
      }
    }
    refuse("rights", `changing ${at} needs ${needWords(n)}; you hold ${R.roleWords(wcOf(st), role)}`, n === "owner" ? "ask the world's owner; help shows your role and permissions; say {text, to: <owner>} reaches them" : `ask a moderator or an owner for ${n}; help shows your role and permissions`, { needs: n });
  }
  if (cap.kind === "script") {
    if (op.id === "@world" && (op.comp === "access" || op.comp === "default-role")) refuse("rights", `a script can't change ${at}: who may come into a world is changed by its owners directly`, "change it yourself: set {id: '@world', component: '" + op.comp + "', value}");
    if (op.id === "@world" && op.comp?.startsWith("roles:") && ((op.op === "set" && op.value?.until !== undefined) || st.entities["@world"]?.c?.access?.join === "listed"))
      refuse("rights", `a script can't ${op.value?.until !== undefined ? "time a grant" : "grant in a world that admits only people listed"} (${at})`, "who may come into a world is changed by its owners directly");
    return scriptRights(w, st, cap, op, at, made);
  }
  if (!cap.ids.includes(op.id) || !cap.comps.includes(op.comp)) refuse("rights", `${cap.kind === "reaction" ? `the '${cap.action}' handler` : cap.kind} may change only ${cap.comps.join("/")} of ${cap.ids.map(idSaid).join(", ")}, not ${op.op} ${at}`, "a capability is scoped to what it names");
  if (cap.kind === "reaction" && lacks(w, st, cap.author, op, made, { viaCap: true })) refuse("rights", `'${cap.action}' was set up by ${said(cap.author)}, who can't change ${at} any more`, "ask someone with the rights to set the reactions again");
  if (cap.kind === "handle" && cap.via === "punt") { const ph = st.entities[op.id]?.c.physics; const n = ph?.who ?? DEFAULT_WHO;
    if (ph?.kind !== "dynamic") refuse("not-dynamic", `${op.id} isn't something you can punt`, "");
    if (!admits(st, actor, n)) refuse("rights", `only ${whoWords(n)} may punt ${op.id}; you hold ${R.roleWords(wcOf(st), role)}`, "ask the owner to set physics.who"); }
  else if (cap.kind === "handle") { const g = grabOf(st.entities[op.id]?.c);
    if (!g) refuse("not-grabbable", `${op.id} isn't something you can carry`, "");
    if (!admits(st, actor, g.who)) refuse("rights", `only ${whoWords(g.who)} may move ${op.id} by hand; you hold ${R.roleWords(wcOf(st), role)}`, `ask the owner to set ${g.source}.who`); }
  if (cap.kind === "founding") { const g = w.entries[0], k = w.custody()?.operator?.();
    if (!k || !g.body.owners?.some((t) => t.includes(k)) || w.entries.some((e) => isE(e) && e.kind === "change")) refuse("rights", "founding writes happen once, in a world this server founded", ""); }
}
const isKeyed = (comp) => typeof comp === "string" && comp.includes(":");
export const keyKind = (comp) => COMPONENTS[comp.slice(0, comp.indexOf(":"))]?.key ?? "instance";
function ownerSince(w, st, x) {
  if (roleOf(st, x, false) !== "owner") return Infinity;
  const comp = `roles:${x}`; let since = -1;
  for (const i of backward(w, "@world")) { const e = w.entries[i]; if (!isE(e) || e.kind !== "change") continue;
    const ops = opsQuiet(e);
    for (let k = ops.length - 1; k >= 0; k--) { const o = ops[k]; if (o.id !== "@world" || (o.comp !== undefined && o.comp !== comp)) continue;
      if (o.op === "set" && o.comp === comp && R.isOwner(o.value)) since = i; else return since; } }
  return since;
}
/** The most senior owner here (whose current unbroken run as owner started first; the founder unless they left it), or null. */
export function seniorOwnerOf(w) { const st = w.state(); let best = null, at = Infinity;
  for (const k of ownersOf(st)) { const x = k.slice(6), t = ownerSince(w, st, x); if (t < at) { at = t; best = x; } } return best; }
function seniority(w, st, who, op) {
  if (op.id !== "@world" || !op.comp?.startsWith("roles:")) return;
  const cap = who.cap; if (cap && cap.kind !== "reaction" && cap.kind !== "script") return;
  const holder = cap?.kind === "reaction" ? cap.author : cap?.kind === "script" ? cap.sponsor : who.actor;
  const target = op.comp.slice(6);
  if (target === holder || roleOf(st, target, false) !== "owner") return;
  if (ownerSince(w, st, target) <= ownerSince(w, st, holder))
    refuse("rights", `${said(target)} has been an owner here longer than you; an owner can't demote one more senior`, "ask them; an owner can only change the roles of owners made after them");
}
function grantCheck(w, st, s, actor, op, at) {
  if (roleOf(st, actor) === "owner") return;
  const me = effective(st, actor); const target = op.comp.slice(6); const anon = CTX.isAnon(target);
  if (target === actor) refuse("rights", "you can't change your own role", "ask someone ranked above you");
  const before = roleOf(st, target, anon);
  if (rankOf(st, target, anon) >= me.rank) refuse("rank", `${said(target)} holds ${R.roleWords(wcOf(st), before)}, not ranked below yours (${R.roleWords(wcOf(st), me.role)}); you can only change the roles of participants below you`, "ask someone ranked above them", { needs: "rank" });
  const wc1 = { ...(wcOf(s) ?? {}) }; if (op.op === "delete") delete wc1[op.comp]; else wc1[op.comp] = op.value;
  const after = R.roleIdOf(wc1, target, { anon, owners: true }); const def = R.roleDef(wc1, after);
  if ((def?.rank ?? R.BELOW) >= me.rank) refuse("rank", `${R.roleWords(wc1, after)} stands at or above yours (${R.roleWords(wcOf(st), me.role)}); you can only give roles ranked below yours`, "ask an owner", { needs: "rank" });
  const give = R.effectiveOf(wc1, target, { anon, owners: true }).permissions;
  const missing = give.find((k) => !me.can[k]);
  if (missing) refuse("rights", `giving ${missing} needs you to hold ${missing} yourself; you don't`, "you can only give permissions you hold (ask an owner)", { needs: missing });
}
function keyRights(w, st, s, who, op, at, keysMade, pause = false) {
  if (!isKeyed(op.comp) || op.op === "create") return;
  if (keyKind(op.comp) === "partition") return;
  const key = `${op.id}\u0000${op.comp}`;
  const present = s.entities[op.id] && op.comp in s.entities[op.id].c;
  if (!present) { if (op.op === "set") keysMade.add(key); return; }
  if (keysMade.has(key)) return;
  const { actor, cap } = who; if (cap && cap.kind !== "reaction" && cap.kind !== "script") return;
  const holder = cap?.kind === "reaction" ? cap.author : cap?.kind === "script" ? cap.sponsor : actor;
  if (!cap && op.comp.startsWith("roles:")) return;
  if (pause && op.value?.paused !== true && s.entities[op.id]?.c[op.comp]?.paused === true) {
    const pb = pausedBy(w, op.id, op.comp);
    if (pb && pb.by !== holder && rankOf(st, holder) < rankOf(st, pb.by))
      refuse("rank", `${op.id}.${op.comp} was paused by ${said(pb.by)} (${R.roleWords(wcOf(st), roleOf(st, pb.by))}), who ranks above you; only they, or someone at their rank or above, may resume it`, `ask ${said(pb.by)} or an owner`, { pausedBy: pb.by }); }
  if (roleOf(st, holder) === "owner") return;
  const c = creatorOf(w, op.id, op.comp);
  if (c && c.rights === holder) return;
  if (pause && !cap && may(st, holder, "pauseScripts")) { const sp = sponsorOf(w, op.id, op.comp);
    if (sp && rankOf(st, sp.sponsor) < rankOf(st, holder)) return;
    refuse("rank", `${op.id}.${op.comp}'s sponsor ${sp ? said(sp.sponsor) : "(nobody)"} doesn't rank below you; pauseScripts reaches scripts whose sponsor ranks below you`, "ask someone ranked above them", { needs: "rank" }); }
  refuse("rights", `${at} is ${c?.rights ? said(c.rights) : "nobody's on record"}'s${c ? ` (made at ${c.seq})` : ""}; only its creator or an owner may ${op.op === "delete" ? "delete" : "change"} it`,
    op.comp.startsWith("blueprints:") ? "publish your own version: it gets its own key" : `make your own instance (${op.comp.split(":")[0]}:<another key>), or ask ${c?.rights ? said(c.rights) : "an owner"}`);
}
function rolesCheck(st, s, ops) {
  if (!ops.some((o) => o.id === "@world" && o.comp === "role-defs")) return;
  const wc0 = st.entities["@world"]?.c ?? {}, wc1 = s.entities["@world"]?.c ?? {};
  const held = (rid) => Object.keys(wc1).filter((k) => k.startsWith("roles:") && wc1[k]?.role === rid).length + (wc1["default-role"]?.role === rid || wc1["default-role"]?.guests === rid ? 1 : 0);
  const v = wc1["role-defs"] === undefined ? {} : wc1["role-defs"];
  const bad = R.checkRoleDefs(v, R.defsOf(wc0), held);
  if (bad) refuse(bad.code, `@world.role-defs: ${bad.reason}`, bad.fix, bad.didYouMean ? { didYouMean: bad.didYouMean } : undefined);
}
function plotSandboxCheck(w, st, s, actor, norm, made) {
  if (effective(st, actor)?.can?.build) return;
  const mutedChat = !!muteOf(w, actor, "chat");
  const plotsTouched = new Set();
  const checkedFit = new Set();
  for (const op of norm) {
    if (op.id === "@world") continue;
    const beforePlot = plotOfEntity(st, op.id);
    const afterPlot = s.entities[op.id] ? plotOfEntity(s, op.id) : null;
    if (beforePlot && s.entities[op.id] && afterPlot !== beforePlot) {
      refuse("outside-plot", `${op.id} cannot be moved outside plot '${beforePlot}'`, "keep your entity parented inside its plot");
    }
    const plotId = afterPlot ?? beforePlot;
    if (!plotId || !s.entities[op.id]) continue;
    plotsTouched.add(plotId);
    const plotDef = st.entities[plotId]?.c?.plot ?? s.entities[plotId]?.c?.plot;
    if (op.op === "set") {
      if (mutedChat && PLOT_CHAT_MUTED_COMPS.has(op.comp)) {
        refuse("muted", `${said(actor)} is chat-muted and may not write ${op.comp} inside plot '${plotId}'`, "wait for the mute to expire or ask a moderator");
      }
      const badComp = plotAllowsComponent(plotDef, op.comp, op.value);
      if (badComp) refuse(badComp.code, badComp.reason, badComp.fix);
    }
    if (!checkedFit.has(op.id)) {
      checkedFit.add(op.id);
      const fit = entityFitsPlot(s, plotId, op.id);
      if (!fit.ok) refuse("outside-plot", fit.reason, `keep ${op.id} and its geometry inside plot '${plotId}'`);
    }
  }
  if (made.size) {
    for (const plotId of plotsTouched) {
      const cfg = plotConfig(s.entities[plotId]?.c?.plot);
      const kids = descendants(s, plotId);
      if (kids.length > cfg.maxThings) {
        refuse("full", `plot '${plotId}' holds ${kids.length} entities, past its limit of ${cfg.maxThings} (plot.maxThings)`, "delete something in the plot first", { limit: cfg.maxThings });
      }
      let mine = 0;
      for (const k of kids) {
        if (made.has(k) || creatorOf(w, k)?.rights === actor) mine++;
      }
      if (mine > cfg.maxPerPerson) {
        refuse("full", `you would have ${mine} entities in plot '${plotId}', past its per-person limit of ${cfg.maxPerPerson} (plot.maxPerPerson)`, "delete one of your things in this plot first", { limit: cfg.maxPerPerson });
      }
    }
  }
}
export { Admitted, SAY_MAX, admit, countRefused, writtenRoles, lacks, lockCheck, needWords, rateCheck, rated, spokenOf };
