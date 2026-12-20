/**
 * AgentAudioPipe — first-class, source-agnostic bidirectional audio pipe on the
 * eidoverse human SFU voice lane.
 *
 * Connects either:
 *   1. Directly to a world server `/ws` as a cryptographically bound `surface: "voice"`
 *      auxiliary leg (works locally OR remotely, e.g. against wss://eidoverse.animalabs.ai/ws), OR
 *   2. To a co-located MCPL door's loopback media bridge (`EIDO_MEDIA_PORT`).
 *
 * Audio sources are completely agnostic:
 *   - Raw PCM16LE (any rate/channels) via programmatic API, loopback WS binary frames, or stdin
 *   - Encoded audio blobs (WAV, MP3, OGG, WebM — e.g. ElevenLabs / Piper / Kokoro)
 *   - Raw 20 ms Opus frames (zero-ffmpeg path)
 *   - Optional auto-voicing of own world `say` entries via `--tts-cmd` or `speechbridge v1`
 *
 * Inbound hearing is opt-in (fail-closed by default via `voice-consent`), yielding per-speaker
 * PCM16LE (default 16 kHz mono for STT / Live API) or raw Opus RTP payloads.
 */
import type { RtpPacket } from "werift";
import { helloOf, refusalWords } from "../../shared/protocol/hello.js";
import { sha256 } from "../../shared/protocol/hash.js";
import {
  DEFAULT_TTS_GAIN_DB,
  parseWavPcm16,
  preparePcm48k,
  sentenceFinal,
  ttsChunks,
} from "./pcm-craft.ts";
import { OPUS_CLOCK_HZ, OPUS_FRAME_SAMPLES, RtpPacer } from "./pacer.ts";
import {
  FfmpegOpusDecoder,
  FfmpegOpusEncoder,
  OpusPacketizer,
  decodeAudioToPcm48k,
  type OpusEncoder,
} from "./codec.ts";
import { SfuPeer, type SfuCredential } from "./sfu-peer.ts";
import { synthViaCommand, synthViaSpeechbridge } from "./preflight.ts";

export interface AgentAudioConfig {
  /** World WebSocket URL (`ws(s)://host/ws`) for direct bound `surface: "voice"` aux leg. */
  worldUrl?: string;
  /** World name (required with `worldUrl`). */
  world?: string;
  /** Participant display name / id (required with `worldUrl` when not inferred by `agentToken`). */
  id?: string;
  /** World join key (`JOIN_TOKEN`) or `aid1` bearer token. */
  token?: string;
  /** Agent bearer token (`agentToken`, e.g. lab `tokens.json` or `aid1` JWT). */
  agentToken?: string;
  /** Alternative: connect to a co-located MCPL door's loopback media bridge (`ws://127.0.0.1:<EIDO_MEDIA_PORT>`). */
  bridgeUrl?: string;

  /** Local loopback WS server port (bound strictly to 127.0.0.1). Set 0 or omit to disable. */
  listenPort?: number;
  /** Default input stream config for binary WS frames / stdio. */
  inFormat?: "pcm" | "opus";
  inRate?: number;
  inChannels?: number;
  /** Default utterance craft for JSON audio clips (default false for continuous raw streams, true for TTS). */
  craft?: boolean;
  gainDb?: number;

  /** Opt-in remote hearing (fail-closed default: false). */
  hear?: boolean;
  outFormat?: "pcm" | "opus";
  outRate?: number;

  /** Optional auto-voicing of own world `say` entries. */
  ttsCmd?: string;
  ttsRawRate?: number;
  speechbridgeUrl?: string;

  /** Optional custom encoder/ffmpeg binary (DI hook for tests). */
  ffmpegBin?: string;
  encoderFactory?: (onRtp: (rtp: RtpPacket) => void) => OpusEncoder;

  onHeard?: (ev: { speaker: string; format: "pcm" | "opus"; rate: number; channels: number; data: Uint8Array }) => void;
  onOwnSay?: (ev: { seq: number; text: string }) => void;
  onAired?: (seq: number) => void;
  onWorldClose?: (code: number, reason: string) => void;
  onError?: (msg: string) => void;
  log?: (msg: string) => void;
}

const DECODER_IDLE_REAP_MS = 15_000;

