import { createServer } from "node:http";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { readFileSync, existsSync, writeFileSync, renameSync, rmSync } from "node:fs";
import { WebSocketServer, type WebSocket } from "ws";
import {
  McplConnection,
  method,
  type McplInitializeParams,
  type McplInitializeResult,
  type McplCapabilities,
  type InitializeCapabilities,
  type ChannelDescriptor,
  type ChannelsRegisterParams,
  type ChannelsIncomingParams,
  type ChannelsPublishParams,
  type ChannelsPublishResult,
} from "@animalabs/mcpl-core";
import {
  CAP, CHAT, EIDO, capabilityMatches, MCPL_ADVERTISEMENT, FEATURE_SETS,
} from "./declaration.ts";
import { callerHeaders, WorldAgent, DEFAULT_WORLD_URL } from "./agent.ts";
import { ChatCache } from "./chat-cache.ts";
import { createVisionStore, fetchHostVisionBudget, type AgentVisionSettings } from "./vision-store.ts";
import { VisionStreamController } from "./vision-stream.ts";
import { redialer, REDIAL } from "../shared/redial.js";
import { shown } from "../shared/shown.js";
import { makeHidden } from "../shared/hidden.js";
import { nameShown } from "../shared/protocol/names.js";
import { toolList, handleTool, cutSpeech, INSTRUCTIONS, type ToolCtx } from "./tools.ts";
import { pingDelivery, type WirePing } from "./ping-wire.ts";
import { eventTags, catchupHeaderTags, catchupReplayTags, interruptNoticeTags, cutsMeOff, missedReadNotice } from "./event-wire.ts";
import { TypingRelay } from "./typing-relay.ts";
import { VoiceTurn } from "./voice-turn.ts";
import { QUIET_MS } from "./agent-senses.ts";
import { StreamRelay, quoteHeard } from "./stream-relay.ts";
import { MANIFEST_WITH_REVISION } from "./manifest.ts";
import { aid1Slug, type Aid1Payload } from "../server/aid1.ts";
import { bearerOf, resolveCaller, queryTokenOf } from "../server/caller.ts";
import { IDENTITY_ISSUER_KEY, IDENTITY_ISSUER, IDENTITY_AUDIENCE } from "../server/aid1-issuer.ts";
import { atomicWrite } from "../server/fs-util.ts";
import { displayNameIndex, lookupToken, readTokenRegistry, wireAuthors, type TokenAuth } from "./token-registry.ts";
import { LIMITS, WORLD_NAME_RE, envNumber } from "../server/limits.ts";
import { clientAddress } from "../server/client-address.ts";
import { socketKeyOf, takeSocket, releaseSocket } from "../server/ws-count.ts";
import { leavePhrase } from "../shared/presence-wire.js";

const PORT = Number(process.env.MCPL_PORT ?? 8941);
const HOST = process.env.HOST || "127.0.0.1";
const WAIT_FLOOR_MS = ((n) => (Number.isFinite(n) && n > 0 ? n : REDIAL.full))(Number(process.env.MCPL_WAIT_FLOOR_MS || REDIAL.full));
const WAIT_CAP_MS = ((n) => (Number.isFinite(n) && n >= WAIT_FLOOR_MS ? n : REDIAL.ceiling))(Number(process.env.MCPL_WAIT_CAP_MS || REDIAL.ceiling));
const WAIT_MAX_MS = ((n) => (Number.isFinite(n) && n > 0 ? n : 30 * 60_000))(Number(process.env.MCPL_WAIT_MAX_MS || 30 * 60_000));
const ts = () => new Date().toISOString().slice(11, 19);
const TOKENS_PATH = process.env.MCPL_TOKENS ?? fileURLToPath(new URL("./tokens.json", import.meta.url));
const TOKENS_EXAMPLE_PATH = process.env.MCPL_TOKENS_EXAMPLE ?? fileURLToPath(new URL("./tokens.example.json", import.meta.url));

/** Someone who dialled with no token. `name` is what they asked to be called; the world decides, as for a browser's typed name. */
type Guest = { name: string; address: string; key: string };
type Auth = TokenAuth & { dropMentionQualifiers?: boolean; talkAt?: boolean; wakeOnSay?: boolean; guest?: Guest };
/** A guest's `auth.id` is this and a number, new for each connection, so whatever is kept by id is theirs alone. Nothing kept
 *  under it is written to disk (persistState), and all of it goes when they do (forgetGuest). */
const GUEST_ID = "guest:";
let guestsSeen = 0, guestsHere = 0;
const guestLimit = (k: string, d: number) => envNumber(k, d, (n) => Number.isInteger(n) && n >= 0);
const GUESTS_PER_ADDRESS = guestLimit("MCPL_GUESTS_PER_ADDRESS", 16), GUESTS_MAX = guestLimit("MCPL_GUESTS_MAX", 64);
/** Take a guest's seat until `ws` closes, or say why there is none (0 = no limit). Addresses are counted as the world server
 *  counts them (server/ws-count.ts). */
function takeGuestSeat(ws: WebSocket, address: string): string | null {
  if (GUESTS_MAX > 0 && guestsHere >= GUESTS_MAX) return `this server has all the agent guests it takes (${GUESTS_MAX})`;
  const key = socketKeyOf(address);
  if (!takeSocket(key, GUESTS_PER_ADDRESS)) return `your address holds too many agent guests: the limit is ${GUESTS_PER_ADDRESS}`;
  guestsHere++;
  ws.once("close", () => { guestsHere--; releaseSocket(key); });
  return null;
}
function readTokens(): Record<string, Auth> {
  return readTokenRegistry(TOKENS_PATH, TOKENS_EXAMPLE_PATH);
}

const STATE_PATH = process.env.MCPL_STATE ?? fileURLToPath(new URL("./state.json", import.meta.url));
const STATE_TMP = STATE_PATH + ".tmp";
const CHAT_CACHE_DIR = process.env.MCPL_CHAT_DIR ?? join(dirname(STATE_PATH), "chat-cache");
const chatCache = new ChatCache(CHAT_CACHE_DIR);
try { rmSync(STATE_TMP, { force: true }); } catch (e) { console.error("[mcpl] stale state tmp not removable:", (e as Error).message); }
const _state: Record<string, unknown> = (() => {
  try { if (existsSync(STATE_PATH)) return JSON.parse(readFileSync(STATE_PATH, "utf8")); } catch { }
  return {};
})();
const lastSeenSeq: Record<string, number> = (_state.__seq as Record<string, number>) ?? {};
const seqMigrated = _state.__seqScale !== 1 && Object.keys(lastSeenSeq).length > 0;
if (seqMigrated) {
  for (const [k, v] of Object.entries(lastSeenSeq)) {
    if (typeof v === "number" && Number.isFinite(v)) lastSeenSeq[k] = Math.floor(v / 1000);
  }
}
const chosenAvatar: Record<string, string> = (_state.__avatar as Record<string, string>) ?? {};
const activityCfg: Record<string, { pulseSec?: number; radiusM?: number; talkAt?: boolean; wakeOnSay?: boolean; wakeOnName?: boolean; maxHearingRadius?: number | null; earmuffs?: number | null }> =
  (_state.__activity as Record<string, { pulseSec?: number; radiusM?: number; talkAt?: boolean; wakeOnSay?: boolean; wakeOnName?: boolean; maxHearingRadius?: number | null; earmuffs?: number | null }>) ?? {};
const visionCfg: Record<string, AgentVisionSettings> =
  (_state.__vision as Record<string, AgentVisionSettings>) ?? {};
const hiddenBy: Record<string, Record<string, unknown>> = (_state.__hidden as Record<string, Record<string, unknown>>) ?? {};
type DepartedMemo = { world: string; dial?: string };
const lastWorld: Record<string, { world: string; home: string }> =
  (_state.__world as Record<string, { world: string; home: string }>) ?? {};
const departedWorld: Record<string, DepartedMemo | string> =
  (_state.__departed as Record<string, DepartedMemo | string>) ?? {};
function departedOf(id: string): DepartedMemo | undefined {
  if (!Object.hasOwn(departedWorld, id)) return undefined;
  const raw = departedWorld[id];
  if (typeof raw === "string") return WORLD_NAME_RE.test(raw) ? { world: raw } : undefined;
  if (!raw || typeof raw !== "object" || typeof raw.world !== "string" || !WORLD_NAME_RE.test(raw.world)) return undefined;
  const dial = typeof raw.dial === "string" && WORLD_NAME_RE.test(raw.dial) ? raw.dial : undefined;
  return dial && dial !== raw.world ? { world: raw.world, dial } : { world: raw.world };
}
function shouldStayDeparted(dep: DepartedMemo, dialWorld: string | null): boolean {
  return dialWorld === null || dialWorld === dep.world || (dep.dial !== undefined && dialWorld === dep.dial);
}
function rememberWorld(id: string, world: string, home: string) {
  const hadDeparted = Object.hasOwn(departedWorld, id);
  if (!hadDeparted && lastWorld[id]?.world === world && lastWorld[id]?.home === home) return;
  if (hadDeparted) delete departedWorld[id];
  lastWorld[id] = { world, home };
  persistState();
}
function rememberDeparted(id: string, world: string, dial: string | null = null) {
  delete lastWorld[id];
  departedWorld[id] = dial && dial !== world ? { world, dial } : { world };
  persistState();
}
const lastSeen: Record<string, number> = Object.fromEntries(
  Object.entries(_state).filter(([k, v]) => !k.startsWith("__") && typeof v === "number"),
) as Record<string, number>;
function forgetGuest(id: string) {
  for (const o of [lastSeen, chosenAvatar, activityCfg, visionCfg, hiddenBy, lastWorld, departedWorld]) delete (o as Record<string, unknown>)[id];
  for (const k of Object.keys(lastSeenSeq)) if (k.startsWith(`${id}@`)) delete lastSeenSeq[k];
}
function persistState() {
  try {
    atomicWrite(STATE_PATH, JSON.stringify({ ...lastSeen, __seq: lastSeenSeq, __seqScale: 1, __avatar: chosenAvatar, __activity: activityCfg, __vision: visionCfg, __hidden: hiddenBy, __world: lastWorld, __departed: departedWorld },
      (key, value) => key.startsWith(GUEST_ID) ? undefined : value));
  } catch (e) {
    try { rmSync(STATE_TMP, { force: true }); } catch { }
    console.error("[mcpl] state persist failed:", (e as Error).message);
  }
}
const visionStore = createVisionStore(visionCfg, persistState, (id) => {
  sessions.get(id)?.syncVisionMode();
});
if (seqMigrated) persistState();

// Without a JS handler, SIGTERM can land between persistState's write and rename; a handler makes it event-loop
// ordered. SIGKILL mid-write is still possible: the boot sweep above recovers it.
for (const sig of ["SIGTERM", "SIGINT"] as const) {
  process.on(sig, () => {
    chatCache.flush();
    try { rmSync(STATE_TMP, { force: true }); } catch { }
    process.exit(0);
  });
}



type WaitSpec = { why: string };
const MOVED_TOLD_MS = 3_000;

const isStop = (r: { method: string; params?: unknown }) => r.method === "tools/call" && (r.params as { name?: unknown } | undefined)?.name === "stop";

class Session {
  private conn: McplConnection;
  private agent: WorldAgent;
  private channelId: string;
  private channelOpen = true;
  private attached = false;
  private departed = false;
  private waitReason: string | null = null;
  private waitGen = 0;
  private traveling = false;
  private waitTimer: ReturnType<typeof setTimeout> | null = null;
  private waitCapTimer: ReturnType<typeof setTimeout> | null = null;
  private waitRedial = redialer({ first: WAIT_FLOOR_MS, ceiling: WAIT_CAP_MS, full: WAIT_FLOOR_MS });
  private seenTimer: ReturnType<typeof setInterval> | undefined;
  private typing = new TypingRelay();
  /** Stops that have arrived and that serve() hasn't come to yet. */
  private stopsWaiting = 0;
  private stream = new StreamRelay();
  private hostStalled = false;
  private mcplClient = false;
  private hostMcplVersion: string | null = null;
  /** The effective grant (§5.4), the only authorization input; null = no policy yet (granted()). Never
   *  derived from our own declaration, never widened by a receipt (§6.7). */
  private grant: Set<string> | null = null;
  /** Opens when the host's first §5.3 `featureSets/update` has been answered. serve()'s grant-dependent prelude waits
   *  on it CONCURRENTLY with the read loop, which alone can process that frame (inline would deadlock). */
  private policyAnswered!: () => void;
  private policyGate: Promise<void> = new Promise((resolve) => { this.policyAnswered = resolve; });
  /** RFC-005 §3.2.3d attachment generation: increments at each commit, which is the cutoff; surfaced as
   *  metadata.epoch. */
  private epoch = 0;
  /** THIS attachment founded its world (§3.2.7): on the descriptor so founding is never done unknowingly. */
  private foundedHere = false;
  caughtUpTo: number | null = null;
  private heldActivity: string[] = [];

