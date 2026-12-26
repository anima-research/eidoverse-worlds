import { onScreen } from '../render/frame-budget.js';
import { bus, report } from '../base.js';
import { makeFrame, getFrame } from './windows.js';
import { fsvg, hasFill, rsvg, hasLine } from './icons.js';
import { paint } from './markup.js';
import { register as registerAction, get as getAction } from './actions.js';
import { openCommandBar, closeCommandBar, isCommandBarOpen, CHORD } from './command-bar.js';
const $ = (id) => document.getElementById(id);
const el = { menuButton: $('menu-button'), dock: $('dock') };

const ID_ICON = { world: 'planet' };
export const EMOJI_ICON = {
  '💬': 'chat-circle',
  '👋': 'hand-waving',
  '🐞': 'bug',
  '🧱': 'hammer', '🧍': 'person-arms-spread', '🌿': 'plant', '☀': 'sun', '🔒': 'lock',
  '✨': 'sparkle', '📜': 'scroll', '🧩': 'puzzle-piece', '🔊': 'speaker-high', '🎨': 'palette', '🖥': 'monitor', '🥽': 'virtual-reality', '🛡': 'shield',
};
const PINS_LS = 'ew-dock-pins';
const gateWas = new Map();
export let pins = new Set();
const DEFAULT_PINS = ['profile', 'chat', 'world', 'actions', 'search', 'settings', 'edit'];
export const ACTIONBAR_OLD_ID = 'emotes';
export function carryRenamedPanel(from, to, ls = localStorage) {
  try {
    const oldFrame = ls.getItem(`ew-frame-${from}`);
    if (oldFrame != null) { if (ls.getItem(`ew-frame-${to}`) == null) ls.setItem(`ew-frame-${to}`, oldFrame); ls.removeItem(`ew-frame-${from}`); }
    const saved = JSON.parse(ls.getItem(PINS_LS) ?? 'null');
    if (Array.isArray(saved) && saved.includes(from)) ls.setItem(PINS_LS, JSON.stringify([...new Set(saved.map((p) => (p === from ? to : p)))]));
  } catch { }
}
carryRenamedPanel(ACTIONBAR_OLD_ID, 'actions');
try { pins = new Set(JSON.parse(localStorage.getItem(PINS_LS) ?? JSON.stringify(DEFAULT_PINS))) } catch { pins = new Set(DEFAULT_PINS); }
try { if (!localStorage.getItem('ew-dock-search-seen')) { localStorage.setItem('ew-dock-search-seen', '1'); pins.add('search'); } } catch {}
export const savePins = () => { try { localStorage.setItem(PINS_LS, JSON.stringify([...pins])) } catch {} };
export let dockEntries = [];

const DOCKPOS_LS = 'ew-dock-pos';
export function registerPanel({ id, icon = 'puzzle-piece', title = id, mount,
                                w = 260, h = 200, x = 60, y = 60 }) {
  if (!id || dockEntries.some((e) => e.id === id)) return null;
  const f = makeFrame(id, { title, x, y, w, h, hidden: true });
  try { mount?.(f.body, f); } catch (err) { console.error(`[mod:${id}] mount failed`, err); }
  const entry = { id, icon };
  dockEntries.push(entry);
  addDockButton(entry);
  paintDock();
  return f;
}
if (typeof window !== 'undefined') {
  window.eido = Object.assign(window.eido ?? {}, { ui: { registerPanel } });
}

bus.on('presence:me', (v) => paintPresence(v));
export function paintPresence(state) {
  const b = el.dock.querySelector('button[data-toggles="profile"]');
  if (!b) return;
  b.dataset.presence = state;
  b.title = `Profile · ${state}`;
}

export const iconOf = (e) => e.icon ?? ID_ICON[e.id] ?? EMOJI_ICON[(e.label ?? '').replace(/\uFE0F/g, '')];
/** The rail as DATA, for the VR ring (the radial is the dock rendered radially, same pins). Open ∪ pinned, in dock
 *  order; action entries (the wrench) are not frames and stay out. */
