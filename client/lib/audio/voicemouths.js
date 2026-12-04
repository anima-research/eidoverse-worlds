import { CONFIG, bus } from '../base.js';
import { micOn as meshMicOn, isMuted, micAnalyserLevel as meshMicLevel, roomHears } from './micstate.js';

import { remotes, noteSpeaking } from '../player/remotes.js';
import { sendTyping } from '../net.js';
import { getMe } from '../player/mybody.js';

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
    if (typeof window.relayPeerLevels === 'function') return window.relayPeerLevels();
    return new Map();
  } catch { return new Map(); }
};

const VOICE_GATE = 0.045;

// its own timer, not the frame loop: rAF stops in a hidden tab while the mic keeps sending
let _micGlyphOn = false, _micGlyphAt = 0;
function updateSpeakCue(now) {
  const show = roomHears();
  if (show !== _micGlyphOn || (show && now - _micGlyphAt > 1500)) {
    _micGlyphOn = show; _micGlyphAt = now;
    sendTyping(null, show ? 'mic' : null);
    getMe()?.setTyping(show ? 'mic' : null);
  }
}
setInterval(() => updateSpeakCue(performance.now()), 100);

export function updateVoiceMouths(now) {
  const me = getMe();
  if (me) me.voiceLevel = micIsOn() && !isMuted() ? myLevel() : null;
  const levels = allPeerLevels();
  for (const [id, r] of remotes) {
    const lv = levels.get(id);
    if (r.avatar) r.avatar.voiceLevel = lv == null ? null : lv;
    if (lv != null && lv > VOICE_GATE) noteSpeaking(id, 600);
  }
}

function performSpeech({ actor, text }) {
  const av = actor === CONFIG.name ? getMe() : remotes.get(actor)?.avatar;
  av?.say(text);
  if (actor !== CONFIG.name) noteSpeaking(actor, Math.min(12000, 3000 + text.length * 30));
}
bus.on('caption', performSpeech);
bus.on('speech', performSpeech);
