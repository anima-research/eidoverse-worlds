// bun test/client/books-test.ts — client/lib/realize/books.js without a browser: three's own scene graph and the real rig, stand-ins for
// what draws, loads and talks. Which of its bodies a book shows, what stays while another is made, what is left of one taken away, how many
// have a rig, and what a click on it asks for. (How it moves is book-motion's, how its sheets lie book-rig's.)
import { plugin } from "bun";
import * as THREE from "../../client/node_modules/three/build/three.webgpu.js";
import * as TSL from "../../client/node_modules/three/build/three.tsl.js";
import { stubModule } from "../harness/stub.ts";
import { bookBox } from "../../shared/book.js";
import { suite } from "../gate/suite.ts";
const S = suite("books"), { check } = S;

const on: Record<string, ((m: any) => void)[]> = {}, W: any = (globalThis as any).__books = {
  THREE, TSL, camera: new THREE.PerspectiveCamera(), fail: null as null | RegExp, page: () => null as any, broken: false, bus: { on: (k: string, f: any) => (on[k] ??= []).push(f), emit: (k: string, m: any) => { for (const f of on[k] ?? []) f(m); } },
  entities: new Map(), bags: new Map(), state: { st: { entities: {} as any } }, far: new Map(), fitted: [] as string[], held: null as null | (() => void)[], gate: null as null | Promise<void>, cues: [] as string[],
  // what is queued runs at once, or waits in `held` for the test to let it go
  enqueue: (fn: any) => (W.held ? new Promise((r) => W.held.push(() => r(fn()))) : Promise.resolve(fn())),
};
const MODULES: [RegExp, string][] = [
  [/(^|\/)core\.js$/, `const W = globalThis.__books; export const { THREE, TSL } = W; export const renderer = { compileAsync: async () => { await W.gate; }, getMaxAnisotropy: () => 8 }, scene = {}, camera = W.camera;`],
  [/(^|\/)base\.js$/, `export const bus = globalThis.__books.bus;`],
  [/(^|\/)world\.js$/, `const W = globalThis.__books; export const entities = W.entities, bagOf = (id) => W.bags.get(id);`],
  [/(^|\/)state\.js$/, `export const state = globalThis.__books.state;`],
  [/(^|\/)assets\.js$/, `export const fetchBytes = async (url) => { const W = globalThis.__books; (W.asked ??= []).push(url); if (W.fail?.test(url)) throw new Error('404'); return new ArrayBuffer(8); };`],
  [/(^|\/)materials\.js$/, `export const prepareObject = (o) => o;`],
  [/(^|\/)discard\.js$/, `export const discardNow = () => {};`],
  [/(^|\/)loadwork\.js$/, `export const enqueue = globalThis.__books.enqueue, nextFrame = async () => {};`],
  [/(^|\/)warmqueue\.js$/, `export const warm = async (_, f) => f();`],
  [/(^|\/)pictures\.js$/, `export const imageTexture = async () => null;`],
  [/(^|\/)models\.js$/, `const W = globalThis.__books; export const bodyChanged = (id) => W.fitted.push(id), residencyDistance = (e) => W.far.get(e.id) ?? 1;`],
  [/(^|\/)book-pages\.js$/, `export const bookPages = (src, { pages }) => ({ count: Math.floor(pages / 2) + 1, get: (s) => globalThis.__books.page(s), failed: () => globalThis.__books.broken, close() { globalThis.__books.closed = (globalThis.__books.closed ?? 0) + 1; } });`],
  [/(^|\/)book-sounds\.js$/, `export const bookCue = (h, kind) => globalThis.__books.cues.push(kind); export const wakeSounds = () => { globalThis.__books.woken ??= [...globalThis.__books.cues, 'no book open yet'][0]; };`],
];
plugin({ name: "books-stubs", setup(b) { for (const [re, src] of MODULES) stubModule(b, re, src); } });
const canvas = () => ({ width: 0, height: 0, getContext: () => new Proxy({}, { get: (_, k) => (k === "getImageData" ? (_x: number, _y: number, w: number, h: number) => ({ data: new Uint8ClampedArray(w * h * 4) }) : k === "measureText" ? () => ({ width: 1 }) : () => {}), set: () => true }) });
(globalThis as any).document ??= { createElement: canvas }; (globalThis as any).createImageBitmap = async () => ({ width: 10, height: 15, close() {} });
W.camera.position.z = 1e6;   // out of the way: how far off a book is, `far` says
const { _shelf, tickBooks, booksComing } = await import("../../client/lib/realize/books.js"), { askedAt } = await import("../../client/lib/player/spots.js");

