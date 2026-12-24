import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { ROOT, WORLDS_DIR } from "./config.ts";
import { atomicWrite } from "./fsutil.ts";
import { windowLimiter } from "./ratewindow.ts";
import { workerReport } from "./worker-report.ts";
import { sha256 } from "../shared/protocol/hash.js";

/** What a PDF says: its page count, its first page's size in points, the title it carries, and each page's words (null: that page can't be read; `text`
 *  ends early past pdfTextConfig's caps). `cut`: the reader was stopped, or its time ran out, before the end. */
export type PdfText = { pages: number; size: [number, number]; title?: string; text: (string | null)[]; cut?: true };
type Said = PdfText | { error: string; detail?: string };

/** Raised when pdf-text-run.ts or the pdf.js it runs reads differently: every kept reading is then made again. */
export const PDF_TEXT_VERSION = 2;
export const pdfTextConfig = {
  runner: join(ROOT, "server", "pdf-text-run.ts"),
  /** on the clock, for a machine that has little time for it */
  timeoutMs: 100_000, graceMs: 3_000, maxOut: 32 << 20,
  /** the pages read, the characters kept over all of them and of one, the processor time after which it begins no other page, and the memory it may take */
  pagesMax: 2_000, charsMax: 4_000_000, pageMax: 200_000, readMs: 25_000, memoryMax: 1_536 * 2 ** 20,
  /** PDFs waiting behind the one being read */
  queueMax: 16,
  /** readings kept: how many in memory, how many bytes on disk */
  memoMax: 8, diskBytes: 512 << 20,
  /** a reading that was cut short, or that its reader died of, is made again when somebody asks after this long, so many times */
  againMs: 30_000, againMax: 2,
};
/** New readings a minute: per asking address, and for the whole process. One kept on disk costs its parsing: so many a minute may be fetched from
 *  there. One in memory costs nothing. */
export const PDF_TEXT_PER_ADDRESS = 10;
export const PDF_TEXT_PER_MINUTE = 60;
const gate = windowLimiter(PDF_TEXT_PER_ADDRESS, PDF_TEXT_PER_MINUTE), fetches = windowLimiter(3 * PDF_TEXT_PER_ADDRESS, 4 * PDF_TEXT_PER_MINUTE);
export const resetPdfTextBudget = () => { gate.reset(); fetches.reset(); };
/** Refused before any work: 429 (rate) or 503 (the queue is full), in words, with a retry. */
export class PdfTextBusy extends Error {
  constructor(message: string, readonly status: 429 | 503, readonly retryAfter: number) { super(message); }
}
/** The file itself can't be read as a PDF (locked, broken): the answer stands until the file changes. */
export class PdfUnreadable extends Error {}

/** Beside the worlds, where nothing is served from: a document is read by whoever has its address, and /library lists its folders. */
const DIR = join(WORLDS_DIR, ".pdf-text");
const memo = new Map<string, Said>(), died = new Set<string>(), short = new Map<string, { at: number; tries: number }>();
const running = new Map<string, Promise<PdfText>>();
let queue: Promise<unknown> = Promise.resolve(), waiting = 0;
export const pdfTextStats = () => ({ waiting, memo: memo.size, running: running.size });

const keyOf = (file: string) => { const st = statSync(file); return sha256(`${PDF_TEXT_VERSION}|${file}|${st.size}|${st.mtimeMs}`); };
const answer = (said: Said): PdfText => { if ("error" in said) throw new PdfUnreadable(said.error); return said; };
function remember(key: string, said: Said) {
  memo.delete(key); memo.set(key, said);
  while (memo.size > pdfTextConfig.memoMax) memo.delete(memo.keys().next().value!);
  return said;
}
function kept(key: string, address?: string | null): Said | undefined {
  const hit = memo.get(key); if (hit) return remember(key, hit);
  if (address !== undefined && existsSync(join(DIR, `${key}.json`))) { const g = fetches.grant(address); if (!g.ok) throw new PdfTextBusy(`too many different PDFs asked for in a minute — try again in ${g.retryAfter}s`, 429, g.retryAfter); }
  try { return remember(key, JSON.parse(readFileSync(join(DIR, `${key}.json`), "utf8"))); } catch { return undefined; }
}
function pruneDisk() {
  const files = readdirSync(DIR).filter((n) => n.endsWith(".json")).flatMap((n) => { try { const st = statSync(join(DIR, n)); return [{ n, t: st.mtimeMs, bytes: st.size }]; } catch { return []; } });
  let held = files.reduce((sum, f) => sum + f.bytes, 0);
  if (held <= pdfTextConfig.diskBytes) return;
  for (const f of files.sort((a, b) => a.t - b.t)) {
    if (held <= pdfTextConfig.diskBytes * 0.9) break;
    try { unlinkSync(join(DIR, f.n)); held -= f.bytes; } catch { }
  }
}

/** What the PDF at `file` says: kept, else queued and read by one worker at a time. `address`: who asks, for the rate (null counts
 *  toward the total only; left out: the server's own ask, not counted). */
