// test/protocol/roles-check.ts — roles, permissions and moderation through the real authority (RESEARCH-roles-moderation-2026-10-06;
// PLAN decisions 10-06: the Sanctioned Society — ranked membership only, banned as the state outside it).
//   bun test/protocol/roles-check.ts                 every case
//   bun test/protocol/roles-check.ts --only R1,S2    just those
//   bun test/protocol/roles-check.ts --tree <dir>    against another checkout's shared/ (a mutant)
//   (a whole-suite --control against 6c4eb3c8, before roles, ran until the 10-07 authority move; see the commit)
//   bun test/protocol/roles-check.ts --mutants       remove each gate in turn (a copy of the tree): its named cases must go
//                                               red; a no-op control mutation must stay green
// Cases:
//   B1  no `role` variable is compared to a built-in role name outside roles.js, in shared/ server/ client/ mcpl/ (tools/
//       isn't walked: the frozen v1 fold compares role === "owner")
//   K   kept: what the authority did before roles, unchanged
//   R   S1 ranks, definitions, the effective set
//   S   S2 thing and world writes go through permissions
//   M   S3 moderation tools: warn, mute, unmute, kick, ban, unban, the grant rule, script pauses, modlog/bans
//   LK  a lock's strength is its setter's rank now; WS world settings that reach the authority (body-default, keep-owner)
//   T   S5 translation: v1 gen/fly → can
//   P   S6 the person menu (personActions, pure)
//   F, V  the two reviews' findings, each red before its fix
//   IN  perception and inspection (PROTOCOL §7, shared/protocol/perceive.js): a hidden thing doesn't exist for a reader
//       without inspect; inspect, lint, scripts, blueprints and others' history are inspection; a hint: false action isn't
//       told; a world switches inspect on for basic; a role that held build before inspect existed keeps it; a refusal,
//       a request's own entry and a reply say no more than perception (a blocker, expect, a handler's grant); undo
//       without inspect is decided from the act alone; a role on @world is the one write such a reader makes; a reply
//       reads ids by where they stand, never as words; IN16 is noninterference: twin worlds, hidden things named with words
//       (every string its replies carry), with non-words, or gone, must answer a reader without inspect byte for byte
//       alike; IN17 the round-6 rests and resets IN16 doesn't reach; IN18 a lock is inspection (one line, as a handler's, and in a socket's words); IN19 the record keeps
//       the true reason (return-held); IN22 inspect reads as build where unset (roles.js PARENT), a stored false wins; IN23 no pause without inspect
//   PL  the basic role (visitor → member → basic, none gone; member and guest reserved; a stored member reads as basic
//       wherever a stored value is read: the fold, elide, a blueprint update, history; a stored guest is no role, and a
//       who naming it admits owners only, admits included); W, LW `who` as a role id, {permission} or {roles}, and a lock's words
// @ts-nocheck
import "../harness/fixture-ids.ts";   // fixtures seed the ids they read (R 10-17: writers never choose ids)
import fs from "node:fs";
import path from "node:path";
import { ENGINE, scratch } from "../gate/common.ts";
import { runMutants, mutantTree, selfRunner } from "../gate/mutants.ts";
import { readLogBytes, appendDurable, putBlobFile } from "../../server/durable.ts";
import { custodyAt, modLogAt } from "../../server/custody.ts";
import { labClock, pinned } from "../gate/clock.ts";
import { suite } from "../gate/suite.ts";
import { LAB_CATALOGUE, MODELS as LAB_MODELS } from "../harness/labmodels.js";

const argv = process.argv.slice(2);
// --control was retired (the header says why); refuse it, so a caller asking for it never reads an ordinary green run as one
if (argv.includes("--control")) { console.log("FAIL --control was retired (see this file's header); --mutants gives the per-gate red evidence"); process.exit(1); }
const opt = (k: string) => { const i = argv.indexOf(`--${k}`); return i >= 0 ? argv[i + 1] : undefined; };

// [name, file (under shared/), find, replace, cases that must turn red], an exact text replacement; a mutation whose text
// isn't found exactly once is itself a failure (the gate moved: update the list)
const MUTANTS: [string, string, string | [string, string][], string, string[]][] = [
  // IN (perception and inspection)
  ["a hidden thing is perceivable", "protocol/perceive.js", "if (c && (c.hidden === true || c.disabled === true)) return k;", "if (c && (c.disabled === true)) return k;", ["IN1", "IN2"]],
  ["inspect open to anyone who can see the thing", "protocol/authority/reads.js", "    if (!viewerOf().all) return inspection(a.id, \"inspect\");\n", "", ["IN1"]],
  ["look reads the record, not the projection", "protocol/authority/reads.js", "st = seenAround(real, told.map(([id]) => id));", "st = real;", ["IN1", "IN3"]],
  ["a reference to a thing you can't perceive kept", "protocol/perceive.js", "  return mapRefs(k, pv, (x) => (sees(x) ? x : null)).value;", "  return pv;", ["IN1"]],
  ["the dispatch lets a thing you can't perceive through", "protocol/authority.js", "|| !st.entities[id] || CTX.seen(id)) return;", "|| true) return;", ["IN1", "IN2"]],
  ["build verbs read what they name before refusing", "protocol/authority.js", "if (w.exists && CTX.seen && changesTheWorld(verb, args))", "if (false)", ["IN2", "IN22"]],
  ["sculpt, sky, weather, upload and force without inspect", "protocol/authority.js", ", \"adopt\", \"sculpt\", \"sky\", \"weather\", \"upload\", \"force\"]);", ", \"adopt\"]);", ["IN22"]],
  ["a script's dry run without inspect", "protocol/authority.js", " || (verb === \"scripts\" && a?.test !== undefined)", "", ["IN22"]],
  ["a hint: false key offered to open a locked door", "protocol/authority/use.js", " && !(CTX.seen && h.hint === false)", "", ["IN3"]],
  ["undo says whose act it is before the reader's gate", "protocol/authority/undo.js", "  if (a.act !== undefined) seenGate(", "  if (false) seenGate(", ["IN12"]],
  ["undo: someone else's act is a reader's own", "protocol/authority/undo.js", "const r = t?.actor === ctx.actor ? result(t.seq) : null", "const r = t ? result(t.seq) : null", ["IN12"]],
  ["a reader's own undo isn't theirs to redo", "protocol/authority/undo.js", "t?.actor === ctx.actor && t.verb === \"undo\"; i++)", "false; i++)", ["IN12"]],
  ["a redo of a reader's own use needs build", "protocol/authority/undo.js", "E[uq]?.actor === ctx.actor && E[uq].verb === \"undo\"; i++)", "false; i++)", ["IN12"]],
  ["a bare undo names whose change was latest to a reader without inspect", "protocol/authority/undo.js", " && last.actor !== ctx.actor && !CTX.seen ? ", " && last.actor !== ctx.actor ? ", ["IN12"]],
  ["expect names a hidden thing as it is", "protocol/authority.js", "  if (Array.isArray(args.expect)) for (const x of args.expect) if (x && typeof x === \"object\") swap(x, \"id\");\n", "", ["IN2", "IN9"]],
  ["the request entry records the stand-in id", "protocol/authority/writes.js", "body: UP.unalias ? UP.unalias(body) : body });", "body });", ["IN9"]],
  // perceive.js's table (REPLY, REFUSED): ids by where they stand
  ["a field's name read as a thing's id", "protocol/perceive.js", "if (s[\"*keys\"] && at(k, s[\"*keys\"], `${p}:key`) === undefined) continue;", "if (at(k, s[\"*keys\"] ?? \"thing\", `${p}:key`) === undefined) continue;", ["IN15", "IN16"]],
  ["a word read as an id (find's model ball, a door's sit)", "protocol/perceive.js", ": (kind === T || MINTED.test(s)) && hides(s) ? undefined : s), sees);", ": hides(s) ? undefined : s), sees);", ["IN15", "IN16"]],
  ["a minted id at a word's place told", "protocol/perceive.js", ": (kind === T || MINTED.test(s)) && hides(s) ? undefined : s), sees);", ": kind === T && hides(s) ? undefined : s), sees);", ["IN15"]],
  // attach (a record) and dropped (a list) stand for the table's key-level typing, which IN16 reads for every key (round 12)
  ["a reply field that names a thing read as words (attach)", "protocol/perceive.js", "attach: { to: T, host: T, socket: W,", "attach: { to: W, host: W, socket: W,", ["IN16"]],
  ["a lock told to a reader without inspect (grab, put, punt)", "protocol/authority/bodyverbs.js", "const lockedOut = (id, verb) => { if (CTX.seen) cantRun(id, verb, \"locked\"); };", "const lockedOut = () => {};", ["IN18"]],
  ["a lock met while held told to a reader without inspect", "protocol/authority/gate.js", "  if (CTX.seen) cantRun(op.id, CTX.verb, \"locked\");", "", ["IN18"]],
  ["a socket's lock told in words to a reader without inspect", "protocol/authority/manipulate.js", "why: CTX.seen ? \"that socket can't take it right now\" : `${lk} is locked`", "why: `${lk} is locked`", ["IN18"]],
  ["the return-held record keeps what a basic holder was told", "protocol/authority/bodyverbs.js", "returnHeld(w, actor, id, r.refused?.real ?? r.refused?.code, \"left\");", "returnHeld(w, actor, id, r.refused?.code, \"left\");", ["IN19"]],
  ["a note on a hidden thing told without its id", "protocol/perceive.js", "      if (isObj(x) && isObj(s) && s.id === T && typeof x.id === \"string\" && at(x.id, T, `${p}.id`) === undefined) return;\n", "", ["IN15"]],
  ["a key naming a hidden thing kept", "protocol/perceive.js", "inFlight: { \"*keys\": T, \"*\": W },", "inFlight: W,", ["IN15"]],
  ["a use's @world script array told", "protocol/perceive.js", "world: new Via((v) => (Array.isArray(v) ? undefined : v), W),", "world: W,", ["IN15"]],
  // through the authority no row meets a refusal whose extras name a hidden thing (the verbs say "something" and leave out
  // a hidden blocker themselves): IN15 calls the projection directly
  ["a refusal as it is", "protocol/perceive.js", "out.refused = byShape(v, REFUSED, at, \".refused\");", "out.refused = v;", ["IN15"]],
  ["a reply's unlisted field told", "protocol/perceive.js", "if (!Object.hasOwn(REPLY, k)) { at(v, U, `.${k}`); continue; } let s = REPLY[k], x = v;", "let s = Object.hasOwn(REPLY, k) ? REPLY[k] : W, x = v;", ["IN15"]],
  ["an untyped field told as a word", "protocol/perceive.js", "s[\"*\"] ?? (rec ? U : W)", "s[\"*\"] ?? W", ["IN15"]],
  ["an untyped field told quietly in a test", "protocol/perceive.js", "const untold = (path) => { if (LOUD) throw", "const untold = (path) => { if (false) throw", ["IN15"]],
  ["a leave's dropped read as words", "protocol/perceive.js", "dropped: [{ id: T, ok: W, refused: W }],", "dropped: [{ id: W, ok: W, refused: W }],", ["IN16"]],
  ["the scrub rewrites words in text", "protocol/perceive.js", ": (kind === T || MINTED.test(s)) && hides(s) ? undefined : s), sees);", ": s.replace(/[a-z0-9][a-z0-9-]*/g, (m) => (hides(m) ? \"something\" : m))), sees);", ["IN15", "IN16"]],
  ["a script acting from a hidden thing named by its id", "protocol/perceive.js", "kind === A ? (s.startsWith(\"script:\") && scriptHides(s.slice(7)) ? WORLD_SCRIPT : s)", "kind === A ? s", ["IN15"]],
  ["the asker's reply as it is", "protocol/authority.js", "    if (seen) r = perceivedReply(r, w.state(), seen, w.everIds?.());", "    if (false) r = perceivedReply(r, w.state(), seen, w.everIds?.());", ["IN7"]],
  ["a guess among things offers one they can't perceive", "protocol/authority.js", "&& (!CTX.seen || CTX.seen(k))));", "));", ["IN2", "IN16"]],
  ["a hidden solid named as the blocker", "protocol/authority/bodyverbs.js", "...(unseen(block) ? {} : { blocker: block })", "blocker: block", ["IN8"]],
  ["wait counts rests before it filters them", "protocol/authority/bodyverbs.js", "const rests = recentRests(w, now, sees).map(", "const rests = recentRests(w, now).map(", ["IN17"]],
  ["a reset that resets nothing says why to a reader without inspect", "protocol/authority/use.js", "    if (!ops.length && CTX.seen) cantRun(a.id, action);\n", "", ["IN17"]],
  ["a reset's skips told to a reader without inspect", "protocol/authority/use.js", "if (skipped.length && !CTX.seen) ctx.notes.push(", "if (skipped.length) ctx.notes.push(", ["IN17"]],
  // moved from perceive-check WB8 in round 12: a bare undo without inspect names no one now, so IN15's refusal text reads it
  ["text names a hidden thing's script by its id", "protocol/authority/refuse.js", "if (s.startsWith(\"script:\") && scriptUnseen(s.slice(7))) return WORLD_SCRIPT;", "", ["IN15"]],
  ["a gone thing's script named by its id", "protocol/authority/refuse.js", "|| !!CTX.mintW?.everIds?.().has(id));", ");", ["IN15"]],
  ["a gone thing's script named by its id in a reply", "protocol/perceive.js", " && (Object.hasOwn(st.entities, x) || !!ever?.has(x));", " && Object.hasOwn(st.entities, x);", ["IN15"]],
  ["a role write's pass admits any @world component (D5)", "protocol/authority.js", "&& a?.id === \"@world\" && String(a.component ?? \"\").startsWith(\"roles:\");", "&& a?.id === \"@world\";", ["IN13"]],
  ["a listed builders-only action answers as absent (H2)", "protocol/authority/use.js", "return !!CTX.seen && h?.hint === false && !!h.who", "return !!CTX.seen && !!h?.who", ["IN3"]],
  ["a hidden seat acts and is named", "protocol/authority/use.js", ".filter((x) => (host === id || x.id === id) && !unseen(x.id))", ".filter((x) => (host === id || x.id === id))", ["IN16"]],
  ["a hidden helm is a helm", "protocol/authority/drive.js", "helm = helm0 && !unseen(helm0) ? helm0 : null;", "helm = helm0;", ["IN16"]],
  ["a put snaps to a hidden socket", "protocol/authority/manipulate.js", " || offChain(st, at) || unseen(at)) continue;", " || offChain(st, at)) continue;", ["IN16"]],
  ["undo: a use that moved the thing is taken back", "protocol/authority/undo.js", " && !places(o.op, o.comp));", ");", ["IN16"]],
  ["undo: a use that wrote an inspection component is judged by its writes", "protocol/authority/undo.js", " && perceivedComp(id, o.comp) && !places(", " && !places(", ["IN12", "IN16"]],
  ["a handler's refused write is told why", "protocol/authority/gate.js", "  if (who.cap?.kind !== \"reaction\" || !CTX.seen) return admitAll(w, st, who, ops);\n", "  return admitAll(w, st, who, ops);\n", ["IN16"]],
  ["a fallen body's arrival list names a hidden one", "protocol/authority/bodyverbs.js", "(${idSaid(s.id)})`).join(\"; \")", "(${s.id})`).join(\"; \")", ["IN16"]],
  ["a contact push names the hidden wall", "protocol/authority/manipulate.js", "refuse(\"out-of-reach\", `${idSaid(hit)} is between you", "refuse(\"out-of-reach\", `${hit} is between you", ["IN16"]],
  // gate.js's `at` ("something's transform") isn't here: the one line below answers every refused handler write a reader
  // without inspect can set off before any text naming what it wrote reaches them, so no row reaches it (round 6)
  ["picking up names the hidden things resting on it", "protocol/authority/bodyverbs.js", "set ${dependents.map(idSaid).join(\", \")} falling", "set ${dependents.join(\", \")} falling", ["IN16"]],
  ["a refusal names a hidden thing by its label", "protocol/authority/blueprints.js", "if (unseen(id)) return \"something\";", "", ["IN8"]],
  ["text names a hidden thing by its id", "protocol/authority/refuse.js", "const idSaid = (id) => (unseen(String(id)) ? \"something\" : String(id));", "const idSaid = (id) => String(id);", ["IN8", "IN16"]],
  ["pauseScripts inspects", "protocol/perceive.js", "export const inspects = (eff) => eff?.can?.inspect === true;", "export const inspects = (eff) => eff?.can?.inspect === true || eff?.can?.pauseScripts === true;", ["IN23"]],
  ["undo judges an act's writes before the reader's gate", "protocol/authority/undo.js", "const seenGate = (t0, seq = t0?.seq) => { if (!CTX.seen) return;", "const seenGate = (t0, seq = t0?.seq) => { if (true) return;", ["IN12"]],
  ["undo: a use of a thing the reader can't perceive", "protocol/authority/undo.js", " && CTX.seen(id) && ops.every(", " && ops.every(", ["IN12"]],
  ["undo: a use whose writes reached other things", "protocol/authority/undo.js", "ops.every((o) => o.id === id && o.comp !== undefined && perceivedComp(id, o.comp) && !places(o.op, o.comp));", "true;", ["IN12"]],
  ["undo: a role on @world isn't taken back", "protocol/authority/undo.js", "const roles = ops.every(", "const roles = false && ops.every(", ["IN12"]],
  ["a role on any thing passes the dispatch", "protocol/authority.js", " && a?.id === \"@world\" && String(a.component", " && String(a.component", ["IN13"]],
  ["a batch with a role write passes the dispatch", "protocol/authority.js", "const withoutBuild = (verb, a) => (verb === \"set\" || verb === \"delete\") && a?.id === \"@world\" && String(a.component ?? \"\").startsWith(\"roles:\");",
    "const withoutBuild = (verb, a) => (verb === \"batch\" ? Array.isArray(a?.requests) && a.requests.some((r) => withoutBuild(r?.verb, r?.args)) : (verb === \"set\" || verb === \"delete\") && a?.id === \"@world\" && String(a.component ?? \"\").startsWith(\"roles:\"));", ["IN13"]],
  ["deleting a missing role lists every @world component", "protocol/authority/writes.js", "const has = Object.keys(e.c).filter((k) => !CTX.seen || perceivedComp(a.id, k));", "const has = Object.keys(e.c);", ["IN13"]],
  ["a hidden id guessed from by its stand-in", "protocol/authority.js", "  if (CTX.alias?.has(s)) s = CTX.alias.get(s);\n", "", ["IN2"]],
  ["a secret action the reader may not use is confirmed by name", "protocol/authority/use.js", ".filter((x) => !barred(x))", "", ["IN3"]],
  ["your own request entry as stored", "protocol/perceive.js", "e.actor === viewer.actor ? { ...e, body: ownBody(e.body) }", "e.actor === viewer.actor ? e", ["IN10"]],
  ["a thing hidden in your hand is out of reach", "protocol/authority.js", " || w.presence?.holds?.[id]?.by === actor;", ";", ["IN11"]],
  ["hint: false ignored", "protocol/perceive.js", "if (!isObj(h) || h.hint === false) continue;", "if (!isObj(h)) continue;", ["IN3"]],
  ["use without an action may pick a secret one", "protocol/authority/use.js", ".canDo.filter((x) => told().includes(x)) : offers;", ".canDo : offers;", ["IN3"]],
  ["the inspect permission itself ignored (only build reads)", "protocol/perceive.js", "export const inspects = (eff) => eff?.can?.inspect === true;", "export const inspects = (eff) => eff?.can?.build === true;", ["IN4", "IN22"]],
  ["a stored inspect: false loses to build", "protocol/perceive.js", "export const inspects = (eff) => eff?.can?.inspect === true;", "export const inspects = (eff) => eff?.can?.inspect === true || eff?.can?.build === true;", ["IN22"]],
  ["a split permission ignores its parent", "protocol/roles.js", "if (!Object.hasOwn(out, k) && Object.hasOwn(out, p)) out[k] = out[p];", "if (false) out[k] = out[p];", ["IN5", "IN22"]],
  ["build needs inspect (a stored role's build dropped)", "protocol/roles.js", "[\"build\", \"make things, and change or delete what you made; shape the ground; publish the world's blueprints\", []],", "[\"build\", \"make things, and change or delete what you made; shape the ground; publish the world's blueprints\", [\"inspect\"]],", ["IN5"]],
  ["lint open to all", "protocol/authority/reads.js", "    if (!viewerOf().all) return inspection(a.id, \"lint\");\n", "", ["IN6"]],
  ["the scripts roster open to all", "protocol/authority/scriptrun.js", "    if (!all) refuse(\"rights\", \"what runs where", "    if (false) refuse(\"rights\", \"what runs where", ["IN6"]],
  ["the world's blueprints listed to all", "protocol/authority/reads.js", ".filter((b) => all && String", ".filter((b) => String", ["IN6"]],
  ["the whole log read back by anyone", "protocol/authority/reads.js", "const yours = (e) => all ||", "const yours = (e) => true ||", ["IN6"]],
  ["a thing's history read by anyone", "protocol/authority/reads.js", "      if (!viewerOf().all) return inspection(id, \"a thing's history\");\n", "", ["IN6"]],
  ["history entries as stored", "protocol/authority/reads.js", "const shown = (e) => (all || !isE(e) ? e :", "const shown = (e) => (true ? e :", ["IN7"]],
  // S1
  ["role-defs: unknown permission", "protocol/roles.js", "if (!Object.hasOwn(PERMISSIONS, k)) { const dym = guessSwitch(k); return bad(\"schema\"", "if (false) { const dym = guessSwitch(k); return bad(\"schema\"", ["R1"]],
  ["role-defs: dependencies", "protocol/roles.js", "const br = brokenNeed(full); if (br) return bad(", "const br = null; if (br) return bad(", ["R2"]],
  ["role-defs: unique ranks", "protocol/roles.js", "if (ranks.has(r)) return bad(", "if (false) return bad(", ["R3"]],
  ["role-defs: no custom role at a built-in's rank", "protocol/roles.js", "if ([RANK.builder, RANK.moderator].includes(d.rank)) return bad(", "if (false) return bad(", ["R3"]],
  ["role-defs: no owner key", "protocol/roles.js", "if (id === \"owner\") return bad(\"shape\", \"role-defs can't define owner", "if (false) return bad(\"shape\", \"role-defs can't define owner", ["R4"]],
  ["role-defs: custom ranks 1–254", "protocol/roles.js", "if (!Number.isInteger(d.rank) || d.rank < 1 || d.rank > 254) return bad(\"rank\"", "if (!Number.isInteger(d.rank) || d.rank < 1) return bad(\"rank\"", ["R4"]],
  ["role-defs: built-in ranks are fixed", "protocol/roles.js", "if (d.rank !== undefined && d.rank !== BUILTIN[id].rank) return bad(\"rank\"", "if (false) return bad(\"rank\"", ["R4"]],
  ["custom roles resolve to their rank", "protocol/roles.js", "if (!d || !CUSTOM_ID.test(id) || !Number.isInteger(d.rank) || d.rank < 1 || d.rank > 254) return null;", "return null;", ["R5", "R6", "S2", "S4"]],
  ["default-role: never owner", "protocol/authority/checks.js", "comp === \"default-role\" && (R.isOwner(v) ||", "comp === \"default-role\" && (false ||", ["R6", "K2"]],
  ["guests: at most the default role (write)", "protocol/authority/checks.js", "R.rankOfRole(wcS, v.guests) > R.rankOfRole(wcS, v.role)", "false", ["R6"]],
  ["per-person can applies", "protocol/roles.js", "if (isObj(entry?.can)) Object.assign(can, withParents(pickPermissions(entry.can)));", "", ["R7", "S1", "S3"]],
  ["per-person can: names checked", "protocol/authority/checks.js", "if (v.can !== undefined) { const bad = R.checkCan(v.can, at); if (bad) refuse(", "if (v.can !== undefined) { const bad = null; if (bad) refuse(", ["R7"]],
  ["per-person can: dependencies at write", "protocol/authority/checks.js", "if (!R.isOwner(v)) { const br = R.brokenNeed(", "if (!R.isOwner(v)) { const br = null && R.brokenNeed(", ["R7"]],
  ["a held custom role can't vanish", "protocol/authority/gate.js", "  rolesCheck(st, s, norm);", "", ["R1", "R2", "R3", "R4", "R8"]],
  ["held roles: counted", "protocol/roles.js", "const n = held(id);\n    if (n > 0) return bad(\"held\"", "const n = 0;\n    if (n > 0) return bad(\"held\"", ["R8"]],
  ["role-defs edits built-ins", "protocol/roles.js", "const b = BUILTIN[id]; const can = withParents({ ...setOf(b.can), ...(isObj(d?.can) ? pickPermissions(d.can) : {}) });", "const b = BUILTIN[id]; const can = withParents(setOf(b.can));", ["R9"]],
  ["a stored can overlays a built-in key by key", "protocol/roles.js", "const can = withParents({ ...setOf(b.can), ...(isObj(d?.can) ? pickPermissions(d.can) : {}) });", "const can = isObj(d?.can) ? { ...on(), ...withParents(pickPermissions(d.can)) } : withParents(setOf(b.can));", ["R9"]],
  ["a name reading as owner is shown with its id", "protocol/roles.js", "const shownName = (id, name) => (looksOwner(name) ? `${name} (${id})` : name);", "const shownName = (id, name) => name;", ["R11"]],
  ["role-defs is owner-only", "protocol/authority/gate.js", "  if (base === \"roles\") return \"grant\";\n  return \"owner\";", "  if (base === \"roles\") return \"grant\";\n  return \"build\";", ["K3", "S2"]],
  // S2
  ["editOthers on things others made", "protocol/authority/gate.js", "const c = creatorOf(w, op.id); return c && c.rights === holder ? null : \"editOthers\";", "return null;", ["S1"]],
  ["editWorld covers the world's look", "protocol/authority/gate.js", "if (WORLD_LOOK.has(base) || base === \"terrain-paint\") return \"editWorld\";", "", ["S2"]],
  ["scripts permission gates install", "protocol/authority/scripts.js", "if (!may(st, installer, \"scripts\")) refuse(\"rights\"", "if (false) refuse(\"rights\"", ["S3"]],
  ["scripts permission gates upload", "protocol/authority/scriptrun.js", "if (!may(w.state(), actor, \"scripts\")) refuse(\"rights\", `uploading", "if (false) refuse(\"rights\", `uploading", ["S3"]],
  ["who reads custom ranks", "protocol/authority/rights.js", "const whoRank = (st, name) => R.roleDef(wcOf(st), name)?.rank ?? RANK.owner;", "const whoRank = (st, name) => ({ visitor: 0, builder: 100, moderator: 200, owner: 255 })[name] ?? 0;", ["S4"]],
  ["a who names a role here", "protocol/authority/checks.js", "if (comp === \"grabbable\" && obj) whoOk(v.who, at);", "", ["S4"]],
  ["undo along rank", "protocol/authority/undo.js", "if (!eo || me < them) refuse(\"rank\"", "if (!eo) refuse(\"rank\"", ["S5"]],
  ["generate gates the world's assets", "protocol/authority/gate.js", "  if (base === \"assets\") return \"generate\";", "  if (base === \"assets\") return \"build\";", ["S6"]],
  ["default-role can opens generate to strangers", "protocol/roles.js", "if (!entry && !opts.anon && isObj(dr?.can)) Object.assign(can, withParents(pickPermissions(dr.can)));", "", ["S6"]],
  ["a lock is lifted only by who may edit it", "protocol/authority/gate.js", "const mayUnlock = !who.cap && !miss && !below;", "const mayUnlock = !who.cap && !below;", ["S7"]],
  // S3
  ["person acts need their permission", "protocol/authority/moderation.js", "if (!powers.some((k) => me.can[k])) refuse(\"rights\"", "if (false) refuse(\"rights\"", ["M1", "M4", "M5", "M9"]],
  ["person acts only below you", "protocol/authority/moderation.js", "if (tr >= me.rank) refuse(\"rank\"", "if (false) refuse(\"rank\"", ["M1"]],
  ["owners can't be banned or kicked", "protocol/authority/moderation.js", "if (noOwner && them === \"owner\") refuse(", "if (false) refuse(", ["M1"]],
  ["bans end by the clock", "protocol/authority/rights.js", "const inForce = (w, m) => !!m && (m.until === undefined || m.until > w.now());", "const inForce = (w, m) => !!m;", ["M2", "M3"]],
  // the independent review
  ["the strongest sanction in force wins", "protocol/authority/rights.js", "const strongest = (a) => a.reduce(", "const strongest = (a) => a.slice(-1)[0] ?? null; const _s = (a) => a.reduce(", ["V1"]],
  ["a mute's channels are the union", "protocol/authority/rights.js", "const channels = [...new Set(all.flatMap((m) => m.channels ?? [\"voice\", \"chat\"]))];", "const channels = strongest(all).channels ?? [\"voice\", \"chat\"];", ["V1b"]],
  ["a lift needs rights over every record", "protocol/authority/moderation.js", "for (const rec of inForce) {", "for (const rec of inForce.slice(-1)) {", ["V2"]],
  ["nobody lifts their own", "protocol/authority/moderation.js", "if (a.who === actor) refuse(\"rank\", `you can't lift a ${verb} on yourself`", "if (false) refuse(\"rank\", `you can't lift a ${verb} on yourself`", ["V5"]],
  // a refusal appends nothing (scars L1), so V7 sees the text only with the mute gone and an append put back
  ["a muted refusal isn't logged", "protocol/authority.js", [["\"banned\", \"muted\"]);", "\"banned\"]);"], ["    countRefused(w, actor);\n", "    countRefused(w, actor); w.append(actEntry(w, actor, verb, { refused: { code, args } }));\n"]], "", ["V7"]],
  // …and the count alone: a muted refusal logged without its values must still turn V7 red (logged > 0)
  ["custom ranks are range-checked on read", "protocol/roles.js", "|| d.rank < 1 || d.rank > 254) return null;", ") return null;", ["V9"]],
  ["seniority binds a capability's holder", "protocol/authority/gate.js", "const cap = who.cap; if (cap && cap.kind !== \"reaction\" && cap.kind !== \"script\") return;", "const cap = who.cap; if (cap) return;", ["V10"]],
  ["a banned person is refused", "protocol/authority.js", "if (w.exists && verb !== \"help\" && verb !== \"leave\" && CTX.operator !== actor && isBanned(w, actor)) refuse(\"banned\"", "if (false) refuse(\"banned\"", ["M2"]],
  ["chat mute refuses say", "protocol/authority/verbs.js", "{ const m = muteOf(w, actor, \"chat\"); if (m)", "{ const m = null; if (m)", ["M3", "V3"]],
  ["mute channels", "protocol/authority/rights.js", "const a = channel ? all.filter((m) => (m.channels ?? [\"voice\", \"chat\"]).includes(channel)) : all;", "const a = all;", ["M3"]],
  ["mute cap", "protocol/authority/moderation.js", "if (minutes > cap && roleOf(w.state(), actor)", "if (false && roleOf(w.state(), actor)", ["M4"]],
  ["a kick takes no length", "protocol/authority/moderation.js", "if (a.minutes !== undefined) refuse(\"shape\", \"a kick has no length", "if (false) refuse(\"shape\", \"a kick has no length", ["M5"]],
  ["lifting goes by the record's author", "protocol/authority/moderation.js", "if (strict ? mine <= theirs : mine < theirs) refuse(\"rank\"", "if (false) refuse(\"rank\"", ["M6"]],
  ["lifting needs the permission", "protocol/authority/moderation.js", "if (!may(st, actor, power) && roleOf(st, actor) !== \"owner\") refuse(\"rights\", `lifting a", "if (false) refuse(\"rights\", `lifting a", ["M6"]],
  ["grant: grantRoles", "protocol/authority/gate.js", "if (n === \"grant\") return eff.can.grantRoles ? null : \"grantRoles\";", "if (n === \"grant\") return null;", ["M7"]],
  ["grant: the target ranks below you", "protocol/authority/gate.js", "if (rankOf(st, target, anon) >= me.rank) refuse(\"rank\"", "if (false) refuse(\"rank\"", ["M7"]],
  ["grant: the role you give ranks below you", "protocol/authority/gate.js", "if ((def?.rank ?? R.BELOW) >= me.rank) refuse(\"rank\"", "if (false) refuse(\"rank\"", ["M7"]],
  ["grant: only permissions you hold", "protocol/authority/gate.js", "if (missing) refuse(\"rights\", `giving ${missing}", "if (false) refuse(\"rights\", `giving ${missing}", ["M7"]],
  ["grant: never your own role", "protocol/authority/gate.js", "if (target === actor) refuse(\"rights\", \"you can't change your own role\"", "if (false) refuse(\"rights\", \"you can't change your own role\"", ["M7"]],
  ["pauseScripts reaches sponsors below you", "protocol/authority/gate.js", "if (sp && rankOf(st, sp.sponsor) < rankOf(st, holder)) return;", "if (sp) return;", ["M11"]],
  ["pauseScripts needs no edit rights on the thing", "protocol/authority/gate.js", "if (pause && may(st, actor, \"pauseScripts\")) return;", "", ["M11"]],
  ["a higher pause holds", "protocol/authority/gate.js", "if (pb && pb.by !== holder && rankOf(st, holder) < rankOf(st, pb.by))", "if (false)", ["M8"]],
  ["pauseScripts is a way in", "protocol/authority/gate.js", "if (pause && !cap && may(st, holder, \"pauseScripts\")) { const sp = sponsorOf(w, op.id, op.comp);", "if (false) { const sp = sponsorOf(w, op.id, op.comp);", ["M8"]],
  ["warn needs a reason", "protocol/authority/moderation.js", "if (typeof a.reason !== \"string\" || !a.reason.trim()) refuse(\"shape\", \"warn {who, reason}", "if (false) refuse(\"shape\", \"warn {who, reason}", ["M9"]],
  ["modlog merges role changes", "protocol/authority/moderation.js", "for (const o of opsQuiet(e)) if (o.id === \"@world\" && String(o.comp ?? \"\").startsWith(\"roles:\")) {", "for (const o of []) {", ["M9"]],
  ["modlog is for moderation powers", "protocol/authority/moderation.js", "modlog: (w, actor, a) => { const st = w.state(); if (!modHolder(st, actor) && roleOf(st, actor) !== \"owner\") refuse(", "modlog: (w, actor, a) => { const st = w.state(); if (false) refuse(", ["M9"]],
  ["guests rank by their guest role", "protocol/roles.js", "wc[`roles:${id}`].role : anon ? guestRoleOf(wc) : newcomer)?.id ?? BASE;", "wc[`roles:${id}`].role : anon ? BASE : newcomer)?.id ?? BASE;", ["M10", "R6"]],
  // member is the basic role's earlier id (R 12-06): the fold reads it as basic (fold.js foldedValue → old-roles.js canonRoles)
  ["the fold reads member as basic", "protocol/fold.js", "    ent.c[comp] = foldedValue(id, comp, op.value); return;", "    ent.c[comp] = clone(op.value); return;", ["PL12", "PL16"]],
  ["entityBefore folds as the fold does", "protocol/authority/undo.js", "ent.c[o.comp] = foldedValue(id, o.comp, o.value);", "ent.c[o.comp] = clone(o.value);", ["PL12", "PL16"]],
  ["a grant is a role position", "protocol/old-roles.js", "  if (id === \"@world\" && comp.startsWith(\"roles:\")) return \"role\" in v ? { ...v, role: one(v.role) } : v;\n", "", ["PL11", "PL12"]],
  ["default-role is a role position", "protocol/old-roles.js", "  if (id === \"@world\" && comp === \"default-role\") return", "  if (false) return", ["PL11", "PL12"]],
  ["a station's who is a role position", "protocol/old-roles.js", "if (comp === \"physics\" || comp === \"grabbable\" || comp === \"station\") return who(v);", "if (comp === \"physics\" || comp === \"grabbable\") return who(v);", ["PL12"]],
  ["a reaction's who is a role position", "protocol/old-roles.js", "  if (comp === \"reactions\") return Object.fromEntries(", "  if (false) return Object.fromEntries(", ["PL12"]],
  ["{roles} is a role position", "protocol/old-roles.js", "const rs = w.roles.map(one);", "const rs = w.roles;", ["PL11", "PL12", "PL16"]],
  ["{roles} keeps basic once", "protocol/old-roles.js", "roles: rs.filter((r, i) => r !== \"basic\" || rs.indexOf(\"basic\") === i)", "roles: rs", ["PL11", "PL16"]],
  ["a role-defs key is a role position", "protocol/old-roles.js", ".map(([k, d]) => [one(k), d]));", ".map(([k, d]) => [k, d]));", ["PL11", "PL12"]],
  ["role-defs with member and basic: basic's entry wins", "protocol/old-roles.js", ".filter(([k]) => k !== \"member\" || !Object.hasOwn(v, \"basic\"))", ".filter(() => true)", ["PL16"]],
  ["the moderation log reads a grant as the fold does", "protocol/authority/moderation.js", "const v = canonRoles(o.id, o.comp, o.value);", "const v = o.value;", ["PL20"]],
  ["a write naming member stores basic", "protocol/authority/gate.js", "if (op.op === \"set\" && \"value\" in op) op.value = writtenRoles(op.id, op.comp, op.value);", "", ["PL11", "PL28"]],
  ["a role-defs naming member and basic is refused", "protocol/authority/checks.js", "Object.hasOwn(v, \"member\") && Object.hasOwn(v, \"basic\"))", "false)", ["PL28", "PL29"]],
  ["a merge patch reads member as basic before it merges", "protocol/authority/writes.js", "merge7396(e.c[a.component], writtenRoles(a.id, a.component, a.value))", "merge7396(e.c[a.component], a.value)", ["PL27"]],
  ["a reaction's would-be value is checked as the gate will write it", "protocol/authority/checks.js", "valueCheck(s, { id, comp, value: writtenRoles(id, comp, value) })", "valueCheck(s, { id, comp, value })", ["PL11", "PL29"]],
  ["a reaction's would-be role-defs is refused as the gate refuses it", "protocol/authority/checks.js", "valueCheck(s, { id, comp, value: writtenRoles(id, comp, value) })", "valueCheck(s, { id, comp, value: canonRoles(id, comp, value) })", ["PL29"]],
  ["REDACTED folds as itself", "protocol/fold.js", "(v === REDACTED ? v : canonRoles(id, comp, clone(v)))", "canonRoles(id, comp, clone(v))", ["PL30"]],
  ["isRoleId: reserved ids", "protocol/roles.js", "(typeof x === \"string\" && CUSTOM_ID.test(x) && !RESERVED_IDS.has(x))", "(typeof x === \"string\" && CUSTOM_ID.test(x))", ["PL11"]],
  ["role-defs: reserved keys", "protocol/roles.js", "if (RESERVED_IDS.has(id)) return bad(\"shape\"", "if (false) return bad(\"shape\"", ["PL11"]],
  // a stored reserved id (guest) is never a role, and a who naming it admits owners only (fail closed)
  ["a reserved id is no role, even defined", "protocol/roles.js", "  if (RESERVED_IDS.has(id)) return null;", "", ["PL17"]],
  ["a who naming guest admits owners only", "protocol/roles.js", "namesReserved(x) ? OWNER : dflt", "dflt", ["PL17"]],
  ["grabOf reads a dynamic thing's who through readWho", "grab.js", "fill({ who: readWho(c.physics.who, DEFAULT_WHO) }", "fill({ who: isWho(c.physics.who) ? c.physics.who : DEFAULT_WHO }", ["PL17"]],
  ["grabOf reads grabbable.who through readWho", "grab.js", "g.who = readWho(v.who, DEFAULTS.who);", "g.who = isWho(v.who) ? v.who : DEFAULTS.who;", ["PL17"]],
  ["bodyOf reads a seat's who through readWho", "sockbody.js", "who: readWho(b.who, null),", "who: isWho(b.who) ? b.who : null,", ["PL17"]],
  ["a seat's refusal names its who in words", "protocol/authority/use.js", "if (!ok.length) refuse(\"rights\", `only ${whoWords(socks[0].body.who)} may", "if (!ok.length) refuse(\"rights\", `only a ${socks[0].body.who} may", ["PL19"]],
  ["a who naming guest is said as owners", "protocol/roles.js", "const who = readWho(raw, raw);", "const who = raw;", ["PL21"]],
  ["admits reads a stored who through readWho", "protocol/authority/rights.js", "const who = R.readWho(raw, R.OWNER);", "const who = raw;", ["PL21"]],
  ["elide compares a set as the fold will store it", "protocol/scriptrules.js", "jcs(foldedValue(o.id, o.comp, o.value))", "jcs(o.value)", ["PL22"]],
  ["an update reads a record's parts as the fold does", "protocol/authority/blueprints.js", "[k, foldedValue(idOf(key), k, v)]", "[k, v]", ["PL23"]],
  ["history reads a value as the fold does", "protocol/authority/followups.js", "return foldedValue(id, comp, o.value);", "return o.value;", ["PL24"]],
  ["a world's role name keeps its case", "protocol/roles.js", "? name.toLowerCase() : String(name);", "? name.toLowerCase() : String(name).toLowerCase();", ["PL25", "P4"]],
  ["a badge names a role by its label", "protocol/roles.js", "text: roleLabel(null, p.role, p.name ?? p.role)", "text: (p.name ?? p.role).toLowerCase()", ["P4"]],
  ["no id is held for built-ins to come (§7)", "protocol/roles.js", "if (RESERVED_IDS.has(id)) return bad(\"shape\", ", "if (RESERVED_IDS.has(id) || id === \"admin\") return bad(\"shape\", ", ["PL57"]],
  ["a collided role-defs is custom-shaped", "protocol/roles.js", "export const customShaped = (d) => isObj(d) && Number.isInteger(d.rank) && d.rank >= 1 && d.rank <= 254;", "export const customShaped = (d) => false;", ["PL26"]],
  ["a custom shape starts at rank 1 (basic's own 0 is no collision)", "protocol/roles.js", "d.rank >= 1 && d.rank <= 254;", "d.rank >= 0 && d.rank <= 254;", ["PL26"]],
  ["a custom shape ends at rank 254 (owner's 255 is no custom rank)", "protocol/roles.js", "d.rank >= 1 && d.rank <= 254;", "d.rank >= 1 && d.rank <= 255;", ["PL26"]],
  ["a custom member from before 10-28 collides", "protocol/roles.js", "  member: Object.freeze({ since: \"2026-10-28\", now: \"a name for the lowest built-in role\" }),", "", ["PL26"]],
  ["each colliding id is said with its own meaning", "../server/collided.ts", "const now = own.map((id) => `'${id}' has been ${(COLLIDING as any)[id]?.now ?? \"a word with another meaning\"}`);", "const now = [`'${own[0]}' has been ${(COLLIDING as any)[own[0]]?.now}`];", ["PL31"]],
  ["translation: v1 visitor and member are written basic", "../tools/import-v1/translate-v1.js", ": r && (r.role === \"visitor\" || r.role === \"member\") ? { ...r, role: \"basic\" } : r; }", ": r; }", ["T1", "T3"]],
  // S5, S6
  ["translation: the v1 projection reads a who as the fold does", "../tools/import-v1/translate-v1.js", " for (const [k, v] of Object.entries(c)) c[k] = canonRoles(id, k, v); }", " }", ["T5"]],
  ["translation: v1 fly/gen → can.fly/can.generate", "../tools/import-v1/translate-v1.js", "return Object.keys(can).length ? { ...rest, can } : rest; };\nconst ownedIn", "return v; };\nconst ownedIn", ["T1"]],
  ["the menu: only below you", "protocol/roles.js", "const below = them.rank < me.rank;", "const below = them.rank <= me.rank;", ["P3"]],
  ["the menu: acts follow permissions", "protocol/roles.js", "if (has(\"ban\")) out.push({ id: \"ban\", label: \"Ban…\" });", "out.push({ id: \"ban\", label: \"Ban…\" });", ["P1"]],
  ["the menu: unmute when muted", "protocol/roles.js", "out.push(state.muted ? { id: \"unmute\", label: \"Unmute\" } : { id: \"mute\", label: \"Mute…\" });", "out.push({ id: \"mute\", label: \"Mute…\" });", ["P2"]],
  ["badges: guests are guests", "protocol/roles.js", "if (p.anon) return { text: \"guest\", tone: \"guest\" };", "", ["P4"]],
  // the review's findings
  ["seniority: the start of the unbroken run", "protocol/authority/gate.js", "if (o.op === \"set\" && o.comp === comp && R.isOwner(o.value)) since = i; else return since; } }", "if (o.op === \"set\" && o.comp === comp && R.isOwner(o.value)) return i; else return since; } }", ["F5"]],
  ["seniority: no re-affirm of a senior owner", "protocol/authority/gate.js", "  if (ownerSince(w, st, target) <= ownerSince(w, st, holder))", "  if (op.value?.role === \"owner\") return;\n  if (ownerSince(w, st, target) <= ownerSince(w, st, holder))", ["F1"]],
  ["CONTROL (no-op: must stay green)", "protocol/roles.js", "export const MUTE_MAX_MIN = 7 * 24 * 60;", "export const  MUTE_MAX_MIN = 7 * 24 * 60;", []],
];

