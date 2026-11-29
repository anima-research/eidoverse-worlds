// bun test/client/xr-headset-entry-probe.mjs — the Windows Chrome headset entry, emulated, through the real visor and the
// real enterVR (IWER, headless). test/client/xr-headset-entry-test.mjs drives the seams; this binds xr.js's calls to them.
//   A  IWER's XRWebGLBinding gains a fake createProjectionLayer (it throws when called), and the page a Windows Chrome UA:
//      Chrome on Windows exposes the method and never grants 'layers'. A session without 'layers' must get the classic
//      XRWebGLLayer and never call it, and with ?posewait=5 stay presenting past 10 s once posed. A6 is the control and
//      the standalone rule: on IWER's own Quest UA three must call the fake (a standalone headset keeps its layer).
//   B  ~3 frames a second and no viewer pose for 12 s after the grant (Chrome on Windows before the first pose): still
//      presenting, with eyes, once the pose comes; the entry compile waits for the pose (B4: eyes=2 on its line).
//   C, D, E time the leave by the client's own line (seconds from the watch's arm), not from the grant.
//   C  no pose ever (a switched-off headset), ?posewait=10: the session is ended, and not before 10 s.
//   D  C as a re-entry: a posed session, exit, then a second with no pose. three keeps the first session's eyes, so a
//      check reading them as the pose never calls it (main has that hole too).
//   E  a granted session whose frames never come: the wall-clock backstop ends it, after ≥25 s.
// Red on eb67608e6: A (three calls createProjectionLayer), B and C (the 2.5 s timer ends the session), D (never left), E2.
// Each case gets its own browser (native Windows froze a second page's xrCompatible context; see `open` below).
// Usage: BUN_RUNTIME_TRANSPILER_CACHE_PATH=0 bun test/client/xr-headset-entry-probe.mjs [origin]
import { launchBrowser, ownedWorld, checker, iwerInit, visorShown } from '../harness/probe-harness.mjs';
import { until, pause } from '../gate/wait.ts';

const { check, done } = checker();
const world = await ownedWorld({ live: process.argv[2] ?? null });
// one browser per case: on native Windows Chrome a second page in a browser whose earlier page presented froze in the
// client's synchronous getContext('webgl2', { xrCompatible: true }) (core.js) for >10 min (Cyllene, 11-28; fine with
// &xrctx=0 or as the browser's first page). A fresh browser is also what a real entry gets.
let open = null;

