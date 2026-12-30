const SEG = typeof Intl !== 'undefined' && Intl.Segmenter ? new Intl.Segmenter(undefined, { granularity: 'grapheme' }) : null;
const WORDS = typeof Intl !== 'undefined' && Intl.Segmenter ? new Intl.Segmenter(undefined, { granularity: 'word' }) : null;

/** The graphemes of s (a reader's characters). */
export function graphemeList(s) {
  if (typeof s !== 'string') return [];
  return SEG ? Array.from(SEG.segment(s), (x) => x.segment) : Array.from(s);
}
/** How many characters a reader sees in s. */
export const graphemes = (s) => graphemeList(s).length;

// U+202A–U+202E (embeddings, overrides) and U+2066–U+2069 (isolates): they reorder what a reader sees ("txt.exe" shown
// as "exe.txt"). The marks LRM U+200E, RLM U+200F and ALM U+061C only nudge neutral characters, and are kept.
const BIDI = /[‪-‮⁦-⁩]/;
const COMBINING = /\p{M}/gu;
export const MAX_MARKS = 3;
const SENTENCES = typeof Intl !== 'undefined' && Intl.Segmenter ? new Intl.Segmenter(undefined, { granularity: 'sentence' }) : null;
const hex = (c) => 'U+' + c.codePointAt(0).toString(16).toUpperCase().padStart(4, '0');

/** null when s is clean; else {why, fix}. lines: true allows \n (a sign's, a story's), false a single line (a title). */
export function cleanText(s, { lines = true } = {}) {
  if (typeof s !== 'string') return { why: 'is not text', fix: 'a string' };
  const b = BIDI.exec(s);
  if (b) return { why: `has a direction override (${hex(b[0])}), which can make text read differently than it's stored`, fix: 'remove it; the reader\'s browser already sets the direction of Arabic, Hebrew and the rest from the letters themselves' };
  for (const ch of s) {
    const c = ch.codePointAt(0);
    if (ch === '\n' && lines) continue;
    if (c < 0x20 || (c >= 0x7f && c < 0xa0)) return { why: `has a control character (${hex(ch)})${ch === '\n' ? ': this is one line' : ''}`, fix: ch === '\n' ? 'write it on one line' : 'remove it (only a line break is allowed, and only where there can be several lines)' };
  }
  for (const g of graphemeList(s)) { const n = (g.match(COMBINING) ?? []).length;
    if (n > MAX_MARKS) return { why: `has a character carrying ${n} accents (more than ${MAX_MARKS})`, fix: 'that piles marks over the text around it; write the letter with its usual accents' }; }
  return null;
}

/** The most of one message a reader is shown before it's cut, in graphemes. */
export const WORDS_MAX = 600;
/** Taken out wherever a reader is shown somebody's text: direction overrides, and Unicode's tag letters, which nobody sees and a
 *  machine reads. A flag of a region (🏴 and its tags) keeps its own. */
const UNSEEN = new RegExp(`${BIDI.source}|(?<!\\u{1f3f4}[\\u{e0020}-\\u{e007e}]*)[\\u{e0000}-\\u{e007f}]`, 'gu');
/** Text on one line, as a reader sees it: every run of blanks, breaks and control characters one space, no direction overrides. */
export const oneLine = (s) => String(s ?? '').replace(UNSEEN, '').replace(/[\s\p{Cc}]+/gu, ' ').trim();
/** What a person wrote, as data: «…», with « and » inside written ‹‹ and ››, control characters and direction overrides
 *  taken out, and clipped to max graphemes (+ "…"). One line, or with `lines` its own lines (a poem's), each further one
 *  starting with `indent` and "| ", so that no line of it can be read as the world's. */
export function words(s, { max = WORDS_MAX, lines = false, indent = '' } = {}) {
  const t = lines ? String(s ?? '').replace(UNSEEN, '').replace(/\r\n?|[\v\f\x85\u2028\u2029]/g, '\n').replace(/[^\P{Cc}\n]/gu, ' ').replace(/[^\S\n]+$/gm, '').replace(/\n{3,}/g, '\n\n').trim()
    : oneLine(s);
  const g = graphemeList(t);
  const body = g.slice(0, max).join('').replace(/«/g, '‹‹').replace(/»/g, '››').replace(/\n/g, `\n${indent}| `);
  return `«${body}${g.length > max ? '…' : ''}»`;
}
/** words() on one line, clipped to max: a title's, a label's, a description's. */
export const quoted = (s, max = 200) => words(s, { max });
const UNENDED = /(?:^|\s)(?:Dr|Mr|Mrs|Ms|Prof|St|Mt|\p{Lu})\.$/u;
/** The first sentence of s, on one line; past max graphemes it is cut between words (+ "…"). Found by the language's own
 *  rules, so 。 and ؟ end one too. A title's or an initial's dot doesn't: "The house of Dr. J. Moss." */
