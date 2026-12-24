import { allowedPictureSrc } from './picture.js';
import { isNum, isObj } from './protocol/is.js';
import { graphemeList } from './text.js';

export const BOOK_STORE = 'store/pdfs/';
export const BOOK_DIRS = Object.freeze(['eidoverse/assets/', BOOK_STORE]);
/** The most pages one binding holds. */
export const BOOK_PAGES_MAX = 1000;
/** How far the covers reach past the pages, metres: at the fore edge, and at head and tail together. */
const SQUARE = { width: 0.0047, height: 0.012 };
/** Its image fields, each a picture's src on this server. */
export const BOOK_IMAGES = Object.freeze(['wrap', 'front', 'back', 'spine', 'endpaper']);
/** The metal leaf its name is stamped in when it names no other. */
export const BOOK_FOIL = 0xc9a84c;
/** A book every library has, to see what one is: janus's, printed and bound (Create ▸ Example book). */
export const EXAMPLE_BOOK = Object.freeze({ label: 'simulacra and simulators', book: Object.freeze({ src: 'eidoverse/assets/book_janus/simulacraAndSimulators.pdf', pages: 351, wrap: 'eidoverse/assets/book_janus/wrap_basecolor.jpg',
  cloth: 0x921b2b, foil: 0xac8342, width: 0.15, height: 0.222 }) });
/** What a book offers by itself. */
export const BOOK_ACTIONS = Object.freeze(['open', 'next', 'close', 'prev', 'first', 'last', 'turn']);
/** Each as a prompt says it before the book's name ("turn a page of the anthology"). */
export const BOOK_VERBS = Object.freeze({ open: 'open', next: 'turn a page of', close: 'shut', prev: 'turn back a page of', first: 'go to the first page of', last: 'go to the last page of', turn: 'turn to a page of' });

