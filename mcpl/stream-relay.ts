/**
 * Streams an MCPL host's in-flight speech (`channels/outgoing/chunk` and
 * `channels/outgoing/complete`, MCPL §14.3) into the world as an ephemeral
 * `caption` presence bubble over the body's head (#33).
 *
 * Strictly advisory (§14.5): NEVER writes a durable `say`. `channels/publish`
 * (or the `say` tool) remains the sole canonical durable commit.
 *
 * One stream per session: a new `inferenceId` supersedes any prior un-published
 * stream (matching the single head bubble per speaker).
 *
 * Handles all host timings cleanly:
 * - Pre-publish streaming (`chunk` -> `publish` -> `complete`): grows one
 *   bubble at `cadenceMs` (first chunk immediate), stops typing dots on first
 *   text, hands off seamlessly when durable `say` lands (or cancels with a
 *   visible seam if the authority refuses the say).
 * - Complete-before-publish (`chunk` -> `complete(text)` -> `publish(text)`):
 *   waits `commitGraceMs` for the paired publish before declaring a cancel.
 * - Barge-in / cancellation / host drop (`complete([])`, truncated complete,
 *   disconnect, grant revocation, or `overdueMs` silence): emits one empty-text
 *   closing `caption("", utt, "cancelled")` so each listener marks ONLY what it
 *   already saw — never leaking un-heard text to latecomers.
 * - Post-publish voice streams (`agent-framework`: `publish` -> `chunk` ->
 *   `complete`): normalized bubble-length matching against recent publishes so
 *   already-published rounds (even > SPEECH_MAX) neither flicker nor cancel.
 */

export type CaptionState = "streaming" | "cancelled";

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
/** Window for recognizing post-publish `agent-framework` streams. */
export const RECENT_PUBLISH_TTL_MS = 10_000;

function sliceSafe(text: string, max: number): string {
  if (text.length <= max) return text;
  const end = /[\uD800-\uDBFF]/.test(text[max - 1]!) ? max - 1 : max;
  return text.slice(0, end);
}

function normBubble(text: string, maxChars: number): string {
  return sliceSafe(text.trim().replace(/\s+/g, " "), maxChars);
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
  private current: ActiveStream | null = null;
  private unconfirmed: { utt: number; body: StreamBody } | null = null;
  private recentPublished: { norm: string; at: number }[] = [];
  /** Seeded from wall ms so a reconnecting session never issues a lower utt than a still-live bubble on clients. */
  private nextUtt = Date.now();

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
    const tn = normBubble(text, this.maxChars);
    const dn = normBubble(delta, this.maxChars);
    if (!tn && !dn) return false;
    for (let i = this.recentPublished.length - 1; i >= 0; i--) {
      const pub = this.recentPublished[i]!.norm;
      if ((tn && pub === tn) || (dn && pub === dn)) return true;
    }
    return false;
  }

  private cancelStream(s: ActiveStream): void {
    this.clearTimers(s);
    if (this.current === s) this.current = null;
    if (s.shown && !s.published && !s.alreadyPublished) {
      // Empty text: each listener already holds what it saw, so latecomers never receive un-heard text.
      s.body.caption("", s.utt, "cancelled");
    }
  }

  private armOverdue(s: ActiveStream): void {
    if (s.overdueTimer) clearTimeout(s.overdueTimer);
    s.overdueTimer = setTimeout(() => {
      s.overdueTimer = null;
      if (this.current === s) this.cancelStream(s);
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
    let s = this.current;
    if (!s || s.inferenceId !== inferenceId) {
      if (s) this.cancelStream(s);
      this.nextUtt = Math.max(this.nextUtt + 1, Date.now());
      s = {
        inferenceId,
        utt: this.nextUtt,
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
      this.current = s;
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
          if (this.current === s && s.dirty && !s.published && !s.alreadyPublished) {
            this.sendChunk(s, this.now());
          }
        }, Math.max(1, this.cadenceMs - elapsed));
      }
    }
  }

  /** Record a canonical durable `say` (`channels/publish`, `say`, or `act {verb:"say"}`); returns the paired `utt` if a shown stream handed off. */
  notePublished(text: string): number | null {
    const norm = normBubble(text, this.maxChars);
    if (!norm) return null;
    const now = this.now();
    this.pruneRecent(now);
    this.recentPublished.push({ norm, at: now });
    if (this.recentPublished.length > 8) this.recentPublished.shift();

    const s = this.current;
    if (s && !s.published && (s.shown || s.text || s.completed)) {
      s.published = true;
      this.clearTimers(s);
      const utt = s.shown ? s.utt : null;
      if (s.shown) this.unconfirmed = { utt: s.utt, body: s.body };
      if (s.completed) this.current = null;
      else this.armOverdue(s); // reap if complete() never arrives (won't cancel because s.published is true)
      return utt;
    }
    return null;
  }

  /** Outcome of a durable `say` request, paired by `utt`: if refused by the authority, end that live bubble with a seam. */
  noteSayResult(ok: boolean, utt?: number | null): void {
    const u = this.unconfirmed;
    if (!u || (utt != null && u.utt !== utt)) return;
    this.unconfirmed = null;
    if (!ok) u.body.caption("", u.utt, "cancelled");
  }

  /** Handle `channels/outgoing/complete` (§14.5: advisory lifecycle close ONLY, never writes a durable say). */
  complete(params: OutgoingCompleteParams): void {
    const inferenceId = typeof params?.inferenceId === "string" ? params.inferenceId : "";
    if (!inferenceId) return;
    const s = this.current;
    if (!s || s.inferenceId !== inferenceId) return;

    if (s.published || s.alreadyPublished || !s.shown) {
      this.clearTimers(s);
      this.current = null;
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
      if (this.current === s) this.cancelStream(s);
    }, this.commitGraceMs);
  }

  /** Stop the active stream on disconnect, travel, leave, or grant revocation. */
  stop(reason: "cancel" | "silent" = "cancel"): void {
    const s = this.current;
    if (s) {
      if (reason === "cancel") this.cancelStream(s);
      else { this.clearTimers(s); this.current = null; }
    }
    this.unconfirmed = null;
    this.recentPublished.length = 0;
  }

  get active(): boolean {
    return this.current !== null;
  }
}
