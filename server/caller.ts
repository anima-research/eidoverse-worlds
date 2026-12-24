// server/caller.ts — the ONE "who is this caller?" module for both the world server (HTTP + WS) and the MCPL server.
// Pure: zero imports from server/config.ts or server/auth.ts, so mcpl/net-server.ts and unit tests import it without
// creating WORLDS_DIR/OPT_DIR or loading .sessions.json.
import { verifyToken, aid1Slug, type Aid1Payload } from "./aid1.ts";

export type IdentitySession = {
  sub: string;
  name: string;
  scopes: string[];
  claims?: Record<string, unknown>;
  exp: number;
  native?: true;
  nativeWorld?: string;
};

/** The session id an `ew_sess` cookie carries, or null. */
export const sessionIdOf = (cookie: string | null): string | null =>
  /(?:^|;\s*)ew_sess=([a-f0-9]{64})/.exec(cookie ?? "")?.[1] ?? null;

/** Whether an HTTP request carries an `Authorization: Bearer ...` header (even if malformed or empty). */
export const hasBearerHeader = (req: Request): boolean =>
  /^Bearer\b/i.test(req.headers.get("authorization") ?? "");

/** The token an `Authorization: Bearer <token>` header carries (RFC 6750; the scheme in any case), else "". */
export const bearerOf = (req: Request): string =>
  /^Bearer\s+(\S+)$/i.exec(req.headers.get("authorization") ?? "")?.[1] ?? "";

/** The `?token=` query parameter (only read by doors whose policy explicitly sets `allowQueryToken`). */
export const queryTokenOf = (url: URL | string): string => {
  const u = typeof url === "string" ? new URL(url, "http://localhost") : url;
  return u.searchParams.get("token") ?? "";
};

export type CallerInput = {
  req?: Request;
  url?: URL | string;
  cookie?: string | null;
  sid?: string | null;
  token?: string | null;
  skipFetchSiteCheck?: boolean;
};

export type AgentTokenIndex = {
  byToken: Map<string, string>;
  bySub?: Map<string, string>;
};

export type Aid1Config = {
  issuerKey: string;
  iss: string;
  aud: string;
  requireScopes?: string[];
};

export type CallerStore<TMcpl = unknown> = {
  sessions?: Map<string, IdentitySession>;
  agentTokens?: () => AgentTokenIndex;
  lookupMcplToken?: (tok: string) => TMcpl | undefined;
  aid1?: Aid1Config;
  joinToken?: string;
  rendererToken?: string;
  now?: () => number;
};

export type CallerPolicy = {
  allowSession?: boolean;
  /** Session must carry at least one of these scopes (when set). */
  sessionScopes?: string[];
  allowAgentToken?: boolean;
  allowAid1?: boolean;
  /** "agent": require aid1 payload.kind === "agent"; "any": accept any verified aid1 with required scopes. */
  aid1Kind?: "agent" | "any";
  allowJoinToken?: boolean;
  allowRendererToken?: boolean;
  allowQueryToken?: boolean;
  /** "session-first" (default): cookie > agent > key; "bearer-first": a present Bearer header suppresses cookie fallback. */
  precedence?: "session-first" | "bearer-first";
};

export type ResolvedCaller<TMcpl = unknown> = {
  kind: "person" | "agent" | "key" | "renderer" | "anonymous";
  /** Stable identity key for samePrincipal / principalStillHolds comparisons, or null for anonymous. */
  principal: string | null;
  /** Account string (`human:...`, `agent:token:...`, `aid1:iss:sub`), or null for key/renderer/anonymous. */
  account: string | null;
  /** Credential display name or enrolled agent id / aid1 slug, or null. */
  name: string | null;
  /** Live session object (resolve again after any await; never cache across awaits). */
  session: IdentitySession | null;
  /** Session id when a session matched. */
  sid: string | null;
  /** Verified aid1 identity when aid1 matched. */
  aid1: { slug: string; payload: Aid1Payload } | null;
  /** Enrolled agent id from tokens.json when matched directly. */
  enrolledAgent: string | null;
  /** MCPL token-registry entry when lookupMcplToken matched. */
  mcplAuth?: TMcpl;
  /** True when the supplied token matches store.joinToken (even when allowJoinToken is false or it is also enrolled as an agent). */
  isJoinToken: boolean;
  /** True when the supplied token is authorized as the join token (`allowJoinToken && isJoinToken`). */
  key: boolean;
  /** True when the supplied token matches store.rendererToken. */
  renderer: boolean;
  /** Every currently valid principal id on this input, in precedence order. */
  ids: string[];
  /** True when `req` carried an `Authorization: Bearer` header. */
  hasBearer: boolean;
  /** Extracted raw token string (or ""). */
  rawToken: string;
  /** Human-readable refusal when a credential token was supplied and rejected. */
  refused?: string;
  /** Raw aid1 verifyToken failure reason (for MCPL dial refusals). */
  aid1Reason?: string;
};

