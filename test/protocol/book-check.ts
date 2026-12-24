// test/protocol/book-check.ts — a book: what the authority takes as one, and what using it does, through the real authority.
//   bun test/protocol/book-check.ts                 every case
//   bun test/protocol/book-check.ts --only U1,R3    just those
// Cases:
//   V  the value: its defaults, where its pages may come from, its bounds
//   U  a use: every action from every place it matters, what it does with no action named, and what refuses
//   R  whose it is: anyone who may use things reads; a turn is theirs in the log and theirs to undo
//   A  what an agent reads: look's words and what it can do now
//   P  the room it takes, what lies on it, and what it is to a physics engine
// @ts-nocheck
import { scratchWorld } from "../harness/scratchworld.ts";
import { suite } from "../gate/suite.ts";
import { creditsOf } from "../../shared/credits.js";
import { baseKinds, wireStateFor } from "../../shared/protocol/perceive.js";
import { historyView } from "../../client/lib/edit/historyrows.js";
import { bookBars, nameOfDocument, bookOfDocument, EXAMPLE_BOOK } from "../../shared/book.js";
import { plainText } from "../../shared/text.js";

const S = suite("book-check", { cap: 600 });
async function C(id: string, what: string, fn: () => any) {
  if (!S.runs(id)) return;
  try { const [good, detail] = await fn(); S.ok(good, `${id} ${what}`, detail); } catch (e) { S.ok(false, `${id} ${what}`, `threw: ${e?.message ?? e}`); }
}
const why = (r: any) => (r?.ok ? "ok" : `${r?.refused?.code}: ${r?.refused?.reason}`), code = (r: any) => (r?.ok ? "ok" : r?.refused?.code);
const PDF = "store/pdfs/0123456789abcdef.pdf";
/** A world with one book of nine pages (it opens at 1, 2–3, 4–5, 6–7 and 8–9), made by bob, a builder; vic is basic. */
function shelf(book: any = {}, more: any = {}) {
  const W = scratchWorld("book");
  for (const [who, role] of [["bob", "builder"], ["vic", "basic"]]) W.call("set", { id: "@world", component: `roles:${who}`, value: { role } });
  const made = W.call("create", { id: "tome", components: { label: "the tome", book: { src: PDF, pages: 9, ...book }, ...more }, place: { at: [2, 0] } }, "bob");
  const now = () => W.state().entities.tome?.c.book, use = (args: any = {}, who = "vic") => W.call("use", { id: "tome", ...args }, who);
  return { W, made, now, use, at: () => `${now()?.open ? "open" : "shut"} ${now()?.page}` };
}

// ---- V: the value
await C("V1", "a book needs only its pages: the rest of its value is written out", () => {
  const { made, now } = shelf(); const b = now();
  return [made.ok && b.src === PDF && b.pages === 9 && b.open === false && b.page === 1, { made: why(made), b }]; });
await C("V2", "its pages are a PDF on this server: a link, another kind of file and a path out of the store are refused", () => {
  const bad = ["https://example.org/a.pdf", "store/images/0123456789abcdef.png", "store/pdfs/../secrets.pdf", "/store/pdfs/a.pdf", "store/pdfs/a%2epdf", ""].map((src) => [src, code(shelf({ src }).made)]);
  return [bad.every(([, c]) => c === "shape"), bad]; });
await C("V3", "a page past its last, no pages, and a book of the world itself are refused", () => {
  const past = code(shelf({ page: 10 }).made), none = code(shelf({ pages: 0 }).made), world = code(shelf().W.call("set", { id: "@world", component: "book", value: { src: PDF, pages: 9 } }));
  return [past === "bounds" && none === "bounds" && world !== "ok", { past, none, world }]; });

