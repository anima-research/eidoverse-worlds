// heightmap readiness in a real browser: the page never builds noise in a heightmap's place. With the
// grid's fetch failing, the ground already standing stays (here: none — the stage floor) and the page
// says it is pending; once the fetch succeeds, the authored grid is the ground, built once. A newer
// terrain supersedes a waiting one, which never builds once the fetch works (a late grid isn't forced).
//   bun test/client/heightmap-readiness-browser-test.ts [--headed]
// The agent half: test/mcpl/heightmap-readiness-test.ts.
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { encodeGrid } from '../../shared/terrainshape.js';
import { terrainParams, makeHeightField } from '../../shared/terrainmath.js';
import { scratchBench, mkCheck } from '../harness/harness.ts';
import { until as waitOn, pause } from '../gate/wait.ts';
import { helloOf } from '../../shared/protocol/hello.js';

const OPT = mkdtempSync(join(tmpdir(), 'hm-ready-opt-'));
const REF_A = 'store/heightmaps/00000000000000b1.json', REF_B = 'store/heightmaps/00000000000000b2.json';
mkdirSync(join(OPT, 'store', 'heightmaps'), { recursive: true });
const white = JSON.stringify(encodeGrid({ w: 2, h: 2, data: new Uint16Array([65535, 65535, 65535, 65535]) }));
for (const r of [REF_A, REF_B]) writeFileSync(join(OPT, r), white);
const HM_A = { seed: 7, size: 80, segments: 64, heightmap: { grid: REF_A, min: 0, max: 12 } };
const HM_B = { seed: 7, size: 80, segments: 64, heightmap: { grid: REF_B, min: 0, max: 30 } };
const PLAIN = { seed: 9, size: 80, segments: 64, amplitude: 5, flatRadius: 4 };
const plainAt = makeHeightField(terrainParams(PLAIN));
const P = [17, -11];   // the probe point

// joining never founds a world: the bench founds it, owned by the driver's typed name (TRUST_NAMES), who sets its terrain
const WORLD = `hmready-${crypto.randomUUID().slice(0, 8)}`;
const { PORT, BASE, cws, cdp, evalJson, cleanup, die } = await scratchBench('hm-ready', {
  headed: process.argv.includes('--headed'), portFrom: 9440, worlds: [WORLD], owner: 'hmdriver',
  serverEnv: { OPT_DIR: OPT, SKIP_OPT_SWEEP: '1', TRUST_NAMES: '1' },
});
const { check, tally } = mkCheck();
// a wait that never comes ends the run, named (die tears the bench down)
const need = (f: () => any, label: string, ms = 90_000) => waitOn(label, f, { ms, step: 150 }).catch((e) => die(1, `timed out: ${(e as Error).message}`));
// the network fault: every grid request fails while `failing`, and is counted
let failing = true, failed = 0, served = 0;
cws.addEventListener('message', (ev) => {
  const m = JSON.parse(String(ev.data));
  if (m.method !== 'Fetch.requestPaused') return;
  if (failing) { failed++; void cdp.send('Fetch.failRequest', { requestId: m.params.requestId, errorReason: 'ConnectionFailed' }); }
  else { served++; void cdp.send('Fetch.continueRequest', { requestId: m.params.requestId }); }
});
await cdp.send('Fetch.enable', { patterns: [{ urlPattern: '*store/heightmaps/*' }] });

