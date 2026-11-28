// bun test/client/xr-headset-entry-probe.mjs — the Windows Chrome headset entry, emulated, through the real visor and the
// real enterVR (IWER, headless). test/client/xr-headset-entry-test.mjs drives the seams; this binds xr.js's calls to them.
//   A  IWER's XRWebGLBinding gains a fake createProjectionLayer, as Chrome on Windows exposes one while never granting
//      'layers'. A session without 'layers' must get the classic XRWebGLLayer and never call it. The ?xrlayer=projection
//      page is the control: there three must call the fake, or A proves nothing.
//   B  ~3 frames a second and no viewer pose for 12 s after the grant (Chrome on Windows before the first pose): still
//      presenting, with eyes, once the pose comes.
//   C  no pose ever (a switched-off headset), ?posewait=10: the session is ended, and not before 10 s.
//   D  C as a re-entry: a posed session, exit, then a second with no pose. three keeps the first session's eyes, so a
//      check reading them as the pose never calls it (main has that hole too).
// Red on eb67608e6: A (three calls createProjectionLayer), B and C (the 2.5 s timer ends the session), D (never left).
// Usage: BUN_RUNTIME_TRANSPILER_CACHE_PATH=0 bun test/client/xr-headset-entry-probe.mjs [origin]
import { launchBrowser, ownedWorld, checker, iwerInit, visorShown } from '../harness/probe-harness.mjs';
import { until, pause } from '../gate/wait.ts';

const { check, done } = checker();
const world = await ownedWorld({ live: process.argv[2] ?? null });
const { browser, page } = await launchBrowser();

