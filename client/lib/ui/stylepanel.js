import { makeSection } from './ui.js';
import { bus } from '../base.js';
import { checkRow } from '../edit/rows.js';
import { alwaysNames, setAlwaysNames } from '../avatar/namereveal.js';

const LS = 'ew-style-tokens';
const FIELDS = [
  { key: '--panel-rgb', label: 'panel',     kind: 'rgbTriplet' },
  { key: '--brand',     label: 'accent',    kind: 'hex' },
  { key: '--attn',      label: 'attention', kind: 'hex' },
  { key: '--fg',        label: 'text',      kind: 'hex' },
];

const rootStyle = () => document.documentElement.style;
const hexToTriplet = (h) => {
  const n = parseInt(h.slice(1), 16);
  return `${(n >> 16) & 255} ${(n >> 8) & 255} ${n & 255}`;
};
const tripletToHex = (t) => {
  const p = t.trim().split(/\s+/).map(Number);
  return '#' + p.map((v) => v.toString(16).padStart(2, '0')).join('');
};

function load() { try { return JSON.parse(localStorage.getItem(LS) || '{}'); } catch { return {}; } }
function save(o) { try { localStorage.setItem(LS, JSON.stringify(o)); } catch {} }

export function applyStyleTokens() {
  const o = load();
  try {
    const old = parseFloat(localStorage.getItem('ew-panel-a'));
    if (old >= 0.3 && old <= 1 && o['--panel-a'] == null) { o['--panel-a'] = String(old); save(o); }
    localStorage.removeItem('ew-panel-a');
  } catch {}
  for (const [k, v] of Object.entries(o)) rootStyle().setProperty(k, v);
  bus.emit('style', { key: '*', value: null });
}

export const panelAlpha = () => parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--panel-a'));
export function setPanelAlpha(v) {
  rootStyle().setProperty('--panel-a', String(v));
  const o = load(); o['--panel-a'] = String(v); save(o);
  bus.emit('style', { key: '--panel-a', value: String(v) });
}

const XR_PANEL_A_RANGE = [0.6, 1];
const xrPanelAlphaToken = () => {
  const v = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--xr-panel-a'));
  return Number.isFinite(v) ? v : 1;
};
export function setXrPanelAlpha(v) {
  const n = Math.min(XR_PANEL_A_RANGE[1], Math.max(XR_PANEL_A_RANGE[0], Number(v)));
  if (!Number.isFinite(n)) return;
  rootStyle().setProperty('--xr-panel-a', String(n));
  const o = load(); o['--xr-panel-a'] = String(n); save(o);
  bus.emit('style', { key: '--xr-panel-a', value: String(n) });
}

let repaintDials = null;
bus.on('style', (e) => { if (e?.key === '--xr-panel-a' || e?.key === '--panel-a' || e?.key === '*') repaintDials?.(); });

function currentHex(f) {
  const v = getComputedStyle(document.documentElement).getPropertyValue(f.key).trim();
  return f.kind === 'rgbTriplet' ? tripletToHex(v) : v;
}

export function initStylePanel() {
  applyStyleTokens();
  makeSection('🎨 style', (body) => {
    body.innerHTML = '';
    for (const f of FIELDS) {
      const row = document.createElement('label');
      row.className = 'row';
      row.style.cssText = 'display:flex;align-items:center;gap:10px;';
      const sw = document.createElement('input');
      sw.type = 'color';
      sw.value = currentHex(f);
      sw.oninput = () => {
        const v = f.kind === 'rgbTriplet' ? hexToTriplet(sw.value) : sw.value;
        rootStyle().setProperty(f.key, v);
        bus.emit('style', { key: f.key, value: v });
        const o = load(); o[f.key] = v; save(o);
      };
      const name = document.createElement('span');
      name.textContent = f.label;
      row.append(sw, name);
      body.appendChild(row);
    }
    const dial = (label, title, min, max, get, set) => {
      const row = document.createElement('label');
      row.className = 'row'; row.title = title;
      const nm = document.createElement('span');
      nm.className = 'nm'; nm.textContent = label;
      const input = document.createElement('input');
      input.type = 'range'; input.min = min; input.max = max; input.step = 0.02;
      input.value = get();
      const val = document.createElement('span');
      val.className = 'v'; val.textContent = Number(input.value).toFixed(2);
      input.oninput = () => { set(input.value); val.textContent = Number(input.value).toFixed(2); };
      row.append(nm, input, val);
      body.appendChild(row);
      return { repaint: () => { input.value = get(); val.textContent = Number(input.value).toFixed(2); } };
    };
    const vis = dial('desktop panel opacity', 'the desktop panels\' glass: lower lets the world show through. VR panels have their own dial below.',
      0.3, 1, panelAlpha, setPanelAlpha);
    const xrVis = dial('VR panel opacity', 'the panels in a headset: 1 is solid (the default); lower lets the world show through behind the text.',
      ...XR_PANEL_A_RANGE, xrPanelAlphaToken, setXrPanelAlpha);
    repaintDials = () => { vis.repaint(); xrVis.repaint(); };

    const names = checkRow('always show names', () => alwaysNames(), (on) => setAlwaysNames(!!on));
    names.id = 'style-always-names';
    names.title = 'every name within range shows, through walls, all the time — what holding N does for a moment';
    body.appendChild(names);

    const reset = document.createElement('button');
    reset.textContent = 'reset to defaults';
    reset.style.cssText = 'margin-top:6px;';
    reset.onclick = () => {
      for (const f of FIELDS) rootStyle().removeProperty(f.key);
      rootStyle().removeProperty('--panel-a');
      rootStyle().removeProperty('--xr-panel-a');
      save({});
      const inputs = reset.parentElement.querySelectorAll('input[type=color]');
      FIELDS.forEach((f, i) => { inputs[i].value = currentHex(f); });
      vis.repaint(); xrVis.repaint();
      bus.emit('style', { key: '*', value: null });
    };
    body.appendChild(reset);
  }, { id: 'style', host: 'settings' });
}
