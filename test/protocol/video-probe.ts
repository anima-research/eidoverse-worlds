// gate: lane=browser timeout=180 os=linux
// video-probe — the owned end-to-end receipt for the `video` component: a REAL projector appliance (mediamtx, rendered by
// deploy/projector/mkconfig.sh on free ports, with a nonce path so a stray appliance can't answer), a synthetic OBS feed
// (ffmpeg's test pattern with its frame counter, Opus audio, over RTSP as the publisher), a real sequencer with
// VIDEO_SOURCES, and one browser watching one screen. It holds what only real media in a real browser can show; the
// client's logic is test/client/videos-test.mjs, the broker's video-check and video-join-check (#499: the layering).
//
//   bun test/protocol/video-probe.ts                 the smoke pass the gate runs (Linux only: `os=linux`)
//   LAB_FULL=1 bun test/protocol/video-probe.ts      every row: also F and G (test/labs/video-full.lab.ts runs this)
//   (mediamtx and ffmpeg on PATH, else it says SKIP and exits 77, which fails the gate: #367)
//
// What must hold, in order:
//   B. the browser plays it: the screen's own playback state reaches `playing` at 640 wide, and presented frames keep
//      arriving; the appliance holds one WebRTC session for it;
//   C. look says what the APPLIANCE observed (live), with its age;
//   E. after a gesture, a real Opus track is wired to the screen's gain and it is heard near it;
//   F. (full) the publisher stops: the screen stops saying `playing` (stalled, or reconnecting: never `playing` over a
//      frozen frame) and look says offline;
//   G. (full) the publisher restarts: the screen comes back to `playing` on its own (reconnect with backoff);
//   H. the screen comes down: every appliance WebRTC session this probe opened is closed, and the screen is gone;
//   no page errors, and I: every process this probe spawned itself (the appliance, the publisher) is gone; the browser
//      and the sequencer are closed by their harness, whose own checks hold them.
import { launchBrowser, ownedWorld, checker } from '../harness/probe-harness.mjs';
import { tryUntil, until } from '../gate/wait.ts';
import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import { randomBytes } from 'node:crypto';
import { killSuite, suiteMembers } from '../gate/proc-group.ts';
import { beyondGpuNoise } from '../harness/gpu-noise.ts';

// no tool, no run: a named SKIP and exit 77, which the gate counts as a failure (#367)
const missing = ['mediamtx', 'ffmpeg'].filter((t) => !Bun.which(t));
if (missing.length) { console.log(`SKIP video-probe: ${missing.join(' and ')} not on PATH (Linux: as .github/workflows/protocol-gate.yml installs them; macOS: brew install mediamtx ffmpeg)`); process.exit(77); }
const { check, done } = checker();
// the system Chrome, as the protocol gate's browser lane uses: Playwright's bundled headless shell renders in software, and
// there creating any thing loses the page's WebGL context (reproduced at #260's head with no video), which reloads it
// on macOS only: elsewhere the harness finds the platform's browser itself
if (process.platform === 'darwin') process.env.SFU_TEST_CHROME ??= process.env.CHROME ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const SCR = mkdtempSync(join(tmpdir(), 'videoprobe-'));
const NONCE = randomBytes(4).toString('hex');
const PATH_ = `vprobe-${NONCE}`;
// every port is held open until all six are chosen: closing one before asking for the next lets the OS hand the same
// port back twice, and two of the appliance's faces then race for it (it happened: the API never came up)
const held: any[] = [];
const free = () => new Promise<number>((res) => { const s = createServer(); held.push(s); s.listen(0, '127.0.0.1', () => res((s.address() as any).port)); });
const ports = { RTSP: await free(), RTMP: await free(), HLS: await free(), WEBRTC: await free(), WEBRTC_UDP: await free(), API: await free() };
await Promise.all(held.map((s) => new Promise((r) => s.close(r))));
const procs: any[] = [];
// whatever ends this probe (a check that throws, an unhandled rejection, ^C), what it started goes with it: a crashed run
// once left a mediamtx bound to :8892, and every later appliance on this machine failed to start
// a process with everything it started: on Windows `ffmpeg` on PATH is Chocolatey's shim (the CI install log: "ShimGen has
// successfully created a shim for ffmpeg.exe"), which runs the real ffmpeg.exe as its child and leaves it running when the
// shim alone is killed. Run 49458617703: F killed the shim, the publisher went on publishing, and the appliance still said
// live 30 s on. killSuite takes the tree on Windows (taskkill /T, and orphans by parent id); elsewhere the pid is the tool
const stop = (p: any) => { if (process.platform === 'win32') killSuite(p.pid, 'SIGKILL'); else { try { p.kill('SIGKILL'); } catch { /* gone */ } } };
const reap = () => { for (const p of procs) stop(p); };
process.on('exit', reap);
for (const sig of ['SIGINT', 'SIGTERM'] as const) process.on(sig, () => { reap(); process.exit(130); });
process.on('unhandledRejection', (e) => { console.log(`unhandled: ${String((e as any)?.message ?? e).slice(0, 200)}`); reap(); process.exit(1); });
// the page's errors, so the GPU-noise rule (gpu-noise.ts) can ask the page whether its GPU is gone
const pageErrs: string[] = [];
let gpuNote = '';

