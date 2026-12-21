import { randomUUID } from "node:crypto";
import type { Client, World } from "./world.ts";
import { doorOf } from "./access.ts";
import { LIMITS } from "./limits.ts";
import { inferenceBudget, type InferenceBudget } from "./inference-budget.ts";
import { normalizeVisionPreset, DEFAULT_VISION_SETTINGS, MIN_VISION_DIM, MAX_VISION_DIM, MIN_STREAM_FPS, MAX_STREAM_FPS_CEILING } from "../shared/vision.js";

export type CaptureCapability = {
  version: 1;
  engine: "unreal" | "browser";
  scene: "underwater-prototype" | "world-projection" | "world-fold";
  kind?: "vision";
  gpu?: boolean;
  vramMb?: number;
  maxWidth?: number;
  maxHeight?: number;
  maxFps?: number;
  drawOnDemand?: boolean;
};

export function captureCapability(value: unknown): CaptureCapability | undefined {
  const v = value as Partial<CaptureCapability> | null;
  if (!v || typeof v !== "object" || v.version !== 1) return undefined;
  const engine = v.engine;
  if (engine !== "unreal" && engine !== "browser") return undefined;
  let scene: CaptureCapability["scene"];
  if (engine === "unreal") {
    if (v.scene !== "underwater-prototype" && v.scene !== "world-projection") return undefined;
    scene = v.scene;
  } else {
    if (v.scene !== undefined && v.scene !== "world-fold") return undefined;
    scene = "world-fold";
  }
  const out: CaptureCapability = { version: 1, engine, scene };
  if (v.kind === "vision") out.kind = "vision";
  if (typeof v.gpu === "boolean") out.gpu = v.gpu;
  if (typeof v.vramMb === "number" && Number.isFinite(v.vramMb) && v.vramMb >= 0 && v.vramMb <= 262_144) out.vramMb = Math.round(v.vramMb);
  if (typeof v.maxWidth === "number" && Number.isFinite(v.maxWidth) && v.maxWidth >= MIN_VISION_DIM && v.maxWidth <= MAX_VISION_DIM) out.maxWidth = Math.round(v.maxWidth);
  if (typeof v.maxHeight === "number" && Number.isFinite(v.maxHeight) && v.maxHeight >= MIN_VISION_DIM && v.maxHeight <= MAX_VISION_DIM) out.maxHeight = Math.round(v.maxHeight);
  if (typeof v.maxFps === "number" && Number.isFinite(v.maxFps) && v.maxFps >= MIN_STREAM_FPS && v.maxFps <= MAX_STREAM_FPS_CEILING) out.maxFps = Math.round(v.maxFps * 100) / 100;
  if (typeof v.drawOnDemand === "boolean") out.drawOnDemand = v.drawOnDemand;
  return out;
}

export type ShotFormat = "png" | "jpeg" | "webp";
export type ShotOptions = {
  width?: number;
  height?: number;
  format?: ShotFormat;
  mode?: "on-demand" | "per-wake" | "stream";
  coalesceMs?: number;
};
export type ShotResult =
  | {
      ok: true;
      /** Delivered image bytes (always populated; kept named `png` for backward compatibility alongside `bytes`/`mime`). */
      png: Uint8Array;
      bytes: Uint8Array;
      mime: "image/png" | "image/jpeg" | "image/webp";
      width: number;
      height: number;
      requestedWidth: number;
      requestedHeight: number;
      clamped: boolean;
      clampReasons: string[];
      engine: string;
      scene: string;
    }
  | { ok: false; err: string; status: number; retryAfter?: number };

type Pending = {
  renderer: Client;
  target: Client;
  world: World;
  gen?: number;
  finish: (r: ShotResult, reportedRenderMs?: number) => void;
  engine: string;
  scene: string;
  requestedWidth: number;
  requestedHeight: number;
  explicitSize: boolean;
  deliveredTargetW: number;
  deliveredTargetH: number;
  clamped: boolean;
  clampReasons: string[];
  startedAt: number;
};

const PNG_PREFIX = "data:image/png;base64,";
const JPEG_PREFIX = "data:image/jpeg;base64,";
const WEBP_PREFIX = "data:image/webp;base64,";
const MAX_IMG = Math.floor((LIMITS.WS_MESSAGE_BYTES - 64 * 1024) / 4) * 3;
const MAX_DIM_DECODE = 4096;
const MAX_PIXELS_DECODE = 8_388_608;
const BASE64_RE = /^[A-Za-z0-9+/]*={0,2}$/;

