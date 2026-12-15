// gate: lane=browser timeout=600
// video-probe — the owned end-to-end receipt for the `video` component: a REAL projector appliance (mediamtx, rendered by deploy/projector/mkconfig.sh on free ports, with a nonce path
// so a stray appliance can't answer), a synthetic OBS feed (ffmpeg's test pattern with its frame counter, Opus audio, over
// RTSP as the publisher), a real sequencer with VIDEO_SOURCES, and TWO browser processes watching one screen.
//
//   bun test/protocol/video-probe.ts    (mediamtx and ffmpeg on PATH, else it says SKIP and exits 77, which fails the gate: #367)
//
// What must hold, in order:
//   A. a video naming an admitted source is accepted; one naming a source nobody admitted is refused at the door;
//   B. both browsers play it: each screen's own playback state reaches `playing`, and frames advance;
//   C. look says what the APPLIANCE observed (live), with its age;
//   D. no websocket frame either browser receives names the WHEP endpoint, its HTTP port or the read key;
//   E. the audio: after a gesture, the screen is heard near it; its gain follows the authored volume (halved, it halves)
//      and is silent past its radius; mute-for-me silences it for this viewer only. (The listener's world volume is the
//      world bus's, after this gain, so it isn't read here.)
//   F. the publisher stops: both screens stop saying `playing` (stalled, or reconnecting: never `playing` over a frozen
//      frame) and look says offline;
//   G. the publisher restarts: both screens come back to `playing` on their own (reconnect with backoff);
//   J. five screens at once: each browser's offers are paced to the sequencer's gap, so none is
//      refused as too soon; four play and the fifth says blocked; one taken down, the blocked one plays in its place;
//   K. the operator revokes the source and admits it again: the screens say why and offer nothing while it is
//      gone, then come back to playing on their own once the sequencer's state frame says it is back;
//   L. a spectating browser's screen says blocked, with the reason, and offers nothing more;
//   H. the screen comes down: every appliance WebRTC session this probe opened is closed, and the quads are gone;
//   I. teardown: every process this probe spawned itself (the appliance, the publisher) is gone; the browsers and the
//      sequencer are closed by their harness, whose own checks hold them.
// @ts-nocheck
import { launchBrowser, ownedWorld, checker } from '../harness/probe-harness.mjs';
import { tryUntil, until, pause } from '../gate/wait.ts';
import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import { randomBytes } from 'node:crypto';
import { killSuite, suiteMembers } from '../gate/procgroup.ts';
import { beyondGpuNoise } from '../harness/gpu-noise.ts';

// no tool, no run: a named SKIP and exit 77, which the gate counts as a failure (#367)
const missing = ['mediamtx', 'ffmpeg'].filter((t) => !Bun.which(t));
if (missing.length) { console.log(`SKIP video-probe: ${missing.join(' and ')} not on PATH (macOS: brew install mediamtx ffmpeg; Linux and Windows: as .github/workflows/protocol-gate.yml installs them)`); process.exit(77); }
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
// each page's own errors, so the GPU-noise rule (gpu-noise.ts) can ask that page whether its GPU is gone
const pageErrs = new Map<string, string[]>();
let gpuNote = '';

// ---- the appliance ----
const env = { ...process.env, PROJECTOR_PATH: PATH_, PROJECTOR_SOURCE_ID: 'solstice', PROJECTOR_RTSP_PORT: String(ports.RTSP), PROJECTOR_RTMP_PORT: String(ports.RTMP), PROJECTOR_HLS_PORT: String(ports.HLS),
  PROJECTOR_WEBRTC_PORT: String(ports.WEBRTC), PROJECTOR_WEBRTC_UDP_PORT: String(ports.WEBRTC_UDP), PROJECTOR_API_PORT: String(ports.API) };
