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

import { graphemeList } from "../shared/text.js";

export type CaptionState = "streaming" | "aborted";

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

/** Coalescing cadence for in-flight bubble updates (≤ ~8.3/s, safely under server CAPTION_RATE 10/s). */
export const STREAM_CADENCE_MS = 120;
/** Mid-stream silence watchdog (before `last: true`): abandoned stream closes cleanly as `aborted`. */
export const STREAM_OVERDUE_MS = 15_000;
/** Watchdog for `awaiting` entries whose paired `tools/call` never arrives, so stale streams never report fake interruptions. */
export const STREAM_AWAIT_OVERDUE_MS = 30_000;
/** Matches server `LIMITS.CAPTION_LEN` (surrogate-safe cut). */
export const STREAM_MAX_CHARS = 500;
const MAX_ENTRIES = 64;
const MAX_NOTICE_CHARS = 180;

/** Quote listener-heard text safely on grapheme boundaries, keeping the tail on long lines. */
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

/** The newest `max` chars, never starting inside a surrogate pair; when clipped mid-text,
 *  advances past a partial leading word (if whitespace appears within 40 chars) so wrapped lines stay calm. */
function tailSafe(text: string, max: number): string {
  if (text.length <= max) return text;
  let start = text.length - max;
  if (/[\uDC00-\uDFFF]/.test(text[start]!)) start += 1;
  const tail = text.slice(start);
  const ws = tail.search(/\s/);
  if (ws > 0 && ws <= 40) return tail.slice(ws + 1);
  return tail;
}

type StreamPhase = "streaming" | "awaiting" | "closed";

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
  /** ToolCallIds aborted by door-side barge-in whose paired `tools/call` has not yet arrived (maps id -> shown text). */
  private interrupted = new Map<string, string>();
  /** Currently streaming entry (if any; always in `this.entries` with `phase === "streaming"`). */
  private current: StreamEntry | null = null;
  private nextUtt = 0;

  constructor(
    private readonly cadenceMs = STREAM_CADENCE_MS,
    private readonly overdueMs = STREAM_OVERDUE_MS,
    private readonly maxChars = STREAM_MAX_CHARS,
    private readonly now: () => number = () => performance.now(),
    private readonly awaitOverdueMs = STREAM_AWAIT_OVERDUE_MS,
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

  /** End a stream once; `seam` tells listeners who saw it (the "—"). */
  private close(e: StreamEntry, seam: boolean): void {
    this.clearTimers(e);
    if (this.current === e) this.current = null;
    if (e.phase === "closed") return;
    e.phase = "closed";
    if (seam && e.shown && e.body) e.body.caption("", e.utt, "aborted");
  }

  private armOverdue(e: StreamEntry): void {
    if (e.overdueTimer) clearTimeout(e.overdueTimer);
    e.overdueTimer = setTimeout(() => {
      e.overdueTimer = null;
      if (this.current === e) this.close(e, true);
    }, this.overdueMs);
  }

  private sendChunk(e: StreamEntry, now: number): void {
    if (!e.text || !e.body) return;
    e.dirty = false;
    e.shown = true;
    e.lastSentText = e.text;
    e.lastSentAt = now;
    e.body.caption(e.text, e.utt, "streaming");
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
    // Drop chunks for any already-finished, timed-out (§4.1), aborted, or consumed toolCallId.
    if (e && e.phase !== "streaming") return;

    const isLast = params.last === true;
    const now = this.now();
    if (!e) {
      // Only a stream still open WITHOUT `last: true` is superseded with an abort seam.
      if (this.current) this.close(this.current, true);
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

    if (delta) e.raw = tailSafe(e.raw + delta, this.maxChars);
    e.text = e.raw.trimStart();

    if (e.text) {
      if (!e.shown) {
        onFirstText?.();
        this.sendChunk(e, now);
      } else if (e.text !== e.lastSentText) {
        const elapsed = now - e.lastSentAt;
        if (isLast || elapsed >= this.cadenceMs) {
          if (e.flushTimer) { clearTimeout(e.flushTimer); e.flushTimer = null; }
          this.sendChunk(e, now);
        } else {
          e.dirty = true;
          if (!e.flushTimer) {
            e.flushTimer = setTimeout(() => {
              e.flushTimer = null;
              if (this.current === e && e.phase === "streaming" && e.dirty) this.sendChunk(e, this.now());
            }, Math.max(1, this.cadenceMs - elapsed));
          }
        }
      }
    }

    if (isLast) {
      this.clearTimers(e);
      if (this.current === e) this.current = null;
      e.phase = "awaiting";
      e.overdueTimer = setTimeout(() => {
        e.overdueTimer = null;
        if (e.phase === "awaiting") this.close(e, true);
      }, this.awaitOverdueMs);
    } else if (e.text) {
      this.armOverdue(e);
    }
  }

  /** Handle MCPL RFC-017 `tools/input/abort`: end that stream without committing any durable say. */
  toolAbort(params: ToolInputAbortParams): void {
    const e = typeof params?.toolCallId === "string" ? this.entries.get(params.toolCallId) : undefined;
    if (e) this.close(e, true);
  }

  /** The paired `tools/call` arrived (`_meta["mcpl/toolCallId"]`): end its stream quietly. Returns the `utt` of a
   *  bubble still up (so a refused call can seam it), or `null`. A stream given up earlier (§3.4) is already closed. */
  consumeToolCall(toolCallId: string): number | null {
    const e = this.entries.get(toolCallId);
    if (!e || e.phase === "closed") return null;
    this.close(e, false);
    return e.shown ? e.utt : null;
  }

  /** Abort EVERY currently streaming or awaiting bubble (e.g. a two-say turn) and return the latest shown
   *  `{ utt, text, toolCallId }` for barge-in reporting. Records EVERY aborted `toolCallId` so none of their
   *  paired `tools/call`s arriving afterwards leak into the world log or media sidecar. */
  abortActive(): { utt: number; text: string; toolCallId: string } | null {
    const active: StreamEntry[] = [];
    for (const cand of this.entries.values()) {
      if (cand.phase === "streaming" || cand.phase === "awaiting") active.push(cand);
    }
    if (!active.length) return null;
    let reported: { utt: number; text: string; toolCallId: string } | null = null;
    for (const e of active) {
      const text = e.lastSentText || e.text;
      this.interrupted.delete(e.id);
      this.interrupted.set(e.id, text);
      if (e.shown || !reported) reported = { utt: e.utt, text, toolCallId: e.id };
      this.close(e, true);
    }
    while (this.interrupted.size > MAX_ENTRIES) {
      const oldest = this.interrupted.keys().next().value;
      if (oldest === undefined) break;
      this.interrupted.delete(oldest);
    }
    return reported;
  }

  /** If `toolCallId` was aborted by barge-in before its paired `tools/call` arrived, consume and return the shown text. */
  consumeInterrupted(toolCallId: string): string | null {
    const text = this.interrupted.get(toolCallId);
    if (text === undefined) return null;
    this.interrupted.delete(toolCallId);
    return text;
  }

  /** Stop every stream on disconnect, travel, leave, or grant revocation. */
  stop(reason: "abort" | "silent" = "abort"): void {
    for (const e of this.entries.values()) this.close(e, reason === "abort");
    this.entries.clear();
    this.interrupted.clear();
  }
}
