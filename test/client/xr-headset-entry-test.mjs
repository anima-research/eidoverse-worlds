// bun test/client/xr-headset-entry-test.mjs — the two entry seams a Windows Chrome headset needs, executed:
//   xr-layer-choice.js: on desktop, three's projection layer only when 'layers' was granted, else the classic XRWebGLLayer;
//                       a standalone headset keeps three's projection layer
//   xr-pose-watch.js:   "no headset" only after ≥10 s AND ≥60 presenting frames without a viewer pose, or (backstop) when
//                       the frames stop altogether; the leave is given once, by either path
// plus xr.js's calls into them (W rows: its live code with comments stripped, since no bun suite can import xr.js;
// test/client/xr-headset-entry-probe.mjs binds them in a browser) and three's use of the private field the layer choice writes.
//
// Mutations that must turn a named row red:
//   `can && (granted || standalone)` → `can`                  → L1
//   `(granted || standalone)` → `granted`                     → L8
//   the typeof guard dropped                                   → L6
//   `original.has(xr)` re-reads every call                     → L4
//   `seen < frames ||` dropped                                 → P2
//   `now - t0 < ms ||` dropped                                 → P3
//   stalled(): `now - lastFrameAt < ms ||` dropped             → B2
//   armPoseWatch: the timer never started                       → B1
//   armPoseWatch: `t0: now()` → `t0: 0`                         → B1
//   stalled(): the late-check skip dropped                      → B7
//   stalled(): `frames === 0 ||` dropped                        → P5b
//   stalled(): leaves without latching `state`                  → B3b
//   standaloneUA: any one name, `/i`, the Android clause or its desktop guard dropped → L9c / L9d
//   stalled(): the late skip taken twice in a row (`&& !checkSkipped` dropped) → B8
//   tick(): the frame-after-a-stall skip dropped → B9 / B9b; taken twice in a row (`&& !frameSkipped` dropped) → B9c
//   poseWaitFrames: back to Number(v)                          → P6b
//   xr.js: chooseXRLayer call commented out / tick(false, …) / watch never armed / leaveVR dropped from noHeadset → W1 / W3 / W5 / W6
//   xr.js: the getFrame() guard dropped → W3; the curtain armed on any frame → W7; main.js's updateXR system removed → W9
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { chooseXRLayer, layerOverride, standaloneUA } from '../../client/lib/xr/xr-layer-choice.js';
import { makePoseWatch, armPoseWatch, poseWaitFrames, POSE_WAIT_MS, POSE_WAIT_FRAMES, BACKSTOP_MS, BACKSTOP_EVERY_MS } from '../../client/lib/xr/xr-pose-watch.js';
import { suite } from '../gate/suite.ts';

const S = suite('xr-headset-entry');
const check = (n, ok, extra) => S.check(n, ok, extra);
const sess = (...f) => ({ enabledFeatures: ['viewer', 'local', ...f] });

