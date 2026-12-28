import { bus } from '../base.js';
import { commandIs } from '../../../shared/input.js';
import { focusedControl } from './keys-focus.js';

const LS = (id) => `ew-frame-${id}`;

const LAYOUT_VERSION = '2026-09-12-chrome-clearance';
const LAYOUT_VER_KEY = 'ew-frame-layout-ver';
(() => {
  try {
    if (localStorage.getItem(LAYOUT_VER_KEY) === LAYOUT_VERSION) return;
    for (let i = localStorage.length - 1; i >= 0; i--) {
      const k = localStorage.key(i);
      if (k && k.startsWith('ew-frame-') && k !== LAYOUT_VER_KEY) localStorage.removeItem(k);
    }
    localStorage.setItem(LAYOUT_VER_KEY, LAYOUT_VERSION);
  } catch { }
})();

const frames = new Map();

const _resizables = [];
const _BAND = 4, _REACH = 6;
const _CORNER = 15;
/** A frame element's resize floors, {minW, minH}, or null when it is not resizable or the layout is locked — VR's
 *  panel resize (dom-quad.js) asks here, so a headset resizes exactly the frames the mouse can. */
export function frameResizeInfo(root) {
  if (locked) return null;
  const f = _resizables.find((r) => r.root === root);
  return f ? { minW: f.minW, minH: f.minH } : null;
}
/** Would the edge-resize hit-tester claim this point? (for main-menu.js's
 *  arrange-exit guard — the grab band extends _REACH px OUTSIDE frames) */
export function resizeZoneAt(x, y) {
  const fake = { clientX: x, clientY: y };
  for (const f of _resizables) {
    if (f.root.style.display === 'none' || !f.active()) continue;
    if (_zoneFor(f, fake)) return true;
  }
  return false;
}
const _CURSORS = { n: 'ns-resize', s: 'ns-resize', e: 'ew-resize', w: 'ew-resize',
  ne: 'nesw-resize', sw: 'nesw-resize', nw: 'nwse-resize', se: 'nwse-resize' };
