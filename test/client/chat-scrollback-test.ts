// chat scrollback — paging history into an arrival window that has holes.
//
//   bun test/client/chat-scrollback-test.ts
//
// The join window is empty (speech is arrival-only, R 10-18; server.ts sends
// `recentChat: []`): scrollback pages the master log for admins and the
// since-arrival lines for everyone else (messages.ts). The holes below are the
// client's: lines it was never sent. Scrollback used to page from the oldest line SHOWN —
// so it jumped straight over a hole and the lines in it were never reachable
// from the browser. The contract
// now: scrolling up walks history from the present, fills the holes in seq
// order, never renders a line twice, and reaches the beginning with every
// say on screen exactly once. Also pinned (review of #243): a spoken row that
// logChat moved by t0 does not scramble the fill, the reader's view holds
// still when rows land above it, and a reconnect's new hole gets filled. And
// (its second review) a row that merged a spoken utterance's says gives every
// one of them back when it's trimmed, and a page that lands after a trim has
// restarted the walk neither moves the cursor past the new hole nor ends the
// walk. And (its third) a trim of a merged row that the walk's cursor sits
// inside restarts the walk, and a walk that ended at the present opens again
// once a trim makes history. And a re-join's catch-up that stops short of
// the last delivered seq, at its 1,000-line cap or on a page that fails,
// restarts the walk from where it stopped, never lower than a trim has
// already restarted it, and a page that fails is not the beginning.
//
// Each scenario gets a FRESH chat.js (cache-busted specifier): the paging
// cursor is module state, and one scenario's walk must not leak into another.

import { plugin } from "bun";
import { stubResolve } from "../harness/stub.ts";
const here = (f: string) => fileURLToPath(new URL(f, import.meta.url));
plugin({
  name: "chat-stubs",
  setup(b) {
    stubResolve(b, /^(\.\.?\/)+base\.js$/, () => ({ path: here("../stubs/chat-base-stub.mjs") }));
    stubResolve(b, /^(\.\.?\/)+(ui\/)?(frames|windows)\.js$/, () => ({ path: here("../stubs/chat-frames-stub.mjs") }));
    stubResolve(b, /^(\.\.?\/)+net\.js$/, () => ({ path: here("../stubs/chat-history-stub.mjs") }));
  },
});

import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { fileURLToPath } from "node:url";
import { suite } from "../gate/suite.ts";
GlobalRegistrator.register();

const { setLog, setFloored, holdNext, failNext, release, inFlight, requests } = await import("../stubs/chat-history-stub.mjs");
const { frameStub } = await import("../stubs/chat-frames-stub.mjs");
const { hear } = await import("../../shared/chat-window.js");
const { tryUntil } = await import("../gate/wait.ts");

const S = suite("chat-scrollback");
const check = (name: string, ok: unknown, detail?: unknown) => S.check(name, ok, detail);

let n = 0;
async function freshChat() {
  frameStub.el?.remove();
  const mod = await import(`../../client/lib/ui/chat.js?scenario=${++n}`);
  mod.initChat({ send: () => {}, whisper: () => {}, people: () => [{ id: "me", me: true }] });
  const logEl = frameStub.body!.querySelector("#chatlog") as HTMLElement;
  return { ...mod, logEl };
}

const rowsOf = (logEl: HTMLElement) => [...logEl.children].filter((c) => !c.classList.contains("sys")) as HTMLElement[];
const shownIn = (logEl: HTMLElement) => rowsOf(logEl).map((c) => c.querySelector(".body")?.textContent ?? "");
const num = (t: string) => +t.slice(1);
const isSorted = (xs: string[]) => xs.every((x, i) => !i || num(xs[i - 1]) < num(x));
// happy-dom has no layout, so give a log one: every row 20px tall, stacked in DOM order, the log a `view`-px window at
// viewport y=LOG_TOP scrolled by scrollTop, clamped to its content as a browser does when `clamp`. offsetTop stays 0 (as
// in happy-dom): measuring with it is the bug. Each call layers over the getBoundingClientRect before it; restore() puts
// that one back. `scroll` sets the position without the clamp, as a reader's own scrolling would land.
const LOG_TOP = 100, ROW = 20;
function fakeLayout(el: HTMLElement, view: number, { clamp = false } = {}) {
  const height = () => el.children.length * ROW;
  let scroll = 0;
  Object.defineProperty(el, "scrollTop", { get: () => scroll,
    set: (v) => { scroll = clamp ? Math.max(0, Math.min(v, height() - view)) : v; }, configurable: true });
  Object.defineProperty(el, "scrollHeight", { get: height, configurable: true });
  Object.defineProperty(el, "clientHeight", { get: () => view, configurable: true });
  const under = Element.prototype.getBoundingClientRect;
  Element.prototype.getBoundingClientRect = function (this: Element) {
    if (this === el) return { top: LOG_TOP, bottom: LOG_TOP + view, height: view } as DOMRect;
    if (this.parentElement === el) {
      const top = LOG_TOP + [...el.children].indexOf(this) * ROW - scroll;
      return { top, bottom: top + ROW, height: ROW } as DOMRect;
    }
    return under.call(this);
  };
  return { get scroll() { return scroll; }, set scroll(v: number) { scroll = v; },
    restore: () => { Element.prototype.getBoundingClientRect = under; } };
}
const settle = async () => { for (let i = 0; i < 8; i++) await new Promise((r) => setImmediate(r)); };   // the stub answers at once; let the async pass finish
const scrollUp = async (logEl: HTMLElement) => { logEl.dispatchEvent(new Event("scroll")); await settle(); };
const scrollToTop = async (logEl: HTMLElement) => {
  for (let i = 0; i < 30 && !logEl.textContent!.includes("beginning of this world"); i++) await scrollUp(logEl);
};
const say = (seq: number, actor: string, ts: number) => ({ seq, ts, actor, verb: "say", args: { text: `#${seq}` } });
const windowOf = (entries: any[]) => {
  const st: any = {};
  for (const e of entries) hear(st, { actor: e.actor, text: e.args.text, ts: e.ts, seq: e.seq });
  return st.recentChat as { actor: string; text: string; ts: number; seq: number }[];
};
// no row grouped ("cont", name hidden) under a different speaker
const groupedOk = (rows: HTMLElement[]) => rows.every((c, i) =>
  !c.classList.contains("cont") || rows[i - 1]?.dataset.author === c.dataset.author);

// Yesterday someone said two things, with one regular's line between them;
// today the regulars talked a lot. The window keeps both of that participant's lines (now
// adjacent, so the second is grouped under the first's name) and trims the
// regular's line out from between them. 200 says, text = "#<seq>".
const day: any[] = [];
{
  const t0 = Date.now() - 86_400_000;
  const speak = (actor: string) => day.push(say(day.length + 1, actor, t0 + (day.length + 1) * 30_000));
  for (let i = 0; i < 20; i++) speak(i % 2 ? "cairn" : "mythos");
  speak("member"); speak("cairn"); speak("member");
  for (let i = 0; i < 177; i++) speak(["cairn", "mythos", "apricot"][i % 3]);
}
const all = day.map((e) => e.args.text);

console.log("someone hidden, in scrollback");
{
  const { bus } = await import("../stubs/chat-base-stub.mjs") as any;
  const H = await import("../../client/lib/hidden.js") as any;
  const { logChat, logEl } = await freshChat();
  // the history says who spoke by identity: `old-name` is what the hidden person was called when hidden
  const lines = Array.from({ length: 45 }, (_, i) => ({ ...say(i + 1, i < 41 ? "new-name" : "cairn", i), by: i < 41 ? "u-pest" : "u-cairn" }));
  setLog(lines);
  logChat("new-name", "#99", "", { seq: 99, ts: 99 });
  H.setHidden("u-pest", "hide", true, "old-name"); H.useIdentities((n: string) => (n === "new-name" ? "u-pest" : null)); bus.emit("hidden");
  const row99 = rowsOf(logEl)[0].classList.contains("filtered");
  await scrollToTop(logEl);
  const visible = () => rowsOf(logEl).filter((c) => !c.classList.contains("filtered")).map((c) => c.querySelector(".body")?.textContent);
  check("a hidden person's lines go from the chat, stay out of its history whatever they are called now, and a page of nothing else doesn't end the walk",
    row99 && JSON.stringify(visible()) === JSON.stringify(["#42", "#43", "#44", "#45"]) && logEl.textContent!.includes("beginning of this world"), visible());
  H.setHidden("u-pest", "hide", false, "old-name"); bus.emit("hidden");
  await scrollToTop(logEl);
  check("…and unhidden, what they said is there to read again", visible().includes("#99") && visible().includes("#1"), visible().slice(0, 5));
  H.useIdentities(() => null);
}

