import { existsSync, readFileSync, writeFileSync, renameSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { JtiCache, type Aid1Payload } from "./aid1.ts";
import { ROOT, JOIN_TOKEN, RENDERER_TOKEN } from "./config.ts";
import { writePrivate } from "./fs-util.ts";
import { readTokenRegistry } from "../mcpl/token-registry.ts";
import {
  resolveCaller, sessionIdOf, type IdentitySession,
  type CallerInput, type CallerPolicy, type ResolvedCaller,
} from "./caller.ts";
export { sessionIdOf, type IdentitySession };

import { IDENTITY_ISSUER_KEY, IDENTITY_ISSUER, IDENTITY_AUDIENCE } from "./aid1-issuer.ts";
export { IDENTITY_ISSUER_KEY, IDENTITY_ISSUER, IDENTITY_AUDIENCE };
export const IDENTITY_LOGIN_URL = process.env.IDENTITY_LOGIN_URL ?? process.env.HN_LOGIN_URL ?? `https://${IDENTITY_ISSUER}/login?audience=${IDENTITY_AUDIENCE}`;
export const IDENTITY_REQUIRE_LOGIN = (process.env.IDENTITY_REQUIRE_LOGIN ?? process.env.HN_REQUIRE_LOGIN) === "1";
export const SESSION_TTL_MS = 12 * 60 * 60_000;

/** Bind resolveCaller to this world server's live session map, agent token registry, aid1 config, and join tokens. */
export function worldCaller(input: CallerInput, policy: CallerPolicy): ResolvedCaller {
  return resolveCaller(input, {
    sessions: identitySessions,
    agentTokens,
    aid1: IDENTITY_ISSUER_KEY ? { issuerKey: IDENTITY_ISSUER_KEY, iss: IDENTITY_ISSUER, aud: IDENTITY_AUDIENCE, requireScopes: ["worlds:join"] } : undefined,
    joinToken: JOIN_TOKEN,
    rendererToken: RENDERER_TOKEN,
  }, policy);
}

/** Verify a forwarded aid1 credential at a join-scoped endpoint (ws join, upload) and hand back the identity it vouches
 *  for. The MCPL server (its own process and IDENTITY_* env) shares resolveCaller/aid1Slug and keeps its own store. */
export function aid1JoinIdentity(tok: string): { slug: string; payload: Aid1Payload } | null {
  return worldCaller({ token: tok }, { allowAid1: true, aid1Kind: "any" }).aid1;
}

/** The account an agent credential proves, the one derivation every endpoint uses (account shapes: server/directory.ts header):
 *  null = no credential; `refused` = one was given and isn't a verified agent's. */
export function accountOf(tok: string): { account: string; name: string } | { refused: string } | null {
  if (!tok) return null;
  const r = worldCaller({ token: tok }, { allowAgentToken: true, allowAid1: true, aid1Kind: "agent" });
  if (r.kind === "agent" && r.account && r.name) return { account: r.account, name: r.name };
  return { refused: r.refused ?? "that agent credential didn't verify" };
}

export const identitySessions = new Map<string, IdentitySession>();
export const usedSessionJtis = new JtiCache();
export function sessionFromCookie(cookie: string | null): IdentitySession | null {
  return worldCaller({ cookie }, { allowSession: true }).session;
}

/** The session a request's cookie proves: only from this server's own page (Sec-Fetch-Site same-origin; a sibling subdomain
 *  is refused too), or with no fetch metadata (a native client). */
export function sessionOfRequest(req: Request): IdentitySession | null {
  return worldCaller({ req }, { allowSession: true }).session;
}

/** A browser upgrade from a page that isn't this server's (cross-site WebSocket hijacking): Sec-Fetch-Site decides when sent;
 *  else the Origin must equal ownOrigin exactly. No Origin: a native client. */
export function crossSiteUpgrade(req: Request): boolean {
  const site = req.headers.get("sec-fetch-site"); if (site !== null) return site !== "same-origin";
  const origin = req.headers.get("origin"); if (origin === null) return false;
  try { return new URL(origin).origin !== ownOrigin(req); } catch { return true; }   // "null" (an opaque origin) too
}
/** This server's one public origin (scheme, host, port): IDENTITY_NATIVE_ORIGIN (or legacy HN_NATIVE_ORIGIN) when set (behind a proxy), else the request's own.
 *  Throws when that isn't an http(s) URL: a scheme-less "localhost:8940" has the opaque origin "null", which a chrome-extension://
 *  Origin shares, so both callers (crossSiteUpgrade, native-login) read a throw as no origin of ours. */
export function ownOrigin(req: Request): string {
  const conf = process.env.IDENTITY_NATIVE_ORIGIN ?? process.env.HN_NATIVE_ORIGIN, url = new URL(req.url);
  const own = new URL(conf || `${url.protocol}//${req.headers.get("host") ?? url.host}`).origin;
  if (!/^https?:\/\//.test(own)) throw new TypeError(`IDENTITY_NATIVE_ORIGIN is not an http(s) origin: ${conf}`);
  return own;
}

const SESSIONS_FILE = resolve(process.env.SESSIONS_PATH ?? process.env.IDENTITY_SESSIONS_FILE ?? process.env.HN_SESSIONS_FILE ?? join(ROOT, ".sessions.json"));
export function saveSessions() {
  try {
    const live = [...identitySessions].filter(([, s]) => s.exp > Date.now());
    writePrivate(SESSIONS_FILE, JSON.stringify(Object.fromEntries(live)));
  } catch (e) { console.log(`[auth] session save failed: ${e}`); }
}
try {
  if (existsSync(SESSIONS_FILE)) {
    const raw = JSON.parse(readFileSync(SESSIONS_FILE, "utf8")) as Record<string, IdentitySession>;
    for (const [sid, s] of Object.entries(raw)) {
      if (/^[a-f0-9]{64}$/.test(sid) && s.exp > Date.now()) identitySessions.set(sid, s);
    }
    if (identitySessions.size) console.log(`[auth] restored ${identitySessions.size} live session(s)`);
    const odd = [...identitySessions.values()].filter((s) => !String(s.sub).startsWith("human:"));
    if (odd.length) console.log(`[auth] ${odd.length} session(s) refused (sub isn't human:…; proves nobody; kept on disk until it expires): ${odd.map((s) => s.name).join(", ")}`);
  }
} catch (e) { console.log(`[auth] session restore failed (starting empty): ${e}`); }

const ENROLMENT_ID = /^[a-z0-9][a-z0-9_-]{0,31}$/;
export const AGENT_TOKENS_PATH = resolve(process.env.AGENT_TOKENS_PATH ?? join(ROOT, "mcpl", "tokens.json"));
const AGENT_TOKENS_EXAMPLE = resolve(process.env.MCPL_TOKENS_EXAMPLE ?? join(ROOT, "mcpl", "tokens.example.json"));
let agentTokCache: { mtime: string; byToken: Map<string, string>; names: Set<string>; bySub: Map<string, string> } | null = null;
export function agentTokens() {
  let mtime = "";
  try {
    const stamp = (p: string) => { try { const st = statSync(p); return `${st.mtimeMs}/${st.ctimeMs}/${st.size}/${st.mode}`; } catch (e) { return (e as NodeJS.ErrnoException).code === "ENOENT" ? 0 : `!${(e as NodeJS.ErrnoException).code}`; } };
    const live = stamp(AGENT_TOKENS_PATH); mtime = `${live}:${stamp(AGENT_TOKENS_EXAMPLE)}`;
    if (!agentTokCache || agentTokCache.mtime !== mtime) {
      const byToken = new Map<string, string>();
      const names = new Set<string>();
      const bySub = new Map<string, string>();
      if (live) {
        const raw = JSON.parse(readFileSync(AGENT_TOKENS_PATH, "utf8")) as Record<string, { id?: string; subs?: string[] }>;
        if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("not an object of tokens");
        const accepted = readTokenRegistry(AGENT_TOKENS_PATH, AGENT_TOKENS_EXAMPLE);
        const entries = Object.entries(raw).filter(([, v]) => typeof v?.id === "string" && v.id);
        const spellings = new Map<string, Set<string>>(); for (const [, v] of entries) { const k = v.id!.toLowerCase(); spellings.set(k, (spellings.get(k) ?? new Set()).add(v.id!)); }
        const refused: string[] = [];
        for (const [tok, v] of entries) {
          const id = v.id!; names.add(id.toLowerCase());
          if (!ENROLMENT_ID.test(id.toLowerCase()) || spellings.get(id.toLowerCase())!.size > 1) { refused.push(id); continue; }
          for (const s of v.subs ?? []) if (typeof s === "string") bySub.set(s, id);
          if (Object.hasOwn(accepted, tok)) byToken.set(tok, id);
        }
        if (refused.length) console.error(`[perm] ${AGENT_TOKENS_PATH}: ${refused.length} enrolment(s) refused (an id must match ${ENROLMENT_ID.source} lowercased, and no other id may differ from it only in case): ${refused.map((i) => JSON.stringify(i)).join(", ")}`);
      }
      agentTokCache = { mtime, byToken, names, bySub };
    }
  } catch (e) {
    console.error(`[perm] ${AGENT_TOKENS_PATH} unreadable:`, (e as Error).message);
    agentTokCache = { mtime, byToken: new Map(), names: agentTokCache?.names ?? new Set(), bySub: new Map() };
  }
  return agentTokCache;
}
