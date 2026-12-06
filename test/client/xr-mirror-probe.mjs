// xr-mirror-probe — Settings › VR › desktop view draws the scene onto the canvas at the CANVAS's size while presenting.
// The bug (xrmirror.js header): three's XRManager gives the renderer's CanvasTarget the XR layer's size for the whole
// session, so every canvas pass drew through an intermediate target the size of both eyes. IWER sizes its layer from
// the canvas, which hides that; this probe makes the mismatch a real headset has by calling three's own
// _setXRLayerSize with a big layer after entry. Real client + IWER, empty world (no sky).
//   bun test/client/xr-mirror-probe.mjs
// One session, the modes switched through the product's own setter (setXrPref, as Settings › VR does): off, first,
// third, then the killswitch. Every wait is on the page's own state: the entry curtain down (xrCurtainOn: the mirror
// never draws under it, and headless it stays up 10–15 s), the mirror's pass count, its killed flag.
// Not checked: what the desktop SHOWS. Under IWER the eye render itself lands on the canvas (its layer framebuffer is
// null: xr_nullfb.js), so a screenshot can't tell the mirror's pixels from the eyes'; the pass spy is the evidence.
// Mutations (must go red): in xrmirror.js onCanvas, drop `ct._width = cw / pr; ct._height = ch / pr;` (the canvas-sized
// rows); in tickXRMirror, drop `xrPrefs.mirror === 'off' ||` (the off row); make the killswitch need 300 slow frames
// (the killswitch rows).
import { launchBrowser, ownedWorld, checker, iwerInit, visorShown, enterVR, noWebGL2 } from '../harness/probe-harness.mjs';
const { check, na, done } = checker();
const LAYER = [4000, 2000];
const { browser, page } = await launchBrowser();
const noGL = await noWebGL2(page);
if (noGL && process.platform === 'win32') {   // windows-latest's gap, as in xr-confirm: every row is n/a, with the reason
  na('xr-mirror (every row: an ?xr=1 boot)', `${noGL}: an ?xr=1 boot forces WebGL 2, so nothing here can run`);
  console.log(`OPTIONAL xr-mirror: n/a: ${noGL}`);   // run.ts lists it under "optional, not run"
  await browser.close(); done(` (${noGL})`);
}
// Linux and macOS have the context: losing it there is a FAIL, so the gate can't pass this suite with zero rows
check('H0 precondition: this host gives a page the WebGL 2 context an ?xr=1 boot forces', !noGL, noGL);
if (noGL) { await browser.close(); done(); }

const world = await ownedWorld({ env: { SKIP_OPT_SWEEP: '1' } });
const errs = [];
// a pinned main thread must print a line, not hang the run
const ev = (pg, fn, arg, ms = 60000) => Promise.race([pg.evaluate(fn, arg),
  new Promise((_, rej) => setTimeout(() => rej(new Error(`evaluate timed out after ${ms} ms`)), ms))]);
