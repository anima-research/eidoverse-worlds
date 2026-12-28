import { isObj } from "./is.js";
import { isIdentity } from "./fold.js";

export const MUTE_MAX_MIN = 7 * 24 * 60;
export const REASON_MAX = 500;

export const RANK = Object.freeze({ basic: 0, builder: 100, moderator: 200, owner: 255 });
/** What an id the world doesn't define stands at: below every rung, so it is never "more". Not a role. */
export const BELOW = -1;
/** The words for a lock's strength: who may lift it, by the role at that rank here, else "rank N and up" (display only). */
export const lockWord = (rank, worldComp = {}) => { if (rank >= RANK.owner) return "owners only";
  const r = rolesOf(worldComp).find((x) => x.rank === rank); return r ? `${r.name} and up` : `rank ${rank} and up`; };
export const BUILTIN_IDS = Object.freeze(["basic", "builder", "moderator", "owner"]);
/** A built-in's old name, never an alias: a role written with it is refused, naming the new one. */
export const RENAMED_ROLES = Object.freeze({ visitor: "basic" });
/** The refusal's words for an unknown role id that is an old name (or ""): a world's own role of that id is just its role. */
export const renamedRole = (worldComp, id) => (typeof id === "string" && Object.hasOwn(RENAMED_ROLES, id) && !roleDef(worldComp, id) ? `; '${id}' is called ${RENAMED_ROLES[id]} now` : "");

/** Names are never removed or reused, `needs` never grow, a new one is off for all but owner unless it is split out of a
 *  parent (PARENT) (PROTOCOL §7 "Permissions"). */
const LIST = [
  ["build", "make things, and change or delete what you made; shape the ground; publish the world's blueprints", []],
  ["inspect", "see how things are made: their components and scripts, hidden and switched-off things, and the world's change history", []],
  ["editOthers", "change or delete things other people made (undo still goes only along rank)", ["build"]],
  ["editWorld", "change the world's look and layout: sky, weather, grass, water, the card, spawn points, bounds", ["build"]],
  ["generate", "add new models or pictures to the world's assets (the world's generation credit)", ["build"]],
  ["fly", "fly in this world", []],
  ["scripts", "install and edit scripts (they act with your rights)", ["build"]],
  ["pauseScripts", "pause or resume scripts whose sponsor ranks below you", []],
  ["mute", "mute someone's voice or chat for everyone, for a while (up to 7 days); warn them", []],
  ["kick", "remove someone now (they may come back at once); warn them", []],
  ["ban", "keep someone out, for days or until lifted; lift bans you may; warn them", ["kick"]],
  ["grantRoles", "give or take roles ranked below yours, with only permissions you hold", []],
  ["readChat", "read back what was said here before you arrived (the world's chat history)", []],
];
/** A permission split out of an older one reads as its parent wherever a `can` holds no value for it: in a role's `can`
 *  (a built-in set included), the newcomer role's and a person's (PROTOCOL §7 "Permissions"; pinned: role-defs.vocab.parents).
 *  Forever: a log may sit unopened for years. */
export const PARENT = Object.freeze({ inspect: "build" });
/** One `can` layer as stored (picked), with each split permission it leaves out read from its parent there. */
const withParents = (layer) => { const out = { ...layer };
  for (const [k, p] of Object.entries(PARENT)) if (!Object.hasOwn(out, k) && Object.hasOwn(out, p)) out[k] = out[p];
  return out; };
export const PERMISSIONS = Object.freeze(Object.fromEntries(LIST.map(([k, text, needs]) => [k, Object.freeze({ text, needs: Object.freeze(needs) })])));
export const PERMISSION_NAMES = Object.freeze(LIST.map(([k]) => k));
export const OWNER = "owner";
export const BASE = "basic";
export const isBase = (x) => (typeof x === "string" ? x : x?.role) === BASE;
export const isOwner = (x) => (typeof x === "string" ? x : x?.role) === OWNER;
export const MOD_POWERS = Object.freeze(["mute", "kick", "ban", "pauseScripts"]);
/** The powers that may warn (warn isn't a permission; the gentlest act comes with any of these). */
export const WARN_POWERS = Object.freeze(["mute", "kick", "ban"]);

