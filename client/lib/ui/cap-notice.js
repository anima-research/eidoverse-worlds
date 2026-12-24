import { backendName } from '../core.js';
import { bus } from '../base.js';
import { takeGpuRecovered, recentGpuLosses } from '../render/gpu-lost.js';
import { statusChip, clearStatusChip } from './status-chips.js';
import { shaderBudgetState } from '../realize/shader-budget.js';
import { graphicsNotice, reportSimplified, clearSimplified, simplifiedCuts, onSimplifiedChange } from './graphics-notice.js';

const LS = 'ew-capnotice-dismissed';
export const WEBGL = {
  label: 'WebGL 2',
  title: 'Running on WebGL 2',
  body: 'This browser is using its WebGL 2 backend instead of WebGPU — usually a phone, an older browser, or VR on a browser without WebGPU flags. ' +
        'The world may render a little differently. Chrome or Edge 113+, or Firefox with WebGPU enabled, get the full version.',
};

function dismissed() { try { return new Set(JSON.parse(localStorage.getItem(LS) || '[]')); } catch { return new Set(); } }

const ESSENTIAL = new Set(['gpu-stop']);

function show(key, { level = 'attn', label, title, body = '', lines, dismissAs = [key] }) {
  if (dismissAs.every((k) => dismissed().has(k)) && !ESSENTIAL.has(key)) return;
  const actions = [{ label: 'got it' }];
  if (!ESSENTIAL.has(key)) {
    actions.push({ label: 'don’t show again', clear: true, run: () => {
      const seen = dismissed(); for (const k of dismissAs) seen.add(k);
      try { localStorage.setItem(LS, JSON.stringify([...seen])); } catch {}
    } });
  }
  statusChip({ id: key, level, label, title, body, lines, actions, open: ESSENTIAL.has(key) });
}

const times = (n) => (n > 1 ? ` ×${n}` : '');

function syncBudgetCuts(b) {
  if (!b) { clearSimplified('budget-materials'); clearSimplified('budget-sky'); return; }
  const plain = b.refused - b.sky;
  if (plain > 0) reportSimplified('budget-materials', { what: plain === 1 ? 'a material' : 'some materials', why: 'shader over this device’s limit' });
  else clearSimplified('budget-materials');
  if (b.sky > 0 && !simplifiedCuts().some((c) => c.id.startsWith('sky-'))) {
    reportSimplified('budget-sky', { what: 'sky', why: 'shader over this device’s limit' });
  } else if (!b.sky) {
    clearSimplified('budget-sky');
  }
}

export function initCapNotice() {
  if (backendName() === 'webgl') show('webgl', WEBGL);
  const lost = takeGpuRecovered();
  if (lost) {
    const n = recentGpuLosses();
    show('gpu-recovered', { level: 'err', label: `graphics reset${times(n)}`, title: 'Graphics reset',
      body: `Your GPU dropped this page's graphics (${lost}), so it reloaded you back into the world` +
        `${n > 1 ? ` — ${n} times in the last 15 minutes` : ''}. If it keeps happening, lower the sky or render quality in video settings.` });
  }
  bus.on('gpu-lost-stop', ({ rule } = {}) => {
    clearStatusChip('gpu-recovered');
    const n = recentGpuLosses();
    show('gpu-stop', { level: 'err', label: `graphics lost${times(n)}`, title: 'Graphics lost again',
      body: `The GPU reset again (${rule ?? 'twice in two minutes'}), so the page stopped reloading on its own. Reload when you are ready, ideally with lower sky or render quality.` });
  });
  const paintSimplified = () => {
    const n = graphicsNotice({ dismissed: dismissed() });
    if (n) show('simplified', n); else clearStatusChip('simplified');
  };
  onSimplifiedChange(paintSimplified);
  bus.on('sky-degraded', ({ msg, cut } = {}) => {
    if (cut?.id) {
      clearSimplified('budget-sky');
      reportSimplified(cut.id, { what: cut.what, why: cut.why });
    } else if (msg) {
      clearSimplified('budget-sky');
      reportSimplified('sky-fallback', { what: 'sky', why: 'simpler path on this device' });
    }
  });
  bus.on('shader-budget', (b) => syncBudgetCuts(b));
  syncBudgetCuts(shaderBudgetState());
  paintSimplified();
}
