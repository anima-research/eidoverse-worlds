import { bus } from '../base.js';
import { audioContext } from './audio-ctx.js';
import { logChat } from '../ui/chat.js';
import { playWhenAllowed } from './audio-unlock.js';
import { why } from '../debug-log.js';
import { isMuted } from '../hidden.js';
import { rawMicStream, setMicLive, dropDevice, gateFor, gateIsUnavailable, ungatedAllowed,
  setLaneEnabled, setLaneCarrier } from './mic-state.js';

let pc = null, cred = null, micStream = null, wantMic = false;
let iceStallTimer = null;
let _myAn = null, _myBuf = null, _myStream = null;
const clearStall = () => { if (iceStallTimer) { clearTimeout(iceStallTimer); iceStallTimer = null; } };
function releaseMic() {
  if (!micStream) return;
  for (const t of micStream.getTracks()) { try { t.stop(); } catch { } }
  micStream = null;
  dropDevice();
}
function closePc() {
  clearStall();
  if (pc) {
    try { pc.onicecandidate = pc.ontrack = pc.oniceconnectionstatechange = pc.onconnectionstatechange = null; pc.close(); }
    catch { }
  }
  pc = null;
  speakerTracks.clear();
}
const routeQueue = [];
bus.on('sfu-route', (m) => routeQueue.push(m.speaker));
const speakers = new Map();
/** Live receiver tracks per speaker on the current `pc` (the server reuses a transceiver by speaker id across drops, so
 *  WebRTC `ontrack` does not fire a second time when a dropped speaker returns). Cleared in `closePc()`. */
const speakerTracks = new Map();

export const sfuActive = () => !!pc && pc.connectionState === 'connected';
export const sfuMicOn = () => !!micStream && wantMic;
/** Is this lane reaching the server right now? The connection is up (ICE and DTLS: a stalled or failed ICE is not), the
 *  lane is what we published, and one of its tracks is on a sender whose negotiated direction sends. A track placed on
 *  a sender that is not yet negotiated (replaceTrack before the answer, a bare pre-offer addTrack) is not carried. */
export function sfuCarries(lane) {
  if (!sfuActive() || !lane || lane !== micStream) return false;
  const tracks = lane.getTracks?.() ?? [];
  return pc.getTransceivers().some((t) => !!t.sender?.track && tracks.includes(t.sender.track)
    && (t.currentDirection === 'sendonly' || t.currentDirection === 'sendrecv'));
}
setLaneCarrier(sfuCarries);
/** Intent, as distinct from sfuMicOn(): a press before `pc` exists sets only this, and the bridge
 *  replays it once the credential lands. */
export const sfuMicWanted = () => wantMic;

function setMuted(id, s) {
  s.audio.muted = isMuted(id) || s.silent;
  if (!s.audio.muted && s.audio.srcObject && s.audio.paused) playWhenAllowed(s.audio, id);   // Safari may pause an element a script unmutes
}
/** Nobody's voice at all (Hush, the voices slider at 0, out of earshot): muted, because an iPhone's volume can't be set. */
export function sfuSilence(id, s, on) {
  if (s.silent === on) return;
  s.silent = on;
  setMuted(id, s);
}

function attach(id, track) {
  let s = speakers.get(id);
  if (!s) {   // silent until the bridge says how loud: that takes a body to measure from, and I may be hushed
    s = { audio: new Audio(), wantVolume: 0, level: 0, silent: true };
    speakers.set(id, s);
  }
  setMuted(id, s);
  s.audio.autoplay = true;
  s.audio.playsInline = true;
  const stream = new MediaStream([track]);
  s.audio.srcObject = stream;
  s.stream = stream;
  // autoplay policy: a real user's first join needs the unlock queue (audio-unlock.js)
  playWhenAllowed(s.audio, id);
}

bus.on('roster', () => { for (const [id, s] of speakers) setMuted(id, s); });