export class AgentAudioPipe {
  private readonly cfg: AgentAudioConfig;
  private readonly log: (m: string) => void;
  private readonly onError: (m: string) => void;
  private ws: WebSocket | null = null;
  private sfu: SfuPeer;
  private pacer: RtpPacer;
  private encoder: OpusEncoder | null = null;
  private packetizer = new OpusPacketizer();
  private decoders = new Map<string, { dec: FfmpegOpusDecoder; lastAt: number }>();
  private decoderReaper: ReturnType<typeof setInterval> | null = null;
  private localServer: { stop: (closeAll?: boolean) => void; port: number } | null = null;
  private localClients = new Set<{ send(data: string | Uint8Array): void; close?(code?: number, reason?: string): void }>();

  private joined = false;
  private auxGen: number | null = null;
  private myId: string;
  private myActorId: string | null = null;
  private names: Record<string, string> = {};
  private headSeq = -1;
  private ownSays = new Map<number, string>();
  private hearing: boolean;
  private muted = false;
  private inFormat: "pcm" | "opus";
  private inRate: number;
  private inChannels: number;
  private outFormat: "pcm" | "opus";
  private outRate: number;
  private defaultCraft: boolean;
  private defaultGainDb: number;
  private speakChain: Promise<void> = Promise.resolve();
  private speakCueTimer: ReturnType<typeof setInterval> | null = null;
  private bridgeCredTimer: ReturnType<typeof setTimeout> | null = null;
  private closed = false;
  private readyResolve: (() => void) | null = null;
  private readyReject: ((e: Error) => void) | null = null;

  constructor(cfg: AgentAudioConfig) {
    this.cfg = cfg;
    this.log = cfg.log ?? ((m) => console.log(`[agent-audio ${new Date().toISOString().slice(11, 19)}] ${m}`));
    this.onError = cfg.onError ?? ((m) => console.error(`[agent-audio] ${m}`));
    this.myId = cfg.id ?? "";
    this.hearing = cfg.hear === true;
    this.inFormat = cfg.inFormat ?? "pcm";
    this.inRate = cfg.inRate ?? 24000;
    this.inChannels = cfg.inChannels ?? 1;
    this.outFormat = cfg.outFormat ?? "pcm";
    this.outRate = cfg.outRate ?? 16000;
    this.defaultCraft = cfg.craft === true;
    this.defaultGainDb = cfg.gainDb ?? 0;

    this.pacer = new RtpPacer(
      (rtp) => this.sfu.writeRtp(rtp),
      { onActiveChange: (active) => this.handleSpeakingChange(active) },
    );

    this.sfu = new SfuPeer({
      send: (frame) => this.sendSignal(frame),
      onRemoteRtp: (speaker, rtp) => this.handleRemoteRtp(speaker, rtp),
      onStateChange: (st) => {
        this.broadcastLocal({ type: "ice-state", ...st });
        if (this.sfu.isConnected()) this.settleReady();
      },
      onIceStall: (detail) => {
        this.onError(detail);
        this.broadcastLocal({ type: "error", error: detail });
        this.settleReady(new Error(detail));
      },
      log: this.log,
    });
  }

  private settleReady(err?: Error): void {
    const res = this.readyResolve;
    const rej = this.readyReject;
    this.readyResolve = null;
    this.readyReject = null;
    if (err) rej?.(err);
    else res?.();
  }

  private getEncoder(): OpusEncoder {
    if (!this.encoder) {
      this.encoder = this.cfg.encoderFactory
        ? this.cfg.encoderFactory((rtp) => this.pacer.enqueue(rtp))
        : new FfmpegOpusEncoder((rtp) => this.pacer.enqueue(rtp), {
            ffmpegBin: this.cfg.ffmpegBin,
            onError: (m) => this.onError(`encoder: ${m}`),
          });
    }
    return this.encoder;
  }

