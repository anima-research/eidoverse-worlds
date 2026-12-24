// panels — the schema factory's desktop renderer, run headless.
//
//   bun test/client/panels-test.ts
//
// What this binds: (1) typed entry with Maya's relative operators; (2) the
// shape key that decides in-place update vs rebuild; (3) that a same-shape
// repaint keeps the SAME nodes and lands the new value; (4) drag-to-scrub is
// absolute-from-origin (Godot's spinner: start + step × distance, never
// accumulated) with a live preview per move and ONE commit on release; (5) Esc
// mid-drag restores the start value and commits nothing; (6) a click that
// travelled never fires a row button (nav/action separation). Also: shift/ctrl
// on a drag, soft limits, disabled and driven rows, resolveDelta(Each), and a
// rebuild held while a field of the panel has focus.

import { pause } from "../gate/wait.ts";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
GlobalRegistrator.register();

// happy-dom has no pointer capture; model it on elements (see frames-resize-test)
(Element.prototype as any).setPointerCapture = function (id: number) { (this as any).__cap = id; };
(Element.prototype as any).releasePointerCapture = function (id: number) { (this as any).__cap = undefined; };

const P = await import("../../client/lib/edit/field-panels.js");
const { parseEntry, shapeKey, renderDOM, makeSchemaFrame, resolveDelta, getScrubFeel, setScrubFeel, scrubTravel } = await import("../../client/lib/edit/field-panels.js");

let pass = 0, fail = 0;
const check = (name: string, ok: boolean, detail = "") => {
  if (ok) { pass++; console.log(`  \x1b[32m✓\x1b[0m ${name}`); }
  else { fail++; console.log(`  \x1b[31m✗\x1b[0m ${name}${detail ? ` — ${detail}` : ""}`); }
};
const near = (a: number, b: number, eps = 1e-6) => Math.abs(a - b) < eps;

console.log("\nparseEntry — relative math:");
check("plain number", parseEntry("3.5", 0) === 3.5);
check("+=2 from 5 → 7", parseEntry("+=2", 5) === 7);
check("-=.5 from 5 → 4.5", parseEntry("-=.5", 5) === 4.5);
check("*=-1 mirrors", parseEntry("*=-1", 5) === -5);
check("/=2 halves", parseEntry("/=2", 5) === 2.5);
check("+=10% from 50 → 55", near(parseEntry("+=10%", 50)!, 55));
check("/=0 is refused", parseEntry("/=0", 5) === null);
check("garbage is refused", parseEntry("abc", 5) === null);

console.log("\nshapeKey — what counts as the same shape:");
const A = [{ t: "num", k: "x", label: "x", value: 1 }, { t: "group", k: "g", label: "G", open: true }, { t: "check", k: "c", value: true }];
const B = [{ t: "num", k: "x", label: "x!", value: 99 }, { t: "group", k: "g", label: "G", open: true }, { t: "check", k: "c", value: false }];
const C = [{ t: "num", k: "x", label: "x", value: 1 }, { t: "group", k: "g", label: "G", open: false }, { t: "check", k: "c", value: true }];
check("values and labels are not shape", shapeKey(A) === shapeKey(B));
check("a fold IS shape", shapeKey(A) !== shapeKey(C));
check("disabled IS shape", shapeKey(A) !== shapeKey([{ ...A[0], disabled: true }, A[1], A[2]]));

console.log("\nin-place update — same shape keeps the same nodes:");
{
  const sf = makeSchemaFrame("t-insp", { title: "t", x: 10, y: 10, w: 300, h: 200 });
  const calls: any[] = [];
  const edit = (...a: any[]) => calls.push(a);
  sf.set(A, edit);
  const body = sf.frame.body.querySelector(".schema-scroll")!;
  const num1 = body.querySelector(".sp-num") as HTMLInputElement;
  const chk1 = body.querySelector("input[type=checkbox]") as HTMLInputElement;
  check("first paint renders the number", num1?.value === "1", num1?.value);
  sf.set(B, edit);
  const num2 = body.querySelector(".sp-num") as HTMLInputElement;
  check("same-shape repaint keeps the SAME input node", num2 === num1);
  check("…and lands the new value", num2.value === "99", num2.value);
  check("…and the new label", body.querySelector(".sp-label")?.textContent === "x!");
  check("…and the checkbox state", (body.querySelector("input[type=checkbox]") as HTMLInputElement) === chk1 && chk1.checked === false);
  sf.set(C, edit);
  check("a fold change rebuilds (rows under a closed group vanish)", body.querySelector("input[type=checkbox]") === null);
}

