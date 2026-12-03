// bun test/client/xr-headset-entry-probe.mjs — the Windows Chrome headset entry, emulated, through the real visor and the
// real enterVR (IWER, headless). test/client/xr-headset-entry-test.mjs drives the seams; this binds xr.js's calls to them.
//   A  IWER's XRWebGLBinding gains a fake createProjectionLayer (it throws when called), and the page a Windows Chrome UA:
//      Chrome on Windows exposes the method and never grants 'layers'. A session without 'layers' must get the classic
//      XRWebGLLayer and never call it, and stay presenting past 10 s once posed. A6 is the control and the standalone
//      rule: on IWER's own Quest UA three must call the fake (a standalone headset keeps its layer).
//   B  ~2.5 frames a second and no viewer pose for 12 s after the grant (a crawling start): still presenting, with eyes,
//      once the pose comes; the entry compile waits for the pose (B4: eyes=2 on its line). Each frame counts ≤250 ms, so
//      12 s at ≤2.5 fps is ≤7.5 s of poseless time (at 3.3 fps it would reach 10 s: B sits under that, with margin).
//   C, D, E, F time the leave by the client's own line (seconds from the watch's arm), not from the grant.
//   C  no pose ever (a switched-off headset): the session is ended, not before 10 s, and the "no headset" toast shows.
//   D  C as a re-entry: a posed session, exit, then a second with no pose. three keeps the first session's eyes, so a
//      check reading them as the pose never calls it (main has that hole too).
//   E  a granted session whose frames never come: the wall-clock backstop ends it, after ≥25 s.
//   F  C with the session hidden for its first 15 s (someone still at the monitor): no leave while hidden; it leaves
//      ≥10 s after it became visible. IWER keeps drawing a hidden session's frames, so only the visibility holds it.
//   H1 the harness: on a browser without WebGL, visorShown fails fast and says why, rather than waiting out its timeout.
// A blank page with no WebGL 2 context: on Windows (windows-latest's known gap) every row is n/a, with the reason; on
// Linux and macOS, which have one, it is a FAIL, so losing WebGL there can't pass the gate silently.
// Red on eb67608e6: A (three calls createProjectionLayer), B and C (the 2.5 s timer ends the session), D (never left), E2.
// Usage: BUN_RUNTIME_TRANSPILER_CACHE_PATH=0 bun test/client/xr-headset-entry-probe.mjs [origin]
import { launchBrowser, ownedWorld, checker, iwerInit, visorShown, noWebGL2 } from '../harness/probe-harness.mjs';
import { until, pause } from '../gate/wait.ts';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const { check, na, done } = checker();
// the WebGL rows, read off this file's own check() calls, so a row added later is in the n/a list too (H0, H1: the harness's)
const ROWS = [...readFileSync(fileURLToPath(import.meta.url), 'utf8').matchAll(/\bcheck\((['"])([A-G]\d+)\b/g)].map((m) => m[2]);
const { browser, page } = await launchBrowser();
let world = null;
try {
  const why = await noWebGL2(page);
  if (why && process.platform === 'win32') {   // windows-latest's gap: the WebGL rows can't run; H1, the harness's own row, still does
    for (const r of ROWS) na(`${r} (the WebGL XR entry)`, `${why}: an ?xr=1 boot forces WebGL, so nothing here can run`);
    console.log(`OPTIONAL xr-headset-entry-probe: ${ROWS.length} WebGL rows n/a: ${why}`);   // run.ts lists it under "optional, not run"
    await browser.close(); world = await ownedWorld({ live: process.argv[2] ?? null });
    try { await h1(); } finally { try { await world.close(); } catch {} }
    done(` (${why})`);
  }
  check('H0 precondition: this host gives a page the WebGL 2 context an ?xr=1 boot forces', !why, why);
  if (why) { await browser.close(); done(); }
  world = await ownedWorld({ live: process.argv[2] ?? null });
} catch (e) { try { await browser.close(); } catch {} throw e; }

// instrumentation before boot: the fake binding method (three reads it when the renderer is built), and a wrapped
// requestSession that can slow the session's frames and withhold its viewer pose
const rig = ({ fakeProj, holdMs, withholdMs, ua, dropFrames, hideMs }) => {
  if (ua) Object.defineProperty(navigator, 'userAgent', { value: ua, configurable: true });   // after IWER's own (iwerInit runs first)
  if (fakeProj && globalThis.XRWebGLBinding) {
    XRWebGLBinding.prototype.createProjectionLayer = function () { window.__P.projCalls++; throw new Error('fake createProjectionLayer: not drawable'); };
  }
  const P = window.__P = { withholdMs, projCalls: 0, grants: 0, features: null, frames: 0, nullPoses: 0, poses: 0, tGrant: 0, tEnd: 0, ended: 0, lastT: -1, tees: [], toasts: [], tVisible: 0 };
  // every toast the page shows, as it is added (a toast lives 8 s; the probe reads it after the leave)
  addEventListener('DOMContentLoaded', () => { const box = document.getElementById('toasts'); if (box) new MutationObserver((ms) => { for (const m of ms) for (const n of m.addedNodes) P.toasts.push(`${n.className}: ${n.textContent}`.slice(0, 200)); }).observe(box, { childList: true }); });
  { const f = window.fetch.bind(window); window.fetch = (u, o) => { try { if (String(u).includes('/clientlog') && typeof o?.body === 'string') for (const l of o.body.split('\n')) if (/\[xr\] (enter #\d+: layer|enter #\d+: LAYER|no viewer pose|leave \(|entry compile resolved)/.test(l)) P.tees.push(l.slice(0, 200)); } catch {} return f(u, o); }; }
  const real = navigator.xr.requestSession.bind(navigator.xr);
  navigator.xr.requestSession = async (...a) => {
    const s = await real(...a);
    P.grants++; P.tGrant = performance.now(); P.features = [...(s.enabledFeatures ?? [])]; P.session = s;
    if (hideMs) { window.__iwerDevice.updateVisibilityState('hidden');   // applied on IWER's next frame
      setTimeout(() => { window.__iwerDevice.updateVisibilityState('visible'); P.tVisible = performance.now(); }, hideMs); }
    s.addEventListener('end', () => { P.ended++; P.tEnd = performance.now(); });
    const sRaf = s.requestAnimationFrame.bind(s);
    s.requestAnimationFrame = (cb) => (dropFrames ? 0 : sRaf((t, fr) => {
      if (t !== P.lastT) { P.lastT = t; P.frames++; const until = performance.now() + holdMs; while (performance.now() < until) { /* a crawling frame */ } }
      if (fr && !fr.__w) { fr.__w = true; const gvp = fr.getViewerPose.bind(fr);
        fr.getViewerPose = (sp) => { if (performance.now() - P.tGrant < P.withholdMs) { P.nullPoses++; return null; } P.poses++; return gvp(sp); }; }
      return cb(t, fr);
    }));
    return s;
  };
};

// the client's own leave line: `no viewer pose #N after F presenting frames / S s` (S from when the watch was armed)
const leaveOf = (tees, n = '\\d+') => { const re = new RegExp(`no viewer pose #${n} after (\\d+) presenting frames / ([\\d.]+) s`); for (const l of tees) { const m = l.match(re); if (m) return { frames: +m[1], s: +m[2] }; } return null; };
const WIN = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Safari/537.36';
async function entry(tag, { query = '', fakeProj = false, holdMs = 0, withholdMs = 0, ua = null, dropFrames = false, hideMs = 0 }) {
  const pg = await page();
  await iwerInit(pg);
  await pg.addInitScript(rig, { fakeProj, holdMs, withholdMs, ua, dropFrames, hideMs });
  const errs = []; pg.on('pageerror', (e) => errs.push(String(e)));
  await pg.goto(`${world.origin}/?world=staging&name=xr${tag}&key=${world.key}&xr=1${query}`, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await visorShown(pg, { timeout: 240000 });
  await pg.evaluate(() => document.querySelector('#xrbtn').click());
  await until(`${tag}: a session granted`, () => pg.evaluate(() => window.__P.grants > 0), { ms: 60000, step: 250 });
  const state = () => pg.evaluate(() => { const P = window.__P, xr = globalThis.EW?.renderer?.xr;
    return { grants: P.grants, features: P.features, projCalls: P.projCalls, frames: P.frames, nullPoses: P.nullPoses, poses: P.poses, ended: P.ended,
      presenting: !!xr?.isPresenting, eyes: (xr?.getCamera()?.cameras ?? []).length,
      baseLayer: !!P.session?.renderState?.baseLayer, glBaseLayer: !!xr?._glBaseLayer, glProjLayer: !!xr?._glProjLayer,
      sinceGrant: Math.round(performance.now() - P.tGrant), endAfter: P.tEnd ? Math.round(P.tEnd - P.tGrant) : null,
      visibleAfter: P.tVisible ? Math.round(P.tVisible - P.tGrant) : null, vis: P.session?.visibilityState ?? null,
      tees: P.tees, toasts: P.toasts }; });
  const close = async () => { try { await pg.close(); } catch {} };
  return { pg, state, errs, close };
}

try {
  // ── A: the layer follows the grant ──
  { const { pg, state, close } = await entry('layer', { fakeProj: true, ua: WIN });
    await until('A: presenting with posed frames, or the fake was called', () => pg.evaluate(() => (globalThis.EW?.renderer?.xr?.isPresenting && window.__P.poses > 3) || window.__P.projCalls > 0), { ms: 60000, step: 250 }).catch(() => {});
    await until('A: past 10 s since the grant', () => pg.evaluate(() => performance.now() - window.__P.tGrant > 12000 || window.__P.ended > 0), { ms: 60000, step: 500 }).catch(() => {});
    await until('A: the layer line was teed (batched every 10 s)', () => pg.evaluate(() => window.__P.tees.some((l) => /: layer|LAYER/.test(l))), { ms: 30000, step: 500 }).catch(() => {});
    const s = await state();
    console.log(`  · A: ${JSON.stringify({ ...s, tees: undefined })}\n      ${s.tees.join('\n      ')}`);
    check("A1 precondition: the session was granted without 'layers'", s.grants === 1 && Array.isArray(s.features) && !s.features.includes('layers'), JSON.stringify(s.features));
    check('A2 createProjectionLayer was never called', s.projCalls === 0, `calls=${s.projCalls}`);
    check('A3 three drew through the classic XRWebGLLayer (renderState.baseLayer, no projection layer)', s.baseLayer && s.glBaseLayer && !s.glProjLayer, JSON.stringify({ baseLayer: s.baseLayer, glBaseLayer: s.glBaseLayer, glProjLayer: s.glProjLayer }));
    check('A4 presenting, with two eyes', s.presenting && s.eyes === 2, JSON.stringify({ presenting: s.presenting, eyes: s.eyes }));
    check("A5 the entry says which layer and why", s.tees.some((l) => /layer base \(desktop, 'layers' not granted\)/.test(l)), s.tees.join(' | '));
    check('A7 posed, past 10 s: still presenting (the pose is what the watch reads)', s.presenting && s.ended === 0 && s.sinceGrant > 10000 && !s.tees.some((l) => /no viewer pose|no-headset/.test(l)), JSON.stringify({ presenting: s.presenting, ended: s.ended, sinceGrant: s.sinceGrant, tees: s.tees }));
    await close(); }
  { const { pg, state, close } = await entry('layerquest', { fakeProj: true });   // IWER's Quest 3 UA: Quest Browser's default, desktop mode
    await until('A6: the fake was called', () => pg.evaluate(() => window.__P.projCalls > 0), { ms: 30000, step: 250 }).catch(() => {});
    await until('A6: the layer line was teed', () => pg.evaluate(() => window.__P.tees.some((l) => /: layer|LAYER/.test(l))), { ms: 30000, step: 500 }).catch(() => {});
    const s = await state();
    check('A6 control + standalone: on a Quest UA three keeps its projection layer and calls the fake (so A2 is not vacuous)', s.projCalls > 0 && s.tees.some((l) => /layer projection \(standalone headset\)/.test(l)), JSON.stringify({ ...s, tees: s.tees }));
    await close(); }

  // ── B: a slow, poseless start is not "no headset" ──
  { const { pg, state, close } = await entry('slow', { holdMs: 400, withholdMs: 12000 });
    await pause('B: past the 12 s pose withhold, which is the point of the case', 12500);
    await until('B: a posed frame after the withhold, or the session ended', () => pg.evaluate(() => window.__P.poses > 3 || window.__P.ended > 0), { ms: 60000, step: 500 }).catch(() => {});
    await until('B: the entry compile line was teed (batched every 10 s)', () => pg.evaluate(() => window.__P.tees.some((l) => /entry compile resolved/.test(l))), { ms: 60000, step: 500 }).catch(() => {});
    const s = await state();
    console.log(`  · B: ${JSON.stringify({ ...s, tees: undefined })}\n      ${s.tees.join('\n      ')}`);
    check('B1 precondition: the frames crawled and the pose was withheld', s.nullPoses >= 3 && s.frames < 120, JSON.stringify({ frames: s.frames, nullPoses: s.nullPoses }));
    check('B2 the session was not ended for want of a pose', s.ended === 0 && !s.tees.some((l) => /no-headset|no viewer pose/.test(l)), JSON.stringify({ ended: s.ended, endAfter: s.endAfter, tees: s.tees }));
    check('B3 still presenting, with two eyes, once the pose came', s.presenting && s.eyes === 2 && s.poses > 0, JSON.stringify({ presenting: s.presenting, eyes: s.eyes, poses: s.poses }));
    check('B4 the entry compile waited for the pose: it ran with two eyes, not the empty camera of the poseless frames', s.tees.some((l) => /entry compile resolved .*eyes=2\)/.test(l)) && !s.tees.some((l) => /entry compile resolved .*eyes=0\)/.test(l)), s.tees.filter((l) => /entry compile/.test(l)).join(' | ') || 'no entry compile line');
    await close(); }

  // ── C: a switched-off headset is still called ──
  { const { pg, state, close } = await entry('off', { withholdMs: 1e12 });
    await until('C: the session ended', () => pg.evaluate(() => window.__P.ended > 0), { ms: 60000, step: 500 }).catch(() => {});
    await until('C: the leave was teed (batched every 10 s)', () => pg.evaluate(() => window.__P.tees.some((l) => /no viewer pose|leave \(/.test(l))), { ms: 30000, step: 500 }).catch(() => {});
    const s = await state();
    console.log(`  · C: ${JSON.stringify({ ...s, tees: undefined })}\n      ${s.tees.join('\n      ')}`);
    check('C1 no pose ever: the session was ended, as no-headset', s.ended === 1 && s.poses === 0 && s.tees.some((l) => /leave \(no-headset\)|no viewer pose/.test(l)), JSON.stringify({ ended: s.ended, poses: s.poses, tees: s.tees }));
    const lv = leaveOf(s.tees);
    check('C2 …not before 10 s from the watch\'s arm, though ≥10 presenting frames came far sooner', lv && lv.s >= 10 && lv.frames >= 10 && s.frames >= 10, JSON.stringify({ leave: lv, frames: s.frames, endAfter: s.endAfter }));
    check('C3 …and the page says so: the "no headset detected" warning toast', s.toasts.some((t) => /\bwarn\b.*no headset detected — put it on \(or wake it\) and click the visor again/.test(t)), JSON.stringify(s.toasts));
    await close(); }

  // ── D: the same, as a re-entry after a posed session ──
  { const { pg, state, close } = await entry('reoff', {});
    await until('D: the first session is posed', () => pg.evaluate(() => window.__P.poses > 3 && (globalThis.EW?.renderer?.xr?.getCamera()?.cameras ?? []).length === 2), { ms: 60000, step: 250 });
    await pg.evaluate(async () => { await window.__iwerDevice.activeSession?.end(); });
    await until('D: the first session ended', () => pg.evaluate(() => !globalThis.EW?.renderer?.xr?.isPresenting && window.__P.ended === 1), { ms: 30000, step: 250 });
    await pg.evaluate(() => { const P = window.__P; P.withholdMs = 1e12; P.poses = 0; P.nullPoses = 0; P.tEnd = 0; P.tees.length = 0; });
    await until('D: the visor is back', () => pg.evaluate(() => { const b = document.querySelector('#xrbtn'); return !!b && getComputedStyle(b).display !== 'none'; }), { ms: 30000, step: 250 });
    await pg.evaluate(() => document.querySelector('#xrbtn').click());
    await until('D: a second session granted', () => pg.evaluate(() => window.__P.grants === 2), { ms: 60000, step: 250 });
    await until('D: the second session ended', () => pg.evaluate(() => window.__P.ended === 2), { ms: 120000, step: 500 }).catch(() => {});   // headless, the leave has come at ~55 s
    await until('D: the leave was teed (batched every 10 s)', () => pg.evaluate(() => window.__P.tees.some((l) => /no viewer pose|leave \(/.test(l))), { ms: 30000, step: 500 }).catch(() => {});
    const s = await state();
    console.log(`  · D: ${JSON.stringify({ ...s, tees: undefined })}\n      ${s.tees.join('\n      ')}`);
    const lv = leaveOf(s.tees, 2);   // session 1's lines can still arrive after the clear (the 10 s batched flush)
    check('D1 a re-entry with no pose is still called no-headset by the client (the last session\'s eyes are not a pose), ≥10 s after its arm', s.grants === 2 && s.ended === 2 && s.poses === 0 && lv && lv.s >= 10 && s.tees.some((l) => /no viewer pose #2 /.test(l)), JSON.stringify({ grants: s.grants, ended: s.ended, poses: s.poses, leave: lv, endAfter: s.endAfter, eyes: s.eyes, tees: s.tees }));
    await close(); }

  // ── E: a session that delivers no frames at all ──
  { const { pg, state, close } = await entry('noframes', { dropFrames: true, withholdMs: 1e12 });
    await until('E: the session ended', () => pg.evaluate(() => window.__P.ended > 0), { ms: 60000, step: 500 }).catch(() => {});
    await until('E: the leave was teed', () => pg.evaluate(() => window.__P.tees.some((l) => /no viewer pose|leave \(/.test(l))), { ms: 30000, step: 500 }).catch(() => {});
    const s = await state();
    console.log(`  · E: ${JSON.stringify({ ...s, tees: undefined })}\n      ${s.tees.join('\n      ')}`);
    check('E1 no frames ever: the session is still ended as no-headset', s.frames === 0 && s.ended === 1 && s.tees.some((l) => /no viewer pose|leave \(no-headset\)/.test(l)), JSON.stringify({ frames: s.frames, ended: s.ended, tees: s.tees }));
    const lv = leaveOf(s.tees);
    check('E2 …by the backstop, not before 25 s from the watch\'s arm', lv && lv.s >= 25 && s.tees.some((l) => /frames stalled/.test(l)), JSON.stringify({ leave: lv, endAfter: s.endAfter, tees: s.tees }));
    await close(); }

  // ── F: a hidden session's poseless frames don't count ──
  { const { pg, state, close } = await entry('hidden', { withholdMs: 1e12, hideMs: 15000 });
    await until('F: hidden, then visible', () => pg.evaluate(() => window.__P.tVisible > 0 || window.__P.ended > 0), { ms: 60000, step: 500 }).catch(() => {});
    const mid = await state();
    await until('F: the session ended', () => pg.evaluate(() => window.__P.ended > 0), { ms: 60000, step: 500 }).catch(() => {});
    await until('F: the leave was teed', () => pg.evaluate(() => window.__P.tees.some((l) => /no viewer pose|leave \(/.test(l))), { ms: 30000, step: 500 }).catch(() => {});
    const s = await state();
    console.log(`  · F: ${JSON.stringify({ ...s, tees: undefined, toasts: undefined })}\n      ${s.tees.join('\n      ')}`);
    check("F1 a session hidden for its first 15 s, frames coming and no pose: still presenting when it becomes visible", mid.visibleAfter >= 15000 && mid.ended === 0 && mid.frames >= 60, JSON.stringify({ visibleAfter: mid.visibleAfter, ended: mid.ended, frames: mid.frames, sinceGrant: mid.sinceGrant }));
    const lv = leaveOf(s.tees);
    check('F2 …then it leaves as no-headset, ≥10 s after it became visible (≥24 s from the arm: IWER applies the hidden state a frame late), by the frames, not the backstop', s.ended === 1 && lv && lv.s >= 24 && !s.tees.some((l) => /frames stalled/.test(l)), JSON.stringify({ leave: lv, endAfter: s.endAfter, visibleAfter: s.visibleAfter, tees: s.tees }));
    await close(); }

  await h1();
} finally {
  try { await browser.close(); } catch {}
  try { await world?.close(); } catch {}
}
done();

// ── H1: the harness explains a page that can't boot (runs on a no-WebGL Windows host too) ──
async function h1() {
  { const nb = await launchBrowser({ args: ['--disable-webgl'] }); let err = null; const t0 = Date.now();
    try { const pg = await nb.page(); await iwerInit(pg); await pg.goto(`${world.origin}/?world=staging&name=xrnogl&key=${world.key}&xr=1`, { waitUntil: 'domcontentloaded', timeout: 60000 });
      await visorShown(pg, { timeout: 120000 }); } catch (e) { err = e; }
    const s = Math.round((Date.now() - t0) / 1000);
    check('H1 no WebGL: visorShown fails fast (not at its 120 s timeout) and names the null context', !!err && s < 90 && /WebGL 2 context is null/.test(err.message), { s, err: String(err?.message ?? err).slice(0, 300) });
    try { await nb.browser.close(); } catch {} }
}
