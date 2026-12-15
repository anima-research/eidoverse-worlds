/**
 * Streams in-flight speech into the world as an ephemeral `caption` presence
 * bubble over the body's head (#33). Never writes to the world log.
 *
 * Supports two MCPL streaming surfaces cleanly without text matching:
 * 1. **MCPL RFC-017 (`tools/input/chunk`, `tools/input/abort`, `tools/call` `_meta["mcpl/toolCallId"]`)**:
 *    Streams the `say` tool's `text` argument as the model writes it. Every
 *    stream ends once — either `tools/call` commits the durable `say` carrying
 *    the paired `utt` ID (swapping the bubble by ID; even if the stream timed
 *    out earlier, RFC-017 §3.4 requires the late call to still commit and
 *    reconcile), or `tools/input/abort` / disconnect / idle timeout emits one
 *    empty-text `caption("", utt, "aborted")` seam.
 * 2. **MCPL §14.3 (`channels/outgoing/chunk`, `channels/outgoing/complete`)**:
 *    Advisory only (§14.5), dumb and explicit: `chunk` grows the bubble,
 *    `complete` with empty content emits `aborted`, `complete` with content
 *    clears local state, and idle timeout emits `aborted` — never text matching.
 */

export type CaptionState = "streaming" | "aborted";
export type StreamKind = "tool" | "chan";

/** What the relay signals through: the body the host's stream belongs to. */
export interface StreamBody {
  caption(text: string, utt: number, state?: CaptionState): void;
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

export interface OutgoingChunkParams {
  inferenceId?: unknown;
  conversationId?: unknown;
  channelId?: unknown;
  index?: unknown;
  delta?: unknown;
}

export interface OutgoingCompleteParams {
  inferenceId?: unknown;
  conversationId?: unknown;
  channelId?: unknown;
  content?: unknown;
}

/** Coalescing cadence for in-flight bubble updates (≤ ~8.3/s, safely under server CAPTION_RATE 10/s). */
export const STREAM_CADENCE_MS = 120;
/** Silence watchdog: an abandoned stream without commit/abort closes cleanly as `aborted`. */
export const STREAM_OVERDUE_MS = 15_000;
/** Matches server `LIMITS.CAPTION_LEN` (surrogate-safe cut). */
export const STREAM_MAX_CHARS = 500;

function sliceSafe(text: string, max: number): string {
  if (text.length <= max) return text;
  const end = /[\uD800-\uDBFF]/.test(text[max - 1]!) ? max - 1 : max;
  return text.slice(0, end);
}

function hasCompleteText(content: unknown): boolean {
  if (!Array.isArray(content)) return false;
  for (const b of content) {
    if (b && typeof b === "object" && (b as any).type === "text" && typeof (b as any).text === "string" && (b as any).text.trim().length > 0) {
      return true;
    }
  }
  return false;
}

interface ActiveStream {
  kind: StreamKind;
  id: string;
  key: string;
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

export class StreamRelay {
  private current: ActiveStream | null = null;
  /** Remembered `toolCallId -> utt` for timed-out RFC-017 streams so a late `tools/call` still reconciles by ID (§3.4). */
  private timedOutTools = new Map<string, number>();
  /** Seeded from wall ms so a reconnecting session never issues a lower utt than a still-live bubble on clients. */
  private nextUtt = Date.now();

  constructor(
    private readonly cadenceMs = STREAM_CADENCE_MS,
    private readonly overdueMs = STREAM_OVERDUE_MS,
    private readonly maxChars = STREAM_MAX_CHARS,
    private readonly now: () => number = () => performance.now(),
  ) {}

  private clearTimers(s: ActiveStream): void {
    if (s.flushTimer) { clearTimeout(s.flushTimer); s.flushTimer = null; }
    if (s.overdueTimer) { clearTimeout(s.overdueTimer); s.overdueTimer = null; }
  }

  private rememberTimedOutTool(id: string, utt: number): void {
    this.timedOutTools.set(id, utt);
    if (this.timedOutTools.size > 32) {
      const oldest = this.timedOutTools.keys().next().value;
      if (oldest !== undefined) this.timedOutTools.delete(oldest);
    }
  }

