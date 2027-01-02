// rolespanels — Manage world (permission-gated dock panel: People & roles, World, Card, Places, plus folded-in
// Moderation tabs Bans, Log, Scripts — each individually gated by its permission). Nothing is written on open (a role's
// absent permission reads as its built-in value, which never changes: PROTOCOL §7 "Permissions"). Roles, access and the
// World dials write each change as it is made; Card and Places write on Save, a section at a time (the card's name and
// text together; spawn and bounds together). In a headset these are quads: buttons, selects, checkboxes and text fields.
import { bus, report, CONFIG } from '../base.js';
import { copyWorldLink } from '../world-travel.js';
import { net, sendRequest, replica, identities, personName } from '../net.js';
import { makeSection, worldSettingsFrame, toast } from './ui.js';
import { setDockEntry } from './dock.js';
import * as R from '../../../shared/protocol/roles.js';
import { refusalText } from '../../../shared/protocol/refusal.js';
import { ACCESS_MODES, accessModeOf, accessModeWrites, leftWords, listedIn } from '../../../shared/protocol/access.js';
import { paintListed } from './access-panel.js';
import { serverNow, serverUntil } from '../server-clock.js';
import { COMPONENTS, resolveVersioned, rangeWords, outOfRange } from '../../../shared/protocol/component-spec.js';
import { SIM_ID } from '../../../shared/sim.js';
import { DEFAULT_SPAWN, fallBackOf } from '../../../shared/spawn.js';
import { escapeHtml as esc } from './markup.js';
import { reportHtml, showPictures } from './reportform.js';
import { REASON_WORDS, REPORT_WORDS, NOTICE_WORDS, GOOD_FAITH_WORDS, FORM_OFF_HOURS, FORM_OFF_WORDS, FORM_NEEDS_EMAIL, hoursWords } from '../../../shared/reports.js';
import { rowHtml, cardHtml } from '../edit/rows.js';
import { confirmCenter } from '../edit/confirm-center.js';   // the house yes/no: the centre card, or the ask quad in a headset

const worldComp = () => replica.st?.entities?.['@world']?.c ?? {};
const me = () => { const r = net.myRights ?? {}; return { id: net.you, role: r.role ?? 'basic', rank: r.rank ?? 0, permissions: r.permissions ?? [] }; };
const has = (k) => R.isOwner(me()) || me().permissions.includes(k);
const isOwner = () => R.isOwner(me());
const rankOfId = (id) => R.effectiveOf(worldComp(), id).rank;
const ago = (ts) => { const s = Math.round((serverNow() - ts) / 1000); return s < 60 ? `${s}s ago` : s < 3600 ? `${Math.round(s / 60)} min ago` : s < 86400 ? `${Math.round(s / 3600)} h ago` : `${Math.round(s / 86400)} d ago`; };
const ends = (until) => { if (until == null) return 'never'; const s = Math.round((until - serverNow()) / 1000); return s <= 0 ? 'ended' : s < 3600 ? `in ${Math.ceil(s / 60)} min` : s < 86400 ? `in ${Math.round(s / 3600)} h` : `in ${Math.round(s / 86400)} d`; };
const badge = (id) => { const e = R.effectiveOf(worldComp(), id); const b = R.badgeOf(e); return b ? ` <span class="who-badge" data-tone="${b.tone}">${esc(b.text)}</span>` : ''; };
async function act(verb, args, what, refresh) {
  const r = await sendRequest(verb, args);
  if (r?.ok) toast(`${what}: done`, 'info'); else toast(r?.refused ? refusalText(what, r) : `${what}: refused`, 'warn', 8000);
  await refresh?.(); return r;
}
const mayLift = (rec, power, strict = true) => { if (!has(power)) return false; if (isOwner() || rec.actor === me().id) return true; const a = rankOfId(rec.actor); return strict ? me().rank > a : me().rank >= a; };

const sections = {};
let modWho = null, modVerbs = new Set(), modBefore = null;
export function openModeration({ tab = 'log', who = null } = {}) { modWho = who; const s = sections[tab]; if (s) s.toggle(true).catch((e) => report('moderation', e)); }

