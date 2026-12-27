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
 *   - `FfmpegOpusDecoder`: lazy per-speaker ffmpeg Ogg/Opus->PCM16LE decoder fed directly over
 *     stdin (zero loopback UDP ports; reaped on speaker silence/departure) so STT / Live API
 *     consumers receive clean mono PCM16LE at their chosen sample rate (default 16 kHz) without
 *     linking native C++ Opus.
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

// Ogg (RFC 3533) + OggOpus (RFC 7845) framing for feeding raw Opus RTP payloads directly to ffmpeg's stdin.
const OGG_CRC_TABLE = new Uint32Array(256).map((_, i) => {
  let r = i << 24;
  for (let k = 0; k < 8; k++) r = (r & 0x80000000) ? ((r << 1) ^ 0x04c11db7) : (r << 1);
  return r >>> 0;
});

function oggCrc(buf: Uint8Array): number {
  let c = 0;
  for (let i = 0; i < buf.length; i++) c = ((c << 8) ^ OGG_CRC_TABLE[((c >>> 24) ^ buf[i]!) & 0xff]!) >>> 0;
  return c;
}

function oggPage(seq: number, data: Uint8Array, granule: bigint, flags = 0): Buffer {
  const segs: number[] = [];
  let n = data.length;
  while (n >= 255) { segs.push(255); n -= 255; }
  segs.push(n);
  const hdr = Buffer.alloc(27 + segs.length);
  hdr.write("OggS", 0);
  hdr[5] = flags;
  hdr.writeBigUInt64LE(granule, 6);
  hdr.writeUInt32LE(1, 14); // stream serial
  hdr.writeUInt32LE(seq >>> 0, 18);
  hdr[26] = segs.length;
  hdr.set(segs, 27);
  const page = Buffer.concat([hdr, data]);
  page.writeUInt32LE(oggCrc(page), 22);
  return page;
}

const OPUS_HEAD = (() => {
  const b = Buffer.alloc(19);
  b.write("OpusHead", 0);
  b[8] = 1; // version
  b[9] = 2; // channels (Opus frames self-describe mono/stereo; ffmpeg downmixes to -ac 1)
  b.writeUInt16LE(0, 10); // pre-skip
  b.writeUInt32LE(48000, 12); // input sample rate
  return b;
})();

const OPUS_TAGS = Buffer.concat([Buffer.from("OpusTags"), Buffer.from([1, 0, 0, 0, 101, 0, 0, 0, 0])]);

/** Decode incoming Opus RTP packets for one remote speaker into mono PCM16LE at `outRate` Hz via ffmpeg stdin (Ogg). */
export class FfmpegOpusDecoder {
  private proc: Bun.Subprocess<"pipe", "pipe", "pipe"> | null = null;
  private closed = false;
  private oggSeq = 0;
  private granule = 0n;
  private lastSsrc: number | null = null;
  private lastSeq: number | null = null;
  private lastTs: number | null = null;
  private badSeq: number | null = null;
  private badPkt: { seq: number; ts: number; payload: Uint8Array } | null = null;
  private reorder = new Map<number, { seq: number; ts: number; payload: Uint8Array }>();
  private reorderTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly bin: string;

  constructor(
    private outRate: number,
    private onPcm: (pcm: Uint8Array) => void,
    opts: { ffmpegBin?: string; onError?: (msg: string) => void; onExit?: () => void } = {},
  ) {
    this.bin = resolveFfmpegBin(opts.ffmpegBin);
    const onErr = opts.onError ?? ((m) => console.warn("[agent-audio:dec]", m));
    this.start(onErr, opts.onExit);
  }

  private writeOgg(data: Uint8Array, granule: bigint, flags = 0): void {
    const p = this.proc;
    if (this.closed || !p || p.exitCode !== null) return;
    try {
      const r = p.stdin.write(oggPage(this.oggSeq++, data, granule, flags));
      if (r instanceof Promise) r.catch(() => {});
      const f = p.stdin.flush();
      if (f instanceof Promise) f.catch(() => {});
    } catch {}
  }

  private emitFrame(seq: number, ts: number, payload: Uint8Array): void {
    const tsDelta = this.lastTs === null ? OPUS_FRAME_SAMPLES : ((ts - this.lastTs) >>> 0);
    const step = tsDelta > 0 && tsDelta <= 480000 ? tsDelta : OPUS_FRAME_SAMPLES;
    this.lastSeq = seq;
    this.lastTs = ts;
    this.granule += BigInt(step);
    this.writeOgg(payload, this.granule, 0);
  }

  private drainConsecutive(): void {
    while (this.lastSeq !== null) {
      const next = (this.lastSeq + 1) & 0xffff;
      const hit = this.reorder.get(next);
      if (!hit) break;
      this.reorder.delete(next);
      this.emitFrame(hit.seq, hit.ts, hit.payload);
    }
    if (this.reorder.size === 0 && this.reorderTimer) {
      clearTimeout(this.reorderTimer);
      this.reorderTimer = null;
    }
  }

