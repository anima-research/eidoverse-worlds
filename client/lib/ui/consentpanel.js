// consentpanel — Settings ▸ body: my body's two gates (Allow being moved, Allow being posed and touched), each a checkbox with a tooltip saying what it
// covers, then the people I always or never allow (mine and this world's authority's), each with a remove button.
// The lists are set from People Here (right-click a person: people.js). The authority decides every act on my body by
// these (spec/PROTOCOL.md §5); consentsync sends them. Same .row.wide / .nm / .ctl markup as the video and audio sections.
// Below them, the refused tries on me, read from the authority each time the tab opens (nothing is pushed: PROTOCOL §5).
import { makeSection, flashHint } from './ui.js';
import { register as registerAction } from './actions.js';
import { CONFIG, bus } from '../base.js';
import { sendRequest, personName, guests, identities } from '../net.js';
import { remotes } from '../player/remotes.js';
import { incomingReaches } from '../player/reachnet.js';
import { GATES, GATE_WORDS, SPACE_WORDS, MAX_SPACE_M, BLOCK_FOLLOW_WORDS, gate, setGate, space, setSpace, listed, listOf, setListed, onConsentChange, onHeldChange } from '../player/consent.js';
import { DISTANCE_GUARD_WORDS, distanceGuard, setDistanceGuard, onDistanceGuardChange } from '../player/distanceguard.js';

/** what people type into the lantern (Ctrl/⌘K) looking for these */
const FIND = { move: ['consent', 'move', 'carry', 'push', 'shove', 'drag', 'personal space'], touch: ['consent', 'touch', 'hug', 'hold hands', 'pose', 'personal space'] };
const LIMB_WORDS = { leftHand: 'left hand', rightHand: 'right hand', leftFoot: 'left foot', rightFoot: 'right foot' };
const STATE_WORDS = { contact: 'in contact', out_of_range: 'out of range', tracking: 'reaching' };
const flip = (g) => { const on = !gate(g); if (setGate(g, on)) flashHint(`${GATE_WORDS[g].label}: ${on ? 'on' : 'off'}`); };
const flipDistanceGuard = () => { const on = !distanceGuard(); if (setDistanceGuard(on)) flashHint(`${DISTANCE_GUARD_WORDS.label}: ${on ? 'on' : 'off'}`); };
const LISTS = [['allow', 'Always allowed', 'always yes, whatever the switches say'], ['block', 'Never allowed', `always no, whatever the switches say; ${BLOCK_FOLLOW_WORDS}`]];

async function clearIncoming(from = true, limb = undefined, label = 'incoming reaches') {
  const r = await sendRequest('consent', limb ? { clear: from, limb } : { clear: from }).catch(() => null);
  if (r?.ok) flashHint(r.cleared?.length ? `cleared ${label}` : `no active ${label}`);
}

