import { isObj } from "./is.js";

/** Q1: caption is a property of the SCREEN it captions, not a role switch (true = off the role list). */
export const CAPTION_ON_SCREENS = true;
export const OWNERS_FLY = true;
/** Q3: people without an account (guests) can't be set above the world's default role. */
export const GUESTS_AT_MOST_DEFAULT = true;
/** Q4: editWorld (sky, weather, grass, water, the card, spawn, bounds, fall) is a permission; false = those stay owner-only.
 *  The ground (the terrain, its named features, its sculpting) isn't among them: it takes build (antra 11-20; gate.js GROUND). */
export const EDIT_WORLD_PERMISSION = true;

export const MUTE_MAX_MIN = 7 * 24 * 60;
export const REASON_MAX = 500;

export const RANK = Object.freeze({ basic: 0, builder: 100, moderator: 200, owner: 255 });
/** What an id the world doesn't define stands at: below every rung, so it is never "more". Not a role. */
export const BELOW = -1;
/** The words for a lock's strength: who may lift it, by the role at that rank here, else "rank N and up" (display only). */
export const lockWord = (rank, wc = {}) => { if (rank >= RANK.owner) return "owners only";
  const r = rolesOf(wc).find((x) => x.rank === rank); return r ? `${r.name} and up` : `rank ${rank} and up`; };
export const BUILTIN_IDS = Object.freeze(["basic", "builder", "moderator", "owner"]);
/** A built-in's old name: a write naming it is refused, naming the new one; a reserved one (member) is rewritten instead (canonRoles). */
export const RENAMED_ROLES = Object.freeze({ visitor: "basic", member: "basic" });
/** The id a stored role id stands for: a reserved old name reads as its new name; anything else is itself. */
export const canonRole = (id) => (RESERVED_IDS.has(id) && Object.hasOwn(RENAMED_ROLES, id) ? RENAMED_ROLES[id] : id);
/** A who with its old role names read as their new ones (member → basic); anything else is itself. */
export const canonWho = (x) => (typeof x === "string" ? canonRole(x) : isObj(x) && Array.isArray(x.roles) ? { ...x, roles: [...new Set(x.roles.map(canonRole))] } : x);
const WHO_COMPS = new Set(["physics", "grabbable", "station"]);
/** A set's value with member written as basic in every role position, stored or typed (gate.js admit; PROTOCOL §7). */
export function canonRoles(id, comp, v) {
  if (!isObj(v)) return v;
  const who = (o) => (isObj(o) && o.who !== undefined ? { ...o, who: canonWho(o.who) } : o);
  if (id === "@world" && comp === "default-role") return { ...v, ...(v.role !== undefined ? { role: canonRole(v.role) } : {}), ...(v.guests !== undefined ? { guests: canonRole(v.guests) } : {}) };
  if (id === "@world" && comp.startsWith("roles:")) return v.role !== undefined ? { ...v, role: canonRole(v.role) } : v;
  if (id === "@world" && comp === "role-defs") { const out = {};   // both member and basic: basic wins wholesale (PROTOCOL §7)
    for (const [k, d] of Object.entries(v)) if (canonRole(k) === k || !Object.hasOwn(v, canonRole(k))) out[canonRole(k)] = d;
    return out; }
  if (WHO_COMPS.has(comp)) return who(v);
  if (comp === "reactions") return Object.fromEntries(Object.entries(v).map(([k, h]) => [k, who(h)]));
  return v;
}
/** The refusal's words for a role id that is an old name (or ""): a world's own role of a free old id is just its role. */
export const renamedRole = (wc, id) => (typeof id === "string" && Object.hasOwn(RENAMED_ROLES, id) && (RESERVED_IDS.has(id) || !roleDef(wc, id)) ? `; '${id}' is called ${RENAMED_ROLES[id]} now` : "");

