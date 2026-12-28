import { renderVoiceList } from './tts-list.js';
import { why } from '../debug-log.js';
import { ttsAvailable, ttsVoiceName, isTtsEnabled, setTtsEnabled, setTtsSource } from './tts.js';
import { setEndpointVoice } from './browser-voice.js';
import { report, bus } from '../base.js';
import { micOn } from './mic-state.js';
import { askCenter } from '../edit/confirm-center.js';
const _want = { speech: null, voice: null };
let _loaded = null, _loadedName = null;
const _imports = [];
let _running = false, _kicks = 0;
let _needVoice = false, _needVoiceTimer = 0;
let _busy = null;
let _loadingId = null, _loadingName = null, _loadingSince = 0;
let _pending = null;
let _loadGen = 0;
const wantSpeech = () => _want.speech ?? isTtsEnabled();
const loadedIs = (id) => !!id && id === _loaded && ttsAvailable() && ttsVoiceName() === _loadedName;
const lastVoice = () => { try { return localStorage.getItem('eido.tts.lastVoice'); } catch { return null; } };
const remember = (id) => { try { localStorage.setItem('eido.tts.lastVoice', id); } catch { /* private mode */ } };
async function collectVoices() {
  const out = [];
  try {
    const { listVoices, voiceReadable, canRemember } = await import('./voice-store.js');
    if (canRemember()) {
      for (const v of await listVoices()) {
        const state = await voiceReadable(v);
        if (state === 'denied' || state === 'gone') continue;
        out.push({
          id: v.id,
          name: v.name,
          dim: state !== 'granted',
          note: state === 'granted'
            ? `${v.name} — a model on this computer`
            : `${v.name} — remembered, but this browser must ask before reading it again`,
        });
      }
    }
  } catch (e) { console.warn('[voice] could not list remembered voices:', e); }
  for (const ep of endpoints()) {
    out.push({ id: `ep:${ep}`, name: ep, note: `speech server at ${ep}` });
  }
  if (_pending) {
    out.unshift({
      id: '__pending',
      name: `select the ${_pending.want} for ${_pending.have}`,
      dim: true,
      note: `you picked ${_pending.have}; a Piper voice also needs its ${_pending.want}. Click to choose it.`,
    });
  }
  return out;
}
const EP_KEY = 'eido.ttsEndpoints';
const endpoints = () => {
  try { return JSON.parse(localStorage.getItem(EP_KEY) || '[]'); } catch { return []; }
};
const saveEndpoints = (list) => {
  try { localStorage.setItem(EP_KEY, JSON.stringify(list.slice(0, 12))); } catch { /* private mode */ }
};
/** Build (and rebuild) the section. `host` is the row container; `onPaint` lets
 *  the panel repaint sibling rows whose state we just changed. */
