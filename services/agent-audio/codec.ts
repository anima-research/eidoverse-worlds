/**
 * Source-agnostic Opus RTP encoder/decoder seam.
 *
 * Outbound:
 *   - `FfmpegOpusEncoder`: ONE persistent ffmpeg subprocess encoding s16le PCM (at `inRate`/`inChannels`,
 *     resampled by ffmpeg to 48 kHz mono) to Opus 48 kHz RTP on a loopback ephemeral UDP port.
 *     No `-re` flag: pacing belongs to RtpPacer.
 *   - `OpusPacketizer`: zero-ffmpeg helper wrapping raw 20 ms Opus payloads directly into
 *     monotonically sequenced RTP packets (payloadType 111, 960 samples/frame).
 *
 * Inbound (optional `--hear`):
 *   - `FfmpegOpusDecoder`: lazy per-speaker ffmpeg RTP->PCM16LE decoder on loopback UDP
 *     (reaped on speaker silence/departure) so STT / Live API consumers receive clean mono
 *     PCM16LE at their chosen sample rate (default 16 kHz) without linking native C++ Opus.
 */
import { createSocket, type Socket } from "node:dgram";
import { existsSync } from "node:fs";
import { RtpHeader, RtpPacket } from "werift";
import { OPUS_FRAME_SAMPLES } from "./pacer.ts";

export interface OpusEncoder {
  /** Feed 48 kHz mono PCM16LE bytes and wait until its Opus RTP packets are produced (serialized). */
  encodeAndDrain(pcm: Uint8Array, expectedFrames: number, timeoutMs?: number): Promise<void>;
  close(): void;
}

export function resolveFfmpegBin(override?: string): string {
  if (override) return override;
  if (process.env.FFMPEG_BIN) return process.env.FFMPEG_BIN;
  const home = process.env.HOME || process.env.USERPROFILE || "";
  if (home) {
    const ext = process.platform === "win32" ? ".exe" : "";
    const localGate = `${home}/.gate-tools/bin/ffmpeg${ext}`;
    if (existsSync(localGate)) return localGate;
  }
  return "ffmpeg";
}

/** Zero-ffmpeg raw Opus payload -> RTP packetizer (20 ms frames, PT=111, 48 kHz). */
export class OpusPacketizer {
  private seq = Math.floor(Math.random() * 0xffff);
  private ts = Math.floor(Math.random() * 0x7fffffff);
  readonly ssrc: number;

  constructor(ssrc = (Math.floor(Math.random() * 0x7fffffff) | 1)) {
    this.ssrc = ssrc >>> 0;
  }

  wrap(opusPayload: Uint8Array, samples = OPUS_FRAME_SAMPLES, marker = false): RtpPacket {
    const hdr = new RtpHeader({
      payloadType: 111,
      sequenceNumber: this.seq & 0xffff,
      timestamp: this.ts >>> 0,
      ssrc: this.ssrc,
      marker,
    });
    this.seq = (this.seq + 1) & 0xffff;
    this.ts = (this.ts + samples) >>> 0;
    return new RtpPacket(hdr, Buffer.from(opusPayload));
  }
}

/** Persistent ffmpeg s16le PCM -> Opus/48k RTP over an OS-assigned loopback UDP socket. */
export class FfmpegOpusEncoder implements OpusEncoder {
  private udp: Socket | null = null;
  private port = 0;
  private proc: Bun.Subprocess<"pipe", "ignore", "pipe"> | null = null;
  private rxCount = 0;
  private rxWaiters: Array<() => void> = [];
  private closed = false;
  private readonly bin: string;
  private readonly inRate: number;
  private readonly inChannels: number;
  private readonly bitrateKbps: number;
  private readonly onError: (msg: string) => void;
  private startPromise: Promise<void> | null = null;
  private opChain: Promise<void> = Promise.resolve();
  private lastStderr = "";

  constructor(
    private onRtp: (rtp: RtpPacket) => void,
    opts: { ffmpegBin?: string; inRate?: number; inChannels?: number; bitrateKbps?: number; onError?: (msg: string) => void } = {},
  ) {
    this.bin = resolveFfmpegBin(opts.ffmpegBin);
    this.inRate = opts.inRate && opts.inRate > 0 ? Math.round(opts.inRate) : 48000;
    this.inChannels = opts.inChannels && opts.inChannels > 0 ? Math.round(opts.inChannels) : 1;
    this.bitrateKbps = opts.bitrateKbps ?? 48;
    this.onError = opts.onError ?? ((m) => console.warn("[agent-audio:enc]", m));
  }

