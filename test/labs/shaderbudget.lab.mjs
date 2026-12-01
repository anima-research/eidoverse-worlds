// shaderbudget.lab — the per-shader budget in the real client (a LAB: not gated, run by hand; the gated rows are
// test/client/shaderbudget-test.mjs and test/server/shader-refused-test.ts), on headless Chromium's WebGL 2 (SwiftShader). Every GL
// call is counted by an init script on WebGL2RenderingContext.prototype, before any client code: shaderSource with each
// source's length, compileShader, linkProgram.
//
//   plain     the world's capacity.shaderKB = 50 (the owner sets it; the page reloads under it): a lit thing and a second
//             thing sharing its material are refused. No source over 50 KB ever
//             reaches shaderSource (so neither compileShader nor linkProgram sees one); both wear the plain fallback, and
//             the fallback DRAWS (a pixel of the thing's own red, unlit); the status chip says "graphics simplified"; the
//             world's flight recorder holds a `shader` line naming the thing (what an agent reads with world_debug).
//   sky       the default budget, clouds 'medium' (the saved choice): the clouded sky's programs are over 256 KB and are
//             refused, the sky falls to cloudless for this visit (the saved choice stays 'medium'), the baked dome is up
//             and its bake target is painted (not black), the chip says "sky simplified". GUARDED: the init script throws
//             in shaderSource for any source over 256 KB, so a client without the budget (main) goes red here instead of
//             compiling a cloud program, which exhausts a 7 GB machine in software GL (sky-lifecycle-test.mjs says so).
//   headroom  an ordinary lit material (three maps, shadows, marked and wrapped once as prepareObject marks a world's
//             model meshes, 24 point lamps in the scene), pinned. Not covered: mesh-component parts, which today are
//             wrapped twice (160-205 KB; hep/mesh-parts-wrap-once fixes that). A material change that grows it past PIN_KB
//             turns this red in review, before it gets near the default and starts refusing worlds' ground on WebGL.
//   recovery  the owner raises @world.capacity.shaderKB to 400: the gate uses 400, and the chip says the limit was raised.
//             A context loss with an over-default mark standing (simulated: a real one needs a > 256 KB compile) boots
//             the next page at 256 ('safe'); a loss without one boots it at 400 again.
//
//   bun test/labs/shaderbudget.lab.mjs [--mutate-no-fall]   (SB_ARMS=sky for the sky arm; shaderbudget-sky.lab.mjs runs it)   (run under a memory guard: headless Chromium renders on the CPU)
//   --mutate-no-fall: the sky's responder is removed before boot, so a refused sky never falls: the sky rows go red.
import { launchBrowser, ownedWorld, waitJoined, drawn } from '../harness/probe-harness.mjs';
import { suite } from '../gate/suite.ts';
import { tryUntil } from '../gate/wait.ts';

const S = suite('probe');
const check = (name, ok, extra = '') => S.check(name, ok, extra);
const MUTATE_NO_FALL = process.argv.includes('--mutate-no-fall');
// by default the plain and recovery arms (about a minute on Linux); the sky arm's cloudless bake is the long part
// (shaderbudget-sky.lab.mjs). SB_ARMS=plain,sky,recovery runs any of them.
const ARMS = new Set((process.env.SB_ARMS ?? 'plain,recovery').split(','));
// The pin is the measured size of a correctly marked lit material plus 5%: a material change that grows ordinary
// programs shows up here, in review, long before it nears the 256 KB default. Measured 2026-12-01: 137,675 chars, the
// same marked or not (the library's rewrap never reaches a mesh added this way); its size is its three maps, shadow
// receiving and 24 point lamps. A plain marked `surface` at the default 13 lights is 66 KB (RESEARCH-surface-shader-size).
const PIN_KB = 145;
const OWNER = 'sbowner';
// made inside the try below, so a run that stops anywhere (no WebGL 2, a failed launch) still closes both in its finally
let world = null, browser = null, page = null;

