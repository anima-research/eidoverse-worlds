import { makeSection, flashHint } from './ui.js';
import { settings, SETTINGS } from '../settings.js';
import { backendName, WEBGPU_XR, WEBGPU_POSSIBLE, headsetSeenRecently } from '../core.js';
import { CONFIG, bus } from '../base.js';
import { lodNegotiable } from '../assets.js';
import { lampShadowFit } from '../render/lightrig.js';
import { registerXRPanel } from '../xr/xrpanels.js';
import { allowUntrusted, setAllowUntrusted, UNTRUSTED_WORDS } from '../mediaprefs.js';
import { initConsentPanel } from './consentpanel.js';

function selectRow(label, hint, options, value, onChange) {
  const row = document.createElement('div');
  row.className = 'row wide';
  const sel = document.createElement('select');
  sel.setAttribute('aria-label', `${label} — local only, never shared with the world`);
  for (const [v, text] of options) sel.appendChild(new Option(text, v));
  sel.value = String(value);
  sel.onchange = () => onChange(sel.value, row);
  const nm = document.createElement('span'); nm.className = 'nm'; nm.textContent = label; nm.title = hint;
  const ctl = document.createElement('span'); ctl.className = 'ctl'; ctl.appendChild(sel);
  row.append(nm, ctl);
  return row;
}
function checkRow(label, hint, checked, onChange) {
  const row = document.createElement('div');
  row.className = 'row wide';
  const nm = document.createElement('span'); nm.className = 'nm'; nm.textContent = label; nm.title = hint;
  const cb = document.createElement('input'); cb.type = 'checkbox'; cb.checked = checked; cb.title = hint;
  cb.onchange = () => onChange(cb.checked, row);
  const ctl = document.createElement('span'); ctl.className = 'ctl'; ctl.appendChild(cb);
  row.append(nm, ctl);
  return row;
}
function needsReload(row, override) {
  if (row.querySelector('.reload')) return;
  const b = document.createElement('button');
  b.className = 'reload'; b.textContent = 'reload';
  b.title = override ? `this setting applies when the renderer is built — reload now to apply it (a ${override} in the address overrides it)`
    : 'This setting takes effect when the page loads, so reload now to apply it.';
  b.style.padding = '2px 7px';
  b.onclick = () => location.reload();
  const ctl = row.querySelector('.ctl');
  ctl.style.flexWrap = 'wrap';
  ctl.appendChild(b);
}
const SHOW = {
  'render.backend': (v) => ({ auto: 'auto', webgl: 'force WebGL', webgpu: 'force WebGPU' })[v],
  'render.scale': (v) => `${Math.round(v * 100)}%`,
  'post.glow': (v) => `${v}%`,
  'post.ao': (v) => `${v}%`,
  'post.ssil': (v) => `${v}%`,
  'view.brightness': (v) => { const a = Math.abs(v), w = Math.trunc(a); return v === 0 ? 'normal' : `${v > 0 ? '+' : '−'}${w || ''}${a % 1 ? '½' : ''} stop${a > 1 ? 's' : ''}`; },
  'shadows.sunResolution': (v) => `${v}²`,
  'shadows.spotResolution': (v) => `${v}²`,
  'textures.anisotropy': (v) => `${v}×`,
  'shadows.lampCount': (v) => (v > lampShadowFit() ? `${v} (this GPU fits ${lampShadowFit()})` : `${v}`),
  'models.detail': (v) => ({ eco: 'eco (reduce sooner)', balanced: 'balanced', full: 'full detail' })[v],
};
const RELOAD_PARAM = { 'render.backend': '?webgl=1 or ?webgpu=1', 'render.msaa': '?msaa=' };
const NOTE = {
  'models.detail': () => (lodNegotiable('eidoverse/assets/models/any.glb') ? '' : 'reduced tiers can’t be asked here yet, so everything stays full detail'),
};
const show = (id, v) => (SHOW[id] ?? String)(v);
const shownRows = () => Object.entries(SETTINGS).filter(([, r]) => !r.hidden);
const visible = (r) => !r.showIf || settings.effective(r.showIf);
const urlMsaa = () => (CONFIG.params.has('msaa') ? CONFIG.params.get('msaa') !== '0' : null);
const checked = (id) => (id === 'render.msaa' ? urlMsaa() ?? settings.get(id) : settings.get(id));
const current = (id) => (settings.source(id) === 'viewer' || SETTINGS[id].values.includes('auto') ? String(settings.get(id)) : 'auto');
function choices(id) {
  const r = SETTINGS[id];
  const own = r.values.map((v) => [String(v), show(id, v)]);
  if (r.values.includes('auto')) return own;
  return [['auto', r.shed ? `auto (now: ${show(id, settings.effective(id))})` : 'auto'], ...own];
}
function choose(id, v) {
  const r = SETTINGS[id];
  if (r.type === 'bool') return settings.set(id, !!v);
  if (v === 'auto') return settings.set(id, null);
  const value = r.values.find((x) => String(x) === String(v));
  return value === undefined ? false : settings.set(id, value);
}
let inXR = false, cloudCap = null;
bus.on('xr:state', (on) => { inXR = !!on; });
bus.on('cloud-cap', (cap) => { cloudCap = cap ?? null; });
function decorateClouds(row) {
  const note = document.createElement('div');
  note.className = 'cloud-cap-note';
  note.style.cssText = 'font-size:10px;color:var(--dim);padding:0 2px 4px;line-height:1.35';
  note.hidden = true;
  row.after(note);
  const sync = () => {
    const high = row.querySelector('option[value=high]');
    if (high && high.disabled !== inXR) high.disabled = inXR;
    const text = inXR && cloudCap ? 'In VR your clouds run at medium (baked). High clouds march every pixel for each eye, which halves a headset’s frame rate; your high setting comes back when you leave VR.' : '';
    if (note.textContent !== text) note.textContent = text;
    note.hidden = !text;
  };
  bus.on('xr:state', sync);
  bus.on('cloud-cap', sync);
  sync();
}
const said = (id, v) => (SETTINGS[id].type === 'bool' ? (v ? 'on' : 'off') : v === 'auto' ? 'auto' : show(id, SETTINGS[id].values.find((x) => String(x) === String(v))));