try {
  const pg = await page();
  pg.on('pageerror', (e) => errs.push(String(e)));
  await iwerInit(pg, { cloud: 'off' });
  await pg.addInitScript(() => { try { localStorage.setItem('ew-xr-prefs', JSON.stringify({ mirror: 'off' })); } catch {} });
  await pg.goto(`${world.origin}/?world=staging&name=mirrorprobe&key=${world.key}&xr=1`, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await visorShown(pg, { timeout: 120000 });
  // the killswitch (30 frames over 30 ms → off) has its own step below; held until then, so a slow headless frame clock
  // can't end the specimen before it's sampled (antra's #206 review: it did, on a slower host)
  await pg.waitForFunction(() => !!globalThis.__xrMirror, null, { timeout: 30000 });
  await ev(pg, () => { globalThis.__xrMirror.holdKill = true; });
  await enterVR(pg);
  const setup = await ev(pg, async ([lw, lh]) => {
    const R = globalThis.EW.renderer, ct = R._canvasTarget;
    const rd = await import('./lib/render/render.js');
    const t0 = performance.now();
    while (rd.xrCurtainOn() && performance.now() - t0 < 50000) await new Promise((f) => requestAnimationFrame(f));
    R._setXRLayerSize(lw, lh);   // what a real headset's layer does at session start
    // spy: the canvas intermediate target's size at each canvas render. Recorded in a finally: a canvas pass that
    // THROWS partway (HEAD's did, before xrmirror.js) has still sized the target by then
    const seen = globalThis.__mirrorSeen = [];
    const orig = R.render.bind(R);
    R.render = (sc, cam) => { const canvasPass = !R.xr.enabled && R.getRenderTarget() === null && (R.getOutputRenderTarget?.() ?? null) === null;
      if (globalThis.__slowMs && R.xr.enabled) { const t = performance.now(); while (performance.now() - t < globalThis.__slowMs) { /* a slow frame */ } }
      try { return orig(sc, cam); } finally { if (canvasPass) { const f = R._frameBufferTargets?.get(ct); seen.push(f ? `${f.width}x${f.height}` : null); } } };
    return { curtainMs: Math.round(performance.now() - t0), curtain: rd.xrCurtainOn(), between: `${ct._width * (ct._pixelRatio || 1)}x${ct._height * (ct._pixelRatio || 1)}`,
      canvas: `${R.domElement.width}x${R.domElement.height}`, presenting: R.xr.isPresenting };
  }, LAYER);
  console.log('  · setup', JSON.stringify(setup));
  check('(setup) presenting, the entry curtain down, the session layer bigger than the canvas (as on a headset)',
    setup.presenting && !setup.curtain && setup.between === `${LAYER[0]}x${LAYER[1]}` && setup.canvas !== setup.between, JSON.stringify(setup));

  // a mode, through the product's setter; then `n` more mirror passes (or, for 'off', `n` more app frames)
  const mode = (m, n = 4) => ev(pg, async ([m, n]) => {
    (await import('./lib/xr/xr-prefs.js')).setXrPref('mirror', m);
    const st = globalThis.__xrMirror, p0 = st.passes, s0 = globalThis.__mirrorSeen.length, f0 = globalThis.__perf.frameNo, t0 = performance.now();
    const enough = () => (m === 'off' ? globalThis.__perf.frameNo - f0 >= n : st.passes - p0 >= n);
    while (!enough() && performance.now() - t0 < 45000) await new Promise((f) => requestAnimationFrame(f));
    return { passes: st.passes - p0, frames: globalThis.__perf.frameNo - f0, seen: globalThis.__mirrorSeen.slice(s0).slice(-3), killed: !!st.killed, error: st.error ?? null };
  }, [m, n]);
  const off = await mode('off');
  console.log('  · off  ', JSON.stringify(off));
  const first = await mode('first');
  console.log('  · first', JSON.stringify(first));
  const third = await mode('third');
  console.log('  · third', JSON.stringify(third));
  check('mode "off" draws nothing onto the canvas while presenting', off.frames >= 4 && off.passes === 0 && off.seen.length === 0, JSON.stringify(off));
  check('mirror "first" draws to the canvas while presenting', first.passes >= 4 && !first.killed && !first.error, JSON.stringify(first));
  check('…through a CANVAS-sized intermediate target, not a layer-sized one', first.seen.length > 0 && first.seen.every((s) => s === setup.canvas), JSON.stringify(first.seen));
  check('mode "third" draws too, through the same canvas-sized path', third.passes >= 4 && third.seen.length > 0 && third.seen.every((s) => s === setup.canvas), JSON.stringify(third));

  // THE KILLSWITCH: every frame forced over 30 ms, hold off → the mirror turns itself off and says so
  const kill = await ev(pg, async () => {
    const st = globalThis.__xrMirror; st.holdKill = false; globalThis.__slowMs = 45;
    const t0 = performance.now();
    while (!st.killed && performance.now() - t0 < 90000) await new Promise((f) => requestAnimationFrame(f));
    globalThis.__slowMs = 0;
    const p = st.passes, f0 = globalThis.__perf.frameNo;
    while (globalThis.__perf.frameNo - f0 < 4 && performance.now() - t0 < 120000) await new Promise((f) => requestAnimationFrame(f));
    return { killed: !!st.killed, after: st.passes - p, frames: globalThis.__perf.frameNo - f0, banner: document.querySelector('.xr-mirror-off')?.textContent ?? null };
  }, null, 150000);
  console.log('  · kill ', JSON.stringify(kill));
  check('killswitch: 30 slow frames switch the mirror off for the session', kill.killed, JSON.stringify(kill));
  check('…and it stops drawing once off (no pass in the frames after)', kill.killed && kill.frames >= 4 && kill.after === 0, JSON.stringify(kill));
  check('…and says so on the desktop (banner)', /Desktop view paused/.test(kill.banner ?? ''), kill.banner);
  check('no page errors', errs.length === 0, errs.slice(0, 3).join(' | '));
} catch (e) { check('probe ran', false, e.message); }
finally { try { await browser.close(); } catch {} try { await world.close(); } catch {} }
done();