export function initConsentPanel() {
  for (const g of GATES) registerAction({ id: `consent:${g}`, title: `${GATE_WORDS[g].label}: on / off`, group: 'body', keywords: FIND[g], detail: GATE_WORDS[g].tip, run: () => flip(g) });
  registerAction({ id: 'consent:clear-reaches', title: 'Clear incoming reaches', group: 'body', keywords: ['clear', 'reach', 'touch', 'hand off', 'personal space'], detail: 'end active reaches aimed at your body right now without changing your consent', run: () => { void clearIncoming(true); } });
  registerAction({ id: 'consent:distance-guard', title: `${DISTANCE_GUARD_WORDS.label}: on / off`, group: 'body', keywords: ['distance guard', 'personal space', 'hide', 'bubble', 'vr', 'hands'], detail: DISTANCE_GUARD_WORDS.tip, run: () => flipDistanceGuard() });
  makeSection('🧍 body', (body) => {
    if (body.dataset.init) { paintIncoming(body.querySelector('[data-incoming]')); void readTries(body.querySelector('[data-tries]')); return; }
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
    const fmtSpace = (v) => (v <= 0 ? 'off' : `${v.toFixed(2)} m`);
    const sRow = document.createElement('div'); sRow.className = 'row wide'; sRow.title = SPACE_WORDS.tip;
    const sNm = document.createElement('span'); sNm.className = 'nm'; sNm.textContent = SPACE_WORDS.label; sNm.title = SPACE_WORDS.tip;
    const sOut = document.createElement('span'); sOut.dataset.spaceOut = '1'; sOut.textContent = fmtSpace(space());
    const sIn = document.createElement('input'); sIn.type = 'range'; sIn.min = '0'; sIn.max = String(MAX_SPACE_M); sIn.step = '0.05'; sIn.value = String(space()); sIn.dataset.space = '1'; sIn.title = SPACE_WORDS.tip; sIn.setAttribute('aria-label', SPACE_WORDS.label);
    sIn.oninput = () => { sOut.textContent = fmtSpace(Number(sIn.value)); };
    sIn.onchange = () => { const v = Number(sIn.value); sOut.textContent = fmtSpace(v); if (setSpace(v)) flashHint(`${SPACE_WORDS.label}: ${fmtSpace(v)}`); };
    const sCtl = document.createElement('span'); sCtl.className = 'ctl'; sCtl.append(sIn, ' ', sOut);
    sRow.append(sNm, sCtl); body.appendChild(sRow);
    const dgRow = document.createElement('div'); dgRow.className = 'row wide'; dgRow.title = DISTANCE_GUARD_WORDS.tip;
    const dgNm = document.createElement('span'); dgNm.className = 'nm'; dgNm.textContent = DISTANCE_GUARD_WORDS.label; dgNm.title = DISTANCE_GUARD_WORDS.tip;
    const dgCb = document.createElement('input'); dgCb.type = 'checkbox'; dgCb.checked = distanceGuard(); dgCb.title = DISTANCE_GUARD_WORDS.tip; dgCb.dataset.distanceGuard = '1'; dgCb.setAttribute('aria-label', DISTANCE_GUARD_WORDS.label);
    dgCb.onchange = () => { if (setDistanceGuard(dgCb.checked)) flashHint(`${DISTANCE_GUARD_WORDS.label}: ${dgCb.checked ? 'on' : 'off'}`); };
    const dgCtl = document.createElement('span'); dgCtl.className = 'ctl'; dgCtl.appendChild(dgCb);
    dgRow.append(dgNm, dgCtl); body.appendChild(dgRow);
    const syncControls = () => { for (const g of GATES) boxes[g].checked = gate(g); const v = space(); sIn.value = String(v); sOut.textContent = fmtSpace(v); dgCb.checked = distanceGuard(); };
    const rule = document.createElement('div'); rule.className = 'row wide'; rule.dataset.note = 'rule';
    rule.textContent = "Everyone's switches start like yours; each person opens only their own."; body.appendChild(rule);
    const incoming = document.createElement('div'); incoming.dataset.incoming = '1'; body.appendChild(incoming);
    const lists = document.createElement('div'); lists.dataset.lists = '1'; body.appendChild(lists);
    const tries = document.createElement('div'); tries.dataset.tries = '1'; body.appendChild(tries); void readTries(tries);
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
    paintIncoming(incoming);
    paintLists();
    for (const ev of ['reach', 'touch', 'release']) bus.on(ev, () => paintIncoming(incoming));
    onConsentChange(() => { syncControls(); paintIncoming(incoming); paintLists(); paintTries(tries); });
    onHeldChange(() => { syncControls(); paintIncoming(incoming); paintLists(); paintTries(tries); });
    onDistanceGuardChange(() => { syncControls(); });
  }, { id: 'body', host: 'settings', keywords: [...new Set([...FIND.move, ...FIND.touch, 'distance guard', 'hide', 'bubble'])] });
}

