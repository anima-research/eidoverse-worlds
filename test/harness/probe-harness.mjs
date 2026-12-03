// probe-harness: the owned foundations every browser probe shares (#131).
// 1. Browser: SFU_TEST_CHROME (main's probe override), else chrome.ts findChrome (CHROME, else playwright's managed build, else the OS's), driven over raw CDP by
//    cdp-pw.mjs: the gate never runs playwright (chrome.ts cdpPage says why). Never a hardcoded Linux path.
// 2. `ownedWorld()` (owned-world.mjs, re-exported here) spawns a child bound to a per-run nonce in scratch state and REFUSES to proceed unless the responder
//    proves it is ours (as boot-check), never an ambient fixed port. A LIVE deployment is explicit: pass its origin,
//    identity checks skipped.
// 3. Every probe's page() from launchBrowser reads two env knobs (not only boot-check's): BOOT_CHECK_VIEWPORT=390x844 (any
//    WxH; default 1280x720) and BOOT_CHECK_TOUCH=1 (touch emulation, so body gets class 'touch').
import { launchCdp } from './cdp-pw.mjs';
import { suite } from '../gate/suite.ts';
import { until, tryUntil, pause } from '../gate/wait.ts';
import { readFileSync, existsSync } from 'node:fs';
import { join, extname } from 'node:path';
import { fileURLToPath } from 'node:url';

// vrMicChoice: the pre-VR mic step (client/lib/xr/vrmic.js) would stop every visor-clicking probe, so pages from the
// returned page() start as a browser that answered "not now" (browser.newContext() pages don't); test/client/vrmic-probe.mjs
// passes null to drive it
/** One Chromium (SFU_TEST_CHROME, else chrome.ts findChrome). `mic: true` adds the fake-media flags (and mic permission). */
export async function launchBrowser({ mic = false, vrMicChoice = 'later', args: extra = [] } = {}) {
  // no GPU watchdog: a software-rendered sky bake is a 4–7 s frame here, and the watchdog's kill loses every page's
  // WebGL context (gpulost.js then reloads the page mid-probe, 11-03)
  const args = ['--disable-gpu-watchdog', ...(mic ? ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream',
    '--autoplay-policy=no-user-gesture-required'] : []), ...extra];
  const b = await launchCdp({ args, ...(process.env.SFU_TEST_CHROME ? { exe: process.env.SFU_TEST_CHROME } : {}) });
  // BOOT_CHECK_VIEWPORT=390x844 drives a probe at any viewport (default 1280x720, the authoring viewport)
  const vp = (process.env.BOOT_CHECK_VIEWPORT || '').match(/^(\d+)x(\d+)$/);
  const viewport = vp ? { width: +vp[1], height: +vp[2] } : null;
  // touch is a precondition: the dock leaves the left edge only when body has class 'touch'. BOOT_CHECK_TOUCH=1 turns it on.
  const page = () => b.page({ viewport, touch: process.env.BOOT_CHECK_TOUCH === '1', permissions: mic ? ['microphone'] : [],
    initScripts: [
      // a lost context stays lost: headless software GL loses the page's WebGL context minutes in; seeded at gpulost.js's own stop rule, it stays
      [() => { try { if (!sessionStorage.getItem('ew-gpu-lost')) sessionStorage.setItem('ew-gpu-lost', JSON.stringify([Date.now() - 1000, Date.now() - 500])); } catch { /* opaque origin */ } }],
      ...(vrMicChoice ? [[(v) => { try { if (!localStorage.getItem('ew-vr-mic-choice')) localStorage.setItem('ew-vr-mic-choice', v); } catch { /* opaque origin */ } }, vrMicChoice]] : [])] });
  return { browser: b, page, close: () => b.close() };
}

export { ownedWorld, proveOwned } from './owned-world.mjs';

/** Uniform pass/fail counting with a nonzero exit: a probe that can't fail is a console.log, not a receipt. */
export function checker() {
  const S = suite('probe');
  return { check: (name, ok, extra = '') => S.check(name, ok, extra), done: () => S.done() };
}

/** Resolves once the page is in the world: the client's own `net.joined` (set on the snapshot, client/lib/net.js
 *  onSnapshot). The mic badge is no proxy for it — `#micbtn` mounts hidden until pinned (mictoggle.js
 *  applyPairVisibility), so a visibility wait on it never returns. Resolves to the list of reloads the page makes
 *  from here on (URL + seconds since join): a reload (gpulost.js after a lost headless context) starts the page's
 *  state over, so a row read after one is not about the product — a probe checks the list is empty. */
