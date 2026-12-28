import { CONFIG, bus, report } from '../base.js';
import { net, identities, guests, sendRequest, replica } from '../net.js';
import { contextMenu, closeContextMenu } from '../edit/field-panels.js';
import * as R from '../../../shared/protocol/roles.js';
import { plainRefusal } from '../../../shared/protocol/refusal.js';
import { listOf, setListed, gate, BLOCK_FOLLOW_WORDS } from '../player/consent.js';
import { moderatorHeader } from './chat.js';
import { reportForm } from './reportform.js';
import { isHidden, isMuted, setHidden, blockWords } from '../hidden.js';
import { svg } from './icons.js';

let deps = { mentionPerson: () => {}, presenting: () => false, openModLog: () => {}, toast: () => {}, reach: null };
export function initPeople(d) { deps = { ...deps, ...d }; }


const wc = () => replica.st?.entities?.['@world']?.c ?? {};
/** The person behind a display name here: {display, id, anon, role, name, rank, permissions, muted, me}. */
export function personOf(display) {
  const me = display === CONFIG.name;
  if (me) { const r = net.myRights ?? {};
    return { display, me, id: net.you ?? null, anon: !!r.guest, role: r.role ?? 'basic', name: r.roleName ?? r.role, rank: r.rank ?? 0, permissions: r.permissions ?? [], muted: !!r.muted }; }
  const id = identities.get(display) ?? null, anon = guests.has(display);
  const e = id ? R.effectiveOf(wc(), id, { anon }) : { role: 'basic', name: 'Basic', rank: 0, permissions: [] };
  return { display, me: false, id, anon, ...e, muted: !!(id && net.modMuted?.[id]) };
}
export const myself = () => personOf(CONFIG.name);
function menuFor(display) {
  const me = myself(), them = personOf(display);
  if (!them.id && !them.me) return [{ id: 'mention', label: 'Mention' }, ...reachItems(display)];
  const hiddenByMe = isHidden(them.id);
  const role = { id: 'role-line', dim: true, label: `Role: ${them.name}${them.anon ? ' (a guest)' : ''}` };
  const items = [role, ...R.personActions(me, them, { muted: them.muted, hiddenByMe, mutedByMe: isMuted(them.id) })];
  if (them.me) return items;
  if (hiddenByMe) return [...items, { id: 'hidden-line', dim: true, label: `${display} can't touch or move you while blocked` }];
  return [...items, ...reachItems(display), { id: 'consent-head', dim: true, label: `Let ${display} touch and move you:` }, ...consentItems(them.id)];
}
/** What a card says about them. Their role, unless it's basic (`role`, `owner`). What they may do to you now (`lets`: on|off by your own switches, always|never when you listed them; null once
 *  blocked, which covers it), and in words who has muted or blocked them (`said`). Never what they have set for you: a card
 *  that showed it would tell people who has blocked them. */
export function statusOf(display) {
  const them = personOf(display); if (!them.id || them.me) return { said: [], lets: null };
  const role = { role: R.badgeOf(them)?.text ?? null, owner: isOwner(them) };
  if (isHidden(them.id)) return { ...role, said: ['blocked by you'], lets: null };
  const listed = { allow: 'always', block: 'never' }[listOf(them.id)], now = (g) => listed ?? (gate(g) ? 'on' : 'off');
  return { ...role, said: [isMuted(them.id) && 'muted by you', them.muted && 'muted by a moderator'].filter(Boolean), lets: { touch: now('touch'), move: now('move') } };
}
const isOwner = (p) => !p.anon && R.isOwner(p);
/** The one role a list of names marks. Everybody's is in their menu. */
export const crownHtml = (display) => (isOwner(personOf(display))
  ? `<span class="who-crown" role="img" aria-label="Owner" title="Owner">${svg('crown', 13)}</span>` : '');
export const isPhone = () => (typeof matchMedia !== 'undefined' && matchMedia('(pointer: coarse)').matches) || innerWidth <= 600;