/** Is `src` an allowed document? The rule of allowedPictureSrc (shared/picture.js) for a .pdf under one of BOOK_DIRS. */
export function allowedBookSrc(src) {
  if (typeof src !== 'string' || !src) return false;
  if (/^[a-z][a-z0-9+.-]*:/i.test(src) || src.startsWith('/') || src.includes('\\')) return false;
  if (/[%?#\s\u0000-\u001f\u007f]/.test(src)) return false;
  if (src.split('/').some((seg) => seg === '' || seg === '.' || seg === '..')) return false;
  if (!BOOK_DIRS.some((d) => src.startsWith(d)) || !/\.pdf$/i.test(src)) return false;
  try { return new URL(`/library/${src}`, 'http://library.invalid').pathname === `/library/${src}`; } catch { return false; }
}

/** A book as it stands: {open, pages, opening, last (its last opening), left, right (null where there is none), said}, or null when the
 *  value isn't a whole book. Pages are its document's, counted from 1. It lies open at an opening, two facing pages as a bound book has
 *  them: page 1 alone on the right, then 2–3, 4–5, … `page` is any page of the opening; a turn stores its left one. */
export function bookNow(v) {
  if (!isObj(v) || !Number.isInteger(v.pages) || v.pages < 1) return null;
  const last = Math.floor(v.pages / 2), opening = Math.min(last, Number.isInteger(v.page) && v.page > 0 ? Math.floor(v.page / 2) : 0);
  const left = opening ? 2 * opening : null, right = 2 * opening + 1 <= v.pages ? 2 * opening + 1 : null;
  return { open: v.open === true, pages: v.pages, opening, last, left, right, said: left && right ? `pages ${left}–${right}` : `page ${left ?? right}` };
}
/** The pages lying open now, none while it is shut. */
export const pagesOpen = (v) => { const b = bookNow(v); return b?.open ? [b.left, b.right].filter((p) => p !== null) : []; };
/** Whether it lies on its front cover: shut past its middle, from where the back cover is the nearer one. */
export const backUp = (v) => { const b = bookNow(v); return !!b && !b.open && b.opening * 2 > b.last; };
/** How it stands, in words: "open at pages 4–5 of 351", "shut, 351 pages". */
export function bookState(v) {
  const b = bookNow(v); if (!b) return 'a book without pages';
  return b.open ? `open at ${b.said} of ${b.pages}` : `shut, ${b.pages} page${b.pages === 1 ? '' : 's'}`;
}

/** Why it doesn't do `action` as it stands, in words after "it " ("is shut"), or null when it does. */
export function bookBars(v, action) {
  const b = bookNow(v); if (!b) return 'has no pages';
  if (action === 'open') return b.open ? `is open already, at ${b.said}` : null;
  if (!b.open) return 'is shut';
  if (action === 'turn' && b.last === 0) return 'has no other page';
  if ((action === 'next' || action === 'last') && b.opening === b.last) return 'is at its last page';
  if ((action === 'prev' || action === 'first') && b.opening === 0) return 'is at its first page';
  return null;
}
/** What it offers a person as it stands, most likely first, since a key, a tap and a plain click take the first: read on, and shut it at the
 *  end. `turn` isn't among them: it needs a page. */
export const bookOffers = (v) => BOOK_ACTIONS.filter((a) => a !== 'turn' && !bookBars(v, a));
/** What `action` makes of it: {value} (its whole next value), or {code, why, fix} where it makes nothing. `args`: the use's own (page: where a
 *  turn goes, or where open opens it). A book shut at its end was read: it opens at its beginning. */
export function bookAct(v, action, args = null) {
  const b = bookNow(v), bars = bookBars(v, action), want = action === 'turn' || action === 'open' ? args?.page : undefined;
  if (bars && !(b?.open && action === 'open' && want !== undefined)) return !b ? { code: 'no-handler', why: bars, fix: 'someone who may edit it sets its src and pages' }
    : !b.open ? { code: 'barred', why: bars, fix: "open it first: action 'open' (args {page} opens it at a page)" }
      : { code: 'nothing', why: bars, fix: `it has ${b.pages} pages: 'turn' with args {page} goes to one, 'close' shuts it` };
  const at = (opening) => ({ value: { ...v, open: true, page: Math.max(1, 2 * opening) } });
  if (want === undefined) switch (action) {
    case 'open': return b.last && b.opening === b.last ? at(0) : { value: { ...v, open: true } };
    case 'close': return { value: { ...v, open: false } };
    case 'next': return at(b.opening + 1);
    case 'prev': return at(b.opening - 1);
    case 'first': return at(0);
    case 'last': return at(b.last);
    default: return { code: 'shape', why: 'turns to a page, and none was named', fix: `args: {page: <1–${b.pages}>}` };
  }
  if (!Number.isInteger(want)) return { code: 'shape', why: `can't turn to ${JSON.stringify(want)}: a page is a whole number`, fix: `args: {page: <1–${b.pages}>}` };
  if (want < 1 || want > b.pages) return { code: 'bounds', why: `has pages 1–${b.pages}, not ${want}`, fix: `args: {page: <1–${b.pages}>}` };
  return b.open && Math.floor(want / 2) === b.opening ? { code: 'nothing', why: `is open already, at ${b.said}`, fix: 'name another page' } : at(Math.floor(want / 2));
}

/** Its boards and its thickness shut, metres: {w, h, t}. Unsaid, it is as thick as its paper, a twentieth of a millimetre a page, and its covers. */
export function bookSize(v) {
  const n = (x, d) => (isNum(x) && x > 0 ? x : d), pages = Number.isInteger(v?.pages) && v.pages > 0 ? v.pages : 1;
  return { w: n(v?.width, 0.14), h: n(v?.height, 0.21), t: n(v?.thickness, Math.min(0.08, Math.max(0.012, 0.008 + pages * 0.00005))) };
}
/** The same value with its page among its pages. */
export const bookWithin = (v) => (isNum(v.page) && isNum(v.pages) && v.page > v.pages ? { ...v, page: v.pages } : v);
/** What the spine adds to the boards' width: the groove beside them (`lip`) and its round. */
export const spineOf = (t) => ({ lip: Math.max(0.003, t * 0.21), round: Math.max(0.0015, t * 0.09) });
/** How many leaves a book of so many pages is bound with (at least a dozen, or it is no book), and how many of them lie on its left when it is open. */
export const leavesOf = (pages) => Math.max(12, Math.ceil(pages / 2) + 2);
const turnedOf = (v, b) => (b.opening + 1) / leavesOf(v.pages);
// Where the rig puts things, as arithmetic every reader of the log repeats bit for bit, fitted to it (test/client/book-rig-test.ts BR16).
/** How far the case's spine, which lies the flatter the nearer the middle a book is open, pushes the front cover out: half a wave over its leaves. */
const asideOf = (v, b) => { const f = turnedOf(v, b), p = 4 * f * (1 - f); return 1.17 * bookSize(v).t * 4 * p / (5 - p); };
/** The room it takes as it lies, [[min], [max]] in its own frame. Shut with its front cover up it is centred on its origin, its spine to -x and
 *  the foot of its pages to +z; open it reaches as far again beyond its spine; shut past its middle it lies there, its back cover up. */
export function bookBox(v) {
  const { w, h, t } = bookSize(v), { lip, round } = spineOf(t), wide = w + lip + round, spine = -wide / 2, b = bookNow(v), z = h / 2;
  if (backUp(v)) { const right = spine + lip + round - asideOf(v, b); return [[right - wide, 0, -z], [right, t, z]]; }
  if (!b?.open) return [[spine, 0, -z], [spine + wide, t, z]];
  return [[spine - w - asideOf(v, b), 0, -z], [spine + wide, t * (0.6 + 0.55 * Math.min(1, 1.35 * Math.abs(2 * turnedOf(v, b) - 1))), z]];
}

/** How high things stand on the left and on the right half of an open one, metres. The bigger pile lies flat; the cover under the smaller one leans on
 *  its edge, and counts as high as its middle. */
export function bookTops(v) {
  const { t } = bookSize(v), board = Math.min(0.0025, t / 4), turned = turnedOf(v, bookNow(v));
  return [turned, 1 - turned].map((share) => (share < 0.5 ? t * (0.92 - 1.68 * share * share) : 1.08 * board + (t - 2.8 * board) * share));
}

/** Why a book's value is refused beyond its fields' types and ranges ({code, reason, fix}), or null. Every file of a book is this server's own:
 *  its text is read here, and a page's fetch may not leave (server/csp.ts connect-src). */
export function checkBook(v, at = 'book') {
  const file = (x) => JSON.stringify(x).slice(0, 80);
  if (typeof v.src === 'string' && !allowedBookSrc(v.src)) return { code: 'shape', reason: `${at}.src: ${file(v.src)} isn't a PDF on this server`, fix: `a .pdf under ${BOOK_STORE} or eidoverse/assets/ (upload one as a pdf: the reply gives its src and pages)` };
  for (const f of BOOK_IMAGES) if (typeof v[f] === 'string' && !allowedPictureSrc(v[f])) return { code: 'shape', reason: `${at}.${f}: ${file(v[f])} isn't an image on this server`, fix: 'a .png/.jpg/.webp under store/images/ or eidoverse/assets/ (upload one)' };
  const twice = v.wrap !== undefined ? ['front', 'back', 'spine'].find((f) => v[f] !== undefined) : undefined;
  if (twice) return { code: 'shape', reason: `${at} gives its cover twice (wrap and ${twice})`, fix: 'give one: wrap (one image round the whole case), or front, back and spine' };
  if (isNum(v.page) && isNum(v.pages) && v.page > v.pages) return { code: 'bounds', reason: `${at}.page (${v.page}) is past its last page (${v.pages})`, fix: 'page is a page of its document, from 1' };
  return null;
}

const POINT = 0.0254 / 72, LETTER = [612, 792], r3 = (x) => Math.round(x * 1e3) / 1e3;
/** The book a document makes: a value for the component. Its pages keep their printed size, within what lies on a table (12 to 34 cm); the
 *  covers reach past them. `size`: a page's, in points; a page many times as tall as it is wide (a web page saved whole) stands in a book half as
 *  wide as it is tall. A longer document is bound up to BOOK_PAGES_MAX. */
export function bookOfDocument({ path, pages, size }) {
  const [w0, h0] = Array.isArray(size) && size.length === 2 && size.every((x) => isNum(x) && x >= 1) ? size : LETTER, w = Math.max(w0, h0 / 2), h = Math.max(h0, w0 / 2);
  const long = Math.max(w, h) * POINT, k = POINT * Math.min(0.34, Math.max(0.12, long)) / long, n = Math.min(pages, BOOK_PAGES_MAX);
  return { src: path, pages: n, width: r3(w * k + SQUARE.width - spineOf(bookSize({ pages: n }).t).lip), height: r3(h * k + SQUARE.height) };
}
// what a program names a file it was asked to print, not a title: "Untitled-2", "Document1", "Microsoft Word - thesis.doc", "paper.indd", a web address
const MADE_UP = /^$|^(untitled|document|untitled document)[\s_-]*\d*$|^(localhost|https?:|file:)|^microsoft (word|powerpoint|excel|publisher) - |\.(docx?|pptx?|odt|indd|tex|dvi|pdf|html?|pages|qxd)$/i;
/** What to call it: the title the document carries, unless a program put it there, else the name of its file. */
export function nameOfDocument(title, file) {
  const said = String(title ?? '').trim(), of = String(file ?? '').replace(/\.[a-z0-9]+$/i, '').replace(/[_\s]+/g, ' ').trim();
  return graphemeList(MADE_UP.test(said) ? of || said : said).slice(0, 80).join('').trim() || 'book';
}