// instrumentation before boot: the fake binding method (three reads it when the renderer is built), and a wrapped
// requestSession that can slow the session's frames and withhold its viewer pose
const rig = ({ fakeProj, holdMs, withholdMs }) => {
  if (fakeProj && globalThis.XRWebGLBinding) {
    XRWebGLBinding.prototype.createProjectionLayer = function () { window.__P.projCalls++; throw new Error('fake createProjectionLayer: not drawable'); };
  }
  const P = window.__P = { withholdMs, projCalls: 0, grants: 0, features: null, frames: 0, nullPoses: 0, poses: 0, tGrant: 0, tEnd: 0, ended: 0, lastT: -1, tees: [] };
  { const f = window.fetch.bind(window); window.fetch = (u, o) => { try { if (String(u).includes('/clientlog') && typeof o?.body === 'string') for (const l of o.body.split('\n')) if (/\[xr\] (enter #\d+: layer|enter #\d+: LAYER|no viewer pose|leave \()/.test(l)) P.tees.push(l.slice(0, 200)); } catch {} return f(u, o); }; }
  const real = navigator.xr.requestSession.bind(navigator.xr);
  navigator.xr.requestSession = async (...a) => {
    const s = await real(...a);
    P.grants++; P.tGrant = performance.now(); P.features = [...(s.enabledFeatures ?? [])]; P.session = s;
    s.addEventListener('end', () => { P.ended++; P.tEnd = performance.now(); });
    const sRaf = s.requestAnimationFrame.bind(s);
    s.requestAnimationFrame = (cb) => sRaf((t, fr) => {
      if (t !== P.lastT) { P.lastT = t; P.frames++; const until = performance.now() + holdMs; while (performance.now() < until) { /* a crawling frame */ } }
      if (fr && !fr.__w) { fr.__w = true; const gvp = fr.getViewerPose.bind(fr);
        fr.getViewerPose = (sp) => { if (performance.now() - P.tGrant < P.withholdMs) { P.nullPoses++; return null; } P.poses++; return gvp(sp); }; }
      return cb(t, fr);
    });
    return s;
  };
};

async function entry(tag, { query = '', fakeProj = false, holdMs = 0, withholdMs = 0 }) {
  const pg = await page();
  await iwerInit(pg);
  await pg.addInitScript(rig, { fakeProj, holdMs, withholdMs });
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
  return { pg, state, errs };
}

try {
  // ── A: the layer follows the grant ──
  { const { pg, state } = await entry('layer', { fakeProj: true });
    await until('A: presenting with posed frames, or the fake was called', () => pg.evaluate(() => (globalThis.EW?.renderer?.xr?.isPresenting && window.__P.poses > 3) || window.__P.projCalls > 0), { ms: 60000, step: 250 }).catch(() => {});
    await until('A: the layer line was teed (batched every 10 s)', () => pg.evaluate(() => window.__P.tees.some((l) => /: layer|LAYER/.test(l))), { ms: 30000, step: 500 }).catch(() => {});
    const s = await state();
    console.log(`  · A: ${JSON.stringify({ ...s, tees: undefined })}\n      ${s.tees.join('\n      ')}`);
    check("A1 precondition: the session was granted without 'layers'", s.grants === 1 && Array.isArray(s.features) && !s.features.includes('layers'), JSON.stringify(s.features));
    check('A2 createProjectionLayer was never called', s.projCalls === 0, `calls=${s.projCalls}`);
    check('A3 three drew through the classic XRWebGLLayer (renderState.baseLayer, no projection layer)', s.baseLayer && s.glBaseLayer && !s.glProjLayer, JSON.stringify({ baseLayer: s.baseLayer, glBaseLayer: s.glBaseLayer, glProjLayer: s.glProjLayer }));
    check('A4 presenting, with two eyes', s.presenting && s.eyes === 2, JSON.stringify({ presenting: s.presenting, eyes: s.eyes }));
    check("A5 the entry says which layer and why", s.tees.some((l) => /layer base \('layers' not granted\)/.test(l)), s.tees.join(' | '));
    await pg.close(); }
  { const { pg, state } = await entry('layerctl', { fakeProj: true, query: '&xrlayer=projection' });
    await until('A control: the fake was called', () => pg.evaluate(() => window.__P.projCalls > 0), { ms: 30000, step: 250 }).catch(() => {});
    const s = await state();
    check('A6 control: with ?xrlayer=projection three calls the fake (so A2 is not vacuous)', s.projCalls > 0, JSON.stringify({ ...s, tees: undefined }));
    await pg.close(); }

  // ── B: a slow, poseless start is not "no headset" ──
  { const { pg, state } = await entry('slow', { holdMs: 300, withholdMs: 12000 });
    await pause('B: past the 12 s pose withhold, which is the point of the case', 12500);
    await until('B: a posed frame after the withhold, or the session ended', () => pg.evaluate(() => window.__P.poses > 3 || window.__P.ended > 0), { ms: 60000, step: 500 }).catch(() => {});
    const s = await state();
    console.log(`  · B: ${JSON.stringify({ ...s, tees: undefined })}\n      ${s.tees.join('\n      ')}`);
    check('B1 precondition: the frames crawled and the pose was withheld', s.nullPoses >= 3 && s.frames < 120, JSON.stringify({ frames: s.frames, nullPoses: s.nullPoses }));
    check('B2 the session was not ended for want of a pose', s.ended === 0 && !s.tees.some((l) => /no-headset|no viewer pose/.test(l)), JSON.stringify({ ended: s.ended, endAfter: s.endAfter, tees: s.tees }));
    check('B3 still presenting, with two eyes, once the pose came', s.presenting && s.eyes === 2 && s.poses > 0, JSON.stringify({ presenting: s.presenting, eyes: s.eyes, poses: s.poses }));
    await pg.close(); }

  // ── C: a switched-off headset is still called ──
  { const { pg, state } = await entry('off', { withholdMs: 1e12, query: '&posewait=10' });
    await until('C: the session ended', () => pg.evaluate(() => window.__P.ended > 0), { ms: 60000, step: 500 }).catch(() => {});
    await until('C: the leave was teed (batched every 10 s)', () => pg.evaluate(() => window.__P.tees.some((l) => /no viewer pose|leave \(/.test(l))), { ms: 30000, step: 500 }).catch(() => {});
    const s = await state();
    console.log(`  · C: ${JSON.stringify({ ...s, tees: undefined })}\n      ${s.tees.join('\n      ')}`);
    check('C1 no pose ever: the session was ended, as no-headset', s.ended === 1 && s.poses === 0 && s.tees.some((l) => /leave \(no-headset\)|no viewer pose/.test(l)), JSON.stringify({ ended: s.ended, poses: s.poses, tees: s.tees }));
    check('C2 …not before 10 s, though ?posewait=10 frames came far sooner', s.endAfter >= 10000 && s.nullPoses >= 10, JSON.stringify({ endAfter: s.endAfter, nullPoses: s.nullPoses }));
    await pg.close(); }

  // ── D: the same, as a re-entry after a posed session ──
  { const { pg, state } = await entry('reoff', { query: '&posewait=10' });
    await until('D: the first session is posed', () => pg.evaluate(() => window.__P.poses > 3 && (globalThis.EW?.renderer?.xr?.getCamera()?.cameras ?? []).length === 2), { ms: 60000, step: 250 });
    await pg.evaluate(async () => { await window.__iwerDevice.activeSession?.end(); });
    await until('D: the first session ended', () => pg.evaluate(() => !globalThis.EW?.renderer?.xr?.isPresenting && window.__P.ended === 1), { ms: 30000, step: 250 });
    await pg.evaluate(() => { const P = window.__P; P.withholdMs = 1e12; P.poses = 0; P.nullPoses = 0; P.tEnd = 0; P.tees.length = 0; });
    await until('D: the visor is back', () => pg.evaluate(() => { const b = document.querySelector('#xrbtn'); return !!b && getComputedStyle(b).display !== 'none'; }), { ms: 30000, step: 250 });
    await pg.evaluate(() => document.querySelector('#xrbtn').click());
    await until('D: a second session granted', () => pg.evaluate(() => window.__P.grants === 2), { ms: 60000, step: 250 });
    await until('D: the second session ended', () => pg.evaluate(() => window.__P.ended === 2), { ms: 40000, step: 500 }).catch(() => {});
    const s = await state();
    console.log(`  · D: ${JSON.stringify({ ...s, tees: undefined })}\n      ${s.tees.join('\n      ')}`);
    check('D1 a re-entry with no pose is still called no-headset (the last session\'s eyes are not a pose)', s.grants === 2 && s.ended === 2 && s.poses === 0 && s.endAfter >= 10000, JSON.stringify({ grants: s.grants, ended: s.ended, poses: s.poses, endAfter: s.endAfter, eyes: s.eyes }));
    await pg.close(); }
} finally {
  try { await browser.close(); } catch {}
  try { await world.close(); } catch {}
}
done();