const LIST = [
  ["build", "make things, and change or delete what you made; shape the ground; publish the world's blueprints", []],
  ["editOthers", "change or delete things other people made (undo still goes only along rank)", ["build"]],
  ...(EDIT_WORLD_PERMISSION ? [["editWorld", "change the world's look and layout: sky, weather, grass, water, the card, spawn points, bounds", ["build"]]] : []),
  ["generate", "add new models or pictures to the world's assets (the world's generation credit)", ["build"]],
  ["fly", "fly in this world", []],
  ["scripts", "install and edit scripts (they act with your rights)", ["build"]],
  ["pauseScripts", "pause or resume scripts whose sponsor ranks below you", []],
  ["mute", "mute someone's voice or chat for everyone, for a while (up to 7 days); warn them", []],
  ["kick", "remove someone now (they may come back at once); warn them", []],
  ["ban", "keep someone out, for days or until lifted; lift bans you may; warn them", ["kick"]],
  ["grantRoles", "give or take roles ranked below yours, with only permissions you hold", []],
  ["readChat", "read back what was said here before you arrived (the world's chat history)", []],
  ...(CAPTION_ON_SCREENS ? [] : [["caption", "caption a screen", []]]),
];
export const PERMISSIONS = Object.freeze(Object.fromEntries(LIST.map(([k, text, needs]) => [k, Object.freeze({ text, needs: Object.freeze(needs) })])));
export const PERMISSION_NAMES = Object.freeze(LIST.map(([k]) => k));
export const OWNER = "owner";
export const BASE = "basic";
export const isBase = (x) => canonRole(typeof x === "string" ? x : x?.role) === BASE;
export const isOwner = (x) => (typeof x === "string" ? x : x?.role) === OWNER;
export const MOD_POWERS = Object.freeze(["mute", "kick", "ban", "pauseScripts"]);
/** The powers that may warn (warn isn't a permission; the gentlest act comes with any of these). */
export const WARN_POWERS = Object.freeze(["mute", "kick", "ban"]);

const on = (...ks) => Object.freeze(Object.fromEntries(PERMISSION_NAMES.map((k) => [k, ks.includes(k)])));
export const BUILTIN = Object.freeze({
  basic:     Object.freeze({ name: "Basic",     rank: RANK.basic,     can: on() }),
  builder:   Object.freeze({ name: "Builder",   rank: RANK.builder,   can: on("build", "editOthers", "scripts") }),
  moderator: Object.freeze({ name: "Moderator", rank: RANK.moderator, can: on("build", "editOthers", "scripts", "pauseScripts", "mute", "kick", "ban", "grantRoles") }),
  owner:     Object.freeze({ name: "Owner",     rank: RANK.owner,     can: Object.freeze(Object.fromEntries(PERMISSION_NAMES.map((k) => [k, k === "fly" ? OWNERS_FLY : true]))) }),
});

export const CUSTOM_ID = /^[a-z][a-z0-9-]{0,23}$/;
/** Never a role id: member and guest say whether someone has an account, not what they may do (AGENTS.md Words). */
export const RESERVED_IDS = Object.freeze(new Set(["owner", "banned", "member", "guest"]));
/** A role a `who` may name: a built-in, or an id a world's owner could define (CUSTOM_ID, not a reserved word). Whether
 *  this world defines it is the authority's to say (roleDef). */
export const isRoleId = (x) => BUILTIN_IDS.includes(x) || (typeof x === "string" && CUSTOM_ID.test(x) && !RESERVED_IDS.has(x));

/** A `who`: what a thing admits. A role id (that rank or above), {permission: <name>} (anyone holding it,
 *  whatever their role is called) or {roles: [<id>…]} (exactly those roles; an owner always). The SHAPE is checked here;
 *  whether this world defines a named role is the authority's (checks.js). */
export function isWhoValue(x) {
  if (typeof x === "string") return isRoleId(x);
  if (!isObj(x)) return false; const ks = Object.keys(x);
  if (ks.length === 1 && ks[0] === "permission") return Object.hasOwn(PERMISSIONS, x.permission);
  if (ks.length === 1 && ks[0] === "roles") return Array.isArray(x.roles) && x.roles.length >= 1 && x.roles.length <= 16 && x.roles.every((r) => isRoleId(r));
  return false;
}
/** A stored who as it is read: member as basic; one naming another reserved word (guest) admits owners only (rights.js
 *  whoRank: never more people than it said); anything else that isn't a who is `dflt`. grabOf and bodyOf read through this. */
export const readWho = (x, dflt) => { const c = canonWho(x); return isWhoValue(c) ? c : namesReserved(c) ? OWNER : dflt; };
const namesReserved = (x) => (typeof x === "string" ? RESERVED_IDS.has(x) : isObj(x) && Array.isArray(x.roles) && x.roles.some((r) => RESERVED_IDS.has(r)));
/** A who in words: "anyone" (the base rung), "builders" (that rank and up), "anyone who may build", "crew or dj". */
export function whoWords(who) {
  if (typeof who === "string") return isBase(who) ? "anyone" : isOwner(who) ? "owners" : `${who}s and up`;
  if (isObj(who) && typeof who.permission === "string") return `anyone who may ${who.permission}`;
  if (isObj(who) && Array.isArray(who.roles)) return [...new Set(who.roles.map(canonRole))].join(" or ");
  return "anyone";
}
/** A world's role definitions: @world.role-defs (or {} ). */
export const defsOf = (wc) => (isObj(wc?.["role-defs"]) ? wc["role-defs"] : {});