console.log("\ntyped entry commits ONE value, on the wire scale:");
{
  const host = document.createElement("div");
  const calls: any[] = [];
  renderDOM(host, [{ t: "num", k: "yaw", value: Math.PI / 2, step: 5, deg: true }], (...a: any[]) => calls.push(a));
  const inp = host.querySelector(".sp-num") as HTMLInputElement;
  check("deg field shows degrees on the face", inp.value === "90", inp.value);
  inp.value = "+=45"; inp.dispatchEvent(new Event("change"));
  check("one commit", calls.length === 1, String(calls.length));
  check("…in radians (135°)", calls[0] && near(calls[0][1], Math.PI * 0.75), JSON.stringify(calls[0]));
  check("…with no live flag", calls[0] && !calls[0][3]?.live);
  inp.value = "nonsense"; inp.dispatchEvent(new Event("change"));
  check("garbage restores the face and commits nothing", inp.value === "135" && calls.length === 1, `${inp.value} / ${calls.length}`);
}

const pe = (type: string, x: number, extra: any = {}) =>
  new (globalThis as any).PointerEvent(type, { clientX: x, clientY: 0, button: 0, pointerId: 1, bubbles: true, ...extra });

console.log("\ndrag-to-scrub — absolute from origin, live then one commit:");
{
  const feel = getScrubFeel();
  check("the default scrub feel accelerates (R 10-04): 50 px travels further than 50 steps of perPx", feel.accel === true && scrubTravel(50) > 50, JSON.stringify(feel));
  setScrubFeel({ speed: "medium", accel: false });   // the laws below are pinned on the linear feel
}
{
  const host = document.createElement("div");
  const calls: any[] = [];
  renderDOM(host, [{ t: "num", k: "px", value: 2, step: 0.1, dp: 2 }], (...a: any[]) => calls.push(a));
  const inp = host.querySelector(".sp-num") as HTMLInputElement;
  inp.dispatchEvent(pe("pointerdown", 100));
  inp.dispatchEvent(pe("pointermove", 102));
  check("under the 4px slop nothing happens", calls.length === 0);
  inp.dispatchEvent(pe("pointermove", 150));
  inp.dispatchEvent(pe("pointermove", 200));
  inp.dispatchEvent(pe("pointermove", 150));   // wander back
  const lives = calls.filter((c) => c[3]?.live);
  check("every move previews live", lives.length === 3, String(lives.length));
  // perPx = step*0.2 = 0.02 → +50px = +1.00; the wander back lands EXACTLY on it
  check("value is start + step×distance (not accumulated)", near(lives[2][1], 3, 1e-9), String(lives[2][1]));
  check("the face tracks the drag", inp.value === "3", inp.value);
  inp.dispatchEvent(pe("pointerup", 150));
  const finals = calls.filter((c) => !c[3]?.live);
  check("release commits exactly once", finals.length === 1, String(finals.length));
  check("…with the final value", finals[0] && near(finals[0][1], 3, 1e-9));
}

console.log("\nEsc mid-drag restores the start and commits nothing:");
{
  const host = document.createElement("div");
  const calls: any[] = [];
  renderDOM(host, [{ t: "num", k: "px", value: 2, step: 0.1, dp: 2 }], (...a: any[]) => calls.push(a));
  const inp = host.querySelector(".sp-num") as HTMLInputElement;
  document.body.append(host); inp.focus();
  check("setup: the input has focus before the drag", document.activeElement === inp);
  inp.dispatchEvent(pe("pointerdown", 100));
  inp.dispatchEvent(pe("pointermove", 160));
  check("previewed away from start", inp.value === "3.2", inp.value);
  // the input was BLURRED when the drag armed: a real browser delivers the key
  // to the document, so that is where the test sends it (an element-targeted
  // dispatch here would pass on a listener the browser never reaches)
  check("arming blurred the input", document.activeElement !== inp);
  document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  const last = calls[calls.length - 1];
  check("face restored", inp.value === "2", inp.value);
  check("a live restore was dispatched (the preview must snap back)", last[3]?.live && near(last[1], 2));
  inp.dispatchEvent(pe("pointerup", 160));
  check("no commit after Esc", calls.every((c) => c[3]?.live));
  // the INTERNAL value must be back too, not just the face (a stale wire
  // would make the next relative edit compute from the abandoned drag)
  inp.value = "+=1"; inp.dispatchEvent(new Event("change"));
  const typed = calls[calls.length - 1];
  check("a relative edit after Esc computes from the restored value (2+1)", !typed[3]?.live && near(typed[1], 3), String(typed?.[1]));
  host.remove();
}