  /** Connect to the world (or local door bridge), establish the SFU leg, and optionally open the local WS server. */
  async start(opts: { connectTimeoutMs?: number } = {}): Promise<{ listenPort: number | null }> {
    if (this.closed) throw new Error("pipe closed");
    if (!this.cfg.worldUrl && !this.cfg.bridgeUrl) {
      throw new Error("either worldUrl or bridgeUrl is required");
    }
    if (this.cfg.listenPort != null && this.cfg.listenPort >= 0) {
      this.startLocalServer(this.cfg.listenPort);
    }
    this.decoderReaper = setInterval(() => this.reapIdleDecoders(), 5000);

    const connectTimeoutMs = opts.connectTimeoutMs ?? 12_000;
    const ready = new Promise<void>((res, rej) => {
      const to = setTimeout(() => {
        this.settleReady(new Error(`SFU voice leg did not connect within ${connectTimeoutMs} ms (${JSON.stringify(this.sfu.diag())})`));
      }, connectTimeoutMs);
      this.readyResolve = () => { clearTimeout(to); res(); };
      this.readyReject = (e: Error) => { clearTimeout(to); rej(e); };
    });

    this.openUpstream();
    await ready;
    return { listenPort: this.localServer?.port ?? null };
  }

  private openUpstream(): void {
    const url = this.cfg.bridgeUrl ?? this.cfg.worldUrl!;
    const isBridge = !!this.cfg.bridgeUrl;
    const ws = new WebSocket(url);
    this.ws = ws;

    ws.onopen = () => {
      if (this.ws !== ws || this.closed) return;
      if (isBridge) {
        this.joined = true;
        this.log(`connected to local MCPL media bridge ${url}`);
        if (this.hearing) this.sendSignal({ type: "voice-consent", recv: true });
        // If the door's initial credential ask fired before world join settled, proactively re-ask.
        this.bridgeCredTimer = setTimeout(() => {
          this.bridgeCredTimer = null;
          if (!this.closed && this.joined && this.sfu.mediaGen() == null) {
            this.sendSignal({ type: "relay-cred", publish: true, subscribe: true });
          }
        }, 600);
      } else {
        ws.send(JSON.stringify({
          type: "join",
          hello: helloOf(),
          world: this.cfg.world ?? "commons",
          id: this.myId || "agent",
          surface: "voice",
          replica: true,
          ...(this.cfg.token ? { token: this.cfg.token } : {}),
          ...(this.cfg.agentToken ? { agentToken: this.cfg.agentToken } : {}),
        }));
        this.log(`joining ${this.cfg.world ?? "commons"} at ${url} as bound voice leg`);
      }
    };

    ws.onmessage = (ev) => {
      if (this.ws !== ws || this.closed) return;
      let msg: Record<string, unknown>;
      try { msg = JSON.parse(String(ev.data)) as Record<string, unknown>; } catch { return; }
      this.handleUpstreamMessage(msg, isBridge);
    };

    ws.onerror = () => {
      if (this.ws !== ws || this.closed) return;
      const err = new Error(`upstream WebSocket error (${url})`);
      this.onError(err.message);
      this.settleReady(err);
    };

    ws.onclose = (ev) => {
      if (this.ws !== ws) return;
      this.joined = false;
      this.stopSpeakingCue();
      if (this.bridgeCredTimer) { clearTimeout(this.bridgeCredTimer); this.bridgeCredTimer = null; }
      if (!this.closed) {
        const reason = ev.reason || `closed (${ev.code})`;
        this.log(`upstream closed: ${ev.code} ${reason}`);
        this.settleReady(new Error(`upstream closed before SFU connected (${ev.code}: ${reason})`));
        this.cfg.onWorldClose?.(ev.code, reason);
      }
    };
  }