  private async ensureUp(): Promise<void> {
    if (this.closed) throw new Error("encoder closed");
    if (this.proc && this.proc.exitCode === null && this.udp) return;
    if (this.startPromise) return this.startPromise;
    this.startPromise = (async () => {
      if (!this.udp) {
        const sock = createSocket("udp4");
        sock.on("error", (e) => this.onError(`udp error (survived): ${e.message}`));
        sock.on("message", (buf) => {
          if (this.closed) return;
          try {
            const rtp = RtpPacket.deSerialize(buf);
            // Only forward Opus RTP packets (ignore RTCP if any arrives on the same port).
            if (rtp.header.payloadType === 111 || (rtp.header.payloadType >= 96 && rtp.header.payloadType <= 127)) {
              rtp.header.payloadType = 111;
              this.rxCount++;
              this.onRtp(rtp);
              if (this.rxWaiters.length) {
                const ws = this.rxWaiters.splice(0);
                for (const w of ws) w();
              }
            }
          } catch {}
        });
        await new Promise<void>((res, rej) => {
          sock.once("error", rej);
          sock.bind(0, "127.0.0.1", () => {
            sock.off("error", rej);
            this.port = (sock.address() as { port: number }).port;
            this.udp = sock;
            res();
          });
        });
        if (this.closed) {
          try { sock.close(); } catch {}
          if (this.udp === sock) this.udp = null;
          return;
        }
      }
      if (this.closed) return;
      this.lastStderr = "";
      const p = Bun.spawn({
        cmd: [
          this.bin, "-hide_banner", "-loglevel", "error",
          "-probesize", "32", "-analyzeduration", "0",
          "-f", "s16le", "-ar", String(this.inRate), "-ac", String(this.inChannels), "-i", "pipe:0",
          "-ar", "48000", "-ac", "1",
          "-c:a", "libopus", "-b:a", `${this.bitrateKbps}k`,
          "-application", "voip", "-frame_duration", "20", "-vbr", "on",
          "-payload_type", "111", "-f", "rtp", `rtp://127.0.0.1:${this.port}`,
        ],
        stdin: "pipe", stdout: "ignore", stderr: "pipe",
      });
      this.proc = p;
      void p.exited.then(() => {
        if (this.proc === p) this.proc = null;
        for (const w of this.rxWaiters.splice(0)) w();
      }).catch(() => {});
      void new Response(p.stderr).text().then((t) => {
        if (t.trim()) {
          this.lastStderr = t.trim().slice(0, 400);
          if (!this.closed) this.onError(this.lastStderr);
        }
      }).catch(() => {});
    })().finally(() => { this.startPromise = null; });
    return this.startPromise;
  }

  /** Serialized encode + drain so overlapping callers never cross-contaminate rxCount waiters.
   *  When `expectedFrames > 0`, appends 60 ms of trailing silence (not counted in `expectedFrames`) to flush
   *  libopus's lookahead + resampler tail so the final ~40 ms never stalls waiting for the next utterance. */
  encodeAndDrain(pcm: Uint8Array, expectedFrames: number, timeoutMs = 2000): Promise<void> {
    const run = this.opChain.then(async () => {
      if (!pcm.byteLength || this.closed) return;
      const base = this.rxCount;
      if (expectedFrames > 0) {
        const padBytes = Math.max(2, Math.round(this.inRate * 0.06)) * this.inChannels * 2;
        const padded = new Uint8Array(pcm.byteLength + padBytes);
        padded.set(pcm, 0);
        await this.writePcm48k(padded);
        await this.drainFrom(base, expectedFrames, timeoutMs);
      } else {
        await this.writePcm48k(pcm);
      }
    });
    this.opChain = run.catch(() => {});
    return run;
  }

