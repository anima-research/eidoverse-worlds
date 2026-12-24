import { say } from '../net.js';
import { report, bus } from '../base.js';
import { sttConsented, pttMode } from './voice-consent.js';
import { flashHint } from '../ui/ui.js';
const logChat = (who, text) => import('../ui/chat.js').then((m) => m.logChat(who, text)).catch(() => {});
import { micOn as meshMicOn, pttHeld, isMuted, roomHeardAt, roomHearsDespiteModerator } from './mic-state.js';
function micIsLive() {
  try {
    if (isMuted()) return false;
    if (typeof window.__sfuMicOn === 'function') return !!window.__sfuMicOn();
    return !!meshMicOn();
  } catch { return false; }
}

let rec = null;
let wanted = false;
let uttSeq = 0;
// under PTT the key is the gate for captions too; `draining` = stop() flushing what was heard while held
let draining = false, listening = false;
// a session that ended in an error (no service, no permission, no microphone): the next try waits until you speak again
// (retryOnSpeech), so each thing you say gets its own try and its own answer, and a quiet mic does not redial without end.
// `toldInChat` is the error the chat already has, until captions work again.
let waitForSpeech = false, toldInChat = null;
const keyAllows = () => !pttMode() || pttHeld() || draining;
// the recognizer hears speech below the voice gate, which the room never does: a final result posts only if the room
// heard you within HEARD_MS before it, since this session began (a final does not use that up: two quick phrases can
// finalize together). mic-state.js keeps when the room last heard you; a moderator's voice mute counts as heard
// (captions are says, which the moderator's chat mute governs).
const HEARD_MS = 5000;
let heardFrom = Infinity;
// strictly after the session began: a look in the same millisecond as the reset is the old session's (mic-state.js
// _synthFrom has the same rule). The room hearing you right now always counts.
const roomHeardLately = () => {
  if (roomHearsDespiteModerator()) return true;
  const at = roomHeardAt({ despiteModerator: true });
  return at > heardFrom && performance.now() - at <= HEARD_MS;
};
try { window.__sttOn = () => wanted; } catch { }

const tally = Object.create(null);
let lastMissNotice = 0;
let restarts = 0;
const firstStart = performance.now();
function mark(what, kind) {
  try {
    if (kind) tally[kind] = (tally[kind] ?? 0) + 1;
    window.__sttLast = what;
  } catch { }
}
try {
  window.__sttTally = () =>
    Object.entries(tally).map(([k, n]) => `${k}×${n}`).join(' ') || 'no events yet';
} catch { }
export const sttAvailable = () => !!(window.SpeechRecognition ?? window.webkitSpeechRecognition);