// ---- U: a use
const TURNS: [string, any, string][] = [   // [how it lies, the use, how it lies then]
  ["shut 1", { action: "open" }, "open 1"], ["shut 4", { action: "open" }, "open 4"], ["shut 1", { action: "open", args: { page: 9 } }, "open 8"],
  ["open 1", { action: "next" }, "open 2"], ["open 2", { action: "next" }, "open 4"], ["open 5", { action: "next" }, "open 6"], ["open 6", { action: "next" }, "open 8"],
  ["open 8", { action: "prev" }, "open 6"], ["open 2", { action: "prev" }, "open 1"], ["open 6", { action: "first" }, "open 1"], ["open 1", { action: "last" }, "open 8"],
  ["shut 8", { action: "open" }, "open 1"], ["shut 9", { action: "open", args: { page: 9 } }, "open 8"], ["open 1", { action: "turn", args: { page: 5 } }, "open 4"], ["open 8", { action: "turn", args: { page: 1 } }, "open 1"], ["open 4", { action: "close" }, "shut 4"],
];
const lying = (s: string) => ({ open: s.startsWith("open"), page: Number(s.split(" ")[1]) });
await C("U1", `each action from each place it matters (${TURNS.length})`, () => {
  const bad = TURNS.map(([from, u, to]) => { const b = shelf(lying(from)), r = b.use(u); return [from, u, to, why(r), b.at()]; }).filter(([, , to, r, at]) => r !== "ok" || at !== to);
  return [!bad.length, bad]; });
const REFUSED: [string, any, string][] = [   // [how it lies, the use, the refusal's code]
  ["shut 1", { action: "next" }, "barred"], ["shut 1", { action: "close" }, "barred"], ["open 1", { action: "prev" }, "nothing"], ["open 8", { action: "next" }, "nothing"], ["open 1", { action: "open" }, "nothing"],
  ["open 4", { action: "turn", args: { page: 5 } }, "nothing"], ["open 1", { action: "turn" }, "shape"], ["open 1", { action: "turn", args: { page: 2.5 } }, "shape"], ["open 1", { action: "turn", args: { page: 10 } }, "bounds"], ["open 1", { action: "burn" }, "no-action"],
];
await C("U2", `a use that would change nothing or names no page is refused, and changes nothing (${REFUSED.length})`, () => {
  const bad = REFUSED.map(([from, u, want]) => { const b = shelf(lying(from)), n = b.W.entries().length, r = b.use(u); return [from, u, want, why(r), b.at() === from && !b.W.entries().slice(n).some((e: any) => e.verb === "set")]; }).filter(([, , want, r, still]) => !String(r).startsWith(`${want}:`) || !still);
  return [!bad.length, bad]; });
await C("U3", "with no action named a shut book opens; an open one asks which", () => {
  const shut = shelf(), r = shut.use(), open = shelf({ open: true, page: 4 }), q = open.use();
  return [r.ok && shut.at() === "open 1" && code(q) === "no-action" && /next/.test(JSON.stringify(q.refused)) && /close/.test(JSON.stringify(q.refused)), { shut: why(r), at: shut.at(), open: q.refused }]; });
await C("U4", "a reaction someone wrote under one of its names is theirs: the book's own gives way", () => {
  const b = shelf({ open: true }, { light: { intensity: 1 }, reactions: { next: { kind: "set", component: "light", field: "intensity", value: 3 } } }), r = b.use({ action: "next" });
  return [r.ok && b.at() === "open 1" && b.W.state().entities.tome.c.light.intensity === 3, { r: why(r), at: b.at() }]; });

// ---- R: whose it is
await C("R1", "a basic participant reads: the turn is theirs in the log and touches only its place", () => {
  const b = shelf({ open: true }), before = b.now(), n = b.W.entries().length, r = b.use({ action: "next" }), after = b.now(), wrote = b.W.entries().slice(n);
  const other = Object.keys({ ...before, ...after }).filter((k) => JSON.stringify(before[k]) !== JSON.stringify(after[k]));
  return [r.ok && other.join() === "page" && wrote.length > 0 && wrote.every((e: any) => e.actor === "vic"), { r: why(r), other, wrote: wrote.map((e: any) => [e.verb, e.actor]) }]; });
