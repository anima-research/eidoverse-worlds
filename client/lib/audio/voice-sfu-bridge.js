import { bus, CONFIG } from '../base.js';
import { net, sendRelayCredRequest, sendVoiceConsent, sendJoined, sendMaxHearingRadius } from '../net.js';
import { sfuConnect, sfuOnOffer, sfuMic, sfuPeerLevels, sfuMyLevel,
  sfuDiagClient, sfuClose, sfuActive, sfuSpeakerEntries, sfuInboundStats, sfuMicOn,
  sfuMicWanted, sfuDropSpeaker, sfuRestoreSpeaker, sfuSilence, sfuRepublishSynth } from './voice-sfu.js';
import { remotes } from '../player/remotes.js';
import { myState } from '../player/controller.js';
import { state, onWorldChange } from '../state.js';
import { statusChip, clearStatusChip } from '../ui/status-chips.js';
import { isHushed, volumeFor, receivingVoice, maxHearingRadius } from './voice-consent.js';
import { volumeWorks } from './element-volume.js';
import { setGeneratorRebuildHook, synthProvider } from './voice-source.js';
import { setModeratorMute } from './mic-state.js';
import { audioVolumesOf, audioVolumesNow, foldOfView, zoneChangeTouches } from '../../../shared/zone.js';
import { speechConfigOf, speechGain } from '../../../shared/speech.js';
import { serverNow } from '../server-clock.js';

const send = (o) => { sendJoined(o); };

const DEAF_AFTER_MS = 5000;   // a reconnect (an avatar change makes one) mends itself in a second or two without a word
let deafSince = null;
/** While you want your mic on and voice has no connection, a chip says so: the mic icon alone looks fine, or just off. */
function paintUnconnected() {
  // out of the world altogether, the offline chip says it; where voice is off, the mic's own words do
  const cut = net.joined && !window.__voiceRelayAbsent && sfuMicWanted() && !sfuActive();
  if (!cut) { if (deafSince != null) clearStatusChip('voice'); deafSince = null; return; }
  const now = performance.now();
  if (deafSince === null) deafSince = now;
  if (deafSince === Infinity || now - deafSince < DEAF_AFTER_MS) return;
  deafSince = Infinity;   // shown
  statusChip({ id: 'voice', level: 'err', label: 'Voice isn’t connected', title: 'Voice isn’t connected',
    body: 'You turned your mic on, but nobody can hear you, and you can’t hear anyone’s voice. The page tries to reconnect a few times by itself. If this stays, reload the page.' });
}

const voiceMuted = (r) => !!r?.muted?.channels?.includes('voice');
setModeratorMute(voiceMuted(net.myRights));
bus.on('your-rights', (r) => setModeratorMute(voiceMuted(r)));

setGeneratorRebuildHook(() => {
  if (!synthProvider()?.available?.()) return;
  if (sfuMicOn()) return void sfuRepublishSynth();
  void sfuMic(false);
});

