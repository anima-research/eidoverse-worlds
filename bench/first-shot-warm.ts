// A renderer draws only on demand (CONFIG.drawOnDemand): is its FIRST screenshot already warm? Thirty-two crates in a
// real browser on a ?renderer page. Nothing is drawn while the world loads and warms (the frame loop runs, the
// draw does not); then every frame system stops, so nothing moves, and the first screenshot (captureFrame) is compared,
// pixel by pixel, with one taken after warm draws: five draws, each followed by the warm queue settling, so draw
// batching and shadow casters have come up. It fails if the two differ, if the frame loop drew while idle, or if the
// first screenshot deferred a shader link (sync-gate.js: a deferred link skips its object's draw).
//   EIDOVERSE_DIR=<library> [SFU_TEST_CHROME=<chrome>] bun bench/first-shot-warm.ts
//   FIRST_SHOT_WEBGL=1  the WebGL2 backend, for a host whose software WebGPU loses the device on a full draw
//   TRACE=1             echo the page's console, navigations and crashes
import { chromium } from "playwright";
import { existsSync } from "node:fs";
import { PNG } from "pngjs";
import { ownedWorld } from "../test/harness/probe-harness.mjs";
import { qFromYaw } from "../shared/rot.js";
import { helloOf } from "../shared/protocol/hello.js";