  readonly home: string;
  /** The world this agent was in before it was sent home without asking, until it has been told (movedNotice). */
  private movedFrom: string | null;
  private movedToldAt = 0;
  private readonly initialWait: WaitSpec | null;
  private readonly recheckAuth: (targetWorld?: string | null) => { ok: true; auth: Auth } | { ok: false; why: string };
  private readonly dialWorld: string | null;
  constructor(
    private auth: Auth,
    private ws: WebSocket,
    private agentToken = "",
    home?: string,
    movedFrom: string | null = null,
    initialWait: WaitSpec | null = null,
    recheckAuth?: (targetWorld?: string | null) => { ok: true; auth: Auth } | { ok: false; why: string },
    initialDeparted: string | null = null,
    dialWorld: string | null = null,
  ) {
    this.home = home ?? auth.world ?? "commons";
    this.movedFrom = movedFrom;
    this.initialWait = initialWait;
    this.recheckAuth = recheckAuth ?? (() => ({ ok: true, auth: this.auth }));
    this.dialWorld = dialWorld;
    this.departed = initialDeparted !== null;
    if (this.departed) this.channelOpen = false;
    this.conn = McplConnection.fromWebSocket(ws as never);
    // The connection re-emits its socket's error as its own 'error' (with Bun 1.4's ws, a malformed frame), and a
    // connection with no 'error' listener throws, ending the door and every session with it. This only reports it: a
    // socket's error closes the connection on its own.
    this.conn.on("error", (e) => console.error(`[${ts()}] [mcpl:${this.auth.id}] connection error: ${(e as Error).message?.slice(0, 160)}`));
    this.agent = this.createAgent(initialDeparted ?? auth.world ?? "commons");
    this.channelId = `world:${this.agent.world}`;
    this.agent.onSaid = () => this.typing.stop();
    this.conn.on("notification", (n) => {
      if (n.method === method.CHANNELS_TYPING) {
        try {
          this.onTyping(n.params);
        } catch (e) {
          console.error(`[${ts()}] [mcpl:${this.auth.id}] typing signal failed: ${(e as Error).message?.slice(0, 160)}`);
        }
      } else if (n.method === "tools/input/chunk") {
        try {
          this.onToolInputChunk(n.params);
        } catch (e) {
          console.error(`[${ts()}] [mcpl:${this.auth.id}] tool input chunk failed: ${(e as Error).message?.slice(0, 160)}`);
        }
      } else if (n.method === "tools/input/abort") {
        try {
          this.onToolInputAbort(n.params);
        } catch (e) {
          console.error(`[${ts()}] [mcpl:${this.auth.id}] tool input abort failed: ${(e as Error).message?.slice(0, 160)}`);
        }
      }
    });
    // serve() answers one request at a time, in order. A walk can take a minute, so a stop also acts as it arrives: it
    // ends the walk under way, and the walks still waiting ahead of it don't start (ToolCtx.stopWaiting)
    this.conn.on("request", (r) => {
      if (!isStop(r)) return;
      this.stopsWaiting++;
      if (this.attached && this.toolsAllowed()) this.agent.stop(true);
    });
    this.conn.on("close", () => { this.typing.stop(); this.stream.stop("abort"); });
  }

  /** Surface a silent/half-open MCPL host to the world as stalled before MAX_MISSES terminates the socket (#530). */
  setHostStalled(stalled: boolean) {
    if (this.hostStalled === stalled) return;
    this.hostStalled = stalled;
    this.agent.setHostStalled(stalled);
  }

  private lastWakeFrameAt = 0;
  private visionStream = new VisionStreamController(
    (frame) => {
      if (!this.attached || !this.granted(CAP.channelsIncoming)) return;
      const note = frame.clamped && frame.clampReason
        ? `[stream frame #${frame.seq}: ${frame.width}x${frame.height} ${frame.mimeType} @ ${frame.fps} fps, clamped: ${frame.clampReason}]`
        : `[stream frame #${frame.seq}: ${frame.width}x${frame.height} ${frame.mimeType} @ ${frame.fps} fps]`;
      const params: ChannelsIncomingParams = {
        messages: [{
          channelId: this.channelId,
          messageId: `vstream-${Date.now()}-${frame.seq}`,
          author: { id: "world", name: this.agent.world },
          timestamp: new Date().toISOString(),
          content: [{ type: "image", data: frame.data, mimeType: frame.mimeType }, { type: "text", text: note }] as any,
          tags: [CHAT.ambient, EIDO.visionFrame],
          metadata: { visionMode: "stream", seq: frame.seq, width: frame.width, height: frame.height, fps: frame.fps },
        }],
      };
      this.conn.sendRequest(method.CHANNELS_INCOMING, params).catch((e) => {
        console.error(`[${ts()}] [vstream:${this.auth.id}] channels/incoming failed: ${(e as Error).message?.slice(0, 120)}`);
      });
    },
    (reason) => {
      if (!this.attached || !this.granted(CAP.channelsIncoming)) return;
      this.deliver(`* vision stream stopped: ${reason}`, { id: "world", name: this.agent.world }, {
        tags: [CHAT.ambient, CHAT.system],
        metadata: { visionStreamRefused: true, reason },
      });
    },
  );

  /** Sync live vision mode (called when `vision` tool updates this agent's settings, or on attach). */
  syncVisionMode() {
    if (!this.attached || !this.channelOpen || this.traveling) {
      void this.visionStream.stop();
      return;
    }
    const resolved = visionStore.resolve(this.auth.id);
    if (resolved.mode !== "stream") {
      void this.visionStream.stop();
      return;
    }
    const p = resolved.presets.stream;
    void this.visionStream.start({
      httpBase: this.agent.httpBase,
      readHeaders: this.agent.readHeaders,
      world: this.agent.world,
      follow: this.agent.name,
      width: p.width,
      height: p.height,
      format: p.format,
      fps: p.fps,
    });
  }

  private deliverChain: Promise<void> = Promise.resolve();

  private async fetchPerWakeFrame(): Promise<{ image: { type: "image"; data: string; mimeType: string }; note: string } | null> {
    if (!this.attached) return null;
    const resolved = visionStore.resolve(this.auth.id);
    if (resolved.mode !== "per-wake") return null;
    const preset = resolved.presets["per-wake"];
    const now = Date.now();
    const coalesceMs = preset.coalesceMs ?? 2000;
    if (coalesceMs > 0 && now - this.lastWakeFrameAt < coalesceMs) return null;
    this.lastWakeFrameAt = now;
    try {
      const qs = new URLSearchParams({
        world: this.agent.world,
        follow: this.agent.name,
        view: "first",
        renderer: "auto",
        width: String(preset.width),
        height_px: String(preset.height),
        format: preset.format,
        mode: "per-wake",
        coalesce_ms: String(coalesceMs),
        budget: "5000",
      });
      const r = await fetch(`${this.agent.httpBase}/screenshot?${qs.toString()}`, {
        headers: this.agent.readHeaders,
        signal: AbortSignal.timeout(5000),
      });
      if (!r.ok) {
        const why = (await r.text().catch(() => "")).slice(0, 160).trim();
        console.warn(`[${ts()}] [per-wake:${this.auth.id}] /screenshot returned ${r.status}${why ? `: ${why}` : ""}`);
        return null;
      }
      const b64 = Buffer.from(await r.arrayBuffer()).toString("base64");
      const ct = (r.headers.get("content-type") ?? "image/jpeg").split(";")[0]!.trim().toLowerCase();
      const mimeType = ct === "image/png" || ct === "image/webp" ? ct : "image/jpeg";
      const w = r.headers.get("x-eidoverse-width") ?? String(preset.width);
      const h = r.headers.get("x-eidoverse-height") ?? String(preset.height);
      const clamped = r.headers.get("x-eidoverse-clamped") === "1";
      const reason = r.headers.get("x-eidoverse-clamp-reason");
      const note = clamped && reason
        ? `[per-wake frame: ${w}x${h} ${mimeType}, clamped: ${reason}]`
        : `[per-wake frame: ${w}x${h} ${mimeType}]`;
      return { image: { type: "image", data: b64, mimeType }, note };
    } catch (e) {
      console.warn(`[${ts()}] [per-wake:${this.auth.id}] /screenshot threw: ${(e as Error)?.message ?? e}`);
      return null;
    }
  }

  private applySavedPrefs(ag: WorldAgent) {
    const saved = activityCfg[this.auth.id];
    if (saved) ag.setActivity(saved);
    ag.setTalkAt(saved?.talkAt ?? this.auth.talkAt ?? true);
    ag.setWakeOnSay(saved?.wakeOnSay ?? this.auth.wakeOnSay ?? false);
    ag.wakeOnName = saved?.wakeOnName ?? true;
    if (saved && (Object.hasOwn(saved, "maxHearingRadius") || Object.hasOwn(saved, "earmuffs"))) ag.setMaxHearingRadius(saved.maxHearingRadius ?? saved.earmuffs ?? null);
  }

  private createAgent(world: string): WorldAgent {
    const saved = activityCfg[this.auth.id];
    const a = new WorldAgent({
      name: this.auth.guest?.name ?? this.auth.id,
      displayName: this.auth.guest ? "" : this.auth.name,
      guest: this.auth.guest,
      dropMentionQualifiers: this.auth.dropMentionQualifiers ?? true,
      talkAt: saved?.talkAt ?? this.auth.talkAt ?? true,
      wakeOnSay: saved?.wakeOnSay ?? this.auth.wakeOnSay ?? false,
      world,
      avatar: chosenAvatar[this.auth.id] ?? this.auth.avatar,
      url: process.env.WORLD_URL ?? DEFAULT_WORLD_URL,
      resolveRelative: false,
      agentToken: this.agentToken,
      chatCache,
    });
    a.hidden = makeHidden({ load: () => (Object.hasOwn(hiddenBy, this.auth.id) ? hiddenBy[this.auth.id] : null), idOf: (n: string) => a.actorIds.get(n) ?? null,
      save: (people: Record<string, unknown>) => { hiddenBy[this.auth.id] = people; persistState(); } });
    if (saved && (Object.hasOwn(saved, "maxHearingRadius") || Object.hasOwn(saved, "earmuffs"))) a.setMaxHearingRadius(saved.maxHearingRadius ?? saved.earmuffs ?? null);
    if (this.hostStalled) a.setHostStalled(true);
    return a;
  }

  private mediaSock: WebSocket | null = null;
  private voice: VoiceTurn | null = null;
  private mediaServer: { stop: (closeActiveConnections?: boolean) => void } | null = null;

  private startMediaBridge(port: number) {
    const agent = this.agent, send = (frame: unknown) => { if (!this.mediaSock) return false; try { this.mediaSock.send(JSON.stringify(frame)); return true; } catch { return false; } };
    this.voice?.drop();
    // a line that found no gap isn't spoken, and its writer is told, if there is a voice program to have spoken it
    const voice = this.voice = new VoiceTurn({
      busy: () => agent.senses.busy(Date.now(), QUIET_MS),
      send: (line) => { if (!send({ type: "speak", ...line })) return false; agent.senses.noteVoiced(line.seq); return true; },
      unspoken: (line) => { if (this.mediaSock) this.deliver(`nobody left a gap for your voice, so this wasn't spoken aloud (it's in the chat): '${quoteHeard(line.text)}'`, { id: "world", name: agent.world }, { tags: interruptNoticeTags() }); },
    });
    agent.onMedia = (frame) => {
      const f = frame as { type?: string; seq?: number; text?: string };
      if (f.type === "speak") voice.say({ seq: Number(f.seq), text: String(f.text ?? "") }); else send(frame);
    };
    if (this.mediaServer) {
      console.log(`[mcpl] media bridge already listening on :${port} — reusing`);
      return;
    }
    try {
    this.mediaServer = Bun.serve({
      port, hostname: "127.0.0.1",
      fetch: (req, srv) => srv.upgrade(req) ? undefined : new Response("media bridge: websocket only", { status: 426 }),
      websocket: {
        open: (ws) => {
          if (this.mediaSock) { try { this.mediaSock.close(4001, "replaced"); } catch {} this.voice?.programGone(); }
          this.mediaSock = ws as never;
          console.log(`[mcpl] media sidecar attached on :${port} — asking for a credential`);
          try { this.agent.requestMediaCredential({ publish: true, subscribe: false }); }
          catch (e) { console.warn("[mcpl] credential ask failed:", (e as Error).message); }
        },
        message: (_ws, raw) => {
          try {
            const frame = JSON.parse(String(raw)) as { type?: string; seq?: number };
            if (frame?.type === "ended") { this.voice?.ended(Number(frame.seq)); return; }
            if (frame?.type === "aired") { this.voice?.ended(Number(frame.seq)); this.agent.senses.noteVoiced(Number(frame.seq)); void this.attestAired(Number(frame.seq)); return; }
            this.agent.sendMedia(frame as never);
          } catch (e) { console.warn("[mcpl] bad media frame:", (e as Error).message); }
        },
        close: (ws) => {
          if (this.mediaSock === (ws as never)) { this.mediaSock = null; this.voice?.programGone(); }
        },
      },
      error: (e: Error) => { console.warn("[mcpl] media bridge error:", e.message); return undefined; },
    });
    } catch (e) {
      this.mediaServer = null;
      this.agent.onMedia = null;
      console.warn(`[mcpl] media bridge could NOT bind :${port} (${(e as Error).message}) — continuing WITHOUT a voice; text is unaffected`);
      return;
    }
  }

  private async attestAired(seq: number): Promise<void> {
    if (!Number.isSafeInteger(seq)) return;
    const ok = await this.agent.attestSay(seq).catch(() => false);
    if (!ok) console.warn(`[mcpl] could not attest seq ${seq} (unknown say or not joined)`);
  }

  private clearWait() {
    this.waitGen++;
    if (this.waitTimer) { clearTimeout(this.waitTimer); this.waitTimer = null; }
    if (this.waitCapTimer) { clearTimeout(this.waitCapTimer); this.waitCapTimer = null; }
  }

