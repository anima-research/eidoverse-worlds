// voicemouths.js: the 🎙 cue everyone sees over your head (sendTyping 'mic') is micstate.js roomHears(), the answer the
// HUD glyph's gold gives, never a raw level of its own; and micstate sends no 🎙 of its own, so the cue has one writer.
// Real: micstate.js, micgate.js, voiceconsent.js, voicemouths.js. Stubbed: an AudioContext whose analyser hears `room`,
// net.js (sendTyping records what the room was sent), my avatar, and the transport's carrier (setLaneCarrier).
// Run: BUN_RUNTIME_TRANSPILER_CACHE_PATH=0 bun test/client/voicemouths-cue-test.mjs
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { mock } from "bun:test";
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { pause, until, tryUntil } from '../gate/wait.ts';
GlobalRegistrator.register({ url: "http://localhost/?world=t&name=p" });

// a controlled clock: `skew` moves performance.now on, so a row can stand at a moment past a pause with no waiting
const realNow = performance.now.bind(performance);
let skew = 0;
performance.now = () => realNow() + skew;
const lib = (p) => fileURLToPath(new URL(`../../client/lib/${p}`, import.meta.url));
let room = 0;   // the RMS the stub "microphone" hears right now
let noGraph = false;   // true: this device can't build the gate graph
const targets = [];    // each [value, τ in s] the gate scheduled on its gain
const analyser = () => ({ fftSize: 0, getFloatTimeDomainData(buf) { buf.fill(room); }, connect() {}, disconnect() {} });
mock.module(lib('audio/audioctx.js'), () => ({
  audioContext: () => noGraph ? { currentTime: 0, sampleRate: 48000, state: 'running',
    createAnalyser: analyser, createMediaStreamSource: () => ({ connect() {}, disconnect() {} }) } : ({
    currentTime: 0, sampleRate: 48000, state: 'running',
    createAnalyser: analyser,
    createMediaStreamSource: () => ({ connect() {}, disconnect() {} }),
    createGain: () => ({ gain: { value: 0, setTargetAtTime(v, _t, tau) { this.value = v; targets.push([v, tau]); } }, connect() {}, disconnect() {} }),
    createMediaStreamDestination: () => { const tr = { kind: 'audio', enabled: true, stop() {} }; return { stream: { getTracks: () => [tr], getAudioTracks: () => [tr] } }; },
    createDelay: () => ({ delayTime: { value: 0, setTargetAtTime() {} }, connect() {}, disconnect() {} }),
  }),
}));
// every net.js export as a no-op, except sendTyping: its last state is what the room sees; micSends times each 'mic'
let wire = null;
const micSends = [];
const netSrc = readFileSync(lib('net.js'), 'utf8');
const NET = [...netSrc.matchAll(/^export\s+(?:async\s+)?(?:function\*?|const|let|var|class)\s+([A-Za-z_$][\w$]*)/gm)].map(m => m[1]);
for (const m of netSrc.matchAll(/^export\s*\{([^}]*)\}/gm)) for (const n of m[1].split(',')) { const k = n.trim().split(/\s+as\s+/).pop(); if (k) NET.push(k); }
mock.module(lib('net.js'), () => ({ net: {}, ...Object.fromEntries(NET.filter(n => n !== 'net').map(n => [n, () => {}])),
  sendTyping: (_to, state) => { wire = state; if (state === 'mic') micSends.push(performance.now()); } }));
const me = { voiceLevel: null, typing: null, setTyping(s) { this.typing = s; } };
let body = me;   // null: no body yet
mock.module(lib('player/mybody.js'), () => ({ getMe: () => body }));
mock.module(lib('player/remotes.js'), () => ({ remotes: new Map(), noteSpeaking() {} }));

