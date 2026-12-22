// Roaming renderers, end to end, in a real browser. A lab, an operator's check (docs/operator/REMOTE-SCREENSHOTS.md): it
// needs a GPU, so a GPU-less host fails it at the first screenshot ("GPU lost: no frame to capture"); green on 12-06 on a
// Windows GPU host. The broker and the watchdog's verdict are gated (screenshots, render-health).
//   SHOT=path.png bun test/labs/roaming-renderer.lab.ts          (owns a scratch server with both worlds founded)
//   LOBBY=<w> WORLD=<w> JOIN_KEY=<k> AGENT_TOKEN=<t> bun test/labs/roaming-renderer.lab.ts http://host:port   (a running server:
//   both worlds founded by its operator, WORLD owned by the agent the token enrols, which must be `builder-agent` (the
//   name /screenshot follows); joining never founds one. It leaves its four crates in WORLD: use a scratch world)
// A roaming renderer page waits in a lobby world; an "agent" then joins another world alone and builds there (several
// crates). Its arrival alone must send the renderer over (pre-warm); a screenshot must come only once the world is
// REALIZED (read just after the reply: as many real models as crates, nothing loading; a crate finishing between the
// capture and that read, or another model in the count, still passes); a second screenshot is fast. Then the
// watchdog's own check (deploy/render-health.ts health) runs over real devtools: the roamer is healthy, a page with no
// client is not joined.
import { chromium } from 'playwright';
import { strict as assert } from 'node:assert';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { health } from '../../deploy/render-health.ts';
import { ownedWorld } from '../harness/probe-harness.mjs';
import { playwrightArgs } from '../gate/chrome.ts';
import { helloOf } from '../../shared/protocol/hello.js';
const live = process.argv[2] ?? null;
const shot = process.env.SHOT;
const world = live ? process.env.WORLD : `roam-build-${Date.now().toString(36)}`, lobby = live ? process.env.LOBBY : `roam-lobby-${Date.now().toString(36)}`;
if (!world || !lobby) { console.error('a running server needs LOBBY and WORLD: two worlds its operator founded'); process.exit(2); }
// the wire: worlds founded before anyone joins, a replica join, and every write a {type: 'request'} (server.ts admitJoin)
// only an ENROLLED agent's arrival pre-warms (server.ts: c.tokenVerified), so the owned server gets a scratch enrolment
const tokDir = mkdtempSync(join(tmpdir(), 'roam-tokens-')), agentToken = live ? (process.env.AGENT_TOKEN ?? '') : crypto.randomUUID();
if (!live) writeFileSync(join(tokDir, 'tokens.json'), JSON.stringify({ [agentToken]: { id: 'builder-agent' } }));
const owned = await ownedWorld({ live, worlds: [lobby, world], owner: 'agent:token:builder-agent', env: { AGENT_TOKENS_PATH: join(tokDir, 'tokens.json') } });
const base = owned.origin, key = owned.key, rendererKey = owned.rendererKey || key, AUTH = { headers: { authorization: `Bearer ${key}` } };   // /screenshot is behind the door
const crates = ['blue', 'green', 'red', 'yellow'].map((c, i) => ({ type: 'request', id: `crate-${c}`, verb: 'create', args: { model: `eidoverse/assets/models/crate_large_${c}.glb`, at: { pos: [Math.cos(i * 1.57) * 4, 0, 6 + Math.sin(i * 1.57) * 4], yaw: 0 } } }));
let ws: WebSocket | null = null, keepPose: ReturnType<typeof setInterval> | undefined;
// A devtools port, so the watchdog's own check (deploy/render-health.ts health) can judge the roamer below. Chrome
// picks it (port 0) and writes it to DevToolsActivePort in its profile, so no other process can take it between the
// choosing and the binding; that is why this is a persistent context, in a profile this check owns.
const profile = mkdtempSync(join(tmpdir(), 'roam-check-'));
const exe = process.env.SFU_TEST_CHROME;   // the probes' override (probe-harness reads it too); else the installed Chrome
const browser = await chromium.launchPersistentContext(profile, { headless: true, ...(exe ? { executablePath: exe } : { channel: 'chrome' }), viewport: { width: 960, height: 540 },
  args: playwrightArgs({ extra: ['--enable-unsafe-webgpu', ...(process.platform === 'darwin' ? ['--use-angle=metal'] : [])] }) });
