import { existsSync, readFileSync, writeFileSync, renameSync, readdirSync, mkdirSync, appendFileSync, statSync, unlinkSync } from "node:fs";
import { addressOf, onThisMachine } from "./client-address.ts";
import { sfuDiag } from "./sfu-adapter.ts";
import { join, normalize, dirname, basename, sep } from "node:path";
import { hexOfLibRel } from "../shared/eido.js";
import { isReservedAnimName } from "../shared/anim-defs.js";
import { eidoFile, eidoRel, originalRung } from "./eido-index.ts";
import { randomBytes } from "node:crypto";
import { agentGuideResponse } from "./briefing.ts";
import { creditsFor } from "../shared/lib-credits.js";
import { libraryCredits } from "./model-catalogue.ts";
import { ROOT, WORLDS_DIR, LIBRARY_DIR, OPT_DIR, PATCH_DIR, LADDER, JOIN_TOKEN, RENDERER_TOKEN, STORE_MIN, WS_PER_ADDRESS, RECORD } from "./config.ts";
import { isExtrasLayout, libraryDiskPath, listLibraryFiles } from "./extras-layout.ts";
import { framesStatus } from "./frames.ts";
import { socketKeyOf, takeSocket, releaseSocket } from "./ws-count.ts";
import { isStoreOriginal, isServingArtifact, variantStatus, variantSource, freshOver } from "./store-variants.ts";
import { glbPerfOfFile } from "./glb-perf.ts";
import { gzipOf, gzipsAt } from "./gz-cache.ts";
import { envNumber } from "./limits.ts";
import { rankOf, TIER_NAMES } from "../shared/perf-rank.js";
import { wantsKtx2, KTX2_KEY } from "../shared/ktx2.js";
import { normalizeShotFrame, normalizeShotQuality } from "../shared/shot-frame.js";
import { isRoute, markOldRoute } from "../shared/shims.js";
import { LOD_RECIPE, lodVariantPath, lodVerdictKind, lodVerdictFinal } from "./store-variants.ts";
import { identitySessions, usedSessionJtis, sessionFromCookie, sessionIdOf, worldCaller, crossSiteUpgrade, saveSessions, SESSION_TTL_MS, IDENTITY_ISSUER_KEY, IDENTITY_ISSUER, IDENTITY_AUDIENCE, IDENTITY_LOGIN_URL, IDENTITY_REQUIRE_LOGIN, ownOrigin } from "./auth.ts";
import { principalStillHolds, samePrincipal } from "./caller.ts";
import { verifyToken } from "./aid1.ts";
import { gitAt } from "./provenance.ts";
import { createNativeLogin } from "./native-login.ts";
const nativeLogin = createNativeLogin({
  origin: ownOrigin,
  login: IDENTITY_LOGIN_URL, enabled: Boolean(IDENTITY_ISSUER_KEY), session: sessionFromCookie,
  issue: session => { const sid = randomBytes(32).toString("hex"); identitySessions.set(sid, session); saveSessions(); return sid; },
});
import { resolveLibFile, libraryFile, libraryRel } from "./lib-file.ts";
import { summarizeGlb, geomCached } from "./geometry.ts";
import { windowLimiter } from "./rate-window.ts";
import { vrmHeightFor, taggedMeshHeightFor } from "./vrm-height.ts";
import { checkFile, checkScale, CheckRefused } from "./build-check-queue.ts";
import { worlds, getWorld, worldDirNamed, type World } from "./world.ts";
import { inspects, perceivedState } from "../shared/protocol/perceive.js";
import { viewState } from "../shared/protocol/view.js";
import { screenshots, type ShotFormat } from "./screenshots.ts";
import { handleUpload, optStatus, rebuildAsset, diskNearlyFull, sniffImage, imageDims } from "./upload.ts";
import { serveHeightmapExport, heightRange } from "./heightmap.ts";
import { defsPayload, avatarDefs, animationDefs } from "./defs.ts";
import { tickStats, registerSystem } from "./tick.ts";
import { atomicWrite } from "./fs-util.ts";
import { cspFor, cspForFile } from "./csp.ts";
const rebuildWin = new Map<string, { t: number; n: number }>();
const CLIENTLOG_DIR = process.env.CLIENTLOG_DIR ?? join(WORLDS_DIR, ".clientlogs");
function mayRead(req: Request): boolean {
  if (!JOIN_TOKEN) return true;
  const r = worldCaller({ req }, { allowSession: true, sessionScopes: ["worlds:join", "worlds:spectate"], allowAgentToken: true, allowAid1: true, aid1Kind: "agent", allowJoinToken: true });
  return r.kind !== "anonymous";
}
const unauthorized = () => new Response("this world's state is behind its door: send a key it takes as a Bearer header", { status: 401 });

const hasWorldLog = (name: string) => worldDirNamed(name) && existsSync(join(WORLDS_DIR, name, "world.jsonl"));
const knownWorld = (name: string) => worlds.has(name) || hasWorldLog(name);
const CLIENTLOG_UNKNOWN = "~unknown";
const clientLogRate = new ClientLogRate();
let clientLogStore: ClientLogStore | null = null;
try { clientLogStore = new ClientLogStore(CLIENTLOG_DIR); } catch (e) { console.warn(`[clientlog] cannot open ${CLIENTLOG_DIR}: ${(e as Error)?.message ?? e}`); }
registerSystem({ name: "clientlog-retire", everyMs: 3_600_000, fn: (now) => clientLogStore?.retire(now) });
import { seatStore, announceProfileUpdate, MAX_PROPOSAL_BYTES } from "./seats.ts";
import { httpCaller, httpVisitor, hashedAddress, visibleTo, unavailable, accessInfoFor, youAt, worldStatusFor, httpProven } from "./access.ts";
import { interruptedVisitorText } from "./old-worlds.ts";
import { roleConflictVisitorText, caseConflictOperatorText } from "./role-conflict.ts";
import { setupPage, setupClaim } from "./setup.ts";
import { setupOpen, isOperator } from "./operators.ts";
import { ClientLogRate, ClientLogStore, LIMITS as CLIENTLOG_LIMITS, scrub, holdsPrivateKey, boundLines } from "./client-log.ts";
import { readCapped, readCappedBytes } from "./request-body.ts";

import { recordComponents } from "../shared/protocol/view.js";
import { WORLD_NAME_RE } from "./limits.ts";
import { withShaping } from "../shared/terrain-shape.js";
import { declaresAI } from "../shared/declares.js";
/** What the routes need from Bun's server object: the WS upgrade and the socket address (X-Real-IP's fallback). */
export type Srv = {
  upgrade(req: Request, opts?: { data?: unknown }): boolean;
  requestIP(req: Request): { address: string } | null;
  /** per-request idle timeout in seconds (overrides Bun.serve's idleTimeout) */
  timeout?(req: Request, seconds: number): void;
};

export type AvatarPerf = { tris: number; draws: number; mats: number; alpha: number; bones: number; texMB: number;
  rank: number; rankName: string; worst: string; v: string };
/** POST /thumb's `perf` (JSON of the loupe's numbers) + `v` → a validated record with the rank recomputed here, or
 *  null. Every field must be a finite, non-negative, sane number — this is client-written. */
export function avatarPerfParam(raw: string | null, v: string | null): AvatarPerf | null {
  if (!raw || !v || !/^\d{1,16}$/.test(v) || raw.length > 400) return null;
  let o: any; try { o = JSON.parse(raw); } catch { return null; }
  const LIM = { tris: 5e7, draws: 1e5, mats: 1e4, alpha: 1e4, bones: 1e4, texMB: 1e5 } as const;
  const n: any = {};
  for (const [k, max] of Object.entries(LIM)) {
    const x = o?.[k];
    if (typeof x !== "number" || !Number.isFinite(x) || x < 0 || x > max) return null;
    n[k] = k === "texMB" ? Math.round(x * 100) / 100 : Math.round(x);
  }
  const r = rankOf(n);
  return { ...n, rank: r.rank, rankName: TIER_NAMES[r.rank], worst: r.worst, v };
}
const PERFLOG_BYTES = envNumber("PERFLOG_MB", 5) * 1_000_000;
const PERFLOG = join(WORLDS_DIR, ".perflogs.jsonl"), PERFLOG_OLD = join(WORLDS_DIR, ".perflogs.1.jsonl");
const perfLogRate = new ClientLogRate();
/** Nothing in the load notes outlives CLIENTLOG_KEEP_DAYS: a file is written to for half of it, then kept for the other half. */
export function retirePerflogs(now: number) {
  const half = CLIENTLOG_LIMITS.keepMs / 2; if (!half) return;
  if (existsSync(PERFLOG_OLD) && now - statSync(PERFLOG_OLD).mtimeMs > half) unlinkSync(PERFLOG_OLD);
  if (!existsSync(PERFLOG)) return;
  const first = Number(/"ts":(\d+)/.exec(readFileSync(PERFLOG, "utf8").slice(0, 200))?.[1] ?? 0);
  if (now - first > half) renameSync(PERFLOG, PERFLOG_OLD);
}
registerSystem({ name: "perflog-retire", everyMs: 3_600_000, fn: retirePerflogs });
/** New model parses GET /geom?lib= may start (GEOM_PER_ADDRESS a minute for one address, default 60; GEOM_PER_MINUTE in
 *  all, default 600; 0 turns either off): parsed models are cached (geometry.ts, the last 256), so someone visiting a world
 *  of fewer models reaches neither. */