function paintIncoming(box) {
  if (!box) return;
  const rows = incomingReaches(CONFIG.name, remotes);
  box.textContent = '';
  if (!rows.length) return;
  const head = document.createElement('div'); head.className = 'row wide';
  const hnm = document.createElement('span'); hnm.className = 'nm'; hnm.textContent = 'Incoming reaches (clears now — to keep them off, block them)'; hnm.title = 'clear ends a reach right now without changing your consent; to keep someone off, block them';
  head.append(hnm);
  if (rows.length > 1) {
    const all = document.createElement('button'); all.type = 'button'; all.textContent = 'clear all'; all.title = 'clear every incoming reach right now — to keep someone off, block them';
    all.onclick = () => { void clearIncoming(true).then(() => paintIncoming(box)); };
    const ctl = document.createElement('span'); ctl.className = 'ctl'; ctl.appendChild(all);
    head.append(ctl);
  }
  box.appendChild(head);
  for (const r of rows) {
    const row = document.createElement('div'); row.className = 'row wide'; row.dataset.incomingFrom = r.from; row.dataset.incomingLimb = r.limb;
    const nm = document.createElement('span'); nm.className = 'nm';
    const limbW = LIMB_WORDS[r.limb] ?? r.limb;
    nm.textContent = `${r.from} · ${limbW}${r.point ? ` (${r.point})` : ''} · ${STATE_WORDS[r.state] ?? r.state}`;
    const btn = document.createElement('button'); btn.type = 'button'; btn.textContent = 'clear'; btn.title = `clear ${r.from}'s ${limbW} reach without changing your consent`;
    btn.onclick = () => { const who = identities.get(r.from) ?? r.from; void clearIncoming(who, r.limb, `${r.from}'s ${limbW}`).then(() => paintIncoming(box)); };
    const ctl = document.createElement('span'); ctl.className = 'ctl'; ctl.appendChild(btn);
    row.append(nm, ctl); box.appendChild(row);
  }
}

/** The refused tries on my body, read from the authority when the tab opens (the latest read wins). */
async function readTries(box) {
  if (!box) return;
  const seq = box.seq = (box.seq ?? 0) + 1, r = await sendRequest('consent', {}).catch(() => null);
  if (seq !== box.seq) return;
  const rows = (x) => (Array.isArray(x) ? x : []).filter((t) => typeof t?.from === 'string');
  box.rows = r?.ok ? [...rows(r.attempts), ...rows(r.blocked)].sort((a, b) => b.last - a.last) : [];
  paintTries(box);
}
/** One row per person (guests pooled as `guests`) and kind, newest first. Those from people I never allow are folded apart by
 *  listOf, the same answer the Never allowed list shows, so a block set here moves its row at once (no re-read to race the
 *  block's send). Nobody was told of any of them. */
function paintTries(box) {
  if (!box?.rows) return;
  box.textContent = '';
  const shut = (t) => listOf(t.from) === 'block', open = box.rows.filter((t) => !shut(t)), blocked = box.rows.filter(shut);
  const line = (t, withBlock) => {
    const row = document.createElement('div'); row.className = 'row wide'; row.dataset.try = t.from;
    const nm = document.createElement('span'); nm.className = 'nm';
    nm.textContent = `${personName(t.from)} · ${t.cls}${t.n > 1 ? ` ×${t.n}` : ''} · ${new Date(t.last).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`;
    row.append(nm);
    if (withBlock && t.from !== 'guests') { const b = document.createElement('button'); b.type = 'button'; b.textContent = 'never allow'; b.title = `put ${personName(t.from)} on your Never allowed list`;
      b.onclick = () => { const n = personName(t.from); if (setListed(t.from, 'block', n, { guest: guests.has(t.from) })) flashHint(`${n}: never allowed`); };
      const ctl = document.createElement('span'); ctl.className = 'ctl'; ctl.append(b); row.append(ctl); }
    return row;
  };
  if (open.length) { const head = document.createElement('div'); head.className = 'row wide';
    const nm = document.createElement('span'); nm.className = 'nm'; nm.textContent = 'Refused tries on you'; nm.title = 'nobody was told; only you see this'; head.append(nm); box.append(head);
    for (const t of open) box.append(line(t, true)); }
  if (blocked.length) { const d = document.createElement('details'); const sm = document.createElement('summary'); sm.textContent = `from people you never allow (${blocked.length})`; d.append(sm);
    for (const t of blocked) d.append(line(t, false)); box.append(d); }
}
