// vr-panel-drag-test — VR laser drag capture on dom-quad.js + htmlmesh.js:
// sliders (input[type=range]), colour wheels (.sp-wheel via makeColorWheel), and [data-drag] controls receive
// pointerdown/pointermove/pointerup/pointercancel instead of scrolling the panel on laser drag.
//   BUN_RUNTIME_TRANSPILER_CACHE_PATH=0 bun test/client/vr-panel-drag-test.ts
// @ts-nocheck
import { fileURLToPath } from "node:url";
import { plugin } from "bun";
import { stubResolve } from "../harness/stub.ts";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import * as THREE from "three";
import { suite } from "../gate/suite.ts";

const here = (p: string) => fileURLToPath(new URL(p, import.meta.url));
plugin({
  name: "vr-panel-drag-stubs",
  setup(b) {
    stubResolve(b, /^(\.\.?\/)+core\.js$/, () => ({ path: here("../stubs/core-stub.mjs") }));
    stubResolve(b, /^(\.\.?\/)+base\.js$/, () => ({ path: here("../stubs/core-stub.mjs") }));
    b.onResolve({ filter: /quad-colour\.js$/ }, () => ({ path: "quadcolour", namespace: "vr-drag-stub" }));
    b.onLoad({ filter: /.*/, namespace: "vr-drag-stub" }, () => ({ contents: "export const quadMaterial = () => {};", loader: "js" }));
  },
});
GlobalRegistrator.register();
(globalThis as any).Path2D ??= class Path2D {};
(globalThis as any).requestAnimationFrame ??= (f: any) => setTimeout(f, 0);
(HTMLCanvasElement.prototype as any).getContext = () => new Proxy({
  measureText: (t: string) => ({ width: t.length * 8 }),
} as any, { get: (o, k) => (k in o ? o[k] : () => {}), set: () => true });

const { makeColorWheel } = await import("../../client/lib/edit/color-wheel.js");
const windows = await import("../../client/lib/ui/windows.js");
const dq = await import("../../client/lib/xr/dom-quad.js");

const S = suite("vr-panel-drag");
const check = (name: string, ok: unknown, detail?: unknown) => S.check(name, ok, detail);

// Build a 300x300 scrollable panel containing a range slider, a real makeColorWheel, and a [data-drag] item.
const panel = document.createElement("div");
panel.style.overflowY = "auto";
Object.defineProperty(panel, "scrollHeight", { value: 600, configurable: true });
Object.defineProperty(panel, "clientHeight", { value: 300, configurable: true });
const rectOf = (l: number, t: number, w: number, h: number) => ({ left: l, top: t, right: l + w, bottom: t + h, width: w, height: h, x: l, y: t });
panel.getBoundingClientRect = () => rectOf(10, 20, 300, 300);

const slider = document.createElement("input");
slider.type = "range";
slider.min = "0";
slider.max = "10";
slider.step = "0.5";
slider.value = "2";
slider.getBoundingClientRect = () => rectOf(30, 40, 200, 24);

const picks: Array<[number, boolean | null]> = [];
const wheel = makeColorWheel(
  (tag: string, cls?: string) => { const n = document.createElement(tag); if (cls) n.className = cls; return n; },
  (c: number, done: boolean | null) => picks.push([c, done]),
  () => () => {},
);
wheel.show(0xff0000);
wheel.root.getBoundingClientRect = () => rectOf(30, 90, 120, 120);
for (const c of wheel.root.children) (c as any).getBoundingClientRect = () => rectOf(30, 90, 120, 120);

const dragItem = document.createElement("div");
dragItem.setAttribute("data-drag", "card");
dragItem.getBoundingClientRect = () => rectOf(30, 230, 100, 30);

panel.append(slider, wheel.root, dragItem);

// Register panel as an XR frame and enter dom-quad so domQuadsPress/Drag/Release run end-to-end!
const api = windows.makeFrame("world", { title: "World" });
api.el.append(panel);
Object.defineProperty(api.el, "offsetWidth", { value: 300, configurable: true });
Object.defineProperty(api.el, "offsetHeight", { value: 300, configurable: true });
api.el.getBoundingClientRect = () => rectOf(10, 20, 300, 300);
const rig = new THREE.Group();
dq.domQuadsEnter(rig);
dq.domQuadsSetShown(true);
rig.updateMatrixWorld(true);
const mesh = rig.children.find((c: any) => c.material?.map?.dom === api.el) as any;
mesh.position.set(0, 1.5, -1);
mesh.rotation.set(0, 0, 0);
mesh.updateMatrixWorld(true);