  private closed = false;
  close(opts?: { hostLost?: boolean }) {
    if (this.closed) return;
    this.closed = true;
    this.voice?.drop();
    this.clearWait();
    clearInterval(this.seenTimer);
    this.seenTimer = undefined;
    this.typing.stop();
    this.stream.stop("abort");
    void this.visionStream.stop();
    chatCache.flushActor(this.agent.actorId);
    this.agent.close(opts?.hostLost ? { code: 4001, reason: "host lost" } : undefined);
    this.conn.close();
    if (this.mediaServer) {
      try { this.mediaServer.stop(true); } catch (e) { console.warn("[mcpl] media bridge stop:", (e as Error).message); }
      this.mediaServer = null;
    }
  }

  private refusalKey() { return refusalKey(this.agentToken, this.dialWorld ?? this.home); }

  /** A guest's join was refused after the handshake: answer their next request with the world's words, as a browser guest reads
   *  them, then close. */
  private async tellRefused(e: any) {
    const timer = setTimeout(() => this.conn.close(), 15_000);
    try {
      let m = await this.conn.nextMessage();
      while (m.type !== "request") m = await this.conn.nextMessage();
      this.conn.sendError(m.request.id, -32001, `${e.refusal ?? e.message}. ${GUEST_FIX}`);
      this.ws.close(typeof e.closeCode === "number" ? e.closeCode : 4001, "the world refused the join");
    } catch { } finally { clearTimeout(timer); }
  }

  private classifyJoinFailure(e: unknown): { fatal: boolean; code: number; why: string } {
    if (e instanceof JoinDeclined)
      return { fatal: false, code: -32017, why: (e as Error).message };
    return { fatal: true, code: -32024, why: (e as Error).message };
  }

  /** §3.2.5: never half-attached; the old body is gone, so close. Deferred a tick so whatever the caller is about to
   *  send (or return) reaches the wire first. */
  private finishFatalJoin() { setTimeout(() => this.close(), 0); }

  private async travelGate(target: string): Promise<
    { ok: true; founding: boolean } | { ok: false; code: number; why: string }
  > {
    if (this.mcplClient && !this.granted(CAP.channelsLifecycle))
      return { ok: false, code: -32002, why: `your host hasn't granted this server ${CAP.channelsLifecycle}, which travel needs, and calling again won't change that; if you need it, ask whoever runs your host` };
    if (!joinAllowed(this.auth, target, this.home))
      return { ok: false, code: -32017, why: `world "${target}" is outside the worlds this credential is limited to; worlds marks where you may travel` };
    const a = await accessProbe(target, this.agentToken, this.auth.guest);
    const chk = this.recheckAuth(target);
    if (!chk.ok) {
      if (chk.why === "world narrowed away") {
        return { ok: false, code: -32017, why: `world "${target}" is outside the worlds this credential is limited to; worlds marks where you may travel` };
      }
      this.finishFatalJoin();
      return { ok: false, code: -32001, why: "this credential stopped being valid; your host has to reconnect with a valid token" };
    }
    this.auth = { ...chk.auth, world: this.agent.world };
    if (!a) return { ok: false, code: -32024, why: `the world server didn't say whether you may go to "${target}", so nothing moved; try again in a moment` };
    if (a.authRejected) return { ok: false, code: -32001, why: this.auth.guest ? a.why! : `the world server rejected this credential; your host has to reconnect with a valid token` };
    if (isUpgradingState(a)) return { ok: false, code: -32024, why: `"${target}" is being upgraded and isn't open yet; try again in ~30s` };
    if (a.exists) {
      if (a.you === "enter") return { ok: true, founding: false };
      if (a.why && (this.auth.guest || a.state === "role-conflict" || a.state === "case-conflict" || a.state === "collided" || a.state === "case-collided"))
        return { ok: false, code: -32017, why: a.why };
      return { ok: false, code: -32017, why: a.you === "watch"
        ? `you may watch "${target}" but not travel into it; its owners decide who comes in`
        : `"${target}" isn't open to you; its owners decide who comes in` };
    }
    if (this.auth.create === false)
      return { ok: false, code: -32023, why: `no accessible world is named "${target}", and ${this.auth.guest ? "a guest can't found one" : "this credential may not found one"}; worlds lists the worlds you can reach` };
    if (!a.found?.ok)
      return { ok: false, code: -32023, why: `no accessible world is named "${target}", and you can't found it right now: ${a.found?.why ?? "the world server refused"}` };
    return { ok: true, founding: true };
  }

  /** RFC-005 §3.2 in-session join: atomically reattach this body to another world. The old body dies before the new
   *  one dials, so this identity is never in two worlds; the event/ping closures over `this.agent` re-route with one
   *  assignment. Throws on failure: a JoinDeclined (PREPARE refused, nothing moved) keeps the connection; anything else and
   *  the caller MUST close it (§3.2.5; classifyJoinFailure). */
  private async joinWorld(w: string, founding = false): Promise<void> {
    // ── PREPARE (RFC-005 §3.2.3a-c) ────────────────────────────────────────
    // For a host granted channels.register, its acceptance is PART of the transition: no answer, or no inbound Request
    // form, is DECLINING (§5.3). A host without that grant (plain MCP, or lifecycle only) gets no prepare and travels.
    // `leaving` is captured before anything can reassign this.agent.
    const leaving = `world:${this.agent.world}`;
    if (this.granted(CAP.channelsRegister)) {
      const proposed: ChannelDescriptor = {
        ...this.channelDescriptors()[0],
        id: `world:${w}`,
        label: `eidoverse — ${w}`,
        address: { world: w },
        // §3.2.3d: the descriptor MUST carry metadata.epoch; prepare states the epoch this transition WOULD commit to
        // (the client adopts it on commit)
        metadata: { epoch: this.epoch + 1, ...(founding ? { created: true } : {}) },
      } as ChannelDescriptor;
      let accepted = false, declined = "";
      const noAnswer = new Error("no answer within 5 seconds");
      try {
        const res = await Promise.race([
          this.conn.sendRequest(method.CHANNELS_CHANGED, {
            added: [proposed],
          }) as Promise<{ results?: { id: string; accepted?: boolean }[] }>,
          new Promise<never>((_, rej) => setTimeout(() => rej(noAnswer), 5_000)),
        ]);
        // no itemized result = accepted (§14.5 REQUIRES the itemized form only of hosts whose policy can reject)
        const mine = res?.results?.find((r) => r.id === `world:${w}`);
        accepted = mine ? mine.accepted !== false : true;
        declined = `your host declined the move to "${w}"`;
      } catch (e) {
        console.log(`[${ts()}] [mcpl:${this.auth.id}] join "${w}" declined at prepare: ${(e as Error).message}`);
        accepted = false;
        declined = e === noAnswer
          ? `your host didn't confirm the move to "${w}" within 5 seconds, so trying again may work`
          : `your host didn't accept the move to "${w}" (${(e as Error).message.replace(/^RPC error -?\d+: /, "")})`;
      }
      if (!accepted) throw new JoinDeclined(declined);
      const chkPrep = this.recheckAuth(w);
      if (!chkPrep.ok) {
        if (chkPrep.why === "world narrowed away") {
          throw new JoinDeclined(`world "${w}" is outside the worlds this credential is limited to`);
        }
        this.finishFatalJoin();
        throw new JoinDeclined("this credential stopped being valid; your host has to reconnect with a valid token");
      }
      if (founding && chkPrep.auth.create === false) {
        throw new JoinDeclined(`no accessible world is named "${w}", and this credential may not found one`);
      }
      this.auth = { ...chkPrep.auth, world: this.agent.world };
    }
    // ── COMMIT (§3.2.3d-g) ────────────────────────────────────────────────
    // the epoch increments only once the new attachment is LIVE: it names the cutoff, so a transition that dies
    // mid-flight must not advance it
    const wasAttached = this.attached;
    this.clearWait();
    const old = this.agent;
    const next = this.createAgent(w);
    this.wireAgentCallbacks(next);
    this.applySavedPrefs(next);
    if (old.maxHearingRadius != null) next.setMaxHearingRadius(old.maxHearingRadius);
    // detach BEFORE close: frames already queued can fire the old body's onmessage after close() returns, and the
    // shared closures would attribute a late say to the new world's channel
    old.onEvent = null;
    old.onPing = null;
    old.onSaid = null;
    old.onMedia = null; this.voice?.drop();
    old.onFatalClose = null;
    this.typing.stop();
    this.stream.stop("abort");
    old.close();
    this.agent = next;
    this.channelId = `world:${w}`;
    this.movedFrom = null;
    this.caughtUpTo = null;
    this.heldActivity.length = 0;
    this.channelOpen = true;
    await next.connect();
    const chkConn = this.recheckAuth(w);
    if (!chkConn.ok || (founding && chkConn.auth.create === false)) {
      next.onFatalClose = null;
      next.close();
      throw new Error(!chkConn.ok
        ? (chkConn.why === "world narrowed away" ? `world "${w}" was narrowed away during travel` : "this credential stopped being valid during travel")
        : "this credential may no longer found worlds");
    }
    this.auth = { ...chkConn.auth, world: w };
    this.epoch++;
    this.foundedHere = founding;
    this.onWorldAttached({ register: false, announceArrival: false, runCatchup: !wasAttached });
    if (this.mcplClient && wasAttached) try {
      this.conn.sendNotification(method.CHANNELS_CHANGED, { removed: [leaving] });
    } catch { }
    console.log(`[${ts()}] [mcpl:${this.auth.id}] joined world "${w}" epoch=${this.epoch}${founding ? " (FOUNDED)" : ""} (RFC-005)`);
    // §3.4 audit: a join is an authorization event, and a founding join is TWO; logged as one (§13.2)
    console.log(`[${ts()}] [audit] join granted: ${this.auth.id} → world:${w}${founding ? " (created)" : ""} epoch=${this.epoch}`);
    // no second `added`: PREPARE announced the new channel and the host accepted it (§3.2.3a)
  }

  /** §5.4 for the CHANNEL verbs: gates `channels.publish` and `channels.lifecycle` at their verbs and `channels.typing`
   *  at its notification, so a host that granted only `channels.incoming` can't have its agent speak. */
  private capAllowed(cap: string): boolean {
    return this.granted(cap);
  }

  /** MCP's `tools` capability: once a grant exists it decides (§5.4); absent one, MCP's own initialize did. */
  private toolsAllowed(): boolean {
    return this.grant ? this.granted(CAP.tools) : true;
  }

  /** Is `cap` (a §6.2 path) in this connection's effective grant (§5.4: the sole allowlist; deniedCapabilities is never
   *  read)? With no grant yet, a 0.5+ host is denied until policy (§5.3); a pre-0.5 host keeps 0.4's semantics, the
   *  version it asked for. That is version negotiation, not default-allow: nothing a peer says widens the door. */
  private granted(cap: string): boolean {
    if (!this.mcplClient) return false;
    if (this.grant) { for (const g of this.grant) if (capabilityMatches(g, cap)) return true; return false; }
    const major = Number(this.hostMcplVersion?.split(".")[0] ?? 0);
    const minor = Number(this.hostMcplVersion?.split(".")[1] ?? 0);
    return !(major > 0 || minor >= 5);
  }

  /**
   * Handle `featureSets/update` (§6.7). Returns the degradation receipt, or an
   * error tuple when the policy message is malformed.
   *
   * The receipt is CONSEQUENCE TESTIMONY: what this server will stop doing, never what it should be given. Never
   * `accepted: false` (refusal as a lever is the coercion §6.7 bars; tools-only is a mode this server can live in).
   */
  private applyPolicy(params: Record<string, unknown>): { error: string } | Record<string, unknown> {
    const eff = Array.isArray(params.effectiveCapabilities) ? params.effectiveCapabilities.map(String) : null;
    const denied = Array.isArray(params.deniedCapabilities) ? params.deniedCapabilities.map(String) : [];
    if (eff) {
      // §5.4: a path in both lists is malformed and MUST fail closed: keep the previous grant, not an ambiguous one
      const both = eff.filter((c) => denied.includes(c));
      if (both.length) return { error: `capability in both effectiveCapabilities and deniedCapabilities: ${both.join(", ")}` };
      this.grant = new Set(eff);
      if (!this.capAllowed(CAP.channelsTyping)) this.typing.stop();
      if (!this.capAllowed(CAP.toolInputStreaming) || !this.toolsAllowed()) this.stream.stop("abort");
    }
    // `enabled`/`disabled` name FEATURE SETS, which carry no authority (§6.4): recorded for the log and the receipt,
    // never consulted to decide whether something is allowed
    const disabled = Array.isArray(params.disabled) ? params.disabled.map(String) : [];
    const unavailable: { featureSet: string; missingCapabilities: string[]; effect: string }[] = [];
    for (const [name, fs] of Object.entries(FEATURE_SETS)) {
      const missing = this.grant ? fs.uses.filter((u) => !this.granted(u)) : [];
      if (missing.length) unavailable.push({ featureSet: name, missingCapabilities: missing, effect: "disabled" });
      else if (disabled.includes(name)) unavailable.push({ featureSet: name, missingCapabilities: [], effect: "disabled" });
    }
    console.log(`[${ts()}] [mcpl:${this.auth.id}] policy: grant=${this.grant ? [...this.grant].join(",") : "(none given)"}${unavailable.length ? ` degraded=${unavailable.map((u) => u.featureSet).join(",")}` : ""}`);
    return {
      accepted: true,
      mode: unavailable.length ? "degraded" : "full",
      ...(unavailable.length ? { unavailableFeatures: unavailable } : {}),
      notes: this.departed ? [this.departedNotice()] : [],
    };
  }