export async function waitJoined(pg, { timeout = 90000 } = {}) {
  const t0 = Date.now();
  // the engine flag first: an import('/lib/net.js') issued while main.js's graph is still loading hangs the poll's first call for good
  await pg.waitForFunction(() => globalThis.__ewEngineUp === true, null, { timeout });
  await pg.waitForFunction(() => import('/lib/net.js').then((n) => n.net.joined === true), null, { timeout: Math.max(1000, timeout - (Date.now() - t0)) });
  const reloads = [], joinedAt = Date.now();
  pg.on('framenavigated', (f) => { if (!pg.mainFrame || f === pg.mainFrame()) reloads.push(`${f.url().slice(0, 80)} at +${((Date.now() - joinedAt) / 1000).toFixed(0)}s`); });   // cdp-pw has no mainFrame(): it emits top-level navigations only
  return reloads;
}

// IWER under the real client: its device loop pinned to a native rAF, refused unless the pattern matched exactly once
// (an IWER bump that moves the line must turn every IWER probe red)
export const IWER_LOOP = 'globalThis.requestAnimationFrame(this[P_SESSION].onDeviceFrame)';
export function iwerSource(raw = readFileSync(new URL('../../node_modules/iwer/build/iwer.js', import.meta.url), 'utf8')) {
  const n = raw.split(IWER_LOOP).length - 1;
  if (n !== 1) throw new Error(`iwer build changed: expected exactly one '${IWER_LOOP}', found ${n} (the native-rAF pin would silently not apply)`);
  return 'globalThis.__iwerNativeRAF = globalThis.requestAnimationFrame.bind(globalThis);\n' +
    raw.replace(IWER_LOOP, 'globalThis.__iwerNativeRAF(this[P_SESSION].onDeviceFrame)');
}

/** Before any client code: an emulated Quest 3 installed with forceInstall (headless Chromium ships a navigator.xr stub
 *  IWER otherwise won't replace), kept as window.__iwerDevice and hidden from the product (no window.IWER: a real
 *  headset's branch). `cloud`: the ew-cloud-quality the page boots with (null leaves it alone). */
export async function iwerInit(pg, { cloud = null } = {}) {
  if (cloud != null) await pg.addInitScript((q) => { try { localStorage.setItem('ew-cloud-quality', q); } catch {} }, cloud);
  await pg.addInitScript(iwerSource());
  await pg.addInitScript(() => {
    const { XRDevice, metaQuest3 } = window.IWER ?? {};
    if (!XRDevice) return;   // window.__iwerDevice stays unset: probes gate on it
    const d = new XRDevice(metaQuest3); d.installRuntime({ forceInstall: true });
    window.__iwerDevice = d;
    try { delete window.IWER; } catch { window.IWER = undefined; }
  });
}

/** Wait until the page has run `n` more animation-frame callbacks: a wait on the document's frames, not on the clock. They
 *  are rAF's, not the app's renderer's: a render loop that stopped while the document still animates passes.
 *  A loop that stops (a hidden page, a lost device) rejects instead of hanging the probe: after 3 s a frame, at least
 *  two minutes (a software-rendered boot measured 120 frames in 142 s). */
export const drawn = (pg, n) => pg.evaluate((k) => new Promise((res, rej) => {
  const ms = Math.max(120_000, k * 3000);
  const dead = setTimeout(() => rej(new Error(`drawn: ${k} animation frames not drawn in ${ms / 1000} s (the render loop stopped)`)), ms);
  let i = 0; const f = () => (++i >= k ? (clearTimeout(dead), res(true)) : requestAnimationFrame(f)); requestAnimationFrame(f); }), n);

/** The visor the product shows (#xrbtn displayed). `me`: also wait for a joined avatar. */
export async function visorShown(pg, { timeout = 90000, me = false } = {}) {
  await pg.waitForFunction((m) => { const b = document.querySelector('#xrbtn'); return !!b && getComputedStyle(b).display !== 'none' && (!m || !!globalThis.EW?.me?.()); }, me, { timeout });
}

/** Click the real visor and wait until three presents. The page must be an XR boot (`&xr=1`): on a host with WebGPU the
 *  click otherwise reloads to WebGL and never presents (backend_choice.js), so a probe without it is red on a GPU host
 *  and green on a GPU-less one (xr-res on macOS, CI 42190828916). Refused on every host. */
export async function enterVR(pg, { timeout = 30000 } = {}) {
  const xrBoot = await pg.evaluate(() => new URLSearchParams(location.search).get('xr') === '1');
  if (!xrBoot) throw new Error('enterVR: the page was not booted with &xr=1 (on a WebGPU host the click reloads to WebGL instead of entering)');
  await pg.evaluate(() => document.querySelector('#xrbtn').click());
  await pg.waitForFunction(() => globalThis.EW?.renderer?.xr?.isPresenting, null, { timeout, polling: 250 });
}