// every GL call that matters, counted before the client loads; `guard` (KB): a source over it throws instead of compiling
const spy = ([guardKB, cloud]) => {
  try { if (cloud) localStorage.setItem('ew-cloud-quality', cloud); } catch {}
  const P = WebGL2RenderingContext.prototype, G = (globalThis.__glSpy = { sources: [], compiles: 0, links: 0, overGuard: [] });
  const ss = P.shaderSource, cs = P.compileShader, lp = P.linkProgram;
  P.shaderSource = function (sh, src) { const n = String(src).length; G.sources.push(n);
    if (guardKB && n > guardKB * 1000) { G.overGuard.push(n); throw new Error(`probe guard: a ${n}-char shader source reached shaderSource`); }
    return ss.call(this, sh, src); };
  P.compileShader = function (sh) { G.compiles++; return cs.call(this, sh); };
  P.linkProgram = function (p) { G.links++; return lp.call(this, p); };
};
async function boot(name, { query = '', guardKB = 0, cloud = 'off', init = null } = {}) {
  const pg = await page();
  const errs = [];
  pg.on('pageerror', (e) => errs.push(String(e?.message ?? e)));
  await pg.addInitScript(spy, [guardKB, cloud]);
  if (init) await pg.addInitScript(init);
  // &webgl=1: the budget is WebGL's, and macOS's headless Chromium would otherwise take WebGPU (CI 142593234139: no GL call at all)
  await pg.goto(`${world.origin}/?world=staging&name=${name}&key=${world.key}&lite=0&webgl=1${query}`, { waitUntil: 'domcontentloaded', timeout: 60000 });
  const reloads = await waitJoined(pg, { timeout: 120000 });
  await drawn(pg, 30);
  return { pg, errs, reloads };
}
const chip = (pg) => pg.evaluate(() => { const c = document.getElementById('stchip-sky'); return c ? { label: c.textContent.trim(), level: c.dataset.level } : null; });
const chipBody = (pg) => pg.evaluate(async () => { const c = document.getElementById('stchip-sky'); if (!c) return null; c.click(); await new Promise(requestAnimationFrame); const t = document.getElementById('stpop')?.textContent ?? ''; c.click(); return t; });
const recorder = (pg) => pg.evaluate(async () => (await (await import('/lib/net.js')).requestDebug({ kinds: ['shader'] })).events ?? []);

