// post-pixels — the post-processing pipeline (client/lib/render/post.js) as pixels, in a real headless browser on the
// client's own renderer: the picture the pipeline draws for a scene with nothing above the bloom threshold is the plain
// path's picture (tone mapping and the output colour space applied once, after bloom: three moves both into the
// pipeline's output pass), a bright emitter does glow round its edge, the pipeline's targets exist only while it does,
// and its scene pass follows the drawing buffer when the pixel ratio changes. The world's glow is its environment's
// (Godot's Environment glow_*; render/post.js setGlow). Adapted from the render lab's (the environment's glow, one strength).
// Screen (Godot's latest default) glows less than additive over a lit surface (PX9).
// Godot's glow first pass (copy.glsl): threshold 1, knee 2, cap 12, on the brightest channel of the EXPOSED colour (PX6-PX8).
//   bun test/client/post-pixels-check.ts   (its own scratch server, world and Chromium)
// WebGL 2 only: headless Chromium here has a WebGPU adapter but destroys its device at once (the harness's GPU guard
// says the same), so the WebGPU picture is the live check's; post-test pins the WebGPU-specific shape (the error scope).
// The world is held (render.js setWorldHold) and a scene of our own is drawn into the canvas, then read back in the same
// task (drawImage), so no frame of the page's own lands between a draw and its read.
// Mutations (must go red, by hand): outputColorTransform = false, or a second renderOutput round the output (PX1);
// bloom threshold 0 (PX1); strength not applied (PX2); targets not disposed at strength 0 (PX3: teardown skipped, or
// only the pipeline's own dispose).
import { scratchBench, mkCheck } from "../harness/harness.ts";
import { until } from "../gate/wait.ts";

