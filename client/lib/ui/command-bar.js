import { onScreen } from '../render/frame-budget.js';
import { list, grouped } from './actions.js';
import { svg, has, rsvg, hasLine, fsvg, hasFill } from './icons.js';
import { escapeHtml as esc } from './markup.js';
import { bus } from '../base.js';
import { focusWorld } from './keys-focus.js';
import { moveLabel, commandIs, keyLabel } from '../../../shared/input.js';

const SEEN_LS = 'ew-command-bar-seen', LEGACY_SEEN_LS = 'ew-lantern-seen';
export const COMMAND_BAR_SETTLE_MS = 60_000;
const isMac = typeof navigator !== 'undefined' && /Mac|iP(hone|ad|od)/.test(navigator.platform || navigator.userAgent || '');
export const CHORD = keyLabel('key:command-bar', { mac: isMac });

let root = null, input = null, listEl = null, pill = null;
let pillState = 'neutral';   // 'expanded' (first 60 s unseen) -> 'glow' (icon-only glowing until clicked) -> 'neutral'
let settleTimer = null;
let rows = [];
let sel = 0;
let best = -1;
let moved = false;
let prevFocus = null;
let deps = { submit: () => {} };


export const isCommandBarOpen = () => !!root && !root.hidden;

export function openCommandBar(text = '') {
  if (!root) return;
  if (root.hidden) prevFocus = document.activeElement;
  place();
  root.hidden = false;
  pill?.classList.add('open');
  document.body.classList.add('command-bar-open');
  input.value = text;
  render.lastQ = null;
  render();
  input.focus();
  try { localStorage.setItem(SEEN_LS, '1'); } catch { /* private mode */ }
  setPillState('neutral');
  bus.emit('command-bar');
}

export function closeCommandBar() {
  if (!root || root.hidden) return;
  root.hidden = true;
  pill?.classList.remove('open');
  document.body.classList.remove('command-bar-open');
  // only while the line still holds focus (a click that moved it elsewhere keeps it there), and only to
  // a field someone was typing in (the chat line): a focused button — the pill, the rail's search entry —
  // would take the next Enter or Space as its own click instead of letting it reach the world's keys
  if (document.activeElement === input) {
    if (prevFocus?.isConnected && prevFocus !== input && prevFocus.matches?.('input, textarea, [contenteditable=""], [contenteditable="true"]')) prevFocus.focus();
    else focusWorld(input);
  }
  prevFocus = null;
  bus.emit('command-bar');
}

function iconHtml(icon) {
  if (icon && hasLine(icon)) return rsvg(icon, 16);
  if (icon && has(icon)) return svg(icon, 16);
  if (icon && hasFill(icon)) return fsvg(icon, 16);
  if (icon && /[^\x00-\x7f]/.test(icon)) return `<span class="ln-emo">${esc(icon)}</span>`;
  return '<span class="ln-dot"></span>';
}

function commandRow(a) {
  const help = String(a.detail ?? '');
  const m = help.match(/^\/\S+\s*(.*?)\s+—\s+(.*)$/);
  const args = m ? m[1] : '';
  const what = m ? m[2] : help;
  return { title: what || a.title, sub: args, badge: a.title };
}

function build(q) {
  const out = [];
  if (q.startsWith('/')) {
    out.push({ group: null, rows: [{ kind: 'raw', title: `run ${q}`, icon: 'chat-circle' }] });
    const word = q.slice(1).split(/\s+/)[0];
    const cmds = list(word).filter((r) => r.action.group === 'commands' && r.action.title.startsWith(`/${word}`));
    if (cmds.length) out.push({ group: 'commands', rows: cmds.map(toRow) });
    return out;
  }
  const results = list(q, { limit: q ? 30 : 200 });
  const groups = grouped(results).map(({ group, rows: rs }) => ({ group, rows: rs.map(toRow) }));
  if (!q) return groups;
  const say = { group: null, rows: [{ kind: 'say', title: `say “${q}” in chat`, icon: 'chat-circle' }] };
  return [say, ...groups];
}
function toRow({ action: a }) {
  if (a.group === 'commands') return { kind: 'action', action: a, icon: a.icon, ...commandRow(a) };
  return { kind: 'action', action: a, title: a.title, sub: a.detail ?? '', badge: a.key ?? '', icon: a.icon };
}

