// taa-pixels — TAA (client/lib/render/taa.js, render.screenSpaceAA 'taa') and the velocity it reprojects by
// (render/velocity.js), as pixels in headless Chromium on the client's own renderer, through post.js's own pipeline. The
// velocity target is read back and must be each surface's true screen motion: zero at rest for a surface displaced by its
// positionNode or a morph target (three's VelocityNode took last frame's vertex from the raw geometry: the whole
// displacement read as motion, every frame), the bone's motion for a skinned mesh, the transform's for a displaced mesh,
// none for a surface that rides the camera (its positionPreviousNode), and what is behind a transparent surface (it writes
// none). Then the resolve: a bright box moving over a dark floor leaves no trail (Godot's box clip).
//   bun test/client/taa-pixels-check.ts   (its own scratch server, world and Chromium; WebGL 2, as post-pixels)
// Mutations (must go red, by hand): velocity.js's setupPosition patch removed (TV2, TV3, TV5); its `positionPreviousNode`
// branch dropped (TV6); velocityOutput writing transparent surfaces too (TV7); skinning() dropped from the patch (TV4); the
// velocity projected through the jittered matrix (TV1); taa.js's clip gamma × 100 (TG1); its disocclusion dropped (TG2).
import { scratchBench, mkCheck } from "../harness/harness.ts";
import { until } from "../gate/wait.ts";

