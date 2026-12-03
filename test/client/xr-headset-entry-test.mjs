// bun test/client/xr-headset-entry-test.mjs — the two entry seams a Windows Chrome headset needs, executed:
//   xr-layer-choice.js: a desktop browser gets the classic XRWebGLLayer; a standalone headset (by its UA) keeps three's
//                       projection layer. The rule is the UA test alone: the client never requests 'layers'
//   xr-pose-watch.js:   "no headset" at 10 s of poseless frames (each frame's gap, at most 250 ms; nothing while the
//                       session isn't 'visible'), or (backstop) after 25 s with no frame; the leave is given once, by either path
// plus xr.js's calls into them (W rows: its live code with comments stripped, since no bun suite can import xr.js;
// test/client/xr-headset-entry-probe.mjs binds them in a browser) and three's use of the private field the layer choice writes.
//
// Mutations that must turn a named row red:
//   `can && standalone` → `can`                               → L1
//   `can && standalone` → `can && !standalone`                → L8
//   a grant term put back (`|| enabledFeatures.includes('layers')`) → L2
//   the typeof guard dropped                                   → L6
//   `original.has(xr)` re-reads every call                     → L4
//   POSE_WAIT_MS 10000 → 9000 / 11000                          → P1 (the rows hold literals, not the constant)
//   FRAME_CLAMP_MS 250 → 200 / 300, or the clamp dropped        → P2 (and P3 when dropped)
//   tick(): `if (visible)` dropped                              → V1
//   BACKSTOP_MS 25000 → 20000 / 30000                           → B1 / B1b
//   stalled(): `now - lastFrameAt < BACKSTOP_MS ||` dropped     → B2
//   armPoseWatch: the timer never started                       → B1
//   armPoseWatch: `t0: now()` → `t0: 0`                         → B1
//   stalled(): the late-check skip dropped                      → B7
//   stalled(): leaves without latching `state`                  → B3b
//   standaloneUA: any one name, `/i`, the Android clause or its desktop guard dropped → L9c / L9d
//   stalled(): the late skip taken twice in a row (`&& !checkSkipped` dropped) → B8
//   xr.js: chooseXRLayer call commented out / tick(false, …) / watch never armed, or armed without the session's visibility
//          / leaveVR or the "no headset" toast dropped from noHeadset → W1 / W3 / W5 / W6
//   xr.js: foveation back to its own UA regex → W10; the getFrame() guard dropped → W3; the curtain armed on any frame → W7; main.js's updateXR system removed → W9
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { chooseXRLayer, layerOverride, standaloneUA } from '../../client/lib/xr/xr-layer-choice.js';
import { makePoseWatch, armPoseWatch } from '../../client/lib/xr/xr-pose-watch.js';
import { suite } from '../gate/suite.ts';

const S = suite('xr-headset-entry');
const check = (n, ok, extra) => S.check(n, ok, extra);
const sess = (...f) => ({ enabledFeatures: ['viewer', 'local', ...f] });