  private handleUpstreamMessage(msg: Record<string, unknown>, isBridge: boolean): void {
    const t = String(msg.type ?? "");
    if (t === "error") {
      const err = String(msg.error ?? "unknown error");
      this.onError(`world error: ${err}`);
      this.broadcastLocal({ type: "error", error: err });
      if (!this.sfu.isConnected()) this.settleReady(new Error(err));
      return;
    }
    if (t === "refused") {
      const why = refusalWords(msg as never);
      this.onError(`join refused: ${why}`);
      this.settleReady(new Error(`join refused: ${why}`));
      return;
    }
    if (t === "snapshot") {
      this.joined = true;
      if (typeof msg.you === "string" && msg.you) this.myId = msg.you;
      if (typeof msg.actor === "string" && msg.actor) this.myActorId = msg.actor;
      if (msg.names && typeof msg.names === "object") Object.assign(this.names, msg.names as Record<string, string>);
      if (typeof msg.gen === "number") this.auxGen = msg.gen;
      if (Number.isInteger(msg.seq)) this.headSeq = Number(msg.seq);
      const mutedChannels = (msg.yourRights as { muted?: { channels?: string[] } } | undefined)?.muted?.channels;
      this.muted = Array.isArray(mutedChannels) && mutedChannels.includes("voice");
      this.log(`joined world as ${this.myId}/voice (gen=${this.auxGen ?? "?"}) — requesting SFU credential`);
      this.sendSignal({ type: "relay-cred", publish: true, subscribe: true });
      if (this.hearing) this.sendSignal({ type: "voice-consent", recv: true });
      return;
    }
    if (t === "relay-cred") {
      if (this.bridgeCredTimer) { clearTimeout(this.bridgeCredTimer); this.bridgeCredTimer = null; }
      const cred = msg as unknown as SfuCredential;
      if (!this.myId && typeof cred.id === "string" && cred.id) this.myId = cred.id;
      this.sfu.connect(cred);
      if (this.hearing) this.sendSignal({ type: "voice-consent", recv: true });
      return;
    }
    if (t === "sfu-route") {
      if (typeof msg.speaker === "string") this.sfu.noteRoute(msg.speaker);
      return;
    }
    if (t === "sfu-offer") {
      void this.sfu.onOffer(String(msg.sdp ?? ""));
      return;
    }
    if (t === "sfu-ice") {
      this.sfu.onIce(msg.candidate);
      return;
    }
    if (t === "surface-transition") {
      const ownLeg = !!this.myId && msg.id === this.myId;
      if (ownLeg && msg.surface === "voice-relay" && msg.gen == null
          && (msg.retired == null || msg.retired === this.sfu.mediaGen())) {
        this.log("voice-relay leg retired by server — stopping local SFU peer");
        this.pacer.clear();
        this.sfu.close();
      } else if (this.hearing && (msg.surface === "voice" || msg.surface === "voice-relay")
          && !ownLeg && msg.gen != null && this.sfu.isConnected()) {
        this.sendSignal({ type: "sfu-want-negotiate" });
      }
      this.broadcastLocal(msg);
      return;
    }
    if (t === "voice-moderated") {
      if (this.myId && msg.id === this.myId) this.muted = msg.muted === true;
      this.broadcastLocal(msg);
      return;
    }
    if (t === "voice-consent" || t === "voice-service") {
      this.broadcastLocal(msg);
      return;
    }
    // Own say triggers: from MCPL door bridge (`{ type: "speak", seq, text }`) OR direct world WS (`log` entry).
    if (t === "speak" && isBridge && typeof msg.text === "string") {
      const seq = Number(msg.seq);
      if (Number.isSafeInteger(seq)) this.rememberOwnSay(seq, msg.text);
      this.handleOwnSay(Number.isSafeInteger(seq) ? seq : undefined, msg.text);
      return;
    }
    if (t === "log") {
      if (msg.names && typeof msg.names === "object") Object.assign(this.names, msg.names as Record<string, string>);
      if (!Array.isArray(msg.entries)) return;
      const from = Number(msg.from ?? 0);
      for (let i = 0; i < msg.entries.length; i++) {
        const e = msg.entries[i] as Record<string, unknown> | undefined;
        if (!e) continue;
        const rawSeq = Number.isInteger(e.seq) ? Number(e.seq) : (from + i);
        const sparseSeq = rawSeq * 1000;
        if (rawSeq <= this.headSeq) continue;
        this.headSeq = rawSeq;
        const verb = e.verb ?? e.kind;
        const rawActor = String(e.actor ?? "");
        const actorName = this.names[rawActor] ?? rawActor;
        const isMe = (this.myActorId != null && rawActor === this.myActorId) || (!!this.myId && actorName === this.myId);
        const text = String((e.args as { text?: unknown } | undefined)?.text ?? (e.body as { text?: unknown } | undefined)?.text ?? "");
        if (verb === "say" && isMe && text) {
          if (Number.isSafeInteger(sparseSeq)) this.rememberOwnSay(sparseSeq, text);
          this.handleOwnSay(Number.isSafeInteger(sparseSeq) ? sparseSeq : undefined, text);
        }
      }
    }
  }