if (argv.includes("--mutants")) await runMutants("roles-check", MUTANTS, {
  base: "shared",
  tree: () => mutantTree("rmut", { copy: ["shared", "server", "tools", "test", "defs", "mcpl", "client/lib", "package.json", "tsconfig.json", "bunfig.toml"] }),
  run: selfRunner("test/protocol/roles-check.ts"),
});

// ---------------- the authority, from a tree (this checkout unless --tree) ----------------
const TREE = path.resolve(opt("tree") ?? ENGINE) + "/";
const D = await import(TREE + "shared/protocol/authority.js");
// fixture-ids.ts opened the fixture seam on ENGINE's authority; a --tree run (a mutant) imports another instance
D.fixtureIds?.(true);
const F = await import(TREE + "shared/protocol/fold.js");
const RL = await import(TREE + "shared/protocol/roles.js");
const TV1 = await import(TREE + "tools/import-v1/translate-v1.js");
const RT = await import(TREE + "shared/protocol/authority/rights.js");
const ONLY = opt("only")?.split(",") ?? null;
const root = scratch("roles");

function openWorld(name: string, o: any = {}) {
  const logPath = path.join(root, "worlds", `${name}.jsonl`), storeDir = path.join(root, "store");
  const entries = F.readLog(readLogBytes(logPath)).map(D.posAt);
  const blobPath = (h: string) => path.join(storeDir, `${String(h).replace(/[^a-z0-9]/g, "-")}.json`);
  return D.worldOf({ catalogue: LAB_CATALOGUE, simModels: LAB_MODELS, name, entries,
    getBlob: (h: string) => { const s = fs.readFileSync(blobPath(h), "utf8"); if (`sha256:${F.sha256(s)}` !== h) throw new Error("blob mismatch"); return JSON.parse(s); },
    putBlob: (v: unknown) => { const s = F.jcs(v); const h = `sha256:${F.sha256(s)}`; putBlobFile(blobPath(h), s, h); return h; },
    now: () => pinned(), writeLine: (line: string) => appendDurable(logPath, line),
    presence: { bodies: {}, holds: {} }, savePresence: () => {}, scripts: null,
    kindOf: (id: string) => (id.startsWith("guest") ? "anon" : "human"),
    custody: custodyAt(path.join(root, "keys", "custody.json")), ...modLogAt(path.join(root, "worlds", `${name}.mod.jsonl`)) });
}
const clock = labClock(); let N = 0;
function session() {
  const name = `w${++N}`; let w: any = null; const W = () => (w ??= openWorld(name));
  const call = (actor: string, verb: string, args: any = {}, step = 100) => { clock.advance(step);
    try { return D.request(W(), actor, verb, args); } catch (e) { return { crashed: `${e?.constructor?.name}: ${e?.message}`.slice(0, 200) }; } };
  return { name, call, w: W, advance: (ms: number) => { clock.advance(ms); }, entries: () => W().entries, now: () => clock.t };
}
const ok = (r: any) => r?.ok === true, code = (r: any) => r?.refused?.code;
const show = (r: any) => (r?.crashed ? `CRASH ${r.crashed}` : r?.ok ? "ok" : `refused ${r?.refused?.code}: ${String(r?.refused?.reason).slice(0, 140)}`);
const set = (s: any, who: string, comp: string, value: any, id = "@world") => s.call(who, "set", { id, component: comp, value });
const role = (s: any, who: string, value: any) => set(s, "olive", `roles:${who}`, value);
const eff = (s: any, who: string) => D.effectiveIn ? D.effectiveIn(s.w().state(), who, { anon: who.startsWith("guest") }) : null;
const MIN = 60_000, DAY = 86_400_000;
// owner olive (the founder); moderator mo; builders bob and bea; vic and ann with the basic role; crew (custom, 150) cy
function cast(s: any, { crew = false } = {}) {
  s.call("olive", "create-world", { title: s.name });
  if (crew) set(s, "olive", "role-defs", { crew: { name: "Crew", rank: 150, can: { build: true, editOthers: true, editWorld: true } } });
  for (const [who, r] of [["mo", "moderator"], ["bob", "builder"], ["bea", "builder"], ["vic", "basic"], ["ann", "basic"], ...(crew ? [["cy", "crew"]] : [])]) role(s, who, { role: r });
}

// An old world's log, as written 10-28 → 12-06: member stamped in every role position (written as basic, then respelled
// on disk). aa-basic and zz-basic are stand-ins a row may respell to basic, so a value holds both (one either side of member).
let OLD_TEXT: string | null = null;
function oldText() { if (OLD_TEXT) return OLD_TEXT; const s = session(); s.call("olive", "create-world", { title: s.name });
  set(s, "olive", "physics-engine", { engine: "eidosim@1.0.0" });
  set(s, "olive", "role-defs", { "aa-basic": { name: "A", rank: 60 }, basic: { name: "Camper", can: { fly: true } }, crew: { name: "Crew", rank: 150, can: { build: true } }, xguest: { name: "G", rank: 50 }, "zz-basic": { name: "Z", rank: 70 } });
  set(s, "olive", "default-role", { role: "basic", guests: "basic" }); role(s, "vic", { role: "basic" }); role(s, "gil", { role: "xguest" });
  const mk = (id: string, components: any, at: number) => s.call("olive", "create", { id, model: "crate", components, place: { at: [at, 0] } });
  mk("ball", { grabbable: { who: "basic" } }, 0); mk("rock", { physics: { kind: "dynamic", who: "basic" } }, 4); mk("bat", { grabbable: { who: { roles: ["basic", "crew"] } } }, 8);
  mk("bat2", { grabbable: { who: { roles: ["basic", "zz-basic"] } } }, 12); mk("lever", { reactions: { pull: { kind: "toggle", component: "t/on", who: "basic" } } }, 16); mk("chair", {}, 20);
  s.call("olive", "create", { id: "seat", components: { parent: { to: "chair" }, transform: { pos: [0, 0.45, 0], q: [0, 0, 0, 1], scale: [1, 1, 1] }, socket: { name: "seat" }, station: { action: "sit", who: "basic" } } });
  const text = fs.readFileSync(path.join(root, "worlds", `${s.name}.jsonl`), "utf8"); if (text.split("\n").some((l) => /"refused"/.test(l))) throw new Error("the old world's fixture was refused a write");
  return (OLD_TEXT = text.replaceAll('"basic"', '"member"')); }
const oldWorld = (edit = (t: string) => t) => { const s = session(); fs.writeFileSync(path.join(root, "worlds", `${s.name}.jsonl`), edit(oldText())); return s; };
/** A component as the fold has it and as entityBefore (the per-thing fold undo reads) has it after the log's last entry. */
const both = (s: any, id: string, comp: string) => { const w = s.w(); return [w.state().entities[id]?.c[comp], D.entityBefore(w, id, w.entries.length)?.c[comp]]; };

/** A world whose log is another session's, text edited (a stored value no write path makes today, such as a who naming guest). */
const rewritten = (src: any, edit: (t: string) => string) => { const s = session(); fs.writeFileSync(path.join(root, "worlds", `${s.name}.jsonl`), edit(fs.readFileSync(path.join(root, "worlds", `${src.name}.jsonl`), "utf8"))); return s; };
/** A record put in the store as it was published 10-28 → 12-06 (basic spelled member), its hash returned. */
const oldRecord = (s: any, h: string) => s.w().putBlob(JSON.parse(JSON.stringify(s.w().getBlob(h)).replaceAll('"basic"', '"member"')));

const P = await import(TREE + "shared/protocol/perceive.js"), R = await import(TREE + "shared/protocol/roles.js");
P.untypedLoud?.(true);   // as fixture-ids.ts does for ENGINE's (a --tree run imports another instance)
const VS_SPEC = await import(TREE + "shared/protocol/verbspec.js");
const RF = await import(TREE + "shared/protocol/authority/refuse.js"), CX = await import(TREE + "shared/protocol/authority/ctx.js");
/** IN's room: a visible, locked door that offers knock (listed), whisper and chant (hint: false; chant for builders), with a
 *  hidden latch on it; a hidden trap with a pin under it; a switched-off lamp; a statue that turns to face the trap; a
 *  lever that sends home a hidden ball nothing collides with (so it is no proxy: nothing of it is sent). */
function room(s: any) { cast(s);
  s.call("olive", "create", { id: "door", model: "crate", components: { label: "oak door", reactions: { knock: { kind: "set", component: "description", value: "knocked" }, whisper: { kind: "set", component: "description", value: "it creaks open", hint: false }, chant: { kind: "set", component: "description", value: "it hums", hint: false, who: "builder" } } }, place: { at: [0, 2] } });
  s.call("olive", "create", { id: "latch", model: "ball", components: { hidden: true, label: "secret latch", parent: { to: "door" }, transform: { pos: [0, 1, 0], q: [0, 0, 0, 1], scale: [1, 1, 1] } } });
  set(s, "olive", "lock", true, "door");
  s.call("olive", "create", { id: "trap", model: "crate", components: { hidden: true, label: "spike trap", reactions: { spring: { kind: "play" } } }, place: { at: [4, 0] } });
  s.call("olive", "create", { id: "pin", model: "ball", place: { on: "trap" } });
  s.call("olive", "create", { id: "lamp", model: "crate", components: { disabled: true, label: "dark lamp", reactions: { light: { kind: "play" } } }, place: { at: [-4, 0] } });
  s.call("olive", "create", { id: "statue", model: "crate", components: { label: "statue", "look-at": { target: "trap" }, story: { title: "the statue", text: "it watches", marks: ["trap", "door"] } }, place: { at: [0, -4] } });
  s.call("olive", "create", { id: "ball", model: "ball", components: { hidden: true, label: "hidden ball", collider: { enabled: false } }, place: { at: [6, 6] } });
  s.call("olive", "create", { id: "lever", model: "crate", components: { label: "lever", reactions: { pull: { kind: "reset", targets: ["ball"] } } }, place: { at: [2, -2] } });
  s.call("olive", "set", { id: "ball", component: "transform", value: { pos: [7, 0, 7], q: [0, 0, 0, 1], scale: [1, 1, 1] } }); }
const ids = (r: any) => (r?.things ?? []).map((x: any) => x.id);
/** vic's refusal to open a locked door `id` with these reactions, its id said "?" (IN3). */
const locked = (s: any, id: string, reactions: any) => { s.call("olive", "create", { id, model: "crate", components: { openable: { open: false, locked: true }, ...(reactions ? { reactions } : {}) }, place: { at: [id.length * 3, -8] } });
  return JSON.stringify(s.call("vic", "use", { id, action: "open" })?.refused ?? null).replaceAll(id, "?"); };

// ---------------- IN16: twin worlds (noninterference) ----------------
// A scenario is built three ways, and then the same requests by vic (basic, no inspect) run in all three, one at a time,
// at the same clock:
//   words   the hidden things carry ordinary words (wall, left, door…), and more hidden things, far off and found only by
//           naming, are called by every string vic's replies carry in that scenario (a first run of odd collects them)
//   odd     the same things, every name of theirs a non-word: id, socket name, label, text, inspection component
//   absent  what is found only by naming it is gone; what is found by trying (a hidden solid in the way, an arrival place,
//           a reset's target: the body's "found by trying" list) stays, named as in odd
// vic's requests name every name of both namings, so each request is the same in all three. What vic gets must be equal,
// byte for byte: the reply, and what the wire sends vic of every entry the request wrote (perceive.js entryFor, with a
// fresh cut when it flips what vic sees). Only the chain's own fields (world, head, sig: hashes over the whole log) and
// the world's file name are left out. Where a thing is absent, `H` writes as many refused entries (olive's, at the same
// clock) as its making took, so every seq and act number lines up. The things vic can see have ids no reply says as a
// word ("doorvq"), so in odd every one of their ids, and every hidden thing's, must sit where perceive.js's table reads a
// thing (readReply): an id anywhere else is a reply field the table is missing.
const TWINS = ["words", "odd", "absent"] as const;
// [key, words, odd]; a key ending in "Sock" is a socket name, "comp" a component name, the rest are ids
const TWIN_NAMES: [string, string, string][] = [["latch", "latch", "latchqz"], ["trap", "trap", "trapqz"], ["pin", "pin", "pinqz"], ["lamp", "lamp", "lampqz"],
  ["seat", "seat", "seatqz"], ["seatSock", "left", "cotqz"], ["helm", "helm", "helmqz"], ["helmSock", "wheel", "tillerqz"], ["slot", "slot", "slotqz"], ["slotSock", "chest", "keyholeqz"],
  ["prop", "prop", "propqz"], ["land", "plank", "landqz"], ["note", "note", "noteqz"], ["spawn", "gate", "spqz"], ["ball", "ball", "ballqz"], ["wall", "wall", "wallqz"], ["cup", "cup", "cupqz"],
  ["helm2", "right", "helm2qz"], ["helm2Sock", "sign", "tiller2qz"], ["comp", "door/state", "zq/tallyqz"]];