const vc = await import(lib('audio/voiceconsent.js'));
const ms = await import(lib('audio/micstate.js'));
const mg = await import(lib('audio/micgate.js'));
const { updateVoiceMouths } = await import(lib('audio/voicemouths.js'));
let carried = true;   // the transport carries the lane to the server (voicesfu.js registers the real one)
ms.setLaneCarrier(() => carried);
let frames = setInterval(() => updateVoiceMouths(performance.now()), 16);   // the frame loop (main.js)
const cue = () => wire === 'mic' && me.typing === 'mic';
const noCue = () => wire !== 'mic' && me.typing !== 'mic';

let ok = 0, bad = 0;
const t = (n, cond) => { cond ? ok++ : bad++; console.log(`${cond ? 'ok  ' : 'FAIL'} ${n}${cond ? '' : `  (wire ${wire}, mine ${me.typing}, roomHears ${ms.roomHears()})`}`); };
// each row states what the room hears (roomHears) and what it sees (the cue): the two must agree
const hears = (v) => ms.roomHears() === v;

// ── 1. a gated device lane: the line and push-to-talk decide, not the old fixed 0.045 ──
vc.setMicFloor(0.16);                              // 80%: the line is -12 dBFS ≈ 0.25 RMS
const track = { kind: 'audio', enabled: true, stop() {} };
ms.gateFor({ getTracks: () => [track], getAudioTracks: () => [track] });
ms.setMicLive(true);
room = 0.001; await until('the real gate is ticking on the lane and has learned a quiet room', () => ms.micGateInfo().noise < 0.002);
t('setup: the mic is on and the room is quiet: no 🎙', ms.micOn() && hears(false) && noCue());
room = 0.08; await pause('a level over the old 0.045 but under the 0.25 line has had time to raise the 🎙', 400);
t('under the sensitivity line: the room hears nothing and sees no 🎙', hears(false) && noCue());
room = 0.5; await tryUntil('the gate opens for a loud room', () => ms.roomHears() && cue());
t('over the line: the room hears you and sees 🎙', hears(true) && cue());
// how long the 🎙 outlasts the voice: the hang, then the release fade down to the gate's closed gain (GAIN_CLOSED), where
// the lane stops sending and the gate's tick tells the cue. The fade is read from the τ the gate scheduled on its gain,
// not from the wall clock
room = 0.001; targets.length = 0; const quietAt = performance.now();
await until('the 🎙 clears after the hang and the fade', () => noCue(), { step: 5 });
console.log(`     the 🎙 cleared ${Math.round(performance.now() - quietAt)} ms after the last loud sample on this run's clock (hang ${mg.HANG_MS} ms)`);
t('back to quiet: the 🎙 clears once the gate closes', hears(false) && noCue());
const releaseTau = targets.find(([v]) => v === 0)?.[1];
const fadeMs = Math.round(Math.log(1 / mg.GAIN_CLOSED) * releaseTau * 1000);   // e-folds of τ down to GAIN_CLOSED
t(`the fade after the hang is short: τ ${releaseTau} s, ${fadeMs} ms to GAIN_CLOSED (${mg.GAIN_CLOSED}) (≤ 250)`,
  fadeMs <= 250);
t(`the 🎙 clears soon after the voice stops: hang ${mg.HANG_MS} + fade ${fadeMs} (≤ 550)`,
  mg.HANG_MS + fadeMs <= 550);
t('the 🎙 is taken down with an explicit off (remotes drop it at once, not after their 4 s expiry)', wire === 'off');

vc.setPttMode(true); room = 0.5; await pause('PTT key up: a loud room has had time to raise the 🎙', 400);
t('PTT, key up: loud input raises no 🎙 (the room hears nothing)', hears(false) && noCue());
ms.setPttHeld(true);
t('PTT, key down: the room hears you and sees 🎙 in the same turn as the press (no poll in between)', hears(true) && cue());
ms.setPttHeld(false); await tryUntil('releasing the key clears the 🎙', () => noCue());
t('PTT, key released into a loud room: the 🎙 clears', hears(false) && noCue());
vc.setPttMode(false);

ms.toggleMute(true); room = 0.5; await pause('muted: a loud room has had time to raise the 🎙', 400);
t('muted: no 🎙', hears(false) && noCue());
ms.toggleMute(false); room = 0.001; await tryUntil('quiet after unmute', () => noCue());

