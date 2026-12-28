/** Which of my own lines is spoken aloud, and when (the media bridge, net-server.ts): one at a time, each in a gap the
 *  others leave. The words are in the chat already; this is only their voice. */

export type VoiceLine = { seq: number; text: string };
/** The most a line is taken to last, for a voice program that never says it's over: slow speech, and time to start. */
export const lineLimitMs = (text: string) => 15_000 + 150 * text.length;

export class VoiceTurn {
  private turn: Promise<void> = Promise.resolve();
  private drops = 0;
  private spokenMs = 0;
  private line: { seq: number; since: number; over: boolean } | null = null;

  constructor(private readonly o: {
    /** AgentSenses.untilQuiet: whether a line said at `from` (by `clock`) found a gap; false at once when `dropped`. */
    untilQuiet(w: { from: number; clock: () => number; dropped: () => boolean }): Promise<boolean>;
    /** Hand a line to the voice program; false when there is none. */
    send(line: VoiceLine): boolean;
    /** A line found no gap, and stays in the chat. */
    unspoken(line: VoiceLine): void;
    now?: () => number;
    sleep?: (ms: number) => Promise<void>;
  }) {}

  private now() { return (this.o.now ?? Date.now)(); }
  /** A clock that stands still while my own voice speaks: only waiting for other people makes a line too old to say. */
  private clock = () => { const t = this.now(); return t - this.spokenMs - (this.line ? t - this.line.since : 0); };

  say(line: VoiceLine): void {
    const drops = this.drops, dropped = () => drops !== this.drops, from = this.clock();
    this.turn = this.turn.then(async () => {
      if (dropped()) return;
      const gap = await this.o.untilQuiet({ from, clock: this.clock, dropped });
      if (dropped()) return;
      if (!gap) return this.o.unspoken(line);
      if (this.o.send(line)) await this.untilOver(line);
    }).catch((e) => console.warn("[mcpl] voice turn:", (e as Error).message));
  }

  private async untilOver({ seq, text }: VoiceLine): Promise<void> {
    const sleep = this.o.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
    const line = this.line = { seq, since: this.now(), over: false };
    while (!line.over && this.now() - line.since < lineLimitMs(text)) await sleep(50);
    this.spokenMs += this.now() - line.since;
    this.line = null;
  }

  /** The voice program says line `seq` is over, spoken or not. */
  ended(seq: number): void { if (this.line?.seq === seq) this.line.over = true; }
  /** The voice program is gone, and what it was saying with it; the lines after it may find another. */
  programGone(): void { if (this.line) this.line.over = true; }
  /** I was hushed, or left this world: nothing said until now is spoken. */
  drop(): void { this.drops++; this.programGone(); }
}