  private async writePcm48k(pcm: Uint8Array): Promise<void> {
    if (!pcm.byteLength || this.closed) return;
    await this.ensureUp();
    if (this.closed) return;
    const p = this.proc;
    if (!p || p.exitCode !== null) throw new Error("ffmpeg encoder exited unexpectedly");
    try {
      for (let off = 0; off < pcm.byteLength; off += 16384) {
        const r = p.stdin.write(pcm.subarray(off, off + 16384));
        if (r instanceof Promise) await r;
      }
      await p.stdin.flush();
    } catch (e) {
      if (this.proc === p) { try { p.kill(); } catch {} this.proc = null; }
      throw new Error(`ffmpeg encoder write failed: ${(e as Error).message}`);
    }
  }

  private async drainFrom(baseCount: number, expectedFrames: number, timeoutMs = 2000): Promise<void> {
    if (expectedFrames <= 0) return;
    const target = baseCount + expectedFrames;
    const deadline = Date.now() + timeoutMs;
    while (!this.closed && this.proc && this.proc.exitCode === null && this.rxCount < target) {
      const left = deadline - Date.now();
      if (left <= 0) break;
      await new Promise<void>((res) => {
        const to = setTimeout(() => {
          const i = this.rxWaiters.indexOf(wake);
          if (i >= 0) this.rxWaiters.splice(i, 1);
          res();
        }, Math.min(left, 50));
        const wake = () => { clearTimeout(to); res(); };
        this.rxWaiters.push(wake);
      });
    }
  }

  stderrText(): string { return this.lastStderr; }

  close(): void {
    this.closed = true;
    for (const w of this.rxWaiters.splice(0)) w();
    if (this.proc) {
      try { this.proc.stdin.end(); } catch {}
      try { this.proc.kill(); } catch {}
      this.proc = null;
    }
    if (this.udp) {
      try { this.udp.close(); } catch {}
      this.udp = null;
    }
  }
}

async function bindUdp(port: number): Promise<Socket> {
  const s = createSocket("udp4");
  return await new Promise<Socket>((res, rej) => {
    const onErr = (e: Error) => { try { s.close(); } catch {} rej(e); };
    s.once("error", onErr);
    s.bind(port, "127.0.0.1", () => { s.off("error", onErr); res(s); });
  });
}

/** Probe a free consecutive loopback UDP port pair `(P, P+1)` for RTP + RTCP (ffmpeg's SDP demuxer binds both). */
export async function findFreeUdpPair(
  maxAttempts = 16,
  pickFirst: () => Promise<Socket> = () => bindUdp(0),
): Promise<number> {
  for (let i = 0; i < maxAttempts; i++) {
    const a = await pickFirst();
    const p = (a.address() as { port: number }).port;
    if (p >= 65535) { await new Promise<void>((r) => a.close(() => r())); continue; }
    try {
      const b = await bindUdp(p + 1);
      await new Promise<void>((r) => b.close(() => r()));
      await new Promise<void>((r) => a.close(() => r()));
      return p;
    } catch {
      await new Promise<void>((r) => a.close(() => r()));
    }
  }
  throw new Error("could not find a free loopback UDP port pair for RTP/RTCP");
}

/** Decode incoming Opus RTP packets for one remote speaker into mono PCM16LE at `outRate` Hz via ffmpeg. */
export class FfmpegOpusDecoder {
  private sender: Socket | null = null;
  private proc: Bun.Subprocess<"pipe", "pipe", "pipe"> | null = null;
  private rtpPort = 0;
  private closed = false;
  private gotPcm = false;
  private canSend = false;
  private pendingRtp: Buffer[] = [];
  private ready: Promise<void>;
  private readonly bin: string;

  constructor(
    private outRate: number,
    private onPcm: (pcm: Uint8Array) => void,
    opts: { ffmpegBin?: string; onError?: (msg: string) => void; onExit?: () => void } = {},
  ) {
    this.bin = resolveFfmpegBin(opts.ffmpegBin);
    const onErr = opts.onError ?? ((m) => console.warn("[agent-audio:dec]", m));
    this.ready = this.start(onErr, opts.onExit).catch((e) => {
      if (!this.closed) {
        this.closed = true;
        this.pendingRtp.length = 0;
        if (this.sender) { try { this.sender.close(); } catch {} this.sender = null; }
        onErr(`decoder startup failed: ${(e as Error).message}`);
        opts.onExit?.();
      }
    });
  }

