import { makeSection } from './ui.js';
import { bus } from '../base.js';
import { selectRow, colorRow, sliderRow, sectionCard } from '../edit/rows.js';
import { createResetGroup } from './settings-reset.js';
import { NAMES, NAMES_DEFAULT, namesMode, setNamesMode } from '../avatar/name-reveal.js';
import { keyLabel } from '../../../shared/input.js';

const LS = 'ew-style-tokens';
const FIELDS = [
  { key: '--panel-rgb', label: 'Panel',     kind: 'rgbTriplet', fallback: '#051414' },
  { key: '--brand',     label: 'Accent',    kind: 'hex',        fallback: '#8fe8c8' },
  { key: '--attn',      label: 'Attention', kind: 'hex',        fallback: '#ffc46b' },
  { key: '--fg',        label: 'Text',      kind: 'hex',        fallback: '#ebebe9' },
];
const FALLBACK_PANEL_A = 0.7;
const FALLBACK_XR_PANEL_A = 1;

const rootStyle = () => document.documentElement.style;
const hexToTriplet = (h) => {
  const n = parseInt(h.slice(1), 16);
  return `${(n >> 16) & 255} ${(n >> 8) & 255} ${n & 255}`;
};
const tripletToHex = (t) => {
  const p = t.trim().split(/\s+/).map(Number);
  if (p.length !== 3 || p.some((v) => !Number.isFinite(v))) return '';
  return '#' + p.map((v) => v.toString(16).padStart(2, '0')).join('');
};
const normHex = (h) => String(h || '').trim().toLowerCase();

function load() { try { return JSON.parse(localStorage.getItem(LS) || '{}'); } catch { return {}; } }
function save(o) { try { localStorage.setItem(LS, JSON.stringify(o)); } catch {} }

const defaultTokens = {};
const ALL_STYLE_KEYS = [...FIELDS.map((f) => f.key), '--panel-a', '--xr-panel-a'];
function captureDefaults() {
  if (defaultTokens._done) return;
  defaultTokens._done = true;
  // index.html's pre-paint script writes stored overrides onto documentElement.style before ES modules load;
  // strip and restore synchronously so getComputedStyle reads the stylesheet's true defaults (zero FOUC).
  const rs = rootStyle();
  const saved = ALL_STYLE_KEYS.map((k) => [k, rs.getPropertyValue(k)]);
  for (const [k, v] of saved) if (v) rs.removeProperty(k);
  try {
    const cs = getComputedStyle(document.documentElement);
    for (const f of FIELDS) {
      const raw = cs.getPropertyValue(f.key).trim();
      const hex = f.kind === 'rgbTriplet' ? tripletToHex(raw) : raw;
      defaultTokens[f.key] = /^#[0-9a-f]{6}$/i.test(hex) ? normHex(hex) : f.fallback;
    }
    const pa = parseFloat(cs.getPropertyValue('--panel-a'));
    defaultTokens['--panel-a'] = Number.isFinite(pa) ? pa : FALLBACK_PANEL_A;
    const xra = parseFloat(cs.getPropertyValue('--xr-panel-a'));
    defaultTokens['--xr-panel-a'] = Number.isFinite(xra) ? xra : FALLBACK_XR_PANEL_A;
  } finally {
    for (const [k, v] of saved) if (v) rs.setProperty(k, v);
  }
}

export function applyStyleTokens() {
  captureDefaults();
  const o = load();
  try {
    const old = parseFloat(localStorage.getItem('ew-panel-a'));
    if (old >= 0.3 && old <= 1 && o['--panel-a'] == null) { o['--panel-a'] = String(old); save(o); }
    localStorage.removeItem('ew-panel-a');
  } catch {}
  for (const [k, v] of Object.entries(o)) rootStyle().setProperty(k, v);
  bus.emit('style', { key: '*', value: null });
}

export const panelAlpha = () => {
  const v = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--panel-a'));
  return Number.isFinite(v) ? v : (defaultTokens['--panel-a'] ?? FALLBACK_PANEL_A);
};
export function setPanelAlpha(v) {
  captureDefaults();
  const def = defaultTokens['--panel-a'] ?? FALLBACK_PANEL_A;
  const o = load();
  if (v == null || Math.abs(Number(v) - def) < 0.005) {
    rootStyle().removeProperty('--panel-a');
    delete o['--panel-a'];
    save(o);
    bus.emit('style', { key: '--panel-a', value: null });
    return;
  }
  rootStyle().setProperty('--panel-a', String(v));
  o['--panel-a'] = String(v); save(o);
  bus.emit('style', { key: '--panel-a', value: String(v) });
}

const XR_PANEL_A_RANGE = [0.6, 1];
const xrPanelAlphaToken = () => {
  const v = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--xr-panel-a'));
  return Number.isFinite(v) ? v : (defaultTokens['--xr-panel-a'] ?? FALLBACK_XR_PANEL_A);
};
export function setXrPanelAlpha(v) {
  captureDefaults();
  const def = defaultTokens['--xr-panel-a'] ?? FALLBACK_XR_PANEL_A;
  const o = load();
  if (v == null) {
    rootStyle().removeProperty('--xr-panel-a');
    delete o['--xr-panel-a'];
    save(o);
    bus.emit('style', { key: '--xr-panel-a', value: null });
    return;
  }
  const n = Math.min(XR_PANEL_A_RANGE[1], Math.max(XR_PANEL_A_RANGE[0], Number(v)));
  if (!Number.isFinite(n)) return;
  if (Math.abs(n - def) < 0.005) {
    rootStyle().removeProperty('--xr-panel-a');
    delete o['--xr-panel-a'];
    save(o);
    bus.emit('style', { key: '--xr-panel-a', value: null });
    return;
  }
  rootStyle().setProperty('--xr-panel-a', String(n));
  o['--xr-panel-a'] = String(n); save(o);
  bus.emit('style', { key: '--xr-panel-a', value: String(n) });
}