// ---- the layer, from the grant ----
{ const xr = { _supportsLayers: true };   // Chrome on Windows: createProjectionLayer exposed, 'layers' never granted
  const c = chooseXRLayer(xr, { session: sess('local-floor'), webgl: true });
  check("L1 desktop, 'layers' not granted, createProjectionLayer exposed: the classic layer", c.layer === 'base' && xr._supportsLayers === false, c);
  const g = chooseXRLayer(xr, { session: sess('layers'), webgl: true });
  check("L2 'layers' granted: three's projection layer (the field restored to what three computed)", g.layer === 'projection' && xr._supportsLayers === true, g); }
{ const xr = { _supportsLayers: false };  // a browser with no createProjectionLayer
  const c = chooseXRLayer(xr, { session: sess('layers'), webgl: true, standalone: true });
  check("L3 no createProjectionLayer: the classic layer, granted and standalone or not", c.layer === 'base' && xr._supportsLayers === false, c);
  const p = chooseXRLayer(xr, { session: sess(), webgl: true, override: 'projection' });
  check('L3b ?xrlayer=projection without createProjectionLayer: still the classic layer', p.layer === 'base' && xr._supportsLayers === false, p); }
{ const xr = { _supportsLayers: true };
  chooseXRLayer(xr, { session: sess(), webgl: true });   // writes false
  const g = chooseXRLayer(xr, { session: sess('layers'), webgl: true });
  check('L4 the browser\'s answer is remembered from the first session, not re-read from our own write', g.layer === 'projection' && xr._supportsLayers === true, g); }
{ const xr = { _supportsLayers: true };
  const b = chooseXRLayer(xr, { session: sess('layers'), webgl: true, standalone: true, override: 'base' });
  const p = chooseXRLayer(xr, { session: sess(), webgl: true, override: 'projection' });
  check('L5 ?xrlayer=base / ?xrlayer=projection override the grant both ways', b.layer === 'base' && p.layer === 'projection' && xr._supportsLayers === true, [b, p]);
  check('L5b ?xrlayer= takes only base|projection', layerOverride('base') === 'base' && layerOverride('projection') === 'projection' && layerOverride('proj') === null && layerOverride(null) === null); }
{ let threw = null;
  try { chooseXRLayer({ _supportsLayersRenamed: true }, { session: sess(), webgl: true }); } catch (e) { threw = e; }
  check('L6 three without a boolean _supportsLayers: a loud throw, not a silent no-op', threw instanceof Error && /_supportsLayers/.test(threw.message), String(threw)); }
{ const xr = { _supportsLayers: true };
  const c = chooseXRLayer(xr, { session: sess('webgpu'), webgl: false });
  check('L7 a WebGPU session is left alone (projection-only)', c.layer === 'untouched' && xr._supportsLayers === true, c); }
{ const xr = { _supportsLayers: true };
  const c = chooseXRLayer(xr, { session: sess('local-floor'), webgl: true, standalone: true });
  check("L8 a standalone headset without 'layers' keeps three's projection layer (the PR changes nothing there)", c.layer === 'projection' && xr._supportsLayers === true, c); }
{ const QUEST = 'Mozilla/5.0 (X11; Linux x86_64; Quest 3) AppleWebKit/537.36 (KHTML, like Gecko) OculusBrowser/33.0.0.x.x.x Chrome/126.0.6478.122 VR Safari/537.36';   // IWER's, and Quest Browser's default (desktop mode)
  const QUEST_MOBILE = 'Mozilla/5.0 (Linux; Android 12; Quest 3) AppleWebKit/537.36 (KHTML, like Gecko) OculusBrowser/35.0 Chrome/128 VR Safari/537.36';
  const PICO = 'Mozilla/5.0 (Linux; Android 10; Pico Neo3 Link) AppleWebKit/537.36 Chrome/105 Mobile VR Safari/537.36';
  const WIN = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Safari/537.36';
  const LINUX = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Safari/537.36';
  const MAC = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Safari/537.36';
  check('L9 standalone by name: Quest (default desktop-mode UA and mobile mode), Pico', standaloneUA(QUEST) && standaloneUA(QUEST_MOBILE) && standaloneUA(PICO));
  check('L9b desktop: Windows, Linux and macOS Chrome are not standalone', !standaloneUA(WIN) && !standaloneUA(LINUX) && !standaloneUA(MAC) && !standaloneUA());
  // built to carry exactly one of the rule's terms each, so every term is pinned on its own (not captured from devices)
  const ONE = { Quest: 'Mozilla/5.0 (X11; Linux x86_64; Quest 3) Chrome/126.0 VR Safari/537.36', OculusBrowser: 'Mozilla/5.0 (X11; Linux x86_64) OculusBrowser/35.0 Chrome/128.0 VR Safari/537.36',
    PICO: 'Mozilla/5.0 (X11; Linux x86_64; PICO 4 OS5.4.0) Chrome/105.0 VR Safari/537.36', Wolvic: 'Mozilla/5.0 (X11; Linux x86_64; rv:121.0) Gecko/20100101 Firefox/121.0 Wolvic/1.6',
    Android: 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Mobile Safari/537.36' };
  const miss = Object.entries(ONE).filter(([, ua]) => !standaloneUA(ua)).map(([k]) => k);
  check('L9c each term alone reads as standalone: Quest, OculusBrowser, PICO (upper case), Wolvic, a plain Android phone', miss.length === 0, miss);
  check('L9d Android on a desktop OS (DevTools emulation, an Android token on Windows/Linux x86) is not standalone',
    !standaloneUA('Mozilla/5.0 (Windows NT 10.0; Win64; x64; Android 14) Chrome/158.0 Safari/537.36') && !standaloneUA('Mozilla/5.0 (X11; Linux x86_64; Android 14) Chrome/158.0 Safari/537.36')); }

// ---- the headset-off check: frames ----
{ const w = makePoseWatch({ t0: 0 }); let v = 'wait';
  for (let i = 1; i <= 40 && v === 'wait'; i++) v = w.tick(false, i * 300);   // ~3 fps, 12 s, no pose
  check('P1 a slow poseless start (40 frames over 12 s) is not called "no headset"', v === 'wait', { v, frames: w.frames });
  check('P1b the first pose retires the watch', w.tick(true, 12300) === 'posed' && w.tick(false, 99999) === 'posed' && w.stalled(99999) === 'posed'); }
{ const w = makePoseWatch({ t0: 0 }); let v = 'wait', n = 0;
  while (v === 'wait' && n < 10000) { n++; v = w.tick(false, n * 300); }
  check('P2 at 3 fps it leaves at the 60th frame (18 s), not at 10 s', v === 'leave' && n === POSE_WAIT_FRAMES, { n }); }
{ const w = makePoseWatch({ t0: 0 }); let v = 'wait', n = 0;
  while (v === 'wait' && n < 10000) { n++; v = w.tick(false, n * 1000 / 90); }
  check('P3 at 90 fps it leaves at 10 s, not at the 60th frame', v === 'leave' && n * 1000 / 90 >= POSE_WAIT_MS && n < POSE_WAIT_MS * 90 / 1000 + 2, { n });
  check('P4 the verdict is given once', w.tick(false, 1e6) === 'done' && w.stalled(1e6) === 'done'); }
{ const w = makePoseWatch({ t0: 0, frames: 0 }); let left = false;
  for (let i = 1; i <= 5000; i++) if (w.tick(false, i * 100) === 'leave' || w.stalled(i * 100) === 'leave') left = true;
  check('P5 ?posewait=0 never leaves, not even by the backstop', !left); }
{ const w = makePoseWatch({ t0: 1e6, frames: 0 }); let left = false;
  for (let t = 1e6 + 5000; t <= 1e6 + 300000; t += 5000) if (w.stalled(t) === 'leave') left = true;   // the backstop alone, no frames at all
  check('P5b ?posewait=0: stalled() alone never leaves', !left); }
check('P6 ?posewait= parses whole numbers ≥ 0, else the default', poseWaitFrames('10') === 10 && poseWaitFrames('0') === 0 && poseWaitFrames(null) === 60 && poseWaitFrames('') === 60 && poseWaitFrames('-3') === 60 && poseWaitFrames('2.5') === 60 && poseWaitFrames('x') === 60);
check('P6b ?posewait= of whitespace or padded digits is the default, not 0 (Number(" ") is 0)', poseWaitFrames(' ') === 60 && poseWaitFrames('%20') === 60 && poseWaitFrames('\t') === 60 && poseWaitFrames(' 10') === 60, [' ', '\t', ' 10'].map(poseWaitFrames));

// ---- the headset-off check: the wall-clock backstop, through armPoseWatch on a fake clock ----
function armed({ frames, live = () => true } = {}) {
  let t = 1e6; const timers = new Map(); let seq = 0; const leaves = [];   // t not 0: a watch armed at t0 0 would pass for one armed now
  const a = armPoseWatch({ now: () => t, every: (f, ms) => { timers.set(++seq, { f, ms }); return seq; }, cancel: (id) => timers.delete(id),
    frames, live: () => live(), onLeave: (d) => leaves.push(d) });
  const run = (ms, frameEvery = 0, posed = () => false) => {   // advance ms, firing interval timers and (optionally) frames
    for (const end = t + ms; t < end;) {
      t += 100;
      if (frameEvery && t % frameEvery === 0) a.tick(posed(t));
      for (const { f, ms: every } of [...timers.values()]) if (t % every === 0) f();
    }
  };
  return { a, run, leaves, timers, now: () => t };
}
{ const r = armed();
  r.run(BACKSTOP_MS - 100);
  check('B1 no frames at all: nothing before the backstop…', r.leaves.length === 0 && r.timers.size === 1, r.leaves);
  r.run(BACKSTOP_EVERY_MS);
  check('B1b …then one leave, by the backstop', r.leaves.length === 1 && r.leaves[0].how === 'stalled' && r.leaves[0].frames === 0 && r.timers.size === 0, r.leaves); }
{ const r = armed();
  r.run(60000, 2000);   // a frame every 2 s, no pose: slower than 60 frames in a minute, never a 10 s gap
  check('B2 frames still coming (every 2 s), no pose: the backstop waits for the frame verdict', r.leaves.length === 0, r.leaves);
  r.run(60000, 2000);
  check('B2b …which comes at the 60th frame, once', r.leaves.length === 1 && r.leaves[0].how === 'frames' && r.leaves[0].frames === 60 && r.timers.size === 0, r.leaves); }
{ const r = armed();
  r.run(3000, 500); r.run(40000);   // 6 frames, then the frames stop
  check('B3 frames that stop: the backstop leaves', r.leaves.length === 1 && r.leaves[0].how === 'stalled' && r.leaves[0].frames === 6, r.leaves);
  r.run(40000, 500);   // the frames resume, still poseless, past 60 frames and 10 s
  check('B3b …and the stalled leave latches: no second leave from the frames', r.leaves.length === 1, r.leaves); }
{ const t0 = 1e6, w = makePoseWatch({ t0 });   // the reviewer's simulation: one poseless frame, then a 26 s main-thread block
  w.tick(false, t0 + 100);
  const v1 = w.stalled(t0 + 26100);            // the overdue interval runs first, before any frame
  const v2 = w.tick(false, t0 + 26150);        // the frame behind it: the session is alive
  check('B7 a 26 s block before the first pose, timer first: not read as a dead session', v1 === 'wait' && v2 === 'wait', { v1, v2 });
  const v3 = w.tick(true, t0 + 26200);
  check('B7b …and the pose right after retires the watch', v3 === 'posed' && w.stalled(t0 + 60000) === 'posed', v3);
  const d = makePoseWatch({ t0 }); d.tick(false, t0 + 100);
  const late = d.stalled(t0 + 26100), next = d.stalled(t0 + 31100);   // a truly dead session: the round after the skip leaves
  check('B7c a dead session still leaves, one round after the late check', late === 'wait' && next === 'leave', { late, next }); }
{ const t0 = 1e6, w = makePoseWatch({ t0 }); let v = 'wait', t = t0;   // a hidden page: its interval throttled to once a minute, no frames
  for (let i = 1; i <= 10 && v === 'wait'; i++) { t = t0 + i * 60000; v = w.stalled(t); }
  check('B8 a backstop throttled to once a minute (every check late) still leaves, at the second check', v === 'leave' && t === t0 + 120000, { v, s: (t - t0) / 1000 }); }
{ const t0 = 1e6, w = makePoseWatch({ t0 }); let v = 'wait';   // the reviewer's case: 60 poseless frames in the first second, then a 26 s block
  for (let i = 1; i <= 60; i++) v = w.tick(false, t0 + i * 16);
  const v1 = w.tick(false, t0 + 960 + 26000);   // the first frame after the block, still poseless
  const v2 = w.tick(true, t0 + 960 + 26016);    // the pose on the next frame
  check('B9 the frame after a 26 s block is not judged: the pose on the next frame retires the watch', v === 'wait' && v1 === 'wait' && v2 === 'posed', { v, v1, v2 });
  const d = makePoseWatch({ t0 }); for (let i = 1; i <= 60; i++) d.tick(false, t0 + i * 16);
  const s1 = d.tick(false, t0 + 960 + 26000), s2 = d.tick(false, t0 + 960 + 26016);
  check('B9b …and a dead one leaves on the frame after that', s1 === 'wait' && s2 === 'leave', { s1, s2 });
  const e = makePoseWatch({ t0 }); let n = 0, ve = 'wait';   // a frame every 11 s forever: each skip is followed by a judged frame
  while (ve === 'wait' && n < 1000) { n++; ve = e.tick(false, t0 + n * 11000); }
  check('B9c frames 11 s apart (every one late) still leave: a skip is never two in a row', ve === 'leave', { n, ve }); }
{ const r = armed();
  r.run(2000, 500, (t) => t >= 2000);
  check('B4 a pose: the backstop is retired, no leave ever', r.timers.size === 0 && (r.run(120000), r.leaves.length === 0), r.leaves); }
{ let on = true; const r = armed({ live: () => on });
  r.run(5000); on = false; r.run(60000);
  check('B5 a session that ended (live() false) retires the backstop without a leave', r.timers.size === 0 && r.leaves.length === 0, r.leaves); }
{ const r = armed({ frames: 0 });
  r.run(120000);
  check('B6 ?posewait=0 starts no backstop', r.timers.size === 0 && r.leaves.length === 0); }

// ---- xr.js's live code (comments stripped): the four calls the probe binds ----
const xrSrc = readFileSync(fileURLToPath(new URL('../../client/lib/xr/xr.js', import.meta.url)), 'utf8');
const live = xrSrc.split('\n').filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).map((l) => l.replace(/\s+\/\/\s.*$/, '')).join('\n');
const fnBody = (name) => { const i = live.indexOf(`function ${name}(`); return i < 0 ? '' : live.slice(i, live.indexOf('\n}\n', i)); };
const enter = fnBody('enterVR'), update = fnBody('updateXR');
{ const choose = enter.search(/chooseXRLayer\(renderer\.xr, \{ session, webgl: !!renderer\.backend\?\.isWebGLBackend, standalone: standaloneUA\(navigator\.userAgent\), override: layerOverride\(CONFIG\.params\.get\('xrlayer'\)\) \}\)/);
  const set = enter.indexOf('await renderer.xr.setSession(session)');
  check('W1 enterVR calls chooseXRLayer (live code) with the session, backend, standalone test and override, before setSession', choose > 0 && set > choose, { choose, set }); }