// a host whose Chromium gives no WebGL 2 context (the Windows runner's software flags: party-probe.ts says the same, and
// CI 142593234266 waited 120 s for an engine that never came up) has nothing here to check: every row is n/a, said so
const ARM_ROWS = { plain: ['P1', 'P2', 'P3', 'P4', 'P5', 'P6', 'P7', 'I1', 'I2', 'I3', 'F1', 'P8'], sky: ['S1', 'S2', 'S3', 'S4', 'S5', 'S6', 'S7', 'S8'], recovery: ['RC1', 'RC2', 'RC3', 'RC4', 'RC5'] };
const ROWS = [...ARMS].flatMap((a) => ARM_ROWS[a] ?? []);
let fatal = null;
try {
  world = await ownedWorld({ owner: OWNER, env: { TRUST_NAMES: '1' } });   // the page owns staging, so its @world writes are admitted
  ({ browser, page } = await launchBrowser());
  const webgl2 = await (async () => { const pg = await page(); try { return await pg.evaluate(() => !!document.createElement('canvas').getContext('webgl2')); } finally { await pg.close(); } })();
  if (!webgl2) { for (const id of ROWS) S.na(`${id} (WebGL only)`, 'this host\'s Chromium gives no WebGL 2 context, and the shader budget applies only to WebGL'); ARMS.clear(); }
  // ---------------------------------------------------------------- plain
  // the plain arm runs on the WORLD's number (an owner's capacity.shaderKB = 50, the page reloaded under it): a page's own
  // ?shaderkb is a lab knob, and its refusals are not reported to the world's recorder
  if (ARMS.has('plain')) { const { pg, errs } = await boot(OWNER);
    const set50 = await pg.evaluate(async () => (await import('/lib/net.js')).sendRequest('set', { id: '@world', component: 'capacity', value: { shaderKB: 50 }, merge: true }));
    if (!set50?.ok) throw new Error(`capacity.shaderKB 50 refused: ${JSON.stringify(set50?.refused ?? set50)}`);
    await pg.reload({ waitUntil: 'domcontentloaded', timeout: 60000 }); await waitJoined(pg, { timeout: 120000 }); await drawn(pg, 30);
    await tryUntil('the world\'s 50 reached the gate', () => pg.evaluate(() => (globalThis.__syncGate?.budgetKB === 50 ? true : null)), { ms: 30000, step: 200 });
    const r = await pg.evaluate(async () => {
      const { THREE, scene, camera, renderer } = await import('/lib/core.js');
      const g = globalThis.__syncGate, G = globalThis.__glSpy, s0 = G.sources.length;
      const mat = new THREE.MeshStandardNodeMaterial({ color: 0xff2010, roughness: 0.6 }); mat.name = 'sb-lit';
      const dir = new THREE.Vector3(); camera.getWorldDirection(dir);
      const at = camera.getWorldPosition(new THREE.Vector3()).addScaledVector(dir, 3);
      const a = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.5, 0.5), mat), b = new THREE.Mesh(new THREE.SphereGeometry(0.3, 16, 8), mat);
      a.name = 'sb-a'; b.name = 'sb-b'; a.position.copy(at); b.position.copy(at).add(new THREE.Vector3(0.8, 0, 0)); a.frustumCulled = b.frustumCulled = false;
      scene.add(a, b);
      const frames = async (n) => { for (let i = 0; i < n; i++) await new Promise(requestAnimationFrame); };
      for (let i = 0; i < 120 && !(a.material?.userData?.shaderFallback && b.material?.userData?.shaderFallback); i++) await frames(1);
      // the fallback DRAWS: the world's own scene into a small target, from just in front of the box, which fills the view
      // (a scene of its own would build a different, unlit-sized program: the same material, not the same shader)
      const cam = new THREE.PerspectiveCamera(20, 1, 0.05, 100); cam.position.copy(a.position).add(new THREE.Vector3(0, 0, 1.2)); cam.lookAt(a.position);
      const rt = new THREE.RenderTarget(8, 8, { type: THREE.UnsignedByteType });
      const shoot = async () => { const prev = renderer.getRenderTarget(); renderer.setRenderTarget(rt); renderer.render(scene, cam); renderer.setRenderTarget(prev); return Array.from(await renderer.readRenderTargetPixelsAsync(rt, 4, 4, 1, 1)); };
      await shoot(); await frames(2); const px = await shoot();   // a cold target pass may meet the gate first; the second draws
      const newSrc = G.sources.slice(s0);
      return { refused: !!g?.isRefused?.(mat), rec: g?.refusedOf?.(mat) && { fs: g.refusedOf(mat).fs, vs: g.refusedOf(mat).vs, kb: g.refusedOf(mat).budgetKB },
        budget: g?.budgetKB, source: g?.budgetSource, aPlain: !!a.material?.userData?.shaderFallback, bPlain: !!b.material?.userData?.shaderFallback, shared: a.material === b.material,
        px, maxSource: Math.max(0, ...G.sources), newMax: Math.max(0, ...newSrc), compiles: G.compiles, links: G.links };
    });
    console.log('  plain:', JSON.stringify(r));
    check('P1 the world\'s capacity.shaderKB = 50 is in force on this page', r.budget === 50 && r.source === 'world', r);
    check('P2 the lit material is refused, recorded with its sizes', r.refused && r.rec?.fs > 50000 && r.rec?.kb === 50, r.rec);
    // (before the join the page runs on the default: the world's number applies to what is built once it is known)
    check('P3 once the world\'s 50 was known, no source over 50 KB reached shaderSource, so neither compileShader nor linkProgram had one to work on', r.newMax <= 50000 && r.compiles > 0 && r.links > 0, { newMax: r.newMax, compiles: r.compiles, links: r.links });
    check('P4 the thing and the thing sharing its material both wear the plain fallback (one material between them)', r.aPlain && r.bPlain && r.shared, r);
    check('P5 the fallback draws: the thing\'s own red, unlit', r.px[0] > 245 && r.px[1] < 40 && r.px[2] < 40, r.px);   // unlit: full red (a lit draw of it reads ~216, as main showed)
    const c = await tryUntil('the graphics chip', () => chip(pg).then((x) => (x?.label === 'graphics simplified' ? x : null)), { ms: 30000, step: 250 }).catch(() => null);
    const body = c ? await chipBody(pg) : null;
    check('P6 the viewer is told: one amber chip, "graphics simplified", saying the limit and that WebGPU has none; the owner hears a smaller shader first, and a raise only with its cost', c?.level === 'attn' && /too big for this world's WebGL limit of 50 KB per shader/.test(body ?? '') && /WebGPU has no such limit/.test(body ?? '') && /A smaller shader fits\. You can raise the limit in World Settings › World › Capacity; it applies after a reload, and a larger shader can freeze WebGL visitors' browsers while it compiles\./.test(body ?? ''), { c, body });
    const ev = (await tryUntil('a shader line in the flight recorder', () => recorder(pg).then((e) => (e.some((x) => /sbowner's WebGL client refused a shader over this world's budget\./.test(x.line ?? '')) ? e : null)), { ms: 20000, step: 500 })) ?? [];
    check('P7 an agent is told: the world\'s flight recorder (world_debug) has a `shader` line with whose client, the size and the budget', ev.some((x) => x.kind === 'shader' && x.who && x.budget === 50 && x.fs > 50000), ev.slice(-2));
    // the copies of an antra/instances thing that hides its original: the hidden source is never drawn (never refused) and
    // keeps its lit material, while each frame's follower copies the source's material onto the copies
    const inst = await pg.evaluate(async () => {
      const { sendRequest } = await import('/lib/net.js'); const { camera, THREE, scene } = await import('/lib/core.js');
      const dir = new THREE.Vector3(); camera.getWorldDirection(dir); const at = camera.getWorldPosition(new THREE.Vector3()).addScaledVector(dir, 4);
      const r = await sendRequest('create', { id: '$sbcopies', components: { mesh: { shape: 'box', size: [0.4, 0.4, 0.4] }, transform: { pos: [at.x, at.y, at.z], q: [0, 0, 0, 1], scale: [1, 1, 1] },
        'antra/instances': { at: [[0, 0, 0], [0.8, 0, 0], [-0.8, 0, 0]], original: false } } });
      const copies = () => scene.children.filter((c) => c.isInstancedMesh && c.userData?.instancesOf != null);
      const frames = async (n) => { for (let i = 0; i < n; i++) await new Promise(requestAnimationFrame); };
      for (let i = 0; i < 300 && !copies().some((c) => c.material?.userData?.shaderFallback); i++) await frames(1);
      const seen = [];
      for (let i = 0; i < 20; i++) { await frames(1); const c = copies()[0]; seen.push(!!c?.material?.userData?.shaderFallback); }
      return { ok: r?.ok === true ? true : JSON.stringify(r?.refused ?? r), copies: copies().length, plainEveryFrame: seen.length === 20 && seen.every(Boolean), seen: seen.map(Number).join('') };
    });
    check('I1 the copies of an antra/instances thing (original: false) whose material is refused keep the stand-in, frame after frame', inst.ok === true && inst.copies > 0 && inst.plainEveryFrame, inst);
    // a source wearing a material ARRAY: what the copies are handed each frame is the same array (no reassignment per frame)
    const arr = await pg.evaluate(async () => { const g = globalThis.__syncGate; const { scene } = await import('/lib/core.js');
      const c = scene.children.find((x) => x.isInstancedMesh && x.userData?.instancesOf != null); const src = g.ownOf(c.material);
      const a = [src, src]; const d1 = g.drawable(a), d2 = g.drawable(a);
      return { refused: g.isRefused(src), swapped: d1 !== a && d1.every((m) => m.userData?.shaderFallback), same: d1 === d2 }; });
    check('I2 drawable() of a material array with a refused member hands back the same array each time (instances-draft compares it every frame)', arr.refused && arr.swapped && arr.same, arr);
    // the copies hang in the scene named 'instances' and say whose they are (instancesOf: the minted entity id)
    const thing = await pg.evaluate(async () => { const { scene } = await import('/lib/core.js'); return scene.children.find((x) => x.isInstancedMesh && x.userData?.instancesOf != null)?.userData.instancesOf ?? null; });
    const iev = (await tryUntil('the copies\' recorder line', () => recorder(pg).then((e) => (e.some((x) => /"Mesh instances /.test(x.line ?? '')) ? e : null)), { ms: 20000, step: 500 })) ?? [];
    const il = iev.find((x) => /"Mesh instances /.test(x.line ?? ''));
    check('I3 the recorder line for a refused instance copy names its thing (instancesOf), so an agent can find it', !!thing && il?.id === thing, { thing, il });
    // a stand-in cloned (a material component dresses a clone of what a mesh wears) carries no copy of the original
    const fb = await pg.evaluate(async () => { const { THREE } = await import('/lib/core.js'); const g = globalThis.__syncGate;
      const m = new THREE.MeshStandardNodeMaterial({ color: 0x3060ff }); m.name = 'sb-clone-src';
      g.fallback({ object: null, material: m });   // no object: nothing swapped, the stand-in not made yet
      const f = g.drawable?.(m) === m ? null : g.drawable?.(m);   // not refused: drawable gives it back
      const r = { object: new THREE.Mesh(new THREE.BoxGeometry(), m), material: m }; g.fallback(r);
      const plain = r.object.material, c = plain.clone();
      return { swapped: plain !== m && !!plain.userData?.shaderFallback, cloneData: JSON.stringify(c.userData).length, cloneHasSource: 'shaderFallbackOf' in c.userData,
        ownOfPlain: g.ownOf ? g.ownOf(plain) === m : null, ownOfClone: g.ownOf ? g.ownOf(c) === c : null, f: f === null };
    });
    check('F1 a stand-in\'s clone carries no serialized copy of the original material, and reading "its own" maps the stand-in to the original, a clone to itself',
      fb.swapped && !fb.cloneHasSource && fb.cloneData < 200 && fb.ownOfPlain === true && fb.ownOfClone === true, fb);
    check('P8 no page errors', errs.length === 0, errs.slice(0, 2));
    await pg.evaluate(async () => (await import('/lib/net.js')).sendRequest('delete', { id: '@world', component: 'capacity' }));   // the default again, for the arms after
    await pg.close(); }

  // ---------------------------------------------------------------- sky + headroom (the default budget)
  if (ARMS.has('sky')) { const { pg, errs } = await boot('sbsky', { guardKB: 256, cloud: 'medium', init: MUTATE_NO_FALL ? () => { Object.defineProperty(globalThis, '__syncGate', { configurable: true, set(v) { if (v) { const p = v.responders.push.bind(v.responders); v.responders.push = (fn) => (fn.name === 'onShaderRefused' ? 0 : p(fn)); } Object.defineProperty(globalThis, '__syncGate', { value: v, writable: true, configurable: true }); } }); } : null });
    const sky = await tryUntil('the sky has fallen to cloudless and baked', () => pg.evaluate(async () => {
      const S = await import('/lib/sky/sky.js'), B = await import('/lib/sky/sky_baked.js');
      return S.skyShaderRefusal?.()?.rung === 'cloudless' && S.getCloudQuality() === 'off' && B.bakedActive() ? true : null;
    }), { ms: 240_000, step: 2000 }).catch(() => false);
    const r = await pg.evaluate(async () => {
      const S = await import('/lib/sky/sky.js'), B = await import('/lib/sky/sky_baked.js'), { renderer } = await import('/lib/core.js');
      const G = globalThis.__glSpy, g = globalThis.__syncGate;
      let px = null;
      try { const t = S.skyForProbe().sys?._envTarget; if (t) { const w = t.width, h = t.height, d = await renderer.readRenderTargetPixelsAsync(t, Math.floor(w / 2), Math.floor(h * 0.75), 1, 1); px = Array.from(d).slice(0, 3).map((v) => +(+v).toFixed(3)); } } catch (e) { px = String(e?.message ?? e); }
      const refused = g?.refusals ? g.refusals.map((x) => ({ sky: x.sky, fs: x.fs, vs: x.vs, what: x.what })) : null;
      return { refusal: S.skyShaderRefusal?.() ?? null, cloud: S.getCloudQuality(), saved: localStorage.getItem('ew-cloud-quality'), baked: B.bakedActive(), px,
        overGuard: G.overGuard, budget: g?.budgetKB, refused, largestCompiled: Math.max(0, ...G.sources) };   // the cloudless bake's, for the PR
    });
    console.log('  sky:', JSON.stringify(r));
    check('S1 nothing over 256 KB ever reached shaderSource (the cloud programs were refused, not compiled)', r.overGuard.length === 0 && r.budget === 256, { overGuard: r.overGuard });
    check('S2 the clouded sky\'s programs were refused, and only the sky\'s', Array.isArray(r.refused) && r.refused.length > 0 && r.refused.every((x) => x.sky), r.refused);
    check('S3 the sky fell to cloudless for this visit; the saved choice stays "medium"', sky === true && r.refusal?.rung === 'cloudless' && r.cloud === 'off' && r.saved === 'medium', r);
    check('S4 the cloudless baked dome is up and its bake is painted, not black', r.baked && Array.isArray(r.px) && r.px[0] + r.px[1] + r.px[2] > 0.02, r.px);
    const c = await tryUntil('the sky chip', () => chip(pg).then((x) => (x?.label === 'sky simplified' ? x : null)), { ms: 30000, step: 250 }).catch(() => null);
    const body = c ? await chipBody(pg) : null;
    check('S5 the viewer is told: "sky simplified", the engine\'s own cloud shader\'s size and the limit, and never to raise it', !/raise/i.test(body ?? '') && /Clouds are off on this visit\. The engine's own cloud shader is \d+ KB, over the WebGL limit of 256 KB per shader\./.test(body ?? ''), { c, body });
    const ev = (await tryUntil('the sky\'s shader line', () => recorder(pg).then((e) => (e.some((x) => /sbsky's WebGL client drew the sky more simply/.test(x.line ?? '')) ? e : null)), { ms: 20000, step: 500 })) ?? [];
    check('S6 an agent is told about the sky\'s refusal too', ev.some((x) => x.kind === 'shader' && x.sky === true && x.budget === 256 && x.fs > 256000 && !/raise/.test(x.line)), ev.slice(-1));
    // headroom: an ordinary lit material as every world mesh gets it (marked, wrapped once by the factory), with 24 lamps
    const h = await pg.evaluate(async () => {
      const { THREE, scene, camera, renderer } = await import('/lib/core.js'); const { prepareMaterial } = await import('/lib/render/materials.js');
      const lamps = []; for (let i = 0; i < 24; i++) { const l = new THREE.PointLight(0xffffff, 1, 6); l.position.set(i - 12, 2, -4); scene.add(l); lamps.push(l); }
      const tex = new THREE.DataTexture(new Uint8Array([200, 180, 160, 255]), 1, 1); tex.needsUpdate = true;
      const m = new THREE.MeshStandardNodeMaterial({ map: tex, normalMap: tex, roughnessMap: tex, color: 0xffffff });
      const mesh = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), m); mesh.castShadow = mesh.receiveShadow = true; mesh.position.set(0, 1, -3);
      // marked as prepareObject marks every world mesh: wrapped once (our wetness + cloud shade), not again by the library's
      // weather system. Unmarked is the double-wrapped mesh-component part (RESEARCH-surface-shader-size-2026-12-01), the
      // 160-205 KB in the client logs, which hep/mesh-parts-wrap-once removes; pinning that would pin the bug.
      mesh.userData.noWet = mesh.userData.noCloudShadow = true;
      prepareMaterial(m, mesh);
      const size = (p) => Math.max(p?.fragmentProgram?.code?.length ?? 0, p?.vertexProgram?.code?.length ?? 0);
      const world = Math.max(0, ...[...renderer._pipelines.caches.values()].map(size));   // everything built so far, the cloudless sky included
      // this mesh's own programs only (its pass and its shadow's), whatever else builds meanwhile
      const be = renderer.backend, crp = be.createRenderPipeline, mine = [];
      be.createRenderPipeline = function (ro, p) { if (ro.object === mesh) mine.push(size(ro.pipeline)); return crp.call(this, ro, p); };
      scene.add(mesh);
      try { await renderer.compileAsync(mesh, camera, scene); for (let i = 0; i < 4; i++) await new Promise(requestAnimationFrame); }
      finally { be.createRenderPipeline = crp; }
      mine.sort((x, y) => y - x);
      const g = globalThis.__syncGate;
      for (const l of lamps) scene.remove(l); scene.remove(mesh);
      return { largest: mine[0] ?? 0, passes: mine, world, refused: !!g?.isRefused?.(m) };
    });
    console.log('  headroom:', JSON.stringify(h));
    check(`S7 headroom: an ordinary lit material, marked and wrapped once as every world mesh is, with 24 lamps, is under the ${PIN_KB} KB pin, itself under the 256 KB default`, h.largest > 30000 && h.largest <= PIN_KB * 1000 && PIN_KB < 256 && !h.refused, h);
    check('S8 no page errors', errs.length === 0, errs.slice(0, 2));
    await pg.close(); }

  // ---------------------------------------------------------------- recovery (and the owner's raise, told quietly)
  if (ARMS.has('recovery')) { const { pg, errs } = await boot(OWNER);
    const set = await pg.evaluate(async () => (await import('/lib/net.js')).sendRequest('set', { id: '@world', component: 'capacity', value: { shaderKB: 400 }, merge: true }));
    const raised = await tryUntil('the gate reads the world\'s 400', () => pg.evaluate(() => (globalThis.__syncGate?.budgetKB === 400 ? globalThis.__syncGate.budgetSource : null)), { ms: 15000, step: 200 }).catch(() => null);
    const c = await tryUntil('the raised-limit chip', () => chip(pg).then((x) => (x?.label === 'shader limit raised' ? x : null)), { ms: 30000, step: 250 }).catch(() => null);
    const body = c ? await chipBody(pg) : null;
    check('RC1 the owner raises @world.capacity.shaderKB to 400 (no ceiling): the gate uses it for what is built next', set?.ok && raised === 'world', { set: set?.ok ?? set?.refused, raised });
    check('RC2 a visitor is told quietly, on the same chip: "shader limit raised", 400 against the default 256', c?.level === 'attn' && /raised its shader limit to 400 KB \(the default is 256 KB\)\. On WebGL, a large shader can still pause this browser/.test(body ?? ''), { c, body });
    // a loss with a mark standing (as syncgate leaves one while an over-default program links); gpulost's loop guard is
    // seeded by the harness, so the page stays put and the probe reloads it itself
    const lose = (withMark) => pg.evaluate(async (m) => {
      const sg = await import('/lib/render/syncgate.js');
      if (m) sg.markInflight(sessionStorage, 'probe:1'); else sessionStorage.removeItem(sg.INFLIGHT_KEY);
      const gl = globalThis.__syncGate && (await import('/lib/core.js')).renderer.backend.gl;
      // after gpulost's own listener (added at boot), so its handling has run when this resolves
      const lost = new Promise((go) => gl.canvas.addEventListener('webglcontextlost', () => go(), { once: true }));
      gl.getExtension('WEBGL_lose_context').loseContext();
      await lost;
      const safe = sessionStorage.getItem(sg.SAFE_KEY); sessionStorage.removeItem(sg.INFLIGHT_KEY);
      return { fired: !!globalThis.__gpuLost?.fired, safe };
    }, withMark);
    const after = async () => { await pg.reload({ waitUntil: 'domcontentloaded', timeout: 60000 }); await waitJoined(pg, { timeout: 120000 });
      return tryUntil('the world number reached the gate', () => pg.evaluate(() => { const g = globalThis.__syncGate; return g && g.worldKB() === 400 ? { kb: g.budgetKB, source: g.budgetSource, safeBoot: g.safeBoot } : null; }), { ms: 30000, step: 200 }); };
    const l1 = await lose(true), b1 = await after();
    check('RC3 a context loss with an over-default mark standing: the next boot uses the default 256 KB, not the world\'s 400', l1.fired && l1.safe === '1' && b1?.kb === 256 && b1?.source === 'safe' && b1?.safeBoot, { l1, b1 });
    const l2 = await lose(false), b2 = await after();
    check('RC4 a loss without a mark (not a big shader\'s): the world\'s 400 stands on the next boot', l2.fired && l2.safe === null && b2?.kb === 400 && b2?.source === 'world', { l2, b2 });
    check('RC5 no page errors', errs.length === 0, errs.slice(0, 2));
    await pg.close(); }
} catch (e) { fatal = e; check('probe ran to completion', false, String(e?.stack ?? e).slice(0, 400)); }
finally {
  try { await browser?.close(); } catch { /* already gone */ }
  try { await world?.close(); } catch { /* already gone */ }
}
S.done();