await C("R2", "…and theirs to undo", () => {
  const b = shelf({ open: true, page: 4 }), r = b.use({ action: "next" }), there = b.at(), u = b.W.call("undo", {}, "vic");
  return [r.ok && there === "open 6" && u.ok && b.at() === "open 4", { r: why(r), there, undo: why(u), at: b.at() }]; });
await C("R3", "a socket's station can't take one of its names", () => {
  const b = shelf(), seat = (action: string) => b.W.call("create", { id: `seat-${action}`, components: { parent: { to: "tome" }, transform: { pos: [0, 0, 0.4] }, socket: { name: action }, station: { action } } }, "bob");
  const got = ["next", "open", "turn", "sit"].map((x) => [x, code(seat(x))]);
  return [got.every(([x, c]) => c === (x === "sit" ? "ok" : "action-taken")), got]; });

await C("R4", "it is no openable too, with or without a reaction that toggles one", () => {
  const b = shelf(), bare = b.W.call("set", { id: "tome", component: "openable", value: {} }, "bob");
  const both = b.W.call("batch", { ops: [{ op: "set", id: "tome", component: "openable", value: {} }, { op: "set", id: "tome", component: "reactions", value: { open: { kind: "toggle", unless: "locked" } } }] }, "bob");
  return [code(bare) === "action-taken" && !both.ok && b.use({ action: "open" }).ok, { bare: why(bare), both: why(both) }]; });
await C("R5", "reading goes on when its maker may build no longer, and stays the reader's to undo", () => {
  const b = shelf({ open: true, page: 4 }); b.W.call("set", { id: "@world", component: "roles:bob", value: { role: "basic" } });
  const r = b.use({ action: "next" }), there = b.at(), u = b.W.call("undo", {}, "vic");
  return [r.ok && there === "open 6" && u.ok && b.at() === "open 4", { r: why(r), there, undo: why(u), at: b.at() }]; });
await C("R6", "a page turned stands in the way of no other change's undo, and the undo leaves the page where it is read", () => {
  const set = (b: any, value: any, who = "bob") => b.W.call("set", { id: "tome", component: "book", value, merge: true }, who), undo = (b: any, who = "bob") => b.W.call("undo", {}, who);
  const a = shelf(); set(a, { cloth: 0x112233 }); a.use({ action: "open", args: { page: 6 } }); const ua = undo(a), one = [why(ua), a.now().cloth, a.at()];
  const c = shelf(); set(c, { src: "store/pdfs/fedcba9876543210.pdf", pages: 30 }); c.use({ action: "open", args: { page: 28 } }); const uc = undo(c), two = [why(uc), c.now().src === PDF, c.now().pages, c.at()];
  const d = shelf(); d.use({ action: "open", args: { page: 4 } }, "bob"); set(d, { cloth: 0x445566 }); const last = undo(d), first = undo(d), three = [why(last), why(first), d.now().cloth === shelf().now().cloth, d.at()];
  const e = shelf(); set(e, { cloth: 0x112233 }); e.W.call("set", { id: "@world", component: "roles:ann", value: { role: "builder" } }); set(e, { cloth: 0x778899 }, "ann"); const four = [undo(e).ok, e.now().cloth];
  return [one.join() === `ok,${shelf().now().cloth},open 6` && two.join() === "ok,true,9,open 9" && three.join() === "ok,ok,true,shut 1" && four.join() === `false,${0x778899}`, { one, two, three, four }]; });
await C("R7", "a copy of a blueprint takes a new edition and stays open where people read, within its pages", () => {
  const b = shelf({}, { "object-root": {} }), W = b.W, rec = (r: any) => r.notes?.find((n: any) => n.record)?.record, one = rec(W.call("publish", { from: "tome", name: "tome" }, "bob"));
  const made = W.call("create", { from: one, id: "copy", at: { pos: [5, 0, 0] } }, "bob"), its = () => W.state().entities.copy?.c.book; W.call("use", { id: "copy", action: "open", args: { page: 9 } }, "vic");
  W.call("set", { id: "tome", component: "book", value: { src: "store/pdfs/fedcba9876543210.pdf", pages: 5 }, merge: true }, "bob"); const two = rec(W.call("publish", { from: "tome", name: "tome" }, "bob")), up = W.call("update", { copy: "copy", to: two }, "bob");
  return [made.ok && up.ok && its().pages === 5 && its().open === true && its().page === 5, { made: why(made), up: why(up), its: its() }]; });