function decodeBase64DataURL(value: unknown, prefix: string): Buffer | null {
  if (typeof value !== "string" || !value.startsWith(prefix) || value.length > prefix.length + Math.ceil(MAX_IMG / 3) * 4) return null;
  const b64 = value.slice(prefix.length);
  if (!b64.length || b64.length % 4 || !BASE64_RE.test(b64)) return null;
  const buf = Buffer.from(b64, "base64");
  return buf.length > MAX_IMG ? null : buf;
}

function parsePng(png: Buffer): { width: number; height: number } | null {
  if (png.length < 45 || !png.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) return null;
  let at = 8, data = false, width = 0, height = 0;
  while (at + 12 <= png.length) {
    const len = png.readUInt32BE(at), type = png.toString("ascii", at + 4, at + 8);
    if (len > png.length - at - 12) return null;
    if (at === 8) {
      if (type !== "IHDR" || len !== 13) return null;
      width = png.readUInt32BE(at + 8); height = png.readUInt32BE(at + 12);
      if (!width || !height || width > MAX_DIM_DECODE || height > MAX_DIM_DECODE || width * height > MAX_PIXELS_DECODE) return null;
    } else if (type === "IHDR") return null;
    if (type === "IDAT") data = true;
    at += len + 12;
    if (type === "IEND") return len === 0 && data && at === png.length ? { width, height } : null;
  }
  return null;
}

function parseJpeg(jpg: Buffer): { width: number; height: number } | null {
  if (jpg.length < 16 || jpg[0] !== 0xff || jpg[1] !== 0xd8 || jpg[jpg.length - 2] !== 0xff || jpg[jpg.length - 1] !== 0xd9) return null;
  let at = 2;
  let dims: { width: number; height: number } | null = null;
  let sawSos = false;
  while (at + 4 <= jpg.length) {
    if (jpg[at] !== 0xff) return null;
    while (at < jpg.length && jpg[at] === 0xff) at++;
    if (at >= jpg.length) return null;
    const marker = jpg[at++]!;
    if (marker === 0xd9) break;
    if (marker === 0xda) { sawSos = true; break; }
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) continue;
    if (at + 2 > jpg.length) return null;
    const segLen = jpg.readUInt16BE(at);
    if (segLen < 2 || at + segLen > jpg.length) return null;
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      if (segLen < 8) return null;
      const height = jpg.readUInt16BE(at + 3);
      const width = jpg.readUInt16BE(at + 5);
      if (!width || !height || width > MAX_DIM_DECODE || height > MAX_DIM_DECODE || width * height > MAX_PIXELS_DECODE) return null;
      dims = { width, height };
    }
    at += segLen;
  }
  return dims && sawSos ? dims : null;
}

function parseWebp(webp: Buffer): { width: number; height: number } | null {
  if (webp.length < 25 || webp.toString("ascii", 0, 4) !== "RIFF" || webp.toString("ascii", 8, 12) !== "WEBP") return null;
  const riffSize = webp.readUInt32LE(4);
  if (riffSize + 8 !== webp.length) return null;
  const fourcc = webp.toString("ascii", 12, 16);
  const chunkSize = webp.readUInt32LE(16);
  let width = 0, height = 0;
  if (fourcc === "VP8X") {
    if (webp.length < 30 || chunkSize !== 10) return null;
    width = 1 + (webp[24]! | (webp[25]! << 8) | (webp[26]! << 16));
    height = 1 + (webp[27]! | (webp[28]! << 8) | (webp[29]! << 16));
  } else if (fourcc === "VP8 ") {
    if (webp.length < 30 || (webp[20]! & 1) !== 0 || webp[23] !== 0x9d || webp[24] !== 0x01 || webp[25] !== 0x2a) return null;
    width = webp.readUInt16LE(26) & 0x3fff;
    height = webp.readUInt16LE(28) & 0x3fff;
  } else if (fourcc === "VP8L") {
    if (webp.length < 25 || webp[20] !== 0x2f) return null;
    const bits = webp.readUInt32LE(21);
    if ((bits >>> 29) !== 0) return null;
    width = (bits & 0x3fff) + 1;
    height = ((bits >>> 14) & 0x3fff) + 1;
  } else {
    return null;
  }
  if (!width || !height || width > MAX_DIM_DECODE || height > MAX_DIM_DECODE || width * height > MAX_PIXELS_DECODE) return null;
  return { width, height };
}

export function pngFromDataURL(value: unknown): Buffer | null {
  const buf = decodeBase64DataURL(value, PNG_PREFIX);
  return buf && parsePng(buf) ? buf : null;
}