const twinNames = (v: string) => Object.fromEntries(TWIN_NAMES.map(([k, a, b]) => [k, v === "words" ? a : b]));
// what a hidden thing says of itself: words that are words in one, non-words in the other
const twinText = (v: string, what: string) => (v === "words" ? `the ${what} by the door` : `Qzz ${what} combination four two nine`);
const TWIN_IDS = TWIN_NAMES.filter(([k]) => !/Sock$|^comp$/.test(k)).flatMap(([, a, b]) => [a, b]);
const TWIN_SOCKS = TWIN_NAMES.filter(([k]) => /Sock$/.test(k)).flatMap(([, a, b]) => [a, b]);
// the verbs that answer a reader without inspect ok, each at least once in IN16; every other verb (but create-world and
// fork-copy, which aren't theirs to send) answers them rights past its arguments: build, editWorld, scripts, moderation or
// inspect, which basic lacks. sculpt meets the room's level floor first (nothing shapes it), past its arguments too
const IN16_OK = ["body", "caption", "consent", "drive", "drop", "effect", "find", "grab", "help", "history", "inbox", "leave", "look", "measure", "move", "punt", "put", "reach", "say", "schema", "throw", "undo", "use", "wait"];
type TwinRec = { verb: string; args: string; code: string; past: boolean; n: number; seen: string };
/** Every string in a value, its keys too. */
const stringsIn = (x: any, out = new Set<string>()): Set<string> => { if (typeof x === "string") out.add(x); else if (Array.isArray(x)) for (const y of x) stringsIn(y, out);
  else if (x && typeof x === "object") for (const [k, y] of Object.entries(x)) { out.add(k); stringsIn(y, out); } return out; };
