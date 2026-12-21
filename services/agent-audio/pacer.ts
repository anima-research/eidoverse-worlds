/**
 * Drift-free wall-clock Opus RTP pacer (20 ms / 960 samples @ 48 kHz).
 *
 * Learned from eido-agent-sidecar (Hesperus, 2026-08-10):
 *   - ffmpeg `-re` bursts at 222-342 pkt/s on short clips, overflowing receivers' jitter buffers.
 *   - A plain 20 ms setInterval drifts slow (~21-25 ms/tick), making WebRTC NetEQ stretch words.
 *   - Solution: tick fast (5 ms) and schedule each RTP packet against an absolute monotonic clock
 *     derived from its 48 kHz RTP timestamp, rebasing cleanly after silence (> 2 s gap).
 *
 * Also supports:
 *   - Utterance completion markers (`mark(fn)`), firing ONLY after every packet queued before the
 *     marker has actually been emitted — never early, and cancelled on `clear()` (barge-in).
 *   - `onActiveChange(speaking)` so the caller can drive the avatar's `mic`/`off` cue honestly.
 */
import type { RtpPacket } from "werift";

export const OPUS_CLOCK_HZ = 48000;
export const OPUS_FRAME_SAMPLES = 960; // 20 ms @ 48 kHz
const REBASE_GAP_MS = 100;
const TICK_MS = 5;
const IDLE_LINGER_MS = 250;

type QueueItem =
  | { kind: "rtp"; rtp: RtpPacket; samples: number }
  | { kind: "mark"; fn: (allDelivered: boolean) => void };

export class RtpPacer {
  private queue: QueueItem[] = [];
  private timer: ReturnType<typeof setInterval> | null = null;
  private idleTimer: ReturnType<typeof setTimeout> | null = null;
  private baseWall = 0;
  private baseTs = 0;
  private active = false;
  private segmentFailed = false;
  private segmentEmitted = 0;
  private now: () => number;

  constructor(
    private emit: (rtp: RtpPacket) => boolean | void,
    private opts: {
      onActiveChange?: (active: boolean) => void;
      now?: () => number;
      tickMs?: number;
    } = {},
  ) {
    this.now = opts.now ?? (() => performance.now());
  }

  /** Enqueue one Opus RTP packet (default 20 ms = 960 samples @ 48 kHz). */
  enqueue(rtp: RtpPacket, samples = OPUS_FRAME_SAMPLES): void {
    this.queue.push({ kind: "rtp", rtp, samples });
    this.ensureTimer();
  }

  /** Run `fn(allDelivered)` once every RTP packet enqueued before this marker has aired. Cancelled by `clear()`. */
  mark(fn: (allDelivered: boolean) => void): void {
    if (!this.queue.some((q) => q.kind === "rtp")) {
      const ok = !this.segmentFailed && this.segmentEmitted > 0;
      this.segmentFailed = false;
      this.segmentEmitted = 0;
      try { fn(ok); } catch {}
      return;
    }
    this.queue.push({ kind: "mark", fn });
    this.ensureTimer();
  }

  /** Barge-in / flush: immediately drop all queued audio and cancel pending utterance attest markers. */
  clear(): number {
    let dropped = 0;
    for (const item of this.queue) if (item.kind === "rtp") dropped++;
    this.queue.length = 0;
    this.baseWall = 0;
    this.baseTs = 0;
    this.segmentFailed = false;
    this.segmentEmitted = 0;
    this.setActive(false);
    return dropped;
  }

  /** Approximate queued audio duration in ms. */
  queuedMs(): number {
    let samples = 0;
    for (const item of this.queue) if (item.kind === "rtp") samples += item.samples;
    return Math.round((samples / OPUS_CLOCK_HZ) * 1000);
  }

  isSpeaking(): boolean { return this.active; }

  /** Step the pacer once (exposed for deterministic fake-clock tests). */
  step(): number {
    let sent = 0;
    const t = this.now();
    while (this.queue.length > 0) {
      const head = this.queue[0];
      if (head.kind === "mark") {
        this.queue.shift();
        const ok = !this.segmentFailed && this.segmentEmitted > 0;
        this.segmentFailed = false;
        this.segmentEmitted = 0;
        try { head.fn(ok); } catch {}
        continue;
      }
      const ts = head.rtp.header.timestamp >>> 0;
      const deltaSamples = (ts - this.baseTs) >>> 0;
      // Unsigned 32-bit wrap-safe diff: treat > 2^31 as backward/restarted stream and rebase.
      const forward = deltaSamples < 0x80000000;
      const scheduled = this.baseWall + (deltaSamples / OPUS_CLOCK_HZ) * 1000;
      if (!this.baseWall || !forward || (t - scheduled) > REBASE_GAP_MS) {
        this.baseWall = t;
        this.baseTs = ts;
      }
      const due = this.baseWall + (((ts - this.baseTs) >>> 0) / OPUS_CLOCK_HZ) * 1000;
      if (t + 0.5 < due) break;
      this.queue.shift();
      const delivered = this.emit(head.rtp) !== false;
      if (delivered) {
        this.segmentEmitted++;
        this.setActive(true);
        sent++;
      } else {
        this.segmentFailed = true;
      }
    }
    if (this.queue.length === 0) {
      this.stopTimer();
      this.scheduleIdle();
    }
    return sent;
  }

  close(): void {
    this.clear();
    this.stopTimer();
    if (this.idleTimer) { clearTimeout(this.idleTimer); this.idleTimer = null; }
  }

  private setActive(on: boolean): void {
    if (on && this.idleTimer) { clearTimeout(this.idleTimer); this.idleTimer = null; }
    if (this.active === on) return;
    this.active = on;
    if (!on) { this.baseWall = 0; this.baseTs = 0; }
    try { this.opts.onActiveChange?.(on); } catch {}
  }

  private scheduleIdle(): void {
    if (!this.active || this.idleTimer) return;
    this.idleTimer = setTimeout(() => {
      this.idleTimer = null;
      if (this.queue.length === 0) this.setActive(false);
    }, IDLE_LINGER_MS);
  }

  private ensureTimer(): void {
    if (this.timer) return;
    this.step();
    if (this.queue.length > 0 && !this.timer) {
      this.timer = setInterval(() => this.step(), this.opts.tickMs ?? TICK_MS);
    }
  }

  private stopTimer(): void {
    if (this.timer) { clearInterval(this.timer); this.timer = null; }
  }
}