export function initVoiceSfu(name) {
  let askedSeq = -1;
  let recoveryAttempts = 0, recoveryTimer = null;
  const clearRecovery = () => {
    recoveryAttempts = 0;
    if (recoveryTimer) { clearTimeout(recoveryTimer); recoveryTimer = null; }
  };
  const askForJoin = (n) => {
    if (!n?.joined) { askedSeq = -1; clearRecovery(); return; }
    const seq = n.joinSeq ?? 0;
    if (askedSeq === seq) return;
    askedSeq = seq;
    clearRecovery();
    sfuClose();
    if (!window.__voiceRelayAbsent) sendRelayCredRequest();   // the join says when voice is off here
    else if (sfuMicWanted()) void sfuMic(false);   // or the mic would go live by itself the day voice is on again
    sendVoiceConsent(receivingVoice());
    const r = maxHearingRadius();
    if (r != null) sendMaxHearingRadius(r);
  };
  bus.on('rejoin-sent', () => { clearRecovery(); sfuClose(); });
  bus.on('net', askForJoin);
  askForJoin(net);

  bus.on('surface-transition', ({ actor, surface, gen }) => {
    if (surface !== 'voice' && surface !== 'voice-relay') return;
    if (actor === CONFIG.name) return;
    if (gen == null) {
      sfuDropSpeaker(actor);
      return;
    }
    if (sfuRestoreSpeaker(actor)) {
      console.info(`[sfu] ${actor} returned on reused voice route (gen ${gen}) — re-attached`);
      return;
    }
    if (!sfuActive()) return;
    console.info(`[sfu] ${actor} has a new voice leg (gen ${gen}) — asking to re-negotiate`);
    send({ type: 'sfu-want-negotiate' });
  });

  bus.on('sfu-media-live', clearRecovery);
  bus.on('sfu-media-dead', ({ reason }) => {
    if (recoveryTimer) return;
    if (!net.joined) return;
    if (recoveryAttempts >= 3) {
      console.error(`[sfu] media path dead (${reason}) — giving up after 3 recovery attempts; reload to retry`);
      return;
    }
    const delay = [2000, 8000, 20000][recoveryAttempts++];
    console.warn(`[sfu] media path dead (${reason}) — re-joining voice in ${delay / 1000}s (attempt ${recoveryAttempts}/3)`);
    recoveryTimer = setTimeout(() => {
      recoveryTimer = null;
      if (!net.joined) return;
      sendRelayCredRequest();
      sendVoiceConsent(receivingVoice());
    }, delay);
  });

  bus.on('relay-cred', async (cred) => {
    if (recoveryTimer) { clearTimeout(recoveryTimer); recoveryTimer = null; }
    await sfuConnect(cred, send);
    if (sfuMicWanted()) { await sfuMic(true); bus.emit('audio:mic', sfuMicOn()); }
    send({ type: 'sfu-want-negotiate' });
  });

  bus.on('audio:receive', (on) => sendVoiceConsent(on));
  bus.on('audio:max-hearing-radius', (r) => sendMaxHearingRadius(r));

  bus.on('sfu-offer', (m) => sfuOnOffer(m.sdp, send));
  bus.on('sfu-want-negotiate', () => send({ type: 'sfu-want-negotiate' }));

  let audioVols = [];
  let audioFold = null;
  let audioVolIds = new Set();
  let speechCfg = speechConfigOf(state.st);
  const refreshSpeech = () => {
    speechCfg = speechConfigOf(state.st);
    audioFold = foldOfView(state.st);
    audioVols = audioVolumesOf(audioFold);
    // Include disabled / off-chain audio-volume entities too so re-enabling a parent triggers refreshSpeech.
    const ids = new Set(audioVols.map((v) => v.id));
    for (const [id, ent] of Object.entries(audioFold?.entities ?? {})) {
      if (ent?.c?.['audio-volume'] !== undefined) ids.add(id);
    }
    audioVolIds = ids;
  };
  refreshSpeech();
  onWorldChange((ev) => {
    if (zoneChangeTouches(ev, state.st.entities, audioVolIds)) refreshSpeech();
  });

  const aim = () => {
    const myPos = [myState.pos.x, myState.pos.y, myState.pos.z];
    const cap = maxHearingRadius();
    const quiet = isHushed() || volumeFor('voices') === 0;
    const vols = audioFold ? audioVolumesNow(audioFold, audioVols, serverNow()) : audioVols;
    for (const [id, s] of sfuSpeakers()) {
      if (quiet) { s.wantVolume = s.level = 0; continue; }   // no fade, which a slow page would stretch; also somebody whose body is away
      const r = remotes.get(id);
      if (!r?.avatar?.root || !s.audio?.srcObject) continue;
      const sp = r.avatar.root.position;
      const g = speechGain(speechCfg, vols, [sp.x, sp.y, sp.z], myPos, { mode: 'voice', maxHearingRadius: cap }).gain;
      s.wantVolume = g * volumeFor('voices');
    }
  };
  const STEP = 60 / 700;
  const fade = () => {
    const works = volumeWorks();
    if (works === null) return;   // everybody arrives silent, and waits
    for (const [id, s] of sfuSpeakers()) {
      if (!s.audio?.srcObject) continue;
      const d = s.wantVolume - s.level;
      s.level = !works || Math.abs(d) <= STEP ? s.wantVolume : s.level + Math.sign(d) * STEP;
      if (works) s.audio.volume = s.level;
      sfuSilence(id, s, s.level === 0);   // by our own number, never the element's: an iPhone reads back what was written
    }
  };
  setInterval(aim, 300);
  setInterval(fade, 60);
  // inside the press itself: at once, and Safari lets a press unmute
  const now = () => { aim(); fade(); };
  bus.on('audio:hush', now);
  bus.on('audio:volume', now);

  setInterval(paintUnconnected, 500);

  setInterval(() => {
    if (!sfuActive()) return;
    const p = myState.pos;
    send({ type: 'sfu-pos', x: +p.x.toFixed(2), y: +p.y.toFixed(2), z: +p.z.toFixed(2) });
  }, 500);

  window.relayDiag = sfuDiagClient;
  window.__voiceSpeakerEls = () =>
    sfuSpeakerEntries().map(([id, s]) => ({ id, audio: s.audio }));
  window.relayMic = () => sfuMic(true);
  window.relayPeerLevels = sfuPeerLevels;
  window.__sfuMicOn = sfuMicOn;
  window.__sfuMyLevel = sfuMyLevel;
  window.sfuStats = sfuInboundStats;
  window.__sfuMic = async () => {
    await sfuMic(!sfuMicOn());
    const on = sfuMicOn();
    bus.emit('audio:mic', on);
    return on;
  };
  addEventListener('beforeunload', sfuClose);
}

const sfuSpeakers = sfuSpeakerEntries;