export function imageFromDataURL(value: unknown): { bytes: Buffer; mime: "image/png" | "image/jpeg" | "image/webp"; width: number; height: number } | null {
  if (typeof value !== "string") return null;
  if (value.startsWith(PNG_PREFIX)) {
    const bytes = decodeBase64DataURL(value, PNG_PREFIX);
    const dims = bytes ? parsePng(bytes) : null;
    return bytes && dims ? { bytes, mime: "image/png", ...dims } : null;
  }
  if (value.startsWith(JPEG_PREFIX)) {
    const bytes = decodeBase64DataURL(value, JPEG_PREFIX);
    const dims = bytes ? parseJpeg(bytes) : null;
    return bytes && dims ? { bytes, mime: "image/jpeg", ...dims } : null;
  }
  if (value.startsWith(WEBP_PREFIX)) {
    const bytes = decodeBase64DataURL(value, WEBP_PREFIX);
    const dims = bytes ? parseWebp(bytes) : null;
    return bytes && dims ? { bytes, mime: "image/webp", ...dims } : null;
  }
  return null;
}

/**
 * Pixel-axis rights parity invariant (docs/design/LOCAL-INFERENCE-STACK.md §3.4):
 * A renderer's rights MUST NEVER be wider than the followed target's on ANY axis that reaches pixels.
 * Covers both entities (`inspect` in server/sight.ts) and speech (`readChat` / `isAdmin` in server/speech-gate.ts).
 * Returns a non-null refusal reason when the renderer out-privileges the target, else null.
 */
export function pixelAxisOutprivileges(world: World, renderer: Client, target: Client): string | null {
  // Include renderer.sightAll to cover the 66 ms Sight.flush() post-demotion window (server/sight.ts)
  const rInspects = Boolean(world.sight?.inspects?.(renderer) || renderer.sightAll);
  const tInspects = Boolean(world.sight?.inspects?.(target));
  if (rInspects && !tInspects) {
    return "renderer holds wider inspect rights than target (cannot render hidden entities for a non-inspecting resident)";
  }
  const rReadsChat = Boolean(world.isAdmin?.(renderer) || (renderer.actorId && world.log?.may?.(renderer.actorId, "readChat")));
  const tReadsChat = Boolean(world.isAdmin?.(target) || (target.actorId && world.log?.may?.(target.actorId, "readChat")));
  if (rReadsChat && !tReadsChat) {
    return "renderer holds wider readChat rights than target (cannot render private-booth speech for a non-readChat resident)";
  }
  return null;
}

/** World-owner stream consent gate (§3.4): defaults to allowed unless `@world.vision.allowStream === false`. */
export function worldAllowsStream(world: World): boolean {
  const vision = (world.log?.live?.state?.()?.entities?.["@world"]?.c as Record<string, any> | undefined)?.vision;
  if (vision && typeof vision === "object" && vision.allowStream === false) return false;
  return true;
}

