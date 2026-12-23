import { grabOf } from "../../grab.js";
import { isIdentity, REDACTED } from "../fold.js";
import { dec } from "../names.js";
import { roleLabel } from "../roles.js";
import * as SR from "../script-rules.js";
import { objectsOn } from "../features.js";
import { effectFor, effectBlobName, EFFECT_KIND, ESSENTIAL_NAMES } from "../../particle-effects.js";
import { livePoses, digestOf, simSnapshotOf, lostPlace, ends, endsUnder } from "../sim-layer.js";
import { CTX, UP, offClock } from "./ctx.js";
import { Refusal, refuse, said } from "./refuse.js";
import { readback, purgedSeqs, delOp, holdsCustody, isE, opsQuiet, setOp, versionSeq } from "./storage.js";
import { worldT } from "./math.js";
import { r3 } from "../round.js";
import { isBanned, isScriptActor, lastSetterOf, may, muteOf, roleOf, youHold } from "./rights.js";
import { bodyGate, farFrom } from "./body-consent.js";
import { scriptUse, useScopeWhy } from "./use.js";
import { DRY, DUTY, allScripts, budgetOf, dutyLeft, dutyLog, limitWhose, logRt, overCpu, pausedBy, presentOf, rtKey, rtOf, sampleOf, scopeIds, scriptDepth, scriptsCfg, sponsorOf, uploadEffect } from "./scripts.js";
const admit = (...a) => UP.admit(...a);
const changeEntry = (...a) => UP.changeEntry(...a);
const changeShape = (...a) => UP.changeShape(...a);
const commit = (...a) => UP.commit(...a);
const dist = (...a) => UP.dist(...a);
const enter = (...a) => UP.enter(...a);
const guess = (...a) => UP.guess(...a);
const lacks = (...a) => UP.lacks(...a);
const lastTouch = (...a) => UP.lastTouch(...a);
const needEntity = (...a) => UP.needEntity(...a);
const request = (...a) => UP.request(...a);
const restampEngine = (...a) => UP.restampEngine(...a);
const returnDue = (...a) => UP.returnDue(...a);
const returnHome = (...a) => UP.returnHome(...a);
const returnPlan = (...a) => UP.returnPlan(...a);
const settleSim = (...a) => UP.settleSim(...a);

const recorded = (ev) => { const { text, to, args, ...rest } = ev; return ev.seq !== undefined ? rest : ev; };
const ANON_EVENTS = new Set(["enter", "leave"]), GRIP_EVENTS = new Set(["grab", "release"]);
const anonEvent = ({ by: _by, seq: _seq, ...rest }) => rest;
const overBudget = (st, B, cfg, key, sponsor, cost) => (B.mine >= cfg.rate ? `${key} logged ${B.mine} activations in the last minute; the rate is ${cfg.rate}`
  : B.all + cost > cfg.budget ? `this world's scripts wrote ${B.all} entries in the last hour; the budget is ${cfg.budget}, ${limitWhose(st, cfg, "budget")}`
  : B.bySponsor + cost > B.share ? `${said(sponsor)}'s scripts wrote ${B.bySponsor} entries in the last hour; each of the ${B.sponsors} sponsors here gets ${B.share} of the world's ${cfg.budget}` : null);
const UNSPONSORED = "nobody in this world's log answers for it (its install isn't there, as when it was purged), so it doesn't run; an owner may adopt it (adopt {id, script}), which makes them its sponsor";
const pausedWhy = (rt) => `paused after ${rt.fails} failed activations in a row${rt.lastFail ? ` (the last: ${rt.lastFail.code}: ${rt.lastFail.why})` : ""}; ` +
  "fix what failed, then set the script again; setting the same value only retries, which helps if the cause has passed";