async function paintBans(body) {
  const r = await sendRequest('bans', {});
  if (!r?.ok) { body.innerHTML = `<p class="rp-note">${esc(r?.refused?.reason ?? "couldn't read the ban list")}</p>`; return; }
  const now = r.now ?? [];
  const named = new Map([...now.map((x) => [x.who, x.name]), ...(r.ended ?? []).map((m) => [m.who, m.name])]);
  const nm = (id) => named.get(id) ?? personName(id);
  const row = (who, rec, kind, lift) => `<div class="rp-row" data-who="${esc(who)}"><div class="rp-main"><b>${esc(nm(who))}</b>${badge(who)} <span class="rp-dim">${esc(kind)}</span></div>`
    + `<div class="rp-sub">${rec.reason ? `${esc(rec.reason)} · ` : ''}by ${esc(rec.by ?? personName(rec.actor))}${rec.ts ? ` · ${ago(rec.ts)}` : ''} · ends ${ends(rec.until)}</div>`
    + `${lift ? `<button type="button" class="rp-btn" data-lift="${lift}" data-who="${esc(who)}">${lift === 'unban' ? 'Unban' : 'Unmute'}</button>` : ''}</div>`;
  const bans = now.filter((x) => x.ban), mutes = now.filter((x) => x.mute);
  const ended = r.ended ?? [];
  body.innerHTML = cardHtml('Banned now', bans.length ? bans.map((x) => row(x.who, x.ban, 'banned', mayLift(x.ban, 'ban') && 'unban')).join('') : '<p class="rp-note">Nobody is banned right now.</p>')
    + cardHtml('Muted now', mutes.length ? mutes.map((x) => row(x.who, x.mute, (x.mute.channels ?? ['voice', 'chat']).join(' + '), mayLift(x.mute, 'mute') && 'unmute')).join('') : '<p class="rp-note">Nobody is muted right now.</p>')
    + `<div class="sec-group"><details class="rp-ended sec-card"><summary>Ended bans (${ended.length})</summary>${ended.map((m) => row(m.who, m, 'ended', null)).join('') || '<p class="rp-note">None.</p>'}</details></div>`;
  body.querySelectorAll('button[data-lift]').forEach((b) => { b.onclick = () => act(b.dataset.lift, { who: b.dataset.who }, `${b.dataset.lift} ${nm(b.dataset.who)}`, () => paintBans(body)); });
}
/** How far on each of the two lists is: reports from in here, and notices from outside. */
const readFrom = { inside: 0, outside: 0 };
async function paintReports(body) {
  const r = await sendRequest('reports', { from: readFrom.inside });
  if (!r?.ok) { body.innerHTML = cardHtml('Reports', `<p class="rp-note">${esc(r?.refused?.reason ?? "Couldn't read the reports.")}</p>`); return; }
  const o = await sendRequest('reports', { outside: true, from: readFrom.outside }), notices = o?.notices ?? [];
  const row = (title, sub, x, inner) => `<div class="rp-row"><div class="rp-main">${title}</div><div class="rp-sub">${sub}${x.closed ? ` · closed by ${esc(x.closed.by)}, ${ago(x.closed.ts)}` : ''}</div>`
    + `${x.closed ? '' : `<button type="button" class="rp-btn" data-close="${esc(x.id)}">Close</button>`}<div class="rp-report">${inner}</div></div>`;
  const card = (x) => row(`<b>${esc(x.who.name)}</b> <span class="rp-dim">${esc(REASON_WORDS[x.reason] ?? x.reason)}${x.world !== CONFIG.world ? ` · in ${esc(x.world)}` : ''}</span>`,
    `from ${esc(x.by.name)}${x.by.guest ? ' (a guest)' : ''} · ${ago(x.ts)}`, x, reportHtml(x));
  // what somebody who isn't here typed: text, each part in a box of its own, so that it can't open anything or pass for the panel's words
  const said = (label, text) => (text ? `<div class="rp-dim">${label}</div><div class="rf-lines rf-words">${esc(text)}</div>` : '');
  const notice = (x) => row(`<b>${esc(NOTICE_WORDS[x.outside.kind] ?? x.outside.kind)}</b>`, `${x.closed ? '' : `<b>${esc(hoursWords(x.hoursLeft))}</b> · `}${ago(x.ts)} · number ${esc(x.outside.number)}`, x,
    said('Where', x.outside.where) + said('They ticked', x.outside.goodFaith && GOOD_FAITH_WORDS) + said('What they wrote', x.words) + said('Name', x.by.name) + said('How to reach them', x.outside.contact)
    + (x.closed ? said('Your answer', x.closed.answer) : `<textarea class="pm-text rp-answer" data-answer="${esc(x.id)}" rows="2" maxlength="${REPORT_WORDS}" aria-label="Your answer" placeholder="Your answer. Please say whether you removed it. They read it with their number."></textarea>`));
  const list = (rows, one, none) => rows.filter((x) => !x.closed).map(one).join('') || `<p class="rp-note">${none}</p>`;
  const pages = (key, more) => (readFrom[key] || more ? `<p class="rp-note">${readFrom[key] ? `<button type="button" class="rp-btn" data-from="${key}:0">Back to the first</button> ` : ''}${more ? `<button type="button" class="rp-btn" data-from="${key}:${readFrom[key] + (key === 'inside' ? r.reports : notices).length}">Show the next (${more} more)</button>` : ''}</p>` : '');
  // the operator's switch for the form these come by
  const f = o?.form, form = !f ? '' : `<p class="rp-dim">${esc(!f.on ? `The form for people outside is off. It comes back by itself ${ends(f.until)}.` : f.email ? FORM_OFF_WORDS : FORM_NEEDS_EMAIL)}</p>`
    + (!f.on || f.email ? `<button type="button" class="rp-btn" data-form="${f.on ? 'off' : 'on'}">${f.on ? `Turn the form off for ${FORM_OFF_HOURS} hours` : 'Turn the form on again'}</button>` : '');
  const closed = [...r.reports.filter((x) => x.closed).map(card), ...notices.filter((x) => x.closed).map(notice)];
  // a half-written answer outlives the repaint, and so does the place in it
  const written = [...body.querySelectorAll('.rp-answer')].filter((t) => t.value).map((t) => ({ id: t.dataset.answer, value: t.value, at: t === document.activeElement ? t.selectionEnd : null }));
  body.innerHTML = cardHtml('Open', list(r.reports, card, 'No open reports.') + pages('inside', r.more))
    + (notices.length || readFrom.outside || f ? cardHtml('From people outside', list(notices, notice, 'None open here.') + pages('outside', o.more) + form) : '')
    + `<p class="rp-dim">Closing notifies the reporter that their report was reviewed. Somebody outside sees it when they look up their number.</p>`
    + `<div class="sec-group"><details class="rp-ended sec-card"><summary>Closed (${closed.length})</summary>${closed.join('') || '<p class="rp-note">None.</p>'}</details></div>`;
  showPictures(body);
  for (const w of written) { const t = body.querySelector(`[data-answer="${CSS.escape(w.id)}"]`); if (t) { t.value = w.value; if (w.at !== null) { t.focus(); t.setSelectionRange(w.at, w.at); } } }
  body.querySelectorAll('.rp-answer').forEach((t) => t.addEventListener('keydown', (e) => e.stopPropagation()));
  body.querySelectorAll('button[data-from]').forEach((b) => { b.onclick = () => { const [k, n] = b.dataset.from.split(':'); readFrom[k] = Number(n); paintReports(body); }; });
  body.querySelectorAll('button[data-form]').forEach((b) => { b.onclick = () => act('report-form', { on: b.dataset.form === 'on' }, `turn the form ${b.dataset.form}`, () => paintReports(body)); });
  body.querySelectorAll('button[data-close]').forEach((b) => { b.onclick = () => { const answer = b.parentElement.querySelector('.rp-answer')?.value.trim(); act('close-report', { id: b.dataset.close, ...(answer ? { answer } : {}) }, 'close the report', () => paintReports(body)); }; });
}
const VERB_CHIPS = [['ban', 'Bans'], ['mute', 'Mutes'], ['kick', 'Kicks'], ['warn', 'Warns'], ['role', 'Roles'], ['auto-cooldown', 'Automatic']];
async function paintLog(body, { more = false } = {}) {
  if (!more) modBefore = null;
  const r = await sendRequest('modlog', { ...(modWho ? { who: modWho } : {}), ...(modBefore ? { before: modBefore } : {}), limit: 50 });
  if (!r?.ok) { body.innerHTML = cardHtml('Moderation log', `<p class="rp-note">${esc(r?.refused?.reason ?? "Couldn't read the log.")}</p>`); return; }
  const recs = (r.records ?? []).filter((x) => !modVerbs.size || modVerbs.has(x.verb) || (modVerbs.has('ban') && x.verb === 'unban') || (modVerbs.has('mute') && x.verb === 'unmute'));
  const line = (x) => `<div class="rp-row"><div class="rp-main"><span class="rp-dim">${new Date(x.ts).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })}</span> `
    + `<b>${esc(x.by ?? personName(x.actor))}</b>${x.actor && x.actor !== 'system' ? badge(x.actor) : ''} <span class="rp-verb" data-verb="${esc(x.verb)}">${esc(x.verb === 'role' ? (x.role ? `made ${x.role}` : 'took a role from') : x.verb)}</span> <b>${esc(x.name ?? personName(x.who))}</b></div>`
    + `<div class="rp-sub">${[x.reason, x.channels ? x.channels.join(' + ') : null, x.until !== undefined ? `ends ${ends(x.until)}` : null, x.verb === 'auto-cooldown' ? x.why : null].filter(Boolean).map(esc).join(' · ')}</div></div>`;
  const head = cardHtml('Filter', `<div class="rp-filters"><input type="search" class="rp-search" placeholder="Find a person by name" value="${esc(modWho ? personName(modWho) : '')}">`
    + `<div class="pm-chips">${VERB_CHIPS.map(([v, l]) => `<button type="button" class="pm-chip" data-v="${v}" aria-pressed="${modVerbs.has(v)}">${l}</button>`).join('')}</div></div>`);
  if (!more) body.innerHTML = `${head}${cardHtml('Activity', '<div class="rp-list"></div>')}`;
  const list = body.querySelector('.rp-list');
  list.querySelector('.rp-more')?.remove();
  list.insertAdjacentHTML('beforeend', recs.map(line).join('') || (more ? '' : '<p class="rp-note">No moderation events yet.</p>'));
  if (r.next) { modBefore = r.next; list.insertAdjacentHTML('beforeend', '<button type="button" class="rp-btn rp-more">Older</button>'); list.querySelector('.rp-more').onclick = () => paintLog(body, { more: true }); }
  if (!more) {
    body.querySelectorAll('.pm-chip').forEach((b) => { b.onclick = () => { const v = b.dataset.v; if (modVerbs.has(v)) modVerbs.delete(v); else modVerbs.add(v); paintLog(body); }; });
    const s = body.querySelector('.rp-search'); s.addEventListener('keydown', (e) => { e.stopPropagation(); if (e.key !== 'Enter') return;
      const q = s.value.trim(); modWho = !q ? null : /^u-/.test(q) ? q : (identities.get(q) ?? null);
      if (q && !modWho) sendRequest('whois', { name: q }).then((w) => { modWho = w?.people?.[0]?.id ?? '∅'; paintLog(body); }); else paintLog(body); });
  }
}
async function paintScripts(body) {
  const r = await sendRequest('scripts', {});
  if (!r?.ok) { body.innerHTML = cardHtml('Scripts', `<p class="rp-note">${esc(r?.refused?.reason ?? "Couldn't read the scripts.")}</p>`); return; }
  const rows = (r.scripts ?? []).map((x) => {
    const paused = x.status === 'paused'; const mine = x.sponsor === me().id;
    const may = isOwner() || mine || (has('pauseScripts') && x.sponsor && rankOfId(x.sponsor) < me().rank);
    const blocked = paused && !!x.pausedBy && x.pausedBy !== me().id && rankOfId(x.pausedBy) > me().rank;
    const btn = may && !blocked ? `<button type="button" class="rp-btn" data-id="${esc(x.id)}" data-s="${esc(x.script)}" data-p="${paused ? 0 : 1}">${paused ? 'Resume' : 'Pause'}</button>` : '';
    return `<div class="rp-row"><div class="rp-main"><b>${esc(x.id)}</b> <code>${esc(String(x.script).replace(/^script:/, ''))}</code> <span class="rp-status" data-s="${esc(x.status)}">${esc(x.status)}</span></div>`
      + `<div class="rp-sub">sponsor ${esc(x.sponsor ? personName(x.sponsor) : 'nobody')}${x.sponsor ? badge(x.sponsor) : ''}${paused ? ` · paused${x.pausedBy ? ` by ${esc(personName(x.pausedBy))}` : ''}${x.pausedTs ? `, ${ago(x.pausedTs)}` : ''}` : ''}</div>${btn}</div>`;
  }).join('');
  body.innerHTML = cardHtml('Scripts', rows || '<p class="rp-note">No scripts in this world.</p>');
  body.querySelectorAll('button[data-s]').forEach((b) => { b.onclick = () => act('set', { id: b.dataset.id, component: b.dataset.s, value: { paused: b.dataset.p === '1' }, merge: true }, `${b.dataset.p === '1' ? 'pause' : 'resume'} ${b.dataset.id}`, () => paintScripts(body)); });
}