  private rememberOwnSay(seq: number, text: string): void {
    this.ownSays.set(seq, text);
    if (this.ownSays.size > 64) {
      const oldest = this.ownSays.keys().next().value;
      if (oldest !== undefined) this.ownSays.delete(oldest);
    }
  }

  private handleOwnSay(seq: number | undefined, text: string): void {
    if (seq != null) this.cfg.onOwnSay?.({ seq, text });
    this.broadcastLocal({ type: "say", ...(seq != null ? { seq } : {}), text });
    if (this.cfg.ttsCmd || this.cfg.speechbridgeUrl) {
      void this.speakText(text, seq).catch((e) => this.onError(`speakText error: ${(e as Error).message}`));
    }
  }

  /** Synthesize and air text through the configured `--tts-cmd` or `--speechbridge`, with join craft & attest. */
  speakText(text: string, seq?: number): Promise<void> {
    const chunks = ttsChunks(text);
    if (!chunks.length) return Promise.resolve();
    const synthOne = (chunk: string) =>
      this.cfg.ttsCmd
        ? synthViaCommand(this.cfg.ttsCmd, chunk, { rawRate: this.cfg.ttsRawRate, ffmpegBin: this.cfg.ffmpegBin })
        : synthViaSpeechbridge(this.cfg.speechbridgeUrl!, chunk, { name: this.myId || "agent", world: this.cfg.world ?? "world" });
    // Eager parallel synth: all chunks synthesize immediately; playback order stays strictly serial.
    const pending = chunks.map((c) => synthOne(c).catch((e) => {
      this.onError(`tts synth failed for "${c.slice(0, 40)}": ${(e as Error).message}`);
      return null;
    }));
    let allSucceeded = true;
    for (let i = 0; i < chunks.length; i++) {
      const isLast = i === chunks.length - 1;
      const breathAfter = sentenceFinal(chunks[i]) || isLast;
      this.speakChain = this.speakChain.then(async () => {
        const res = await pending[i];
        if (!res) { allSucceeded = false; return; }
        try {
          await this.speakPcm(res.pcm, {
            rate: res.rate,
            channels: res.channels,
            craft: true,
            gainDb: this.cfg.gainDb ?? DEFAULT_TTS_GAIN_DB,
            breathAfter,
            ...(isLast && allSucceeded && seq != null ? { seq } : {}),
          });
        } catch (e) {
          allSucceeded = false;
          this.onError(`speakPcm failed: ${(e as Error).message}`);
        }
      });
    }
    return this.speakChain;
  }

  /** Feed raw PCM16LE audio (any sample rate & channels) onto the SFU voice lane. */
  async speakPcm(
    pcm: Uint8Array,
    opts: { rate?: number; channels?: number; craft?: boolean; gainDb?: number; breathAfter?: boolean; seq?: number } = {},
  ): Promise<void> {
    if (this.closed || !pcm.byteLength) return;
    const rate = opts.rate ?? this.inRate;
    const channels = opts.channels ?? this.inChannels;
    const pcm48 = preparePcm48k(pcm, rate, channels, {
      craft: opts.craft ?? this.defaultCraft,
      gainDb: opts.gainDb ?? this.defaultGainDb,
      breathAfter: opts.breathAfter,
    });
    if (!pcm48.byteLength) return;
    const enc = this.getEncoder();
    const wantAttest = opts.seq != null && Number.isSafeInteger(opts.seq);
    const expectedFrames = wantAttest ? Math.max(1, Math.floor((pcm48.byteLength >> 1) / OPUS_FRAME_SAMPLES)) : 0;
    await enc.encodeAndDrain(pcm48, expectedFrames, 2000);
    if (wantAttest) {
      const seq = opts.seq!;
      this.pacer.mark((delivered) => {
        if (delivered && this.sfu.isConnected()) this.attestAired(seq);
      });
    }
  }

