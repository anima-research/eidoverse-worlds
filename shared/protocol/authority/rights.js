import { getPersonTags, getTagSetter, matchesWho } from "../../tags.js";
import * as R from "../roles.js";
import { CTX } from "./ctx.js";
import { cascadeOf, isE, opsQuiet, readback } from "./storage.js";
const RANK = R.RANK;
const wcOf = (st) => st.entities?.["@world"]?.c;
const ownersOf = (st) => { const c = st.entities?.["@world"]?.c ?? {}; return Object.keys(c).filter((k) => k.startsWith("roles:") && R.isOwner(c[k])); };
function roleOf(st, actor, anon = CTX.isAnon(actor)) {
  const c = wcOf(st); if (!c) return R.BASE;
  return R.roleIdOf(c, actor, { anon, owners: ownersOf(st).length > 0 });
}
/** Where a person stands on the ladder (a role the world doesn't define reads as the basic role). */
const rankOf = (st, actor, anon) => R.rankOfRole(wcOf(st), roleOf(st, actor, anon));
/** The rank a `who` field names (physics.who, grabbable.who, a handler's or a seat's who): a role the world doesn't
 *  define (a custom role since deleted) reads as owner, so a who never opens to more people than it said. */
const whoRank = (st, name) => R.roleDef(wcOf(st), name)?.rank ?? RANK.owner;
/** Does `who` admit `actor`? Absent: yes. A role id: that rank or above. {permission}: holds it (an owner
 *  holds every permission). {roles}: holds one of them, or is an owner. {people}: actor is listed (or is an owner);
 *  an unknown identity matches nobody. Anything else admits only owners, a who naming guest included (read through
 *  readWho, as grabOf and bodyOf read it: PROTOCOL §7). */
const admits = (st, actor, raw, anon) => {
  if (raw === undefined || raw === null) return true;
  const who = R.readWho(raw, R.OWNER);   // the one read of a stored who
  if (typeof who === "string") return rankOf(st, actor, anon) >= whoRank(st, who);
  const role = roleOf(st, actor, anon); if (R.isOwner(role)) return true;
  if (typeof who?.permission === "string") return effective(st, actor, anon)?.can?.[who.permission] === true;
  if (Array.isArray(who?.roles)) return who.roles.includes(role);
  if (Array.isArray(who?.people)) return typeof actor === "string" && who.people.includes(actor);
  return false;
};
/** Does `who` take this person? THE one reading of it: arrival places and future interactive components ask here. A role,
 *  {permission}, {roles}, {people}, or "tag:<pattern>". A tag counts only when somebody who may change `gateId`, the thing
 *  that asks, gave it (or the world itself did): otherwise anyone could tag themselves in. */
const actorMeetsWho = (w, st, actor, who, gateId) => {
  if (who === undefined || who === null) return true;
  if (typeof who === "string" && who.startsWith("tag:")) return typeof actor === "string" && !!actor && matchesWho(who, null, getTrustedTagsFor(w, st, actor, gateId));
  return admits(st, actor, who);
};
/** Whether `actor` may edit `targetId` under `st` (respects existence, owner, lock, build, editOthers). */
function canEditThing(w, st, actor, targetId) {
  if (!actor || !st?.entities || typeof targetId !== "string") return false;
  const role = roleOf(st, actor);
  if (targetId === "@world") {
    return R.isOwner(role) || effective(st, actor)?.can?.editWorld === true;
  }
  const ent = st.entities[targetId];
  if (!ent) return false; // nonexistent target (e.g. @person:...) can NEVER be edited
  if (R.isOwner(role)) return true;
  const lock = ent.c?.lock;
  if (lock && typeof lock === "object" && lock.by && lock.by !== actor) return false;
  const eff = effective(st, actor);
  if (!eff?.can?.build) return false;
  const creator = w ? madeBy(w, targetId) : null;
  if (creator && creator !== actor && !eff?.can?.editOthers) return false;
  return true;
}
/** Return only tags on `actorId` whose setter is trusted by `gateEntityId`
 *  (system-set, gate's own creator even if later demoted, or anyone who can edit `gateEntityId`). */
