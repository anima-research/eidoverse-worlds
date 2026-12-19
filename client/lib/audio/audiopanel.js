import { makeSection } from '../ui/ui.js';
import { checkRow as kitCheckRow, sliderRow as kitSliderRow } from '../edit/rows.js';
import { createResetGroup } from '../ui/settingsreset.js';
import { AUDIO_DEFAULTS, audioPrefs, setVolume, volumeFor, receivingVoice, setReceiveVoice,
  sttConsented, setSttConsent, isHushed, setHush,
  micFloor, setMicFloor, pttMode, setPttMode,
  earmuffsRadius, setEarmuffsRadius } from './voiceconsent.js';
import { gateUnavailable, ungatedConsent, allowUngated, gateLookahead } from './micgate.js';
import { selfMonitor, selfMonitoring } from './micstate.js';
import { why } from '../debuglog.js';
const micLive = () => {
  try { return window.relayDiag?.().micPublished ?? micOn(); } catch { return micOn(); }
};
import { bus, warnRarely } from '../base.js';
import { ttsSection } from './ttsrow.js';
import { micOn, toggleMic, roomHears, micDeviceLevel, muteReason } from './micstate.js';

function ensureCss() { }

const ROWS = [
  ['voices', 'voice volume', 'other people speaking, and agent speech'],
  ['world', 'world volume', 'ambience and place-sound — the 🎧 toggle never touches this'],
  ['tts', 'self-TTS volume', 'how loud you hear your own synthesized voice'],
];

function slider(cat, label, hint, value) {
  const res = kitSliderRow(label, {
    min: 0, max: 1, step: 0.05, value, hint,
    fmt: (v) => `${Math.round(v * 100)}%`,
    onInput: (v) => setVolume(cat, v),
  });
  res.input.dataset.cat = cat;
  res.out.dataset.out = cat;
  return res;
}

function checkRow(label, hint, checked, onChange) {
  return kitCheckRow(label, () => checked, (on, cb) => onChange(on, cb), { hint });
}

const LVL_LIVE = '#ffd66b';
const LVL_WARM = '#9a8a5e';
const LVL_DARK = '#6b5f42';

// gold is what the code knows: your voice is going out to the server; who listens is not counted (mic-room-hears §1)
const BAR_NOTE = 'The bar turns gold while your voice is going out to the room.';
// the hints sit in title="…" attributes built as HTML: no straight double quotes in them
const floorHint = () => !gateUnavailable()
  ? 'Voice activation threshold: sound above the white marker opens your mic and keeps it open briefly after you ' +
    'stop speaking. Quieter sound is not sent as voice, though speech-to-text still hears it when it is on. Raise ' +
    'the marker if typing opens your mic. ' + BAR_NOTE
  : ungatedConsent()
    ? 'Voice gate unavailable on this device. Ungated transmission is on, so the white marker is not used. Your raw ' +
      'mic audio, room noise included, is sent whenever the mic is on. With push-to-talk, it is sent only while you ' +
      'hold the key. ' + (micLive() ? '' : 'Your mic is off: turn it back on to transmit. ') + BAR_NOTE
    : 'Voice gate unavailable on this device, so the white marker is not used. Your mic will not transmit until you ' +
      'tick ‘transmit UNGATED’ below' + (micLive() ? '.' : ' and turn your mic back on.');
const PTT_KEY = 'Transmit only while holding V (or X on the left VR controller). This turns off voice activation, so ' +
  'the sensitivity marker below is not used. ';
// the tail is micgate.js LOOKAHEAD (50 ms) and a 5 ms cut; with no graph yet (null) the device's lookahead isn't known
const pttHint = () => PTT_KEY + (gateUnavailable() || gateLookahead() === false
  ? 'When you let go, your mic and the gold bar turn off at once.'
  : gateLookahead() === null ? 'When you let go, your mic and the gold bar turn off. If this device supports it, ' +
    'they first wait a short ~50 ms tail, so your last word is not cut short.'
  : 'When you let go, your mic and the gold bar turn off after a short ~50 ms tail, so your last word is not cut ' +
    'short.') + ' It does not control a synthesized voice.';
