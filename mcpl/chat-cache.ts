// mcpl/chat-cache.ts — agent-local personal chat transcript cache (#546, Model A).
// Persists ONLY says actually delivered to an authenticated agent, stored as one append-only 0600 JSONL file
// per actor under `cacheDir` (`<actorId>.jsonl`) keyed internally by `(worldId, seq)` so:
//   - returning to a world keeps what the agent was present to hear across reconnects, travels, and restarts,
//   - speech from before the agent's first visit or while away stays unseen (#67 privacy),
//   - one actor's volume never evicts another actor's transcript (no shared bucket cap),
//   - hot-path appends are O(1) async line appends with zero synchronous fsync or full-file rewrite,
//   - operator redactions (`purgeSeqs`) rewrite only affected actor files atomically with `writePrivate` (0600),
//   - world resets/forks (new genesis worldId) and distinct agent identities (actorId) never collide.
import { appendFileSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync } from "node:fs";
import { appendFile } from "node:fs/promises";
import { join } from "node:path";
import { writePrivate } from "../server/fs-util.ts";

export type CachedSay = { seq: number; ts: number; who: string; text: string };
const CACHE_VERSION = 2;

const MAX_PER_WORLD = 2000;
const FLUSH_DEBOUNCE_MS = 100;
const SAFE_ACTOR_RE = /^[A-Za-z0-9_.-]{1,128}$/;

const validKey = (worldId: string | null | undefined, actorId: string | null | undefined): worldId is string =>
  typeof worldId === "string" && worldId.length > 0 && typeof actorId === "string" && SAFE_ACTOR_RE.test(actorId) && actorId !== "." && actorId !== "..";

type ActorState = {
  /** worldId -> ascending CachedSay[] (bounded to maxPerBucket). */
  worlds: Map<string, CachedSay[]>;
  /** Total lines currently on disk in `<actorId>.jsonl` (triggers compaction past 2 * maxPerBucket). */
  diskLines: number;
  /** Unflushed JSONL lines queued for O(1) append. */
  pending: string[];
  /** True when compaction or redaction requires an atomic rewrite of this actor's file. */
  needsRewrite: boolean;
  /** True once loaded from disk (if cacheDir is set). */
  loaded: boolean;
};

export class ChatCache {
  private readonly dirPath: string | null;
  private readonly maxPerBucket: number;
  private readonly debounceMs: number;
  private actors = new Map<string, ActorState>();
  private flushTimer: ReturnType<typeof setTimeout> | null = null;
  private asyncFlushing = false;

  constructor(
    dirPath: string | null = null,
    opts: { maxPerBucket?: number; debounceMs?: number } = {},
  ) {
    this.dirPath = dirPath;
    this.maxPerBucket = opts.maxPerBucket ?? MAX_PER_WORLD;
    this.debounceMs = opts.debounceMs ?? FLUSH_DEBOUNCE_MS;
  }

  private fileFor(actorId: string): string | null {
    return this.dirPath ? join(this.dirPath, `${actorId}.jsonl`) : null;
  }

  private ensureDir(): boolean {
    if (!this.dirPath) return false;
    try {
      mkdirSync(this.dirPath, { recursive: true, mode: 0o700 });
      return true;
    } catch (e) {
      console.error(`[mcpl] chat-cache mkdir ${this.dirPath} failed:`, (e as Error).message);
      return false;
    }
  }

  private getActor(actorId: string): ActorState {
    let st = this.actors.get(actorId);
    if (!st) {
      st = { worlds: new Map(), diskLines: 0, pending: [], needsRewrite: false, loaded: false };
      this.actors.set(actorId, st);
    }
    if (!st.loaded) {
      st.loaded = true;
      this.loadActor(actorId, st);
    }
    return st;
  }