export function firstSentence(s, max = 160) {
  let t = '';
  for (const { segment } of SENTENCES?.segment(String(s ?? '').trim()) ?? [{ segment: String(s ?? '') }]) { t += segment; const said = t.trim(); if (said && !UNENDED.test(said)) break; }
  t = oneLine(t); const all = graphemeList(t); if (all.length <= max) return t;
  const head = all.slice(0, max).join(''); let end = 0;   // the last place a word begins or ends in what fits
  for (const { index } of WORDS?.segment(t) ?? []) { if (index > head.length) break; end = index; }
  return `${head.slice(0, end || head.length).replace(/[\s,;:]+$/u, '')}…`;
}
/** Is s one plain word, which may stand among the world's own words unmarked? Never with a Hangul filler: those count as letters and look like spaces. */
export const plainWord = (s, plain = /^[\p{L}\p{N}][\p{L}\p{M}\p{N}_-]*$/u) => plain.test(s) && !/[\u115f\u1160\u3164\uffa0]/u.test(s);
/** A short name somebody gave a part, a clip, a file or a place: as it is when it's plain, else marked as theirs. `plain`: what counts as plain. */
export const nameWords = (s, plain) => (plainWord(String(s), plain) ? String(s) : quoted(s, 80));
/** A file's name, for a reader: as it is when it's one plain word with its dots, else marked ('a link', 'no file' are the reader's own). */
export const fileWords = (s) => nameWords(s, /^(?:a link|no file)$|^[\p{L}\p{N}_][\p{L}\p{M}\p{N}_.()-]*$/u);

// a paragraph's base direction is its first strong character's (the bidi algorithm's P2–P3, which a canvas then applies);
// one with none takes `fallback` (UAX #9 HL1 leaves this to the higher-level protocol; P3 alone, and a browser's dir=auto,
// would say ltr).
// RTL is the bidi table's R and AL, exactly (Unicode 15's DerivedBidiClass, checked code point by code point): the RTL
// blocks and RLM, less their marks and the neutrals, separators and numbers inside them (the Arabic comma is CS,
// Arabic-Indic digits AN, the percent sign ET: G2-082, #377 review 3 and 8). LTR is a letter or spacing mark of any
// other script, and LRM (the table's L also has symbols and Indic digits, which are skipped here: "१ مرحبا" is rtl where
// the table makes it ltr; a few modifier letters it calls neutral are taken as letters). Digits the table calls R, such
// as Adlam's, are strong, as it says.
const RTL_NOT = '\\p{M}\\u0600-\\u0607\\u0609\\u060a\\u060c\\u060e\\u060f\\u0660-\\u066c\\u06dd\\u06de\\u06e9\\u06f0-\\u06f9\\u07f6-\\u07f9\\u0890\\u0891\\u08e2' +
  '\\ufb29\\ufd3e-\\ufd4f\\ufdcf\\ufdfd-\\ufdff\\ufeff\\u{1091f}\\u{10b39}-\\u{10b3f}\\u{10d30}-\\u{10d39}\\u{10e60}-\\u{10e7e}\\u{1eef0}\\u{1eef1}';
const RTL_BLOCKS = '\\u0590-\\u08ff\\u200f\\ufb1d-\\ufdcf\\ufdf0-\\ufdff\\ufe70-\\ufeff\\u{10800}-\\u{10fff}\\u{1e800}-\\u{1efff}';
const RTL = new RegExp(`(?![${RTL_NOT}])[${RTL_BLOCKS}]`, 'u'), LTR = /[\p{L}\p{Mc}\u200e]/u;
export function directionOf(p, fallback = 'ltr') { for (const ch of p) { if (RTL.test(ch)) return 'rtl'; if (LTR.test(ch)) return 'ltr'; } return fallback; }

/** Break text into lines no wider than `width`. measure(str) → width. Returns [{text, dir}] (dir per paragraph). A
 *  paragraph with no strong character (only digits, a blank line) keeps the direction of the one before it, and before
 *  the first strong one the sign's own (its first strong character's): a price under an Arabic heading stays on its edge. */
export function layoutLines(text, width, measure) {
  const out = [];
  let dir = directionOf(String(text ?? ''));
  for (const para of String(text ?? '').split('\n')) {
    dir = directionOf(para, dir);
    if (!para) { out.push({ text: '', dir }); continue; }
    const words = WORDS ? Array.from(WORDS.segment(para), (x) => x.segment) : para.split(/(\s+)/).filter(Boolean);
    let line = '';
    const push = () => { out.push({ text: line.replace(/\s+$/, ''), dir }); line = ''; };
    for (const w of words) {
      if (measure(line + w) <= width) { line += w; continue; }
      if (line.trim()) push(); else line = '';
      if (/^\s+$/.test(w)) continue;
      if (measure(w) <= width) { line = w; continue; }
      for (const g of graphemeList(w)) {
        if (line && measure(line + g) > width) push();
        line += g;
      }
    }
    if (line || !out.length) push();
  }
  return out;
}
