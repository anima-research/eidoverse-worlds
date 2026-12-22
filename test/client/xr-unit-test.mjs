// test/client/xr-unit-test.mjs — pure XR unit contracts consolidated from xrshadow, xrpass, xrpixelratio, xrpointer,
// quadcolour, headset-seen, and xr-nullfb (runs in MAIN lane: zero Chromium / probe-harness imports).
//   BUN_RUNTIME_TRANSPILER_CACHE_PATH=0 bun test/client/xr-unit-test.mjs
import { readFileSync } from 'node:fs';
import * as THREE_WGPU from '../../client/node_modules/three/build/three.webgpu.js';
import * as THREE from '../../client/node_modules/three/build/three.module.js';
import { patchShadowNodeForXR } from '../../client/lib/xr/xrshadow.js';
import { separateXRPass, withXREyes } from '../../client/lib/xr/xrpass.js';
import { guardPixelRatioInXR } from '../../client/lib/xr/xrpixelratio.js';
import { XR_RES_SCALES } from '../../client/lib/xr/xr-prefs.js';
import * as P from '../../client/lib/xr/xrpointer.js';
import { gradeSRGB, GRADE_DEFAULT, GRADE_RANGE, loadGrade, LUMA, acesFilmicInverseJS } from '../../client/lib/xr/quadgrade.js';
import * as QG from '../../client/lib/xr/quadgrade.js';   // the other curves' twins (environment.tonemapMode), read by name so a missing one fails its rows, not the file
import { THREE_AGX, THREE_NEUTRAL, THREE_REINHARD_SHAPE, AGX_POLY_SIGNED, agxForward, neutralForward, reinhardForward, linearForward, eotf as EOTF, oetf as OETF } from './tonemap-forward.mjs';
  // three's forward, its numbers read out of the three the client serves (tonemap-forward.mjs)
import { headsetSeenAt, migrateHeadsetSeen, headsetSeenRecently, HEADSET_SEEN_TTL_MS } from '../../client/lib/xr/headset_seen.js';
import { tolerateNullXRFramebuffer } from '../../client/lib/xr/xr_nullfb.js';
import { suite } from '../gate/suite.ts';

const S = suite('xr-unit');
const check = (name, ok, note) => S.check(name, ok, note);

// ---- 1. XR shadow patch (client/lib/xr/xrshadow.js) ----
console.log('XR SHADOW PATCH');
{
  const seen = []; let throwNext = false;
  class FakeShadowNode { updateShadow(frame) { seen.push('xr=' + frame.renderer.xr.enabled); if (throwNext) { throwNext = false; throw new Error('pass lost'); } return 'shadowed'; } }
  const xr = { enabled: true, isPresenting: false };
  const frame = { renderer: { xr } };
  check('patches once, reports it', patchShadowNodeForXR(FakeShadowNode.prototype) === true && patchShadowNodeForXR(FakeShadowNode.prototype) === false);
  check('a prototype without updateShadow is left alone', patchShadowNodeForXR({}) === false && patchShadowNodeForXR(null) === false);
  const node = new FakeShadowNode();
  { seen.length = 0; const r = node.updateShadow(frame); check('not presenting: original runs with xr untouched', r === 'shadowed' && seen[0] === 'xr=true' && xr.enabled === true, seen.join()); }
  { xr.isPresenting = true; seen.length = 0; const r = node.updateShadow(frame); check('presenting: the shadow pass runs with xr OFF', r === 'shadowed' && seen[0] === 'xr=false', seen.join()); check('…and xr.enabled is restored after', xr.enabled === true); }
  { seen.length = 0; throwNext = true; let err = null; try { node.updateShadow(frame); } catch (e) { err = e; } check('a throwing pass still restores xr.enabled and propagates', err?.message === 'pass lost' && xr.enabled === true && seen[0] === 'xr=false'); }
  { xr.enabled = false; seen.length = 0; node.updateShadow(frame); check('an already-disabled xr stays disabled after', xr.enabled === false); }
}

