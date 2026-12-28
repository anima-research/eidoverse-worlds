// voicesfu + voicesfubridge, executed: when the voice media path dies the bridge asks for a fresh credential and
// reconnects, at most three times (2 s, 8 s, 20 s apart), and a live media path resets the count. voice-sfu.js reports the
// path's state from ICE (failed, or stalled in checking for 8 s, is dead; connected is live); voice-sfu-bridge.js acts on it.
//
// Stubbed: the browser boundary (RTCPeerConnection, a WebAudio context), net.js (the credential ask, voice consent, the
// relay's send), and the chat, audio-unlock, remotes and controller modules as no-ops. voice-sfu.js, voice-sfu-bridge.js,
// mic-state.js, mic-gate.js, voice-consent.js and voice-source.js are the shipped modules. The timers of 2 s and longer that
// voice-sfu.js and voice-sfu-bridge.js set (the recovery waits, the 8 s stall) are held by the test and fired by hand, so a row
// reads the schedule without waiting it out.
//
// Run: bun test/client/voice-sfu-recovery-test.mjs
import { fileURLToPath } from "node:url";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { mock } from "bun:test";
import { until, tryUntil, pause } from "../gate/wait.ts";
import { withFakeClock } from "../harness/fake-clock.ts";
GlobalRegistrator.register({ url: "http://localhost/?world=t&name=p" });
const M = (p) => fileURLToPath(new URL(`../../client/lib/${p}`, import.meta.url));

const net = { joined: true, myRights: null };
let credAsks = 0;
const consents = [], relayed = [];
mock.module(M('net.js'), () => ({
  net, sendRelayCredRequest: () => { credAsks++; }, sendVoiceConsent: (on) => { consents.push(on); }, sendJoined: (m) => { relayed.push(m.type); },
  sendTyping: () => {}, sendMaxHearingRadius: () => {}, requestHistory: () => {},
}));
mock.module(M('ui/chat.js'), () => ({ logChat: () => {} }));
mock.module(M('audio/audio-unlock.js'), () => ({ playWhenAllowed: (a) => { a.start?.(); } }));
const remotes = new Map();
mock.module(M('player/remotes.js'), () => ({ remotes }));
mock.module(M('player/controller.js'), () => ({ myState: { pos: { x: 0, y: 0, z: 0 } } }));
const node = () => ({ connect() {}, disconnect() {} });
mock.module(M('audio/audio-ctx.js'), () => ({
  audioContext: () => ({
    currentTime: 0, sampleRate: 48000, state: 'running', destination: node(),
    createAnalyser: () => ({ ...node(), fftSize: 0, getFloatTimeDomainData() {} }),
    createMediaStreamSource: () => node(),
    createGain: () => ({ ...node(), gain: { value: 0, setTargetAtTime(v) { this.value = v; } } }),
    createDelay: () => ({ ...node(), delayTime: { value: 0, setTargetAtTime() {} } }),
    createMediaStreamDestination: () => ({ ...node(), stream: stream('gated') }),
  }),
}));
function stream(label) { const track = { kind: 'audio', label, enabled: true, readyState: 'live', stop() { this.readyState = 'ended'; } }; return { getTracks: () => [track], getAudioTracks: () => [track] }; }
Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getUserMedia: async () => stream('device') } });
const pcs = [];
globalThis.RTCPeerConnection = class {
  constructor(config) { this.config = config; this.connectionState = 'new'; this.iceConnectionState = 'new'; this.closed = false; pcs.push(this); }
  ice(state) { this.iceConnectionState = state; this.oniceconnectionstatechange?.(); }
  conn(state) { this.connectionState = state; this.onconnectionstatechange?.(); }
  getTransceivers() { return []; }
  addTrack(track) { (this.added ??= []).push(track); }
  close() { this.closed = true; }
};