const DURATIONS = [[10, '10 min'], [60, '1 hour'], [1440, '1 day'], [10080, '7 days'], [43200, '30 days']];
const LIMIT = { mute: [5, 10080], ban: [1440, Infinity] };
const PRESETS = Object.fromEntries(Object.entries(LIMIT).map(([v, [lo, hi]]) => [v, DURATIONS.filter(([m]) => m >= lo && m <= hi)]));
const REASONS = ['spam', 'harassment', 'other'];
const VERB = { warn: 'Warn', mute: 'Mute', kick: 'Kick', ban: 'Ban' };
const SAY = { warn: 'They see a notice they must dismiss.', mute: 'Nobody hears them on the chosen channels until it ends.',
  kick: "They're removed now and may come straight back. A ban keeps them out.", ban: "They're removed and kept out until it ends." };
/** A guest has no account, so these go by address (server/moderation.ts ADDR_BAN_MS). */
const GUEST_SAY = ' They are a guest, so this goes by their address: it lasts a day at most, and it also reaches other guests who come from there.';

async function run(verb, args, what) {
  const r = await sendRequest(verb, args);
  if (r?.ok) deps.toast(`${what}: done`, 'info'); else deps.toast(r?.refused ? plainRefusal(what, r) : `${what}: refused`, 'warn', 8000);
  return r;
}
/** Do a menu item. Acts with choices open the form on `surface` ('card' | {card:{x,y}} | 'sheet' | {strip: host}). */
export function act(item, display, surface = 'card') {
  const them = personOf(display);
  switch (item) {
    case 'mention': return deps.mentionPerson(display);
    case 'history': return deps.openModLog(them.id);
    case 'unmute': return run('unmute', { who: them.id }, `unmute ${display}`);
    case 'block': case 'unblock': case 'mute-for-me': case 'unmute-for-me': return forMe(item, display, them);
    case 'report': return openReport(display, them, surface);
    case 'role': return roleMenu(display, surface);
    case 'reach': return reachMenu(display, surface);
    case 'reach-release': return deps.reach?.release(display);
    case 'consent-allow': case 'consent-block': case 'consent-default': return listPerson(item, display);
    default: if (VERB[item]) return openForm(item, display, surface);
  }
}

const FOR_ME = { block: ['hide', true, blockWords], unblock: ['hide', false, (n) => `${n} is unblocked`],
  'mute-for-me': ['mute', true, (n) => `you won't hear ${n}'s voice; everyone else still does`], 'unmute-for-me': ['mute', false, (n) => `you can hear ${n} again`] };
function forMe(item, display, them) {
  const [what, on, words] = FOR_ME[item];
  if (setHidden(them.id, what, on, display)) deps.toast(words(display), 'info', 8000);
}

const cardAnchor = (surface) => {
  if (surface && typeof surface === 'object' && surface.card) return surface.card;
  const r = document.querySelector('.sp-ctx')?.getBoundingClientRect();
  return { x: r ? r.left + 8 : innerWidth / 2, y: r ? r.top + 8 : innerHeight / 3 };
};
const isCardSurface = (surface) => surface === 'card' || !!(surface && typeof surface === 'object' && surface.card);

const menuHead = (words) => { const h = document.createElement('div'); h.className = 'sp-ctx-head'; h.textContent = words; return h; };
/** Desktop: the house context menu at (x, y). */
export function menuAt(display, x, y) {
  const items = menuFor(display);
  contextMenu(x, y, [menuHead(display), ...items.map((it) => ({ k: it.id, label: it.label, ...(it.dim ? { title: it.label } : {}), ...(it.danger || ['kick', 'ban'].includes(it.id) ? { danger: true } : {}) }))],
    (k) => { const it = items.find((i) => i.id === k); if (!it?.dim && k !== 'rank-line') act(k, display, { card: { x, y } }); });
  const m = document.querySelector('.sp-ctx'); m?.setAttribute('data-person', display);
  const bs = m?.querySelectorAll('.sp-ctx-item') ?? []; items.forEach((it, i) => { if ((it.id === 'rank-line' || it.dim) && bs[i]) { bs[i].classList.add('dim'); bs[i].disabled = true; } });
  return m;
}
/** Phone: a bottom sheet, the menu as large rows; an act's form replaces the rows in the same sheet. */
export function sheetFor(display) {
  const sh = sheet(); const items = menuFor(display);
  sh.body.innerHTML = '';
  sh.title.textContent = display;
  for (const it of items) {
    if (it.dim) { const p = document.createElement('p'); p.className = 'pm-dim'; p.textContent = it.label; sh.body.append(p); continue; }
    const b = document.createElement('button'); b.type = 'button'; b.className = `pm-row${it.danger || ['kick', 'ban'].includes(it.id) ? ' danger' : ''}`; b.textContent = it.label; b.dataset.act = it.id;
    b.onclick = () => { if (!sh.armed) return; if (!VERB[it.id] && !['role', 'reach', 'report'].includes(it.id)) closeSheet(); act(it.id, display, 'sheet'); };
    sh.body.append(b);
  }
  sh.armed = false;
  sh.root.hidden = false; requestAnimationFrame(() => sh.root.classList.add('open'));
  try { navigator.vibrate?.(15); } catch { }
  return sh.root;
}
/** VR (and any surface without popups): an inline strip of rows in `host` (under the person's row). */
export function stripFor(display, host) {
  host.innerHTML = ''; host.className = 'pm-strip';
  for (const it of menuFor(display)) {
    if (it.dim) { const p = document.createElement('div'); p.className = 'pm-dim'; p.textContent = it.label; host.append(p); continue; }
    const b = document.createElement('button'); b.type = 'button'; b.className = `pm-row${it.danger || ['kick', 'ban'].includes(it.id) ? ' danger' : ''}`; b.textContent = it.label; b.dataset.act = it.id;
    b.onclick = (e) => { e.stopPropagation(); act(it.id, display, { strip: host }); };
    host.append(b);
  }
  return host;
}