// ---- the appliance ----
const env = { ...process.env, PROJECTOR_PATH: PATH_, PROJECTOR_SOURCE_ID: 'solstice', PROJECTOR_RTSP_PORT: String(ports.RTSP), PROJECTOR_RTMP_PORT: String(ports.RTMP), PROJECTOR_HLS_PORT: String(ports.HLS),
  PROJECTOR_WEBRTC_PORT: String(ports.WEBRTC), PROJECTOR_WEBRTC_UDP_PORT: String(ports.WEBRTC_UDP), PROJECTOR_API_PORT: String(ports.API) };
const mk = spawnSync('sh', [join(ROOT, 'deploy/projector/mkconfig.sh'), join(SCR, 'mediamtx.yml')], { env, encoding: 'utf8' });
if (mk.status !== 0) { console.log(mk.stderr); process.exit(1); }
const PUBKEY = mk.stdout.trim();
const entryLine = mk.stderr.split('\n').find((l) => /"solstice":/.test(l))!;
const entry = JSON.parse(`{${entryLine.trim()}}`);
check('mkconfig printed a VIDEO_SOURCES entry with a minted read key', /^[0-9a-f]{48}$/.test(entry.solstice.pass ?? '') && entry.solstice.whep.endsWith(`/${PATH_}/whep`));
import { openSync } from 'node:fs';
const mtxLog = join(SCR, 'mediamtx.log');
const mtx = spawn('mediamtx', ['mediamtx.yml'], { cwd: SCR, stdio: ['ignore', openSync(mtxLog, 'a'), openSync(mtxLog, 'a')] }); procs.push(mtx);
const api = (p: string) => fetch(`http://127.0.0.1:${ports.API}${p}`).then((r) => (r.ok ? r.json() : { status: r.status })).catch(() => null);
await tryUntil('the appliance API answers', () => api('/v3/paths/list'), { ms: 10000, step: 200 });
const apiUp = !!(await api('/v3/paths/list'));
check('the appliance\'s API answers on loopback', apiUp, apiUp ? '' : readFileSync(mtxLog, 'utf8').split('\n').filter((l) => /ERR|WAR|listener|bind/i.test(l)).slice(-6).join(' | '));

let ff: any = null;
const publish = () => { ff = spawn('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-re', '-f', 'lavfi', '-i', 'testsrc=size=640x360:rate=30', '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000',
  '-c:v', 'libx264', '-preset', 'ultrafast', '-tune', 'zerolatency', '-pix_fmt', 'yuv420p', '-g', '30', '-bf', '0', '-profile:v', 'baseline', '-c:a', 'libopus', '-ar', '48000', '-ac', '2',
  '-f', 'rtsp', '-rtsp_transport', 'tcp', `rtsp://publisher:${PUBKEY}@127.0.0.1:${ports.RTSP}/${PATH_}`], { stdio: 'ignore' });
  procs.push(ff); };
const ready = async () => (await api(`/v3/paths/get/${PATH_}`))?.ready === true;
publish();
await tryUntil('the appliance says the feed is ready', ready, { ms: 15000, step: 250 });
check('the synthetic OBS feed is publishing (the appliance says ready)', await ready());

