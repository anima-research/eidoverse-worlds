// test/client/assets-unit-test.mjs — assets.js & body-gate.js unit contracts consolidated from fetchbytes, vrm-license,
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
  stubResolve(build, /^(\.\.?\/)+(render\/)?load-work\.js$/, () => ({ path: here('../stubs/load-work-stub.mjs') }));
} });

let fetchHandler = async () => new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } });
globalThis.fetch = (...a) => fetchHandler(...a);

const { works } = await import('../stubs/load-work-stub.mjs');
const { armBodyGate, bodyGateArmed, releaseBodyGate, bodyGateOpen, awaitBodyGate } = await import('../../client/lib/render/body-gate.js');
const { fetchBytes, makeLoader, loadGLB, loadVRM } = await import('../../client/lib/assets.js');
const { Avatar } = await import('../../client/lib/avatar/avatar.js');
const { deriveLandmarks } = await import('../../client/lib/avatar/landmarks.js');
const { resolveWingFold } = await import('../../client/lib/avatar/wings.js');
const { WINGS_FOLDED } = await import('../../shared/wing-presence.js');
const { parseGlb } = await import('../../server/glb-parse.ts');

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

// ---- 3. Body-first gate (body-gate.js + loadGLB) ----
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

// ---- 4. loadVRM production wiring: extracts every named glTF clip once into vrm.userData.rigPoses ----
console.log('\nVRM RIG POSES TABLE (loadVRM)');
{
  const base = parseGlb(fixture(1, false));
  base.json.nodes.push({ name: 'L_Wing_Upper', rotation: [0, 0, 0, 1] });
  const wingIdx = base.json.nodes.length - 1;
  base.json.nodes[0].children = [...(base.json.nodes[0].children ?? []), wingIdx];
  const wantQ = [0, Math.SQRT1_2, 0, Math.SQRT1_2];
  // Build a BIN chunk with 2-key `wings-folded` + 200-key `wave` clips: loadVRM keeps BOTH names as 4-number first keys
  const nWave = 200, foldBytes = 8 + 32, waveOff = foldBytes;
  const bin = new Uint8Array(waveOff + nWave * 20), dv = new DataView(bin.buffer);
  dv.setFloat32(0, 0, true); dv.setFloat32(4, 1, true);
  for (let k = 0; k < 4; k++) { dv.setFloat32(8 + k * 4, wantQ[k], true); dv.setFloat32(24 + k * 4, wantQ[k], true); }
  for (let i = 0; i < nWave; i++) {
    dv.setFloat32(waveOff + i * 4, i * 0.01, true);
    dv.setFloat32(waveOff + nWave * 4 + i * 16 + 12, 1, true);
  }
  base.json.buffers = [{ byteLength: bin.length }];
  base.json.bufferViews = [
    { buffer: 0, byteOffset: 0, byteLength: 8 },
    { buffer: 0, byteOffset: 8, byteLength: 32 },
    { buffer: 0, byteOffset: waveOff, byteLength: nWave * 4 },
    { buffer: 0, byteOffset: waveOff + nWave * 4, byteLength: nWave * 16 },
  ];
  base.json.accessors = [
    { bufferView: 0, componentType: 5126, count: 2, type: 'SCALAR', min: [0], max: [1] },
    { bufferView: 1, componentType: 5126, count: 2, type: 'VEC4' },
    { bufferView: 2, componentType: 5126, count: nWave, type: 'SCALAR', min: [0], max: [(nWave - 1) * 0.01] },
    { bufferView: 3, componentType: 5126, count: nWave, type: 'VEC4' },
  ];
  base.json.animations = [
    { name: WINGS_FOLDED, samplers: [{ input: 0, output: 1, interpolation: 'LINEAR' }], channels: [{ sampler: 0, target: { node: wingIdx, path: 'rotation' } }] },
    { name: 'wave', samplers: [{ input: 2, output: 3, interpolation: 'LINEAR' }], channels: [{ sampler: 0, target: { node: 0, path: 'rotation' } }] },
  ];
  const vrmBytes = glbOf(base.json, bin);
  fetchHandler = async (p) => /\.vrm/.test(p)
    ? new Response(vrmBytes, { status: 200, headers: { 'content-length': String(vrmBytes.byteLength) } })
    : new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } });
  const vrm = await loadVRM('wing-fold-wiring.vrm');
  const poses = vrm?.userData?.rigPoses ?? {};
  const foldKey = poses[WINGS_FOLDED]?.bones?.L_Wing_Upper;
  const waveKey = poses.wave?.bones?.root;
  const node = vrm?.scene?.getObjectByName('L_Wing_Upper');
  const resolved = node ? resolveWingFold([{ node, rest: node.quaternion.clone() }], poses[WINGS_FOLDED]) : null;
  check('loadVRM extracts all named glTF clips into vrm.userData.rigPoses as plain 4-number first keys and feeds resolveWingFold',
    Array.isArray(foldKey) && foldKey.length === 4 && Array.isArray(waveKey) && waveKey.length === 4
    && (vrm?.scene?.animations?.length ?? 0) === 0
    && resolved?.source === 'clip',
    `poses=${Object.keys(poses).join(',')}, anims=${vrm?.scene?.animations?.length}, src=${resolved?.source}`);

  // A-43 (#14): a plain GLB with a scene loads cleanly as a non-humanoid body (never raw TypeError),
  // while a plain GLB with no scenes rejects cleanly with 'body asset has no scene'.
  {
    const withScene = glbOf({ asset: { version: '2.0' }, scenes: [{ nodes: [] }], scene: 0 });
    fetchHandler = async (p) => /\.vrm/.test(p)
      ? new Response(withScene, { status: 200, headers: { 'content-length': String(withScene.byteLength) } })
      : new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } });
    const loaded = await loadVRM('plain-non-humanoid-with-scene.vrm');
    check('A-43 plain GLB (with-scene) loaded via loadVRM resolves as a non-humanoid body with bodyTags',
      !!loaded?.scene && loaded.humanoid == null && loaded.userData?.bodyTags?.ok === true,
      `scene=${!!loaded?.scene} humanoid=${loaded?.humanoid} ok=${loaded?.userData?.bodyTags?.ok}`);

    const noScenes = glbOf({ asset: { version: '2.0' } });
    fetchHandler = async (p) => /\.vrm/.test(p)
      ? new Response(noScenes, { status: 200, headers: { 'content-length': String(noScenes.byteLength) } })
      : new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } });
    let plainErr = null;
    try { await loadVRM('plain-not-vrm-no-scenes.vrm'); } catch (e) { plainErr = e; }
    check("A-43 plain GLB (no-scenes) loaded via loadVRM rejects cleanly with 'body asset has no scene', never raw TypeError",
      plainErr instanceof Error && !(plainErr instanceof TypeError) && plainErr.message === 'body asset has no scene',
      plainErr ? `${plainErr.constructor.name}: ${plainErr.message}` : 'resolved');
  }

  // A-44 (#555): real loadVRM -> real Avatar -> real deriveLandmarks with Blender-sanitized names
  // (`Mitten.L` -> `MittenL`, `Left Mitten` -> `Left_Mitten`) and an unnamed tagged node (`head`).
  // Exercises `assets.js` gltfNodes, `avatar.js` `_nodeByName`/`tagNode`/`_applyReach`, and `landmarks.js` `rawNode`.
  {
    const blenderGlb = glbOf({
      asset: {
        version: '2.0',
        extras: {
          eidoverse: {
            body: {
              chains: {
                mitten_l: { nodes: ['MittenAnchor', 'Mitten.L'], mode: 'ik', floating: true, stretch: 'free', maxExtendM: 2.0 },
                left_mitten: { nodes: ['MittenAnchor', 'Left Mitten'], mode: 'ik', floating: true, stretch: 'free', maxExtendM: 2.0 },
              },
            },
            contacts: {
              mitten_dot: { node: 'Mitten.L', offset: [0, 0, 0.05], normal: [0, 0, 1], tier: 'social' },
            },
          },
        },
      },
      scene: 0,
      scenes: [{ nodes: [0] }],
      nodes: [
        { name: 'CloudRoot', children: [1, 4], extras: { eidoverse: { tags: ['root'] } } },
        { name: 'MittenAnchor', translation: [-0.4, 1.0, 0], children: [2, 3] },
        { name: 'Mitten.L', translation: [-0.1, 0, 0], extras: { eidoverse: { tags: ['reach:mitten_l'] } } },
        { name: 'Left Mitten', translation: [0.1, 0, 0], extras: { eidoverse: { tags: ['reach:left_mitten'] } } },
        { translation: [0, 1.5, 0], extras: { eidoverse: { tags: ['head'] } } },
      ],
    });
    fetchHandler = async (p) => /\.glb/.test(p)
      ? new Response(blenderGlb, { status: 200, headers: { 'content-length': String(blenderGlb.byteLength) } })
      : new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } });
    const loaded = await loadVRM('blender-sanitized-names.glb');
    const av = new Avatar('blender-cloud', loaded, {}, { lamps: false });
    try {
      const headNode = av.tagNode('head');
      const setOk = av.setReach('mitten_l', [-1.2, 1.0, 0], { weight: 1 });
      av._applyReach(0.25, 250);
      const status = av.reachStatus().mitten_l;
      const marks = deriveLandmarks(av);
      const mittenDot = marks.get('mitten_dot');
      check('A-44 real loadVRM + Avatar + deriveLandmarks resolve Mitten.L reach/contact and unnamed head node by glTF index',
        !!headNode && headNode.name === '' && Math.abs(headNode.position.y - 1.5) < 1e-4
        && setOk === true && status?.gap === 0 && !status.bound?.includes('missing-nodes')
        && mittenDot?.how === 'declared' && mittenDot?.node?.name === 'MittenL',
        JSON.stringify({
          head: headNode ? [headNode.name, headNode.position.toArray()] : null,
          setOk, status,
          contact: mittenDot ? { how: mittenDot.how, node: mittenDot.node?.name } : null,
        }));
      // a head no clip moves, looking at somebody: each frame turned it on from where the last one had left it, and it never settled
      const goal = headNode.position.clone().set(1.5, 1.5, 1.5), faced = [];
      av.clearReach(); av.setGazeTarget(goal);
      for (let i = 0; i < 12; i++) { av.update(0.016, 1000 + 16 * i); faced.push(headNode.position.clone().set(0, 0, 1).applyQuaternion(headNode.quaternion).dot(goal.clone().sub(headNode.position).normalize())); }
      check('A-45 a body with no humanoid looks at you and goes on looking', faced.every((d) => d > 0.999), JSON.stringify(faced.map((d) => +d.toFixed(2))));
    } finally {
      av.dispose();
    }
  }

  // A-46 (#14): real loadVRM -> real Avatar -> real Ragdoll for articulated non-humanoid bodies
  // Covers: (1) core bracing keeps arm roots on the body, (2) remote Avatar replaying finalPose matches owner (<1cm)
  // even with non-identity rest rotations, (3) 8-arm octopus distributes the 24-particle cap across all 8 arms,
  // and (4) floor-origin dumb-cloud.glb settles with its head above the floor.
  {
    const { Ragdoll } = await import('../../client/lib/ragdoll/ragdoll.js');
    const fs = await import('node:fs');
    const makeOctoGlb = (arms, segs, turned = false, rootOnFloor = false) => {
      const nodes = [
        { name: 'Top', children: [1], ...(rootOnFloor ? { extras: { eidoverse: { tags: ['root'] } } } : {}) },
        { name: 'Core', translation: [0, 1, 0], children: [2], ...(rootOnFloor ? {} : { extras: { eidoverse: { tags: ['root'] } } }) },
        { name: 'Dome', translation: [0, 0.35, 0], extras: { eidoverse: { tags: ['head'] } } },
      ];
      const chains = {};
      for (let a = 0; a < arms; a++) {
        const th = (a * 2 * Math.PI) / arms;
        const names = [];
        let par = 1;
        for (let k = 0; k < segs; k++) {
          const r = k ? 0.16 : 0.2;
          nodes.push({
            ...(turned ? { rotation: [0, 0, Math.sin(0.25), Math.cos(0.25)] } : {}),
            name: `A${a}_${k}`,
            translation: [Math.cos(th) * r, k ? -0.04 : 0, Math.sin(th) * r],
          });
          const me = nodes.length - 1;
          (nodes[par].children ??= []).push(me);
          par = me;
          names.push(`A${a}_${k}`);
        }
        chains[`arm${a}`] = { nodes: names, mode: 'ik', stretch: 1.0 };
        nodes[par].extras = { eidoverse: { tags: [`reach:arm${a}`] } };
      }
      return glbOf({ asset: { version: '2.0', extras: { eidoverse: { body: { chains } } } }, scene: 0, scenes: [{ nodes: [0] }], nodes });
    };
    const dropBody = async (label, bytes) => {
      fetchHandler = async (p) => /\.glb/.test(p)
        ? new Response(bytes, { status: 200, headers: { 'content-length': String(bytes.byteLength) } })
        : new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } });
      const av = new Avatar(label, await loadVRM(`${label}.glb`), {}, { lamps: false });
      av.update(0.016, 1);
      av.root.updateMatrixWorld(true);
      const rd = new Ragdoll(av, av.root.position.clone().set(1.5, 0, 0.5));
      av._limp = true;
      let n = 0, now = 100;
      while (!rd.done && n++ < 1500) { rd.step(1 / 60); now += 16.7; av.update(1 / 60, now); }
      av.update(1 / 60, now + 17);
      av.root.updateMatrixWorld(true);
      return { av, rd };
    };

    const octo2Bytes = makeOctoGlb(2, 4, true, true);
    const { av: av2, rd: rd2 } = await dropBody('octo2x4turned-test', octo2Bytes);
    const wire2 = new Avatar('octo2x4turned-wire', await loadVRM('octo2x4turned-test.glb'), {}, { lamps: false });
    try {
      const drawnDrift = Math.max(...Object.entries(rd2.p).map(([k, p]) => rd2.nodes[k].getWorldPosition(p.clone()).distanceTo(p)));
      const unresolved = Object.keys(rd2.finalPose ?? {}).filter((k) => !av2._resolveBones([k]).length);
      wire2.root.position.copy(av2.root.position);
      wire2.root.quaternion.copy(av2.root.quaternion);
      wire2.setPose(rd2.finalPose);
      for (let i = 0; i < 90; i++) wire2.update(1 / 60, (i + 1) * 16.7);
      wire2.root.updateMatrixWorld(true);
      const wireDrift = Math.max(...Object.keys(rd2.p).map((k) => {
        const wn = k === 'hips' ? wire2._nodeByName(rd2.nodes.hips.name) : k === 'head' ? wire2.tagNode('head') : wire2._nodeByName(k);
        return wn.getWorldPosition(rd2.p[k].clone()).distanceTo(rd2.nodes[k].getWorldPosition(rd2.p[k].clone()));
      }));
      check('A-46a real Avatar octopus (floor root tag + turned rest arms) keeps arms braced to core and remote Avatar matches owner (<1cm)',
        rd2.done && rd2.nodes.hips.name === 'Core' && drawnDrift < 0.05 && unresolved.length === 0 && wireDrift < 0.01,
        JSON.stringify({ done: rd2.done, core: rd2.nodes.hips.name, drawnDrift: +drawnDrift.toFixed(3), wireDrift: +wireDrift.toFixed(4), unresolved }));
    } finally {
      av2.dispose();
      wire2.dispose();
    }

    const { av: av12, rd: rd12 } = await dropBody('octo12x5-test', makeOctoGlb(12, 5, false, true));
    try {
      const simKeys = Object.keys(rd12.p);
      const poseKeys = Object.keys(rd12.finalPose ?? {});
      const stiffArms = Array.from({ length: 12 }, (_, a) => `A${a}`).filter((a) =>
        simKeys.filter((k) => k.startsWith(`${a}_`)).length < 2 || !poseKeys.some((k) => k.startsWith(`${a}_`)));
      const snap = rd12.snapshot();
      check('A-46b 12-arm octopus simulates up to 64 joints so every arm bends while snapshot() stays within the 24-joint wire cap',
        rd12.done && simKeys.length <= 64 && simKeys.length > 24 && snap.j.length === 24 && stiffArms.length === 0,
        JSON.stringify({ particles: simKeys.length, snap: snap.j.length, stiffArms }));
    } finally {
      av12.dispose();
    }

    const cloudBytes = new Uint8Array(fs.readFileSync(new URL('../fixtures/dumb-cloud.glb', import.meta.url)));
    const { av: avCloud, rd: rdCloud } = await dropBody('dumb-cloud-ragdoll', cloudBytes);
    try {
      const headY = avCloud.tagNode('head').getWorldPosition(avCloud.root.position.clone()).y;
      check('A-46c floor-origin dumb-cloud settles with its head above the floor',
        rdCloud.done && headY >= 0,
        JSON.stringify({ done: rdCloud.done, headY: +headY.toFixed(3) }));
    } finally {
      avCloud.dispose();
    }

    // A-46d: bare THREE.Bone skeleton with a `head` tag and no declared chains — all 8 arms bend, and >24-char bone names are dropped from snapshot()
    {
      const nodes = [
        { name: 'SkelRoot', children: [1], extras: { eidoverse: { tags: ['root'] } } },
        { name: 'SkelCore', translation: [0, 1, 0], children: [2] },
        { name: 'SkelHead', translation: [0, 0.35, 0], extras: { eidoverse: { tags: ['head'] } } },
      ];
      const joints = [1, 2];
      for (let a = 0; a < 8; a++) {
        const th = (a * 2 * Math.PI) / 8;
        let par = 1;
        for (let k = 0; k < 3; k++) {
          const r = k ? 0.16 : 0.2;
          const nm = (a === 0 && k === 2) ? 'VeryLongTentacleBoneNameExceeding24Chars' : `S${a}_${k}`;
          nodes.push({ name: nm, translation: [Math.cos(th) * r, k ? -0.04 : 0, Math.sin(th) * r] });
          const me = nodes.length - 1;
          (nodes[par].children ??= []).push(me);
          joints.push(me);
          par = me;
        }
      }
      const skelGlb = glbOf({ asset: { version: '2.0' }, scene: 0, scenes: [{ nodes: [0] }], nodes, skins: [{ joints }] });
      const { av: avSkel, rd: rdSkel } = await dropBody('skel8-no-chains', skelGlb);
      try {
        const poseKeys = Object.keys(rdSkel.finalPose ?? {});
        const stiff = Array.from({ length: 8 }, (_, a) => `S${a}`).filter((a) => !poseKeys.some((k) => k.startsWith(`${a}_`)));
        const snap = rdSkel.snapshot();
        const over24 = snap.j.filter((j) => j.length > 24);
        check('A-46d bare skeleton with head tag and no chains bends all 8 arms and drops >24-char names from snapshot()',
          rdSkel.done && stiff.length === 0 && over24.length === 0 && snap.j.length <= 24,
          JSON.stringify({ particles: Object.keys(rdSkel.p).length, stiff, over24, snap: snap.j.length }));
      } finally {
        avSkel.dispose();
      }
    }

    // A-46e: chains that start at the core node itself (floor-level root tag) still anchor on Core and keep head above ground
    {
      const nodes = [
        { name: 'Top', children: [1], extras: { eidoverse: { tags: ['root'] } } },
        { name: 'Core', translation: [0, 1, 0], children: [2] },
        { name: 'Dome', translation: [0, 0.35, 0], extras: { eidoverse: { tags: ['head'] } } },
      ];
      const chains = {};
      for (let a = 0; a < 4; a++) {
        const th = (a * 2 * Math.PI) / 4;
        const names = ['Core'];
        let par = 1;
        for (let k = 0; k < 3; k++) {
          const r = k ? 0.16 : 0.2;
          nodes.push({ name: `C${a}_${k}`, translation: [Math.cos(th) * r, k ? -0.04 : 0, Math.sin(th) * r] });
          const me = nodes.length - 1;
          (nodes[par].children ??= []).push(me);
          par = me;
          names.push(`C${a}_${k}`);
        }
        chains[`arm${a}`] = { nodes: names, mode: 'ik', stretch: 1.0 };
      }
      const coreChainGlb = glbOf({ asset: { version: '2.0', extras: { eidoverse: { body: { chains } } } }, scene: 0, scenes: [{ nodes: [0] }], nodes });
      const { av: avCore, rd: rdCore } = await dropBody('core-started-chains', coreChainGlb);
      try {
        const headY = avCore.tagNode('head').getWorldPosition(avCore.root.position.clone()).y;
        check('A-46e chains starting at the core node itself still pick Core as hips and keep head above ground',
          rdCore.done && rdCore.nodes.hips.name === 'Core' && headY >= 0,
          JSON.stringify({ core: rdCore.nodes.hips.name, headY: +headY.toFixed(3) }));
      } finally {
        avCore.dispose();
      }
    }
  }
}

