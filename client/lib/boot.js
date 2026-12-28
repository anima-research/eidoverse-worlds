import { bus, CONFIG } from './base.js';
import { escapeHtml } from './ui/markup.js';
import { announce } from './ui/announce.js';
import { focusWorld } from './ui/keys-focus.js';
import { keyLabel, moveLabel, isMac, FIXED_KEYS } from '../../shared/input.js';
let loadingItems = () => [];
let bootBytes = () => ({ done: 0, total: 0 });
export function setBootAssets({ items, bytes }) {
  if (items) loadingItems = items;
  if (bytes) bootBytes = bytes;
}

const PHASES = [
  { key: 'engine', label: 'waking the engine', weight: 14 },
  { key: 'connect', label: 'finding the world', weight: 6 },
  { key: 'world', label: 'folding the world log', weight: 40 },
  { key: 'body', label: 'assembling your body', weight: 40 },
];

const state = new Map(PHASES.map((p) => [p.key, 0]));
let el = null, bar = null, phaseEl = null, detailEl = null, tipEl = null;
let done = false;
let startedAt = performance.now();
const marks = {};
let waiting = '';     // a full world's words (waitBoot): the splash says them until the join gets in
let ceiling = null;
const armCeiling = () => { clearTimeout(ceiling); ceiling = setTimeout(() => finishBoot('timeout'), 45000); };

export function markPhase(key, value = 1) {
  if (done) return;
  if (key === 'connect') waitBoot('');
  const prev = state.get(key) ?? 0;
  if (value <= prev) return;
  state.set(key, Math.min(1, value));
  if (value >= 1 && !marks[key]) marks[key] = Math.round(performance.now() - startedAt);
  paint();
}

function progress() {
  let got = 0, total = 0;
  for (const p of PHASES) { total += p.weight; got += p.weight * (state.get(p.key) ?? 0); }
  return got / total;
}

function currentLabel() {
  for (const p of PHASES) if ((state.get(p.key) ?? 0) < 1) return p.label;
  return 'stepping in';
}

const firstSeen = new Map();
const SHOW_AFTER_MS = 2000, MAX_ITEMS = 1;
function paintItems() {
  if (!itemsEl || done) return;
  const now = performance.now();
  const items = loadingItems();
  const seen = new Set();
  for (const it of items) { const k = it.label; seen.add(k); if (!firstSeen.has(k)) firstSeen.set(k, now); }
  for (const k of firstSeen.keys()) if (!seen.has(k)) firstSeen.delete(k);
  const shown = items
    .filter((it) => now - (firstSeen.get(it.label) ?? now) > SHOW_AFTER_MS)
    .sort((a, b) => ((b.total || 0) - b.done) - ((a.total || 0) - a.done))
    .slice(0, MAX_ITEMS);
  itemsEl.innerHTML = shown.map((it) => `<div class="sp-load"><span class="sp-load-name">${escapeHtml(prettyLabel(it.label))}</span><span class="sp-load-bytes">${it.total > 0 ? `${(it.done / 1048576).toFixed(1)} / ${(it.total / 1048576).toFixed(1)} MB` : it.done > 0 ? `${(it.done / 1048576).toFixed(1)} MB…` : ''}</span></div>`).join('');
}
const prettyLabel = (l) => String(l).split('/').pop().replace(/\.(vrm|glb|gltf|png|jpg|ktx2|json|g|gl)(\?.*)?$/i, '').replace(/[_-]+/g, ' ');

const PEG_D = 88 - 8 + 0.5;
function pegEase(p) { const k = 0.35; return (1 - k) * p + k * (1 - Math.pow(1 - p, 3)); }
const pegOffset = (p) => -PEG_D * (1 - pegEase(Math.min(1, Math.max(0, p))));
/** At p ≥ 1 the transform and clip are REMOVED, not zeroed: a no-op clip still re-antialiases the skin edge. */
export function paintPeg(p, root = document.getElementById('splash')) {
  const peg = root?.querySelector('.sp-peg'); if (!peg) return;
  const world = peg.parentNode;
  if (p >= 1) {
    peg.style.transform = '';
    const drop = () => { if (peg.style.transform === '') world.removeAttribute?.('clip-path'); };
    if (globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches) drop(); else setTimeout(drop, 350);
  } else {
    world.setAttribute?.('clip-path', 'url(#sp-sphere)');
    peg.style.transform = `translateX(${pegOffset(p).toFixed(3)}px)`;
  }
}

// how loading sounds: its start, a word every quarter minute it takes, and arriving; the byte counts are only shown
let spokeAt = 0;
const SPEAK_EVERY_MS = 15_000;
function paint() {
  if (!el || done) return;
  paintItems();
  const p = progress();
  paintPeg(p, el);
  const pct = Math.floor(p * 100);
  bar.style.width = `${pct}%`;
  phaseEl.textContent = waiting || currentLabel();
  if (performance.now() - spokeAt > SPEAK_EVERY_MS) { spokeAt = performance.now(); announce(`Still loading: ${phaseEl.textContent}.`); }
  const b = bootBytes();
  const shownTotal = Math.max(b.total, b.done);
  detailEl.textContent = b.total > 0
    ? `${(b.done / 1048576).toFixed(1)} / ${(shownTotal / 1048576).toFixed(1)} MB`
    : '';
}

