import { report, bus } from '../base.js';
import { renderer, XR_BOOT } from '../core.js';
import { BC } from '../debug/breadcrumbs.js';
import { perf } from './perf.js';
import { tick as budgetTick } from './frame-budget.js';
import { noteFrameInterval } from './display-refresh-rate.js';
globalThis.__perf = perf;

const systems = [];
let frameNo = 0;
let last = 0;
let frames = 0;
let fpsAt = 0;

/** Register a system. Order of registration = order of execution. */
export function registerSystem(name, tick, { every = 1 } = {}) {
  const s = { name, tick, every, enabled: true, ms: 0 };
  systems.push(s);
  return s;
}

export function setSystemEvery(name, every) {
  const s = systems.find((x) => x.name === name);
  if (s) s.every = Math.max(1, every | 0);
}
export function getSystemEvery(name) {
  return systems.find((x) => x.name === name)?.every ?? 1;
}
export function setSystemEnabled(name, on) {
  const s = systems.find((x) => x.name === name);
  if (s) s.enabled = !!on;
}

/** The bill: per-system rolling ms, stride, enablement. */
export const frameDebug = () => systems.map((s) => ({
  name: s.name, ms: +s.ms.toFixed(3), every: s.every, enabled: s.enabled,
}));

let windowWorst = 0;
let windowDoubled = 0;
let windowSpikes = 0;
function frame(now) {
  // The first tick after an XR session ends can arrive with a non-finite `now`; a NaN dt would poison the follow
  // camera forever. A frame with no clock is a resume.
  if (!Number.isFinite(now)) now = performance.now();
  budgetTick(now);
  let dtMs = now - last;
  if (!Number.isFinite(dtMs)) dtMs = 0;
  // A RESUME is not a frame: after a blurred XR session (dashboard, headset off) the first tick can carry a huge
  // negative dt. Negative or absurd deltas advance nothing.
  if (dtMs < 0 || dtMs > 2000) dtMs = 0;
  const dt = Math.min(0.1, dtMs / 1000);
  last = now;
  if (dtMs < 2000) {
    perf.ms += (dtMs - perf.ms) * 0.1;
    if (dtMs > windowWorst) windowWorst = dtMs;
    // §22p: pacing vs stutter. On a 60 Hz panel a sub-60 second MUST contain ~33 ms frames (vsync doubling): not a
    // hitch. doubled = waited one extra vsync; spikes = beyond any pacing explanation (>40 ms), the real events.
    if (dtMs > 40) windowSpikes++;
    else if (dtMs > 25) windowDoubled++;
    noteFrameInterval(dtMs, renderer.xr?.isPresenting);
  }
  const t = now / 1000;
  globalThis._sceneTime = t;

  for (const s of systems) {
    if (!s.enabled || (s.every > 1 && frameNo % s.every)) continue;
    BC(s.name);
    const t0 = performance.now();
    try { s.tick(dt, t, now); } catch (e) { report(`frame ${s.name}`, e); }
    s.ms += (performance.now() - t0 - s.ms) * 0.05;
  }
  frameNo++;
  perf.frameNo = frameNo;

  frames++;
  if (now - fpsAt > 1000) {
    perf.fps = frames;
    perf.worst = windowWorst;
    perf.doubled = windowDoubled;
    perf.spikes = windowSpikes;
    windowWorst = 0;
    windowDoubled = 0;
    windowSpikes = 0;
    frames = 0;
    fpsAt = now;
  }
  if (!onXRLoop) requestAnimationFrame(frame);
}

// Who drives the loop. An ?xr=1 boot hands frame to three's Animation and it stays there: XRManager.setSession SAVES the
// app loop and wraps it in _onAnimationFrame (the ONLY place the eye framebuffer is bound) on the session clock, and
// restores it on exit. So the hand-over happens BEFORE setSession (xr:loop fires just ahead of it): after it, bare
// frame overwrites three's wrapper and the XR cameras render into the canvas. Never re-arm window.rAF on exit (it
// would run twice).
let onXRLoop = XR_BOOT;
bus.on('xr:loop', () => { if (onXRLoop) return; onXRLoop = true; renderer.setAnimationLoop(frame); });
bus.on('xr:rearm', () => renderer.setAnimationLoop(frame));   // after-exit recovery: the loop three restarted never ticked (xr.js probe)

/** Start the loop. Called once from boot, AFTER identity resolves. */
export function startFrame() {
  last = performance.now();
  fpsAt = last;
  // In an XR session only session.requestAnimationFrame ticks; setAnimationLoop routes to whichever is live.
  if (XR_BOOT) renderer.setAnimationLoop(frame);
  else requestAnimationFrame(frame);
}
