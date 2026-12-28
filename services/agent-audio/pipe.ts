/**
 * Source-agnostic, harness-agnostic agent audio pipe on the human WebRTC SFU lane.
 *
 * Single attachment path: joins the world server as a cryptographically bound
 * `surface: "voice"` auxiliary leg (attached to the agent's live embodied primary),
 * negotiates directly with the world's in-process SFU, and exposes:
 *   - Loopback WebSocket (`--listen`, bound strictly to 127.0.0.1; refuses any HTTP
 *     request or WS upgrade carrying an `Origin` header to block browser CSRF):
 *       - Binary frames: raw PCM16LE at `inRate` Hz (ffmpeg resamples to 48 kHz mono -> Opus)
 *         or raw 20 ms Opus payloads (`inFormat: "opus"`).
 *       - JSON control: `{type:"clear"}` (alias `hush`), `{type:"hear", recv:true|false}`,
 *         `{type:"status"}`, `{type:"attest-mode", auto:true|false}`, `{type:"attest-after", seq, text}`.
 *       - Outbound JSON events: `{type:"say", seq, text, by}` (own world says for external TTS
 *         adapters), `{type:"heard", speaker, format, rate, pcm|opus}` (opt-in `--hear`),
 *         `{type:"aired", seq}`, `{type:"ended", seq, aired}` (that say is over, heard or not), `{type:"status", ...}`.
 *   - Optional stdin PCM16LE stream (`--stdio-in`).
 *   - Own-say `attest {seq, digest, gen}` sent ONLY after `RtpPacer.mark()` confirms the
 *     utterance's packets actually aired, and cancelled unconditionally by `clear()`.
 */
import type { RtpPacket } from "werift";
import { helloOf } from "../../shared/protocol/hello.js";
import { sha256 } from "../../shared/protocol/hash.js";
import { CUE_REPEAT_MS } from "../../shared/presence-wire.js";
import { FfmpegOpusDecoder, FfmpegOpusEncoder, OpusPacketizer, type OpusEncoder } from "./codec.ts";
import { OPUS_FRAME_SAMPLES, RtpPacer } from "./pacer.ts";
import { SfuPeer, type SfuCredential } from "./sfu-peer.ts";

export type InFormat = "pcm" | "opus";
export type OutFormat = "pcm" | "opus";

export interface AgentAudioConfig {
  worldUrl: string;
  world: string;
  id?: string;
  agentToken?: string;
  token?: string;
  listenPort?: number;
  stdioIn?: boolean;
  inRate?: number;
  inChannels?: number;
  inFormat?: InFormat;
  hear?: boolean;
  outRate?: number;
  outFormat?: OutFormat;
  ffmpegBin?: string;
  bitrateKbps?: number;
  /** How long (ms) to keep retrying transient primary-absent closes (4008 / transient 4007) after once connected. Default: 120_000 (2 min). */
  primaryWaitMs?: number;
  now?: () => number;
  schedule?: (fn: () => void, ms: number) => ReturnType<typeof setTimeout>;
  WebSocketImpl?: typeof WebSocket;
  createEncoder?: (onRtp: (rtp: RtpPacket) => void) => OpusEncoder;
  onWorldClose?: (code: number, reason: string) => void;
  log?: (msg: string) => void;
}

export const EXIT_OK = 0;
export const EXIT_USAGE = 2;
export const EXIT_PREFLIGHT = 3;
export const EXIT_AUTH = 4;
export const EXIT_PRIMARY = 5;
export const EXIT_SFU = 6;
export const DEFAULT_PRIMARY_WAIT_MS = 120_000;

const SPEAKER_IDLE_MS = 15_000;
const DECODER_RESTART_COOLDOWN_MS = 2_000;
const STDIN_CHUNK_MS = 20;

const PERMANENT_PRIMARY_REASONS = /primary left|primary traveled|moderation|aux cap/i;

/** True when a loopback HTTP request or WS upgrade carries an Origin header (browser CSRF). */
export function hasCrossOriginHeader(req: Request): boolean {
  const origin = req.headers.get("origin");
  return origin !== null && origin.trim().length > 0;
}