// ---- 2. XR pass split & withXREyes (client/lib/xr/xrpass.js) ----
console.log('\nXR PASS SPLIT');
{
  class FakeObjects { constructor() { this.seen = []; } get(o, m, s, cam, l, rc, cc, passId) { this.seen.push(passId); if (o === 'rebuild' && this.seen.length === 1) return this.get('again', m, s, cam, l, rc, cc, passId); return passId; } }
  const objs = new FakeObjects(), r = { _objects: objs };
  check('installs', separateXRPass(r) === true);
  check('installs once; no renderer / no _objects → false', separateXRPass(r) === false && separateXRPass(null) === false && separateXRPass({}) === false);
  const mono = new THREE_WGPU.PerspectiveCamera(), empty = new THREE_WGPU.ArrayCamera(), stereo = new THREE_WGPU.ArrayCamera([new THREE_WGPU.PerspectiveCamera(), new THREE_WGPU.PerspectiveCamera()]);
  check('mono camera: passId untouched', objs.get(1, 1, 1, mono, 1, 1, 1, undefined) === undefined && objs.get(1, 1, 1, mono, 1, 1, 1, 'backSide') === 'backSide');
  check('zero-eye ArrayCamera: untouched (it renders the mono shader)', objs.get(1, 1, 1, empty, 1, 1, 1, null) === null);
  check('stereo: default pass → "xr"', objs.get(1, 1, 1, stereo, 1, 1, 1, null) === 'xr');
  check('stereo: backSide → "xr:backSide"', objs.get(1, 1, 1, stereo, 1, 1, 1, 'backSide') === 'xr:backSide');
  objs.seen.length = 0; objs.get('rebuild', 1, 1, stereo, 1, 1, 1, null);
  check("three's re-entrant rebuild keeps ONE prefix", objs.seen.join() === 'xr,xr', objs.seen.join());

  const eyeL = new THREE_WGPU.PerspectiveCamera(), eyeR = new THREE_WGPU.PerspectiveCamera(), xrCam = new THREE_WGPU.ArrayCamera();
  const fakeXR = { renderer: { xr: { isPresenting: false, getCamera: () => xrCam, _cameras: [eyeL, eyeR] } } };
  let seen = null;
  await withXREyes(fakeXR.renderer, async (cam) => { await null; seen = { same: cam === xrCam, eyes: cam.cameras.slice() }; });
  check('withXREyes: warms through three\'s own camera with its persistent eyes, held across an await', seen.same && seen.eyes[0] === eyeL && seen.eyes[1] === eyeR && seen.eyes.length === 2);
  check('withXREyes: hands the camera back with zero eyes (as before a session)', xrCam.cameras.length === 0);
  { await withXREyes(fakeXR.renderer, async () => { fakeXR.renderer.xr.isPresenting = true; xrCam.cameras.length = 0; xrCam.cameras.push(eyeL, eyeR); });
    check('withXREyes: a session that started meanwhile keeps its eyes', xrCam.cameras.length === 2); fakeXR.renderer.xr.isPresenting = false; }
  { let n = null; await withXREyes(fakeXR.renderer, async (cam) => { n = cam.cameras.length; }); check('withXREyes: eyes already there (in session) → used as they are, not doubled', n === 2 && xrCam.cameras.length === 2); xrCam.cameras.length = 0; }
  { xrCam.cameras.length = 0; fakeXR.renderer.xr.isPresenting = true; let ran = false;
    await withXREyes(fakeXR.renderer, async () => { ran = true; });
    check('withXREyes: presenting, no pose yet → no eyes pushed, the warm skipped (three fills them on the first pose)', xrCam.cameras.length === 0 && !ran, { eyes: xrCam.cameras.length, ran });
    fakeXR.renderer.xr.isPresenting = false; xrCam.cameras.length = 0; }
  { xrCam.cameras.length = 0;
    let releaseA, releaseB; const gateA = new Promise((r) => { releaseA = r; }), gateB = new Promise((r) => { releaseB = r; });
    let bLate = null;
    const a = withXREyes(fakeXR.renderer, async () => { await gateA; });
    const b = withXREyes(fakeXR.renderer, async (cam) => { await gateB; bLate = cam.cameras.length; });
    releaseA(); await a;
    const afterA = xrCam.cameras.length;
    releaseB(); await b;
    check('withXREyes: overlapping warms — the first to finish does NOT take the eyes from the one still running', afterA === 2 && bLate === 2, { afterA, bLate });
    check('withXREyes: …and the last one out hands the camera back with zero eyes', xrCam.cameras.length === 0, xrCam.cameras.length); }
  { let err = null; try { await withXREyes({ xr: { getCamera: () => xrCam, _cameras: [] } }, async () => {}); } catch (e) { err = e; } check('withXREyes: a three without the persistent eyes FAILS LOUDLY (no silent look-alike)', /persistent eyes/.test(err?.message ?? ''), String(err)); }
  { let err = null; try { await withXREyes(fakeXR.renderer, async () => { throw new Error('boom'); }); } catch (e) { err = e; } check('withXREyes: a throwing warm still hands the camera back and propagates', err?.message === 'boom' && xrCam.cameras.length === 0); }
}