// Helper: aim a laser ray from eye=(0, 1.5, 0) at UV (u, vDown) on the quad mesh.
const eye = new THREE.Vector3(0, 1.5, 0);
const rayAtUv = (u: number, vDown: number) => {
  const w = mesh.geometry.parameters.width, h = mesh.geometry.parameters.height;
  const local = new THREE.Vector3((u - 0.5) * w, (0.5 - vDown) * h, 0);
  const world = local.applyMatrix4(mesh.matrixWorld);
  return { matrixWorld: new THREE.Matrix4().lookAt(eye, world, new THREE.Vector3(0, 1, 0)).setPosition(eye) };
};

// 1. Real domQuadsPress/Drag/Release scrubs input[type=range] with clamping+step, fires input/change, schedules redraw, and never scrolls
{
  const inputs: string[] = [];
  let changes = 0;
  slider.addEventListener("input", () => inputs.push(slider.value));
  slider.addEventListener("change", () => changes++);
  const map = mesh.material.map;
  map.scheduleUpdate = null;
  panel.scrollTop = 0;

  // u=0.5 -> px=160 -> on slider (30..230), t=130/200=0.65 -> val=6.5; vDown=32/300 -> py=52 (inside slider 40..64)
  const pr = dq.domQuadsPress(rayAtUv(0.5, 32 / 300));
  const cap1 = pr?.press?.capture;
  const afterDown = slider.value;
  // Drag right + down (> DRAG_PX vertically so an uncaptured press would scroll!) to u=0.75 -> px=235 -> clamped t=1 -> val=10
  dq.domQuadsDrag(rayAtUv(0.75, 120 / 300), pr.press);
  const afterMove = slider.value;
  dq.domQuadsRelease(pr.press);
  const scheduled = map.scheduleUpdate !== null;
  if (map.scheduleUpdate) { clearTimeout(map.scheduleUpdate); map.scheduleUpdate = null; }
  check("domQuadsPress/Drag/Release scrubs input[type=range] with clamping+step, fires input/change, schedules redraw, and never scrolls",
    cap1 === slider && afterDown === "6.5" && afterMove === "10" && inputs.length === 2 && changes === 1 && scheduled && panel.scrollTop === 0,
    JSON.stringify({ cap: cap1?.tagName, afterDown, afterMove, inputs, changes, scheduled, scrollTop: panel.scrollTop }));
}

// 2. Real domQuadsPress/Drag/Release drives makeColorWheel hue drag to commit, and hiding mid-drag cancels & restores colour
{
  picks.length = 0;
  panel.scrollTop = 0;
  // Wheel rect is (30..150, 90..210) inside panel (10..310, 20..320). Top of hue ring: (90, 95) -> uv (80/300, 75/300). Right: (145, 150) -> (135/300, 130/300).
  const pr = dq.domQuadsPress(rayAtUv(80 / 300, 75 / 300));
  const cap2 = pr?.press?.capture;
  const busyDuring = wheel.busy();
  dq.domQuadsDrag(rayAtUv(135 / 300, 130 / 300), pr.press);
  dq.domQuadsRelease(pr.press);
  const busyAfterUp = wheel.busy();
  const committed = picks.at(-1);
  const scrolledDuringWheel = panel.scrollTop;

  // Now drag again and hide panel mid-drag (B/Y hide) -> release must dispatch pointercancel and restore committed colour
  picks.length = 0;
  const pr2 = dq.domQuadsPress(rayAtUv(80 / 300, 75 / 300));
  dq.domQuadsDrag(rayAtUv(35 / 300, 130 / 300), pr2.press);
  dq.domQuadsHideToggle();
  dq.domQuadsRelease(pr2.press);
  const cancelled = picks.at(-1);
  dq.domQuadsHideToggle();
  check("domQuadsPress/Drag/Release drives makeColorWheel without scrolling and restores colour on mid-drag hide (pointercancel)",
    cap2 === wheel.root && busyDuring && !busyAfterUp && scrolledDuringWheel === 0
      && committed?.[1] === true && committed[0] !== 0xff0000
      && !wheel.busy() && cancelled?.[1] === null && cancelled[0] === committed[0],
    JSON.stringify({ busyDuring, busyAfterUp, scrolledDuringWheel, committed, cancelled, busyEnd: wheel.busy() }));
}

