// Lab: hop a real headless browser between two populated worlds 20 times in place and record
// renderer.info.memory (geometries, textures, programs/total), protoStats, DOM nodes, entities, and JS heap
// at hops 1, 5, 10, 15, 20.
//   BUN_RUNTIME_TRANSPILER_CACHE_PATH=0 bun test/labs/world-hop-memory.lab.mjs
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { launchBrowser, ownedWorld, waitJoined, drawn } from '../harness/probe-harness.mjs';
import { helloOf } from '../../shared/protocol/hello.js';

const HOPS = Number(process.env.HOPS ?? 20);
const REPORT_AT = new Set([0, 1, 5, 10, 15, 20, HOPS]);

const worldA = `hop-a-${Date.now().toString(36)}`;
const worldB = `hop-b-${Date.now().toString(36)}`;

const tokDir = mkdtempSync(join(tmpdir(), 'hop-tokens-'));
const agentToken = crypto.randomUUID();
writeFileSync(join(tokDir, 'tokens.json'), JSON.stringify({ [agentToken]: { id: 'hop-builder' } }));
const owned = await ownedWorld({
  worlds: [worldA, worldB],
  owner: 'agent:token:hop-builder',
  env: { AGENT_TOKENS_PATH: join(tokDir, 'tokens.json') },
});
const base = owned.origin;
const key = owned.key;

async function populateWorld(world, requests) {
  const ws = new WebSocket(`${base.replace('http', 'ws')}/ws`);
  const done = new Map();
  let joined;
  const ready = new Promise((res, rej) => { joined = { res, rej }; });
  ws.onerror = () => joined.rej(new Error(`ws error populating ${world}`));
  ws.onclose = (e) => joined.rej(new Error(`ws closed populating ${world}: ${e.code} ${e.reason}`));
  ws.onmessage = (ev) => {
    const m = JSON.parse(String(ev.data));
    if (m.type === 'snapshot') joined.res();
    else if (m.type === 'error') joined.rej(new Error(`join error ${world}: ${m.error}`));
    else if (m.type === 'reply') done.set(m.id, m);
  };
  ws.onopen = () => ws.send(JSON.stringify({
    type: 'join', hello: helloOf(), world, id: 'hop-builder', agent: true,
    token: key, agentToken, replica: true, avatar: 'eidoverse/assets/vrms/shino.vrm',
  }));
  await ready;
  for (const r of requests) ws.send(JSON.stringify(r));
  for (let i = 0; i < 100 && done.size < requests.length; i++) await Bun.sleep(100);
  const failed = requests.filter((r) => done.get(r.id)?.ok !== true).map((r) => `${r.id}:${JSON.stringify(done.get(r.id))}`);
  ws.onclose = null;
  ws.close();
  if (failed.length) throw new Error(`populate ${world} failed: ${failed.join(', ')}`);
}

console.log('[lab] ownedWorld ready at', base);
await populateWorld(worldA, [
  { type: 'request', id: 'sky', verb: 'set', args: { id: '@world', component: 'sky', value: { hours: 12, clouds: 'clear' } } },
  { type: 'request', id: 'terrain', verb: 'set', args: { id: '@world', component: 'terrain', value: { seed: 11, size: 80, segments: 64, amplitude: 1.5, flatRadius: 10 } } },
  { type: 'request', id: 'spawn', verb: 'set', args: { id: '@world', component: 'spawn', value: { pos: [6, 0, 6], yaw: 1.2, radius: 1.5 } } },
  { type: 'request', id: 'c1', verb: 'create', args: { model: 'eidoverse/assets/models/crate_large_blue.glb', at: { pos: [3, 0, 4], yaw: 0 }, components: { label: 'Blue Crate 1', light: { kind: 'point', color: 0x88ccff, intensity: 2, range: 8 } } } },
  { type: 'request', id: 'c2', verb: 'create', args: { model: 'eidoverse/assets/models/crate_large_red.glb', at: { pos: [-3, 0, 4], yaw: 0.7 }, components: { label: 'Red Crate 2', text: { text: 'World A Sign', color: 0xffffff } } } },
  { type: 'request', id: 'c3', verb: 'create', args: { model: 'eidoverse/assets/models/crate_large_blue.glb', at: { pos: [0, 0, 7], yaw: 1.5 } } },
]);

await populateWorld(worldB, [
  { type: 'request', id: 'sky', verb: 'set', args: { id: '@world', component: 'sky', value: { hours: 18.5, clouds: 'clear' } } },
  { type: 'request', id: 'terrain', verb: 'set', args: { id: '@world', component: 'terrain', value: { seed: 29, size: 80, segments: 64, amplitude: 2.0, flatRadius: 10 } } },
  { type: 'request', id: 'spawn', verb: 'set', args: { id: '@world', component: 'spawn', value: { pos: [-6, 0, -6], yaw: -1.2, radius: 1.5 } } },
  { type: 'request', id: 'c1', verb: 'create', args: { model: 'eidoverse/assets/models/crate_large_green.glb', at: { pos: [4, 0, -4], yaw: 0 }, components: { label: 'Green Crate 1', light: { kind: 'point', color: 0xffaa66, intensity: 2, range: 8 } } } },
  { type: 'request', id: 'c2', verb: 'create', args: { model: 'eidoverse/assets/models/crate_large_yellow.glb', at: { pos: [-4, 0, -4], yaw: 0.4 }, components: { label: 'Yellow Crate 2', text: { text: 'World B Sign', color: 0xffeeaa } } } },
  { type: 'request', id: 'c3', verb: 'create', args: { model: 'eidoverse/assets/models/crate_large_green.glb', at: { pos: [0, 0, -7], yaw: 2.1 } } },
]);

