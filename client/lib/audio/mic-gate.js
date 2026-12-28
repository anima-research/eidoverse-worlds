import { audioContext } from './audio-ctx.js';
import { report, warnRarely } from '../base.js';
import { MIC_HANG_MS } from '../../../shared/presence-wire.js';

const ATTACK_TAU = 0.008;
const RELEASE_TAU = 0.03;
const LOOKAHEAD = 0.08;   // covers the tick that hears a word, the tick that confirms it (OPEN_TICKS) and the attack
const CUT_S = 0.005;
/** The gain the gate counts as closed (-60 dB): past it on a release, the lane is not sending (gateSending). */
export const GAIN_CLOSED = 0.001;

let _ctx = null, _src = null, _gain = null, _dest = null, _look = null;
let _rawStream = null, _gatedStream = null, _level = () => 0;

let _gateUnavailable = false;
let _ungatedConsent = false;
export const gateUnavailable = () => _gateUnavailable;
export const ungatedConsent = () => _ungatedConsent;
let _onConsent = null;
export const onUngatedConsent = (fn) => { _onConsent = fn; };
export function allowUngated(on) {
  _ungatedConsent = !!on;
  if (!on && _gateUnavailable) driveRawTracks(false);
  try { _onConsent?.(); } catch (e) { report('ungated consent', e); }
}

/** Wrap a mic stream in the gate graph. Returns the gated stream for WebRTC, or
 *  null when the graph can't be built (the raw stream under allowUngated). */
export function gateStream(stream, levelFn) {
  release();
  _rawStream = stream;
  _level = levelFn || (() => 0);
  try {
    _ctx = audioContext();
    anchorOnResume(_ctx);
    if (!_ctx || typeof _ctx.createMediaStreamDestination !== 'function') {
      _gateUnavailable = true;
      _rawWanted = _ungatedConsent ? 1 : 0;
      return _ungatedConsent ? stream : null;
    }
    _gateUnavailable = false;
    _src = _ctx.createMediaStreamSource(stream);
    _gain = _ctx.createGain();
    _gain.gain.value = 0;
  _wanted = 0;
    _env = { at: 0, from: 0, to: 0, tau: RELEASE_TAU * 1000 };
    _dest = _ctx.createMediaStreamDestination();
    _look = null;
    if (typeof _ctx.createDelay === "function") {
      try {
        _look = _ctx.createDelay(0.2);
        _look.delayTime.value = LOOKAHEAD;
      } catch { _look = null; }
    }
    if (_look) { _src.connect(_look); _look.connect(_gain); }
    else _src.connect(_gain);
    _gain.connect(_dest);
    _gatedStream = _dest.stream;

    return _gatedStream;
  } catch (e) {
    report('mic gate graph', e);
    release();
    _gateUnavailable = true;
    if (_ungatedConsent) { _rawStream = stream; _rawWanted = 1; }
    return _ungatedConsent ? stream : null;
  }
}

let _env = { at: 0, from: 0, to: 0, tau: RELEASE_TAU * 1000 };
const envAt = (t, e = _env) => {
  if (e.cutEnd !== undefined) {
    if (t < e.at) return e.pre ? envAt(t, e.pre) : e.from;   // the hold: the attack under way runs on through it
    return t >= e.cutEnd ? 0 : e.from * (1 - (t - e.at) / (e.cutEnd - e.at));
  }
  return e.to + (e.from - e.to) * Math.exp(-Math.max(0, t - e.at) / e.tau);
};
// A gain that refuses automation takes a step; what it had accepted is cancelled first (mic-gate-envelope-test.mjs §5).
const stepTo = (p, v) => {
  try { p.cancelScheduledValues(0); } catch { /* refused as well */ }
  try { p.value = v; } catch { /* the graph is gone: nothing is going out */ }
};

/** Drive the gain from the gate decision. `open` is the gate's boolean; the smoothing lives here. `cut` closes in CUT_S
 *  instead of fading (a deliberate close: the key released, mute, the mic off). `tail` (the key released) starts that
 *  cut one lookahead later, so what was said while the key was down still goes out. */
