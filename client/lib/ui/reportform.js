import { sendRequest } from '../net.js';
import { plainRefusal } from '../../../shared/protocol/refusal.js';
import { REPORT_REASONS, REASON_WORDS, REPORT_LINES, REPORT_WORDS } from '../../../shared/reports.js';
import { escapeHtml as esc } from './markup.js';

/** What a report holds beyond who, when and why: the reporter's words and the chat lines, as the server has them. */
export const reportHtml = (r) => `${r.words ? `<p class="rf-words">${esc(r.words)}</p>` : ''}${r.lines.length
  ? `<div class="rf-lines">${r.lines.map((l) => `<div><b>${esc(l.name)}</b>: ${esc(l.text)}</div>`).join('')}</div>` : '<p class="rp-dim">No chat lines.</p>'}`;

/** The form that reports `who` (an identity, `name` here): choose, see exactly what would go (the server's own copy), send.
 *  Returns its element; `done` closes it. */
export function reportForm({ who, name, done }) {
  const host = document.createElement('div'); host.className = 'pm-form'; host.dataset.verb = 'report';
  const st = { reason: null, words: '', chat: false };
  const button = (text, cls, onclick) => { const b = document.createElement('button'); b.type = 'button'; b.className = cls; b.textContent = text; b.onclick = (e) => { e.stopPropagation(); onclick(b); }; return b; };
  const buttons = (...bs) => { const d = document.createElement('div'); d.className = 'pm-field pm-btns'; d.append(...bs); return d; };
  const say = (text) => { let p = host.querySelector('.pm-err'); if (!p) { p = document.createElement('p'); p.className = 'pm-err'; host.lastChild.before(p); } p.textContent = text; };
  const args = (chat) => ({ who, reason: st.reason, ...(st.words.trim() ? { words: st.words.trim() } : {}), chat });
  function ask() {
    host.innerHTML = `<div class="pm-field"><b>Report ${esc(name)}</b><p>You'll see exactly what is sent before it goes. ${esc(name)} isn't told.</p></div><div class="pm-field"><div class="pm-label">what is it about</div><div class="pm-chips"></div></div>`
      + `<div class="pm-field"><div class="pm-label">in your own words (optional)</div><textarea class="pm-text" rows="3" maxlength="${REPORT_WORDS}"></textarea></div>`
      + `<label class="pm-field"><input type="checkbox" class="rf-chat"> add the last ${REPORT_LINES} chat lines you could read here</label>`;
    const chips = host.querySelector('.pm-chips'), paint = () => chips.querySelectorAll('button').forEach((b, i) => b.setAttribute('aria-pressed', String(REPORT_REASONS[i] === st.reason)));
    for (const r of REPORT_REASONS) chips.append(button(REASON_WORDS[r], 'pm-chip', () => { st.reason = r; paint(); }));
    paint();
    const t = host.querySelector('textarea'); t.value = st.words; t.oninput = () => { st.words = t.value; }; t.addEventListener('keydown', (e) => e.stopPropagation());
    const c = host.querySelector('.rf-chat'); c.checked = st.chat; c.onchange = () => { st.chat = c.checked; };
    host.append(buttons(button('Cancel', 'pm-cancel', done), button('See what is sent', 'pm-go', async () => {
      if (!st.reason) return say('choose what it is about first');
      const r = await sendRequest('report', { ...args(st.chat || []), dry: true });
      if (r?.ok) check(r); else say(plainRefusal('the report', r));
    })));
  }
  function check({ report: r, to }) {
    const readers = [...(to.moderators ? ['the moderators of this world who rank above them'] : []), ...(to.operator ? ["this server's operator"] : [])].join(' and ');
    host.innerHTML = `<div class="pm-field"><b>This is what is sent</b><p>${esc(readers[0].toUpperCase() + readers.slice(1))} can read it, with your name on it.</p></div>`
      + `<div class="pm-field rf-sent"><div>from <b>${esc(r.by.name)}</b>, about <b>${esc(r.who.name)}</b>, in <b>${esc(r.world)}</b>: ${esc(REASON_WORDS[r.reason])}</div>${reportHtml(r)}</div>`;
    host.append(buttons(button('Back', 'pm-cancel', ask), button('Send', 'pm-go', async (b) => {
      b.disabled = true; const s = await sendRequest('report', args(r.lines.map((l) => l.seq)));
      if (!s?.ok) { b.disabled = false; return say(plainRefusal('the report', s)); }
      host.innerHTML = `<div class="pm-field"><b>Sent</b><p>${r.by.guest ? '' : "You'll be told when somebody has looked at it, not what they did. "}You can also hide them: then you don't see or hear them.</p></div>`;
      host.append(buttons(button('Close', 'pm-go', done)));
    })));
  }
  ask();
  return host;
}