console.log("\na scrub's no-write exits say end:");
{
  const host = document.createElement("div");
  const calls: any[] = [];
  renderDOM(host, [{ t: "num", k: "px", value: 2, step: 0.1, dp: 2 }], (...a: any[]) => calls.push(a));
  const inp = host.querySelector(".sp-num") as HTMLInputElement;
  inp.dispatchEvent(pe("pointerdown", 100)); inp.dispatchEvent(pe("pointermove", 160)); inp.dispatchEvent(pe("pointermove", 170));
  check("SE1 the live moves of a scrub don't say end", calls.length === 2 && calls.every((c) => c[3]?.live && !c[3]?.end), JSON.stringify(calls));
  document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  check("SE2 Esc's restore says end (live, at the start)", calls.at(-1)?.[3]?.live && calls.at(-1)?.[3]?.end === true && near(calls.at(-1)[1], 2), JSON.stringify(calls.at(-1)));
  inp.dispatchEvent(pe("pointerup", 170));
  calls.length = 0;
  inp.dispatchEvent(pe("pointerdown", 100)); inp.dispatchEvent(pe("pointermove", 160)); inp.dispatchEvent(pe("pointermove", 100));
  inp.dispatchEvent(pe("pointerup", 100));
  check("SE3 a release back at the start writes nothing and says end (live, at the start)", calls.every((c) => c[3]?.live) && calls.at(-1)?.[3]?.end === true && near(calls.at(-1)[1], 2), JSON.stringify(calls));
}

console.log("\na second pointer mid-scrub:");
{
  const host = document.createElement("div");
  const calls: any[] = [];
  renderDOM(host, [{ t: "num", k: "px", value: 2, step: 0.1, dp: 2 }], (...a: any[]) => calls.push(a));
  const inp = host.querySelector(".sp-num") as HTMLInputElement;
  inp.dispatchEvent(pe("pointerdown", 100)); inp.dispatchEvent(pe("pointermove", 160));
  inp.dispatchEvent(pe("pointerdown", 300, { pointerId: 2 })); inp.dispatchEvent(pe("pointermove", 400, { pointerId: 2 }));
  inp.dispatchEvent(pe("pointerup", 400, { pointerId: 2 }));
  check("SE4 the second pointer's press, move and lift neither scrub nor end the armed scrub", inp.classList.contains("scrub") && calls.every((c) => c[3]?.live) && near(calls.at(-1)[1], 3.2), JSON.stringify(calls));
  inp.dispatchEvent(pe("pointerup", 160));
  const finals = calls.filter((c) => !c[3]?.live);
  check("SE4 …and the first pointer's lift commits the scrub once and ends it", finals.length === 1 && near(finals[0][1], 3.2) && !inp.classList.contains("scrub"), JSON.stringify({ finals, cls: inp.className }));
}

