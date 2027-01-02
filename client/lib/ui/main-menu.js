import { chooseClient } from './lite-choice.js';
import { confirmCenter, askCenter } from '../edit/confirm-center.js';
import { travelTo, copyWorldLink } from '../world-travel.js';
import { bus, CONFIG, forgetRememberedWorlds } from '../base.js';
import { versionReady } from '../version.js';
import { resizeZoneAt, getFrame, isLocked, setLocked } from './windows.js';
import { flipMic, flipEar, micLive, earOn, glyphPinned, setGlyphPinned, micGlyph, micIndicator, earGlyph, xrGlyph, xrGlyphAvailable, flipXr } from '../audio/mic-toggle.js';
import { fsvg } from './icons.js';
import { paint, escapeHtml } from './markup.js';
import { register as registerAction } from './actions.js';
import { openCommandBar, closeCommandBar, isCommandBarOpen, CHORD, pillPinned, setPillPinned } from './command-bar.js';
import { el, openOverlay, resetHudLayout, toast, toggleHelp } from './ui.js';
import { SEARCH_ENTRY, DOCK_NAME, bindMenu, dockEntries, iconOf, paintDock, pins, savePins } from './dock.js';
import { keyLabel } from '../../../shared/input.js';
const $ = (id) => document.getElementById(id);

addEventListener('keydown', (e) => { if (e.key === 'Alt') document.body.classList.add('altgrab'); });
addEventListener('keyup', (e) => { if (e.key === 'Alt') document.body.classList.remove('altgrab'); });
addEventListener('blur', () => document.body.classList.remove('altgrab'));

let menuSrc = { buildRights: () => false, loginUrl: () => null };
export function setMenuSources(src) { menuSrc = { ...menuSrc, ...src }; if (!mainMenuEl()?.hidden) paintMainMenu(); }

const NEEDS_RIGHTS = 'needs build rights in this world';
const SAVE_WHY = 'not yet — changes save automatically; save points need server support. Owners can copy with /fork <name>.';
const LOAD_WHY = 'not yet — restoring saved worlds needs server support. Copies made with /fork open as ?world=<name>.';
const NO_LOGIN = 'this server has no sign-in — it admits by join token';
const AWAY_MS = 450;
let away = null;   // the mouse-away close; it belongs to one opening of the menu, so toggleMainMenu clears it
const disarm = () => { clearTimeout(away); away = null; };

const mainMenuEl = () => document.getElementById('main-menu');
const subEl = () => document.getElementById('main-menu-sub');
let subFor = null;
let subCloseT = null;
let layoutBar = null;

const isLayoutMode = () => document.body.classList.contains('arranging');
function setLayoutMode(on) {
  document.body.classList.toggle('arranging', !!on);
  paintLayoutBar();
  paintMainMenu();
}
function paintLayoutBar() {
  if (!layoutBar) return;
  layoutBar.hidden = !isLayoutMode();
  if (!layoutBar.hidden) anchorBeside(layoutBar);
}

