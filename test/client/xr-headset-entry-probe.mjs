// bun test/client/xr-headset-entry-probe.mjs — the Windows Chrome headset entry's wiring, in one emulated session through the
// real visor and the real enterVR (IWER, headless). The timing is xr-headset-entry-test.mjs's, on a fake clock; the whole
// matrix (a slow start, a re-entry, no frames, a hidden start, the Quest control) is test/labs/xr-headset-entry.lab.mjs.
//   W  a Windows Chrome UA, IWER's XRWebGLBinding with a fake createProjectionLayer (it throws when called), and no viewer
//      pose ever (a switched-off headset): the session gets the classic XRWebGLLayer without calling the fake, and is
//      ended as no-headset after ≥10 s of poseless frames, its "no headset detected" toast raised once the veil is gone.
//   H1 the harness: on a browser without WebGL, visorShown fails at once and says why, without the page's query.
// A blank page with no WebGL 2 context: on Windows (windows-latest's known gap) the W rows are n/a, with the reason; on
// Linux and macOS, which have one, it is a FAIL, so losing WebGL there can't pass the gate silently.
// Usage: BUN_RUNTIME_TRANSPILER_CACHE_PATH=0 bun test/client/xr-headset-entry-probe.mjs [origin]
import { launchBrowser, ownedWorld, checker, iwerInit, visorShown, noWebGL2 } from '../harness/probe-harness.mjs';
import { entry, leaveOf, WIN, UNMETERED_LOG } from '../harness/xr-entry-rig.mjs';
import { until } from '../gate/wait.ts';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const { check, na, done } = checker();
// the WebGL rows, read off this file's own check() calls (H0, H1: the harness's)
const ROWS = [...readFileSync(fileURLToPath(import.meta.url), 'utf8').matchAll(/\bcheck\((['"])(W\d+)\b/g)].map((m) => m[2]);
const { browser, page } = await launchBrowser({ viewport: { width: 320, height: 180 } });
const why = await noWebGL2(page);
await browser.close();
const world = await ownedWorld({ live: process.argv[2] ?? null, env: UNMETERED_LOG });
try {
  if (why && process.platform === 'win32') {   // windows-latest's gap: the WebGL rows can't run; H1, the harness's own row, still does
    for (const r of ROWS) na(`${r} (the WebGL XR entry)`, `${why}: an ?xr=1 boot forces WebGL, so nothing here can run`);
    console.log(`OPTIONAL xr-headset-entry-probe: ${ROWS.length} WebGL rows n/a: ${why}`);   // run.ts lists it under "optional, not run"
  } else {
    check('H0 precondition: this host gives a page the WebGL 2 context an ?xr=1 boot forces', !why, why);
    if (!why) await windowsOff();
  }
  await h1();
} finally { try { await world.close(); } catch {} }
done(why ? ` (${why})` : '');

async function windowsOff() {
  const { pg, state, teed, close } = await entry(world, 'win', { fakeProj: true, ua: WIN, withholdMs: 1e12 });
  try {
    await until('W: presenting frames', () => pg.evaluate(() => (globalThis.EW?.renderer?.xr?.isPresenting && window.__P.frames > 3) || window.__P.ended > 0 || window.__P.projCalls > 0), { ms: 60000, step: 250 }).catch(() => {});
    const on = await state();   // the layer, read while the session presents
    await until('W: the session ended', () => pg.evaluate(() => window.__P.ended > 0), { ms: 90000, step: 500 }).catch(() => {});
    await teed('the leave', /no viewer pose|leave \(/);
    await until('W: the "no headset" toast', () => pg.evaluate(() => window.__P.toasts.some((t) => /no headset detected/.test(t.text))), { ms: 30000, step: 250 }).catch(() => {});
    const s = await state();
    console.log(`  · W: ${JSON.stringify({ ...s, tees: undefined })}\n      ${s.tees.join('\n      ')}`);
    check("W1 precondition: the session was granted without 'layers'", on.grants === 1 && Array.isArray(on.features) && !on.features.includes('layers'), JSON.stringify(on.features));
    check('W2 createProjectionLayer was never called', s.projCalls === 0, `calls=${s.projCalls}`);
    check('W3 three drew through the classic XRWebGLLayer (renderState.baseLayer, no projection layer)', on.presenting && on.baseLayer && on.glBaseLayer && !on.glProjLayer, JSON.stringify({ presenting: on.presenting, baseLayer: on.baseLayer, glBaseLayer: on.glBaseLayer, glProjLayer: on.glProjLayer }));
    check('W4 the entry says which layer and why', s.tees.some((l) => /layer base \(desktop browser\)/.test(l)), s.tees.join(' | '));
    const lv = leaveOf(s.tees);
    check('W5 no pose ever: the session was ended as no-headset, not before 10 s from the watch\'s arm, though ≥10 presenting frames came far sooner', s.ended === 1 && s.poses === 0 && lv && lv.s >= 10 && lv.frames >= 10, JSON.stringify({ ended: s.ended, poses: s.poses, leave: lv, endAfter: s.endAfter }));
    check('W6 …and the "no headset detected" warning toast is raised once the leaving veil is gone (under it, nobody reads it)', s.toasts.some((t) => !t.veil && /\bwarn\b.*no headset detected — put it on \(or wake it\) and click the visor again/.test(t.text)), JSON.stringify(s.toasts));
  } finally { await close(); }
}

// ── H1: the harness explains a page that can't boot (runs on a no-WebGL Windows host too) ──
async function h1() {
  const nb = await launchBrowser({ args: ['--disable-webgl'], viewport: { width: 320, height: 180 } }); let err = null;
  try { const pg = await nb.page(); await iwerInit(pg, { cloud: 'off' }); await pg.goto(`${world.origin}/?world=staging&name=xrnogl&key=${world.key}&xr=1`, { waitUntil: 'domcontentloaded', timeout: 60000 });
    await visorShown(pg, { timeout: 120000 }); } catch (e) { err = e; } finally { try { await nb.browser.close(); } catch {} }
  // the null-context message comes only from visorShown's own check, not from its timeout ("never shown")
  check('H1 no WebGL: visorShown fails on the null context, not at its timeout, and names it', !!err && /WebGL 2 context is null/.test(err.message) && !/never shown/.test(err.message), String(err?.message ?? err).slice(0, 300));
  // a live server's join key rides the page's query: a failure printed into CI output must not carry it
  check('H1b …and its diagnostic names the page without its query (the join key)', !!err && /"url":"http[^"?]*"/.test(err.message) && !/[?&]key=/.test(err.message), String(err?.message ?? err).match(/"url":"[^"]*"/)?.[0] ?? 'no url');
}