console.log('[lab] populated worlds, launching browser...');
const { browser, page, close } = await launchBrowser({
  args: ['--js-flags=--expose-gc', '--enable-precise-memory-info'],
});

try {
  const pg = await page();
  await pg.addInitScript(() => {
    try {
      const d = JSON.parse(localStorage.getItem('ew-settings') || 'null') ?? { v: 1, set: {} };
      d.set['sky.clouds'] = 'off';
      localStorage.setItem('ew-settings', JSON.stringify(d));
    } catch {}
  });
  pg.on?.('console', (m) => { if (m.type?.() === 'error') console.error('[page:err]', m.text?.()); });
  pg.on?.('pageerror', (e) => console.error('[pageerror]', e));
  console.log('[lab] navigating to', worldA);
  await pg.goto(`${base}/?world=${worldA}&name=hopper&key=${encodeURIComponent(key)}&lite=0&webgl=1`, { waitUntil: 'domcontentloaded', timeout: 60000 });
  const diagTimer = setTimeout(async () => {
    try {
      const d = await pg.evaluate(() => ({ up: globalThis.__ewEngineUp, lite: globalThis.__ewLite, why: globalThis.__ewLiteWhy, splash: document.getElementById('splash')?.innerText?.slice(0, 300) }));
      console.log('[diag @15s]', JSON.stringify(d));
    } catch (e) { console.log('[diag err]', e); }
  }, 15000);
  const reloads = await waitJoined(pg, { timeout: 60000 }).finally(() => clearTimeout(diagTimer));
  console.log('[lab] joined', worldA);

  const waitSettled = async (expectedWorld) => {
    await pg.waitForFunction(async (w) => {
      const { CONFIG } = await import('/lib/base.js');
      const { net } = await import('/lib/net.js');
      const { residencyDebug } = await import('/lib/realize/models.js');
      const { anyBuildsPending } = await import('/lib/world.js');
      const r = residencyDebug();
      return CONFIG.world === w && net.joined === true && r.loading === 0 && r.real >= 3 && !anyBuildsPending();
    }, expectedWorld, { timeout: 60000 });
    await drawn(pg, 3);
  };

  const sample = async (hop, world) => {
    return pg.evaluate(async ({ hop, world }) => {
      if (typeof globalThis.gc === 'function') { globalThis.gc(); await new Promise((r) => setTimeout(r, 50)); globalThis.gc(); }
      const { renderer, scene } = await import('/lib/core.js');
      const { protoStats } = await import('/lib/assets.js');
      const { entities } = await import('/lib/world.js');
      const { colliders } = await import('/lib/colliders.js');
      const { myState } = await import('/lib/player/controller.js');
      const mem = renderer.info?.memory ?? {};
      const progs = renderer.info?.programs?.length ?? null;
      const heapMB = performance.memory ? +(performance.memory.usedJSHeapSize / 1e6).toFixed(2) : null;
      return {
        hop,
        world,
        geometries: mem.geometries ?? null,
        textures: mem.textures ?? null,
        programs: progs,
        gpuTotalMB: mem.total != null ? +(mem.total / 1e6).toFixed(2) : null,
        protos: protoStats().protos,
        referenced: protoStats().referenced,
        entities: entities.size,
        colliders: colliders.size,
        sceneChildren: scene.children.length,
        domNodes: document.querySelectorAll('*').length,
        heapMB,
        pos: [+myState.pos.x.toFixed(1), +myState.pos.y.toFixed(1), +myState.pos.z.toFixed(1)],
        urlWorld: new URLSearchParams(location.search).get('world'),
        title: document.title,
      };
    }, { hop, world });
  };

  await waitSettled(worldA);
  const samples = [];
  samples.push(await sample(0, worldA));
  console.log(JSON.stringify(samples[0]));

  for (let i = 1; i <= HOPS; i++) {
    const target = i % 2 === 1 ? worldB : worldA;
    await pg.evaluate(async (w) => {
      try {
        const wt = await import('/lib/world-travel.js');
        if (typeof wt.travelTo === 'function') {
          const r = await wt.travelTo(w);
          if (!r?.ok) throw new Error(`travelTo(${w}) failed: ${JSON.stringify(r)}`);
          return;
        }
      } catch (e) {
        if (/travelTo/.test(String(e))) throw e;
      }
      const { CONFIG } = await import('/lib/base.js');
      const { rejoin } = await import('/lib/net.js');
      CONFIG.world = w;
      rejoin();
    }, target);
    await waitSettled(target);
    if (REPORT_AT.has(i)) {
      const s = await sample(i, target);
      samples.push(s);
      console.log(JSON.stringify(s));
    }
  }

  console.log('RELOADS:', reloads.length, reloads);
  console.log('SUMMARY:', JSON.stringify({
    hop0: samples[0],
    hop1: samples.find((s) => s.hop === 1),
    hop5: samples.find((s) => s.hop === 5),
    hop10: samples.find((s) => s.hop === 10),
    hop15: samples.find((s) => s.hop === 15),
    hop20: samples.find((s) => s.hop === 20),
  }, null, 2));
} finally {
  await close();
  await owned.close();
  rmSync(tokDir, { recursive: true, force: true });
}
