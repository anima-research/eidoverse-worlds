import { makeSection } from '../ui/ui.js';
import { audioPrefs, setVolume, receivingVoice, setReceiveVoice,
  sttConsented, setSttConsent, isHushed, setHush,
  micFloor, setMicFloor, pttMode, setPttMode } from './voiceconsent.js';
import { gateUnavailable, ungatedConsent, allowUngated } from './micgate.js';
import { selfMonitor, selfMonitoring } from './micstate.js';
import { why } from '../debuglog.js';
const micLive = () => {
  try { return window.relayDiag?.().micPublished ?? micOn(); } catch { return micOn(); }
};
import { bus } from '../base.js';
import { ttsSection } from './ttsrow.js';
import { micOn, toggleMic, roomHears, micDeviceLevel, muteReason } from './micstate.js';
import { CONFIG } from '../base.js';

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

function micFloorRow() {
  const row = document.createElement('div');
  row.className = 'sp-row row wide';
  const hint = 'voice-activation threshold: sound over the white marker opens your mic, and it stays open ' +
    'for a moment after you drop below it, so quieter sound right after speech is sent too; sound under it the rest ' +
    'of the time is not sent as voice (speech-to-text, when on, still hears it) — raise it if typing ' +
    'opens the mic; the bar shows your live mic level, gold while your voice is going out to the room';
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
  let hot = false, lookAt = 0, bgNow = null;
  const micIsLive = micLive;
  const paintLive = () => {
    const bg = hot ? LVL_LIVE : (!micIsLive() || muteReason()) ? LVL_DARK : LVL_WARM;
    if (bg !== bgNow) { bgNow = bg; lvl.style.background = bg; }
  };
  paintLive();
  row._unsubs = [bus.on('audio:mic', paintLive), bus.on('audio:mute', paintLive),
    bus.on('audio:micfloor', () => paintLive())];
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
  let beatWarnAt = -Infinity;
  const beat = () => {
    if (!row.isConnected) { for (const off of row._unsubs.splice(0)) off(); return; }
    if (row.checkVisibility && !row.checkVisibility()) { setTimeout(() => requestAnimationFrame(beat), 250); return; }
    requestAnimationFrame(beat);
    try { sample(); } catch (e) {
      const t = performance.now();
      if (t - beatWarnAt >= 60000) { beatWarnAt = t; console.warn('[audio panel] the mic meter threw; it reads not gold', e); }
      if (hot) { hot = false; paintLive(); }
    }
  };
  const sample = () => {
    const level = micDeviceLevel();
    lvl.style.width = `${Math.min(100, Math.max(0, (20 * Math.log10(Math.max(level, 1e-6)) + 60) / 60 * 100))}%`;
    const next = roomHears();
    const now = performance.now();
    if (next !== hot) { hot = next; paintLive(); }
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
      const on = await toggleMic(CONFIG.name);
      bus.emit('audio:mic', on);
    });
  _sync.mic = micRow.querySelector('input');
  body_.append(micRow);
  body_.append(checkRow('push-to-talk',
    'transmit only while V is held down — replaces voice activation, so the ' +
    'sensitivity floor below is not used while this is on. Release V and the end of your last word still goes ' +
    'out: your mic cuts off 50 ms later (your voice is sent 50 ms behind you), within 5 ms, and the gold goes with ' +
    'it. A synthesized voice is not keyed by V.',
    pttMode(), (on) => setPttMode(on)));
  const floorRow = micFloorRow();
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
      ungatedConsent(), (on) => allowUngated(on));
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
