import { WORLDS_DIR } from "./config.ts";
import { serverBans, findBan, serverLocked, LOCKED_WHY } from "./moderation.ts";
import { isOperator } from "./operators.ts";
import { worldCaller } from "./auth.ts";
import { bearerOf } from "./caller.ts";
export { bearerOf };
import { directoryFor } from "./directory.ts";
import { accountAgeRefusal } from "./account-age.ts";
import { effectiveOf, isOwner, MOD_POWERS, roleLabel } from "../shared/protocol/roles.js";
import { isBanned } from "../shared/protocol/authority.js";
import { addressOf } from "./client-address.ts";
import { entryOf, accessModeOf, listedIn, timedGrants, leftWords, ACCESS_WARN_MS } from "../shared/protocol/access.js";
import { type World, type Client } from "./world.ts";
import { WORLD_NAME_RE } from "./limits.ts";
import { type OldWorld } from "./old-worlds.ts";
import { lookup, ownerIn, type IndexEntry, type AccessRead } from "./world-index.ts";
import { sha256 } from "../shared/protocol/hash.js";

/** Close code for "this world is not open to you": refused at join, or removed because access ended or changed.
 *  Clients don't redial it (4006 is moderation's; 4005 a refused join, retried only when its reason is "full"). */
export const ACCESS_CLOSE = 4010;
/** Close code for "there is nothing here YET": a spectator of a world nobody has founded. Not a refusal: clients redial
 *  it with their usual backoff, so an observer started early joins once the world exists. */
export const NOT_YET_CLOSE = 4011;
/** The one refusal for a world that doesn't exist and one this principal may not discover: the same bytes for both (no
 *  existence oracle, docs/decisions/LOG-VOCABULARY.md §F F-3). */
export const unavailable = (name: string) => ({ code: "world-unavailable", message: `No accessible world named ${name}.` });
/** Its close code, by what the joiner asked for (never by what exists): a watcher redials (an observer started before a
 *  founding gets in once the world exists), a body doesn't. */
export const unavailableClose = (watching: boolean) => (watching ? NOT_YET_CLOSE : 4005);

/** An identity as access control sees it. `account`: the account a credential proved (null = a guest); `actorId`: the world's
 *  opaque id for it (server/directory.ts); `trustedRenderer`: the renderers' credential (may watch anywhere, never
 *  embody); `addr`: a guest's hashed address (bans name it). */
export type Who = { account: string | null; actorId?: string | null; trustedRenderer?: boolean; addr?: string | null };
/** `mod`: an unloaded world's moderator log, read from disk with its access components (a loaded world's own log is the truth). */
export type WorldAccessInfo = { name: string; worldComp: Record<string, any>; label: string; world?: World; mod?: any[] };
export type EntryMode = "embody" | "watch";
export type Refusal = { code: number; reason: "banned" | "no-access" | "full" | "age" | "locked"; why: string; until?: number };

const worldCompOf = (w: World): Record<string, any> => (w.log?.live?.state?.().entities?.["@world"]?.c ?? {}) as Record<string, any>;

export function accessInfoOf(w: World): WorldAccessInfo { const worldComp = worldCompOf(w); return { name: w.name, worldComp, label: accessModeOf(worldComp), world: w }; }
/** open | public | signed-in | watch | invite-only — the label a listing shows. */
export function accessModeOfWorld(w: World): string { return accessModeOf(worldCompOf(w)); }

let loadedWorlds: () => Map<string, World> = () => new Map();
export function setLoadedWorlds(fn: () => Map<string, World>) { loadedWorlds = fn; }
const accessInfoOfRead = (name: string, r: AccessRead): WorldAccessInfo => ({ name, worldComp: r.worldComp, label: accessModeOf(r.worldComp), mod: r.mod });
const accessInfoOfEntry = (name: string, e: IndexEntry): WorldAccessInfo | null => (e.kind === "saved" && e.access ? accessInfoOfRead(name, e.access) : null);

/** A world's access info by name: the loaded world's, else the index's; null when there is no such saved world (missing, mid-swap,
 *  an old format, or a moderator log that can't be read). Every name makes the same index lookup. */
