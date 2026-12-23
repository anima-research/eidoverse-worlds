import { makeSection, flashHint } from './ui.js';
import { selectRow as kitSelectRow, toggleRow as kitToggleRow, noteRow, syncReload, sectionCard, infoBadge } from '../edit/rows.js';
import { createResetGroup } from './settingsreset.js';
import { settings, SETTINGS } from '../settings.js';
import { backendName, WEBGPU_XR, WEBGPU_POSSIBLE, headsetSeenRecently } from '../core.js';
import { CONFIG, bus } from '../base.js';
import { lodNegotiable } from '../assets.js';
import { lampShadowFit } from '../render/lightrig.js';
import { awaitsReload } from '../render/textureroom.js';
import { registerXRPanel } from '../xr/xrpanels.js';
import { allowUntrusted, setAllowUntrusted, UNTRUSTED_WORDS } from '../mediaprefs.js';
import { initConsentPanel } from './consentpanel.js';

const selectRow = (label, hint, options, value, onChange) =>
  kitSelectRow(label, options, value, onChange, { hint, ariaLabel: `${label} — local only, never shared with the world` });
const checkRow = (label, hint, checked, onChange) =>
  kitToggleRow(label, () => checked, (on, _cb, row) => onChange(on, row), { hint });
const capFirst = (s) => String(s).charAt(0).toUpperCase() + String(s).slice(1);