function lit(title, q) {
  const t = String(title);
  if (!q || q.startsWith('/')) return esc(t);
  const i = t.toLowerCase().search(new RegExp(`(^|[\\s/·(-])${q.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`));
  if (i < 0) return esc(t);
  const s = i === 0 && t.toLowerCase().startsWith(q.toLowerCase()) ? 0 : i + 1;
  return `${esc(t.slice(0, s))}<u>${esc(t.slice(s, s + q.length))}</u>${esc(t.slice(s + q.length))}`;
}

let gen = 0;   // in each row's id: a new list is a new row to a screen reader, even at the same place
const rowId = (i) => `ln-row-${gen}-${i}`;
/** Tell a screen reader which row is chosen: focus stays in the line you type in. */
function pointAt() { if (rows.length) input.setAttribute('aria-activedescendant', rowId(sel)); else input.removeAttribute('aria-activedescendant'); }
function rowHtml(r, i, q) {
  const on = i === sel;
  let act = '';
  if (r.kind === 'say') act = moved ? '' : 'Enter';
  else if (r.kind === 'raw') act = on ? 'Enter' : '';
  else if (on) act = moved || q.startsWith('/') ? 'Enter' : 'Tab';
  const keys = (r.badge ? `<kbd class="ln-key">${esc(r.badge)}</kbd>` : '')
    + (act ? `<kbd class="ln-do">${act}</kbd>` : '');
  return `<div class="ln-row ${r.kind}${on ? ' sel' : ''}" role="option" id="${rowId(i)}" data-i="${i}" aria-selected="${on}"`
    + ` data-title="${esc(r.action?.title ?? r.title)}">`
    + `<span class="ln-ic">${iconHtml(r.icon)}</span>`
    + `<span class="ln-name"><span class="ln-title">${r.kind === 'action' ? lit(r.title, q) : esc(r.title)}</span>`
    + `${r.sub ? `<em class="ln-sub">${esc(r.sub)}</em>` : ''}</span>`
    + `<span class="ln-keys">${keys}</span></div>`;
}

function render() {
  const q = input.value.trim();
  const groups = build(q);
  rows = groups.flatMap((g) => g.rows);
  if (q !== render.lastQ) {
    moved = false;
    best = rows.findIndex((r) => r.kind === 'action' || r.kind === 'raw');
    sel = Math.max(0, best);
  }
  sel = Math.min(sel, Math.max(0, rows.length - 1));
  render.lastQ = q; gen++;
  let i = 0, html = '';
  for (const g of groups) {
    if (g.group) html += `<div class="ln-group">${esc(g.group)}</div>`;
    for (const r of g.rows) html += rowHtml(r, i++, q);
  }
  listEl.innerHTML = html || '<div class="ln-empty">No matching commands or actions</div>';
  listEl.querySelector('.ln-row.sel')?.scrollIntoView({ block: 'nearest' });
  pointAt();
}

function select(i, byPerson) {
  if (!rows.length) return;
  sel = (i + rows.length) % rows.length;
  if (byPerson) moved = sel !== best || moved;
  const q = input.value.trim();
  for (const el of listEl.querySelectorAll('.ln-row')) {
    const n = Number(el.dataset.i);
    el.outerHTML = rowHtml(rows[n], n, q);
  }
  listEl.querySelector('.ln-row.sel')?.scrollIntoView({ block: 'nearest' });
  pointAt();
}

function runRow(r) {
  const q = input.value.trim();
  if (!r) return;
  if (r.kind === 'raw' || r.kind === 'say') { if (q) { closeCommandBar(); deps.submit(q); } return; }
  const a = r.action;
  if (typeof a.fill === 'string' && typeof a.run !== 'function') {
    input.value = a.fill; render(); input.focus(); return;
  }
  closeCommandBar();
  try { a.run(); } catch (e) { console.error(`[command-bar] ${a.id} failed`, e); }
}

