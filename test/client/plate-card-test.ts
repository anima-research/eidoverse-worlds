// platecard — the hover card beside a nameplate (client/lib/avatar/plate-card.js), the real module under happy-dom with real
// three: the plates are sprites in a scene, projected by the module itself; only base.js and xr/dom-quad.js are stubbed.
//   BUN_RUNTIME_TRANSPILER_CACHE_PATH=0 bun test/client/plate-card-test.ts
// Ported from nameplate-card-probe (deleted 12-06): its card rows, without a browser. Its render rows (a wall hides the
// plate, its own body does not cut it, bubbles on top) are gated nowhere now: typing-pill-test holds the sprites' depth
// settings only, no pixels. plateanchor-test holds where a plate hangs, namereveal-test the hold-to-reveal input.
import { plugin } from "bun";
import { stubModule } from "../harness/stub.ts";
import { suite } from "../gate/suite.ts";
plugin({ name: "platecard-stub", setup(b) {
  stubModule(b, /^(\.\.?\/)+base\.js$/, "const h=new Map(); export const bus={on(t,f){(h.get(t)??h.set(t,[]).get(t)).push(f);},emit(t,p){for(const f of h.get(t)??[])f(p);}}, CONFIG={name:'tester',world:'w',token:'',params:new URLSearchParams()}, tee=()=>{}, report=()=>{}; globalThis.__bus=bus;");
  stubModule(b, /^(\.\.?\/)+xr\/dom-quad\.js$/, "export const prepareQuadMaterial = () => {};");
} });
import { GlobalRegistrator } from "@happy-dom/global-registrator";
GlobalRegistrator.register({ width: 1280, height: 720 });
const THREE = await import("three");
const W = await import("../../client/lib/ui/windows.js");
const PC = await import("../../client/lib/avatar/plate-card.js");
const S = suite("platecard");
const check = (n: string, ok: unknown, d: unknown = "") => S.check(n, ok, d);

const canvas = document.createElement("canvas"); document.body.append(canvas);
Object.defineProperty(canvas, "clientWidth", { value: 1280 }); Object.defineProperty(canvas, "clientHeight", { value: 720 });
canvas.getBoundingClientRect = () => ({ left: 0, top: 0, right: 1280, bottom: 720, width: 1280, height: 720 } as DOMRect);
const camera = new THREE.PerspectiveCamera(60, 1280 / 720, 0.1, 500); camera.position.set(0, 1.6, 0); camera.updateMatrixWorld(true);
const scene = new THREE.Scene();
const mk = (id: string, x: number, z: number, more: object = {}) => { const root = new THREE.Group(); root.position.set(x, 0, z);
  const label: any = new THREE.Sprite(new THREE.SpriteMaterial()); label.position.set(0, 1.9, 0); label.scale.set(0.9, 0.11, 1); label.userData = { pill: 0.5, pillH: 52 / 512 };
  const head = new THREE.Object3D(); head.position.set(0, 1.6, 0); root.add(label, head); scene.add(root); scene.updateMatrixWorld(true);
  return { id, avatar: { root, label, head }, ...more }; };
const remotes = new Map<string, any>();
remotes.set("nearmute", mk("nearmute", 0, -4, { mic: false, hear: false }));
remotes.set("nearhear", mk("nearhear", 2.5, -4, { mic: true, hear: true, presence: "busy" }));
let status: { said: string[], lets: { touch: string, move: string } | null, role?: string, owner?: boolean } = { said: [], lets: null }; const menus: unknown[][] = [];
let vrNow = false;
// the game's Escape fallback (controller.js) is a window listener registered at import, before any init: it acts only if
// the press arrives undeclined (#481). Stand-in: what a window listener registered first sees.
let seenAtWindow: boolean | null = null;
window.addEventListener("keydown", (e) => { if (e.key === "Escape") seenAtWindow = e.defaultPrevented; });
PC.initPlates({ camera, canvas, scene, remotes, myPos: () => new THREE.Vector3(0, 0, 0), presenting: () => vrNow, colorFor: () => "#abc", personStatus: () => status, personMenu: (...a: unknown[]) => menus.push(a) });
const card = document.getElementById("platecard")!;
Object.defineProperty(card, "offsetWidth", { get: () => 180 }); Object.defineProperty(card, "offsetHeight", { get: () => 120 });
// where a plate is on screen: the test's own projection (the module's is under test)
const at = (id: string) => { const v = new THREE.Vector3(); remotes.get(id).avatar.label.getWorldPosition(v); v.project(camera); return { x: (v.x + 1) / 2 * 1280, y: (1 - v.y) / 2 * 720 }; };
const move = (x: number, y: number, target: EventTarget = canvas) => target.dispatchEvent(new PointerEvent("pointermove", { bubbles: true, clientX: x, clientY: y, pointerType: "mouse" }));
const st = () => PC.plateCardState();