const realSetTimeout = globalThis.setTimeout, realClearTimeout = globalThis.clearTimeout;
const held = [];
globalThis.setTimeout = (fn, ms = 0, ...args) => {
  if (ms < 2000 || !/voice-sfu(-bridge)?\.js/.test(new Error().stack ?? '')) return realSetTimeout(fn, ms, ...args);
  const h = { fn, ms, fired: false, cleared: false };
  held.push(h);
  return h;
};
globalThis.clearTimeout = (h) => { if (held.includes(h)) h.cleared = true; else realClearTimeout(h); };
const waiting = () => held.filter((h) => !h.fired && !h.cleared);
const fire = (h) => { h.fired = true; h.fn(); };

const said = [];
for (const level of ['warn', 'error']) {
  const real = console[level];
  console[level] = (...a) => { if (/^\[sfu\]/.test(String(a[0]))) said.push(String(a[0])); else if (!/^\[voice\]/.test(String(a[0]))) real(...a); };
}

const { bus } = await import('../../client/lib/base.js');
const { initVoiceSfu } = await import('../../client/lib/audio/voice-sfu-bridge.js');
const { sfuMic, sfuMicWanted, sfuDiagClient, sfuSpeakerEntries } = await import('../../client/lib/audio/voice-sfu.js');
const { receivingVoice, setReceiveVoice } = await import('../../client/lib/audio/voice-consent.js');

let ok = 0, bad = 0;
const t = (n, cond, detail = '') => { cond ? ok++ : bad++; console.log(`${cond ? 'ok  ' : 'FAIL'} ${n}${cond || !detail ? '' : ` — ${detail}`}`); };
const show = () => JSON.stringify({ credAsks, waiting: waiting().map((h) => h.ms), pcs: pcs.length, said: said.slice(-2) });
/** The server's answer to a credential ask: the bridge connects with it. */
async function credential(urls) {
  const n = pcs.length;
  bus.emit('relay-cred', { iceServers: [{ urls }] });
  await until('the bridge uses the new credential to connect again', () => pcs.length === n + 1);
  return pcs.at(-1);
}
const servers = (pc) => pc.config.iceServers.map((s) => s.urls).join();

initVoiceSfu('p');
t('Setup: after it joins a world, the page asks for one credential.', credAsks === 1, show());
let pc = await credential('stun:first');
t('Setup: the connection uses the ICE servers from the credential.', servers(pc) === 'stun:first', servers(pc));
pc.ice('connected');
setReceiveVoice(true);
await sfuMic(true);
t('Setup: the microphone is published on the first connection.', pc.added?.[0]?.label === 'gated', JSON.stringify(pc.added?.map((x) => x.label)));

// ── ICE fails: one recovery, after 2 s, with a fresh credential ─────────────────────────────────────────────────────────
pc.ice('failed');
t('When ICE fails, a recovery waits 2 s, and no credential is asked for yet.', waiting().map((h) => h.ms).join() === '2000' && credAsks === 1, show());
bus.emit('sfu-media-dead', { reason: 'ice-failed' });
t('A second dead report does not start a second recovery.', waiting().length === 1, show());
const consents0 = consents.length;
fire(waiting()[0]);
t('The recovery asks for a fresh credential and sends the voice consent again.', credAsks === 2 && consents.length === consents0 + 1, show());
t('After recovery, the page tells the server again that it wants to receive voice.', receivingVoice() === true && consents.at(-1) === true, JSON.stringify(consents.slice(consents0)));
const old = pc;
pc = await credential('turn:second');
t('The fresh credential builds a new connection with its own ICE servers, and the dead connection is closed.', pc !== old && servers(pc) === 'turn:second' && old.closed, servers(pc));
const republished = await tryUntil('the new connection receives the microphone track', () => pc.added?.length > 0);
t('After recovery, the new connection receives the microphone track again.', !!republished && pc.added[0].label === 'gated' && pc.added[0].readyState === 'live', JSON.stringify(pc.added?.map((x) => x.label)));

