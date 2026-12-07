// shot-at-probe — `screenshot {at: <thing>}` frames a placed thing from the asker's side (fitted to its size, not from their spot).
//
//   bun test/client/shot-at-probe.mjs          (owns its scratch sequencer; one headless renderer)
//
// The gap it closes (found building the glowing tree, 2026-10-04): an agent could only screenshot
// through its own eyes / shoulder / a selfie, so checking something it built meant walking there, or reaching
// into the client. Setup: an agent at the origin faces +z; a red crate sits 6 m BEHIND it. A first-person screenshot
// must not see the crate (control); `at: crate` must put it in the middle of the frame. Before the change the
// `at` parameter is ignored, the frame is first person, and the middle is not red: watched failing.
import { launchBrowser, ownedWorld, checker } from '../harness/probe-harness.mjs';
import { helloOf } from '../../shared/protocol/hello.js';
const { check, done } = checker();
const W = `shotat-${Math.random().toString(36).slice(2, 7)}`;
const world = await ownedWorld({ worlds: [W], owner: 'agent', env: { TRUST_NAMES: '1' } });   // the agent owns W, so its create is admitted
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const AUTH = { headers: { authorization: `Bearer ${world.key}` } };   // /screenshot is behind the world's door (routes.ts mayRead)

// the join: a world founded before boot, replica: true, writes as {type: 'request'} (server.ts admitJoin; requestwire.ts)
const ws = new WebSocket(world.origin.replace('http', 'ws') + '/ws');
await new Promise((r) => (ws.onopen = r));
const replies = new Map(); let joined = null;
ws.onmessage = (m) => { const d = JSON.parse(String(m.data));
  if (d.type === 'snapshot') joined ??= 'ok'; else if (d.type === 'error') joined ??= `refused: ${d.error}`;
  else if (d.type === 'reply') replies.set(d.id, d); };
ws.onclose = (e) => { joined ??= `closed ${e.code} ${e.reason}`; };
ws.send(JSON.stringify({ type: 'join', hello: helloOf(), world: W, id: 'agent', token: world.key, replica: true }));
for (let i = 0; i < 100 && !joined; i++) await sleep(100);
if (joined !== 'ok') { console.error(`the agent's join failed: ${joined ?? 'no answer in 10 s'}`); await world.close(); process.exit(1); }
ws.send(JSON.stringify({ type: 'pose', pose: { p: [0, 0, 0], yaw: 0, speed: 0, clip: 'idle' } }));
ws.send(JSON.stringify({ type: 'request', id: 'crate', verb: 'create', args: { id: '$crate', model: 'eidoverse/assets/models/crate_large_red.glb', at: { pos: [0, 0, -6], yaw: 0 } } }));
for (let i = 0; i < 100 && !replies.has('crate'); i++) await sleep(100);
const made = replies.get('crate');
if (!made?.ok) { console.error(`the crate's create was refused: ${JSON.stringify(made?.reply ?? 'no reply in 10 s').slice(0, 300)}`); ws.close(); await world.close(); process.exit(1); }
const CRATE = made.reply.ids?.$crate;
console.log(`    crate created as ${CRATE}`);

const { browser, page } = await launchBrowser();
try {
  const pg = await page();
  await pg.goto(`${world.origin}/?renderer&name=rend&world=${W}&key=${world.key}`, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await pg.waitForFunction(() => globalThis.__ewEngineUp, null, { timeout: 90000 });
  // keep the agent alive + posed while the renderer loads the crate
  const keep = setInterval(() => ws.send(JSON.stringify({ type: 'pose', pose: { p: [0, 0, 0], yaw: 0, speed: 0, clip: 'idle' } })), 500);
  const redMiddle = async (q) => {
    let last = '';
    for (let i = 0; i < 40; i++) {
      const r = await fetch(`${world.origin}/screenshot?world=${W}&follow=agent${q}`, AUTH);
      if (r.ok) {
        const png = Buffer.from(await r.arrayBuffer());
        if (process.env.SHOT_DUMP) await Bun.write(`${process.env.SHOT_DUMP}/screenshot${q.replace(/[^a-z0-9]/gi, '_')}.png`, png);
        // decode in the page: count strongly red pixels in the middle third
        return await pg.evaluate(async (b64) => {
          const img = new Image(); img.src = 'data:image/png;base64,' + b64; await img.decode();
          const c = document.createElement('canvas'); c.width = img.width; c.height = img.height;
          const x = c.getContext('2d'); x.drawImage(img, 0, 0);
          const d = x.getImageData(img.width / 3, img.height / 3, img.width / 3, img.height / 3).data;
          let red = 0; for (let i = 0; i < d.length; i += 4) if (d[i] > 110 && d[i] > d[i + 1] * 1.8 && d[i] > d[i + 2] * 1.8) red++;
          return red / (d.length / 4);
        }, png.toString('base64'));
      }
      else last = `${r.status} ${(await r.text()).slice(0, 120)}`;
      await sleep(1500);
    }
    console.log(`    ${q}: no frame in 40 asks (last: ${last})`);
    return -1;
  };
  await sleep(8000);
  const first = await redMiddle('&view=first');
  const at = await redMiddle(`&at=${encodeURIComponent(CRATE)}`);
  await sleep(2500);   // the broker's per-renderer cooldown, or the refusal below is a 503 'busy'
  const missing = await fetch(`${world.origin}/screenshot?world=${W}&follow=agent&at=nope`, AUTH);
  clearInterval(keep);
  check('control: the first-person screenshot does not see the crate behind the agent', first >= 0 && first < 0.02, `red=${first}`);
  check('screenshot at: the crate puts the red crate in the middle third of the frame', at > 0.25, `red=${at}`);
  const said = missing.ok ? '' : await missing.text();
  check('an unknown thing is a clear refusal, not a picture of nothing', !missing.ok && /not a placed thing/.test(said), `${missing.status} ${said.slice(0, 120)}`);
} finally {
  await browser.close(); ws.close(); await world.close();
}
done();