const on = (...ks) => Object.freeze(Object.fromEntries(PERMISSION_NAMES.map((k) => [k, ks.includes(k)])));
/** A released permission's value here never changes (PROTOCOL §7 "Permissions"; pinned: registry-pin.json role-defs.vocab). */
export const BUILTIN = Object.freeze({
  basic:     Object.freeze({ name: "Basic",     rank: RANK.basic,     can: on() }),
  builder:   Object.freeze({ name: "Builder",   rank: RANK.builder,   can: on("build", "editOthers", "scripts") }),
  moderator: Object.freeze({ name: "Moderator", rank: RANK.moderator, can: on("build", "editOthers", "scripts", "pauseScripts", "mute", "kick", "ban", "grantRoles") }),
  owner:     Object.freeze({ name: "Owner",     rank: RANK.owner,     can: on(...PERMISSION_NAMES) }),
});

export const CUSTOM_ID = /^[a-z][a-z0-9-]{0,23}$/;
/** Never a role id: member and guest say whether someone has an account, not what they may do (AGENTS.md Words); the 8 selector keywords are reserved for component/rule targeting. */
export const RESERVED_IDS = Object.freeze(new Set(["owner", "banned", "member", "guest", "team", "self", "everyone", "nobody", "rules", "holder", "wearer", "occupant"]));
/** A role-defs entry with an integer rank 1–254: a custom role's shape (a built-in's entry never carries another rank). */
export const customShaped = (d) => isObj(d) && Number.isInteger(d.rank) && d.rank >= 1 && d.rank <= 254;
/** Ids whose meaning changed under worlds that may have used them for their own role, each with the day it changed and
 *  what it has meant since (server/role-conflict.ts says it in words). The built-in set is frozen (PROTOCOL §7), so no new built-in joins this map. */
export const COLLIDING = Object.freeze({
  basic: Object.freeze({ since: "2026-12-06", now: "the name of the lowest built-in role" }),
  guest: Object.freeze({ since: "2026-12-06", now: "a reserved word" }),
  member: Object.freeze({ since: "2026-10-28", now: "a name for the lowest built-in role" }),   // a custom id before then
});
export const COLLIDING_IDS = Object.freeze(Object.keys(COLLIDING));
/** The taken ids a role-defs value defines as the world's own role (custom-shaped), read per op on the raw log: a log holding one is COLLIDED (§7). */
export const collidingIn = (defs) => (isObj(defs) ? COLLIDING_IDS.filter((id) => Object.hasOwn(defs, id) && customShaped(defs[id])) : []);
/** A role a `who` may name: a built-in, or an id a world's owner could define (CUSTOM_ID, not a reserved word). Whether
 *  this world defines it is the authority's to say (roleDef). */
export const isRoleId = (x) => BUILTIN_IDS.includes(x) || (typeof x === "string" && CUSTOM_ID.test(x) && !RESERVED_IDS.has(x));

/** A `who`: what a thing admits. A role id (that rank or above), {permission: <name>} (anyone holding it,
 *  whatever their role is called), {roles: [<id>…]} (exactly those roles; an owner always), or {people: [<id>…]}
 *  (1–64 named identities; an owner always; an unknown identity matches nobody). The SHAPE is checked here;
 *  whether this world defines a named role is the authority's (checks.js). */
export function isWhoValue(x) {
  if (typeof x === "string") return isRoleId(x);
  if (!isObj(x)) return false; const ks = Object.keys(x);
  if (ks.length === 1 && ks[0] === "permission") return Object.hasOwn(PERMISSIONS, x.permission);
  if (ks.length === 1 && ks[0] === "roles") return Array.isArray(x.roles) && x.roles.length >= 1 && x.roles.length <= 16 && x.roles.every((r) => isRoleId(r));
  if (ks.length === 1 && ks[0] === "people") return Array.isArray(x.people) && x.people.length >= 1 && x.people.length <= 64 && x.people.every((p) => isIdentity(p));
  return false;
}
/** A stored who as it is read: one naming a reserved word (guest) admits owners only (never more people than it said);
 *  anything else that isn't a who is `dflt`. grabOf and bodyOf read through this. */