// ---- 3. XR pixel-ratio guard & resolution factors (client/lib/xr/xrpixelratio.js) ----
console.log('\nXR PIXEL-RATIO GUARD');
{
  class FakeRenderer {
    constructor() { this._pr = 1; this.calls = []; this.xr = { isPresenting: false }; }
    setPixelRatio(v = 1) { this.calls.push(v); this._pr = v; }
    getPixelRatio() { return this._pr; }
  }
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
  r.setPixelRatio(0.75);
  check('presenting: the renderer is NOT touched (the eyes keep ratio 1)', r.getPixelRatio() === 1 && r.calls.length === before, `pr=${r.getPixelRatio()}`);
  check('presenting: the value is deferred', g.deferred === 0.75);
  r.setPixelRatio(0.875);
  check('presenting: the LAST ask wins', g.deferred === 0.875 && r.getPixelRatio() === 1);

  r.xr.isPresenting = false;
  check('takeDeferred hands the value back once', g.takeDeferred() === 0.875 && g.takeDeferred() === null);
  r.xr.isPresenting = true;
  r.setPixelRatio(0.875);
  r.setPixelRatio(r.getPixelRatio());
  check('presenting: a write of the pinned value after a request CLEARS it (back where it was found)', g.deferred === null, g.deferred);
  g.takeDeferred();
  r.setPixelRatio(r.getPixelRatio());
  check('presenting: a round trip alone defers nothing (the exit falls back to the device ratio)', g.takeDeferred() === null);
  { const saved = r.getPixelRatio(); r.setPixelRatio(saved * 0.8); r.setPixelRatio(saved);
    check('presenting: save → change → restore leaves nothing requested (not the 0.8)', g.takeDeferred() === null); }
  r.xr.isPresenting = false;
  r.setPixelRatio(2);
  check('after exit: applies again', r.getPixelRatio() === 2);

  const r2 = new FakeRenderer(); r2.xr = undefined; guardPixelRatioInXR(r2); r2.setPixelRatio(1.25);
  check('a renderer without xr applies (never throws)', r2.getPixelRatio() === 1.25);

  console.log('\nXR RESOLUTION FACTORS');
  const WANT = [['auto', 1], ['85', 0.85], ['70', 0.7], ['50', 0.5]];
  check('every choice is a row of XR_RES_SCALES: auto 1, 85 0.85, 70 0.7, 50 0.5, and nothing else',
    Object.keys(XR_RES_SCALES).length === WANT.length && WANT.every(([k, v]) => XR_RES_SCALES[k] === v), JSON.stringify(XR_RES_SCALES));
}

