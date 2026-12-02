// voicesfu + voicesfubridge, executed: when the voice media path dies the bridge asks for a fresh credential and
// reconnects, at most three times (2 s, 8 s, 20 s apart), and a live media path resets the count. voicesfu.js reports the
// path's state from ICE (failed, or stalled in checking for 8 s, is dead; connected is live); voicesfubridge.js acts on it.
//
// Stubbed: the browser boundary (RTCPeerConnection, a WebAudio context), net.js (the credential ask, voice consent, the
// relay's send), and the chat, audio-unlock, remotes and controller modules as no-ops. voicesfu.js, voicesfubridge.js,
// micstate.js, micgate.js, voiceconsent.js and voicesource.js are the shipped modules. The timers of 2 s and longer that
// voicesfu.js and voicesfubridge.js set (the recovery waits, the 8 s stall) are held by the test and fired by hand, so a row
// reads the schedule without waiting it out.
//
// Run: bun test/client/voicesfu-recovery-test.mjs
import { fileURLToPath } from "node:url";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { mock } from "bun:test";
import { until } from "../gate/wait.ts";
GlobalRegistrator.register({ url: "http://localhost/?world=t&name=p" });
const M = (p) => fileURLToPath(new URL(`../../client/lib/${p}`, import.meta.url));

const net = { joined: true, myRights: null };
let credAsks = 0;
const consents = [];
mock.module(M('net.js'), () => ({
  net, sendRelayCredRequest: () => { credAsks++; }, sendVoiceConsent: (on) => { consents.push(on); }, sendJoined: () => {},
  sendTyping: () => {}, requestHistory: () => {},
}));
mock.module(M('ui/chat.js'), () => ({ logChat: () => {} }));
mock.module(M('audio/audiounlock.js'), () => ({ playWhenAllowed: () => {} }));
mock.module(M('player/remotes.js'), () => ({ remotes: new Map() }));
mock.module(M('player/controller.js'), () => ({ myState: { pos: { x: 0, y: 0, z: 0 } } }));
const node = () => ({ connect() {}, disconnect() {} });
mock.module(M('audio/audioctx.js'), () => ({
  audioContext: () => ({
    currentTime: 0, sampleRate: 48000, state: 'running', destination: node(),
    createAnalyser: () => ({ ...node(), fftSize: 0, getFloatTimeDomainData() {} }),
    createMediaStreamSource: () => node(),
  }),
}));
const pcs = [];
globalThis.RTCPeerConnection = class {
  constructor(config) { this.config = config; this.connectionState = 'new'; this.iceConnectionState = 'new'; this.closed = false; pcs.push(this); }
  ice(state) { this.iceConnectionState = state; this.oniceconnectionstatechange?.(); }
  getTransceivers() { return []; }
  addTrack() {}
  close() { this.closed = true; }
};