const sourceWhy = (blob, unreadable, src) => `${unreadable ? `its source ${src} couldn't be read here` : !blob ? `its source ${src} isn't stored here`
  : `its source ${src} isn't ${SR.LANG} source`}; upload the source again (upload {text}) and set the reply's src in the script`;
/** A script runs as its sponsor, not as whoever set it off: what its run says (its log, a builder's to read) is the same
 *  whoever pulled the lever, so the asker's view (CTX.seen, the stand-ins for what they named) is set aside while it runs.
 *  Their reply doesn't carry the run (perceive.js REPLY has no script). */
function activate(w, id, name, ev) {
  if (!CTX.seen && !CTX.alias) return activateAs(w, id, name, ev);
  const asker = { seen: CTX.seen, alias: CTX.alias }; CTX.seen = null; CTX.alias = null;
  try { return activateAs(w, id, name, ev); } finally { Object.assign(CTX, asker); }
}
function activateAs(w, id, name, ev) {
  const st = w.state(), key = `script:${name}`, v = st.entities[id]?.c[key], cfg = scriptsCfg(st);
  const { cause, dry, requester, privateSay, ...event } = ev;
  const rt = dry ? { console: [] } : rtOf(w, id, name);
  const out = (status, extra = {}) => { if (!dry) { const { logs, ...line } = extra; logRt(w, rt, { on: ev.on, status, ...line, ...(logs ? { logs } : {}), ...(ev.on === "say" && Number.isInteger(ev.seq) ? { sayAt: ev.seq } : {}) }); rt.status = status; }
    return { script: key, id, status, ...extra }; };
  if (!v || typeof v !== "object" || v === REDACTED) return out("not-installed");
  if (v.paused === true) { const pb = pausedBy(w, id, key); return out("paused", { why: pb ? `paused by ${said(pb.by)} at seq ${pb.at}` : "paused: true" }); }
  if (cfg.run === false) return out("stopped", { why: "@world.script-settings.run is false (the owner's kill permission)" });
  const sp = sponsorOf(w, id, key); if (!sp) return out("not-installed", { why: UNSPONSORED });
  if (isBanned(w, sp.sponsor)) return out("suspended", { why: `suspended: sponsor ${said(sp.sponsor)} is banned (moderator log); nothing ran` });
  const ver = lastTouch(w, id, key)?.seq; if (!dry && rt.ver !== ver) { rt.ver = ver; rt.fails = 0; rt.lastFail = null; }
  if (!dry && (rt.fails ?? 0) >= cfg.fails) return out("paused", { why: pausedWhy(rt) });
  const depth = 1 + (cause !== undefined ? scriptDepth(w, cause) : 0);
  if (depth > cfg.depth) return out("refused", { code: "depth", why: `cascade depth ${depth} > ${cfg.depth}` });
  if (!w.scripts) return out("unavailable", { why: "this server has no script sandbox" });
  let blob = null, unreadable = false; try { blob = w.getBlob(v.src); } catch (e) { unreadable = e?.code !== "ENOENT"; }
  const fail = (code, why, logs) => { if (!dry && code !== "unavailable") { rt.fails = (rt.fails ?? 0) + 1; rt.lastFail = { code, why: ev.on === "say" ? "a say handler failed; its console ring has the error" : why }; } return out(code === "unavailable" ? "unavailable" : "failed", { code, why, ...(logs?.length ? { logs } : {}), ...(dry ? {} : { fails: rt.fails }) }); };
  if (!blob || blob.lang !== SR.LANG || typeof blob.text !== "string") return fail("source", sourceWhy(blob, unreadable, v.src));
  const requestSeq = w.entries.length, seed = SR.seedOf(w.worldId, requestSeq, `${id}/${key}`), now = w.nextTs();
  if (!dry) { const why = overCpu(w, now, id, key, sp.sponsor, cfg); if (why) return out("refused", { code: "budget", why, sponsor: sp.sponsor }); }
  const B = budgetOf(w, st, now, id, key, sp.sponsor, cfg);
  { const why = overBudget(st, B, cfg, key, sp.sponsor, 1); if (why) return out("refused", { code: "budget", why, sponsor: sp.sponsor }); }
  const here = presentOf(w), me = worldT(st, id)?.pos ?? [0, 0, 0];
  if (dutyLeft(w.worldId) <= 0) return out("refused", { code: "busy", why: `the authority's scripts have used their share of the last second (${DUTY.maxMs} ms for every world here, ${Math.round(DUTY.maxMs * DUTY.worldShare)} for one); it runs again when there's time`, sponsor: sp.sponsor });
  if (dry) { const now0 = w.now(), who = requester ?? "?"; const D0 = ((w.presence.dryRuns ??= {})[who] ??= []).filter((t) => now0 - t < DRY.ms); w.presence.dryRuns[who] = D0;
    if (D0.length >= DRY.n) return out("refused", { code: "rate", why: `${said(who)} has asked for ${D0.length} dry runs in the last minute; at most ${DRY.n}` });
    D0.push(now0); w.presenceDirty = true; }
  const t0 = performance.now();
  // off the request's clock: script time is DUTY's to share, and follow-ups keep their own time (docs/guide/SCRIPTS.md, Limits)
  const res = offClock(() => w.scripts.run({ text: blob.text, self: id, key, event, knobs: v.knobs ?? {}, now, seed, api: SR.API, st, ...(w.scriptWallMs != null ? { limits: { wallMs: w.scriptWallMs } } : {}),
    near: (r) => [...here].filter(([, at]) => at && dist(at, me) <= r).map(([k, at]) => ({ id: k, d: r3(dist(at, me)) })).sort((p, q) => (p.id < q.id ? -1 : p.id > q.id ? 1 : 0)), count: () => here.size,
    name: (who) => (typeof who === "string" && (isIdentity(who) || isScriptActor(who)) ? CTX.nameOf?.(who) ?? dec(who) ?? null : null) }), false);
  { const ms = performance.now() - t0; dutyLog.push({ at: performance.now(), ms, w: w.worldId }); }
  if (!dry && res.code !== "unavailable") { const ms = performance.now() - t0;   // a starved run isn't billed to its sponsor
    (w.presence.scriptRuns ??= []).push({ ts: now, id, key, sponsor: sp.sponsor, ms: Math.round(ms) }); w.presenceDirty = true; }
  if (!res.ok) return fail(res.code, res.why, res.logs);
  const logs = res.logs.length ? { logs: res.logs } : {};
  const ops = SR.elide(st, SR.stampMotions(st, SR.stampRoots(res.ops, objectsOn(w)), now));
  const uses = res.uses ?? [];
  if (!ops.length && !res.says.length && !res.bodies.length && !uses.length) { if (!dry) rt.fails = 0; return out("nothing", { why: res.ran ? "nothing changed: no entry" : `it has no handler for '${ev.on}'`, ...logs }); }
  const cap = { kind: "script", key, id, sponsor: sp.sponsor, ids: scopeIds(st, id, v.scope?.ids), comps: v.scope?.comps ?? [], create: !!v.scope?.create };
  const mark = (code, why) => out("refused", { code, why, sponsor: sp.sponsor, ...logs });
  if (res.says.length && !v.scope?.say) return mark("scope", `${key} doesn't declare say: true`);
  if (res.says.length && muteOf(w, sp.sponsor, "chat")) return mark("muted", `its sponsor ${said(sp.sponsor)} is muted in this world's chat; nothing ran`);
  for (const b of res.bodies) if (!(v.scope?.bodies ?? []).includes(b.kind)) return mark("scope", `${key} doesn't declare bodies: ['${b.kind}']`);
  { const why = overBudget(st, B, cfg, key, sp.sponsor, 1 + (ops.length ? 1 : 0) + res.says.length + uses.length); if (why) return mark("budget", why); }
  let plan = null;
  if (ops.length) try { plan = admit(w, st, { actor: `script:${id}`, cap }, ops); } catch (e) { if (!(e instanceof Refusal)) throw e; return mark(e.code, e.reason); }
  for (const u of uses) { const why = useScopeWhy(cap, plan?.after ?? st, u); if (why) return mark("scope", why); }   // read where the use acts: after this act's own ops
  for (const b of res.bodies) { const far = farFrom(w, `script:${id}`, id === "@world" ? null : worldT(st, id)?.pos, b.to); if (far) return mark(far.code, `${far.reason}: ${id === "@world" ? "put the script on a placed thing" : "bring the thing and its target closer"}`); }
  if (dry) return { script: key, id, status: "would-run", would: plan?.ops ?? [], says: res.says, bodies: res.bodies, ...(uses.length ? { uses } : {}), sponsor: sp.sponsor, fuel: res.fuel, note: "dry: nothing was written; body effects still meet each body's consent when it runs", ...logs };
  const gates = [];
  for (const b of res.bodies) { const g = bodyGate(w, `script:${id}`, b.to, b.kind, { spec: b.spec, script: key, sponsor: sp.sponsor }); if (!g.ok) return mark(g.code, g.reason); gates.push({ ...b, consent: g.consent, deliver: g.deliver }); }
  const anon = ANON_EVENTS.has(ev.on) || (GRIP_EVENTS.has(ev.on) && ev.seq === undefined);
  const hide = anon || privateSay === true;
  const actCause = privateSay === true ? sp.sponsorAt : cause;
  // N-audit (#67): recorded depth must match recorded cause (depthOf walks a.cause); cascade limit above still checks true cause.
  const actDepth = privateSay === true ? 1 + (actCause !== undefined ? scriptDepth(w, actCause) : 0) : depth;
  const actE = { kind: "request", actor: `script:${id}`, verb: "script", ...(actCause !== undefined ? { cause: actCause } : {}),
    body: { script: key, src: v.src, sponsor: sp.sponsor, sponsorAt: sp.sponsorAt, on: ev.on, ...(ev.by && !hide ? { trigger: { actor: ev.by, ...(ev.seq !== undefined ? { seq: ev.seq } : {}) } } : {}),
      event: hide ? anonEvent(recorded(event)) : recorded(event), ...(privateSay === true ? { private: true } : { seq: requestSeq - 1 }), seed, depth: actDepth, engine: SR.ENGINE, api: SR.API, ...(res.reads ? { reads: res.reads } : {}),
      ...(gates.length ? { bodies: gates.map((g) => ({ kind: g.kind, to: `body:${g.to}` })) } : {}), ...(uses.length ? { uses } : {}) } };
  const sayE = (t, c) => ({ kind: "say", actor: `script:${id}`, cause: c, body: { text: t } });
  let act, state = null;
  w.pinTs = now;
  try {
    try { w.fits(actE, ...(plan ? [changeShape(plan, requestSeq, w)] : []), ...res.says.map((t) => sayE(t, requestSeq))); } catch (e) { if (!(e instanceof Refusal)) throw e; return mark(e.code, e.reason); }
    act = w.append(actE); if (plan) { state = changeEntry(w, plan, act); UP.letGoEdited(w, plan, act, st, w.state(), `script:${id}`); }
    for (const t of res.says) (w.sayQ ??= []).push(w.append(sayE(t, act)));
  } finally { w.pinTs = null; }
  for (const g of gates) g.deliver();
  rt.fails = 0; const used = uses.map((u) => scriptUse(w, id, sp.sponsor, act, u, cap));
  return out("ran", { act, ...(state !== null ? { state } : {}), ops: ops.length, sponsor: sp.sponsor, ...(used.length ? { uses: used.map(({ script: _s, ...u }) => u) } : {}), ...logs });
}
function withAuthority(w, fn) {
  const exit = enter(w, null);
  try { return fn(); } finally { exit(); if (w.presenceDirty) { w.savePresence(); w.presenceDirty = false; } }
}
/**
 * The engine's heartbeat. Advances the sim toward the authority's clock, at most `maxTicks`
 * engine ticks a pass (a stall catches up over several passes, never by a longer step: the bits stay the law's), and logs
 * what came to rest, returns what is due back. A host calls this at tick cadence; a request still settles
 * first (the fallback for a host without a heartbeat) and finds nothing left to do. Returns how many entries it wrote.
 */