console.log("\na lost lift, a cancelled pointer:");
{
  const host = document.createElement("div");
  const calls: any[] = [];
  renderDOM(host, [{ t: "num", k: "px", value: 2, step: 0.1, dp: 2 }], (...a: any[]) => calls.push(a));
  const inp = host.querySelector(".sp-num") as HTMLInputElement;
  inp.dispatchEvent(pe("pointerdown", 100)); inp.dispatchEvent(pe("pointermove", 160));
  inp.dispatchEvent(pe("pointerdown", 300));
  const at = calls.length, finals0 = calls.filter((c) => !c[3]?.live);
  check("SE5 the same pointer pressing again ends the scrub whose lift was lost: committed once where it was (3.2)", finals0.length === 1 && near(finals0[0][1], 3.2) && !inp.classList.contains("scrub"), JSON.stringify({ calls, cls: inp.className }));
  inp.dispatchEvent(pe("pointermove", 360)); inp.dispatchEvent(pe("pointerup", 360));
  const after = calls.slice(at);
  check("SE5 …and the press scrubs afresh from there: 60 px on is 4.4, committed once at its lift", after.filter((c) => !c[3]?.live).length === 1 && near(after.at(-1)[1], 4.4) && !inp.classList.contains("scrub"), JSON.stringify(after));

  calls.length = 0;
  inp.dispatchEvent(pe("pointerdown", 100)); inp.dispatchEvent(pe("pointermove", 160));
  inp.dispatchEvent(pe("pointercancel", 160)); inp.dispatchEvent(pe("lostpointercapture", 160));
  check("SE6 a pointercancel mid-scrub writes nothing: the box restores and says end (live, at the start), as Esc", calls.every((c) => c[3]?.live) && calls.at(-1)?.[3]?.end === true && near(calls.at(-1)[1], 4.4) && !inp.classList.contains("scrub"), JSON.stringify({ calls, cls: inp.className }));
  const n = calls.length; inp.dispatchEvent(pe("pointerup", 160));
  check("SE6 …and a lift after it does nothing more", calls.length === n, JSON.stringify(calls.slice(n)));
}


console.log("\nSE7: a scrub that drifts vertically (cold read):");
{
  const host = document.createElement("div"); document.body.append(host);
  const calls: any[] = [];
  renderDOM(host, [{ t: "num", k: "px", label: "x", value: 2, step: 0.1, dp: 2 }], (...a: any[]) => calls.push(a), { icons: true });
  const inp = host.querySelector(".sp-num") as HTMLInputElement;
  inp.dispatchEvent(pe("pointerdown", 100, { clientY: 100 }));
  const m1 = pe("pointermove", 160, { clientY: 100 }); inp.dispatchEvent(m1);
  const m2 = pe("pointermove", 160, { clientY: 200 }); inp.dispatchEvent(m2);
  inp.dispatchEvent(pe("pointerup", 160, { clientY: 200 })); dispatchEvent(pe("pointerup", 160, { clientY: 200 }));
  check("SE7 an armed scrub that drifts down past its sideways travel still ends (a commit, or an end)", calls.some((c) => !c[3]?.live || c[3]?.end) && !inp.classList.contains("scrub"), JSON.stringify({ calls, cls: inp.className }));
  host.remove();
}

console.log("\nshift = fine, ctrl = snap:");
{
  const host = document.createElement("div");
  const calls: any[] = [];
  renderDOM(host, [{ t: "num", k: "px", value: 2, step: 0.1, dp: 2 }], (...a: any[]) => calls.push(a));
  const inp = host.querySelector(".sp-num") as HTMLInputElement;
  inp.dispatchEvent(pe("pointerdown", 100));
  inp.dispatchEvent(pe("pointermove", 150));                        // +50px → +1.00
  inp.dispatchEvent(pe("pointermove", 200, { shiftKey: true }));    // +50px at 0.1× → +0.10
  check("shift scales the travel by 0.1", near(calls[calls.length - 1][1], 3.1, 1e-9), String(calls[calls.length - 1][1]));
  inp.dispatchEvent(pe("pointermove", 213, { ctrlKey: true }));     // 3.1 + 0.26 → 3.36 → snaps to 3
  check("ctrl snaps to whole units", calls[calls.length - 1][1] === 3, String(calls[calls.length - 1][1]));
  inp.dispatchEvent(pe("pointerup", 213, { ctrlKey: true }));
}

console.log("\nsoft limit bounds the drag, typing passes both bounds (the door judges a typed value: scale to 1000):");
{
  const host = document.createElement("div");
  const calls: any[] = [];
  renderDOM(host, [{ t: "num", k: "b", value: 10, step: 1, dp: 0, min: 0, softMax: 20 }], (...a: any[]) => calls.push(a));
  const inp = host.querySelector(".sp-num") as HTMLInputElement;
  inp.dispatchEvent(pe("pointerdown", 0));
  inp.dispatchEvent(pe("pointermove", 500));          // +100 nominal → soft-capped
  check("drag stops at the soft max", inp.value === "20", inp.value);
  inp.dispatchEvent(pe("pointerup", 500));
  inp.value = "50"; inp.dispatchEvent(new Event("change"));
  check("typing exceeds the soft max", inp.value === "50", inp.value);
  inp.value = "-5"; inp.dispatchEvent(new Event("change"));
  // typed is written AS TYPED, past either bound (edit/field-panels.js sendTyped): the door's own check refuses an out-of-range edit
  // and says why (editor-range-test), so the panel clamps nothing (#260 r3 I256)
  check("…and past the hard min too: typed is as typed (the door refuses and says why)", inp.value === "-5", inp.value);
}

