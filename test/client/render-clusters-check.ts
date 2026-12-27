// gate: lane=browser timeout=480 os=linux
// render-clusters-check — the lamps past the light pool, drawn by the real client in headless Chromium (WebGL 2):
//   CL  a lamp lights a wall the same from the cluster grid as from a pool slot (a point lamp, a spot)
//       and an oval spot (oval-spot.js) with a picture on it (light.cookie), turned about its beam
//   SA  no program samples more textures than a 16-unit device has: a fully mapped PBR mesh, terrain, water and grass,
//       each lit by the sun's shadow, ten shadowed lamps (more than ultra has whole layers for), the grid and the world's ambient occlusion.
//       bounce light's unit is not in it. The table it prints is the count per kind; whoever adds one too many sees SA1
//       fail here and not a black material on a Quest (light-rig.js counts them, above its light pools)
//   bun test/client/render-clusters-check.ts   (SHOT_DIR=<dir> keeps the frames)
import fs from "node:fs";
import { PNG } from "pngjs";
import { scratchBench, mkCheck } from "../harness/harness.ts";
import { until } from "../gate/wait.ts";

process.env.TRUST_NAMES = "1";
const WORLD = "render-clusters", PICTURE_WORLD = "render-clusters-picture", OWNER = "owner", UNITS = 16;
const bench = await scratchBench("render-clusters", { worlds: [WORLD, PICTURE_WORLD], owner: OWNER });
const { cdp, evalJson, BASE } = bench;
const { check, tally } = mkCheck();
const js = (body: string) => evalJson(`(async () => { ${body} })()`);
const shot = (dataUrl: string, name: string) => {
  const png = Buffer.from(dataUrl.replace(/^data:image\/png;base64,/, ""), "base64");
  if (process.env.SHOT_DIR) fs.writeFileSync(`${process.env.SHOT_DIR}/${name}.png`, png);
  return PNG.sync.read(png);
};
const worst = (a: PNG, b: PNG) => { let m = 0, lit = 0; for (let i = 0; i < a.data.length; i += 4) for (let c = 0; c < 3; c++) { m = Math.max(m, Math.abs(a.data[i + c] - b.data[i + c])); lit = Math.max(lit, a.data[i + c]); } return { m, lit }; };
const SEED = `(() => {
  try { localStorage.setItem('ew-settings', JSON.stringify({ v: 1, set: { 'quality.fullDetail': true, 'shadows.sunResolution': 1024, 'shadows.spotResolution': 512 } })); } catch {}   // small maps: what is counted is textures, not texels
  const g = globalThis; g.__errs = []; addEventListener('error', (e) => g.__errs.push('error: ' + e.message));
  addEventListener('unhandledrejection', (e) => g.__errs.push('rejection: ' + (e.reason?.message ?? e.reason)));
  g.__progs = []; g.__frames = 0; const tick = () => { g.__frames++; requestAnimationFrame(tick); }; requestAnimationFrame(tick);
  const P = g.WebGL2RenderingContext && WebGL2RenderingContext.prototype, link = P && P.linkProgram;
  if (link) P.linkProgram = function (p) { g.__progs.push({ gl: this, p }); return link.call(this, p); };
  // samplers a linked program really reads (the linker drops unused ones): every sampler type's active uniforms, arrays by size
  g.__samplers = (from = 0) => g.__progs.slice(from).map(({ gl, p }) => { if (!gl.getProgramParameter(p, gl.LINK_STATUS)) return gl.isProgram(p) ? -1 : null; let n = 0;
    for (let i = 0, k = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS); i < k; i++) { const u = gl.getActiveUniform(p, i), t = u.type;
      if (t === 0x8B5E || t === 0x8B5F || t === 0x8B60 || t === 0x8B62 || t === 0x8DC1 || t === 0x8DC4 || t === 0x8DC5 || (t >= 0x8DCA && t <= 0x8DCF) || (t >= 0x8DD2 && t <= 0x8DD8)) n += u.size; }
    return n; }).filter((n) => n !== null);
})();`;
// One Runtime.evaluate has 60 s (harness.ts callMs), and CI draws a frame of this world in 0.25-0.4 s. So nothing here waits
// inside the page: it is asked, over and over, in short calls, and the world is drawn when a check needs a drawing,
// not at every frame (as a ?renderer page does). The lamps, the sky and the loads run on undrawn frames as on any other.
const MODULES = { core: "core.js", net: "net.js", rig: "render/light-rig.js", features: "render/light-features.js", loop: "render/frame-loop.js", render: "render/render.js", capture: "render/capture.js",
  materials: "render/materials.js", shadows: "render/shadow-cache.js", prewarm: "render/shader-prewarm.js", queue: "render/warm-queue.js", work: "render/load-work.js", sky: "sky/sky.js", cookies: "render/cookies.js", me: "player/controller.js" };
