// shared/text.js directionOf: a paragraph's base direction is its first strong character's (the bidi algorithm's P2–P3),
// and layoutLines gives one with none the direction before it.
//
//   bun test/shared/text-test.ts
//
// RTL is the bidi table's R and AL exactly, so the neutrals, numbers and marks inside the Arabic and Hebrew blocks are
// skipped (Arabic-Indic digits U+0660–0669 are AN, extended U+06F0–06F9 EN, the Arabic comma CS): a line that starts
// with them takes its direction from the first letter after (G2-082). LTR is a letter or spacing mark of any other
// script, not all of the table's L: its symbols and Indic digits are skipped too (shared/text.js says which).
import { directionOf, layoutLines } from "../../shared/text.js";
import { suite } from "../gate/suite.ts";

const { check, done } = suite("text-test");

check("Arabic reads right to left", directionOf("مرحبا بالعالم") === "rtl");
check("Hebrew reads right to left", directionOf("שלום עולם") === "rtl");
check("Latin reads left to right", directionOf("hello") === "ltr");
check("no strong letter at all: left to right", directionOf("123 ٣٤٥ ۶۷") === "ltr", directionOf("123 ٣٤٥ ۶۷"));
check("Arabic-Indic digits are skipped: the Latin after them decides", directionOf("١٢٣ apples") === "ltr", directionOf("١٢٣ apples"));
check("extended Arabic-Indic digits are skipped too", directionOf("۱۲۳ apples") === "ltr", directionOf("۱۲۳ apples"));
check("the Arabic decimal and thousands separators are skipped", directionOf("١٬٠٠٠٫٥ kg") === "ltr", directionOf("١٬٠٠٠٫٥ kg"));
check("Arabic after Arabic-Indic digits still reads right to left", directionOf("٣ تفاحات") === "rtl");
check("European digits before Arabic: right to left", directionOf("3 تفاحات") === "rtl");
// a strong letter is one the bidi table calls R or AL (or L): a neutral, a separator or a mark inside an Arabic or Hebrew
// block is skipped like a digit (#377 review 3, 8): the rows sit on each side of the edges of what is skipped
const dirs: [string, string, string][] = [
  ["\u060c", "ltr", "the Arabic comma (CS) is skipped"], ["\u066a", "ltr", "the Arabic percent sign (ET) is skipped"],
  ["\u066d", "rtl", "the Arabic five-pointed star (AL) is strong"], ["\u061b", "rtl", "the Arabic semicolon (AL) is strong"],
  ["\u061f", "rtl", "the Arabic question mark (AL) is strong"], ["\u064b", "ltr", "an Arabic vowel mark (NSM) is skipped"],
  ["\u05be", "rtl", "the Hebrew maqaf (R) is strong"], ["\ufd3e", "ltr", "the ornate parenthesis (ON) is skipped"],
  ["\u0600", "ltr", "the Arabic number sign (AN) is skipped"], ["\ufeff", "ltr", "a byte-order mark (U+FEFF, BN) is skipped"], ["\u200f", "rtl", "a right-to-left mark (R) is strong"],
];
for (const [c, want, why] of dirs) check(`${why}: "${c} apples" reads ${want}`, directionOf(`${c} apples`) === want, directionOf(`${c} apples`));
// both edges of every skipped range, from Unicode 15's bidi classes (bot 6 on 2a3dd891f): each first and last code point
// of a range is skipped, and each assigned neighbour outside it is R or AL (strong) or a mark (skipped). A skipped one is
// tried before Arabic too, so a neutral taken as LTR can't pass as skipped (bot 7)
const EDGE_STRONG = [0x0608, 0x060b, 0x060d, 0x066d, 0x06ef, 0x06fa, 0x07f5, 0x07fa, 0xfb28, 0xfb2a, 0xfd3d, 0xfd50, 0xfdfc, 0x10920, 0x10b40];
const EDGE_SKIPPED = [0x0600, 0x0607, 0x0609, 0x060a, 0x060c, 0x060e, 0x060f, 0x0660, 0x066c, 0x06dd, 0x06de, 0x06e9, 0x06f0, 0x06f9, 0x07f6, 0x07f9,
  0x0890, 0x0891, 0x08e2, 0xfb29, 0xfd3e, 0xfd4f, 0xfdcf, 0xfdfd, 0xfdff, 0xfeff, 0x1091f, 0x10b39, 0x10b3f, 0x10d30, 0x10d39, 0x10e60, 0x10e7e, 0x1eef0, 0x1eef1,
  0x0610, 0x065f, 0x06dc, 0x06df, 0x06e8, 0x06ea, 0x08e1, 0x08e3, 0xfe00];