// the server drops a moderator-muted speaker at ingress (voicesfubridge.js), whatever the gate does
ms.setModeratorMute(true); room = 0.5; await pause('a moderator mute, loud room: time to raise the 🎙', 400);
t('a moderator\'s voice mute, the gate open: the room hears nothing and sees no 🎙', ms.micGateInfo().speaking === true && hears(false) && noCue());
ms.setModeratorMute(false); await tryUntil('the mute lifted: the 🎙 is back', () => cue());
t('the moderator mute lifted: 🎙 again', hears(true) && cue());
carried = false; await tryUntil('the transport stops carrying the lane: the 🎙 clears', () => noCue());
t('the transport not carrying the lane (no connected sender), the gate open: no 🎙', ms.micGateInfo().speaking === true && hears(false) && noCue());
carried = true; await tryUntil('carried again: the 🎙 is back', () => cue());

// remotes drop a 'mic' 4 s after the last one (nameplate.js setTyping), so a long utterance must keep re-sending it:
// wait for three re-sends (under a cap well past three expiries), and hold every gap, the first from the clock's start,
// to that 4 s expiry
micSends.length = 0;
const sendFrom = performance.now();
await tryUntil('three re-sends of the 🎙 through unbroken speech', () => micSends.length >= 3, { ms: 20000 });
const gaps = micSends.map((x, i) => x - (i ? micSends[i - 1] : sendFrom));
t('unbroken speech re-sends the 🎙, each inside the remotes\' 4 s expiry',
  micSends.length >= 3 && Math.max(...gaps) < 4000 && cue());
ms.setMicLive(false); await tryUntil('the transport turning the device off clears the 🎙', () => noCue());
await pause('device off, loud room: time to raise the 🎙', 400);
t('gated device lane, device off, loud room: no 🎙', hears(false) && noCue());
ms.setMicLive(true); room = 0.001; await tryUntil('quiet again', () => !ms.roomHears() && noCue());

// a hidden tab: rAF stops, so the frame loop stops, while the gate's own interval keeps transmitting
clearInterval(frames);
room = 0.5; await tryUntil('the gate opens with no frames running', () => ms.roomHears() && cue());
t('hidden tab (no frames), loud gated input: the room hears it and sees 🎙', hears(true) && cue());
room = 0.001; await tryUntil('the gate closes with no frames running', () => !ms.roomHears() && noCue());
t('hidden tab, back to quiet: the 🎙 clears', hears(false) && noCue());
frames = setInterval(() => updateVoiceMouths(performance.now()), 16);

// ── 2. a consented raw lane under voice activation transmits under the line: the cue says so, as the glyph does ──
noGraph = true; mg.allowUngated(true);
const rawTrack = { kind: 'audio', enabled: true, stop() {} };
ms.gateFor({ getTracks: () => [rawTrack], getAudioTracks: () => [rawTrack] });
room = 0.01; await tryUntil('a consented raw lane raises the 🎙 under the line', () => cue());
t('consented raw lane, quiet room (under the old 0.045): the room hears it, so 🎙', hears(true) && cue());
mg.allowUngated(false); await tryUntil('revoked consent clears the 🎙', () => noCue());
t('raw lane, consent revoked: the track is off and no 🎙', rawTrack.enabled === false && hears(false) && noCue());
skew += 1600;   // the press comes 1.6 s after any earlier onset, so a once-per-1.5 s announcer could not hide behind its own limit
vc.setPttMode(true); micSends.length = 0;
ms.setPttHeld(true); await pause('a PTT press on the revoked raw lane: time for any 🎙 to be sent', 300);
t('raw lane, consent revoked, PTT press: no 🎙 is sent at all (the track stays off)',
  micSends.length === 0 && rawTrack.enabled === false && hears(false) && noCue());
ms.setPttHeld(false); vc.setPttMode(false);
noGraph = false;