export async function pdfText(file: string, asker: { address?: string | null } = {}): Promise<PdfText> {
  const key = keyOf(file), hit = kept(key, asker.address), was = short.get(key);
  if (hit && !(was && was.tries <= pdfTextConfig.againMax && Date.now() - was.at >= pdfTextConfig.againMs)) return answer(hit);
  try { return await reading(file, key, asker); } catch (e) { if (hit) return answer(hit); throw e; }
}
async function reading(file: string, key: string, { address }: { address?: string | null }): Promise<PdfText> {
  const inflight = running.get(key);
  if (inflight) return inflight;
  if (waiting >= pdfTextConfig.queueMax) throw new PdfTextBusy(`${waiting} PDFs are waiting to be read here — ask again in a minute`, 503, 60);
  if (address !== undefined) {
    const g = gate.grant(address);
    if (!g.ok) throw new PdfTextBusy(g.which === "address"
      ? `PDF rate limit (${PDF_TEXT_PER_ADDRESS} new files a minute) — a file already read is answered at once; try again in ${g.retryAfter}s`
      : `the server is busy reading PDFs (${PDF_TEXT_PER_MINUTE} new files a minute in all) — try again in ${g.retryAfter}s`, 429, g.retryAfter);
  }
  waiting++;
  const run = queue.then(async () => {
    waiting--;
    const { runner, pagesMax, charsMax, pageMax, readMs, memoryMax } = pdfTextConfig; let said: Said, lasts = true;
    try { said = await workerReport([runner, file, ...[pagesMax, charsMax, pageMax, readMs, memoryMax].map(String)], pdfTextConfig, { what: "reading this PDF", tag: "pdf", subject: file, early: true }); }
    catch (e) {   // a reader that dies is no verdict on the file, but one that dies twice of it is, and so is time run out: for as long as this process keeps it
      if (!/timed out$/.test((e as Error).message) && !died.has(key)) { died.add(key); throw e; }
      said = { error: `it can't be read here: ${(e as Error).message}` }; lasts = false;
    }
    if (!("error" in said) && !said.text.length) said.cut = true;   // stopped after it had said what the file is
    if ("cut" in said) lasts = false;
    if (short.size > 1000) short.clear();
    if (lasts) short.delete(key); else short.set(key, { at: Date.now(), tries: (short.get(key)?.tries ?? 0) + 1 });
    if ("error" in said) { console.warn(`[pdf] ${file}: ${said.error}${said.detail ? ` ${JSON.stringify(said.detail)}` : ""}`); said = { error: said.error }; }
    if (keyOf(file) !== key) throw new Error("this PDF changed while it was read — ask again");
    remember(key, said);
    if (lasts) try { mkdirSync(DIR, { recursive: true }); atomicWrite(join(DIR, `${key}.json`), JSON.stringify(said)); pruneDisk(); } catch { }
    return answer(said);
  });
  running.set(key, run);
  queue = run.catch(() => {});
  void run.finally(() => running.delete(key)).catch(() => {});
  return run;
}

const AROUND = 80;
type Page = { said: string; low: string };
const folded = new WeakMap<(string | null)[], Page[]>();
/** A text for comparing, a character for a character (the Turkish capital \u0130 is the only one whose small letter is two): small letters, and the marks a
 *  book prints (\u2019 \u201c \u2013) as people type them. */
const low = (s: string) => s.replaceAll("\u0130", "i").replace(/[\u2018\u2019\u201b\u2032]/g, "'").replace(/[\u201c\u201d\u201e\u2033]/g, '"').replace(/[\u2010-\u2015\u2212]/g, "-").toLowerCase();
const plain = (s: string) => s.normalize("NFC").replace(/\s+/g, " ").trim();
/** The pages from `from` to `to` that hold `words`, letter case, spacing and the kind of quotes and dashes aside: {found: [{page, around}], next: where to
 *  go on, or null, blank: how many pages there have no words at all, unread: how many have none here though they may in print}. A long book takes a
 *  while to go through: the server's other work goes on in between. */
export async function findWords(text: (string | null)[], words: string, from: number, most: number, to = text.length): Promise<{ found: { page: number; around: string }[]; next: number | null; blank: number; unread: number }> {
  let pages = folded.get(text); if (!pages) folded.set(text, (pages = []));
  const w = low(plain(words)), found: { page: number; around: string }[] = [], end = Math.min(to, text.length), there = text.slice(from - 1, end), unread = Math.max(0, to - Math.max(end, from - 1)) + there.filter((t) => t === null).length;
  const blank = there.filter((t) => t !== null && !/\S/.test(t)).length; if (!w) return { found, next: null, blank, unread };
  for (let p = from, since = performance.now(); p <= end; p++) {
    if (performance.now() - since > 8) { await new Promise((r) => setImmediate(r)); since = performance.now(); }
    if (!pages[p - 1]) { const said = plain(text[p - 1] ?? ""); pages[p - 1] = { said, low: low(said) }; }
    const { said, low: l } = pages[p - 1], at = l.indexOf(w); if (at < 0) continue;
    if (found.length === most) return { found, next: p, blank, unread };
    found.push({ page: p, around: said.slice(Math.max(0, at - AROUND), at + w.length + AROUND).replace(/^[\udc00-\udfff]|[\ud800-\udbff]$/g, "").trim() });
  }
  return { found, next: null, blank, unread };
}
