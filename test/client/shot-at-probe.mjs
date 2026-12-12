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
import { tryUntil } from '../gate/wait.ts';
import { askGpuGone } from '../harness/gpu-noise.ts';
const { check, lost, done } = checker();
const W = `shotat-${Math.random().toString(36).slice(2, 7)}`;
const world = await ownedWorld({ worlds: [W], owner: 'agent', env: { TRUST_NAMES: '1' } });   // the agent owns W, so its create is admitted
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
await tryUntil('the agent\'s join is answered', () => joined, { ms: 10000 });
if (joined !== 'ok') { console.error(`the agent's join failed: ${joined ?? 'no answer in 10 s'}`); await world.close(); process.exit(1); }
ws.send(JSON.stringify({ type: 'pose', pose: { p: [0, 0, 0], yaw: 0, speed: 0, clip: 'idle' } }));
ws.send(JSON.stringify({ type: 'request', id: 'crate', verb: 'create', args: { id: '$crate', model: 'eidoverse/assets/models/crate_large_red.glb', at: { pos: [0, 0, -6], yaw: 0 } } }));
await tryUntil('the crate\'s create is answered', () => replies.has('crate'), { ms: 10000 });
const made = replies.get('crate');
if (!made?.ok) { console.error(`the crate's create was refused: ${JSON.stringify(made?.reply ?? 'no reply in 10 s').slice(0, 300)}`); ws.close(); await world.close(); process.exit(1); }
const CRATE = made.reply.ids?.$crate;
console.log(`    crate created as ${CRATE}`);

// Windows: windows-latest gives a page no WebGL 2, so the renderer boots on WebGPU there (#447 moves this into launchBrowser)
const { browser, page } = await launchBrowser({ args: process.platform === 'win32' ? ['--enable-unsafe-webgpu'] : [] });
try {
  const pg = await page();
  await pg.goto(`${world.origin}/?renderer&name=rend&world=${W}&key=${world.key}`, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await pg.waitForFunction(() => globalThis.__ewEngineUp, null, { timeout: 90000 });
  // keep the agent alive + posed while the renderer loads the crate
  const keep = setInterval(() => ws.send(JSON.stringify({ type: 'pose', pose: { p: [0, 0, 0], yaw: 0, speed: 0, clip: 'idle' } })), 500);
  // the share of strongly red pixels in the middle third of one /screenshot frame, or a reason there was no frame
  const redOf = async (q) => {
    const r = await fetch(`${world.origin}/screenshot?world=${W}&follow=agent${q}`, AUTH);
    if (!r.ok) return { why: `${r.status} ${(await r.text()).slice(0, 120)}` };
    const png = Buffer.from(await r.arrayBuffer());
    if (process.env.SHOT_DUMP) await Bun.write(`${process.env.SHOT_DUMP}/screenshot${q.replace(/[^a-z0-9]/gi, '_')}.png`, png);
    // decode in the page: count strongly red pixels in the middle third
    return { red: await pg.evaluate(async (b64) => {
      const img = new Image(); img.src = 'data:image/png;base64,' + b64; await img.decode();
      const c = document.createElement('canvas'); c.width = img.width; c.height = img.height;
      const x = c.getContext('2d'); x.drawImage(img, 0, 0);
      const d = x.getImageData(img.width / 3, img.height / 3, img.width / 3, img.height / 3).data;
      let red = 0; for (let i = 0; i < d.length; i += 4) if (d[i] > 110 && d[i] > d[i + 1] * 1.8 && d[i] > d[i + 2] * 1.8) red++;
      return red / (d.length / 4);
    }, png.toString('base64')) };
  };
  // `at` first, asked until the renderer has the crate in frame: that is also the proof the crate is loaded, so the
  // first-person control after it can't pass on a crate that simply isn't there yet
  let last = null;
  const at = (await tryUntil('screenshot {at: crate} shows the red crate', async () => { last = await redOf(`&at=${encodeURIComponent(CRATE)}`); return last.red > 0.25 ? last.red : null; }, { ms: 60000, step: 1500 })) ?? last?.red ?? -1;
  const atWhy = at < 0 ? ` (no frame: ${last?.why})` : '';
  if (at < 0) console.log(`    at: no frame (last: ${last?.why})`);
  const firstGot = await tryUntil('a first-person frame', async () => { last = await redOf('&view=first'); return 'red' in last ? last : null; }, { ms: 20000, step: 1500 });
  const first = firstGot?.red ?? -1;
  // the broker's per-renderer cooldown answers 429 'renderers busy' for a moment (server/screenshots.ts): the refusal is
  // asked until it is not that. The renderer's own refusal comes back as a 503 carrying its words.
  const missing = await tryUntil('the broker answers an unknown thing (not busy)', async () => { const r = await fetch(`${world.origin}/screenshot?world=${W}&follow=agent&at=nope`, AUTH); return r.status === 429 ? null : r; }, { ms: 15000, step: 500 });
  clearInterval(keep);
  // the renderer page draws every /screenshot frame: on windows-latest its headless WebGPU device can go, and then no frame
  // comes back (capture.js refuses: 'GPU lost'). A red row here is n/a only when NO frame came back (-1) and the renderer
  // page says its device is gone; a frame that came back without the crate is red as ever.
  const gone = () => askGpuGone((x) => pg.evaluate(x));
  await lost('screenshot at: the crate puts the red crate in the middle third of the frame', at > 0.25, `red=${at}${atWhy}`, async () => at < 0 && await gone());
  await lost('control: the first-person screenshot, of the same loaded crate, does not see it behind the agent', at > 0.25 && first >= 0 && first < 0.02, `red=${first}`, async () => (at < 0 || first < 0) && await gone());
  const said = !missing || missing.ok ? '' : await missing.text();
  check('an unknown thing is a clear refusal, not a picture of nothing', !!missing && !missing.ok && /not a placed thing/.test(said), `${missing?.status} ${said.slice(0, 120)}`);
} finally {
  await browser.close(); ws.close(); await world.close();
}
done();