console.log("scrollback over a fair-trimmed window");
{
  const { logChat, logEl } = await freshChat();
  const win = windowOf(day);
  const seqs = win.map((m) => m.seq);
  let contiguousFrom = seqs[seqs.length - 1];
  while (seqs.includes(contiguousFrom - 1)) contiguousFrom--;
  check("precondition: the fold's window has a hole (that participant kept, regulars trimmed)",
    seqs.includes(21) && seqs.includes(23) && !seqs.includes(22) && contiguousFrom > 24, seqs.join(","));
  setLog(day);
  for (const m of win) logChat(m.actor, m.text, "", { seq: m.seq, ts: m.ts });
  const windowCont = logEl.querySelectorAll(".line.cont").length;

  await scrollUp(logEl);
  const afterOne = shownIn(logEl);
  check("first scroll-up brings back the newest trimmed line",
    afterOne.includes(`#${contiguousFrom - 1}`), `missing #${contiguousFrom - 1}`);
  check("…and does not leap past the hole to the beginning", !afterOne.includes("#1"), "jumped to #1");
  check("lines stay in seq order after a gap fill", isSorted(afterOne), afterOne.join(" "));

  await scrollToTop(logEl);
  const final = shownIn(logEl);
  check("scrolling to the top reaches the beginning", logEl.textContent!.includes("beginning of this world"));
  check("every say is on screen exactly once",
    final.length === all.length && new Set(final).size === all.length,
    `${final.length} shown, ${new Set(final).size} distinct, want ${all.length}`);
  check("…in world order", final.join(" ") === all.join(" "));
  check("precondition: the window had grouped lines to displace", windowCont > 0, `${windowCont}`);
  check("no grouped line sits under a different speaker", groupedOk(rowsOf(logEl)));
}

console.log("a spoken row moved by t0 does not scramble the fill");
{
  // window rows #90 #95 #100 (5s apart per seq, all recent), the rest trimmed;
  // then a live spoken #101 whose speech BEGAN before #95 — logChat slots it
  // above #95 and #100, so the screen reads 90, 101, 95, 100
  const { logChat, logEl } = await freshChat();
  const now = Date.now();
  const tsOf = (s: number) => now - (101 - s) * 5_000;
  const log = [];
  for (let s = 80; s <= 100; s++) log.push(say(s, s % 2 ? "cairn" : "mythos", tsOf(s)));
  log.push(say(101, "apricot", now));
  setLog(log);
  for (const s of [90, 95, 100]) logChat(log[s - 80].actor, `#${s}`, "", { seq: s, ts: tsOf(s) });
  logChat("apricot", "#101", "agent", { seq: 101, ts: now, spoken: true, utt: 1, t0: tsOf(93) });
  check("precondition: the spoken row sits above older rows",
    shownIn(logEl).join(" ") === "#90 #101 #95 #100", shownIn(logEl).join(" "));
  await scrollToTop(logEl);
  const rest = shownIn(logEl).filter((t) => t !== "#101");
  check("every non-spoken row is in seq order around it", isSorted(rest), shownIn(logEl).join(" "));
  check("…and all of 80–100 arrived once", rest.length === 21 && new Set(rest).size === 21, `${rest.length}`);
}

console.log("the reader's view holds still while rows land above it");
{
  const { logChat, logEl } = await freshChat();
  const lay = fakeLayout(logEl, 200);
  try {
    const win = windowOf(day);
    setLog(day);
    for (const m of win) logChat(m.actor, m.text, "", { seq: m.seq, ts: m.ts });
    // scrolled a little: rows #21 and #23 are above the view, the reader is
    // looking at the third row; the first page lands between #23 and it
    lay.scroll = 50;
    const reading = rowsOf(logEl)[2];
    const was = reading.getBoundingClientRect().top;
    await scrollUp(logEl);
    const added = shownIn(logEl).length - win.length;
    check("precondition: the fill landed above the row being read",
      added > 0 && [...logEl.children].indexOf(reading) > 2, `${added} added`);
    check("the row being read did not move on screen",
      reading.getBoundingClientRect().top === was, `${was} → ${reading.getBoundingClientRect().top}`);
  } finally { lay.restore(); }
}

console.log("a reconnect's new window does not leave a hole");
{
  // the reader scrolled all the way back, the socket dropped after #200, and
  // 60 more says happened before the re-join. The new window is trimmed the
  // same fair way, so some of #201–#260 are not in it.
  const { logChat, logEl, resyncChatAfter } = await freshChat();
  setLog(day);
  for (const m of windowOf(day)) logChat(m.actor, m.text, "", { seq: m.seq, ts: m.ts });
  await scrollToTop(logEl);
  const later = [...day];
  const t1 = Date.now();
  for (let s = 201; s <= 260; s++) later.push(say(s, s % 4 ? "cairn" : "visitor2", t1 + s * 1000));
  setLog(later);
  const win2 = windowOf(later);
  const missing = later.filter((e) => e.seq > 200 && !win2.some((m) => m.seq === e.seq)).length;
  check("precondition: the re-join window misses some of what was said", missing > 0, `${missing}`);
  // what net.js does on a re-join: resync from the last delivered seq, then
  // the realizer replays the new window (order between them is not promised)
  const pending = resyncChatAfter(200);
  for (const m of win2) logChat(m.actor, m.text, "", { seq: m.seq, ts: m.ts });
  await pending; await settle();
  const final = shownIn(logEl);
  const want = later.map((e) => e.args.text);
  check("every say, old and new, is on screen exactly once",
    final.length === want.length && new Set(final).size === want.length, `${final.length} of ${want.length}`);
  check("…in world order", final.join(" ") === want.join(" "));
  check("a first join (nothing on screen) resyncs nothing", await (async () => {
    const { logEl: el2, resyncChatAfter: r2 } = await freshChat();
    await r2(5); await settle();
    return shownIn(el2).length === 0;
  })());
}

console.log("lines the log trimmed off the top come back when paging");
{
  // 600 says arrive live (#601–#1200); the log keeps 400 rows, so #601–#800
  // are trimmed from the top. They are history now, not "already shown":
  // scrolling up must page them back in, in order, between #600 and #801.
  // Someone spoke once at #650; the fair window keeps that line, so a
  // re-join's window replay offers #650 again after it was trimmed.
  const { logChat, logEl } = await freshChat();
  const t0 = Date.now() - 3_600_000;
  const log: any[] = [];
  for (let s = 1; s <= 1200; s++) log.push(say(s, s === 650 ? "member" : s % 2 ? "cairn" : "mythos", t0 + s * 1000));
  setLog(log);
  for (const e of log.slice(600)) logChat(e.actor, e.args.text, "", { seq: e.seq, ts: e.ts });
  check("precondition: the log trimmed to #801–#1200", shownIn(logEl)[0] === "#801" && rowsOf(logEl).length === 400,
    `${shownIn(logEl)[0]}, ${rowsOf(logEl).length} rows`);
  const win = windowOf(log);
  check("precondition: the re-join window holds the trimmed #650", win.some((m) => m.seq === 650));
  for (const m of win) logChat(m.actor, m.text, "", { seq: m.seq, ts: m.ts });
  check("a trimmed line replayed by a re-join window is not appended at the bottom",
    shownIn(logEl).at(-1) === "#1200" && !shownIn(logEl).includes("#650"), shownIn(logEl).slice(-3).join(" "));
  await scrollUp(logEl);
  const afterOne = shownIn(logEl);
  check("the first scroll-up brings back the newest trimmed line", afterOne.includes("#800"), afterOne.slice(0, 3).join(" "));
  check("…and nothing older than the trimmed lines", !afterOne.includes("#600"), afterOne.slice(0, 3).join(" "));
  await scrollToTop(logEl);
  const final = shownIn(logEl);
  const want = log.map((e) => e.args.text);
  check("every say comes back exactly once, in world order",
    final.length === want.length && final.join(" ") === want.join(" "),
    `${final.length} of ${want.length}; ${final.slice(598, 603).join(" ")}`);
}

