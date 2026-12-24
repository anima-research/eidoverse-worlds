// gate: lane=browser
// late-caster — the lamps' shadow texture made, or made again, after the world's models have drawn, in a real headless browser on the
// client's own renderer (forced to WebGL 2) and rig (client/lib/render/lamp-shadows.js). A classic material's bind state (every GLB
// model's) keeps the texture it first bound, and three r186 looks again only when it sees the object change: WebGL 2 then reports
// GL_INVALID_OPERATION and the browser logs "bindTexture: attempt to use a deleted object" every frame, WebGPU draws black (render
// lab 2026-11-27, RTX 4080; software WebGL shows the same). Two pages, and waits on what the rig says rather than on counted
// frames. Each page has the shadow settings cleared first (they persist across navigations on one origin) and full detail on.
//   LC0 the bench: WebGL 2; a classic-material model (loadGLB: MeshStandardMaterial) drawn by the page's own frames (the
//       frame with it differs from the frame without it); no lamp has a map (spectating: no body lamp); no GL error
//   LC1 a light that asks for shadows arrives late, and the texture is made: it casts, and the frames after raise no GL error and
//       log no deleted-object bind
//   LC2 the texture made again, one way after another: its size with no lamp there, then a lamp, a spot beside it, and more lamps
//       than there are whole layers for: all cast, no GL error
//   LC3 shadows switched off, the resolution changed, shadows on again: no GL error
//   LC4 the maps resized live (1024 -> 2048) show the picture a boot at that size shows, against the noise floor of one page
//       drawn twice
//   bun test/client/late-caster-check.ts   (its own scratch server, library, world and Chromium)
// Where there is no WebGL 2 to force (Windows: headless Chromium there gives a null forced context; any host whose
// browser falls back to nothing) it prints an OPTIONAL line and checks nothing: these rows need a GL context to read.
import { scratchBench, mkCheck } from "../harness/harness.ts";
import { until } from "../gate/wait.ts";
import { mkdirSync, writeFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const WORLD = "late-caster";
const MODEL = "eidoverse/assets/models/late_caster_block.glb";
const LIB = mkdtempSync(join(tmpdir(), "ew-late-caster-lib-"));
{ // one untextured classic PBR box: loadGLB gives it a MeshStandardMaterial (a classic material, as every GLB model)
  const { Document, NodeIO } = await import("@gltf-transform/core");
  const doc = new Document(); const buf = doc.createBuffer();
  const s = 0.5, P: number[] = [], N: number[] = [], I: number[] = [];
  const face = (n: number[], u: number[], v: number[]) => { const b = P.length / 3; for (const [a, c] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) { P.push(...[0, 1, 2].map((k) => s * (n[k] + a * u[k] + c * v[k]))); N.push(...n); } I.push(b, b + 1, b + 2, b + 2, b + 1, b + 3); };
  face([0, 0, 1], [1, 0, 0], [0, 1, 0]); face([0, 0, -1], [-1, 0, 0], [0, 1, 0]); face([1, 0, 0], [0, 0, -1], [0, 1, 0]); face([-1, 0, 0], [0, 0, 1], [0, 1, 0]); face([0, 1, 0], [1, 0, 0], [0, 0, -1]); face([0, -1, 0], [1, 0, 0], [0, 0, 1]);
  const prim = doc.createPrimitive().setMaterial(doc.createMaterial("block").setBaseColorFactor([0.8, 0.7, 0.6, 1]).setMetallicFactor(0).setRoughnessFactor(0.7))
    .setIndices(doc.createAccessor().setType("SCALAR").setBuffer(buf).setArray(new Uint16Array(I)))
    .setAttribute("POSITION", doc.createAccessor().setType("VEC3").setBuffer(buf).setArray(new Float32Array(P)))
    .setAttribute("NORMAL", doc.createAccessor().setType("VEC3").setBuffer(buf).setArray(new Float32Array(N)));
  doc.createScene("s").addChild(doc.createNode("block").setMesh(doc.createMesh("block").addPrimitive(prim)));
  mkdirSync(join(LIB, "eidoverse/assets/models"), { recursive: true });
  writeFileSync(join(LIB, MODEL), await new NodeIO().writeBinary(doc));
}
const FORCE_WEBGL = process.platform !== "win32";
const bench = await scratchBench("late-caster", { worlds: [WORLD], serverEnv: { EIDOVERSE_DIR: LIB } });
const { cdp, evalJson, BASE } = bench;
const { check, tally } = mkCheck();
const consoleGl: string[] = [];
bench.cws.addEventListener("message", (ev) => {
  const m = JSON.parse(String(ev.data));
  const t = m.method === "Runtime.consoleAPICalled" ? String(m.params?.args?.map((a: any) => a.value ?? a.description).join(" ")) : m.method === "Log.entryAdded" ? String(m.params?.entry?.text ?? "") : "";
  if (/deleted object|INVALID_OPERATION/i.test(t)) consoleGl.push(t.slice(0, 200));   // not the software-fallback notices
});
const js = (body: string) => evalJson(`(async () => { ${body} })()`);
/** Frames drawn after a change, in which a broken bind shows. */
const AFTER = 8;
const LATE = "rig.requestLight('lab:late', { authored: true, intensity: 30, range: 6, shadows: true, pos: [0.8, 2.2, 1.2], color: 0xffffff });";
/** One page: the shadow settings cleared and `store` set before it boots (full detail on, so the governor cannot shed
 *  mid-row), the bench's scene in, `f` frames drawn. */
async function page(tag: string, store: Record<string, string> = {}, url = "", f = 20) {
  await cdp.send("Emulation.setDeviceMetricsOverride", { width: 320, height: 180, deviceScaleFactor: 1, mobile: false });
  const pre = { "ew-full-detail": "1", ...store };
  const { identifier } = await cdp.send("Page.addScriptToEvaluateOnNewDocument", { source: `try { for (const k of ['ew-settings', 'ew-shadows', 'ew-shadow-res', 'ew-lamp-shadows']) localStorage.removeItem(k);
    for (const [k, v] of Object.entries(${JSON.stringify(pre)})) localStorage.setItem(k, v); } catch {}` });
  try {
    await cdp.send("Page.navigate", { url: `${BASE}/?world=${WORLD}&spectate=1&name=lc&webgl=1&run=${tag}${url}` });
    await until("the new page", () => evalJson(`location.search.includes('run=${tag}') && document.readyState !== 'loading'`).catch(() => false), { ms: 30000 });
  } finally { await cdp.send("Page.removeScriptToEvaluateOnNewDocument", { identifier }); }
  try { await until("the client's render path", () => evalJson("import('/lib/render/render.js').then(() => true, () => false)").catch(() => false), { ms: 60000 }); }
  catch (e) { const why = await evalJson("import('/lib/render/render.js').then(() => 'loaded', (x) => String(x?.stack ?? x).slice(0, 300))").catch((x: any) => String(x)); return { noGl: /getSupportedExtensions|WebGL|getContext|context/i.test(why), why }; }
  await until("the world hydrated", () => js("return (await import('/lib/state.js')).state.hydrated;"), { ms: 30000 });
  consoleGl.length = 0;
  return js(`const g = globalThis, { THREE, renderer, camera, scene, sun } = await import('/lib/core.js'), A = await import('/lib/assets.js'), rig = await import('/lib/render/light-rig.js');
    g.raf = (n) => new Promise((res) => { let k = 0; const f = () => (++k >= n ? res() : requestAnimationFrame(f)); requestAnimationFrame(f); });
    const P = new THREE.Vector3(0, 1.2, 3), L = new THREE.Vector3(0, 0.5, 0);
    const Q = new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().lookAt(P, L, new THREE.Vector3(0, 1, 0)));
    const pin = () => { camera.position.copy(P); camera.quaternion.copy(Q); };
    const a = camera.updateMatrixWorld.bind(camera); camera.updateMatrixWorld = (f) => { pin(); a(f); }; camera.updateMatrixWorld(true);
    const M = await A.loadGLB(${JSON.stringify(MODEL)}); M.position.set(0, 0.5, 0); scene.add(M);
    const floor = await A.loadGLB(${JSON.stringify(MODEL)}); floor.scale.set(6, 0.05, 6); floor.position.set(0, -0.03, 0); scene.add(floor);
    let classic = 0; M.traverse((o) => { if (o.isMesh && o.material?.isMeshStandardMaterial && !o.material.isNodeMaterial) classic++; o.castShadow = true; o.receiveShadow = true; });
    floor.traverse((o) => { o.receiveShadow = true; });
    const gl = renderer.backend?.isWebGLBackend ? renderer.backend.gl : null;
    g.errs = () => { let k = 0, codes = []; if (gl) for (let e = gl.getError(); e !== gl.NO_ERROR && k < 50; e = gl.getError()) { k++; codes.push(e); } return { k, codes: [...new Set(codes)] }; };
    const cv = renderer.domElement, W = cv.width, H = cv.height;
    const c2 = document.createElement('canvas'); c2.width = W; c2.height = H; const g2 = c2.getContext('2d', { willReadFrequently: true });
    // a frame's luma, read right after one of the page's own frames
    g.luma = async () => { await g.raf(2); await new Promise((res) => requestAnimationFrame(() => { g2.clearRect(0, 0, W, H); g2.drawImage(cv, 0, 0); res(); })); const d = g2.getImageData(0, 0, W, H).data, o = new Uint8Array(d.length / 4); for (let j = 0; j < o.length; j++) o[j] = Math.round((d[4 * j] + d[4 * j + 1] + d[4 * j + 2]) / 3); return o; };
    // the rig re-ranks by the clock (600 ms), so a hand-over is waited for, not counted in frames; then a few frames more. What
    // is guarded against comes back in every frame once it is there, so a few show it as well as ninety did
    g.when = async (f, max = 150) => { for (let i = 0; i < max && !f(); i++) await g.raf(1); await g.raf(${AFTER}); };
    g.steady = async () => { let a = await g.luma(); for (let i = 0; i < 12; i++) { const b = await g.luma(); if (!g.diff(a, b).mx) return b; a = b; } return a; };
    g.diff = (x, y) => { let n = 0, mx = 0; for (let i = 0; i < x.length; i++) { const e = Math.abs(x[i] - y[i]); if (e > 2) n++; if (e > mx) mx = e; } return { n, mx, of: x.length }; };
    g.rig = rig; g.M = M; g.sun = sun;
    g.S = (await import('/lib/settings.js')).settings; g.cast = () => { const s = rig.rigDebug().shadows, up = s.wantsShadows.filter((w) => w.casting && w.light === 1 && w.shade === 1); return { asks: s.wantsShadows.length, casting: up.length > 0 && up.length === s.wantsShadows.length, holder: s.wantsShadows[0]?.key ?? null, texture: s.texture }; };
    await g.raf(${f}); g.errs();
    return { backend: renderer.backend?.isWebGLBackend ? 'webgl' : 'webgpu', gl: !!gl, classic };`);
}
/** A page past the first: one that boots with no GL context fails as its own row, and its rows are not run. */
async function on(tag: string, store: Record<string, string>, url: string, f: number, rows: () => Promise<void>) {
  const b: any = await page(tag, store, url, f);
  if (b?.noGl || !b?.gl) { check(`${tag}: the page booted with a WebGL 2 context`, false, JSON.stringify(b).slice(0, 400)); return; }
  await rows();
}
// LC4's live frame is kept in the page's storage for the page that boots at its size (same origin)
const LUMA = `const g = globalThis; g.keep = async (k) => { const d = await g.luma(); let t = ''; for (let i = 0; i < d.length; i++) t += String.fromCharCode(d[i]); localStorage.setItem('lc-' + k, t); return d; };
  g.kept = (k) => { const t = localStorage.getItem('lc-' + k) ?? ''; const d = new Uint8Array(t.length); for (let i = 0; i < t.length; i++) d[i] = t.charCodeAt(i); return d; };`;
try {
  const b = FORCE_WEBGL ? await page("lc1") : null;
  if (!FORCE_WEBGL || !b || (b as any).noGl || !(b as any).gl) {
    console.log(`OPTIONAL late-caster: no WebGL 2 context to force and read here (${FORCE_WEBGL ? JSON.stringify(b).slice(0, 200) : "Windows: a forced WebGL 2 context is null headless"})`);
  } else {
    // ---- one page at the default dial: LC0, LC1, LC4's first half, LC2, LC3, a light released between ----
    const s0 = await js(`const g = globalThis; const withM = await g.luma(); g.M.visible = false; const without = await g.luma(); g.M.visible = true; await g.raf(10);
      return { model: g.diff(withM, without), cast: g.cast(), errs: g.errs() };`);
    check("LC0 the bench: WebGL 2, a classic-material model the page's frames draw, no lamp with a map, no GL error",
      b.backend === "webgl" && b.classic >= 1 && s0.model.n > 200 && s0.cast.holder === null && s0.cast.casting === false && s0.errs.k === 0, JSON.stringify({ b, s0 }));
    const s1 = await js(`const g = globalThis, rig = g.rig; ${LATE}
      await g.when(() => g.cast().casting); const errs = g.errs(); await g.raf(${AFTER}); return { cast: g.cast(), errs, errs2: g.errs() };`);
    check("LC1 a light that asks for shadows arrives late: it casts, and no GL error follows",
      s1.cast.holder === "lab:late" && s1.cast.casting === true && s1.errs.k === 0 && s1.errs2.k === 0 && consoleGl.length === 0, JSON.stringify({ ...s1, console: consoleGl.slice(0, 2) }));
    const a = await js(`${LUMA} const rig = g.rig; const base = await g.steady(); await g.raf(${AFTER}); const noise = g.diff(base, await g.luma());
      rig.updateRequest('lab:late', { shadows: false }); await g.when(() => !g.cast().casting); const seen = g.diff(base, await g.steady());
      rig.updateRequest('lab:late', { shadows: true }); await g.when(() => g.cast().casting);
      g.S.set('shadows.spotResolution', 2048); await g.when(() => g.cast().texture.px === 2048); await g.steady(); const live = await g.keep('live'); return { seen, noise, liveVsBase: g.diff(base, live), errs: g.errs() };`);
    const s2 = await js(`const g = globalThis, rig = g.rig; rig.releaseLight('lab:late'); await g.when(() => !g.cast().holder); g.errs();
      g.S.set('shadows.spotResolution', 512); g.S.set('shadows.lampCount', 2); await g.raf(${AFTER}); const resized = g.errs(), seen = []; ${LATE}
      const grown = async () => { await g.when(() => g.cast().casting); await g.raf(${AFTER}); const c = g.cast(); seen.push([c.asks, c.casting, c.texture.px, c.texture.layers, g.errs().k]); };
      await grown(); rig.requestLight('lab:spot', { authored: true, intensity: 60, range: 8, shadows: true, pos: [0.8, 2.6, 1.2], q: [-0.5, 0, 0, 0.866], spot: { angle: 0.7, inner: 0.4 }, color: 0xffffff }); await grown();
      for (let i = 0; i < 2; i++) rig.requestLight('lab:more' + i, { authored: true, intensity: 5, range: 6, shadows: true, pos: [-0.8 + i, 2, -1.2], color: 0xffffff }); await grown();
      for (const k of ['lab:spot', 'lab:more0', 'lab:more1']) rig.releaseLight(k); await g.when(() => g.cast().asks === 1); return { resized, seen, errs: g.errs() };`);
    check("LC2 the shadow texture resized with no lamp there, made for one that comes late, and made again for four where two fit whole: all cast each time, and no GL error follows",
      s2.resized.k === 0 && JSON.stringify(s2.seen) === JSON.stringify([[1, true, 512, 2, 0], [2, true, 512, 2, 0], [4, true, 512, 3, 0]]) && s2.errs.k === 0 && consoleGl.length === 0, JSON.stringify({ ...s2, console: consoleGl.slice(0, 2) }));
    const s3 = await js(`const g = globalThis, rig = g.rig;
      rig.setShadows(false); await g.raf(${AFTER}); rig.setShadowRes(1024); g.S.set('shadows.spotResolution', 1024); await g.raf(${AFTER}); const off = g.errs();
      rig.setShadows(true); await g.when(() => g.cast().casting); const on = g.errs(); await g.raf(${AFTER}); return { off, on, on2: g.errs(), cast: g.cast() };`);
    check("LC3 shadows off, the resolution changed, shadows on: it casts again, and no GL error follows",
      s3.cast.casting === true && s3.off.k === 0 && s3.on.k === 0 && s3.on2.k === 0 && consoleGl.length === 0, JSON.stringify({ ...s3, console: consoleGl.slice(0, 2) }));
    await on("lc4", { "ew-settings": JSON.stringify({ v: 1, set: { "shadows.spotResolution": 2048, "quality.fullDetail": true } }) }, "", 15, async () => {
      // LC4's other half first: this page booted at the size the first page's lamp was resized to live
      const b4 = await js(`${LUMA} const rig = g.rig; ${LATE} await g.when(() => g.cast().casting); const boot = await g.steady(), live = g.kept('live'); localStorage.removeItem('lc-live');
        rig.releaseLight('lab:late'); await g.when(() => !g.cast().holder); g.errs(); return { bootVsLive: live.length === boot.length ? g.diff(boot, live) : { n: -1 } };`);
      check("LC4 the lamps' maps resized live shows what a boot at that size shows (the lamp's shadow is in the frame; one page drawn twice agrees)",
        a.seen.n > 50 && a.noise.n < a.seen.n / 10 && b4.bootVsLive.n >= 0 && b4.bootVsLive.n <= Math.max(5, 2 * a.noise.n) && a.errs.k === 0, JSON.stringify({ seen: a.seen, liveVsBase: a.liveVsBase, bootVsLive: b4.bootVsLive, noise: a.noise, errs: a.errs }));
    });
  }
} catch (e) { check("the run threw", false, String((e as any)?.stack ?? e)); }
console.log(`[late-caster-check] ${tally.passed} passed, ${tally.failed} failed${tally.note()}`);
await bench.cleanup(tally.failed ? 1 : 0);
try { rmSync(LIB, { recursive: true, force: true }); } catch { /* */ }
process.exit(tally.failed ? 1 : 0);