const mk = spawnSync('sh', [join(ROOT, 'deploy/projector/mkconfig.sh'), join(SCR, 'mediamtx.yml')], { env, encoding: 'utf8' });
if (mk.status !== 0) { console.log(mk.stderr); process.exit(1); }
const PUBKEY = mk.stdout.trim();
const entryLine = mk.stderr.split('\n').find((l) => /"solstice":/.test(l))!;
const entry = JSON.parse(`{${entryLine.trim()}}`);
const READKEY = entry.solstice.pass;
check('mkconfig printed a VIDEO_SOURCES entry with a minted read key', /^[0-9a-f]{48}$/.test(READKEY) && entry.solstice.whep.endsWith(`/${PATH_}/whep`));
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

// ---- two browser processes ----
// small pages: the probe reads state, not pixels, and software GL's cost is per pixel (#367)
const VIEW = { viewport: { width: 480, height: 270 } };
const A = await launchBrowser(VIEW), B = await launchBrowser(VIEW);
const wsIn: string[] = [];
// the page's [gpu]/[renderer] console lines, the last few per browser: B's detail carries them, since a non-FAIL line
// can fall outside the gate's tail (macOS run 49452397263 lost browser 1's)
const gpuLines = new Map<string, string[]>();
// diagnostic only, read-only, never a bar: which backend and adapter this page draws with, and whether its GPU was
// lost. ew-gpu-lost is seeded with 2 entries by launchBrowser; a loss that fired appends a third (gpulost.js)
const gpuState = (pg: any) => pg.evaluate(() => { const r: any = (globalThis as any)._r, be = r?.backend; let a: any = null, gl: any = null, seen: any = null;
  try { const i = be?.device?.adapterInfo; if (i) a = { vendor: i.vendor, arch: i.architecture, desc: String(i.description ?? '').slice(0, 40), fallback: i.isFallbackAdapter }; } catch { /* older Chrome */ }
  try { const c = be?.gl; if (c) { const d = c.getExtension('WEBGL_debug_renderer_info'); gl = String(d ? c.getParameter(d.UNMASKED_RENDERER_WEBGL) : c.getParameter(c.RENDERER)).slice(0, 60); } } catch { /* none */ }
  try { seen = JSON.parse(sessionStorage.getItem('ew-gpu-lost') || 'null'); } catch { seen = 'unreadable'; }
  return { backend: be ? (be.isWebGLBackend ? 'webgl' : 'webgpu') : null, adapter: a, gl, lostFired: (globalThis as any).__gpuLost?.fired ?? null,
    gpuLostKey: Array.isArray(seen) ? `${seen.length} entr${seen.length === 1 ? 'y' : 'ies'}${seen.length === 2 ? ' (the seed only)' : seen.length > 2 ? ' (seed + a loss)' : ''}` : seen,
    hidden: document.hidden }; }).catch((e: any) => `(unreadable: ${String(e?.message ?? e).slice(0, 60)})`);