export async function sfuConnect(credential, send) {
  cred = credential;
  releaseMic();
  closePc();
  _myAn = null; _myStream = null;
  // the server chooses the ICE config (the credential's iceServers), so an operator can point at
  // their own STUN/TURN; without one a peer on another network stalls in 'checking'
  pc = new RTCPeerConnection({ iceServers: credential?.iceServers ?? [] });

  routeQueue.length = 0;
  pc.ontrack = (e) => {
    const viaMsid = e.streams?.[0]?.id;
    const viaQueue = routeQueue.shift();
    const id = (viaMsid && viaMsid !== 'default') ? viaMsid : viaQueue;
    if (viaMsid && viaQueue && viaMsid !== 'default' && viaMsid !== viaQueue) {
      console.warn('[sfu] route identity mismatch — msid', viaMsid, 'vs queue', viaQueue, '(trusting msid)');
    }
    if (id) { speakerTracks.set(id, e.track); attach(id, e.track); }
  };

  let _sawNonHostCandidate = false;
  pc.onicecandidate = (e) => {
    if (!e.candidate) return;
    if (e.candidate.type && e.candidate.type !== 'host') _sawNonHostCandidate = true;
    send({ type: 'sfu-ice', candidate: e.candidate, gen: cred?.mediaGen });
  };

  // A connection that never connects must say so to the person (the mic meter reads capture, not
  // transmission). Without a viable pair ICE just sits in 'checking', so a stall is reported like
  // 'failed'; 'disconnected' is often transient and is not, unless RTCPeerConnection.connectionState
  // itself transitions to 'failed' (DTLS / transport dead while ICE still sits at 'disconnected').
  let deadNoted = false;
  const myPc = pc;
  const markDead = (reason, chatMsg) => {
    if (myPc !== pc) return;
    clearStall();
    if (deadNoted) return;
    deadNoted = true;
    if (chatMsg) logChat('*', chatMsg);
    bus.emit('sfu-media-dead', { reason });
  };
  const markLive = () => {
    if (myPc !== pc) return;
    clearStall();
    deadNoted = false;
    bus.emit('sfu-media-live', {});
  };
  pc.oniceconnectionstatechange = () => {
    if (myPc !== pc) return;
    const st = pc.iceConnectionState;
    if (st === 'checking') {
      clearStall();
      iceStallTimer = setTimeout(() => {
        if (myPc !== pc) return;
        if (pc.iceConnectionState === 'checking' || pc.iceConnectionState === 'new') {
          const hostOnly = !_sawNonHostCandidate;
          console.error('[voice] 🔴 ICE STALLED — no media path. '
            + `iceConnectionState=${pc.iceConnectionState} after 8s.`
            + (hostOnly ? '  Only HOST candidates were gathered: this peer can only reach '
                + 'the server on the same machine/LAN. A phone or remote listener needs a '
                + `STUN/TURN server it can reach (this connection had ${credential?.iceServers?.length ?? 0} ICE servers configured).`
                : '')
            + '  Your mic is capturing (the meter is local) but NOTHING is being transmitted.');
          markDead('ice-stalled', 'voice: no media path to the server — mic is on but nobody can hear you');
        }
      }, 8000);
    } else if (st === 'connected' || st === 'completed') {
      console.info(`[voice] ICE ${st} — media path is live`);
      markLive();
    } else if (st === 'failed') {
      console.error('[voice] 🔴 ICE FAILED — no media path to the server. '
        + 'Mic capture is unaffected and still looks healthy; nothing is reaching anyone.');
      markDead('ice-failed', 'voice: connection failed — reconnecting voice…');
    } else if (st === 'closed') {
      clearStall();
    }
  };
  pc.onconnectionstatechange = () => {
    if (myPc !== pc) return;
    const st = pc.connectionState;
    if (st === 'connected') {
      markLive();
    } else if (st === 'failed') {
      console.error(`[voice] 🔴 RTCPeerConnection FAILED (ice=${pc.iceConnectionState}) — no media path to the server.`);
      markDead('conn-failed', 'voice: connection failed — reconnecting voice…');
    } else if (st === 'closed') {
      clearStall();
    }
  };
  return pc;
}

export async function sfuOnOffer(sdp, send) {
  if (!pc) return;
  const myPc = pc;
  await myPc.setRemoteDescription({ type: 'offer', sdp });
  if (myPc !== pc) return;
  const answer = await myPc.createAnswer();
  if (myPc !== pc) return;
  await myPc.setLocalDescription(answer);
  if (myPc !== pc) return;
  // rescue a stranded publish: a publish that beat the first offer can sit on a transceiver JSEP
  // associated a recv route; a live outbound track with no m-line sending moves to the floor
  const outTrack = micStream?.getTracks?.()[0];
  if (outTrack && outTrack.readyState === 'live'
      && !myPc.getTransceivers().some((t) => t.currentDirection === 'sendonly')) {
    const floor = myPc.getTransceivers().find(
      (t) => t.currentDirection === 'inactive' || t.direction === 'inactive');
    if (floor) {
      why('publish', 'post-offer rescue: outbound track was stranded — moving to the floor');
      await floor.sender.replaceTrack(outTrack);
      if (myPc !== pc) return;
      floor.direction = 'sendonly';
      bus.emit('sfu-want-negotiate', {});
    }
  }
  send({ type: 'sfu-answer', sdp: answer.sdp, gen: cred?.mediaGen ?? cred?.gen, cred: cred && {
    world: cred.world, id: cred.id, primaryGen: cred.primaryGen,
    mediaGen: cred.mediaGen ?? cred.gen, incarnation: cred.incarnation, nonce: cred.nonce } });
}