export function createScreenshotBroker({ timeoutMs = 12_000, cooldownMs = 2000, maxPending = 16, now = () => performance.now(),
  travelMs = 25_000, arrivalTimeoutMs = 40_000, pollMs = 200, recentMs = 5 * 60_000,
  queueMs = 20_000, maxQueued = 16, maxQueuedTotal = 64, budgetMs = 55_000, settleMarginMs = 2_000, pinnedGraceMs = 120_000, sweepAfterMs = 30_000,
  sweepBackoffMs = 15_000, sweepBackoffMaxMs = 10 * 60_000,
  /** How a queued request waits between looks at its renderers. Tests inject their own to decide who looks first. */
  pollSleep = (ms: number) => new Promise<void>((res) => setTimeout(res, ms)),
  allClients = (() => []) as () => Iterable<Client>,
  admits = (() => true) as (world: World, c: Client) => boolean,
  budget = inferenceBudget as InferenceBudget,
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
  const lastOnDemand = new WeakMap<Client, number>();
  const travelling = new Map<string, { at: number; arrived: Promise<boolean> }>();
  const sent = new WeakMap<Client, { at: number; to: string }>();
  const pinnedSeen = new Map<string, number>();
  const roamerFailed = new WeakMap<Client, { until: number; count: number }>();
  const backedOff = (c: Client) => (roamerFailed.get(c)?.until ?? -Infinity) > now();
  const waiting: { world: World; engine: string; priority: number; seq: number }[] = [];
  const eligible = (c: Client, engine: string) => engine === "auto" || (c.capture?.engine ?? "browser") === engine;
  const joinedAt = new WeakMap<Client, number>();
  const pinned = (c: Client) => !!c.trustedRenderer && !!c.renderer && !c.roam;
  const noRenderer = (world: World, engine: string) =>
    `no ${engine === "auto" ? "" : engine + " "}renderer is currently serving world "${world.name}"`;
  let waitSeq = 0;
  const startedAt = now();
  const maxWait = () => travelMs + Math.max(arrivalTimeoutMs, timeoutMs);
  const asked = new Map<string, number>();
  const active = (c: Client, w: World) => c.world === w && w.clients.has(c) && !c.superseded
    && (c.ws.readyState == null || c.ws.readyState === 1);

  function startStream(
    world: World,
    follow: string,
    req: { width?: number; height?: number; format?: ShotFormat; fps?: number } = {},
  ): { ok: true; lease: ReturnType<InferenceBudget["activeStreams"]>[number]; clamp: any } | { ok: false; err: string; status: number } {
    const target = [...world.clients].find((c) => c.id === follow && !c.spectator && active(c, world));
    if (!target) return { ok: false, err: `"${follow}" is not present in "${world.name}"`, status: 404 };
    if (!worldAllowsStream(world)) {
      return { ok: false, err: `stream vision is disabled by the owner of world "${world.name}" (on-demand screenshots remain available)`, status: 403 };
    }
    const rawCands = rawCandidatesIn(world, "auto");
    const safeCands = rawCands.filter((c) => pixelAxisOutprivileges(world, c, target) === null);
    if (rawCands.length && !safeCands.length) {
      return { ok: false, err: `cannot stream for "${follow}": ${pixelAxisOutprivileges(world, rawCands[0]!, target)!}`, status: 403 };
    }
    const norm = normalizeVisionPreset(req, { width: 640, height: 360, format: "jpeg", fps: 1 }, { allowFps: true });
    const adm = budget.admitStream(follow, world.name, {
      width: norm.width,
      height: norm.height,
      format: norm.format,
      fps: norm.fps ?? 1,
    }, safeCands[0]?.capture);
    if (!adm.ok) return { ok: false, err: adm.reason, status: 503 };
    return { ok: true, lease: adm.lease, clamp: adm.clamp };
  }

  function stopStream(world: World | null, follow: string): boolean {
    if (!world) return false;
    return budget.releaseStream(world.name, follow);
  }

  function retire(c: Client, leaving = true) {
    if (leaving) {
      // Do not clear a newer takeover socket's lease when retiring a superseded predecessor
      if (!c.superseded && c.world) {
        budget.releaseStream(c.world.name, c.id);
      }
    }
    if (leaving && pinned(c) && c.world) pinnedSeen.set(c.world.name, now());
    for (const [id, p] of pending) if (p.renderer === c || p.target === c) {
      log(`[screenshot] ${id}: ${p.renderer === c ? "renderer" : "followed body"} ${who(c)} disconnected or changed session — 503`);
      p.finish({ ok: false, err: "screenshot participant disconnected or changed session", status: 503,
        ...(p.renderer === c ? { retryAfter: 2 } : {}) });
    }
  }
  function configure(c: Client, value: unknown) {
    retire(c, false);
    c.capture = c.trustedRenderer && (c.surface ?? "world") === "world" ? captureCapability(value) : undefined;
  }
  function request(world: World, follow: string, view = "first", engine = "auto",
    frame: { dist?: number; height?: number; pitch?: number } = {}, at?: string, callerBudgetMs?: number, signal?: AbortSignal,
    opts: ShotOptions = {}): Promise<ShotResult> {
    const fail = (err: string, status: number) => Promise.resolve<ShotResult>({ ok: false, err, status });
    if (!["auto", "unreal", "browser"].includes(engine)) return fail("renderer must be auto, unreal, or browser", 400);
    const target = [...world.clients].find(c => c.id === follow && !c.spectator && active(c, world));
    if (!target) return fail(`"${follow}" is not present in "${world.name}"`, 404);
    if (opts.mode === "stream") {
      if (!worldAllowsStream(world)) {
        stopStream(world, follow);
        return fail(`stream vision is disabled by the owner of world "${world.name}" (on-demand screenshots remain available)`, 403);
      }
      const adm = budget.admitStreamFrame(world.name, follow);
      if (!adm.ok) {
        return fail(adm.reason, adm.code === "no-lease" ? 403 : 429);
      }
      const lease = adm.lease;
      // Enforce leased dimensions ceiling and format on every stream frame
      opts = {
        ...opts,
        width: opts.width ? Math.min(opts.width, lease.width) : lease.width,
        height: opts.height ? Math.min(opts.height, lease.height) : lease.height,
        format: lease.format as ShotFormat,
      };
    }
    asked.set(world.name, now());
    const ownDeadline = now() + Math.min(maxWait(), Math.max(budgetMs, timeoutMs + 2 * settleMarginMs));
    const deadline = typeof callerBudgetMs === "number" && Number.isFinite(callerBudgetMs) && callerBudgetMs > 0
      ? Math.min(ownDeadline, now() + callerBudgetMs - 500) : ownDeadline;
    const allCands = rawCandidatesIn(world, engine);
    const safeCands = allCands.filter((c) => pixelAxisOutprivileges(world, c, target) === null);
    if (allCands.length && !safeCands.length) {
      const why = pixelAxisOutprivileges(world, allCands[0]!, target)!;
      return fail(`cannot capture for "${follow}": ${why}`, 403);
    }
    if (!safeCands.length) {
      if (engine === "unreal") return fail(noRenderer(world, "unreal"), 503);
      const late = Symbol("late");
      const journey = Math.max(0, deadline - now() - Math.min(timeoutMs, 3_000));
      let lateTimer: ReturnType<typeof setTimeout> | undefined;
      const tooLate = new Promise<typeof late>((res) => { lateTimer = setTimeout(() => res(late), journey); });
      return Promise.race([summon(world, "ask"), tooLate]).finally(() => clearTimeout(lateTimer)).then((arrived): Promise<ShotResult> | ShotResult => arrived === late
        ? { ok: false, err: `no renderer is serving world "${world.name}" yet; a roaming renderer is on its way, so ask again in a few seconds`, status: 503, retryAfter: 2 }
        : arrived
        ? dispatch(world, follow, view, engine, frame, target, Math.max(arrivalTimeoutMs, timeoutMs), at, deadline, signal, opts)
        : { ok: false as const, err: doorOf(world) === "invite-only"
            ? `"${world.name}" is invite-only and no roaming renderer holding the renderers' credential is free, so no screenshot can be taken there now`
            : noRenderer(world, engine), status: 503 });
    }
    return dispatch(world, follow, view, engine, frame, target, timeoutMs, at, deadline, signal, opts);
  }
  const rawCandidatesIn = (world: World, engine: string) => [...world.clients]
    .filter(c => active(c, world) && c.trustedRenderer && (c.renderer || c.capture) && eligible(c, engine))
    .sort((a, b) => Number(b.capture?.engine === "unreal") - Number(a.capture?.engine === "unreal"));
  const candidatesIn = (world: World, engine: string, target?: Client) => {
    const list = rawCandidatesIn(world, engine);
    return target ? list.filter((c) => pixelAxisOutprivileges(world, c, target) === null) : list;
  };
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
    const roamers = [...allClients()].filter(c => c.roam && c.trustedRenderer && c.renderer && c.world && active(c, c.world)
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
        if (rawCandidatesIn(world, "auto").length) {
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
            log(`[screenshot] roamer ${who(roamer)} did not arrive in "${world.name}" within ${travelMs / 1000}s — it is sent nowhere for ${Math.round(wait / 1000)}s unless no other roamer can go`);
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
    frame: { dist?: number; height?: number; pitch?: number }, target: Client, waitMs: number, at?: string,
    deadline = now() + waitMs, signal?: AbortSignal, opts: ShotOptions = {}): Promise<ShotResult> {
    const goneAway = (): ShotResult => ({ ok: false, err: "the asker went away", status: 499 });
    if (signal?.aborted) return goneAway();
    const fail = (err: string, status: number): ShotResult => ({ ok: false, err, status });
    const prio = opts.mode === "stream" ? 4 : opts.mode === "per-wake" ? 3 : 2;
    // Stream frames are rate-governed by the active StreamLease fps + budget admission; per-wake frames are
    // coalesced per agent by budget.admitPerWake. Both are still strictly non-overlapping on each renderer via `pending`.
    // On-demand cooldown tracks `lastOnDemand` separately so lower-priority stream/per-wake frames never stall interactive on-demand shots.
    const modeCooldownMs = opts.mode === "stream" || opts.mode === "per-wake" ? 0 : cooldownMs;
    const free = (myPrio: number, olderThan: number) => pending.size >= maxPending ? undefined : candidatesIn(world, engine, target).find(c =>
      (modeCooldownMs === 0 || now() - (lastOnDemand.get(c) ?? -Infinity) >= modeCooldownMs)
      && ![...pending.values()].some(p => p.renderer === c) && (c.ws.getBufferedAmount?.() ?? 0) < 256_000
      && !waiting.some(t => t.world === world && eligible(c, t.engine) && (t.priority < myPrio || (t.priority === myPrio && t.seq < olderThan))));
    const busy = (): ShotResult => ({ ok: false, err: "renderers busy; retry in a few seconds", status: 429, retryAfter: 2 });
    if (!active(target, world)) return fail(`"${follow}" is not present in "${world.name}"`, 404);
    const gone = (): ShotResult => ({ ok: false, err: noRenderer(world, engine), status: 503, retryAfter: 2 });
    const rawNow = rawCandidatesIn(world, engine);
    const safeNow = rawNow.filter((c) => pixelAxisOutprivileges(world, c, target) === null);
    if (rawNow.length && !safeNow.length) {
      return fail(`cannot capture for "${follow}": ${pixelAxisOutprivileges(world, rawNow[0]!, target)!}`, 403);
    }
    if (!safeNow.length) return gone();
    // Per-wake coalescing runs AFTER renderer & parity checks so 503/403 never burn the window,
    // and floors at cooldownMs so `?mode=per-wake&coalesce_ms=0` cannot bypass the on-demand cooldown.
    if (opts.mode === "per-wake") {
      const normPw = normalizeVisionPreset(
        { width: opts.width, height: opts.height, format: opts.format, coalesceMs: opts.coalesceMs },
        DEFAULT_VISION_SETTINGS.presets["per-wake"],
        { allowCoalesce: true },
      );
      const adm = budget.admitPerWake(`${world.name}\0${follow}`, normPw, safeNow[0]?.capture, { minFloorMs: cooldownMs });
      if (!adm.ok) return fail(adm.reason, 429);
    }
    let renderer = free(prio, Infinity);
    if (!renderer) {
      if (waiting.filter((t) => t.world === world).length >= maxQueued || waiting.length >= maxQueuedTotal) return busy();
      const ticket = { world, engine, priority: prio, seq: ++waitSeq };
      waiting.push(ticket);
      const captureReserve = Math.min(timeoutMs, 3_000, Math.floor(Math.max(0, deadline - now()) * 0.5));
      const queueUntil = Math.min(now() + queueMs, deadline - captureReserve);
      try {
        for (;;) {
          if (now() >= queueUntil) return busy();
          await pollSleep(pollMs);
          if (signal?.aborted) return goneAway();
          if (!active(target, world)) return fail(`"${follow}" is not present in "${world.name}"`, 404);
          const curRaw = rawCandidatesIn(world, engine);
          const curSafe = curRaw.filter((c) => pixelAxisOutprivileges(world, c, target) === null);
          if (curRaw.length && !curSafe.length) {
            return fail(`cannot capture for "${follow}": ${pixelAxisOutprivileges(world, curRaw[0]!, target)!}`, 403);
          }
          if (!curSafe.length) return gone();
          if ((renderer = free(ticket.priority, ticket.seq))) break;
        }
      } finally { waiting.splice(waiting.indexOf(ticket), 1); }
    }
    const chosen = renderer!;
    // Re-verify pixel-axis parity immediately before dispatch (defense against role changes while queued)
    const parityErr = pixelAxisOutprivileges(world, chosen, target);
    if (parityErr) return fail(`cannot capture for "${follow}": ${parityErr}`, 403);

    // Normalize per-call { width, height, format } and apply final GPU-budget clamp (§3.3)
    const fallbackPreset = opts.mode === "per-wake"
      ? DEFAULT_VISION_SETTINGS.presets["per-wake"]
      : DEFAULT_VISION_SETTINGS.presets["on-demand"];
    const normalized = normalizeVisionPreset(
      { width: opts.width, height: opts.height, format: opts.format },
      fallbackPreset,
    );
    const clamp = budget.clampVision(normalized, {
      mode: opts.mode ?? "on-demand",
      workerCap: chosen.capture,
    });
    if (!clamp.ok || !clamp.delivered) {
      return fail(clamp.reason ?? "capture refused by host GPU budget", 503);
    }
    const reqW = normalized.width, reqH = normalized.height;
    const sendW = clamp.delivered.width, sendH = clamp.delivered.height;
    const sendFmt = clamp.delivered.format as ShotFormat;

    if (chosen.roam && now() - (joinedAt.get(chosen) ?? -Infinity) < arrivalTimeoutMs) waitMs = Math.max(waitMs, arrivalTimeoutMs);
    waitMs = Math.max(1, Math.min(waitMs, deadline - now()));
    if (!["first", "third", "selfie"].includes(view)) view = "first";
    const id = `capture-${randomUUID()}`;
    const startedAt = now();
    last.set(chosen, startedAt);
    if ((opts.mode ?? "on-demand") === "on-demand") lastOnDemand.set(chosen, startedAt);
    return new Promise(resolve => {
      const renderer = chosen;
      const timer = setTimeout(() => {
        log(`[screenshot] ${id} follow=${quote(follow)} view=${view}: no frame from ${who(renderer)} in ${waitMs / 1000}s ` +
          `(renderer ws buffered=${renderer.ws.getBufferedAmount?.() ?? "?"}) — 504`);
        p.finish({ ok: false, err: "renderer timed out", status: 504, retryAfter: 2 });
      }, waitMs);
      const explicitSize = opts.width != null || opts.height != null;
      const p: Pending = {
        renderer, target, world, gen: renderer.gen,
        engine: renderer.capture?.engine ?? "browser", scene: renderer.capture?.scene ?? "world-fold",
        requestedWidth: reqW, requestedHeight: reqH, explicitSize,
        deliveredTargetW: sendW, deliveredTargetH: sendH,
        clamped: clamp.clamped, clampReasons: clamp.reasons,
        startedAt,
        finish(r, reportedRenderMs) {
          if (!pending.delete(id)) return;
          clearTimeout(timer);
          const elapsed = Math.max(0, now() - startedAt);
          if (r.ok) {
            // Prefer renderer-measured draw+readback time so HTTP model-download settle waits never masquerade as GPU saturation.
            // Floor at 1ms when measured; cap un-instrumented renderers at 1000ms so slow software renderers still trip budget.
            const workMs = typeof reportedRenderMs === "number" && Number.isFinite(reportedRenderMs) && reportedRenderMs >= 0
              ? Math.max(1, Math.min(reportedRenderMs, elapsed))
              : Math.min(elapsed, 1000);
            budget.recordWorkMs(workMs, "vision");
          } else if (r.status === 502 || r.status === 504) {
            // Record bounded fallback cost for timeouts/invalid-frame failures so failing loops still trip budget protection.
            budget.recordWorkMs(Math.min(elapsed, 250), "vision");
          }
          resolve(r);
        },
      };
      pending.set(id, p);
      try {
        // Continuous monotonic margin: equals settleMarginMs for normal budgets (>= 2.5x margin) while staying
        // proportional for short stream/per-wake budgets so `wait` is never clamped to 0 (which breaks client waitPrepare).
        const margin = Math.min(settleMarginMs, Math.floor(waitMs * 0.4));
        renderer.ws.send(JSON.stringify({
          type: "capture", id, follow, view, width: sendW, height: sendH,
          ...(sendFmt !== "png" ? { format: sendFmt } : {}),
          wait: Math.max(0, waitMs - margin),
          ...(Object.keys(frame).length ? { frame } : {}),
          ...(at ? { at } : {}),
        }));
      } catch {
        log(`[screenshot] ${id}: send to renderer ${who(renderer)} failed — 503`);
        p.finish({ ok: false, err: "renderer unavailable", status: 503, retryAfter: 2 });
      }
    });
  }
  function receive(c: Client, msg: { id?: unknown; dataUrl?: unknown; error?: unknown; renderMs?: unknown }) {
    if (!c.trustedRenderer || !(c.renderer || c.capture)) return logDrop(c, `[screenshot] ${quote(msg.id)}: reply from ${who(c)}, which is not a renderer — dropped`);
    const p = typeof msg.id === "string" ? pending.get(msg.id) : undefined;
    if (!p) return logDrop(c, `[screenshot] ${quote(msg.id)}: reply from ${who(c)} for an expired or unknown screenshot — dropped`);
    const stale = p.renderer !== c ? `it was sent to ${who(p.renderer)}` : p.gen !== c.gen ? "its session changed"
      : !active(c, p.world) ? `it is no longer in "${p.world.name}"` : !active(p.target, p.world) ? "the followed body left" : "";
    if (stale) return logDrop(c, `[screenshot] ${quote(msg.id)}: reply from ${who(c)} dropped — ${stale}`);
    if (typeof msg.error === "string" && msg.error.trim()) {
      const err = msg.error.trim().slice(0, 300);
      log(`[screenshot] ${msg.id}: renderer ${who(c)} replied without an image: ${quote(err, 200)} — 503`);
      return p.finish({ ok: false, err, status: 503, ...(/still loading/i.test(err) ? { retryAfter: 2 } : {}) });
    }
    const img = imageFromDataURL(msg.dataUrl);
    if (!img) log(`[screenshot] ${msg.id}: renderer ${who(c)} sent no valid PNG/JPEG/WebP (${typeof msg.dataUrl === "string" ? `${msg.dataUrl.length} chars` : typeof msg.dataUrl}) — 502`);
    if (!img) return p.finish({ ok: false, err: "renderer could not supply a valid image", status: 502 });
    const clamped = p.clamped || (p.explicitSize && (img.width !== p.requestedWidth || img.height !== p.requestedHeight));
    const clampReasons = [...p.clampReasons];
    if (!p.clamped && p.explicitSize && (img.width !== p.requestedWidth || img.height !== p.requestedHeight)) {
      clampReasons.push(`renderer delivered ${img.width}x${img.height}`);
    }
    const reportedRenderMs = typeof msg.renderMs === "number" && Number.isFinite(msg.renderMs) && msg.renderMs >= 0 ? msg.renderMs : undefined;
    p.finish({
      ok: true,
      png: img.bytes,
      bytes: img.bytes,
      mime: img.mime,
      width: img.width,
      height: img.height,
      requestedWidth: p.requestedWidth,
      requestedHeight: p.requestedHeight,
      clamped,
      clampReasons,
      engine: p.engine,
      scene: p.scene,
    }, reportedRenderMs);
  }
  /** PRE-WARM: a body that can ask for screenshots (an agent) arrived in `world`. If no renderer serves it, send a roamer
   *  now, so the world is loaded by the time the first screenshot is asked. Fire-and-forget; idempotent per world. */
  function prewarm(world: World) {
    if (!rawCandidatesIn(world, "auto").length) void summon(world, "prewarm");
  }
  /** SWEEP: every world with an agent in it and no renderer gets a PARKED roamer (one with no agent where it is), so
   *  the first screenshot there finds the world loaded. It covers what pre-warm doesn't (a roamer's watchdog restart,
   *  a renderer leaving, an agent that arrived while every roamer was busy). Run when a roamer joins and on a timer. */
  function sweep() {
    // Reap expired stream leases
    budget.pruneExpiredStreams();
    const worlds = new Set<World>();
    for (const c of allClients()) {
      if (!c.world || !active(c, c.world)) continue;
      if (c.tokenVerified && !c.spectator) worlds.add(c.world);
      if (pinned(c)) pinnedSeen.set(c.world.name, now());
    }
    if (now() - startedAt < sweepAfterMs) return;
    for (const w of worlds) {
      if (rawCandidatesIn(w, "auto").length) continue;
      if (now() - (pinnedSeen.get(w.name) ?? -Infinity) < pinnedGraceMs) continue;
      void startSummon(w, "sweep");
    }
  }
  /** The server's client registry, for finding roaming renderers in other worlds. */
  function setClients(fn: () => Iterable<Client>) { allClients = fn; }
  /** Would `world` let this renderer in? Injected by the server (access.ts entryFor, watching) so the broker loads no server
   *  state; until wired, every world admits. */
  function setAdmission(fn: (world: World, c: Client) => boolean) { admits = fn; }
  /** The frame window (config.ts SCREENSHOT_TIMEOUT_SEC), injected by the server like the admission check, so this module
   *  never loads server config itself. */
  function setFrameTimeout(ms: number) { timeoutMs = ms; }
  /** A client has (re)joined a world: the server calls this at every join, travel included. A roamer that joined
   *  within the arrival window may still be loading that world (dispatch). */
  function noteJoin(c: Client) { joinedAt.set(c, now()); }
  /** The sweep's grace after a start (config.ts SCREENSHOT_SWEEP_GRACE_SEC), injected the same way. */
  function setSweepGrace(ms: number) { sweepAfterMs = ms; }
  return {
    request, receive, retire, configure, noteJoin, setClients, setAdmission, setFrameTimeout, setSweepGrace, prewarm, sweep,
    startStream, stopStream,
    budget,
    get pendingCount() { return pending.size; },
    /** The longest a request can wait: a roamer's journey, then its first frame. GET /screenshot sizes its own HTTP
     *  timeout from this. A request's own deadline is never later than this. */
    get maxWaitMs() { return maxWait(); },
  };
}
export const screenshots = createScreenshotBroker();