// ---- 4. VR pointer policy (client/lib/xr/xrpointer.js) ----
console.log('\nPOINTER LASER SETTING');
{
  check('three modes, contextual the default', P.POINTER_VIS_MODES.join() === 'always,never,contextual' && P.POINTER_VIS_DEFAULT === 'contextual');
  check('an unknown or missing stored value reads as contextual', P.pointerVisibilityMode('sparkly') === 'contextual' && P.pointerVisibilityMode(undefined) === 'contextual' && P.pointerVisibilityMode('never') === 'never');
  const cases = [{}, { target: true }, { grip: true }, { trig: true }, { target: true, grip: true, trig: true }];
  const row = (m) => cases.map((c) => +P.pointerVisible(m, c)).join('');
  check('contextual: hidden on nothing; shown on a target, with grip, with trigger', row('contextual') === '01111', row('contextual'));
  check('always: shown on nothing too', row('always') === '11111', row('always'));
  check('never: hidden even on a target with both buttons held', row('never') === '00000', row('never'));
  check('an unknown mode behaves as contextual', row('bogus') === row('contextual'));
  const w = (m) => [{}, { grip: true }, { trig: true }].map((c) => +P.looksAtWorld(m, c)).join('');
  check('the world is raycast only with a button held, or always in "always"', w('contextual') === '011' && w('never') === '011' && w('always') === '111', `${w('contextual')} ${w('never')} ${w('always')}`);

  console.log('\nRAY SMOOTHING');
  const pose = (yaw = 0, x = 0) => { const o = new THREE.Object3D(); o.position.set(x, 1.2, 0); o.quaternion.setFromAxisAngle(new THREE.Vector3(0, 1, 0), yaw); return o; };
  const yawOf = (o) => 2 * Math.atan2(o.quaternion.y, o.quaternion.w);
  { const out = pose(0.3, 0.2), st = { init: false };
    check('first frame snaps to the controller (no swoop in from the origin)', P.smoothPose(out, pose(0.05), 1 / 90, st) === 'snap' && Math.abs(yawOf(out) - 0.05) < 1e-9 && st.init); }
  { const at = (hz) => { const out = pose(0), st = { init: true }, to = pose(0.1); let t = 0; while (t + 1 / hz <= P.POINTER_TAU + 1e-9) { P.smoothPose(out, to, 1 / hz, st); t += 1 / hz; }
      return { got: yawOf(out) / 0.1, want: 1 - Math.exp(-t / P.POINTER_TAU) }; };
    const r = [72, 90, 120].map(at);
    check('a step closes 1 − e^(−t/τ) of the gap, whatever the frame rate', r.every((x) => Math.abs(x.got - x.want) < 0.01), JSON.stringify(r));
    const half = (hz) => { const out = pose(0), st = { init: true }, to = pose(0.1); for (let i = 0; i < hz * 0.06; i++) P.smoothPose(out, to, 1 / hz, st); return yawOf(out); };
    check('…the same place after 66.7 ms (4 steps at 60 Hz, 8 at 120 Hz; < 0.1 mrad apart)', Math.abs(half(60) - half(120)) < 1e-4, `${half(60)} vs ${half(120)}`);
    check('…and settled (< 1% left) within 150 ms (5 τ): short enough not to feel laggy', (() => { const out = pose(0), st = { init: true }, to = pose(0.1); for (let i = 0; i < 90 * 0.15; i++) P.smoothPose(out, to, 1 / 90, st); return Math.abs(yawOf(out) - 0.1) < 0.001; })());
    check('τ is tens of ms', P.POINTER_TAU >= 0.01 && P.POINTER_TAU <= 0.06, P.POINTER_TAU); }
  { const amp = (f) => { const A = 0.3 * Math.PI / 180, out = pose(0), st = { init: true }; let lo = 1, hi = -1;
      for (let i = 0; i < 90 * 3; i++) { const to = pose(A * Math.sin(2 * Math.PI * f * i / 90)); P.smoothPose(out, to, 1 / 90, st); if (i > 90) { const y = yawOf(out); lo = Math.min(lo, y); hi = Math.max(hi, y); } }
      return (hi - lo) / 2 / A; };
    console.log(`  ·     10 Hz → ${amp(10).toFixed(3)}, 1 Hz → ${amp(1).toFixed(3)}`);
    check('10 Hz tremor is damped to under 60% (the beam\'s far end shakes less)', amp(10) < 0.6, amp(10).toFixed(3));
    check('a 1 Hz deliberate motion keeps over 95% of its size', amp(1) > 0.95, amp(1).toFixed(3)); }
  { const out = pose(0), st = { init: true };
    check('a one-frame jump past the snap angle snaps (tracking came back, a recentre)', P.smoothPose(out, pose(P.POINTER_SNAP_RAD + 0.05), 1 / 90, st) === 'snap');
    check('…as does a jump past the snap distance', P.smoothPose(out, pose(P.POINTER_SNAP_RAD + 0.05, 0.8), 1 / 90, st) === 'snap');
    check('a zero or negative dt does not move it (a stalled frame)', (() => { const o = pose(0), s2 = { init: true }; P.smoothPose(o, pose(0.1), 0, s2); P.smoothPose(o, pose(0.1), -1, s2); return yawOf(o) === 0; })()); }

  console.log('\nSTICKINESS');
  { const A = { key: 'A' }, B = { key: 'B' }, A2 = { key: 'A', point: 2 };
    const t = (held, raw, ang) => { const r = P.stickStep(held, raw, ang); return `${r.held?.key ?? '-'}${r.bend ? '~' : ''}`; };
    check('nothing held, nothing under the ray: nothing', t(null, null, NaN) === '-');
    check('getting on: the target under the ray is taken, unbent', t(null, A, NaN) === 'A');
    check('on it: the fresh hit replaces the held one (its point follows the ray)', P.stickStep(A, A2, 0).held === A2 && !P.stickStep(A, A2, 0).bend);
    check('drift off onto nothing within the stay margin: held, ray bent onto it', t(A, null, P.STICK_STAY_RAD * 0.9) === 'A~');
    check('…past the stay margin: let go', t(A, null, P.STICK_STAY_RAD * 1.1) === '-');
    check('another target under the ray within the yield margin: still held (no flicker on a seam)', t(A, B, P.STICK_YIELD_RAD * 0.9) === 'A~');
    check('…past the yield margin: the new target takes over', t(A, B, P.STICK_YIELD_RAD * 1.1) === 'B');
    check('the held target gone (angle NaN): let go, or take what is under the ray', t(A, null, NaN) === '-' && t(A, B, NaN) === 'B');
    check('hysteresis: staying on is easier than getting on (yield < stay; plate get-on slack < stay)',
      P.STICK_YIELD_RAD < P.STICK_STAY_RAD && P.PLATE_GETON_RAD < P.STICK_STAY_RAD, JSON.stringify([P.PLATE_GETON_RAD, P.STICK_YIELD_RAD, P.STICK_STAY_RAD]));
    check('the stay margin is small: 1–2° (a hand that moves on is let go)', P.STICK_STAY_RAD > 0.015 && P.STICK_STAY_RAD < 0.035, P.STICK_STAY_RAD);
    check('plate get-on slack is the old 3 cm at 3 m', Math.abs(P.PLATE_GETON_RAD * 3 - 0.03) < 1e-9); }
  { const o = new THREE.Vector3(0, 1, 0), p = new THREE.Vector3(1, 2, -3), m = P.rayMatrixTo(new THREE.Matrix4(), o, p);
    const d = new THREE.Vector3(0, 0, -1).transformDirection(m), at = new THREE.Vector3().setFromMatrixPosition(m);
    check('a bent ray starts at the hand and points at the held point', at.distanceTo(o) < 1e-9 && d.angleTo(p.clone().sub(o)) < 1e-6);
    check('angleTo measures the drift', Math.abs(P.angleTo(o, new THREE.Vector3(0, 0, -1), new THREE.Vector3(Math.tan(0.02), 1, -1)) - 0.02) < 1e-9); }

  console.log('\nINTERACTABLE ENTITIES, THE DOT\'S SETTING');
  check('an entity with sockets (socket children, counted) or reactions is interactable; a plain one, empty bags, or none is not',
    P.interactable({}, 1) && P.interactable({ reactions: { push: {} } }) && !P.interactable({}) && !P.interactable({}, 0) && !P.interactable({ reactions: {} }) && !P.interactable({ motion: { type: 'spin' } }) && !P.interactable(undefined));
  const dv = (m) => [{}, { surface: true }, { target: true }, { target: true, surface: true }].map((c) => +P.dotVisible(m, c)).join('');
  check('dot contextual: only on a target (panel, name, interactable entity), not a plain surface', dv('contextual') === '0011', dv('contextual'));
  check('dot always: on any surface; never: nowhere; an unknown mode is contextual', dv('always') === '0111' && dv('never') === '0000' && dv('bogus') === dv('contextual'), `${dv('always')} ${dv('never')}`);
}

