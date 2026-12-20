/**
 * Door-side voice floor & barge-in stop (voice-floor build step 1).
 *
 * Tracks the agent's queued/playing TTS utterances (`speak {seq, utt, text}`) independently of
 * whether an inference turn is still running (AU1: turn already ended, audio still playing -> stops,
 * zero host abort calls).
 *
 * On addressed speech while an utterance is playing/queued or streaming:
 *  1. If audio is playing/queued, sends `{ type: "hush", utt, flush: true }` to the media sidecar and
 *     flushes the playback queue (no spurious `hush` when only a pre-commit streaming bubble was aborted).
 *  2. Ends the head bubble as `aborted` (`caption("", utt, "aborted")`, #514's lifecycle).
 *  3. Formats a strictly quoted, control-char-sanitized notice (`you were interrupted after: '…'`) and
 *     queues it so it ALSO rides on the agent's next MCPL `tools/call` result.
 */
import type { StreamBody } from "./stream-relay.ts";
import { graphemeList } from "../shared/text.js";

export interface QueuedUtterance {
  utt: number;
  seq: number;
  text: string;
  /** Partial spoken text reported by the media sidecar (`{ type: "progress", utt, heard }`), if any. */
  heardText: string;
}

export interface InterruptionEvent {
  utt: number;
  by: string;
  heard: string;
  flushed: number;
  notice: string;
}

const MAX_QUEUE = 64;
const MAX_NOTICE_CHARS = 180;
const MAX_PROGRESS_CHARS = MAX_NOTICE_CHARS * 2;
const MAX_PENDING_NOTICES = 4;

/** Strip control chars/line separators and replace single quotes with typographic apostrophe so listener-heard
 *  text stays strictly inside its single-quoted prose span and can never break out as protocol rows.
 *  Uses grapheme boundaries (never splitting emoji/surrogate pairs) and keeps the TAIL on long lines
 *  so the agent sees where the interruption actually landed. */
export function quoteHeard(text: string): string {
  const clean = String(text ?? "")
    .replace(/[\x00-\x1f\x7f\u2028\u2029]+/g, " ")
    .replace(/'/g, "\u2019")
    .replace(/\s+/g, " ")
    .trim();
  if (!clean) return "(before anything aired)";
  const gs = graphemeList(clean);
  if (gs.length <= MAX_NOTICE_CHARS) return clean;
  return `…${gs.slice(-(MAX_NOTICE_CHARS - 1)).join("").trimStart()}`;
}

export class VoiceFloor {
  private queue: QueuedUtterance[] = [];
  private pendingToolNotices: string[] = [];
  private nextFloorUtt = 100_000;
  /** Agent-owned gate option (default on for voice; future settings surface can toggle it). */
  interruptible = true;

  /** Allocate a monotonic utterance ID for non-streamed says without disturbing StreamRelay's sequence. */
  allocUtt(): number {
    return ++this.nextFloorUtt;
  }

  constructor(
    private readonly sendMedia: (frame: Record<string, unknown>) => void,
    private readonly getBody: () => StreamBody | null,
    private readonly abortStream: () => { utt: number; text: string } | null = () => null,
  ) {}

  /** Currently playing/queued utterances (read-only snapshot for tests/diagnostics). */
  get active(): readonly QueuedUtterance[] {
    return this.queue;
  }

  /** Enqueue a committed `say` utterance for media playback and send `speak {seq, utt, text}` to the sidecar. */
  enqueue(item: { utt: number; seq: number; text: string }): void {
    const text = String(item.text ?? "");
    this.queue.push({ utt: item.utt, seq: item.seq, text, heardText: "" });
    while (this.queue.length > MAX_QUEUE) this.queue.shift();
    this.sendMedia({ type: "speak", seq: item.seq, utt: item.utt, text });
  }

  /** Sidecar reported partial spoken text for an airing utterance (`{ type: "progress", utt, heard }`). */
  noteProgress(utt: number, heard: string): void {
    const entry = this.queue.find((q) => q.utt === utt);
    if (entry && typeof heard === "string") {
      const gs = graphemeList(heard);
      entry.heardText = gs.length <= MAX_PROGRESS_CHARS ? heard : gs.slice(-MAX_PROGRESS_CHARS).join("");
    }
  }

  /** Sidecar finished airing an utterance (`aired` by seq or `done` by utt). */
  noteAired(seqOrUtt: { seq?: number; utt?: number }): void {
    const idx = this.queue.findIndex((q) =>
      (typeof seqOrUtt.seq === "number" && q.seq === seqOrUtt.seq)
      || (typeof seqOrUtt.utt === "number" && q.utt === seqOrUtt.utt));
    if (idx >= 0) this.queue.splice(idx, 1);
  }

  /**
   * Called ONLY when the addressee slot (`judgeAddressee`) decides incoming speech is addressed to this agent.
   * Stops active playback, flushes queued clips, aborts the head bubble, and records the interruption notice
   * for both channel delivery and the next MCPL `tools/call` result. Returns null if nothing was airing/streaming.
   */
  onAddressedSpeech(by: string): InterruptionEvent | null {
    if (!this.interruptible) return null;
    const streaming = this.abortStream();
    const head = this.queue[0] ?? null;
    if (!head && !streaming) return null;

    const utt = head ? head.utt : streaming!.utt;
    const flushed = this.queue.length;
    const hasConfirmedProgress = head ? !!head.heardText.trim() : true;
    const rawHeard = head
      ? (head.heardText.trim() ? head.heardText : head.text)
      : streaming!.text;
    const heard = quoteHeard(rawHeard);

    this.queue.length = 0;
    if (head) {
      this.sendMedia({ type: "hush", utt, flush: true });
    }
    // End the head bubble as `aborted` (#514's lifecycle). If `abortStream()` already sent aborted for `streaming.utt`,
    // only emit caption abort when `head` is the active utterance (or differs from `streaming`).
    if (!streaming || streaming.utt !== utt) {
      this.getBody()?.caption("", utt, "aborted");
    }

    const verb = hasConfirmedProgress ? "after" : "while saying";
    const extraQueued = Math.max(0, flushed - 1);
    const tail = extraQueued > 0
      ? ` (${extraQueued} more queued line${extraQueued === 1 ? "" : "s"} not spoken)`
      : "";
    const notice = `you were interrupted ${verb}: '${heard}'${tail}`;
    this.pendingToolNotices.push(notice);
    while (this.pendingToolNotices.length > MAX_PENDING_NOTICES) this.pendingToolNotices.shift();
    return { utt, by, heard, flushed, notice };
  }

  /** Drain pending interruption notices to attach to the agent's next MCPL `tools/call` result. */
  takeToolNotices(): string[] {
    if (!this.pendingToolNotices.length) return [];
    return this.pendingToolNotices.splice(0, this.pendingToolNotices.length);
  }

  /** Clear playback queue only (e.g., when media sidecar disconnects), preserving unread tool notices. */
  clearQueue(): void {
    this.queue.length = 0;
  }

  /** Clear queue and pending notices on disconnect, leave, or travel. */
  reset(): void {
    this.queue.length = 0;
    this.pendingToolNotices.length = 0;
  }
}
