import { sendRequest } from '../net.js';
import { plainRefusal } from '../../../shared/protocol/refusal.js';
import { REPORT_REASONS, REASON_WORDS, REPORT_LINES, REPORT_WORDS, REPORT_PICTURE_BYTES } from '../../../shared/reports.js';
import { escapeHtml as esc } from './markup.js';

/** What a report holds beyond who, when and why: the reporter's words, the chat lines as the server has them, and a place for its picture. */
export const reportHtml = (r) => `${r.words ? `<p class="rf-words">${esc(r.words)}</p>` : ''}${r.lines.length
  ? `<div class="rf-lines">${r.lines.map((l) => `<div><b>${esc(l.name)}</b>: ${esc(l.text)}</div>`).join('')}</div>` : ''}${r.picture
  ? `<button type="button" class="rp-btn" data-picture="${esc(r.id)}">Show image</button>` : ''}`;

const pictureEl = (p) => { const i = document.createElement('img'); i.className = 'rf-picture'; i.alt = 'The attached image'; i.src = `data:${p.type};base64,${p.data}`; return i; };
/** A reader's "Show image" buttons: fetched only when pressed, so nobody meets a picture they didn't ask to see. */
export function showPictures(body) {
  body.querySelectorAll('button[data-picture]').forEach((b) => { b.onclick = async () => {
    b.disabled = true; const r = await sendRequest('report-picture', { id: b.dataset.picture });
    if (r?.ok) b.replaceWith(pictureEl(r.picture)); else { b.disabled = false; b.textContent = "Couldn't load it. Try again"; }
  }; });
}

/** The image in `file`, redrawn as a JPEG that fits a report (which also drops where and when it was taken); null when it isn't one. */
async function pictureFrom(file) {
  const bmp = await createImageBitmap(file).catch(() => null); if (!bmp) return null;
  for (let side = 1920; side >= 480; side /= 2) {
    const k = Math.min(1, side / Math.max(bmp.width, bmp.height)), c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(bmp.width * k)); c.height = Math.max(1, Math.round(bmp.height * k));
    const g = c.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height); g.drawImage(bmp, 0, 0, c.width, c.height);
    const [head, data] = c.toDataURL('image/jpeg', .85).split(',');
    if (head.includes('jpeg') && data.length * 3 / 4 <= REPORT_PICTURE_BYTES) return { type: 'image/jpeg', data, name: file.name };
  }
  return null;
}

/** The form that reports `who` (an identity, `name` here): choose, see exactly what would go (the server's own copy), send.
 *  Returns its element; `done` closes it. */
export function reportForm({ who, name, done }) {
  const host = document.createElement('div'); host.className = 'pm-form'; host.dataset.verb = 'report';
  const st = { reason: null, words: '', chat: false, picture: null };
  const button = (text, cls, onclick) => { const b = document.createElement('button'); b.type = 'button'; b.className = cls; b.textContent = text; b.onclick = (e) => { e.stopPropagation(); onclick(b); }; return b; };
  const buttons = (...bs) => { const d = document.createElement('div'); d.className = 'pm-field pm-btns'; d.append(...bs); return d; };
  const say = (text) => { let p = host.querySelector('.pm-err'); if (!p) { p = document.createElement('p'); p.className = 'pm-err'; host.lastChild.before(p); } p.textContent = text; };
  const args = (chat) => ({ who, reason: st.reason, ...(st.words.trim() ? { words: st.words.trim() } : {}), chat });
  function ask() {
    host.innerHTML = `<div class="pm-field"><b>Report ${esc(name)}</b></div><div class="pm-field"><div class="pm-label">Reason</div><div class="pm-chips"></div></div>`
      + `<div class="pm-field"><div class="pm-label">Details (optional)</div><textarea class="pm-text" rows="3" maxlength="${REPORT_WORDS}"></textarea></div>`
      + `<label class="pm-field"><input type="checkbox" class="rf-chat"> Include recent chat (last ${REPORT_LINES} messages)</label>`
      + '<div class="pm-field"><div class="pm-label">Image (optional)</div><div class="rf-file"></div></div>';
    const chips = host.querySelector('.pm-chips'), paint = () => chips.querySelectorAll('button').forEach((b, i) => b.setAttribute('aria-pressed', String(REPORT_REASONS[i] === st.reason)));
    for (const r of REPORT_REASONS) chips.append(button(REASON_WORDS[r], 'pm-chip', () => { st.reason = r; paint(); }));
    paint();
    const t = host.querySelector('textarea'); t.value = st.words; t.oninput = () => { st.words = t.value; }; t.addEventListener('keydown', (e) => e.stopPropagation());
    const c = host.querySelector('.rf-chat'); c.checked = st.chat; c.onchange = () => { st.chat = c.checked; };
    const f = host.querySelector('.rf-file'), pick = document.createElement('input'); pick.type = 'file'; pick.accept = 'image/*'; pick.hidden = true;
    const file = () => { const n = document.createElement('span'); n.textContent = st.picture?.name ?? '';
      f.replaceChildren(pick, ...(st.picture ? [n, button('Remove', 'rp-btn', () => { st.picture = null; file(); })] : [button('Attach file…', 'rp-btn', () => pick.click())])); };
    const review = button('Review', 'pm-go', async () => {
      if (!st.reason) return say('Pick a reason first.');
      const r = await sendRequest('report', { ...args(st.chat || []), dry: true });
      if (r?.ok) check(r); else say(plainRefusal('the report', r));
    });
    pick.onchange = async () => { const got = pick.files[0]; pick.value = ''; if (!got) return;
      host.querySelector('.pm-err')?.remove(); review.disabled = true; f.replaceChildren('Adding the image…');   // no review without it
      st.picture = await pictureFrom(got); review.disabled = false; file();
      if (!st.picture) say("That file isn't an image this browser can open."); };
    file();
    host.append(buttons(button('Cancel', 'pm-cancel', done), review));
  }
  function check({ report: r, to }) {
    const readers = [...(to.moderators ? ["this world's moderators"] : []), ...(to.operator ? ["the server's operator"] : [])].join(' and ');
    host.innerHTML = `<div class="pm-field"><b>Review report</b><p>Visible to ${esc(readers)}, with your name.</p></div>`
      + `<div class="pm-field rf-sent"><div><b>About ${esc(r.who.name)}</b> · ${esc(REASON_WORDS[r.reason])}</div><div class="rp-dim">From ${esc(r.by.name)} in ${esc(r.world)}</div>${reportHtml(r)}</div>`;
    if (st.picture) host.querySelector('.rf-sent').append(pictureEl(st.picture));
    host.append(buttons(button('Back', 'pm-cancel', ask), button('Send report', 'pm-go', async (b) => {
      b.disabled = true; b.textContent = 'Sending…'; const s = await sendRequest('report', { ...args(r.lines.map((l) => l.seq)), ...(st.picture ? { picture: st.picture.data } : {}) }, { timeoutMs: st.picture ? 60000 : 15000 });
      if (!s?.ok) { b.disabled = false; b.textContent = 'Send report'; return say(plainRefusal('the report', s)); }
      host.innerHTML = `<div class="pm-field"><b>Report sent</b><p>${r.by.guest ? '' : "We'll let you know once it's reviewed. "}You can also block ${esc(name)} to stop seeing or hearing them.</p></div>`;
      host.append(buttons(button('Done', 'pm-go', done)));
    })));
  }
  ask();
  return host;
}