export function dockPins() {
  return dockEntries
    .filter((e) => !e.action && (pins.has(e.id) || e.always || !!getFrame(e.id)?.visible))
    .map((e) => ({ id: e.id, icon: iconOf(e), open: !!getFrame(e.id)?.visible }));
}

const PANEL_TITLE = { actions: 'action bar', edit: 'builder mode', debug: 'debug panel' };
const PANEL_WORDS = { world: ['catalog', 'build'], profile: ['avatar', 'presence', 'friends', 'satchel'],
  chat: ['messages', 'log', 'people'], edit: ['build', 'builder', 'edit', 'place'], settings: ['preferences', 'options'] };
function addDockButton(entry) {
  const { id, label, action } = entry;
  const icon = iconOf(entry);
  const b = document.createElement('button');
  if (icon && hasFill(icon)) b.innerHTML = (hasLine(icon) ? rsvg(icon, 21) : '') + fsvg(icon, 21);
  else b.textContent = label ?? id;
  b.title = dockTitle(entry);
  b.onclick = () => {
    if (action) { action(); paintDock(); return; }
    const f = getFrame(id);
    if (!f) return;
    f.toggle();
    paintDock();
  };
  b.dataset.toggles = id;
  if (id === SEARCH_ENTRY.id) b.dataset.commandBarToggle = '';
  if (!entry.noAction) registerAction({
    id: `panel:${id}`, title: PANEL_TITLE[id] ?? DOCK_NAME[id]?.toLowerCase() ?? id, group: 'panels', icon, detail: 'open / close the panel',
    keywords: [id, 'panel', ...(PANEL_WORDS[id] ?? [])],
    when: entry.when ?? (action && entry.gate ? entry.gate : undefined),
    run: () => b.onclick(),
  });
  if (entry.last) b.dataset.last = '1';
  if (entry.order != null) b.dataset.order = String(entry.order);
  const before = (() => {
    if (entry.last) return el.dock.querySelector('.dock-grip');
    if (entry.order != null) {
      for (const existing of el.dock.querySelectorAll('button[data-order]')) {
        if (Number(existing.dataset.order) > entry.order) return existing;
      }
    }
    return el.dock.querySelector('button[data-last]') || el.dock.querySelector('.dock-grip');
  })();
  el.dock.insertBefore(b, before);
  return b;
}

function initPanels() {
  Promise.all([import('./profile.js'), import('./style-panel.js'), import('./video-panel.js'), import('./cap-notice.js'), import('../edit/dropdown.js')])
    .then(([p, st, v, c, d]) => { p.initProfile(); st.initStylePanel(); v.initVideoPanel(); c.initCapNotice(); d.initDropdowns(); paintDock(); })
    .catch((e) => report('ui panels', e));
  return [{ id: 'profile', icon: 'user-circle' }];
}
export const SEARCH_ENTRY = { id: 'search', icon: 'magnifying-glass', label: 'Search & commands', noAction: true,
  action: () => (isCommandBarOpen() ? closeCommandBar() : openCommandBar()), active: () => isCommandBarOpen() };