export function setSTT(on) {
  // the recognizer holds its own capture: it runs only beside a live, unmuted mic, whoever asks
  if (on && !micIsLive()) on = false;
  if (on && wanted && rec) return;
  wanted = on;
  if (!on) {
    // let go of it before stopping it: anything stop() delivers is the old session's
    const prev = rec;
    rec = null; listening = draining = false;
    try { prev?.stop(); } catch { }
    return;
  }
  heardFrom = performance.now(); waitForSpeech = false;
  const SR = window.SpeechRecognition ?? window.webkitSpeechRecognition;
  if (!SR) { const m = 'no speech recognition in this browser — voice works, captions don’t'; flashHint(m); logChat('*', m); wanted = false; return; }
  const me = rec = new SR();
  // a recognizer that is no longer current (replaced, or captions off) is ignored: its late events are not this session's
  const own = (fn) => (...a) => { if (rec === me) fn(...a); };
  rec.continuous = true;
  rec.interimResults = false;
  rec.lang = navigator.language || 'en-US';
  try { window.__sttLang = rec.lang; } catch { }
  rec.onresult = own((e) => {
    // count interims too: a stream that never finalizes (Android) looks like silence from outside
    let fin = 0, interim = 0;
    for (let i = e.resultIndex; i < e.results.length; i++) {
      (e.results[i].isFinal ? fin++ : interim++);
    }
    toldInChat = null;
    try {
      mark(`results: ${fin} final, ${interim} interim`
        + (fin === 0 && interim > 0 ? '  ← hearing you, never finalizing' : ''),
        fin ? 'result:final' : 'result:interim');
    } catch { }
    for (let i = e.resultIndex; i < e.results.length; i++) {
      if (!e.results[i].isFinal) continue;
      const text = e.results[i][0].transcript.trim();
      if (!text || !wanted || !micIsLive() || !keyAllows()) continue;
      if (!roomHeardLately()) { mark('A caption was dropped because the room had not heard you in the 5 seconds before it.', 'drop:unheard'); continue; }
      ++uttSeq; say(`🎙 ${text}`, { spoken: true, utt: uttSeq, live: true });
    }
  });
  // Chrome ends recognition on silence: restart while wanted AND the mic is live
  // (SpeechRecognition holds its own capture, so the mic toggle must govern it; fails closed).
  rec.onend = own(() => {
    listening = false; heardFrom = performance.now();
    const secs = ((performance.now() - firstStart) / 1000).toFixed(0);
    draining = false;
    if (wanted && micIsLive() && !keyAllows()) mark('idle: push-to-talk key up');
    else if (wanted && micIsLive() && waitForSpeech) mark('idle: captions failed, trying again when you next speak');
    else if (wanted && micIsLive()) {
      try {
        rec.start(); listening = true; restarts++;
        mark(`ended+restarted ${restarts}× in ${secs}s${restarts >= 3 ? '  ← the session keeps dying; captions cannot finalize' : ''}`, 'end');
      } catch (err) { mark(`restart failed: ${err?.message ?? err}`); report('stt restart', err); }
    }
    else if (wanted) { wanted = false; rec = null; mark('stopped: mic is off'); report('stt', 'stopped: mic is off'); }
  });
  let sawAudio = false, session = 0;
  rec.onaudiostart = own(() => { sawAudio = true; mark('audio reached the recognizer', 'audiostart'); });
  rec.onstart = own(() => {
    mark('started', 'start');
    const mine = ++session; sawAudio = false;
    // started but no audio is the mic-contention signature, otherwise invisible
    setTimeout(own(() => {
      if (wanted && listening && mine === session && !sawAudio) {
        mark('started but NO audio after 4s (mic contention?)');
        const m = 'captions: recognition started but no audio reached it — '
          + 'another app or tab may hold the microphone';
        flashHint(m); logChat('*', m);
        report('stt', 'started but onaudiostart never fired (mic contention?)');
      }
    }), 4000);
  });
  rec.onsoundstart = own(() => mark('sound detected (not necessarily speech)', 'sound'));
  rec.onspeechstart = own(() => mark('SPEECH detected', 'speech'));
  rec.onspeechend = own(() => mark('speech ended', 'speechend'));
  rec.onnomatch = own(() => {
    mark('nomatch — heard something, recognised nothing', 'nomatch');
    const now = Date.now();
    if (now - lastMissNotice > 30_000) {
      lastMissNotice = now;
      logChat('*', '(didn\u2019t catch that)');
    }
  });
  rec.onerror = (e) => {
    if (rec && rec !== me) return;   // replaced by a newer recognizer: its stale error is not this session's (captions off, `rec` null: still said)
    mark(`error: ${e.error}`, `err:${e.error}`);
    if (e.error === 'no-speech' || e.error === 'aborted') return;
    report('stt', e.error);
    const said = {
      'audio-capture': 'captions: something else is holding the microphone',
      'not-allowed': 'captions: speech recognition was denied — it needs its own permission, separate from the mic',
      'service-not-allowed': 'captions: speech recognition was denied by the browser or OS',
      'network': 'your words aren’t becoming text: this browser can’t reach its speech service. Your voice still goes out. If it keeps happening, try another browser',
      'language-not-supported': `captions: no recognizer for ${me.lang}`,   // this recognizer's: `rec` may be gone or replaced
    }[e.error];
    const m = said ?? `captions stopped: ${e.error}`;
    flashHint(m);
    if (rec === me) waitForSpeech = true;
    if (toldInChat === e.error) return;   // the hint every time, the chat once until captions work again
    toldInChat = e.error; logChat('*', m);
  };
  if (!keyAllows()) return;
  try { rec.start(); listening = true; } catch (e) {
    console.warn('[stt] start failed', e); wanted = false;
    const m = `captions couldn’t start: ${e?.message ?? e}`;
    flashHint(m); logChat('*', m);
  }
}

// PTT key or mode changed: listen only while the key allows; a release stop()s so held speech still finalizes
function pttSync() {
  if (!rec || !wanted) return;
  if (keyAllows()) { waitForSpeech = false; try { rec.start(); listening = true; } catch { } return; }
  if (!listening) return;   // an idle recognizer fires no onend, so `draining` would never clear
  draining = true;
  try { rec.stop(); } catch { draining = false; }
}
function retryOnSpeech(heard) {
  if (!heard || !waitForSpeech || listening || !rec || !wanted || !keyAllows()) return;
  try { rec.start(); listening = true; waitForSpeech = false; } catch (err) { mark(`restart failed: ${err?.message ?? err}`); }
}
bus.on('audio:room-hears', retryOnSpeech);
bus.on('audio:ptt', pttSync);
bus.on('audio:ptt-held', pttSync);

function syncSTT() {
  const want = sttConsented() && micIsLive() && sttAvailable();
  if (want !== wanted) setSTT(want);
}
bus.on('audio:mic', syncSTT);
bus.on('audio:mute', syncSTT);
bus.on('audio:stt-consent', syncSTT);