export const readWho = (x, dflt) => (isWhoValue(x) ? x : namesReserved(x) ? OWNER : dflt);
const namesReserved = (x) => (typeof x === "string" ? RESERVED_IDS.has(x) : isObj(x) && Array.isArray(x.roles) && x.roles.some((r) => RESERVED_IDS.has(r)));
/** A who in words: "anyone" (the base rung), "builders" (that rank and up), "anyone who may build", "crew or dj", "2 named people". */
export function whoWords(raw) {
  const who = readWho(raw, raw);   // a who naming guest is said as it admits: owners
  if (typeof who === "string") return isBase(who) ? "anyone" : isOwner(who) ? "owners" : `${who}s and up`;
  if (isObj(who) && typeof who.permission === "string") return `anyone who may ${who.permission}`;
  if (isObj(who) && Array.isArray(who.roles)) return who.roles.join(" or ");
  if (isObj(who) && Array.isArray(who.people)) return who.people.length === 1 ? who.people[0] : `${who.people.length} named people`;
  return "anyone";
}
/** A world's role definitions: @world.role-defs (or {} ). */
export const defsOf = (worldComp) => (isObj(worldComp?.["role-defs"]) ? worldComp["role-defs"] : {});

/** A name that reads as "owner" once width, case and a few look-alikes are folded and every non-letter dropped. Only a
 *  label rides on it (shownName): rank lives in the id, so a miss costs a hint, never a right. */
const LOOKALIKE = { "о": "o", "ο": "o", "օ": "o", "ᴏ": "o", "0": "o", "ԝ": "w", "ω": "w", "ᴡ": "w", "ν": "n", "ɴ": "n", "е": "e", "ε": "e", "ᴇ": "e", "ʀ": "r", "г": "r" };
export const looksOwner = (name) => typeof name === "string"
  && [...name.normalize("NFKD").toLowerCase()].map((c) => LOOKALIKE[c] ?? c).join("").replace(/\P{L}/gu, "") === "owner";
/** A non-owner role's name as people see it: one that reads as owner carries its id ("Owner (crew)", PROTOCOL §7). */
const shownName = (id, name) => (looksOwner(name) ? `${name} (${id})` : name);
/** A role by id in a world (its @world components `worldComp`): {id, name, rank, can, builtin, custom} or null if the world
 *  doesn't define it. Who may install scripts is each role's `scripts` permission. */
export function roleDef(worldComp, id) {
  if (id === "owner") return { id, ...BUILTIN.owner, builtin: true };
  if (RESERVED_IDS.has(id)) return null;   // guest, member, banned: words, never roles, even if an old role-defs holds one
  const defs = defsOf(worldComp); const d = Object.hasOwn(defs, id) && isObj(defs[id]) ? defs[id] : null;
  if (Object.hasOwn(BUILTIN, id)) {
    const b = BUILTIN[id]; const can = withParents({ ...setOf(b.can), ...(isObj(d?.can) ? pickPermissions(d.can) : {}) });
    return { id, name: shownName(id, typeof d?.name === "string" ? d.name : b.name), rank: b.rank, can, builtin: true, ...(d?.note ? { note: d.note } : {}) };
  }
  if (!d || !CUSTOM_ID.test(id) || !Number.isInteger(d.rank) || d.rank < 1 || d.rank > 254) return null;
  return { id, name: shownName(id, typeof d.name === "string" ? d.name : id), rank: d.rank, can: { ...on(), ...withParents(isObj(d.can) ? pickPermissions(d.can) : {}) }, custom: true, ...(d.note ? { note: d.note } : {}) };
}
/** A built-in set as stored values: every permission it holds, every other one it was released with, and nothing for a
 *  permission split out later (so withParents reads it from its parent). */
const setOf = (can) => Object.fromEntries(Object.entries(can).filter(([k]) => !Object.hasOwn(PARENT, k)));
const pickPermissions = (can) => Object.fromEntries(Object.entries(can).filter(([k, v]) => Object.hasOwn(PERMISSIONS, k) && typeof v === "boolean"));

/** Every role a world has, highest rank first (owner first): what the grid and the role pickers list. */
export function rolesOf(worldComp) {
  const ids = [...BUILTIN_IDS, ...Object.keys(defsOf(worldComp)).filter((k) => !Object.hasOwn(BUILTIN, k) && !RESERVED_IDS.has(k))];
  return ids.map((id) => roleDef(worldComp, id)).filter(Boolean).sort((a, b) => b.rank - a.rank);
}
/** The rank a role id stands at here; an id the world doesn't define is -1 (never "more"). */
export const rankOfRole = (worldComp, id) => roleDef(worldComp, id)?.rank ?? BELOW;

/** The permissions a set closes over: drop any permission whose needs aren't all on (read-time: never fail open). */
export function closeOver(can) {
  const out = { ...can };
  for (let changed = true; changed;) { changed = false;
    for (const k of PERMISSION_NAMES) if (out[k] && PERMISSIONS[k].needs.some((n) => !out[n])) { out[k] = false; changed = true; } }
  return out;
}
/** The first dependency a set breaks: [permission, missing] or null (write-time: refused, naming it). */
export function brokenNeed(can) {
  for (const k of PERMISSION_NAMES) if (can[k]) for (const n of PERMISSIONS[k].needs) if (!can[n]) return [k, n];
  return null;
}

