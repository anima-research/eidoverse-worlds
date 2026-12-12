// The XR pixel-ratio guard (client/lib/xr/xrpixelratio.js, applied by core.js) — #32 split vision.
// While presenting, setPixelRatio is DEFERRED (the renderer keeps the XR layer's 1); not presenting, it
// applies untouched; the deferred value is handed back exactly once (a request equal to the ratio in force clears it).
import { guardPixelRatioInXR } from '../../client/lib/xr/xrpixelratio.js';
import { XR_RES_SCALES } from '../../client/lib/xr/xr-prefs.js';
import { suite } from "../gate/suite.ts";
const S = suite("xrpixelratio");
const check = (name, ok, note) => S.check(name, ok, note);

class FakeRenderer {
  constructor() { this._pr = 1; this.calls = []; this.xr = { isPresenting: false }; }
  setPixelRatio(v = 1) { this.calls.push(v); this._pr = v; }
  getPixelRatio() { return this._pr; }
}
console.log('XR PIXEL-RATIO GUARD');
const r = new FakeRenderer();
const g = guardPixelRatioInXR(r);
check('installs and returns a handle', !!g && typeof g.takeDeferred === 'function');
check('installs once (a second call is refused)', guardPixelRatioInXR(r) === null);
check('refuses no renderer', guardPixelRatioInXR(null) === null);

r.setPixelRatio(1.5);
check('not presenting: applies untouched', r.getPixelRatio() === 1.5 && r.calls.at(-1) === 1.5);
r.setPixelRatio();
check('not presenting: the default argument still means 1', r.getPixelRatio() === 1);

r.xr.isPresenting = true;
const before = r.calls.length;
r.setPixelRatio(0.75);   // the governor's first shed on a dpr-1 monitor: the #32 value
check('presenting: the renderer is NOT touched (the eyes keep ratio 1)', r.getPixelRatio() === 1 && r.calls.length === before, `pr=${r.getPixelRatio()}`);
check('presenting: the value is deferred', g.deferred === 0.75);
r.setPixelRatio(0.875);  // the governor's restore step, also a corrupting value
check('presenting: the LAST ask wins', g.deferred === 0.875 && r.getPixelRatio() === 1);

r.xr.isPresenting = false;
check('takeDeferred hands the value back once', g.takeDeferred() === 0.875 && g.takeDeferred() === null);
// ROUND TRIP (review round 1, finding 5): mid-session the ratio reads XR's pinned value; a caller that saves and
// restores it (getPixelRatio → setPixelRatio) must not become the exit value — on a HiDPI desktop that handed the
// screen back at 1 instead of 2.
r.xr.isPresenting = true;                     // a fresh session (the case above already exited)
r.setPixelRatio(0.875);                       // a real request
r.setPixelRatio(r.getPixelRatio());           // …then a save/restore round trip of the pinned value
check('presenting: a write of the pinned value after a request CLEARS it (back where it was found)', g.deferred === null, g.deferred);
g.takeDeferred();
r.setPixelRatio(r.getPixelRatio());
check('presenting: a round trip alone defers nothing (the exit falls back to the device ratio)', g.takeDeferred() === null);
// SAVE/CHANGE/RESTORE (review round 2): grassdiag.js saves the ratio (XR's pinned 1), sets saved*0.8, then restores
// saved. The restore must end the request — the exit must NOT hand back the diagnostic's 0.8.
{ const saved = r.getPixelRatio(); r.setPixelRatio(saved * 0.8); r.setPixelRatio(saved);
  check('presenting: save → change → restore leaves nothing requested (not the 0.8)', g.takeDeferred() === null); }
r.xr.isPresenting = false;
r.setPixelRatio(2);
check('after exit: applies again', r.getPixelRatio() === 2);

const r2 = new FakeRenderer(); r2.xr = undefined; guardPixelRatioInXR(r2); r2.setPixelRatio(1.25);
check('a renderer without xr applies (never throws)', r2.getPixelRatio() === 1.25);

// Settings › VR › resolution's factors (was xr-session's X2: a table needs no headset; X1 and X3 read the row and the session)
console.log('\nXR RESOLUTION FACTORS');
const WANT = [['auto', 1], ['85', 0.85], ['70', 0.7], ['50', 0.5]];   // the spec's factors, not the table under test
check('every choice is a row of XR_RES_SCALES: auto 1, 85 0.85, 70 0.7, 50 0.5, and nothing else',
  Object.keys(XR_RES_SCALES).length === WANT.length && WANT.every(([k, v]) => XR_RES_SCALES[k] === v), JSON.stringify(XR_RES_SCALES));

S.done();