const setHint = (row, hint) => {
  if (row.hasAttribute('title') && row.title !== hint) row.title = hint;
  for (const el of row.querySelectorAll('[title]')) if (el.title !== hint && !el.classList.contains('row-revert')) el.title = hint;
};

function micFloorRow(onLook = () => {}, onChange = () => {}, onUserDrag = () => {}) {
  const row = document.createElement('div');
  row.className = 'row wide';
  const hint = floorHint();
  const FS = 0.2;
  row.innerHTML =
    `<span class="nm" title="${hint}">mic sensitivity</span>` +
    `<span class="ctl">` +
    `<span class="mic-meter" data-meter title="${hint}">` +
      `<span class="mic-meter-track"><span class="mic-meter-lvl" data-lvl style="background:${LVL_DARK}"></span></span>` +
      `<span class="mic-meter-thumb" data-thr></span>` +
    `</span>` +
    `<span class="v" data-out>${Math.round(micFloor() * 500)}%</span>` +
    `</span>`;
  const meter = row.querySelector('[data-meter]');
  const out = row.querySelector('[data-out]');
  const lvl = row.querySelector('[data-lvl]');
  const thr = row.querySelector('[data-thr]');
  let hot = roomHears(), lookAt = 0, bgNow = null;
  const micIsLive = micLive;
  const paintThr = () => {
    thr.style.left = `${Math.min(100, Math.max(0, (micFloor() / FS) * 100))}%`;
    out.textContent = `${Math.round(micFloor() * 500)}%`;
  };
  const paintLive = () => {
    const bg = hot ? LVL_LIVE : (!micIsLive() || muteReason()) ? LVL_DARK : LVL_WARM;
    if (bg !== bgNow) { bgNow = bg; lvl.style.background = bg; }
    setHint(row, floorHint()); onLook();   // the lane can change under the words with no event (a gate that fails to build)
  };
  paintLive();
  const look = () => { const next = roomHears(); if (next !== hot) { hot = next; paintLive(); } };
  row._unsubs = [bus.on('audio:mic', paintLive), bus.on('audio:mute', paintLive),
    bus.on('audio:micfloor', () => { paintThr(); paintLive(); onChange(); }),
    bus.on('mic:indicator', look)];
  bus.emit('mic:hears', hot);
  paintThr();
  row._paintThr = paintThr;
  const setFromX = (ev) => {
    const r = meter.getBoundingClientRect();
    setMicFloor(((ev.clientX - r.left) / r.width) * FS);
    paintThr();
    onUserDrag();
    onChange();
  };
  meter.onpointerdown = (ev) => { meter.setPointerCapture(ev.pointerId); setFromX(ev); };
  meter.onpointermove = (ev) => { if (meter.hasPointerCapture?.(ev.pointerId)) setFromX(ev); };
  const beat = () => {
    if (!row.isConnected) { for (const off of row._unsubs.splice(0)) off(); return; }
    if (row.checkVisibility && !row.checkVisibility()) { setTimeout(() => requestAnimationFrame(beat), 250); return; }
    requestAnimationFrame(beat);
    try { sample(); } catch (e) {
      warnRarely('mic-meter', '[audio panel] the mic meter threw; it reads not gold', e);
      if (hot) { hot = false; paintLive(); }
    }
  };
  const sample = () => {
    let level = 0;
    try { level = micDeviceLevel(); } catch (e) { warnRarely('mic-meter-level', '[audio panel] the mic level could not be read; the bar is empty', e); }
    lvl.style.width = `${Math.min(100, Math.max(0, (20 * Math.log10(Math.max(level, 1e-6)) + 60) / 60 * 100))}%`;
    const next = roomHears();
    const now = performance.now();
    // a change seen here first is told (mictoggle.js repaints the glyph, and through it the menus and the VR indicator)
    if (next !== hot) { hot = next; paintLive(); bus.emit('mic:hears', next); }
    else if (now - lookAt >= 125) { lookAt = now; paintLive(); }
  };
  requestAnimationFrame(beat);
  return row;
}

let _body = null;
const _sync = { mic: null, hear: null, connect: null, reset: null };

function syncRows() {
  if (!_body) return;
  const p = audioPrefs();
  void p;
  if (_sync.mic) _sync.mic.checked = micLive();
  if (_sync.hear) _sync.hear.checked = receivingVoice() && !isHushed();
  if (_sync.connect) _sync.connect.checked = receivingVoice();
  _sync.reset?.sync();
}

