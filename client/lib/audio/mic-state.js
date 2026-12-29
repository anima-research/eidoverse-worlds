import { bus, warnRarely } from '../base.js';
const flashHint = (msg) => import('../ui/ui.js').then((u) => u.flashHint(msg, 4000, 'attn')).catch(() => {});
import { gateThreshold, pttMode } from './voice-consent.js';
import { gateStream, attachSource, detachSource, driveGate, driveRawTracks, setMonitor, monitoring,
         gateUnavailable, ungatedConsent, onUngatedConsent, gateSending, gateRunning, gateTailLeft,
         makeOnsetGate, makeLevelMeter, SYNTH_HANG_MS, SYNTH_AUDIBLE } from './mic-gate.js';
import { audioContext } from './audio-ctx.js';

let _lane = null;
let _muted = false;

export const isMuted = () => _muted;
export function toggleMute(on) {
  _muted = on === undefined ? !_muted : !!on;
  _synthFrom = performance.now();
  applySynthTracks();   // before the gate's decision, whose watch reads the tracks
  gateAudio();
  bus.emit('audio:mute', _muted);
  return _muted;
}

let _modMuted = false;
export function setModeratorMute(on) {
  const next = !!on;
  if (next === _modMuted) return;
  _modMuted = next;
  _synthFrom = performance.now();
  watchRoom();
  bus.emit('audio:mute', _muted);
}
/** Why the room can't hear a lane that is on: 'self' (toggleMute), 'moderator' (the server's mute), or null. */
export const muteReason = () => (_muted ? 'self' : _modMuted ? 'moderator' : null);

let _laneOn = true;
export function setLaneEnabled(on, stream = _lane) {
  if (stream !== _lane) { for (const t of stream?.getTracks?.() ?? []) t.enabled = !!on; return; }
  _laneOn = !!on;
  if (!_lane) return;
  if (_lane.synthetic) applySynthTracks();
  else for (const t of _lane.getTracks?.() ?? []) t.enabled = _laneOn;
  watchRoom();
}
function applySynthTracks() {
  if (!_lane?.synthetic) return;
  for (const t of _lane.getTracks?.() ?? []) t.enabled = _laneOn && !_muted;
}

let _pttHeld = false;
export const pttHeld = () => _pttHeld;
export function setPttHeld(on) {
  const next = !!on;
  if (next === _pttHeld) return;
  _pttHeld = next;
  gateAudio();
  bus.emit('audio:ptt-held', next);
  watchTail();
}
let _tailTimer = null, _tailWatch = 0;
function watchTail() {
  clearTimeout(_tailTimer); _tailTimer = null;
  const mine = ++_tailWatch;
  if (gateTailLeft() <= 0) return;
  const going = () => {
    if (mine !== _tailWatch) return false;
    if (gateTailLeft() > 0) return true;
    clearTimeout(_tailTimer); _tailTimer = null; _tailWatch++;
    bus.emit('audio:ptt-tail-end');
    return false;
  };
  const arm = () => { _tailTimer = setTimeout(() => { if (going()) arm(); }, Math.ceil(gateTailLeft()) + 1); };
  arm();
  const frame = () => { if (going()) globalThis.requestAnimationFrame(frame); };
  if (typeof globalThis.requestAnimationFrame === 'function') globalThis.requestAnimationFrame(frame);
}
bus.on('audio:ptt', (on) => {
  if (on) {
    gateAudio();
    watchTail();
    return;
  }
  if (_pttHeld) _pttHeld = false;
  gateAudio();
});

const _deviceMeter = makeLevelMeter(() => _lane ? (_raw || _lane) : null);
const _meter = () => (_muted ? 0 : _deviceMeter());
const _onset = makeOnsetGate({
  level: _meter,
  threshold: gateThreshold,
  drive: (open) => {
    const want = micOn() ? open : false;
    driveGate(want, { cut: !want && (pttMode() || !micOn()), tail: !want && pttMode() && micOn() });
    if (gateUnavailable()) driveRawTracks(_laneOn && ungatedConsent() && (pttMode() ? want : micOn()));
    watchRoom();
  },
  held: () => (pttMode() ? _pttHeld : null),
});
const gateAudio = () => _onset.apply();
const startOnsetWatch = () => _onset.start();
const stopOnsetWatch = () => _onset.stop();

onUngatedConsent(() => gateAudio());

