/**
 * Streams an MCPL host's in-flight speech (`channels/outgoing/chunk` and
 * `channels/outgoing/complete`, MCPL §14.3) into the world as an ephemeral
 * `caption` presence bubble over the body's head (#33).
 *
 * Strictly advisory (§14.5): NEVER writes a durable `say`. `channels/publish`
 * (or the `say` tool) remains the sole canonical durable commit.
 *
 * Handles all host timings cleanly:
 * - Pre-publish streaming (`chunk` -> `publish` -> `complete`): grows one
 *   bubble at `cadenceMs` (first chunk immediate), stops typing dots on first
 *   text, hands off seamlessly when durable `say` lands.
 * - Complete-before-publish (`chunk` -> `complete(text)` -> `publish(text)`):
 *   waits `commitGraceMs` for the paired publish before declaring a cancel.
 * - Barge-in / cancellation / host drop (`complete([])`, truncated complete,
 *   disconnect, grant revocation, or `overdueMs` silence): emits one closing
 *   `caption` with `state: "cancelled"` carrying only text already shown to
 *   the room — visible seam, never silently erasing shown text or fabricating
 *   a durable `say`.
 * - Post-publish voice streams (`agent-framework`: `publish` -> `chunk` ->
 *   `complete`): recognizes recently published text so it neither flickers
 *   back to a streaming cursor nor falsely cancels on `complete`.
 */

export type CaptionState = "streaming" | "done" | "cancelled";

/** What the relay signals through: the body the host's stream belongs to. */
export interface StreamBody {
  caption(text: string, utt: number, state?: CaptionState): void;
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
/** Silence watchdog: an abandoned stream without `complete` closes cleanly as `cancelled`. */
export const STREAM_OVERDUE_MS = 15_000;
/** Short grace window when non-empty `complete` arrives right before its paired `channels/publish`. */
export const STREAM_COMMIT_GRACE_MS = 300;
/** Matches server `LIMITS.CAPTION_LEN` (surrogate-safe cut). */
export const STREAM_MAX_CHARS = 500;
/** Cap on concurrent tracked `inferenceId`s per session. */
export const STREAM_MAX_ACTIVE = 8;
/** Window for recognizing post-publish `agent-framework` streams. */
export const RECENT_PUBLISH_TTL_MS = 10_000;

function sliceSafe(text: string, max: number): string {
  if (text.length <= max) return text;
  const end = /[\uD800-\uDBFF]/.test(text[max - 1]!) ? max - 1 : max;
  return text.slice(0, end);
}

function extractCompleteText(content: unknown): string {
  if (!Array.isArray(content)) return "";
  return content
    .filter((b): b is { type: "text"; text: string } => !!b && typeof b === "object" && (b as any).type === "text" && typeof (b as any).text === "string")
    .map((b) => b.text)
    .join("\n")
    .trim();
}

interface ActiveStream {
  inferenceId: string;
  utt: number;
  body: StreamBody;
  lastIndex: number;
  raw: string;
  text: string;
  shown: boolean;
  lastSentText: string;
  lastSentAt: number;
  dirty: boolean;
  published: boolean;
  alreadyPublished: boolean;
  completed: boolean;
  flushTimer: ReturnType<typeof setTimeout> | null;
  overdueTimer: ReturnType<typeof setTimeout> | null;
  commitTimer: ReturnType<typeof setTimeout> | null;
}

export class StreamRelay {
  private active = new Map<string, ActiveStream>();
  private recentPublished: { text: string; at: number }[] = [];
  private nextUtt = 0;

  constructor(
    private readonly cadenceMs = STREAM_CADENCE_MS,
    private readonly overdueMs = STREAM_OVERDUE_MS,
    private readonly commitGraceMs = STREAM_COMMIT_GRACE_MS,
    private readonly maxChars = STREAM_MAX_CHARS,
    private readonly now: () => number = () => performance.now(),
  ) {}

  private clearTimers(s: ActiveStream): void {
    if (s.flushTimer) { clearTimeout(s.flushTimer); s.flushTimer = null; }
    if (s.overdueTimer) { clearTimeout(s.overdueTimer); s.overdueTimer = null; }
    if (s.commitTimer) { clearTimeout(s.commitTimer); s.commitTimer = null; }
  }

  private pruneRecent(now: number): void {
    while (this.recentPublished.length && now - this.recentPublished[0]!.at > RECENT_PUBLISH_TTL_MS) {
      this.recentPublished.shift();
    }
  }

  private matchesRecentPublish(text: string, delta: string, now: number): boolean {
    this.pruneRecent(now);
    const t = text.trim();
    const d = delta.trim();
    if (!t && !d) return false;
    for (let i = this.recentPublished.length - 1; i >= 0; i--) {
      const pub = this.recentPublished[i]!.text;
      if ((t && pub === t) || (d && pub === d)) return true;
    }
    return false;
  }

  private cancelStream(s: ActiveStream): void {
    this.clearTimers(s);
    this.active.delete(s.inferenceId);
    if (s.shown && !s.published && !s.alreadyPublished && s.lastSentText) {
      s.body.caption(s.lastSentText, s.utt, "cancelled");
    }
  }

  private armOverdue(s: ActiveStream): void {
    if (s.overdueTimer) clearTimeout(s.overdueTimer);
    s.overdueTimer = setTimeout(() => {
      s.overdueTimer = null;
      if (this.active.get(s.inferenceId) === s) this.cancelStream(s);
    }, this.overdueMs);
  }