export const geomGate = windowLimiter(envNumber("GEOM_PER_ADDRESS", 60, (n) => Number.isInteger(n) && n >= 0), envNumber("GEOM_PER_MINUTE", 600, (n) => Number.isInteger(n) && n >= 0));
/** Distinct avatar names POST /thumb keeps a portrait or measurements for (THUMBS_MAX, default 5000: far more bodies than a
 *  server holds; each portrait is at most 400 KB). 0 = no limit. */
export const thumbLimits = { max: envNumber("THUMBS_MAX", 5000, (n) => Number.isInteger(n) && n >= 0) };

export function avatarRoster(): { name: string; path: string; height: number | null; perf?: AvatarPerf | null; seat?: unknown }[] {
  const seen = new Map<string, { url: string; file: string; v: string }>();
  for (const base of [...LADDER].reverse()) {
    const listed = [
      ...listLibraryFiles(base, "eidoverse/assets/vrms", { maxDepth: 0 }),
      ...(isExtrasLayout(base) ? listLibraryFiles(base, "assets/avatars", { maxDepth: 0 }) : []),
    ];
    const seenFiles = new Set<string>();
    for (const { rel, file } of listed) {
      if (seenFiles.has(file)) continue;
      seenFiles.add(file);
      const f = basename(rel);
      if ((f.endsWith(".vrm") && !f.endsWith(".ktx2.vrm")) || (f.endsWith(".glb") && !f.endsWith(".ktx2.glb"))) {
        const v = String(Math.round(Bun.file(file).lastModified));
        seen.set(f.replace(/\.(?:vrm|glb)$/, ""), { url: `${rel}?v=${v}`, file, v });
      }
    }
  }
  const defs = avatarDefs();
  for (const [name, d] of Object.entries(defs)) {
    if (!d.vrm) continue;
    const file = resolveLibFile(d.vrm);
    if (!file) { console.error(`[defs] avatar "${name}": vrm not found in library — ${d.vrm}`); continue; }
    const v = String(Math.round(Bun.file(file).lastModified));
    seen.set(name, { url: `${d.vrm}?v=${v}`, file, v });
  }
  let hmeta: Record<string, { h?: number; perf?: AvatarPerf }> = {};
  try {
    const mp = join(OPT_DIR, "thumbs", "meta.json");
    if (existsSync(mp)) hmeta = JSON.parse(readFileSync(mp, "utf8"));
  } catch { }
  return [...seen].map(([name, { url, file, v }]) => {
    const safe = name.replace(/[^a-zA-Z0-9_-]/g, "_");
    return { name, path: url,
      height: defs[name]?.height ?? vrmHeightFor(file, v) ?? hmeta[safe]?.h ?? taggedMeshHeightFor(file, v) ?? null,
      perf: ((p) => p && p.v === v ? p : null)(hmeta[safe]?.perf),
      seat: seatStore.judge(name, file) };
  });
}

/** The animation clips, each at a path stamped ?v=mtime as avatarRoster does: a version in the URL is the only
 *  invalidation that reaches a cache we do not control. Precedence is /library's own ladder (PATCH_DIR > OPT_DIR >
 *  LIBRARY_DIR) so the mtime describes the bytes a client actually receives. */
export function animationRoster(): { name: string; path: string; size: number }[] {
  const seen = new Map<string, { path: string; size: number }>();
  for (const base of [...LADDER].reverse()) {
    const listed = [
      ...listLibraryFiles(base, "eidoverse/assets/animations", { maxDepth: 0 }),
      ...(isExtrasLayout(base) ? listLibraryFiles(base, "assets/animations", { maxDepth: 0 }) : []),
    ];
    const seenFiles = new Set<string>();
    for (const { rel, file: diskFile, size } of listed) {
      if (seenFiles.has(diskFile)) continue;
      seenFiles.add(diskFile);
      const f = basename(rel);
      if (!f.endsWith(".vrma")) continue;
      if (isReservedAnimName(f.replace(".vrma", ""))) { console.error(`[defs] animation "${f}": "live" is reserved (it names ad-libbed anims) — not served`); continue; }
      seen.set(f.replace(".vrma", ""),
        { path: `${rel}?v=${Math.round(Bun.file(diskFile).lastModified)}`, size });
    }
  }
  const resolveClip = (lib: string): string | null => libraryFile(lib, /\.vrma$/i);
  const defs = animationDefs();
  for (const [name, d] of Object.entries(defs)) {
    if (!d.vrma) continue;
    const file = resolveClip(d.vrma);
    if (!file) { console.error(`[defs] animation "${name}": vrma not found in library — ${d.vrma}`); continue; }
    const bf = Bun.file(file);
    seen.set(name, { path: `${d.vrma}?v=${Math.round(bf.lastModified)}`, size: bf.size });
  }
  return [...seen].map(([name, e]) => ({ name, ...e }));
}

function contentType(path: string): string {
  if (path.endsWith(".html")) return "text/html";
  if (path.endsWith(".js") || path.endsWith(".mjs")) return "text/javascript";
  if (path.endsWith(".json")) return "application/json";
  if (path.endsWith(".css")) return "text/css";
  if (path.endsWith(".md")) return "text/markdown; charset=utf-8";
  if (path.endsWith(".png")) return "image/png";
  if (path.endsWith(".jpg") || path.endsWith(".jpeg")) return "image/jpeg";
  if (path.endsWith(".webp")) return "image/webp";
  if (path.endsWith(".mp3")) return "audio/mpeg";
  if (path.endsWith(".ogg") || path.endsWith(".opus")) return "audio/ogg";
  if (path.endsWith(".wav")) return "audio/wav";
  if (path.endsWith(".webm")) return "audio/webm";
  if (path.endsWith(".m4a")) return "audio/mp4";
  if (path.endsWith(".ktx2")) return "image/ktx2";
  if (path.endsWith(".wasm")) return "application/wasm";
  if (path.endsWith(".hdr")) return "application/octet-stream";
  return "application/octet-stream";
}

const BUILD = (() => {
  const gitLine = (...args: string[]) => {
    try {
      return new TextDecoder().decode(
        Bun.spawnSync(["git", ...gitAt(ROOT), ...args]).stdout).trim();
    } catch { return ""; }
  };
  const envIdentity = process.env.BUILD_SHA != null || process.env.BUILD_TIME != null
    || process.env.BUILD_DIRTY != null;
  const sha = process.env.BUILD_SHA
    || (envIdentity ? "unknown" : gitLine("rev-parse", "--short", "HEAD") || "unknown");
  const commitTime = process.env.BUILD_TIME
    || (envIdentity ? "unknown" : gitLine("show", "-s", "--format=%cI", "HEAD") || "unknown");
  const dirtyRaw = process.env.BUILD_DIRTY ?? (() => {
    if (envIdentity) return "unknown";
    const out = gitLine("status", "--porcelain");
    return gitLine("rev-parse", "HEAD") ? (out ? "true" : "false") : "unknown";
  })();
  return { sha: sha || "unknown", commitTime: commitTime || "unknown",
    dirty: dirtyRaw === "true" ? true : dirtyRaw === "false" ? false : "unknown",
    startedAt: new Date().toISOString(),
    ...(process.env.EIDO_BOOT_NONCE ? { nonce: process.env.EIDO_BOOT_NONCE } : {}) };
})();

const hardCacheable = (path: string) =>
  !/\.vrma?$/i.test(path) && !/\.(m?js|json)$/i.test(path);

/** Our own code: a browser keeps it but asks every time (a 304 while its ETag stands), so a deploy reaches the next load.
 *  Back and a reopened tab reuse kept files without asking: client/index.html's first script reloads those. */
const isCode = (path: string) => /\.(m?js|css|json)$/i.test(path);

const VARIANT_CC = "public, max-age=60, stale-while-revalidate=300";
function serveFrom(base: string, rel: string, cache = false, req?: Request, immutable = false, provisional = false,
  opts: { variant?: boolean; headers?: Record<string, string> } = {}): Response {
  const variant = !!opts.variant;
  const path = libraryDiskPath(base, rel);
  if (!path) return new Response("forbidden", { status: 403 });
  // a missing file is a 404, not a Bun.file stream blowing up into a 500
  if (!existsSync(path)) return new Response("not found", { status: 404 });
  const f = Bun.file(path);
  const headers: Record<string, string> = { "content-type": contentType(path), ...(opts.headers ?? {}) };
  if (headers["content-type"].startsWith("text/html")) headers["content-security-policy"] = cspForFile(path, f.lastModified, () => readFileSync(path, "utf8"));
  headers["cache-control"] = provisional ? "no-cache"
    : variant ? VARIANT_CC
    : immutable ? "public, max-age=31536000, immutable"
    : cache && hardCacheable(path) ? "public, max-age=86400" : cache || isCode(path) ? "no-cache" : "no-store";
  const gzippable = /\.(m?js|json|css|html|vrma|vrm|wasm)$/.test(path) && f.size > 1_000 && gzipsAt(f.size), gz = gzippable && acceptsGzip(req);
  if (gzippable) headers["vary"] = "accept-encoding";
  if (f.size > 0) {
    // our code's names this run of the server too: an image built with fixed file times would keep an old copy valid for ever
    const etag = `"${f.size}-${f.lastModified}${isCode(path) ? `-${Date.parse(BUILD.startedAt)}` : ""}${gz ? "-gz" : ""}"`;
    headers["etag"] = etag;
    if (req?.headers.get("if-none-match") === etag) return new Response(null, { status: 304, headers });
  }
  if (gz) {
    const body = gzipOf(path, f.lastModified, f.size, () => new Uint8Array(readFileSync(path)))!;
    headers["content-encoding"] = "gzip";
    return new Response(body, { headers });
  }
  return new Response(f, { headers });
}

