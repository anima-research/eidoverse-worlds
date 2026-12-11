// micstate.js + micgate.js EXECUTED, one process: the transport seam, every micstate.js export (row E20 holds that; micgate's
// own setMonitorDelay isn't called), the ungated lane, release. Stubs stop at
// the browser boundary (AudioContext, net); `ctx` picks which AudioContext the next gateFor meets. PTT: mic-ptt-test.mjs.
import { fileURLToPath } from "node:url";
import { readFileSync } from "node:fs";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { mock } from "bun:test";
import { pause, tryUntil } from "../gate/wait.ts";
import { suite } from "../gate/suite.ts";
GlobalRegistrator.register({ url: "http://localhost/?world=t&name=p" });
const lib = (f) => fileURLToPath(new URL(`../../client/lib/${f}`, import.meta.url));

mock.module(lib("net.js"), () => ({ sendTyping: () => {}, say: () => {}, sendRequest: async () => ({ ok: true }), net: {} }));
const mkTrack = (label) => ({ kind: "audio", label, enabled: true, stopped: false, readyState: "live", stop() { this.stopped = true; } });
const mkStream = (label, synthetic = false) => { const t = mkTrack(label); return { synthetic, _t: t, getTracks: () => [t], getAudioTracks: () => [t] }; };
const node = () => ({ connect() {}, disconnect() {}, gain: { value: 0, setTargetAtTime() {} }, delayTime: { value: 0, setTargetAtTime() {} } });
let reads = 0;   // the onset machine reads the level once per 20 ms tick: a count of its ticks
const ticks = (n, what) => { const from = reads; return tryUntil(`${n} onset ticks run ${what}`, () => reads >= from + n); };
// "none": no createMediaStreamDestination, so the gate graph cannot build; "full": the graph builds and each destination
// is a DISTINCT lane stream (else the release rows are vacuous)
let ctx = "none", analyserFails = false;
mock.module(lib("audio/audioctx.js"), () => ({
  audioContext: () => ({
    currentTime: 0, sampleRate: 48000, state: "running", destination: node(),
    createAnalyser: () => { if (analyserFails) throw new Error("no analyser"); return { fftSize: 0, getFloatTimeDomainData() { reads++; }, connect() {}, disconnect() {} }; },
    createMediaStreamSource: () => node(),
    ...(ctx === "full" ? { createGain: node, createDelay: node, createMediaStreamDestination: () => ({ ...node(), stream: mkStream("lane") }) } : {}),
  }),
}));
// ui.js takes its HUD elements at load; flashHint is wrapped so the no-relay hint can be heard
for (const id of ["hud", "loading", "toasts", "hintbar", "door", "help", "dock", "touch"]) { const d = document.createElement("div"); d.id = id; document.body.append(d); }
const hints = [];
const realUi = await import("../../client/lib/ui/ui.js");
mock.module(lib("ui/ui.js"), () => ({ ...realUi, flashHint: (msg) => hints.push(msg) }));

localStorage.clear();
const vc = await import("../../client/lib/audio/voiceconsent.js");
const mg = await import("../../client/lib/audio/micgate.js");
const m = await import("../../client/lib/audio/micstate.js");
const { bus } = await import("../../client/lib/base.js");   // micstate emits on base.js's bus
const emitted = [];
bus.on("audio:mic", (v) => emitted.push(["audio:mic", v]));
const { check, done } = suite("micstate");