export const mayDebug = () => isOwner() || has('build') || has('inspect');
/** the open reports I may read: a number, or null when I read none here (the server says which: server/reports.ts) */
const readsReports = () => net.reportsOpen != null;
export const mayManageWorld = () => readsReports() || isOwner() || has('editWorld') || has('grantRoles') || R.MOD_POWERS.some(has);

function syncRoleDock() {
  const wantDebug = mayDebug();
  const wantManage = mayManageWorld();
  setDockEntry({ id: 'debug', icon: 'bug', always: true, order: 1, when: mayDebug }, wantDebug);
  setDockEntry({ id: 'world-settings', icon: 'flag', always: true, order: 2, when: mayManageWorld }, wantManage);

  // Moderation tabs (Bans / Log / Scripts) fold straight into Manage world, each still gated by its own power.
  const want = { bans: has('ban'), log: R.MOD_POWERS.some(has), scripts: has('pauseScripts'), reports: readsReports() };
  const anyMod = Object.values(want).some(Boolean);
  if (!anyMod) { for (const k of Object.keys(sections)) { sections[k].remove(); delete sections[k]; } return; }
  worldSettingsFrame();
  const make = { reports: () => makeSection('Reports', (b) => paintReports(b), { id: 'mod-reports', host: 'world-settings', when: readsReports }),
    bans: () => makeSection('Bans', (b) => paintBans(b), { id: 'mod-bans', host: 'world-settings', when: () => has('ban') }),
    log: () => makeSection('Log', (b) => paintLog(b), { id: 'mod-log', host: 'world-settings', when: () => R.MOD_POWERS.some(has) }),
    scripts: () => makeSection('Scripts', (b) => paintScripts(b), { id: 'mod-scripts', host: 'world-settings', when: () => has('pauseScripts') }) };
  for (const k of ['reports', 'bans', 'log', 'scripts']) { if (want[k] && !sections[k]) sections[k] = make[k](); else if (!want[k] && sections[k]) { sections[k].remove(); delete sections[k]; } }
}