// The cards and their rows. A registry row no card names goes at the end of Quality, so every row has its place.
const CARDS = [
  ['Display', ['tier', 'render.backend', 'render.scale', 'quality.fullDetail', 'view.brightness', 'render.msaa', 'render.screenSpaceAA', 'render.debanding']],
  ['Shadows', ['shadows.enabled', 'shadows.sunResolution', 'shadows.casters', 'shadows.spotResolution', 'shadows.lampCount', 'shadows.soft', 'shadows.sunDistance', 'shadows.groundCue']],
  ['Effects', ['post.enabled', 'post.glow', 'post.ao', 'post.ssil', 'post.ssr', 'post.autoExposure', 'gi.enabled', 'render.mirrors']],
  ['Quality', ['textures.anisotropy', 'particles.density', 'foliage.blend', 'avatars.updateRate', 'models.detail', 'grass.density', 'sky.detail', 'sky.clouds']],
];
const SHADOW_LABELS = { 1024: 'Low (1024)', 2048: 'Medium (2048)', 4096: 'High (4096)' };
const SPOT_LABELS = { 512: 'Low (512)', 1024: 'Medium (1024)', 2048: 'High (2048)' };
const SHOW = {
  tier: (v) => (v === 'auto' ? `Auto (${capFirst(settings.autoTier())})` : capFirst(v)),
  'shadows.sunDistance': (v) => `${v} m`,
  'render.backend': (v) => ({ auto: 'Auto', webgl: 'Force WebGL 2', webgpu: 'Force WebGPU' })[v],
  'render.scale': (v) => `${Math.round(v * 100)}%`,
  'post.glow': (v) => `${v}%`,
  'post.ao': (v) => `${v}%`,
  'post.ssil': (v) => `${v}%`,
  'view.brightness': (v) => { const a = Math.abs(v), w = Math.trunc(a); return v === 0 ? 'Normal' : `${v > 0 ? '+' : '−'}${w || ''}${a % 1 ? '½' : ''} stop${a > 1 ? 's' : ''}`; },
  'post.ssr': (v) => ({ off: 'Off', half: 'Half sharpness', full: 'Full' })[v],
  'render.mirrors': (v) => ({ off: 'Off (polished metal)', people: 'Only people', half: 'Half sharpness', full: 'Full' })[v],
  'shadows.sunResolution': (v) => SHADOW_LABELS[v] ?? String(v),
  'shadows.casters': (v) => `${v} nearest`,
  'shadows.spotResolution': (v) => SPOT_LABELS[v] ?? String(v),
  'textures.anisotropy': (v) => `${v}×`,
  'shadows.lampCount': (v) => (v > lampShadowFit() ? `${v} (this GPU fits ${lampShadowFit()})` : `${v}`),
  'models.detail': (v) => ({ eco: 'Eco (reduce sooner)', balanced: 'Balanced', full: 'Full detail' })[v],
  'render.screenSpaceAA': (v) => ({ off: 'Off', smaa: 'SMAA', taa: 'TAA' })[v],
};
const RELOAD_PARAM = { 'render.backend': '?webgl=1 or ?webgpu=1', 'render.msaa': '?msaa=' };
const reloadTitle = (id) => (RELOAD_PARAM[id] ? `Applies on page reload (${RELOAD_PARAM[id]} in the URL overrides it).` : 'Reload the page to apply this setting.');
const ROOM = ['post.enabled', 'post.ao', 'gi.enabled'];   // what textureroom.js awaitsReload goes by
const NOTE = {
  'models.detail': () => (lodNegotiable('eidoverse/assets/models/any.glb') ? '' : 'reduced tiers can’t be asked here yet, so everything stays full detail'),
};
const show = (id, v) => (SHOW[id] ?? capFirst)(v);
const shownRows = () => {
  const placed = new Set(CARDS.flatMap(([, ids]) => ids));
  const rest = Object.keys(SETTINGS).filter((id) => !placed.has(id));
  return CARDS.flatMap(([title, ids]) => [...ids, ...(title === 'Quality' ? rest : [])].map((id) => [id, SETTINGS[id], title])).filter(([, r]) => !r.hidden);
};
const visible = (r) => !r.showIf || settings.effective(r.showIf);
const urlMsaa = () => (CONFIG.params.has('msaa') ? CONFIG.params.get('msaa') !== '0' : null);
const checked = (id) => (id === 'render.msaa' ? urlMsaa() ?? settings.get(id) : settings.get(id));
const current = (id) => (settings.source(id) === 'viewer' || SETTINGS[id].values.includes('auto') ? String(settings.get(id)) : 'auto');
const AUTO = { 'render.scale': 'Auto (adaptive)' };
function choices(id) {
  const r = SETTINGS[id];
  const own = r.values.map((v) => [String(v), show(id, v)]);
  if (r.values.includes('auto')) return own;
  return [['auto', r.shed ? `Auto (now: ${show(id, settings.effective(id))})` : AUTO[id] ?? 'Auto'], ...own];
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
const said = (id, v) => (SETTINGS[id].type === 'bool' ? (v ? 'on' : 'off') : v === 'auto' ? AUTO[id] ?? 'Auto' : show(id, SETTINGS[id].values.find((x) => String(x) === String(v))));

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
  const autoTail = headsetSeenRecently()
    ? (WEBGPU_XR ? 'A headset has been used here before, and this browser supports WebGPU VR, so Auto uses WebGPU.'
                 : 'A headset has been used here before, so Auto uses WebGL 2 so VR enters without reloading.')
    : (WEBGPU_POSSIBLE ? 'No headset has been used here recently, so Auto uses WebGPU.' : 'WebGPU is unavailable here, so Auto uses WebGL 2.');
  return `Using ${backend === 'webgl' ? 'WebGL 2' : 'WebGPU'}${forced ? ' (set by URL)' : ''}. ${autoTail} Applies on reload.`;
}
function backendWarning(row, val) {
  const w = row.querySelector('.rwarn'); if (w) w.remove();
  if (val !== 'webgpu' || !headsetSeenRecently() || WEBGPU_XR) return;
  const warn = document.createElement('div'); warn.className = 'note rwarn';
  warn.style.cssText = 'margin-top:4px;opacity:.85';
  warn.textContent = '⚠ A headset has been used here, so entering VR will reload onto WebGL 2.';
  row.appendChild(warn);
}

/** One registry row in the kit's skin, bound to `reset`. The control follows the setting whoever moves it (the VR quad, a reset,
 *  the governor), so its subscription paints the control, the reload chip and the ↺ alike. */