  private loadActor(actorId: string, st: ActorState): void {
    const file = this.fileFor(actorId);
    if (!file || !existsSync(file)) return;
    try {
      if (lstatSync(file).isSymbolicLink()) {
        console.warn(`[mcpl] chat-cache ${file} is a symlink; skipping`);
        return;
      }
      const raw = readFileSync(file, "utf8");
      const lines = raw.split("\n");
      let badLines = 0;
      const seen = new Map<string, Set<number>>();
      for (const line of lines) {
        if (!line.trim()) continue;
        st.diskLines++;
        let r: any;
        try { r = JSON.parse(line); } catch { badLines++; continue; }
        if (!r || typeof r.w !== "string" || !r.w) { badLines++; continue; }
        if (typeof r.seq !== "number" || !Number.isSafeInteger(r.seq) || r.seq < 0) { badLines++; continue; }
        if (typeof r.who !== "string" || !r.who || r.who === "*") { badLines++; continue; }
        const legacy = r.v !== CACHE_VERSION;
        const seq = legacy ? Math.floor(r.seq / 1000) : r.seq;
        if (legacy) st.needsRewrite = true;
        let s = seen.get(r.w);
        if (!s) seen.set(r.w, (s = new Set()));
        if (s.has(seq)) continue;
        s.add(seq);
        let list = st.worlds.get(r.w);
        if (!list) st.worlds.set(r.w, (list = []));
        list.push({
          seq,
          ts: typeof r.ts === "number" && Number.isFinite(r.ts) ? r.ts : 0,
          who: r.who,
          text: String(r.text ?? ""),
        });
      }
      if (badLines > 0) {
        console.warn(`[mcpl] chat-cache ${file}: skipped ${badLines} unreadable line(s)`);
      }
      for (const [w, list] of st.worlds) {
        list.sort((a, b) => a.seq - b.seq);
        if (list.length > this.maxPerBucket) {
          list.splice(0, list.length - this.maxPerBucket);
          st.needsRewrite = true;
        }
      }
      if (st.needsRewrite && this.dirPath) this.flushActorSync(actorId, st);
    } catch (e) {
      console.warn(`[mcpl] chat-cache ${file} unreadable; starting empty:`, (e as Error).message);
    }
  }

  record(worldId: string | null | undefined, actorId: string | null | undefined, entry: CachedSay): boolean {
    if (!validKey(worldId, actorId)) return false;
    if (!Number.isSafeInteger(entry.seq) || entry.seq < 0 || !entry.who || entry.who === "*") return false;
    const st = this.getActor(actorId!);
    let list = st.worlds.get(worldId);
    if (!list) st.worlds.set(worldId, (list = []));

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

    if (list.length > this.maxPerBucket) {
      list.splice(0, list.length - this.maxPerBucket);
    }

    if (this.dirPath) {
      st.pending.push(JSON.stringify({ v: CACHE_VERSION, w: worldId, seq: clean.seq, ts: clean.ts, who: clean.who, text: clean.text }) + "\n");
      const totalKept = [...st.worlds.values()].reduce((a, b) => a + b.length, 0);
      if (st.diskLines + st.pending.length > Math.max(this.maxPerBucket * 2, totalKept * 2)) {
        st.needsRewrite = true;
      }
      this.scheduleFlush();
    }
    return true;
  }