const PERM_LABEL = {
  build: 'Build',
  inspect: 'Inspect',
  editOthers: "Edit others' work",
  editWorld: 'Edit world',
  generate: 'Generate assets',
  scripts: 'Run scripts',
  pauseScripts: 'Pause scripts',
  mute: 'Mute people',
  kick: 'Kick people',
  ban: 'Ban people',
  grantRoles: 'Manage roles',
  fly: 'Fly',
  readChat: 'Read all chat',
};
const permLabel = (k) => PERM_LABEL[k] ?? k;
const ro = (what = 'the owner') => `<p class="rp-ro">Only ${what} can change this.</p>`;
const narrow = (body) => (body.closest('.frame')?.clientWidth ?? innerWidth) < 440;
let gridRole = null;
function defsValue() { const d = worldComp()['role-defs']; return d && typeof d === 'object' ? JSON.parse(JSON.stringify(d)) : {}; }
async function writeDefs(next, what) { return act('set', { id: '@world', component: 'role-defs', value: next }, what); }
function holdersOf(rid) { const c = worldComp(); return Object.keys(c).filter((k) => k.startsWith('roles:') && c[k]?.role === rid).map((k) => k.slice(6)); }
function paintRoles(body) {
  const roles = R.rolesOf(worldComp()); const edit = isOwner(); const grant = has('grantRoles');
  const cell = (r, k) => {
    const on = !!r.can[k]; const lockedOwner = r.id === 'owner';
    const need = R.PERMISSIONS[k].needs.find((n) => !r.can[n]);
    const dis = !edit || lockedOwner || (!!need && !on);
    const why = lockedOwner ? 'The owner holds every permission, always.' : need && !on ? `Requires ${permLabel(need)}: turn ${permLabel(need)} on first.` : !edit ? 'Only the owner can change this.' : R.PERMISSIONS[k].text;
    return `<td class="${need && !on ? 'rp-grey' : ''}"><input type="checkbox" data-r="${esc(r.id)}" data-k="${k}" ${on ? 'checked' : ''} ${dis ? 'disabled' : ''} title="${esc(why)}" aria-label="${esc(`${r.name}: ${permLabel(k)}`)}"></td>`;
  };
  const head = (r) => `<th scope="col"><div class="rp-rname">${esc(r.name)}</div><div class="rp-dim">${holdersOf(r.id).length} ${holdersOf(r.id).length === 1 ? 'holder' : 'holders'}</div>`
    + (edit && r.custom ? `<select class="rp-above" data-r="${esc(r.id)}" title="place it above…">${roles.filter((x) => x.id !== r.id && x.id !== 'owner').map((x) => `<option value="${esc(x.id)}" ${R.rolesOf(worldComp()).find((y) => y.rank < r.rank)?.id === x.id ? 'selected' : ''}>above ${esc(x.name)}</option>`).join('')}</select><button type="button" class="rp-x" data-del="${esc(r.id)}" title="delete ${esc(r.name)}">×</button>` : '') + '</th>';
  const holders = (r) => { const ids = holdersOf(r.id); if (!ids.length) return '';
    return `<div class="rp-holders"><b>${esc(r.name)}</b>: ${ids.map((id) => `<span class="rp-holder">${esc(personName(id))}${grant && (isOwner() || (rankOfId(id) < me().rank && r.rank < me().rank)) && r.id !== 'owner' ? ` <select class="rp-change" data-who="${esc(id)}"><option value="">change ▸</option>${R.grantableRoles(worldComp(), { ...me(), permissions: me().permissions }).filter((x) => x.id !== r.id && x.id !== 'owner').map((x) => `<option value="${esc(x.id)}">${esc(x.name)}</option>`).join('')}<option value="::remove">remove (default role)</option></select>` : ''}${timeOf(id, r, grant)}</span>`).join(' · ')}</div>`; };
  const timeOf = (id, r, may) => { const u = worldComp()[`roles:${id}`]?.until; const left = Number.isSafeInteger(u) ? ` <span class="rp-dim">(${esc(leftWords(u, serverNow()))})</span>` : '';
    if (!may || r.id === 'owner' || !(isOwner() || (rankOfId(id) < me().rank && r.rank < me().rank))) return left;
    return `${left} <select class="rp-until" data-who="${esc(id)}"><option value="">ends ▸</option><option value="never">no end</option><option value="3600000">in 1 hour</option><option value="86400000">in 1 day</option><option value="604800000">in 1 week</option></select>`; };
  let html;
  if (narrow(body)) {
    if (!roles.some((r) => r.id === gridRole)) gridRole = roles[0]?.id;
    const r = roles.find((x) => x.id === gridRole);
    html = rowHtml('Role', `<select class="rp-pick">${roles.map((x) => `<option value="${esc(x.id)}" ${x.id === gridRole ? 'selected' : ''}>${esc(x.name)}</option>`).join('')}</select>`)
      + `<table class="rp-grid rp-one"><thead><tr><th></th>${head(r)}</tr></thead><tbody>${R.PERMISSION_NAMES.map((k) => `<tr><th scope="row" title="${esc(k)}"><b>${esc(permLabel(k))}</b><div class="rp-dim">${esc(R.PERMISSIONS[k].text)}</div></th>${cell(r, k)}</tr>`).join('')}</tbody></table>${holders(r)}`;
  } else {
    html = `<div class="rp-gridwrap"><table class="rp-grid"><thead><tr><th></th>${roles.map(head).join('')}</tr></thead><tbody>`
      + R.PERMISSION_NAMES.map((k) => `<tr><th scope="row" title="${esc(k)}"><b>${esc(permLabel(k))}</b><div class="rp-dim">${esc(R.PERMISSIONS[k].text)}</div></th>${roles.map((r) => cell(r, k)).join('')}</tr>`).join('')
      + `</tbody></table></div>${roles.map(holders).join('')}`;
  }
  body.innerHTML = `<div class="sec-card">${html}${edit ? '<div class="rp-actions"><button type="button" class="rp-btn" data-add>+ Role</button></div>' : ro()}</div>`;
  body.querySelector('.rp-pick')?.addEventListener('change', (e) => { gridRole = e.target.value; paintRoles(body); });
  body.querySelectorAll('input[type=checkbox][data-k]').forEach((cb) => { cb.onchange = () => {
    const rid = cb.dataset.r, k = cb.dataset.k; const r = R.roleDef(worldComp(), rid); const d = defsValue();
    const can = { ...r.can, [k]: cb.checked };
    if (!cb.checked) for (const x of R.PERMISSION_NAMES) if (R.PERMISSIONS[x].needs.includes(k)) can[x] = false;
    d[rid] = { ...(d[rid] ?? {}), ...(r.custom ? { name: d[rid]?.name ?? rid, rank: r.rank } : {}), can };
    writeDefs(d, `${r.name}: ${k} ${cb.checked ? 'on' : 'off'}`).then(() => paintRoles(body)); }; });
  body.querySelectorAll('select.rp-above').forEach((s) => { s.onchange = () => {
    const rid = s.dataset.r, below = R.roleDef(worldComp(), s.value); const above = R.rolesOf(worldComp()).filter((x) => x.rank > below.rank && x.id !== rid).sort((a, b) => a.rank - b.rank)[0];
    const lo = below.rank, hi = above?.rank ?? 255; const rank = Math.floor((lo + hi) / 2);
    if (rank <= lo || rank >= hi) return toast('no room there: move another role first', 'warn');
    const d = defsValue(); d[rid] = { ...d[rid], rank }; writeDefs(d, `place ${rid} above ${below.name}`).then(() => paintRoles(body)); }; });
  body.querySelectorAll('select.rp-change').forEach((s) => { s.onchange = () => { const v = s.value; if (!v) return; const who = s.dataset.who;
    (v === '::remove' ? act('delete', { id: '@world', component: `roles:${who}` }, `${personName(who)}: back to the default role`) : act('set', { id: '@world', component: `roles:${who}`, value: { role: v }, ...(worldComp()[`roles:${who}`] ? { merge: true } : {}) }, `make ${personName(who)} ${v}`)).then(() => paintRoles(body)); }; });
  body.querySelectorAll('select.rp-until').forEach((s) => { s.onchange = () => { const v = s.value; if (!v) return; const who = s.dataset.who;
    const { until: _u, ...cur } = worldComp()[`roles:${who}`] ?? {};
    act('set', { id: '@world', component: `roles:${who}`, value: v === 'never' ? cur : { ...cur, until: serverUntil(Number(v)) } }, `${personName(who)}: ${v === 'never' ? 'no end' : `ends ${ends(serverNow() + Number(v))}`}`).then(() => paintRoles(body)); }; });
  body.querySelectorAll('button[data-del]').forEach((b) => { b.onclick = () => deleteRole(b.dataset.del, body); });
  body.querySelector('button[data-add]')?.addEventListener('click', () => addRole(body));
}
function addRole(body) {
  const box = document.createElement('div'); box.className = 'pm-form rp-add';
  const roles = R.rolesOf(worldComp()).filter((r) => r.id !== 'owner');
  box.innerHTML = rowHtml('Name', '<input class="pm-text" maxlength="32" placeholder="Crew">')
    + rowHtml('Place above', `<select>${roles.map((r) => `<option value="${esc(r.id)}">${esc(r.name)}</option>`).join('')}</select>`)
    + '<div class="pm-btns"><button type="button" class="pm-cancel">Cancel</button><button type="button" class="pm-go">Add</button></div>';
  body.querySelector('.rp-actions').before(box);
  const inp = box.querySelector('input'); inp.addEventListener('keydown', (e) => e.stopPropagation()); inp.focus();
  box.querySelector('.pm-cancel').onclick = () => box.remove();
  box.querySelector('.pm-go').onclick = () => {
    const name = inp.value.trim(); if (!name) return inp.focus();
    const base = R.looksOwner(name) ? 'role' : name.toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '').replace(/^[^a-z]+/, '').slice(0, 20) || 'role';
    const defs = defsValue(); const taken = (x) => R.BUILTIN_IDS.includes(x) || !R.isRoleId(x) || Object.hasOwn(defs, x);
    let id = base; for (let n = 2; taken(id); n++) id = `${base}-${n}`;
    const below = R.roleDef(worldComp(), box.querySelector('select').value); const above = R.rolesOf(worldComp()).filter((x) => x.rank > below.rank).sort((a, b) => a.rank - b.rank)[0];
    const rank = Math.floor((below.rank + (above?.rank ?? 255)) / 2);
    if (rank <= below.rank) return toast('no room there: move another role first', 'warn');
    const d = defsValue(); d[id] = { name, rank, can: {} }; writeDefs(d, `add ${name}`).then(() => paintRoles(body));
  };
}
function deleteRole(rid, body) {
  const ids = holdersOf(rid); const d = defsValue(); delete d[rid];
  if (!ids.length && worldComp()['default-role']?.role !== rid) return writeDefs(d, `delete ${rid}`).then(() => paintRoles(body));
  const box = document.createElement('div'); box.className = 'pm-form';
  const others = R.rolesOf(worldComp()).filter((r) => r.id !== rid && r.id !== 'owner');
  box.innerHTML = `<p>${ids.length} ${ids.length === 1 ? 'participant holds' : 'participants hold'} ${esc(rid)}. Move them to <select>${others.map((r) => `<option value="${esc(r.id)}">${esc(r.name)}</option>`).join('')}</select> and delete it?</p><div class="pm-btns"><button type="button" class="pm-cancel">Cancel</button><button type="button" class="pm-go danger">Move and delete</button></div>`;
  body.querySelector('.rp-actions').before(box);
  box.querySelector('.pm-cancel').onclick = () => box.remove();
  box.querySelector('.pm-go').onclick = () => { const to = box.querySelector('select').value;
    const ops = [...ids.map((id) => ({ verb: 'set', args: { id: '@world', component: `roles:${id}`, value: { role: to }, merge: true } })),
      ...(worldComp()['default-role']?.role === rid ? [{ verb: 'set', args: { id: '@world', component: 'default-role', value: { ...worldComp()['default-role'], role: to } } }] : []),
      { verb: 'set', args: { id: '@world', component: 'role-defs', value: d } }];
    act('batch', { requests: ops, label: `delete role ${rid}` }, `move ${ids.length} to ${to} and delete ${rid}`).then(() => paintRoles(body)); };
}
const ACCESS_MODE_LABELS = { open: 'Open', public: 'Public', watch: 'Watch only', 'invite-only': 'Invite-only' };
function paintAccess(body) {
  const a = worldComp().access ?? {}, dr = worldComp()['default-role'] ?? {}; const edit = isOwner();
  const roles = R.rolesOf(worldComp()).filter((r) => r.id !== 'owner');
  const def = R.roleDef(worldComp(), dr.role ?? R.BASE);
  const warn = def && (R.MOD_POWERS.some((k) => def.can[k]) || def.can.generate || dr.can?.generate) ? `<p class="rp-warn">Everyone signed in who arrives holds ${esc(R.roleWords(worldComp(), def.id))}: they ${R.MOD_POWERS.some((k) => def.can[k]) ? 'may moderate anyone ranked below them, guests included' : ''}${R.MOD_POWERS.some((k) => def.can[k]) && (def.can.generate || dr.can?.generate) ? ' and ' : ''}${def.can.generate || dr.can?.generate ? "spend the world's generation credit" : ''}.</p>` : '';
  const sel = (k, opts, v) => `<select data-k="${k}" ${edit ? '' : 'disabled'}>${opts.map(([x, l]) => `<option value="${esc(x)}" ${x === v ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select>`;
  const mode = accessModeOf(worldComp());
  const modeNote = mode === 'signed-in' ? 'Anyone signed in may come in.' : `${ACCESS_MODES[mode].charAt(0).toUpperCase()}${ACCESS_MODES[mode].slice(1)}.`;
  body.innerHTML = `<div class="sec-card">`
    + `<div class="rp-actions rp-access-modes">${Object.keys(ACCESS_MODES).map((d) => `<button type="button" class="rp-btn${d === mode ? ' rp-on' : ''}" data-access-mode="${d}" aria-pressed="${d === mode}" title="${esc(ACCESS_MODES[d])}" ${edit ? '' : 'disabled'}>${esc(ACCESS_MODE_LABELS[d] ?? d)}</button>`).join('')}</div>`
    + `<p class="rp-dim">${esc(modeNote)}</p>`
    + rowHtml('Who can come in', sel('join', [['anyone', 'Anyone'], ['signed-in', 'Signed-in participants'], ['listed', 'Only participants with a role here']], a.join ?? 'anyone'))
    + (a.join === 'listed' ? rowHtml('Everyone else', sel('watch', [['', 'Can\'t see this world'], ['anyone', 'May watch (no body)']], a.watch ?? '')) : '')
    + rowHtml('Participants who arrive get', sel('role', roles.map((r) => [r.id, r.name]), def?.id ?? R.BASE))
    + rowHtml('Participants without an account get', sel('guests', roles.filter((r) => r.rank <= (def?.rank ?? 0)).map((r) => [r.id, r.name]), R.guestRoleOf(worldComp())))
    + rowHtml('Most participants at once', `<input type="number" min="1" max="200" data-k="max" value="${a.max ?? ''}" placeholder="No limit" ${edit ? '' : 'disabled'}>`)
    + rowHtml('Accounts at least', `<input type="number" min="0" max="365" step="1" data-k="minAccountDays" value="${a.minAccountDays || ''}" placeholder="Any age" ${edit ? '' : 'disabled'}><span class="note">days old</span>`)
    + `<p class="rp-dim">When set, guests can't come in; applies to dated accounts (non-Discord, local, and agent accounts are exempt). Moderators and owners listed here get in unless banned${a.soft ? ` · recommended: ${a.soft}` : ''}.</p>${warn}${edit ? '' : ro()}`
    + `</div>`;
  body.querySelectorAll('button[data-access-mode]').forEach((bt) => { bt.onclick = async () => { const d = bt.dataset.accessMode; if (d === mode) return;
    const noRole = () => (d === 'invite-only' || d === 'watch' ? [...new Set(identities.values())].filter((id) => !listedIn(worldComp(), id, serverNow())).length : 0);
    // counted again once it is answered: someone who arrived while it was asked is asked about too
    for (let told = 0, out = noRole(); out > told; told = out, out = noRole())
      if (!(await confirmCenter({ title: 'Restrict access?', body: `${out} ${out === 1 ? 'person' : 'people'} here ${out === 1 ? 'has' : 'have'} no role and will have to leave${d === 'watch' ? ' (they may watch)' : ''}.`, ok: 'Restrict it', cancel: 'Keep it open', safe: true }))) return;
    const ops = accessModeWrites(d, worldComp()).map((w) => ({ verb: 'set', args: { id: '@world', component: w.component, value: w.value } }));
    act(ops.length === 1 ? ops[0].verb : 'batch', ops.length === 1 ? ops[0].args : { requests: ops, label: `access: ${d}` }, `access: ${d}`).then(() => paintAccess(body)); }; });
  body.querySelectorAll('[data-k]').forEach((x) => { x.addEventListener('keydown', (e) => e.stopPropagation()); x.onchange = () => {
    const k = x.dataset.k;
    if (k === 'role' || k === 'guests') act('set', { id: '@world', component: 'default-role', value: { [k]: x.value }, merge: true }, `${k === 'role' ? 'arrivals' : 'guests'}: ${x.value}`).then(() => paintAccess(body));
    else { const v = { ...(worldComp().access ?? { join: 'anyone' }) }; if (k === 'max') { if (x.value) v.max = Math.max(1, Math.min(200, Number(x.value))); else delete v.max; }
      else if (k === 'minAccountDays') { const d = Math.round(Number(x.value)); if (x.value && d > 0) v.minAccountDays = Math.min(365, d); else delete v.minAccountDays; }
      else if (k === 'watch') { if (x.value) v.watch = x.value; else delete v.watch; }
      else { v[k] = x.value; if (k === 'join' && x.value !== 'listed') delete v.watch; }
      act('set', { id: '@world', component: 'access', value: v }, 'access').then(() => paintAccess(body)); } }; });
  const listed = document.createElement('div'); listed.className = 'ap-listed'; body.append(listed); paintListed(listed);
}
// World: the owner's dials over @world components (capacity, physics-engine). Write only on an explicit edit, never
// on open, and only the field that changed: an absent capacity field is this server's current default (PROTOCOL
// §9.2), and writing the others too would freeze today's defaults into the log.
const CAP = 'capacity', CAP_FIELDS = ['entities', 'guestEntities', 'avatar', 'shaderKB'];
const CAP_WORDS = { entities: 'Entities in this world', guestEntities: "Guests' entities, together", avatar: 'Largest avatar (entities)', shaderKB: 'Largest shader (KB, WebGL)' };
const CAP_DOCS = COMPONENTS[CAP].docs ?? {};
let serverPolicy = null, askingPolicy = false;
function policy(repaint) {
  if (!serverPolicy && !askingPolicy) { askingPolicy = true;
    sendRequest('schema', { component: CAP }).then((r) => { askingPolicy = false; if (r?.server) { serverPolicy = r.server; repaint?.(); } }).catch(() => { askingPolicy = false; }); }
  return serverPolicy;
}
function effectiveCapacity(repaint) { const { name, value } = resolveVersioned(worldComp(), 'capacity'); const P = policy(repaint);
  const ok = (x) => Number.isInteger(x) && x >= 0;
  return { name, written: value, eff: Object.fromEntries(CAP_FIELDS.map((k) => [k, ok(value?.[k]) ? value[k] : P?.defaults?.capacity?.[k] ?? null])),
    range: Object.fromEntries(CAP_FIELDS.map((k) => [k, { ...COMPONENTS[CAP].ranges?.[k], ...(P?.ceilings?.capacity?.[k] != null ? { max: P.ceilings.capacity[k] } : {}) }])) }; }
function paintWorld(body) {
  const edit = isOwner(); const c = worldComp(); const cap = effectiveCapacity(() => { if (body.isConnected) paintWorld(body); }); const R2 = cap.range;
  const pe = c['physics-engine'] ?? null;
  const num = (n) => (n == null ? '…' : n.toLocaleString('en'));
  const capRow = (k) => edit
    ? rowHtml(CAP_WORDS[k], `<input type="number" step="1" min="${R2[k].min ?? ''}" max="${R2[k].max ?? ''}" data-cap="${k}" value="${c[CAP]?.[k] ?? ''}" placeholder="${cap.eff[k] ?? ''}" aria-label="${esc(CAP_WORDS[k])}"><span class="rp-dim">${num(cap.eff[k])} (${esc(rangeWords(R2[k]))})</span>`, { title: CAP_DOCS[k] ?? '' })
    : rowHtml(CAP_WORDS[k], `<b>${num(cap.eff[k])}</b>`, { title: CAP_DOCS[k] ?? '' });
  body.innerHTML = cardHtml('Capacity',
    `<p class="rp-dim">Limits keep worlds loadable${cap.written ? '' : ' · using server defaults'}.</p>`
    + CAP_FIELDS.map(capRow).join('') + `<p class="rp-cap-note rp-warn" hidden></p>`)
    + cardHtml('Physics',
      (edit ? rowHtml('World physics', `<input type="checkbox" data-phys ${pe ? 'checked' : ''}><span class="note">Objects can fall and collide</span>`, { title: `Engine: ${SIM_ID}`, cls: 'is-toggle' }) : rowHtml('World physics', `<span>${pe ? 'On' : 'Off'}</span>`, { title: pe ? `Engine: ${pe.engine}` : '' }))
      + `<p class="rp-dim">${pe ? `Active${pe.tickMs ? ` (${pe.tickMs} ms tick)` : ''}.` : 'Off — motion components still play.'}${edit ? ' Cannot be turned off while objects are in flight.' : ''}</p>`)
    + (edit ? '' : ro());
  if (!edit) return;
  const note = body.querySelector('.rp-cap-note'); const say = (t) => { note.textContent = t; note.hidden = !t; };
  body.querySelectorAll('input').forEach((x) => x.addEventListener('keydown', (e) => e.stopPropagation()));
  body.querySelectorAll('input[data-cap]').forEach((x) => { x.onchange = () => {
    const k = x.dataset.cap; const raw = x.value.trim();
    if (raw === '') { say(''); x.value = worldComp()[CAP]?.[k] ?? ''; return; }
    const n = Number(raw); const r = effectiveCapacity().range[k];
    if (!Number.isInteger(n) || outOfRange(r, n)) { say(`${CAP_WORDS[k]}: ${raw} isn't allowed; it must be a whole number ${rangeWords(r)}. Nothing was changed.`); toast(`${CAP_WORDS[k]}: must be ${rangeWords(r)}`, 'warn', 8000); x.value = worldComp()[CAP]?.[k] ?? ''; return; }
    say('');
    act('set', { id: '@world', component: CAP, value: { [k]: n }, merge: true }, `${CAP_WORDS[k]}: ${n}`).then((r) => { paintWorld(body);
      if (r && !r.ok) { const n2 = body.querySelector('.rp-cap-note'); n2.textContent = `${CAP_WORDS[k]}: ${r.refused?.reason ?? 'refused'}`; n2.hidden = false; } }); }; });
  body.querySelector('[data-phys]').onchange = () => { const on = body.querySelector('[data-phys]').checked;
    (on ? act('set', { id: '@world', component: 'physics-engine', value: { engine: SIM_ID } }, 'physics on') : act('delete', { id: '@world', component: 'physics-engine' }, 'physics off')).then(() => paintWorld(body)); };
}
function paintCard(body) {
  const ab = worldComp().about ?? {}; const edit = has('editWorld');
  body.innerHTML = cardHtml('World card',
    rowHtml('Name', `<input data-k="name" value="${esc(ab.name ?? '')}" ${edit ? '' : 'disabled'}>`)
    + rowHtml('Description', `<textarea data-k="text" rows="4" ${edit ? '' : 'disabled'}>${esc(ab.text ?? '')}</textarea>`, { cls: 'rp-wide' })
    + rowHtml('Address', `<code>${esc(CONFIG.world ?? '')}</code> <button type="button" class="rp-btn" data-copy-link>Copy link</button>`))
    + (edit ? '<div class="rp-actions rp-foot"><button type="button" class="rp-btn rp-primary" data-save>Save</button></div>' : ro('the owner (or someone with world-editing permission)'));
  // what was painted, as the field holds it (an input drops a newline its attribute kept): the repaint's draft test reads this
  body.querySelectorAll('[data-k]').forEach((x) => { x.defaultValue = x.value; });
  body.querySelectorAll('input,textarea').forEach((x) => x.addEventListener('keydown', (e) => e.stopPropagation()));
  body.querySelector('[data-copy-link]')?.addEventListener('click', () => { void copyWorldLink(); });
  body.querySelector('[data-save]')?.addEventListener('click', () => {
    const sent = { name: body.querySelector('[data-k=name]').value, text: body.querySelector('[data-k=text]').value };
    act('set', { id: '@world', component: 'about', value: sent }, 'the card').then((r) => { if (r?.ok) refreshCard(body, sent); });   // a refusal keeps the draft (G2-047)
  });
}
function refreshCard(body, sent = null) {
  const xs = [...body.querySelectorAll('[data-k]')]; if (!xs.length) { paintCard(body); return; }
  const ab = worldComp().about ?? {};
  for (const x of xs) if (x.value === (sent ? sent[x.dataset.k] : x.defaultValue)) { x.value = ab[x.dataset.k] ?? ''; x.defaultValue = x.value; }
}
function paintPlaces(body) {
  const sp = worldComp().spawn ?? null, bd = worldComp().bounds ?? null; const edit = has('editWorld');
  const eff = sp ?? fallBackOf(replica.st, { actor: replica.you }) ?? DEFAULT_SPAWN;
  const shownPos = sp?.pos ?? eff.pos;
  const shownRad = sp?.radius ?? eff.radius ?? DEFAULT_SPAWN.radius;
  const axes = ['X', 'Y', 'Z'];
  const v3 = (k, v) => `<span class="rp-v3">${[0, 1, 2].map((i) => `<span class="rp-axis"><i class="ax-${axes[i].toLowerCase()}">${axes[i]}</i><input type="number" step="0.5" data-k="${k}" data-i="${i}" value="${v?.[i] ?? ''}" ${edit ? '' : 'disabled'} aria-label="${k} ${axes[i].toLowerCase()}"></span>`).join('')}</span>`;
  body.innerHTML = cardHtml('Spawn',
    rowHtml('Spawn point (m)', v3('spawn', shownPos), { tag: 'div' })
    + rowHtml('Spread radius', `<input type="number" step="0.5" min="0" data-k="radius" value="${shownRad}" ${edit ? '' : 'disabled'}><span class="rp-unit">m</span>`))
    + cardHtml('Bounds',
      rowHtml('Min (m)', v3('min', bd?.min), { tag: 'div' })
      + rowHtml('Max (m)', v3('max', bd?.max), { tag: 'div' }))
    + (edit ? '<div class="rp-actions rp-foot"><button type="button" class="rp-btn rp-primary" data-save>Save</button></div>' : ro('the owner or a world editor'));
  body.querySelectorAll('input').forEach((x) => { x.defaultValue = x.value; x.addEventListener('keydown', (e) => e.stopPropagation()); });
  const raw = (k) => [0, 1, 2].map((i) => body.querySelector(`[data-k=${k}][data-i="${i}"]`).value.trim());
  const read = (k) => { const v = raw(k); if (v.every((x) => x === '')) return null; if (v.some((x) => x === '')) return 'partial'; return v.map(Number); };
  const radInput = () => body.querySelector('[data-k=radius]');
  const posDirty = () => [...body.querySelectorAll('[data-k=spawn]')].some((x) => x.value !== x.defaultValue);
  const radDirty = () => radInput().value !== radInput().defaultValue;
  const spawnDirty = () => posDirty() || radDirty();
  body.querySelector('[data-save]')?.addEventListener('click', () => {
    const pos = read('spawn'), radius = radInput().value.trim(), min = read('min'), max = read('max');
    // what's in Manage world is never deleted from here: emptied boxes are a slip (component-spec.js, above `bounds`)
    if (pos === 'partial' || (pos === null && sp)) return toast(sp ? 'Spawn: a world keeps its spawn point, so fill in x, y and z' : 'Spawn: fill in x, y and z (or leave all three empty)', 'warn');
    if (min === 'partial' || max === 'partial' || (min === null) !== (max === null) || (min === null && bd)) return toast(bd ? 'Bounds: a world keeps its bounds, so fill in all six numbers' : 'Bounds: fill in all six numbers (or leave them all empty for no bounds)', 'warn');
    if (pos === null && radius !== '' && spawnDirty()) return toast('Spawn: a radius needs a place (x, y, z)', 'warn');
    const ops = [];
    if (pos && spawnDirty()) {
      const val = { pos };
      if (radDirty() || !sp || sp.radius !== undefined) val.radius = radius !== '' ? Number(radius) : null;
      ops.push({ verb: 'set', args: { id: '@world', component: 'spawn', value: val, merge: true } });
    }
    if (min) ops.push({ verb: 'set', args: { id: '@world', component: 'bounds', value: { min, max } } });
    if (!ops.length) return toast('Places: nothing to save', 'info');
    act('batch', { requests: ops, label: 'places' }, 'places', () => paintPlaces(body));
  });
}
const IMPORTED = /^imported(?:-[a-z]+)?(?::|$)/;
function paintOld(body) {
  const st = replica.st?.entities ?? {}; const c = worldComp(); const edit = isOwner();
  const legacy = Object.keys(c).filter((k) => IMPORTED.test(k));
  const things = Object.entries(st).filter(([id, e]) => id !== '@world' && Object.keys(e.c ?? {}).some((k) => IMPORTED.test(k)));
  body.innerHTML = `<div class="sec-card">${(!legacy.length && !things.length) ? '<p class="rp-note">Nothing carried over from an older world.</p>'
    : `<p class="rp-dim">Carried over from an older world as-is; old behaviours do not run here (re-install them as scripts).</p>`
    + legacy.map((k) => `<div class="rp-row"><div class="rp-main"><code>${esc(k)}</code> ${k.startsWith('imported-behavior:') ? '<span class="rp-status" data-s="needs-reinstall">not running yet</span>' : ''}</div>${edit ? `<button type="button" class="rp-btn" data-rm="${esc(k)}">Remove</button>` : ''}</div>`).join('')
    + (things.length ? `<div class="sec-cap">Things (${things.length})</div>` + things.slice(0, 50).map(([id, e]) => `<div class="rp-row"><div class="rp-main"><b>${esc(id)}</b> ${Object.keys(e.c).filter((k) => IMPORTED.test(k)).map((k) => `<code>${esc(k)}</code>`).join(' ')}</div></div>`).join('') : '')
    + (edit ? '' : ro())}</div>`;
  body.querySelectorAll('[data-rm]').forEach((b) => { b.onclick = () => act('delete', { id: '@world', component: b.dataset.rm }, `remove ${b.dataset.rm}`, () => paintOld(body)); });
}

function parts(...ps) { return (body) => {
  if (body.childElementCount !== ps.length || [...body.children].some((d) => !d.classList.contains('rp-part'))) {
    body.innerHTML = ''; for (let k = 0; k < ps.length; k++) { const d = document.createElement('div'); d.className = 'rp-part sec-group'; body.appendChild(d); } }
  ps.forEach(([h, paint, when], k) => { const d = body.children[k]; if (when && !when()) { d.hidden = true; return; } d.hidden = false;
    const box = d.querySelector(':scope > .rp-box') ?? (() => { if (h) d.insertAdjacentHTML('beforeend', `<h4 class="sec-cap rp-h">${esc(h)}</h4>`); const b = document.createElement('div'); b.className = 'rp-box'; d.appendChild(b); return b; })();
    paint(box); }); }; }
const carriedOver = () => { const st = replica.st?.entities ?? {}; return Object.keys(worldComp()).some((k) => IMPORTED.test(k)) || Object.entries(st).some(([id, e]) => id !== '@world' && Object.keys(e.c ?? {}).some((k) => IMPORTED.test(k))); };
const paintPeople = parts(['Roles', paintRoles], ['Who may come in', paintAccess]);
const paintWorldAll = parts([null, paintWorld], ['Carried over from the old world', paintOld, carriedOver]);

let built = false;
export function initRolesPanels() {
  if (built) return; built = true;
  worldSettingsFrame();
  const ws = [makeSection('People & roles', (b) => paintPeople(b), { id: 'ws-people', host: 'world-settings', when: mayManageWorld }),
    makeSection('World', (b) => paintWorldAll(b), { id: 'ws-world', host: 'world-settings', when: mayManageWorld }),
    makeSection('Card', (b) => paintCard(b), { id: 'ws-card', host: 'world-settings', when: mayManageWorld }),
    makeSection('Places', (b) => paintPlaces(b), { id: 'ws-places', host: 'world-settings', when: mayManageWorld })];
  const PAINT = { 'ws-people': paintPeople, 'ws-world': paintWorldAll, 'ws-card': paintCard, 'ws-places': paintPlaces };
  const cardDraft = (b) => [...b.querySelectorAll('[data-k]')].some((x) => x.value !== x.defaultValue);
  let t = 0; const repaint = () => { clearTimeout(t); t = setTimeout(() => {
    for (const s of ws) if (s.isOpen) {
      if (s.key === 'ws-card' && (cardDraft(s.body) || s.body.contains(document.activeElement))) refreshCard(s.body);
      else if (!s.body.contains(document.activeElement)) PAINT[s.key]?.(s.body);
    }
    if (sections.bans?.isOpen) paintBans(sections.bans.body); }, 150); };
  bus.on('log-applied', repaint);
  bus.on('hydrated', repaint);
  bus.on('world-traveled', repaint);
  bus.on('your-rights', () => { syncRoleDock(); repaint(); });
  let had = 0; bus.on('reports-open', (n) => { syncRoleDock(); if (sections.reports?.isOpen) paintReports(sections.reports.body);
    else if (n > had) toast(`${n} ${n === 1 ? 'report' : 'reports'} to look at: Manage world › Reports`, 'info', 12000);
    had = n ?? 0; });
  bus.on('roster', () => { if (sections.bans?.isOpen) paintBans(sections.bans.body); });
  syncRoleDock();
}
export const _test = { paintRoles, paintAccess, paintWorld, paintCard, paintPlaces, paintPeople, paintWorldAll, syncRoleDock, syncModeration: syncRoleDock, sections };