// A synth voice has no gate (gateFor passes it through): audible is speaking, held through the gaps between sentences
// for SYNTH_HANG_MS (mic-gate.js), longer than the mic gate's hang. When it was last audible is the source's own record where it
// keeps one (tts.js's pacer: `audibleAt` on the synthetic stream, voice-source.js), because the generator reaches WebRTC
// without the AudioContext, whose clock can stall while it plays. A source without one is sampled through the analyser
// on each read. Only sound after _synthFrom counts: a mute or a new synth lane starts the hang afresh (strictly after,
// so a frame stamped in the same millisecond as the boundary is the old side's). Times are performance.now(): a
// monotonic clock, so a wall-clock step can't hold the hang open or put new sound before the boundary.
let _synthFrom = 0, _synthAt = 0;
function synthHeardAt(level) {
  const at = _lane.audibleAt?.();
  if (typeof at === 'number') return at;
  if (level > SYNTH_AUDIBLE) _synthAt = performance.now();
  return _synthAt;
}
const laneTracks = () => _lane?.getAudioTracks?.() ?? _lane?.getTracks?.() ?? [];
const someTrackOn = (tracks) => tracks.some((t) => t.enabled && t.readyState !== 'ended');

/** What the lane is sending right now, before the transport: the gate's threshold and hang, the held key, mute, a raw
 *  lane, a synth voice. The room hearing it is roomHears(), which adds the transport and the moderator mute. */
export const micGateInfo = () => {
  const info = _onset.info();
  if (_lane?.synthetic) {
    const now = performance.now(), at = synthHeardAt(info.level);
    return { ...info, speaking: !_muted && at > _synthFrom && now - at <= SYNTH_HANG_MS };
  }
  if (!micOn()) return { ...info, speaking: false };
  if (gateUnavailable()) return { ...info, speaking: ungatedConsent() && someTrackOn(_raw?.getAudioTracks?.() ?? []) };
  // a gated lane is sending while the gate is open (threshold, hang, the held key) or its gain is still fading out, and
  // only while its audio graph runs: a suspended AudioContext sends silence
  return { ...info, speaking: gateRunning() && (!!info.speaking || gateSending()) };
};
/** Is the lane on the wire a synthesized voice (a synth provider, not a microphone)? */
export const laneSynthetic = () => !!_lane?.synthetic;

let _carrier = null;
export const setLaneCarrier = (fn) => { _carrier = fn; };
const carried = () => !!_lane && !!_carrier?.(_lane);   // may throw: roomHears() is where a throw is told
/** Does the transport carry the lane? (the mic tests read it) */
export const laneCarried = () => { try { return carried(); } catch { return false; } };

/** THE ONE ANSWER TO "IS MY VOICE GOING OUT TO THE ROOM RIGHT NOW". The lane is sending (micGateInfo), its track is
 *  on, the transport carries it to the server, and no moderator has muted you (the server would drop it). It stops at
 *  the server: the SFU forwards only to listeners who consented to hear voices, and distance fades it, so whether
 *  anyone hears it (consent, distance, an empty room) is not counted. Every indicator that goes gold asks here. */
const hears = (despiteModerator) => {
  try {
    return !!_lane && (despiteModerator || !_modMuted) && someTrackOn(laneTracks()) && carried() && !!micGateInfo().speaking;
  } catch (e) {
    warnRarely('room-hears', '[mic] roomHears() threw; the indicators read it as not sending', e);
    return false;
  }
};
export const roomHears = () => hears(false);
/** roomHears() but for a moderator's voice mute: the voice reaches the server, which drops it. stt.js asks here and
 *  roomHeardAt({ despiteModerator: true }). */
export const roomHearsDespiteModerator = () => hears(true);

// THE ONE WATCH ON roomHears(), at its source (as LiveKit's IsSpeakingChanged and hark's speaking/stopped_speaking
// are): it looks after every decision the gate applies (each 20 ms tick on a device lane, and at once on a press, a
// release, a mute, a consent change), after every change made here, and on a synth lane, which has no gate, on its own
// 20 ms timer. A change is told on the bus as 'audio:room-hears' (true/false); when each answer was last true is kept,
// so a reader asks when, with no hook of its own and no poll. A time is only ever a look that saw it true: the look that
// sees it stop may come long after (a stalled tab, a sleep), so it stamps nothing.
let _hearing = false, _heardAt = -Infinity, _heardAtDespite = -Infinity;
function watchRoom() {
  const now = performance.now(), d = hears(true), h = d && !_modMuted;
  if (h) _heardAt = now;
  if (d) _heardAtDespite = now;
  if (h !== _hearing) { _hearing = h; bus.emit('audio:room-hears', h); }
}
/** When the room last heard you (performance.now()): now, while it does; -Infinity if never. The read looks too, so
 *  the answer is current, and a change it finds is told like any other. With despiteModerator, a
 *  moderator's voice mute still counts as heard (roomHearsDespiteModerator): captions are says, which the moderator's
 *  chat mute governs, so stt.js asks that way. */
export const roomHeardAt = ({ despiteModerator = false } = {}) => {
  watchRoom();
  return despiteModerator ? _heardAtDespite : _heardAt;
};
let _synthWatch = null;
const watchSynth = (on) => {
  clearInterval(_synthWatch); _synthWatch = null;
  if (on) _synthWatch = setInterval(watchRoom, 20);
};