const k = (id) => keyLabel(id, { mac: isMac });
const ALL_TIPS = [
  ['@', "Say someone's name in chat and they're told. Type <b>@</b> to pick it from a list.", true],
  ['/', 'Type <b>/</b> in chat for commands. Everything said in a world is public: everyone here hears it.', true],
  [k('panel:edit'), `<b>${k('panel:edit')}</b> toggles builder mode. Off by default, so looking around never moves anything.`, false],
  ['↕', `In builder mode, click anything placed to select it — drag to move, <b>E</b> then the ring to turn, <b>${k('edit:undo')}</b> to undo. <b>Q</b>/<b>E</b> turn a model you are placing.`, false],
  ['∃', 'The <b>∃</b> menu has Panels, Unstuck, Respawn, Lite client, Help, and account sign-in.', true],
  [k('body:sit'), `Press <b>${k('body:sit')}</b> next to a seat socket to sit on it, or anywhere else to sit on the floor. <b>${k('body:lie')}</b> lies down.`, false],
  [k('voice:mic'), `<b>${k('voice:mic')}</b> turns your mic on and off (with push-to-talk on in Audio, hold it to talk). Your body should wake up silent — the mic is off until you say so.`, false],
  ['1', `Number keys play the bar's gestures, in its order (sit/stand/lie are ${k('body:sit')} and ${k('body:lie')}). The bar shows which is which.`, false],
  [k('panel:hide'), `<b>${k('panel:hide')}</b> hides every open panel and brings back exactly what you had. <b>F11</b> is full screen; <b>${FIXED_KEYS.esc}</b> leaves it.`, false],
  ['●', 'Click your portrait in the profile to set present, away or busy. Everyone here sees it beside your name.', true],
  [k('key:photo'), `<b>${k('key:photo')}</b> is photo mode: free camera, <b>${k('key:hidehud')}</b> hides the HUD (<b>${k('cancel')}</b> brings it back), <b>${k('key:screenshot')}</b> saves the shot.`, false],
  ['▦', 'Every panel moves and resizes. Where you put them is remembered.', true],
];
const TIPS = globalThis.matchMedia?.('(pointer: coarse)').matches ? ALL_TIPS.filter((t) => t[2]) : ALL_TIPS;
let tipIdx = Math.floor(Math.random() * TIPS.length);
let tipTimer = null;
let itemsEl = null, itemsTimer = null;
function rotateTip() {
  if (!tipEl) return;
  tipIdx = (tipIdx + 1) % TIPS.length;
  const [k, text] = TIPS[tipIdx];
  tipEl.innerHTML = `<span class="tipk">${k}</span><span>${text}</span>`;
}

export function initBoot({ world, name }) {
  el = document.getElementById('splash');
  if (!el) return;
  bar = el.querySelector('.sp-bar-fill');
  startRays(el);
  phaseEl = el.querySelector('.sp-phase');
  detailEl = el.querySelector('.sp-detail');
  itemsEl = el.querySelector('.sp-items');
  const WHY = {
    'vr-webgl': 'restarted on WebGL 2 for VR — this browser can\'t present VR from WebGPU yet (Video settings › renderer)',
    'vr': 'restarted in VR mode',
  }[CONFIG.params.get('why')];
  if (WHY) { const w = document.createElement('div'); w.className = 'sp-why'; w.textContent = WHY; el.querySelector('.sp-status')?.after(w); }
  bus.on('loading', paintItems);
  itemsTimer = setInterval(paintItems, 500);
  tipEl = el.querySelector('.sp-tip');
  el.querySelector('.sp-world').textContent = world;
  el.querySelector('.sp-name').textContent = name;
  bus.on('renaming', (r) => { el.querySelector('.sp-name').textContent = r.name; });
  startedAt = performance.now();
  spokeAt = startedAt; announce(`Loading ${world}.`);

  rotateTip();
  tipTimer = setInterval(rotateTip, 5200);

  markPhase('engine', 1);
  marks.engine = Math.round(performance.now());

  bus.on('loading', paint);

  const skip = el.querySelector('.sp-skip');
  skip.onclick = () => finishBoot('skipped');
  setTimeout(() => { if (!done) skip.classList.add('show'); }, 4000);
  armCeiling();

  paint();
}

