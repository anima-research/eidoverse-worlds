import { randomUUID } from "node:crypto";
import type { Client, World } from "./world.ts";
import { doorOf } from "./access.ts";
import { LIMITS } from "./limits.ts";

export type CaptureCapability = { version: 1; engine: "unreal"; scene: "underwater-prototype" | "world-projection" };
export function captureCapability(value: unknown): CaptureCapability | undefined {
  const v = value as Partial<CaptureCapability> | null;
  return v?.version === 1 && v.engine === "unreal" && (v.scene === "underwater-prototype" || v.scene === "world-projection")
    ? { version: 1, engine: "unreal", scene: v.scene } : undefined;
}
type Result = { ok: true; png: Uint8Array; engine: string; scene: string; render?: string }
  | { ok: false; err: string; status: number; retryAfter?: number };
type Pending = { renderer: Client; target: Client; world: World; gen?: number;
  finish: (r: Result) => void; engine: string; scene: string };
const PREFIX = "data:image/png;base64,";
const MAX_PNG = Math.floor((LIMITS.WS_MESSAGE_BYTES - 64 * 1024) / 4) * 3;

/** A browser renderer's note on how it drew a picture (client render/net_capture.js renderInfo), as the x-eidoverse-render
 *  header carries it: its JSON, percent-encoded (a header is bytes), at most 2 KB; anything else none. */
export function renderNote(v: unknown): string | undefined {
  if (!v || typeof v !== "object" || Array.isArray(v)) return undefined;
  let s: string; try { s = encodeURIComponent(JSON.stringify(v)); } catch { return undefined; }
  return s.length <= 2048 ? s : undefined;
}
export function pngFromDataURL(value: unknown): Buffer | null {
  if (typeof value !== "string" || !value.startsWith(PREFIX) || value.length > PREFIX.length + Math.ceil(MAX_PNG / 3) * 4) return null;
  const b64 = value.slice(PREFIX.length);
  if (!b64.length || b64.length % 4 || !/^[A-Za-z0-9+/]*={0,2}$/.test(b64)) return null;
  const png = Buffer.from(b64, "base64");
  if (png.length > MAX_PNG || png.length < 45 || !png.subarray(0, 8).equals(Buffer.from([137,80,78,71,13,10,26,10]))) return null;
  let at = 8, data = false;
  while (at + 12 <= png.length) {
    const len = png.readUInt32BE(at), type = png.toString("ascii", at + 4, at + 8);
    if (len > png.length - at - 12) return null;
    if (at === 8) {
      if (type !== "IHDR" || len !== 13) return null;
      const w = png.readUInt32BE(at + 8), h = png.readUInt32BE(at + 12);
      if (!w || !h || w > 4096 || h > 4096 || w * h > 8_388_608) return null;
    } else if (type === "IHDR") return null;
    if (type === "IDAT") data = true;
    at += len + 12;
    if (type === "IEND") return len === 0 && data && at === png.length ? png : null;
  }
  return null;
}

