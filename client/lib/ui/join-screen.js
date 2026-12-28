import { CONFIG, setName, setToken } from '../base.js';
import { escapeHtml } from './markup.js';
import { closeOverlay, el, openOverlay, sheet } from './ui.js';
import { CHORD } from './command-bar.js';
import { introWords } from '../player/consent.js';
import { keyLabel } from '../../../shared/input.js';
const $ = (id) => document.getElementById(id);

/** `refused` ({text, hint}): the server refused the name. The same sheet, with why over the box and no avatars to pick; someone
 *  signed in has no box (their name is their account's), only the way to log in again. */
export function openJoinScreen({ roster = [], needsKey = false, login = null, refused = null, onEnter }) {
  const s = sheet(el.join);
  const box = !CONFIG.authed;
  s.innerHTML = `
    <div class="fr-head"><span class="fr-title">step in — <b>${escapeHtml(CONFIG.world)}</b></span></div>
    <div class="join-body">
    ${refused ? `<p class="refused" id="d-refused" role="alert">${escapeHtml(refused.text)}</p>` : ''}
    ${!box ? refused ? '' : `<p class="sub">arriving as <b>${escapeHtml(CONFIG.name)}</b> — verified via Discord</p>`
      : `<h2>name</h2><label>
      <input id="d-name" type="text" aria-label="name"${refused ? ' aria-describedby="d-refused" aria-invalid="true"' : ''} maxlength="48" spellcheck="false" value="${escapeHtml(CONFIG.name)}" placeholder="how the world will know you"></label>`}
    ${needsKey ? `<h2>join token</h2><label>
      <input id="d-key" type="password" autocomplete="off" spellcheck="false" value="${escapeHtml(CONFIG.token)}"
        placeholder="the token from your invite"></label>` : ''}
    ${needsKey && login && !CONFIG.authed ? `<p class="sub" style="margin:4px 0 0">
      no token? <a href="${escapeHtml(login)}">sign in with Discord</a> instead —
      it comes back here ready to enter</p>` : ''}
    ${refused ? '' : `<h2>avatar</h2>
    <div class="grid dense" id="d-roster"></div>`}
    <button class="go" id="d-go">enter the world</button>
    ${refused ? refused.hint ? `<p class="sub" style="margin:12px 0 0">${escapeHtml(refused.hint)}</p>` : '' : `<p class="sub" style="margin:12px 0 0; text-align:center">
      press <kbd>${keyLabel('key:help-anywhere')}</kbd> any time for the controls</p>
    <p class="sub" data-note="consent" style="margin:8px 0 0; text-align:center">${escapeHtml(introWords(CHORD))}</p>`}
    <p class="sub" style="margin:8px 0 0; text-align:center">Something here shouldn’t be? <a href="/report" target="_blank" rel="noopener">Tell the people who run this server ↗</a></p>
    </div>`;

  let chosen = localStorage.getItem('ew-avatar-name') || 'claude';
  const grid = s.querySelector('#d-roster');
  const goBtn = s.querySelector('#d-go');
  const sayGo = () => {
    if (refused && !box) { goBtn.textContent = 'log in again'; return; }
    const nm = box ? (s.querySelector('#d-name').value.trim() || '…') : CONFIG.name;
    goBtn.innerHTML = `enter as <b>${escapeHtml(nm)}</b>${refused ? '' : ` · ${escapeHtml(chosen)}`}`;
  };
  s.querySelector('#d-name')?.addEventListener('input', sayGo);
  const paint = () => {
    sayGo();
    if (!grid) return;
    grid.innerHTML = '';
    for (const a of roster) {
      const c = document.createElement('button');
      c.className = `card panel ${a.name === chosen ? 'on' : ''}`;
      c.innerHTML = `<img alt="" loading="lazy" src="/thumb/${encodeURIComponent(a.name)}.png">
         <div class="ph">🧍</div><span>${escapeHtml(a.name)}</span>`;
      // a JS listener, not an inline onerror= (inline handlers never run here)
      const img = c.querySelector('img');
      img.addEventListener('error', () => { img.style.display = 'none'; c.querySelector('.ph').style.display = 'grid'; });
      c.onclick = () => { chosen = a.name; paint(); };
      grid.appendChild(c);
    }
  };
  paint();

  const go = () => {
    if (refused && !box) { if (login) location.href = login; else location.reload(); return; }
    let name = CONFIG.name;
    if (box) {
      name = s.querySelector('#d-name').value.trim().slice(0, 48);
      if (!name) { s.querySelector('#d-name').focus(); return; }
      if (!refused) setName(name);   // net.js enterAs does it, once the old name's seat is given up
    }
    localStorage.setItem('ew-name-set', '1');
    if (needsKey) setToken(s.querySelector('#d-key').value.trim());
    const pick = roster.find((a) => a.name === chosen);
    if (pick) localStorage.setItem('ew-avatar-name', pick.name);
    closeOverlay(el.join);
    onEnter({ name, avatar: pick?.path, avatarName: pick?.name });
  };
  goBtn.onclick = go;
  s.querySelector('#d-name')?.addEventListener('keydown', (e) => {
    e.stopPropagation();
    if (e.key === 'Enter') go();
  });
  s.querySelector('#d-key')?.addEventListener('keydown', (e) => e.stopPropagation());

  if (refused) document.exitPointerLock?.();
  openOverlay(el.join);
  setTimeout(() => { const at = s.querySelector('#d-name') ?? goBtn; at.focus(); if (refused && box) at.select(); }, 30);
}
