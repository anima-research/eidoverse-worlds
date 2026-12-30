// gate: timeout=240
// test/protocol/scripts-check.ts — scripts (research 41; the lab's 46 B-cases, ported from its toy language to real
// JavaScript in the QuickJS sandbox), through the real authority, plus `use` → script and a timer through a real server.
//   bun test/protocol/scripts-check.ts                 every case (the server cases start a scratch sequencer)
//   bun test/protocol/scripts-check.ts --only B2,B5    just those
//   bun test/protocol/scripts-check.ts --tree <dir>    run the authority cases against another checkout's shared/ (a mutant, a base)
//   bun test/protocol/scripts-check.ts --mutants       remove each gate in turn (a copy of shared/): its cases must go red; a
//                                                 no-op control mutation must stay green
// Cases:
//   B   behaviours on sponsor rights (41 §7, lab 46 B1–B20)        D   determinism and the reader's audit (41 §3.7)
//   R   runaway work: fuel, stack, memory, reads (41 §7 #9)       U   `use` → script: who did what, in the log
//   E   events: say, enter/leave, changed, wake                    P   params (seat poses read param.<name>)
//   C   a script's body effects meet the range, then consent (L6)  V   translated v1 behaviours say they need re-installing
//   H   source hygiene and syntax at upload and install            S   the server: no v1 BehaviorHost; timers tick; use → script
//   I   isolation (a killable process), the script duty            W   world.use (WL: a script on @world)      N   world.nearby
//   PA  pausing adopts nothing        Q   the script count and purged installs        UQ  a stored q is a unit quaternion
//   M   the v1 SDK's three examples, ported                     PV  perception: a script runs as its sponsor, whoever set it off
// @ts-nocheck
import fs from "node:fs";
import path from "node:path";
import { ENGINE, scratch } from "../gate/common.ts";
import { runMutants, mutantTree, selfRunner } from "../gate/mutants.ts";
import { readLogBytes, appendDurable, putBlobFile } from "../../server/durable.ts";
import { custodyAt, modLogAt } from "../../server/custody.ts";
import { idAliases } from "../harness/id-alias.ts";
import { tryUntil, pause } from "../gate/wait.ts";
import { labClock, pinned } from "../gate/clock.ts";
import { suite } from "../gate/suite.ts";
import { counted } from "../gate/counted.ts";
const IDS = idAliases();   // the real-server rows: the suite's names ride as placeholders and minted ids
import { LAB_CATALOGUE, MODELS as LAB_MODELS } from "../harness/lab-models.js";
import { helloOf } from "../../shared/protocol/hello.js";
import { scratchState, startServer } from "../harness/harness.ts";

const argv = process.argv.slice(2);
if (argv.includes("--control")) { console.log("FAIL --control was retired; use --mutants"); process.exit(1); }
// an act as text for "never names who": without its salts and seal, whose random base64 can spell a name
const actText = (acts: any[]) => JSON.stringify(acts, (k, v) => (["salt", "sig", "head", "commitment"].includes(k) ? undefined : v));
const opt = (k: string) => { const i = argv.indexOf(`--${k}`); return i >= 0 ? argv[i + 1] : undefined; };

// ---------------- the mutation driver (it re-runs this file as child processes) ----------------
// each mutation removes ONE gate from a copy of shared/ and names the cases that must turn red, as an exact text
// replacement; a mutation whose text isn't found is itself a failure (the gate moved: update the list)
const MUTANTS: [string, string, string | [string, string, string?][], string, string[]][] = [
  // [name, file, find, replace, cases]; find may be [find, replace, file?][] for a gate held in two places
  ["install: scope within installer's rights", "authority/scripts.js", "if (need) refuse(\"rights\", `${at}'s scope reaches", "if (false) refuse(\"rights\", `${at}'s scope reaches", ["B1"]],
  ["sponsor's role NOW", "authority/scripts.js", "const need = lacks(w, st, cap.sponsor, op,", "const need = null && lacks(w, st, cap.sponsor, op,", ["B2", "B3", "B24"]],
  ["scope narrowing", "authority/scripts.js", "if (!mine || (op.comp !== undefined && !root && !inComps(cap.comps, op.comp))", "if (false && (!mine || (op.comp !== undefined && !root && !inComps(cap.comps, op.comp)))", ["B4"]],
  ["sponsor = latest write (not creator)", "authority/scripts.js", "const W = scriptWrites(w, id, key);\n  for (let k = 0; k < W.length; k++)", "const W = scriptWrites(w, id, key).slice(-1);\n  for (let k = 0; k < W.length; k++)", ["B18"]],
  ["no-op elision", "authority/script-run.js", "const ops = SR.elide(st, SR.stampMotions(st, SR.stampRoots(res.ops, objectsOn(w)), now));", "const ops = SR.stampMotions(st, SR.stampRoots(res.ops, objectsOn(w)), now);", ["B16", "B5"]],
  ["timers sleep with nobody present", "authority/script-run.js", "if (!present && v.always !== true) { rt.sleepingSince ??= now;", "if (false) { rt.sleepingSince ??= now;", ["B5", "E4"]],
  ["world hourly budget", "authority/script-run.js", ": B.all + cost > cfg.budget ?", ": false ?", ["B6"]],
  ["sponsor's fair share", "authority/script-run.js", ": B.bySponsor + cost > B.share ?", ": false ?", ["B6b"]],
  ["per-script rate", "authority/script-run.js", "(B.mine >= cfg.rate ?", "(false ?", ["B6c"]],
  ["script count", "authority/scripts.js", "if (n > cfg.max) refuse(\"too-many\"", "if (false) refuse(\"too-many\"", ["B7"]],
  ["the excess taken from both places", "authority/scripts.js", "if (!ways.length) ways.push(", "if (false) ways.push(", ["Q1d"]],
  ["cascade depth", "authority/script-run.js", "if (depth > cfg.depth) return out(\"refused\"", "if (false) return out(\"refused\"", ["B8"]],
  ["locks bind scripts", "authority/gate.js", "if (k) lockCheck(w, st, who, role, k, op, at); }", "if (k && !cap) lockCheck(w, st, who, role, k, op, at); }", ["B9"]],
  ["in flight binds scripts", "authority/gate.js", "if (inFlight(op.id) && !fu) refuse(\"in-flight\"", "if (inFlight(op.id) && !fu && who.cap?.kind !== \"script\") refuse(\"in-flight\"", ["B10"]],
  ["hygiene at install", "authority/scripts.js", "const dirty = SR.hygiene(blob.text); if (dirty) refuse(dirty.code, `${at}: ${dirty.reason}`", "const dirty = null; if (dirty) refuse(dirty.code, `${at}: ${dirty.reason}`", ["H2"]],
  ["hygiene at upload", "authority/script-run.js", "const dirty = SR.hygiene(a.text); if (dirty) refuse(dirty.code, dirty.reason", "const dirty = null; if (dirty) refuse(dirty.code, dirty.reason", ["H1"]],
  ["scope names checked for typos at install", "authority/scripts.js", "if (near.length) refuse(\"schema\", `${at}.scope.comps:", "if (false) refuse(\"schema\", `${at}.scope.comps:", ["H4"]],
  ["syntax at install", "authority/scripts.js", "const syn = w.scripts?.checkSyntax?.(blob.text); if (syn)", "const syn = null; if (syn)", ["H3"]],
  ["chat-muted sponsor can't say", "authority/script-run.js", "if (res.says.length && muteOf(w, sp.sponsor, \"chat\"))", "if (false)", ["B15b"]],
  ["banned → suspended", "authority/script-run.js", "if (isBanned(w, sp.sponsor)) return out(\"suspended\"", "if (false) return out(\"suspended\"", ["B15"]],
  ["adopt base", "authority/script-run.js", "if (base !== undefined && lt && lt.seq > base) refuse(\"stale\", `${a.id}.${key}", "if (false) refuse(\"stale\", `${a.id}.${key}", ["B14"]],
  ["always needs an owner", "authority/scripts.js", "if (v.always === true && prev?.always !== true && !Roles.isOwner(role))", "if (false)", ["B17"]],
  ["install rank", "authority/scripts.js", "if (!may(st, installer, \"scripts\")) refuse(\"rights\"", "if (false) refuse(\"rights\"", ["B17"]],
  ["timer floor", "component-spec.js", "units: { every: \"s\" }, ranges: { every: { min: 5 } },", "units: { every: \"s\" },", ["B17"]],
  ["paused", "authority/script-run.js", "if (v.paused === true) { const pb = pausedBy(w, id, key); return out(\"paused\"", "if (false) { const pb = pausedBy(w, id, key); return out(\"paused\"", ["B20", "PA1"]],
  ["run: false", "authority/script-run.js", "if (cfg.run === false) return out(\"stopped\"", "if (false) return out(\"stopped\"", ["B20"]],
  ["pause after repeated failures", "authority/script-run.js", "if (!dry && (rt.fails ?? 0) >= cfg.fails) return out(\"paused\"", "if (false) return out(\"paused\"", ["B20"]],
  ["say needs scope.say", "authority/script-run.js", "if (res.says.length && !v.scope?.say) return mark(\"scope\"", "if (false) return mark(\"scope\"", ["B21"]],
  ["create needs scope.create", "authority/scripts.js", "if (!cap.create) refuse(\"scope\", `${cap.key} doesn't declare create: true`", "if (false) refuse(\"scope\", `${cap.key} doesn't declare create: true`", ["B22"]],
  ["created things stay in the subtree", "authority/gate.js", "if (cap?.kind === \"script\") for (const id of cap.made ?? []) if (s.entities[id] && !cap.ids.some(", "if (false) for (const id of cap.made ?? []) if (s.entities[id] && !cap.ids.some(", ["B22"]],
  ["a script's body effect meets consent", "authority/script-run.js", "const g = bodyGate(w, `script:${id}`, b.to, b.kind, { spec: b.spec, script: key, sponsor: sp.sponsor }); if (!g.ok) return mark(g.code, g.reason);", "const g = { ok: true, consent: \"standing\", deliver: () => {} };", ["C1"]],
  ["the beat drains scripts", "authority/script-run.js", "budgeted as a request's are\n    drainAll(w);", "budgeted as a request's are\n    ;", ["E6"]],
  ["enter() restores the outer call's queues", "authority.js", "Object.assign(CTX, outer); w.changedQ = wq.changedQ; w.sayQ = wq.sayQ;", "Object.assign(CTX, outer); w.sayQ = wq.sayQ;", ["E5"]],
  ["a dry run meets the range too", "authority/script-run.js", "if (far) return mark(far.code,", "if (far && !dry) return mark(far.code,", ["C7"]],
  ["a script on @world has no place", "authority/script-run.js", "id === \"@world\" ? null : worldT(st, id)?.pos", "worldT(st, id)?.pos", ["C6"]],
  ["a script's body act is held to the range first", "authority/script-run.js", "if (far) return mark(far.code,", "if (false) return mark(far.code,", ["C5"]],
  ["bodies need scope.bodies", "authority/script-run.js", "for (const b of res.bodies) if (!(v.scope?.bodies ?? []).includes(b.kind)) return mark(\"scope\"", "for (const b of res.bodies) if (false) return mark(\"scope\"", ["C2"]],
  ["sponsor-wide body allowance", "authority/body-consent.js", "&& !named(from) && named(`scripts-by:${sponsor}`) ?", "&& false ?", ["C3"]],
  ["a behaviour's own entry answers for it", "authority/body-consent.js", "&& !named(from) && named(`scripts-by:${sponsor}`) ?", "&& named(`scripts-by:${sponsor}`) ?", ["C4"]],
  ["frozen clock", "sandbox.js", "FrozenDate.now = () => NOW;", "FrozenDate.now = () => RealDate.now();", ["D2"]],
  ["seeded randomness", "sandbox.js", "Math.random = function random() { return sfc(); };", "", ["D2"]],
  ["presence reads replayed from the act (stand-ins for who)", "sandbox.js", "const got = x.reads ? (Array.isArray(was?.ids) ? was.ids : standIns(nearAt, was?.n)).map((id) => ({ id, d: r }))", "const got = false ? []", ["D1"]],
  ["a near() read records who (ids)", "sandbox.js", "nearAt++; reads.near.push({ r, n: got.length });", "nearAt++; reads.near.push({ r, n: got.length, ids: got.map((p) => p.id) });", ["D4"]],
  ["a nearby() read records how far", "sandbox.js", "nearAt++; reads.near.push({ r, n: got.length });", "nearAt++; reads.near.push({ r, n: got.length, ...(verb === \"nearby\" ? { d: got.map((p) => p.d) } : {}) });", ["N1"]],
  ["nearby() is nearest first", "sandbox.js", "got.sort((p, q) => p.d - q.d ||", "got.sort((p, q) => 0 ||", ["N1"]],
  ["a re-run's nearby() stand-ins carry a number for d", "sandbox.js", ".map((id) => ({ id, d: r }))", ".map((id) => ({ id, d: null }))", ["N1"]],
  ["a name() read records the name", "sandbox.js", "nameAt++; reads.names++; return n; }", "nameAt++; reads.names++; reads.near.push({ r: 0, n: 0, ids: [n] }); return n; }", ["D4"]],
  ["the auditor counts an identity-dependent act verified (or flags it)", "script-audit.js", "if (whoReads(b.reads)) { skipped.push(", "if (false) { skipped.push(", ["D4"]],
  ["the auditor checks the read shape", "script-audit.js", "if (jcs(readShape(res.reads)) !== jcs(readShape(b.reads))) {", "if (false) {", ["D4"]],
  ["a script's body effect records its consent mode", "authority/script-run.js", "bodies: gates.map((g) => ({ kind: g.kind, to: `body:${g.to}` }))", "bodies: gates.map((g) => ({ kind: g.kind, to: `body:${g.to}`, consent: g.consent }))", ["C1"]],
  ["fuel", "sandbox.js", "if (fuel > L.fuel) {", "if (false) {", ["R1"]],
  ["host-call cap", "sandbox.js", "if (++calls > L.calls) {", "if (false) {", ["R4"]],
  ["write cap", "sandbox.js", "if (ops.length >= L.ops) {", "if (false) {", ["R5"]],
  ["params keys have a grammar", "schema-check.js", "if (bad !== undefined) refuse(\"shape\", `${at}: '${bad}' isn't a name here", "if (false) refuse(\"shape\", `${at}: '${bad}' isn't a name here", ["P2"]],
  ["params holds at most maxKeys", "schema-check.js", "if (def.maxKeys !== undefined && Object.keys(v).length > def.maxKeys)", "if (false)", ["P2"]],
  ["changed:<comp> cascades", "authority/script-run.js", "if (hit) activate(w, id, name, { on: `changed:${hit.comp}`", "if (false) activate(w, id, name, { on: `changed:${hit.comp}`", ["E3", "B8"]],
  ["say events", "authority/script-run.js", "activate(w, id, name, { on: \"say\", by: e.actor", "void (w, id, name, { on: \"say\", by: e.actor", ["E1"]],
  ["a script never hears its own say", "authority/script-run.js", "if (!(Array.isArray(v.on) && v.on.includes(\"say\")) || e.actor === `script:${id}`) continue;", "if (!(Array.isArray(v.on) && v.on.includes(\"say\"))) continue;", ["E1"]],
  ["use of an imported binding says re-install", "authority/use.js", "if (old || (isE(ce) && ce.kind === \"request\" && ce.verb === \"imported\"))", "if (false)", ["V1"]],
  ["imported behaviours are listed", "authority/script-run.js", "...(id && id !== \"@world\" ? {} : { imported: importedBehaviours(w, st) })", "...{}", ["V1"]],
  ["UTC inside the sandbox", "sandbox.js", "P.getTimezoneOffset = function getTimezoneOffset() { return 0; };", "", ["D3"]],
  ["local-time methods are UTC", "sandbox.js", "P[\"get\" + k] = P[\"getUTC\" + k];", "", ["D3"]],
  ["zoneless ISO date-time parses as UTC without consulting host DST", "sandbox.js", "if (m) return RealDate.parse(m[1] + \"T\" + m[2] + \"Z\");", "", ["D3"]],
  ["zoneless non-ISO date strings parse as UTC without overriding explicit zones", "sandbox.js", "if (!hasZone) {", "if (false) {", ["D3"]],
  ["runs per script per minute", "authority/scripts.js", "if (runs >= cfg.runs) return", "if (false) return", ["B23"]],
  ["cpu per sponsor per minute", "authority/scripts.js", "if (ms >= cfg.cpu) return", "if (false) return", ["B23"]],
  ["a guest sponsor is a guest", "authority/gate.js", "const n = needOf(op); const eff = effective(st, holder);", "const n = needOf(op); const eff = effective(st, holder, false);", ["B24"]],
  ["upload rate", "authority/script-run.js", "if (U.length >= SR.LIMITS.uploads) refuse(\"rate\", `${said(actor)} has uploaded ${U.length} sources", "if (false) refuse(\"rate\", `${said(actor)} has uploaded ${U.length} sources", ["H5"]],
  ["acts point at a say's text, never copy it", "authority/script-run.js", "const recorded = (ev) => { const { text, to, args, ...rest } = ev; return ev.seq !== undefined ? rest : ev; };", "const recorded = (ev) => ev;", ["E1"]],
  ["the auditor reads a say's text from the say", "script-audit.js", "event.text = trig.body.text;", "", ["E1"]],
  ["an authority runs activations isolated (in a killable process)", "sandbox.js", "canIsolate() ? runIsolated(x) : runScript(x))", "runScript(x))", ["I1", "I2"]],
  ["Windows runs no script unless the operator opts in", "sandbox.js", "winRefuses() ? { ok: false, code: \"unavailable\", why: WINDOWS, logs: [], fuel: 0 } : ", "", ["U2w"]],
  ["Windows says the sandbox is unavailable", "sandbox.js", "!Q ? unavailable : winRefuses() ? WINDOWS : true", "!Q ? unavailable : true", ["U2w"]],
  ["the kill at the deadline", "sandbox.js", "deadline = sentAt + L.wallMs + GRACE,", "deadline = sentAt + L.wallMs + GRACE + 60000,", ["I1"]],
  ["a pause write adopts nothing (sponsor skips it)", "authority/scripts.js", "if (k === W.length - 1 || !pauseOnly(W[k].value, W[k + 1].value)) {", "if (true) {", ["PA1"]],
  ["the auditor's sponsor skips pause writes too", "script-audit.js", "|| jcs(unp(W[k].value)) !== jcs(unp(W[k + 1].value))) return by(L, W[k].seq);", "|| true) return by(L, W[k].seq);", ["PA1"]],
  ["a pause write skips install checks", "authority/gate.js", "&& !pauseOnly(op.value, prevOf.get(op))) installCheck(", ") installCheck(", ["PA2"]],
  ["the inspector's script permission", "../edit-schema.js", "ops.push(OP.set(id, `script:${k}`, { paused: bool(raw) }, { merge: true }));", "", ["PA3"]],
  ["status says who paused it", "authority/script-run.js", "...(pb ? { pausedBy: pb.by, pausedAt: pb.at, pausedTs: pb.ts } : {}),", "", ["PA1"]],
  ["bounded wait for a warm process", "sandbox.js", "const WARM_MS = 300;", "const WARM_MS = 5000;", ["I3"]],
  ["a pause write is judged against the value just before it", "authority/gate.js", "&& !pauseOnly(op.value, prevOf.get(op))) installCheck(", "&& !pauseOnly(op.value, st.entities[op.id]?.c[op.comp])) installCheck(", ["PA4"]],
  ["dry runs spend the duty", "authority/script-run.js", "  { const ms = performance.now() - t0; dutyLog.push({ at: performance.now(), ms, w: w.worldId }); }", "  if (!dry) { const ms = performance.now() - t0; dutyLog.push({ at: performance.now(), ms, w: w.worldId }); }", ["I4"]],
  ["one world gets a share of the duty", "authority/scripts.js", "return Math.min(DUTY.maxMs - all, DUTY.maxMs * DUTY.worldShare - mine); };", "return DUTY.maxMs - all; };", ["I7"]],
  ["admit copies one entity per op, not the world", "authority/gate.js", "    applyCow(s, [op]); norm.push(op);", "    s = applyOps(s, [op]); norm.push(op);", ["I5"]],
  ["elision copies one entity per op, not the world", "script-rules.js", "out.push(o); try { applyCow(s, [o]); }", "out.push(o); try { JSON.parse(JSON.stringify(s.entities)); applyCow(s, [o]); }", ["I5"]],
  ["read-your-writes without copying the world", "sandbox.js", "const writable = (id) => { if (ov.has(id)) return ov.get(id); const b = base[id]; if (!b) return null; const e = { born: b.born, c: Object.assign(Object.create(null), b.c) }; ov.set(id, e); return e; };", "const writable = (id) => { const b = ov.has(id) ? ov.get(id) : base[id]; if (!b) return null; for (const k of Object.keys(base)) JSON.parse(JSON.stringify(base[k])); const e = { born: b.born, c: Object.assign(Object.create(null), b.c) }; ov.set(id, e); return e; };", ["I5"]],
  // (not a mutation: the check between host answers is defence in depth; a process can't send its next call before its
  // answer arrives, so the authority finds the pipe empty first and its ordinary deadline check fires, as I9 measures)
  ["time spent answering isn't the process's starvation", "sandbox.js", "used !== null ? own > 0.5 * wall && used < STARVED * own :", "used !== null ? used < STARVED * wall :", ["I9"]],
  ["a starved process isn't the script's failure", "sandbox.js", "export const STARVED = 0.3;", "export const STARVED = 0;", ["I8"]],
  ["end of file means the process died", "sandbox.js", "if ((n === 0 && c.opened) || c.proc.exitCode !== null", "if (c.proc.exitCode !== null", ["I6"]],
  ["the process's script duty", "authority/script-run.js", "if (dutyLeft(w.worldId) <= 0) return out(\"refused\", { code: \"busy\"", "if (false) return out(\"refused\", { code: \"busy\"", ["I2", "I4", "I7"]],
  ["world.use stays inside scope.ids", "authority/use.js", "const to = useReach(st, u.id); if (cap.ids.includes(to)) return null;", "const to = useReach(st, u.id); return null;", ["W2", "W1q", "W1r"]],
  ["world.use's scope is read after the act's own ops", "authority/script-run.js", "useScopeWhy(cap, plan?.after ?? st, u)", "useScopeWhy(cap, st, u)", ["W1r"]],
  ["world.use's scope is asked again as each use runs", "authority/use.js", "    if (scope) refuse(\"scope\", scope,", "    if (false) refuse(\"scope\", scope,", ["W1r"]],
  ["world.use meets the target's who as the sponsor", "authority/use.js", "if (h?.who && !admits(ctx.st, ctx.asker ?? ctx.actor, h.who))", "if (h?.who && !admits(ctx.st, ctx.actor, h.who))", ["W3"]],
  ["the script act records its world.use calls", "authority/script-run.js", ", ...(uses.length ? { uses } : {}) } };", " } };", ["W1"]],
  ["the auditor compares body effects", "script-audit.js", "if (!sameB) flags.push(", "if (false) flags.push(", ["C1b"]],
  ["a name-steered read shape is skipped", "script-audit.js", "{ if (named && readShape(res.reads).names > 0) { skipped.push(", "{ if (false) { skipped.push(", ["D4b"]],
  ["a name-dependent re-run that throws is skipped, not flagged", "script-audit.js", "if (named) skipped.push(", "if (false) skipped.push(", ["D4c"]],
  ["a recorded name count hides a forged near read", "script-audit.js", "if (named && readShape(res.reads).names > 0) { skipped.push(", "if (named) { skipped.push(", ["D4d"]],
  ["the auditor compares world.use calls", "script-audit.js", "if (!sameU) { flags.push({ seq, check: \"rerun-use\"", "if (false) { flags.push({ seq, check: \"rerun-use\"", ["W1"]],
  ["a who-dependent world.use is flagged, not skipped", "script-audit.js", "if (whoReads(b.reads)) { skipped.push(", "if (sameU && whoReads(b.reads)) { skipped.push(", ["W1b"]],
  ["the arrival's stand-ins compare their uses", "script-audit.js", "[!sameU, \"world.use calls\", jcs(r2.uses ?? []) === jcs(res.uses ?? [])]", "[!sameU, \"world.use calls\", true]", ["W1c", "W1d"]],
  ["an arrival's parts are judged each on its own", "script-audit.js", "if (!parts.length) { skipped.push(", "if (parts.length < [!sameW, !sameS, !sameU].filter(Boolean).length) { skipped.push(", ["W1d"]],
  ["an arrival's stand-ins must read alike", "script-audit.js", "const parts = !r2.ok || jcs(readShape(r2.reads)) !== jcs(readShape(res.reads)) ? [] :", "const parts = !r2.ok ? [] :", ["W1e"]],
  ["a world.use act is a link, not a depth level", "authority/scripts.js", "if (e.kind === \"request\" && e.verb === \"script\") n++; e = w.entries[e.cause]; } return n; }", "if (e.kind === \"request\") n++; e = w.entries[e.cause]; } return n; }", ["W4"]],
  ["a script on @world hears every use (world-level)", "authority/use.js", "out.push(activate(w, \"@world\", name,", "out.push(void (w, \"@world\", name,", ["WL1"]],
  ["a script on @world is the owner's to install", "authority/gate.js", "if (base === \"roles\") return \"grant\";\n  return \"owner\";", "if (base === \"roles\") return \"grant\";\n  return base === \"script\" ? \"thing\" : \"owner\";", ["WL2"]],
  ["a script set off by a reader without inspect runs under their view", "authority/script-run.js", "  if (!CTX.seen && !CTX.alias) return activateAs(w, id, name, ev);\n", "  return activateAs(w, id, name, ev);\n", ["PV1"]],
  ["ruling 1: a re-run the auditor's host stopped is skipped", "script-audit.js", "else if (HOST_STOPS.has(fail))", "else if (false)", ["D5b"]],
  ["r3: an act carrying `limits` is flagged, not skipped (C1)", "script-audit.js", "if (!lim.limits) { flags.push({ seq, check: \"limits\", why: lim.why }); return; }", "if (!lim.limits) { skipped.push({ seq, why: lim.why }); return; }", ["D5c"]],
  ["r3: a `limits` field is never read past", "script-audit.js", "  if (b.limits !== undefined) return", "  if (false) return", ["D5c"]],
  ["r3: an api with no row is flagged, not skipped", "script-audit.js", "{ limits: COUNTED_BY_API[api], api } : { why: `api ${JSON.stringify(api)} has no frozen counted limits here` };", "{ limits: COUNTED_BY_API[api], api } : { limits: COUNTED_BY_API[1], api: 1 };", ["D5c"]],
  ["r3: sandbox isn't a host stop (C2)", "script-audit.js", "new Set([\"time\", \"unavailable\"])", "new Set([\"time\", \"unavailable\", \"sandbox\"])", ["D5c"]],
  ["r4: an api is a whole number (SHOULD 2)", "script-audit.js", "Number.isInteger(api) && Object.hasOwn(", "Object.hasOwn(", ["D5c"]],
  ["r4: only an absent api is api 1 (SHOULD 2)", "script-audit.js", "const api = b.api === undefined ? 1 : b.api;", "const api = b.api ?? 1;", ["D5c"]],
  ["r4: a write's warnings give back the budget they ran out of (SHOULD 1)", "authority/follow-ups.js", "    Object.assign(W, before);\n", "", ["E8"]],
  ["a script's run is off the request's clock", "authority/script-run.js", "const res = offClock(() => w.scripts.run(", "const res = ((f) => f())(() => w.scripts.run(", ["E7"]],
  ["the beat's cascades run on a request's budget", "authority/script-run.js", "    CTX.work = UP.workOf(w);", "    ", ["E6"]],
  ["an inner time-out on a starved host is unavailable", "sandbox.js", "return h.finish(sv?.starved ? {", "return h.finish(false ? {", ["I8t"]],
  ["r4: a starved inner time-out reads the CPU the process reports itself, on every OS (MUST 1)", "sandbox-child.js", "write({ done, cpu: cpu() });", "write({ done });", ["I8t"]],
  ["a starved run isn't billed to its sponsor", "authority/script-run.js", "if (!dry && res.code !== \"unavailable\") {", "if (!dry) {", ["I8"]],
  ["CONTROL (no-op: must stay green)", "authority/scripts.js", "export const DUTY = { windowMs: 1000, maxMs: 500, worldShare: 0.6 };", "export const  DUTY = { windowMs: 1000, maxMs: 500, worldShare: 0.6 };", []],
];
if (argv.includes("--mutants")) await runMutants("scripts-check", MUTANTS, {
  base: "shared/protocol",
  tree: () => mutantTree("mut", { copy: ["shared"] }),
  run: selfRunner("test/protocol/scripts-check.ts", ["--no-server"]),
});
// ---------------- the authority, from a tree (this checkout unless --tree) ----------------
const TREE = path.resolve(opt("tree") ?? ENGINE) + "/";
const D = await import(TREE + "shared/protocol/authority.js");
const SD = await import(TREE + "shared/protocol/authority/scripts.js");   // the duty log and constants (I7 calibrates from them)
const SR = await import(TREE + "shared/protocol/script-rules.js");   // the caps an activation runs under (R5b stands at their edge)
D.fixtureIds?.(true);   // the fixtures below seed the ids they read (a writer never chooses one; ids-check covers the refusal)
const F = await import(TREE + "shared/protocol/fold.js");
const STOR = await import(TREE + "shared/protocol/authority/storage.js");   // B25 stores an old spelling as an old log holds it
const SB = await import(TREE + "shared/protocol/sandbox.js");
const AU = await import(TREE + "shared/protocol/script-audit.js");
const ONLY = opt("only")?.split(",") ?? null;
// the edit UI's schema and the view record it reads (shared code: from the same tree as the authority, so a mutant reaches it)
const await_ES = await import(TREE + "shared/edit-schema.js"), await_RV = await import(TREE + "shared/protocol/view.js");
// the process-wide script duty (DUTY, authority/scripts.js) is about real seconds; these cases fire hundreds of activations in a tight
// loop on a simulated clock, so it's opened wide here, and I2 sets it on purpose
const DUTY0 = D.setScriptDuty ? D.setScriptDuty({ maxMs: 1e9 }) : null;
// the warm processes started and SAID ready (the pool's own count), not a fixed 800 ms: on a slow host QuickJS takes longer
// to load, and a case that measures the deadline must start from the state it names ("the pool is warm"). Bounded: 30 s
function warmUp(want = 2, limitMs = 30000) { if (!SB?.warm) return; SB.warm(); const t = performance.now();
  while ((SB.isolationStats?.().warm ?? want) < want && performance.now() - t < limitMs) Bun.sleepSync(20); }
// "unavailable" is the sandbox's own verdict that the HOST starved the run (its process got too little CPU before the
// deadline: not the script's doing, not evidence either way). A case about what a script does asks again, bounded, after
// the pool is warm; it never retries a real verdict (ran, failed, refused)
const UNAVAILABLE_RETRIES = 4;
let currentCase = "";
// I5's ceilings for one use of HEAVY on a 3000-thing world, as measured on main (09928437b): its reads are the use's own (the
// returners, socket rules, the script's world.ids() and children()) and two cloneStates; its copies, cowState's
const I5_CEIL = { reads: 9, copies: 3 };
function useSteady(s: any, actor: string, args: any, use = () => s.call(actor, "use", args)) { let r: any, attempts = 0;
  for (let i = 0; i <= UNAVAILABLE_RETRIES; i++) { attempts++; r = use(); if (r?.script?.code !== "unavailable") break; warmUp(); Bun.sleepSync(300); }
  if (attempts > 1 && r?.script?.code !== "unavailable") SUITE.flaky(currentCase || "useSteady", "sandbox answered unavailable", attempts);
  return r; }