const hexOf = (c: number) => `U+${c.toString(16).toUpperCase().padStart(4, "0")}`;
const wrongStrong = EDGE_STRONG.filter((c) => directionOf(`${String.fromCodePoint(c)} apples`) !== "rtl");
check(`each strong neighbour of a skipped range reads right to left (${EDGE_STRONG.length})`, !wrongStrong.length, wrongStrong.map(hexOf));
const wrongSkip = EDGE_SKIPPED.filter((c) => directionOf(`${String.fromCodePoint(c)} apples`) !== "ltr" || directionOf(`${String.fromCodePoint(c)} مرحبا`) !== "rtl");
check(`each edge of a skipped range is skipped: the letter after it decides, Latin or Arabic (${EDGE_SKIPPED.length})`, !wrongSkip.length, wrongSkip.map(hexOf));
check("the review's comma, before Arabic: \"، مرحبا\" reads right to left", directionOf("، مرحبا") === "rtl", directionOf("، مرحبا"));
check("the review's case: \"١، apples\" (digit, comma, then Latin) reads left to right", directionOf("١، apples") === "ltr", directionOf("١، apples"));
check("a left-to-right mark before Arabic: left to right", directionOf("\u200e مرحبا") === "ltr");
check("a letter of any left-to-right script decides (Devanagari before Arabic)", directionOf("नमस्ते مرحبا") === "ltr", directionOf("नमस्ते مرحبا"));
check("a symbol is no letter: × before Arabic still reads right to left", directionOf("× مرحبا") === "rtl", directionOf("× مرحبا"));
const lines = layoutLines("١٢٣ apples\nمرحبا", 1000, (s: string) => s.length);
check("layoutLines carries each paragraph's own direction", lines.map((l) => l.dir).join(",") === "ltr,rtl", JSON.stringify(lines));
// a paragraph with no strong character keeps the direction before it, where P3 alone (and a browser's dir=auto) would say
// ltr (#377 house review): a line of digits under an Arabic heading stays on the heading's edge on a sign aligned left
const dirsOf = (t: string) => layoutLines(t, 1000, (s: string) => s.length).map((l) => l.dir).join(",");
check("digits under an Arabic heading read right to left, as the heading", dirsOf("قائمة الأسعار\n١٢٣\n45") === "rtl,rtl,rtl", dirsOf("قائمة الأسعار\n١٢٣\n45"));
check("...under a Latin line they read left to right, and the Arabic after still reads right to left", dirsOf("Prices\n١٢٣\nمرحبا\n٤٥") === "ltr,ltr,rtl,rtl", dirsOf("Prices\n١٢٣\nمرحبا\n٤٥"));
check("...a blank line keeps the paragraph before it, not the sign's first", dirsOf("Prices\nمرحبا\n\n٣") === "ltr,rtl,rtl,rtl", dirsOf("Prices\nمرحبا\n\n٣"));
check("...before any strong paragraph, the sign's own (its first strong character's)", dirsOf("١٢٣\nمرحبا") === "rtl,rtl" && dirsOf("١٢٣\nhello") === "ltr,ltr", [dirsOf("١٢٣\nمرحبا"), dirsOf("١٢٣\nhello")]);
check("...and a sign with no strong character at all reads left to right", dirsOf("١٢٣\n45") === "ltr,ltr", dirsOf("١٢٣\n45"));

done();