function settingRow(id, r, reset) {
  const hint = id === 'render.backend' ? backendHint()
    : id === 'render.msaa' && CONFIG.params.has('msaa') ? `${r.hint} This page’s ?msaa= overrides it until you drop it from the address.` : id === 'tier' && CONFIG.params.has('tier') ? `${r.hint} This page’s ?tier= is used until you choose here.` : r.hint ?? '';
  // an address override wins on every reload, so ?msaa= leaves nothing for a reload to apply
  const pending = () => (r.reload ? settings.pendingReload(id) && !(id === 'render.msaa' && CONFIG.params.has('msaa'))
    : id === 'tier' ? Object.keys(SETTINGS).some((k) => SETTINGS[k].reload && settings.source(k) === 'tier' && settings.pendingReload(k)) : awaitsReload(id));
  const after = (v) => {
    const note = NOTE[id]?.();
    flashHint(`${r.label}: ${said(id, v)}${pending() ? ' (on reload)' : ''}${note ? ` — ${note}` : ''}`);   // #449's hint: a reload row says when it applies
  };
  let row, paint;
  if (r.type === 'bool') {
    row = checkRow(r.label, hint, checked(id), (on) => { choose(id, on); after(on); });
    paint = () => { row.querySelector('input').checked = checked(id); };
  } else {
    const kit = selectRow(r.label, hint, choices(id), current(id), (v) => { choose(id, v); after(v); });
    const sel = kit.select; row = kit.row;
    if (id === 'render.backend' && !WEBGPU_POSSIBLE) { const o = sel.querySelector('option[value=webgpu]'); if (o) { o.disabled = true; o.text = 'Force WebGPU (unavailable)'; } }
    paint = () => {
      if (sel.options[0]?.value === 'auto' && !r.values.includes('auto')) sel.options[0].text = choices(id)[0][1];
      sel.value = current(id);
      if (id === 'render.backend') backendWarning(row, current(id));
    };
  }
  // default = the viewer has not chosen (the tier's value, which the governor may still move); a toggle back at its tier's value is
  // at its default too
  reset.bind(row, { get: () => (settings.source(id) === 'viewer' ? settings.get(id) : null), def: null,
    eq: (v) => v === null || (r.type === 'bool' && v === settings.onTier(id, settings.tier())), set: (v) => settings.set(id, v), repaint: paint });
  const chip = () => syncReload(row, pending(), reloadTitle(id));
  settings.subscribe(id, () => { paint(); chip(); reset.sync(); });
  if (ROOM.includes(id)) for (const other of ROOM) if (other !== id) settings.subscribe(other, chip);   // they share the spare texture unit
  if (id === 'tier') for (const k of Object.keys(SETTINGS)) if (SETTINGS[k].reload) settings.subscribe(k, chip);   // the rows it moves may be out of sight
  chip();
  return row;
}

export function initVideoPanel() {
  registerXRPanel({ id: 'settings', title: 'settings · video', fields: videoFields, dispatch: videoDispatch });
  makeSection('Video', (body) => {
    if (body.dataset.init) return;
    body.dataset.init = '1';
    const reset = createResetGroup('Video');
    const cards = new Map(CARDS.map(([title]) => [title, []]));
    let cloudsRow = null;
    for (const [id, r, title] of shownRows()) {
      const row = settingRow(id, r, reset);
      if (r.showIf) {
        row.hidden = !visible(r);
        settings.subscribe(r.showIf, () => { row.hidden = !visible(r); });
      }
      cards.get(title).push(row);
      if (id === 'sky.clouds') cloudsRow = row;
    }
    body.append(...[...cards].map(([title, rows]) => sectionCard(title, ...rows).group), reset.footer());
    if (cloudsRow) decorateClouds(cloudsRow);
  }, { id: 'video', host: 'settings' });
  makeSection('Safety', (body) => {
    if (body.dataset.init) return;
    body.dataset.init = '1';
    const reset = createResetGroup('Safety');
    const utRow = checkRow(UNTRUSTED_WORDS.label, UNTRUSTED_WORDS.hint, allowUntrusted(), (on) => {
      setAllowUntrusted(on); flashHint(on ? 'External media from any site allowed' : 'Only server and trusted-host media allowed');
    });
    const utCb = utRow.querySelector('input');
    reset.bind(utRow, { get: () => allowUntrusted(), def: false, set: (v) => setAllowUntrusted(!!v), repaint: () => { utCb.checked = allowUntrusted(); } });
    const note = noteRow('Off by default: only this server and trusted media hosts load automatically.');
    note.appendChild(infoBadge(UNTRUSTED_WORDS.hint, 'External media hosts'));
    body.append(
      sectionCard('External media', utRow, note).group,
      reset.footer(),
    );
    bus.on('media:trust', () => { utCb.checked = allowUntrusted(); reset.sync(); });
  }, { id: 'safety', host: 'settings' });
  initConsentPanel();
}
