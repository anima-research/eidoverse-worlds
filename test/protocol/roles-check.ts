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
//   PL  the basic role (visitor → member → basic, none gone; member and guest reserved, a stored member reads as basic,
//       a stored guest is no role); W, LW `who` as a role id, {permission} or {roles}, and a lock's words
// @ts-nocheck
import "../harness/fixture-ids.ts";   // fixtures seed the ids they read (R 10-17: writers never choose ids)
import fs from "node:fs";
import path from "node:path";
import { ENGINE, scratch, copyTree, linkInto, readLF } from "../gate/common.ts";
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
  ["guests: at most the default role (write)", "protocol/authority/checks.js", "(R.GUESTS_AT_MOST_DEFAULT && R.rankOfRole(wcS, v.guests) > R.rankOfRole(wcS, v.role))", "false", ["R6"]],
  ["per-person can applies", "protocol/roles.js", "if (isObj(entry?.can)) Object.assign(can, pickPermissions(entry.can));", "", ["R7", "S1", "S3"]],
  ["per-person can: names checked", "protocol/authority/checks.js", "if (v.can !== undefined) { const bad = R.checkCan(v.can, at); if (bad) refuse(", "if (v.can !== undefined) { const bad = null; if (bad) refuse(", ["R7"]],
  ["per-person can: dependencies at write", "protocol/authority/checks.js", "if (!R.isOwner(v)) { const br = R.brokenNeed(", "if (!R.isOwner(v)) { const br = null && R.brokenNeed(", ["R7"]],
  ["a held custom role can't vanish", "protocol/authority/gate.js", "  rolesCheck(st, s, norm);", "", ["R1", "R2", "R3", "R4", "R8"]],
  ["held roles: counted", "protocol/roles.js", "const n = held(id);\n    if (n > 0) return bad(\"held\"", "const n = 0;\n    if (n > 0) return bad(\"held\"", ["R8"]],
  ["role-defs edits built-ins", "protocol/roles.js", "const b = BUILTIN[id]; const can = { ...b.can, ...(isObj(d?.can) ? pickPermissions(d.can) : {}) };", "const b = BUILTIN[id]; const can = { ...b.can };", ["R9"]],
  ["role-defs is owner-only", "protocol/authority/gate.js", "  if (base === \"roles\") return \"grant\";\n  return \"owner\";", "  if (base === \"roles\") return \"grant\";\n  return \"build\";", ["K3", "S2"]],
  // S2
  ["editOthers on things others made", "protocol/authority/gate.js", "const c = creatorOf(w, op.id); return c && c.rights === holder ? null : \"editOthers\";", "return null;", ["S1"]],
  ["editWorld covers the world's look", "protocol/authority/gate.js", "if (R.EDIT_WORLD_PERMISSION && (WORLD_LOOK.has(base) ||", "if (false && (WORLD_LOOK.has(base) ||", ["S2"]],
  ["scripts permission gates install", "protocol/authority/scripts.js", "if (!may(st, installer, \"scripts\")) refuse(\"rights\"", "if (false) refuse(\"rights\"", ["S3"]],
  ["scripts permission gates upload", "protocol/authority/scriptrun.js", "if (!may(w.state(), actor, \"scripts\")) refuse(\"rights\", `uploading", "if (false) refuse(\"rights\", `uploading", ["S3"]],
  ["who reads custom ranks", "protocol/authority/rights.js", "const whoRank = (st, name) => R.roleDef(wcOf(st), name)?.rank ?? RANK.owner;", "const whoRank = (st, name) => ({ visitor: 0, builder: 100, moderator: 200, owner: 255 })[name] ?? 0;", ["S4"]],
  ["a who names a role here", "protocol/authority/checks.js", "if (comp === \"grabbable\" && obj) whoOk(v.who, at);", "", ["S4"]],
  ["undo along rank", "protocol/authority/undo.js", "if (!eo || me < them) refuse(\"rank\"", "if (!eo) refuse(\"rank\"", ["S5"]],
  ["generate gates the world's assets", "protocol/authority/gate.js", "  if (base === \"assets\") return \"generate\";", "  if (base === \"assets\") return \"build\";", ["S6"]],
  ["default-role can opens generate to strangers", "protocol/roles.js", "if (!entry && !opts.anon && isObj(dr?.can)) Object.assign(can, pickPermissions(dr.can));", "", ["S6"]],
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
  // a refused act's record never carries its values either (scars L1), so V7 sees the text only with both removed
  ["a muted refusal isn't logged", "protocol/authority.js", [["\"banned\", \"muted\"]);", "\"banned\"]);"], ["const body = { argNames: names.known, refused: { code } };", "const body = { argNames: names.known, request: args, refused: { code } };"]], "", ["V7"]],
  // …and the count alone: a muted refusal logged without its values must still turn V7 red (logged > 0)
  ["a muted refusal isn't logged, even without its text", "protocol/authority.js", "\"banned\", \"muted\"]);", "\"banned\"]);", ["V7"]],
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
  ["modlog merges role changes", "protocol/authority/moderation.js", "for (const o of opsQuiet(e)) if (o.id === \"@world\" && String(o.comp ?? \"\").startsWith(\"roles:\")) rows.push(", "for (const o of []) rows.push(", ["M9"]],
  ["modlog is for moderation powers", "protocol/authority/moderation.js", "modlog: (w, actor, a) => { const st = w.state(); if (!modHolder(st, actor) && roleOf(st, actor) !== \"owner\") refuse(", "modlog: (w, actor, a) => { const st = w.state(); if (false) refuse(", ["M9"]],
  ["guests rank by their guest role", "protocol/roles.js", "wc[`roles:${id}`].role : anon ? guestRoleOf(wc) : newcomer)?.id ?? BASE;", "wc[`roles:${id}`].role : anon ? BASE : newcomer)?.id ?? BASE;", ["M10", "R6"]],
  ["a stored member reads as basic", "protocol/roles.js", "export const canonRole = (id) => (RESERVED_IDS.has(id) && Object.hasOwn(RENAMED_ROLES, id) ? RENAMED_ROLES[id] : id);", "export const canonRole = (id) => id;", ["PL12"]],
  ["member is written as basic", "protocol/authority/gate.js", "if (op.op === \"set\" && \"value\" in op) op.value = R.canonRoles(op.id, op.comp, op.value);", "", ["PL11", "PL13"]],
  ["an old role-defs key isn't held", "protocol/roles.js", "Object.keys(isObj(prev) ? prev : {}).map(canonRole)", "Object.keys(isObj(prev) ? prev : {})", ["PL13"]],
  ["isRoleId: reserved ids", "protocol/roles.js", "(typeof x === \"string\" && CUSTOM_ID.test(x) && !RESERVED_IDS.has(x))", "(typeof x === \"string\" && CUSTOM_ID.test(x))", ["PL11"]],
  ["role-defs: reserved keys", "protocol/roles.js", "if (RESERVED_IDS.has(id)) return bad(\"shape\"", "if (false) return bad(\"shape\"", ["PL11", "PL13"]],
  // the second cold read (12-06): each must turn its row red
  ["station's who is a role position", "protocol/roles.js", "new Set([\"physics\", \"grabbable\", \"station\"])", "new Set([\"physics\", \"grabbable\"])", ["PL14"]],
  ["a reaction's who is a role position", "protocol/roles.js", "if (comp === \"reactions\") return Object.fromEntries(", "if (false) return Object.fromEntries(", ["PL14"]],
  ["role-defs with member and basic: basic wins wholesale", "protocol/roles.js", "if (canonRole(k) === k || !Object.hasOwn(v, canonRole(k))) out[", "if (true) out[", ["PL14"]],
  ["a reaction's would-be value is written as the gate writes it", "protocol/authority/checks.js", "valueCheck(s, { id, comp, value: R.canonRoles(id, comp, value) })", "valueCheck(s, { id, comp, value })", ["PL18"]],
  ["readWho reads member as basic", "protocol/roles.js", "const c = canonWho(x); return isWhoValue(c)", "const c = x; return isWhoValue(c)", ["PL15"]],
  ["a who naming guest admits owners only", "protocol/roles.js", "namesReserved(c) ? OWNER : dflt", "dflt", ["PL17"]],
  ["grabOf reads a dynamic thing's who through readWho", "grab.js", "fill({ who: readWho(c.physics.who, DEFAULT_WHO) }", "fill({ who: isWho(c.physics.who) ? c.physics.who : DEFAULT_WHO }", ["PL15", "PL17"]],
  ["grabOf reads grabbable.who through readWho", "grab.js", "g.who = readWho(v.who, DEFAULTS.who);", "g.who = isWho(v.who) ? v.who : DEFAULTS.who;", ["PL15", "PL17"]],
  ["bodyOf reads a seat's who through readWho", "sockbody.js", "who: readWho(b.who, null),", "who: isWho(b.who) ? b.who : null,", ["PL15", "PL17"]],
  ["checkGrabbable reads member as basic", "grab.js", "if (v.who !== undefined && !isWho(canonWho(v.who)))", "if (v.who !== undefined && !isWho(v.who))", ["PL18"]],
  ["checkBody reads member as basic", "sockbody.js", "if (b.who !== undefined && !isWho(canonWho(b.who)))", "if (b.who !== undefined && !isWho(b.who))", ["PL18"]],
  ["a reserved id is no role, even defined", "protocol/roles.js", "  if (RESERVED_IDS.has(id)) return null;", "", ["PL16"]],
  ["whoWords: member is the base", "protocol/roles.js", "return isBase(who) ? \"anyone\"", "return who === BASE ? \"anyone\"", ["PL15"]],
  ["whoWords: {roles} read through canonRole", "protocol/roles.js", "[...new Set(who.roles.map(canonRole))].join(\" or \")", "who.roles.join(\" or \")", ["PL15"]],
  ["translation: v1 visitor and member are written basic", "../tools/import-v1/translate-v1.js", ": r && (r.role === \"visitor\" || r.role === \"member\") ? { ...r, role: \"basic\" } : r; }", ": r; }", ["T1", "T3"]],
  // S5, S6
  ["translation: v1 fly/gen → can.fly/can.generate", "../tools/import-v1/translate-v1.js", "return Object.keys(can).length ? { ...rest, can } : rest; };\nconst ownedIn", "return v; };\nconst ownedIn", ["T1"]],
  ["the menu: only below you", "protocol/roles.js", "const below = them.rank < me.rank;", "const below = them.rank <= me.rank;", ["P3"]],
  ["the menu: acts follow permissions", "protocol/roles.js", "if (has(\"ban\")) out.push({ id: \"ban\", label: \"Ban…\" });", "out.push({ id: \"ban\", label: \"Ban…\" });", ["P1"]],
  ["the menu: unmute when muted", "protocol/roles.js", "out.push(state.muted ? { id: \"unmute\", label: \"Unmute\" } : { id: \"mute\", label: \"Mute…\" });", "out.push({ id: \"mute\", label: \"Mute…\" });", ["P2"]],
  ["badges: guests are guests", "protocol/roles.js", "if (p.anon) return { text: \"guest\", tone: \"guest\" };", "", ["P4"]],
  // the review's findings
  ["seniority: the start of the unbroken run", "protocol/authority/gate.js", "if (o.op === \"set\" && o.comp === comp && R.isOwner(o.value)) since = i; else return since; } }", "if (o.op === \"set\" && o.comp === comp && R.isOwner(o.value)) return i; else return since; } }", ["F5"]],
  ["seniority: no re-affirm of a senior owner", "protocol/authority/gate.js", "  if (ownerSince(w, st, target) <= ownerSince(w, st, holder))", "  if (op.value?.role === \"owner\") return;\n  if (ownerSince(w, st, target) <= ownerSince(w, st, holder))", ["F1"]],
  ["CONTROL (no-op: must stay green)", "protocol/roles.js", "export const CAPTION_ON_SCREENS = true;", "export const  CAPTION_ON_SCREENS = true;", []],
];