console.log("a trim after paging does not strand the walk below a new hole");
{
  // the reader paged back to the beginning, then live talk trimmed the log
  // down to 400 again — taking the paged rows with it. The walk's cursor
  // sits at the beginning; the next scroll-up must start over from the
  // present rather than declare the world exhausted.
  const { logChat, logEl } = await freshChat();
  const t0 = Date.now() - 3_600_000;
  const log: any[] = [];
  for (let s = 1; s <= 450; s++) log.push(say(s, s % 2 ? "cairn" : "mythos", t0 + s * 1000));
  setLog(log);
  for (const e of log.slice(400)) logChat(e.actor, e.args.text, "", { seq: e.seq, ts: e.ts });
  await scrollToTop(logEl);
  check("precondition: paged to the beginning", shownIn(logEl).length === 450);
  const more: any[] = [];
  for (let s = 451; s <= 470; s++) more.push(say(s, "cairn", t0 + s * 1000));
  setLog([...log, ...more]);
  for (const e of more) logChat(e.actor, e.args.text, "", { seq: e.seq, ts: e.ts });
  check("precondition: the live lines trimmed the paged rows away", shownIn(logEl)[0] === "#71", shownIn(logEl)[0]);
  await scrollToTop(logEl);
  const final = shownIn(logEl);
  check("scrolling up again refills them, once each, in order",
    final.length === 470 && isSorted(final) && final[0] === "#1", `${final.length}, first ${final[0]}`);
}

console.log("a reader following the bottom keeps following through a re-join fill");
{
  // the same fixed layout with a browser's clamping: a 60-row view (1200px) over 20px rows. The reader is
  // at the end when the socket drops; the re-join's resync lands rows BELOW
  // the first visible row, which the pin holds still — pushing the newest
  // lines below the fold. A reader who was following must still be.
  const { logChat, logEl, resyncChatAfter } = await freshChat();
  const VIEW = 1200;
  const lay = fakeLayout(logEl, VIEW, { clamp: true });
  let lay2: ReturnType<typeof fakeLayout> | undefined;
  try {
    const t0 = Date.now() - 3_600_000;
    const log: any[] = [];
    for (let s = 1; s <= 300; s++) log.push(say(s, s % 2 ? "cairn" : "mythos", t0 + s * 1000));
    setLog(log);
    for (const e of log.slice(0, 200)) logChat(e.actor, e.args.text, "", { seq: e.seq, ts: e.ts });
    logEl.scrollTop = 1e9;                           // clamped: the reader is at the end
    const gap = () => logEl.scrollHeight - logEl.scrollTop - logEl.clientHeight;
    check("precondition: the reader is at the bottom", gap() === 0, `${gap()}px`);
    await resyncChatAfter(200); await settle();
    check("precondition: the fill landed below the view", shownIn(logEl).length === 300, `${shownIn(logEl).length}`);
    check("the reader is still at the bottom after the fill", gap() < 1, `${gap()}px above the end`);

    // …and a reader who had scrolled away is NOT yanked down
    const { logChat: lc2, logEl: el2, resyncChatAfter: r2 } = await freshChat();
    lay2 = fakeLayout(el2, VIEW, { clamp: true });
    for (const e of log.slice(0, 200)) lc2(e.actor, e.args.text, "", { seq: e.seq, ts: e.ts });
    lay2.scroll = 1000;                              // reading mid-log
    const reading = rowsOf(el2).find((c) => c.getBoundingClientRect().bottom > LOG_TOP)!;
    const was = reading.getBoundingClientRect().top;
    await r2(200); await settle();
    check("a reader scrolled up stays on the row they were reading",
      reading.getBoundingClientRect().top === was && lay2.scroll === 1000, `${was} → ${reading.getBoundingClientRect().top}`);
  } finally { lay2?.restore(); lay.restore(); }
}

const voices = ["cairn", "mythos", "apricot"];

console.log("a row that merged a spoken utterance gives back all of it when trimmed");
{
  // one utterance aired as three says, #501–#503 under the same utt, which
  // logChat merges into one row, and an aside with no seq merges after them.
  // 400 later says trim that row, and only it, off the top: all three of its
  // says are history again, and a live replay of the last one isn't appended
  // under the newer talk.
  const { logChat, logEl } = await freshChat();
  const t0 = Date.now() - 1_000_000;
  const ava = (s: number) => s >= 501 && s <= 503;
  const log = Array.from({ length: 903 }, (_, i) => say(i + 1, ava(i + 1) ? "ava" : voices[(i + 1) % 3], t0 + (i + 1) * 1000));
  setLog(log);
  for (const s of [501, 502, 503]) logChat("ava", `#${s}`, "agent", { seq: s, ts: log[s - 1].ts, spoken: true, utt: 7 });
  logChat("ava", "(aside)", "agent", { spoken: true, utt: 7 });
  check("precondition: the three says and the aside share one row",
    rowsOf(logEl).length === 1 && shownIn(logEl)[0] === "#501 #502 #503 (aside)", shownIn(logEl).join(" | "));
  check("the row keeps the three says' seqs, and the seq-less aside adds none",
    rowsOf(logEl)[0].dataset.seqs === "501,502,503", String(rowsOf(logEl)[0].dataset.seqs));
  for (const e of log.slice(503)) logChat(e.actor, e.args.text, "", { seq: e.seq, ts: e.ts });
  check("precondition: the merged row, and only it, was trimmed off the top",
    shownIn(logEl)[0] === "#504" && rowsOf(logEl).length === 400, `${shownIn(logEl)[0]}, ${rowsOf(logEl).length} rows`);
  logChat("ava", "#503", "agent", { seq: 503, ts: log[502].ts, spoken: true, utt: 7 });
  check("a live replay of the row's last say isn't appended under the newer talk",
    shownIn(logEl).at(-1) === "#903" && rowsOf(logEl).length === 400, `${shownIn(logEl).at(-1)}, ${rowsOf(logEl).length} rows`);
  await scrollUp(logEl);
  const back = shownIn(logEl);
  check("paging brings back all three of the trimmed row's says", ["#501", "#502", "#503"].every((s) => back.includes(s)),
    back.slice(0, 8).join(" "));
  check("…in world order", isSorted(back), back.slice(0, 8).join(" "));
}

console.log("a trim of a merged row that the walk's cursor sits inside restarts the walk");
{
  // #500 and #501 are one utterance, merged into one row at the top of the
  // log, and #502–#506 are missing below it. One scroll-up walks down from the
  // present to the page that ends at #501 and slots #502–#506 in, so the
  // walk's cursor is #501, inside the merged row. A live line then trims that
  // row alone. #501 is at the cursor, a seq the walk has passed, so the walk
  // starts over, or #501 would never be paged back.
  const { logChat, logEl } = await freshChat();
  const t0 = Date.now() - 1_000_000;
  const log = Array.from({ length: 901 }, (_, i) => say(i + 1, i + 1 === 500 || i + 1 === 501 ? "ava" : voices[(i + 1) % 3], t0 + (i + 1) * 1000));
  setLog(log.slice(0, 900));
  for (const s of [500, 501]) logChat("ava", `#${s}`, "agent", { seq: s, ts: log[s - 1].ts, spoken: true, utt: 9 });
  for (const e of log.slice(506, 900)) logChat(e.actor, e.args.text, "", { seq: e.seq, ts: e.ts });
  await scrollUp(logEl);
  check("precondition: one scroll-up slotted #502–#506 in below the merged row",
    shownIn(logEl)[0] === "#500 #501" && shownIn(logEl)[1] === "#502" && rowsOf(logEl).length === 400,
    `${shownIn(logEl).slice(0, 3).join(" | ")}, ${rowsOf(logEl).length} rows`);
  setLog(log);
  logChat(log[900].actor, "#901", "", { seq: 901, ts: log[900].ts });
  check("precondition: the live line trimmed the merged row alone",
    shownIn(logEl)[0] === "#502" && rowsOf(logEl).length === 400, `${shownIn(logEl)[0]}, ${rowsOf(logEl).length} rows`);
  await scrollToTop(logEl);
  const final = shownIn(logEl);
  check("scrolling up brings both of its says back: every say once, in order",
    final.length === 901 && isSorted(final) && final.includes("#500") && final.includes("#501"),
    `${final.length}, first ${final.slice(0, 3).join(" ")}`);
}

