// mcpl/chat-cache.ts — agent-local personal chat transcript cache (#546, Model A).
// Persists ONLY says actually delivered to this agent, keyed by (worldId, actorId) so:
//   - returning to a world keeps what the agent was present to hear across reconnects, travels, and restarts,
//   - speech from before the agent's first visit or while away stays unseen (#67 privacy),
//   - world resets/forks (new genesis worldId) and distinct agent identities (actorId) never collide.
import { existsSync, readFileSync } from "node:fs";
import { writePrivate } from "../server/fsutil.ts";

export type CachedSay = { seq: number; ts: number; who: string; text: string };

const MAX_PER_BUCKET = 2000;
const MAX_BUCKETS = 256;
const MAX_TOTAL_BYTES = 16 * 1024 * 1024;
const FLUSH_DEBOUNCE_MS = 2000;

const validKey = (worldId: string | null | undefined, actorId: string | null | undefined): worldId is string =>
  typeof worldId === "string" && worldId.length > 0 && typeof actorId === "string" && actorId.length > 0;

const entryBytes = (e: CachedSay): number => 48 + e.who.length * 2 + e.text.length * 2;

export class ChatCache {
  private readonly filePath: string | null;
  private readonly maxPerBucket: number;
  private readonly maxBuckets: number;
  private readonly maxTotalBytes: number;
  private readonly debounceMs: number;
  private buckets = new Map<string, CachedSay[]>();
  private totalBytes = 0;
  private dirty = false;
  private flushTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(
    filePath: string | null = null,
    opts: { maxPerBucket?: number; maxBuckets?: number; maxTotalBytes?: number; debounceMs?: number } = {},
  ) {
    this.filePath = filePath;
    this.maxPerBucket = opts.maxPerBucket ?? MAX_PER_BUCKET;
    this.maxBuckets = opts.maxBuckets ?? MAX_BUCKETS;
    this.maxTotalBytes = opts.maxTotalBytes ?? MAX_TOTAL_BYTES;
    this.debounceMs = opts.debounceMs ?? FLUSH_DEBOUNCE_MS;
    if (this.filePath) this.load();
  }

  private bucketKey(worldId: string, actorId: string): string {
    return JSON.stringify([worldId, actorId]);
  }

  private dropOldestBucket(): boolean {
    const oldest = this.buckets.keys().next().value;
    if (oldest === undefined) return false;
    const rows = this.buckets.get(oldest);
    if (rows) for (const r of rows) this.totalBytes = Math.max(0, this.totalBytes - entryBytes(r));
    this.buckets.delete(oldest);
    return true;
  }

  private enforceBudget(keepKey: string): void {
    while (this.buckets.size > this.maxBuckets) {
      if (!this.dropOldestBucket()) break;
    }
    while (this.totalBytes > this.maxTotalBytes) {
      let dropped = false;
      for (const [k, rows] of this.buckets) {
        if (k === keepKey) continue;
        for (const r of rows) this.totalBytes = Math.max(0, this.totalBytes - entryBytes(r));
        this.buckets.delete(k);
        dropped = true;
        break;
      }
      if (dropped) continue;
      const cur = this.buckets.get(keepKey);
      if (!cur || cur.length <= 1) break;
      const ev = cur.shift()!;
      this.totalBytes = Math.max(0, this.totalBytes - entryBytes(ev));
    }
  }

  private load(): void {
    if (!this.filePath || !existsSync(this.filePath)) return;
    try {
      const raw = JSON.parse(readFileSync(this.filePath, "utf8"));
      if (!raw || raw.v !== 1 || !raw.buckets || typeof raw.buckets !== "object" || Array.isArray(raw.buckets)) {
        console.warn(`[mcpl] chat-cache ${this.filePath} has unrecognized format; starting empty`);
        return;
      }
      for (const [k, rows] of Object.entries(raw.buckets)) {
        if (!Array.isArray(rows)) continue;
        // Accept JSON tuple keys `["worldId","actorId"]` cleanly
        let parsedKey: unknown = null;
        try { parsedKey = JSON.parse(k); } catch { continue; }
        if (!Array.isArray(parsedKey) || parsedKey.length !== 2 || !validKey(parsedKey[0], parsedKey[1])) continue;
        const clean: CachedSay[] = [];
        const seen = new Set<number>();
        for (const r of rows as any[]) {
          if (!r || typeof r.seq !== "number" || !Number.isSafeInteger(r.seq) || r.seq < 0 || seen.has(r.seq)) continue;
          if (typeof r.who !== "string" || !r.who || r.who === "*") continue;
          seen.add(r.seq);
          clean.push({
            seq: r.seq,
            ts: typeof r.ts === "number" && Number.isFinite(r.ts) ? r.ts : 0,
            who: r.who,
            text: String(r.text ?? ""),
          });
        }
        if (clean.length) {
          clean.sort((a, b) => a.seq - b.seq);
          const trimmed = clean.slice(-this.maxPerBucket);
          const canon = this.bucketKey(parsedKey[0], parsedKey[1]);
          this.buckets.set(canon, trimmed);
          for (const r of trimmed) this.totalBytes += entryBytes(r);
        }
      }
      this.enforceBudget("");
    } catch (e) {
      console.warn(`[mcpl] chat-cache ${this.filePath} unreadable; starting empty:`, (e as Error).message);
    }
  }