function _zoneFor(f, e) {
  const r = f.root.getBoundingClientRect();
  const nx = e.clientX - r.left, ny = e.clientY - r.top;
  if (nx < -_REACH || ny < -_REACH || nx > r.width + _REACH || ny > r.height + _REACH) return '';
  const nearW = nx <= _CORNER, nearE = nx >= r.width - _CORNER;
  const nearN = ny <= _CORNER, nearS = ny >= r.height - _CORNER;
  if (nearN && nearW) return 'nw';
  if (nearN && nearE) return 'ne';
  if (nearS && nearW) return 'sw';
  if (nearS && nearE) return 'se';
  let z = '';
  if (ny < _BAND) z += 'n'; else if (ny > r.height - _BAND) z += 's';
  if (nx < _BAND) z += 'w'; else if (nx > r.width - _BAND) z += 'e';
  return z;
}
function _contentClaims(e) {
  // whatever really sits under the pointer: a scrollbar strip, a button, an input — interactive content beats the
  // grab; bare frame chrome does not. Walk Element, not HTMLElement: over a glyph button the topmost thing is its SVG
  // <path> (test/client/frames-resize-test.ts).
  for (let t = document.elementFromPoint(e.clientX, e.clientY); t instanceof Element; t = t.parentElement) {
    if (['BUTTON', 'INPUT', 'TEXTAREA', 'SELECT', 'A'].includes(t.tagName)) return true;
    if (!(t instanceof HTMLElement)) continue;
    if (t.scrollHeight > t.clientHeight + 1) {
      const sbw = t.offsetWidth - t.clientWidth;
      if (sbw > 0 && e.clientX >= t.getBoundingClientRect().right - sbw - 2) return true;
    }
    if (t.scrollWidth > t.clientWidth + 1) {
      const sbh = t.offsetHeight - t.clientHeight;
      if (sbh > 0 && e.clientY >= t.getBoundingClientRect().bottom - sbh - 2) return true;
    }
    if (t.classList?.contains('frame')) break;
  }
  return false;
}
function _grabbableAt(e) {
  if (_contentClaims(e)) return false;
  for (let t = e.target; t instanceof HTMLElement; t = t.parentElement) {
    if (t.tagName === 'LABEL') return false;
    const cs = getComputedStyle(t);
    if (cs.cursor === 'pointer' || cs.cursor.endsWith('resize')) return false;
    if ((cs.userSelect || cs.webkitUserSelect) === 'text') return false;
    if (t.classList?.contains('frame')) return true;
  }
  return false;
}
function _hit(e) {
  const cands = _resizables.filter((f) => f.active());
  cands.sort((a, b) => (+b.root.style.zIndex || 0) - (+a.root.style.zIndex || 0));
  for (const f of cands) {
    const z = _zoneFor(f, e);
    if (z) return { f, z };
  }
  return null;
}
let _resizing = false;
document.addEventListener('pointermove', (e) => {
  if (_resizing || document.pointerLockElement) return;   // mouselook has no pointer to be over an edge
  const h = _hit(e);
  document.body.style.cursor = (h && !_contentClaims(e)) ? _CURSORS[h.z] : '';
}, true);
document.addEventListener('pointerdown', (e) => {
  if (e.button !== 0) return;
  const h = _hit(e);
  if (!h || _contentClaims(e)) return;
  const { f, z } = h;
  e.preventDefault(); e.stopPropagation();
  f.raise();
  _resizing = true;
  const sx = e.clientX, sy = e.clientY;
  const s0 = { x: f.state.x, y: f.state.y, w: f.state.w, h: f.state.h };
  const s0chrome = Math.max(0, (f.root.offsetHeight || 0) - s0.h);
  const move = (ev) => {
    const dx = ev.clientX - sx, dy = ev.clientY - sy;
    if (z.includes('e')) f.state.w = clamp(s0.w + dx, f.minW, innerWidth - s0.x - 8);
    if (z.includes('s')) f.state.h = clamp(s0.h + dy, f.minH, innerHeight - s0.y - 4 - s0chrome);
    if (z.includes('w')) {
      const maxW = s0.x + s0.w - 8;
      f.state.w = clamp(s0.w - dx, f.minW, maxW);
      f.state.x = s0.x + (s0.w - f.state.w);
    }
    if (z.includes('n')) {
      const maxH = s0.y + s0.h - 8;
      f.state.h = clamp(s0.h - dy, f.minH, maxH);
      f.state.y = s0.y + (s0.h - f.state.h);
    }
    f.paint();
  };
  // ONE idempotent finish, shared by every way a drag can end. `pointerup` alone is not enough: release the button
  // outside the browser and `up` never arrives, leaving `_resizing` stuck and the listeners installed.
  let captureEl = null;
  let done = false;
  const finish = () => {
    if (done) return;
    done = true;
    document.removeEventListener('pointermove', move, true);
    document.removeEventListener('pointerup', finish, true);
    document.removeEventListener('pointercancel', finish, true);
    removeEventListener('blur', finish);
    // release on the element that ACQUIRED it (documentElement owns the capture, not Document)
    try {
      if (captureEl?.hasPointerCapture?.(e.pointerId)) captureEl.releasePointerCapture(e.pointerId);
    } catch { }
    captureEl?.removeEventListener('lostpointercapture', finish);
    document.body.style.cursor = '';
    _resizing = false;
    f.markMoved?.((/[ew]/.test(z) ? 'xw' : '') + (/[ns]/.test(z) ? 'yh' : ''));
    f.save();

  };
  try {
    document.documentElement.setPointerCapture(e.pointerId);
    captureEl = document.documentElement;
    captureEl.addEventListener('lostpointercapture', finish);
  } catch { }
  document.addEventListener('pointermove', move, true);
  document.addEventListener('pointerup', finish, true);
  document.addEventListener('pointercancel', finish, true);
  addEventListener('blur', finish);
}, true);
const Z_LO = 10, Z_HI = 25;
const inWorkspace = () => typeof document !== 'undefined' && document.body?.classList.contains('edit-workspace');
let zTop = Z_LO;
let warnedZ = false;
let locked = (() => { try { return localStorage.getItem('ew-ui-locked') === '1'; } catch { return false; } })();   // storage may throw (sandboxed frame; bot #578)

const SNAP = 11;
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

export function isLocked() { return locked; }
export function setLocked(v) {
  locked = v;
  try { localStorage.setItem('ew-ui-locked', v ? '1' : '0'); } catch { }
  document.body.classList.toggle('ui-locked', locked);
  bus.emit('ui-locked', locked);
}
document.body.classList.toggle('ui-locked', locked);

