// bun test/client/book-reader-test.ts — client/lib/ui/book-reader.js in a page without a browser (happy-dom), the real window module under
// it: when it shows itself, what it tells of a book, and whose keys are whose while it has the focus.
import { plugin } from "bun";
import { stubModule } from "../harness/stub.ts";
import { tryUntil } from "../gate/wait.ts";
import { suite } from "../gate/suite.ts";
const S = suite("book-reader"), { check } = S;
const W: any = (globalThis as any).__reader = { bags: {} as any, uses: [] as any[], hints: [] as string[], on: {} as any };
plugin({ name: "book-reader-stubs", setup(b) {
  stubModule(b, /(^|\/)base\.js$/, `const W = globalThis.__reader; export const CONFIG = {}, report = () => {}; export const bus = { on: (k, f) => (W.on[k] ??= []).push(f), emit: (k, m) => { for (const f of W.on[k] ?? []) f(m); } }; W.bus = bus;`);
  stubModule(b, /(^|\/)core\.js$/, `export const THREE = { Vector3: class { x = 0; y = 0; z = 0; set(x, y, z) { Object.assign(this, { x, y, z }); return this; } } };`);
  stubModule(b, /(^|\/)world\.js$/, `const W = globalThis.__reader; export const bagOf = (id) => W.bags[id]; export const entities = { get: (id) => (W.bags[id] ? { worldToLocal: (v) => { v.x -= W.bags[id].x ?? 0; return v; }, localToWorld: (v) => { v.x += W.bags[id].x ?? 0; return v; } } : undefined) };`);
  stubModule(b, /(^|\/)controller\.js$/, `export const myState = { pos: { x: 0, y: 0, z: 0 } }, photoMode = false;`);
  stubModule(b, /(^|\/)xrask\.js$/, `export const xrActive = () => false;`);
  stubModule(b, /(^|\/)xrpanels\.js$/, `export const registerXRPanel = (p) => { globalThis.__reader.panel = p; }, showXRPanel = () => {};`);
  stubModule(b, /(^|\/)ui-dock\.js$/, `export const ensureDockEntry = (e) => { globalThis.__reader.dock = e; }, paintDock = () => {};`);
  stubModule(b, /(^|\/)ui\.js$/, `export const flashHint = (t) => { globalThis.__reader.hints.push(t); }, toast = flashHint;`);
  stubModule(b, /(^|\/)plainwords\.js$/, `export const nameOf = (id) => globalThis.__reader.bags[id]?.label ?? null;`);
  stubModule(b, /(^|\/)useprompt\.js$/, `export const useThing = async (id, action, verb, args) => { globalThis.__reader.uses.push([id, action, args]); return { ok: true }; };`);
} });
import { GlobalRegistrator } from "@happy-dom/global-registrator";
GlobalRegistrator.register({ width: 1000, height: 700 });
const asked: string[] = []; let down = false; (globalThis as any).fetch = async (u: string) => { asked.push(u); if (down) return { ok: false, json: async () => ({ error: "busy" }) }; const q = new URL(u, "http://x").searchParams, from = +q.get("from")!, to = +q.get("to")!; return { ok: true, json: async () => ({ text: Array.from({ length: to - from + 1 }, (_, i) => (from + i === 3 ? "" : `<b>words</b> of ${from + i}`)) }) }; };
const R = await import("../../client/lib/ui/book-reader.js"), { escapeIsClaimed } = await import("../../client/lib/ui/windows.js");

const src = "store/pdfs/0123456789abcdef.pdf", q = (s: string): any => document.querySelector(`[data-frame="reader"] ${s}`), frame = () => document.querySelector('[data-frame="reader"]') as any;
const tell = (id: string, o: any) => { W.bags[id] = { label: "A tome", ...W.bags[id], book: { src, pages: 9, open: false, page: 1, ...o } }; W.bus.emit("comp", { id, type: "book", data: W.bags[id].book }); };
const said = () => document.querySelector(".bk-said")!.textContent;
const words = (re: RegExp) => tryUntil("the page's words", async () => (re.test(q(".bk-text").textContent) ? true : null), { ms: 2000 }), shown = () => !!frame() && frame().style.display !== "none";
const press = (k: string, on: any, more: any = {}) => { const e = new KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true, ...more }); let out = false; const f = () => { out = true; }; document.body.addEventListener("keydown", f); on.dispatchEvent(e); document.body.removeEventListener("keydown", f); return { stopped: !out, prevented: e.defaultPrevented }; };

