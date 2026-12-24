// gate: lane=browser
// render-construct-check — the construct (a world with no sky on the default ground), drawn by the real client in headless
// Chromium (WebGL 2 off Windows, as render-real; split from it 12-08 to keep each under its budget):
//   GF  a floor laid flush on the default ground is drawn whole (the ground yields in depth); far off it fades as the ground does
//   CL  a sky removed from a world on the default ground leaves no sky: the scene at rest
//   EN  the construct's environment: its gradient with no sky, the sky's own under a basic one; the sky's share at 0 takes its diffuse, not its reflections
//   PG  a world made before the tiled ground (no stored tone curve) stands on the plain one under its sky
//   WA  the construct under water: its stars hidden, its ground wearing the water's fog
//   SU  a directional light is the sun: a turning thing turns it, and deleting it hands back the sun it found (no sky)
//   bun test/client/render-construct-check.ts   (SHOT_DIR=<dir> keeps the frames)
import fs from "node:fs";
import path from "node:path";
import { PNG } from "pngjs";
import { scratchBench, mkCheck } from "../harness/harness.ts";
import { until, WAIT_SCALE } from "../gate/wait.ts";
import { beyondGpuNoise } from "../harness/gpu-noise.ts";
import { pixelVerdict, liveVerdict, unseen, type Seen, type Verdict } from "./render-real-verdict.ts";