// ---- A: what an agent reads
await C("A1", "look says what it is, how it stands and what it does now: a shut book only opens", () => {
  const b = shelf(), t = () => { const x = b.W.call("look", {}, "vic").things?.find((y: any) => y.id === "tome"); return { says: JSON.stringify(x), acts: [...(x?.actions ?? x?.canDo ?? [])].sort().join() }; };
  const shut = t(); b.use({ action: "open", args: { page: 4 } }); const open = t(); b.use({ action: "last" }); const last = t();
  return [/the tome/.test(shut.says) && /shut, 9 pages/.test(shut.says) && shut.acts === "open" && /open at pages 4–5/.test(open.says) && open.acts === "close,first,last,next,prev,turn" && last.acts === "close,first,prev,turn", { shut, open, last: last.acts }]; });
await C("A2", "reading is told as a use: the credits and the history don't make an author of a reader", () => {
  const b = shelf({ open: true }); b.use({ action: "next" }); b.W.call("undo", {}, "vic"); b.use({ action: "next" });
  const by = creditsOf(b.W.entries().map((e: any, seq: number) => ({ ...e, seq })), "tome").map((p: any) => p.by), told = historyView(b.W.call("history", { id: "tome", limit: 50 }, "bob").entries, (x: string) => x, { mode: "top" }).people.find((p: any) => p.by === "vic");
  return [by.join() === "bob" && told.did.includes("used it") && !/bound/.test(told.did.join()), { by, told }]; });
await C("A3", "whatever a document is, the book it makes is one the authority takes: its size, its name, its words", () => {
  const sizes = [[612, 792], [612, 14400], [390, 7800], [2834645, 792], [0.001, 0.001], undefined].map((size) => code(shelf(bookOfDocument({ path: PDF, pages: 1500, size })).made));
  const names = [["Documentary Photography", "scan_1.pdf"], ["Untitled Document 2", "My_book.pdf"], ["Microsoft Excel 2019 Bible", "b.pdf"], ["Microsoft Word - thesis.doc", "thesis final.pdf"], [`${"a".repeat(79)}📖 tail`, "x.pdf"], ["", ".pdf"]].map(([t, f]) => nameOfDocument(t, f));
  const hindi = "राष्ट्रों के शास्त्रों"; const one = bookBars({ src: PDF, pages: 1, open: true }, "turn");
  return [sizes.every((c) => c === "ok") && names.join("|") === `Documentary Photography|My book|Microsoft Excel 2019 Bible|thesis final|${"a".repeat(79)}📖|book` && plainText(hindi) === hindi && plainText(`a${"\u0301".repeat(80)}`).length === 7 && one !== null, { sizes, names, hindi: plainText(hindi), one }]; });
// ---- P: the room it takes
await C("P1", "it lies on a table like any other thing, by its own size, and takes twice the room open", () => {
  const b = shelf({ width: 0.15, height: 0.22 }), W = b.W; W.call("create", { id: "desk", components: { mesh: { shape: "box", size: [2, 0.7, 1] } }, place: { at: [0, 0] } }, "bob");
  const put = W.call("place", { id: "tome", on: "desk" }, "bob"), y = W.state().entities.tome.c.transform.pos[1], wide = () => { const x = W.call("measure", { id: "tome" }, "vic"), s = x.size ?? x.measure?.size ?? x.things?.[0]?.size; return s?.[0]; };
  const shut = wide(); b.use({ action: "open", args: { page: 5 } }); const open = wide();
  return [put.ok && Math.abs(y - 0.7) < 1e-3 && Math.abs(shut - 0.15) < 0.01 && open > 1.9 * shut, { put: why(put), y, shut, open }]; });