/** Whether the request lists gzip with a q above 0 (RFC 9110 12.5.3: `gzip;q=0` refuses it). */
function acceptsGzip(req?: Request): boolean {
  const q = (name: string) => { for (const part of (req?.headers.get("accept-encoding") ?? "").toLowerCase().split(",")) {
    const [coding, ...params] = part.split(";").map((x) => x.trim()); if (coding !== name) continue;
    const qv = params.find((p) => p.startsWith("q=")); return qv ? Number(qv.slice(2)) || 0 : 1; } return null; };
  return (q("gzip") ?? 0) > 0;
}

let clientVersionCache: { at: number; v: string } | null = null;

type RouteCtx = { req: Request; url: URL; srv: Srv };
type Route = {
  match(url: URL, req: Request): boolean;
  handler(ctx: RouteCtx): Response | Promise<Response>;
};

function servedGlbPath(rel: string): { path: string; as: "patched copy" | "KTX2 variant" | "compressed copy" | "optimized copy" | "original" } {
  const pt = normalize(join(PATCH_DIR, rel));
  if (pt.startsWith(PATCH_DIR) && existsSync(pt)) return { path: pt, as: "patched copy" };
  const k = join(OPT_DIR, `${rel}.ktx2.glb`);
  if (existsSync(k)) return { path: k, as: "KTX2 variant" };
  if (rel.startsWith("store/")) {
    const m = join(OPT_DIR, "store-min", rel.slice("store/".length));
    if (existsSync(m)) return { path: m, as: "compressed copy" };
  }
  const o = join(OPT_DIR, rel);
  if (existsSync(o)) return { path: o, as: "optimized copy" };
  const origBase = originalRung(rel) ?? LIBRARY_DIR;
  return { path: libraryDiskPath(origBase, rel) ?? join(origBase, rel), as: "original" };
}
const perfPair = (rel: string, original: string) => {
  const s = servedGlbPath(rel);
  const perf = glbPerfOfFile(s.path);
  return { perf: perf ? { ...perf, servedAs: s.as } : null, perfOriginal: s.path === original ? null : glbPerfOfFile(original) };
};

// The landing spot for the home node's redirect (GET /auth): the token is in the URL FRAGMENT (never reaches this
// server's logs); this page posts it back. Its one inline script is hashed into its CSP.
const AUTH_PAGE = `<!doctype html><meta charset="utf-8"><title>entering…</title>
<style>body{font:16px/1.5 system-ui;max-width:36rem;margin:15vh auto;padding:0 1rem;color:#ddd;background:#111}</style>
<p id=m>entering…</p><script>
(async () => {
  const m = document.getElementById('m');
  const tok = new URLSearchParams(location.hash.slice(1)).get('token');
  if (!tok) { m.textContent = 'no token — start again from the login page'; return; }
  history.replaceState(null, '', '/auth');
  const r = await fetch('/auth', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ token: tok }) });
  const j = await r.json().catch(() => ({}));
  if (r.ok) {
    m.textContent = 'welcome, ' + j.name;
    let code = ''; try { code = sessionStorage.getItem('ew-native-pair-code') || ''; } catch {}
    location.replace(/^[A-F0-9]{5}-[A-F0-9]{5}$/.test(code) ? '/native#code=' + code : '/');
  }
  else m.textContent = 'login failed: ' + (j.error ?? r.status) + ' — start again from the login page';
})();
</script>`;
const AUTH_PAGE_CSP = cspFor(AUTH_PAGE);

/** True iff `follow` is a present, non-spectator client in `w` whose authenticated identity (`account`) matches
 *  `caller.account`. Compares identities rather than display names against client IDs so name changes or collisions
 *  cannot let one principal capture or stream through another's eyes. */
function followsCallerIdentity(w: World, follow: string, caller: ReturnType<typeof worldCaller>): boolean {
  if (!follow || !caller.account) return false;
  const target = [...w.clients].find((c) => c.id === follow && !c.spectator);
  return Boolean(target?.account && target.account === caller.account);
}