// ---- the layer, from the UA ----
{ const xr = { _supportsLayers: true };   // Chrome on Windows: createProjectionLayer exposed, 'layers' never granted
  const c = chooseXRLayer(xr, { session: sess('local-floor'), webgl: true });
  check("L1 desktop with createProjectionLayer exposed: the classic layer", c.layer === 'base' && xr._supportsLayers === false && c.why === 'desktop browser', c);
  const g = chooseXRLayer(xr, { session: sess('layers'), webgl: true });
  check("L2 the rule is the UA test alone: a desktop session that lists 'layers' still gets the classic layer (the client never requests it)", g.layer === 'base' && xr._supportsLayers === false, g); }
{ const xr = { _supportsLayers: false };  // a browser with no createProjectionLayer
  const c = chooseXRLayer(xr, { session: sess(), webgl: true, standalone: true });
  check("L3 no createProjectionLayer: the classic layer, standalone or not", c.layer === 'base' && xr._supportsLayers === false, c);
  const p = chooseXRLayer(xr, { session: sess(), webgl: true, override: 'projection' });
  check('L3b ?xrlayer=projection without createProjectionLayer: still the classic layer', p.layer === 'base' && xr._supportsLayers === false, p); }
{ const xr = { _supportsLayers: true };
  chooseXRLayer(xr, { session: sess(), webgl: true });   // writes false
  const g = chooseXRLayer(xr, { session: sess(), webgl: true, standalone: true });
  check('L4 the browser\'s answer is remembered from the first session, not re-read from our own write', g.layer === 'projection' && xr._supportsLayers === true, g); }
{ const xr = { _supportsLayers: true };
  const b = chooseXRLayer(xr, { session: sess(), webgl: true, standalone: true, override: 'base' });
  const p = chooseXRLayer(xr, { session: sess(), webgl: true, override: 'projection' });
  check('L5 ?xrlayer=base / ?xrlayer=projection override the UA test both ways', b.layer === 'base' && p.layer === 'projection' && xr._supportsLayers === true, [b, p]);
  check('L5b ?xrlayer= takes only base|projection', layerOverride('base') === 'base' && layerOverride('projection') === 'projection' && layerOverride('proj') === null && layerOverride(null) === null); }
{ let threw = null;
  try { chooseXRLayer({ _supportsLayersRenamed: true }, { session: sess(), webgl: true }); } catch (e) { threw = e; }
  check('L6 three without a boolean _supportsLayers: a loud throw, not a silent no-op', threw instanceof Error && /_supportsLayers/.test(threw.message), String(threw)); }
{ const xr = { _supportsLayers: true };
  const c = chooseXRLayer(xr, { session: sess('webgpu'), webgl: false });
  check('L7 a WebGPU session is left alone (projection-only)', c.layer === 'untouched' && xr._supportsLayers === true, c); }
{ const xr = { _supportsLayers: true };
  const c = chooseXRLayer(xr, { session: sess('local-floor'), webgl: true, standalone: true });
  check("L8 a standalone headset keeps three's projection layer (the PR changes nothing there)", c.layer === 'projection' && xr._supportsLayers === true && c.why === 'standalone headset', c); }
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

// ---- the headset-off check: poseless time, from the frames ----
// The rows hold the numbers as literals (10 s, 250 ms, 25 s), so a change to a constant turns a row red.
const poseless = (gapMs, { visible = () => true, max = 1e5 } = {}) => {   // poseless frames every gapMs until the verdict
  const w = makePoseWatch({ t0: 0 }); let v = 'wait', n = 0, t = 0;
  while (v === 'wait' && n < max) { n++; t = n * gapMs; v = w.tick(false, t, visible(t)); }
  return { w, v, n, t };
};
{ const { w, v, n, t } = poseless(1000 / 90);
  check('P1 at 90 fps with no pose it leaves 10 s after the arm, at the first frame past it', v === 'leave' && t >= 10000 && t < 10000 + 2 * 1000 / 90, { n, t });
  check('P1b the verdict is given once', w.tick(false, 1e6) === 'done' && w.stalled(1e6) === 'done'); }
{ const one = poseless(1000), quarter = poseless(250), slow = poseless(300);
  check('P2 a frame counts its gap, at most 250 ms: 1 fps leaves at the 40th frame (40 s), 4 fps at 10 s, 3.3 fps at the 40th (12 s)',
    one.v === 'leave' && one.n === 40 && quarter.v === 'leave' && quarter.n === 40 && slow.v === 'leave' && slow.n === 40, { one: one.n, quarter: quarter.n, slow: slow.n }); }
{ const t0 = 1e6, w = makePoseWatch({ t0 }); let v = 'wait';   // 60 poseless frames in the first second, then a 26 s main-thread block
  for (let i = 1; i <= 60; i++) v = w.tick(false, t0 + i * 16);
  const v1 = w.tick(false, t0 + 960 + 26000);   // the first frame after the block, still poseless: 250 ms, not 26 s
  const v2 = w.tick(true, t0 + 960 + 26016);    // the pose on the next frame
  check('P3 a 26 s block between poseless frames adds 250 ms, not 26 s: the pose on the next frame retires the watch', v === 'wait' && v1 === 'wait' && v2 === 'posed' && w.stalled(t0 + 99999) === 'posed', { v, v1, v2 }); }
{ const w = makePoseWatch({ t0: 0 }); let v = 'wait';
  for (let i = 1; i <= 30 && v === 'wait'; i++) v = w.tick(false, i * 300);   // 7.5 s poseless
  check('P4 the first pose retires the watch', v === 'wait' && w.tick(true, 9300) === 'posed' && w.tick(false, 99999) === 'posed' && w.stalled(99999) === 'posed', v); }
{ const hidden = poseless(1000 / 90, { visible: (t) => t > 60000 });   // 60 s not visible (still at the monitor), then visible
  check("V1 frames while the session isn't 'visible' add nothing: hidden 60 s, then it leaves 10 s after it became visible",
    hidden.v === 'leave' && hidden.t >= 70000 && hidden.t < 70000 + 2 * 1000 / 90, { n: hidden.n, t: hidden.t }); }