// ---- 5. loadGLB clone-compile fast path (unmodified clones skip warm/compileAsync; material-overridden clones still compile) ----
console.log('\nLOADGLB CLONE COMPILE');
{
  const { renderer, THREE } = await import('../stubs/core-stub.mjs');
  const pos = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]);
  const bin = new Uint8Array(pos.buffer);
  const meshGlb = glbOf({
    asset: { version: '2.0' },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ mesh: 0 }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }],
    buffers: [{ byteLength: bin.byteLength }],
    bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: bin.byteLength }],
    accessors: [{ bufferView: 0, componentType: 5126, count: 3, type: 'VEC3', min: [0, 0, 0], max: [1, 1, 0] }],
  }, bin);
  fetchHandler = async (p) => /\.glb/.test(p)
    ? new Response(meshGlb, { status: 200, headers: { 'content-length': String(meshGlb.byteLength) } })
    : new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } });

  const origCompile = renderer.compileAsync;
  let compiles = 0;
  renderer.compileAsync = async (...a) => { compiles++; return origCompile.apply(renderer, a); };
  try {
    const P = 'eidoverse/assets/models/clone-fast.glb';
    await loadGLB(P);
    const afterFirst = compiles;
    await Promise.all([loadGLB(P), loadGLB(P), loadGLB(P)]);
    const afterClones = compiles;
    await loadGLB(P, { beforeCompile: (o) => o.traverse((m) => { if (m.isMesh) m.material = new THREE.MeshStandardMaterial(); }) });
    const afterMutated = compiles;
    check('first load compiles once; unmodified clones skip compileAsync; beforeCompile material swap still compiles',
      afterFirst === 1 && afterClones === 1 && afterMutated === 2,
      `afterFirst=${afterFirst}, afterClones=${afterClones}, afterMutated=${afterMutated}`);

    // If the very first clone is mutated by beforeCompile, it must NOT mark the proto compiled for later unmodified clones
    compiles = 0;
    const P2 = 'eidoverse/assets/models/clone-mutated-first.glb';
    await loadGLB(P2, { beforeCompile: (o) => o.traverse((m) => { if (m.isMesh) m.material = new THREE.MeshStandardMaterial(); }) });
    const mFirst = compiles;
    await loadGLB(P2);
    const uSecond = compiles;
    await loadGLB(P2);
    const uThird = compiles;
    check('a mutated first clone does not poison compiledLibs for the first unmodified clone (which then caches for #3)',
      mFirst === 1 && uSecond === 2 && uThird === 2,
      `mFirst=${mFirst}, uSecond=${uSecond}, uThird=${uThird}`);

    // If scene/shadow/lightFeatures state changes, the next clone re-compiles once for the new state
    const { lightFeatures } = await import('../../client/lib/render/light-features.js');
    compiles = 0;
    lightFeatures.add('soft-lamp');
    try {
      await loadGLB(P);
      const afterToggle = compiles;
      await loadGLB(P);
      const afterSecond = compiles;
      check('changing lightFeatures invalidates compiledLibs and re-compiles once for the new state',
        afterToggle === 1 && afterSecond === 1,
        `afterToggle=${afterToggle}, afterSecond=${afterSecond}`);
    } finally {
      lightFeatures.delete('soft-lamp');
    }
    // If the first clone is discarded without ever being drawn (and nothing else holds the proto), compiledLibs must clear
    const { discardObject } = await import('../../client/lib/render/discard.js');
    compiles = 0;
    const P3 = 'eidoverse/assets/models/clone-undrawn-drop.glb';
    const undrawn = await loadGLB(P3);
    discardObject(undrawn);
    await loadGLB(P3);
    check('discarding the first clone undrawn clears compiledLibs so the next clone re-compiles',
      compiles === 2,
      `compiles=${compiles}`);
  } finally {
    renderer.compileAsync = origCompile;
  }
}

// ---- three's memory count, which the limits read (three's own Info; assets.js installs the count on the page's renderer) ----
{
  const { default: Info } = await import('../../client/node_modules/three/src/renderers/common/Info.js');
  const { CompressedTexture, RGBA_S3TC_DXT5_Format } = await import('../../client/node_modules/three/build/three.module.js');
  const { countCompressed } = await import('../../client/lib/assets.js');
  const info = new Info(); countCompressed?.(info);
  const t = new CompressedTexture([[256, 65536], [128, 16384], [64, 4096]].map(([w, n]) => ({ width: w, height: w, data: new Uint8Array(n) })), 256, 256, RGBA_S3TC_DXT5_Format);
  info.createTexture(t); const loaded = info.memory.total; info.destroyTexture(t);
  check('a compressed texture counts for the bytes it holds, and for none once it is gone', loaded === 86016 && info.memory.total === 0, `${loaded} bytes, then ${info.memory.total}`);
}

S.done();