const WORLD = "taa-pixels";
const bench = await scratchBench("taa-pixels", { worlds: [WORLD] });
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
  await cdp.send("Emulation.setDeviceMetricsOverride", { width: 320, height: 180, deviceScaleFactor: 1, mobile: false });
  await cdp.send("Page.navigate", { url: `${BASE}/?world=${WORLD}&spectate=1&name=tp&webgl=1` });
  await until("the client's render path", () => evalJson("import('/lib/render/render.js').then(() => true, () => false)").catch(() => false), { ms: 60000 });
  await until("the world hydrated", () => js("return (await import('/lib/state.js')).state.hydrated;"), { ms: 30000 });

  const setup = await js(`const { THREE, renderer } = await import('/lib/core.js'), R = await import('/lib/render/render.js'), g = globalThis;
    const TSL = await import('three/tsl'), post = await import('/lib/render/post.js'), { settings } = await import('/lib/settings.js');
    const { cameraPositionPrevious } = await import('/lib/render/velocity.js');
    R.setWorldHold(true); settings.set('render.screenSpaceAA', 'taa');
    renderer.setPixelRatio(1);
    const cv = renderer.domElement, W = cv.width, H = cv.height;
    const S = new THREE.Scene(); S.background = new THREE.Color(0, 0, 0);
    const cam = new THREE.PerspectiveCamera(50, W / H, 0.1, 100); cam.position.set(0, 0, 6); cam.lookAt(0, 0, 0); cam.updateMatrixWorld();
    S.add(new THREE.AmbientLight(0xffffff, 1));
    const mat = (o = {}) => new THREE.MeshStandardNodeMaterial({ color: 0x808080, roughness: 1, ...o });
    const frame = async () => { await new Promise((r) => requestAnimationFrame(r)); post.setGlow(null); post.setAutoExposure(null); post.setSsao(null); post.setSsil(null);
      renderer.toneMappingExposure = 1; cam.updateMatrixWorld(); const d = post.postPass(renderer, S, cam); d(); };
    // the velocity target, read back: [vx, vy, depth now, depth then] per pixel (NDC this frame − last; depth now > 0: an opaque surface drew here)
    const vel = async () => { const b = post.postDebug()._pipe, rt = b.scenePass.renderTarget, tex = b.scenePass.getTexture('velocity'), i = rt.textures.indexOf(tex);
      const raw = await renderer.readRenderTargetPixelsAsync(rt, 0, 0, W, H, i), h = THREE.DataUtils.fromHalfFloat;
      const f = raw instanceof Uint16Array ? Float32Array.from(raw, h) : Float32Array.from(raw);
      return { f, W, H, i }; };
    // over the written pixels inside [x0, x1) × [y0, y1) of the target (target rows; null: all): max |v| and mean v
    const stat = (v, box = null) => { let n = 0, mx = 0, sx = 0, sy = 0; const [x0, y0, x1, y1] = box ?? [0, 0, W, H];
      for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) { const k = (y * W + x) * 4; if (!(v.f[k + 2] > 0)) continue; n++;
        const a = v.f[k], b = v.f[k + 1]; mx = Math.max(mx, Math.hypot(a, b)); sx += a; sy += b; }
      return { n, max: +mx.toFixed(5), mean: n ? [+(sx / n).toFixed(5), +(sy / n).toFixed(5)] : null }; };
    // the NDC a world point moves by, cam fixed, from p0 to p1
    const ndc = (p) => p.clone().project(cam);
    const clear = () => { for (const o of [...S.children]) if (!o.isLight) S.remove(o); };
    const c2 = document.createElement('canvas'); c2.width = W; c2.height = H; const g2 = c2.getContext('2d', { willReadFrequently: true });
    const grab = () => { g2.clearRect(0, 0, W, H); g2.drawImage(cv, 0, 0); return g2.getImageData(0, 0, W, H).data; };
    g.__tp = { THREE, TSL, renderer, S, cam, mat, frame, vel, stat, ndc, clear, grab, post, cameraPositionPrevious, W, H };
    for (let i = 0; i < 3; i++) await frame();
    const d = post.postDebug();
    return { backend: renderer.backend.isWebGLBackend ? 'webgl' : 'webgpu', W, H, passes: d.passes, failed: d.failed,
      samples: d._pipe?.scenePass.renderTarget.samples, velocity: !!d._pipe?.scenePass.getTexture('velocity') };`);
  console.log(`  · ${JSON.stringify(setup)}`);
  check("TP-setup WebGL 2, the pipeline draws TAA (its scene pass single-sampled, with a velocity target)",
    setup.backend === "webgl" && /taa/.test(setup.passes) && !setup.failed && !(setup.samples > 0) && setup.velocity, JSON.stringify(setup));

  // TV1: a still box, a still camera: no velocity anywhere (the jitter is not motion)
  const tv1 = await js(`const p = globalThis.__tp; p.clear(); const m = new p.THREE.Mesh(new p.THREE.BoxGeometry(2, 2, 2), p.mat()); m.rotation.set(0.4, 0.6, 0); p.S.add(m);
    for (let i = 0; i < 4; i++) await p.frame(); return p.stat(await p.vel());`);
  console.log(`  · TV1 ${JSON.stringify(tv1)}`);
  check("TV1 a still box under a still camera: every pixel it draws has zero velocity, though each frame is jittered", tv1.n > 500 && tv1.max < 1e-4, JSON.stringify(tv1));

  // TV2: a plane lifted 0.8 m by its positionNode, at rest (three's own: the 0.8 m read as motion every frame)
  const tv2 = await js(`const p = globalThis.__tp, T = p.TSL; p.clear(); const m = new p.THREE.Mesh(new p.THREE.PlaneGeometry(2.5, 2.5), p.mat());
    m.material.positionNode = T.positionLocal.add(T.vec3(0, 0.8, 0)); p.S.add(m);
    for (let i = 0; i < 4; i++) await p.frame(); return p.stat(await p.vel());`);
  console.log(`  · TV2 ${JSON.stringify(tv2)}`);
  check("TV2 a surface displaced by its positionNode, at rest: zero velocity (last frame's vertex is displaced too)", tv2.n > 500 && tv2.max < 1e-4, JSON.stringify(tv2));

  // TV3: a morph target at weight 1, at rest
  const tv3 = await js(`const p = globalThis.__tp; p.clear(); const geo = new p.THREE.PlaneGeometry(2.5, 2.5, 4, 4);
    const pos = geo.attributes.position, mp = new Float32Array(pos.count * 3); for (let i = 0; i < pos.count; i++) mp[i * 3 + 1] = 0.8;
    geo.morphAttributes.position = [new p.THREE.Float32BufferAttribute(mp, 3)]; geo.morphTargetsRelative = true;
    const m = new p.THREE.Mesh(geo, p.mat()); m.morphTargetInfluences = [1]; p.S.add(m);
    for (let i = 0; i < 4; i++) await p.frame(); return p.stat(await p.vel());`);
  console.log(`  · TV3 ${JSON.stringify(tv3)}`);
  check("TV3 a morph target at weight 1, at rest: zero velocity", tv3.n > 500 && tv3.max < 1e-4, JSON.stringify(tv3));

  // TV4: a skinned slab, its upper half on a bone moved 0.3 m right between two frames; the lower half on the root, still
  const tv4 = await js(`const p = globalThis.__tp, THREE = p.THREE; p.clear();
    const geo = new THREE.BoxGeometry(2, 2.4, 0.2, 1, 8, 1), pos = geo.attributes.position, si = [], sw = [];
    for (let i = 0; i < pos.count; i++) { si.push(pos.getY(i) > 0.01 ? 1 : 0, 0, 0, 0); sw.push(1, 0, 0, 0); }
    geo.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(si, 4)); geo.setAttribute('skinWeight', new THREE.Float32BufferAttribute(sw, 4));
    const root = new THREE.Bone(), top = new THREE.Bone(); root.add(top);
    const m = new THREE.SkinnedMesh(geo, p.mat()); m.add(root); m.bind(new THREE.Skeleton([root, top])); p.S.add(m);
    for (let i = 0; i < 4; i++) await p.frame();
    const a = p.ndc(new THREE.Vector3(0, 0.6, 0.1)), b = p.ndc(new THREE.Vector3(0.3, 0.6, 0.1));
    top.position.x = 0.3; await p.frame(); const v = await p.vel();
    // target rows: the upper half is the target's upper rows on WebGPU, its lower rows on WebGL 2 (read back bottom-up); both halves, whichever
    const h = p.H / 2, s1 = p.stat(v, [0, 0, p.W, h - 8]), s2 = p.stat(v, [0, h + 8, p.W, p.H]);
    const moved = Math.abs(s1.mean?.[0] ?? 0) > Math.abs(s2.mean?.[0] ?? 0) ? s1 : s2, still = moved === s1 ? s2 : s1;
    return { want: +(b.x - a.x).toFixed(5), moved, still };`);
  console.log(`  · TV4 ${JSON.stringify(tv4)}`);
  check("TV4 a skinned mesh moved only by a bone: its moved half's velocity is the bone's screen motion (within 10%), its still half's zero",
    tv4.moved.n > 200 && Math.abs(tv4.moved.mean[0] - tv4.want) < 0.1 * tv4.want && Math.abs(tv4.moved.mean[1]) < 0.1 * tv4.want && tv4.still.n > 200 && tv4.still.max < 0.05 * tv4.want, JSON.stringify(tv4));

  // TV5: the displaced plane, moved 0.3 m right by its transform: the transform's motion, not the displacement's 0.8 m on top
  const tv5 = await js(`const p = globalThis.__tp, T = p.TSL, THREE = p.THREE; p.clear(); const m = new THREE.Mesh(new THREE.PlaneGeometry(2.5, 2.5), p.mat());
    m.material.positionNode = T.positionLocal.add(T.vec3(0, 0.8, 0)); p.S.add(m);
    for (let i = 0; i < 4; i++) await p.frame();
    const want = p.ndc(new THREE.Vector3(0.3, 0.8, 0)).x - p.ndc(new THREE.Vector3(0, 0.8, 0)).x;
    m.position.x = 0.3; await p.frame(); const s = p.stat(await p.vel()); return { want: +want.toFixed(5), ...s };`);
  console.log(`  · TV5 ${JSON.stringify(tv5)}`);
  check("TV5 a displaced surface moved by its transform: velocity is the transform's motion alone (within 10%)",
    tv5.n > 500 && Math.abs(tv5.mean[0] - tv5.want) < 0.1 * tv5.want && Math.abs(tv5.mean[1]) < 0.1 * tv5.want, JSON.stringify(tv5));

  // TV6: the camera steps 0.2 m right. A sphere that rides the camera (as the construct sky) keeps its place on screen;
  // a box in the world beside it moves
  const tv6 = await js(`const p = globalThis.__tp, T = p.TSL, THREE = p.THREE; p.clear();
    const sky = new THREE.Mesh(new THREE.SphereGeometry(1, 24, 12), p.mat()); sky.position.set(-1.4, 0, -6);
    sky.material.positionNode = T.positionLocal.add(T.cameraPosition); sky.material.positionPreviousNode = T.positionLocal.add(p.cameraPositionPrevious);
    const box = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), p.mat()); box.position.set(1.4, 0, 0); p.S.add(sky, box);
    for (let i = 0; i < 4; i++) await p.frame();
    p.cam.position.x += 0.2; await p.frame(); const v = await p.vel();
    const sides = [p.stat(v, [0, 0, p.W / 2, p.H]), p.stat(v, [p.W / 2, 0, p.W, p.H])];
    p.cam.position.x -= 0.2; for (let i = 0; i < 2; i++) await p.frame();
    return { rider: sides[0], world: sides[1] };`);
  console.log(`  · TV6 ${JSON.stringify(tv6)}`);
  check("TV6 the camera steps sideways: a surface riding the camera (its positionPreviousNode) has zero velocity, a box in the world beside it does not",
    tv6.rider.n > 300 && tv6.rider.max < 1e-3 && tv6.world.n > 300 && Math.abs(tv6.world.mean[0]) > 0.02, JSON.stringify(tv6));

  // TV7: an opaque box moving behind a still, half-transparent pane: velocity through the pane is the box's
  const tv7 = await js(`const p = globalThis.__tp, THREE = p.THREE; p.clear();
    const box = new THREE.Mesh(new THREE.BoxGeometry(1.6, 1.6, 0.2), p.mat()); const pane = new THREE.Mesh(new THREE.PlaneGeometry(4, 3), p.mat({ transparent: true, opacity: 0.5, depthWrite: false }));
    pane.position.z = 1; p.S.add(box, pane);
    for (let i = 0; i < 4; i++) await p.frame();
    const want = p.ndc(new THREE.Vector3(0.2, 0, 0.1)).x - p.ndc(new THREE.Vector3(0, 0, 0.1)).x;
    box.position.x = 0.2; await p.frame(); const s = p.stat(await p.vel()); return { want: +want.toFixed(5), ...s };`);
  console.log(`  · TV7 ${JSON.stringify(tv7)}`);
  check("TV7 a transparent pane writes no velocity: through it, the moving box behind keeps its own (within 10%), and nothing else is written",
    tv7.n > 200 && tv7.n < 0.5 * 320 * 180 && Math.abs(tv7.mean[0] - tv7.want) < 0.1 * tv7.want, JSON.stringify(tv7));

  // TV8: TAA keeps last frame's velocity for its disocclusion test: after a draw, its copy is the velocity target, every channel
  const tv8 = await js(`const p = globalThis.__tp, THREE = p.THREE; const b = p.post.postDebug()._pipe;
    const v = await p.vel(), raw = await p.renderer.readRenderTargetPixelsAsync(b.taa.prevVel, 0, 0, p.W, p.H), h = THREE.DataUtils.fromHalfFloat;
    const f = raw instanceof Uint16Array ? Float32Array.from(raw, h) : Float32Array.from(raw);
    let n = 0, bad = 0, first = null; for (let k = 0; k < f.length; k += 4) { if (!(v.f[k + 2] > 0)) continue; n++;
      if ([0, 1, 2, 3].some((c) => Math.abs(f[k + c] - v.f[k + c]) > 1e-3)) { bad++; first ??= [Array.from(v.f.slice(k, k + 4)), Array.from(f.slice(k, k + 4))]; } }
    return { n, bad, first };`);
  console.log(`  · TV8 ${JSON.stringify(tv8)}`);
  check("TV8 TAA keeps last frame's velocity and depths: after a draw its copy matches the velocity target at every written pixel", tv8.n > 200 && tv8.bad === 0, JSON.stringify(tv8));

  // TG1, TG2: a bright box sliding 4 px a frame for 32 frames over a dark floor whose light waves gently (a sine of ~15 px, so
  // every 3 × 3 has some variance: a flat floor is clipped exactly by any box, and a hard-edged texture's edges take the
  // jitter's 16 frames to settle again after their history goes, which is not a trail). The floor alone, drawn first at the
  // same step of the jitter's 16 (48 frames apart), is the reference; both read from the canvas in the task that drew them.
  // __ghost(clip, blend): TAA's clip × clip and its blend for the run; returns the brightening over the reference behind the
  // box (> 2 grey: the jitter's own residue is less) as a share of the box's own light, and over the strip it left last frame
  await js(`const p = globalThis.__tp, THREE = p.THREE, T = p.TSL;
    globalThis.__ghost = async (clip, blend) => { p.clear();
      const fm = new THREE.MeshBasicNodeMaterial(); fm.colorNode = T.vec3(T.sin(T.positionWorld.x.mul(12)).mul(T.sin(T.positionWorld.y.mul(12))).mul(0.05).add(0.07));
      const floor = new THREE.Mesh(new THREE.PlaneGeometry(40, 20), fm); floor.position.z = -0.5; p.S.add(floor);
      for (let i = 0; i < 24; i++) await p.frame();
      const ref = p.grab().slice(), taa = p.post.postDebug()._pipe.taa; taa.u.gammaScale.value = clip; taa.u.blend.value = blend;
      const box = new THREE.Mesh(new THREE.BoxGeometry(0.6, 0.6, 0.2), new THREE.MeshBasicNodeMaterial({ color: 0xffffff })); box.position.x = -2.4; p.S.add(box);
      try {
        for (let i = 0; i < 16; i++) await p.frame();
        const x0 = p.ndc(box.position).x, dx = 4 / (p.W / 2) / ((p.ndc(new THREE.Vector3(-2.3, 0, 0)).x - x0) / 0.1);   // 4 px, in metres at the box
        let px = null; for (let i = 0; i < 32; i++) { box.position.x += dx; await p.frame(); if (i === 31) px = p.grab(); }
        const at = (x) => (x + 1) / 2 * p.W, L = (a, i) => 0.2126 * a[i] + 0.7152 * a[i + 1] + 0.0722 * a[i + 2];
        const half = (p.ndc(new THREE.Vector3(box.position.x + 0.3, 0, 0.1)).x - p.ndc(box.position).x) / 2 * p.W;   // the box's half width in px
        const cx = at(p.ndc(box.position).x), cy = p.H / 2, x1 = Math.round(cx - half - 3), xs = Math.round(at(x0) - half), ys0 = Math.round(cy - half + 2), ys1 = Math.round(cy + half - 2);
        const over = (xa, xb) => { let t = 0; for (let y = ys0; y < ys1; y++) for (let x = Math.max(0, xa); x < xb; x++) { const i = (y * p.W + x) * 4; t += Math.max(0, L(px, i) - L(ref, i) - 2); } return t; };
        let boxE = 0; for (let y = ys0; y < ys1; y++) for (let x = Math.round(cx - half + 2); x < Math.round(cx + half - 2); x++) { const i = (y * p.W + x) * 4; boxE += Math.max(0, L(px, i) - L(ref, i)); }
        const lastN = (x1 - 4) - (x1 - 8);   // the 4 px the box left on the last frame (its trailing edge − 3 px … − 7)
        return { share: +(over(xs, x1) / Math.max(1, boxE)).toFixed(4), last: +(over(x1 - 8, x1 - 4) / Math.max(1, (ys1 - ys0) * lastN)).toFixed(2), box: Math.round(boxE), strip: [xs, x1, ys0, ys1] };
      } finally { taa.u.gammaScale.value = 1; p.clear(); for (let i = 0; i < 2; i++) await p.frame(); taa.u.blend.value = 1 / 16; }
    }; return true;`);
  const g1 = await js("return globalThis.__ghost(1, 1 / 16);");
  console.log(`  · TG1 ${JSON.stringify(g1)}`);
  check("TG1 a bright box moving 4 px a frame leaves no trail: the strip behind it is brightened by under 3% of the box's own light (Godot's box clip and the depth test; green 12-10: 1.8%, the clip off: 36%, the depth test off: 4.3%)",
    g1.box > 1000 && g1.strip[1] - g1.strip[0] > 80 && g1.share < 0.03, JSON.stringify(g1));
  // TG2: the clip off (× 1000) and the blend at 1/500, so the history is all a pixel shows unless it is cut: the 4 px the box
  // left on the last frame show the floor, because last frame the box (nearer) stood there: depth disocclusion
  const g2 = await js("return globalThis.__ghost(1000, 1 / 500);");
  console.log(`  · TG2 ${JSON.stringify(g2)}`);
  check("TG2 with the clip off and history held, the pixels a moving box has just left show the floor, not the box: last frame a nearer surface stood there (mean brightening under 8 grey; green 12-10: 3.6, the depth test off: 157)",
    g2.box > 1000 && g2.last < 8, JSON.stringify(g2));

  const real = errors.filter((e) => !/popErrorScope|sky finish/.test(e));
  check("TP-errors no page errors", real.length === 0, JSON.stringify(real.slice(0, 4)));
} catch (e) { check("the run threw", false, String((e as any)?.stack ?? e)); }
console.log(`[taa-pixels-check] ${tally.passed} passed, ${tally.failed} failed${tally.note()}`);
await bench.cleanup(tally.failed ? 1 : 0);
process.exit(tally.failed ? 1 : 0);