console.log("\na stored value outside the soft range isn't snapped into it by the first pixel of a drag (cold read: glow strength 0.3 under a 0.8 floor):");
{
  const host = document.createElement("div");
  const calls: any[] = [];
  renderDOM(host, [{ t: "num", k: "g", value: 0.3, step: 0.05, dp: 2, min: 0, max: 2, softMin: 0.8, softMax: 1.25 }], (...a: any[]) => calls.push(a));
  const inp = host.querySelector(".sp-num") as HTMLInputElement;
  inp.dispatchEvent(pe("pointerdown", 0)); inp.dispatchEvent(pe("pointermove", 5));
  const first = calls.at(-1)?.[1];
  inp.dispatchEvent(pe("pointermove", 2000)); const far = calls.at(-1)?.[1]; inp.dispatchEvent(pe("pointerup", 2000));
  check("a drag from 0.3 moves from 0.3 (not 0.8), and still stops at the soft max", typeof first === "number" && first > 0.29 && first < 0.5 && far === 1.25, JSON.stringify({ first, far }));
}

console.log("\nnav/action separation — a click that travelled fires nothing:");
{
  const sf = makeSchemaFrame("t-guard", { title: "t", x: 10, y: 10, w: 300, h: 200 });
  const calls: any[] = [];
  sf.set([{ t: "btn", k: "boom", label: "remove", danger: true }], (...a: any[]) => calls.push(a));
  const scroll = sf.frame.body.querySelector(".schema-scroll")!;
  const btn = scroll.querySelector(".sp-btn") as HTMLButtonElement;
  btn.dispatchEvent(pe("pointerdown", 100));
  btn.dispatchEvent(new (globalThis as any).MouseEvent("click", { clientX: 130, clientY: 0, bubbles: true }));
  check("moved 30px → the button did NOT fire", calls.length === 0, String(calls.length));
  btn.dispatchEvent(pe("pointerdown", 100));
  btn.dispatchEvent(new (globalThis as any).MouseEvent("click", { clientX: 101, clientY: 0, bubbles: true }));
  check("a still click fires", calls.length === 1 && calls[0][0] === "boom", String(calls.length));
}

console.log("\ndisabled and driven:");
{
  const host = document.createElement("div");
  const calls: any[] = [];
  renderDOM(host, [{ t: "num", k: "x", value: 1, disabled: true }, { t: "num", k: "y", value: 1, driven: "motion" }], (...a: any[]) => calls.push(a));
  const [dis, drv] = [...host.querySelectorAll(".sp-num")] as HTMLInputElement[];
  dis.dispatchEvent(pe("pointerdown", 0)); dis.dispatchEvent(pe("pointermove", 100)); dis.dispatchEvent(pe("pointerup", 100));
  check("a disabled number ignores the drag", calls.length === 0 && dis.disabled);
  check("a driven row is tinted and titled", drv.closest(".sp-row")!.classList.contains("driven") && /motion/.test((drv.closest(".sp-row") as HTMLElement).title));
}

console.log("\nresolveDelta — a VR stepper's {axis, delta} becomes the number the DOM sends:");
{
  const F = [{ t: "num", k: "a", value: 16 }, { t: "vec3", k: "p", value: [1, 2, 3] }];
  check("num + delta", resolveDelta(F, "a", { axis: null, delta: 1 }) === 17);
  check("vec3 axis delta keeps the other components", JSON.stringify(resolveDelta(F, "p", { axis: 2, delta: 0.5 })) === "[1,2,3.5]");
  check("a plain number passes through", resolveDelta(F, "a", 40) === 40);
  check("an unknown key is null, never an object", resolveDelta(F, "zz", { axis: null, delta: 1 }) === null);
}

