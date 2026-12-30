// gate: lane=browser
// clone-discard — a model object the client lets go of takes what three made for it per OBJECT with it, in a real headless
// browser on the client's own loader (assets.js loadGLB) and renderer (WebGL 2):
//   CD1 the control: N clones loadGLB made and that are simply dropped leave their RenderObjects behind: dispose listeners
//       on the proto's shared geometry and materials and uniform buffers grow (programs do not, here: headless WebGL 2
//       shares one pipeline across these clones; on the RTX 4080 / WebGPU they grew too, render lab 11-26) (if this row fails, the bench
//       cannot see the leak and CD2 proves nothing)
//   CD2 the same N, each dropped through render/discard.js discardObject: listeners, uniform buffers and programs do not grow
//   CD3 a DRAWN object discarded while another placement of the same model stands where it stood (a swap: the replacement
//       on its spot) and a third beside it: the frame afterwards is the frame before it was added, pixel for pixel; no
//       shared geometry or material was disposed; the standing placements keep their RenderObjects (listeners as before)
//   CD4 the build ghost: holding a library model (a ghost really held each time) and putting it down (cancelGhost) N
//       times leaves no listeners, uniform buffers or programs behind; CD4b a hold still loading, overtaken by a later
//       one, never shows (only the last asked stands); CD4c one cancelled while it loads never shows; CD4d Esc while a
//       hold loads cancels it; CD4e Esc after a hold whose load failed deselects, as with nothing held; CD4f two picture
//       picks, the earlier upload landing first: the later pick is the one in hand; CD4g a cancel or a model hold
//       while a pick uploads overtakes it
//   CD7 the keeper (assets.js): a PLACED clone let go of through discardObject is parked, not discarded (its RenderObjects,
//       and the pipelines only a drawn frame builds, stay as they did on main); the proto's eviction discards it
//   CD8 ...bounded: placed, drawn and let go of N times, the model keeps one parked clone, and the shared proto's
//       listeners and uniform buffers do not grow past the first cycle's
//   CD9 only a DRAWN clone is parked: one placed and let go of before any frame is discarded, and the drawn one stays
//   CD4i a ghost drawn in a frame is discarded when put down, never parked (discardNow: its materials are its own)
//   CD11 only the MAIN pass counts: a clone drawn only with an override material (a shadow pass) doesn't displace one
//       the main pass drew
//   CD10 any model object can ask for the keeper by key (keepWhenDropped)
// (CD3 drops its object with discardNow: what the dispatch frees, with no keeper in the way)
// The realizer's drop sites (a refused or same-tier re-tier, a stale load, a swap, a demote, a retire) are lod-client 4b/4c,
// over a stub loader that counts the dispose events; this bench is what those events buy, on the real thing.
//   bun test/client/clone-discard-check.ts   (its own scratch server, library, world and Chromium)
// WebGL 2 on Linux/macOS: headless Chromium there destroys its WebGPU device at once (the harness's GPU guard). NOT on
// Windows: with the runner's software flags (chrome.ts) a forced WebGL 2 context is null, core.js's renderer.init() throws
// and the page never boots (#378's windows-latest run 45863011154; as party-probe, swim-lists, water-cross), so there the
// client picks its own backend. Both backends count programs and uniform buffers in three's common layer (Pipelines.js,
// Bindings.js), and RenderObject.onObjectDispose is backend-independent; the RTX 4080 / WebGPU counts are also the live
// probe's (render lab, 11-26).
// The device must stay up while it counts: a lost device makes no RenderObjects (three's compileAsync and render return
// early), so every count holds still, CD1 and CD3 go red and CD2 and CD4 pass on nothing (CDG). Dead = gpulost fired,
// three saw the loss, or something called device.destroy() once the bench began (wrapped here: gpulost and three both
// ignore a destroy the page makes). On windows-latest the device does not stay up: headless Chrome there takes the WebGPU
// device away ~0.4 s after boot ("Instance dropped in popErrorScope", #378's run 45874280243, where CD1's "before" is
// 4/14/30, the never-compiled proto: the harness's GPU guard, harness.ts), and a forced WebGL 2 context is null, so no
// backend can draw for this bench. There, and only there (WebGPU, not forced), and only if the device was ALREADY dead
// when the bench's own code began (preDead, sampled after boot, hydration and 10 frames, before setup), CD1-CD4 print n/a
// with the evidence and an OPTIONAL line the gate's receipt lists. Anything else that ends dead fails CDG: a loss during
// setup or the counts, on any platform, is the bench's or the code's. What preDead can't separate: a loss the code under
// test causes during BOOT (before the sample) reads as the runner's. Low risk: main's own boot loses it the same way there
// (comps-parity, main bc9b163a4, run 45781801288), and Linux/macOS (WebGL 2, CDG required) boot the same code.
// The page-exception row drops headless GPU noise only once the device is dead; on a live one every error counts.
// CLONE_DISCARD_KILL_GPU=crash emulates the runner on a host with a GPU (CDP Browser.crashGpuProcess before setup: CI's
// counts exactly, 4/14/30, lit 0); =crash-mid crashes it after CD1's arm instead (CDG must fail).
// Mutations (must go red, by hand): discardObject a no-op (CD2); discardNow a no-op (CD4); dispose the geometry/materials too (CD3);
// discardObject entering every child, the other placement included (CD3 when the standing one rides it: not set up here).
import { scratchBench, mkCheck } from "../harness/harness.ts";
import { GPU_NOISE, lostOptional } from "../harness/gpu-noise.ts";
import { until } from "../gate/wait.ts";
import { mkdirSync, writeFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const WORLD = "clone-discard";
const MODEL = "eidoverse/assets/models/clone_discard_pair.glb";
const SLOW = "eidoverse/assets/models/clone_discard_slow.glb", SLOW2 = "eidoverse/assets/models/clone_discard_slow2.glb", SLOW3 = "eidoverse/assets/models/clone_discard_slow3.glb";
const LONE = "eidoverse/assets/models/clone_discard_lone.glb";   // no standing placement wears it: its last placed clone is parked
const LIB = mkdtempSync(join(tmpdir(), "ew-clone-discard-lib-"));
// two meshes, two materials: a shared proto with more than one RenderObject per clone
{
  const { Document, NodeIO } = await import("@gltf-transform/core");
  const doc = new Document(); const buf = doc.createBuffer();
  const quad = (x: number, name: string, rgb: [number, number, number]) => {
    const pos = new Float32Array([x, 0, 0, x + 0.8, 0, 0, x, 0.8, 0, x + 0.8, 0.8, 0]);
    const prim = doc.createPrimitive().setMaterial(doc.createMaterial(name).setBaseColorFactor([...rgb, 1]).setMetallicFactor(0).setRoughnessFactor(0.8).setDoubleSided(true))
      .setIndices(doc.createAccessor().setType("SCALAR").setBuffer(buf).setArray(new Uint16Array([0, 1, 2, 2, 1, 3])))
      .setAttribute("POSITION", doc.createAccessor().setType("VEC3").setBuffer(buf).setArray(pos));
    return doc.createNode(name).setMesh(doc.createMesh(name).addPrimitive(prim));
  };
  doc.createScene("s").addChild(quad(-0.4, "a", [0.9, 0.3, 0.2])).addChild(quad(-0.4, "b", [0.2, 0.5, 0.9]).setTranslation([0, 0.9, 0]));
  mkdirSync(join(LIB, "eidoverse/assets/models"), { recursive: true });
  writeFileSync(join(LIB, MODEL), await new NodeIO().writeBinary(doc));
  // two more copies nothing has loaded yet: a ghost hold of one is slow (download, parse) beside one of the cached MODEL
  for (const m of [SLOW, SLOW2, SLOW3, LONE]) writeFileSync(join(LIB, m), await new NodeIO().writeBinary(doc));
}

const bench = await scratchBench("clone-discard", { worlds: [WORLD], serverEnv: { EIDOVERSE_DIR: LIB } });
const { cdp, evalJson, BASE } = bench;
const { check, tally } = mkCheck();
const errors: string[] = [];
bench.cws.addEventListener("message", (ev) => {
  const m = JSON.parse(String(ev.data));
  if (m.method === "Runtime.exceptionThrown") errors.push(String(m.params?.exceptionDetails?.exception?.description ?? m.params?.exceptionDetails?.text).slice(0, 300));
});
const js = (body: string) => evalJson(`(async () => { ${body} })()`);
const N = 6;
// WebGL 2 except on Windows, where the runner's forced WebGL 2 context is null (see the header)
const FORCE_WEBGL = process.platform !== "win32";
const KILL_GPU = process.env.CLONE_DISCARD_KILL_GPU;
// the page's GPU: gpulost's own verdict (it fires on a lost WebGL context or WebGPU device, the browser's 'destroyed' included)
// and three's (renderer._isDeviceLost: compileAsync and render return early from then on)
const gpuState = () => js(`const { renderer } = await import('/lib/core.js');
  return { fired: !!globalThis.__gpuLost?.fired, lost: !!renderer._isDeviceLost, destroyed: globalThis.__cdDestroyed ?? 0, backend: renderer.backend?.isWebGLBackend ? 'webgl' : 'webgpu' };`);
// gone by any of the three: gpulost, three, or a device.destroy() call (gpulost and three both ignore one made by the page)
const isDead = (g: any) => !!(g?.fired || g?.lost || g?.destroyed > 0);
// headless GPU noise, as level-dive, water-cross and colour-picker-probe filter it: a dead device's error scopes reject
const rows: [string, boolean, string][] = [];   // CD1-CD4, checked once the device is known to have stayed up
const later = (name: string, ok: boolean, detail: string) => { rows.push([name, ok, detail]); };
try {
  await cdp.send("Emulation.setDeviceMetricsOverride", { width: 320, height: 180, deviceScaleFactor: 1, mobile: false });
  await cdp.send("Page.navigate", { url: `${BASE}/?world=${WORLD}&spectate=1&name=cd${FORCE_WEBGL ? "&webgl=1" : ""}` });
  try { await until("the client's render path", () => evalJson("import('/lib/render/render.js').then(() => true, () => false)").catch(() => false), { ms: 60000 }); }
  catch (e) {   // say why: the import's own rejection (a null forced WebGL 2 context reads as "getSupportedExtensions" of null)
    const why = await evalJson("import('/lib/render/render.js').then(() => 'loaded', (x) => String(x?.stack ?? x).slice(0, 400))").catch((x: any) => String(x));
    throw new Error(`${(e as Error).message}; the import says: ${why} | page errors: ${JSON.stringify(errors.slice(0, 4))}`);
  }
  await until("the world hydrated", () => js("return (await import('/lib/state.js')).state.hydrated;"), { ms: 30000 });
  await js("for (let i = 0; i < 10; i++) await new Promise((r) => requestAnimationFrame(r)); return true;");
  const crashGpu = async (why: string) => { await cdp.send("Browser.crashGpuProcess", {}); await until(why, async () => isDead(await gpuState()), { ms: 15000 }); };
  if (KILL_GPU === "crash") await crashGpu("the device is gone (the emulated runner)");   // emulate windows-latest's headless loss (see the header)

  // the device before any of the bench's own code runs: the runner takes it ~0.4 s after boot; a loss after this is the bench's
  const pre = await gpuState(), preDead = isDead(pre);
  // a destroy() from here on is the bench's or the code under test's: count it (gpulost marks it ours and stays quiet, and
  // three ignores reason 'destroyed', so without this a discard that destroyed the device would read as "stayed up")
  await js(`const { renderer } = await import('/lib/core.js'), d = renderer.backend?.device;
    if (d?.destroy && !d.__cdWrapped) { const d0 = d.destroy; d.destroy = function (...a) { globalThis.__cdDestroyed = (globalThis.__cdDestroyed ?? 0) + 1; return d0.apply(this, a); }; d.__cdWrapped = true; }
    return true;`);
  const setup = await js(`const g = globalThis, { THREE, renderer, camera } = await import('/lib/core.js'), R = await import('/lib/render/render.js');
    g.__A = await import('/lib/assets.js'); g.__D = await import('/lib/render/discard.js');
    R.setWorldHold(true);
    // the client's camera, pinned looking at the origin: loadGLB compiles each fresh clone (at the origin, detached)
    // against it, and three culls a compile by the frustum
    const P = new THREE.Vector3(0, 0.8, 3), L = new THREE.Vector3(0, 0.8, 0);
    const Q = new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().lookAt(P, L, new THREE.Vector3(0, 1, 0)));
    const pin = () => { camera.position.copy(P); camera.quaternion.copy(Q); };   // (lookAt itself updates the world matrix)
    const a = camera.updateMatrixWorld.bind(camera), w = camera.updateWorldMatrix.bind(camera);
    camera.updateMatrixWorld = (f) => { pin(); a(f); }; camera.updateWorldMatrix = (p, c) => { pin(); w(p, c); };
    camera.updateMatrixWorld(true);
    // the first placement, worn for the whole run: the proto's geometry and materials are its
    const S = await g.__A.loadGLB(${JSON.stringify(MODEL)}); S.position.set(-1.2, 0, 0);
    const geos = new Set(), mats = new Set(); S.traverse((n) => { if (n.isMesh) { geos.add(n.geometry); for (const m of [].concat(n.material)) mats.add(m); } });
    g.__shared = [...geos, ...mats];
    g.__sharedDisposed = 0; for (const x of g.__shared) x.addEventListener('dispose', () => { g.__sharedDisposed++; });
    g.__count = () => { let l = 0; for (const x of g.__shared) l += x._listeners?.dispose?.length ?? 0; const i = renderer.info.memory; return { listeners: l, programs: i.programs, uniformBuffers: i.uniformBuffers }; };
    // a scene of our own, drawn into the canvas and read back in the same task (post-pixels-check's pattern)
    const MS = new THREE.Scene(); MS.background = new THREE.Color(0.05, 0.06, 0.08); MS.add(new THREE.AmbientLight(0xffffff, 1.5)); MS.add(S);
    const cv = renderer.domElement, W = cv.width, H = cv.height;
    const c2 = document.createElement('canvas'); c2.width = W; c2.height = H; const g2 = c2.getContext('2d', { willReadFrequently: true });
    g.__frame = () => { renderer.setRenderTarget(null); renderer.render(MS, camera); g2.clearRect(0, 0, W, H); g2.drawImage(cv, 0, 0); return g2.getImageData(0, 0, W, H).data; };
    g.__settle = async () => { let prev = null; for (let i = 0; i < 90; i++) { await new Promise((r) => requestAnimationFrame(r)); const px = g.__frame(); if (prev && px.every((v, j) => v === prev[j])) return px; prev = px; } return null; };
    g.__MS = MS; g.__S = S;
    return { backend: renderer.backend?.isWebGLBackend ? 'webgl' : 'webgpu', meshes: geos.size, mats: mats.size, ...g.__count() };`);
  check(`CD0 the bench: the client's ${FORCE_WEBGL ? "WebGL 2" : "own"} renderer, the model's proto (2 meshes, 2 materials) worn by one placement`,
    (!FORCE_WEBGL || setup?.backend === "webgl") && !!setup?.backend && setup.meshes === 2 && setup.mats === 2, JSON.stringify(setup));

  const arm = (discard: boolean) => js(`const g = globalThis, { renderer, camera } = await import('/lib/core.js'); await g.__settle(); const a = g.__count();
    for (let i = 0; i < ${N}; i++) { const o = await g.__A.loadGLB(${JSON.stringify(MODEL)}); await renderer.compileAsync(o, camera, g.__MS); ${discard ? "g.__D.discardObject(o);" : ""} }
    for (let i = 0; i < 4; i++) await new Promise((r) => requestAnimationFrame(r)); const b = g.__count();
    return { listeners: b.listeners - a.listeners, programs: b.programs - a.programs, uniformBuffers: b.uniformBuffers - a.uniformBuffers, before: a, after: b };`);
  const plain = await arm(false);
  if (KILL_GPU === "crash-mid") await crashGpu("the device is gone (a loss mid-bench)");   // a loss the bench must not call the runner's
  later(`CD1 control: ${N} clones dropped plain leave RenderObjects behind (listeners, uniform buffers grow)`, plain.listeners > 0 && plain.uniformBuffers > 0, JSON.stringify(plain));
  const disc = await arm(true);
  later(`CD2 ${N} clones dropped through discardObject leave nothing: listeners, uniform buffers and programs do not grow`,
    disc.listeners <= 0 && disc.uniformBuffers <= 0 && disc.programs <= 0, JSON.stringify({ discarded: disc, plain }));

  const swap = await js(`const g = globalThis, A = g.__A, D = g.__D, MS = g.__MS;
    const R2 = await A.loadGLB(${JSON.stringify(MODEL)}); R2.position.set(1.2, 0, 0); MS.add(R2);   // the replacement, on the spot
    const ref = await g.__settle(); const c0 = g.__count(), d0 = g.__sharedDisposed;
    // a standing placement's RenderObjects go only by its own object 'dispose' (or a shared one's, counted above)
    let standingDisposed = 0; for (const o of [g.__S, R2]) o.traverse((n) => { if (n.isMesh) n.addEventListener('dispose', () => { standingDisposed++; }); });
    const old = await A.loadGLB(${JSON.stringify(MODEL)}); old.position.set(1.2, 0, 0); MS.add(old);  // the object it replaces, drawn
    await g.__settle(); const cDrawn = g.__count();
    MS.remove(old); (D.discardNow ?? D.discardObject)(old);   // the dispatch itself (CD7: discardObject parks a placed clone instead)
    const after = await g.__settle(); const c1 = g.__count();
    let diff = 0; if (ref && after) for (let j = 0; j < ref.length; j++) if (ref[j] !== after[j]) diff++;
    let lit = 0; if (after) for (let j = 0; j < after.length; j += 4) if (after[j] > 60) lit++;
    return { settled: !!ref && !!after, diff, lit, sharedDisposed: g.__sharedDisposed - d0, standingDisposed, listeners: [c0.listeners, cDrawn.listeners, c1.listeners], ubos: [c0.uniformBuffers, cDrawn.uniformBuffers, c1.uniformBuffers] };`);
  later("CD3 a drawn object discarded with its replacement on its spot and another placement beside it: the frame after is the frame before it came, no shared geometry or material disposed, the standing two keep their RenderObjects",
    swap.settled && swap.diff === 0 && swap.lit > 0 && swap.sharedDisposed === 0 && swap.standingDisposed === 0 && swap.listeners[1] > swap.listeners[0] && swap.listeners[2] === swap.listeners[0],
    JSON.stringify(swap));

  // only someone who may build holds a thing (build.js holdGhost), and this bench spectates: it wears a builder's rights here
  await js(`(await import('/lib/net.js')).net.myRights = { role: 'builder', permissions: ['build', 'inspect'] }; (await import('/lib/edit/build.js')).setBuildMode(true, { quiet: true }); return true;`);
  const ghost = await js(`const g = globalThis, B = await import('/lib/edit/build.js');
    await B.holdGhost(${JSON.stringify(MODEL)}, 'pair'); B.cancelGhost(); await g.__settle(); const a = g.__count();   // after one hold: what building makes once is made
    let held = 0; for (let i = 0; i < ${N}; i++) { await B.holdGhost(${JSON.stringify(MODEL)}, 'pair'); if (B.hasGhost()) held++; B.cancelGhost(); }
    for (let i = 0; i < 4; i++) await new Promise((r) => requestAnimationFrame(r)); const b = g.__count();
    return { held, listeners: b.listeners - a.listeners, uniformBuffers: b.uniformBuffers - a.uniformBuffers, programs: b.programs - a.programs };`).catch((e: any) => ({ error: String(e).slice(0, 300) }));
  // a ghost that leaks leaves buffers at every hold; the page itself may make one meanwhile (a slow Mac, 12-26: 1 after 6 holds, twice)
  later(`CD4 the build ghost: held (each time) and put down ${N} times, its clones leave no listeners, uniform buffers or programs behind`,
    !ghost.error && ghost.held === N && ghost.listeners <= 0 && ghost.uniformBuffers < N && ghost.programs <= 0, JSON.stringify(ghost));
  // (#378 review 4) a later hold or a cancel overtakes a hold still loading: only the last one asked for stands
  const race = await js(`const { scene } = await import('/lib/core.js'), B = await import('/lib/edit/build.js'); const n0 = scene.children.length;
    const slow = B.holdGhost(${JSON.stringify(SLOW)}, 'slow'); await B.holdGhost(${JSON.stringify(MODEL)}, 'pair'); const fastFirst = B.ghostPose()?.lib; await slow;
    const after = { n: scene.children.length - n0, lib: B.ghostPose()?.lib, fastFirst };
    B.cancelGhost(); after.cancelled = scene.children.length - n0;
    const slow2 = B.holdGhost(${JSON.stringify(SLOW2)}, 'slow2'); B.cancelGhost(); await slow2;
    after.cancelledInFlight = { n: scene.children.length - n0, held: B.hasGhost() };
    return after;`).catch((e: any) => ({ error: String(e).slice(0, 300) }));
  later("CD4b a hold overtaken by a later one: only the later ghost stands, and a cancel takes it out (none left in the scene)",
    !race.error && race.n === 1 && race.lib === MODEL && race.cancelled === 0, JSON.stringify(race));
  later("CD4c a hold cancelled while it loads: nothing appears once it lands", !race.error && race.cancelledInFlight?.n === 0 && race.cancelledInFlight?.held === false, JSON.stringify(race));
  // (#378 cold read) Esc while a hold loads, with a thing selected (build mode's usual state): it cancels the hold, as Esc
  // cancels a ghost in hand, and leaves build mode as it was
  const esc = await js(`const { scene } = await import('/lib/core.js'), B = await import('/lib/edit/build.js'), Sel = await import('/lib/edit/selection.js'), { bus } = await import('/lib/base.js');
    const h = B.holdGhost(${JSON.stringify(SLOW3)}, 'slow3'); Sel.set(['@world']); const n0 = scene.children.length /* the selection's own marks are up */, selected = Sel.selection().ids?.length > 0, before = B.isBuilding();
    bus.emit('key', { code: 'Escape', preventDefault() {} }); await h;
    return { selected, before, n: scene.children.length - n0, held: B.hasGhost(), building: B.isBuilding() };`).catch((e: any) => ({ error: String(e).slice(0, 300) }));
  later("CD4d Esc while a hold loads, a thing selected: the hold is cancelled (nothing appears), build mode as it was", !esc.error && esc.selected && esc.n === 0 && esc.held === false && esc.building === esc.before, JSON.stringify(esc));
  // (#378 review r3) a hold whose load failed leaves nothing in hand and nothing loading: the next Esc does what it does
  // with nothing held (here: deselect), not a cancel of nothing
  const failed = await js(`const B = await import('/lib/edit/build.js'), Sel = await import('/lib/edit/selection.js'), { bus } = await import('/lib/base.js');
    await B.holdGhost('eidoverse/assets/models/clone_discard_missing.glb', 'missing'); const held = B.hasGhost();
    Sel.set(['@world']); const selected = Sel.selection().ids.length;
    bus.emit('key', { code: 'Escape', preventDefault() {} });
    return { held, selected, after: Sel.selection().ids.length };`).catch((e: any) => ({ error: String(e).slice(0, 300) }));
  later("CD4e Esc after a hold whose load failed, a thing selected: it deselects (nothing is left loading to cancel)",
    !failed.error && failed.held === false && failed.selected === 1 && failed.after === 0, JSON.stringify(failed));
  // (#378 review r3) Create ▸ Picture twice: pick A, pick B while A uploads, A's upload lands first. The later pick is the one
  // in hand. The page's file picker and the store's /upload are stood in for here: each pick is handed a file at once, and
  // each upload answers only when the row lets it
  const pics = await js(`const B = await import('/lib/edit/build.js');
    const click0 = HTMLInputElement.prototype.click, fetch0 = globalThis.fetch, names = ['cd_a.png', 'cd_b.png', 'cd_c.png', 'cd_d.png'], answer = {}, started = {};
    const startOf = (k) => (started[k] ??= Promise.withResolvers());   // resolved when that file's upload is sent (no clock)
    HTMLInputElement.prototype.click = function () {
      if (this.type !== 'file') return click0.call(this);
      const dt = new DataTransfer(); dt.items.add(new File([new Uint8Array(8)], names.shift(), { type: 'image/png' }));
      this.files = dt.files; setTimeout(() => this.onchange?.(), 0);
    };
    globalThis.fetch = (u, o) => {
      if (!String(u).startsWith('/upload?')) return fetch0(u, o);
      const name = new URLSearchParams(String(u).slice(8)).get('name'); startOf(name).resolve(true);
      return new Promise((r) => { answer[name] = () => r(new Response(JSON.stringify({ path: 'store/images/' + name }), { status: 200, headers: { 'content-type': 'application/json' } })); });
    };
    const sent = (k) => startOf(k).promise;
    try {
      const a = B.holdPicture(); const aUp = await sent('cd_a.png');
      const b = B.holdPicture(); const bUp = await sent('cd_b.png');
      answer['cd_a.png']?.(); await a; const afterA = B.ghostPose()?.lib ?? null;
      answer['cd_b.png']?.(); await b;
      const lib = B.ghostPose()?.lib ?? null; B.cancelGhost();
      // a cancel while C uploads, and a model hold while D uploads, each overtake the pick
      const c = B.holdPicture(); const cUp = await sent('cd_c.png'); B.cancelGhost(); answer['cd_c.png']?.(); await c;
      const cancelled = B.hasGhost();
      const d = B.holdPicture(); const dUp = await sent('cd_d.png'); await B.holdGhost(${JSON.stringify(MODEL)}, 'pair');
      answer['cd_d.png']?.(); await d; const overtaken = B.ghostPose()?.lib ?? null; B.cancelGhost();
      return { aUp, bUp, afterA, lib, cUp, cancelled, dUp, overtaken };
    } finally { HTMLInputElement.prototype.click = click0; globalThis.fetch = fetch0; }`).catch((e: any) => ({ error: String(e).slice(0, 300) }));
  later("CD4f two picture picks, the earlier upload landing first: the later pick is the picture in hand",
    !pics.error && pics.aUp && pics.bUp && pics.lib === "@picture:store/images/cd_b.png", JSON.stringify(pics));
  later("CD4g a picture pick still uploading is overtaken by a cancel (nothing in hand) and by a model hold (the model stays in hand)",
    !pics.error && pics.cUp && pics.cancelled === false && pics.dUp && pics.overtaken === MODEL, JSON.stringify(pics));
  // (#378 review r3) a ghost drawn in a frame is still discarded when put down, never parked: its materials are its own
  const gd = await js(`const { scene, renderer, camera } = await import('/lib/core.js'), B = await import('/lib/edit/build.js'), A = globalThis.__A;
    const n0 = new Set(scene.children); await B.holdGhost(${JSON.stringify(MODEL)}, 'pair'); const o = B.hasGhost() ? scene.children.find((c) => !n0.has(c)) ?? null : null;
    let n = 0; o?.traverse((m) => { if (m.isMesh) { m.frustumCulled = false; m.addEventListener('dispose', () => { n++; }); } });
    renderer.render(scene, camera); const drawn = !!A.wasDrawn?.(o); B.cancelGhost();
    return { held: !!o, drawn, discarded: n > 0, parked: !!A.isParked?.(o) };`).catch((e: any) => ({ error: String(e).slice(0, 300) }));
  later("CD4i a ghost drawn in a frame and put down is discarded, not parked (the keeper keeps placements' pipelines, not a ghost's own materials')",
    !gd.error && gd.held && gd.drawn && gd.discarded && !gd.parked, JSON.stringify(gd));
  await js(`(await import('/lib/edit/build.js')).setBuildMode(false, { quiet: true }); return true;`);
  // (#378 review r3) the keeper: one parked clone per cached model keeps the walk back's pipelines warm
  const keep = await js(`const g = globalThis, { renderer } = await import('/lib/core.js'), A = g.__A, D = g.__D, MS = g.__MS;
    const place = async () => { const o = await A.loadGLB(${JSON.stringify(LONE)}); MS.add(o); await g.__settle(); MS.remove(o); return o; };
    const mine = new WeakSet(); const cloneOf = (o) => mine.has(o); const place0 = place; const placeT = async () => { const o = await place0(); mine.add(o); return o; };
    const shared = (o) => { const xs = new Set(); o.traverse((n) => { if (n.isMesh) { xs.add(n.geometry); for (const m of [].concat(n.material)) xs.add(m); } }); return [...xs]; };
    const a = await place(); const xs = shared(a), L = () => xs.reduce((t, x) => t + (x._listeners?.dispose?.length ?? 0), 0);
    let aDisposed = 0; a.traverse((n) => { if (n.isMesh) n.addEventListener('dispose', () => { aDisposed++; }); });
    const p0 = A.parkedCount?.() ?? null; D.discardObject(a);
    const parked = { kept: aDisposed === 0, isParked: !!A.isParked?.(a), count: (A.parkedCount?.() ?? 0) - (p0 ?? 0) };
    const l1 = L(), u1 = renderer.info.memory.uniformBuffers;
    for (let i = 0; i < ${N}; i++) D.discardObject(await placeT());
    const bounded = { parked: A.parkedCount?.() ?? null, dListeners: L() - l1, dUbos: renderer.info.memory.uniformBuffers - u1, aGone: aDisposed > 0 };
    // CD9: a clone placed but never drawn (added and taken out before a frame) is discarded; the drawn one stays parked
    const last = [...(A.parkedClones?.() ?? [])].find((o) => cloneOf(o)) ?? null;
    let lastDisposed = 0; last?.traverse((n) => { if (n.isMesh) n.addEventListener('dispose', () => { lastDisposed++; }); });
    const c = await A.loadGLB(${JSON.stringify(LONE)}); let cDisposed = 0; c.traverse((n) => { if (n.isMesh) n.addEventListener('dispose', () => { cDisposed++; }); });
    MS.add(c); MS.remove(c); D.discardObject(c);
    const undrawn = { cDiscarded: cDisposed > 0, drawnStillParked: !!last && !!A.isParked?.(last) && lastDisposed === 0 };
    const evicted = await A.evictProto?.(${JSON.stringify(LONE)});
    const after = { evicted, parked: A.parkedCount?.() ?? null, lastDisposedAtEvict: lastDisposed > 0 };
    return { parked, bounded, undrawn, after, p0 };`).catch((e: any) => ({ error: String(e).slice(0, 300) }));
  later("CD7 a placed clone let go of is parked (none of its dispose events), and its proto's eviction discards it",
    !keep.error && keep.parked?.kept && keep.parked?.isParked && keep.parked?.count === 1 && keep.after?.evicted === true && keep.after?.parked === keep.p0 && keep.after?.lastDisposedAtEvict, JSON.stringify(keep));
  later("CD9 a clone placed but never drawn is discarded when let go of, and the drawn one stays parked (only a drawn frame's pipelines are worth keeping)",
    !keep.error && keep.undrawn?.cDiscarded && keep.undrawn?.drawnStillParked, JSON.stringify(keep));
  // CD11: a clone drawn only with an override material (a shadow pass's) is not drawn for the keeper: it doesn't take
  // the place of one the main pass drew (the frame-only pipelines are the main pass's)
  const shadowOnly = await js(`const g = globalThis, { THREE } = await import('/lib/core.js'), A = g.__A, D = g.__D, MS = g.__MS;
    const a = await A.loadGLB(${JSON.stringify(LONE)}); MS.add(a); await g.__settle(); MS.remove(a); D.discardObject(a);
    let aGone = 0; a.traverse((n) => { if (n.isMesh) n.addEventListener('dispose', () => { aGone++; }); });
    const b = await A.loadGLB(${JSON.stringify(LONE)}); let bGone = 0; b.traverse((n) => { if (n.isMesh) n.addEventListener('dispose', () => { bGone++; }); });
    MS.add(b); const ov = new THREE.MeshBasicNodeMaterial(); MS.overrideMaterial = ov; g.__frame(); MS.overrideMaterial = null; MS.remove(b); ov.dispose();
    const bDrawn = !!A.wasDrawn?.(b); D.discardObject(b);
    // the control: the hook does run on such a clone; an override frame leaves it undrawn, a plain frame then draws it
    const c = await A.loadGLB(${JSON.stringify(LONE)}); MS.add(c); const ov2 = new THREE.MeshBasicNodeMaterial(); MS.overrideMaterial = ov2; g.__frame(); MS.overrideMaterial = null; ov2.dispose();
    const cAfterOverride = !!A.wasDrawn?.(c); g.__frame(); const cAfterPlain = !!A.wasDrawn?.(c); MS.remove(c); D.discardNow(c);
    return { aParked: !!A.isParked?.(a), aKept: aGone === 0, bDrawn, bDiscarded: bGone > 0, cAfterOverride, cAfterPlain };`).catch((e: any) => ({ error: String(e).slice(0, 300) }));
  later("CD11 a clone drawn only with an override material (a shadow pass) doesn't take the parked place of one the main pass drew",
    !shadowOnly.error && shadowOnly.aParked && shadowOnly.aKept && shadowOnly.bDrawn === false && shadowOnly.bDiscarded && shadowOnly.cAfterOverride === false && shadowOnly.cAfterPlain === true, JSON.stringify(shadowOnly));
  // CD10: any model object can ask for the keeper (one shared material for the session)
  const sess = await js(`const g = globalThis, { THREE } = await import('/lib/core.js'), A = g.__A, D = g.__D, MS = g.__MS;
    if (!A.keepWhenDropped) return { missing: true };
    const geo = new THREE.BoxGeometry(0.4, 0.4, 0.4), mat = new THREE.MeshBasicNodeMaterial({ color: 0x8a9099, transparent: true, opacity: 0.22, depthWrite: false });
    const mk = () => { const grp = new THREE.Group(); grp.add(new THREE.Mesh(geo, mat)); A.keepWhenDropped(grp, '@cd-standin'); return grp; };
    const gone = (o) => { const f = { n: 0 }; o.traverse((n) => { if (n.isMesh) n.addEventListener('dispose', () => { f.n++; }); }); return f; };
    const drawn = async (o) => { MS.add(o); await g.__settle(); MS.remove(o); };
    const a = mk(), fa = gone(a); await drawn(a); D.discardObject(a); const aParked = fa.n === 0;
    const b = mk(), fb = gone(b); await drawn(b); D.discardObject(b); const bReplacedA = fa.n > 0 && fb.n === 0;
    const c = mk(), fc = gone(c); MS.add(c); MS.remove(c); D.discardObject(c); const cUndrawnGone = fc.n > 0 && fb.n === 0;
    return { aParked, bReplacedA, cUndrawnGone };`).catch((e: any) => ({ error: String(e).slice(0, 300) }));
  later("CD10 a stand-in-like object (shared session material) let go of after drawing is parked, the next drawn one takes its place, an undrawn one is discarded",
    !sess.error && !sess.missing && sess.aParked && sess.bReplacedA && sess.cUndrawnGone, JSON.stringify(sess));
  later(`CD8 the keeper is bounded: ${N} more placed clones let go of, one parked clone for the model, the shared proto's listeners and uniform buffers no higher than after the first`,
    !keep.error && keep.bounded?.parked === (keep.p0 ?? -9) + 1 && keep.bounded?.dListeners <= 0 && keep.bounded?.dUbos <= 0 && keep.bounded?.aGone, JSON.stringify(keep));
  const gpu = await gpuState(), dead = isDead(gpu), ev = JSON.stringify({ ...gpu, preDead, platform: process.platform, forcedWebGL: FORCE_WEBGL, counts: plain });
  if (dead && preDead && !FORCE_WEBGL && gpu.backend === "webgpu") {
    check("CDG the device was the browser's to lose: headless WebGPU, taken away (gpulost or three saw it), on the host where WebGL 2 isn't forced", true, ev);
    for (const [name] of rows) console.log(`n/a  ${name} — no live device to count on (CDG): not a pass`);
    console.log(lostOptional("clone-discard", "counts", `the headless WebGPU device was lost before the counts (${ev})`));
  } else {
    check("CDG the GPU device stayed up through the bench (a lost one makes no RenderObjects: every count would hold still)", !dead, ev);
    for (const [name, ok, detail] of rows) check(name, ok, detail);
  }
  const real = dead ? errors.filter((e) => !GPU_NOISE.test(e)) : errors;
  check("no page exception (beyond headless GPU noise)", real.length === 0, real.slice(0, 3).join(" | "));
} catch (e) { check("the run threw", false, String((e as any)?.stack ?? e)); }
console.log(`[clone-discard-check] ${tally.passed} passed, ${tally.failed} failed${tally.note()}`);
await bench.cleanup(tally.failed ? 1 : 0);
try { rmSync(LIB, { recursive: true, force: true }); } catch { /* */ }
process.exit(tally.failed ? 1 : 0);
