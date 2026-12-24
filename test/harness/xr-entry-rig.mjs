// The emulated Windows Chrome headset entry the xr-headset-entry probe (test/client) and lab (test/labs) drive: a page of
// the real client in its own browser, IWER installed, and `rig` before boot.
import { launchBrowser, iwerInit, visorShown } from './probe-harness.mjs';
import { until } from '../gate/wait.ts';

// pages that flush their log lines on demand, from one address, pass /clientlog's 30 posts per 10 min (server/client-log.ts)
// and then hold their lines for the Retry-After: the owned world's env. 0 is no limit
export const UNMETERED_LOG = { CLIENTLOG_IP_PER_10MIN: '0', CLIENTLOG_SENDER_PER_10MIN: '0' };
// instrumentation before boot: the fake binding method (three reads it when the renderer is built), and a wrapped
// requestSession that can slow the session's frames, withhold its viewer pose and start it hidden
const rig = ({ fakeProj, holdMs, withholdMs, ua, dropFrames, hiddenMs }) => {
  if (ua) Object.defineProperty(navigator, 'userAgent', { value: ua, configurable: true });   // after IWER's own (iwerInit runs first)
  if (fakeProj && globalThis.XRWebGLBinding) {
    XRWebGLBinding.prototype.createProjectionLayer = function () { window.__P.projCalls++; throw new Error('fake createProjectionLayer: not drawable'); };
  }
  const P = window.__P = { withholdMs, projCalls: 0, grants: 0, features: null, frames: 0, nullPoses: 0, poses: 0, tGrant: 0, tEnd: 0, ended: 0, lastT: -1, lastAt: 0, tees: [], toasts: [], tVisible: 0, hiddenPoseless: 0 };
  // every toast the page shows, as it is added, and whether the leaving veil was up then (a toast lives 8 s)
  addEventListener('DOMContentLoaded', () => { const box = document.getElementById('toasts'); if (box) new MutationObserver((ms) => { for (const m of ms) for (const n of m.addedNodes) P.toasts.push({ text: `${n.className}: ${n.textContent}`.slice(0, 200), veil: !!document.querySelector('.xr-veil.on') }); }).observe(box, { childList: true }); });
  { const f = window.fetch.bind(window); window.fetch = (u, o) => { try { if (String(u).includes('/clientlog') && typeof o?.body === 'string') for (const l of o.body.split('\n')) if (/\[xr\] (enter #\d+: layer|enter #\d+: LAYER|no viewer pose|leave \(|entry compile resolved)/.test(l)) P.tees.push(l.slice(0, 200)); } catch {} return f(u, o); }; }
  const real = navigator.xr.requestSession.bind(navigator.xr);
  navigator.xr.requestSession = async (...a) => {
    const s = await real(...a);
    P.grants++; P.tGrant = performance.now(); P.features = [...(s.enabledFeatures ?? [])]; P.session = s;
    if (hiddenMs) window.__iwerDevice.updateVisibilityState('hidden');   // applied on IWER's next frame
    s.addEventListener('end', () => { P.ended++; P.tEnd = performance.now(); });
    const sRaf = s.requestAnimationFrame.bind(s);
    // a crawling start: each frame asked for holdMs after the one before (≤ 1000 / holdMs fps)
    const ask = (f) => (holdMs ? setTimeout(() => sRaf(f), holdMs) : sRaf(f));
    s.requestAnimationFrame = (cb) => (dropFrames ? 0 : ask((t, fr) => {
      if (t !== P.lastT) { P.lastT = t; P.frames++;
        // the poseless time these hidden frames would add if they counted (the watch's own 250 ms clamp): once it would
        // have left, the session becomes visible
        const now = performance.now();
        if (hiddenMs && !P.tVisible && s.visibilityState !== 'visible') { P.hiddenPoseless += Math.min(now - (P.lastAt || now), 250);
          if (P.hiddenPoseless >= hiddenMs) { window.__iwerDevice.updateVisibilityState('visible'); P.tVisible = now; } }
        P.lastAt = now; }
      if (fr && !fr.__w) { fr.__w = true; const gvp = fr.getViewerPose.bind(fr);
        fr.getViewerPose = (sp) => { if (performance.now() - P.tGrant < P.withholdMs) { P.nullPoses++; return null; } P.poses++; return gvp(sp); }; }
      return cb(t, fr);
    }));
    return s;
  };
};

// the client's own leave line: `no viewer pose #N after F presenting frames / S s` (S from when the watch was armed)
export const leaveOf = (tees, n = '\\d+') => { const re = new RegExp(`no viewer pose #${n} after (\\d+) presenting frames / ([\\d.]+) s`); for (const l of tees) { const m = l.match(re); if (m) return { frames: +m[1], s: +m[2] }; } return null; };
export const WIN = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Safari/537.36';
export async function entry(world, tag, { fakeProj = false, holdMs = 0, withholdMs = 0, ua = null, dropFrames = false, hiddenMs = 0 }) {
  const own = await launchBrowser({ viewport: { width: 320, height: 180 } });   // its own GPU process: one browser's pages share one, and their frames queue
  const pg = await own.page();
  await iwerInit(pg, { cloud: 'off' });   // no cloud bake: its shaders stall a software-rendered loop, and no row reads the sky
  await pg.addInitScript(rig, { fakeProj, holdMs, withholdMs, ua, dropFrames, hiddenMs });
  const errs = []; pg.on('pageerror', (e) => errs.push(String(e)));
  await pg.goto(`${world.origin}/?world=staging&name=xr${tag}&key=${world.key}&xr=1&xrres=0.2`, { waitUntil: 'domcontentloaded', timeout: 60000 });   // the XR framebuffer at its smallest: no row reads a pixel
  await visorShown(pg, { timeout: 240000 });
  await pg.evaluate(() => document.querySelector('#xrbtn').click());
  await until(`${tag}: a session granted`, () => pg.evaluate(() => window.__P.grants > 0), { ms: 60000, step: 250 });
  const state = () => pg.evaluate(() => { const P = window.__P, xr = globalThis.EW?.renderer?.xr;
    return { grants: P.grants, features: P.features, projCalls: P.projCalls, frames: P.frames, nullPoses: P.nullPoses, poses: P.poses, ended: P.ended,
      presenting: !!xr?.isPresenting, eyes: (xr?.getCamera()?.cameras ?? []).length,
      baseLayer: !!P.session?.renderState?.baseLayer, glBaseLayer: !!xr?._glBaseLayer, glProjLayer: !!xr?._glProjLayer,
      sinceGrant: Math.round(performance.now() - P.tGrant), endAfter: P.tEnd ? Math.round(P.tEnd - P.tGrant) : null,
      visibleAfter: P.tVisible ? Math.round(P.tVisible - P.tGrant) : null, hiddenPoseless: Math.round(P.hiddenPoseless), vis: P.session?.visibilityState ?? null,
      tees: P.tees, toasts: P.toasts }; });
  // the client batches its log lines (base.js tee, every 10 s): send the queue now, then look for `re` among them
  const teed = (what, re, ms = 30000) => until(`${tag}: ${what}`, () => pg.evaluate(async (src) => { (await import('/lib/base.js')).teeOnHide();
    return window.__P.tees.some((l) => new RegExp(src).test(l)); }, re.source), { ms, step: 250 }).catch(() => {});
  const close = async () => { try { await own.close(); } catch {} };
  return { pg, state, errs, teed, close };
}