function videoFields() {
  const fields = shownRows().filter(([, r]) => visible(r)).map(([id, r]) => {
    if (r.type === 'bool') return { t: 'check', k: id, label: r.label, value: checked(id) };
    const cur = current(id);
    return { t: 'list', label: r.label,
      rows: choices(id).map(([v, text]) => ({ id: v, label: text, active: v === cur, actions: v === cur ? [] : [{ k: id, label: 'use' }] })) };
  });
  return [...fields, { t: 'check', k: 'untrusted', label: UNTRUSTED_WORDS.label.toLowerCase(), value: allowUntrusted(), hint: UNTRUSTED_WORDS.hint }];
}
function videoDispatch(k, v) {
  if (k === 'untrusted') setAllowUntrusted(!!v);
  else if (Object.hasOwn(SETTINGS, k)) choose(k, v);
  else return;
  bus.emit('xr:repaint');
}

function backendHint() {
  const backend = backendName();
  const forced = CONFIG.params.has('webgl') || CONFIG.params.has('webgpu');
  // HISTORY, not presence: nothing clears this when a headset is unplugged, and isSessionSupported stays
  // optimistic after one is switched off (mictoggle.js). So the copy says what is known: a headset was USED here.
  const headsetSeen = headsetSeenRecently();
  const autoTail = headsetSeen
    ? (WEBGPU_XR ? 'A headset has been used here before, and this browser can present VR from WebGPU, so auto is WebGPU and VR enters without a reload.'
                 : 'A headset has been used here before, but this browser can’t present VR from WebGPU (the WebGPU-XR flag is off), so auto uses WebGL 2 so VR can enter without a reload.')
    : (WEBGPU_POSSIBLE ? 'No headset has been used here recently, so auto is WebGPU.' : 'This machine has no WebGPU, so auto is WebGL 2.');
  const running = `Running on ${backend === 'webgl' ? 'WebGL 2' : 'WebGPU'}${forced ? ' (forced by the URL)' : ''}. `;
  return `${running}auto: WebGPU, the standard full renderer — with one exception: on a browser that can’t present VR from WebGPU, auto uses WebGL 2 whenever a headset has been used here, so VR enters with no reload. ${autoTail} `
    + `force WebGPU: always WebGPU${WEBGPU_POSSIBLE ? '' : ' (unavailable on this machine)'} — if a headset is in use but the browser can’t present VR from it, entering VR reloads onto WebGL 2 first (a few seconds). `
    + `force WebGL: always WebGL 2 — for A/B tests or a machine where WebGPU misbehaves. Applies on reload.`;
}
function backendWarning(row, val) {
  const w = row.querySelector('.rwarn'); if (w) w.remove();
  if (val !== 'webgpu' || !headsetSeenRecently() || WEBGPU_XR) return;
  const warn = document.createElement('div'); warn.className = 'note rwarn';
  warn.style.cssText = 'margin-top:4px;opacity:.85';
  warn.textContent = '⚠ A headset has been used here but WebGPU-XR flags aren’t enabled — entering VR will reload the page onto WebGL, adding a few seconds. Use auto or force WebGL to avoid it.';
  row.appendChild(warn);
}