/** End the emulated session; resolves whether or not three stopped presenting within `timeout`. */
export async function exitVR(pg, { timeout = 60000 } = {}) {
  await pg.evaluate(async () => { await window.__iwerDevice.activeSession?.end(); });
  return pg.waitForFunction(() => !globalThis.EW?.renderer?.xr?.isPresenting, null, { timeout, polling: 500 }).then(() => true, () => false);
}

/** Off-tier sky boot: clouds off before load, the real client on staging, the engine up, then `sky` set on @world (the
 *  world needs `owner: name` + TRUST_NAMES so the write is admitted) and, with `baked`, the baked tier waited for. */
export async function skyBoot(pg, world, name, { sky = null, baked = false, query = '&lite=0', ready = () => globalThis.__ewEngineUp } = {}) {
  await pg.goto(`${world.origin}/`, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await pg.evaluate(() => localStorage.setItem('ew-cloud-quality', 'off'));
  await pg.goto(`${world.origin}/?world=staging&name=${name}&key=${world.key}${query}`, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await pg.waitForFunction(ready, null, { timeout: 120000 });
  if (sky) await pg.evaluate(async (v) => { const { sendRequest } = await import('./lib/net.js'); const r = await sendRequest('set', { id: '@world', component: 'sky', value: v, merge: true }); if (!r.ok) throw new Error(`sky refused: ${JSON.stringify(r.refused)}`); }, sky);
  if (baked) await tryUntil('the baked sky is active', () => pg.evaluate(async () => (await import('./lib/sky/sky_baked.js')).bakedActive()), { ms: 90_000, step: 1000 });
}

// RAW3: a page of real three + client/lib modules, served from client/ by route (no world server), on SwiftShader
const CLIENT = fileURLToPath(new URL('../../client/', import.meta.url));
const TYPES = { '.js': 'text/javascript', '.mjs': 'text/javascript', '.html': 'text/html', '.json': 'application/json', '.wasm': 'application/wasm' };
export const RAW3_IMPORTMAP = '<script type="importmap">{"imports":{"three":"./node_modules/three/build/three.webgpu.js","three/webgpu":"./node_modules/three/build/three.webgpu.js","three/tsl":"./node_modules/three/build/three.tsl.js"}}</script>';
// SwiftShader through ANGLE, except on Windows: a page there runs WebGPU (the runner has no forced WebGL 2 context), so it
// launches as scratchBench (harness.ts) does for party-probe, platformArgs plus --enable-unsafe-webgpu, without which the
// runner gives no adapter and three falls back to that missing WebGL.
const RAW3_GL = process.platform === 'win32' ? ['--enable-unsafe-webgpu'] : ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'];
// localhost is a secure context, so the page has navigator.gpu (WebGPU). Every request to it is answered by route below.
const RAW3_ORIGIN = 'http://localhost';
/** `html` at http://localhost/ (`args`: extra Chromium flags); `errors` collects page errors and console errors
 *  (Runtime only: the browser's own Log-domain messages, such as WebGL's INVALID_OPERATION warnings, are not collected);
 *  `result(ms, q)` loads `/?q` and awaits window.__probe, or `{ error }` after `ms`. */
export async function raw3Page(html, { args = [] } = {}) {
  const { browser, page } = await launchBrowser({ vrMicChoice: null, args: [...RAW3_GL, ...args] });
  const pg = await page(); const errors = [];
  pg.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  pg.on('pageerror', (e) => errors.push(String(e)));
  await pg.route(`${RAW3_ORIGIN}/**`, (route) => {
    const path = decodeURIComponent(new URL(route.request().url()).pathname);
    if (path === '/') return route.fulfill({ body: html, contentType: 'text/html' });
    const f = join(CLIENT, path);
    if (!f.startsWith(CLIENT) || !existsSync(f)) return route.fulfill({ status: 404, body: 'nope' });
    return route.fulfill({ body: readFileSync(f), contentType: TYPES[extname(f)] ?? 'application/octet-stream' });
  });
  const result = async (ms, q = '') => {
    if (q) await pg.goto('about:blank');
    await pg.goto(`${RAW3_ORIGIN}/${q ? `?${q}` : ''}`);
    // the page's module sets window.__probe (a value or a promise) once it runs: wait for it, then for its answer
    const got = await tryUntil('the page sets window.__probe', () => pg.evaluate(() => window.__probe !== undefined), { ms, step: 50 });
    if (!got) return { error: `probe timed out (${ms / 1000} s)` };
    return Promise.race([pg.evaluate(() => window.__probe), pause('the probe\'s deadline', ms).then(() => ({ error: `probe timed out (${ms / 1000} s)` }))]);
  };
  return { browser, page: pg, errors, result, close: () => browser.close() };
}