// instrumentation before boot: the fake binding method (three reads it when the renderer is built), and a wrapped
// requestSession that can slow the session's frames and withhold its viewer pose
const rig = ({ fakeProj, holdMs, withholdMs, ua, dropFrames }) => {
  if (ua) Object.defineProperty(navigator, 'userAgent', { value: ua, configurable: true });   // after IWER's own (iwerInit runs first)
  if (fakeProj && globalThis.XRWebGLBinding) {
    XRWebGLBinding.prototype.createProjectionLayer = function () { window.__P.projCalls++; throw new Error('fake createProjectionLayer: not drawable'); };
  }
  const P = window.__P = { withholdMs, projCalls: 0, grants: 0, features: null, frames: 0, nullPoses: 0, poses: 0, tGrant: 0, tEnd: 0, ended: 0, lastT: -1, tees: [] };
  { const f = window.fetch.bind(window); window.fetch = (u, o) => { try { if (String(u).includes('/clientlog') && typeof o?.body === 'string') for (const l of o.body.split('\n')) if (/\[xr\] (enter #\d+: layer|enter #\d+: LAYER|no viewer pose|leave \(|entry compile resolved)/.test(l)) P.tees.push(l.slice(0, 200)); } catch {} return f(u, o); }; }
  const real = navigator.xr.requestSession.bind(navigator.xr);
  navigator.xr.requestSession = async (...a) => {
    const s = await real(...a);
    P.grants++; P.tGrant = performance.now(); P.features = [...(s.enabledFeatures ?? [])]; P.session = s;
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
async function entry(tag, { query = '', fakeProj = false, holdMs = 0, withholdMs = 0, ua = null, dropFrames = false }) {
  const b = open = await launchBrowser(); const pg = await b.page();
  await iwerInit(pg);
  await pg.addInitScript(rig, { fakeProj, holdMs, withholdMs, ua, dropFrames });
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
      tees: P.tees }; });
  const done = async () => { open = null; try { await pg.close(); } catch {} try { await b.browser.close(); } catch {} };
  return { pg, state, errs, done };
}

try {
  // ── A: the layer follows the grant ──
  { const { pg, state, done } = await entry('layer', { fakeProj: true, ua: WIN, query: '&posewait=5' });
    await until('A: presenting with posed frames, or the fake was called', () => pg.evaluate(() => (globalThis.EW?.renderer?.xr?.isPresenting && window.__P.poses > 3) || window.__P.projCalls > 0), { ms: 60000, step: 250 }).catch(() => {});
    await until('A: past 10 s since the grant (posewait=5 frames came long ago)', () => pg.evaluate(() => performance.now() - window.__P.tGrant > 12000 || window.__P.ended > 0), { ms: 60000, step: 500 }).catch(() => {});
    await until('A: the layer line was teed (batched every 10 s)', () => pg.evaluate(() => window.__P.tees.some((l) => /: layer|LAYER/.test(l))), { ms: 30000, step: 500 }).catch(() => {});
    const s = await state();
    console.log(`  · A: ${JSON.stringify({ ...s, tees: undefined })}\n      ${s.tees.join('\n      ')}`);
    check("A1 precondition: the session was granted without 'layers'", s.grants === 1 && Array.isArray(s.features) && !s.features.includes('layers'), JSON.stringify(s.features));
    check('A2 createProjectionLayer was never called', s.projCalls === 0, `calls=${s.projCalls}`);
    check('A3 three drew through the classic XRWebGLLayer (renderState.baseLayer, no projection layer)', s.baseLayer && s.glBaseLayer && !s.glProjLayer, JSON.stringify({ baseLayer: s.baseLayer, glBaseLayer: s.glBaseLayer, glProjLayer: s.glProjLayer }));
    check('A4 presenting, with two eyes', s.presenting && s.eyes === 2, JSON.stringify({ presenting: s.presenting, eyes: s.eyes }));
    check("A5 the entry says which layer and why", s.tees.some((l) => /layer base \(desktop, 'layers' not granted\)/.test(l)), s.tees.join(' | '));
    check('A7 posed, ?posewait=5, past 10 s: still presenting (the pose is what the watch reads)', s.presenting && s.ended === 0 && s.sinceGrant > 10000 && !s.tees.some((l) => /no viewer pose|no-headset/.test(l)), JSON.stringify({ presenting: s.presenting, ended: s.ended, sinceGrant: s.sinceGrant, tees: s.tees }));
    await done(); }
  { const { pg, state, done } = await entry('layerquest', { fakeProj: true });   // IWER's Quest 3 UA: Quest Browser's default, desktop mode
    await until('A6: the fake was called', () => pg.evaluate(() => window.__P.projCalls > 0), { ms: 30000, step: 250 }).catch(() => {});
    await until('A6: the layer line was teed', () => pg.evaluate(() => window.__P.tees.some((l) => /: layer|LAYER/.test(l))), { ms: 30000, step: 500 }).catch(() => {});
    const s = await state();
    check('A6 control + standalone: on a Quest UA three keeps its projection layer and calls the fake (so A2 is not vacuous)', s.projCalls > 0 && s.tees.some((l) => /layer projection \(standalone headset\)/.test(l)), JSON.stringify({ ...s, tees: s.tees }));
    await done(); }

  // ── B: a slow, poseless start is not "no headset" ──
  { const { pg, state, done } = await entry('slow', { holdMs: 300, withholdMs: 12000 });
    await pause('B: past the 12 s pose withhold, which is the point of the case', 12500);
    await until('B: a posed frame after the withhold, or the session ended', () => pg.evaluate(() => window.__P.poses > 3 || window.__P.ended > 0), { ms: 60000, step: 500 }).catch(() => {});
    await until('B: the entry compile line was teed (batched every 10 s)', () => pg.evaluate(() => window.__P.tees.some((l) => /entry compile resolved/.test(l))), { ms: 60000, step: 500 }).catch(() => {});
    const s = await state();
    console.log(`  · B: ${JSON.stringify({ ...s, tees: undefined })}\n      ${s.tees.join('\n      ')}`);
    check('B1 precondition: the frames crawled and the pose was withheld', s.nullPoses >= 3 && s.frames < 120, JSON.stringify({ frames: s.frames, nullPoses: s.nullPoses }));
    check('B2 the session was not ended for want of a pose', s.ended === 0 && !s.tees.some((l) => /no-headset|no viewer pose/.test(l)), JSON.stringify({ ended: s.ended, endAfter: s.endAfter, tees: s.tees }));
    check('B3 still presenting, with two eyes, once the pose came', s.presenting && s.eyes === 2 && s.poses > 0, JSON.stringify({ presenting: s.presenting, eyes: s.eyes, poses: s.poses }));
    check('B4 the entry compile waited for the pose: it ran with two eyes, not the empty camera of the poseless frames', s.tees.some((l) => /entry compile resolved .*eyes=2\)/.test(l)) && !s.tees.some((l) => /entry compile resolved .*eyes=0\)/.test(l)), s.tees.filter((l) => /entry compile/.test(l)).join(' | ') || 'no entry compile line');
    await done(); }

  // ── C: a switched-off headset is still called ──
  { const { pg, state, done } = await entry('off', { withholdMs: 1e12, query: '&posewait=10' });
    await until('C: the session ended', () => pg.evaluate(() => window.__P.ended > 0), { ms: 60000, step: 500 }).catch(() => {});
    await until('C: the leave was teed (batched every 10 s)', () => pg.evaluate(() => window.__P.tees.some((l) => /no viewer pose|leave \(/.test(l))), { ms: 30000, step: 500 }).catch(() => {});
    const s = await state();
    console.log(`  · C: ${JSON.stringify({ ...s, tees: undefined })}\n      ${s.tees.join('\n      ')}`);
    check('C1 no pose ever: the session was ended, as no-headset', s.ended === 1 && s.poses === 0 && s.tees.some((l) => /leave \(no-headset\)|no viewer pose/.test(l)), JSON.stringify({ ended: s.ended, poses: s.poses, tees: s.tees }));
    const lv = leaveOf(s.tees);
    check('C2 …not before 10 s from the watch\'s arm, though ≥10 presenting frames came far sooner', lv && lv.s >= 10 && lv.frames >= 10 && s.frames >= 10, JSON.stringify({ leave: lv, frames: s.frames, endAfter: s.endAfter }));
    await done(); }

  // ── D: the same, as a re-entry after a posed session ──
  { const { pg, state, done } = await entry('reoff', { query: '&posewait=10' });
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
    await done(); }

  // ── E: a session that delivers no frames at all ──
  { const { pg, state, done } = await entry('noframes', { dropFrames: true, withholdMs: 1e12 });
    await until('E: the session ended', () => pg.evaluate(() => window.__P.ended > 0), { ms: 60000, step: 500 }).catch(() => {});
    await until('E: the leave was teed', () => pg.evaluate(() => window.__P.tees.some((l) => /no viewer pose|leave \(/.test(l))), { ms: 30000, step: 500 }).catch(() => {});
    const s = await state();
    console.log(`  · E: ${JSON.stringify({ ...s, tees: undefined })}\n      ${s.tees.join('\n      ')}`);
    check('E1 no frames ever: the session is still ended as no-headset', s.frames === 0 && s.ended === 1 && s.tees.some((l) => /no viewer pose|leave \(no-headset\)/.test(l)), JSON.stringify({ frames: s.frames, ended: s.ended, tees: s.tees }));
    const lv = leaveOf(s.tees);
    check('E2 …by the backstop, not before 25 s from the watch\'s arm', lv && lv.s >= 25 && s.tees.some((l) => /frames stalled/.test(l)), JSON.stringify({ leave: lv, endAfter: s.endAfter, tees: s.tees }));
    await done(); }
} finally {
  try { await open?.browser.close(); } catch {}
  try { await world.close(); } catch {}
}
done();