// ---- 5. VR panel grade & inverse ACES (client/lib/xr/quadgrade.js) ----
console.log('\nVR PANEL GRADE (pure)');
{
  const near = (a, b, e = 1e-9) => a.every((v, i) => Math.abs(v - b[i]) <= e);
  const luma = (c) => c[0] * LUMA[0] + c[1] * LUMA[1] + c[2] * LUMA[2];
  const brand = [0x8f / 255, 0xe8 / 255, 0xc8 / 255], panel = [5 / 255, 20 / 255, 20 / 255], grey = [0.3, 0.3, 0.3];
  const spread = (c) => Math.max(...c) - Math.min(...c);

  check('neutral (1, 1) is the identity', [brand, panel, grey, [0, 0, 0], [1, 1, 1]].every((c) => near(gradeSRGB(c, { saturation: 1, contrast: 1 }), c)));
  check('saturation leaves a grey grey', near(gradeSRGB(grey, { saturation: 1.8, contrast: 1 }), grey));
  check('saturation keeps luma (unclamped colour)', Math.abs(luma(gradeSRGB(brand, { saturation: 1.15, contrast: 1 })) - luma(brand)) < 1e-9);
  check('saturation > 1 spreads the channels, < 1 closes them', spread(gradeSRGB(brand, { saturation: 1.5 })) > spread(brand) && spread(gradeSRGB(brand, { saturation: 0.5 })) < spread(brand));
  check('saturation 0 is its luma grey', (() => { const g = gradeSRGB(brand, { saturation: 0 }); return near(g, [luma(brand), luma(brand), luma(brand)]); })());
  check('contrast pivots on mid-grey', near(gradeSRGB([0.5, 0.5, 0.5], { contrast: 1.7 }), [0.5, 0.5, 0.5]));
  check('contrast > 1 pushes dark down and light up', (() => { const d = gradeSRGB(panel, { contrast: 1.2 }), l = gradeSRGB([0.8, 0.8, 0.8], { contrast: 1.2 }); return d[1] < panel[1] && l[0] > 0.8; })());
  check('the result stays in [0, 1] at the extremes', [brand, panel, [1, 0, 0], [0, 0, 1]].every((c) => gradeSRGB(c, { saturation: GRADE_RANGE.saturation[1], contrast: GRADE_RANGE.contrast[1] }).every((v) => v >= 0 && v <= 1)));
  check('the default is a MODEST boost (both > 1, both ≤ 1.2)', GRADE_DEFAULT.saturation > 1 && GRADE_DEFAULT.saturation <= 1.2 && GRADE_DEFAULT.contrast > 1 && GRADE_DEFAULT.contrast <= 1.2, JSON.stringify(GRADE_DEFAULT));
  check('the default sits inside its ranges', GRADE_DEFAULT.saturation >= GRADE_RANGE.saturation[0] && GRADE_DEFAULT.saturation <= GRADE_RANGE.saturation[1] && GRADE_DEFAULT.contrast >= GRADE_RANGE.contrast[0] && GRADE_DEFAULT.contrast <= GRADE_RANGE.contrast[1]);

  const prevLS = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  const store = new Map();
  globalThis.localStorage = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, String(v)), removeItem: (k) => store.delete(k) };
  try {
    check('nothing stored → the default', near(Object.values(loadGrade()), [GRADE_DEFAULT.saturation, GRADE_DEFAULT.contrast]));
    store.set('ew-xr-panel-grade', '{not json'); check('garbage → the default', near(Object.values(loadGrade()), [GRADE_DEFAULT.saturation, GRADE_DEFAULT.contrast]));
    store.set('ew-xr-panel-grade', JSON.stringify({ saturation: 99, contrast: -3 })); check('out of range → clamped to the range', near(Object.values(loadGrade()), [GRADE_RANGE.saturation[1], GRADE_RANGE.contrast[0]]));
    store.set('ew-xr-panel-grade', JSON.stringify({ saturation: 1.4, contrast: 'x' })); check('a good key kept, a bad one defaulted', near(Object.values(loadGrade()), [1.4, GRADE_DEFAULT.contrast]));
  } finally {
    store.clear();
    if (prevLS) Object.defineProperty(globalThis, 'localStorage', prevLS);
    else delete globalThis.localStorage;
  }

  console.log('INVERSE ACES (the JS twin against three\'s forward)');
  const src = readFileSync(new URL('../../client/node_modules/three/src/nodes/display/ToneMappingFunctions.js', import.meta.url), 'utf8');
  const nums = (s) => s.replace(/-\s+/g, '-').match(/-?\d*\.\d+/g).map(Number);
  const mat = (name) => nums(src.match(new RegExp(`const ${name} = mat3\\(([^)]*)\\)`))?.[1] ?? '');
  const IN = mat('ACESInputMat'), OUT = mat('ACESOutputMat');
  const fit = nums(src.match(/const RRTAndODTFit = [\s\S]*?return a\.div\( b \);/)?.[0] ?? '');
  check('three\'s forward ACES read from source (two 3×3 matrices, five fit constants)', IN.length === 9 && OUT.length === 9 && fit.length === 5, JSON.stringify({ IN, OUT, fit }));
  const mul3 = (m, v) => [0, 1, 2].map((i) => m[i * 3] * v[0] + m[i * 3 + 1] * v[1] + m[i * 3 + 2] * v[2]);
  const rrt = (v) => (v * (v + fit[0]) - fit[1]) / (v * (v + fit[2]) * fit[3] + fit[4]);
  const forward = (c, e) => mul3(OUT, mul3(IN, c.map((x) => x * e / 0.6)).map(rrt)).map((x) => Math.min(1, Math.max(0, x)));
  const eotf = (s) => (s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4), oetf = (l) => (l <= 0.0031308 ? l * 12.92 : 1.055 * l ** (1 / 2.4) - 0.055);
  const worst = {};
  for (const e of [0.5, 0.78, 1, 1.3]) {
    let w = 0, at = null;
    for (let r = 0; r <= 255; r += 5) for (let g = 0; g <= 255; g += 5) for (let b = 0; b <= 255; b += 5) {
      const back = forward(acesFilmicInverseJS([r, g, b].map((x) => eotf(x / 255)), e), e).map((x) => oetf(x) * 255);
      const err = Math.max(Math.abs(back[0] - r), Math.abs(back[1] - g), Math.abs(back[2] - b));
      if (err > w) { w = err; at = [r, g, b]; }
    }
    worst[e] = { err: +w.toFixed(4), at };
  }
  check('forward ∘ inverse is the identity on the sRGB grid at every exposure (worst < 0.5 of an 8-bit step)', Object.values(worst).every((x) => x.err < 0.5), JSON.stringify(worst));
  const white = forward(acesFilmicInverseJS([1, 1, 1], 0.78), 0.78);
  check('white comes back white (within 1e-4, the constants\' 8 places)', white.every((v) => v > 1 - 1e-4), JSON.stringify(white));
  check('a saturated hue needs a negative linear input (why the shader does not clamp at 0)', acesFilmicInverseJS([eotf(0x8f / 255), eotf(0xe8 / 255), eotf(0xc8 / 255)], 0.78)[0] < 0);
}