const cup = (id: string, more: any = {}) => ({ id, components: { mesh: { shape: "box", size: [0.05, 0.05, 0.05] }, ...more } });
const foot = (W: any, id: string) => { const m = W.call("measure", { id }, "bob"); return +(m.bounds?.min?.[1] ?? NaN).toFixed(4); };
await C("P2", "what lies on it is set down on what is under it when anybody opens or shuts it; a thing on a mesh stays fixed to it", () => {
  const b = shelf({ pages: 351, thickness: 0.026 }), W = b.W, put = W.call("place", { id: "cup", on: "tome" }, "bob"), made = W.call("create", { ...cup("cup"), place: { on: "tome" } }, "bob");
  const shut = foot(W, "cup"); b.use({ action: "open", args: { page: 176 } }); const open = foot(W, "cup"); b.use({ action: "last" }); b.use({ action: "close" }); const over = foot(W, "cup");
  return [made.ok && Math.abs(shut - 0.026) < 1e-3 && open > 0.011 && open < 0.017 && over < 1e-3, { put: code(put), made: why(made), shut, open, over }]; });
await C("P3", "an open one has two tops: the bigger pile lies flat, the cover under the smaller one leans on the spine; in the middle they are as high as each other", () => {
  const b = shelf({ open: true, pages: 351, thickness: 0.026, page: 40 }), tops = () => b.W.call("measure", { id: "tome" }, "bob").surfaces?.map((s: any) => s.y), start = tops(); b.use({ action: "turn", args: { page: 176 } }); const mid = tops(); b.use({ action: "turn", args: { page: 312 } }); const end = tops(), like = (p: number, q: number) => Math.abs(p - q) < 1e-3;
  return [start?.length === 2 && start[0] > 0.8 * 0.026 && start[1] > 0.6 * 0.026 && start[1] < 0.8 * 0.026 && like(start[0], end[1]) && like(start[1], end[0]) && Math.abs(mid[0] - mid[1]) < 2e-3 && mid[0] < 0.55 * 0.026, { start, mid, end }]; });
await C("P4", "in a world with physics it is solid as it lies, and flies like any other thing", () => {
  const W = shelf({ pages: 351, thickness: 0.06 }, { grabbable: {}, physics: { kind: "dynamic" } }), w = W.W; w.call("set", { id: "@world", component: "physics-engine", value: { engine: "eidosim" } });
  w.call("move", { to: [2, 0, 1] }, "vic"); const g = w.call("grab", { id: "tome" }, "vic"), d = w.call("drop", { id: "tome" }, "vic");
  const b = shelf({ pages: 351, thickness: 0.06 }), v = b.W; v.call("set", { id: "@world", component: "physics-engine", value: { engine: "eidosim" } }); const box = () => b.W.state().entities.tome.c.physics?.shape, shut = box(); const u = b.use({ action: "open", args: { page: 176 } }), open = box();
  return [g.ok && d.ok && shut?.[1][1] === 0.06 && u.ok && open[1][1] <= 0.036 && open[1][0] - open[0][0] > 1.9 * (shut[1][0] - shut[0][0]), { grab: why(g), drop: why(d), shut, use: why(u), open }]; });