export function driveGate(open, { cut = false, tail = false } = {}) {
  if (!_gain || !_ctx) return;
  const now = performance.now();
  const target = open ? 1 : 0;
  const p = _gain.gain;
  // Where the gain is. Running, the wall-clock model is the gain; suspended, the audio clock (and the gain with it) has
  // stopped while the model ran on, so read the gain itself, or a cut would jump it back up to the model and ramp
  // buffered sound out on resume.
  const level = (t) => {
    if (!gateRunning()) { const g = Number(p.value); if (Number.isFinite(g)) return g; }
    return envAt(t);
  };
  if (!open && cut) {
    // with no delay line there is nothing held back to let out: the tail is the lookahead itself. A suspended context's
    // clock has stopped, so a hold scheduled on it would run only after resume, sending the held word with the tail long
    // over on the wall clock (and no gold): cut at once instead
    const lag = tail && _look && gateRunning() ? LOOKAHEAD : 0;
    const at = now + lag * 1000, cutEnd = at + CUT_S * 1000;
    const scheduled = _env.cutEnd !== undefined;
    if (!scheduled || cutEnd < _env.cutEnd) {
      const from = level(at);
      let stepped = false;
      try {
        // cancel from the ramp's start, not from now: a press in this render quantum has its attack at `t` (mic-gate-envelope-test.mjs §2)
        const t = _ctx.currentTime;
        p.cancelScheduledValues(t + lag); p.setValueAtTime(from, t + lag); p.linearRampToValueAtTime(0, t + lag + CUT_S);
      } catch { stepTo(p, 0); stepped = true; }
      _env = stepped ? { at: now, from: 0, cutEnd: now }
        : { at, from, cutEnd, tail: lag > 0 && from > GAIN_CLOSED, pre: lag > 0 && !scheduled ? _env : undefined };
    }
  } else {
    // a close while a cut is scheduled (or has run) leaves the cut: driven again it would become this fade (mic-gate-envelope-test.mjs §3)
    if (!open && _env.cutEnd !== undefined) return;
    const from = level(now);
    const tau = open ? ATTACK_TAU : RELEASE_TAU;
    let stepped = false;
    try {
      if (_env.cutEnd !== undefined) { const t = _ctx.currentTime; p.cancelScheduledValues(t); p.setValueAtTime(from, t); }
      p.setTargetAtTime(target, _ctx.currentTime, tau);
    } catch { stepTo(p, target); stepped = true; }
    _env = { at: now, from: stepped ? target : from, to: target, tau: tau * 1000 };
  }
  _wanted = target;
}

/** Is the gate's audio graph running? A suspended (or closed) AudioContext sends nothing through the gated lane (no
 *  packets: measured in headless Chrome, while a raw device track keeps sending), whatever the gain says. True with no
 *  graph (a raw or synth lane doesn't pass through it). */
export const gateRunning = () => !_gain || !_ctx?.state || _ctx.state === 'running';
/** Does a release have a lookahead tail to let out? null with no graph yet (a raw or synth lane has none). */
export const gateLookahead = () => (_gain ? !!_look : null);

// The envelope runs on performance.now, the gain on the audio clock, and a suspended context stops only the latter: a
// suspend during the release fade leaves the gain where it was (measured: 0.37 on resume). So when the context runs
// again, the envelope restarts from the gain's own value. A cut is 5 ms and stays a cut.
// A push-to-talk release's tail is the other way about: its hold is scheduled on the audio clock, so a suspend inside it
// leaves the rest of the hold to run on resume, by when the tail is over on the wall clock: the held word would go out
// with no gold. driveGate cuts at once when a tick finds the context suspended, but only if a tick runs in time (timers
// are often throttled when contexts are suspended). So the moment the context leaves 'running', a pending tail is cut
// from the gain's own value, and on resume only the cut's 5 ms ramp is left, as after any cut. Any statechange inside a
// tail cuts it: a suspend and a resume told together, late, both read 'running' (mic-gate-envelope-test.mjs §4).
// One listener per context (_anchored), reading the module's live _ctx, _gain and _env: a rebuilt lane on the same
// context adds none, and a listener on a context the gate has left does nothing.
const _anchored = new WeakSet();
function anchorOnResume(ctx) {
  if (!ctx?.addEventListener || _anchored.has(ctx)) return;
  _anchored.add(ctx);
  ctx.addEventListener('statechange', () => {
    if (ctx !== _ctx || !_gain) return;
    cutPendingTail();
    if (!gateRunning() || _env.cutEnd !== undefined) return;
    let g = NaN;
    try { g = Number(_gain.gain.value); } catch { }
    if (!Number.isFinite(g)) return;
    const tau = _wanted ? ATTACK_TAU : RELEASE_TAU;
    _env = { at: performance.now(), from: g, to: _wanted, tau: tau * 1000 };
  });
}