process.env.TRUST_NAMES = "1";
const WORLD = "render-construct", OWNER = "owner";
const WINDOWS = process.platform === "win32";
const bench = await scratchBench("render-construct", { worlds: [WORLD], owner: OWNER });
const { cdp, evalJson, BASE } = bench;
const { check, tally } = mkCheck();
const js = (body: string) => evalJson(`(async () => { ${body} })()`);
let gpuNote = "";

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
    // "keep full detail": this page draws on SwiftShader, slow enough that the governor sheds its rungs in ~20 s (render-real's reason)
    try { localStorage.setItem('ew-settings', JSON.stringify({ v: 1, set: { 'quality.fullDetail': true } })); } catch {}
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
  // these rows are about the scene's own plain lights, so the world is one from before the founding light: no key light, no ambient colour
  const bared = await js(`const { sendRequest } = await import('/lib/net.js'); return [await sendRequest('delete', { id: 'key-light' }), await sendRequest('set', { id: '@world', component: 'environment', value: { tonemapMode: 'neutral' } })].map((r) => r.ok);`);
  check("(setup) The founding light is taken away, and the scene's plain lights light the world.", bared?.every?.((x: any) => x === true), JSON.stringify(bared));
  const noon = await js(`return await (await import('/lib/net.js')).sendRequest('set', { id: '@world', component: 'sky', value: { hours: 12, rate: 0, weather: 'clear' }, merge: true });`);
  check("(setup) The test world's sky is set to a clear noon.", noon?.ok, JSON.stringify(noon));
  // the world boots with no sky (the construct), so noon is a whole sky build; it owns what enters the scene while it builds
  await until("The noon sky has been built.", () => js("const k = await import('/lib/sky/sky.js'); return !!k.skyImpl() && !k.skyBusy();").catch(() => false), { ms: 120000 });
  // N real frames, then until nothing new has been made for 30 more (a program links when a draw first needs it), with the
  // warm queue, the work lanes and the sky idle: warm work waits on downloads, so it can start well after a quiet stretch
  const FRAME_MS = Math.round(10000 * WAIT_SCALE);
  // after a section's first shot has compiled what it draws, a few frames and a short quiet stretch are enough
  const settle = async (what: string, min: number, quiet = 30) => {
    await js(`const g = globalThis, [w, l, k] = await Promise.all([import('/lib/render/warmqueue.js'), import('/lib/render/loadwork.js'), import('/lib/sky/sky.js')]);
      g.__busy = () => { const s = w.warmStats(); return s.pending > 0 || s.running || l.laneBusy() || k.skyBusy(); };
      g.__s = { f0: g.__frames, last: g.__made.gl + g.__made.gpu, quiet: g.__frames }; return true;`);
    for (;;) {
      const r = await js(`const g = globalThis, s = g.__s, made = () => g.__made.gl + g.__made.gpu;
        for (let i = 0; i < 10; i++) {
          await Promise.race([new Promise((r) => requestAnimationFrame(r)), new Promise((_, no) => setTimeout(() => no(new Error('the page drew no frame for ${FRAME_MS / 1000} seconds.')), ${FRAME_MS}))]);
          if (made() !== s.last || g.__busy()) { s.last = made(); s.quiet = g.__frames; } }
        const n = g.__frames - s.f0; return n > 3000 ? 'the page was still compiling shaders or warming up after 3000 frames.' : n >= ${min} && g.__frames - s.quiet >= ${quiet} ? n : null;`).catch((e) => String((e as Error)?.message ?? e));
      if (typeof r === "string") throw new Error(`Waiting for ${what} to settle: ${r}`);
      if (r !== null) return r;
    }
  };
  const fallback = () => js(`const be = (await import('/lib/core.js')).renderer.backend; return be.isWebGLBackend ? null : (be.device?.adapterInfo?.isFallbackAdapter ?? be.adapter?.info?.isFallbackAdapter ?? be.adapter?.isFallbackAdapter ?? null);`).catch(() => null);

  const fb = await fallback();

  // ---- GF: a red floor laid flush on the default ground (the same height, another mesh), 6 m to my other side, seen
  // from 3 m up and 7 m back. Two coplanar meshes fight for every pixel unless one yields: the ground does ----
  const gf = await js(`const { THREE, scene, renderer, camera, ground } = await import('/lib/core.js'), c = await import('/lib/player/controller.js'), { captureFrom } = await import('/lib/render/capture.js');
    const S = c.myState.pos.clone().add(new THREE.Vector3(-8, 0, 0)); S.y = ground.position.y;
    const floor = new THREE.Mesh(new THREE.PlaneGeometry(6, 6).rotateX(-Math.PI / 2), new THREE.MeshBasicNodeMaterial({ color: 0xff0000, fog: false }));
    floor.position.copy(S); scene.add(floor); globalThis.__gf = floor; await renderer.compileAsync(floor, camera, scene);   // linked first: a slow machine shot the ground before the floor's program was there
    for (let i = 0; i < 3; i++) await new Promise((r) => requestAnimationFrame(r));
    let url = null, error = null; try { url = captureFrom(S.clone().add(new THREE.Vector3(0, 3, 7)), S); } catch (e) { error = e.message; }
    const W = renderer.domElement.width, H = renderer.domElement.height, at = [];
    for (let i = -2; i <= 2; i++) for (let j = -2; j <= 2; j++) { const p = S.clone().add(new THREE.Vector3(i, 0, j)).project(camera); at.push([(p.x + 1) / 2 * W, (1 - p.y) / 2 * H]); }
    scene.remove(floor); return { url, error, at, gone: !!(globalThis.__gpuLost?.fired || renderer._isDeviceLost), groundVisible: ground.visible };`);
  { const img = gf.url ? shot(gf.url, "gf-flush") : null, cols = img ? gf.at.map(([x, y]: number[]) => patch(img, x, y)) : [], sGf: Seen = { windows: WINDOWS, gpuGone: gf.gone, fallback: fb, ref: cols[12] ?? null };
    row("GF1", "A floor laid flush on the default ground is drawn whole: all 25 spots across it are the floor's red, with no ground showing through.",
      pixelVerdict(gf.groundVisible && cols.length === 25 && cols.every((c: number[]) => is(c, "red")), sGf), unseen(sGf), JSON.stringify({ error: gf.error, groundVisible: gf.groundVisible, cols })); }

  // ---- GF2: the same floor, 40 m off under the noon sky, in the ground's own material (no tile lines out there): the ground
  // and everything on it fade by one curve, the scene's fog, so the floor reads as the ground beside it at that distance ----
  const gf2 = await js(`const { THREE, scene, renderer, camera, ground, GROUND_LOOK } = await import('/lib/core.js'), c = await import('/lib/player/controller.js'), { captureFrom } = await import('/lib/render/capture.js');
    const E = c.myState.pos.clone().add(new THREE.Vector3(0, 0, 0)); E.y = ground.position.y + 1.7; const S = E.clone().add(new THREE.Vector3(0, 0, -40)); S.y = ground.position.y;
    const floor = new THREE.Mesh(new THREE.PlaneGeometry(6, 6).rotateX(-Math.PI / 2), new THREE.MeshStandardNodeMaterial({ color: GROUND_LOOK.base, roughness: 0.95, metalness: 0 }));
    const S2 = S.clone().add(new THREE.Vector3(28, 0, 0)), floor2 = floor.clone(); floor2.position.copy(S2);   // ~35° off the view's axis
    floor.position.copy(S); scene.add(floor, floor2);
    for (let i = 0; i < 20; i++) await new Promise((r) => requestAnimationFrame(r));
    let url = null, error = null; try { url = captureFrom(E, S); } catch (e) { error = e.message; }
    const W = renderer.domElement.width, H = renderer.domElement.height, pr = (v) => { const p = v.clone().project(camera); return [(p.x + 1) / 2 * W, (1 - p.y) / 2 * H]; };
    scene.remove(floor, floor2); return { url, error, floor: pr(S), ground: pr(S.clone().add(new THREE.Vector3(7, 0, 0))), floor2: pr(S2), ground2: pr(S2.clone().add(new THREE.Vector3(-6, 0, 0))), gone: !!(globalThis.__gpuLost?.fired || renderer._isDeviceLost) };`);
  { const img = gf2.url ? shot(gf2.url, "gf2-far") : null, at = (k: string) => (img ? patch(img, gf2[k][0], gf2[k][1]) : null);
    const apart = (a: number[] | null, b: number[] | null) => (a && b ? Math.max(...a.map((v: number, i: number) => Math.abs(v - b[i]))) : NaN);
    const F = at("floor"), G = at("ground"), F2 = at("floor2"), G2 = at("ground2"), dist = apart(F, G), dist2 = apart(F2, G2), s2: Seen = { windows: WINDOWS, gpuGone: gf2.gone, fallback: fb, ref: G };
    row("GF2", "40 m off under the noon sky, a floor in the ground's own material reads as the ground beside it, on the view's axis and ~35° off it (one fog for both, by view depth as three's: within 3 levels per channel).",
      pixelVerdict(dist <= 3 && dist2 <= 3, s2), unseen(s2), JSON.stringify({ error: gf2.error, floor: F, ground: G, dist, floor2: F2, ground2: G2, dist2 })); }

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
  // And it leaves with the construct: the basic sky paints itself in its place ----
  const near3 = (a: number[], b: number[]) => a.every((v, i) => Math.abs(v - b[i]) <= 0.012 + 0.2 * b[i]);
  check("EN1 With no sky the environment is the construct's gradient: overhead, horizon and underfoot each read as core.js REST.env says.",
    Array.isArray(after.envNow) && near3(after.envNow[0], after.want.top) && near3(after.envNow[1], after.want.horizon) && near3(after.envNow[2], after.want.bottom), JSON.stringify({ read: after.envNow, want: after.want }));
  const basic = await js(`return await (await import('/lib/net.js')).sendRequest('sky', { hours: 12, rate: 0, clouds: 'clear', system: 'skymesh' });`);
  await until("The basic sky is drawn.", async () => (await rest()).impl === "skymesh", { ms: 60000 }).catch(() => null);
  const underBasic = await rest();
  // the sky is what metal reflects under it: blue overhead, bright at the horizon, neither over 1, and the ground's return below.
  // Not which of the two is brighter: three's SkyMesh has clouds that drift, and one may stand over the point read overhead
  { const [up, level, down] = underBasic.envNow ?? [];
    check("EN2 The basic sky is painted into the environment in the construct's place: blue overhead, bright at the horizon, no channel over 1, dim underfoot.",
      basic?.ok && underBasic.impl === "skymesh" && !!up && up[2] > up[0] * 1.2 && Math.max(...up, ...level) <= 1.01 && Math.max(...level) > 0.5 && lum(down) > 0.02 && lum(down) < 0.5 * lum(level), JSON.stringify({ impl: underBasic.impl, read: underBasic.envNow })); }
  // EN5: a world's own sky colour is what its metal reflects, and night darkens it there too; then the sky's own colours again
  { const send = (a: string) => js(`return await (await import('/lib/net.js')).sendRequest('sky', { rate: 0, clouds: 'clear', system: 'skymesh', ${a} });`), pink = "color: { stops: [{ at: 0, color: 0xff7ab8 }, { at: 1, color: 0x4a2a8a }] }";
    const env = async (what: string, ok: (e: number[][]) => boolean) => { let e: any = null; await until(what, async () => { e = (await rest()).envNow; return Array.isArray(e) && ok(e); }, { ms: 30000 }).catch(() => null); return e; };
    await send(`hours: 12, ${pink}`); const noon = await env("The pink sky is reflected.", ([, l]) => l[0] > l[2] * 1.5 && l[2] > l[1] * 1.3), [up, level] = noon ?? [[], []];
    await send(`hours: 0, ${pink}`); const night = await env("The pink sky is dark at midnight.", ([, l]) => l[0] < 0.1);
    await send("hours: 12"); await env("The blue sky is back.", ([u]) => u[2] > 0.5);
    check("EN5 A pink and violet sky.color is painted into the environment: pink level, violet overhead, a twentieth of it at midnight.",
      level[0] > level[2] * 1.5 && level[2] > level[1] * 1.3 && up[2] > up[0] * 2 && !!night && night[1][0] < 0.1 && night[1][0] > 0, JSON.stringify({ noon, night })); }
  // ---- EN4: that image is only reflected. A mirror ball shows the sky; a rough box, on its shaded side and on top, is what it
  // is with a black environment, to a level: the hemisphere is this sky's light on it, and a world lit so keeps its look ----
  const en4 = (name: string, black: boolean) => js(`const { THREE, scene, renderer, camera } = await import('/lib/core.js'), c = await import('/lib/player/controller.js'), { captureFrom } = await import('/lib/render/capture.js'), B = await import('/lib/sky/sky_baked.js'), g = globalThis;
    const S = c.myState.pos.clone().add(new THREE.Vector3(-8, 0, -8)); S.y = 0;
    if (!g.__en4) { const M = (p) => new THREE.MeshStandardNodeMaterial(p), box = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), M({ color: 0x808080, roughness: 0.8 })), ball = new THREE.Mesh(new THREE.SphereGeometry(0.5, 48, 24), M({ color: 0xffffff, roughness: 0.05, metalness: 1 }));
      box.position.set(S.x, 0.5, S.z); ball.position.set(S.x + 1.6, 0.5, S.z); scene.add(box, ball); g.__en4 = [box, ball]; }
    if (${black}) B.paintEnvironment([0, 0, 0], [0, 0, 0], [0, 0, 0]);
    for (let i = 0; i < 30; i++) await new Promise((r) => requestAnimationFrame(r));
    let url = null, error = null; try { url = captureFrom(new THREE.Vector3(S.x, 1.6, S.z + 4), new THREE.Vector3(S.x + 0.8, 0.5, S.z)); } catch (e) { error = e.message; }
    const W = renderer.domElement.width, H = renderer.domElement.height, pr = (x, y, z) => { const p = new THREE.Vector3(x, y, z).project(camera); return [(p.x + 1) / 2 * W, (1 - p.y) / 2 * H]; };
    const at = { side: pr(S.x, 0.5, S.z + 0.5), top: pr(S.x, 1, S.z + 0.1), ball: pr(S.x + 1.6, 0.8, S.z + 0.4) };
    if (${black}) { scene.remove(...g.__en4); delete g.__en4; } return { url, error, at, gone: !!globalThis.__gpuLost?.fired };`)
    .then((r: any) => { const img = r.url ? shot(r.url, name) : null, c = (k: string) => (img ? patch(img, r.at[k][0], r.at[k][1]) : [NaN, NaN, NaN]); return { error: r.error, gone: r.gone, side: c("side"), top: c("top"), ball: c("ball") }; });
  const lit4 = await en4("en4-sky", false), black4 = await en4("en4-black", true);
  { const off = (k: "side" | "top") => Math.max(...lit4[k].map((v, i) => Math.abs(v - black4[k][i]))), s4: Seen = { windows: WINDOWS, gpuGone: lit4.gone || black4.gone, fallback: fb, ref: lit4.top };
    row("EN4", "Under the basic sky a mirror ball shows the sky (black without its image), and a rough box is lit the same with it as without it, within a level.",
      pixelVerdict(lum(lit4.ball) > lum(black4.ball) + 60 && lum(lit4.top) > 40 && off("side") <= 1 && off("top") <= 1, s4), unseen(s4), JSON.stringify({ lit4, black4 })); }
  // ---- PG: under that sky, the same world with its founding's ground gone is a world made before the tiled ground, and
  // stands on the plain one, whatever its tone curve: a 2 m grid instead of metre tiles. Seen from straight above, between the lines of both ----
  const floorNow = (name: string) => js(`const { THREE, plainGroundShown } = await import('/lib/core.js'), c = await import('/lib/player/controller.js'), { captureFrom } = await import('/lib/render/capture.js');
    for (let i = 0; i < 20; i++) await new Promise((r) => requestAnimationFrame(r));
    const S = c.myState.pos, X = Math.round((S.x - 9) / 2) * 2 + 0.5, Z = Math.round((S.z - 9) / 2) * 2 + 0.5;
    let url = null, error = null; try { url = captureFrom(new THREE.Vector3(X, 1, Z + 0.001), new THREE.Vector3(X, 0, Z)); } catch (e) { error = e.message; }
    return { url, error, plain: plainGroundShown(), gone: !!globalThis.__gpuLost?.fired };`)
    .then((r: any) => { const img = r.url ? shot(r.url, name) : null; return { ...r, url: undefined, c: img ? patch(img, img.width / 2, img.height / 2) : null }; });
  const envWas = await js(`return (await import('/lib/state.js')).state.st.environment ?? null;`), groundWas = await js(`return (await import('/lib/state.js')).state.st.ground ?? null;`);
  const groundTo = (value: unknown) => js(`return await (await import('/lib/net.js')).sendRequest(${JSON.stringify(value === null ? "delete" : "set")}, ${JSON.stringify(value === null ? { id: "@world", component: "ground" } : { id: "@world", component: "ground", value })});`);
  const env = (value: unknown) => js(`return await (await import('/lib/net.js')).sendRequest(${JSON.stringify(value === null ? "delete" : "set")}, ${JSON.stringify(value === null ? { id: "@world", component: "environment" } : { id: "@world", component: "environment", value })});`);
  await env({ tonemapMode: "aces" }); await env(null); const tiled = await floorNow("pg-tiled");   // the curve picked, then cleared: the tiles stay. The same curve on both, so only the floor differs
  await groundTo(null); const plain = await floorNow("pg-plain"); if (groundWas) await groundTo(groundWas);
  if (envWas) await env(envWas);
  { const sPg: Seen = { windows: WINDOWS, gpuGone: tiled.gone || plain.gone, fallback: fb, ref: plain.c };
    row("PG2", "Under a sky on level ground, a world with no stored ground is drawn on the plain blue-grey one, brighter and bluer than the tiles a new world has and keeps when its tone curve is cleared.",
      pixelVerdict(plain.plain === true && tiled.plain === false && !!plain.c && !!tiled.c && plain.c[2] >= tiled.c[2] + 3 && lum(plain.c) > lum(tiled.c) + 1, sPg), unseen(sPg), JSON.stringify({ tiled, plain, envWas, groundWas })); }
  await js(`return await (await import('/lib/net.js')).sendRequest('delete', { id: '@world', component: 'sky' });`);
  await until("The basic sky is taken down.", async () => (await rest()).impl === null, { ms: 60000 }).catch(() => null);
  const base0 = await rest();
  const req = (verb: string, args: unknown) => js(`return await (await import('/lib/net.js')).sendRequest(${JSON.stringify(verb)}, ${JSON.stringify(args)});`);

  // ---- EN3: the sky's share of the ambient (Godot's mix: mix(colour × energy, the sky's ambient, share), where the sky's
  // ambient includes its image light's diffuse; only reflections stay outside). In the construct, a rough white box's face
  // turned from the sun is lit by ambient alone; at share 0 with no colour it goes dark. A mirror ball's reflection of the
  // same environment stays. (Headless, only the construct paints an image light: the detailed sky's bake is over
  // SwiftShader's shader budget and the basic sky writes none.) ----
  const en3 = (name: string) => js(`const { THREE, scene, renderer, camera } = await import('/lib/core.js'), c = await import('/lib/player/controller.js'), { captureFrom } = await import('/lib/render/capture.js'), g = globalThis;
    if (!g.__en3) { const S = c.myState.pos.clone().add(new THREE.Vector3(-6, 0, -6)); S.y = 0;
      const box = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardNodeMaterial({ color: 0xffffff, roughness: 1, metalness: 0 })); box.position.set(S.x, 0.5, S.z);
      const ball = new THREE.Mesh(new THREE.SphereGeometry(0.4, 48, 24), new THREE.MeshStandardNodeMaterial({ color: 0xffffff, roughness: 0.05, metalness: 1 })); ball.position.set(S.x, 0.5, S.z - 1.6);
      const rough = new THREE.Mesh(new THREE.SphereGeometry(0.4, 48, 24), new THREE.MeshStandardNodeMaterial({ color: 0xffffff, roughness: 0.6, metalness: 1 })); rough.position.set(S.x, 0.5, S.z + 1.6);
      scene.add(box, ball, rough); g.__en3 = { S, box, ball, rough }; for (let i = 0; i < 60; i++) await new Promise((r) => requestAnimationFrame(r)); }
    for (let i = 0; i < 20; i++) await new Promise((r) => requestAnimationFrame(r));
    const { S, box, ball } = g.__en3, eye = new THREE.Vector3(S.x - 4.5, 0.8, S.z);   // the box's -x face: away from the rest sun (core.js REST.sunAt +x)
    let url = null, error = null; try { url = captureFrom(eye, new THREE.Vector3(S.x, 0.5, S.z)); } catch (e) { error = e.message; }
    const W = renderer.domElement.width, H = renderer.domElement.height, pr = (v) => { const p = v.clone().project(camera); return [(p.x + 1) / 2 * W, (1 - p.y) / 2 * H]; };
    return { url, error, face: pr(new THREE.Vector3(S.x - 0.5, 0.5, S.z)), ball: pr(new THREE.Vector3(S.x - 0.25, 0.6, S.z - 1.6)), rough: pr(new THREE.Vector3(S.x - 0.3, 0.5, S.z + 1.6)), gone: !!(globalThis.__gpuLost?.fired || renderer._isDeviceLost) };`)
    .then((r: any) => { const img = r.url ? shot(r.url, name) : null; return { ...r, url: undefined, faceL: img ? lum(patch(img, r.face[0], r.face[1])) : NaN, ballL: img ? lum(patch(img, r.ball[0], r.ball[1])) : NaN, roughL: img ? lum(patch(img, r.rough[0], r.rough[1])) : NaN, ref: img ? patch(img, r.ball[0], r.ball[1]) : null }; });
  const en3a = await en3("en3-share1");
  const share0 = await req("set", { id: "@world", component: "environment", value: { ambientLightSkyContribution: 0 }, merge: true });
  const en3b = await en3("en3-share0");
  await req("delete", { id: "@world", component: "environment" });
  await js(`const g = globalThis, { scene } = await import('/lib/core.js'); scene.remove(g.__en3.box, g.__en3.ball, g.__en3.rough); delete g.__en3; return true;`);
  { const s3: Seen = { windows: WINDOWS, gpuGone: en3a.gone || en3b.gone, fallback: fb, ref: en3a.ref };
    row("EN3", "In the construct, the sky's share of the ambient at 0 (no colour) takes the image light's diffuse with it: a white box's face turned from the sun drops under a quarter of its brightness, while a mirror ball's and a rough metal ball's reflections stay within 8 % (reflections, multiscatter included, are not ambient).",
      pixelVerdict(share0?.ok && en3a.faceL > 8 && en3b.faceL < 0.25 * en3a.faceL && Math.abs(en3b.ballL - en3a.ballL) <= 0.08 * en3a.ballL + 2 && en3a.roughL > 8 && Math.abs(en3b.roughL - en3a.roughL) <= 0.08 * en3a.roughL + 2, s3), unseen(s3), JSON.stringify({ en3a, en3b })); }

  // ---- WA: the construct under water. Deep level water over the default ground, the body on the floor, so the eye is
  // under the surface. The construct's dome is hidden with the rest of the sky there (it would draw stars where water is),
  // and what brings it back is the water going AND no sky being up. The ground wears the water's fog over its own haze. ----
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
  const sWa: Seen = { windows: WINDOWS, gpuGone: wa.gone || dry0.gone, fallback: fb, ref: wa.behindC };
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

  // SU: a directional light is the sun (render/worldlook.js, shared/zone.js lookOf), through main's own frame (the sky, then the look):
  // a turning thing turns it, and deleting the light hands back the sun it found, here with no sky to rewrite it (cold read B1)
  const sunNow = () => js(`const { sun } = await import('/lib/core.js'); for (let i = 0; i < 3; i++) await new Promise((r) => requestAnimationFrame(r));
    return { d: sun.position.clone().normalize().toArray(), len: sun.position.length(), i: sun.intensity, c: sun.color.getHex() };`);
  const su0 = await sunNow();
  const made = await req("create", { id: "$sun", components: { light: { kind: "directional", color: 0xffffff, intensity: 2 }, transform: { pos: [0, 5, 0], q: [-0.3826834, 0, 0, 0.9238795] },
    motion: { type: "spin", axis: [0, 1, 0], degPerSec: 90 } } });
  const sunId = made?.ids?.$sun ?? made?.ids?.["$sun"];
  await until("The directional light is the sun.", async () => (await sunNow()).i === 2, { ms: 30000 }).catch(() => null);
  const angle = (a: any, b: any) => Math.acos(Math.min(1, a.d[0] * b.d[0] + a.d[1] * b.d[1] + a.d[2] * b.d[2])) * 180 / Math.PI;
  const su1 = await sunNow(); let su2 = su1;
  await until("The sun turns with its thing.", async () => angle(su1, su2 = await sunNow()) > 15, { ms: 20000 }).catch(() => null);
  const turned = angle(su1, su2);
  check("SU1 A spinning directional light is the sun and turns it: its intensity, 60 m out along its +Z, which moves as the thing spins (90°/s: more than 15° within 20 s).",
    made?.ok && su1.i === 2 && Math.abs(su1.len - 60) < 1e-3 && turned > 15, JSON.stringify({ made: made?.ok ?? made, sunId, su1, su2, turned }));
  const gone3 = await req("delete", { id: sunId });
  await until("The sun is handed back.", async () => (await sunNow()).i !== 2, { ms: 30000 }).catch(() => null);
  const su3 = await sunNow();
  check("SU2 …deleted, with no sky to rewrite it, the sun is the one it found: the same colour, intensity and direction.",
    gone3?.ok && su3.i === su0.i && su3.c === su0.c && su3.d.every((v, k) => Math.abs(v - su0.d[k]) < 1e-6), JSON.stringify({ gone: gone3?.ok ?? gone3, su0, su3 }));

  const { real, gpuGone: gone, dropped, note } = await beyondGpuNoise(await evalJson(`window.__errs`), evalJson); gpuNote = note;
  check("RR The page reported no errors.", real.length === 0, JSON.stringify({ gpuGone: gone, dropped, real: real.slice(0, 4) }));
} catch (e) {
  check("The render-construct test ran all the way to the end.", false, String((e as Error)?.stack ?? e).slice(0, 900));
}
console.log(`[render-construct-check] ${tally.passed} passed, ${tally.failed} failed${gpuNote}${tally.note()}`);
await bench.cleanup(tally.failed ? 1 : 0);
process.exit(tally.failed ? 1 : 0);