export function settle(w, { maxTicks = 8 } = {}) {
  if (!w.exists || w.state().status !== "ok" || !holdsCustody(w)) return 0;
  return withAuthority(w, () => {
    const clock = w.now; const t0 = clock(); const cap = w.simCapTs?.(maxTicks); const t = cap !== null && cap !== undefined && cap < t0 ? cap : t0;
    w.now = () => t;
    w.changedQ = []; w.sayQ = []; w.heldQ = [];
    const n0 = w.entries.length;
    CTX.work = { left: Infinity, until: Infinity, k: 0 };
    restampEngine(w); settleSim(w); returnDue(w); checkpointSim(w);
    CTX.work = UP.workOf(w);   // the cascades the beat sets off are budgeted as a request's are
    drainAll(w);
    return w.entries.length - n0;
  });
}
const CHECKPOINT_QUIET_MS = 20000;
/** checkpointSim's scan of the log, advanced to its end (a pure fold of kinds, verbs and ts; a host seeds w.ckptScan from its
 *  fold cache, server/fold-views.ts). `k`: advance this copy instead of w's own. */
export function ckptScanOf(w, k = (w.ckptScan ??= { to: -1, launches: 0, newest: -Infinity, base: -1, moved: false })) {
  const E = w.entries;
  for (let s = k.to + 1; s < E.length; s++) { const e = E[s]; k.to = s; if (!e || typeof e !== "object") continue;
    if (e.kind === "redaction") { k.base = -1; k.moved = true; continue; }
    if (e.kind === "change") { k.moved = true; continue; }
    if (e.kind !== "physics") continue;
    if (e.verb === "checkpoint") { k.launches = 0; k.newest = -Infinity; k.base = s; k.moved = false; }
    else if (e.verb !== "digest") { k.moved = true; if (e.verb === "launch") { k.launches++; if (e.ts > k.newest) k.newest = e.ts; } } }
  return k;
}
function checkpointSim(w, { every = w.simCheckpointEvery ?? 0 } = {}) {
  if (typeof w.putBlob !== "function" || !w.state().entities["@world"]?.c["physics-engine"]) return;
  const E = w.entries; const k = ckptScanOf(w);
  const afterLaunch = k.launches > 0 && w.now() - k.newest >= CHECKPOINT_QUIET_MS;
  const longTail = every > 0 && k.moved && E.length - 1 - k.base >= every;
  if (!afterLaunch && !longTail) return;
  const sf = w.sim(); if (!sf.sim || sf.foreign || Object.keys(livePoses(sf)).length || sf.rested.length || (w.unsettled?.length ?? 0)) return;
  const cut = simSnapshotOf(sf, E); cut.clock = null; cut.sim.tick = null;
  const state = w.putBlob({ snapshotJson: JSON.stringify(cut) });
  w.append({ kind: "physics", actor: "sim", verb: "checkpoint", body: { seq: E.length - 1, engine: { engine: sf.spec.engine }, tick: sf.sim.tick, clock: sf.clock, sim: digestOf(sf.sim), state } });
}
/** A checkpoint now if the tail is at least `every` (a host's clean shutdown). Returns how many entries it wrote (0 or 1). */
export function checkpointNow(w, { every = 1 } = {}) {
  if (!w.exists || w.state().status !== "ok" || !holdsCustody(w)) return 0;
  return withAuthority(w, () => { const n0 = w.entries.length; CTX.work = { left: Infinity, until: Infinity, k: 0 }; checkpointSim(w, { every: Math.max(1, every) }); return w.entries.length - n0; });
}
/**
 * Timers: a due script with nobody present sleeps unless `always`; on its first due tick after someone arrives it gets
 * ONE `wake {slept}`, never a burst. Several missed periods while awake coalesce into one tick. A timer act's cause is the
 * entry that made its sponsor (its latest install). Then the cascades it set off. A host calls this on its own clock
 * (server: once a second); it never runs inside a request.
 */