export function createScreenshotBroker({ timeoutMs = 12_000, cooldownMs = 2000, maxPending = 16, now = () => performance.now(),
  travelMs = 25_000, arrivalTimeoutMs = 40_000, pollMs = 200, recentMs = 5 * 60_000,
  queueMs = 20_000, maxQueued = 16, maxQueuedTotal = 64, budgetMs = 55_000, settleMarginMs = 2_000, pinnedGraceMs = 120_000, sweepAfterMs = 30_000,
  sweepBackoffMs = 15_000, sweepBackoffMaxMs = 10 * 60_000,
  /** How a queued request waits between looks at its renderers. Tests inject their own to decide who looks first. */
  pollSleep = (ms: number) => new Promise<void>((res) => setTimeout(res, ms)),
  allClients = (() => []) as () => Iterable<Client>,
  admits = (() => true) as (world: World, c: Client) => boolean,
  log = (line: string) => console.log(line), dropLogMs = 10_000 } = {}) {
  const pending = new Map<string, Pending>();
  const quote = (v: unknown, n: number = LIMITS.ID_LEN) => typeof v === "string" ? JSON.stringify(v.slice(0, n)) : "(invalid id)";
  const who = (c: Client) => quote(c.id);
  const dropLogged = new WeakMap<Client, { at: number; unlogged: number }>();
  function logDrop(c: Client, line: string) {
    const t = now(), d = dropLogged.get(c);
    if (d && t - d.at < dropLogMs) { d.unlogged++; return; }
    log(d?.unlogged ? `${line} (and ${d.unlogged} more from this connection dropped unlogged since its last line)` : line);
    dropLogged.set(c, { at: t, unlogged: 0 });
  }
  const last = new WeakMap<Client, number>();
  const travelling = new Map<string, { at: number; arrived: Promise<boolean> }>();
  const sent = new WeakMap<Client, { at: number; to: string }>();
  const pinnedSeen = new Map<string, number>();
  const roamerFailed = new WeakMap<Client, { until: number; count: number }>();
  const backedOff = (c: Client) => (roamerFailed.get(c)?.until ?? -Infinity) > now();
  const waiting: { world: World; engine: string; seq: number }[] = [];
  const eligible = (c: Client, engine: string) => engine === "auto" || (c.capture?.engine ?? "browser") === engine;
  const joinedAt = new WeakMap<Client, number>();
  const proven = new WeakSet<Client>();
  const pinned = (c: Client) => !!c.renderer && !c.roam && (!!c.trustedRenderer || proven.has(c));
  const noRenderer = (world: World, engine: string) =>
    `no ${engine === "auto" ? "" : engine + " "}renderer is currently serving world "${world.name}"`;
  let waitSeq = 0;
  const startedAt = now();
  const sleep = (ms: number) => new Promise<void>((res) => setTimeout(res, ms));
  const maxWait = () => travelMs + Math.max(arrivalTimeoutMs, timeoutMs);
  const asked = new Map<string, number>();
  const active = (c: Client, w: World) => c.world === w && w.clients.has(c) && !c.superseded
    && (c.ws.readyState == null || c.ws.readyState === 1);
  function retire(c: Client, leaving = true) {
    if (leaving && pinned(c) && c.world) pinnedSeen.set(c.world.name, now());
    for (const [id, p] of pending) if (p.renderer === c || p.target === c) {
      log(`[snap] ${id}: ${p.renderer === c ? "renderer" : "followed body"} ${who(c)} disconnected or changed session — 503`);
      p.finish({ ok: false, err: "screenshot participant disconnected or changed session", status: 503,
        ...(p.renderer === c ? { retryAfter: 2 } : {}) });
    }
  }
  function configure(c: Client, value: unknown) {
    retire(c, false);
    c.capture = (c.surface ?? "world") === "world" ? captureCapability(value) : undefined;
  }
  function request(world: World, follow: string, view = "first", engine = "auto",
    frame: { dist?: number; height?: number; pitch?: number; quality?: string } = {}, at?: string, callerBudgetMs?: number, signal?: AbortSignal): Promise<Result> {
    const fail = (err: string, status: number) => Promise.resolve<Result>({ ok: false, err, status });
    if (!["auto", "unreal", "browser"].includes(engine)) return fail("renderer must be auto, unreal, or browser", 400);
    const target = [...world.clients].find(c => c.id === follow && !c.spectator && active(c, world));
    if (!target) return fail(`"${follow}" is not present in "${world.name}"`, 404);
    asked.set(world.name, now());
    const ownDeadline = now() + Math.min(maxWait(), Math.max(budgetMs, timeoutMs + 2 * settleMarginMs));
    const deadline = typeof callerBudgetMs === "number" && Number.isFinite(callerBudgetMs) && callerBudgetMs > 0
      ? Math.min(ownDeadline, now() + callerBudgetMs - 500) : ownDeadline;
    if (!candidatesIn(world, engine).length) {
      if (engine === "unreal") return fail(noRenderer(world, "unreal"), 503);
      const late = Symbol("late");
      const journey = Math.max(0, deadline - now() - Math.min(timeoutMs, 3_000));
      let lateTimer: ReturnType<typeof setTimeout> | undefined;
      const tooLate = new Promise<typeof late>((res) => { lateTimer = setTimeout(() => res(late), journey); });
      return Promise.race([summon(world, "ask"), tooLate]).finally(() => clearTimeout(lateTimer)).then((arrived): Promise<Result> | Result => arrived === late
        ? { ok: false, err: `no renderer is serving world "${world.name}" yet; a roaming renderer is on its way, so ask again in a few seconds`, status: 503, retryAfter: 2 }
        : arrived
        ? dispatch(world, follow, view, engine, frame, target, Math.max(arrivalTimeoutMs, timeoutMs), at, deadline, signal)
        : { ok: false as const, err: doorOf(world) === "invite-only"
            ? `"${world.name}" is invite-only and no roaming renderer holding the renderers' credential is free, so no screenshot can be taken there now`
            : `${noRenderer(world, "auto")}, and no roaming renderer could come`, status: 503 });
    }
    return dispatch(world, follow, view, engine, frame, target, timeoutMs, at, deadline, signal);
  }
  const candidatesIn = (world: World, engine: string) => [...world.clients].filter(c => active(c, world) && (c.renderer || c.capture)
    && eligible(c, engine))
    .sort((a, b) => Number(!!b.capture) - Number(!!a.capture));
  const need = (c: Client) => {
    const w = c.world!;
    if (![...w.clients].some(o => o.tokenVerified && !o.spectator && active(o, w))) return 0;
    if ([...w.clients].some(o => o !== c && pinned(o) && active(o, w))) return 0;
    return now() - (asked.get(w.name) ?? -Infinity) >= recentMs ? 1 : 2;
  };
  function summon(world: World, mode: "ask" | "prewarm" | "sweep"): Promise<boolean> { return startSummon(world, mode).arrived; }
  function startSummon(world: World, mode: "ask" | "prewarm" | "sweep"): { sent: Client | null; arrived: Promise<boolean> } {
    const nothing = { sent: null, arrived: Promise.resolve(false) };
    const inFlight = travelling.get(world.name);
    if (inFlight && now() - inFlight.at < travelMs) return { sent: null, arrived: inFlight.arrived };
    const busy = new Set([...pending.values()].map(p => p.renderer));
    const enRoute = new Set([...travelling.keys()]);
    const onItsWay = (c: Client) => { const s = sent.get(c); return !!s && now() - s.at < travelMs && c.world?.name !== s.to; };
    const roamers = [...allClients()].filter(c => c.roam && c.renderer && c.world && active(c, c.world)
      && c.world !== world && !busy.has(c) && !enRoute.has(c.world.name) && !onItsWay(c) && admits(world, c))
      .map(c => ({ c, n: need(c), off: backedOff(c) }))
      .filter(r => mode === "ask" || (!r.off && (mode === "prewarm" ? r.n !== 2 : r.n === 0)))
      .sort((a, b) => Number(a.off) - Number(b.off) || a.n - b.n || (last.get(a.c) ?? 0) - (last.get(b.c) ?? 0))
      .map(r => r.c);
    const roamer = roamers[0];
    if (!roamer) return nothing;
    try { roamer.ws.send(JSON.stringify({ type: "renderer-travel", world: world.name })); }
    catch { return nothing; }
    const at = now();
    sent.set(roamer, { at, to: world.name });
    const arrived = new Promise<boolean>((resolve) => {
      const tick = () => {
        if (candidatesIn(world, "auto").length) {
          travelling.delete(world.name);
          if (roamer.world === world) roamerFailed.delete(roamer);
          return resolve(true);
        }
        if (now() - at >= travelMs) {
          travelling.delete(world.name);
          if (roamer.world !== world) {
            const count = (roamerFailed.get(roamer)?.count ?? 0) + 1;
            const wait = Math.min(sweepBackoffMs * 2 ** (count - 1), sweepBackoffMaxMs);
            roamerFailed.set(roamer, { until: now() + wait, count });
            log(`[snap] roamer ${who(roamer)} did not arrive in "${world.name}" within ${travelMs / 1000}s — it is sent nowhere for ${Math.round(wait / 1000)}s unless no other roamer can go`);
          }
          return resolve(false);
        }
        setTimeout(tick, pollMs);
      };
      setTimeout(tick, pollMs);
    });
    travelling.set(world.name, { at, arrived });
    return { sent: roamer, arrived };
  }
  async function dispatch(world: World, follow: string, view: string, engine: string,
    frame: { dist?: number; height?: number; pitch?: number; quality?: string }, target: Client, waitMs: number, at?: string,
    deadline = now() + waitMs, signal?: AbortSignal): Promise<Result> {
    const goneAway = (): Result => ({ ok: false, err: "the asker went away", status: 499 });
    if (signal?.aborted) return goneAway();
    const fail = (err: string, status: number): Result => ({ ok: false, err, status });
    const free = (olderThan: number) => pending.size >= maxPending ? undefined : candidatesIn(world, engine).find(c => now() - (last.get(c) ?? -Infinity) >= cooldownMs
      && ![...pending.values()].some(p => p.renderer === c) && (c.ws.getBufferedAmount?.() ?? 0) < 256_000
      && !waiting.some(t => t.world === world && t.seq < olderThan && eligible(c, t.engine)));
    const busy = (): Result => ({ ok: false, err: "renderers busy; retry in a few seconds", status: 429, retryAfter: 2 });
    if (!active(target, world)) return fail(`"${follow}" is not present in "${world.name}"`, 404);
    const gone = (): Result => ({ ok: false, err: noRenderer(world, engine), status: 503, retryAfter: 2 });
    if (!candidatesIn(world, engine).length) return gone();
    let renderer = free(Infinity);
    if (!renderer) {
      if (waiting.filter((t) => t.world === world).length >= maxQueued || waiting.length >= maxQueuedTotal) return busy();
      const ticket = { world, engine, seq: ++waitSeq };
      waiting.push(ticket);
      const queueUntil = Math.min(now() + queueMs, deadline - Math.min(timeoutMs, 3_000));
      try {
        for (;;) {
          if (now() >= queueUntil) return busy();
          await pollSleep(pollMs);
          if (signal?.aborted) return goneAway();
          if (!active(target, world)) return fail(`"${follow}" is not present in "${world.name}"`, 404);
          if (!candidatesIn(world, engine).length) return gone();
          if ((renderer = free(ticket.seq))) break;
        }
      } finally { waiting.splice(waiting.indexOf(ticket), 1); }
    }
    const chosen = renderer!;
    if (chosen.roam && now() - (joinedAt.get(chosen) ?? -Infinity) < arrivalTimeoutMs) waitMs = Math.max(waitMs, arrivalTimeoutMs);
    waitMs = Math.max(1, Math.min(waitMs, deadline - now()));
    if (!["first", "third", "selfie"].includes(view)) view = "first";
    const id = `capture-${randomUUID()}`;
    last.set(chosen, now());
    return new Promise(resolve => {
      const renderer = chosen;
      const timer = setTimeout(() => {
        log(`[snap] ${id} follow=${quote(follow)} view=${view}: no frame from ${who(renderer)} in ${waitMs / 1000}s ` +
          `(renderer ws buffered=${renderer.ws.getBufferedAmount?.() ?? "?"}) — 504`);
        p.finish({ ok: false, err: "renderer timed out", status: 504, retryAfter: 2 });
      }, waitMs);
      const p: Pending = { renderer, target, world, gen: renderer.gen,
        engine: renderer.capture?.engine ?? "browser", scene: renderer.capture?.scene ?? "world-fold",
        finish(r) { if (!pending.delete(id)) return; clearTimeout(timer); resolve(r); } };
      pending.set(id, p);
      try { renderer.ws.send(JSON.stringify({ type: "capture", id, follow, view, width: 960, height: 540,
        wait: Math.max(0, waitMs - settleMarginMs),
        ...(Object.keys(frame).length ? { frame } : {}), ...(at ? { at } : {}) })); }
      catch { log(`[snap] ${id}: send to renderer ${who(renderer)} failed — 503`); p.finish({ ok: false, err: "renderer unavailable", status: 503, retryAfter: 2 }); }
    });
  }
  function receive(c: Client, msg: { id?: unknown; dataUrl?: unknown; error?: unknown; render?: unknown }) {
    if (!(c.renderer || c.capture)) return logDrop(c, `[snap] ${quote(msg.id)}: reply from ${who(c)}, which is not a renderer — dropped`);
    const p = typeof msg.id === "string" ? pending.get(msg.id) : undefined;
    if (!p) return logDrop(c, `[snap] ${quote(msg.id)}: reply from ${who(c)} for an expired or unknown snap — dropped`);
    const stale = p.renderer !== c ? `it was sent to ${who(p.renderer)}` : p.gen !== c.gen ? "its session changed"
      : !active(c, p.world) ? `it is no longer in "${p.world.name}"` : !active(p.target, p.world) ? "the followed body left" : "";
    if (stale) return logDrop(c, `[snap] ${quote(msg.id)}: reply from ${who(c)} dropped — ${stale}`);
    if (typeof msg.error === "string" && msg.error.trim()) {
      const err = msg.error.trim().slice(0, 300);
      log(`[snap] ${msg.id}: renderer ${who(c)} replied without an image: ${quote(err, 200)} — 503`);
      return p.finish({ ok: false, err, status: 503, ...(/still loading/i.test(err) ? { retryAfter: 2 } : {}) });
    }
    const png = pngFromDataURL(msg.dataUrl);
    if (!png) log(`[snap] ${msg.id}: renderer ${who(c)} sent no valid PNG (${typeof msg.dataUrl === "string" ? `${msg.dataUrl.length} chars` : typeof msg.dataUrl}) — 502`);
    if (png) proven.add(c);
    p.finish(png ? { ok: true, png, engine: p.engine, scene: p.scene, ...(renderNote(msg.render) ? { render: renderNote(msg.render) } : {}) }
      : { ok: false, err: "renderer could not supply a valid image", status: 502 });
  }
  /** PRE-WARM: a body that can ask for screenshots (an agent) arrived in `world`. If no renderer serves it, send a roamer
   *  now, so the world is loaded by the time the first screenshot is asked. Fire-and-forget; idempotent per world. */
  function prewarm(world: World) {
    if (!candidatesIn(world, "auto").length) void summon(world, "prewarm");
  }
  /** SWEEP: every world with an agent in it and no renderer gets a PARKED roamer (one with no agent where it is), so
   *  the first screenshot there finds the world loaded. It covers what pre-warm doesn't (a roamer's watchdog restart,
   *  a renderer leaving, an agent that arrived while every roamer was busy). Run when a roamer joins and on a timer. */
  function sweep() {
    const worlds = new Set<World>();
    for (const c of allClients()) {
      if (!c.world || !active(c, c.world)) continue;
      if (c.tokenVerified && !c.spectator) worlds.add(c.world);
      if (pinned(c)) pinnedSeen.set(c.world.name, now());
    }
    if (now() - startedAt < sweepAfterMs) return;
    for (const w of worlds) {
      if (candidatesIn(w, "auto").length) continue;
      if (now() - (pinnedSeen.get(w.name) ?? -Infinity) < pinnedGraceMs) continue;
      void startSummon(w, "sweep");
    }
  }
  /** The server's client registry, for finding roaming renderers in other worlds. */
  function setClients(fn: () => Iterable<Client>) { allClients = fn; }
  /** Would `world` let this renderer in? Injected by the server (access.ts entryFor, watching) so the broker loads no server
   *  state; until wired, every world admits. */
  function setAdmission(fn: (world: World, c: Client) => boolean) { admits = fn; }
  /** The frame window (config.ts SNAP_TIMEOUT_SEC), injected by the server like the admission check, so this module
   *  never loads server config itself. */
  function setFrameTimeout(ms: number) { timeoutMs = ms; }
  /** A client has (re)joined a world: the server calls this at every join, travel included. A roamer that joined
   *  within the arrival window may still be loading that world (dispatch). */
  function noteJoin(c: Client) { joinedAt.set(c, now()); }
  /** The sweep's grace after a start (config.ts SNAP_SWEEP_GRACE_SEC), injected the same way. */
  function setSweepGrace(ms: number) { sweepAfterMs = ms; }
  return { request, receive, retire, configure, noteJoin, setClients, setAdmission, setFrameTimeout, setSweepGrace, prewarm, sweep,
    get pendingCount() { return pending.size; },
    /** The longest a request can wait: a roamer's journey, then its first frame. GET /snap sizes its own HTTP
     *  timeout from this. A request's own deadline is never later than this. */
    get maxWaitMs() { return maxWait(); } };
}
export const screenshots = createScreenshotBroker();