function onEnter() {
  const q = input.value.trim();
  if (q.startsWith('/') || moved || !q) { if (moved || q) runRow(rows[sel]); return; }
  closeCommandBar(); deps.submit(q);
}

const POS_LS = 'ew-command-bar-pos', LEGACY_POS_LS = 'ew-lantern-pos';
let spot = null;
try { spot = JSON.parse(localStorage.getItem(POS_LS) || localStorage.getItem(LEGACY_POS_LS) || 'null'); } catch { /* private mode */ }
let lastX = null;
const PILL_B = 24, PILL_H = 36, EDGE = 8;
const setVar = (k, v) => { const r = document.documentElement.style; if (v == null) r.removeProperty(k); else if (r.getPropertyValue(k) !== v) r.setProperty(k, v); };
function place() {
  if (!root || innerWidth <= 600) {
    if (lastX !== null) { for (const k of ['--ln-x', '--ln-b', '--ln-px', '--ln-t']) setVar(k, null); lastX = null; }
    root?.classList.remove('down');
    return;
  }
  let x = innerWidth / 2, b = PILL_B;
  const pw = pill?.offsetWidth ?? 0;
  const ph = pill?.offsetHeight || PILL_H;
  if (spot) {
    x = Math.min(Math.max(spot.x * innerWidth, pw / 2 + EDGE), innerWidth - pw / 2 - EDGE);
    b = Math.min(Math.max(spot.b, EDGE), innerHeight - ph - EDGE);
  } else {
    const line = document.getElementById('chatline');
    const frame = line?.closest('.frame');
    // (frames are position:fixed, so offsetParent can't say whether one shows; its computed display can)
    const c = line && frame && getComputedStyle(frame).display !== 'none' ? line.closest('.chat-compose')?.getBoundingClientRect() : null;
    if (c && c.width > 0 && c.top < innerHeight) {
      const half = Math.max(pw, root.hidden ? 0 : root.offsetWidth, Math.min(580, innerWidth - 24)) / 2;
      const lo = x - half - 12, hi = x + half + 12;
      if (hi > c.left && lo < c.right) {
        const right = [c.right + 12, innerWidth - 12], left = [12, c.left - 12];
        const span = right[1] - right[0] >= left[1] - left[0] ? right : left;
        x = Math.round((span[0] + span[1]) / 2);
      }
    }
  }
  x = Math.round(x); b = Math.round(b);
  lastX = x;
  setVar('--ln-x', `${x}px`);
  setVar('--ln-b', spot ? `${b}px` : null);
  const half = Math.min(580, innerWidth - 24) / 2;
  setVar('--ln-px', `${Math.round(Math.min(Math.max(x, half + 12), innerWidth - half - 12))}px`);
  const down = !!spot && innerHeight - b - ph / 2 < innerHeight / 2;
  root.classList.toggle('down', down);
  setVar('--ln-t', down ? `${innerHeight - b - ph}px` : null);
}
/** Reset layout: the resting line goes back to its default spot. */
export function resetPillPlace() {
  spot = null;
  try { localStorage.removeItem(POS_LS); localStorage.removeItem(LEGACY_POS_LS); } catch { /* private mode */ }
  place();
}

let dragged = false;
function initPillDrag() {
  pill.addEventListener('pointerdown', (e) => {
    const b = document.body.classList;
    dragged = false;
    if (e.button !== 0 || !b.contains('arranging') || b.contains('ui-locked') || innerWidth <= 600) return;
    const sx = e.clientX, sy = e.clientY;
    const x0 = parseFloat(document.documentElement.style.getPropertyValue('--ln-x')) || innerWidth / 2;
    const b0 = parseFloat(document.documentElement.style.getPropertyValue('--ln-b')) || PILL_B;
    let moving = false;
    try { pill.setPointerCapture(e.pointerId); } catch { /* synthetic, or gone */ }
    const move = (ev) => {
      const dx = ev.clientX - sx, dy = ev.clientY - sy;
      if (!moving && Math.hypot(dx, dy) < 4) return;
      moving = true;
      spot = { x: (x0 + dx) / innerWidth, b: b0 - dy };
      place();
      spot = { x: parseFloat(document.documentElement.style.getPropertyValue('--ln-x')) / innerWidth,
        b: parseFloat(document.documentElement.style.getPropertyValue('--ln-b')) };
    };
    const up = () => {
      pill.removeEventListener('pointermove', move); pill.removeEventListener('pointerup', up); pill.removeEventListener('pointercancel', up);
      if (!moving) return;
      dragged = true;
      try { localStorage.setItem(POS_LS, JSON.stringify({ x: +spot.x.toFixed(4), b: Math.round(spot.b) })); } catch { /* private mode */ }
    };
    pill.addEventListener('pointermove', move); pill.addEventListener('pointerup', up); pill.addEventListener('pointercancel', up);
  });
}

