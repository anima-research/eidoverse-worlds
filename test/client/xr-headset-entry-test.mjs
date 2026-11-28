// bun test/client/xr-headset-entry-test.mjs — the two entry seams a Windows Chrome headset needs, executed:
//   xr-layer-choice.js: three's projection layer only when the session was granted 'layers', else the classic XRWebGLLayer
//   xr-pose-watch.js:   "no headset" only after ≥10 s AND ≥60 presenting frames without a viewer pose
// plus the wiring in xr.js (source-checked; test/client/xr-headset-entry-probe.mjs binds it in a browser) and three's
// use of the private field the layer choice writes.
//
// Mutations that must turn a named row red:
//   `can && granted` → `can`                         → L2
//   the typeof guard dropped                           → L6
//   `original.has(xr)` re-reads every call             → L4
//   `seen < frames ||` dropped                         → P2
//   `now - t0 < ms ||` dropped                         → P3
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { chooseXRLayer, layerOverride } from '../../client/lib/xr/xr-layer-choice.js';
import { makePoseWatch, poseWaitFrames, POSE_WAIT_MS, POSE_WAIT_FRAMES } from '../../client/lib/xr/xr-pose-watch.js';
import { suite } from '../gate/suite.ts';

const S = suite('xr-headset-entry');
const check = (n, ok, extra) => S.check(n, ok, extra);
const sess = (...f) => ({ enabledFeatures: ['viewer', 'local', ...f] });

// ---- the layer, from the grant ----
{ const xr = { _supportsLayers: true };   // Chrome on Windows: createProjectionLayer exposed, 'layers' never granted
  const c = chooseXRLayer(xr, { session: sess('local-floor'), webgl: true });
  check("L1 'layers' not granted, createProjectionLayer exposed: the classic layer", c.layer === 'base' && xr._supportsLayers === false, c);
  const g = chooseXRLayer(xr, { session: sess('layers'), webgl: true });
  check("L2 'layers' granted: three's projection layer (the field restored to what three computed)", g.layer === 'projection' && xr._supportsLayers === true, g); }
{ const xr = { _supportsLayers: false };  // a browser with no createProjectionLayer
  const c = chooseXRLayer(xr, { session: sess('layers'), webgl: true });
  check("L3 'layers' granted but no createProjectionLayer: still the classic layer", c.layer === 'base' && xr._supportsLayers === false, c); }
{ const xr = { _supportsLayers: true };
  chooseXRLayer(xr, { session: sess(), webgl: true });   // writes false
  const g = chooseXRLayer(xr, { session: sess('layers'), webgl: true });
  check('L4 the browser\'s answer is remembered from the first session, not re-read from our own write', g.layer === 'projection' && xr._supportsLayers === true, g); }
{ const xr = { _supportsLayers: true };
  const b = chooseXRLayer(xr, { session: sess('layers'), webgl: true, override: 'base' });
  const p = chooseXRLayer(xr, { session: sess(), webgl: true, override: 'projection' });
  check('L5 ?xrlayer=base / ?xrlayer=projection override the grant both ways', b.layer === 'base' && p.layer === 'projection' && xr._supportsLayers === true, [b, p]);
  check('L5b ?xrlayer= takes only base|projection', layerOverride('base') === 'base' && layerOverride('projection') === 'projection' && layerOverride('proj') === null && layerOverride(null) === null); }
{ let threw = null;
  try { chooseXRLayer({ _supportsLayersRenamed: true }, { session: sess(), webgl: true }); } catch (e) { threw = e; }
  check('L6 three without a boolean _supportsLayers: a loud throw, not a silent no-op', threw instanceof Error && /_supportsLayers/.test(threw.message), String(threw)); }
{ const xr = { _supportsLayers: true };
  const c = chooseXRLayer(xr, { session: sess('webgpu'), webgl: false });
  check('L7 a WebGPU session is left alone (projection-only)', c.layer === 'untouched' && xr._supportsLayers === true, c); }