export function accessInfoFor(name: string): WorldAccessInfo | null {
  if (!WORLD_NAME_RE.test(name)) return null;
  const live = loadedWorlds().get(name), e = lookup(name, { loaded: !!live });
  if (e.kind === "case-conflict") return null;
  return live ? accessInfoOf(live) : accessInfoOfEntry(name, e);
}

function bypassOf(worldComp: Record<string, any>, account: string | null, actorId: string | null, now: number): { listed: boolean; bypass: boolean } {
  const eff = actorId ? effectiveOf(worldComp, actorId, { anon: !account }) : null;
  const listed = !!actorId && listedIn(worldComp, actorId, now);
  return { listed, bypass: isOperator(account) || (listed && (isOwner(eff) || MOD_POWERS.some((p: string) => eff?.permissions?.includes(p)))) };
}

/** May `who` be in this world — with a body, or watching? null = yes; else the refusal (code, reason, words).
 *  `here` (embodied joins only): how many bodies are in the world now, for access.max. */
export function entryFor(info: WorldAccessInfo, who: Who, mode: EntryMode, { now = Date.now(), here = null as number | null } = {}): Refusal | null {
  const { account, actorId, addr } = who;
  if (!isOperator(account)) {
    const off = !info.world && info.mod ? { mod: info.mod, now: () => now } : null;
    const bannedHere = (id: string) => info.world ? !!info.world.log?.bannedHere(id) : !!off && isBanned(off, id);
    const gb = findBan(serverBans, account, addr);
    const ban = gb ?? findBan(serverBans, account, addr, now, info.name) ?? (actorId && bannedHere(actorId) ? { by: "a moderator" } as any : null);
    if (ban) return { code: 4006, reason: "banned", why: `you are banned from ${gb ? "these worlds" : `"${info.name}"`}${ban.reason ? ` — ${ban.reason}` : ""}` };
  }
  const { listed, bypass } = bypassOf(info.worldComp, account, actorId ?? null, now);
  if (serverLocked() && !isOperator(account) && !listed && !who.trustedRenderer) return { code: ACCESS_CLOSE, reason: "locked", why: LOCKED_WHY };
  const e = entryOf(info.worldComp, { actor: actorId ?? undefined, anon: !account, bypass, trustedRenderer: !!who.trustedRenderer }, info.name, now);
  if (e.may === "none" || (mode === "embody" && e.may === "watch")) return { code: ACCESS_CLOSE, reason: "no-access", why: e.why ?? `"${info.name}" isn't open to you` };
  if (bypass) return null;
  const acc = info.worldComp.access && typeof info.worldComp.access === "object" ? info.worldComp.access : null;
  const age = acc && !who.trustedRenderer ? accountAgeRefusal({ world: info.name, minDays: acc.minAccountDays, account, anonymous: !account, now }) : null;
  if (age && !(mode === "watch" && acc?.watch === "anyone")) return { code: ACCESS_CLOSE, reason: "age", why: age };
  if (mode === "embody" && here != null && acc && Number.isInteger(acc.max) && here >= acc.max) return { code: 4005, reason: "full", why: `"${info.name}" is full (${acc.max} at once)` };
  return null;
}

/** May `who` learn that this world exists: its access rules show it to them (public or listed to them, a grant, a power that
 *  bypasses access restrictions). The one predicate behind /worlds, the join, /access and redial; anything else is `unavailable`. */
export function discoverable(info: WorldAccessInfo | null, who: Who | null, now = Date.now()): boolean {
  if (!info) return false;
  const { account = null, actorId = null } = who ?? {};
  if (isOperator(account)) return true;
  const { bypass } = bypassOf(info.worldComp, account, actorId, now);
  return entryOf(info.worldComp, { actor: actorId ?? undefined, anon: !account, bypass, trustedRenderer: !!who?.trustedRenderer }, info.name, now).may !== "none";
}
/** What `who` may be told about `name`: `available` (a saved world discoverable to them), `interrupted` (a conversion stopped
 *  mid-swap), `role-conflict` / `case-conflict`, or `old` (an older format), else `unavailable`, what a missing world gets.
 *  Decided from the access index (world-index.ts lookup: the same calls for every name, no world opened); the operator-only diagnoses
 *  go only to the operator and, for an old world, its recognised owner (world-index.ts ownerIn). `proven`: the account a credential
 *  proved, never a typed name. A Promise only while an old world's owners are still being read. */