console.log("a walk that stops at the reader's arrival floor says so (G3-028)");
{
  // a reader without read-back arrived after earlier talk: the server answers an empty page marked floored
  const { logEl } = await freshChat();
  setLog([say(1, voices[1], Date.now() - 9_000), say(2, voices[2], Date.now() - 8_000)]); setFloored(true);
  for (let i = 0; i < 10 && !/where you arrived|beginning of this world/.test(logEl.textContent!); i++) await scrollUp(logEl);
  check("setup: the floored walk read its lines before it ended", /#1/.test(logEl.textContent!) && /#2/.test(logEl.textContent!), logEl.textContent?.slice(0, 160));
  check("a floored walk ends where the reader arrived, not at the beginning of the world",
    logEl.textContent!.includes("— this is where you arrived. Earlier speech isn't shown. —") && !logEl.textContent!.includes("beginning of this world"), logEl.textContent?.slice(0, 160));
}

console.log("the welcome note promises only history the reader can page back to");
{
  // a floored arrival with nothing readable before it (server: chatTotal 0, floored); a reader with no floor in a silent world
  const notes = async (o: object) => { const { noteHistoryContext, logEl } = await freshChat(); noteHistoryContext(o);
    return [...logEl.querySelectorAll(".hist-note")].map((n) => n.textContent).join("|"); };
  const floored = await notes({ total: 0, shown: 0, floored: true }), silent = await notes({ total: 0, shown: 0, floored: false });
  check("the welcome note says earlier speech isn't shown to a floored arrival, and never says scroll up when nothing is readable",
    floored === "Earlier speech, from before you arrived, isn't shown." && silent === "", { floored, silent });
  // #546: on a WS reconnect the server resets arrivedSeq (total: 0, shown: 0, floored: true); lines already in the DOM must not get a fresh "before you arrived" banner above them,
  // and if readChat was revoked while disconnected any stale "Scroll up for earlier." banner is cleared
  { const { logChat, noteHistoryContext, logEl } = await freshChat();
    noteHistoryContext({ total: 10, shown: 0, floored: false });   // initial unfloored banner
    logChat("cairn", "already here", "", { seq: 10000, ts: Date.now() - 5000 });
    logChat("cairn", "still here", "", { seq: 11000, ts: Date.now() - 4000 });
    noteHistoryContext({ total: 0, shown: 0, floored: true, rejoin: true });
    const afterFlooredRejoin = [...logEl.querySelectorAll(".hist-note")].map((n) => n.textContent).join("|");
    noteHistoryContext({ total: 10, shown: 0, floored: false, rejoin: true });
    const afterOwnerRejoin = [...logEl.querySelectorAll(".hist-note")].map((n) => n.textContent).join("|");
    noteHistoryContext({ total: 2, shown: 0, floored: false, rejoin: true });
    const afterAllVisible = [...logEl.querySelectorAll(".hist-note")].map((n) => n.textContent).join("|");
    check("a reconnect drops stale scrollback prompts on floored rejoin, counts rendered lines on unfloored rejoin, and hides when total <= rendered",
      afterFlooredRejoin === "" && afterOwnerRejoin === "showing 2 of 10 messages. Scroll up for earlier." && afterAllVisible === "",
      { afterFlooredRejoin, afterOwnerRejoin, afterAllVisible }); }
}

console.log("a walk that ended at the present opens again once a trim makes history");
{
  // the reader scrolls up before anyone has said anything, so the walk's
  // first page is empty and it ends at the present. 401 says later, a live
  // line has trimmed #1 off the top: that is history now, and scrolling up
  // must bring it back.
  const { logChat, logEl } = await freshChat();
  const t0 = Date.now() - 500_000;
  const log = Array.from({ length: 401 }, (_, i) => say(i + 1, voices[(i + 1) % 3], t0 + (i + 1) * 1000));
  setLog([]);
  await scrollUp(logEl);
  check("precondition: the empty world's first page ended the walk", logEl.textContent!.includes("beginning of this world"));
  setLog(log);
  for (const e of log) logChat(e.actor, e.args.text, "", { seq: e.seq, ts: e.ts });
  check("precondition: the trim took #1 off the top", shownIn(logEl)[0] === "#2" && rowsOf(logEl).length === 400,
    `${shownIn(logEl)[0]}, ${rowsOf(logEl).length} rows`);
  await scrollUp(logEl);
  const shown = shownIn(logEl);
  check("scrolling up brings #1 back: every say once, in order",
    shown[0] === "#1" && shown.length === 401 && isSorted(shown), `${shown[0]}, ${shown.length}`);
}

console.log("…and so does one whose end marker /clear took away (trimLog's cursor-null branch, G4-049)");
{
  // as above, but /clear empties the log, end marker and all, without reopening the walk. The end marker is then
  // never trimmed, so only trimLog's own "a walk that ended at the present has passed everything" can reopen it
  const { logChat, logEl } = await freshChat();
  const t0 = Date.now() - 500_000;
  const log = Array.from({ length: 401 }, (_, i) => say(i + 1, voices[(i + 1) % 3], t0 + (i + 1) * 1000));
  setLog([]);
  await scrollUp(logEl);
  check("precondition: the empty world's first page ended the walk", logEl.textContent!.includes("beginning of this world"));
  const inp = frameStub.body!.querySelector("#chatline") as HTMLInputElement;
  inp.value = "/clear"; inp.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  check("precondition: /clear took the end marker with it", logEl.children.length === 0 && !logEl.textContent!.includes("beginning"), logEl.textContent);
  setLog(log);
  for (const e of log) logChat(e.actor, e.args.text, "", { seq: e.seq, ts: e.ts });
  check("precondition: the trim took #1 off the top", shownIn(logEl)[0] === "#2" && rowsOf(logEl).length === 400,
    `${shownIn(logEl)[0]}, ${rowsOf(logEl).length} rows`);
  await scrollUp(logEl);
  const shown = shownIn(logEl);
  check("scrolling up brings #1 back after a /clear: every say once, in order",
    shown[0] === "#1" && shown.length === 401 && isSorted(shown), `${shown[0]}, ${shown.length}`);
}

console.log("a trim while a page is in flight does not send the walk past the new hole");
{
  // #601–#1000 arrive live, and one scroll-up pages #561–#600 in on top. The
  // next page (#521–#560) is in flight when a live line trims the top rows,
  // #561–#601 among them, so the walk restarts. The page that lands after
  // that must not set the cursor below the hole it just left.
  const { logChat, logEl } = await freshChat();
  const t0 = Date.now() - 1_100_000;
  const log = Array.from({ length: 1001 }, (_, i) => say(i + 1, voices[(i + 1) % 3], t0 + (i + 1) * 1000));
  setLog(log.slice(0, 1000));
  for (const e of log.slice(600, 1000)) logChat(e.actor, e.args.text, "", { seq: e.seq, ts: e.ts });
  await scrollUp(logEl);
  check("precondition: one scroll-up paged #561–#600 in on top",
    shownIn(logEl)[0] === "#561" && rowsOf(logEl).length === 440, `${shownIn(logEl)[0]}, ${rowsOf(logEl).length} rows`);
  holdNext();
  logEl.dispatchEvent(new Event("scroll"));
  await tryUntil("the next page is asked for", inFlight, { ms: 2000, step: 1 });
  check("precondition: the next page is in flight", inFlight());
  setLog(log);
  logChat(log[1000].actor, "#1001", "", { seq: 1001, ts: log[1000].ts });
  check("precondition: the live line trimmed #561–#601", shownIn(logEl)[0] === "#602", shownIn(logEl)[0]);
  release(); await settle();
  for (let i = 0; i < 4; i++) await scrollUp(logEl);
  const shown = shownIn(logEl);
  const missing = log.filter((e) => e.seq >= 481 && !shown.includes(e.args.text)).map((e) => e.seq);
  check("every say from #481 to #1001 is back on screen", !missing.length,
    `${missing.length} missing, #${missing[0]}–#${missing.at(-1)}`);
  check("…once each, in world order", isSorted(shown) && new Set(shown).size === shown.length);
}

console.log("a page that lands after a trim restarted the walk does not end it");
{
  // the walk has paged down to #1, the first say there is, and its next page
  // (before #1, which will come back empty) is in flight when a live line
  // trims #1–#41 off the top. That empty page belongs to the old walk: it
  // must not declare the beginning reached while #1–#41 are history again.
  const { logChat, logEl } = await freshChat();
  const t0 = Date.now() - 600_000;
  const log = Array.from({ length: 441 }, (_, i) => say(i + 1, voices[(i + 1) % 3], t0 + (i + 1) * 1000));
  setLog(log.slice(0, 440));
  for (const e of log.slice(40, 440)) logChat(e.actor, e.args.text, "", { seq: e.seq, ts: e.ts });
  await scrollUp(logEl);
  check("precondition: one scroll-up paged #1–#40 in on top",
    shownIn(logEl)[0] === "#1" && rowsOf(logEl).length === 440, `${shownIn(logEl)[0]}, ${rowsOf(logEl).length} rows`);
  holdNext();
  logEl.dispatchEvent(new Event("scroll"));
  await tryUntil("the page before #1 is asked for", inFlight, { ms: 2000, step: 1 });
  check("precondition: the page before #1 is in flight", inFlight());
  setLog(log);
  logChat(log[440].actor, "#441", "", { seq: 441, ts: log[440].ts });
  check("precondition: the live line trimmed #1–#41", shownIn(logEl)[0] === "#42", shownIn(logEl)[0]);
  release(); await settle();
  check("the old walk's empty page doesn't declare the beginning", !logEl.textContent!.includes("beginning of this world"));
  check("…and the same scroll-up walks on from the restart, bringing back #2–#41",
    shownIn(logEl)[0] === "#2" && rowsOf(logEl).length === 440, `${shownIn(logEl)[0]}, ${rowsOf(logEl).length} rows`);
  await scrollToTop(logEl);
  const final = shownIn(logEl);
  check("scrolling up brings #1–#41 back: every say once, in order",
    final.length === 441 && isSorted(final) && final[0] === "#1", `${final.length}, first ${final[0]}`);
}

// ------------------------------------------------- a catch-up that stops short
//
// The socket drops after #200 (day's last say) and `missed` more says follow.
// The re-join replays its new window and catches up from #200, newest first,
// 25 pages of 40 at most. Whatever the catch-up doesn't fetch is the walk's to
// bring back, wherever the walk stood before the drop.
const END = "— the beginning of this world —";
const endMarkers = (logEl: HTMLElement) => [...logEl.children].filter((c) => c.textContent === END).length;
// scroll until three scrolls in a row land nothing, not stopping at an end
// marker, so a stale one shows as a second marker rather than an early stop
async function scrollAll(logEl: HTMLElement, max = 80) {
  for (let i = 0, still = 0; i < max && still < 3; i++) {
    const was = rowsOf(logEl).length;
    await scrollUp(logEl);
    still = rowsOf(logEl).length === was ? still + 1 : 0;
  }
}
async function dropAndCatchUp(walk: "beginning" | "one page" | "unmoved", missed: number, failPage?: number) {
  const chat = await freshChat();
  const { logChat, logEl, resyncChatAfter } = chat;
  setLog(day);
  for (const m of windowOf(day)) logChat(m.actor, m.text, "", { seq: m.seq, ts: m.ts });
  if (walk === "beginning") await scrollToTop(logEl);
  if (walk === "one page") await scrollUp(logEl);
  const atBeginning = endMarkers(logEl) === 1;
  const later = [...day];
  const t1 = Date.now() - 3_600_000;
  for (let s = 201; s <= 200 + missed; s++) later.push(say(s, s % 2 ? "cairn" : "mythos", t1 + s * 1000));
  setLog(later);
  if (failPage !== undefined) failNext(failPage);
  // what net.js does on a re-join: the catch-up's first page goes out, and
  // the realizer replays the new window while it is on its way
  const pending = resyncChatAfter(200);
  for (const m of windowOf(later)) logChat(m.actor, m.text, "", { seq: m.seq, ts: m.ts });
  const threw = await pending.then(() => false, () => true);
  await settle();
  const missing = (from: number, to: number) => {
    const shown = new Set(shownIn(logEl));
    return later.filter((e) => e.seq >= from && e.seq <= to && !shown.has(e.args.text)).map((e) => e.seq);
  };
  return { ...chat, later, atBeginning, threw, missing };
}
const range = (xs: number[]) => xs.length ? `${xs.length} missing, #${xs[0]}–#${xs.at(-1)}` : "none missing";
const wholeOnce = (logEl: HTMLElement, later: any[]) => {
  const final = shownIn(logEl);
  return { ok: final.length === later.length && final.join(" ") === later.map((e) => e.args.text).join(" "),
    detail: `${final.length} of ${later.length} shown` };
};

console.log("a catch-up past its 1,000 lines leaves the rest to the walk");
for (const walk of ["beginning", "one page", "unmoved"] as const) {
  // 1,100 missed: the catch-up fetches #301–#1300 and stops at its cap
  const { logEl, later, atBeginning, missing } = await dropAndCatchUp(walk, 1100);
  check(`precondition (walk ${walk}): ${walk === "beginning" ? "the walk had ended" : "the walk had not ended"}`,
    atBeginning === (walk === "beginning"));
  check(`precondition (walk ${walk}): the catch-up stopped at its cap, short of #201–#300`,
    missing(201, 300).length === 100 && !missing(301, 1300).length, range(missing(201, 1300)));
  await scrollAll(logEl);
  const { ok, detail } = wholeOnce(logEl, later);
  check(`walk ${walk}: scrolling up brings back every say once, in world order`, ok, `${detail}; ${range(missing(1, 1300))}`);
  check(`walk ${walk}: …and the walk ends once, with one end marker`, endMarkers(logEl) === 1, `${endMarkers(logEl)} markers`);
}

console.log("a catch-up that fetched everything leaves a finished walk finished");
{
  // 900 missed: the catch-up gets back to #200 on its own, so nothing is
  // left for the walk, and a walk that had ended stays ended
  const { logEl, later, atBeginning, missing } = await dropAndCatchUp("beginning", 900);
  check("precondition: the walk had ended", atBeginning);
  check("the catch-up fetched every missed say", !missing(201, 1100).length, range(missing(201, 1100)));
  const asked = requests.length;
  await scrollUp(logEl);
  check("a scroll-up asks for nothing more", requests.length === asked, `${requests.length - asked} requests`);
  check("…and the end marker stays, once", endMarkers(logEl) === 1, `${endMarkers(logEl)} markers`);
  check("every say is on screen once, in world order", wholeOnce(logEl, later).ok, wholeOnce(logEl, later).detail);
}

console.log("a catch-up whose page fails leaves the rest to the walk");
for (const [label, missed, failPage] of [["its first page", 60, 0], ["its second page", 200, 1]] as const) {
  // the walk had ended at the beginning, the hardest case: on its own it
  // never asks again
  const { logEl, later, threw, missing } = await dropAndCatchUp("beginning", missed, failPage);
  check(`${label} fails: the catch-up settles without rejecting`, !threw);
  check(`precondition (${label}): some of what was missed isn't on screen`, missing(201, 200 + missed).length > 0,
    range(missing(201, 200 + missed)));
  await scrollAll(logEl);
  const { ok, detail } = wholeOnce(logEl, later);
  check(`${label} fails: scrolling up brings back every say once, in world order`, ok,
    `${detail}; ${range(missing(1, 200 + missed))}`);
  check(`${label} fails: …and the walk ends once`, endMarkers(logEl) === 1, `${endMarkers(logEl)} markers`);
}

console.log("a page that fails while scrolling up isn't the beginning");
{
  // control for loadOlder's catch: a rejected page leaves the walk where it
  // was, and the next scroll-up asks again
  const { logChat, logEl } = await freshChat();
  setLog(day);
  for (const m of windowOf(day)) logChat(m.actor, m.text, "", { seq: m.seq, ts: m.ts });
  const before = shownIn(logEl).length;
  failNext();
  await scrollUp(logEl);
  check("the failed scroll-up shows no end marker", endMarkers(logEl) === 0);
  check("…and lands nothing", shownIn(logEl).length === before, `${shownIn(logEl).length} of ${before}`);
  await scrollAll(logEl);
  check("the next scroll-ups walk on to the beginning: every say once, in order",
    wholeOnce(logEl, day).ok && endMarkers(logEl) === 1, wholeOnce(logEl, day).detail);
}

console.log("a trim during the catch-up keeps what it trimmed in the walk's reach");
{
  // The walk had ended at the beginning; 1,100 were missed. The catch-up's
  // 25th page (#301–#340) is in flight when a live line trims the log to
  // 400 rows, taking #1–#200 and the catch-up's oldest rows (#341–#901) off
  // the top. The trim restarts the walk from the present. When the catch-up
  // then stops at its cap, its own restart (from #301) must not move the
  // walk's start down past #341–#901, or nothing would bring them back.
  const { logChat, logEl, resyncChatAfter } = await freshChat();
  setLog(day);
  for (const m of windowOf(day)) logChat(m.actor, m.text, "", { seq: m.seq, ts: m.ts });
  await scrollToTop(logEl);
  const later = [...day];
  const t1 = Date.now() - 3_600_000;
  for (let s = 201; s <= 1300; s++) later.push(say(s, s % 2 ? "cairn" : "mythos", t1 + s * 1000));
  setLog(later);
  holdNext(24);
  const pending = resyncChatAfter(200);
  for (const m of windowOf(later)) logChat(m.actor, m.text, "", { seq: m.seq, ts: m.ts });
  await tryUntil("a page is in flight", inFlight, { ms: 2000, step: 1 });
  check("precondition: the catch-up's 25th page is in flight", inFlight() && requests.length === 25, `${requests.length} requests`);
  later.push(say(1301, "cairn", Date.now()));
  logChat("cairn", "#1301", "", { seq: 1301, ts: Date.now() });
  check("precondition: the live line trimmed #1–#200 and #341–#901",
    shownIn(logEl)[0] === "#902" && rowsOf(logEl).length === 400, `${shownIn(logEl)[0]}, ${rowsOf(logEl).length} rows`);
  release(); await pending; await settle();
  await scrollAll(logEl);
  const { ok, detail } = wholeOnce(logEl, later);
  check("scrolling up brings back every say once, in world order", ok, detail);
}

console.log("a catch-up's restart doesn't move a walk that stands higher down");
{
  // The walk had never moved; 1,100 were missed. The catch-up's first page is
  // held while the window replays and a scroll-up walks back from the present
  // to the first line the window lacks, above #1200. Its 20th page (#501–#540)
  // is then held while a live line trims the log to 400 rows: #541–#901 go,
  // all below the walk's cursor, so the trim restarts nothing. When the
  // catch-up stops at its cap, its restart from #301 must leave the cursor
  // where the walk stands, or #541–#901 would sit above it with nothing to
  // bring them back.
  const { logChat, logEl, resyncChatAfter } = await freshChat();
  setLog(day);
  for (const m of windowOf(day)) logChat(m.actor, m.text, "", { seq: m.seq, ts: m.ts });
  const later = [...day];
  const t1 = Date.now() - 3_600_000;
  for (let s = 201; s <= 1300; s++) later.push(say(s, s % 2 ? "cairn" : "mythos", t1 + s * 1000));
  setLog(later);
  holdNext(0);
  const pending = resyncChatAfter(200);
  for (const m of windowOf(later)) logChat(m.actor, m.text, "", { seq: m.seq, ts: m.ts });
  await tryUntil("a page is in flight", inFlight, { ms: 2000, step: 1 });
  check("precondition: the catch-up's first page is in flight", inFlight() && requests.length === 1, `${requests.length} requests`);
  await scrollUp(logEl);
  const walkedTo = Math.min(...shownIn(logEl).map(num).filter((s) => s > 200)), asked = requests.length;
  check("precondition: one scroll-up walked back from the present, staying above #1200",
    walkedTo > 1200 && asked >= 2, `walked to #${walkedTo}, ${asked} requests`);
  holdNext(18);                       // the catch-up's pages 2, 3, … go out as the next requests
  release();
  await tryUntil("a page is in flight", inFlight, { ms: 2000, step: 1 });
  check("precondition: the catch-up's 20th page is in flight", inFlight() && requests.length === asked + 19,
    `${requests.length - asked} requests since the walk's`);
  later.push(say(1301, "cairn", Date.now()));
  logChat("cairn", "#1301", "", { seq: 1301, ts: Date.now() });
  check("precondition: the live line trimmed the log to #902–#1301",
    shownIn(logEl)[0] === "#902" && rowsOf(logEl).length === 400, `${shownIn(logEl)[0]}, ${rowsOf(logEl).length} rows`);
  release(); await pending; await settle();
  await scrollAll(logEl);
  const { ok, detail } = wholeOnce(logEl, later);
  check("scrolling up brings back every say once, in world order", ok, `${detail}; ${range(later.filter((e) =>
    !shownIn(logEl).includes(e.args.text)).map((e) => e.seq))}`);
}

console.log("a trim that takes the end marker alone opens the walk where it stands");
{
  // The newest 360 of 399 says arrive live and the walk pages the other 39 in
  // and ends: 399 rows and the marker. One live line trims the marker alone.
  // The walk still stands at the beginning, so the next scroll-up asks once,
  // finds nothing older, and puts the marker back.
  const { logChat, logEl } = await freshChat();
  const t0 = Date.now() - 500_000;
  const log = Array.from({ length: 400 }, (_, i) => say(i + 1, voices[(i + 1) % 3], t0 + (i + 1) * 1000));
  setLog(log.slice(0, 399));
  for (const e of log.slice(39, 399)) logChat(e.actor, e.args.text, "", { seq: e.seq, ts: e.ts });
  await scrollToTop(logEl);
  check("precondition: the walk ended with 399 rows and the marker",
    endMarkers(logEl) === 1 && rowsOf(logEl).length === 399 && logEl.children.length === 400,
    `${rowsOf(logEl).length} rows, ${logEl.children.length} children`);
  setLog(log);
  logChat(log[399].actor, "#400", "", { seq: 400, ts: log[399].ts });
  check("precondition: the live line trimmed the marker alone",
    endMarkers(logEl) === 0 && shownIn(logEl)[0] === "#1" && rowsOf(logEl).length === 400,
    `${endMarkers(logEl)} markers, first ${shownIn(logEl)[0]}, ${rowsOf(logEl).length} rows`);
  const asked = requests.length;
  await scrollUp(logEl);
  check("the next scroll-up asks once and puts the marker back", requests.length === asked + 1 && endMarkers(logEl) === 1,
    `${requests.length - asked} requests, ${endMarkers(logEl)} markers`);
  check("…with every say once, in order", wholeOnce(logEl, log).ok, wholeOnce(logEl, log).detail);
}

console.log("#546 Model A: client-held local transcript survives revisit/floor, pages older local entries, and isolates by (worldId, actorId)");
{
  const { createMemoryChatLogStore, createChatLogStore } = await import("../../client/lib/ui/chat-log-store.js");
  const store = createMemoryChatLogStore({ maxPerBucket: 100 });
  const W1 = "sha256:world-one", W2 = "sha256:world-reset", A1 = "u-aaaaaaaaaaaaaaaaaaaa", A2 = "u-bbbbbbbbbbbbbbbbbbbb";
  const t0 = Date.now() - 120_000;

  // Visit 1: actor A1 hears 55 live says in world W1 (including a spoken utterance with utt/t0)
  {
    const { logChat, noteHistoryContext, setLocalChatStore, waitForLocalChat } = await freshChat();
    setLocalChatStore(store);
    noteHistoryContext({ total: 0, shown: 0, floored: true, worldId: W1, actorId: A1 });
    await waitForLocalChat();
    for (let i = 1; i <= 55; i++) {
      logChat(voices[i % 3], `#${i}`, "", {
        seq: i * 1000, ts: t0 + i * 1000,
        ...(i === 55 ? { spoken: true, utt: 7, t0: t0 + i * 1000 - 500 } : {}),
      });
    }
    await waitForLocalChat();
  }

  // Visit 2: fresh page reload, server arrival floor hides everything from Visit 1 + while-away talk
  {
    const { logChat, noteHistoryContext, setLocalChatStore, waitForLocalChat, logEl } = await freshChat();
    setLocalChatStore(store);
    setLog([]); setFloored(true);
    noteHistoryContext({ total: 0, shown: 0, floored: true, worldId: W1, actorId: A1 });
    await waitForLocalChat();
    const initial = shownIn(logEl);
    const noteText = [...logEl.querySelectorAll(".hist-note")].map((n) => n.textContent).join("|");
    const lastRow = logEl.lastElementChild as HTMLElement | null;
    check("546 Visit 2 hydrates newest 40 heard says from Visit 1 across floored rejoin (preserving spoken utt)",
      initial.length === 40 && initial[0] === "#16" && initial[39] === "#55"
      && /showing 40 saved messages from your earlier visits/.test(noteText)
      && lastRow?.dataset?.utt === "7",
      { len: initial.length, first: initial[0], last: initial[39], noteText, utt: lastRow?.dataset?.utt });

    await scrollToTop(logEl);
    const all = shownIn(logEl);
    check("546 scrolling up past server floor pages older local entries (#1..#15) and shows honest local-end marker",
      all.length === 55 && all[0] === "#1" && all[54] === "#55" && isSorted(all)
      && logEl.textContent!.includes("— earlier local transcript ends here. Speech from before your visits or while away isn't shown. —"),
      { len: all.length, first: all[0], last: all[all.length - 1], top: logEl.firstElementChild?.textContent });

    // Switching from a NON-EMPTY (W1, A1) scope to (W2, A1) even with rejoin: true must clear DOM, accept colliding seq 1000, and never pollute W1
    noteHistoryContext({ total: 0, shown: 0, floored: true, rejoin: true, worldId: W2, actorId: A1 });
    await waitForLocalChat();
    const afterSwitchEmpty = shownIn(logEl);
    // Emit colliding seq 1000 in W2; must render & persist only into W2
    logChat("cairn", "w2-line", "", { seq: 1000, ts: t0 + 99_000 });
    await waitForLocalChat();
    const w2Shown = shownIn(logEl);
    // Switching to null scope clears localScope so subsequent says do NOT write into W2
    noteHistoryContext({ total: 0, shown: 0, floored: true, worldId: null, actorId: null });
    logChat("cairn", "unscoped-line", "", { seq: 2000, ts: t0 + 100_000 });
    await waitForLocalChat();
    const w2Bucket = await store.readPage(W2, A1, { limit: 10 });
    const w1First = (await store.readPage(W1, A1, { before: 2000, limit: 5 })).entries[0]?.args?.text;
    check("546 switching from non-empty scope (even with rejoin:true) clears DOM/seqs, isolates colliding seqs, and null scope stops persistence",
      afterSwitchEmpty.length === 0 && w2Shown.length === 1 && w2Shown[0] === "w2-line"
      && w2Bucket.entries.length === 1 && w2Bucket.entries[0].args.text === "w2-line" && w1First === "#1",
      { afterSwitchEmpty, w2Shown, w2Bucket, w1First });
  }

  // Distinct actor (A2) on W1 sees nothing from A1
  {
    const { noteHistoryContext, setLocalChatStore, waitForLocalChat, logEl } = await freshChat();
    setLocalChatStore(store);
    setLog([]); setFloored(true);
    noteHistoryContext({ total: 0, shown: 0, floored: true, worldId: W1, actorId: A2 });
    await waitForLocalChat();
    check("546 distinct account (actorId) never sees A1's transcript", shownIn(logEl).length === 0, shownIn(logEl));
  }

  // Per-bucket cap eviction + boundary guards (before: 0, NaN)
  {
    const tiny = createMemoryChatLogStore({ maxPerBucket: 5 });
    for (let i = 1; i <= 8; i++) await tiny.append(W1, A1, { seq: i * 1000, ts: t0 + i * 1000, actor: "cairn", text: `m${i}` });
    const page = await tiny.readPage(W1, A1, { limit: 10 });
    const zeroBefore = await tiny.readPage(W1, A1, { before: 0, limit: 10 });
    const nanBefore = await tiny.readPage(W1, A1, { before: Number.NaN, limit: 10 });
    check("546 local chat store caps bucket to newest maxPerBucket and handles before <= 0 / NaN safely",
      page.entries.length === 5 && page.entries[0].seq === 4000 && page.entries[4].seq === 8000 && !page.hasMore
      && zeroBefore.entries.length === 0 && nanBefore.entries.length === 0,
      { page, zeroBefore, nanBefore });
  }

  // Real createChatLogStore (IndexedDB callback path: single-tx put+count+cursor trim, readPage prev cursor, before: 0)
  {
    const rows = new Map<string, any>();
    const cmpKey = (a: any[], b: any[]) => a[0] !== b[0] ? (a[0] < b[0] ? -1 : 1) : a[1] !== b[1] ? (a[1] < b[1] ? -1 : 1) : a[2] - b[2];
    const fakeKR = { bound: (lower: any[], upper: any[], lowerOpen = false, upperOpen = false) => ({ lower, upper, lowerOpen, upperOpen }) };
    const inRange = (k: any[], r: any) => {
      const lo = cmpKey(k, r.lower), hi = cmpKey(k, r.upper);
      return (r.lowerOpen ? lo > 0 : lo >= 0) && (r.upperOpen ? hi < 0 : hi <= 0);
    };
    const fakeIdb = {
      open: () => {
        const req: any = {};
        const db = {
          objectStoreNames: { contains: () => true },
          createObjectStore: () => {},
          transaction: () => {
            let pending = 0;
            const tx: any = {};
            const settleTx = () => { if (pending === 0) queueMicrotask(() => { if (pending === 0) tx.oncomplete?.(); }); };
            const schedule = (fn: () => void) => { pending++; queueMicrotask(() => { try { fn(); } finally { pending--; settleTx(); } }); };
            tx.objectStore = () => ({
              put: (rec: any) => { rows.set(JSON.stringify([rec.worldId, rec.actorId, rec.seq]), rec); settleTx(); },
              count: (range: any) => {
                const r: any = {};
                schedule(() => {
                  let c = 0;
                  for (const v of rows.values()) if (inRange([v.worldId, v.actorId, v.seq], range)) c++;
                  r.result = c; r.onsuccess?.();
                });
                return r;
              },
              openCursor: (range: any, dir: string) => {
                const r: any = {};
                const matched = [...rows.values()]
                  .filter((v) => inRange([v.worldId, v.actorId, v.seq], range))
                  .sort((a, b) => dir === "prev" ? b.seq - a.seq : a.seq - b.seq);
                let idx = 0;
                const step = () => schedule(() => {
                  if (idx >= matched.length) { r.result = null; r.onsuccess?.(); return; }
                  const v = matched[idx++];
                  r.result = {
                    value: v,
                    delete: () => { rows.delete(JSON.stringify([v.worldId, v.actorId, v.seq])); },
                    continue: () => step(),
                  };
                  r.onsuccess?.();
                });
                step();
                return r;
              },
            });
            return tx;
          },
        };
        queueMicrotask(() => { req.result = db; req.onsuccess?.(); });
        return req;
      },
    };
    const idbStore = createChatLogStore(fakeIdb, { maxPerBucket: 4, keyRange: fakeKR });
    for (let i = 1; i <= 6; i++) await idbStore.append(W1, A1, { seq: i * 1000, ts: t0 + i * 1000, actor: "cairn", text: `idb${i}` });
    const p1 = await idbStore.readPage(W1, A1, { limit: 2 });
    const p2 = await idbStore.readPage(W1, A1, { before: p1.entries[0].seq, limit: 10 });
    const pZero = await idbStore.readPage(W1, A1, { before: 0, limit: 10 });
    const idbPurged = await idbStore.purgeSeqs(W1, [5000]);
    const pAfterPurge = await idbStore.readPage(W1, A1, { limit: 10 });
    check("546 createChatLogStore IDB single-tx put+trim, prev-cursor paging, purgeSeqs, and before:0 boundary all work",
      p1.entries.length === 2 && p1.entries[0].seq === 5000 && p1.entries[1].seq === 6000 && p1.hasMore
      && p2.entries.length === 2 && p2.entries[0].seq === 3000 && p2.entries[1].seq === 4000 && !p2.hasMore
      && pZero.entries.length === 0 && !pZero.error
      && idbPurged === 1 && pAfterPurge.entries.map((e: any) => e.seq).join(",") === "3000,4000,6000",
      { p1, p2, pZero, idbPurged, pAfterPurge });

    // #571 Row 2 (I.M.): IndexedDB v1→v2 upgrade migrates ×1000 rows to raw log seqs, and raw redactedSays purges them
    const v1Rows = new Map<string, any>([
      [JSON.stringify([W1, A1, 4000]), { worldId: W1, actorId: A1, seq: 4000, ts: t0 + 4000, actor: "cairn", text: "keep-v1" }],
      [JSON.stringify([W1, A1, 7000]), { worldId: W1, actorId: A1, seq: 7000, ts: t0 + 7000, actor: "cairn", text: "redact-v1" }],
    ]);
    const fakeIdbV1 = {
      open: (_name: string, ver: number) => {
        const req: any = {};
        const makeStore = (schedule: (fn: () => void) => void, settleTx: () => void) => ({
          getAll: () => { const r: any = {}; schedule(() => { r.result = [...v1Rows.values()]; r.onsuccess?.(); }); return r; },
          clear: () => { v1Rows.clear(); settleTx(); },
          put: (rec: any) => { v1Rows.set(JSON.stringify([rec.worldId, rec.actorId, rec.seq]), rec); settleTx(); },
          count: (range: any) => {
            const r: any = {};
            schedule(() => { let c = 0; for (const v of v1Rows.values()) if (inRange([v.worldId, v.actorId, v.seq], range)) c++; r.result = c; r.onsuccess?.(); });
            return r;
          },
          openCursor: (range: any, dir: string) => {
            const r: any = {};
            const matched = [...v1Rows.values()].filter((v) => inRange([v.worldId, v.actorId, v.seq], range)).sort((a, b) => dir === "prev" ? b.seq - a.seq : a.seq - b.seq);
            let idx = 0;
            const step = () => schedule(() => {
              if (idx >= matched.length) { r.result = null; r.onsuccess?.(); return; }
              const v = matched[idx++];
              r.result = { value: v, delete: () => { v1Rows.delete(JSON.stringify([v.worldId, v.actorId, v.seq])); }, continue: () => step() };
              r.onsuccess?.();
            });
            step();
            return r;
          },
        });
        const db = {
          objectStoreNames: { contains: () => true },
          createObjectStore: () => {},
          transaction: () => {
            let pending = 0;
            const tx: any = {};
            const settleTx = () => { if (pending === 0) queueMicrotask(() => { if (pending === 0) tx.oncomplete?.(); }); };
            const schedule = (fn: () => void) => { pending++; queueMicrotask(() => { try { fn(); } finally { pending--; settleTx(); } }); };
            tx.objectStore = () => makeStore(schedule, settleTx);
            return tx;
          },
        };
        queueMicrotask(() => {
          req.result = db;
          if (ver >= 2) {
            req.transaction = db.transaction();
            req.onupgradeneeded?.({ oldVersion: 1, target: req });
            queueMicrotask(() => queueMicrotask(() => { req.onsuccess?.(); }));
          } else {
            req.onsuccess?.();
          }
        });
        return req;
      },
    };
    const migratedStore = createChatLogStore(fakeIdbV1, { maxPerBucket: 10, keyRange: fakeKR });
    const beforePurge = await migratedStore.readPage(W1, A1, { limit: 10 });
    const purgedRaw = await migratedStore.purgeSeqs(W1, [7]);
    const afterPurge = await migratedStore.readPage(W1, A1, { limit: 10 });
    check("571 createChatLogStore IDB v1→v2 upgrade migrates ×1000 rows to raw seqs and raw purgeSeqs scrubs them",
      beforePurge.entries.map((e: any) => e.seq).join(",") === "4,7"
      && purgedRaw === 1
      && afterPurge.entries.map((e: any) => e.seq).join(",") === "4",
      { beforePurge, purgedRaw, afterPurge });

    // Live browser DOM + memory-store redaction scrub via purgeLocalSays
    const { logChat: lcP, noteHistoryContext: nhcP, setLocalChatStore: slcsP, purgeLocalSays, waitForLocalChat: wflP, logEl: elP } = await freshChat();
    const pStore = createMemoryChatLogStore({ maxPerBucket: 20 });
    slcsP(pStore);
    nhcP({ total: 0, shown: 0, floored: true, worldId: W1, actorId: A1 });
    await wflP();
    lcP("cairn", "keep-me", "", { seq: 1000, ts: t0 + 1000 });
    lcP("cairn", "redact-me", "", { seq: 2000, ts: t0 + 2000 });
    await wflP();
    purgeLocalSays(W1, [2000]);
    await wflP();
    const domAfter = shownIn(elP);
    const storeAfter = (await pStore.readPage(W1, A1, { limit: 10 })).entries.map((e: any) => e.seq);
    check("546 purgeLocalSays scrubs redacted seq from both active DOM and local store",
      domAfter.length === 1 && domAfter[0] === "keep-me" && storeAfter.join(",") === "1000",
      { domAfter, storeAfter });

    // C-0b: lang survives live logChat, local store reload, and insertHistorical; untagged stays empty
    const lStore = createMemoryChatLogStore({ maxPerBucket: 20 });
    const c1 = await freshChat();
    c1.setLocalChatStore(lStore);
    c1.noteHistoryContext({ total: 0, shown: 0, floored: true, worldId: W1, actorId: A1 });
    await c1.waitForLocalChat();
    c1.logChat("cairn", "こんにちは", "", { seq: 10, ts: t0 + 10, lang: "ja" });
    c1.logChat("cairn", "plain line", "", { seq: 11, ts: t0 + 11 });
    await c1.waitForLocalChat();
    const liveLangs = [...c1.logEl.querySelectorAll(".body")].map((b: any) => b.lang);
    const saved = (await lStore.readPage(W1, A1, { limit: 10 })).entries;
    const c2 = await freshChat();
    c2.setLocalChatStore(lStore);
    c2.noteHistoryContext({ total: 0, shown: 0, floored: true, worldId: W1, actorId: A1 });
    await c2.waitForLocalChat();
    const histLangs = [...c2.logEl.querySelectorAll(".body")].map((b: any) => b.lang);
    check("C-0b lang survives live logChat, local store persistence, and historical reload; untagged stays empty",
      liveLangs.join("|") === "ja|"
      && saved[0]?.args?.lang === "ja" && !("lang" in (saved[1]?.args ?? {}))
      && histLangs.join("|") === "ja|",
      { liveLangs, saved, histLangs });
  }
}

S.done();