/** The role a person holds in a world, by id: the roles:<id> entry, else (a guest) the guests role, else the default
 *  role, else the basic role. A role the world doesn't define reads as the basic role. A world with no owner caps everyone
 *  at the basic role: nobody could have granted more (§7). `anon` = a guest (no account). The authority's roleOf calls this. */
export function roleIdOf(worldComp, id, { anon = false, owners = null } = {}) {
  if (!worldComp) return BASE;
  const dr = isObj(worldComp["default-role"]) ? worldComp["default-role"] : null;
  const newcomer = roleDef(worldComp, dr?.role)?.id ?? BASE;
  const r = roleDef(worldComp, isObj(worldComp[`roles:${id}`]) ? worldComp[`roles:${id}`].role : anon ? guestRoleOf(worldComp) : newcomer)?.id ?? BASE;
  const hasOwner = owners ?? Object.keys(worldComp).some((k) => k.startsWith("roles:") && isOwner(worldComp[k]));
  return !hasOwner && rankOfRole(worldComp, r) > RANK.basic ? BASE : r;
}
/** What a guest (no account) is here: default-role.guests when the world defines it, never owner, never above the
 *  default role; else the basic role (even where newcomers build). */
export function guestRoleOf(worldComp) {
  const dr = isObj(worldComp?.["default-role"]) ? worldComp["default-role"] : null; const g = roleDef(worldComp, dr?.guests)?.id;
  const newcomer = roleDef(worldComp, dr?.role)?.id ?? BASE;
  const above = (r) => rankOfRole(worldComp, r) > rankOfRole(worldComp, newcomer);
  if (!g || g === "owner" || above(g)) return BASE;
  return g;
}

/** A person's effective rights: {role, name, rank, can: {<permission>: bool}, permissions: [names on]}.
 *  Layered: the role's permissions, then default-role.can (for those holding it by default: no roles:<id>, not a guest), then the per-person `can`
 *  (last, like Discord's member overwrites), then closed over dependencies. Owners hold every permission. */
export function effectiveOf(worldComp, id, opts = {}) {
  const role = roleIdOf(worldComp, id, opts); const def = roleDef(worldComp, role) ?? roleDef(worldComp, BASE);
  let can = { ...def.can };
  const entry = isObj(worldComp?.[`roles:${id}`]) ? worldComp[`roles:${id}`] : null;
  if (role !== OWNER) {
    const dr = isObj(worldComp?.["default-role"]) ? worldComp["default-role"] : null;
    if (!entry && !opts.anon && isObj(dr?.can)) Object.assign(can, withParents(pickPermissions(dr.can)));
    if (isObj(entry?.can)) Object.assign(can, withParents(pickPermissions(entry.can)));
    can = closeOver(can);
  }
  return { role, name: def.name, rank: def.rank, can, permissions: PERMISSION_NAMES.filter((k) => can[k]) };
}

/** Why this role-defs value is refused, or null: {code, reason, fix, didYouMean?}. `held(id)` counts the people who
 *  hold role `id` now (roles:* and the default role), so a custom role someone holds can't be deleted. `prev` is the
 *  current value (to see what was removed). */
