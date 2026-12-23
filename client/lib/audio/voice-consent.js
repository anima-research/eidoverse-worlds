import { bus } from '../base.js';
import { chooseCenter } from '../edit/confirm-center.js';   // the house question: the centre card, or the ask quad in a headset
import { clampMaxHearingRadius, SPEECH_DEFAULTS } from '../../../shared/speech.js';

const KEY = 'eido.audio.prefs';
export const AUDIO_DEFAULTS = Object.freeze({ recvVoice: false, volVoices: 1, volWorld: 1, volTts: 1, sttConsent: null,
  micFloor: 0.12,
  pttMode: false,
  maxHearingRadius: null });
const DEFAULTS = AUDIO_DEFAULTS;

// a stored false without sttAnswered is from before #386, when a dismissal was saved as false too: not an answer
const answered = (p) => (p.sttConsent === false && !p.sttAnswered ? { ...p, sttConsent: null } : p);
const migrateHearingCap = (p) => (p.maxHearingRadius === undefined && p.earmuffs !== undefined
  ? { ...p, maxHearingRadius: clampMaxHearingRadius(p.earmuffs) } : p);
const read = () => { try { const raw = localStorage.getItem(KEY); const parsed = raw ? JSON.parse(raw) : {}; return answered({ ...DEFAULTS, ...migrateHearingCap(parsed) }); } catch { return { ...DEFAULTS }; } };
let prefs = read();
if (typeof addEventListener === 'function') addEventListener('storage', (e) => {   // another tab's change
  if (e.key !== KEY && e.key !== null) return;
  const was = prefs.sttConsent; prefs.sttConsent = read().sttConsent;
  if (prefs.sttConsent !== was) bus.emit('audio:stt-consent', prefs.sttConsent);
});

const save = () => { try { localStorage.setItem(KEY, JSON.stringify(prefs)); } catch { /* private mode */ } };

export const VOICE_FULL_M = SPEECH_DEFAULTS.near, VOICE_SILENT_M = SPEECH_DEFAULTS.radius;

export const maxHearingRadius = () => clampMaxHearingRadius(prefs.maxHearingRadius);
export function setMaxHearingRadius(v) {
  const next = clampMaxHearingRadius(v);
  if (next === prefs.maxHearingRadius) return next;
  prefs.maxHearingRadius = next; delete prefs.earmuffs; save();
  bus.emit('audio:max-hearing-radius', next);
  return next;
}

export const audioPrefs = () => ({ ...prefs });
export const receivingVoice = () => prefs.recvVoice;
export const volumeFor = (cat) => (
  cat === 'world' ? prefs.volWorld : cat === 'tts' ? prefs.volTts : prefs.volVoices);

export function setReceiveVoice(on) {
  const next = !!on;
  if (next === prefs.recvVoice) return prefs.recvVoice;
  prefs.recvVoice = next; save();
  bus.emit('audio:receive', next);
  return next;
}

let hushed = false;
export const isHushed = () => hushed;
export function setHush(on) {
  const next = !!on;
  if (next === hushed) return hushed;
  hushed = next;
  bus.emit('audio:hush', hushed);
  return hushed;
}

export function setVolume(cat, v) {
  const n = Math.max(0, Math.min(1, Number(v) || 0));
  if (cat === 'world') prefs.volWorld = n;
  else if (cat === 'tts') prefs.volTts = n;
  else prefs.volVoices = n;
  save();
  bus.emit('audio:volume', { cat, value: n });
  return n;
}

export const pttMode = () => !!prefs.pttMode;
export function setPttMode(on) {
  const next = !!on;
  if (next === prefs.pttMode) return prefs.pttMode;
  prefs.pttMode = next; save();
  bus.emit('audio:ptt', next);
  return next;
}

export const micFloor = () => prefs.micFloor;
export function setMicFloor(v) {
  prefs.micFloor = Math.max(0, Math.min(0.2, Number(v) || 0));
  save();
  bus.emit('audio:micfloor', prefs.micFloor);
  return prefs.micFloor;
}

// ---- STT consent -----------------------------------------------------------
// SpeechRecognition ships audio to a vendor endpoint, so STT needs its own explicit, revocable
// consent, never assumed from the mic toggle.
export const sttConsented = () => prefs.sttConsent === true;
const sttAsked = () => prefs.sttConsent !== null && prefs.sttConsent !== undefined;
export function setSttConsent(on) {
  prefs.sttConsent = !!on; prefs.sttAnswered = true; save();
  bus.emit('audio:stt-consent', prefs.sttConsent);
  return prefs.sttConsent;
}

/** Ask once; a remembered answer, yes or no, is returned without asking again (the audio panel
 *  is where it changes). Only a pressed answer is remembered: `ask` resolves true (yes), false (no), or anything else
 *  for a question nobody answered (Esc, the backdrop, another question replacing it, leaving the headset). That one
 *  says no for now and saves nothing, so the next mic-on asks again. Asked again while the question is open, it
 *  returns the open question's answer (asking it once). */
let asking = null;   // the question in flight: a second ask while it is open (mic on → off → on) shares its answer
export function ensureSttConsent(ask = defaultAsk) {
  if (sttAsked()) return Promise.resolve(prefs.sttConsent === true);
  // one question, one answer: a second copy would be asked again after the first was answered, and its answer would
  // overwrite the one the person just gave
  if (asking) return asking;
  asking = (async () => {
    const yes = await ask();
    if (yes !== true && yes !== false) return false;   // dismissed: not an answer
    setSttConsent(yes);
    return prefs.sttConsent === true;
  })().finally(() => { asking = null; });
  return asking;
}

function defaultAsk() {
  // its own dismissal value: confirmCenter folds "dismissed" into "no", and a remembered no would never ask again
  return chooseCenter({
    title: 'Turn on speech-to-text?',
    body: 'Your microphone audio will be sent to your browser vendor\'s speech ' +
      'service (a third party outside this world) to be transcribed. The text ' +
      'is then posted as your chat message and stored in the world log. ' +
      'Voice chat itself does NOT require this — you can talk without it. ' +
      'Either answer is remembered: change it any time in settings → audio → speech-to-text.',
    choices: [{ v: 'yes', label: 'Turn on' }, { v: 'no', label: 'Keep it off' }], cancel: 'dismissed', focus: 'no',
  }).then((v) => (v === 'yes' ? true : v === 'no' ? false : null));
}

const gateThresholdDb = () => -60 + Math.min(1, Math.max(0, prefs.micFloor / 0.2)) * 60;

/** Same threshold as a linear amplitude, for comparing against an RMS reading. */
export const gateThreshold = () => Math.pow(10, gateThresholdDb() / 20);