// loaded once, onto the page: import() of a module already there still cost several frames each on a busy page
const HANDS = `const g = globalThis, m = g.__m = Object.fromEntries(await Promise.all(Object.entries(${JSON.stringify(MODULES)}).map(async ([k, f]) => [k, await import('/lib/' + f)])));
  g.__busy = () => { const s = m.queue.warmStats(); return s.pending > 0 || s.running || m.work.laneBusy() || m.sky.skyBusy(); };
  g.__drawing = (on) => m.loop.setSystemEnabled('render', on);
  // one drawing in the still's scope (capture.js): every program it needs is linked before it is drawn, none put off to a later frame
  g.__draw = () => { m.shadows.armShadowCache(performance.now()); m.prewarm.showUnmade(); const s = g.__syncGate; s?.oneShot ? s.oneShot(m.render.renderWorld) : m.render.renderWorld(); };
  g.__drawing(false); return true;`;
/** `n` more of the page's frames. */
const frames = async (what: string, n: number) => { const to = await js(`return globalThis.__frames + ${n};`); await until(what, () => js(`return globalThis.__frames >= ${to};`), { ms: 60000 }); };
/** Nothing is loading or compiling, and drawing the world links nothing more, neither as a still nor as two of the client's own frames. */
const settle = async (what: string) => {
  for (let pass = 1; pass <= 12; pass++) {
    const n = await js("return globalThis.__progs.length;");
    await frames(`${what}: the page's frames run`, 3);
    await until(`${what}: nothing is loading or compiling`, () => js("return !globalThis.__busy();"), { ms: 60000 });
    await js("globalThis.__draw(); return true;");
    await js("globalThis.__drawing(true); return true;"); await frames(`${what}: the client draws`, 3); await js("globalThis.__drawing(false); return true;");
    if (pass > 1 && await js(`return globalThis.__progs.length === ${n} && !globalThis.__busy();`)) return;
  }
  throw new Error(`Waiting for ${what} to settle: still linking programs after 12 drawings`);
};
const open = async (query: string, world = WORLD) => {
  await cdp.send("Page.navigate", { url: `${BASE}/?world=${world}&name=${OWNER}&webgl=1&texunits=${UNITS}${query}` });
  await until("The test page has joined the test world.", () => js("return globalThis.__ewEngineUp === true && (await import('/lib/net.js')).replicaActive() && (await import('/lib/state.js')).state.hydrated;").catch(() => false), { ms: 60000 });
  await until("The client has finished loading the world.", () => js("return (await import('/lib/boot.js')).bootDone();").catch(() => false), { ms: 120000 });
  await js(HANDS);
};
// what stands in the picture for a tier's count: the sun, `casters` shadow-asking lamps, two shadow-asking spots, lamps past the pool
const LAMPS = `const { rig, me } = globalThis.__m, at = me.myState.pos.clone();
  for (let i = 0; i < 8; i++) rig.requestLight('sa:p' + i, { authored: true, shadows: true, intensity: 14, range: 8, pos: [at.x + (i % 4) * 2 - 3, at.y + 2.5, at.z - 4 - Math.floor(i / 4) * 2] });
  for (let i = 0; i < 2; i++) rig.requestLight('sa:s' + i, { authored: true, shadows: true, intensity: 30, range: 10, pos: [at.x + i * 3 - 1.5, at.y + 4, at.z - 5], q: [-0.7071, 0, 0, 0.7071], spot: { angle: 0.6, inner: 0.4 } });
  for (let i = 0; i < 12; i++) rig.requestLight('sa:g' + i, { authored: true, intensity: 10, range: 6, pos: [at.x + (i % 6) * 2 - 5, at.y + 2, at.z - 9 - Math.floor(i / 6) * 2] });`;