// THE RESTING LINE'S TWO PERMISSIONS. PINNED (the default) = the pill rests bottom-centre; unpinned = no resting pill,
// but Ctrl/Cmd+K and the rail's search entry still open the lantern. QUIET = Tab put the panels away (windows.js
// panelsToggle, relayed by ui.js): the pill goes and comes back with them. Either hides it, as a class (index.html:
// display:none — the pill's own display:flex would beat [hidden]); the hint bar keeps the spot either way.
const PIN_LS = 'ew-command-bar-pinned', LEGACY_PIN_LS = 'ew-lantern-pinned';
let pinned = true;
try { const raw = localStorage.getItem(PIN_LS) ?? localStorage.getItem(LEGACY_PIN_LS); pinned = raw !== '0'; } catch { /* private mode */ }
let quiet = false;
export const pillPinned = () => pinned;
export const pillQuiet = () => quiet;
export function setPillPinned(v) {
  pinned = !!v;
  try { localStorage.setItem(PIN_LS, pinned ? '1' : '0'); } catch { /* private mode */ }
  paintRest();
}
export function setPillQuiet(v) { quiet = !!v; paintRest(); }
function paintRest() {
  pill?.classList.toggle('unpinned', !pinned);
  pill?.classList.toggle('quiet', quiet);
}

const EMARK = () => fsvg('lantern', 20) || '∃';
const SEARCH_MARK = () => rsvg('magnifying-glass', 18) || EMARK();

/** Active controls read dynamically from shared/input.js BINDINGS at render time (never hard-coded strings). */
export function commandBarControls({ mac = isMac } = {}) {
  return [
    { keys: moveLabel().keys, label: 'move' },
    { keys: keyLabel('jump', { mac }), label: 'jump' },
    { keys: keyLabel('key:command-bar', { mac }), label: 'search' },
  ].filter((c) => c.keys);
}

function setPillState(next) {
  if (next === 'neutral' && settleTimer) { clearTimeout(settleTimer); settleTimer = null; }
  pillState = next;
  if (!pill) return;
  pill.dataset.state = next;
  pill.classList.toggle('fresh', next === 'expanded');
  pill.classList.toggle('glow', next === 'glow');
  pill.classList.toggle('settled', next !== 'expanded');
  paintPill();
  place();
}

function paintPill() {
  const controls = commandBarControls();
  const chord = keyLabel('key:command-bar', { mac: isMac }) || CHORD;
  const controlsText = controls.map((c) => `${c.keys} ${c.label}`).join(' · ');
  pill.title = pillState === 'expanded'
    ? `Search & commands (${chord})`
    : `Search & commands (${chord}) — ${controlsText}`;
  pill.setAttribute('aria-label', pill.title);
  const textHtml = pillState === 'expanded'
    ? `<span class="lp-text">${controls.map((c) => `<kbd>${esc(c.keys)}</kbd> ${esc(c.label)}`).join(' · ')}</span>`
    : '';
  pill.innerHTML = `<span class="lp-glyph" aria-hidden="true">${EMARK()}</span>${textHtml}`;
}