function initMainMenu() {
  el.menuButton.onclick = () => toggleMainMenu();
  const m = mainMenuEl();
  let s = subEl();
  if (!s) { s = document.createElement('div'); s.id = 'main-menu-sub'; s.className = 'panel'; s.hidden = true; m.after(s); }
  s.addEventListener('pointerenter', () => clearTimeout(subCloseT));
  for (const box of [m, s]) {
    box.setAttribute('role', 'menu');
    box.addEventListener('mousedown', (e) => { if (e.target.closest?.('.mpin')) e.preventDefault(); });
  }
  layoutBar = document.createElement('div');
  layoutBar.id = 'layoutbar'; layoutBar.className = 'panel'; layoutBar.hidden = true;
  layoutBar.innerHTML = `${fsvg('arrows-out-cardinal', 14)}<span>HUD layout — drag panels, the rail's grip, the resting line</span><kbd>${escapeHtml(keyLabel('cancel'))}</kbd><button class="lb-done">done</button>`;
  layoutBar.querySelector('.lb-done').onclick = () => setLayoutMode(false);
  document.body.appendChild(layoutBar);
  addEventListener('resize', () => { paintLayoutBar(); if (!m.hidden) { anchorBeside(m); placeSub(); } });
  bus.on('dock-moved', () => { paintLayoutBar(); if (!m.hidden) { anchorBeside(m); placeSub(); } });
  bus.on('mic:indicator', () => paintMainMenu());

  document.addEventListener('keydown', (e) => {   // on document: before the window's cancel fallback (controller.js)
    if (e.key !== 'Escape') return;
    if (!m.hidden) { if (subFor) closeSub(); else toggleMainMenu(false); }
    else if (isLayoutMode()) setLayoutMode(false);
    else return;
    e.preventDefault();
  });
  addEventListener('pointerdown', (e) => {
    const t = e.target instanceof Element ? e.target : null;
    if (!m.hidden && !t?.closest('#main-menu, #main-menu-sub, #menu-button')) toggleMainMenu(false);
    if (isLayoutMode() && !el.menuButton.contains(t)) {
      const inChrome = (t && t.closest('#main-menu, #main-menu-sub, #layoutbar, .frame, #dock, .panel, .hud-pop, #micbtn, #earbtn, #xrbtn, #hudstatus'))
        || resizeZoneAt(e.clientX, e.clientY);
      if (!inChrome) setLayoutMode(false);
    }
  }, true);
  const arm = () => { if (!away) away = setTimeout(() => { away = null; toggleMainMenu(false); }, AWAY_MS); };
  document.addEventListener('pointermove', (e) => {
    if (m.hidden || e.pointerType !== 'mouse') return;
    if (e.target instanceof Element && e.target.closest('#main-menu, #main-menu-sub, #menu-button')) disarm(); else arm();
  }, true);
  document.addEventListener('pointerout', (e) => { if (!m.hidden && e.pointerType === 'mouse' && !e.relatedTarget) arm(); }, true);
  m.addEventListener('pointerenter', disarm);

async function promptTravel() {
  const raw = await askCenter({
    title: 'Go to world',
    body: `Currently in "${CONFIG.world}". Enter a world name to switch without reloading.`,
    placeholder: 'commons',
    ok: 'Go',
    cancel: 'Stay',
  });
  if (!raw) return;
  const parts = raw.trim().split(/\s+/).filter(Boolean);
  const world = parts[0];
  const spawn = parts.slice(1).join(' ') || null;
  if (world) await travelTo(world, { spawn });
}

  registerAction({ id: 'menu:travel', title: 'go to world…', group: 'world', icon: 'globe', keywords: ['travel', 'world', 'switch', 'portal', 'go'],
    detail: 'switch worlds in place without reloading', run: () => { void promptTravel(); } });
  registerAction({ id: 'world:copy-link', title: 'copy world link', group: 'world', icon: 'link', keywords: ['copy', 'link', 'url', 'share', 'world'],
    detail: 'copy a link to this world', run: () => { void copyWorldLink(); } });
  registerAction({ id: 'menu:save', title: 'save world', group: 'world', icon: 'floppy-disk', keywords: ['save', 'snapshot', 'world', 'file'],
    detail: 'not yet — it tells you why', run: () => toast(menuSrc.buildRights() ? SAVE_WHY : `save world — ${NEEDS_RIGHTS}`, 'info', 9000) });
  registerAction({ id: 'menu:load', title: 'load world', group: 'world', icon: 'folder-open', keywords: ['load', 'open', 'restore', 'world', 'file'],
    detail: 'not yet — it tells you why', run: () => toast(menuSrc.buildRights() ? LOAD_WHY : `load world — ${NEEDS_RIGHTS}`, 'info', 9000) });
  registerAction({ id: 'menu:layout', title: 'HUD layout mode', group: 'panels', icon: 'arrows-out-cardinal',
    keywords: ['layout', 'arrange', 'move', 'hud', 'panels', 'drag'], detail: 'move panels, the rail and the resting line',
    run: () => setLayoutMode(!isLayoutMode()) });
  registerAction({ id: 'menu:reset-layout', title: 'reset layout', group: 'panels', icon: 'sparkle', keywords: ['layout', 'reset', 'default', 'panels'],
    detail: 'every window back where it started', run: () => { resetHudLayout(); paintDock(); } });
  registerAction({ id: 'menu:lock', title: 'lock / unlock the layout', group: 'panels', icon: 'lock', keywords: ['layout', 'lock', 'unlock', 'panels'],
    run: () => { setLocked(!isLocked()); paintMainMenu(); } });
  registerAction({ id: 'menu:keys', title: 'keys', group: 'view', icon: 'keyboard', keywords: ['keys', 'controls', 'shortcuts', 'bindings'],
    detail: 'the key table', run: () => openKeys() });
  registerAction({ id: 'menu:about', title: 'about this build', group: 'view', icon: 'info', keywords: ['about', 'version', 'build', 'sha'],
    run: () => buildInfo().then((v) => toast(`eidoverse-worlds · ${v.lines.join(' · ')}`, 'info', 9000)) });
  registerAction({ id: 'menu:login', title: 'log in / log out', group: 'view', keywords: ['login', 'logout', 'sign in', 'sign out', 'account', 'discord'],
    run: () => { const it = loginItem(); if (it.dead) toast(it.dead, 'info'); else it.run(); } });
}

