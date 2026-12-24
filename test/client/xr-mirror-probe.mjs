// gate: lane=browser
// xr-mirror-probe — Settings › VR › desktop view draws the scene onto the canvas at the CANVAS's size while presenting.
// The bug (xr-mirror.js header): three's XRManager gives the renderer's CanvasTarget the XR layer's size for the whole
// session, so every canvas pass drew through an intermediate target the size of both eyes. IWER sizes its layer from
// the canvas, which hides that; this probe makes the mismatch a real headset has by calling three's own
// _setXRLayerSize with a big layer after entry. Real client + IWER, empty world (no sky).
//   bun test/client/xr-mirror-probe.mjs
// One session, the modes switched through the product's own setter (setXrPref, as Settings › VR does): off, first,
// third, then the killswitch. Every wait is on the page's own state: the entry curtain down (xrCurtainOn: the mirror
// never draws under it, and headless it stays up 10–15 s), the mirror's pass count, its killed flag.
// Time: every step races one deadline (its budget, or what is left of the probe's 270 s, whichever is first: the gate kills
// at 300 s), and a missed one fails naming the step and what it had seen. The page's modules are imported ONCE: a dynamic
// import() of a module the page already has still resolves only some frames later (xr-mirror.js: 11 frames, 5.5 s alone;
// 12-14), and a software-rendered frame under a full gate is 3 s, so the per-step imports were most of a 300 s timeout.
// Not checked: what the desktop SHOWS. Under IWER the eye render itself lands on the canvas (its layer framebuffer is
// null: xr-null-fb.js), so a screenshot can't tell the mirror's pixels from the eyes'; the pass spy is the evidence.
// Mutations (must go red): in xr-mirror.js onCanvas, drop `ct._width = cw / pr; ct._height = ch / pr;` (the canvas-sized
// rows); in tickXRMirror, drop `xrPrefs.mirror === 'off' ||` (the off row); in xr-prefs.js, ignore ew-xr-prefs (the off
// row); make the killswitch need 300 slow frames, or 31 (the killswitch rows). Rows B (the banner): in xr-mirror.js, show 'In VR'
// before a session (B1), no sync at entry (B2), no xr:prefs listener (B4; B3 was folded into it, 12-07), left:40% (B5), 'In VR' over the killed
// banner (B6), no hide at exit (B7).
import { launchBrowser, ownedWorld, checker, iwerInit, visorShown, enterVR, xrGLOrNa, evalTimeout } from '../harness/probe-harness.mjs';
const C = checker(), { check, done } = C;
const LAYER = [4000, 2000];
const J = (x) => JSON.stringify(x);
const { browser, page } = await launchBrowser();
await xrGLOrNa('xr-mirror', page, C, () => browser.close());