export function checkRoleDefs(v, prev, held = () => 0) {
  const bad = (code, reason, fix = "role-defs is {<role id>: {name, rank, can: {<permission>: true|false}, note?}}", extra = {}) => ({ code, reason, fix, ...extra });
  if (!isObj(v)) return bad("shape", "role-defs must be an object {<role id>: {name, rank, can}}");
  const ranks = new Map();
  for (const [id, d] of Object.entries(v)) {
    if (id === "owner") return bad("shape", "role-defs can't define owner: the owner holds every permission, always, at rank 255", "leave owner out");
    // a log that ever gave basic, guest or member a custom rank is collided and never served (PROTOCOL §7, server/role-conflict.ts)
    if (RESERVED_IDS.has(id)) return bad("shape", `'${id}' can't name a role: ${[...RESERVED_IDS].join(", ")} are reserved words (guest and member say whether someone has an account)`, "pick another id for the role");
    if (!Object.hasOwn(BUILTIN, id) && !CUSTOM_ID.test(id)) return bad("shape", `'${id}' isn't a role id you can make: a–z first, then a–z, 0–9 and '-', up to 24${renamedRole(null, id)}`);
    if (!isObj(d)) return bad("shape", `role-defs.${id} must be {name, rank, can}`);
    for (const k of Object.keys(d)) if (!["name", "rank", "can", "note"].includes(k)) return bad("schema", `role-defs.${id}: unknown key '${k}'`, "a role is {name, rank, can, note?}");
    if (d.name !== undefined && !(typeof d.name === "string" && d.name.trim().length >= 1 && d.name.length <= 32)) return bad("shape", `role-defs.${id}.name is 1–32 characters`);
    if (d.note !== undefined &&!(typeof d.note === "string" && d.note.length <= 120)) return bad("shape", `role-defs.${id}.note is up to 120 characters`);
    if (Object.hasOwn(BUILTIN, id)) { if (d.rank !== undefined && d.rank !== BUILTIN[id].rank) return bad("rank", `${id}'s rank is fixed at ${BUILTIN[id].rank}`, "make a custom role to stand somewhere else"); }
    else {
      if (!Number.isInteger(d.rank) || d.rank < 1 || d.rank > 254) return bad("rank", `role-defs.${id}.rank must be a whole number 1–254 (basic is 0, owner 255)`, "place it between two roles: e.g. 150 sits between builder (100) and moderator (200)");
      if ([RANK.builder, RANK.moderator].includes(d.rank)) return bad("rank", `rank ${d.rank} is ${d.rank === RANK.builder ? "builder" : "moderator"}'s; two roles never share a rank`, "pick a free number");
    }
    const r = Object.hasOwn(BUILTIN, id) ? BUILTIN[id].rank : d.rank;
    if (ranks.has(r)) return bad("rank", `${id} and ${ranks.get(r)} both stand at rank ${r}; two roles never share a rank (so "below you" is never ambiguous)`, "pick a free number");
    ranks.set(r, id);
    if (d.can !== undefined) {
      if (!isObj(d.can)) return bad("shape", `role-defs.${id}.can must be {<permission>: true|false}`);
      for (const [k, x] of Object.entries(d.can)) {
        if (!Object.hasOwn(PERMISSIONS, k)) { const dym = guessSwitch(k); return bad("schema", `role-defs.${id}.can: there is no permission '${k}'${dym.length ? `; did you mean '${dym[0]}'?` : ""}`, `the permissions: ${PERMISSION_NAMES.join(", ")}`, { didYouMean: dym }); }
        if (typeof x !== "boolean") return bad("shape", `role-defs.${id}.can.${k} is true or false`);
      }
      const full = Object.hasOwn(BUILTIN, id) ? { ...BUILTIN[id].can, ...d.can } : d.can;
      const br = brokenNeed(full); if (br) return bad("needs", `role-defs.${id}: ${br[0]} needs ${br[1]}, which is off`, `turn ${br[1]} on too, or ${br[0]} off`);
    }
  }
  for (const id of Object.keys(isObj(prev) ? prev : {})) if (!Object.hasOwn(BUILTIN, id) && !Object.hasOwn(v, id)) { const n = held(id);
    if (n > 0) return bad("held", `${n} ${n === 1 ? "participant holds" : "participants hold"} ${id}; give them another role first`, "move them to another role (one batch: their roles:<id> and role-defs together)"); }
  return null;
}
/** Why this per-person `can` is refused, or null. */
export function checkCan(can, at) {
  if (!isObj(can)) return { code: "shape", reason: `${at}.can must be {<permission>: true|false}`, fix: `the permissions: ${PERMISSION_NAMES.join(", ")}` };
  for (const [k, x] of Object.entries(can)) {
    if (!Object.hasOwn(PERMISSIONS, k)) { const dym = guessSwitch(k); return { code: "schema", reason: `${at}.can: there is no permission '${k}'${dym.length ? `; did you mean '${dym[0]}'?` : ""}`, fix: `the permissions: ${PERMISSION_NAMES.join(", ")}`, didYouMean: dym }; }
    if (typeof x !== "boolean") return { code: "shape", reason: `${at}.can.${k} is true or false`, fix: "" };
  }
  return null;
}
/** A typo of a permission name: case-insensitive, prefix either way, else one or two edits. */
export function guessSwitch(k) {
  const x = String(k).toLowerCase(); const lev = (a, b) => { const d = Array.from({ length: b.length + 1 }, (_, j) => j);
    for (let i = 1; i <= a.length; i++) { let p = d[0]; d[0] = i; for (let j = 1; j <= b.length; j++) { const t = d[j]; d[j] = Math.min(d[j] + 1, d[j - 1] + 1, p + (a[i - 1] === b[j - 1] ? 0 : 1)); p = t; } } return d[b.length]; };
  return PERMISSION_NAMES.map((s) => { const y = s.toLowerCase(); return [s, y === x ? 0 : (x.length >= 3 && (y.startsWith(x) || x.startsWith(y))) ? 0.5 : lev(x, y)]; })
    .filter(([, d]) => d <= 2).sort((a, b) => a[1] - b[1]).slice(0, 3).map(([s]) => s);
}

