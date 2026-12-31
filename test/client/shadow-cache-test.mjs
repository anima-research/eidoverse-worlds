// A LAMP'S SHADOW MAP IS DRAWN AGAIN ONLY WHEN SOMETHING IT SHOWS HAS CHANGED (client/lib/render/shadow-cache.js).
//
// A point lamp's map is six passes of everything it reaches. Drawn every frame, one lamp was 90 to 160 draw calls in the greybox
// room. Godot redraws a positional shadow only when it is dirty (renderer_scene_cull.cpp at 8f2e46bca3, :230-232, :1738-1746,
// :3635-3670). Here, once a frame at scene.onBeforeRender, what each lamp's map would show is compared with what it showed, and the
// changed ones are drawn there, at most the budget of them (oldest-stale first).
//
// A frame here is what the client does: updateRig (arms the check), the renderer's matrix update, the first view render's
// scene.onBeforeRender (the check, and the drawing: `passes` counts the faces drawn). Rows read rigDebug().shadows.places[].cache.
// Each boot state runs as a child (`--case <name>`).
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { plugin } from 'bun';
import { stubResolve } from '../harness/stub.ts';
import { suite } from '../gate/suite.ts';
GlobalRegistrator.register();
HTMLCanvasElement.prototype.getContext = function () { const a = new Proxy(function () {}, { get: (_t, k) => (k === 'width' ? 100 : a), apply: () => a, set: () => true }); return new Proxy({}, { get: (_t, k) => (k === 'measureText' ? () => ({ width: 100 }) : a), set: () => true }); };
const HERE = import.meta.dir; const here = (p) => `${HERE}/${p.replace(/^\.\//, '')}`;
const ARGV = process.argv.slice(2);
const argOf = (f) => { const i = ARGV.indexOf(f); return i < 0 ? null : ARGV[i + 1]; };
const CASE = argOf('--case');

// main: four shadowed lamps at full detail; default: the medium quality's; nocache: ?shadowcache=0, the lab's A/B switch;
// still: the still things past the sun's list, on a renderer that remembers what was drawn into each map
const CASES = { main: { dial: '4', url: '' }, starve: { dial: '4', url: '' }, default: { dial: null, url: '' }, nocache: { dial: '4', url: '?shadowcache=0' }, still: { dial: '4', url: '' } };

