// render-real-check — the first-person snapshot and the shadow preference, drawn by the real client in headless Chromium
// (WebGL 2 off Windows, as water-cross):
//   SH  Video › shadows off and on: a box's shadow leaves the ground and comes back, and the switch builds no pipeline
//   GF  a floor laid flush on the default ground is drawn whole (the ground yields in depth)
//   CL  a sky removed from a world on the default ground leaves no sky: the scene at rest
//   EN  the construct's environment: its gradient with no sky, black under a sky that writes none
//   WA  the construct under water: its stars hidden, its ground wearing the water's fog
//   FP  a first-person snapshot of another body: it looks from that body's eyes the way the body faces, with the body
//       itself left out of the frame, and the body is drawn again after
//   bun test/client/render-real-check.ts   (SHOT_DIR=<dir> keeps the frames)
import fs from "node:fs";
import path from "node:path";
import { PNG } from "pngjs";
import { scratchBench, mkCheck } from "../harness/harness.ts";
import { until, WAIT_SCALE } from "../gate/wait.ts";
import { beyondGpuNoise } from "../harness/gpu-noise.ts";
import { pixelVerdict, liveVerdict, unseen, type Seen, type Verdict } from "./render-real-verdict.ts";
import { WorldAgent } from "../../mcpl/agent.ts";