function resolveLiveSession(
  input: CallerInput,
  store: CallerStore,
  policy: CallerPolicy,
  now: number,
): { sid: string; session: IdentitySession } | null {
  if (!policy.allowSession || !store.sessions) return null;
  let sid: string | null = null;
  if (input.sid !== undefined) {
    sid = input.sid;
  } else if (input.cookie !== undefined) {
    sid = sessionIdOf(input.cookie);
  } else if (input.req) {
    const site = input.req.headers.get("sec-fetch-site");
    if (!input.skipFetchSiteCheck && site !== null && site !== "same-origin") return null;
    sid = sessionIdOf(input.req.headers.get("cookie"));
  }
  if (!sid) return null;
  const s = store.sessions.get(sid);
  if (!s) return null;
  if (s.exp < now) { store.sessions.delete(sid); return null; }
  if (!s.sub.startsWith("human:")) return null;
  if (policy.sessionScopes?.length && !policy.sessionScopes.some((sc) => s.scopes.includes(sc))) return null;
  return { sid, session: s };
}

/** Resolve who is calling right now, against live stores. Call again after every await before acting. */
export function resolveCaller<TMcpl = unknown>(
  input: CallerInput,
  store: CallerStore<TMcpl>,
  policy: CallerPolicy,
): ResolvedCaller<TMcpl> {
  const now = store.now ? store.now() : Date.now();
  const hasBearer = input.req ? hasBearerHeader(input.req) : false;
  const rawToken = input.token !== undefined
    ? (input.token ?? "")
    : ((input.req ? bearerOf(input.req) : "") || (policy.allowQueryToken && input.url ? queryTokenOf(input.url) : ""));

  const suppressSession = policy.precedence === "bearer-first" && hasBearer;
  const liveSession = suppressSession ? null : resolveLiveSession(input, store, policy, now);

  let enrolledAgent: string | null = null;
  let agentAccount: string | null = null;
  let agentName: string | null = null;
  let aid1Match: { slug: string; payload: Aid1Payload } | null = null;
  let mcplAuth: TMcpl | undefined;
  let refused: string | undefined;
  let aid1Reason: string | undefined;

  const isJoinToken = Boolean(rawToken && store.joinToken && rawToken === store.joinToken);
  const key = Boolean(isJoinToken && policy.allowJoinToken);
  const renderer = Boolean(rawToken && policy.allowRendererToken && store.rendererToken && rawToken === store.rendererToken);

  if (rawToken) {
    const at = (policy.allowAgentToken || policy.allowAid1) && store.agentTokens ? store.agentTokens() : null;
    if (policy.allowAgentToken && store.lookupMcplToken) {
      mcplAuth = store.lookupMcplToken(rawToken);
    }
    if (!mcplAuth && policy.allowAgentToken && at) {
      const enrolled = at.byToken.get(rawToken);
      if (enrolled) {
        enrolledAgent = enrolled;
        agentAccount = `agent:token:${enrolled.toLowerCase()}`;
        agentName = enrolled;
      }
    }
    if (!mcplAuth && !enrolledAgent && policy.allowAid1 && store.aid1?.issuerKey && rawToken.startsWith("aid1.")) {
      const v = verifyToken(rawToken, {
        issuerId: store.aid1.issuerKey,
        iss: store.aid1.iss,
        aud: store.aid1.aud,
        requireScopes: store.aid1.requireScopes ?? ["worlds:join"],
      });
      if (!v.ok) {
        aid1Reason = v.reason;
        refused = "that agent credential didn't verify";
      } else if ((policy.aid1Kind ?? "agent") === "agent" && v.payload.kind !== "agent") {
        refused = "that credential isn't an agent's — sign in as yourself instead";
      } else {
        const slug = aid1Slug(v.payload);
        aid1Match = { slug, payload: v.payload };
        const via = at?.bySub?.get(v.payload.sub);
        agentAccount = via ? `agent:token:${via.toLowerCase()}` : `aid1:${v.payload.iss}:${v.payload.sub}`;
        agentName = via ?? slug;
      }
    }
    if (!mcplAuth && !enrolledAgent && !aid1Match && !key && !renderer && (policy.allowAgentToken || policy.allowAid1)) {
      refused ??= "that agent credential didn't verify";
    }
  }

  const personId = liveSession ? `person:${liveSession.session.sub}` : null;
  const mcplId = mcplAuth && typeof (mcplAuth as { id?: unknown }).id === "string" ? (mcplAuth as { id: string }).id : null;
  const agentId = agentAccount ? `agent:${agentAccount}` : (mcplId ? `agent:mcpl:${mcplId}` : (mcplAuth ? "agent:mcpl" : null));
  const ids: string[] = [];
  if (policy.precedence === "bearer-first") {
    if (agentId) ids.push(agentId);
    if (key) ids.push("key");
    if (renderer) ids.push("renderer");
    if (personId) ids.push(personId);
  } else {
    if (personId) ids.push(personId);
    if (agentId) ids.push(agentId);
    if (key) ids.push("key");
    if (renderer) ids.push("renderer");
  }

  const primary = ids[0] ?? null;
  if (primary === personId && liveSession) {
    return {
      kind: "person", principal: personId, account: liveSession.session.sub, name: liveSession.session.name,
      session: liveSession.session, sid: liveSession.sid, aid1: aid1Match, enrolledAgent, mcplAuth,
      isJoinToken, key, renderer, ids, hasBearer, rawToken, refused, aid1Reason,
    };
  }
  if (primary === agentId && agentId) {
    return {
      kind: "agent", principal: agentId, account: agentAccount, name: agentName,
      session: liveSession?.session ?? null, sid: liveSession?.sid ?? null, aid1: aid1Match, enrolledAgent, mcplAuth,
      isJoinToken, key, renderer, ids, hasBearer, rawToken, refused, aid1Reason,
    };
  }
  if (primary === "key") {
    return {
      kind: "key", principal: "key", account: null, name: null,
      session: null, sid: null, aid1: null, enrolledAgent: null, mcplAuth: undefined,
      isJoinToken, key: true, renderer, ids, hasBearer, rawToken, refused, aid1Reason,
    };
  }
  if (primary === "renderer") {
    return {
      kind: "renderer", principal: "renderer", account: null, name: null,
      session: null, sid: null, aid1: null, enrolledAgent: null, mcplAuth: undefined,
      isJoinToken, key: false, renderer: true, ids, hasBearer, rawToken, refused, aid1Reason,
    };
  }
  return {
    kind: "anonymous", principal: null, account: null, name: null,
    session: null, sid: null, aid1: null, enrolledAgent: null, mcplAuth: undefined,
    isJoinToken, key: false, renderer: false, ids, hasBearer, rawToken, refused, aid1Reason,
  };
}

/** True iff both callers resolved to the exact same non-anonymous principal. */
export const samePrincipal = (
  a: Pick<ResolvedCaller, "principal"> | null | undefined,
  b: Pick<ResolvedCaller, "principal"> | null | undefined,
): boolean => Boolean(a?.principal && b?.principal && a.principal === b.principal);

/** True iff the principal `initial` stood on is still among the live principals of `current` (e.g. a session that also gained a bearer mid-read). */
export const principalStillHolds = (
  initial: Pick<ResolvedCaller, "principal"> | null | undefined,
  current: Pick<ResolvedCaller, "ids"> | null | undefined,
): boolean => Boolean(initial?.principal && current?.ids.includes(initial.principal));
