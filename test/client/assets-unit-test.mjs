// test/client/assets-unit-test.mjs — assets.js & bodygate.js unit contracts consolidated from fetchbytes, vrm-license,
// and bodygate (identical core-stub + loadwork-stub + Happy-DOM harness).
//   BUN_RUNTIME_TRANSPILER_CACHE_PATH=0 bun test/client/assets-unit-test.mjs
import { GlobalRegistrator } from '@happy-dom/global-registrator';
GlobalRegistrator.register();
HTMLCanvasElement.prototype.getContext = function () { const a = new Proxy(function () {}, { get: (_t, k) => (k === 'width' ? 100 : a), apply: () => a, set: () => true }); return new Proxy({}, { get: (_t, k) => (k === 'measureText' ? () => ({ width: 100 }) : a), set: () => true }); };
import { plugin } from 'bun';
import { stubResolve } from '../harness/stub.ts';
import { tryUntil } from '../gate/wait.ts';
import { suite } from '../gate/suite.ts';
import { fixture, glbOf } from '../fixtures/body-fixture.ts';

const HERE = import.meta.dir; const here = (p) => `${HERE}/${p.replace(/^\.\//, '')}`;
plugin({ name: 'core-stub', setup(build) {
  stubResolve(build, /^(\.\.?\/)+core\.js$/, () => ({ path: here('../stubs/core-stub.mjs') }));
  stubResolve(build, /^(\.\.?\/)+base\.js$/, () => ({ path: here('../stubs/core-stub.mjs') }));
  stubResolve(build, /^(\.\.?\/)+(render\/)?loadwork\.js$/, () => ({ path: here('../stubs/loadwork-stub.mjs') }));
} });

let fetchHandler = async () => new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } });
globalThis.fetch = (...a) => fetchHandler(...a);

const { works } = await import('../stubs/loadwork-stub.mjs');
const { armBodyGate, bodyGateArmed, releaseBodyGate, bodyGateOpen, awaitBodyGate } = await import('../../client/lib/render/bodygate.js');
const { fetchBytes, makeLoader, loadGLB } = await import('../../client/lib/assets.js');

const S = suite('assets-unit');
const check = (name, ok, note) => S.check(name, ok, note);