export function tick(w) {
  if (!w.exists || w.state().status !== "ok" || !holdsCustody(w)) return [];
  return withAuthority(w, () => {
    w.changedQ = []; w.sayQ = []; w.heldQ = [];
    const now = w.now(), present = presentOf(w).size > 0, ran = [];
    for (const { id, name, v } of allScripts(w.state())) { if (!(typeof v.every === "number" && v.every >= 5)) continue; const rt = rtOf(w, id, name);
      if (rt.next === undefined) { rt.next = now + v.every * 1000; w.presenceDirty = true; continue; }
      if (now < rt.next) continue;
      rt.next = now + v.every * 1000; w.presenceDirty = true;
      if (!present && v.always !== true) { rt.sleepingSince ??= now; rt.status = "asleep"; continue; }
      const slept = rt.sleepingSince !== undefined ? Math.round((now - rt.sleepingSince) / 1000) : null; delete rt.sleepingSince;
      const sp = sponsorOf(w, id, `script:${name}`);
      ran.push(activate(w, id, name, { on: slept !== null ? "wake" : "tick", ...(slept !== null ? { slept } : {}), ...(sp ? { cause: sp.sponsorAt } : {}) }));
    }
    drainAll(w);
    return ran;
  });
}
/** TIMED GRANTS end (PROTOCOL §7 Roles): every roles:<id> whose `until` has passed by the authority's clock
 *  is deleted, in one system act `expire-roles {ids}` and its change, so the end is in the log (a replay, a fork and an
 *  audit all see when someone's access ended). The host calls it about once a second; between `until` and that write the
 *  grant still stands. → the identities whose grant ended. */