const msgs: any[] = [];
const dws = new WebSocket(`ws://127.0.0.1:${PORT}/ws`);
dws.onmessage = (ev) => msgs.push(JSON.parse(String(ev.data)));
await new Promise((r, j) => { dws.onopen = r as any; dws.onerror = j as any; });
dws.send(JSON.stringify({ type: 'join', hello: helloOf(), world: WORLD, id: 'hmdriver', token: '', replica: true }));
await need(() => msgs.some((m) => m.type === 'snapshot'), 'driver join');
// the ground is @world's terrain component: one door request (`set`), answered by its reply
let reqN = 0;
async function terrain(args: unknown) {
  const id = `hm-${++reqN}`;
  dws.send(JSON.stringify({ type: 'request', id, verb: 'set', args: { id: '@world', component: 'terrain', value: args } }));
  await need(() => msgs.some((m) => m.type === 'reply' && m.id === id), 'terrain reply', 10_000);
  const r = msgs.find((m) => m.type === 'reply' && m.id === id);
  if (!r.ok) await die(1, `terrain refused: ${JSON.stringify(r.reply?.refused ?? r)}`);
}
const state = () => evalJson(`(async () => {
  const t = await import('/lib/terrain.js');
  const mesh = t.getTerrainMesh();
  globalThis.__meshIds ??= new WeakMap(); globalThis.__meshN ??= 0;
  if (mesh && !__meshIds.has(mesh)) __meshIds.set(mesh, ++__meshN);
  return { has: t.hasTerrain(), pending: EW.terrainPending, y: t.heightAt(${P[0]}, ${P[1]}), mesh: mesh ? __meshIds.get(mesh) : 0 };
})()`);

try {
  await terrain(HM_A);
  await cdp.send('Page.navigate', { url: `${BASE}/?name=hmviewer&world=${WORLD}` });
  await need(() => evalJson(`!!globalThis.EW && EW.terrainArgs !== null`).catch(() => false), 'page has the terrain bag');
  await need(() => failed >= 2, 'the grid fetch failing (twice: first try and one retry)');
  let s = await state();
  check('a heightmap whose grid failed is not built: no noise ground', !s.has && s.y === 0, JSON.stringify(s));
  check('...and the page says the terrain is pending', s.pending === true, JSON.stringify(s));
  failing = false;
  await need(async () => (await state()).has, 'the terrain built once the grid came');
  s = await state();
  check(`the ground is the authored grid's (${s.y.toFixed(2)} m), not noise`, Math.abs(s.y - 12) < 1e-6 && !s.pending, JSON.stringify(s));
  const first = s.mesh;
  // the client's grid backoff starts at 1 s (shared/terrainshape.js FETCH_RETRY_MS): a second build would come within it
  await pause('no second build within two and a half backoffs is the test', 2500);
  check('...built exactly once', (await state()).mesh === first && first === 1, JSON.stringify(await state()));

  // a waiting heightmap overtaken by a newer terrain
  failing = true; const before = failed;
  await terrain(HM_B);
  await need(() => failed >= before + 2, 'the second grid failing (twice: so its retry is running when the plain terrain comes)');
  s = await state();
  check('the next heightmap, its grid failing, leaves the standing ground in place', Math.abs(s.y - 12) < 1e-6 && s.pending === true, JSON.stringify(s));
  await terrain(PLAIN);
  await need(async () => Math.abs((await state()).y - plainAt(P[0], P[1])) < 1e-4, 'the newer plain terrain');
  failing = false;
  // its retry is due when the grid's backoff ends (terrainshape.js gridRetryIn, 1 s doubling, world.js's floor 250 ms):
  // the window is that backoff and 1.5 s more, so a retry that would build has had its turn
  const due = await evalJson(`import('/shared/terrainshape.js').then((t) => t.gridRetryIn('${REF_B}'))`);
  await pause("the superseded heightmap's retry coming due, with no build, is the test", due + 1500);
  // the control: the grid really is there now (the page fetches it, through the fault, and holds it)
  const servedBefore = served, got = await evalJson(`import('/shared/terrainshape.js').then(async (t) => !!(await t.requestGrid('${REF_B}')))`);
  s = await state();
  check('the superseded heightmap never builds, though its grid is now there', got && served > servedBefore && Math.abs(s.y - plainAt(P[0], P[1])) < 1e-4 && !s.pending,
    JSON.stringify({ ...s, due, got, served: [servedBefore, served] }));
} catch (e) {
  process.exitCode = 1; throw e;
} finally {
  dws.close();
  await cleanup(tally.failed || process.exitCode ? 1 : 0);
}
console.log(`${tally.passed} passed, ${tally.failed} failed`);
process.exit(tally.failed ? 1 : 0);
