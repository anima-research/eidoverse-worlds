// Push-to-talk: EXECUTE the gate decision under both regimes. Not a source
// grep — the stubs stop at the browser boundary (AudioContext, bus, net) and
// the code under test is the shipped code, same doctrine as
// micstate-test.mjs and for the same reason: every prior mic defect in
// this repo passed source-level checks and failed only when run. The panel's
// dimmed sensitivity row under PTT is mic-meter-gate-test.mjs's, which builds
// the panel.
//
// The observable is micgate's gateOpenness() — the gate's INTENT — and
// gateGainNow(), the gain node's value, which says the decision was written.
// The indicators ("is my voice going out") read micstate.js roomHears(), which
// adds the gain's envelope, the lane's track and the transport: that is
// mic-room-hears-test.mjs's and mic-gate-envelope-test.mjs's to run.
//
// Run: bun test/client/mic-ptt-test.mjs
import { fileURLToPath } from "node:url";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { mock } from "bun:test";
import { until } from "../gate/wait.ts";
GlobalRegistrator.register({ url: "http://localhost/?world=t&name=p" });

// The bus is the REAL one (base.js), deliberately: micstate subscribes to
// 'audio:ptt' to drop a held key on mode exit, and voiceconsent emits it. A
// noop stub would pass a broken subscription silently — the exact class of
// blindness these files keep writing warnings about.
let typed = 0;
mock.module(fileURLToPath(new URL('../../client/lib/net.js', import.meta.url)), () => ({
  sendTyping: () => { typed++; },
  say: () => {}, sendRequest: async () => ({ ok: true }), net: {},   // for mictoggle.js's graph (the stuck-key rows run it)
}));
// Full enough for the gate GRAPH to build (micstate-test.mjs's "none" context lacks
// createGain/createMediaStreamDestination, so its gate is unavailable outside its R rows' built one
// — fine for its questions, blinding for these: an unbuilt gate reports
// openness 0 forever and every assertion below would vacuously pass).
// The analyser reports a level WE set, so the level side of the machine can
// be driven: `room` is the RMS the "microphone" hears right now.
let room = 0, sourceThrows = false;   // sourceThrows: the graph's build fails part-way (a device Web Audio can't read)
let reads = 0;   // the onset machine reads the level once per 20 ms tick, so this counts its ticks
mock.module(fileURLToPath(new URL('../../client/lib/audio/audioctx.js', import.meta.url)), () => ({
  audioContext: () => ({
    currentTime: 0, sampleRate: 48000, state: 'running',
    createAnalyser: () => ({ fftSize: 0, getFloatTimeDomainData(buf) { reads++; buf.fill(room); }, connect() {}, disconnect() {} }),
    createMediaStreamSource: () => { if (sourceThrows) throw new Error('no source'); return { connect() {}, disconnect() {} }; },
    createGain: () => ({ gain: { value: 0, setTargetAtTime(v) { this.value = v; } }, connect() {}, disconnect() {} }),
    createMediaStreamDestination: () => ({ stream: { getTracks: () => [], getAudioTracks: () => [] } }),
    createDelay: () => ({ delayTime: { value: 0, setTargetAtTime() {} }, connect() {}, disconnect() {} }),
  }),
}));

localStorage.clear();
const vc = await import('../../client/lib/audio/voiceconsent.js');
const ms = await import('../../client/lib/audio/micstate.js');
const mg = await import('../../client/lib/audio/micgate.js');

const track = { kind: 'audio', enabled: true, stop() {} };
const stream = { getTracks: () => [track], getAudioTracks: () => [track] };

let ok = 0, bad = 0;
const t = (n, cond) => { cond ? ok++ : bad++; console.log(`${cond ? 'ok  ' : 'FAIL'} ${n}`); };

// the gate's intent AND what reached the gain (#260 house I246): the stub's setTargetAtTime lands at once, so a write that
// never happened shows here even when the intent says it should have
const gate = (v) => mg.gateOpenness() === v && mg.gateGainNow() === v;

