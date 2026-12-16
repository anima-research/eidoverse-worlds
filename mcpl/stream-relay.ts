/**
 * Streams in-flight `say` tool input into the world as an ephemeral `caption`
 * presence bubble over the body's head (#33). Never writes to the world log.
 *
 * Implements **MCPL RFC-017** (`tools/input/chunk`, `tools/input/abort`, paired
 * `tools/call` `_meta["mcpl/toolCallId"]`) with zero text matching:
 * - Each `say` stream gets a monotonic per-speaker utterance ID starting at 1.
 * - One `Map<toolCallId, StreamEntry>` (single cap `MAX_ENTRIES = 64`) tracks
 *   every known toolCallId's phase: `streaming` | `awaiting` | `timed-out` |
 *   `aborted` | `committed`.
 * - While `streaming` (before `last: true`), chunks coalesce under server rate
 *   limits and one silence watchdog (`STREAM_OVERDUE_MS = 15s`) guards against
 *   abandoned streams. Starting a new `toolCallId` while another is still
 *   `streaming` supersedes and aborts the prior stream (plain `"—"` seam).
 * - On `last: true` (RFC-017 §4.5), the final chunk flushes with `{ last: true }`,
 *   ending the idle watch and parking the entry as `awaiting` so a second `say`
 *   in the same turn can stream immediately without falsely aborting the first.
 * - Chunks arriving for any non-`streaming` entry (`awaiting`, `timed-out`,
 *   `aborted`, `committed`) are dropped (§4.1).
 * - When `tools/call` arrives with `_meta["mcpl/toolCallId"]`, `consumeToolCall`
 *   closes the stream (including `timed-out` per §3.4 so late calls still commit),
 *   and `markCommitted` / `isCommitted` ensures duplicate calls commit once.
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
/** Matches server `LIMITS.CAPTION_LEN` (surrogate-safe cut). */
export const STREAM_MAX_CHARS = 500;
const MAX_ENTRIES = 64;

function sliceSafe(text: string, max: number): string {
  if (text.length <= max) return text;
  const end = /[\uD800-\uDBFF]/.test(text[max - 1]!) ? max - 1 : max;
  return text.slice(0, end);
}

type StreamPhase = "streaming" | "awaiting" | "timed-out" | "aborted" | "committed";

interface StreamEntry {
  id: string;
  utt: number;
  phase: StreamPhase;
  body: StreamBody | null;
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
  /** Single source of truth for every `toolCallId`'s lifecycle phase. */
  private entries = new Map<string, StreamEntry>();
  /** Currently streaming entry (if any; always in `this.entries` with `phase === "streaming"`). */
  private current: StreamEntry | null = null;
  private nextUtt = 0;

  constructor(
    private readonly cadenceMs = STREAM_CADENCE_MS,
    private readonly overdueMs = STREAM_OVERDUE_MS,
    private readonly maxChars = STREAM_MAX_CHARS,
    private readonly now: () => number = () => performance.now(),
  ) {}

  private clearTimers(e: StreamEntry): void {
    if (e.flushTimer) { clearTimeout(e.flushTimer); e.flushTimer = null; }
    if (e.overdueTimer) { clearTimeout(e.overdueTimer); e.overdueTimer = null; }
  }

  private put(e: StreamEntry): void {
    this.entries.delete(e.id);
    this.entries.set(e.id, e);
    while (this.entries.size > MAX_ENTRIES) {
      let victim: StreamEntry | undefined;
      for (const candidate of this.entries.values()) {
        if (candidate !== this.current) { victim = candidate; break; }
      }
      if (!victim) break;
      this.clearTimers(victim);
      this.entries.delete(victim.id);
    }
  }

  private closedStub(id: string, phase: "aborted" | "committed"): StreamEntry {
    return { id, utt: 0, phase, body: null, lastIndex: -1, raw: "", text: "", shown: false, lastSentText: "", lastSentAt: 0, dirty: false, flushTimer: null, overdueTimer: null };
  }

  private closeStreaming(e: StreamEntry, phase: "aborted" | "timed-out"): void {
    this.clearTimers(e);
    if (this.current === e) this.current = null;
    e.phase = phase;
    if (e.shown && e.body) e.body.caption("", e.utt, "aborted");
  }

  private armOverdue(e: StreamEntry): void {
    if (e.overdueTimer) clearTimeout(e.overdueTimer);
    e.overdueTimer = setTimeout(() => {
      e.overdueTimer = null;
      if (this.current === e && e.phase === "streaming") this.closeStreaming(e, "timed-out");
    }, this.overdueMs);
  }

  private sendChunk(e: StreamEntry, now: number, last = false): void {
    if (!e.text || !e.body) return;
    e.dirty = false;
    e.shown = true;
    e.lastSentText = e.text;
    e.lastSentAt = now;
    e.body.caption(e.text, e.utt, "streaming", last ? { last: true } : undefined);
  }

