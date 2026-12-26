import { onScreen } from '../render/frame-budget.js';
import { rsvg } from './icons.js';
import { bus } from '../base.js';

let strip = null, pop = null;
let openId = null;
const chips = new Map();

function ensure() {
  if (strip) return;
  strip = document.createElement('div');
  strip.id = 'hudstatus';
  strip.setAttribute('role', 'status');
  pop = document.createElement('div');
  pop.id = 'stpop'; pop.className = 'panel'; pop.hidden = true;
  pop.setAttribute('role', 'dialog');
  document.body.append(strip, pop);
  addEventListener('resize', place);
  bus.on('dock-moved', place);
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && openId) { e.preventDefault(); collapse(); } });   // on document: before the window's cancel fallback
  document.addEventListener('pointerdown', (e) => {
    if (!openId || pop.contains(e.target) || chips.get(openId)?.el.contains(e.target)) return;
    collapse();
  }, true);
  setInterval(() => { if (chips.size && onScreen()) place(); }, 2000);
}

export function statusChip({ id, level = 'attn', label, title = label, body = '', lines = null, actions, open = false } = {}) {
  if (!id || !label) throw new Error('statusChip: id and label required');
  if (typeof document === 'undefined') return;
  ensure();
  let c = chips.get(id);
  if (!c) {
    const el = document.createElement('button');
    el.type = 'button'; el.className = 'stchip'; el.id = `stchip-${id}`;
    el.dataset.chip = id;
    el.setAttribute('aria-expanded', 'false');
    el.setAttribute('aria-controls', 'stpop');
    el.onclick = () => (openId === id ? collapse() : expand(id));
    strip.appendChild(el);
    c = { el, spec: null };
    chips.set(id, c);
  }
  c.spec = { id, level: level === 'err' ? 'err' : 'attn', label, title, body, lines: Array.isArray(lines) ? lines : null, actions: actions ?? [{ label: 'got it' }] };
  c.el.dataset.level = c.spec.level;
  c.el.innerHTML = `<span class="st-label"></span>${rsvg('info', 12)}`;
  c.el.querySelector('.st-label').textContent = label;
  c.el.title = '';
  c.el.setAttribute('aria-label', `${title} — details`);
  place();
  if (openId === id) paintPop(); else if (open) expand(id);
  requestAnimationFrame?.(place);
}

export function clearStatusChip(id) {
  const c = chips.get(id);
  if (!c) return;
  if (openId === id) collapse();
  c.el.remove();
  chips.delete(id);
  place();
}

/** Re-seat the strip now (edit/layout.js calls it once the builder's menu bar is laid out). */
export const placeStatusChips = () => place();

function expand(id) {
  if (openId && openId !== id) chips.get(openId)?.el.setAttribute('aria-expanded', 'false');
  openId = id;
  chips.get(id).el.setAttribute('aria-expanded', 'true');
  paintPop();
  pop.hidden = false;
  placePop();
}

function collapse() {
  if (!openId) return;
  chips.get(openId)?.el.setAttribute('aria-expanded', 'false');
  openId = null;
  pop.hidden = true;
}

function paintPop() {
  const { spec } = chips.get(openId);
  pop.dataset.level = spec.level;
  pop.innerHTML = '<b></b><div class="st-body"></div><div class="st-btns"></div>';
  pop.querySelector('b').textContent = spec.title;
  const bodyEl = pop.querySelector('.st-body');
  if (spec.lines?.length) {
    const ul = document.createElement('ul');
    ul.className = 'st-list';
    for (const line of spec.lines) {
      const li = document.createElement('li');
      li.textContent = line;
      ul.appendChild(li);
    }
    bodyEl.appendChild(ul);
  } else {
    const p = document.createElement('p');
    p.textContent = spec.body;
    bodyEl.appendChild(p);
  }
  const btns = pop.querySelector('.st-btns');
  for (const a of spec.actions) {
    const b = document.createElement('button');
    b.type = 'button'; b.textContent = a.label;
    b.onclick = () => {
      const id = openId;
      try { a.run?.(); } catch (e) { console.error(`[statuschips] ${id}: ${a.label}`, e); }
      if (a.clear) clearStatusChip(id); else collapse();
    };
    btns.appendChild(b);
  }
}

const GAP = 8;
function visible(el) {
  if (!el) return null;
  const r = el.getBoundingClientRect();
  if (!r.width || getComputedStyle(el).display === 'none' || el.style.visibility === 'hidden') return null;
  return r;
}

function applyCompact(room) {
  strip.classList.remove('compact');
  strip.style.maxWidth = '';
  const fullW = strip.scrollWidth || strip.offsetWidth;
  const compact = chips.size > 0 && room > 0 && fullW > room;
  strip.classList.toggle('compact', compact);
  for (const { el, spec } of chips.values()) el.title = compact ? spec.label : '';
  strip.style.maxWidth = room > 0 ? `${Math.round(room)}px` : '';
}

