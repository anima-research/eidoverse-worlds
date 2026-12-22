// shot-settle-test — a renderer waits for the world as long as the server says it may, headless.
//
//   bun test/client/shot-settle-test.ts
//
// net_capture.js settle() waits for a just-arrived renderer's world to finish loading before it captures (no half
// builds). It used to stop at a fixed 20 s while the server would wait 40 s for a summoned roamer, so a world that
// finished loading at 22 s became a failed first screenshot (2026-10-24). Each screenshot now carries `wait` from the server
// (server/screenshots.ts dispatch), and settle uses it.
//
// The real net_capture.js + real fp_view.js, in a fresh process per case, with its browser-only imports (core.js,
// remotes.js, capture.js, world.js) stubbed and the readiness probe scripted: the world becomes ready after `readyAt`
// own clock, which runs virtual (net_capture.js settleClock): each 250 ms pause moves it at once, so the times are exact.

import { join } from "node:path";
import { suite } from "../gate/suite.ts";

const S = suite("shot-settle");
const check = (name: string, cond: unknown, detail?: unknown) => S.check(name, cond, detail);
const ROOT = join(import.meta.dir, "..", "..");

/** Ask the real capture() for a frame: the world is ready after `readyAt` ms (never, if null); `wait` is the
 *  server's budget (absent, if undefined). Returns what it answered and how long it took. */
function shotCase(readyAt: number | null, wait: number | undefined, far = false) {
  const L = join(ROOT, "client/lib") + "/";
  const code = `
    const { mock } = await import("bun:test");
    const L = ${JSON.stringify(L)};
    const THREE = await import(${JSON.stringify(join(ROOT, "client/node_modules/three/build/three.module.js"))});
    const camera = { position: new THREE.Vector3(), lookAt() {}, updateMatrixWorld() {} };
    mock.module(L + "core.js", () => ({ THREE, camera }));
    const root = { position: new THREE.Vector3(...(${far} ? [60, 0, 60] : [0, -2, -3])), rotation: { y: 0 }, visible: true };
    mock.module(L + "player/remotes.js", () => ({ remotes: new Map([["agent", { avatar: { root, headWorldPosition: () => null, visualBounds: (b) => b } }]]) }));
    mock.module(L + "render/capture.js", () => ({ captureFrame: () => "data:image/png;base64,FRAME", captureFrom: () => "data:image/png;base64,FROM" }));
    mock.module(L + "world.js", () => ({ entities: new Map() }));   // net_capture frames a placed thing (at=) from world.js
    const cap = await import(L + "render/net_capture.js");
    let vt = 0; cap.settleClock.now = () => vt; cap.settleClock.pause = async (ms) => { vt += ms; };
    const t0 = vt, readyAt = ${JSON.stringify(readyAt)};
    let firstAt = null;
    cap.setScreenshotReadiness(async () => {
      firstAt ??= camera.position.toArray();
      // ready readyAt ms after the start, wherever the camera is (firstAt records where it was when first asked)
      const ready = readyAt !== null && vt - t0 >= readyAt;
      return { ready, body: true, builds: false, models: ready ? 1 : 0, loading: ready ? 0 : 1, compiling: 0 };
    });
    const msg = { follow: "agent", view: "third" ${wait === undefined ? "" : `, wait: ${wait}`} };
    const r = await cap.capture(msg);
    console.log(JSON.stringify({ r, ms: vt - t0, budget: cap.settleBudget(msg), firstAt }));`;
  const out = Bun.spawnSync([process.execPath, "-e", code], { stdout: "pipe", stderr: "pipe" });
  try { return JSON.parse(out.stdout.toString().trim().split("\n").pop()!) as { r: any; ms: number; budget: number; firstAt?: number[] }; }
  catch { return { r: { error: `ERROR ${out.stderr.toString().slice(0, 300)}` }, ms: -1, budget: -1 }; }
}

console.log("the server's budget");
{
  // the world finishes loading at 1.5 s; four steady checks follow; the server allows 4 s
  const ok = shotCase(1500, 4000);
  check("a world that loads within the server's wait is captured, not refused", ok.r?.dataUrl === "data:image/png;base64,FROM", JSON.stringify(ok));
  check("…after waiting for it (1.5 s to load, then four steady checks 250 ms apart)", ok.ms === 1500 + 3 * 250, `${ok.ms} ms`);
  // the same world, with a wait shorter than its load: refused at the server's budget, with the counts
  const short = shotCase(1500, 500);
  check("a world still loading when the server's wait runs out is refused, with the counts", /still loading this world — 1 model still loading \(0 in\)/.test(String(short.r?.error)), JSON.stringify(short));
  check("…at the server's budget, not a fixed 20 s", short.ms === 500, `${short.ms} ms`);
  const zero = shotCase(null, 0);
  check("a wait of 0 refuses at once if the world is not ready", !!zero.r?.error && zero.ms === 0, `${zero.ms} ms`);
  const ready = shotCase(0, 0);
  check("…and a world already ready, the camera already on the body, is captured at once, whatever the wait", ready.r?.dataUrl === "data:image/png;base64,FROM" && ready.ms === 0, JSON.stringify(ready));
}

console.log("aim first");
{
  // the body stands 60 m away and the world there is "ready" from the first look (its models not yet scheduled): the
  // camera is aimed before readiness is asked, and a renderer that had to move waits the steady checks
  const far = shotCase(0, 4000, true);
  check("a body far from the camera: readiness is first asked with the camera already on it", JSON.stringify(far.firstAt) === "[60,2,63]", JSON.stringify(far));
  check("…and the capture waits the steady checks (it moved), then frames", far.r?.dataUrl === "data:image/png;base64,FROM" && far.ms === 3 * 250, JSON.stringify(far));
}

