// typing-pill-test — a relayed typing frame reaches the page's pill: net.js's dispatch of {type: "typing", id} sets the
// remote body's nameplate (avatar.js setTyping → nameplate.js setTyping), and the plate's per-frame step draws the pill
// for that window and takes it down after. Last, the plate, pill and bubble sprites' depth settings (what covers what).
// The door's side (mcpl/typing-relay.ts) is typing-relay-test's.
//
//   BUN_RUNTIME_TRANSPILER_CACHE_PATH=0 bun test/client/typing-pill-test.ts
import { fileURLToPath } from "node:url";
import { plugin } from "bun";
import { stubResolve } from "../harness/stub.ts";
const here = (f: string) => fileURLToPath(new URL(f, import.meta.url));
plugin({
  name: "typing-pill-stubs",
  setup(b) {
    stubResolve(b, /^(\.\.?\/)+core\.js$/, () => ({ path: here("../stubs/core-stub.mjs") }));
    stubResolve(b, /^(\.\.?\/)+assets\.js$/, () => ({ path: here("../stubs/assets-stub.mjs") }));
    stubResolve(b, /^(\.\.?\/)+(render\/)?loadwork\.js$/, () => ({ path: here("../stubs/loadwork-stub.mjs") }));
  },
});
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { suite } from "../gate/suite.ts";
GlobalRegistrator.register();
globalThis.fetch = (() => new Promise(() => {})) as any;
(globalThis as any).Path2D ??= class Path2D { constructor(public d?: string) {} roundRect() {} };
const drawn: [string, any[]][] = [];
const ctx2d = new Proxy({}, { get: (_, k) => (k === "measureText" ? () => ({ width: 120, actualBoundingBoxAscent: 30, actualBoundingBoxDescent: 8 })
  : (...a: any[]) => { drawn.push([String(k), a]); }) });   // measureText: the name plate and a bubble size themselves by it
(HTMLCanvasElement.prototype as any).getContext = () => ctx2d;

const { THREE } = await import("../stubs/core-stub.mjs") as any;
const { Avatar } = await import("../../client/lib/avatar/avatar.js");
const { Nameplate } = await import("../../client/lib/avatar/nameplate.js");
const net: any = await import("../../client/lib/net.js");

const S = suite("typing-pill");
const check = (name: string, ok: unknown, detail?: unknown) => S.check(name, ok, detail);

// a remote body: the real Avatar's setTyping and the real Nameplate's, on a plate whose placement (measured against a
// rig, plateanchor-test's) is held still
const remoteBody = (id: string) => {
  const a: any = Object.assign(Object.create(Avatar.prototype), { id, root: new THREE.Object3D() });
  const label = new THREE.Sprite(new THREE.SpriteMaterial());
  a.plate = Object.assign(Object.create(Nameplate.prototype), { a, label, bubble: null, typing: null, _typingUntil: 0, _typingDrawAt: 0, _ownClear: 0,
    _placePlate() {}, _liftPlateForView() {} });
  a.root.add(label);
  return a;
};
const bo = remoteBody("bo"), mine = remoteBody("me");
const remotes = new Map<string, any>([["bo", { avatar: bo }], ["me", { avatar: mine }]]);
net.wireNet({ participants: { remotes } });
net.net.myId = "me";
const pill = (a: any, now: number) => { a.plate.update(1 / 60, now); return !!a.plate.typing?.visible; };

const t0 = performance.now();
check("(setup) no frame yet: no pill", !pill(bo, t0));
const t1 = performance.now(), clock = performance.now;
performance.now = () => t1;
try { net._dispatch({ type: "typing", id: "bo", to: null }); } finally { performance.now = clock; }
check("a relayed typing frame puts the pill up over that body", pill(bo, t1), JSON.stringify({ until: bo.plate._typingUntil, typing: !!bo.plate.typing }));
check("…and keeps it up for the frame's window (4 s)", pill(bo, t1 + 3999), bo.plate._typingUntil - t1);
check("…then takes it down when no frame renews it", !pill(bo, t1 + 4000), bo.plate._typingUntil - t1);
const t2 = t1 + 5000; drawn.length = 0;
performance.now = () => t2;
try { net._dispatch({ type: "typing", id: "bo", to: null, state: "mic" }); } finally { performance.now = clock; }
const micUp = pill(bo, t2);
const waves = drawn.filter(([k, a]) => k === "arc" && a[0] === 2 && a[1] === 0).map(([, a]) => a[2]), dots = drawn.filter(([k, a]) => k === "arc" && a[1] === 28 && a[2] === 5).length, icon = drawn.filter(([k, a]) => k === "stroke" && a[0] instanceof Path2D).length;
check("a frame with state mic shows the mic pill", micUp && bo.plate._typingState === "mic" && icon > 0 && JSON.stringify(waves) === "[15,20]" && dots === 0, JSON.stringify({ state: bo.plate._typingState, icon, waves, dots }));
// the speaker stops: 'off' takes the pill down on the next frame, not after the 4 s window, and shows no composing dots
// (voicemouths.js sends it as the room stops hearing you)
performance.now = () => t2 + 100;
try { net._dispatch({ type: "typing", id: "bo", to: null, state: "off" }); } finally { performance.now = clock; }
check("a frame with state off takes the pill down at once (no composing dots for the rest of the 4 s)",
  !pill(bo, t2 + 101) && bo.plate._typingState === null, JSON.stringify({ state: bo.plate._typingState, until: bo.plate._typingUntil - t2 }));
net._dispatch({ type: "typing", id: "me", to: null });
check("your own relayed frame draws no pill over your body (the world echoes it)", !pill(mine, performance.now()) && mine.plate._typingUntil === 0, String(mine.plate._typingUntil));

// What covers what, as far as the sprites' own settings say it (nameplate-card-probe rendered it until 12-06; no gated row
// renders it now): the name plate and the pill test depth, so a wall hides them, write none, and draw at a depth pulled
// toward the eye by plateClear (nameplate.js PLATE_DEPTH), so their own body's head does not cut them; a speech bubble
// skips the depth test, so no wall or body hides it. Whether the pull is ENOUGH, and pixels, are not asserted here.
bo.plate.repaintLabel(); bo.plate.say("hello");
{ const lab = bo.plate.label, pil = bo.plate.typing, bub = bo.plate.bubble;
  const d = (s: any) => s && { test: s.material.depthTest, write: s.material.depthWrite, pull: !!s.material.depthNode, clear: s.userData.plateClear, order: s.renderOrder };
  check("plate depth: the plate and the pill hide behind a wall and are pulled clear of their own body; a bubble skips the depth test",
    lab.material.depthTest === true && lab.material.depthWrite === false && !!lab.material.depthNode && lab.userData.plateClear > 0 && lab.occlusionTest === true
      && pil?.material.depthTest === true && pil.material.depthWrite === false && !!pil.material.depthNode
      && bub?.material.depthTest === false,
    JSON.stringify({ plate: d(lab), pill: d(pil), bubble: d(bub) })); }

S.done();