bus.on('command-bar', () => paintDock());
export const DOCK_NAME = { search: 'Search & commands', edit: 'Builder mode', 'world-settings': 'Manage world' };
function dockTitle(entry, suffix = '') {
  const name = DOCK_NAME[entry.id] ?? (entry.id.charAt(0).toUpperCase() + entry.id.slice(1));
  const key = entry.id === 'search' ? CHORD : getAction(`panel:${entry.id}`)?.key;
  return `${name}${key ? ` · ${key}` : ''}${suffix}`;
}
export function initDock(entries) {
  const lead = initPanels();
  const seen = new Set();
  dockEntries = [...lead, ...entries, ...dockEntries].filter((e) => !seen.has(e.id) && seen.add(e.id));
  if (!seen.has(SEARCH_ENTRY.id)) {
    const at = dockEntries.findIndex((e) => e.id === 'settings'), after = dockEntries.findIndex((e) => e.id === 'actions');
    dockEntries.splice(at >= 0 ? at : after >= 0 ? after + 1 : dockEntries.length, 0, SEARCH_ENTRY);
  }
  dockEntries.sort((a, b) => ((a.last ? 100 : a.order ?? 0) - (b.last ? 100 : b.order ?? 0)));
  el.dock.innerHTML = '';
  el.dock.appendChild(el.menuButton);
  for (const entry of dockEntries) addDockButton(entry);
  const grip = document.createElement('button');
  grip.className = 'dock-grip';
  grip.title = 'move the hotbar';
  grip.innerHTML = '<svg viewBox="0 0 24 24" width="14" height="6" fill="currentColor" aria-hidden="true"><circle cx="6" cy="12" r="1.6"/><circle cx="12" cy="12" r="1.6"/><circle cx="18" cy="12" r="1.6"/></svg>';
  grip.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    const move = (ev) => {
      applyDockEdge(edgeFromPointer(ev));
      bus.emit('dock-moved');
    };
    const up = (ev) => {
      removeEventListener('pointermove', move); removeEventListener('pointerup', up); removeEventListener('pointercancel', up);
      snapDock(ev.type === 'pointercancel' ? null : ev);   // a cancel's own position is no use (0, 0 in Chrome)
    };
    addEventListener('pointermove', move); addEventListener('pointerup', up); addEventListener('pointercancel', up);
  });
  el.dock.appendChild(grip);
  applyDockEdge(loadDockEdge());
  addEventListener('resize', () => applyDockEdge(loadDockEdge()));
  paintDock();
  bus.on('frames', () => paintDock());
  bus.on('build-mode', () => paintDock());
  bus.on('your-rights', () => {
    for (const e of dockEntries) {
      if (!e.action || !e.gate) continue;
      const now = !!e.gate(), was = gateWas.get(e.id);
      gateWas.set(e.id, now);
      if (was === undefined) continue;
      if (was === now) continue;
      if (now) pins.add(e.id); else pins.delete(e.id);
      savePins();
    }
    paintDock();
  });
  setInterval(() => { if (onScreen()) paintDock(); }, 2000);
  menuHooks.init();

}

/** Give a frame born after boot its rail button, once; an entry already listed wins (settingsFrame's own). */
export function ensureDockEntry(entry) {
  if (!dockEntries.some((e) => e.id === entry.id)) { dockEntries.push(entry); if (el?.dock) { addDockButton(entry); paintDock(); } }
}
let menuHooks = { init() {}, paint() {} };
export function bindMenu(hooks) { menuHooks = hooks; }
/** Add (on) or remove (off) a dock entry after boot: Debug and Manage world follow your permissions (your-rights). */
export function setDockEntry(entry, on) {
  const has = dockEntries.some((e) => e.id === entry.id);
  if (on && entry.pinOnce) { try { const k = `ew-dock-${entry.id}-seen`; if (!localStorage.getItem(k)) { localStorage.setItem(k, '1'); pins.add(entry.id); savePins(); } } catch {} }
  if (on && !has) {
    const ord = entry.order ?? 0;
    const at = dockEntries.findIndex((e) => e.last || (entry.order != null && e.order != null && e.order > ord));
    dockEntries.splice(at < 0 ? dockEntries.length : at, 0, entry);
    if (el?.dock) { addDockButton(entry); paintDock(); }
  }
  else if (!on && has) { dockEntries = dockEntries.filter((e) => e.id !== entry.id); el?.dock?.querySelector(`button[data-toggles="${entry.id}"]`)?.remove(); getFrame(entry.id)?.hide?.(); paintDock(); }
}