// an icon says what it means to a screen reader and as a tooltip
const said = (k: string) => { const i = card.querySelector(`[data-k=${k}][role=img]`); return i && i.getAttribute("aria-label") === i.getAttribute("title") ? i.getAttribute("title")! : ""; };
const icons = () => [...card.querySelectorAll("[role=img]")].map((i) => said(i.getAttribute("data-k")!)).join("|");
// ---- hover: the delay, the content, the side, a live flip, follow, the leave grace
let p = at("nearmute"); move(p.x, p.y);
PC.updatePlates(1000); PC.updatePlates(1000 + PC.HOVER_MS - 1);
check("not open before the hover delay", !st().open, st());
PC.updatePlates(1000 + PC.HOVER_MS);
check("open after the delay, for the person under the pointer, by hover", st().open && st().for === "nearmute" && st().by === "hover", st());
check("…names them: mic off, headphones off, a distance, and nothing about what it wasn't told", /nearmute/.test(card.textContent!) && icons() === "mic off|headphones off" && /4\.0 m/.test(card.textContent!), card.textContent);
const glyph = (k: string) => card.querySelector(`[data-k=${k}] svg`)?.outerHTML ?? "";
const offGlyph = glyph("hear");
check("…headphones off wears the crossed-out headphones glyph (data-on false)", card.querySelector("[data-k=hear]")?.getAttribute("data-on") === "false" && offGlyph.length > 0, card.querySelector("[data-k=hear]")?.outerHTML);
check("…beside the plate, right of it", card.dataset.side === "right" && parseFloat(card.style.left) > p.x, [card.dataset.side, card.style.left, p]);
{ const bus = (globalThis as any).__bus; let t = 1300;
  const says = (m: object | null) => { bus.emit("speech-state", m); PC.updatePlates(++t); return `${card.querySelector("[data-k=earshot]")?.textContent ?? ""},${said("ear")}`; };
  const far = { proximity: true, zone: null, inRange: ["nearhear"] }, seen = [says(null), says(far), says({ ...far, inRange: ["nearmute"] }), says({ proximity: false, zone: { id: "booth" }, inRange: [] }), says({ proximity: false, zone: null, inRange: [] })];
  check("…whether they're in earshot, only where the world or a room limits it", seen.join("|") === ",|out of earshot,out of earshot|in earshot,in earshot|out of earshot,out of earshot|,", seen); }
{ const r = remotes.get("nearmute"), { mic, hear } = r; let t = 1390;
  const says = (m: object) => { Object.assign(r, m); PC.updatePlates(++t); return said("via"); };
  const seen = [says({ via: "desktop" }), says({ via: "phone" }), says({ via: "mcp" }), says({ xrOn: true }), says({ xrOn: false, via: "vr" }), says({ via: "toaster" })];
  check("…what they're here with, VR only while they're in it, and nothing for a word it doesn't know", seen.join("|") === "desktop|phone|MCP|VR||", seen);
  says({ mic: undefined, hear: undefined });
  check("…and no word about a mic or headphones their client never mentioned", !card.querySelector("[data-k=mic],[data-k=hear]") && !/shared/.test(card.textContent!), card.textContent);
  says({ mic, hear, via: undefined }); }
{ const r = remotes.get("nearmute"), { mic, hear, declares } = r, bus = (globalThis as any).__bus; let t = 1440;
  const drawn = (on: boolean) => { Object.assign(r, { mic: on, hear: on, declares: "fox" }); bus.emit("speech-state", { proximity: true, zone: null, inRange: on ? ["nearmute"] : [] }); PC.updatePlates(++t); return ["mic", "hear", "ear"].map((k) => [glyph(k), card.querySelector(`[data-k=${k}]`)?.getAttribute("data-on")]); };
  const on = drawn(true), off = drawn(false), line = card.querySelector(".pc-line")?.textContent;
  check("…off is another drawing than on, not only another colour", on.every(([g, o], i) => g && off[i]![0] && g !== off[i]![0] && o === "true" && off[i]![1] === "false"), [on, off]);
  check("…its line says what they declared, in their own word, then earshot, then how far", /^fox · out of earshot · \d+\.\d m$/.test(line ?? ""), line);
  const firsts = ["ai", "agent", null].map((w) => { r.declares = w; PC.updatePlates(++t); return card.querySelector(".pc-line")?.textContent?.split(" · ")[0]; });
  check("…an AI reads AI, whichever word their software sent, and nothing declared adds nothing", firsts.join("|") === "AI|AI|out of earshot", firsts);
  Object.assign(r, { mic, hear, declares }); bus.emit("speech-state", null); PC.updatePlates(++t); }