// ---- 1. fetchBytes (retry 5xx/net, evict failures, deduplicate concurrent) ----
{
  const script = new Map(), calls = [];
  let held = [];
  fetchHandler = async (path) => {
    calls.push(path);
    const q = script.get(path) ?? [];
    const step = q.length ? q.shift() : { status: 200 };
    if (step.hold) await new Promise((r) => held.push(r));
    if (step.throw) throw new TypeError('network down');
    return new Response(step.status === 200 ? new Uint8Array(step.len ?? 16) : null, { status: step.status, headers: step.status === 200 ? { 'content-length': String(step.len ?? 16) } : {} });
  };
  const _setTimeout = globalThis.setTimeout;
  globalThis.setTimeout = (fn, ms, ...a) => _setTimeout(fn, ms >= 700 ? 1 : ms, ...a);
  try {
    const count = (p) => calls.filter((c) => c === p).length;
    const rejects = async (p) => { try { await p; return null; } catch (e) { return e; } };
    const resolves = async (p) => { try { return { buf: await p, err: null }; } catch (err) { return { buf: null, err }; } };

    console.log('FETCHBYTES — 503, 503, 200');
    { const P = '/library/a.glb'; script.set(P, [{ status: 503 }, { status: 503 }, { status: 200, len: 24 }]);
      const { buf, err } = await resolves(fetchBytes(P));
      check('three attempts, then success', count(P) === 3 && buf?.byteLength === 24, `${count(P)} calls, ${buf?.byteLength} bytes${err ? `, rejected: ${err.message}` : ''}`);
      await resolves(fetchBytes(P));
      check('a success is cached (no fourth fetch)', count(P) === 3); }
    console.log('FETCHBYTES — 404 is final, and evicted');
    { const P = '/library/b.glb'; script.set(P, [{ status: 404 }, { status: 200, len: 8 }]);
      const e = await rejects(fetchBytes(P));
      check('one attempt, rejected', count(P) === 1 && /404/.test(e?.message ?? ''), `${count(P)} calls; ${e?.message}`);
      const { buf, err } = await resolves(fetchBytes(P));
      check('the same path fetches AGAIN and succeeds (rejected entry evicted)', count(P) === 2 && buf?.byteLength === 8, `${count(P)} calls${err ? `, rejected again: ${err.message}` : ''}`); }
    console.log('FETCHBYTES — three network failures');
    { const P = '/library/c.glb'; script.set(P, [{ throw: 1 }, { throw: 1 }, { throw: 1 }, { status: 200, len: 4 }]);
      const e = await rejects(fetchBytes(P));
      check('three attempts, then the network error, named as a load (`fetch <path>: net`, the TypeError its cause: G2-048)', count(P) === 3 && e?.message === `fetch ${P}: net` && e?.cause instanceof TypeError, `${count(P)} calls; ${e?.message}; cause ${e?.cause?.constructor?.name}`);
      const { buf, err } = await resolves(fetchBytes(P));
      check('the next ask starts clean and succeeds', count(P) === 4 && buf?.byteLength === 4, `${count(P)} calls${err ? `, rejected again: ${err.message}` : ''}`); }
    console.log('FETCHBYTES — concurrent callers');
    { const P = '/library/d.glb'; script.set(P, [{ status: 200, len: 32, hold: 1 }]);
      const p1 = fetchBytes(P), p2 = fetchBytes(P);
      await new Promise((r) => _setTimeout(r, 5));
      check('one underlying fetch while both wait', count(P) === 1 && held.length === 1, `${count(P)} calls`);
      held.forEach((r) => r()); held = [];
      const [{ buf: a }, { buf: b }] = await Promise.all([resolves(p1), resolves(p2)]);
      check('both callers get the same bytes', a && a === b && a.byteLength === 32); }
  } finally {
    globalThis.setTimeout = _setTimeout;
  }
}

// ---- 2. VRM license acceptance (makeLoader) ----
console.log('\nVRM LICENSE');
{
  fetchHandler = async () => new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } });
  function vrmWith(url, vrm0 = false) {
    const g = JSON.parse(fixture(1, vrm0).subarray(20).toString());
    if (!vrm0) g.extensions.VRMC_vrm.meta.licenseUrl = url;
    const b = glbOf(g);
    return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength);
  }
  async function load(bytes) {
    try { const gltf = await makeLoader(true).parseAsync(bytes, ''); return { vrm: gltf.userData.vrm, err: null }; }
    catch (err) { return { vrm: null, err }; }
  }

  for (const url of ['https://vrm.dev/licenses/1.0/', 'https://creativecommons.org/licenses/by/4.0/', 'https://creativecommons.org/publicdomain/zero/1.0/']) {
    const { vrm, err } = await load(vrmWith(url));
    check(`VRM 1.0 under ${url} loads`, !!vrm, err?.message);
    check(`  and vrm.meta still says ${url}`, vrm?.meta?.metaVersion === '1' && vrm?.meta?.licenseUrl === url, JSON.stringify(vrm?.meta?.licenseUrl));
  }
  { const { vrm, err } = await load(vrmWith(undefined));
    check('VRM 1.0 with no licenseUrl loads (meta present, license unset)', vrm?.meta?.metaVersion === '1' && vrm.meta.licenseUrl === undefined, err?.message); }
  { const { vrm, err } = await load(vrmWith(null, true));
    check('VRM 0.x still loads, its meta read as 0.x', vrm?.meta?.metaVersion === '0', err?.message); }
}

