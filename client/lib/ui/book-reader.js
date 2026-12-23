import { bus, CONFIG } from '../base.js';
import { THREE } from '../core.js';
import { bagOf, entities } from '../world.js';
import { myState, photoMode } from '../player/controller.js';
import { xrActive } from '../xr/xrask.js';
import { registerXRPanel, showXRPanel } from '../xr/xrpanels.js';
import { makeFrame, claimEscape } from './windows.js';
import { ensureDockEntry, paintDock } from './ui-dock.js';
import { flashHint, toast } from './ui.js';
import { nameOf } from './plainwords.js';
import { useThing } from './useprompt.js';
import { svg } from './icons.js';
import { USE_REACH } from '../../../shared/protocol/physconst.js';
import { BOOK_VERBS, bookBars, bookBox, bookNow, bookState, pagesOpen } from '../../../shared/book.js';

const ID = 'reader', LET_GO_M = 4.5, ASK_AGAIN_MS = 5000;
const SIZES = [0.86, 1, 1.15, 1.35, 1.6, 2], SIZE_KEY = 'ew-reader-size';
const _at = new THREE.Vector3();
let frame = null, ui = null, current = null, painted = '', told = '', asked = 0, watch = 0, sending = false, failedAt = 0;
let size = (() => { try { const v = localStorage.getItem(SIZE_KEY); return v != null && SIZES[v] ? +v : 1; } catch { return 1; } })();

/** The book of the window's thing, or null. */
const bookOf = (id) => { const v = id == null ? null : bagOf(id)?.book; return bookNow(v) ? v : null; };
const el = (tag, cls = '', text = null) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; return n; };
const enable = (b, on) => b.setAttribute('aria-disabled', String(!on));
function button(label, run, icon = null) {
  const b = el('button', 'bk-btn', icon ? null : label); b.type = 'button';
  if (icon) { b.innerHTML = svg(icon, 16); b.title = label; }
  b.setAttribute('aria-label', label);
  b.onclick = () => { if (b.getAttribute('aria-disabled') !== 'true') run(); };
  return b;
}

async function act(action, args = null) {
  if (current == null || sending) return;
  sending = true;
  try { await useThing(current, action, BOOK_VERBS[action] ?? action, args); } finally { sending = false; }
}
function turnTo(typed) {
  const v = bookOf(current), n = parseInt(typed.replace(/^\D+/, ''), 10); if (!v) return;
  if (!(n >= 1 && n <= v.pages)) { const say = `Its pages are 1 to ${v.pages}.`; flashHint(say, 3200, 'attn'); ui.said.textContent = say; return; }
  if (!pagesOpen(v).includes(n)) void act('open', { page: n });
}
function textSize(step) {
  size = Math.max(0, Math.min(SIZES.length - 1, size + step));
  try { localStorage.setItem(SIZE_KEY, String(size)); } catch { /* private window */ }
  ui.text.style.setProperty('--bk-size', String(SIZES[size])); enable(ui.smaller, size > 0); enable(ui.larger, size < SIZES.length - 1);
}

function build() {
  if (frame) return frame;
  frame = makeFrame(ID, { title: 'Book reader', x: -8, y: 64, w: 400, h: innerWidth <= 600 ? Math.min(340, innerHeight - 90) : 460, minW: 280, minH: 160, hidden: true, stays: true, className: 'book-frame' });
  if (frame.visible) frame.hide();   // no book is open yet, whatever the last visit left
  frame.xr = true;
  frame.el.setAttribute('role', 'region'); frame.el.setAttribute('aria-labelledby', 'bk-title');
  const title = el('h2', 'bk-title'); title.id = 'bk-title';
  const head = el('div', 'bk-head'); head.append(title, button('Close this window', closeReader, 'x'));
  const toggle = button('Open', () => act(bookOf(current)?.open ? 'close' : 'open'));
  const first = button('First page', () => act('first'), 'chevronFirst'), prev = button('Previous page', () => act('prev'), 'chevronLeft');
  const next = button('Next page', () => act('next'), 'chevronRight'), last = button('Last page', () => act('last'), 'chevronLast');
  for (const b of [first, prev, next, last]) b.classList.add('bk-turn');
  const jump = Object.assign(el('input'), { type: 'text', inputMode: 'numeric', autocomplete: 'off' }); jump.setAttribute('aria-label', 'Page to turn to');
  jump.onfocus = () => jump.select(); jump.onchange = () => turnTo(jump.value); jump.onblur = () => paint();   // a phone's number pad has no Enter: its Done only leaves the field
  const word = el('span'), of = el('span'), pages = el('span', 'bk-pages'); pages.append(word, jump, of);
  const smaller = button('Smaller text', () => textSize(-1), 'minus'), larger = button('Larger text', () => textSize(1), 'plus');
  const bar = el('div', 'bk-bar'); bar.setAttribute('role', 'group'); bar.setAttribute('aria-label', 'Pages');
  bar.append(toggle, first, prev, pages, next, last, el('span', 'bk-grow'), smaller, larger);
  const said = el('span', 'bk-said'); said.setAttribute('role', 'status');
  const text = el('div', 'bk-text'); text.tabIndex = 0; text.setAttribute('role', 'group'); text.setAttribute('aria-label', 'Text of the open pages');
  frame.body.append(head, bar, text); document.body.append(said);   // it speaks on when the window is gone
  ui = { title, toggle, first, prev, next, last, jump, word, of, smaller, larger, bar, said, text };
  textSize(0);
  frame.el.addEventListener('keydown', onKey);
  frame.onShow(() => { paint(); clearInterval(watch); watch = setInterval(stillHere, 500); });
  ensureDockEntry({ id: ID, icon: 'book-open' });
  return frame;
}