// the onset gate times its onset age, hang and rate limit on performance.now (micgate.js makeOnsetGate), so both
// clocks move together, each starting 60 s behind its real reading
const realNow = Date.now, base = realNow() - 60_000;
const realPerf = performance.now.bind(performance), perfBase = realPerf() - 60_000;
let skew = 0;
Date.now = () => base + skew;
performance.now = () => perfBase + skew;
try {
  ms.gateFor(stream);   // lane up, device live — the state every case below assumes

  // ── voice activation (the default): the key is NOT the gate ────────────────
  ms.setPttHeld(true);
  t('VA mode: holding the key does not open the gate', gate(0));
  ms.setPttHeld(false);

  // ── PTT: the key IS the gate ───────────────────────────────────────────────
  // The announce assertions ride the FIRST press: the 🎙 shares its 1500ms
  // rate-limit with the onset watcher through _lastOnset, so any earlier press
  // in this file would eat the window and make "did it announce" untestable.
  vc.setPttMode(true);
  t('PTT armed: gate starts closed', gate(0));
  typed = 0;
  ms.setPttHeld(true);
  t('PTT: press opens', gate(1));
  t('press announces the 🎙 gesture', typed === 1);
  ms.setPttHeld(false);
  t('PTT: release closes', gate(0));
  ms.setPttHeld(true);   // re-press inside the 1500ms window
  t('rapid re-press does not spam the announce', typed === 1);
  ms.setPttHeld(false);

  // ── mute outranks the key, exactly as it outranks speech ───────────────────
  ms.toggleMute(true);
  ms.setPttHeld(true);
  t('PTT: mute is authoritative over a held key', gate(0));
  // The pill must not lie: held + muted is NOT speaking, whatever the key says.
  t('PTT: held+muted reports speaking:false (agrees with the gate at 0)', ms.micGateInfo().speaking === false);
  ms.toggleMute(false);
  ms.setPttHeld(false); ms.setPttHeld(true);   // re-press now that mute is off
  t('PTT: unmuted re-press opens again', gate(1));
  t('PTT: unmuted+held reports speaking:true', ms.micGateInfo().speaking === true);

  // ── the transport's mic OFF outranks the key, exactly as mute does ─────────
  // setMicLive is how a transport reports device liveness (voicesfu.js sfuMic).
  // The lane is retained across OFF, so `_lane && !_muted` alone kept saying
  // "on": a held key drove the gain open over a device the transport had
  // disabled, and the pill said speaking:true (Mica, #148 round 3). Liveness is
  // the third leg of micOn() and the gate's authority must be the same answer.
  ms.setMicLive(false);
  t('PTT: held → mic OFF closes the gate', gate(0));
  t('PTT: held → mic OFF reports speaking:false', ms.micGateInfo().speaking === false);
  ms.setPttHeld(false); ms.setPttHeld(true);
  t('PTT: a fresh press while the mic is OFF does not open', gate(0));
  ms.setMicLive(true);
  t('PTT: mic ON while held reopens — the regime is restored on the report, not on the next tick', gate(1));
  t('PTT: …and reports speaking:true again', ms.micGateInfo().speaking === true);

  // ── leaving the mode must not leave a phantom finger on the gate ───────────
  vc.setPttMode(false);
  t('mode exit drops the held key', ms.pttHeld() === false);
  t('mode exit closes the gate', gate(0));

  // ── the level side keeps running under PTT but must drive NOTHING ──────────
  // The onset machine (micgate.js makeOnsetGate) is ONE machine for both
  // regimes: the meter and noise floor learn either way, and the level's own
  // verdict — open the gate, fire the 🎙 — is what a held key replaces. Speech
  // next to an un-pressed key is exactly what the person who chose PTT does
  // not want the room to get; if the level's 🎙 fired, the pill over their
  // head would claim the room heard something it did not.
  //
  const ticks = (n, what) => { const from = reads; return until(`waiting for ${n} onset ticks: ${what}`, () => reads >= from + n); };
  const speak = async () => {
    room = 0.5;
    skew += 1600;
    await ticks(10, 'The machine learns the room for 8 ticks, and then judges the level on the next tick.');
  };
  const hush = async () => {
    room = 0;
    await ticks(1, 'A silent tick runs, and it clears the onset state.');
    await until('Silence closes the gate, because micgate reads a level of 0 as muted.', () => gate(0));
  };
  // Re-arm the lane so the machine restarts its learn window on a quiet room.
  ms.gateRelease(); room = 0; ms.gateFor(stream);
  vc.setPttMode(true);
  typed = 0;
  await speak();
  skew += 100;
  await ticks(2, 'The machine judges the level again when the opening is 100 ms old.');
  { const i = ms.micGateInfo();
    t('Setup: under push-to-talk, the machine has judged the speech. Its noise floor now equals the level it hears, and that level is over the threshold.', i.noise === i.level && i.level >= i.on); }
  t('PTT: speech without the key does not open the gate', gate(0));
  t('PTT: speech without the key does not fire the 🎙', typed === 0);
  t('PTT: info().speaking agrees with the audio (closed)', ms.micGateInfo().speaking === false);
  await hush();
  // The same room, the same machine, the level regime: proves the level side
  // was alive under PTT (its floor was learning) and that the guard above is
  // the mode, not a dead meter.
  vc.setPttMode(false);
  typed = 0;
  await speak();
  t('VA: the same speech opens the gate', gate(1));
  skew += 59;
  await ticks(2, 'The gate has now been open for 59 ms.');
  t('At 59 ms after the gate opens, the 🎙 has not been sent yet.', gate(1) && typed === 0);
  skew += 1;
  await ticks(2, 'The gate has now been open for 60 ms.');
  t('In voice activation, the 🎙 is sent once the gate has been open for 60 ms.', typed === 1);
  const firedAt = Date.now();
  t('VA: info().speaking agrees with the audio (open)', ms.micGateInfo().speaking === true);
  room = 0.01;
  await ticks(2, 'A level under the threshold arrives.');
  skew += 700;
  await ticks(2, 'The clock is now 700 ms past the last loud tick.');
  t('In voice activation, a level under the threshold keeps the gate open for the whole 700 ms hang.', gate(1));
  skew += 1;
  await ticks(2, 'The clock is now 701 ms past the last loud tick.');
  t('In voice activation, the gate closes 1 ms after the hang ends.', gate(0));
  await hush();
  typed = 0;
  room = 0.5;
  await ticks(2, 'The gate opens again while the rate limit is still running.');
  skew += firedAt + 1500 - Date.now();
  await ticks(2, 'The clock is now exactly 1.5 s after the last 🎙.');
  t('At exactly 1.5 s after the last 🎙, the open gate still sends no new 🎙.', gate(1) && typed === 0);
  skew += 1;
  await ticks(2, 'The clock is now 1 ms past the rate limit.');
  t('In voice activation, the 🎙 is sent 1 ms after the rate limit ends.', typed === 1);
  await hush();
  t('In voice activation, silence closes the gate at once, because micgate reads a level of 0 as muted.', gate(0));
} finally { Date.now = realNow; performance.now = realPerf; }
t('After the test restores both real clocks, the onset machine has no time stamps in the future.', base + skew < Date.now() && perfBase + skew < performance.now());