// ── no live path between: 8 s, then 20 s, then it stops ─────────────────────────────────────────────────────────────────
pc.ice('failed');
t('After a second failure in a row, the recovery waits 8 s.', waiting().map((h) => h.ms).join() === '8000', show());
setReceiveVoice(false);
const consentsOff = consents.length;
fire(waiting()[0]);
t('With voice turned off, the recovery sends false as the consent.', receivingVoice() === false && consents.length === consentsOff + 1 && consents.at(-1) === false, JSON.stringify(consents.slice(consentsOff)));
setReceiveVoice(true);
pc = await credential('turn:third');
pc.ice('failed');
t('After a third failure in a row, the recovery waits 20 s.', waiting().map((h) => h.ms).join() === '20000', show());
await sfuMic(false);
const relayed0 = relayed.length;
fire(waiting()[0]); pc = await credential('turn:fourth');
await tryUntil('the bridge asks the server to negotiate', () => relayed.length > relayed0);
t('With the microphone off, the recovery still asks the server to negotiate the new connection, and publishes no track.', relayed.slice(relayed0).includes('sfu-want-negotiate') && !pc.added, JSON.stringify({ relayed: relayed.slice(relayed0), added: pc.added?.length ?? 0 }));
t('Each of the three recoveries asked for a fresh credential.', credAsks === 4, show());
pc.ice('failed');
t('A fourth failure schedules nothing and asks for nothing, and the console says that recovery gave up.', waiting().length === 0 && credAsks === 4 && /giving up after 3 recovery attempts/.test(said.at(-1)), show());

// ── a live path resets the count ────────────────────────────────────────────────────────────────────────────────────────
pc.ice('connected');
pc.ice('failed');
t('Once the media path has been live, the count starts over, and the next recovery waits 2 s.', waiting().map((h) => h.ms).join() === '2000' && /attempt 1\/3/.test(said.at(-1)), show());
const cancelled = waiting()[0];
pc.ice('connected');
t('When the path comes back live, the waiting recovery is cancelled.', cancelled.cleared && waiting().length === 0, show());

// ── a page that has left the world does not recover ────────────────────────────────────────────────────────────────────
net.joined = false;
pc.ice('failed');
t('If the page has not joined a world yet, an ICE failure does not start a recovery.', waiting().length === 0 && credAsks === 4, show());
net.joined = true;
pc.ice('connected');
pc.ice('failed');
net.joined = false;
fire(waiting()[0]);
t('If the page leaves before the recovery runs, the recovery asks for no credential.', credAsks === 4, show());
net.joined = true;

// ── ICE stalled in checking for 8 s is dead too ─────────────────────────────────────────────────────────────────────────
pc.ice('connected');
pc.ice('checking');
const stall = waiting().find((h) => h.ms === 8000);
t('While ICE is checking, voicesfu holds an 8 s stall timer.', !!stall && waiting().length === 1, show());
fire(stall);
t('If ICE is still checking after 8 s, the path counts as dead, and a recovery waits 2 s.', waiting().map((h) => h.ms).join() === '2000' && /ice-stalled/.test(said.at(-1)), show());
fire(waiting()[0]); pc = await credential('turn:after-stall');
t('That recovery then asks for a fresh credential.', credAsks === 5, show());
pc.ice('checking');
const stall2 = waiting().find((h) => h.ms === 8000);
pc.ice('connected');
t('If checking connects in time, the stall timer is cancelled.', !!stall2 && stall2.cleared && waiting().length === 0, show());

// ── a replaced connection's stall timer, and the other ends of the ICE watch ──────────────────────────────────────────
pc.ice('checking');
const stale = waiting().find((h) => h.ms === 8000);
pc = await credential('turn:replacement');
const said0 = said.length;
fire(stale);
t('After a reconnect, the stall timer of the replaced connection runs and reports nothing dead.', !!stale && waiting().length === 0 && said.length === said0, show());
pc.ice('failed');
fire(waiting()[0]); pc = await credential('turn:completed');
pc.ice('completed');
pc.ice('failed');
t('The completed state also counts as a live path, so the count starts over at 2 s.', waiting().map((h) => h.ms).join() === '2000', show());
fire(waiting()[0]); pc = await credential('turn:new'); pc.ice('connected');
pc.ice('checking');
const backToNew = waiting().find((h) => h.ms === 8000);
pc.iceConnectionState = 'new';
fire(backToNew);
t('A connection that is back in the new state after 8 s also counts as stalled.', waiting().map((h) => h.ms).join() === '2000' && /ice-stalled/.test(said.at(-1)), show());
pc.ice('connected');
pc.ice('checking');
const beforeFail = waiting().find((h) => h.ms === 8000);
pc.ice('failed');
t('A failure during checking cancels the stall timer, so there is one dead report and one recovery.', !!beforeFail && beforeFail.cleared && waiting().map((h) => h.ms).join() === '2000', show());
pc.ice('connected');