if (CASE) {
  const C = CASES[CASE];
  globalThis.happyDOM?.setURL?.(`http://localhost/${C.url}`);
  plugin({ name: 'core-stub', setup(build) {
    stubResolve(build, /^(\.\.?\/)+core\.js$/, () => ({ path: here('../stubs/core-stub.mjs') }));
    stubResolve(build, /^(\.\.?\/)+base\.js$/, () => ({ path: here('../stubs/core-stub.mjs') }));
    stubResolve(build, /^(\.\.?\/)+(render\/)?warm-queue\.js$/, () => ({ path: here('../stubs/lod-client-stub.mjs') }));   // warmDepth resolves at once
    if (CASE === 'main') stubResolve(build, /^\.\/render\.js$/, () => ({ path: here('../stubs/render-world-stub.mjs') }));   // capture.js's renderWorld (SN1)
  } });
  localStorage.removeItem('ew-shadows');
  localStorage.removeItem('ew-shadow-res');
  if (C.dial == null) localStorage.removeItem('ew-lamp-shadows'); else localStorage.setItem('ew-lamp-shadows', C.dial);
  const stub = await import('../stubs/core-stub.mjs');
  const { THREE, camera, renderer } = stub;
  // the stub's scene is inert; this one is a real graph, so the rig's rigGroup and the test's things live in it
  const world = new THREE.Scene();
  Object.assign(stub.scene, { add: (...o) => world.add(...o), remove: (...o) => world.remove(...o), children: world.children, visible: true, layers: world.layers });
  const scene = stub.scene;
  const rig = await import('../../client/lib/render/light-rig.js');
  const { settings } = await import('../../client/lib/settings.js');
  const rows = [];
  const check = (name, ok, note = '') => rows.push([name, Boolean(ok), typeof note === 'string' ? note : JSON.stringify(note)]);
  const out = () => { console.log(`__RESULT__${JSON.stringify(rows)}`); process.exit(0); };

  camera.position.set(0, 1.6, 0); camera.updateMatrixWorld(true);   // looking down -Z
  let passes = 0; renderer.render = () => { passes++; };   // a face of a lamp's map
  let t = 1000;
  /** One client frame (see the header); `cams` are the frame's view renders (an XR mirror is a second one). */
  const frame = (ms = 16, cams = [camera]) => {
    rig.updateRig(t += ms);
    world.updateMatrixWorld(true); camera.updateMatrixWorld(true);
    for (const cam of cams) {
      scene.onBeforeRender(renderer, scene, cam, null);
    }
  };
  const frames = (n, ms) => { for (let i = 0; i < n; i++) frame(ms); };
  const settle = () => { frames(3, 700); frames(4); };   // past a re-rank and a hand-over, then a few frames
  const d = () => rig.rigDebug();
  const row = (k) => d().shadows.places.find((p) => p.holder === k) ?? null, cache = (k) => row(k)?.cache ?? {};
  const ho = (k) => cache(k)?.handoffs ?? NaN;
  /** handoffs per key over `fn` (which runs frames) */
  const over = (keys, fn) => { const a = keys.map(ho); fn(); return keys.map((k, i) => ho(k) - a[i]); };
  const box = (pos, s = 0.5) => { const m = new THREE.Mesh(new THREE.BoxGeometry(s, s, s), new THREE.MeshStandardMaterial()); m.position.set(...pos); m.castShadow = true; world.add(m); return m; };

  if (CASE === 'nocache') {
    rig.requestLight('room:a', { authored: true, intensity: 20, range: 5, shadows: true, pos: [0, 2, -4] });
    settle(); const [n] = over(['room:a'], () => frames(10));
    check('N1 ?shadowcache=0: a lamp\'s map is drawn every frame, and it casts', n === 10 && rig.shadowCacheOn() === false && row('room:a')?.drawing === true, { n, row: row('room:a') });
    out();
  }

  if (CASE === 'default') {
    // the body lamp, its skinned body round it: no world light asks
    const bones = [new THREE.Bone()]; const skel = new THREE.Skeleton(bones);
    const geo = new THREE.BoxGeometry(0.4, 1.6, 0.3);
    const n = geo.attributes.position.count;
    geo.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(new Array(n * 4).fill(0), 4));
    geo.setAttribute('skinWeight', new THREE.Float32BufferAttribute(new Array(n * 4).fill(0).map((_, i) => (i % 4 ? 0 : 1)), 4));
    const body = new THREE.SkinnedMesh(geo, new THREE.MeshStandardMaterial()); body.add(bones[0]); body.bind(skel);
    body.position.set(0, 0.8, -1.5); body.castShadow = true; world.add(body);
    rig.requestLight('lamp:body:me:0', { keep: true, intensity: 8, range: 12, shadows: true, body: true, pos: [0, 1.3, -1.5] });
    rig.requestLight('complight:room', { authored: true, intensity: 10, range: 6, pos: [2, 2, -3] });   // a world lamp that did not ask
    box([0.5, 0.25, -2]);
    settle();
    const k = 'lamp:body:me:0';
    check('D1 (setup) the body lamp alone has a map', d().shadows.places.filter((p) => p.holder).length === 1 && !!row(k), d().shadows.places);
    const [n30] = over([k], () => frames(30));
    check('D2 the body lamp lights a skinned, moving body: its map is drawn every frame', n30 === 30 && cache(k).reason === 'deforming', { n30, c: cache(k) });
    out();
  }

  if (CASE === 'starve') {
    // OVER BUDGET, THE VIEW GOES FIRST, AND NOTHING WAITS FOREVER: four casting lamps, each over a caster that moves every
    // frame, two in view and two behind, budget 2. Ordered by staleness alone the four took turns (30 redraws of 60 each
    // in view, cold read 12-07 exp-starve); left out of view for good, the two behind would never redraw.
    const lamps = { 'front:1': [-2, 2, -4], 'front:2': [2, 2, -4], 'back:1': [-2, 2, 8], 'back:2': [2, 2, 8] };
    for (const [k, pos] of Object.entries(lamps)) { rig.requestLight(k, { authored: true, intensity: 20, range: 3, shadows: true, pos }); box([pos[0], 0.25, pos[2]]).material.positionNode = { isNode: true }; }
    settle();
    const keys = Object.keys(lamps), n = over(keys, () => frames(60));
    check('ST1 four dirty lamps, budget 2: the two in view redraw nearly every frame, and the two behind still redraw', rig.shadowUpdateBudget() === 2 && n[0] >= 56 && n[1] >= 56 && n[2] >= 1 && n[3] >= 1, Object.fromEntries(keys.map((k, i) => [k, n[i]])));
    out();
  }

  if (CASE === 'still') {
    // what each map holds: 'texture/layer' → 'face id' → { o, m: where it stood, as: how much of it }. Drawn over what is there, a thing that moved is there twice
    const maps = new Map(), F = new THREE.Frustum(), M = new THREE.Matrix4(); let rt = null, layer = 0, fn = null, drew = [];
    const held = (r = rt, l = layer) => { const k = `${r.texture.name}/${l}`; if (!maps.has(k)) maps.set(k, new Map()); return maps.get(k); };
    const at = (o) => o.matrixWorld.elements.map((x) => +x.toFixed(4)).join();
    Object.assign(renderer, { getRenderTarget: () => rt, setRenderTarget: (r, l = 0) => { rt = r; layer = l; }, getRenderObjectFunction: () => fn, setRenderObjectFunction: (f) => { fn = f; }, _textures: { updateRenderTarget: (r) => { for (const k of maps.keys()) if (k.startsWith(`${r.texture.name}/`)) maps.delete(k); } },
      renderObject(o) { const f = rt.viewport.toArray().slice(0, 2).join(), key = `${f} ${o.id} ${at(o)}`, as = o.userData.shadowFade ?? 1, had = held().get(key); drew.push(o); held().set(key, { o, m: at(o), as: Math.max(as, had?.as ?? 0) }); },
      render(sc, cam) {
        const name = sc.children[0]?.material?.name; if (name === 'shadow wipe') { held().clear(); return; }
        if (name === 'shadow static copy') { const from = maps.get(`LampShadowStatic/${sc.userData.layer.value}`) ?? new Map(); maps.set(`${rt.texture.name}/${layer}`, new Map(from)); return; }
        if (renderer.autoClear) held().clear();
        F.setFromProjectionMatrix(M.multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse.copy(cam.matrixWorld).invert()));
        world.traverseVisible((o) => { if (o.isMesh && o.layers.test(cam.layers) && (!o.frustumCulled || F.intersectsObject(o))) fn(o, sc, cam, o.geometry, o.material, null, null, null, null); });
      } });
    const mapOf = (k) => { const r = row(k), o = new THREE.Vector3(...r.pos); return [...(maps.get(`LampShadow/${r?.layer}`)?.values() ?? [])].filter((e) => { const [x, y, z] = e.m.split(',').slice(12).map(Number), g = e.o.geometry.boundingSphere; return o.distanceTo(new THREE.Vector3(x, y, z)) < r.far + g.radius; }); };   // past its light a map may hold what it likes: no surface there reads it
    const { offerToLamps } = await import('../../client/lib/render/shadow-cache.js');
    const inMap = (k, o) => mapOf(k).filter((e) => e.o === o).reduce((a, e) => Math.max(a, e.as), 0);
    const tick = async (n = 1, ms = 16) => { for (let i = 0; i < n; i++) { frame(ms); await Promise.resolve(); await Promise.resolve(); await Promise.resolve(); } };
    const soft = (more = {}) => { const m = new THREE.MeshStandardMaterial(more); m.userData.shadowFade = true; return m; };
    const things = new Map(), thing = (id, pos, size, mat = soft()) => { const g = new THREE.Group(), m = new THREE.Mesh(new THREE.BoxGeometry(...size), mat); g.position.set(...pos); g.add(m); world.add(g); g.updateMatrixWorld(true); rig.registerCaster(id, g); things.set(id, m); return m; };
    const lose = (id) => { const m = things.get(id); rig.releaseCaster(id); world.remove(m.parent); things.delete(id); };
    const lamp = (id, pos, range = 5) => rig.requestLight(id, { authored: true, intensity: 20, range, shadows: true, pos });
    rig.setCasterBudget(2); lamp('a', [0, 2.4, 0]); lamp('b', [6, 2.4, 0]);
    thing('wallA', [0, 1.4, -3], [6, 2.8, 0.1]); thing('wallB', [6, 1.4, -3], [6, 2.8, 0.1]);   // the sun's two
    const sofa = thing('sofa', [-1.5, 0.4, 1], [1.6, 0.8, 0.9]), cat = thing('cat', [1, 0.1, 0.5], [0.3, 0.2, 0.2]); for (let i = 0; i < 38; i++) thing(`cup${i}`, [(i % 19) * 0.45 - 1.5, 0.5 + (i > 18 ? 0.5 : 0), -2], [0.1, 0.12, 0.1]);
    await tick(200);
    const whole = (k) => [...things].filter(([, m]) => inMap(k, m) === 1).length;
    check('ST2 past the sun\'s two, the sofa, the cat and the cups are in the maps of the lamps that reach them, and castShadow stays the sun\'s list', inMap('a', sofa) === 1 && inMap('a', cat) === 1 && inMap('b', sofa) === 0 && !sofa.castShadow && [...things.values()].filter((m) => m.castShadow).length === 2 && whole('a') + whole('b') >= 42, [whole('a'), whole('b')]);
    { let n = 0; for (const m of things.values()) { const w = m.matrixWorld; Object.defineProperty(m, 'matrixWorld', { configurable: true, get() { n++; return w; } }); }
      rig.updateRig(t += 16); world.updateMatrixWorld(true); n = 0; const d0 = drew.length; scene.onBeforeRender(renderer, scene, camera, null); const one = n; n = 0; rig.updateRig(t += 16); world.updateMatrixWorld(true); n = 0; scene.onBeforeRender(renderer, scene, camera, null); const two = n;
      for (const m of things.values()) { const w = m.matrixWorld; delete m.matrixWorld; Object.defineProperty(m, 'matrixWorld', { configurable: true, writable: true, value: w }); }
      check('ST3 in a still room nothing is drawn, and an eighth of the things is looked at in a frame, beside the sun\'s two', drew.length === d0 && one <= 2 + Math.ceil(42 / 8) && two <= 2 + Math.ceil(42 / 8) && one > 2, { one, two, of: things.size }); }
    // somebody walks past, on the sun's list
    { const s0 = cache('a').staticDraws; rig.setCasterBudget(3); const who = thing('who', [0, 0.9, 1.5], [0.7, 1.7, 0.5]); const go = async (n) => { let least = 1; for (let i = 0; i < n; i++) { who.parent.position.x = Math.sin(t / 900); await tick(); least = Math.min(least, inMap('a', cat), inMap('a', sofa)); } return least; };
      await go(60); const s1 = cache('a').staticDraws, least = await go(200), twice = mapOf('a').filter((e) => e.o === who && e.m !== at(who)).length;
      check('ST4 somebody walks past: the cat and the sofa stay in the map, nothing that stands is drawn again, and the walker is where he is and nowhere else', least === 1 && cache('a').staticDraws === s1 && inMap('a', who) > 0 && twice === 0, { least, s0, s1, now: cache('a').staticDraws, twice }); lose('who'); rig.setCasterBudget(2); await tick(120); }
    // a cup is put down
    { drew = []; const cup = thing('new', [0.5, 0.5, 1], [0.1, 0.1, 0.1]); let half = 0, left = 0; for (let i = 0; i < 80; i++) { await tick(); if (cup.userData.shadowFade !== undefined) left++; const n = inMap('a', cup); if (n > 0 && n < 1) half++; }
      check('ST5 a cup that is put down fades onto the map that is there, and nothing else is drawn again for it; the fade is the lamp\'s, not the thing\'s', inMap('a', cup) === 1 && half > 5 && left === 0 && drew.length > 0 && drew.every((o) => o === cup), { half, left, others: drew.filter((o) => o !== cup).length }); lose('new'); await tick(60);
      rig.setCasterBudget(3); const who = thing('who', [0, 0.9, 1.5], [0.7, 1.7, 0.5]); await tick(90); thing('new', [0.5, 0.5, 1], [0.1, 0.1, 0.1]); let x = 0, twice = 0; for (let i = 0; i < 60; i++) { who.parent.position.x += 0.02; if (inMap('a', things.get('new')) > 0 && !x) rig.updateRequest('a', { pos: [x = 0.02, 2.4, 0] }); await tick(); twice += mapOf('a').filter((e) => e.o === who && e.m !== at(who)).length; }
      check('ST12 the lamp is nudged while somebody walks and a cup fades in: the walker is not left where he was', x > 0 && twice === 0, { x, twice }); rig.updateRequest('a', { pos: [0, 2.4, 0] }); lose('who'); lose('new'); rig.setCasterBudget(2); await tick(120); }
    // small things that move: a door's length of time, and longer
    { let least = 1; const push = async (n, m = cat) => { for (let i = 0; i < n; i++) { m.parent.rotation.y += 0.03; await tick(); least = Math.min(least, inMap('a', m)); } };
      await push(60); await tick(80); const door = least, late = []; await push(1); for (let i = 0; i < 9; i++) await tick(); await push(110); const gone = inMap('a', cat), others = inMap('a', sofa);
      await tick(20); const still = inMap('a', cat); for (let i = 0; i < 40; i++) { await tick(); late.push(inMap('a', cat)); }
      check('ST6 the cat pushed about for a second keeps her shadow; one that goes on moving fades out, the sofa beside her does not, and she fades in again when she has stood for half a second', door === 1 && gone === 0 && others === 1 && still === 0 && late.at(-1) === 1 && late.some((x) => x > 0 && x < 1), { door, gone, others, still, late: late.at(-1) }); }
    // a clock's hand, a blinking sign: once a second
    { await tick(700); const s0 = cache('a').staticDraws; cat.parent.rotation.y += 0.1; await tick(60); const nudge = cache('a').staticDraws - s0; await tick(700); const run = async (f) => { const s1 = cache('a').staticDraws; let late = 0, d = 0; for (let i = 0; i < 10; i++) { f(i); await tick(10); const es = mapOf('a').filter((e) => e.o === cat); if (cat.parent.visible ? !es.length || es.some((e) => e.m !== at(cat)) : es.length) late++; const d0 = drew.length; await tick(52); d += drew.length - d0; } return [cache('a').staticDraws - s1, late, d]; };
      const turned = await run(() => { cat.parent.rotation.y += 0.1; }); await tick(700); const back = [cache('a').still, cache('a').dynamicCount], blinked = await run((i) => { cat.parent.visible = i % 2 === 1; }); await tick(700);
      check('ST14 a cat that turns once a second, or is hidden and shown, has the lamp draw everything again twice and not each time, and is where she is; nudged once it is one drawing; quiet for ten seconds she is in the kept map again', nudge === 1 && [turned, blinked].every(([n, late, idle]) => n === 2 && late === 0 && idle === 0) && back[1] === 0 && inMap('a', cat) === 1, { nudge, turned, blinked, back }); }
    // the lamp itself
    { let x = 0; const carry = (n) => { return (async () => { for (let i = 0; i < n; i++) { rig.updateRequest('a', { pos: [x += 0.01, 2.4, 0] }); await tick(); } })(); }, wall = things.get('wallA');
      await carry(1); const nudged = inMap('a', cat); await tick(70); await carry(5); const going = [inMap('a', cat), inMap('a', wall)], d0 = drew.length; await carry(1); const list = new Set(drew.slice(d0)).size; await tick(25); const set = inMap('a', cat); const a0 = cache('a'); await tick(35); const a1 = cache('a');
      check('ST7 a lamp that is carried shows the sun\'s list and no more; set down it has them all again after half a second, in three drawings over what is there; nudged once it loses nothing', nudged === 1 && going.join() === '0,1' && list <= 2 && set === 0 && inMap('a', cat) === 1 && inMap('a', wall) === 1 && a1.addDraws - a0.addDraws === 3 && a1.staticDraws === a0.staticDraws, { nudged, going, list, set, adds: a1.addDraws - a0.addDraws, statics: a1.staticDraws - a0.staticDraws }); }
    { let x = 60; lamp('hand', [x, 2, 0]); await tick(60); const carry = async (n) => { for (let i = 0; i < n; i++) { rig.updateRequest('hand', { pos: [x += i % 2 ? 0.01 : -0.01, 2, 0] }); await tick(); } }; await carry(10);
      thing('dish', [60, 0.5, 0], [0.2, 0.2, 0.2]); const known = () => d().casterList.find((c) => c.id === 'dish').lamps; await carry(80); const passing = known(); await tick(120);
      check('ST11 a lamp that is carried past brings no new thing in, for its map would not show it; standing, it does', !passing && known() && inMap('hand', things.get('dish')) === 1, { passing, now: known() }); lose('dish');
      for (const [i, z] of [-9, 9, 12].entries()) lamp(`more${i}`, [0, 2, z], 3); rig.updateRequest('hand', { pos: [x = 4, 2, 4] }); await tick(120); const from = row('hand').near; await carry(10); let shown = 0; for (let i = 0; i < 90; i++) { rig.updateRequest('hand', { pos: [x += 0.5, 2, 4] }); await tick(); shown = Math.max(shown, cache('hand').rest); }
      check('ST13 carried on until it has to make do with a smaller map, it is still one that is carried', from === true && row('hand').near === false && shown === 0, { from, to: row('hand').near, shown }); for (let i = 0; i < 3; i++) rig.releaseLight(`more${i}`); rig.releaseLight('hand'); await tick(120); }
    // what bends is drawn every frame: the sun's things alone
    { const flag = thing('flag', [0.8, 1, 1], [0.4, 0.3, 0.02], soft({})); flag.material.positionNode = { isNode: true }; await tick(80); const small = inMap('a', flag), h0 = ho('a'); await tick(20); const idle = ho('a') - h0; flag.parent.scale.setScalar(12); await tick(120);
      check('ST8 a small thing that bends is in no lamp\'s map, and costs none; grown onto the sun\'s list it is', small === 0 && idle === 0 && flag.castShadow && inMap('a', flag) > 0, { small, idle, big: inMap('a', flag) }); lose('flag'); await tick(80); }
    // whatever happens, once it is quiet each map is as one drawn new, and until then holds nothing that is not there (for longer than a round of looks)
    { let seed = 7; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647, pick = () => [...things.keys()][Math.floor(rnd() * things.size)]; let wrong = null, ghosts = 0, n = 0; const age = new Map(), on = { a: true, b: true };
      const far = (m, l) => Math.max(0, m.getWorldPosition(new THREE.Vector3()).distanceTo(new THREE.Vector3(...l)) - m.geometry.boundingSphere.radius * m.matrixWorld.getMaxScaleOnAxis()), pos = { a: [0, 2.4, 0], b: [6, 2.4, 0] }; for (const k of ['a', 'b']) rig.updateRequest(k, { pos: pos[k] });
      const ops = [() => { const m = things.get(pick()); m.parent.position.x += rnd() - 0.5; }, () => { const m = things.get(pick()).parent; m.visible = !m.visible; }, () => thing(`r${n++}`, [rnd() * 8 - 1, rnd() * 2, rnd() * 4 - 2], [0.2, 0.2, 0.2]), () => { if (things.size > 20) lose(pick()); }, () => { const m = things.get(pick()); m.material = rnd() < 0.5 ? soft() : soft({ transparent: true, opacity: 0.2 }); },
        () => { const k = rnd() < 0.5 ? 'a' : 'b'; pos[k] = [pos[k][0] + rnd() - 0.5, 2.4, pos[k][2] + rnd() - 0.5]; rig.updateRequest(k, { pos: pos[k] }); }, () => { const k = rnd() < 0.5 ? 'a' : 'b'; on[k] = !on[k]; rig.updateRequest(k, { intensity: on[k] ? 20 : 0 }); }, () => rig.setCasterBudget(Math.floor(rnd() * 6)), () => { const m = things.get(pick()); m.geometry = new THREE.BoxGeometry(0.2, 0.1 + rnd() / 10, 0.2); m.geometry.computeBoundingSphere(); }];
      for (let round = 0; round < 60 && !wrong; round++) {
        const movers = [pick(), pick()], going = rnd() < 0.5;
        for (let i = 0; i < 40; i++) { if (rnd() < 0.4) ops[Math.floor(rnd() * ops.length)](); if (going) for (const id of movers) if (things.has(id)) things.get(id).parent.position.z += 0.01; await tick(1, 10 + Math.floor(rnd() * 30));
          for (const k of ['a', 'b']) { if (cache(k).stale || !on[k]) continue; const bad = new Set(mapOf(k).filter((e) => e.m !== at(e.o) || !e.o.parent?.visible || !e.o.parent.parent).map((e) => `${k} ${e.o.id} ${e.m}`)); for (const b of age.keys()) if (b.startsWith(k) && !bad.has(b)) age.delete(b); for (const b of bad) { age.set(b, (age.get(b) ?? 0) + 1); if (age.get(b) > 9) ghosts++; } } }
        for (const k of ['a', 'b']) { on[k] = true; rig.updateRequest(k, { intensity: 20 }); } await tick(160);
        for (const k of ['a', 'b']) { const map = mapOf(k); for (const [id, m] of things) { if (far(m, pos[k]) >= 5) continue; /* out of its light */ const want = m.parent.visible && !m.material.transparent, es = map.filter((e) => e.o === m), ok = es.every((e) => e.m === at(m) && e.as === 1) && want === es.length > 0; if (!ok) wrong ??= { round, k, id, want, as: es.map((e) => e.as), c: cache(k) }; } for (const e of map) if (![...things.values()].includes(e.o)) wrong ??= { round, k, stray: e.o.id }; }
      }
      check('ST9 sixty rounds of moving, hiding, bringing, taking, repainting and reshaping things, moving and switching lamps and changing the sun\'s list: once quiet, each lamp\'s map is as one drawn new', wrong === null, wrong);
      check('ST10 ...and on the way nothing stays in one that is no longer there', ghosts === 0, { ghosts }); }
    { const many = []; for (let i = 0; i < 4000; i++) { const m = new THREE.Mesh(sofa.geometry, sofa.material); m.position.set((i % 60) * 0.05 - 1.5, 0.3, Math.floor(i / 60) * 0.05 - 1.5); world.add(m); m.updateMatrixWorld(true); offerToLamps(m); many.push(m); } for (const k of ['a', 'b']) rig.updateRequest(k, { intensity: 20 }); await tick(60);
      let n = 0; for (const m of many) { const w = m.matrixWorld; Object.defineProperty(m, 'matrixWorld', { configurable: true, get() { n++; return w; } }); }
      rig.updateRig(t += 16); world.updateMatrixWorld(true); n = 0; scene.onBeforeRender(renderer, scene, camera, null); const looked = n;
      check('ST15 with four thousand things in a room a frame looks at no more than 256 of them', looked > 100 && looked <= 256, { looked }); }
    out();
  }

  // ---- CASE main ----
  check('M0 (setup) the cache on, budget 2', d().shadows.cache?.on === true && d().shadows.cache?.budget === 2, d().shadows.cache);
  rig.setShadowUpdateBudget(4);   // the rows below are about the dirty rule; the budget has its own section
  rig.requestLight('room:a', { authored: true, intensity: 20, range: 5, shadows: true, pos: [0, 2, -4] });
  rig.requestLight('room:b', { authored: true, intensity: 20, range: 5, shadows: true, pos: [3, 2, -12] });
  const chair = box([0, 0.25, -4]);          // under lamp a, out of b's reach (8.5 m off, range 5)
  const crate = box([-30, 0.25, -6]);        // out of every lamp's range
  frame();
  check('M9 the first frame a lamp asks, its map is drawn', (cache('room:a')?.handoffs ?? 0) >= 1 && (cache('room:b')?.handoffs ?? 0) >= 1, { a: cache('room:a'), b: cache('room:b') });
  settle();

  console.log('STILL ROOM');
  { const seen0 = passes;
    const [a, b] = over(['room:a', 'room:b'], () => frames(60));
    check('M1c ...and no face of any map is drawn in those frames', passes === seen0 && seen0 > 0, { passes, seen0 });
    check('M1 a still room: neither lamp\'s map is drawn again over 60 frames', a === 0 && b === 0, { a, b, ca: cache('room:a') });
    check('M1b ...and both still cast', row('room:a').drawing && row('room:b').drawing, d().shadows.places.map((s) => s.drawing)); }

  console.log('A CHAIR MOVED UNDER LAMP A');
  { chair.position.x += 0.3;
    const [a1, b1] = over(['room:a', 'room:b'], () => frame());
    check('M2 the chair moved: lamp a redraws that frame, lamp b does not', a1 === 1 && b1 === 0, { a1, b1 });
    check('M2b ...the reason is its matrix', cache('room:a').reason === 'matrix', cache('room:a'));
    const [a2] = over(['room:a'], () => frames(30));
    check('M2c ...and then it stops', a2 === 0, { a2 });
    chair.rotation.y = 0.4;
    const [a3] = over(['room:a'], () => frame());
    check('M2d a turn in place is a move', a3 === 1, { a3 });
    // an unlamped body (casters.js: render layer 2, which point lamps' shadowCasterMask leaves out) is drawn in no point
    // lamp's map, so its walking dirties none
    const walker = box([0.4, 0.25, -4]); walker.userData.renderLayers = 2; frames(3);
    walker.position.x += 0.3; walker.rotation.y = 0.7;
    const [a4] = over(['room:a'], () => frames(5));
    check('M2e a body that wears no lamp walks under lamp a: the point map does not redraw (bodies cast from the sun and spots only)', a4 === 0, { a4, c: cache('room:a') });
    walker.removeFromParent(); frames(2); }

  console.log('A CRATE MOVED OUT OF EVERY LAMP\'S RANGE');
  { crate.position.set(-0.5, 0.25, -14.5);   // into b's range (12 m, 3 m to the side)
    const [a2, b2] = over(['room:a', 'room:b'], () => frames(3));
    check('M3b moved INTO lamp b\'s range: b redraws once, a not', b2 === 1 && a2 === 0 && cache('room:b').reason === 'casters', { a2, b2, c: cache('room:b') });
    crate.position.set(-30, 0.25, -6);
    const [b3] = over(['room:b'], () => frames(3));
    check('M3c ...and out of it again: b redraws once (the shadow it left must go)', b3 === 1, { b3 }); }

  console.log('THE HOLDER');
  { rig.updateRequest('room:a', { pos: [0.2, 2, -4] });
    const [a] = over(['room:a'], () => frames(3));
    check('M4 the holder moves: a redraw, reason light', a === 1 && cache('room:a').reason === 'light', { a, c: cache('room:a') });
    rig.updateRequest('room:a', { range: 4 });
    const [a2] = over(['room:a'], () => frames(3));
    check('M4b its range changes (the far plane): a redraw', a2 === 1 && cache('room:a').reason === 'range', { a2, c: cache('room:a') });
    rig.updateRequest('room:a', { range: 5 }); frames(3);
    rig.releaseLight('room:a');
    rig.requestLight('room:a2', { authored: true, intensity: 20, range: 5, shadows: true, pos: [0.2, 2, -4] });   // the same place
    settle();
    check('M4c another lamp takes the place in the same spot: its map is its own drawing', ho('room:a2') >= 1 && row('room:a2').drawing, row('room:a2')); }
  const A = 'room:a2';

  console.log('A CASTER APPEARS, LEAVES, FLIPS, FADES');
  { const stool = box([0.5, 0.25, -3.5]);
    const [a] = over([A], () => frames(3));
    check('M5 a caster appears in range: one redraw', a === 1 && cache(A).reason === 'casters', { a, c: cache(A) });
    stool.castShadow = false;
    const [a2] = over([A], () => frames(3));
    check('M5b it stops casting (castShadow false): one redraw', a2 === 1, { a2 });
    stool.castShadow = true; frames(2);
    const g = new THREE.Group(); world.add(g); g.add(stool); frames(2);
    g.visible = false;
    const [a4] = over([A], () => frames(3));
    check('M5d its parent is hidden: one redraw', a4 === 1, { a4 });
    g.visible = true; frames(2);
    world.remove(g); frames(3);
    // the caster budget's own fade: a registered thing dithers in over FADE_MS through userData.shadowFade
    const thing = new THREE.Group(); thing.position.set(-0.6, 0.25, -4.2);
    const mat = new THREE.MeshStandardMaterial(); mat.userData.shadowFade = true;
    thing.add(new THREE.Mesh(new THREE.BoxGeometry(0.4, 0.4, 0.4), mat)); world.add(thing); thing.updateMatrixWorld(true);
    rig.registerCaster('fade-thing', thing);
    const tick = async (ms) => { frame(ms); for (let i = 0; i < 4; i++) await Promise.resolve(); };
    for (let i = 0; i < 10 && !d().casterList.find((c) => c.id === 'fade-thing')?.casting; i++) await tick(310);   // warm, then flip (the fade starts at 0)
    const casting = () => d().casterList.find((c) => c.id === 'fade-thing');
    check('M5f (setup) the budget flips it on and it fades in', casting()?.casting === true, casting());
    let n = 0, fading = 0; const h0 = ho(A);
    for (let i = 0; i < 30; i++) { const f0 = casting().fade; await tick(16); if (casting().fade !== f0) fading++; }
    n = ho(A) - h0;
    check('M5g it redraws through the fade (every frame the dither moves), then stops', fading > 3 && n >= fading - 1 && n <= fading + 1 && casting().fade === 1, { n, fading, fade: casting().fade, reason: cache(A).reason });
    const [a6] = over([A], () => frames(20));
    check('M5h ...and holds once it is in', a6 === 0, { a6 });
    rig.releaseCaster('fade-thing'); world.remove(thing); frames(3); }

  console.log('THINGS THAT MOVE WITHOUT THEIR MATRIX');
  { const geo = new THREE.BoxGeometry(0.4, 1.6, 0.3); const n = geo.attributes.position.count;
    geo.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(new Array(n * 4).fill(0), 4));
    geo.setAttribute('skinWeight', new THREE.Float32BufferAttribute(new Array(n * 4).fill(0).map((_, i) => (i % 4 ? 0 : 1)), 4));
    const bone = new THREE.Bone(); const sk = new THREE.SkinnedMesh(geo, new THREE.MeshStandardMaterial()); sk.add(bone); sk.bind(new THREE.Skeleton([bone]));
    sk.castShadow = true; sk.position.set(1, 0.8, -4); world.add(sk);
    const [a, b] = over([A, 'room:b'], () => frames(20));
    check('M6 a skinned caster in range: its lamp redraws every frame', a === 20 && cache(A).reason === 'deforming', { a, c: cache(A) });
    check('M6b ...the lamp it is not in range of does not', b === 0, { b });
    sk.position.set(40, 0.8, -4); frames(2);
    const [a2] = over([A], () => frames(20));
    check('M6c the skinned caster walks out of range: no redraws', a2 === 0, { a2 });
    world.remove(sk);
    const wind = new THREE.MeshStandardMaterial(); wind.positionNode = { isNode: true };   // a vertex-stage position node (wind)
    const bush = box([-1, 0.3, -4]); bush.material = wind; frames(2);
    const [a3] = over([A], () => frames(10));
    check('M6d a wind (vertex position node) caster in range: every frame', a3 === 10, { a3 });
    world.remove(bush); frames(2);
    const mgeo = new THREE.BoxGeometry(0.5, 0.5, 0.5); mgeo.morphAttributes.position = [mgeo.attributes.position.clone()];
    const blob = new THREE.Mesh(mgeo, new THREE.MeshStandardMaterial()); blob.castShadow = true; blob.position.set(1, 0.3, -3.6); blob.updateMorphTargets(); world.add(blob); frames(3);
    blob.morphTargetInfluences[0] = 0.5;
    const [a5] = over([A], () => frames(3));
    check('M6f a morph influence changes: one redraw', a5 === 1 && cache(A).reason === 'morph', { a5, c: cache(A) });
    world.remove(blob); frames(2);
    // vegetation.js's stems as built: identity instances, frustumCulled off, each placed by its vertex stage (here
    // wherever the field is); the object itself sits 40 m off, so its own sphere says out of every lamp's reach
    const stems = new THREE.InstancedMesh(new THREE.BoxGeometry(0.05, 0.6, 0.05), wind, 8);
    for (let i = 0; i < 8; i++) stems.setMatrixAt(i, new THREE.Matrix4());
    stems.frustumCulled = false; stems.castShadow = true; stems.position.set(-40, 0, -4); world.add(stems); frames(2);
    const [a6] = over([A], () => frames(10));
    check('M6g an uncullable vertex-placed caster with no sphere of its own (stems) redraws every frame', a6 === 10, { a6 });
    stems.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, 0.3, 0), 2); frames(2);   // flora.js wireFieldCulling's field sphere, 40 m off
    const [a7] = over([A], () => frames(10));
    stems.boundingSphere = null; stems.count = 0; frames(2);   // a field that placed nothing (vegetation.js warns, and builds it)
    const [a8] = over([A], () => frames(10));
    check('M6h ...given a sphere of its own out of reach, or no copies to draw: none', a7 === 0 && a8 === 0, { a7, a8 });
    world.remove(stems); frames(2);
    // an uncullable skinned body (a VRM: frustumCulled off, its sphere computed and doubled) far from every lamp
    const vgeo = new THREE.BoxGeometry(0.4, 1.6, 0.3); const vn = vgeo.attributes.position.count;
    vgeo.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(new Array(vn * 4).fill(0), 4));
    vgeo.setAttribute('skinWeight', new THREE.Float32BufferAttribute(new Array(vn * 4).fill(0).map((_, i) => (i % 4 ? 0 : 1)), 4));
    const vbone = new THREE.Bone(); const vrm = new THREE.SkinnedMesh(vgeo, new THREE.MeshStandardMaterial()); vrm.add(vbone); vrm.bind(new THREE.Skeleton([vbone]));
    vrm.castShadow = true; vrm.frustumCulled = false; vrm.position.set(40, 0.8, -4); world.add(vrm); frames(2);
    const [a9] = over([A], () => frames(10));
    world.remove(vrm); frames(2);
    // a plain mesh far from every lamp, made uncullable and back (xr.js compileEverything does this to every mesh)
    const all = () => d().shadows.places.reduce((n, x) => n + (x.cache?.handoffs ?? 0), 0);
    const far = box([-40, 0.25, -4]); frames(3);
    const h0 = all(); far.frustumCulled = false; frames(3); far.position.x += 0.5; frames(3); far.frustumCulled = true; frames(3);
    const a10 = all() - h0;
    world.remove(far); frames(2);
    check('M6i ...but an uncullable skinned body or plain mesh far from every lamp redraws none', a9 === 0 && a10 === 0, { skinned: a9, plain: a10 }); }

  console.log('SWAPS');
  { chair.geometry = new THREE.BoxGeometry(0.6, 0.6, 0.6);
    const [a] = over([A], () => frames(3));
    check('M7 a geometry swap on a caster (a load finishing, a reshape): one redraw', a === 1 && cache(A).reason === 'geometry', { a, c: cache(A) });
    chair.geometry.attributes.position.needsUpdate = true;
    const [a2] = over([A], () => frames(3));
    check('M7b its positions edited in place: one redraw', a2 === 1 && cache(A).reason === 'geometry', { a2, c: cache(A) });
    chair.material = new THREE.MeshPhysicalMaterial();   // the transmission upgrade swaps a material
    const [a3] = over([A], () => frames(3));
    check('M7c a material swap: one redraw', a3 === 1 && cache(A).reason === 'material', { a3, c: cache(A) });
    chair.material.alphaTest = 0.5;
    const [a4] = over([A], () => frames(3));
    check('M7d an alpha-test change on its material: one redraw', a4 === 1, { a4 });
    const inst = new THREE.InstancedMesh(new THREE.BoxGeometry(0.2, 0.2, 0.2), new THREE.MeshStandardMaterial(), 4);
    inst.castShadow = true; for (let i = 0; i < 4; i++) inst.setMatrixAt(i, new THREE.Matrix4().makeTranslation(i * 0.3, 0.1, -4.5)); inst.computeBoundingSphere(); world.add(inst); frames(3);
    inst.setMatrixAt(0, new THREE.Matrix4().makeTranslation(-0.3, 0.1, -4.5)); inst.instanceMatrix.needsUpdate = true;
    const [a5] = over([A], () => frames(3));
    check('M7e an InstancedMesh\'s copies move: one redraw', a5 === 1 && cache(A).reason === 'instances', { a5, c: cache(A) });
    world.remove(inst); frames(2); }

  console.log('THE VIEWER\'S DIALS');
  { rig.setShadows(false); frames(3);
    rig.setShadows(true);
    const [a] = over([A], () => frames(10));
    check('M8 shadows off and on with nothing moved: the map is still good, and is not drawn again', a === 0 && row(A).drawing, { a, c: cache(A) });
    rig.setShadows(false); frames(3); chair.position.x += 0.1; frames(2); rig.setShadows(true); const [a1] = over([A], () => frames(10));
    check('M8a ...something moved meanwhile: one redraw', a1 === 1, { a1, c: cache(A) });
    settings.set('shadows.spotResolution', 512);
    const [a2] = over([A], () => frames(10));
    check('M8b the resolution dial: one redraw at the new size', a2 === 1 && cache(A).reason === 'map' && row(A).map === Math.floor(512 / 3), { a2, row: row(A) });
    settings.set('shadows.spotResolution', null); frames(3); }

  console.log('SMALL LAMPS, LAYERS, HOLDS');
  { rig.requestLight('room:tiny', { authored: true, intensity: 5, range: 1.5, shadows: true, pos: [-1.5, 1, -6] });
    settle();
    const [n] = over(['room:tiny'], () => frames(30));
    check('M11 a lamp of range 1.5 holds still ', n === 0 && row('room:tiny').far === 1.5, row('room:tiny'));
    rig.releaseLight('room:tiny'); settle();
    camera.layers.enable(3);
    const [a] = over([A], () => frames(3));
    check('M12 the view camera\'s layers change (three\'s shadow camera borrows them): one redraw', a === 1 && cache(A).reason === 'layers', { a, c: cache(A) });
    camera.layers.disable(3); frames(3);
    chair.layers.set(5);
    const [a2] = over([A], () => frames(3));
    check('M12b a caster moved onto a layer the view does not see: one redraw', a2 === 1, { a2 });
    chair.layers.set(0); frames(3);
    rig.holdShadowCache(true);
    chair.position.z -= 0.2;
    const [a3] = over([A], () => frames(5));
    check('M13 held (a debug A/B): no redraw is handed out', a3 === 0 && d().shadows.cache?.held === 1, { a3 });
    rig.holdShadowCache(false);
    const [a4, b4] = over([A, 'room:b'], () => frames(5));
    check('M13b released: every lamp\'s map is drawn once', a4 === 1 && b4 === 1 && cache('room:b').reason === 'release', { a4, b4, c: cache('room:b') }); }

  console.log('ONE DECISION A FRAME (XR: the eyes, then the desktop mirror)');
  { chair.position.z += 0.2;
    const desk = new THREE.PerspectiveCamera(); desk.position.set(0, 3, 3); desk.updateMatrixWorld(true);
    const wind = new THREE.MeshStandardMaterial(); wind.positionNode = { isNode: true };
    const fern = box([0.8, 0.3, -4.4]); fern.material = wind;   // dirty every frame: a second check WOULD redraw it
    const before = passes, h0 = ho(A);
    rig.updateRig(t += 16); world.updateMatrixWorld(true); camera.updateMatrixWorld(true);
    scene.onBeforeRender(renderer, scene, camera, null);
    const afterCam = passes;
    scene.onBeforeRender(renderer, scene, desk, null);
    check('M14 a second view camera in the same frame (the XR desktop mirror) draws no second map', afterCam > before && passes === afterCam && ho(A) - h0 === 1, { cam: afterCam - before, desk: passes - afterCam });
    world.remove(fern);
    scene.overrideMaterial = new THREE.MeshBasicMaterial(); rig.updateRig(t += 16); chair.position.z -= 0.2; world.updateMatrixWorld(true);
    scene.onBeforeRender(renderer, scene, camera, null);   // a shadow pass renders the scene with an override material
    const h1 = ho(A);
    scene.overrideMaterial = null;
    renderer._compilationPromises = []; scene.onBeforeRender(renderer, scene, camera, null); const h2 = ho(A); renderer._compilationPromises = null;   // programs made ahead run the hook too, and draw nothing
    scene.onBeforeRender(renderer, scene, camera, null);
    check('M14b a shadow pass, or a compile, is never the deciding render: the next view is', h1 === h0 + 1 && h2 === h1 && ho(A) === h1 + 1 && cache(A).reason === 'matrix', { h0, h1, h2, c: cache(A) });
    const glass = new THREE.PerspectiveCamera(); glass.userData.renderLane = 'mirror'; glass.position.set(0, 1, -30); glass.updateMatrixWorld(true);
    chair.position.z += 0.2; const p1 = passes, a1 = ho(A); frame(16, [glass]); const p2 = passes, a2 = ho(A); frame(16, [glass, camera]);
    check('M14c a mirror\'s picture, drawn before the view with your own body shown in it, draws no map: the view after it does', p2 === p1 && a2 === a1 && ho(A) === a1 + 1 && passes > p1, { mirror: p2 - p1, both: passes - p2 }); chair.position.z -= 0.2;
    frames(3); }

  console.log('A CAPTURE RIGHT AFTER A CASTER MOVES');
  { const { captureFrame } = await import('../../client/lib/render/capture.js');
    renderer.domElement = { toDataURL: () => 'data:image/png;base64,' + 'A'.repeat(2400) };
    globalThis.__renderWorld = () => { world.updateMatrixWorld(true); scene.onBeforeRender(renderer, scene, camera, null); };
    chair.position.z += 0.2; frames(2);
    chair.position.z -= 0.2;
    const h0 = ho(A); captureFrame();   // no rig update between (the snap path: net-capture.js, outside the frame loop)
    check('SN1 a capture right after a caster moves asks its lamp\'s map to redraw for that render', ho(A) - h0 === 1, { handoffs: ho(A) - h0, c: cache(A) });
    frames(3); }

  console.log('THE CASTER BUDGET\'S REACH RULE');
  { rig.requestLight('far:lamp', { authored: true, intensity: 40, range: 6, shadows: true, pos: [150, 1, 0] });   // outside the sun's ±46 m box
    settle();
    const g = new THREE.Group(); g.position.set(150.5, 0.5, 0); g.add(new THREE.Mesh(new THREE.BoxGeometry(0.3, 0.3, 0.3), new THREE.MeshStandardMaterial())); world.add(g); g.updateMatrixWorld(true);
    rig.registerCaster('by-far', g);
    for (let i = 0; i < 6; i++) { frame(310); for (let j = 0; j < 4; j++) await Promise.resolve(); }
    const c = d().casterList.find((x) => x.id === 'by-far');
    check('M15 a thing by a shadowed lamp is in shadow reach and casts', c?.casting === true, c);
    rig.releaseCaster('by-far'); world.remove(g); rig.releaseLight('far:lamp'); settle(); }

  console.log('OUT OF VIEW');
  { // a screenshot or the XR mirror draws from another pose with no frame between (render-real LS5 is the pixel row)
    rig.requestLight('room:behind', { authored: true, intensity: 20, range: 3, shadows: true, pos: [0, 1, 8] });   // 8 m behind the eye
    settle();
    const k = 'room:behind', near = box([0.3, 0.25, 8]); frames(2);
    near.position.x += 0.2;
    const [n] = over([k], () => frame());
    check('M10 a caster moves by a lamp whose whole range is behind the viewer: it redraws that frame all the same', n === 1 && cache(k).stale === false, { n, c: cache(k) });
    world.remove(near); rig.releaseLight(k); settle(); }

  console.log('STATIC VS DYNAMIC DEPTH CACHE');
  { // A stationary lamp with static geometry + a dynamic caster bakes static depth ONCE and draws only the dynamic caster each frame
    const sgeo = new THREE.BoxGeometry(0.4, 1.6, 0.3); const sn = sgeo.attributes.position.count;
    sgeo.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(new Array(sn * 4).fill(0), 4));
    sgeo.setAttribute('skinWeight', new THREE.Float32BufferAttribute(new Array(sn * 4).fill(0).map((_, i) => (i % 4 ? 0 : 1)), 4));
    const sbone = new THREE.Bone(); const avatar = new THREE.SkinnedMesh(sgeo, new THREE.MeshStandardMaterial());
    avatar.add(sbone); avatar.bind(new THREE.Skeleton([sbone]));
    avatar.castShadow = true; avatar.position.set(2.5, 0.8, -4); world.add(avatar);
    frame();   // first frame with avatar: bakes static into staticTarget + draws avatar dynamically
    const sd0 = cache(A).staticDraws, dd0 = cache(A).dynamicDraws, df0 = d().shadows.texture.dynamicFaces, cp0 = d().shadows.texture.copies;
    frames(20);
    const sd1 = cache(A).staticDraws - sd0, dd1 = cache(A).dynamicDraws - dd0, df1 = d().shadows.texture.dynamicFaces - df0, cp1 = d().shadows.texture.copies - cp0;
    check('SD1 skinned caster under stationary lamp: 0 static redraws over 20 frames, 20 dynamic overlays + copies', sd1 === 0 && dd1 === 20 && cp1 === 20 && cache(A).staticCached === true && cache(A).mode === 'dynamic', { sd1, dd1, cp1, c: cache(A) });
    check('SD5 point lamp dynamic overlay culls faces outside dynamic caster bounds (< 6 faces/frame)', df1 > 0 && df1 < 20 * 6, { df1, max: 20 * 6 });
    // Avatar leaves reach: 1 copy restore (0 static draws, 0 dynamic face renders), then idle; returning uses cached static immediately
    avatar.position.set(40, 0.8, -4);
    const sd2 = cache(A).staticDraws, cp2 = d().shadows.texture.copies, df2 = d().shadows.texture.dynamicFaces;
    frame();
    const sdLeave = cache(A).staticDraws - sd2, cpLeave = d().shadows.texture.copies - cp2, dfLeave = d().shadows.texture.dynamicFaces - df2, modeLeave = cache(A).mode;
    const [idleN] = over([A], () => frames(10));
    avatar.position.set(2.5, 0.8, -4);
    const sdRet0 = cache(A).staticDraws;
    frame();
    check('SD2 avatar leaves (1 copy restore, 0 static/dynamic draws, then idle) and returns (0 static draws)', sdLeave === 0 && cpLeave === 1 && dfLeave === 0 && modeLeave === 'dynamic' && idleN === 0 && cache(A).staticDraws === sdRet0 && cache(A).mode === 'dynamic', { sdLeave, cpLeave, dfLeave, modeLeave, idleN, sdRet: cache(A).staticDraws - sdRet0, modeRet: cache(A).mode });
    // Moving lamp while a dynamic mover IS present uses full mode (no wasted static bake or copy)
    const cpM0 = d().shadows.texture.copies;
    rig.updateRequest(A, { pos: [0.3, 2, -4] }); frame();
    rig.updateRequest(A, { pos: [0.2, 2, -4] }); frame();
    check('SD4 moving lamp with a dynamic caster present draws full directly without copying static depth', cache(A).mode === 'full' && cache(A).staticCached === false && cache(A).dynamicCount === 1 && d().shadows.texture.copies === cpM0, { c: cache(A), copies: d().shadows.texture.copies - cpM0 });
    // frustumCulled === false dynamic mesh is never face-culled (all 6 point-lamp faces draw)
    avatar.frustumCulled = false; frame();
    const dfFC0 = d().shadows.texture.dynamicFaces;
    frame();
    check('SD6 frustumCulled=false dynamic caster is never face-culled (all 6 point faces render)', d().shadows.texture.dynamicFaces - dfFC0 === 6, { faces: d().shadows.texture.dynamicFaces - dfFC0 });
    world.remove(avatar); frames(2);
    // Continuous non-skinned mover promotes to dynamic, then demotes back to static after settling
    const prop = box([0.6, 0.25, -4]); frames(2);
    for (let i = 0; i < 5; i++) { prop.position.x += 0.05; frame(16); }   // promotes after streak >= 3
    const sdP0 = cache(A).staticDraws, ddP0 = cache(A).dynamicDraws;
    for (let i = 0; i < 10; i++) { prop.position.x += 0.05; frame(16); }
    const sdP1 = cache(A).staticDraws - sdP0, ddP1 = cache(A).dynamicDraws - ddP0;
    frames(40, 16);   // > 500 ms still -> demotes back to static, then idle
    const [propIdle] = over([A], () => frames(10));
    check('SD3 continuous non-skinned mover promotes to dynamic (0 static redraws while moving) and settles back to static', sdP1 === 0 && ddP1 === 10 && propIdle === 0 && cache(A).dynamicCount === 0, { sdP1, ddP1, propIdle, c: cache(A) });
    // Removing the last static caster from the end of a lamp's list reports reason === 'casters'
    world.remove(prop); frame();
    check('SD7 removing a caster from the end of a lamp list reports reason casters', cache(A).reason === 'casters', cache(A));
    // shadowFade < 1 on a stationary mesh is treated as dynamic (0 static redraws as fade steps)
    const fader = box([0.5, 0.25, -4.3]); frames(2);
    fader.userData.shadowFade = 0.5; frame();
    const sdF0 = cache(A).staticDraws, ddF0 = cache(A).dynamicDraws;
    fader.userData.shadowFade = 0.7; frame();
    fader.userData.shadowFade = 0.9; frame();
    check('SD8 shadowFade < 1 is treated as dynamic (0 static redraws as fade advances)', cache(A).dynamicCount === 1 && cache(A).staticCached === true && cache(A).staticDraws === sdF0 && cache(A).dynamicDraws - ddF0 === 2 && cache(A).reason === 'fade', { sd: cache(A).staticDraws - sdF0, dd: cache(A).dynamicDraws - ddF0, c: cache(A) });
    world.remove(fader); frames(2);

    // Direct lamp-shadows.js mutation-killing checks: static/dynamic object filters, exact cube face culling, far sub-square wipe, copyLayer index
    const { makeLampShadows } = await import('../../client/lib/render/lamp-shadows.js');
    const { makePlaces } = await import('../../client/lib/render/shadow-places.js');
    const L = makeLampShadows();
    const staticMesh = new THREE.Mesh(new THREE.BoxGeometry(0.4, 0.4, 0.4), new THREE.MeshStandardMaterial()); staticMesh.castShadow = true;
    const dynMesh = new THREE.Mesh(new THREE.BoxGeometry(0.4, 0.4, 0.4), new THREE.MeshStandardMaterial()); dynMesh.castShadow = true;
    const testScene = new THREE.Scene(); testScene.add(staticMesh, dynMesh);
    let curRT = null, curLayer = -1, curFn = null;
    const staticDrawn = [], dynDrawn = [], dynViewports = [], wipedTargets = [], copyCalls = [];
    const mockR = {
      xr: { enabled: false }, autoClear: true,
      getRenderTarget: () => curRT, setRenderTarget: (rt, layer = 0) => { curRT = rt; curLayer = layer; },
      getActiveCubeFace: () => 0, getActiveMipmapLevel: () => 0, getMRT: () => null, setMRT() {},
      getRenderObjectFunction: () => curFn, setRenderObjectFunction: (fn) => { curFn = fn; },
      _textures: { updateRenderTarget() {} },
      renderObject(obj) { if (curRT?.texture?.name === 'LampShadowStatic') staticDrawn.push(obj); else dynDrawn.push(obj); },
      render(sc, cam) {
        if (sc.children[0]?.material?.name === 'shadow wipe') { wipedTargets.push({ name: curRT?.texture?.name, layer: curLayer, vp: curRT.viewport.toArray() }); return; }
        if (sc.children[0]?.material?.name === 'shadow static copy') { copyCalls.push({ name: curRT?.texture?.name, layer: curLayer, uniformLayer: sc.userData.layer?.value, vp: curRT.viewport.toArray() }); return; }
        if (curRT?.texture?.name === 'LampShadow' && !mockR.autoClear) dynViewports.push(curRT.viewport.toArray());
        if (curFn) for (const o of sc.children) curFn(o, sc, cam, o.geometry, o.material, null, null, null, null);
      },
    };
    L.resize(mockR, 1024, { near: 3, far: 16 });
    const places = makePlaces({ near: 3, far: 16 });
    // Near place on layer 2, dynamic caster strictly along +X (face 0 only: [3, 2, 0] from lamp [0, 2, 0], radius 0.25)
    const pNear = places[2];
    pNear.want = { pos: new THREE.Vector3(0, 2, 0), q: new THREE.Quaternion(), angle: 0, far: 8, bias: 0, normalBias: 0, mask: 0xFFFFFFFF };
    pNear.cache = { mode: 'static+dynamic', dynSet: new Set([dynMesh]), dynBounds: [3, 2, 0, 0.25] };
    L.draw(mockR, testScene, new THREE.PerspectiveCamera(), [pNear]);
    const nNear = Math.floor(1024 / 3);
    check('SD9 static pass (filterMode 1) excludes dynamic casters, dynamic pass (filterMode 2) draws ONLY dynamic casters',
      staticDrawn.length === 6 && staticDrawn.every((o) => o === staticMesh) && dynDrawn.length === 1 && dynDrawn[0] === dynMesh,
      { staticCount: staticDrawn.length, staticHasDyn: staticDrawn.includes(dynMesh), dynCount: dynDrawn.length, dynHasStatic: dynDrawn.includes(staticMesh) });
    check('SD10 point-lamp dynamic face culling renders ONLY face 0 (+X viewport) for a +X mover',
      dynViewports.length === 1 && dynViewports[0][0] === 0 && dynViewports[0][1] === 0 && dynViewports[0][2] === nNear && dynViewports[0][3] === nNear,
      { dynViewports, nNear });
    check('SD11 copyLayer copies the exact layer index (layer 2) into live target',
      copyCalls.length === 1 && copyCalls[0].name === 'LampShadow' && copyCalls[0].layer === 2 && copyCalls[0].uniformLayer === 2,
      copyCalls);
    // Far sub-square place (side < 1, layer 3): static pass must wipe its sub-square in LampShadowStatic
    const pFar = places[4];   // far index 1 -> x0 = 256, y0 = 0, side = 0.25
    pFar.want = { pos: new THREE.Vector3(0, 2, 0), q: new THREE.Quaternion(), angle: 0.6, far: 8, bias: 0, normalBias: 0, mask: 0xFFFFFFFF };
    pFar.cache = { mode: 'static+dynamic', dynSet: new Set([dynMesh]), dynBounds: [0, 2, -3, 0.25] };
    L.draw(mockR, testScene, new THREE.PerspectiveCamera(), [pFar]);
    check('SD12 far sub-square static pass wipes its exact sub-square in LampShadowStatic',
      wipedTargets.length === 1 && wipedTargets[0].name === 'LampShadowStatic' && wipedTargets[0].layer === pFar.layer && wipedTargets[0].vp[0] === 256 && wipedTargets[0].vp[2] === 256,
      wipedTargets); }

  console.log('A CASTING SPOT IS CACHED TOO');
  { const down = [-Math.SQRT1_2, 0, 0, Math.SQRT1_2];   // -Z turned to point straight down
    rig.requestLight('spot:desk', { authored: true, intensity: 30, range: 5, shadows: true, pos: [1, 3, -5], q: down, spot: { angle: 0.6, inner: 0.4 } });
    settle();
    const srow = () => row('spot:desk');
    const sho = () => srow()?.cache?.handoffs ?? NaN;
    check('SC0 (setup) the spot has a map and draws', srow()?.drawing === true, d().shadows.places);
    const h0 = sho(); frames(30);
    check('SC1 a still spot: no redraw over 30 frames', sho() - h0 === 0, srow());
    const lamp = box([1.2, 0.25, -5.2]); lamp.userData.renderLayers = 2;   // a body that wears no lamp: spots still see it
    frames(1); const h1 = sho(); frames(3);
    lamp.position.x += 0.2; const h2 = sho(); frame();
    check('SC2 a caster moved in its range (a body with no lamp, which casts from spots): one redraw, reason matrix', sho() - h2 === 1 && srow().cache.reason === 'matrix', { c: srow()?.cache, settled: h2 - h1 });
    rig.updateRequest('spot:desk', { q: [-0.6, 0, 0, 0.8] }); frames(1); const h3 = sho(); void h3;
    check('SC3 the spot turns (its cone points elsewhere): a redraw, reason cone', srow()?.cache?.reason === 'cone', srow());
    frames(5); const h4 = sho(); const past = box([4.6, 0.25, -5]); frames(3); past.position.x += 0.1; frames(3); const h5 = sho(); world.remove(past); frames(3);
    check('SC5 something moves in the spot\'s range but outside its cone: its map is not drawn', h5 === h4, { h4, h5 });
    rig.updateRequest('spot:desk', { spot: { angle: 0.4, inner: 0.3 } }); frames(3);
    check('SC4 its angle changes: one redraw, reason cone', sho() - h5 === 1 && srow().cache.reason === 'cone', srow());
    world.remove(lamp); rig.releaseLight('spot:desk'); settle(); }

  console.log('THE BUDGET');
  { // four slots, each kept dirty by a skinned body walking among them
    for (const [i, p] of [[0, [-1.5, 2, -6]], [1, [1.5, 2, -6]], [2, [-1.5, 2, -12]], [3, [1.5, 2, -12]]]) rig.requestLight(`bud:${i}`, { authored: true, keep: true, intensity: 30, range: 4, shadows: true, pos: p });
    rig.releaseLight(A); rig.releaseLight('room:b');
    settle();
    const keys = [0, 1, 2, 3].map((i) => `bud:${i}`);
    check('B0 (setup) the four lamps have a map each', keys.every((k) => row(k)?.drawing), keys.map(row));
    const geo = new THREE.BoxGeometry(0.4, 1.6, 0.3); const n = geo.attributes.position.count;
    geo.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(new Array(n * 4).fill(0), 4));
    geo.setAttribute('skinWeight', new THREE.Float32BufferAttribute(new Array(n * 4).fill(0).map((_, i) => (i % 4 ? 0 : 1)), 4));
    const bone = new THREE.Bone(); const walker = new THREE.SkinnedMesh(geo, new THREE.MeshStandardMaterial()); walker.add(bone); walker.bind(new THREE.Skeleton([bone]));
    walker.castShadow = true; walker.position.set(0, 0.8, -9); world.add(walker);
    rig.setShadowUpdateBudget(1);
    frames(4);
    const seq = [];
    for (let f = 0; f < 8; f++) { const h = keys.map(ho); frame(); seq.push(keys.map((k, i) => ho(k) - h[i])); }
    const per = keys.map((_, i) => seq.reduce((s, r) => s + r[i], 0));
    check('B1 four dirty slots, budget 1: one redraw a frame', seq.every((r) => r.reduce((a, b) => a + b, 0) === 1), seq);
    check('B1b ...each redraws once every 4 frames, in turn, none starved', per.every((p) => p === 2) && seq.slice(0, 4).every((r, f) => r.indexOf(1) === seq[f + 4].indexOf(1)), { per, seq });
    check('B1c ...the readout shows it (redraws and deferrals in the last second)', keys.every((k) => cache(k).deferred1s > 0 && cache(k).redraws1s > 0), keys.map((k) => cache(k)));
    rig.setShadowUpdateBudget(4);
    const [x0, x1, x2, x3] = over(keys, () => frames(5));
    check('B2 budget = N: every dirty slot redraws every frame (the unbudgeted rule)', [x0, x1, x2, x3].every((v) => v === 5), [x0, x1, x2, x3]);
    world.remove(walker);
    rig.setShadowUpdateBudget(1); frames(10);
    // a crate in reach of bud:0 and bud:1 (not 2 and 3) moves one frame and back the next: the one that waited is clean again
    const crate2 = box([0, 0.25, -6]); frames(10);
    crate2.position.x += 0.3;
    const h = keys.map(ho); frame();
    const first = keys.findIndex((k, i) => ho(k) - h[i] === 1);
    const waiting = keys.filter((k, i) => i !== first && cache(k).stale);
    crate2.position.x -= 0.3;
    const h2 = keys.map(ho); frames(4);
    const after = keys.map((k, i) => ho(k) - h2[i]);
    check('B3 (setup) the move dirtied two slots, one drew and one waited', first >= 0 && waiting.length === 1, { first, waiting });
    check('B3b the waiting slot, clean again when the crate went back, does not redraw', after[keys.indexOf(waiting[0])] === 0 && !cache(waiting[0]).stale, { after, w: cache(waiting[0]) });
    check('B3c the one that drew the moved crate redraws once more (it went back)', after[first] === 1, { after });
    check('B4 the budget never goes below 1', (rig.setShadowUpdateBudget(0), rig.shadowUpdateBudget()) === 1);
    rig.setShadowUpdateBudget(4); }
  out();
}

// ---- the parent: every case, as a child process ----
const S = suite('shadow-cache');
for (const name of Object.keys(CASES)) {
  const p = Bun.spawnSync([process.execPath, import.meta.path, '--case', name], { stdout: 'pipe', stderr: 'pipe', env: process.env });
  const text = p.stdout.toString();
  const line = text.split('\n').find((l) => l.startsWith('__RESULT__'));
  if (!line || p.exitCode !== 0) { S.check(`case ${name} ran`, false, `exit ${p.exitCode}: ${(text + p.stderr.toString()).slice(-1500)}`); continue; }
  for (const [what, ok, note] of JSON.parse(line.slice('__RESULT__'.length))) S.check(`[${name}] ${what}`, ok, note);
}
S.done();