function getTrustedTagsFor(w, st, actorId, gateEntityId) {
  const tags = getPersonTags(w?.play, actorId);
  if (!tags.length) return tags;
  const gateCreator = w ? madeBy(w, gateEntityId) : null;
  return tags.filter((tag) => {
    const setter = getTagSetter(w?.play, actorId, tag);
    if (!setter) return true;
    if (gateCreator && setter === gateCreator) return true;
    return canEditThing(w, st, setter, gateEntityId);
  });
}
/** Effective rights {role, name, rank, can, permissions} (roles.js effectiveOf). */
const effective = (st, actor, anon = CTX.isAnon(actor)) => R.effectiveOf(wcOf(st) ?? {}, actor, { anon, owners: ownersOf(st).length > 0 });
const may = (st, actor, sw) => roleOf(st, actor) === "owner" ? (sw !== "fly" || effective(st, actor).can.fly) : effective(st, actor).can[sw] === true;
/** Does this identity hold any power that acts on people (mute, kick, ban, pauseScripts)? Opens the moderation log. */
const modHolder = (st, who) => R.MOD_POWERS.some((k) => may(st, who, k));
export const effectiveIn = (st, actor, { anon = false } = {}) => R.effectiveOf(wcOf(st) ?? {}, actor, { anon, owners: ownersOf(st).length > 0 });
/** The role the authority gives `actor` in a folded state (a view: what a client should be told it may do here). */
export const roleIn = (st, actor, { anon = false } = {}) => roleOf(st, actor, anon);
/** "you hold the builder role" (or the world's label for it): refusals name the role, never "you are basic". */
const youHold = (st, actor, anon) => `you hold ${R.roleWords(wcOf(st), roleOf(st, actor, anon))}`;
const isScriptActor = (a) => typeof a === "string" && a.startsWith("script:");
const inForce = (w, m) => !!m && (m.until === undefined || m.until > w.now());
const sinceLift = (recs, verb, lifts) => { let out = []; for (const m of recs) { if (lifts.includes(m.verb)) out = []; else if (m.verb === verb) out.push(m); } return out; };
const strongest = (a) => a.reduce((x, m) => (!x ? m : x.until === undefined ? x : m.until === undefined || m.until > x.until ? m : x), null);
const recsOf = (w, who) => w.mod.filter((m) => m.who === who);
/** The sanctions of one kind in force on `who` now, every one (a lift must be allowed over each). */
export function inForceOf(w, who, kind, recs = recsOf(w, who)) {
  const lifts = { ban: ["unban"], mute: ["unmute"] }[kind]; if (!lifts) return [];
  return sinceLift(recs, kind, lifts).filter((m) => inForce(w, m));
}
const banFrom = (w, who, recs) => strongest(inForceOf(w, who, "ban", recs));
const muteFrom = (w, who, channel, recs) => { const all = inForceOf(w, who, "mute", recs); if (!all.length) return null;
  const channels = [...new Set(all.flatMap((m) => m.channels ?? ["voice", "chat"]))];
  const a = channel ? all.filter((m) => (m.channels ?? ["voice", "chat"]).includes(channel)) : all; if (!a.length) return null;
  const top = strongest(a); return { ...top, channels, until: a.some((m) => m.until === undefined) ? undefined : Math.max(...a.map((m) => m.until)) }; };
/** The ban in force on `who` (the strongest record), or null. */
export const banOf = (w, who) => banFrom(w, who, recsOf(w, who));
export const isBanned = (w, who) => !!banOf(w, who);
/** The mute in force (channels: the union of every mute in force, until: the latest), or null; `channel` narrows it. */
export const muteOf = (w, who, channel) => muteFrom(w, who, channel, recsOf(w, who));
/** Everything in force now, per identity (the Moderation panel's Bans tab; the server's join and voice gates).
 *  One pass over the moderator log, so the server's sweep stays linear in it. */
