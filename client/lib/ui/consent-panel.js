// consentpanel — Settings ▸ body: my body's two gates (Allow being moved, Allow being posed and touched), each a checkbox with a tooltip saying what it
// covers, then the people I always or never allow (mine and this world's authority's), each with a remove button.
// The lists are set from People Here (right-click a person: people.js). The authority decides every act on my body by
// these (spec/PROTOCOL.md §5); consentsync sends them. Same .row.wide / .nm / .ctl markup as the video and audio sections.
// Below them, the refused tries on me, read from the authority each time the tab opens (nothing is pushed: PROTOCOL §5).
import { makeSection, flashHint } from './ui.js';
import { toggleRow, sliderRow, noteRow, sectionHead, sectionCard } from '../edit/rows.js';
import { createResetGroup } from './settings-reset.js';
import { register as registerAction } from './actions.js';
import { CONFIG, bus } from '../base.js';
import { sendRequest, personName, guests, identities } from '../net.js';
import { remotes } from '../player/remotes.js';
import { incomingReaches } from '../player/reach-net.js';
import { GATES, DEFAULT_SPACE_M, GATE_WORDS, SPACE_WORDS, MAX_SPACE_M, BLOCK_FOLLOW_WORDS, gate, gateDefault, setGate, space, setSpace, listed, listOf, setListed, onConsentChange, onHeldChange } from '../player/consent.js';
import { hiddenPeople, isHidden, setHidden } from '../hidden.js';
import { DISTANCE_GUARD_WORDS, distanceGuard, setDistanceGuard, onDistanceGuardChange } from '../player/distance-guard.js';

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
  registerAction({ id: 'consent:clear-reaches', title: 'Clear incoming reaches', group: 'body', keywords: ['clear', 'reach', 'touch', 'hand off', 'personal space'], detail: 'End active reaches toward your body without changing consent', run: () => { void clearIncoming(true); } });
  registerAction({ id: 'consent:distance-guard', title: `${DISTANCE_GUARD_WORDS.label}: on / off`, group: 'body', keywords: ['distance guard', 'personal space', 'hide', 'bubble', 'vr', 'hands'], detail: DISTANCE_GUARD_WORDS.tip, run: () => flipDistanceGuard() });
  makeSection('Body', (body) => {
    if (body.dataset.init) { paintIncoming(body.querySelector('[data-incoming]')); void readTries(body.querySelector('[data-tries]')); return; }
    body.dataset.init = '1';
    body.dataset.panel = 'consent';
    const reset = createResetGroup('Body');
    const boxes = {};
    const gateRows = [];
    for (const g of GATES) {
      const { label, tip } = GATE_WORDS[g];
      const row = toggleRow(label, () => gate(g), (on) => {
        if (setGate(g, on)) flashHint(`${label}: ${on ? 'on' : 'off'}`);
      }, { hint: tip, ariaLabel: label });
      const cb = row.querySelector('input');
      cb.dataset.gate = g;
      reset.bind(row, {
        get: () => gate(g),
        def: () => gateDefault(g),
        set: (v) => setGate(g, !!v),
        repaint: () => { cb.checked = gate(g); },
      });
      gateRows.push(row); boxes[g] = cb;
    }
    const fmtSpace = (v) => (v <= 0 ? 'Off' : `${v.toFixed(2)} m`);
    const { row: sRow, input: sIn, out: sOut } = sliderRow(SPACE_WORDS.label, {
      min: 0, max: MAX_SPACE_M, step: 0.05, value: space(),
      hint: SPACE_WORDS.tip, ariaLabel: SPACE_WORDS.label, vW: '44px',
      fmt: fmtSpace,
      onChange: (v) => { if (setSpace(v)) flashHint(`${SPACE_WORDS.label}: ${fmtSpace(v)}`); return v; },
    });
    sIn.dataset.space = '1';
    sOut.dataset.spaceOut = '1';
    reset.bind(sRow, {
      get: () => space(),
      def: DEFAULT_SPACE_M,
      eq: (a, b) => Math.abs(a - b) < 0.005,
      set: (v) => setSpace(v),
      repaint: () => { const v = space(); sIn.value = String(v); sOut.textContent = fmtSpace(v); },
    });
    const dgRow = toggleRow(DISTANCE_GUARD_WORDS.label, () => distanceGuard(), (on) => {
      if (setDistanceGuard(on)) flashHint(`${DISTANCE_GUARD_WORDS.label}: ${on ? 'on' : 'off'}`);
    }, { hint: DISTANCE_GUARD_WORDS.tip, ariaLabel: DISTANCE_GUARD_WORDS.label });
    const dgCb = dgRow.querySelector('input');
    dgCb.dataset.distanceGuard = '1';
    reset.bind(dgRow, {
      get: () => distanceGuard(),
      def: false,
      set: (v) => setDistanceGuard(!!v),
      repaint: () => { dgCb.checked = distanceGuard(); },
    });
    const syncControls = () => { for (const g of GATES) boxes[g].checked = gate(g); const v = space(); sIn.value = String(v); sOut.textContent = fmtSpace(v); dgCb.checked = distanceGuard(); reset.sync(); };
    const incoming = document.createElement('div'); incoming.dataset.incoming = '1';
    const lists = document.createElement('div'); lists.dataset.lists = '1';
    const tries = document.createElement('div'); tries.dataset.tries = '1'; void readTries(tries);
    body.append(
      sectionCard('Consent', ...gateRows, noteRow('Everyone starts with the same defaults; changes apply only to your body.', { dataNote: 'rule' })).group,
      sectionCard('Personal space', sRow, dgRow).group,
      incoming, lists, tries,
      reset.footer(),
    );
    const paintLists = () => {
      lists.textContent = '';
      const mine = hiddenPeople(); if (mine.length) lists.append(sectionHead('Blocked or muted by you'));
      for (const p of mine) {
        const row = document.createElement('div'); row.className = 'row wide'; row.dataset.list = 'hidden'; row.dataset.id = p.id;
        const who = document.createElement('span'); who.className = 'nm'; who.textContent = `${p.name} (${p.hide ? 'blocked' : 'muted'})`;
        const rm = document.createElement('button'); rm.type = 'button'; rm.textContent = p.hide ? 'unblock' : 'unmute';
        rm.onclick = () => { setHidden(p.id, p.hide ? 'hide' : 'mute', false, p.name); };
        const ctl = document.createElement('span'); ctl.className = 'ctl'; ctl.append(rm); row.append(who, ctl); lists.append(row);
      }
      for (const [list, title, says] of LISTS) {
        const people = listed(list); if (!people.length) continue;
        const head = sectionHead(title); head.title = says; lists.append(head);
        if (list === 'block') lists.append(noteRow(`(${BLOCK_FOLLOW_WORDS})`, { dataNote: 'block-follow' }));
        for (const p of people) {
          const row = document.createElement('div'); row.className = 'row wide'; row.dataset.list = list; row.dataset.id = p.id;
          const who = document.createElement('span'); who.className = 'nm'; who.textContent = p.visit ? `${p.name} (this visit)` : p.name; who.title = p.visit ? `${p.id}: a guest, kept until they leave` : p.id;
          const rm = document.createElement('button'); rm.type = 'button'; rm.textContent = 'remove'; rm.title = `Remove ${p.name} from this list so your consent switches apply again`;
          rm.onclick = () => { if (setListed(p.id, null)) flashHint(`${p.name}: the switches answer them again`); };
          const ctl = document.createElement('span'); ctl.className = 'ctl'; ctl.appendChild(rm);
          row.append(who, ctl); lists.append(row);
        }
      }
      if (!lists.childElementCount) {
        lists.append(noteRow('Right-click someone in People Here to block them, or to always or never allow them.'));
      }
    };
    paintIncoming(incoming);
    paintLists();
    for (const ev of ['reach', 'touch', 'release']) bus.on(ev, () => paintIncoming(incoming));
    onConsentChange(() => { syncControls(); paintIncoming(incoming); paintLists(); paintTries(tries); });
    onHeldChange(() => { syncControls(); paintIncoming(incoming); paintLists(); paintTries(tries); });
    bus.on('hidden', paintLists);
    onDistanceGuardChange(() => { syncControls(); });
  }, { id: 'body', host: 'settings', keywords: [...new Set([...FIND.move, ...FIND.touch, 'distance guard', 'hide', 'bubble'])] });
}