// ---- the wall-clock backstop, through armPoseWatch on a fake clock ----
function armed({ live = () => true, visible = () => true } = {}) {
  let t = 1e6; const t0 = t, timers = new Map(); let seq = 0; const leaves = [];   // t not 0: a watch armed at t0 0 would pass for one armed now
  const a = armPoseWatch({ now: () => t, every: (f, ms) => { timers.set(++seq, { f, ms }); return seq; }, cancel: (id) => timers.delete(id),
    live: () => live(), visible: () => visible(t - t0), onLeave: (d) => leaves.push(d) });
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
  r.run(24900);
  check('B1 no frames at all: nothing before 25 s…', r.leaves.length === 0 && r.timers.size === 1, r.leaves);
  r.run(100);
  check('B1b …then one leave at 25 s, by the backstop', r.leaves.length === 1 && r.leaves[0].how === 'stalled' && r.leaves[0].frames === 0 && r.leaves[0].s === 25 && r.timers.size === 0, r.leaves); }
{ const r = armed();
  r.run(79900, 2000);   // a frame every 2 s, no pose: 250 ms each, never a 25 s gap
  check('B2 frames still coming (every 2 s), no pose: the backstop waits for the frames\' verdict', r.leaves.length === 0, r.leaves);
  r.run(200, 2000);
  check('B2b …which comes at the 40th frame (80 s), once', r.leaves.length === 1 && r.leaves[0].how === 'frames' && r.leaves[0].frames === 40 && r.leaves[0].poselessS === 10 && r.timers.size === 0, r.leaves); }
{ const r = armed();
  r.run(3000, 500); r.run(40000);   // 6 frames, then the frames stop
  check('B3 frames that stop: the backstop leaves, 25 s after the last frame', r.leaves.length === 1 && r.leaves[0].how === 'stalled' && r.leaves[0].frames === 6 && r.leaves[0].s >= 28, r.leaves);
  r.run(40000, 500);   // the frames resume, still poseless, past 10 s of them
  check('B3b …and the stalled leave latches: no second leave from the frames', r.leaves.length === 1, r.leaves); }
{ const r = armed({ visible: (dt) => dt > 60000 });   // a hidden session's frames keep coming: the backstop doesn't fire, the frames don't count
  r.run(60000, 100);
  check("B3c a hidden session with frames: no leave by either path while it is hidden (60 s)", r.leaves.length === 0, r.leaves); }
{ const r = armed({ visible: (dt) => dt > 60000 });   // hidden at the monitor, on a runtime that draws no frames while hidden
  r.run(60000);
  check("B3d a hidden session with no frames at all: the backstop doesn't leave while it is hidden (60 s)…", r.leaves.length === 0 && r.timers.size === 1, r.leaves);
  r.run(24900);
  check("B3e …and once visible, still no frame: it leaves by the backstop, 25 s after it became visible", r.leaves.length === 0 && (r.run(100), r.leaves.length === 1) && r.leaves[0].how === 'stalled' && r.leaves[0].s === 85, r.leaves); }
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
{ const r = armed();
  r.run(2000, 500, (t) => t >= 2000);
  check('B4 a pose: the backstop is retired, no leave ever', r.timers.size === 0 && (r.run(120000), r.leaves.length === 0), r.leaves); }
{ let on = true; const r = armed({ live: () => on });
  r.run(5000); on = false; r.run(60000);
  check('B5 a session that ended (live() false) retires the backstop without a leave', r.timers.size === 0 && r.leaves.length === 0, r.leaves); }

// ---- xr.js's live code (comments stripped): the four calls the probe binds ----
const xrSrc = readFileSync(fileURLToPath(new URL('../../client/lib/xr/xr.js', import.meta.url)), 'utf8');
const live = xrSrc.split('\n').filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).map((l) => l.replace(/\s+\/\/\s.*$/, '')).join('\n');
const fnBody = (name) => { const i = live.indexOf(`function ${name}(`); return i < 0 ? '' : live.slice(i, live.indexOf('\n}\n', i)); };
const enter = fnBody('enterVR'), update = fnBody('updateXR');
{ const choose = enter.search(/chooseXRLayer\(renderer\.xr, \{ webgl: !!renderer\.backend\?\.isWebGLBackend, standalone: standaloneUA\(navigator\.userAgent\), override: layerOverride\(CONFIG\.params\.get\('xrlayer'\)\) \}\)/);
  const set = enter.indexOf('await renderer.xr.setSession(session)');
  check('W1 enterVR calls chooseXRLayer (live code) with the backend, standalone test and override, before setSession', choose > 0 && set > choose, { choose, set }); }
