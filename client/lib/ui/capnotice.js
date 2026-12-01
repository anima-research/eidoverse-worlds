// capnotice — the notices that are true of this whole visit (a reduced backend, a GPU that reset under us, a sky that
// had to simplify) as CHIPS on the status strip (statuschips.js) beside the ∃'s mic/ear glyphs, not a card over the
// world. A chip stays for the visit; a click opens its full text with "got it" (folds it) and "don't show again"
// (gone for good). At rest a chip covers nothing, so it needs no auto-dismiss.
import { backendName } from '../core.js';
import { bus } from '../base.js';
import { takeGpuRecovered, recentGpuLosses } from '../render/gpulost.js';
import { statusChip, clearStatusChip } from './statuschips.js';
import { net } from '../net.js';
import { isOwner } from '../../../shared/protocol/roles.js';
import { shaderBudgetState } from '../realize/shaderbudget.js';

const LS = 'ew-capnotice-dismissed';
export const WEBGL = {
  label: 'WebGL 2',
  title: 'Running on WebGL 2',
  body: 'This browser is using its WebGL 2 backend instead of WebGPU — usually a phone, an older browser, or VR on a browser without WebGPU flags. ' +
        'The world may render a little differently. Chrome or Edge 113+, or Firefox with WebGPU enabled, get the full version.',
};

function dismissed() { try { return new Set(JSON.parse(localStorage.getItem(LS) || '[]')); } catch { return new Set(); } }

// the one notice that can't be silenced for good: the page stopped reloading and draws nothing, so a
// remembered 'don't show again' would leave it black and unexplained. It also opens itself, for the same reason.
const ESSENTIAL = new Set(['gpu-stop']);

// `as`: the key "don't show again" remembers, when it isn't the chip's own (one chip, two kinds of news: the sky's own
// fallbacks, and the shader limit's, which a dismissal of the sky's must not hide)
function show(key, { level = 'attn', label, title, body, as = key }) {
  if (dismissed().has(as) && !ESSENTIAL.has(key)) { clearStatusChip(key); return; }
  const actions = [{ label: 'got it' }];
  if (!ESSENTIAL.has(key)) {
    actions.push({ label: 'don’t show again', clear: true, run: () => {
      const seen = dismissed(); seen.add(as);
      try { localStorage.setItem(LS, JSON.stringify([...seen])); } catch {}
    } });
  }
  statusChip({ id: key, level, label, title, body, actions, open: ESSENTIAL.has(key) });
}

const times = (n) => (n > 1 ? ` ×${n}` : '');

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
    clearStatusChip('gpu-recovered');   // one chip for the GPU: the newer, worse news replaces it
    const n = recentGpuLosses();
    show('gpu-stop', { level: 'err', label: `graphics lost${times(n)}`, title: 'Graphics lost again',
      body: `The GPU reset again (${rule ?? 'twice in two minutes'}), so the page stopped reloading on its own. Reload when you are ready, ideally with lower sky or render quality.` });
  });
  // ONE chip for "this visit is drawn more simply than the world asks": the sky's own fallbacks, shaders refused over the
  // world's shader budget (WebGL: realize/shaderbudget.js), and a world whose owner raised that budget (Rab, 12-01: no
  // chip creep). The sky's newest message, then the shader lines.
  let skyMsg = null, budget = shaderBudgetState();
  const paintGraphics = () => {
    const b = budget, plain = b ? b.refused - b.sky : 0, raised = !!b && b.worldKB != null && b.worldKB > b.defaultKB;
    // the sky's own words, or (its event fired before this chip loaded) a line from the budget's record. Never advice to
    // raise the limit: the sky is the engine's own, and a raise is what brings the freeze back
    const sky = skyMsg ?? (b?.sky ? (b.source === 'param' ? `The sky is drawn more simply on this visit. Its shader is over this page's WebGL limit of ${b.skyKB} KB per shader, set with ?shaderkb.`
      : b.skyKB < b.defaultKB ? `The sky is drawn more simply on this visit. Its shader is over this world's WebGL limit of ${b.skyKB} KB per shader.`
      : `The sky is drawn more simply on this visit. The engine's own sky shader is over the WebGL limit of ${b.skyKB} KB per shader.`) : null);
    // nothing left to say (a raised limit lowered again, say): the chip goes
    if (!sky && !plain && !raised) { clearStatusChip('sky'); return; }
    const lines = [sky];
    // the limit they were refused under: a later raise doesn't redraw them
    if (plain) lines.push(`${plain === 1 ? 'One shader here is' : `${plain} shaders here are`} too big for this world's WebGL limit of ${b.plainKB} KB per shader, so the things that use ${plain === 1 ? 'it' : 'them'} are drawn more simply. WebGPU has no such limit.`);
    if (raised) lines.push(`This world's owner raised its shader limit to ${b.worldKB} KB (the default is ${b.defaultKB} KB). On WebGL, a large shader can still pause this browser while it compiles.`
      + (b.source === 'safe' ? ` This visit uses ${b.defaultKB} KB instead, because the last graphics reset happened while a large shader was compiling.` : ''));
    // the owner's remedy: the page's own ?shaderkb overrides the world's number, so then that is the thing to say
    if (plain && b.source === 'param') lines.push('This page sets its own shader limit with ?shaderkb, which overrides the world\'s.');
    else if (plain && net.myRights && isOwner(net.myRights)) lines.push('A smaller shader fits. You can raise the limit in World Settings › World › Capacity; it applies after a reload, and a larger shader can freeze WebGL visitors\' browsers while it compiles.');
    const label = plain ? 'graphics simplified' : sky ? 'sky simplified' : 'shader limit raised';
    show('sky', { label, title: label[0].toUpperCase() + label.slice(1), body: lines.filter(Boolean).join(' '), as: plain || raised ? 'shader-limit' : 'sky' });
  };
  bus.on('your-rights', () => paintGraphics());   // the owner's line follows the rights, which can arrive after a refusal
  bus.on('sky-degraded', ({ msg } = {}) => { if (msg) { skyMsg = msg; paintGraphics(); } });
  bus.on('shaderbudget', (b) => { budget = b; paintGraphics(); });
  paintGraphics();
}