async function runSelf(tree: string, only: string[] | null, extra: string[] = []) {
  const args = ["bun", path.join(ENGINE, "test/protocol/roles-check.ts"), "--tree", tree, ...(only ? ["--only", only.join(",")] : []), ...extra];
  const r = Bun.spawnSync(args, { cwd: ENGINE, env: { ...process.env, BUN_RUNTIME_TRANSPILER_CACHE_PATH: "0" } });
  return { code: r.exitCode, out: r.stdout.toString() + r.stderr.toString() };
}
function mutantTree(tag: string) {
  const d = scratch(tag);
  for (const sub of ["shared", "server", "tools", "test", "defs", "mcpl", "client/lib"]) if (fs.existsSync(path.join(ENGINE, sub))) copyTree(path.join(ENGINE, sub), path.join(d, sub));   // B1 walks client and mcpl too (#260 393)
  for (const f of ["package.json", "tsconfig.json", "bunfig.toml"]) if (fs.existsSync(path.join(ENGINE, f))) fs.copyFileSync(path.join(ENGINE, f), path.join(d, f));
  linkInto(fs.realpathSync(path.join(ENGINE, "node_modules")), path.join(d, "node_modules"));
  return d;
}

if (argv.includes("--mutants")) {
  let bad = 0, ran = 0; const only = opt("only")?.split(",") ?? null;
  for (const [name, file, find, repl, cs] of MUTANTS) {
    if (only && !cs.some((c) => only.includes(c)) && !(only.includes("CONTROL") && !cs.length)) continue;
    ran++; const d = mutantTree("rmut"); const f = path.join(d, "shared", file); let src = readLF(f);
    const pairs: [string, string][] = Array.isArray(find) ? find : [[find, repl]];   // a gate in two places is reverted in both
    if (pairs.some(([a]) => src.split(a).length !== 2)) { bad++; console.log(`FAIL mutant '${name}': its text isn't found exactly once in ${file} (the gate moved?)`); continue; }
    for (const [a, b] of pairs) src = src.replace(a, () => b);
    fs.writeFileSync(f, src);
    const r = await runSelf(d, cs.length ? cs : null);
    const redIds = [...r.out.matchAll(/^FAIL (\S+)/gm)].map((m) => m[1]);
    const good = cs.length ? r.code !== 0 && cs.every((c) => redIds.includes(c)) : r.code === 0;
    if (!good) bad++;
    console.log(`${good ? "ok  " : "FAIL"} mutant '${name}' → ${cs.length ? `red: ${redIds.join(",") || "(none)"} (want ${cs.join(",")})` : `exit ${r.code} (want 0)`}`);
    if (!good) console.log(r.out.split("\n").slice(-8).join("\n"));
  }
  console.log(`[roles-check --mutants] ${ran} mutations run, ${bad} wrong (each must turn its cases red; the control must stay green)`); process.exit(bad ? 1 : 0);
}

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