let sh = null;
function sheet() {
  if (sh?.root.isConnected) return sh;
  const root = document.createElement('div'); root.id = 'person-sheet'; root.hidden = true;
  root.innerHTML = '<div class="pm-sheet panel" role="dialog" aria-modal="true"><div class="pm-grab"></div><b class="pm-title"></b><div class="pm-body"></div><button type="button" class="pm-close">Close</button></div>';
  document.body.append(root);
  root.addEventListener('pointerdown', (e) => { if (e.target === root) closeSheet(); else sh.armed = true; });
  root.querySelector('.pm-close').onclick = closeSheet;
  sh = { root, title: root.querySelector('.pm-title'), body: root.querySelector('.pm-body') };
  return sh;
}
function closeSheet() { if (!sh) return; sh.root.classList.remove('open'); sh.root.hidden = true; }

function roleMenu(display, surface) {
  const me = myself(), them = personOf(display);
  const roles = R.grantableRoles(wc(), me).filter((r) => r.id !== 'none');
  const pick = (rid) => run('set', { id: '@world', component: `roles:${them.id}`, value: { role: rid }, ...(wc()[`roles:${them.id}`] ? { merge: true } : {}) }, `make ${display} ${rid}`);
  const items = [...roles.map((r) => ({ k: r.id, label: `${r.id === them.role ? '✓ ' : ''}${r.name}` })), ...(R.isOwner(me) || me.permissions.includes('grantRoles') ? [{ k: '::can', label: 'Exceptions…' }] : [])];
  const choose = (k) => (k === '::can' ? openCanForm(display, surface) : pick(k));
  if (isCardSurface(surface)) { const { x, y } = cardAnchor(surface); contextMenu(x, y, items, choose); return; }
  const host = surface === 'sheet' ? sheet().body : surface.strip;
  host.innerHTML = '';
  const t = document.createElement('div'); t.className = 'pm-label'; t.textContent = `${display}'s role`; host.append(t);
  for (const it of items) { const b = document.createElement('button'); b.type = 'button'; b.className = 'pm-row'; b.textContent = it.label; b.onclick = (e) => { e.stopPropagation(); if (surface === 'sheet') closeSheet(); choose(it.k); }; host.append(b); }
}