const PBR = `const { core: { THREE, scene }, me, materials: M } = globalThis.__m, at = me.myState.pos;
    const tex = (v) => { const t = new THREE.DataTexture(new Uint8Array([v, v, v, 255]), 1, 1); t.needsUpdate = true; return t; };
    const m = new THREE.MeshStandardNodeMaterial({ map: tex(200), normalMap: tex(128), roughnessMap: tex(150), metalnessMap: tex(150), aoMap: tex(255), emissiveMap: tex(10), emissive: 0xffffff });
    const mesh = new THREE.Mesh(new THREE.SphereGeometry(1, 32, 20), m); mesh.position.set(at.x, at.y + 1, at.z - 5); mesh.castShadow = true;
    const g = new THREE.Group(); g.add(mesh); M.prepareObject(g); mesh.receiveShadow = true; scene.add(g);`;

try {
  await cdp.send("Page.addScriptToEvaluateOnNewDocument", { source: SEED });
  await cdp.send("Emulation.setDeviceMetricsOverride", { width: 480, height: 270, deviceScaleFactor: 1, mobile: false });
  await open("&slots=4&tier=ultra");
  await settle("the empty world");

  // ---- CL: one lamp 2 m from a grey wall, 60 m from spawn (nothing else lights it but the scene's rest lights). Lit from a
  // pool slot, then from the grid (four important lamps far under the floor take the pool), then the same for a spot.
  // One photo a call, each once its lamp is lit the way it asks. The lamp's gain then has 150 ms of frames to fill (light-rig.js HANDOVER_MS).
  type Lamp = { name: string; spec: string; features?: string[] };
  const lit = async (lamps: Lamp[]) => {
    await js(`const { core: { THREE, scene }, rig, me, capture: { captureFrom }, materials: M } = globalThis.__m;
    const at = me.myState.pos.clone().add(new THREE.Vector3(60, 0, 0)), g = new THREE.Group();
    const wall = new THREE.Mesh(new THREE.BoxGeometry(8, 5, 0.3), new THREE.MeshStandardNodeMaterial({ color: 0x9a9a9a, roughness: 0.6 })); wall.position.set(at.x, at.y + 2.5, at.z - 3);
    const ball = new THREE.Mesh(new THREE.SphereGeometry(0.5, 32, 20), new THREE.MeshStandardNodeMaterial({ color: 0xffffff, metalness: 1, roughness: 0.3 })); ball.position.set(at.x + 1.5, at.y + 1, at.z - 2);
    g.add(wall, ball); M.prepareObject(g); scene.add(g); EW.me().root.visible = false;
    const eye = new THREE.Vector3(at.x, at.y + 2, at.z + 5), look = new THREE.Vector3(at.x, at.y + 2, at.z - 3);
    const fill = (on) => { for (let i = 0; i < 4; i++) on ? rig.requestLight('cl:fill' + i, { authored: true, keep: true, intensity: 1, range: 1, pos: [at.x + i, at.y - 80, at.z] }) : rig.releaseLight('cl:fill' + i);
      for (let i = 0; i < 2; i++) on ? rig.requestLight('cl:sfill' + i, { authored: true, keep: true, intensity: 1, range: 1, pos: [at.x + i, at.y - 80, at.z + 4], spot: { angle: 0.3, inner: 0.2 } }) : rig.releaseLight('cl:sfill' + i); };
    globalThis.__cl = { at, fill, photo: () => captureFrom(eye, look), done: () => { fill(false); scene.remove(g); } };
    globalThis.__cl.photo(); return true;`);   // the camera stands there from now on: the rig ranks its lamps by the view
    const photo = async (how: "pool" | "grid" | null, features: string[] = []) => {
      await until(`the lamp is lit by ${how ?? "nothing"}, with ${features.join(" and ") || "nothing else"} in the programs`, () => js(`const m = globalThis.__m; return m.rig.litBy('cl:lamp') === ${JSON.stringify(how)} && ${JSON.stringify(features)}.every((f) => m.features.lightFeatures.has(f)) && Object.values(m.cookies.cookieDebug().layers).every((l) => l.ready) && !globalThis.__busy();`), { ms: 60000 });
      const t = await js("return [performance.now(), globalThis.__frames];");
      await until("the lamp is at its full strength", () => js(`return performance.now() - ${t[0]} >= 300 && globalThis.__frames - ${t[1]} >= 5;`), { ms: 60000 });
      return js("return { how: globalThis.__m.rig.litBy('cl:lamp'), url: globalThis.__cl.photo(), grid: globalThis.__m.rig.rigDebug().clusters };");
    };
    const out: any = {};
    for (const { name, spec, features } of lamps) {
      await js(`const { at, fill } = globalThis.__cl; fill(false); globalThis.__m.rig.requestLight('cl:lamp', { authored: true, ...${spec} }); return true;`);
      out[name + "Pool"] = await photo("pool", features);
      await js("globalThis.__cl.fill(true); return true;"); out[name + "Grid"] = await photo("grid", features);
      await js("globalThis.__m.rig.releaseLight('cl:lamp'); return true;"); out.dark ??= await photo(null);
    }
    await js("globalThis.__cl.done(); return true;"); return out;
  };
  const same = (cl: any, kind: string, what = `a ${kind} lamp lights`, slack = 3) => {
    const pool = shot(cl[kind + "Pool"].url, `cl-${kind}-pool`), grid = shot(cl[kind + "Grid"].url, `cl-${kind}-grid`), dark = shot(cl.dark.url, "cl-dark"), d = worst(pool, grid), glow = worst(grid, dark);
    check(`CL1 ${what} the wall and the metal ball the same from the grid as from the pool (within ${slack} of 255)`,
      cl[kind + "Pool"].how === "pool" && cl[kind + "Grid"].how === "grid" && d.m <= slack && glow.m > 40,
      `lit by ${cl[kind + "Pool"].how} then ${cl[kind + "Grid"].how}; worst channel difference ${d.m}; the lamp adds up to ${glow.m} over the dark wall; grid ${JSON.stringify(cl[kind + "Grid"].grid)}`);
  };
  const cl = await lit([{ name: "point", spec: `{ intensity: 14, range: 7, color: 0xffb070, pos: [at.x - 1, at.y + 2.2, at.z - 1] }` },
    { name: "spot", spec: `{ intensity: 60, range: 9, color: 0x90c0ff, pos: [at.x + 1, at.y + 3.5, at.z + 1], q: [-0.2588, 0, 0, 0.9659], spot: { angle: 0.5, inner: 0.3 } }` }]);
  same(cl, "point"); same(cl, "spot");

  // ---- SA: the count per kind. Each kind is added in turn; the programs linked since then are that kind's. No picture is read here, so
  // it is drawn small and without my own body
  const size = (width: number, height: number) => cdp.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: false });
  await size(160, 90); await js("EW.me().root.visible = false; return true;");
  const table: Record<string, number> = {};
  const added = async (kind: string, body: string) => {
    const from = await js("return globalThis.__progs.length;");
    const r = await js(body); await settle(kind);
    const ns: number[] = await js(`return globalThis.__samplers(${from});`);
    table[kind] = ns.length ? Math.max(...ns) : -2;
    return { r, ns };
  };
  await js(`globalThis.__m.sky.applyEnvironment({ ssaoEnabled: true }); return true;`);
  const lamps = await added("lamps (the world's own programs relinked with every shadow)", `${LAMPS} return 'asked';`);
  const pbr = await added("a fully mapped PBR mesh", `${PBR} return true;`);
  const put = (component: string, value: unknown) => `const r = await globalThis.__m.net.sendRequest('set', { id: '@world', component: '${component}', value: ${JSON.stringify(value)} }); return r.ok ? true : JSON.stringify(r.refused);`;
  const sky = await added("a clear noon sky", put("sky", { hours: 12, rate: 0, weather: "clear" }));
  const terrain = await added("terrain", put("terrain", { size: 40 }));
  const water = await added("water", put("water", { level: 0.4 }));
  const grass = await added("grass", put("grass", { species: "grass", density: 0.1 })   /* a tuft: a whole field took a software renderer minutes a frame */);
  const drawsLit = ["pbr", "terrain", "water", "grass"];   // a lit material reads the sun's shadow, the lamps' and the grid on top of its own: more than 3. A depth or sky pass reads 0 to 3
  for (const [k, v] of Object.entries({ lamps, pbr, sky, terrain, water, grass })) check(`(setup) ${k} was added and linked programs${drawsLit.includes(k) ? ", its lit one among them" : ""}`,
    (v.r === true || k === "lamps") && v.ns.length > 0 && (!drawsLit.includes(k) || Math.max(...v.ns) > 3), `${JSON.stringify(v.r)}; ${v.ns.length} programs, samplers ${JSON.stringify(v.ns)}`);
  const casting = await js("return globalThis.__m.rig.rigDebug().shadows.wantsShadows.filter((w) => w.casting).length;");
  check("(setup) ultra with 16 units: ten lamps cast, and ambient occlusion is drawn", casting === 10 && await js("return /ao/.test(EW.post().passes);"), String(casting));
  const all: number[] = await js("return globalThis.__samplers(0);"), failed = all.filter((n) => n < 0).length, top = Math.max(...all);
  console.log(`SAMPLERS at ultra (sun shadow + ten shadowed lamps + grid + occlusion), ${UNITS} units: ${Object.entries(table).map(([k, v]) => `${k}: ${v}`).join("; ")}; most in any program ${top} of ${all.length} programs`);
  check(`SA1 no program samples more than ${UNITS} textures (ultra: every shadow the tier draws, and the grid)`, top <= UNITS && failed === 0 && pbr.ns.length > 0, `most ${top}; ${failed} failed to link; per kind ${JSON.stringify(table)}`);

  // ---- a picture a spot shines through (cookies.js), turned about its beam, in a world of its own: it takes a texture unit in every program
  const errs: string[] = await js("return globalThis.__errs;");   // this page's, before the next one replaces it
  await size(480, 270); await open("&slots=4&tier=ultra", PICTURE_WORLD); await settle("the second world");
  await js(`globalThis.__m.cookies.setCookieSource(async () => { const v = document.createElement('canvas'); v.width = v.height = 64; const g = v.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(8, 8, 20, 48); g.fillStyle = '#f00'; g.fillRect(28, 8, 28, 16); return v; });
    const { rig } = globalThis.__m;   // two shadowed spots, one with the picture
    for (let i = 0; i < 2; i++) rig.requestLight('ck:s' + i, { authored: true, shadows: true, intensity: 1, range: 1, pos: [i, -80, 0], spot: { angle: 0.6, inner: 0.4 }, cookie: i ? null : 'an F' }); return true;`); await settle("a lamp with a picture");
  same(await lit([{ name: "spot", features: ["cookies", "oval"], spec: `{ intensity: 60, range: 9, color: 0xffffff, cookie: 'an F', scale: [2, 0.8, 1], pos: [at.x + 1, at.y + 3.5, at.z + 1], q: [-0.2477, -0.0751, 0.2803, 0.9244], spot: { angle: 0.5, inner: 0.3 } }` }]), "spot", "an oval spot shining through a picture lights", 12);   // the picture's hard edges: the grid keeps the cone as a cosine in 32 bits
  const full = await js(`const from = globalThis.__progs.length; ${PBR} return from;`); await settle("a fully mapped mesh under a picture");
  const under: number[] = await js(`return globalThis.__samplers(${full});`), any: number[] = await js("return globalThis.__samplers(0);");
  const still = await js("return globalThis.__m.rig.rigDebug().shadows.wantsShadows.every((w) => w.casting);");
  check(`SA3 with a picture on a lamp a fully mapped mesh still samples no more than ${UNITS}, and the lamps go on casting`, still === true && under.length > 0 && Math.max(...any) <= UNITS && Math.min(...any) >= 0, `mesh ${JSON.stringify(under)}; most ${Math.max(...any)}`);
  errs.push(...await js("return globalThis.__errs;"));
  check("SA2 no page error in either world", errs.length === 0, errs.slice(0, 3).join(" | "));

} catch (e) { check("the check ran to its end", false, String((e as Error)?.stack ?? e).slice(0, 600)); }
console.log(`[render-clusters-check] ${tally.passed} passed, ${tally.failed} failed${tally.note()}`);
await bench.cleanup(tally.failed ? 1 : 0);
process.exit(tally.failed ? 1 : 0);