export function initCommandBar({ submit, settleMs = COMMAND_BAR_SETTLE_MS } = {}) {
  if (root) return;
  deps = { submit: submit ?? deps.submit };

  root = document.createElement('div');
  root.id = 'command-bar'; root.className = 'panel'; root.hidden = true;
  root.innerHTML = `<div class="ln-head"><span class="ln-mark" aria-hidden="true">${SEARCH_MARK()}</span>`
    + '<input class="ln-input" type="text" autocomplete="off" spellcheck="false" aria-label="Search or say anything" role="combobox" aria-expanded="true" aria-autocomplete="list" aria-controls="ln-list" aria-describedby="ln-foot">'
    + `<kbd class="ln-esc">${esc(keyLabel('cancel'))}</kbd></div>`
    + '<div class="ln-list" id="ln-list" role="listbox" aria-label="commands and actions"></div>'
    + '<div class="ln-foot" id="ln-foot"><span><kbd>↑↓</kbd>pick</span><span><kbd>Tab</kbd>do it</span><span><kbd>Enter</kbd>say it</span>'
    + '<span class="ln-grow"></span><span><kbd>/</kbd>commands</span></div>';
  input = root.querySelector('.ln-input');
  listEl = root.querySelector('.ln-list');
  input.placeholder = 'Search commands and actions, or type to chat…';
  document.body.appendChild(root);

  pill = document.createElement('button');
  pill.id = 'command-bar-pill'; pill.className = 'panel'; pill.dataset.commandBarToggle = '';
  let seen = false; try { seen = (localStorage.getItem(SEEN_LS) ?? localStorage.getItem(LEGACY_SEEN_LS)) === '1'; } catch { /* private mode */ }
  setPillState(seen ? 'neutral' : 'expanded');
  if (!seen && settleMs > 0) {
    settleTimer = setTimeout(() => { settleTimer = null; if (pillState === 'expanded') setPillState('glow'); }, settleMs);
  }
  paintRest();
  pill.onclick = () => { if (dragged) { dragged = false; return; } isCommandBarOpen() ? closeCommandBar() : openCommandBar(); };
  initPillDrag();
  document.body.appendChild(pill);
  root.querySelector('.ln-esc').addEventListener('pointerdown', (e) => { e.preventDefault(); closeCommandBar(); });

  input.addEventListener('input', render);
  input.addEventListener('keydown', (e) => {
    e.stopPropagation();
    if (e.key === 'ArrowDown') { e.preventDefault(); select(sel + 1, true); }   // keys: none — the command bar's own ↑↓ through its rows
    else if (e.key === 'ArrowUp') { e.preventDefault(); select(sel - 1, true); }   // keys: none — the command bar's own ↑↓ through its rows
    else if (e.key === 'Enter') { e.preventDefault(); onEnter(); }
    else if (e.key === 'Tab') { e.preventDefault(); if (!e.shiftKey && rows[sel]?.kind !== 'say') runRow(rows[sel]); }
    else if (e.key === 'Escape') { e.preventDefault(); closeCommandBar(); }
  });
  for (const t of ['pointerdown', 'mousedown']) root.addEventListener(t, (e) => { if (e.target !== input) e.preventDefault(); });
  listEl.addEventListener('pointermove', (e) => {
    const r = e.target.closest('.ln-row');
    if (r && Number(r.dataset.i) !== sel) select(Number(r.dataset.i), true);
  });
  listEl.addEventListener('pointerleave', () => { if (moved) { moved = false; select(Math.max(0, best), false); } });
  listEl.addEventListener('click', (e) => {
    const r = e.target.closest('.ln-row');
    if (r) runRow(rows[Number(r.dataset.i)]);
  });
  input.addEventListener('blur', () => setTimeout(() => {
    if (isCommandBarOpen() && !root.contains(document.activeElement) && !document.activeElement?.closest?.('[data-command-bar-toggle]')) closeCommandBar();
  }, 120));

  addEventListener('keydown', (e) => {
    if (!commandIs(e, 'key:command-bar') || e.altKey || e.shiftKey) return;   // the table binds it as Mod+K (Ctrl or ⌘)
    if (document.querySelector('.scrim.open')) return;
    e.preventDefault(); e.stopPropagation();
    if (isCommandBarOpen()) closeCommandBar(); else openCommandBar();
  }, true);

  place();
  addEventListener('resize', place);
  setInterval(() => { if (onScreen()) place(); }, 500);
}