export function expireRoles(w) {
  if (!w.exists || w.state().status !== "ok" || !holdsCustody(w)) return [];
  return withAuthority(w, () => {
    const now = w.now(), worldComp = w.state().entities["@world"]?.c ?? {};
    const ids = Object.keys(worldComp).filter((k) => k.startsWith("roles:") && Number.isSafeInteger(worldComp[k]?.until) && worldComp[k].until <= now).map((k) => k.slice(6));
    if (!ids.length) return [];
    const ops = ids.map((id) => delOp("@world", `roles:${id}`));
    let plan; try { plan = admit(w, w.state(), { actor: "system", cap: { kind: "system", ids: ["@world"], comps: ids.map((id) => `roles:${id}`) } }, ops); }
    catch (x) { if (!(x instanceof Refusal)) throw x; return []; }
    changeEntry(w, plan, w.append({ kind: "request", actor: "system", verb: "expire-roles", body: { ids, why: "timed grants whose until has passed" } }));
    return ids;
  });
}
export const ORPHANS = { holders: 16, lifts: 64 };
/** A world opened after its host stopped without settling presence (a crash: no leave ran). A persisted hold
 *  (test/harness/file-host.ts) is settled as `leave` settles it. A lost hold (server/live-host.ts) left the thing lifted out
 *  of the engine, a ghost until someone moved it: settled as leave's refusal is, by a return-held act (cause: the lift)
 *  writing where the log last had it, or a return-home. `present` = identities connected now. Returns what it settled. */
export function settleOrphans(w, present = []) {
  if (!w.exists || w.state().status !== "ok") return [];
  const here = new Set(present); const out = [], ended = [];
  const holders = [...new Set(Object.values(w.presence.holds ?? {}).map((h) => h?.by))].filter((who) => !here.has(who));
  if (holders.length > ORPHANS.holders) { const late = new Set(holders.slice(ORPHANS.holders));
    for (const [id, h] of Object.entries(w.presence.holds)) if (late.has(h?.by)) { ended.push({ id, by: h.by }); delete w.presence.holds[id]; }
    for (const who of late) delete w.presence.bodies[who];
    out.push({ deferred: late.size, why: `more than ${ORPHANS.holders} holders at once: their holds ended; what they lifted settles with the rest, now while under ${ORPHANS.lifts} lifts, else at the next load` }); }
  for (const who of holders.slice(0, ORPHANS.holders)) {
    const r = request(w, who, "leave", {}); out.push({ holder: who, left: r.ok, dropped: r.dropped ?? [] });
    if (!r.ok) { for (const [id, h] of Object.entries(w.presence.holds)) if (h.by === who) { ended.push({ id, by: who }); delete w.presence.holds[id]; } delete w.presence.bodies[who]; } }
  if (holdsCustody(w)) withAuthority(w, () => {
    w.changedQ = []; w.sayQ = []; w.heldQ = [];
    for (const { id, by } of ended) if (w.state().entities[id]) heldEvent(w, "release", id, { by, how: "drop" });
    orphanReturns(w, out);
    drainAll(w);
  });
  if (out.length) w.savePresence();
  return out;
}
function orphanReturns(w, out) {
  const st = w.state(); if (!st.entities["@world"]?.c["physics-engine"]) return;
  let settled = 0, waiting = 0;
  for (const [id, lift] of orphanLifts(w)) {
    if (w.presence.holds[id] || !st.entities[id] || lostPlace(st, id)) continue;
    if (settled++ >= ORPHANS.lifts) { waiting++; continue; }
    const g = grabOf(st.entities[id].c);
    if (g?.release === "return" && g.home) { const { plan } = returnPlan(w, w.state(), id, g); if (plan) { const back = returnHome(w, id, plan, lift.seq); heldEvent(w, "release", id, { by: lift.by, how: "return", seq: back.act }); out.push({ id, returned: "home" }); continue; } }
    const t = w.state().entities[id].c.transform; if (!t) continue;
    let plan; try { plan = admit(w, w.state(), { actor: "system", cap: { kind: "system", ids: [id], comps: ["transform"] } }, [setOp(id, "transform", t)]); } catch (x) { if (!(x instanceof Refusal)) throw x; continue; }
    const act = w.append({ kind: "request", actor: "system", verb: "return-held", cause: lift.seq, body: { id, holder: lift.by, why: "orphaned: its holder's hold ended without a settlement (the host stopped)" } });
    changeEntry(w, plan, act); heldEvent(w, "release", id, { by: lift.by, how: "return", seq: act });
    out.push({ id, returned: "where the log had it" });
  }
  if (waiting) out.push({ deferred: waiting, why: `more than ${ORPHANS.lifts} lifted things at once: the rest settle at the next load` });
}
function orphanLifts(w) {
  if (purgedSeqs(w).size) { delete w.__orphans; return orphanScan(w, { n: 0, lifted: new Map(), parentOf: new Map() }).lifted; }
  return orphanScan(w, (w.__orphans ??= { n: 0, lifted: new Map(), parentOf: new Map() })).lifted;
}
export function orphanScan(w, sc) {
  const { lifted, parentOf } = sc;
  const under = (k, id) => { for (let p = parentOf.get(k), n = 0; p && n < 33; p = parentOf.get(p), n++) if (p === id) return true; return false; };
  for (; sc.n < w.entries.length; sc.n++) { const seq = sc.n, e = w.entries[seq];
    if (!isE(e)) continue;
    if (e.kind === "physics" && (e.verb === "lift" || e.verb === "catch") && readback(w, seq)?.id) lifted.set(readback(w, seq).id, { seq, by: e.actor });
    else if (e.kind === "physics" && e.verb === "launch") lifted.delete(readback(w, seq)?.id);
    else if (e.kind === "change") { const ops = opsQuiet(e);
      for (const o of ops) if (o.comp === "parent") parentOf.set(o.id, o.op === "set" && typeof o.value?.to === "string" ? o.value.to : null);
      for (const o of ops) { if (o.op === "create" || ends(o)) lifted.delete(o.id);
        if (endsUnder(o)) for (const k of [...lifted.keys()]) if (under(k, o.id)) lifted.delete(k); }
      for (const o of ops) if (o.op === "delete" && o.comp === undefined) parentOf.delete(o.id); }
  }
  return sc;
}
/** Someone arrived or left (presence, told by the host): scripts that list `enter` / `leave` hear it, with `by` (live only:
 *  the act records no identity, ANON_EVENTS). The act's cause is the entry that made the script's sponsor (an arrival isn't
 *  logged on every path). */