const ROUTES: Route[] = [
  { match: u => u.pathname === "/native" || u.pathname.startsWith("/native/"), handler: ({ req }) => nativeLogin(req) },
  {
    match: (u) => u.pathname === "/ws",
    handler: ({ req, srv }) => {
      // Only the session id (never the IdentitySession object) rides the upgrade: every join resolves live against identitySessions.
      const sid = sessionIdOf(req.headers.get("cookie"));
      const live = sid ? worldCaller({ sid }, { allowSession: true }).session : null;
      if (live && crossSiteUpgrade(req)) return new Response("a signed-in socket opens only from this server's own page", { status: 403 });
      const addr = hashedAddress(req, srv);
      const sockKey = socketKeyOf(addressOf(req, srv));
      if (!takeSocket(sockKey, WS_PER_ADDRESS)) return new Response(`your address holds too many connections: the limit is ${WS_PER_ADDRESS}`, { status: 429, headers: { "retry-after": "10" } });
      if (srv.upgrade(req, { data: { sid: live ? sid : null, addr, sockKey, sameMachine: onThisMachine(addressOf(req, srv)) } })) return undefined as unknown as Response;
      releaseSocket(sockKey);
      return new Response("expected websocket", { status: 400 });
    },
  },
  {
    match: (u) => u.pathname === "/authcfg",
    handler: () => new Response(
      JSON.stringify({ login: IDENTITY_ISSUER_KEY ? IDENTITY_LOGIN_URL : null, required: IDENTITY_REQUIRE_LOGIN && Boolean(IDENTITY_ISSUER_KEY) }),
      { headers: { "content-type": "application/json", "cache-control": "no-store" } },
    ),
  },
  {
    match: (u, req) => u.pathname === "/clientlog" && req.method === "POST",
    handler: async ({ req, url, srv }) => {
      const rawWorld = url.searchParams.get("world") ?? "";
      const label = WORLD_NAME_RE.test(rawWorld) ? rawWorld : "";
      if (url.searchParams.has("key")) return new Response("key belongs in the Authorization header", { status: 400 });
      const resolveLogCaller = () => worldCaller({ req }, { allowSession: true, allowJoinToken: true });
      const first = resolveLogCaller();
      if (JOIN_TOKEN && !first.session && !first.key) return new Response("no", { status: 401 });
      const sender = first.session ? first.session.sub.replace(/[^a-z0-9_-]/gi, "-").slice(0, 80) : `addr-${hashedAddress(req, srv)}`;
      const wait = clientLogRate.admit(addressOf(req, srv), sender);
      if (wait !== null) return new Response("slow down", { status: 429, headers: { "retry-after": String(wait), "cache-control": "no-store" } });
      const cl = req.headers.get("content-length");
      if (cl === null) return new Response("length required", { status: 411 });
      const len = Number(cl);
      if (!Number.isFinite(len) || len > CLIENTLOG_LIMITS.bodyBytes) return new Response("too big", { status: 413 });
      let body: string | null = null;
      try { body = await readCapped(req, CLIENTLOG_LIMITS.bodyBytes); } catch { return new Response("bad", { status: 400 }); }
      if (body === null) return new Response("too big", { status: 413 });
      const after = resolveLogCaller();
      if (first.session && after.session?.sub !== first.session.sub) return new Response("no", { status: 401 });
      if (JOIN_TOKEN && !after.session && !after.key) return new Response("no", { status: 401 });
      if (holdsPrivateKey(body)) return new Response("this body holds a private key: not stored", { status: 400 });
      const { text, scrubbed } = scrub(body);
      const { lines, cut } = boundLines(text);
      const world = label && knownWorld(label) ? label : CLIENTLOG_UNKNOWN;
      const t = new Date().toISOString();
      let chunk = lines.map((line) => JSON.stringify({ t, line }) + "\n").join("");
      if (scrubbed || cut) chunk += JSON.stringify({ t, note: `${scrubbed} values scrubbed, ${cut} lines cut` }) + "\n";
      try { if (!clientLogStore) throw new Error(`${CLIENTLOG_DIR} did not open at boot`); if (chunk) clientLogStore.append(world, sender, chunk); }
      catch (e) { console.warn(`[clientlog] append failed: ${(e as Error)?.message ?? e}`); return new Response("tee failed", { status: 500 }); }
      return new Response("ok", { headers: { "cache-control": "no-store" } });
    },
  },
  {
    match: (u) => u.pathname === "/whoami",
    handler: ({ req }) => {
      const s = sessionFromCookie(req.headers.get("cookie"));
      if (!s) return new Response(JSON.stringify({ error: "no session" }), { status: 401, headers: { "content-type": "application/json" } });
      return new Response(JSON.stringify({ sub: s.sub, name: s.name, scopes: s.scopes, claims: s.claims ?? {} }),
        { headers: { "content-type": "application/json", "cache-control": "no-store" } });
    },
  },
  {
    match: (u, req) => u.pathname === "/auth" && req.method === "GET",
    handler: () =>
      new Response(AUTH_PAGE, { headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "content-security-policy": AUTH_PAGE_CSP } }),
  },
  {
    match: (u, req) => u.pathname === "/auth" && req.method === "POST",
    handler: async ({ req, url }) => {
      if (!IDENTITY_ISSUER_KEY) return new Response(JSON.stringify({ error: "identity service not configured" }), { status: 503, headers: { "content-type": "application/json" } });
      let tok = "";
      let text: string | null = "";
      try { text = await readCapped(req, 64 * 1024); } catch { }
      if (text === null) return new Response(JSON.stringify({ error: "too large" }), { status: 413, headers: { "content-type": "application/json" } });
      try { tok = String((JSON.parse(text) as { token?: string }).token ?? ""); } catch { }
      const v = verifyToken(tok, { issuerId: IDENTITY_ISSUER_KEY, iss: IDENTITY_ISSUER, aud: IDENTITY_AUDIENCE });
      if (!v.ok) {
        console.log(`[auth] login token rejected: ${v.reason}`);
        return new Response(JSON.stringify({ error: v.reason }), { status: 403, headers: { "content-type": "application/json" } });
      }
      const p = v.payload;
      const notHere = p.kind !== "human" ? "this is an agent's credential: agents join with it as their agentToken (the join door), not here"
        : !p.sub.startsWith("human:") ? "this login's subject isn't a human account (human:…); agents join with their token"
        : !p.scopes.includes("worlds:join") && !p.scopes.includes("worlds:spectate") ? "this login grants neither worlds:join nor worlds:spectate"
        : null;
      if (notHere) {
        console.log(`[auth] login refused (kind ${p.kind}): ${notHere}`);
        return new Response(JSON.stringify({ error: notHere }), { status: 403, headers: { "content-type": "application/json" } });
      }
      if (p.jti && !usedSessionJtis.claim(p.jti, p.exp)) {
        console.log(`[auth] login token replayed: ${p.sub}`);
        return new Response(JSON.stringify({ error: "token already used" }), { status: 403, headers: { "content-type": "application/json" } });
      }
      const sid = randomBytes(32).toString("hex");
      for (const [k, s] of identitySessions) if (s.exp < Date.now()) identitySessions.delete(k);
      identitySessions.set(sid, { sub: p.sub, name: p.name, scopes: p.scopes, claims: p.claims, exp: Date.now() + SESSION_TTL_MS });
      saveSessions();
      const secure = (req.headers.get("x-forwarded-proto") ?? url.protocol.replace(":", "")) === "https" ? "; Secure" : "";
      console.log(`[auth] session for ${p.sub} ("${p.name}") [${p.scopes.join(" ")}]`);
      return new Response(JSON.stringify({ ok: true, name: p.name, sub: p.sub }), {
        headers: {
          "content-type": "application/json",
          "set-cookie": `ew_sess=${sid}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${Math.floor(SESSION_TTL_MS / 1000)}${secure}`,
        },
      });
    },
  },
  {
    match: (u) => u.pathname === "/logout",
    handler: ({ req }) => {
      const sid = sessionIdOf(req.headers.get("cookie"));
      if (sid && identitySessions.delete(sid)) saveSessions();
      return new Response(JSON.stringify({ ok: true }), {
        headers: { "content-type": "application/json", "set-cookie": "ew_sess=; Path=/; HttpOnly; Max-Age=0" },
      });
    },
  },
  { match: (u, req) => u.pathname === "/setup" && req.method === "GET" && setupOpen(), handler: () => setupPage() },
  { match: (u, req) => u.pathname === "/setup" && req.method === "POST" && setupOpen(), handler: ({ req, srv }) => setupClaim(req, srv) },
  {
    match: (u) => u.pathname === "/check",
    handler: async ({ req, url, srv }) => {
      const j = (o: unknown, status = 200) =>
        new Response(JSON.stringify(o), { status, headers: { "content-type": "application/json" } });
      const lib = url.searchParams.get("lib") ?? "";
      const file = resolveLibFile(lib);
      if (!file) return j({ error: `no such asset: ${lib}` }, 404);
      const scale = checkScale(url.searchParams.get("scale") ?? 1);
      const ip = addressOf(req, srv);
      try { return j({ lib, ...(await checkFile(file, scale, undefined, { address: ip }) as object) }); }
      catch (err) {
        if (err instanceof CheckRefused)
          return new Response(JSON.stringify({ lib, error: err.message }), { status: err.status, headers: { "content-type": "application/json", "retry-after": String(err.retryAfter) } });
        return j({ lib, error: String((err as Error)?.message ?? err) }, 500);
      }
    },
  },
  {
    match: (u) => u.pathname === "/geom",
    handler: async ({ req, url, srv }) => {
      const j = (o: unknown, status = 200) =>
        new Response(JSON.stringify(o), { status, headers: { "content-type": "application/json", "cache-control": "no-store" } });
      const wname = url.searchParams.get("world");
      if (!wname) {
        const lib = url.searchParams.get("lib") ?? "";
        const file = resolveLibFile(lib);
        if (!file) return j({ error: `no such asset: ${lib}` }, 404);
        if (!geomCached(file)) {
          const g = geomGate.grant(socketKeyOf(addressOf(req, srv)));
          if (!g.ok) return new Response(JSON.stringify({ error: g.which === "address"
            ? `geometry rate limit (${geomGate.perAddress} new models a minute) reached; the server still answers at once for a model that it has already read`
            : `the server is busy reading models (${geomGate.perWindow} a minute in all)`, retryAfter: g.retryAfter }),
            { status: 429, headers: { "content-type": "application/json", "cache-control": "no-store", "retry-after": String(g.retryAfter) } });
        }
        const sum = await summarizeGlb(file);
        return sum ? j({ lib, ...sum }) : j({ error: "geometry parsing unavailable" }, 503);
      }
      if (!mayRead(req)) return unauthorized();
      if (!WORLD_NAME_RE.test(wname) || !visibleTo(accessInfoFor(wname), httpVisitor(req, srv))) return j({ error: "no such world" }, 404);
      const w = getWorld(wname);
      // the same projection as the wire (shared/protocol/perceive.js): without inspect, the world as they perceive it
      const who = httpVisitor(req, srv), all = !!who.actorId && inspects(w.log.rightsOf(who.actorId));
      const view = all ? w.state : viewState(perceivedState(w.log.live.state()));
      const record = (eid: string, e: Record<string, unknown>) => ({ id: eid, ...e, model: e.model ?? null, parent: e.parent ?? null });
      const id = url.searchParams.get("id");
      if (id) {
        const e = view.entities[id];
        if (!e) return j({ error: `no entity "${id}" in ${wname}` }, 404);
        const file = e.model ? resolveLibFile(e.model) : null;
        const sum = file ? await summarizeGlb(file) : null;
        return j({ ...record(id, e),
          geometry: sum,
          note: "geometry coords are the MODEL's local frame; sockets use the same frame, so a topSurface center is a socket pos verbatim. The pose is the log's: a thing in flight reads at its last logged pose until its rest is logged" });
      }
      const withBoxes = url.searchParams.get("boxes") !== "0";
      const out = [];
      for (const [eid, e] of Object.entries(view.entities)) {
        const file = withBoxes && e.model ? resolveLibFile(e.model) : null;
        const sum = file ? await summarizeGlb(file) : null;
        out.push({ ...record(eid, e), ...(sum ? { bbox: sum.bbox, tris: sum.tris } : {}) });
      }
      return j({ world: wname, entities: out });
    },
  },
  {
    match: (u, req) => u.pathname === "/upload" && req.method === "POST",
    handler: ({ req, url, srv }) => handleUpload(req, url, srv),
  },
  {
    match: (u, req) => u.pathname === "/seat-profile" && req.method === "POST",
    handler: async ({ req, url }) => {
      const j = (o: unknown, status = 200) => new Response(JSON.stringify(o),
        { status, headers: { "content-type": "application/json", "cache-control": "no-store" } });
      const resolveSeatCaller = () => worldCaller({ req, url }, { allowAgentToken: true, allowAid1: true, aid1Kind: "any", allowQueryToken: true });
      const first = resolveSeatCaller();
      const actor = first.enrolledAgent ?? first.aid1?.slug ?? null;
      if (!actor) {
        return j({ error: "a named actor is required — an agent bearer token or an aid1 credential; the join token may not write seat profiles" }, 401);
      }
      const text = await readCapped(req, MAX_PROPOSAL_BYTES);
      if (text === null) {
        return j({ error: `proposal exceeds ${MAX_PROPOSAL_BYTES} bytes` }, 413);
      }
      if (!samePrincipal(first, resolveSeatCaller())) return j({ error: "not stored: the bearer this proposal came with could not be confirmed after the read (revoked, expired, or the registry unreadable); renew it and resend" }, 401);
      let record: unknown;
      try { record = JSON.parse(text); } catch { return j({ error: "body must be JSON" }, 400); }
      const r = seatStore.propose(record as Record<string, unknown>, actor, {
        confirm: () => samePrincipal(first, resolveSeatCaller())
          ? { ok: true }
          : { ok: false, status: 401, why: "not stored: the bearer this proposal came with could not be confirmed before writing (revoked, expired, or the registry unreadable); renew it and resend" },
      });
      if (!r.ok) return j({ error: r.why }, r.status);
      const notified = announceProfileUpdate(r.name, r.pose, r.rev);
      console.log(`[seats] proposal ${r.name}/${r.pose} by ${actor} → rev ${r.rev}, ${notified} client(s) notified`);
      return j({ ok: true, status: "proposed", rev: r.rev, name: r.name, pose: r.pose });
    },
  },
  {
    match: (u) => isRoute(u.pathname, "/screenshot"),
    handler: async ({ req, url, srv }) => {
      if (!mayRead(req)) return unauthorized();
      // /screenshot is idle while it waits for the frame: its own timeout, a little past the broker's longest wait, capped at
      // Bun's 255s idleTimeout ceiling (config.ts keeps SCREENSHOT_TIMEOUT_SEC under it).
      srv.timeout?.(req, Math.min(255, Math.ceil(screenshots.maxWaitMs / 1000) + 5));
      const wname = url.searchParams.get("world") ?? "commons";
      const w = WORLD_NAME_RE.test(wname) ? worlds.get(wname) : undefined;
      const follow = url.searchParams.get("follow") ?? "";
      if (!w || !visibleTo(accessInfoFor(w.name), httpVisitor(req, srv))) return new Response("unknown world", { status: 404 });
      // Caller-vs-follow parity (I.M. review on #557): a signed-in non-operator (session, agent token, or aid1) may only
      // capture through their own eyes unless they are an operator (or holding the server's shared JOIN_TOKEN).
      // On login/aid1-configured servers, anonymous callers cannot follow anyone either.
      const caller = worldCaller({ req, url }, { allowSession: true, sessionScopes: ["worlds:join", "worlds:spectate"], allowAgentToken: true, allowAid1: true, aid1Kind: "any", allowJoinToken: true });
      const callerOp = Boolean(caller.account && isOperator(caller.account));
      if (caller.kind !== "key" && !callerOp) {
        if (caller.kind === "anonymous") {
          if (IDENTITY_REQUIRE_LOGIN || IDENTITY_ISSUER_KEY) {
            return new Response("authentication required to capture a screenshot", { status: 401, headers: { "cache-control": "no-store" } });
          }
        } else {
          if (!followsCallerIdentity(w, follow, caller)) {
            return new Response("cannot capture a screenshot through another resident's eyes", { status: 403, headers: { "cache-control": "no-store" } });
          }
        }
      }
      const q = url.searchParams;
      const at = (q.get("at") ?? "").slice(0, 200) || undefined;
      const quality = normalizeShotQuality(q.get("quality"));   // a tier's look for this one picture (net-capture.js), sent with the framing
      if (q.has("quality") && !quality) return new Response("quality must be low, medium, high or ultra; leave it out to use the renderer's own settings", { status: 400, headers: { "cache-control": "no-store" } });
      if (quality && q.get("mode") === "stream") return new Response("quality is for one picture; a stream is drawn with the renderer's own settings", { status: 400, headers: { "cache-control": "no-store" } });
      const frame = { ...normalizeShotFrame({ dist: q.get("dist"), height: q.get("height"), pitch: q.get("pitch") }), ...(quality ? { quality } : {}) };
      const budget = Number(q.get("budget"));
      const callerBudget = Number.isFinite(budget) && budget >= 1_000 && budget <= 600_000 ? budget : undefined;
      // Pixel dimensions use `width` & `height_px` (`height` is camera elevation in metres for third/selfie framing).
      const rawW = q.get("width"), rawH = q.get("height_px"), rawFmt = (q.get("format") ?? "").toLowerCase();
      const width = rawW != null && rawW !== "" && Number.isFinite(Number(rawW)) && Number(rawW) > 0 ? Number(rawW) : undefined;
      const height = rawH != null && rawH !== "" && Number.isFinite(Number(rawH)) && Number(rawH) > 0 ? Number(rawH) : undefined;
      if (rawFmt && !["png", "jpeg", "webp"].includes(rawFmt)) {
        return new Response("format must be png, jpeg, or webp", { status: 400, headers: { "cache-control": "no-store" } });
      }
      const format = (rawFmt || undefined) as ShotFormat | undefined;
      const rawMode = q.get("mode") ?? "";
      const mode = (rawMode === "per-wake" || rawMode === "stream" ? rawMode : "on-demand") as "on-demand" | "per-wake" | "stream";
      const rawCoalesce = (q.get("coalesce_ms") ?? "").trim();
      const coalesceMs = /^\d+$/.test(rawCoalesce) ? Number(rawCoalesce) : undefined;
      const r = await screenshots.request(w, follow, q.get("view") ?? "first", q.get("renderer") ?? "auto", frame, at, callerBudget, req.signal,
        { width, height, format, mode, coalesceMs });
      if (!r.ok && r.status === 503 && !RENDERER_TOKEN) return new Response("this server has no renderer, the browser that takes the pictures: its operator would have to run one and set RENDERER_TOKEN, docs/operator/REMOTE-SCREENSHOTS.md", { status: 501, headers: { "cache-control": "no-store" } });
      if (!r.ok) return new Response(r.err, { status: r.status, headers: { "cache-control": "no-store",
        ...(r.retryAfter ? { "retry-after": String(r.retryAfter) } : {}) } });
      return new Response(r.bytes, { headers: {
        "content-type": r.mime, "cache-control": "no-store",
        "x-content-type-options": "nosniff",
        "x-eidoverse-renderer": r.engine,
        "x-eidoverse-scene": r.scene,
        ...(r.render ? { "x-eidoverse-render": r.render } : {}),
        "x-eidoverse-width": String(r.width),
        "x-eidoverse-height": String(r.height),
        "x-eidoverse-requested-width": String(r.requestedWidth),
        "x-eidoverse-requested-height": String(r.requestedHeight),
        "x-eidoverse-clamped": r.clamped ? "1" : "0",
        ...(r.clampReasons.length ? { "x-eidoverse-clamp-reason": r.clampReasons.join(", ") } : {}),
      } });
    },
  },
  {
    match: (u) => u.pathname === "/inference/budget",
    handler: ({ req }) => {
      if (!mayRead(req)) return unauthorized();
      return Response.json(screenshots.budgetSnapshot(), { status: 200, headers: { "cache-control": "no-store" } });
    },
  },
  {
    match: (u) => u.pathname === "/inference/stream/start" || u.pathname === "/inference/stream/stop",
    handler: async ({ req, url, srv }) => {
      const action = url.pathname.endsWith("/start") ? "start" : "stop";
      const jsonResp = (o: unknown, status = 200) => Response.json(o, { status, headers: { "cache-control": "no-store" } });
      if (req.method !== "POST") return new Response("method not allowed", { status: 405 });
      const resolveStreamCaller = () => worldCaller({ req, url }, { allowAgentToken: true, allowAid1: true, aid1Kind: "any" });
      const first = resolveStreamCaller();
      const firstActor = first.enrolledAgent ?? first.name ?? first.aid1?.slug ?? null;
      const firstOp = first.account ? isOperator(first.account) : false;
      if (!firstActor && !firstOp) {
        return jsonResp(
          { error: first.isJoinToken ? `shared join key cannot ${action} a vision stream; agent or operator identity required` : `agent or operator authentication required to ${action} a vision stream` },
          first.isJoinToken ? 403 : 401,
        );
      }
      const raw = await readCapped(req, 8192);
      if (raw === null) return jsonResp({ error: "body exceeds 8192 bytes" }, 413);
      if (!samePrincipal(first, resolveStreamCaller())) return jsonResp({ error: "caller credential no longer valid" }, 401);
      let body: any;
      try { body = JSON.parse(raw); } catch { return jsonResp({ error: "invalid JSON body" }, 400); }
      const wname = typeof body?.world === "string" ? body.world : "commons";
      const follow = typeof body?.follow === "string" ? body.follow : "";
      const w = WORLD_NAME_RE.test(wname) ? worlds.get(wname) : undefined;
      if (!w || !visibleTo(accessInfoFor(w.name), httpVisitor(req, srv))) return new Response("unknown world", { status: 404 });
      if (!firstOp && !followsCallerIdentity(w, follow, first)) {
        return jsonResp({ error: `cannot ${action} a vision stream for another resident` }, 403);
      }
      if (action === "stop") {
        screenshots.stopStream(w, follow);
        return jsonResp({ ok: true }, 200);
      }
      const res = screenshots.startStream(w, follow, {
        width: typeof body?.width === "number" ? body.width : undefined,
        height: typeof body?.height === "number" ? body.height : undefined,
        format: body?.format === "png" || body?.format === "jpeg" || body?.format === "webp" ? body.format : undefined,
        fps: typeof body?.fps === "number" ? body.fps : undefined,
      });
      if (!res.ok) return new Response(res.err, { status: res.status, headers: { "cache-control": "no-store" } });
      return jsonResp({ ok: true, lease: res.lease, clamp: res.clamp }, 200);
    },
  },
  {
    match: (u) => u.pathname === "/heightmap",
    handler: ({ req, url, srv }) => {
      if (!mayRead(req)) return unauthorized();
      const name = url.searchParams.get("world") ?? "commons";
      if (!WORLD_NAME_RE.test(name)) return new Response("bad world name", { status: 400 });
      { const info = accessInfoFor(name); if (!info || !visibleTo(info, httpVisitor(req, srv))) return new Response("no such world", { status: 404 }); }
      const st = getWorld(name).state;
      const t = withShaping(st.terrain, st.terrainFeatures, st.terrainTiles);
      if (!t) return new Response("this world has no terrain (it is flat)", { status: 404 });
      if (url.searchParams.get("format") === "json") return Response.json({ ...heightRange(t as Record<string, unknown>), world: name });
      const ip = addressOf(req, srv);
      const out = serveHeightmapExport(t as Record<string, unknown>, Number(url.searchParams.get("res") ?? 257), name, ip);
      if (!out.ok) return new Response(out.error, { status: out.status, headers: { "retry-after": String(out.retryAfter) } });
      const { png, meta } = out;
      return new Response(png, { headers: {
        "content-type": "image/png", "cache-control": "no-store",
        "content-disposition": `attachment; filename="${name}-heightmap.png"`,
        "x-terrain-min": String(meta.min), "x-terrain-max": String(meta.max), "x-terrain-size": String(meta.size),
      } });
    },
  },
  {
    // Discovery for travel: loaded + on-disk worlds and who is embodied where; never creates one. Behind the join door
    // (mayRead). Spectators and renderers are absent, as in-world. ONE list of people, each {id, declares?} (the word
    // they declared at the door, PROTOCOL §6a); `agents` repeats the ids of those who declared they're an AI, for older readers.
    match: (u) => u.pathname === "/worlds",
    handler: ({ req, srv }) => {
      if (!mayRead(req)) return unauthorized();
      const names = new Set<string>(worlds.keys());
      try {
        for (const n of readdirSync(WORLDS_DIR)) {
          if (WORLD_NAME_RE.test(n) && existsSync(join(WORLDS_DIR, n, "world.jsonl"))) names.add(n);
        }
      } catch { }
      const caller = httpVisitor(req, srv);
      const out = [...names].sort().flatMap((name) => {
        const info = accessInfoFor(name);
        if (!info || !visibleTo(info, caller)) return [];
        const w = worlds.get(name);
        const present = w ? [...w.clients].filter((c) => !c.spectator && !c.superseded) : [];
        const mine = youAt(info, caller).you === "enter" ? "enter" : "watch";
        return [{
          name,
          loaded: !!w,
          access: info.label,
          you: mine,
          people: present.map((c) => ({ id: c.id, ...(c.declares ? { declares: c.declares } : {}) })),
          agents: present.filter((c) => declaresAI(c.declares)).map((c) => c.id),
        }];
      });
      return new Response(JSON.stringify({ worlds: out }),
        { headers: { "content-type": "application/json", "cache-control": "no-store" } });
    },
  },
  {
    match: (u) => u.pathname === "/access",
    // `guest=1` asks as someone without an account (the MCPL server does, before a guest's join or travel): never inferred from a
    // missing credential, which stays 401.
    handler: async ({ req, url, srv }) => {
      const j = (o: unknown, status = 200) => new Response(JSON.stringify(o),
        { status, headers: { "content-type": "application/json", "cache-control": "no-store" } });
      const asGuest = url.searchParams.get("guest") === "1";
      if (asGuest) {
        if (IDENTITY_REQUIRE_LOGIN && IDENTITY_ISSUER_KEY) return j({ error: "this server asks everyone to sign in, so guests can't come in" }, 401);
        if (JOIN_TOKEN && !worldCaller({ req }, { allowJoinToken: true }).key) return j({ error: "this server needs its join key" }, 401);
      }
      const callerOf = () => asGuest ? { account: null, addr: hashedAddress(req, srv) } : httpCaller(req);
      const caller = callerOf();
      if (!caller) return j({ error: "sign in (cookie) or send Authorization: Bearer <your credential>" }, 401);
      const name = url.searchParams.get("world") ?? "";
      if (!WORLD_NAME_RE.test(name)) return j({ error: `"${name}" is not a world name` }, 400);
      const status = await worldStatusFor(name, caller, asGuest ? null : httpProven(req));
      const callerAfter = callerOf();
      if (!callerAfter || callerAfter.account !== caller.account)
        return j({ error: "sign in (cookie) or send Authorization: Bearer <your credential>" }, 401);
      if (status.kind === "unavailable") return j(unavailable(name), 404);
      if (status.kind === "interrupted") return j({ world: name, exists: true, you: "none", state: "interrupted", why: interruptedVisitorText(name) });
      if (status.kind === "role-conflict") return j({ world: name, exists: true, you: "none", state: "role-conflict", why: roleConflictVisitorText(name, status.ids) });
      if (status.kind === "case-conflict") return j({ world: name, exists: true, you: "none", state: "case-conflict", siblings: status.siblings, why: caseConflictOperatorText(name, status.siblings) });
      if (status.kind === "old") return j({ world: name, exists: true, you: "none", state: "old-format", why: status.old.visitor });
      const info = status.access;
      const y = youAt(info, callerAfter);
      return j({ world: name, exists: true, you: y.you, ...(y.why && y.you !== "enter" ? { why: y.why, reason: y.reason } : {}) });
    },
  },
  {
    match: (u) => u.pathname === "/avatars",
    handler: () => new Response(JSON.stringify(avatarRoster()),
      { headers: { "content-type": "application/json", "cache-control": "no-store",
        "x-profiles-rev": String(seatStore.rev) } }),
  },
  {
    match: (u) => u.pathname === "/tick",
    handler: () => new Response(JSON.stringify({ ...tickStats() }),
      { headers: { "content-type": "application/json", "cache-control": "no-store" } }),
  },
  {
    match: (u) => u.pathname === "/defs",
    handler: () => new Response(defsPayload(),
      { headers: { "content-type": "application/json", "cache-control": "no-store" } }),
  },
  {
    match: (u) => u.pathname === "/animations",
    handler: () => new Response(JSON.stringify(animationRoster()),
      { headers: { "content-type": "application/json", "cache-control": "no-store" } }),
  },
  {
    match: (u) => u.pathname === "/relay-diag",
    handler: ({ req, url, srv }) => !mayRead(req) ? unauthorized() : new Response(
      JSON.stringify((() => {
        const name = url.searchParams.get("world") ?? "commons";
        if (!WORLD_NAME_RE.test(name)) return { transport: "sfu", active: false };
        const w = worlds.get(name);
        return w && !visibleTo(accessInfoFor(name), httpVisitor(req, srv)) ? { transport: "sfu", active: false } : sfuDiag(name);
      })()),
      { headers: { "content-type": "application/json", "cache-control": "no-store" } }),
  },
  {
    match: (u) => u.pathname === "/version",
    handler: () => new Response(
      JSON.stringify({
        ...BUILD,
        ktx2Key: KTX2_KEY,
        lodRecipe: LOD_RECIPE,
        opt: optStatus(),
        ...(process.env.WORLD_INSTANCE_NONCE ? { instance: process.env.WORLD_INSTANCE_NONCE } : {}),
      }),
      { headers: { "content-type": "application/json", "cache-control": "no-store" } }),
  },
  {
    match: (u) => u.pathname.startsWith("/thumb/"),
    handler: async ({ url }) => {
      const name = decodeURIComponent(url.pathname.slice("/thumb/".length)).replace(/\.png$/, "");
      const safe = name.replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 48);
      const f = Bun.file(join(OPT_DIR, "thumbs", `${safe}.png`));
      if (!(await f.exists())) return new Response("no thumb", { status: 404 });
      return new Response(f, {
        headers: { "content-type": "image/png", "cache-control": "public, max-age=3600" },
      });
    },
  },
  {
    match: (u, req) => u.pathname === "/perflog" && req.method === "POST",
    handler: async ({ req, srv }) => {
      const from = addressOf(req, srv);   // for the limit only: a note says nothing about who sent it
      if (perfLogRate.admit(from, from) !== null) return new Response("slow down", { status: 429 });
      try {
        const body = await readCapped(req, 100_000);
        if (body !== null) {
          if (PERFLOG_BYTES > 0 && existsSync(PERFLOG) && Bun.file(PERFLOG).size > PERFLOG_BYTES) renameSync(PERFLOG, PERFLOG_OLD);
          const { ts: _t, ip: _i, addr: _a, ...line } = JSON.parse(body) ?? {};
          appendFileSync(PERFLOG, JSON.stringify({ ts: Date.now(), ...line }) + "\n");
        }
      } catch { }
      return new Response("ok");
    },
  },
  {
    match: (u, req) => u.pathname === "/rebuild" && req.method === "POST",
    handler: ({ req, url, srv }) => {
      if (JOIN_TOKEN) {
        const caller = worldCaller({ req }, { allowSession: true, sessionScopes: ["worlds:join"], allowAgentToken: true, allowAid1: true, aid1Kind: "any", allowJoinToken: true });
        if (caller.kind === "anonymous") return new Response("sign in or send the authority key as a Bearer header", { status: 401 });
      }
      const ip = addressOf(req, srv);
      const w = rebuildWin.get(ip) ?? { t: 0, n: 0 };
      if (Date.now() - w.t > 60_000) { w.t = Date.now(); w.n = 0; }
      w.n++; rebuildWin.set(ip, w);
      if (rebuildWin.size > 1000) for (const [k, v] of rebuildWin) if (Date.now() - v.t > 60_000) rebuildWin.delete(k);
      if (w.n > 4) return new Response("rebuild rate limit (4/min)", { status: 429 });
      const r = rebuildAsset(url.searchParams.get("path") ?? "");
      if (!r) return new Response("not a rebuildable object", { status: 400 });
      console.log(`[rebuild] ${url.searchParams.get("path")}: ${r.queued.join(" + ") || "nothing (no encoder)"}`);
      return new Response(JSON.stringify({ ok: true, ...r }), { headers: { "content-type": "application/json" } });
    },
  },
  {
    match: (u, req) => u.pathname === "/thumb" && req.method === "POST",
    handler: async ({ req, url }) => {
      if (url.searchParams.has("token")) return new Response("key belongs in the Authorization header", { status: 400 });
      // whoever may come in wearing a body may send its picture and its numbers, as at /rebuild and /upload
      const sender = () => worldCaller({ req }, { allowSession: true, sessionScopes: ["worlds:join"], allowAgentToken: true, allowAid1: true, aid1Kind: "any", allowJoinToken: true }), first = sender();
      if (JOIN_TOKEN && first.kind === "anonymous") return new Response("sign in or send the join key as a Bearer header", { status: 401 });
      const safe = (url.searchParams.get("name") ?? "").replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 48);
      if (!safe) return new Response("name required", { status: 400 });
      const dir = join(OPT_DIR, "thumbs");
      mkdirSync(dir, { recursive: true });
      const dest = join(dir, `${safe}.png`);
      const newNameRefused = (): Response | null => {
        if (existsSync(dest)) return null;
        let metaNow: Record<string, unknown> = {};
        try { const mp = join(dir, "meta.json"); if (existsSync(mp)) metaNow = JSON.parse(readFileSync(mp, "utf8")); } catch { }
        if (Object.hasOwn(metaNow, safe)) return null;
        const names = new Set([...readdirSync(dir).filter((f) => f.endsWith(".png")).map((f) => f.slice(0, -4)), ...Object.keys(metaNow)]);
        if (thumbLimits.max > 0 && names.size >= thumbLimits.max) return new Response(`the portrait store is full (its limit is ${thumbLimits.max} names)`, { status: 507 });
        if (diskNearlyFull(400_000)) return new Response("the server's disk is nearly full", { status: 507 });
        return null;
      };
      { const no = newNameRefused(); if (no) return no; }
      const height = Number(url.searchParams.get("height"));
      const hOk = Number.isFinite(height) && height > 0.2 && height < 20;
      const perf = avatarPerfParam(url.searchParams.get("perf"), url.searchParams.get("v"));
      if (hOk || perf) {
        const metaPath = join(dir, "meta.json");
        let meta: Record<string, { h?: number; perf?: AvatarPerf }> = {};
        try { if (existsSync(metaPath)) meta = JSON.parse(readFileSync(metaPath, "utf8")); } catch { }
        meta[safe] = { ...meta[safe], ...(hOk ? { h: Math.round(height * 100) / 100 } : {}), ...(perf ? { perf } : {}) };
        atomicWrite(metaPath, JSON.stringify(meta));
      }
      const force = url.searchParams.get("force") === "1";
      if (force && JOIN_TOKEN && !first.key) return new Response("replacing a portrait takes the join key", { status: 403 });
      if (existsSync(dest) && !force) return new Response(JSON.stringify({ ok: true, existed: true, perf: !!perf }),
        { headers: { "content-type": "application/json" } });
      const body = await readCappedBytes(req, 400_000);
      if (body === null) return new Response("thumb too large", { status: 413 });
      if (JOIN_TOKEN && !principalStillHolds(first, sender())) return new Response("not kept: your sign-in ended while the picture was on its way", { status: 401 });
      if (body.length === 0 && perf) return new Response(JSON.stringify({ ok: true, meta: true, perf: true }), { headers: { "content-type": "application/json" } });
      // a small file can unpack to gigabytes in everybody's browser: go by the size in its header (the page sends 256)
      const px = sniffImage(body) === "png" ? imageDims(body, "png") : null;
      if (!px) return new Response("not a PNG", { status: 415 });
      if (Math.max(...px) > 1024) return new Response(`a portrait is at most 1024 px on a side; this is ${px[0]}×${px[1]}`, { status: 413 });
      { const no = newNameRefused(); if (no) return no; }
      writeFileSync(dest, body);
      console.log(`[thumb] ${safe} (${(body.length / 1000).toFixed(0)}KB${force ? ", forced" : ""})`);
      return new Response(JSON.stringify({ ok: true }), { headers: { "content-type": "application/json" } });
    },
  },
  {
    match: (u) => u.pathname === "/library-list",
    handler: ({ url }) => {
      const rel = url.searchParams.get("dir") ?? "";
      const out: { path: string; size: number }[] = [];
      const filter = (name: string) => !isServingArtifact(name);
      for (const base of [OPT_DIR, LIBRARY_DIR]) {
        for (const f of listLibraryFiles(base, rel, { filter })) out.push({ path: f.rel, size: f.size });
      }
      const seen = new Set<string>();
      const uniq = out.filter((f) => !seen.has(f.path) && seen.add(f.path));
      return new Response(JSON.stringify(uniq), {
        headers: { "content-type": "application/json", "cache-control": "no-store" },
      });
    },
  },
  {
    match: (u) => u.pathname === "/library-models",
    handler: ({ url }) => {
      const q = (url.searchParams.get("q") ?? "").toLowerCase().split(/\s+/).filter(Boolean);
      const files = new Map<string, { score: number; preview: string | null }>();
      const seenDisk = new Set<string>();
      for (const base of [LIBRARY_DIR, OPT_DIR]) {
        const filter = (n: string) => !isServingArtifact(n);
        const listed = [
          ...listLibraryFiles(base, "eidoverse/assets/models", { maxDepth: 4, filter }),
          ...(isExtrasLayout(base) ? listLibraryFiles(base, "assets/models", { maxDepth: 4, filter }) : []),
        ];
        const previews = new Set(listed.filter((f) => /_preview\.jpg$/i.test(f.rel)).map((f) => f.rel));
        for (const f of listed) {
          if (seenDisk.has(f.file)) continue;
          seenDisk.add(f.file);
          const name = basename(f.rel);
          if (!name.endsWith(".glb")) continue;
          const low = name.toLowerCase();
          const score = q.length ? q.filter((t) => low.includes(t)).length : 1;
          if (score > 0) {
            const cur = files.get(f.rel);
            const prevRel = f.rel.replace(/\.glb$/i, "_preview.jpg");
            const prev = previews.has(prevRel) ? prevRel : null;
            files.set(f.rel, { score: Math.max(cur?.score ?? 0, score), preview: cur?.preview ?? prev });
          }
        }
      }
      const hits = [...files]
        .sort((a, b) => b[1].score - a[1].score || a[0].localeCompare(b[0]))
        .slice(0, 60)
        .map(([rel, meta]) => {
          const f = basename(rel);
          const libOpt = join(OPT_DIR, rel.slice(0, -f.length));
          const libSrc = variantSource(rel, { opt: OPT_DIR, library: LIBRARY_DIR })!;
          const rebuildable = existsSync(libSrc);
          return {
            path: rel,
            rebuildable,
            opt: (({ min: _none, ...rest }) => rest)(variantStatus(join(libOpt, f), libOpt, { source: libSrc })),
            ...perfPair(rel, libSrc),
            name: f.replace(/\.glb$/i, "").replace(/_/g, " ").slice(0, 48),
            preview: meta.preview,
            credits: creditsFor(libraryCredits(), rel),
          };
        });
      const storeDir = join(OPT_DIR, "store");
      if (existsSync(storeDir)) {
        let man: Record<string, { name?: string; by?: string; ts?: number; catalog?: false }> = {};
        try { man = JSON.parse(readFileSync(join(storeDir, "manifest.json"), "utf8")); } catch { }
        const store = readdirSync(storeDir)
          .filter((f) => isStoreOriginal(f) && man[f.replace(/\.glb$/i, "")]?.catalog !== false)
          .map((f) => {
            const hash = f.replace(/\.glb$/i, "");
            const m = man[hash];
            return { f, name: (m?.name ?? `conjured ${hash.slice(0, 8)}`).slice(0, 48), ts: m?.ts ?? 0,
              score: q.length ? q.filter((t) => (m?.name ?? "").toLowerCase().includes(t)).length : 1 };
          })
          .filter((s) => s.score > 0)
          .sort((a, b) => b.ts - a.ts)
          .slice(0, 30)
          .map(({ f, name }) => ({ path: `store/${f}`, name, preview: null as string | null, rebuildable: true,
            opt: variantStatus(join(storeDir, f), STORE_MIN), ...perfPair(`store/${f}`, join(storeDir, f)) }));
        hits.push(...store);
      }
      return new Response(JSON.stringify(hits), {
        headers: { "content-type": "application/json", "cache-control": "no-store" },
      });
    },
  },
  // spec/EIDO-URIS.md §3: exactly the bytes an address names (the original upload, never a variant), cached forever
  {
    match: (u) => /^\/eido\/sha256\/[0-9a-f]{64}$/.test(u.pathname),
    handler: ({ req, url }) => {
      const file = eidoFile(url.pathname.slice("/eido/sha256/".length));
      if (!file) return new Response("not found", { status: 404 });
      return serveFrom(dirname(file), basename(file), true, req, true);
    },
  },
  {
    match: (u) => u.pathname.startsWith("/library/"),
    handler: ({ req, url }) => {
      const rel0 = url.pathname.slice("/library/".length); const eh = hexOfLibRel(rel0);
      // url.pathname keeps percent-encoding; libraryRel() decodes it to the disk name (and refuses a decoded ".."), the
      // same function every resolver reads a lib through (server/lib-file.ts), so they agree on every name
      const dec = eh ? rel0 : libraryRel(rel0);
      if (dec === null) return new Response("forbidden", { status: 403 });
      const rel = eh ? eidoRel(eh) ?? rel0 : dec;
      const versioned = url.searchParams.has("v") || rel.startsWith("store/");
      // ?native=1: provenance bytes, never the optimized shadow (native importers may lack Draco/WebP decoders)
      if (url.searchParams.get("native") === "1" && /\.(glb|vrm)$/i.test(rel)) {
        const patched = normalize(join(PATCH_DIR, rel));
        if (patched.startsWith(PATCH_DIR + sep) && existsSync(patched)) return serveFrom(PATCH_DIR, rel, true, req, versioned);
        return serveFrom(originalRung(rel) ?? LIBRARY_DIR, rel, true, req, versioned);   // after a deliberate patch, the original
      }
      {
        const p = normalize(join(PATCH_DIR, rel));
        if (p.startsWith(PATCH_DIR) && existsSync(p)) return serveFrom(PATCH_DIR, rel, true, req, versioned);
      }
      // KTX2 is negotiated (GLBs, VRMs, loose images): parsers without a decoder throw on its required
      // extension, so only ?ktx2=<key> gets it.
      const negotiable = rel.endsWith(".glb") || rel.endsWith(".vrm") || /\.(png|jpe?g)$/i.test(rel);
      const wantKtx2 = wantsKtx2(url.searchParams) && negotiable;
      const lodAsked = url.searchParams.get("lod");
      const wantLod = lodAsked === LOD_RECIPE && wantKtx2 && rel.endsWith(".glb");
      let lodFinal = false;
      let lodState: string | null = null;
      if (wantLod) {
        const lRel = lodVariantPath(rel);
        const l = normalize(join(OPT_DIR, lRel));
        const src = variantSource(rel, { opt: OPT_DIR, library: LIBRARY_DIR });
        const freshOverSource = (p: string) => freshOver(p, src);
        if (l.startsWith(OPT_DIR) && existsSync(l) && freshOverSource(l)) return serveFrom(OPT_DIR, lRel, true, req, versioned, false, { variant: true, headers: { "x-eidoverse-lod": "variant" } });
        const marker = `${l}.failed`;
        if (l.startsWith(OPT_DIR) && existsSync(marker) && freshOverSource(marker)) {
          let content = "";
          try { content = readFileSync(marker, "utf8"); } catch { }
          const kind = lodVerdictKind(content);
          lodFinal = lodVerdictFinal(content);
          lodState = lodFinal ? `refused=${kind}` : `provisional; verdict=${kind ?? "unknown"}`;
        } else lodState = "provisional";
      } else if (lodAsked != null) lodState = "provisional; generation=unrecognized";
      const lodHeader = lodState ? { "x-eidoverse-lod": lodState } : undefined;
      if (wantKtx2) {
        const kRel = rel.endsWith(".glb") ? `${rel}.ktx2.glb`
          : rel.endsWith(".vrm") ? `${rel}.ktx2.vrm` : `${rel}.ktx2`;
        const k = normalize(join(OPT_DIR, kRel));
        if (k.startsWith(OPT_DIR) && existsSync(k)) {
          let fresh = true;
          if (rel.endsWith(".vrm")) fresh = freshOver(k, variantSource(rel, { opt: OPT_DIR, library: LIBRARY_DIR }));
          let ktx2Stale = false;
          if (lodFinal) ktx2Stale = !freshOver(k, variantSource(rel, { opt: OPT_DIR, library: LIBRARY_DIR }));
          const finalHere = lodFinal && !ktx2Stale;
          const header = ktx2Stale ? { "x-eidoverse-lod": `${lodState!.replace(/^refused=/, "provisional; verdict=")}; ktx2=stale` } : lodHeader;
          if (fresh) return serveFrom(OPT_DIR, kRel, true, req, versioned, lodAsked != null && !finalHere, { variant: true, headers: header });
        }
      }
      const provisional = wantKtx2 || (lodAsked != null && !wantLod);
      const deepHeader = lodFinal ? { "x-eidoverse-lod": `${lodState}; ktx2=undecided` } : lodHeader;
      if (rel.startsWith("store/")) {
        const minRel = `store-min/${rel.slice("store/".length)}`;
        const min = normalize(join(OPT_DIR, minRel));
        if (min.startsWith(OPT_DIR) && existsSync(min)) return serveFrom(OPT_DIR, minRel, true, req, true, provisional, { headers: deepHeader });
      }
      const opt = normalize(join(OPT_DIR, rel));
      if (opt.startsWith(OPT_DIR) && existsSync(opt)) return serveFrom(OPT_DIR, rel, true, req, versioned, provisional, { headers: deepHeader });
      return serveFrom(LIBRARY_DIR, rel, true, req, versioned, provisional, { headers: deepHeader });
    },
  },
  {
    match: (u) => u.pathname.startsWith("/node_modules/"),
    handler: ({ req, url }) => serveFrom(join(ROOT, "client"), url.pathname.slice(1), true, req),
  },
  {
    match: (u) => u.pathname.startsWith("/shared/"),
    handler: ({ req, url }) => serveFrom(join(ROOT, "shared"), url.pathname.slice("/shared/".length), false, req),
  },
  {
    match: (u) => u.pathname === "/health",
    handler: () => new Response(JSON.stringify({ ok: true, nonce: process.env.BENCH_NONCE ?? null, pid: process.pid,
      recording: RECORD ? (framesStatus.stopped ? "stopped" : "on") : "off", ...(RECORD && framesStatus.stopped ? { recordingStopped: framesStatus.stopped } : {}) }),
      { headers: { "content-type": "application/json" } }),
  },
  {
    match: (u) => u.pathname === "/client-version",
    handler: () => {
      const now = Date.now();
      if (!clientVersionCache || now - clientVersionCache.at > 5000) {
        let newest = 0;
        const dir = join(ROOT, "client");
        const walk = (d: string, depth: number) => {
          if (depth > 3) return;
          for (const e of readdirSync(d, { withFileTypes: true })) {
            if (e.name === "node_modules") continue;
            const p = join(d, e.name);
            if (e.isDirectory()) walk(p, depth + 1);
            else newest = Math.max(newest, Bun.file(p).lastModified);
          }
        };
        try { walk(dir, 0); } catch { }
        clientVersionCache = { at: now, v: String(newest) };
      }
      return new Response(clientVersionCache.v, { headers: { "content-type": "text/plain", "cache-control": "no-store" } });
    },
  },
  {
    match: (u) => u.pathname === "/favicon.ico",
    handler: () =>
      new Response(
        `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32">
           <style>path{fill:#8fe8c8}@media (prefers-color-scheme:light){path{fill:#1d7a5f}}</style>
           <path d="M6.361 4 L25 4 L25 12 L21 12 L21 8 L2.407 8 A14.5 14.5 0 0 1 6.361 4 Z"/>
           <path d="M2.407 24 L21 24 L21 20 L25 20 L25 28 L6.361 28 A14.5 14.5 0 0 1 2.407 24 Z"/>
           <path d="M9.335 14 L28.861 14 A14.5 14.5 0 0 1 28.861 18 L9.335 18 A5.539 5.539 0 0 1 9.335 14 Z"/>
         </svg>`,
        { headers: { "content-type": "image/svg+xml", "cache-control": "public, max-age=86400" } },
      ),
  },
  {
    match: (u) => u.pathname.toLowerCase() === "/agents.md",
    handler: ({ req }) =>
      agentGuideResponse(req),
  },
  {
    match: (u) => u.pathname === "/docs/operator/TRANSLATING-OLD-WORLDS.md" || u.pathname === "/docs/TRANSLATING-OLD-WORLDS.md",
    handler: ({ req }) => serveFrom(ROOT, "docs/operator/TRANSLATING-OLD-WORLDS.md", false, req),
  },
  {
    match: (u) => u.pathname === "/" || u.pathname === "/index.html",
    handler: ({ req }) => serveFrom(join(ROOT, "client"), "index.html", false, req),
  },
  {
    match: () => true,
    handler: ({ req, url }) => serveFrom(join(ROOT, "client"), url.pathname.slice(1), false, req),
  },
];

/** COOP same-origin + COEP credentialless on EVERY response, so the page is cross-origin isolated (multi-threaded ORT
 *  for local speech). Why credentialless, and what the client loads cross-origin: docs/research/library-serving.md. */
function isolate(res: Response): Response {
  // a successful /ws upgrade returns no Response (Bun owns the socket): never touch it
  if (!res) return res;
  if (res.status === 101) return res;
  res.headers.set("cross-origin-opener-policy", "same-origin");
  res.headers.set("cross-origin-embedder-policy", "credentialless");
  if ((res.headers.get("content-type") ?? "").startsWith("text/html") && !res.headers.has("content-security-policy")) res.headers.set("content-security-policy", cspFor());
  return res;
}

/** One pass over the table, first match wins; a successful /ws upgrade returns no Response. */
export function route(req: Request, srv: Srv): Response | Promise<Response> {
  const url = new URL(req.url);
  for (const r of ROUTES) {
    if (!r.match(url, req)) continue;
    const out = r.handler({ req, url, srv });
    const done = (res: Response) => markOldRoute(url.pathname, isolate(res));
    return out instanceof Promise ? out.then(done) : done(out);
  }
  return isolate(new Response("not found", { status: 404 }));
}