// ---- 6. Headset-seen history & TTL (client/lib/xr/headset_seen.js) ----
console.log('\nHEADSET SEEN');
{
  const NOW = 1_800_000_000_000;
  check('never seen → null', headsetSeenAt(null) === null);
  check('garbage → null', headsetSeenAt('yes please') === null);
  check('a timestamp reads back as itself', headsetSeenAt(String(NOW)) === NOW);
  check('the legacy "1" marker still reads as seen (time unknown)', headsetSeenAt('1') === 0);

  check('a session an hour, a week and 29 days ago counts',
    [3600e3, 7 * 864e5, 29 * 864e5].every((ago) => headsetSeenRecently(NOW, String(NOW - ago)) === true));
  check('a session 31 days ago has EXPIRED — the machine stops claiming a headset',
    headsetSeenRecently(NOW, String(NOW - 31 * 864e5)) === false);
  check('the TTL is exactly 30 days', HEADSET_SEEN_TTL_MS === 30 * 864e5, String(HEADSET_SEEN_TTL_MS));
  check('never seen → not recently', headsetSeenRecently(NOW, null) === false);
  check('exactly at the TTL is NOT recent (the boundary, not a day either side)',
    headsetSeenRecently(NOW, String(NOW - HEADSET_SEEN_TTL_MS)) === false);
  check('…and one millisecond inside it still is',
    headsetSeenRecently(NOW, String(NOW - HEADSET_SEEN_TTL_MS + 1)) === true);
  check('the legacy 0 is rejected by the GUARD, not by TTL arithmetic',
    headsetSeenAt('1') === 0 && headsetSeenRecently(HEADSET_SEEN_TTL_MS - 1, '1') === false);
  check('an UNMIGRATED legacy marker is not "recent" — unknown time is not a licence',
    headsetSeenRecently(NOW, '1') === false);
  check('migrating a legacy marker stamps it with the time it was first seen under this build',
    migrateHeadsetSeen(NOW, '1') === String(NOW));
  check('…and a migrated marker then reads as recent', headsetSeenRecently(NOW, migrateHeadsetSeen(NOW, '1')) === true);
  check('…and ages out on the SAME clock as every real timestamp',
    headsetSeenRecently(NOW + HEADSET_SEEN_TTL_MS + 1, migrateHeadsetSeen(NOW, '1')) === false);
  check('a real timestamp is not re-stamped (migration touches only the legacy marker)',
    migrateHeadsetSeen(NOW, String(NOW - 5)) === null);
  check('nothing stored migrates to nothing', migrateHeadsetSeen(NOW, null) === null);
  for (const [raw, label] of [['01', "'01'"], [1, 'the NUMBER 1'], ['0', "'0'"], [undefined, 'undefined'], [' 1 ', "' 1 '"]]) {
    check(`${label} is NOT the legacy marker`, migrateHeadsetSeen(NOW, raw) === null, `migrated to ${migrateHeadsetSeen(NOW, raw)}`);
  }
  check("'01' reads as the timestamp 1, not as the legacy marker", headsetSeenAt('01') === 1);
  check("'0' and undefined read as never-seen", headsetSeenAt('0') === null && headsetSeenAt(undefined) === null);
}