console.log("settleBudget");
{
  check("no wait from the server: the old fixed 20 s", shotCase(0, undefined).budget === 20_000);
  check("the server's wait is used as given", shotCase(0, 38_000).budget === 38_000);
  check("a huge wait is bounded (240 s)", shotCase(0, 10_000_000).budget === 240_000);
  check("a negative wait is ignored (the old 20 s)", shotCase(0, -5).budget === 20_000);
}

console.log("draw-on-demand prepare (bounded by remaining budget, at shot pose across all 4 views)");
{
  // Runs real net_capture.capture() + real fp_view.js (no fp_view mock!) with setScreenshotPrepare:
  // mode='fast' checks all 4 views ('at', 'third', 'selfie', 'first') pose camera identically for prepare & draw;
  // mode='hang' never resolves and must refuse right at the remaining budget with "shaders still compiling".
  function prepCase(mode: "fast" | "hang", msgExtra: Record<string, unknown>, readyAt: number, wait: number) {
    const L = join(ROOT, "client/lib") + "/";
    const code = `
      const { mock } = await import("bun:test");
      const L = ${JSON.stringify(L)};
      const THREE = await import(${JSON.stringify(join(ROOT, "client/node_modules/three/build/three.module.js"))});
      const camera = new THREE.PerspectiveCamera(60, 16 / 9, 0.1, 100);
      mock.module(L + "core.js", () => ({ THREE, camera }));
      const root = { position: new THREE.Vector3(0, -2, -3), rotation: { y: 0.7 }, visible: true };
      const headPos = new THREE.Vector3(0, -0.4, -3);
      mock.module(L + "player/remotes.js", () => ({ remotes: new Map([["agent", { avatar: { root, headWorldPosition: (v) => v.copy(headPos), visualBounds: (b) => b } }]]) }));
      const snap = () => ({ p: camera.position.toArray(), q: camera.quaternion.toArray() });
      let prepPose = null, drawPose = null;
      mock.module(L + "render/capture.js", () => ({
        captureFrame: () => { drawPose = snap(); return "data:image/png;base64,FRAME"; },
        captureFrom: (eye, look) => { camera.position.copy(eye); camera.lookAt(look); camera.updateMatrixWorld(); drawPose = snap(); return "data:image/png;base64,FROM"; },
      }));
      const lamp = new THREE.Mesh(new THREE.BoxGeometry(2, 2, 2)); lamp.position.set(10, 1, -8); lamp.updateMatrixWorld(true);
      mock.module(L + "world.js", () => ({ entities: new Map([["lamp", lamp]]) }));
      const cap = await import(L + "render/net_capture.js");
      let vt = 0; cap.settleClock.now = () => vt;
      cap.settleClock.pause = (ms) => new Promise((res) => setImmediate(() => { vt += ms; res(); }));
      cap.setScreenshotReadiness(async () => {
        const ready = vt >= ${readyAt};
        return { ready, body: true, builds: false, models: ready ? 1 : 0, loading: ready ? 0 : 1, compiling: 0 };
      });
      cap.setScreenshotPrepare(() => {
        prepPose = snap();
        return ${JSON.stringify(mode)} === "fast" ? Promise.resolve() : new Promise(() => {});
      });
      const r = await cap.capture({ follow: "agent", ...${JSON.stringify(msgExtra)}, wait: ${wait} });
      console.log(JSON.stringify({ r, ms: vt, prepPose, drawPose }));`;
    const out = Bun.spawnSync([process.execPath, "-e", code], { stdout: "pipe", stderr: "pipe" });
    try { return JSON.parse(out.stdout.toString().trim().split("\n").pop()!) as { r: any; ms: number; prepPose: { p: number[]; q: number[] } | null; drawPose: { p: number[]; q: number[] } | null }; }
    catch { return { r: { error: `ERROR ${out.stderr.toString().slice(0, 300)}` }, ms: -1, prepPose: null, drawPose: null }; }
  }
  const samePose = (a: { p: number[]; q: number[] } | null, b: { p: number[]; q: number[] } | null) => {
    if (!a || !b) return false;
    const dp = Math.hypot(a.p[0] - b.p[0], a.p[1] - b.p[1], a.p[2] - b.p[2]);
    const dot = Math.abs(a.q[0] * b.q[0] + a.q[1] * b.q[1] + a.q[2] * b.q[2] + a.q[3] * b.q[3]);
    return dp < 1e-5 && dot > 1 - 1e-6;
  };
  for (const [label, extra] of [
    ["at", { at: "lamp" }],
    ["third", { view: "third" }],
    ["selfie", { view: "selfie" }],
    ["first", { view: "first", frame: { pitch: -0.25 } }],
  ] as const) {
    const res = prepCase("fast", extra, 0, 4000);
    const awayFromAim = !!res.prepPose && Math.hypot(res.prepPose.p[0], res.prepPose.p[1], res.prepPose.p[2]) > 0.1;
    check(`prepare runs at the exact ${label} shot pose (position + orientation == draw pose, not settle aimAt)`,
      typeof res.r?.dataUrl === "string" && awayFromAim && samePose(res.prepPose, res.drawPose),
      JSON.stringify(res));
  }
  const hang = prepCase("hang", { view: "third" }, 1000, 4000);
  check("a prepare that exceeds the remaining budget refuses on budget with 'shaders still compiling' instead of hanging",
    /shaders still compiling/.test(String(hang.r?.error)) && hang.ms === 4000,
    JSON.stringify(hang));
  const zeroHang = prepCase("hang", { view: "third" }, 0, 0);
  check("with wait 0, a pending prepare refuses immediately at 0 ms",
    /shaders still compiling/.test(String(zeroHang.r?.error)) && zeroHang.ms === 0,
    JSON.stringify(zeroHang));
}

S.done();