const PDF = "store/pdfs/0123456789abcdef.pdf";
let clock = 0;
/** Frames, each long enough after the last that the host looks round again. */
async function frames(n: number) { for (let i = 0; i < n; i++) { tickBooks(1 / 30, (clock += 600)); for (let k = 0; k < 60; k++) await Promise.resolve(); } }
function tell(id: string, book: any, { far = 1, label = "tome" } = {}) {
  if (!W.entities.has(id)) { const root = new THREE.Group(); root.userData.entityId = id; W.entities.set(id, root); W.state.st.entities[id] = { id }; }
  W.far.set(id, far); W.bags.set(id, book ? { label, book } : { label }); W.bus.emit("comp", { id, type: "book", data: book }); return W.entities.get(id);
}
const drawn = (id: string) => { const h: any = _shelf.get(id); return h && !h.group.visible ? "hidden" : h ? ["still", "far"].filter((k) => h[k]?.visible).concat(h.rig?.root.visible ? ["rig"] : []).join() : "none"; };
const v = (o: any = {}) => ({ src: PDF, pages: 40, open: false, page: 1, ...o });

{ const root = tell("a", v()); const before = booksComing(); await frames(6); const h: any = _shelf.get("a"), box = new THREE.Box3().setFromObject(root), want = bookBox(v());
  check("BO1 a shut book shows its still copy, its rig ready behind it; a ray and a measure meet its shut box", before === 1 && booksComing() === 0 && drawn("a") === "still" && !!h.rig && box.min.distanceTo(new THREE.Vector3(...want[0])) < 2e-3 && box.max.distanceTo(new THREE.Vector3(...want[1])) < 2e-3, { drawn: drawn("a"), box }); }
{ const h: any = _shelf.get("a"), rig = h.rig; tell("a", v({ open: true })); await frames(3); const during = drawn("a"), part = h.vis.open; await frames(60); const open = [drawn("a"), h.vis.open]; tell("a", v({ open: true, page: 6 })); await frames(80); const at = h.vis.spread;
  tell("a", v({ open: false, page: 6 })); await frames(60);
  check("BO2 opening, turning and shutting move the one rig, nothing is built again; at rest the still copy stands in", during === "rig" && part > 0 && part < 1 && open.join() === "rig,1" && at === 3 && _shelf.get("a") === h && h.rig === rig && drawn("a") === "still" && W.cues.join() === "open,page,page,page,close", { during, part, open, at, cues: W.cues }); }
{ tell("a", v({ open: true, page: 2 })); await frames(60); const old: any = _shelf.get("a"); W.held = []; tell("a", v({ open: true, page: 2, cloth: 0x224466 })); await frames(3); const kept = drawn("a"), stands = old.group.parent !== null && old.rig.root.visible;
  const go = W.held; W.held = null; for (const f of go) f(); await frames(4); const now: any = _shelf.get("a");
  check("BO3 a book whose cover is changed stays to be seen until the new one is ready, then goes", kept === "hidden" && stands && now !== old && drawn("a") === "rig" && old.rig === null && old.group.parent === null && now.looks.cloth.userData.book.cloth.getHex() === 0x224466, { kept, stands, now: drawn("a") }); }
{ const root = W.entities.get("a"); tell("a", null); const gone = !_shelf.has("a") && root.children.length === 0;
  W.held = []; const b = tell("b", v()); await frames(2); tell("b", null); const go = W.held; W.held = null; for (const f of go) f(); await frames(3); const held = !_shelf.has("b") && b.children.length === 0 && booksComing() === 0;
  tell("c", v()); await frames(4); W.bus.emit("world-reset", {}); const reset = _shelf.size === 0 && W.entities.get("c").children.length === 0;
  check("BO4 taken off, taken off while it is being made, and with the world: nothing of it is left on the thing", gone && held && reset, { gone, held, reset, on: b.children.length }); }
{ for (let i = 0; i < 17; i++) tell(`s${i}`, v(), { far: 1 + i * 0.1 }); for (let i = 0; i < 3; i++) tell(`o${i}`, v({ open: true, page: 8 }), { far: 6 + i }); tell("far", v({ open: true, page: 8 }), { far: 30 }); await frames(40);
  const rigs = [..._shelf.values()].filter((h: any) => h.rig).map((h: any) => h.id).sort().join(), all = [..._shelf.keys()].filter((id: any) => drawn(id) !== (id === "far" ? "far" : id[0] === "o" ? "rig" : "still"));
  check("BO5 of a shelf of books only the open ones in sight and the three nearest shut ones have a rig; every one is drawn", rigs === "o0,o1,o2,s0,s1,s2" && !all.length, { rigs, all }); W.bus.emit("world-reset", {}); }
{ tell("k", v({ open: true, page: 20, width: 0.14, height: 0.21 })); await frames(6); const root = W.entities.get("k"); root.updateMatrixWorld(true);
  // straight down on a spot of the book, as the ray of a click meets its box
  const ask = (value: any, x: number, z = 0) => { tell("k", v({ width: 0.14, height: 0.21, ...value })); const h: any = _shelf.get("k"), from = new THREE.Vector3(x, 1, z); root.updateMatrixWorld(true);
    const hit = new THREE.Raycaster(from, new THREE.Vector3(0, -1, 0)).intersectObject(h.body, true)[0]; return hit ? askedAt(W.bags.get("k"), "k", { object: hit.object, point: hit.point, from }) : "past it"; };
  const mid = { open: true, page: 20 }, on = ask(mid, 0.02), back = ask(mid, -0.13), rim = ask(mid, 0.02, 0.1035), edge = ask(mid, 0.0715), off = ask(mid, 0.3); const end = ask({ open: true, page: 40 }, 0.02); const start = ask({ open: true, page: 1 }, -0.13), shut = ask({}, 0);
  await frames(60); ask({ open: true, page: 8 }, 0.02); await frames(3); const swings = (_shelf.get("k") as any).vis.open, quick = swings > 0 && swings < 1 && ask({ open: true, page: 8 }, 0.06);
  check("BO6 a click turns the page it lands on; on the cover's rim round the pages, and where no page is left, it shuts the book; a shut one it opens, and a second click while it opens doesn't shut it", quick === "next" && [on, back, rim, edge, off, end, start, shut].join() === "next,prev,close,close,past it,close,close,open", { on, back, rim, edge, off, end, start, shut, swings, quick }); W.bus.emit("world-reset", {}); }
{ for (let i = 0; i < 4; i++) tell(`n${i}`, v(), { far: i ? 1 + i : 30 }); await frames(20); const h: any = _shelf.get("n0"), alone = drawn("n0") === "still" && !h.rig; let open = () => {}; W.gate = new Promise<void>((r) => { open = () => r(); });
  W.far.set("n0", 0.5); await frames(4); const coming = h.coming && !!h.rig && !h.ready, meanwhile = drawn("n0"); open(); W.gate = null; await frames(6);
  check("BO7 a shut book one walks up to stays to be seen while its rig is made", alone && coming && meanwhile === "still" && h.ready && drawn("n0") === "still", { alone, coming, meanwhile, now: drawn("n0") }); W.bus.emit("world-reset", {}); }
{ tell("w", v({ open: true, page: 8 })); await frames(6); W.far.set("w", 40); const seen: string[] = []; for (let i = 0; i < 8; i++) { await frames(1); seen.push(drawn("w")); } const h: any = _shelf.get("w");
  check("BO9 an open book one walks away from is seen at every moment, its far body taking over from its rig", !seen.includes("") && seen.at(-1) === "far" && !h.rig, seen); W.bus.emit("world-reset", {}); }
{ const warn = console.warn; let words = ""; console.warn = (...a: any[]) => { words += a.join(" "); }; const root = tell("bad", v({ src: "https://example.org/a.pdf" })); await frames(2); console.warn = warn;
  check("BO8 a value that is no book draws nothing, and says why", !_shelf.has("bad") && root.children.length === 0 && /isn't a PDF on this server/.test(words), words); }
{ tell("hall", v(), { far: 70 }); tell("desk", v(), { far: 1 }); await frames(8); const wait = booksComing(), off = drawn("hall"); W.far.set("hall", 40); const soon = booksComing(); await frames(8);
  check("BO10 a book too far off to be made keeps no picture waiting; it is made as one comes nearer", wait === 0 && off === "hidden" && soon === 1 && drawn("hall") === "still", { wait, off, soon, now: drawn("hall") }); W.bus.emit("world-reset", {}); }
{ const warn = console.warn, now = performance.now.bind(performance); let said = 0, ahead = 0; console.warn = () => { said++; }; performance.now = () => now() + ahead; W.fail = /front/; tell("p", v({ front: "store/images/front.png", back: "store/images/back.png" })); await frames(8);
  const h: any = _shelf.get("p"), seen = drawn("p"), lacks = !!h.lacks, art = h.looks.cloth.userData.book.map; await frames(8); const once = W.asked.filter((u: string) => /front/.test(u)).length; W.fail = null; ahead = 31_000; await frames(8);
  check("BO11 a cover's picture that can't be had is left out and said once; the rest is drawn, and the picture comes when it can", seen === "still" && lacks && !!art && said === 1 && once === 1 && !h.lacks && h.looks.cloth.userData.book.map !== art, { seen, lacks, said, once, after: h.lacks }); console.warn = warn; performance.now = now; W.bus.emit("world-reset", {}); }
{ const root = tell("held", v({ open: true, page: 8 }), { far: 70 }); root.position.set(0, 0, 1e6 - 0.5); await frames(8); const near = drawn("held"), fine = (_shelf.get("held") as any).px; root.position.set(0, 0, 1e6 - 30); await frames(8); const far = drawn("held"); root.scale.setScalar(20); await frames(8); const giant = drawn("held");
  check("BO12 it is as far off as it is drawn, wherever the log has it: in the hand it has its pages, and a giant one from thirty metres too", near === "rig" && fine === 2048 && far === "far" && giant === "rig", { near, fine, far, giant }); W.bus.emit("world-reset", {}); }
{ for (let i = 0; i < 6; i++) tell(`r${i}`, v(), { far: 1 + i / 10 }); await frames(20); const rigged = [..._shelf.values()].filter((h: any) => h.rig).length; tell("r5", v({ open: true }), { far: 1.5 }); const h: any = _shelf.get("r5"), at: number[] = []; let gap = false; for (let i = 0; i < 70; i++) { await frames(1); at.push(h.vis.open); if (!["still", "rig"].includes(drawn("r5"))) gap = true; }
  check("BO13 a shut book that had no rig swings open too, a moment later: it is never open from one frame to the next", rigged === 3 && at.at(-1) === 1 && at.filter((x) => x > 0 && x < 1).length > 30 && !gap && drawn("r5") === "rig", { rigged, between: at.filter((x) => x > 0 && x < 1).length, gap }); W.bus.emit("world-reset", {}); }
{ for (let i = 0; i < 20; i++) tell(`c${i}`, v(), { far: 1 + i / 100 }); await frames(60); const px = [..._shelf.values()].map((h: any) => h.px), held = () => [..._shelf.values()].filter((h: any) => h.rig).map((h: any) => h.id).sort().join(); const first = held(); for (let i = 0; i < 8; i++) { for (let k = 0; k < 20; k++) W.far.set(`c${k}`, 1 + ((k * 7 + i * 3) % 20) / 100); await frames(2); } const same = held() === first;
  check("BO14 of a shelf at arm's length the twelve nearest have fine covers, and a head that moves by centimetres changes no rig", px.filter((x) => x === 2048).length === 12 && px.length === 20 && same, { fine: px.filter((x) => x === 2048).length, first, now: held() }); W.bus.emit("world-reset", {}); }
{ const ready: any[] = [], print = new THREE.Texture(); W.page = () => new Promise((r) => { ready.push(() => r(print)); }); tell("shot", v({ open: true, page: 8 })); await frames(8); const blank = booksComing(), h: any = _shelf.get("shot"); for (const f of ready) f(); await frames(1); const printed = booksComing();
  W.page = () => print; tell("shot", v({ open: true, page: 10 })); await frames(3); const flying = booksComing(); await frames(60); const landed = booksComing(); W.page = () => Promise.reject(new Error("gone")); W.broken = true; tell("shot", v({ open: true, page: 30 })); await frames(80); const lost = booksComing(); W.broken = false; W.page = () => null;
  check("BO15 a picture of an open book waits for the print of its pages and for a page in the air, and not for a document that can't be had", blank === 1 && printed === 0 && flying === 1 && landed === 0 && lost === 0, { blank, printed, flying, landed, lost, open: h.vis }); W.bus.emit("world-reset", {}); }
{ const bad: string[] = [];
  for (const [id, pages, first, then] of [["w1", 200, 20, 20], ["w2", 200, 20, 90], ["w3", 351, 200, 340], ["w4", 351, 340, 200]] as [string, number, number, number][]) {
    const as = (open: boolean, page: number) => v({ pages, open, page }), lies = (page: number, when: string) => { const h: any = _shelf.get(id), b = new THREE.Box3().setFromObject(h.still, true), want = bookBox(as(false, page)), off = Math.max(Math.abs(b.min.x - want[0][0]), Math.abs(b.max.x - want[1][0]));
      if (drawn(id) !== "still" || off > 6e-3) bad.push(`${pages} pages, ${when} at ${page}: ${drawn(id)}, ${(off * 1000).toFixed(0)} mm off its box`); };
    tell(id, as(true, first)); await frames(6); tell(id, as(false, first)); await frames(60); lies(first, "shut");
    tell(id, as(true, first)); await frames(60); tell(id, as(true, then)); await frames(90); tell(id, as(false, then)); await frames(60); lies(then, "shut again");
  }
  check("BO16 a book that was open when one came lies shut once it is shut, there where it came to rest, and again after another reading", !bad.length, bad); W.bus.emit("world-reset", {}); }
{ // all books share their shaders: three uploads the picture a shader held last once more when a new book of its kind comes, thrown away or not
  tell("far", v({ foil: 0xc9a84c }), { far: 12, label: "Letting go" }); await frames(8); const h: any = _shelf.get("far"), map = () => h.looks.cloth.userData.book.map, first = map(), px = first?.image?.width; first?.onUpdate?.(first);
  W.far.set("far", 1); await frames(12); const second = map(), size = second?.image?.width; second?.onUpdate?.(second); tell("far", null); await frames(2);
  const left = [first, second].map((m: any) => (m?.image?.data ? [m.image.width, m.image.height, m.image.data.length] : [m?.image?.width, m?.image?.height, "none"]));
  check("BO17 of a cover's picture that is let go a valid one is left, however small: something may ask for it once more", px === 512 && size === 2048 && first !== second && JSON.stringify(left) === "[[1,1,4],[1,1,4]]", { px, size, left }); W.bus.emit("world-reset", {}); }
{ tell("left", v({ open: true, page: 4 })); await frames(70); const h: any = _shelf.get("left"), had = drawn("left"); W.far.set("left", 300); await frames(4); const gone = [h.rig, h.pages, h.group.visible]; W.far.set("left", 1); await frames(12);
  check("BO18 an open book left by a jump gives back its rig and its pages, and is there again when one returns", had === "rig" && gone[0] === null && gone[1] === null && gone[2] === false && drawn("left") === "rig" && h.vis.open === 1, { had, gone: gone.map(Boolean), now: drawn("left") }); W.bus.emit("world-reset", {}); }
{ for (let i = 0; i < 8; i++) tell(`o${i}`, v({ open: true }), { far: 1 + i / 10 }); tell("ninth", v(), { far: 4 }); await frames(90); tell("ninth", v({ open: true, page: 6 }), { far: 4 }); await frames(90); const afar = drawn("ninth"); W.cues.length = 0;
  W.far.set("ninth", 0.5); const seen = new Set<string>(); for (let i = 0; i < 90; i++) { await frames(1); const h: any = _shelf.get("ninth"); seen.add(`${drawn("ninth")}${h.vis.open === 1 ? "" : " half open"}`); }
  check("BO19 the ninth open book has no rig, and lies open when one walks up to it: it doesn't swing open again", afar === "far" && [...seen].join() === "far,rig" && !W.cues.length, { afar, seen: [...seen], cues: W.cues }); W.bus.emit("world-reset", {}); }
{ for (let i = 0; i < 16; i++) tell(`s${i}`, v(), { far: 1 + i / 100 }); await frames(70); const maps = () => [..._shelf.values()].map((h: any) => h.looks.cloth.userData.book.map?.uuid).join(), before = maps(); for (let i = 0; i < 12; i++) { for (let k = 0; k < 16; k++) W.far.set(`s${k}`, 1 + k / 100 + (i % 2 ? 0.02 : -0.02) * (k % 2 ? 1 : -1)); await frames(2); }
  check("BO20 a head that sways before a shelf composes no cover anew", maps() === before && before.length > 100, { fine: [..._shelf.values()].filter((h: any) => h.fine).length }); W.bus.emit("world-reset", {}); }
{ const root = tell("hand", v()); await frames(8); const h: any = _shelf.get("hand"); let hung = 0; for (let i = 0; i < 30; i++) { root.position.x += 0.02; root.updateMatrixWorld(true); await frames(1); booksComing(); booksComing(); if (h.shade.visible) hung++; } for (let i = 0; i < 6; i++) await frames(1);
  check("BO21 looking twice between two frames, as a picture does, lays no shade under a book that is being carried; put down it has one", hung === 0 && h.shade.visible, { hung, lying: h.shade.visible }); W.bus.emit("world-reset", {}); }
{ const print = new THREE.Texture(); W.page = () => print; tell("leafed", v({ open: true, page: 2 })); await frames(70); tell("leafed", v({ open: true, page: 4 })); await frames(3); const moving = booksComing(), still = booksComing(false); await frames(80);
  check("BO22 a book somebody leafs through counts as coming only for who wants it still", moving === 1 && still === 0 && booksComing() === 0, { moving, still }); W.page = () => null; W.bus.emit("world-reset", {}); }
check("BO23 the page's sound is started while the first book is made, not by the first cue: starting it holds the page for half a second", W.woken === "no book open yet", W.woken);
{ const photo = W.asked.filter((u: string) => /cloth_tone/.test(u)).length; tell("one", v()); tell("two", v({ cloth: 0x335577 })); await frames(12); const [a, b]: any[] = ["one", "two"].map((id) => _shelf.get(id).looks.cloth.userData.book), again = W.asked.filter((u: string) => /cloth_tone/.test(u)).length;
  check("BO24 the photograph of cloth is fetched once for all books, and no two are dyed alike by it", photo === 1 && again === 1 && !a.seed.equals(b.seed) && a.span.x > 0.2 && a.span.x < 1, { photo, again, seeds: [a.seed, b.seed], span: a.span }); W.bus.emit("world-reset", {}); }
S.done();