console.log("\nresolveDeltaEach — a stepper over a multi-selection steps each thing from its OWN value (house I203):");
{
  const own = { a: { t: "num", k: "x", value: 1 }, b: { t: "num", k: "x", value: 10 }, c: { t: "vec3", k: "x", value: [0, 5, 0] } };
  const painted = [{ t: "num", k: "ed:x", value: 1 }];
  const each = typeof P.resolveDeltaEach === "function" ? P.resolveDeltaEach(["a", "b"], "ed:x", { axis: null, delta: 2 }, (id) => own[id], painted) : null;
  check("each id gets its own value plus the delta", each?.get("a") === 3 && each?.get("b") === 12, JSON.stringify(each && [...each]));
  const v3 = typeof P.resolveDeltaEach === "function" ? P.resolveDeltaEach(["c"], "ed:x", { axis: 1, delta: 1 }, (id) => own[id], painted) : null;
  check("…a vec3 steps its own axis", JSON.stringify(v3?.get("c")) === "[0,6,0]", JSON.stringify(v3 && [...v3]));
  const fb = typeof P.resolveDeltaEach === "function" ? P.resolveDeltaEach(["z"], "ed:x", { axis: null, delta: 2 }, () => null, painted) : null;
  check("…a thing with no field of its own falls back to the painted value", fb?.get("z") === 3, JSON.stringify(fb && [...fb]));
  const plain = typeof P.resolveDeltaEach === "function" ? P.resolveDeltaEach(["a", "b"], "ed:x", 7, (id) => own[id], painted) : null;
  check("…and a plain number goes to every id as it is", plain?.get("a") === 7 && plain?.get("b") === 7);
}

console.log("\nsoft limits are LIVE across an in-place update (typing past softMax raises the next drag's cap):");
{
  const sf = makeSchemaFrame("t-soft", { title: "t", x: 10, y: 10, w: 300, h: 200 });
  const calls: any[] = [];
  const edit = (...a: any[]) => calls.push(a);
  const F = (v: number) => [{ t: "num", k: "b", value: v, step: 1, dp: 0, min: 0, softMax: Math.max(64, v) }];
  sf.set(F(16), edit);
  const inp = sf.frame.body.querySelector(".sp-num") as HTMLInputElement;
  sf.set(F(120), edit);                       // same shape: update in place, softMax now 120
  check("same node", sf.frame.body.querySelector(".sp-num") === inp);
  // off the origin: happy-dom gives every frame a zero rect, so (0,0) sits in
  // windows.js's document-level resize band and the FRAME takes the pointer
  inp.dispatchEvent(pe("pointerdown", 300)); inp.dispatchEvent(pe("pointermove", 400)); inp.dispatchEvent(pe("pointerup", 400));
  // the drag previews at the cap and ends where it began → nothing to commit;
  // the binding is that no preview ever went ABOVE the refreshed cap, and none sat at the stale one
  check("drag from 120 previews at the NEW softMax (120), never the stale 64", calls.length > 0 && calls.every((c) => c[1] === 120), JSON.stringify(calls.map((c) => c[1])));
}

console.log("\nguard forgets its origin after a release outside the scroller:");
{
  const sf = makeSchemaFrame("t-guard2", { title: "t", x: 10, y: 10, w: 300, h: 200 });
  const calls: any[] = [];
  sf.set([{ t: "btn", k: "go", label: "go" }], (...a: any[]) => calls.push(a));
  const btn = sf.frame.body.querySelector(".sp-btn") as HTMLButtonElement;
  btn.dispatchEvent(pe("pointerdown", 200));
  document.dispatchEvent(pe("pointerup", 900));                 // released far away, no click reached the scroller
  await new Promise((r) => setTimeout(r, 5));
  btn.dispatchEvent(new (globalThis as any).MouseEvent("click", { clientX: 0, clientY: 0, bubbles: true }));   // keyboard activation
  check("a later keyboard click fires", calls.length === 1, String(calls.length));
}