// 3. controlAt marks .sp-wheel and [data-drag] as interactive VR controls
{
  const wheelCtrl = dq.controlAt(mesh.material.map, 80 / 300, 130 / 300);
  const dragCtrl = dq.controlAt(mesh.material.map, 50 / 300, 225 / 300);
  check("dom-quad controlAt marks .sp-wheel and [data-drag] as interactive VR controls",
    wheelCtrl === wheel.root && dragCtrl === dragItem,
    JSON.stringify({ wheelCtrl: wheelCtrl?.className, dragCtrl: dragCtrl?.getAttribute?.("data-drag") }));
}

// 4. Real Inspector WIDGETS.range: normal commit, cancel restores + accepts external updates, detached mid-drag drops cleanly, disabled bar is ignored
{
  const W: any = await import("../../client/lib/edit/widgets.js");
  const edits: Array<[number, any]> = [];
  const bar = document.createElement("div");
  panel.append(bar);
  bar.getBoundingClientRect = () => rectOf(20, 262, 280, 30);
  const f = { t: "range", k: "light.intensity", label: "b", value: 16, min: 0, max: 64, step: 1 };
  const elm = (t: string, c?: string) => { const n = document.createElement(t); if (c) n.className = c; return n; };
  const mount = () => {
    bar.replaceChildren();
    W.WIDGETS.range.dom(f, {
      row: bar, setLabel: () => {}, edit: (_k: any, v: number, _i: any, o: any) => edits.push([v, o ?? "COMMIT"]), el: elm,
      stepper: () => { const s: any = elm("span"); s.update = () => {}; s.scrubbing = () => false; s.num = elm("input"); return s; },
    });
    const sl: any = bar.querySelector(".sp-range");
    sl.getBoundingClientRect = () => sl.isConnected ? rectOf(30, 265, 200, 20) : rectOf(0, 0, 0, 0);
    return sl;
  };

  // (a) Cancel mid-drag restores starting value (16) and unblocks subsequent remote update (3)
  const sl = mount();
  edits.length = 0;
  const pCancel = dq.domQuadsPress(rayAtUv(0.3, 255 / 300));
  dq.domQuadsDrag(rayAtUv(0.5, 255 / 300), pCancel.press);
  dq.domQuadsRelease(pCancel.press, true);
  const afterCancel = sl.value;
  const cancelEndedLive = edits.at(-1)?.[0] === 16 && edits.at(-1)?.[1]?.end === true;
  (bar as any).update({ ...f, value: 3 });
  const afterRemote = sl.value;

  // (b) Detached mid-drag (other hand selects a different thing) must NOT jump to max (64), scroll on later drag frames, or commit
  const s2 = mount();
  edits.length = 0;
  panel.scrollTop = 0;
  const pDet = dq.domQuadsPress(rayAtUv(0.3, 255 / 300));
  const beforeDetach = s2.value;
  bar.remove();
  dq.domQuadsDrag(rayAtUv(0.31, 255 / 300), pDet.press);
  dq.domQuadsDrag(rayAtUv(0.31, 120 / 300), pDet.press);
  dq.domQuadsRelease(pDet.press);
  const detachedOk = s2.value === beforeDetach && panel.scrollTop === 0 && !edits.some(([, o]) => o === "COMMIT");

  // (c) Disabled mid-drag cancels cleanly on release (even after drag frames), and already-disabled bar is not captured
  panel.append(bar);
  const s3 = mount();
  edits.length = 0;
  const pMidDis = dq.domQuadsPress(rayAtUv(0.3, 255 / 300));
  dq.domQuadsDrag(rayAtUv(0.5, 255 / 300), pMidDis.press);
  s3.disabled = true;
  dq.domQuadsDrag(rayAtUv(0.6, 255 / 300), pMidDis.press);
  dq.domQuadsRelease(pMidDis.press);
  const midDisabledOk = s3.value === "16" && edits.at(-1)?.[0] === 16 && edits.at(-1)?.[1]?.end === true;
  edits.length = 0;
  const pDis = dq.domQuadsPress(rayAtUv(0.5, 255 / 300));
  if (pDis?.press) dq.domQuadsRelease(pDis.press);
  const disabledOk = midDisabledOk && !pDis?.press?.capture && s3.value === "16" && edits.length === 0;

  check("WIDGETS.range handles VR cancel (restores + accepts updates), mid-drag detach (no jump/commit), and disabled lock",
    afterCancel === "16" && cancelEndedLive && afterRemote === "3" && detachedOk && disabledOk,
    JSON.stringify({ afterCancel, cancelEndedLive, afterRemote, detachedOk, disabledOk }));
}

dq.domQuadsExit(rig);
api?.destroy?.();
S.done();