const world = await ownedWorld({ worlds: ["first-shot"], owner: "shot-driver", env: { ACT_RATE: "250", TRUST_NAMES: "1" } });
let browser, ws;
try {
  ws = new WebSocket(world.origin.replace("http:", "ws:") + "/ws");
  await new Promise((resolve, reject) => {
    ws.onopen = () => ws.send(JSON.stringify({ type: "join", hello: helloOf(), id: "shot-driver", world: "first-shot", token: world.key, replica: true }));
    ws.onmessage = (e) => { const m = JSON.parse(e.data); if (m.type === "snapshot") resolve(m); if (m.type === "error") reject(Error(m.error)); };
    ws.onerror = reject;
  });
  let reqSeq = 0;
  const request = (verb, args) => new Promise((resolve, reject) => {
    const rid = ++reqSeq;
    const timeout = setTimeout(() => { ws.removeEventListener("message", on); reject(Error(`request timeout: ${verb}`)); }, 10_000);
    const on = (e) => {
      const m = JSON.parse(e.data);
      if (m.type !== "reply" || m.id !== rid) return;
      clearTimeout(timeout); ws.removeEventListener("message", on);
      if (m.reply?.ok) resolve(m.reply); else reject(Error(`${verb} refused: ${JSON.stringify(m.reply?.refused ?? m.reply)}`));
    };
    ws.addEventListener("message", on);
    ws.send(JSON.stringify({ type: "request", id: rid, verb, args }));
  });
  for (let i = 0; i < 32; i++) {
    await request("create", { id: `$crate-${i}`, model: "eidoverse/assets/models/crate_large_blue.glb",
      components: { transform: { pos: [1 + (i % 8) * 3, 0, 1 + Math.floor(i / 8) * 3], q: qFromYaw((i % 3) * 0.25), scale: [1, 1, 1] } } });
  }
  const chrome = process.env.SFU_TEST_CHROME
    ?? (existsSync("/Applications/Google Chrome.app/Contents/MacOS/Google Chrome") ? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" : undefined);
  browser = await chromium.launch({ executablePath: chrome, args: process.env.FIRST_SHOT_WEBGL ? [] : ["--enable-unsafe-webgpu"] });
  const page = await browser.newPage({ viewport: { width: 800, height: 600 } });
  page.on("pageerror", (e) => console.error(String(e)));
  if (process.env.TRACE) { page.on("console", (m) => console.log("[page]", m.text().slice(0, 300))); page.on("framenavigated", (f) => console.log("[nav]", f.url().slice(0, 120))); page.on("crash", () => console.log("[crash] the page crashed")); }
  const t0 = Date.now();
  await page.goto(`${world.origin}/?name=shot-camera&world=first-shot&key=${world.key}&renderer`);
  await page.waitForFunction(() => window.EW?.entities?.size === 32 && [...EW.entities.values()].every((o) => o && !o.userData.placeholder), null, { timeout: 120_000 });
  await page.evaluate(() => { EW.camera.position.set(26, 17, 28); EW.camera.lookAt(12, 0.5, 6); });
  // warm WITHOUT drawing: the warm queue idle and the shadow casters up, as the frame loop alone brings them
  await page.waitForFunction(() => !EW.warm().pending && !EW.warm().running
    && EW.lightrig().casting >= Math.min(12, EW.lightrig().casterBudget), null, { timeout: 120_000, polling: 250 });
  const loadMs = Date.now() - t0;
  const idle = await page.evaluate(async () => {
    const calls = EW.renderer.info.calls, frame0 = globalThis.__perf.frameNo;
    await new Promise((r) => setTimeout(r, 2000));
    return { frames: globalThis.__perf.frameNo - frame0, renderCalls: EW.renderer.info.calls - calls,
      drawOnDemand: (await import("/lib/base.js")).CONFIG.drawOnDemand };
  });
  console.log("idle 2 s on the renderer page", JSON.stringify(idle));
  if (!idle.drawOnDemand || idle.frames < 1 || idle.renderCalls > 2) throw Error(`the frame loop drew while idle: ${JSON.stringify(idle)}`);
  const shots = await page.evaluate(async () => {
    const { captureFrame } = await import("/lib/render/capture.js");
    const { renderWorld } = await import("/lib/render/render.js");
    const { setSystemEnabled, frameDebug } = await import("/lib/render/frame-loop.js");
    for (const system of frameDebug()) setSystemEnabled(system.name, false);
    const settle = async () => { for (let i = 0; i < 600 && (EW.warm().pending || EW.warm().running); i++) await new Promise((r) => setTimeout(r, 50)); };
    const g = globalThis.__syncGate, deferred0 = g?.deferred ?? 0, linked0 = g?.oneShotLinked ?? 0;
    const first = captureFrame(), firstBatching = { ...EW.draws().batching }, casting = EW.lightrig().casting;
    const firstGate = { parallel: !!g?.parallel, deferred: (g?.deferred ?? 0) - deferred0, linkedInShot: (g?.oneShotLinked ?? 0) - linked0 };
    for (let i = 0; i < 5; i++) { await settle(); renderWorld(); }
    await settle();
    const warmed = captureFrame();
    return { first, warmed, firstBatching, warmedBatching: { ...EW.draws().batching }, casting, firstGate };
  });
  const a = PNG.sync.read(Buffer.from(shots.first.split(",")[1], "base64"));
  const b = PNG.sync.read(Buffer.from(shots.warmed.split(",")[1], "base64"));
  await Bun.write("/tmp/ew-first-shot.png", PNG.sync.write(a));
  await Bun.write("/tmp/ew-first-shot-warmed.png", PNG.sync.write(b));
  let sum = 0, over2 = 0, changed = 0;
  for (let i = 0; i < a.data.length; i += 4) {
    let max = 0;
    for (let c = 0; c < 3; c++) { const d = Math.abs(a.data[i + c] - b.data[i + c]); sum += d; max = Math.max(max, d); }
    if (max) changed++; if (max > 2) over2++;
  }
  const result = { loadMs, casting: shots.casting, firstGate: shots.firstGate, firstBatching: shots.firstBatching, warmedBatching: shots.warmedBatching,
    changedPixels: changed, over2Fraction: over2 / (a.width * a.height), meanChannelError: sum / (a.width * a.height * 3) };
  console.log(JSON.stringify(result, null, 2));
  if (result.firstGate.deferred) throw Error(`the first screenshot deferred ${result.firstGate.deferred} shader link(s)`);
  if (result.over2Fraction > 0.001 || result.meanChannelError > 0.05) throw Error("the first screenshot differs from a warmed one");
  console.log("PASS: the first screenshot matches one taken after warm draws (/tmp/ew-first-shot.png, /tmp/ew-first-shot-warmed.png)");
} finally {
  ws?.close(); await browser?.close(); await world.close();
}