const DEFAULT_LAYOUT = {
  world:    { x: -8,  y: 8,   w: 430, h: 363, hidden: true },
  chat:     { x: 10,  y: -10, w: 545, h: 307, hidden: false },
  settings: { x: -8,  y: 381, w: 407, h: 443, hidden: true },
  profile:  { x: 48,  y: 46,  w: 505, h: 452, hidden: true },
  debug:    { x: -414, y: 8,  w: 342, h: 453, hidden: true },
  actions:  { x: 'center', y: 10, h: 32, hidden: false },
};
const ACTION_BAR_W = 352;
const CHROME = 26;
function fitsDefaults() {
  const open = Object.values(DEFAULT_LAYOUT).filter((d) => d.hidden === false);
  const box = (d) => (d.h ?? 0) + CHROME;
  const bar = DEFAULT_LAYOUT.actions.hidden === false ? box(DEFAULT_LAYOUT.actions) : 0;
  const sideBySide = open
    .filter((d) => d !== DEFAULT_LAYOUT.actions && typeof d.x === 'number')
    .reduce((sum, d) => sum + (d.w ?? 0), 0);

  const centredW = open.filter((d) => d.x === 'center')
    .reduce((m, d) => Math.max(m, d.w ?? ACTION_BAR_W), 0);
  const rightAnchored = Math.max(0, ...open
    .filter((d) => typeof d.x === 'number' && d.x < 0).map((d) => d.w ?? 0));
  const centredRow = centredW && rightAnchored ? centredW + 2 * (rightAnchored + 8) : 0;
  const widest = Math.max(...open.map((d) => d.w ?? 0));
  const tallest = Math.max(...open.filter((d) => d !== DEFAULT_LAYOUT.actions).map(box), 0);
  return innerWidth - 16 >= Math.max(widest, sideBySide, centredRow) && innerHeight - 16 >= tallest + bar;
}

// Chat opens by itself, even where the other panels don't fit, except on a touch screen: there it covers the walking stick
// and jump. In the lite client chat is the whole page, so it is always up, and what 3D saved doesn't apply.
const isLite = () => globalThis.__ewLite === true;
const startsHidden = (id) => (id === 'chat' ? !isLite() && !!globalThis.matchMedia?.('(pointer: coarse)').matches : !fitsDefaults());

/**
 * @param id       stable key for the saved layout
 * @param opts     { title, x, y, w, h, minW, minH, resizable, closable, hidden, onResize, className }
 *                 x/y accept negatives to anchor from the right/bottom edge, and 'center'. DEFAULT_LAYOUT[id]
 *                 overrides what it names.
 */