type Case = { id: string; what: string; run: (s: any) => any; good: (o: any) => boolean };
const cases: Case[] = [
  // B1 (recut B, house: "new code would check permissions rather than role names, with owner-only powers going through one
  // function"): no source outside roles.js compares a `role` variable to a built-in name. roleOf(...) === "owner" isn't matched.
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
      return { r: show(r), bob: code(set(s, "bob", "label", "x", "crate")), rank: eff(s, "bob")?.rank, name: eff(s, "bob")?.name }; },
    good: (o) => o.r === "ok" && o.bob === "rights" && o.rank === 100 && o.name === "Maker" },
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

  { id: "M11", what: "pauseScripts alone (a warden at 150 with nothing else) pauses a builder's script, not an owner's", run(s) { cast(s);
      set(s, "olive", "role-defs", { warden: { name: "Warden", rank: 150, can: { pauseScripts: true } } }); role(s, "wa", { role: "warden" });
      const inst = (who: string, id: string) => { s.call(who, "create", { id, model: "crate", place: { at: [id === "b" ? 0 : 3, 0] } });
        const up = s.call(who, "upload", { text: "export default (world, e) => { world.set('self', 'label', 'x'); }" });
        set(s, who, "script:a", { src: up.src, scope: { ids: "self", comps: ["label"] }, on: ["use"] }, id); };
      inst("bob", "b"); inst("olive", "o");
      const pause = (id: string) => s.call("wa", "set", { id, component: "script:a", value: { ...s.w().state().entities[id].c["script:a"], paused: true } });
      return { b: show(pause("b")), o: code(pause("o")), label: code(s.call("wa", "set", { id: "b", component: "label", value: "x" })) }; },
    good: (o) => o.b === "ok" && o.o === "rank" && o.label === "rights" },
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
  { id: "P4", what: "badges: none for the basic role, 'guest' for someone without an account, the role's name otherwise", run() { const B = RL.badgeOf;
      return { v: B?.({ role: "basic" }), g: B?.({ role: "builder", anon: true }), o: B?.({ role: "owner", name: "Owner" }), c: B?.({ role: "crew", name: "Crew" }) }; },
    good: (o) => o.v === null && o.g?.text === "guest" && o.o?.text === "owner" && o.o.tone === "owner" && o.c?.text === "crew" && o.c.tone === "role" },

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
      const use = s.call("vic", "use", { id: "@world", action: "coup" });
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
  { id: "PL3", what: "a world with NO default-role (every world founded before today) keeps its meaning: newcomers hold the basic role, never builders by surprise", run(s) {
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
  { id: "PL11", what: "member is the basic role's earlier id (R 12-06): a grant, a default-role, a guests role, a who, {roles} and a role-defs key naming it store basic; no world may define a role called guest, nor move basic's rank", run(s) {
      s.call("olive", "create-world", { title: s.name }); const why = (r: any) => (r?.ok ? "ok" : `${r?.refused?.code}: ${r?.refused?.reason}`);
      const wc = () => s.w().state().entities["@world"].c, c = (id: string) => s.w().state().entities[id]?.c;
      const o: any = { grant: why(role(s, "vic", { role: "member" })), def: why(set(s, "olive", "default-role", { role: "builder", guests: "member" })),
        who: why(s.call("olive", "create", { id: "ball", model: "crate", components: { grabbable: { who: "member" } }, place: { at: [0, 0] } })),
        roles: why(s.call("olive", "create", { id: "bat", model: "crate", components: { grabbable: { who: { roles: ["member", "basic"] } } }, place: { at: [2, 0] } })),
        defs: why(set(s, "olive", "role-defs", { member: { name: "Camper" } })) };
      o.stored = [wc()["roles:vic"]?.role, wc()["default-role"]?.guests, c("ball")?.grabbable?.who, c("bat")?.grabbable?.who, Object.keys(wc()["role-defs"] ?? {})];
      o.guest = why(set(s, "olive", "role-defs", { guest: { name: "Guest", rank: 5 } })); o.basicRank = why(set(s, "olive", "role-defs", { basic: { name: "B", rank: 60 } }));
      o.whoG = RL.isWhoValue({ roles: ["guest"] }); o.whoM = RL.isWhoValue("member"); return o; },
    good: (o) => [o.grant, o.def, o.who, o.roles, o.defs].every((t) => t === "ok") && JSON.stringify(o.stored) === '["basic","basic","basic",{"roles":["basic"]},["basic"]]'
      && /^shape: .*'guest' can't name a role/.test(o.guest) && /^rank: .*basic's rank is fixed at 0/.test(o.basicRank) && o.whoG === false && o.whoM === false },
  { id: "PL12", what: "a stored member (a log from before R 12-06) reads as basic: a grant, the default and guests roles, a who (never owner-only), {roles: [member]}, and role-defs.member's name and permissions; basic is listed once", run() {
      const wc = { "roles:olive": { role: "owner" }, "roles:vic": { role: "member" }, "default-role": { role: "member", guests: "member" }, "role-defs": { member: { name: "Camper", can: { fly: true } } } };
      const st = { entities: { "@world": { c: wc } } }; const e = RL.effectiveOf(wc, "vic");
      return { vic: RL.roleIdOf(wc, "vic"), zed: RL.roleIdOf(wc, "zed"), guest: RL.guestRoleOf(wc), name: e.name, fly: e.can.fly, rank: RT.whoRank(st, "member"),
        who: RT.admits(st, "vic", "member", false), roles: RT.admits(st, "vic", { roles: ["member"] }, false), base: RL.isBase("member"),
        listed: RL.rolesOf(wc).map((r: any) => r.id) }; },
    good: (o) => o.vic === "basic" && o.zed === "basic" && o.guest === "basic" && o.name === "Camper" && o.fly === true && o.rank === 0 && o.who === true && o.roles === true && o.base === true
      && JSON.stringify(o.listed) === '["owner","moderator","builder","basic"]' },
  { id: "PL13", what: "a log written before R 12-06 (member stamped in every role position): undo of a promotion, the panel's arrivals alone, a door, a fork copy, whole-value edits and renaming role-defs.member all succeed and store basic; a stored custom guest is no role and a role-defs edit keeping it is refused", async run() {
      const A = await import(TREE + "shared/protocol/access.js");
      const s0 = session(); s0.call("olive", "create-world", { title: s0.name }); set(s0, "olive", "physics-engine", { engine: "eidosim@1.0.0" });
      set(s0, "olive", "role-defs", { basic: { name: "Camper", can: { fly: true } }, crew: { name: "Crew", rank: 150, can: { build: true } }, xguest: { name: "G", rank: 50 } });
      set(s0, "olive", "default-role", { role: "basic", guests: "basic" }); role(s0, "vic", { role: "basic" }); role(s0, "gil", { role: "xguest" });
      s0.call("olive", "create", { id: "ball", model: "crate", components: { grabbable: {} }, place: { at: [0, 0] } });
      s0.call("olive", "create", { id: "rock", model: "crate", components: { physics: { kind: "dynamic" } }, place: { at: [4, 0] } });
      s0.call("olive", "create", { id: "bat", model: "crate", components: { grabbable: { who: { roles: ["basic", "crew"] } } }, place: { at: [8, 0] } });
      const text = fs.readFileSync(path.join(root, "worlds", `${s0.name}.jsonl`), "utf8").replaceAll('"basic"', '"member"');
      // each act on its own copy of the old world; withGuest also turns the custom xguest into a stored guest
      const old = (withGuest = false) => { const s = session(); fs.writeFileSync(path.join(root, "worlds", `${s.name}.jsonl`), withGuest ? text.replaceAll('"xguest"', '"guest"') : text); return s; };
      const wcOf = (s: any) => s.w().state().entities["@world"].c, cOf = (s: any, id: string) => s.w().state().entities[id]?.c;
      const o: any = {}; let s: any;
      s = old(); o.seeded = [wcOf(s)["roles:vic"]?.role, wcOf(s)["default-role"], cOf(s, "ball")?.grabbable?.who, cOf(s, "rock")?.physics?.who, cOf(s, "bat")?.grabbable?.who, Object.keys(wcOf(s)["role-defs"]).sort()];
      role(s, "vic", { role: "builder" }); o.undo = show(s.call("olive", "undo", {})); o.undoV = wcOf(s)["roles:vic"];
      s = old(); o.panel = show(s.call("olive", "set", { id: "@world", component: "default-role", value: { role: "builder" }, merge: true })); o.panelV = wcOf(s)["default-role"];
      s = old(); o.door = A.doorWrites("open", wcOf(s)).map((q: any) => show(set(s, "olive", q.component, q.value))); o.doorV = wcOf(s)["default-role"];
      s = old(); o.grab = show(set(s, "olive", "grabbable", { ...cOf(s, "ball").grabbable, enabled: false }, "ball")); o.grabV = cOf(s, "ball").grabbable.who;
      o.bat = show(set(s, "olive", "grabbable", { ...cOf(s, "bat").grabbable, prompt: "Swing" }, "bat")); o.batV = cOf(s, "bat").grabbable.who;
      o.model = show(set(s, "olive", "model", "ball", "rock")); o.rock = show(set(s, "olive", "physics", { ...cOf(s, "rock").physics, mass: 3 }, "rock")); o.rockV = cOf(s, "rock").physics.who;
      o.keep = show(set(s, "olive", "roles:vic", { ...wcOf(s)["roles:vic"], can: { fly: true } })); o.keepV = wcOf(s)["roles:vic"]?.role;
      const { member, ...rest } = wcOf(s)["role-defs"]; o.rename = show(set(s, "olive", "role-defs", { ...rest, basic: member })); o.renameV = Object.keys(wcOf(s)["role-defs"]).sort();
      s = old(); const from = wcOf(s), to = session(); to.call("olive", "create-world", { title: to.name });
      o.fork = show(D.forkCopy(to.w(), "olive", { throughLock: true, requests: ["role-defs", "default-role", "roles:vic"].map((k) => ({ verb: "set", args: { id: "@world", component: k, value: from[k] } })) }));
      o.forkV = [Object.keys(wcOf(to)["role-defs"] ?? {}).sort(), wcOf(to)["default-role"], wcOf(to)["roles:vic"]];
      s = old(true); o.gGrant = code(role(s, "ann", { role: "guest" })); o.gWho = code(set(s, "olive", "grabbable", { who: { roles: ["guest"] } }, "ball"));
      o.gKeep = show(set(s, "olive", "role-defs", { ...wcOf(s)["role-defs"] })); return o; },
    good: (o) => JSON.stringify(o.seeded) === '["member",{"role":"member","guests":"member"},"member","member",{"roles":["member","crew"]},["crew","member","xguest"]]'
      && o.undo === "ok" && o.undoV?.role === "basic" && o.panel === "ok" && JSON.stringify(o.panelV) === '{"role":"builder","guests":"basic"}'
      && o.door.every((x: string) => x === "ok") && JSON.stringify(o.doorV) === '{"role":"builder","guests":"basic"}'
      && o.grab === "ok" && o.grabV === "basic" && o.bat === "ok" && JSON.stringify(o.batV) === '{"roles":["basic","crew"]}' && o.model === "ok" && o.rock === "ok" && o.rockV === "basic"
      && o.keep === "ok" && o.keepV === "basic" && o.rename === "ok" && JSON.stringify(o.renameV) === '["basic","crew","xguest"]'
      && o.fork === "ok" && JSON.stringify(o.forkV) === '[["basic","crew","xguest"],{"role":"basic","guests":"basic"},{"role":"basic"}]'
      && o.gGrant === "shape" && o.gWho === "shape" && /^refused shape: .*'guest' can't name a role/.test(o.gKeep) },
  { id: "PL14", what: "member is written as basic in every role position: a station's who, a reaction's who; a role-defs holding member and basic keeps basic's entry whole, either order", run() {
      const defs = (v: any) => JSON.stringify(RL.canonRoles("@world", "role-defs", v)), m = { name: "M", can: { fly: true } }, b = { name: "B" };
      return { station: RL.canonRoles("seat", "station", { action: "sit", who: "member" })?.who, rx: RL.canonRoles("lever", "reactions", { pull: { kind: "toggle", component: "t/on", who: { roles: ["member"] } } })?.pull?.who,
        bm: defs({ basic: b, member: m }), mb: defs({ member: m, basic: b }), alone: defs({ member: m, crew: { name: "C", rank: 150 } }) }; },
    good: (o) => o.station === "basic" && JSON.stringify(o.rx) === '{"roles":["basic"]}' && o.bm === '{"basic":{"name":"B"}}' && o.mb === o.bm && o.alone === '{"basic":{"name":"M","can":{"fly":true}},"crew":{"name":"C","rank":150}}' },
  { id: "PL15", what: "a stored {roles: [member]} reads as {roles: [basic]} on a grabbable, a dynamic thing's physics and a seat; whoWords reads member as basic", async run() {
      const G = await import(TREE + "shared/grab.js"), SB = await import(TREE + "shared/sockbody.js"), m = { roles: ["member"] };
      return { grab: G.grabOf({ grabbable: { who: m } })?.who, phys: G.grabOf({ physics: { kind: "dynamic", who: m } })?.who, seat: SB.bodyOf({ action: "sit", who: m })?.who,
        w1: RL.whoWords("member"), w2: RL.whoWords({ roles: ["member", "basic"] }) }; },
    good: (o) => [o.grab, o.phys, o.seat].every((x) => JSON.stringify(x) === '{"roles":["basic"]}') && o.w1 === "anyone" && o.w2 === "basic" },
  { id: "PL16", what: "a stored custom role named guest is no role: roleDef has nothing for it, its holder holds the basic role, and a who naming it doesn't admit them", run() {
      const wc = { "roles:olive": { role: "owner" }, "role-defs": { guest: { name: "G", rank: 150 } }, "roles:gil": { role: "guest" } }, st = { entities: { "@world": { c: wc } } };
      return { def: RL.roleDef(wc, "guest"), gil: RL.roleIdOf(wc, "gil"), who: RT.admits(st, "gil", "guest", false), roles: RT.admits(st, "gil", { roles: ["guest"] }, false), olive: RT.admits(st, "olive", "guest", false) }; },
    good: (o) => o.def === null && o.gil === "basic" && o.who === false && o.roles === false && o.olive === true },
  { id: "PL17", what: "a stored who naming guest reads as owner (never anyone) on a grabbable, a dynamic thing's physics and a seat, bare or in {roles}", async run() {
      const G = await import(TREE + "shared/grab.js"), SB = await import(TREE + "shared/sockbody.js");
      return ["guest", { roles: ["guest"] }].flatMap((w) => [G.grabOf({ grabbable: { who: w } })?.who, G.grabOf({ physics: { kind: "dynamic", who: w } })?.who, SB.bodyOf({ action: "sit", who: w })?.who]); },
    good: (o) => o.length === 6 && o.every((x: any) => x === "owner") },
  { id: "PL18", what: "an old who:member is editable: the inspector's edits on a grabbable holding it make the set, a seat holding it passes its check, and a reaction that would set one passes too", async run(s) {
      const ES = await import(TREE + "shared/editschema.js"), SB = await import(TREE + "shared/sockbody.js");
      const ent = { transform: { pos: [0, 0, 0], q: [0, 0, 0, 1], scale: [1, 1, 1] }, model: "crate", grabbable: { who: "member" } };
      const ed = ES.editOps(ent, "ball", { "grabbable.steal": false }), whole = ES.editOps(ent, "ball", { "comp.grabbable": JSON.stringify({ who: "member", steal: false }) });
      s.call("olive", "create-world", { title: s.name });
      const rx = show(s.call("olive", "create", { id: "lever", model: "crate", components: { reactions: { arm: { kind: "set", component: "grabbable", value: { who: "member" } } } }, place: { at: [0, 0] } }));
      const fire = show(s.call("olive", "use", { id: "lever", action: "arm" }));
      return { ed: ed.errors.length ? ed.errors : ed.ops.map((x: any) => x.verb), whole: whole.errors.length ? whole.errors : whole.ops.map((x: any) => x.verb), seat: SB.checkStation({ action: "sit", who: "member" }),
        rx, fire, stored: s.w().state().entities.lever?.c?.grabbable?.who }; },
    good: (o) => JSON.stringify(o.ed) === '["set"]' && JSON.stringify(o.whole) === '["set"]' && o.seat === null && o.rx === "ok" && o.fire === "ok" && o.stored === "basic" },
  { id: "PL19", what: "words read a role through the world: a {roles} seat's refusal names its roles (never [object Object]), the inspector's pushed-by shows basic for an old member, roleName gives the world's name for it", async run(s) { cast(s, { crew: true }); const ES = await import(TREE + "shared/editschema.js");
      s.call("olive", "create", { id: "chair", model: "crate", place: { at: [0, 0] } });
      s.call("olive", "create", { id: "seat", components: { parent: { to: "chair" }, transform: { pos: [0, 0.45, 0], q: [0, 0, 0, 1], scale: [1, 1, 1] }, socket: { name: "seat" }, station: { action: "sit", who: { roles: ["crew"] } } } });
      const r = s.call("vic", "use", { id: "chair", action: "sit" }), seen = s.call("vic", "inspect", { id: "chair" });
      return { why: r?.refused?.reason, offer: seen?.notForYou?.find((x: any) => x.action === "sit")?.why, name: RL.roleName?.({ "role-defs": { basic: { name: "Camper" } } }, "member"),
        pushed: ES.inspectSchema({ transform: { pos: [0, 0, 0], q: [0, 0, 0, 1], scale: [1, 1, 1] }, model: "crate", physics: { kind: "dynamic", who: "member" } }, "rock").groups.find((g: any) => g.group === "physics")?.fields.find((f: any) => f.k === "who")?.value }; },
    good: (o) => /^only crew may sit chair/.test(o.why ?? "") && o.offer === "only crew" && o.name === "Camper" && o.pushed === "basic" },
  { id: "T3", what: "translation: a v1 member (a grant, the '*' newcomers) is written basic, never carried as member", run() {
      const w = TV1.project({ roles: { olive: { role: "owner" }, ma: { role: "member" }, "*": { role: "member" } } });
      const k = Object.keys(w["@world"]).find((x) => x.startsWith("roles:") && x.includes("ma")); return { ma: w["@world"][k], dr: w["@world"]["default-role"] }; },
    good: (o) => o.ma?.role === "basic" && JSON.stringify(o.dr) === '{"role":"basic","guests":"basic"}' },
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
