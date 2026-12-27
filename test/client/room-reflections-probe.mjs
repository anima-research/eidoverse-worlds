// gate: lane=browser os=linux also=mirrors:"--mirrors"
// room-reflections — a room's reflections (client/lib/render/reflection-probe.js) as pixels: a world owner builds a red-walled room
// round a chrome ball, with another chrome ball outdoors, and puts a reflection-probe on the room. WebGL 2 (headless Chromium's
// WebGPU device dies at once); the WebGPU picture is a person's to look at. What the order of overlapping boxes is, and what the
// door takes, are test/shared/shape-render-test.ts's.
//   BUN_RUNTIME_TRANSPILER_CACHE_PATH=0 bun test/client/room-reflections-probe.mjs [--mirrors]
// Two suites, each on its own page: bare (the reflections, rows RP) and `--mirrors` (rows MR). Together they took 89 to 286 s on
// GitHub's Ubuntu runners, by how fast the runner draws in software, and passed the 300 s limit on the slowest (12-26).
// Rows MR: a mirror (render/mirrors.js) drawn by the real frame: my own body, hidden from my eyes in first person, and nothing drawn for me alone.
// Mutations, each seen red (12-22): the box never found (RP1); the sky's slab read a row's height off (RP2); the room's blurred
// picture given to matte surfaces too (RP3: so it was, till the row on a surface with no sheen); the rooms in a texture of their own beside the sky's (RP4); a material's colour
// left out of static-room.js signatureOf (RP5); the twin scene's programs made without the cluster grid, so the lamp went out as
// the probe came in (RP3's wall).
import { launchBrowser, ownedWorld, checker, evalTimeout } from '../harness/probe-harness.mjs';
import { SKY_GUARD } from '../harness/sky-guard.mjs';
import { until, pause } from '../gate/wait.ts';
const { check, done } = checker(), MIRRORS = process.argv.includes('--mirrors');
const world = await ownedWorld({ owner: 'labby', worlds: ['lab'], env: { TRUST_NAMES: '1' } });
const { browser, page } = await launchBrowser({ viewport: { width: 320, height: 180 } });
try {
  const pg = await page(), errs = []; pg.on('pageerror', (e) => errs.push(String(e).slice(0, 200))); pg.on('console', (m) => { if (m.type() === 'error' && /TSL|THREE|shader|INVALID/i.test(m.text())) errs.push(m.text().slice(0, 200)); });
  await pg.addInitScript(SKY_GUARD);
  // slots=0: the room's lamp is lit by the cluster grid (render/cluster-lights.js), as every lamp past the pool is
  await pg.goto(`${world.origin}/?world=lab&name=labby&key=${world.key}&lite=0&webgl=1&slots=0`, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await pg.waitForFunction(() => document.getElementById('splash')?.classList.contains('gone') && !!globalThis.EW?.me?.(), null, { timeout: 200000 });
  const ev = (f, a) => evalTimeout(pg, f, a, 200000), wait = (what, f, ms = 90000) => until(what, () => pg.evaluate(f), { ms, step: 100 });
  await ev(async () => { (await import('/lib/settings.js')).settings.set('quality.fullDetail', true);   // software drawing is slow: the governor would shrink the picture between two that are compared
    globalThis.__t = { sendRequest: (await import('/lib/net.js')).sendRequest }; });
  if (!MIRRORS) {
  const ids = await ev(async () => {
    const { sendRequest } = __t, { THREE, renderer, scene } = await import('/lib/core.js'), R = await import('/lib/render/render.js');
    const mk = async (label, pos, c) => { const a = await sendRequest('create', { id: '$n', components: { label, transform: { pos, q: [0, 0, 0, 1], scale: [1, 1, 1] }, ...c } }); if (!a.ok) throw new Error(JSON.stringify(a.refused)); return a.ids.$n; };
    const red = (label, pos, size) => mk(label, pos, { mesh: { shape: 'box', size }, 'hesperus/material': { color: 0xcc0000, roughness: 0.9, metalness: 0 } }), chrome = { mesh: { shape: 'sphere', size: [1, 1, 1] }, 'hesperus/material': { color: 0xffffff, metalness: 1, roughness: 0.02 } };
    await sendRequest('sky', { system: 'skymesh', hours: 13, rate: 0, clouds: 'clear' });
    await red('floor', [0, 0, 0], [4, 0.1, 4]); await red('roof', [0, 3, 0], [4, 0.1, 4]); await red('back', [0, 0, -2], [4, 3, 0.1]); const right = await red('right', [2, 0, 0], [0.1, 3, 4]); await red('front', [0, 0, 2], [4, 3, 0.1]);
    const left = await red('left', [-2, 0, 0], [0.1, 3, 4]); await mk('lamp', [0, 2.6, 0.6], { light: { kind: 'point', color: 0xffffff, intensity: 12, range: 8, daytime: 'full' } });
    const inside = await mk('ball', [0.6, 1, -0.6], chrome), outside = await mk('ball out', [8, 1, 0], chrome);
    // frames of our own, read in the task that draws them; drawn again until two agree (a program links in parallel and comes in late)
    const cam = new THREE.PerspectiveCamera(40, 320 / 180, 0.05, 200), cv = renderer.domElement, c2 = document.createElement('canvas'); c2.width = cv.width; c2.height = cv.height; const g = c2.getContext('2d', { willReadFrequently: true });
    const shot = async (eye, at) => { cam.position.set(...eye); cam.lookAt(...at); cam.updateMatrixWorld(true); let was = null; for (let i = 0; i < 60; i++) { await new Promise((r) => requestAnimationFrame(r)); EW.me().root.visible = false; R.setWorldHold(true); renderer.setRenderTarget(null); renderer.toneMappingExposure = 1; renderer.render(scene, cam); g.drawImage(cv, 0, 0); R.setWorldHold(false); const d = g.getImageData(0, 0, c2.width, c2.height).data; if (was && i > 3 && d.every((v, k) => Math.abs(v - was[k]) <= 2)) return d; was = d; } return was; };
    // the most textures a lit program made so far reads
    const units = () => { const gl = renderer.backend.gl, kinds = ['SAMPLER_2D', 'SAMPLER_3D', 'SAMPLER_CUBE', 'SAMPLER_2D_SHADOW', 'SAMPLER_CUBE_SHADOW', 'SAMPLER_2D_ARRAY', 'SAMPLER_2D_ARRAY_SHADOW'].map((k) => gl[k]); let most = 0;
      for (const pl of renderer._pipelines.caches.values()) { if (!/skyRad/.test(pl.fragmentProgram?.code ?? '')) continue; const pr = renderer.backend.get(pl)?.programGPU; if (!pr) continue; let n = 0; for (let i = 0; i < gl.getProgramParameter(pr, gl.ACTIVE_UNIFORMS); i++) { const u = gl.getActiveUniform(pr, i); if (kinds.includes(u.type)) n += u.size; } most = Math.max(most, n); } return most; };
    Object.assign(__t, { mk, shot, units, pics: {},
      look: async (k) => { __t.pics[k] = { ball: await shot([0.6, 1.6, 1.4], [0.6, 1.5, -0.6]), out: await shot([8, 1.6, 2.5], [8, 1.5, 0]), wall: await shot([-0.8, 1.5, 0.5], [-2, 1.2, 0.4]), units: units() }; },
      at: (k, v, x, y) => { const i = ((Math.floor(y * c2.height) * c2.width) + Math.floor(x * c2.width)) * 4; return [...__t.pics[k][v].slice(i, i + 3)]; },
      // the mean and the most a colour moved between two pictures
      moved: (a, b, v) => { const p = __t.pics[a][v], q = __t.pics[b][v]; let m = 0, s = 0; for (let k = 0; k < p.length; k++) { const d = Math.abs(p[k] - q[k]); m = Math.max(m, d); s += d; } return { most: m, mean: +(s / p.length).toFixed(3) }; } });
    return { left, right, inside, outside };
  });
  await wait('the room stands loaded, under its sky', async () => { const { pending } = await import('/lib/render/scheduler.js'), { laneBusy } = await import('/lib/render/load-work.js'), S = await import('/lib/sky/sky.js'), { entities } = await import('/lib/world.js'); return pending() === 0 && !laneBusy() && !!S.skyImpl() && entities.size >= 9; });
  await ev(() => __t.look('none')); await pause('the clouds drift as long as the probe will take', 15000); await ev(() => __t.look('again'));   // twice: how much two pictures of the same thing differ here
  await ev(async () => { await __t.mk('probe', [0, 1.5, 0], { zone: { shape: 'box', size: [4, 3, 4] }, 'reflection-probe': {} }); });
  await wait('the room\'s picture is in its reflections', () => (EW.reflections().shown[0] === 1 && EW.reflections().installed) || !!EW.reflections().off); await ev(() => __t.look('room'));
  const shots = await ev(async (left) => { const n = EW.reflections().shots; await __t.sendRequest('set', { id: left, component: 'hesperus/material', value: { color: 0x00cc00, roughness: 0.9, metalness: 0 } }); return n; }, ids.left);
  await until('a second picture', () => pg.evaluate((n) => EW.reflections().shots > n, shots), { ms: 60000, step: 100 }).catch(() => {}); await ev(() => __t.look('green'));
  // two walls drawn by the same shader code, each with its own colour: one set of nodes for both, and the picture's own materials must read each wall's numbers
  const shots2 = await ev(async ([left, right]) => { const n = EW.reflections().shots, code = 'uniform vec3 tint; color = vec3(0.0); emissive = tint;';
    for (const [id, tint] of [[left, [0, 1, 0]], [right, [0, 0, 1]]]) { const a = await __t.sendRequest('set', { id, component: 'antra/shader', value: { code, params: { tint } } }); if (!a.ok) throw new Error(JSON.stringify(a.refused)); } return n; }, [ids.left, ids.right]);
  await until('a picture of both', () => pg.evaluate((n) => EW.reflections().shots > n, shots2), { ms: 60000, step: 100 }).catch(() => {}); await pause('a second one, if the walls came one by one', 4000); await ev(() => __t.look('code'));
  // the light the sky's image gives a surface with no sheen at all, in a world with no basic sky (whose image is only ever
  // reflected: sky.js SKY_MIRROR), with the probe and then without it
  await ev(async () => { const { THREE, scene } = await import('/lib/core.js'); const m = new THREE.Mesh(new THREE.SphereGeometry(0.4, 24, 12), new THREE.MeshPhysicalNodeMaterial({ color: 0xffffff, roughness: 1, metalness: 0, specularIntensity: 0 })); m.position.set(-0.8, 1.2, 0.4); scene.add(m);
    await __t.sendRequest('delete', { id: '@world', component: 'sky' }); });
  const matte = (k) => ev(async (k) => { __t.pics[k] = { matte: await __t.shot([-0.8, 1.4, 1.7], [-0.8, 1.2, 0.4]) }; }, k);
  await wait('the sky is gone', async () => !(await import('/lib/state.js')).state.st.sky && EW.reflections().shown[0] === 1); await matte('with');
  await ev(async () => { const { state } = await import('/lib/state.js'); for (const [id, e] of Object.entries(state.st.entities)) if (e['reflection-probe']) await __t.sendRequest('delete', { id }); });
  await wait('the probe is gone', () => !EW.reflections().installed); await matte('without');
  const r = await ev(() => ({ matte: [[0.5, 0.4], [0.45, 0.5], [0.55, 0.5], [0.5, 0.6]].map(([x, y]) => [__t.at('with', 'matte', x, y), __t.at('without', 'matte', x, y)]), off: EW.reflections().off, sky: __t.at('none', 'ball', 0.5, 0.4), room: __t.at('room', 'ball', 0.5, 0.4), outLit: __t.at('none', 'out', 0.5, 0.35), noise: __t.moved('none', 'again', 'out'), out: __t.moved('again', 'room', 'out'), wall: __t.moved('none', 'room', 'wall'), units: [__t.pics.none.units, __t.pics.room.units], left: [__t.at('room', 'ball', 0.4, 0.5), __t.at('green', 'ball', 0.4, 0.5)], code: [0.4, 0.6].map((x) => __t.at('code', 'ball', x, 0.5)) }));
  console.log('  ·', JSON.stringify(r));
  check('RP1 inside the box a chrome ball reflects the red room, where it had the sky', !r.off && r.sky[2] > r.sky[0] && r.room[0] > 40 && r.room[0] > 2 * r.room[2], JSON.stringify([r.off, r.sky, r.room]));
  check('RP2 outside it a chrome ball looks as it did with no probe in the world', Math.max(...r.outLit) > 40 && r.out.mean <= r.noise.mean + 0.2, JSON.stringify([r.out, r.noise]));
  check('RP3 a surface with no sheen inside is lit as it was', r.matte.every(([a, b]) => Math.max(...b) > 40 && a.every((v, k) => Math.abs(v - b[k]) <= 3)), JSON.stringify(r.matte));
  check('RP3 …and so is a matte wall under a basic sky, by a lamp past the light pool', r.wall.mean <= 0.1 && r.wall.most <= 5, JSON.stringify(r.wall));
  check('RP4 a lit material reads no more textures than before (WebGL 2 allows 16)', r.units[0] > 0 && r.units[1] <= r.units[0], JSON.stringify(r.units));
  check('RP5 a wall painted green is green in the ball', r.left[0][0] > r.left[0][1] && r.left[1][1] > r.left[1][0], JSON.stringify(r.left));
  check('RP6 two walls with one shader code and two colours are each their own colour in the ball', r.code[0][1] > 2 * r.code[0][2] && r.code[1][2] > 2 * r.code[1][1], JSON.stringify(r.code));
  } else {
  // a mirror: me in first person before it, a magenta mark on my (hidden) body, a cyan builder's mark beside it, and a second mirror facing the first behind me
  const mir = await ev(async () => { const { settings } = await import('/lib/settings.js'), C = await import('/lib/player/controller.js'), R = await import('/lib/render/render.js'), { THREE, renderer, scene } = await import('/lib/core.js'), { settleMirrors } = await import('/lib/render/mirrors.js'), S = Math.SQRT1_2;
    settings.set('render.mirrors', 'full'); const glass = { mesh: { shape: 'plane', size: [1.6, 0.05, 1.6] }, mirror: {} };
    const at = C.myState.pos.clone();   // where I stand: a far jump is taken back by the server
    for (const [z, q] of [[1.6, [-S, 0, 0, S]], [-1.6, [S, 0, 0, S]]]) { const a = await __t.sendRequest('create', { id: '$m', components: { label: 'mirror', transform: { pos: [at.x, at.y + 1.5, at.z + z], q, scale: [1, 1, 1] }, ...glass } }); if (!a.ok) throw new Error(JSON.stringify(a.refused)); }
    const me = EW.me(), mark = (color, x, parent) => { const m = new THREE.Mesh(new THREE.BoxGeometry(0.3, 0.3, 0.3), new THREE.MeshBasicNodeMaterial({ color, toneMapped: false, fog: false })); m.position.set(x, 1.5, 0); m.frustumCulled = false; parent.add(m); return m; };
    mark(0xff00ff, 0.3, me.vrm.scene); const aid = mark(0x00ffff, 0, scene); aid.userData.isGizmo = true;
    const cv = renderer.domElement, c2 = document.createElement('canvas'); c2.width = cv.width; c2.height = cv.height; const g = c2.getContext('2d', { willReadFrequently: true });
    const look = async (seen) => { let r; for (let i = 0; i < 40; i++) { await new Promise((q) => requestAnimationFrame(q)); C.myState.pos.copy(at); C.setCamYaw(Math.PI); C.setCamPitch(0.32); aid.position.set(at.x - 0.4, at.y + 1.5, at.z - 0.8); const c = document.querySelector('canvas'); if (!C.firstPerson) c.dispatchEvent(new WheelEvent('wheel', { deltaY: -200, cancelable: true }));
      const p0 = EW.mirrors().passes; settleMirrors(); R.renderWorld(); g.drawImage(cv, 0, 0); const d = g.getImageData(0, 0, c2.width, c2.height).data; let mag = 0, cyan = 0; for (let k = 0; k < d.length; k += 4) { const [R, G, B] = [d[k], d[k + 1], d[k + 2]]; if (Math.min(R, B) > 100 && Math.min(R, B) - G > 60) mag++; if (Math.min(G, B) > 100 && Math.min(G, B) - R > 60) cyan++; }
      r = { mag, cyan, passes: EW.mirrors().passes - p0, live: EW.mirrors().live.length, n: EW.mirrors().mirrors.length, fp: C.firstPerson, hidden: !me.vrm.scene.visible, failed: EW.mirrors().failed }; if (i > 12 && (mag > 20) === seen) break; } return r; };
    const on = await look(true); settings.set('render.mirrors', 'people'); const people = await look(true); settings.set('render.mirrors', 'off'); const off = await look(false); return { on, people, off }; });
  console.log('  ·', JSON.stringify(mir));
  check('MR1 in first person my own body, hidden from my eyes, is in the mirror, with only people in it too; with mirrors off it is not', mir.on.fp && mir.on.hidden && mir.on.mag > 20 && mir.people.mag > 20 && mir.off.mag === 0 && !mir.on.failed, JSON.stringify(mir));
  check('MR2 a builder\'s mark, drawn for me alone, is not in it', mir.on.mag > 20 && mir.on.cyan === 0 && mir.off.fp, JSON.stringify(mir.on));
  check('MR3 two mirrors facing each other: the world is drawn once more, for the one in view', mir.on.n === 2 && mir.on.live === 1 && mir.on.passes === 1 && mir.off.passes === 0, JSON.stringify(mir));
  // a mirror seen for a moment while the queue that makes shaders is busy, and out of sight when its turn comes
  const late = await ev(async () => { const { settings } = await import('/lib/settings.js'), C = await import('/lib/player/controller.js'), { renderer } = await import('/lib/core.js'), { warm } = await import('/lib/render/warm-queue.js'), S = Math.SQRT1_2, at = C.myState.pos.clone();
    const frames = async (n, yaw, stop = () => false) => { for (let i = 0; i < n && !stop(); i++) { C.setCamYaw(yaw); await new Promise((q) => requestAnimationFrame(q)); } };
    for (const id of EW.mirrors().mirrors) await __t.sendRequest('delete', { id }); await frames(400, 0, () => !EW.mirrors().mirrors.length);
    let made = 0, go; const compile = renderer.compileAsync; renderer.compileAsync = function (s, cam, ...more) { if (cam?.name === 'mirror') made++; return compile.call(this, s, cam, ...more); };
    void warm('a long one', () => new Promise((q) => { go = q; }), { p: -5 }); await frames(400, 0, () => !!go); settings.set('render.mirrors', 'full');
    await __t.sendRequest('create', { id: '$m', components: { label: 'mirror', transform: { pos: [at.x, at.y + 1.5, at.z + 1.6], q: [-S, 0, 0, S], scale: [1, 1, 1] }, mesh: { shape: 'plane', size: [1.6, 0.05, 1.6] }, mirror: {} } });
    await frames(400, Math.PI, () => EW.mirrors().mirrors.length === 1); await frames(15, Math.PI); const early = EW.mirrors().live.length; await frames(8, 0); go(); await warm('after it', () => {}, { p: 99 }); await frames(5, 0); const away = made;
    await frames(600, Math.PI, () => EW.mirrors().live.length === 1); renderer.compileAsync = compile; return { early, away, made, live: EW.mirrors().live.length }; });
  check('MR4 a mirror out of sight when the turn to make its shaders comes has them made when it is next seen, before it is drawn', late.early === 0 && late.away === 0 && late.live === 1 && late.made === 1, JSON.stringify(late));
  }
  check('no shader or page errors', errs.length === 0, errs.slice(0, 3).join(' | '));
} catch (e) { check('probe ran', false, e.message); }
finally { try { await browser.close(); } catch {} try { await world.close(); } catch {} }
done();
