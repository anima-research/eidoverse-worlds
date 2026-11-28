// bun test/client/loading-recovery-probe.mjs — an object whose model won't load says so, and Retry recovers it (#166).
// A scratch sequencer and the real client on the house bench (harness.ts scratchBench: its CSP, sky and GPU guards); every
// entity is a real request (create, set, delete) through the authority.
//   L1  a model whose download fails every attempt reads `failed`, with its error and a Retry
//   L2  the scene panel's Retry loading button, pressed from the keyboard, queues one retry (a second is coalesced)
//   L3  the retry loads it: `ready`, the error cleared, after exactly one more fetch
//   L4  two downloads sharing a display name keep separate progress entries
//   L5  a far object is a reservation the panel hears of; it reads `deferred` and offers no Retry (no residency bypass)
//   L6  a residency sweep repaints the panel when an object crosses the radius with no load to repaint it (a failed one,
//       in its back-off, carried out of range), and not on every sweep
//   L7  a failure that lands after its object was removed, or re-modelled, revives nothing
//   L8  a world reset forgets every status, and a failure from the old world that lands after it revives none
import { scratchBench, mkCheck } from '../harness/harness.ts';
import { Document, NodeIO } from '@gltf-transform/core';
import { until, pause } from '../gate/wait.ts';

// a one-triangle GLB: the bytes a recovered download serves
const doc = new Document();
const buf = doc.createBuffer();
const pos = doc.createAccessor().setType('VEC3').setArray(new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0])).setBuffer(buf);
doc.createScene().addChild(doc.createNode().setMesh(doc.createMesh().addPrimitive(doc.createPrimitive().setAttribute('POSITION', pos))));
const GLB = Buffer.from(await new NodeIO().writeBinary(doc));

const WORLD = 'recovery';
const { cdp, cws, evalJson, cleanup, BASE } = await scratchBench('loading-recovery', { worlds: [WORLD], owner: 'recovery', serverEnv: { TRUST_NAMES: '1', ACT_RATE: '1000' } });
const { check, tally } = mkCheck();
const J = JSON.stringify;
// a page-side step with the probe's helpers in reach (L): its value comes back by value
const js = (body) => evalJson(`(async () => { const L = globalThis.__lr; ${body} })()`);
const status = (id) => js(`return L.models.materializationStatus(${J(id)});`);
const create = (model, at = null) => js(`const r = await L.ask('create', { id: '$t', model: ${J(model)}, components: { transform: { pos: ${at ? J(at) : 'L.near()'} } } }); return r.ids.$t;`);
const heardOf = (id, n) => js(`return L.events.slice(${n}).filter((x) => x === ${J(id)}).length;`);
const eventCount = () => js('return L.events.length;');

const errs = [];
cws.addEventListener('message', (ev) => {
  const m = JSON.parse(String(ev.data));
  if (m.method === 'Runtime.exceptionThrown') errs.push(String(m.params?.exceptionDetails?.exception?.description ?? m.params?.exceptionDetails?.text).slice(0, 300));
});

// ---- the model store, answered by the probe. Only these downloads pause: a '*' pattern pauses every module the client
// loads, which kept a Windows runner from booting in 120 s
// fetchBytes retries a 5xx (three tries): fail the whole first load, then serve the model
let attempts = 0, healthy = false;
// downloads the probe answers when it chooses; once released, every later attempt fails at once
const held = []; let release = false;
const fulfill = (requestId, code, body, type = 'text/plain') => cdp.send('Fetch.fulfillRequest', { requestId, responseCode: code, responseHeaders: [{ name: 'content-type', value: type }], body: Buffer.from(body).toString('base64') }).catch(() => {});
const failHeld = async () => { release = true; for (const r of held.splice(0)) await fulfill(r, 503, 'stale failure'); };
cws.addEventListener('message', (ev) => {
  const m = JSON.parse(String(ev.data));
  if (m.method !== 'Fetch.requestPaused') return;
  const { requestId, request: { url } } = m.params;
  const name = new URL(url).pathname.split('/').pop();
  if (name === 'recovery.glb') { attempts++; void (healthy ? fulfill(requestId, 200, GLB, 'model/gltf-binary') : fulfill(requestId, 503, 'unavailable')); }
  else if (/^held-.*\.glb$/.test(name)) { if (release) void fulfill(requestId, 503, 'stale failure'); else held.push(requestId); }
  else if (name === 'broken.glb') void fulfill(requestId, 503, 'unavailable');   // never loads
  else void cdp.send('Fetch.continueRequest', { requestId }).catch(() => {});
});
// Enter on the focused element, as a keyboard sends it (a button's activation rides the keypress's text)
const pressEnter = async () => {
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, text: '\r' });
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
};

