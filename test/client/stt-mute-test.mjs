// STT under mute: EXECUTE stt.js with a fake SpeechRecognition and count the `say`s. Your own mute means the room gets
// nothing from you, captions included (micstate.js toggleMute). A moderator's voice mute is the server's, on voice
// only: captions are says, which the moderator's chat mute governs (the server refuses them), so they keep posting.
// Captions post only for speech the room heard (micstate.js roomHears): the recognizer hears you below the voice gate,
// where the room does not, so a final result posts only if the room heard you at some point since the last one.
// The lane is a device lane through the real gate (micstate.js, micgate.js) over a stub AudioContext whose analyser
// hears `room`, as in voicemouths-cue-test.mjs.
//
// Run: BUN_RUNTIME_TRANSPILER_CACHE_PATH=0 bun test/client/stt-mute-test.mjs
import { fileURLToPath } from "node:url";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { mock } from "bun:test";
import { until } from '../gate/wait.ts';
GlobalRegistrator.register({ url: "http://localhost/?world=t&name=p" });

// a controlled clock: `skew` moves performance.now (the latch's clock) on, while the gate is closed, with no waiting
const realNow = performance.now.bind(performance);
let skew = 0;
performance.now = () => realNow() + skew;
const lib = (p) => fileURLToPath(new URL(`../../client/lib/${p}`, import.meta.url));
const said = [];
mock.module(lib('net.js'), () => ({
  say: (text) => { said.push(text); }, sendTyping: () => {}, sendRequest: async () => ({ ok: true }), net: {},
}));
mock.module(lib('ui/ui.js'), () => ({ flashHint: () => {} }));
let room = 0;   // the RMS the stub microphone hears
const node = () => ({ connect() {}, disconnect() {} });
mock.module(lib('audio/audioctx.js'), () => ({
  audioContext: () => ({
    currentTime: 0, sampleRate: 48000, state: 'running',
    createAnalyser: () => ({ ...node(), fftSize: 0, getFloatTimeDomainData(buf) { buf.fill(room); } }),
    createMediaStreamSource: node,
    createGain: () => ({ ...node(), gain: { value: 0, setTargetAtTime(v) { this.value = v; } } }),
    createMediaStreamDestination: () => { const tr = { kind: 'audio', enabled: true, stop() {} }; return { ...node(), stream: { getTracks: () => [tr], getAudioTracks: () => [tr] } }; },
    createDelay: () => ({ ...node(), delayTime: { value: 0, setTargetAtTime() {} } }),
  }),
}));

// the recognizer: `running` is whether it holds the mic; final() delivers a result as Chrome would; stop() delivers
// what `flush` holds (the speech it heard before the stop) and then ends
let rec = null;
class FakeSR {
  constructor() { rec = this; this.running = false; this.starts = 0; }
  start() { if (this.running) throw new Error('already started'); this.running = true; this.starts++; this.onstart?.(); }
  stop() { if (!this.running) return; this.running = false; this.flush?.(); this.flush = null; this.onend?.(); }
  abort() { if (!this.running) return; this.running = false; this.flush = null; this.onend?.(); }
  final(text) { const r = [{ transcript: text }]; r.isFinal = true; this.onresult?.({ resultIndex: 0, results: [r] }); }
}
window.SpeechRecognition = FakeSR;
window.__sfuMicOn = () => true;   // the transport's answer ignores mute: the device stays published while muted

localStorage.clear();
const vc = await import(lib('audio/voiceconsent.js'));
const ms = await import(lib('audio/micstate.js'));
const { setSTT } = await import(lib('audio/stt.js'));
const { bus } = await import(lib('base.js'));

vc.setMicFloor(0.16);   // the line at ≈ 0.25 RMS
const track = { kind: 'audio', enabled: true, stop() {} };
ms.gateFor({ getTracks: () => [track], getAudioTracks: () => [track] });
ms.setMicLive(true);
ms.setLaneCarrier(() => true);
room = 0.001; await until('the gate has learned a quiet room', () => ms.micGateInfo().noise < 0.002);
const speak = () => { room = 0.5; return until('the room hears you', () => ms.roomHears()); };
const hush = () => { room = 0.001; return until('the gate has closed (hang and fade)', () => !ms.roomHears()); };

let ok = 0, bad = 0;
const t = (n, cond) => { cond ? ok++ : bad++; console.log(`${cond ? 'ok  ' : 'FAIL'} ${n}`); };
const posted = (s) => said.some((x) => x.includes(s));

vc.setSttConsent(true);
bus.emit('audio:mic', true);
t('setup: a recognizer was built and started', !!rec && rec.running);

// below the gate: the recognizer hears what the room never did
t('setup: the room does not hear a quiet voice', !ms.roomHears());
rec.final('below the gate');
t('a final result the room never heard is NOT posted', !posted('below the gate'));
t('...and leaves a mark in the caption diagnostics, not the chat', /drop:unheard×1/.test(window.__sttTally()));

await speak();
rec.final('open line');
t('unmuted: a final result is posted', posted('open line'));

// a result already in flight when mute lands: the emit gate must refuse it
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

ms.setModeratorMute(true);
rec.final('under a voice mute');
t('a moderator\'s voice mute: captions still post (a chat mute is what refuses them), and the recognizer keeps listening',
  posted('under a voice mute') && rec.running);
ms.setModeratorMute(false);

// heard, then finalized after the voice went quiet (Chrome finalizes on the silence after speech)
await speak();
await hush();
rec.final('heard then finalized');
t('a final result the room heard at some point since the last one is posted', posted('heard then finalized'));

// two quick phrases, both heard, whose finals both land after the second has ended (a slow recognizer): both post
skew += 6000;   // nothing heard for a while
await speak(); await hush();
await speak(); await hush();
rec.final('quick first');
rec.final('quick second');
t('two heard phrases finalized late, together: both post (a final does not use up what the room heard)',
  posted('quick first') && posted('quick second'));

// a session that ends without a final does not carry what the room heard into the next one
await speak();
await hush();
const before = rec.starts;
rec.stop();
t('setup: the recognizer restarted after its session ended', rec.running && rec.starts === before + 1);
rec.final('next session unheard');
t('the latch resets when a session ends: an unheard result in the next one is NOT posted', !posted('next session unheard'));

// the room heard something (a noise, say) that never became a result: it vouches for a final only for a while
await speak();
await hush();
skew += 4000;
rec.final('four seconds on');
t('a final 4 s after the room last heard you posts (a final lands a while after the speech it ends)', posted('four seconds on'));
await speak();
await hush();
skew += 6000;
rec.final('six seconds on');
t('a final 6 s after the room last heard you, with nothing heard since, is NOT posted', !posted('six seconds on'));

// a push-to-talk press shorter than any timer's turn: the key opens the gate, the room hears the word, and Chrome
// finalizes it as the release stops the recognizer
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

// the mic off and on again (mictoggle.js flipMic, V) before the old recognizer has finished stopping: Chrome delivers
// its last result and its end after the new one has started
const old = rec;
old.stop = function () { this.running = false; };   // ends later, not inside stop()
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

console.log(`\n${ok} ok, ${bad} failed`);
process.exit(bad ? 1 : 0);