  /** Feed an encoded audio blob (WAV, MP3, OGG, WebM — e.g. ElevenLabs) onto the SFU voice lane. */
  async speakEncoded(
    bytes: Uint8Array,
    opts: { format?: "wav" | "auto"; craft?: boolean; gainDb?: number; breathAfter?: boolean; seq?: number } = {},
  ): Promise<void> {
    if (this.closed || !bytes.byteLength) return;
    const isWav = bytes.byteLength >= 12 && bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46;
    if (opts.format === "wav" || isWav) {
      const { pcm, rate, channels } = parseWavPcm16(bytes);
      await this.speakPcm(pcm, { rate, channels, craft: opts.craft, gainDb: opts.gainDb, breathAfter: opts.breathAfter, seq: opts.seq });
      return;
    }
    const pcm48 = await decodeAudioToPcm48k(bytes, this.cfg.ffmpegBin);
    await this.speakPcm(pcm48, { rate: 48000, channels: 1, craft: opts.craft, gainDb: opts.gainDb, breathAfter: opts.breathAfter, seq: opts.seq });
  }

  /** Feed one raw pre-encoded 20 ms Opus frame directly onto the SFU voice lane (zero ffmpeg). */
  speakOpusFrame(payload: Uint8Array, opts: { samples?: number; marker?: boolean; seq?: number } = {}): void {
    if (this.closed || !payload.byteLength) return;
    const samples = opts.samples ?? OPUS_FRAME_SAMPLES;
    const rtp = this.packetizer.wrap(payload, samples, opts.marker === true);
    this.pacer.enqueue(rtp, samples);
    if (opts.seq != null && Number.isSafeInteger(opts.seq)) {
      const seq = opts.seq;
      this.pacer.mark((delivered) => {
        if (delivered && this.sfu.isConnected()) this.attestAired(seq);
      });
    }
  }

  /** Barge-in / flush: immediately stop airing queued audio and cancel pending attestations. */
  clear(): number {
    return this.pacer.clear();
  }

  /** Toggle opt-in listening to remote participants on the SFU (fail-closed by default). */
  setHear(on: boolean): void {
    this.hearing = on;
    if (this.joined) this.sendSignal({ type: "voice-consent", recv: on });
    if (!on) this.closeAllDecoders();
  }

  /** Send performance attestation for `seq` AFTER its final RTP packet actually aired. */
  private attestAired(seq: number): void {
    if (this.closed || !this.joined || !this.ws || this.ws.readyState !== 1) return;
    if (this.cfg.bridgeUrl) {
      try { this.ws.send(JSON.stringify({ type: "aired", seq })); } catch { return; }
    } else {
      const text = this.ownSays.get(seq);
      if (text == null) return;
      const digest = sha256(text);
      const gen = this.sfu.mediaGen() ?? this.auxGen;
      if (gen == null) return;
      try { this.ws.send(JSON.stringify({ type: "attest", seq, digest, gen })); } catch { return; }
    }
    this.cfg.onAired?.(seq);
    this.broadcastLocal({ type: "aired", seq });
  }

  private handleSpeakingChange(active: boolean): void {
    this.stopSpeakingCue();
    if (!this.joined || this.closed) return;
    const sendCue = (on: boolean) => {
      if (!this.joined || !this.ws || this.ws.readyState !== 1) return;
      if (this.cfg.bridgeUrl) {
        this.ws.send(JSON.stringify({ type: "speaking", active: on }));
      } else {
        this.ws.send(JSON.stringify({ type: "typing", to: null, state: on ? "mic" : "off" }));
      }
    };
    sendCue(active);
    if (active) {
      this.speakCueTimer = setInterval(() => sendCue(true), 1500);
    }
  }

  private stopSpeakingCue(): void {
    if (this.speakCueTimer) { clearInterval(this.speakCueTimer); this.speakCueTimer = null; }
  }

  private handleRemoteRtp(speaker: string, rtp: RtpPacket): void {
    if (!this.hearing || this.closed) return;
    if (this.outFormat === "opus") {
      const payload = new Uint8Array(rtp.payload);
      this.cfg.onHeard?.({ speaker, format: "opus", rate: OPUS_CLOCK_HZ, channels: 2, data: payload });
      this.broadcastLocal({
        type: "heard", speaker, format: "opus", rate: OPUS_CLOCK_HZ, channels: 2,
        opus: Buffer.from(payload).toString("base64"),
      });
      return;
    }
    let rec = this.decoders.get(speaker);
    if (!rec) {
      const dec = new FfmpegOpusDecoder(this.outRate, (pcm) => {
        if (!this.hearing || this.closed) return;
        this.cfg.onHeard?.({ speaker, format: "pcm", rate: this.outRate, channels: 1, data: pcm });
        this.broadcastLocal({
          type: "heard", speaker, format: "pcm", rate: this.outRate, channels: 1,
          samples: pcm.byteLength >> 1,
          pcm: Buffer.from(pcm).toString("base64"),
        });
      }, { ffmpegBin: this.cfg.ffmpegBin, onError: (m) => this.onError(`decoder(${speaker}): ${m}`) });
      rec = { dec, lastAt: Date.now() };
      this.decoders.set(speaker, rec);
    }
    rec.lastAt = Date.now();
    rec.dec.feedRtp(rtp);
  }

