// bun test/labs/xr-headset-entry.lab.mjs — the whole matrix of the Windows Chrome headset entry, emulated, through the real visor and the
// real enterVR (IWER, headless). test/client/xr-headset-entry-test.mjs drives the seams; this binds xr.js's calls to them.
// Each case is its own page, and the cases run at once: each one's wait is the product's own 10 s or 25 s.
//   A  IWER's XRWebGLBinding gains a fake createProjectionLayer (it throws when called), and the page a Windows Chrome UA:
//      Chrome on Windows exposes the method and never grants 'layers'. A session without 'layers' must get the classic
//      XRWebGLLayer and never call it, and stay presenting past 10 s once posed. A6 is the control and the standalone
//      rule: on IWER's own Quest UA three must call the fake (a standalone headset keeps its layer).
//   B  ~2.5 frames a second and no viewer pose for 12 s after the grant (a crawling start): still presenting, with eyes,
//      once the pose comes; the entry compile waits for the pose (B4: eyes=2 on its line). Each frame counts ≤250 ms, so
//      12 s at ≤2.5 fps is ≤7.5 s of poseless time (at 3.3 fps it would reach 10 s: B sits under that, with margin).
//   C, D, E, F time the leave by the client's own line (seconds from the watch's arm), not from the grant.
//   C  no pose ever (a switched-off headset): the session is ended, not before 10 s, and the "no headset" toast shows
//      once the leaving veil is gone.
//   D  C as a re-entry: a posed session, exit, then a second with no pose. three keeps the first session's eyes, so a
//      check reading them as the pose never calls it (main has that hole too).
//   E  a granted session whose frames never come: the wall-clock backstop ends it, after ≥25 s.
//   F  C with the session hidden at first (someone still at the monitor), until its hidden poseless frames add up to
//      11 s, more than would leave: no leave while hidden; it leaves ≥10 s after it became visible. IWER keeps drawing a
//      hidden session's frames, so only the visibility holds it.
//   H1 the harness: on a browser without WebGL, visorShown fails at once and says why, rather than waiting out its timeout.
// A blank page with no WebGL 2 context: on Windows (windows-latest's known gap) every row is n/a, with the reason; on
// Linux and macOS, which have one, it is a FAIL, so losing WebGL there can't pass the gate silently.
// Red on eb67608e6: A (three calls createProjectionLayer), B and C (the 2.5 s timer ends the session), D (never left), E2.
// A lab, run by hand (each case waits the product's own 10 s or 25 s, seven browsers at once): the gate runs
// test/client/xr-headset-entry-probe.mjs, a one-session wiring smoke, and xr-headset-entry-test.mjs, the timing on a fake clock.
// Usage: BUN_RUNTIME_TRANSPILER_CACHE_PATH=0 bun test/labs/xr-headset-entry.lab.mjs [origin]
import { launchBrowser, ownedWorld, checker, iwerInit, visorShown, noWebGL2 } from '../harness/probe-harness.mjs';
import { until } from '../gate/wait.ts';
import { entry as entryIn, leaveOf, WIN, UNMETERED_LOG } from '../harness/xr-entry-rig.mjs';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const { check, na, done } = checker();
// the WebGL rows, read off this file's own row() calls, so a row added later is in the n/a list too (H0, H1: the harness's)
const ROWS = [...readFileSync(fileURLToPath(import.meta.url), 'utf8').matchAll(/\brow\((['"])([A-G]\d+)\b/g)].map((m) => m[2]);
// ?xr=1 forces WebGL, software-rendered on a GPU-less host: every pixel costs, and no row reads one
const { browser, page } = await launchBrowser({ viewport: { width: 320, height: 180 } });
let world = null;
try {
  const why = await noWebGL2(page);
  if (why && process.platform === 'win32') {   // windows-latest's gap: the WebGL rows can't run; H1, the harness's own row, still does
    for (const r of ROWS) na(`${r} (the WebGL XR entry)`, `${why}: an ?xr=1 boot forces WebGL, so nothing here can run`);
    console.log(`OPTIONAL xr-headset-entry-probe: ${ROWS.length} WebGL rows n/a: ${why}`);   // run.ts lists it under "optional, not run"
    await browser.close(); world = await ownedWorld({ live: process.argv[2] ?? null, env: UNMETERED_LOG });
    try { for (const [n, ok, x] of await h1()) check(n, ok, x); } finally { try { await world.close(); } catch {} }
    done(` (${why})`);
  }
  check('H0 precondition: this host gives a page the WebGL 2 context an ?xr=1 boot forces', !why, why);
  if (why) { await browser.close(); done(); }
  world = await ownedWorld({ live: process.argv[2] ?? null, env: UNMETERED_LOG });
} catch (e) { try { await browser.close(); } catch {} throw e; }


const entry = (tag, o) => entryIn(world, tag, o);

// each case returns its rows; they are checked in this order once every case has run
const cases = {
  async A(row) {
    const { pg, state, teed, close } = await entry('layer', { fakeProj: true, ua: WIN });
    await until('A: presenting with posed frames, or the fake was called', () => pg.evaluate(() => (globalThis.EW?.renderer?.xr?.isPresenting && window.__P.poses > 3) || window.__P.projCalls > 0), { ms: 60000, step: 250 }).catch(() => {});
    await until('A: past 10 s since the grant', () => pg.evaluate(() => performance.now() - window.__P.tGrant > 12000 || window.__P.ended > 0), { ms: 60000, step: 500 }).catch(() => {});
    await teed('the layer line', /: layer|LAYER/);
    const s = await state(); await close();
    console.log(`  · A: ${JSON.stringify({ ...s, tees: undefined })}\n      ${s.tees.join('\n      ')}`);
    row("A1 precondition: the session was granted without 'layers'", s.grants === 1 && Array.isArray(s.features) && !s.features.includes('layers'), JSON.stringify(s.features));
    row('A2 createProjectionLayer was never called', s.projCalls === 0, `calls=${s.projCalls}`);
    row('A3 three drew through the classic XRWebGLLayer (renderState.baseLayer, no projection layer)', s.baseLayer && s.glBaseLayer && !s.glProjLayer, JSON.stringify({ baseLayer: s.baseLayer, glBaseLayer: s.glBaseLayer, glProjLayer: s.glProjLayer }));
    row('A4 presenting, with two eyes', s.presenting && s.eyes === 2, JSON.stringify({ presenting: s.presenting, eyes: s.eyes }));
    row("A5 the entry says which layer and why", s.tees.some((l) => /layer base \(desktop browser\)/.test(l)), s.tees.join(' | '));
    row('A7 posed, past 10 s: still presenting (the pose is what the watch reads)', s.presenting && s.ended === 0 && s.sinceGrant > 10000 && !s.tees.some((l) => /no viewer pose|no-headset/.test(l)), JSON.stringify({ presenting: s.presenting, ended: s.ended, sinceGrant: s.sinceGrant, tees: s.tees }));
  },
  async A6(row) {   // IWER's Quest 3 UA: Quest Browser's default, desktop mode
    const { pg, state, teed, close } = await entry('layerquest', { fakeProj: true });
    await until('A6: the fake was called', () => pg.evaluate(() => window.__P.projCalls > 0), { ms: 30000, step: 250 }).catch(() => {});
    await teed('the layer line', /: layer|LAYER/);
    const s = await state(); await close();
    row('A6 control + standalone: on a Quest UA three keeps its projection layer and calls the fake (so A2 is not vacuous)', s.projCalls > 0 && s.tees.some((l) => /layer projection \(standalone headset\)/.test(l)), JSON.stringify({ ...s, tees: s.tees }));
  },
  async B(row) {   // a slow, poseless start is not "no headset"
    const { pg, state, teed, close } = await entry('slow', { holdMs: 400, withholdMs: 12000 });
    await until('B: a posed frame after the 12 s withhold, or the session ended', () => pg.evaluate(() => window.__P.poses > 3 || window.__P.ended > 0), { ms: 90000, step: 500 }).catch(() => {});
    await teed('the entry compile line', /entry compile resolved/);
    const s = await state(); await close();
    console.log(`  · B: ${JSON.stringify({ ...s, tees: undefined })}\n      ${s.tees.join('\n      ')}`);
    row('B1 precondition: the frames crawled and the pose was withheld', s.nullPoses >= 3 && s.frames < 120, JSON.stringify({ frames: s.frames, nullPoses: s.nullPoses }));
    row('B2 the session was not ended for want of a pose', s.ended === 0 && !s.tees.some((l) => /no-headset|no viewer pose/.test(l)), JSON.stringify({ ended: s.ended, endAfter: s.endAfter, tees: s.tees }));
    row('B3 still presenting, with two eyes, once the pose came', s.presenting && s.eyes === 2 && s.poses > 0, JSON.stringify({ presenting: s.presenting, eyes: s.eyes, poses: s.poses }));
    row('B4 the entry compile waited for the pose: it ran with two eyes, not the empty camera of the poseless frames', s.tees.some((l) => /entry compile resolved .*eyes=2\)/.test(l)) && !s.tees.some((l) => /entry compile resolved .*eyes=0\)/.test(l)), s.tees.filter((l) => /entry compile/.test(l)).join(' | ') || 'no entry compile line');
  },
  async C(row) {   // a switched-off headset is still called
    const { pg, state, teed, close } = await entry('off', { withholdMs: 1e12 });
    await until('C: the session ended', () => pg.evaluate(() => window.__P.ended > 0), { ms: 60000, step: 500 }).catch(() => {});
    await teed('the leave', /no viewer pose|leave \(/);
    await until('C: the "no headset" toast', () => pg.evaluate(() => window.__P.toasts.some((t) => /no headset detected/.test(t.text))), { ms: 30000, step: 250 }).catch(() => {});
    const s = await state(); await close();
    console.log(`  · C: ${JSON.stringify({ ...s, tees: undefined })}\n      ${s.tees.join('\n      ')}`);
    row('C1 no pose ever: the session was ended, as no-headset', s.ended === 1 && s.poses === 0 && s.tees.some((l) => /leave \(no-headset\)|no viewer pose/.test(l)), JSON.stringify({ ended: s.ended, poses: s.poses, tees: s.tees }));
    const lv = leaveOf(s.tees);
    row('C2 …not before 10 s from the watch\'s arm, though ≥10 presenting frames came far sooner', lv && lv.s >= 10 && lv.frames >= 10 && s.frames >= 10, JSON.stringify({ leave: lv, frames: s.frames, endAfter: s.endAfter }));
    row('C3 …and the page says so: the "no headset detected" warning toast, raised once the leaving veil is gone (under it, nobody reads it)', s.toasts.some((t) => !t.veil && /\bwarn\b.*no headset detected — put it on \(or wake it\) and click the visor again/.test(t.text)), JSON.stringify(s.toasts));
  },
  async D(row) {   // the same, as a re-entry after a posed session
    const { pg, state, teed, close } = await entry('reoff', {});
    await until('D: the first session is posed', () => pg.evaluate(() => window.__P.poses > 3 && (globalThis.EW?.renderer?.xr?.getCamera()?.cameras ?? []).length === 2), { ms: 60000, step: 250 });
    await pg.evaluate(async () => { await window.__iwerDevice.activeSession?.end(); });
    await until('D: the first session ended', () => pg.evaluate(() => !globalThis.EW?.renderer?.xr?.isPresenting && window.__P.ended === 1), { ms: 30000, step: 250 });
    await pg.evaluate(async () => { (await import('/lib/base.js')).teeOnHide(); const P = window.__P; P.withholdMs = 1e12; P.poses = 0; P.nullPoses = 0; P.tEnd = 0; P.tees.length = 0; });
    await until('D: the visor is back', () => pg.evaluate(() => { const b = document.querySelector('#xrbtn'); return !!b && getComputedStyle(b).display !== 'none'; }), { ms: 30000, step: 250 });
    await pg.evaluate(() => document.querySelector('#xrbtn').click());
    await until('D: a second session granted', () => pg.evaluate(() => window.__P.grants === 2), { ms: 60000, step: 250 });
    await until('D: the second session ended', () => pg.evaluate(() => window.__P.ended === 2), { ms: 120000, step: 500 }).catch(() => {});
    await teed('the leave', /no viewer pose #2 /);
    const s = await state(); await close();
    console.log(`  · D: ${JSON.stringify({ ...s, tees: undefined })}\n      ${s.tees.join('\n      ')}`);
    const lv = leaveOf(s.tees, 2);
    row('D1 a re-entry with no pose is still called no-headset by the client (the last session\'s eyes are not a pose), ≥10 s after its arm', s.grants === 2 && s.ended === 2 && s.poses === 0 && lv && lv.s >= 10 && s.tees.some((l) => /no viewer pose #2 /.test(l)), JSON.stringify({ grants: s.grants, ended: s.ended, poses: s.poses, leave: lv, endAfter: s.endAfter, eyes: s.eyes, tees: s.tees }));
  },
  async E(row) {   // a session that delivers no frames at all
    const { pg, state, teed, close } = await entry('noframes', { dropFrames: true, withholdMs: 1e12 });
    await until('E: the session ended', () => pg.evaluate(() => window.__P.ended > 0), { ms: 60000, step: 500 }).catch(() => {});
    await teed('the leave', /no viewer pose|leave \(/);
    const s = await state(); await close();
    console.log(`  · E: ${JSON.stringify({ ...s, tees: undefined })}\n      ${s.tees.join('\n      ')}`);
    row('E1 no frames ever: the session is still ended as no-headset', s.frames === 0 && s.ended === 1 && s.tees.some((l) => /no viewer pose|leave \(no-headset\)/.test(l)), JSON.stringify({ frames: s.frames, ended: s.ended, tees: s.tees }));
    const lv = leaveOf(s.tees);
    row('E2 …by the backstop, not before 25 s from the watch\'s arm', lv && lv.s >= 25 && s.tees.some((l) => /frames stalled/.test(l)), JSON.stringify({ leave: lv, endAfter: s.endAfter, tees: s.tees }));
  },
  async F(row) {   // a hidden session's poseless frames don't count
    const { pg, state, teed, close } = await entry('hidden', { withholdMs: 1e12, hiddenMs: 11000 });
    await until('F: hidden, then visible', () => pg.evaluate(() => window.__P.tVisible > 0 || window.__P.ended > 0), { ms: 90000, step: 250 }).catch(() => {});
    const mid = await state();
    await until('F: the session ended', () => pg.evaluate(() => window.__P.ended > 0), { ms: 60000, step: 500 }).catch(() => {});
    await teed('the leave', /no viewer pose|leave \(/);
    const s = await state(); await close();
    console.log(`  · F: ${JSON.stringify({ ...s, tees: undefined, toasts: undefined })}\n      ${s.tees.join('\n      ')}`);
    row("F1 a session hidden while its poseless frames added up to 11 s (counted, they would have left): still presenting when it becomes visible", mid.visibleAfter > 0 && mid.hiddenPoseless >= 11000 && mid.ended === 0, JSON.stringify({ visibleAfter: mid.visibleAfter, hiddenPoseless: mid.hiddenPoseless, ended: mid.ended, frames: mid.frames }));
    const lv = leaveOf(s.tees);
    row('F2 …then it leaves as no-headset, ≥10 s after it became visible (less one 250 ms frame: IWER applies the state a frame late), by the frames, not the backstop', s.ended === 1 && lv && s.endAfter - s.visibleAfter >= 9750 && !s.tees.some((l) => /frames stalled/.test(l)), JSON.stringify({ leave: lv, endAfter: s.endAfter, visibleAfter: s.visibleAfter, tees: s.tees }));
  },
};

try {
  const runs = Object.entries(cases).map(([name, fn]) => { const rows = []; return { name, rows, run: fn((n, ok, x = '') => rows.push([n, ok, x])) }; });
  const h1Run = h1();
  const settled = await Promise.allSettled(runs.map((r) => r.run));
  runs.forEach((r, i) => { for (const [n, ok, x] of r.rows) check(n, ok, x);
    if (settled[i].status === 'rejected') check(`${r.name} ran to its end`, false, String(settled[i].reason?.stack ?? settled[i].reason).slice(0, 500)); });
  for (const [n, ok, x] of await h1Run) check(n, ok, x);
} finally {
  try { await browser.close(); } catch {}
  try { await world?.close(); } catch {}
}
done();

// ── H1: the harness explains a page that can't boot (runs on a no-WebGL Windows host too) ──
async function h1() {
  const nb = await launchBrowser({ args: ['--disable-webgl'], viewport: { width: 320, height: 180 } }); let err = null;
  try { const pg = await nb.page(); await iwerInit(pg, { cloud: 'off' }); await pg.goto(`${world.origin}/?world=staging&name=xrnogl&key=${world.key}&xr=1`, { waitUntil: 'domcontentloaded', timeout: 60000 });
    await visorShown(pg, { timeout: 120000 }); } catch (e) { err = e; } finally { try { await nb.browser.close(); } catch {} }
  // the null-context message comes only from visorShown's own check, not from its timeout ("never shown")
  return [['H1 no WebGL: visorShown fails on the null context, not at its timeout, and names it', !!err && /WebGL 2 context is null/.test(err.message) && !/never shown/.test(err.message), String(err?.message ?? err).slice(0, 300)],
    // a live server's join key rides the page's query: a failure printed into CI output must not carry it
    ['H1b …and its diagnostic names the page without its query (the join key)', !!err && /"url":"http[^"?]*"/.test(err.message) && !/[?&]key=/.test(err.message), String(err?.message ?? err).match(/"url":"[^"]*"/)?.[0] ?? 'no url']];
}