function onKey(e) {
  if (e.defaultPrevented) return;
  const inField = e.target === ui.jump;
  if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); if (inField) { ui.jump.value = ui.jump.defaultValue; ui.text.focus(); } else closeReader(); return; }
  if (inField) { e.stopPropagation(); if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); ui.text.focus(); } return; }
  if ((e.ctrlKey || e.metaKey) && e.key === 'a') { e.preventDefault(); e.stopPropagation(); getSelection()?.selectAllChildren(ui.text); return; }   // keys: none — Ctrl+A in the reader selects the open pages
  if (e.ctrlKey || e.metaKey || e.altKey) return;
  const turn = e.key === 'ArrowLeft' ? ui.prev : e.key === 'ArrowRight' ? ui.next : null;   // keys: none — the reader's own ← → turn its page while it has focus
  if (turn) { e.preventDefault(); e.stopPropagation(); if (!e.repeat) turn.click(); return; }
  if (['ArrowUp', 'ArrowDown', ' ', 'Enter'].includes(e.key)) e.stopPropagation();   // keys: none — the reader's text scrolls and its buttons press
}

function paint() {
  if (!frame || !(frame.visible || xrActive())) return;
  const v = bookOf(current), label = v && bagOf(current).label, name = v ? (typeof label === 'string' && label.trim() ? label.trim() : 'Book') : 'Book reader';
  ui.title.textContent = name; frame.setTitle(name); ui.bar.hidden = !v;
  if (!v) { painted = told = ''; asked++; ui.said.textContent = ''; ui.text.replaceChildren(el('p', 'bk-note', 'No book open here. Click a book in the world to read it.')); return; }
  const now = bookNow(v), shown = [now.left, now.right].filter((p) => p !== null), toggle = now.open ? 'Close' : 'Open', say = bookState(v);
  ui.toggle.textContent = toggle; ui.toggle.setAttribute('aria-label', `${toggle} book`);
  for (const k of ['first', 'prev', 'next', 'last']) enable(ui[k], !bookBars(v, k));
  ui.word.textContent = shown.length > 1 ? 'pages' : 'page';
  ui.jump.defaultValue = shown.join('–'); if (document.activeElement !== ui.jump) ui.jump.value = ui.jump.defaultValue;
  ui.of.textContent = `of ${now.pages}`;
  if (say !== told) { told = say; ui.said.textContent = say; }   // a refusal said since stays to be heard
  void paintText(v, shown);
}
/** The words of pages `from` to `to` (GET /pdf, server/routes.ts): a string for each, or null where they couldn't be read. */
async function wordsOf(src, from, to) {
  try { const r = await fetch(`/pdf?${new URLSearchParams({ lib: src, from: String(from), to: String(to) })}`), { text } = await r.json(); if (r.ok && Array.isArray(text)) return text; } catch { /* said below */ }
  return [];
}
async function paintText(v, shown) {
  const key = JSON.stringify([current, v.src, v.open, shown]); if (key === painted) return;
  painted = key; const n = ++asked;
  if (!v.open) { ui.text.removeAttribute('aria-busy'); ui.text.replaceChildren(el('p', 'bk-note', 'It is closed. Open it to read.')); return; }
  ui.text.setAttribute('aria-busy', 'true');
  const got = await wordsOf(v.src, shown[0], shown.at(-1)); if (n !== asked) return;
  failedAt = got.length ? 0 : performance.now();
  ui.text.removeAttribute('aria-busy');
  ui.text.replaceChildren(...shown.flatMap((p, i) => { const body = el('div', 'bk-page', got[i] == null ? 'The text of this page couldn\'t be read.' : got[i] || 'No text on this page.'); body.dir = 'auto'; return [el('h3', 'bk-n', `Page ${p}`), body]; }));
  ui.text.scrollTop = 0;
}
/** How far the visitor stands from the book's edge, across the ground. */
function farFrom(o, v) {
  const [lo, hi] = bookBox(v), at = o.worldToLocal(_at.set(myState.pos.x, myState.pos.y, myState.pos.z));
  at.set(Math.min(hi[0], Math.max(lo[0], at.x)), 0, Math.min(hi[2], Math.max(lo[2], at.z))); o.localToWorld(at);
  return Math.hypot(at.x - myState.pos.x, at.z - myState.pos.z);
}
function stillHere() {
  if (!frame.visible) { clearInterval(watch); return; }
  if (failedAt && performance.now() - failedAt > ASK_AGAIN_MS) { failedAt = 0; painted = ''; paint(); }
  if (current == null || CONFIG.spectate || photoMode) return;
  const o = entities.get(current); if (!o) { closeReader(); return; }
  if (farFrom(o, bookOf(current)) > LET_GO_M) closeReader();
}

