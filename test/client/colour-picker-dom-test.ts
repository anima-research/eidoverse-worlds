// test/client/colour-picker-dom-test.ts — the Inspector's colour field is a wheel, RGB and hex to type, and the last colours (R 12-23), its DOM rows
// under happy-dom: edit/widgets.js WIDGETS.color.dom, the edit it commits and the recents it keeps. The page's own wiring
// (the Inspector's Light card recolouring a real light) is test/client/colour-picker-probe.ts, in headless Chromium (G4-050).
//   BUN_RUNTIME_TRANSPILER_CACHE_PATH=0 bun test/client/colour-picker-dom-test.ts
// @ts-nocheck
import path from "node:path";
import { ENGINE } from "../gate/common.ts";
import { suite } from "../gate/suite.ts";

const { GlobalRegistrator } = await import("@happy-dom/global-registrator");
GlobalRegistrator.register();
try { localStorage.removeItem("eido-recent-colours"); } catch { /* none */ }
const W = await import(path.join(ENGINE, "client/lib/edit/widgets.js"));
const SU = suite("colour-picker-dom");
const { toHsv, fromHsv } = await import(path.join(ENGINE, "client/lib/edit/color-wheel.js"));
SU.ok([0, 0xffffff, 0xff0000, 0x00ff00, 0x0000ff, 0x123456, 0xffd9a0, 0x808080, 0x7f0001].every((c) => fromHsv(toHsv(c)) === c), "CP0 hue, saturation and brightness come back as the same colour");
const edits: [string, number, any?][] = [];
// the number field (field-panels.js), as much of it as the picker asks for
const stepper = (value: number, _f: any, commit: (v: number, o?: any) => void) => { const w: any = document.createElement("span"); w.num = document.createElement("input"); w.num.value = String(value); w.append(w.num);
  w.type = (v: number, o?: any) => commit(v, o); w.scrubbing = () => false; w.update = (nf: any) => { w.num.value = String(nf.value); }; return w; };
const field = (value: number) => ({ t: "color", k: "light.color", label: "colour", value });
const build = (value: number) => { const row = document.createElement("div"); document.body.append(row);
  W.WIDGETS.color.dom(field(value), { row, setLabel: () => {}, edit: (k: string, v: number, _i: any, o: any) => edits.push(o ? [k, v, o] : [k, v]), el: W.el, stepper }); return row; };
const $ = (row: Element, sel: string) => row.querySelector(sel) as any, nums = (row: Element) => [...row.querySelectorAll(".sp-pick-nums > span")].filter((x: any) => x.num) as any[];

let row = build(0xffd9a0);
SU.ok($(row, ".sp-picker").hidden && !$(row, "input[type=color]") && $(row, ".sp-color-sw").style.background === "#ffd9a0", "CP1 closed at first: a swatch in the lamp's colour, no native input", $(row, ".sp-color-sw").style.background);
$(row, ".sp-color-sw").click();
const faces = (r: Element) => nums(r).map((x) => +x.num.value).join();
SU.ok(!$(row, ".sp-picker").hidden && !!$(row, ".sp-wheel") && faces(row) === "255,217,160" && $(row, ".sp-pick-hex").value === "#ffd9a0", "CP2 the swatch opens a wheel, the colour's red, green and blue, and its hex", faces(row));
const key = (k: string, more = {}) => $(row, ".sp-wheel").dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true, ...more }));
const n0 = edits.length; key("ArrowDown"); const darker = edits.at(-1)?.[1] as number;
SU.ok(edits.length === n0 + 1 && toHsv(darker)[2] < 0.99 && Math.abs(toHsv(darker)[0] - toHsv(0xffd9a0)[0]) < 0.01, "CP3 an arrow key on the wheel makes it darker, its hue kept, written once", edits.at(-1));
nums(row)[2].type(200, { live: true }); const live = edits.at(-1); nums(row)[2].type(200); const pick = edits.at(-1)?.[1] as number;
SU.ok(live?.[2]?.live === true && (pick & 255) === 200 && pick >> 8 === darker >> 8 && edits.at(-1)?.length === 2, "CP4 dragging blue shows it as it goes, and letting go writes it, red and green as they were", [live, edits.at(-1)]);
// the Inspector repaints from the folded state: an update with the new value, and a rebuilt row for the same field
row.update(field(pick)); const rebuilt = build(pick);
const recent0 = (r: Element) => +$(r, ".sp-pick-recent .sp-pick-cell")?.dataset.c;
SU.ok(!$(row, ".sp-picker").hidden && recent0(row) === pick && !$(rebuilt, ".sp-picker").hidden && faces(rebuilt) === faces(row) && recent0(rebuilt) === pick,
  "CP5 …the picker stays open through the repaint (and a rebuild, its recents painted afresh), and the colour leads the recents", [faces(row), recent0(row), faces(rebuilt), recent0(rebuilt)]);