// ---- the headset-off check ----
{ const w = makePoseWatch({ t0: 0 }); let v = 'wait';
  for (let i = 1; i <= 40 && v === 'wait'; i++) v = w.tick(false, i * 300);   // Chrome on Windows: ~3 fps, 12 s, no pose
  check('P1 a slow poseless start (40 frames over 12 s) is not called "no headset"', v === 'wait', { v, frames: w.frames });
  check('P1b the first pose retires the watch', w.tick(true, 12300) === 'posed' && w.tick(false, 99999) === 'posed'); }
{ const w = makePoseWatch({ t0: 0 }); let v = 'wait', n = 0;
  while (v === 'wait' && n < 10000) { n++; v = w.tick(false, n * 300); }
  check('P2 at 3 fps it leaves at the 60th frame (18 s), not at 10 s', v === 'leave' && n === POSE_WAIT_FRAMES, { n }); }
{ const w = makePoseWatch({ t0: 0 }); let v = 'wait', n = 0;
  while (v === 'wait' && n < 10000) { n++; v = w.tick(false, n * 1000 / 90); }
  check('P3 at 90 fps it leaves at 10 s, not at the 60th frame', v === 'leave' && n * 1000 / 90 >= POSE_WAIT_MS && n < POSE_WAIT_MS * 90 / 1000 + 2, { n });
  check('P4 the verdict is given once', w.tick(false, 1e6) === 'done'); }
{ const w = makePoseWatch({ t0: 0, frames: 0 }); let left = false;
  for (let i = 1; i <= 5000; i++) if (w.tick(false, i * 100) === 'leave') left = true;
  check('P5 ?posewait=0 never leaves', !left); }
check('P6 ?posewait= parses whole numbers ≥ 0, else the default', poseWaitFrames('10') === 10 && poseWaitFrames('0') === 0 && poseWaitFrames(null) === 60 && poseWaitFrames('') === 60 && poseWaitFrames('-3') === 60 && poseWaitFrames('2.5') === 60 && poseWaitFrames('x') === 60);

// ---- the wiring in xr.js (bound in a browser by xr-headset-entry-probe.mjs) ----
const xrSrc = readFileSync(fileURLToPath(new URL('../../client/lib/xr/xr.js', import.meta.url)), 'utf8');
{ const choose = xrSrc.indexOf('chooseXRLayer(renderer.xr'), set = xrSrc.indexOf('await renderer.xr.setSession(session)');
  check('W1 xr.js chooses the layer before setSession', choose > 0 && set > choose, { choose, set }); }
check('W2 no wall-clock headset-off timer left in xr.js', !/setTimeout\([\s\S]{0,400}no-headset/.test(xrSrc) && !/\}, 2500\)/.test(xrSrc));
{ const u = xrSrc.indexOf('export function updateXR('), t = xrSrc.indexOf('poseWatch?.tick(', u);
  check('W3 updateXR ticks the pose watch per presenting frame', u > 0 && t > u && t - u < 1500, { u, t }); }
{ const set = xrSrc.indexOf('await renderer.xr.setSession(session)'), clear = xrSrc.indexOf('renderer.xr.getCamera().cameras.length = 0', set), arm = xrSrc.indexOf('poseWatch = makePoseWatch(', set);
  check("W4 each entry drops the last session's eyes before arming the watch (three keeps them; probe D)", set > 0 && clear > set && arm > clear, { set, clear, arm }); }

// ---- three still reads the field we write (a bump that kept the name but stopped reading it would pass L6) ----
const three = readFileSync(fileURLToPath(new URL('../../client/node_modules/three/build/three.webgpu.js', import.meta.url)), 'utf8');
{ const reads = three.split('this._supportsLayers === true').length - 1;
  const at = three.indexOf('} else if ( this._supportsLayers === true ) {'), proj = three.indexOf('createProjectionLayer(', at);
  check('T1 three.webgpu.js chooses createProjectionLayer on _supportsLayers (setSession and per frame)', reads >= 2 && at > 0 && proj > at && proj - at < 2500, { reads, at, proj }); }

S.done();