// The context has stopped (suspended, interrupted, closed) with a release's tail still to run: end the tail here. The
// gain is read, not modelled: the audio clock has stopped, and where it stopped is where the ramp must start. A tail
// the audio clock had already run reads 0, and cutting from 0 changes nothing.
function cutPendingTail() {
  if (_env.cutEnd === undefined || !_env.tail) return;
  const now = performance.now(), p = _gain.gain;
  let stepped = false, from = 0;
  try {
    const g = Number(p.value), t = _ctx.currentTime;
    from = Number.isFinite(g) ? g : envAt(now);
    p.cancelScheduledValues(t); p.setValueAtTime(from, t); p.linearRampToValueAtTime(0, t + CUT_S);
  } catch { stepTo(p, 0); stepped = true; }
  _env = stepped ? { at: now, from: 0, cutEnd: now } : { at: now, from, cutEnd: now + CUT_S * 1000 };
}

/** Is the gated lane still letting sound through? True while the gain is above -60 dB: through the release fade after
 *  the voice-activation hang (sound in it is sent), and through a push-to-talk release's tail until its cut has
 *  closed; false at once after a mute's or mic-off's cut. False with no graph. */
export const gateSending = () => {
  if (!_gain) return false;
  if (_env.cutEnd !== undefined) return !!_env.tail && performance.now() < _env.cutEnd;
  return envAt(performance.now()) > GAIN_CLOSED;
};
/** How long (ms) until a push-to-talk release's tail has closed; 0 when none is going out. */
export const gateTailLeft = () => (_gain && _env.tail ? Math.max(0, _env.cutEnd - performance.now()) : 0);

let _rawWanted = 0;
export function driveRawTracks(open) {
  if (!_rawStream) return false;
  for (const t of _rawStream.getAudioTracks?.() ?? []) t.enabled = !!open;
  _rawWanted = open ? 1 : 0;
  return true;
}


let _mon = null, _delay = null, _wanted = 0;
const MONITOR_DELAY = 0.4;
export function setMonitor(on, level = 0.35) {
  if (!_ctx || !_gain) return false;
  if (!on) {
    if (_mon) {
      try { _mon.disconnect(); } catch { }
      try { _delay?.disconnect(); } catch { }
      _mon = null; _delay = null;
    }
    return false;
  }
  if (!_mon) {
    _mon = _ctx.createGain();
    _delay = null;
    if (typeof _ctx.createDelay === "function") {
      try {
        _delay = _ctx.createDelay(2.0);
        _delay.delayTime.value = MONITOR_DELAY;
      } catch { _delay = null; }
    }
    if (_delay) { _gain.connect(_delay); _delay.connect(_mon); }
    else _gain.connect(_mon);
    _mon.connect(_ctx.destination);
  }
  try { _mon.gain.setTargetAtTime(level, _ctx.currentTime, 0.02); }
  catch { _mon.gain.value = level; }
  return true;
}
export const monitoring = () => !!_mon;

/** Is any signal reaching the wire right now? Reports the gate's intent, not the mid-fade .value, so the indicator
 *  never flickers through an envelope. */
export const gateOpenness = () => (_gain ? _wanted : (_gateUnavailable && _rawStream ? _rawWanted : 0));
/** What the gain node holds this moment (the mic tests read it). */
export const gateGainNow = () => (_gain ? _gain.gain.value : 0);


/** Detach the device from the lane, keeping the lane alive: the GainNode and destination stay, so every peer's
 *  sender still holds a live track and the mic can come back without renegotiation. */
