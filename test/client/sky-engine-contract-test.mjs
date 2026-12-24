// gate: needs=EIDOVERSE_DIR
// sky-engine-contract-test — the asset library's real sky engine (eidoverse/sky_worlds.js's makeSky over sky_system.js,
// evaluated in Bun with a renderer that only records) beside the fake the sky suites use (test/stubs/sky-engine-fake.mjs).
// Every row asks both engines the same thing, so the fake can't drift from the engine the client runs: sky.js's bake lock,
// kept bake graphs, VR cap prebuild and boot-bake interceptor all rest on this behaviour.
// Mutations (must go red): the fake's resize moved under `if (!target)`; the fake's cloud branch ignoring the preset; the
// fake's dispose not nulling; the fake's enableReflections keeping its node; sky_worlds.js's bakeEnv cherry-picking
// named options (Symbol keys lost). EIDOVERSE_DIR unset: n/a; set without eidoverse/sky_worlds.js: a failure.
//   EIDOVERSE_DIR=<library> bun test/client/sky-engine-contract-test.mjs
import { readFileSync, existsSync } from 'node:fs';
import { mock } from 'bun:test';
import { fileURLToPath } from 'node:url';
import { suite } from '../gate/suite.ts';
import { fakeSkyEngine, fakeSkyApi } from '../stubs/sky-engine-fake.mjs';

const S = suite('sky-engine-contract');
const check = (n, ok, d) => S.check(n, ok, d);
const THREE = await import('three/webgpu');
const TSL = await import('three/tsl');

// a renderer that records each draw (scene, camera, the target bound, and whether it was renderAsync)
const recorder = () => { const r = { bound: null, ops: [], getRenderTarget: () => r.bound, setRenderTarget(t) { r.bound = t; },
  async renderAsync(sc, cam) { r.ops.push({ sc, cam, into: r.bound, async: true }); }, render(sc, cam) { r.ops.push({ sc, cam, into: r.bound, async: false }); } }; return r; };

// the real engine, as the client loads it (core.js's THREE global, assets.js's Deno and loadImageTexture, without the network)
async function realSky(r, dir) {
  globalThis.THREE = Object.assign({}, THREE, TSL); delete globalThis.THREE.mrt; globalThis.EANPA_NO_MRT = true;
  globalThis.Deno = { env: { get: () => undefined, has: () => false, set() {} }, build: { os: 'browser' },
    readFileSync: (p) => readFileSync(`${dir}/${p}`), readTextFileSync: (p) => readFileSync(`${dir}/${p}`, 'utf8') };
  globalThis.loadImageTexture = async () => new THREE.DataTexture(new Uint8Array(4), 1, 1);
  (0, eval)(readFileSync(`${dir}/eidoverse/sky_worlds.js`, 'utf8'));
  return globalThis.makeSky({ scene: new THREE.Scene(), camera: new THREE.PerspectiveCamera(), renderer: r, world: 'earth', audio: false,
    sun: new THREE.DirectionalLight(), hemi: new THREE.HemisphereLight() });
}