export function toggleMainMenu(force) {
  const m = mainMenuEl();
  const open = force ?? m.hidden;
  disarm();
  if (!open) { closeSub(); m.hidden = true; return; }
  m.hidden = false;
  paintMainMenu();
  anchorBeside(m);
}
const ANCHOR_GAP = 4;
function anchorBeside(node, trigger = el.menuButton) {
  const d = el.dock.getBoundingClientRect();
  const tr = trigger?.getBoundingClientRect?.();
  const h = (tr && tr.width > 0 && tr.height > 0) ? tr : d;
  const edge = el.dock.dataset.edge || 'left';
  node.style.left = node.style.top = '0px'; node.style.right = node.style.bottom = 'auto';
  const r = node.getBoundingClientRect();
  let x, y;
  if (edge === 'right') {
    x = d.left - r.width - ANCHOR_GAP;
    y = h.top + r.height <= innerHeight - 4 ? h.top : h.bottom - r.height;
  } else if (edge === 'top') {
    y = d.bottom + ANCHOR_GAP;
    x = h.left + r.width <= innerWidth - 4 ? h.left : h.right - r.width;
  } else if (edge === 'bottom') {
    y = d.top - r.height - ANCHOR_GAP;
    x = h.left + r.width <= innerWidth - 4 ? h.left : h.right - r.width;
  } else {
    x = d.right + ANCHOR_GAP;
    y = h.top + r.height <= innerHeight - 4 ? h.top : h.bottom - r.height;
  }
  node.style.left = `${Math.round(Math.max(4, Math.min(innerWidth - r.width - 4, x)))}px`;
  node.style.top = `${Math.round(Math.max(4, Math.min(innerHeight - r.height - 4, y)))}px`;
}

function openSub(id) {
  clearTimeout(subCloseT);
  const s = subEl();
  if (subFor !== id) {
    subFor = id;
    delete s.dataset.key;
    s.innerHTML = '';
    if (id === 'about') buildAbout(s); else buildPanels(s);
  }
  s.hidden = false;
  paintMainMenu();
  placeSub();
}
function closeSub() {
  clearTimeout(subCloseT);
  const s = subEl();
  if (!s) return;
  subFor = null; s.hidden = true; s.innerHTML = ''; delete s.dataset.key;
  for (const r of mainMenuEl().querySelectorAll('.mrow.subopen')) r.classList.remove('subopen');
}
function placeSub() {
  const s = subEl(), m = mainMenuEl();
  if (!s || s.hidden || !subFor) return;
  const row = m.querySelector(`.mrow[data-item="${subFor}"]`);
  if (!row) return;
  const mr = m.getBoundingClientRect(), rr = row.getBoundingClientRect();
  s.style.left = s.style.top = '0px'; s.style.maxHeight = '';
  const r = s.getBoundingClientRect();
  const right = mr.right + 2, left = mr.left - 2 - r.width;
  const fitsR = right + r.width <= innerWidth - 4, fitsL = left >= 4;
  let x, y;
  if (fitsR || fitsL) {
    x = (el.dock.dataset.edge === 'right' ? fitsL || !fitsR : !fitsR) ? left : right;
    y = Math.max(4, Math.min(innerHeight - r.height - 4, rr.top - 6));
  } else {
    x = Math.max(4, Math.min(innerWidth - r.width - 4, mr.left + 16));
    const below = innerHeight - rr.bottom - 6, above = rr.top - 6;
    const h = Math.min(r.height, Math.max(below, above));
    y = below >= Math.min(r.height, 120) || below >= above ? rr.bottom + 2 : rr.top - 2 - h;
    s.style.maxHeight = `${Math.max(0, Math.round(h))}px`;
  }
  s.style.left = `${Math.round(x)}px`; s.style.top = `${Math.round(y)}px`;
}