export function makeFrame(id, opts = {}) {
  let docked = null;
  if (frames.has(id)) return frames.get(id);
  opts = { ...opts, ...(DEFAULT_LAYOUT[id] ?? {}) };
  const {
    title = id, w = 300, h = 220, minW = 170, minH = 90,
    resizable = true, closable = true,
    hidden = false, onResize = null, className = '',
  } = opts;

  const root = document.createElement('div');
  root.className = `frame panel ${className}`;
  root.dataset.frame = id;
  root.setAttribute('role', 'region'); root.setAttribute('aria-label', title);   // a screen reader's landmark

  const head = document.createElement('div');
  head.className = 'fr-head';
  const ttl = document.createElement('span');
  ttl.className = 'fr-title';
  ttl.textContent = title;
  const btns = document.createElement('span');
  btns.className = 'fr-btns';
  head.append(ttl, btns);

  const body = document.createElement('div');
  body.className = 'fr-body';

  root.append(head, body);
  document.body.appendChild(root);

  const saved = readSaved(id);
    let moved = !!saved;
    let placed = saved?.placed === true;
    const markMoved = (axes = 'xywh') => { moved = true; placed = true; state.placed = true; commitRest(axes); };
  const state = {
    x: saved?.x ?? resolveAnchor(opts.x, w, innerWidth),
    y: saved?.y ?? resolveAnchor(opts.y, h, innerHeight),
    w: saved?.w ?? w,
    h: saved?.h ?? h,
    hidden: /\bedit\b/.test(className) ? true : id === 'chat' && isLite() ? false : saved?.hidden ?? (hidden || startsHidden(id)),
    autoHidden: saved?.autoHidden ?? false,
    underDock: saved?.underDock ?? false,
    placed: saved?.placed === true,
  };

  let rest = { x: state.x, y: state.y, w: state.w, h: state.h,
    vw: saved?.vw ?? innerWidth, vh: saved?.vh ?? innerHeight };
  function commitRest(axes = 'xywh') {
    for (const k of axes) rest[k] = state[k];
    if (/[xw]/.test(axes)) rest.vw = innerWidth;
    if (/[yh]/.test(axes)) rest.vh = innerHeight;
  }
  function project() {
    const chrome = Math.max(0, (root.offsetHeight || 0) - state.h);
    let x = rest.x, y = rest.y;
    if (rest.vw - (rest.x + rest.w) <= 8 + STICKY && !(rest.x <= 8 + STICKY)) x += innerWidth - rest.vw;
    if (rest.vh - (rest.y + rest.h + chrome) <= 8 + STICKY && !(rest.y <= 8 + STICKY)) y += innerHeight - rest.vh;
    Object.assign(state, { x, y, w: rest.w, h: rest.h });
  }

  const showHooks = [];
  const api = {
    id, el: root, body, head,
    _state: state, _paint: () => paint(), _markMoved: markMoved, _project: () => project(),
    _setVrSize: (s) => { vrSize = s && Number.isFinite(s.w) && Number.isFinite(s.h) ? { w: s.w, h: s.h } : null; root.style.width = `${vrSize?.w ?? state.w}px`; body.style.height = `${vrSize?.h ?? state.h}px`; },
    get _vrSize() { return vrSize && { ...vrSize }; },
    _fit: () => { rest.w = state.w; rest.h = state.h; fit(); },
      get _moved() { return moved; },
      get _placed() { return placed; },
      _save: save,
    get state() { return { ...state }; },
    get docked() { return docked; },
    dock(container) {
      if (docked === container) return api;
      docked = container;
      root.classList.add('docked');
      container.appendChild(root);
      paint();
      return api;
    },
    undock() {
      if (!docked) return api;
      docked = null;
      root.classList.remove('docked');
      document.body.appendChild(root);
      paint();
      if (!state.hidden) raise();
      return api;
    },
    show() {
      state.hidden = false; state.autoHidden = false;
      paint();
      // A hidden element measures zero, so re-project and fit on EVERY show (the first fits for the first time):
      // edge-docking and fit() were blind to any resize it sat out. Painted first, so it is measurable now.
      if (!fitted) { fitted = true; fit(); } else { project(); fit(); }
      save(); raise(); clearColumns(); shown();
      return api;
    },
    /** run `fn` whenever the frame comes back on screen — by show(), and by the paths that un-hide it without
     *  show(): the viewport auto-restore and a reset that leaves it open. Wrapping api.show misses those. */
    onShow(fn) { showHooks.push(fn); return api; },
    _shown: () => shown(),
    hide() { state.hidden = true; state.autoHidden = false; paint(); save(); return api; },
    toggle() { state.hidden ? api.show() : api.hide(); return api; },
    get visible() { return !state.hidden; },
    setTitle(t) { ttl.textContent = t; root.setAttribute('aria-label', t); return api; },
    badge(html) {
      let b = head.querySelector('.fr-badge');
      const dk = document.querySelector(`#dock button[data-toggles="${id}"]`);
      let db = dk?.querySelector('.dk-badge');
      if (!html) { b?.remove(); db?.remove(); return api; }
      if (!b) { b = document.createElement('span'); b.className = 'fr-badge'; ttl.after(b); }
      b.innerHTML = html;
      if (dk) { if (!db) { db = document.createElement('span'); db.className = 'dk-badge'; dk.append(db); } db.innerHTML = html; }
      return api;
    },
    raise,
    resetLayout() {
      moved = false;
      placed = false; state.placed = false;
      localStorage.removeItem(LS(id));
      Object.assign(state, {
        x: resolveAnchor(opts.x, w, innerWidth),
        y: resolveAnchor(opts.y, h, innerHeight),
        w, h,
        hidden: hidden || startsHidden(id),
      });
      commitRest();
      fitted = true; fit();
      paint();
      if (!state.hidden) { raise(); shown(); }
      return api;
    },
  };

  function shown() { for (const fn of showHooks) fn(); }
  function raise() {
    if (zTop >= Z_HI) {
      const order = [...frames.values()].filter((f) => f.el !== root)
        .sort((a, b) => (+a.el.style.zIndex || 0) - (+b.el.style.zIndex || 0));
      zTop = Z_LO - 1;
      for (const f of order) f.el.style.zIndex = String(++zTop);
      if (zTop > Z_HI) {
        if (!warnedZ) { warnedZ = true; console.warn(`frames: ${order.length} frames exceed the z band [${Z_LO}..${Z_HI}]; clamping`); }
        for (const f of order) f.el.style.zIndex = String(Math.min(+f.el.style.zIndex, Z_HI));
        zTop = Z_HI;
      }
    }
    root.style.zIndex = String(Math.min(++zTop, Z_HI));
    if (!docked && inWorkspace()) root.style.zIndex = String(30 + Math.min(13, zTop - Z_LO));
  }
  function clearColumns() {
    if (docked || !inWorkspace() || state.hidden) return;
    const edge = parseFloat(getComputedStyle(document.body).getPropertyValue('--edit-left-edge')) || 0;
    const r = root.getBoundingClientRect();
    if (edge && r.left < edge) root.style.left = `${Math.round(Math.min(edge + 8, Math.max(8, innerWidth - r.width - 8)))}px`;
  }
  function save() {
    if (id === 'chat' && isLite()) return;
    localStorage.setItem(LS(id), JSON.stringify({ ...state, x: rest.x, y: rest.y, w: rest.w, h: rest.h, vw: rest.vw, vh: rest.vh }));
  }
  let vrSize = null;
  function paint() {
    root.style.display = state.hidden ? 'none' : 'flex';
    if (docked) {
      root.style.left = root.style.top = root.style.width = '';
      body.style.height = '';
      root.classList.toggle('collapsed', state.collapsed);
      if (!state.collapsed) onResize?.(root.clientWidth, body.clientHeight);
      return;
    }
    root.style.left = `${state.x}px`;
    root.style.top = `${state.y}px`;
    root.style.width = `${vrSize?.w ?? state.w}px`;
    root.style.minWidth = `${Math.min(minW, Math.max(80, innerWidth - 16))}px`;
    body.style.height = `${vrSize?.h ?? state.h}px`;
    const hgt = root.offsetHeight || state.h;
    const st = stickyEdges(state, hgt);
    root.classList.toggle('st-l', st.l); root.classList.toggle('st-r', st.r);
    root.classList.toggle('st-t', st.t); root.classList.toggle('st-b', st.b);
    root.classList.toggle('label-below', state.y < 46);
    onResize?.(state.w, state.h);
  }

  if (closable) {
    const b = document.createElement('button');
    b.className = 'fr-btn';
    b.title = 'close';
    b.textContent = '✕';
    b.onclick = (e) => { e.stopPropagation(); api.hide(); };
    btns.appendChild(b);
  }

  head.addEventListener('pointerdown', (e) => {
    if (locked || docked || e.target.closest('.fr-btn')) return;
    e.preventDefault();
    raise();
    root.classList.add('lifting');
    const ox = e.clientX - state.x, oy = e.clientY - state.y;
    // capture can throw for a pointer id the browser doesn't know (synthetic
    // events, some touch stacks) — losing capture is survivable, aborting the
    // whole drag is not
    try { head.setPointerCapture(e.pointerId); } catch { }
    const move = (ev) => {
      state.x = ev.clientX - ox;
      state.y = ev.clientY - oy;
      snapPosition(id, state, root.offsetHeight);
      paint();
    };
    const ends = ['pointerup', 'pointercancel', 'lostpointercapture'];   // a touch the browser takes over never says pointerup
    const up = () => {
      head.removeEventListener('pointermove', move);
      for (const ev of ends) head.removeEventListener(ev, up);
      root.classList.remove('lifting');
      const d = document.querySelector('#dock')?.getBoundingClientRect(), hh = root.offsetHeight;
      state.underDock = !!(d && d.width && d.left < state.x + state.w && state.x < d.right && d.top < state.y + hh && state.y < d.bottom);
      markMoved('xy'); save();
    };
    head.addEventListener('pointermove', move);
    for (const ev of ends) head.addEventListener(ev, up);
  });
  root.addEventListener('pointermove', (e) => {
    if (locked || _resizing) { root.style.cursor = ''; return; }
    root.style.cursor = (!_hit(e) && _grabbableAt(e)) ? 'grab' : '';
  });
  root.addEventListener('pointerdown', (e) => {
    if (locked || docked || !e.isTrusted) return;
    if (!e.altKey && (_hit(e) || !_grabbableAt(e))) return;
    e.preventDefault(); e.stopPropagation();
    head.dispatchEvent(new PointerEvent('pointerdown', e));
  }, true);

  if (resizable) _resizables.push({ root, state, minW, minH, paint, save, raise, markMoved,
    active: () => !locked && !docked && !state.hidden });

  root.addEventListener('pointerdown', raise);

  frames.set(id, api);
  paint();
  if (!state.hidden) raise();
  let fitted = false;
  if (saved && !state.hidden) { project(); paint(); }
  if (!state.hidden) { fitted = true; fit(); }
  addEventListener('resize', fit);

  function fit() {
    if (docked) return;
    const maxW = Math.max(80, innerWidth - 16);
    if (!placed && opts.w != null) state.w = opts.w;
    state.w = Math.max(Math.min(state.w, maxW), Math.min(minW, maxW));
    const hh = root.offsetHeight;
    if (!hh) return;
    const chrome = hh - state.h;
    const maxH = Math.max(40, innerHeight - 16 - chrome);
    state.h = Math.max(Math.min(state.h, maxH), Math.min(minH, maxH));
    if (!moved && opts.y != null && opts.y < 0) state.y = Math.max(8, innerHeight + opts.y - hh);
    state.y = clamp(state.y, 8, Math.max(8, innerHeight - hh - 8));
    if (!moved && typeof opts.x === 'number' && opts.x < 0) state.x = Math.max(8, innerWidth + opts.x - state.w);
      if (opts.x === 'center' && !moved) state.x = Math.round((innerWidth - state.w) / 2);
    state.x = clamp(state.x, 8, Math.max(8, innerWidth - state.w - 8));
      const chromeSettled = (document.querySelector('#dock')?.querySelectorAll('button[data-toggles]').length ?? 0) > 0;
      if (chromeSettled && (!placed || !state.underDock)) {
        let clearRight = 0, clearFromRight = 0;
        for (const sel of (placed ? ['#dock'] : ['#dock', '#micbtn', '#earbtn', '#hudstatus'])) {
          const g = document.querySelector(sel)?.getBoundingClientRect();
          if (g && g.width && g.left < state.x + state.w && state.x < g.right
              && g.top < state.y + hh && state.y < g.bottom) {
            const c = chromeCost(sel, g, innerWidth);
            clearRight = Math.max(clearRight, c.left);
            clearFromRight = Math.max(clearFromRight, c.right);
          }
        }
        if (clearRight || clearFromRight) {
          const shifted = Math.round(clearRight + 8);
          if (!clearRight) {
            const avail = innerWidth - 16 - clearFromRight;
            if (avail < state.w) state.w = Math.max(Math.min(avail, maxW), Math.min(minW, maxW));
            state.x = Math.max(8, innerWidth - 8 - clearFromRight - state.w);
          } else if (shifted + state.w <= innerWidth - 8) {
            state.x = shifted;
          } else {
            const avail = innerWidth - 8 - shifted - clearFromRight;
            state.w = Math.max(Math.min(avail, maxW), Math.min(minW, maxW));
            state.x = shifted;
          }
          state.x = Math.max(8, Math.min(state.x, innerWidth - state.w - 8));
        }
        if (!placed) {
          let below = 0;
          for (const sel of ['#hudstatus', '#command-bar-pill', '#micbtn', '#earbtn']) {
            const el = document.querySelector(sel); const g = el?.getBoundingClientRect();
            if (!g || !g.width || getComputedStyle(el).visibility === 'hidden' || g.top > innerHeight / 3) continue;
            if (g.left < state.x + state.w && state.x < g.right && g.top < state.y + hh && state.y < g.bottom) below = Math.max(below, g.bottom);
          }
          if (below) {
            state.y = Math.round(below + 8);
            const room = innerHeight - 8 - state.y - chrome;
            if (room < state.h) state.h = Math.max(40, room);
          }
        }
      }
    paint();
  }

  return api;
}