// ---- 7. Null XR framebuffer guard (client/lib/xr/xr_nullfb.js) ----
console.log('\nXR NULL FRAMEBUFFER GUARD');
{
  function rig(baseLayer) {
    const calls = [];
    const drawBuffers = function (rc, fb) { calls.push({ rc, fb, self: this }); };
    const state = { drawBuffers };
    const xr = new THREE.EventDispatcher(); xr._glBaseLayer = baseLayer;
    const renderer = { backend: { isWebGLBackend: true, state }, xr };
    const handle = tolerateNullXRFramebuffer(renderer);
    return { calls, drawBuffers, state, xr, handle, start: () => xr.dispatchEvent({ type: 'sessionstart' }) };
  }
  const rc = { textures: ['t'], renderTarget: 'rt' };

  { const r = rig({ framebuffer: {} });
    check('armed before any session, nothing installed', r.handle?.armed === true && r.handle.installed === false && r.state.drawBuffers === r.drawBuffers);
    r.start();
    check('hardware (non-null framebuffer): not installed, drawBuffers untouched', r.handle.installed === false && r.state.drawBuffers === r.drawBuffers);
    const fb = {}; r.state.drawBuffers(rc, fb);
    check('hardware: a draw passes its arguments through as given', r.calls.length === 1 && r.calls[0].rc === rc && r.calls[0].fb === fb); }

  { const r = rig({ framebuffer: null });
    r.start();
    check('emulator (null framebuffer): installed', r.handle.installed === true && r.state.drawBuffers !== r.drawBuffers);
    r.state.drawBuffers(rc, null);
    check('emulator: a null-target draw gets the default framebuffer\'s state (no textures), same render target',
      r.calls.length === 1 && r.calls[0].fb === null && r.calls[0].rc.textures === null && r.calls[0].rc.renderTarget === 'rt' && r.calls[0].self === r.state);
    const fb = {}; r.state.drawBuffers(rc, fb);
    check('emulator: a draw to a real framebuffer passes through as given', r.calls[1].rc === rc && r.calls[1].fb === fb);
    const once = r.state.drawBuffers;
    r.start();
    r.calls.length = 0; r.state.drawBuffers(rc, null);
    check('two null sessions in a row: wrapped once', r.state.drawBuffers === once && r.calls.length === 1); }

  { const r = rig(undefined); r.start();
    check('no base layer: not installed', r.handle.installed === false && r.state.drawBuffers === r.drawBuffers); }
  { const r = rig(null); r.start();
    check('a null base layer: not installed', r.handle.installed === false && r.state.drawBuffers === r.drawBuffers); }

  { const r = rig({ framebuffer: null }); r.handle.disarm(); r.start();
    check('disarmed (the probe\'s --control): never installs', r.handle.installed === false && r.state.drawBuffers === r.drawBuffers); }

  check('not the WebGL backend: no handle, nothing to patch', tolerateNullXRFramebuffer({ backend: { isWebGLBackend: false, state: {} }, xr: new THREE.EventDispatcher() }) === null);
}

S.done();