check('W2 no wall-clock headset-off timer left in enterVR', !/setTimeout\([\s\S]{0,400}no-headset/.test(enter) && !/\}, 2500\)/.test(enter));
check('W3 updateXR ticks the watch with the real pose signal, on a session frame only: if (renderer.xr.getFrame()) poseWatch?.tick(cams.length > 0)', /\n\s*if \(renderer\.xr\.getFrame\(\)\) poseWatch\?\.tick\(cams\.length > 0\);/.test(update));
{ const set = enter.indexOf('await renderer.xr.setSession(session)'), clear = enter.indexOf('renderer.xr.getCamera().cameras.length = 0;', set), arm = enter.indexOf('poseWatch = armPoseWatch(', set);
  check("W4 each entry drops the last session's eyes before arming the watch (three keeps them; probe D)", set > 0 && clear > set && arm > clear, { set, clear, arm }); }
check('W5 enterVR arms the watch per entry, tied to this session, leaving through noHeadset',
  /poseWatch = armPoseWatch\(\{ now: \(\) => performance\.now\(\), every: \(f, ms\) => setInterval\(f, ms\), cancel: \(t\) => clearInterval\(t\),\s*frames: POSE_WAIT, live: \(\) => presenting && sessionNo === mine, onLeave: noHeadset \}\)/.test(enter) && /const mine = sessionNo;/.test(enter));
