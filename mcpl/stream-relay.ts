/**
 * Streams in-flight `say` tool input into the world as an ephemeral `caption`
 * presence bubble over the body's head (#33). Never writes to the world log.
 *
 * Implements **MCPL RFC-017** (`tools/input/chunk`, `tools/input/abort`, paired
 * `tools/call` `_meta["mcpl/toolCallId"]`) with zero text matching:
 * - Each `say` stream gets a monotonic per-speaker utterance ID starting at 1.
 * - While a stream is open (before `last: true`), chunks coalesce under server
 *   rate limits and a silence watchdog (`STREAM_OVERDUE_MS = 15s`) guards against
 *   abandoned streams. Starting another `toolCallId` while the prior stream never
 *   sent `last: true` supersedes and aborts the prior stream.
 * - On `last: true` (RFC-017 §4.5), the stream moves quietly into `awaitingCall`
 *   with a longer call-arrival watchdog (`STREAM_CALL_WAIT_MS = 60s`), so a
 *   multi-`say` turn can stream a second `say` immediately without emitting a
 *   false `"aborted"` seam on the first.
 * - Chunks arriving for a `toolCallId` that already timed out (§4.1), aborted,
 *   received `last: true`, or committed are dropped rather than resurrecting a
 *   fragment bubble.
 * - When `tools/call` arrives carrying `_meta["mcpl/toolCallId"]`, it consumes
 *   the paired `utt` (even if the stream timed out earlier, per RFC-017 §3.4 so
 *   late calls still commit and swap the bubble by ID). A duplicate `tools/call`
 *   with an already-committed `toolCallId` is detected via `isCommitted()`.
 */

export type CaptionState = "streaming" | "aborted";

/** What the relay signals through: the body the host's stream belongs to. */
export interface StreamBody {
  caption(text: string, utt: number, state?: CaptionState, opts?: { last?: boolean }): void;
}

export interface ToolInputChunkParams {
  toolCallId?: unknown;
  name?: unknown;
  index?: unknown;
  argument?: unknown;
  delta?: unknown;
  last?: unknown;
  arguments?: unknown;
}

export interface ToolInputAbortParams {
  toolCallId?: unknown;
  name?: unknown;
}

/** Coalescing cadence for in-flight bubble updates (≤ ~8.3/s, safely under server CAPTION_RATE 10/s). */
export const STREAM_CADENCE_MS = 120;
/** Mid-stream silence watchdog (before `last: true`): abandoned stream closes cleanly as `aborted`. */
export const STREAM_OVERDUE_MS = 15_000;
/** Post-`last` wait watchdog (RFC-017 §4.5): wait longer for the paired `tools/call` before timing out. */
export const STREAM_CALL_WAIT_MS = 60_000;
/** Matches server `LIMITS.CAPTION_LEN` (surrogate-safe cut). */
export const STREAM_MAX_CHARS = 500;

function sliceSafe(text: string, max: number): string {
  if (text.length <= max) return text;
  const end = /[\uD800-\uDBFF]/.test(text[max - 1]!) ? max - 1 : max;
  return text.slice(0, end);
}

interface ActiveStream {
  id: string;
  utt: number;
  body: StreamBody;
  lastIndex: number;
  raw: string;
  text: string;
  shown: boolean;
  lastSentText: string;
  lastSentAt: number;
  dirty: boolean;
  flushTimer: ReturnType<typeof setTimeout> | null;
  overdueTimer: ReturnType<typeof setTimeout> | null;
}

interface AwaitingStream {
  id: string;
  utt: number;
  body: StreamBody;
  timer: ReturnType<typeof setTimeout> | null;
}

function capSet(set: Set<string>, id: string, limit: number): void {
  set.delete(id);
  set.add(id);
  if (set.size > limit) {
    const oldest = set.values().next().value;
    if (oldest !== undefined) set.delete(oldest);
  }
}

export class StreamRelay {
  private current: ActiveStream | null = null;
  /** Streams that received `last: true` and are waiting quietly for their paired `tools/call` (RFC-017 §4.5). */
  private awaitingCall = new Map<string, AwaitingStream>();
  /** Remembered `toolCallId -> utt` for timed-out streams: chunks are dropped (§4.1), late `tools/call` reconciles (§3.4). */
  private timedOutTools = new Map<string, number>();
  /** Committed `toolCallId`s: duplicate `tools/call` commits once and late chunks are dropped. */
  private committedTools = new Set<string>();
  /** Closed `toolCallId`s (aborted, superseded, or consumed by a call): late chunks are dropped. */
  private closedTools = new Set<string>();
  /** Per-speaker monotonic utterance counter starting at 1 (S7). */
  private nextUtt = 0;

