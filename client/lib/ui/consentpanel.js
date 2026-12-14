// consentpanel — Settings ▸ body: my body's two gates (Allow being moved, Allow being posed and touched), each a checkbox with a tooltip saying what it
// covers, then the people I always or never allow (mine and this world's authority's), each with a remove button.
// The lists are set from People Here (right-click a person: people.js). The authority decides every act on my body by
// these (spec/PROTOCOL.md §5); consentsync sends them. Same .row.wide / .nm / .ctl markup as the video and audio sections.
// Below them, the refused tries on me, read from the authority each time the tab opens (nothing is pushed: PROTOCOL §5).
import { makeSection, flashHint } from './ui.js';
import { register as registerAction } from './actions.js';
import { sendRequest, presentName, guests } from '../net.js';
import { GATES, GATE_WORDS, BLOCK_FOLLOW_WORDS, gate, setGate, listed, setListed, onConsentChange, onHeldChange } from '../player/consent.js';

/** what people type into the lantern (Ctrl/⌘K) looking for these */
const FIND = { move: ['consent', 'move', 'carry', 'push', 'shove', 'drag', 'personal space'], touch: ['consent', 'touch', 'hug', 'hold hands', 'pose', 'personal space'] };
const flip = (g) => { const on = !gate(g); if (setGate(g, on)) flashHint(`${GATE_WORDS[g].label}: ${on ? 'on' : 'off'}`); };
const LISTS = [['allow', 'Always allowed', 'always yes, whatever the switches say'], ['block', 'Never allowed', `always no, whatever the switches say; ${BLOCK_FOLLOW_WORDS}`]];

export function initConsentPanel() {
  for (const g of GATES) registerAction({ id: `consent:${g}`, title: `${GATE_WORDS[g].label}: on / off`, group: 'body', keywords: FIND[g], detail: GATE_WORDS[g].tip, run: () => flip(g) });
  makeSection('🧍 body', (body) => {
    if (body.dataset.init) { void paintTries(body.querySelector('[data-tries]')); return; }
    body.dataset.init = '1';
    body.dataset.panel = 'consent';
    const boxes = {};
    for (const g of GATES) {
      const { label, tip } = GATE_WORDS[g];
      const row = document.createElement('div'); row.className = 'row wide'; row.title = tip;
      const nm = document.createElement('span'); nm.className = 'nm'; nm.textContent = label; nm.title = tip;
      const cb = document.createElement('input'); cb.type = 'checkbox'; cb.checked = gate(g); cb.title = tip; cb.dataset.gate = g; cb.setAttribute('aria-label', label);
      cb.onchange = () => { if (setGate(g, cb.checked)) flashHint(`${label}: ${cb.checked ? 'on' : 'off'}`); };
      const ctl = document.createElement('span'); ctl.className = 'ctl'; ctl.appendChild(cb);
      row.append(nm, ctl); body.appendChild(row); boxes[g] = cb;
    }
    const rule = document.createElement('div'); rule.className = 'row wide'; rule.dataset.note = 'rule';
    rule.textContent = "Everyone's switches start like yours; each person opens only their own."; body.appendChild(rule);
    const lists = document.createElement('div'); lists.dataset.lists = '1'; body.appendChild(lists);
    const tries = document.createElement('div'); tries.dataset.tries = '1'; body.appendChild(tries); void paintTries(tries);
    const paintLists = () => {
      lists.textContent = '';
      for (const [list, title, says] of LISTS) {
        const people = listed(list); if (!people.length) continue;
        const head = document.createElement('div'); head.className = 'row wide';
        const nm = document.createElement('span'); nm.className = 'nm'; nm.textContent = title; nm.title = says; head.append(nm); lists.append(head);
        if (list === 'block') { const note = document.createElement('div'); note.className = 'row wide'; note.dataset.note = 'block-follow'; note.textContent = `(${BLOCK_FOLLOW_WORDS})`; lists.append(note); }
        for (const p of people) {
          const row = document.createElement('div'); row.className = 'row wide'; row.dataset.list = list; row.dataset.id = p.id;
          const who = document.createElement('span'); who.className = 'nm'; who.textContent = p.visit ? `${p.name} (this visit)` : p.name; who.title = p.visit ? `${p.id}: a guest, kept until they leave` : p.id;
          const rm = document.createElement('button'); rm.type = 'button'; rm.textContent = 'remove'; rm.title = `take ${p.name} off this list: the switches answer them again`;
          rm.onclick = () => { if (setListed(p.id, null)) flashHint(`${p.name}: the switches answer them again`); };
          const ctl = document.createElement('span'); ctl.className = 'ctl'; ctl.appendChild(rm);
          row.append(who, ctl); lists.append(row);
        }
      }
      if (!lists.childElementCount) { const hint = document.createElement('div'); hint.className = 'row wide';
        const nm = document.createElement('span'); nm.className = 'nm'; nm.textContent = 'right-click someone in People Here to always or never allow them'; hint.append(nm); lists.append(hint); }
    };
    paintLists();
    onConsentChange(() => { for (const g of GATES) boxes[g].checked = gate(g); paintLists(); });
    onHeldChange(() => { for (const g of GATES) boxes[g].checked = gate(g); paintLists(); });
  }, { id: 'body', host: 'settings', keywords: [...new Set([...FIND.move, ...FIND.touch])] });
}

/** The refused tries on my body, one row per person and kind (the authority coalesces them), newest first; those from
 *  people I never allow are folded apart. Nobody was told of any of them. */
async function paintTries(box) {
  if (!box) return;
  const r = await sendRequest('consent', {}).catch(() => null);
  box.textContent = '';
  const refused = (rows) => (Array.isArray(rows) ? rows : []).filter((t) => t?.verdict === 'refused' && typeof t.from === 'string');
  const open = refused(r?.attempts), shut = refused(r?.blocked);
  if (!r?.ok || (!open.length && !shut.length)) return;
  const nameOf = (id) => presentName(id) ?? id;
  const line = (t, withBlock) => {
    const row = document.createElement('div'); row.className = 'row wide'; row.dataset.try = t.from;
    const nm = document.createElement('span'); nm.className = 'nm';
    nm.textContent = `${nameOf(t.from)} · ${t.cls}${t.n > 1 ? ` ×${t.n}` : ''} · ${new Date(t.last).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`;
    row.append(nm);
    if (withBlock) { const b = document.createElement('button'); b.type = 'button'; b.textContent = 'never allow'; b.title = `put ${nameOf(t.from)} on your Never allowed list`;
      b.onclick = () => { const n = nameOf(t.from); if (setListed(t.from, 'block', n, { guest: guests.has(n) })) flashHint(`${n}: never allowed`); void paintTries(box); };
      const ctl = document.createElement('span'); ctl.className = 'ctl'; ctl.append(b); row.append(ctl); }
    return row;
  };
  if (open.length) { const head = document.createElement('div'); head.className = 'row wide';
    const nm = document.createElement('span'); nm.className = 'nm'; nm.textContent = 'Refused tries on you'; nm.title = 'nobody was told; only you see this'; head.append(nm); box.append(head);
    for (const t of open) box.append(line(t, true)); }
  if (shut.length) { const d = document.createElement('details'); const sm = document.createElement('summary'); sm.textContent = `from people you never allow (${shut.length})`; d.append(sm);
    for (const t of shut) d.append(line(t, false)); box.append(d); }
}
