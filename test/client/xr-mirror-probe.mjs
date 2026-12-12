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
// rows); in tickXRMirror, drop `xrPrefs.mirror === 'off' ||` (the off row); in xr-prefs.js, ignore ew-xr-prefs (the off
// row); make the killswitch need 300 slow frames, or 31 (the killswitch rows). Rows B (the banner): in xrmirror.js, show 'In VR'
// before a session (B1), no sync at entry (B2), no xr:prefs listener (B4; B3 was folded into it, 12-07), left:40% (B5), 'In VR' over the killed
// banner (B6), no hide at exit (B7).
import { launchBrowser, ownedWorld, checker, iwerInit, visorShown, enterVR, noWebGL2 } from '../harness/probe-harness.mjs';
const { check, na, done } = checker();
const LAYER = [4000, 2000];
const J = (x) => JSON.stringify(x);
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
  const banner = () => ev(pg, async () => (await import('./lib/xr/xrmirror.js')).mirrorBannerText());
  const IN_VR = /^In VR/, KILLED = /dropping frames while mirroring/;
  const before = await banner();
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

  // a mode, through the product's setter (or, set false, as stored before boot); then `n` more mirror passes (or, for 'off', `n` more app frames)
  const mode = (m, n = 4, set = true) => ev(pg, async ([m, n, set]) => {
    const prefs = await import('./lib/xr/xr-prefs.js'); if (set) prefs.setXrPref('mirror', m);
    const st = globalThis.__xrMirror, p0 = st.passes, s0 = globalThis.__mirrorSeen.length, f0 = globalThis.__perf.frameNo, t0 = performance.now();
    const enough = () => (m === 'off' ? globalThis.__perf.frameNo - f0 >= n : st.passes - p0 >= n);
    while (!enough() && performance.now() - t0 < 45000) await new Promise((f) => requestAnimationFrame(f));
    return { pref: prefs.xrPrefs.mirror, banner: (await import('./lib/xr/xrmirror.js')).mirrorBannerText(), passes: st.passes - p0, frames: globalThis.__perf.frameNo - f0, seen: globalThis.__mirrorSeen.slice(s0).slice(-3), killed: !!st.killed, error: st.error ?? null };
  }, [m, n, set]);
  const off = await mode('off', 4, false);   // 'off' only from ew-xr-prefs, stored before boot (the init script above)
  console.log('  · off  ', JSON.stringify(off));
  const first = await mode('first');
  console.log('  · first', JSON.stringify(first));
  const third = await mode('third');
  console.log('  · third', JSON.stringify(third));
  check('mode "off", stored before boot (ew-xr-prefs), draws nothing onto the canvas while presenting', off.pref === 'off' && off.frames >= 4 && off.passes === 0 && off.seen.length === 0, JSON.stringify(off));
  check('mirror "first" draws to the canvas while presenting', first.passes >= 4 && !first.killed && !first.error, JSON.stringify(first));
  check('…through a CANVAS-sized intermediate target, not a layer-sized one', first.seen.length > 0 && first.seen.every((s) => s === setup.canvas), JSON.stringify(first.seen));
  // B: the desktop banner is a function of the session (was xr-desktop-banner-probe): 'In VR' while the view is off, none while it mirrors
  check('B1 no banner before VR', before === null, String(before));
  check('B2 entered with the desktop view off: the banner says "In VR"', IN_VR.test(off.banner ?? ''), String(off.banner));
  // the banner follows xr:prefs synchronously, so a setter and a read in one evaluate is the whole step
  const flip = (ms) => ev(pg, async (ms) => { const P = await import('./lib/xr/xr-prefs.js'), X = await import('./lib/xr/xrmirror.js');
    return ms.map((m) => { P.setXrPref('mirror', m); return X.mirrorBannerText(); }); }, ms);
  const back = await flip(['off', 'third']);
  check('B4 first, then third: no banner; the pref turned off mid-session: "In VR"; back to third: none',
    first.banner === null && third.banner === null && IN_VR.test(back[0] ?? '') && back[1] === null, J({ first: first.banner, third: third.banner, back }));
  check('mode "third" draws too, through the same canvas-sized path', third.passes >= 4 && third.seen.length > 0 && third.seen.every((s) => s === setup.canvas), JSON.stringify(third));

  // THE KILLSWITCH: every frame forced over 30 ms, hold off → the mirror turns itself off and says so. The hold kept the
  // count at 0 (xrmirror.js), so the kill comes on the 30th slow tick after the release: 29 passes drawn, the 30th not
  // (bot #453 14: the count used to run on through the held modes, so a slow host's release killed at once)
  const kill = await ev(pg, async () => {
    const st = globalThis.__xrMirror; globalThis.__slowMs = 45; const p0 = st.passes; st.holdKill = false;
    const t0 = performance.now();
    while (!st.killed && performance.now() - t0 < 90000) await new Promise((f) => requestAnimationFrame(f));
    const before = st.passes - p0;
    globalThis.__slowMs = 0;
    const p = st.passes, f0 = globalThis.__perf.frameNo;
    while (globalThis.__perf.frameNo - f0 < 4 && performance.now() - t0 < 120000) await new Promise((f) => requestAnimationFrame(f));
    return { killed: !!st.killed, before, after: st.passes - p, frames: globalThis.__perf.frameNo - f0, banner: document.querySelector('.xr-mirror-off')?.textContent ?? null };
  }, null, 150000);
  console.log('  · kill ', JSON.stringify(kill));
  check('killswitch: 30 slow frames in a row switch the mirror off for the session (29 passes drawn after the hold, then off)', kill.killed && kill.before === 29, JSON.stringify(kill));
  check('…and it stops drawing once off (no pass in the frames after)', kill.killed && kill.frames >= 4 && kill.after === 0, JSON.stringify(kill));
  check('…and says so on the desktop (banner): why the mirror stopped', /Desktop view paused/.test(kill.banner ?? '') && KILLED.test(kill.banner ?? ''), kill.banner);
  const box = await ev(pg, () => { const b = document.querySelector('.xr-mirror-off'); if (!b) return null; const r = b.getBoundingClientRect();
    return { cx: Math.round(r.left + r.width / 2 - innerWidth / 2), cy: Math.round(r.top + r.height / 2 - innerHeight / 2), z: getComputedStyle(b).zIndex }; });
  check('B5 …centred on the desktop, over the frames', box && Math.abs(box.cx) <= 2 && Math.abs(box.cy) <= 2 && Number(box.z) > 60, J(box));
  const killedFlip = await flip(['off', 'first', 'third']);
  check('B6 …and it outranks the pref: off, first, third all keep it', killedFlip.every((t) => KILLED.test(t ?? '')), J(killedFlip));
  await ev(pg, async () => { await window.__iwerDevice.activeSession?.end(); });
  // the exit rebuild pins the headless main thread past short polls: wait on the observable
  // B7 reads the page, not only the module's reference: no banner element left, the renderer off the session (bot #453 15)
  const ended = await pg.waitForFunction(() => !globalThis.EW?.renderer?.xr?.isPresenting && !document.querySelector('.xr-mirror-off'), null, { timeout: 90000, polling: 500 }).then(() => true, () => false);
  const after = await banner();
  const left = await ev(pg, () => ({ els: document.querySelectorAll('.xr-mirror-off').length, presenting: !!globalThis.EW?.renderer?.xr?.isPresenting }));
  check('B7 the session ended: no banner (none in the DOM either), not presenting', ended && after === null && left.els === 0 && !left.presenting, J({ ended, after, ...left }));
  check('no page errors', errs.length === 0, errs.slice(0, 3).join(' | '));
} catch (e) { check('probe ran', false, e.message); }
finally { try { await browser.close(); } catch {} try { await world.close(); } catch {} }
done();