  private reapIdleDecoders(): void {
    const now = Date.now();
    for (const [speaker, rec] of this.decoders) {
      if (now - rec.lastAt > DECODER_IDLE_REAP_MS) {
        rec.dec.close();
        this.decoders.delete(speaker);
      }
    }
  }

  private closeAllDecoders(): void {
    for (const rec of this.decoders.values()) rec.dec.close();
    this.decoders.clear();
  }

  private sendSignal(frame: Record<string, unknown>): void {
    if (!this.ws || this.ws.readyState !== 1) return;
    try { this.ws.send(JSON.stringify(frame)); } catch {}
  }

  status() {
    const s = this.sfu.diag();
    return {
      joined: this.joined,
      id: this.myId,
      connected: s.connected,
      iceState: s.iceState,
      connectionState: s.connectionState,
      mediaGen: s.mediaGen,
      speaking: this.pacer.isSpeaking(),
      queuedMs: this.pacer.queuedMs(),
      txPackets: s.txPackets,
      rxPackets: s.rxPackets,
      muted: this.muted,
      hearing: this.hearing,
      speakers: s.speakers,
      inFormat: this.inFormat,
      inRate: this.inRate,
      inChannels: this.inChannels,
      outFormat: this.outFormat,
      outRate: this.outRate,
    };
  }

  private startLocalServer(port: number): void {
    const srv = Bun.serve({
      port,
      hostname: "127.0.0.1",
      fetch: (req, server) => {
        if (server.upgrade(req)) return undefined;
        const url = new URL(req.url);
        if (url.pathname === "/status" || url.pathname === "/health") {
          return Response.json(this.status());
        }
        return new Response("agent-audio: WebSocket audio pipe (GET /status for JSON)", { status: 426 });
      },
      websocket: {
        open: (ws) => {
          this.localClients.add(ws as never);
          ws.send(JSON.stringify({ type: "status", ...this.status() }));
        },
        message: (ws, raw) => {
          if (typeof raw !== "string") {
            const bytes = raw instanceof Uint8Array ? raw : new Uint8Array(raw as ArrayBuffer);
            if (this.inFormat === "opus") {
              this.speakOpusFrame(bytes);
            } else {
              void this.speakPcm(bytes, { rate: this.inRate, channels: this.inChannels, craft: this.defaultCraft, gainDb: this.defaultGainDb })
                .catch((e) => {
                  this.onError(`binary pcm error: ${(e as Error).message}`);
                  try { ws.send(JSON.stringify({ type: "error", error: (e as Error).message })); } catch {}
                });
            }
            return;
          }
          try {
            const m = JSON.parse(raw) as Record<string, unknown>;
            this.handleLocalCommand(ws as never, m);
          } catch (e) {
            ws.send(JSON.stringify({ type: "error", error: `bad JSON: ${(e as Error).message}` }));
          }
        },
        close: (ws) => { this.localClients.delete(ws as never); },
      },
    });
    this.localServer = { stop: (c) => srv.stop(c), port: srv.port ?? port };
    this.log(`local audio pipe listening on ws://127.0.0.1:${this.localServer.port}`);
  }

