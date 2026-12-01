// voicemouths — live voice as presence: mouths driven by real amplitude, 🎙 glyph while the
// room hears you. STT stays on the log plane and lands afterward as an ordinary say.

import { CONFIG, bus } from '../base.js';
import { micOn as meshMicOn, isMuted, micAnalyserLevel as meshMicLevel, roomHears } from './micstate.js';

import { remotes, noteSpeaking } from '../player/remotes.js';
import { sendTyping } from '../net.js';
import { getMe } from '../player/mybody.js';

// ask the SFU bridge's globals first (voicesfubridge.js installs them), then micstate — as mictoggle.js and stt.js do
const micIsOn = () => {
  try {
    if (typeof window.__sfuMicOn === 'function') return !!window.__sfuMicOn();
    return !!meshMicOn();
  } catch { return false; }
};
const myLevel = () => {
  try {
    if (typeof window.__sfuMyLevel === 'function') return window.__sfuMyLevel();
    return meshMicLevel();
  } catch { return 0; }
};
const allPeerLevels = () => {
  try {
    // an empty Map before the bridge installs the global
    if (typeof window.relayPeerLevels === 'function') return window.relayPeerLevels();
    return new Map();
  } catch { return new Map(); }
};

const VOICE_GATE = 0.045;        // below this is room tone, not speech (remote speakers' mouths only)

// The 🎙 everyone sees over your head has one writer, here, and it is micstate.js roomHears(): the HUD glyph's gold, so
// the two never disagree. It runs on its own timer, not the frame loop, because rAF stops in a hidden tab while the gate
// keeps sending.
let _micGlyphOn = false, _micGlyphAt = 0;
function updateSpeakCue(now) {
  const show = roomHears();
  if (show !== _micGlyphOn || (show && now - _micGlyphAt > 1500)) {   // re-sent inside the remotes' 4 s expiry (nameplate.js)
    _micGlyphOn = show; _micGlyphAt = now;
    sendTyping(null, show ? 'mic' : null);
    getMe()?.setTyping(show ? 'mic' : null);
  }
}
setInterval(() => updateSpeakCue(performance.now()), 100);

export function updateVoiceMouths(now) {
  // mine: local analyser, no round trip (my own mouth, on my own screen: others' mouths move from the audio they receive)
  const me = getMe();
  if (me) me.voiceLevel = micIsOn() && !isMuted() ? myLevel() : null;
  // theirs: one analyser per inbound stream
  const levels = allPeerLevels();
  for (const [id, r] of remotes) {
    const lv = levels.get(id);
    if (r.avatar) r.avatar.voiceLevel = lv == null ? null : lv;
    if (lv != null && lv > VOICE_GATE) noteSpeaking(id, 600);
  }
}

// captions are the live performance (bubble + mouth); the logged say carries spoken:true and
// realize/livechat.js does not re-perform it once the voice leg's receipt lands. caption and
// speech are one routine on two bus names.
function performSpeech({ actor, text }) {
  const av = actor === CONFIG.name ? getMe() : remotes.get(actor)?.avatar;
  av?.say(text);
  if (actor !== CONFIG.name) noteSpeaking(actor, Math.min(12000, 3000 + text.length * 30));
}
// subscribes on import; nothing emits either event before connect()
bus.on('caption', performSpeech);
bus.on('speech', performSpeech);