function place() {
  if (!strip) return;
  strip.hidden = chips.size === 0;
  const editTop = visible(document.querySelector('.edit-top:not([hidden])'));
  const edge = editTop ? 'left' : (document.getElementById('dock')?.dataset.edge || 'left');
  strip.dataset.edge = edge;
  strip.classList.toggle('in-bar', !!editTop);
  const hud = visible(document.getElementById('menu-button'));
  if ((!hud && !editTop) || !chips.size) { if (openId) placePop(); return; }
  const glyphs = ['#micbtn', '#earbtn', '#xrbtn'].map((s) => visible(document.querySelector(s))).filter(Boolean);
  const vert = edge === 'left' || edge === 'right';
  if (editTop) {
    // Builder mode: stay strictly on one single line inside .edit-top between left controls and right-aligned controls
    // (leave (B) / active-tool label) so chips never overlap a button or hang below the bar.
    const cy = editTop.top + editTop.height / 2;
    let hi = hud ? hud.right : editTop.left;
    for (const g of glyphs) if (g.top <= cy && g.bottom >= cy) hi = Math.max(hi, g.right);
    let end = editTop.right - 8;
    for (const b of document.querySelectorAll('.edit-top:not([hidden]) > *')) {
      const r = visible(b); if (!r) continue;
      if (b.matches('.build-mode-label, .edit-ro-leave')) end = Math.min(end, r.left - GAP);
      else hi = Math.max(hi, r.right);
    }
    const room = Math.max(0, end - hi - GAP);
    applyCompact(room);
    const h = strip.offsetHeight || 22;
    strip.style.left = `${Math.round(hi + GAP)}px`;
    strip.style.top = `${Math.round(cy - h / 2)}px`;
  } else if (vert) {
    const cy = hud.top + hud.height / 2;
    let lo = hud.left, hi = hud.right;
    for (const g of glyphs) if (g.top <= cy && g.bottom >= cy) { lo = Math.min(lo, g.left); hi = Math.max(hi, g.right); }
    let end = edge === 'right' ? 0 : innerWidth;
    for (const sel of ['#command-bar-pill', '.frame[data-frame="actions"]']) {
      const ob = visible(document.querySelector(sel));
      if (!ob || ob.top > cy + 12 || ob.bottom < cy - 12) continue;
      if (edge === 'right') { if (ob.right <= lo) end = Math.max(end, ob.right + GAP); }
      else { if (ob.left >= hi) end = Math.min(end, ob.left - GAP); }
    }
    const room = Math.max(0, edge === 'right' ? lo - GAP - end : end - hi - GAP - (end === innerWidth ? 4 : 0));
    applyCompact(room);
    const w = strip.offsetWidth;
    const h = strip.firstElementChild?.offsetHeight || strip.offsetHeight || 22;
    const x = edge === 'right' ? lo - GAP - w : hi + GAP;
    strip.style.left = `${Math.round(Math.max(4, Math.min(x, innerWidth - w - 4)))}px`;
    strip.style.top = `${Math.round(cy - h / 2)}px`;
  } else {
    const cx = hud.left + hud.width / 2;
    let lo = hud.top, hi = hud.bottom;
    for (const g of glyphs) if (g.left <= cx && g.right >= cx) { lo = Math.min(lo, g.top); hi = Math.max(hi, g.bottom); }
    strip.classList.remove('compact');
    for (const { el } of chips.values()) el.title = '';
    strip.style.maxWidth = '';
    const h = strip.offsetHeight;
    const y = edge === 'bottom' ? lo - GAP - h : hi + GAP;
    strip.style.left = `${Math.round(Math.max(4, hud.left))}px`;
    strip.style.top = `${Math.round(Math.max(4, Math.min(y, innerHeight - h - 4)))}px`;
  }
  if (openId) placePop();
}

function placePop() {
  const c = chips.get(openId)?.el.getBoundingClientRect();
  if (!c) return;
  const w = pop.offsetWidth, h = pop.offsetHeight;
  const below = c.bottom + 6 + h <= innerHeight - 8 || c.top - 6 - h < 8;
  const x = Math.max(8, Math.min(c.left, innerWidth - w - 8));
  pop.style.left = `${Math.round(x)}px`;
  pop.style.top = `${Math.round(below ? c.bottom + 6 : c.top - 6 - h)}px`;
  pop.dataset.side = below ? 'below' : 'above';
}

const OFFLINE_AFTER_MS = 5000;   // a short drop mends itself without a word

/** Says in words that this page isn't in the world: a refused or lost socket otherwise looks like a working world. */
function paintOffline(downSince) {
  const show = downSince != null && performance.now() - downSince >= OFFLINE_AFTER_MS;
  if (show === chips.has('offline')) return;
  if (!show) { clearStatusChip('offline'); return; }
  statusChip({ id: 'offline', level: 'err', label: 'Can’t connect, still trying…', title: 'Not connected to this world',
    body: 'You can look around, but nobody can see you move and you can’t build. If you write in the chat, your message is sent when the connection is back. This page keeps trying by itself.' });
}

export function paintHud(status, downSince = null) {
  paintOffline(downSince);
  const hud = document.getElementById('menu-button');
  if (!hud) return;
  hud.classList.toggle('net-live', status === 'live');
  hud.classList.toggle('net-wait', status === 'connecting' || status === 'retrying');
  hud.title = status === 'live' ? 'eidoverse — menu' : `eidoverse — ${status}…`;
}