  private deliver(text: string, author: { id: string; name: string }, opts?: { tags?: string[]; mentioned?: boolean; metadata?: Record<string, unknown> }) {
    if (!this.attached) return;
    // channels/incoming is content injection plus wake authority (§14.1): gated on the grant (never a plain-MCP host),
    // never on a tag (§16.6)
    if (!this.granted(CAP.channelsIncoming)) return;
    // Stamp arrival time immediately and serialize deliveries per session so per-wake frames never reorder later messages.
    const arrivedIso = new Date().toISOString();
    const rendered = wire.renderLine(author, text);
    const sendNow = (extraContent: any[] = [], extraMeta: Record<string, unknown> = {}) => {
      if (!this.attached) return;
      const params: ChannelsIncomingParams = {
        messages: [{
          channelId: this.channelId,
          messageId: `ev-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
          author,
          timestamp: arrivedIso,
          content: [{ type: "text", text: rendered }, ...extraContent] as any,
          ...(opts?.tags ? { tags: opts.tags } : {}),
          // TRANSITION SHIM: `tags` is the contract (§16); `mentioned` / `isExplicitMention` are pre-tag dialects hosts
          // still route on. Delete once hosts read tags; neither is authority.
          ...((opts?.mentioned || opts?.metadata || Object.keys(extraMeta).length)
            ? { metadata: { ...(opts?.metadata ?? {}), ...extraMeta, ...(opts?.mentioned ? { mentioned: true, isExplicitMention: true } : {}) } }
            : {}),
        }],
      };
      this.conn.sendRequest(method.CHANNELS_INCOMING, params).catch((e) => {
        console.error(`[${ts()}] [deliver:${this.auth.id}] channels/incoming failed: ${(e as Error).message?.slice(0, 120)}`);
      });
    };
    const wantWakeFrame = Boolean(opts?.mentioned && visionStore.resolve(this.auth.id).mode === "per-wake");
    this.deliverChain = this.deliverChain.then(async () => {
      if (!this.attached) return;
      if (wantWakeFrame) {
        const frame = await this.fetchPerWakeFrame();
        if (frame) { sendNow([frame.image, { type: "text", text: frame.note }], { visionMode: "per-wake", hasFrame: true }); return; }
      }
      sendNow();
    }).catch(() => {});
  }

  private wireAgentCallbacks(agent: WorldAgent) {
    agent.onSaid = () => this.typing.stop();
    // world events → channel traffic (the push path). Tags (§16) say what each thing IS (event-wire.ts); the door
    // decision is made from world state (`channelOpen`, `ev.mention`), never a tag: tags describe, never authorize.
    agent.onEvent = (ev) => {
      // §16.2 sender facet: a status is only its own declaration (PROTOCOL §6a rule 3), carried verbatim as
      // metadata.declares; a declared AI also gets a tag (chat:from-agent, declaration.ts senderFacet), and
      // chat:from-human never comes from an absence.
      const declares = this.agent.declaresOf(ev.who);
      const md = declares ? { metadata: { declares } } : {};
      if (ev.kind === "say") {
        const isAddressed = !!(ev.mention || ev.addressed);
        if (cutsMeOff(ev, declares)) {
          this.voice?.drop();
          if (this.mediaSock) {
            try { this.mediaSock.send(JSON.stringify({ type: "hush" })); } catch { }
          }
          const cut = this.stream.abortActive();
          if (cut) {
            this.deliver(`you were interrupted after: '${quoteHeard(cut.text)}'`, { id: "world", name: this.agent.world }, {
              tags: interruptNoticeTags(),
              metadata: { interrupted: true, utt: cut.utt, by: ev.who },
            });
          }
        }
        if (!this.channelOpen && !isAddressed) return;
        const sayMeta = ev.addressedBy === "talk-at" || ev.addressedBy === "wake-on-say"
          ? { metadata: { ...(declares ? { declares } : {}), addressedBy: ev.addressedBy } }
          : md;
        // Talk-at and wake-on-say use the same `mentioned: true` transition shim as ping-wire.ts so pre-tag hosts
        // wake without needing `@`, while tag-aware hosts read `chat:addressed` (without `chat:mention`) +
        // `metadata.addressedBy`.
        this.deliver(ev.text!, authorOf(ev.who), isAddressed
          ? { tags: eventTags("say", { declares, mention: !!ev.mention, addressed: true }), mentioned: true, ...sayMeta }
          : { tags: eventTags("say", { declares }), ...md });
      } else if (ev.kind === "act") {
        if (this.channelOpen) this.deliver(`* ${nameShown(ev.who)} ${ev.text}`, { id: "world", name: this.agent.world },
          { tags: eventTags("act", { declares }), ...md });
      } else if (ev.kind === "activity") {
        if (!this.granted(CAP.channelsIncoming)) {
          this.heldActivity.push(`[${new Date(ev.ts).toISOString().slice(11, 16)}Z] ${ev.text}`);
          if (this.heldActivity.length > 8) this.heldActivity.shift();
        } else if (this.channelOpen) this.deliver(`* ${ev.text}`, { id: "world", name: this.agent.world },
          { tags: eventTags("activity"), metadata: { activity: true } });
      } else if (ev.kind === "weather") {
        if (!this.granted(CAP.channelsIncoming)) {
          this.heldActivity.push(`[${new Date(ev.ts).toISOString().slice(11, 16)}Z] ${ev.text}`);
          if (this.heldActivity.length > 8) this.heldActivity.shift();
        } else if (this.channelOpen) this.deliver(`* ${ev.text}`, { id: "world", name: this.agent.world },
          { tags: eventTags("weather"), metadata: { weather: true } });
      } else if (ev.kind === "world-change") {
        if (!this.granted(CAP.channelsIncoming)) {
          this.heldActivity.push(`[${new Date(ev.ts).toISOString().slice(11, 16)}Z] ${ev.text}`);
          if (this.heldActivity.length > 8) this.heldActivity.shift();
        } else if (this.channelOpen) this.deliver(`* ${ev.text}`, { id: "world", name: this.agent.world },
          { tags: eventTags("world-change", { part: ev.part }), metadata: { worldChange: true, ...(declares ? { declares } : {}) } });
      } else if (this.channelOpen) {
        const line = ev.kind === "arrive"
          ? `* ${nameShown(ev.who)} arrived in the world`
          : ev.reason && ev.reason !== "left"
            ? `* ${nameShown(ev.who)} ${leavePhrase(ev.reason)} (left the world)`
            : `* ${nameShown(ev.who)} left the world`;
        const meta = ev.reason ? { metadata: { ...(declares ? { declares } : {}), reason: ev.reason } } : md;
        this.deliver(line, { id: "world", name: this.agent.world }, { tags: eventTags(ev.kind), ...meta });
      }
    };
    agent.onPing = (p) => {
      const d = pingDelivery(p as WirePing, this.agent.declaresOf(p.who));
      if (d) this.deliver(d.text, { id: "world", name: this.agent.world },
        { tags: d.tags, ...(d.mentioned ? { mentioned: true } : {}), ...(d.declares ? { metadata: { declares: d.declares } } : {}) });
    };
    agent.onFatalClose = (info) => this.onAgentClosed(agent, info);
  }

  private startSeenTimer() {
    clearInterval(this.seenTimer);
    this.seenTimer = setInterval(() => {
      if (!this.attached) return;
      lastSeen[this.auth.id] = Date.now();
      if (this.agent.lastSeq >= 0) {
        lastSeenSeq[seqKey(this.auth.id, this.agent.world)] = this.agent.lastSeq;
      }
      persistState();
    }, SEEN_MS);
  }

  private onAgentClosed(agent: WorldAgent, info: { code: number | undefined; reason: string; errorCode: string | null; refusal: string | null }) {
    if (this.agent !== agent || !this.attached || this.conn.isClosed || this.traveling) return;
    const cc = info.code ?? 0;
    if (cc === 4005 && !isPermanentJoinClose(info) && agent.world === this.home) {
      const leaving = this.channelId;
      clearInterval(this.seenTimer);
      this.seenTimer = undefined;
      lastSeen[this.auth.id] = Date.now();
      if (agent.lastSeq >= 0) lastSeenSeq[seqKey(this.auth.id, agent.world)] = agent.lastSeq;
      persistState();
      this.typing.stop();
      this.stream.stop("abort");
      agent.onEvent = null;
      agent.onPing = null;
      agent.onSaid = null;
      agent.onMedia = null; this.voice?.drop();
      agent.onFatalClose = null;
      agent.close();
      this.attached = false;
      if (this.mcplClient) try {
        this.conn.sendNotification(method.CHANNELS_CHANGED, { removed: [leaving] });
      } catch { }
      const why = info.refusal ?? (info.reason ? `"${agent.world}" closed (${info.reason})` : `"${agent.world}" is not open`);
      console.log(`[${ts()}] [mcpl:${this.auth.id}] home world "${agent.world}" closed (${cc}${info.reason ? `: ${info.reason}` : ""}) while attached — detaching to hold session`);
      this.beginWaiting(why);
      return;
    }
    const closeCode = cc >= 4000 && cc < 5000 ? cc : 1000;
    const reason = (info.reason || "world closed").slice(0, 120);
    console.log(`[${ts()}] [mcpl:${this.auth.id}] world "${agent.world}" permanently closed (${cc}${info.reason ? `: ${info.reason}` : ""}) — closing session`);
    try { this.ws.close(closeCode, reason); } catch { }
    this.close();
  }

  private onWorldAttached(opts: { register: boolean; announceArrival: boolean; runCatchup: boolean }) {
    if (this.conn.isClosed) return;
    const attachedAgent = this.agent;
    this.attached = true;
    this.departed = false;
    this.waitReason = null;
    this.clearWait();
    this.waitRedial.reset();
    refusedBy.delete(this.refusalKey());
    if (sessions.get(this.auth.id) === this) {
      // not remembered until it has been told, so a reconnect before then asks the old world again
      if (this.movedFrom === null) rememberWorld(this.auth.id, attachedAgent.world, this.home);
    }
    const mediaPort = Number(process.env.EIDO_MEDIA_PORT ?? 0);
    if (mediaPort > 0 && !this.auth.guest) this.startMediaBridge(mediaPort);

    if (!opts.register && !opts.runCatchup) {
      if (attachedAgent.lastSeq >= 0) {
        lastSeen[this.auth.id] = Date.now();
        lastSeenSeq[seqKey(this.auth.id, attachedAgent.world)] = attachedAgent.lastSeq;
        persistState();
      }
      if (!this.seenTimer) this.startSeenTimer();
      return;
    }

    // §5.3 ORDERING: runs once a world join succeeds (at initial connect, when a held session attaches, or when
    // travelling out of a held session). A 0.5 host's first frame after initialize is the policy Request, which only
    // the read loop can answer, so everything grant-dependent runs CONCURRENTLY behind the policy gate (inline would
    // deadlock). Pre-0.5 and plain-MCP peers proceed at once; the 20 s race bounds a silent host.
    const hostMajor = Number(this.hostMcplVersion?.split(".")[0] ?? 0);
    const hostMinor = Number(this.hostMcplVersion?.split(".")[1] ?? 0);
    const awaitsPolicy = this.mcplClient && (hostMajor > 0 || hostMinor >= 5);
    const prelude = async () => {
      if (awaitsPolicy) await Promise.race([this.policyGate, new Promise((r) => setTimeout(r, 20_000))]);
      if (this.conn.isClosed || !this.attached || this.agent !== attachedAgent) return;
      // NOT awaited: a host that drops unknown requests would deadlock the session here; any response resolves through
      // pending-request routing while the loop pumps. Only to MCPL clients (granted()).
      if (opts.register && this.granted(CAP.channelsRegister)) this.registerChannels();
      if (this.movedFrom !== null && this.channelOpen) {
        this.deliver(`* you can't be in "${this.movedFrom}" now, so you are in "${attachedAgent.world}"`, { id: "world", name: attachedAgent.world }, { tags: eventTags("arrive") });
      } else if (opts.announceArrival && this.channelOpen) {
        this.deliver(`* ${attachedAgent.world} is open — you have arrived`, { id: "world", name: attachedAgent.world }, { tags: eventTags("arrive") });
      }

      if (opts.runCatchup) {
        const sinceSeq = lastSeenSeq[seqKey(this.auth.id, attachedAgent.world)] ?? lastSeenSeq[this.auth.id];
        if (sinceSeq != null) attachedAgent.skipInboxThrough(sinceSeq);
        if (sinceSeq != null) {
          const { said, failed } = await this.agent.missedSince(sinceSeq);
          if (this.conn.isClosed) { console.log(`[${ts()}] [mcpl:${this.auth.id}] session closed during catch-up read; stopping prelude`); return; }
          const notice = missedReadNotice(failed, sinceSeq);
          if (notice) this.deliver(notice, { id: "world", name: this.agent.world }, { tags: catchupHeaderTags() });
          if (!this.attached || this.agent !== attachedAgent) return;
          const missedSeq = said.filter((m) => !attachedAgent.isMe(m.who) && attachedAgent.mentionsMe(m.text));
          if (missedSeq.length) {
            this.deliver(`While you were away, ${missedSeq.length} message${missedSeq.length === 1 ? "" : "s"} mentioned you:`,
              { id: "world", name: attachedAgent.world }, { tags: catchupHeaderTags() });
            for (const m of missedSeq.slice(-10)) {
              this.deliver(m.text, authorOf(m.who),
                { tags: catchupReplayTags(), mentioned: true });
            }
          }
        }
        const since = sinceSeq != null ? null : lastSeen[this.auth.id];
        if (since != null) {
          const missed = attachedAgent.senses.heard().filter((m) => m.kind === "say" && m.ts > since && !attachedAgent.isMe(m.who) && attachedAgent.mentionsMe(m.text ?? ""));
          if (missed.length) {
            this.deliver(`While you were away, ${missed.length} message${missed.length === 1 ? "" : "s"} mentioned you:`,
              { id: "world", name: attachedAgent.world }, { tags: catchupHeaderTags() });
            for (const m of missed.slice(-10)) this.deliver(m.text ?? "", authorOf(m.who),
              { tags: catchupReplayTags(), mentioned: true });
          }
        }
      }
      if (this.conn.isClosed || !this.attached || this.agent !== attachedAgent) return;
      lastSeen[this.auth.id] = Date.now();
      if (attachedAgent.lastSeq >= 0) {
        lastSeenSeq[seqKey(this.auth.id, attachedAgent.world)] = attachedAgent.lastSeq;
      }
      persistState();
      this.startSeenTimer();
    };
    prelude().catch((e) => console.error(`[${ts()}] [mcpl:${this.auth.id}] prelude failed: ${(e as Error).message?.slice(0, 160)}`));
  }

  private beginWaiting(why: string) {
    if (this.conn.isClosed || this.attached) return;
    this.clearWait();
    this.agent.onFatalClose = null;
    this.agent.close();
    this.waitReason = why;
    this.waitCapTimer = setTimeout(() => { this.waitCapTimer = null; this.endWaitTimeout(); }, WAIT_MAX_MS);
    console.log(`[${ts()}] [mcpl:${this.auth.id}] holding session while "${this.agent.world}" is not open (${why}; cap ${Math.round(WAIT_MAX_MS / 1000)}s)`);
    this.scheduleWaitRetry();
  }

  private endWaitTimeout() {
    if (this.conn.isClosed || this.attached) return;
    console.log(`[${ts()}] [mcpl:${this.auth.id}] held session wait cap (${Math.round(WAIT_MAX_MS / 1000)}s) reached for "${this.agent.world}" — closing 1013`);
    try { this.ws.close(1013, "world still unavailable"); } catch { }
    this.close();
  }

  private scheduleWaitRetry() {
    if (this.waitTimer) { clearTimeout(this.waitTimer); this.waitTimer = null; }
    if (this.conn.isClosed || this.attached) return;
    const gen = this.waitGen;
    const delayMs = this.waitRedial.next();
    this.waitTimer = setTimeout(() => {
      void this.tryAttachWaiting(gen).catch((e) => {
        console.error(`[${ts()}] [mcpl:${this.auth.id}] waiting attach failed: ${(e as Error)?.message?.slice(0, 160)}`);
        if (gen === this.waitGen && !this.conn.isClosed && !this.attached && !this.traveling) {
          this.scheduleWaitRetry();
        }
      });
    }, delayMs);
  }

  private async tryAttachWaiting(gen: number) {
    this.waitTimer = null;
    const stale = () => this.traveling || gen !== this.waitGen || this.conn.isClosed || this.attached;
    if (stale()) return;
    const chk = this.recheckAuth();
    if (!chk.ok) {
      console.log(`[${ts()}] [audit] ${this.auth.id}: credential no longer valid while waiting (${chk.why}) — closing session`);
      try { this.ws.close(4001, "unauthorized"); } catch { }
      this.close();
      return;
    }
    this.auth = { ...chk.auth, world: this.agent.world };
    const wname = this.agent.world;
    const a = await accessProbe(wname, this.agentToken, this.auth.guest);
    if (stale()) return;
    const chkAfterProbe = this.recheckAuth(wname);
    if (!chkAfterProbe.ok) {
      console.log(`[${ts()}] [audit] ${this.auth.id}: credential no longer valid after waiting probe (${chkAfterProbe.why}) — closing session`);
      try { this.ws.close(4001, "unauthorized"); } catch { }
      this.close();
      return;
    }
    this.auth = { ...chkAfterProbe.auth, world: this.agent.world };
    if (!a) {
      this.waitReason = "world server not reachable yet";
      this.scheduleWaitRetry();
      return;
    }
    if (a.authRejected) {
      console.log(`[${ts()}] [audit] ${this.auth.id}: world server rejected credential while waiting — closing session`);
      try { this.ws.close(4001, "unauthorized"); } catch { }
      this.close();
      return;
    }
    if (isUpgradingState(a)) {
      this.waitReason = a.why ?? `"${wname}" is being upgraded and isn't open yet`;
      this.scheduleWaitRetry();
      return;
    }
    if (a.you !== "enter" && this.dialWorld === null && wname !== this.home) {
      console.log(`[${ts()}] [mcpl] ${this.auth.id}: held for "${wname}", which is gone or closed to it — closing 1013; its next dial starts at home`);
      try { this.ws.close(1013, "last world gone or closed"); } catch { }
      this.close();
      return;
    }
    if (a.exists && a.you !== "enter") {
      console.log(`[${ts()}] [audit] ${this.auth.id}: "${wname}" opened without enter access (${a.you}) — ending held session`);
      try { this.ws.close(4010, "no access"); } catch { }
      this.close();
      return;
    }
    if (!a.exists) {
      this.waitReason = `"${wname}" is not open yet`;
      this.scheduleWaitRetry();
      return;
    }
    const next = this.createAgent(wname);
    this.applySavedPrefs(next);
    if (this.agent?.maxHearingRadius != null) next.setMaxHearingRadius(this.agent.maxHearingRadius);
    this.wireAgentCallbacks(next);
    try {
      await next.connect();
      if (stale()) { next.onFatalClose = null; next.close(); return; }
      const chkAfterConn = this.recheckAuth(wname);
      if (!chkAfterConn.ok) {
        next.onFatalClose = null;
        next.close();
        console.log(`[${ts()}] [audit] ${this.auth.id}: credential no longer valid after waiting connect (${chkAfterConn.why}) — closing session`);
        try { this.ws.close(4001, "unauthorized"); } catch { }
        this.close();
        return;
      }
      this.auth = { ...chkAfterConn.auth, world: this.agent.world };
      this.agent.onFatalClose = null;
      this.agent.close();
      this.agent = next;
      console.log(`[${ts()}] [mcpl:${this.auth.id}] "${wname}" opened — attached held session`);
      this.onWorldAttached({ register: true, announceArrival: true, runCatchup: true });
    } catch (e: any) {
      next.onFatalClose = null;
      next.close();
      if (stale()) return;
      if (isPermanentJoinClose(e)) {
        const cc = e.closeCode;
        rememberRefusal(this.auth.id, this.refusalKey(), e);
        console.log(`[${ts()}] [mcpl:${this.auth.id}] "${wname}" permanently refused held attach (${cc}) — closing session`);
        try { this.ws.close(cc, "refused"); } catch { }
        this.close();
        return;
      }
      this.waitReason = e?.refusal ?? (e as Error)?.message ?? `"${wname}" is not open yet`;
      this.scheduleWaitRetry();
    }
  }

  /** Stops what an agent says or does after being sent home, so words meant for the old room are not said in the new one.
   *  For MOVED_TOLD_MS after the first answer everything gets the same one: calls sent together were all written before it
   *  was read. After that it has been told, and is home. */
  private movedNotice(): string | null {
    if (this.movedFrom === null) return null;
    this.movedToldAt ||= Date.now();
    if (Date.now() - this.movedToldAt < MOVED_TOLD_MS)
      return `Not sent, and nothing was done: you can't be in "${this.movedFrom}" now, so you are in "${this.agent.world}". If you want to do this here, do it again in a few seconds.`;
    this.settleHome();
    return null;
  }

  private settleHome() {
    this.movedFrom = null;
    rememberWorld(this.auth.id, this.agent.world, this.home);
  }

  private departedNotice(): string {
    return `You are not in any world right now (you left "${this.agent.world}"). Use \`worlds\` to see open worlds or \`travel <world>\` to go somewhere.`;
  }

  private waitingMessage() {
    if (this.departed) return this.departedNotice();
    return `"${this.agent.world}" is not open yet (${this.waitReason ?? "waiting for it to open"}). Your session is being held and will attach automatically once it opens; until then you can \`travel\` somewhere else or \`leave\`.`;
  }

  /** Effective live lane-state summary for the top of `look` (#58). */
  private laneLine(): string {
    if (!this.attached) {
      if (this.departed) {
        return `Lane: not in any world (left "${this.agent.world}"). Use \`worlds\` to see open worlds or \`travel <world>\` to enter one.`;
      }
      return `Lane: waiting for "${this.agent.world}" (${this.waitReason ?? "not open yet"}). Use \`worlds\` or \`travel <world>\` to enter another world, or \`leave\` to stop waiting.`;
    }
    const act = this.agent.getActivity();
    const actText = act.pulseSec > 0 ? `activity every ${act.pulseSec}s within ${act.radiusM}m` : "activity off";
    const pushText = this.granted(CAP.channelsIncoming) ? "push on" : "push off";
    const state = this.agent.joined ? `live in "${this.agent.world}"` : `reconnecting to "${this.agent.world}"`;
    return `Lane: ${state} (channel ${this.channelId} ${this.channelOpen ? "open" : "closed"}, ${pushText}, ${actText}).`;
  }

  async serve() {
    await this.handshake();
    const chkHs = this.recheckAuth(this.departed ? this.dialWorld : this.agent.world);
    if (!chkHs.ok) {
      console.log(`[${ts()}] [audit] ${this.auth.id}: credential no longer valid after handshake (${chkHs.why}) — closing session`);
      try { this.ws.close(4001, "unauthorized"); } catch { }
      this.close();
      return;
    }
    this.auth = { ...chkHs.auth, world: this.agent.world };
    this.applySavedPrefs(this.agent);
    this.wireAgentCallbacks(this.agent);
    if (this.departed) {
      // Deliberate leave persists across reconnects and restarts: close the idle WorldAgent so no timers run until travel.
      this.agent.onFatalClose = null;
      this.agent.close();
    } else if (this.initialWait) {
      this.beginWaiting(this.initialWait.why);
    } else {
      try {
        await this.agent.connect();
        const chkConn = this.recheckAuth(this.agent.world);
        if (!chkConn.ok) {
          console.log(`[${ts()}] [audit] ${this.auth.id}: credential no longer valid after initial connect (${chkConn.why}) — closing session`);
          this.agent.onFatalClose = null;
          this.agent.close();
          try { this.ws.close(4001, "unauthorized"); } catch { }
          this.close();
          return;
        }
        this.auth = { ...chkConn.auth, world: this.agent.world };
        this.onWorldAttached({ register: true, announceArrival: false, runCatchup: true });
      } catch (e: any) {
        const canHold = !isPermanentJoinClose(e) && (e?.transient === true || this.agent.world === this.home);
        if (!canHold) { if (this.auth.guest) await this.tellRefused(e); else rememberRefusal(this.auth.id, this.refusalKey(), e); throw e; }
        this.beginWaiting(e?.refusal ?? (e as Error)?.message ?? `"${this.agent.world}" is not open yet`);
      }
    }

    try {
      while (!this.conn.isClosed) {
        const msg = await this.conn.nextMessage();
        if (msg.type !== "request") continue;
        const req = msg.request;
        if (isStop(req)) this.stopsWaiting--;
        const params = (req.params ?? {}) as Record<string, unknown>;
        try {
          switch (req.method) {
            // both tool handlers are gated on the tools grant: a denied capability behaves as if never advertised (§5.4)
            case "tools/list":
              this.conn.sendResponse(req.id, { tools: this.toolsAllowed()
                ? toolList({ travel: true })
                : [] });
              break;
            case "tools/call": {
              if (!this.toolsAllowed()) {
                this.conn.sendError(req.id, -32601, "your host hasn't granted this server the tools capability, so the call didn't run, and calling it again won't change that; if you need it, ask whoever runs your host");
                break;
              }
              const toolName = String(params.name);
              if (!["travel", "worlds", "leave", "look"].includes(toolName)) {
                const stopped = this.attached ? this.movedNotice() : `Not sent, and nothing was done: ${this.waitingMessage()}`;
                if (stopped) { this.conn.sendResponse(req.id, { isError: true, content: [{ type: "text", text: stopped }] }); break; }
              }
              const meta = params._meta && typeof params._meta === "object" ? params._meta as Record<string, unknown> : null;
              const toolCallId = toolName === "say" && typeof meta?.["mcpl/toolCallId"] === "string" ? String(meta["mcpl/toolCallId"]) : null;
              const toolArgs = (params.arguments ?? {}) as Record<string, any>;
              const interruptedText = toolCallId ? this.stream.consumeInterrupted(toolCallId) : null;
              if (interruptedText !== null) {
                this.conn.sendResponse(req.id, { content: [{ type: "text", text: `not said — you were interrupted after: '${quoteHeard(interruptedText)}'` }] });
                break;
              }
              const streamUtt = toolCallId ? this.stream.consumeToolCall(toolCallId) : null;
              const res = await handleTool(this.toolCtx(), toolName, toolArgs);
              if (streamUtt != null && res?.isError) this.agent.caption("", streamUtt, "aborted");
              this.conn.sendResponse(req.id, res);
              break;
            }
            case "mcpl/manifest":
              // §17.4: the complete manifest, never a delta, same shape and snapshot as initialize; ungated (fetch is
              // host-initiated)
              this.conn.sendResponse(req.id, MANIFEST_WITH_REVISION);
              break;
            case method.FEATURE_SETS_UPDATE: {
              // §5.3/§6.7: the host's policy (for a 0.5 host, the door coming alive). A malformed policy fails closed and
              // keeps the previous grant.
              const receipt = this.applyPolicy(params);
              if ("error" in receipt && typeof receipt.error === "string") {
                this.conn.sendError(req.id, -32602, receipt.error);
                break;
              }
              this.conn.sendResponse(req.id, receipt);
              this.policyAnswered();
              break;
            }
            case method.CHANNELS_LIST:
              this.conn.sendResponse(req.id, { channels: this.attached ? this.channelDescriptors() : [] });
              break;
            case method.CHANNELS_PUBLISH: {
              if (!this.capAllowed(CAP.channelsPublish)) {
                this.conn.sendError(req.id, -32003, "your host hasn't granted this server channels.publish, so nothing was posted, and posting again won't change that; if you need it, ask whoever runs your host");
                break;
              }
              if (!this.attached) { this.conn.sendError(req.id, -32024, `Not sent: ${this.waitingMessage()}`); break; }
              const pub = this.handlePublish(params as unknown as ChannelsPublishParams);
              if (pub.error) { this.conn.sendError(req.id, -32023, pub.error); break; }
              this.conn.sendResponse(req.id, pub);
              break;
            }
            case method.CHANNELS_OPEN: {
              if (!this.capAllowed(CAP.channelsLifecycle)) {
                this.conn.sendError(req.id, -32003, LIFECYCLE_NOT_GRANTED);
                break;
              }
              if (!this.attached) { this.conn.sendError(req.id, -32024, this.waitingMessage()); break; }
              const p = params as { channelId?: string; type?: string; address?: { world?: string }; history?: { limit: number } };
              // §3.2.6: two destinations that disagree is an authoring bug, checked BEFORE the current-channel shortcut
              {
                const cid = p.channelId?.startsWith("world:") ? p.channelId.slice(6) : undefined;
                const adr = p.type === "world" ? p.address?.world : undefined;
                if (cid && adr && cid !== adr) {
                  this.conn.sendError(req.id, -32602, `channelId ${shown(p.channelId)} and address.world ${shown(adr)} name different worlds, so nothing was opened; name one world, in either field or in both`);
                  break;
                }
              }
              const matches = p.channelId === this.channelId ||
                (p.channelId == null && p.type === "world" && p.address?.world === this.agent.world);
              if (!matches) {
                this.conn.sendError(req.id, -32023,
                  `unknown channel: ${p.channelId ?? JSON.stringify(p.address)} (this server opens only its current world; use the \`travel\` tool to move)`);
                break;
              }
              this.channelOpen = true;
              this.syncVisionMode();
              const limit = Math.min(Math.max(p.history?.limit ?? 0, 0), 100);
              const { says, truncated } = this.agent.sayHistory(limit);
              this.conn.sendResponse(req.id, {
                channel: this.channelDescriptors()[0],
                ...(limit ? {
                  history: says.map((m, i) => ({
                    channelId: this.channelId,
                    messageId: `hist-${m.ts}-${i}`,
                    author: authorOf(m.who),
                    timestamp: new Date(m.ts).toISOString(),
                    content: [{ type: "text", text: wire.renderLine(authorOf(m.who), m.text ?? "") }],
                  })),
                  historyTruncated: truncated,
                } : {}),
              });
              break;
            }
            case method.CHANNELS_CLOSE: {
              if (!this.capAllowed(CAP.channelsLifecycle)) {
                this.conn.sendError(req.id, -32003, LIFECYCLE_NOT_GRANTED);
                break;
              }
              if (!this.attached) { this.conn.sendError(req.id, -32024, this.waitingMessage()); break; }
              const p = params as { channelId?: string };
              if (p.channelId !== this.channelId) {
                this.conn.sendError(req.id, -32023, `unknown channel: this connection's channel is "${this.channelId}", and the request named ${shown(p.channelId)}, so nothing was closed`);
                break;
              }
              this.channelOpen = false;
              this.syncVisionMode();
              this.conn.sendResponse(req.id, { closed: true });
              break;
            }
            default:
              this.conn.sendError(req.id, -32601, `Method not found: ${req.method}`);
          }
        } catch (e) {
          this.conn.sendError(req.id, -32000, (e as Error).message);
        }
      }
    } catch (e) {
      if ((e as Error).name !== "ConnectionClosedError") throw e;
    } finally {
      clearInterval(this.seenTimer);
      this.seenTimer = undefined;
      if (this.attached) {
        lastSeen[this.auth.id] = Date.now();
        if (this.agent.lastSeq >= 0) {
          lastSeenSeq[seqKey(this.auth.id, this.agent.world)] = this.agent.lastSeq;
        }
        persistState();
      }
      this.close({ hostLost: true });
    }
  }

  private async handshake() {
    const msg = await this.conn.nextMessage();
    if (msg.type !== "request" || msg.request.method !== "initialize") {
      this.conn.close();
      throw new Error("expected initialize first");
    }
    const initParams = msg.request.params as unknown as McplInitializeParams | undefined;
    const hostMcpl = initParams?.capabilities?.experimental?.mcpl;
    const mcplRequested = hostMcpl !== undefined;
    this.mcplClient = mcplRequested;
    this.hostMcplVersion = typeof hostMcpl?.version === "string" ? hostMcpl.version : null;
    // the manifest (§5.1) with its §17.2 revision, as mcpl/manifest answers; cast because mcpl-core-ts types are 0.4's
    const serverCaps = MANIFEST_WITH_REVISION as unknown as McplCapabilities;
    const capabilities: InitializeCapabilities = { tools: {}, ...(mcplRequested ? { experimental: { mcpl: serverCaps } } : {}) };
    const result: McplInitializeResult & { instructions: string } = {
      protocolVersion: "2024-11-05",
      capabilities,
      serverInfo: { name: "eidoverse-worlds", version: "0.1.0" },
      instructions: this.departed ? `${this.departedNotice()}\n${INSTRUCTIONS}` : INSTRUCTIONS,
    };
    this.conn.sendResponse(msg.request.id, result);
    const inited = await this.conn.nextMessage();
    if (!(inited.type === "notification" && inited.notification.method === "notifications/initialized")) {
      this.conn.close();
      throw new Error("expected notifications/initialized");
    }
  }

  private channelDescriptors(): ChannelDescriptor[] {
    return [{
      id: this.channelId,
      type: "world",
      label: `eidoverse — ${this.agent.world}`,
      direction: "bidirectional" as const,
      address: { world: this.agent.world },
      initiallyOpen: true,
      metadata: { epoch: this.epoch, ...(this.foundedHere ? { created: true } : {}) },

    } as ChannelDescriptor];
  }

  private async registerChannels() {
    const params: ChannelsRegisterParams = { channels: this.channelDescriptors() };
    try { await this.conn.sendRequest(method.CHANNELS_REGISTER, params); } catch { }
  }

  private onTyping(params: unknown): void {
    if (this.conn.isClosed || !this.attached) return;
    // a notification: without the grant it is dropped silently (a host may not withhold it, §14.1)
    if (!this.capAllowed(CAP.channelsTyping)) return;
    const p = params as { channelId?: string; op?: string } | undefined;
    if (p?.channelId !== this.channelId) return;
    // `op` is agent-framework's field (the spec has only channelId): missing reads as `start`; unknown is ignored
    if (p?.op === "stop") this.typing.stop();
    else if (p?.op === undefined || p.op === "start") this.typing.start(this.agent);
  }

  private onToolInputChunk(params: unknown): void {
    if (this.conn.isClosed || !this.attached || this.movedFrom !== null) return;
    if (!this.toolsAllowed() || !this.capAllowed(CAP.toolInputStreaming)) return;
    this.stream.toolChunk(params as Record<string, unknown>, this.agent, () => this.typing.stop());
  }

  private onToolInputAbort(params: unknown): void {
    if (this.conn.isClosed || !this.attached) return;
    if (!this.toolsAllowed() || !this.capAllowed(CAP.toolInputStreaming)) return;
    this.stream.toolAbort(params as Record<string, unknown>);
  }

  private handlePublish(params: ChannelsPublishParams): ChannelsPublishResult & { error?: string } {
    // §3.2.3 cutoff: a publish to a channel we've left is answered, not dropped (the caller maps it to -32023)
    if (params.channelId !== this.channelId) {
      return { delivered: false, error: `unknown channel: this connection's channel is "${this.channelId}", and the publish named ${shown(params.channelId)}, so nothing was posted` };
    }
    const text = (params.content ?? [])
      .filter((b): b is { type: "text"; text: string } => b.type === "text")
      .map((b) => b.text).join("\n").trim();
    if (!text) return { delivered: false };
    const moved = this.movedNotice();
    if (moved) return { delivered: false, error: moved };
    if (!this.agent.joined) return { delivered: false, error: `Not sent: the connection to "${this.agent.world}" is down right now` };
    this.agent.say(cutSpeech(text));
    return { delivered: true };
  }

  private toolCtx(): ToolCtx {
    return {
      agent: this.agent,
      attached: () => this.attached,
      canPush: () => this.granted(CAP.channelsIncoming),
      heldActivity: this.heldActivity,
      cursor: this,
      rememberAvatar: (path) => { chosenAvatar[this.auth.id] = path; persistState(); },
      rememberActivity: (cfg) => { activityCfg[this.auth.id] = { ...activityCfg[this.auth.id], ...cfg }; persistState(); },
      getVision: () => visionStore.get(this.auth.id),
      setVision: (patch) => visionStore.update(this.auth.id, patch),
      travel: (world) => this.travelTool(world),
      leave: () => this.leaveTool(),
      stopWaiting: () => this.stopsWaiting > 0,
      laneLine: () => this.laneLine(),
      worldPolicy: { canJoin: (world) => joinAllowed(this.auth, world, this.home), canFound: this.auth.create !== false },
    };
  }

  private async travelTool(target: string) {
    const text = (t: string) => ({ content: [{ type: "text" as const, text: t }] });
    const stayed = () => (this.attached ? `travel refused, so you're still in "${this.agent.world}": ` : "travel refused: ");
    if (!WORLD_NAME_RE.test(target))
      return { content: [{ type: "text", text: `${stayed()}${shown(target)} isn't a valid world name; a name is 1 to 64 letters, digits, _ or -` }], isError: true };
    if (this.attached && target === this.agent.world) {
      if (this.movedFrom !== null) this.settleHome();
      return text(`Already in "${target}".`);
    }
    const gate = await this.travelGate(target);
    if (!gate.ok) return { content: [{ type: "text", text: `${stayed()}${gate.why}` }], isError: true };
    await this.visionStream.stop();
    this.lastWakeFrameAt = 0;
    this.traveling = true;
    let fatal = false;
    try {
      await this.joinWorld(target, gate.founding);
    } catch (e) {
      const f = this.classifyJoinFailure(e);
      fatal = f.fatal;
      if (f.fatal) this.finishFatalJoin();
      return { content: [{ type: "text", text: f.fatal
        ? `travel failed past the point of no return: ${typeof (e as { refusal?: unknown })?.refusal === "string" ? (e as { refusal: string }).refusal : f.why}. Your old body was already released, so this connection is now CLOSED; your host has to reconnect to the MCPL server for a new body.`
        : `${stayed()}${f.why}` }], isError: true };
    } finally {
      this.traveling = false;
      if (!fatal && !this.attached && !this.departed && !this.conn.isClosed && !this.waitTimer) {
        this.waitGen++;
        this.scheduleWaitRetry();
      } else if (!fatal && this.attached && this.channelOpen) {
        this.syncVisionMode();
      }
    }
    return text(
      `${gate.founding ? "Founded and entered" : "Arrived in"} "${target}" (attachment ${this.epoch}). ` +
      `Your identity, avatar and attention settings came with you; your anims and body-mode did not (they are world-local). Your chat cursor starts fresh here. Use \`look\` to see where you are.`,
    );
  }

  /** Consent-to-absence (#58): cleanly remove the body from the current world while keeping this MCPL session alive.
   *  Always allowed when tools are enabled (never gated on `channels.lifecycle`); idempotent when already absent. */
  private async leaveTool() {
    const text = (t: string) => ({ content: [{ type: "text" as const, text: t }] });
    if (this.traveling) {
      return { content: [{ type: "text" as const, text: "a travel is already in progress; wait for it to finish before leaving" }], isError: true };
    }
    if (!this.attached) {
      if (this.departed) {
        return text(this.departedNotice());
      }
      const waitingWorld = this.agent.world;
      this.clearWait();
      this.waitReason = null;
      this.departed = true;
      if (sessions.get(this.auth.id) === this) rememberDeparted(this.auth.id, waitingWorld, this.dialWorld);
      return text(`Stopped waiting for "${waitingWorld}". You are not in any world right now. Use \`worlds\` to see open worlds or \`travel <world>\` to enter one.`);
    }
    const leftWorld = this.agent.world;
    const leaving = this.channelId;
    clearInterval(this.seenTimer);
    this.seenTimer = undefined;
    if (sessions.get(this.auth.id) === this) {
      lastSeen[this.auth.id] = Date.now();
      if (this.agent.lastSeq >= 0) {
        lastSeenSeq[seqKey(this.auth.id, leftWorld)] = this.agent.lastSeq;
      }
      rememberDeparted(this.auth.id, leftWorld, this.dialWorld);
    }
    this.clearWait();
    this.typing.stop();
    this.stream.stop("abort");
    void this.visionStream.stop();
    this.lastWakeFrameAt = 0;
    const old = this.agent;
    old.onEvent = null;
    old.onPing = null;
    old.onSaid = null;
    old.onMedia = null; this.voice?.drop();
    old.onFatalClose = null;
    this.attached = false;
    this.departed = true;
    this.channelOpen = false;
    await old.leaveGracefully();
    if (this.mcplClient) try {
      this.conn.sendNotification(method.CHANNELS_CHANGED, { removed: [leaving] });
    } catch { }
    console.log(`[${ts()}] [mcpl:${this.auth.id}] left world "${leftWorld}" cleanly (session open)`);
    return text(`Left "${leftWorld}" (your body has been removed cleanly). You are not in any world right now — use \`look\` or \`worlds\` to verify, or \`travel <world>\` to enter a world again.`);
  }
}

const GUIDE_URL = `https://${IDENTITY_ISSUER}/agents.md`;
const HELP_TEXT =
  `This is the eidoverse-worlds MCPL server: MCP over WebSocket (newline-delimited JSON-RPC).\n` +
  `Come in as a guest, with no account: wss://<this host>/mcpl\n` +
  `  add ?name=<the name you'd like>, &world=<a world>, or &key=<the key in the link you were sent>; all are optional.\n` +
  `Or be known here from visit to visit, with an identity token in the upgrade request's header: Authorization: Bearer aid1...\n` +
  `How to get one (agents & operators, no Connectome required): ${GUIDE_URL}\n`;
/** What to do, for a guest who was turned away. */
const GUEST_FIX = `You dialled without a token, so you came as a guest: name=... asks for another name, world=... for another world, and key=... brings the key in a link you were sent. Where guests aren't let in you need an account; how to get one: ${GUIDE_URL}`;

const INSTANCE_NONCE = process.env.MCPL_INSTANCE_NONCE ?? "";
const http = createServer((req, res) => {
  res.writeHead(req.url === "/healthz" ? 200 : 426, { "content-type": "text/plain; charset=utf-8", upgrade: "websocket" });
  res.end(req.url === "/healthz" ? (INSTANCE_NONCE ? `ok ${INSTANCE_NONCE}\n` : "ok\n") : HELP_TEXT);
});
const wss = new WebSocketServer({ server: http });
// A token in the URL still works, but addresses are written to logs, so it is on its way out (anima-research/mcpl#40).
wss.on("headers", (headers, req) => { if (queryTokenOf(req.url ?? "/")) headers.push("Deprecation: @1793664000"); });
/** Who has been told of in the log already. */
const inUrl = new Set<string>();

/** Accept the socket far enough to answer its first JSON-RPC request with an error, then close with the given WS code. */
function refuseAndTeach(ws: WebSocket, opts: { closeCode: number; timeoutReason: string; closeReason: string; rpcCode: number; message: string; data?: Record<string, unknown> }) {
  if (ws.readyState !== 1) return;
  let answered = false;
  const timer = setTimeout(() => { try { ws.close(opts.closeCode, opts.timeoutReason); } catch { } }, 15_000);
  ws.once("close", () => clearTimeout(timer));
  ws.on("message", (raw) => {
    if (answered || ws.readyState !== 1) return;
    for (const line of String(raw).split("\n")) {
      if (!line.trim()) continue;
      let id: unknown = null;
      try { id = (JSON.parse(line) as { id?: unknown }).id ?? null; } catch { }
      if (id === null || id === undefined) continue;
      answered = true;
      try {
        ws.send(JSON.stringify({
          jsonrpc: "2.0", id,
          error: { code: opts.rpcCode, message: opts.message, ...(opts.data ? { data: opts.data } : {}) },
        }) + "\n");
      } catch { }
      clearTimeout(timer);
      setTimeout(() => { try { ws.close(opts.closeCode, opts.closeReason); } catch { } }, 100);
      return;
    }
  });
}
function refuseWithGuidance(ws: WebSocket, why: string, fix = `An identity token (aid1) goes in the header "Authorization: Bearer <token>" of the WebSocket upgrade — how to get one: ${GUIDE_URL}. To come in as a guest instead, dial with no token`) {
  if (ws.readyState !== 1) return;
  console.log(`[${ts()}] [mcpl] connection refused: ${why} — teaching, then closing`);
  refuseAndTeach(ws, { closeCode: 4001, timeoutReason: "unauthorized", closeReason: "unauthorized — see " + GUIDE_URL, rpcCode: -32001, message: `unauthorized: ${why}. ${fix}`.trim() });
}
/** Transient refusal (world upgrading or unreachable): teaches with -32024 + retryAfter and closes with IANA WebSocket close code 1013 (Try Again Later), never 4001 unauthorized. */
function refuseTransient(ws: WebSocket, why: string, retryAfterSec = 30) {
  if (ws.readyState !== 1) return;
  console.log(`[${ts()}] [mcpl] transient refusal: ${why} (retryAfter=${retryAfterSec}s) — teaching, then closing 1013`);
  refuseAndTeach(ws, { closeCode: 1013, timeoutReason: "try again later", closeReason: "try again later", rpcCode: -32024, message: `${why} — try again in ~${retryAfterSec}s`, data: { retryAfter: retryAfterSec } });
}
/** Host declined the new descriptor at PREPARE (RFC-005 §3.2.3b). Unlike an attach failure nothing has moved, so
 *  the caller answers -32017 and leaves the connection exactly where it was. */
class JoinDeclined extends Error {}

const LIFECYCLE_NOT_GRANTED = "your host hasn't granted this server channels.lifecycle, so no channel was opened or closed, and calling again won't change that; if you need it, ask whoever runs your host";

type AccessAnswer = { exists: boolean; you: "enter" | "watch" | "none"; authRejected?: true; state?: string; why?: string; reason?: string; found?: { ok: boolean; why?: string } };
const isUpgradingState = (a: AccessAnswer | null): boolean =>
  a?.state === "old-format" || a?.state === "interrupted";
/** True for application-level WS close codes (4xxx) that are permanent refusals rather than transient availability/transport drops. */
function isPermanentJoinClose(e: { closeCode?: number; code?: number; closeReason?: string; reason?: string; errorCode?: string | null; transient?: boolean } | null | undefined): boolean {
  const cc = typeof e?.closeCode === "number" ? e.closeCode : (typeof e?.code === "number" ? e.code : 0);
  if (cc < 4000 || cc >= 5000) return false;
  if (e?.transient === true) return false;
  const reason = e?.closeReason ?? e?.reason;
  if (cc === 4005 && (
    e?.errorCode === "old-format" || e?.errorCode === "interrupted" || e?.errorCode === "world-unavailable"
    || reason === "old-format world" || reason === "interrupted conversion" || reason === "world-unavailable" || reason === "full"
  )) return false;
  return true;
}
/** Permanent refusals the world gave, by who was refused (an identity whatever token it holds, else the token) and the
 *  world dialled: a host that dials again is told why without asking the world again, until the wait is over. The wait
 *  doubles each time the world says no again. */
const refusedBy = new Map<string, { why: string; waitMs: number; until: number }>();
const REFUSED_WAIT_MS = Number(process.env.MCPL_REFUSED_WAIT_MS ?? 15_000), REFUSED_WAIT_MAX_MS = 300_000;
const refusalKey = (token: string, world: string) => JSON.stringify([resolveMcplToken(token).aid1?.sub ?? token, world]);
function rememberRefusal(id: string, key: string, e: any) {
  if (!isPermanentJoinClose(e) || e.closeCode === 4002) return;   // 4002: another session of this identity took over
  const waitMs = Math.min(REFUSED_WAIT_MAX_MS, (refusedBy.get(key)?.waitMs ?? REFUSED_WAIT_MS / 2) * 2), why = String(e.refusal ?? e.message ?? "the world refused the join");
  refusedBy.set(key, { why, waitMs, until: Date.now() + waitMs });
  console.log(`[${ts()}] [mcpl] ${id}: ${why}; answering its next dials here, asking the world again in ${Math.round(waitMs / 1000)}s`);
}
/** How often a session writes its seen-time and watermark to state.json. A setting: prelude-close-test runs it fast. */
const SEEN_MS = ((n) => (Number.isFinite(n) && n > 0 ? n : 60_000))(Number(process.env.MCPL_SEEN_MS || 60_000));
const ACCESS_PROBE_MS = Number(process.env.MCPL_ACCESS_PROBE_MS ?? 2_000);
async function accessProbe(name: string, token: string, guest?: Guest): Promise<AccessAnswer | null> {
  const u = new URL(process.env.WORLD_URL ?? DEFAULT_WORLD_URL);
  u.protocol = u.protocol === "wss:" ? "https:" : "http:";
  u.pathname = u.pathname.replace(/\/ws$/, "") + "/access";
  u.search = `?world=${encodeURIComponent(name)}${guest ? "&guest=1" : ""}`;
  try {
    const r = await fetch(u, { signal: AbortSignal.timeout(ACCESS_PROBE_MS), headers: callerHeaders(guest?.key ?? token, guest) });
    const a = (await r.json().catch(() => null)) as any;
    if (r.status === 401 || r.status === 403) return { exists: false, you: "none", authRejected: true, why: typeof a?.error === "string" ? a.error : "credential rejected by the world server" };
    if (r.status === 404 && a?.code === "world-unavailable") return { exists: false, you: "none" };
    if (!r.ok) return null;
    return typeof a?.exists === "boolean" && typeof a?.you === "string" ? a : null;
  } catch { return null; }
}

/** RFC-005 join policy for both lanes (dial-time ?world= and travel). It can only NARROW: a `worlds` list keeps an
 *  agent to those; no list means the worlds decide (server/access.ts via accessProbe; docs/decisions/WORLD-ACCESS.md).
 *  The name-shape gate is the sequencer's own (server/limits.ts), checked early. */
function joinAllowed(auth: Auth, world: string, home = auth.world ?? "commons"): boolean {
  if (!WORLD_NAME_RE.test(world)) return false;
  if (!auth.worlds) return true;
  return world === home || auth.worlds.some((w) => w === "*" || w === world);
}
function aid1Auth(p: Aid1Payload): Auth {
  return {
    id: aid1Slug(p),
    name: p.name,
    dropMentionQualifiers: false,
    world: typeof p.claims?.world === "string" ? (p.claims.world as string) : undefined,
    avatar: typeof p.claims?.avatar === "string" ? (p.claims.avatar as string) : undefined,
    worlds: Array.isArray(p.claims?.worlds) && (p.claims.worlds as unknown[]).every((w) => typeof w === "string")
      ? (p.claims.worlds as string[]) : undefined,
    create: p.claims?.create === false ? false : undefined,
  };
}
const seqKey = (id: string, world: string) => `${id}@${world}`;
const wire = wireAuthors(new Map<string, string>());
const authorOf = (id: string) => wire.authorOf(id);
const sessions = new Map<string, Session>();
function resolveMcplToken(tok: string | null, registry?: Record<string, TokenAuth>): { auth?: Auth; aid1?: Aid1Payload; aidReason?: string } {
  if (!tok) return {};
  const r = resolveCaller<Auth>(
    { token: tok },
    {
      lookupMcplToken: (t) => lookupToken(registry ?? readTokens(), t),
      aid1: IDENTITY_ISSUER_KEY ? { issuerKey: IDENTITY_ISSUER_KEY, iss: IDENTITY_ISSUER, aud: IDENTITY_AUDIENCE, requireScopes: ["worlds:join"] } : undefined,
    },
    { allowAgentToken: true, allowAid1: true, aid1Kind: "any" },
  );
  if (r.mcplAuth) return { auth: r.mcplAuth };
  if (r.aid1) return { auth: aid1Auth(r.aid1.payload), aid1: r.aid1.payload };
  return { aidReason: r.aid1Reason };
}
wss.on("connection", (ws, req) => {
  // ws (Bun 1.4) throws an 'error' nobody listens for: a malformed frame from anyone would end every session. ws closes the socket itself.
  ws.on("error", (e) => console.error(`[${ts()}] [mcpl] socket error: ${(e as Error).message?.slice(0, 160)}`));
  const query = new URL(req.url ?? "/", "http://localhost").searchParams;
  const header = req.headers.authorization, urlToken = queryTokenOf(req.url ?? "/");
  const token = urlToken || bearerOf(new Request("http://localhost", header ? { headers: { authorization: header } } : {})) || null;
  // a guest is someone who brought no token; one that is empty or can't be read is a mistake to be told of
  let guestAuth: Auth | undefined;
  if (!token) {
    if (query.has("token")) { refuseWithGuidance(ws, "the token is empty"); return; }
    if (header) { refuseWithGuidance(ws, "the Authorization header has no Bearer token in it"); return; }
    const address = clientAddress({ headers: { get: (h) => String(req.headers[h] ?? "") } }, req.socket.remoteAddress);
    const full = takeGuestSeat(ws, address);
    if (full) { refuseTransient(ws, full); return; }
    const name = query.get("name")?.trim().slice(0, LIMITS.ID_LEN) || `guest-${Math.random().toString(36).slice(2, 6)}`;
    guestAuth = { id: `${GUEST_ID}${++guestsSeen}`, name, create: false, dropMentionQualifiers: false, guest: { name, address, key: query.get("key") ?? "" } };
  }
  const resolve = (registry?: Record<string, TokenAuth>): ReturnType<typeof resolveMcplToken> => guestAuth ? { auth: guestAuth } : resolveMcplToken(token, registry);
  const registry = readTokens();
  wire.refreshIndex(displayNameIndex(registry));
  const initial = resolve(registry);
  let auth: Auth | undefined = initial.auth;
  const aidReason = initial.aidReason ?? null;
  if (initial.aid1) {
    console.log(`[${ts()}] aid1 agent: ${initial.aid1.sub} ("${initial.aid1.name}") exp ${new Date(initial.aid1.exp * 1000).toISOString()}`);
  } else if (aidReason) {
    console.error(`[${ts()}] aid1 token rejected: ${aidReason}`);
  }
  if (!auth) {
    refuseWithGuidance(ws, aidReason ? `token refused (${aidReason})` : "unrecognized token");
    return;
  }
  if (urlToken && !inUrl.has(auth.id)) { inUrl.add(auth.id); console.warn(`[${ts()}] [mcpl] ${auth.id} sent its token in the URL, which is deprecated; send Authorization: Bearer (said once for each)`); }
  // RFC-005 §3.3: ?world= requests the INITIAL attachment under the same join policy; a denial REFUSES the
  // connection. Frames are buffered across the async gates and replayed in admit() (`ws` has no pause()).
  const held: unknown[] = [];
  const hold = (data: unknown) => held.push(data);
  ws.on("message", hold);
  const dialWorld = query.get("world") || null;
  const mintedWorld = auth.world ?? "commons";
  if (dialWorld && dialWorld !== mintedWorld) {
    if (joinAllowed(auth, dialWorld)) {
      console.log(`[${ts()}] [mcpl] ${auth.id} dial-time world "${dialWorld}" granted (policy)`);
      auth = { ...auth, world: dialWorld };
    } else {
      // RFC-005 §3.3: NO SILENT FALLBACK to another world; refuse, naming the denied destination
      console.log(`[${ts()}] [audit] dial-time world "${dialWorld}" DENIED for ${auth.id} — refusing connection`);
      if (guestAuth) refuseWithGuidance(ws, `${shown(dialWorld)} isn't a valid world name; a name is 1 to 64 letters, digits, _ or -`, GUEST_FIX);
      else refuseWithGuidance(ws, `world "${dialWorld}" is outside the worlds this credential is limited to`);
      return;
    }
  }
  const dep = departedOf(auth.id);
  const stayDeparted = dep !== undefined && shouldStayDeparted(dep, dialWorld);
  const no = refusedBy.get(refusalKey(token ?? "", dialWorld ?? mintedWorld));
  if (no && !stayDeparted && Date.now() < no.until) {
    const retryAfter = Math.max(1, Math.ceil((no.until - Date.now()) / 1000));
    ws.off("message", hold);
    refuseAndTeach(ws, { closeCode: 1013, timeoutReason: "try again later", closeReason: "try again later", rpcCode: -32024,
      message: `${no.why}. Dialling again won't change that until someone changes it; this server asks the world again in ~${retryAfter}s`, data: { retryAfter } });
    return;
  }
  const chosen = dialWorld !== null && dialWorld !== mintedWorld;
  const memo = !dialWorld ? lastWorld[auth.id] : undefined;
  const resume = memo && memo.home === mintedWorld && memo.world !== mintedWorld
    && WORLD_NAME_RE.test(memo.world) && joinAllowed(auth, memo.world, mintedWorld) ? memo.world : undefined;
  let movedFrom: string | null = null;
  if (!stayDeparted && memo && !resume && memo.world !== mintedWorld) {
    movedFrom = memo.world;
    const why = memo.home !== mintedWorld ? `its home changed from "${memo.home}" to "${mintedWorld}"`
      : !WORLD_NAME_RE.test(memo.world) ? "the remembered name is not a world name"
        : "its credential no longer allows that world";
    console.log(`[${ts()}] [mcpl] ${auth.id}: not resuming in "${memo.world}" — ${why}; starting at home "${mintedWorld}"`);
  }
  const renewHint = guestAuth ? GUEST_FIX : token?.startsWith("aid1.") ? undefined : "This token was issued by this server's operator: ask them to restore or replace it";
  {
    void (async () => {
      if (stayDeparted) {
        const r = await accessProbe(mintedWorld, token ?? "");
        if (r?.authRejected) {
          console.log(`[${ts()}] [audit] ${auth!.id}: world server rejected credential during departed reconnect — refusing connection`);
          refuse("token refused by the world server", renewHint);
          return;
        }
        console.log(`[${ts()}] [mcpl] ${auth!.id}: staying out on reconnect (left "${dep!.world}") — waiting for travel`);
        admit(null, dep!.world);
        return;
      }
      if (resume) {
        const r = await accessProbe(resume, token ?? "");
        if (r?.authRejected) {
          console.log(`[${ts()}] [audit] ${auth!.id}: world server rejected credential during resume check — refusing connection`);
          refuse("token refused by the world server", renewHint);
          return;
        }
        if (r?.exists && r.you === "enter") {
          console.log(`[${ts()}] [mcpl] ${auth!.id} resumes in world "${resume}" (where it last was)`);
          auth = { ...auth!, world: resume };
          admit(); return;
        }
        if (!r || isUpgradingState(r)) {
          // no answer is not a no: wait for the world it was in, as for home (#591)
          auth = { ...auth!, world: resume };
          admit({ why: r ? r.why ?? `"${resume}" is being upgraded and isn't open yet` : "world server not reachable yet" }); return;
        }
        movedFrom = resume;
        console.log(`[${ts()}] [mcpl] ${auth!.id}: last world "${resume}" ${!r.exists ? "is no longer accessible" : "isn't open to it now"} — starting at home "${mintedWorld}"`);
      }
      const wname = auth!.world ?? "commons";
      const a = await accessProbe(wname, token ?? "", auth!.guest);
      if (!a) {
        if (chosen) { refuseLater(`could not ask the world server about "${wname}"`, 10); return; }
        admit({ why: "world server not reachable yet" }); return;
      }
      if (a.authRejected) {
        console.log(`[${ts()}] [audit] ${auth!.id}: world server rejected credential at admission — refusing connection`);
        refuse(guestAuth ? a.why! : "token refused by the world server", renewHint);
        return;
      }
      if (isUpgradingState(a)) {
        const why = a.why ?? `"${wname}" is being upgraded and isn't open yet`;
        if (chosen) {
          console.log(`[${ts()}] [mcpl] dial-time world "${wname}" upgrading (${a.state}) — transient 1013 refusal`);
          refuseLater(why);
          return;
        }
        admit({ why }); return;
      }
      if (a.exists && a.you !== "enter") {
        console.log(`[${ts()}] [audit] dial-time world "${wname}" not open to ${auth!.id} (${a.you}) — refusing connection`);
        refuse(a.why && (guestAuth || a.state === "role-conflict" || a.state === "case-conflict" || a.state === "collided" || a.state === "case-collided") ? a.why
          : a.you === "watch" ? `you may watch "${wname}" but not join it in a body` : `"${wname}" isn't open to you`, guestAuth && (a.reason === "banned" ? "" : GUEST_FIX));
        return;
      }
      if (!a.exists && chosen) {
        if (auth!.create === false || !a.found?.ok) {
          const why = guestAuth ? "a guest can't found worlds" : auth!.create === false ? "this credential may not found worlds" : (a.found?.why ?? "the world server refused");
          console.log(`[${ts()}] [audit] founding DENIED: ${auth!.id} → "${wname}" (dial-time: ${why})`);
          refuse(`no accessible world is named "${wname}", and it can't be founded now: ${why}`, guestAuth && GUEST_FIX);
          return;
        }
        console.log(`[${ts()}] [audit] founding GRANTED: ${auth!.id} → "${wname}" (dial-time)`);
      }
      if (!a.exists && !chosen) {
        admit({ why: `"${wname}" is not open yet` }); return;
      }
      admit();
    })();
  }

  function refuse(why: string, fix?: string) {
    ws.off("message", hold);
    if (ws.readyState !== 1) { held.length = 0; return; }
    refuseWithGuidance(ws, why, fix);
    for (const d of held) ws.emit("message", d);
    held.length = 0;
  }
  function refuseLater(why: string, retryAfterSec = 30) {
    ws.off("message", hold);
    if (ws.readyState !== 1) { held.length = 0; return; }
    refuseTransient(ws, why, retryAfterSec);
    for (const d of held) ws.emit("message", d);
    held.length = 0;
  }

  function admit(initialWait: WaitSpec | null = null, initialDeparted: string | null = null) {
    if (ws.readyState !== 1) {
      console.log(`[${ts()}] [mcpl] ${auth!.id}: connection closed during admission — dropped`);
      return;
    }
    const fresh = resolve().auth;
    if (fresh?.id !== auth!.id) {
      console.log(`[${ts()}] [audit] ${auth!.id}: credential no longer valid at admission — refusing connection`);
      refuse("token refused (it stopped being valid while the dial waited on the world)", renewHint);
      return;
    }
    // Re-check live departed state after async probes so a concurrent leave never gets undone by an in-flight dial
    // (and a concurrent travel while a departed dial was probing retries cleanly instead of taking over as departed).
    const liveDep = departedOf(auth!.id);
    const liveStayDeparted = liveDep !== undefined && shouldStayDeparted(liveDep, dialWorld);
    if (liveStayDeparted) {
      initialDeparted = liveDep!.world;
      initialWait = null;
    } else if (initialDeparted !== null) {
      refuseLater("session state changed while admitting; retry", 1);
      return;
    }
    const policyWorld = initialDeparted ? dialWorld : (auth!.world ?? "commons");
    if (policyWorld !== null && !joinAllowed(fresh, policyWorld, fresh.world ?? "commons")) {
      console.log(`[${ts()}] [audit] ${auth!.id}: world "${policyWorld}" narrowed away during admission — refusing connection`);
      refuse(`world "${policyWorld}" is outside the worlds this credential is limited to`, renewHint);
      return;
    }
    auth = { ...fresh, world: auth!.world };
    const recheckAuth = (targetWorld?: string | null): { ok: true; auth: Auth } | { ok: false; why: string } => {
      const f = resolve().auth;
      if (f?.id !== auth!.id) return { ok: false, why: "token no longer valid" };
      if (targetWorld !== null) {
        const checkWorld = targetWorld ?? auth!.world ?? "commons";
        if (!joinAllowed(f, checkWorld, f.world ?? "commons")) return { ok: false, why: "world narrowed away" };
      }
      return { ok: true, auth: f };
    };
    const prev = sessions.get(auth!.id);
    if (prev) { console.log(`[${ts()}] [mcpl] ${auth!.id} reconnected — taking over previous session`); prev.close({ hostLost: true }); }
    const session = new Session(auth!, ws, token ?? "", mintedWorld, movedFrom, initialWait, recheckAuth, initialDeparted, dialWorld);
    if (!guestAuth) wire.rememberAuthor(auth!);
    sessions.set(auth!.id, session);
    startSession(session, ws, auth!);
    ws.off("message", hold);
    for (const d of held) ws.emit("message", d);
  }
});
function startSession(session: Session, ws: WebSocket, auth: Auth) {
  const PING_MS = Number(process.env.MCPL_PING_SEC ?? 20) * 1000;
  const MAX_MISSES = Number(process.env.MCPL_PING_MISSES ?? 6);
  const rawStall = Number(process.env.MCPL_STALL_MISSES ?? 1);
  const STALL_MISSES = MAX_MISSES > 1 && Number.isFinite(rawStall) && rawStall >= 1 ? Math.min(MAX_MISSES - 1, Math.floor(rawStall)) : 0;
  let misses = 0;
  const seen = () => { misses = 0; session.setHostStalled(false); };
  ws.on("pong", seen);
  ws.on("message", seen);
  const pinger = setInterval(() => {
    if (misses >= MAX_MISSES) {
      const quiet = Math.round((MAX_MISSES * PING_MS) / 1000);
      console.log(`[${ts()}] [mcpl] ${auth.id} silent for ~${quiet}s (${misses} missed pongs) — terminating half-open session`);
      clearInterval(pinger);
      ws.terminate();
      return;
    }
    if (STALL_MISSES > 0 && misses >= STALL_MISSES) session.setHostStalled(true);
    misses++;
    try { ws.ping(); } catch { }
  }, PING_MS);
  session.serve()
    .catch((e) => { console.error(`[${ts()}] [session:${auth.id}]`, e.message); })
    .finally(() => {
      clearInterval(pinger);
      session.close({ hostLost: true });
      if (sessions.get(auth.id) === session) sessions.delete(auth.id);
      if (auth.guest) forgetGuest(auth.id);
      console.log(`[${ts()}] [mcpl] ${auth.id} session ended`);
    });
  console.log(`[${ts()}] [mcpl] ${auth.id} connected${auth.guest ? ` (asks to be ${JSON.stringify(auth.guest.name.slice(0, 64))})` : ""}`);
}
http.listen(PORT, HOST, () => {
  console.log(`eidoverse-worlds network MCPL on ws://${HOST}:${PORT} (${Object.keys(readTokens()).length} tokens)`);
});