export class AgentAudioPipe {
  readonly cfg: Required<Pick<AgentAudioConfig, "inRate" | "inChannels" | "inFormat" | "outRate" | "outFormat" | "bitrateKbps">> & AgentAudioConfig;
  private readonly log: (msg: string) => void;
  private readonly WsImpl: typeof WebSocket;
  private readonly now: () => number;
  private readonly schedule: (fn: () => void, ms: number) => ReturnType<typeof setTimeout>;
  private readonly primaryWaitMs: number;

  private worldWs: WebSocket | null = null;
  private sfu: SfuPeer;
  private pacer: RtpPacer;
  private encoder: OpusEncoder | null = null;
  private packetizer = new OpusPacketizer();
  private decoders = new Map<string, { dec: FfmpegOpusDecoder; lastAt: number }>();
  private decoderLastStart = new Map<string, number>();
  private decReaper: ReturnType<typeof setInterval> | null = null;
  private httpServer: ReturnType<typeof Bun.serve> | null = null;
  private wsClients = new Set<Bun.ServerWebSocket<unknown>>();

  private myId = "";
  private myActor: string | null = null;
  private myGen: number | null = null;
  private names: Record<string, string> = {};
  private joined = false;
  private everJoined = false;
  private primaryWaitSince: number | null = null;
  private headSeq = -1;
  private muted = false;
  private hearEnabled: boolean;
  private closed = false;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private backoffMs = 1000;

  private clearGen = 0;
  private encoderGen = 0;
  private activeEncode = false;
  private streamingPending = false;
  private pendingEncodes = 0;
  private autoAttest = true;
  private pendingSay: { seq: number; text: string } | null = null;
  private pendingAttestCount = 0;
  private attestedSeqs = new Set<number>();
  /** Says whose audio was handed in and hasn't ended yet. */
  private sounding = new Set<number>();
  private fatalExitCode: number | null = null;
  private fatalReason: string | null = null;
  private exitWaiters: Array<(r: { code: number; reason: string }) => void> = [];
  private readyWaiters: Array<(err?: Error) => void> = [];
  private encodeChain: Promise<void> = Promise.resolve();

  constructor(cfg: AgentAudioConfig) {
    this.cfg = {
      ...cfg,
      inRate: cfg.inRate ?? 48000,
      inChannels: cfg.inChannels ?? 1,
      inFormat: cfg.inFormat ?? "pcm",
      outRate: cfg.outRate ?? 16000,
      outFormat: cfg.outFormat ?? "pcm",
      bitrateKbps: cfg.bitrateKbps ?? 48,
    };
    this.hearEnabled = cfg.hear === true;
    this.log = cfg.log ?? ((m) => console.log(`[agent-audio] ${m}`));
    this.WsImpl = cfg.WebSocketImpl ?? WebSocket;
    this.now = cfg.now ?? (() => Date.now());
    this.schedule = cfg.schedule ?? ((fn, ms) => setTimeout(fn, ms));
    this.primaryWaitMs = cfg.primaryWaitMs ?? DEFAULT_PRIMARY_WAIT_MS;

    this.sfu = new SfuPeer({
      send: (msg) => this.sendWorld(msg),
      onRemoteRtp: (speaker, rtp) => this.handleInboundRtp(speaker, rtp),
      onStateChange: ({ iceState, connectionState }) => {
        this.log(`sfu ice=${iceState} conn=${connectionState}`);
        if (connectionState === "connected") {
          this.sendConsent(this.hearEnabled);
          this.resolveReady();
          this.broadcastStatus();
        }
      },
      onIceStall: (detail) => this.log(`sfu stall: ${detail}`),
      log: (m) => this.log(m),
    });

    this.pacer = new RtpPacer(
      (rtp) => this.sfu.writeRtp(rtp),
      {
        onActiveChange: (speaking) => this.cueSpeaking(speaking),
      },
    );
  }

