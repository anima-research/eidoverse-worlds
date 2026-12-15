import { makeSection } from '../ui/ui.js';
import { audioPrefs, setVolume, receivingVoice, setReceiveVoice,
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
  const row = document.createElement('div');
  row.className = 'sp-row row wide';
  row.innerHTML =
    `<span class="nm" title="${hint}">${label}</span>` +
    `<span class="ctl">` +
      `<input type="range" min="0" max="1" step="0.05" value="${value}" data-cat="${cat}" style="flex:1">` +
      `<span class="v" data-out="${cat}" style="min-width:34px;text-align:right">${Math.round(value * 100)}%</span>` +
    `</span>`;
  const input = row.querySelector('input');
  const out = row.querySelector('[data-out]');
  input.oninput = () => {
    const v = setVolume(cat, input.value);
    out.textContent = `${Math.round(v * 100)}%`;
  };
  return row;
}

function checkRow(label, hint, checked, onChange) {
  const row = document.createElement('div');
  row.className = 'sp-row row wide';
  row.innerHTML =
    `<span class="nm" title="${hint}">${label}</span>` +
    `<span class="ctl"><input type="checkbox" ${checked ? 'checked' : ''} title="${hint}"></span>`;
  row.querySelector('input').onchange = (e) => onChange(e.target.checked, e.target);
  return row;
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
const setHint = (row, hint) => { for (const el of row.querySelectorAll('[title]')) if (el.title !== hint) el.title = hint; };

function micFloorRow(onLook = () => {}) {
  const row = document.createElement('div');
  row.className = 'sp-row row wide';
  const hint = floorHint();
  const FS = 0.2;
  row.innerHTML =
    `<span class="nm" title="${hint}">mic sensitivity</span>` +
    `<span class="ctl">` +
    `<span data-meter title="${hint}" style="flex:1;min-width:60px;position:relative;height:14px;` +
    `background:var(--well);border-radius:2px;overflow:hidden;cursor:ew-resize">` +
    `<span data-lvl style="position:absolute;left:0;top:0;height:100%;width:0;background:${LVL_DARK}"></span>` +
    `<span data-thr style="position:absolute;top:0;height:100%;width:2px;background:rgba(255,255,255,.85);opacity:1"></span>` +
    `</span>` +
    `<span data-out style="min-width:34px;text-align:right">${Math.round(micFloor() * 500)}%</span>` +
    `</span>`;
  const meter = row.querySelector('[data-meter]');
  const out = row.querySelector('[data-out]');
  const lvl = row.querySelector('[data-lvl]');
  const thr = row.querySelector('[data-thr]');
  let hot = roomHears(), lookAt = 0, bgNow = null;
  const micIsLive = micLive;
  const paintLive = () => {
    const bg = hot ? LVL_LIVE : (!micIsLive() || muteReason()) ? LVL_DARK : LVL_WARM;
    if (bg !== bgNow) { bgNow = bg; lvl.style.background = bg; }
    setHint(row, floorHint()); onLook();   // the lane can change under the words with no event (a gate that fails to build)
  };
  paintLive();
  const look = () => { const next = roomHears(); if (next !== hot) { hot = next; paintLive(); } };
  row._unsubs = [bus.on('audio:mic', paintLive), bus.on('audio:mute', paintLive),
    bus.on('audio:micfloor', () => paintLive()),
    bus.on('mic:indicator', look)];
  bus.emit('mic:hears', hot);
  const paintThr = () => {
    thr.style.left = `calc(${Math.min(100, (micFloor() / FS) * 100)}% - 1px)`;
    out.textContent = `${Math.round(micFloor() * 500)}%`;
  };
  paintThr();
  const setFromX = (ev) => {
    const r = meter.getBoundingClientRect();
    setMicFloor(((ev.clientX - r.left) / r.width) * FS);
    paintThr();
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
const _sync = { mic: null, hear: null, connect: null };

function syncRows() {
  if (!_body) return;
  const p = audioPrefs();
  void p;
  if (_sync.mic) _sync.mic.checked = micLive();
  if (_sync.hear) _sync.hear.checked = receivingVoice() && !isHushed();
  if (_sync.connect) _sync.connect.checked = receivingVoice();
}

function paint(body) {
  if (body && _body === body && _body.firstChild) { syncRows(); return; }
  _body = body ?? _body;
  if (!_body) return;
  const body_ = _body;
  body_.innerHTML = '';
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
  body_.append(pttRow);
  const floorRow = micFloorRow(() => setHint(pttRow, pttHint()));
  body_.append(floorRow);
  const dimFloor = () => {
    const off = pttMode();
    floorRow.style.opacity = off ? '0.45' : '';
    floorRow.style.pointerEvents = off ? 'none' : '';
  };
  dimFloor();
  floorRow._unsubs.push(bus.on('audio:ptt', dimFloor));

  const hearRow = checkRow('hear voices',
    'peers and agent speech — the 🎧 glyph is this same switch',
    receivingVoice() && !isHushed(), (on) => {
      if (on) { if (!receivingVoice()) setReceiveVoice(true); setHush(false); }
      else setHush(true);
    });
  _sync.hear = hearRow.querySelector('input');
  body_.append(hearRow);
  {
    let lastEar = earmuffsRadius() ?? 3;
    const earRangeRow = document.createElement('div');
    earRangeRow.className = 'sp-row row wide';
    earRangeRow.innerHTML =
      `<span class="nm" title="narrows your own hearing (voice and text) to this radius — never widens past what the world or room allows">earmuffs range</span>` +
      `<span class="ctl">` +
        `<input type="range" min="0.5" max="20" step="0.5" value="${lastEar}" style="flex:1">` +
        `<span class="v" style="min-width:40px;text-align:right">${lastEar.toFixed(1)} m</span>` +
      `</span>`;
    const earInput = earRangeRow.querySelector('input');
    const earOut = earRangeRow.querySelector('.v');
    const syncEar = () => {
      const r = earmuffsRadius();
      earRangeRow.style.display = r == null ? 'none' : '';
      if (r != null) { lastEar = r; earInput.value = String(r); earOut.textContent = `${r.toFixed(1)} m`; }
    };
    earInput.oninput = () => {
      const v = setEarmuffsRadius(Number(earInput.value));
      if (v != null) { lastEar = v; earOut.textContent = `${v.toFixed(1)} m`; }
    };
    const earToggle = checkRow('earmuffs (narrow hearing)',
      'narrows your own hearing radius for both voice and text (VRChat-style) — never widens past what the world or audio volume allows',
      earmuffsRadius() != null, (on) => {
        setEarmuffsRadius(on ? lastEar : null);
        syncEar();
      });
    syncEar();
    body_.append(earToggle, earRangeRow);
  }
  const ttsHost = document.createElement('div');
  for (const [cat, label, hint] of ROWS) {
    if (cat === 'tts') body_.append(ttsHost);
    body_.append(slider(cat, label, hint,
      cat === 'world' ? p.volWorld : cat === 'tts' ? p.volTts : p.volVoices));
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
  body_.append(checkRow('speech-to-text',
    'sends your mic audio to your browser vendor’s cloud to transcribe',
    sttConsented(), (on) => setSttConsent(on)));
  const connectRow = checkRow('connect to other people’s audio',
    'on: your machine holds one live connection to the server, which forwards each speaker nearby. ' +
    'Off: nothing is sent to you at all — saves bandwidth and CPU in busy ' +
    'rooms. Muting only turns the ' +
    'volume down; this unplugs the wire.',
    receivingVoice(), (on) => { setReceiveVoice(on); if (on) setHush(false); });
  _sync.connect = connectRow.querySelector('input');
  body_.append(connectRow);

  ttsSection(ttsHost, () => {});
}

export function initAudioPanel() {
  ensureCss();
  makeSection('🔊 audio', (body) => paint(body), { id: 'audio', host: 'settings' });
  bus.on('audio:hush', syncRows);
  bus.on('audio:receive', syncRows);
  bus.on('audio:mic', syncRows);
}
