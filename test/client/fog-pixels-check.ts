// gate: lane=browser os=linux
// fog-pixels — the world's fog layer (environment.fogHeight, fogHeightDensity; client/lib/render/air-fog.js, sky/sky-fog.js) as
// pixels, on the client's own renderer in headless Chromium (WebGL 2: its WebGPU device is lost at once). The world is the
// construct (no sky). The fog is white, the tone curve linear and the things black and unlit, so a pixel's linear value IS
// the share the fog took from it, and is held to the law: 1 − exp(−density × the metres of the view inside the layer).
//   bun test/client/fog-pixels-check.ts
import { scratchBench, mkCheck } from "../harness/harness.ts";
import { until } from "../gate/wait.ts";

const WORLD = "fog-pixels", bench = await scratchBench("fog-pixels", { worlds: [WORLD] });
const { cdp, evalJson, BASE } = bench, { check, tally } = mkCheck();
const js = (body: string) => evalJson(`(async () => { ${body} })()`);
const near = (a: number, b: number, e = 0.02) => Math.abs(a - b) <= e;
const share = (k: number, metres: number) => 1 - Math.exp(-k * metres);
try {
  await cdp.send("Emulation.setDeviceMetricsOverride", { width: 320, height: 180, deviceScaleFactor: 1, mobile: false });
  await cdp.send("Page.navigate", { url: `${BASE}/?world=${WORLD}&spectate=1&name=fp&webgl=1` });
  await until("the client's capture path", () => evalJson("import('/lib/render/capture.js').then(() => true, () => false)").catch(() => false), { ms: 60000 });
  await until("the world hydrated and booted", () => js("return (await import('/lib/state.js')).state.hydrated && (await import('/lib/boot.js')).bootDone();"), { ms: 60000 });
  await js(`const { THREE, scene, camera, renderer, ground } = await import('/lib/core.js'), g = globalThis;
    const box = (x, y, z, s = 1) => { const m = new THREE.Mesh(new THREE.BoxGeometry(s, s, s), new THREE.MeshBasicNodeMaterial({ color: 0x000000 })); m.position.set(x, y, z); scene.add(m); return m; };
    g.__box = box; g.__at = (o) => { const p = o.clone().project(camera); return [(p.x + 1) / 2, (1 - p.y) / 2]; };
    // draw from eye to at, and read the linear value under each named world point (or direction from the eye)
    g.__read = async (eye, at, points, frames = 8) => { const { captureFrom, prepareCapture } = await import('/lib/render/capture.js'), V = (a) => new THREE.Vector3(...a);
      for (let i = 0; i < frames; i++) await new Promise((r) => requestAnimationFrame(r));
      if (frames) { camera.position.set(...eye); camera.lookAt(V(at)); await prepareCapture(); }   // a program still linking leaves its thing out of the picture
      camera.position.set(...eye); (await import('/lib/realize/water-volumes.js')).updateWaterView();   // the page's own camera wanders between frames, under water too
      const url = captureFrom(V(eye), V(at)), im = new Image(); const uv = Object.fromEntries(Object.entries(points).map(([k, p]) => [k, g.__at(V(p))])); im.src = url; await im.decode();
      const c = document.createElement('canvas'); c.width = im.width; c.height = im.height; const x = c.getContext('2d', { willReadFrequently: true }); x.drawImage(im, 0, 0);
      const lin = (v) => { v /= 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };
      return Object.fromEntries(Object.entries(uv).map(([k, [u, v]]) => { const d = x.getImageData(Math.round(u * im.width) - 1, Math.round(v * im.height) - 1, 3, 3).data; let t = 0; for (let i = 0; i < 36; i += 4) t += lin(d[i]); return [k, +(t / 9).toFixed(4)]; })); };
    g.__env = async (e) => (await import('/lib/sky/sky.js')).applyEnvironment({ tonemapMode: 'linear', fogDensity: 0, fogLightColor: 0xffffff, ...e }); return true;`);
  const s0 = await js(`const { scene } = await import('/lib/core.js'), node = scene.fogNode, dome = scene.children.some((c) => c.name === 'sky fog');
    await __env({ fogHeight: 3, fogHeightDensity: 0.1 }); const kept = !!node && scene.fogNode === node; await __env({}); return { kept, dome };`);
  check("FL1 a world's first layer comes on with the fog node the page began with (another rebuilds every program: 1 to 3 s in one go), and until then nothing is drawn over the sky", s0.kept && !s0.dome, JSON.stringify(s0));

  // black boxes 2 m, 10 m and 40 m off at eye height in a layer 3 m deep; one stands above it
  const K = 0.1;
  const a = await js(`__near = __box(-0.9, 1.5, -2, 0.6); __mid = __box(1.5, 1.5, -10); __far = __box(-6, 1.5, -40, 3); __high = __box(3.4, 6, -10, 1.6);
    await __env({ fogHeight: 3, fogHeightDensity: ${K} });
    return await __read([0, 1.5, 0], [0, 2.5, -10], { near: [-0.9, 1.5, -1.7], mid: [1.5, 1.5, -9.5], far: [-6, 1.5, -38.5], high: [3.4, 6, -9.2] });`);
  const dNear = Math.hypot(0.9, 1.7), dMid = Math.hypot(1.5, 9.5), dFar = Math.hypot(6, 38.5), dHigh = Math.hypot(3.4, 4.5, 9.2) * (1.5 / 4.5);
  check("FL2 inside the layer a thing is fogged by its distance: 2 m away hardly, 40 m away nearly gone, and one above the layer only for the part of the way that is in it",
    near(a.near, share(K, dNear)) && near(a.mid, share(K, dMid)) && near(a.far, share(K, dFar)) && near(a.high, share(K, dHigh)),
    JSON.stringify({ a, want: [dNear, dMid, dFar, dHigh].map((d) => +share(K, d).toFixed(4)) }));

  // (the software renderer draws no ground at all from an exactly level eye, layer or not: so the eye looks a little down)
  // the sky: hidden at the horizon, thin overhead; and the default ground is fogged as a thing lying on it is
  const b = await js(`__flat = __box(0, 0, -15, 6); __flat.scale.y = 0.001; __flat.position.y = 0.01; const { THREE, ground } = await import('/lib/core.js');
    const r = await __read([0, 1.5, 0], [0, 1.2, -10], { flat: [0, 0, -15], ground: [5, 0, -15] }), s = await __read([0, 1.5, 0], [0, 6, -10], { horizon: [30, 6, -100], up: [0, 61.5, -60] }); return { ...r, ...s };`);
  const slant = share(K, Math.hypot(1.5, 15));
  check("FL3 the default ground wears the layer as a thing on it does (the ground's own dark colour is all the difference)", near(b.flat, slant) && near(b.ground, slant, 0.03), JSON.stringify({ b, want: +slant.toFixed(4) }));
  check("FL4 the layer covers the sky at the horizon and thins towards overhead", b.horizon > 0.9 && near(b.up, share(K, 1.5 * Math.SQRT2), 0.03), JSON.stringify(b));

  // from above, straight down: Godot's fog_height, number for number
  const c = await js(`return await __read([0, 12, -14.5], [0, 0, -15], { flat: [0, 0, -15] });`);
  check("FL5 looking straight down on it the share is Godot's: 1 − exp(−depth × density)", near(c.flat, share(K, 3)), JSON.stringify({ c, want: +share(K, 3).toFixed(4) }));

  // water: its optics take the scene's fog over, and must keep the layer; under water there is none
  // the water's own fog is another node, so another program for everything: made ahead in a world that was dry, and worn when all are ready (__fogIs)
  await js(`const { renderer, scene } = await import('/lib/core.js'), VV = await import('/lib/realize/water-volumes.js'), N = renderer._nodes, make = N._createNodeBuilder; globalThis.__late = [];
    N._createNodeBuilder = function (o, m) { if (renderer._currentRenderContext && o.scene === scene && __known.has(o.object)) __late.push((m.name || m.type) + ' on ' + (o.object.name || o.object.type)); return make.call(this, o, m); };
    globalThis.__known = new Set(); scene.traverseVisible((o) => { if (o.isMesh || o.isSprite) __known.add(o); });
    globalThis.__fogIs = async (wet) => { for (let i = 0; i < 1500 && VV.waterDebug().enabled !== wet; i++) await new Promise((r) => requestAnimationFrame(r)); for (let i = 0; i < 6; i++) await new Promise((r) => requestAnimationFrame(r)); return VV.waterDebug().enabled === wet; }; return true;`);
  const poured = await js(`const { scene } = await import('/lib/core.js'), W = await import('/lib/water.js'), dry = scene.fogNode; W.applyWater({ size: 8, water: { level: 0.4 } }, () => -3); await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    const waited = scene.fogNode === dry; const worn = await __fogIs(true); return { waited, worn, late: [...new Set(__late.splice(0))], known: __known.size };`);
  check("FL8 the first water in a dry world: the shaders under its fog are made before it is worn, and nothing that stood there is built in a frame", poured.waited && poured.worn && poured.known > 4 && poured.late.length === 0, JSON.stringify(poured));
  const w = await js(`const W = await import('/lib/water.js');
    // (a small sheet: its waves would stand between the eye and the ground beyond it)
    const over = await __read([0, 1.5, 0], [0, 2.5, -10], { mid: [1.5, 1.5, -9.5], ground: [18, 0, -30] }, 20);
    // two frames with the eye held a metre under the surface: what the sky's part does, and a box 3 m off with the layer and without
    const { scene, camera } = await import('/lib/core.js'), VV = await import('/lib/realize/water-volumes.js'), Sk = await import('/lib/sky/sky.js'), sunk = __box(0, -1, -3);
    const down = async () => { for (let i = 0; i < 2; i++) { camera.position.set(0, -1, 0); VV.updateWaterView(); Sk.updateSky(performance.now(), 0); } const dome = scene.children.find((c) => c.name === 'sky fog').visible; const r = await __read([0, -1, 0], [0, -1.05, -3], { sunk: [0, -1, -2.5] }, 0); return { dome, ...r }; };
    const under = await down(); await __env({}); const plain = await down(); await __env({ fogHeight: 3, fogHeightDensity: ${K} }); scene.remove(sunk); camera.position.set(0, 1.5, 0); VV.updateWaterView();
    W.applyWater(null); await __fogIs(false); const gone = await __read([0, 1.5, 0], [0, 2.5, -10], { mid: [1.5, 1.5, -9.5] }, 20); return { over, under, plain, gone, node: !!scene.fogNode };`);
  check("FL6 with water in the world the layer is still there, and still there when the water is taken away; under water there is none of it",
    near(w.over.mid, share(K, dMid)) && near(w.over.ground, share(K, Math.hypot(18, 30, 1.5)), 0.04) && near(w.gone.mid, share(K, dMid)) && w.under.dome === false && near(w.under.sunk, w.plain.sunk, 0.004) && w.plain.sunk > 0, JSON.stringify(w));

  const z = await js(`await __env({}); return await __read([0, 1.5, 0], [0, 2.5, -10], { mid: [1.5, 1.5, -9.5], high: [3.4, 6, -9.2] });`);
  check("FL7 with the layer taken away nothing is fogged by it", z.mid < 0.005 && z.high < 0.005, JSON.stringify(z));
  // poured, drained and poured again while the first pour's shaders are still being made: that job is over, though water is wanted once more. Taken up
  // again it put the fog on with what it had skipped unmade, 18 programs in one frame of 2.5 s (12-26)
  const twice = await js(`const { renderer, scene } = await import('/lib/core.js'), W = await import('/lib/water.js'), VV = await import('/lib/realize/water-volumes.js'), compile = renderer.compileAsync, dry = scene.fogNode, jobs = [];
    const frames = async (n) => { for (let i = 0; i < n; i++) await new Promise((r) => requestAnimationFrame(r)); }, pour = (on) => { W.applyWater(on ? { size: 8, water: { level: 0.4 } } : null, () => -3); VV.updateWater(); }, till = async (f) => { for (let i = 0; i < 600 && !f(); i++) await frames(1); return f(); };
    renderer.compileAsync = (o, c, t, ...r) => { if (!t?.userData?.worldTwin) return compile.call(renderer, o, c, t, ...r); let go; const p = new Promise((q) => { go = q; }).then(() => compile.call(renderer, o, c, t, ...r)); jobs.push(go); return p; };
    try { pour(true); const first = await till(() => jobs.length > 0), one = jobs.length; pour(false); pour(true); for (const go of jobs.splice(0)) go(); const second = await till(() => jobs.length > 0); await frames(5); const early = scene.fogNode !== dry;
      renderer.compileAsync = compile; for (const go of jobs.splice(0)) go(); const worn = await __fogIs(true); W.applyWater(null); await __fogIs(false); return { first, one, second, early, worn }; } finally { renderer.compileAsync = compile; }`);
  check("FL10 water poured, drained and poured again: the fog waits for the last pour's shaders, not the first's", twice.first && twice.second && !twice.early && twice.worn, JSON.stringify(twice));
  // a world that has water is fogged by it from its first picture, by what the world says: its sheet is made later, and every program was then made again
  const born = await js(`const S = await import('/lib/state.js'), VV = await import('/lib/realize/water-volumes.js'), was = structuredClone(S.state.st); S.hydrate({ ...was, terrain: { size: 40, amp: 1, seed: 3 }, water: { level: -20 } }); VV.updateWater();
    const wet = VV.waterDebug().enabled; S.hydrate(was); VV.updateWater(); return { wet, dry: !VV.waterDebug().enabled };`);
  check("FL9 a world that has water wears its fog in the first frame after the world is known, and a dry one never does", born.wet && born.dry, JSON.stringify(born));
} catch (e: any) { check("the check ran to its end", false, String(e?.stack ?? e).slice(0, 500)); }
console.log(`[fog-pixels-check] ${tally.passed} passed, ${tally.failed} failed${tally.note()}`);
await bench.cleanup(tally.failed ? 1 : 0);
process.exit(tally.failed ? 1 : 0);