/** Why the window can't show `id` from here, in words after its name, or null: it reaches as far as E does. */
export function readBars(id) {
  const v = bookOf(id), o = entities.get(id); if (!v || !o) return 'isn\'t a book';
  return id === current || CONFIG.spectate || farFrom(o, v) <= USE_REACH ? null : 'is out of reach: walk up to it';
}
/** Shows the open pages of the book `id` as text; `focus` gives the window the keyboard. False when it is no book. */
export function openReader(id, { focus = false } = {}) {
  if (!bookOf(id)) return false;
  build(); current = id;
  if (xrActive()) { paint(); showXRPanel(ID, true); } else { frame.show(); paintDock(); }
  if (focus) ui.text.focus({ preventScroll: true });
  return true;
}
export function closeReader() {
  if (!frame) return;
  if (frame.el.contains(document.activeElement)) document.activeElement.blur();
  current = null; painted = told = ''; asked++; ui.said.textContent = '';
  if (xrActive()) showXRPanel(ID, false); else if (frame.visible) frame.hide();
  paintDock();
}
/** The reader window: made when the first book arrives, so a world without one has no menu row for it. */
export function initBookReader() {
  claimEscape(() => (frame?.el.contains(document.activeElement) ? ID : null));
  registerXRPanel({ id: ID, title: 'book', dispatch: (k) => { void act(k); },
    fields: () => { const v = bookOf(current); if (!v) return [{ t: 'info', label: '', value: 'no book open' }];
      return [{ t: 'info', label: nameOf(current) ?? 'book', value: bookState(v) }, ...(v.open ? [['next', 'next page'], ['prev', 'previous page'], ['first', 'first page'], ['last', 'last page'], ['close', 'close book']] : [['open', 'open book']]).map(([k, label]) => ({ t: 'btn', k, label }))]; } });
  bus.on('comp', ({ id, type, data }) => { if (type === 'book' && data) build(); if (id !== current || (type !== 'book' && type !== 'label')) return; if (bookOf(id)) paint(); else closeReader(); });
  bus.on('entity', ({ id, kind }) => { if (kind === 'remove' && id === current) { const read = frame?.visible, say = 'The book you were reading is gone.'; closeReader(); if (read) { toast(say); ui.said.textContent = say; } } });
  bus.on('world-reset', () => closeReader());
  bus.on('xr:domquads', () => { if (current == null) showXRPanel(ID, false); });
  bus.on('use-prompt', ({ id, action, ok, text }) => { if (!ok && text && id === current && ui) ui.said.textContent = text; if (!ok || !bookOf(id)) return; if (action === 'open') openReader(id); else if (action === 'close') { if (id === current) closeReader(); } else if (frame?.visible) { current = id; paint(); } });
}