export function detachSource() {
  try { _src?.disconnect(); } catch { }
  _src = null;
  _rawStream = null;
  if (_gain) _gain.gain.value = 0;
  _env = { at: performance.now(), from: 0, cutEnd: performance.now() };
}

/** Reconnect a new device stream into the existing lane. Returns the same gated stream the senders already hold. */
export function attachSource(stream) {
  if (!_ctx || !_gain || !_dest) return null;
  try { _src?.disconnect(); } catch { }
  _src = _ctx.createMediaStreamSource(stream);
  if (_look) _src.connect(_look); else _src.connect(_gain);
  _rawStream = stream;
  return _gatedStream;
}

/** Full teardown, the lane included. Only for leaving the world or revoking consent, never for going quiet: this
 *  path costs a renegotiation to undo. */
export function release() {
  try { _src?.disconnect(); } catch { }
  try { _look?.disconnect(); } catch { }
  _look = null;
  try { _gain?.disconnect(); } catch { }
  try { _mon?.disconnect(); } catch { }
  _mon = null;
  // deliberately does not stop the destination's tracks: they belong to the stream WebRTC holds, and stop() is a
  // one-way door; the caller's sender cleanup owns that
  _src = _gain = _dest = null;
  _gatedStream = null;
  _rawStream = null;
  _rawWanted = 0;
}

/** The raw stream, for anything that must measure the true input (the analyser: measuring the gated output would
 *  make the gate self-latching). */
export const rawStream = () => _rawStream;

/** RMS level meter over whatever stream `getMeasured` currently names; null means "muted or no stream": report 0
 *  and learn nothing. Reuses the one shared AudioContext and disconnects the replaced analyser pair. */
export function makeLevelMeter(getMeasured) {
  let _an = null, _anStream = null, _anBuf = null, _anSrc = null;
  return function level() {
    const measured = getMeasured();
    if (!measured) return 0;
    if (!_an || _anStream !== measured) {
      try {
        const ctx = audioContext();
        try { _anSrc?.disconnect(); _an?.disconnect(); } catch { }
        const src = ctx.createMediaStreamSource(measured);
        _an = ctx.createAnalyser(); _an.fftSize = 512;
        src.connect(_an);
        _anSrc = src;
        _anStream = measured;
        _anBuf = new Float32Array(_an.fftSize);
      } catch (e) { warnRarely('mic-level-build', '[mic] the level meter could not be built; the level reads as silence', e); return 0; }
    }
    _an.getFloatTimeDomainData(_anBuf);
    let s = 0;
    for (let i = 0; i < _anBuf.length; i++) s += _anBuf[i] * _anBuf[i];
    return Math.sqrt(s / _anBuf.length);
  };
}

/** The gate's hang-time: it holds open this long after the last tick over the line. Long enough for the quiet gaps
 *  inside a word; pauses between phrases close it. */
export const HANG_MS = MIC_HANG_MS;
/** How long after its last loud moment a word may still be trailing off over the lower line. */
const TRAIL_MS = 1000;
/** The gate opens (and its hang starts again) only on this many ticks over the line in a row: a key click is over it for
 *  one 10 ms reading, a spoken sound for longer. */
const OPEN_TICKS = 2;
/** How long a synth voice counts as speaking after its last audible frame. Longer than HANG_MS: a synth voice is
 *  silent only between chunks, while the next sentence is synthesized, and that dead air is mid-utterance. */
export const SYNTH_HANG_MS = 700;
/** A synth frame counts as sound above this RMS (-100 dBFS, under 16-bit audio's -96 dBFS floor; a quieter frame is
 *  still sent, and not counted). A synth lane has no gate; mic-state.js reports it speaking while it sends sound, held for
 *  SYNTH_HANG_MS, and tts.js's pacer records when the generator last took a frame over this (audibleAt). */
export const SYNTH_AUDIBLE = 1e-5;

