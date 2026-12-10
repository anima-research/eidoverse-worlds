// The sensitivity meter tells the truth about the gate (audiopanel.js micFloorRow): gold is the gate's decision
// (gateThreshold, dB-mapped, voiceconsent.js, plus its hang), the bar is the level the gate reads, and it still moves while
// muted. The stub microphone feeds the real gate.
//
// Run: BUN_RUNTIME_TRANSPILER_CACHE_PATH=0 bun test/client/mic-meter-gate-test.mjs
import { fileURLToPath } from "node:url";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { mock } from "bun:test";
import { pause, until, tryUntil } from "../gate/wait.ts";
GlobalRegistrator.register({ url: "http://localhost/?world=t&name=p" });

const at = (p) => fileURLToPath(new URL(p, import.meta.url));
mock.module(at('../../client/lib/ui/ui.js'), () => ({
  flashHint: () => {},
  makeSection: (title, build, opts = {}) => { const el = document.createElement('div'); el.id = `sec-${opts.id}`; document.body.appendChild(el); build(el); return el; },
}));
// ttsrow.js is the real module: its tick is a row of the audio panel built by its own build(), and the teardown loop below clicks it
let level = 0;   // the RMS the stub microphone hears
mock.module(at('../../client/lib/audio/audioctx.js'), () => ({
  audioContext: () => ({
    currentTime: 0, sampleRate: 48000, state: 'running',
    createAnalyser: () => ({ fftSize: 0, getFloatTimeDomainData(buf) { buf.fill(level); }, connect() {}, disconnect() {} }),
    createMediaStreamSource: () => ({ connect() {}, disconnect() {} }),
    createGain: () => ({ gain: { value: 0, setTargetAtTime(v) { this.value = v; } }, connect() {}, disconnect() {} }),
    createMediaStreamDestination: () => { const tr = { kind: 'audio', enabled: true, stop() {} }; return { stream: { getTracks: () => [tr], getAudioTracks: () => [tr] } }; },
    createDelay: () => ({ delayTime: { value: 0, setTargetAtTime() {} }, connect() {}, disconnect() {} }),
  }),
}));
mock.module(at('../../client/lib/net.js'), () => ({ say: () => {}, sendTyping: () => {}, sendRequest: async () => ({ ok: true }), net: {} }));

localStorage.clear();
const vc = await import('../../client/lib/audio/voiceconsent.js');
const { initAudioPanel } = await import('../../client/lib/audio/audiopanel.js');
const ms = await import('../../client/lib/audio/micstate.js');
// the transport carries whatever lane it is given: this suite is the gate's side (mic-room-hears-test.mjs runs the real one)
ms.setLaneCarrier?.(() => true);
const track = { kind: 'audio', enabled: true, stop() {} };
ms.gateFor({ getTracks: () => [track], getAudioTracks: () => [track] });
window.relayDiag = () => ({ micPublished: true });
initAudioPanel();

let ok = 0, bad = 0;
const t = (n, cond, d = '') => { cond ? ok++ : bad++; console.log(`${cond ? 'ok  ' : 'FAIL'} ${n}${cond ? '' : `  — ${d}`}`); };
const lvl = document.querySelector('#sec-audio [data-lvl]');
const thr = document.querySelector('#sec-audio [data-thr]');
t('setup: the meter is mounted', !!lvl && !!thr);
level = 0.0005; await pause('the gate settles on a quiet room', 600);
const pct = (s) => parseFloat(/([\d.]+)%/.exec(s)?.[1] ?? 'NaN');
const GOLD = /255, 214, 107|#ffd66b/i;
const DARK = /107, 95, 66|#6b5f42/i;
const WARM = /154, 138, 94|#9a8a5e/i;

const g = vc.gateThreshold();
t('setup: the default gate opens well under micFloor (the case the bot named)', g < vc.micFloor() * 0.7, `${g} vs ${vc.micFloor()}`);
level = (g + vc.micFloor()) / 2;   // opens the gate, under the old linear marker
await tryUntil('the bar goes live when the gate opens', () => GOLD.test(lvl.style.background));
t('a level that opens the gate reads live (gold)', GOLD.test(lvl.style.background), lvl.style.background);
t('...and its bar reaches past the marker', pct(lvl.style.width) > pct(thr.style.left), `${lvl.style.width} vs ${thr.style.left}`);
// hold the clock inside the gate's 700ms hang, so a loaded host can't run the row past it
const realNow = Date.now, held = Date.now(); Date.now = () => held;
const realPerf = performance.now.bind(performance), heldPerf = performance.now(); performance.now = () => heldPerf;
level = g * 0.5;   // under the gate
await pause('under the gate, the clock held inside its hang: many frames', 300);
t("through the gate's hang the bar stays live (gold), as the gate does", GOLD.test(lvl.style.background) && ms.micGateInfo().speaking === true, lvl.style.background);
Date.now = realNow; performance.now = realPerf;
await until('the hang ends once the clock runs again', () => !ms.micGateInfo().speaking);
await tryUntil('the bar repaints off gold', () => !GOLD.test(lvl.style.background));
t('a level under the gate is not live: warm (live, but the room is not getting it)', WARM.test(lvl.style.background), lvl.style.background);
t('...and its bar stops short of the marker', pct(lvl.style.width) < pct(thr.style.left), `${lvl.style.width} vs ${thr.style.left}`);