process.env.TRUST_NAMES = "1";
const WORLD = "render-real", OWNER = "owner", BODY = "seen";
const AVATAR = "eidoverse/assets/vrms/claude.vrm";
const WINDOWS = process.platform === "win32";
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
  check(`${id} could not be checked here, because ${why}. This is not a pass.`, true, `${title} ${detail}`);
  console.log(`OPTIONAL render-real-${id}: not checked, because ${why}: ${detail.slice(0, 300)}`);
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
  const backend = WINDOWS ? "" : "&webgl=1";   // as water-cross: Windows runners get no forced WebGL 2 context
  await cdp.send("Page.navigate", { url: `${BASE}/?world=${WORLD}&name=${OWNER}${backend}` });
  await until("The test page has joined the test world.", () => js("return (await import('/lib/net.js')).replicaActive() && (await import('/lib/state.js')).state.hydrated;").catch(() => false), { ms: 60000 });
  await until("The client has finished loading the world.", () => js("return (await import('/lib/boot.js')).bootDone();").catch(() => false), { ms: 90000 });
  const noon = await js(`return await (await import('/lib/net.js')).sendRequest('set', { id: '@world', component: 'sky', value: { hours: 12, rate: 0, weather: 'clear' }, merge: true });`);
  check("(setup) The test world's sky is set to a clear noon.", noon?.ok, JSON.stringify(noon));
  // N real frames, then until nothing new has been made for 30 more (a program links when a draw first needs it), with the
  // warm queue, the work lanes and the sky idle: warm work waits on downloads, so it can start well after a quiet stretch
  const FRAME_MS = Math.round(10000 * WAIT_SCALE);
  const settle = async (what: string, min: number) => {
    await js(`const g = globalThis, [w, l, k] = await Promise.all([import('/lib/render/warmqueue.js'), import('/lib/render/loadwork.js'), import('/lib/sky/sky.js')]);
      g.__busy = () => { const s = w.warmStats(); return s.pending > 0 || s.running || l.laneBusy() || k.skyBusy(); };
      g.__s = { f0: g.__frames, last: g.__made.gl + g.__made.gpu, quiet: g.__frames }; return true;`);
    for (;;) {
      const r = await js(`const g = globalThis, s = g.__s, made = () => g.__made.gl + g.__made.gpu;
        for (let i = 0; i < 10; i++) {
          await Promise.race([new Promise((r) => requestAnimationFrame(r)), new Promise((_, no) => setTimeout(() => no(new Error('the page drew no frame for ${FRAME_MS / 1000} seconds.')), ${FRAME_MS}))]);
          if (made() !== s.last || g.__busy()) { s.last = made(); s.quiet = g.__frames; } }
        const n = g.__frames - s.f0; return n > 3000 ? 'the page was still compiling shaders or warming up after 3000 frames.' : n >= ${min} && g.__frames - s.quiet >= 30 ? n : null;`).catch((e) => String((e as Error)?.message ?? e));
      if (typeof r === "string") throw new Error(`Waiting for ${what} to settle: ${r}`);
      if (r !== null) return r;
    }
  };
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
  await until("The sun is high in the sky, as it should be at noon.", () => js(`const { sun } = await import('/lib/core.js'); sun.updateMatrixWorld(); sun.target.updateMatrixWorld();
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
    const gone = !!(globalThis.__gpuLost?.fired || renderer._isDeviceLost);
    return { url, error, gone, ...at, sunCasting: r.sunCasting, pref: r.pref, renderPath: globalThis.__syncGate?.renderPath ?? null, made: globalThis.__made.gl + globalThis.__made.gpu };`);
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
  const fb = await fallback(), seen = (phases: (typeof on1)[]): Seen => ({ windows: WINDOWS, gpuGone: phases.some((x) => x.gone), fallback: fb, ref: phases.at(-1)!.lit });
  const ev = JSON.stringify({ on1, off, on2 }), s1 = seen([on1]), s2 = seen([on1, off]), s3 = seen([off, on2]), shGone = on1.gone || off.gone || on2.gone;
  row("SH1", "With shadows on, the spot under the box's shadow is darker than the floor beside it.", pixelVerdict(on1.g < 0.95 * on1.l, s1), unseen(s1), ev);
  row("SH2", "With shadows off, that spot is as bright as the floor beside it.", pixelVerdict(Math.abs(off.g - off.l) <= 0.05 * off.l && off.g > 1.15 * on1.g, s2), unseen(s2), ev);
  row("SH3", "With shadows on again, the dark spot comes back.", pixelVerdict(on2.g < 0.95 * on2.l && on2.g < 0.87 * off.g, s3), unseen(s3), ev);
  row("SH4", "Switching shadows off and on compiles no new shader program.",
    liveVerdict(on2.made === on1.made && (on1.renderPath === null || on2.renderPath === on1.renderPath), shGone, WINDOWS), shGone ? "the page lost its graphics device, so its shader counters stopped" : null,
    JSON.stringify({ gone: [on1.gone, off.gone, on2.gone], made: [on1.made, off.made, on2.made], renderPath: [on1.renderPath, off.renderPath, on2.renderPath] }));
  check("SH5 The light rig reports the sun casting, then not casting, then casting again.", on1.sunCasting === true && off.sunCasting === false && on2.sunCasting === true && off.pref === false, ev);
  await js(`const { scene } = await import('/lib/core.js'), { floor, box } = globalThis.__sh; scene.remove(floor, box); return true;`);

  // ---- GF: a red floor laid flush on the default ground (the same height, another mesh), 6 m to my other side, seen
  // from 3 m up and 7 m back. Two coplanar meshes fight for every pixel unless one yields: the ground does ----
  const gf = await js(`const { THREE, scene, renderer, camera, ground } = await import('/lib/core.js'), c = await import('/lib/player/controller.js'), { captureFrom } = await import('/lib/render/capture.js');
    const S = c.myState.pos.clone().add(new THREE.Vector3(-8, 0, 0)); S.y = ground.position.y;
    const floor = new THREE.Mesh(new THREE.PlaneGeometry(6, 6).rotateX(-Math.PI / 2), new THREE.MeshBasicNodeMaterial({ color: 0xff0000, fog: false }));
    floor.position.copy(S); scene.add(floor); globalThis.__gf = floor;
    for (let i = 0; i < 3; i++) await new Promise((r) => requestAnimationFrame(r));
    let url = null, error = null; try { url = captureFrom(S.clone().add(new THREE.Vector3(0, 3, 7)), S); } catch (e) { error = e.message; }
    const W = renderer.domElement.width, H = renderer.domElement.height, at = [];
    for (let i = -2; i <= 2; i++) for (let j = -2; j <= 2; j++) { const p = S.clone().add(new THREE.Vector3(i, 0, j)).project(camera); at.push([(p.x + 1) / 2 * W, (1 - p.y) / 2 * H]); }
    scene.remove(floor); return { url, error, at, gone: !!(globalThis.__gpuLost?.fired || renderer._isDeviceLost), groundVisible: ground.visible };`);
  { const img = gf.url ? shot(gf.url, "gf-flush") : null, cols = img ? gf.at.map(([x, y]: number[]) => patch(img, x, y)) : [], sGf: Seen = { windows: WINDOWS, gpuGone: gf.gone, fallback: fb, ref: on2.lit };
    row("GF1", "A floor laid flush on the default ground is drawn whole: all 25 spots across it are the floor's red, with no ground showing through.",
      pixelVerdict(gf.groundVisible && cols.length === 25 && cols.every((c: number[]) => is(c, "red")), sGf), unseen(sGf), JSON.stringify({ error: gf.error, groundVisible: gf.groundVisible, cols })); }

  // ---- FP: another body, a red marker 3 m ahead of its eyes and a green one 3 m behind; a yellow card 1 m in front of
  // its face, carried by the body itself, which a first-person frame must leave out ----
  const vrm = path.join(bench.EIDOVERSE_DIR, AVATAR);
  check(`(setup) The library has the avatar file ${AVATAR}.`, fs.existsSync(vrm), vrm);
  agent = new WorldAgent({ name: BODY, avatar: AVATAR, world: WORLD, url: BASE.replace("http", "ws") + "/ws" });
  await agent.connect();
  await until("The other avatar is drawn on the page, with its model loaded.", () => js(`const r = (await import('/lib/player/remotes.js')).remotes.get('${BODY}'); return !!r?.avatar?.root && !!r.avatar.headWorldPosition?.(new (await import('/lib/core.js')).THREE.Vector3());`), { ms: 90000 });
  await js(`const { THREE, scene } = await import('/lib/core.js'), r = (await import('/lib/player/remotes.js')).remotes.get('${BODY}'), root = r.avatar.root;
    root.updateWorldMatrix(true, true); const head = r.avatar.headWorldPosition(new THREE.Vector3()), y = root.rotation.y, f = new THREE.Vector3(Math.sin(y), 0, Math.cos(y));
    const card = (hex, size) => { const m = new THREE.MeshBasicNodeMaterial({ color: hex }); m.toneMapped = false; m.fog = false; return new THREE.Mesh(new THREE.BoxGeometry(size, size, size), m); };
    const red = card(0xff0000, 0.8), green = card(0x00ff00, 0.8), yellow = card(0xffff00, 0.6);
    red.position.copy(head).addScaledVector(f, 3); green.position.copy(head).addScaledVector(f, -3); scene.add(red, green);
    root.add(yellow); yellow.position.copy(root.worldToLocal(head.clone().addScaledVector(f, 1)));
    globalThis.__fp = { red, green, y0: y }; return true;`);
  await settle("the markers", 30);
  const first = () => js(`const { capture } = await import('/lib/render/net_capture.js'), r = (await import('/lib/player/remotes.js')).remotes.get('${BODY}'), { renderer } = await import('/lib/core.js');
    const root = r.avatar.root, shown = []; let v = root.visible;
    Object.defineProperty(root, 'visible', { configurable: true, get: () => v, set: (x) => { shown.push(x); v = x; } });
    let out; try { out = await capture({ follow: '${BODY}', view: 'first', frame: { pitch: 0 } }); } finally { delete root.visible; root.visible = v; }
    return { ...out, gone: !!(globalThis.__gpuLost?.fired || renderer._isDeviceLost), shown, visible: root.visible, yaw: root.rotation.y };`);
  const a = await first();
  const aImg = a.dataUrl ? shot(a.dataUrl, "fp-ahead") : null, aC = aImg ? centre(aImg) : null;
  const fpSeen: Seen = { windows: WINDOWS, gpuGone: a.gone, fallback: await fallback(), ref: null }, fpWhy = unseen(fpSeen);
  row("FP1", "A first-person snapshot of the other avatar comes back as a picture.", pixelVerdict(!!aImg, fpSeen), fpWhy, JSON.stringify({ error: a.error ?? null, seen: fpSeen }));
  row("FP2", "The middle of that snapshot shows the red marker in front of the avatar, not the yellow card it carries.",
    pixelVerdict(!!aC && is(aC, "red"), fpSeen), fpWhy, JSON.stringify({ centre: aC, seen: fpSeen }));
  check("FP3 The snapshot hides the avatar while it draws, and the avatar is visible again afterwards.", a.shown.includes(false) && a.shown.at(-1) === true && a.visible === true,
    JSON.stringify({ shown: a.shown, visible: a.visible, error: a.error ?? null }));
  agent.yaw += Math.PI;
  await until("The other avatar has turned round on the page.", () => js(`const r = (await import('/lib/player/remotes.js')).remotes.get('${BODY}'), d = r.avatar.root.rotation.y - globalThis.__fp.y0 - Math.PI;
    return Math.abs(Math.atan2(Math.sin(d), Math.cos(d))) < 0.05;`), { ms: 20000 });
  await settle("the turned body", 10);
  const b = await first();
  const bImg = b.dataUrl ? shot(b.dataUrl, "fp-turned") : null, bC = bImg ? centre(bImg) : null;
  const bSeen: Seen = { windows: WINDOWS, gpuGone: b.gone, fallback: fpSeen.fallback, ref: null };
  row("FP4", "After the avatar turns round, its snapshot shows the green marker in the middle.", pixelVerdict(!!bC && is(bC, "green"), bSeen), unseen(bSeen), JSON.stringify({ centre: bC, error: b.error ?? null, seen: bSeen }));

  // ---- CL: this world has no terrain, so with its sky removed it is the construct: no sky is drawn, and the scene stands
  // at rest (core.js REST) as it does before any sky, under the construct's own stars (sky/construct.js), which are never
  // shown under a sky ----
  const rest = () => js(`const { scene, sun, hemi, REST } = await import('/lib/core.js'), sky = await import('/lib/sky/sky.js'), con = await import('/lib/sky/construct.js');
    return { dark: REST.dark.toString(16).padStart(6, '0'), haze: REST.haze.toString(16).padStart(6, '0'), stars: con.constructSkyShown(), envNow: await (await import('/lib/sky/sky_baked.js')).environmentProbe(), want: REST.env, env: scene.environment?.name ?? null, exposure: (await import('/lib/core.js')).renderer.toneMappingExposure, bg: scene.background?.isColor ? scene.background.getHexString() : null, fog: scene.fog.color.getHexString(),
      sun: sun.intensity, hemi: hemi.intensity, wantSun: REST.sun[1], wantHemi: REST.hemi[2], impl: sky.skyImpl(), logged: !!sky.loggedSky() };`);
  const drawn = await rest();
  const gone2 = await js(`return await (await import('/lib/net.js')).sendRequest('delete', { id: '@world', component: 'sky' });`);
  await until("The world's sky is taken down after it is removed.", async () => (await rest()).impl === null, { ms: 60000 }).catch(() => null);
  const after = await rest();
  check("CL1 A sky removed from a world on the default ground leaves no sky drawn: the scene's dark behind, its haze in the fog, the two plain lights; the construct's stars are shown then, and were not under the sky; the environment is still the one persistent texture and the exposure is 1.",
    gone2?.ok && drawn.logged && drawn.impl !== null && after.impl === null && !after.logged && after.bg === after.dark && after.fog === after.haze && drawn.stars === false && after.stars === true && after.env === 'sky_baked_env' && after.exposure === 1 && after.sun === after.wantSun && after.hemi === after.wantHemi, JSON.stringify({ drawn, after, gone2: gone2?.ok ?? gone2 }));

  // ---- EN: the construct's environment. With no sky, ambient light and reflections come from a dim gradient painted into
  // the one environment texture (core.js REST.env); read back the way a material reads it: looking up, level, and down.
  // And it leaves with the construct: a sky that never writes the environment (the basic sky here) starts from black, as
  // it does on a fresh join, not from what the world looked like before ----
  const near3 = (a: number[], b: number[]) => a.every((v, i) => Math.abs(v - b[i]) <= 0.012 + 0.2 * b[i]);
  check("EN1 With no sky the environment is the construct's gradient: overhead, horizon and underfoot each read as core.js REST.env says.",
    Array.isArray(after.envNow) && near3(after.envNow[0], after.want.top) && near3(after.envNow[1], after.want.horizon) && near3(after.envNow[2], after.want.bottom), JSON.stringify({ read: after.envNow, want: after.want }));
  const basic = await js(`return await (await import('/lib/net.js')).sendRequest('sky', { hours: 12, rate: 0, clouds: 'clear', system: 'skymesh' });`);
  await until("The basic sky is drawn.", async () => (await rest()).impl === "skymesh", { ms: 60000 }).catch(() => null);
  const underBasic = await rest();
  check("EN2 A sky that does not write the environment, drawn after the construct, has a black environment: the construct's gradient is not left behind.",
    basic?.ok && underBasic.impl === "skymesh" && Array.isArray(underBasic.envNow) && underBasic.envNow.every((c: number[]) => Math.max(...c) <= 0.004), JSON.stringify({ impl: underBasic.impl, read: underBasic.envNow }));
  await js(`return await (await import('/lib/net.js')).sendRequest('delete', { id: '@world', component: 'sky' });`);
  await until("The basic sky is taken down.", async () => (await rest()).impl === null, { ms: 60000 }).catch(() => null);
  const base0 = await rest();

  // ---- WA: the construct under water. Deep level water over the default ground, the body on the floor, so the eye is
  // under the surface. The construct's dome is hidden with the rest of the sky there (it would draw stars where water is),
  // and what brings it back is the water going AND no sky being up. The ground wears the water's fog over its own haze. ----
  const req = (verb: string, args: unknown) => js(`return await (await import('/lib/net.js')).sendRequest(${JSON.stringify(verb)}, ${JSON.stringify(args)});`);
  // the floor 4 m ahead, seen from 1.5 m over it, and what stands behind it; first dry (the ground's own ink), then through the water
  const view = (name: string) => js(`const { THREE, renderer, camera, ground } = await import('/lib/core.js'), c = await import('/lib/player/controller.js'), { captureFrom } = await import('/lib/render/capture.js');
    const E = c.myState.pos.clone().add(new THREE.Vector3(6, 0, 0)); E.y = ground.position.y + 1.5; const near = E.clone().add(new THREE.Vector3(0, -1.5, -4));   // 6 m to my side: my own body is not in the frame
    let url = null, error = null; try { url = captureFrom(E, E.clone().add(new THREE.Vector3(0, -0.6, -4))); } catch (e) { error = e.message; }
    const W = renderer.domElement.width, H = renderer.domElement.height, px = (v) => { const p = v.clone().project(camera); return [(p.x + 1) / 2 * W, (1 - p.y) / 2 * H]; };
    return { url, error, floor: px(near), behind: px(E.clone().add(new THREE.Vector3(0, 1.2, -4))), gone: !!(globalThis.__gpuLost?.fired || renderer._isDeviceLost) };`)
    .then((r: any) => { const img = r.url ? shot(r.url, name) : null; return { ...r, url: undefined, floorC: img ? patch(img, r.floor[0], r.floor[1]) : null, behindC: img ? patch(img, r.behind[0], r.behind[1]) : null }; });
  const dry0 = await view("wa-dry");
  const wet = await req("set", { id: "@world", component: "water", value: { level: 30, color: 0x2a7f9f, opacity: 0.6 } });
  await until("The eye is under the water.", async () => (await js(`return (await import('/lib/realize/watervolumes.js')).waterDebug().background;`)) === true, { ms: 30000 }).catch(() => null);
  await settle("the water", 30);
  const under = await rest();
  const wa = await view("wa-under");
  const sWa: Seen = { windows: WINDOWS, gpuGone: wa.gone || dry0.gone, fallback: fb, ref: on2.lit };
  const far = (a: number[] | null, b: number[] | null) => (a && b ? Math.max(...a.map((v, i) => Math.abs(v - b[i]))) : NaN);
  // the row can only speak where the dry ink and the deep water are different colours to begin with
  check("(setup) WA2 The dry ground and the deep water behind it are different colours.", far(dry0.floorC, wa.behindC) > 12, JSON.stringify({ dry: dry0.floorC, water: wa.behindC }));
  row("WA2", "Under water, the default ground 4 m off has left its dry ink for the colour of the water behind it: it wears the water's fog.",
    pixelVerdict(far(wa.floorC, dry0.floorC) > 30 && far(wa.floorC, wa.behindC) < far(dry0.floorC, wa.behindC) - 30, sWa), unseen(sWa), JSON.stringify({ dry: dry0.floorC, floor: wa.floorC, behind: wa.behindC, error: wa.error }));
  const skyUp = await req("sky", { hours: 12, rate: 0, clouds: "clear" });
  await until("A sky is drawn again.", async () => (await rest()).impl !== null, { ms: 90000 }).catch(() => null);
  const dry = await req("delete", { id: "@world", component: "water" });
  await until("The water is gone.", async () => (await js(`return (await import('/lib/realize/watervolumes.js')).waterDebug().background;`)) !== true, { ms: 30000 }).catch(() => null);
  await settle("the water gone", 30);
  const dryUnderSky = await rest();
  const noSky = await req("delete", { id: "@world", component: "sky" });
  await until("The sky is taken down.", async () => (await rest()).impl === null, { ms: 60000 }).catch(() => null);
  const dryNoSky = await rest();
  check("WA1 The construct's stars are hidden while the eye is under water; with the water gone they stay hidden under a sky that was authored meanwhile, and are back once that sky is removed.",
    wet?.ok && skyUp?.ok && dry?.ok && noSky?.ok && base0.stars === true && under.stars === false && dryUnderSky.stars === false && dryUnderSky.impl !== null && dryNoSky.stars === true,
    JSON.stringify({ under: under.stars, dryUnderSky: [dryUnderSky.stars, dryUnderSky.impl], dryNoSky: dryNoSky.stars, wet: wet?.ok ?? wet, dry: dry?.ok ?? dry }));

  const { real, gpuGone: gone, dropped, note } = await beyondGpuNoise(await evalJson(`window.__errs`), evalJson); gpuNote = note;
  check("RR The page reported no errors.", real.length === 0, JSON.stringify({ gpuGone: gone, dropped, real: real.slice(0, 4) }));
} catch (e) {
  check("The render-real test ran all the way to the end.", false, String((e as Error)?.stack ?? e).slice(0, 900));
}
try { agent?.close(); } catch { /* gone */ }
console.log(`[render-real-check] ${tally.passed} passed, ${tally.failed} failed${gpuNote}${tally.note()}`);
await bench.cleanup(tally.failed ? 1 : 0);
process.exit(tally.failed ? 1 : 0);