/** The speech-onset gate: a block-minima noise floor, a fixed threshold with ~3 dB hysteresis and a HANG_MS hang-time,
 *  counted from the last sound over the lower line.
 *  It sends no 🎙 (voice-mouths.js, the cue's one writer, is told as mic-state.js roomHears changes). `drive(open)` is the
 *  transport's gain hand (it applies its own lane/mute authority first); `level()` returning 0 means muted: close,
 *  drop the speaking latch, learn nothing.
 *
 *  Invariants:
 *  - drive the gate before any early return;
 *  - learn before judging (~160 ms settle window: 8 ticks; or a loud room opens the gate on itself);
 *  - the floor is min-of-block-minima (6 × 0.4 s), so speech shorter than that 2.4 s window can't raise it;
 *  - `speaking` reports threshold plus hang-time, or the bar flickers through pauses;
 *  - 20 ms tick: a word opens the gate OPEN_TICKS after it starts, and LOOKAHEAD has held its start back until then. */
export function makeOnsetGate({ level, threshold, drive, held = () => null }) {
  let _timer = null, _above = false, _openUntil = -Infinity, _hits = 0, _low = 0, _word = -Infinity;
  let _noise = 0.01, _settle = 0;
  let _blocks = new Array(6).fill(Infinity), _blockIdx = 0, _blocksFilled = 0,
      _blockMin = Infinity, _blockStart = 0;

  const decide = (now) => { const h = held(); return h === null ? (_above || now <= _openUntil) : h; };
  // every time here is performance.now(): a wall-clock step back would hold the hang, and the mic, open (mic-gate-onset-test.mjs)
  const mono = () => performance.now();
  const apply = () => drive(decide(mono()));
  // an unreadable level is silence to the gate, and is told to the console (base.js warnRarely)
  const read = () => { try { return level(); } catch (e) { warnRarely('mic-level', '[mic] the level could not be read; the gate treats it as silence', e); return 0; } };

  const drop = () => { _above = false; _openUntil = -Infinity; _hits = _low = 0; };
  function tick() {
    const lv = read();
    if (lv <= 0) {
      drop();
      apply(); return;
    }
    if (_settle < 8) {
      _settle++;
      const a0 = lv < _noise ? 0.3 : 0.5;
      _noise += (lv - _noise) * a0;
      apply();
      return;
    }
    const nowT = mono();
    if (lv < _blockMin) _blockMin = lv;
    if (nowT - _blockStart >= 400) {
      _blockStart = nowT;
      _blocks[_blockIdx] = _blockMin;
      _blockIdx = (_blockIdx + 1) % 6;
      if (_blocksFilled < 6) _blocksFilled++;
      _blockMin = Infinity;
    }
    _noise = Math.max(1e-5, Math.min(_blockMin, ...(_blocks.slice(0, _blocksFilled))));
    const on = threshold();
    const off = on * 0.7;
    const now = nowT;
    _hits = lv >= on ? _hits + 1 : 0;
    _low = lv >= off ? _low + 1 : 0;
    if (_hits >= OPEN_TICKS) {
      _openUntil = now + HANG_MS;
      _above = true; _word = now;
    // a word trailing off keeps its hang, for as long as a word trails: a fan just under the line would hold it for good
    } else if (_above && _low >= OPEN_TICKS && now - _word < TRAIL_MS) _openUntil = now + HANG_MS;   // a click is one tick
    else if (_above && now > _openUntil) _above = false;
    apply();
  }

  return {
    /** Re-measure the room on every start: a floor learned in a quiet session would gate you out of a loud one. */
    start() {
      if (_timer) return;
      drop();
      _noise = 0.01; _settle = 0;
      _blocks = new Array(6).fill(Infinity); _blockIdx = 0; _blocksFilled = 0;
      _blockMin = Infinity; _blockStart = mono();
      _timer = setInterval(tick, 20);
    },
    stop() {
      if (_timer) { clearInterval(_timer); _timer = null; }
      drop();
    },
    /** Apply the current latch through the transport's authority (mute toggles call it directly). */
    apply,
    /** Drop the speaking latch without stopping the watch: unmute hands control back to the gate. */
    dropLatch: drop,
    /** `speaking` is what the room is getting: the held answer when there is one, else threshold plus hang-time. */
    info: () => ({ level: read(), noise: _noise, on: threshold(), speaking: decide(mono()) }),
  };
}