// ── 2b. a client with no body yet (getMe() null) still tells the room ──
body = null; room = 0.001; ms.gateFor({ getTracks: () => [track], getAudioTracks: () => [track] }); ms.setMicLive(true);
await until('the gate has learned a quiet room again', () => ms.micGateInfo().noise < 0.002);
room = 0.5; await tryUntil('no body: the gate opens for a loud room', () => ms.roomHears() && wire === 'mic');
t('no body yet: the room hears you and is sent the 🎙', hears(true) && wire === 'mic');
room = 0.001; await tryUntil('no body: the room stops hearing you', () => !ms.roomHears() && wire === 'off');
t('no body yet: the 🎙 is taken down', hears(false) && wire === 'off');
body = me;

// ── 3. a synth voice has no gate: audible is speaking, and its track and the transport decide the rest ──
window.__sfuMicOn = () => true;   // the transport publishes the synth lane
ms.setMicLive(false);
const synthTrack = { kind: 'audio', enabled: true, stop() {} };
ms.gateFor({ synthetic: true, getTracks: () => [synthTrack], getAudioTracks: () => [synthTrack] });
// the voice gate watches a device lane only: switched to a synth lane, its tick stops (a running tick would learn this
// near-silence as its new floor within one 20 ms tick)
{ const floor = ms.micGateInfo().noise; room = 2e-5;
  await pause('a running gate tick would have learned the new floor', 100);
  t('a device lane switched to a synth lane: the voice gate stops ticking (its floor learns nothing)', ms.micGateInfo().noise === floor); }
room = 0.01; await tryUntil('a quiet synth voice (-40 dBFS) raises the 🎙', () => cue());
t('synth voice quiet (under the old 0.045): the room hears it, so 🎙', hears(true) && cue());
// a synth voice is silent only between chunks, while the next sentence is still being synthesized (tts.js speakChunked);
// it holds longer than the mic's gate, so that dead air doesn't blink the 🎙 mid-utterance
ms.roomHears(); room = 0;   // the last audible sample is now
skew += 500;
t(`synth voice, 500 ms of dead air between sentences (hold ${mg.SYNTH_HANG_MS} ms, the mic's ${mg.HANG_MS}): still heard, so the 🎙 stays`,
  hears(true));
skew += mg.SYNTH_HANG_MS - 500 + 50;
t(`...and ${mg.SYNTH_HANG_MS + 50} ms of it is past the hold: not heard`, hears(false));
room = 0.01; await tryUntil('the next sentence plays', () => cue());
room = 0; await tryUntil('a silent synth voice clears the 🎙 once its hang ends', () => !ms.roomHears() && noCue());
t('synth voice silent: no 🎙', hears(false) && noCue());
// the mic off with a synth provider swaps to the synth lane and keeps publishing it (voicesfu.js sfuMic(false)): the
// HUD glyph is gold there ("mic off — your synthesized voice is going out to the room"), so the 🎙 shows too
window.__sfuMicOn = () => false; room = 0.3;
await tryUntil('a playing synth voice with the transport mic off, the lane carried: 🎙', () => cue());
t('synth voice playing, transport mic off, its track on and carried: the room hears it, so 🎙 (as the gold glyph)', hears(true) && cue());
ms.setLaneEnabled(false); await tryUntil('the transport turns the synth lane off: the 🎙 clears', () => noCue());
t('synth voice playing, the transport turned its track off: no 🎙', synthTrack.enabled === false && hears(false) && noCue());
ms.setLaneEnabled(true); await tryUntil('the synth lane back on: the 🎙 is back', () => cue());
t('setup: the synth voice raises the 🎙 again before the mute', hears(true) && cue());
ms.toggleMute(true); await tryUntil('a muted synth voice clears the 🎙', () => noCue());
t('synth voice playing, muted: no 🎙', hears(false) && noCue());
ms.toggleMute(false);
delete window.__sfuMicOn;

console.log(`${ok} ok, ${bad} failed`);
process.exit(bad ? 1 : 0);