const fsvgOr = (name, size, fallback = 'puzzle-piece') => fsvg(name, size) || fsvg(fallback, size);
function topRow(it) {
  const row = document.createElement('button');
  row.className = `mrow${it.dead ? ' dead soft' : ''}${it.sub ? ' hassub' : ''}`;
  row.dataset.item = it.id;
  row.setAttribute('role', 'menuitem');
  const tail = it.sub ? `<span class="mcaret">${fsvg('caret-right', 10)}</span>`
    : it.key ? `<kbd class="mkey">${escapeHtml(it.key)}</kbd>` : it.tag ? `<span class="mtag">${escapeHtml(it.tag)}</span>` : '';
  row.innerHTML = `${fsvgOr(it.icon, 15)}<span class="mname">${escapeHtml(it.label)}${it.detail ? ` <em class="mdetail">${escapeHtml(it.detail)}</em>` : ''}</span>${tail}`;
  if (it.dead) {
    row.setAttribute('aria-disabled', 'true');
    row.title = `${it.label} — ${it.dead}`;
    row.onclick = () => { closeSub(); toast(`${it.label} — ${it.dead}`, 'info', 9000); };
  } else if (it.sub) {
    row.setAttribute('aria-haspopup', 'menu');
    row.onclick = () => openSub(it.id);
    let t = null;
    row.addEventListener('pointerenter', (e) => { if (e.pointerType === 'mouse') { clearTimeout(t); t = setTimeout(() => openSub(it.id), 110); } });
    row.addEventListener('pointerleave', () => clearTimeout(t));
  } else {
    if (it.title) row.title = it.title;
    row.onclick = () => { closeSub(); it.run(); if (it.away) toggleMainMenu(false); else paintMainMenu(); };
  }
  if (!it.sub) row.addEventListener('pointerenter', (e) => { if (e.pointerType === 'mouse' && subFor) { clearTimeout(subCloseT); subCloseT = setTimeout(closeSub, 250); } });
  return row;
}
function loginItem() {
  if (CONFIG.authed) return { id: 'login', icon: 'sign-out', label: 'Log out', detail: CONFIG.name, away: true, run: logOut };
  const url = menuSrc.loginUrl?.();
  if (url) return { id: 'login', icon: 'sign-in', label: 'Log in', detail: 'with Discord', away: true, run: () => { location.href = url; } };
  return { id: 'login', icon: 'sign-in', label: 'Log in', dead: NO_LOGIN };
}
async function logOut() {
  if (!(await confirmCenter({ title: `Log out of ${location.host}?`, body: `You will leave "${CONFIG.world}".`, ok: 'Log out', cancel: 'Stay', safe: true }))) return;
  try { await fetch('/logout', { credentials: 'same-origin' }); } catch { }
  try { localStorage.removeItem('ew-authed'); } catch { /* private mode */ }
  forgetRememberedWorlds();
  location.replace(location.pathname);
}
function topItems() {
  const rights = !!menuSrc.buildRights?.();
  return [
    { id: 'travel', icon: 'globe', label: 'Go to world…', title: 'Switch to another world in place (/travel).', away: true, run: () => { void promptTravel(); } },
    { id: 'copy-link', icon: 'link', label: 'Copy world link', title: 'Copy a link to this world.', away: true, run: () => { void copyWorldLink(); } },
    'sep',
    { id: 'save', icon: 'floppy-disk', label: 'Save world', dead: rights ? SAVE_WHY : NEEDS_RIGHTS, tag: rights ? 'not yet' : 'builders' },
    { id: 'load', icon: 'folder-open', label: 'Load world', dead: rights ? LOAD_WHY : NEEDS_RIGHTS, tag: rights ? 'not yet' : 'builders' },
    'sep',
    { id: 'panels', icon: 'layout', label: 'Panels', sub: true },
    { id: 'lite', icon: 'chat-circle', label: 'Lite client', title: 'Text-only client (chat, actions, and roster) with no 3D scene.', run: () => confirmCenter({
      title: 'Switch to the lite client?',
      body: 'Chat, actions, and who\'s here with no 3D scene — useful on slower machines. Click the \u2203 logo there to return.',
      ok: 'Switch', cancel: 'Stay in 3D',
    }).then((yes) => { if (yes) chooseClient(true); }) },
    'sep',
    { id: 'unstuck', icon: 'person-arms-spread', label: 'Unstuck', title: 'Lift onto or move clear of whatever you are stuck in (/unstuck).', away: true, run: () => bus.emit('command', { cmd: 'unstuck' }) },
    { id: 'respawn', icon: 'flag', label: 'Respawn', title: 'Return to the world\'s spawn point (/respawn).', away: true, run: () => bus.emit('command', { cmd: 'respawn' }) },
    'sep',
    loginItem(),
    { id: 'help', icon: 'question', label: 'Help', key: keyLabel('key:help'), away: true, run: () => toggleHelp() },
    { id: 'keys', icon: 'keyboard', label: 'Keys', away: true, run: () => openKeys() },
    { id: 'about', icon: 'info', label: 'About', sub: true },
  ];
}
const sep = () => { const s = document.createElement('div'); s.className = 'msep'; s.setAttribute('role', 'separator'); return s; };
function buildTop(m) {
  m.innerHTML = '';
  for (const it of topItems()) m.appendChild(it === 'sep' ? sep() : topRow(it));
}
const topKey = () => `${!!menuSrc.buildRights?.()}|${CONFIG.authed ? 'out' : menuSrc.loginUrl?.() ? 'in' : 'none'}`;