function settingRow(id, r) {
  const hint = id === 'render.backend' ? backendHint()
    : id === 'render.msaa' && CONFIG.params.has('msaa') ? `${r.hint.replace(/\.$/, '')} (this page’s ?msaa= overrides it until you drop it from the address).` : r.hint ?? '';
  const after = (v, row) => {
    if (r.reload) {
      if (settings.pendingReload(id)) needsReload(row, RELOAD_PARAM[id]);
      else row.querySelector('.reload')?.remove();
    }
    if (id === 'render.backend') backendWarning(row, v);
    const note = NOTE[id]?.();
    flashHint(`${r.label}: ${said(id, v)}${r.reload && settings.pendingReload(id) ? ' (on reload)' : ''}${note ? ` — ${note}` : ''}`);   // #449's hint: a reload row says when it applies
  };
  if (r.type === 'bool') {
    const row = checkRow(r.label, hint, checked(id), (on, el) => { choose(id, on); after(on, el); });
    settings.subscribe(id, () => { row.querySelector('input').checked = checked(id); });
    return row;
  }
  const row = selectRow(r.label, hint, choices(id), current(id), (v, el) => { choose(id, v); after(v, el); });
  const sel = row.querySelector('select');
  if (id === 'render.backend' && !WEBGPU_POSSIBLE) { const o = sel.querySelector('option[value=webgpu]'); if (o) { o.disabled = true; o.text = 'force WebGPU (unavailable)'; } }
  settings.subscribe(id, () => {
    if (sel.options[0]?.value === 'auto' && !r.values.includes('auto')) sel.options[0].text = choices(id)[0][1];
    sel.value = current(id);
  });
  return row;
}

export function initVideoPanel() {
  registerXRPanel({ id: 'settings', title: 'settings · video', fields: videoFields, dispatch: videoDispatch });
  makeSection('🖥 video', (body) => {
    if (body.dataset.init) return;
    body.dataset.init = '1';
    for (const [id, r] of shownRows()) {
      const row = settingRow(id, r);
      if (r.showIf) {
        row.hidden = !visible(r);
        settings.subscribe(r.showIf, () => { row.hidden = !visible(r); });
      }
      body.appendChild(row);
      if (id === 'sky.clouds') decorateClouds(row);
    }
  }, { id: 'video', host: 'settings' });
  makeSection('🛡 safety', (body) => {
    if (body.dataset.init) return;
    body.dataset.init = '1';
    body.appendChild(checkRow(UNTRUSTED_WORDS.label, UNTRUSTED_WORDS.hint, allowUntrusted(), (on) => {
      setAllowUntrusted(on); flashHint(on ? 'links from any site play for you now' : 'only this server\'s files and trusted hosts play for you');
    }));
    const p = document.createElement('div'); p.style.cssText = 'display:block;width:100%;box-sizing:border-box;padding:2px 8px 6px;font-size:11px;color:var(--dim);line-height:1.4';
    p.textContent = UNTRUSTED_WORDS.hint; body.appendChild(p);
  }, { id: 'safety', host: 'settings' });
  initConsentPanel();
}