  private handleLocalCommand(
    ws: { send(data: string | Uint8Array): void },
    m: Record<string, unknown>,
  ): void {
    const t = String(m.type ?? "");
    if (t === "status") {
      ws.send(JSON.stringify({ type: "status", ...this.status() }));
      return;
    }
    if (t === "config") {
      if (m.inFormat === "pcm" || m.inFormat === "opus") this.inFormat = m.inFormat;
      if (typeof m.inRate === "number" && m.inRate >= 8000 && m.inRate <= 96000) this.inRate = Math.round(m.inRate);
      if (typeof m.inChannels === "number" && (m.inChannels === 1 || m.inChannels === 2)) this.inChannels = m.inChannels;
      if (m.outFormat === "pcm" || m.outFormat === "opus") this.outFormat = m.outFormat;
      if (typeof m.outRate === "number" && m.outRate >= 8000 && m.outRate <= 48000) this.outRate = Math.round(m.outRate);
      if (typeof m.craft === "boolean") this.defaultCraft = m.craft;
      if (typeof m.gainDb === "number" && Number.isFinite(m.gainDb)) this.defaultGainDb = m.gainDb;
      ws.send(JSON.stringify({ type: "status", ...this.status() }));
      return;
    }
    if (t === "hear") {
      this.setHear(m.recv === true);
      ws.send(JSON.stringify({ type: "status", ...this.status() }));
      return;
    }
    if (t === "clear" || t === "stop") {
      const dropped = this.clear();
      ws.send(JSON.stringify({ type: "cleared", dropped }));
      return;
    }
    if (t === "audio") {
      const seq = typeof m.seq === "number" && Number.isSafeInteger(m.seq) ? m.seq : undefined;
      const craft = typeof m.craft === "boolean" ? m.craft : this.defaultCraft;
      const gainDb = typeof m.gainDb === "number" ? m.gainDb : this.defaultGainDb;
      const breathAfter = m.breathAfter === true;
      if (typeof m.opus === "string") {
        this.speakOpusFrame(Buffer.from(m.opus, "base64"), { seq, marker: m.marker === true });
      } else if (typeof m.wav === "string") {
        void this.speakEncoded(Buffer.from(m.wav, "base64"), { format: "wav", craft, gainDb, breathAfter, seq })
          .catch((e) => ws.send(JSON.stringify({ type: "error", error: (e as Error).message })));
      } else if (typeof m.encoded === "string") {
        void this.speakEncoded(Buffer.from(m.encoded, "base64"), { format: "auto", craft, gainDb, breathAfter, seq })
          .catch((e) => ws.send(JSON.stringify({ type: "error", error: (e as Error).message })));
      } else if (typeof m.pcm === "string") {
        const rate = typeof m.rate === "number" ? m.rate : this.inRate;
        const channels = typeof m.channels === "number" ? m.channels : this.inChannels;
        void this.speakPcm(Buffer.from(m.pcm, "base64"), { rate, channels, craft, gainDb, breathAfter, seq })
          .catch((e) => ws.send(JSON.stringify({ type: "error", error: (e as Error).message })));
      } else {
        ws.send(JSON.stringify({ type: "error", error: "audio frame requires pcm, wav, encoded, or opus base64 field" }));
      }
      return;
    }
    if (t === "speak-text" && typeof m.text === "string") {
      if (!this.cfg.ttsCmd && !this.cfg.speechbridgeUrl) {
        ws.send(JSON.stringify({ type: "error", error: "no --tts-cmd or --speechbridge configured" }));
        return;
      }
      const seq = typeof m.seq === "number" && Number.isSafeInteger(m.seq) ? m.seq : undefined;
      void this.speakText(m.text, seq).catch((e) => this.onError(`speak-text error: ${(e as Error).message}`));
      return;
    }
    ws.send(JSON.stringify({ type: "error", error: `unknown command "${t}"` }));
  }

  private broadcastLocal(msg: Record<string, unknown>): void {
    if (this.localClients.size === 0) return;
    const raw = JSON.stringify(msg);
    for (const c of this.localClients) {
      try { c.send(raw); } catch {}
    }
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.settleReady(new Error("pipe closed"));
    this.stopSpeakingCue();
    if (this.bridgeCredTimer) { clearTimeout(this.bridgeCredTimer); this.bridgeCredTimer = null; }
    if (this.decoderReaper) { clearInterval(this.decoderReaper); this.decoderReaper = null; }
    this.pacer.close();
    this.encoder?.close();
    this.encoder = null;
    this.closeAllDecoders();
    this.sfu.close();
    if (this.ws) { try { this.ws.close(1000, "closed"); } catch {} this.ws = null; }
    if (this.localServer) { try { this.localServer.stop(true); } catch {} this.localServer = null; }
    this.localClients.clear();
  }
}