// ---- the sequencer ----
writeFileSync(join(SCR, 'sources.json'), JSON.stringify({ sources: entry }, null, 2));
const world = await ownedWorld({ worlds: ['vprobe'], owner: 'owner', env: { VIDEO_SOURCES: join(SCR, 'sources.json'), TRUST_NAMES: '1', VERB_RATE: '1000',
  EIDOVERSE_DIR: process.env.EIDOVERSE_DIR ?? join(ROOT, '..', 'eidoverse-video') } });

// ---- one browser ----
const FULL = process.env.LAB_FULL === '1';   // test/labs/video-full.lab.ts: every row; the gate: the smoke pass
// a small page: the probe reads state, not pixels, and software GL's cost is per pixel (#367)
const A = await launchBrowser({ viewport: { width: 480, height: 270 } });
const pg = await A.page();
pg.on('pageerror', (e: any) => pageErrs.push(String(e.message)));
pg.on('console', (m: any) => { const x = m.text(); if (/\[gpu\]|\[renderer\]|context lost|reloading/i.test(x)) console.log(`   console: ${x.slice(0, 200)}`); });
pg.on('framenavigated', (f: any) => console.log(`   navigated: ${f.url().slice(0, 120)}`));   // the harness fires it for the main frame only
pg.on('dialog', (d: any) => d.dismiss().catch(() => {}));
await pg.goto(`${world.origin}/?world=vprobe&key=${world.key}&name=owner`, { waitUntil: 'domcontentloaded' });
// Joined, not just open: sendRequest refuses until the snapshot has landed (net.joined). Polled with evaluate, which awaits
// the import: a waitForFunction predicate that returns import(…).then(…) returns a Promise, which is truthy.
await until('the page joined the world', () => pg.evaluate(() => import('/lib/net.js').then((n: any) => n.net?.joined === true && n.net?.ws?.readyState === 1)).catch(() => false), { ms: 60000, step: 250 });
const req = (verb: string, args: any) => pg.evaluate(({ verb, args }) => import('/lib/net.js').then((n: any) => n.sendRequest(verb, args)), { verb, args });
// the screen's own state; fn and vis (the page's frame-loop count and visibility) are diagnostic only, never a bar: the
// stall check and the gain run on that loop, and a frame counts only once the page presents it
const st = (id: string) => pg.evaluate((id) => import('/lib/realize/videos.js').then((v: any) => { const s = v._screens.get(id); return s ? { state: s.state, why: s.why ?? null, w: s.el?.videoWidth ?? 0,
  frames: s.frames ?? 0, retries: (s.retries ?? []).length, gain: s.audio?.gain?.gain?.value ?? null, quad: !!s.quad, fn: (globalThis as any).__perf?.frameNo ?? null, vis: document.visibilityState } : null; }), id);
// the screen's last state: the one that held, or at the deadline the last one read (the row reports it)
const screenUntil = async (id: string, pred: (s: any) => boolean, ms = 30000) => { let s; return (await tryUntil(`screen ${id}`, async () => { s = await st(id); return s && pred(s) ? s : null; }, { ms, step: 250 })) ?? s; };
// null when the API can't be read: an unreadable count is never zero sessions
const sessions = async () => { const r = await api('/v3/webrtcsessions/list'); return Array.isArray(r?.items) ? r.items.filter((x: any) => x.path === PATH_ && x.state !== 'closed').length : null; };
const lookLine = async (id: string) => ((await req('look', {}))?.things ?? []).find((t: any) => t.id === id)?.says?.find((l: string) => /video/.test(l)) ?? '';
const lineUntil = async (id: string, re: RegExp, ms: number) => { let l = ''; return (await tryUntil(`look says ${re}`, async () => { l = await lookLine(id); return re.test(l) ? l : null; }, { ms, step: 500 })) ?? l; };