  constructor(
    private readonly cadenceMs = STREAM_CADENCE_MS,
    private readonly overdueMs = STREAM_OVERDUE_MS,
    private readonly maxChars = STREAM_MAX_CHARS,
    private readonly now: () => number = () => performance.now(),
    private readonly callWaitMs = STREAM_CALL_WAIT_MS,
  ) {}

  private clearTimers(s: ActiveStream): void {
    if (s.flushTimer) { clearTimeout(s.flushTimer); s.flushTimer = null; }
    if (s.overdueTimer) { clearTimeout(s.overdueTimer); s.overdueTimer = null; }
  }

  private rememberTimedOutTool(id: string, utt: number): void {
    this.timedOutTools.delete(id);
    this.timedOutTools.set(id, utt);
    if (this.timedOutTools.size > 32) {
      const oldest = this.timedOutTools.keys().next().value;
      if (oldest !== undefined) this.timedOutTools.delete(oldest);
    }
  }

  private abortStream(s: ActiveStream, rememberTimedOut = false): void {
    this.clearTimers(s);
    if (this.current === s) this.current = null;
    if (rememberTimedOut) {
      if (s.shown) this.rememberTimedOutTool(s.id, s.utt);
      else capSet(this.closedTools, s.id, 64);
    } else {
      capSet(this.closedTools, s.id, 64);
    }
    if (s.shown) {
      // Empty text: each listener already holds what it saw, so latecomers never receive un-heard text.
      s.body.caption("", s.utt, "aborted");
    }
  }

  private armOverdue(s: ActiveStream): void {
    if (s.overdueTimer) clearTimeout(s.overdueTimer);
    s.overdueTimer = setTimeout(() => {
      s.overdueTimer = null;
      if (this.current === s) this.abortStream(s, true);
    }, this.overdueMs);
  }

  private parkAwaiting(s: ActiveStream): void {
    this.clearTimers(s);
    if (this.current === s) this.current = null;
    if (!s.shown) {
      // Whitespace-only final stream: mark closed so a later chunk cannot revive it.
      capSet(this.closedTools, s.id, 64);
      return;
    }
    const entry: AwaitingStream = {
      id: s.id,
      utt: s.utt,
      body: s.body,
      timer: setTimeout(() => {
        entry.timer = null;
        if (this.awaitingCall.get(s.id) !== entry) return;
        this.awaitingCall.delete(s.id);
        this.rememberTimedOutTool(entry.id, entry.utt);
        entry.body.caption("", entry.utt, "aborted");
      }, this.callWaitMs),
    };
    this.awaitingCall.set(s.id, entry);
    if (this.awaitingCall.size > 16) {
      const oldest = this.awaitingCall.values().next().value as AwaitingStream | undefined;
      if (oldest) {
        if (oldest.timer) clearTimeout(oldest.timer);
        this.awaitingCall.delete(oldest.id);
        this.rememberTimedOutTool(oldest.id, oldest.utt);
        oldest.body.caption("", oldest.utt, "aborted");
      }
    }
  }

  private sendChunk(s: ActiveStream, now: number, last = false): void {
    if (!s.text) return;
    s.dirty = false;
    s.shown = true;
    s.lastSentText = s.text;
    s.lastSentAt = now;
    s.body.caption(s.text, s.utt, "streaming", last ? { last: true } : undefined);
  }

