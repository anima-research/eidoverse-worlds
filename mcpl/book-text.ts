import { quoted } from "../shared/text.js";
import { WORLD_READ_MS } from "./agent-result.ts";

/** A PDF the server can't read; `final` when asking again won't change that. */
export class BookUnread extends Error { constructor(why: string, readonly final: boolean) { super(why); } }
/** One answer's worth of a book. */
export const READ_CHARS = 8192;
/** The longest words find takes, and the most pages one answer names. */
export const FIND_WORDS = 200;
const PAGES_PER_ASK = 20;

async function ask(httpBase: string, q: Record<string, string | number>): Promise<any> {
  const r = await fetch(`${httpBase}/pdf?${new URLSearchParams(Object.entries(q).map(([k, v]) => [k, String(v)]))}`, { signal: AbortSignal.timeout(WORLD_READ_MS) });
  const j: any = await r.json().catch((e) => { if (e instanceof SyntaxError) return null; throw e; });
  if (!r.ok) throw new BookUnread(typeof j?.error === "string" ? quoted(j.error, 300) : `the world server answered ${r.status}`, !(r.status >= 500 || r.status === 408 || r.status === 429));
  return j;
}
/** A page's paragraphs in parts of at most `size` characters, cut between paragraphs, else at a word. */
export function partsOf(text: string, size: number): string[][] {
  const parts: string[][] = [[]]; let room = size;
  for (let para of text.split(/\n\s*\n/).filter((x) => x.trim())) {
    while (para.length > room) {
      if (para.length <= size || room < size) { if (parts.at(-1)!.length) parts.push([]); room = size; if (para.length <= size) break; }
      const at = para.slice(0, size).search(/\s\S*$/), cut = at > size / 2 ? at : size - (/[\ud800-\udbff]/.test(para[size - 1]) ? 1 : 0);
      parts.at(-1)!.push(para.slice(0, cut)); para = para.slice(cut).trimStart(); parts.push([]); room = size;
    }
    if (para) { parts.at(-1)!.push(para); room -= para.length; }
  }
  return parts.filter((p, i) => p.length || !i);
}
/** Where reading goes on: a page and, within a long one, its part. */
export type Place = { page: number; part?: number };
/** The words on a book's pages `from` to `to` (its `src`, `pages` as it counts them), each paragraph quoted as data: whole pages until the next would pass
 *  READ_CHARS, and of a page longer than that one part. {said, next: where to go on, or null at the end}. */
export async function pagesSaid(httpBase: string, { src, pages }: { src: string; pages: number }, from: number, to: number, part = 1): Promise<{ said: string; next: Place | null }> {
  const { text, pages: has } = await ask(httpBase, { lib: src, from, to: Math.min(to, from + PAGES_PER_ASK - 1) });
  if (!Array.isArray(text)) throw new BookUnread("the world server's answer isn't a book's text", true);
  if (Number.isInteger(has) && from > has) throw new BookUnread(`its document ends at page ${has}, though the book counts ${pages}`, true);
  const out: string[] = []; let size = 0, p = from; const last = Number.isInteger(has) ? Math.min(has, pages) : pages;
  for (const t of text) {
    const parts = partsOf(String(t ?? ""), READ_CHARS), long = parts.length > 1, n = p === from ? part : 1;
    if (n > parts.length) throw new BookUnread(`page ${p} has ${parts.length === 1 ? "one part" : `${parts.length} parts`}, so there is no part ${n}`, true);
    const head = `page ${p}${long ? `, part ${n} of ${parts.length}` : ""}:`;
    const one = t === null ? `page ${p}: its words can't be had here (too many of them, too slow to read, or damaged)` : parts[n - 1].length ? [head, ...parts[n - 1].map((x) => `  ${quoted(x, Infinity)}`)].join("\n") : `page ${p}: nothing to read on it (a picture, or blank)`;
    if (out.length && size + one.length > READ_CHARS) break;
    out.push(one); size += one.length;
    if (n < parts.length) return { said: out.join("\n"), next: { page: p, part: n + 1 } };
    p++;
  }
  return { said: out.join("\n"), next: p <= last ? { page: p } : null };
}
/** The pages from `from` to `to` that hold these words, letter case, spacing and the kind of quotes aside, each with what stands around them; `next`:
 *  where the same search goes on; `apart`: what of those pages could not be searched, in words, or "". */
export async function findSaid(httpBase: string, src: string, words: string, from: number, to: number): Promise<{ lines: string[]; next: number | null; apart: string }> {
  const { found, next, blank, unread } = await ask(httpBase, { lib: src, find: words, from, to });
  const apart = [blank > 0 ? `${blank} page${blank === 1 ? " has" : "s have"} no words to search (pictures, or blank)` : "", unread > 0 ? `the words of ${unread} page${unread === 1 ? "" : "s"} weren't kept here` : ""].filter(Boolean).join("; ");
  return { lines: (Array.isArray(found) ? found : []).map((f: any) => `  page ${Number(f?.page)}: ${quoted(String(f?.around ?? ""), Infinity)}`), next: Number.isInteger(next) ? next : null, apart };
}