export type WorldStatus = { kind: "available"; access: WorldAccessInfo } | { kind: "unavailable" } | { kind: "interrupted" } | { kind: "role-conflict"; ids: string[] }
  | { kind: "case-conflict"; siblings: string[] }
  | { kind: "old"; old: OldWorld; operator: boolean; owner: "bound" | "name" | null; ownerName?: string };
export function worldStatusFor(name: string, who: Who | null, proven: { account: string; name: string } | null = null): WorldStatus | Promise<WorldStatus> {
  const no: WorldStatus = { kind: "unavailable" };
  if (!WORLD_NAME_RE.test(name)) return no;
  const live = loadedWorlds().get(name), e = lookup(name, { loaded: !!live });
  const operator = isOperator(proven?.account ?? null);
  if (e.kind === "case-conflict") return operator ? { kind: "case-conflict", siblings: e.siblings } : no;   // operator-only so a hidden sibling's name never leaks to strangers
  const info = live ? accessInfoOf(live) : accessInfoOfEntry(name, e);
  if (info) return discoverable(info, who) ? { kind: "available", access: info } : no;
  if (e.kind === "interrupted") return operator ? { kind: "interrupted" } : no;
  if (e.kind === "role-conflict") return operator || (e.access && discoverable(accessInfoOfRead(name, e.access), who)) ? { kind: "role-conflict", ids: e.ids } : no;   // §7: told to whoever the world's access rules would show it to
  if (e.kind !== "old") return no;
  if (operator) return { kind: "old", old: e.old, operator, owner: null };
  const old = e.old;
  const asOwner = (): WorldStatus => { const o = ownerIn(e, proven); return o?.recognised ? { kind: "old", old, operator, owner: o.recognised, ownerName: o.owner } : no; };
  return e.ready && proven ? e.ready.then(asOwner, () => no) : asOwner();
}
/** May `who` at least watch this world (it is on their map, its reads answer)? */
export function visibleTo(info: WorldAccessInfo | null, who: Who | null, now = Date.now()): boolean {
  return discoverable(info, who, now) && entryFor(info!, who ?? { account: null }, "watch", { now }) === null;
}
/** What `who` may do in this world: enter | watch | none, with the refusal's words. */
export function youAt(info: WorldAccessInfo, who: Who | null): { you: "enter" | "watch" | "none"; why?: string; reason?: Refusal["reason"] } {
  const embody = entryFor(info, who ?? { account: null }, "embody");
  if (!embody || embody.reason === "full") return { you: "enter" };
  const watch = entryFor(info, who ?? { account: null }, "watch");
  return { you: watch ? "none" : "watch", why: embody.why, reason: embody.reason };
}

const HTTP_CALLER_POLICY = {
  allowSession: true,
  sessionScopes: ["worlds:join", "worlds:spectate"],
  allowAgentToken: true,
  allowAid1: true,
  aid1Kind: "agent" as const,
};

/** Who is asking, over HTTP: the session cookie the join takes (auth.ts worldCaller), or an `Authorization: Bearer`
 *  credential the join endpoint takes. Null = anonymous (a JOIN_TOKEN bearer proves the join token, not who). Never the URL:
 *  credentials in query strings end up in logs. The cookie wins here; the join and setup take an explicit credential over it. */