// ── DECLARED ANCHORS ──────────────────────────────────────────────────────────
// Which side of the viewport a piece of fixed chrome is welded to. Data, not an inference: getComputedStyle resolves
// both `left` and `right` to pixels, so the authored side is gone. LTR only.
const CHROME_ANCHOR = {
  '#dock':      (el) => el?.dataset.edge || 'left',
  '#micbtn':    (el) => el?.dataset.edge || 'left',
  '#earbtn':    (el) => el?.dataset.edge || 'left',
  '.capnotice': (el) => el?.dataset.anchor || 'right',
  '#hudstatus': (el) => (el?.dataset.edge === 'right' ? 'right' : 'left'),
};

export function chromeCost(sel, g, extent) {
  const el = document.querySelector(sel);
  let a = CHROME_ANCHOR[sel]?.(el) ?? 'left';
  if (a === 'top' || a === 'bottom') a = (g.left + g.right) / 2 < extent / 2 ? 'left' : 'right';
  if (a === 'stretch') return { left: g.right, right: g.width + Math.max(0, extent - g.right) };
  if (a === 'right')   return { left: 0,       right: g.width + Math.max(0, extent - g.right) };
  return { left: g.right, right: 0 };
}

function resolveAnchor(v, size, extent) {
  if (v == null) return 40;
  if (v === 'center') return Math.max(8, Math.round((extent - size) / 2));
  return v < 0 ? Math.max(8, extent + v - size) : v;
}