const TIER_ORDER = { social: 0, familiar: 1, intimate: 2 };
const prettyName = (s) => String(s).replace(/_/g, ' ');
const pointLabel = (name, spec) => `${prettyName(name)}${spec?.tier === 'intimate' ? ' (intimate)' : ''}`;
const limbDisplay = (R0, limb) => prettyName(R0.limbLabel(limb));
function orderedLimbs(R0) {
  const raw = R0.limbs() ?? [];
  const def = R0.defaultLimb?.() ?? null;
  return def && raw.includes(def) ? [def, ...raw.filter((l) => l !== def)] : [...raw];
}
function reachItems(display) {
  const R0 = deps.reach;
  if (!R0) return [];
  const specs = R0.specsOf(display);
  if (!specs || !Object.keys(specs).length) return [];
  const out = [];
  const active = R0.activeAt?.(display) ?? [];
  if (active.length) {
    const lbl = active.length === 1
      ? `Let go (${limbDisplay(R0, active[0].limb)}${active[0].point ? ` from ${prettyName(active[0].point)}` : ''})`
      : `Let go of ${display}`;
    out.push({ id: 'reach-release', label: lbl });
  }
  const limbs = orderedLimbs(R0);
  if (!limbs.length) {
    out.push({ id: 'reach-none', label: 'This body has nothing to reach with', dim: true });
    return out;
  }
  out.push({ id: 'reach', label: 'Touch / Reach ▸' });
  return out;
}
function openSubmenu(title, items, choose, surface, closeOnPick = true) {
  if (isCardSurface(surface)) {
    const { x, y } = cardAnchor(surface);
    return contextMenu(x, y, [menuHead(title), ...items], choose);
  }
  const host = surface === 'sheet' ? sheet().body : surface.strip;
  host.innerHTML = '';
  const t = document.createElement('div'); t.className = 'pm-label'; t.textContent = title; host.append(t);
  for (const it of items) {
    const b = document.createElement('button'); b.type = 'button'; b.className = 'pm-row'; b.textContent = it.label; b.dataset.act = it.k;
    b.onclick = (e) => {
      e.stopPropagation();
      if (closeOnPick) {
        if (surface === 'sheet') closeSheet();
        else if (surface?.strip) surface.strip.innerHTML = '';
      }
      choose(it.k);
    };
    host.append(b);
  }
  return host;
}
function reachMenu(display, surface) {
  const R0 = deps.reach;
  if (!R0) { if (surface === 'sheet') closeSheet(); return; }
  const limbs = orderedLimbs(R0);
  if (!limbs.length) { if (surface === 'sheet') closeSheet(); return; }
  if (limbs.length === 1) return reachPointMenu(display, limbs[0], surface);
  const items = limbs.map((l) => ({ k: l, label: `${limbDisplay(R0, l)} ▸` }));
  return openSubmenu(`Reach ${display} with`, items, (l) => reachPointMenu(display, l, surface), surface, false);
}
function reachPointMenu(display, limb, surface) {
  const R0 = deps.reach;
  if (!R0) { if (surface === 'sheet') closeSheet(); return; }
  const specs = R0.specsOf(display);
  if (!specs) { if (surface === 'sheet') closeSheet(); return; }
  const entries = Object.entries(specs).sort(([an, as], [bn, bs]) =>
    (TIER_ORDER[as?.tier] ?? 9) - (TIER_ORDER[bs?.tier] ?? 9) || an.localeCompare(bn));
  const items = entries.map(([name, spec]) => ({ k: name, label: pointLabel(name, spec) }));
  return openSubmenu(`Touch ${display} (${limbDisplay(R0, limb)})`, items, (pt) => R0.start(limb, display, pt), surface, true);
}

const LIST_ITEMS = [['consent-allow', 'allow', 'Always allow'], ['consent-block', 'block', 'Never allow'], ['consent-default', null, 'Default']];
/** What Default comes to now: my two switches, the ones that answer anyone on neither list. */
const defaultWords = () => (gate('touch') ? (gate('move') ? 'both' : 'touch only') : gate('move') ? 'move only' : 'neither');
function consentItems(id) {
  const now = listOf(id);
  return LIST_ITEMS.map(([k, list, label]) => ({ id: k, label: `${now === list ? '✓ ' : ''}${label}${list ? '' : `: ${defaultWords()}`}`, ...(list === 'block' ? { danger: true } : {}) }));
}
function listPerson(item, display) {
  const them = personOf(display); if (!them.id || them.me) return false;
  const list = LIST_ITEMS.find(([k]) => k === item)?.[1] ?? null;
  const changed = setListed(them.id, list, display, { guest: them.anon });
  const visit = them.anon && list ? ' — for this visit: a guest has no account to remember them by, so it ends when they leave (your gates cover everyone)' : '';
  if (changed) deps.toast((list === 'allow' ? `${display} may always touch and move you, intimate places too, whatever your switches say` : list === 'block' ? `${display} may never do anything with your body${them.anon ? '' : `: ${BLOCK_FOLLOW_WORDS}`}` : `your switches answer ${display} again`) + visit, 'info', visit ? 8000 : undefined);
  bus.emit('roster');
  return changed;
}

