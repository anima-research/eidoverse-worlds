// gate: lane=browser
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
    // …and the pixel ratio: on a loaded machine the governor's pixels rung steps it down between our frames (whatever render.scale
    // says), and two frames compared were drawn at two sizes (the 12-08 gate's PXA8). __want.pr: the ratio our frames draw at
    const holdE = () => { if (g.__want?.exposure != null) renderer.toneMappingExposure = g.__want.exposure; if (g.__want?.pr != null && renderer.getPixelRatio() !== g.__want.pr) renderer.setPixelRatio(g.__want.pr); };
    const plainFrame = () => { holdE(); renderer.setRenderTarget(null); renderer.render(S, cam); return grab(); };
    // the test's strengths, held: a ticking sky re-applies its tuning ~1 Hz (sky.js updateSky → render → applyTuning), and
    // that hands post.js the WORLD's bloom (none here) between our frames; every frame of ours re-asserts the test's value
    // __setB(intensity): 0 = no glow; else the environment's glowEnabled at that intensity, in __want.mode (additive unless a row says screen)
    const post = await import('/lib/render/post.js'), AJ = await import('/lib/render/adjust.js'); g.__want = { bloom: 0, mode: 'additive', exposure: 1, pr: renderer.getPixelRatio() };
    // __want.ae: the environment's autoExposure* fields (null: none), held beside the glow
    const env = () => ({ ...(g.__want.bloom > 0 ? { glowEnabled: true, glowIntensity: g.__want.bloom, glowBlendMode: g.__want.mode } : {}), ...(g.__want.ae ?? {}), ...(g.__want.ssao ?? {}), ...(g.__want.ssil ?? {}), ...(g.__want.ssr ?? {}), ...(g.__want.adjust ?? {}) });
    g.__setB = (v) => { g.__want.bloom = v; post.setGlow(env()); };
    const hold = () => { post.setGlow(env()); post.setAutoExposure?.(env()); post.setSsao?.(env()); post.setSsil?.(env()); post.setSsr?.(env()); AJ.setAdjustments(env()); holdE(); };
    const postFrame = async () => { hold(); const d = post.postPass(renderer, S, cam); if (d) d(); else renderer.render(S, cam); return grab(); };
    // frames until two in a row read the same (a WebGL program links in parallel and pops in a frame late, syncgate.js)
    const settle = async (f) => { let prev = null; for (let i = 0; i < 90; i++) { await new Promise((r) => requestAnimationFrame(r)); const px = await f(); if (prev && px.every((v, j) => v === prev[j])) return px; prev = px; } return null; };
    const diff = (a, b) => { let max = 0, n = 0; for (let i = 0; i < a.length; i += 4) for (let c = 0; c < 3; c++) { const d = Math.abs(a[i + c] - b[i + c]); if (d > max) max = d; if (d > 1) n++; } return { max, over1: n }; };
    const lum = (px, cx, cy, r0, r1) => { let t = 0, n = 0; for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { const d = Math.hypot(x - cx, y - cy); if (d >= r0 && d < r1) { const i = (y * W + x) * 4; t += 0.2126 * px[i] + 0.7152 * px[i + 1] + 0.0722 * px[i + 2]; n++; } } return n ? t / n : 0; };
    const proj = (o) => { const v = o.position.clone().project(cam); return [(v.x + 1) / 2 * W, (1 - v.y) / 2 * H]; };
    await renderer.compileAsync(S, cam);
    g.__pp = { THREE, renderer, S, cam, lit, hot, hold, holdE, grab, plainFrame, postFrame, settle, diff, lum, proj, W, H };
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
  // a screenshot's note (render/shotlook.js lookInfo), as the real page writes it, survives the reply's cleaning whole (shared/shotframe.js
  // cleanRender drops any note with a field outside its values): its passes are the pipeline's drawn ones (cold read S-3)
  const note = await js(`const L = await import('/lib/render/shotlook.js'), SF = await import('/shared/shotframe.js'), post = await import('/lib/render/post.js');
    const i = L.lookInfo(), c = SF.cleanRender(i), d = post.postDebug(); return { i, c, drawn: d.active && !d.failed ? d.passes : '' };`);
  check("PXN the real page's screenshot note passes the reply's cleaning, its passes the pipeline's drawn ones and its quality the page's own",
    !!note.c && note.c.passes.join("+") === note.drawn && note.c.quality === note.i.quality && note.c.asked === false && JSON.stringify(note.c.world) === JSON.stringify(note.i.world), JSON.stringify(note));

  // PX2: an emitter at 12× white: with bloom the dark ring round it brightens; plain does not
  const glow = await js(`const p = globalThis.__pp, post = await import('/lib/render/post.js');
    p.S.add(p.hot); await p.renderer.compileAsync(p.S, p.cam);
    globalThis.__setB(0); const a = await p.settle(p.plainFrame);
    globalThis.__setB(1.5); const b = await p.settle(p.postFrame);
    globalThis.__setB(3); const c = await p.settle(p.postFrame);
    let worlds = 0; const draw = p.renderer.render; p.renderer.render = function (s, ...a) { if (s === p.S) worlds++; return draw.call(this, s, ...a); }; await p.postFrame(); p.renderer.render = draw;
    const [cx, cy] = p.proj(p.hot), r = 0.45 / (2 * Math.tan(25 * Math.PI / 180) * 6) * p.H;   // the emitter's radius on screen
    const ring = (px) => px ? p.lum(px, cx, cy, r * 1.4, r * 2.4) : null;
    p.S.remove(p.hot);
    return { worlds, settled: !!a && !!b && !!c, ring: [ring(a), ring(b), ring(c)], r };`);
  console.log(`  · ${JSON.stringify(glow)}`);
  const [r0, r1, r3] = glow.ring ?? [];
  check("PX2 an emitter at 12× white glows: the ring round it is brighter with glowIntensity 1.5 than plain, and brighter still at 3", glow.settled && r1 > r0 + 4 && r3 > r1 + 2, JSON.stringify(glow));

  check("PX2b a glowing frame draws the world once, whatever reads its picture", glow.worlds === 1, glow.worlds);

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
    const pr = globalThis.__want.pr; globalThis.__want.pr = pr * 0.5; p.renderer.setPixelRatio(pr * 0.5);
    await new Promise((r) => requestAnimationFrame(r)); await p.postFrame();   // a pass resizes in updateBefore, once per frame (three's NodeUpdateType.FRAME)
    const sz = p.renderer.getDrawingBufferSize(new p.THREE.Vector2()), rt = post.postDebug()._pipe?.scenePass?.renderTarget;
    const r = { ofPipe, left, built, failed: post.postDebug().failed, buffer: [sz.x, sz.y], target: rt ? [rt.width, rt.height] : null };
    globalThis.__want.pr = pr; p.renderer.setPixelRatio(pr); globalThis.__setB(0); await p.postFrame();
    return r;`);
  console.log(`  · ${JSON.stringify(after)}`);
  check("PX3 …and with glow gone they are gone: every render-target texture the pipeline made (its scene pass, colour and depth, and its bloom mips) is destroyed, nothing held", after.ofPipe >= 12 && after.left.length === 0 && after.built === false, JSON.stringify(after));
  check("PX4 a pixel-ratio change (the render-scale governor's lever): the scene pass's target follows the drawing buffer", !!after.target && after.target[0] === after.buffer[0] && after.target[1] === after.buffer[1], JSON.stringify(after));

  // PXD: debanding (render/deband.js, Godot's use_debanding): a dark full-screen ramp, the middle row read. Off, each 8-bit step is a
  // flat band (R's floor, 12-09); on, the dither breaks every band into grain and the row's mean stays where it was
  const deb = await js(`const p = globalThis.__pp, post = await import('/lib/render/post.js'), { settings } = await import('/lib/settings.js'), { uv, mix, vec3 } = await import('three/tsl');
    const R = new p.THREE.Scene(), m = new p.THREE.MeshBasicNodeMaterial(); m.colorNode = mix(vec3(0.004), vec3(0.02), uv().x);   // linear: sRGB codes ~12..37 under aces
    const q = new p.THREE.Mesh(new p.THREE.PlaneGeometry(2, 2), m); q.frustumCulled = false; R.add(q);
    const oc = new p.THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1); oc.position.z = 0.5;
    const S0 = p.S, C0 = p.cam; p.S = R; p.cam = oc;
    const row = (px) => { const y = p.H >> 1, v = []; for (let x = 4; x < p.W - 4; x++) { const i = (y * p.W + x) * 4; v.push(px[i] + px[i + 1] + px[i + 2]); } return v; };
    const measure = (px) => { if (!px) return null; const v = row(px); let run = 1, longest = 1; for (let i = 1; i < v.length; i++) { run = v[i] === v[i - 1] ? run + 1 : 1; if (run > longest) longest = run; }
      // stair: what the eye averages, the RMS of a 5-px box mean against a 25-px one (a band edge is a step in the first, not the second)
      const box = (k, i) => { let t = 0; for (let j = i - k; j <= i + k; j++) t += v[j]; return t / (2 * k + 1); }; let e = 0, n = 0;
      for (let i = 12; i < v.length - 12; i++) { const d = (box(2, i) - box(12, i)) / 3; e += d * d; n++; }
      return { longest, distinct: new Set(v).size, mean: v.reduce((a, b) => a + b, 0) / v.length / 3, stair: +Math.sqrt(e / n).toFixed(3) }; };
    const frame = (f) => () => { const d = f === 'plain' ? null : post.postPass(p.renderer, p.S, p.cam); p.hold(); if (d) d(); else { p.renderer.setRenderTarget(null); p.renderer.render(p.S, p.cam); } return p.grab(); };
    const both = async (f) => { settings.set('render.debanding', false); const off = measure(await p.settle(frame(f))); settings.set('render.debanding', true); const on = measure(await p.settle(frame(f))); return { off, on }; };
    const out = {};
    try {
      globalThis.__setB(0); out.plain = await both('plain');
      globalThis.__setB(1.5); out.pipe = await both('pipe'); out.pipeKey = post.postDebug().passes;
      settings.set('render.screenSpaceAA', 'smaa'); out.smaa = await both('pipe'); out.smaaKey = post.postDebug().passes;
    } finally { settings.set('render.screenSpaceAA', null); settings.set('render.debanding', null); globalThis.__setB(0); p.S = S0; p.cam = C0; }
    out.installed = globalThis.__debandInstalled;
    return out;`);
  console.log(`  · ${JSON.stringify(deb)}`);
  // green 12-09: off longest 21, stair 0.248 (a hard staircase: 0.29); on 7, 0.074. A ±½-step dither leaves short runs at a code's centre
  const banded = (r: any) => !!r?.off && !!r?.on && r.off.longest >= 12 && r.off.stair >= 0.15 && r.on.longest * 2 <= r.off.longest && r.on.stair <= 0.12 && Math.abs(r.on.mean - r.off.mean) < 0.25;
  check("PXD1 debanding, the plain path: off, the dark ramp's 8-bit steps are bands 12+ pixels wide and its smoothed profile a staircase; on, runs half as long, the staircase under half, the mean within a quarter step", deb.installed === true && banded(deb.plain), JSON.stringify(deb.plain));
  check("PXD2 …the post pipeline's last pass the same (glow built, nothing above threshold)", /glow/.test(deb.pipeKey ?? "") && banded(deb.pipe), JSON.stringify([deb.pipeKey, deb.pipe]));
  check("PXD3 …and with SMAA last, the dither after it (Godot dithers in SMAA's blend)", /smaa/.test(deb.smaaKey ?? "") && banded(deb.smaa), JSON.stringify([deb.smaaKey, deb.smaa]));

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

  // AUTO EXPOSURE (Godot 3's auto_exposure_*, render/autoexposure.js): a flat unlit view at known scene-linear values, an
  // orthographic camera; two halves so a mean can be told from a log mean. The adapted luminance is read back (postExposure).
  // Each "first frame" is the first of a NEW pipeline (fresh targets), its programs already linked by an earlier one
  const aeSetup = await js(`const p = globalThis.__pp, T = p.THREE, post = await import('/lib/render/post.js'), g = globalThis;
    const A = new T.Scene(), cam = new T.OrthographicCamera(-1, 1, 1, -1, 0.1, 10); cam.position.z = 5;
    const half = (x) => { const m = new T.Mesh(new T.PlaneGeometry(1, 2), new T.MeshBasicNodeMaterial()); m.position.x = x; A.add(m); return m; };
    const L = half(-0.5), R = half(0.5);
    const paint = (l, r = l) => { L.material.color.setRGB(...l, T.LinearSRGBColorSpace); R.material.color.setRGB(...r, T.LinearSRGBColorSpace); };
    const aeFrame = async (sc = A, c = cam) => { p.hold(); const d = post.postPass(p.renderer, sc, c); if (d) d(); else p.renderer.render(sc, c); return p.grab(); };
    const plainAt = (e, sc = A, c = cam) => { g.__want.exposure = e; p.holdE(); p.renderer.setRenderTarget(null); p.renderer.render(sc, c); const px = p.grab(); g.__want.exposure = 1; return px; };
    const none = async () => { g.__want.ae = null; g.__setB(0); await aeFrame(); };
    const read = async () => { const r = await post.postExposure(p.renderer); return r && { lum: Math.round(r.lum * 1e5) / 1e5, factor: Math.round(r.factor * 1e4) / 1e4 }; };
    paint([0.1, 0.1, 0.1]); await p.renderer.compileAsync(A, cam);
    g.__ae = { A, cam, paint, aeFrame, plainAt, none, read };
    // warm: one pipeline with auto exposure, run until its programs link, then none
    g.__want.ae = { autoExposureEnabled: true }; await p.settle(() => aeFrame()); await none();
    return { built: post.postDebug().built };`);
  console.log(`  · ${JSON.stringify(aeSetup)}`);

  const flat = await js(`const p = globalThis.__pp, a = globalThis.__ae, post = await import('/lib/render/post.js'), g = globalThis;
    const view = async (l, r, ae) => { a.paint(l, r); await a.none(); g.__want.ae = { autoExposureEnabled: true, ...ae }; const first = await a.aeFrame(); const got = await a.read(); return { first, got, d: post.postDebug() }; };
    const grey = await view([0.2, 0.2, 0.2], undefined, {});
    const ref2 = a.plainAt(2);
    const dark = await view([0.01, 0.01, 0.01], undefined, {});
    const ref25 = a.plainAt(2.5);
    const red = await view([0.3, 0.1, 0.05], undefined, {});
    const split = await view([0.02, 0.02, 0.02], [0.38, 0.38, 0.38], {});
    const bright = await view([0.1, 0.1, 0.1], undefined, { autoExposureScale: 0.8, autoExposureMinLuma: 0.2 });
    const sky = await view([0.1, 0.1, 0.1], [20, 20, 20], {}), sky2 = await view([0.1, 0.1, 0.1], [20, 20, 20], { autoExposureMaxLuma: 2 });
    await a.none();
    return { sky: sky.got, sky2: sky2.got, grey: grey.got, greyForced: grey.d.autoExposure?.view, greyDiff: p.diff(grey.first, ref2), dark: dark.got, darkDiff: p.diff(dark.first, ref25), red: red.got, split: split.got, bright: bright.got, passes: grey.d.passes };`);
  console.log(`  · ${JSON.stringify(flat)}`);
  check("PXA1 auto exposure alone (no glow), a flat view at 0.2: a pipeline whose FIRST frame measures 0.2 and exposes × 0.4 / 0.2 = 2, the same picture as the plain path at exposure 2 (a multiplier with tonemapExposure, nothing else)",
    flat.passes === "ae" && Math.abs(flat.grey?.lum - 0.2) < 2e-3 && Math.abs(flat.grey?.factor - 2) < 0.02 && flat.greyForced?.forced === 1 && flat.greyDiff.max <= 1, JSON.stringify({ grey: flat.grey, forced: flat.greyForced, diff: flat.greyDiff }));
  check("PXA2 a view darker than autoExposureMinLuma (0.01 < its absent 0.16) is brightened only to scale / min = 2.5 (Godot's clamp on the luminance; R 12-09: a lift of about ×2–3, not Godot 3's ×8), the plain picture at 2.5, on its first frame too",
    Math.abs(flat.dark?.lum - 0.16) < 1e-4 && flat.darkDiff.max <= 1, JSON.stringify({ dark: flat.dark, diff: flat.darkDiff }));
  check("PXA3 the measure is the brightest channel (Godot), not luminance: a view at linear (0.3, 0.1, 0.05) measures 0.3 (its luminance is 0.14)", Math.abs(flat.red?.lum - 0.3) < 2e-3, JSON.stringify(flat.red));
  check("PXA4 the measure is the log average of the view, each pixel held to the world's bounds first: half 0.02 (held to the least, 0.16), half 0.38 measures √(0.16 × 0.38) = 0.2466 (a plain mean would be 0.2)", Math.abs(flat.split?.lum - 0.2466) < 0.003, JSON.stringify(flat.split));
  check("PXA11 a sky far brighter than the ground does not set the exposure alone, and autoExposureMaxLuma works above 1: half the view at 0.1 under a sky at 20 measures √(0.16 × 8) = 1.131 (a plain mean: 4.1 or more), and with a max of 2, √(0.16 × 2) = 0.566",
    Math.abs(flat.sky?.lum - 1.1314) < 0.02 && Math.abs(flat.sky2?.lum - 0.5657) < 0.01, JSON.stringify({ sky: flat.sky, max2: flat.sky2 }));
  check("PXA5 the fields reach the GPU: scale 0.8 over a min luma of 0.2 holds a view at 0.1 to 0.2, exposure 4", Math.abs(flat.bright?.lum - 0.2) < 1e-4 && Math.abs(flat.bright?.factor - 4) < 0.01, JSON.stringify(flat.bright));

  // the adaptation's clock is the test's (the node's `clock`): each frame is 1/60 s later, so k is known, whatever the machine's
  // load (a gate at load 47 made frames slow, k large, and a wall-clock row's "not converged yet" false)
  const adapt = await js(`const p = globalThis.__pp, a = globalThis.__ae, post = await import('/lib/render/post.js'), g = globalThis;
    a.paint([0.1, 0.1, 0.1]); await a.none(); g.__want.ae = { autoExposureEnabled: true, autoExposureSpeed: 2 };
    await a.aeFrame(); const at = await a.read();
    const node = post.postDebug()._pipe?.ae; let t = 1e6; if (node) node.clock = () => t;
    const tick = async () => { t += 1000 / 60; await a.aeFrame(); };
    await tick();   // the first reading on the test's clock is a gap of minutes: a forced set, of the same view
    a.paint([0.4, 0.4, 0.4]);
    await tick(); const one = await a.read(), k = post.postDebug().autoExposure?.view?.k;
    const steps = []; for (let i = 0; i < 6; i++) { await tick(); steps.push((await a.read())?.lum); }
    await a.aeFrame(); const still = await a.read();   // no time passed: k 0, nothing moves
    post.settleExposure(); await a.aeFrame(); const settled = await a.read();
    const { adaptStep, adaptK } = await import('/lib/render/autoexposure.js');
    const want = at ? adaptStep(at.lum, 0.4, adaptK(2, 1 / 60), 0.05, 8) : null;
    await a.none();
    return { at, one, k, kWant: adaptK(2, 1 / 60), want, steps, still, settled };`);
  console.log(`  · ${JSON.stringify(adapt)}`);
  check("PXA6 after a change the exposure eases: one frame (1/60 s) later the GPU holds Godot's step (prev + (measured − prev) × k, k = 1 − exp(−speed × dt) = 0.0328 at speed 2), its JS twin, to 1e-4",
    Math.abs(adapt.k - adapt.kWant) < 1e-9 && adapt.want != null && Math.abs(adapt.one?.lum - adapt.want) < 1e-4 && adapt.one.lum > 0.1 + 1e-4 && adapt.one.lum < 0.4 - 1e-4, JSON.stringify(adapt));
  check("PXA6 …and keeps climbing toward the new view, frame on frame, without passing it", adapt.steps.every((v: number, i: number) => v > (i ? adapt.steps[i - 1] : adapt.one.lum) && v < 0.4), JSON.stringify(adapt.steps));
  // the scene pass is half float: 0.4 is held as 0.39990 (an ulp there is 0.00024), so "converged" is to 5e-4
  check("PXA7 settleExposure() (a still: capture.js) takes the converged value on the next frame (0.4, to the scene pass's half float); a frame with no time passed moves nothing",
    Math.abs(adapt.settled?.lum - 0.4) < 5e-4 && Math.abs(adapt.still?.lum - adapt.steps[5]) < 1e-6 && adapt.steps[5] < 0.39, JSON.stringify({ last: adapt.steps[5], still: adapt.still, settled: adapt.settled }));

  // PXA8: glow and auto exposure in one pipeline: the glow's threshold is on the exposed colour, so the picture is exactly the
  // one with auto exposure off and the exposure × its factor. The FIRST frame of a new pipeline must already be that: three
  // runs updateBefore nodes in the order the output graph meets them, and the glow's high pass reads this frame's factor only
  // if auto exposure's node is met first (post.js ORDER MATTERS); otherwise it reads fresh targets (a factor of 4000).
  // Both pipelines' programs are linked first (each run until its frames hold still, then more), so no frame compared is one
  // drawn while a program was still linking (a loaded machine links late, and two unlinked frames read alike)
  const both = await js(`const p = globalThis.__pp, a = globalThis.__ae, post = await import('/lib/render/post.js'), g = globalThis;
    p.S.add(p.hot); await p.renderer.compileAsync(p.S, p.cam);
    const steady = async (f) => { await p.settle(f); for (let i = 0; i < 8; i++) { await new Promise((r) => requestAnimationFrame(r)); await f(); } return p.settle(f); };
    const on = () => { g.__want.ae = { autoExposureEnabled: true, autoExposureScale: 0.8 }; g.__setB(1.5); };
    on(); const warmAe = await steady(() => a.aeFrame(p.S, p.cam)); const fWarm = await a.read();
    g.__want.ae = null; g.__setB(1.5); g.__want.exposure = fWarm?.factor ?? 1; await steady(p.postFrame); g.__want.exposure = 1;
    await a.none(); on();
    const first = await a.aeFrame(p.S, p.cam), f = await a.read(), passes = post.postDebug().passes;
    g.__want.ae = null; g.__setB(1.5); g.__want.exposure = f?.factor ?? 1;
    const ref = await steady(p.postFrame); g.__want.exposure = 1;
    const dbgRef = (({ _pipe, ...d }) => ({ passes: d.passes, active: d.active, why: d.why, failed: d.failed, builds: d.builds, glow: d.glow?.intensity, exp: p.renderer.toneMappingExposure }))(post.postDebug());
    g.__setB(0); await p.postFrame(); p.S.remove(p.hot);
    const [cx, cy] = p.proj(p.hot), r = 0.45 / (2 * Math.tan(25 * Math.PI / 180) * 6) * p.H, ring = (px) => px ? Math.round(p.lum(px, cx, cy, r * 1.4, r * 2.4) * 100) / 100 : null;
    return { passes, f, fWarm, diff: ref ? p.diff(first, ref) : null, ring: [ring(first), ring(ref), ring(warmAe)], dbgRef };`);
  console.log(`  · ${JSON.stringify(both)}`);
  check("PXA8 glow + auto exposure: the first frame of a new pipeline is the picture with auto exposure off at exposure × its factor, glow included (glow reads the adapted exposure, this frame's)",
    both.passes === "glow+ae" && both.f?.factor > 1 && !!both.diff && both.diff.max <= 2 && both.ring?.[0] > 10, JSON.stringify(both));

  // PXA9: a still is a second draw inside one animation frame (capture.js renders from a socket message, outside the loop).
  // three runs FRAME nodes once per animation frame, so the pipeline must renew its passes per draw: the scene pass from the
  // new pose (glow alone, the pipeline since 41b8b9d77), and auto exposure settled on the new view
  const still = await js(`const p = globalThis.__pp, a = globalThis.__ae, post = await import('/lib/render/post.js'), g = globalThis;
    p.S.add(p.hot); await p.renderer.compileAsync(p.S, p.cam);
    g.__want.ae = null; g.__setB(1.5); await p.settle(p.postFrame);
    const [x0, y0] = p.proj(p.hot);
    await new Promise((r) => requestAnimationFrame(r));
    const before = await p.postFrame(); const dbgBefore = (({ _pipe, ...d }) => ({ passes: d.passes, active: d.active, why: d.why, failed: d.failed, builds: d.builds, exp: p.renderer.toneMappingExposure }))(post.postDebug());
    p.hot.position.set(0.2, 1.5, 0); const moved = await p.postFrame();   // one task: one animation frame
    const [x1, y1] = p.proj(p.hot); p.hot.position.set(1.6, 0, 0);   // up into empty sky, clear of the lit sphere
    const at = (px, x, y) => Math.round(p.lum(px, x, y, 0, 4));
    g.__setB(0); await p.postFrame(); p.S.remove(p.hot);
    // auto exposure: settled on 0.1, then in one task the view becomes 0.4 and a still is drawn
    a.paint([0.1, 0.1, 0.1]); await a.none(); g.__want.ae = { autoExposureEnabled: true }; await p.settle(() => a.aeFrame());
    await new Promise((r) => requestAnimationFrame(r));
    // the new view is split (0.1 | 0.7, 0.335 by its log average): a converged flat view is always the same grey, so only a view with a shape
    // tells the new draw from the old one
    await a.aeFrame(); a.paint([0.1, 0.1, 0.1], [0.7, 0.7, 0.7]); post.settleExposure(); const shot = await a.aeFrame(); const got = await a.read();
    const ref = a.plainAt(got?.factor ?? 1);   // the plain picture of the new view at the exposure the still read
    await a.none();
    return { dbgBefore, glowBefore: { old: at(before, x0, y0), new: at(before, x1, y1) }, glowMoved: { old: at(moved, x0, y0), new: at(moved, x1, y1) }, ae: got, aeDiff: p.diff(shot, ref) };`);
  console.log(`  · ${JSON.stringify(still)}`);
  check("PXA9 a second draw in one animation frame (a still) draws the scene as it is now: the glowing emitter moved within the frame is drawn where it went, not where it was",
    still.glowMoved.new > still.glowBefore.new + 40 && still.glowMoved.old < still.glowBefore.old - 40, JSON.stringify(still));
  check("PXA9 …and a still settles auto exposure on the view it draws, in that same draw (0.1 | 0.7 measures √(0.16 × 0.7) = 0.335: the plain picture of it at that exposure)",
    Math.abs(still.ae?.lum - 0.3347) < 0.005 && still.aeDiff.max <= 1, JSON.stringify({ ae: still.ae, diff: still.aeDiff }));

  // PXA10: SMAA too (high and ultra): three's SMAANode and the picture it reads run once per animation frame unless told otherwise,
  // so an agent's screenshot showed the pose before it. SMAA alone, then under glow
  const smaaStill = await js(`const p = globalThis.__pp, post = await import('/lib/render/post.js'), { settings } = await import('/lib/settings.js'), out = {};
    const at = (px, x, y) => Math.round(p.lum(px, x, y, 0, 4));
    p.S.add(p.hot);
    try { settings.set('render.screenSpaceAA', 'smaa');
      for (const [k, b] of [['smaa', 0], ['glow+smaa', 1.5]]) {
        p.hot.position.set(1.6, 0, 0); await p.renderer.compileAsync(p.S, p.cam); globalThis.__setB(b); await p.settle(p.postFrame); const [x0, y0] = p.proj(p.hot);
        await new Promise((r) => requestAnimationFrame(r));
        const before = await p.postFrame(); p.hot.position.set(0.2, 1.5, 0); const moved = await p.postFrame(), [x1, y1] = p.proj(p.hot);   // one task: one animation frame
        out[k] = { passes: post.postDebug().passes, before: { old: at(before, x0, y0), new: at(before, x1, y1) }, moved: { old: at(moved, x0, y0), new: at(moved, x1, y1) } };
      }
    } finally { settings.set('render.screenSpaceAA', null); globalThis.__setB(0); p.hot.position.set(1.6, 0, 0); await p.postFrame(); p.S.remove(p.hot); }
    return out;`);
  console.log(`  · ${JSON.stringify(smaaStill)}`);
  check("PXA10 under SMAA, alone and after glow, a second draw in one animation frame (a still) draws the scene as it is now, not the pose before it",
    ["smaa", "glow+smaa"].every((k) => { const r = smaaStill[k]; return r?.passes === k && r.moved.new > r.before.new + 40 && r.moved.old < r.before.old - 40; }), JSON.stringify(smaaStill));

  // AMBIENT OCCLUSION (Godot's ssao_*, render/ao.js). A floor, a box on it and an unlit panel in the box's crease, through a
  // camera looking down at them; the lights are switched per row: an ambient light (three's indirect diffuse, which AO
  // occludes), a sun (direct: AO must leave it alone, Godot's ssao_light_affect 0) and an environment as the sky makes it
  // (an equirect render target refilled with needsPMREMUpdate: sky_baked.js), all three for PXO1.
  const aoSetup = await js(`const p = globalThis.__pp, post = await import('/lib/render/post.js'), T = p.THREE, r = p.renderer, g = globalThis;
    const { settings } = await import('/lib/settings.js'); try { settings.set('post.ao', 100); } catch { /* no such row: before AO, every PXO row goes red on its own */ }   // the tier's default may be 0
    const S = new T.Scene(); S.background = new T.Color(0, 0, 0);
    const cam = new T.PerspectiveCamera(50, p.W / p.H, 0.1, 100); cam.position.set(0, 2.2, 4.2); cam.lookAt(0, 0.3, 0); cam.updateMatrixWorld(true);
    const envRT = new T.RenderTarget(64, 32, { type: T.HalfFloatType, depthBuffer: false }); envRT.texture.mapping = T.EquirectangularReflectionMapping; envRT.texture.colorSpace = T.LinearSRGBColorSpace;
    const fillM = new T.MeshBasicNodeMaterial({ color: new T.Color().setRGB(0.15, 0.2, 0.45, T.LinearSRGBColorSpace) }); fillM.toneMapped = false;
    const fillS = new T.Scene(); fillS.add(new T.Mesh(new T.PlaneGeometry(2, 2), fillM)); const fillC = new T.OrthographicCamera(-1, 1, 1, -1, 0, 1); fillC.position.z = 0.5;
    const refill = () => { const prev = r.getRenderTarget(); r.setRenderTarget(envRT); r.render(fillS, fillC); r.setRenderTarget(prev); envRT.texture.needsPMREMUpdate = true; };
    refill();
    const mat = new T.MeshStandardNodeMaterial({ color: 0xb0b0b0, roughness: 0.9 });
    S.add(new T.Mesh(new T.PlaneGeometry(12, 12).rotateX(-Math.PI / 2), mat));
    const box = new T.Mesh(new T.BoxGeometry(1, 1, 1), mat); box.position.set(-0.8, 0.5, 0); S.add(box);
    const panel = new T.Mesh(new T.PlaneGeometry(0.5, 0.5), new T.MeshBasicNodeMaterial({ color: new T.Color().setRGB(0.5, 0.5, 0.5, T.LinearSRGBColorSpace) }));
    panel.position.set(0.05, 0.25, 0.3); S.add(panel);   // unlit, standing on the floor beside the box's corner
    // an unlit box (a picture's frame, a screen) on its own, to the right: it is not lit, but it still occludes
    const ubox = new T.Mesh(new T.BoxGeometry(0.6, 0.6, 0.6), new T.MeshBasicNodeMaterial({ color: new T.Color().setRGB(0.4, 0.4, 0.4, T.LinearSRGBColorSpace) }));
    ubox.position.set(1.7, 0.3, 0); S.add(ubox);
    const amb = new T.AmbientLight(0xffffff, 1.5), sun = new T.DirectionalLight(0xffffff, 2.5); sun.position.set(3, 5, 2);
    const lights = (o) => { for (const [l, on] of [[amb, o.amb], [sun, o.sun]]) { if (on && !l.parent) S.add(l); if (!on && l.parent) S.remove(l); } S.environment = o.env ? envRT.texture : null; };
    const plainF = () => { p.hold(); r.setRenderTarget(null); r.render(S, cam); return p.grab(); };
    const aoF = async () => { p.hold(); const d = post.postPass(r, S, cam); if (d) d(); else r.render(S, cam); return p.grab(); };
    // a frame pair, each settled: plain (no AO asked), then with the AO asked (__want.ssao), at the same lights
    const pair = async (ssao) => { g.__want.ssao = null; const a = await p.settle(plainF); g.__want.ssao = { ssaoEnabled: true, ...ssao }; const b = await p.settle(aoF); return [a, b]; };
    const off = async () => { g.__want.ssao = null; await aoF(); };
    const at = (x, y, z) => { const v = new T.Vector3(x, y, z).project(cam); return [(v.x + 1) / 2 * p.W, (1 - v.y) / 2 * p.H]; };
    const worse = (a, b) => { let n = 0, max = 0; for (let i = 0; i < a.length; i += 4) for (let c = 0; c < 3; c++) { const d = b[i + c] - a[i + c]; if (d > max) max = d; if (d > 1) n++; } return { brighter: n, max }; };
    const darker = (a, b) => { let n = 0; for (let i = 0; i < a.length; i += 4) if (a[i] + a[i + 1] + a[i + 2] - b[i] - b[i + 1] - b[i + 2] > 9) n++; return n; };
    await r.compileAsync(S, cam);
    g.__ao = { S, cam, refill, lights, plainF, aoF, pair, off, at, worse, darker, box, panel, envRT, fillM };
    return { ok: true };`);
  console.log(`  · ${JSON.stringify(aoSetup)}`);

  // PXO1: an occlusion pass never brightens anything (AO ≤ 1): every light on, the darkest the fields allow (intensity 16,
  // power 16), and again after the environment re-bakes while the AO pipeline draws (the November 4080 bug: the lab's
  // pre-pass swallowed the PMREM's regeneration and the loft lit up 2.6×, DEBUG-ao-brightening-2026-11-28)
  const o1 = await js(`const p = globalThis.__pp, a = globalThis.__ao, post = await import('/lib/render/post.js');
    a.lights({ amb: true, sun: true, env: true });
    const [x, y] = await a.pair({ ssaoIntensity: 16, ssaoPower: 16 });
    a.refill(); const z = await p.settle(a.aoF); a.refill(); const plainAfter = await p.settle(a.plainF);
    const out = { passes: post.postDebug().passes, failed: post.postDebug().failed, before: a.worse(x, y), after: a.worse(plainAfter, z), darker: a.darker(x, y) };
    await a.off(); return out;`);
  console.log(`  · ${JSON.stringify(o1)}`);
  check("PXO1 ambient occlusion never brightens: every light on (ambient, sun, environment), intensity 16 and power 16, no pixel of any channel is brighter than the plain frame's (by more than 1 of 255), yet it does darken",
    o1.passes === "ao" && o1.before.brighter === 0 && o1.darker > 50, JSON.stringify(o1));
  check("PXO1 …and after the environment re-bakes (needsPMREMUpdate) while the AO pipeline draws, still never brighter than the plain frame of that environment",
    o1.passes === "ao" && o1.after.brighter === 0, JSON.stringify(o1));

  // PXO2, PXO3: only the ambient light is occluded (Godot's ssao_light_affect 0, its default): lit by the sun alone the AO frame
  // is the plain frame; lit by the ambient alone the crease where the box meets the floor darkens, open floor far from it does not
  const o2 = await js(`const p = globalThis.__pp, a = globalThis.__ao;
    a.lights({ sun: true }); const [s0, s1] = await a.pair({});
    a.lights({ amb: true }); const [m0, m1] = await a.pair({});
    const [cx, cy] = a.at(-0.8, 0.05, 0.6), [fx, fy] = a.at(-2.4, 0, 1.6), [ux, uy] = a.at(0.05, 0.3, 0.3), [bx, by] = a.at(1.7, 0.02, 0.36);
    const L = (px, x, y) => +p.lum(px, x, y, 0, 3).toFixed(1);
    const out = { sunDiff: p.diff(s0, s1), crease: [L(m0, cx, cy), L(m1, cx, cy)], open: [L(m0, fx, fy), L(m1, fx, fy)], unlit: [L(m0, ux, uy), L(m1, ux, uy)], byUnlit: [L(m0, bx, by), L(m1, bx, by)] };
    await a.off(); return out;`);
  console.log(`  · ${JSON.stringify(o2)}`);
  check("PXO2 direct light is never occluded: lit by the sun alone, the frame with AO is the plain frame (every channel within 1 of 255)", o2.sunDiff.max <= 1, JSON.stringify(o2));
  check("PXO3 the ambient light is: lit by it alone, the floor where the box stands darkens by a fifth or more, and open floor far from anything stays within 2",
    o2.crease[1] < o2.crease[0] * 0.8 && Math.abs(o2.open[1] - o2.open[0]) <= 2, JSON.stringify(o2));
  check("PXO9 an unlit object still occludes (it is in the pre-pass): the floor at the foot of an unlit box darkens by a twentieth or more (green 12-08: 9.7%; not drawn in the pre-pass: 0)",
    o2.byUnlit[1] < o2.byUnlit[0] * 0.95, JSON.stringify(o2.byUnlit));
  check("PXO4 an unlit surface (MeshBasic: pictures, text, screens) is never occluded, even standing in the crease", Math.abs(o2.unlit[1] - o2.unlit[0]) <= 1 && o2.unlit[0] > 20, JSON.stringify(o2));

  // PXO10, PXO11: grain (R-TEST-render-stack, 12-09). A rect of floor in the box's penumbra: what AO makes of it (AO frame ÷ plain,
  // linear) must be smooth: its 5 × 5 high pass, RMS, over its mean. PXO11: a chrome ball on the floor keeps its reflection (Godot)
  const o10 = await js(`const p = globalThis.__pp, a = globalThis.__ao, T = p.THREE;
    const lin = (v) => ((v / 255 + 0.055) / 1.055) ** 2.4, L = (px, i) => 0.2126 * lin(px[i]) + 0.7152 * lin(px[i + 1]) + 0.0722 * lin(px[i + 2]);
    // high pass of f over the rect (5 × 5 box), RMS over the rect's mean of f
    p.hpr = (f, x0, y0, x1, y1) => { let s2 = 0, sm = 0, n = 0; for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) { let b = 0; for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) b += f(x + dx, y + dy); const v = f(x, y); s2 += (v - b / 25) ** 2; sm += v; n++; } return Math.sqrt(s2 / n) / (sm / n); };
    a.lights({ amb: true }); const [m0, m1] = await a.pair({});
    const [xa, ya] = a.at(-1.6, 0, 1.3), [xb, yb] = a.at(0, 0, 0.6), x0 = Math.ceil(Math.min(xa, xb)) + 2, x1 = Math.floor(Math.max(xa, xb)) - 2, y0 = Math.ceil(Math.min(ya, yb)) + 2, y1 = Math.floor(Math.max(ya, yb)) - 2;
    const ratio = (x, y) => { const i = (y * p.W + x) * 4; return L(m1, i) / Math.max(L(m0, i), 1e-4); };
    const out = { rect: [x0, y0, x1, y1], grain: +p.hpr(ratio, x0, y0, x1, y1).toFixed(4), occl: +(1 - ratio((x0 + x1) >> 1, (y0 + y1) >> 1)).toFixed(3) };
    // the same view slid ten pixels across the screen (the gather's whole tile), strongly shaded: its shade slides with it. 3 × 3 means, under the dither
    const strong = { ssaoIntensity: 4, ssaoPower: 4 }, still = await a.pair(strong), shade = ([u, v], x, y) => { let t = 0; for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) { const i = ((y + dy) * p.W + x + dx) * 4; t += L(v, i) / Math.max(L(u, i), 1e-4) / 9; } return t; };
    a.cam.setViewOffset(p.W, p.H, 10, 0, p.W, p.H); const slid = await a.pair(strong); a.cam.clearViewOffset(); let e2 = 0, m = 0, n = 0; for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) { const v = shade(still, x, y); e2 += (shade(slid, x - 10, y) - v) ** 2; m += v; n++; } out.slides = +(Math.sqrt(e2 / n) / (m / n)).toFixed(4);
    // a chrome ball on the floor, lit by the environment and the ambient
    const ball = new T.Mesh(new T.SphereGeometry(0.35, 48, 24), new T.MeshStandardNodeMaterial({ color: 0xffffff, metalness: 1, roughness: 0.05 }));
    ball.position.set(1.0, 0.35, 0.9); a.S.add(ball); a.lights({ amb: true, env: true });
    const [c0, c1] = await a.pair({ ssaoIntensity: 4 });
    const q = a.cam.position.clone().sub(ball.position).add(new T.Vector3(0, -2.4, 0)).normalize().multiplyScalar(0.35).add(ball.position);   // its face toward the camera, tipped down toward the floor
    const [bx, by] = a.at(q.x, q.y, q.z); out.chrome = [+p.lum(c0, bx, by, 0, 2).toFixed(1), +p.lum(c1, bx, by, 0, 2).toFixed(1)];
    a.S.remove(ball); ball.geometry.dispose(); ball.material.dispose();
    await a.off(); return out;`);
  console.log(`  · ${JSON.stringify(o10)}`);
  check("PXO10 AO has no grain: the floor in the box's penumbra, AO ÷ plain, has a 5 × 5 high pass under 0.9% of its mean (green 12-23: 0.75%; three's DenoiseNode: 1.1%), it is occluded there, and the shade goes with the room when the view slides, within 0.5% (0.19%; with a random start for each texel, 1.2%: blotches that stay on the screen)",
    o10.grain < 0.009 && o10.occl > 0.03 && o10.slides < 0.005, JSON.stringify(o10));
  check("PXO11 a chrome ball (metalness 1, roughness 0.05) keeps its reflection under AO (intensity 4), as Godot's (reflective_f): its lower face within 2% of the plain frame's (green 12-09: 136 → 136; three's Lagarde occlusion: 136 → 71)",
    o10.chrome[0] > 20 && Math.abs(o10.chrome[1] - o10.chrome[0]) <= 0.02 * o10.chrome[0], JSON.stringify(o10.chrome));

  // PXO8: a still is a second draw inside one animation frame (capture.js): the AO must be drawn from the pose it draws, not
  // the loop's last (as the scene pass and glow, PXA9). Ambient only; the box moves away within one task: where it stood,
  // the floor's crease is gone in that same draw
  const o8 = await js(`const p = globalThis.__pp, a = globalThis.__ao, g = globalThis;
    a.lights({ amb: true });
    g.__want.ssao = { ssaoEnabled: true }; await p.settle(a.aoF);
    const [cx, cy] = a.at(-0.8, 0.05, 0.6), L = (px) => +p.lum(px, cx, cy, 0, 3).toFixed(1);
    g.__want.ssao = null; const open0 = await p.settle(() => { a.box.position.x = -3.5; return a.plainF(); }); a.box.position.x = -0.8;
    g.__want.ssao = { ssaoEnabled: true }; await p.settle(a.aoF);
    await new Promise((r) => requestAnimationFrame(r));
    const before = await a.aoF(); a.box.position.x = -3.5; const moved = await a.aoF(); a.box.position.x = -0.8;   // one task
    await a.off(); return { crease: L(before), moved: L(moved), open: L(open0) };`);
  console.log(`  · ${JSON.stringify(o8)}`);
  check("PXO8 a second draw in one animation frame (a still) draws the AO of the pose it draws: the box moved away within the frame leaves no crease where it stood",
    o8.crease < o8.open - 20 && Math.abs(o8.moved - o8.open) <= 3, JSON.stringify(o8));

  // PXO5: the viewer's share. 0% (or post effects off) builds nothing; an intensity edit moves a uniform, it builds nothing;
  // PXO6: AO gone, every render-target texture it made is destroyed
  const o5 = await js(`const p = globalThis.__pp, a = globalThis.__ao, post = await import('/lib/render/post.js'), g = globalThis, be = p.renderer.backend;
    const { settings } = await import('/lib/settings.js');
    a.lights({ amb: true, sun: true });
    const made = new Map(), c0 = be.createTexture.bind(be), d0 = be.destroyTexture.bind(be);
    be.createTexture = (t, o) => { if (t.isRenderTargetTexture || t.isDepthTexture) made.set(t, t.name || (t.isDepthTexture ? 'depth' : 'colour')); return c0(t, o); };
    be.destroyTexture = (t, ...x) => { made.delete(t); return d0(t, ...x); };
    let r;
    try {
      g.__want.ssao = { ssaoEnabled: true }; await p.settle(a.aoF); const b0 = post.postDebug().builds, ofAo = made.size;
      g.__want.ssao = { ssaoEnabled: true, ssaoIntensity: 6 }; await a.aoF(); const b1 = post.postDebug().builds, u = post.postDebug()._pipe?.ao?.u?.intensity?.value;
      const viewer = (id, v) => { try { settings.set(id, v); } catch { /* before AO: no row */ } };
      viewer('post.ao', 50); await a.aoF(); const half = post.postDebug()._pipe?.ao?.u?.intensity?.value;
      viewer('post.ao', 0); await a.aoF(); const zero = (({ _pipe, ...d }) => ({ passes: d.passes, built: d.built, why: d.why }))(post.postDebug());
      viewer('post.ao', 100); settings.set('post.enabled', false); await a.aoF(); const offAll = post.postDebug().passes; settings.set('post.enabled', null);
      g.__want.ssao = null; await a.aoF();
      r = { b0, b1, u, half, zero, offAll, ofAo, left: [...made.values()] };
    } finally { be.createTexture = c0; be.destroyTexture = d0; }
    return r;`);
  console.log(`  · ${JSON.stringify(o5)}`);
  check("PXO5 an intensity edit reaches the GPU as a uniform and builds nothing; the viewer's 50% halves it", o5.b1 === o5.b0 && o5.u === 6 && o5.half === 3, JSON.stringify(o5));
  check("PXO5 …the viewer's 0%, or post effects off, draws no AO at all (no pipeline here: nothing else is asked)", o5.zero.passes === "" && o5.zero.built === false && /0%/.test(o5.zero.why) && o5.offAll === "", JSON.stringify(o5));
  check("PXO6 with AO gone, every render-target texture it made (pre-pass normals and depth, GTAO, its output) is destroyed", o5.ofAo >= 4 && o5.left.length === 0, JSON.stringify(o5));

  // PXO7: turning AO (and glow) on and off again builds nothing new. three keys each material's build by the scene's context
  // id; the render lab gave each pipeline a context of its own, so every change made a new build of every material and kept
  // the old (V8 out of memory on the loft's third change, 11-28). The builds after the second round equal the first's
  // Which context the scene's lit draws are built in is read at each draw (the renderer's per-object hook): with AO, one id
  // for the page, whatever pipeline is built round it
  const o7 = await js(`const p = globalThis.__pp, a = globalThis.__ao, g = globalThis, r = p.renderer, nb = r._nodes?.nodeBuilderCache;
    a.lights({ amb: true, sun: true, env: true });
    const ids = new Set(), prev = r.getRenderObjectFunction();
    r.setRenderObjectFunction(function (object, scene, camera, ...rest) {
      if (scene === a.S && camera === a.cam && r.lighting?.enabled !== false && g.__want.ssao) ids.add(r.contextNode.id);
      return prev ? prev.call(r, object, scene, camera, ...rest) : r.renderObject(object, scene, camera, ...rest); });
    const round = async () => { g.__want.ssao = { ssaoEnabled: true }; g.__setB(0); await p.settle(a.aoF); g.__setB(1.5); await p.settle(a.aoF);
      g.__want.ssao = null; await p.settle(a.aoF); g.__setB(0); await p.settle(a.aoF); return nb?.size ?? -1; };
    let sizes;
    try { sizes = [await round(), await round(), await round()]; } finally { r.setRenderObjectFunction(prev); }
    a.envRT.dispose(); a.fillM.dispose(); return { sizes, ids: [...ids] };`);
  console.log(`  · ${JSON.stringify(o7)}`);
  check("PXO7 AO and glow on and off, three rounds (six pipelines with AO): the scene's lit draws under AO are built in ONE context for the page, not one per pipeline", o7.ids.length === 1, JSON.stringify(o7));
  check("PXO7 …and no new material builds after the first round (three's node builder cache holds still)", o7.sizes[0] > 0 && o7.sizes[1] === o7.sizes[0] && o7.sizes[2] === o7.sizes[0], JSON.stringify(o7));

  // SCREEN-SPACE INDIRECT LIGHT (Godot's ssil_*, render/ssil.js). A grey floor (albedo 0.5) in front of a tall unlit wall of
  // radiance L = 1 (the only light: what is on screen is the wall), seen from behind and above. A floor point near the wall's
  // foot sees it fill half its hemisphere, so one bounce gives it irradiance π L / 2 and radiance albedo × L / 2 = 0.25: the
  // plain path draws that exactly with an ambient light of π × 0.5 × L... and no wall (three's indirect diffuse is
  // irradiance × albedo / π). An unlit panel on the floor must get none.
  const ilSetup = await js(`const p = globalThis.__pp, post = await import('/lib/render/post.js'), T = p.THREE, r = p.renderer, g = globalThis;
    const { settings } = await import('/lib/settings.js'); try { settings.set('post.ssil', 100); } catch { /* before SSIL: no row */ }
    const S = new T.Scene(); S.background = new T.Color(0, 0, 0);
    const cam = new T.PerspectiveCamera(50, p.W / p.H, 0.1, 100); cam.position.set(0, 1.6, 3.5); cam.lookAt(0, 0.6, -0.5); cam.updateMatrixWorld(true);
    const floor = new T.Mesh(new T.PlaneGeometry(30, 30).rotateX(-Math.PI / 2), new T.MeshStandardNodeMaterial({ color: new T.Color().setRGB(0.5, 0.5, 0.5, T.LinearSRGBColorSpace), roughness: 1, metalness: 0 }));
    S.add(floor);
    const wall = new T.Mesh(new T.PlaneGeometry(30, 12), new T.MeshBasicNodeMaterial({ color: new T.Color().setRGB(1, 1, 1, T.LinearSRGBColorSpace) }));
    wall.position.set(0, 6, -1); S.add(wall);
    const panel = new T.Mesh(new T.PlaneGeometry(0.4, 0.4).rotateX(-Math.PI / 2), new T.MeshBasicNodeMaterial({ color: new T.Color().setRGB(0.05, 0.05, 0.05, T.LinearSRGBColorSpace) }));
    panel.position.set(1.2, 0.01, -0.7); S.add(panel);
    const pane = new T.Mesh(panel.geometry, new T.MeshBasicNodeMaterial({ color: 0xffffff, transparent: true, opacity: 0, depthWrite: false })); pane.position.set(0.6, 0.01, -0.7); S.add(pane);   // a label's clear edge
    const amb = new T.AmbientLight(0xffffff, Math.PI * 0.5);
    // no tone curve for these frames (the sky re-applies the world's ~1 Hz, so each frame sets it): the picture is linear
    // light through the sRGB transfer, so a row can compare radiances
    const tm0 = r.toneMapping, lin = () => { r.toneMapping = T.NoToneMapping; };
    const plainF = () => { p.hold(); lin(); r.setRenderTarget(null); r.render(S, cam); return p.grab(); };
    const ilF = async () => { p.hold(); lin(); const d = post.postPass(r, S, cam); if (d) d(); else r.render(S, cam); return p.grab(); };
    const at = (x, y, z) => { const v = new T.Vector3(x, y, z).project(cam); return [(v.x + 1) / 2 * p.W, (1 - v.y) / 2 * p.H]; };
    await r.compileAsync(S, cam);
    g.__il = { S, cam, wall, panel, amb, plainF, ilF, at, restore: () => { r.toneMapping = tm0; } };
    return { ok: true };`);
  console.log(`  · ${JSON.stringify(ilSetup)}`);
  const il = await js(`const p = globalThis.__pp, a = globalThis.__il, post = await import('/lib/render/post.js'), g = globalThis;
    const L = (px, x, y, z) => +p.lum(px, ...a.at(x, y, z), 0, 2).toFixed(1);
    const toLin = (v) => +(((v / 255 + 0.055) / 1.055) ** 2.4).toFixed(4);   // display luma back to linear (sRGB transfer, no curve)
    const pts = [[-1.2, 0, -0.75], [0, 0, -0.75], [-1.2, 0, 0.5]];
    g.__want.ssil = null; const plain = await p.settle(a.plainF);
    g.__want.ssil = { ssilEnabled: true, ssilRadius: 16 }; const on = await p.settle(a.ilF); const d = post.postDebug();
    // the reference: the same floor under the analytic irradiance π L / 2, no wall
    g.__want.ssil = null; a.S.remove(a.wall); a.S.add(a.amb); const ref = await p.settle(a.plainF); a.S.remove(a.amb); a.S.add(a.wall);
    let darker = 0; for (let i = 0; i < plain.length; i += 4) for (let c = 0; c < 3; c++) if (on[i + c] < plain[i + c] - 1) darker++;
    const out = { passes: d.passes, failed: d.failed, near: pts.slice(0, 2).map((q) => [L(plain, ...q), L(on, ...q), L(ref, ...q)]), far: [L(plain, ...pts[2]), L(on, ...pts[2])],
      panel: [L(plain, 1.2, 0.01, -0.7), L(on, 1.2, 0.01, -0.7)], pane: [L(on, 0.3, 0, -0.7), L(on, 0.6, 0.01, -0.7)], darker };
    out.nearLin = out.near.map((n) => n.map(toLin));
    await a.ilF(); a.restore(); return out;`);
  console.log(`  · ${JSON.stringify(il)}`);
  check("PXI1 bounce light only adds: with SSIL on, no pixel of any channel is darker than the plain frame's, and the floor at the lit wall's foot is lit by it (black plain)",
    il.passes === "ssil" && il.darker === 0 && il.near.every((n: number[]) => n[0] < 3 && n[1] > 20), JSON.stringify(il));
  check("PXI2 one bounce, physically: the floor at the foot of a wall of radiance 1 is as bright as the same floor under the analytic irradiance π/2 (half its hemisphere at 1), within a quarter, in linear light (no curve)",
    il.nearLin.every((n: number[]) => n[2] > 0.1 && Math.abs(n[1] - n[2]) <= 0.25 * n[2]), JSON.stringify({ display: il.near, linear: il.nearLin }));
  check("PXI1 …and falls off away from the wall (1.25 m out, dimmer than at its foot)", il.far[1] < il.near[0][1], JSON.stringify(il));
  check("PXI3 an unlit surface receives no bounce (Godot's SSIL is ambient light): the dark panel on the lit floor stays as it is", Math.abs(il.panel[1] - il.panel[0]) <= 1, JSON.stringify(il.panel));
  check("PXI3 …and what is clear changes nothing: under a clear pane (a name label's edge) the floor keeps its own bounce (red 12-23: a grey box round every name)", il.pane[0] > 20 && Math.abs(il.pane[1] - il.pane[0]) <= 3, JSON.stringify(il.pane));

  // PXI4: a small bright emitter (radiance 30, a 6 cm sphere) over the floor, no wall: its bounce must not sparkle (Godot gathers from
  // the colour's 5th mip; three's SSGI from the full-size colour gave a few rays per pixel a radiance of 30: R-TEST, 12-09)
  const i4 = await js(`const p = globalThis.__pp, a = globalThis.__il, T = p.THREE, g = globalThis;
    const lin = (v) => ((v / 255 + 0.055) / 1.055) ** 2.4, L = (px, i) => 0.2126 * lin(px[i]) + 0.7152 * lin(px[i + 1]) + 0.0722 * lin(px[i + 2]);
    const bulbM = new T.MeshBasicNodeMaterial({ color: new T.Color().setRGB(30, 30, 30, T.LinearSRGBColorSpace) }); bulbM.toneMapped = false;
    const bulb = new T.Mesh(new T.SphereGeometry(0.06, 24, 12), bulbM); bulb.position.set(0, 0.25, 0.4);
    a.S.remove(a.wall); a.S.add(bulb);
    g.__want.ssil = null; const plain = await p.settle(a.plainF);
    g.__want.ssil = { ssilEnabled: true, ssilRadius: 2 }; const on = await p.settle(a.ilF);
    a.S.remove(bulb); a.S.add(a.wall); bulb.geometry.dispose(); bulbM.dispose(); g.__want.ssil = null; await a.ilF(); a.restore();
    const [cx, cy] = a.at(0, 0, 0.4), [ex, ey] = a.at(0.6, 0, 0.4), r = Math.max(4, Math.round(Math.abs(ex - cx)));
    const x0 = Math.max(2, Math.round(cx - r)), x1 = Math.min(p.W - 2, Math.round(cx + r)), y0 = Math.max(2, Math.round(cy + 3)), y1 = Math.min(p.H - 2, Math.round(cy + r / 2));
    const added = (x, y) => { const i = (y * p.W + x) * 4; return Math.max(0, L(on, i) - L(plain, i)); };
    let sum = 0, n = 0; for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) { sum += added(x, y); n++; }
    return { rect: [x0, y0, x1, y1], mean: +(sum / n).toFixed(5), grain: +p.hpr(added, x0, y0, x1, y1).toFixed(3) };`);
  console.log(`  · ${JSON.stringify(i4)}`);
  check("PXI4 a small bright emitter's bounce does not sparkle: the light SSIL adds to the floor below it has a 5 × 5 high pass under a quarter of its mean (green 12-09: 0.18; from the full-size colour: 0.32; as before, mip 0, full size, one denoise: 2.3), and it is there",
    i4.mean > 0.002 && i4.grain < 0.25, JSON.stringify(i4));

  // PXR: screen-space reflections (render/ssr.js). A red board stands on a floor under a green sky that only reflects (an environment node
  // of one colour): where the floor sees the board, its reflection is the board in the green's place, never on top of it
  const sr = await js(`const p = globalThis.__pp, T = p.THREE, g = globalThis, r = p.renderer, post = await import('/lib/render/post.js'), { vec3 } = await import('three/tsl'), { settings } = await import('/lib/settings.js');
    const S = new T.Scene(); S.background = new T.Color(0x000000); S.environmentNode = vec3(0, 0.4, 0); const cam = new T.PerspectiveCamera(50, p.W / p.H, 0.1, 100); cam.position.set(0, 1.2, 3); cam.lookAt(0, 0.4, 0); cam.updateMatrixWorld(true);
    const M = { chrome: { metalness: 1, roughness: 0.02 }, wood: { metalness: 0, roughness: 0.05, color: 0x000000 }, matte: { metalness: 1, roughness: 0.9, roughnessMap: Object.assign(new T.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1), { needsUpdate: true }) } };   // a map: the pre-pass can't tell, so the material itself must say it is rough
    const floor = new T.Mesh(new T.PlaneGeometry(6, 6).rotateX(-Math.PI / 2)); S.add(floor); const board = new T.Mesh(new T.BoxGeometry(1.2, 1, 0.1), new T.MeshBasicNodeMaterial({ color: new T.Color().setRGB(0.4, 0, 0, T.LinearSRGBColorSpace) })); board.position.set(0, 0.5, -0.5); S.add(board);
    settings.set('post.ssr', 'full'); const tm0 = r.toneMapping, out = {};
    const frame = async () => { p.hold(); r.toneMapping = T.NoToneMapping; const d = post.postPass(r, S, cam); if (d) d(); else r.render(S, cam); return p.grab(); };
    const at = (px, x, y, z) => { const v = new T.Vector3(x, y, z).project(cam), i = (Math.floor((1 - v.y) / 2 * p.H) * p.W + Math.floor((v.x + 1) / 2 * p.W)) * 4; return [...px.slice(i, i + 3)]; };
    for (const k in M) { floor.material = new T.MeshStandardNodeMaterial({ color: 0xffffff, ...M[k] }); await r.compileAsync(S, cam); g.__want.ssr = null; const off = await p.settle(frame); g.__want.ssr = { ssrEnabled: true }; const on = await p.settle(frame), d = post.postDebug();
      out[k] = { passes: d.passes, failed: d.failed, under: [at(off, 0, 0, 0), at(on, 0, 0, 0)], aside: [at(off, 1.4, 0, 0), at(on, 1.4, 0, 0)], board: at(on, 0, 0.5, -0.4) }; }
    g.__want.ssr = null; settings.set('post.ssr', null); await frame(); r.toneMapping = tm0; return out;`);
  console.log(`  · ${JSON.stringify(sr)}`);
  check("PXR1 a chrome floor shows the board standing on it, as bright as the board, in place of the sky's reflection (not added to it); beside the board the sky's stays as it was",
    sr.chrome.passes === "ssr" && !sr.chrome.failed && sr.chrome.under[0][1] > 100 && sr.chrome.under[1][1] < 25 && Math.abs(sr.chrome.under[1][0] - sr.chrome.board[0]) < 25 && sr.chrome.board[0] > 100 && sr.chrome.aside.every((c: number[]) => c[1] > 100 && c[0] < 10), JSON.stringify(sr.chrome));
  check("PXR2 a glossy floor that is no metal reflects it too, faintly, as it does the sky (three's own pass gives it nothing)", sr.wood.under[1][0] > sr.wood.under[0][0] + 15 && sr.wood.under[1][1] < sr.wood.under[0][1] - 10 && sr.wood.under[1][0] < sr.chrome.under[1][0] - 40, JSON.stringify(sr.wood));
  check("PXR3 a rough floor is as it was", sr.matte.under[0][1] > 50 && sr.matte.under.every((c: number[], i: number, a: number[][]) => c.every((v, k) => Math.abs(v - a[0][k]) <= 2)), JSON.stringify(sr.matte));

  // PXJ: the world's colour adjustments (render/adjust.js) are Godot's maths on the finished picture, the same through the plain output pass and the pipeline's
  const aj = await js(`const p = globalThis.__pp, g = globalThis, lin = (v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4), enc = (v) => (v <= 0.0031308 ? v * 12.92 : 1.055 * v ** (1 / 2.4) - 0.055), out = {};
    const { settings } = await import('/lib/settings.js'); settings.set('render.debanding', false);
    const godot = (rgb, b, c, s) => { const x = rgb.map((v) => 0.5 + (enc(lin(v / 255) * b) - 0.5) * c), m = (x[0] + x[1] + x[2]) / 3; return x.map((v) => Math.min(1, Math.max(0, m + (v - m) * s)) * 255); };
    const plainF = async () => { p.hold(); p.renderer.setRenderTarget(null); p.renderer.render(p.S, p.cam); return p.grab(); }, A = [1.2, 1.15, 0.4], on = { adjustmentEnabled: true, adjustmentBrightness: A[0], adjustmentContrast: A[1], adjustmentSaturation: A[2] };
    for (const [k, f, bloom] of [['plain', plainF, 0], ['pipeline', p.postFrame, 0.0001]]) { g.__setB(bloom); g.__want.adjust = null; const was = await p.settle(f); g.__want.adjust = { ...on, adjustmentEnabled: false }; const off = await p.settle(f); g.__want.adjust = on; const now = await p.settle(f); let worst = 0, moved = 0;
      for (let i = 0; i < was.length; i += 4) { const w = godot([...was.slice(i, i + 3)], ...A); for (let c = 0; c < 3; c++) { worst = Math.max(worst, Math.abs(w[c] - now[i + c])); moved = Math.max(moved, Math.abs(was[i + c] - now[i + c])); } } out[k] = { worst: +worst.toFixed(2), moved, off: p.diff(was, off).max }; }
    settings.set('post.enabled', false); g.__setB(0); const was = (g.__want.adjust = null, await p.settle(plainF)); g.__want.adjust = on; out.viewerOff = p.diff(was, await p.settle(plainF)).max; settings.set('post.enabled', null); settings.set('render.debanding', null); g.__want.adjust = null; await plainF(); return out;`);
  console.log(`  · ${JSON.stringify(aj)}`);
  check("PXJ1 brightness, contrast and saturation are Godot's, to an 8-bit step or two, through the plain output pass and the pipeline's alike", ["plain", "pipeline"].every((k) => aj[k].moved > 20 && aj[k].worst <= 3), JSON.stringify(aj));
  check("PXJ2 with adjustmentEnabled false the picture is the same to the bit, and a viewer whose post effects are off sees it without them", aj.plain.off === 0 && aj.pipeline.off === 0 && aj.viewerOff === 0, JSON.stringify(aj));

  const real = errors.filter((e) => !/popErrorScope|sky finish/.test(e));
  check("PX5 no page errors", real.length === 0, JSON.stringify(real.slice(0, 4)));
} catch (e) { check("the run threw", false, String((e as any)?.stack ?? e)); }
console.log(`[post-pixels-check] ${tally.passed} passed, ${tally.failed} failed${tally.note()}`);
await bench.cleanup(tally.failed ? 1 : 0);
process.exit(tally.failed ? 1 : 0);