const HOLD_S = Number(CONFIG.params.get('holdsplash')) || 0;
let hideTimer = null;
export function finishBoot(reason = 'ready') {
  if (done || !el) return;
  if (HOLD_S > 0) {
    const left = HOLD_S * 1000 - (performance.now() - startedAt);
    if (left > 0) { if (phaseEl) phaseEl.textContent = `holding the splash for a look · ${Math.ceil(left / 1000)}s`; setTimeout(() => finishBoot(reason), Math.min(left, 1000)); return; }
  }
  done = true;
  disarmTripwire();
  clearInterval(tipTimer);
  clearInterval(itemsTimer);
  if (itemsEl) itemsEl.innerHTML = '';
  bar.style.width = '100%';
  paintPeg(1, el);
  phaseEl.textContent = 'welcome';
  el.classList.add('gone');
  stopRays();
  hideTimer = setTimeout(() => { el.style.display = 'none'; }, 620);
  const total = Math.round(performance.now() - startedAt);
  announce(reason === 'lite' ? `You're in ${CONFIG.world}: chat and who's here.` : `You're in ${CONFIG.world}. ${moveLabel().keys} to walk. ${k('panel:chat')} opens chat, and Tab from there reaches the buttons.`, { sure: true });
  if (document.activeElement === document.body) focusWorld();
  console.log(`[boot] ready in ${total}ms (${reason})`, marks);
  bus.emit('booted', { ms: total, reason, marks });
  releaseBoot?.();
}

/** A refused join (close 4005 and kin) keeps the splash up in the server's words; nothing lifts it, a reload returns. */
export function refuseBoot(text) {
  const root = el ?? document.getElementById('splash');
  if (!root) return;
  el = root;
  done = true;
  clearTimeout(hideTimer);
  clearInterval(tipTimer);
  clearInterval(itemsTimer);
  stopRays();
  root.classList.remove('gone');
  root.style.display = '';
  root.classList.add('refused');
  const phase = root.querySelector('.sp-phase');
  if (phase) { phase.textContent = String(text ?? ''); phase.setAttribute('role', 'alert'); }
  const detail = root.querySelector('.sp-detail');
  if (detail) detail.textContent = '';
  const sub = root.querySelector('.sp-sub');
  if (sub) sub.textContent = "couldn't step in";
}

/** A full world: its words hold the splash (no ceiling, no "go in anyway") until waitBoot('') ends the wait: a join got in, or the connection was lost. */
export function waitBoot(text) {
  if (!el || done) return false;
  if (text === waiting) return true;
  waiting = text;
  el.classList.toggle('waiting', !!waiting);
  phaseEl.setAttribute('role', 'status');
  if (waiting) clearTimeout(ceiling); else armCeiling();
  paint();
  return true;
}

const DWELL_MS = 60000;
function disarmTripwire() {
  if (globalThis.__ewLite) return;
  const key = globalThis.__ewTripKey?.(new URLSearchParams(location.search)) ?? 'ew-boot-attempt';
  // once dwell completes, disarm permanently (pageshow checks __ewTripDisarmed so bfcache won't re-arm)
  setTimeout(() => {
    globalThis.__ewTripDisarmed = true;
    if (typeof globalThis.__ewTripDisarm === 'function') {
      globalThis.__ewTripDisarm();
      return;
    }
    try {
      localStorage.removeItem(key);
      localStorage.removeItem(globalThis.__ewRetryKey?.(new URLSearchParams(location.search)) ?? 'ew-boot-retried');
    } catch { }
  }, DWELL_MS);
}

export const bootDone = () => done;

let releaseBoot;
const bootGate = new Promise((res) => { releaseBoot = res; });
const BOOT_GATE_MAX = 12000;
export const whenBooted = () => (done
  ? Promise.resolve()
  : Promise.race([bootGate, new Promise((r) => setTimeout(r, BOOT_GATE_MAX))]));
bus.on('booted', () => releaseBoot?.());

let raysWorker = null, raysResize = null;
export function startRays(el) {
  const cv = el.querySelector('.sp-rays');
  if (!cv || typeof OffscreenCanvas === 'undefined' || !cv.transferControlToOffscreen) return;
  if (CONFIG.params.get('rays') === '0') return;
  stopRays();
  try {
    const calm = matchMedia('(prefers-reduced-motion: reduce)').matches ? 0.3 : 1;
    cv.width = cv.clientWidth; cv.height = cv.clientHeight;
    const off = cv.transferControlToOffscreen();
    raysWorker = new Worker(new URL('./splash-rays.worker.js', import.meta.url), { type: 'module' });
    raysWorker.onmessage = (e) => {
      const t = e.data?.type;
      if (t === 'ready') { globalThis.__raysAck = true; return; }
      if (t === 'nogl') { globalThis.__raysNoGl = true; cv.style.display = 'none'; stopRays(); }
    };
    raysWorker.postMessage({ type: 'init', canvas: off, calm }, [off]);
    raysResize = () => raysWorker?.postMessage({ type: 'size', w: cv.clientWidth, h: cv.clientHeight });
    addEventListener('resize', raysResize);
    globalThis.__raysWorker = raysWorker;
    globalThis.__raysStarted = true;
  } catch { cv.style.display = 'none'; stopRays(); }
}
export function stopRays() {
  const w = raysWorker;
  raysWorker = null;
  if (raysResize) { removeEventListener('resize', raysResize); raysResize = null; }
  if (globalThis.__raysWorker) globalThis.__raysWorker = null;
  if (w) { try { w.postMessage({ type: 'stop' }); } catch { } }
}
export const raysActive = () => raysWorker !== null;
