// render-real-check — the first-person snapshot and the shadow preference, drawn by the real client in headless Chromium
// (WebGL 2 off Windows, as water-cross):
//   SH  Video › shadows off and on: a box's shadow leaves the ground and comes back, and the switch builds no pipeline
//   FP  a first-person snapshot of another body: it looks from that body's eyes the way the body faces, with the body
//       itself left out of the frame, and the body is drawn again after
//   bun test/client/render-real-check.ts   (SHOT_DIR=<dir> keeps the frames)
import fs from "node:fs";
import path from "node:path";
import { PNG } from "pngjs";
import { scratchBench, mkCheck } from "../harness/harness.ts";
import { until } from "../gate/wait.ts";
import { beyondGpuNoise, GPU_GONE_EXPR } from "../harness/gpu-noise.ts";
import { pixelVerdict, liveVerdict, unseen, type Seen, type Verdict } from "./render-real-verdict.ts";
import { WorldAgent } from "../../mcpl/agent.ts";

process.env.TRUST_NAMES = "1";
const WORLD = "render-real", OWNER = "owner", BODY = "seen";
const AVATAR = "eidoverse/assets/vrms/claude.vrm";
const bench = await scratchBench("render-real", { worlds: [WORLD], owner: OWNER });
const { cdp, evalJson, BASE } = bench;
const { check, tally } = mkCheck();
const js = (body: string) => evalJson(`(async () => { ${body} })()`);
let gpuNote = "", agent: WorldAgent | null = null;

const shot = (dataUrl: string, name: string) => {
  const png = Buffer.from(dataUrl.replace(/^data:image\/png;base64,/, ""), "base64");
  if (process.env.SHOT_DIR) fs.writeFileSync(`${process.env.SHOT_DIR}/${name}.png`, png);
  return PNG.sync.read(png);
};
/** the mean colour of a 7×7 patch at (x, y) */
const patch = (img: PNG, x: number, y: number) => {
  const t = [0, 0, 0]; let n = 0;
  for (let dy = -3; dy <= 3; dy++) for (let dx = -3; dx <= 3; dx++) {
    const px = Math.round(x) + dx, py = Math.round(y) + dy; if (px < 0 || py < 0 || px >= img.width || py >= img.height) continue;
    const i = (img.width * py + px) << 2; for (let c = 0; c < 3; c++) t[c] += img.data[i + c]; n++;
  }
  return t.map((v) => Math.round(v / Math.max(1, n)));
};
const lum = (c: number[]) => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
const centre = (img: PNG) => patch(img, img.width / 2, img.height / 2);
/** which marker a colour is, by its dominant channels (the output transform lifts a pure green to about [148, 228, 89]) */
/** a row with a verdict: "n/a" passes under its own name, never the row's, and leaves an OPTIONAL line for the gate's tally */
const row = (id: string, title: string, v: Verdict, why: string | null, detail: string) => {
  if (v !== "n/a") return check(`${id} ${title}`, v === "pass", detail);
  check(`${id} N/A: not observable here (${why}); this is not a pass of "${title}"`, true, detail);
  console.log(`OPTIONAL render-real-${id}: not observable (${why}): ${detail.slice(0, 300)}`);
};
const is = (c: number[], hue: "red" | "green") => hue === "red" ? c[0] > c[1] + 100 && c[0] > c[2] + 100 : c[1] > c[0] + 50 && c[1] > c[2] + 50;