  /** Handle MCPL RFC-017 `tools/input/chunk` for `say`'s `text` argument. */
  toolChunk(params: ToolInputChunkParams, body: StreamBody, onFirstText?: () => void): void {
    const toolCallId = typeof params?.toolCallId === "string" ? params.toolCallId : "";
    const name = typeof params?.name === "string" ? params.name : "";
    const argument = typeof params?.argument === "string" ? params.argument : "";
    const index = typeof params?.index === "number" ? params.index : NaN;
    const delta = typeof params?.delta === "string" ? params.delta : null;
    if (!toolCallId || name !== "say" || argument !== "text" || !Number.isInteger(index) || index < 0 || delta === null) return;
    // RFC-017 §4.1 & SHOULD 3: never resurrect a timed-out, aborted, already-finished, or committed toolCallId.
    if (this.timedOutTools.has(toolCallId) || this.committedTools.has(toolCallId) || this.closedTools.has(toolCallId) || this.awaitingCall.has(toolCallId)) return;

    const isLast = params.last === true;
    const now = this.now();
    let s = this.current;
    if (!s || s.id !== toolCallId) {
      // Only a stream still open WITHOUT `last: true` is superseded with an abort seam.
      if (s) this.abortStream(s, false);
      s = {
        id: toolCallId,
        utt: ++this.nextUtt,
        body,
        lastIndex: -1,
        raw: "",
        text: "",
        shown: false,
        lastSentText: "",
        lastSentAt: 0,
        dirty: false,
        flushTimer: null,
        overdueTimer: null,
      };
      this.current = s;
    } else {
      s.body = body;
    }

    if (index <= s.lastIndex) return;
    s.lastIndex = index;

    if (delta && s.raw.length < this.maxChars * 2) s.raw += delta;
    s.text = sliceSafe(s.raw.trimStart(), this.maxChars);

    if (s.text) {
      if (!s.shown) {
        onFirstText?.();
        this.sendChunk(s, now, isLast);
      } else if (isLast || s.text !== s.lastSentText) {
        const elapsed = now - s.lastSentAt;
        if (isLast || elapsed >= this.cadenceMs) {
          if (s.flushTimer) { clearTimeout(s.flushTimer); s.flushTimer = null; }
          this.sendChunk(s, now, isLast);
        } else {
          s.dirty = true;
          if (!s.flushTimer) {
            s.flushTimer = setTimeout(() => {
              s.flushTimer = null;
              if (this.current === s && s.dirty) this.sendChunk(s, this.now(), false);
            }, Math.max(1, this.cadenceMs - elapsed));
          }
        }
      }
    }

    if (isLast) {
      // Quietly move to awaitingCall (no aborted seam; longer callWaitMs timer) so a second `say` in this turn can start cleanly.
      this.parkAwaiting(s);
    } else if (s.text) {
      this.armOverdue(s);
    }
  }

  /** Handle MCPL RFC-017 `tools/input/abort`: end that stream without committing any durable say. */
  toolAbort(params: ToolInputAbortParams): void {
    const toolCallId = typeof params?.toolCallId === "string" ? params.toolCallId : "";
    if (!toolCallId) return;
    capSet(this.closedTools, toolCallId, 64);
    this.timedOutTools.delete(toolCallId);
    const s = this.current;
    if (s && s.id === toolCallId) {
      this.abortStream(s, false);
      return;
    }
    const awaiting = this.awaitingCall.get(toolCallId);
    if (awaiting) {
      if (awaiting.timer) clearTimeout(awaiting.timer);
      this.awaitingCall.delete(toolCallId);
      awaiting.body.caption("", awaiting.utt, "aborted");
    }
  }

  /** Has this `toolCallId` already committed a durable `say`? Duplicate calls commit once. */
  isCommitted(toolCallId: string): boolean {
    return !!toolCallId && this.committedTools.has(toolCallId);
  }

  /** Record a committed `toolCallId` so duplicate `tools/call` commits once and late chunks drop. */
  markCommitted(toolCallId: string): void {
    if (!toolCallId) return;
    capSet(this.committedTools, toolCallId, 64);
    capSet(this.closedTools, toolCallId, 64);
  }

  /** Consume a streamed `say` when its paired `tools/call` arrives (`_meta["mcpl/toolCallId"]`).
   *  Returns the stream's `utt` (even if the stream already timed out per RFC-017 §3.4 so the late call still commits
   *  and swaps the bubble by ID), or `null` for an ordinary non-streamed call. Also closes the id against post-call chunks. */
  consumeToolCall(toolCallId: string): number | null {
    if (!toolCallId) return null;
    capSet(this.closedTools, toolCallId, 64);
    const s = this.current;
    if (s && s.id === toolCallId) {
      this.clearTimers(s);
      this.current = null;
      return s.shown ? s.utt : null;
    }
    const awaiting = this.awaitingCall.get(toolCallId);
    if (awaiting) {
      if (awaiting.timer) clearTimeout(awaiting.timer);
      this.awaitingCall.delete(toolCallId);
      return awaiting.utt;
    }
    const timedOutUtt = this.timedOutTools.get(toolCallId);
    if (timedOutUtt !== undefined) {
      this.timedOutTools.delete(toolCallId);
      return timedOutUtt;
    }
    return null;
  }

  /** Stop any active or awaiting streams on disconnect, travel, leave, or grant revocation. */
  stop(reason: "abort" | "silent" = "abort"): void {
    const s = this.current;
    if (s) {
      if (reason === "abort") this.abortStream(s, false);
      else { this.clearTimers(s); this.current = null; }
    }
    for (const entry of this.awaitingCall.values()) {
      if (entry.timer) clearTimeout(entry.timer);
      if (reason === "abort") entry.body.caption("", entry.utt, "aborted");
    }
    this.awaitingCall.clear();
    this.timedOutTools.clear();
    this.committedTools.clear();
    this.closedTools.clear();
  }

  get active(): boolean {
    return this.current !== null || this.awaitingCall.size > 0;
  }
}