const realSetTimeout = globalThis.setTimeout, realClearTimeout = globalThis.clearTimeout;
const held = [];
globalThis.setTimeout = (fn, ms = 0, ...args) => {
  if (ms < 2000 || !/voicesfu(bridge)?\.js/.test(new Error().stack ?? '')) return realSetTimeout(fn, ms, ...args);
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
const { initVoiceSfu } = await import('../../client/lib/audio/voicesfubridge.js');

let ok = 0, bad = 0;
const t = (n, cond, detail = '') => { cond ? ok++ : bad++; console.log(`${cond ? 'ok  ' : 'FAIL'} ${n}${cond || !detail ? '' : ` — ${detail}`}`); };
const show = () => JSON.stringify({ credAsks, waiting: waiting().map((h) => h.ms), pcs: pcs.length, said: said.slice(-2) });
/** The server's answer to a credential ask: the bridge connects with it. */
async function credential(urls) {
  const n = pcs.length;
  bus.emit('relay-cred', { iceServers: [{ urls }] });
  await until('the bridge connects with the new credential', () => pcs.length === n + 1);
  return pcs.at(-1);
}
const servers = (pc) => pc.config.iceServers.map((s) => s.urls).join();

initVoiceSfu('p');
t('setup: a joined page asks for one credential', credAsks === 1, show());
let pc = await credential('stun:first');
t('setup: the credential\'s ICE servers are the connection\'s', servers(pc) === 'stun:first', servers(pc));
pc.ice('connected');

// ── ICE fails: one recovery, after 2 s, with a fresh credential ─────────────────────────────────────────────────────────
pc.ice('failed');
t('ICE failed: a recovery waits 2 s, and nothing is asked yet', waiting().map((h) => h.ms).join() === '2000' && credAsks === 1, show());
bus.emit('sfu-media-dead', { reason: 'ice-failed' });
t('a second dead report while one recovery waits adds none', waiting().length === 1, show());
const consents0 = consents.length;
fire(waiting()[0]);
t('the recovery asks for a fresh credential and re-sends voice consent', credAsks === 2 && consents.length === consents0 + 1, show());
const old = pc;
pc = await credential('turn:second');
t('the fresh credential is a new connection with its ICE servers; the dead one is closed', pc !== old && servers(pc) === 'turn:second' && old.closed, servers(pc));

// ── no live path between: 8 s, then 20 s, then it stops ─────────────────────────────────────────────────────────────────
pc.ice('failed');
t('a second failure in a row waits 8 s', waiting().map((h) => h.ms).join() === '8000', show());
fire(waiting()[0]); pc = await credential('turn:third');
pc.ice('failed');
t('a third waits 20 s', waiting().map((h) => h.ms).join() === '20000', show());
fire(waiting()[0]); pc = await credential('turn:fourth');
t('three recoveries asked three fresh credentials', credAsks === 4, show());
pc.ice('failed');
t('a fourth failure schedules nothing and asks nothing: it gives up and says so', waiting().length === 0 && credAsks === 4 && /giving up after 3 recovery attempts/.test(said.at(-1)), show());

// ── a live path resets the count ────────────────────────────────────────────────────────────────────────────────────────
pc.ice('connected');
pc.ice('failed');
t('after a live media path, a failure is a first recovery again (2 s)', waiting().map((h) => h.ms).join() === '2000' && /attempt 1\/3/.test(said.at(-1)), show());
const cancelled = waiting()[0];
pc.ice('connected');
t('the path coming back live cancels the waiting recovery', cancelled.cleared && waiting().length === 0, show());

// ── a page that has left the world does not recover ────────────────────────────────────────────────────────────────────
net.joined = false;
pc.ice('failed');
t('not joined: a failure schedules nothing', waiting().length === 0 && credAsks === 4, show());
net.joined = true;
pc.ice('connected');
pc.ice('failed');
net.joined = false;
fire(waiting()[0]);
t('left the world while a recovery waited: it asks nothing when it runs', credAsks === 4, show());
net.joined = true;

// ── ICE stalled in checking for 8 s is dead too ─────────────────────────────────────────────────────────────────────────
pc.ice('connected');
pc.ice('checking');
const stall = waiting().find((h) => h.ms === 8000);
t('checking: voicesfu holds an 8 s stall timer', !!stall && waiting().length === 1, show());
fire(stall);
t('still checking after 8 s: the path is dead and a recovery waits 2 s', waiting().map((h) => h.ms).join() === '2000' && /ice-stalled/.test(said.at(-1)), show());
fire(waiting()[0]); pc = await credential('turn:after-stall');
t('…and it asks for a fresh credential', credAsks === 5, show());
pc.ice('checking');
const stall2 = waiting().find((h) => h.ms === 8000);
pc.ice('connected');
t('checking that connects in time cancels the stall timer', !!stall2 && stall2.cleared && waiting().length === 0, show());

// ── a replaced connection's stall timer, and the other ends of the ICE watch ──────────────────────────────────────────
pc.ice('checking');
const stale = waiting().find((h) => h.ms === 8000);
pc = await credential('turn:replacement');
const said0 = said.length;
fire(stale);
t('a replaced connection\'s stall timer, run after the reconnect, reports nothing dead', !!stale && waiting().length === 0 && said.length === said0, show());
pc.ice('failed');
fire(waiting()[0]); pc = await credential('turn:completed');
pc.ice('completed');
pc.ice('failed');
t('ICE completed is a live path too: the next failure is a first recovery (2 s)', waiting().map((h) => h.ms).join() === '2000', show());
fire(waiting()[0]); pc = await credential('turn:new'); pc.ice('connected');
pc.ice('checking');
const backToNew = waiting().find((h) => h.ms === 8000);
pc.iceConnectionState = 'new';
fire(backToNew);
t('a connection back in new when the 8 s are up is stalled too', waiting().map((h) => h.ms).join() === '2000' && /ice-stalled/.test(said.at(-1)), show());
pc.ice('connected');
pc.ice('checking');
const beforeFail = waiting().find((h) => h.ms === 8000);
pc.ice('failed');
t('ICE failed while checking cancels the stall timer: one dead report, one recovery', !!beforeFail && beforeFail.cleared && waiting().map((h) => h.ms).join() === '2000', show());
pc.ice('connected');

console.log(`\n${ok} ok, ${bad} failed`);
process.exit(bad ? 1 : 0);