const x0 = parseFloat(card.style.left); remotes.get("nearmute").avatar.root.position.x = -1; scene.updateMatrixWorld(true); const p2 = at("nearmute"); move(p2.x, p2.y); PC.updatePlates(1500);
check("follows the plate while the pointer rests on it", Math.abs((parseFloat(card.style.left) - x0) - (p2.x - p.x)) < 2, [x0, card.style.left, p, p2]);
move(1200, 650); PC.updatePlates(1600); PC.updatePlates(1600 + 249);
check("still open inside the leave grace", st().open);
PC.updatePlates(1600 + 251);
check("leaving plate and card closes it", !st().open, st());

// ---- occlusion, the other peer's content, Esc
remotes.get("nearhear").avatar.label.userData.occluded = true; p = at("nearhear"); move(p.x, p.y); PC.updatePlates(3000); PC.updatePlates(3400);
check("an occluded plate opens no card", !st().open, st());
remotes.get("nearhear").avatar.label.userData.occluded = false; PC.updatePlates(3500); PC.updatePlates(3900);
check("a hearing, busy peer's card: mic on, headphones on, busy", st().for === "nearhear" && icons() === "mic on|headphones on" && /busy/.test(card.textContent!), card.textContent);
remotes.get("nearhear").stalled = true; PC.updatePlates(3920);
{
  const pill = card.querySelector(".pc-pres");
  check("stalled peer renders with away mark and connection stalled label without losing busy (#530)",
    pill?.getAttribute("data-presence") === "away" && pill?.textContent === "connection stalled", pill?.outerHTML);
}
remotes.get("nearhear").stalled = false; PC.updatePlates(3940);
{
  const pill = card.querySelector(".pc-pres");
  check("clearing stalled restores the participant's voluntary busy pill (#530)",
    pill?.getAttribute("data-presence") === "busy" && pill?.textContent === "busy", pill?.outerHTML);
}
check("…headphones on wears a different glyph from headphones off", glyph("hear").length > 0 && glyph("hear") !== offGlyph, [glyph("hear").slice(0, 80), offGlyph.slice(0, 80)]);
check("Esc is claimed while the card is open", W.escapeIsClaimed() === "platecard", W.escapeIsClaimed());
const ev = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }); document.body.dispatchEvent(ev);   // a real key lands on the page
check("Esc closes it (and takes the key)", !st().open && ev.defaultPrevented, st());
check("…before the game's window-level fallback sees it, so closing the card is not also a cancel (#481)", seenAtWindow === true, seenAtWindow);
check("…and Esc is not claimed once it is closed", W.escapeIsClaimed() !== "platecard", W.escapeIsClaimed());
PC.updatePlates(4000); PC.updatePlates(4400);
check("…it does not reopen while the pointer still rests there (dismissed)", !st().open, st());
move(1200, 650); PC.updatePlates(4500); PC.updatePlates(4800); move(p.x, p.y); PC.updatePlates(4900); PC.updatePlates(5300);
check("…but does after leaving and coming back", st().open && st().for === "nearhear", st());
const statusRows = () => [...card.querySelectorAll("[data-k=status], .pc-chip")].map((r) => r.textContent).join("|"), plain = statusRows(), slashed = () => [...card.querySelectorAll(".pc-chip")].map((c) => /2l20 20|3l18 18/.test(c.innerHTML)).join();
status = { said: ["muted by you"], lets: { touch: "off", move: "on" } }; PC.updatePlates(5310); const told = [statusRows(), slashed()];
status = { said: [], lets: { touch: "always", move: "never" } }; PC.updatePlates(5315); told.push(statusRows(), slashed()); status = { said: [], lets: null }; PC.updatePlates(5320);
{ const seen = [["moderator", false], ["owner", true]].map(([role, owner], i) => { status = { said: [], lets: null, role: role as string, owner: owner as boolean }; PC.updatePlates(5321 + i); return `${said("owner")}/${/moderator|owner/.exec(card.textContent!)?.[0] ?? ""}`; });
  status = { said: [], lets: null }; PC.updatePlates(5324);
  check("…their role in a word, and an owner's as a crown", seen.join("|") === "/moderator|Owner/", seen); }