const DESK = { id: "desk", components: { mesh: { shape: "box", size: [2, 0.7, 1] } }, place: { at: [2, 0] } };
/** A book of 351 pages on a desk, and what `on` adds. */
function desk(book: any = {}, more: any = {}, engine = false) {
  const W = scratchWorld("desk"); for (const [who, role] of [["bob", "builder"], ["vic", "basic"]]) W.call("set", { id: "@world", component: `roles:${who}`, value: { role } });
  W.call("create", DESK, "bob"); if (engine) W.call("set", { id: "@world", component: "physics-engine", value: { engine: "eidosim" } });
  const made = W.call("create", { id: "tome", components: { label: "the tome", book: { src: PDF, pages: 351, thickness: 0.026, ...book }, grabbable: {}, ...more }, place: { on: "desk" } }, "bob"), at = (id: string) => W.call("measure", { id }, "bob").bounds, top = 0.7;
  return { W, made, use: (args: any) => W.call("use", { id: "tome", ...args }, "vic"), at, top, tops: () => W.call("measure", { id: "tome" }, "bob").surfaces.map((x: any) => x.y), on: () => W.state().entities };
}
await C("P5", "what is fixed to it stays when a visitor opens it: a lamp over it, a sign behind it", () => {
  const { W, use, at } = desk(), hang = (id: string, pos: number[]) => W.call("create", { id, components: { ...cup(id).components, parent: { to: "tome" }, transform: { pos, q: [0, 0, 0, 1], scale: [1, 1, 1] } } }, "bob");
  const made = [hang("lamp", [0, 0.35, 0]), hang("sign", [0, 0.3, -0.16])].map(why), was = [foot(W, "lamp"), foot(W, "sign")], r = use({ action: "open" }), now = [foot(W, "lamp"), foot(W, "sign")];
  return [made.join() === "ok,ok" && r.ok && JSON.stringify(was) === JSON.stringify(now), { made, was, now, notes: r.notes }]; });
await C("P6", "cups on both halves are set down when it goes from its first page to its last, and when it is read on page by page", () => {
  const out: any = {}; for (const [how, go] of [["leap", (u: any) => u({ action: "last" })], ["on", (u: any) => { for (let i = 0; i < 174; i++) u({ action: "next" }); }]] as any) {
    const { W, use, tops } = desk({ open: true }); for (const [level, id] of ["left", "right"].entries()) W.call("create", { ...cup(id), place: { on: "tome", level } }, "bob");
    const first = [foot(W, "left"), foot(W, "right"), ...tops()]; go(use); out[how] = [first, [foot(W, "left"), foot(W, "right"), ...tops()]]; }
  const lies = ([l, r, tl, tr]: number[]) => Math.abs(l - tl) < 1e-3 && Math.abs(r - tr) < 1e-3; return [Object.values(out).every((x: any) => x.every(lies) && Math.abs(x[0][2] - x[1][2]) > 1e-3 && Math.abs(x[0][3] - x[1][3]) > 1e-3), out]; });
await C("P7", "a cup set down on the desk beside it belongs to the desk: the book is carried off without it", () => {
  const { W, use, at, on } = desk(); W.call("create", { ...cup("cup"), place: { on: "tome" } }, "bob"); use({ action: "open" }); use({ action: "last" }); use({ action: "close" }); const beside = [foot(W, "cup"), on().cup.c.parent?.to];
  W.call("move", { to: [2, 0, 1.2] }, "vic"); const g = W.call("grab", { id: "tome" }, "vic"), p = W.call("put", { id: "tome", at: [2.8, 0] }, "vic"), cupAt = at("cup");
  return [Math.abs(beside[0] - 0.7) < 1e-3 && beside[1] === "desk" && g.ok && p.ok && Math.abs(cupAt.min[1] - 0.7) < 1e-3 && Math.abs(cupAt.min[0] + 0.03 - 2) < 0.05, { beside, grab: why(g), put: why(p), cupAt }]; });
await C("P8", "…so it is in a world with physics for what has no fall of its own, and when it is read in the hand", () => {
  const a = desk({}, {}, true); a.W.call("create", { ...cup("cup"), place: { on: "tome" } }, "bob"); a.use({ action: "open" }); a.use({ action: "last" }); const r = a.use({ action: "close" }), sim = foot(a.W, "cup");
  const b = desk({ thickness: 0.06 }); b.W.call("create", { ...cup("cup"), place: { on: "tome" } }, "bob"); b.W.call("move", { to: [2, 0, 1.2] }, "vic"); const g = b.W.call("grab", { id: "tome" }, "vic"); b.use({ action: "open", args: { page: 176 } }); const p = b.W.call("put", { id: "tome", at: [2.5, 0] }, "vic"), top = Math.min(...b.tops()), hand = foot(b.W, "cup");
  return [r.ok && Math.abs(sim - 0.7) < 1e-3 && g.ok && p.ok && hand < Math.max(...b.tops()) + 2e-3 && hand > top - 2e-3, { sim, notes: r.notes, grab: why(g), put: why(p), hand, tops: b.tops() }]; });