try {
  // the screen rides a model: a thing with NO model loses the page's WebGL context in headless Chrome on #260 as it is
  // (reproduced at 9263268c with no video at all), which reloads the page mid-measurement
  const made = await req('create', { id: '$screen', components: { transform: { pos: [0, 1, -4], q: [0, 0, 0, 1], scale: [1, 1, 1] }, model: 'eidoverse/assets/models/crate_large_red.glb', label: 'screen', video: { source: 'solstice', description: 'the probe stage', width: 3, radius: 15 } } });
  const SCREEN = made?.ids?.$screen;

  // B. it plays, and presented frames keep arriving (a count that grows, not a rate: a rate measures the runner's GPU)
  const sa = await screenUntil(SCREEN, (s) => s.state === 'playing' && s.w > 0, 45000);
  const sb = sa?.state === 'playing' ? await screenUntil(SCREEN, (s) => s.state === 'playing' && s.frames >= sa.frames + 3, 20000) : sa;
  check('B. the browser plays it: its own state is playing, frames 640 wide, and presented frames keep arriving (3 more after the first)',
    typeof SCREEN === 'string' && sa?.state === 'playing' && sa.w === 640 && sb?.state === 'playing' && sb.frames >= sa.frames + 3,
    typeof SCREEN === 'string' ? JSON.stringify({ first: sa, then: sb }) : `the screen wasn't created: ${JSON.stringify(made).slice(0, 300)}`);
  const n = await sessions();
  check('B. the appliance holds one WebRTC session for it', n === 1, String(n));

  // C. look, once the appliance has been polled twice (a baseline, then bytes flowing), not after a fixed sleep
  const line = await lineUntil(SCREEN, /its source is live/, 30000);
  check('C. look says what the appliance observed: live, with its age', /^a video screen: «the probe stage»; its source is live \(as of \d+ s ago\)$/.test(line), line);

  // E. sound: a gesture, and the real audio track is wired to a gain the tick sets (it reads the number our code set, not sound)
  await pg.mouse.click(240, 135); await pg.keyboard.press('Shift');
  const near = await screenUntil(SCREEN, (s) => (s.gain ?? 0) > 0, 10000);
  check('E. after a gesture the screen is heard near it (a real Opus track wired to its gain)', (near?.gain ?? 0) > 0, JSON.stringify(near));

  if (FULL) {
    // F. the publisher stops
    stop(ff);
    const f = await screenUntil(SCREEN, (s) => s.state !== 'playing', 15000);
    check('F. the screen stops saying playing when frames stop (stalled, or reconnecting)', ['stalled', 'error', 'connecting', 'buffering'].includes(f?.state), JSON.stringify(f));
    const off = await lineUntil(SCREEN, /its source is offline/, 30000);
    check('F. look says the source is offline', /its source is offline \(as of \d+ s ago\)/.test(off), off);
    // G. the publisher restarts
    publish();
    const g = await screenUntil(SCREEN, (s) => s.state === 'playing', 90000);
    check('G. the screen comes back to playing on its own', g?.state === 'playing', JSON.stringify(g));
  }

  // H. the screen comes down
  const down = await req('delete', { id: SCREEN, component: 'video' });
  let left: number | null = null; await tryUntil('no appliance session left', async () => (left = await sessions()) === 0, { ms: 15000, step: 250 });
  let h: any = 'unread'; await tryUntil('the page dropped the screen', async () => (h = await st(SCREEN)) === null, { ms: 5000, step: 250 });
  check('H. taking the video down closes every appliance session this probe opened, and the screen is gone from the page', down?.ok && left === 0 && h === null, `${JSON.stringify(down?.refused ?? 'ok')} sessions=${left} screen=${JSON.stringify(h)}`);
  // headless WebGPU loses its device (windows-latest; Linux too), and three's error scopes then reject "Instance dropped in
  // popErrorScope". That text is dropped only once the page says its GPU is gone; every other error counts (gpu-noise.ts)
  const r = await beyondGpuNoise(pageErrs, (x) => pg.evaluate(x)); gpuNote = r.note;
  check('no page errors', r.real.length === 0, r.real.join(' | ').slice(0, 400));
} finally {
  await A.close().catch(() => {});
  await world.close().catch(() => {});
  for (const p of procs) stop(p);
  // on Windows a process counts with its tree: the shim gone and its ffmpeg.exe left running is a process still alive
  const isAlive = (p: any) => { if (process.platform === 'win32') return suiteMembers(p.pid).length > 0; try { process.kill(p.pid, 0); return true; } catch { return false; } };
  await tryUntil('every spawned process is gone', () => !procs.some(isAlive), { ms: 5000, step: 100 });
  const alive = procs.filter(isAlive);
  check('I. every process this probe started is gone', alive.length === 0, alive.map((p) => p.pid).join(','));
  rmSync(SCR, { recursive: true, force: true });
}
done(`${FULL ? ' · full pass (LAB_FULL=1)' : ''}${gpuNote}`);