  private flushReorder(): void {
    if (this.reorderTimer) { clearTimeout(this.reorderTimer); this.reorderTimer = null; }
    if (this.closed || this.reorder.size === 0) { this.reorder.clear(); return; }
    const base = this.lastSeq ?? 0;
    const items = [...this.reorder.values()].sort((a, b) => ((a.seq - base) & 0xffff) - ((b.seq - base) & 0xffff));
    this.reorder.clear();
    for (const it of items) this.emitFrame(it.seq, it.ts, it.payload);
  }

  private start(onError: (msg: string) => void, onExit?: () => void): void {
    const p = Bun.spawn({
      cmd: [
        this.bin, "-hide_banner", "-loglevel", "error",
        "-fflags", "nobuffer", "-probesize", "32", "-analyzeduration", "0",
        "-f", "ogg", "-i", "pipe:0",
        "-f", "s16le", "-ar", String(this.outRate), "-ac", "1", "-flush_packets", "1", "pipe:1",
      ],
      stdin: "pipe", stdout: "pipe", stderr: "pipe",
    });
    this.proc = p;
    const stderrDone = new Response(p.stderr).text().catch(() => "");
    this.writeOgg(OPUS_HEAD, 0n, 2); // BOS
    this.writeOgg(OPUS_TAGS, 0n, 0);

    void (async () => {
      const reader = p.stdout.getReader();
      try {
        while (!this.closed) {
          const { done, value } = await reader.read();
          if (done) break;
          if (value && value.byteLength) this.onPcm(value);
        }
      } catch {}
    })();

    void p.exited.then(async () => {
      if (this.proc === p) this.proc = null;
      const errText = (await stderrDone).trim().slice(0, 300);
      if (errText && !this.closed) onError(errText);
      if (!this.closed) {
        this.closed = true;
        if (this.reorderTimer) { clearTimeout(this.reorderTimer); this.reorderTimer = null; }
        this.reorder.clear();
        onExit?.();
      }
    }).catch(() => {});
  }

  feedRtp(rtp: RtpPacket): void {
    if (this.closed || !this.proc) return;
    const payload = rtp.payload;
    if (!payload.byteLength || payload.byteLength > 65025) return;
    const { ssrc, sequenceNumber: seq, timestamp: ts } = rtp.header;
    if (this.lastSsrc !== null && ssrc !== this.lastSsrc) {
      this.flushReorder();
      this.lastSeq = null;
      this.lastTs = null;
      this.badSeq = null;
      this.badPkt = null;
    }
    this.lastSsrc = ssrc;

    if (this.lastSeq === null) {
      this.emitFrame(seq, ts, payload);
      return;
    }

    const seqDelta = (seq - this.lastSeq) & 0xffff;
    if (seqDelta === 0) return; // exact duplicate

    // Outside normal forward window (late packet or sender sequence restart under the same SSRC):
    // RFC 3550 two-consecutive-packet resync prevents permanent deafness after an encoder restart.
    if (seqDelta > 3000) {
      if (this.badSeq !== null && seq === ((this.badSeq + 1) & 0xffff)) {
        const first = this.badPkt;
        this.badSeq = null;
        this.badPkt = null;
        this.flushReorder();
        this.lastSeq = null;
        this.lastTs = null;
        if (first) this.emitFrame(first.seq, first.ts, first.payload);
        this.emitFrame(seq, ts, payload);
        return;
      }
      this.badSeq = seq;
      this.badPkt = { seq, ts, payload };
      return;
    }

    this.badSeq = null;
    this.badPkt = null;

    if (seqDelta === 1) {
      this.emitFrame(seq, ts, payload);
      this.drainConsecutive();
      return;
    }

    // Small forward gap (2..8): hold briefly (25 ms) so a swapped neighbor can arrive in order.
    if (seqDelta <= 8 && this.reorder.size < 8) {
      if (!this.reorder.has(seq)) this.reorder.set(seq, { seq, ts, payload });
      if (!this.reorderTimer) {
        this.reorderTimer = setTimeout(() => { this.reorderTimer = null; this.flushReorder(); }, 25);
      }
      return;
    }

    this.flushReorder();
    this.emitFrame(seq, ts, payload);
  }

  isAlive(): boolean {
    return !this.closed && this.proc !== null && this.proc.exitCode === null;
  }

  close(): void {
    this.closed = true;
    if (this.reorderTimer) { clearTimeout(this.reorderTimer); this.reorderTimer = null; }
    this.reorder.clear();
    if (this.proc) {
      try { this.proc.stdin.end(); } catch {}
      try { this.proc.kill("SIGKILL"); } catch {}
      this.proc = null;
    }
  }
}
