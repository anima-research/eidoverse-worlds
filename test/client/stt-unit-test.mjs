// test/client/stt-unit-test.mjs — STT push-to-talk and mute/gate contracts consolidated from stt-ptt and stt-mute
// (reusing test/harness/audio-mock.ts).
//   BUN_RUNTIME_TRANSPILER_CACHE_PATH=0 bun test/client/stt-unit-test.mjs
import { fileURLToPath } from 'node:url';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { mock } from 'bun:test';
import { until } from '../gate/wait.ts';
import { installSkewClock, stubAudioContext } from '../harness/audio-mock.ts';
import { withFakeClock } from '../harness/fake-clock.ts';
import { suite } from '../gate/suite.ts';

GlobalRegistrator.register({ url: 'http://localhost/?world=t&name=p' });

const clock = installSkewClock();
const lib = (p) => fileURLToPath(new URL(`../../client/lib/${p}`, import.meta.url));
const said = [];
mock.module(lib('net.js'), () => ({
  say: (text) => { said.push(text); }, sendTyping: () => {}, sendRequest: async () => ({ ok: true }), net: {},
}));
const hints = [];
mock.module(lib('ui/ui.js'), () => ({ flashHint: (m) => { hints.push(m); } }));
const chat = [];
mock.module(lib('ui/chat.js'), () => ({ logChat: (_who, m) => { chat.push(m); } }));
const { state: audio, audioContext } = stubAudioContext();
mock.module(lib('audio/audio-ctx.js'), () => ({ audioContext }));

let rec = null;
class FakeSR {
  static lateEnd = false; static failStart = false;
  constructor() { rec = this; this.running = false; this.starts = 0; }
  start() {
    if (FakeSR.failStart) throw new Error('InvalidStateError');
    if (this.running) throw new Error('already started'); this.running = true; this.starts++; this.onstart?.();
  }
  stop() {
    if (!this.running) return; this.running = false; this.flush?.(); this.flush = null;
    if (FakeSR.lateEnd) this.endNow = () => this.onend?.(); else this.onend?.();
  }
  abort() { if (!this.running) return; this.running = false; this.flush = null; this.onend?.(); }
  final(text) { const r = [{ transcript: text }]; r.isFinal = true; this.onresult?.({ resultIndex: 0, results: [r] }); }
}
window.SpeechRecognition = FakeSR;
window.__sfuMicOn = () => true;

localStorage.clear();
const vc = await import(lib('audio/voice-consent.js'));
const ms = await import(lib('audio/mic-state.js'));
const { setSTT } = await import(lib('audio/stt.js'));
const { bus, setErrorSink } = await import(lib('base.js'));

const S = suite('stt-unit');
const t = (n, cond, detail) => S.check(n, cond, detail);
const posted = (s) => said.some((x) => x.includes(s));

