// bun test/client/foliage-probe.mjs — Video › foliage (client/lib/vegetation/foliage.js) through the REAL prepareObject.
// A synthetic canopy: six stacked leaf planes whose texture has solid leaflets, 50% rims and see-through gaps
// (transparent + map + opacity 1 → qualifies), and a glass pane (transparent, no map, opacity 0.4 → must not).
//   qualify   — the leaf meshes register, the glass does not
//   control   — soft, the same number of frames, soft again (no fast): byte-identical, so time alone moves nothing
//   restore   — soft → fast → soft renders byte-identical to the first soft render (each shot on a fixed-light stage)
//   look      — fast differs from soft on a small share of the canopy's pixels (solid interiors are the same colour)
//   fill      — EW.overdraw: fast shades far fewer canopy fragments than soft
//   raycast   — a ray through the canopy hits leaf planes and never the core twin (which answers no raycasts); how many
//               planes, or each once, isn't counted
//   clones    — a prototype gets no core; a clone placed before or after the switch gets one, and soft hides it
//   warm      — a core behind the viewer is compiled with culling off
//   auto      — resolves to soft on the desktop
// Usage: bun test/client/foliage-probe.mjs   (run under a memory guard: headless Chromium renders on the CPU)
import { launchBrowser, ownedWorld, checker, drawn } from '../harness/probe-harness.mjs';
import { GPU_GONE_EXPR, beyondGpuNoise } from '../harness/gpu-noise.ts';

const { check, na, done } = checker();
let pageMs = null;   // the page's own time, on the last line: the only one a passing suite shows in the gate log (its limit is 200 s)
const world = await ownedWorld({});
// Windows: windows-latest gives a page no WebGL 2, so the client boots on WebGPU there (#447 moves this into launchBrowser)
const { browser, page } = await launchBrowser({ args: process.platform === 'win32' ? ['--enable-unsafe-webgpu'] : [] });