const STICK_RESERVE = 134 + 8;
const DOCK_SLOT = 34 + 2;
function railHeight() {
  const slots = 1 + [...new Set([...pins, ...dockEntries.map((e) => e.id)])].length;
  return slots * DOCK_SLOT + 8;
}
export function dockEdgeFitsLeft() {
  if (!document.body.classList.contains('touch')) return true;
  return railHeight() <= innerHeight - STICK_RESERVE;
}
function loadDockEdge() {
  try { const p = JSON.parse(localStorage.getItem(DOCKPOS_LS) || 'null'); if (p?.edge) return p; } catch {}
  return dockEdgeFitsLeft() ? { edge: 'left', along: 0 } : { edge: 'top', along: 0 };
}
function applyDockEdge({ edge, along }) {
  el.dock.dataset.edge = edge;
  const d = el.dock;
  const horiz = edge === 'top' || edge === 'bottom';
  d.classList.toggle('horizontal', horiz);
  d.style.left = d.style.right = d.style.top = d.style.bottom = 'auto';
  const r = d.getBoundingClientRect();
  const max = Math.max(0, horiz ? innerWidth - r.width : innerHeight - r.height);
  // whole pixels: a fractional offset on a blur layer rasterizes every glyph soft
  const a = Math.round(Math.max(0, Math.min(max, along)));
  d.dataset.corner = a === 0 ? '1' : '0';
  if (edge === 'left') { d.style.left = '0'; d.style.top = `${a}px`; }
  if (edge === 'right') { d.style.right = '0'; d.style.top = `${a}px`; }
  if (edge === 'top') { d.style.top = '0'; d.style.left = `${a}px`; }
  if (edge === 'bottom') { d.style.bottom = '0'; d.style.left = `${a}px`; }
}
function edgeFromPointer(ev) {
  const d = [
    { edge: 'left', dist: ev.clientX },
    { edge: 'right', dist: innerWidth - ev.clientX },
    { edge: 'top', dist: ev.clientY },
    { edge: 'bottom', dist: innerHeight - ev.clientY },
  ].sort((a, b) => a.dist - b.dist)[0].edge;
  const vert = d === 'left' || d === 'right';
  return { edge: d, along: Math.round((vert ? ev.clientY : ev.clientX) - 21) };
}
function snapDock(ev) {
  const r = el.dock.getBoundingClientRect();
  const cx = ev?.clientX ?? r.left + r.width / 2;
  const cy = ev?.clientY ?? r.top + r.height / 2;
  const d = [
    { edge: 'left', dist: cx, along: r.top },
    { edge: 'right', dist: innerWidth - cx, along: r.top },
    { edge: 'top', dist: cy, along: r.left },
    { edge: 'bottom', dist: innerHeight - cy, along: r.left },
  ].sort((a, b) => a.dist - b.dist)[0];
  const pos = { edge: d.edge, along: Math.round(d.along) };
  try { localStorage.setItem(DOCKPOS_LS, JSON.stringify(pos)) } catch {}
  applyDockEdge(pos);
}
// write a title only when it changes: the tooltip chip borrows the attribute while hovered, and a rewrite every 2 s
// would re-arm the native one (ui.js's tooltip MutationObserver routes a real change into the borrow)
function setTitle(b, t) { if ((b._tip ?? b.getAttribute('title')) !== t) b.setAttribute('title', t); }
export function paintDock() {
  for (const b of el.dock.querySelectorAll('button[data-toggles]')) {
    const id = b.dataset.toggles;
    const entry = dockEntries.find((x) => x.id === id);
    if (entry?.action) {
      const open = entry.gate ? !!entry.gate() : true;
      b.classList.toggle('dead', !open);
      b.disabled = !open;
      setTitle(b, open ? (entry.title?.(!!entry.active?.()) ?? dockTitle(entry))
        : dockTitle(entry, entry.deadWhy?.() ?? ' — needs build rights in this world'));
      b.hidden = !entry.active?.() && !pins.has(id);
      b.classList.toggle('on', open && !!entry.active?.());
      continue;
    }
    const open = !!getFrame(id)?.visible;
    if (entry && id !== 'profile') setTitle(b, dockTitle(entry));
    b.classList.toggle('on', open);
    b.hidden = !open && !pins.has(id) && !entry?.always;
  }
  menuHooks.paint();
}