rebuilt.remove();
const type = (v: string) => { const h = $(row, ".sp-pick-hex"); h.value = v; h.dispatchEvent(new Event("change")); };
type("#123456"); const a = edits.at(-1)?.[1];
type("#abc"); const b = edits.at(-1)?.[1];
SU.ok(a === 0x123456 && b === 0xaabbcc, "CP6 a typed hex commits it; a three-digit hex is the CSS shorthand", [a, b]);
const n = edits.length; type("banana");
SU.ok(edits.length === n && $(row, ".sp-pick-hex").value === "#aabbcc", "CP7 nonsense in the hex field commits nothing, and the field shows the colour again", [edits.length - n, $(row, ".sp-pick-hex").value]);
[...row.querySelectorAll(".sp-pick-recent .sp-pick-cell")].find((x: any) => +x.dataset.c === pick)!.dispatchEvent(new Event("click"));   // the first pick again: it moves to the front, not a second copy
const recents = [...row.querySelectorAll(".sp-pick-recent .sp-pick-cell")].map((x: any) => +x.dataset.c);
SU.ok(JSON.stringify(recents.slice(0, 3)) === JSON.stringify([pick, 0xaabbcc, 0x123456]) && new Set(recents).size === recents.length, "CP8 recents are newest first, no repeats", recents);
SU.ok(JSON.parse(localStorage.getItem("eido-recent-colours") ?? "[]")[0] === pick, "CP9 …and kept for this viewer", localStorage.getItem("eido-recent-colours"));
// (#376 review 31) a fresh session reads them back: a new copy of the module (nothing in memory), its picker opened
{ const W2 = await import(path.join(ENGINE, "client/lib/edit/widgets.js") + "?fresh-session"); const r2 = document.createElement("div"); document.body.append(r2);
  W2.WIDGETS.color.dom(field(0x000000), { row: r2, setLabel: () => {}, edit: () => {}, el: W2.el, stepper }); $(r2, ".sp-color-sw").click();
  const back = [...r2.querySelectorAll(".sp-pick-recent .sp-pick-cell")].map((x: any) => +x.dataset.c);
  SU.ok(W2 !== W && back[0] === pick && back.length === recents.length, "CP9b …and a fresh session's picker shows them, read back from storage", { fresh: W2 !== W, back }); r2.remove(); }
$(row, ".sp-color-sw").click();
SU.ok($(row, ".sp-picker").hidden, "CP10 the swatch closes it again");
$(row, ".sp-color-sw").click(); $(row, ".sp-wheel").dispatchEvent(new Event("pointerdown", { bubbles: true })); const inside = !$(row, ".sp-picker").hidden; document.body.dispatchEvent(new Event("pointerdown", { bubbles: true }));
SU.ok(inside && $(row, ".sp-picker").hidden, "CP10b a press on the wheel keeps it open, and one anywhere else closes it", inside);
// Esc in the middle of a drag: the value it began on, said as an end with nothing to write; what the pointer still does says no more
{ const esc = () => { const e = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }); document.body.dispatchEvent(e); return e.defaultPrevented; };
  $(row, ".sp-wheel").dispatchEvent(new Event("pointerup"));   // the press above is let go
  const lamp = build(0x336699), wheel = $(lamp, ".sp-wheel"), at = (type: string, x: number, y: number) => wheel.dispatchEvent(Object.assign(new Event(type, { bubbles: true }), { clientX: x, clientY: y, button: 0, pointerId: 1 }));
  $(lamp, ".sp-color-sw").click(); wheel.getBoundingClientRect = () => ({ left: 0, top: 0, width: 100, height: 100 });
  const bar = document.createElement("div"); document.body.append(bar);
  W.WIDGETS.range.dom({ t: "range", k: "light.intensity", label: "brightness", value: 16, min: 0, max: 64, step: 1 }, { row: bar, setLabel: () => {}, edit: (k: string, v: number, _i: any, o: any) => edits.push(o ? [k, v, o] : [k, v]), el: W.el, stepper });
  const sl = $(bar, ".sp-range"), slide = (v: number) => { sl.value = String(v); sl.dispatchEvent(new Event("input")); };
  for (const [what, was, drag, after] of [
    ["the wheel", 0x336699, () => { at("pointerdown", 50, 50); at("pointermove", 60, 40); }, () => { at("pointermove", 40, 60); at("pointerup", 40, 60); }],
    ["the bar", 16, () => { sl.dispatchEvent(new Event("pointerdown")); slide(30); slide(40); }, () => { slide(50); sl.dispatchEvent(new Event("change")); }],
  ] as const) { const n = edits.length; drag(); const moved = edits.slice(n), took = esc(), end = edits.at(-1), m = edits.length; after();
    SU.ok(moved.length === 2 && moved.every((e) => e[2]?.live && !e[2].end) && took && end[1] === was && end[2]?.live === true && end[2].end === true && edits.length === m && !esc(), `CP12 Esc while ${what} is dragged puts it back and writes nothing`, edits.slice(n)); }
  bar.remove(); lamp.remove(); }
row.update({ ...field(pick), disabled: true }); $(row, ".sp-color-sw").click(); const m = edits.length; key("ArrowDown");
SU.ok($(row, ".sp-picker").hidden && edits.length === m, "CP11 a disabled field doesn't open, and commits nothing", [$(row, ".sp-picker").hidden, edits.length - m]);
SU.done();