function paint(body) {
  if (body && _body === body && _body.firstChild) { syncRows(); return; }
  _body = body ?? _body;
  if (!_body) return;
  const body_ = _body;
  body_.innerHTML = '';
  const reset = createResetGroup('Audio');
  _sync.reset = reset;
  const p = audioPrefs();
  const micRow = checkRow('microphone',
    'transmit your voice — the mic glyph beside the HUD is this same switch',
    micLive(), async () => {
      const on = await toggleMic();
      bus.emit('audio:mic', on);
    });
  _sync.mic = micRow.querySelector('input');
  body_.append(micRow);
  const pttRow = checkRow('push-to-talk', pttHint(), pttMode(), (on) => setPttMode(on));
  const pttCb = pttRow.querySelector('input');
  reset.bind(pttRow, { get: () => pttMode(), def: AUDIO_DEFAULTS.pttMode, set: (v) => setPttMode(!!v), repaint: () => { pttCb.checked = pttMode(); } });
  body_.append(pttRow);
  const floorRow = micFloorRow(() => setHint(pttRow, pttHint()), () => reset.sync(), () => reset.dropUndo());
  reset.bind(floorRow, {
    get: () => micFloor(),
    def: AUDIO_DEFAULTS.micFloor,
    eq: (a, b) => Math.abs(a - b) < 1e-3,
    disabled: () => pttMode(),
    set: (v) => setMicFloor(v),
    repaint: () => floorRow._paintThr?.(),
  });
  body_.append(floorRow);
  const dimFloor = () => {
    const off = pttMode();
    floorRow.style.opacity = off ? '0.45' : '';
    floorRow.style.pointerEvents = off ? 'none' : '';
  };
  dimFloor();
  floorRow._unsubs.push(bus.on('audio:ptt', () => { dimFloor(); pttCb.checked = pttMode(); reset.sync(); }));

  const hearRow = checkRow('hear voices',
    'peers and agent speech — the 🎧 glyph is this same switch',
    receivingVoice() && !isHushed(), (on) => {
      if (on) { if (!receivingVoice()) setReceiveVoice(true); setHush(false); }
      else setHush(true);
    });
  _sync.hear = hearRow.querySelector('input');
  body_.append(hearRow);
  {
    const DEFAULT_EAR_M = 3;
    let lastEar = earmuffsRadius() ?? DEFAULT_EAR_M;
    const { row: earRangeRow, input: earInput, out: earOut } = kitSliderRow('earmuffs range', {
      min: 0.5, max: 20, step: 0.5, value: lastEar, vW: '40px',
      hint: 'narrows your own hearing (voice and text) to this radius — never widens past what the world or room allows',
      fmt: (v) => `${Number(v).toFixed(1)} m`,
      onInput: (v) => { const next = setEarmuffsRadius(v); if (next != null) lastEar = next; return next ?? v; },
    });
    let earCb = null;
    const syncEar = () => {
      const r = earmuffsRadius();
      if (earCb) earCb.checked = r != null;
      earRangeRow.style.display = r == null ? 'none' : '';
      if (r != null) { lastEar = r; earInput.value = String(r); earOut.textContent = `${r.toFixed(1)} m`; }
      reset.sync();
    };
    const earToggle = checkRow('earmuffs (narrow hearing)',
      'narrows your own hearing radius for both voice and text (VRChat-style) — never widens past what the world or audio volume allows',
      earmuffsRadius() != null, (on) => {
        setEarmuffsRadius(on ? lastEar : null);
        syncEar();
      });
    earCb = earToggle.querySelector('input');
    reset.bind(earToggle, {
      get: () => earmuffsRadius(),
      def: AUDIO_DEFAULTS.earmuffs,
      eq: (a, b) => (a == null) === (b == null),
      set: (v) => { setEarmuffsRadius(v); syncEar(); },
      repaint: syncEar,
    });
    reset.bind(earRangeRow, {
      get: () => earmuffsRadius() ?? DEFAULT_EAR_M,
      def: DEFAULT_EAR_M,
      eq: (a, b) => earmuffsRadius() == null || Math.abs(a - b) < 1e-3,
      set: (v) => { if (earmuffsRadius() != null) setEarmuffsRadius(v); syncEar(); },
      repaint: syncEar,
    });
    syncEar();
    floorRow._unsubs.push(bus.on('audio:earmuffs', syncEar));
    body_.append(earToggle, earRangeRow);
  }
  const ttsHost = document.createElement('div');
  const volDials = new Map();
  for (const [cat, label, hint] of ROWS) {
    if (cat === 'tts') body_.append(ttsHost);
    const defVol = cat === 'world' ? AUDIO_DEFAULTS.volWorld : cat === 'tts' ? AUDIO_DEFAULTS.volTts : AUDIO_DEFAULTS.volVoices;
    const s = slider(cat, label, hint, cat === 'world' ? p.volWorld : cat === 'tts' ? p.volTts : p.volVoices);
    const repaintVol = () => { const v = volumeFor(cat); s.input.value = String(v); s.out.textContent = `${Math.round(v * 100)}%`; };
    volDials.set(cat, repaintVol);
    reset.bind(s.row, {
      get: () => volumeFor(cat),
      def: defVol,
      eq: (a, b) => Math.abs(a - b) < 1e-3,
      set: (v) => setVolume(cat, v),
      repaint: repaintVol,
    });
    body_.append(s.row);
  }
  {
    const row = checkRow('hear my own mic (monitor)',
      'plays your gated mic back to you — what the room hears of your mic, so silence here means your mic sends silence (a synthetic voice, sent with the mic off, bypasses this). USE HEADPHONES: on speakers this feeds back.',
      selfMonitoring(), (on, input) => {
        const took = selfMonitor(on);
        if (on && took === false && input) {
          input.checked = false;
          why('panel', 'monitor refused: no gate graph yet — turn the mic on first');
        }
      });
    body_.append(row);
  }

  {
    const row = checkRow('transmit UNGATED (voice gate unavailable)',
      'the noise gate could not be built on this device — checking this transmits your raw microphone, room noise and all',
      ungatedConsent(), (on) => { allowUngated(on); setHint(floorRow, floorHint()); });
    row.style.display = gateUnavailable() ? '' : 'none';
    row.style.color = '#fa5';
    bus.on('voice-gate-unavailable', () => { row.style.display = ''; });
    body_.append(row);
  }
  const sttRow = checkRow('speech-to-text',
    'sends your mic audio to your browser vendor’s cloud to transcribe',
    sttConsented(), (on) => setSttConsent(on));
  const sttCb = sttRow.querySelector('input');
  // def: false writes an explicit no (sttAnswered: true) rather than re-prompting with the consent modal
  reset.bind(sttRow, { get: () => sttConsented(), def: false, set: (v) => setSttConsent(!!v), repaint: () => { sttCb.checked = sttConsented(); } });
  floorRow._unsubs.push(bus.on('audio:stt-consent', () => { sttCb.checked = sttConsented(); reset.sync(); }));
  floorRow._unsubs.push(bus.on('audio:volume', (e) => { volDials.get(e?.cat)?.(); reset.sync(); }));
  body_.append(sttRow);
  const connectRow = checkRow('connect to other people’s audio',
    'on: your machine holds one live connection to the server, which forwards each speaker nearby. ' +
    'Off: nothing is sent to you at all — saves bandwidth and CPU in busy ' +
    'rooms. Muting only turns the ' +
    'volume down; this unplugs the wire.',
    receivingVoice(), (on) => { setReceiveVoice(on); if (on) setHush(false); });
  _sync.connect = connectRow.querySelector('input');
  reset.bind(connectRow, {
    get: () => receivingVoice(),
    def: AUDIO_DEFAULTS.recvVoice,
    set: (v) => { setReceiveVoice(!!v); if (v) setHush(false); },
    repaint: syncRows,
  });
  body_.append(connectRow);

  ttsSection(ttsHost, () => {});
  body_.append(reset.footer());
}

export function initAudioPanel() {
  ensureCss();
  makeSection('🔊 audio', (body) => paint(body), { id: 'audio', host: 'settings' });
  bus.on('audio:hush', syncRows);
  bus.on('audio:receive', syncRows);
  bus.on('audio:mic', syncRows);
}