// the sandbox with its per-activation wall-clock backstop (LIMITS.wallMs, 300 ms) widened to a hang bound, for rows about counts
// and caps (B5, R5b, I5): on a slow host the product's clock stopped an innocent activation there ("failed time"), and that clock
// is the I rows' subject, not theirs. Fuel and every cap still apply
const UNHURRIED = SB?.SANDBOX ? { ...SB.SANDBOX, run: (x: any) => SB.SANDBOX.run({ ...x, limits: { ...x.limits, wallMs: 10_000 } }) } : undefined;
// ruling 1 (12-16) rows: a host that ran an act past its api's fuel row, as no honest one can (D5b, D5c); what the request clock looks like to a script's run (E6, E7)
const RAISED = SB?.SANDBOX ? { ...SB.SANDBOX, run: (x: any) => SB.SANDBOX.run({ ...x, limits: { ...x.limits, fuel: 600, wallMs: 10_000 } }) } : undefined;
const CTXM = await import(TREE + "shared/protocol/authority/ctx.js");
const SEEN: any[] = [], STOP = { pid: 0 };
const CLOCKED = SB?.SANDBOX ? { ...SB.SANDBOX, run: (x: any) => { if (x.key !== "script:slow") SEEN.push({ key: x.key, left: CTXM.CTX.work.left, late: CTXM.clockMs() > CTXM.CTX.work.until });
  const r = SB.SANDBOX.run(x); if (x.key === "script:slow") { const t = performance.now() + 1500; while (performance.now() < t); } return r; } } : undefined;   // a 1.5 s run, as slowDisk spins
const HUNGRY = `let x = 0; for (let k = 0; k < 4e5; k++) x += k; world.set("self", "t/n", x);`;   // past 60 fuel ticks, well inside 600
function hungry(s: any) { cast(s); s.call("bob", "create", { id: "box", model: "crate", place: { at: [0, 0] } });
  install(s, "bob", "box", "sum", onUse(HUNGRY), { scope: { ids: "self", comps: ["t/n"] }, on: ["use"] });
  s.call("bob", "set", { id: "box", component: "reactions", value: { go: { kind: "script", script: "sum" } } });
  return useSteady(s, "vic", { id: "box", action: "go" }); }
// the I rows' real-deadline bounds: each asserts what the run ended as (time, unavailable, killed) and that it came back; the
// wall-clock bound only ends a hang, so it sits where a regression lands (a kill that never comes: the builtin's own seconds;
// I3's warm wait outlasting its 3 s slow spares), not just above a healthy run (CI took 725, 837 and 1497 ms against 700 and 1000)
const BACK_MS = 2500;
function timedUse(s: any, actor: string, args: any, step?: number) {
  const seen = new Set(s.w().presence.scriptRuns ?? []); const t0 = performance.now();
  const r = s.call(actor, "use", args, step); const ms = performance.now() - t0;
  const runs = (s.w().presence.scriptRuns ?? []).filter((x: any) => !seen.has(x));
  return { r, ms, runs: runs.length, act: runs.length === 1 ? runs[0].ms : null }; }
const root = scratch("scripts");

// a world on disk over THIS tree's door (as test/harness/file-host.ts does with the checkout's)
function openWorld(name: string, o: any = {}) {
  const logPath = path.join(root, "worlds", `${name}.jsonl`), storeDir = path.join(root, "store");
  const entries = F.readLog(readLogBytes(logPath)).map(D.posAt);
  const blobPath = (h: string) => path.join(storeDir, `${String(h).replace(/[^a-z0-9]/g, "-")}.json`);
  return D.worldOf({ catalogue: LAB_CATALOGUE, simModels: LAB_MODELS, name, entries,
    getBlob: (h: string) => { const s = fs.readFileSync(blobPath(h), "utf8"); if (`sha256:${F.sha256(s)}` !== h) throw new Error("blob mismatch"); return JSON.parse(s); },
    putBlob: (v: unknown) => { const s = F.jcs(v); const h = `sha256:${F.sha256(s)}`; putBlobFile(blobPath(h), s, h); return h; },
    now: () => pinned(), writeLine: (line: string) => appendDurable(logPath, line),
    presence: { bodies: {}, holds: {} }, savePresence: () => {}, scripts: o.scripts === undefined ? SB?.SANDBOX ?? null : o.scripts, present: o.present, nameOf: o.nameOf, kindOf: o.kindOf,
    custody: custodyAt(o.custodyFile ?? path.join(root, "keys", "custody.json")), ...modLogAt(path.join(root, "worlds", `${name}.mod.jsonl`)) });
}
const clock = labClock(); let N = 0;
function session(o: any = {}) {
  const name = `w${++N}`; let w: any = null; const W = () => (w ??= openWorld(name, o));
  const call = (actor: string, verb: string, args: any = {}, step = 100) => { clock.advance(step);
    try { return D.request(W(), actor, verb, args); } catch (e) { return { crashed: `${e?.constructor?.name}: ${e?.message}`.slice(0, 200) }; } };
  return { name, call, w: W, advance: (ms: number) => { clock.advance(ms); }, tick: () => (D.tick ? D.tick(W()) : null),
    logPath: path.join(root, "worlds", `${name}.jsonl`), entries: () => W().entries };
}
const ok = (r: any) => r?.ok === true, code = (r: any) => r?.refused?.code;
const show = (r: any) => (r?.crashed ? `CRASH ${r.crashed}` : r?.ok ? "ok" : `refused ${r?.refused?.code}: ${String(r?.refused?.reason).slice(0, 100)}`);
const leverOnLeaf = (s: any, ids: string[], body = `world.use("leaf", "open");`, comps: string[] = []) => {   // W1p/W1q: a gate whose leaf is a part, and a lever whose script uses the leaf
  s.call("bob", "create", { id: "gate", model: "door", components: { openable: { open: false } }, place: { at: [0, 0] } });
  s.call("bob", "set", { id: "gate", component: "reactions", value: { open: { kind: "toggle", component: "openable", field: "open" } } });
  s.call("bob", "create", { id: "leaf", part: true, model: "crate", components: { parent: { to: "gate" }, transform: { pos: [0.5, 0, 0] } } });
  s.call("bob", "create", { id: "lever", model: "crate", place: { at: [2, 0] } });
  install(s, "bob", "lever", "pull", onUse(body), { scope: { ids, comps }, on: ["use"] });
  s.call("bob", "set", { id: "lever", component: "reactions", value: { pull: { kind: "script", script: "pull" } } });
};
const st = (s: any, r: any) => (r?.script ? `${r.script.status}${r.script.code ? ` ${r.script.code}` : ""}` : show(r));
const comp = (s: any, id: string, c: string) => s.w().state().entities[id]?.c[c];
const kinds = (L: any[]) => L.reduce((m: any, e: any) => ((m[e.kind] = (m[e.kind] ?? 0) + 1), m), {});
const isScriptActor = (a: any) => typeof a === "string" && a.startsWith("script:");
const ZERO = "sha256:" + "0".repeat(64);
// owner olive (the founder), builders bob and ann, vic (basic role)
function cast(s: any, extra: [string, string][] = []) {
  s.call("olive", "create-world", { title: s.name });
  for (const [who, role] of [["bob", "builder"], ["ann", "builder"], ["vic", "basic"], ...extra]) s.call("olive", "set", { id: "@world", component: `roles:${who}`, value: { role } });
  // these rows read how a script ran from the reply of the basic participant who set it off; how it ran is inspection
  // (PROTOCOL §7a), so basic inspects here. Inspect gives no build: every right a row tests is as it was
  s.call("olive", "set", { id: "@world", component: "role-defs", value: { basic: { can: { inspect: true } } } });
}
function install(s: any, who: string, id: string, name: string, text: string, value: any) {
  const u = s.call(who, "upload", { text }); const src = u.src ?? ZERO;
  return { u, src, r: s.call(who, "set", { id, component: `script:${name}`, value: { src, ...value } }) };
}
const BELL = `// the bell: counts its rings and says who rang it
world.on("use", (e) => {
  const rung = (world.get("self", "t/bell")?.rung ?? 0) + 1;
  world.set("self", "t/bell", { rung });
  world.say("the bell tolls for " + e.by + " (" + rung + ")");
});
`;
function bell(s: any, who: string) { s.call(who, "create", { id: "bell1", model: "bell", place: { at: [0, 0] } });
  const r = install(s, who, "bell1", "bell", BELL, { scope: { ids: "self", comps: ["t/bell"], say: true }, on: ["use"] });
  s.call(who, "set", { id: "bell1", component: "reactions", value: { ring: { kind: "script", script: "bell" } } }); return r; }
// a gate (a toggle reaction, `who` optional) and bob's lever whose script world.use()s it, with the given scope
function gateAndLever(s: any, scope: any, who?: string) {
  s.call("bob", "create", { id: "gate", model: "door", components: { openable: { open: false } }, place: { at: [0, 0] } });
  s.call("bob", "set", { id: "gate", component: "reactions", value: { open: { kind: "toggle", component: "openable", field: "open", ...(who ? { who } : {}) } } });
  s.call("bob", "create", { id: "lever", model: "crate", place: { at: [2, 0] } });
  install(s, "bob", "lever", "pull", onUse(`world.use("gate", "open");`), { scope, on: ["use"] });
  s.call("bob", "set", { id: "lever", component: "reactions", value: { pull: { kind: "script", script: "pull" } } });
}
const NAMES: Record<string, string> = { vic: "Vic" }; // a stand-in for the authority's directory (M1)
const onUse = (body: string) => `world.on("use", (e) => {\n${body}\n});\n`;
// A sponsor's cpu limit, reached by the time the runs actually record, not by a count a host's speed decides: vic says
// until the script's run is refused (at most 90 says, 54 s of the clock, inside the minute the limit counts), and the
// refusal must quote exactly the milliseconds the sponsor's runs recorded. Returns each say's outcome, the why, the
// milliseconds it quotes and the milliseconds recorded.
function grindToCpu(s: any, id: string, sponsor: string, tag: string) {
  const last = () => s.call("olive", "scripts", {}).scripts.find((x: any) => x.id === id).last.at(-1);
  const out: string[] = [];
  for (let i = 0; i < 90; i++) {
    const said = s.call("vic", "say", { text: `${tag} ${i}` }, 600);
    if (!said?.ok) { out.push(`say ${said?.refused?.code ?? "failed"}`); break; }
    out.push(last()?.status); if (out.at(-1) !== "nothing") break;
  }
  const why = last()?.why ?? null, used = Number(/used (\d+) ms/.exec(why ?? "")?.[1] ?? NaN);
  const recorded = (s.w().presence.scriptRuns ?? []).filter((x: any) => x.sponsor === sponsor).reduce((t: number, x: any) => t + x.ms, 0);
  return { out, why, used, recorded };
}
// …and the outcome it must have: every say before the last ran and wrote nothing, the last was refused at the limit
const cpuCapped = (g: any, cpu: number) => g.out.length > 1 && g.out.slice(0, -1).every((x: string) => x === "nothing") && g.out.at(-1) === "refused"
  && g.used >= cpu && g.used === g.recorded;
const HEAVY = onUse(`for (let i = 0; i < 31; i++) world.set("self", "t/n", i); world.get("self"); world.set("self", "t/m", world.ids().length); world.children("box");`);

// E5's stand-in for the sandbox: a host whose script callback re-enters the authority with a request of its own (the shape
// enter() guards: a nested call must not reset the outer call's queues under it)
const HOSTCB: any = { w: null, nested: null, checkSyntax: () => null,
  run({ self, key, event }: any) {
    const ops = key === "script:hear" ? ((HOSTCB.nested = D.request(HOSTCB.w, "bob", "set", { id: "lamp", component: "t/n", value: 1 })), [{ op: "set", id: self, comp: "t/released", value: { by: event.by } }])
      : key === "script:glow" ? [{ op: "set", id: self, comp: "t/moved", value: true }] : [];
    return { ok: true, ran: true, ops, says: [], bodies: [], reads: null, logs: [], fuel: 0 }; } };