check('W2 no wall-clock headset-off timer left in enterVR', !/setTimeout\([\s\S]{0,400}no-headset/.test(enter) && !/\}, 2500\)/.test(enter));
check('W3 updateXR ticks the watch with the real pose signal, on a session frame only: if (renderer.xr.getFrame()) poseWatch?.tick(cams.length > 0)', /\n\s*if \(renderer\.xr\.getFrame\(\)\) poseWatch\?\.tick\(cams\.length > 0\);/.test(update));
{ const set = enter.indexOf('await renderer.xr.setSession(session)'), clear = enter.indexOf('renderer.xr.getCamera().cameras.length = 0;', set), arm = enter.indexOf('poseWatch = armPoseWatch(', set);
  check("W4 each entry drops the last session's eyes before arming the watch (three keeps them; probe D)", set > 0 && clear > set && arm > clear, { set, clear, arm }); }
check("W5 enterVR arms the watch per entry, tied to this session and its visibility, leaving through noHeadset",
  /poseWatch = armPoseWatch\(\{ now: \(\) => performance\.now\(\), every: \(f, ms\) => setInterval\(f, ms\), cancel: \(t\) => clearInterval\(t\),\s*live: \(\) => presenting && sessionNo === mine, visible: \(\) => \(session\.visibilityState \?\? 'visible'\) === 'visible', onLeave: noHeadset \}\)/.test(enter) && /const mine = sessionNo;/.test(enter));
{ const nh = fnBody('noHeadset');
  check("W6 noHeadset marks the headset absent, keeps why for the veil and the toast after it, and calls leaveVR('no-headset') (refused: the toast at once)",
    /markXrAbsent\(true\)/.test(nh) && /const why = 'no headset detected — put it on \(or wake it\) and click the visor again';/.test(nh) && /exitNote = why;/.test(nh)
    && /if \(!leaveVR\('no-headset'\)\) \{ exitNote = null; toast\(why, 'warn', 8000\); \}/.test(nh)); }
check('W6b the veil says why while it is up, and the warning toast comes as it goes (probe C3)',
  /xrVeilShow\(on, \(on && exitNote\) \|\| 'leaving VR'\);/.test(fnBody('exitVeilShow')) && /if \(!on && exitNote\) \{ toast\(exitNote, 'warn', 8000\); exitNote = null; \}/.test(fnBody('exitVeilShow')));
check('W7 the entry compile and curtain clock start on the first posed frame (eyes present), not the first presenting frame',
  /\n\s*if \(curtainState\?\.armed && renderer\.xr\.getCamera\(\)\.cameras\.length > 0\) \{ curtainState\.armed = false;/.test(update));
check('W8 the ambient XR pipeline warm skips when a session started while it was queued (withXREyes would skip it anyway)',
  /warm\('xr pipelines', async \(\) => \{\s*if \(presenting\) \{ tee\(/.test(fnBody('warmXRPipelines')));
check('W10 the foveation choice uses the same standalone test as the layer (standaloneUA), so the two cannot disagree',
  /\n\s*\{ const standalone = standaloneUA\(navigator\.userAgent\);\s*\n\s*const fov = CONFIG\.params\.has\('fov'\)/.test(enter) && (enter.match(/standaloneUA\(navigator\.userAgent\)/g) ?? []).length === 2);
{ const mainSrc = readFileSync(fileURLToPath(new URL('../../client/main.js', import.meta.url)), 'utf8').split('\n').filter((l) => !/^\s*\/\//.test(l)).join('\n');
  check("W9 main.js runs updateXR as a frame system (the watch's only ticks come from it)", /\n\s*registerSystem\('xr', \(dt\) => updateXR\(dt\)\);/.test(mainSrc)); }

// ---- three still reads the field we write (a bump that kept the name but stopped reading it would pass L6) ----
const three = readFileSync(fileURLToPath(new URL('../../client/node_modules/three/build/three.webgpu.js', import.meta.url)), 'utf8');
{ const reads = three.split('this._supportsLayers === true').length - 1;
  const at = three.indexOf('} else if ( this._supportsLayers === true ) {'), proj = three.indexOf('createProjectionLayer(', at);
  check('T1 three.webgpu.js chooses createProjectionLayer on _supportsLayers (setSession and per frame)', reads >= 2 && at > 0 && proj > at && proj - at < 2500, { reads, at, proj }); }

S.done();
