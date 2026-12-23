import * as R from "./roles.js";
import { isObj } from "./is.js";
/** The four access modes an owner picks between (World › access buttons), in this protocol's components. */
export const ACCESS_MODES = Object.freeze({
  open:          "anyone may come in, and build (newcomers are builders)",
  public:        "anyone may come in and play; building is for builders and above (newcomers hold the basic role)",
  watch:         "anyone may watch; only people listed here may come in",
  "invite-only": "only people listed here may come in or watch; the world is invisible to everyone else",
});
export const ACCESS_WARN_MS = 5 * 60_000;

const accessOf = (worldComp) => (isObj(worldComp?.access) ? worldComp.access : null);

/** Is `actor` LISTED here: a live roles:<actor> grant whose `until`, if any,
 *  hasn't passed at `now` (an ended grant is absent on every READ, before the authority's sweep writes its end).
 *  `now` null: no clock, until is not judged. */
export function listedIn(worldComp, actor, now = null) {
  const r = actor ? worldComp?.[`roles:${actor}`] : null;
  if (!(isObj(r) && typeof r.role === "string")) return false;
  return !(now != null && Number.isSafeInteger(r.until) && r.until <= now);
}

/** The world's access mode for everyone it doesn't list: open | public | signed-in | watch | invite-only. */
export function accessModeOf(worldComp) {
  const a = accessOf(worldComp);
  const join = a?.join ?? "anyone";
  if (join === "listed") return a.watch === "anyone" ? "watch" : "invite-only";
  if (join === "signed-in") return "signed-in";
  const dr = isObj(worldComp?.["default-role"]) ? worldComp["default-role"].role : null;
  return dr === "builder" ? "open" : "public";
}

/** What `who` may do in this world: "embody" (come in with a body), "watch" (no body), or "none", with the reason
 *  in words for a refusal. `who`: {actor?, anon? (no account), bypass? (an owner, a holder of a moderation power, an
 *  operator: they always get in), trustedRenderer? (the renderers' credential: may watch any world, never embody)}.
 *  Bans, account age and capacity are the server's (they need its moderator log, its clock and who is here). */
export function entryOf(worldComp, who = {}, worldName = "this world", now = null) {
  if (who.bypass) return { may: "embody" };
  if (who.trustedRenderer) return { may: "watch" };
  const a = accessOf(worldComp);
  const join = a?.join ?? "anyone";
  const w = `"${worldName}"`;
  const why = join === "signed-in" && who.anon ? `${w} is for signed-in people`
    : join === "listed" && !listedIn(worldComp, who.actor, now) ? `${w} isn't open to you; its owners decide who may come in, and asking again won't change that` : null;
  if (!why) return { may: "embody" };
  if (a?.watch === "anyone") return { may: "watch", why: `${why}; you may watch (spectate)` };
  return { may: "none", why };
}

/** The writes that set an access mode (a request's args, one per component: set, with the components' other fields kept).
 *  `worldComp` is the world's @world components now. → [{component, value}] */
export function accessModeWrites(mode, worldComp = {}) {
  if (!Object.hasOwn(ACCESS_MODES, mode)) return null;
  const { join: _j, watch: _w, ...keep } = accessOf(worldComp) ?? {};
  const dr = isObj(worldComp["default-role"]) ? worldComp["default-role"] : {};
  if (mode === "invite-only") return [{ component: "access", value: { ...keep, join: "listed" } }];
  if (mode === "watch") return [{ component: "access", value: { ...keep, join: "listed", watch: "anyone" } }];
  return [{ component: "access", value: { ...keep, join: "anyone" } },
    { component: "default-role", value: { ...dr, role: mode === "open" ? "builder" : R.BASE } }];
}

/** An access mode in words, its role names read from the world's registry (roles.js roleDef: an owner may rename a role). */
export function describeAccessMode(mode, worldComp = {}) {
  const newcomer = (d) => accessModeWrites(d, worldComp)?.find((x) => x.component === "default-role")?.value.role;
  const nm = (id) => R.roleDef(worldComp, id)?.name ?? id;
  if (mode === "open") return `anyone may come in: newcomers with an account get the ${nm(newcomer("open"))} role; guests start with the ${nm(R.BASE)} role unless the world sets default-role.guests`;
  if (mode === "public") return `anyone may come in and play: newcomers get the ${nm(newcomer("public"))} role; building is for ${nm(newcomer("open"))} and up`;
  return ACCESS_MODES[mode] ?? null;
}
/** What /access says to a word that isn't an access mode (it teaches the modes, it adds no aliases). */
export const unknownAccessMode = (word, worldComp = {}) => `'${word}' isn't an access mode. /access takes ${Object.keys(ACCESS_MODES).map((d) => `${d} (${describeAccessMode(d, worldComp)})`).join("; ")}. /access alone shows who can come in now`;

/** A duration as people type it ("30m", "2h", "1d", "1w", "90 min") → ms, or null. At most a year. */
export function durationMs(s) {
  const m = String(s ?? "").trim().toLowerCase().match(/^(\d+(?:\.\d+)?)\s*(m|min|mins|minutes?|h|hr|hrs|hours?|d|days?|w|wk|weeks?)$/);
  if (!m) return null;
  const n = Number(m[1]), u = m[2][0];
  const ms = n * (u === "m" ? 60_000 : u === "h" ? 3_600_000 : u === "d" ? 86_400_000 : 604_800_000);
  return ms > 0 && ms <= 366 * 86_400_000 ? Math.round(ms) : null;
}

/** Every timed grant here: [{actor, role, until}], soonest first. */
export function timedGrants(worldComp) {
  const out = [];
  for (const [k, v] of Object.entries(worldComp ?? {})) if (k.startsWith("roles:") && isObj(v) && Number.isSafeInteger(v.until)) out.push({ actor: k.slice(6), role: v.role, until: v.until });
  return out.sort((a, b) => a.until - b.until);
}

/** "12 min left" / "3 h left" / "until 2026-10-20"; "ended" once it has passed (a grant the sweep hasn't removed yet). */
export function leftWords(until, now) {
  const ms = until - now;
  if (ms <= 0) return "ended";
  if (ms < 3_600_000) return `${Math.max(1, Math.round(ms / 60_000))} min left`;
  if (ms < 2 * 86_400_000) return `${Math.round(ms / 3_600_000)} h left`;
  return `until ${new Date(until).toISOString().slice(0, 10)}`;
}
