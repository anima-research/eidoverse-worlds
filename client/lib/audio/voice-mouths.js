import { CONFIG, bus } from '../base.js';
import { micOn as meshMicOn, isMuted, micAnalyserLevel as meshMicLevel } from './mic-state.js';

import { remotes, noteSpeaking } from '../player/remotes.js';
import { sendTyping } from '../net.js';
import { getMe } from '../player/my-body.js';
import { CUE_REPEAT_MS } from '../../../shared/presence-wire.js';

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

// the 🎙 others see is roomHears(), told by mic-state.js as it changes ('audio:room-hears'), so a press shorter than any
// poll shows too. Remotes drop a 'mic' 4 s after the last one (nameplate.js), so while it shows it is re-sent every
// 1.5 s on its own timer, not the frame loop: rAF stops in a hidden tab while the mic keeps sending. 'off' takes it
// down at once.
let _resend = null;
function setSpeakCue(show) {
  clearInterval(_resend); _resend = null;
  const send = () => { sendTyping(null, show ? 'mic' : 'off'); getMe()?.setTyping(show ? 'mic' : null); };
  send();
  if (show) _resend = setInterval(send, CUE_REPEAT_MS);
}
bus.on('audio:room-hears', setSpeakCue);

export function updateVoiceMouths() {
  const me = getMe();
  if (me) me.voiceLevel = micIsOn() && !isMuted() ? myLevel() : null;
  const levels = allPeerLevels();
  for (const [id, r] of remotes) {
    const lv = levels.get(id);
    if (r.avatar) r.avatar.voiceLevel = lv == null ? null : lv;
    if (lv != null && lv > VOICE_GATE) noteSpeaking(id, 600);
  }
}

function performSpeech({ actor, text, utt = null, state = null }) {
  const av = actor === CONFIG.name ? getMe() : remotes.get(actor)?.avatar;
  av?.say(text, state != null ? { utt, state } : undefined);
  if (actor !== CONFIG.name && state !== 'aborted') {
    noteSpeaking(actor, state === 'streaming' ? 1500 : Math.min(12000, 3000 + String(text ?? '').length * 30));
  }
}
bus.on('caption', performSpeech);
bus.on('speech', performSpeech);