// ── the single transport (#132): no hook → an honest hint; the SFU hook IS the transport; no mesh residue ──────────────
const src = readFileSync(new URL("../../client/lib/audio/micstate.js", import.meta.url), "utf8");
check("T1 micstate has NO import of the deleted mesh (voice.js) — code or dynamic",
  !/import\s*\(\s*['"]\.\/voice\.js['"]\s*\)/.test(src) && !/from\s+['"]\.\/voice\.js['"]/.test(src));
check("T2 precondition: no transport hook installed", typeof window.__sfuMic !== "function");
check("T3 micOn() starts false", m.micOn() === false);
const none = await m.toggleMic();
check("T4 toggleMic without a transport returns the (false) current state, no throw", none === false);
check("T5 …and did not claim the mic went live", m.micOn() === false);
let sfuCalls = 0, sfuOn = false;
window.__sfuMic = async () => { sfuCalls++; sfuOn = !sfuOn; m.setMicLive(sfuOn); return sfuOn; };
const s1 = await m.toggleMic();
check("T6 with __sfuMic installed, toggleMic calls it", sfuCalls === 1);
check("T7 …returns its resulting state", s1 === true);
check("T8 …emits audio:mic with that state", emitted.some(([ev, v]) => ev === "audio:mic" && v === true));
const s2 = await m.toggleMic();
check("T9 OFF→ back through the same hook", sfuCalls === 2 && s2 === false);
const s3 = await m.toggleMic();
check("T10 ON→OFF→ON completes through the single transport", s3 === true);
// a world with NO voice relay, hook installed (gym 10-17): the server's refusal (__voiceRelayAbsent) wins over the hook
await m.toggleMic();   // back to OFF
const callsBefore = sfuCalls; hints.length = 0;
window.__voiceRelayAbsent = true;
const absent = await m.toggleMic();
await tryUntil("the lazy ui.js import lands its hint", () => hints.length > 0, { ms: 2000, step: 5 });
check("T11 no relay: toggleMic does not hand the press to a transport that cannot exist", sfuCalls === callsBefore, `calls ${sfuCalls - callsBefore}`);
check("T12 no relay: …returns the honest current state (off)", absent === false);
check("T13 no relay: …and SAYS so — the no-voice-relay hint, not silence", hints.some((h) => /no voice relay/.test(h)), JSON.stringify(hints));
delete window.__voiceRelayAbsent;
// house I111 (#260): the no-relay guard is for turning ON; a live mic must still switch OFF through the hook
m.gateFor({ synthetic: true }); m.setMicLive(true); sfuOn = true;
check("T14 precondition: the mic is live", m.micOn() === true);
window.__voiceRelayAbsent = true;
const callsLive = sfuCalls;
const off = await m.toggleMic();
check("T15 no relay, mic live: the press goes to the hook and turns it off", sfuCalls === callsLive + 1 && off === false && m.micOn() === false, `calls ${sfuCalls - callsLive}, returned ${off}, micOn ${m.micOn()}`);
delete window.__voiceRelayAbsent;
delete window.__sfuMic;

// ── every export CALLED, not grepped: the extraction once left free variables that only threw when run ─────────────────
const ran = (f) => { try { f(); return ""; } catch (e) { return `${e.constructor.name}: ${e.message}`; } };
const xs = mkStream("exec");
let r;
r = ran(() => m.micAnalyserLevel()); check("E1 micAnalyserLevel() runs", !r, r);
r = ran(() => m.micOn()); check("E2 micOn() runs", !r, r);
r = ran(() => m.isMuted()); check("E3 isMuted() runs", !r, r);
let lane0;
r = ran(() => { lane0 = m.gateFor(xs); });
check("E4 gateFor(stream) runs, and on a context that cannot build the gate, unconsented, fails CLOSED", !r && lane0 === null && m.gateIsUnavailable(), r || String(lane0));
r = ran(() => m.micAnalyserLevel()); check("E5 micAnalyserLevel() with a lane runs", !r, r);
r = ran(() => m.toggleMute(true)); check("E6 toggleMute(true) runs", !r && m.isMuted() === true, r);
r = ran(() => m.toggleMute(false)); check("E7 toggleMute(false) runs", !r && m.isMuted() === false, r);
r = ran(() => m.selfMonitoring()); check("E8 selfMonitoring() runs", !r, r);
r = ran(() => m.gateRelease()); check("E9 gateRelease() runs", !r, r);
r = ran(() => m.releaseMicrophone()); check("E10 releaseMicrophone() runs", !r, r);
r = ran(() => m.selfMonitor(false)); check("E11 selfMonitor(false) runs", !r, r);
r = ran(() => { m.pttHeld(); m.ungatedAllowed(); m.rawMicStream(); m.micDeviceLive(); m.micDeviceLevel(); }); check("E12 pttHeld / ungatedAllowed / rawMicStream / micDeviceLive / micDeviceLevel run", !r, r);

// ── the UNGATED lane (#148): the graph cannot build and raw was consented, so PTT drives the raw track's `enabled` ──────
const track = mkTrack("ungated");
const stream = { getTracks: () => [track], getAudioTracks: () => [track] };
// PTT armed BEFORE the raw lane exists governs it the moment gateFor returns, not a tick later
mg.allowUngated(true);
vc.setPttMode(true);
const early = m.gateFor(stream);
check("U1 armed-first: gateFor returns the raw stream as the lane", m.gateIsUnavailable() && early === stream);
check("U2 armed-first: the raw track is DISABLED synchronously, before any tick", track.enabled === false);
check("U3 armed-first: gateOpenness() is 0 synchronously", mg.gateOpenness() === 0);
check("U4 armed-first: speaking is false synchronously", m.micGateInfo().speaking === false);
m.setPttHeld(true);
check("U5 armed-first: a press opens the raw track", track.enabled === true);
m.setPttHeld(false);
check("U6 armed-first: a release closes it", track.enabled === false);
m.gateRelease();
m.releaseMicrophone();
vc.setPttMode(false);
track.enabled = true;   // a fresh device stream arrives enabled
const lane = m.gateFor(stream);
check("U7 precondition: the gate is unavailable and the raw stream IS the lane", m.gateIsUnavailable() && lane === stream);
check("U8 voice activation on a consented raw lane: track transmits", track.enabled === true);
check("U9 …and gateOpenness() says so", mg.gateOpenness() === 1);
vc.setPttMode(true);
check("U10 PTT armed on the ungated lane: raw track is DISABLED (no key, no audio)", track.enabled === false);
check("U11 …gateOpenness() agrees", mg.gateOpenness() === 0);
m.setPttHeld(true);
check("U12 PTT held: raw track enabled", track.enabled === true && mg.gateOpenness() === 1);
m.setPttHeld(false);
check("U13 PTT released: raw track disabled", track.enabled === false && mg.gateOpenness() === 0);
m.toggleMute(true);
m.setPttHeld(true);
check("U14 held + muted on the ungated lane: raw track stays disabled", track.enabled === false);
check("U15 held + muted reports speaking:false", m.micGateInfo().speaking === false);
m.toggleMute(false);
check("U16 unmute while held: raw track enabled again", track.enabled === true);
m.setPttHeld(false);
vc.setPttMode(false);
check("U17 mode exit: raw lane is open again (voice activation, ungated, as consented)", track.enabled === true && mg.gateOpenness() === 1);
m.toggleMute(true);
vc.setPttMode(true); vc.setPttMode(false);
check("U18 mode exit while muted does NOT reopen the raw lane", track.enabled === false);
m.toggleMute(false);
// the transport's mic OFF outranks the key (Mica, round 3): voicesfu.js sfuMic's order, verbatim; the onset ticks are real
const transportMicOff = () => { track.enabled = false; m.setMicLive(false); };
const transportMicOn = () => { track.enabled = true; m.setMicLive(true); };
vc.setPttMode(true);
m.setPttHeld(true);
check("U19 precondition: held on the ungated lane transmits", track.enabled === true && m.micOn() === true);
transportMicOff();
check("U20 held → mic OFF: raw track is disabled at once", track.enabled === false);
check("U20b: the onset machine runs four ticks while the key is still held down.", !!(await ticks(4, "while the key is still held down")));
check("U21 held → mic OFF → ticks: raw track STAYS disabled", track.enabled === false);
check("U22 …micOn() is false", m.micOn() === false);
check("U23 …speaking is false", m.micGateInfo().speaking === false);
check("U24 …gateOpenness() is 0", mg.gateOpenness() === 0);
m.setPttHeld(false); m.setPttHeld(true);
check("U25 a fresh press while the mic is OFF does not reopen the raw track", track.enabled === false);
m.setPttHeld(false);
transportMicOn();
check("U26 mic ON under PTT, key up: the regime closes the re-enabled track again, synchronously", track.enabled === false && mg.gateOpenness() === 0);
m.setPttHeld(true);
check("U27 mic ON under PTT: a press opens", track.enabled === true && m.micOn() === true && m.micGateInfo().speaking === true);
m.setPttHeld(false);
check("U28 precondition: armed, key up, track closed", track.enabled === false);
transportMicOff();
vc.setPttMode(false);
check("U29 armed → mic OFF → leave PTT: raw track stays disabled", track.enabled === false);
check("U30 …gateOpenness() stays 0", mg.gateOpenness() === 0);
check("U30b: the onset machine runs four ticks after the mode goes back to voice activation.", !!(await ticks(4, "in voice activation")));
check("U31 …and stays so across ticks in voice activation", track.enabled === false && mg.gateOpenness() === 0);
transportMicOn();
check("U32 mic ON under voice activation: the consented raw lane is open again", track.enabled === true && mg.gateOpenness() === 1 && m.micOn() === true);
mg.allowUngated(false);

// ── releaseMicrophone keeps the lane (#131 review, finding 2): track identity and liveness across releases ─────────────
ctx = "full";
const raw1 = mkStream("device-1");
const laneR = m.gateFor(raw1);
check("R1 gate built a DISTINCT lane (stub is not degraded)", laneR !== raw1, "gateStream fell back — the rows below would be vacuous");
check("R2 …and the gate reports available", !m.gateIsUnavailable());
m.releaseMicrophone();
check("R3 release stops the raw device track (rule 1: OS indicator dies)", raw1._t.stopped);
check("R4 release does NOT stop the lane track (rule 2: one-way door)", !laneR._t.stopped);
check("R5 micOn() is false after release", !m.micOn());
m.releaseMicrophone();
check("R6 a SECOND release is harmless: lane track still live", !laneR._t.stopped);
const raw2 = mkStream("device-2");
check("R8 reacquisition returns the SAME lane the senders already hold", m.gateFor(raw2) === laneR);
check("R9 …whose track was never stopped across the whole cycle", !laneR._t.stopped);
m.releaseMicrophone();
check("R10 …and a fresh raw stops on the next release while the lane still lives", raw2._t.stopped && !laneR._t.stopped);
// synthetic: raw IS the lane, so release may stop it; repeats stay harmless and reacquisition works
const synth = mkStream("synth", true);
check("R11 synthetic source bypasses the gate (lane === source)", m.gateFor(synth) === synth);
m.releaseMicrophone();
check("R12 synthetic release stops the generator (it IS the device)", synth._t.stopped);
// the synth lane's room watch (micstate.js watchSynth) stops with it: each of its 20 ms looks reads the lane's tracks
{ let looks = 0; const get = synth.getAudioTracks; synth.getAudioTracks = () => { looks++; return get(); };
  await pause('five turns of a running 20 ms watch', 100);
  synth.getAudioTracks = get;
  check("R12b …and its 20 ms room watch stops: nothing looks at the released lane for 100 ms", looks === 0, `${looks} looks`); }
r = ran(() => { m.releaseMicrophone(); m.releaseMicrophone(); });
check("R13 repeated synthetic release does not throw", !r, r);
const synth2 = mkStream("synth-2", true);
check("R14 a new synthetic source acquires cleanly after release", m.gateFor(synth2) === synth2);

// ── the room's side (roomHears and what it reads), called here too; mic-room-hears-test.mjs runs them through the transport ──
m.toggleMute(false); m.setModeratorMute(false); m.setLaneEnabled(true);
r = ran(() => { m.setLaneCarrier(() => true); m.muteReason(); m.laneSynthetic(); });
check("E13 setLaneCarrier / muteReason / laneSynthetic run, and a carrier that says yes is believed", !r && m.laneCarried() === true && m.laneSynthetic() === true && m.muteReason() === null, r);
let heard;
r = ran(() => { heard = m.roomHears(); });
check("E14 roomHears() runs: a carried synth lane that has said nothing is not heard", !r && heard === false, r || String(heard));
r = ran(() => { m.setModeratorMute(true); });
check("E15 setModeratorMute(true) runs and is the mute's reason", !r && m.muteReason() === "moderator", r || String(m.muteReason()));
m.setModeratorMute(false);
r = ran(() => { m.setLaneEnabled(false); });
check("E16 setLaneEnabled(false) runs: the synth lane's track is off, and on again with (true)", !r && synth2._t.enabled === false && (m.setLaneEnabled(true), synth2._t.enabled === true), r);
// Under a moderator's voice mute, the server drops the voice, so roomHears() is false. Captions are chat messages, and the
// moderator's chat mute governs those, so stt.js asks with despiteModerator, which stays true.
// The clock is held and moved by hand: no row here may depend on performance.now() advancing between two reads.
{ const realPerf = performance.now; let clock = 1000; performance.now = () => clock;
  synth2.audibleAt = () => clock + 1;   // the synth lane is sounding now (a frame newer than any boundary set now)
  const told = [], off = bus.on("audio:room-hears", (h) => told.push(h));
  const before = m.roomHears();
  m.roomHeardAt(); told.length = 0;   // a read looks too: the watch has seen the lane sounding, at 1000
  clock = 1010;
  m.setModeratorMute(true);
  const muted = [m.roomHears(), m.roomHearsDespiteModerator()], toldAtMute = told.slice();
  clock = 1020;
  const heard = [m.roomHeardAt(), m.roomHeardAt({ despiteModerator: true })];
  m.setModeratorMute(false);
  const toldAtUnmute = told.slice();
  check("E16b a sounding synth lane under a moderator's voice mute: roomHears() is false, roomHearsDespiteModerator() is true",
    before === true && muted[0] === false && muted[1] === true, JSON.stringify({ before, muted }));
  // the one watch (micstate.js watchRoom): the change is told in the same turn, and when each answer was last true is kept
  check("E16c the mute and its lifting are each told on 'audio:room-hears' at once, with no timer turn between",
    JSON.stringify(toldAtMute) === "[false]" && JSON.stringify(toldAtUnmute) === "[false,true]", JSON.stringify({ toldAtMute, toldAtUnmute }));
  check("E16d roomHeardAt(): the last look that saw the room hearing (1000), and now for despiteModerator (1020: the voice still reaches the server)",
    heard[0] === 1000 && heard[1] === 1020, JSON.stringify(heard));
  // your own mute on a synth lane: the unmute is told in its own turn (the tracks are back on before the watch looks)
  told.length = 0;
  m.toggleMute(true); clock = 1030; m.toggleMute(false);
  check("E16e a synth lane muted and unmuted: both told at once, the unmute in its own turn", JSON.stringify(told) === "[false,true]", JSON.stringify(told));
  // the voice stops, and the next look comes 6 s later (a stalled tab, a sleep): that look stamps nothing
  synth2.audibleAt = () => -Infinity;
  clock = 7030;
  const stale = m.roomHeardAt({ despiteModerator: true });
  check("E16f a look long after the voice stopped stamps nothing: when the room last heard you stays the last look that saw it (1030)",
    stale === 1030, String(stale));
  off(); delete synth2.audibleAt; performance.now = realPerf; }
// a transport whose check throws: not heard, and told to the console once (laneCarried used to swallow it, so roomHears's
// warning never saw it)
{ const warns = [], realWarn = console.warn;
  console.warn = (...a) => { if (/roomHears\(\) threw/.test(String(a[0]))) warns.push(a[1]?.message); else realWarn(...a); };
  m.setLaneCarrier(() => { throw new Error("transceivers gone"); });
  const answers = [m.roomHears(), m.roomHears(), m.roomHears()];
  console.warn = realWarn;
  check("E17 a carrier that throws: roomHears() is false each time and the throw is told to the console once", answers.every((a) => a === false) && warns.length === 1 && warns[0] === "transceivers gone", JSON.stringify({ answers, warns }));
  r = ran(() => m.laneCarried());
  check("E18 …and laneCarried() itself still does not throw", !r && m.laneCarried() === false, r);
  m.setLaneCarrier(null); }
r = ran(() => m.dropDevice());
check("E19 dropDevice() runs: the device is stopped and the mic is not on", !r && synth2._t.stopped === false && m.micOn() === false && m.rawMicStream() === null, r);
// the header's claim, kept true by a row: every export of the module is called somewhere in this file
{ const self = readFileSync(new URL(import.meta.url), "utf8");
  const uncalled = Object.keys(m).filter((k) => !new RegExp(`\\bm\\.${k}\\s*\\(`).test(self));
  check("E20 every micstate.js export is called in this file", uncalled.length === 0, uncalled.join(", ")); }
// a level meter that cannot be built reads silence, and says so (finding 12 of #383's review): the gate stays shut on it
{ const warns = [], realWarn = console.warn;
  console.warn = (...a) => { if (/the level meter could not be built/.test(String(a[0]))) warns.push(a[1]?.message); else realWarn(...a); };
  analyserFails = true;
  const meter = mg.makeLevelMeter(() => mkStream("unmeasurable"));
  let levels = [];
  r = ran(() => { levels = [meter(), meter(), meter()]; });
  analyserFails = false; console.warn = realWarn;
  check("E21 a level meter whose analyser cannot be built: it reads 0 each time, does not throw, and the console is told once", !r && levels.length === 3 && levels.every((l) => l === 0) && warns.length === 1 && warns[0] === "no analyser", JSON.stringify({ r, levels, warns })); }

done();
