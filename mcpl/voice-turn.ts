/** Which of my own lines is spoken aloud, and when (the media bridge, net-server.ts): one at a time, each in a gap the
 *  others leave. The words are in the chat already; this is only their voice. */

export type VoiceLine = { seq: number; text: string };
/** The most a line is taken to last, for a voice program that never says it's over: slow speech, and time to start. */
export const lineLimitMs = (text: string) => 15_000 + 150 * text.length;
/** The most a line waits for its gap, not counting my own voice: for somebody typing, and for anybody at all. */
const TYPING_WAIT_MS = 10_000, QUIET_WAIT_MS = 30_000, TICK_MS = 100;

export class VoiceTurn {
  private waiting: (VoiceLine & { waited: number })[] = [];
  private speaking: { seq: number; until: number } | null = null;
  private timer: ReturnType<typeof setInterval> | undefined;
  private last = 0;

  constructor(private readonly o: {
    /** AgentSenses.busy, a breath after the last sound included. */
    busy(): { talking: string[]; typing: string[] };
    /** Hand a line to the voice program; false when there is none. */
    send(line: VoiceLine): boolean;
    /** A line found no gap, and stays in the chat. */
    unspoken(line: VoiceLine): void;
  }) {}

  say({ seq, text }: VoiceLine): void {
    this.waiting.push({ seq, text, waited: 0 });
    if (!this.timer) { this.last = Date.now(); this.timer = setInterval(() => this.tick(), TICK_MS); }
    this.tick();
  }

  /** The one place a line starts, or gets too old to. */
  tick(now = Date.now()): void {
    const passed = now - this.last; this.last = now;
    if (this.speaking && now < this.speaking.until) return;
    this.speaking = null;
    for (const l of this.waiting) l.waited += passed;
    while (this.waiting[0] && this.waiting[0].waited >= QUIET_WAIT_MS) this.o.unspoken(this.waiting.shift()!);
    const next = this.waiting[0];
    if (!next) { clearInterval(this.timer); this.timer = undefined; return; }
    const { talking, typing } = this.o.busy();
    if (talking.length || (typing.length && next.waited < TYPING_WAIT_MS)) return;
    this.waiting.shift();
    if (this.o.send({ seq: next.seq, text: next.text })) this.speaking = { seq: next.seq, until: now + lineLimitMs(next.text) };
  }

  /** The voice program says line `seq` is over, spoken or not. */
  ended(seq: number): void { if (this.speaking?.seq === seq) this.speaking = null; }
  /** The voice program is gone, and what it was saying with it; the lines after it may find another. */
  programGone(): void { this.speaking = null; }
  /** I was hushed, or left this world: nothing said until now is spoken. */
  drop(): void { this.waiting = []; this.speaking = null; }
}