  /** Handle MCPL RFC-017 `tools/input/chunk` for `say`'s `text` argument. */
  toolChunk(params: ToolInputChunkParams, body: StreamBody, onFirstText?: () => void): void {
    const toolCallId = typeof params?.toolCallId === "string" ? params.toolCallId : "";
    const name = typeof params?.name === "string" ? params.name : "";
    const argument = typeof params?.argument === "string" ? params.argument : "";
    const index = typeof params?.index === "number" ? params.index : NaN;
    const delta = typeof params?.delta === "string" ? params.delta : null;
    if (!toolCallId || name !== "say" || argument !== "text" || !Number.isInteger(index) || index < 0 || delta === null) return;

    let e = this.entries.get(toolCallId);
    // Drop chunks for any already-finished, timed-out (§4.1), aborted, or committed toolCallId.
    if (e && e.phase !== "streaming") return;

    const isLast = params.last === true;
    const now = this.now();
    if (!e) {
      // Only a stream still open WITHOUT `last: true` is superseded with an abort seam.
      if (this.current) this.closeStreaming(this.current, "aborted");
      e = {
        id: toolCallId, utt: ++this.nextUtt, phase: "streaming", body,
        lastIndex: -1, raw: "", text: "", shown: false, lastSentText: "", lastSentAt: 0, dirty: false,
        flushTimer: null, overdueTimer: null,
      };
      this.current = e;
      this.put(e);
    } else {
      e.body = body;
    }

    if (index <= e.lastIndex) return;
    e.lastIndex = index;

    if (delta && e.raw.length < this.maxChars * 2) e.raw += delta;
    e.text = sliceSafe(e.raw.trimStart(), this.maxChars);

    if (e.text) {
      if (!e.shown) {
        onFirstText?.();
        this.sendChunk(e, now, isLast);
      } else if (isLast || e.text !== e.lastSentText) {
        const elapsed = now - e.lastSentAt;
        if (isLast || elapsed >= this.cadenceMs) {
          if (e.flushTimer) { clearTimeout(e.flushTimer); e.flushTimer = null; }
          this.sendChunk(e, now, isLast);
        } else {
          e.dirty = true;
          if (!e.flushTimer) {
            e.flushTimer = setTimeout(() => {
              e.flushTimer = null;
              if (this.current === e && e.phase === "streaming" && e.dirty) this.sendChunk(e, this.now(), false);
            }, Math.max(1, this.cadenceMs - elapsed));
          }
        }
      }
    }

    if (isLast) {
      this.clearTimers(e);
      if (this.current === e) this.current = null;
      // Whitespace-only final stream closes as aborted so late chunks cannot revive it; otherwise parks quietly awaiting tools/call.
      e.phase = e.shown ? "awaiting" : "aborted";
    } else if (e.text) {
      this.armOverdue(e);
    }
  }

  /** Handle MCPL RFC-017 `tools/input/abort`: end that stream without committing any durable say. */
  toolAbort(params: ToolInputAbortParams): void {
    const toolCallId = typeof params?.toolCallId === "string" ? params.toolCallId : "";
    if (!toolCallId) return;
    const e = this.entries.get(toolCallId);
    if (!e) { this.put(this.closedStub(toolCallId, "aborted")); return; }
    if (e.phase === "streaming" || e.phase === "awaiting") {
      this.closeStreaming(e, "aborted");
    } else if (e.phase === "timed-out") {
      e.phase = "aborted";
    }
  }

  /** Has this `toolCallId` already committed a durable `say`? Duplicate calls commit once. */
  isCommitted(toolCallId: string): boolean {
    return !!toolCallId && this.entries.get(toolCallId)?.phase === "committed";
  }

  /** Record a committed `toolCallId` so duplicate `tools/call` commits once and late chunks drop. */
  markCommitted(toolCallId: string): void {
    if (!toolCallId) return;
    const e = this.entries.get(toolCallId);
    if (e) { this.clearTimers(e); if (this.current === e) this.current = null; e.phase = "committed"; }
    else this.put(this.closedStub(toolCallId, "committed"));
  }

  /** Consume a streamed `say` when its paired `tools/call` arrives (`_meta["mcpl/toolCallId"]`).
   *  Returns the stream's `utt` (for `streaming`, `awaiting`, or `timed-out` per §3.4), or `null` for an ordinary call. */
  consumeToolCall(toolCallId: string): number | null {
    if (!toolCallId) return null;
    const e = this.entries.get(toolCallId);
    if (!e) { this.put(this.closedStub(toolCallId, "aborted")); return null; }
    if (e.phase === "streaming" || e.phase === "awaiting" || e.phase === "timed-out") {
      this.clearTimers(e);
      if (this.current === e) this.current = null;
      e.phase = "aborted";
      return e.shown ? e.utt : null;
    }
    return null;
  }

  /** Stop any active or awaiting streams on disconnect, travel, leave, or grant revocation. */
  stop(reason: "abort" | "silent" = "abort"): void {
    for (const e of this.entries.values()) {
      this.clearTimers(e);
      if (reason === "abort" && (e.phase === "streaming" || e.phase === "awaiting") && e.shown && e.body) {
        e.body.caption("", e.utt, "aborted");
      }
    }
    this.current = null;
    this.entries.clear();
  }

  get active(): boolean {
    if (this.current !== null) return true;
    for (const e of this.entries.values()) if (e.phase === "awaiting") return true;
    return false;
  }
}