const IN16_STATS = { named: 0, audited: 0, at: new Set<string>() };
function twins(scenario: (t: any, v: string, n: Record<string, string>, H: (fn: () => void) => void, ask: (verb: string, args?: any) => any, cover: (t: any) => void) => void) {
  const T0 = clock.t + 60_000, pads: number[][] = [], out: Record<string, TwinRec[]> = {}, ends: Record<string, number> = {}, audit: string[] = [];
  const V = { all: false, actor: "vic" }, heard = new Set<string>(); let named: string[] = [];
  const play = (v: string, probe: boolean) => { clock.t = T0; const s0 = session(); let made = 0, k = 0; const rec: TwinRec[] = probe ? [] : (out[v] = []);
    const file = new RegExp(`(?<![A-Za-z0-9_-])${s0.name}(?![A-Za-z0-9_-])`, "g");
    const t = { ...s0, name: "twin", call: (...a: any[]) => { made++; return (s0.call as any)(...a); } };
    // what happens only where the thing is: in absent, the same count of entries and calls. Making a hidden thing takes
    // seqs, and every reply that names a seq must line up, so absent still pads; a refused write appends nothing since
    // 12-16, so the pad is someone else's act written as it stands (a request whose change never came: nothing changes,
    // and to vic it is another person's act, a commitment, as any would be)
    const H = (fn: () => void) => { const i = k++;
      if (v !== "absent") { const e0 = s0.w().entries.length, c0 = made, t0 = clock.t; fn(); if (v === "words") pads[i] = [s0.w().entries.length - e0, made - c0, clock.t - t0]; return; }
      const [ne, nc, dt] = pads[i] as any, t0 = clock.t; for (let j = 0; j < Math.max(ne, nc); j++) { if (j < ne) { s0.advance(j < nc ? 100 : 0); s0.w().append({ kind: "request", actor: "olive", verb: "set", body: { args: { id: "zzpad", component: "label", value: "x" } } }); } else s0.advance(100); }
      s0.advance(t0 + dt - clock.t); };
    // the hidden things called by what vic's replies say (words), or by non-words (odd): far off, with nothing to meet or
    // draw (a hidden mesh still enters the physics digest: the round-7 report)
    const cover = (tt: any) => { if (probe) return; H(() => { const ids = v === "words" ? named : named.map((_, i) => `cov${i}qz`);
      for (let i = 0; i < ids.length; i += 200) { const r = tt.call("olive", "batch", { requests: ids.slice(i, i + 200).map((id) => ({ verb: "create", args: { id, components: { hidden: true, label: "zz", transform: { pos: [30, 0, -30], q: [0, 0, 0, 1], scale: [1, 1, 1] } } } })) });
        if (!r?.ok) throw new Error(`IN16 cover: ${JSON.stringify(r).slice(0, 300)}`); } }); };
    const ask = (verb: string, args: any = {}) => { const w = s0.w(), e0 = w.entries.length, b0 = P.baseKinds(w.state()), st0 = w.state();
      const r = t.call("vic", verb, args); const st = w.state(), b1 = P.baseKinds(st);
      // a salt is a fresh random nonce per entry (§12's commitments), so no two worlds share one
      const unsalted = (x: any): any => (Array.isArray(x) ? x.map(unsalted) : x && typeof x === "object" ? Object.fromEntries(Object.entries(x).filter(([k]) => k !== "salt").map(([k, y]) => [k, unsalted(y)])) : x);
      const wire = w.entries.slice(e0).map((e: any) => { const { world: _w, head: _h, sig: _s, ...x } = P.entryFor(e, V, (id: string) => P.kindFor(V, b0, id), (id: string) => P.kindFor(V, b1, id), st); return unsalted(x); });
      if (probe) { stringsIn(r, heard); stringsIn(wire, heard); return r; }
      // every thing's id in the reply sits where the table reads a thing (or a guess made from what vic perceives)
      if (v === "odd" && P.readReply) { const ids = new Set([...Object.keys(st0.entities), ...Object.keys(st.entities)]); ids.delete("@world");
        P.readReply(r, (x: string, kind: string, at: string) => { IN16_STATS.audited++; if (ids.has(x) && (kind === "thing" || kind === "seen")) IN16_STATS.at.add(at.replace(/\[\d+\]/g, "[]")); if (kind === "seen" && ids.has(x) && !P.perceivable(st0, x) && !P.perceivable(st, x) && w.presence.holds?.[x]?.by !== "vic") audit.push(`${verb} ${JSON.stringify(args).slice(0, 80)}: ${x} at ${at}, filled from what vic doesn't perceive`); if (ids.has(x) && kind !== "thing" && kind !== "seen") audit.push(`${verb} ${JSON.stringify(args).slice(0, 80)}: ${x} at ${at}, read as a ${kind}`); return x; }); }
      const flips = P.flipsBetween(b0, b1);
      const { throughLock: _l, expect: _e, ...plain } = args ?? {};
      rec.push({ verb, args: JSON.stringify(args), code: r?.ok ? "ok" : String(code(r) ?? (r?.crashed ? "CRASH" : "?")), past: !VS_SPEC.validate(verb, plain),
        // and the nonces inside what is told as text (history's change bodies) or hashed (another's request, §12)
        n: e0, seen: JSON.stringify({ r: r?.head ? { ...r, head: "#" } : r, wire, cut: flips.length ? P.wireStateFor(st, V, b1) : null }).replace(file, "twin")
          .replace(/(\\?"salt\\?":\\?")[A-Za-z0-9_-]+/g, "$1#").replace(/("commitment":")[0-9a-f]{64}/g, "$1#") });
      return r; };
    scenario(t, v, twinNames(v), H, ask, cover); if (probe) return s0.w().everIds?.() ?? new Set(Object.keys(s0.w().state().entities));
    ends[v] = s0.w().entries.length; };
  // every string vic's replies and wire carry that could be a thing's id and isn't one here already: a hidden thing's name
  const had: Set<string> = play("odd", true) as any;
  named = [...heard].filter((x) => F.isEntityId(x) && x !== "@world" && !/^u-/.test(x) && !had.has(x) && !TWIN_IDS.includes(x)).sort();
  IN16_STATS.named += named.length;
  for (const v of TWINS) play(v, false);
  const mism: string[] = [];
  if (new Set(Object.values(ends)).size !== 1) mism.push(`logs of ${JSON.stringify(ends)} entries`);
  const n = out.words.length; if (TWINS.some((v) => out[v].length !== n)) mism.push(`request counts ${TWINS.map((v) => out[v].length)}`);
  for (let i = 0; i < n && mism.length < 6; i++) { const [a, b, c] = TWINS.map((v) => out[v][i]);
    if (!b || !c || a.args !== b.args || a.args !== c.args) { mism.push(`#${i} the requests differ`); break; }
    if (a.n !== b.n || a.n !== c.n) { mism.push(`#${i} ${a.verb}: the logs had ${a.n}, ${b.n}, ${c.n} entries before it`); break; }
    if (a.seen !== b.seen || a.seen !== c.seen) { const other = a.seen !== b.seen ? b.seen : c.seen; let d = 0; while (a.seen[d] === other[d]) d++;
      const at = (x: string) => x.slice(Math.max(0, d - 150), d + 250);
      mism.push(`#${i} ${a.verb} ${a.args.slice(0, 120)} (from character ${d})\n      words  …${at(a.seen)}\n      odd    …${at(b.seen)}\n      absent …${at(c.seen)}`); } }
  return { recs: out.words, mism, audit: [...new Set(audit)], named };
}

type Case = { id: string; what: string; run: (s: any) => any; good: (o: any) => boolean };
const cases: Case[] = [
  { id: "IN1", what: "a hidden or switched-off thing and what hangs under it don't exist for a reader without inspect (look leaves them out, inspect and measure answer not-found); what look tells of what they can see is the projection: no edit lock, no secret action, no reference to a hidden thing; inspecting a thing they can see answers rights; a builder reads it all", run(s) { room(s);
      const vl = s.call("vic", "look", {}), bl = s.call("bob", "look", {});
      const told = JSON.stringify(vl.things ?? []);
      return { vic: ids(vl), lock: vl.things?.find((x: any) => x.id === "door")?.lock, iDoor: code(s.call("vic", "inspect", { id: "door" })), iTrap: code(s.call("vic", "inspect", { id: "trap" })),
        leaks: ["fixed in place", "whisper", "chant", "spike trap", "secret latch", "dark lamp", "\"trap\"", "turns to face"].filter((x) => told.includes(x)),
        mPin: show(s.call("vic", "measure", { id: "pin" })).replace("pin", "?"), mNone: show(s.call("vic", "measure", { id: "zzq" })).replace("zzq", "?"), mDoor: show(s.call("vic", "measure", { id: "door" })), bob: ids(bl), bLock: !!bl.things?.find((x: any) => x.id === "door")?.lock, bTrap: show(s.call("bob", "inspect", { id: "trap" })),
        bTold: JSON.stringify(bl.things ?? []), parent: s.w().state().entities.pin?.c.parent?.to }; },
    good: (o) => o.parent === "trap" && o.vic.includes("door") && o.vic.includes("statue") && !["trap", "pin", "latch", "lamp", "ball"].some((x) => o.vic.includes(x)) && o.lock === undefined && o.leaks.length === 0
      && o.iDoor === "rights" && o.iTrap === "not-found" && o.mPin === o.mNone && o.mDoor === "ok" && o.bob.includes("trap") && o.bob.includes("pin") && o.bLock && o.bTrap === "ok" && /whisper/.test(o.bTold) && /spike trap/.test(o.bTold) },
  { id: "IN2", what: "to a reader without inspect, a thing they can't perceive (hidden, switched off, under a hidden thing) answers every request exactly as a thing that isn't there, also where it is named inside a value (publish's from, a parent's to: build verbs refuse before reading) or in expect, and no refusal names or suggests it; a builder is told of it", run(s) { room(s);
      const asks: [string, (x: string) => any][] = [["use", (x) => ({ id: x })], ["use", (x) => ({ id: x, action: "spring" })], ["measure", (x) => ({ id: x })], ["inspect", (x) => ({ id: x })],
        ["publish", (x) => ({ from: x, name: "kit" })], ["set", (x) => ({ id: "statue", component: "parent", value: { to: x } })], ["use", (x) => ({ id: "door", action: "knock", expect: [{ id: x, component: "label" }] })], ["help", (x) => ({ verb: x })]];
      const said = (r: any, x: string) => JSON.stringify(r?.refused ?? r).replaceAll(x, "?").replace(/"(seq|act|head)":("[^"]*"|\d+)/g, "");
      const differ: string[] = [];
      for (const x of ["trap", "pin", "lamp", "latch"]) for (const [verb, args] of asks) { const a = said(s.call("vic", verb, args(x)), x), b = said(s.call("vic", verb, args("zzq")), "zzq"); if (a !== b) differ.push(`${verb} ${x}: ${a.slice(0, 120)} ≠ ${b.slice(0, 120)}`); }
      // three visible near-names: a hidden id never takes a suggestion's place (the list a reader gets is as long as it would be)
      for (const x of ["trip", "tram", "tarp"]) s.call("olive", "create", { id: x, model: "crate", place: { at: [8, x.length * 3 + x.charCodeAt(2) % 5] } });
      return { differ, vic: s.call("vic", "use", { id: "trapp" })?.refused?.didYouMean ?? [], bob: s.call("bob", "use", { id: "trapp" })?.refused?.didYouMean ?? [],
        // the hidden trap itself is guessed from by the name vic gave, as a missing "trap" would be: its visible near-names
        hid: (s.call("vic", "use", { id: "trap" })?.refused?.didYouMean ?? []).slice().sort().join(",") }; },
    good: (o) => o.differ.length === 0 && o.bob.includes("trap") && !o.vic.includes("trap") && o.vic.length === 3 && o.hid === "tarp,tram,trip" },
  { id: "IN3", what: "a handler with hint: false isn't told to a reader without inspect (look's actions and what they can't do, a refusal's offers and suggestions), use without an action never picks it, a locked door's hint: false key answers as a door with none, and it still works for anyone who names it; a builder is told it", run(s) { room(s);
      const v = s.call("vic", "look", {}).things?.find((x: any) => x.id === "door"), b = s.call("bob", "look", {}).things?.find((x: any) => x.id === "door");
      const typo = s.call("vic", "use", { id: "door", action: "whispr" })?.refused;
      const bare = s.call("vic", "use", { id: "door" });
      // chant is secret and for builders: to vic, its name answers as a name the door doesn't have
      const asks = (x: string) => JSON.stringify(s.call("vic", "use", { id: "door", action: x })?.refused ?? null).replaceAll(x, "?");
      return { vic: JSON.stringify(v ?? {}), acts: v?.actions ?? [], bob: b?.actions ?? [], fix: typo?.fix ?? "", dym: typo?.didYouMean ?? [], bare: s.w().state().entities.door?.c.description ?? null, bareOk: show(bare), used: show(s.call("vic", "use", { id: "door", action: "whisper" })),
        chant: asks("chant"), zz: asks("zzchant"), bChant: show(s.call("bob", "use", { id: "door", action: "chant" })),
        // a listed action for builders isn't secret: it is offered, and vic is told he may not (H2)
        polish: (set(s, "olive", "reactions", { polish: { kind: "set", component: "description", value: "shiny", who: "builder" } }, "statue"), code(s.call("vic", "use", { id: "statue", action: "polish" }))),
        // a locked door's way to unlock it, when that is hint: false, answers as a door with none
        latch: locked(s, "gate", { "secret-latch": { kind: "set", component: "openable", field: "locked", value: false, hint: false } }), plain: locked(s, "wicket", null) }; },
    good: (o) => o.acts.includes("knock") && !/whisper|chant/.test(o.vic) && o.bob.includes("whisper") && o.bob.includes("chant") && !/whisper/.test(o.fix) && !o.dym.includes("whisper") && o.bareOk === "ok" && o.bare === "knocked" && o.used === "ok"
      && o.chant === o.zz && /no-action/.test(o.chant) && o.bChant === "ok" && o.polish === "rights" && o.latch === o.plain && /barred/.test(o.latch) },
  { id: "IN4", what: "an owner switches inspect on for the basic role (role-defs.basic.can.inspect): its holders then see the hidden trap and inspect it", run(s) { room(s);
      const before = code(s.call("vic", "inspect", { id: "trap" }));
      const flip = show(set(s, "olive", "role-defs", { basic: { can: { inspect: true } } }));
      return { before, flip, after: show(s.call("vic", "inspect", { id: "trap" })), look: ids(s.call("vic", "look", {})), build: eff(s, "vic")?.can?.build }; },
    good: (o) => o.before === "not-found" && o.flip === "ok" && o.after === "ok" && o.look.includes("trap") && o.build === false },
  { id: "IN5", what: "a world that gave build before inspect existed keeps it: a custom role with can {build: true} and a newcomer role with default-role.can.build both still build and inspect, and the owner can still edit that role", run(s) { cast(s);
      const defs = show(set(s, "olive", "role-defs", { deck: { name: "Deck", rank: 150, can: { build: true } } })); role(s, "cy", { role: "deck" });
      const dr = show(set(s, "olive", "default-role", { role: "basic", can: { build: true } }));
      const cy = eff(s, "cy"), nick = eff(s, "nick");
      return { defs, dr, cy: cy?.can?.build, nick: nick?.can?.build, cyI: P.inspects(cy), nickI: P.inspects(nick), basicI: P.inspects(eff(s, "vic")) === false && eff(s, "vic")?.can?.build === false ? "vic has a grant: not a newcomer" : "?",
        made: show(s.call("nick", "create", { id: "box1", model: "crate", place: { at: [6, 0] } })), edit: show(set(s, "olive", "role-defs", { deck: { name: "Deckhands", rank: 150, can: { build: true } } })) }; },
    good: (o) => o.defs === "ok" && o.dr === "ok" && o.cy === true && o.nick === true && o.cyI === true && o.nickI === true && o.made === "ok" && o.edit === "ok" },
  { id: "IN6", what: "how a world was made is inspection: a reader without inspect is refused lint, the scripts roster and a thing's history, finds none of the world's blueprints, and reads back only their own acts; a builder reads them", run(s) { room(s);
      const pub = show(s.call("bob", "publish", { from: "door", name: "door kit" }));
      s.call("vic", "say", { text: "hello" });
      const vh = s.call("vic", "history", { limit: 200 })?.entries ?? [];
      return { pub, lint: code(s.call("vic", "lint", {})), lintId: code(s.call("vic", "lint", { id: "door" })), bLint: show(s.call("bob", "lint", {})), scripts: code(s.call("vic", "scripts", {})), bScripts: show(s.call("bob", "scripts", {})),
        bp: (s.call("vic", "find", { kind: "blueprint" })?.blueprints ?? []).length, bBp: (s.call("bob", "find", { kind: "blueprint" })?.blueprints ?? []).length,
        hId: code(s.call("vic", "history", { id: "door" })), bhId: show(s.call("bob", "history", { id: "door" })),
        others: vh.filter((e: any) => e.kind !== "say" && e.actor !== "vic").length, says: vh.filter((e: any) => e.kind === "say").length, bAll: (s.call("bob", "history", { limit: 200 })?.entries ?? []).filter((e: any) => e.actor === "olive").length }; },
    good: (o) => o.pub === "ok" && o.lint === "rights" && o.lintId === "rights" && o.bLint === "ok" && o.scripts === "rights" && o.bScripts === "ok" && o.bp === 0 && o.bBp === 1 && o.hId === "rights" && o.bhId === "ok" && o.others === 0 && o.says >= 1 && o.bAll > 0 },
  { id: "IN7", what: "a reader without inspect hears back from their own act only what they perceive: a lever that sends a hidden ball home answers them, and their history, without the ball; a builder's history has it", run(s) { room(s);
      const r = s.call("vic", "use", { id: "lever", action: "pull" });
      const vh = s.call("vic", "history", { limit: 200 })?.entries ?? [], bh = s.call("bob", "history", { limit: 200 })?.entries ?? [];
      return { used: show(r), home: JSON.stringify(s.w().state().entities.ball?.c.home?.pos), moved: JSON.stringify(s.w().state().entities.ball?.c.transform?.pos), reply: JSON.stringify(r), vh: JSON.stringify(vh), bh: JSON.stringify(bh.filter((e: any) => e.seq > (vh.at(-1)?.seq ?? 0) - 3)),
        // the change the pull caused holds nothing for vic, so it isn't listed at all (not listed emptied, or scrubbed)
        changes: vh.filter((e: any) => e.kind === "change" && e.cause === r?.act).length }; },
    good: (o) => o.used === "ok" && o.moved === o.home && !/ball/.test(o.reply) && !/ball/.test(o.vh) && /ball/.test(o.bh) && o.changes === 0 },
  { id: "IN8", what: "a reader without inspect who runs into a hidden solid (walking, or arriving inside it) is told something is in the way, never its id, label or a blocker field; a builder is told its name", run(s) { cast(s);
      s.call("olive", "create", { id: "wall", components: { hidden: true, label: "SECRET-WALL", mesh: { shape: "box", size: [8, 3, 0.3] }, transform: { pos: [0, 0, 3], q: [0, 0, 0, 1], scale: [1, 1, 1] } } });
      const go = (who: string) => { s.call(who, "move", { to: [0, 0, 0] }); s.advance(2000); return s.call(who, "move", { to: [0, 0, 3.5] }); };
      const vw = go("vic"), vt = s.call("vic", "move", { to: [0, 0, 3], teleport: true }), bw = go("bob");
      return { vic: JSON.stringify([vw, vt]), vw: vw?.refused?.reason, vt: vt?.refused?.code, bob: bw?.refused?.reason ?? show(bw) }; },
    good: (o) => /^something is in the way/.test(o.vw ?? "") && o.vt === "solid" && !/wall|SECRET|blocker/.test(o.vic) && /SECRET-WALL \(wall\) is in the way/.test(o.bob) },
  { id: "IN9", what: "a request that names a thing the asker can't perceive in expect, and succeeds, is logged with exactly what they sent, as for a thing that isn't there: no stand-in id is ever written or echoed", run(s) { room(s);
      const one = (x: string) => { const n = s.entries().length; const r = s.call("vic", "use", { id: "door", action: "knock", expect: [{ id: x, component: "label" }] });
        const req = s.entries().slice(n).find((e: any) => e?.kind === "request" && e.actor === "vic"); return { ok: r?.ok, logged: JSON.stringify(req?.body?.args?.expect ?? null).replaceAll(x, "?"), reply: JSON.stringify(r).replaceAll(x, "?").replace(/"(seq|act|head)":("[^"]*"|\d+)/g, "") }; };
      return { hid: one("trap"), none: one("zzq") }; },
    good: (o) => o.hid.ok === true && o.hid.logged === '[{"id":"?","component":"label"}]' && o.hid.logged === o.none.logged && o.hid.reply === o.none.reply },
  { id: "IN10", what: "a reader without inspect is told of their own act what it did, not how it ran: their reply carries only the fields a reply may carry to them, and their history's own request has no handler grant (capability), script or sponsor", run(s) { room(s);
      const r = s.call("vic", "use", { id: "door", action: "knock" });
      const mine = (s.call("vic", "history", { limit: 20 })?.entries ?? []).filter((e: any) => e.actor === "vic" && e.kind === "request");
      const theirs = (s.call("bob", "history", { limit: 50 })?.entries ?? []).filter((e: any) => e.actor === "vic" && e.kind === "request");
      return { used: show(r), keys: Object.keys(r ?? {}).sort().join(","), mine: JSON.stringify(mine), theirs: JSON.stringify(theirs) }; },
    good: (o) => o.used === "ok" && o.mine.includes("knock") && !/capability|grantedAt|runs|sponsor/.test(o.mine) && /capability/.test(o.theirs) && !/capability|runs|script/.test(o.keys) },
  { id: "IN11", what: "a thing hidden while a reader without inspect holds it stays theirs to put down: drop {id} lets go of it", run(s) { cast(s);
      s.call("olive", "create", { id: "crate", components: { label: "crate", mesh: { shape: "box", size: [0.3, 0.3, 0.3] }, grabbable: { who: "basic" }, transform: { pos: [0.6, 0, 0], q: [0, 0, 0, 1], scale: [1, 1, 1] } } });
      s.call("vic", "move", { to: [0, 0, 0] }); const g = show(s.call("vic", "grab", { id: "crate" }));
      set(s, "olive", "hidden", true, "crate"); const d = s.call("vic", "drop", { id: "crate" });
      return { g, d: show(d), held: !!s.w().presence.holds.crate }; },
    good: (o) => o.g === "ok" && o.d === "ok" && o.held === false },
  { id: "IN12", what: "undo, to a reader without inspect, is decided from the act alone, before anything it touched is read: undoing their own put answers alike whether or not a hidden prop now sits where the thing was; a pull whose writes reached a hidden ball is refused without naming it; a use of a thing hidden since answers as one deleted since; a use that wrote an inspection component answers alike whether or not a builder changed it since; an act number not theirs answers alike whoever's it is or whether it is an act at all, and someone else's act, a role write included, is never theirs to take back (a keeper with editOthers), nor does their bare undo name anyone; their own knock (and their undo of it, a redo), and a role a steward (grantRoles, no inspect) set, are taken back", run(s) {
      const T = (pos: number[]) => ({ pos, q: [0, 0, 0, 1], scale: [1, 1, 1] });
      const rel = (r: any) => JSON.stringify(r?.refused ?? r).replace(/"(seq|act|head|txn)":("[^"]*"|\d+)/g, "").replace(/act \d+/g, "act N");
      const putThen = (at: number[]) => { const t = session(); cast(t);
        t.call("olive", "create", { id: "crate", components: { label: "crate", mesh: { shape: "box", size: [0.4, 0.4, 0.4] }, grabbable: { who: "basic" }, transform: T([0.6, 0, 0]) } });
        t.call("vic", "move", { to: [0, 0, 0] }); t.advance(2000); t.call("vic", "grab", { id: "crate" }); const p = show(t.call("vic", "put", { id: "crate", pos: [-0.6, 0, 0] }));
        t.call("olive", "create", { id: "prop", components: { label: "prop", hidden: true, collider: { enabled: false }, mesh: { shape: "box", size: [0.4, 0.4, 0.4] }, transform: T(at) } });
        return [p, rel(t.call("vic", "undo", {}))]; };
      const [p1, there] = putThen([0.6, 0, 0]), [p2, far] = putThen([9, 0, 9]);
      room(s); const pull = show(s.call("vic", "use", { id: "lever", action: "pull" })), lever = JSON.stringify(s.call("vic", "undo", {}));
      // an act number not his answers alike whoever's it is, or whether it is an act at all; a keeper (editOthers, a stored
      // inspect: false) takes back no one else's use
      const E = s.w().entries, acts = [E.findLastIndex((e: any) => e?.kind === "request" && e.actor === "olive"), E.findLastIndex((e: any) => e?.kind === "change"), E.length + 40]
        .map((q) => rel(s.call("vic", "undo", { act: q })));
      const kDef = show(set(s, "olive", "role-defs", { keeper: { name: "Keeper", rank: 150, can: { build: true, editOthers: true, inspect: false } } })), kRole = show(role(s, "kay", { role: "keeper" }));
      const kay = [kDef, kRole, P.inspects(eff(s, "kay")), (s.call("olive", "create", { id: "bell", model: "crate", components: { reactions: { ring: { kind: "set", component: "description", value: "rung" } } }, place: { at: [-2, 2] } }),
        code(s.call("kay", "undo", { act: s.call("ann", "use", { id: "bell", action: "ring" }).act })))].join();
      const knockThen = (after: (t: any) => any) => { const t = session(); room(t); const k = show(t.call("vic", "use", { id: "door", action: "knock" })); after(t); return [k, rel(t.call("vic", "undo", {}))]; };
      // the door is locked (room): its owner hides or deletes it through the lock
      const [, hid] = knockThen((t) => t.call("olive", "set", { id: "door", component: "hidden", value: true, throughLock: true })), [, gone] = knockThen((t) => t.call("olive", "delete", { id: "door", throughLock: true })), [k, kept] = knockThen(() => {});
      // …and their own undo of it is theirs to take back too (a redo): the knock is back
      const redo = (() => { const t = session(); room(t); t.call("vic", "use", { id: "door", action: "knock" }); const u = t.call("vic", "undo", {});
        return [show(u), show(t.call("vic", "undo", { act: u.act })), t.w().state().entities.door?.c.description ?? null].join(); })();
      // newcomers hold basic here, so taking nick's grant back gives him nothing the steward doesn't hold
      const st = session(); cast(st); set(st, "olive", "default-role", { role: "basic" }); set(st, "olive", "role-defs", { steward: { name: "Steward", rank: 150, can: { grantRoles: true } } }); role(st, "sue", { role: "steward" });
      const g = show(set(st, "sue", "roles:nick", { role: "basic" })), su = show(st.call("sue", "undo", {}));
      // without inspect you undo only your own acts: a keeper (editOthers, a stored inspect: false) is refused sue's role write
      // in the words any other act gets, and his bare undo names no one
      const g2 = set(st, "sue", "roles:nell", { role: "basic" }), olive1 = st.w().entries.findLastIndex((e: any) => e?.kind === "request" && e.actor === "olive");
      set(st, "olive", "role-defs", { steward: { name: "Steward", rank: 150, can: { grantRoles: true } }, keeper: { name: "Keeper", rank: 160, can: { build: true, editOthers: true, grantRoles: true, inspect: false } } }); role(st, "kip", { role: "keeper" });
      const kip = { role: rel(st.call("kip", "undo", { act: g2.act })), other: rel(st.call("kip", "undo", { act: olive1 })), bare: JSON.stringify(st.call("kip", "undo", {})?.refused ?? null) };
      // a knock that writes an inspection component (an undrawn draft), changed by a builder since or not: one answer
      const draft = (touched: boolean) => { const t = session(); cast(t);
        t.call("olive", "create", { id: "door", components: { label: "oak door", mesh: { shape: "box", size: [1, 2, 0.2] }, transform: T([0, 0, 1]), reactions: { knock: { kind: "set", component: "zz/count", value: { n: 1 } } } } });
        t.call("vic", "move", { to: [0, 0, 0] }); t.advance(2000); t.call("vic", "use", { id: "door", action: "knock" });
        if (touched) t.call("olive", "set", { id: "door", component: "zz/count", value: { n: 7 } });
        return rel(t.call("vic", "undo", {})); };
      const dUntouched = draft(false), dTouched = draft(true);
      return { p1, p2, there, far, pull, lever, acts, kay, kip, redo, hid, gone, k, kept, g, su, dUntouched, dTouched, sueI: P.inspects(eff(st, "sue")), nick: "roles:nick" in st.w().state().entities["@world"].c }; },
    good: (o) => o.p1 === "ok" && o.p2 === "ok" && o.there === o.far && /"code":"rights"/.test(o.there) && o.pull === "ok" && /"code":"rights","reason":"undoing act \d+ changes how the world is made/.test(o.lever) && !/ball/.test(o.lever)
      && new Set(o.acts).size === 1 && /"code":"rights"/.test(o.acts[0]) && o.kay === "ok,ok,false,rights"
      && o.kip.role === o.kip.other && /"code":"rights"/.test(o.kip.role) && /"code":"nothing","reason":"nothing of yours to undo"/.test(o.kip.bare) && !/olive|sue|latest/.test(o.kip.bare)
      && o.hid === o.gone && /"code":"rights"/.test(o.hid) && o.dTouched === o.dUntouched && /"code":"rights"/.test(o.dTouched) && o.k === "ok" && /"ok":true/.test(o.kept) && o.redo === "ok,ok,knocked" && o.g === "ok" && o.su === "ok" && o.sueI === false && o.nick === false },
  { id: "IN13", what: "the one write a reader without inspect may make is a role on @world, one at a time: a steward (grantRoles alone) grants a role, and deleting a role that isn't there names only @world's perceived components; a role on any other thing, and any batch, is refused before anything it names is read, so a batch naming a hidden thing answers as one naming nothing", run(s) { room(s);
      set(s, "olive", "role-defs", { steward: { name: "Steward", rank: 150, can: { grantRoles: true } } }); role(s, "sue", { role: "steward" });
      set(s, "olive", "hesperus/notes", { plan: "the trap" });   // a namespaced draft no client draws: inspection
      const g = show(set(s, "sue", "roles:ann", { role: "basic" }));
      const nf = s.call("sue", "delete", { id: "@world", component: "roles:nobody" })?.refused;
      const told = String(nf?.fix ?? "").replace(/^it has: /, "").split(", ").filter(Boolean);
      const secret = Object.keys(s.w().state().entities["@world"].c).filter((k) => !P.perceivedComp("@world", k));
      const other = s.call("sue", "delete", { id: "door", component: "roles:x" })?.refused;
      const b = (x: string) => JSON.stringify(s.call("sue", "batch", { requests: [{ verb: "set", args: { id: x, component: "label", value: "x" } }] })?.refused ?? null).replaceAll(x, "?");
      const br = s.call("sue", "batch", { requests: [{ verb: "set", args: { id: "@world", component: "roles:ann", value: { role: "basic" } } }] })?.refused;
      // any other @world component is a build write: refused before it is read, there or not (D5)
      const wc = (c: string) => JSON.stringify(s.call("sue", "delete", { id: "@world", component: c })?.refused ?? null).replaceAll(c, "?");
      return { g, nf: nf?.code, told, secret, other: [other?.code, other?.needs], bh: b("trap"), bm: b("zzq"), br: [br?.code, br?.needs], wThere: wc("hesperus/notes"), wNot: wc("hesperus/zzq") }; },
    good: (o) => o.g === "ok" && o.nf === "not-found" && o.told.length > 0 && o.secret.length > 0 && !o.secret.some((k: string) => o.told.includes(k))
      && o.other[0] === "rights" && o.other[1] === "build" && o.bh === o.bm && o.br[0] === "rights" && o.br[1] === "build" && o.wThere === o.wNot && /"code":"rights"/.test(o.wThere) },
  { id: "IN15", what: "a reply to a reader without inspect (perceivedReply) reads ids by where they stand (perceive.js REPLY, REFUSED): where a reply names a thing (a field, a list of things, an inFlight key, a note's or a rest's own id: the whole note or rest) one they can't perceive isn't told; where it names who acted, a script acting from one, there or deleted, is @world's (and in a refusal's words); every other string is a word and goes as it is, even when a hidden thing is called that (a verb, an action, a list of words, a nested value, a field's name, a suggestion, text that starts script:); a string spelled like a minted id is an id wherever it stands; a use's @world script array isn't told (help's world card is)", run(s) { room(s);
      const before = new Set(Object.keys(s.w().state().entities));
      const mk = s.call("olive", "create", { components: { hidden: true, label: "minted", transform: { pos: [9, 0, 9], q: [0, 0, 0, 1], scale: [1, 1, 1] } } });
      const M = Object.keys(s.w().state().entities).find((k) => !before.has(k)) ?? JSON.stringify(mk).slice(0, 300);
      const st = s.w().state(), R = (r: any) => JSON.stringify(P.perceivedReply(r, st, undefined, null)).replaceAll(M, "<M>");
      return { M: /^[a-z2-7]{26}$/.test(M) || M, keys: R({ ok: true, inFlight: { trap: [1, 2, 3], door: [0, 0, 0] } }), notes: R({ ok: true, notes: [{ id: "trap", why: "x" }, { id: "door", why: "y" }] }),
        things: R({ ok: true, carrying: ["trap", "door"], holding: "trap", cameToRest: [{ id: "trap", on: "ground" }, { id: "door", on: "ground" }] }),
        world: [R({ ok: true, world: [{ script: "a" }] }), R({ ok: true, world: { title: "t" } })],
        refused: R({ ok: false, refused: { code: "c", reason: "the trap by the door", by: "script:trap", verb: "script:trap", thing: "trap", needs: ["trap", "door"], example: { verb: "trap", trap: "kept" }, offers: "trap", didYouMean: ["trap", "sit"] } }),
        // a field the table doesn't list isn't told, at the top or in a refusal: it throws in a test (untypedLoud), and a
        // server says nothing of it; one told only to those who inspect (a use's script) goes silently
        loud: [{ ok: false, refused: { code: "c", reason: "r", zz: "trap" } }, { ok: true, zz: 1 }].map((r) => { try { return `told ${R(r)}`; } catch (e: any) { return String(e?.message ?? e).match(/\.[a-z.]+ reaches/)?.[0] ?? String(e); } }),
        quiet: (() => { P.untypedLoud(false); try { return [R({ ok: false, refused: { code: "c", reason: "r", zz: "trap" } }), R({ ok: true, zz: 1, script: { runs: 1 } })]; } finally { P.untypedLoud(true); } })(), script: R({ ok: true, script: { runs: 1 } }),
        // text that starts "script:" is text, not a script's name
        text: R({ ok: false, refused: { code: "c", reason: "r", fix: "script: its name (script:<name>)" } }),
        // a deleted thing ("gone": the world had it) is as unseen as a hidden one; an id no thing ever had is a word
        gone: [JSON.stringify(P.perceivedReply({ ok: false, refused: { code: "c", reason: "r", by: "script:gone", problems: [{ by: "script:never" }] } }, st, undefined, new Set(["gone"]))),
          (() => { const prev = { seen: CX.CTX.seen, mintW: CX.CTX.mintW }; CX.CTX.seen = (x: string) => x === "door"; CX.CTX.mintW = { state: () => st, everIds: () => new Set(["gone", ...Object.keys(st.entities)]) };
            try { return ["script:gone", "script:trap", "script:door", "script:never"].map((x) => RF.said(x)); } finally { Object.assign(CX.CTX, prev); } })()],
        minted: R({ ok: false, refused: { code: "c", reason: "r", verb: M, needs: [M, "door"], example: "abcdefghijklmnopqrstuvwxyz" } }) }; },
    good: (o) => o.M === true && o.keys === '{"ok":true,"inFlight":{"door":[0,0,0]}}' && o.notes === '{"ok":true,"notes":[{"id":"door","why":"y"}]}'
      && o.things === '{"ok":true,"carrying":["door"],"cameToRest":[{"id":"door","on":"ground"}]}'
      && o.world[0] === '{"ok":true}' && o.world[1] === '{"ok":true,"world":{"title":"t"}}'
      && o.refused === '{"ok":false,"refused":{"code":"c","reason":"the trap by the door","by":"script:@world","verb":"script:trap","needs":["trap","door"],"example":{"verb":"trap","trap":"kept"},"offers":"trap","didYouMean":["trap","sit"]}}'
      && o.loud.join() === ".refused.zz reaches,.zz reaches" && o.quiet.join() === '{"ok":false,"refused":{"code":"c","reason":"r"}},{"ok":true}' && o.script === '{"ok":true}'
      && o.text === '{"ok":false,"refused":{"code":"c","reason":"r","fix":"script: its name (script:<name>)"}}'
      && o.gone[0] === '{"ok":false,"refused":{"code":"c","reason":"r","by":"script:@world","problems":[{"by":"script:never"}]}}' && o.gone[1].join() === "script:@world,script:@world,script:door,script:never"
      && o.minted === '{"ok":false,"refused":{"code":"c","reason":"r","needs":["door"],"example":"abcdefghijklmnopqrstuvwxyz"}}' },
  { id: "IN16", what: "noninterference: each IN16 scenario is built three ways (its hidden things named with ordinary words, and more hidden things called by every string the reader's replies carry there; with non-words; and gone where only naming finds them, what is found by trying staying, renamed), and a reader without inspect sends the same requests to all three: the round-4 and round-5 cold reads' sequences (a seat, a helm and a socket under visible hosts, a wall between them and a ball, a prop where a thing a handler moved used to be, a reset whose author lost build, a reset that would make two helms, a thing resting on a crate in a world whose engine isn't carried, a hidden arrival place and a fall back to one, an undo of a use that wrote an inspection component a builder changed since), chat, a seat, a throw and its rest, then every verb with arguments built from its spec, each thing's id in every id argument; every reply, and what the wire sends them of every entry, is the same in all three; in the non-word world every thing's id stands where perceive.js's table reads a thing; every verb that can answer such a reader ok does", run() {
      const T = (pos: number[]) => ({ pos, q: [0, 0, 0, 1], scale: [1, 1, 1] }), box = (size: number[]) => ({ shape: "box", size });
      const HID = { hidden: true, collider: { enabled: false } };
      const VS = Object.entries(VS_SPEC.VERBSPEC as Record<string, any>);
      const mism: string[] = [], recs: TwinRec[] = []; let rested = -1, landing: any = null, here = 0, keySeen: any = null, foreign: any = null, fallen: any = null;
      const audit: string[] = [], named: Record<string, number> = {};
      const run = (label: string, sc: Parameters<typeof twins>[0]) => { const r = twins(sc); recs.push(...r.recs); for (const m of r.mism) mism.push(`${label} ${m}`); audit.push(...r.audit.map((x) => `${label} ${x}`)); named[label] = r.named.length; };
      const arrive = (t: any) => { t.call("vic", "move", { to: [0, 0, 0] }); t.advance(2000); };
      // 1. the room: what the cold reads found, then every verb
      const VISIBLE = ["doorvq", "benchvq", "hullvq", "skiffvq", "skiffhelmvq", "rackvq", "keyvq", "cratevq", "stoolvq", "lockboxvq", "platvq", "levervq", "screenvq", "zzq"];
      const THINGS = [...VISIBLE, ...TWIN_IDS];
      run("room", (t, v, n, H, ask, cover) => { cast(t); cover(t);
        t.call("olive", "create", { id: "doorvq", components: { label: "oak door", mesh: box([1, 2, 0.2]), transform: T([0, 0, 2.5]), reactions: { knock: { kind: "set", component: "description", value: "knocked" }, sit: { kind: "play" }, whisper: { kind: "set", component: "description", value: "it creaks open", hint: false }, chant: { kind: "set", component: "description", value: "it hums", hint: false, who: "builder" } } } });
        H(() => t.call("olive", "create", { id: n.latch, components: { ...HID, label: twinText(v, "latch"), mesh: box([0.1, 0.1, 0.1]), parent: { to: "doorvq" }, transform: T([0, 1, 0]) } }));
        set(t, "olive", "lock", true, "doorvq");
        H(() => t.call("olive", "create", { id: n.trap, components: { ...HID, label: twinText(v, "trap"), mesh: box([1, 0.1, 1]), transform: T([4, 0, 0]), reactions: { spring: { kind: "play" } } } }));
        H(() => t.call("olive", "create", { id: n.pin, components: { label: "pin", mesh: box([0.1, 0.1, 0.1]), parent: { to: n.trap }, transform: T([0, 0.2, 0]) } }));
        H(() => t.call("olive", "create", { id: n.lamp, components: { disabled: true, label: twinText(v, "lamp"), mesh: box([0.3, 0.3, 0.3]), transform: T([-4, 0, 0]), reactions: { light: { kind: "play" } } } }));
        t.call("olive", "create", { id: "benchvq", components: { label: "bench", mesh: box([1.2, 0.5, 0.5]), transform: T([0, 0, 1]) } });
        H(() => t.call("olive", "create", { id: n.seat, components: { parent: { to: "benchvq" }, transform: { pos: [-0.3, 0.5, 0] }, socket: { name: n.seatSock }, station: { action: "sit" }, hidden: true } }));
        t.call("olive", "create", { id: "hullvq", components: { label: "boat", mesh: box([1, 0.4, 2]), transform: T([3, 0, 3]), drive: { maxSpeed: 2, turnRate: 1 } } });
        H(() => t.call("olive", "create", { id: n.helm, components: { parent: { to: "hullvq" }, transform: { pos: [0, 0.5, 0] }, socket: { name: n.helmSock }, station: { action: "drive", input: { move: "drive" } }, hidden: true } }));
        // a boat vic may drive: its helm is drawn
        t.call("olive", "create", { id: "skiffvq", components: { label: "skiff", mesh: box([1, 0.4, 2]), transform: T([-1.5, 0, -1.5]), drive: { maxSpeed: 2, turnRate: 1 } } });
        t.call("olive", "create", { id: "skiffhelmvq", components: { parent: { to: "skiffvq" }, transform: { pos: [0, 0.5, 0] }, socket: { name: "stern" }, station: { action: "drive", input: { move: "drive" } } } });
        // a stool vic may sit on: its seat is drawn (attach names its socket and action)
        t.call("olive", "create", { id: "stoolvq", components: { label: "stool", mesh: box([0.5, 0.5, 0.5]), transform: T([1.5, 0, -1]) } });
        t.call("olive", "create", { id: "stoolseatvq", components: { parent: { to: "stoolvq" }, transform: { pos: [0, 0.5, 0] }, socket: { name: "perch" }, station: { action: "sit" } } });
        t.call("olive", "create", { id: "rackvq", components: { label: "rack", mesh: box([0.4, 0.8, 0.2]), transform: T([-0.6, 0, -0.5]) } });
        H(() => t.call("olive", "create", { id: n.slot, components: { parent: { to: "rackvq" }, transform: { pos: [0, 0.9, 0] }, socket: { name: n.slotSock, accepts: ["key"], radius: 0.3 }, hidden: true } }));
        t.call("olive", "create", { id: "keyvq", components: { label: "key", mesh: box([0.1, 0.1, 0.1]), grabbable: { who: "basic", fits: ["key"] }, transform: T([-0.5, 0, 0.3]) } });
        t.call("olive", "create", { id: "cratevq", components: { label: "crate", mesh: box([0.4, 0.4, 0.4]), grabbable: { who: "basic" }, transform: T([0.6, 0, -0.6]) } });
        t.call("olive", "create", { id: "lockboxvq", components: { label: "box", mesh: box([0.2, 0.2, 0.2]), grabbable: { who: "basic" }, transform: T([-0.6, 0, 0.6]) } }); set(t, "olive", "lock", true, "lockboxvq");
        t.call("olive", "create", { id: "flagvq", components: { label: "flag", mesh: box([0.1, 0.3, 0.1]), parent: { to: "doorvq" }, transform: T([0.4, 2, 0]) } });
        // found by trying: picking up the crate would move what rests on it
        t.call("olive", "create", { id: n.prop, components: { label: twinText(v, "prop"), mesh: box([0.2, 0.2, 0.2]), transform: T([0.6, 0.4, -0.6]), hidden: true } });
        t.call("olive", "create", { id: "platvq", components: { label: "platform", mesh: box([0.6, 0.2, 0.6]), transform: T([-2, 0, -1]), reactions: { go: { kind: "set", component: "transform", value: T([-2, 0, -4]) } } } });
        // found by trying: a reset's target (it goes home, or the reset says why not), an arrival place (arrivals there work)
        t.call("olive", "create", { id: n.ball, components: { ...HID, label: twinText(v, "ball"), mesh: box([0.3, 0.3, 0.3]), transform: T([7, 0, 7]), home: { pos: [6, 0, 6] } } });
        t.call("olive", "create", { id: "levervq", components: { label: "lever", mesh: box([0.3, 0.3, 0.3]), transform: T([2, 0, -2]), reactions: { pull: { kind: "reset", targets: [n.ball] } } } });
        set(t, "olive", "spawn", { pos: [0, 0, 0] });   // vic arrives here; the hidden spawn point is a second arrival place
        t.call("olive", "create", { id: n.spawn, components: { ...HID, label: twinText(v, "arrival"), "spawn-point": {}, transform: T([10, 0, 10]) } });
        H(() => t.call("olive", "create", { id: n.note, components: { ...HID, label: twinText(v, "note"), description: twinText(v, "secret"), mesh: box([0.1, 0.1, 0.1]), transform: T([5, 0, -5]) } }));
        t.call("olive", "create", { id: "screenvq", components: { label: "screen", mesh: box([1, 0.6, 0.05]), transform: T([2, 0, 1]), captioners: { ids: ["vic"] } } });
        t.call("ann", "move", { to: [0.8, 0, 0] }); t.call("ann", "consent", { touch: true });   // a pose and a reach are behind the touch gate
        arrive(t); if (v === "words" && t.w().presence.bodies.vic) here++;
        // the cold reads' sequences (r4: s, k, d, u1, p, c, n, o, g), first while vic stands within reach of the rack
        ask("grab", { id: "keyvq" }); ask("put", { id: "keyvq", pos: [-0.6, 0.9, -0.5] }); if (v === "words") keySeen = P.perceivable(t.w().state(), "keyvq"); ask("grab", { id: "keyvq" });
        ask("put", { id: "keyvq", to: "rackvq" }); ask("grab", { id: "keyvq" });
        for (const x of TWIN_SOCKS) ask("put", { id: "keyvq", to: "rackvq", socket: x });
        ask("put", { id: "keyvq", pos: [-0.5, 0, 0.3] });
        ask("use", { id: "benchvq", action: "sit" }); ask("use", { id: "benchvq", action: "sit", args: { socket: "zz" } });
        for (const x of TWIN_SOCKS) ask("use", { id: "benchvq", action: "sit", args: { socket: x } });
        ask("drive", { id: "hullvq", pos: [3, 0, 3.1], q: [0, 0, 0, 1] }); ask("use", { id: "hullvq", action: "drive" });
        ask("grab", { id: "cratevq" }); ask("put", { id: "cratevq", pos: [0.6, 0.2, -0.6] }); ask("grab", { id: "lockboxvq" });
        ask("use", { id: "levervq", action: "pull" });
        ask("use", { id: "platvq", action: "go" });
        H(() => t.call("olive", "create", { id: n.land, components: { label: twinText(v, "landing"), mesh: box([0.5, 0.5, 0.5]), transform: T([-2, 0, -1]), hidden: true } }));
        const u = ask("undo", {}); if (v === "words") landing = code(u);
        ask("move", { to: [12, 0, 12], teleport: true }); ask("move", { to: [10.5, 0, 10.5], teleport: true }); ask("move", { to: [0, 0, 0], teleport: true });
        for (const x of ["candle", "note", "noteqz", "hello there"]) ask("say", { text: x });
        ask("use", { id: "stoolvq", action: "sit" }); ask("look", {}); ask("move", { to: [0, 0, 0], teleport: true });
        ask("history", {}); ask("look", {});
        // what a hand, a person beside you and a screen you caption allow, while vic stands where he arrived
        ask("grab", { id: "keyvq" }); ask("move", { to: [0.1, 0, 0] }); ask("drop", { id: "keyvq" }); ask("wait", {}); ask("grab", { id: "keyvq" }); ask("throw", { id: "keyvq", v: [0, 1, 1] }); ask("wait", {});
        ask("body", { to: "ann", kind: "pose", spec: { clip: "wave" } }); ask("reach", { who: "ann", point: "shoulder_l" });
        ask("caption", { id: "screenvq", session: "2026-10-07T00:00:00.000Z-abc123", n: 1, t0: 0, t1: 1, text: "line one" });
        // moderation needs a permission basic lacks: each answers rights, past its arguments
        for (const vb of ["warn", "mute", "kick", "ban", "unmute", "unban"]) ask(vb, Object.fromEntries(Object.entries({ who: "ann", reason: "x", minutes: 5, days: 1 }).filter(([k]) => k in (VS_SPEC.VERBSPEC[vb].args ?? {}))));
        // 2. every verb, with arguments its spec says it takes (dry only where it has dry), each thing's id in each id argument
        const fill = (k: string, a: any, ex: any) => (ex && k in ex ? ex[k] : a?.type === "id" || a?.type === "id|xz" ? "cratevq" : a?.type === "xz" ? [1, 1] : a?.type === "bool" ? true
          : a?.type === "int" || a?.type === "number" ? 1 : a?.type === "enum" ? a.values[0] : a?.type === "object" ? {} : k === "action" ? "knock" : k === "component" ? "label" : "x");
        for (const [verb, spec] of VS) { if (["create-world", "fork-copy", "leave"].includes(verb)) continue;
          const A = spec.args ?? {}, ex = spec.example ?? {}, modes: string[] = spec.oneOf ?? [];
          const base: any = { ...ex }; for (const k of spec.required ?? []) if (!(k in base)) base[k] = fill(k, A[k], ex);
          if (modes.length && !modes.some((m) => m in base)) base[modes.find((m) => A[m]?.type === "xz") ?? modes[0]] = fill(modes[0], A[modes[0]], ex);
          const dry = "dry" in A ? { dry: true } : {};
          ask(verb, {}); ask(verb, base); ask("help", { verb });
          for (const k of Object.keys(A).filter((k) => A[k]?.type === "id" || A[k]?.type === "id|xz"))
            for (const x of THINGS) { const a: any = { ...base, ...dry, [k]: x }; if (modes.includes(k)) for (const m of modes) if (m !== k) delete a[m]; ask(verb, a); } }
        // and the requests that need the world to be just so (a thing in hand, a seat taken) to answer ok
        for (const x of THINGS) { ask("use", { id: x }); ask("grab", { id: x }); ask("put", { id: "keyvq", to: x }); }
        ask("use", { id: "doorvq", action: "knock" }); ask("undo", {}); ask("use", { id: "doorvq", action: "knock" }); ask("undo", { dry: true });
        ask("grab", { id: "keyvq" }); ask("throw", { id: "keyvq", v: [0, 1, 1] }); ask("wait", {});
        ask("grab", { id: "keyvq" }); ask("drop", { id: "keyvq" }); ask("wait", {});
        ask("grab", { id: "cratevq" }); ask("punt", { id: "keyvq", power: 1 });
        ask("use", { id: "skiffvq", action: "drive" }); ask("drive", { id: "skiffvq", pos: [-1.5, 0, -1.4], q: [0, 0, 0, 1] }); ask("move", { to: [0, 0, 0], teleport: true });
        ask("say", { text: "hello there" }); ask("consent", { touch: true }); ask("inbox", {}); ask("body", { to: "ann", kind: "pose", spec: { clip: "wave" } });
        ask("look", {}); ask("history", {}); ask("leave", {}); });
      // 3. a wall between vic and a ball (found by trying: it stops the push, and is called something)
      run("wall", (t, v, n, H, ask, cover) => { cast(t); cover(t); set(t, "olive", "physics-engine", { engine: "eidosim@1.0.0" });
        t.call("olive", "create", { id: "ballvq", components: { label: "ball", mesh: box([0.3, 0.3, 0.3]), physics: { kind: "dynamic" }, transform: T([0, 0, 0.75]) } });
        arrive(t);
        t.call("olive", "create", { id: n.wall, components: { label: twinText(v, "wall"), mesh: box([2, 2, 0.05]), transform: T([0, 0, 0.4]), hidden: true } });
        ask("punt", { id: "ballvq", v: [0, 0.1, 1], contact: true }); ask("punt", { id: "ballvq", power: 1 }); ask("grab", { id: "ballvq" }); ask("move", { to: [0, 0, 1] }); });
      // 3b. a ball vic throws comes to rest (wait's cameToRest; no hidden solid here: a proxy's id is in the physics digest)
      run("rest", (t, v, n, H, ask, cover) => { cast(t); cover(t); set(t, "olive", "physics-engine", { engine: "eidosim@1.0.0" });
        t.call("olive", "create", { id: "ballvq", components: { label: "ball", mesh: box([0.3, 0.3, 0.3]), physics: { kind: "dynamic" }, grabbable: { who: "basic" }, transform: T([0, 0, 0.75]) } });
        arrive(t); ask("grab", { id: "ballvq" }); ask("throw", { id: "ballvq", v: [0, 1, 1] }); t.advance(4000); const wr = ask("wait", {}); if (v === "words") rested = wr?.cameToRest?.length ?? 0; ask("history", {});
        // what a pick-up and a throw tell of what rests on the thing: the notes' fell, carried and flying
        t.call("olive", "create", { id: "platevq", components: { label: "plate", mesh: box([0.4, 0.1, 0.4]), grabbable: { who: "basic" }, transform: T([0.6, 0, -0.6]) } });
        t.call("olive", "create", { id: "pearvq", components: { label: "pear", mesh: box([0.1, 0.1, 0.1]), physics: { kind: "dynamic" }, transform: T([0.6, 0.1, -0.6]) } });
        t.call("olive", "create", { id: "trayvq", components: { label: "tray", mesh: box([0.4, 0.1, 0.4]), grabbable: { who: "basic", carries: true }, physics: { kind: "dynamic" }, transform: T([-0.6, 0, -0.6]) } });
        t.call("olive", "create", { id: "figvq", components: { label: "fig", mesh: box([0.1, 0.1, 0.1]), physics: { kind: "dynamic" }, transform: T([-0.6, 0.1, -0.6]) } });
        t.advance(4000); ask("move", { to: [0, 0, 0], teleport: true });
        ask("grab", { id: "platevq" }); ask("put", { id: "platevq", pos: [0.6, 0, -0.3] }); t.advance(4000); ask("wait", {});
        ask("grab", { id: "trayvq" }); ask("throw", { id: "trayvq", v: [0, 1, 1] }); t.advance(4000); ask("wait", {}); });
      // 4. a world whose engine this server doesn't carry: picking up a crate a hidden cup rests on is refused
      run("foreign", (t, v, n, H, ask, cover) => { cast(t); cover(t); set(t, "olive", "physics-engine", { engine: "eidosim@99.0.0" });
        t.call("olive", "create", { id: "cratevq", components: { label: "crate", mesh: box([0.4, 0.4, 0.4]), grabbable: { who: "basic" }, transform: T([0.6, 0, 0]) } });
        t.call("olive", "create", { id: n.cup, components: { label: twinText(v, "cup"), mesh: box([0.2, 0.2, 0.2]), grabbable: { who: "basic" }, transform: T([0.6, 0.4, 0]), hidden: true } });
        arrive(t); const r = ask("grab", { id: "cratevq" }); if (v === "words") foreign = code(r); });
      // 5. a reset whose author lost build, and one that would send a hidden helm home beside a helm (admit's own rules)
      run("handler", (t, v, n, H, ask, cover) => { cast(t); cover(t);
        t.call("bob", "create", { id: n.ball, components: { ...HID, label: twinText(v, "ball"), mesh: box([0.3, 0.3, 0.3]), transform: T([6, 0, 6]) } });
        t.call("bob", "create", { id: "levervq", components: { label: "lever", mesh: box([0.3, 0.3, 0.3]), transform: T([1, 0, 0]), reactions: { pull: { kind: "reset", targets: [n.ball] } } } });
        t.call("bob", "set", { id: n.ball, component: "transform", value: T([7, 0, 7]) }); role(t, "bob", { role: "basic" });
        t.call("olive", "create", { id: "hullvq", components: { label: "boat", mesh: box([1, 0.4, 2]), transform: T([3, 0, 3]), drive: { maxSpeed: 2, turnRate: 1 } } });
        t.call("olive", "create", { id: "helm1vq", components: { parent: { to: "hullvq" }, transform: { pos: [0, 0.5, 0] }, socket: { name: "stern" }, station: { action: "drive", input: { move: "drive" } } } });
        t.call("olive", "create", { id: "shelfvq", components: { label: "shelf", mesh: box([1, 1, 1]), transform: T([-3, 0, -3]), drive: { maxSpeed: 1, turnRate: 1 } } });
        t.call("olive", "create", { id: n.helm2, components: { parent: { to: "shelfvq" }, transform: { pos: [0, 1, 0] }, socket: { name: n.helm2Sock }, station: { action: "drive", input: { move: "drive" } }, home: { parent: { to: "hullvq" }, pos: [0, 0.5, 0.5] }, hidden: true } });
        t.call("olive", "create", { id: "crankvq", components: { label: "crank", mesh: box([0.3, 0.3, 0.3]), transform: T([-1, 0, 0]), reactions: { turn: { kind: "reset", targets: [n.helm2] } } } });
        arrive(t); ask("use", { id: "levervq", action: "pull" }); ask("use", { id: "crankvq", action: "turn" }); ask("history", {}); });
      // 6. undoing their own use, when it wrote an inspection component a builder changed since (only where the change is)
      run("undo", (t, v, n, H, ask, cover) => { cast(t); cover(t);
        t.call("olive", "create", { id: "doorvq", components: { label: "oak door", mesh: box([1, 2, 0.2]), transform: T([0, 0, 1]), reactions: { knock: { kind: "set", component: n.comp, value: { n: 1 } } } } });
        arrive(t); ask("use", { id: "doorvq", action: "knock" });
        H(() => t.call("olive", "set", { id: "doorvq", component: n.comp, value: { n: 7 } }));
        ask("undo", {}); ask("history", {}); });
      // 7. a body that fell below the world asks to go back somewhere that isn't an arrival place: where arrivals are
      run("fall", (t, v, n, H, ask, cover) => { cast(t); cover(t);
        set(t, "olive", "spawn", { pos: [0, 0, 8] });
        t.call("olive", "create", { id: n.spawn, components: { ...HID, label: twinText(v, "arrival"), "spawn-point": {}, transform: T([15, 0, 15]) } });
        set(t, "olive", "bounds", { min: [-50, -10, -50], max: [50, 50, 50] }); set(t, "olive", "terrain", { kind: "flat", height: -70 });
        t.call("vic", "move", { to: [0, 0, 8] }); t.advance(2000);
        for (let y = -3.5; y > -64; y -= 3.5) { ask("move", { to: [0, y, 8] }); t.advance(2000); }
        const r = ask("move", { to: [5, 0, 5], teleport: true, reason: "below-bounds" }); if (v === "words") fallen = code(r);
        ask("move", { to: [0, 0, 8], teleport: true, reason: "below-bounds" }); });
      // 8. the table's places no other scenario meets with an id (vic's own things, all visible): the odd world's audit
      // then reads each id where it stands (a dry use's vacates and resettles, a socket's settled.in and snap, a return's
      // home, an inbox message's socket and host, an undo's skipped, a leave's dropped, a note's setDown)
      run("places", (t, v, n, H, ask, cover) => { cast(t); cover(t);
        t.call("olive", "create", { id: "hookvq", components: { label: "hook", mesh: box([0.2, 1, 0.2]), transform: T([0.5, 0, 0.5]) } });
        t.call("olive", "create", { id: "pegvq", components: { parent: { to: "hookvq" }, transform: { pos: [0, 0.9, 0] }, socket: { name: "peg", accepts: ["key"], radius: 0.3 } } });
        t.call("olive", "create", { id: "keyvq", components: { label: "key", mesh: box([0.1, 0.1, 0.1]), grabbable: { who: "basic", fits: ["key"] }, transform: T([-0.5, 0, 0.3]) } });
        t.call("olive", "create", { id: "bellvq", components: { label: "bell", mesh: box([0.1, 0.1, 0.1]), grabbable: { who: "basic", release: "return" }, transform: T([0.3, 0, -0.3]) } });
        set(t, "olive", "home", { parent: { to: "hookvq" }, pos: [0, 0.5, 0] }, "bellvq");
        t.call("olive", "create", { id: "platvq", components: { label: "platform", mesh: box([1.2, 0.2, 1.2]), transform: T([-2, 0, -1]) } });
        t.call("olive", "create", { id: "platseatvq", components: { parent: { to: "platvq" }, transform: { pos: [-0.3, 0.2, 0] }, socket: { name: "port" }, station: { action: "sit" } } });
        t.call("olive", "create", { id: "platseat2vq", components: { parent: { to: "platvq" }, transform: { pos: [0.3, 0.2, 0] }, socket: { name: "starboard" }, station: { action: "sit" } } });
        t.call("olive", "create", { id: "mugvq", components: { label: "mug", mesh: box([0.1, 0.1, 0.1]), physics: { kind: "dynamic" }, parent: { to: "platvq" }, transform: T([0, 0.2, -0.4]) } });
        t.call("olive", "create", { id: "trayvq", components: { label: "tray", mesh: box([0.4, 0.1, 0.4]), grabbable: { who: "basic" }, transform: T([0.6, 0, -0.6]) } });
        t.call("olive", "create", { id: "cupvq", components: { label: "cup", mesh: box([0.1, 0.1, 0.1]), grabbable: { who: "basic" }, transform: T([0.6, 0.1, -0.6]) } });
        t.call("olive", "create", { id: "doorvq", components: { label: "door", mesh: box([1, 2, 0.2]), transform: T([0, 0, 1.2]), reactions: { knock: { kind: "set", component: "description", value: "knocked" } } } });
        t.call("ann", "move", { to: [-2.3, 0, -0.4] }); t.advance(2000); t.call("ann", "use", { id: "platvq", action: "sit", args: { socket: "port" } });
        set(t, "olive", "reactions", { go: { kind: "set", component: "transform", value: T([-2, 0, -4]) }, grow: { kind: "set", component: "mesh", value: box([1.2, 0.4, 1.2]) } }, "platvq");
        arrive(t);
        ask("grab", { id: "keyvq" }); ask("put", { id: "keyvq", to: "hookvq" }); ask("grab", { id: "keyvq" }); ask("put", { id: "keyvq", pos: [0.5, 0.9, 0.5] });
        ask("grab", { id: "bellvq" }); ask("put", { id: "bellvq", pos: [0.3, 0, -0.2] });
        ask("grab", { id: "trayvq" }); ask("put", { id: "trayvq", pos: [0.6, 0, -0.4] });
        ask("use", { id: "doorvq", action: "knock" }); t.call("olive", "set", { id: "doorvq", component: "description", value: "painted" }); ask("undo", {});
        ask("use", { id: "platvq", action: "go", dry: true }); ask("use", { id: "platvq", action: "grow", dry: true });
        ask("move", { to: [-1.7, 0, -0.4] }); t.advance(2000); ask("use", { id: "platvq", action: "sit", args: { socket: "starboard" } });
        t.call("olive", "set", { id: "platvq", component: "transform", value: T([-2, 0, -2]) }); ask("inbox", {});
        ask("move", { to: [0, 0, 0], teleport: true }); ask("grab", { id: "keyvq" }); ask("leave", {}); });
      for (const m of mism) console.log(`IN16 twins differ: ${m}`);
      for (const m of audit.slice(0, 20)) console.log(`IN16 the table's audit: ${m}`);
      console.log(`IN16 hidden things named by what the replies say: ${JSON.stringify(named)}; strings read by the table in odd: ${IN16_STATS.audited}; ids where the table reads a thing: ${[...IN16_STATS.at].sort().join(" ")}; rested ${rested}, landing ${landing}, here ${here}, key seen ${keySeen}, foreign ${foreign}, fallen ${fallen}`);
      const okVerbs = [...new Set(recs.filter((r) => r.code === "ok").map((r) => r.verb))].sort();
      const codes: Record<string, string[]> = {}; for (const r of recs) (codes[r.verb] ??= []).includes(r.code) || codes[r.verb].push(r.code);
      console.log(`IN16 ${recs.length} requests ×3 worlds, ${recs.filter((r) => r.past).length} past argument checks; ok from: ${okVerbs.join(" ")}`);
      for (const [vb, cs] of Object.entries(codes)) if (!okVerbs.includes(vb)) console.log(`IN16   never ok: ${vb} (${cs.join(", ")})`);
      return { calls: recs.length, past: recs.filter((r) => r.past).length, okVerbs, verbs: Object.keys(codes).length, all: VS.length, codes, landing, here, keySeen, foreign, fallen, rested, named, audit, mism }; },
    // undoing a use that moved the thing is decided from the act alone (undo.js): rights, whatever now sits where it was;
    // a put where only a hidden socket is doesn't snap into it: vic still perceives his key (a snap's note can't say so)
    good: (o) => o.here === 1 && o.keySeen === true && o.foreign === "foreign-engine" && o.fallen === "spawn" && o.landing === "rights" && o.calls > 1000
      && o.verbs === o.all - 2 && o.past > 1000 && IN16_OK.every((x) => o.okVerbs.includes(x))
      && Object.entries(o.codes).every(([vb, cs]: any) => IN16_OK.includes(vb) || cs.includes("rights")) && o.mism.length === 0 && o.audit.length === 0 && o.rested === 1 && Object.values(o.named).every((x: any) => x >= 5) },   // ≥ 5 since 12-16: a reader's own refused acts no longer come back in history, and their words were a share of what the smallest scenarios (handler, foreign) carry
  { id: "IN17", what: "the round-6 collisions IN16's generated twins don't reach (its word collisions, one line each until round 12, are IN16's now): wait's rests when a builder throws hidden things (none told, and the cap of 8 counts only what they perceive); and a reset that skips a visible locked thing answers one line, naming nothing it skipped and saying nothing of a lock, whether its other target is hidden and locked, hidden with no home, or deleted; one that sends a visible cup home tells nothing of the locked thing it skipped", run() {
      const T = (pos: number[]) => ({ pos, q: [0, 0, 0, 1], scale: [1, 1, 1] }), box = (size: number[]) => ({ shape: "box", size });
      const HID = { hidden: true, collider: { enabled: false } };
      const norm = (s: any, r: any) => JSON.stringify(r).replaceAll(s.name, "W").replace(/"(ts|head|secondsAgo|seq|act|cause|salt)":("[^"]*"|-?[\d.e+-]+)/g, '"$1":#');
      // rests: vic's key comes to rest, then a builder throws eight hidden balls; vic waits
      const rests = (hidden: boolean) => { const s = session(); cast(s); set(s, "olive", "physics-engine", { engine: "eidosim@1.0.0" });
        s.call("olive", "create", { id: "key", components: { label: "key", mesh: box([0.1, 0.1, 0.1]), grabbable: { who: "basic" }, physics: { kind: "dynamic" }, transform: T([0.5, 0, 0]) } });
        for (let i = 0; i < 8; i++) if (hidden) s.call("olive", "create", { id: `ball${i}`, components: { label: "zz", mesh: box([0.2, 0.2, 0.2]), grabbable: { who: "builder" }, physics: { kind: "dynamic" }, hidden: true, transform: T([5 + 0.4 * Math.cos(i), 0, 5 + 0.4 * Math.sin(i)]) } });
        else s.call("olive", "set", { id: "@world", component: "label", value: "pad" });
        s.call("bob", "move", { to: [5, 0, 5] }); s.call("vic", "move", { to: [0, 0, 0] }); s.advance(2000);
        s.call("vic", "grab", { id: "key" }); s.call("vic", "throw", { id: "key", v: [0, 1, 1] }); s.advance(4000); s.call("olive", "look", {});
        const thrown = [];
        for (let i = 0; i < 8; i++) { if (hidden) { thrown.push(ok(s.call("bob", "grab", { id: `ball${i}` })) && ok(s.call("bob", "throw", { id: `ball${i}`, v: [0, 2, 2] }))); s.advance(4000); s.call("olive", "look", {}); }
          else { s.call("olive", "set", { id: "@world", component: "label", value: "pad" }); s.call("olive", "set", { id: "@world", component: "label", value: "pad" }); s.advance(4000); s.call("olive", "look", {}); } }
        const r = s.call("vic", "wait", {});
        return { thrown, wait: JSON.stringify({ inFlight: r.inFlight, cameToRest: (r.cameToRest ?? []).map(({ secondsAgo: _s, ...x }: any) => x), unsettled: r.unsettled }) }; };
      // a reset: its targets a visible thing locked, and a hidden ball that is locked, has no home, or was deleted since
      const reset = (how: string) => { const s = session(); cast(s);
        s.call("olive", "create", { id: "crate", components: { label: "crate", mesh: box([0.4, 0.4, 0.4]), transform: T([1, 0, 1]), home: { pos: [1, 0, 0] } } }); set(s, "olive", "lock", true, "crate");
        s.call("olive", "create", { id: "ball", components: { ...HID, label: "zz", mesh: box([0.3, 0.3, 0.3]), transform: T([7, 0, 7]), ...(how === "homeless" ? {} : { home: { pos: [6, 0, 6] } }) } });
        s.call("olive", "create", { id: "lever", components: { label: "lever", mesh: box([0.3, 0.3, 0.3]), transform: T([2, 0, -2]), reactions: { pull: { kind: "reset", targets: ["crate", "ball"] } } } });
        if (how === "locked") set(s, "olive", "lock", true, "ball"); else if (how === "deleted") s.call("olive", "delete", { id: "ball" }); else set(s, "olive", "label", "zz", "ball");
        s.call("vic", "move", { to: [0, 0, 0] }); s.advance(2000); return norm(s, s.call("vic", "use", { id: "lever", action: "pull" })); };
      // and one that does send a visible cup home: what it skipped, and why (a lock), isn't told
      const partial = () => { const s = session(); cast(s);
        s.call("olive", "create", { id: "crate", components: { label: "crate", mesh: box([0.4, 0.4, 0.4]), transform: T([1, 0, 1]), home: { pos: [1, 0, 0] } } }); set(s, "olive", "lock", true, "crate");
        s.call("olive", "create", { id: "cup", components: { label: "cup", mesh: box([0.2, 0.2, 0.2]), transform: T([-1, 0, 1]), home: { pos: [-1, 0, 0] } } });
        s.call("olive", "create", { id: "lever", components: { label: "lever", mesh: box([0.3, 0.3, 0.3]), transform: T([2, 0, -2]), reactions: { pull: { kind: "reset", targets: ["crate", "cup"] } } } });
        s.call("vic", "move", { to: [0, 0, 0] }); s.advance(2000); const r = s.call("vic", "use", { id: "lever", action: "pull" }); return { ok: r.ok === true, notes: JSON.stringify(r.notes ?? []) }; };
      const out = { rests: [rests(true), rests(false)], reset: ["locked", "homeless", "deleted"].map(reset), partial: partial() };
      if (out.rests[0].wait !== out.rests[1].wait) console.log(`IN17 rests differ (thrown ${out.rests[0].thrown})\n      hidden ${out.rests[0].wait.slice(0, 300)}\n      absent ${out.rests[1].wait.slice(0, 300)}`);
      for (const r of out.reset) console.log(`IN17 reset: ${r.slice(0, 260)}`);
      console.log(`IN17 partial reset: ${JSON.stringify(out.partial).slice(0, 300)}`);
      return out; },
    good: (o) => o.rests[0].thrown.length === 8 && o.rests[0].thrown.every(Boolean) && o.rests[0].wait === o.rests[1].wait && /"id":"key"/.test(o.rests[0].wait)
      && o.reset.every((x: string) => x === o.reset[0]) && /can't run right now/.test(o.reset[0]) && !/crate|ball|lock/.test(JSON.parse(o.reset[0]).refused?.reason ?? "x") && o.partial.ok && !/crate|lock|skipped/.test(o.partial.notes) },
  // B1 (recut B, house: "new code would check permissions rather than role names, with owner-only powers going through one
  // function"): no source outside roles.js compares a `role` variable to a built-in name. roleOf(...) === "owner" isn't matched.
  { id: "IN18", what: "an edit lock and who set it are inspection: to a reader without inspect, grab and punt on a locked thing, put into a locked host's socket, and put of a thing locked while held answer the one line a handler that can't run answers (refuse.js cantRun), with no lock field and no one named; a builder is told it is locked and by whom", run(s) { cast(s);
      const T = (pos: number[]) => ({ pos, q: [0, 0, 0, 1], scale: [1, 1, 1] }), box = (size: number[]) => ({ shape: "box", size });
      s.call("bob", "create", { id: "box", components: { label: "box", mesh: box([0.2, 0.2, 0.2]), grabbable: { who: "basic" }, physics: { kind: "dynamic", who: "basic" }, transform: T([0.5, 0, 0]) } });
      s.call("bob", "create", { id: "rack", components: { label: "rack", mesh: box([0.4, 0.8, 0.2]), transform: T([-0.5, 0, 0]) } });
      s.call("bob", "create", { id: "slot", components: { parent: { to: "rack" }, transform: { pos: [0, 0.9, 0] }, socket: { name: "chest", accepts: ["key"], radius: 0.3 } } });
      s.call("bob", "create", { id: "key", components: { label: "key", mesh: box([0.1, 0.1, 0.1]), grabbable: { who: "basic", fits: ["key"] }, transform: T([0, 0, 0.4]) } });
      set(s, "olive", "physics-engine", { engine: "eidosim@1.0.0" }); for (const id of ["box", "rack"]) set(s, "bob", "lock", true, id);
      const asks = (who: string) => { s.call(who, "move", { to: [0, 0, 0] }); s.advance(2000);
        const g = s.call(who, "grab", { id: "box" })?.refused, p = s.call(who, "punt", { id: "box", power: 1 })?.refused;
        s.call(who, "grab", { id: "key" }); const q = s.call(who, "put", { id: "key", to: "rack" })?.refused;
        // locked while held: the put's own write meets the lock (gate.js lockCheck)
        set(s, "bob", "lock", true, "key"); const h = s.call(who, "put", { id: "key", pos: [0, 0, 0.4] })?.refused; s.call("bob", "delete", { id: "key", component: "lock" }); s.call(who, "put", { id: "key", pos: [0, 0, 0.4] });
        return [g, p, q, h]; };
      const vic = asks("vic"), bea = asks("bea");
      const said = (r: any) => [r?.code ?? "ok", r?.reason ?? "", "lock" in (r ?? {}), /bob/.test(JSON.stringify(r ?? null))];
      // in words too: a host with one socket taken and one locked, and a drop past the locked one (manipulate.js socketTaken)
      s.call("bob", "create", { id: "rack2", components: { label: "rack2", mesh: box([0.4, 0.8, 0.2]), transform: T([-0.5, 0, 1.5]) } });
      for (const [id, name, x] of [["s1", "left", 0], ["s2", "right", 0.1]]) s.call("bob", "create", { id, components: { parent: { to: "rack2" }, transform: { pos: [x, 0.9, 0] }, socket: { name, accepts: ["key"], radius: 0.3 } } });
      s.call("bob", "create", { id: "plug", components: { parent: { to: "s1" }, label: "plug", mesh: box([0.05, 0.05, 0.05]), transform: { pos: [0, 0, 0] } } });
      s.call("bob", "create", { id: "key2", components: { label: "key2", mesh: box([0.1, 0.1, 0.1]), grabbable: { who: "basic", fits: ["key"] }, transform: T([0, 0, 1.9]) } });
      set(s, "bob", "lock", true, "s2");
      const words = (who: string) => { s.call(who, "move", { to: [0, 0, 1.5] }); s.advance(2000); s.call(who, "grab", { id: "key2" });
        const q = s.call(who, "put", { id: "key2", to: "rack2" }), d = s.call(who, "drop", { id: "key2", pos: [-0.4, 0.9, 1.5] });
        s.call(who, "grab", { id: "key2" }); s.call(who, "put", { id: "key2", pos: [0, 0, 1.9] });
        return [q?.refused?.code ?? "ok", q?.refused?.reason ?? "", d?.ok ?? d, (d?.notes ?? []).filter((n: any) => n.passedOver?.to === "s2").map((n: any) => n.why)]; };
      return { vic: vic.map(said), bea: bea.map(said), vicWords: words("vic"), beaWords: words("bea") }; },
    good: (o) => o.vic.every((x: any, i: number) => x[0] === "rights" && x[1] === `${["box's 'grab'", "box's 'punt'", "rack's 'put'", "key's 'put'"][i]} can't run right now` && !x[2] && !x[3])
      && o.bea.every((x: any) => x[0] === "locked" && x[2] && x[3])
      && o.vicWords[0] === "occupied" && /right: that socket can't take it right now/.test(o.vicWords[1]) && !/lock/.test(o.vicWords[1]) && o.vicWords[2] === true && JSON.stringify(o.vicWords[3]) === JSON.stringify(["that socket can't take it right now"])
      && o.beaWords[0] === "occupied" && /right: s2 is locked/.test(o.beaWords[1]) && JSON.stringify(o.beaWords[3]) === JSON.stringify(["s2 is locked"]) },
  { id: "IN19", what: "the authority's own record holds what is true, not what a reader was told: a basic holder's leave whose drop meets a lock answers the one line, and the return-held act it writes says locked; the live log sends the holder that act only as a commitment, and their history doesn't list it", run(s) { cast(s);
      set(s, "olive", "physics-engine", { engine: "eidosim@1.0.0" });
      s.call("bob", "create", { id: "key", components: { label: "key", mesh: { shape: "box", size: [0.1, 0.1, 0.1] }, grabbable: { who: "basic" }, transform: { pos: [0, 0, 0.4], q: [0, 0, 0, 1], scale: [1, 1, 1] } } });
      s.call("vic", "move", { to: [0, 0, 0] }); s.advance(2000); const g = s.call("vic", "grab", { id: "key" }); set(s, "bob", "lock", true, "key");
      const l = s.call("vic", "leave", {}), rh = [...s.w().entries].reverse().find((e: any) => e?.verb === "return-held");
      // what the live log sends the holder (server/sight.ts prepare: perceive.js entryFor), and their history (others' acts are inspection)
      const st = s.w().state(), base = P.baseKinds(st), kind = (id: string) => P.kindFor({ all: false, actor: "vic" }, base, id);
      const told = rh ? P.entryFor(rh, { all: false, actor: "vic" }, kind, kind, st) : null;
      const hist = JSON.stringify(s.call("vic", "history", { limit: 200 }));
      return { g: g?.ok ?? g, dropped: l?.dropped?.[0]?.refused ?? null, rec: rh?.body ?? null, told, hist: [/return-held/.test(hist), /locked/.test(hist)] }; },
    good: (o) => o.g === true && o.dropped === "key's 'drop' can't run right now" && o.rec?.why === "locked" && o.rec?.holder === "vic"
      && !!o.told && Object.keys(o.told.body ?? {}).join() === "commitment" && !/locked/.test(JSON.stringify(o.told)) && o.hist.join() === "false,false" },
  { id: "IN22", what: "inspect reads as build wherever a can stores none (PROTOCOL §7, roles.js PARENT): the built-in sets don't list it, yet a builder's and a moderator's role reads it on and basic's off (what the role panels show); a moderator may give it to a basic holder, who then inspects; a world that stores builder.can.inspect: false takes it from its builders (they inspect nothing and change nothing, not the ground, the sky, a script, a blast or a dry run, though they still hold build), and the moderator keeps it", run(s) { room(s);
      const wc = () => Object.fromEntries(Object.entries(s.w().state().entities["@world"]?.c ?? {}));
      const sets = { builder: R.BUILTIN.builder.can.inspect, moderator: R.BUILTIN.moderator.can.inspect };
      const panel = Object.fromEntries(R.rolesOf(wc()).map((r: any) => [r.id, r.can.inspect]));
      const give = show(set(s, "mo", "roles:ann", { role: "basic", can: { inspect: true } }));
      const ann = { i: P.inspects(eff(s, "ann")), build: eff(s, "ann")?.can?.build, trap: show(s.call("ann", "inspect", { id: "trap" })) };
      const before = show(s.call("bob", "inspect", { id: "trap" }));
      const off = show(set(s, "olive", "role-defs", { builder: { can: { inspect: false, editWorld: true } } }));
      const bob = eff(s, "bob");
      // you can't change what you can't read: every other verb that changes the world refuses him too, before it reads anything
      const blind = ([["sculpt", { brush: "raise", path: [[0, 0]], radius: 1, strength: 0.5 }], ["sky", { hours: 10 }], ["weather", { weather: "rain" }], ["upload", { text: "export default () => {}" }],
        ["force", { at: [0, 0, 0] }], ["scripts", { id: "door", script: "nope", test: { on: "use" } }]] as [string, any][]).map(([v, a]) => `${v} ${code(s.call("bob", v, a))}`);
      return { sets, panel, give, ann, before, off, blind, bobI: P.inspects(bob), bobBuild: bob?.can?.build, bobPerm: bob?.permissions?.includes("inspect"),
        after: code(s.call("bob", "inspect", { id: "trap" })), bobLook: ids(s.call("bob", "look", {})).includes("trap"), moI: P.inspects(eff(s, "mo")),
        panelAfter: Object.fromEntries(R.rolesOf(wc()).map((r: any) => [r.id, r.can.inspect])) }; },
    good: (o) => o.sets.builder === false && o.sets.moderator === false && o.panel.builder === true && o.panel.moderator === true && o.panel.basic === false && o.panel.owner === true
      && o.give === "ok" && o.ann.i === true && o.ann.build === false && o.ann.trap === "ok" && o.before === "ok"
      && o.off === "ok" && o.bobI === false && o.bobBuild === true && o.bobPerm === false && o.after === "not-found" && o.bobLook === false && o.moI === true && o.blind.every((x: string) => x.endsWith(" rights"))
      && o.panelAfter.builder === false && o.panelAfter.moderator === true },
  { id: "IN23", what: "inspect is the one rule for pausing too (perceive.js inspects reads only the resolved inspect): a moderator whose world stores moderator.can.inspect: false is refused a pause of a builder's script, and a warden holding pauseScripts with no inspect inspects nothing and is refused the same pause; the script runs on", run(s) { cast(s);
      s.call("bob", "create", { id: "b", model: "crate", place: { at: [0, 0] } });
      const up = s.call("bob", "upload", { text: "export default (world, e) => { world.set('self', 'label', 'x'); }" });
      set(s, "bob", "script:a", { src: up.src, scope: { ids: "self", comps: ["label"] }, on: ["use"] }, "b");
      set(s, "olive", "role-defs", { moderator: { can: { inspect: false } }, warden: { name: "Warden", rank: 150, can: { pauseScripts: true } } }); role(s, "wa", { role: "warden" });
      const pause = (who: string) => code(s.call(who, "set", { id: "b", component: "script:a", value: { ...s.w().state().entities.b.c["script:a"], paused: true } }));
      const mo = eff(s, "mo"), wa = eff(s, "wa");
      return { moPause: mo?.can?.pauseScripts, moI: P.inspects(mo), mo: pause("mo"), waPause: wa?.can?.pauseScripts, waI: P.inspects(wa), wa: pause("wa"),
        paused: s.w().state().entities.b.c["script:a"]?.paused === true }; },
    good: (o) => o.moPause === true && o.moI === false && o.mo === "rights" && o.waPause === true && o.waI === false && o.wa === "rights" && o.paused === false },
  { id: "B1", what: "(recut B1) no `role` variable compared to a built-in role name outside shared/protocol/roles.js, in shared/ server/ client/ mcpl/ (a roleOf(...) === \"owner\" call isn't checked)", run() {
      const hits: string[] = []; const RX = /\brole\s*[!=]==?\s*["'](owner|builder|moderator|basic|member|visitor|none)["']|["'](owner|builder|moderator|basic|member|visitor)["']\s*[!=]==?\s*[\w.?]*role\b|\[[^\]]*["'](builder|owner)["'][^\]]*\]\.includes\([\w.?]*role\)/;
      const walk = (d: string) => { for (const e of fs.readdirSync(TREE + d, { withFileTypes: true })) { const rel = d + "/" + e.name;
        if (e.isDirectory()) { if (!["node_modules", "vendor", "dist"].includes(e.name)) walk(rel); continue; }
        if (!/\.(js|ts)$/.test(e.name) || /-test\.ts$|\.test\.ts$/.test(e.name) || rel === "shared/protocol/roles.js") continue;
        fs.readFileSync(TREE + rel, "utf8").split("\n").forEach((l, i) => { if (RX.test(l) && !/^\s*(\/\/|\*)/.test(l)) hits.push(`${rel}:${i + 1}`); }); } };
      for (const d of ["shared", "server", "client", "mcpl"]) walk(d);
      return hits; },
    good: (o) => o.length === 0 },

  // ---------------- K: kept (what held before roles, unchanged) ----------------
  { id: "K1", what: "kept: a builder changes anyone's thing; the basic role changes nothing; only an owner sets the sky or roles", run(s) {
      s.call("olive", "create-world", { title: s.name }); role(s, "bob", { role: "builder" }); role(s, "vic", { role: "basic" });
      s.call("olive", "create", { id: "crate", model: "crate", place: { at: [0, 0] } });
      return { bob: show(set(s, "bob", "label", "b", "crate")), vic: code(set(s, "vic", "label", "v", "crate")), bobSky: code(s.call("bob", "sky", { hours: 3 })),
        bobRole: code(role({ call: (_o: string, t: string, a: any) => s.call("bob", t, a) }, "vic", { role: "builder" })) }; },
    good: (o) => o.bob === "ok" && o.vic === "rights" && o.bobSky === "rights" && o.bobRole === "rights" },
  { id: "K2", what: "kept: default-role owner is refused (H5)", run(s) {
      s.call("olive", "create-world", { title: s.name });
      return { own: code(set(s, "olive", "default-role", { role: "owner" })) }; },
    good: (o) => o.own === "shape" },

  // ---------------- R: S1 ranks, definitions, the effective set ----------------
  { id: "R1", what: "role-defs: an unknown permission is refused with did-you-mean (biuld → build)", run(s) { cast(s);
      const r = set(s, "olive", "role-defs", { crew: { name: "Crew", rank: 150, can: { biuld: true } } }); return { c: code(r), dym: r.refused?.didYouMean }; },
    good: (o) => o.c === "schema" && o.dym?.[0] === "build" },
  { id: "R2", what: "role-defs: editOthers without build is refused, naming the missing permission", run(s) { cast(s);
      const r = set(s, "olive", "role-defs", { crew: { name: "Crew", rank: 150, can: { editOthers: true } } }); return { c: code(r), why: r.refused?.reason }; },
    good: (o) => o.c === "needs" && /editOthers needs build/.test(o.why) },
  { id: "R3", what: "role-defs: two roles at one rank are refused; so is a custom role at builder's 100", run(s) { cast(s);
      return { two: code(set(s, "olive", "role-defs", { crew: { name: "Crew", rank: 150 }, deck: { name: "Deck", rank: 150 } })), at100: code(set(s, "olive", "role-defs", { crew: { name: "Crew", rank: 100 } })) }; },
    good: (o) => o.two === "rank" && o.at100 === "rank" },
  { id: "R4", what: "role-defs: an owner key, rank 255, and a built-in's rank change are refused", run(s) { cast(s);
      const own = set(s, "olive", "role-defs", { owner: { name: "Boss", rank: 255 } });
      return { own: code(own), ownWhy: own?.refused?.reason, r255: code(set(s, "olive", "role-defs", { crew: { name: "Crew", rank: 255 } })),
        bld: code(set(s, "olive", "role-defs", { builder: { rank: 120 } })) }; },
    good: (o) => o.own === "shape" && /can't define owner/.test(o.ownWhy ?? "") && o.r255 === "rank" && o.bld === "rank" },
  { id: "R5", what: "a crew holder stands at 150 with crew's permissions; a moderator at 200; the basic role at 0 with nothing", run(s) { cast(s, { crew: true });
      const e = (x: string) => { const v = eff(s, x); return v && { role: v.role, rank: v.rank, sw: v.permissions }; };
      return { cy: e("cy"), mo: e("mo"), vic: e("vic") }; },
    good: (o) => o.cy?.rank === 150 && o.cy.sw.includes("editWorld") && !o.cy.sw.includes("mute") && o.mo?.rank === 200 && ["mute", "kick", "ban", "grantRoles", "pauseScripts"].every((k) => o.mo.sw.includes(k))
      && o.vic?.rank === 0 && o.vic.role === "basic" && o.vic.sw.length === 0 },
  { id: "R6", what: "default-role may name a custom role (crew) but never owner; guests stay at or below it", run(s) { cast(s, { crew: true });
      return { crew: show(set(s, "olive", "default-role", { role: "crew" })), own: code(set(s, "olive", "default-role", { role: "owner" })),
        up: code(set(s, "olive", "default-role", { role: "builder", guests: "moderator" })), ok: show(set(s, "olive", "default-role", { role: "moderator", guests: "builder" })),
        guest: eff(s, "guest-1")?.role, stranger: eff(s, "zed")?.role }; },
    good: (o) => o.crew === "ok" && o.own === "shape" && o.up === "shape" && o.ok === "ok" && o.guest === "builder" && o.stranger === "moderator" },
  { id: "R10", what: "a role named visitor is refused naming basic, its name now (R 10-27: no alias), for a person, the default and guests", run(s) { cast(s);
      const why = (r: any) => `${r?.refused?.code}: ${r?.refused?.reason} | ${r?.refused?.fix}`;
      return { one: why(role(s, "vic", { role: "visitor" })), def: why(set(s, "olive", "default-role", { role: "visitor" })),
        guests: why(set(s, "olive", "default-role", { role: "builder", guests: "visitor" })) }; },
    good: (o) => [o.one, o.def, o.guests].every((t) => /^shape: /.test(t) && /'visitor' is called basic now/.test(t)) },
  { id: "R11", what: "a non-owner role whose name reads as owner is shown with its id (any case, Cyrillic О, an emoji, small caps); Co-owner isn't; the write and a fork's copy of it both land", run(s) { cast(s);
      const put = set(s, "olive", "role-defs", { builder: { name: "owner" }, crew: { name: "Оwner", rank: 150 }, deck: { name: "Owner 👑", rank: 160 }, mate: { name: "ᴏᴡɴᴇʀ", rank: 170 }, co: { name: "Co-owner", rank: 180 } });
      const f = session(); f.call("olive", "create-world", { title: f.name });
      const fork = D.forkCopy(f.w(), "olive", { requests: [{ verb: "set", args: { id: "@world", component: "role-defs", value: { crew: { name: "Owner", rank: 150 } } } }] });
      return { put: show(put), fork: show(fork), names: ["owner", "builder", "crew", "deck", "mate", "co"].map((id) => RL.roleDef(s.w().state().entities["@world"].c, id)?.name) }; },
    good: (o) => o.put === "ok" && o.fork === "ok" && o.names.join("|") === "Owner|owner (builder)|Оwner (crew)|Owner 👑 (deck)|ᴏᴡɴᴇʀ (mate)|Co-owner" },
  { id: "R7", what: "per-person can: exceptions both ways, refused with did-you-mean, and checked for dependencies at write", run(s) { cast(s);
      const up = role(s, "vic", { role: "basic", can: { fly: true } }), down = role(s, "mo", { role: "moderator", can: { ban: false } });
      const typo = role(s, "ann", { role: "basic", can: { flie: true } }), dep = role(s, "ann", { role: "basic", can: { editOthers: true } });
      return { up: show(up), vic: eff(s, "vic")?.permissions, down: show(down), mo: eff(s, "mo")?.permissions, typo: code(typo), dym: typo.refused?.didYouMean, dep: code(dep) }; },
    good: (o) => o.up === "ok" && o.vic?.includes("fly") && o.down === "ok" && !o.mo?.includes("ban") && o.mo?.includes("kick") && o.typo === "schema" && o.dym?.[0] === "fly" && o.dep === "needs" },
  { id: "R8", what: "a custom role somebody holds can't be deleted (refused with the count); moving them off and deleting it in one batch lands", run(s) { cast(s, { crew: true });
      const del = set(s, "olive", "role-defs", {});
      const mv = s.call("olive", "batch", { requests: [{ verb: "set", args: { id: "@world", component: "roles:cy", value: { role: "builder" } } }, { verb: "set", args: { id: "@world", component: "role-defs", value: {} } }] });
      return { del: code(del), why: del.refused?.reason, mv: show(mv), cy: eff(s, "cy")?.role }; },
    good: (o) => o.del === "held" && /1 participant holds crew/.test(o.why) && o.mv === "ok" && o.cy === "builder" },
  { id: "R9", what: "role-defs edits a built-in's permissions: builders lose editOthers world-wide; renaming keeps the rank", run(s) { cast(s);
      s.call("olive", "create", { id: "crate", model: "crate", place: { at: [0, 0] } });
      const r = set(s, "olive", "role-defs", { builder: { name: "Maker", can: { editOthers: false } } });
      return { r: show(r), bob: code(set(s, "bob", "label", "x", "crate")), rank: eff(s, "bob")?.rank, name: eff(s, "bob")?.name, sw: eff(s, "bob")?.permissions }; },
    good: (o) => o.r === "ok" && o.bob === "rights" && o.rank === 100 && o.name === "Maker" && o.sw?.join() === "build,inspect,scripts" },   // the keys it left out keep builder's values, and inspect reads as build (§7 "Permissions")
  { id: "K3", what: "kept: role-defs is owner-only (a moderator can't define roles)", run(s) { cast(s);
      return { mo: code(set(s, "mo", "role-defs", { crew: { name: "Crew", rank: 150 } })) }; },
    good: (o) => o.mo === "rights" },

  // ---------------- S: S2 writes go through permissions ----------------
  { id: "S1", what: "editOthers: a builder without it changes their own crate and is refused on someone else's (needs editOthers)", run(s) { cast(s);
      role(s, "bob", { role: "builder", can: { editOthers: false } });
      s.call("bob", "create", { id: "mine", model: "crate", place: { at: [0, 0] } }); s.call("bea", "create", { id: "hers", model: "crate", place: { at: [2, 0] } });
      const a = set(s, "bob", "label", "b", "mine"), b = set(s, "bob", "label", "b", "hers");
      return { mine: show(a), hers: code(b), needs: b.refused?.needs }; },
    good: (o) => o.mine === "ok" && o.hers === "rights" && o.needs === "editOthers" },
  { id: "S2", what: "editWorld: a crew holder sets sky and about, but not roles:*, access or physics-engine (the owner may)", run(s) { cast(s, { crew: true });
      return { sky: show(s.call("cy", "sky", { hours: 9 })), about: show(set(s, "cy", "about", { name: "x", text: "y" })), roles: code(set(s, "cy", "roles:vic", { role: "builder" })),
        access: code(set(s, "cy", "access", { join: "anyone" })), sim: code(set(s, "cy", "physics-engine", { engine: "eidosim@1.0.0" })), simOwner: show(set(s, "olive", "physics-engine", { engine: "eidosim@1.0.0" })), bob: code(s.call("bob", "sky", { hours: 3 })) }; },
    good: (o) => o.sky === "ok" && o.about === "ok" && o.roles === "rights" && o.access === "rights" && o.sim === "rights" && o.simOwner === "ok" && o.bob === "rights" },
  { id: "S3", what: "scripts: can.scripts false refuses a builder's upload and install", run(s) { cast(s);
      role(s, "bob", { role: "builder", can: { scripts: false } });
      s.call("bob", "create", { id: "box", model: "crate", place: { at: [0, 0] } });
      const up = s.call("bob", "upload", { text: "export default (world) => {}" });
      const ins = set(s, "bob", "script:a", { src: "sha256:" + "0".repeat(64), scope: { ids: "self", comps: ["label"] }, on: ["use"] }, "box");
      return { up: code(up), ins: code(ins), needs: ins.refused?.needs }; },
    good: (o) => o.up === "rights" && o.ins === "rights" && o.needs === "scripts" },
  { id: "S4", what: "who fields name custom roles: grabbable.who crew admits a crew holder and refuses the basic role; a who that names no role is refused", run(s) { cast(s, { crew: true });
      s.call("olive", "create", { id: "key", model: "book", components: { grabbable: { who: "crew" } }, place: { at: [0, 0] } });
      s.call("cy", "move", { to: [0, 0, 0.5] }); s.call("vic", "move", { to: [0.3, 0, 0.5] });
      const v = s.call("vic", "grab", { id: "key" }), c = s.call("cy", "grab", { id: "key" });
      const bad = s.call("olive", "create", { id: "k2", model: "book", components: { grabbable: { who: "crewe" } }, place: { at: [3, 0] } });
      return { vic: code(v), cy: show(c), bad: code(bad) }; },
    good: (o) => o.vic === "rights" && o.cy === "ok" && o.bad === "shape" },
  { id: "S5", what: "undo goes along rank: a builder can't undo a moderator's act; a moderator can undo a builder's", run(s) { cast(s);
      const a = s.call("mo", "create", { id: "m1", model: "crate", place: { at: [0, 0] } }); const b = s.call("bob", "create", { id: "b1", model: "crate", place: { at: [3, 0] } });
      return { bob: code(s.call("bob", "undo", { act: a.act ?? a.seq })), mo: show(s.call("mo", "undo", { act: b.act ?? b.seq })) }; },
    good: (o) => o.bob === "rank" && o.mo === "ok" },
  { id: "S6", what: "generate is checked: a builder can't add to the world's assets; with can.generate they can; default-role can.generate opens it to strangers, not guests", run(s) { cast(s);
      const pal = (who: string, k: string) => set(s, who, `assets:${k}`, { name: k, path: `store/${k}.glb` });
      const b0 = pal("bob", "a"); role(s, "bob", { role: "builder", can: { generate: true } }); const b1 = pal("bob", "b");
      set(s, "olive", "default-role", { role: "builder", can: { generate: true }, guests: "builder" });
      return { b0: code(b0), b1: show(b1), zed: show(pal("zed", "c")), guest: code(pal("guest-2", "d")) }; },
    good: (o) => o.b0 === "rights" && o.b1 === "ok" && o.zed === "ok" && o.guest === "rights" },
  { id: "S7", what: "a lock: acting through it needs the rights to lift it; bob's own cup on bea's locked table moves throughLock only while bob holds editOthers", run(s) { cast(s);
      s.call("bea", "create", { id: "table", model: "table", place: { at: [0, 0] } }); set(s, "bea", "lock", true, "table");
      s.call("bob", "create", { id: "cup", model: "book", place: { on: "table" } });
      const a = s.call("bob", "place", { id: "cup", on: "table", offset: [0.2, 0], throughLock: true });
      role(s, "bob", { role: "builder", can: { editOthers: false } });
      const b = s.call("bob", "place", { id: "cup", on: "table", offset: [-0.2, 0], throughLock: true });
      return { a: show(a), b: code(b), parent: s.w().state().entities.cup?.c.parent?.to }; },
    good: (o) => o.parent === "table" && o.a === "ok" && o.b === "locked" },

  // ---------------- B2 (recut B, R 10-20; house 21:59Z): a lock is true, its strength its setter's rank NOW ----------------
  { id: "LK1", what: "(recut B2) an equal rank acts through a builder's lock (throughLock) and may lift it; without the flag it's refused 'locked'", run(s) { cast(s);
      s.call("bea", "create", { id: "t", model: "table", place: { at: [0, 0] } }); const lk = set(s, "bea", "lock", true, "t"); const stored = s.w().state().entities.t?.c.lock;
      const plain = code(s.call("bob", "place", { id: "t", at: [1, 0] }));
      const through = show(s.call("bob", "place", { id: "t", at: [1, 0], throughLock: true }));
      const lift = show(s.call("bob", "delete", { id: "t", component: "lock" }));
      return { lk: show(lk), stored, plain, through, lift }; },
    good: (o) => o.lk === "ok" && o.stored === true && o.plain === "locked" && o.through === "ok" && o.lift === "ok" },
  { id: "LK2", what: "(recut B2) a moderator's lock: a builder can't act through it or lift it, a moderator can; demote the setter and a builder can", run(s) { cast(s); role(s, "max", { role: "moderator" });
      s.call("mo", "create", { id: "t", model: "table", place: { at: [0, 0] } }); set(s, "mo", "lock", true, "t");
      const bobThrough = code(s.call("bob", "place", { id: "t", at: [1, 0], throughLock: true }));
      const bobLift = code(s.call("bob", "delete", { id: "t", component: "lock" }));
      const maxThrough = show(s.call("max", "place", { id: "t", at: [1, 0], throughLock: true }));
      role(s, "mo", { role: "builder" });
      const after = show(s.call("bob", "place", { id: "t", at: [2, 0], throughLock: true }));
      return { bobThrough, bobLift, maxThrough, after }; },
    good: (o) => o.bobThrough === "locked" && o.bobLift === "rank" && o.maxThrough === "ok" && o.after === "ok" },
  { id: "LK3", what: "(recut B2) re-setting a lock is lifting it: a builder can't re-set a moderator's lock to make it theirs (and weaker)", run(s) { cast(s);
      s.call("mo", "create", { id: "t", model: "table", place: { at: [0, 0] } }); set(s, "mo", "lock", true, "t");
      const reset = code(set(s, "bob", "lock", true, "t"));
      const still = code(s.call("bea", "place", { id: "t", at: [1, 0], throughLock: true }));
      return { reset, still }; },
    good: (o) => o.reset === "rank" && o.still === "locked" },
  { id: "LK4", what: "(recut B2) a lock has no level: {rank} (and false) is refused with a pointer, nothing written; inspect says its strength as a rank", run(s) { cast(s);
      s.call("mo", "create", { id: "t", model: "table", place: { at: [0, 0] } });
      const r = s.call("mo", "set", { id: "t", component: "lock", value: { rank: "owner" } }); const no = code(s.call("mo", "set", { id: "t", component: "lock", value: false })); const before = s.w().state().entities.t?.c.lock;
      set(s, "mo", "lock", true, "t"); const ins = s.call("bob", "inspect", { id: "t" });
      return { code: code(r), no, why: r?.refused?.reason ?? "", before, rank: ins?.lock?.rank }; },
    good: (o) => o.code === "shape" && o.no === "shape" && /no level/.test(o.why) && o.before === undefined && o.rank === 200 },
  { id: "LK5", what: "(recut B2) an owner's lock: a builder's refusal says owners only (rank 255); a moderator can neither lift it nor delete through it; what rides it is held at its strength; an owner edits through it", run(s) { cast(s);
      s.call("olive", "create", { id: "stage", model: "table", place: { at: [0, 0] } }); s.call("olive", "create", { id: "mic", model: "ball", place: { on: "stage" } });
      set(s, "olive", "lock", true, "stage");
      const b = s.call("bob", "place", { id: "stage", at: [1, 0], throughLock: true });
      const moLift = code(s.call("mo", "delete", { id: "stage", component: "lock" })), moDel = code(s.call("mo", "delete", { id: "stage", throughLock: true }));
      const rider = code(s.call("bob", "set", { id: "mic", component: "transform", value: { pos: [0, 1, 0] }, throughLock: true }));
      const own = ok(s.call("olive", "place", { id: "stage", at: [2, 0], throughLock: true }));   // …and its owner edits through it
      return { b: code(b), fix: b?.refused?.fix ?? "", rank: b?.refused?.rank, moLift, moDel, rider, own }; },
    good: (o) => o.b === "locked" && /owners only/.test(o.fix) && o.rank === 255 && o.moLift === "rank" && o.moDel === "locked" && o.rider === "locked" && o.own === true },
  { id: "LK6", what: "(recut B2) a setter demoted below their lock's strength may still lift it", run(s) { cast(s);
      s.call("mo", "create", { id: "t", model: "table", place: { at: [0, 0] } }); set(s, "mo", "lock", true, "t");
      role(s, "mo", { role: "builder" });
      return { lift: show(s.call("mo", "delete", { id: "t", component: "lock" })) }; },
    good: (o) => o.lift === "ok" },

  // ---------------- B3 (recut B; house 22:03Z "starter config, switched on"): world settings that reach the authority ----------------
  { id: "WS1", what: "(recut B3; R 10-28) an owner sets @world.body-default {move, touch} through the real set verb; it is stored, and it is what a body that never chose answers (gates-check W1–W5 for the order)", run(s) { cast(s);
      const r = set(s, "olive", "body-default", { move: false, touch: true });
      s.call("bob", "move", { to: [0, 0, 0] }); s.call("vic", "move", { to: [0.5, 0, 0] });
      const pose = s.call("bob", "body", { to: "vic", kind: "pose", spec: { head: [0, 0, 0, 1] } }), shove = s.call("bob", "body", { to: "vic", kind: "shove" });
      s.call("vic", "consent", { move: true }); const mine = s.call("bob", "body", { to: "vic", kind: "shove" });
      return { set: show(r), stored: s.w().state().entities["@world"].c["body-default"], pose: show(pose), shove: code(shove), mine: show(mine) }; },
    good: (o) => o.set === "ok" && JSON.stringify(o.stored) === '{"move":false,"touch":true}' && o.pose === "ok" && o.shove === "consent" && o.mine === "ok" },
  { id: "WS2", what: "(recut B3; R 10-28) body-default is {move?, touch?}, each true or false; the switch's words are refused; a builder (no editWorld) can't set it", run(s) { cast(s);
      return { word: code(set(s, "olive", "body-default", "refuse")), bad: code(set(s, "olive", "body-default", { move: "yes" })), bob: code(set(s, "bob", "body-default", { touch: true })) }; },
    good: (o) => o.word !== "ok" && o.word != null && o.bad !== "ok" && o.bad != null && o.bob === "rights" },
  { id: "WS3", what: "(recut B3) keep-owner absent = on: removing the last owner is refused 'last-owner'", run(s) { cast(s);
      return { c: code(role(s, "olive", { role: "builder" })) }; },
    good: (o) => o.c === "last-owner" },
  { id: "WS4", what: "(recut B3) keep-owner false: an owner may deliberately leave the world ownerless (main's behaviour); the operator can still mend it", run(s) { cast(s);
      const k = show(set(s, "olive", "keep-owner", false)); const r = show(role(s, "olive", { role: "builder" }));
      return { k, r, owners: Object.entries(s.w().state().entities["@world"].c).filter(([n, v]: any) => n.startsWith("roles:") && v?.role === "owner").length }; },
    good: (o) => o.k === "ok" && o.r === "ok" && o.owners === 0 },

  // ---------------- M: S3 moderation tools ----------------
  { id: "M1", what: "ban: a moderator bans someone with the basic role for 7 days, for 31 days, or until lifted (owner 11-03: no cap below owner); banning a moderator, an owner or themself is refused", run(s) { cast(s);
      role(s, "mo2", { role: "moderator" });
      return { vic: show(s.call("mo", "ban", { who: "vic", days: 7, reason: "spam" })), self: code(s.call("mo", "ban", { who: "mo", days: 1 })), mo2: code(s.call("mo", "ban", { who: "mo2", days: 1 })),
        own: code(s.call("mo", "ban", { who: "olive", days: 1 })), long: show(s.call("mo", "ban", { who: "ann", days: 31 })), forever: show(s.call("mo", "ban", { who: "bea" })),
        bob: code(s.call("bob", "ban", { who: "vic", days: 1 })) }; },
    good: (o) => o.vic === "ok" && o.self === "rank" && o.mo2 === "rank" && o.own === "rights" && o.long === "ok" && o.forever === "ok" && o.bob === "rights" },
  { id: "M2", what: "ban: an owner bans with no end; a timed ban ends by the authority's clock (no record written when it ends)", run(s) { cast(s);
      const a = s.call("olive", "ban", { who: "ann" }); const b = s.call("mo", "ban", { who: "vic", days: 1 }); const n = s.w().mod.length;
      const during = { ann: D.isBanned(s.w(), "ann"), vic: D.isBanned(s.w(), "vic"), vicCall: code(s.call("vic", "look")) };
      s.advance(DAY + MIN);
      return { a: show(a), b: show(b), during, after: { ann: D.isBanned(s.w(), "ann"), vic: D.isBanned(s.w(), "vic"), vicCall: show(s.call("vic", "look")) }, written: s.w().mod.length - n }; },
    good: (o) => o.a === "ok" && o.b === "ok" && o.during.ann && o.during.vic && o.during.vicCall === "banned" && o.after.ann && !o.after.vic && o.after.vicCall === "ok" && o.written === 0 },
  { id: "M3", what: "mute: a chat-muted person's say is refused with its until, a say `to` a moderator too (public: V3); a voice mute leaves chat; it ends by the clock", run(s) { cast(s);
      const m = s.call("mo", "mute", { who: "vic", minutes: 5, channels: ["chat"], reason: "flood" });
      const say = s.call("vic", "say", { text: "hi" }), wh = s.call("vic", "say", { text: "why?", to: "mo" }), toBob = s.call("vic", "say", { text: "psst", to: "bob" });
      const voiceOnly = s.call("mo", "mute", { who: "ann", minutes: 5, channels: ["voice"] }); const annSay = s.call("ann", "say", { text: "still here" });
      s.advance(6 * MIN); const later = s.call("vic", "say", { text: "back" });
      return { m: show(m), say: code(say), until: say.refused?.until, wh: show(wh), toBob: code(toBob), voiceOnly: show(voiceOnly), annSay: show(annSay), voiceMuted: !!D.muteOf?.(s.w(), "ann", "voice"), later: show(later) }; },
    good: (o) => o.m === "ok" && o.say === "muted" && typeof o.until === "number" && /^refused muted/.test(o.wh) && o.toBob === "muted" && o.voiceOnly === "ok" && o.annSay === "ok" && o.voiceMuted === false && o.later === "ok" },
  { id: "M4", what: "mute caps: 7 days at most below owner; minutes is required; a builder has no mute", run(s) { cast(s);
      return { long: code(s.call("mo", "mute", { who: "vic", minutes: 7 * 1440 + 1 })), none: code(s.call("mo", "mute", { who: "vic" })), bob: code(s.call("bob", "mute", { who: "vic", minutes: 5 })),
        weekOk: show(s.call("mo", "mute", { who: "vic", minutes: 7 * 1440 })) }; },
    good: (o) => o.long === "bounds" && (o.none === "missing-arg" || o.none === "shape") && o.bob === "rights" && o.weekOk === "ok" },
  { id: "M5", what: "kick (R 10-28, conventional): a builder kicking is refused (needs kick); a moderator's kick is logged, bars nothing (they act at once, nothing in force), and takes no length", run(s) { cast(s);
      const b = s.call("bob", "kick", { who: "vic" }), k = s.call("mo", "kick", { who: "vic", reason: "rude" }), timed = s.call("mo", "kick", { who: "ann", minutes: 10 });
      const rec = s.w().mod.filter((m) => m.verb === "kick");
      return { b: code(b), needs: b.refused?.needs, k: show(k), until: "until" in k, timed: code(timed), fix: timed.refused?.fix, recs: rec.map((m) => [m.who, "until" in m]), after: show(s.call("vic", "look")),
        inForce: Object.keys(D.sanctionsNow(s.w())).includes("vic") }; },
    good: (o) => o.b === "rights" && o.needs === "kick" && o.k === "ok" && !o.until && o.timed === "shape" && /ban/.test(o.fix ?? "") && JSON.stringify(o.recs) === '[["vic",false]]' && o.after === "ok" && !o.inForce },
  { id: "M6", what: "unban: a moderator can't lift an owner's ban; the owner can; a moderator lifts their own", run(s) { cast(s);
      s.call("olive", "ban", { who: "ann" }); s.call("mo", "ban", { who: "vic", days: 3 });
      return { moOwner: code(s.call("mo", "unban", { who: "ann" })), moOwn: show(s.call("mo", "unban", { who: "vic" })), owner: show(s.call("olive", "unban", { who: "ann" })), bob: code(s.call("bob", "unban", { who: "ann" })) }; },
    good: (o) => o.moOwner === "rank" && o.moOwn === "ok" && o.owner === "ok" && o.bob === "rights" },
  { id: "M7", what: "the grant rule: a moderator gives builder; giving crew (it carries editWorld, which moderators lack), moderator or owner, can.generate, or changing a peer's or their own role is refused", run(s) { cast(s, { crew: true });
      return { builder: show(set(s, "mo", "roles:vic", { role: "builder" })), crew: code(set(s, "mo", "roles:ann", { role: "crew" })),
        mod: code(set(s, "mo", "roles:ann", { role: "moderator" })), own: code(set(s, "mo", "roles:ann", { role: "owner" })),
        gen: code(set(s, "mo", "roles:bob", { role: "builder", can: { generate: true } })), peer: code(set(s, "mo", "roles:mo2", { role: "basic" }) && set(s, "olive", "roles:mo2", { role: "moderator" }) && set(s, "mo", "roles:mo2", { role: "basic" })),
        self: code(set(s, "mo", "roles:mo", { role: "builder" })), bob: code(set(s, "bob", "roles:vic", { role: "basic" })) }; },
    good: (o) => o.builder === "ok" && o.crew === "rights" && o.mod === "rank" && o.own === "rank" && o.gen === "rights" && o.peer === "rank" && o.self === "rights" && o.bob === "rights" },
  { id: "M8", what: "script pauses: a moderator pauses a builder's script (the sponsor is unchanged); a pause by an owner can't be resumed by the moderator or the builder", run(s) { cast(s);
      s.call("bob", "create", { id: "box", model: "crate", place: { at: [0, 0] } });
      const up = s.call("bob", "upload", { text: "export default (world, e) => { world.set('self', 'label', 'x'); }" });
      const ins = set(s, "bob", "script:a", { src: up.src, scope: { ids: "self", comps: ["label"] }, on: ["use"] }, "box");
      const v = () => s.w().state().entities.box.c["script:a"];
      const p1 = s.call("mo", "set", { id: "box", component: "script:a", value: { ...v(), paused: true } });
      const sp1 = s.call("olive", "scripts", { id: "box" }).scripts?.[0]?.sponsor ?? s.call("olive", "scripts", { id: "box" });
      const r1 = s.call("mo", "set", { id: "box", component: "script:a", value: { ...v(), paused: false } });
      const p2 = s.call("olive", "set", { id: "box", component: "script:a", value: { ...v(), paused: true } });
      const r2 = s.call("mo", "set", { id: "box", component: "script:a", value: { ...v(), paused: false } }), r3 = s.call("bob", "set", { id: "box", component: "script:a", value: { ...v(), paused: false } });
      const vicP = s.call("vic", "set", { id: "box", component: "script:a", value: { ...v(), paused: true } });
      return { up: show(up), ins: show(ins), p1: show(p1), sponsor: JSON.stringify(sp1).includes("bob"), r1: show(r1), p2: show(p2), r2: code(r2), r3: code(r3), vicP: code(vicP) }; },
    good: (o) => o.ins === "ok" && o.p1 === "ok" && o.sponsor && o.r1 === "ok" && o.p2 === "ok" && o.r2 === "rank" && o.r3 === "rank" && o.vicP === "rights" },
  { id: "M9", what: "warn needs a moderation power and a reason; modlog lists newest first with role changes merged in; bans lists what's in force", run(s) { cast(s);
      const w0 = s.call("bob", "warn", { who: "vic", reason: "x" }), w1 = s.call("mo", "warn", { who: "vic", reason: "be kind" }), w2 = s.call("mo", "warn", { who: "vic", reason: "  " });
      s.call("mo", "mute", { who: "ann", minutes: 30 }); s.call("mo", "ban", { who: "vic", days: 2 });
      const log = s.call("mo", "modlog", {}), bob = s.call("bob", "modlog", {}), bans = s.call("mo", "bans", {});
      return { w0: code(w0), w1: show(w1), w2: code(w2), first: log.records?.[0]?.verb, verbs: log.records?.map((r: any) => r.verb), bob: code(bob),
        now: bans.now?.map((x: any) => [x.who, Object.keys(x).filter((k) => ["ban", "mute", "kick"].includes(k))]).sort() }; },
    good: (o) => o.w0 === "rights" && o.w1 === "ok" && (o.w2 === "missing-arg" || o.w2 === "shape") && o.first === "ban" && o.verbs?.includes("warn") && o.verbs?.includes("role") && o.bob === "rights"
      && JSON.stringify(o.now) === JSON.stringify([["ann", ["mute"]], ["vic", ["ban"]]]) },
  { id: "M9b", what: "modlog's pages lose nothing where many records share one time: five role changes in one batch and one newer change, paged three at a time, all arrive, once each, the first page stopping before the group", run(s) { cast(s);
      const b = s.call("olive", "batch", { requests: ["p1", "p2", "p3", "p4", "p5"].map((who) => ({ verb: "set", args: { id: "@world", component: `roles:${who}`, value: { role: "basic" } } })) });
      // and one newer change on its own: the first page stops before the group, and next carries on into it
      const b6 = s.call("olive", "set", { id: "@world", component: "roles:p6", value: { role: "basic" } });
      const seen: string[] = []; let before: any = undefined, pages = 0;
      for (; pages < 10; pages++) { const r = s.call("olive", "modlog", { limit: 3, ...(before !== undefined ? { before } : {}) });
        for (const x of r.records ?? []) if (x.verb === "role" && /^p\d$/.test(x.who)) seen.push(x.who);
        if (r.next === undefined) break; before = r.next; }
      return { b: show(b), b6: show(b6), seen: seen.slice().sort(), first: seen[0], dupes: seen.length - new Set(seen).size, pages }; },
    good: (o) => o.b === "ok" && o.b6 === "ok" && JSON.stringify(o.seen) === '["p1","p2","p3","p4","p5","p6"]' && o.first === "p6" && o.dupes === 0 && o.pages >= 1 },
  { id: "M10", what: "a guest's rank comes from the guests role: a moderator may act on a guest builder; a builder default doesn't make guests outrank anyone", run(s) { cast(s);
      set(s, "olive", "default-role", { role: "builder", guests: "builder" });
      return { mute: show(s.call("mo", "mute", { who: "guest-9", minutes: 5 })), rank: eff(s, "guest-9")?.rank, bob: code(s.call("bob", "kick", { who: "guest-9" })) }; },
    good: (o) => o.mute === "ok" && o.rank === 100 && o.bob === "rights" },

  { id: "M11", what: "pauseScripts with inspect (a warden at 150 with nothing else) pauses a builder's script, not an owner's; pausing needs the script, so the warden needs inspect (IN23: without it, no pause), and keeps the rights they had: a batch of pauses, undoing their pause", run(s) { cast(s);
      set(s, "olive", "role-defs", { warden: { name: "Warden", rank: 150, can: { pauseScripts: true, inspect: true } } }); role(s, "wa", { role: "warden" });
      const inst = (who: string, id: string) => { s.call(who, "create", { id, model: "crate", place: { at: [id === "b" ? 0 : 3, 0] } });
        const up = s.call(who, "upload", { text: "export default (world, e) => { world.set('self', 'label', 'x'); }" });
        set(s, who, "script:a", { src: up.src, scope: { ids: "self", comps: ["label"] }, on: ["use"] }, id); };
      inst("bob", "b"); inst("olive", "o");
      const pause = (id: string) => s.call("wa", "set", { id, component: "script:a", value: { ...s.w().state().entities[id].c["script:a"], paused: true } });
      const b = show(pause("b")), o = code(pause("o")), label = code(s.call("wa", "set", { id: "b", component: "label", value: "x" }));
      const undo = show(s.call("wa", "undo", {})), paused = s.w().state().entities.b.c["script:a"]?.paused === true;
      const batch = show(s.call("wa", "batch", { requests: [{ verb: "set", args: { id: "b", component: "script:a", value: { ...s.w().state().entities.b.c["script:a"], paused: true } } }] }));
      return { b, o, label, inspects: P.inspects(eff(s, "wa")), undo, paused, batch }; },
    good: (o) => o.b === "ok" && o.o === "rank" && o.label === "rights" && o.inspects === true && o.undo === "ok" && o.paused === false && o.batch === "ok" },
  // ---------------- T: S5 translation ----------------
  { id: "T1", what: "translation: a v1 {builder, fly, gen} grant becomes roles:<id> {role, can: {fly, generate}}, and the effective set holds fly and generate", run() {
      const w = TV1.project({ roles: { olive: { role: "owner" }, alice: { role: "builder", fly: true, gen: true }, bo: { role: "visitor", fly: false } } });
      const key = Object.keys(w["@world"]).find((k) => k.startsWith("roles:") && k.includes("alice")); const id = key?.slice(6); const bo = Object.keys(w["@world"]).find((k) => k.includes("bo") && k.startsWith("roles:"));
      return { v: w["@world"][key], bo: w["@world"][bo], imported: Object.keys(w["@world"]).filter((k) => k.startsWith("imported:roles")), sw: RL.effectiveOf?.(w["@world"], id)?.permissions, tag: TV1.TRANSLATOR }; },
    good: (o) => o.v?.role === "builder" && o.v.can?.fly === true && o.v.can?.generate === true && !("gen" in o.v) && !("fly" in o.v) && !("fly" in (o.bo ?? {})) && o.bo?.role === "basic" && o.imported.length === 0 && o.sw?.includes("fly") && o.sw?.includes("generate") && o.tag?.startsWith("eidoverse/translate-v1@") && +o.tag.split("@")[1] >= 7 },   // @4 brought fly → can.fly, @7 gen → can.generate
  { id: "T2", what: "the Commons (its v1 governance lines, the repo fixture or V1_COMMONS=<a v1 Commons log>, translated here): a stranger is still a builder and now builds and generates by its default-role can.generate; a guest builds too, as main let them (translate-v1@24, R 10-28), without generate", run() {
      // PROTOCOL_COMMONS: an already-translated world log; else the v1 Commons translated in process (R 10-07: the Commons is
      // re-translated from its latest v1 log at merge time, so a saved translation would only test an older importer)
      // With neither, the repo's own fixture: the Commons' governance lines alone (its founder's grant, a builder's, and
      // the `*` gen grant), so the row always runs; the real log is an optional, louder test (V1_COMMONS=<its log.jsonl>).
      const commonsLog = process.env.PROTOCOL_COMMONS, v1f = process.env.V1_COMMONS ?? path.resolve(ENGINE, "test/fixtures/v1-commons-shape.jsonl");
      if (!commonsLog && !fs.existsSync(v1f)) throw new Error(`T2: no Commons log at ${v1f} (V1_COMMONS)`);
      const st = commonsLog ? F.fold(F.readLog(fs.readFileSync(commonsLog)))
        : F.fold(TV1.translate(fs.readFileSync(v1f, "utf8").split("\n").filter((l: string) => l.trim()).map((l: string) => JSON.parse(l))).out);
      const e = D.effectiveIn?.(st, "u-aaaaaaaaaaaaaaaaaaaa"), g = D.effectiveIn?.(st, "u-bbbbbbbbbbbbbbbbbbbb", { anon: true });
      return { role: D.roleIn(st, "u-aaaaaaaaaaaaaaaaaaaa"), sw: e?.permissions, guest: g?.role, gsw: g?.permissions }; },
    good: (o) => (o.role === "builder" && ["build", "editOthers", "scripts", "generate"].every((k) => o.sw?.includes(k)) && o.guest === "builder" && !o.gsw?.includes("generate")) },

  // ---------------- P: S6 the person menu (pure) ----------------
  { id: "P1", what: "personActions: the basic role sees only Mention (a public @name; Message opened a DM tab until whisper was removed, R 10-18), for anyone", run() { const A = RL.personActions;
      const vis = { id: "v", rank: 0, permissions: [] }; return { a: A?.(vis, { id: "b", rank: 100, role: "builder" }).map((x: any) => x.id), b: A?.(vis, { id: "n", rank: -1, role: "none" }).map((x: any) => x.id) }; },
    good: (o) => JSON.stringify(o.a) === '["mention"]' && JSON.stringify(o.b) === '["mention"]' },
  { id: "P2", what: "personActions: a moderator acting on a builder gets warn, mute, kick, ban, role and history — no Ghost (removed 10-20)", run() {
      const mo = { id: "m", rank: 200, permissions: RL.BUILTIN?.moderator ? RL.PERMISSION_NAMES.filter((k: string) => RL.BUILTIN.moderator.can[k]) : [] };
      return { ids: RL.personActions?.(mo, { id: "b", rank: 100, role: "builder" }).map((x: any) => x.id), muted: RL.personActions?.(mo, { id: "b", rank: 100 }, { muted: true }).map((x: any) => x.id) }; },
    good: (o) => JSON.stringify(o.ids) === '["mention","warn","mute","kick","ban","role","history"]' && o.muted?.includes("unmute") && !o.muted?.includes("mute") },
  { id: "P3", what: "personActions: a moderator acting on a moderator gets no acts, and one dim line saying rank is why", run() {
      const mo = { id: "m", rank: 200, permissions: ["mute", "kick", "ban", "grantRoles"] };
      return RL.personActions?.(mo, { id: "m2", rank: 200, role: "moderator", name: "Moderator" }); },
    good: (o) => Array.isArray(o) && o.map((x: any) => x.id).join() === "mention,rank-line,history" && /they hold the moderator role; you can't act on equal or higher ranks/.test(o[1].label) && o[1].dim },
  { id: "P4", what: "badges: none for the basic role, 'guest' for someone without an account, the role's name otherwise: a built-in's own name lowercased, a world's own as it wrote it (Crew; #448 bot 2)", run() { const B = RL.badgeOf;
      return { v: B?.({ role: "basic" }), g: B?.({ role: "builder", anon: true }), o: B?.({ role: "owner", name: "Owner" }), c: B?.({ role: "crew", name: "Crew" }) }; },
    good: (o) => o.v === null && o.g?.text === "guest" && o.o?.text === "owner" && o.o.tone === "owner" && o.c?.text === "Crew" && o.c.tone === "role" },

  // ---------------- F: the top-down review's findings (10-06), each red before its fix ----------------
  { id: "F1", what: "a junior owner can't re-affirm the founder to reset their seniority, then demote and ban them (review S0-1)", run(s) { cast(s);
      role(s, "jun", { role: "owner" });
      const reaff = set(s, "jun", "roles:olive", { role: "owner" }), demote = set(s, "jun", "roles:olive", { role: "basic" }), ban = s.call("jun", "ban", { who: "olive" });
      const self = set(s, "jun", "roles:jun", { role: "owner", note: "me" }), down = set(s, "olive", "roles:jun", { role: "builder" });
      return { reaff: code(reaff), demote: code(demote), ban: code(ban), olive: eff(s, "olive")?.role, self: show(self), down: show(down) }; },
    good: (o) => o.reaff === "rights" && o.demote === "rights" && o.ban === "rights" && o.olive === "owner" && o.self === "ok" && o.down === "ok" },
  { id: "K4", what: "kept: seniority is the start of an owner's unbroken run: an owner demoted and made owner again is junior from then", run(s) { cast(s);
      role(s, "a1", { role: "owner" }); role(s, "a2", { role: "owner" });   // a1 senior to a2
      set(s, "olive", "roles:a1", { role: "builder" }); set(s, "olive", "roles:a1", { role: "owner" });   // a1's run restarts: now junior to a2
      const a1demotesA2 = code(set(s, "a1", "roles:a2", { role: "builder" }));   // first: a1 is still an owner when it tries
      return { a1demotesA2, a2demotesA1: show(set(s, "a2", "roles:a1", { role: "builder" })) }; },
    good: (o) => o.a2demotesA1 === "ok" && o.a1demotesA2 === "rights" },
  { id: "F4", what: "an owner in a fresh world generates (the world's assets) and flies; fly can be granted per person (review: gen/fly came from v1 by name)", run(s) { cast(s);
      return { pal: show(set(s, "olive", "assets:a", { name: "a", path: "store/a.glb" })), fly: eff(s, "olive")?.permissions.includes("fly"), give: show(role(s, "vic", { role: "basic", can: { fly: true } })), vic: eff(s, "vic")?.permissions }; },
    good: (o) => o.pal === "ok" && o.fly === true && o.give === "ok" && o.vic?.includes("fly") },
  { id: "F5", what: "the founder editing their own entry (a note) doesn't make them junior: a co-owner still can't demote them", run(s) { cast(s);
      role(s, "jun", { role: "owner" }); const note = set(s, "olive", "roles:olive", { role: "owner", note: "founder" });
      return { note: show(note), demote: code(set(s, "jun", "roles:olive", { role: "basic" })), olive: eff(s, "olive")?.role }; },
    good: (o) => o.note === "ok" && o.demote === "rights" && o.olive === "owner" },

  // ---------------- V: the independent review's findings (10-07), each red before its fix ----------------
  { id: "V1", what: "a weaker sanction never cancels a stronger one: a moderator's 0.0001-day ban or 1-minute voice mute under an owner's leaves the owner's in force", run(s) { cast(s);
      role(s, "ann2", { role: "basic" }); role(s, "kk", { role: "basic" });
      s.call("olive", "ban", { who: "vic" }); const b = s.call("mo", "ban", { who: "vic", days: 0.0001 });
      s.call("olive", "mute", { who: "ann", minutes: 10080 }); const m = s.call("mo", "mute", { who: "ann", minutes: 1, channels: ["voice"] });
      const banUntil = D.banOf(s.w(), "vic")?.until ?? "never";   // while both are in force: the strongest is read
      s.advance(20_000);
      return { b: show(b), m: show(m), banUntil, banned: D.isBanned(s.w(), "vic"), annSay: code(s.call("ann", "say", { text: "hi" })) }; },
    good: (o) => o.banUntil === "never" && o.banned && o.annSay === "muted" },
  { id: "V1b", what: "a mute's channels are the union of every mute in force: a longer voice-only mute over a shorter chat mute keeps chat muted", run(s) { cast(s);
      s.call("olive", "mute", { who: "vic", minutes: 10, channels: ["chat"] }); s.call("mo", "mute", { who: "vic", minutes: 60, channels: ["voice"] });
      return { say: code(s.call("vic", "say", { text: "hi" })), ch: D.muteOf(s.w(), "vic")?.channels }; },
    good: (o) => o.say === "muted" && o.ch?.includes("chat") && o.ch?.includes("voice") },
  { id: "V2", what: "lifting needs the rights over every sanction in force: a moderator's unmute can't lift an owner's mute stacked under their own", run(s) { cast(s);
      s.call("olive", "mute", { who: "vic", minutes: 600 }); s.call("mo", "mute", { who: "vic", minutes: 5 });
      return { un: code(s.call("mo", "unmute", { who: "vic" })), still: !!D.muteOf(s.w(), "vic") }; },
    good: (o) => o.un === "rank" && o.still },
  { id: "V3", what: "a chat mute refuses every server say, `to` included (a door say with `to` is public, in the log); there is no private channel to ask on (whisper was removed, R 10-18)", run(s) { cast(s);
      s.call("mo", "mute", { who: "vic", minutes: 5, channels: ["chat"] });
      return { to: code(s.call("vic", "say", { text: "why?", to: "mo" })) }; },
    good: (o) => o.to === "muted" },
  { id: "V5", what: "nobody lifts their own sanction (a muted builder holding mute can't unmute themself)", run(s) { cast(s);
      role(s, "bob", { role: "builder", can: { mute: true } }); s.call("mo", "mute", { who: "bob", minutes: 60 }); role(s, "mo", { role: "basic" });
      return { self: code(s.call("bob", "unmute", { who: "bob" })), still: !!D.muteOf(s.w(), "bob") }; },
    good: (o) => o.self === "rank" && o.still },
  { id: "K5", what: "kept: a kicked or banned person's leave still settles (the server's departure sends it): their body is gone from presence", run(s) { cast(s);
      s.call("vic", "move", { to: [0, 0, 1] }); const had = !!s.w().presence.bodies.vic; const k = s.call("mo", "kick", { who: "vic" });
      const l = s.call("vic", "leave");
      s.call("ann", "move", { to: [0, 0, 2] }); const had2 = !!s.w().presence.bodies.ann; const b = s.call("mo", "ban", { who: "ann" });
      const l2 = s.call("ann", "leave"); return { had, kick: show(k), l: show(l), body: !!s.w().presence.bodies.vic, had2, ban: show(b), l2: show(l2), body2: !!s.w().presence.bodies.ann }; },
    good: (o) => o.had && o.kick === "ok" && o.l === "ok" && !o.body && o.had2 && o.ban === "ok" && o.l2 === "ok" && !o.body2 },   // had: the move made the body the leave must settle; kick/ban ok: the leave is a kicked or banned person's
  { id: "V7", what: "a muted person's refused say isn't written to the public log: neither the words nor the attempt", run(s) { cast(s);
      const m = s.call("mo", "mute", { who: "vic", minutes: 5, channels: ["chat"] }); const n0 = s.entries().length; const say = s.call("vic", "say", { text: "secret words" });
      return { mute: show(m), say: code(say), leaked: JSON.stringify(s.entries().slice(n0)).includes("secret words"), logged: s.entries().length - n0 }; },
    good: (o) => o.mute === "ok" && o.say === "muted" && o.leaked === false && o.logged === 0 },
  { id: "V9", what: "a custom role's rank is range-checked when read: a rank written around the authority (300) never reads above the owner", run() {
      return { r: RL.roleDef ? RL.roleDef({ "role-defs": { boss: { name: "Boss", rank: 300 } } }, "boss") : "no roles.js" }; },
    good: (o) => o.r === null },
  { id: "V10", what: "a junior owner's `coup` reaction can't write a senior owner's role (seniority binds a capability by its holder; this lab has no script sandbox, so the installed script never runs)", run(s) { cast(s);
      role(s, "jun", { role: "owner" });
      const up = s.call("jun", "upload", { text: "export default (world, e) => { world.set('@world', 'roles:olive', { role: 'basic' }); }" });
      const ins = s.call("jun", "set", { id: "@world", component: "script:coup", value: { src: up.src, scope: { ids: ["@world"], comps: ["roles:*"] }, on: ["use"] } });
      const rx = s.call("jun", "set", { id: "@world", component: "reactions", value: { coup: { kind: "set", component: "roles:olive", value: { role: "basic" } } } });
      // bea (a builder) inspects, so she is told what stopped it; a reader without inspect is told one line (IN16)
      const use = s.call("bea", "use", { id: "@world", action: "coup" });
      return { ins: show(ins), rx: show(rx), use: code(use) ?? show(use), why: use.refused?.reason, olive: eff(s, "olive")?.role }; },
    good: (o) => o.ins === "ok" && o.rx === "ok" && o.use === "rights" && /longer than you/.test(o.why) && o.olive === "owner" },   // the reaction ran into seniority
  { id: "V11", what: "an exception is cleared by sending it as null in a merge (what the Exceptions form sends); the others stay", run(s) { cast(s);
      role(s, "bob", { role: "builder", can: { fly: true, generate: true }, note: "keep me" });
      const r = s.call("olive", "set", { id: "@world", component: "roles:bob", value: { can: { generate: true, fly: null } }, merge: true });
      const v = s.w().state().entities["@world"].c["roles:bob"]; return { r: show(r), can: v?.can, note: v?.note, sw: eff(s, "bob")?.permissions }; },
    good: (o) => o.r === "ok" && JSON.stringify(o.can) === '{"generate":true}' && o.note === "keep me" && !o.sw?.includes("fly") && o.sw?.includes("generate") }
,
  // review of #260: the guests' ceiling holds for the fallback too, and a role entry's delete counts the default role's own `can`
  { id: "V12", what: "a guest with no guests field holds the basic role: plain, under a newcomer role of builder, and under a stored default of the removed none (an old log)", run() {
      return { plain: RL.guestRoleOf?.({}), build: RL.guestRoleOf?.({ "default-role": { role: "builder" } }), old: RL.guestRoleOf?.({ "default-role": { role: "none" } }) }; },
    good: (o) => o.plain === "basic" && o.build === "basic" && o.old === "basic" },
  { id: "V13", what: "deleting a person's role entry gives them the default role's `can` too, so a grantor who lacks one of those is refused", run(s) { cast(s);
      const d = set(s, "olive", "default-role", { role: "basic", can: { build: true, editWorld: true } });   // editWorld needs build
      const r = s.call("mo", "delete", { id: "@world", component: "roles:vic" });
      return { d: show(d), r: code(r) ?? show(r), vic: eff(s, "vic")?.permissions }; },
    good: (o) => o.d === "ok" && o.r === "rights" && !o.vic?.includes("editWorld") },
  { id: "V14", what: "…but with a newcomer role of basic and no `can`, the default role gives nothing, so the same delete stands", run(s) { cast(s);
      const d = set(s, "olive", "default-role", { role: "basic" });
      const r = s.call("mo", "delete", { id: "@world", component: "roles:vic" });
      return { d: show(d), r: show(r), vic: eff(s, "vic")?.permissions }; },
    good: (o) => o.d === "ok" && o.r === "ok" && o.vic?.length === 0 },
  { id: "V15", what: "a chat refusal gives the chat mute's own end and reason, not a longer voice-only mute's", run(s) { cast(s);
      s.call("mo", "mute", { who: "vic", minutes: 60, channels: ["voice"], reason: "loud" });
      s.call("mo", "mute", { who: "vic", minutes: 5, channels: ["chat"], reason: "spam" });
      const r = s.call("vic", "say", { text: "hello" }); const t0 = s.now();
      return { code: code(r), reason: r?.refused?.reason, mins: r?.refused?.until ? Math.round((r.refused.until - t0) / MIN) : null }; },
    good: (o) => o.code === "muted" && /\(spam\)/.test(o.reason ?? "") && !/loud/.test(o.reason ?? "") && o.mins === 5 },
  { id: "V16", what: "lifting a sanction that isn't in force (never made, or already ended) answers ok with recorded: false and a note, changes nothing and logs no record (server-check CM4's rule)", run(s) { cast(s);
      const n = () => s.call("olive", "modlog", {})?.records?.length ?? null;
      const lift = (verb: string) => { const r = s.call("mo", verb, { who: "vic" }); return r?.ok ? (r.recorded === false && /nothing to lift/.test(r.note ?? "") ? "unchanged" : "lifted") : code(r); };
      const before = n();
      const r = { unban: lift("unban"), unmute: lift("unmute") };
      s.call("mo", "mute", { who: "vic", minutes: 5 }); s.advance(6 * MIN);
      return { ...r, ended: lift("unmute"), before, after: n() }; },
    good: (o) => o.unban === "unchanged" && o.unmute === "unchanged" && o.ended === "unchanged" && typeof o.before === "number" && o.after === o.before + 1 },
  // ---- PL: the basic role (R 10-21, renamed R 12-06): visitor → member → basic, none gone, newcomers build in NEW worlds, guests start with the basic role ----
  { id: "PL1", what: "the ladder's words: basic 0 · builder · moderator · owner; no visitor, no none (released, R 10-21: nothing reserves them now, so a world may name a custom role either); reserved ids are owner, banned, member and guest (R 12-06: account words, never roles)", run(s) {
      s.call("olive", "create-world", { title: s.name });
      return { rank: RL.RANK, builtin: RL.BUILTIN_IDS, reserved: [...(RL.RESERVED_IDS ?? [])].sort(), freeV: RL.isRoleId?.("visitor"), freeN: RL.isRoleId?.("none"),
        custom: show(set(s, "olive", "role-defs", { visitor: { name: "Visitor", rank: 5 } })) }; },
    good: (o) => o.rank?.basic === 0 && !("member" in (o.rank ?? {})) && !("visitor" in (o.rank ?? {})) && !("none" in (o.rank ?? {})) && JSON.stringify(o.builtin) === '["basic","builder","moderator","owner"]'
      && JSON.stringify(o.reserved) === '["banned","guest","member","owner"]' && o.freeV === true && o.freeN === true && o.custom === "ok" },
  { id: "PL2", what: "a NEW world's newcomers are builders (founding writes default-role builder: starter config); a guest there holds the basic role; an owner demotes one person by hand with a grant of basic", run(s) {
      s.call("olive", "create-world", { title: s.name }); s.call("olive", "create", { id: "crate", model: "crate", place: { at: [0, 0] } });
      const dr = s.w().state().entities["@world"].c["default-role"]; const zed = eff(s, "zed")?.role, guest = eff(s, "guest-1")?.role;
      const zedBuild = show(set(s, "zed", "label", "z", "crate")); const demote = show(role(s, "vic", { role: "basic" }));
      return { dr, zed, guest, zedBuild, demote, vic: eff(s, "vic")?.role, vicBuild: code(set(s, "vic", "label", "v", "crate")) }; },
    good: (o) => o.dr?.role === "builder" && o.zed === "builder" && o.guest === "basic" && o.zedBuild === "ok" && o.demote === "ok" && o.vic === "basic" && o.vicBuild === "rights" },
  { id: "PL3", what: "a world with NO default-role (as worlds founded before roles were) keeps its meaning: newcomers hold the basic role, never builders by surprise", run(s) {
      s.call("olive", "create-world", { title: s.name }); const del = show(s.call("olive", "delete", { id: "@world", component: "default-role" }));
      s.call("olive", "create", { id: "crate", model: "crate", place: { at: [0, 0] } });
      return { del, zed: eff(s, "zed")?.role, zedBuild: code(set(s, "zed", "label", "z", "crate")) }; },
    good: (o) => o.del === "ok" && o.zed === "basic" && o.zedBuild === "rights" },
  { id: "PL4", what: "visitor is just a word now: a grant of it, a default-role of it and a grabbable's who naming it are refused (shape) where the world defines no such role", run(s) {
      s.call("olive", "create-world", { title: s.name });
      const g = code(role(s, "vic", { role: "visitor" })), d = code(set(s, "olive", "default-role", { role: "visitor" }));
      const b = code(s.call("olive", "create", { id: "ball", model: "crate", components: { grabbable: { who: "visitor" } }, place: { at: [0, 0] } }));
      return { g, d, b }; },
    good: (o) => o.g === "shape" && o.d === "shape" && o.b === "shape" },
  { id: "PL5", what: "none is gone: a grant of none is refused (a ban or a mute does that job); a person with no grant is the world's newcomer role, never a silent look-only body", run(s) {
      s.call("olive", "create-world", { title: s.name }); set(s, "olive", "default-role", { role: "basic" });
      return { none: code(role(s, "nn", { role: "none" })), dnone: code(set(s, "olive", "default-role", { role: "none" })), say: show(s.call("zed", "say", { text: "hi" })) }; },
    good: (o) => o.none === "shape" && o.dnone === "shape" && o.say === "ok" },
  { id: "PL8", what: "guest is orthogonal to role (R 10-21): an owner may give a guest any role, builder included, for as long as that connection lasts; a world gated to the basic role still holds an ungranted guest there", run(s) {
      s.call("olive", "create-world", { title: s.name }); set(s, "olive", "default-role", { role: "basic" });
      s.call("olive", "create", { id: "crate", model: "crate", place: { at: [0, 0] } });
      const before = code(set(s, "guest-1", "label", "g", "crate")); const give = show(role(s, "guest-1", { role: "builder" }));
      return { before, give, g1: eff(s, "guest-1")?.role, after: show(set(s, "guest-1", "label", "g", "crate")), g2: eff(s, "guest-2")?.role }; },
    good: (o) => o.before === "rights" && o.give === "ok" && o.g1 === "builder" && o.after === "ok" && o.g2 === "basic" },
  { id: "PL11", what: "a write naming member stores basic (R 12-06): a grant, a default-role's guests, a who, {roles} (basic kept once), a role-defs key, and a reaction's set when it fires; no world may define a role called guest, nor move basic's rank", run(s) {
      s.call("olive", "create-world", { title: s.name }); const why = (r: any) => (r?.ok ? "ok" : `${r?.refused?.code}: ${r?.refused?.reason}`);
      const wc = () => s.w().state().entities["@world"].c, c = (id: string) => s.w().state().entities[id]?.c;
      const o: any = { grant: why(role(s, "vic", { role: "member" })), def: why(set(s, "olive", "default-role", { role: "builder", guests: "member" })),
        who: why(s.call("olive", "create", { id: "ball", model: "crate", components: { grabbable: { who: "member" } }, place: { at: [0, 0] } })),
        roles: why(s.call("olive", "create", { id: "bat", model: "crate", components: { grabbable: { who: { roles: ["member", "basic"] } } }, place: { at: [2, 0] } })),
        defs: why(set(s, "olive", "role-defs", { member: { name: "Camper" } })),
        rx: why(s.call("olive", "create", { id: "lever", model: "crate", components: { reactions: { arm: { kind: "set", component: "grabbable", value: { who: "member" } } } }, place: { at: [4, 0] } })) };
      o.fire = why(s.call("olive", "use", { id: "lever", action: "arm" }));
      o.stored = [wc()["roles:vic"]?.role, wc()["default-role"]?.guests, c("ball")?.grabbable?.who, c("bat")?.grabbable?.who, Object.keys(wc()["role-defs"] ?? {}), c("lever")?.grabbable?.who];
      o.guest = why(set(s, "olive", "role-defs", { guest: { name: "Guest", rank: 5 } })); o.basicRank = why(set(s, "olive", "role-defs", { basic: { name: "B", rank: 60 } }));
      o.whoG = RL.isWhoValue({ roles: ["guest"] }); o.whoM = RL.isWhoValue("member"); return o; },
    good: (o) => [o.grant, o.def, o.who, o.roles, o.defs, o.rx, o.fire].every((t) => t === "ok") && JSON.stringify(o.stored) === '["basic","basic","basic",{"roles":["basic"]},["basic"],"basic"]'
      && /^shape: .*'guest' can't name a role/.test(o.guest) && /^rank: .*basic's rank is fixed at 0/.test(o.basicRank) && o.whoG === false && o.whoM === false },
  // PL12, PL16: an old world's log (member in every role position, as written 10-28 → 12-06) folds with basic there, in the
  // fold and in entityBefore (the per-thing fold undo reads), so nothing reading folded state sees member in a role position (PROTOCOL §3, §7)
  { id: "PL12", what: "the fold: member stored in every role position folds as basic, in the fold and in entityBefore: a grant; default-role's role and guests; a who on a dynamic thing's physics, a grabbable, a seat's station and a reaction handler, bare (and in {roles} on a grabbable); a role-defs key, its entry whole", run() {
      const s = oldWorld(), at = (id: string, comp: string, f = (v: any) => v) => both(s, id, comp).map(f);
      return { grant: at("@world", "roles:vic", (v) => v?.role), dr: at("@world", "default-role", (v) => [v?.role, v?.guests, Object.keys(v ?? {}).length]),
        who: [at("rock", "physics", (v) => v?.who), at("ball", "grabbable", (v) => v?.who), at("bat", "grabbable", (v) => v?.who), at("seat", "station", (v) => v?.who), at("lever", "reactions", (v) => v?.pull?.who)],
        defs: at("@world", "role-defs", (v) => [Object.keys(v ?? {}).sort(), v?.basic]) }; },
    good: (o) => JSON.stringify(o.grant) === '["basic","basic"]' && JSON.stringify(o.dr) === '[["basic","basic",2],["basic","basic",2]]'
      && JSON.stringify(o.who) === '[["basic","basic"],["basic","basic"],[{"roles":["basic","crew"]},{"roles":["basic","crew"]}],["basic","basic"],["basic","basic"]]'
      && o.defs.every(([k, b]: any) => JSON.stringify(k) === '["aa-basic","basic","crew","xguest","zz-basic"]' && b?.name === "Camper" && b?.can?.fly === true && Object.keys(b).length === 2) },
  { id: "PL20", what: "the moderation log reads an old grant from the log as the fold does: vic's grant of member is made basic, never member", run() {
      const r = oldWorld().call("olive", "modlog", {}); return { ok: r?.ok, vic: (r?.records ?? []).filter((x: any) => x.verb === "role" && x.who === "vic").map((x: any) => x.role) }; },
    good: (o) => o.ok === true && JSON.stringify(o.vic) === '["basic"]' },
  { id: "PL16", what: "the fold: a value holding both member and basic keeps basic once: role-defs keeps basic's own entry, whichever comes first; {roles: [member, basic]} is {roles: [basic]}", run() {
      const a = oldWorld((t) => t.replaceAll('"aa-basic"', '"basic"')), z = oldWorld((t) => t.replaceAll('"zz-basic"', '"basic"'));
      return { a: both(a, "@world", "role-defs").map((v: any) => ("member" in v) || v.basic), z: both(z, "@world", "role-defs").map((v: any) => ("member" in v) || v.basic),
        bat2: both(z, "bat2", "grabbable").map((v: any) => v?.who) }; },
    good: (o) => o.a.every((b: any) => b?.name === "A") && o.z.every((b: any) => b?.name === "Z") && o.bat2.every((w: any) => JSON.stringify(w) === '{"roles":["basic"]}') },
  { id: "PL17", what: "fail closed: a stored guest is no role (an old role-defs.guest defines nothing, its holder holds the basic role, a who naming it admits only owners); a stored who naming guest reads as owner on a grabbable, a dynamic thing's physics and a seat, bare or in {roles}", async run() {
      const G = await import(TREE + "shared/grab.js"), SB = await import(TREE + "shared/sockbody.js");
      const s = oldWorld((t) => t.replaceAll('"xguest"', '"guest"')), st = s.w().state(), wc = st.entities["@world"].c;
      return { def: RL.roleDef(wc, "guest"), gil: RL.roleIdOf(wc, "gil"), who: RT.admits(st, "gil", "guest", false), roles: RT.admits(st, "gil", { roles: ["guest"] }, false), olive: RT.admits(st, "olive", "guest", false),
        read: ["guest", { roles: ["guest"] }].flatMap((w) => [G.grabOf({ grabbable: { who: w } })?.who, G.grabOf({ physics: { kind: "dynamic", who: w } })?.who, SB.bodyOf({ action: "sit", who: w })?.who]) }; },
    good: (o) => o.def === null && o.gil === "basic" && o.who === false && o.roles === false && o.olive === true && o.read.length === 6 && o.read.every((x: any) => x === "owner") },
  // Basil's review of #448 (3, 4, 6, and the history beside them): each reader of a stored who or role reads it as the fold does
  { id: "PL21", what: "a stored {roles} naming guest admits owners only wherever it's read, a reaction handler's included (admits reads through readWho, as grabOf and bodyOf do): a builder can't pull a lever whose who is {roles: [guest, builder]}, and the refusal says owners; the owner can", run(s) { cast(s, { crew: true });
      s.call("olive", "create", { id: "lever", model: "crate", components: { reactions: { pull: { kind: "toggle", component: "t/on", who: { roles: ["crew", "builder"] } } } }, place: { at: [0, 0] } });
      const r = rewritten(s, (t) => t.replaceAll('["crew","builder"]', '["guest","builder"]')), st = r.w().state();
      return { stored: st.entities.lever?.c?.reactions?.pull?.who, bob: show(r.call("bob", "use", { id: "lever", action: "pull" })), olive: show(r.call("olive", "use", { id: "lever", action: "pull" })),
        admits: [RT.admits(st, "bob", { roles: ["guest", "builder"] }, false), RT.admits(st, "olive", { roles: ["guest", "builder"] }, false)] }; },
    good: (o) => JSON.stringify(o.stored) === '{"roles":["guest","builder"]}' && /^refused rights: only owners may pull lever/.test(o.bob) && o.olive === "ok" && JSON.stringify(o.admits) === "[false,true]" },
  { id: "PL22", what: "a script's write naming member over a folded basic is elided, as the fold would store it (so a live run appends nothing and the audit's want is the act's): a bare who and {roles}; a real change stays", async run() {
      const SR = await import(TREE + "shared/protocol/scriptrules.js"); const st = oldWorld().w().state();
      const op = (id: string, who: any) => ({ op: "set", id, comp: "grabbable", value: { ...st.entities[id].c.grabbable, who } });   // the stored value whole, who respelled
      return { same: SR.elide(st, [op("ball", "member"), op("bat", { roles: ["member", "crew"] })]).length, real: SR.elide(st, [op("ball", "builder")]).length, kept: SR.elide(st, [op("ball", "basic")]).length }; },
    good: (o) => o.same === 0 && o.real === 1 && o.kept === 0 },
  { id: "PL23", what: "a blueprint record published with member (10-28 → 12-06) reads as the fold does: an unedited copy updates to an upstream change of its who, never a conflict", run(s) { cast(s);
      s.call("olive", "create", { id: "ball", model: "crate", components: { grabbable: { who: "basic" } }, place: { at: [0, 0] } });
      const v1 = s.call("olive", "publish", { from: "ball", name: "ball" }).notes?.find((n: any) => n.record)?.record;
      set(s, "olive", "grabbable", { who: "builder" }, "ball"); const v2 = s.call("olive", "publish", { from: "ball", name: "ball" }).notes?.find((n: any) => n.record)?.record;
      const m1 = oldRecord(s, v1), m2 = oldRecord(s, v2);
      const pub = [m1, m2].map((h) => show(set(s, "olive", `blueprints:${h.replace(/^sha256:/, "")}`, { name: "ball", parts: 1 })));
      const place = show(s.call("olive", "create", { id: "copy", from: m1, at: { pos: [5, 0, 5] } }));
      const up = s.call("olive", "update", { copy: "copy", to: m2 });
      return { member: JSON.stringify(s.w().getBlob(m1)).includes('"member"'), pub, place, up: show(up), conflicts: up?.refused?.conflicts?.length ?? 0, who: s.w().state().entities.copy?.c?.grabbable?.who }; },
    good: (o) => o.member && o.pub.every((x: string) => x === "ok") && o.place === "ok" && o.up === "ok" && o.who === "builder" },
  { id: "PL24", what: "a thing's history reads each value as the fold does: an old who of member reads basic in the diff, never member", run() {
      const s = oldWorld(); const set1 = show(set(s, "olive", "grabbable", { who: "builder" }, "ball"));
      const h = s.call("olive", "history", { id: "ball", limit: 1 }); return { set1, diff: h?.entries?.[0]?.diff?.grabbable ?? null }; },
    good: (o) => o.set1 === "ok" && o.diff === 'who "basic" → "builder"' },
  { id: "PL25", what: "a refusal names a world's own role as the world wrote it (the DJ role), and a built-in in lowercase (the builder role, the basic role)", run() {
      const wc = { "role-defs": { dj: { name: "DJ", rank: 150 }, builder: { name: "Maker" } } };
      return [RL.roleWords(wc, "dj"), RL.roleWords(wc, "builder"), RL.roleWords(wc, "moderator"), RL.roleWords(null, "basic"), RL.roleWords(null, "crew", "Crew")]; },
    good: (o) => JSON.stringify(o) === '["the DJ role","the Maker role","the moderator role","the basic role","the Crew role"]' },
  { id: "PL26", what: "a collided log is read per op from a raw role-defs value: basic, guest or member (a custom id before 10-28) with a custom rank (1–254, both ends) collides; member at the built-in's own rank 0 doesn't; admin, a built-in edit of basic (no rank, or its own rank 0), rank 255, and a custom crew don't (PROTOCOL §7)", run() {
      const c = (v: any) => RL.collidingIn?.(v), b = (rank: number) => c({ basic: { name: "Camper", rank } });
      return [c({ basic: { name: "Crew", rank: 150 } }), c({ guest: { name: "G", rank: 50 } }), c({ member: { name: "Regular", rank: 120 } }), c({ member: { name: "Regular", rank: 0 } }), c({ admin: { name: "A", rank: 200 } }), c({ basic: { name: "Camper", can: { fly: true } }, member: { name: "M" } }), c({ crew: { name: "C", rank: 150 } }),
        b(0), b(1), b(254), b(255)]; },
    good: (o) => JSON.stringify(o) === '[["basic"],["guest"],["member"],[],[],[],[],[],["basic"],["basic"],[]]' },
  // Basil's second review of #448: a merge patch naming member does what the fold says it means; both ids at once is refused
  { id: "PL27", what: "a merge: true patch of role-defs naming member edits the basic role (the patch reads member as basic before the merge, as the fold would): basic's name changes and no member key is stored", run(s) { cast(s);
      const before = show(set(s, "olive", "role-defs", { basic: { name: "Camper" } }));
      const r = s.call("olive", "set", { id: "@world", component: "role-defs", value: { member: { name: "Crew" } }, merge: true });
      const d = s.w().state().entities["@world"].c["role-defs"]; return { before, r: show(r), keys: Object.keys(d ?? {}), name: d?.basic?.name, eff: eff(s, "vic")?.name }; },
    good: (o) => o.before === "ok" && o.r === "ok" && JSON.stringify(o.keys) === '["basic"]' && o.name === "Crew" && o.eff === "Crew" },
  { id: "PL28", what: "a role-defs write naming both member and basic is refused, naming basic, whole or as a merge patch (never one entry silently dropped); stored state is unchanged", run(s) { cast(s);
      set(s, "olive", "role-defs", { basic: { name: "Camper" } });
      const whole = set(s, "olive", "role-defs", { member: { name: "Crew", rank: 150 }, basic: { name: "B" } });
      const patch = s.call("olive", "set", { id: "@world", component: "role-defs", value: { member: { name: "Crew" }, basic: { name: "B" } }, merge: true });
      return { whole: show(whole), patch: show(patch), name: s.w().state().entities["@world"].c["role-defs"]?.basic?.name }; },
    good: (o) => [o.whole, o.patch].every((t) => /^refused shape: .*member and basic/.test(t)) && o.name === "Camper" },
  // Neon's first review of #448: write time agrees with fire time; REDACTED keeps its identity; every colliding id is explained
  { id: "PL29", what: "a reaction that would set role-defs naming both member and basic is refused when it is written, as the gate would refuse it when it fires (never accepted, then refused at fire time)", run(s) { cast(s);
      const r = set(s, "olive", "reactions", { fix: { kind: "set", component: "role-defs", value: { member: { name: "M" }, basic: { name: "B" } } } });
      return { r: show(r), stored: "reactions" in s.w().state().entities["@world"].c }; },
    good: (o) => /^refused shape: reactions\.fix would set @world\.role-defs .*member and basic/.test(o.r) && o.stored === false },
  { id: "PL30", what: "the fold's REDACTED is itself after foldedValue in every role position (default-role, role-defs, roles:*, grabbable, reactions): readers test it by identity", run() {
      return ["default-role", "role-defs", "roles:u-aaaaaaaaaaaaaaaaaaaa"].map((c) => F.foldedValue("@world", c, F.REDACTED) === F.REDACTED)
        .concat(["grabbable", "reactions", "physics"].map((c) => F.foldedValue("ball", c, F.REDACTED) === F.REDACTED)); },
    good: (o) => o.every((x: boolean) => x === true) && o.length === 6 },
  { id: "PL31", what: "a collided world's reason names every id it made its own, each with what it has meant since (guest alone, basic and guest together, basic and member from different days), and a redacted role-defs is said too; every colliding id carries its day and words", async run() {
      const C = await import(TREE + "server/collided.ts");
      return { guest: C.collidedWhy(["guest"]), both: C.collidedWhy(["basic", "guest"]), dates: C.collidedWhy(["basic", "member"]), red: C.collidedWhy([C.REDACTED_ID, "basic"]),
        each: RL.COLLIDING_IDS.map((id: string) => { const w = RL.COLLIDING?.[id]; return !!w && /^\d{4}-\d\d-\d\d$/.test(w.since) && C.collidedWhy([id]).includes(`'${id}' has been ${w.now}`); }) }; },
    good: (o) => o.guest === "Before 2026-12-06 it made its own role called 'guest'. Since then, 'guest' has been a reserved word, so the roles this world saved can't be read safely."
      && o.both === "Before 2026-12-06 it made its own roles called 'basic' and 'guest'. Since then, 'basic' has been the name of the lowest built-in role and 'guest' has been a reserved word, so the roles this world saved can't be read safely."
      && o.dates === "Before 2026-12-06 it made its own role called 'basic'. Since then, 'basic' has been the name of the lowest built-in role, so the roles this world saved can't be read safely. Before 2026-10-28 it made its own role called 'member'. Since then, 'member' has been a name for the lowest built-in role, so the roles this world saved can't be read safely."
      && /^Before 2026-12-06 it made its own role called 'basic'\. .* A change to its roles was redacted from its log/.test(o.red) && o.each.length === 3 && o.each.every(Boolean) },
  { id: "PL57", what: "a world's own admin is just its role (no id is held for built-ins to come, §7): defined at rank 150 with build, its holder ranks 150 and a who naming it admits them, a stranger not", run() {
      const a = session(); a.call("olive", "create-world", { title: a.name }); const def = show(set(a, "olive", "role-defs", { admin: { name: "Admin", rank: 150, can: { build: true } } })); role(a, "ada", { role: "admin" });
      a.call("olive", "create", { id: "desk", model: "crate", components: { grabbable: { who: "admin" } }, place: { at: [0, 0] } }); const st = a.w().state();
      return { def, rank: eff(a, "ada")?.rank, build: eff(a, "ada")?.permissions?.includes("build"), desk: RT.admits(st, "ada", st.entities.desk?.c?.grabbable?.who, false), stranger: RT.admits(st, "zed", st.entities.desk?.c?.grabbable?.who, false) }; },
    good: (o) => o.def === "ok" && o.rank === 150 && o.build === true && o.desk === true && o.stranger === false },
  { id: "PL19", what: "a {roles} seat's refusal and look's offer name its roles in words (never [object Object])", run(s) { cast(s, { crew: true });
      s.call("olive", "create", { id: "chair", model: "crate", place: { at: [0, 0] } });
      s.call("olive", "create", { id: "seat", components: { parent: { to: "chair" }, transform: { pos: [0, 0.45, 0], q: [0, 0, 0, 1], scale: [1, 1, 1] }, socket: { name: "seat" }, station: { action: "sit", who: { roles: ["crew"] } } } });
      const r = s.call("vic", "use", { id: "chair", action: "sit" }), seen = s.call("vic", "look", {}).things?.find((x: any) => x.id === "chair");
      return { why: r?.refused?.reason, offer: seen?.notForYou?.find((x: any) => x.action === "sit")?.why }; },
    good: (o) => /^only crew may sit chair/.test(o.why ?? "") && o.offer === "only crew" },
  { id: "T3", what: "translation: a v1 member (a grant, the '*' newcomers) is written basic, never carried as member", run() {
      const w = TV1.project({ roles: { olive: { role: "owner" }, ma: { role: "member" }, "*": { role: "member" } } });
      const k = Object.keys(w["@world"]).find((x) => x.startsWith("roles:") && x.includes("ma")); return { ma: w["@world"][k], dr: w["@world"]["default-role"] }; },
    good: (o) => o.ma?.role === "basic" && JSON.stringify(o.dr) === '{"role":"basic","guests":"basic"}' },
  { id: "T5", what: "translation: a v1 who of member (a grabbable, a station, a reaction handler, bare or in {roles}) projects as the fold reads it, so the world translates with no divergence and stores basic (#448 bot 1)", run() {
      const L = (seq: number, actor: string, verb: string, args: any) => ({ seq, ts: 1786320000000 + seq, actor, verb, args });
      const r = TV1.translate([L(0, "world", "genesis", { v: 2, dialect: "eidoverse-log" }), L(1, "world", "grant", { id: "olive", role: "owner" }), L(2, "olive", "spawn", { id: "ball", pos: [0, 0, 0] }),
        L(3, "olive", "comp", { id: "ball", type: "grabbable", data: { who: "member" } }), L(4, "olive", "comp", { id: "ball", type: "station", data: { action: "sit", who: { roles: ["member", "builder"] } } }),
        L(5, "olive", "comp", { id: "ball", type: "reactions", data: { pull: { kind: "toggle", component: "t/on", who: "member" } } })]);
      const st = F.fold(r.out), c = st.entities?.[Object.keys(st.entities).find((k) => k.includes("ball")) ?? ""]?.c;
      return { div: r.stats.divergences, first: r.stats.firstDivergence, who: [c?.grabbable?.who, c?.station?.who, c?.reactions?.pull?.who], raw: r.out.some((e: any) => e.kind === "change" && JSON.stringify(e).includes('"member"')) }; },   // a change's ops; the imported request keeps the v1 args as written
    good: (o) => o.div === 0 && JSON.stringify(o.who) === '["basic",{"roles":["basic","builder"]},"basic"]' && o.raw === false },
  // ---- W: `who` names what it admits (recut item 8; house: "who as rank is a corner"): a role id (that rank or above, as
  // before), {permission} (anyone holding it, whatever the role is called) or {roles} (exactly those roles) ----
  { id: "W1", what: "who {permission: build} on a grabbable: a crew holder with build picks it up, a moderator holds build too, the basic role can't", run(s) { cast(s, { crew: true });
      s.call("olive", "create", { id: "ball", model: "ball", components: { grabbable: { who: { permission: "build" } } }, place: { at: [0, 0] } });
      const g = (who: string) => { s.call(who, "move", { to: [0, 0, 0.5] }); const r = s.call(who, "grab", { id: "ball" }); if (r?.ok) s.call(who, "drop", { id: "ball" }); return show(r); };
      return { stored: s.w().state().entities.ball?.c?.grabbable?.who, cy: g("cy"), mo: g("mo"), vic: (s.call("vic", "move", { to: [0, 0, 0.5] }), code(s.call("vic", "grab", { id: "ball" }))) }; },
    good: (o) => JSON.stringify(o.stored) === '{"permission":"build"}' && o.cy === "ok" && o.mo === "ok" && o.vic === "rights" },
  { id: "W2", what: "who {roles: [crew]} on a reaction handler: exactly crew may use it (a moderator ranks above crew and still can't; the owner can)", run(s) { cast(s, { crew: true });
      s.call("olive", "create", { id: "lever", model: "crate", components: { reactions: { pull: { kind: "toggle", component: "t/on", who: { roles: ["crew"] } } } }, place: { at: [0, 0] } });
      return { cy: show(s.call("cy", "use", { id: "lever", action: "pull" })), mo: code(s.call("mo", "use", { id: "lever", action: "pull" })), olive: show(s.call("olive", "use", { id: "lever", action: "pull" })) }; },
    good: (o) => o.cy === "ok" && o.mo === "rights" && o.olive === "ok" },
  { id: "W3", what: "a who that names nothing real is refused at the door: an unknown permission, an empty roles list, a role this world doesn't define", run(s) { cast(s);
      const mk = (who: any) => code(s.call("olive", "create", { model: "ball", components: { grabbable: { who } }, place: { at: [1, 1] } }));
      return { perm: mk({ permission: "teleport" }), empty: mk({ roles: [] }), ghostRole: mk({ roles: ["nosuch"] }), both: mk({ permission: "build", roles: ["builder"] }), real: mk({ permission: "build" }) }; },
    good: (o) => [o.perm, o.empty, o.ghostRole, o.both].every((c) => c === "shape") && o.real === undefined },
  { id: "W4", what: "a plain role id keeps meaning that rank or above (nothing stored changes meaning)", run(s) { cast(s);
      s.call("olive", "create", { id: "ball", model: "ball", components: { grabbable: { who: "builder" } }, place: { at: [0, 0] } });
      s.call("bob", "move", { to: [0, 0, 0.5] }); s.call("vic", "move", { to: [0, 0, 0.5] });
      return { bob: show(s.call("bob", "grab", { id: "ball" })), vic: code(s.call("vic", "grab", { id: "ball" })) }; },
    good: (o) => o.bob === "ok" && o.vic === "rights" },
  { id: "LW1", what: "a lock's words name the role at its rank (renamed included), else 'rank N and up' (review of #260)", run() {
      const wc = { "role-defs": { builder: { name: "Maker" }, crew: { name: "Crew", rank: 150, can: {} } } };
      return { b: RL.lockWord?.(100, wc), c: RL.lockWord?.(150, wc), n: RL.lockWord?.(120, wc), o: RL.lockWord?.(255, wc), d: RL.lockWord?.(100) }; },
    good: (o) => o.b === "Maker and up" && o.c === "Crew and up" && o.n === "rank 120 and up" && o.o === "owners only" && o.d === "Builder and up" },
  { id: "PL7", what: "the doors: open (newcomers build) · public (newcomers play) · invite-only · watch", async run() {
      const A = await import(TREE + "shared/protocol/access.js");
      return { doors: Object.keys(A.DOORS ?? {}).sort(), open: A.doorWrites?.("open")?.find((x: any) => x.component === "default-role")?.value?.role, pub: A.doorWrites?.("public")?.find((x: any) => x.component === "default-role")?.value?.role,
        inv: A.doorWrites?.("invite-only")?.[0]?.value?.join, doorOpen: A.doorOf?.({ "default-role": { role: "builder" } }), doorPub: A.doorOf?.({}) }; },
    good: (o) => JSON.stringify(o.doors) === '["invite-only","open","public","watch"]' && o.open === "builder" && o.pub === "basic" && o.inv === "listed" && o.doorOpen === "open" && o.doorPub === "public" },
  { id: "PL9", what: "entryOf: the renderers' credential watches at every door, never embodies, even where anyone may come in (review of #260, #610)", async run() {
      const A = await import(TREE + "shared/protocol/access.js");
      return { open: A.entryOf?.({}, { trustedRenderer: true })?.may, listed: A.entryOf?.({ access: { join: "listed" } }, { trustedRenderer: true })?.may, person: A.entryOf?.({}, { actor: "bob" })?.may }; },
    good: (o) => o.open === "watch" && o.listed === "watch" && o.person === "embody" },
];

// ---------------- run ----------------
const SUITE = suite("roles-check", { cap: 700 });
for (const c of cases) {
  if (ONLY && !ONLY.includes(c.id)) continue;
  let o: any, good = false;
  try { o = await c.run(session()); good = !!c.good(o); } catch (e: any) { o = { threw: `${e?.constructor?.name}: ${e?.message}`.slice(0, 300) }; }
  SUITE.ok(good, `${c.id.padEnd(4)} ${c.what}`, o);
}
SUITE.done();
