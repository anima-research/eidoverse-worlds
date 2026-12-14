// Stage-frame recording (RECORD_FRAMES=1) with a bounded footprint (#155): logrotate's size + compress, journald's
// per-store budget and SystemKeepFree pause. Settings: docs/operator/LIVE-EVENT-RUNBOOK.md (FRAMES_*).
import { appendFileSync, existsSync, createReadStream, createWriteStream, readdirSync, renameSync, rmSync, statSync, statfsSync } from "node:fs";
import { createGzip } from "node:zlib";
import { pipeline } from "node:stream/promises";
import { join } from "node:path";
import { envNumber } from "./limits.ts";

export const framesConfig = {
  segmentBytes: envNumber("FRAMES_SEGMENT_MB", 256, (n) => n > 0) * 1_000_000,
  keepBytes: envNumber("FRAMES_KEEP_MB", 10_000, (n) => n > 0) * 1_000_000,
  minFreeBytes: envNumber("FRAMES_MIN_FREE_MB", 2048, (n) => n >= 0) * 1_000_000,
};
/** The disk the worlds live on; a test swaps `free`. */
export const framesDisk = {
  free(dir: string): number | null { try { const f = statfsSync(dir); return Number(f.bavail) * Number(f.bsize); } catch { return null; } },
};
/** Why recording is paused right now (under the disk floor, or a write failed), or null. /health reports it. */
export const framesStatus = { stopped: null as string | null };

const mb = (n: number) => (n / 1_000_000).toFixed(1);
// frames-<boot ms>-<segment>.jsonl[.gz]; the boot-only name of a server before #155 reads as segment 0
const SEGMENT = /^frames-(\d+)(?:-(\d+))?\.jsonl(\.gz)?$/;

/** A world's segments, oldest first (one performance is one boot's segments in this order): gzipped, or with gz=false raw. */
export function segments(dir: string, gz = true): { name: string; size: number }[] {
  const out: { name: string; size: number; boot: number; seg: number }[] = [];
  for (const name of readdirSync(dir)) {
    const m = SEGMENT.exec(name);
    if (m && !!m[3] === gz) try { out.push({ name, size: statSync(join(dir, name)).size, boot: Number(m[1]), seg: Number(m[2] ?? 0) }); } catch { }
  }
  return out.sort((a, b) => a.boot - b.boot || a.seg - b.seg).map(({ name, size }) => ({ name, size }));
}

// one gzip at a time for the whole server, so a backlog never fills libuv's pool; each job catches its own error
let chain: Promise<void> = Promise.resolve();
const enqueue = (label: string, job: () => Promise<void>) => {
  chain = chain.then(job).catch((err) => console.error(`[world:${label}] stage-frame compaction failed`, err));
};
/** Settles once every queued gzip and trim has run. */
export const framesIdle = () => chain;

// journald's SystemKeepFree: checked once a second, paused under the floor, resumed above it; logged once each way
let checkedAt = -Infinity, announced: string | null = null;
function pause(kind: string, why: string, label: string) {
  framesStatus.stopped = why;
  if (announced !== kind) { announced = kind; console.error(`[world:${label}] ⏸ stage-frame recording PAUSED in every world: ${why}. It resumes by itself (/health: recording "stopped")`); }
}
function check(dir: string, label: string, now: number) {
  if (now - checkedAt < 1000) return;
  checkedAt = now;
  const free = framesDisk.free(dir);
  if (free !== null && free < framesConfig.minFreeBytes) pause("floor", `${mb(free)} MB free, under FRAMES_MIN_FREE_MB=${mb(framesConfig.minFreeBytes)}`, label);
  else framesStatus.stopped = null;   // a retry: "resumed" is said once a write lands
}

/** One world's recorder: appends to the open segment, closes it at FRAMES_SEGMENT_MB, gzips it aside, then trims the oldest. */
export class FrameRecorder {
  private path: string | null = null;
  private seg = 0;
  private swept = false;
  private bytes = 0;
  private roster = "";
  constructor(readonly dir: string, readonly label: string, readonly boot = Date.now()) {}