check("who may touch and move you shows as two chips that follow a change, what's off or never has a slash, and somebody blocked has none", plain === "" && statusRows() === ""
  && JSON.stringify(told) === JSON.stringify(["muted by you|touch off|move on", "true,false", "touch always|move never", "false,true"]), [plain, told, statusRows()]);
check("a mouse gets no buttons: it right-clicks the person", !card.querySelector("button"), card.innerHTML);
check("a right-click finds the person by their name tag, and nobody beside it", PC.plateAt(p.x, p.y)?.id === "nearhear" && PC.plateAt(1200, 650) === null, [PC.plateAt(p.x, p.y), PC.plateAt(1200, 650)]);
card.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 7, clientY: 9 }));
check("a right-click on the card opens their menu there and closes the card", menus.join() === "nearhear,7,9" && !st().open, [menus, st()]);

// ---- placement near the right edge: left of the plate; a plate too wide for either side: below it
const placeAt = (id: string, x: number, z: number, t: number) => { const r = remotes.get(id); r.avatar.root.position.set(x, 0, z); scene.updateMatrixWorld(true);
  move(1, 1); for (const dt of [0, 300, 600, 900]) PC.updatePlates(t + dt);   // away long enough to close and forget the dismissal
  const q = at(id); move(q.x, q.y); PC.updatePlates(t + 1000); PC.updatePlates(t + 1000 + PC.HOVER_MS); return q; };
remotes.delete("nearhear");
p = placeAt("nearmute", 3.6, -4, 6000);
check("near the right edge the card goes left of the plate, inside the window", st().open && card.dataset.side === "left" && parseFloat(card.style.left) + 180 < p.x && parseFloat(card.style.left) >= 8, [card.dataset.side, card.style.left, p]);
remotes.get("nearmute").avatar.label.scale.set(13, 1.6, 1);   // a plate ~1000 px wide at 4 m: no room beside it
p = placeAt("nearmute", 0, -4, 8000);
check("a plate with no room on either side puts the card below it", st().open && card.dataset.side === "below" && parseFloat(card.style.top) > p.y, [card.dataset.side, card.style.top, p]);
remotes.get("nearmute").avatar.label.scale.set(0.9, 0.11, 1);

// ---- VR: entering a session closes the desktop card
p = placeAt("nearmute", 0, -4, 10000);
const wasOpen = st().open; vrNow = true; let threw: unknown = null;
try { PC.updatePlates(11000); } catch (e) { threw = String(e); }   // an open card in VR builds its quad, which happy-dom can't draw
check("entering VR closes the desktop card and flips the module to VR", wasOpen && !threw && !st().open && st().vr === true, threw ?? st());
vrNow = false; PC.updatePlates(11100);
check("…and leaving VR flips it back", st().vr === false, st());

// ---- touch: a tap opens, a tap elsewhere closes, a long press is not a tap
const pt = (type: string, x: number, y: number, t: number) => { const e = new PointerEvent(type, { bubbles: true, clientX: x, clientY: y, pointerType: "touch" }); Object.defineProperty(e, "timeStamp", { value: t }); canvas.dispatchEvent(e); };
p = at("nearmute"); pt("pointerdown", p.x, p.y, 100); pt("pointerup", p.x, p.y, 200);
check("phone: a tap on a plate opens its card, with the one button that opens the menu", st().open && st().for === "nearmute" && st().by === "tap" && [...card.querySelectorAll("button")].map((b: any) => b.dataset.act).join() === "more", [st(), card.innerHTML]);
pt("pointerdown", 1200, 650, 1000);
check("phone: a tap elsewhere closes it", !st().open, st());
pt("pointerdown", p.x, p.y, 2000); pt("pointerup", p.x, p.y, 2000 + 650);
check("phone: a 650 ms press is not a tap", !st().open, st());
{ // a name that doesn't show (Settings ▸ Display): its person still has their card, and the empty air where it would be hasn't
  const { label: lab, head } = remotes.get("nearmute").avatar, v = head.getWorldPosition(new THREE.Vector3()).project(camera), on = (y: number, t: number) => { PC.close(); move(1200, 650); PC.updatePlates(t); PC.updatePlates(t + 900); move(p.x, y); PC.updatePlates(t + 1000); PC.updatePlates(t + 1000 + PC.HOVER_MS); return st().open; };
  lab.userData.cardVis = 1; lab.material.opacity = 0; const onName = on(p.y, 50_000), onHead = on((1 - v.y) / 2 * 720, 60_000); lab.userData.cardVis = 0.05; PC.updatePlates(70_000); const far = st().open;
  check("with their name off, somebody's card opens on their head, not on the empty place above it, and closes out of range", !onName && onHead && !far, [onName, onHead, far]); }
S.done();