// ── the stuck-key class: a key-up and a window blur both drop the hold ─────
// EXECUTED against the real mictoggle.js (#260 house I247: these were regexes over its source): its window listeners are
// the shipped ones, driven with real events. Alt-tab with the key down is how every PTT implementation ships an open mic
// that says it is closed.
// ui.js (reached through mictoggle's graph) takes its HUD elements at load: the page's shell, empty
for (const id of ['hud', 'loading', 'toasts', 'hintbar', 'door', 'help', 'dock', 'touch']) { const d = document.createElement('div'); d.id = id; document.body.append(d); }
const MT = await import('../../client/lib/audio/mictoggle.js');
// a glyph's pin is stored where the next load reads it (dock-test reads its stub's memory, not this)
MT.setGlyphPinned('mic', false);
t('mictoggle: unpinning the mic glyph is stored (ew-mic-pinned = 0) and reported unpinned (the load-time read of that key is not re-run here)', localStorage.getItem('ew-mic-pinned') === '0' && MT.glyphPinned('mic') === false);
MT.setGlyphPinned('mic', true);
t('mictoggle: …and pinning it again stores 1', localStorage.getItem('ew-mic-pinned') === '1' && MT.glyphPinned('mic') === true);
vc.setPttMode(true);
const key = (type) => window.dispatchEvent(new KeyboardEvent(type, { code: 'KeyV', key: 'v', bubbles: true }));
key('keydown');
t('mictoggle: V held under PTT holds the key (the setup)', ms.pttHeld() === true && gate(1));
key('keyup');
t('mictoggle: keyup releases the hold', ms.pttHeld() === false && gate(0));
key('keydown');
const heldAgain = ms.pttHeld() === true;
window.dispatchEvent(new Event('blur'));
t('mictoggle: window blur releases the hold', heldAgain && ms.pttHeld() === false && gate(0));
// A focused CHECKBOX is not typing. The panel's push-to-talk box keeps focus
// after the click, so a guard that skips V for any INPUT eats the first press
// of the mode you just enabled (found by ear 2026-09-10). Text-like inputs and
// editable regions are typing.
for (const [what, make, typing] of [
  ['the push-to-talk checkbox', () => Object.assign(document.createElement('input'), { type: 'checkbox' }), false],
  ['a range slider', () => Object.assign(document.createElement('input'), { type: 'range' }), false],
  ['a text input', () => Object.assign(document.createElement('input'), { type: 'text' }), true],
  ['an input with no type', () => document.createElement('input'), true],
  ['a textarea', () => document.createElement('textarea'), true],
  ['a contenteditable region', () => Object.assign(document.createElement('div'), { contentEditable: 'true', tabIndex: 0 }), true],
]) {
  const el = make(); document.body.append(el); el.focus();
  const focused = document.activeElement === el;
  key('keydown');
  t(`mictoggle: with ${what} focused, pressing V ${typing ? 'counts as typing, so the key is not held' : 'holds the push-to-talk key'}.`, focused && ms.pttHeld() === !typing);
  key('keyup'); el.blur(); el.remove();
}
vc.setPttMode(false);

// ── the graph fails part-way and the person allowed ungated voice: PTT still closes the raw track ──
{ const raw = { kind: 'audio', enabled: true, stop() {} }, rs = { getTracks: () => [raw], getAudioTracks: () => [raw] };
  sourceThrows = true; mg.allowUngated(true);
  const out = mg.gateStream(rs, () => 0);
  const closed = mg.driveRawTracks(false);
  t('a graph that throws part-way, ungated allowed: the raw stream is the lane and PTT released disables its track', out === rs && closed === true && raw.enabled === false);
  sourceThrows = false; mg.allowUngated(false); mg.release(); }

console.log(`\n${ok} ok, ${bad} failed`);
process.exit(bad ? 1 : 0);