try {
  await cdp.send("Page.addScriptToEvaluateOnNewDocument", { source: `(() => {
    const g = globalThis; g.__errs = []; addEventListener('error', (e) => g.__errs.push('error: ' + e.message));
    addEventListener('unhandledrejection', (e) => g.__errs.push('rejection: ' + (e.reason?.message ?? e.reason)));
    const n = g.__made = { gl: 0, gpu: 0 };
    const wrap = (proto, name, key) => { const f = proto && proto[name]; if (f) proto[name] = function (...a) { n[key]++; return f.apply(this, a); }; };
    wrap(g.WebGL2RenderingContext && WebGL2RenderingContext.prototype, 'linkProgram', 'gl');
    if (g.GPUDevice) { wrap(GPUDevice.prototype, 'createRenderPipeline', 'gpu'); wrap(GPUDevice.prototype, 'createRenderPipelineAsync', 'gpu'); }
    g.__frames = 0; const tick = () => { g.__frames++; requestAnimationFrame(tick); }; requestAnimationFrame(tick);
  })();` });
  await cdp.send("Emulation.setDeviceMetricsOverride", { width: 480, height: 270, deviceScaleFactor: 1, mobile: false });   // SwiftShader draws every pixel on the CPU
  const backend = process.platform === "win32" ? "" : "&webgl=1";   // as water-cross: Windows runners get no forced WebGL 2 context
  await cdp.send("Page.navigate", { url: `${BASE}/?world=${WORLD}&name=${OWNER}${backend}` });
  await until("the page joined its world", () => js("return (await import('/lib/net.js')).replicaActive() && (await import('/lib/state.js')).state.hydrated;").catch(() => false), { ms: 60000 });
  const noon = await js(`return await (await import('/lib/net.js')).sendRequest('set', { id: '@world', component: 'sky', value: { hours: 12, rate: 0, weather: 'clear' }, merge: true });`);
  check("(setup) the sky held at a clear noon", noon?.ok, JSON.stringify(noon));
  // N real frames, then until nothing new has been made for 30 more (a program links when a draw first needs it)
  const settle = async (what: string, min: number) => {
    await js(`const g = globalThis; g.__s = { f0: g.__frames, last: g.__made.gl + g.__made.gpu, quiet: g.__frames }; return true;`);
    for (;;) {
      const r = await js(`const g = globalThis, s = g.__s, made = () => g.__made.gl + g.__made.gpu;
        for (let i = 0; i < 10; i++) {
          await Promise.race([new Promise((r) => requestAnimationFrame(r)), new Promise((_, no) => setTimeout(() => no(new Error('the page drew no frame in 10 s')), 10000))]);
          if (made() !== s.last) { s.last = made(); s.quiet = g.__frames; } }
        const n = g.__frames - s.f0; return n > 3000 ? 'still linking programs after 3000 frames' : n >= ${min} && g.__frames - s.quiet >= 30 ? n : null;`).catch((e) => String((e as Error)?.message ?? e));
      if (typeof r === "string") throw new Error(`settle (${what}): ${r}`);
      if (r !== null) return r;
    }
  };
  const gpuGone = async () => !!(await evalJson(GPU_GONE_EXPR).catch(() => false));
  const fallback = () => js(`const be = (await import('/lib/core.js')).renderer.backend; return be.isWebGLBackend ? null : (be.device?.adapterInfo?.isFallbackAdapter ?? be.adapter?.info?.isFallbackAdapter ?? be.adapter?.isFallbackAdapter ?? null);`).catch(() => null);

  // ---- SH: a half-metre box 2.5 m over a grey floor, 4 m to my side, seen from straight over the spot its shadow falls
  // on; a floor spot 1 m to its side is the lit reference ----
  const sh = await js(`const { THREE, scene, sun } = await import('/lib/core.js'), c = await import('/lib/player/controller.js'), g = globalThis;
    const S = c.myState.pos.clone().add(new THREE.Vector3(4, 0, 0)); S.y = 0;
    const floor = new THREE.Mesh(new THREE.PlaneGeometry(8, 8).rotateX(-Math.PI / 2), new THREE.MeshStandardNodeMaterial({ color: 0xb0b0b0, roughness: 1 }));
    floor.position.set(S.x, 0.03, S.z); floor.receiveShadow = true;
    const box = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.5, 0.5), new THREE.MeshStandardNodeMaterial({ color: 0x806040 }));
    box.position.set(S.x, 2.5, S.z); box.castShadow = true;
    scene.add(floor, box); g.__sh = { S, floor, box }; return [S.x, S.z];`);
  await until("the sun is high (the noon sky applied)", () => js(`const { sun } = await import('/lib/core.js'); sun.updateMatrixWorld(); sun.target.updateMatrixWorld();
    const d = sun.getWorldPosition(new sun.position.constructor()).sub(sun.target.getWorldPosition(new sun.position.constructor())).normalize(); return d.y > 0.5;`), { ms: 30000 });
  // one shot: the camera 6 m over the shadow spot, and where the shadow spot and the lit spot land in the frame
  const shShot = (name: string) => js(`const { THREE, sun, renderer, camera } = await import('/lib/core.js'), { captureFrom } = await import('/lib/render/capture.js'), { rigDebug } = await import('/lib/render/lightrig.js'), { S, box } = globalThis.__sh;
    sun.updateMatrixWorld(); sun.target.updateMatrixWorld();
    const d = sun.getWorldPosition(new THREE.Vector3()).sub(sun.target.getWorldPosition(new THREE.Vector3())).normalize();
    const shadow = box.position.clone().addScaledVector(d, -(box.position.y - 0.03) / d.y);
    const lit = shadow.clone().add(new THREE.Vector3(-d.z, 0, d.x).normalize());
    let url = null, error = null; try { url = captureFrom(shadow.clone().add(new THREE.Vector3(0.01, 6, 0)), shadow); } catch (e) { error = e.message; }
    const W = renderer.domElement.width, H = renderer.domElement.height, px = (v) => { const p = v.clone().project(camera); return [(p.x + 1) / 2 * W, (1 - p.y) / 2 * H]; };
    const at = { shadow: px(shadow), lit: px(lit) }, r = rigDebug().shadows;   // projected before any await: the client's next frame moves the camera
    return { url, error, ...at, sunCasting: r.sunCasting, pref: r.pref, renderPath: globalThis.__syncGate?.renderPath ?? null, made: globalThis.__made.gl + globalThis.__made.gpu };`);
  const setShadows = (on: boolean) => js(`(await import('/lib/render/lightrig.js')).setShadows(${on}); return true;`);
  await setShadows(true); await settle("the shadow scene", 60); await shShot("sh-warm"); await settle("the first shadow shot", 30);
  const read = async (name: string) => { const r = await shShot(name), img = r.url ? shot(r.url, name) : null;
    const lit = img ? patch(img, r.lit[0], r.lit[1]) : null;
    return { ...r, url: undefined, g: img ? lum(patch(img, r.shadow[0], r.shadow[1])) : NaN, l: lit ? lum(lit) : NaN, lit }; };
  const on1 = await read("sh-on");
  await setShadows(false); await settle("shadows off", 30);
  const off = await read("sh-off");
  await setShadows(true); await settle("shadows on again", 30);
  const on2 = await read("sh-on-again");
  const shGone = await gpuGone(), shSeen: Seen = { gpuGone: shGone, fallback: await fallback(), ref: on1.lit && off.lit ? on1.lit.map((v, i) => Math.round((v + off.lit![i]) / 2)) : null };
  const ev = JSON.stringify({ on1, off, on2, seen: shSeen }), why = unseen(shSeen);
  row("SH1", "shadows on: the box's shadow darkens the floor where the sun puts it (against the floor beside it)", pixelVerdict(on1.g < 0.95 * on1.l, shSeen), why, ev);
  row("SH2", "shadows off: that spot is lit like the rest of the floor", pixelVerdict(off.g > 0.95 * off.l && off.g > 1.15 * on1.g, shSeen), why, ev);
  row("SH3", "on again: the shadow is back", pixelVerdict(on2.g < 0.95 * on2.l && on2.g < 0.87 * off.g, shSeen), why, ev);
  row("SH4", "switching shadows off and on builds no pipeline and links no program (the switch is a uniform, not a recompile)",
    liveVerdict(on2.made === on1.made && (on1.renderPath === null || on2.renderPath === on1.renderPath), shGone), shGone ? "the page's GPU is gone: its counters stopped" : null,
    JSON.stringify({ gpuGone: shGone, made: [on1.made, off.made, on2.made], renderPath: [on1.renderPath, off.renderPath, on2.renderPath] }));
  check("SH5 the rig says so both ways (the sun casts, then doesn't, then does)", on1.sunCasting === true && off.sunCasting === false && on2.sunCasting === true && off.pref === false, ev);
  await js(`const { scene } = await import('/lib/core.js'), { floor, box } = globalThis.__sh; scene.remove(floor, box); return true;`);

  // ---- FP: another body, a red marker 3 m ahead of its eyes and a green one 3 m behind; a yellow card 1 m in front of
  // its face, carried by the body itself, which a first-person frame must leave out ----
  const vrm = path.join(bench.EIDOVERSE_DIR, AVATAR);
  check(`(setup) the library has ${AVATAR}`, fs.existsSync(vrm), vrm);
  agent = new WorldAgent({ name: BODY, avatar: AVATAR, world: WORLD, url: BASE.replace("http", "ws") + "/ws" });
  await agent.connect();
  await until(`${BODY}'s body is drawn on the page (its VRM loaded)`, () => js(`const r = (await import('/lib/player/remotes.js')).remotes.get('${BODY}'); return !!r?.avatar?.root && !!r.avatar.headWorldPosition?.(new (await import('/lib/core.js')).THREE.Vector3());`), { ms: 90000 });
  await js(`const { THREE, scene } = await import('/lib/core.js'), r = (await import('/lib/player/remotes.js')).remotes.get('${BODY}'), root = r.avatar.root;
    root.updateWorldMatrix(true, true); const head = r.avatar.headWorldPosition(new THREE.Vector3()), y = root.rotation.y, f = new THREE.Vector3(Math.sin(y), 0, Math.cos(y));
    const card = (hex, size) => { const m = new THREE.MeshBasicNodeMaterial({ color: hex }); m.toneMapped = false; m.fog = false; return new THREE.Mesh(new THREE.BoxGeometry(size, size, size), m); };
    const red = card(0xff0000, 0.8), green = card(0x00ff00, 0.8), yellow = card(0xffff00, 0.6);
    red.position.copy(head).addScaledVector(f, 3); green.position.copy(head).addScaledVector(f, -3); scene.add(red, green);
    root.add(yellow); yellow.position.copy(root.worldToLocal(head.clone().addScaledVector(f, 1)));
    globalThis.__fp = { red, green, y0: y }; return true;`);
  await settle("the markers", 30);
  const first = () => js(`const { capture } = await import('/lib/render/net_capture.js'), r = (await import('/lib/player/remotes.js')).remotes.get('${BODY}');
    const out = await capture({ follow: '${BODY}', view: 'first', frame: { pitch: 0 } }); return { ...out, visible: r.avatar.root.visible, yaw: r.avatar.root.rotation.y };`);
  const a = await first();
  const aImg = a.dataUrl ? shot(a.dataUrl, "fp-ahead") : null, aC = aImg ? centre(aImg) : null;
  const fpSeen: Seen = { gpuGone: await gpuGone(), fallback: await fallback(), ref: aImg ? patch(aImg, aImg.width / 2, aImg.height / 8) : null }, fpWhy = unseen(fpSeen);
  row("FP1", "a first-person snapshot of the body comes back as a picture", pixelVerdict(!!aImg, fpSeen), fpWhy, JSON.stringify({ error: a.error ?? null, seen: fpSeen }));
  row("FP2", "…looking from its eyes the way it faces: the red marker ahead of its eyes fills the middle, not the yellow card its own body carries in front of its face",
    pixelVerdict(!!aC && is(aC, "red"), fpSeen), fpWhy, JSON.stringify({ centre: aC, seen: fpSeen }));
  check("FP3 …and the body is drawn again after the snapshot", a.visible === true, JSON.stringify({ visible: a.visible }));
  agent.yaw += Math.PI;
  await until(`${BODY} has turned round on the page`, () => js(`const r = (await import('/lib/player/remotes.js')).remotes.get('${BODY}'), d = r.avatar.root.rotation.y - globalThis.__fp.y0 - Math.PI;
    return Math.abs(Math.atan2(Math.sin(d), Math.cos(d))) < 0.05;`), { ms: 20000 });
  await settle("the turned body", 10);
  const b = await first();
  const bImg = b.dataUrl ? shot(b.dataUrl, "fp-turned") : null, bC = bImg ? centre(bImg) : null;
  const bSeen: Seen = { gpuGone: await gpuGone(), fallback: fpSeen.fallback, ref: bImg ? patch(bImg, bImg.width / 2, bImg.height / 8) : fpSeen.ref };
  row("FP4", "turned round, its first-person snapshot looks the new way: the green marker that was behind it", pixelVerdict(!!bC && is(bC, "green"), bSeen), unseen(bSeen), JSON.stringify({ centre: bC, error: b.error ?? null, seen: bSeen }));

  const { real, gpuGone: gone, dropped, note } = await beyondGpuNoise(await evalJson(`window.__errs`), evalJson); gpuNote = note;
  check("RR no page errors", real.length === 0, JSON.stringify({ gpuGone: gone, dropped, real: real.slice(0, 4) }));
} catch (e) {
  check("render-real ran to the end", false, String((e as Error)?.stack ?? e).slice(0, 900));
}
try { agent?.close(); } catch { /* gone */ }
console.log(`[render-real-check] ${tally.passed} passed, ${tally.failed} failed${gpuNote}${tally.note()}`);
await bench.cleanup(tally.failed ? 1 : 0);
process.exit(tally.failed ? 1 : 0);