let repaintAll = null;
bus.on('style', () => { repaintAll?.(); });

function currentHex(f) {
  const v = getComputedStyle(document.documentElement).getPropertyValue(f.key).trim();
  const hex = f.kind === 'rgbTriplet' ? tripletToHex(v) : v;
  return /^#[0-9a-f]{6}$/i.test(hex) ? normHex(hex) : (defaultTokens[f.key] ?? f.fallback);
}

function setColorToken(f, hex) {
  captureDefaults();
  const def = defaultTokens[f.key] ?? f.fallback;
  const o = load();
  if (!hex || normHex(hex) === def) {
    rootStyle().removeProperty(f.key);
    delete o[f.key];
    save(o);
    bus.emit('style', { key: f.key, value: null });
    return;
  }
  const v = f.kind === 'rgbTriplet' ? hexToTriplet(hex) : hex;
  rootStyle().setProperty(f.key, v);
  o[f.key] = v; save(o);
  bus.emit('style', { key: f.key, value: v });
}

export function initStylePanel() {
  applyStyleTokens();
  makeSection('Display', (body) => {
    if (body.dataset.init) { repaintAll?.(); return; }
    body.dataset.init = '1';
    body.innerHTML = '';
    const reset = createResetGroup('Display');
    const swatches = [];
    const colorRows = [];
    for (const f of FIELDS) {
      const { row, input } = colorRow(f.label, currentHex(f), (hex) => setColorToken(f, hex));
      swatches.push([f, input]);
      reset.bind(row, {
        get: () => currentHex(f),
        def: () => defaultTokens[f.key] ?? f.fallback,
        eq: (a, b) => normHex(a) === normHex(b),
        set: (hex) => setColorToken(f, hex),
        repaint: () => { input.value = currentHex(f); },
      });
      colorRows.push(row);
    }
    const vis = sliderRow('Desktop opacity', {
      min: 0.3, max: 1, step: 0.02, value: panelAlpha(), vW: '34px',
      hint: 'Desktop panel transparency. Lower lets the world show through.',
      fmt: (v) => Number(v).toFixed(2),
      onInput: (v) => { setPanelAlpha(v); return v; },
    });
    const xrVis = sliderRow('VR opacity', {
      min: XR_PANEL_A_RANGE[0], max: XR_PANEL_A_RANGE[1], step: 0.02, value: xrPanelAlphaToken(), vW: '34px',
      hint: 'Headset panel opacity (1 is solid).',
      fmt: (v) => Number(v).toFixed(2),
      onInput: (v) => { setXrPanelAlpha(v); return v; },
    });
    const repaintDial = (d, v) => { d.input.value = String(v); d.out.textContent = Number(v).toFixed(2); };
    reset.bind(vis.row, {
      get: () => panelAlpha(),
      def: () => defaultTokens['--panel-a'] ?? FALLBACK_PANEL_A,
      eq: (a, b) => Math.abs(a - b) < 0.005,
      set: (v) => setPanelAlpha(v),
      repaint: () => repaintDial(vis, panelAlpha()),
    });
    reset.bind(xrVis.row, {
      get: () => xrPanelAlphaToken(),
      def: () => defaultTokens['--xr-panel-a'] ?? FALLBACK_XR_PANEL_A,
      eq: (a, b) => Math.abs(a - b) < 0.005,
      set: (v) => setXrPanelAlpha(v),
      repaint: () => repaintDial(xrVis, xrPanelAlphaToken()),
    });

    const { row: names, select: namesSel } = selectRow('Show names', Object.entries(NAMES), namesMode(), (v) => { setNamesMode(v); reset.sync(); }, { ariaLabel: 'Show names',
      hint: `Names over people. Always, and when looking at someone: up to 60 m away. In range: up to 30 m. Hold ${keyLabel('key:names')} to see everybody's for a moment. Walls hide names.` });
    names.id = 'style-names';
    reset.bind(names, {
      get: () => namesMode(),
      def: NAMES_DEFAULT,
      set: (v) => setNamesMode(v),
      repaint: () => { namesSel.value = namesMode(); },
    });
    body.append(
      sectionCard('Colors', ...colorRows).group,
      sectionCard('Opacity', vis.row, xrVis.row).group,
      sectionCard('Nameplates', names).group,
      reset.footer(),
    );

    repaintAll = () => {
      for (const [f, inp] of swatches) inp.value = currentHex(f);
      repaintDial(vis, panelAlpha());
      repaintDial(xrVis, xrPanelAlphaToken());
      namesSel.value = namesMode();
      reset.sync();
    };
  }, { id: 'style', host: 'settings', keywords: ['style', 'colors', 'names', 'nameplates'] });
}