export function presenceEvent(w, kind, who) {
  if (!w.exists || w.state().status !== "ok" || !["enter", "leave"].includes(kind) || !isIdentity(who) || !holdsCustody(w)) return [];
  return withAuthority(w, () => {
    w.changedQ = []; w.sayQ = []; w.heldQ = []; const ran = [];
    for (const { id, name, v } of allScripts(w.state())) if (Array.isArray(v.on) && v.on.includes(kind)) { const sp = sponsorOf(w, id, `script:${name}`);
      ran.push(activate(w, id, name, { on: kind, by: who, ...(sp ? { cause: sp.sponsorAt } : {}) })); }
    drainAll(w);
    return ran;
  });
}
const heldEvent = (w, kind, id, ev) => { (w.heldQ ??= []).push({ kind, id, ev }); };
function drainAll(w) {
  for (let k = 0; k < 8; k++) { drainHeld(w); drainScripts(w); if (!w.heldQ?.length) break; }
  if (w.heldQ) w.heldQ.length = 0;
  dropDeadRings(w);
}
function dropDeadRings(w) {
  const R = w.presence.scripts; if (!R) return; const live = new Set(allScripts(w.state()).map((x) => rtKey(x.id, x.name)));
  for (const k of Object.keys(R)) if (!live.has(k)) { delete R[k]; w.presenceDirty = true; }
}
function drainHeld(w) {
  let guard = 0;
  while (w.heldQ?.length && guard++ < 64) { const { kind, id, ev } = w.heldQ.shift(); const st = w.state();
    for (const { id: sid, name, v } of allScripts(st)) {
      if (!(Array.isArray(v.on) && v.on.includes(kind)) || !scopeIds(st, sid, v.scope?.ids).includes(id)) continue;
      const sp = sponsorOf(w, sid, `script:${name}`);
      activate(w, sid, name, { on: kind, id, ...ev, ...(ev.seq !== undefined ? { cause: ev.seq } : sp ? { cause: sp.sponsorAt } : {}) }); } }
  if (w.heldQ) w.heldQ.length = 0;
}
function drainScripts(w) {
  let guard = 0;
  while ((w.changedQ?.length || w.sayQ?.length) && guard++ < 1000) {
    const st = w.state(); const scripts = allScripts(st);
    if (w.changedQ?.length) { const seq = w.changedQ.shift(); const e = w.entries[seq]; if (!isE(e)) continue;
      const watching = scripts.filter((x) => Array.isArray(x.v.on) && x.v.on.some((o) => o.startsWith("changed:"))); if (!watching.length) continue;
      const changed = opsQuiet(e).filter((o) => o.comp !== undefined);
      for (const { id, name, v } of watching) { if (e.actor === `script:${id}`) continue;
        const ids = scopeIds(st, id, v.scope?.ids); const hit = changed.find((o) => ids.includes(o.id) && v.on.includes(`changed:${o.comp}`));
        if (hit) activate(w, id, name, { on: `changed:${hit.comp}`, id: hit.id, comp: hit.comp, by: (isE(w.entries[e.cause]) ? w.entries[e.cause].actor : null) ?? e.actor, seq, cause: seq }); }
      continue; }
    const seq = w.sayQ.shift(); const e = w.entries[seq]; if (!isE(e) || e.kind !== "say") continue;
    const priv = typeof w.sayIsPrivate === "function" && w.sayIsPrivate(e.actor);
    for (const { id, name, v } of scripts) { if (!(Array.isArray(v.on) && v.on.includes("say")) || e.actor === `script:${id}`) continue;
      if (typeof w.scriptHearsSay === "function" && !w.scriptHearsSay(st, id, sponsorOf(w, id, `script:${name}`)?.sponsor ?? null, e.actor)) continue;
      activate(w, id, name, { on: "say", by: e.actor, text: String(e.body?.text ?? ""), ...(e.body?.to ? { to: e.body.to } : {}), seq, cause: seq, ...(priv ? { privateSay: true } : {}) }); }
  }
  if (w.changedQ) w.changedQ.length = 0; if (w.sayQ) w.sayQ.length = 0;
}
const sandboxUp = (w) => (typeof w.scripts?.available === "function" ? w.scripts.available() : true);
const SANDBOX_DOWN = "this server's script sandbox isn't available (it didn't load, or the host can't isolate scripts), so no script runs here; only the server's operator can repair or enable it, and asking again won't change it until then";
const ringFor = (lines, floor, audible) => lines.map(({ sayAt, ...l }) => {
  if (floor == null || sayAt === undefined) return l;
  if (sayAt <= floor) return { ts: l.ts, on: l.on, status: l.status, hidden: "a say from before you arrived" };
  if (audible && !audible(sayAt)) return { ts: l.ts, on: l.on, status: l.status, hidden: "a say you could not hear" };
  return l;
});
function scriptStatus(w, st, id, name, v, floor = null, actor = null) {
  const key = `script:${name}`, sp = sponsorOf(w, id, key), rt = w.presence.scripts?.[rtKey(id, name)], cfg = scriptsCfg(st);
  let src = null, unreadable = false; try { src = w.getBlob(v.src); } catch (e) { unreadable = e?.code !== "ENOENT"; }
  const audible = floor != null && typeof w.sayAudible === "function" ? (seq) => w.sayAudible(actor, seq) : null;
  const base = { id, script: key, src: v.src, sponsor: sp?.sponsor ?? null, sponsorAt: sp?.sponsorAt ?? null, on: v.on ?? [], ...(v.every ? { every: v.every, always: !!v.always } : {}), scope: v.scope,
    ...(src?.text && SR.looksMinified(src.text) ? { note: "the source looks minified: hard to review" } : {}), last: ringFor(rt?.console?.slice(-3) ?? [], floor, audible) };
  if (!sp) return { ...base, status: "not-installed", why: UNSPONSORED };
  if (sp && isBanned(w, sp.sponsor)) return { ...base, status: "suspended", why: `sponsor ${said(sp.sponsor)} is banned` };
  if (v.paused === true) { const pb = pausedBy(w, id, key);
    return { ...base, status: "paused", why: pb ? `paused by ${said(pb.by)} at seq ${pb.at}` : "paused: true", ...(pb ? { pausedBy: pb.by, pausedAt: pb.at, pausedTs: pb.ts } : {}),
      resume: `set {id: '${id}', component: '${key}', value: {paused: false}, merge: true}` }; }
  if (cfg.run === false) return { ...base, status: "stopped", why: "@world.script-settings.run is false" };
  if (!src) return { ...base, status: "failed", why: sourceWhy(src, unreadable, v.src) };
  if (!w.scripts) return { ...base, status: "unavailable", why: "this server has no script sandbox" };
  if (sandboxUp(w) !== true) return { ...base, status: "unavailable", why: SANDBOX_DOWN };
  if (rt?.fails >= cfg.fails && rt.ver === lastTouch(w, id, key)?.seq) return { ...base, status: "paused", why: pausedWhy(rt) };
  const role = roleOf(st, sp?.sponsor); const lost = [];
  for (const x of scopeIds(st, id, v.scope?.ids)) for (const c of v.scope?.comps ?? []) { if (sp?.sponsor && lacks(w, st, sp.sponsor, { op: "set", id: x, comp: sampleOf(c) }, null, { viaCap: true })) lost.push(`${x}.${c}`); }
  if (lost.length) { const since = lastSetterOf(w, "@world", `roles:${sp.sponsor}`);
    return { ...base, status: "dormant", why: `dormant: sponsor ${said(sp.sponsor)} (${roleLabel(st.entities["@world"]?.c, role)} now${since ? `, since seq ${since.seq}` : ""}) can no longer change ${lost.join(", ")}`, adopt: `an owner may: adopt {id: '${id}', script: '${name}'}` }; }
  return { ...base, status: rt?.status === "asleep" ? "asleep" : "active" };
}
function scriptsOf(w, st, id, floor = null, actor = null) {
  return { scripts: allScripts(st).filter((x) => !id || x.id === id).map((x) => scriptStatus(w, st, x.id, x.name, x.v, floor, actor)),
    ...(id && id !== "@world" ? {} : { imported: importedBehaviours(w, st) }), config: scriptsCfg(st), sandbox: w.scripts ? (sandboxUp(w) === true ? SR.ENGINE : "unavailable") : "none" };
}
/** The status view for a host's own readers (a server's debug panel): what `scripts {id?}` answers, without a request. */
export function scriptsView(w, id, floor = null, actor = null) { if (!w.exists || w.state().status !== "ok") return { scripts: [], imported: [] }; return withAuthority(w, () => scriptsOf(w, w.state(), id, floor, actor)); }
const IMPORTED_WHY = "an imported behaviour, carried by translation from the world's old log. It doesn't run here: it was written for the old script API (world.emit, world.kv) with its author's rights and no declared scope. Re-install it as script:<name> on the thing it belongs to: rewrite the source for today's script API (docs/guide/SCRIPTS.md), upload {text}, then set script:<name> {src, scope, on}";
function importedBehaviours(w, st) {
  return Object.entries(st.entities["@world"]?.c ?? {}).filter(([k]) => k.startsWith("imported-behavior:")).map(([k, b]) => ({ id: "@world", behavior: k,
    attach: b?.attach ?? null, src: b?.src ?? null, author: b?.author ?? null, status: "needs-reinstall", why: IMPORTED_WHY }));
}
const SCRIPT_VERBS = {
  upload(w, actor, a) {
    if (a.effect !== undefined) return uploadEffect(w, actor, a);
    if (!may(w.state(), actor, "scripts")) refuse("rights", `uploading a script needs the scripts permission; ${youHold(w.state(), actor)}`, "ask the world's owner", { needs: "scripts" });
    if (typeof a.text !== "string") refuse("shape", "upload {text}: the script's JavaScript source", "docs/guide/SCRIPTS.md");
    { const now = w.now(), U = ((w.presence.uploads ??= {})[actor] ??= []).filter((t) => now - t < 60000); w.presence.uploads[actor] = U;
      if (U.length >= SR.LIMITS.uploads) refuse("rate", `${said(actor)} has uploaded ${U.length} sources in the last minute; at most ${SR.LIMITS.uploads}`, "slow down");
      U.push(now); w.presenceDirty = true; }
    const dirty = SR.hygiene(a.text); if (dirty) refuse(dirty.code, dirty.reason, dirty.fix ?? "refused: reviewers must see what runs");
    const syn = w.scripts?.checkSyntax?.(a.text); if (syn) refuse("syntax", syn.why, "docs/guide/SCRIPTS.md shows the API");
    if (a.dry) return { ok: true, dry: true, note: syn === undefined ? "it's clean; syntax unchecked (no sandbox here); nothing stored" : "it parses and is clean; nothing stored" };
    return { ok: true, src: w.putBlob({ lang: SR.LANG, api: SR.API, text: a.text }), next: "set {id, component: 'script:<name>', value: {src, scope: {ids: 'self', comps: [...]}, on: ['use']}}" };
  },
  effect(w, actor, a) {
    if (typeof a.name !== "string") refuse("shape", "effect {name}: an Essentials name or a stored effect's address (sha256:<64 hex>)", `the Essentials: ${ESSENTIAL_NAMES.join(", ")}`);
    const b = effectBlobName(a.name); let doc = null;
    if (b) { try { doc = w.getBlob(b); } catch { } } else doc = effectFor(a.name);
    if (!doc || doc.kind !== EFFECT_KIND) refuse("not-found", `no particle effect ${a.name} here`, `the Essentials: ${ESSENTIAL_NAMES.join(", ")}; upload {effect: {…}} stores one`, b ? undefined : { didYouMean: guess(a.name, ESSENTIAL_NAMES) });
    return { ok: true, name: a.name, effect: doc }; },
  adopt: (w, actor, a) => commit(w, actor, "adopt", a, (ctx) => { const e = needEntity(ctx, a.id); const key = `script:${a.script}`; const v = e.c[key];
    if (!v || typeof v !== "object") refuse("not-found", `${a.id} has no ${key}`, "scripts lists them");
    const lt = lastTouch(w, a.id, key); const base = a.base === undefined ? undefined : versionSeq(w, a.base, "base");
    if (base !== undefined && lt && lt.seq > base) refuse("stale", `${a.id}.${key} changed since version ${base}: ${said(lt.actor)} at ${lt.seq}`, "scripts shows who sponsors it now");
    const was = sponsorOf(w, a.id, key); ctx.requestExtra = { adopts: { script: key, was: was?.sponsor ?? null, wasAt: was?.sponsorAt ?? null } }; ctx.refs.add(a.id);
    return [delOp(a.id, key), setOp(a.id, key, v)]; }),
  scripts(w, actor, a) { const st = w.state();
    // what runs where, and why, is how a world was made: inspection
    const all = !CTX.seen;   // the dispatch's answer (authority.js askerSees)
    if (a.test !== undefined) {
      if (!may(st, actor, "build")) refuse("rights", "a dry run needs builder (it spends the authority's time)", "");
      if (!a.test || typeof a.test !== "object" || typeof a.test.on !== "string") refuse("shape", "test is an event {on: 'use'|'tick'|'wake'|'say'|'enter'|'leave'|'grab'|'release'|'changed:<comp>', …}", "e.g. scripts {id: 'bell1', script: 'bell', test: {on: 'use', action: 'ring'}}");
      if (!st.entities[a.id]?.c[`script:${a.script}`]) refuse("not-found", `${a.id} has no script:${a.script}`, "scripts lists them");
      const { cause: _c, dry: _d, ...ev } = a.test;
      return { ok: true, dry: true, test: activate(w, a.id, a.script, { by: actor, ...ev, dry: true, requester: actor }) }; }
    if (!all) refuse("rights", "what runs where is how a world was made, which takes the inspect permission", "an owner can give inspect to a role");
    return { ok: true, ...scriptsOf(w, st, a.id, typeof w.sayFloor === "function" ? w.sayFloor(actor) : null, actor) }; },
};
export { SCRIPT_VERBS, activate, drainAll, drainHeld, drainScripts, heldEvent, withAuthority };
