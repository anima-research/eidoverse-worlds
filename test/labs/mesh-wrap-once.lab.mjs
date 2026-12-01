// mesh-wrap-once lab — a mesh component's part is dressed once, by us, and the toolkit's sweeps leave it alone.
//
// OPT-IN LAB, NOT A GATE SUITE. The gate's guard for this fix is the two unit rows in test/client/shadow-fade-test.mjs
// (the marks, and the marks on an already-prepared material), which break both ways the fix can break in under a
// second. This script is the end-to-end look behind them, for a person to run when the factory or the toolkit's sweeps
// change: it boots a real client with the toolkit sky (~55 s of that on SwiftShader) and reads program sizes. It is
// written for the WebGL backend (headless Linux): on a headless WebGPU (SwiftShader Vulkan) the device was lost before
// any program was read (12-01), and probes launched this way don't boot on GitHub's Windows runner.
//
// The toolkit's sky and weather (sky_system.js wrapCloudShadows, weather_system.js wrapScene) sweep the scene and wrap
// every mesh not marked userData.noCloudShadow / noWet. materials.js prepareMaterial dresses a mesh before its first
// compile; until it marked the mesh it was handed, a mesh component's part (models.js syncParts) went unmarked, so a sweep
// added the sky's 16-step unrolled cloud march to its colour and re-wrapped our wetness: shading and wetness twice, a
// 160–171 KB fragment program (66 KB marked) and a 98 KB ShadowMaterial (5 KB marked). Measured in
// notes RESEARCH-surface-shader-size-2026-12-01; ~1.3 s of blocking D3D11 link per program on Windows Chrome.
//
// The sweep runs when a sky is built (sky_worlds.js makeSky calls wx.wrapScene()), and a world whose sky is rebuilt sweeps
// every mesh component already standing. This probe builds the part, then runs that same call (the library's own
// api.wrapScene(), "call it again after adding geometry later"), so the order of sky arrival and entity arrival can't
// decide the outcome. A plain unmarked mesh beside it is the control: the sweep must reach it, or the rows prove nothing.
//   EIDOVERSE_DIR=<library> bun test/labs/mesh-wrap-once.lab.mjs   (~135 s on SwiftShader; prints backend and sizes last)
import { launchBrowser, ownedWorld, checker, skyBoot } from '../harness/probe-harness.mjs';
import { tryUntil } from '../gate/wait.ts';
import * as OP from '../../shared/requests.js';