try {
  const pg = await page();
  const errs = [];
  pg.on('pageerror', (e) => errs.push(String(e)));
  await pg.goto(`${world.origin}/?world=staging&name=folprobe&key=${world.key}`, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await pg.waitForFunction(() => globalThis.__ewEngineUp && globalThis.EW?.overdraw, null, { timeout: 60000 });
  await drawn(pg, 120);   // the boot's first frames
  // windows-latest's headless Chrome takes the WebGPU device away soon after boot (gpu-noise.ts, clone-discard-check.ts):
  // nothing renders into a target, and three's readRenderTargetPixelsAsync throws "reading 'format'" on its
  // never-allocated texture (CI run 47742616486; a GPU host gives the same throw after CDP Browser.crashGpuProcess).
  // There, and only there (win32, WebGPU, dead before the probe's own code), the pixel rows (control, restore, look, fill) are
  // n/a with an OPTIONAL line and every other row still counts; a device dead on any other host, or one that dies
  // during the probe, is red
  const pre = await pg.evaluate(`${GPU_GONE_EXPR}.then(async (gone) => ({ gone, webgpu: !(await import('/lib/core.js')).renderer?.backend?.isWebGLBackend }))`);
  const pixels = !(pre.gone && pre.webgpu && process.platform === 'win32');
  const r = await Promise.race([pg.evaluate(async (pixels) => {
    const T0 = performance.now();
    const { THREE, scene, renderer } = await import('./lib/core.js');
    const { prepareObject } = await import('./lib/render/materials.js');
    const F = await import('./lib/vegetation/foliage.js');
    const { renderAside } = await import('./lib/render/render.js');
    // leaf texture: vertical leaflets — solid (255), a 1-texel 50% rim, see-through gaps (0)
    const N = 64, px = new Uint8Array(N * N * 4);
    for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
      const k = x % 8, a = k < 4 ? 255 : k === 4 || k === 7 ? 128 : 0, i = (y * N + x) * 4;
      px[i] = 70 + (x * 2) % 60; px[i + 1] = 120 + (y * 3) % 80; px[i + 2] = 40; px[i + 3] = a;
    }
    const tex = new THREE.DataTexture(px, N, N, THREE.RGBAFormat); tex.colorSpace = THREE.SRGBColorSpace;
    tex.magFilter = THREE.NearestFilter; tex.minFilter = THREE.LinearFilter; tex.needsUpdate = true;
    const root = new THREE.Group(); root.userData.odTag = 'canopy'; root.position.set(0, 50, -200);
    const leaves = [];
    for (let i = 0; i < 6; i++) {
      const m = new THREE.MeshStandardNodeMaterial({ map: tex, transparent: true, side: THREE.DoubleSide, roughness: 0.8 });
      const p = new THREE.Mesh(new THREE.PlaneGeometry(4, 4), m);
      p.position.set((i % 3) * 0.37 - 0.37, ((i / 3) | 0) * 0.3 - 0.15, -i * 0.5); p.rotation.z = i * 0.21;
      root.add(p); leaves.push(p);
    }
    const glass = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), new THREE.MeshStandardNodeMaterial({ color: 0x88aacc, transparent: true, opacity: 0.4 }));
    glass.position.set(2.5, 0, 0.5); root.add(glass);
    scene.add(root); root.updateMatrixWorld(true);
    const glassFunc0 = glass.material.depthFunc;
    F.setFoliageMode('soft');
    prepareObject(root, { kind: 'model' });
    const reg = F.foliageDebug();
    const cam = new THREE.PerspectiveCamera(50, 16 / 9, 0.1, 1000);
    cam.position.set(0.3, 50, -193); cam.lookAt(0.3, 50, -200); cam.updateMatrixWorld(true);
    const W = 320, H = 180;
    const rt = new THREE.RenderTarget(W, H, { type: THREE.UnsignedByteType });
    // each shot renders the canopy alone, on a stage with fixed lights: no sky, environment, fog or sun of the live world,
    // which go on changing while the probe waits for the cores. macOS CI read 63980 bytes different (the canopy's whole
    // area) with every mesh drawn on the first try, twice (runs 47742616486, 47768021477); the control row below tells
    // such drift apart from a real restore bug. The world scene keeps root between shots (overdraw, raycasts, warms).
    const stage = new THREE.Scene(), key = new THREE.DirectionalLight(0xffffff, 2);
    key.position.set(1, 2, 3); stage.add(new THREE.AmbientLight(0xffffff, 0.5), key, key.target);
    let frames = 0; const tick = () => { frames++; if (ticking) requestAnimationFrame(tick); }; let ticking = true; requestAnimationFrame(tick);
    // a shot is read only from a render that drew every visible canopy mesh in view. compileAsync resolving doesn't mean
    // each pipeline is ready: on WebGL with a real GPU (KHR_parallel_shader_compile: macOS's Metal) three skips a draw
    // whose program is still linking (Renderer._renderObjectDirect: pipelines.isReady), so a shot could miss leaves
    // (water-cross WP7 saw exactly that on a Windows host forced to WebGL). Each try after the first waits a frame; 20 tries
    // or 10 s at most, so the whole page evaluate stays inside its 120 s (macOS CI run 47762451849: 120 tries a shot
    // pinned the page with no evidence); tries 0 = never complete, `missing` names what never drew, and the shot's rows are red
    const be = renderer.backend, draw0 = be.draw; let drew = null;
    be.draw = function (ro, info) { if (drew) drew.add(ro.object); return draw0.call(this, ro, info); };
    const shot = async () => { stage.add(root); try { return await shotOnStage(); } finally { scene.add(root); } };
    const shotOnStage = async () => {
      await renderer.compileAsync(stage, cam);
      const fr = new THREE.Frustum().setFromProjectionMatrix(new THREE.Matrix4().multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse));
      const want = []; root.traverseVisible((o) => { if (o.isMesh && o.material.visible !== false && fr.intersectsObject(o)) want.push(o); });
      const label = (o) => o.userData.foliageCore ? `core${leaves.indexOf(o.parent)}` : o === glass ? 'glass' : `leaf${leaves.indexOf(o)}`;
      let tries = 0, missing = [];
      const t0 = performance.now();
      for (let t = 1; t <= 20 && performance.now() - t0 < 10000; t++) {
        drew = new Set(); renderAside(stage, cam, rt); missing = want.filter((o) => !drew.has(o)).map(label); drew = null;
        if (!missing.length) { tries = t; break; }
        await new Promise((f) => requestAnimationFrame(f));
      }
      return { tries, want: want.length, missing, ms: Math.round(performance.now() - t0), px: Array.from(await renderer.readRenderTargetPixelsAsync(rt, 0, 0, W, H)) };
    };
    const soft1 = pixels ? await shot() : null; const f1 = frames;
    const odSoft = pixels ? await EW.overdraw({ mode: 'actual', w: W, camera: cam }) : null;
    F.setFoliageMode('fast');
    for (let i = 0; i < 600 && F.foliageDebug().showing < reg.meshes; i++) await new Promise((f) => requestAnimationFrame(f));
    const fastDbg = F.foliageDebug();
    const fast = pixels ? await shot() : null;
    const odFast = pixels ? await EW.overdraw({ mode: 'actual', w: W, camera: cam }) : null;
    const glassUntouched = glass.material.depthFunc === glassFunc0 && !glass.children.length;
    const rc = new THREE.Raycaster(new THREE.Vector3(0.1, 50, -190), new THREE.Vector3(0, 0, -1));
    const hits = rc.intersectObjects(leaves, true).map((h) => h.object.name || 'leaf');
    F.setFoliageMode('soft');
    const gap = frames - f1;
    const soft2 = pixels ? await shot() : null;
    // the control: soft → the same number of frames → soft, with no fast between. Different = drift (the picture moved
    // with time alone), and restore's verdict can't be read from this host; identical = restore's diff is the round trip's
    const f3 = frames; while (frames - f3 < gap) await new Promise((f) => requestAnimationFrame(f));
    const softC = pixels ? await shot() : null;
    ticking = false;
    delete be.draw;   // the backend's own draw (a prototype method) again
    // THE CLONE PATH (review 2, H1): a loaded prototype is prepared without foliage, every placement is a skeletonClone
    // registered on its own — one clone placed before 'fast', one after; both must get a core the mode reaches
    const { clone: skeletonClone } = await import('three/addons/utils/SkeletonUtils.js');
    const pmat = new THREE.MeshStandardNodeMaterial({ map: tex, transparent: true, side: THREE.DoubleSide });
    const proto = new THREE.Group(); proto.add(new THREE.Mesh(new THREE.PlaneGeometry(3, 3), pmat));
    prepareObject(proto, { kind: 'model', foliage: false });
    const protoCores = proto.children[0].children.length;
    const c1 = skeletonClone(proto); F.registerFoliage(c1); c1.position.set(10, 50, -200); scene.add(c1);
    F.setFoliageMode('fast');
    const c2 = skeletonClone(proto); F.registerFoliage(c2); c2.position.set(14, 50, -200); scene.add(c2);
    for (let i = 0; i < 600 && F.foliageDebug().showing < reg.meshes + 2; i++) await new Promise((f) => requestAnimationFrame(f));
    // a clone BEHIND the viewer (its own material): the warm must compile it anyway (review 5: frustum culling made the
    // compile a no-op that still marked the material warm)
    const { camera: mainCam } = await import('./lib/core.js');
    const bmat = new THREE.MeshStandardNodeMaterial({ map: tex, transparent: true, side: THREE.DoubleSide });
    const bproto = new THREE.Group(); bproto.add(new THREE.Mesh(new THREE.PlaneGeometry(3, 3), bmat));
    prepareObject(bproto, { kind: 'model', foliage: false });
    const behind = skeletonClone(bproto);
    { const d = new THREE.Vector3(); mainCam.getWorldDirection(d); behind.position.copy(mainCam.getWorldPosition(new THREE.Vector3())).addScaledVector(d, -30); }
    const culledAtCompile = [];
    const origCA = renderer.compileAsync.bind(renderer);
    renderer.compileAsync = (o, ...rest) => { if (o?.userData?.foliageCore) culledAtCompile.push(o.frustumCulled); return origCA(o, ...rest); };
    F.registerFoliage(behind); scene.add(behind);
    for (let i = 0; i < 360 && culledAtCompile.length === 0; i++) await new Promise((f) => requestAnimationFrame(f));
    renderer.compileAsync = origCA;
    scene.remove(behind);
    const coreOf = (c) => c.children[0].children.find((k) => k.userData.foliageCore);
    const k1 = coreOf(c1), k2 = coreOf(c2);
    const cloneFast = { k1: !!k1, k2: !!k2, shared: k1?.material === k2?.material, vis: !!k1?.material.visible, depth: pmat.depthFunc === THREE.LessDepth };
    const rc2 = new THREE.Raycaster(new THREE.Vector3(10, 50, -190), new THREE.Vector3(0, 0, -1)); c1.updateMatrixWorld(true);
    const cloneHits = rc2.intersectObject(c1, true).map((h) => h.object.name || 'leaf');
    F.setFoliageMode('soft');
    const cloneSoft = { vis: !!k1?.material.visible, depth: pmat.depthFunc };
    scene.remove(c1); scene.remove(c2);
    F.setFoliageMode('auto');
    const autoEff = F.foliageEffective();
    scene.remove(root);
    const gone = !!(globalThis.__gpuLost?.fired || renderer._isDeviceLost);
    return { ms: Math.round(performance.now() - T0), reg, fastDbg, soft1, fast, soft2, softC, gap, odSoft: odSoft?.byTag?.canopy, odFast: odFast?.byTag?.canopy, glassUntouched, hits, autoEff, protoCores, cloneFast, cloneHits, cloneSoft, culledAtCompile, soft0: THREE.LessEqualDepth, gone };
  }, pixels), new Promise((_, rej) => setTimeout(() => rej(new Error('page pinned 200 s')), 200000))]);   // 200 s: the control doubles the fast wait (35-50 s a page here)
  pageMs = r.ms;
  const diff = (a, b) => { let n = 0; for (let i = 0; i < a.length; i += 4) if (Math.abs(a[i] - b[i]) + Math.abs(a[i + 1] - b[i + 1]) + Math.abs(a[i + 2] - b[i + 2]) > 24) n++; return n; };
  console.log(`  registered ${JSON.stringify(r.reg)} | fast ${JSON.stringify(r.fastDbg)} | overdraw canopy soft ${JSON.stringify(r.odSoft)} fast ${JSON.stringify(r.odFast)} | hits ${r.hits.length} | shot tries soft/fast/soft ${[r.soft1, r.fast, r.soft2].map((x) => x ? `${x.tries} (${x.want} meshes)` : 'n/a').join(' / ')} | control gap ${r.gap} frames | page ${r.ms} ms`);
  check('qualify: the 6 leaf planes register, the glass does not', r.reg.meshes === 6 && r.glassUntouched, JSON.stringify(r.reg));
  check('fast: every leaf shows its warmed core', r.fastDbg.showing === 6, JSON.stringify(r.fastDbg));
  const dev = JSON.stringify({ pre, gone: r.gone, platform: process.platform });
  if (pixels) check('device: the GPU stayed up through the probe (a lost one draws nothing: every shot would be empty)', !r.gone, dev);
  else check('device: gone before the probe\'s own code, on win32 WebGPU (the runner\'s loss, the header says why; the pixel rows below are n/a)', pre.gone && pre.webgpu, dev);
  const ROWS = ['control: soft → the same frames → soft, no fast between, is byte-identical (time alone moves nothing, so restore\'s verdict reads the round trip)', 'restore: soft → fast → soft is byte-identical', 'look: fast changes < 1% of the canopy\'s pixels (these planes sort back-to-front, so correct two-pass = blend; 0 measured)', 'fill: fast ≈ one solid layer per covered pixel plus rims (≤ 1.5; soft pays every layer)'];
  if (pixels) {
    const tries = [r.soft1.tries, r.fast.tries, r.soft2.tries], whole = tries.every((t) => t > 0), seen = `tries soft/fast/soft ${tries.join('/')} of ${r.soft1.want}/${r.fast.want}/${r.soft2.want} meshes; never drawn ${JSON.stringify([r.soft1.missing, r.fast.missing, r.soft2.missing])}; ms ${[r.soft1.ms, r.fast.ms, r.soft2.ms].join('/')}`;
    const ctl = r.soft2.px.filter((v, i) => v !== r.softC.px[i]).length;
    check(ROWS[0], r.soft2.tries > 0 && r.softC.tries > 0 && ctl === 0, `${ctl} bytes differ after ${r.gap} frames; tries ${r.soft2.tries}/${r.softC.tries}`);
    const back = r.soft1.px.filter((v, i) => v !== r.soft2.px[i]).length;
    check(ROWS[1], whole && back === 0, `${back} bytes differ; ${seen}`);
    const d = diff(r.soft1.px, r.fast.px), share = d / Math.max(1, (r.odSoft?.covered ?? 1));
    check(ROWS[2], whole && share < 0.01 && (r.odSoft?.covered ?? 0) > 1000, `${d} px differ (${(100 * share).toFixed(1)}% of ${r.odSoft?.covered} covered); ${seen}`);
    check(ROWS[3], r.odFast && r.odSoft && r.odFast.perCovered <= 1.5 && r.odSoft.perCovered > 3, `${r.odSoft?.perCovered} → ${r.odFast?.perCovered} layers/px`);
  } else {
    for (const row of ROWS) na(row, `no live device to draw on: ${JSON.stringify(pre)}`);
    console.log(`OPTIONAL foliage-pixels: control, restore, look and fill not observable on ${process.platform}: the headless WebGPU device was gone before the probe (${JSON.stringify(pre)}); they run where a device stays up (Linux/macOS WebGL 2, a host with a GPU)`);
  }
  check('raycast: the core twin is invisible to rays (no hit is a core)', r.hits.length > 0 && r.hits.every((h) => h !== 'foliage-core'), r.hits.join(','));
  check('clones: the prototype itself gets no core', r.protoCores === 0, String(r.protoCores));
  check('clones: placed before AND after the switch, both have a core, sharing one cutout material, shown in fast', r.cloneFast.k1 && r.cloneFast.k2 && r.cloneFast.shared && r.cloneFast.vis && r.cloneFast.depth, JSON.stringify(r.cloneFast));
  check('clones: a clone\'s core answers no raycast', r.cloneHits.length > 0 && r.cloneHits.every((h) => h !== 'foliage-core'), r.cloneHits.join(','));
  check('clones: soft hides every core and restores the blend', r.cloneSoft.vis === false && r.cloneSoft.depth !== 2 /* THREE.LessDepth */, JSON.stringify(r.cloneSoft));
  check('warm: a core behind the viewer is compiled with culling off (never a no-op marked warm)', r.culledAtCompile.length > 0 && r.culledAtCompile.every((c) => c === false), JSON.stringify(r.culledAtCompile));
  check('auto: soft on the desktop', r.autoEff === 'soft', r.autoEff);
  const noise = await beyondGpuNoise(errs, (x) => pg.evaluate(x));   // GPU noise dropped only once the device is gone (gpu-noise.ts)
  check('no page errors', noise.real.length === 0, JSON.stringify({ gpuGone: noise.gpuGone, dropped: noise.dropped, real: noise.real.slice(0, 2) }));
} catch (e) { check('probe ran to completion', false, String(e).slice(0, 300)); }
finally { await browser.close(); await world.close(); }
done(pageMs === null ? "" : ` · page ${pageMs} ms of its 200 s`);
