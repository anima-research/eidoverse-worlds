// Crossing the world's water level costs no new render pipelines after the first time (#306), in a real browser.
//   bun test/water/crossing-pipelines-check.ts   (its own scratch server and world; WebGL, the backend headless CI has)
// A lake is built (this repo's height law, as level-dive-check); the camera is pinned above it, in the level..level+1
// band (the sheet's underside), and under it (the level's fog and far-water background), three times round. Every
// program the backend links is counted, and each render pipeline is put down to what asked for it: the sheet, the
// background, or anything else (the fog, which every lit material carries).
import { PNG } from "pngjs";
import { scratchBench, mkCheck } from "../harness/harness.ts";
import { until } from "../gate/wait.ts";
import { beyondGpuNoise, GPU_GONE_EXPR } from "../harness/gpu-noise.ts";

const WORLD = "water-cross";
const bench = await scratchBench("water-cross", { worlds: [WORLD] });
const { cdp, evalJson, BASE } = bench;
const { check, na, tally } = mkCheck();
const errors: string[] = [];
bench.cws.addEventListener("message", (ev) => {
  const m = JSON.parse(String(ev.data));
  if (m.method === "Runtime.exceptionThrown") errors.push(String(m.params?.exceptionDetails?.exception?.description ?? m.params?.exceptionDetails?.text).slice(0, 300));
  if (m.method === "Runtime.consoleAPICalled" && m.params?.type === "error") errors.push(String(m.params.args?.map((a: any) => a.value ?? a.description).join(" ")).slice(0, 300));
  if (m.method === "Fetch.requestPaused") cdp.send("Fetch.fulfillRequest", { requestId: m.params.requestId, responseCode: 200,   // the ground: this repo's height law (below)
    responseHeaders: [{ name: "content-type", value: "text/javascript" }], body: Buffer.from("// stand-in").toString("base64") });
});
await cdp.send("Fetch.enable", { patterns: [{ urlPattern: "*/library/eidoverse/terrain.js" }] });
// what the backend creates, counted from the first line of the page: WebGL links programs, WebGPU makes pipelines
await cdp.send("Page.addScriptToEvaluateOnNewDocument", { source: `(() => {
  const g = globalThis, n = g.__made = { gl: 0, gpu: 0 };
  const wrap = (proto, name, key) => { const f = proto && proto[name]; if (f) proto[name] = function (...a) { n[key]++; return f.apply(this, a); }; };
  wrap(g.WebGL2RenderingContext && WebGL2RenderingContext.prototype, 'linkProgram', 'gl');
  if (g.GPUDevice) { wrap(GPUDevice.prototype, 'createRenderPipeline', 'gpu'); wrap(GPUDevice.prototype, 'createRenderPipelineAsync', 'gpu'); }
})();` });
const js = (body: string) => evalJson(`(async () => { ${body} })()`);
const LAKE = { x: 0, z: 30 };
import { wp5Verdict } from "./wp5-verdict.ts";   // WP5's policy (its controls: wp5-verdict-test.ts)
let gpuNote = "";   // gpu-noise.ts: on the last line, the only one a passing suite shows in the gate log
try {
  await cdp.send("Emulation.setDeviceMetricsOverride", { width: 480, height: 270, deviceScaleFactor: 1, mobile: false });   // SwiftShader draws every pixel on the CPU
  // WebGL 2 except on Windows, where the runner's software flags give a null forced WebGL 2 context (as swim-lists-test.ts).
  const backend = process.platform === "win32" ? "" : "&webgl=1";
  await cdp.send("Page.navigate", { url: `${BASE}/?world=${WORLD}&spectate=1&name=cross${backend}` });
  try { await until("the water debug hook", () => evalJson("!!globalThis.__waterDebug").catch(() => false), { ms: 60000 }); }
  catch (e) {   // say why the page never got to main.js's last line (#314 Windows CI)
    const at = await evalJson(`({ ready: document.readyState, made: globalThis.__made, gl: !!document.createElement('canvas').getContext('webgl2'),
      text: document.body?.innerText?.slice(0, 200), main: performance.getEntriesByType('resource').filter((r) => /\\/(main|lib\\/core)\\.js/.test(r.name)).map((r) => [r.name.split('/').pop(), Math.round(r.duration)]) })`).catch((x) => String(x));
    // in the error itself: the gate keeps a throw's message, not the suite's stdout
    throw new Error(`${(e as Error).message}; page at the timeout: ${JSON.stringify(at)} | page errors: ${JSON.stringify(errors.slice(0, 8))}`);
  }
  await js(`const { THREE } = await import('/lib/core.js'), tm = await import('/shared/terrainmath.js');
    globalThis.makeTerrain = (args) => {
      const p = tm.terrainParams(args), h = tm.makeHeightField(p), geo = new THREE.PlaneGeometry(p.size, p.size, 96, 96).rotateX(-Math.PI / 2);
      const pos = geo.attributes.position; for (let i = 0; i < pos.count; i++) pos.setY(i, h(pos.getX(i), pos.getZ(i)));
      geo.computeVertexNormals(); return { mesh: new THREE.Mesh(geo, new THREE.MeshStandardNodeMaterial({ color: 0x7a8a5a })), heightAt: h };
    }; return true;`);
  await until("the world hydrated", () => js("return (await import('/lib/state.js')).state.hydrated;"), { ms: 15000 });
  await js(`(await import('/lib/world.js')).applyTerrainState({ seed: 7, size: 120, amplitude: 0, features: [{ type: 'hill', x: ${LAKE.x}, z: ${LAKE.z}, radius: 18, height: -8 }], water: { level: 0 } }); return true;`);
  await until("the lake's level is 0", () => js("return (await import('/lib/water.js')).waterLevel() === 0;"), { ms: 15000 });
  // the device before the suite's own code (WP7/WP8's n/a needs it dead here AND before WP7, as clone-discard's preDead)
  const gone0 = (await evalJson(GPU_GONE_EXPR).catch(() => false)) === true;
  // the camera pinned wherever a phase puts it (the client's own frame keeps running); each pipeline put down to its asker
  const setup = await js(`const core = await import('/lib/core.js'), { camera, renderer, THREE } = core, g = globalThis;
    g.__pin = null; const pin = () => { if (g.__pin) { camera.position.copy(g.__pin.P); camera.quaternion.copy(g.__pin.Q); } };
    const mw = camera.updateMatrixWorld.bind(camera), wm = camera.updateWorldMatrix.bind(camera);
    camera.updateMatrixWorld = (f) => { pin(); mw(f); }; camera.updateWorldMatrix = (p, c) => { pin(); wm(p, c); };
    g.__at = (y, down) => { const P = new THREE.Vector3(${LAKE.x} + 3, y, ${LAKE.z} + 6), L = down ? new THREE.Vector3(${LAKE.x} + 3, y - 3, ${LAKE.z} + 9) : new THREE.Vector3(${LAKE.x}, y - 0.6, ${LAKE.z});
      g.__pin = { P, Q: new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().lookAt(P, L, new THREE.Vector3(0, 1, 0))) }; };
    g.__at(3);
    const by = g.__by = { sheet: 0, background: 0, other: 0 }, seen = g.__other = [], be = renderer.backend, f = be.createRenderPipeline.bind(be);
    be.createRenderPipeline = (ro, p) => { const o = ro.object; const k = /^water/.test(o?.name ?? '') ? 'sheet' : o?.name === 'Background.mesh' ? 'background' : 'other'; by[k]++;
      if (k === 'other') seen.push((o?.name || o?.type || '?') + ':' + (ro.material?.type ?? '?')); return f(ro, p); };
    const { warmStats } = await import('/lib/render/warmqueue.js'); g.__warm = warmStats;
    g.__frames = 0; const tick = () => { g.__frames++; requestAnimationFrame(tick); }; requestAnimationFrame(tick);
    return { backend: be.isWebGLBackend ? 'webgl' : 'webgpu', sheet: !!core.scene.getObjectByName('water') };`);
  // N real frames, then until nothing new has been made for 30 more (a program links when a draw first needs it)
  // stepped 10 frames per CDP call so one call spans 10 frames, not the whole settle (the budget is frames, not seconds);
  // quiet also needs the warm queue empty: the underside's warm is queued ambient work, not instant
  const settle = async (min: number) => {
    await js(`const g = globalThis; g.__s = { f0: g.__frames, last: g.__made.gl + g.__made.gpu, quiet: g.__frames }; return true;`);
    for (;;) {
      const r = await js(`const g = globalThis, s = g.__s, made = () => g.__made.gl + g.__made.gpu;
        for (let i = 0; i < 10; i++) { await new Promise((r) => requestAnimationFrame(r)); const w = g.__warm(); if (made() !== s.last || w.pending || w.running) { s.last = made(); s.quiet = g.__frames; } }
        const n = g.__frames - s.f0; return n > 3000 ? false : n >= ${min} && g.__frames - s.quiet >= 30 ? n : null;`);
      if (r !== null) return r;
    }
  };
  const initial = await settle(60);
  const phase = async (name: string, y: number) => {
    const before = await js("const g = globalThis; return { made: { ...g.__made }, by: { ...g.__by }, f: g.__frames, o: g.__other.length };");
    await js(`globalThis.__at(${y}); return true;`);
    const settled = await settle(40);
    const after = await js("const g = globalThis, core = await import('/lib/core.js'), w = (await import('/lib/realize/watervolumes.js')).waterDebug(); return { made: { ...g.__made }, by: { ...g.__by }, f: g.__frames, o: g.__other.slice(), under: w.under, background: w.background, underside: !!core.scene.getObjectByName('water-underside')?.visible };");
    const r = { name, y, settled, frames: after.f - before.f, under: after.under, background: after.background, underside: after.underside,
      made: after.made.gl - before.made.gl + after.made.gpu - before.made.gpu,
      by: Object.fromEntries(Object.keys(after.by).map((k) => [k, after.by[k] - before.by[k]])) as Record<string, number>,
      other: after.o.slice(before.o) };
    console.log(`  · ${JSON.stringify(r)}`);
    return r;
  };
  const rounds: any[][] = [];
  for (let i = 0; i < 3; i++) rounds.push([await phase(`band-${i + 1}`, 0.5), await phase(`under-${i + 1}`, -1.5), await phase(`above-${i + 1}`, 3)]);
  const later = rounds.slice(1).flat(), sum = (rs: any[], k?: string) => rs.reduce((t, r) => t + (k ? r.by[k] : r.made), 0);
  const band = later.filter((r) => r.name.startsWith("band")), under = later.filter((r) => r.name.startsWith("under"));
  // the sky's fog still reaches above the water: a dense red fog (held there: the sky rewrites it every frame), looking 45° down from 3 m, paints the view red
  const HELD = "['set', 'setRGB', 'setHex', 'copy', 'lerpColors', 'multiplyScalar']";   // what the sky writes the fog's colour with
  await js(`const HELD = ${HELD}, { scene } = await import('/lib/core.js'), f = scene.fog;
    f.color.setRGB(1, 0, 0); for (const k of HELD) f.color[k] = function () { return this; }; Object.defineProperty(f, 'density', { configurable: true, get: () => 2, set() {} }); globalThis.__at(3, true);
    const cv = (await import('/lib/core.js')).renderer.domElement; for (const el of document.querySelectorAll('body *')) if (!el.contains(cv)) el.style.visibility = 'hidden';   // the panels cover the view
    return true;`);
  const shotSettled = await settle(20);
  const png = Buffer.from((await cdp.send<any>("Page.captureScreenshot", { format: "png" })).data, "base64"), shot = PNG.sync.read(png);
  if (process.env.SHOT_DIR) (await import("node:fs")).writeFileSync(`${process.env.SHOT_DIR}/fog-red.png`, png);
  const px = (x: number, y: number) => { const i = (shot.width * y + x) << 2; return [shot.data[i], shot.data[i + 1], shot.data[i + 2]]; };
  const centre = px(shot.width >> 1, (shot.height >> 1) + (shot.height >> 3));
  // WP5's evidence: three fixed points and a 32×32 mean at the centre, so "fog not drawn" reads apart from "frame black"
  const W = shot.width, H = shot.height, at3 = (s: (x: number, y: number) => number[]) => [s(W >> 2, H >> 2), s(W >> 1, H >> 1), s((3 * W) >> 2, (3 * H) >> 2)];
  const mean = (img: typeof shot) => { const t = [0, 0, 0]; for (let y = (H >> 1) - 16; y < (H >> 1) + 16; y++) for (let x = (W >> 1) - 16; x < (W >> 1) + 16; x++) { const i = (img.width * y + x) << 2; for (let c = 0; c < 3; c++) t[c] += img.data[i + c]; } return t.map((v) => Math.round(v / 1024)); };
  const redPts = at3(px), redMean = mean(shot);
  const adapter = await js(`const be = (await import('/lib/core.js')).renderer.backend, i = be.device?.adapterInfo ?? be.adapter?.info ?? null;
    return i ? { v: i.vendor, a: i.architecture, d: i.device, desc: (i.description || '').slice(0, 48), fb: i.isFallbackAdapter ?? be.adapter?.isFallbackAdapter ?? null } : (be.isWebGLBackend ? 'webgl' : null);`).catch((e: any) => String(e).slice(0, 80));
  await js(`const HELD = ${HELD}, { scene } = await import('/lib/core.js'); delete scene.fog.density; scene.fog.density = 0.018; for (const k of HELD) delete scene.fog.color[k]; return true;`);
  // the reference: the same pose with the world's own fog, same run (after WP5's shot, so WP5's measurement is unchanged)
  const refSettled = await settle(20), ref = PNG.sync.read(Buffer.from((await cdp.send<any>("Page.captureScreenshot", { format: "png" })).data, "base64"));
  const refPx = (x: number, y: number) => { const i = (ref.width * y + x) << 2; return [ref.data[i], ref.data[i + 1], ref.data[i + 2]]; };
  const refPts = at3(refPx), refMean = mean(ref);

  check("WP0 the lake is drawn (on WebGL 2 where it was asked for; on Windows the client picks), and every phase renders frames where it should be", (!backend || setup.backend === "webgl") && setup.sheet
    && initial && rounds.flat().every((r) => r.settled && r.frames >= 40 && r.under === r.name.startsWith("under")
      && r.underside === !r.name.startsWith("above") && r.background === r.name.startsWith("under")),
    JSON.stringify({ setup, initial, phases: rounds.flat().map((r) => [r.name, r.frames, r.under, r.underside, r.background]) }));
  // the sheet's own count, not the total: unrelated scene/sky pipelines can land in this window (Mica, #314 review); they stay in the detail
  check("WP1a the band alone, the first time in: the underside's pipeline is ready before the camera gets there", rounds[0][0].by.sheet === 0 && rounds[0][0].underside === true, JSON.stringify([setup.backend, rounds[0][0].made, rounds[0][0].by, rounds[0][0].underside, rounds[0][0].other]));
  check("WP1 the band alone (level..level+1, the sheet's underside): no new pipeline after the first crossing", sum(band) === 0 && sum(band, "sheet") === 0, JSON.stringify(band.map((r) => [r.name, r.made, r.by])));
  check("WP2 the fog: under the level after the first crossing, nothing but the sheet and the background asks for a pipeline (and they don't either, WP1/WP3)", sum(under, "other") === 0, JSON.stringify(under.map((r) => [r.name, r.by])));
  check("WP3 the background: under the level after the first crossing, the far-water background makes no new pipeline", sum(under, "background") === 0, JSON.stringify(under.map((r) => [r.name, r.by])));
  check("WP4 after the first crossing, the backend links or makes nothing at all: rounds 2 and 3 cost 0", sum(later) === 0, JSON.stringify(later.map((r) => [r.name, r.made])));
  const wp5ev = { backend: setup.backend, settled: !!shotSettled, centre, adapter, red: { pts: redPts, mean: redMean }, ref: { pts: refPts, mean: refMean, settled: !!refSettled } };
  const wp5 = wp5Verdict({ fb: typeof adapter === "object" && adapter ? (adapter as any).fb : null, settled: !!shotSettled, centre, ref: { pts: refPts, mean: refMean, settled: !!refSettled } });
  check(wp5 === "n/a" ? "WP5 N/A: fog colour isn't observable here (a fallback adapter renders the reference itself near-black); this row is not a water-correct pass"
    : "WP5 the sky's fog still reaches above the water (a dense red fog paints the view down red)", wp5 !== "fail", JSON.stringify({ verdict: wp5, ...wp5ev }));
  // a not-observable WP5 passes, so the gate would drop its row: an OPTIONAL line is what the gate's tally and receipt keep
  if (wp5 === "n/a") console.log(`OPTIONAL wp5-fog: colour observation N/A on ${JSON.stringify(wp5ev.adapter)} (water-cross ran and its other rows are required passes; only WP5 can't see colour here: fallback adapter, reference near-black): red ${JSON.stringify(redMean)}, ref ${JSON.stringify(refMean)}, settled ${!!shotSettled}`);
  // WP7, last because it takes the page over (from fog-mask-check, 12-06): the GPU fog keeps zone.js fogSlots' combine
  // law (zone-water-check holds it on the CPU), read through a white plane 20 m off at y 50, clear of the lake's fog.
  // n/a only on win32 WebGPU with the device dead at setup and still before WP7 (the runner's loss: gpu-noise.ts)
  const pre7 = { goneAtSetup: gone0, gone: (await evalJson(GPU_GONE_EXPR).catch(() => false)) === true, backend: setup.backend, platform: process.platform };
  if (pre7.goneAtSetup && pre7.gone && pre7.platform === "win32" && pre7.backend === "webgpu") {
    na("WP7 the GPU fog keeps the combine law", `no live device to draw on: ${JSON.stringify(pre7)}`);
    na("WP8 the mask's bit test holds under an exp2 a hair off", `no live device to draw on: ${JSON.stringify(pre7)}`);
    console.log(`OPTIONAL wp7-fog-mask: WP7 and WP8 not observable on ${process.platform}: the headless WebGPU device was gone before WP7 (${JSON.stringify(pre7)}); it runs where a device stays up (Linux/macOS WebGL 2, a host with a GPU)`);
  } else {
  const fm = await js(`const errors = []; const oe = console.error; console.error = (...a) => { errors.push(a.map(String).join(' ').slice(0, 300)); oe(...a); };
    globalThis.__pin = null;   // the phases' pinned camera lets go
    const st = await import('/lib/state.js'), { THREE, scene, camera, renderer } = await import('/lib/core.js');
    const w = await import('/lib/realize/watervolumes.js'); w.setWaterObjects(() => new Map());
    for (const o of scene.children) o.visible = false;
    const Y = 50, rec = (pos, comps) => ({ pos, q: [0,0,0,1], scale: 1, ...comps });
    const view = (pockets) => ({ ...st.state.st, water: null, entities: { sea: rec([0,Y,0], { zone: { shape: 'box', size: [100,10,100] }, water: { attenuationColor: [Math.exp(-.1),Math.exp(-.1),Math.exp(-.1)], attenuationDistance: 1, scatterColor: [0,0,0] } }), ...pockets } });
    const mesh = new THREE.Mesh(new THREE.PlaneGeometry(10,10), new THREE.MeshBasicNodeMaterial({ color: 0xffffff, side: THREE.DoubleSide }));
    mesh.position.set(0,Y,10); scene.add(mesh); camera.position.set(0,Y,-10); camera.lookAt(0,Y,10); camera.updateMatrixWorld();
    const rt = new THREE.RenderTarget(32,32); rt.texture.colorSpace = THREE.LinearSRGBColorSpace; const tm = renderer.toneMapping; renderer.toneMapping = THREE.NoToneMapping;
    const room = (prio, bodies) => rec([0,Y,0], { zone: { shape: 'box', size: [4,4,4], priority: prio }, 'water-exclusion': bodies ? { bodies } : {} });
    const { renderAside } = await import('/lib/render/render.js'), px = [];
    // a pixel is read only from a render that drew the plane. compileAsync resolving doesn't mean its pipeline is ready:
    // on WebGL with a real GPU (KHR_parallel_shader_compile: macOS's Metal, Windows' D3D11) three skips a draw whose
    // program is still linking (Renderer._renderObjectDirect: pipelines.isReady), and the target reads 0. Seen on a
    // Windows host forced to WebGL, 2 of 3 runs: the first config's isReady false and px 0, the shape macOS CI showed (fog 0). So each
    // config renders until the backend drew the plane (a frame between tries, 30 at most, so a never-drawn plane is this row's
    // red with its tries, not an evaluate timeout; tries 0 = never drawn)
    const be = renderer.backend, ownDraw = Object.prototype.hasOwnProperty.call(be, 'draw'), draw0 = be.draw; let drew = null;
    be.draw = function (ro, info) { if (drew && ro.object === mesh) drew.n++; return draw0.call(this, ro, info); };
    const tries = [], airAt = [];
    // the water's fog builds on the air fog (FogExp2 at 0.018: about an eighth of the colour 20 m off), whose colour the sky
    // writes by the time of day: the engine every frame (its applyToLights, from the weathered horizon), sky.js on each
    // clock tick on the SkyMesh path (applyTuning). Held for the five configs as WP5 holds it, so the exact equalities
    // below read the pockets, not the sky; the row also requires that the hold held (one air fog at all five); let go after
    const HELD = ${HELD}, f = scene.fog, keep = { d: f.density };
    for (const k of HELD) f.color[k] = function () { return this; };
    Object.defineProperty(f, 'density', { configurable: true, get: () => keep.d, set() {} });
    // [no pocket, priority 0 (= the body's), priority -1, naming another body, naming the body]. compileAsync yields
    // frames, and a page frame unbinds a target left bound (render.js renderWorld), so rt is bound only synchronously:
    // for the compile's start (it reads the target then) and the render (renderAside)
    try {
    for (const pockets of [{}, { room: room(0) }, { room: room(-1) }, { room: room(5, ['elsewhere']) }, { room: room(5, ['sea']) }]) {
      st.applyView(view(pockets)); w.updateWater();
      renderer.setRenderTarget(rt); const compiled = renderer.compileAsync(scene, camera); renderer.setRenderTarget(null); await compiled;
      let n = 0;
      for (let t = 1; t <= 30; t++) {
        drew = { n: 0 }; renderAside(scene, camera, rt); const hit = drew.n > 0; drew = null;
        if (hit) { n = t; break; }
        await new Promise((r) => requestAnimationFrame(r));
      }
      tries.push(n); airAt.push(f.color.getHexString() + '/' + f.density); px.push(n ? [...(await renderer.readRenderTargetPixelsAsync(rt, 16, 16, 1, 1))] : [null]);
    }
    } finally { if (ownDraw) be.draw = draw0; else delete be.draw; for (const k of HELD) delete f.color[k]; delete f.density; f.density = keep.d; }
    renderer.toneMapping = tm; console.error = oe;
    const g = globalThis, gone = !!(g.__gpuLost?.fired || renderer._isDeviceLost);
    return { px: px.map((p) => p[0]), tries, airAt, gone, errors, debug: w.waterDebug(), backend: renderer.backend?.isWebGLBackend ? 'webgl' : 'webgpu' };`);
  { const [fog, at, below, other, named] = fm.px;
    check("WP7 the GPU fog keeps the combine law (zone.js fogSlots' masks): a pocket at the body's priority clears its fog; one below it, or naming another body, doesn't; one naming the body does",
      fm.errors.length === 0 && fm.debug.waters === 1 && !fm.gone && fm.tries.every((t: number) => t > 0) && new Set(fm.airAt).size === 1 && fog > 0 && at > fog && below === fog && other === fog && named === at,
      JSON.stringify({ backend: fm.backend, fog, cleared: at, below, otherBody: other, named, tries: fm.tries, airFog: fm.airAt, gone: fm.gone, errors: fm.errors.slice(0, 2), debug: fm.debug })); }
  // WP8 the fog's mask bit test (watervolumes.js clearsWith, the one WP7's fog and dryAt use) on this GPU, for every mask
  // fogSlots can make (MAX_WATER + 1 bits) and every bit, with exp2 exact, × 1.000001 and × 0.999999: a GPU's exp2 is
  // approximate, and without the +0.5 an exp2(1) of 2.000002 floored mask 2's bit 1 to 0 (macOS CI's WP7 named 32; this
  // row is red on that formula). One render, a pixel per case: x = (variant × masks + mask) × bits + bit
  const b8 = await js(`const { THREE, TSL, renderer } = await import('/lib/core.js'), { renderAside } = await import('/lib/render/render.js');
    const { clearsWith } = await import('/lib/realize/watervolumes.js'), { MAX_WATER } = await import('/shared/water.js');
    const { float, exp2, floor, mod, select, screenCoordinate, vec4 } = TSL, BITS = MAX_WATER + 1, MASKS = 1 << BITS, W = 3 * MASKS * BITS;
    // the decoder divides the pixel's centre (k + 0.5), not k: a quotient then keeps 0.5/160 or more off an integer, so
    // a GPU's division a hair low can't floor a case into its neighbour (the margin the +0.5 gives clearsWith itself)
    const x = floor(screenCoordinate.x).add(0.5), q = floor(x.div(BITS)), bit = floor(x).sub(q.mul(BITS)), mask = mod(q, MASKS), v = floor(x.div(BITS * MASKS));
    const on = (k) => select(clearsWith(k)(mask, bit), float(1), float(0));
    const hit = select(v.lessThan(0.5), on(exp2), select(v.lessThan(1.5), on((s) => exp2(s).mul(1.000001)), on((s) => exp2(s).mul(0.999999))));
    const mat = new THREE.MeshBasicNodeMaterial(); mat.colorNode = vec4(hit, 0, 0, 1);
    const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), mat), sc = new THREE.Scene(); sc.add(quad);
    const cam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 2); cam.position.z = 1; cam.updateMatrixWorld();
    const rt = new THREE.RenderTarget(W, 1); rt.texture.colorSpace = THREE.LinearSRGBColorSpace; const tm = renderer.toneMapping; renderer.toneMapping = THREE.NoToneMapping;
    const be = renderer.backend, ownDraw = Object.prototype.hasOwnProperty.call(be, 'draw'), draw0 = be.draw; let drew = null, tries = 0;
    be.draw = function (ro, info) { if (drew && ro.object === quad) drew.n++; return draw0.call(this, ro, info); };
    try {
      renderer.setRenderTarget(rt); const compiled = renderer.compileAsync(sc, cam); renderer.setRenderTarget(null); await compiled;
      for (let t = 1; t <= 30; t++) { drew = { n: 0 }; renderAside(sc, cam, rt); const hitNow = drew.n > 0; drew = null; if (hitNow) { tries = t; break; } await new Promise((r) => requestAnimationFrame(r)); }
    } finally { if (ownDraw) be.draw = draw0; else delete be.draw; renderer.toneMapping = tm; }
    const px = tries ? [...(await renderer.readRenderTargetPixelsAsync(rt, 0, 0, W, 1))] : [];
    const wrong = [];
    for (let k = 0; k < W; k++) { const b = k % BITS, m = Math.floor(k / BITS) % MASKS, vv = Math.floor(k / (BITS * MASKS));
      if ((px[k * 4] > 127) !== (((m >> b) & 1) === 1)) wrong.push({ exp2: ['exact', 'x1.000001', 'x0.999999'][vv], mask: m, bit: b, red: px[k * 4] }); }
    return { cases: W, bytes: px.length, tries, wrong: wrong.length, first: wrong.slice(0, 4), gone: !!(globalThis.__gpuLost?.fired || renderer._isDeviceLost) };`);
  // bytes: a read that returned nothing would run the loop zero times and find nothing wrong
  check("WP8 the mask's bit test holds under an exp2 a hair off (watervolumes.js clearsWith): every fogSlots mask and bit, exp2 exact, × 1.000001 and × 0.999999",
    b8.tries > 0 && !b8.gone && b8.bytes === b8.cases * 4 && b8.wrong === 0, JSON.stringify(b8));
  }
  // read last, so an exception thrown while WP7/WP8 held the page counts too
  const { real, gpuGone, dropped, note } = await beyondGpuNoise(errors, evalJson); gpuNote = note;   // GPU noise dropped only once the device is gone (gpu-noise.ts)
  check("WP6 no page errors", real.length === 0, JSON.stringify({ gpuGone, dropped, real: real.slice(0, 4) }));
} catch (e) { check("the run threw", false, String((e as any)?.stack ?? e)); }
console.log(`[crossing-pipelines-check] ${tally.passed} passed, ${tally.failed} failed${gpuNote}${tally.note()}`);
await bench.cleanup(tally.failed ? 1 : 0);
process.exit(tally.failed ? 1 : 0);
