import { isIdentity } from "../fold.js";
import * as R from "../roles.js";
import { canonRoles } from "../old-roles.js";
import { CTX } from "./ctx.js";
import { refuse, said } from "./refuse.js";
import { isE, opsQuiet } from "./storage.js";
import { banOf, effective, entryBy, inForceOf, may, modHolder, rankOf, roleOf, sanctionsNow, wcOf, youHold } from "./rights.js";

const reasonOf = (a) => (typeof a.reason === "string" && a.reason.trim() ? { reason: a.reason.slice(0, R.REASON_MAX) } : {});
function minutesUntil(w, actor, minutes, { cap, what, required = false }) {
  if (minutes === undefined) { if (required) refuse("shape", `${what} needs minutes (how long)`, `e.g. minutes: 5, 60 or 1440 (at most ${cap})`); return undefined; }
  if (!(typeof minutes === "number" && Number.isFinite(minutes) && minutes > 0)) refuse("shape", `${what}: minutes is a number above 0`, "");
  if (minutes > cap && roleOf(w.state(), actor) !== "owner") refuse("bounds", `${what} lasts at most ${cap} minutes (owners may go longer)`, `minutes: ${cap} or less`);
  return Math.floor(w.now() + minutes * 60000);
}
function personAct(w, actor, a, verb, powers, { noOwner } = {}) {
  const st = w.state();
  if (!isIdentity(a.who)) refuse("shape", `${verb} {who}: an identity (u-…); whois {name} finds it`, "", {});
  const me = effective(st, actor);
  if (!powers.some((k) => me.can[k])) refuse("rights", `${verb === "ban" ? "banning" : verb === "kick" ? "kicking" : verb === "warn" ? "warning someone" : "muting someone"} needs ${powers.length > 1 ? `one of ${powers.join(", ")}` : powers[0]}; you hold ${R.roleWords(wcOf(st), me.role)}`, "ask a moderator or an owner", { needs: powers.join("|") });
  if (a.who === actor) refuse("rank", `you can't ${verb} yourself`, "");
  const them = roleOf(st, a.who, CTX.isAnon(a.who));
  if (noOwner && them === "owner") refuse("rights", `${said(a.who)} is an owner here; an owner can't be ${noOwner}`, "if they were made owner after you, demote them first (set roles:<them>); a more senior owner must act otherwise");
  const tr = rankOf(st, a.who, CTX.isAnon(a.who));
  if (tr >= me.rank) refuse("rank", `${said(a.who)} holds ${R.roleWords(wcOf(st), them)} and you hold ${R.roleWords(wcOf(st), me.role)}; you can't act on equal or higher ranks`, "ask someone ranked above them", { needs: "rank" });
  if (a.reason !== undefined && (typeof a.reason !== "string" || a.reason.length > R.REASON_MAX)) refuse("shape", `reason is text, up to ${R.REASON_MAX} characters`, "");
  return { target: { role: them, rank: tr } };
}
function personLift(w, actor, a, verb, recs, { strict, power = verb }) {
  const st = w.state(); if (!isIdentity(a.who)) refuse("shape", `un${verb} {who}`, "");
  if (!may(st, actor, power) && roleOf(st, actor) !== "owner") refuse("rights", `lifting a ${verb} needs ${power}; ${youHold(st, actor)}`, "ask a moderator or an owner", { needs: power });
  if (a.who === actor) refuse("rank", `you can't lift a ${verb} on yourself`, "ask someone ranked above whoever made it");
  const inForce = Array.isArray(recs) ? recs : recs ? [recs] : [];
  for (const rec of inForce) {
  if (roleOf(st, actor) === "owner" || rec.actor === actor) continue;
  const mine = rankOf(st, actor), theirs = rankOf(st, rec.actor);
  if (strict ? mine <= theirs : mine < theirs) refuse("rank", `${said(rec.actor)} (${R.roleWords(wcOf(st), roleOf(st, rec.actor))}) made this ${verb}; only they, an owner${strict ? ", or someone who outranks them" : ", or someone at their rank or above"} may lift it`, `ask ${said(rec.actor)} or an owner`, { by: rec.actor });
  }
  return inForce.length > 0;
}
const MOD_VERBS = {
  warn: (w, actor, a) => { const t = personAct(w, actor, a, "warn", R.WARN_POWERS);
    if (typeof a.reason !== "string" || !a.reason.trim()) refuse("shape", "warn {who, reason}: a warning says why", "e.g. warn {who, reason: 'please keep it friendly'}");
    w.appendMod({ actor, verb: "warn", who: a.who, reason: a.reason.slice(0, R.REASON_MAX) }); return { ok: true, warned: a.who, ...t, logged: "moderator log" }; },
  mute: (w, actor, a) => { const t = personAct(w, actor, a, "mute", ["mute"]);
    const ch = a.channels ?? ["voice", "chat"];
    if (!Array.isArray(ch) || !ch.length || ch.some((c) => c !== "voice" && c !== "chat") || new Set(ch).size !== ch.length) refuse("shape", "mute.channels is ['voice'], ['chat'] or both", "leave it out for both");
    const until = minutesUntil(w, actor, a.minutes, { cap: R.MUTE_MAX_MIN, what: "a mute", required: true });
    w.appendMod({ actor, verb: "mute", who: a.who, channels: ch, until, ...reasonOf(a) }); return { ok: true, muted: a.who, channels: ch, until, ...t, logged: "moderator log" }; },
  unmute: (w, actor, a) => { if (!personLift(w, actor, a, "mute", inForceOf(w, a.who, "mute"), { strict: true })) return { ok: true, unmuted: a.who, recorded: false, note: `${said(a.who)} has no mute in force here: there was nothing to lift` };
    w.appendMod({ actor, verb: "unmute", who: a.who }); return { ok: true, unmuted: a.who }; },
  kick: (w, actor, a) => { const t = personAct(w, actor, a, "kick", ["kick"], { noOwner: "kicked" });
    if (a.minutes !== undefined) refuse("shape", "a kick has no length: it removes them now and they may come back at once", "to keep them out for a while, ban {who, days, reason}");
    w.appendMod({ actor, verb: "kick", who: a.who, ...reasonOf(a) }); return { ok: true, kicked: a.who, ...t, logged: "moderator log" }; },
  ban: (w, actor, a) => { const t = personAct(w, actor, a, "ban", ["ban"], { noOwner: "banned" });
    if (a.days !== undefined && !(typeof a.days === "number" && a.days > 0 && a.days <= 3650)) refuse("shape", "ban.days is a number of days (more than 0)", "leave it out for a ban until lifted");
    const until = a.days === undefined ? undefined : Math.floor(w.now() + a.days * 86400000);
    w.appendMod({ actor, verb: "ban", who: a.who, ...(until !== undefined ? { until } : {}), ...reasonOf(a) }); return { ok: true, banned: a.who, ...(until !== undefined ? { until } : { until: null }), ...t, logged: "moderator log" }; },
  unban: (w, actor, a) => { if (!isIdentity(a.who)) refuse("shape", "unban {who}", "");
    const op = !!CTX.operator && CTX.operator === actor;
    if (!op && !personLift(w, actor, a, "ban", inForceOf(w, a.who, "ban"), { strict: true })) return { ok: true, unbanned: a.who, recorded: false, note: `${said(a.who)} has no ban in force here: there was nothing to lift` };
    w.appendMod({ actor, verb: "unban", who: a.who, ...(op ? { operator: true } : {}) }); return { ok: true, unbanned: a.who, ...(op ? { operator: true } : {}) }; },
  modlog: (w, actor, a) => { const st = w.state(); if (!modHolder(st, actor) && roleOf(st, actor) !== "owner") refuse("rights", "the moderation log is for people who hold a moderation power (mute, kick, ban or pauseScripts)", "ask a moderator", { needs: "mute|kick|ban|pauseScripts" });
    const lim = Math.max(1, Math.min(200, a.limit ?? 50)); const before = a.before ?? Infinity;
    const rows = w.mod.map((m, i) => ({ ...m, at: i, src: "mod" }));
    const atWorld = w.touching ? w.touching("@world") : null;
    for (let k = 0, n = atWorld ? atWorld.length : w.entries.length; k < n; k++) { const i = atWorld ? atWorld[k] : k; const e = w.entries[i]; if (!isE(e) || e.kind !== "change") continue;
      for (const o of opsQuiet(e)) if (o.id === "@world" && String(o.comp ?? "").startsWith("roles:")) { const v = canonRoles(o.id, o.comp, o.value);   // as the fold reads it (an old member is basic)
        rows.push({ ts: e.ts, actor: entryBy(w, e).by, verb: "role", who: o.comp.slice(6), role: o.op === "delete" ? null : v?.role ?? null, ...(v?.can ? { can: v.can } : {}), seq: i, src: "log" }); } }
    const all = rows.filter((r) => (a.who === undefined || r.who === a.who) && r.ts < before).sort((x, y) => y.ts - x.ts || (y.at ?? y.seq) - (x.at ?? x.seq));
    let page = all.slice(0, lim);
    if (all.length > lim && all[lim].ts === all[lim - 1].ts) { const t = all[lim - 1].ts, k = page.findIndex((r) => r.ts === t); page = k > 0 ? page.slice(0, k) : all.filter((r) => r.ts === t); }
    const out = page.map((r) => ({ ...r, by: said(r.actor), name: typeof r.who === "string" ? said(r.who) : undefined, ...(r.until !== undefined ? { inForce: r.until > w.now() } : {}) }));
    return { ok: true, records: out, ...(all.length > page.length ? { next: out.at(-1).ts, more: "send before: next for older" } : {}) }; },
  bans: (w, actor) => { const st = w.state(); if (!modHolder(st, actor) && roleOf(st, actor) !== "owner") refuse("rights", "the ban list is for people who hold a moderation power", "ask a moderator", { needs: "mute|kick|ban|pauseScripts" });
    const byName = (m) => (m && m.actor ? { ...m, by: said(m.actor) } : m);
    const now = Object.entries(sanctionsNow(w)).map(([who, x]) => ({ who, name: said(who), role: roleOf(st, who), ...Object.fromEntries(Object.entries(x).map(([k, m]) => [k, byName(m)])) }));
    const ended = []; const seen = new Set(); for (let i = w.mod.length - 1; i >= 0; i--) { const m = w.mod[i]; if (m.verb !== "ban" || seen.has(m.who)) continue; seen.add(m.who); if (!banOf(w, m.who)) ended.push({ ...byName(m), name: said(m.who) }); }
    return { ok: true, now, ended: ended.slice(0, 100) }; },
};
export { MOD_VERBS };
