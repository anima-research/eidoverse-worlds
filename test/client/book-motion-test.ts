// bun test/client/book-motion-test.ts — client/lib/realize/book-motion.js: how a book's covers and pages move toward what the log says, a
// frame at a time, against a stand-in rig. A page in the air lands before a cover moves, and whatever changes meanwhile is arrived at.
import { advanceBook, atRest, layBook } from "../../client/lib/realize/book-motion.js";
import { suite } from "../gate/suite.ts";
const S = suite("book-motion"), { check } = S;
const LAST = 500;
function book(open: boolean, spread: number) {
  const rig: any = { maxPage: LAST, open: null, side: null, page: null, air: null as null | { phase: number; sheets: number }, ready: [] as number[],
    setOpen(k: number, side: string) { this.open = k; this.side = side; }, setPage(n: number) { this.page = n; this.air = null; },
    poseTurn(phase: number, sheets: number) { this.air = { phase, sheets }; }, prepare(...n: number[]) { this.ready.push(...n); this.held = n; } };
  const h: any = { rig, target: { open, spread, side: "front" }, vis: {}, said: [] as string[], loose: 0, most: 0 }; layBook(h); return h;
}
const cues = { open: (h: any, s: number) => h.said.push(`open ${s.toFixed(1)}`), close: (h: any, s: number) => h.said.push(`close ${s.toFixed(1)}`), page: (h: any, n: number) => h.said.push(`page ${n}`) };
/** n frames at 60 a second; `loose` counts the frames that move a cover while a sheet is in the air. */
function frames(h: any, n: number) { for (let i = 0; i < n; i++) { const was = h.rig.open; advanceBook(h, 1 / 60, cues); if (h.rig.air && h.rig.open !== was) h.loose++; h.most = Math.max(h.most, h.rig.air?.sheets ?? 0); } return h; }
const now = (h: any) => `${h.rig.open} ${h.rig.side} at ${h.rig.page}${h.rig.air ? " in the air" : ""}`;

{ const bad: string[] = [];
  for (const back of [false, true]) for (const [at, side] of [[8, "front"], [400, "back"]] as const) for (const when of [1, 12, 35, 50]) {
    const h = book(true, at); h.target = { open: true, spread: at + (back ? -1 : 1), side }; frames(h, when); h.target = { ...h.target, open: false }; frames(h, 240);
    if (now(h) !== `0 ${side} at ${h.target.spread}` || h.loose || !atRest(h)) bad.push(`${back ? "back" : "on"} from ${at}, shut at frame ${when}: ${now(h)}, loose ${h.loose}`);
  }
  check("BM1 told to shut while a page is in the air, it lands the page first, then shuts by the nearer cover (either way, 16 timings)", !bad.length, bad.slice(0, 4)); }
{ const h = book(true, 0); h.target.spread = 1; frames(h, 15); const phase = h.rig.air?.phase; h.target.spread = 0; frames(h, 1); const on = h.rig.air?.phase > phase; frames(h, 150);
  check("BM2 a page in the air doesn't turn round: it lands, and the next one turns back", on && now(h) === "1 front at 0", { phase, now: now(h) }); }
{ const h = book(true, 3); h.target.spread = 120; frames(h, 2); const ready = [...h.rig.ready], sheets = h.rig.air?.sheets; frames(h, 110); const there = now(h), took = h.said.filter((s: string) => s.startsWith("page")).length;
  h.target.spread = 118; frames(h, 90); check("BM3 a long way goes over in one bundle, its pages asked for first; a short one page by page", sheets === 117 && ready.includes(120) && there === "1 front at 120" && took === 1 && now(h) === "1 front at 118" && h.said.slice(-2).join() === "page 1,page 1", { sheets, ready, there, said: h.said }); }
{ const h = book(false, 0); h.target = { open: false, spread: 490, side: "back" }; frames(h, 1); const lies = now(h), quiet = !h.said.length; h.target = { open: true, spread: 77, side: "front" }; frames(h, 120);
  check("BM4 what changes while it is shut is simply so; opened elsewhere it opens there, without leafing", lies === "0 back at 490" && quiet && now(h) === "1 back at 77" && h.said.join() === "open 1.4", { lies, now: now(h), said: h.said }); }
{ const h = book(true, 10); h.target.open = false; frames(h, 30); h.target.open = true; frames(h, 90);
  check("BM5 a cover caught half shut opens again from where it is, and each way is said once", now(h) === "1 front at 10" && h.said.join() === "close 1.4,open 0.5", h.said); }
{ const h = book(true, 100); h.target.spread = 40; frames(h, 1);
  check("BM6 skipping back, the pages one was reading are kept until they are covered", JSON.stringify(h.rig.held) === "[40,100]", h.rig.held); }
{ const out: any[] = []; for (const [from, to, side] of [[495, 260, "back"], [495, 3, "front"], [2, 300, "back"]] as const) { const h = book(false, from); h.target = { open: false, spread: from, side: from > 250 ? "back" : "front" }; frames(h, 2);
    h.target = { open: true, spread: to, side }; frames(h, 40); h.target = { open: false, spread: to, side }; let most = 0; for (let i = 0; i < 260; i++) { frames(h, 1); most = Math.max(most, h.rig.open); } out.push([from, to, most, now(h), atRest(h)]); }
  check("BM7 told to shut half open, a book that lies elsewhere shut than it will opens all the way first; from half way it would come to rest in the wrong place", out.every(([, to, most, is, rest], i) => most === (i < 2 ? 1 : most) && is === `0 ${i === 1 ? "front" : "back"} at ${to}` && rest), out); }
{ const h = book(false, 495); h.target.side = "back"; frames(h, 2); const rest = atRest(h); h.target = { ...h.target, spread: 260 }; const moved = !atRest(h); frames(h, 1);
  check("BM8 its page changed while it lies shut on its back, it is laid where that page lies, without a sound", rest && moved && now(h) === "0 back at 260" && atRest(h) && !h.said.length, { rest, moved, now: now(h), said: h.said }); }
S.done();
