// Stage-frame recording (RECORD_FRAMES=1) with a bounded footprint (#155): logrotate's size + compress, journald's
// per-store budget and free-space floor. Settings: docs/operator/LIVE-EVENT-RUNBOOK.md (FRAMES_*).
import { appendFileSync, createReadStream, createWriteStream, readdirSync, renameSync, rmSync, statSync, statfsSync } from "node:fs";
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
/** Why recording stopped under the disk floor (every world; latched until restart), or null. /health reports it. */
export const framesStatus = { stopped: null as string | null };

const mb = (n: number) => (n / 1_000_000).toFixed(1);
// frames-<boot ms>-<segment>.jsonl[.gz]; the boot-only name of a server before #155 reads as segment 0
const SEGMENT = /^frames-(\d+)(?:-(\d+))?\.jsonl(\.gz)?$/;

/** A world's closed (gzipped) segments, oldest first: one performance is one boot's segments in this order. */
export function closedSegments(dir: string): { name: string; size: number }[] {
  const out: { name: string; size: number; boot: number; seg: number }[] = [];
  for (const name of readdirSync(dir)) {
    const m = SEGMENT.exec(name);
    if (m?.[3]) try { out.push({ name, size: statSync(join(dir, name)).size, boot: Number(m[1]), seg: Number(m[2] ?? 0) }); } catch { }
  }
  return out.sort((a, b) => a.boot - b.boot || a.seg - b.seg).map(({ name, size }) => ({ name, size }));
}

/** One world's recorder: appends to the open segment, closes it at FRAMES_SEGMENT_MB, gzips it aside, then trims the oldest. */
export class FrameRecorder {
  private path: string | null = null;
  private seg = 0;
  private bytes = 0;
  private roster = "";
  private checkedAt = -Infinity;
  private swept = false;
  private work: Promise<void> = Promise.resolve();
  constructor(readonly dir: string, readonly label: string, readonly boot = Date.now()) {}

  /** One frame line, preceded by a roster line when the roster changed (every segment opens with one). */
  append(roster: string, frame: string, now = Date.now()): void {
    if (framesStatus.stopped) { this.close(); return; }
    if (now - this.checkedAt >= 1000) { this.checkedAt = now; if (!this.aboveFloor()) return; }
    if (!this.path) this.open();
    let text = "";
    if (roster !== this.roster) { this.roster = roster; text += `{"type":"roster","t":${now},"roster":${roster}}\n`; }
    text += frame + "\n";
    appendFileSync(this.path!, text);
    this.bytes += Buffer.byteLength(text);
    if (this.bytes >= framesConfig.segmentBytes) this.close();
  }

  /** Close the open segment (it is gzipped and the budget applied, in the background). */
  close(): void {
    const p = this.path; if (!p) return;
    this.path = null;
    this.queue(() => gzip(p, this.label));
  }

  /** Settles once every queued gzip and trim has run. */
  idle(): Promise<void> { return this.work; }

  private queue(job: () => Promise<void>) { this.work = this.work.then(job).then(() => this.trim()); }

  private aboveFloor(): boolean {
    const free = framesDisk.free(this.dir);
    if (free === null || free >= framesConfig.minFreeBytes) return true;
    framesStatus.stopped = `${mb(free)} MB free, under FRAMES_MIN_FREE_MB=${mb(framesConfig.minFreeBytes)}`;
    console.error(`[world:${this.label}] ⏹ stage-frame recording STOPPED in every world: ${framesStatus.stopped}. Free space and restart to resume (/health: recording "stopped")`);
    this.close();
    return false;
  }

  private open() {
    if (!this.swept) { this.swept = true; this.sweep(); }
    this.path = join(this.dir, `frames-${this.boot}-${String(++this.seg).padStart(4, "0")}.jsonl`);
    this.bytes = 0; this.roster = "";
    console.log(`[world:${this.label}] ⏺ recording stage frames → ${this.path}`);
  }

  // an earlier boot's open segment (a crash, a restart, a pre-#155 file) is gzipped now; a half-made .gz.tmp is dropped
  private sweep() {
    for (const name of readdirSync(this.dir)) {
      if (/^frames-.*\.gz\.tmp$/.test(name)) rmSync(join(this.dir, name), { force: true });
      else if (SEGMENT.exec(name) && !name.endsWith(".gz")) { const p = join(this.dir, name); this.queue(() => gzip(p, this.label)); }
    }
  }

  // journald's SystemMaxUse per world: oldest first, never the newest, each deletion logged
  private trim() {
    const segs = closedSegments(this.dir);
    let total = segs.reduce((s, x) => s + x.size, 0);
    for (const s of segs.slice(0, -1)) {
      if (total <= framesConfig.keepBytes) break;
      try { rmSync(join(this.dir, s.name)); total -= s.size; } catch { continue; }
      console.warn(`[world:${this.label}] ⏺ deleted the oldest stage-frame segment ${s.name} (${mb(s.size)} MB): this world's segments passed FRAMES_KEEP_MB=${mb(framesConfig.keepBytes)}`);
    }
  }
}

// written aside and renamed into place, then the raw file goes: a crash at any step leaves the raw file to sweep again
async function gzip(raw: string, label: string): Promise<void> {
  const tmp = raw + ".gz.tmp";
  try {
    const size = statSync(raw).size;
    await pipeline(createReadStream(raw), createGzip(), createWriteStream(tmp));
    renameSync(tmp, raw + ".gz"); rmSync(raw);
    console.log(`[world:${label}] ⏺ closed stage-frame segment ${raw}.gz (${mb(size)} MB → ${mb(statSync(raw + ".gz").size)} MB)`);
  } catch (err) {
    rmSync(tmp, { force: true });
    console.error(`[world:${label}] gzip of stage-frame segment ${raw} failed; it stays raw`, err);
  }
}