try {
  await cdp.send('Page.navigate', { url: `${BASE}/?world=${WORLD}&name=recovery` });
  await until('the engine is up', () => evalJson('globalThis.__ewEngineUp === true').catch(() => false), { ms: 120000 });
  await until('the fold is live', () => evalJson(`import('/lib/net.js').then((m) => m.net.joined === true && m.replica.active)`).catch(() => false), { ms: 60000 });
  await cdp.send('Fetch.enable', { patterns: [{ urlPattern: '*/library/store/*' }] });
  await evalJson(`(async () => {
    const { sendRequest } = await import('/lib/net.js');
    const { camera, THREE } = await import('/lib/core.js');
    const { bus } = await import('/lib/base.js');
    globalThis.__lr = {
      models: await import('/lib/realize/models.js'), assets: await import('/lib/assets.js'), st: (await import('/lib/state.js')).state, events: [],
      // a request through the authority: refused is a probe failure, not a row
      ask: async (verb, args) => { const r = await sendRequest(verb, args); if (!r.ok) throw new Error(verb + ' refused: ' + JSON.stringify(r.refused)); return r; },
      // two metres in front of the eye, on the ground: inside the residency radius
      near: () => { const p = camera.getWorldPosition(new THREE.Vector3()); return [p.x, 0, p.z - 2]; },
    };
    bus.on('materialization', (e) => globalThis.__lr.events.push(e.id));
    return true;
  })()`);

  // ---- L1-L3: failure, the panel's keyboard retry, recovery
  const rec = await create('store/recovery.glb');
  await until('the model fails', async () => (await status(rec))?.state === 'failed', { ms: 60000 });
  const failed = await status(rec);
  check('L1 a model that fails every attempt reads failed, with its error and a Retry', failed?.state === 'failed' && !!failed.error && failed.retryAvailable === true && attempts === 3, J({ failed, attempts }));
  await js(`(await import('/lib/scenegraph.js')).sceneSelect(${J(rec)}); return true;`);
  await until('the Retry button shows', () => evalJson(`!!document.querySelector('button[data-act="retry"]')`), { ms: 20000 });
  healthy = true;
  await evalJson(`(document.querySelector('button[data-act="retry"]').focus(), true)`);
  await pressEnter();
  const second = await js(`return L.models.retryMaterialization(${J(rec)});`);
  check('L2 the panel\'s Retry loading, pressed from the keyboard, queues one retry; a second is coalesced', second === false, J({ second }));
  await until('the retry loads it', async () => (await status(rec))?.state === 'ready', { ms: 60000 });
  const ready = await status(rec);
  check('L3 the retry loads it: ready, the error cleared, after one more fetch', ready?.state === 'ready' && !ready.error && attempts === 4, J({ ready, attempts }));

  // ---- L4: two downloads with one display name; L5: a far reservation
  const LABEL = 'identical display name prefix longer than 28';
  await js(`for (const n of ['held-a', 'held-b', 'held-c']) L.assets.libLabels.set('store/' + n + '.glb', ${J(LABEL)}); return true;`);
  const a = await create('store/held-a.glb'), b = await create('store/held-b.glb');
  await until('both held downloads asked for', () => held.length >= 2, { ms: 30000 });
  const side = await js(`return L.assets.loadingItems().filter((x) => x.label === ${J(LABEL.slice(0, 28))}).length;`);
  check('L4 two downloads sharing a display name keep separate progress entries', held.length === 2 && side === 2, J({ held: held.length, side }));
  const n0 = await eventCount();
  const far = await create('store/never-fetch.glb', [3000, 0, 0]);
  const farHeard = (await heardOf(far, n0)) > 0;
  const farStatus = await status(far);
  const farRetry = await js(`return L.models.retryMaterialization(${J(far)});`);
  check('L5 a far object is a reservation the panel hears of: deferred, no Retry', farHeard && farStatus?.state === 'deferred' && !farStatus.retryAvailable && farRetry === false, J({ farHeard, farStatus, farRetry }));

  // ---- L6: the sweep repaints on a transition only
  // the realizer sweeps on its own every 500 ms: a far object standing still is heard of by none of them
  const q0 = await js('L.models.residencySweep(); return L.events.length;');
  await pause('a still object across two of the realizer\'s own sweeps: the time is the row', 1200);
  const quiet = await heardOf(far, q0);
  // out of range, a failed object starts no load (the sweep promotes only inside the radius): only the transition says so
  const broken = await create('store/broken.glb');
  await until('the broken model fails', async () => (await status(broken))?.state === 'failed', { ms: 60000 });
  const c0 = await eventCount();
  await js(`await L.ask('set', { id: ${J(broken)}, component: 'transform', value: { pos: [3000, 0, 0] } }); return true;`);
  const crossed = !!(await until('the panel hears the failed object leave range', () => heardOf(broken, c0), { ms: 5000 }).catch(() => 0));
  const outside = await status(broken);
  check('L6 a sweep repaints the panel when a failed object leaves range, and not on every sweep', quiet === 0 && crossed && outside?.state === 'deferred', J({ quiet, crossed, outside }));

  // ---- L7: stale failures revive nothing
  await js(`await L.ask('delete', { id: ${J(a)} }); await L.ask('set', { id: ${J(b)}, component: 'model', value: 'store/recovery.glb' }); return true;`);
  await until('the delete and the new model fold', () => js(`const e = L.st.st.entities; return !e[${J(a)}] && e[${J(b)}]?.model === 'store/recovery.glb';`), { ms: 10000 });
  await failHeld();
  await until('the re-modelled object loads', async () => (await status(b))?.state === 'ready', { ms: 30000 }).catch(() => {});
  const [goneA, nowB] = [await status(a), await status(b)];
  check('L7 a failure that lands after its object was removed or re-modelled revives nothing', goneA === null && nowB?.state === 'ready' && !nowB.error, J({ goneA, nowB }));

  // ---- L8: a reset forgets, and the old world's failure revives nothing
  release = false;
  const c = await create('store/held-c.glb');
  await until('its download asked for', () => held.length >= 1, { ms: 30000 });
  await evalJson(`import('/lib/state.js').then((s) => { s.reset(); return true; })`);
  await failHeld();
  await pause('the old world\'s failure lands after the reset: that it revives nothing is the row', 500);
  const after = await js(`return ${J([rec, c])}.map((i) => L.models.materializationStatus(i));`);
  check('L8 a reset forgets every status, and a failure that lands after it revives none', after.every((s) => s === null), J({ after }));
  // headless Chrome has no working GPU: WebGPU's error scopes complain on every boot (colour-picker-bench, same filter)
  const real = errs.filter((e) => !/popErrorScope|sky finish/.test(e));
  check('no page errors', real.length === 0, real.slice(0, 2).join(' | ') || 'none');
} catch (e) { check('probe ran', false, String(e?.stack ?? e).slice(0, 400)); }
console.log(`[loading-recovery] ${tally.passed} passed, ${tally.failed} failed${tally.note()}`);
await cleanup(tally.failed ? 1 : 0);
process.exit(tally.failed ? 1 : 0);