// ── RTCPeerConnection.connectionState === 'failed' while ICE sits at 'disconnected' ────────────────────────────────────
await sfuMic(true);
pc.ice('disconnected');
t('ICE disconnected alone does not start a recovery.', waiting().length === 0, show());
pc.conn('failed');
t('When connectionState fails while ICE is disconnected, recovery waits 2 s (conn-failed).',
  waiting().map((h) => h.ms).join() === '2000' && /conn-failed/.test(said.at(-1)), show());
const asksBeforeConn = credAsks;
fire(waiting()[0]);
// A second dead transition on the SAME dying pc while relay-cred is in flight must not burn another attempt.
pc.ice('failed');
t('A second dead transition on the same dying pc does not burn another recovery attempt.', waiting().length === 0, show());
pc = await credential('turn:after-conn-fail');
const republishedConn = await tryUntil('mic re-published after conn-failed recovery', () => pc.added?.length > 0);
t('Recovery after conn-failed asks for a fresh credential and re-publishes the mic.',
  credAsks === asksBeforeConn + 1 && !!republishedConn && pc.added[0].label === 'gated', show());
pc.conn('connected');

// ── live-socket rejoin (e.g. avatar swap): net.joined stays true, net.joinSeq advances ─────────────────────────────────
const asksSame = credAsks;
bus.emit('net', net);
t('Re-emitting net with the same joinSeq does not ask for a duplicate credential.', credAsks === asksSame, show());
pc.conn('failed');
const pendingRejoin = waiting()[0];
const consentsRejoin0 = consents.length;
const prevPc = pc;
bus.emit('rejoin-sent');
prevPc.conn('failed');
net.joinSeq = (net.joinSeq ?? 0) + 1;
bus.emit('net', net);
t('A live-socket rejoin (rejoin-sent + new joinSeq, net.joined still true) closes the old pc, cancels pending 2 s recovery, and immediately asks for a fresh credential + voice consent.',
  pendingRejoin?.ms === 2000 && !!pendingRejoin?.cleared && prevPc.closed && waiting().length === 0 && credAsks === asksSame + 1 && consents.length === consentsRejoin0 + 1, show());
pc = await credential('turn:after-avatar-swap');
prevPc.conn('failed');
const republishedSwap = await tryUntil('mic re-published on the post-swap connection', () => pc.added?.length > 0);
t('After live-socket rejoin, the bridge builds a fresh connection, keeps the old one silent, and re-publishes the mic.',
  pc !== prevPc && prevPc.closed && waiting().length === 0 && !!republishedSwap && pc.added[0].label === 'gated', show());

// ── the mic is on and voice has no connection: a chip says so, once a normal reconnect has had its time ────────────────
{
  const chip = () => !!document.getElementById('stchip-voice');
  const shows = (on) => tryUntil(`the chip is ${on ? 'there' : 'gone'}`, () => chip() === on, { ms: 3000, step: 20 });
  pc.connectionState = 'connecting';
  await pause("the chip has had two looks at the lost connection", 1200);
  const early = chip();
  await withFakeClock({ perf: (real) => real() + 6000 }, () => shows(true));
  const late = chip();
  pc.conn('connected'); await shows(false); const back = chip();
  t('With the mic on and voice unconnected, a chip says so after a few seconds, not at once, and goes when voice is back.',
    !early && late && !back, JSON.stringify({ early, late, back }));
}