export function sanctionsNow(w) {
  const by = new Map(); for (const m of w.mod) if (typeof m.who === "string") { let a = by.get(m.who); if (!a) by.set(m.who, (a = [])); a.push(m); }
  const out = {}; for (const [x, recs] of by) { const b = banFrom(w, x, recs), m = muteFrom(w, x, undefined, recs);
    if (b || m) out[x] = { ...(b ? { ban: b } : {}), ...(m ? { mute: m } : {}) }; }
  return out;
}
function entryBy(w, e) {
  const c = w.entries[e.cause];
  const by = isE(c) && c.kind === "request" ? c.actor : e.actor;
  if (isE(c) && c.kind === "request") { const b = readback(w, e.cause);
    if (b === null) return { seq: e.seq, by, rights: null };
    return { seq: e.seq, by, rights: b.capability?.author || (isScriptActor(c.actor) && b.sponsor) || by }; }
  return { seq: e.seq, by, rights: by };
}
function* backward(w, id) {
  if (w.touching) { const a = w.touching(id); for (let k = a.length - 1; k >= 0; k--) yield a[k]; return; }
  for (let i = w.entries.length - 1; i >= 0; i--) yield i;
}
const plainFolds = new WeakMap();
const bornShortcut = (st) => { if (!plainFolds.has(st)) { const d = st.diagnostics ?? [];
  plainFolds.set(st, d.every(([, c]) => String(c).startsWith("noop:")) ? new Set(d.filter(([, c]) => c === "noop:create-live").map(([, , x]) => x)) : null); } return plainFolds.get(st); };
export function creatorOf(w, id, comp) {
  if (comp === undefined && id !== "@world" && w.touching && w.state) { const st = w.state(), ent = st?.entities?.[id], plain = st?.status === "ok" && ent ? bornShortcut(st) : null;
    if (plain && !plain.has(id) && Number.isInteger(ent.born)) { const e = w.entries[ent.born]; if (isE(e) && e.kind === "change") return entryBy(w, e); } }
  let found = null, restored = false;
  for (const i of backward(w, id)) { const e = w.entries[i]; if (!isE(e) || e.kind !== "change") continue;
    const ops = opsQuiet(e); const fu = cascadeOf(e);
    for (let k = ops.length - 1; k >= 0; k--) { const o = ops[k]; if (o.id !== id) continue;
      if (o.op === "set" && fu.has(k)) { if (o.comp === comp) restored = true; continue; }
      if (o.op === "delete" && fu.has(k) && restored && comp !== undefined && (o.comp === comp || o.comp === undefined)) { restored = false; continue; }
      if (o.op === "set" && o.comp === comp) restored = false;
      if (comp === undefined) { if (o.op === "create") return entryBy(w, e); if (o.op === "delete" && o.comp === undefined) return null; continue; }
      if (o.op === "set" && o.comp === comp) found = e;
      else if ((o.op === "delete" && (o.comp === comp || o.comp === undefined)) || o.op === "create") return found && entryBy(w, found); } }
  return found && entryBy(w, found);
}
export function lastSetterOf(w, id, comp) {
  let restored = false;
  for (const i of backward(w, id)) { const e = w.entries[i]; if (!isE(e) || e.kind !== "change") continue;
    const ops = opsQuiet(e); const fu = cascadeOf(e);
    for (let k = ops.length - 1; k >= 0; k--) { const o = ops[k]; if (o.id !== id || o.comp !== comp || o.op === "create") continue;
      if (fu.has(k)) { if (o.op === "set") { restored = true; continue; } if (restored) { restored = false; continue; } }
      return { ...entryBy(w, e), deleted: o.op === "delete" }; } }
  return null;
}
/** A lock's strength: the rank its setter holds NOW, at least builder (a translated lock's setter is the person whose old
 *  entry last wrote `lock` in the translation); a lock with no known setter (the system's, say) is builder-strength. A world with no owner caps it at the basic role, the rank everyone holds there (§7: no lockout). */
export function lockStrength(w, st, id) { const by = lastSetterOf(w, id, "lock"); const s = by && !by.deleted && by.rights ? Math.max(R.RANK.builder, rankOf(st, by.rights)) : R.RANK.builder;
  return ownersOf(st).length ? s : R.RANK.basic; }
const madeBy = (w, id) => creatorOf(w, id)?.by ?? null;

const RESERVED = new Set(["system", "sim", "world"]);

export { RANK, RESERVED, actorMeetsWho, admits, backward, banFrom, canEditThing, getTrustedTagsFor, effective, entryBy, inForce, isScriptActor, madeBy, may, modHolder, muteFrom, ownersOf, rankOf, recsOf, roleOf, sinceLift, strongest, wcOf, whoRank, youHold };