const { check, done } = checker();
const LIT_MAX = 120000, SHADOW_MAX = 20000;   // marked: 66,214 and 5,077 at 13 lights (88,666 at 21); unmarked: ≥160,887 and 98,367
const world = await ownedWorld({ owner: 'meshwrap', env: { TRUST_NAMES: '1' } });   // the page owns staging: its creates are admitted
const { browser, page } = await launchBrowser(); const pg = await page();
const errs = []; pg.on('pageerror', (e) => errs.push(String(e)));
try {
  await skyBoot(pg, world, 'meshwrap', { ready: () => import('/lib/net.js').then((n) => n.net.joined === true).catch(() => false) });
  // every program built from here on, for the part and the control: lit and depth (ShadowMaterial), by fragment size
  await pg.evaluate(async () => {
    const { renderer } = await import('./lib/core.js');
    const be = renderer.backend, orig = be.createRenderPipeline.bind(be), seen = (globalThis.__meshWrapBuilt = []);
    be.createRenderPipeline = (ro, promises) => {
      const ret = orig(ro, promises);
      const o = ro.object, who = o?.userData?.meshPart ? 'part' : o?.userData?.meshWrapControl ? 'control' : null;
      if (who) seen.push({ who, material: `${ro.material?.type}:${ro.material?.name || ''}`, fs: ro.pipeline?.fragmentProgram?.code?.length ?? 0 });
      return ret;
    };
  });
  // the sky first, so its build's own sweep is over before the part exists: the part is dressed by us alone until the
  // sweep below, and what that sweep does to it is the only change
  await tryUntil('the toolkit sky is up', () => pg.evaluate(async () => !!(await import('./lib/sky/sky.js')).skyForProbe().api?.wrapScene), { ms: 120_000, step: 1000 });
  // the mesh component, 3 m in front of the camera, on the ground
  const at = await pg.evaluate(async () => {
    const { THREE, camera } = await import('./lib/core.js');
    const p = new THREE.Vector3(), f = new THREE.Vector3(); camera.getWorldPosition(p); camera.getWorldDirection(f); f.y = 0; f.normalize();
    return [p.x + f.x * 3, Math.max(0, p.y - 1.2), p.z + f.z * 3];
  });
  // the sweep a sky build runs (the library's own api.wrapScene()), in the same task that realizes the part: before its
  // first compile, as when a world's mesh components stand before its sky arrives (the order in the owner's clientlog).
  // An unmarked control mesh is added beside it first, so the sweep has something it must wrap.
  await pg.evaluate(async (at) => {
    const { THREE, scene } = await import('./lib/core.js');
    const { bus } = await import('./lib/base.js');
    const { api } = (await import('./lib/sky/sky.js')).skyForProbe();
    const nodes = (m) => [m.colorNode, m.roughnessNode, m.metalnessNode];
    const onEntity = () => {
      if (globalThis.__meshWrapSwept) return;
      let part = null; scene.traverse((o) => { if (o.userData?.meshPart) part = o; });
      if (!part) return;
      const control = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardNodeMaterial({ roughness: 0.8, metalness: 0 }));
      control.userData.meshWrapControl = true; control.castShadow = control.receiveShadow = true;
      control.position.set(at[0] + 1.5, at[1] + 0.5, at[2]); scene.add(control);
      globalThis.__meshWrapSwept = { part, control, pb: nodes(part.material), cb: nodes(control.material) };
      api.wrapScene();
    };
    bus.on('entity', onEntity);
  }, at);
  const made = await pg.evaluate(async (op) => (await import('/lib/net.js')).sendRequest(op.verb, op.args),
    OP.create('$box', { transform: { pos: at }, components: { mesh: { shape: 'box', size: [1, 1, 1] } } }));
  check('setup: the mesh component is created', made?.ok === true, JSON.stringify(made?.refused ?? made).slice(0, 300));
  await tryUntil('the part was realized and swept', () => pg.evaluate(() => !!globalThis.__meshWrapSwept), { ms: 60_000, step: 500 });
  // frames, so the weather's spread wrap drains and both meshes are drawn (lit and into the sun's shadow map)
  const r = await pg.evaluate(async () => {
    for (let i = 0; i < 90; i++) await new Promise((f) => requestAnimationFrame(f));
    const { part, control, pb, cb } = globalThis.__meshWrapSwept;
    const same = (m, b) => [m.colorNode, m.roughnessNode, m.metalnessNode].every((n, i) => n === b[i]);
    return { marks: { noWet: part.userData.noWet ?? null, noCloudShadow: part.userData.noCloudShadow ?? null },
      envWrapped: part.material.userData.envWrapped === true, partUntouched: same(part.material, pb), controlClouded: control.material.colorNode !== cb[0], controlWetted: control.material.roughnessNode !== cb[1] };
  });
  // the part's programs: wait for its lit build and its depth build (a frame may draw before the shadow pass reaches it)
  const built = () => pg.evaluate(() => globalThis.__meshWrapBuilt);
  await tryUntil('the part has a lit and a shadow program', async () => { const b = await built();
    return b.some((x) => x.who === 'part' && !/ShadowMaterial/.test(x.material)) && b.some((x) => x.who === 'part' && /ShadowMaterial/.test(x.material)); }, { ms: 120_000, step: 1000 });
  const b = await built(), backend = await pg.evaluate(async () => (await import('./lib/core.js')).backendName());
  const lit = b.filter((x) => x.who === 'part' && !/ShadowMaterial/.test(x.material)), depth = b.filter((x) => x.who === 'part' && /ShadowMaterial/.test(x.material));
  const ctl = b.filter((x) => x.who === 'control' && !/ShadowMaterial/.test(x.material));
  const sizes = { backend, lit: lit.map((x) => x.fs), depth: depth.map((x) => x.fs), control: ctl.map((x) => x.fs) };
  // both halves, each by a node only it replaces: the sky's cloud wrap sets colorNode at once, and only the weather's wetness
  // (drained a few materials a frame) replaces roughnessNode, so the 90 frames above had to be enough for it to arrive
  check('control: both sweeps reached an unmarked mesh beside the part (sky: colour, weather: roughness)', r.controlClouded === true && r.controlWetted === true, JSON.stringify(r));
  check('the part is marked for the toolkit sweeps to skip it (noWet + noCloudShadow)', r.marks.noWet === true && r.marks.noCloudShadow === true, JSON.stringify(r.marks));
  check('…and the sweep left its material as we dressed it (our wrap, once: colour, roughness, metalness unchanged)', r.envWrapped && r.partUntouched === true, JSON.stringify(r));
  check(`its lit program is the marked size (every build read, 1000 < fs < ${LIT_MAX} chars)`, lit.length > 0 && lit.every((x) => x.fs > 1000 && x.fs < LIT_MAX), JSON.stringify(lit.map((x) => x.fs)));
  check(`its shadow-pass program carries no colour graph (every build read, 1000 < fs < ${SHADOW_MAX} chars)`, depth.length > 0 && depth.every((x) => x.fs > 1000 && x.fs < SHADOW_MAX), JSON.stringify(depth.map((x) => x.fs)));
  check('no page errors', errs.length === 0, errs.slice(0, 3).join(' | '));
  console.log(`[mesh-wrap-once] ${JSON.stringify({ ...sizes, ...r })}`);   // last before the tally, one line, so a pass keeps the numbers
} catch (e) { check('probe ran', false, e.message); }
finally { try { await browser.close(); } catch {} try { await world.close(); } catch {} }
done();