function readSaved(id) {
  let s;
  try { s = JSON.parse(localStorage.getItem(LS(id)) ?? 'null'); } catch { return null; }
  if (!s || typeof s !== 'object') return null;
  for (const k of ['x', 'y', 'w', 'h', 'vw', 'vh']) {
    if (k in s && !(Number.isFinite(s[k]) && (k === 'x' || k === 'y' || s[k] > 0))) delete s[k];
  }
  return s;
}

function snapPosition(id, state, height) {
  const edges = [{ x: 8 }, { x: innerWidth - state.w - 8 }, { y: 8 }, { y: innerHeight - height - 8 }];
  for (const o of frames.values()) {
    if (o.id === id || !o.visible) continue;
    const r = o.el.getBoundingClientRect();
    edges.push({ x: r.left }, { x: r.right - state.w }, { x: r.right }, { x: r.left - state.w });
    edges.push({ y: r.top }, { y: r.bottom - height }, { y: r.bottom }, { y: r.top - height });
  }
  for (const e of edges) {
    if (e.x != null && Math.abs(state.x - e.x) < SNAP) state.x = e.x;
    if (e.y != null && Math.abs(state.y - e.y) < SNAP) state.y = e.y;
  }
  state.x = clamp(state.x, 8, Math.max(8, innerWidth - state.w - 8));
  state.y = clamp(state.y, 8, Math.max(8, innerHeight - height - 8));
}