/** A role by id in a world (its @world components `wc`): {id, name, rank, can, builtin, custom} or null if the world
 *  doesn't define it. Who may install scripts is each role's `scripts` permission. */
export function roleDef(wc, id) {
  id = canonRole(id); if (id === "owner") return { id, ...BUILTIN.owner, builtin: true };
  if (RESERVED_IDS.has(id)) return null;   // guest, banned: words, never roles, even if an old role-defs holds one
  const defs = defsOf(wc), at = (k) => (Object.hasOwn(defs, k) && isObj(defs[k]) ? defs[k] : null);
  const d = at(id) ?? at(Object.keys(RENAMED_ROLES).find((k) => k !== id && canonRole(k) === id));
  if (Object.hasOwn(BUILTIN, id)) {
    const b = BUILTIN[id]; const can = { ...b.can, ...(isObj(d?.can) ? pickPermissions(d.can) : {}) };
    return { id, name: typeof d?.name === "string" ? d.name : b.name, rank: b.rank, can, builtin: true, ...(d?.note ? { note: d.note } : {}) };
  }
  if (!d || !CUSTOM_ID.test(id) || !Number.isInteger(d.rank) || d.rank < 1 || d.rank > 254) return null;
  return { id, name: typeof d.name === "string" ? d.name : id, rank: d.rank, can: { ...on(), ...(isObj(d.can) ? pickPermissions(d.can) : {}) }, custom: true, ...(d.note ? { note: d.note } : {}) };
}
const pickPermissions = (can) => Object.fromEntries(Object.entries(can).filter(([k, v]) => Object.hasOwn(PERMISSIONS, k) && typeof v === "boolean"));

/** Every role a world has, highest rank first (owner first): what the grid and the role pickers list. */
export function rolesOf(wc) {
  const ids = [...BUILTIN_IDS, ...Object.keys(defsOf(wc)).filter((k) => !Object.hasOwn(BUILTIN, k) && !RESERVED_IDS.has(k))];
  return ids.map((id) => roleDef(wc, id)).filter(Boolean).sort((a, b) => b.rank - a.rank);
}
/** The rank a role id stands at here; an id the world doesn't define is -1 (never "more"). */
export const rankOfRole = (wc, id) => roleDef(wc, id)?.rank ?? BELOW;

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
export function roleIdOf(wc, id, { anon = false, owners = null } = {}) {
  if (!wc) return BASE;
  const dr = isObj(wc["default-role"]) ? wc["default-role"] : null;
  const newcomer = roleDef(wc, dr?.role)?.id ?? BASE;
  const r = roleDef(wc, isObj(wc[`roles:${id}`]) ? wc[`roles:${id}`].role : anon ? guestRoleOf(wc) : newcomer)?.id ?? BASE;
  const hasOwner = owners ?? Object.keys(wc).some((k) => k.startsWith("roles:") && isOwner(wc[k]));
  return !hasOwner && rankOfRole(wc, r) > RANK.basic ? BASE : r;
}
/** What a guest (no account) is here: default-role.guests when the world defines it, never owner, and (GUESTS_AT_MOST_DEFAULT)
 *  never above the default role; else the basic role (even where newcomers build). */
export function guestRoleOf(wc) {
  const dr = isObj(wc?.["default-role"]) ? wc["default-role"] : null; const g = roleDef(wc, dr?.guests)?.id;
  const newcomer = roleDef(wc, dr?.role)?.id ?? BASE;
  const above = (r) => GUESTS_AT_MOST_DEFAULT && rankOfRole(wc, r) > rankOfRole(wc, newcomer);
  if (!g || g === "owner" || above(g)) return BASE;
  return g;
}

/** A person's effective rights: {role, name, rank, can: {<permission>: bool}, permissions: [names on]}.
 *  Layered: the role's permissions, then default-role.can (for those holding it by default: no roles:<id>, not a guest), then the per-person `can`
 *  (last, like Discord's member overwrites), then closed over dependencies. Owners hold every permission; `can.fly: true`
 *  may still give an owner flight when OWNERS_FLY is off. */