  private abortStream(s: ActiveStream, rememberIfTool = false): void {
    this.clearTimers(s);
    if (this.current === s) this.current = null;
    if (s.shown) {
      if (rememberIfTool && s.kind === "tool") this.rememberTimedOutTool(s.id, s.utt);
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

  private sendChunk(s: ActiveStream, now: number): void {
    if (!s.text) return;
    s.dirty = false;
    s.shown = true;
    s.lastSentText = s.text;
    s.lastSentAt = now;
    s.body.caption(s.text, s.utt, "streaming");
  }

  private ingest(
    kind: StreamKind,
    id: string,
    index: number,
    delta: string,
    last: boolean,
    body: StreamBody,
    onFirstText?: () => void,
  ): void {
    const key = `${kind}:${id}`;
    const now = this.now();
    let s = this.current;
    if (!s || s.key !== key) {
      if (s) this.abortStream(s, false);
      this.nextUtt = Math.max(this.nextUtt + 1, Date.now());
      s = {
        kind,
        id,
        key,
        utt: this.nextUtt,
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
    if (!s.text) return;

    this.armOverdue(s);

    if (!s.shown) {
      onFirstText?.();
      this.sendChunk(s, now);
      return;
    }

    if (s.text === s.lastSentText) return;

    const elapsed = now - s.lastSentAt;
    if (last || elapsed >= this.cadenceMs) {
      if (s.flushTimer) { clearTimeout(s.flushTimer); s.flushTimer = null; }
      this.sendChunk(s, now);
    } else {
      s.dirty = true;
      if (!s.flushTimer) {
        s.flushTimer = setTimeout(() => {
          s.flushTimer = null;
          if (this.current === s && s.dirty) this.sendChunk(s, this.now());
        }, Math.max(1, this.cadenceMs - elapsed));
      }
    }
  }

  /** Handle MCPL RFC-017 `tools/input/chunk` for `say`'s `text` argument. */
  toolChunk(params: ToolInputChunkParams, body: StreamBody, onFirstText?: () => void): void {
    const toolCallId = typeof params?.toolCallId === "string" ? params.toolCallId : "";
    const name = typeof params?.name === "string" ? params.name : "";
    const argument = typeof params?.argument === "string" ? params.argument : "";
    const index = typeof params?.index === "number" ? params.index : NaN;
    const delta = typeof params?.delta === "string" ? params.delta : null;
    if (!toolCallId || name !== "say" || argument !== "text" || !Number.isInteger(index) || index < 0 || delta === null) return;
    this.timedOutTools.delete(toolCallId);
    this.ingest("tool", toolCallId, index, delta, params.last === true, body, onFirstText);
  }

  /** Handle MCPL RFC-017 `tools/input/abort`: end that stream without committing any durable say. */
  toolAbort(params: ToolInputAbortParams): void {
    const toolCallId = typeof params?.toolCallId === "string" ? params.toolCallId : "";
    if (!toolCallId) return;
    this.timedOutTools.delete(toolCallId);
    const s = this.current;
    if (!s || s.key !== `tool:${toolCallId}`) return;
    this.abortStream(s, false);
  }

  /** Consume a streamed `say` when its paired `tools/call` arrives (`_meta["mcpl/toolCallId"]`).
   *  Returns the stream's `utt` (even if the stream already timed out per RFC-017 §3.4 so the late call still commits
   *  and swaps the bubble by ID), or `null` for an ordinary non-streamed call. */
  consumeToolCall(toolCallId: string): number | null {
    if (!toolCallId) return null;
    const s = this.current;
    if (s && s.key === `tool:${toolCallId}`) {
      this.clearTimers(s);
      this.current = null;
      return s.shown ? s.utt : null;
    }
    const timedOutUtt = this.timedOutTools.get(toolCallId);
    if (timedOutUtt !== undefined) {
      this.timedOutTools.delete(toolCallId);
      return timedOutUtt;
    }
    return null;
  }

  /** Handle `channels/outgoing/chunk` (MCPL §14.3, advisory only — dumb & explicit, never text-matched). */
  chunk(params: OutgoingChunkParams, body: StreamBody, onFirstText?: () => void): void {
    const inferenceId = typeof params?.inferenceId === "string" ? params.inferenceId : "";
    const index = typeof params?.index === "number" ? params.index : NaN;
    const delta = typeof params?.delta === "string" ? params.delta : null;
    if (!inferenceId || !Number.isInteger(index) || index < 0 || delta === null) return;
    this.ingest("chan", inferenceId, index, delta, false, body, onFirstText);
  }

  /** Handle `channels/outgoing/complete` (§14.5: advisory lifecycle close ONLY, never writes a durable say). */
  complete(params: OutgoingCompleteParams): void {
    const inferenceId = typeof params?.inferenceId === "string" ? params.inferenceId : "";
    if (!inferenceId) return;
    const s = this.current;
    if (!s || s.key !== `chan:${inferenceId}`) return;
    if (!s.shown || hasCompleteText(params.content)) {
      this.clearTimers(s);
      this.current = null;
      return;
    }
    this.abortStream(s, false);
  }

  /** Stop only one surface kind (`tool` or `chan`), e.g. when a single grant is revoked in `featureSets/update`. */
  stopKind(kind: StreamKind, reason: "abort" | "silent" = "abort"): void {
    const s = this.current;
    if (s && s.kind === kind) {
      if (reason === "abort") this.abortStream(s, false);
      else { this.clearTimers(s); this.current = null; }
    }
    if (kind === "tool") this.timedOutTools.clear();
  }

  /** Stop any active stream on disconnect, travel, or leave. */
  stop(reason: "abort" | "silent" = "abort"): void {
    const s = this.current;
    if (s) {
      if (reason === "abort") this.abortStream(s, false);
      else { this.clearTimers(s); this.current = null; }
    }
    this.timedOutTools.clear();
  }

  get active(): boolean {
    return this.current !== null;
  }
}