// the same bakes on either engine; what it did, as plain facts
async function observe(api, r) {
  const sys = api._internals.sky, PREV = { prev: true }, K = Symbol.for('ew.contract');
  // watch graphs as sky.js's retainBakeGraphs does: an accessor on _envBake, each graph's dispose wrapped
  const installs = [], freed = [], order = []; let cur = sys._envBake ?? null;
  Object.defineProperty(sys, '_envBake', { configurable: true, get: () => cur, set: (b) => {
    if (b && !b.__watched) { b.__watched = true; const d = b.dispose.bind(b); b.dispose = () => { freed.push(b.key); order.push(`free ${b.key}`); d(); }; }
    installs.push(b?.key ?? null); order.push(`install ${b?.key ?? null}`); cur = b; } });
  const f = { birth: { target: sys._envTarget ?? null, graph: sys._envBake ?? null } };
  api.enableReflections?.({});
  sys.setClouds('cumulus');
  const bake = async (o) => { r.setRenderTarget(PREV); const n = r.ops.length; await api.bakeEnv(o);
    const g = sys._envBake, ops = r.ops.slice(n);
    return { key: g?.key, ops: ops.length, drew: ops.length === 1 && ops[0].async && ops[0].sc === g?.scene && ops[0].cam === g?.camera && ops[0].into === sys._envTarget,
      restored: r.bound === PREV, fb: !!sys._envFbNode && sys._envFbNode.value === sys._envTarget?.texture }; };
  f.first = await bake({ width: 64, height: 32 });
  const T = sys._envTarget, g1 = sys._envBake;
  f.first.target = { made: !!T, w: T?.width, h: T?.height, mat: !!g1?.scene?.children?.[0]?.material, installs: [...installs] };
  // sky.js calls enableReflections again after every bake (ensureSkyBake's post, runEnvBake's adopt)
  { const n0 = sys._envFbNode; api.enableReflections?.({}); const n1 = sys._envFbNode;
    f.reEnable = { fresh: !!n1 && n1 !== n0, onTarget: n1?.value === T.texture, placeholder: n1?.value?.image?.width === 1 };
    f.reEnable.after = (await bake({ width: 64, height: 32 })).fb; }
  f.same = { ...(await bake({ width: 64, height: 32 })), graph: sys._envBake === g1, installs: installs.length };
  const o0 = order.length;
  f.resize = { ...(await bake({ width: 128, height: 64 })), target: sys._envTarget === T, w: T.width, h: T.height, order: order.slice(o0) };
  f.noClouds = (await bake({ width: 128, height: 64, includeClouds: false, cloudPasses: 3 })).key;
  sys.setClouds('clear');
  f.clear = (await bake({ width: 128, height: 64 })).key;
  // the prebuild's move (sky.js prebuildBakeProgram): with _envTarget nulled, a bake makes its own at its size
  sys._envTarget = null;
  await bake({ width: 32, height: 16 });
  const tmp = sys._envTarget;
  f.prebuild = { fresh: !!tmp && tmp !== T, w: tmp?.width, h: tmp?.height, old: [T.width, T.height] };
  sys._envTarget = T; tmp?.dispose();
  // the api: the engine's bakeEnv is looked up at each call (the bake lock wraps it after the build) and gets every option
  const raw = sys.bakeEnv; let seen = null; const hook = () => {};
  sys.bakeEnv = (rr, o) => { seen = { r: rr === r, w: o?.width, sym: o?.[K] === hook }; return raw.call(sys, rr, o); };
  await api.bakeEnv({ width: 128, height: 64, [K]: hook });
  sys.bakeEnv = raw;
  f.api = seen;
  // dispose
  let targetFreed = false; T.addEventListener('dispose', () => { targetFreed = true; });
  const last = sys._envBake.key; freed.length = 0;
  sys.dispose();
  f.dispose = { targetFreed, graphFreed: freed.includes(last), nulled: sys._envTarget == null && sys._envBake == null };
  return f;
}