let micPending = null;
let micPendingPc = null;

/** Publish or release the mic. Mic off with a synth provider available swaps the source instead
 *  of muting, so the sender keeps publishing. */
export async function sfuMic(on = true) {
  wantMic = on;
  if (!pc) return;
  if (!on) {
    const { synthProvider } = await import('./voice-source.js');
    const prov = synthProvider();
    why('publish', `mic off · provider=${prov ? 'registered' : 'NONE'}`
      + (prov ? ` · available=${!!prov.available?.()}` : ''));
    if (prov?.available?.()) {
      if (micStream) {
        for (const t of micStream.getTracks()) { try { t.stop(); } catch { } }
        micStream = null;
      }
      why('publish', 'swapping to synth');
      return void sfuPublish();
    }
    if (micStream) setLaneEnabled(false, micStream);
    try { (await import('./mic-state.js')).setMicLive(false); } catch { }
    return;
  }
  if (micStream && !micStream.synthetic) {
    setLaneEnabled(true, micStream);
    setMicLive(true);
    return;
  }
  if (micStream?.synthetic) {
    for (const t of micStream.getTracks()) { try { t.stop(); } catch { } }
    micStream = null;
  }
  if (micPending && micPendingPc === pc) {
    await micPending;
    return;
  }
  return sfuPublish();
}

/** When no microphone could be opened, a synthesized voice is sent in its place. When that voice is rebuilt, this sends its
 *  new track. The mic stays on, and the browser does not ask for the microphone again. A real microphone's track is left alone. */
export async function sfuRepublishSynth() {
  while (micPending) { try { await micPending; } catch { } }
  if (!pc || !micStream?.synthetic) return;
  return sfuPublish({ synthOnly: true });
}

async function sfuPublish({ synthOnly = false } = {}) {
  if (!pc) return;
  while (micPending) {
    if (micPendingPc === pc) return micPending;
    try { await micPending; } catch { }
  }
  const myPc = pc;
  micPendingPc = myPc;
  micPending = (async () => {
    const { voiceSource } = await import('./voice-source.js');
    const asked = wantMic;
    const raw = await voiceSource({ micWanted: asked && !synthOnly });
    if (myPc !== pc) {
      why('publish', 'pc superseded during acquisition — dropping this publish');
      for (const t of raw?.getTracks?.() ?? []) { try { t.stop(); } catch { } }
      return;
    }
    if (wantMic !== asked) {
      why('publish', `intent changed during acquisition (asked mic=${asked}, now ${wantMic}) — dropping ${raw?.synthetic ? 'synth' : 'device'}`);
      for (const t of raw?.getTracks?.() ?? []) { try { t.enabled = false; t.stop(); } catch { } }
      if (!raw?.synthetic) { try { (await import('./mic-state.js')).setMicLive(false); } catch { } }
      return 'intent-changed';
    }
    const s = gateFor(raw);
    setMicLive(!raw?.synthetic && wantMic);
    if (!raw?.synthetic && gateIsUnavailable() && !ungatedAllowed()) {
      bus.emit('voice-gate-unavailable', {});
      wantMic = false;
      dropDevice();
      return;
    }
    why('publish', `published ${s?.synthetic ? 'SYNTH' : 'mic'}`
      + ` · tracks=${s?.getTracks?.().length ?? 0}` + ` · wantMic=${wantMic}`);
    micStream = s;
    // addTrack picks a transceiver for you, and with 2+ people it picks a speaker route, so the track
    // goes on the one the server offered for it, the floor (docs/research/sfu-client-negotiation.md;
    // repro: test/labs/mini-sfu-repro.mjs). Order: the sender we already own (replaceTrack, no
    // renegotiation) → the inactive floor → bare addTrack only when neither exists (solo, pre-offer).
    const track = s.getTracks()[0];
    const mine = pc.getTransceivers().find((t) =>
      t.currentDirection === 'sendonly'
      || (t.currentDirection == null && (t.direction === 'sendonly' || t.direction === 'sendrecv')));
    if (mine) {
      await mine.sender.replaceTrack(track);
    } else {
      const floor = pc.getTransceivers().find(
        (t) => t.currentDirection === 'inactive' || t.direction === 'inactive');
      if (floor) {
        await floor.sender.replaceTrack(track);
        floor.direction = 'sendonly';
      } else {
        for (const t of s.getTracks()) pc.addTrack(t, s);
      }
    }
  })();
  const own = micPending;
  let outcome;
  try {
    outcome = await own;
  } catch (e) {
    if (myPc === pc) wantMic = false;
    console.warn('[sfu] mic not granted:', e?.name || e);
    return;
  } finally {
    if (micPending === own) micPending = null;
  }
  if (outcome === 'intent-changed') {
    if (myPc !== pc) return;
    const { synthProvider } = await import('./voice-source.js');
    const prov = synthProvider();
    if (wantMic || !!prov?.available?.()) return sfuPublish();
    return;
  }
  bus.emit('sfu-want-negotiate', {});
}