  private cueGen = 0;
  /** The mic cue stands for CUE_MS with whoever gets it, so it's sent again while the voice goes on, as a browser does. */
  private cueSpeaking(speaking: boolean): void {
    const gen = ++this.cueGen, send = () => {
      if (gen !== this.cueGen || this.closed) return;
      this.sendWorld({ type: "typing", to: null, state: speaking ? "mic" : "off" });
      if (speaking) this.schedule(send, CUE_REPEAT_MS);
    };
    send();
  }

  /** Start loopback WS server (if configured), world connection, and optional stdin stream. */
  async start(): Promise<void> {
    if (this.cfg.listenPort != null) this.startLoopbackServer(this.cfg.listenPort);
    this.decReaper = setInterval(() => this.reapIdleDecoders(), 5000);
    if (typeof (this.decReaper as { unref?: () => void }).unref === "function") (this.decReaper as { unref: () => void }).unref();
    this.connectWorld();
    if (this.cfg.stdioIn) void this.pumpStdin();
  }

  /** Wait until SFU ICE+DTLS is connected (or fatal close / timeout). */
  waitReady(timeoutMs = 12_000): Promise<void> {
    if (this.sfu.isConnected()) return Promise.resolve();
    if (this.fatalReason) return Promise.reject(new Error(this.fatalReason));
    if (this.closed) return Promise.reject(new Error("pipe closed"));
    return new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        const i = this.readyWaiters.indexOf(fn);
        if (i >= 0) this.readyWaiters.splice(i, 1);
        reject(new Error(`timed out waiting for SFU connection (${timeoutMs} ms)`));
      }, timeoutMs);
      const fn = (err?: Error) => {
        clearTimeout(timer);
        if (err) reject(err); else resolve();
      };
      this.readyWaiters.push(fn);
    });
  }

  /** Resolves when the pipe hits a non-retryable exit condition (4002 takeover, 4004 auth, 4007/4008/4009 primary). */
  waitExit(): Promise<{ code: number; reason: string }> {
    if (this.fatalExitCode != null) return Promise.resolve({ code: this.fatalExitCode, reason: this.fatalReason ?? "" });
    return new Promise((resolve) => this.exitWaiters.push(resolve));
  }

  private resolveReady(err?: Error): void {
    for (const fn of this.readyWaiters.splice(0)) fn(err);
  }

  private failFatal(code: number, reason: string): void {
    if (this.fatalExitCode != null) return;
    this.fatalExitCode = code;
    this.fatalReason = reason;
    this.log(`fatal (exit ${code}): ${reason}`);
    this.resolveReady(new Error(reason));
    for (const fn of this.exitWaiters.splice(0)) fn({ code, reason });
    this.close();
  }

  // ---- World WebSocket (bound surface: "voice" aux leg) ----

  private connectWorld(): void {
    if (this.closed) return;
    const url = new URL(this.cfg.worldUrl);
    if (this.cfg.token) url.searchParams.set("token", this.cfg.token);
    this.log(`connecting to ${url.origin}${url.pathname} (world=${this.cfg.world})`);
    const ws = new this.WsImpl(url.toString());
    this.worldWs = ws;

    ws.onopen = () => {
      if (this.worldWs !== ws) return;
      const join: Record<string, unknown> = {
        type: "join",
        hello: helloOf(),
        world: this.cfg.world,
        surface: "voice",
        replica: true,
      };
      if (this.cfg.id) join.id = this.cfg.id;
      if (this.cfg.agentToken) join.agentToken = this.cfg.agentToken;
      ws.send(JSON.stringify(join));
    };

    ws.onmessage = (ev) => {
      if (this.worldWs !== ws) return;
      let msg: Record<string, unknown>;
      try { msg = JSON.parse(String(ev.data)); } catch { return; }
      this.handleWorldMessage(msg);
    };

    ws.onclose = (ev) => {
      if (this.worldWs !== ws) return;
      this.worldWs = null;
      this.joined = false;
      const code = ev.code;
      const reason = ev.reason || "";
      if (!this.closed) {
        this.clear();
        this.sfu.disconnect();
        this.broadcastStatus();
        this.cfg.onWorldClose?.(code, reason);
      }
      if (code === 4002) return this.failFatal(EXIT_OK, `superseded by another voice leg (4002${reason ? `: ${reason}` : ""})`);
      if (code === 4004) return this.failFatal(EXIT_AUTH, `world auth refused (4004${reason ? `: ${reason}` : ""})`);
      if (code === 4009) return this.failFatal(EXIT_PRIMARY, `voice leg closed (4009${reason ? `: ${reason}` : ""})`);
      if (code === 4007 || code === 4008) {
        const permanent = PERMANENT_PRIMARY_REASONS.test(reason) || !this.everJoined || this.primaryWaitMs <= 0;
        if (permanent) {
          return this.failFatal(EXIT_PRIMARY, `voice leg closed (${code}${reason ? `: ${reason}` : ""})`);
        }
        const t = this.now();
        this.primaryWaitSince ??= t;
        const remaining = this.primaryWaitMs - (t - this.primaryWaitSince);
        if (remaining <= 0) {
          return this.failFatal(EXIT_PRIMARY, `primary did not return within ${this.primaryWaitMs} ms (${code}${reason ? `: ${reason}` : ""})`);
        }
        if (!this.closed) {
          const wait = Math.min(this.backoffMs, remaining);
          this.backoffMs = Math.min(this.backoffMs * 2, 15_000);
          this.log(`primary not back yet (${code} ${reason}); retrying in ${wait} ms (${Math.ceil(remaining / 1000)}s left)`);
          this.reconnectTimer = this.schedule(() => this.connectWorld(), wait);
        }
        return;
      }
      if (!this.closed) {
        const wait = this.backoffMs;
        this.backoffMs = Math.min(this.backoffMs * 2, 15_000);
        this.log(`world ws closed (${code} ${reason}); reconnecting in ${wait} ms`);
        this.reconnectTimer = this.schedule(() => this.connectWorld(), wait);
      }
    };

    ws.onerror = () => {};
  }

  private sendWorld(msg: Record<string, unknown>): void {
    if (this.worldWs && this.worldWs.readyState === WebSocket.OPEN) {
      try { this.worldWs.send(JSON.stringify(msg)); } catch {}
    }
  }

  private handleWorldMessage(msg: Record<string, unknown>): void {
    switch (msg.type) {
      case "snapshot": {
        this.joined = true;
        this.everJoined = true;
        this.primaryWaitSince = null;
        this.backoffMs = 1000;
        this.myId = String(msg.you ?? this.cfg.id ?? "");
        this.myActor = typeof msg.actor === "string" ? msg.actor : null;
        this.myGen = typeof msg.gen === "number" ? msg.gen : null;
        if (msg.names && typeof msg.names === "object") Object.assign(this.names, msg.names as Record<string, string>);
        this.headSeq = Number.isInteger(msg.seq) ? Number(msg.seq) : -1;
        const mutedChannels = (msg.yourRights as { muted?: { channels?: string[] } } | undefined)?.muted?.channels;
        this.muted = Array.isArray(mutedChannels) && mutedChannels.includes("voice");
        this.log(`joined world=${this.cfg.world} as ${this.myId} (gen=${this.myGen})`);
        this.sendWorld({ type: "relay-cred", publish: true, subscribe: true });
        if (this.hearEnabled) this.sendConsent(true);
        this.broadcastStatus();
        break;
      }
      case "relay-cred": {
        this.sfu.connect(msg as unknown as SfuCredential);
        if (this.hearEnabled) this.sendConsent(true);
        break;
      }
      case "sfu-offer": {
        if (typeof msg.sdp === "string") void this.sfu.onOffer(msg.sdp);
        break;
      }
      case "sfu-ice": {
        this.sfu.onIce(msg.candidate);
        break;
      }
      case "sfu-route": {
        if (typeof msg.speaker === "string") this.sfu.noteRoute(msg.speaker);
        break;
      }
      case "surface-transition": {
        const ownLeg = !!this.myId && msg.id === this.myId;
        if (ownLeg && msg.surface === "voice-relay" && msg.gen == null
            && (msg.retired == null || msg.retired === this.sfu.mediaGen())) {
          this.log("sfu leg retired by server; stopping local SFU peer");
          this.clear();
          this.sfu.disconnect();
        } else if (!ownLeg && this.hearEnabled && (msg.surface === "voice" || msg.surface === "voice-relay")
            && msg.gen != null && this.sfu.isConnected()) {
          this.sendWorld({ type: "sfu-want-negotiate" });
        }
        break;
      }
      case "log": {
        if (msg.names && typeof msg.names === "object") Object.assign(this.names, msg.names as Record<string, string>);
        const entries = Array.isArray(msg.entries) ? msg.entries : [];
        const from = Number(msg.from ?? 0);
        for (let i = 0; i < entries.length; i++) {
          const e = entries[i] as Record<string, unknown> | undefined;
          if (!e) continue;
          const rawSeq = Number.isInteger(e.seq) ? Number(e.seq) : (from + i);
          if (rawSeq <= this.headSeq) continue;
          this.headSeq = rawSeq;
          const verb = e.verb ?? e.kind;
          if (verb !== "say") continue;
          const rawActor = String(e.actor ?? "");
          const actorName = this.names[rawActor] ?? rawActor;
          const isMine = (this.myActor != null && rawActor === this.myActor) || (!!this.myId && actorName === this.myId);
          if (!isMine) continue;
          const text = String((e.args as { text?: unknown } | undefined)?.text ?? (e.body as { text?: unknown } | undefined)?.text ?? "");
          if (!text) continue;
          const seq = rawSeq;
          if (this.autoAttest) this.pendingSay = { seq, text };
          this.broadcastWs({ type: "say", seq, text, by: this.myId });
        }
        break;
      }
      case "voice-moderated": {
        if (this.myId && msg.id === this.myId) {
          this.muted = msg.muted === true;
          this.log(`voice-moderated: muted=${this.muted}`);
          if (this.muted) this.clear();
          this.broadcastStatus();
        }
        break;
      }
      case "error": {
        this.log(`world error: ${String(msg.error ?? "")}`);
        break;
      }
    }
  }

  private sendConsent(recv: boolean): void {
    if (this.joined) this.sendWorld({ type: "voice-consent", recv });
  }

  // ---- Outbound audio ingestion & barge-in ----

  private ensureEncoder(): OpusEncoder {
    if (!this.encoder) {
      this.encoderGen = this.clearGen;
      let enc!: OpusEncoder;
      const onRtp = (rtp: RtpPacket) => {
        if (this.closed || this.encoder !== enc || this.encoderGen !== this.clearGen) return;
        this.pacer.enqueue(rtp);
      };
      enc = this.cfg.createEncoder
        ? this.cfg.createEncoder(onRtp)
        : new FfmpegOpusEncoder(onRtp, {
            ffmpegBin: this.cfg.ffmpegBin,
            inRate: this.cfg.inRate,
            inChannels: this.cfg.inChannels,
            bitrateKbps: this.cfg.bitrateKbps,
            onError: (m) => this.log(`enc: ${m}`),
          });
      this.encoder = enc;
    }
    return this.encoder;
  }

  /** Feed raw PCM16LE (at `cfg.inRate`/`cfg.inChannels`) into the encoder -> pacer -> SFU. */
  feedPcm(pcm: Uint8Array, sayRef?: { seq: number; text: string } | null, opts?: { drain?: boolean }): Promise<void> {
    if (!pcm.byteLength || this.closed) return Promise.resolve();
    const myClearGen = this.clearGen;
    const boundSay = sayRef !== undefined ? sayRef : this.consumePendingSay();
    const bytesPerFrame = Math.max(2, Math.round((this.cfg.inRate * this.cfg.inChannels * 2) / 50));
    if (boundSay) this.sounding.add(boundSay.seq);
    const expectedFrames = opts?.drain === false ? 0 : Math.max(1, Math.floor(pcm.byteLength / bytesPerFrame));
    this.pendingEncodes++;
    const run = this.encodeChain.then(async () => {
      try {
        if (this.closed || this.clearGen !== myClearGen) return;
        const enc = this.ensureEncoder();
        if (expectedFrames === 0) {
          this.streamingPending = true;
          try {
            await enc.encodeAndDrain(pcm, 0);
          } catch (e) {
            if (this.closed || this.clearGen !== myClearGen) return;
            throw e;
          }
          return;
        }
        this.activeEncode = true;
        try {
          await enc.encodeAndDrain(pcm, expectedFrames, Math.max(2000, expectedFrames * 30));
        } catch (e) {
          if (this.closed || this.clearGen !== myClearGen) return;
          throw e;
        } finally {
          this.activeEncode = false;
        }
        if (this.closed || this.clearGen !== myClearGen) return;
        this.streamingPending = false;
        if (boundSay) this.scheduleAttest(boundSay, myClearGen);
      } catch (e) {
        if (boundSay) this.sayEnded(boundSay.seq, false);
        throw e;
      } finally {
        this.pendingEncodes = Math.max(0, this.pendingEncodes - 1);
      }
    });
    this.encodeChain = run.catch((e) => this.log(`feedPcm error: ${(e as Error).message}`));
    return run;
  }

  /** Attest `say` once all audio already queued (in encodeChain + pacer) has finished airing. */
  attestAfter(say: { seq: number; text: string }): void {
    if (this.closed) return;
    this.sounding.add(say.seq);
    const myClearGen = this.clearGen;
    if (this.pendingEncodes === 0) {
      this.scheduleAttest(say, myClearGen);
      return;
    }
    const run = this.encodeChain.then(() => {
      if (this.closed || this.clearGen !== myClearGen) return;
      this.scheduleAttest(say, myClearGen);
    });
    this.encodeChain = run.catch((e) => this.log(`attestAfter error: ${(e as Error).message}`));
  }

  /** Feed one raw 20 ms Opus payload directly into the pacer (zero ffmpeg). */
  feedOpus(opusFrame: Uint8Array, sayRef?: { seq: number; text: string } | null): void {
    if (!opusFrame.byteLength || this.closed) return;
    const myClearGen = this.clearGen;
    const boundSay = sayRef !== undefined ? sayRef : this.consumePendingSay();
    this.pacer.enqueue(this.packetizer.wrap(opusFrame, OPUS_FRAME_SAMPLES));
    if (boundSay) { this.sounding.add(boundSay.seq); this.scheduleAttest(boundSay, myClearGen); }
  }

  private consumePendingSay(): { seq: number; text: string } | null {
    const s = this.pendingSay;
    this.pendingSay = null;
    return s;
  }

  private scheduleAttest(say: { seq: number; text: string }, myClearGen: number): void {
    if (this.attestedSeqs.has(say.seq)) return this.sayEnded(say.seq, true);
    this.pendingAttestCount++;
    this.pacer.mark((allDelivered) => {
      this.pendingAttestCount = Math.max(0, this.pendingAttestCount - 1);
      if (!allDelivered || this.closed || this.clearGen !== myClearGen) return this.sayEnded(say.seq, false);
      if (this.myGen == null || this.attestedSeqs.has(say.seq)) return this.sayEnded(say.seq, true);
      this.attestedSeqs.add(say.seq);
      this.sendWorld({ type: "attest", seq: say.seq, digest: sha256(say.text), gen: this.myGen });
      this.broadcastWs({ type: "aired", seq: say.seq });
      this.sayEnded(say.seq, true);
    });
  }
  /** Once for every say whose audio was handed in: played out, cleared or failed. */
  private sayEnded(seq: number, aired: boolean): void {
    if (this.sounding.delete(seq)) this.broadcastWs({ type: "ended", seq, aired });
  }

  /** Immediate barge-in flush: drops every queued packet, retires any in-flight encoder so stale frames cannot
   *  refill the pacer (keeping an idle warm encoder alive), cancels all pending marks, and ensures no cleared
   *  utterance attests. */
  clear(): number {
    const inFlight = this.activeEncode || this.streamingPending;
    this.clearGen++;
    this.activeEncode = false;
    this.streamingPending = false;
    this.pendingSay = null;
    if (inFlight) {
      const oldEnc = this.encoder;
      this.encoder = null;
      try { oldEnc?.close(); } catch {}
    } else {
      this.encoderGen = this.clearGen;
    }
    const dropped = this.pacer.clear();
    this.pendingAttestCount = 0;
    for (const seq of [...this.sounding]) this.sayEnded(seq, false);
    return dropped;
  }

  // ---- Inbound audio (opt-in --hear) ----

  setHear(recv: boolean): void {
    this.hearEnabled = recv;
    this.sendConsent(recv);
    if (!recv) {
      for (const { dec } of this.decoders.values()) dec.close();
      this.decoders.clear();
      this.decoderLastStart.clear();
    }
    this.broadcastStatus();
  }

  private handleInboundRtp(speaker: string, rtp: RtpPacket): void {
    if (!this.hearEnabled || this.closed || !this.wsClients.size) return;
    if (this.cfg.outFormat === "opus") {
      this.broadcastWs({ type: "heard", speaker, format: "opus", rate: 48000, opus: rtp.payload.toString("base64") });
      return;
    }
    let entry = this.decoders.get(speaker);
    if (entry && !entry.dec.isAlive()) {
      entry.dec.close();
      this.decoders.delete(speaker);
      entry = undefined;
    }
    if (!entry) {
      const now = Date.now();
      if (now - (this.decoderLastStart.get(speaker) ?? 0) < DECODER_RESTART_COOLDOWN_MS) return;
      this.decoderLastStart.set(speaker, now);
      const dec = new FfmpegOpusDecoder(
        this.cfg.outRate,
        (pcm) => this.broadcastWs({ type: "heard", speaker, format: "pcm", rate: this.cfg.outRate, pcm: Buffer.from(pcm).toString("base64") }),
        {
          ffmpegBin: this.cfg.ffmpegBin,
          onError: (m) => this.log(`dec(${speaker}): ${m}`),
          onExit: () => { if (this.decoders.get(speaker)?.dec === dec) this.decoders.delete(speaker); },
        },
      );
      entry = { dec, lastAt: now };
      this.decoders.set(speaker, entry);
    }
    entry.lastAt = Date.now();
    entry.dec.feedRtp(rtp);
  }

  private reapIdleDecoders(): void {
    const now = Date.now();
    for (const [id, entry] of this.decoders) {
      if (now - entry.lastAt > SPEAKER_IDLE_MS) {
        entry.dec.close();
        this.decoders.delete(id);
      }
    }
    for (const [id, startedAt] of this.decoderLastStart) {
      if (!this.decoders.has(id) && now - startedAt > SPEAKER_IDLE_MS) this.decoderLastStart.delete(id);
    }
  }

  // ---- Loopback WS + /status server (strictly 127.0.0.1, Origin CSRF refused) ----

  private startLoopbackServer(port: number): void {
    this.httpServer = Bun.serve({
      hostname: "127.0.0.1",
      port,
      fetch: (req, srv) => {
        if (hasCrossOriginHeader(req)) {
          return new Response("cross-origin loopback access refused", { status: 403 });
        }
        const path = new URL(req.url).pathname;
        if (path === "/status") {
          return new Response(JSON.stringify(this.status()), {
            headers: { "content-type": "application/json" },
          });
        }
        if (srv.upgrade(req)) return undefined;
        return new Response("agent-audio loopback WebSocket\n", { status: 200 });
      },
      websocket: {
        open: (ws) => {
          this.wsClients.add(ws);
          ws.send(JSON.stringify({ type: "status", ...this.status() }));
        },
        close: (ws) => {
          this.wsClients.delete(ws);
          if (this.wsClients.size === 0) this.autoAttest = true;
        },
        message: (ws, raw) => {
          if (typeof raw !== "string") {
            const bytes = raw instanceof Uint8Array ? raw : new Uint8Array(raw);
            if (this.cfg.inFormat === "opus") this.feedOpus(bytes);
            else void this.feedPcm(bytes);
            return;
          }
          let cmd: Record<string, unknown>;
          try { cmd = JSON.parse(raw); } catch { return; }
          if (cmd.type === "clear" || cmd.type === "hush") {
            const dropped = this.clear();
            ws.send(JSON.stringify({ type: "cleared", dropped }));
          } else if (cmd.type === "hear") {
            this.setHear(cmd.recv === true);
          } else if (cmd.type === "status") {
            ws.send(JSON.stringify({ type: "status", ...this.status() }));
          } else if (cmd.type === "attest-mode" && typeof cmd.auto === "boolean") {
            this.autoAttest = cmd.auto;
            if (!cmd.auto) this.pendingSay = null;
          } else if (cmd.type === "attest-after" && typeof cmd.seq === "number" && typeof cmd.text === "string") {
            this.attestAfter({ seq: cmd.seq, text: cmd.text });
          }
        },
      },
    });
    this.log(`loopback WS listening on ws://127.0.0.1:${this.httpServer.port}`);
  }

  private async pumpStdin(): Promise<void> {
    const chunkBytes = Math.max(2, Math.round((this.cfg.inRate * this.cfg.inChannels * 2 * STDIN_CHUNK_MS) / 1000));
    const reader = Bun.stdin.stream().getReader();
    let buf = new Uint8Array(0);
    try {
      while (!this.closed) {
        const { done, value } = await reader.read();
        if (done) break;
        if (!value?.byteLength) continue;
        const merged = new Uint8Array(buf.byteLength + value.byteLength);
        merged.set(buf, 0);
        merged.set(value, buf.byteLength);
        let off = 0;
        while (off + chunkBytes <= merged.byteLength) {
          await this.feedPcm(merged.subarray(off, off + chunkBytes), null, { drain: false });
          off += chunkBytes;
        }
        buf = merged.subarray(off);
      }
      if (buf.byteLength >= 2 && !this.closed) await this.feedPcm(buf);
      else if (!this.closed && this.encoder) {
        const tailSilence = new Uint8Array(Math.max(2, Math.round(this.cfg.inRate * 0.06)) * this.cfg.inChannels * 2);
        await this.feedPcm(tailSilence);
      }
    } catch (e) {
      if (!this.closed) this.log(`stdin error: ${(e as Error).message}`);
    }
  }

  private broadcastWs(payload: Record<string, unknown>): void {
    if (!this.wsClients.size) return;
    const text = JSON.stringify(payload);
    for (const ws of this.wsClients) {
      try { ws.send(text); } catch {}
    }
  }

  private broadcastStatus(): void {
    this.broadcastWs({ type: "status", ...this.status() });
  }

  listenPort(): number | null {
    return this.httpServer?.port ?? null;
  }

  status() {
    const sfu = this.sfu.diag();
    return {
      world: this.cfg.world,
      id: this.myId || this.cfg.id || null,
      joined: this.joined,
      connected: sfu.connected,
      muted: this.muted,
      hear: this.hearEnabled,
      inRate: this.cfg.inRate,
      inFormat: this.cfg.inFormat,
      outRate: this.cfg.outRate,
      outFormat: this.cfg.outFormat,
      queuedMs: this.pacer.queuedMs(),
      speaking: this.pacer.isSpeaking(),
      pendingAttests: this.pendingAttestCount,
      ...sfu,
    };
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    if (this.reconnectTimer) { clearTimeout(this.reconnectTimer); this.reconnectTimer = null; }
    if (this.decReaper) { clearInterval(this.decReaper); this.decReaper = null; }
    this.pacer.close();
    this.encoder?.close();
    this.encoder = null;
    for (const { dec } of this.decoders.values()) dec.close();
    this.decoders.clear();
    this.decoderLastStart.clear();
    this.sfu.close();
    if (this.worldWs) { try { this.worldWs.close(); } catch {} this.worldWs = null; }
    if (this.httpServer) { try { this.httpServer.stop(true); } catch {} this.httpServer = null; }
    this.wsClients.clear();
    this.resolveReady(new Error("pipe closed"));
  }
}