  /** One frame line, preceded by a roster line when the roster changed (every segment opens with one). Never throws. */
  append(roster: string, frame: string, now = Date.now()): void {
    check(this.dir, this.label, now);
    if (framesStatus.stopped) { this.close(); return; }
    if (!this.path) {
      if (!this.swept) { this.swept = true; enqueue(this.label, () => this.compact()); }   // an earlier boot's leftovers
      this.path = join(this.dir, `frames-${this.boot}-${String(++this.seg).padStart(4, "0")}.jsonl`); this.bytes = 0; this.roster = "";
    }
    const text = (roster !== this.roster ? `{"type":"roster","t":${now},"roster":${roster}}\n` : "") + frame + "\n";
    try { appendFileSync(this.path, text); } catch (err) {
      pause("write", `a write to ${this.path} failed (${(err as NodeJS.ErrnoException).code ?? err})`, this.label);
      this.close(); return;
    }
    if (this.bytes === 0) console.log(`[world:${this.label}] ⏺ recording stage frames → ${this.path}`);
    if (announced) { announced = null; console.log(`[world:${this.label}] ⏺ stage-frame recording resumed`); }
    this.roster = roster; this.bytes += Buffer.byteLength(text);
    if (this.bytes >= framesConfig.segmentBytes) this.close();
  }

  /** Close the open segment; this world's raw segments are then gzipped, oldest first, and its budget applied. */
  close(): void {
    const p = this.path; if (!p) return;
    this.path = null;
    if (this.bytes === 0 && !existsSync(p)) { this.seg--; return; }   // nothing landed: the number is used again
    enqueue(this.label, () => this.compact());
  }

  // every raw segment but the open one: a crash's, a restart's, a pre-#155 file, or one left raw for want of room
  private async compact() {
    for (const name of readdirSync(this.dir)) if (/^frames-.*\.gz\.tmp$/.test(name)) rmSync(join(this.dir, name), { force: true });
    for (const s of segments(this.dir, false)) {
      if (join(this.dir, s.name) === this.path) continue;
      const free = framesDisk.free(this.dir);
      if (free !== null && free - s.size / 4 < framesConfig.minFreeBytes) {
        console.warn(`[world:${this.label}] ⏺ left ${s.name} raw: ${mb(free)} MB free has no room for its gzip above FRAMES_MIN_FREE_MB (tried again at the next close)`);
        continue;
      }
      await gzip(join(this.dir, s.name), s.size, this.label);
    }
    this.trim();
  }

  // journald's SystemMaxUse per world: oldest first, never the newest, each deletion logged
  private trim() {
    const segs = segments(this.dir);
    let total = segs.reduce((s, x) => s + x.size, 0);
    for (const s of segs.slice(0, -1)) {
      if (total <= framesConfig.keepBytes) break;
      try { rmSync(join(this.dir, s.name)); total -= s.size; } catch { continue; }
      console.warn(`[world:${this.label}] ⏺ deleted the oldest stage-frame segment ${s.name} (${mb(s.size)} MB): this world's segments passed FRAMES_KEEP_MB=${mb(framesConfig.keepBytes)}`);
    }
  }
}

// written aside and renamed into place, then the raw file goes: a crash at any step leaves the raw file to compact again
async function gzip(raw: string, size: number, label: string): Promise<void> {
  const tmp = raw + ".gz.tmp";
  try {
    await pipeline(createReadStream(raw), createGzip(), createWriteStream(tmp));
    const gz = statSync(tmp).size;
    renameSync(tmp, raw + ".gz"); rmSync(raw);
    console.log(`[world:${label}] ⏺ closed stage-frame segment ${raw}.gz (${mb(size)} MB → ${mb(gz)} MB)`);
  } catch (err) {
    rmSync(tmp, { force: true });
    console.error(`[world:${label}] gzip of stage-frame segment ${raw} failed; it stays raw`, err);
  }
}