check("W6 noHeadset marks the headset absent and calls leaveVR('no-headset')", /markXrAbsent\(true\)/.test(fnBody('noHeadset')) && /\n\s*leaveVR\('no-headset'\);/.test(fnBody('noHeadset')));
check('W7 the entry compile and curtain clock start on the first posed frame (eyes present), not the first presenting frame',
  /\n\s*if \(curtainState\?\.armed && renderer\.xr\.getCamera\(\)\.cameras\.length > 0\) \{ curtainState\.armed = false;/.test(update));
check('W8 the ambient XR pipeline warm skips when a session started while it was queued (withXREyes would skip it anyway)',
  /warm\('xr pipelines', async \(\) => \{\s*if \(presenting\) \{ tee\(/.test(fnBody('warmXRPipelines')));
{ const mainSrc = readFileSync(fileURLToPath(new URL('../../client/main.js', import.meta.url)), 'utf8').split('\n').filter((l) => !/^\s*\/\//.test(l)).join('\n');
  check("W9 main.js runs updateXR as a frame system (the watch's only ticks come from it)", /\n\s*registerSystem\('xr', \(dt\) => updateXR\(dt\)\);/.test(mainSrc)); }

// ---- three still reads the field we write (a bump that kept the name but stopped reading it would pass L6) ----
const three = readFileSync(fileURLToPath(new URL('../../client/node_modules/three/build/three.webgpu.js', import.meta.url)), 'utf8');
{ const reads = three.split('this._supportsLayers === true').length - 1;
  const at = three.indexOf('} else if ( this._supportsLayers === true ) {'), proj = three.indexOf('createProjectionLayer(', at);
  check('T1 three.webgpu.js chooses createProjectionLayer on _supportsLayers (setSession and per frame)', reads >= 2 && at > 0 && proj > at && proj - at < 2500, { reads, at, proj }); }

S.done();