  private sendChunk(s: ActiveStream, now: number): void {
    if (!s.text || s.published || s.alreadyPublished) return;
    s.dirty = false;
    s.shown = true;
    s.lastSentText = s.text;
    s.lastSentAt = now;
    s.body.caption(s.text, s.utt, "streaming");
  }

  /** Handle `channels/outgoing/chunk` for this session's current world. */
  chunk(params: OutgoingChunkParams, body: StreamBody, onFirstText?: () => void): void {
    const inferenceId = typeof params?.inferenceId === "string" ? params.inferenceId : "";
    const index = typeof params?.index === "number" ? params.index : NaN;
    const delta = typeof params?.delta === "string" ? params.delta : null;
    if (!inferenceId || !Number.isInteger(index) || index < 0 || delta === null) return;

    const now = this.now();
    let s = this.active.get(inferenceId);
    if (!s) {
      if (this.active.size >= STREAM_MAX_ACTIVE) {
        const oldest = this.active.values().next().value;
        if (oldest) this.cancelStream(oldest);
      }
      s = {
        inferenceId,
        utt: ++this.nextUtt,
        body,
        lastIndex: -1,
        raw: "",
        text: "",
        shown: false,
        lastSentText: "",
        lastSentAt: 0,
        dirty: false,
        published: false,
        alreadyPublished: false,
        completed: false,
        flushTimer: null,
        overdueTimer: null,
        commitTimer: null,
      };
      this.active.set(inferenceId, s);
    } else {
      s.body = body;
    }

    // Ordered / deduplicated by (inferenceId, index)
    if (index <= s.lastIndex) return;
    s.lastIndex = index;

    if (s.raw.length < this.maxChars * 2) s.raw += delta;
    s.text = sliceSafe(s.raw.trimStart(), this.maxChars);
    if (!s.text) return;

    // Recognize post-publish streams (agent-framework sends publish before chunk/complete)
    if (!s.shown && this.matchesRecentPublish(s.text, delta, now)) {
      s.alreadyPublished = true;
      this.armOverdue(s);
      return;
    }
    if (s.alreadyPublished) {
      if (this.matchesRecentPublish(s.text, delta, now)) {
        this.armOverdue(s);
        return;
      }
      // Unmatched later text on the same inferenceId starts streaming normally
      s.alreadyPublished = false;
    }

    if (s.published) return;

    this.armOverdue(s);

    if (!s.shown) {
      onFirstText?.();
      this.sendChunk(s, now);
      return;
    }

    if (s.text === s.lastSentText) return;

    const elapsed = now - s.lastSentAt;
    if (elapsed >= this.cadenceMs) {
      if (s.flushTimer) { clearTimeout(s.flushTimer); s.flushTimer = null; }
      this.sendChunk(s, now);
    } else {
      s.dirty = true;
      if (!s.flushTimer) {
        s.flushTimer = setTimeout(() => {
          s.flushTimer = null;
          if (this.active.get(s.inferenceId) === s && s.dirty && !s.published && !s.alreadyPublished) {
            this.sendChunk(s, this.now());
          }
        }, Math.max(1, this.cadenceMs - elapsed));
      }
    }
  }

  /** Record a canonical durable `say` (`channels/publish` or `say` tool) so active streams hand off cleanly. */
  notePublished(text: string): void {
    const trimmed = text.trim();
    if (!trimmed) return;
    const now = this.now();
    this.pruneRecent(now);
    this.recentPublished.push({ text: trimmed, at: now });
    if (this.recentPublished.length > 8) this.recentPublished.shift();

    for (const s of [...this.active.values()]) {
      if (s.published) continue;
      if (s.shown || s.text || s.completed) {
        s.published = true;
        this.clearTimers(s);
        if (s.completed) this.active.delete(s.inferenceId);
      }
    }
  }

  /** Handle `channels/outgoing/complete` (§14.5: advisory lifecycle close ONLY, never writes a durable say). */
  complete(params: OutgoingCompleteParams): void {
    const inferenceId = typeof params?.inferenceId === "string" ? params.inferenceId : "";
    if (!inferenceId) return;
    const s = this.active.get(inferenceId);
    if (!s) return;

    if (s.published || s.alreadyPublished) {
      this.clearTimers(s);
      this.active.delete(inferenceId);
      return;
    }

    if (!s.shown) {
      this.clearTimers(s);
      this.active.delete(inferenceId);
      return;
    }

    const completeText = extractCompleteText(params.content);
    const truncatedOrEmpty = !completeText || completeText.length < s.lastSentText.length;
    if (truncatedOrEmpty || this.commitGraceMs <= 0) {
      this.cancelStream(s);
      return;
    }

    // Complete arrived with non-empty text before channels/publish: wait briefly for the paired publish
    // before surfacing a cancellation seam (so complete-then-publish hosts don't flicker cancelled).
    this.clearTimers(s);
    s.completed = true;
    s.dirty = false;
    s.commitTimer = setTimeout(() => {
      s.commitTimer = null;
      if (this.active.get(inferenceId) === s) this.cancelStream(s);
    }, this.commitGraceMs);
  }

  /** Stop all active streams on disconnect, travel, leave, or grant revocation. */
  stop(reason: "cancel" | "silent" = "cancel"): void {
    for (const s of [...this.active.values()]) {
      if (reason === "cancel") {
        this.cancelStream(s);
      } else {
        this.clearTimers(s);
        this.active.delete(s.inferenceId);
      }
    }
    this.recentPublished.length = 0;
  }

  get activeCount(): number {
    return this.active.size;
  }
}
