import { readFileSync, statSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { admitVideoSources, noteSourceState, forgetSourceState, sourceStateOf, VIDEO_SOURCE_ID, SOURCE_STATES, OFFER_GAP_MS } from "../shared/video.js";

export const VIEWER_SESSION_CAP = 4;
export { OFFER_GAP_MS };
export const POLL_MS = 5_000;
export const SWEEP_MS = 1_000;
export const APPLIANCE_TIMEOUT_MS = 5_000;
export const SDP_MAX = 64 * 1024;

type Source = { id: string; whep: string; user?: string; pass?: string; api?: string; path?: string; ended: boolean };
type Session = { id: string; resource: string | null; source: string; world: any; entity: string; client: any; bound: string; auth?: string };

const SOURCES = new Map<string, Source>();
const SESSIONS = new Map<string, Session>();
const LAST_BYTES = new Map<string, number>();
const LAST_OFFER = new WeakMap<object, number>();
const IN_FLIGHT = new WeakMap<object, Map<string, string>>();
let FILE = "";
let FILE_STAMP = "";

const httpUrl = (s: unknown): string | null => {
  if (typeof s !== "string" || s.length > 2048) return null;
  try { const u = new URL(s); return (u.protocol === "http:" || u.protocol === "https:") && !u.username && !u.password ? u.toString() : null; } catch { return null; }
};
export const STATE_MAX = 64 * 1024;
/** A response body as text, or null once it passes max bytes (the rest is never read). */
async function readCapped(r: Response, max: number): Promise<string | null> {
  const reader = r.body?.getReader(); if (!reader) return "";
  const parts: Uint8Array[] = []; let n = 0;
  for (;;) {
    const { done, value } = await reader.read(); if (done) break;
    n += value.byteLength; if (n > max) { await reader.cancel().catch(() => {}); return null; }
    parts.push(value);
  }
  return new TextDecoder().decode(Buffer.concat(parts));
}
const basic = (s: Source) => (s.user ? "Basic " + Buffer.from(`${s.user}:${s.pass ?? ""}`).toString("base64") : undefined);

/** Parse a registry document into sources and the ids it dropped (by id only: a bad entry's contents aren't echoed). */
export function parseRegistry(doc: unknown): { sources: Source[]; dropped: string[] } {
  const out: Source[] = []; const dropped: string[] = [];
  const raw = doc && typeof doc === "object" && (doc as any).sources && typeof (doc as any).sources === "object" ? (doc as any).sources : {};
  for (const [id, e] of Object.entries<any>(raw)) {
    const whep = httpUrl(e?.whep); const api = e?.api === undefined ? undefined : httpUrl(e.api);
    const path = e?.path === undefined ? undefined : typeof e.path === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(e.path) ? e.path : null;
    const okCred = (e?.user === undefined || (typeof e.user === "string" && e.user.length <= 128)) && (e?.pass === undefined || (typeof e.pass === "string" && e.pass.length <= 256));
    if (!VIDEO_SOURCE_ID.test(id) || !whep || api === null || path === null || (api && !path) || !okCred || (e?.ended !== undefined && typeof e.ended !== "boolean")) { dropped.push(id); continue; }
    out.push({ id, whep, user: e.user, pass: e.pass, api: api ?? undefined, path: path ?? undefined, ended: e.ended === true });
  }
  return { sources: out, dropped };
}

const entryKey = (s: Source) => JSON.stringify([s.whep, s.user ?? null, s.pass ?? null, s.api ?? null, s.path ?? null, s.ended]);
/** Install a registry: admit its ids at the door, forget the revoked ones, close their sessions. Returns what changed. */
export function installSources(list: Source[]): { admitted: string[]; revoked: string[] } {
  const before = new Map(SOURCES);
  SOURCES.clear(); for (const s of list) SOURCES.set(s.id, s);
  const { admitted } = admitVideoSources([...SOURCES.keys()]);
  const revoked = [...before.keys()].filter((id) => !SOURCES.has(id));
  for (const id of revoked) { forgetSourceState(id); LAST_BYTES.delete(id); for (const s of [...SESSIONS.values()]) if (s.source === id) void closeSession(s, "the operator revoked this source", "revoked"); }
  for (const [id, old] of before) {
    const now = SOURCES.get(id); if (!now || entryKey(now) === entryKey(old)) continue;
    forgetSourceState(id); LAST_BYTES.delete(id);
    for (const s of [...SESSIONS.values()]) if (s.source === id) void closeSession(s, now.ended ? `the source '${id}' has ended` : "the operator changed this source", now.ended ? "ended" : "source-changed");
  }
  for (const s of SOURCES.values()) if (s.ended) noteSourceState(s.id, { state: "ended", at: Date.now() });
  return { admitted, revoked };
}

/** Read the operator's registry file (VIDEO_SOURCES). No file named: nothing admitted. An unreadable or unparsable
 *  file keeps what was installed and says so: a typo mid-event doesn't take every screen down. */
export function loadSourcesFile(file = FILE): void {
  FILE = file;
  if (!file) { installSources([]); console.log("[video] no VIDEO_SOURCES file: no video source is admitted (every video write is refused)"); return; }
  let doc: unknown;
  try { const st = statSync(file); FILE_STAMP = `${st.mtimeMs}:${st.size}`; doc = JSON.parse(readFileSync(file, "utf8")); }
  catch (e) { console.warn(`[video] VIDEO_SOURCES couldn't be read (${(e as Error).name}): keeping the ${SOURCES.size} source(s) already admitted`); return; }
  const { sources, dropped } = parseRegistry(doc);
  const { admitted, revoked } = installSources(sources);
  console.log(`[video] sources admitted: ${admitted.join(", ") || "none"}${dropped.length ? `; dropped as malformed: ${dropped.join(", ")}` : ""}${revoked.length ? `; revoked: ${revoked.join(", ")}` : ""}`);
}
function reloadIfChanged() {
  if (!FILE) return;
  try { const st = statSync(FILE); if (`${st.mtimeMs}:${st.size}` !== FILE_STAMP) loadSourcesFile(FILE); } catch { /* gone: keep what's installed */ }
}

async function observe(s: Source): Promise<void> {
  if (s.ended) { noteSourceState(s.id, { state: "ended", at: Date.now() }); return; }
  if (!s.api || !s.path) return;
  try {
    const r = await fetch(new URL(`v3/paths/get/${s.path}`, s.api.endsWith("/") ? s.api : s.api + "/"), { headers: basic(s) ? { authorization: basic(s)! } : {}, redirect: "error", signal: AbortSignal.timeout(APPLIANCE_TIMEOUT_MS) });
    if (SOURCES.get(s.id) !== s) return;
    if (r.status === 404) { LAST_BYTES.delete(s.id); noteSourceState(s.id, { state: "offline", at: Date.now() }); return; }
    if (!r.ok) return;
    const text = await readCapped(r, STATE_MAX); if (text === null) return;
    const j: any = JSON.parse(text);
    if (SOURCES.get(s.id) !== s) return;
    const bytes = Number(j?.bytesReceived); const prev = LAST_BYTES.get(s.id);
    if (Number.isFinite(bytes)) LAST_BYTES.set(s.id, bytes);
    if (j?.ready !== true) { noteSourceState(s.id, { state: "offline", at: Date.now() }); return; }
    // mediamtx reports a path ready while its publisher sends nothing: live needs bytesReceived to grow between polls
    if (!Number.isFinite(bytes)) return;
    if (prev === undefined) { forgetSourceState(s.id); return; }
    noteSourceState(s.id, { state: bytes > prev ? "live" : "offline", at: Date.now() });
  } catch { /* unreachable: leave it to go stale (unknown), never guess */ }
}

/** Read every source's state from its appliance once. */
export async function observeAll(): Promise<void> { await Promise.all([...SOURCES.values()].map(observe)); }

/** What each world is told: every admitted source's last observation, as an age. */
export function stateFrame(now = Date.now()) {
  const states = [...SOURCES.keys()].map((id) => { const o = sourceStateOf(id); return o && SOURCE_STATES.includes(o.state) ? { source: id, state: o.state, ageMs: Math.max(0, now - o.at) } : null; }).filter(Boolean);
  return { type: "video-state", states, admitted: [...SOURCES.values()].filter((s) => !s.ended).map((s) => s.id) };
}

const videoOf = (world: any, entity: string): any => world?.state?.entities?.[entity]?.video;
/** Does this viewer perceive the screen (server/sight.ts: inspects, or a seen thing)? One it doesn't (hidden, or a proxy)
 *  answers every question here exactly as an id with no video does, and a session on it closes as one whose video came
 *  down: what is hidden, and whether it shows anything, is inspection. A world without its sight perceives nothing. */
const perceives = (c: any, world: any, entity: string): boolean => world?.sight?.perceives?.(c, entity) === true;
const boundOf = (world: any, entity: string): string | null => { const v = videoOf(world, entity); return v && typeof v === "object" && typeof v.source === "string" ? JSON.stringify([v.source]) : null; };

async function closeSession(s: Session, why: string, code: string): Promise<void> {
  if (!SESSIONS.delete(s.id)) return;
  try { s.client?.ws?.send(JSON.stringify({ type: "video-closed", session: s.id, id: s.entity, why, code })); } catch { /* gone */ }
  // mediamtx reaps idle WHEP sessions, so a DELETE it refuses or doesn't answer isn't retried
  if (s.resource) {
    try { const r = await fetch(s.resource, { method: "DELETE", headers: s.auth ? { authorization: s.auth } : {}, redirect: "error", signal: AbortSignal.timeout(APPLIANCE_TIMEOUT_MS) }); if (!r.ok && r.status !== 404) console.warn(`[video] the appliance for '${s.source}' refused closing a session (${r.status}); it reaps idle sessions itself`); }
    catch { console.warn(`[video] the appliance for '${s.source}' didn't answer closing a session; it reaps idle sessions itself`); }
  }
}

/** A Location, resolved against the WHEP URL, if it is on that URL's own origin; null otherwise (or if it doesn't parse). */
function sameOrigin(loc: string | null, whep: string): string | null {
  if (!loc) return null;
  try { const u = new URL(loc, whep); return u.origin === new URL(whep).origin ? u.toString() : null; } catch { return null; }
}

/** A viewer's offer for the screen on `entity`: refusals say why in words, never naming the endpoint. */
export async function offer(c: any, msg: any, now = Date.now()): Promise<object> {
  const req = typeof msg?.req === "string" ? msg.req.slice(0, 64) : null;
  const no = (why: string, code: string, extra: object = {}) => ({ type: "video-error", req, id: typeof msg?.id === "string" ? msg.id.slice(0, 128) : null, why, code, ...extra });
  if (!c?.world || c.spectator) return no("only someone in this world can watch its screens", "spectator");
  const last = LAST_OFFER.get(c) ?? -Infinity;
  if (now - last < OFFER_GAP_MS) return no(`too soon: one offer every ${OFFER_GAP_MS / 1000} s`, "too-soon", { retryAfterMs: Math.ceil(OFFER_GAP_MS - (now - last)) });
  LAST_OFFER.set(c, now);
  if (typeof msg.id !== "string" || typeof msg.sdp !== "string" || !msg.sdp || msg.sdp.length > SDP_MAX) return no("video-offer is {id, sdp, req?}: the screen's thing and an SDP offer", "malformed");
  const v = perceives(c, c.world, msg.id) ? videoOf(c.world, msg.id) : undefined;
  if (!v || typeof v !== "object") return no(`${msg.id} has no video`, "no-video");
  const src = SOURCES.get(v.source);
  if (!src) return no(`the source '${String(v.source).slice(0, 40)}' isn't admitted on this server`, "not-admitted");
  if (src.ended) return no(`the source '${src.id}' has ended`, "ended");
  let inFlight = IN_FLIGHT.get(c); if (!inFlight) IN_FLIGHT.set(c, inFlight = new Map());
  const screens = new Set([...SESSIONS.values()].filter((s) => s.client === c).map((s) => s.entity));
  for (const e of inFlight.keys()) screens.add(e);
  screens.delete(msg.id);
  if (screens.size >= VIEWER_SESSION_CAP) return no(`at most ${VIEWER_SESSION_CAP} screens at once`, "cap");
  const token = randomUUID(); inFlight.set(msg.id, token);
  try { return await connect(c, msg, src, token, inFlight, no); }
  finally { if (inFlight.get(msg.id) === token) inFlight.delete(msg.id); }
}

async function connect(c: any, msg: any, src: Source, token: string, inFlight: Map<string, string>, no: (why: string, code: string) => object): Promise<object> {
  const req = typeof msg?.req === "string" ? msg.req.slice(0, 64) : null;
  const world = c.world;
  const bound = boundOf(world, msg.id)!;
  let r: Response;
  try { r = await fetch(src.whep, { method: "POST", headers: { "content-type": "application/sdp", ...(basic(src) ? { authorization: basic(src)! } : {}) }, body: msg.sdp, redirect: "error", signal: AbortSignal.timeout(APPLIANCE_TIMEOUT_MS) }); }
  catch { return no("the projector didn't answer", "unreachable"); }
  const capped = await readCapped(r, SDP_MAX).catch(() => "");
  const answer = capped ?? "";
  if (r.status === 404) return no(`the source '${src.id}' isn't publishing`, "not-publishing");
  if (r.status !== 201) return no(`the projector refused the offer (${r.status})`, "refused");
  // WHEP closes a session by DELETE at its Location: one on another origin would be sent the read credential
  const resource = sameOrigin(r.headers.get("location"), src.whep);
  const s: Session = { id: randomUUID(), resource, source: src.id, world, entity: msg.id, client: c, bound, auth: basic(src) };
  if (!resource) return no("the projector's answer named no session this server can close", "refused");
  if (capped === null) { SESSIONS.set(s.id, s); await closeSession(s, "the projector's answer was too large", "refused"); return no(`the projector's answer was larger than ${SDP_MAX} bytes`, "refused"); }
  if (!answer) { SESSIONS.set(s.id, s); await closeSession(s, "the projector sent an empty answer", "refused"); return no("the projector sent an empty answer", "refused"); }
  if (c.world !== world || c.spectator || boundOf(world, msg.id) !== bound || !perceives(c, world, msg.id) || !world.clients?.has?.(c)) { SESSIONS.set(s.id, s); await closeSession(s, "the screen changed while connecting", "changed"); return no("the screen changed while connecting", "changed"); }
  const nowSrc = SOURCES.get(src.id);
  if (!nowSrc || entryKey(nowSrc) !== entryKey(src)) {
    const code = nowSrc ? "source-changed" : "revoked";
    SESSIONS.set(s.id, s); await closeSession(s, "the operator changed this source while connecting", code); return no("the operator changed this source while connecting", code);
  }
  if (inFlight.get(msg.id) !== token) { SESSIONS.set(s.id, s); await closeSession(s, "replaced by a newer offer", "replaced"); return no("replaced by a newer offer", "replaced"); }
  for (const old of [...SESSIONS.values()]) if (old.client === c && old.entity === msg.id) void closeSession(old, "replaced by a newer offer", "replaced");
  SESSIONS.set(s.id, s);
  return { type: "video-answer", req, id: msg.id, session: s.id, sdp: answer };
}

/** A viewer closes its own session. */
export async function close(c: any, msg: any): Promise<void> {
  const s = typeof msg?.session === "string" ? SESSIONS.get(msg.session) : undefined;
  if (s && s.client === c) await closeSession(s, "closed by the viewer", "closed-by-viewer");
}

/** Close every session a client holds, at once: it traveled, and its old world's screens mustn't count against its next. */
export async function retireClient(c: any): Promise<void> {
  await Promise.all([...SESSIONS.values()].filter((s) => s.client === c).map((s) => closeSession(s, "the viewer left", "viewer-left")));
}

/** Close every session whose binding no longer holds: its viewer left, or its screen's video changed or came down (or
 *  its viewer no longer perceives the screen, told exactly as a video that came down). */
export async function sweep(): Promise<void> {
  for (const s of [...SESSIONS.values()]) {
    if (!s.world?.clients?.has?.(s.client) || s.client.world !== s.world) await closeSession(s, "the viewer left", "viewer-left");
    else if (boundOf(s.world, s.entity) !== s.bound || !perceives(s.client, s.world, s.entity)) await closeSession(s, "the screen's video changed", "changed");
    else if (!SOURCES.has(s.source)) await closeSession(s, "the operator revoked this source", "revoked");
  }
}
export const sessionCount = (c?: any) => (c ? [...SESSIONS.values()].filter((s) => s.client === c).length : SESSIONS.size);

/** Start: load the registry, poll the appliance, broadcast the states, sweep the sessions. Returns a stop function. */
export function startVideo(worlds: () => Iterable<any>, file = process.env.VIDEO_SOURCES ?? ""): () => void {
  loadSourcesFile(file);
  let polling = false;
  const poll = setInterval(async () => {
    if (polling) return; polling = true;
    try { reloadIfChanged(); await observeAll();
      const frame = JSON.stringify(stateFrame());
      for (const w of worlds()) if (w.clients?.size) for (const c of w.clients) { try { c.ws.send(frame); } catch { /* gone */ } } }
    finally { polling = false; }
  }, POLL_MS);
  const sw = setInterval(() => { void sweep(); }, SWEEP_MS);
  return () => { clearInterval(poll); clearInterval(sw); };
}