await C("P9", "its solid shape follows it when a reaction of its own shuts it, changes at few of its pages, and a hidden one is told to a visitor's client without its document", () => {
  const { W, use, on } = desk({ open: true, page: 40 }, { reactions: { close: { kind: "set", component: "book", field: "open", value: false } } }, true), box = () => JSON.stringify(on().tome.c.physics.shape), wide = on().tome.c.physics.shape; const r = use({ action: "close" }), shut = on().tome.c.physics.shape;
  W.call("delete", { id: "tome", component: "reactions" }, "bob"); use({ action: "first" }); use({ action: "open" }); const shapes = new Set([box()]); for (let i = 0; i < 174; i++) { use({ action: "next" }); shapes.add(box()); }
  W.call("set", { id: "tome", component: "hidden", value: true }, "bob"); const st = W.state(), base = baseKinds(st), told = wireStateFor(st, base).tome?.c;
  return [r.ok && shut[1][0] - shut[0][0] < 0.7 * (wide[1][0] - wide[0][0]) && shapes.size < 30 && base.get("tome") === "proxy" && !!told?.physics && !JSON.stringify(told).includes(PDF), { use: why(r), wide, shut, shapes: shapes.size, kind: base.get("tome"), told }]; });
await C("R8", "a role named in its who is deleted: its owner still turns it, a builder still changes its cloth, and nobody can name that role anew", () => {
  const { W, use, now } = shelf(); W.call("set", { id: "@world", component: "role-defs", value: { leader: { name: "Leader", rank: 50, can: {} } } }); const named = W.call("set", { id: "tome", component: "book", value: { ...now(), who: "leader" } }, "bob");
  const gone = W.call("set", { id: "@world", component: "role-defs", value: {} }), own = W.call("use", { id: "tome", action: "open" }), vic = use({ action: "next" }), cloth = W.call("set", { id: "tome", component: "book", value: { ...now(), cloth: 0x224466 } }, "bob");
  const other = W.call("create", { id: "b", components: { book: { src: PDF, pages: 9, who: "leader" } }, place: { at: [4, 0] } }, "bob");
  return [named.ok && gone.ok && own.ok && code(vic) === "rights" && cloth.ok && code(other) === "shape", [named, gone, own, vic, cloth, other].map(why)]; });
await C("R9", "a use that did something else than turn it can't be undone and done again once its reaction is gone", () => {
  const { W, use } = shelf({}, { light: { intensity: 1 }, reactions: { next: { kind: "set", component: "light", field: "intensity", value: 30 } } }), lamp = () => W.state().entities.tome.c.light.intensity;
  const lit = use({ action: "next" }), on = lamp(); W.call("delete", { id: "tome", component: "reactions" }, "bob"); const back = W.call("undo", {}, "vic");
  return [lit.ok && on === 30 && code(back) === "rights" && lamp() === 30, [why(lit), on, why(back), lamp()]]; });
await C("R10", "turning it back and forth is play: who undoes a turn and does it again is no maker of it", () => {
  const { W, use } = shelf({ open: true }); use({ action: "next" }); const back = W.call("undo", {}, "vic"), its = W.entries().findLastIndex((e: any) => e.verb === "undo" && e.actor === "vic"), again = W.call("undo", { act: its }, "vic"), by = creditsOf(W.entries(), "tome").map((p: any) => p.by);
  return [back.ok && again.ok && by.join() === "bob", { back: why(back), again: why(again), by }]; });
await C("R11", "the example book of the Create menu can be made as it is, and opens", () => {
  const { W } = shelf(), made = W.call("create", { id: "ex", components: structuredClone(EXAMPLE_BOOK), place: { at: [4, 0] } }, "bob"), open = W.call("use", { id: "ex", action: "open" }, "vic");
  return [made.ok && open.ok && W.state().entities.ex.c.book.open === true, [why(made), why(open)]]; });
S.done();