  record(worldId: string | null | undefined, actorId: string | null | undefined, entry: CachedSay): boolean {
    if (!validKey(worldId, actorId)) return false;
    if (!Number.isSafeInteger(entry.seq) || entry.seq < 0 || !entry.who || entry.who === "*") return false;
    const k = this.bucketKey(worldId, actorId!);
    const existing = this.buckets.get(k);
    const list = existing ?? [];
    if (existing) this.buckets.delete(k);
    this.buckets.set(k, list);

    const clean: CachedSay = {
      seq: entry.seq,
      ts: Number.isFinite(entry.ts) ? entry.ts : Date.now(),
      who: String(entry.who),
      text: String(entry.text ?? ""),
    };

    const last = list.length ? list[list.length - 1] : null;
    if (!last || clean.seq > last.seq) {
      list.push(clean);
    } else if (clean.seq === last.seq) {
      return false;
    } else {
      let lo = 0, hi = list.length - 1;
      while (lo <= hi) {
        const mid = (lo + hi) >> 1;
        const s = list[mid].seq;
        if (s === clean.seq) return false;
        if (s < clean.seq) lo = mid + 1;
        else hi = mid - 1;
      }
      list.splice(lo, 0, clean);
    }
    this.totalBytes += entryBytes(clean);
    while (list.length > this.maxPerBucket) {
      const ev = list.shift()!;
      this.totalBytes = Math.max(0, this.totalBytes - entryBytes(ev));
    }
    this.enforceBudget(k);
    this.scheduleFlush();
    return true;
  }

  /** Oldest `limit` cached says strictly after `afterSeq` for `(worldId, actorId)`. */
  readSince(worldId: string | null | undefined, actorId: string | null | undefined, afterSeq: number, limit: number): { said: CachedSay[]; more: boolean } {
    if (!validKey(worldId, actorId) || !Number.isFinite(afterSeq)) return { said: [], more: false };
    const n = Math.floor(limit);
    if (!(n > 0)) return { said: [], more: false };
    const list = this.buckets.get(this.bucketKey(worldId, actorId!));
    if (!list?.length) return { said: [], more: false };
    let lo = 0, hi = list.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (list[mid].seq <= afterSeq) lo = mid + 1;
      else hi = mid;
    }
    const slice = list.slice(lo, lo + n);
    return { said: slice.map((x) => ({ ...x })), more: lo + n < list.length };
  }

  /** Newest `limit` cached says for `(worldId, actorId)`. */
  recent(worldId: string | null | undefined, actorId: string | null | undefined, limit: number): { says: CachedSay[]; truncated: boolean } {
    if (!validKey(worldId, actorId)) return { says: [], truncated: false };
    const list = this.buckets.get(this.bucketKey(worldId, actorId!));
    if (!list?.length) return { says: [], truncated: false };
    const n = Math.floor(limit);
    if (!(n > 0)) return { says: [], truncated: true };
    return {
      says: list.slice(-n).map((x) => ({ ...x })),
      truncated: list.length > n,
    };
  }

  /** Scrub redacted stream seqs across ALL actor buckets for `worldId` and persist immediately (#546).
   *  Ensures an operator's door-side transcript cache never retains a say after the operator redacts it. */
  purgeSeqs(worldId: string | null | undefined, seqs: Iterable<number>): number {
    if (typeof worldId !== "string" || !worldId) return 0;
    const drop = new Set<number>();
    for (const s of seqs) if (typeof s === "number" && Number.isSafeInteger(s) && s >= 0) drop.add(s);
    if (!drop.size) return 0;
    let removed = 0;
    for (const [k, rows] of [...this.buckets.entries()]) {
      let parsed: unknown = null;
      try { parsed = JSON.parse(k); } catch { continue; }
      if (!Array.isArray(parsed) || parsed[0] !== worldId) continue;
      const kept: CachedSay[] = [];
      for (const r of rows) {
        if (drop.has(r.seq)) {
          removed++;
          this.totalBytes = Math.max(0, this.totalBytes - entryBytes(r));
        } else {
          kept.push(r);
        }
      }
      if (kept.length !== rows.length) {
        if (kept.length) this.buckets.set(k, kept);
        else this.buckets.delete(k);
      }
    }
    if (removed > 0) {
      this.dirty = true;
      this.flush();
    }
    return removed;
  }

  private scheduleFlush(): void {
    if (!this.filePath) return;
    this.dirty = true;
    if (this.flushTimer) return;
    this.flushTimer = setTimeout(() => {
      this.flushTimer = null;
      this.flush();
    }, this.debounceMs);
    (this.flushTimer as unknown as { unref?: () => void }).unref?.();
  }

  flush(): boolean {
    if (this.flushTimer) {
      clearTimeout(this.flushTimer);
      this.flushTimer = null;
    }
    if (!this.filePath || !this.dirty) return true;
    try {
      const buckets: Record<string, CachedSay[]> = {};
      for (const [k, v] of this.buckets) buckets[k] = v;
      writePrivate(this.filePath, JSON.stringify({ v: 1, buckets }));
      this.dirty = false;
      return true;
    } catch (e) {
      // Keep this.dirty = true so a subsequent flush (or shutdown) retries persisting buffered says.
      console.error("[mcpl] chat-cache persist failed:", (e as Error).message);
      return false;
    }
  }
}