function openKeys() {
  openOverlay(el.help);
  const h = [...el.help.querySelectorAll('h2')].find((x) => /^keys$/i.test(x.textContent.trim()));
  h?.scrollIntoView({ block: 'start' });
}
let versionAsk = null;
function buildInfo() {
  versionAsk ??= versionReady.then((v) => { if (!v) throw new Error('no /version'); return v; }).then((v) => {
    const sha = `${String(v.sha ?? '').slice(0, 7) || 'unknown'}${v.dirty === true ? ' +dirty' : ''}`;
    const when = (t) => (t && t !== 'unknown' ? new Date(t).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' }) : 'unknown');
    return { sha, lines: [`build ${sha}`, `code from ${when(v.commitTime)}`, `server up since ${when(v.startedAt)}`] };
  }).catch(() => { versionAsk = null; return { sha: 'unknown', lines: ['build unknown — /version did not answer'] }; });
  return versionAsk;
}
const CREDITS_ROW = `<div class="minfo"><a href="/credits.html" target="_blank" rel="noopener">Credits &amp; licences ↗</a></div><div class="minfo"><a href="/report" target="_blank" rel="noopener">Tell the people who run this server ↗</a></div>`;
function buildAbout(s) {
  s.innerHTML = `<div class="minfo"><b>eidoverse-worlds</b></div><div class="minfo dim">asking the server…</div>${CREDITS_ROW}`;
  buildInfo().then((v) => {
    if (subFor !== 'about') return;
    s.innerHTML = `<div class="minfo"><b>eidoverse-worlds</b></div>${v.lines.map((l) => `<div class="minfo">${escapeHtml(l)}</div>`).join('')}${CREDITS_ROW}`;
    placeSub();
  });
}

const mainMenuKey = () => dockEntries.filter((e) => !e.action || !e.gate || e.gate()).map((e) => e.id).join('|');
function paintMainMenu() {
  const m = mainMenuEl();
  if (!m || m.hidden) return;
  if (m.dataset.key !== topKey()) { const keep = subFor; buildTop(m); m.dataset.key = topKey(); if (keep) m.querySelector(`.mrow[data-item="${keep}"]`)?.classList.add('subopen'); }
  for (const r of m.querySelectorAll('.mrow[data-item]')) r.classList.toggle('subopen', r.dataset.item === subFor);
  const s = subEl();
  if (!s || s.hidden || subFor !== 'panels') return;
  const key = mainMenuKey();
  if (s.dataset.key !== key) { buildPanels(s); s.dataset.key = key; placeSub(); }
  s.querySelector('.mrow[data-layout]')?.classList.toggle('open', isLayoutMode());
  s.querySelector('.mrow[data-layout]')?.setAttribute('aria-checked', String(isLayoutMode()));
  for (const row of s.querySelectorAll('.mrow[data-row]')) {
    const id = row.dataset.row;
    const entry = dockEntries.find((x) => x.id === id);
    const on = id === 'glyph:mic' ? micLive() : id === 'glyph:ear' ? earOn() : id === 'command-bar' ? isCommandBarOpen()
      : entry?.action ? !!entry.active?.() : !!getFrame(id)?.visible;
    row.classList.toggle('open', on);
    const ind = id === 'glyph:mic' ? micIndicator() : null;
    const glyph = ind ? ind.svg : id === 'glyph:ear' ? earGlyph : id === 'glyph:xr' ? xrGlyph : null;
    const drawn = ind ? ind.state : String(on);
    if (glyph && row.dataset.on !== drawn) {
      row.dataset.on = drawn;
      const g = row.querySelector('svg');
      if (g) g.outerHTML = glyph(16);
    }
  }
  for (const pin of s.querySelectorAll('.mpin[data-pin]')) {
    const id = pin.dataset.pin;
    const on = id.startsWith('glyph:') ? glyphPinned(id.slice(6)) : id === 'command-bar' ? pillPinned() : pins.has(id);
    pin.classList.toggle('on', on);
    pin.setAttribute('aria-pressed', String(on));
    if (pin.disabled) continue;
    pin.title = id === 'command-bar'
      ? (on ? `hide the resting line — ${CHORD} and the rail's search still open the command bar` : 'rest the line bottom-centre again')
      : id.startsWith('glyph:')
      ? (on ? `detach ${pin.dataset.nm} from the rail` : `attach ${pin.dataset.nm} to the rail`)
      : (on ? 'unpin from rail' : 'pin to rail');
  }
  const lock = s.querySelector('.mrow[data-lock]');
  const lockHtml = `${fsvg(isLocked() ? 'lock' : 'lock-open', 15)}<span class="mname">${isLocked() ? 'layout locked' : 'layout unlocked'}</span>`;
  if (lock && lock.dataset.lock !== String(isLocked())) { lock.dataset.lock = String(isLocked()); lock.innerHTML = lockHtml; }
  lock?.classList.toggle('open', isLocked());
}
bindMenu({ init: initMainMenu, paint: paintMainMenu });
const LANTERN_GLYPH = 'lantern';
function pinButton(id, onclick) {
  const pin = document.createElement('button');
  pin.className = 'mpin'; pin.dataset.pin = id;
  pin.innerHTML = fsvg('push-pin', 13);
  if (onclick) pin.onclick = (e) => { e.stopPropagation(); onclick(); paintDock(); paintMainMenu(); };
  return pin;
}
function commandBarRow() {
  const row = document.createElement('button');
  row.className = 'mrow'; row.dataset.row = 'command-bar'; row.dataset.commandBarToggle = '';
  row.innerHTML = `${fsvg(LANTERN_GLYPH, 15)}<span class="mname">command bar</span>`;
  row.title = `Command bar (${CHORD}) — search actions or type to chat. Pin to keep it visible.`;
  row.onclick = () => { isCommandBarOpen() ? closeCommandBar() : openCommandBar(); paintMainMenu(); };
  row.appendChild(pinButton('command-bar', () => setPillPinned(!pillPinned())));
  return row;
}
function buildPanels(s) {
  s.innerHTML = '';
  const lay = document.createElement('button');
  lay.className = 'mrow'; lay.dataset.layout = ''; lay.setAttribute('role', 'menuitemcheckbox');
  lay.innerHTML = `${fsvg('arrows-out-cardinal', 15)}<span class="mname">HUD layout mode</span>`;
  lay.title = `Arrange panels, the rail, and the command bar — press ${keyLabel('cancel')} or click outside to finish.`;
  lay.onclick = () => setLayoutMode(!isLayoutMode());
  s.appendChild(lay);
  s.appendChild(sep());
  const voiceRows = [['mic', 'mic', micGlyph, flipMic], ['headphones', 'ear', earGlyph, flipEar], ['VR', 'xr', xrGlyph, flipXr]];
  for (const [nm, key, glyph, flip] of voiceRows) {
    const dead = key === 'xr' && !xrGlyphAvailable();
    const row = document.createElement('button');
    row.className = `mrow${dead ? ' dead' : ''}`; row.dataset.row = `glyph:${key}`;
    row.innerHTML = `${glyph(16)}<span class="mname">${nm}</span>`;
    if (dead) { row.disabled = true; row.title = 'No VR runtime detected — Chrome checks at startup (use chrome://restart after starting SteamVR).'; }
    else row.onclick = async () => { if (key === 'xr') toggleMainMenu(false); await flip(); paintMainMenu(); };
    const pin = pinButton(`glyph:${key}`, dead ? null : () => setGlyphPinned(key, !glyphPinned(key)));
    pin.dataset.nm = nm;
    if (dead) { pin.disabled = true; pin.title = 'nothing to pin until a headset is sensed'; }
    row.appendChild(pin);
    s.appendChild(row);
  }
  s.appendChild(sep());
  s.appendChild(commandBarRow());
  s.appendChild(sep());
  const ordered = [...dockEntries].sort((a, b) => ((a.last ? 100 : a.order ?? 0) - (b.last ? 100 : b.order ?? 0)));
  const flipPin = (id) => () => { pins.has(id) ? pins.delete(id) : pins.add(id); savePins(); };
  for (const entry of ordered) {
    const { id, action, gate } = entry;
    const icon = iconOf(entry);
    const showName = DOCK_NAME[id]?.toLowerCase() ?? id;
    if (action) {
      const open = gate ? !!gate() : true;
      const row = document.createElement('button');
      row.className = `mrow${open ? '' : ' dead'}`; row.dataset.row = id;
      if (id === SEARCH_ENTRY.id) row.dataset.commandBarToggle = '';
      row.innerHTML = `${fsvgOr(icon, 15)}<span class="mname">${escapeHtml(id)}</span>`;
      if (!open) { row.disabled = true; row.title = `${id} — needs build rights in this world`; }
      else row.onclick = () => { action(); paintDock(); paintMainMenu(); };
      const pin = pinButton(id, open ? flipPin(id) : null);
      if (!open) { pin.disabled = true; pin.title = 'nothing to pin until you have build rights'; }
      row.appendChild(pin);
      s.appendChild(row);
      continue;
    }
    if (!getFrame(id)) continue;
    const row = document.createElement('button');
    row.className = 'mrow'; row.dataset.row = id;
    row.innerHTML = `${fsvgOr(icon, 15)}<span class="mname">${escapeHtml(showName)}</span>`;
    row.onclick = () => { const f = getFrame(id); if (!f) return; f.toggle(); paintDock(); paintMainMenu(); };
    row.appendChild(pinButton(id, flipPin(id)));
    s.appendChild(row);
  }
  s.appendChild(sep());
  const lock = document.createElement('button');
  lock.className = 'mrow'; lock.dataset.lock = '';
  lock.onclick = () => { setLocked(!isLocked()); paintMainMenu(); };
  s.appendChild(lock);
  const reset = document.createElement('button');
  reset.className = 'mrow'; reset.dataset.reset = '';
  reset.innerHTML = `${fsvg('sparkle', 15)}<span class="mname">reset layout</span>`;
  reset.title = 'Reset all panels and the command bar to their default positions.';
  reset.onclick = () => { resetHudLayout(); paintDock(); paintMainMenu(); };
  s.appendChild(reset);
}