/** The items of the person menu `me` sees for `them`. me/them: {id, rank, permissions: [..], role?, name?} (from
 *  effectiveOf); state: {muted?: bool, banned?: bool} by a moderator, and {hiddenByMe?: bool, mutedByMe?: bool}. Returns [{id, label}] in menu order, plus
 *  {id: 'rank-line', label, dim: true} when rank is the only reason nothing more shows. Never yourself beyond Mention
 *  (a public @name in chat). */
export function personActions(me, them, state = {}) {
  const out = [{ id: "mention", label: "Mention" }];
  if (!me || !them || me.id === them.id) return out;
  // everyone's, on everyone, whatever either's rank: done on my own device
  if (!state.hiddenByMe) out.push(state.mutedByMe ? { id: "unmute-for-me", label: "Unmute for me" } : { id: "mute-for-me", label: "Mute for me" });
  out.push(state.hiddenByMe ? { id: "unblock", label: "Unblock" } : { id: "block", label: "Block" });
  out.push({ id: "report", label: "Report…" });
  const has = (k) => (me.permissions ?? []).includes(k);
  const anyMod = MOD_POWERS.some(has) || has("grantRoles");
  const below = them.rank < me.rank;
  if (below) {
    if (WARN_POWERS.some(has)) out.push({ id: "warn", label: "Warn…" });
    if (has("mute")) out.push(state.muted ? { id: "unmute", label: "Unmute for everyone" } : { id: "mute", label: "Mute for everyone…" });
    if (has("kick")) out.push({ id: "kick", label: "Kick…" });
    if (has("ban")) out.push({ id: "ban", label: "Ban…" });
    if (has("grantRoles")) out.push({ id: "role", label: "Role ▸" });
  } else if (anyMod) out.push({ id: "rank-line", dim: true, label: `they hold ${roleWords(null, them.role ?? BASE, them.name)}; you can't act on equal or higher ranks` });
  if (MOD_POWERS.some(has)) out.push({ id: "history", label: "Moderation history" });
  return out;
}
/** A role id by this world's name for it; an id it doesn't define is itself. */
export const roleName = (worldComp, id) => roleDef(worldComp, id)?.name ?? id;
/** A role's label mid-sentence: a built-in's own name lowercased ("basic"), else as the world wrote it ("DJ"). `name`
 *  overrides the lookup. */
export const roleLabel = (worldComp, id, name = roleName(worldComp, id)) => Object.hasOwn(BUILTIN, id) && name === BUILTIN[id].name ? name.toLowerCase() : String(name);
/** A role in a sentence: "the basic role", or the world's label for it as the world wrote it ("the DJ role"). */
export const roleWords = (worldComp, id, name = roleName(worldComp, id)) => `the ${roleLabel(worldComp, id, name)} role`;
/** The roles `me` may give (grantRoles): ranked below me, holding only permissions I hold. An owner may give any role,
 *  owner included: ownership follows its own rule (the authority's seniority check), not this filter. */
export function grantableRoles(worldComp, me) {
  return rolesOf(worldComp).filter((r) => isOwner(me) ? true : r.rank < me.rank && PERMISSION_NAMES.every((k) => !r.can[k] || (me.permissions ?? []).includes(k)));
}
/** The badge a person's row shows: none for the basic role (the list doesn't shout), "guest" for someone
 *  without an account (whatever role guests get), else the role's name. {text, tone: 'owner'|'mod'|'role'|'guest'}. */
export function badgeOf(p) {
  if (!p) return null;
  if (p.anon) return { text: "guest", tone: "guest" };
  if (!p.role || isBase(p)) return null;
  return { text: roleLabel(null, p.role, p.name ?? p.role), tone: isOwner(p) ? "owner" : p.role === "moderator" ? "mod" : "role" };
}