// ---- 3. Body-first gate (bodygate.js + loadGLB) ----
{
  const GLTF = new TextEncoder().encode(JSON.stringify({ asset: { version: '2.0' }, scenes: [{ nodes: [] }], scene: 0 }));
  fetchHandler = async (path) => /\.glb/.test(path)
    ? new Response(GLTF, { status: 200, headers: { 'content-length': String(GLTF.byteLength) } })
    : new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } });

  setTimeout(() => { console.log('  FAIL  a gate wait or a load hung past 8 s\n\nHUNG'); process.exit(1); }, 8000).unref?.();
  const NOW = Symbol('pending');
  const settledNow = (p) => Promise.race([p, Promise.resolve().then(() => NOW)]);
  const settledByNextTimer = (p) => Promise.race([p, new Promise((r) => setTimeout(() => r(NOW), 0))]);
  const show = (v) => (v === NOW ? 'still pending' : String(v));
  const phasesOf = (name) => works.find((w) => w.label === `glb ${name}`)?.phases ?? [];

  console.log('\nBODYGATE — UNARMED');
  check('starts unarmed and closed', !bodyGateArmed() && !bodyGateOpen());
  { const v = await settledNow(awaitBodyGate(5000)); check('When the body gate is not armed, a wait on it ends at once', v === 'unarmed', show(v)); }
  { const scene = await loadGLB('eidoverse/assets/models/unarmed.glb');
    check('the model loads', !!scene?.isObject3D, String(scene));
    const ph = phasesOf('unarmed');
    check('no body-first phase when nothing is armed', ph.includes('parse') && !ph.includes('body-first'), ph.join('>')); }

  console.log('BODYGATE — ARMED AND CLOSED');
  armBodyGate();
  check('armBodyGate arms', bodyGateArmed() && !bodyGateOpen());
  { const real = globalThis.setTimeout, asked = [];
    let p;
    globalThis.setTimeout = (fn, ms) => { asked.push({ fn, ms }); return 0; };
    try { p = awaitBodyGate(120); } finally { globalThis.setTimeout = real; }
    const before = await settledByNextTimer(p);
    asked.forEach((t) => t.fn());
    const v = await settledByNextTimer(p);
    check('If an armed body gate never opens, each wait on it runs to its time limit',
      asked.length === 1 && asked[0].ms === 120 && before === NOW && v === 'timeout',
      `timers asked ${asked.map((t) => t.ms).join(',') || 'none'}; before the cap: ${show(before)}; at the cap: ${show(v)}`); }
  check('a timed-out wait does not open the gate', !bodyGateOpen());
  const held = loadGLB('eidoverse/assets/models/armed.glb');
  await tryUntil('the armed load reaches a phase past download', () => phasesOf('armed').some((p) => p !== 'download'), { ms: 4000 });
  const before = phasesOf('armed').slice();
  check('bytes arrived, parse is HELD in body-first', before.includes('body-first') && !before.includes('parse') && !before.includes('queued'), before.join('>'));
  { const p = awaitBodyGate(5000); const before = await settledByNextTimer(p); releaseBodyGate('test'); const v = await settledByNextTimer(p);
    check('Opening the body gate ends any wait that is still pending on it', before === NOW && v === 'open', `before release: ${show(before)}; after: ${show(v)}`); }
  { const scene = await held; const after = phasesOf('armed');
    check('release lets the held parse proceed and the model resolve', !!scene?.isObject3D && after.indexOf('body-first') < after.indexOf('parse'), after.join('>')); }

  console.log('BODYGATE — OPEN');
  check('released once → open', bodyGateOpen());
  releaseBodyGate('again'); check('a second release is a no-op', bodyGateOpen());
  { const v = await settledNow(awaitBodyGate(5000)); check('Once the body gate is open, every later wait on it ends at once', v === 'open', show(v)); }
  { const scene = await loadGLB('eidoverse/assets/models/open.glb');
    check('an open gate is not waited on', !!scene?.isObject3D && !phasesOf('open').includes('body-first'), phasesOf('open').join('>')); }
}

S.done();
