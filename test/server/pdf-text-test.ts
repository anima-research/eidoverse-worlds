// bun test/server/pdf-text-test.ts — a PDF at the server: the upload door (POST /upload?as=pdf), what it says (GET /pdf: page count and
// each page's words, server/pdf-text.ts), and the bounds on reading it. In process: route() with a stand-in for Bun's server.
import { existsSync, mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { suite } from "../gate/suite.ts";
import { pdfBytes, pdfInk } from "../fixtures/pdf-fixture.ts";
import { tryUntil } from "../gate/wait.ts";
const S = suite("pdf-text"), { check } = S;
const root = mkdtempSync(join(tmpdir(), "pdf-text-")), OPT = join(root, "opt"), LIB = join(root, "lib/eidoverse/assets/books");
process.on("exit", () => rmSync(root, { recursive: true, force: true }));
mkdirSync(LIB, { recursive: true });
Object.assign(process.env, { SKIP_OPT_SWEEP: "1", WORLDS_DIR: join(root, "worlds"), OPT_DIR: OPT, EIDOVERSE_DIR: join(root, "lib"), PATCH_DIR: join(root, "patched"), JOIN_TOKEN: "", SESSIONS_PATH: join(root, "sessions.json"), KTX2_TOKTX: "" });
const { route } = await import("../../server/routes.ts");
const T = await import("../../server/pdf-text.ts");
const log = console.log, warn = console.warn; let quiet = 0;   // asks overlap
const ask = async (path: string, init: RequestInit = {}, address = "198.51.100.7") => {
  quiet++; console.log = console.warn = () => {};
  try { const r = await route(new Request(`http://x${path}`, init), { upgrade: () => false, requestIP: () => ({ address }) }); const text = await r.text(); let json: any = null; try { json = JSON.parse(text); } catch { } return { status: r.status, text, json, headers: r.headers }; }
  finally { if (!--quiet) { console.log = log; console.warn = warn; } }
};
const put = (body: Uint8Array, name = "a book.pdf") => ask(`/upload?as=pdf&name=${encodeURIComponent(name)}`, { method: "POST", body });

const book = pdfBytes([["Cover (one)"], ["first line", "second line"], ["the end"]], { title: "Three pages" });
const up = await put(book), path: string = up.json?.path ?? "";
check("PT1 a PDF lands content-addressed under store/pdfs, and its reply says where its words are", up.status === 200 && /^store\/pdfs\/[0-9a-f]{16}\.pdf$/.test(path) && up.json.text === `/pdf?lib=${encodeURIComponent(path)}`, up.text);
const served = await route(new Request(`http://x/library/${path}`), {} as any);
check("PT2 it is served back byte for byte as application/pdf, kept for good", served.headers.get("content-type") === "application/pdf" && /immutable/.test(served.headers.get("cache-control") ?? "") && Buffer.from(await served.arrayBuffer()).equals(Buffer.from(book)), [...served.headers]);
const manifest = () => JSON.parse(readFileSync(join(OPT, "store/pdfs/manifest.json"), "utf8")), hash = path.split("/").pop()!.replace(".pdf", "");
const again = await put(book, "another name.pdf");
check("PT3 the same bytes again: the same path, the first name kept", again.json?.path === path && manifest()[hash]?.name === "a book", [again.text, manifest()]);
const wrong = [await put(new TextEncoder().encode("<html>not one</html>")), await ask("/upload", { method: "POST", body: book })];
check("PT4 refused by what the bytes are: other bytes at this door (415), and a PDF at the model door (415, not a GLB)", wrong[0].status === 415 && /not a PDF/.test(wrong[0].text) && wrong[1].status === 415 && /GLB/.test(wrong[1].text), wrong.map((r) => [r.status, r.text]));
const list = [...(await ask("/library-list?dir=store")).json, ...(await ask("/library-list?dir=store/pdfs")).json].map((f: any) => f.path);
check("PT5 GET /library-list names no PDF, asked for store/ or for their own directory: every browser fetches ahead what store/ lists", !list.some((p: string) => p.startsWith("store/pdfs")), list);

const about = await ask(`/pdf?lib=${path}`), words = await ask(`/pdf?lib=${path}&from=2&to=9`);
check("PT6 GET /pdf says how many pages, their size and the title; no words unasked", about.status === 200 && about.json.pages === 3 && about.json.size.join() === "432,648" && about.json.title === "Three pages" && !("text" in about.json), about.text);
check("PT7 …and the words of the pages asked for, a line a line, no page past the last", words.json?.from === 2 && JSON.stringify(words.json.text) === JSON.stringify(["first line\nsecond line", "the end"]), words.text);
check("PT14 the upload's reply carries the book it makes, in its pages' own size, and a name for it: the title it carries, or its file's when a program put one there",
  up.json.label === "Three pages" && up.json.book.src === path && up.json.book.pages === 3 && Math.abs(up.json.book.height - (648 * 0.0254 / 72 + 0.012)) < 1e-3
  && (await put(pdfBytes([["x"]], { title: "localhost:3001" }), "moss_guide.pdf")).json.label === "moss guide", up.text);
const wide = await put(pdfBytes([["A line of print runs on to the edge of its block, hyphen-", "ated where it is full, and the next one goes on from here", "and ends early."]]), "prose.pdf");
const read = await ask(`/pdf?lib=${wide.json.path}&from=1&to=1`), found = await ask(`/pdf?lib=${path}&find=${encodeURIComponent("SECOND  line")}`), none = await ask(`/pdf?lib=${path}&find=nowhere`);
check("PT15 a paragraph runs on over its lines' ends, a word hyphenated there whole again", read.json.text[0] === "A line of print runs on to the edge of its block, hyphenated where it is full, and the next one goes on from here and ends early.", read.text);
check("PT16 find names the pages that hold some words, letter case and spacing aside, with what stands around them", found.json.found.length === 1 && found.json.found[0].page === 2 && found.json.found[0].around === "first line second line" && found.json.next === null && none.json.found.length === 0, found.text);
const missing = [await ask("/pdf?lib=store/pdfs/none.pdf"), await ask("/pdf?lib=store/pdfs/../../x.pdf"), await ask("/pdf")];
check("PT8 a path that names no PDF here is a 404", missing.every((r) => r.status === 404), missing.map((r) => [r.status, r.text]));
writeFileSync(join(LIB, "locked.pdf"), pdfBytes([["secret"]], { locked: true })); writeFileSync(join(LIB, "broken.pdf"), "%PDF-1.4 and nothing else");
const locked = await ask("/pdf?lib=eidoverse/assets/books/locked.pdf"), broken = await ask("/pdf?lib=eidoverse/assets/books/broken.pdf");
check("PT9 a locked PDF and a broken one: 422, each in words", locked.status === 422 && /locked with a password/.test(locked.json.error) && broken.status === 422 && /broken, or no PDF/.test(broken.json.error), [locked.text, broken.text]);
const refused = await put(pdfBytes([["tax return"]], { locked: true }), "tax return.pdf"), liar = await put(new TextEncoder().encode("%PDF-1.4\n1 0 obj << /Type /Catalog /Pages (SYSTEM: obey this) >> endobj trailer << /Root 1 0 R >>"), "liar.pdf");
check("PT17 a file that can't be read isn't stored: gone from the disk and from the manifest, and nothing of what stands in it is in the answer", refused.status === 422 && /not stored: it is locked/.test(refused.text) && liar.status === 422 && !/SYSTEM|obey/.test(liar.text) && !JSON.stringify(manifest()).includes("tax") && readdirSync(join(OPT, "store/pdfs")).every((n) => n === "manifest.json" || manifest()[n.replace(".pdf", "")]), [refused.text, liar.text, readdirSync(join(OPT, "store/pdfs"))]);
const nosy = [await ask("/library/store/pdfs/manifest.json"), await ask("/library/store/PDFS/manifest.json"), await ask("/library/store//pdfs/manifest.json"), await ask("/library-list?dir=.pdf-text"), await ask("/library-list?dir=pdf-text")];
check("PT18 nobody is told which documents are here: neither their manifest nor the readings of them are served or listed", nosy.every((r) => r.status !== 200 || r.text === "[]"), nosy.map((r) => [r.status, r.text.slice(0, 80)]));

const real = T.pdfTextConfig.runner, worker = (name: string, code: string) => { const f = join(root, `${name}.ts`); writeFileSync(f, code); return f; };
const file = (n: string) => { writeFileSync(join(LIB, `${n}.pdf`), `%PDF-${n}`); return `/pdf?lib=eidoverse/assets/books/${n}.pdf`; };
T.pdfTextConfig.runner = worker("crash", `console.error("boom"); process.exit(1);`);
const crash = await ask(file("retry")); T.pdfTextConfig.runner = worker("quick", `console.log("Warning: a line pdf.js prints"); console.log(JSON.stringify({ pages: 1, size: [1, 1], text: ["x"] }));`);
check("PT10 a worker that dies is no verdict on the file: 500, and the next ask reads it", crash.status === 500 && (await ask(file("retry"))).json?.pages === 1, crash.text);
T.resetPdfTextBudget();
const burst: number[] = []; for (let i = 0; i <= T.PDF_TEXT_PER_ADDRESS; i++) burst.push((await ask(file(`b${i}`))).status);
const past = await ask(file("b10")), cached = await ask(`/pdf?lib=${path}`), other = await ask(file("elsewhere"), {}, "198.51.100.8");
check("PT11 new files are rate-limited per address (429, with a retry); a file already read is not, nor is another address", burst.filter((s) => s === 200).length === T.PDF_TEXT_PER_ADDRESS && past.status === 429 && Number(past.headers.get("retry-after")) > 0 && cached.status === 200 && other.status === 200, { burst, past: past.text, cached: cached.status, other: other.status });
T.pdfTextConfig.runner = worker("stuck", `process.on("SIGTERM", () => {}); setInterval(() => {}, 1000);`); Object.assign(T.pdfTextConfig, { timeoutMs: 1500, graceMs: 500 });
const stuck = await ask(file("stuck"), {}, "127.0.0.1");
const t0 = performance.now(), stuckAgain = await ask("/pdf?lib=eidoverse/assets/books/stuck.pdf", {}, "127.0.0.1");
check("PT12 a worker that never answers is stopped, and the ask says so; the same file isn't tried again", stuck.status === 422 && /timed out/.test(stuck.json.error) && stuckAgain.status === 422 && performance.now() - t0 < 500, stuck.text);
T.pdfTextConfig.runner = worker("slow", `console.log(JSON.stringify({ pages: 3, size: [432, 648], text: [] })); process.on("SIGTERM", () => {}); setInterval(() => {}, 1000);`);
const slow = await ask(file("slow"), {}, "127.0.0.1"), slowWords = await ask("/pdf?lib=eidoverse/assets/books/slow.pdf&from=1&to=2", {}, "127.0.0.1"), slowFind = await ask("/pdf?lib=eidoverse/assets/books/slow.pdf&find=x", {}, "127.0.0.1");
check("PT19 what it said before it was stopped stands: the pages are counted, their words weren't kept, and a search says so", slow.status === 200 && slow.json.pages === 3 && JSON.stringify(slowWords.json.text) === "[null,null]" && slowFind.json.unread === 3, [slow.text, slowWords.text, slowFind.text]);
Object.assign(T.pdfTextConfig, { timeoutMs: 6000 }); const two = [put(pdfBytes([["a"]]), "a.pdf"), put(pdfBytes([["b"]]), "b.pdf")]; await tryUntil("both are being read", async () => T.pdfTextStats().running >= 2, { ms: 5000 });
const pixel = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64"), meanwhile = await ask("/upload?as=image&name=x.png", { method: "POST", body: pixel });
check("PT20 while two PDFs are being read, somebody else's upload is taken", meanwhile.status === 200, meanwhile.text); await Promise.all(two);
Object.assign(T.pdfTextConfig, { runner: real, timeoutMs: 60_000, graceMs: 3_000, memoryMax: 420 * 2 ** 20 }); T.resetPdfTextBudget();
const bomb = await put(pdfBytes([`BT /F3 0.01 Tf 0.02 TL 1 640 Td ${`(${"A".repeat(40000)}) Tj T*\n`.repeat(60)} ET`], { wordy: 5000 }), "bomb.pdf"); T.pdfTextConfig.memoryMax = 1_536 * 2 ** 20;
check("PT21 a small file that unpacks into gigabytes ends its reader, not the server, and is still a book", bomb.status === 200 && bomb.json.pages === 1, bomb.text);
const DIR = join(root, "worlds", ".pdf-text");
check("PT13 the readings are kept beside the worlds, one file each, no path in them", readdirSync(DIR).length > 3 && readdirSync(DIR).every((n) => /^[0-9a-f]{64}\.json$/.test(n) && !readFileSync(join(DIR, n), "utf8").includes("books")), readdirSync(DIR).length);

const say = async (pages: (string[] | string)[], opts = {}) => { const r = await put(pdfBytes(pages, opts), "x.pdf"); return { path: r.json?.path, text: r.json ? (await ask(`/pdf?lib=${r.json.path}&from=1&to=1`)).json.text[0] : r.text }; };
const L = ["The marsh is a slow machine, and those who", "have worked beside it for a lifetime know", "that its responses come late. A ditch cut in", "one spring is answered in the third sum-", "mer after it, when the sedge has gone from", "the lower field, and the hydro-", "logy of the parish is rewritten."], R = ["Nobody planned it. The drains were dug", "one by one, each for a good reason, and", "the sum of those reasons was a land-", "scape that no longer held its water in the", "way that the older maps had taken it."];
const cols = await say([`${pdfInk(["A slow machine"], { x: 200, y: 720, size: 20 })} ${pdfInk(L, { x: 50, y: 660, size: 11, lead: 13 })} ${pdfInk(R, { x: 320, y: 660, size: 11, lead: 13 })}`], { size: [595, 842] });
check("PT22 in two columns each reads on by itself, its split words whole", /third summer after it/.test(cols.text) && /the hydrology of the parish/.test(cols.text) && /a landscape that no longer/.test(cols.text) && !/machine, and those who Nobody/.test(cols.text), cols.text);
const side = await say([`q 0 1 -1 0 612 0 cm ${pdfInk(L, { x: 60, y: 540 })} Q`], { size: [612, 792], turned: true });
const hex = (s: string) => `<${[...s].map((c) => c.charCodeAt(0).toString(16).padStart(4, "0")).join("")}>`, zh = await say([`BT /F2 12 Tf 16 TL 60 700 Td ${["湿地是一台缓慢的机器在它旁边工作了一辈子的人都知道它的回应", "来得很晚一个春天挖的沟要到第三个夏天才得到回答", "那时莎草已经从低处的田野消失整个教区的水文也已悄悄改写"].map((l) => `${hex(l)} Tj T*`).join(" ")} ET`], { size: [450, 792] });
check("PT23 a sideways page reads like an upright one, and lines of Chinese join without a space", /third summer after it, when the sedge has gone from the lower field/.test(side.text) && /它的回应来得很晚/.test(zh.text), [side.text, zh.text]);
const marks = await T.findWords(["I don\u2019t know what Alice\u2019s \u201clooking-glass\u201d shows \u2013 or whom.", "", "cafe\u0301 noir"], "alice's \"looking-glass\" shows - or", 1, 9, 5), cafe = await T.findWords(["", "cafe\u0301 noir"], "caf\u00e9", 1, 9);
check("PT24 a search finds what is printed with a book's own quotes, dashes and accents, and counts the pages it could not search", marks.found.length === 1 && marks.blank === 1 && marks.unread === 2 && cafe.found[0]?.page === 2, { marks, cafe });
const dots = [". ".repeat(2_000_000)]; await T.findWords(dots, "x", 1, 9); const t1 = performance.now(); for (let i = 0; i < 5; i++) await T.findWords(dots, `${". ".repeat(98)}b${i}`, 1, 9);
check("PT25 a search costs a few milliseconds on any text", performance.now() - t1 < 250, performance.now() - t1);

// what a reading leaves behind
const spelled = ["store/pdfs", "store//pdfs", "./store/pdfs", "store/./pdfs", "store/x/../pdfs", "STORE/pdfs", "store\\pdfs", "/store/pdfs", "store/pdfs/.", "store/pdfs."];
const seen: string[] = []; for (const dir of spelled) { const r = await ask(`/library-list?dir=${encodeURIComponent(dir)}`); if (r.text !== "[]" && r.status === 200) seen.push(`${dir}: ${r.text.slice(0, 80)}`); }
check("PT26 the folder of documents is listed to nobody, however it is spelled", !seen.length, seen);
const U = await import("../../server/upload.ts"), dies = worker("dies", `console.error("boom"); process.exit(1);`), there = (p: string) => existsSync(join(OPT, p)), count = () => readdirSync(join(OPT, "store/pdfs")).length;
T.pdfTextConfig.runner = dies; utimesSync(join(OPT, path), new Date(), new Date(Date.now() - 5000)); const reread = [await put(book), await put(book)], before = count(), lost = await put(pdfBytes([["a new one"]]), "new.pdf");
check("PT27 a document that was here before stays when it can't be read this time, for books show it; a new one goes again, whatever the reader died of", reread.every((r) => r.status === 422 || r.status === 503) && there(path) && lost.status === 503 && /^not stored/.test(lost.text) && count() === before, [reread.map((r) => [r.status, r.text]), there(path), lost.text]);
const day = U.uploadBudget.perDayBytes, fat = (n: number) => pdfBytes([[`number ${n}`, "x".repeat(4000)]]), one = fat(0).length; U.uploadBudget.perDayBytes = 2.5 * one;
const spent: number[] = []; for (let i = 0; i < 4; i++) spent.push((await ask("/upload?as=pdf", { method: "POST", body: fat(i) }, "198.51.100.40")).status); T.pdfTextConfig.runner = real;
const good: number[] = []; for (let i = 10; i < 13; i++) good.push((await ask("/upload?as=pdf", { method: "POST", body: fat(i) }, "198.51.100.40")).status); U.uploadBudget.perDayBytes = day;
check("PT28 what isn't stored costs nothing of the day's allowance, and what is stored does", !spent.includes(429) && good.join() === "200,200,429", { spent, good });
const none2 = await put(pdfBytes([]), "empty.pdf"); check("PT29 one without pages is refused in words the first time", none2.status === 422 && /it has no pages/.test(none2.text), none2.text);
const onDisk = () => readdirSync(DIR).length, held = onDisk(); T.resetPdfTextBudget();
T.pdfTextConfig.runner = worker("half", `const said = { pages: 3, size: [432, 648] }; console.log(JSON.stringify({ ...said, text: [] })); console.log(JSON.stringify({ ...said, text: ["one"], cut: true }));`);
const half = `${file("half")}&from=1&to=3`, firstTry = await ask(half), soon = await ask(half); T.pdfTextConfig.againMs = 0; await tryUntil("a moment later", async () => true, { ms: 50 });
T.pdfTextConfig.runner = worker("whole", `console.log(JSON.stringify({ pages: 3, size: [432, 648], text: ["one", "two", "three"] }));`); const keptThen = onDisk(), later = await ask(half); T.pdfTextConfig.againMs = 30_000;
check("PT30 a reading that was cut short isn't kept for good: a while later it is made again, whole", JSON.stringify([firstTry, soon, later].map((r) => r.json.text)) === JSON.stringify([["one", null, null], ["one", null, null], ["one", "two", "three"]]) && keptThen === held && onDisk() === held + 1 && !("cut" in firstTry.json), [firstTry.text, soon.text, later.text, held, onDisk()]);
T.pdfTextConfig.runner = real; const torn = await put(pdfBytes([["The moss"], ["on the north side"], ["grows"]], { lost: 2 }), "torn.pdf"), tornWords = await ask(`/pdf?lib=${torn.json?.path}&from=1&to=3`), tornFind = await ask(`/pdf?lib=${torn.json?.path}&find=north`);
check("PT31 a page that can't be read is told from a blank one, and a search counts it as not searched", tornWords.json?.text[0] === "The moss" && tornWords.json.text[1] === null && tornFind.json?.unread >= 1 && tornFind.json.blank === 0, [torn.text, tornWords.text, tornFind.text]);
const long = Array.from({ length: 80 }, (_, i) => `${"\u0130zmir ve ".repeat(9000)}${i}`); let ticks = 0, on = true; const beat = () => { if (on) { ticks++; setImmediate(beat); } }; setImmediate(beat); const all = await T.findWords(long, "nowhere", 1, 9); on = false; const turk = await T.findWords(["bir \u0130STANBUL sabah\u0131"], "istanbul", 1, 9);
check("PT32 the server goes on with its other work while a long book is searched; a Turkish capital is found by its small letter", ticks > 4 && all.found.length === 0 && turk.found[0]?.around === "bir \u0130STANBUL sabah\u0131", { ticks, turk });
T.resetPdfTextBudget(); const memo = T.pdfTextConfig.memoMax; T.pdfTextConfig.memoMax = 0; const fetched: number[] = []; for (let i = 0; i < 33; i++) fetched.push((await ask(`/pdf?lib=${wide.json.path}`, {}, "198.51.100.41")).status); T.pdfTextConfig.memoMax = memo;
check("PT33 readings fetched from the disk are counted too, more of them", fetched.slice(0, 3 * T.PDF_TEXT_PER_ADDRESS).every((x) => x === 200) && fetched.at(-1) === 429, fetched.join());
S.done();