// ── returning speaker on a reused SFU transceiver (drop -> rejoin without a second ontrack) ────────────────────────────
{
  const FakeMS = globalThis.MediaStream ?? class { constructor(tracks) { this.tracks = tracks; } getTracks() { return this.tracks; } };
  globalThis.MediaStream = FakeMS;
  pc.conn('connected');
  const track = { kind: 'audio', label: 'remote-hesperus', enabled: true, readyState: 'live' };
  pc.ontrack?.({ track, streams: [{ id: 'hesperus' }] });
  const sawFirst = sfuDiagClient().speakers.some((s) => s.id === 'hesperus' && s.hasStream);
  // Speaker's voice leg drops (e.g. --preflight ends, pipe restarts, or human reloads): playback + map entry are released.
  bus.emit('surface-transition', { actor: 'hesperus', surface: 'voice-relay', gen: null });
  const droppedClean = !sfuDiagClient().speakers.some((s) => s.id === 'hesperus');
  // Speaker returns with a new voice leg: server reuses the existing transceiver, so WebRTC never fires pc.ontrack again.
  bus.emit('surface-transition', { actor: 'hesperus', surface: 'voice-relay', gen: 2 });
  const restored = sfuDiagClient().speakers.some((s) => s.id === 'hesperus' && s.hasStream)
    && sfuSpeakerEntries().some(([id, s]) => id === 'hesperus' && !!s.audio?.srcObject);
  // Replacing pc (sfuConnect / sfuClose) clears old speakerTracks so a stale track from a closed pc is never re-attached.
  // muted for me: playing now, and again when they come back
  const { setHidden, useIdentities } = await import('../../client/lib/hidden.js');
  const voiceOf = () => sfuSpeakerEntries().find(([id]) => id === 'hesperus')?.[1].audio, silent = () => voiceOf()?.muted;
  const becomes = async (on) => !!(await tryUntil(`the voice is ${on ? 'silent' : 'heard'}`, () => silent() === on, { ms: 2000, step: 20 }));
  // I may be hushed, or 60 m away: nothing plays before their body is here to measure from
  await pause('the volume loops have had several looks at somebody without a body', 700);
  const early = [silent(), voiceOf().volume];
  remotes.set('hesperus', { avatar: { root: { position: { x: 0, y: 0, z: 0 } } } });
  t('Somebody whose body is still loading is silent, and heard once it is here.', early[0] === true && early[1] === 0 && await becomes(false), JSON.stringify(early));
  useIdentities((n) => (n === 'hesperus' ? 'u-hesperus' : null));
  const heard = silent() === false; setHidden('u-hesperus', 'mute', true, 'hesperus'); const nowSilent = silent();
  bus.emit('surface-transition', { actor: 'hesperus', surface: 'voice-relay', gen: null });
  bus.emit('surface-transition', { actor: 'hesperus', surface: 'voice-relay', gen: 3 });
  await pause('the volume loops have looked at the voice that came back', 700); const stillSilent = silent(); setHidden('u-hesperus', 'mute', false, 'hesperus');
  t('Someone muted for me goes silent at once and stays silent when their voice comes back; unmuted, they are heard.',
    heard && nowSilent && stillSilent && silent() === false, JSON.stringify({ heard, nowSilent, stillSilent, after: silent() }));
  // An iPhone, as WebKit's HTMLMediaElement::setVolume has it: a written volume reads back until a later task puts the old
  // one back. A 0 written while a voice is starting keeps it silent for good (bugs.webkit.org 335012).
  class IPhoneAudio {
    #volume = 1; #muted = false; playsAt = 1; paused = true; starting = false; srcObject = null; pausesOnUnmute = false;
    get volume() { return this.#volume; }
    set volume(v) { const old = this.#volume; if (v === old) return; this.#volume = v; if (this.starting && v === 0) this.playsAt = 0; this.back ??= realSetTimeout(() => { this.#volume = old; this.back = null; }); }
    get muted() { return this.#muted; }
    set muted(on) { if (this.#muted && !on && this.pausesOnUnmute) this.paused = true; this.#muted = on; }
    start() { if (!this.paused) return; this.paused = false; this.playsAt = this.#volume; this.starting = true; realSetTimeout(() => { this.starting = false; }, 600); }
    pause() { this.paused = true; }
    get heard() { return !this.paused && !this.#muted && this.playsAt > 0; }
  }
  const DesktopAudio = globalThis.Audio;
  globalThis.Audio = IPhoneAudio;
  const { lookAtVolume } = await import('../../client/lib/audio/element-volume.js').catch(() => ({}));
  const looking = lookAtVolume?.();
  const { setHush, setVolume } = await import('../../client/lib/audio/voice-consent.js');
  const body = { x: 0, y: 0, z: 0 };
  pc.ontrack({ track: { kind: 'audio', readyState: 'live' }, streams: [{ id: 'digi' }] });   // speaks before the page has looked
  const digi = sfuSpeakerEntries().find(([id]) => id === 'digi')[1].audio;
  const hears = async (on) => !!(await tryUntil(`digi is ${on ? 'heard' : 'silent'}`, () => digi.heard === on, { ms: 2000, step: 20 }));
  const stays = async () => { await pause('the volume loops have had several looks', 700); return !digi.heard; };
  const ios = {};
  await looking; await pause('their body loads while their voice starts', 200); remotes.set('digi', { avatar: { root: { position: body } } });
  ios.starts = await hears(true); await pause('a fade, where there is one, is over', 900);
  setHush(true); ios.hushAtOnce = !digi.heard; bus.emit('roster', {}); ios.hushStays = await stays();
  setHush(false); ios.unhushAtOnce = digi.heard;
  setVolume('voices', 0); ios.zero = !digi.heard && await stays(); setVolume('voices', 1); ios.up = digi.heard;
  body.x = 500; ios.far = await hears(false); body.x = 0; ios.near = await hears(true);
  remotes.set('digi', {}); setHush(true); ios.hushNoBody = !digi.heard; remotes.set('digi', { avatar: { root: { position: body } } }); setHush(false);
  digi.pausesOnUnmute = true;
  useIdentities((n) => (n === 'digi' ? 'u-digi' : null));
  setHidden('u-digi', 'mute', true, 'digi'); ios.muted = !digi.heard; setHidden('u-digi', 'mute', false, 'digi'); ios.unmuted = digi.heard;
  t('On an iPhone, Hush, the voices slider at 0, distance and a mute each silence a voice, and undoing each brings it back.',
    Object.values(ios).every(Boolean), JSON.stringify(ios));
  globalThis.Audio = DesktopAudio; await lookAtVolume?.();
  remotes.clear();
  bus.emit('surface-transition', { actor: 'hesperus', surface: 'voice-relay', gen: null });
  pc = await credential('turn:after-drop');
  pc.conn('connected');
  bus.emit('surface-transition', { actor: 'hesperus', surface: 'voice-relay', gen: 3 });
  const noStaleRestore = !sfuDiagClient().speakers.some((s) => s.id === 'hesperus');
  t('When a dropped speaker returns on a reused transceiver (no second ontrack), the page drops playback while gone, re-attaches the live track on return, and clears remembered tracks when pc is replaced.',
    sawFirst && droppedClean && restored && noStaleRestore, JSON.stringify({ sawFirst, droppedClean, restored, noStaleRestore, diag: sfuDiagClient().speakers }));
}

// ── the server came back with voice switched off: no asking, no chip, and the mic doesn't wait to go live by itself ──────
{
  await sfuMic(true); const asks = credAsks, wanted = sfuMicWanted();
  window.__voiceRelayAbsent = true; bus.emit('rejoin-sent'); net.joinSeq = (net.joinSeq ?? 0) + 1; bus.emit('net', net);
  await withFakeClock({ perf: (real) => real() + 6000 }, () => pause('the chip has had two looks', 1200));
  t('Where voice is off, the page asks for no connection, shows no "not connected" chip, and lets go of the mic.',
    wanted && credAsks === asks && !document.getElementById('stchip-voice') && !sfuMicWanted(), JSON.stringify({ wanted, asked: credAsks - asks, chip: !!document.getElementById('stchip-voice'), mic: sfuMicWanted() }));
  delete window.__voiceRelayAbsent;
}

console.log(`\n${ok} ok, ${bad} failed`);
process.exit(bad ? 1 : 0);