export function sfuMyLevel() {
  if (!micStream || !wantMic) return 0;
  try {
    const src = rawMicStream() ?? micStream;
    if (!_myAn || _myStream !== src) {
      const ctx = audioContext();
      _myAn = ctx.createAnalyser(); _myAn.fftSize = 512;
      ctx.createMediaStreamSource(src).connect(_myAn);
      _myBuf = new Float32Array(_myAn.fftSize);
      _myStream = src;
    }
    _myAn.getFloatTimeDomainData(_myBuf);
    let peak = 0;
    for (const v of _myBuf) peak = Math.max(peak, Math.abs(v));
    return peak;
  } catch { return 0; }
}

/** id → peak level per speaker (installed as window.relayPeerLevels by the bridge). */
export function sfuPeerLevels() {
  const out = new Map();
  for (const [id, s] of speakers) {
    if (!s.stream) continue;
    if (!s.an) {
      try {
        const ctx = audioContext();
        s.an = ctx.createAnalyser(); s.an.fftSize = 512;
        ctx.createMediaStreamSource(s.stream).connect(s.an);
        s.buf = new Float32Array(s.an.fftSize);
      } catch { continue; }
    }
    s.an.getFloatTimeDomainData(s.buf);
    let peak = 0;
    for (const v of s.buf) peak = Math.max(peak, Math.abs(v));
    out.set(id, peak);
  }
  return out;
}

export function sfuDiagClient() {
  return {
    transport: 'sfu',
    active: sfuActive(),
    identity: cred?.identity ?? null,
    micPublished: sfuMicOn(),
    iceConnectionState: pc?.iceConnectionState ?? null,
    connectionState: pc?.connectionState ?? null,
    iceGatheringState: pc?.iceGatheringState ?? null,
    speakers: [...speakers.entries()].map(([id, s]) => ({ id, hasStream: !!s.stream })),
  };
}

/** Live speaker records (mutated in place by the bridge's rolloff loops), as entries so the Map stays ours. */
export function sfuSpeakerEntries() { return [...speakers.entries()]; }

/** Inbound-audio stats from the browser's NetEq (jitter buffer depth, time-stretching, PLC). */
export async function sfuInboundStats() {
  if (!pc) return [];
  const out = [];
  (await pc.getStats()).forEach((r) => {
    if (r.type === 'inbound-rtp' && r.kind === 'audio') out.push({
      packetsReceived: r.packetsReceived, packetsLost: r.packetsLost, jitter: r.jitter,
      jitterBufferDelay: r.jitterBufferDelay, jitterBufferTargetDelay: r.jitterBufferTargetDelay,
      jitterBufferEmittedCount: r.jitterBufferEmittedCount,
      concealedSamples: r.concealedSamples, concealmentEvents: r.concealmentEvents,
      insertedSamplesForDeceleration: r.insertedSamplesForDeceleration,
      removedSamplesForAcceleration: r.removedSamplesForAcceleration,
      fecPacketsReceived: r.fecPacketsReceived, fecPacketsDiscarded: r.fecPacketsDiscarded,
    });
  });
  return out;
}

export function sfuDropSpeaker(id) {
  const s = speakers.get(id);
  if (!s) return;
  try { s.audio.pause(); } catch { }
  s.audio.srcObject = null;
  try { s.an?.disconnect(); } catch { }
  speakers.delete(id);
}

/** Re-attach a returning speaker's existing live receiver track on the current `pc` when `ontrack` won't fire again. */
export function sfuRestoreSpeaker(id) {
  if (!pc || speakers.has(id)) return false;
  const track = speakerTracks.get(id);
  if (!track || track.readyState === 'ended') return false;
  attach(id, track);
  return true;
}

export function sfuClose({ muteMic = false } = {}) {
  if (muteMic) {
    wantMic = false;
    setMicLive(false);
  }
  releaseMic();
  closePc();
  _myAn = null; _myStream = null;
  for (const s of speakers.values()) { s.audio.srcObject = null; try { s.an?.disconnect(); } catch {} }
  speakers.clear();
}
