// gate: lane=browser
// test/client/loading-recovery-probe.mjs — failed model downloads explain themselves and recover via Retry.
//   BUN_RUNTIME_TRANSPILER_CACHE_PATH=0 bun test/client/loading-recovery-probe.mjs
//   L1  a model whose download fails every attempt reads `failed`, with its error and a Retry
//   L2  Builder Mode's Hierarchy & Inspector show the status and Retry loading, pressed from the keyboard, queues one retry (a second is coalesced)
//   L3  the retry loads it: `ready`, the error cleared, after exactly one more fetch
//   L4  two downloads sharing a display name keep separate progress entries
//   L5  a far object reads `deferred` with no Retry; a non-model host entity reports null status
//   L6  a residency sweep repaints the panel on a range crossing only, not on every sweep
//   L7  a failure that lands after its object was removed, or re-modelled, revives nothing
//   L8  a world reset forgets every status, and a failure from the old world revives none
import { browserBench, mkCheck } from '../harness/harness.ts';
import { Document, NodeIO } from '@gltf-transform/core';
import { until, pause } from '../gate/wait.ts';

const doc = new Document();
const buf = doc.createBuffer();
const pos = doc.createAccessor().setType('VEC3').setArray(new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0])).setBuffer(buf);
doc.createScene().addChild(doc.createNode().setMesh(doc.createMesh().addPrimitive(doc.createPrimitive().setAttribute('POSITION', pos))));
const GLB = Buffer.from(await new NodeIO().writeBinary(doc));

const WORLD = 'recovery';
const { cdp, cws, evalJson, boot, pageErrors, cleanup, die, BASE } = await browserBench('loading-recovery', { worlds: [WORLD], owner: 'recovery', serverEnv: { TRUST_NAMES: '1', ACT_RATE: '1000' } });
const { check, tally } = mkCheck();
const J = JSON.stringify;
const js = (body) => evalJson(`(async () => { const L = globalThis.__lr; ${body} })()`);
const status = (id) => js(`return L.models.materializationStatus(${J(id)});`);
const create = (model, at = null) => js(`const r = await L.ask('create', { id: '$t', model: ${J(model)}, components: { transform: { pos: ${at ? J(at) : 'L.near()'} } } }); return r.ids.$t;`);
const heardOf = (id, n) => js(`return L.events.slice(${n}).filter((x) => x === ${J(id)}).length;`);
const eventCount = () => js('return L.events.length;');

let attempts = 0, healthy = false;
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
  else if (name === 'broken.glb') void fulfill(requestId, 503, 'unavailable');
  else void cdp.send('Fetch.continueRequest', { requestId }).catch(() => {});
});
const pressEnter = async () => {
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, text: '\r' });
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
};