const DIR = process.env.EIDOVERSE_DIR;
if (!DIR) S.na('the real engine and the fake agree', 'EIDOVERSE_DIR is not set (the gate sets it: // gate: needs=EIDOVERSE_DIR)');
else if (!existsSync(`${DIR}/eidoverse/sky_worlds.js`)) check('EIDOVERSE_DIR holds eidoverse/sky_worlds.js', false, DIR);
else {
  const rReal = recorder(), apiReal = await realSky(rReal, DIR);
  const rFake = recorder();
  const real = await observe(apiReal, rReal), fake = await observe(fakeSkyApi(fakeSkyEngine(), rFake), rFake);
  const both = (pick, ok) => ({ ok: ok(pick(real)) && ok(pick(fake)), d: { real: pick(real), fake: pick(fake) } });
  const row = (name, pick, ok) => { const b = both(pick, ok); check(name, b.ok, b.d); };
  row('a new engine has no env target and no bake graph', (f) => f.birth, (b) => b.target == null && b.graph == null);
  row('the first bake makes the target at its size, installs one graph (a mesh with a material) by assigning _envBake',
    (f) => f.first.target, (t) => t.made && t.w === 64 && t.h === 32 && t.mat && JSON.stringify(t.installs) === '["64x32|pd|c1"]');
  row('a bake draws once: renderAsync(graph.scene, graph.camera) with the target bound, the earlier target bound again after, the fallback pointed at the target',
    (f) => [f.first, f.same, f.resize], (l) => l.every((b) => b.drew && b.restored && b.fb));
  row('enableReflections after a bake puts a fresh fallback node on a 1x1 placeholder, not the target; the next bake points it at the target',
    (f) => f.reEnable, (e) => e.fresh && !e.onTarget && e.placeholder && e.after);
  row('the same key reuses the graph (no new one installed)', (f) => f.same, (s) => s.graph && s.installs === 1 && s.key === '64x32|pd|c1');
  row('another size resizes the same target in place; the new key frees the old graph, then installs its own',
    (f) => f.resize, (s) => s.target && s.w === 128 && s.h === 64 && JSON.stringify(s.order) === '["free 64x32|pd|c1","install 128x64|pd|c1"]');
  row('the key is <w>x<h>|p<passes>|c<clouds>: includeClouds false or a clear preset bakes no cloud branch',
    (f) => [f.noClouds, f.clear], ([a, b]) => a === '128x64|p3|c0' && b === '128x64|pd|c0');
  row('with _envTarget nulled (the VR prebuild), a bake makes a new target at its size and leaves the old one alone',
    (f) => f.prebuild, (p) => p.fresh && p.w === 32 && p.h === 16 && p.old.join('x') === '128x64');
  row("makeSky's bakeEnv calls the engine's bakeEnv as it is at call time, with the renderer and every option, Symbol keys included",
    (f) => f.api, (a) => !!a && a.r && a.w === 128 && a.sym);
  // the world's own colour on the real engine (sky-color.js): its hooks are the library's, and our copy of its weather greying
  // has to say what it says, or the old blue shows through the new colour
  mock.module(fileURLToPath(new URL('../../client/lib/core.js', import.meta.url)), () => ({ THREE, TSL, scene: new THREE.Scene(), camera: new THREE.PerspectiveCamera() }));
  const C = await import('../../client/lib/sky/sky-color.js');
  C.setSkyColor({ stops: [{ at: 0, color: 0xff7ab8 }, { at: 1, color: 0x4a2a8a }], blend: 'linear', space: 'oklab' });
  { const o = C.detailedSkyOptions(); let make, frame, w = null;
    Object.defineProperty(globalThis, 'makeSkySystem', { configurable: true, set: (f) => { make = f; }, get: () => async (a) => { const s = await make({ ...a, opts: { ...a.opts, ...o } }); frame = C.dressDetailedSky(s, () => w, o.paletteTint); return s; } });
    const api = await realSky(recorder(), DIR), sys = api._internals.sky, u = sys.uniforms, rgb = (x) => x.value.toArray().map((v) => +v.toFixed(4)); w = api._internals.wx;
    const at = (hours, weather) => { api.setWeather(weather); sys.setTime(hours); w.update(1000 + hours, new THREE.PerspectiveCamera()); frame(); return { horizon: rgb(u.horizon), high: rgb(u.zenith), low: rgb(u.ourLow), top: rgb(u.ourHigh) }; };
    const noon = at(12, 'clear'), night = at(0, 'clear'), rain = at(12, 'rain');
    const near = (a, b) => a.every((v, i) => Math.abs(v - b[i]) < 2e-3), pink = [1, 0.1946, 0.4793];
    check("a sky colour on the library's own sky: its horizon is ours at noon and a twentieth of it at midnight; in rain it is darker, and what our hook takes out is what the library drew, clear or raining",
      near(noon.horizon, pink) && near(night.horizon, pink.map((v) => v * 0.05)) && Math.max(...rain.horizon) < 0.6 && [noon, night, rain].every((x) => near(x.low, x.horizon) && near(x.top, x.high)), { noon, night, rain });
  }
  row('dispose frees the target and the graph and nulls both', (f) => f.dispose, (d) => d.targetFreed && d.graphFreed && d.nulled);
}
S.done();