export function httpCaller(req: Request): Who | null {
  const r = worldCaller({ req }, HTTP_CALLER_POLICY);
  if (r.kind === "person" && r.account) return whoAccount(r.account);
  if (r.kind === "agent" && r.account && !r.isJoinToken) return whoAccount(r.account);
  return null;
}
/** The account and credential name an HTTP caller proves (httpCaller's, with the name an old world's owner check reads). */
export function httpProven(req: Request): { account: string; name: string } | null {
  const r = worldCaller({ req }, HTTP_CALLER_POLICY);
  if (r.kind === "person" && r.account) return { account: r.account, name: r.name ?? "" };
  if (r.kind === "agent" && r.account && !r.isJoinToken) return { account: r.account, name: r.name ?? "" };
  return null;
}
/** Who an `Authorization: Bearer` proves, ignoring any cookie: undefined when none is sent, null when it proves nobody. */
export function bearerCaller(req: Request): Who | null | undefined {
  const r = worldCaller({ req }, { allowAgentToken: true, allowAid1: true, aid1Kind: "agent" });
  if (!r.hasBearer) return undefined;
  if (r.kind === "agent" && r.account && !r.isJoinToken) return whoAccount(r.account);
  return null;
}
/** A request's hashed address (never kept raw), as a guest's ban names it: the upgrade and the HTTP reads hash alike. */
export const hashedAddress = (req: Request, srv?: Parameters<typeof addressOf>[1]) =>
  sha256(`eidoverse-addr:${addressOf(req, srv)}`).slice(0, 24);
/** Who a read is for: the caller, else a guest at their hashed address, so a guest's address ban holds at the reads. */
export function httpVisitor(req: Request, srv?: Parameters<typeof addressOf>[1]): Who {
  return httpCaller(req) ?? { account: null, addr: hashedAddress(req, srv) };
}
const whoAccount = (account: string): Who => ({ account, actorId: directoryFor(WORLDS_DIR).idOfSub(account) });

export function whoOf(c: Client): Who {
  return { account: c.account ?? null, actorId: c.actorId ?? null, trustedRenderer: !!c.trustedRenderer, addr: c.addr ?? null };
}

export type Expel = (w: World, target: Client, why: string, until?: number | null, code?: number) => void;

/** After a world's roles or access change: everyone who may no longer be here, as they are (embodied or watching), is
 *  removed with 4010 (4006 for a ban) and the reason. Aux legs go with their primary (expel reaps them). Capacity never removes anyone. */
export function settleAccess(w: World, expel: Expel, now = Date.now()) {
  if (!w.log) return;
  const info = accessInfoOf(w);
  for (const c of [...w.clients]) {
    if (c.superseded || (c.surface ?? "world") !== "world") continue;
    const r = entryFor(info, whoOf(c), c.spectator ? "watch" : "embody", { now });
    if (!r || r.reason === "full") continue;
    console.log(`[world:${w.name}] ${c.id} may no longer be here (${r.reason}): removed`);
    expel(w, c, r.reason === "no-access" ? `your access to "${w.name}" ended or changed — ${r.why}` : r.why, r.until ?? null, r.code === 4006 ? 4006 : ACCESS_CLOSE);
  }
}

const warned = new Set<string>();
/** Every ACCESS_SWEEP_MS (server.ts registers it; default 1 s, at least 250 ms): in each loaded world, tell anyone whose timed grant ends within five minutes,
 *  once; then the authority writes the ends that have passed (expire-roles), and whoever lost entry with them is
 *  removed. */
export function sweepAccess(worlds: Iterable<World>, expel: Expel, now = Date.now()) {
  for (const w of worlds) {
    if (!w.log) continue;
    const worldComp = worldCompOf(w);
    for (const g of timedGrants(worldComp)) {
      if (g.until - now > ACCESS_WARN_MS || g.until <= now) continue;
      const k = `${w.name}\u0000${g.actor}\u0000${g.until}`;
      if (warned.has(k)) continue;
      const closes = listedIn(worldComp, g.actor) && worldComp.access?.join === "listed";
      for (const c of w.clients) if (c.actorId === g.actor && (c.surface ?? "world") === "world")
        try { c.ws.send(JSON.stringify({ type: "notice", text: `your ${roleLabel(worldComp, g.role)} grant in "${w.name}" ends in ${leftWords(g.until, now).replace(" left", "")}${closes ? ` — this world admits only people listed, so you'll have to leave then` : ""}` })); warned.add(k); } catch { }
    }
    const ended = w.log.expireRoles();
    if (ended.length) console.log(`[world:${w.name}] timed grant(s) ended: ${ended.join(", ")}`);
    if (ended.length || timedGrants(worldComp).some((g: { until: number }) => g.until <= now)) settleAccess(w, expel, now);
  }
  if (warned.size > 4096) warned.clear();
}