let gpuNote = '';
try {
  const booted = await boot(`${BASE}/?world=${WORLD}&name=recovery`, { ms: 120_000 });
  if (!booted) await die(1, 'the client did not boot');
  await until('the fold is live', () => evalJson(`import('/lib/net.js').then((m) => m.net.joined === true && m.replica.active)`).catch(() => false), { ms: 60000 });
  await cdp.send('Fetch.enable', { patterns: [{ urlPattern: '*/library/store/*' }] });
  await evalJson(`(async () => {
    const { sendRequest } = await import('/lib/net.js');
    const { camera, THREE } = await import('/lib/core.js');
    const { bus } = await import('/lib/base.js');
    globalThis.__lr = {
      models: await import('/lib/realize/models.js'), assets: await import('/lib/assets.js'), st: (await import('/lib/state.js')).state, events: [],
      ask: async (verb, args) => { const r = await sendRequest(verb, args); if (!r.ok) throw new Error(verb + ' refused: ' + JSON.stringify(r.refused)); return r; },
      near: () => { const p = camera.getWorldPosition(new THREE.Vector3()); return [p.x, 0, p.z - 2]; },
    };
    bus.on('materialization', (e) => globalThis.__lr.events.push(e.id));
    return true;
  })()`);

  // ---- L1-L3: failure, Builder Mode Hierarchy/Inspector keyboard retry, recovery
  const rec = await create('store/recovery.glb');
  await until('the model fails', async () => (await status(rec))?.state === 'failed', { ms: 60000 });
  const failed = await status(rec);
  check('L1 a model that fails every attempt reads failed, with its error and a Retry', failed?.state === 'failed' && !!failed.error && failed.retryAvailable === true && attempts === 3, J({ failed, attempts }));
  const RETRY_SEL = '[data-frame="inspector"] button[data-act="retry"]';
  await js(`(await import('/lib/edit/build.js')).setBuildMode(true, { quiet: true }); (await import('/lib/scene-graph.js')).sceneSelect(${J(rec)}); return true;`);
  await until('the Inspector Retry button shows', () => evalJson(`!!document.querySelector(${J(RETRY_SEL)})`), { ms: 20000 });
  const uiFailed = await evalJson(`({
    hier: document.querySelector('[data-frame="hierarchy"] [data-id="' + CSS.escape(${J(rec)}) + '"]')?.textContent ?? '',
    status: document.querySelector('[data-frame="inspector"] [role="status"]')?.textContent ?? '',
  })`);
  healthy = true;
  const focused = await evalJson(`(() => { const b = document.querySelector(${J(RETRY_SEL)}); b.focus(); return document.activeElement === b; })()`);
  await pressEnter();
  const second = await js(`return L.models.retryMaterialization(${J(rec)});`);
  check('L2 Builder Mode shows the failure and Retry loading, pressed from the keyboard, queues one retry; a second is coalesced',
    focused && uiFailed.hier.includes('Loading failed') && uiFailed.status.includes('Loading failed') && second === false, J({ focused, uiFailed, second }));
  await until('the retry loads it', async () => (await status(rec))?.state === 'ready', { ms: 60000 });
  const ready = await status(rec);
  await until('the Inspector reflects ready', () => evalJson(`document.querySelector('[data-frame="inspector"] [role="status"]')?.textContent === 'Ready' && !document.querySelector(${J(RETRY_SEL)})`), { ms: 10000 }).catch(() => {});
  const uiReady = await evalJson(`({ status: document.querySelector('[data-frame="inspector"] [role="status"]')?.textContent ?? '', retry: !!document.querySelector(${J(RETRY_SEL)}) })`);
  check('L3 the retry loads it: ready, the error cleared, after one more fetch', ready?.state === 'ready' && !ready.error && attempts === 4 && uiReady.status === 'Ready' && !uiReady.retry, J({ ready, attempts, uiReady }));

  // ---- L4: two downloads with one display name; L5: far reservation & non-model host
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
  const host = await js(`const r = await L.ask('create', { id: '$h', components: { transform: { pos: L.near() }, light: { kind: 'point', color: 0xffffff, intensity: 4, range: 10 } } }); return r.ids.$h;`);
  const hostStatus = await status(host);
  await js(`(await import('/lib/scene-graph.js')).sceneSelect(${J(host)}); return true;`);
  await until('the Inspector paints the host', () => evalJson(`!document.querySelector('[data-frame="inspector"] [role="status"]')`), { ms: 5000 }).catch(() => {});
  const hostUiStatus = await evalJson(`!!document.querySelector('[data-frame="inspector"] [role="status"]')`);
  check('L5 a far object reads deferred with no Retry, and a non-model host reports null status', farHeard && farStatus?.state === 'deferred' && !farStatus.retryAvailable && farRetry === false && hostStatus === null && !hostUiStatus, J({ farHeard, farStatus, farRetry, hostStatus, hostUiStatus }));

  // ---- L6: the sweep repaints on a transition only
  const q0 = await js('L.models.residencySweep(); return L.events.length;');
  await pause('a still object across two of the realizer\'s own sweeps: the time is the row', 1200);
  const quiet = await heardOf(far, q0);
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
  gpuNote = await pageErrors(check, 'no page errors');
} catch (e) { check('probe ran', false, String(e?.stack ?? e).slice(0, 400)); }
console.log(`[loading-recovery] ${tally.passed} passed, ${tally.failed} failed${gpuNote}`);
await cleanup(tally.failed ? 1 : 0);
process.exit(tally.failed ? 1 : 0);
