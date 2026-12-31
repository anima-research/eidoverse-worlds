/** Keeps an agent's typing dots alive during MCPL `channels/typing` turns by re-signalling the latest `start`'s body until `stop` or `overdueMs`. */

/** What the relay signals through: the body the host's `start` was for. */
export interface TypingBody {
  typing(): void;
}

/** Under the client's 4 s window, so the dots don't flicker between signals. */
export const TYPING_REASSERT_MS = 2_500;
/** Over the host's 7 s refresh, so one refresh arriving late doesn't drop the dots. */
export const TYPING_OVERDUE_MS = 10_000;

export class TypingRelay {
  private timer: ReturnType<typeof setInterval> | null = null;
  private lastStart = 0;
  private body: TypingBody | null = null;

  constructor(
    private readonly reassertMs = TYPING_REASSERT_MS,
    private readonly overdueMs = TYPING_OVERDUE_MS,
    private readonly now: () => number = () => performance.now(),
  ) {}

  /** The host said `start`, or sent `channels/typing` with no `op`, for this body's world. */
  start(body: TypingBody): void {
    this.body = body;
    this.lastStart = this.now();
    body.typing();
    if (this.timer) return;
    this.timer = setInterval(() => {
      if (this.now() - this.lastStart > this.overdueMs) {
        this.stop();
        return;
      }
      this.body?.typing();
    }, this.reassertMs);
  }

  /** The host said `stop`, the body spoke, left this world, or the session ended. */
  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.body = null;
  }

  /** Whether the relay is keeping the dots up. */
  get active(): boolean {
    return this.timer !== null;
  }
}
