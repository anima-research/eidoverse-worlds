// gate: lane=browser os=linux
// taa-pixels — TAA (client/lib/render/taa.js, render.screenSpaceAA 'taa') and the velocity it reprojects by
// (render/velocity.js), as pixels in headless Chromium on the client's own renderer, through post.js's own pipeline. The
// velocity target is read back and must carry, in the cases here, the motion each surface has: zero at rest for one displaced by its
// positionNode or a morph target (three's VelocityNode took last frame's vertex from the raw geometry: the whole
// displacement read as motion, every frame), the bone's motion for a skinned mesh, the transform's for a displaced mesh,
// none for a surface that rides the camera (its positionPreviousNode), and what is behind a transparent surface (it writes
// none). A moving transparent sprite takes this frame (the reactive mask); a sun shadow sliding over a still floor does not
// drag; a still is antialiased. Then the resolve: a bright box moving over a dark floor leaves no trail (Godot's box clip).
//   bun test/client/taa-pixels-check.ts   (its own scratch server, world and Chromium; WebGL 2, as post-pixels)
// Mutations (must go red, by hand): velocity.js's setupPosition patch removed (TV2, TV3, TV5); its `positionPreviousNode`
// branch dropped (TV6); velocityOutput writing transparent surfaces too (TV7); skinning() dropped from the patch (TV4); the
// velocity projected through the jittered matrix (TV1); taa.js's clip gamma × 100 (TG1, TC1); its disocclusion dropped (TG2);
// post.js drawStill's accumulation dropped (TS1); the reactive mask ignored (TR1); light-gizmo.js's fog: false dropped (TZ1);
// auto exposure handed a node with no texture (TA1); the scene pass left to three's FRAME pull under TAA (TS2); the reactive
// mask's motion gate dropped (TR2); sun-atlas.js's test of a cascade's own tile dropped (SV1); NDC's y taken into UV unflipped (TG3); the camera gate dropped (TR3); the camera gate binary
// (any change: 1) (TR4); TAA fed the scene colour without the bounce, or auto exposure handed it (TB1); taa.js's own
// cam.updateMatrixWorld() in jitter dropped (TJ1); a row's subject removed (its subject check: TR1 without its sprite);
// helpers.js: layers.js drawnLast always false (TH1), its clear alpha left at 1 or its depth fill dropped (TH2), the bare depth in the fill (TH3).
import { scratchBench, mkCheck } from "../harness/harness.ts";
import { until, tryUntil } from "../gate/wait.ts";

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
// a difference row's subject was on screen in its reference shot (taa-pixels' class rule: no difference passes with its subject missing)
const p_shown = (sp: any) => !!sp && sp.hi > 150 && sp.lo < 60;
// a row that waits on the picture (p.gate): its waits are polled here with wait.ts's until, one frame per poll, then released
async function rowWithWaits(label: string, body: string) {
  let done = false; const row = js(body).finally(() => { done = true; });
  for (;;) {
    const st = await until(`${label}: a wait or the end`, async () => (done ? "done" : (await evalJson("typeof globalThis.__probeStep === 'function'")) ? "wait" : null), { ms: 120000 });
    if (st === "done") break;
    // 20 s: the row's own Runtime.evaluate has CDP_CALL_MS (60 s, unscaled) for all of it, the wait included
    const ok = await tryUntil(`${label}: what it measures on screen`, () => evalJson("globalThis.__probeStep()"), { ms: 20000 });
    await evalJson(`globalThis.__go(${ok ? "true" : "false"})`);   // at the deadline the row goes on, and its subject check says why it fails
  }
  return row;
}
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
    g.__tpEnv = null;   // an environment for post.js (auto exposure, SSIL) while a row sets one
    // the pixel ratio held each frame: under load the governor's pixels rung steps it down between our frames (post-pixels' __want.pr)
    const frame = async () => { await new Promise((r) => requestAnimationFrame(r)); if (renderer.getPixelRatio() !== 1) renderer.setPixelRatio(1); const e = g.__tpEnv; post.setGlow(e); post.setAutoExposure(e); post.setSsao(null); post.setSsil(e);
      renderer.toneMappingExposure = 1; if (!g.__tpNoCamUpdate) cam.updateMatrixWorld(); const d = post.postPass(renderer, S, cam); d(); };   // __tpNoCamUpdate: TJ1, the product updates it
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
    // a row waits here until the picture shows what it measures (under a loaded gate a WebGL link defers frames, syncgate.js, and
    // a fixed count of frames can grab before the programs exist): the bench polls __probeStep (one frame, then the probe) with
    // wait.ts's until, then releases the row (rowWithWaits)
    const gate = (probe) => new Promise((res) => { g.__probeStep = async () => { await frame(); return probe(grab()) ? true : null; }; g.__go = (ok) => { g.__probeStep = null; res(!!ok); }; });
    // a difference row's subject on screen: the luminance's highest and lowest over the square ±r round (cx, cy) of a shot
    const span = (px, cx, cy, r) => { let hi = 0, lo = 255; for (let y = Math.max(0, Math.round(cy - r)); y < Math.min(H, cy + r); y++) for (let x = Math.max(0, Math.round(cx - r)); x < Math.min(W, cx + r); x++) { const i = (y * W + x) * 4, l = 0.2126 * px[i] + 0.7152 * px[i + 1] + 0.0722 * px[i + 2]; hi = Math.max(hi, l); lo = Math.min(lo, l); } return { hi: Math.round(hi), lo: Math.round(lo) }; };
    const shown = (sp) => sp.hi > 150 && sp.lo < 60;   // a white subject against a dark ground
    const at = (pt) => { const v = pt.clone().project(cam); return (Math.round((1 - v.y) / 2 * H) * W + Math.round((v.x + 1) / 2 * W)) * 4; };
    g.__tp = { THREE, TSL, renderer, S, cam, mat, frame, vel, stat, ndc, clear, grab, gate, at, span, shown, post, cameraPositionPrevious, W, H };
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

  // TV9: a skinned body carried by its parent, as an avatar runs: the step once (three's own counted it twice: its vertex comes back
  // from the bones by this frame's inverse and went out by last frame's matrix), and still when the camera keeps up with it
  const tv9 = await js(`const p = globalThis.__tp, THREE = p.THREE; p.clear();
    const geo = new THREE.BoxGeometry(2, 2.4, 0.2), n = geo.attributes.position.count, body = new THREE.Group(), root = new THREE.Bone();
    geo.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(new Array(n * 4).fill(0), 4)); geo.setAttribute('skinWeight', new THREE.Float32BufferAttribute(Array.from({ length: n * 4 }, (_, i) => +(i % 4 === 0)), 4));
    const m = new THREE.SkinnedMesh(geo, p.mat()); m.add(root); m.bind(new THREE.Skeleton([root])); body.add(m); p.S.add(body);
    for (let i = 0; i < 4; i++) await p.frame();
    const a = p.ndc(new THREE.Vector3(0, 0, 0.1)), b = p.ndc(new THREE.Vector3(0.3, 0, 0.1));
    body.position.x = 0.3; await p.frame(); const step = p.stat(await p.vel()); await p.frame(); const rest = p.stat(await p.vel());
    return { want: +(b.x - a.x).toFixed(5), step, rest };`);
  console.log(`  · TV9 ${JSON.stringify(tv9)}`);
  check("TV9 a skinned body moved by its parent (an avatar running): its velocity is the step once, not twice (within 10%), and zero once it stands",
    tv9.step.n > 200 && Math.abs(tv9.step.mean[0] - tv9.want) < 0.1 * tv9.want && tv9.rest.n > 200 && tv9.rest.max < 1e-4, JSON.stringify(tv9));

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
        return { share: +(over(xs, x1) / Math.max(1, boxE)).toFixed(4), last: +(over(x1 - 8, x1 - 4) / Math.max(1, (ys1 - ys0) * lastN)).toFixed(2), box: Math.round(boxE), strip: [xs, x1, ys0, ys1], subject: p.span(px, cx, cy, half + 4) };
      } finally { taa.u.gammaScale.value = 1; p.clear(); for (let i = 0; i < 2; i++) await p.frame(); taa.u.blend.value = 1 / 16; }
    }; return true;`);
  const g1 = await js("return globalThis.__ghost(1, 1 / 16);");
  console.log(`  · TG1 ${JSON.stringify(g1)}`);
  check("TG1 a bright box moving 4 px a frame leaves no trail: the strip behind it is brightened by under 3% of the box's own light (Godot's box clip and the depth test; green 12-10: 1.8%, the clip off: 36%, the depth test off: 4.3%)",
    p_shown(g1.subject) && g1.box > 1000 && g1.strip[1] - g1.strip[0] > 80 && g1.share < 0.03, JSON.stringify(g1));
  // TG2: the clip off (× 1000) and the blend at 1/500, so the history is all a pixel shows unless it is cut: the 4 px the box
  // left on the last frame show the floor, because last frame the box (nearer) stood there: depth disocclusion
  const g2 = await js("return globalThis.__ghost(1000, 1 / 500);");
  console.log(`  · TG2 ${JSON.stringify(g2)}`);
  check("TG2 with the clip off and history held, the pixels a moving box has just left show the floor, not the box: last frame a nearer surface stood there (mean brightening under 8 grey; green 12-10: 3.6, the depth test off: 157)",
    p_shown(g2.subject) && g2.box > 1000 && g2.last < 8, JSON.stringify(g2));

  // TR1: a transparent sprite (a nameplate) writes no velocity, so its old place stayed in the history: doubled text while
  // walking. The reactive mask makes its pixels take this frame: a white disc sprite sliding 4 px a frame over the dark floor
  // looks, inside its core, as a frame with no history draws it (mean difference under 1.5 grey; green 12-10: 0.35, the mask ignored: 3.6)
  const tr1 = await js(`const p = globalThis.__tp, THREE = p.THREE, T = p.TSL; p.clear();
    const fm = new THREE.MeshBasicNodeMaterial(); fm.colorNode = T.vec3(T.sin(T.positionWorld.x.mul(12)).mul(T.sin(T.positionWorld.y.mul(12))).mul(0.05).add(0.07));
    const floor = new THREE.Mesh(new THREE.PlaneGeometry(40, 20), fm); floor.position.z = -0.5; p.S.add(floor);
    const N = 32, px = new Uint8Array(N * N * 4); for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) { const k = (y * N + x) * 4, r = Math.hypot(x - 15.5, y - 15.5); px.set([255, 255, 255, r < 12 ? 255 : r < 15 ? 255 * (15 - r) / 3 : 0], k); }
    const tex = new THREE.DataTexture(px, N, N); tex.needsUpdate = true;
    const sp = new THREE.Sprite(new THREE.SpriteNodeMaterial({ map: tex, transparent: true })); sp.scale.setScalar(0.6); sp.position.set(-1.6, 0, 0); p.S.add(sp);
    const taa = p.post.postDebug()._pipe.taa, L = (a, i) => 0.2126 * a[i] + 0.7152 * a[i + 1] + 0.0722 * a[i + 2];
    for (let i = 0; i < 16; i++) await p.frame();
    const x0 = p.ndc(sp.position).x, dx = 4 / (p.W / 2) / ((p.ndc(new THREE.Vector3(-1.5, 0, 0)).x - x0) / 0.1);
    let a = null; for (let i = 0; i < 24; i++) { sp.position.x += dx; await p.frame(); if (i === 23) a = p.grab().slice(); }
    taa.u.blend.value = 1; let b = null; try { await p.frame(); b = p.grab().slice(); } finally { taa.u.blend.value = 1 / 16; }
    const c = p.ndc(sp.position), cx = (c.x + 1) / 2 * p.W, cy = (1 - c.y) / 2 * p.H, r = 0.3 / (2 * Math.tan(25 * Math.PI / 180) * 6) * p.H;
    let d = 0, n = 0; for (let y = Math.round(cy - r); y < cy + r; y++) for (let x = Math.round(cx - r); x < cx + r; x++) { if (Math.hypot(x - cx, y - cy) > 0.7 * r) continue; const k = (y * p.W + x) * 4; d += Math.abs(L(a, k) - L(b, k)); n++; }
    return { mean: +(d / n).toFixed(2), n, r: +r.toFixed(1), subject: p.span(b, cx, cy, r * 1.3) };`);
  console.log(`  · TR1 ${JSON.stringify(tr1)}`);
  check("TR1 a transparent sprite moving 4 px a frame (a nameplate on a walking body) is drawn as this frame shows it, not doubled: inside its core it differs from a frame with no history by under 1.5 grey (the reactive mask)",
    p_shown(tr1.subject) && tr1.n > 100 && tr1.mean < 1.5, JSON.stringify(tr1));

  // TZ1: a light gizmo is an editor aid, drawn unfogged as Godot's are. Under TAA's scene pass (whose MRT builds every material
  // afresh, so it meets the scene's fog node) it keeps its own colour inside a thick fog that turns a plain sphere beside it black
  const tz1 = await js(`const p = globalThis.__tp, THREE = p.THREE, T = p.TSL, { makeLightGizmo } = await import('/lib/render/light-gizmo.js'); p.clear();
    const g = makeLightGizmo(0x50e8ff), dot = g.userData.dot; dot.onBeforeRender = () => {}; dot.scale.setScalar(0.52); g.position.set(-0.9, 0, 0);   // as big as the sphere beside it: at its own 14 px this small picture blurs it
    const plain = new THREE.Mesh(new THREE.SphereGeometry(0.52, 16, 12), new THREE.MeshBasicNodeMaterial({ color: 0x50e8ff })); plain.position.set(0.9, 0, 0); p.S.add(g, plain);
    const prev = p.S.fogNode; p.S.fogNode = T.fog(T.color(0x000000), T.densityFogFactor(T.float(2)));
    const L = (a, i) => [a[i], a[i + 1], a[i + 2]];
    try { for (let i = 0; i < 8; i++) await p.frame(); const px = p.grab(), at = (o) => { const v = p.ndc(o.position); return (Math.round((1 - v.y) / 2 * p.H) * p.W + Math.round((v.x + 1) / 2 * p.W)) * 4; };
      return { gizmo: L(px, at(g)), plain: L(px, at(plain)), passes: p.post.postDebug().passes };
    } finally { p.S.fogNode = prev; }`);
  console.log(`  · TZ1 ${JSON.stringify(tz1)}`);
  check("TZ1 a light gizmo is drawn unfogged under TAA (an editor aid, as Godot's): inside a fog that turns a plain sphere black, it keeps its own colour",
    /taa/.test(tz1.passes) && tz1.plain.every((c) => c < 20) && tz1.gizmo[1] > 180 && tz1.gizmo[2] > 180, JSON.stringify(tz1));

  // TA1: TAA with auto exposure measures what SMAA's does (it reads TAA's resolved colour, a texture; given a node without one
  // it measured nothing, and its factor was a guess). A bright box, settled: the measured luminance within 10%, the frame within 6 grey
  const ta1 = await js(`const p = globalThis.__tp, THREE = p.THREE, { settings } = await import('/lib/settings.js'); p.clear();
    const box = new THREE.Mesh(new THREE.BoxGeometry(3, 3, 3), new THREE.MeshBasicNodeMaterial({ color: new THREE.Color(4, 4, 4) })); box.rotation.set(0.4, 0.6, 0); p.S.add(box);
    const mean = (px) => { let t = 0; for (let i = 0; i < px.length; i += 4) t += px[i + 1]; return t / (px.length / 4); };
    globalThis.__tpEnv = { autoExposureEnabled: true };
    try {
      const run = async (aa) => { settings.set('render.screenSpaceAA', aa); for (let i = 0; i < 4; i++) await p.frame(); p.post.settleExposure(); await p.frame(); for (let i = 0; i < 20; i++) await p.frame(); const px = p.grab(), e = await p.post.postExposure(p.renderer); return { m: +mean(px).toFixed(1), lum: e ? +e.lum.toFixed(3) : null, view: p.post.postDebug().autoExposure.view, passes: p.post.postDebug().passes }; };
      const smaa = await run('smaa'), taa = await run('taa'); return { smaa, taa };
    } finally { globalThis.__tpEnv = null; settings.set('render.screenSpaceAA', 'taa'); for (let i = 0; i < 3; i++) await p.frame(); }`);
  console.log(`  · TA1 ${JSON.stringify(ta1)}`);
  check("TA1 TAA with auto exposure measures the scene SMAA's does (its luminance within 10%) and draws the same exposed picture (the frame's mean within 6 grey)",
    /ae/.test(ta1.taa.passes) && /taa/.test(ta1.taa.passes) && /ae/.test(ta1.smaa.passes) && ta1.taa.view?.frames > 0 && ta1.smaa.lum > 0 && Math.abs(ta1.taa.lum - ta1.smaa.lum) < 0.1 * ta1.smaa.lum && Math.abs(ta1.taa.m - ta1.smaa.m) < 6, JSON.stringify(ta1));

  // TS2: a still under TAA, SSIL on, draws the scene as it is at the still: a box moved inside one animation frame (capture.js
  // renders from a socket message) is drawn where it went (its 16 draws each draw the scene pass, PXA9's rule)
  const ts2 = await js(`const p = globalThis.__tp, THREE = p.THREE, { renderer } = p; p.clear();
    const box = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshBasicNodeMaterial({ color: 0xffffff })); box.position.x = -1.5; p.S.add(box);
    const { settings } = await import('/lib/settings.js'); globalThis.__tpEnv = { ssilEnabled: true }; settings.set('post.ssil', 100);
    try {
      for (let i = 0; i < 8; i++) await p.frame();
      const passes = p.post.postDebug().passes, draw = () => { p.cam.updateMatrixWorld(); p.post.postPass(renderer, p.S, p.cam)(); };
      box.position.x = 1.5; p.post.drawStill(draw); const px = p.grab();
      const lum = (x3) => { const v = p.ndc(new THREE.Vector3(x3, 0, 0.5)); const k = (Math.round((1 - v.y) / 2 * p.H) * p.W + Math.round((v.x + 1) / 2 * p.W)) * 4; return px[k + 1]; };
      return { passes, at: lum(1.5), was: lum(-1.5) };
    } finally { globalThis.__tpEnv = null; settings.set('post.ssil', null); for (let i = 0; i < 3; i++) await p.frame(); }`);
  console.log(`  · TS2 ${JSON.stringify(ts2)}`);
  check("TS2 a still under TAA, SSIL on, draws the box where it was moved within the frame, not where it stood (its colour; the bounce is not measured here)",
    /ssil/.test(ts2.passes) && /taa/.test(ts2.passes) && ts2.at > 150 && ts2.was < 60, JSON.stringify(ts2));

  // TR2: a transparent sprite at rest converges like the rest of the picture (the reactive mask only while it moves): frame to
  // frame, its pixels change by under 2 grey on average
  const tr2 = await js(`const p = globalThis.__tp, THREE = p.THREE; p.clear();
    const N = 32, px = new Uint8Array(N * N * 4); for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) { const k = (y * N + x) * 4, r = Math.hypot(x - 15.5, y - 15.5); px.set([255, 255, 255, r < 12 ? 255 : r < 15 ? 255 * (15 - r) / 3 : 0], k); }
    const tex = new THREE.DataTexture(px, N, N); tex.needsUpdate = true;
    const sp = new THREE.Sprite(new THREE.SpriteNodeMaterial({ map: tex, transparent: true })); sp.scale.setScalar(0.37); p.S.add(sp);
    for (let i = 0; i < 40; i++) await p.frame();
    const L = (a, i) => 0.2126 * a[i] + 0.7152 * a[i + 1] + 0.0722 * a[i + 2], c = p.ndc(sp.position), cx = (c.x + 1) / 2 * p.W, cy = (1 - c.y) / 2 * p.H, r = 6;
    const shots = []; for (let i = 0; i < 6; i++) { await p.frame(); shots.push(p.grab().slice()); }
    let d = 0, n = 0; for (let s = 1; s < shots.length; s++) for (let y = Math.round(cy - r); y < cy + r; y++) for (let x = Math.round(cx - r); x < cx + r; x++) { const k = (y * p.W + x) * 4; d += Math.abs(L(shots[s], k) - L(shots[s - 1], k)); n++; }
    return { mean: +(d / n).toFixed(3), n, subject: p.span(shots[shots.length - 1], cx, cy, r + 4) };`);
  console.log(`  · TR2 ${JSON.stringify(tr2)}`);
  check("TR2 a transparent sprite at rest converges: frame to frame its pixels change by under 2 grey on average (the reactive mask only while it moves; green 12-10: 1.0, ungated: 7.2)",
    p_shown(tr2.subject) && tr2.n > 100 && tr2.mean < 2, JSON.stringify(tr2));

  // TB1: round 5's headline: SSIL's bounce is inside the colour TAA resolves and auto exposure measures (Godot's order). A wall
  // of radiance 1 (post-pixels PXI1's) over a grey floor, nothing else lit: the floor at its foot is lit only by the bounce
  const tb1 = await rowWithWaits("TB1", `const p = globalThis.__tp, THREE = p.THREE, { settings } = await import('/lib/settings.js'); p.clear();
    const floor = new THREE.Mesh(new THREE.PlaneGeometry(30, 30).rotateX(-Math.PI / 2), new THREE.MeshStandardNodeMaterial({ color: new THREE.Color().setRGB(0.5, 0.5, 0.5, THREE.LinearSRGBColorSpace), roughness: 1, metalness: 0 }));
    const wall = new THREE.Mesh(new THREE.PlaneGeometry(30, 12), new THREE.MeshBasicNodeMaterial({ color: new THREE.Color().setRGB(1, 1, 1, THREE.LinearSRGBColorSpace) })); wall.position.set(0, 6, -1);
    p.S.add(floor, wall); const amb = p.S.children.find((o) => o.isAmbientLight); if (amb) amb.visible = false;
    const cam0 = p.cam.position.clone(), q0 = p.cam.quaternion.clone(); p.cam.position.set(0, 1.6, 3.5); p.cam.lookAt(0, 0.6, -0.5);
    const v = new THREE.Vector3(0, 0, -0.75).project(p.cam), k = (Math.round((1 - v.y) / 2 * p.H) * p.W + Math.round((v.x + 1) / 2 * p.W)) * 4;
    settings.set('post.ssil', 100);
    const run = async (aa, ssil) => { settings.set('render.screenSpaceAA', aa); globalThis.__tpEnv = { autoExposureEnabled: true, autoExposureMinLuma: 0.002, ...(ssil ? { ssilEnabled: true, ssilRadius: 16 } : {}) };   // the least so low that the bounce counts: a pixel under it is held to it
      for (let i = 0; i < 4; i++) await p.frame(); if (ssil) await p.gate((px) => px[k + 1] > 10); p.post.settleExposure(); for (let i = 0; i < 24; i++) await p.frame();
      const px = p.grab(), e = await p.post.postExposure(p.renderer); return { floor: px[k + 1], lum: e ? +e.lum.toFixed(4) : null, passes: p.post.postDebug().passes }; };
    try { return { taaOn: await run('taa', true), taaOff: await run('taa', false), smaaOn: await run('smaa', true) }; }
    finally { globalThis.__tpEnv = null; settings.set('post.ssil', null); settings.set('render.screenSpaceAA', 'taa'); if (amb) amb.visible = true; p.cam.position.copy(cam0); p.cam.quaternion.copy(q0); p.cam.updateMatrixWorld(); for (let i = 0; i < 3; i++) await p.frame(); }`);
  console.log(`  · TB1 ${JSON.stringify(tb1)}`);
  check("TB1 under TAA, SSIL's bounce is in the picture (the floor at a lit wall's foot is lit by it, near SMAA's) and in what auto exposure measures (more than without SSIL)",
    /ssil/.test(tb1.taaOn.passes) && /taa/.test(tb1.taaOn.passes) && tb1.taaOn.floor > tb1.taaOff.floor + 20 && Math.abs(tb1.taaOn.floor - tb1.smaaOn.floor) < 12
      && tb1.taaOn.lum > tb1.taaOff.lum * 1.05, JSON.stringify(tb1));   // green 12-10: floor 49 (SMAA 49, no SSIL 0), lum (by the plain mean it had then) 0.656 vs 0.609; TAA fed the scene colour: floor 0; auto exposure handed it: lum 0.608

  // TG3: vertical motion (TAA turns NDC's y into UV's), on TG2's setup: the clip off (× 1000) and the history held (blend 1/500),
  // so the picture is all reprojected history. A plane of 4.8 px checker squares moves exactly 2 px a frame upward: reprojected
  // right, it matches the same pose converged at rest; with y the wrong way round each frame's history is read 4 px away and,
  // held, the errors pile up frame on frame until the squares wash out
  const tg3 = await rowWithWaits("TG3", `const p = globalThis.__tp, THREE = p.THREE, T = p.TSL; p.clear();
    const m = new THREE.MeshBasicNodeMaterial(); m.colorNode = T.mix(T.color(0x202020), T.color(0xe0e0e0), T.step(0.5, T.fract(T.uv().x.mul(4))).add(T.step(0.5, T.fract(T.uv().y.mul(4)))).mod(2));
    const box = new THREE.Mesh(new THREE.PlaneGeometry(1.2, 1.2), m); box.position.y = -1.2; p.S.add(box);
    const taa = p.post.postDebug()._pipe.taa, L = (a, i) => 0.2126 * a[i] + 0.7152 * a[i + 1] + 0.0722 * a[i + 2];
    const ready = await p.gate((px) => L(px, p.at(box.position)) > 20 || L(px, p.at(box.position.clone().setX(0.2))) > 20);
    p.post.settleExposure();   // TAA reset: the jitter's step no longer depends on how long the wait took
    for (let i = 0; i < 16; i++) await p.frame();
    const dy = 2 * (2 * Math.tan(25 * Math.PI / 180) * 6) / p.H;   // exactly 2 px at the plane (6 m)
    taa.u.gammaScale.value = 1000; taa.u.blend.value = 1 / 500; let a = null, b = null;
    try { for (let i = 0; i < 12; i++) { box.position.y += dy; await p.frame(); if (i === 11) a = p.grab().slice(); }
    } finally { taa.u.gammaScale.value = 1; taa.u.blend.value = 1 / 16; }
    for (let i = 0; i < 40; i++) await p.frame(); b = p.grab().slice();   // the same pose, converged at rest
    const c = p.ndc(box.position), cx = (c.x + 1) / 2 * p.W, cy = (1 - c.y) / 2 * p.H, r = 0.6 / (2 * Math.tan(25 * Math.PI / 180) * 6) * p.H * 0.8;
    let d = 0, n = 0; for (let y = Math.round(cy - r); y < cy + r; y++) for (let x = Math.round(cx - r); x < cx + r; x++) { const k = (y * p.W + x) * 4; d += Math.abs(L(a, k) - L(b, k)); n++; }
    return { mean: +(d / n).toFixed(2), n, ready, subject: p.span(b, cx, cy, r) };`);
  console.log(`  · TG3 ${JSON.stringify(tg3)}`);
  check("TG3 vertical motion is reprojected the right way: with the clip off and the history held, a checkered plane moving 2 px a frame upward matches the same pose converged at rest (mean under 20 grey; green 12-10: 4.2, y the wrong way: 86)",
    p_shown(tg3.subject) && tg3.n > 100 && tg3.mean < 20, JSON.stringify(tg3));

  // TR3: a follow camera: the camera and a sprite move together (the sprite still on screen: a nameplate over a walking body seen
  // from behind) over a textured floor. The sprite carries stripes ~5 px wide, as text has detail the clip box cannot tell from
  // history; with no mask its history, read 4 px away along the background's motion, doubles them. Its core is compared with the
  // same pose converged at rest (the camera gate gives it this frame)
  const tr3 = await rowWithWaits("TR3", `const p = globalThis.__tp, THREE = p.THREE, T = p.TSL; p.clear();
    const fm = new THREE.MeshBasicNodeMaterial(); fm.colorNode = T.mix(T.color(0x101010), T.color(0x606060), T.step(0.5, T.fract(T.positionWorld.x.mul(2.5))).add(T.step(0.5, T.fract(T.positionWorld.y.mul(2.5)))).mod(2));
    const floor = new THREE.Mesh(new THREE.PlaneGeometry(60, 20), fm); floor.position.z = -0.5; p.S.add(floor);
    const N = 32, px = new Uint8Array(N * N * 4); for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) { const k = (y * N + x) * 4, r = Math.hypot(x - 15.5, y - 15.5); const v = Math.floor(x / 8) % 2 ? 255 : 30; px.set([v, v, v, r < 15 ? 255 : 0], k); }
    const tex = new THREE.DataTexture(px, N, N); tex.needsUpdate = true;
    const sp = new THREE.Sprite(new THREE.SpriteNodeMaterial({ map: tex, transparent: true })); sp.scale.setScalar(0.6); p.S.add(sp);
    const L = (a, i) => 0.2126 * a[i] + 0.7152 * a[i + 1] + 0.0722 * a[i + 2], cam0 = p.cam.position.clone();
    try {
      const coreAt = () => { const c = p.ndc(sp.position); return [(c.x + 1) / 2 * p.W, (1 - c.y) / 2 * p.H, 0.24 / (2 * Math.tan(25 * Math.PI / 180) * 6) * p.H]; };
      // a white stripe in the sprite's core, and floor beside it: two cells up from the checker's boundary at y = 0, one of them light
      const ready = await p.gate((px) => p.span(px, ...coreAt()).hi > 150 && Math.max(L(px, p.at(sp.position.clone().setX(sp.position.x + 1.5).setY(0.2))), L(px, p.at(sp.position.clone().setX(sp.position.x + 1.5).setY(0.6)))) > 5);
      p.post.settleExposure();   // TAA reset: the jitter's step no longer depends on how long the wait took
      for (let i = 0; i < 16; i++) await p.frame();
      const dx = 4 * (2 * Math.tan(25 * Math.PI / 180) * 6.5) / p.H;   // 4 px a frame at the floor
      let a = null; for (let i = 0; i < 24; i++) { p.cam.position.x += dx; sp.position.x += dx; await p.frame(); if (i === 23) a = p.grab().slice(); }
      for (let i = 0; i < 40; i++) await p.frame(); const b = p.grab().slice();   // the same pose, converged at rest
      const c = p.ndc(sp.position), cx = (c.x + 1) / 2 * p.W, cy = (1 - c.y) / 2 * p.H, r = 0.3 / (2 * Math.tan(25 * Math.PI / 180) * 6) * p.H;
      let d = 0, n = 0; for (let y = Math.round(cy - r); y < cy + r; y++) for (let x = Math.round(cx - r); x < cx + r; x++) { if (Math.hypot(x - cx, y - cy) > 0.8 * r) continue; const k = (y * p.W + x) * 4; d += Math.abs(L(a, k) - L(b, k)); n++; }
      return { mean: +(d / n).toFixed(2), n, ready, subject: p.span(b, cx, cy, 0.8 * r) };
    } finally { p.cam.position.copy(cam0); p.cam.updateMatrixWorld(); }`);
  console.log(`  · TR3 ${JSON.stringify(tr3)}`);
  check("TR3 a striped sprite held still on screen by a follow camera over a moving background is not doubled (the camera gate): its core within 18 grey of the same pose at rest (green 12-23, sharpened: 12.9, the gate on the sprite's own motion only: 25.6)",
    tr3.ready === true && p_shown(tr3.subject) && tr3.n > 50 && tr3.mean < 18, JSON.stringify(tr3));

  // TR5: a body's glassy part (a wing: a transparent skinned mesh) writes no velocity either, so it takes the mask too: striped,
  // carried 4 px a frame by its parent, its core against the same pose at rest
  const tr5 = await rowWithWaits("TR5", `const p = globalThis.__tp, THREE = p.THREE, T = p.TSL; p.clear();
    const geo = new THREE.PlaneGeometry(1.2, 1.2), n = geo.attributes.position.count, body = new THREE.Group(), root = new THREE.Bone();
    geo.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(new Array(n * 4).fill(0), 4)); geo.setAttribute('skinWeight', new THREE.Float32BufferAttribute(Array.from({ length: n * 4 }, (_, i) => +(i % 4 === 0)), 4));
    const mat = new THREE.MeshBasicNodeMaterial({ transparent: true }); mat.colorNode = T.mix(T.color(0x080808), T.color(0xffffff), T.step(0.5, T.fract(T.uv().x.mul(5))));
    const m = new THREE.SkinnedMesh(geo, mat); m.add(root); m.bind(new THREE.Skeleton([root])); body.add(m); p.S.add(body);
    const L = (a, i) => 0.2126 * a[i] + 0.7152 * a[i + 1] + 0.0722 * a[i + 2], at = () => { const c = p.ndc(body.position); return [(c.x + 1) / 2 * p.W, (1 - c.y) / 2 * p.H, 0.4 / (2 * Math.tan(25 * Math.PI / 180) * 6) * p.H]; };
    const ready = await p.gate((px) => p.span(px, ...at()).hi > 150); p.post.settleExposure();
    for (let i = 0; i < 16; i++) await p.frame();
    const dx = 4 * (2 * Math.tan(25 * Math.PI / 180) * 6) / p.H; let a = null; body.position.x = -12 * dx;
    for (let i = 0; i < 24; i++) { body.position.x += dx; await p.frame(); if (i === 23) a = p.grab().slice(); }
    for (let i = 0; i < 40; i++) await p.frame(); const b = p.grab().slice(), [cx, cy, r] = at();
    let d = 0, k = 0; for (let y = Math.round(cy - r); y < cy + r; y++) for (let x = Math.round(cx - r); x < cx + r; x++) { const q = (y * p.W + x) * 4; d += Math.abs(L(a, q) - L(b, q)); k++; }
    return { mean: +(d / k).toFixed(2), n: k, ready, subject: p.span(b, cx, cy, r) };`);
  console.log(`  · TR5 ${JSON.stringify(tr5)}`);
  check("TR5 a body's moving transparent part is not smeared: its stripes within 45 grey of the same pose at rest (green 12-23: 31.2, the mask on sprites only: 71.7)", tr5.ready === true && p_shown(tr5.subject) && tr5.n > 50 && tr5.mean < 45, JSON.stringify(tr5));

  // TR4: the follow camera eases to a stop (controller.js: exp(−14·dt), sub-pixel motion for about two seconds after): the plate
  // it holds on screen converges as the camera's motion fades below a quarter pixel (the camera gate is analog, the sprite's
  // curve): over frames 24-30 of the ease, frame to frame, its pixels change by under 4 grey on average
  const tr4 = await rowWithWaits("TR4", `const p = globalThis.__tp, THREE = p.THREE, T = p.TSL; p.clear();
    const fm = new THREE.MeshBasicNodeMaterial(); fm.colorNode = T.mix(T.color(0x101010), T.color(0x606060), T.step(0.5, T.fract(T.positionWorld.x.mul(2.5))).add(T.step(0.5, T.fract(T.positionWorld.y.mul(2.5)))).mod(2));
    const floor = new THREE.Mesh(new THREE.PlaneGeometry(60, 20), fm); floor.position.z = -0.5; p.S.add(floor);
    const N = 32, px = new Uint8Array(N * N * 4); for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) { const k = (y * N + x) * 4, r = Math.hypot(x - 15.5, y - 15.5); const v = Math.floor(x / 5) % 2 ? 255 : 30; px.set([v, v, v, r < 15 ? 255 : 0], k); }
    const tex = new THREE.DataTexture(px, N, N); tex.needsUpdate = true;
    const sp = new THREE.Sprite(new THREE.SpriteNodeMaterial({ map: tex, transparent: true })); sp.scale.setScalar(0.6); p.S.add(sp);
    const L = (a, i) => 0.2126 * a[i] + 0.7152 * a[i + 1] + 0.0722 * a[i + 2], cam0 = p.cam.position.clone();
    try {
      const coreAt = () => { const c = p.ndc(sp.position); return [(c.x + 1) / 2 * p.W, (1 - c.y) / 2 * p.H, 0.24 / (2 * Math.tan(25 * Math.PI / 180) * 6) * p.H]; };
      // a white stripe in the sprite's core, and floor beside it: two cells up from the checker's boundary at y = 0, one of them light
      const ready = await p.gate((px) => p.span(px, ...coreAt()).hi > 150 && Math.max(L(px, p.at(sp.position.clone().setX(sp.position.x + 1.5).setY(0.2))), L(px, p.at(sp.position.clone().setX(sp.position.x + 1.5).setY(0.6)))) > 5);
      p.post.settleExposure();   // TAA reset: the jitter's step no longer depends on how long the wait took
      for (let i = 0; i < 16; i++) await p.frame();
      let v = 4 * (2 * Math.tan(25 * Math.PI / 180) * 6.5) / p.H; const shots = [];
      for (let i = 0; i < 31; i++) { p.cam.position.x += v; sp.position.x += v; v *= Math.exp(-14 / 60); await p.frame(); if (i >= 24) shots.push(p.grab().slice()); }
      const c = p.ndc(sp.position), cx = (c.x + 1) / 2 * p.W, cy = (1 - c.y) / 2 * p.H, r = 0.3 / (2 * Math.tan(25 * Math.PI / 180) * 6) * p.H;
      let d = 0, n = 0; for (let s = 1; s < shots.length; s++) for (let y = Math.round(cy - r); y < cy + r; y++) for (let x = Math.round(cx - r); x < cx + r; x++) { if (Math.hypot(x - cx, y - cy) > 0.8 * r) continue; const k = (y * p.W + x) * 4; d += Math.abs(L(shots[s], k) - L(shots[s - 1], k)); n++; }
      return { mean: +(d / n).toFixed(3), n, lastPx: +(v / (2 * Math.tan(25 * Math.PI / 180) * 6.5) * p.H).toFixed(4), ready, subject: p.span(shots[shots.length - 1], cx, cy, 0.8 * r) };
    } finally { p.cam.position.copy(cam0); p.cam.updateMatrixWorld(); }`);
  console.log(`  · TR4 ${JSON.stringify(tr4)}`);
  check("TR4 after a follow camera's eased stop the plate it holds converges: frame to frame its pixels change by under 4 grey on average (the camera gate fades with the motion; green 12-10: 1.5, a binary gate: 24)",
    tr4.ready === true && p_shown(tr4.subject) && tr4.n > 100 && tr4.mean < 4, JSON.stringify(tr4));

  // TJ1: the camera gate reads THIS frame's camera (taa.js jitter updates its matrix: the test does not, for this row). A follow
  // camera jumps 6 px in one frame with its striped plate; that frame's plate is not doubled, as the gate sees the jump at once
  const tj1 = await rowWithWaits("TJ1", `const p = globalThis.__tp, THREE = p.THREE, T = p.TSL; p.clear();
    const fm = new THREE.MeshBasicNodeMaterial(); fm.colorNode = T.mix(T.color(0x101010), T.color(0x606060), T.step(0.5, T.fract(T.positionWorld.x.mul(2.5))).add(T.step(0.5, T.fract(T.positionWorld.y.mul(2.5)))).mod(2));
    const floor = new THREE.Mesh(new THREE.PlaneGeometry(60, 20), fm); floor.position.z = -0.5; p.S.add(floor);
    const N = 32, px = new Uint8Array(N * N * 4); for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) { const k = (y * N + x) * 4, r = Math.hypot(x - 15.5, y - 15.5); const v = Math.floor(x / 8) % 2 ? 255 : 30; px.set([v, v, v, r < 15 ? 255 : 0], k); }
    const tex = new THREE.DataTexture(px, N, N); tex.needsUpdate = true;
    const sp = new THREE.Sprite(new THREE.SpriteNodeMaterial({ map: tex, transparent: true })); sp.scale.setScalar(0.6); p.S.add(sp);
    const L = (a, i) => 0.2126 * a[i] + 0.7152 * a[i + 1] + 0.0722 * a[i + 2], cam0 = p.cam.position.clone();
    const coreAt = () => { const c = p.ndc(sp.position); return [(c.x + 1) / 2 * p.W, (1 - c.y) / 2 * p.H, 0.24 / (2 * Math.tan(25 * Math.PI / 180) * 6) * p.H]; };
    try {
      // a white stripe in the sprite's core, and floor beside it: two cells up from the checker's boundary at y = 0, one of them light
      const ready = await p.gate((px) => p.span(px, ...coreAt()).hi > 150 && Math.max(L(px, p.at(sp.position.clone().setX(sp.position.x + 1.5).setY(0.2))), L(px, p.at(sp.position.clone().setX(sp.position.x + 1.5).setY(0.6)))) > 5);
      p.post.settleExposure();   // TAA reset: the jitter's step no longer depends on how long the wait took
      for (let i = 0; i < 16; i++) await p.frame();
      globalThis.__tpNoCamUpdate = 1;
      const dx = 6 * (2 * Math.tan(25 * Math.PI / 180) * 6.5) / p.H; p.cam.position.x += dx; sp.position.x += dx; await p.frame(); const a = p.grab().slice();
      globalThis.__tpNoCamUpdate = 0;
      for (let i = 0; i < 40; i++) await p.frame(); const b = p.grab().slice();   // the same pose, converged at rest
      const [cx, cy] = coreAt(), r = 0.3 / (2 * Math.tan(25 * Math.PI / 180) * 6) * p.H;
      let d = 0, n = 0; for (let y = Math.round(cy - r); y < cy + r; y++) for (let x = Math.round(cx - r); x < cx + r; x++) { if (Math.hypot(x - cx, y - cy) > 0.8 * r) continue; const k = (y * p.W + x) * 4; d += Math.abs(L(a, k) - L(b, k)); n++; }
      return { mean: +(d / n).toFixed(2), n, ready, subject: p.span(b, cx, cy, 0.8 * r) };
    } finally { globalThis.__tpNoCamUpdate = 0; p.cam.position.copy(cam0); p.cam.updateMatrixWorld(); }`);
  console.log(`  · TJ1 ${JSON.stringify(tj1)}`);
  check("TJ1 the camera gate reads this frame's camera (taa.js updates its matrix itself): a plate that jumps 6 px with its camera in one frame is not doubled on that frame (its core within 13 grey of the pose at rest; green 12-10: 6.9, without taa.js's own update: 19.4)",
    tj1.ready === true && p_shown(tj1.subject) && tj1.n > 50 && tj1.mean < 13, JSON.stringify(tj1));

  // TC1: R's crawl. A caster above the camera (out of view) slides its sun shadow 2 px a frame across a still floor for 24
  // frames; the shadow's trailing edge under TAA is where a frame with no history draws it, within 1.5 px (the floor has no
  // velocity, so only the box clip keeps the old shadow from dragging behind)
  const tc1 = await js(`const p = globalThis.__tp, THREE = p.THREE, { renderer } = p; p.clear();
    const floor = new THREE.Mesh(new THREE.PlaneGeometry(20, 20), p.mat({ color: 0xc0c0c0 })); floor.rotation.x = -Math.PI / 2; floor.receiveShadow = true; p.S.add(floor);
    const sun = new THREE.DirectionalLight(0xffffff, 3); sun.position.set(0, 10, 0); sun.castShadow = true; sun.shadow.mapSize.set(1024, 1024);
    sun.shadow.camera.left = sun.shadow.camera.bottom = -4; sun.shadow.camera.right = sun.shadow.camera.top = 4; p.S.add(sun, sun.target);
    const box = new THREE.Mesh(new THREE.BoxGeometry(0.8, 0.2, 0.8), p.mat()); box.castShadow = true; box.position.set(-0.8, 5, 0); p.S.add(box);
    const cam0 = p.cam.clone(); p.cam.position.set(0, 3, 0); p.cam.up.set(0, 0, -1); p.cam.lookAt(0, 0, 0); p.cam.updateMatrixWorld();
    const L = (a, i) => 0.2126 * a[i] + 0.7152 * a[i + 1] + 0.0722 * a[i + 2];
    // the shadow's left (trailing) edge, sub-pixel: where the mean of the middle rows crosses halfway between shadow and floor
    const edge = (px) => { const prof = []; for (let x = 0; x < p.W; x++) { let t = 0; for (let y = p.H / 2 - 4; y < p.H / 2 + 4; y++) t += L(px, (y * p.W + x) * 4); prof.push(t / 8); }
      const lo = Math.min(...prof), hi = Math.max(...prof), mid = (lo + hi) / 2, m = prof.indexOf(lo);
      for (let x = m; x > 0; x--) if (prof[x - 1] >= mid) return { x: x - 1 + (prof[x - 1] - mid) / Math.max(1e-6, prof[x - 1] - prof[x]), lo: Math.round(lo), hi: Math.round(hi) };
      return { x: null, lo, hi }; };
    try {
      for (let i = 0; i < 16; i++) await p.frame();
      const dx = 2 / (p.W / 2) * 3 * Math.tan(25 * Math.PI / 180) * (p.W / p.H);   // 2 px on the floor, 3 m below the camera
      for (let i = 0; i < 24; i++) { box.position.x += dx; await p.frame(); }
      const a = edge(p.grab());
      p.post.settleExposure(); await p.frame(); const b = edge(p.grab());   // the same pose, no history
      return { taa: a, fresh: b, lag: a.x != null && b.x != null ? +Math.abs(a.x - b.x).toFixed(2) : null };
    } finally { p.cam.copy(cam0); p.cam.updateMatrixWorld(); p.S.remove(sun, sun.target); }`);
  console.log(`  · TC1 ${JSON.stringify(tc1)}`);
  check("TC1 a sun shadow sliding 2 px a frame over a still floor does not drag: its trailing edge under TAA is within 1.5 px of a frame with no history (green 12-10: 0.7; the clip off: 1.9)",
    tc1.lag != null && tc1.taa.hi - tc1.taa.lo > 40 && tc1.lag < 1.5, JSON.stringify(tc1));

  // SV1: the sun's cascades are fitted to one view (yours, facing -Z) and drawn by another, a mirror 1 m ahead of you looking back: slabs 4, 13
  // and 20 m behind you each darken the floor under them. By that camera's depth the last two are in a cascade whose tile does not hold them
  // (it read the neighbour's: lit); with "outside a tile is lit" they are lit still
  const sv1 = await js(`const p = globalThis.__tp, THREE = p.THREE, { renderer } = p, { CascadedSunShadowNode } = await import('/lib/render/sun-atlas.js'), { pcf5 } = await import('/lib/render/shadow-filter.js'); p.clear();
    const slab = (w, z, y) => { const m = new THREE.Mesh(new THREE.BoxGeometry(w, 0.1, w === 60 ? 60 : 2), p.mat({ color: 0xc0c0c0 })); m.position.set(0, y, z); m.castShadow = m.receiveShadow = true; p.S.add(m); return m; };
    slab(60, 0, -0.05); const zs = [4, 13, 20]; for (const z of zs) slab(2, z, 5);
    const sun = new THREE.DirectionalLight(0xffffff, 3), you = new THREE.PerspectiveCamera(50, 16 / 9, 0.1, 100), cam0 = p.cam.clone(); sun.position.set(0, 10, 0); sun.castShadow = true; sun.shadow.mapSize.set(2048, 2048); p.S.add(sun, sun.target);
    const node = sun.shadow.shadowNode = new CascadedSunShadowNode(sun, { cascades: 4, maxFar: 100, margin: 100, normalBiasTexels: 2 }); sun.shadow.filterNode = pcf5; node.fitCamera = you; you.position.set(0, 1.6, 0); you.updateMatrixWorld();
    p.cam.position.set(0, 1.6, -1); p.cam.lookAt(0, 1.2, 20); p.cam.updateMatrixWorld();
    try { for (let i = 0; i < 6; i++) await p.frame(); const px = p.grab(), g = (x, z) => px[p.at(new THREE.Vector3(x, 0, z)) + 1]; return zs.map((z) => [z, g(0, z), g(2, z)]); }
    finally { p.S.remove(sun, sun.target); sun.dispose(); p.cam.copy(cam0); p.cam.updateMatrixWorld(); }`);
  check("SV1 the sun's shadows behind you stand in a view the cascades were not fitted to (a mirror), at every distance", sv1.length === 3 && sv1.every(([, under, beside]: number[]) => beside - under > 60), JSON.stringify(sv1));

  // TS1: a still (capture.js, through post.js drawStill) under TAA is antialiased at least as well as SMAA's: a white plane
  // turned 20° on black, against the truth (the plain frame at 4× the pixels, averaged down): mean error on the edge pixels
  const ts1 = await js(`const p = globalThis.__tp, THREE = p.THREE, { renderer } = p, { settings } = await import('/lib/settings.js'); p.clear();
    const box = new THREE.Mesh(new THREE.PlaneGeometry(2.4, 1.6), new THREE.MeshBasicNodeMaterial({ color: 0xffffff })); box.rotation.z = 20 * Math.PI / 180; p.S.add(box);
    const L = (a, i) => 0.2126 * a[i] + 0.7152 * a[i + 1] + 0.0722 * a[i + 2];
    const draw = () => { p.cam.updateMatrixWorld(); p.post.postPass(renderer, p.S, p.cam)(); };
    for (let i = 0; i < 8; i++) await p.frame();
    p.post.drawStill(draw); const taa = p.grab().slice();
    settings.set('render.screenSpaceAA', 'smaa'); for (let i = 0; i < 4; i++) await p.frame();
    p.post.drawStill(draw); const smaa = p.grab().slice(), key = p.post.postDebug().passes;
    // the truth: plain, at 4× the pixel ratio, read in the same task and averaged over each 4 × 4
    settings.set('render.screenSpaceAA', 'off'); const pr = renderer.getPixelRatio(); renderer.setPixelRatio(4 * pr);
    const cv = renderer.domElement, c4 = document.createElement('canvas'); c4.width = cv.width; c4.height = cv.height; const g4 = c4.getContext('2d', { willReadFrequently: true });
    await new Promise((r) => requestAnimationFrame(r)); renderer.render(p.S, p.cam); g4.drawImage(cv, 0, 0); const big = g4.getImageData(0, 0, c4.width, c4.height).data, BW = c4.width;
    renderer.setPixelRatio(pr); settings.set('render.screenSpaceAA', 'taa'); for (let i = 0; i < 2; i++) await p.frame();
    let e1 = 0, e2 = 0, n = 0; for (let y = 0; y < p.H; y++) for (let x = 0; x < p.W; x++) { let t = 0; for (let j = 0; j < 4; j++) for (let i = 0; i < 4; i++) t += L(big, ((y * 4 + j) * BW + x * 4 + i) * 4); t /= 16;
      if (t < 12 || t > 200) continue; const k = (y * p.W + x) * 4; e1 += Math.abs(L(taa, k) - t); e2 += Math.abs(L(smaa, k) - t); n++; }
    return { edgePx: n, taa: +(e1 / n).toFixed(2), smaa: +(e2 / n).toFixed(2), smaaKey: key, big: [c4.width, c4.height] };`);
  console.log(`  · TS1 ${JSON.stringify(ts1)}`);
  check("TS1 a still under TAA (16 draws averaged: one unjittered, 15 jittered) is antialiased at least as well as SMAA's: its mean error on a turned plane's edge pixels, against the frame at 4× the pixels, is no larger, and under 45 grey (green 12-10: 31; one unjittered draw: 63; SMAA's: 68)",
    /smaa/.test(ts1.smaaKey) && ts1.edgePx > 100 && ts1.taa <= ts1.smaa && ts1.taa < 45, JSON.stringify(ts1));

  // TH1-TH3: a builder's helpers are drawn after the resolve (render/helpers.js). The real makers: a spotlight's shape and a GI
  // volume's box, a grey wall in front of half of them. `lines`: the pixels they change, against the same view without them
  await js(`const p = globalThis.__tp, THREE = p.THREE, { makeLightGizmo, shapeLightGizmo } = await import('/lib/render/light-gizmo.js'), { giBoxLines } = await import('/lib/render/gi-outline.js'), { settings } = await import('/lib/settings.js');
    const flat = (c) => new THREE.MeshBasicNodeMaterial({ color: c }), cam0 = p.cam.position.clone(), q0 = p.cam.quaternion.clone();
    const L = (a, i) => 0.2126 * a[i] + 0.7152 * a[i + 1] + 0.0722 * a[i + 2], put = (a) => { p.cam.position.set(Math.sin(a) * 6, 1, Math.cos(a) * 6); p.cam.lookAt(0, 0, 0); };
    globalThis.__helpers = async (what) => { p.clear();
      const back = new THREE.Mesh(new THREE.PlaneGeometry(30, 20), flat(0x303030)), wall = new THREE.Mesh(new THREE.BoxGeometry(1.6, 3, 0.1), flat(0x606060)); back.position.z = -3; wall.position.set(1.6, 0, 1.4); p.S.add(back, wall);
      const lamp = makeLightGizmo(0xffffff); shapeLightGizmo(lamp, { kind: 'spot', angle: 0.6, color: 0xffffff }); lamp.position.set(-1, 0.6, 0); lamp.rotation.x = -1.2; lamp.scale.setScalar(2);
      const box = giBoxLines([3, 1.6, 2], 'baked'), on = (v) => { lamp.visible = box.visible = v; }; p.S.add(lamp, box);
      const settle = async (a) => { put(a); for (let i = 0; i < 24; i++) await p.frame(); return p.grab().slice(); };
      const plain = async () => { settings.set('render.screenSpaceAA', 'off'); p.post.postPass(p.renderer, p.S, p.cam); for (let i = 0; i < 3; i++) { await new Promise((r) => requestAnimationFrame(r)); p.renderer.render(p.S, p.cam); } return p.grab().slice(); };
      const diff = (x, y, at) => { let d = 0; for (const i of at) d += Math.abs(L(x, i) - L(y, i)); return +(d / at.length).toFixed(2); };
      try {
        on(false); const bare = await settle(0.5); on(true); await p.gate((px) => { let n = 0; for (let i = 0; i < px.length; i += 4) n += Math.abs(L(px, i) - L(bare, i)) > 30; return n > 200; });
        const rest = await settle(0.5), at = []; for (let i = 0; i < rest.length; i += 4) if (Math.abs(L(rest, i) - L(bare, i)) > 30) at.push(i);
        const out = { lines: at.length, contrast: diff(rest, bare, at) };
        if (what === 'turn') { for (let i = 24; i >= 0; i--) { put(0.5 - i * 0.02); await p.frame(); } out.turning = diff(p.grab(), rest, at); }
        if (what === 'plain') { out.world = +(diff(rest, bare, Array.from({ length: rest.length / 4 }, (_, i) => i * 4))).toFixed(2); out.plain = diff(rest, await plain(), at); }
        return out;
      } finally { settings.set('render.screenSpaceAA', 'taa'); p.cam.position.copy(cam0); p.cam.quaternion.copy(q0); p.clear(); for (let i = 0; i < 2; i++) await p.frame(); }
    }; return true;`);
  const th1 = await rowWithWaits("TH1", "return globalThis.__helpers('turn');");
  console.log(`  · TH1 ${JSON.stringify(th1)}`);
  check("TH1 a light's shape and a GI volume's lines, while the camera turns with TAA on, are as sharp as at rest", th1.lines > 200 && th1.contrast > 40 && th1.turning < 0.15 * th1.contrast, JSON.stringify(th1));
  const th2 = await rowWithWaits("TH2", "return globalThis.__helpers('plain');");
  console.log(`  · TH2 ${JSON.stringify(th2)}`);
  check("TH2 under TAA they have the colours of a view without TAA and are hidden by the same wall, and the world round them is as it was",
    th2.lines > 200 && th2.plain < 0.1 * th2.contrast && th2.world < 10, JSON.stringify(th2));

  // TH3: the scene pass is jittered and the helpers are not, so a line lying on a wall was in front of it one frame and behind the next
  const th3 = await rowWithWaits("TH3", `const p = globalThis.__tp, THREE = p.THREE, cam0 = p.cam.position.clone(), q0 = p.cam.quaternion.clone(); p.clear();
    const room = new THREE.Mesh(new THREE.BoxGeometry(4, 3, 4), new THREE.MeshBasicNodeMaterial({ color: 0x202020, side: THREE.BackSide })), edges = new THREE.LineSegments(new THREE.EdgesGeometry(room.geometry), new THREE.LineBasicNodeMaterial({ color: 0xffffff })); edges.userData.overlay = true;
    p.S.add(room, edges); p.cam.position.set(1, 0.6, 1.5); p.cam.lookAt(-2, -1, -2);
    const bright = (px) => { let n = 0; for (let i = 0; i < px.length; i += 4) n += px[i + 1] > 128; return n; }, G = (px, i) => px[i + 1];
    try { const ready = await p.gate((px) => bright(px) > 150); for (let i = 0; i < 16; i++) await p.frame();
      const lo = new Uint8Array(p.W * p.H).fill(255), hi = new Uint8Array(p.W * p.H); let lines = 0;
      for (let f = 0; f < 16; f++) { await p.frame(); const px = p.grab(); lines = bright(px); for (let i = 0; i < lo.length; i++) { const v = px[i * 4 + 1]; if (v < lo[i]) lo[i] = v; if (v > hi[i]) hi[i] = v; } }
      let flicker = 0; for (let i = 0; i < lo.length; i++) flicker += hi[i] - lo[i] > 60; return { ready, lines, flicker };
    } finally { p.cam.position.copy(cam0); p.cam.quaternion.copy(q0); p.clear(); }`);
  console.log(`  · TH3 ${JSON.stringify(th3)}`);
  check("TH3 lines along a room's corners do not flicker at rest under TAA", th3.ready === true && th3.lines > 150 && th3.flicker < 0.05 * th3.lines, JSON.stringify(th3));

  // TW1: a light change's shaders made ahead (render/shader-prewarm.js) while TAA draws write the picture's every output. WebGPU
  // refuses one that leaves an output out, and its surface is not drawn at all (12-23)
  const tw1 = await js(`const p = globalThis.__tp, { scene, camera } = await import('/lib/core.js'), { warmTwin } = await import('/lib/render/shader-prewarm.js');
    const m = new p.THREE.Mesh(new p.THREE.BoxGeometry(1, 1, 1), p.mat()); m.frustumCulled = false; scene.add(m);
    let on = true; const draw = () => { if (!on) return; p.post.postPass(p.renderer, scene, camera)?.(); requestAnimationFrame(draw); }; draw();
    for (let i = 0; i < 5; i++) await new Promise((r) => requestAnimationFrame(r));
    const cache = p.renderer._nodes.nodeBuilderCache, had = new Set(cache.values());
    const kinds = await warmTwin({ light: new p.THREE.PointLight(0xffffff, 1) }, () => true); on = false; scene.remove(m);
    return { kinds, made: [...cache.values()].filter((b) => !had.has(b)).map((b) => b.fragmentShader.split(' out ').length - 1), want: p.post.postDebug()._pipe.scenePass.renderTarget.textures.length };`);
  check("TW1 shaders made ahead for a light change write every output of TAA's picture (without the target and outputs set as they are written: 1 of 3)",
    tw1.want === 3 && tw1.made.length > 0 && tw1.made.every((n: number) => n === tw1.want), JSON.stringify(tw1));

  // TW2: somebody whose body finishes loading while the shaders are being made is covered too (missed, both bodies in a room
  // were built in the frame its baked light came on: 2 s to 7 s frozen, 12-23)
  const tw2 = await js(`const p = globalThis.__tp, { scene } = await import('/lib/core.js'), { warmTwin } = await import('/lib/render/shader-prewarm.js');
    const box = () => { const m = new p.THREE.Mesh(new p.THREE.BoxGeometry(1, 1, 1), p.mat()); m.frustumCulled = false; return m; }, early = box(), late = box(); scene.add(early);
    const base = await warmTwin({ light: new p.THREE.PointLight(0xffffff, 1) }, () => true);
    const r = p.renderer, make = r.compileAsync; r.compileAsync = function (...a) { if (!late.parent) scene.add(late); return make.apply(r, a); };
    let kinds; try { kinds = await warmTwin({ light: new p.THREE.PointLight(0xffffff, 1) }, () => true); } finally { r.compileAsync = make; } scene.remove(early); scene.remove(late); return { base, kinds };`);
  check("TW2 …and cover what came into the scene while they were being made", tw2.base > 0 && tw2.kinds === tw2.base + 1, JSON.stringify(tw2));

  // TW3: two changes asked for together are made one after the other, so the second's shaders hold the first (made side by
  // side, a room with a baked light and an oval spotlight froze for 5 s as both came on, 12-23)
  const tw3 = await js(`const p = globalThis.__tp, { scene } = await import('/lib/core.js'), { warmTwin } = await import('/lib/render/shader-prewarm.js');
    const m = new p.THREE.Mesh(new p.THREE.BoxGeometry(1, 1, 1), p.mat()); m.frustumCulled = false; scene.add(m);
    const a = new p.THREE.PointLight(0xffffff, 1), b = new p.THREE.PointLight(0xffffff, 1), r = p.renderer, make = r.compileAsync, sets = [];
    r.compileAsync = function (o, c, s) { if (s?.userData?.worldTwin) { let k = ''; s.traverseVisible((x) => { if (x === a) k += 'a'; if (x === b) k += 'b'; }); sets.push([...k].sort().join('')); } return make.call(r, o, c, s); };
    try { await Promise.all([warmTwin({ light: a }, () => true).then(() => scene.add(a)), warmTwin({ light: b }, () => true)]); } finally { r.compileAsync = make; scene.remove(a, m); }
    return [...new Set(sets)];`);
  check("TW3 …and of two changes asked for together, the second is made on top of the first", JSON.stringify(tw3) === '["a","ab"]', JSON.stringify(tw3));

  // TW4: things that share a material and still draw by programs of their own (their morph targets, an index, how their data is laid
  // out; a two-sided glass is drawn twice, its back and its front) are each made ready: the frame the change is made in builds nothing (an eyebrow, an eye and two cylinders: 1 s, 12-23)
  const tw4 = await js(`const p = globalThis.__tp, T = p.THREE, { scene, camera } = await import('/lib/core.js'), { warmTwin } = await import('/lib/render/shader-prewarm.js');
    const mat = p.mat(), box = () => new T.BoxGeometry(1, 1, 1), morphed = () => { const g = box(); g.morphAttributes.position = [g.attributes.position.clone()]; return g; };
    const laid = box(), P = laid.attributes.position, woven = new T.InterleavedBuffer(new Float32Array(P.count * 4), 4); for (let i = 0; i < P.count; i++) woven.array.set([P.getX(i), P.getY(i), P.getZ(i), 0], i * 4); laid.setAttribute('position', new T.InterleavedBufferAttribute(woven, 3, 0));
    const glass = p.mat(); glass.transparent = true; glass.opacity = 0.5; glass.side = T.DoubleSide;
    const things = [box(), box().toNonIndexed(), morphed(), morphed(), laid, box()].map((g, i) => { const m = new T.Mesh(g, i < 5 ? mat : glass); m.frustumCulled = false; scene.add(m); return m; });
    const draw = async (n) => { for (let i = 0; i < n; i++) { p.post.postPass(p.renderer, scene, camera)?.(); await new Promise((r) => requestAnimationFrame(r)); } };
    let on = true; const going = (async () => { while (on) await draw(1); })();
    const light = new T.PointLight(0xffffff, 1), cache = p.renderer._nodes.nodeBuilderCache; let kinds, late, ahead, sides; const before = new Set(cache.keys()), code = () => new Map([...cache].filter(([k]) => !before.has(k)).map(([k, b]) => [k, b.fragmentShader]));
    try { kinds = await warmTwin({ light }, () => true); on = false; await going; ahead = code(); const had = new Set(cache.values()); scene.add(light); await draw(2); late = [...cache.values()].filter((b) => !had.has(b)).length;
      // the same programs written by a draw itself, to hold the ones made ahead against
      scene.remove(...things); for (const m of things) m.dispatchEvent({ type: 'dispose' }); for (const k of ahead.keys()) cache.delete(k);
      const again = things.map((m) => { const n = new T.Mesh(m.geometry, m.material); n.frustumCulled = false; scene.add(n); return n; }); await draw(2); scene.remove(...again);
      const drawn = code(); sides = [...ahead].filter(([k]) => drawn.has(k)).map(([k, f]) => f === drawn.get(k)); }
    finally { on = false; scene.remove(light, ...things); }
    return { kinds, late, sides };`);
  check("TW4 …and things with one material but programs of their own are each made ready: none is left for the frame of the change, and each is what a draw would have written", tw4.kinds >= 6 && tw4.late === 0 && tw4.sides.length >= 7 && tw4.sides.every(Boolean), JSON.stringify(tw4));

  // TW5: with ambient occlusion on, the scene is drawn in a shading context of its own (post.js, ao.js aoContext), which is part of a
  // program's name: made ahead without it, every lit thing was built again as the change came on
  const tw5 = await js(`const p = globalThis.__tp, T = p.THREE, { scene, camera } = await import('/lib/core.js'), { warmTwin } = await import('/lib/render/shader-prewarm.js'), { context } = await import('three/tsl');
    const m = new T.Mesh(new T.BoxGeometry(1, 1, 1), p.mat()); m.frustumCulled = false; scene.add(m); const r = p.renderer, shading = context(r.contextNode, { twTest: true });
    const draw = async (n) => { for (let i = 0; i < n; i++) { const was = r.contextNode; r.contextNode = shading; try { p.post.postPass(r, scene, camera)?.(); } finally { r.contextNode = was; } await new Promise((q) => requestAnimationFrame(q)); } };
    let on = true; const going = (async () => { while (on) await draw(1); })(); const light = new T.PointLight(0xffffff, 1), cache = r._nodes.nodeBuilderCache; let kinds, late; await draw(3);
    try { kinds = await warmTwin({ light }, () => true); on = false; await going; const had = new Set(cache.values()); scene.add(light); await draw(2); late = [...cache.values()].filter((b) => !had.has(b)).length; }
    finally { on = false; scene.remove(light, m); }
    return { kinds, late };`);
  check("TW5 …and as they are drawn, in the shading context of the frame (ambient occlusion, reflections)", tw5.kinds >= 1 && tw5.late === 0, JSON.stringify(tw5));

  // TW6: two looks at what the scene is drawn into, one begun during the other, leave the renderer as it was
  const tw6 = await js(`const p = globalThis.__tp, T = p.THREE, { scene, camera } = await import('/lib/core.js'), { warmTwin, warmMeshes } = await import('/lib/render/shader-prewarm.js'), wait = () => new Promise((r) => requestAnimationFrame(r));
    const m = new T.Mesh(new T.BoxGeometry(1, 1, 1), p.mat()); m.frustumCulled = false; scene.add(m); let on = true; const going = (async () => { while (on) { p.post.postPass(p.renderer, scene, camera)?.(); await wait(); } })();
    const all = [warmTwin({ light: new T.PointLight(0xffffff, 1) }, () => true)]; for (let i = 0; i < 12; i++) { await wait(); all.push(warmMeshes([m], () => true)); }
    await Promise.all(all); on = false; await going; for (let i = 0; i < 5; i++) await wait(); scene.remove(m); const r = p.renderer; return [r._objects.get, r._pipelines.getForRender, r._nodes.getForRenderAsync].map((f) => f.layers?.length);`);
  check("TW6 …and looks and compiles begun during each other leave nothing behind on the renderer's every draw", tw6?.join() === '0,0,0', JSON.stringify(tw6));

  // TW7: ten things wearing the same antra/shader code are drawn by one program (each with nodes of its own, a world of 137 built 152 shaders it
  // had already built: a minute frozen), and each still by its own numbers: in the picture, in a copy of its material (a lightmapped one), and in a
  // pass that draws every object with a material of its own (a shadow's, the pre-pass's)
  const tw7 = await js(`const p = globalThis.__tp, T = p.THREE, r = p.renderer, D = await import('/lib/realize/shader-draft.js'), { prepareMaterial } = await import('/lib/render/materials.js'); p.clear();
    const code = 'uniform vec3 tint; uniform float lift; position.y += lift; color = vec3(0.0); emissive = tint;', of = (i) => ({ tint: i % 2 ? [1, 0, 0] : [0, 1, 0], lift: i % 2 ? 1 : -1 });
    const things = Array.from({ length: 10 }, (_, i) => { const m = new T.Mesh(new T.BoxGeometry(0.5, 0.5, 0.1), p.mat()), sh = D.shaderFor({ 'antra/shader': { code, params: of(i) } });
      const c = D.dressShader(m.material, sh, m); prepareMaterial(c, m); D.writeShaderUniforms(c, sh, null); m.material = i > 7 ? c.clone() : c; m.position.set((i - 4.5) * 0.7, 0, 0); m.frustumCulled = false; p.S.add(m); return m; });
    const make = r.backend.createNodeBuilder; let built = 0; r.backend.createNodeBuilder = function (o, ...a) { if (things.includes(o)) built++; return make.call(this, o, ...a); };
    const look = () => { const px = p.grab(); return things.map((m, i) => { const k = p.at(new T.Vector3(m.position.x, of(i).lift, 0)); return px[k] > 150 && px[k + 1] > 150 ? 'white' : px[k] > 90 && px[k + 1] < 60 ? 'red' : px[k + 1] > 90 && px[k] < 60 ? 'green' : 'none'; }).join(); };
    try { for (let i = 0; i < 20; i++) await p.frame(); const own = look(), n = built; p.S.overrideMaterial = new T.MeshBasicNodeMaterial({ color: 0xffffff }); for (let i = 0; i < 20; i++) await p.frame(); return { n, own, over: look() }; }
    finally { p.S.overrideMaterial = null; r.backend.createNodeBuilder = make; p.clear(); }`);
  check("TW7 ten things with the same shader code: one shader built for them all, and each drawn by its own numbers, a copy of its material and an override pass included",
    tw7.n === 1 && tw7.own === Array.from({ length: 10 }, (_, i) => (i % 2 ? "red" : "green")).join() && tw7.over === Array(10).fill("white").join(), JSON.stringify(tw7));

  // TW8: a thing compiled before it joins the world is not built again when it is drawn. Compiled for the plain renderer while ambient occlusion and TAA draw,
  // every model, body and ground was made twice, the second time inside a frame
  const tw8 = await js(`const p = globalThis.__tp, T = p.THREE, r = p.renderer, { scene, camera } = await import('/lib/core.js'); const m = new T.Mesh(new T.BoxGeometry(1, 1, 1), p.mat()); m.frustumCulled = false;
    const draw = async (n) => { for (let i = 0; i < n; i++) { p.post.setSsao({ ssaoEnabled: true }); p.post.postPass(r, scene, camera)?.(); await new Promise((q) => requestAnimationFrame(q)); } };
    const make = r._nodes._createNodeBuilder; let built = 0; r._nodes._createNodeBuilder = function (o, mat) { if (o.object === m && mat === m.material) built++; return make.call(this, o, mat); };
    let on = true; const going = (async () => { while (on) await draw(1); })(); await draw(3);
    try { await r.compileAsync(m, camera, scene); const ahead = built; scene.add(m); await draw(4); return { ahead, drawn: built - ahead, passes: p.post.postDebug().passes }; }
    finally { on = false; await going; r._nodes._createNodeBuilder = make; scene.remove(m); p.post.setSsao(null); }`);
  check("TW8 what is compiled ahead of a thing's first frame is what the frame draws it with: none is built in the frame", /ao.*taa/.test(tw8.passes) && tw8.ahead === 1 && tw8.drawn === 0, JSON.stringify(tw8));

  // TW9: a look at how the scene is drawn, begun while a model's shaders are being made: those pass through the same door as a draw, with nothing set, and were taken for
  // one. Every wall's program was then made without TAA's outputs, under the name the frame uses
  const tw9 = await js(`const p = globalThis.__tp, T = p.THREE, r = p.renderer, { scene, camera } = await import('/lib/core.js'), { warmTwin } = await import('/lib/render/shader-prewarm.js'), wait = () => new Promise((q) => requestAnimationFrame(q));
    const box = () => { const m = new T.Mesh(new T.BoxGeometry(1, 1, 1), p.mat()); m.frustumCulled = false; return m; }, wall = box(), model = new T.Group(); scene.add(wall);
    const draw = async (n) => { for (let i = 0; i < n; i++) { p.post.postPass(r, scene, camera)?.(); await wait(); } }; await draw(4);
    for (let i = 0; i < 12; i++) { const m = box(); m.material.colorNode = p.TSL.vec3(i / 12, 0, 0); model.add(m); }   // a program each, so they take a while
    const O = r._objects, get = O.get; let mid = 0, looking = false; O.get = function (...a) { if (looking && model.children.includes(a[0])) mid++; return get.apply(this, a); };
    const making = r.compileAsync(model, camera, scene), cache = r._nodes.nodeBuilderCache, light = new T.PointLight(0xffffff, 1), had = new Set(cache.values()); looking = true;
    let on = true; const twin = warmTwin({ light }, () => true).finally(() => { on = false; }); await wait(); looking = false;   // the first frame of the look draws nothing: only the model's shaders pass
    const going = (async () => { while (on) await draw(1); })(); try { await twin; await making; } finally { on = false; await going; O.get = get; scene.remove(wall); }
    return { mid, outs: [...new Set([...cache.values()].filter((b) => !had.has(b)).map((b) => b.fragmentShader.split(' out ').length - 1))], want: p.post.postDebug()._pipe.scenePass.renderTarget.textures.length, passes: p.post.postDebug().passes };`);
  check("TW9 …and so when a model's shaders are being made as the look begins", tw9.passes === "taa" && tw9.mid > 0 && tw9.want === 3 && tw9.outs.join() === "3", JSON.stringify(tw9));

  // TW10: a new thing whose shaders nobody has made is kept out of the picture until they are, and then drawn with them. Drawn at once, a world's walls and copies
  // were written inside its first frames (the Awning's crowd: 11 of them, 2.5 s, 12-24). On WebGPU: the page's own WebGL gate is set aside for the row.
  // The still draws the world itself, which this suite holds: held, it reads an undrawn canvas back
  const tw10 = await js(`const p = globalThis.__tp, T = p.THREE, r = p.renderer, { scene, camera } = await import('/lib/core.js'), P = await import('/lib/render/shader-prewarm.js'), K = await import('/lib/render/capture.js'), { setWorldHold } = await import('/lib/render/render.js'), gate = globalThis.__syncGate; globalThis.__syncGate = null;
    const thing = () => { const m = new T.Mesh(new T.BoxGeometry(1, 1, 1), p.mat()); m.material.colorNode = p.TSL.vec3(Math.random(), 0, 0); m.frustumCulled = false; scene.add(m); return m; }, seen = new Map();
    const make = r._nodes._createNodeBuilder, get = r._objects.get; let inFrame = 0, called = 0; r._nodes._createNodeBuilder = function (o, m) { if (seen.has(o.object) && r._currentRenderContext) inFrame++; return make.call(this, o, m); };
    r._objects.get = function (...x) { if (seen.has(x[0]) && r._currentRenderContext) seen.set(x[0], seen.get(x[0]) + 1); return get.apply(this, x); };
    const draw = async (n) => { for (let i = 0; i < n; i++) { p.post.postPass(r, scene, camera)?.(); await new Promise((q) => requestAnimationFrame(q)); } };
    try { await draw(3); const c = thing(), d = thing(); seen.set(c, 0); seen.set(d, 0); for (const m of [c, d]) P.drawWhenMade(m, () => { called++; }); const held = P.stillUnmade();
      for (let i = 0; i < 2000 && P.stillUnmade(); i++) await draw(1); await draw(3); const made = { held, inFrame, drawn: seen.get(c) > 0 && seen.get(d) > 0, called, layers: c.layers.mask };
      const e = thing(); seen.set(e, 0); P.drawWhenMade(e, () => { called++; }); setWorldHold(false); try { K.captureFrame(); } finally { setWorldHold(true); } made.still = seen.get(e) > 0 && e.layers.mask === 1 && called === 3 && P.stillUnmade() === 0; await draw(2); await new Promise((q) => setTimeout(q, 300)); made.once = called === 3; scene.remove(c, d, e); return made; }
    finally { globalThis.__syncGate = gate; r._nodes._createNodeBuilder = make; r._objects.get = get; }`);
  check("TW10 a new thing is kept out of the picture until its shaders are made, none of them in a frame; a still (capture.js) shows it at once", tw10.held === 2 && tw10.inFrame === 0 && tw10.drawn && tw10.called === 2 && tw10.layers === 1 && tw10.still && tw10.once, JSON.stringify(tw10));

  // TW11: shaders that never come (a pipeline the GPU process lost) hold nobody up. One did: every wall after it stayed out of the picture for good, and the
  // splash stood its whole 45 s (12-26). The waits, 10 s for a thing and 20 for a job, go by at fifty times the pace here
  const tw11 = await js(`const p = globalThis.__tp, T = p.THREE, r = p.renderer, { scene } = await import('/lib/core.js'), P = await import('/lib/render/shader-prewarm.js'), Q = await import('/lib/render/warm-queue.js'), gate = globalThis.__syncGate, later = globalThis.setTimeout, compile = r.compileAsync;
    const thing = () => { const m = new T.Mesh(new T.BoxGeometry(1, 1, 1), p.mat()); scene.add(m); return m; }, wait = (ms) => new Promise((q) => later(q, ms)), never = new Promise(() => {}), before = Q.warmStats().stuck; let next = false, whole = false;
    const lost = thing(), after = thing(); globalThis.__syncGate = null; globalThis.setTimeout = (f, ms, ...a) => later(f, ms >= 1e4 ? ms / 50 : ms, ...a); r.compileAsync = (o, ...a) => (o === lost ? never : compile.call(r, o, ...a));
    try { P.drawWhenMade(lost); P.drawWhenMade(after); await wait(60); const held = P.stillUnmade(); for (let i = 0; i < 200 && P.stillUnmade(); i++) await wait(50);
      const things = { held, left: P.stillUnmade(), layers: [lost.layers.mask, after.layers.mask] };
      const long = Q.warm('a long job', async (alive) => { for (let i = 0; i < 7; i++) { await wait(120); alive(); } whole = true; }); await long; const long1 = { whole, stuck: Q.warmStats().stuck - before };
      void Q.warm('a lost job', () => never); void Q.warm('the next', async () => { next = true; }); for (let i = 0; i < 100 && !next; i++) await wait(50); scene.remove(lost, after); return { ...things, long1, next, stuck: Q.warmStats().stuck - before }; }
    finally { globalThis.__syncGate = gate; globalThis.setTimeout = later; r.compileAsync = compile; }`);
  check("TW11 shaders that never come hold up neither the next thing nor the next job, and a long job that is still going isn't taken for one", tw11.held === 2 && tw11.left === 0 && tw11.layers.join() === "1,1" && tw11.long1.whole && tw11.long1.stuck === 0 && tw11.next && tw11.stuck === 1, JSON.stringify(tw11));

  // TW12: a change called off while its shaders are being compiled, and the next one asked for: the next must not lay its fog in the one twin scene the first is
  // still being compiled against (compileAsync reads it over several tasks)
  const tw12 = await js(`const p = globalThis.__tp, r = p.renderer, P = await import('/lib/render/shader-prewarm.js'), compile = r.compileAsync, wait = (ms) => new Promise((q) => setTimeout(q, ms)), held = [], fogs = []; let twin = null, open = false, wanted = true;
    const one = p.TSL.fog(p.TSL.color(0xff0000), p.TSL.float(0.1)), two = p.TSL.fog(p.TSL.color(0x0000ff), p.TSL.float(0.1));
    r.compileAsync = (o, c, t, ...a) => { if (!t?.userData?.worldTwin) return compile.call(r, o, c, t, ...a); twin = t; fogs.push(t.fogNode === one ? 1 : t.fogNode === two ? 2 : 0); return open ? Promise.resolve() : new Promise((q) => held.push(q)); };
    try { const first = P.warmTwin({ fogNode: one }, () => wanted); for (let i = 0; i < 200 && !held.length; i++) await wait(20); const began = held.length; wanted = false; const second = P.warmTwin({ fogNode: two }, () => true);
      await wait(600); const during = twin?.fogNode === one; open = true; for (const q of held.splice(0)) q(); await Promise.all([first, second]); return { began, during, first: fogs.slice(0, began).every((f) => f === 1), then: fogs.length > began && fogs.slice(began).every((f) => f === 2) }; }
    finally { r.compileAsync = compile; }`);
  check("TW12 a change asked for while a called-off one is still being compiled leaves the scene that one is read from alone, and is then made with its own fog", tw12.began > 0 && tw12.during && tw12.first && tw12.then, JSON.stringify(tw12));

  // TW13: a new thing whose shaders aren't made yet is out of the picture and not out of reach: a box just put down can be pressed (build-probe SD, on a slow Mac)
  const tw13 = await js(`const p = globalThis.__tp, T = p.THREE, r = p.renderer, P = await import('/lib/render/shader-prewarm.js'), { scene } = await import('/lib/core.js'), compile = r.compileAsync, wait = (ms) => new Promise((q) => setTimeout(q, ms)); let go = null;
    const box = new T.Mesh(new T.BoxGeometry(1, 1, 1), new T.MeshStandardNodeMaterial()); box.position.set(0, 500, 0); scene.add(box); box.updateMatrixWorld(true);
    const ray = new T.Raycaster(new T.Vector3(0, 500, 5), new T.Vector3(0, 0, -1)), hits = () => ray.intersectObjects([box], true).length > 0 && ray.intersectObject(box).length > 0;
    r.compileAsync = (o, ...a) => (o === box ? new Promise((q) => { go = q; }) : compile.call(r, o, ...a));
    const gate = globalThis.__syncGate; try { globalThis.__syncGate = null; P.drawWhenMade(box); globalThis.__syncGate = gate; for (let i = 0; i < 200 && !go; i++) await wait(20); const kept = { turn: !!go, seen: box.layers.mask !== 0, hit: hits(), after: box.layers.mask !== 0 }; go?.(); for (let i = 0; i < 200 && box.layers.mask === 0; i++) await wait(20); return { kept, then: box.layers.mask !== 0 && hits() }; }
    finally { r.compileAsync = compile; scene.remove(box); }`);
  check("TW13 a new thing whose shaders aren't made is kept out of the picture and can still be pressed", tw13.kept.turn && !tw13.kept.seen && tw13.kept.hit && !tw13.kept.after && tw13.then, JSON.stringify(tw13));

  const real = errors.filter((e) => !/popErrorScope|sky finish/.test(e));
  check("TP-errors no page errors", real.length === 0, JSON.stringify(real.slice(0, 4)));
} catch (e) { check("the run threw", false, String((e as any)?.stack ?? e)); }
console.log(`[taa-pixels-check] ${tally.passed} passed, ${tally.failed} failed${tally.note()}`);
await bench.cleanup(tally.failed ? 1 : 0);
process.exit(tally.failed ? 1 : 0);