const world = await ownedWorld({ env: { SKIP_OPT_SWEEP: '1' } });
const errs = [];
// a pinned main thread must print a line, not hang the run
const ev = evalTimeout;
// one deadline per step (Playwright's per-call timeout), inside the probe's own: a slow host fails a named step, never the gate's kill
const T0 = Date.now(), PROBE_MS = 270_000, phases = [];
let at = 'page', atT = T0;
const remaining = () => T0 + PROBE_MS - Date.now();
const step = (name, budget) => { phases.push(`${at} ${((Date.now() - atT) / 1000).toFixed(1)}`); at = name; atT = Date.now(); return Math.max(1000, Math.min(budget, remaining())); };
try {
  const pg = await page();
  pg.on('pageerror', (e) => errs.push(String(e)));
  await iwerInit(pg, { cloud: 'off' });
  await pg.addInitScript(() => { try { localStorage.setItem('ew-xr-prefs', JSON.stringify({ mirror: 'off' })); } catch {} });
  await pg.goto(`${world.origin}/?world=staging&name=mirrorprobe&key=${world.key}&xr=1`, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await visorShown(pg, { timeout: step('boot', 120000) });
  // the killswitch (30 frames over 30 ms → off) has its own step below; held until then, so a slow headless frame clock
  // can't end the specimen before it's sampled (antra's #206 review: it did, on a slower host)
  await pg.waitForFunction(() => !!globalThis.__xrMirror, null, { timeout: step('mirror module', 30000) });
  await ev(pg, () => { globalThis.__xrMirror.holdKill = true; });
  // the page's own module instances, imported once (the header says why); every later step reads them synchronously
  let ms = step('imports', 60000);
  await ev(pg, async () => { const [prefs, mirror, render] = await Promise.all([import('./lib/xr/xr-prefs.js'), import('./lib/xr/xr-mirror.js'), import('./lib/render/render.js')]);
    globalThis.__mirrorProbe = { prefs, mirror, render }; }, null, ms);
  const banner = () => ev(pg, () => globalThis.__mirrorProbe.mirror.mirrorBannerText());
  const IN_VR = /^In VR/, KILLED = /dropping frames while mirroring/;
  const before = await banner();
  await enterVR(pg, { timeout: step('enter', 30000) });
  ms = step('curtain', 50000);
  const setup = await ev(pg, async ([lw, lh, ms]) => {
    const R = globalThis.EW.renderer, ct = R._canvasTarget;
    const rd = globalThis.__mirrorProbe.render;
    const t0 = performance.now();
    while (rd.xrCurtainOn() && performance.now() - t0 < ms) await new Promise((f) => requestAnimationFrame(f));
    R._setXRLayerSize(lw, lh);   // what a real headset's layer does at session start
    // spy: the canvas intermediate target's size at each canvas render. Recorded in a finally: a canvas pass that
    // THROWS partway (HEAD's did, before xr-mirror.js) has still sized the target by then
    const seen = globalThis.__mirrorSeen = [];
    const orig = R.render.bind(R);
    R.render = (sc, cam) => { const canvasPass = !R.xr.enabled && R.getRenderTarget() === null && (R.getOutputRenderTarget?.() ?? null) === null;
      if (globalThis.__slowMs && R.xr.enabled) { const t = performance.now(); while (performance.now() - t < globalThis.__slowMs) { /* a slow frame */ } }
      try { return orig(sc, cam); } finally { if (canvasPass) { const f = R._frameBufferTargets?.get(ct); seen.push(f ? `${f.width}x${f.height}` : null); } } };
    return { curtainMs: Math.round(performance.now() - t0), curtain: rd.xrCurtainOn(), between: `${ct._width * (ct._pixelRatio || 1)}x${ct._height * (ct._pixelRatio || 1)}`,
      canvas: `${R.domElement.width}x${R.domElement.height}`, presenting: R.xr.isPresenting };
  }, [...LAYER, ms], ms + 5000);
  console.log('  · setup', JSON.stringify(setup));
  check('(setup) presenting, the entry curtain down, the session layer bigger than the canvas (as on a headset)',
    setup.presenting && !setup.curtain && setup.between === `${LAYER[0]}x${LAYER[1]}` && setup.canvas !== setup.between, JSON.stringify(setup));

  // a mode, through the product's setter (or, set false, as stored before boot); then `n` more mirror passes (or, for 'off', `n` more app frames)
  // a step that runs out of time throws what it had seen (and the step's name), not a short count for a row to misread
  const mode = (m, n = 4, set = true) => { const ms = step(`mode ${m}`, 45000); return ev(pg, async ([m, n, set, ms]) => {
    const { prefs, mirror } = globalThis.__mirrorProbe; if (set) prefs.setXrPref('mirror', m);
    const st = globalThis.__xrMirror, p0 = st.passes, s0 = globalThis.__mirrorSeen.length, f0 = globalThis.__perf.frameNo, t0 = performance.now();
    const enough = () => (m === 'off' ? globalThis.__perf.frameNo - f0 >= n : st.passes - p0 >= n);
    while (!enough()) {
      if (performance.now() - t0 > ms) throw new Error(`mode ${m}: ${globalThis.__perf.frameNo - f0} frames, ${st.passes - p0} passes in ${Math.round(ms / 1000)} s (wanted ${n}); killed ${!!st.killed}, error ${st.error ?? null}`);
      await new Promise((f) => requestAnimationFrame(f));
    }
    return { pref: prefs.xrPrefs.mirror, banner: mirror.mirrorBannerText(), passes: st.passes - p0, frames: globalThis.__perf.frameNo - f0, seen: globalThis.__mirrorSeen.slice(s0).slice(-3), killed: !!st.killed, error: st.error ?? null };
  }, [m, n, set, ms], ms + 5000); };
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
  const flip = (ms) => ev(pg, (ms) => { const { prefs: P, mirror: X } = globalThis.__mirrorProbe;
    return ms.map((m) => { P.setXrPref('mirror', m); return X.mirrorBannerText(); }); }, ms);
  const back = await flip(['off', 'third']);
  check('B4 first, then third: no banner; the pref turned off mid-session: "In VR"; back to third: none',
    first.banner === null && third.banner === null && IN_VR.test(back[0] ?? '') && back[1] === null, J({ first: first.banner, third: third.banner, back }));
  check('mode "third" draws too, through the same canvas-sized path', third.passes >= 4 && third.seen.length > 0 && third.seen.every((s) => s === setup.canvas), JSON.stringify(third));

  // THE KILLSWITCH: every frame forced over 30 ms, hold off → the mirror turns itself off and says so. The hold kept the
  // count at 0 (xr-mirror.js), so the kill comes on the 30th slow tick after the release: 29 passes drawn, the 30th not
  // (bot #453 14: the count used to run on through the held modes, so a slow host's release killed at once)
  // the kill needs 30 frames (the product's rule) and 4 after: a frame each, however long a frame takes here. Out of time
  // it throws with the count so far; it never lifts the slow frames early (a 90 s cap once did, 12-14: 27 passes, then the
  // host's own >30 ms frames finished the count after the release, and the rows read 27/2)
  ms = step('kill', 150000);
  const kill = await ev(pg, async (ms) => {
    const st = globalThis.__xrMirror; globalThis.__slowMs = 45; const p0 = st.passes; st.holdKill = false;
    const t0 = performance.now(), late = () => performance.now() - t0 > ms;
    while (!st.killed) { if (late()) throw new Error(`kill: not killed after ${st.passes - p0} slow passes in ${Math.round(ms / 1000)} s`); await new Promise((f) => requestAnimationFrame(f)); }
    const before = st.passes - p0;
    globalThis.__slowMs = 0;
    const p = st.passes, f0 = globalThis.__perf.frameNo;
    while (globalThis.__perf.frameNo - f0 < 4) { if (late()) throw new Error(`kill: killed after ${before} passes, then ${globalThis.__perf.frameNo - f0} of 4 frames in the time left`); await new Promise((f) => requestAnimationFrame(f)); }
    return { killed: !!st.killed, before, after: st.passes - p, frames: globalThis.__perf.frameNo - f0, banner: document.querySelector('.xr-mirror-off')?.textContent ?? null };
  }, ms, ms + 5000);
  console.log('  · kill ', JSON.stringify(kill));
  check('killswitch: 30 slow frames in a row switch the mirror off for the session (29 passes drawn after the hold, then off)', kill.killed && kill.before === 29, JSON.stringify(kill));
  check('…and it stops drawing once off (no pass in the frames after)', kill.killed && kill.frames >= 4 && kill.after === 0, JSON.stringify(kill));
  check('…and says so on the desktop (banner): why the view stopped', /Desktop view paused/.test(kill.banner ?? '') && KILLED.test(kill.banner ?? ''), kill.banner);
  const box = await ev(pg, () => { const b = document.querySelector('.xr-mirror-off'); if (!b) return null; const r = b.getBoundingClientRect();
    return { cx: Math.round(r.left + r.width / 2 - innerWidth / 2), cy: Math.round(r.top + r.height / 2 - innerHeight / 2), z: getComputedStyle(b).zIndex }; });
  check('B5 …centred on the desktop, over the frames', box && Math.abs(box.cx) <= 2 && Math.abs(box.cy) <= 2 && Number(box.z) > 60, J(box));
  const killedFlip = await flip(['off', 'first', 'third']);
  check('B6 …and it outranks the pref: off, first, third all keep it', killedFlip.every((t) => KILLED.test(t ?? '')), J(killedFlip));
  await ev(pg, async () => { await window.__iwerDevice.activeSession?.end(); }, null, step('end session', 60000));
  // the exit rebuild pins the headless main thread past short polls: wait on the observable
  // B7 reads the page, not only the module's reference: no banner element left, the renderer off the session (bot #453 15)
  const exitMs = step('exit', 90000);
  const ended = await pg.waitForFunction(() => !globalThis.EW?.renderer?.xr?.isPresenting && !document.querySelector('.xr-mirror-off'), null, { timeout: exitMs, polling: 500 }).then(() => true, () => false);
  const after = await banner();
  const left = await ev(pg, () => ({ els: document.querySelectorAll('.xr-mirror-off').length, presenting: !!globalThis.EW?.renderer?.xr?.isPresenting }));
  check('B7 the session ended: no banner (none in the DOM either), not presenting', ended && after === null && left.els === 0 && !left.presenting, J({ ended, waitedS: Math.round(exitMs / 1000), after, ...left }));
  check('no page errors', errs.length === 0, errs.slice(0, 3).join(' | '));
  step('done', 0);
} catch (e) { check('probe ran', false, `step "${at}" (${((Date.now() - atT) / 1000).toFixed(1)} s in, ${((Date.now() - T0) / 1000).toFixed(0)} s into the probe): ${String(e?.message ?? e).split('\n')[0].slice(0, 300)}`); }
finally { try { await browser.close(); } catch {} try { await world.close(); } catch {} }
// each step's seconds on the last line: the only one a passing suite shows in the gate log
done(` · ${((Date.now() - T0) / 1000).toFixed(0)} s of the probe's ${PROBE_MS / 1000} (s per step: ${phases.join(', ')})`);