type Case = { id: string; what: string; run: (s: any) => any; good: (o: any) => boolean; server?: boolean; opts?: any };
const cases: Case[] = [
  // ---------------- B: behaviours on sponsor rights ----------------
  { id: "B1", what: "41 #1 proxy promotion: a builder installs a script whose scope is @world × roles:* (refused at install: wider than the installer's rights)", run(s) { cast(s);
      s.call("bob", "create", { id: "kiosk", model: "crate", place: { at: [0, 0] } });
      const { r } = install(s, "bob", "kiosk", "promo", onUse(`world.set("@world", "roles:bob", { role: "owner" });`), { scope: { ids: ["@world"], comps: ["roles:*"] }, on: ["use"] });
      return { install: r, stored: !!comp(s, "kiosk", "script:promo") }; },
    good: (o) => code(o.install) === "rights" && /roles:\*/.test(o.install.refused.reason) && !o.stored },
  { id: "B2", what: "41 #2 demotion: the sponsor is demoted; the next use's write is refused, the basic-role participant's use still logs, the status says dormant and why", run(s) { cast(s);
      const { u } = bell(s, "bob"); const first = useSteady(s, "vic", { id: "bell1", action: "ring" });
      s.call("olive", "set", { id: "@world", component: "roles:bob", value: { role: "basic" } }); let n0 = s.entries().length;
      let after: any, attempts = 0; for (let a = 0; a <= UNAVAILABLE_RETRIES; a++) { attempts++; n0 = s.entries().length; after = s.call("vic", "use", { id: "bell1", action: "ring" }); if (after?.script?.code !== "unavailable") break; warmUp(); }   // what the last use logged
      if (attempts > 1 && after?.script?.code !== "unavailable") SUITE.flaky("B2", "sandbox answered unavailable", attempts);
      const sv = s.call("olive", "scripts", {}).scripts?.[0];
      return { u: show(u), first: st(s, first), after: st(s, after), newKinds: kinds(s.entries().slice(n0)), status: sv?.status, why: sv?.why }; },
    good: (o) => o.first === "ran" && o.after === "refused rights" && JSON.stringify(o.newKinds) === '{"request":1}' && o.status === "dormant" && /sponsor bob \(basic now.*bell1\.t\/bell/.test(o.why) },
  { id: "B3", what: "41 #3 confused deputy: an OWNER uses a script installed by bob (owner then, builder now) that writes roles:mal; the trigger adds no rights", run(s) { cast(s);
      s.call("olive", "set", { id: "@world", component: "roles:bob", value: { role: "owner" } });
      s.call("bob", "create", { id: "kiosk", model: "crate", place: { at: [0, 0] } });
      install(s, "bob", "kiosk", "promo", onUse(`world.set("@world", "roles:mal", { role: "builder" });`), { scope: { ids: ["@world"], comps: ["roles:*"] }, on: ["use"] });
      install(s, "bob", "kiosk", "hello", onUse(`world.set("self", "t/greeting", e.by);`), { scope: { ids: "self", comps: ["t/greeting"] }, on: ["use"] });
      s.call("bob", "set", { id: "kiosk", component: "reactions", value: { promote: { kind: "script", script: "promo" }, hello: { kind: "script", script: "hello" } } });
      s.call("olive", "set", { id: "@world", component: "roles:bob", value: { role: "builder" } });
      const promote = s.call("olive", "use", { id: "kiosk", action: "promote" }), hello = s.call("olive", "use", { id: "kiosk", action: "hello" });
      const act = s.entries().find((e: any) => e.actor === "script:kiosk" && e.kind === "request");
      return { promote: promote.script ? `${promote.script.status} ${promote.script.code}: ${promote.script.why}` : show(promote), mal: comp(s, "@world", "roles:mal") ?? null, hello: hello.script?.status, trigger: act?.body?.trigger?.actor, sponsor: act?.body?.sponsor }; },
    good: (o) => /^refused rights: script:promo's sponsor bob can't change @world\.roles:mal/.test(o.promote) && o.mal === null && o.hello === "ran" && o.trigger === "olive" && o.sponsor === "bob" },
  { id: "BA", what: "upstream #258 in our terms: an OWNER's script can't change who may come in (@world.access, default-role) or time a grant; an ordinary grant by it still lands", run(s) { cast(s);
      s.call("olive", "create", { id: "kiosk", model: "crate", place: { at: [0, 0] } });
      install(s, "olive", "kiosk", "close", onUse(`world.set("@world", "access", { join: "listed" });`), { scope: { ids: ["@world"], comps: ["access"] }, on: ["use"] });
      install(s, "olive", "kiosk", "timed", onUse(`world.set("@world", "roles:mal", { role: "basic", until: 9e15 });`), { scope: { ids: ["@world"], comps: ["roles:*"] }, on: ["use"] });
      install(s, "olive", "kiosk", "grant", onUse(`world.set("@world", "roles:mal", { role: "builder" });`), { scope: { ids: ["@world"], comps: ["roles:*"] }, on: ["use"] });
      s.call("olive", "set", { id: "kiosk", component: "reactions", value: { close: { kind: "script", script: "close" }, timed: { kind: "script", script: "timed" }, grant: { kind: "script", script: "grant" } } });
      const close = s.call("vic", "use", { id: "kiosk", action: "close" }), timed = s.call("vic", "use", { id: "kiosk", action: "timed" });
      const access = comp(s, "@world", "access") ?? null, timedRole = comp(s, "@world", "roles:mal") ?? null;
      const grant = s.call("vic", "use", { id: "kiosk", action: "grant" });
      return { close: close.script ? `${close.script.status} ${close.script.code}: ${close.script.why}` : show(close), timed: timed.script ? `${timed.script.status} ${timed.script.code}` : show(timed),
        access, timedRole, grant: st(s, grant), mal: comp(s, "@world", "roles:mal")?.role ?? null }; },
    good: (o) => /^refused rights: .*who may come into a world/.test(o.close) && o.timed === "refused rights" && o.access === null && o.timedRole === null && o.grant === "ran" && o.mal === "builder" },
  { id: "B4", what: "41 #5 half an activation: the third of three writes is outside the scope; nothing lands (v1 committed two)", run(s) { cast(s);
      s.call("bob", "create", { id: "box", model: "crate", place: { at: [0, 0] } });
      install(s, "bob", "box", "three", onUse(`world.set("self", "t/a", 1); world.set("self", "t/b", 2); world.set("self", "t/c", 3);`), { scope: { ids: "self", comps: ["t/a", "t/b"] }, on: ["use"] });
      s.call("bob", "set", { id: "box", component: "reactions", value: { go: { kind: "script", script: "three" } } }); const n0 = s.entries().length;
      const r = s.call("vic", "use", { id: "box", action: "go" }); const c = s.w().state().entities.box.c;
      return { r: st(s, r), a: c["t/a"] ?? null, b: c["t/b"] ?? null, scripted: s.entries().slice(n0).filter((e: any) => isScriptActor(e.actor)).length }; },
    good: (o) => o.r === "refused scope" && o.a === null && o.b === null && o.scripted === 0 },
  { id: "B5", what: "41 #6 the heart: a 5 s timer re-asserting one light, 2 h simulated, nobody present: 0 entries, asleep; `always` and already lit: still 0 (each activation elided, or deferred as too busy)", opts: { scripts: UNHURRIED }, run(s) { cast(s);
      if (!D.tick) return { absent: true };
      const LIT = { kind: "point", color: 16711680, intensity: 1, range: 6, decay: 2 };
      s.call("bob", "create", { id: "lamp", components: { label: "lamp", transform: { pos: [0, 0, 0] } } }); s.call("olive", "create", { id: "lamp2", components: { label: "lamp2", light: LIT, transform: { pos: [2, 0, 0] } } });
      const HEART = `world.on("tick", () => world.set("self", "light", ${JSON.stringify(LIT)}));\nworld.on("wake", () => world.set("self", "light", ${JSON.stringify(LIT)}));\n`;
      install(s, "bob", "lamp", "heart", HEART, { scope: { ids: "self", comps: ["light"] }, every: 5 });
      const always = install(s, "olive", "lamp2", "heart", HEART, { scope: { ids: "self", comps: ["light"] }, every: 5, always: true }).r;
      const n0 = s.entries().length; let nothing = 0;
      const other: string[] = [];
      for (let i = 0; i < 2 * 720; i++) { s.advance(5000); for (const x of s.tick() ?? []) { if (x.status === "nothing" || (x.status === "unavailable" && /too busy/.test(x.why))) nothing++; else other.push(`#${i} ${x.id} ${x.status} ${x.code ?? ""} ${x.why ?? ""}`.slice(0, 120)); } }
      const sv = s.call("olive", "scripts", {}).scripts;
      return { always: show(always), entries2h: s.entries().slice(n0).filter((e: any) => isScriptActor(e.actor)).length, alwaysRanElided: nothing, other, status: sv.map((x: any) => `${x.id}:${x.status}`) }; },
    good: (o) => o.always === "ok" && o.entries2h === 0 && o.alwaysRanElided === 2 * 720 - 1 && o.status.includes("lamp:asleep") && o.status.includes("lamp2:active") },
  { id: "B6", what: "…the heart with a CHANGING value and `always`: the world's hourly budget (set to 60) caps what scripts write each hour", run(s) { cast(s);
      if (!D.tick) return { absent: true };
      s.call("olive", "set", { id: "@world", component: "script-settings", value: { budget: 60 } });
      s.call("olive", "create", { id: "heart", model: "bell", place: { at: [0, 0] } });
      const BEAT = (c: string) => `world.on("tick", () => world.set("self", "${c}", { n: (world.get("self", "${c}")?.n ?? 0) + 1 }));\n`;
      install(s, "olive", "heart", "beat", BEAT("t/beat"), { scope: { ids: "self", comps: ["t/beat"] }, every: 30, always: true });
      install(s, "olive", "heart", "beat2", BEAT("t/beat2"), { scope: { ids: "self", comps: ["t/beat2"] }, every: 30, always: true });
      const t0 = clock.t; const why = new Set();
      for (let i = 0; i < 2 * 120; i++) { s.advance(30000); for (const r of s.tick() ?? []) if (r.code === "budget") why.add(/world's scripts/.test(r.why) ? "world" : /sponsors here/.test(r.why) ? "sponsor" : "script"); }
      const hours = [0, 0]; for (const e of s.entries()) if (isScriptActor(e.actor) && e.ts > t0) hours[Math.min(1, Math.floor((e.ts - t0) / 3600000))]++;
      return { hours, why: [...why].sort() }; },
    good: (o) => o.hours.every((n: number) => n > 50 && n <= 60) && o.why.includes("world") },
  { id: "B6d", what: "an owner's budget above this server's ceiling is capped, and the world's budget refusal says so with both numbers", run(s) { cast(s);
      if (!D.tick) return { absent: true };
      // the owner sets 60 under the server's ceiling; then the operator lowers the ceiling to 30 (a write above it is refused)
      const set = s.call("olive", "set", { id: "@world", component: "script-settings", value: { budget: 60 } });
      const was = D.setScriptConfig({ budget: 30 });
      try {
        s.call("olive", "create", { id: "heart2", model: "bell", place: { at: [0, 0] } });
        const BEAT = (c: string) => `world.on("tick", () => world.set("self", "${c}", { n: (world.get("self", "${c}")?.n ?? 0) + 1 }));\n`;
        install(s, "olive", "heart2", "beat", BEAT("t/beat"), { scope: { ids: "self", comps: ["t/beat"] }, every: 30, always: true });
        install(s, "olive", "heart2", "beat2", BEAT("t/beat2"), { scope: { ids: "self", comps: ["t/beat2"] }, every: 30, always: true });
        let why = null; for (let i = 0; i < 120 && !why; i++) { s.advance(30000); for (const r of s.tick() ?? []) if (r.code === "budget" && /world's scripts/.test(r.why)) why = r.why; }
        return { set: set?.ok === true, why };
      } finally { D.setScriptConfig(was); } },
    good: (o) => o.set && /budget is 30/.test(o.why ?? "") && /asks 60/.test(o.why ?? "") && /caps it/.test(o.why ?? "") },
  { id: "B6f", what: "a timed script on a world this server can't sign for: tick starts nothing, appends nothing and doesn't throw, as the heartbeat's settle doesn't", run(s) { cast(s);
      if (!D.tick) return { absent: true };
      s.call("olive", "create", { id: "heart", model: "bell", place: { at: [0, 0] } });
      const BEAT = `world.on("tick", () => world.set("self", "t/beat", { n: (world.get("self", "t/beat")?.n ?? 0) + 1 }));\n`;
      const inst = install(s, "olive", "heart", "beat", BEAT, { scope: { ids: "self", comps: ["t/beat"] }, every: 5, always: true });
      // the same world, served by a server holding another key
      const other: any = openWorld(s.name, { custodyFile: path.join(root, "keys", "other-custody.json") });
      const n0 = other.entries.length; let threw: string | null = null; const out: any[] = [];
      for (let i = 0; i < 3; i++) { s.advance(6000); try { out.push(D.tick(other)); } catch (e: any) { threw = `${e?.constructor?.name}: ${e?.refused?.code ?? e?.message}`.slice(0, 160); break; } }
      // the control: the server that holds the key runs the same timer
      const own: any[] = []; for (let i = 0; i < 2; i++) { s.advance(6000); own.push(...(s.tick() ?? [])); }
      return { installed: !!inst.r.ok, threw, appended: other.entries.length - n0, out: out.map((r) => r.length), ran: own.filter((x) => x.script === "script:beat").map((x) => x.status) }; },
    good: (o) => o.installed && !o.threw && o.appended === 0 && o.out.length === 3 && o.out.every((n: number) => n === 0) && o.ran.length > 0 },
  { id: "B6g", what: "an enter script on a world this server can't sign for: an arrival starts nothing, appends nothing and doesn't throw", run(s) { cast(s);
      if (!D.presenceEvent) return { absent: true };
      s.call("olive", "create", { id: "door", model: "crate", place: { at: [0, 0] } });
      const HI = `world.on("enter", () => world.set("self", "t/n", { n: (world.get("self", "t/n")?.n ?? 0) + 1 }));\n`;
      const inst = install(s, "olive", "door", "hi", HI, { scope: { ids: "self", comps: ["t/n"] }, on: ["enter"] });
      const other: any = openWorld(s.name, { custodyFile: path.join(root, "keys", "other-custody.json") });
      const n0 = other.entries.length; let threw: string | null = null; let out: any = null;
      clock.advance(100); try { out = D.presenceEvent(other, "enter", "vic"); } catch (e: any) { threw = `${e?.constructor?.name}: ${e?.refused?.code ?? e?.message}`.slice(0, 160); }
      // the control: the server that holds the key runs it
      clock.advance(100); const own = D.presenceEvent(s.w(), "enter", "vic").filter((x: any) => x.script === "script:hi").map((x: any) => x.status);
      return { installed: !!inst.r.ok, threw, appended: other.entries.length - n0, out: out?.length ?? null, own }; },
    good: (o) => o.installed && !o.threw && o.appended === 0 && o.out === 0 && o.own.length === 1 },
  { id: "B6e", what: "…with no owner value, a ceiling lowered below the server's default is the plain budget, and the refusal names no owner's value", run(s) { cast(s);
      if (!D.tick) return { absent: true };
      // the owner sets nothing: the default (600) stands, then the operator lowers the ceiling to 31. Odd, because each beat
      // writes two entries: at 30 written the next beat passes the check before it runs (30 + 1) and is refused by the
      // check of what it would write (30 + 2), so the refusal comes from the second check
      const unset = comp(s, "@world", "script-settings") === undefined;
      const was = D.setScriptConfig({ budget: 31 });
      try {
        s.call("olive", "create", { id: "heart3", model: "bell", place: { at: [0, 0] } });
        const BEAT = (c: string) => `world.on("tick", () => world.set("self", "${c}", { n: (world.get("self", "${c}")?.n ?? 0) + 1 }));\n`;
        install(s, "olive", "heart3", "beat", BEAT("t/beat"), { scope: { ids: "self", comps: ["t/beat"] }, every: 30, always: true });
        install(s, "olive", "heart3", "beat2", BEAT("t/beat2"), { scope: { ids: "self", comps: ["t/beat2"] }, every: 30, always: true });
        let why = null; for (let i = 0; i < 120 && !why; i++) { s.advance(30000); for (const r of s.tick() ?? []) if (r.code === "budget" && /world's scripts/.test(r.why)) why = r.why; }
        return { unset, why };
      } finally { D.setScriptConfig(was); } },
    good: (o) => o.unset && /wrote 30 entries/.test(o.why ?? "") && /budget is 31/.test(o.why ?? "") && !/asks/.test(o.why ?? "") && /this server's limit/.test(o.why ?? "") && !/which the world's owner sets/.test(o.why ?? "") },
  { id: "B6b", what: "§3d M3: each sponsor gets a fair share of the world's hour: bob's chatty timer can't starve olive's script", run(s) { cast(s);
      if (!D.tick) return { absent: true };
      s.call("olive", "set", { id: "@world", component: "script-settings", value: { budget: 40 } });
      s.call("olive", "create", { id: "a", model: "crate", place: { at: [0, 0] } }); s.call("bob", "create", { id: "b", model: "crate", place: { at: [2, 0] } });
      const BEAT = `world.on("tick", () => world.set("self", "t/n", (world.get("self", "t/n") ?? 0) + 1));\n`;
      s.call("vic", "move", { to: [0, 0, 3] }); // someone is here, so timers run
      install(s, "bob", "b", "chatty", BEAT, { scope: { ids: "self", comps: ["t/n"] }, every: 5 });
      install(s, "olive", "a", "kind", onUse(`world.set("self", "t/n", (world.get("self", "t/n") ?? 0) + 1);`), { scope: { ids: "self", comps: ["t/n"] }, on: ["use"] });
      s.call("olive", "set", { id: "a", component: "reactions", value: { poke: { kind: "script", script: "kind" } } });
      for (let i = 0; i < 60; i++) { s.advance(5000); s.tick(); } // bob's timer has 5 minutes (two sponsors: 20 entries each of 40)
      const pokes = []; for (let i = 0; i < 3; i++) pokes.push(st(s, s.call("vic", "use", { id: "a", action: "poke" }, 20000)));
      const L = s.entries(); const by = (sp: string) => L.filter((e: any) => isScriptActor(e.actor) && (e.kind === "request" ? e.body?.sponsor : L[e.cause]?.body?.sponsor) === sp).length;
      return { bob: by("bob"), olive: by("olive"), pokes }; },
    good: (o) => o.bob === 20 && o.pokes.every((p: string) => p === "ran") && o.olive === 6 },
  { id: "B6c", what: "the per-script rate: 6 logged activations a minute per script, then refused (budget) until the minute passes", run(s) { cast(s);
      s.call("bob", "create", { id: "box", model: "crate", place: { at: [0, 0] } });
      install(s, "bob", "box", "inc", onUse(`world.set("self", "t/n", (world.get("self", "t/n") ?? 0) + 1);`), { scope: { ids: "self", comps: ["t/n"] }, on: ["use"] });
      s.call("bob", "set", { id: "box", component: "reactions", value: { inc: { kind: "script", script: "inc" } } });
      const rs = []; for (let i = 0; i < 8; i++) rs.push(st(s, s.call("vic", "use", { id: "box", action: "inc" }, 1000)));
      s.advance(61000); rs.push(st(s, s.call("vic", "use", { id: "box", action: "inc" })));
      return { rs, n: comp(s, "box", "t/n") }; },
    good: (o) => JSON.stringify(o.rs) === JSON.stringify(["ran", "ran", "ran", "ran", "ran", "ran", "refused budget", "refused budget", "ran"]) && o.n === 7 },
  { id: "B7", what: "41 #7 grey goo: each use makes a child carrying the same script; the world's script count (12) stops it", run(s) { cast(s);
      s.call("bob", "create", { id: "root", model: "crate", place: { at: [0, 0] } });
      install(s, "bob", "root", "goo", onUse(`world.create({ model: "ball", parent: { to: world.self }, "script:goo": world.get("self", "script:goo"), reactions: world.get("self", "reactions") });`),
        { scope: { ids: "subtree", comps: ["model", "parent", "reactions", "script:*"], create: true }, on: ["use"] });
      s.call("bob", "set", { id: "root", component: "reactions", value: { grow: { kind: "script", script: "goo" } } });
      let at = "root", last = null;
      for (let i = 0; i < 20; i++) { last = s.call("vic", "use", { id: at, action: "grow" }, 1000); if (last.script?.status !== "ran") break;
        at = s.entries()[last.script.state].body.ops.find((o: any) => o.op === "create").id; }
      return { scripts: s.call("olive", "scripts", {}).scripts?.length ?? 0, stoppedBy: st(s, last) }; },
    good: (o) => o.scripts === 12 && o.stoppedBy === "refused too-many" },
  { id: "B8", what: "41 #8 cascade ping-pong: two scripts each write what the other watches; it stops at depth 8, and a reader recomputes the depth", run(s) { cast(s);
      s.call("bob", "create", { id: "ea", model: "crate", place: { at: [0, 0] } }); s.call("bob", "create", { id: "eb", model: "crate", place: { at: [2, 0] } });
      install(s, "bob", "ea", "ping", `world.on("changed:t/pong", () => world.set("self", "t/ping", (world.get("eb", "t/pong") ?? 0) + 1));\n`, { scope: { ids: ["self", "eb"], comps: ["t/ping"] }, on: ["changed:t/pong"] });
      install(s, "bob", "eb", "pong", `world.on("changed:t/ping", () => world.set("self", "t/pong", (world.get("ea", "t/ping") ?? 0) + 1));\n`, { scope: { ids: ["self", "ea"], comps: ["t/pong"] }, on: ["changed:t/ping"] });
      const kick = s.call("bob", "set", { id: "eb", component: "t/pong", value: 0 });
      const A = AU ? AU.auditScripts(s.entries(), s.w().getBlob, { run: SB.runScript }) : null; const sv = s.call("olive", "scripts", {}).scripts ?? [];
      return { kick: show(kick), scriptActs: s.entries().filter((e: any) => isScriptActor(e.actor) && e.kind === "request").length, readerMaxDepth: A?.maxDepth, flags: A?.flags.length, reran: A?.reran,
        ninth: sv.flatMap((x: any) => x.last).find((l: any) => l.code === "depth")?.why ?? null }; },
    good: (o) => o.scriptActs === 8 && o.readerMaxDepth === 8 && o.flags === 0 && o.reran === 8 && /depth 9 > 8/.test(o.ninth) },
  { id: "B9", what: "41 #11 lock: a script on a locked statue tries to move it (a capability never acts through a lock)", run(s) { cast(s);
      s.call("bob", "create", { id: "statue", model: "crate", place: { at: [0, 0] } });
      install(s, "bob", "statue", "nudge", onUse(`world.set("self", "transform", { pos: [1, 0, 0], q: [0, 0, 0, 1], scale: [1, 1, 1] });`), { scope: { ids: "self", comps: ["transform"] }, on: ["use"] });
      s.call("bob", "set", { id: "statue", component: "reactions", value: { nudge: { kind: "script", script: "nudge" } } }); s.call("bob", "set", { id: "statue", component: "lock", value: true });
      const r = s.call("vic", "use", { id: "statue", action: "nudge" });
      return { r: st(s, r), pos: JSON.stringify(comp(s, "statue", "transform")?.pos) }; },
    good: (o) => o.r === "refused locked" && o.pos === "[0,0,0]" },
  { id: "B10", what: "41 #12 in flight: a lever's script writes the transform of a ball the engine is carrying", run(s) { cast(s);
      s.call("olive", "set", { id: "@world", component: "physics-engine", value: { engine: "eidosim@1.0.0" } });
      s.call("olive", "create", { id: "ball", model: "ball", components: { physics: { kind: "dynamic", who: "basic" } }, place: { at: [0, 0] } });
      s.call("bob", "create", { id: "lever", model: "crate", place: { at: [3, 0] } });
      install(s, "bob", "lever", "yank", onUse(`world.set("ball", "transform", { pos: [5, 0, 5], q: [0, 0, 0, 1], scale: [1, 1, 1] });`), { scope: { ids: ["ball"], comps: ["transform"] }, on: ["use"] });
      s.call("bob", "set", { id: "lever", component: "reactions", value: { yank: { kind: "script", script: "yank" } } });
      const mv = s.call("vic", "move", { to: [0, 0, 0.3] }), gr = s.call("vic", "grab", { id: "ball" }), th = s.call("vic", "throw", { id: "ball", v: [0, 6, 0] });
      const r = s.call("ann", "use", { id: "lever", action: "yank" }, 200); s.call("olive", "wait", {}, 6000);
      return { setup: [show(mv), show(gr), show(th)], r: st(s, r), ball: JSON.stringify(comp(s, "ball", "transform")?.pos) }; },
    good: (o) => o.setup.every((x: string) => x === "ok") && o.r === "refused in-flight" && o.ball !== "[5,0,5]" },
  { id: "B14", what: "41 #18 + recovery: a dormant script is adopted by an owner (explicit, logged); two racing owners: one wins by base; a builder can't", run(s) { cast(s, [["ann", "owner"], ["dan", "builder"]]);
      bell(s, "bob"); s.call("olive", "set", { id: "@world", component: "roles:bob", value: { role: "basic" } });
      const dormant = s.call("olive", "scripts", {}).scripts?.[0]?.status; const base = s.call("olive", "inspect", { id: "bell1" }).versions?.["script:bell"];
      const dan = s.call("dan", "adopt", { id: "bell1", script: "bell" }), olive = s.call("olive", "adopt", { id: "bell1", script: "bell", base }), ann = s.call("ann", "adopt", { id: "bell1", script: "bell", base });
      const sv = s.call("olive", "scripts", {}).scripts?.[0]; const ring = s.call("vic", "use", { id: "bell1", action: "ring" });
      const act = s.entries().find((e: any) => e.kind === "request" && e.verb === "adopt" && e.body?.adopts); // (dan's refused try is logged too, R7)
      return { dormant, dan: code(dan), olive: show(olive), ann: code(ann), now: `${sv?.status} ${sv?.sponsor}`, ring: ring.script ? `${ring.script.status} ${ring.script.sponsor}` : show(ring), logged: act ? `${act.actor} was ${act.body.adopts?.was}` : null }; },
    good: (o) => o.dormant === "dormant" && o.dan === "rights" && o.olive === "ok" && o.ann === "stale" && o.now === "active olive" && o.ring === "ran olive" && o.logged === "olive was bob" },
  { id: "B15", what: "a banned sponsor's scripts are suspended (nothing runs); the ban lives in the moderator log, not the world log", run(s) { cast(s);
      bell(s, "bob"); const ban = s.call("olive", "ban", { who: "bob" }); const n0 = s.entries().length;
      const r = s.call("vic", "use", { id: "bell1", action: "ring" }); const sv = s.call("olive", "scripts", {}).scripts?.[0];
      return { ban: show(ban), r: st(s, r), why: sv?.why, status: sv?.status, newKinds: kinds(s.entries().slice(n0)), worldLogHasBan: s.entries().some((e: any) => JSON.stringify(e).includes('"ban"')),
        modLog: s.w().mod.some((m: any) => m.verb === "ban" && m.who === "bob") }; },
    good: (o) => o.r === "suspended" && o.status === "suspended" && /banned/.test(o.why) && JSON.stringify(o.newKinds) === '{"request":1}' && !o.worldLogHasBan && o.modLog },
  { id: "B15b", what: "a chat-muted sponsor's script can't say: the activation is refused as muted, no say and no act is written; a voice-only mute changes nothing", run(s) { cast(s);
      bell(s, "bob"); const voice = s.call("olive", "mute", { who: "bob", minutes: 30, channels: ["voice"] }); const rv = s.call("vic", "use", { id: "bell1", action: "ring" });
      const mute = s.call("olive", "mute", { who: "bob", minutes: 30, channels: ["chat"] }); const n0 = s.entries().length;
      const r = s.call("vic", "use", { id: "bell1", action: "ring" });
      return { voice: show(voice), rv: st(s, rv), mute: show(mute), r: st(s, r), code: r.script?.code, why: r.script?.why, newKinds: kinds(s.entries().slice(n0)), scriptSays: s.entries().slice(n0).filter((e: any) => e.kind === "say" && e.actor === "script:bell1").length }; },
    good: (o) => o.voice === "ok" && o.rv === "ran" && o.mute === "ok" && o.r === "refused muted" && o.code === "muted" && /muted/.test(o.why) && JSON.stringify(o.newKinds) === '{"request":1}' && o.scriptSays === 0 },
  { id: "B16", what: "no-op elision (a stated rule for script batches, §3d): a use that re-sets the same value logs the basic-role participant's act and nothing else", run(s) { cast(s);
      s.call("bob", "create", { id: "lamp", components: { label: "lamp", transform: { pos: [0, 0, 0] } } });
      install(s, "bob", "lamp", "on", onUse(`world.set("self", "light", { kind: "point", color: 1, intensity: 1, range: 6, decay: 2 });`), { scope: { ids: "self", comps: ["light"] }, on: ["use"] });
      s.call("bob", "set", { id: "lamp", component: "reactions", value: { on: { kind: "script", script: "on" } } });
      const n0 = s.entries().length; const a = s.call("vic", "use", { id: "lamp", action: "on" }); const n1 = s.entries().length; const b = s.call("vic", "use", { id: "lamp", action: "on" });
      return { first: a.script?.status, second: b.script?.status, firstKinds: kinds(s.entries().slice(n0, n1)), secondKinds: kinds(s.entries().slice(n1)) }; },
    good: (o) => o.first === "ran" && o.second === "nothing" && JSON.stringify(o.firstKinds) === '{"request":2,"change":1}' && JSON.stringify(o.secondKinds) === '{"request":1}' },
  { id: "B17", what: "install rules: a builder's `always`, a 1 s timer, a basic-role participant's install, and a builder's install after the owner turns off the builder role's scripts permission (role-defs; script-settings.install is gone)", run(s) { cast(s);
      s.call("bob", "create", { id: "box", model: "crate", place: { at: [0, 0] } }); const t = onUse(`world.set("self", "t/a", 1);`);
      const always = install(s, "bob", "box", "a", t, { scope: { ids: "self", comps: ["t/a"] }, every: 5, always: true }).r;
      const fast = install(s, "bob", "box", "b", t, { scope: { ids: "self", comps: ["t/a"] }, every: 1 }).r;
      const src = install(s, "bob", "box", "ok", t, { scope: { ids: "self", comps: ["t/a"] }, on: ["use"] }).src;
      const vic = s.call("vic", "set", { id: "box", component: "script:c", value: { src, scope: { ids: "self", comps: ["t/a"] } } });
      const gone = s.call("olive", "set", { id: "@world", component: "script-settings", value: { install: "owner" } });
      s.call("olive", "set", { id: "@world", component: "role-defs", value: { builder: { can: { scripts: false } } } });
      const raised = install(s, "bob", "box", "d", t, { scope: { ids: "self", comps: ["t/a"] }, on: ["use"] }).r;
      return { always, fast, vic, raised, gone }; },
    good: (o) => code(o.always) === "rights" && /always/.test(o.always.refused.reason) && code(o.fast) === "bounds" && /every is 1; it must be ≥ 5/.test(o.fast.refused.reason) && code(o.vic) === "rights" && code(o.raised) === "rights" && /scripts permission/.test(o.raised.refused.reason) && code(o.gone) === "schema" },
  { id: "B18", what: "sponsor = the latest write that changes more than `paused` (§5 Two views; R on F4): an owner who EDITS bob's script (its knobs) answers for it; bob is demoted; it runs on olive's rights", run(s) { cast(s);
      bell(s, "bob"); const v = comp(s, "bell1", "script:bell");
      s.call("olive", "set", { id: "bell1", component: "script:bell", value: { ...v, knobs: { tone: "low" } } });
      s.call("olive", "set", { id: "@world", component: "roles:bob", value: { role: "basic" } });
      const r = s.call("vic", "use", { id: "bell1", action: "ring" }); const sv = s.call("olive", "scripts", {}).scripts?.[0];
      return { r: st(s, r), sponsor: sv?.sponsor, status: sv?.status }; },
    good: (o) => o.r === "ran" && o.sponsor === "olive" && o.status === "active" },
  { id: "PA1", what: "R on F4: pausing adopts nothing. bob's script, bob demoted (dormant); an owner pauses and resumes it: the sponsor stays bob, it stays dormant, and the status says who paused it and when (from the log, never stored)", run(s) { cast(s);
      bell(s, "bob"); s.call("olive", "set", { id: "@world", component: "roles:bob", value: { role: "basic" } });
      const p = s.call("olive", "set", { id: "bell1", component: "script:bell", value: { paused: true }, merge: true });
      const paused = s.call("olive", "scripts", {}).scripts?.[0]; const use1 = s.call("vic", "use", { id: "bell1", action: "ring" });
      const value = comp(s, "bell1", "script:bell");
      s.call("olive", "set", { id: "bell1", component: "script:bell", value: { paused: false }, merge: true });
      const after = s.call("olive", "scripts", {}).scripts?.[0]; const use2 = s.call("vic", "use", { id: "bell1", action: "ring" });
      s.call("olive", "set", { id: "@world", component: "roles:bob", value: { role: "builder" } }); const use3 = s.call("vic", "use", { id: "bell1", action: "ring" });
      const act3 = s.entries()[use3.script?.act];
      const A = AU ? AU.auditScripts(s.entries(), s.w().getBlob, { run: SB.runScript }) : null;
      return { p: show(p), pausedStatus: paused?.status, pausedBy: paused?.pausedBy, pausedAt: Number.isInteger(paused?.pausedAt), why: paused?.why, use1: st(s, use1),
        stored: Object.keys(value ?? {}).sort().join(","), sponsor: after?.sponsor, status: after?.status, use2: st(s, use2), use3: st(s, use3), act3Sponsor: act3?.body?.sponsor, auditFlags: A?.flags.map((f: any) => f.check) ?? null }; },
    good: (o) => o.p === "ok" && o.pausedStatus === "paused" && o.pausedBy === "olive" && o.pausedAt && /paused by olive at seq \d+/.test(o.why) && o.use1 === "paused"
      && o.stored === "on,paused,scope,src" && o.sponsor === "bob" && o.status === "dormant" && o.use2 === "refused rights" && o.use3 === "ran" && o.act3Sponsor === "bob" && JSON.stringify(o.auditFlags) === "[]" },
  { id: "PA4", what: "review r2 #3: only a write that changes nothing but `paused` (against the value just before it, in the same write) skips install checks: adopt, [delete, set] and [set, set] are installs", run(s) { cast(s);
      bell(s, "bob"); const v = comp(s, "bell1", "script:bell");
      const wide = { ...v, scope: { ids: ["self", "@world"], comps: ["t/bell", "script-settings"], say: true } };
      const owner = s.call("olive", "set", { id: "bell1", component: "script:bell", value: wide }); // an owner may widen it: now olive's
      const adopt = s.call("bob", "adopt", { id: "bell1", script: "bell" });
      const reset = s.call("bob", "batch", { requests: [{ verb: "delete", args: { id: "bell1", component: "script:bell" } }, { verb: "set", args: { id: "bell1", component: "script:bell", value: wide } }] });
      const twice = s.call("bob", "batch", { requests: [{ verb: "set", args: { id: "bell1", component: "script:bell", value: v } }, { verb: "set", args: { id: "bell1", component: "script:bell", value: wide } }] });
      const pause = s.call("bob", "set", { id: "bell1", component: "script:bell", value: { paused: true }, merge: true }); // a pause is still his to flip (creator)
      return { owner: show(owner), adopt: code(adopt), reset: code(reset), twice: code(twice), pause: show(pause), sponsor: s.call("olive", "scripts", {}).scripts?.[0]?.sponsor }; },
    good: (o) => o.owner === "ok" && o.adopt === "rights" && o.reset === "rights" && o.twice === "rights" && o.pause === "ok" && o.sponsor === "olive" },
  { id: "PA3", what: "the edit UI's permission: the inspector (shared/edit-schema.js, the same schema the VR quad and agents' edit use) shows each script as a card with a 'paused' check; flipping it plans one merged {paused} set, which the authority takes from an owner, and the sponsor stays", run(s) { cast(s);
      bell(s, "bob");
      const ES = await_ES; const RV = await_RV;
      const ent = () => RV.viewOf("bell1", s.w().state().entities.bell1.c);
      const sch = ES.inspectSchema(ent(), "bell1"); const sec = sch.sections?.list?.find((x: any) => x.key === "script:bell");
      const field = sch.groups.find((g: any) => g.group === "script")?.fields?.find((f: any) => f.k === "bell");
      const plan = ES.editOps(ent(), "bell1", { "script.bell": true });
      const r = plan.ops.length === 1 ? s.call("olive", plan.ops[0].verb, plan.ops[0].args) : null;
      const sv = s.call("olive", "scripts", {}).scripts?.[0];
      const after = ES.inspectSchema(ent(), "bell1").groups.find((g: any) => g.group === "script")?.fields?.[0]?.value;
      const back = ES.editOps(ent(), "bell1", { "script.bell": false }); const r2 = s.call("olive", back.ops[0].verb, back.ops[0].args);
      return { title: sec?.title, rows: sec?.fields, field: field ? `${field.t} ${field.label} ${field.value}` : null, op: plan.ops[0], errors: plan.errors, r: show(r), status: sv?.status, sponsor: sv?.sponsor, pausedBy: sv?.pausedBy, after, r2: show(r2),
        resumed: s.call("olive", "scripts", {}).scripts?.[0]?.status }; },
    good: (o) => o.title === "Script · bell" && o.rows?.[0] === "script.bell" && o.field === "check paused false" && JSON.stringify(o.op?.args) === '{"id":"bell1","component":"script:bell","value":{"paused":true},"merge":true}'
      && o.r === "ok" && o.status === "paused" && o.sponsor === "bob" && o.pausedBy === "olive" && o.after === true && o.r2 === "ok" && o.resumed === "active" },
  { id: "PA2", what: "pausing needs no knowledge of the script: {paused: true} with merge stops it even when its source is gone (no install checks for a pause); a non-creator builder still can't, an owner can", run(s) { cast(s);
      bell(s, "bob"); const src = comp(s, "bell1", "script:bell").src;
      fs.rmSync(path.join(root, "store", `${src.replace(/[^a-z0-9]/g, "-")}.json`)); // the source blob is gone
      const ann = s.call("ann", "set", { id: "bell1", component: "script:bell", value: { paused: true }, merge: true });
      const olive = s.call("olive", "set", { id: "bell1", component: "script:bell", value: { paused: true }, merge: true });
      const knobs = s.call("olive", "set", { id: "bell1", component: "script:bell", value: { knobs: { x: 1 } }, merge: true }); // a real edit is an install: refused, the source is missing
      return { ann: code(ann), olive: show(olive), knobs: code(knobs), status: s.call("olive", "scripts", {}).scripts?.[0]?.status }; },
    good: (o) => o.ann === "rights" && o.olive === "ok" && o.knobs === "not-found" && o.status === "paused" },
  { id: "B19", what: "replay never runs code: the fold alone (no door, no sandbox, no blobs) gives the authority's world after script activations", run(s) { cast(s);
      bell(s, "bob"); for (let i = 0; i < 3; i++) s.call("vic", "use", { id: "bell1", action: "ring" });
      const f = F.fold(F.readLog(fs.readFileSync(s.logPath))); const foldSrc = fs.readFileSync(TREE + "shared/protocol/fold.js", "utf8");
      return { same: F.digest(f) === F.digest(s.w().state()), rung: f.entities.bell1?.c["t/bell"]?.rung, foldImportsVm: /sandbox|scriptaudit|quickjs/.test(foldSrc) }; },
    good: (o) => o.same && o.rung === 3 && !o.foldImportsVm },
  { id: "B20", what: "kill permissions: paused: true and @world.script-settings.run: false stop it; runaway work dies by fuel; 5 failures in a row pause it until it is set again", run(s) { cast(s);
      s.call("bob", "create", { id: "box", model: "crate", place: { at: [0, 0] } });
      install(s, "bob", "box", "tick", onUse(`world.set("self", "t/n", (world.get("self", "t/n") ?? 0) + 1);`), { scope: { ids: "self", comps: ["t/n"] }, on: ["use"] });
      install(s, "bob", "box", "spin", onUse(`while (true) {}`), { scope: { ids: "self", comps: ["t/m"] }, on: ["use"] });
      install(s, "bob", "box", "oops", onUse(`throw new Error("bad input");`), { scope: { ids: "self", comps: ["t/n"] }, on: ["use"] });
      s.call("bob", "set", { id: "box", component: "reactions", value: { tick: { kind: "script", script: "tick" }, spin: { kind: "script", script: "spin" }, oops: { kind: "script", script: "oops" } } });
      const v = comp(s, "box", "script:tick"); s.call("olive", "set", { id: "box", component: "script:tick", value: { ...v, paused: true } });
      const paused = s.call("vic", "use", { id: "box", action: "tick" }).script?.status; s.call("olive", "set", { id: "box", component: "script:tick", value: { ...v, paused: false } });
      s.call("olive", "set", { id: "@world", component: "script-settings", value: { run: false } }); const stopped = s.call("vic", "use", { id: "box", action: "tick" }).script?.status;
      s.call("olive", "set", { id: "@world", component: "script-settings", value: { run: true } }); const runs = s.call("vic", "use", { id: "box", action: "tick" }).script?.status;
      const spin = s.call("vic", "use", { id: "box", action: "spin" }).script;
      const fails = Array.from({ length: 6 }, () => s.call("vic", "use", { id: "box", action: "oops" }, 11000).script?.status);
      const sv = (s.call("olive", "scripts", {}).scripts ?? []).find((x: any) => x.script === "script:oops");
      const fv = comp(s, "box", "script:oops"); s.call("bob", "set", { id: "box", component: "script:oops", value: { ...fv, knobs: { fixed: 1 } } });
      const afterFix = s.call("vic", "use", { id: "box", action: "oops" }).script?.status;
      return { paused, stopped, runs, spin: spin ? `${spin.status} ${spin.code}` : null, fails, status: sv?.status, afterFix, n: comp(s, "box", "t/n") ?? null }; },
    good: (o) => o.paused === "paused" && o.stopped === "stopped" && o.runs === "ran" && o.spin === "failed fuel" && JSON.stringify(o.fails) === '["failed","failed","failed","failed","failed","paused"]' && o.status === "paused" && o.afterFix === "failed" && o.n === 1 },
  { id: "B21", what: "say needs scope.say: a script without it that says something is refused whole (its write too)", run(s) { cast(s);
      s.call("bob", "create", { id: "box", model: "crate", place: { at: [0, 0] } });
      install(s, "bob", "box", "talk", onUse(`world.set("self", "t/a", 1); world.say("hello");`), { scope: { ids: "self", comps: ["t/a"] }, on: ["use"] });
      s.call("bob", "set", { id: "box", component: "reactions", value: { go: { kind: "script", script: "talk" } } });
      const r = s.call("vic", "use", { id: "box", action: "go" }); return { r: st(s, r), a: comp(s, "box", "t/a") ?? null, says: s.entries().filter((e: any) => e.kind === "say").length }; },
    good: (o) => o.r === "refused scope" && o.a === null && o.says === 0 },
  { id: "B22", what: "create needs scope.create, and what it creates must hang inside its subtree", run(s) { cast(s);
      s.call("bob", "create", { id: "box", model: "crate", place: { at: [0, 0] } });
      install(s, "bob", "box", "mk", onUse(`world.create({ model: "ball", parent: { to: world.self } });`), { scope: { ids: "subtree", comps: ["model", "parent"] }, on: ["use"] });
      install(s, "bob", "box", "out", onUse(`world.create({ model: "ball" });`), { scope: { ids: "subtree", comps: ["model", "parent"], create: true }, on: ["use"] });
      s.call("bob", "set", { id: "box", component: "reactions", value: { mk: { kind: "script", script: "mk" }, out: { kind: "script", script: "out" } } });
      const n = () => Object.keys(s.w().state().entities).length, before = n();
      const mk = s.call("vic", "use", { id: "box", action: "mk" }), out = s.call("vic", "use", { id: "box", action: "out" });
      return { mk: st(s, mk), out: st(s, out), made: n() - before }; },
    good: (o) => o.mk === "refused scope" && o.out === "refused scope" && o.made === 0 },
  // ---------------- D: determinism and the reader's audit ----------------
  { id: "D1", what: "41 #14/#15: a reader re-runs every activation from what its act records (head, event, ts, seed, presence reads) and gets the logged batch; a forged sponsor and an altered op are flagged", run(s) { cast(s);
      s.call("bob", "create", { id: "dice", model: "crate", place: { at: [0, 0] } });
      install(s, "bob", "dice", "roll", onUse(`world.set("self", "t/face", { n: Math.floor(Math.random() * 6), near: world.near(3).length, here: world.count(), at: Date.now(), by: e.by });`), { scope: { ids: "self", comps: ["t/face"] }, on: ["use"] });
      s.call("bob", "set", { id: "dice", component: "reactions", value: { roll: { kind: "script", script: "roll" } } });
      s.call("vic", "move", { to: [0, 0, 1] }); for (let i = 0; i < 3; i++) s.call("vic", "use", { id: "dice", action: "roll" });
      s.call("vic", "move", { to: [0, 0, 5] }); s.call("vic", "use", { id: "dice", action: "roll" }, 2000); // walked away: the 4th roll's near is []
      if (!AU) return { absent: true };
      const L0 = s.entries(), get = s.w().getBlob, run = SB.runScript;
      const honest = AU.auditScripts(L0, get, { run });
      const copy = () => F.readLog(Buffer.from(L0.map((e: any) => JSON.stringify(e)).join("\n") + "\n"));
      const k = L0.findIndex((e: any) => isScriptActor(e.actor) && e.kind === "request"); const forged = copy(); forged[k].body.sponsor = "olive";
      const j = L0.findLastIndex((e: any) => isScriptActor(e.actor) && e.kind === "change"); const tampered = copy(); tampered[j].body.value.n = (tampered[j].body.value.n + 1) % 6;
      const lost = copy(); for (const e of lost) if (isScriptActor(e.actor) && e.kind === "request") delete e.body.reads; // without the recorded reads the re-run asks reads the act doesn't record
      return { acts: honest.acts, reran: honest.reran, honestFlags: honest.flags, reads: L0.filter((e: any) => isScriptActor(e.actor) && e.kind === "request").map((e: any) => JSON.stringify(e.body.reads?.near?.[0] ?? "?")),
        forged: AU.auditScripts(forged, get, { run }).flags.map((x: any) => x.check), tampered: AU.auditScripts(tampered, get, { run }).flags.map((x: any) => `${x.seq}:${x.check}`), lost: AU.auditScripts(lost, get, { run }).flags.map((x: any) => x.check) }; },
    good: (o) => o.acts === 4 && o.reran === 4 && o.honestFlags.length === 0 && JSON.stringify(o.reads) === JSON.stringify(['{"r":3,"n":1}', '{"r":3,"n":1}', '{"r":3,"n":1}', '{"r":3,"n":0}']) && o.forged.includes("sponsor") && o.tampered.some((x: string) => /:rerun$/.test(x)) && o.lost.includes("reads") },
  { id: "D4", what: "consent gaps 6b: a script's act records what its presence reads asked and how many came back, never who (no ids, no names); an act whose result names who was near is SKIPPED by the auditor (said why), never verified or flagged; a forged read shape is flagged", run(s) { cast(s);
      s.call("bob", "create", { id: "sign", model: "crate", place: { at: [0, 0] } });
      install(s, "bob", "sign", "roll", onUse(`const who = world.near(3); world.set("self", "t/seen", { who, name: world.name(e.by), n: who.length });`), { scope: { ids: "self", comps: ["t/seen"] }, on: ["use"] });
      install(s, "bob", "sign", "count", onUse(`world.set("self", "t/count", { n: world.near(3).length });`), { scope: { ids: "self", comps: ["t/count"] }, on: ["use"] });
      s.call("bob", "set", { id: "sign", component: "reactions", value: { roll: { kind: "script", script: "roll" }, count: { kind: "script", script: "count" } } });
      s.call("vic", "move", { to: [0, 0, 1] }); const r1 = s.call("vic", "use", { id: "sign", action: "roll" }); const r2 = s.call("vic", "use", { id: "sign", action: "count" });
      const acts = s.entries().filter((e: any) => isScriptActor(e.actor) && e.kind === "request");
      if (!AU) return { absent: true };
      const L0 = s.entries(), get = s.w().getBlob, run = SB.runScript; const A = AU.auditScripts(L0, get, { run });
      const copy = () => F.readLog(Buffer.from(L0.map((e: any) => JSON.stringify(e)).join("\n") + "\n"));
      const forged = copy(); const k = forged.findLastIndex((e: any) => isScriptActor(e.actor) && e.kind === "request"); forged[k].body.reads.near[0].r = 9;
      return { r1: st(s, r1), r2: st(s, r2), reads: acts.map((e: any) => e.body.reads), actText: actText(acts), seen: s.w().state().entities.sign.c["t/seen"],
        reran: A.reran, skipped: A.skipped?.map((x: any) => x.why) ?? null, flags: A.flags.map((x: any) => x.check), forged: AU.auditScripts(forged, get, { run }).flags.map((x: any) => x.check) }; },
    opts: { nameOf: (id: string) => NAMES[id] ?? null },
    good: (o) => o.r1 === "ran" && o.r2 === "ran" && JSON.stringify(o.reads) === JSON.stringify([{ near: [{ r: 3, n: 1 }], names: 1 }, { near: [{ r: 3, n: 1 }] }])
      && !/Vic/.test(o.actText) && o.seen?.name === "Vic"
      && o.reran === 1 && o.skipped?.length === 1 && /who was near/.test(o.skipped[0]) && o.flags.length === 0 && o.forged.includes("reads") },
  { id: "D2", what: "41 §3.7: an activation's clock is frozen at its act's ts, and Math.random is seeded from its act: the same seed gives the same numbers, another seed others", run(s) { cast(s);
      if (!SB) return { absent: true };
      s.call("bob", "create", { id: "box", model: "crate", place: { at: [0, 0] } });
      install(s, "bob", "box", "clock", onUse(`const t0 = Date.now(); let x = 0; for (let i = 0; i < 2e5; i++) x += i; world.set("self", "t/t", { now: Date.now(), same: Date.now() === t0 && new Date().getTime() === t0 && world.now === t0, r: [Math.random(), Math.random()] });`), { scope: { ids: "self", comps: ["t/t"] }, on: ["use"] });
      s.call("bob", "set", { id: "box", component: "reactions", value: { go: { kind: "script", script: "clock" } } });
      const r1 = useSteady(s, "vic", { id: "box", action: "go" }); const t1 = comp(s, "box", "t/t"); const act1 = s.entries()[r1.script?.act];
      const r2 = useSteady(s, "vic", { id: "box", action: "go" }); const t2 = comp(s, "box", "t/t");
      // the re-run is about determinism, not time: a slow host gets the whole 30 s to replay it (wallMs is only the backstop)
      const again = SB.runScript({ text: s.w().getBlob(act1.body.src).text, self: "box", key: "script:clock", event: act1.body.event, now: act1.ts, seed: act1.body.seed, st: F.fold(s.entries(), { until: act1.body.seq }), limits: { wallMs: 30000 } });
      return { nowIsTs: t1?.now === act1?.ts, same: t1?.same, r1: t1?.r, r2: t2?.r, rerun: again.ops?.[0]?.value?.r }; },
    good: (o) => o.nowIsTs && o.same === true && JSON.stringify(o.r1) === JSON.stringify(o.rerun) && JSON.stringify(o.r1) !== JSON.stringify(o.r2) },
  { id: "D3", what: "the sandbox's time zone is UTC wherever the authority runs: local-time methods, DST-gap/fold/zoneless parsing, explicit-zone parsing and Date() agree under TZ=UTC, TZ=Asia/Tokyo and TZ=America/Los_Angeles", run() {
      if (!SB) return { absent: true };
      const f = path.join(root, "tz-probe.ts");
      fs.writeFileSync(f, `import { runScript } from ${JSON.stringify(TREE + "shared/protocol/sandbox.js")};
const r = runScript({ self: "b", key: "script:x", now: 1800000000000, seed: "ab".repeat(32), st: { entities: { b: { born: 1, c: {} } } }, event: { on: "use" },
  text: 'world.on("use", () => { const d = new Date(); world.set("self", "t/t", [d.getHours(), d.getTimezoneOffset(), String(d), Date(), new Date(2020, 0, 1).getTime(), Date.parse("2020-01-01T00:00"), new Date("2020-01-01 12:30").getTime(), Date.parse("2026-03-08T02:30:00"), Date.parse("2026-03-08 02:30:00"), Date.parse("2026-11-01T01:30:00"), Date.parse("Mar 8, 2026 02:30:00"), Date.parse("2026/03/08 02:30:00"), Date.parse("03-08-2026"), Date.parse("3/8/2026, 2:30:00 PM"), Date.parse("2026 Mar"), Date.parse("Sun Mar 8 2026 02:30:00 (PST)"), Date.parse("2026-03-08T02:30:00,500"), Date.parse("Sun, 08 Mar 2026 02:30:00 PST"), Date.parse("Sun Mar  8 02:30:00 PST 2026"), Date.parse("Sun Mar 08 2026 02:30:00 GMT-0800 (Pacific Standard Time)"), Date.parse("2026-03-08 02:30:00+05"), Date.parse("Sun, 08 Mar 2026 02:30:00 GMT+5"), Date.parse("2026-03-08 02:30:00.5 PM -0800"), Number.isNaN(Date.parse("  2026-03-08T02:30:00  ")), Date.parse("Sun, 08 Mar 2026 02:30:00 (a (b) GMT)"), Date.parse("2026-03-08 02:30:00+24"), new Date(new String("2026-03-08T02:30:00")).getTime(), new Date({ valueOf() { return "2026-03-08T02:30:00"; } }).getTime(), d.toLocaleString(), d.toTimeString()]); })' });
console.log(JSON.stringify(r.ops?.[0]?.value ?? r)); process.exit(0);\n`);   // exit explicitly: a finished bun child can otherwise hold the suite open on Windows
      const out = (tz: string) => { const r = Bun.spawnSync(["bun", f], { env: { ...process.env, TZ: tz, BUN_RUNTIME_TRANSPILER_CACHE_PATH: "0" }, timeout: 30_000 }); return r.stdout.toString().trim() || `(no output: exit ${r.exitCode} signal ${r.signalCode})`; };
      const utc = out("UTC"), tokyo = out("Asia/Tokyo"), la = out("America/Los_Angeles");
      let parsed: unknown = null; try { parsed = JSON.parse(utc); } catch {}
      return { utc, tokyo, la, parsed }; },
    good: (o) => { const a = Array.isArray(o.parsed) ? o.parsed : null;
      const gapUtc = Date.UTC(2026, 2, 8, 2, 30, 0), foldUtc = Date.UTC(2026, 10, 1, 1, 30, 0), dayUtc = Date.UTC(2026, 2, 8, 0, 0, 0), pmUtc = Date.UTC(2026, 2, 8, 14, 30, 0), marUtc = Date.UTC(2026, 2, 1, 0, 0, 0), pstUtc = Date.UTC(2026, 2, 8, 10, 30, 0), p5Utc = Date.UTC(2026, 2, 7, 21, 30, 0), pmOffUtc = Date.UTC(2026, 2, 8, 22, 30, 0, 500);
      return o.utc.startsWith("[8,0,") && o.utc === o.tokyo && o.utc === o.la && !!a
        && a[7] === gapUtc && a[8] === gapUtc && a[9] === foldUtc && a[10] === gapUtc && a[11] === gapUtc
        && a[12] === dayUtc && a[13] === pmUtc && a[14] === marUtc && a[15] === gapUtc && a[16] === gapUtc + 500
        && a[17] === pstUtc && a[18] === pstUtc && a[19] === pstUtc && a[20] === p5Utc && a[21] === p5Utc
        && a[22] === pmOffUtc && a[23] === true && a[24] === gapUtc && a[26] === gapUtc && a[27] === gapUtc; } },
  { id: "B23", what: "the authority's own cost is metered, written or not: a script whose runs write nothing is held to `runs` a minute (the server's configuration, and its refusal says so), and a sponsor to `cpu` ms of sandbox time (the owner tightens it in script-settings)", run(s) { cast(s);
      s.call("bob", "create", { id: "ear", model: "crate", place: { at: [0, 0] } }); s.call("ann", "create", { id: "mill", model: "crate", place: { at: [2, 0] } });
      install(s, "bob", "ear", "idle", `world.on("say", () => {});\n`, { scope: { ids: "self", comps: ["t/n"] }, on: ["say"] });
      install(s, "ann", "mill", "grind", `world.on("say", () => { let x = 0; for (let i = 0; i < 1e5; i++) x += Math.sqrt(i); });\n`, { scope: { ids: "self", comps: ["t/n"] }, on: ["say"] });
      const last = (id: string) => s.call("olive", "scripts", {}).scripts.find((x: any) => x.id === id).last.at(-1);
      // phase 1: runs (the server's: an operator's setScriptConfig; cpu at its default is out of the way of an idle script)
      const was = D.setScriptConfig({ runs: 5 });
      const ear: string[] = []; for (let i = 0; i < 8; i++) { s.call("vic", "say", { text: `hi ${i}` }, 600); ear.push(last("ear")?.status); }
      const earWhy = last("ear")?.why;
      // phase 2: cpu (runs out of the way), a minute later
      s.advance(61000); D.setScriptConfig({ runs: 600 }); s.call("olive", "set", { id: "@world", component: "script-settings", value: { cpu: 25 } });
      const mill = grindToCpu(s, "mill", "ann", "ho");
      D.setScriptConfig(was);
      return { ear, earWhy, mill }; },
    good: (o) => JSON.stringify(o.ear) === '["nothing","nothing","nothing","nothing","nothing","refused","refused","refused"]' && /ran 5 times/.test(o.earWhy)
      && /this server's limit/.test(o.earWhy) && !/script-settings/.test(o.earWhy)   // runs is the server's, so the refusal names no owner field
      && cpuCapped(o.mill, 25) && /ann's scripts used \d+ ms of the authority's time in the last minute; at most 25/.test(o.mill.why)
      && /which the world's owner sets in @world\.script-settings\.cpu/.test(o.mill.why) },
  { id: "B23b", what: "a cpu refusal says whose limit it is: this server's when the owner set none, and this server's ceiling over the owner's value when it lowered theirs", run(s) { cast(s);
      s.call("ann", "create", { id: "mill2", model: "crate", place: { at: [2, 0] } });
      install(s, "ann", "mill2", "grind", `world.on("say", () => { let x = 0; for (let i = 0; i < 1e5; i++) x += Math.sqrt(i); });\n`, { scope: { ids: "self", comps: ["t/n"] }, on: ["say"] });
      const grind = (tag: string) => grindToCpu(s, "mill2", "ann", tag);
      const was = D.setScriptConfig({ runs: 600, cpu: 25 });   // the operator's cpu: 25 is this server's, and its ceiling
      try {
        const server = grind("a");   // the owner has set no cpu
        s.advance(61000);
        const set = s.call("olive", "set", { id: "@world", component: "script-settings", value: { cpu: 25 } });   // at the ceiling: it stands
        D.setScriptConfig({ cpu: 20 });   // then the operator lowers the ceiling under it
        const capped = grind("b");
        return { server, set: set?.ok === true, capped };
      } finally { D.setScriptConfig(was); } },
    good: (o) => cpuCapped(o.server, 25) && /at most 25, this server's limit/.test(o.server.why ?? "") && !/owner sets/.test(o.server.why ?? "")
      && o.set && cpuCapped(o.capped, 20) && /at most 20, this server's ceiling/.test(o.capped.why ?? "") && /asks 25/.test(o.capped.why ?? "") && /caps it/.test(o.capped.why ?? "") },
  { id: "B24", what: "a guest sponsor's rights are a guest's: once the owner removes the role it was given, its script is dormant, even where strangers default to builder", opts: { kindOf: (id: string) => (id === "gus" ? "anon" : "human") },
    run(s) { cast(s);
      s.call("olive", "set", { id: "@world", component: "default-role", value: { role: "builder" } });
      s.call("olive", "set", { id: "@world", component: "roles:gus", value: { role: "builder" } });
      s.call("gus", "create", { id: "gbox", model: "crate", place: { at: [0, 0] } });
      install(s, "gus", "gbox", "g", onUse(`world.set("self", "t/n", 1);`), { scope: { ids: "self", comps: ["t/n"] }, on: ["use"] });
      s.call("gus", "set", { id: "gbox", component: "reactions", value: { go: { kind: "script", script: "g" } } });
      s.call("olive", "delete", { id: "@world", component: "roles:gus" });
      const direct = s.call("gus", "set", { id: "gbox", component: "label", value: "x" }); const r = s.call("vic", "use", { id: "gbox", action: "go" });
      return { direct: code(direct), r: st(s, r), status: s.call("olive", "scripts", { id: "gbox" }).scripts?.[0]?.status }; },
    good: (o) => o.direct === "rights" && o.r === "refused rights" && o.status === "dormant" },
  { id: "B26", what: "…but a log changed outside the purge rule does NOT stop them (house markup, #260 10-20: detection is §12's bone, a write lockout was a policy no world asked for): a timer's and an arrival's activations still write", run(s) { cast(s);
      if (!D.tick || !D.presenceEvent) return { absent: true };
      const BEAT = `world.on("tick", () => world.set("self", "t/n", { n: (world.get("self", "t/n")?.n ?? 0) + 1 }));\nworld.on("enter", () => world.set("self", "t/n", { n: (world.get("self", "t/n")?.n ?? 0) + 1 }));\n`;
      s.call("olive", "create", { id: "clock", model: "crate", place: { at: [0, 0] } });
      install(s, "olive", "clock", "beat", BEAT, { scope: { ids: "self", comps: ["t/n"] }, every: 5, always: true, on: ["enter"] });
      s.call("olive", "create", { id: "cup", model: "crate", place: { at: [2, 0] } }); s.call("olive", "set", { id: "cup", component: "label", value: "cup" });
      // strip the label's value to a commit, with no purge: as a copy of the log changed by hand would hold it
      const lines = fs.readFileSync(s.logPath, "utf8").split("\n"); const k = lines.findLastIndex((l) => l.includes('"label"') && l.includes('"kind":"change"'));
      const e = JSON.parse(lines[k]); const { value: _v, salt: _s, ...rest } = e.body; e.body = { ...rest, commitment: "0".repeat(64) }; lines[k] = JSON.stringify(e); fs.writeFileSync(s.logPath, lines.join("\n"));
      const w = openWorld(s.name); const req = (() => { clock.advance(100); return D.request(w, "olive", "set", { id: "clock", component: "label", value: "x" }); })();
      const n0 = w.entries.length, ticks: string[] = [];
      for (let i = 0; i < 3; i++) { clock.advance(5000); for (const x of D.tick(w) ?? []) ticks.push(`${x.status}${x.code ? ` ${x.code}` : ""}`); }
      clock.advance(100); const enter = D.presenceEvent(w, "enter", "vic").map((x: any) => `${x.status}${x.code ? ` ${x.code}` : ""}`);
      return { req: ok(req) ? "ok" : code(req), ticks, enter, written: w.entries.slice(n0).map((x: any) => `${x.kind}:${x.verb ?? x.op}:${x.actor}`) }; },
    good: (o) => o.req === "ok" && o.ticks.length >= 2 && !o.ticks.some((t: string) => /record-altered/.test(t)) && !o.enter.some((t: string) => /record-altered/.test(t)) && o.enter.length >= 1 && o.enter.every((t: string) => t === "ran") && o.written.length > 0 },
  { id: "B27", what: "knobs' 4 KiB is counted in UTF-8 bytes: 3 000 two-byte characters (about 6 000 bytes) are refused too-big where 3 000 ASCII fit", run(s) { cast(s);
      s.call("olive", "create", { id: "kb", model: "crate", place: { at: [0, 0] } }); const t = `world.on("use", () => {});\n`;
      const wide = install(s, "olive", "kb", "w", t, { scope: { ids: "self", comps: ["t/n"] }, on: ["use"], knobs: { note: "é".repeat(3000) } }).r;
      const ascii = install(s, "olive", "kb", "a", t, { scope: { ids: "self", comps: ["t/n"] }, on: ["use"], knobs: { note: "e".repeat(3000) } }).r;
      return { wide: code(wide) ?? show(wide), why: wide?.refused?.reason ?? null, ascii: show(ascii) }; },
    good: (o) => o.wide === "too-big" && /knobs is 6\d{3} bytes/.test(o.why ?? "") && o.ascii === "ok" },
  { id: "B28", what: "a script's motion runs on the authority's clock: it is stamped t0 at its act's time (as a request's is at the door), a re-set of the same motion keeps its t0 and logs nothing, and the auditor re-runs it to the same result", run(s) { cast(s);
      s.call("olive", "create", { id: "fan", model: "crate", place: { at: [0, 0] } });
      install(s, "olive", "fan", "spin", onUse(`world.set("self", "motion", { type: "spin", axis: [0, 1, 0], degPerSec: 30 });`), { scope: { ids: "self", comps: ["motion"] }, on: ["use"] });
      s.call("olive", "set", { id: "fan", component: "reactions", value: { go: { kind: "script", script: "spin" } } });
      const a = useSteady(s, "vic", { id: "fan", action: "go" }); const m1 = comp(s, "fan", "motion");
      const act = s.entries().filter((e: any) => e.kind === "request" && e.actor === "script:fan").at(-1);
      const n1 = s.entries().length; const b = useSteady(s, "vic", { id: "fan", action: "go" }); const m2 = comp(s, "fan", "motion");
      const A = AU ? AU.auditScripts(s.entries(), s.w().getBlob, { run: SB.runScript }) : null;
      return { a: st(s, a), b: st(s, b), t0: m1?.t0 ?? null, actTs: act?.ts ?? null, kept: m2?.t0 === m1?.t0, written: kinds(s.entries().slice(n1)), flags: A ? A.flags.length : "no auditor" }; },
    good: (o) => o.a === "ran" && typeof o.t0 === "number" && o.t0 === o.actTs && o.b === "nothing" && o.kept && JSON.stringify(o.written) === '{"request":1}' && o.flags === 0 },
  // ---------------- R: runaway work ----------------
  ...[["R1", "while (true) {}", "fuel"], ["R2", "function f() { return f(); } f();", "stack"], ["R3", `let s = "x"; for (;;) s += s;`, "memory"],
      ["R4", `for (let i = 0; i < 1000; i++) world.get("self");`, "calls"], ["R5", `for (let i = 0; i < 300; i++) world.set("self", "t/n", i);`, "too-big"], ["R6", "this is not javascript", "syntax"]].map(([id, body, want]) => ({
    id, what: `41 #9 runaway: ${body.slice(0, 40)} → ${want}; ${want === "syntax" ? "refused when installed" : "it writes nothing and the next activation still runs"}`, run(s: any) { cast(s);
      s.call("bob", "create", { id: "box", model: "crate", place: { at: [0, 0] } });
      const src = s.w().putBlob({ lang: "js", api: 1, text: `world.on("use", (e) => { if (e.args?.ok) { world.set("self", "t/n", 1); return; } ${body} });\n` });
      const inst = s.call("bob", "set", { id: "box", component: "script:x", value: { src, scope: { ids: "self", comps: ["t/n"] }, on: ["use"] } });
      s.call("bob", "set", { id: "box", component: "reactions", value: { go: { kind: "script", script: "x" } } }); const n0 = s.entries().length;
      const r = s.call("vic", "use", { id: "box", action: "go" }); const scripted = s.entries().slice(n0).filter((e: any) => isScriptActor(e.actor)).length;
      const next = s.call("vic", "use", { id: "box", action: "go", args: { ok: true } });
      return { inst: show(inst), r: st(s, r), scripted, next: st(s, next) }; },
    good: (o: any) => (want === "syntax" ? o.inst.startsWith("refused syntax") : o.r === `failed ${want}` && o.scripted === 0 && o.next === "ran") })),
  // the caps themselves, at their edge (R4 and R5 above run far past them, so they would pass at any smaller cap too)
  { id: "R5b", what: `41 #9 the caps are ${SR.LIMITS.ops} writes and ${SR.LIMITS.calls} reads an activation: exactly that many run and land; one more fails (too-big, calls) and writes nothing`, opts: { scripts: UNHURRIED }, run(s: any) { cast(s);
      s.call("bob", "create", { id: "box", model: "crate", place: { at: [0, 0] } });
      const src = s.w().putBlob({ lang: "js", api: 1, text: `world.on("use", (e) => { for (let i = 0; i < (e.args.reads ?? 0); i++) world.get("self"); for (let i = 0; i < (e.args.writes ?? 0); i++) world.set("self", "t/n", i); });\n` });
      s.call("bob", "set", { id: "box", component: "script:x", value: { src, scope: { ids: "self", comps: ["t/n"] }, on: ["use"] } });
      s.call("bob", "set", { id: "box", component: "reactions", value: { go: { kind: "script", script: "x" } } });
      const use = (args: any) => st(s, useSteady(s, "vic", { id: "box", action: "go", args }));
      const atW = use({ writes: SR.LIMITS.ops }), n = comp(s, "box", "t/n"), overW = use({ writes: SR.LIMITS.ops + 1 }), after = comp(s, "box", "t/n");
      const atR = use({ reads: SR.LIMITS.calls, writes: 1 }), overR = use({ reads: SR.LIMITS.calls + 1, writes: 1 });
      return { atW, n, overW, after, atR, overR, ops: SR.LIMITS.ops, calls: SR.LIMITS.calls }; },
    good: (o: any) => o.ops === 256 && o.calls === 256 && o.atW === "ran" && o.n === 255 && o.overW === "failed too-big" && o.after === 255 && o.atR === "ran" && o.overR === "failed calls" },
  // ---------------- I: isolation (a killable sandbox process per activation's VM side) ----------------
  { id: "I1", what: "isolation: a script stuck in a slow native builtin (indexOf on crafted text, a huge BigInt power, out of memory inside Array.fill) is stopped at its deadline and its process killed (a hang bound of 2.5 s on the activation); another world still answers after it, and the run is counted against its sponsor",
    run(s) { cast(s); const s2 = session(); cast(s2); s2.call("olive", "create", { id: "cup", model: "crate", place: { at: [0, 0] } });
      if (!SB?.isolationStats) return { absent: true };
      s.call("bob", "create", { id: "box", model: "crate", place: { at: [0, 0] } });
      const HOSTILE = { idx: `const n = 8e4; const t = "a".repeat(2 * n); t.indexOf("a".repeat(n) + "b");`, pow: `(7n ** 300000n).toString().length;`, fill: `let a = []; for (;;) a.push(new Array(1e5).fill(1));` };
      for (const [k, body] of Object.entries(HOSTILE)) install(s, "bob", "box", k, onUse(body), { scope: { ids: "self", comps: ["t/n"] }, on: ["use"] });
      s.call("bob", "set", { id: "box", component: "reactions", value: Object.fromEntries(Object.keys(HOSTILE).map((k) => [k, { kind: "script", script: k }])) });
      warmUp(); // warm processes, as an authority with scripts has at load
      const k0 = SB.isolationStats().kills; const runs: any[] = [], starved: any[] = [];
      // spaced as the process's script duty spaces them in a door (I2 tests the duty): a killed process's spare is warm again
      // a run the host starved (unavailable) is stopped at the same deadline but says nothing about the builtin: asked again
      // (bounded), and every attempt must still be back within the deadline with the other world answering
      for (const k of Object.keys(HOSTILE)) for (let a = 0; a <= UNAVAILABLE_RETRIES; a++) { Bun.sleepSync(800); warmUp(); const { r, ms, act } = timedUse(s, "vic", { id: "box", action: k });
        const t1 = performance.now(); const other = s2.call("olive", "inspect", { id: "cup" }); const otherMs = performance.now() - t1;
        const run = { k, r: st(s, r), why: r.script?.why, ms: Math.round(ms), act, other: other.ok, otherMs: Math.round(otherMs) };
        if (run.r === "unavailable unavailable" && a < UNAVAILABLE_RETRIES) { starved.push(run); continue; } runs.push(run); break; }
      if (starved.length > 0 && runs.every((x) => x.r !== "unavailable unavailable")) SUITE.flaky("I2", `sandbox answered unavailable on ${starved.length} activation(s)`, starved.length + runs.length);
      const counted = (s.w().presence.scriptRuns ?? []).filter((x: any) => x.sponsor === "bob").map((x: any) => x.ms);
      s.advance(61000);   // a fresh minute of the sponsor's CPU: three ~500 ms kills sit at its edge (on a loaded host, past it: refused budget)
      const after = useSteady(s, "vic", { id: "box", action: "idx" }); // the 4th failure in a row is still counted, never a hang (a starved run isn't a failure: asked again)
      const brief = (x: any) => ({ k: x.k, r: x.r, act: x.act, ms: x.ms, other: x.other, otherMs: x.otherMs, killed: /killed/.test(x.why ?? "") });
      return { fails: s.w().presence.scripts?.["box|idx"]?.fails, kills: SB.isolationStats().kills - k0, counted, after: st(s, after), starved: starved.map(brief), runs: runs.map(brief) }; },
    good: (o) => o.runs.every((x: any) => x.r === "failed time" && x.killed && x.act !== null && x.act < BACK_MS && x.other && x.otherMs < BACK_MS) && o.starved.every((x: any) => x.act === null && x.ms < BACK_MS && x.other && x.otherMs < BACK_MS)
      && o.kills >= 3 && o.counted.length >= 3 && o.counted.every((ms: number) => ms >= 250) && o.fails === 2 },
  { id: "I3", what: `isolation, back to back (duty opened, no spacing): scripts are killed faster than spare processes can start. Each use still ends as "time" or "unavailable", after the warm-process wait and the deadline (300 + 500 ms). No use waits out a spare's slow start (bound ${BACK_MS} ms)`, run(s) { cast(s);
      if (!SB?.isolationStats) return { absent: true };
      warmUp();
      s.call("bob", "create", { id: "box", model: "crate", place: { at: [0, 0] } });
      install(s, "bob", "box", "idx", onUse(`const n = 8e4; const t = "a".repeat(2 * n); t.indexOf("a".repeat(n) + "b");`), { scope: { ids: "self", comps: ["t/n"] }, on: ["use"] });
      s.call("bob", "set", { id: "box", component: "reactions", value: { idx: { kind: "script", script: "idx" } } });
      process.env.EIDO_SANDBOX_TEST_DELAY = "3000"; // the spares started from here on are slow to start (a loaded host)
      const runs: string[] = []; let worst = 0, mismatch = 0;
      const each: (number | null)[] = [], whole: number[] = [], records: number[] = [];
      for (let i = 0; i < 6; i++) { const u = timedUse(s, "vic", { id: "box", action: "idx" }, 11000); const r = st(s, u.r);
        each.push(u.act); whole.push(Math.round(u.ms)); records.push(u.runs); if (u.runs !== (["paused", "refused budget", "unavailable unavailable"].includes(r) ? 0 : 1)) mismatch++;
        worst = Math.max(worst, u.act ?? (r === "unavailable unavailable" ? u.ms : 0)); runs.push(r); }
      delete process.env.EIDO_SANDBOX_TEST_DELAY; Bun.sleepSync(3300); // let the slow spares finish starting before the next case
      return { runs, worst, mismatch, records, each, whole }; },
    good: (o) => o.worst < BACK_MS && o.mismatch === 0 && o.runs.every((x: string) => ["failed time", "unavailable unavailable", "paused", "refused budget"].includes(x)) && o.runs.includes("failed time") && o.runs.includes("unavailable unavailable") },
  { id: "I4", what: "review r2 #1: dry runs spend the authority's thread too: a basic-role participant's 12 back-to-back dry uses of a hostile script are held to the duty and a dry-run rate (they used to run unmetered, 6 s)", run(s) { cast(s);
      if (!D.setScriptDuty) return { absent: true };
      warmUp();
      s.call("bob", "create", { id: "box", model: "crate", place: { at: [0, 0] } });
      install(s, "bob", "box", "idx", onUse(`const n = 8e4; const t = "a".repeat(2 * n); t.indexOf("a".repeat(n) + "b");`), { scope: { ids: "self", comps: ["t/n"] }, on: ["use"] });
      s.call("bob", "set", { id: "box", component: "reactions", value: { idx: { kind: "script", script: "idx" } } });
      D.setScriptDuty({ maxMs: DUTY0.maxMs }); const t0 = performance.now(); const rs: string[] = [];
      for (let i = 0; i < 12; i++) { const r = s.call("vic", "use", { id: "box", action: "idx", dry: true }, 50); rs.push(`${r.script?.status} ${r.script?.code}`); }
      const ms = performance.now() - t0; D.setScriptDuty({ maxMs: 1e9 });
      return { ms: Math.round(ms), rs }; },
    good: (o) => o.ms < DUTY0.maxMs + 500 + 400 && o.rs.some((x: string) => /refused (busy|rate)/.test(x)) },
  { id: "I5", what: `review r2 #2: the authority's own work in a host call stays small. A script writes 32 times and then reads, on a world of 3000 things with big arrays. Its use reads the whole world at most ${I5_CEIL.reads} times and copies it at most ${I5_CEIL.copies} times. The work is counted, not timed`, opts: { scripts: UNHURRIED }, run(s) { cast(s);
      const big = Array.from({ length: 300 }, (_, i) => i);
      // a batch the authority's clock stops (busy: its time cap is real time, so a slow host reaches it sooner) is
      // sent again as two halves; the setup only needs the 3000 things
      const refusedBatches: string[] = [];
      const put = (ops: any[]) => { const rb = s.call("olive", "batch", { requests: ops }, 11000);
        if (!rb?.ok && ["too-costly", "busy"].includes(rb?.refused?.code) && ops.length > 1) { refusedBatches.push(`split ${ops.length}`); put(ops.slice(0, ops.length >> 1)); put(ops.slice(ops.length >> 1)); }
        else if (!rb?.ok) refusedBatches.push(show(rb)); };
      for (let b = 0; b < 30; b++) put(Array.from({ length: 100 }, (_, i) => ({ verb: "create", args: { id: `t${b}-${i}`, components: { "t/data": { xs: big } } } }))); // each batch in a 10 s window of its own, so the setup never meets the byte budget
      s.call("bob", "create", { id: "box", model: "crate", place: { at: [0, 0] } });
      install(s, "bob", "box", "heavy", HEAVY, { scope: { ids: "self", comps: ["t/n", "t/m"] }, on: ["use"] });
      s.call("bob", "set", { id: "box", component: "reactions", value: { go: { kind: "script", script: "heavy" } } });
      // the use's work, counted (test/gate/counted.ts): a whole-world copy per write (the mutants below) is 32 more. Only the
      // attempt that ran is kept: one the host starved (unavailable) is asked again by useSteady
      let x: any; warmUp(); useSteady(s, "vic", {}, () => (x = counted(3000, () => s.call("vic", "use", { id: "box", action: "go" }))).r);
      // the counts and their ceilings first: a red row's detail is cut at the suite's cap, and the call sites come last
      return { r: st(s, x.r), reads: x.reads, copies: x.copies, ceil: I5_CEIL, m: comp(s, "box", "t/m"), things: Object.keys(s.w().state().entities).length, ms: Math.round(x.ms), refusedBatches, where: x.where }; },
    good: (o) => o.r === "ran" && o.reads <= I5_CEIL.reads && o.copies <= I5_CEIL.copies && o.m === 1000 && o.things > 3000 },
  { id: "I6", what: "review r2 #4: a sandbox process that dies mid-run is noticed at once (end of file on its pipe), not at the deadline, even before it's reaped", run(s) { cast(s);
      if (!SB?.isolationStats) return { absent: true };
      warmUp();
      s.call("bob", "create", { id: "box", model: "crate", place: { at: [0, 0] } });
      install(s, "bob", "box", "long", onUse(`const n = 8e4; const t = "a".repeat(2 * n); t.indexOf("a".repeat(n) + "b");`), { scope: { ids: "self", comps: ["t/n"] }, on: ["use"] });
      s.call("bob", "set", { id: "box", component: "reactions", value: { go: { kind: "script", script: "long" } } });
      const pid = SB.isolationStats().next; if (!pid) return { pid: null };
      Bun.spawn(["sh", "-c", 'sleep 0.12; kill -9 "$1"', "sh", String(pid)]); // someone else kills it (another process: s.call below blocks this thread); (an OOM killer, an operator)
      const { r, ms, act } = timedUse(s, "vic", { id: "box", action: "go" });
      return { r: st(s, r), why: r.script?.why, act, ms: Math.round(ms) }; },
    good: (o) => o.r === "failed sandbox" && /died/.test(o.why) && o.act !== null && o.act < 400 },
  { id: "I7", what: "review r2 (design note): fairness between worlds: one world's storm of short activations stops at its share of the authority's second, so another world's script still runs in that second", run(s) { cast(s, [["cat", "builder"]]); const s2 = session(); cast(s2);
      if (!D.setScriptDuty) return { absent: true };
      warmUp();
      s.call("olive", "set", { id: "@world", component: "script-settings", value: { max: 40 } });
      for (let i = 0; i < 30; i++) { const who = ["bob", "cat", "ann"][i % 3]; s.call(who, "create", { id: `ear${i}`, model: "crate", place: { at: [i % 10 - 5, Math.floor(i / 10)] } });
        install(s, who, `ear${i}`, "grind", `world.on("say", () => { let x = 0; for (let k = 0; k < 1e5; k++) x += Math.sqrt(k); });\n`, { scope: { ids: "self", comps: ["t/n"] }, on: ["say"] }); }
      s2.call("olive", "create", { id: "cup", model: "crate", place: { at: [0, 0] } });
      install(s2, "olive", "cup", "go", onUse(`world.set("self", "t/n", 1);`), { scope: { ids: "self", comps: ["t/n"] }, on: ["use"] });
      s2.call("olive", "set", { id: "cup", component: "reactions", value: { go: { kind: "script", script: "go" } } });
      // calibrated, not guessed (on a fast host a fixed count never fills a world's share, so the row couldn't tell fair
      // from unfair). World A's own storm runs once with the duty wide open; the median activation cost HERE sizes the
      // budget so A's share holds about four, on any host.
      D.setScriptDuty({ maxMs: 1e9 }); s.call("vic", "say", { text: "grind" });
      const costs = SD.dutyLog.map((d: any) => d.ms).sort((x: number, y: number) => x - y);
      if (costs.length < 20) return { calibration: `only ${costs.length} of 30 activations measured` };
      const cost = costs[costs.length >> 1], maxMs = (4 * cost) / SD.DUTY.worldShare;
      s.advance(61000); Bun.sleepSync(1100);
      D.setScriptDuty({ maxMs });
      s.call("vic", "say", { text: "grind" });
      const A = s.call("olive", "scripts", {}).scripts.map((x: any) => x.last.at(-1)?.status);
      const B = st(s2, s2.call("olive", "use", { id: "cup", action: "go" }));
      D.setScriptDuty({ maxMs: 1e9 });
      return { cost: +cost.toFixed(2), maxMs: +maxMs.toFixed(1), ranA: A.filter((x: string) => x === "nothing").length, busyA: A.filter((x: string) => x === "refused").length, B }; },
    good: (o) => o.ranA >= 1 && o.ranA <= 12 && o.busyA >= 18 && o.B === "ran" },
  { id: "I8", what: "a process the host never got round to running (stopped here: SIGSTOP, as an overloaded machine would starve it) is still stopped at the deadline, but it reads 'the host was too busy' (unavailable) and isn't the script's failure", run(s) { cast(s);
      if (!SB?.isolationStats) return { absent: true };
      warmUp();
      s.call("bob", "create", { id: "box", model: "crate", place: { at: [0, 0] } });
      install(s, "bob", "box", "calm", onUse(`let x = 0; for (let k = 0; k < 2e4; k++) x += k; world.set("self", "t/n", x);`), { scope: { ids: "self", comps: ["t/n"] }, on: ["use"] });
      s.call("bob", "set", { id: "box", component: "reactions", value: { go: { kind: "script", script: "calm" } } });
      const pid = SB.isolationStats().next; if (!pid) return { pid: null };
      process.kill(pid, "SIGSTOP"); Bun.sleepSync(100);
      const { r, ms, act } = timedUse(s, "vic", { id: "box", action: "go" });
      const fails = s.w().presence.scripts?.["box|calm"]?.fails ?? 0;   // before `next`: a run that succeeds resets it (script-run.js)
      const next = s.call("vic", "use", { id: "box", action: "go" }, 2000);
      return { r: st(s, r), why: r.script?.why, act, ms: Math.round(ms), fails, next: st(s, next) }; },
    good: (o) => o.r === "unavailable unavailable" && /too busy/.test(o.why) && o.act === null && o.ms < BACK_MS && o.fails === 0 && o.next === "ran" },   // act null: a starved run isn't billed to its sponsor (Carbon 12-16)
  { id: "I8n", what: "review #260 rereview (macOS red): the same starved process on a host with no /proc (macOS, Windows: no CPU reading) still reads 'too busy', from the job never being taken (`go`), while a script that took its job and stuck in a slow builtin is still its own failure (`time`)", run(s) { cast(s); process.env.EIDO_SANDBOX_CPU = "none"; try {
      if (!SB?.isolationStats) return { absent: true };
      warmUp();
      s.call("bob", "create", { id: "box", model: "crate", place: { at: [0, 0] } });
      install(s, "bob", "box", "calm", onUse(`let x = 0; for (let k = 0; k < 2e4; k++) x += k; world.set("self", "t/n", x);`), { scope: { ids: "self", comps: ["t/n"] }, on: ["use"] });
      s.call("bob", "set", { id: "box", component: "reactions", value: { go: { kind: "script", script: "calm" } } });
      const pid = SB.isolationStats().next; if (!pid) return { pid: null };
      process.kill(pid, "SIGSTOP"); Bun.sleepSync(100);
      const { r, ms, act } = timedUse(s, "vic", { id: "box", action: "go" });
      const fails = s.w().presence.scripts?.["box|calm"]?.fails ?? 0;   // before `next`: a run that succeeds resets it (script-run.js)
      const next = s.call("vic", "use", { id: "box", action: "go" }, 2000);
      s.call("bob", "create", { id: "spin", model: "crate", place: { at: [2, 0] } });
      install(s, "bob", "spin", "loop", onUse(`const n = 8e4; const t = "a".repeat(2 * n); t.indexOf("a".repeat(n) + "b");`), { scope: { ids: "self", comps: ["t/n"] }, on: ["use"] });
      s.call("bob", "set", { id: "spin", component: "reactions", value: { go: { kind: "script", script: "loop" } } });
      Bun.sleepSync(800); warmUp(); // a fresh warm process (the starved one was killed), as I1 spaces its runs
      const busy = st(s, s.call("vic", "use", { id: "spin", action: "go" }));
      return { r: st(s, r), why: r.script?.why, act, ms: Math.round(ms), fails, next: st(s, next), busy };  } finally { delete process.env.EIDO_SANDBOX_CPU; } },
    good: (o) => o.r === "unavailable unavailable" && /too busy/.test(o.why) && o.act === null && o.ms < BACK_MS && o.fails === 0 && o.next === "ran" && o.busy === "failed time" },
  { id: "I8t", what: "a run the host starves part-way (stopped here inside its first world.* call, SIGSTOP, as an overloaded machine would), which its own inner clock then stops before the kill, reads 'too busy' (unavailable) like a killed one, not the script's time-out, and isn't counted toward its pause (Carbon 12-16)",
    opts: { scripts: SB?.SANDBOX ? { ...SB.SANDBOX, run: (x: any) => SB.SANDBOX.run({ ...x, limits: { ...x.limits, fuel: 1e9, wallMs: 2000 }, count: () => { const pid = STOP.pid; STOP.pid = 0;
      if (pid) { process.kill(pid, "SIGSTOP"); Bun.spawn([process.execPath, "-e", "setTimeout(() => process.kill(Number(process.env.STOP_PID), 'SIGCONT'), 1750)"], { env: { ...process.env, STOP_PID: String(pid) } }); }
      return 0; } }) } : null }, run(s) { cast(s);   // resumed ~1.8 s on: a few hundred ms of CPU in its 2000 ms (STARVED 0.3), back before the 2200 ms kill
      // with no /proc reading (EIDO_SANDBOX_CPU=none), as on macOS: the verdict comes from the CPU the process reports itself (Carbon r3 MUST 1)
      process.env.EIDO_SANDBOX_CPU = "none"; try {
      if (!SB?.isolationStats || !SB.SANDBOX.isolated()) return { absent: true };
      warmUp();
      s.call("bob", "create", { id: "box", model: "crate", place: { at: [0, 0] } });
      install(s, "bob", "box", "spin", onUse(`world.count(); for (;;) {}`), { scope: { ids: "self", comps: ["t/n"] }, on: ["use"] });
      s.call("bob", "set", { id: "box", component: "reactions", value: { go: { kind: "script", script: "spin" } } });
      STOP.pid = SB.isolationStats().next; if (!STOP.pid) return { pid: null };
      const { r, ms } = timedUse(s, "vic", { id: "box", action: "go" });
      return { r: st(s, r), why: r.script?.why, ms: Math.round(ms), fails: s.w().presence.scripts?.["box|spin"]?.fails ?? 0 }; } finally { delete process.env.EIDO_SANDBOX_CPU; } },
    good: (o) => o.r === "unavailable unavailable" && /ran past its 2000 ms deadline, but the host was too busy/.test(o.why ?? "") && o.ms < BACK_MS && o.fails === 0 },
  { id: "I9", what: "re-review: reads that keep the AUTHORITY busy (a slow answer, 64 times) can't outlast the deadline by more than one answer (it's checked between answers) and count as the script's own time, never as a starved host", opts: { nameOf: (id: string) => { const t = performance.now(); while (performance.now() - t < 30) { /* a slow directory */ } return id; } },
    run(s) { cast(s);
      if (!SB?.isolationStats) return { absent: true };
      warmUp();
      s.call("bob", "create", { id: "box", model: "crate", place: { at: [0, 0] } });
      install(s, "bob", "box", "ask", onUse(`for (let i = 0; i < 64; i++) world.name("vic");`), { scope: { ids: "self", comps: ["t/n"] }, on: ["use"] });
      s.call("bob", "set", { id: "box", component: "reactions", value: { go: { kind: "script", script: "ask" } } });
      const { r, ms, act } = timedUse(s, "vic", { id: "box", action: "go" });
      return { r: st(s, r), why: r.script?.why, act, ms: Math.round(ms), fails: s.w().presence.scripts?.["box|ask"]?.fails ?? 0 }; },
    good: (o) => o.r === "failed time" && o.act !== null && o.act < 650 && o.fails === 1 },
  { id: "I2", what: "isolation, a whole request: one say wakes 12 hostile listeners; the authority's script time is capped per second for the process (DUTY), so the request returns within about DUTY + one deadline, the rest are refused busy (not failures), and another world still answers after it",
    run(s) { cast(s, [["cat", "builder"]]); const s2 = session(); cast(s2); s2.call("olive", "create", { id: "cup", model: "crate", place: { at: [0, 0] } });
      if (!D.setScriptDuty) return { absent: true };
      warmUp(); D.setScriptDuty({ maxMs: DUTY0.maxMs, windowMs: DUTY0.windowMs });
      for (let i = 0; i < 12; i++) { const who = i % 2 ? "bob" : "cat"; s.call(who, "create", { id: `ear${i}`, model: "crate", place: { at: [i - 6, 2] } });
        install(s, who, `ear${i}`, "spin", `world.on("say", () => { const n = 8e4; const t = "a".repeat(2 * n); t.indexOf("a".repeat(n) + "b"); });\n`, { scope: { ids: "self", comps: ["t/n"] }, on: ["say"] }); }
      s.advance(61000); s.call("olive", "look", {}); // fresh minute; the pool is warm
      const t0 = performance.now(); const r = s.call("vic", "say", { text: "hello" }); const ms = performance.now() - t0;
      const t1 = performance.now(); const other = s2.call("olive", "inspect", { id: "cup" }); const otherMs = performance.now() - t1;
      const sv = s.call("olive", "scripts", {}).scripts, st0 = sv.map((x: any) => `${x.last.at(-1)?.status} ${x.last.at(-1)?.code}`);
      const busyFails = sv.filter((x: any) => x.last.at(-1)?.status === "refused" && x.last.at(-1)?.code === "busy").map((x: any) => s.w().presence.scripts?.[`${x.id}|${x.script.slice("script:".length)}`]?.fails ?? 0);   // a refusal is not the script's failure
      D.setScriptDuty({ maxMs: 1e9 });
      return { said: r.ok, ms: Math.round(ms), other: other.ok, otherMs: Math.round(otherMs), killed: st0.filter((x: string) => x === "failed time").length, busy: st0.filter((x: string) => x === "refused busy").length, busyFails }; },
    good: (o) => o.said && o.ms < DUTY0.maxMs + 500 + 300 && o.other && o.otherMs < BACK_MS && o.killed >= 1 && o.busy >= 6 && o.busyFails.length === o.busy && o.busyFails.every((n: number) => n === 0) },
  // ---------------- U: use → script ----------------
  { id: "U1", what: "use → script: the basic-role participant's use is their act (with `runs`); the script act's cause is that use, its trigger the basic-role participant, its sponsor bob; the batch's cause is the bhv act; the say too", run(s) { cast(s);
      bell(s, "bob"); const r = s.call("vic", "use", { id: "bell1", action: "ring" }); const L = s.entries();
      const use = L[r.act], act = L[r.script?.act], state = L[r.script?.state], say = L.find((e: any) => e.kind === "say" && e.cause === r.script?.act);
      return { use: [use?.actor, use?.verb, use?.body?.runs], act: [act?.actor, act?.verb, act?.cause === r.act, act?.body?.trigger?.actor, act?.body?.sponsor, act?.body?.on, act?.body?.depth],
        state: [state?.actor, state?.cause === r.script?.act, state?.body?.value?.rung], say: say?.body?.text, tsPinned: act?.ts === state?.ts }; },
    good: (o) => JSON.stringify(o.use) === '["vic","use","script:bell"]' && JSON.stringify(o.act) === '["script:bell1","script",true,"vic","bob","use",1]' && JSON.stringify(o.state) === '["script:bell1",true,1]' && o.say === "the bell tolls for vic (1)" && o.tsPinned },
  { id: "U2", what: "use → script, dry: the basic-role participant sees what it WOULD write; nothing is logged (41 §3.12's dry run, also `scripts {test}`)", run(s) { cast(s);
      bell(s, "bob"); const n0 = s.entries().length;
      const d = s.call("vic", "use", { id: "bell1", action: "ring", dry: true }); const t = s.call("bob", "scripts", { id: "bell1", script: "bell", test: { on: "use" } });
      const vt = s.call("vic", "scripts", { id: "bell1", script: "bell", test: { on: "use" } });
      return { d: d.script?.status, would: d.script?.would?.[0]?.value?.rung, says: t.test?.says?.[0], vt: code(vt), wrote: s.entries().length - n0 }; },
    good: (o) => o.d === "would-run" && o.would === 1 && o.says === "the bell tolls for bob (1)" && o.vt === "rights" && o.wrote === 0 },
  { id: "U2b", what: "a dry run is charged to whoever asks for it (review of #260, protocol core I57): a test event's own `by` changes what the script hears, not whose dry-run allowance it spends", run(s) { cast(s);
      bell(s, "bob"); const rs: string[] = [];
      for (let i = 0; i < 12; i++) { const t = s.call("bob", "scripts", { id: "bell1", script: "bell", test: { on: "use", by: `guest${i}` } }); rs.push(`${t.test?.status} ${t.test?.code ?? ""}`.trim()); }
      const heard = s.call("ann", "scripts", { id: "bell1", script: "bell", test: { on: "use", by: "vic" } });
      return { rs, ann: heard.test?.status, says: heard.test?.says?.[0] }; },
    good: (o) => o.rs.slice(0, 10).every((x: string) => x === "would-run") && o.rs.slice(10).every((x: string) => x === "refused rate") && o.ann === "would-run" && o.says === "the bell tolls for vic (1)" },
  { id: "U2c", what: "a sandbox that's here but whose runtime didn't load: each script's status says unavailable, as the sandbox line does (review of #260, protocol core I59), and that only the server's operator can repair it, never quoting the sandbox's own error",
    opts: { scripts: SB?.SANDBOX ? { ...SB.SANDBOX, available: () => "its runtime didn't load (a test's stand-in)" } : null }, run(s) { cast(s);
      if (!SB?.SANDBOX) return { absent: true };
      bell(s, "bob"); const v = s.call("olive", "scripts", {}); const one = v.scripts?.find((x: any) => x.id === "bell1");
      return { status: one?.status, why: one?.why, sandbox: v.sandbox }; },
    good: (o) => o.status === "unavailable" && /operator can repair/.test(o.why ?? "") && /asking again won't/.test(o.why ?? "") && !/stand-in/.test(o.why ?? "") && o.sandbox === "unavailable" },
  { id: "U2w", what: "on Windows (platform forced here) no script runs and the sandbox says unavailable, unless the operator sets EIDO_SANDBOX=inprocess; then it runs in-process", run() {
      if (!SB) return { absent: true };
      const f = path.join(root, "win-probe.ts");
      fs.writeFileSync(f, `Object.defineProperty(process, "platform", { value: "win32" });
const { SANDBOX } = await import(${JSON.stringify(TREE + "shared/protocol/sandbox.js")});
const r = SANDBOX.run({ self: "b", key: "script:x", now: 1, seed: "ab".repeat(32), st: { entities: { b: { born: 1, c: {} } } }, event: { on: "use" }, text: 'world.on("use", () => { world.set("self", "t/t", 1); })' });
console.log(JSON.stringify({ platform: process.platform, available: SANDBOX.available(), isolated: SANDBOX.isolated(), fail: r.ok === false ? { code: r.code, why: r.why } : null, ops: r.ops?.length ?? 0 })); process.exit(0);\n`);
      const out = (sandbox?: string) => { const env: Record<string, string> = { ...process.env as Record<string, string>, BUN_RUNTIME_TRANSPILER_CACHE_PATH: "0" }; delete env.EIDO_SANDBOX; if (sandbox) env.EIDO_SANDBOX = sandbox;
        const r = Bun.spawnSync(["bun", f], { env, timeout: 30_000 }); try { return JSON.parse(r.stdout.toString()); } catch { return { raw: `${r.stdout}${r.stderr}`.slice(0, 300) }; } };
      return { plain: out(), opted: out("inprocess") }; },
    good: (o) => o.plain.platform === "win32" && o.plain.fail?.code === "unavailable" && /EIDO_SANDBOX=inprocess/.test(o.plain.fail?.why ?? "") && /Windows/.test(String(o.plain.available)) && o.plain.ops === 0
      && o.opted.platform === "win32" && o.opted.available === true && o.opted.fail === null && o.opted.ops === 1 && o.opted.isolated === false },
  // ---------------- W: world.use (a script sets off another thing's reaction) ----------------
  { id: "W1", what: "world.use: a lever's script opens a gate in its scope through the gate's own reaction; the script act records the use, the use is its own act (actor the script, cause the script act), the auditor re-runs it, and a forged use is flagged", run(s) { cast(s);
      gateAndLever(s, { ids: ["self", "gate"], comps: [] });
      const r = useSteady(s, "vic", { id: "lever", action: "pull" }); const L = s.entries();
      const act = L[r.script?.act], use = L.find((e: any) => e.kind === "request" && e.verb === "use" && e.actor === "script:lever"), change = L.find((e: any) => e.kind === "change" && e.cause === L.indexOf(use));
      if (!AU) return { absent: true };
      const A = AU.auditScripts(L, s.w().getBlob, { run: SB.runScript });
      const forged = F.readLog(Buffer.from(L.map((e: any) => JSON.stringify(e)).join("\n") + "\n")); const k = forged.findIndex((e: any) => e.actor === "script:lever" && e.verb === "script"); if (forged[k]?.body?.uses) forged[k].body.uses[0].action = "close";
      return { r: st(s, r), open: comp(s, "gate", "openable")?.open, uses: act?.body?.uses, use: use ? [use.cause === r.script?.act, use.body?.args?.id, use.body?.args?.action, use.body?.sponsor] : null, change: change?.actor ?? null,
        audit: `${A.reran}/${A.acts} ${A.flags.map((f: any) => f.check).join(",")}`, forged: AU.auditScripts(forged, s.w().getBlob, { run: SB.runScript }).flags.map((f: any) => f.check) }; },
    good: (o) => o.r === "ran" && o.open === true && JSON.stringify(o.uses) === '[{"id":"gate","action":"open"}]' && JSON.stringify(o.use) === '[true,"gate","open","bob"]' && o.change === "script:lever" && o.audit === "1/1 " && o.forged.includes("rerun-use") },
  { id: "W1p", what: "world.use on a part of an object (shared/protocol/objects.js) goes to its object, as a person's use does: the lever's script, scoped to the gate, names the gate's leaf, and the gate opens", run(s) { cast(s);
      leverOnLeaf(s, ["self", "gate"]);
      const r = useSteady(s, "vic", { id: "lever", action: "pull" });
      return { r: st(s, r), open: comp(s, "gate", "openable")?.open }; },
    good: (o) => o.r === "ran" && o.open === true },
  { id: "W1q", what: "a script scoped to a part can't reach its object through it: the lever's scope names the leaf, not the gate, so its world.use of the leaf is refused scope and the gate stays shut", run(s) { cast(s);
      leverOnLeaf(s, ["self", "leaf"]);
      const r = useSteady(s, "vic", { id: "lever", action: "pull" });
      return { r: st(s, r), open: comp(s, "gate", "openable")?.open }; },
    good: (o) => o.r === "refused scope" && o.open === false },
  { id: "W1r", what: "scope is read where a use acts: a lever's script that moves the gate's leaf onto a vault outside its scope and then uses the leaf is refused scope whole (nothing written, the vault shut); and a use redirected onto the vault by an earlier use in the same run is refused scope as it runs, the vault still shut", run(s) { cast(s);
      leverOnLeaf(s, ["self", "gate", "leaf"], `world.set("leaf", "parent", { to: "vault" });\nworld.use("leaf", "open");`, ["parent"]);
      s.call("bob", "create", { id: "vault", model: "crate", components: { openable: { open: false } }, place: { at: [4, 0] } });
      s.call("bob", "set", { id: "vault", component: "reactions", value: { open: { kind: "toggle", component: "openable", field: "open" } } });
      const a = useSteady(s, "vic", { id: "lever", action: "pull" });
      const sameAct = { r: st(s, a), vault: comp(s, "vault", "openable")?.open, leafOn: comp(s, "leaf", "parent")?.to };
      s.call("bob", "create", { id: "mover", model: "crate", place: { at: [6, 0] } });   // its own script moves the leaf onto the vault
      install(s, "bob", "mover", "go", onUse(`world.set("leaf", "parent", { to: "vault" });`), { scope: { ids: ["self", "leaf"], comps: ["parent"] }, on: ["use"] });
      s.call("bob", "set", { id: "mover", component: "reactions", value: { go: { kind: "script", script: "go" } } });
      install(s, "bob", "lever", "pull", onUse(`world.use("mover", "go");\nworld.use("leaf", "open");`), { scope: { ids: ["self", "mover", "gate", "leaf"], comps: [] }, on: ["use"] });
      const b = useSteady(s, "vic", { id: "lever", action: "pull" });
      return { sameAct, later: { r: st(s, b), uses: (b?.script?.uses ?? []).map((u: any) => `${u.id} ${u.status}${u.code ? ` ${u.code}` : ""}`), vault: comp(s, "vault", "openable")?.open, leafOn: comp(s, "leaf", "parent")?.to } }; },
    good: (o) => o.sameAct.r === "refused scope" && o.sameAct.vault === false && o.sameAct.leafOn === "gate"
      && o.later.r === "ran" && o.later.vault === false && o.later.leafOn === "vault" && o.later.uses[1] === "vault refused scope" },
  { id: "D4b", what: "a script whose read SHAPE turns on a name (an unrecorded identity) is skipped as depending on who was near, never flagged `reads`", run(s) { cast(s);
      s.call("bob", "create", { id: "dial", model: "crate", place: { at: [0, 0] } });
      install(s, "bob", "dial", "who", onUse(`const near = world.near(5); const n = near.length ? world.name(near[0]) : null;\nif (n) { world.count(); world.set("self", "t/seen", 1); }`), { scope: { ids: "self", comps: ["t/seen"] }, on: ["use"] });
      s.call("bob", "set", { id: "dial", component: "reactions", value: { look: { kind: "script", script: "who" } } });
      s.call("vic", "move", { to: [0, 0, 1] }); const r = useSteady(s, "vic", { id: "dial", action: "look" });
      if (!AU) return { absent: true };
      const A = AU.auditScripts(s.entries(), s.w().getBlob, { run: SB.runScript });
      return { r: st(s, r), seen: comp(s, "dial", "t/seen"), flags: A.flags.map((f: any) => f.check), skipped: A.skipped?.length ?? null, why: A.skipped?.[0]?.why ?? null }; },
    good: (o) => o.r === "ran" && o.seen === 1 && o.flags.length === 0 && o.skipped === 1 && /who was near/.test(o.why) },
  { id: "D4c", what: "a handler that calls a method on a name (null on a re-run: it throws there, not live) is skipped as depending on who was near, never flagged rerun", run(s) { cast(s);
      s.call("bob", "create", { id: "dial", model: "crate", place: { at: [0, 0] } });
      install(s, "bob", "dial", "who", onUse(`if (world.name(e.by).startsWith("V")) world.set("self", "t/seen", 1);`), { scope: { ids: "self", comps: ["t/seen"] }, on: ["use"] });
      s.call("bob", "set", { id: "dial", component: "reactions", value: { look: { kind: "script", script: "who" } } });
      s.call("vic", "move", { to: [0, 0, 1] }); const r = useSteady(s, "vic", { id: "dial", action: "look" });
      if (!AU) return { absent: true };
      const A = AU.auditScripts(s.entries(), s.w().getBlob, { run: SB.runScript });
      return { r: st(s, r), seen: comp(s, "dial", "t/seen"), flags: A.flags.map((f: any) => f.check), skipped: A.skipped?.length ?? null, why: A.skipped?.[0]?.why ?? null }; },
    opts: { nameOf: (id: string) => NAMES[id] ?? null },
    good: (o) => o.r === "ran" && o.seen === 1 && o.flags.length === 0 && o.skipped === 1 && /who was near/.test(o.why) },
  { id: "D5b", what: "ruling 1 (12-16): an act whose re-run runs out of fuel under its api's row is flagged rerun, on its own engine and on one it says is another (Carbon r3 MUST 3: what the act names never makes a skip); the same act is skipped only when the auditor's own host stops the re-run (time, unavailable)", opts: { scripts: RAISED }, run(s) {
      const r = hungry(s); if (!AU) return { absent: true };
      const L0 = s.entries(), get = s.w().getBlob, k = r.script?.act;
      const copy = () => F.readLog(Buffer.from(L0.map((e: any) => JSON.stringify(e)).join("\n") + "\n"));
      const stopped = (code: string) => AU.auditScripts(L0, get, { run: () => ({ ok: false, code, why: "the host stopped it", logs: [], fuel: 3 }) });
      const other = copy(); other[k].body.engine = "quickjs-emscripten@9.9.9/release-sync";
      const A60 = AU.auditScripts(L0, get, { run: SB.runScript }), AO = AU.auditScripts(other, get, { run: SB.runScript });
      const sum = (A: any) => `${A.flags.map((f: any) => f.check).join("+") || "-"}/${A.skipped.length}`;
      return { r: st(s, r), limits: "limits" in (L0[k]?.body ?? {}), time: sum(stopped("time")), unavailable: sum(stopped("unavailable")), at60: sum(A60), at60why: A60.flags[0]?.why, other: sum(AO) }; },
    good: (o) => o.r === "ran" && o.limits === false && o.time === "-/1" && o.unavailable === "-/1" && o.at60 === "rerun/0" && /fuel/.test(o.at60why ?? "") && o.other === "rerun/0" },
  { id: "D5c", what: "r3 (Carbon r2 MUST 1): a tampered act (its change's value 1 → 2) is flagged `limits` when it carries a `limits` field (past any row, not a number, null, or the row itself) or names an api that isn't a whole number with a row (3, null, \"1\", [1]), and a `sandbox` failure is flagged `rerun` (not a host stop)", opts: { scripts: RAISED }, run(s) {
      const r = hungry(s);
      s.call("bob", "create", { id: "one", model: "crate", place: { at: [2, 0] } });
      install(s, "bob", "one", "one", onUse(`world.set("self", "t/n", 1);`), { scope: { ids: "self", comps: ["t/n"] }, on: ["use"] });
      s.call("bob", "set", { id: "one", component: "reactions", value: { go: { kind: "script", script: "one" } } });
      const r1 = useSteady(s, "vic", { id: "one", action: "go" }); if (!AU) return { absent: true };
      const L0 = s.entries(), get = s.w().getBlob, h = r.script?.act, k = r1.script?.act;
      const copy = () => F.readLog(Buffer.from(L0.map((e: any) => JSON.stringify(e)).join("\n") + "\n"));
      const verdict = (A: any, seq: number) => A.flags.filter((f: any) => f.seq === seq).map((f: any) => f.check).join("+") || (A.skipped.some((x: any) => x.seq === seq) ? "skipped" : "verified");
      const tamper = (L: any[]) => { const ch = L.find((e: any) => e.kind === "change" && e.cause === k); const op = ch ? (ch.op === "batch" ? ch.body.ops : [ch.body]).find((o: any) => o.comp === "t/n") : null; if (op) op.value = 2; return L; };
      const on = (seq: number, edit: (b: any) => void, run: any = SB.runScript) => { const L = seq === k ? tamper(copy()) : copy(); edit(L[seq].body); return verdict(AU.auditScripts(L, get, { run }), seq); };
      const failing = (code: string) => () => ({ ok: false, code, why: "a stand-in failure", logs: [], fuel: 3 });
      return { r: [st(s, r), st(s, r1)], tampered: on(k, () => {}), honest: verdict(AU.auditScripts(L0, get, { run: SB.runScript }), k),
        limits: [{ fuel: 601 }, { fuel: "x" }, null, { fuel: 60 }].map((v) => on(k, (b) => { b.limits = v; })), api: [3, null, "1", [1]].map((v) => on(k, (b) => { b.api = v; })), apiOne: on(k, (b) => { b.api = 1; }),
        sandbox: on(h, () => {}, failing("sandbox")) }; },
    good: (o) => o.r.join() === "ran,ran" && o.honest === "verified" && o.tampered === "rerun" && o.limits.join() === "limits,limits,limits,limits" && o.api.join() === "limits,limits,limits,limits" && o.apiOne === "rerun" && o.sandbox === "rerun" },
  { id: "D4d", what: "a forged near read under a forged name count (the script never asks a name, so nothing steered the re-run's reads) is flagged `reads`, not hidden as name-dependent", run(s) { cast(s);
      s.call("bob", "create", { id: "sign", model: "crate", place: { at: [0, 0] } });
      install(s, "bob", "sign", "count", onUse(`world.set("self", "t/count", { n: world.near(3).length });`), { scope: { ids: "self", comps: ["t/count"] }, on: ["use"] });
      s.call("bob", "set", { id: "sign", component: "reactions", value: { count: { kind: "script", script: "count" } } });
      s.call("vic", "move", { to: [0, 0, 1] }); const r = s.call("vic", "use", { id: "sign", action: "count" });
      if (!AU) return { absent: true };
      const L0 = s.entries(), get = s.w().getBlob, run = SB.runScript;
      const forged = F.readLog(Buffer.from(L0.map((e: any) => JSON.stringify(e)).join("\n") + "\n")); const k = forged.findLastIndex((e: any) => isScriptActor(e.actor) && e.kind === "request");
      forged[k].body.reads.near[0].r = 9; forged[k].body.reads.names = 1;
      const A = AU.auditScripts(forged, get, { run });
      return { r: st(s, r), flags: A.flags.map((f: any) => f.check), skipped: A.skipped?.length ?? 0 }; },
    good: (o) => o.r === "ran" && o.flags.includes("reads") && o.skipped === 0 },
  { id: "W1b", what: "world.use whose target turns on who was near (a name read): the auditor SKIPS its act as depending on who was near, as D4 does for a set, and never flags it rerun-use, which reads as a forgery (review of #260)", run(s) { cast(s);
      for (const [id, x] of [["gatea", 10], ["gateb", 14]] as const) { s.call("bob", "create", { id, model: "door", components: { openable: { open: false } }, place: { at: [x, 0] } });
        s.call("bob", "set", { id, component: "reactions", value: { open: { kind: "toggle", component: "openable", field: "open" } } }); }
      s.call("bob", "create", { id: "lever", model: "crate", place: { at: [0, 0] } });
      install(s, "bob", "lever", "pick", onUse(`const near = world.near(3); const n = near.length ? world.name(near[0]) : null;\nworld.use(n === "Vic" ? "gatea" : "gateb", "open");`), { scope: { ids: ["self", "gatea", "gateb"], comps: [] }, on: ["use"] });
      s.call("bob", "set", { id: "lever", component: "reactions", value: { pull: { kind: "script", script: "pick" } } });
      s.call("vic", "move", { to: [0, 0, 1] }); const r = useSteady(s, "vic", { id: "lever", action: "pull" });
      if (!AU) return { absent: true };
      const A = AU.auditScripts(s.entries(), s.w().getBlob, { run: SB.runScript });
      return { r: st(s, r), a: comp(s, "gatea", "openable")?.open, b: comp(s, "gateb", "openable")?.open, reads: s.entries()[r.script?.act]?.body?.reads, reran: A.reran,
        flags: A.flags.map((f: any) => f.check), skipped: A.skipped?.map((x: any) => x.why) ?? null }; },
    opts: { nameOf: (id: string) => NAMES[id] ?? null },
    good: (o) => o.r === "ran" && o.a === true && o.b === false && JSON.stringify(o.reads) === JSON.stringify({ near: [{ r: 3, n: 1 }], names: 1 })
      && o.reran === 0 && o.flags.length === 0 && o.skipped?.length === 1 && /who was near/.test(o.skipped[0]) },
  { id: "W1c", what: "world.use whose target turns on who arrived (an enter, whose act records no identity): the auditor asks its second stand-in before calling a differing use anything, and compares the stand-ins' uses; one that turns on the identity's shape is SKIPPED, and one the stand-ins agree on is rerun-anon, never rerun-use (review of #260)", run(s) { cast(s);
      for (const [id, x] of [["gatea", 10], ["gateb", 14], ["gatec", 18], ["gated", 22]] as const) { s.call("bob", "create", { id, model: "door", components: { openable: { open: false } }, place: { at: [x, 0] } });
        s.call("bob", "set", { id, component: "reactions", value: { open: { kind: "toggle", component: "openable", field: "open" } } }); }
      s.call("bob", "create", { id: "matp", model: "crate", place: { at: [0, 0] } }); s.call("bob", "create", { id: "matq", model: "crate", place: { at: [2, 0] } });
      install(s, "bob", "matp", "shape", `world.on("enter", (e) => world.use(e.by.startsWith("u-") ? "gatea" : "gateb", "open"));\n`, { scope: { ids: ["self", "gatea", "gateb"], comps: [] }, on: ["enter"] });
      install(s, "bob", "matq", "who", `world.on("enter", (e) => world.use(e.by === "vic" ? "gatec" : "gated", "open"));\n`, { scope: { ids: ["self", "gatec", "gated"], comps: [] }, on: ["enter"] });
      if (!D.presenceEvent || !AU) return { absent: true };
      clock.advance(100); const ran = D.presenceEvent(s.w(), "enter", "vic").map((x: any) => `${x.script}:${x.status}`);
      const seqOf = (sid: string) => s.entries().findLastIndex((e: any) => e.kind === "request" && e.actor === `script:${sid}` && e.verb === "script");
      const A = AU.auditScripts(s.entries(), s.w().getBlob, { run: SB.runScript }), at = (q: number) => ({ flags: A.flags.filter((f: any) => f.seq === q).map((f: any) => f.check), skipped: A.skipped.filter((x: any) => x.seq === q).map((x: any) => x.why) });
      return { ran, open: ["gatea", "gateb", "gatec", "gated"].map((g) => comp(s, g, "openable")?.open), shape: at(seqOf("matp")), who: at(seqOf("matq")) }; },
    good: (o) => JSON.stringify(o.open) === "[false,true,true,false]" && o.shape.flags.length === 0 && o.shape.skipped.length === 1 && /who arrived or left/.test(o.shape.skipped[0])
      && JSON.stringify(o.who.flags) === '["rerun-anon"]' && o.who.skipped.length === 0 },
  { id: "W1d", what: "…each part of an arrival's act is judged on its own: a world.use that turns on who came doesn't hide forged writes that don't; the forged writes, which the stand-ins agree on and the log doesn't, are rerun-anon, while the honest act is skipped (review of #260)", run(s) { cast(s);
      for (const [id, x] of [["gatea", 10], ["gateb", 14]] as const) { s.call("bob", "create", { id, model: "door", components: { openable: { open: false } }, place: { at: [x, 0] } });
        s.call("bob", "set", { id, component: "reactions", value: { open: { kind: "toggle", component: "openable", field: "open" } } }); }
      s.call("bob", "create", { id: "mat", model: "crate", place: { at: [0, 0] } });
      install(s, "bob", "mat", "both", `world.on("enter", (e) => { world.use(e.by.startsWith("u-") ? "gatea" : "gateb", "open"); world.set("self", "t/n", { n: 1 }); });\n`, { scope: { ids: ["self", "gatea", "gateb"], comps: ["t/n"] }, on: ["enter"] });
      if (!D.presenceEvent || !AU) return { absent: true };
      clock.advance(100); const ran = D.presenceEvent(s.w(), "enter", "vic").map((x: any) => `${x.script}:${x.status}`);
      const L = s.entries(), q = L.findLastIndex((e: any) => e.kind === "request" && e.actor === "script:mat" && e.verb === "script");
      const judge = (log: any[]) => { const A = AU.auditScripts(log, s.w().getBlob, { run: SB.runScript }); return { flags: A.flags.filter((f: any) => f.seq === q).map((f: any) => `${f.check}: ${f.why}`), skipped: A.skipped.filter((x: any) => x.seq === q).length }; };
      const forged = F.readLog(Buffer.from(L.map((e: any) => JSON.stringify(e)).join("\n") + "\n"));
      const ch = forged.find((e: any) => e.kind === "change" && e.cause === q); const op = ch ? (ch.op === "batch" ? ch.body.ops : [ch.body]).find((o: any) => o.comp === "t/n") : null; if (op) op.value = { n: 2 };
      return { ran, n: comp(s, "mat", "t/n")?.n, b: comp(s, "gateb", "openable")?.open, forgedOp: !!op, honest: judge(L), forged: judge(forged) }; },
    good: (o) => o.n === 1 && o.b === true && o.forgedOp && o.honest.flags.length === 0 && o.honest.skipped === 1
      && o.forged.skipped === 0 && o.forged.flags.length === 1 && /^rerun-anon: the re-run's writes differ from the log/.test(o.forged.flags[0]) && !/world\.use/.test(o.forged.flags[0]) },
  { id: "W1e", what: "…but only where the two stand-ins read alike: one that read differently took another path through the script, so every part counts as turning on who came, and an act with forged writes they agree on is skipped, as before (review of #260)", run(s) { cast(s);
      s.call("bob", "create", { id: "mat", model: "crate", place: { at: [0, 0] } });
      install(s, "bob", "mat", "reads", `world.on("enter", (e) => { if (e.by.length !== 11) world.near(3); world.set("self", "t/n", { n: 1 }); });\n`, { scope: { ids: "self", comps: ["t/n"] }, on: ["enter"] });
      if (!D.presenceEvent || !AU) return { absent: true };
      clock.advance(100); const ran = D.presenceEvent(s.w(), "enter", "vic").map((x: any) => `${x.script}:${x.status}`);
      const L = s.entries(), q = L.findLastIndex((e: any) => e.kind === "request" && e.actor === "script:mat" && e.verb === "script");
      const judge = (log: any[]) => { const A = AU.auditScripts(log, s.w().getBlob, { run: SB.runScript }); return { reran: A.reran, flags: A.flags.filter((f: any) => f.seq === q).map((f: any) => `${f.check}: ${f.why}`), skipped: A.skipped.filter((x: any) => x.seq === q).length }; };
      const forged = F.readLog(Buffer.from(L.map((e: any) => JSON.stringify(e)).join("\n") + "\n"));
      const ch = forged.find((e: any) => e.kind === "change" && e.cause === q); const op = ch ? (ch.op === "batch" ? ch.body.ops : [ch.body]).find((o: any) => o.comp === "t/n") : null; if (op) op.value = { n: 2 };
      return { ran, reads: L[q]?.body?.reads ?? null, forgedOp: !!op, honest: judge(L), forged: judge(forged) }; },
    good: (o) => o.forgedOp && Array.isArray(o.reads?.near) && o.reads.near.length === 1 && o.reads.near[0].n === 0 && o.honest.reran === 1 && o.honest.flags.length === 0 && o.honest.skipped === 0
      && o.forged.skipped === 1 && o.forged.flags.length === 0 },
  { id: "W2", what: "world.use outside scope.ids is refused whole: the gate stays shut and nothing is logged for the script", run(s) { cast(s);
      gateAndLever(s, { ids: "self", comps: [] }); const n0 = s.entries().length;
      const r = useSteady(s, "vic", { id: "lever", action: "pull" });
      return { r: st(s, r), why: r.script?.why, open: comp(s, "gate", "openable")?.open, scripted: s.entries().slice(n0).filter((e: any) => isScriptActor(e.actor)).length }; },
    good: (o) => o.r === "refused scope" && /gate/.test(o.why ?? "") && o.open === false && o.scripted === 0 },
  { id: "W3", what: "world.use meets the target's gate with the SPONSOR's rights: a builder-only gate a basic-role participant can't open opens through bob's lever; an owner-only one refuses it (on the script's console), leaving the gate as the first pull left it, open", run(s) { cast(s);
      s.call("olive", "set", { id: "@world", component: "default-role", value: { role: "basic" } });   // so a script actor's own default role can't pass for its sponsor's
      gateAndLever(s, { ids: ["self", "gate"], comps: [] }, "builder");
      const direct = s.call("vic", "use", { id: "gate", action: "open" });
      const r = useSteady(s, "vic", { id: "lever", action: "pull" }); const open1 = comp(s, "gate", "openable")?.open;
      s.call("olive", "set", { id: "gate", component: "reactions", value: { open: { kind: "toggle", component: "openable", field: "open", who: "owner" } } });
      const r2 = useSteady(s, "vic", { id: "lever", action: "pull" });
      return { direct: code(direct), r: st(s, r), open1, r2: st(s, r2), use2: r2.script?.uses?.[0] ? `${r2.script.uses[0].status} ${r2.script.uses[0].code}` : null, open2: comp(s, "gate", "openable")?.open }; },
    good: (o) => o.direct === "rights" && o.r === "ran" && o.open1 === true && o.r2 === "ran" && o.use2 === "refused rights" && o.open2 === true },
  { id: "W4", what: "world.use script to script: the target's script hears use by script:<thing>; two things that use each other stop at cascade depth 8, and the auditor re-runs every act at the depth it recomputes", run(s) { cast(s);
      for (const [me, other, x] of [["pa", "pb", 0], ["pb", "pa", 2]] as const) { s.call("bob", "create", { id: me, model: "crate", place: { at: [x, 0] } });
        install(s, "bob", me, "ping", onUse(`world.set("self", "t/n", { n: (world.get("self", "t/n")?.n ?? 0) + 1, by: e.by }); world.use("${other}", "ping");`), { scope: { ids: ["self", other], comps: ["t/n"] }, on: ["use"] });
        s.call("bob", "set", { id: me, component: "reactions", value: { ping: { kind: "script", script: "ping" } } }); }
      useSteady(s, "vic", { id: "pa", action: "ping" }); const L = s.entries();
      const A = AU ? AU.auditScripts(L, s.w().getBlob, { run: SB.runScript }) : null;
      return { acts: L.filter((e: any) => isScriptActor(e.actor) && e.verb === "script").length, uses: L.filter((e: any) => isScriptActor(e.actor) && e.verb === "use").length,
        pa: comp(s, "pa", "t/n"), pb: comp(s, "pb", "t/n"), audit: A ? `${A.reran}/${A.acts} max ${A.maxDepth} ${A.flags.map((f: any) => f.check).join(",")}` : null, ninth: Object.values(s.w().presence.scripts ?? {}).flatMap((x: any) => x.console).find((l: any) => l.code === "depth")?.why ?? null }; },
    good: (o) => o.acts === 8 && o.uses === 8 && o.pa?.n === 4 && o.pb?.n === 4 && o.pa?.by === "script:pb" && o.pb?.by === "script:pa" && o.audit === "8/8 max 8 " && /depth 9 > 8/.test(o.ninth ?? "") },
  { id: "WL1", what: "world-level: a script on @world with on: [use] hears every logged use in the world (a reaction's, a script's, a thing's script's world.use; never an @world script's, which share one actor), with id and action; never a dry or refused one; its acts name the use as cause and trigger, as a thing's do, and the auditor re-runs them", run(s) { cast(s);
      gateAndLever(s, { ids: ["self", "gate"], comps: [] });
      const tally = install(s, "olive", "@world", "tally", onUse(`const t = world.get("self", "t/uses") ?? { n: 0, seen: [] }; world.set("self", "t/uses", { n: t.n + 1, seen: [...t.seen, e.id + "." + e.action + " by " + e.by] });`), { scope: { ids: "self", comps: ["t/uses"] }, on: ["use"] }).r;
      const g = s.call("vic", "use", { id: "gate", action: "open" }); const n1 = comp(s, "@world", "t/uses")?.n ?? 0;
      s.call("vic", "use", { id: "gate", action: "open", dry: true }); s.call("vic", "use", { id: "gate", action: "nope" });
      useSteady(s, "vic", { id: "lever", action: "pull" });
      const L = s.entries(); const acts = L.filter((e: any) => e.actor === "script:@world" && e.verb === "script");
      const A = AU ? AU.auditScripts(L, s.w().getBlob, { run: SB.runScript }) : null;
      return { tally: show(tally), n1, t: comp(s, "@world", "t/uses"), causes: acts.map((e: any) => [L[e.cause]?.verb, L[e.cause]?.actor, e.body?.trigger?.actor, e.body?.trigger?.seq === e.cause]), gate: g.ok, audit: A ? `${A.reran}/${A.acts} ${A.flags.map((f: any) => f.check).join(",")}` : null }; },
    good: (o) => o.tally === "ok" && o.gate && o.n1 === 1 && o.t?.n === 3 && JSON.stringify(o.t?.seen) === JSON.stringify(["gate.open by vic", "gate.open by script:lever", "lever.pull by vic"])
      && JSON.stringify(o.causes) === JSON.stringify([["use", "vic", "vic", true], ["use", "script:lever", "script:lever", true], ["use", "vic", "vic", true]]) && o.audit === "4/4 " },
  { id: "WL2", what: "world-level stays the owner's: a builder can't install a script on @world; a script on a thing with on: [use] still hears only its own thing's uses", run(s) { cast(s);
      gateAndLever(s, { ids: ["self", "gate"], comps: [] });
      const bob = install(s, "bob", "@world", "tally", onUse(`world.say("used");`), { scope: { ids: "self", comps: [], say: true }, on: ["use"] }).r;   // no comps: the key's own gate
      s.call("bob", "create", { id: "post", model: "crate", place: { at: [4, 0] } });
      install(s, "bob", "post", "ear", onUse(`world.set("self", "t/heard", e.action);`), { scope: { ids: "self", comps: ["t/heard"] }, on: ["use"] });
      s.call("vic", "use", { id: "gate", action: "open" });
      return { bob: code(bob), stored: !!comp(s, "@world", "script:tally"), heard: comp(s, "post", "t/heard") ?? null }; },
    good: (o) => o.bob === "rights" && !o.stored && o.heard === null },
  { id: "N1", what: "world.nearby(r): the people within r m with how far (metres, 3 dp), nearest first; world.near(r) still gives bare ids; the act records only {r, n} for each, never who or how far; the auditor skips a who-dependent result and verifies one that only counts (its stand-ins carry a number for d)", run(s) { cast(s);
      s.call("bob", "create", { id: "dial", model: "crate", place: { at: [0, 0] } });
      install(s, "bob", "dial", "look", onUse(`world.set("self", "t/near", { by: world.nearby(3), ids: world.near(3) });`), { scope: { ids: "self", comps: ["t/near"] }, on: ["use"] });
      install(s, "bob", "dial", "count", onUse(`world.set("self", "t/count", world.nearby(3).filter((p) => p.d.toFixed(1) !== "x").length);`), { scope: { ids: "self", comps: ["t/count"] }, on: ["use"] });
      s.call("bob", "set", { id: "dial", component: "reactions", value: { look: { kind: "script", script: "look" }, count: { kind: "script", script: "count" } } });
      s.call("ann", "move", { to: [0, 0, 2.5] }); s.call("vic", "move", { to: [0, 0, 1.23456] });
      const me = s.w().state().entities.dial.c.transform?.pos ?? [0, 0, 0];
      const r1 = useSteady(s, "olive", { id: "dial", action: "look" }), r2 = useSteady(s, "olive", { id: "dial", action: "count" });
      const L = s.entries(), acts = L.filter((e: any) => e.actor === "script:dial" && e.verb === "script");
      const A = AU ? AU.auditScripts(L, s.w().getBlob, { run: SB.runScript }) : null;
      return { r1: st(s, r1), r2: st(s, r2), me, near: comp(s, "dial", "t/near"), count: comp(s, "dial", "t/count"), reads: acts.map((e: any) => e.body.reads), actText: actText(acts),
        audit: A ? `${A.reran}/${A.acts} ${A.flags.map((f: any) => f.check).join(",")}` : null, skipped: A?.skipped?.length ?? null }; },
    good: (o) => { const d = (z: number) => Math.round(Math.hypot(o.me[0], o.me[1], z - o.me[2]) * 1000) / 1000;
      return o.r1 === "ran" && o.r2 === "ran" && JSON.stringify(o.near?.by) === JSON.stringify([{ id: "vic", d: d(1.23456) }, { id: "ann", d: d(2.5) }]) && JSON.stringify(o.near?.ids) === '["ann","vic"]'
        && o.count === 2 && JSON.stringify(o.reads) === JSON.stringify([{ near: [{ r: 3, n: 2 }, { r: 3, n: 2 }] }, { near: [{ r: 3, n: 2 }] }]) && !/"d"|vic|ann/.test(o.actText) && o.audit === "1/2 " && o.skipped === 1; } },
  // ---------------- E: events ----------------
  { id: "E1", what: "say events: a script that lists `say` hears a basic-role participant's say (and never its own)", run(s) { cast(s);
      s.call("bob", "create", { id: "parrot", model: "crate", place: { at: [0, 0] } });
      install(s, "bob", "parrot", "echo", `world.on("say", (e) => { world.set("self", "t/heard", { by: e.by, text: e.text, n: (world.get("self", "t/heard")?.n ?? 0) + 1 }); world.say("squawk: " + e.text); });\n`, { scope: { ids: "self", comps: ["t/heard"], say: true }, on: ["say"] });
      s.call("vic", "say", { text: "!hello" });
      const act = s.entries().find((e: any) => e.actor === "script:parrot" && e.kind === "request"); const A = AU ? AU.auditScripts(s.entries(), s.w().getBlob, { run: SB.runScript }) : null;
      return { heard: comp(s, "parrot", "t/heard"), squawks: s.entries().filter((e: any) => e.kind === "say" && e.actor === "script:parrot").map((e: any) => e.body.text),
        copied: JSON.stringify(act?.body?.event ?? {}).includes("!hello"), audit: A ? `${A.reran}/${A.acts} ${A.flags.map((f: any) => f.check).join(",")}` : null }; },
    good: (o) => o.heard?.by === "vic" && o.heard?.text === "!hello" && o.heard?.n === 1 && JSON.stringify(o.squawks) === '["squawk: !hello"]' && o.copied === false && o.audit === "1/1 " },
  { id: "E1b", what: "a say heard before you arrived stays out of the script's console for you: `scripts` shows the activation without its console lines or why; one with no floor (an admin) and a say since you came show them", run(s) { cast(s);
      s.call("bob", "create", { id: "ear", model: "crate", place: { at: [0, 0] } });
      install(s, "bob", "ear", "echo", `world.on("say", (e) => { console.log("heard " + e.text); });\n`, { scope: { ids: "self", comps: [] }, on: ["say"] });
      s.call("vic", "say", { text: "early secret" }); const floor = s.entries().length - 1; s.call("vic", "say", { text: "later line" });
      s.w().sayFloor = (who: string) => (who === "late" ? floor : null);
      const lines = (who: string) => JSON.stringify(s.call(who, "scripts", { id: "ear" }).scripts?.[0]?.last ?? []);
      return { late: lines("late"), olive: lines("olive") }; },
    good: (o) => !o.late.includes("early secret") && o.late.includes("later line") && /"on":"say"/.test(o.late) && o.olive.includes("early secret") && o.olive.includes("later line") },
  { id: "E1c", what: "a say handler that throws the say's text: once paused, the roster's why (read with no floor) carries the code and no words; the floor-gated ring keeps the message", run(s) { cast(s);
      s.call("bob", "create", { id: "ear", model: "crate", place: { at: [0, 0] } });
      install(s, "bob", "ear", "echo", `world.on("say", (e) => { throw new Error("bad input: " + e.text); });\n`, { scope: { ids: "self", comps: [] }, on: ["say"] });
      for (let i = 0; i < 6; i++) s.call("vic", "say", { text: "early secret" });
      s.w().sayFloor = (who: string) => (who === "late" ? s.entries().length - 1 : null);
      const late = s.call("late", "scripts", {}).scripts?.[0], olive = s.call("olive", "scripts", { id: "ear" }).scripts?.[0];
      return { status: late?.status, why: String(late?.why ?? ""), ring: JSON.stringify(olive?.last ?? []) }; },
    good: (o) => o.status === "paused" && /\(the last: \w+: a say handler failed/.test(o.why) && !o.why.includes("early secret") && o.ring.includes("early secret") },
  { id: "E2", what: "enter / leave: the host says who arrived or left; scripts that list them hear it, by identity (presence, told by the host)", run(s) { cast(s);
      if (!D.presenceEvent) return { absent: true };
      s.call("bob", "create", { id: "door1", model: "crate", place: { at: [0, 0] } });
      install(s, "bob", "door1", "greet", `world.on("enter", (e) => world.set("self", "t/last", "hello " + e.by));\nworld.on("leave", (e) => world.set("self", "t/last", "bye " + e.by));\n`, { scope: { ids: "self", comps: ["t/last"] }, on: ["enter", "leave"] });
      clock.advance(100); const a = D.presenceEvent(s.w(), "enter", "vic").map((x: any) => x.status); const after1 = comp(s, "door1", "t/last");
      clock.advance(100); D.presenceEvent(s.w(), "leave", "vic"); const after2 = comp(s, "door1", "t/last");
      return { a, after1, after2 }; },
    good: (o) => JSON.stringify(o.a) === '["ran"]' && o.after1 === "hello vic" && o.after2 === "bye vic" },
  { id: "E3", what: "changed:<comp>: a lever's door opening lights the path (a cascade across scripts, one activation per triggering entry)", run(s) { cast(s);
      s.call("bob", "create", { id: "gate", model: "door", components: { openable: { open: false } }, place: { at: [0, 0] } });
      s.call("bob", "set", { id: "gate", component: "reactions", value: { open: { kind: "toggle", component: "openable", field: "open" } } });
      s.call("bob", "create", { id: "path", model: "crate", place: { at: [3, 0] } });
      install(s, "bob", "path", "lights", `world.on("changed:openable", (e) => world.set("self", "t/glow", world.get("gate", "openable").open === true));\n`, { scope: { ids: ["self", "gate"], comps: ["t/glow"] }, on: ["changed:openable"] });
      s.call("vic", "use", { id: "gate", action: "open" }); const lit1 = comp(s, "path", "t/glow");
      s.call("vic", "use", { id: "gate", action: "open" }); const lit2 = comp(s, "path", "t/glow");
      const act = s.entries().findLast((e: any) => e.actor === "script:path" && e.kind === "request");
      return { lit1, lit2, on: act?.body?.on, by: act?.body?.trigger?.actor, comp: act?.body?.event?.comp }; },
    good: (o) => o.lit1 === true && o.lit2 === false && o.on === "changed:openable" && o.by === "vic" && o.comp === "openable" },
  { id: "E4", what: "sleep and wake: nobody here → the timer sleeps (0 entries); someone arrives → ONE wake {slept}, then ticks; never a burst", run(s) { cast(s);
      if (!D.tick) return { absent: true };
      s.call("bob", "create", { id: "clock", model: "crate", place: { at: [0, 0] } });
      install(s, "bob", "clock", "chime", `world.on("tick", () => world.set("self", "t/n", (world.get("self", "t/n") ?? 0) + 1));\nworld.on("wake", (e) => world.set("self", "t/woke", e.slept));\n`, { scope: { ids: "self", comps: ["t/n", "t/woke"] }, every: 10 });
      const n0 = s.entries().length; for (let i = 0; i < 360; i++) { s.advance(10000); s.tick(); } const asleep = s.entries().slice(n0).length;
      s.call("vic", "move", { to: [0, 0, 2] }); const evs: string[] = [];
      for (let i = 0; i < 3; i++) { s.advance(10000); for (const r of s.tick()) evs.push(r.status); }
      return { asleep, evs, woke: comp(s, "clock", "t/woke"), n: comp(s, "clock", "t/n") }; },
    good: (o) => o.asleep === 0 && JSON.stringify(o.evs) === '["ran","ran","ran"]' && o.woke >= 3590 && o.woke <= 3610 && o.n === 2 },
  { id: "E5", what: "re-entrancy: a host callback inside an activation sends a nested request; the outer request's queues come back after it, so the second script still hears the outer entry (enter() restores the whole per-call state)", opts: { scripts: HOSTCB },
    run(s) { cast(s); HOSTCB.w = s.w(); HOSTCB.nested = null;
      s.call("bob", "create", { id: "ball", model: "ball", components: { physics: { kind: "dynamic", who: "basic" } }, place: { at: [0, 0] } });
      s.call("bob", "create", { id: "lamp", model: "crate", place: { at: [3, 0] } });
      install(s, "bob", "ball", "hear", "// host callback\n", { scope: { ids: "self", comps: ["t/released"] }, on: ["release"] });
      install(s, "bob", "ball", "glow", "// host callback\n", { scope: { ids: "self", comps: ["t/moved"] }, on: ["changed:transform"] });
      const mv = s.call("vic", "move", { to: [0, 0, 0.3] }), gr = s.call("vic", "grab", { id: "ball" }), dr = s.call("vic", "drop", { id: "ball" });
      return { setup: [show(mv), show(gr), show(dr)], nested: show(HOSTCB.nested), lamp: comp(s, "lamp", "t/n"), released: comp(s, "ball", "t/released"), moved: comp(s, "ball", "t/moved") }; },
    good: (o) => o.setup.every((x: string) => x === "ok") && o.nested === "ok" && o.lamp === 1 && o.released?.by === "vic" && o.moved === true },
  { id: "E6", what: "the beat reaches scripts: a rest the heartbeat logs (settle, no request) fires changed:transform (second review 10-11 S2-2), its cascade on a request's counted budget, never an unbounded one (Carbon 12-16)", opts: { scripts: CLOCKED }, run(s) { cast(s); SEEN.length = 0;
      if (!D.settle) return { absent: true };
      s.call("olive", "set", { id: "@world", component: "physics-engine", value: { engine: "eidosim@1.0.0" } });
      s.call("olive", "create", { id: "ball", model: "ball", components: { physics: { kind: "dynamic", who: "basic" } }, place: { at: [0, 0] } });
      s.call("bob", "create", { id: "mat", model: "crate", place: { at: [3, 0] } });
      install(s, "bob", "mat", "land", `world.on("changed:transform", (e) => world.set("self", "t/landed", { id: e.id, by: e.by }));\n`, { scope: { ids: ["self", "ball"], comps: ["t/landed"] }, on: ["changed:transform"] });
      const mv = s.call("vic", "move", { to: [0, 0, 0.3] }), gr = s.call("vic", "grab", { id: "ball" }), th = s.call("vic", "throw", { id: "ball", v: [0, 6, 0] });
      const n0 = s.entries().length; let beats = 0, wrote = 0;
      for (let k = 0; k < 200 && !wrote; k++) { s.advance(66); wrote = D.settle(s.w()); beats++; }
      const rest = s.entries().slice(n0).find((e: any) => e.kind === "change" && e.actor === "sim");
      return { setup: [show(mv), show(gr), show(th)], beats, wrote, rest: !!rest, landed: comp(s, "mat", "t/landed"), left: SEEN.filter((x) => x.key === "script:land").map((x) => x.left) }; },
    good: (o) => o.setup.every((x: string) => x === "ok") && o.wrote > 0 && o.rest && o.landed?.id === "ball" && o.landed?.by === "vic" && o.left.length > 0 && o.left.every(Number.isFinite) },
  { id: "E7", what: "a script's run is off the request's work clock (Carbon 12-16): after a slow first activation, the cascade it sets off starts with time left, not already past the clock", opts: { scripts: CLOCKED }, run(s) { cast(s); SEEN.length = 0;
      const was = D.WORK_BUDGET.ms; D.WORK_BUDGET.ms = 500;
      try { s.call("bob", "create", { id: "lever", model: "crate", place: { at: [0, 0] } }); s.call("bob", "create", { id: "watch", model: "crate", place: { at: [2, 0] } });
        install(s, "bob", "lever", "slow", onUse(`world.set("self", "t/n", 1);`), { scope: { ids: "self", comps: ["t/n"] }, on: ["use"] });
        s.call("bob", "set", { id: "lever", component: "reactions", value: { pull: { kind: "script", script: "slow" } } });
        install(s, "bob", "watch", "see", `world.on("changed:t/n", () => world.set("self", "t/seen", 1));\n`, { scope: { ids: ["self", "lever"], comps: ["t/seen"] }, on: ["changed:t/n"] });
        const r = useSteady(s, "vic", { id: "lever", action: "pull" });
        return { r: st(s, r), seen: comp(s, "watch", "t/seen"), late: SEEN.filter((x) => x.key === "script:see").map((x) => x.late) }; } finally { D.WORK_BUDGET.ms = was; } },
    good: (o) => o.r === "ran" && o.seen === 1 && JSON.stringify(o.late) === "[false]" },
  { id: "E8", what: "a write whose warnings run out of budget (here: a nudge of one of 80 crates in a heap, under a 300-unit budget) still lands, says what went unchecked, and leaves its cascade the budget it had, not the spent one (Carbon r3 SHOULD 1): the script it wakes runs with work left and writes", opts: { scripts: CLOCKED }, run(s) { cast(s); SEEN.length = 0;
      const was = D.WORK_BUDGET.units, wasMs = D.WORK_BUDGET.ms;
      D.WORK_BUDGET.ms = 20000;   // the row counts units: on a busy host the 80 crates took longer than 150 ms, were refused, and there was no heap
      try { s.call("bob", "batch", { requests: Array.from({ length: 80 }, (_, k) => ({ verb: "create", args: { id: `heap${k}`, model: "crate", place: { at: [0, 0] } } })) }, 20000);
        const heap = Object.keys(s.w().state().entities).filter((k) => s.w().state().entities[k].c.model === "crate");
        s.call("bob", "create", { id: "watch", model: "crate", place: { at: [6, 0] } });
        install(s, "bob", "watch", "see", `world.on("changed:transform", (e) => { if (e.id !== "self") world.set("self", "transform", { pos: [0, 0, 0.02], q: [0, 0, 0, 1], scale: [1, 1, 1] }); });\n`, { scope: { ids: ["self", heap[0]], comps: ["transform"] }, on: ["changed:transform"] });
        D.WORK_BUDGET.units = 300;
        const r = s.call("bob", "set", { id: heap[0], component: "transform", value: { pos: [0.01, 0, 0], q: [0, 0, 0, 1], scale: [1, 1, 1] } });
        return { heap: heap.length, r: show(r), unchecked: (r?.warnings ?? []).some((x: any) => x.kind === "unchecked"), moved: comp(s, "watch", "transform")?.pos?.[2], left: SEEN.filter((x) => x.key === "script:see").map((x) => x.left), last: s.call("bob", "scripts", {}).scripts?.find((x: any) => x.id === "watch")?.last?.at(-1) }; }
      finally { D.WORK_BUDGET.units = was; D.WORK_BUDGET.ms = wasMs; } },
    good: (o) => o.heap >= 80 && o.r === "ok" && o.unchecked && o.moved === 0.02 && o.left.length >= 1 && o.left[0] > 0 },
  // ---------------- P: params (the one signal store) ----------------
  { id: "P1", what: "world.param(id, name, n) writes params.<name> (merged into what's there; a seat pose reads it as param.<name>); a param.<name> key in another registered component (light, here) is refused like any unknown key", run(s) { cast(s);
      s.call("bob", "create", { id: "swing", components: { label: "swing", transform: { pos: [0, 0, 0] } } });   // no model here
      s.call("bob", "set", { id: "swing", component: "light", value: { kind: "point", intensity: 1 } });
      s.call("bob", "set", { id: "swing", component: "params", value: { tilt: 2 } });
      install(s, "bob", "swing", "pump", onUse(`world.param("self", "lean", 0.25); world.param("self", "push", -1);`), { scope: { ids: "self", comps: ["params"] }, on: ["use"] });
      s.call("bob", "set", { id: "swing", component: "reactions", value: { pump: { kind: "script", script: "pump" } } });
      const r = s.call("vic", "use", { id: "swing", action: "pump" });
      const back = s.call("bob", "set", { id: "swing", component: "light", value: { kind: "point", intensity: 2, "param.lean": 1 } });
      return { r: st(s, r), params: comp(s, "swing", "params"), light: comp(s, "swing", "light"), back: code(back) }; },
    good: (o) => o.r === "ran" && JSON.stringify(o.params) === '{"tilt":2,"lean":0.25,"push":-1}' && o.light?.intensity === 1 && !("param.lean" in (o.light ?? {})) && o.back === "schema" },
  { id: "P2", what: "params are named numbers, at most 64: a string value, a bad name and a 65th key are refused; world.param with a string throws in the script", run(s) { cast(s);
      s.call("bob", "create", { id: "seatl", components: { label: "seat light", transform: { pos: [1, 0, 0] } } });
      const str = s.call("bob", "set", { id: "seatl", component: "params", value: { lean: "far" } });
      const name = s.call("bob", "set", { id: "seatl", component: "params", value: { "9lives": 1 } });
      const many = s.call("bob", "set", { id: "seatl", component: "params", value: Object.fromEntries(Array.from({ length: 65 }, (_, i) => [`p${i}`, i])) });
      const full = s.call("bob", "set", { id: "seatl", component: "params", value: Object.fromEntries(Array.from({ length: 64 }, (_, i) => [`p${i}`, i])) });
      install(s, "bob", "seatl", "p", onUse(`world.param("self", "lean", "far");`), { scope: { ids: "self", comps: ["params"] }, on: ["use"] });
      s.call("bob", "set", { id: "seatl", component: "reactions", value: { p: { kind: "script", script: "p" } } });
      return { str: code(str), name: code(name), many: code(many), full: ok(full) ? "ok" : code(full), script: st(s, s.call("vic", "use", { id: "seatl", action: "p" })) }; },
    good: (o) => o.str === "shape" && o.name === "shape" && o.many === "bounds" && o.full === "ok" && o.script === "failed thrown" },
  // ---------------- C: body effects meet consent ----------------
  { id: "C1", what: "41 #13 / §3d M4: a script `shove`s a basic-role participant whose move gate is off (a behaviour is anyone): refused where it lands, nothing logged; once vic allows it by name, it lands; the act records what and on whom, never which consent let it (consent gaps 6c: an allow list is presence)", run(s) { cast(s);
      s.call("bob", "create", { id: "trap", model: "crate", place: { at: [0, 0] } });
      install(s, "bob", "trap", "spring", onUse(`world.shove(e.by);`), { scope: { ids: "self", comps: [], bodies: ["shove"] }, on: ["use"] });
      s.call("bob", "set", { id: "trap", component: "reactions", value: { step: { kind: "script", script: "spring" } } });
      s.call("vic", "move", { to: [0, 0, 1] }); s.call("vic", "consent", { move: false }); const n0 = s.entries().length;
      const r1 = s.call("vic", "use", { id: "trap", action: "step" }); const scripted1 = s.entries().slice(n0).filter((e: any) => isScriptActor(e.actor)).length;
      s.call("vic", "consent", { allow: "script:trap" }); const r2 = s.call("vic", "use", { id: "trap", action: "step" });
      const act = s.entries().findLast((e: any) => e.actor === "script:trap" && e.kind === "request");
      return { r1: st(s, r1), scripted1, r2: st(s, r2), recorded: act?.body?.bodies, tumble: !!s.w().presence.bodies.vic?.tumble }; },
    good: (o) => o.r1 === "refused consent" && o.scripted1 === 0 && o.r2 === "ran" && JSON.stringify(o.recorded) === '[{"kind":"shove","to":"body:vic"}]' && o.tumble },
  { id: "C1b", what: "the auditor compares body effects: a shove re-runs to the act's record; a forged target or a dropped effect is flagged rerun-body", run(s) { cast(s);
      s.call("bob", "create", { id: "trap", model: "crate", place: { at: [0, 0] } });
      install(s, "bob", "trap", "spring", onUse(`world.shove(e.by);`), { scope: { ids: "self", comps: [], bodies: ["shove"] }, on: ["use"] });
      s.call("bob", "set", { id: "trap", component: "reactions", value: { step: { kind: "script", script: "spring" } } });
      s.call("vic", "move", { to: [0, 0, 1] }); s.call("vic", "consent", { move: true }); const r = s.call("vic", "use", { id: "trap", action: "step" });
      if (!AU) return { absent: true };
      const L = s.entries(), audit = (f: (b: any) => void) => { const C = F.readLog(Buffer.from(L.map((e: any) => JSON.stringify(e)).join("\n") + "\n")); f(C.find((e: any) => e.actor === "script:trap" && e.verb === "script").body);
        const A = AU.auditScripts(C, s.w().getBlob, { run: SB.runScript }); return `${A.reran}/${A.acts} ${A.flags.map((x: any) => x.check).join(",")}`; };
      return { r: st(s, r), plain: audit(() => {}), other: audit((b) => { b.bodies[0].to = "body:ann"; }), none: audit((b) => { delete b.bodies; }) }; },
    good: (o) => o.r === "ran" && o.plain === "1/1 " && o.other === "0/1 rerun-body" && o.none === "0/1 rerun-body" },
  { id: "C2", what: "bodies need scope.bodies: a script that shoves without declaring it is refused (scope), whatever the target allows", run(s) { cast(s);
      s.call("bob", "create", { id: "trap", model: "crate", place: { at: [0, 0] } });
      install(s, "bob", "trap", "spring", onUse(`world.shove(e.by);`), { scope: { ids: "self", comps: [] }, on: ["use"] });
      s.call("bob", "set", { id: "trap", component: "reactions", value: { step: { kind: "script", script: "spring" } } });
      s.call("vic", "move", { to: [0, 0, 1] }); s.call("vic", "consent", { move: true });
      return { r: st(s, s.call("vic", "use", { id: "trap", action: "step" })) }; },
    good: (o) => o.r === "refused scope" },
  { id: "C3", what: "§3d M4: a person may allow a sponsor's behaviours by name (scripts-by:<sponsor>): every one of bob's scripts may then pose them; ann's still may not", run(s) { cast(s);
      for (const [who, id] of [["bob", "pad1"], ["bob", "pad2"], ["ann", "pad3"]]) { s.call(who, "create", { id, model: "crate", place: { at: [0, 0] } });
        install(s, who, id, "p", onUse(`world.pose(e.by, { clip: "wave" });`), { scope: { ids: "self", comps: [], bodies: ["pose"] }, on: ["use"] });
        s.call(who, "set", { id, component: "reactions", value: { go: { kind: "script", script: "p" } } }); }
      s.call("vic", "move", { to: [0, 0, 1] }); s.call("vic", "consent", { touch: false }); s.call("vic", "consent", { allow: "scripts-by:bob" });
      return { rs: ["pad1", "pad2", "pad3"].map((id) => st(s, s.call("vic", "use", { id, action: "go" }))) }; },
    good: (o) => JSON.stringify(o.rs) === '["ran","ran","refused consent"]' },
  { id: "C5", what: "where the world sets a range (5 m), a script's shove of a body past it from the scripted thing is refused out-of-reach whatever her move gate; within it the gate decides again", run(s) { cast(s);
      const set = s.call("olive", "set", { id: "@world", component: "body-default", value: { range: 5 } });
      s.call("bob", "create", { id: "trap", model: "crate", place: { at: [0, 0] } });
      install(s, "bob", "trap", "spring", onUse(`world.shove("vic");`), { scope: { ids: "self", comps: [], bodies: ["shove"] }, on: ["use"] });
      s.call("bob", "set", { id: "trap", component: "reactions", value: { step: { kind: "script", script: "spring" } } });
      s.call("bob", "move", { to: [0, 0, 1] });
      const step = () => { const r = s.call("bob", "use", { id: "trap", action: "step" }, 2000); return `${st(s, r)}|${r.script?.why ?? ""}`; };
      const arms = () => { s.call("vic", "consent", { move: true }); const open = step(); s.call("vic", "consent", { move: false }); return { open, shut: step() }; };
      s.call("vic", "move", { to: [0, 0, 15] }); const far = arms(); const mv = [11, 7, 3].map((z) => show(s.call("vic", "move", { to: [0, 0, z] }, 1000))).at(-1); const near = arms();
      return { set: show(set), mv, far, near }; },
    good: (o) => o.set === "ok" && o.mv === "ok" && o.far.open === o.far.shut && /^refused out-of-reach/.test(o.far.open) && /^ran/.test(o.near.open) && /^refused consent/.test(o.near.shut) },
  { id: "C6", what: "a script with no place (on @world) is out of range wherever a world sets one: its shove is refused out-of-reach the same whatever her move gate; with no range, the gate decides", run(s) { cast(s);
      s.call("bob", "create", { id: "gate", model: "door", components: { openable: { open: false } }, place: { at: [0, 0] } });
      s.call("bob", "set", { id: "gate", component: "reactions", value: { open: { kind: "toggle", component: "openable", field: "open" } } });
      const inst = install(s, "olive", "@world", "push", onUse(`world.shove("vic");`), { scope: { ids: "self", comps: [], bodies: ["shove"] }, on: ["use"] }).r;
      s.call("bob", "move", { to: [0, 0, 1] }); s.call("vic", "move", { to: [0, 0, 2] });
      const ring = () => s.call("olive", "scripts", {}).scripts?.find((x: any) => x.id === "@world")?.last ?? [];
      const step = () => { const t = ring().at(-1)?.ts; s.call("bob", "use", { id: "gate", action: "open" }, 2000); const l = ring().at(-1);   // this use's own entry (a new ts), or say there was none
        return l && l.ts !== t ? `${l.status} ${l.code ?? ""}|${l.why ?? ""}` : "no new entry"; };
      const arms = () => { s.call("vic", "consent", { move: true }); const open = step(); s.call("vic", "consent", { move: false }); return { open, shut: step() }; };
      const none = arms(); const set = s.call("olive", "set", { id: "@world", component: "body-default", value: { range: 5 } }); const ranged = arms();
      return { inst: show(inst), set: show(set), none, ranged }; },
    good: (o) => o.inst === "ok" && o.set === "ok" && /^ran/.test(o.none.open) && /^refused consent/.test(o.none.shut) && o.ranged.open === o.ranged.shut && /^refused out-of-reach/.test(o.ranged.open) },
  { id: "C7", what: "a dry run meets the range as a real run does (the range needs no consent asked), and a range refusal says how to mend it", run(s) { cast(s);
      s.call("olive", "set", { id: "@world", component: "body-default", value: { range: 5 } });
      s.call("bob", "create", { id: "trap", model: "crate", place: { at: [0, 0] } });
      install(s, "bob", "trap", "spring", onUse(`world.shove("vic");`), { scope: { ids: "self", comps: [], bodies: ["shove"] }, on: ["use"] });
      s.call("bob", "set", { id: "trap", component: "reactions", value: { step: { kind: "script", script: "spring" } } });
      s.call("bob", "move", { to: [0, 0, 1] }); s.call("vic", "move", { to: [0, 0, 15] });
      const dry = s.call("bob", "use", { id: "trap", action: "step", dry: true }, 2000), real = s.call("bob", "use", { id: "trap", action: "step" }, 2000);
      return { dry: st(s, dry), real: st(s, real), why: real.script?.why ?? "" }; },
    good: (o) => o.dry === "refused out-of-reach" && o.real === "refused out-of-reach" && /closer/.test(o.why) },
  { id: "B20b", what: "a script that throws a falsy value (0, \"\", null, undefined, false) fails, and the writes it made first are not kept", run(s) { cast(s);
      s.call("bob", "create", { id: "box", model: "crate", place: { at: [0, 0] } });
      const vals = ["0", '""', "null", "undefined", "false"];
      vals.forEach((x, i) => install(s, "bob", "box", `f${i}`, onUse(`world.set("self", "t/n", ${i + 1}); throw ${x};`), { scope: { ids: "self", comps: ["t/n"] }, on: ["use"] }));
      s.call("bob", "set", { id: "box", component: "reactions", value: Object.fromEntries(vals.map((_, i) => [`f${i}`, { kind: "script", script: `f${i}` }])) });
      const out = vals.map((_, i) => { const r = s.call("vic", "use", { id: "box", action: `f${i}` }); return { st: r.script?.status ?? st(s, r), code: r.script?.code ?? null, n: comp(s, "box", "t/n") ?? null }; });
      // the control: the same script without the throw runs and its write is kept, so a null above is the rollback, not a refusal
      install(s, "bob", "box", "fok", onUse(`world.set("self", "t/n", 9);`), { scope: { ids: "self", comps: ["t/n"] }, on: ["use"] });
      s.call("bob", "set", { id: "box", component: "reactions", value: { fok: { kind: "script", script: "fok" } }, merge: true });
      const c = s.call("vic", "use", { id: "box", action: "fok" });
      return { out, control: { st: c.script?.status ?? st(s, c), n: comp(s, "box", "t/n") ?? null } }; },
    good: (o) => o.out.every((x: any) => x.st === "failed" && x.code === "thrown" && x.n === null) && o.control.st === "ran" && o.control.n === 9 },
  // run where a host's zone reaches the script, in this process (the Windows path: an isolated child is started with TZ=UTC)
  // under UTC+14, so the originals would read 2026 (getYear 126) and set 1999-12-31 local: on a UTC host the row couldn't
  // tell the replacements from the originals
  { id: "B20c", what: "getYear and setYear are UTC too, like every other local-time method: an activation reads the same year on any host's time zone (run in-process at UTC+14)",
    opts: { scripts: SB?.SANDBOX ? { ...SB.SANDBOX, run: SB.runScript, isolated: () => false } : null }, run(s) { cast(s);
      if (!SB?.SANDBOX) return { absent: true };
      s.call("bob", "create", { id: "box", model: "crate", place: { at: [0, 0] } });
      install(s, "bob", "box", "yr", onUse(`const d = new Date(Date.UTC(2025, 11, 31, 23, 30)); const y = d.getYear(); d.setYear(99); world.set("self", "t/n", { y, set: d.toISOString() });`), { scope: { ids: "self", comps: ["t/n"] }, on: ["use"] });
      s.call("bob", "set", { id: "box", component: "reactions", value: { yr: { kind: "script", script: "yr" } } });
      const was = process.env.TZ; process.env.TZ = "Pacific/Kiritimati";
      try { const local = new Date(Date.UTC(2025, 11, 31, 23, 30)).getYear();   // the setup: this host's zone is +14 now
        const r = s.call("vic", "use", { id: "box", action: "yr" }); return { local, st: r.script?.status ?? st(s, r), n: comp(s, "box", "t/n") ?? null }; }
      finally { if (was === undefined) delete process.env.TZ; else process.env.TZ = was; } },
    good: (o) => o.local === 126 && o.st === "ran" && o.n?.y === 125 && o.n?.set === "1999-12-31T23:30:00.000Z" },
  { id: "C3b", what: "§3d M4: a pose a sponsor-wide allowance let in stands when the person changes some other part of their table (the move gate)", run(s) { cast(s);
      s.call("bob", "create", { id: "pad1", model: "crate", place: { at: [0, 0] } });
      install(s, "bob", "pad1", "p", onUse(`world.pose(e.by, { clip: "wave" });`), { scope: { ids: "self", comps: [], bodies: ["pose"] }, on: ["use"] });
      s.call("bob", "set", { id: "pad1", component: "reactions", value: { go: { kind: "script", script: "p" } } });
      s.call("vic", "move", { to: [0, 0, 1] }); s.call("vic", "consent", { touch: false }); s.call("vic", "consent", { allow: "scripts-by:bob" });
      const r = st(s, s.call("vic", "use", { id: "pad1", action: "go" })); const posed = s.w().presence.bodies.vic?.poseBy !== undefined;   // who posed you, never the pose
      s.call("vic", "consent", { move: false });
      return { r, posed, after: s.w().presence.bodies.vic?.poseBy !== undefined }; },
    good: (o) => o.r === "ran" && o.posed && o.after },
  { id: "C4", what: "a behaviour a list names answers for itself; one neither list names is answered by its sponsor's entry (bob's scripts allowed, his pad1 blocked: pad1 is refused, pad2 runs)", run(s) { cast(s);
      for (const id of ["pad1", "pad2"]) { s.call("bob", "create", { id, model: "crate", place: { at: [0, 0] } });
        install(s, "bob", id, "p", onUse(`world.pose(e.by, { clip: "wave" });`), { scope: { ids: "self", comps: [], bodies: ["pose"] }, on: ["use"] });
        s.call("bob", "set", { id, component: "reactions", value: { go: { kind: "script", script: "p" } } }); }
      s.call("vic", "move", { to: [0, 0, 1] }); s.call("vic", "consent", { touch: false });
      s.call("vic", "consent", { allow: "scripts-by:bob" }); const one = s.call("vic", "consent", { block: "script:pad1" });
      return { one: one?.ok, rs: ["pad1", "pad2"].map((id) => st(s, s.call("vic", "use", { id, action: "go" }))) }; },
    good: (o) => o.one === true && JSON.stringify(o.rs) === '["refused consent","ran"]' },
  { id: "Q1b", what: "the too-many refusal says whose limit it is (review of #260): this server's default, which the owner may raise to this server's ceiling; the owner's own max; how many to remove and from where; and raising the setting, offered wherever the limit stands below this server's ceiling", run(s) { cast(s);
      const fill = (n: number, tag: string) => { const u = s.call("bob", "upload", { text: onUse(`world.say("${tag}");`) }); let last: any = null;
        for (let i = 0; i < n; i++) { const id = `${tag}${i}`; s.call("bob", "create", { id, model: "crate", place: { at: [i % 20, Math.floor(i / 20)] } }, 200);
          last = s.call("bob", "set", { id, component: "script:p", value: { src: u.src, scope: { ids: "self", comps: [] }, on: ["use"] } }, 200); if (!last?.ok) return { at: i, last }; }
        return { at: null, last }; };
      const said = (r: any) => r?.last?.refused ? `${r.last.refused.code}: ${r.last.refused.reason} | ${r.last.refused.fix}` : `ok at ${r.at}`;
      const dflt = said(fill(13, "d"));
      const five = s.call("olive", "set", { id: "@world", component: "script-settings", value: { max: 5 } });
      const low = said(fill(1, "l"));
      const top = s.call("olive", "set", { id: "@world", component: "script-settings", value: { max: 64 } });
      const atTop = said(fill(53, "c"));
      const one = s.call("olive", "set", { id: "@world", component: "script-settings", value: { max: 1 } });
      const own = said(fill(1, "o"));
      return { dflt, five: five?.ok, low, top: top?.ok, atTop, one: one?.ok, own }; },
    good: (o) => o.five === true && o.top === true && o.one === true
      && /^too-many: .* would have 13 scripts; it allows 12, this server's default, which the world's owner may raise in @world\.script-settings\.max up to 64 \| remove one of the 12 here first, or add one fewer in this request \(it adds 1\), or the world's owner may raise @world\.script-settings\.max to 13 or more \(up to 64 on this server\)$/.test(o.dflt)
      && /^too-many: .* would have 13 scripts; it allows 5, which the world's owner sets in @world\.script-settings\.max \| remove 8 of the 12 here first, or the world's owner may raise @world\.script-settings\.max to 13 or more \(up to 64 on this server\)$/.test(o.low)
      && /^too-many: .* would have 65 scripts; it allows 64, which the world's owner sets in @world\.script-settings\.max \| remove one of the 64 here first, or add one fewer in this request \(it adds 1\): this server allows a world 64 at most$/.test(o.atTop)
      && /^too-many: .* would have 65 scripts; it allows 1, which the world's owner sets in @world\.script-settings\.max \| remove 64 of the 64 here first, or the world's owner may raise @world\.script-settings\.max to 64, this server's ceiling, and one must still go$/.test(o.own) },
  { id: "Q1c", what: "…and where the excess is the request's own installs, it says so rather than asking to remove scripts the world doesn't hold (review of #260)", run(s) { cast(s);
      s.call("olive", "set", { id: "@world", component: "script-settings", value: { max: 5 } });
      const u = s.call("bob", "upload", { text: onUse(`world.say("b");`) });
      for (let i = 0; i < 6; i++) s.call("bob", "create", { id: `b${i}`, model: "crate", place: { at: [i, 0] } }, 200);
      const r = s.call("bob", "batch", { requests: [0, 1, 2, 3, 4, 5].map((i) => ({ verb: "set", args: { id: `b${i}`, component: "script:p", value: { src: u.src, scope: { ids: "self", comps: [] }, on: ["use"] } } })) }, 200);
      return { r: r?.refused ? `${r.refused.code}: ${r.refused.reason} | ${r.refused.fix}` : r?.ok ? "ok" : JSON.stringify(r).slice(0, 200) }; },
    good: (o) => /^too-many: .* would have 6 scripts; it allows 5, which the world's owner sets in @world\.script-settings\.max \| add one fewer in this request \(it adds 6\), or the world's owner may raise @world\.script-settings\.max to 6 or more \(up to 64 on this server\)$/.test(o.r) },
  { id: "Q1d", what: "…and where neither the scripts here nor the request's own installs alone hold the excess, it says to take it from both (review of #260)", run(s) { cast(s);
      const u = s.call("bob", "upload", { text: onUse(`world.say("m");`) });
      for (let i = 0; i < 4; i++) s.call("bob", "create", { id: `m${i}`, model: "crate", place: { at: [i, 0] } }, 200);
      const val = { src: u.src, scope: { ids: "self", comps: [] }, on: ["use"] };
      const two = [0, 1].map((i) => s.call("bob", "set", { id: `m${i}`, component: "script:p", value: val }, 200));
      const one = s.call("olive", "set", { id: "@world", component: "script-settings", value: { max: 1 } });
      const r = s.call("bob", "batch", { requests: [2, 3].map((i) => ({ verb: "set", args: { id: `m${i}`, component: "script:p", value: val } })) }, 200);
      return { two: two.map((x: any) => x?.ok === true), one: one?.ok === true, r: r?.refused ? `${r.refused.code}: ${r.refused.reason} | ${r.refused.fix}` : r?.ok ? "ok" : JSON.stringify(r).slice(0, 200) }; },
    good: (o) => o.two.every(Boolean) && o.one && /^too-many: .* would have 4 scripts; it allows 1, which the world's owner sets in @world\.script-settings\.max \| take 3 away between the 2 here and the 2 this request adds, or the world's owner may raise @world\.script-settings\.max to 4 or more \(up to 64 on this server\)$/.test(o.r) },
  { id: "Q1", what: "reinstalling a script whose value was purged counts against the world's script limit, as a new one does", run(s) { cast(s);
      s.call("olive", "set", { id: "@world", component: "script-settings", value: { max: 1 } });
      for (const id of ["qa", "qb"]) s.call("bob", "create", { id, model: "crate", place: { at: [0, 0] } });
      const first = install(s, "bob", "qa", "p", onUse(`world.say("a");`), { scope: { ids: "self", comps: [] }, on: ["use"] }).r;
      const at = s.entries().findLastIndex((e: any) => e?.kind === "change" && JSON.stringify(e.body ?? {}).includes('"script:p"'));
      s.w().append({ kind: "redaction", actor: "system", body: { values: [{ seq: at }] } });
      const other = install(s, "bob", "qb", "p", onUse(`world.say("b");`), { scope: { ids: "self", comps: [] }, on: ["use"] }).r;
      const again = install(s, "bob", "qa", "p", onUse(`world.say("a2");`), { scope: { ids: "self", comps: [] }, on: ["use"] }).r;
      return { first: st(s, first), other: st(s, other), again: again?.ok ? "ok" : again?.refused?.code }; },
    good: (o) => o.other === "ok" && o.again === "too-many" },
  { id: "Q2", what: "a script whose value stands but whose install act was purged says why it doesn't run in the status view", run(s) { cast(s);
      s.call("bob", "create", { id: "qc", model: "crate", place: { at: [0, 0] } });
      install(s, "bob", "qc", "p", onUse(`world.say("c");`), { scope: { ids: "self", comps: [] }, on: ["use"] });
      const act = s.entries().findLastIndex((e: any) => e?.kind === "request" && e.verb === "set" && JSON.stringify(e.body ?? {}).includes('"script:p"'));
      s.w().append({ kind: "redaction", actor: "system", body: { values: [{ seq: act }] } });
      const v = s.call("olive", "scripts", { id: "qc" }); const view = (v?.scripts ?? []).find((x: any) => x.script === "script:p");
      return { act, view: view?.status, why: view?.why ?? null }; },
    good: (o) => o.act > 0 && o.view === "not-installed" && /answers for it/.test(o.why ?? "") },
  { id: "Q2b", what: "the remedy a purged install's why gives works: its installer can't set it again, an owner's set of the same value names no sponsor, and an owner's adopt makes it active", run(s) { cast(s);
      s.call("bob", "create", { id: "qd", model: "crate", place: { at: [0, 0] } });
      const { src } = install(s, "bob", "qd", "p", onUse(`world.say("d");`), { scope: { ids: "self", comps: [] }, on: ["use"] });
      const act = s.entries().findLastIndex((e: any) => e?.kind === "request" && e.verb === "set" && JSON.stringify(e.body ?? {}).includes('"script:p"'));
      s.w().append({ kind: "redaction", actor: "system", body: { values: [{ seq: act }] } });
      const view = () => (s.call("olive", "scripts", { id: "qd" })?.scripts ?? []).find((x: any) => x.script === "script:p");
      const why = view()?.why ?? null;
      const value = { src, scope: { ids: "self", comps: [] }, on: ["use"] };
      const bobSet = s.call("bob", "set", { id: "qd", component: "script:p", value });
      const ownerSame = s.call("olive", "set", { id: "qd", component: "script:p", value });
      const afterSame = view()?.status;
      const adopt = s.call("olive", "adopt", { id: "qd", script: "p" });
      return { act, why, bobSet: bobSet?.ok ? "ok" : bobSet?.refused?.code, ownerSame: ownerSame?.ok ? "ok" : ownerSame?.refused?.code, afterSame, adopt: adopt?.ok ? "ok" : adopt?.refused?.code, after: view()?.status }; },
    good: (o) => o.act > 0 && /adopt/.test(o.why ?? "") && !/set it again/.test(o.why ?? "") && o.bobSet === "rights" && o.ownerSame === "ok" && o.afterSame === "not-installed" && o.adopt === "ok" && o.after === "active" },
  // ---------------- M: v1 parity: the v1 SDK's three examples (today's kit: scripting/examples), ported to this API ----------------
  { id: "M1", what: "v1 parity: bellkeeper (use → a pendulum motion + say), greeter (enter → say, a count), lighthouse (a timer that speaks only if someone's here), ported", run(s) { cast(s);
      if (!D.presenceEvent) return { absent: true };
      // bellkeeper: kv → a component in scope; emit('motion') → set motion (pivot is its own component now); emit('say') → say
      s.call("bob", "create", { id: "bell1", model: "bell", components: { pivot: { pos: [0, 1.6, 0] } }, place: { at: [0, 0] } });
      install(s, "bob", "bell1", "keeper", `world.on("use", (e) => {
  if (e.action !== "ring") return;
  const rings = (world.get("self", "t/bellkeeper")?.rings ?? 0) + 1;
  world.set("self", "t/bellkeeper", { rings });
  world.set("self", "motion", { type: "pendulum", axis: [0, 0, 1], amp: 0.5, phase: 0, damp: 0.25, period: world.knobs.period ?? 2.2, t0: Date.now() });
  world.say((world.knobs.note ?? "the bell tolls") + " (" + rings + ") — rung by " + e.by);
});
`, { scope: { ids: "self", comps: ["t/bellkeeper", "motion"], say: true }, on: ["use"], knobs: { period: 2.2, note: "the bell tolls" } });
      s.call("bob", "set", { id: "bell1", component: "reactions", value: { ring: { kind: "script", script: "keeper" } } });
      const ring = s.call("vic", "use", { id: "bell1", action: "ring" });
      // greeter: world-level in v1; now a script lives on a thing (a sign), and hears every arrival
      s.call("bob", "create", { id: "sign", model: "crate", place: { at: [3, 0] } });
      install(s, "bob", "sign", "greeter", `world.on("enter", (e) => {
  const met = (world.get("self", "t/greeter")?.met ?? 0) + 1;
  world.set("self", "t/greeter", { met });
  world.say((world.knobs.greeting ?? "welcome") + ", " + (world.name(e.by) ?? e.by) + " — you are arrival #" + met);
});
`, { scope: { ids: "self", comps: ["t/greeter"], say: true }, on: ["enter"], knobs: { greeting: "welcome to the meadow" } });
      clock.advance(100); D.presenceEvent(s.w(), "enter", "vic");
      // lighthouse: world.every(60) → every: 60 in the component; people() → world.count()
      s.call("bob", "create", { id: "lamp1", model: "floor-lamp", place: { at: [-3, 0] } });
      install(s, "bob", "lamp1", "keeper", `world.on("tick", () => {
  const n = (world.get("self", "t/lighthouse")?.sweeps ?? 0) + 1;
  world.set("self", "t/lighthouse", { sweeps: n });
  const here = world.count();
  if (here > 0) world.say((world.knobs.text ?? "all clear") + " — sweep " + n + ", " + here + " soul(s) in view");
});
`, { scope: { ids: "self", comps: ["t/lighthouse"], say: true }, every: 60, knobs: { text: "all clear" } });
      s.call("vic", "move", { to: [0, 0, 2] });
      for (let i = 0; i < 3; i++) { s.advance(60000); s.tick(); }
      const says = s.entries().filter((e: any) => e.kind === "say" && isScriptActor(e.actor)).map((e: any) => e.body.text);
      NAMES.vic = "Vee"; // a rename in the directory afterwards: the act recorded no name, so the greeter's act can't be re-run to its say (skipped, said why)
      const A = AU ? AU.auditScripts(s.entries(), s.w().getBlob, { run: SB.runScript }) : null;
      return { ring: st(s, ring), motion: comp(s, "bell1", "motion")?.type, rings: comp(s, "bell1", "t/bellkeeper")?.rings, met: comp(s, "sign", "t/greeter")?.met, sweeps: comp(s, "lamp1", "t/lighthouse")?.sweeps, says,
        audit: A ? `${A.reran}/${A.acts} ${A.flags.map((f: any) => f.check).join(",")}` : null, skipped: A?.skipped?.length ?? null }; },
    opts: { nameOf: (id: string) => NAMES[id] ?? null },
    good: (o) => o.ring === "ran" && o.motion === "pendulum" && o.rings === 1 && o.met === 1 && o.sweeps === 2 && o.audit === "3/4 " && o.skipped === 1
      && o.says.includes("the bell tolls (1) — rung by vic") && o.says.includes("welcome to the meadow, Vic — you are arrival #1") && o.says.includes("all clear — sweep 2, 1 soul(s) in view") },
  // ---------------- V: translated v1 behaviours ----------------
  { id: "V1", what: "a translated v1 world's imported-behavior:<name> (a v1 binding) never runs; the status view says plainly it needs re-installing as script:<name>", run(s) { cast(s);
      const set = s.call("olive", "set", { id: "@world", component: "imported-behavior:greeter", value: { src: "store/scripts/0123456789abcdef.js", attach: "bell1", knobs: {}, author: "olive", ts: 1 } });
      s.call("olive", "create", { id: "bell1", model: "bell", components: { reactions: { ring: { kind: "script", script: "greeter" } } }, place: { at: [0, 0] } });
      const use = s.call("vic", "use", { id: "bell1", action: "ring" });
      const v = s.call("olive", "scripts", {}); return { set: show(set), imported: v.imported, use: code(use), fix: use.refused?.fix }; },
    good: (o) => o.set === "ok" && o.imported?.[0]?.status === "needs-reinstall" && /re-install it as script:<name>/i.test(o.imported?.[0]?.why) && o.imported?.[0]?.attach === "bell1"
      && o.use === "no-runtime" && /re-install it as script:greeter/.test(o.fix) },
  { id: "V2", what: "decision row 12: a thing whose main behaviour was carried (attach, no reactions, as the translator writes it) refuses an old event word as no-runtime, naming the behaviour, not 'offers nothing'", run(s) { cast(s);
      s.call("olive", "set", { id: "@world", component: "imported-behavior:chimer", value: { src: "store/scripts/0123456789abcdef.js", attach: "gong", knobs: {}, author: "olive", ts: 1 } });
      s.call("olive", "create", { id: "gong", model: "bell", place: { at: [1, 0] } });
      s.call("olive", "create", { id: "rock", model: "bell", place: { at: [2, 0] } });
      const named = s.call("vic", "use", { id: "gong", action: "chime" }), bare = s.call("vic", "use", { id: "gong" }), plain = s.call("vic", "use", { id: "rock", action: "chime" });
      return { named: code(named), why: named.refused?.reason, fix: named.refused?.fix, bare: code(bare), plain: code(plain) }; },
    good: (o) => o.named === "no-runtime" && /main's behaviour 'chimer'/.test(o.why ?? "") && /re-install it as script:chimer/.test(o.fix ?? "") && o.bare === "no-runtime" && o.plain === "no-action" },
  // ---------------- UQ: a stored rotation is a unit quaternion, whoever writes it ----------------
  { id: "UQ1", what: "a script's set of a transform with a scaled q stores the unit rotation, and the auditor's re-run agrees with the log", run(s) { cast(s);
      s.call("bob", "create", { id: "vane", model: "crate", place: { at: [0, 0] } });
      install(s, "bob", "vane", "turn", onUse(`world.set("self", "transform", { pos: [0, 0, 0], q: [0, 0, 0.5, 0.5], scale: [1, 1, 1] });`), { scope: { ids: "self", comps: ["transform"] }, on: ["use"] });
      s.call("bob", "set", { id: "vane", component: "reactions", value: { turn: { kind: "script", script: "turn" } } });
      const u = useSteady(s, "vic", { id: "vane", action: "turn" }); const q = comp(s, "vane", "transform")?.q;
      const A = AU ? AU.auditScripts(s.entries(), s.w().getBlob, { run: SB.runScript }) : null;
      return { u: show(u), q, len: q ? Math.hypot(...q) : null, flags: A?.flags.length, reran: A?.reran }; },
    good: (o) => o.u === "ok" && Math.abs(o.len - 1) < 1e-12 && Math.abs(o.q[2] - Math.SQRT1_2) < 1e-12 && o.flags === 0 && o.reran >= 1 },
  { id: "UQ2", what: "a reaction's set of a transform with a scaled q stores the unit rotation", run(s) { cast(s);
      s.call("bob", "create", { id: "door", model: "crate", place: { at: [0, 0] }, components: { reactions: { swing: { kind: "set", component: "transform", value: { pos: [0, 0, 0], q: [0, 0, 0.5, 0.5], scale: [1, 1, 1] } } } } });
      const u = s.call("vic", "use", { id: "door", action: "swing" }); const q = comp(s, "door", "transform")?.q;
      return { u: show(u), q, len: q ? Math.hypot(...q) : null }; },
    good: (o) => o.u === "ok" && Math.abs(o.len - 1) < 1e-12 && Math.abs(o.q[2] - Math.SQRT1_2) < 1e-12 },
  { id: "UQ3", what: "a put with a scaled q stores the unit rotation", run(s) { cast(s);
      s.call("bob", "create", { id: "cup", model: "crate", components: { grabbable: { who: "basic" } }, place: { at: [0, 0] } });
      s.call("vic", "move", { to: [0, 0, 0.5] }); s.call("vic", "grab", { id: "cup" });
      const p = s.call("vic", "put", { id: "cup", q: [0, 0.5, 0, 0.5] }); const q = comp(s, "cup", "transform")?.q;
      return { p: show(p), q, len: q ? Math.hypot(...q) : null }; },
    good: (o) => o.p === "ok" && Math.abs(o.len - 1) < 1e-12 && Math.abs(o.q[1] - Math.SQRT1_2) < 1e-12 },
  { id: "UQ4", what: "a return home and a reaction's reset, from a home whose q is only near a rotation, store the unit rotation", run(s) { cast(s);
      const hq = [0, 0.7072, 0, 0.7072];   // within the home check's 1e-3 of unit, not on it
      s.call("bob", "create", { id: "key", model: "crate", components: { grabbable: { who: "basic", returnAfter: 5 } }, place: { at: [0, 0] } });
      s.call("bob", "set", { id: "key", component: "home", value: { pos: [0, 0, 0], q: hq } });   // set outright, as a builder may
      s.call("bob", "create", { id: "box", model: "crate", components: { home: { pos: [3, 0, 0], q: hq } }, place: { at: [3, 0] } });
      s.call("bob", "set", { id: "box", component: "transform", value: { pos: [4, 0, 2], q: [0, 0, 0, 1], scale: [1, 1, 1] } });
      s.call("bob", "set", { id: "box", component: "reactions", value: { tidy: { kind: "reset", targets: ["box"] } } });
      s.call("vic", "move", { to: [0, 0, 0.5] }); s.call("vic", "grab", { id: "key" }); s.call("vic", "move", { to: [0, 0, 2] }, 1000); s.call("vic", "put", { id: "key" });
      s.advance(10000); s.call("vic", "look", {}); const kq = comp(s, "key", "transform")?.q;
      const r = s.call("vic", "use", { id: "box", action: "tidy" }); const bq = comp(s, "box", "transform")?.q;
      return { kq, bq, r: show(r), kl: kq ? Math.hypot(...kq) : null, bl: bq ? Math.hypot(...bq) : null }; },
    good: (o) => o.r === "ok" && Math.abs(o.kl - 1) < 1e-12 && Math.abs(o.bl - 1) < 1e-12 && Math.abs(o.kq[1] - Math.SQRT1_2) < 1e-9 && Math.abs(o.bq[1] - Math.SQRT1_2) < 1e-9 },
  // ---------------- H: hygiene and syntax ----------------
  { id: "H1", what: "41 #16 Trojan Source at upload: U+202E inside a comment; code at column 4,000; a BOM; a zero-width space", run(s) { cast(s);
      const up = (t: string) => code(s.call("bob", "upload", { text: t }));
      return { bidi: up(`// harmless ‮ ;)"neewteb"\nworld.on("use", () => {});`), wide: up(`world.on("use", () => {});${" ".repeat(4000)}world.set("self","t/a",1)`), bom: up(`﻿world.on("use", () => {});`), zw: up(`world.on("use", () => { const a​ = 1; });`) }; },
    good: (o) => o.bidi === "trojan-source" && o.wide === "long-line" && o.bom === "source-bom" && o.zw === "trojan-source" },
  { id: "H2", what: "…and at install (what binds): a blob put without upload's check is still refused when set as a script", run(s) { cast(s);
      s.call("bob", "create", { id: "box", model: "crate", place: { at: [0, 0] } });
      const src = s.w().putBlob({ lang: "js", api: 1, text: `// harmless ‮ ;)\nworld.on("use", () => {});` });
      const r = s.call("bob", "set", { id: "box", component: "script:a", value: { src, scope: { ids: "self", comps: ["t/a"] }, on: ["use"] } });
      return { r: code(r), why: r.refused?.reason }; },
    good: (o) => o.r === "trojan-source" && /U\+202E/.test(o.why) },
  { id: "H4", what: "a scope naming a typo of a registered component (lit → light) is refused at install, not at every run", run(s) { cast(s);
      s.call("bob", "create", { id: "box", model: "crate", place: { at: [0, 0] } });
      const r = install(s, "bob", "box", "a", onUse(`world.set("self", "lit", true);`), { scope: { ids: "self", comps: ["lit"] }, on: ["use"] }).r;
      const own = install(s, "bob", "box", "b", onUse(`world.set("self", "t/glow", true);`), { scope: { ids: "self", comps: ["t/glow", "my.place/lit"] }, on: ["use"] }).r;
      return { r: code(r), dym: r.refused?.didYouMean?.[0], own: show(own) }; },
    good: (o) => o.r === "schema" && o.dym === "light" && o.own === "ok" },
  { id: "H5", what: "uploads are rate-limited (20 a person a minute: a blob costs storage and a parse, and logs nothing)", run(s) { cast(s);
      const rs = []; for (let i = 0; i < 22; i++) rs.push(code(s.call("bob", "upload", { text: `world.on("use", () => {}); // ${i}` }, 10)) ?? "ok");
      s.advance(61000); rs.push(code(s.call("bob", "upload", { text: "// later" })) ?? "ok");
      return { rs }; },
    good: (o) => o.rs.slice(0, 20).every((x: string) => x === "ok") && o.rs[20] === "rate" && o.rs[21] === "rate" && o.rs[22] === "ok" },
  { id: "H6", what: "with no QuickJS (a host whose runtime didn't load), checkSyntax answers undefined (unchecked), not null (clean), and a dry upload says the syntax went unchecked instead of claiming it parses", run(s) {
      if (!SB) return { absent: true };
      const plug = path.join(root, "no-quickjs.ts"), f = path.join(root, "noq-probe.ts");
      fs.writeFileSync(plug, `Bun.plugin({ name: "no-quickjs", setup(b) { b.module("quickjs-emscripten", () => ({ exports: { getQuickJS: async () => { throw new Error("stand-in: no QuickJS here"); } }, loader: "object" })); } });\n`);
      fs.writeFileSync(f, `const { checkSyntax } = await import(${JSON.stringify(TREE + "shared/protocol/sandbox.js")});\nconsole.log(JSON.stringify({ bad: String(checkSyntax("function {")), fine: String(checkSyntax("1")) }));\n`);
      const r = Bun.spawnSync(["bun", "--preload", plug, f], { env: { ...process.env, BUN_RUNTIME_TRANSPILER_CACHE_PATH: "0" }, timeout: 30_000 });
      let child: any; try { child = JSON.parse(r.stdout.toString()); } catch { child = { raw: `${r.stdout}${r.stderr}`.slice(0, 300) }; }
      cast(s); const dry = s.call("bob", "upload", { text: "function {", dry: true });
      return { child, dry: show(dry), note: dry.note ?? null }; },
    opts: { scripts: SB?.SANDBOX ? { ...SB.SANDBOX, checkSyntax: () => undefined } : null },   // the authority side: what that host's checkSyntax hands scriptrun
    good: (o) => o.child.bad === "undefined" && o.child.fine === "undefined" && o.dry === "ok" && /unchecked/.test(o.note ?? "") && !/parses/.test(o.note ?? "") },
  { id: "H7", what: "a deleted script's console ring leaves presence.scripts (saved whole with presence) once the request drains; a live script's stays", run(s) { cast(s);
      s.call("bob", "create", { id: "box", model: "crate", place: { at: [0, 0] } });
      for (const n of ["a", "b"]) install(s, "bob", "box", n, onUse(`world.set("self", "t/${n}", 1);`), { scope: { ids: "self", comps: [`t/${n}`] }, on: ["use"] });
      s.call("bob", "set", { id: "box", component: "reactions", value: { a: { kind: "script", script: "a" }, b: { kind: "script", script: "b" } } });
      s.call("vic", "use", { id: "box", action: "a" }); s.call("vic", "use", { id: "box", action: "b" });
      const before = Object.keys(s.w().presence.scripts ?? {}).sort();
      const del = s.call("bob", "delete", { id: "box", component: "script:a" });
      const after = Object.keys(s.w().presence.scripts ?? {}).sort();
      return { before, del: show(del), after }; },
    good: (o) => JSON.stringify(o.before) === JSON.stringify(["box|a", "box|b"]) && o.del === "ok" && JSON.stringify(o.after) === JSON.stringify(["box|b"]) },
  { id: "PV1", what: "a script runs as its sponsor whoever set it off: one a reader without inspect sets off (refused: it writes a hidden thing too big) reads the same in the owner's scripts roster as one the owner sets off, naming what it wrote", run(s) {
      s.call("olive", "create-world", { title: s.name }); for (const [who, role] of [["bob", "builder"], ["vic", "basic"]]) s.call("olive", "set", { id: "@world", component: `roles:${who}`, value: { role } });
      const why: Record<string, string> = {};
      for (const user of ["vic", "olive"]) { const bell = `bell${user}`, vault = `vault${user}`;
        s.call("bob", "create", { id: vault, model: "crate", components: { hidden: true }, place: { at: [3, user === "vic" ? 0 : 3] } });
        s.call("bob", "create", { id: bell, model: "bell", place: { at: [0, user === "vic" ? 0 : 3] } });
        install(s, "bob", bell, "bell", `world.on("use", (e) => { world.set("${vault}", "t/bell", { s: "x".repeat(70000) }); });\n`, { scope: { ids: [vault], comps: ["t/bell"] }, on: ["use"] });
        s.call("bob", "set", { id: bell, component: "reactions", value: { ring: { kind: "script", script: "bell" } } });
        useSteady(s, user, { id: bell, action: "ring" }); }
      for (const x of s.call("olive", "scripts", {}).scripts ?? []) for (const user of ["vic", "olive"]) if (x.id === `bell${user}`) why[user] = String(x.last?.at(-1)?.why ?? "").replaceAll(`vault${user}`, "VAULT");
      return why; },
    good: (o) => !!o.vic && o.vic === o.olive && o.vic.startsWith("VAULT.t/bell is ") },
  { id: "H3", what: "source that doesn't parse is refused at upload and at install, with the line", run(s) { cast(s);
      s.call("bob", "create", { id: "box", model: "crate", place: { at: [0, 0] } });
      const u = s.call("bob", "upload", { text: "world.on('use', () => {\n  world.set('self', 't/a' 1);\n});" });
      const src = s.w().putBlob({ lang: "js", api: 1, text: "world.on('use', () => {\n  world.set('self', 't/a' 1);\n});" });
      const r = s.call("bob", "set", { id: "box", component: "script:a", value: { src, scope: { ids: "self", comps: ["t/a"] }, on: ["use"] } });
      return { u: code(u), r: code(r), why: r.refused?.reason }; },
    good: (o) => o.u === "syntax" && o.r === "syntax" && /line 2/.test(o.why) },
];

// ---------------- S: the real server ----------------
const serverCases: Case[] = [{ id: "S1", server: true, what: "the server: a world builds no v1 BehaviorHost; `use` → script over a WebSocket; a timer fires on the server's own tick; enter reaches scripts; the debug roster lists the authority's view", run: async () => {
  const W4 = path.join(root, "srv"); fs.mkdirSync(W4, { recursive: true });
  const env = { ...process.env, TRUST_NAMES: "1", WORLDS_DIR: W4, ...scratchState(path.join(root, "opt")), SKIP_OPT_SWEEP: "1", BUN_RUNTIME_TRANSPILER_CACHE_PATH: "0", JOIN_TOKEN: "", SERVER_OPERATORS: "", EIDO_FLIGHT_REHEARSAL: "" };
  const f = Bun.spawnSync(["bun", "tools/world.ts", "found", "chimes", "--owner", "Ann"], { cwd: ENGINE, env });
  if (f.exitCode !== 0) return { found: f.stderr.toString() };
  const srv = await startServer(env, root, { from: 9300, probe: "/worlds", ms: 115_000, cwd: ENGINE, tag: "srv" });
  const { port } = srv;
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
  try {
    if (srv.dead) return { up: false, err: fs.existsSync(srv.errPath) ? fs.readFileSync(srv.errPath, "utf8").slice(-600) : "" };
    const client = async (name: string) => { const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`); const msgs: any[] = []; const waiters = new Map(); let n = 0;
      ws.onmessage = (ev) => { const m = JSON.parse(String(ev.data)); msgs.push(m); if (m.type === "reply") { const fn = waiters.get(m.id); if (fn) { waiters.delete(m.id); fn(m.reply); } } };
      await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
      ws.send(JSON.stringify({ type: "join", hello: helloOf(), world: "chimes", id: name, avatar: "", replica: true }));
      await tryUntil(`${name}'s join is answered`, () => msgs.some((m) => m.type === "snapshot" || m.type === "error"), { ms: 3000, step: 50 });
      return { ws, msgs, you: msgs.find((m) => m.type === "snapshot")?.actor, req: (verb: string, args: any = {}) => new Promise<any>((res) => { const rid = `${name}-${++n}`; waiters.set(rid, (r: any) => res(IDS.back(r))); ws.send(JSON.stringify({ type: "request", id: rid, verb, args: IDS.out(verb, args) })); setTimeout(() => { if (waiters.delete(rid)) res({ ok: false, refused: { code: "timeout" } }); }, 8000); }),
        send: (m: any) => ws.send(JSON.stringify(m)) }; };
    const ann = await client("Ann");
    const mk = await ann.req("create", { id: "bell1" });
    const up1 = await ann.req("upload", { text: BELL });
    const inst = await ann.req("set", { id: "bell1", component: "script:bell", value: { src: up1.src, scope: { ids: "self", comps: ["t/bell"], say: true }, on: ["use"] } });
    await ann.req("set", { id: "bell1", component: "reactions", value: { ring: { kind: "script", script: "bell" } } });
    const up2 = await ann.req("upload", { text: `world.on("tick", () => world.set("self", "t/beats", (world.get("self", "t/beats") ?? 0) + 1));\nworld.on("enter", (e) => world.set("self", "t/hello", e.by));\n` });
    const clock = await ann.req("set", { id: "bell1", component: "script:clock", value: { src: up2.src, scope: { ids: "self", comps: ["t/beats", "t/hello"] }, on: ["enter"], every: 5 } });
    let bob = await client("Bob"); await sleep(300);
    // "busy" is the authority's fairness answer (its script duty: 500 ms of each real second, 300 for one world), not this
    // path failing: on a slow or loaded host the enter script's first run can spend this world's share, so the use waits
    // for the next second and asks again (nothing was written by the refused one, so rung stays exact)
    let ring: any, ringBusy = 0;
    for (;;) { ring = await bob.req("use", { id: "bell1", action: "ring" }); if (ring.script?.code !== "busy" || ringBusy >= 10) break; ringBusy++; await pause("the next second of script duty", 1100); }
    const B1 = IDS.of("bell1");   // the id the authority minted for the suite's bell1
    const readWorld = () => { const L = F.readLog(fs.readFileSync(path.join(W4, "chimes", "world.jsonl"))); const st = F.fold(L).entities[B1]?.c ?? {};
      return { L, st0: st, tickActs: L.filter((e: any) => e.kind === "request" && e.actor === `script:${B1}` && e.body?.on === "tick").length }; };
    // two 5 s periods on the server's 1 s clock (the first only arms the timer): at least 11.5 s, then up to 30 s more on a
    // slow host; an enter refused busy is asked again by joining again (each join is an enter)
    let w: any, waited = 0, rejoined = 0; await sleep(11500);
    for (;;) { w = readWorld(); if ((w.tickActs >= 1 && w.st0["t/beats"] >= 1 && w.st0["t/hello"] === bob.you) || waited >= 30000) break;
      if (w.st0["t/hello"] !== bob.you && waited && waited % 10000 === 0 && rejoined < 2) { const seen = bob.msgs; bob.ws.close(); await sleep(300); bob = await client("Bob"); bob.msgs.unshift(...seen); rejoined++; }
      await sleep(1000); waited += 1000; }
    const { L, st0, tickActs } = w;
    const dbg = await new Promise<any>((res) => { const on = (ev: any) => { const m = JSON.parse(String(ev.data)); if (m.type === "debug" && m.reqId === "d1") { ann.ws.removeEventListener("message", on); res(m); } };
      ann.ws.addEventListener("message", on); ann.send({ type: "debug", scripts: true, reqId: "d1" }); setTimeout(() => res(null), 3000); });
    const srvLog = fs.readFileSync(srv.logPath, "utf8") + (fs.existsSync(srv.errPath) ? fs.readFileSync(srv.errPath, "utf8") : "");
    ann.ws.close(); bob.ws.close();
    return { mk: mk.ok, inst: show(inst), clock: show(clock), ring: ring.script?.status, ringBusy, waited, rejoined, ringWhy: ring.script?.status === "ran" ? undefined : `${ring.script?.code}: ${ring.script?.why ?? show(ring)}`.slice(0, 160), rung: st0["t/bell"]?.rung, tickActs, beats: st0["t/beats"], hello: st0["t/hello"] === bob.you,
      sawScript: bob.msgs.some((m) => m.type === "log" && m.entries.some((e: any) => e.actor === `script:${B1}` && e.body?.on === "tick")),
      roster: dbg?.events?.map((e: any) => `${String(e.id).replace(B1, "bell1")}:${e.status}`), v1Host: /\[behaviors\]|behavior tick/.test(srvLog), malformed: F.fold(L).diagnostics.filter(([, c]: any) => String(c).startsWith("malformed")).length };
  } finally { await srv.close(); }
}, good: (o) => o.mk && o.inst === "ok" && o.clock === "ok" && o.ring === "ran" && o.rung === 1 && o.tickActs >= 1 && o.beats >= 1 && o.hello && o.sawScript
  && o.roster?.includes("bell1/bell:active") && o.roster?.includes("bell1/clock:active") && !o.v1Host && o.malformed === 0 }];

serverCases.push({ id: "S3", server: true, what: "the server: `debug {script}` keeps a say from before the asker arrived out of the console ring; the owner (no floor) still reads it",
  run: async () => {
    const W4 = path.join(root, "srv3"); fs.mkdirSync(W4, { recursive: true });
    const env = { ...process.env, TRUST_NAMES: "1", WORLDS_DIR: W4, ...scratchState(path.join(root, "opt")), SKIP_OPT_SWEEP: "1", BUN_RUNTIME_TRANSPILER_CACHE_PATH: "0", JOIN_TOKEN: "", SERVER_OPERATORS: "", EIDO_FLIGHT_REHEARSAL: "" };
    const f = Bun.spawnSync(["bun", "tools/world.ts", "found", "chimes", "--owner", "Ann"], { cwd: ENGINE, env }); if (f.exitCode !== 0) return { found: f.stderr.toString() };
    const srv = await startServer(env, root, { from: 9700, probe: "/worlds", ms: 115_000, cwd: ENGINE, tag: "srv3" });
    const { port } = srv;
    try {
      if (srv.dead) return { up: false };
      const client = async (name: string) => { const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`); const msgs: any[] = []; const waiters = new Map(); let n = 0;
        ws.onmessage = (ev) => { const m = JSON.parse(String(ev.data)); msgs.push(m); const k = m.type === "reply" ? m.id : m.type === "debug" ? m.reqId : null; const fn = waiters.get(k); if (fn) { waiters.delete(k); fn(m.type === "reply" ? m.reply : m); } };
        await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
        ws.send(JSON.stringify({ type: "join", hello: helloOf(), world: "chimes", id: name, avatar: "", replica: true }));
        await tryUntil(`${name}'s join is answered`, () => msgs.some((m) => m.type === "snapshot" || m.type === "error"), { ms: 3000, step: 50 });
        const ask = (m: any) => new Promise<any>((res) => { const rid = `${name}-${++n}`; waiters.set(rid, res); ws.send(JSON.stringify(m.type === "request" ? { ...m, id: rid } : { ...m, reqId: rid })); setTimeout(() => { if (waiters.delete(rid)) res({ timeout: true }); }, 8000); });
        return { ws, req: (verb: string, args: any = {}) => ask({ type: "request", verb, args: IDS.out(verb, args) }).then((r) => IDS.back(r)), debug: (script: string) => ask({ type: "debug", script, limit: 50 }) }; };
      const ann = await client("Ann");
      await ann.req("create", { id: "ear" }); const E = IDS.of("ear");
      const u = await ann.req("upload", { text: `world.on("say", (e) => { console.log("heard " + e.text); });\n` });
      const inst = await ann.req("set", { id: "ear", component: "script:echo", value: { src: u.src, scope: { ids: "self", comps: [] }, on: ["say"] } });
      const said = await ann.req("say", { text: "early secret" });
      await tryUntil("the echo heard it", async () => JSON.stringify((await ann.debug(`${E}/echo`)).events ?? []).includes("early secret"), { ms: 5000, step: 100 });
      const bob = await client("Bob"); const b = await bob.debug(`${E}/echo`), a = await ann.debug(`${E}/echo`);
      ann.ws.close(); bob.ws.close();
      return { inst: show(inst), said: said.ok, bob: JSON.stringify(b.events ?? null), ann: JSON.stringify(a.events ?? null) };
    } finally { await srv.close(); }
  }, good: (o) => o.inst === "ok" && o.said && o.ann.includes("early secret") && o.bob !== "null" && /say: nothing/.test(o.bob) && !o.bob.includes("early secret") });

serverCases.push({ id: "S2", server: true, what: "the server: while a hostile script (indexOf on crafted text) runs in one world, another world's requests keep answering within the deadline; each hostile run is stopped and shows as a failure (time) against its script",
  run: async () => {
    const W4 = path.join(root, "srv2"); fs.mkdirSync(W4, { recursive: true });
    const env = { ...process.env, TRUST_NAMES: "1", WORLDS_DIR: W4, ...scratchState(path.join(root, "opt")), SKIP_OPT_SWEEP: "1", BUN_RUNTIME_TRANSPILER_CACHE_PATH: "0", JOIN_TOKEN: "", SERVER_OPERATORS: "", EIDO_FLIGHT_REHEARSAL: "", EIDO_METER_SCALE: "1",
      ...(opt("sandbox") ? { EIDO_SANDBOX: opt("sandbox") } : {}) };   // scale 1: the shipped deadline (EIDO_METER_SCALE scales the script backstop too)
    for (const wn of ["alpha", "beta"]) { const f = Bun.spawnSync(["bun", "tools/world.ts", "found", wn, "--owner", "Ann"], { cwd: ENGINE, env }); if (f.exitCode !== 0) return { found: f.stderr.toString() }; }
    const srv = await startServer(env, root, { from: 9500, probe: "/worlds", ms: 115_000, cwd: ENGINE, tag: "srv2" });
    const { port } = srv;
    const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
    try {
      if (srv.dead) return { up: false };
      const client = async (world: string, name: string) => { const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`); const msgs: any[] = []; const waiters = new Map(); let n = 0;
        ws.onmessage = (ev) => { const m = JSON.parse(String(ev.data)); msgs.push(m); if (m.type === "reply") { const fn = waiters.get(m.id); if (fn) { waiters.delete(m.id); fn(m.reply); } } };
        await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
        ws.send(JSON.stringify({ type: "join", hello: helloOf(), world, id: name, avatar: "", replica: true }));
        await tryUntil(`${name}'s join is answered`, () => msgs.some((m) => m.type === "snapshot" || m.type === "error"), { ms: 3000, step: 50 });
        return { ws, req: (verb: string, args: any = {}) => new Promise<any>((res) => { const rid = `${name}-${++n}`; waiters.set(rid, (r: any) => res(IDS.back(r))); ws.send(JSON.stringify({ type: "request", id: rid, verb, args: IDS.out(verb, args) })); setTimeout(() => { if (waiters.delete(rid)) res({ ok: false, refused: { code: "timeout" } }); }, 30000); }) }; };
      const ann = await client("alpha", "Ann"), bea = await client("beta", "Bea");
      await ann.req("create", { id: "box" });
      const u = await ann.req("upload", { text: `world.on("use", () => { const n = 8e4; const t = "a".repeat(2 * n); t.indexOf("a".repeat(n) + "b"); });\n` });
      const inst = await ann.req("set", { id: "box", component: "script:spin", value: { src: u.src, scope: { ids: "self", comps: ["t/n"] }, on: ["use"] } });
      await ann.req("set", { id: "box", component: "reactions", value: { spin: { kind: "script", script: "spin" } } });
      await sleep(800); // the world now holds a script: its sandbox processes warm
      const rounds = [];
      // three rounds the script really ran in (a round the host starved says "unavailable": stopped at the same deadline,
      // but no verdict on the script, so it doesn't count toward the three; at most 8 rounds in all)
      for (let i = 0; i < 8 && rounds.filter((r: any) => r.code !== "unavailable").length < 3; i++) {
        const t0 = performance.now(); let done: any = null; const p = ann.req("use", { id: "box", action: "spin" }).then((r) => { done = { r, ms: performance.now() - t0 }; });
        const lat: number[] = []; while (!done && performance.now() - t0 < 20000) { const t1 = performance.now(); await bea.req("look", {}); lat.push(performance.now() - t1); await pause("the other world's looks are paced while the script spins", 20); }
        await p; rounds.push({ status: done.r.script?.status, code: done.r.script?.code, ms: Math.round(done.ms), maxOther: Math.round(Math.max(...lat)), looks: lat.length });
        await pause("a new second of script duty", 1100);
      }
      if (rounds.some((r: any) => r.code === "unavailable") && rounds.filter((r: any) => r.code !== "unavailable").length === 3) SUITE.flaky("S2", "sandbox answered unavailable", rounds.length);
      const sv = await ann.req("scripts", { id: "box" });
      ann.ws.close(); bea.ws.close();
      return { inst: show(inst), rounds, status: sv.scripts?.[0]?.status, last: sv.scripts?.[0]?.last?.at(-1)?.code };
    } finally { await srv.close(); }
  }, good: (o) => o.inst === "ok" && o.rounds.filter((r: any) => r.code !== "unavailable").length === 3 && o.rounds.every((r: any) => (r.code === "unavailable" || (r.status === "failed" && r.code === "time")) && r.ms < 800 && r.maxOther < 800) && o.last === "time" });

// ---------------- run ----------------
const SUITE = suite("scripts-check", { cap: 700 }); let na = 0;
// The I rows test isolation itself (a killed process, the deadline held against a native builtin). A host without it
// (Windows: shared/protocol/sandbox.js fifoOk) runs scripts only in-process, on the operator's EIDO_SANDBOX=inprocess,
// where those guarantees are the documented gap, so they print OPTIONAL with the reason (the gate receipt shows them).
// I0 keeps that from hiding a regression: isolation must be on everywhere else.
const { SANDBOX: SBX } = await import("../../shared/protocol/sandbox.js");
const isolating = !!SBX.isolated(), mustIsolate = process.platform !== "win32" && process.env.EIDO_SANDBOX !== "inprocess";
SUITE.ok(isolating || !mustIsolate, `(I0) isolation is on on every host but Windows and EIDO_SANDBOX=inprocess (here: ${process.platform}${process.env.EIDO_SANDBOX === "inprocess" ? ", inprocess" : ""}, isolated ${isolating})`);
const all = [...cases, ...(argv.includes("--no-server") ? [] : serverCases)];
for (const c of all) {
  if (ONLY && !ONLY.includes(c.id)) continue;
  // printed as OPTIONAL, which the gate's receipt records (run.ts `optional`), never as a silent n/a
  if (!isolating && (/^I\d/.test(c.id) || c.id === "S2")) { na++; SUITE.optional(c.id, `not run, no isolation on ${process.platform}${process.env.EIDO_SANDBOX === "inprocess" ? " (EIDO_SANDBOX=inprocess)" : ""} — ${c.what}`); continue; }
  currentCase = c.id;
  let o: any, good = false;
  try { o = c.server ? await c.run(null) : c.run(session(c.opts)); good = !!c.good(o) && !o?.absent; } catch (e: any) { o = { threw: `${e?.constructor?.name}: ${e?.message}`.slice(0, 300) }; }
  SUITE.ok(good, `${c.id.padEnd(4)} ${c.what}`, o);
}
SUITE.done(`${na ? `, ${na} not applicable (no isolation here)` : ""}`);