// ---- 1. stt-ptt (synthetic audible lane, PTT gating, late-onend & error handling) ----
{
  ms.gateFor({ synthetic: true, getTracks: () => [{ enabled: true, readyState: 'live' }], audibleAt: () => Infinity });
  ms.setLaneCarrier(() => true);

  vc.setSttConsent(true);
  bus.emit('audio:mic', true);
  t('setup: a recognizer was built and started', !!rec && rec.running);
  rec.final('open line');
  t('VAD: a final result is posted', posted('open line'));

  vc.setPttMode(true);
  rec.final('key up one');
  t('PTT key up: a final result is NOT posted', !posted('key up one'));
  t('PTT key up: the recognizer is not listening', !rec.running);

  ms.setPttHeld(true);
  t('PTT held: the recognizer is listening', rec.running);
  rec.final('held line');
  t('PTT held: a final result is posted', posted('held line'));

  rec.flush = () => rec.final('tail heard while held');
  ms.setPttHeld(false);
  t('PTT release: speech heard while held still posts', posted('tail heard while held'));
  t('PTT release: the recognizer stops listening', !rec.running);
  rec.final('after release');
  t('PTT released: a late final result is NOT posted', !posted('after release'));

  vc.setPttMode(false);
  t('VAD again: the recognizer listens', rec.running);
  rec.final('vad again');
  t('VAD again: a final result is posted', posted('vad again'));

  FakeSR.lateEnd = true;
  const old = rec;
  vc.setSttConsent(false);
  vc.setSttConsent(true);
  const fresh = rec;
  t('race setup: a new recognizer replaced the old one and listens', fresh !== old && fresh.running);
  old.endNow();
  vc.setPttMode(true);
  t('race: arming PTT after the old onend still stops the new recognizer', !fresh.running);
  fresh.endNow?.();
  vc.setPttMode(false);
  FakeSR.lateEnd = false;

  const toasts = [];
  setErrorSink((ctx, m) => { toasts.push(`${ctx}: ${m}`); });
  vc.setSttConsent(false);
  FakeSR.failStart = true;
  hints.length = 0; toasts.length = 0;
  const quiet = console.error; console.error = () => {};
  try { vc.setSttConsent(true); } finally { console.error = quiet; FakeSR.failStart = false; }
  t('start() throws: a hint names the failure', hints.some((m) => /captions/.test(m) && /InvalidStateError/.test(m)));
  t('start() throws: no second, error-toast report of it', toasts.length === 0, JSON.stringify(toasts));

  vc.setSttConsent(true);
  const gone = rec;
  vc.setSttConsent(false);
  hints.length = 0;
  let threw = null;
  console.error = () => {};
  try { gone.onerror?.({ error: 'language-not-supported' }); } catch (e) { threw = e; } finally { console.error = quiet; }
  t('a late language-not-supported after captions off names the language, and does not throw', !threw && hints.some((m) => /no recognizer for /.test(m)), String(threw));

  setErrorSink(null);
  said.length = 0; hints.length = 0;
}