console.log("\nfields updated IN PLACE revert to the CURRENT value, not the one they were built with:");
{
  const sf = makeSchemaFrame("t-stale", { title: "t", x: 10, y: 10, w: 300, h: 200 });
  const calls: any[] = [];
  const edit = (...a: any[]) => calls.push(a);
  sf.set([{ t: "text", k: "name", label: "name", value: "one" }], edit);
  sf.set([{ t: "text", k: "name", label: "name", value: "two" }], edit);    // same shape → update(), not a rebuild
  const inp = sf.frame.body.querySelector(".sp-text") as HTMLInputElement;
  check("the update reached the input", inp.value === "two", inp.value);
  inp.focus(); inp.value = "typed";
  inp.dispatchEvent(new (globalThis as any).KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  check("Esc restores the current value (two), not the build-time one (one)", inp.value === "two", inp.value);
  check("…and commits nothing", calls.length === 0, JSON.stringify(calls));
}

console.log("\na held rebuild waits while focus moves to another field of the same panel (house I198):");
{
  const sf = makeSchemaFrame("t-hold", { title: "t", x: 10, y: 10, w: 300, h: 200 });
  const edit = () => {};
  const two = (extra = false) => [{ t: "text", k: "a", label: "a", value: "1" }, { t: "text", k: "b", label: "b", value: "2" }, ...(extra ? [{ t: "info", label: "new", value: "row" }] : [])];
  sf.set(two(), edit);
  const [a, b] = [...sf.frame.body.querySelectorAll(".sp-text")] as HTMLInputElement[];
  a.focus();
  sf.set(two(true), edit);                      // a new shape while a field is focused: held
  b.focus();                                   // Tab to the panel's other field
  await new Promise((r) => setTimeout(r, 5));
  check("the panel was not rebuilt under the field just focused", b.isConnected && document.activeElement === b, `connected ${b.isConnected}, active ${(document.activeElement as any)?.className}`);
  b.blur();
  await new Promise((r) => setTimeout(r, 5));
  check("…and focus leaving the panel paints the held state", !b.isConnected && /new/.test(sf.frame.body.textContent ?? ""), `connected ${b.isConnected}`);
}

console.log("\na rebuild waits for the pointer: the field being dragged is never taken from under it:");
{
  const sf = makeSchemaFrame("t-press", { title: "t", x: 10, y: 10, w: 300, h: 200 });
  const said: any[] = []; const edit = (_k: string, v: any, _i: any, o: any) => said.push(o?.live ? "live" : v);
  const fields = (extra = false) => [{ t: "range", k: "r", label: "r", value: 1, min: 0, max: 10, step: 1 }, { t: "num", k: "n", label: "n", value: 1, step: 1 }, ...(extra ? [{ t: "info", label: "new", value: "row" }] : [])];
  sf.set(fields(), edit, "lamp");
  const find = (sel: string) => sf.frame.body.querySelector(sel) as HTMLInputElement;
  const at = (type: string, x: number) => find(".sp-f-num .sp-num").dispatchEvent(new (window as any).PointerEvent(type, { bubbles: true, button: 0, pointerId: 1, clientX: x, clientY: 5 }));
  const bar = find(".sp-range"), num = find(".sp-f-num .sp-num");
  bar.focus();                       // the bar was used last
  sf.set(fields(), edit, "lamp"); at("pointerdown", 10); num.focus(); await pause("the panel's own zero-length timers run", 5); at("pointermove", 30); await pause("the panel's own zero-length timers run", 5);
  sf.set(fields(true), edit, "lamp"); at("pointermove", 60); await pause("the panel's own zero-length timers run", 5);   // …and somebody adds a row meanwhile
  check("a new row doesn't rebuild the panel under a drag", num.isConnected && said.length === 2, JSON.stringify([num.isConnected, said]));
  num.dispatchEvent(new (window as any).PointerEvent("pointerup", { bubbles: true, button: 0, pointerId: 1, clientX: 60, clientY: 5 })); await pause("the panel's own zero-length timers run", 5);
  check("…the lift writes, and then the new row is there", typeof said.at(-1) === "number" && /new/.test(sf.frame.body.textContent ?? ""), JSON.stringify(said));
  find(".sp-range").focus(); sf.set(fields(), edit, "lamp"); sf.set([...fields(), { t: "info", label: "else", value: "" }], edit, "chair");
  check("…and a bar left focused doesn't keep one thing's fields on show for the next", /else/.test(sf.frame.body.textContent ?? ""));
  sf.set(fields(), edit, "lamp"); const old = find(".sp-f-num .sp-num"); at("pointerdown", 10); sf.set(fields(true), edit, "chair");
  check("another thing's fields never wait", !old.isConnected);
  document.dispatchEvent(new (window as any).PointerEvent("pointerup", { bubbles: true, pointerId: 1 })); await pause("the panel's own zero-length timers run", 5);
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
