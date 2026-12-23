import { fileURLToPath } from "node:url";
import { plainText } from "../shared/text.js";
const PKG = new URL("../client/node_modules/pdfjs-dist/", import.meta.url);
/** Milliseconds of processor time spent: a busy machine takes longer over a book, and reads no less of it. */
const spent = () => { const u = process.cpuUsage(); return (u.user + u.system) / 1000; };
const file = process.argv[2], [pagesMax, charsMax, pageMax, readMs, memoryMax] = process.argv.slice(3).map(Number);
if (!file || ![pagesMax, charsMax, pageMax, readMs, memoryMax].every((n) => n > 0)) { console.error("usage: bun server/pdf-text-run.ts <file.pdf> <pages> <characters> <characters a page> <ms of processor time> <bytes of memory>"); process.exit(2); }
// pdf.js builds a row's words whole before anything here can count them, and a small file can ask for gigabytes: a thread of its own ends the
// process past its share. What it said before that stands (worker-report.ts).
new Worker(URL.createObjectURL(new Blob([`setInterval(() => { if (process.memoryUsage.rss() > ${memoryMax}) process.kill(process.pid, "SIGKILL"); }, 50);`]))).unref();
const dir = (d: string) => fileURLToPath(new URL(d, PKG)).replaceAll("\\", "/");
const tidy = (s: string) => plainText(s).replace(/[ ]{2,}/g, " ").replace(/ +\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();

type Item = { str?: string; hasEOL?: boolean; transform: number[]; width: number; height: number };
type Line = { text: string; left: number; right: number; y: number; size: number; row?: boolean };
const SPLIT = "\u0001", LINES_MAX = 4000;
const most = <T>(a: T[], f: (x: T) => number) => a.reduce((m, x) => Math.max(m, f(x)), -Infinity), least = <T>(a: T[], f: (x: T) => number) => -most(a, (x) => -f(x));
// letters written without spaces between words: a line of them ends anywhere
const CJK = "\\p{sc=Han}\\p{sc=Hiragana}\\p{sc=Katakana}\\u3000-\\u303f\\uff00-\\uffef", CJK_END = new RegExp(`[${CJK}]$`, "u"), CJK_START = new RegExp(`^[${CJK}]`, "u");

/** The page's items as lines, measured as the page is seen (`m`: its viewport's transform, which turns a sideways page upright), y up. `row`: a wide
 *  gap stands in it, as in a table. */
function linesOf(items: Item[], m: number[]): Line[] {
  const lines: Line[] = []; let line: Line | null = null;
  for (const it of items) {
    if (it.str) {
      const [, b, c, d, e, f] = it.transform, x = m[0] * e + m[2] * f + m[4], y = -(m[1] * e + m[3] * f + m[5]), size = it.height || Math.abs(d) || Math.abs(b) || Math.abs(c) || 10;
      line ??= { text: "", left: x, right: x, y, size };
      if (line.text.trim() && Math.max(x - line.right, it.str.trim() ? 0 : it.width) > 2.5 * size) line.row = true;
      line.text += it.str; if (it.str.trim()) { line.left = Math.min(line.left, x); line.right = Math.max(line.right, x + it.width); line.size = Math.max(line.size, size); }
    }
    if (it.hasEOL && line) { lines.push(line); line = null; }
  }
  if (line) lines.push(line);
  return lines.filter((l) => l.text.trim());
}
/** Whether `b` stands under `a` as the next line of the same text does. */
const under = (a: Line, b: Line) => { const drop = a.y - b.y; return drop >= 0 && drop <= 1.7 * Math.max(a.size, b.size) && Math.abs(a.size - b.size) <= 0.2 * a.size; };
type Column = { left: number; edge: number; runs: boolean; indents: boolean };
/** For each line the column it is set in: its margin, how far right it reaches, whether lines in it run on, and whether an indent in it opens a paragraph (most lines
 *  begin at the margin). Lines under one another are a block, and blocks of three lines and more show where columns stand; a line belongs to the
 *  column of the most lines that begins where its block does and is wide enough for it, so a table or a list is short lines in a wide one. */
function columnsOf(said: Line[], width: number): Column[] {
  const boxOf = (lines: Line[]) => ({ lines, left: least(lines, (l) => l.left), right: most(lines, (l) => l.right), size: most(lines, (l) => l.size) }), page = boxOf(said);
  const lists: Line[][] = []; for (const [i, l] of said.entries()) if (i && under(said[i - 1], l)) lists.at(-1)!.push(l); else lists.push([l]);
  const blocks = lists.map(boxOf), cols: typeof blocks = [];
  for (const b of blocks) if (b.lines.length > 2) {
    const c = cols.find((x) => Math.abs(x.left - b.left) < 3 * b.size && Math.abs(x.right - b.right) < 4 * b.size);
    if (c) { c.right = Math.max(c.right, b.right); c.lines.push(...b.lines); } else cols.push({ ...b, lines: [...b.lines] });
  }
  cols.sort((p, q) => q.lines.length - p.lines.length);
  return blocks.flatMap((b) => {
    const { left, right: edge, size, lines } = cols.find((x) => Math.abs(x.left - b.left) < 3 * b.size && x.right > b.right - 4 * b.size) ?? page, wide = edge - left;
    const short = lines.map((l) => edge - l.right).sort((p, q) => p - q)[lines.length >> 1], verse = lines.length > 3 && short > 3 * size && lines.filter((l) => /^\P{L}*\p{Lu}/u.test(l.text)).length > 0.75 * lines.length;
    const runs = !verse && (wide > width / 2 || (wide > 14 * size && lines.filter((l) => l.right > edge - 4 * l.size).length > 4)), indents = lines.filter((l) => l.left > left + size / 2).length < 0.35 * lines.length;
    return b.lines.map(() => ({ left, edge, runs, indents }));
  });
}
const NUMBERED = /^\s*(?:[\u2022\u25aa\u25e6\u2023\u00b7]|\(?\d{1,3}[.)])\s/, QUOTE = /^[\u201c\u2018\u00ab"]/;
const BULLET = /^\s*(?:[\u2022\u25aa\u25e6\u2023\u00b7\u2013\u2014*-]|\(?(?:\d{1,3}|[a-z])[.)])\s/;
/** The page's words as they are meant to be read: paragraphs apart by an empty line, a line that ends where the next word had no more room
 *  running on (SPLIT where it ends in a hyphen); a line that ended early (a verse, a list, a table, a heading) keeps its break, and so does every
 *  line of a column with a few short ones. */
function prose(items: Item[], m: number[], width: number): string {
  const said = linesOf(items, m); if (said.length > LINES_MAX) return said.map((l) => l.text.trimEnd()).join("\n");
  const cols = columnsOf(said, width); let item = false;   // within an item of a list, whose lines hang under its first
  return said.map((l, i) => {
    const next = said[i + 1], text = l.text.trimEnd(), { left, edge, runs, indents } = cols[i]; if (!next) return text;
    item = next.left > l.left + l.size / 2 ? BULLET.test(l.text) : item && next.left > l.left - l.size / 2;
    if (!under(l, next)) return `${text}\n\n`;
    const start = next.text.trim(), dense = CJK_START.test(start), first = dense ? start[0] : start.split(/\s/, 1)[0], room = first.length / Math.max(1, start.length) * (next.right - next.left);
    const centred = Math.abs(l.left + l.right - next.left - next.right) < l.size;
    const early = l.right < edge - room, deeper = next.left - l.left > l.size;
    if (!centred && !item && (indents ? next.left - left > l.size && (deeper || early) : deeper && (early || QUOTE.test(start)))) return `${text}\n\n`;
    if (/\p{L}[-\u00ad]$/u.test(text) && /^\p{Ll}/u.test(first)) return text.slice(0, -1) + SPLIT;
    if (!runs || l.row || next.row || l.right + 1.75 * l.size + room < edge || (NUMBERED.test(next.text) && next.left < l.left + l.size / 2)) return `${text}\n`;
    return dense && CJK_END.test(text) ? text : `${text} `;
  }).join("");
}
/** A page's items, up to `room` characters. */
async function itemsOf(page: any, room: number): Promise<{ items: Item[]; cut: boolean }> {
  const reader = page.streamTextContent().getReader(), items: Item[] = []; let n = 0;
  for (;;) {
    const { value, done } = await reader.read(); if (done) return { items, cut: false };
    for (const it of value.items as Item[]) { if (n + (it.str?.length ?? 0) > room) { await reader.cancel(new Error("enough")).catch(() => {}); return { items, cut: true }; } n += it.str?.length ?? 0; items.push(it); }
  }
}
try {
  const { getDocument } = await import(new URL("legacy/build/pdf.mjs", PKG).href);
  const task = getDocument({ data: new Uint8Array(await Bun.file(file).arrayBuffer()), verbosity: 0, isEvalSupported: false, enableXfa: false, disableFontFace: true, useSystemFonts: false,
    cMapUrl: dir("cmaps/"), cMapPacked: true, standardFontDataUrl: dir("standard_fonts/") });
  const doc = await task.promise;
  if (!(doc.numPages > 0)) { console.log(JSON.stringify({ error: "it has no pages" })); process.exit(0); }
  const { width, height } = (await doc.getPage(1)).getViewport({ scale: 1 });
  const title = tidy(String((await doc.getMetadata().catch(() => null))?.info?.Title ?? "").slice(0, 2000)).slice(0, 200);
  const about = { pages: doc.numPages, size: [width, height].map((v) => Math.round(v * 10) / 10), ...(title ? { title } : {}) };
  console.log(JSON.stringify({ ...about, text: [] }));   // enough for a book, whatever its words cost
  const raw: (string | null)[] = [], last = Math.min(doc.numPages, pagesMax); let chars = 0;   // null: a page pdf.js fails on
  for (let n = 1; n <= last && chars < charsMax && spent() < readMs; n++) {
    let t: string | null = null;
    try { const page = await doc.getPage(n), v = page.getViewport({ scale: 1 }), { items, cut } = await itemsOf(page, pageMax); t = prose(items, v.transform, v.width) + (cut ? " …" : ""); page.cleanup(); } catch { }
    chars += t?.length ?? 0; raw.push(t);
  }
  const cut = raw.length < last && chars < charsMax;    // its time ran out
  // a word split over a line's end keeps its hyphen when the book writes it with one elsewhere; no word has more than 64 letters
  const words = new Set(raw.map((t) => t ?? "").join("\n").toLowerCase().match(/(?<!\p{L})\p{L}{1,64}(?:-\p{L}{1,64})+/gu)); let left = charsMax;
  const text = raw.map((t) => { if (t === null) return t; const s = tidy(t.replace(/(?<!\p{L})(\p{L}{1,64})\u0001(\p{L}{1,64})/gu, (_, x, y) => (words.has(`${x}-${y}`.toLowerCase()) ? `${x}-${y}` : x + y)).replaceAll(SPLIT, "")).slice(0, left); left -= s.length; return s; });
  await task.destroy();
  console.log(JSON.stringify({ ...about, text, ...(cut ? { cut } : {}) }));
} catch (err) {
  const e = err as { name?: string; message?: string; stack?: string };
  if (!/Exception$/.test(e?.name ?? "")) { console.error(e?.stack ?? String(err)); process.exit(1); }
  // the library's own message repeats what stands in the file, so it goes to the log and to nobody else
  console.log(JSON.stringify({ error: e.name === "PasswordException" ? "it is locked with a password" : "it is broken, or no PDF", detail: String(e.message).slice(0, 200) }));
}
process.exit(0);