// muted: dark, and the bar still moves, so the sensitivity can be tuned without transmitting
ms.toggleMute(true);
level = vc.micFloor();   // loud enough to open the gate
await tryUntil('the muted bar follows the device', () => pct(lvl.style.width) > pct(thr.style.left));
t('muted: the bar still moves (past the marker for a loud level)', pct(lvl.style.width) > pct(thr.style.left), `${lvl.style.width} vs ${thr.style.left}`);
t('...and reads dark, not live', DARK.test(lvl.style.background) && ms.micGateInfo().speaking === false, lvl.style.background);
ms.toggleMute(false);
await tryUntil('unmuted, a loud level reads live again', () => GOLD.test(lvl.style.background));
t('unmuted: live again', GOLD.test(lvl.style.background), lvl.style.background);

// a synth voice has no gate: the bar goes gold when it plays, as the HUD glyph does (mictoggle-glyph-test.mjs)
level = 0.0005;
await tryUntil('the device goes quiet and the bar leaves gold, so the synth row starts from warm', () => WARM.test(lvl.style.background));
t('setup: the bar is warm before the synth voice', WARM.test(lvl.style.background), lvl.style.background);
// mic off with no synth provider (voicesfu.js sfuMic(false)): the device stays held, but the mic is off, so the bar is empty
// (as on main), unlike mute, where it keeps moving for tuning
const { bus } = await import('../../client/lib/base.js');
level = vc.micFloor();
ms.setMicLive(false); window.relayDiag = () => ({ micPublished: false }); bus.emit('audio:mic', false);   // as sfuMic(false) and the bridge do
await pause('mic off, a loud room: many frames', 300);
t('mic off: the bar is empty, though the held device hears a loud room', pct(lvl.style.width) === 0, lvl.style.width);
t('...and dark', DARK.test(lvl.style.background) && ms.micGateInfo().speaking === false, lvl.style.background);
const synthTrack = { kind: 'audio', enabled: true, stop() {} };   // a fresh source: gateFor stops the device
const synth = { synthetic: true, getTracks: () => [synthTrack], getAudioTracks: () => [synthTrack] };
ms.gateFor(synth);
level = 0.3;
await tryUntil('a playing synth voice reads live', () => GOLD.test(lvl.style.background));
t('synth voice playing: the bar is gold, agreeing with the glyph', GOLD.test(lvl.style.background) && ms.micGateInfo().speaking === true, lvl.style.background);

{ const row = lvl.closest('.sp-row');
  const dimmed = () => row.style.opacity === '0.45' && row.style.pointerEvents === 'none';
  t('Setup: the sensitivity row is live while voice activation is on.', !!row && row.style.opacity === '' && row.style.pointerEvents === '', `${row?.style.opacity} ${row?.style.pointerEvents}`);
  vc.setPttMode(true);
  t('With push-to-talk on, the sensitivity row is dimmed and ignores input.', dimmed(), `${row.style.opacity} ${row.style.pointerEvents}`);
  vc.setPttMode(false);
  t('With push-to-talk off again, the sensitivity row is live again.', row.style.opacity === '' && row.style.pointerEvents === '', `${row.style.opacity} ${row.style.pointerEvents}`); }

// A click UPDATES the panel, never rebuilds it (R 08-16: "elements in the panel jumping around on the tick after a click";
// ported from panel-teardown-probe, 12-06). Node identity is the only thing that tells an update from a rebuild: every
// row is tagged, each checkbox is clicked (and clicked back), and the tags must survive. The meter's own loop (beat) ends
// itself on !row.isConnected, so a rebuild also restarts the meter: its node must survive, and its loop still ask for frames.
// Mutations (must go red): in initAudioPanel, bus.on('audio:mic', () => paint()) instead of syncRows; ttsSection(ttsHost, () => paint()) (the TTS tick).
{ const body = document.querySelector('#sec-audio');
  const rows = () => [...body.querySelectorAll('.row')];
  const turns = async (n = 20) => { for (let i = 0; i < n; i++) await new Promise((r) => setImmediate(r)); };   // the handlers' microtasks and bus repaints
  const labelOf = (r) => r.querySelector('.nm')?.textContent?.trim();
  const labels = rows().filter((r) => r.querySelector('input[type=checkbox]') && r.style.display !== 'none').map(labelOf).filter(Boolean);
  t('Setup: the audio panel has its checkbox rows (microphone, push-to-talk, hear voices, the TTS tick, monitor, speech-to-text, connect).',
    ['microphone', 'push-to-talk', 'hear voices', 'text-to-speech model', 'speech-to-text'].every((l) => labels.includes(l)) && labels.length >= 7, labels.join(' | '));
  const meter = body.querySelector('[data-lvl]'); meter.__probeTag = 'meter';
  const torn = [];
  for (const label of labels) {
    rows().forEach((el, n) => { el.__probeTag = `row${n}`; });
    const n0 = rows().length;
    const box = () => rows().find((r) => labelOf(r) === label)?.querySelector('input[type=checkbox]');
    box()?.click(); await turns();
    const survived = rows().filter((el) => typeof el.__probeTag === 'string').length;
    if (survived !== n0) torn.push(`${label}: ${survived}/${n0}`);
    box()?.click(); await turns();   // put it back
  }
  t('A click on every checkbox leaves every row standing (an update, not a rebuild).', torn.length === 0, torn.join(', '));
  t('...and the meter node is the same node.', body.querySelector('[data-lvl]')?.__probeTag === 'meter');
  const raf0 = window.requestAnimationFrame; let beats = 0;
  window.requestAnimationFrame = (f) => { if (f?.name === 'beat') beats++; return raf0.call(window, f); };
  await tryUntil("the meter's loop asks for a frame", () => beats > 0, { ms: 2000 });
  window.requestAnimationFrame = raf0;
  t("...and the meter's loop is still running.", beats > 0, `beats ${beats}`); }

console.log(`\n${ok} ok, ${bad} failed`);
process.exit(bad ? 1 : 0);