// ---- 2. stt-mute (device lane through real micgate + skew clock, mute & roomHears latch) ----
{
  vc.setMicFloor(0.16);
  const track = { kind: 'audio', enabled: true, stop() {} };
  ms.gateFor({ getTracks: () => [track], getAudioTracks: () => [track] });
  ms.setMicLive(true);
  let carried = true;
  ms.setLaneCarrier(() => carried);
  audio.room = 0.001; await until('the gate has learned a quiet room', () => ms.micGateInfo().noise < 0.002);
  // waits for the announcement, not only the state: stt.js acts on it, and on a slow machine it comes later
  let announced = ms.roomHears(); bus.on('audio:room-hears', (on) => { announced = on; });
  const speak = () => { audio.room = 0.5; return until('the room hears you', () => ms.roomHears() && announced); };
  const hush = () => { audio.room = 0.001; return until('the gate has closed (hang and fade)', () => !ms.roomHears() && !announced); };

  vc.setSttConsent(true);
  bus.emit('audio:mic', true);
  t('mute setup: a recognizer was built and started', !!rec && rec.running);

  t('setup: the room does not hear a quiet voice', !ms.roomHears());
  rec.final('below the gate');
  t('a final result the room never heard is NOT posted', !posted('below the gate'));
  t('...and leaves a mark in the caption diagnostics, not the chat', /drop:unheard×1/.test(window.__sttTally()));

  await speak();
  rec.final('open line');
  t('unmuted: a final result is posted', posted('open line'));

  const inflight = rec;
  ms.toggleMute(true);
  inflight.onresult?.({ resultIndex: 0, results: [Object.assign([{ transcript: 'in flight at mute' }], { isFinal: true })] });
  t('muted: a result arriving after mute is NOT posted', !posted('in flight at mute'));
  t('muted: the recognizer lets go of the mic', !inflight.running);

  ms.toggleMute(false);
  t('unmuted: the recognizer listens again', !!rec && rec.running);
  await speak();
  rec.final('after unmute');
  t('unmuted: a final result is posted again', posted('after unmute'));

  await hush(); clock.advance(6000);
  ms.setModeratorMute(true);
  audio.room = 0.5; await until('the gate open under the mute', () => ms.roomHearsDespiteModerator() && !ms.roomHears());
  rec.final('under a voice mute');
  t('a moderator\'s voice mute: captions still post (a chat mute is what refuses them), and the recognizer keeps listening',
    posted('under a voice mute') && rec.running);
  ms.setModeratorMute(false);

  await hush(); clock.advance(6000);
  await speak();
  await hush();
  rec.final('heard then finalized');
  t('a final result the room heard in the 5 s before it is posted, though the room no longer hears you', posted('heard then finalized'));

  clock.advance(6000);
  await speak(); await hush();
  await speak(); await hush();
  rec.final('quick first');
  rec.final('quick second');
  t('two heard phrases finalized late, together: both post (a final does not use up what the room heard)',
    posted('quick first') && posted('quick second'));

  { await speak();
    let unheardPosted = false;
    withFakeClock({ perf: true }, () => {
      ms.roomHeardAt();
      carried = false; ms.roomHeardAt();
      rec.stop();
      rec.final('same millisecond, unheard');
      unheardPosted = posted('same millisecond, unheard');
      carried = true; ms.roomHeardAt();
      rec.stop();
      rec.final('same millisecond, heard now');
    });
    t('a session starting in the same millisecond the room stopped hearing you: its unheard final is NOT posted', !unheardPosted);
    t('...and a session starting in the millisecond the room hears you: its final posts', posted('same millisecond, heard now'));
    await hush(); }

  await speak();
  await hush();
  const before = rec.starts;
  rec.stop();
  t('setup: the recognizer restarted after its session ended', rec.running && rec.starts === before + 1);
  rec.final('next session unheard');
  t('the latch resets when a session ends: an unheard result in the next one is NOT posted', !posted('next session unheard'));

  await speak();
  await hush();
  clock.advance(4000);
  rec.final('four seconds on');
  t('a final 4 s after the room last heard you posts (a final lands a while after the speech it ends)', posted('four seconds on'));
  await speak();
  await hush();
  clock.advance(6000);
  rec.final('six seconds on');
  t('a final 6 s after the room last heard you, with nothing heard since, is NOT posted', !posted('six seconds on'));

  vc.setPttMode(true);
  t('setup: PTT armed, key up: the room hears nothing and the recognizer is idle', !ms.roomHears() && !rec.running);
  ms.setPttHeld(true);
  const heldWhile = ms.roomHears();
  const upAt = performance.now() + 30;
  while (performance.now() < upAt) { /* the key held 30 ms, with no turn of the event loop */ }
  rec.flush = () => rec.final('a quick press');
  ms.setPttHeld(false);
  t('a word spoken in a press with no timer turn in it, finalized on the release: the room heard it, so it posts',
    heldWhile && posted('a quick press'));
  vc.setPttMode(false);

  const old = rec;
  old.stop = function () { this.running = false; };
  setSTT(false); setSTT(true);
  const fresh = rec, freshStarts = fresh.starts;
  t('setup: the mic back on built a new recognizer, listening', fresh !== old && fresh.running);
  await speak();
  await hush();
  old.final('said before the mic went off');
  old.onerror?.({ error: 'network' });
  old.onend?.();
  t('the old recognizer\'s late result is NOT posted (the mic went off after it was spoken)', !posted('said before the mic went off'));
  t('...and its late error and end leave the new one alone: no error reported, still listening, not restarted, no failed restart',
    !/err:network/.test(window.__sttTally()) && fresh.running && fresh.starts === freshStarts && !/restart failed/.test(window.__sttLast));
  fresh.final('the new session, heard');
  t('...and the new session keeps what the room heard: its final posts', posted('the new session, heard'));

  { const realST = globalThis.setTimeout, checks = [];
    globalThis.setTimeout = (fn, ms, ...a) => (ms === 4000 ? (checks.push(fn), 0) : realST(fn, ms, ...a));
    try { setSTT(false); setSTT(true); } finally { globalThis.setTimeout = realST; }
    const stale = rec;
    stale.stop = function () { this.running = false; };
    setSTT(false); setSTT(true);
    hints.length = 0;
    for (const fn of checks) fn();
    stale.onnomatch?.();
    t('a replaced recognizer\'s late 4 s check and its late nomatch are ignored: no contention hint, no mark',
      checks.length === 1 && rec !== stale && hints.length === 0 && !/NO audio|nomatch/.test(window.__sttLast)); }

  { const before = window.__sttTally();
    rec.flush = () => rec.final('flushed by the stop');
    setSTT(false);
    t('captions off: a final stop() delivers is the old session\'s (not posted, not counted)',
      !posted('flushed by the stop') && window.__sttTally() === before);
    setSTT(true); }

  // the browser's speech service is unreachable (Edge, 2026-12-22: it redialled without a pause and said so each time)
  { await hush(); setSTT(false); setSTT(true); hints.length = 0; chat.length = 0;
    const fail = () => { rec.running = false; rec.onerror?.({ error: 'network' }); rec.onend?.(); };
    const told = () => hints.filter((m) => /speech service/.test(m)).length;
    const n0 = rec.starts;
    fail();
    t('service unreachable: it says your words are not becoming text, and does not redial while you are quiet', told() === 1 && rec.starts === n0 && !rec.running, JSON.stringify({ hints, starts: rec.starts - n0 }));
    await speak(); fail(); await hush(); await speak(); fail();
    t('...each thing you say gets its own try and its own hint', rec.starts === n0 + 2 && told() === 3, JSON.stringify({ starts: rec.starts - n0, told: told() }));
    await until('the chat line', () => chat.length > 0);
    t('...and the chat has it once, not once per try', chat.filter((m) => /speech service/.test(m)).length === 1, JSON.stringify(chat));
    await hush(); await speak();
    rec.final('back again');
    t('...it posts what you say once the service answers', posted('back again'));
    rec.running = false; rec.onend?.();
    t('...and then restarts by itself after a silence, as before', rec.running);
    chat.length = 0; fail(); await until('the chat line again', () => chat.length > 0);
    t('...a new failure after it worked is said in the chat again', chat.length === 1);
    await hush(); setSTT(false); setSTT(true); }

  { const realST = globalThis.setTimeout, checks = [];
    globalThis.setTimeout = (fn, ms, ...a) => (ms === 4000 ? (checks.push(fn), 0) : realST(fn, ms, ...a));
    try { setSTT(false); setSTT(true); } finally { globalThis.setTimeout = realST; }
    rec.running = false; rec.onerror?.({ error: 'network' }); rec.onend?.(); hints.length = 0;
    for (const fn of checks) fn();
    t('service unreachable before any audio: the 4 s check does not blame another app for holding the mic', checks.length === 1 && hints.length === 0, JSON.stringify(hints));
    setSTT(false); setSTT(true); }

  { await hush(); setSTT(false); setSTT(true); hints.length = 0; chat.length = 0;
    const n0 = rec.starts, deny = () => { rec.running = false; rec.onerror?.({ error: 'not-allowed' }); rec.onend?.(); };
    deny();
    t('permission denied: it does not ask again while you are quiet', rec.starts === n0 && !rec.running, String(rec.starts - n0));
    FakeSR.failStart = true; await speak(); await hush(); FakeSR.failStart = false;
    await speak();
    t('...and a try that could not even start leaves the next one armed', rec.starts === n0 + 1 && rec.running, String(rec.starts - n0));
    await hush(); setSTT(false); setSTT(true); }

  { const realST = globalThis.setTimeout, checks = [];
    globalThis.setTimeout = (fn, ms, ...a) => (ms === 4000 ? (checks.push(fn), 0) : realST(fn, ms, ...a));
    try { setSTT(false); setSTT(true); rec.stop(); } finally { globalThis.setTimeout = realST; }   // ended and restarted: a second session
    hints.length = 0; checks[0]?.();
    t('the 4 s check of a session that has ended says nothing about the one now running', checks.length === 2 && rec.running && hints.length === 0, JSON.stringify({ n: checks.length, hints }));
    checks[1]?.();
    t('...whose own check still speaks up', hints.length === 1, JSON.stringify(hints)); }

  { ms.toggleMute(true);
    const was = rec;
    setSTT(true);
    t('self-muted: asking for captions builds no recognizer and opens no microphone',
      (rec === null || rec === was) && !(rec?.running) && window.__sttOn() === false);
    ms.toggleMute(false); }
}

S.done();