const WORLD = "post-pixels";
const bench = await scratchBench("post-pixels", { worlds: [WORLD] });
const { cdp, evalJson, BASE } = bench;
const { check, tally } = mkCheck();
const errors: string[] = [];
bench.cws.addEventListener("message", (ev) => {
  const m = JSON.parse(String(ev.data));
  if (m.method === "Runtime.exceptionThrown") errors.push(String(m.params?.exceptionDetails?.exception?.description ?? m.params?.exceptionDetails?.text).slice(0, 300));
  if (m.method === "Runtime.consoleAPICalled" && m.params?.type === "error") errors.push(String(m.params.args?.map((a: any) => a.value ?? a.description).join(" ")).slice(0, 300));
});
const js = (body: string) => evalJson(`(async () => { ${body} })()`);
try {
  await cdp.send("Emulation.setDeviceMetricsOverride", { width: 320, height: 180, deviceScaleFactor: 1, mobile: false });   // SwiftShader draws every pixel on the CPU
  await cdp.send("Page.navigate", { url: `${BASE}/?world=${WORLD}&spectate=1&name=pp&webgl=1` });
  await until("the client's render path", () => evalJson("import('/lib/render/render.js').then(() => true, () => false)").catch(() => false), { ms: 60000 });
  await until("the world hydrated", () => js("return (await import('/lib/state.js')).state.hydrated;"), { ms: 30000 });
  // the live page first: a world with no glow, a few real frames, no pipeline
  await js("for (let i = 0; i < 20; i++) await new Promise((r) => requestAnimationFrame(r)); return true;");
  const first = await js("const p = await import('/lib/render/post.js'); return p.postDebug ? (({ _pipe, ...r }) => r)(p.postDebug()) : null;").catch((e: any) => ({ error: String(e).slice(0, 200) }));
  check("PX0 the live page, a world with no glow: 20 frames, no pipeline built", !!first && first.builds === 0 && first.active === false && first.built === false, JSON.stringify(first));

  const setup = await js(`const { THREE, renderer } = await import('/lib/core.js'), R = await import('/lib/render/render.js'), g = globalThis;
    R.setWorldHold(true);
    const cv = renderer.domElement, W = cv.width, H = cv.height;
    const S = new THREE.Scene(); S.background = new THREE.Color().setRGB(0.05, 0.06, 0.08, THREE.LinearSRGBColorSpace);
    const cam = new THREE.PerspectiveCamera(50, W / H, 0.1, 100); cam.position.set(0, 0, 6); cam.lookAt(0, 0, 0);
    S.add(new THREE.AmbientLight(0xffffff, 0.4)); const sun = new THREE.DirectionalLight(0xffffff, 2.5); sun.position.set(2, 3, 4); S.add(sun);
    const lit = new THREE.Mesh(new THREE.SphereGeometry(1, 48, 24), new THREE.MeshStandardNodeMaterial({ color: new THREE.Color(0.8, 0.35, 0.2), roughness: 0.5 }));
    lit.position.set(-1.6, 0, 0); S.add(lit);
    // the emitter: linear radiance 12 (well above the knee's top, 3, at exposure 1), added only for the glow rows
    const hot = new THREE.Mesh(new THREE.SphereGeometry(0.45, 32, 16), new THREE.MeshStandardNodeMaterial({ color: 0x000000, emissive: 0xffffff, emissiveIntensity: 12 }));
    hot.position.set(1.6, 0, 0);
    const c2 = document.createElement('canvas'); c2.width = W; c2.height = H; const g2 = c2.getContext('2d', { willReadFrequently: true });
    const grab = () => { g2.clearRect(0, 0, W, H); g2.drawImage(cv, 0, 0); return g2.getImageData(0, 0, W, H).data; };
    // one frame of either path, read back in the same task
    // exposure held the same way (sky.js applyTuning rewrites it ~1 Hz): null = whatever the page has
    const holdE = () => { if (g.__want?.exposure != null) renderer.toneMappingExposure = g.__want.exposure; };
    const plainFrame = () => { holdE(); renderer.setRenderTarget(null); renderer.render(S, cam); return grab(); };
    // the test's strengths, held: a ticking sky re-applies its tuning ~1 Hz (sky.js updateSky → render → applyTuning), and
    // that hands post.js the WORLD's bloom (none here) between our frames; every frame of ours re-asserts the test's value
    // __setB(intensity): 0 = no glow; else the environment's glowEnabled at that intensity, in __want.mode (additive unless a row says screen)
    const post = await import('/lib/render/post.js'); g.__want = { bloom: 0, mode: 'additive', exposure: 1 };
    const env = () => (g.__want.bloom > 0 ? { glowEnabled: true, glowIntensity: g.__want.bloom, glowBlendMode: g.__want.mode } : null);
    g.__setB = (v) => { g.__want.bloom = v; post.setGlow(env()); };
    const hold = () => { post.setGlow(env()); holdE(); };
    const postFrame = async () => { hold(); const d = post.postPass(renderer, S, cam); if (d) d(); else renderer.render(S, cam); return grab(); };
    // frames until two in a row read the same (a WebGL program links in parallel and pops in a frame late, syncgate.js)
    const settle = async (f) => { let prev = null; for (let i = 0; i < 90; i++) { await new Promise((r) => requestAnimationFrame(r)); const px = await f(); if (prev && px.every((v, j) => v === prev[j])) return px; prev = px; } return null; };
    const diff = (a, b) => { let max = 0, n = 0; for (let i = 0; i < a.length; i += 4) for (let c = 0; c < 3; c++) { const d = Math.abs(a[i + c] - b[i + c]); if (d > max) max = d; if (d > 1) n++; } return { max, over1: n }; };
    const lum = (px, cx, cy, r0, r1) => { let t = 0, n = 0; for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { const d = Math.hypot(x - cx, y - cy); if (d >= r0 && d < r1) { const i = (y * W + x) * 4; t += 0.2126 * px[i] + 0.7152 * px[i + 1] + 0.0722 * px[i + 2]; n++; } } return n ? t / n : 0; };
    const proj = (o) => { const v = o.position.clone().project(cam); return [(v.x + 1) / 2 * W, (1 - v.y) / 2 * H]; };
    await renderer.compileAsync(S, cam);
    g.__pp = { THREE, renderer, S, cam, lit, hot, hold, plainFrame, postFrame, settle, diff, lum, proj, W, H };
    return { backend: renderer.backend.isWebGLBackend ? 'webgl' : 'webgpu', W, H, samples: renderer.samples };`);
  console.log(`  · ${JSON.stringify(setup)}`);
  check("PX-setup the page runs WebGL 2, as asked", setup.backend === "webgl", JSON.stringify(setup));

  // PX1: nothing above threshold. The plain frame, then the pipeline at strength 1.5: the same picture
  const same = await js(`const p = globalThis.__pp, post = await import('/lib/render/post.js');
    globalThis.__setB(0); const a = await p.settle(p.plainFrame); const tex0 = p.renderer.info.memory.textures;
    globalThis.__setB(1.5); const b = await p.settle(p.postFrame);
    const d = post.postDebug(), tex1 = p.renderer.info.memory.textures;
    globalThis.__want.mode = 'screen'; const c = await p.settle(p.postFrame); globalThis.__want.mode = 'additive';
    return { settled: !!a && !!b && !!c, diff: a && b ? p.diff(a, b) : null, diffScreen: a && c ? p.diff(a, c) : null, active: d.active, why: d.why, glow: d.glow?.intensity, tex0, tex1,
      litLum: a ? p.lum(a, ...p.proj(p.lit), 0, 20) : null, bgLum: a ? p.lum(a, p.W / 2, p.H / 2, 0, 6) : null };`);
  console.log(`  · ${JSON.stringify(same)}`);
  check("PX1 nothing above threshold: the pipeline's frame is the plain frame (every channel within 1 of 255), so tone mapping and colour space are applied once, after bloom",
    same.settled && same.active === true && same.diff && same.diff.max <= 1 && same.diffScreen && same.diffScreen.max <= 1 && same.litLum > 40, JSON.stringify(same));
  check("PX3 the pipeline's targets exist while it does: more GPU textures with it than without", same.tex1 > same.tex0, JSON.stringify([same.tex0, same.tex1]));

  // PX2: an emitter at 12× white: with bloom the dark ring round it brightens; plain does not
  const glow = await js(`const p = globalThis.__pp, post = await import('/lib/render/post.js');
    p.S.add(p.hot); await p.renderer.compileAsync(p.S, p.cam);
    globalThis.__setB(0); const a = await p.settle(p.plainFrame);
    globalThis.__setB(1.5); const b = await p.settle(p.postFrame);
    globalThis.__setB(3); const c = await p.settle(p.postFrame);
    const [cx, cy] = p.proj(p.hot), r = 0.45 / (2 * Math.tan(25 * Math.PI / 180) * 6) * p.H;   // the emitter's radius on screen
    const ring = (px) => px ? p.lum(px, cx, cy, r * 1.4, r * 2.4) : null;
    p.S.remove(p.hot);
    return { settled: !!a && !!b && !!c, ring: [ring(a), ring(b), ring(c)], r };`);
  console.log(`  · ${JSON.stringify(glow)}`);
  const [r0, r1, r3] = glow.ring ?? [];
  check("PX2 an emitter at 12× white glows: the ring round it is brighter with glowIntensity 1.5 than plain, and brighter still at 3", glow.settled && r1 > r0 + 4 && r3 > r1 + 2, JSON.stringify(glow));

  // PX3: back to none disposes the targets (every render-target texture the pipeline made is destroyed; a bare texture
  // count is not the measure: the page creates its own textures between frames); PX4: the scene pass follows the buffer
  const after = await js(`const p = globalThis.__pp, post = await import('/lib/render/post.js'), be = p.renderer.backend, made = new Map();
    const c0 = be.createTexture.bind(be), d0 = be.destroyTexture.bind(be);
    be.createTexture = (t, o) => { if (t.isRenderTargetTexture || t.isDepthTexture) made.set(t, (t.isDepthTexture ? 'depth ' : 'colour ') + t.image?.width + 'x' + t.image?.height); return c0(t, o); };
    be.destroyTexture = (t, ...a) => { made.delete(t); return d0(t, ...a); };
    let built, ofPipe;
    try {
      globalThis.__setB(0); p.plainFrame(); await p.postFrame();
      globalThis.__setB(1.5); await p.settle(p.postFrame); ofPipe = made.size;
      globalThis.__setB(0); p.plainFrame(); await p.postFrame(); built = post.postDebug().built;
    } finally { be.createTexture = c0; be.destroyTexture = d0; }
    const left = [...made.values()];
    globalThis.__setB(1.5); await p.postFrame();
    const pr = p.renderer.getPixelRatio(); p.renderer.setPixelRatio(pr * 0.5);
    await new Promise((r) => requestAnimationFrame(r)); await p.postFrame();   // a pass resizes in updateBefore, once per frame (three's NodeUpdateType.FRAME)
    const sz = p.renderer.getDrawingBufferSize(new p.THREE.Vector2()), rt = post.postDebug()._pipe?.scenePass?.renderTarget;
    const r = { ofPipe, left, built, failed: post.postDebug().failed, buffer: [sz.x, sz.y], target: rt ? [rt.width, rt.height] : null };
    p.renderer.setPixelRatio(pr); globalThis.__setB(0); await p.postFrame();
    return r;`);
  console.log(`  · ${JSON.stringify(after)}`);
  check("PX3 …and with glow gone they are gone: every render-target texture the pipeline made (its scene pass, colour and depth, and its bloom mips) is destroyed, nothing held", after.ofPipe >= 12 && after.left.length === 0 && after.built === false, JSON.stringify(after));
  check("PX4 a pixel-ratio change (the render-scale governor's lever): the scene pass's target follows the drawing buffer", !!after.target && after.target[0] === after.buffer[0] && after.target[1] === after.buffer[1], JSON.stringify(after));

  // PX6: an emitter at 60× white: the bloom's bright target (BloomNode's high-pass output, half resolution, half float) holds
  // 12 / exposure at its centre (Godot's glow_hdr_luminance_cap, on the exposed colour), per channel after the threshold;
  // uncapped it would hold 60
  const cap = await js(`const p = globalThis.__pp, post = await import('/lib/render/post.js'), T = p.THREE;
    const hot = new T.Mesh(new T.SphereGeometry(0.8, 32, 16), new T.MeshStandardNodeMaterial({ color: 0x000000, emissive: 0xffffff, emissiveIntensity: 60 }));
    p.S.add(hot); await p.renderer.compileAsync(p.S, p.cam);
    globalThis.__want.exposure = 2;   // the cap is on the exposed colour (Godot): at exposure 2 the emitter is 120 exposed, capped at 12 (the high pass works exposed)
    globalThis.__setB(1.5); await p.settle(p.postFrame);
    globalThis.__want.exposure = 1;
    const rt = post.postDebug()._pipe?.glow?._renderTargetBright; if (!rt) return { error: 'no bright target' };
    const [cx, cy] = p.proj(hot), x = Math.round(cx * rt.width / p.W), y = Math.round(rt.height / 2);   // the emitter sits at the vertical centre: either y origin reads it
    const raw = await p.renderer.readRenderTargetPixelsAsync(rt, x - 1, y - 1, 3, 3);
    const v = [...raw].map((h) => (raw instanceof Uint16Array ? T.DataUtils.fromHalfFloat(h) : h));
    const rgb = []; for (let i = 0; i < v.length; i += 4) rgb.push(Math.max(v[i], v[i + 1], v[i + 2]));
    p.S.remove(hot); globalThis.__setB(0); await p.postFrame();
    return { failed: post.postDebug().failed, size: [rt.width, rt.height], at: [x, y], max: Math.max(...rgb), rgb, type: raw?.constructor?.name };`);
  console.log(`  · ${JSON.stringify(cap)}`);
  check("PX6 an emitter at 60× white, exposure 2, feeds the glow 12 per channel (Godot's glow_hdr_luminance_cap, on the exposed colour after the threshold), not 120", !cap.error && Math.abs(cap.max - 12) < 0.1, JSON.stringify(cap));

  // PX7, PX8: Godot's glow first pass on the exposed colour: feedback = smoothstep(1, 3, max(r, g, b) × exposure).
  // The glow is the ring round an emitter, with the pipeline, less the same ring plain, at the same exposure.
  const knee = await js(`const p = globalThis.__pp, T = p.THREE;
    const ringGlow = async (emissive, k, e) => {
      const m = new T.Mesh(new T.SphereGeometry(0.45, 32, 16), new T.MeshStandardNodeMaterial({ color: 0x000000, emissive, emissiveIntensity: k }));
      m.position.set(1.6, 0, 0); p.S.add(m); await p.renderer.compileAsync(p.S, p.cam); globalThis.__want.exposure = e;
      globalThis.__setB(0); const a = await p.settle(p.plainFrame); globalThis.__setB(3); const b = await p.settle(p.postFrame);
      const [cx, cy] = p.proj(m), r = 0.45 / (2 * Math.tan(25 * Math.PI / 180) * 6) * p.H, ring = (px) => p.lum(px, cx, cy, r * 1.4, r * 2.4);
      p.S.remove(m); globalThis.__want.exposure = 1; globalThis.__setB(0); await p.postFrame();
      return a && b ? Math.round((ring(b) - ring(a)) * 100) / 100 : null; };
    return { red25: await ringGlow(0xff0000, 2.5, 1), white07e1: await ringGlow(0xffffff, 0.7, 1), white07e4: await ringGlow(0xffffff, 0.7, 4) };`);
  console.log(`  · ${JSON.stringify(knee)}`);
  check("PX7 the threshold reads the brightest channel (Godot), not luminance: a pure red emitter at 2.5 glows (its luminance, 0.53, is under the threshold)", knee.red25 != null && knee.red25 > 2, JSON.stringify(knee));
  check("PX8 the threshold is on the exposed colour: a white emitter at 0.7 does not glow at exposure 1 and does at exposure 4 (2.8 exposed)", knee.white07e1 != null && Math.abs(knee.white07e1) <= 1 && knee.white07e4 > 2, JSON.stringify(knee));

  // PX9: Godot's Screen (colour + glow − colour × glow / white) brightens less than additive where the glow lands on
  // something already lit, and still brightens: an emitter set just in front of the lit sphere
  const scr = await js(`const p = globalThis.__pp, T = p.THREE;
    const m = new T.Mesh(new T.SphereGeometry(0.3, 32, 16), new T.MeshStandardNodeMaterial({ color: 0x000000, emissive: 0xffffff, emissiveIntensity: 12 }));
    m.position.set(-0.6, 0, 1.2); p.S.add(m); await p.renderer.compileAsync(p.S, p.cam);
    const [cx, cy] = p.proj(p.lit), r = 1 / (2 * Math.tan(25 * Math.PI / 180) * 6) * p.H, onLit = (px) => p.lum(px, cx - r * 0.3, cy, 0, r * 0.4);
    globalThis.__setB(0); const a = await p.settle(p.plainFrame);
    globalThis.__want.mode = 'additive'; globalThis.__setB(3); const b = await p.settle(p.postFrame);
    globalThis.__want.mode = 'screen'; const c = await p.settle(p.postFrame);
    p.S.remove(m); globalThis.__want.mode = 'additive'; globalThis.__setB(0); await p.postFrame();
    return a && b && c ? { plain: Math.round(onLit(a) * 100) / 100, additive: Math.round(onLit(b) * 100) / 100, screen: Math.round(onLit(c) * 100) / 100 } : null;`);
  console.log(`  · ${JSON.stringify(scr)}`);
  check("PX9 over the lit sphere, Screen glow brightens it, and less than additive does (Godot's Screen, pre-curve, white 1 under ACES)", !!scr && scr.screen > scr.plain + 1 && scr.additive > scr.screen + 1, JSON.stringify(scr));

  // PX10: Screen never darkens (we differ from Godot here: its c + g − c·g/white pulls an exposed colour above white DOWN
  // toward white, so a white-hot core under a full glow turned lavender-grey, 12-08): an emitter at 8× white under
  // glowIntensity 1, Screen, is at least as bright at its core as with no glow, on every channel
  const core = await js(`const p = globalThis.__pp, T = p.THREE;
    const m = new T.Mesh(new T.SphereGeometry(0.6, 32, 16), new T.MeshStandardNodeMaterial({ color: 0x000000, emissive: 0xffd9a0, emissiveIntensity: 8 }));
    m.position.set(1.6, 0, 0); p.S.add(m); await p.renderer.compileAsync(p.S, p.cam);
    const [cx, cy] = p.proj(m), W = p.W;
    const rgb = (px) => { const out = [0, 0, 0]; let n = 0; for (let y = Math.round(cy) - 2; y <= Math.round(cy) + 2; y++) for (let x = Math.round(cx) - 2; x <= Math.round(cx) + 2; x++) { const i = (y * W + x) * 4; for (let c = 0; c < 3; c++) out[c] += px[i + c]; n++; } return out.map((v) => Math.round(v / n)); };
    globalThis.__setB(0); const a = await p.settle(p.plainFrame);
    globalThis.__want.mode = 'screen'; globalThis.__setB(1); const b = await p.settle(p.postFrame);
    p.S.remove(m); globalThis.__want.mode = 'additive'; globalThis.__setB(0); await p.postFrame();
    return a && b ? { plain: rgb(a), screen: rgb(b) } : null;`);
  console.log(`  · ${JSON.stringify(core)}`);
  check("PX10 Screen never darkens: an emitter at 8× white under glowIntensity 1, Screen, is at least as bright at its core as with no glow, every channel (Godot's formula greys it: we differ)", !!core && core.screen.every((v: number, i: number) => v >= core.plain[i] - 1), JSON.stringify(core));

  const real = errors.filter((e) => !/popErrorScope|sky finish/.test(e));
  check("PX5 no page errors", real.length === 0, JSON.stringify(real.slice(0, 4)));
} catch (e) { check("the run threw", false, String((e as any)?.stack ?? e)); }
console.log(`[post-pixels-check] ${tally.passed} passed, ${tally.failed} failed${tally.note()}`);
await bench.cleanup(tally.failed ? 1 : 0);
process.exit(tally.failed ? 1 : 0);