const STICKY = 16;
function stickyEdges(state, height) {
  return {
    l: state.x <= 8 + STICKY,
    r: innerWidth - (state.x + state.w) <= 8 + STICKY,
    t: state.y <= 8 + STICKY,
    b: innerHeight - (state.y + height) <= 8 + STICKY,
  };
}
let _lastFits = null;

addEventListener('resize', () => {
  for (const f of frames.values()) {
    const st = f._state; if (!st || f.docked) continue;
    f._project?.();
    const hgt = f.el.offsetHeight || st.h;
    st.x = clamp(st.x, 8, Math.max(8, innerWidth - st.w - 8));
    st.y = clamp(st.y, 8, Math.max(8, innerHeight - hgt - 8));
    f._paint?.();
  }
  const fits = fitsDefaults();
  if (fits !== _lastFits) {
    for (const [id, f] of frames) {
      if (id === 'chat' || !f._state || f._placed) continue;
      if (!fits && !f._state.hidden) {
        f._state.hidden = true; f._state.autoHidden = true;
        f.el.style.display = 'none'; f._paint?.(); f._save?.();
      } else if (fits && f._state.hidden && f._state.autoHidden) {
        f._state.hidden = false; f._state.autoHidden = false;
        f.el.style.display = ''; f._paint?.(); f._save?.(); f._shown?.();
      }
    }
    _lastFits = fits;
  }
});

export function getFrame(id) { return frames.get(id); }
/** How much label a tab strip (.pf-tabs) can afford, decided by measuring: full labels → the chosen tab
 *  alone keeps its label (data-fit=compact) → icons only (data-fit=icons) → the strip scrolls. */
export function fitTabStrip(strip) {
  if (!strip || strip.clientWidth < 16) return;
  for (const level of ['', 'compact', 'icons']) {
    strip.dataset.fit = level;
    if (strip.scrollWidth <= strip.clientWidth + 1) return;
  }
}
export function allFrames() { return [...frames.values()]; }
let panelStash = null;
const escClaims = [];
export function claimEscape(fn) { escClaims.push(fn); }
addEventListener('keydown', (e) => {
  if (e.key !== 'Tab' || e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey) return;
  if (escapeIsClaimed() || focusedControl()) return;   // from a control reached by keyboard, Tab goes to the next one
  e.preventDefault();
  const did = panelsToggle();
  bus.emit('esc-quiet', did);
});
export function panelsToggle() {
  const open = [...frames.values()].filter((f) => f.visible);
  if (open.length) { panelStash = [...new Set([...(panelStash ?? []), ...open.map((f) => f.id)])]; for (const f of open) f.hide(); return 'closed'; }
  if (panelStash) { for (const id of panelStash) frames.get(id)?.show(); panelStash = null; return 'restored'; }
  panelStash = [];
  return 'closed';
}
/** How many panels the standing Tab-quiet put away (0 = only the resting line; also 0 when not quiet). */
export const escapeHid = () => panelStash?.length ?? 0;
/** A transient pop, an overlay or HUD layout mode is open ('pop' | 'overlay' | 'layout' | null): Tab leaves the panels
 *  alone then. Escape doesn't ask this: whoever closes something on Escape declines default (controller.js). */