  private async start(onError: (msg: string) => void, onExit?: () => void): Promise<void> {
    if (this.closed) return;
    const MAX_BIND_RETRIES = 5;
    if (!this.sender) {
      this.sender = createSocket("udp4");
      this.sender.on("error", () => {});
    }
    for (let attempt = 0; attempt < MAX_BIND_RETRIES; attempt++) {
      // Probe a free consecutive (P, P+1) UDP pair on loopback: ffmpeg's SDP demuxer binds P (RTP) and P+1 (RTCP).
      this.rtpPort = await findFreeUdpPair();
      if (this.closed) return;
      const port = this.rtpPort;
      const sdp = [
        "v=0",
        "o=- 0 0 IN IP4 127.0.0.1",
        "s=eido-in",
        "c=IN IP4 127.0.0.1",
        "t=0 0",
        `m=audio ${port} RTP/AVP 111`,
        "a=rtpmap:111 opus/48000/2",
        "",
      ].join("\r\n");
      const p = Bun.spawn({
        cmd: [
          this.bin, "-hide_banner", "-loglevel", "error",
          "-protocol_whitelist", "pipe,udp,rtp",
          "-listen_timeout", "86400",
          "-f", "sdp", "-i", "pipe:0",
          "-f", "s16le", "-ar", String(this.outRate), "-ac", "1", "pipe:1",
        ],
        stdin: "pipe", stdout: "pipe", stderr: "pipe",
      });
      this.proc = p;
      const stderrDone = new Response(p.stderr).text().catch(() => "");
      try {
        p.stdin.write(sdp);
        p.stdin.end();
      } catch {}

      // First PCM chunk on stdout proves ffmpeg bound both ports and is decoding; until then keep pendingRtp for retry.
      let attemptGotPcm = false;
      const stdoutDone = (async () => {
        const reader = p.stdout.getReader();
        try {
          while (!this.closed) {
            const { done, value } = await reader.read();
            if (done) break;
            if (value && value.byteLength) {
              if (!this.gotPcm) {
                this.gotPcm = true;
                this.pendingRtp.length = 0;
              }
              attemptGotPcm = true;
              this.onPcm(value);
            }
          }
        } catch {}
      })();

      // Give ffmpeg a brief moment to bind both UDP ports before flushing queued opening packets.
      const exitedEarly = await Promise.race([
        p.exited.then(() => true).catch(() => true),
        new Promise<false>((r) => setTimeout(() => r(false), 45)),
      ]);
      if (this.closed) return;
      if (!exitedEarly) {
        this.canSend = true;
        for (const buf of this.pendingRtp) {
          if (this.closed || this.proc !== p) break;
          try { this.sender?.send(buf, port, "127.0.0.1"); } catch {}
        }
        await p.exited.catch(() => {});
      }
      await stdoutDone;
      if (this.proc === p) this.proc = null;
      this.canSend = false;
      if (this.closed) return;

      const errText = (await stderrDone).trim().slice(0, 300);
      if (!attemptGotPcm && !this.gotPcm && attempt + 1 < MAX_BIND_RETRIES && /address already in use|bind failed/i.test(errText)) {
        continue;
      }
      if (errText && !this.closed) onError(errText);
      if (!this.closed) {
        this.closed = true;
        this.pendingRtp.length = 0;
        if (this.sender) { try { this.sender.close(); } catch {} this.sender = null; }
        onExit?.();
      }
      return;
    }
  }

  feedRtp(rtp: RtpPacket): void {
    if (this.closed) return;
    const buf = rtp.serialize();
    // Normalize payload type to 111 to match the local SDP header.
    if (buf.length >= 2) buf[1] = (buf[1] & 0x80) | 111;
    if (!this.gotPcm) {
      if (this.pendingRtp.length >= 50) this.pendingRtp.shift();
      this.pendingRtp.push(buf);
    }
    if (this.canSend && this.sender && this.rtpPort) {
      try { this.sender.send(buf, this.rtpPort, "127.0.0.1"); } catch {}
    }
    void this.ready;
  }

  isAlive(): boolean {
    return !this.closed;
  }

  close(): void {
    this.closed = true;
    this.canSend = false;
    this.pendingRtp.length = 0;
    if (this.sender) { try { this.sender.close(); } catch {} this.sender = null; }
    if (this.proc) { try { this.proc.kill("SIGKILL"); } catch {} this.proc = null; }
  }
}