export function effectiveOf(wc, id, opts = {}) {
  const role = roleIdOf(wc, id, opts); const def = roleDef(wc, role) ?? roleDef(wc, BASE);
  let can = { ...def.can };
  const entry = isObj(wc?.[`roles:${id}`]) ? wc[`roles:${id}`] : null;
  if (role === OWNER) { if (entry?.can?.fly === true) can.fly = true; }
  else {
    const dr = isObj(wc?.["default-role"]) ? wc["default-role"] : null;
    if (!entry && !opts.anon && isObj(dr?.can)) Object.assign(can, pickPermissions(dr.can));
    if (isObj(entry?.can)) Object.assign(can, pickPermissions(entry.can));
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
    // a world that already had a custom basic or guest isn't migrated (no hosted world runs this protocol yet): its next role-defs write is refused here or at the rank check
    if (RESERVED_IDS.has(id)) return bad("shape", `'${id}' can't name a role: ${[...RESERVED_IDS].join(", ")} are reserved words (guest and member say whether someone has an account)`, "pick another id for the role");
    if (!Object.hasOwn(BUILTIN, id) && !CUSTOM_ID.test(id)) return bad("shape", `'${id}' isn't a role id you can make: a–z first, then a–z, 0–9 and '-', up to 24${renamedRole(null, id)}`);
    if (!isObj(d)) return bad("shape", `role-defs.${id} must be {name, rank, can}`);
    for (const k of Object.keys(d)) if (!["name", "rank", "can", "note"].includes(k)) return bad("schema", `role-defs.${id}: unknown key '${k}'`, "a role is {name, rank, can, note?}");
    if (d.name !== undefined && !(typeof d.name === "string" && d.name.trim().length >= 1 && d.name.length <= 32)) return bad("shape", `role-defs.${id}.name is 1–32 characters`);
    if (d.note !== undefined && !(typeof d.note === "string" && d.note.length <= 120)) return bad("shape", `role-defs.${id}.note is up to 120 characters`);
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
  for (const id of Object.keys(isObj(prev) ? prev : {}).map(canonRole)) if (!Object.hasOwn(BUILTIN, id) && !Object.hasOwn(v, id)) { const n = held(id);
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
 *  effectiveOf); state: {muted?: bool, banned?: bool}. Returns [{id, label}] in menu order, plus
 *  {id: 'rank-line', label, dim: true} when rank is the only reason nothing more shows. Never yourself beyond Mention
 *  (a public @name in chat). */
export function personActions(me, them, state = {}) {
  const out = [{ id: "mention", label: "Mention" }];
  if (!me || !them || me.id === them.id) return out;
  const has = (k) => (me.permissions ?? []).includes(k);
  const anyMod = MOD_POWERS.some(has) || has("grantRoles");
  const below = them.rank < me.rank;
  if (below) {
    if (WARN_POWERS.some(has)) out.push({ id: "warn", label: "Warn…" });
    if (has("mute")) out.push(state.muted ? { id: "unmute", label: "Unmute" } : { id: "mute", label: "Mute…" });
    if (has("kick")) out.push({ id: "kick", label: "Kick…" });
    if (has("ban")) out.push({ id: "ban", label: "Ban…" });
    if (has("grantRoles")) out.push({ id: "role", label: "Role ▸" });
  } else if (anyMod) out.push({ id: "rank-line", dim: true, label: `they hold ${roleWords(null, them.role ?? BASE, them.name)}; you can't act on equal or higher ranks` });
  if (MOD_POWERS.some(has)) out.push({ id: "history", label: "Moderation history" });
  return out;
}
/** A role in a sentence: "the basic role", or the world's label for it ("the camper role"). `name` overrides the lookup. */
/** A role id by this world's name for it (an old member is basic's name); an id it doesn't define is itself. */
export const roleName = (wc, id) => roleDef(wc, id)?.name ?? canonRole(id);
export const roleWords = (wc, id, name = roleName(wc, id)) => `the ${String(name).toLowerCase()} role`;
/** The roles `me` may give (grantRoles): ranked below me, holding only permissions I hold. An owner may give any role,
 *  owner included: ownership follows its own rule (the authority's seniority check), not this filter. */
export function grantableRoles(wc, me) {
  return rolesOf(wc).filter((r) => isOwner(me) ? true : r.rank < me.rank && PERMISSION_NAMES.every((k) => !r.can[k] || (me.permissions ?? []).includes(k)));
}
/** The badge a person's row shows: none for the basic role (the list doesn't shout), "guest" for someone
 *  without an account (whatever role guests get), else the role's name. {text, tone: 'owner'|'mod'|'role'|'guest'}. */
export function badgeOf(p) {
  if (!p) return null;
  if (p.anon) return { text: "guest", tone: "guest" };
  if (!p.role || isBase(p)) return null;
  return { text: (p.name ?? p.role).toLowerCase(), tone: isOwner(p) ? "owner" : p.role === "moderator" ? "mod" : "role" };
}