let card = null;
function closeCard() { card?.remove(); card = null; }
function openForm(verb, display, surface = 'card') {
  const them = personOf(display), me = myself();
  const st = { len: (PRESETS[verb] ?? [])[0]?.[0], forever: false, ch: new Set(['voice', 'chat']), reason: '', why: '' };
  const host = document.createElement('div'); host.className = 'pm-form'; host.dataset.verb = verb;
  const row = (cls, label) => { const r = document.createElement('div'); r.className = `pm-field ${cls}`; if (label) { const l = document.createElement('div'); l.className = 'pm-label'; l.textContent = label; r.append(l); } host.append(r); return r; };
  const chips = (r, opts, isOn, onPick) => { const box = document.createElement('div'); box.className = 'pm-chips';
    const paint = () => box.querySelectorAll('button').forEach((b, i) => b.setAttribute('aria-pressed', String(isOn(opts[i][0]))));
    for (const [v, label] of opts) { const b = document.createElement('button'); b.type = 'button'; b.className = 'pm-chip'; b.textContent = label; b.onclick = (e) => { e.stopPropagation(); onPick(v); paint(); }; box.append(b); }
    r.append(box); paint(); return box; };
  { const r = row('pm-who'); const n = document.createElement('b'); n.textContent = `${VERB[verb]} ${display}`; const i = document.createElement('code'); i.textContent = them.id ?? ''; i.title = 'their identity: the authority acts on this, never on a name';
    const p = document.createElement('p'); p.textContent = SAY[verb] + (them.anon && PRESETS[verb] ? GUEST_SAY : ''); r.append(n, i, p); }
  if (PRESETS[verb]) {
    const opts = [...PRESETS[verb], ...(verb === 'ban' ? [['forever', 'until lifted']] : [])];
    chips(row('pm-len', 'for how long'), opts, (v) => (v === 'forever' ? st.forever : !st.forever && st.len === v), (v) => { if (v === 'forever') st.forever = true; else { st.forever = false; st.len = v; } });
  }
  if (verb === 'mute') chips(row('pm-ch', 'channels'), [['voice', 'voice'], ['chat', 'chat']], (v) => st.ch.has(v), (v) => { if (st.ch.has(v) && st.ch.size > 1) st.ch.delete(v); else st.ch.add(v); });
  { const r = row('pm-why', verb === 'warn' ? 'why (they see it)' : 'why (optional)');
    chips(r, REASONS.map((x) => [x, x]), (v) => st.reason === v, (v) => { st.reason = st.reason === v ? '' : v; });
    const t = document.createElement('input'); t.type = 'text'; t.maxLength = R.REASON_MAX; t.placeholder = 'in your own words (optional)'; t.className = 'pm-text';
    t.addEventListener('keydown', (e) => e.stopPropagation()); t.oninput = () => { st.why = t.value; }; r.append(t); }
  const btns = row('pm-btns'); const cancel = document.createElement('button'); cancel.type = 'button'; cancel.className = 'pm-cancel'; cancel.textContent = 'Cancel';
  const go = document.createElement('button'); go.type = 'button'; go.className = `pm-go${['kick', 'ban'].includes(verb) ? ' danger' : ''}`; go.textContent = VERB[verb];
  btns.append(cancel, go);
  const done = () => closeForm(surface);
  cancel.onclick = (e) => { e.stopPropagation(); done(); };
  const strip = !isCardSurface(surface) && typeof surface === 'object';
  let armed = false;
  go.onclick = async (e) => {
    e.stopPropagation();
    const reason = [st.reason, st.why.trim()].filter(Boolean).join(': ');
    if (verb === 'warn' && !reason) { go.textContent = 'say why first'; return; }
    if (strip && ['kick', 'ban'].includes(verb) && !armed) { armed = true; go.textContent = `confirm: ${VERB[verb].toLowerCase()} ${display}`; go.classList.add('armed'); return; }
    const args = { who: them.id, ...(reason ? { reason } : {}) };
    if (verb === 'mute') Object.assign(args, { minutes: st.len, channels: [...st.ch] });
    if (verb === 'ban' && !st.forever) args.days = st.len / 1440;
    const what = `${VERB[verb].toLowerCase()} ${display}`;
    const r = await run(verb, args, what);
    if (r?.ok) done(); else if (r?.refused) { let p = host.querySelector('.pm-err'); if (!p) { p = document.createElement('p'); p.className = 'pm-err'; host.insertBefore(p, btns); } p.textContent = plainRefusal(what, r); }
  };
  showForm(host, surface);
  if (isCardSurface(surface)) go.focus();
  return host;
}
function openReport(display, them, surface) {
  showForm(reportForm({ who: them.id, name: display, done: () => closeForm(surface) }), surface);
}
const closeForm = (surface) => { if (isCardSurface(surface)) closeCard(); else if (surface === 'sheet') closeSheet(); else surface.strip.innerHTML = ''; };
function showForm(host, surface) {
  if (isCardSurface(surface)) { closeCard(); card = document.createElement('div'); card.id = 'person-form'; const c = document.createElement('div'); c.className = 'pm-card panel'; c.setAttribute('role', 'dialog'); c.append(host); card.append(c);
    card.addEventListener('pointerdown', (e) => { if (e.target === card) closeCard(); }); card.addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.stopPropagation(); closeCard(); } });
    document.body.append(card); }
  else if (surface === 'sheet') { const s2 = sheet(); s2.title.textContent = ''; s2.body.innerHTML = ''; s2.body.append(host); s2.root.hidden = false; s2.root.classList.add('open'); }
  else { surface.strip.innerHTML = ''; surface.strip.append(host); }
}
function openCanForm(display, surface) {
  const them = personOf(display); const cur = wc()[`roles:${them.id}`]?.can ?? {};
  const host = document.createElement('div'); host.className = 'pm-form';
  const h = document.createElement('b'); h.textContent = `${display}: exceptions to ${them.name}`; host.append(h);
  const st = { ...cur };
  for (const k of R.PERMISSION_NAMES) {
    const r = document.createElement('div'); r.className = 'pm-can';
    const l = document.createElement('span'); l.textContent = k; l.title = R.PERMISSIONS[k].text;
    const sel = document.createElement('select'); for (const [v, t] of [['', 'as the role'], ['on', 'on'], ['off', 'off']]) { const o = document.createElement('option'); o.value = v; o.textContent = t; sel.append(o); }
    sel.value = st[k] === true ? 'on' : st[k] === false ? 'off' : ''; sel.onchange = () => { if (!sel.value) delete st[k]; else st[k] = sel.value === 'on'; };
    r.append(l, sel); host.append(r);
  }
  const b = document.createElement('button'); b.type = 'button'; b.className = 'pm-go'; b.textContent = 'Save';
  const has = !!wc()[`roles:${them.id}`];
  // a merge keeps keys it isn't sent (RFC 7396): an exception set back to "as the role" goes as null, which removes it
  b.onclick = async () => { const cleared = Object.fromEntries(Object.keys(cur).filter((k) => !(k in st)).map((k) => [k, null]));
    const value = has ? { can: { ...st, ...cleared } } : { role: them.role, ...(Object.keys(st).length ? { can: st } : {}) };
    const r = await run('set', { id: '@world', component: `roles:${them.id}`, value, ...(has ? { merge: true } : {}) }, `${display}'s exceptions`); if (r?.ok) { closeCard(); closeSheet(); } };
  host.append(b);
  if (isCardSurface(surface)) { closeCard(); card = document.createElement('div'); card.id = 'person-form'; const c = document.createElement('div'); c.className = 'pm-card panel'; c.append(host); card.append(c); card.addEventListener('pointerdown', (e) => { if (e.target === card) closeCard(); }); document.body.append(card); }
  else if (surface === 'sheet') { const s2 = sheet(); s2.body.innerHTML = ''; s2.body.append(host); }
  else { surface.strip.innerHTML = ''; surface.strip.append(host); }
}

bus.on('warned', (m) => { import('../xr/xr-ask.js').then(({ xrActive, chooseXR }) => (xrActive()
  ? chooseXR({ title: moderatorHeader(CONFIG.world), body: `${m.by} warned you: ${String(m.reason ?? '')}`, choices: [{ v: 'ok', label: 'I understand' }], cancel: 'ok' })
  : import('../edit/confirm-center.js').then(({ confirmCenter }) => confirmCenter({ title: moderatorHeader(CONFIG.world), body: `${m.by} warned you: ${String(m.reason ?? '')}`, ok: 'I understand', cancel: 'Close' })))).catch((e) => report('warned', e)); });
export { closeContextMenu };