const turns = async () => { for (let i = 0; i < 8; i++) await Promise.resolve(); };   // what a use awaits is answered at once here
R.initBookReader();
check("RD1 a world without a book has no window and no menu row for it", !frame() && !W.dock);
tell("t", {}); const quiet = !shown() && W.dock?.id === "reader"; tell("t", { open: true, page: 2 }); const others = !shown();
W.bus.emit("use-prompt", { id: "t", action: "open", ok: true }); await words(/of 2/);
check("RD2 it comes when I open a book, not when somebody else does; it names the book and its open pages, and a page without words says so", quiet && others && shown() && q(".bk-title").textContent === "A tome" && q(".bk-pages input").value === "2–3" && said() === "open at pages 2–3 of 9" && /Page 3No text on this page/.test(q(".bk-text").textContent), q(".bk-text").textContent);
check("RD3 what the book prints is text, never markup", q(".bk-text b") === null && /<b>words<\/b> of 2/.test(q(".bk-text").textContent), q(".bk-text").innerHTML);
{ const n = asked.length, before = q(".bk-page"); tell("t", { open: true, page: 2, cloth: 0x112233 }); const still = q(".bk-page") === before && asked.length === n; tell("t", { open: true, page: 8 }); await words(/of 9/);
  const off = (k: string) => q(`[aria-label="${k}"]`).getAttribute("aria-disabled") === "true"; q('[aria-label="Next page"]').click();
  check("RD4 it follows the book: the same pages keep their text, others bring theirs; at the last page on is off, and pressing it does nothing", still && q(".bk-pages input").value === "8–9" && off("Next page") && off("Last page") && !off("Previous page") && !W.uses.length, W.uses); }
{ q(".bk-text").focus(); const claimed = escapeIsClaimed(), left = press("ArrowLeft", q(".bk-text")), held = press("ArrowLeft", q(".bk-text"), { repeat: true }), space = press(" ", q(".bk-text")), walk = press("w", q(".bk-text")); await Promise.resolve();
  check("RD5 with the focus in it, arrows turn a page (a held one once), Space scrolls it and doesn't jump, other keys go on to the world", claimed && left.stopped && left.prevented && held.stopped && space.stopped && !walk.stopped && W.uses.map((u: any) => u.join()).join(";") === "t,prev,", { left, held, space, walk, uses: W.uses }); }
{ const jump = q(".bk-pages input"); W.uses.length = 0; await turns(); const blur = jump.onblur, go = async (v: string, leave: () => void) => { jump.focus(); jump.value = v; jump.onblur = () => { jump.dispatchEvent(new Event("change", { bubbles: true })); blur(); }; leave(); jump.onblur = blur; await turns(); };   // a browser says change, then blur, as the field is left
  const enter = () => press("Enter", jump); await go("5", enter); await go("99", enter); const spoken = said(); await go("8", enter); await go("4", () => jump.blur()); jump.focus(); jump.value = "7"; press("Escape", jump);
  check("RD6 a page number goes there when the field is left, by Enter or by a phone's Done; one it hasn't is said and spoken, one that lies open does nothing, and Escape puts the old one back", JSON.stringify(W.uses) === '[["t","open",{"page":5}],["t","open",{"page":4}]]' && /1 to 9/.test(W.hints.join()) && /1 to 9/.test(spoken!) && jump.value === "8–9" && shown(), { uses: W.uses, hints: W.hints, spoken, value: jump.value }); }
{ q(".bk-text").focus(); const e = press("Escape", q(".bk-text")); const shut = !shown(); R.openReader("t"); const again = shown(); W.bus.emit("entity", { id: "t", kind: "remove" }); const gone = !shown(); R.openReader("t"); const later = shown(); W.bus.emit("use-prompt", { id: "t", action: "close", ok: true }); const closed = !shown();
  check("RD7 Escape closes it when it has the focus; it goes when I shut the book and when the book goes, and /read brings it back", e.stopped && shut && again && gone && later && closed && R.openReader("nobody") === false, { e, shut, again, gone }); }
{ tell("u", { open: true, page: 4 }); R.openReader("u"); await words(/of 4/); W.bus.emit("use-prompt", { id: "u", action: "next", ok: false, text: "only builders may turn it" }); const no = said(); W.bus.emit("entity", { id: "u", kind: "remove" }); const gone = said();
  check("RD8 a refused turn is spoken, and so is the end of a book that is taken away while it is read", no === "only builders may turn it" && /is gone/.test(gone!) && !shown(), { no, gone }); }
{ tell("far", { open: true, page: 4 }); W.bags.far.x = 2.3; const near = R.readBars("far"); W.bags.far.x = 3; const away = R.readBars("far"); R.openReader("far"); const mine = R.readBars("far");
  check("RD9 it can be opened from as far as E reaches, measured to the book's edge, and the one it shows always", near === null && /out of reach/.test(away!) && mine === null && /isn't a book/.test(R.readBars("nobody")!), { near, away, mine }); }
{ const now = performance.now.bind(performance); let ahead = 0; performance.now = () => now() + ahead; down = true; tell("far", { open: true, page: 6 }); await words(/couldn't be read/); down = false; const n = asked.length; ahead = 6000; await words(/of 6/);
  check("RD10 words that couldn't be had are asked for again after a while", asked.length > n && /of 7/.test(q(".bk-text").textContent), q(".bk-text").textContent); performance.now = now; }
S.done();
process.exit(0);