function paintIncoming(box) {
  if (!box) return;
  const rows = incomingReaches(CONFIG.name, remotes), now = JSON.stringify(rows);
  clearTimeout(box.again); if (rows.length) box.again = setTimeout(() => paintIncoming(box), 1000);   // a hand arrives, or leaves with its body, between events
  if (box.shown === now) return;
  box.shown = now; box.textContent = '';
  if (!rows.length) return;
  const head = document.createElement('div'); head.className = 'row wide';
  const hnm = document.createElement('span'); hnm.className = 'nm'; hnm.textContent = 'Incoming reaches'; hnm.title = 'Clear ends a reach now without changing consent; set them to Never allow to keep them off.';
  head.append(hnm);
  if (rows.length > 1) {
    const all = document.createElement('button'); all.type = 'button'; all.textContent = 'clear all'; all.title = 'Clear all incoming reaches now (set them to Never allow to keep them off)';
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
  const shut = (t) => listOf(t.from) === 'block' || isHidden(t.from), open = box.rows.filter((t) => !shut(t)), blocked = box.rows.filter(shut);
  const line = (t, withLists) => {
    const row = document.createElement('div'); row.className = 'row wide'; row.dataset.try = t.from;
    const nm = document.createElement('span'); nm.className = 'nm';
    nm.textContent = `${personName(t.from)} · ${t.cls}${t.n > 1 ? ` ×${t.n}` : ''} · ${new Date(t.last).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`;
    row.append(nm);
    if (withLists && t.from !== 'guests') { const ctl = document.createElement('span'), n = personName(t.from); ctl.className = 'ctl';
      for (const [list, title] of LISTS) { if (listOf(t.from) === list) continue;
        const b = document.createElement('button'); b.type = 'button'; b.textContent = title.toLowerCase().replace(/ed$/, '');
        b.title = list === 'allow' ? `${n} may always touch and move you, intimate places too` : `put ${n} on your ${title} list`;
        b.onclick = () => { if (setListed(t.from, list, n, { guest: guests.has(t.from) })) flashHint(`${n}: ${title.toLowerCase()}`); }; ctl.append(b); }
      row.append(ctl); }
    return row;
  };
  if (open.length) { const head = document.createElement('div'); head.className = 'row wide';
    const nm = document.createElement('span'); nm.className = 'nm'; nm.textContent = 'Refused tries on you'; nm.title = 'nobody was told; only you see this'; head.append(nm); box.append(head);
    for (const t of open) box.append(line(t, true)); }
  if (blocked.length) { const d = document.createElement('details'); const sm = document.createElement('summary'); sm.textContent = `from people you never allow (${blocked.length})`; d.append(sm);
    for (const t of blocked) d.append(line(t, false)); box.append(d); }
}