const offersSent = new Map<string, number>();
async function join_(br: any, name: string) {
  const pg = await br.page();
  pg.on('pageerror', (e: any) => pageErrs.set(name, [...(pageErrs.get(name) ?? []), String(e.message)]));
  pg.on('console', (m: any) => { const x = m.text(); if (/\[gpu\]|\[renderer\]|context lost|reloading/i.test(x)) { console.log(`   ${name} console: ${x.slice(0, 200)}`); gpuLines.set(name, [...(gpuLines.get(name) ?? []), x.slice(0, 120)].slice(-4)); } });
  pg.on('framenavigated', (f: any) => console.log(`   ${name} navigated: ${f.url().slice(0, 120)}`));   // the harness fires it for the main frame only
  // the page's websocket frames, from its own CDP session (the harness's page has no 'websocket' event, and its on()
  // accepts an unknown name silently: a counter that never fires would make K's "offers nothing" pass on nothing)
  const cdp = await pg.context().newCDPSession();
  // what this page sends: its video offers, counted (K: a waiting screen offers nothing, by any path)
  cdp.on('Network.webSocketFrameSent', (p: any) => { const d = p?.response?.payloadData; if (typeof d === 'string' && d.includes('"type":"video-offer"')) offersSent.set(name, (offersSent.get(name) ?? 0) + 1); });
  // every frame, not only those that mention video: a leak would be in any of them
  cdp.on('Network.webSocketFrameReceived', (p: any) => { const d = p?.response?.payloadData; if (typeof d === 'string') wsIn.push(d); });
  pg.on('dialog', (d: any) => d.dismiss().catch(() => {}));
  await pg.goto(`${world.origin}/?world=vprobe&key=${world.key}&name=${name}`, { waitUntil: 'domcontentloaded' });
  // Joined, not just open: sendRequest refuses until the snapshot has landed (net.joined). Polled with evaluate, which
  // awaits the import: a waitForFunction predicate that returns import(…).then(…) returns a Promise, which is truthy,
  // so it passed at once, before the page had joined; on #260's 9d60447f the snapshot lands after the first create.
  await until(`${name} joined to the world`, () => pg.evaluate(() => import('/lib/net.js').then((n: any) => n.net?.joined === true && n.net?.ws?.readyState === 1)).catch(() => false), { ms: 60000, step: 250 });
  return pg;
}
const pa = await join_(A, 'owner');
const req = (pg: any, verb: string, args: any) => pg.evaluate(({ verb, args }) => import('/lib/net.js').then((n: any) => n.sendRequest(verb, args)), { verb, args });
const st = (pg: any, id: string) => pg.evaluate((id) => import('/lib/realize/videos.js').then((v: any) => { const s = v._screens.get(id); return s ? { state: s.state, why: s.why ?? null, w: s.el?.videoWidth ?? 0, t: s.el?.currentTime ?? 0, frames: s.frames ?? 0, retries: (s.retries ?? []).map((r: any) => r.why), gain: s.audio?.gain?.gain?.value ?? null, quad: !!s.quad,
  // diagnostic only, never a bar: the page's frame-loop count and visibility. tickVideos (the stall check, the gain) runs on
  // that loop, and presented frames need the page to draw: a row whose fn doesn't move was read off a page that didn't draw
  fn: (globalThis as any).__perf?.frameNo ?? null, vis: document.visibilityState } : null; }), id);
// a state as a row's detail, short enough that two fit suite.ts's 400 characters (G's two whole states were cut, run 49458617703)
const brief = (x: any) => x && { st: x.why ? `${x.state}: ${x.why}` : x.state, frames: x.frames, t: +Number(x.t).toFixed(1), gain: x.gain === null ? null : +Number(x.gain).toFixed(4), r: x.retries?.length ?? 0, fn: x.fn, vis: x.vis };
// the screen's last state: the one that held, or at the deadline the last one read (the row reports it)
const screenUntil = async (pg: any, id: string, pred: (s: any) => boolean, ms = 30000) => { let s; return (await tryUntil(`screen ${id}`, async () => { s = await st(pg, id); return s && pred(s) ? s : null; }, { ms, step: 250 })) ?? s; };
// null when the API can't be read: an unreadable count is never zero sessions
const sessions = async () => { const r = await api('/v3/webrtcsessions/list'); return Array.isArray(r?.items) ? r.items.filter((x: any) => x.path === PATH_ && x.state !== 'closed').length : null; };