/** Live mic level 0..1 for UI. */
export function micAnalyserLevel() { return _meter(); }
/** The sensitivity bar's level 0..1. A device lane: the device while it is on, muted or not (the bar still moves while
 *  muted, so it can be tuned), and 0 once the mic is off. A synth lane: the source's own level where it keeps one. */
export const micDeviceLevel = () => {
  if (_lane?.synthetic) { const l = _lane.level?.(); return typeof l === 'number' ? l : _deviceMeter(); }
  return _deviceLive ? _deviceMeter() : 0;
};

let _raw = null, _gated = null, _released = false;
const stopDevice = (s) => { if (s && !s.synthetic) for (const t of s.getTracks()) { try { t.stop(); } catch { } } };

/** Gate a raw device stream and return what should go on the wire.
 *  A SYNTHETIC source bypasses the gate: no room noise to gate, and the WebAudio
 *  graph can't carry it on a stalled headless clock. The source's nature
 *  decides, never the transport. */
export function gateFor(rawStream) {
  if (_raw !== rawStream) stopDevice(_raw);
  _laneOn = true;
  if (!rawStream || rawStream.synthetic) {
    // the gate watches a device lane only: left running here, it would tick on, driving a graph nothing goes through
    stopOnsetWatch();
    _raw = _gated = _lane = rawStream;
    _synthFrom = performance.now(); _synthAt = 0;
    applySynthTracks();
    watchSynth(!!rawStream);
    watchRoom();
    return rawStream;
  }
  watchSynth(false);
  _raw = rawStream;
  const reused = _released ? attachSource(rawStream) : null;
  _released = false;
  _gated = reused || gateStream(rawStream, micAnalyserLevel);
  _lane = _gated;
  // a reused lane's track comes back on with _laneOn, whatever the transport last wrote to it
  for (const t of _lane?.getTracks?.() ?? []) t.enabled = true;
  _deviceLive = true;
  startOnsetWatch();
  gateAudio();
  return _gated;
}

/** True when the gate refused to build (no AudioContext, etc). A transport must
 *  decide whether to publish ungated — never do it silently. */
export const gateIsUnavailable = () => gateUnavailable();
export const ungatedAllowed = () => ungatedConsent();
export const rawMicStream = () => _raw;
/** The transport has let go of its stream: stop the device and say it is not capturing. */
export function dropDevice() { stopDevice(_raw); _raw = null; setMicLive(false); }

/** Stop the onset watcher and forget the lane (device release is the caller's). */
export function gateRelease() {
  stopOnsetWatch();
  watchSynth(false);
  _released = true;
  _gated = _lane = null;
  watchRoom();
}

/** Turn the mic on or off. The ONE entry point every UI uses. */
export async function toggleMic() {
  const fn = typeof window !== 'undefined' ? window.__sfuMic : null;
  if (!fn || (typeof window !== 'undefined' && window.__voiceRelayAbsent && !micOn())) {
    flashHint(window.__voiceRelayAbsent
      ? 'voice is off on this server, so your mic can\'t go live here'
      : 'voice is still connecting — try again in a moment');
    return micOn();
  }
  const on = await fn();
  bus.emit('audio:mic', on);
  return on;
}

/** THE ONE ANSWER TO "IS MY MIC ON". A mic is on when a LANE exists, a DEVICE
 *  is capturing, and the person has not muted. Transports report device
 *  liveness through setMicLive(); everything else in the client asks HERE. */
let _deviceLive = false;
export function setMicLive(on) {
  _deviceLive = !!on;
  gateAudio();
}
export const micOn = () => !!_lane && _deviceLive && !_muted;
/** The device leg of micOn() on its own — what the transport last reported.
 *  Readable so a harness can tell "no lane" from "lane, device off"; the UI
 *  keeps asking micOn(). */
export const micDeviceLive = () => _deviceLive;

/** Release the DEVICE while keeping the lane.
 *  (1) The raw device track stops, so the OS recording indicator goes out.
 *  (2) The GATED track does not: a MediaStreamDestination track can't restart,
 *      so stopping it would cost a new graph and a renegotiation with every peer.
 *  Reacquiring reconnects a new source into the same graph at zero cost. */
export function releaseMicrophone() {
  if (!_lane) return;
  if (_raw) for (const t of _raw.getTracks()) t.stop();
  _deviceLive = false;
  driveGate(false, { cut: true });
  detachSource();
  _raw = null;
  _released = true;
  stopOnsetWatch();
  watchSynth(false);
  watchRoom();
  bus.emit('audio:mic', false);
}

/** Hear your own lane, exactly as the room hears it (tapped after the gate). */
export function selfMonitor(on, level = 0.35) { return setMonitor(on, level); }
export const selfMonitoring = () => monitoring();