  /** Oldest `limit` cached says strictly after `afterSeq` for `(worldId, actorId)`. */
  readSince(worldId: string | null | undefined, actorId: string | null | undefined, afterSeq: number, limit: number, keep: (s: CachedSay) => boolean = () => true): { said: CachedSay[]; more: boolean } {
    if (!validKey(worldId, actorId) || !Number.isFinite(afterSeq)) return { said: [], more: false };
    const n = Math.floor(limit);
    if (!(n > 0)) return { said: [], more: false };
    const list = this.getActor(actorId!).worlds.get(worldId)?.filter(keep);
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
  recent(worldId: string | null | undefined, actorId: string | null | undefined, limit: number, keep: (s: CachedSay) => boolean = () => true): { says: CachedSay[]; truncated: boolean } {
    if (!validKey(worldId, actorId)) return { says: [], truncated: false };
    const list = this.getActor(actorId!).worlds.get(worldId)?.filter(keep);
    if (!list?.length) return { says: [], truncated: false };
    const n = Math.floor(limit);
    if (!(n > 0)) return { says: [], truncated: true };
    return {
      says: list.slice(-n).map((x) => ({ ...x })),
      truncated: list.length > n,
    };
  }

  /** Scrub redacted stream seqs across ALL actor files for `worldId` and rewrite affected files atomically (#546). */
  purgeSeqs(worldId: string | null | undefined, seqs: Iterable<number>): number {
    if (typeof worldId !== "string" || !worldId) return 0;
    const drop = new Set<number>();
    for (const s of seqs) if (typeof s === "number" && Number.isSafeInteger(s) && s >= 0) drop.add(s);
    if (!drop.size) return 0;

    // Ensure every persisted actor file in cacheDir is inspected so offline actors are scrubbed too.
    if (this.dirPath && existsSync(this.dirPath)) {
      try {
        for (const f of readdirSync(this.dirPath)) {
          if (!f.endsWith(".jsonl")) continue;
          const actorId = f.slice(0, -6);
          if (SAFE_ACTOR_RE.test(actorId) && actorId !== "." && actorId !== "..") this.getActor(actorId);
        }
      } catch { }
    }

    let removed = 0;
    const touched: string[] = [];
    for (const [actorId, st] of this.actors) {
      const rows = st.worlds.get(worldId);
      if (!rows?.length) continue;
      const kept = rows.filter((r) => !drop.has(r.seq));
      if (kept.length !== rows.length) {
        removed += rows.length - kept.length;
        if (kept.length) st.worlds.set(worldId, kept);
        else st.worlds.delete(worldId);
        st.needsRewrite = true;
        st.pending.length = 0;
        touched.push(actorId);
      }
    }
    if (touched.length && this.dirPath) {
      for (const actorId of touched) this.flushActorSync(actorId, this.actors.get(actorId)!);
    }
    return removed;
  }

  private serializeActor(st: ActorState): { text: string; lines: number } {
    const out: string[] = [];
    for (const [w, rows] of st.worlds) {
      for (const r of rows) {
        out.push(JSON.stringify({ v: CACHE_VERSION, w, seq: r.seq, ts: r.ts, who: r.who, text: r.text }));
      }
    }
    return { text: out.length ? out.join("\n") + "\n" : "", lines: out.length };
  }

  private scheduleFlush(): void {
    if (!this.dirPath || this.flushTimer) return;
    this.flushTimer = setTimeout(() => {
      this.flushTimer = null;
      void this.flushAsync();
    }, this.debounceMs);
    (this.flushTimer as unknown as { unref?: () => void }).unref?.();
  }

  private async flushAsync(): Promise<void> {
    if (!this.dirPath || this.asyncFlushing) return;
    this.asyncFlushing = true;
    try {
      if (!this.ensureDir()) return;
      for (const [actorId, st] of this.actors) {
        if (!st.needsRewrite && !st.pending.length) continue;
        const file = this.fileFor(actorId)!;
        if (st.needsRewrite) {
          this.flushActorSync(actorId, st);
        } else {
          const batch = st.pending.splice(0);
          try {
            if (existsSync(file) && lstatSync(file).isSymbolicLink()) {
              throw new Error(`${file} is a symlink: refused`);
            }
            await appendFile(file, batch.join(""), { mode: 0o600 });
            st.diskLines += batch.length;
          } catch (e) {
            // Re-queue failed lines at the front so a subsequent flush retries.
            st.pending.unshift(...batch);
            console.error("[mcpl] chat-cache append failed:", (e as Error).message);
          }
        }
      }
    } finally {
      this.asyncFlushing = false;
      for (const st of this.actors.values()) {
        if (st.needsRewrite || st.pending.length) { this.scheduleFlush(); break; }
      }
    }
  }

  /** Flush pending lines for a single actor immediately (e.g. on session close). */
  flushActor(actorId: string | null | undefined): boolean {
    if (!this.dirPath || !actorId) return true;
    const st = this.actors.get(actorId);
    if (!st || (!st.needsRewrite && !st.pending.length)) return true;
    return this.flushActorSync(actorId, st);
  }

  private flushActorSync(actorId: string, st: ActorState): boolean {
    if (!this.dirPath) return true;
    if (!st.needsRewrite && !st.pending.length) return true;
    if (!this.ensureDir()) return false;
    const file = this.fileFor(actorId)!;
    try {
      if (st.needsRewrite) {
        const { text, lines } = this.serializeActor(st);
        writePrivate(file, text);
        st.diskLines = lines;
        st.pending.length = 0;
        st.needsRewrite = false;
      } else {
        if (existsSync(file) && lstatSync(file).isSymbolicLink()) {
          throw new Error(`${file} is a symlink: refused`);
        }
        const batch = st.pending.join("");
        appendFileSync(file, batch, { mode: 0o600 });
        st.diskLines += st.pending.length;
        st.pending.length = 0;
      }
      return true;
    } catch (e) {
      console.error("[mcpl] chat-cache flush failed:", (e as Error).message);
      return false;
    }
  }

  /** Synchronous flush (used on shutdown and in tests). Returns false if any actor write failed (retaining unsaved data). */
  flush(): boolean {
    if (this.flushTimer) {
      clearTimeout(this.flushTimer);
      this.flushTimer = null;
    }
    if (!this.dirPath) return true;
    let allOk = true;
    for (const [actorId, st] of this.actors) {
      if (!st.needsRewrite && !st.pending.length) continue;
      if (!this.flushActorSync(actorId, st)) allOk = false;
    }
    return allOk;
  }
}