try {
  // A. the door
  // the screen rides a model: a thing with NO model loses the page's WebGL context in headless Chrome on #260 as it is
  // (reproduced at 9263268c with no video at all), which reloads the page mid-measurement
  const made = await req(pa, 'create', { id: '$screen', components: { transform: { pos: [0, 1, -4], q: [0, 0, 0, 1], scale: [1, 1, 1] }, model: 'eidoverse/assets/models/crate_large_red.glb', label: 'screen', video: { source: 'solstice', description: 'the probe stage', width: 3, radius: 15 } } });
  const SCREEN = made?.ids?.$screen;
  check('A. a video naming the admitted source is accepted', made?.ok && typeof SCREEN === 'string', JSON.stringify(made).slice(0, 300));
  const bad = await req(pa, 'create', { id: '$bad', components: { video: { source: 'nobody-admitted-this' } } });
  check('A. …and one naming a source nobody admitted is refused at the door', bad?.refused?.code === 'not-found' && /admitted here: solstice/.test(bad.refused.fix ?? ''), JSON.stringify(bad?.refused));
  const pb = await join_(B, 'viewer');

  // B. both play
  const sa = await screenUntil(pa, SCREEN, (s) => s.state === 'playing' && s.w > 0, 45000);
  const sb = await screenUntil(pb, SCREEN, (s) => s.state === 'playing' && s.w > 0, 45000);
  check('B. browser 1 plays it (its own state: playing, frames 640 wide)', sa?.state === 'playing' && sa.w === 640, JSON.stringify(sa));
  check('B. browser 2 plays it too', sb?.state === 'playing' && sb.w === 640, JSON.stringify(sb));
  for (const [n, pg] of [['1', pa], ['2', pb]] as const) {
    // the page's own render rate over the same 3 s: a presented video frame can't outrun the page that presents it
    const raf = pg.evaluate(() => new Promise((res) => { let k = 0; const t0 = performance.now(); const f = () => { k++; if (performance.now() - t0 < 3000) requestAnimationFrame(f); else res(k); }; requestAnimationFrame(f); }));
    const a = await st(pg, SCREEN); await pause('the window B counts presented frames over', 3000); const b = await st(pg, SCREEN);
    const builds = await pg.evaluate(() => import('/lib/realize/videos.js').then((v: any) => v._builds.map((x: any) => `${x.why}@${x.at}`)));
    const rafN = await raf.catch((e: any) => `(lost: ${String(e.message).slice(0, 60)})`);
    console.log(`   browser ${n}: page rAF ${rafN} in 3 s; video frames ${(b?.frames ?? 0) - (a?.frames ?? 0)}; builds ${builds.join(', ')}`);
    // frames presented (requestVideoFrameCallback) is the evidence: half the page's own rAF count, between 5 and 31 (software GL under load: #367); a stopped screen must not say playing
    // the detail also carries the rAF line and the page's GPU state (diagnostic only: the bar is unchanged)
    const gpu = await gpuState(pg);
    check(`B. browser ${n}'s frames advance over 3 s (presented frames, not a held one)`, (b?.frames ?? 0) - (a?.frames ?? 0) >= (typeof rafN === 'number' ? Math.max(5, Math.min(31, Math.floor(rafN / 2))) : 31) && b?.state === 'playing',
      // the diagnostic first and a and b trimmed to what this row reads: suite.ts cuts a detail at 400 characters
      JSON.stringify({ line: `page rAF ${rafN} in 3 s; video frames ${(b?.frames ?? 0) - (a?.frames ?? 0)}; builds ${builds.join(', ')}`, gpu,
        gpuConsole: (gpuLines.get(n === '1' ? 'owner' : 'viewer') ?? []).slice(-2).map((x) => x.slice(0, 70)),
        a: a && { state: a.state, frames: a.frames, t: a.t, why: a.why }, b: b && { state: b.state, frames: b.frames, t: b.t, why: b.why, retries: b.retries.length } }));
  }
  check('B. the appliance holds one WebRTC session per viewer', (await sessions()) === 2, String(await sessions()));

  // C. look
  // look's video line once the appliance has been polled twice (a baseline, then bytes flowing), not after a fixed sleep
  const lookLine = async () => ((await req(pa, 'look', {}))?.things ?? []).find((t: any) => t.id === SCREEN)?.says?.find((l: string) => /video/.test(l)) ?? '';
  const lineUntil = async (re: RegExp, ms: number) => { let l = ''; return (await tryUntil(`look says ${re}`, async () => { l = await lookLine(); return re.test(l) ? l : null; }, { ms, step: 500 })) ?? l; };
  const line = await lineUntil(/its source is live/, 30000);
  const look = { line };
  check('C. look says what the appliance observed: live, with its age', /^a video screen: «the probe stage»; its source is live \(as of \d+ s ago\)$/.test(line), line || JSON.stringify(look).slice(0, 300));

  // D. no endpoint, port or key reached a browser
  const all = wsIn.join('\n');
  const leaks = [`:${ports.WEBRTC}/`, `${ports.WEBRTC}/${PATH_}`, '/whep', READKEY, `127.0.0.1:${ports.API}`].filter((x) => all.includes(x));
  check('D. no websocket frame names the WHEP endpoint, its port, the API or the read key', all.length > 0 && leaks.length === 0, leaks.join(', ') || `${wsIn.length} video frames read`);

  // E. sound
  for (const pg of [pa, pb]) { await pg.mouse.click(240, 135); await pg.keyboard.press('Shift'); }
  const near = await screenUntil(pa, SCREEN, (s) => (s.gain ?? 0) > 0, 10000);
  check('E. after a gesture the screen is heard near it', (near?.gain ?? 0) > 0, JSON.stringify(brief(near)));
  await pa.evaluate((id) => import('/lib/mediaprefs.js').then((m: any) => m.toggleMineMuted(id)), SCREEN);
  const muted = await screenUntil(pa, SCREEN, (s) => s.gain === 0, 5000); const other = await st(pb, SCREEN);
  check('E. mute-for-me silences it for this viewer only', muted?.gain === 0 && (other?.gain ?? 0) > 0, JSON.stringify({ muted: brief(muted), other: brief(other) }));
  await pa.evaluate((id) => import('/lib/mediaprefs.js').then((m: any) => m.toggleMineMuted(id)), SCREEN);
  // the law beyond near and mute: the authored volume scales it, and past the radius it is silent
  const base_ = (await screenUntil(pa, SCREEN, (x) => (x.gain ?? 0) > 0, 5000))?.gain ?? 0;
  await req(pa, 'set', { id: SCREEN, component: 'video', value: { source: 'solstice', description: 'the probe stage', width: 3, radius: 15, volume: 0.4 } });
  const half = await screenUntil(pa, SCREEN, (x) => (x.gain ?? 0) > 0 && Math.abs(x.gain / base_ - 0.5) < 0.05, 5000);
  check('E. the authored volume scales the gain (0.8 to 0.4 halves it)', base_ > 0 && Math.abs((half?.gain ?? 0) / base_ - 0.5) < 0.05, JSON.stringify({ base: base_, half: brief(half) }));
  await req(pa, 'set', { id: SCREEN, component: 'transform', value: { pos: [0, 1, -60], q: [0, 0, 0, 1], scale: [1, 1, 1] } });
  const far = await screenUntil(pa, SCREEN, (x) => x.gain === 0, 5000);
  check('E. past its radius (15 m) the screen is silent', far?.gain === 0, JSON.stringify(brief(far)));
  await req(pa, 'set', { id: SCREEN, component: 'transform', value: { pos: [0, 1, -4], q: [0, 0, 0, 1], scale: [1, 1, 1] } });
  await req(pa, 'set', { id: SCREEN, component: 'video', value: { source: 'solstice', description: 'the probe stage', width: 3, radius: 15 } });

  // F. the publisher stops
  stop(ff);
  const fa = await screenUntil(pa, SCREEN, (s) => s.state !== 'playing', 15000), fb = await screenUntil(pb, SCREEN, (s) => s.state !== 'playing', 15000);
  check('F. both screens stop saying playing when frames stop (stalled, or reconnecting)', ['stalled', 'error', 'connecting', 'buffering'].includes(fa?.state) && ['stalled', 'error', 'connecting', 'buffering'].includes(fb?.state), JSON.stringify({ fa: brief(fa), fb: brief(fb) }));
  const off = await lineUntil(/its source is offline/, 30000);
  check('F. look says the source is offline', /its source is offline \(as of \d+ s ago\)/.test(off), off);

  // G. the publisher restarts
  publish();
  const ga = await screenUntil(pa, SCREEN, (s) => s.state === 'playing', 90000), gb = await screenUntil(pb, SCREEN, (s) => s.state === 'playing', 90000);
  check('G. both screens come back to playing on their own', ga?.state === 'playing' && gb?.state === 'playing', JSON.stringify({ ga: brief(ga), gb: brief(gb) }));

  // J. five screens at once: paced, capped, and a freed slot taken
  const extra: string[] = [];
  for (let i = 0; i < 4; i++) {
    const m = await req(pa, 'create', { id: `$x${i}`, components: { transform: { pos: [i * 3 - 4, 1, -8], q: [0, 0, 0, 1], scale: [1, 1, 1] }, model: 'eidoverse/assets/models/crate_large_red.glb', label: `screen ${i}`, video: { source: 'solstice', width: 2 } } });
    extra.push(m?.ids?.[`$x${i}`]);
  }
  check('J. four more screens are placed', extra.every((x) => typeof x === 'string'), JSON.stringify(extra));
  const all5 = [SCREEN, ...extra];
  const settle = async (pg: any) => { let ss: any[] = []; await tryUntil('four play and one is blocked', async () => { ss = await Promise.all(all5.map((id) => st(pg, id))); return ss.filter((x) => x?.state === 'playing').length === 4 && ss.filter((x) => x?.state === 'blocked').length === 1; }, { ms: 45000, step: 500 }); return ss; };
  for (const [n, pg] of [['1', pa], ['2', pb]] as const) {
    const ss = await settle(pg);
    const soon = ss.flatMap((x) => (x?.retries ?? []).filter((w: string) => /too soon/.test(w ?? '')));
    check(`J. browser ${n}: four of five screens play and the fifth says blocked`, ss.filter((x) => x?.state === 'playing').length === 4 && ss.filter((x) => x?.state === 'blocked').length === 1, JSON.stringify(ss.map((x) => x?.state)));
    check(`J. browser ${n}: no offer was refused as too soon (the offers were paced)`, soon.length === 0, soon.join(' | '));
  }
  // take down one that plays in browser 1; its blocked one takes the slot
  const ss1 = await Promise.all(all5.map((id) => st(pa, id)));
  const blockedId = all5[ss1.findIndex((x) => x?.state === 'blocked')];
  const playingExtra = extra.find((id, i) => ss1[i + 1]?.state === 'playing');
  await req(pa, 'delete', { id: playingExtra, component: 'video' });
  const freed = await screenUntil(pa, blockedId, (x) => x.state === 'playing', 30000);
  check('J. a freed slot goes to the blocked screen, which plays', freed?.state === 'playing', JSON.stringify({ blockedId, freed }));

  // K. the source is revoked, then admitted again
  const live = all5.filter((id) => id !== playingExtra);
  const before = await Promise.all(live.map((id) => st(pa, id)));
  writeFileSync(join(SCR, 'sources.json'), JSON.stringify({ sources: {} }, null, 2));
  const gone = await Promise.all(live.map((id) => screenUntil(pa, id, (x) => x.state === 'error' && /revoked/.test(x.why ?? ''), 20000)));
  check('K. a revoked source\'s screens say why (revoked)', gone.every((x) => x?.state === 'error' && /revoked/.test(x?.why ?? '')), JSON.stringify(gone.map((x) => `${x?.state}: ${x?.why}`)));
  const sentBefore = offersSent.get('owner') ?? 0;
  await pause('K: a revoked source offers nothing over this window', 8000);
  const waiting = await Promise.all(live.map((id) => st(pa, id))); const sentWhileGone = (offersSent.get('owner') ?? 0) - sentBefore;
  // sentBefore > 0: the counter saw this page's offers while the screens played, so its zero below is a reading, not silence
  check('K. …and offer nothing while it is gone (no video-offer leaves the page)', sentBefore > 0 && sentWhileGone === 0 && waiting.every((x) => x?.state === 'error'), JSON.stringify({ sentBefore, sentWhileGone, states: waiting.map((x) => x?.state) }));
  writeFileSync(join(SCR, 'sources.json'), JSON.stringify({ sources: entry }, null, 2));
  const back = await Promise.all(live.map((id) => screenUntil(pa, id, (x) => x.state === 'playing', 60000)));
  const kBuilds = await pa.evaluate((ids) => import('/lib/realize/videos.js').then((v: any) => v._builds.filter((b: any) => ids.includes(b.id)).slice(-12).map((b: any) => `${b.id.slice(0, 4)}:${b.why}@${b.at}`)), live);
  check('K. admitted again, they come back to playing on their own', back.every((x) => x?.state === 'playing'), JSON.stringify({ back: back.map((x, i) => `${live[i].slice(0, 4)} ${x?.state}: ${x?.why} r${x?.retries?.length}`), builds: kBuilds }));

  // L. a spectator
  const C = await launchBrowser(VIEW); let pcs: any;
  try {
    pcs = await C.page();
    await pcs.goto(`${world.origin}/?world=vprobe&key=${world.key}&name=watcher&spectate`, { waitUntil: 'domcontentloaded' });
    // joined first, with the budget join_ gives the other two: the 40 s below is for the screen's answer, not for a boot.
    // ubuntu shard 2, run 49467023322: read at 40 s from navigation, the screen said connecting with no retry yet and the
    // page had drawn 43 frames, so its offer was under 15 s old (CONNECT_WATCHDOG_MS): the boot had taken the rest
    await until('watcher joined to the world', () => pcs.evaluate(() => import('/lib/net.js').then((n: any) => n.net?.joined === true && n.net?.ws?.readyState === 1)).catch(() => false), { ms: 60000, step: 250 });
    const sp = await screenUntil(pcs, SCREEN, (x) => x.state === 'blocked', 40000);
    await pause('L: a blocked spectator offers nothing over this window', 8000); const sp2 = await st(pcs, SCREEN);
    check('L. a spectator\'s screen says blocked, with the reason', sp?.state === 'blocked' && /only someone in this world/.test(sp?.why ?? ''), JSON.stringify(sp));
    check('L. …and offers nothing more', sp2?.state === 'blocked' && (sp2?.retries?.length ?? 0) === 0, JSON.stringify(sp2));
  } finally { await C.close().catch(() => {}); }

  // the extra screens come down before H, which counts this probe's sessions to zero
  for (const id of extra) if (id !== playingExtra) await req(pa, 'delete', { id, component: 'video' });
  await tryUntil('both browsers dropped the extra screens', async () => (await Promise.all(extra.flatMap((id) => [st(pa, id), st(pb, id)]))).every((x) => x === null), { ms: 15000, step: 250 });

  // H. the screen comes down
  const down = await req(pa, 'delete', { id: SCREEN, component: 'video' });
  let left: number | null = null; await tryUntil('no appliance session left', async () => (left = await sessions()) === 0, { ms: 15000, step: 250 });
  const ha = await st(pa, SCREEN), hb = await st(pb, SCREEN);
  check('H. taking the video down closes every appliance session this probe opened', down?.ok && left === 0, `${JSON.stringify(down?.refused ?? 'ok')} sessions=${left}`);
  check('H. …and both browsers dropped the screen', ha === null && hb === null, JSON.stringify({ ha, hb }));
  // windows-latest's headless WebGPU loses the device, and three's error scopes then reject "Instance dropped in
  // popErrorScope" (run 49458617703). That text is dropped only from a page that says its GPU is gone; every other error counts
  const pages = [['owner', pa], ['viewer', pb]] as const; const real: string[] = []; const notes: string[] = [];   // notes: done()'s line, so a green run still says noise was dropped
  for (const [n, pg] of pages) { const r = await beyondGpuNoise(pageErrs.get(n) ?? [], (x) => pg.evaluate(x)); real.push(...r.real.map((e) => `${n}: ${e}`)); if (r.dropped) notes.push(`${n}: ${r.note.replace(/^ · /, "")}`); }
  check('no page errors', real.length === 0, `${real.join(' | ')}${notes.length ? ` (${notes.join('; ')})` : ''}`.slice(0, 400));
  gpuNote = notes.length ? ` · ${notes.join('; ')}` : '';
} finally {
  await A.close().catch(() => {}); await B.close().catch(() => {});
  await world.close().catch(() => {});
  for (const p of procs) stop(p);
  // on Windows a process counts with its tree: the shim gone and its ffmpeg.exe left running is a process still alive
  const isAlive = (p: any) => { if (process.platform === 'win32') return suiteMembers(p.pid).length > 0; try { process.kill(p.pid, 0); return true; } catch { return false; } };
  await tryUntil('every spawned process is gone', () => !procs.some(isAlive), { ms: 5000, step: 100 });
  const alive = procs.filter(isAlive);
  check('I. every process this probe started is gone', alive.length === 0, alive.map((p) => p.pid).join(','));
  rmSync(SCR, { recursive: true, force: true });
}
done(gpuNote);