function popOpen() {
  if (document.querySelector('.pf-pop, .dd-pop, .sp-ctx, .chat-gearpop:not([hidden]), #main-menu:not([hidden]), #stpop:not([hidden])')) return 'pop';
  if (document.querySelector('.scrim.open')) return 'overlay';
  if (document.body.classList.contains('arranging')) return 'layout';
  return null;
}
export function escapeIsClaimed() {
  for (const fn of escClaims) { const c = fn(); if (c) return c; }
  const a = document.activeElement;
  if (a && (a.tagName === 'INPUT' || a.tagName === 'TEXTAREA' || a.isContentEditable)) return 'field';
  const d = popOpen(); if (d) return d;
  if (document.pointerLockElement) return 'pointer-lock';
  return null;
}

export function resetLayout() {
  for (const f of frames.values()) f.resetLayout();
  setLocked(false);
}

/** Whether F1 has hidden the entire HUD (`body.photo`). */
export const hudHidden = () => !!document.body?.classList?.contains('photo');
/** Show or hide the entire 2D HUD (`body.photo`), keeping the 3D canvas visible. */
export function setHudHidden(on) {
  if (on && document.documentElement?.classList?.contains('lite')) return false;
  const next = !!on;
  document.body?.classList?.toggle('photo', next);
  if (next) {
    // Blur any focused HUD control so a hidden input/button can't trap focus or swallow keys while HUD is hidden.
    const a = document.activeElement;
    if (a && a !== document.body && a.tagName !== 'CANVAS' && typeof a.blur === 'function') a.blur();
  }
  return next;
}
export const toggleHudHidden = () => setHudHidden(!hudHidden());

let ownFsExit = false, wasFs = !!document.fullscreenElement;
export function noteOwnFullscreenExit() { ownFsExit = true; }
document.addEventListener('fullscreenchange', () => {
  const nowFs = !!document.fullscreenElement;
  if (wasFs && !nowFs) {
    const own = ownFsExit; ownFsExit = false;
    if (!own && hudHidden()) setHudHidden(false);
  } else if (nowFs) {
    ownFsExit = false;
  }
  wasFs = nowFs;
});
document.addEventListener('fullscreenerror', () => { ownFsExit = false; });

let ownPlExit = false, wasPl = !!document.pointerLockElement;
export function noteOwnPointerLockExit() { ownPlExit = true; }
document.addEventListener('pointerlockchange', () => {
  const nowPl = !!document.pointerLockElement;
  if (wasPl && !nowPl) {
    const own = ownPlExit; ownPlExit = false;
    if (!own && hudHidden()) setHudHidden(false);
  } else if (nowPl) {
    ownPlExit = false;
  }
  wasPl = nowPl;
});

// Capture-phase key handler for F1 (hide/show entire HUD, including Build mode) and bare Escape
// (always restores a hidden HUD ON TOP OF Escape's other functions — never prevents default or stops propagation).
addEventListener('keydown', (e) => {
  if (commandIs(e, 'cancel') && !e.repeat && !e.ctrlKey && !e.metaKey && !e.altKey) {
    if (hudHidden()) setHudHidden(false);
    return;
  }
  if (commandIs(e, 'key:hidehud') && !e.defaultPrevented && !e.ctrlKey && !e.metaKey && !e.altKey) {
    if (document.querySelector('#join-screen.open, #splash:not(.gone)')) return;
    const a = document.activeElement;
    const inField = !!a && (a.tagName === 'INPUT' || a.tagName === 'TEXTAREA' || a.tagName === 'SELECT' || a.isContentEditable);
    if (!inField || hudHidden() || /^F\d+$/.test(e.key)) {
      e.preventDefault();
      if (!e.repeat) toggleHudHidden();
    }
  }
}, true);