let dbg = 0;
try {
  for (let i = 0; i < 50 && !dbg; i++) {
    try { dbg = Number(readFileSync(join(profile, 'DevToolsActivePort'), 'utf8').split('\n')[0]) || 0; } catch { await Bun.sleep(100); }
  }
  assert.ok(dbg > 0, `Chrome wrote no DevToolsActivePort in ${profile}`);
  // The lobby must take a join before the renderer comes (a renderer is a spectator; a world nobody founded refuses it).
  // A refusal (a wrong key, an unfounded world) fails the check with the server's reason, and so does silence: this must
  // never hang with the browser above left open.
  {
    const f = new WebSocket(base.replace('http', 'ws') + '/ws');
    try {
      await new Promise<void>((res, rej) => {
        const timer = setTimeout(() => rej(new Error(`joining the lobby "${lobby}": no answer in 15 s`)), 15000);
        const settle = (err?: Error) => { clearTimeout(timer); err ? rej(err) : res(); };
        f.onerror = () => settle(new Error(`joining the lobby "${lobby}": cannot connect to ${base}`));
        f.onclose = (e) => settle(new Error(`joining the lobby "${lobby}": the server closed the socket (${e.code} ${e.reason || 'no reason'})`));
        f.onmessage = (e) => {
          const m = JSON.parse(String(e.data));
          if (m.type === 'snapshot') settle();
          else if (m.type === 'error') settle(new Error(`joining the lobby "${lobby}" was refused: ${m.error}`));
        };
        f.onopen = () => f.send(JSON.stringify({ type: 'join', hello: helloOf(), world: lobby, id: 'lobby-visitor', agent: true, token: key, replica: true, avatar: 'eidoverse/assets/vrms/shino.vrm' }));
      });
    } finally { f.onclose = null; f.close(); }
  }
  const page = await browser.newPage();
  // TRIPPED (default on; TRIPPED=0 skips): the roamer's profile carries what its watchdog's kills leave behind, a
  // boot tripwire for its lobby and a spent retry. Before index.html's rule 0 that loaded the LITE client, which still
  // joined as a renderer, was sent to the agent's world, and answered every screenshot "this client has no renderer"
  // (2026-10-24). The renderer must boot full anyway, and serve.
  const tripped = process.env.TRIPPED !== '0';
  if (tripped) await page.addInitScript((w) => {
    try { localStorage.setItem(`ew-boot-attempt:${w}`, '1'); localStorage.setItem(`ew-boot-retried:${w}`, '1'); } catch { /* storage blocked */ }
  }, lobby);
  await page.goto(`${base}/?world=${lobby}&renderer&roam&name=roam-check&key=${encodeURIComponent(rendererKey)}`);
  const boot = await page.evaluate(() => ({ lite: globalThis.__ewLite, why: globalThis.__ewLiteWhy }));
  console.log(JSON.stringify({ tripped, boot }));
  assert.equal(boot.lite, false, `the roaming renderer boots the full client: ${JSON.stringify(boot)}`);
  await page.waitForFunction(() => !!globalThis.__waterDebug, null, { timeout: 60000 });
  await Bun.sleep(3000);
  const rendererWorld = () => page.evaluate(async () => (await import('/lib/base.js')).CONFIG.world);
  // the agent: joins as an agent body, builds, stays
  ws = new WebSocket(base.replace('http', 'ws') + '/ws');
  const sock = ws;
  await new Promise<void>((res, rej) => { sock.onopen = () => res(); sock.onerror = () => rej(new Error('cannot connect')); });
  const made: Record<string, boolean> = {};
  const joined = new Promise<void>((res, rej) => { sock.onmessage = (e) => { const m = JSON.parse(String(e.data));
    if (m.type === 'snapshot') res(); else if (m.type === 'error') rej(new Error(`the agent's join was refused: ${m.error}`));
    else if (m.type === 'reply') made[m.id] = m.ok === true; }; });
  sock.send(JSON.stringify({ type: 'join', hello: helloOf(), world, id: 'builder-agent', agent: true, token: key, agentToken, replica: true, avatar: 'eidoverse/assets/vrms/shino.vrm' }));
  await joined;
  for (const v of crates) { sock.send(JSON.stringify(v)); await Bun.sleep(300); }
  for (let i = 0; i < 50 && Object.keys(made).length < crates.length; i++) await Bun.sleep(100);
  assert.ok(crates.every((v) => made[v.id]), `every crate was created: ${JSON.stringify(made)}`);
  const pose = () => sock.send(JSON.stringify({ type: 'pose', pose: { p: [0, 0, 0], yaw: 0, speed: 0, clip: 'idle' } }));
  pose(); keepPose = setInterval(pose, 200);
  // PRE-WARM: the agent's arrival alone sends the roaming renderer to its world, before any screenshot is asked
  const tw = Date.now(); while (Date.now() - tw < 20000 && (await rendererWorld()) !== world) await Bun.sleep(250);
  const prewarmMs = Date.now() - tw;
  assert.equal(await rendererWorld(), world, 'the agent arriving brought the roaming renderer (prewarm)');
  // a grace while the renderer may still be loading (the crates are all made already), or (GRACE_MS=0) none: the
  // renderer must WAIT for the world rather than send what it has so far
  await Bun.sleep(Number(process.env.GRACE_MS ?? 4000));
  const shoot = async () => { const t0 = Date.now(); const r = await fetch(`${base}/screenshot?world=${world}&follow=builder-agent&view=third`, AUTH);
    return { status: r.status, ms: Date.now() - t0, png: r.ok ? new Uint8Array(await r.arrayBuffer()) : null, err: r.ok ? '' : await r.text() }; };
  const first = await shoot();
  console.log(JSON.stringify({ first: { status: first.status, ms: first.ms, err: first.err.slice(0, 160) } }));
  assert.equal(first.status, 200, `the roamer came and served the screenshot: ${first.err}`);
  // read after the reply: at least as many real models as crates, nothing loading (a load ending mid-reply, or another
  // realized model standing in for a crate's count, would still pass)
  const where = await page.evaluate(async () => { const { CONFIG } = await import('/lib/base.js'); const m = await import('/lib/realize/models.js');
    const r = m.residencyDebug(); return { world: CONFIG.world, real: r.real, loading: r.loading, standins: r.standins }; });
  console.log(JSON.stringify({ renderer: where }));
  assert.equal(where.world, world, 'the roaming renderer is in the agent\'s world');
  assert.ok(where.real >= crates.length && where.loading === 0 && where.standins === 0, `every crate loaded at capture: ${JSON.stringify(where)}`);
  if (shot && first.png) writeFileSync(shot, first.png);
  await Bun.sleep(2200);   // the broker's per-renderer cooldown
  const second = await shoot();
  console.log(JSON.stringify({ second: { status: second.status, ms: second.ms } }));
  assert.equal(second.status, 200); assert.ok(second.ms < 3000, 'the renderer stays: the next screenshot is fast');
  // THE WATCHDOG'S CHECK, over real devtools: the roamer that just served two screenshots is judged healthy (frames
  // counted, joined, a frame captured), and a page that is not the client is judged not joined. A verdict that
  // fails a working renderer killed every roamer every two minutes for a week (docs/history/INCIDENTS.md, 2026-10-24).
  const verdict = await health(dbg);
  console.log(JSON.stringify({ watchdog: verdict }));
  assert.ok(verdict.healthy && (verdict.fps ?? 0) > 0 && /shot=\d+KB/.test(verdict.reason), `the watchdog judges the working roamer healthy: ${JSON.stringify(verdict)}`);
  const plain = await browser.newPage();
  await plain.goto(`${base}/version?probe=plain`);
  const notClient = await health(dbg, (u) => u.includes('/version?probe=plain'));
  assert.ok(!notClient.healthy && notClient.reason === 'not joined', `a page with no client is not joined: ${JSON.stringify(notClient)}`);
  // THE ROAMER RESTARTS (its watchdog does this every few hours, and on every client deploy): it comes back as a new page
  // in its lobby, with the agent's world left unserved. The sweep (server/screenshots.ts) must send it straight back
  // without a screenshot being asked, so the agent's next screenshot is served at once (2026-10-24: "failing on first try
  // is bad").
  await page.close();
  const again = await browser.newPage();
  await again.goto(`${base}/?world=${lobby}&renderer&roam&name=roam-check&key=${encodeURIComponent(rendererKey)}`);
  const againWorld = () => again.evaluate(async () => (await import('/lib/base.js')).CONFIG.world).catch(() => null);
  const tb = Date.now(); while (Date.now() - tb < 30000 && (await againWorld()) !== world) await Bun.sleep(250);
  const backMs = Date.now() - tb;
  assert.equal(await againWorld(), world, 'the restarted roamer was sent back to the agent\'s world with no screenshot asked (sweep)');
  await again.waitForFunction(async (n) => { const m = await import('/lib/realize/models.js'); const r = m.residencyDebug(); return r.real >= n && r.loading === 0 && r.standins === 0; }, crates.length, { timeout: 60000 });
  const afterRestart = await shoot();
  console.log(JSON.stringify({ afterRestart: { status: afterRestart.status, ms: afterRestart.ms, backMs } }));
  assert.equal(afterRestart.status, 200, `the first screenshot after the roamer's restart is served: ${afterRestart.err}`);
  assert.ok(afterRestart.ms < 3000, `…at once, from the roamer already there (${afterRestart.ms} ms)`);
  console.log(`PASS: an agent arriving alone brought a roaming renderer (${prewarmMs} ms); every model loaded (${where.real}) when checked after capture; screenshots ${first.ms} ms then ${second.ms} ms; the watchdog judged it healthy (${verdict.reason}) and a page with no client not joined; after a restart the roamer was swept back in ${backMs} ms and the next screenshot took ${afterRestart.ms} ms`);
} finally { clearInterval(keepPose); ws?.close(); await browser.close(); rmSync(profile, { recursive: true, force: true }); rmSync(tokDir, { recursive: true, force: true }); await owned.close(); }