export function ttsSection(host, onPaint = () => {}) {
  const repaint = () => { build(); onPaint(); };
  const clearBusyLater = (ms) => { const gen = _loadGen; setTimeout(() => { if (gen === _loadGen) { _busy = null; repaint(); } }, ms); };
  const needVoice = () => {
    _needVoice = true;
    clearTimeout(_needVoiceTimer);
    _needVoiceTimer = setTimeout(() => { _needVoice = false; build(); }, 5000);
  };
  const failed = (e, ms) => {
    report('tts voice', e);
    _busy = String(e?.message || e).slice(0, 80);
    build(); clearBusyLater(ms);
  };
  const realItems = (items) => items.filter((i) => i.id !== '__pending');
  const shownVoice = (items) => {
    const real = realItems(items), has = (id) => !!id && real.some((i) => i.id === id);
    return has(_want.voice) ? _want.voice : has(_loaded) ? _loaded : has(lastVoice()) ? lastVoice() : real[0]?.id ?? null;
  };
  const mark = (id) => {
    _want.voice = id;
    if (!wantSpeech()) remember(id);
    build(); kick();
  };

  async function kick() {
    _kicks++;
    if (_running) return;
    _running = true;
    try {
      for (;;) {
        const seen = _kicks;
        if (!await step() && seen === _kicks) break;
      }
    } finally { _running = false; repaint(); }
  }
  async function step() {
    if (_imports.length) { await runImport(_imports.shift()); return true; }
    if (!wantSpeech()) {
      if (isTtsEnabled()) setTtsEnabled(false);
      _want.speech = null;
      return false;
    }
    const items = realItems(await collectVoices());
    const marked = items.some((i) => i.id === _want.voice) ? _want.voice : null;
    const target = marked ?? (ttsAvailable() ? null : shownVoice(items));
    if (!wantSpeech()) return true;
    if (target && !loadedIs(target)) return loadVoice(target, items);
    if (!target && !ttsAvailable()) { _want.speech = null; needVoice(); return false; }
    _needVoice = false;
    if (!isTtsEnabled()) setTtsEnabled(true);
    _want.speech = null;
    return false;
  }
  async function loadVoice(id, items) {
    _loadGen++; _busy = null;   // this load owns the status now
    _loadingId = id;
    _loadingName = items.find((i) => i.id === id)?.name ?? id.replace(/^file:/, '').replace(/^ep:/, '');
    _loadingSince = Date.now();
    build();
    try {
      if (id.startsWith('ep:')) { if (await setEndpointVoice(id.slice(3)) === false) throw new Error('that voice program didn’t answer'); }
      else {
        const { listVoices, openVoice } = await import('./voice-store.js');
        const entry = (await listVoices()).find((v) => v.id === id);
        if (!entry) throw new Error('that voice is no longer remembered');
        const files = await openVoice(entry, { allowPrompt: true });
        const { loadFromFiles } = await import('./voice-engines.js');
        await import('./engines.js');
        await loadFromFiles(files, (p) => { _busy = p.text || p.phase || 'loading…'; if (!liveStatus(_busy)) build(); });
      }
      if (!realItems(await collectVoices()).some((i) => i.id === id)) { _want.speech = wantSpeech(); setTtsSource(null); return true; }
      _loaded = id; _loadedName = ttsVoiceName();
      remember(id);
      _busy = null;
      return true;
    } catch (e) {
      if (_want.voice === id) _want.voice = loadedIs(_loaded) ? _loaded : null;
      if (!ttsAvailable()) _want.speech = false;
      failed(e, 2500);
      return false;
    } finally {
      _loadingId = null;
    }
  }
  async function runImport({ handles, files, done }) {
    const { loadFromFiles } = await import('./voice-engines.js');
    await import('./engines.js');
    const shown = (files.find((f) => /\.onnx$/i.test(f.name)) || files[0])?.name || 'voice';
    const name = shown.replace(/\.onnx$/i, '');
    const markedBefore = _want.voice;
    _loadGen++;
    _busy = `loading ${name}…`;
    _loadingId = `file:${name}`; _loadingName = name; _loadingSince = Date.now();
    build();
    try {
      await loadFromFiles(files, (p) => { _busy = p.text || p.phase || `loading ${name}…`; if (!liveStatus(_busy)) build(); });
      _loadedName = ttsVoiceName();
      const onnxF = files.find((f) => /\.onnx$/i.test(f.name));
      const cfgF = files.find((f) => /\.onnx\.json$/i.test(f.name)) || files.find((f) => /\.json$/i.test(f.name));
      const identity = (onnxF && cfgF) ? await (await import('./voice-store.js')).voiceIdentity(onnxF, cfgF) : null;
      const id = identity?.id ?? `file:${name}`;
      try {
        const { rememberVoice, canRemember } = await import('./voice-store.js');
        if (canRemember()) await rememberVoice(id, name, handles, identity);
      } catch (e) { console.warn('[voice] not remembered:', e); }
      _pending = null;
      _loaded = id; remember(id);
      if (_want.voice === markedBefore) _want.voice = id;
      _busy = null;
    } catch (e) {
      _want.speech = null;
      failed(e, 3000);
    } finally {
      _loadingId = null;
      done();
    }
  }
  function finishImport(handles, files) {
    return new Promise((done) => { _want.speech = true; _imports.push({ handles, files, done }); build(); kick(); });
  }
  async function remove(id) {
    if (id === '__pending') { _pending = null; repaint(); return; }
    if (id.startsWith('ep:')) {
      saveEndpoints(endpoints().filter((e) => e !== id.slice(3)));
    } else {
      const { forgetVoice } = await import('./voice-store.js');
      await forgetVoice(id);
    }
    if (_want.voice === id) _want.voice = null;
    if (loadedIs(id)) { setTtsSource(null); setTtsEnabled(false); }
    if (id === _loaded) _loaded = null;
    repaint();
  }
  async function resumePending() {
    if (!_pending || !window.showOpenFilePicker) return;
    const { have, want } = _pending;
    try {
      const more = await window.showOpenFilePicker({
        multiple: true,
        types: [{ description: `Matching ${want} for ${have}`,
                  accept: want === '.onnx' ? { 'application/octet-stream': ['.onnx'] }
                                           : { 'application/json': ['.json'] } }],
      });
      if (!more?.length) return;
      const handles = [..._pending.handles, ...more];
      const files = [..._pending.files, ...await Promise.all(more.map((h) => h.getFile()))];
      const { matchEngine } = await import('./voice-engines.js');
      await import('./engines.js');
      if (!matchEngine(files)) {
        _pending = { ..._pending, handles, files };
        _loadGen++; _busy = `that was not a ${want} — try again`;
        build();
        return;
      }
      await finishImport(handles, files);
    } catch (e) {
      if (e?.name === 'AbortError') return;
      report('resume voice import', e);
    }
  }
  async function pairFromDirectory(have, want) {
    if (!window.showDirectoryPicker) return null;
    const base = /\.onnx$/i.test(have) ? have : have.replace(/\.json$/i, '');
    const target = want === '.onnx.json' ? `${base}.json` : base;
    _busy = `optional: pick the folder holding ${have} and I'll find ${target} myself`;
    build();
    let dir;
    try {
      dir = await window.showDirectoryPicker({ mode: 'read', id: 'piper-voices' });
    } catch { return null; }
    try {
      const mate = await dir.getFileHandle(target);
      await dir.getFileHandle(have);
      return { handle: mate, file: await mate.getFile() };
    } catch { return null; }
  }

  async function addFile() {
    _loadGen++;   // an add owns the status from its first note ("now pick the matching …"), before any load starts
    try {
      const { loadFromFiles, matchEngine } = await import('./voice-engines.js');
      await import('./engines.js');
      if (!window.showOpenFilePicker) {
        _busy = 'this browser cannot pick files here — use a speech server';
        build(); clearBusyLater(3000);
        return;
      }
      let handles = await window.showOpenFilePicker({
        multiple: true,
        types: [{ description: 'Piper voice (.onnx + .onnx.json)',
                  accept: { 'application/octet-stream': ['.onnx'], 'application/json': ['.json'] } }],
      });
      let files = await Promise.all(handles.map((h) => h.getFile()));
      if (!matchEngine(files) || files.length === 1) {
        const have = files[0]?.name || 'a file';
        const want = /\.onnx$/i.test(have) ? '.onnx.json' : '.onnx';

        // a file handle has no .getParent(), so the folder is the only route to the file next door
        _busy = `${have} selected — now pick the matching ${want}`;
        build();
        let more = await window.showOpenFilePicker({
          multiple: true,
          types: [{ description: `Matching ${want} for ${have}`,
                    accept: want === '.onnx' ? { 'application/octet-stream': ['.onnx'] }
                                             : { 'application/json': ['.json'] } }],
        }).catch(() => null);

        if (!more?.length) {
          const paired = await pairFromDirectory(have, want).catch(() => null);
          if (paired) {
            handles = [...handles, paired.handle];
            files = [...files, paired.file];
            _busy = `found ${paired.file.name} beside it`;
            build();
            await finishImport(handles, files);
            return;
          }
        }
        if (more?.length) {
          handles = [...handles, ...more];
          files = [...files, ...await Promise.all(more.map((h) => h.getFile()))];
        } else {
          _pending = { handles, files, have, want };
          _busy = null;
          repaint();
          return;
        }
      }
      await finishImport(handles, files);
    } catch (e) {
      if (e?.name === 'AbortError') { _busy = null; build(); return; }
      report('add voice file', e);
      _busy = String(e?.message || e).slice(0, 80);
      build(); clearBusyLater(3000);
    }
  }
  async function addEndpoint() {
    // the house ask (edit/confirm-center.js): the centre card, or in a headset the ask quad and the VR keyboard
    const addr = await askCenter({ title: 'Add a speech server', body: 'The address of a speech server you are running (ws://… or http://…).', value: 'ws://127.0.0.1:8927', ok: 'Add', max: null });   // no limit: main's prompt() had none, and a signed URL is long
    if (!addr) return;
    const list = endpoints();
    if (!list.includes(addr)) { list.unshift(addr); saveEndpoints(list); }
    _want.speech = true; mark(`ep:${addr}`);
  }
    function liveStatus(text) {
      const row = host.querySelector('.vl-loading .vl-note');
      if (!row) return false;
      row.textContent = text || '';
      return true;
    }

    function syncHead() {
      const label = host.querySelector('.row.wide .nm');
      const note = host.querySelector('.row.wide .note');
      const box = host.querySelector('.row.wide input[type=checkbox]');
      if (!label || !note || !box) return false;
      label.style.opacity = headDimmed() ? '.45' : '1';
      drawBox(box);
      note.textContent = headNote();
      return true;
    }
    function drawBox(box) {
      const on = wantSpeech();
      if (box.checked !== on) box.checked = on;
      box.style.opacity = on && !isTtsEnabled() ? '.45' : '';
    }
    function drawList(listHost) {
      collectVoices().then((items) => renderVoiceList(listHost, {
        items, selected: shownVoice(items), busy: _loadingId ? _busy : null,
        loading: _loadingId ? { id: _loadingId, name: _loadingName, since: _loadingSince, get status() { return _busy; } } : null,
        on: { select: (id) => (id === '__pending' ? resumePending() : mark(id)), remove, addFile, addEndpoint },
      }));
    }
function micIsPublishing() {
  try {
    if (typeof window.__sfuMicOn === 'function') return !!window.__sfuMicOn();
  } catch { }
  return micOn();
}

function headNote() {
  if (_busy) return _busy;
  if (_loadingId) return `loading ${_loadingName || 'voice'}…`;
  if (micIsPublishing()) return 'not available while your mic is on';
  if (_needVoice) return 'add a voice with one of the options below';
  const live = ttsAvailable() && isTtsEnabled();
  return live ? ttsVoiceName() : ttsAvailable() ? 'ready' : '';
}

function headDimmed() {
  return !(ttsAvailable() && isTtsEnabled()) || micIsPublishing();
}

  function syncInPlace() {
    const label = host.querySelector('.nm');
    const box = host.querySelector('input[type=checkbox]');
    const note = host.querySelector('.note');
    const listHost = host.querySelector('.tts-list');
    if (!label || !box || !note || !listHost) {
      const missing = [!label && '.nm', !box && 'checkbox', !note && '.note',
                       !listHost && '.tts-list'].filter(Boolean).join(', ');
      why('tts-section', `sync refused: missing ${missing}`);
      return false;
    }

    label.style.opacity = headDimmed() ? '.45' : '1';
    drawBox(box);
    note.textContent = headNote();
    drawList(listHost);
    return true;
  }

  function build() {
    if (host.firstChild) {
      if (syncInPlace()) { why('tts-section', 'in place'); return; }
      why('tts-section', 'REBUILT (syncInPlace refused)');
    } else {
      why('tts-section', 'first paint');
    }
    host.textContent = '';
    const head = document.createElement('div');
    head.className = 'row wide is-toggle';
    head.innerHTML =
      `<label class="nm" style="opacity:${headDimmed() ? '.45' : '1'}">Text-to-speech model</label>` +
      `<span class="ctl">` +
      // never `disabled`: a disabled checkbox fires no change event, and the handler must run to say what is missing
      `<input type="checkbox" title="Speak with the voice marked below">` +
      `<span class="note">${headNote()}</span>` +
      `</span>`;
    const box = head.querySelector('input');
    drawBox(box);
    box.onchange = (e) => {
      _want.speech = e.target.checked;
      _needVoice = false;
      if (!e.target.checked) setTtsEnabled(false);
      if (!syncHead()) repaint(); else onPaint();
      kick();
    };
    host.appendChild(head);
    const listHost = document.createElement('div');
    listHost.className = 'tts-list';
    const col = getComputedStyle(host.closest('.row.wide')?.parentElement ?? host)
      .getPropertyValue('--row-label-col') || '8.5rem';
    listHost.style.cssText = `margin:2px 0 8px calc(${col} + 10px)`;
    host.appendChild(listHost);
    drawList(listHost);
  }
  build();
  bus.on('audio:mic', () => build());
  return host;
}