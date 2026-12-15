import { bus } from './base.js';
import * as Sel from './edit/selection.js';
import { entities, avatarMounts } from './world.js';
import { commitEdit } from './edit/inspect.js';
import { requestDebug, replica } from './net.js';
import { sendOps } from './edit/writes.js';
import { mayEdit } from './edit/build.js';
import * as OP from '../../shared/requests.js';
import { state } from './state.js';
import { offIn } from './realize/models_field.js';
import { makeSection } from './ui/ui.js';
import { logChat } from './ui/chat.js';
import { called } from './ui/plainwords.js';
import { escapeHtml as esc } from './ui/markup.js';

// The scene's shared selection and its parenting verbs, and the World panel's scripts tab. Things are read and edited in
// one place, the Hierarchy and the Inspector (edit/panels.js). The World panel's older scene tab, a second inspector
// with its own writes and no rights gate, is retired (#161).

export function treeData() {
  const kids = new Map();
  const roots = [];
  for (const [id, obj] of entities) {
    const p = obj?.userData?.mountedTo;
    if (p && entities.has(p)) {
      if (!kids.has(p)) kids.set(p, []);
      kids.get(p).push(id);
    } else roots.push(id);
  }
  const occupants = new Map();
  for (const [oid, m] of avatarMounts) {
    if (!occupants.has(m.to)) occupants.set(m.to, []);
    occupants.get(m.to).push(oid);
  }
  return { roots, kids, occupants };
}

/** The selected thing's id, or null (edit/selection.js). */
export const sceneSelected = () => { const s = Sel.selection(); return s.kind === 'things' ? s.ids[0] ?? null : null; };
/** Clear the selection (Esc, Edit ▸ deselect) — sceneSelect refuses a null id. */
export function sceneDeselect() {
  if (sceneSelected() == null) return;
  Sel.clear();
}
/** Select a thing (a world click, a Hierarchy row, a command). */
export function sceneSelect(id) {
  if (id == null || (!entities.has(id) && !offIn(state.st.entities, id))) return;
  Sel.set([id]);
}

/** Attach, keeping the current world transform (glue, don't teleport); a named socket seats there instead. Also /mount. */
export function sceneAttach(childId, parentId, slot) {
  if (slot) {
    sendOps([OP.parent(state.st, childId, parentId, { socket: slot })], { what: `seat ${childId} on ${parentId}` });
    return;
  }
  doAttach(childId, parentId);
}
function doAttach(childId, parentId) {
  if (childId === parentId) return;
  const r = commitEdit(childId, 'parent.to', parentId);
  if (r.errors?.length) return logChat('*', r.errors.join(' · '));
  logChat('*', `${called(childId)} now rides ${called(parentId)} — it moves when ${called(parentId)} moves`);
}

export function sceneDetach(id) { doDetach(id); }
function doDetach(id) {
  const r = commitEdit(id, 'parent.to', null);
  if (r.errors?.length) logChat('*', r.errors.join(' · '));
}

let scriptsApi = null;
let scriptsBody = null;
let behaviorRows = [];
let watching = null;
let pollTimer = null;
let rosterMiss = null;
let rosterAsked = 0, rosterShown = 0;

async function refreshRoster() {
  const n = ++rosterAsked;
  let r = null, miss = null;
  try { r = await requestDebug({ scripts: true }); } catch (e) { miss = e.message; }
  if (n < rosterShown) return false;
  rosterShown = n; rosterMiss = miss;
  if (!r) return false;
  behaviorRows = (r.events ?? []).filter((e) => e.kind === 'script');
  return true;
}

let paintAsked = 0, paintShown = 0;
async function paintScripts() {
  if (!scriptsBody) return;
  const n = ++paintAsked, id = watching;
  let consoleHtml = '';
  if (id) {
    const d = await requestDebug({ script: id, limit: 40 }).catch((e) => ({ status: `the log couldn't be read (${e.message})`, events: [], unread: true }));
    const lines = (d.events ?? []).map((e) =>
      `${new Date(e.ts).toTimeString().slice(0, 8)} ${esc(e.line)}`).join('\n');
    consoleHtml = `<div style="border-top:1px solid var(--edge);margin-top:6px;padding-top:6px">
      <div><b>${esc(id)}</b> — <span style="color:${/^(active|asleep)/.test(String(d.status ?? '')) ? 'var(--ok, #7c9)' : 'var(--warn, #ea5)'}">${esc(d.status ?? '?')}</span></div>
      <pre style="max-height:150px;overflow:auto;margin:4px 0;font-size:11px;white-space:pre-wrap">${lines || (d.unread ? '(the log wasn\'t read)' : '(console empty — console.log() writes here)')}</pre>
      ${mayEdit() ? '<div style="display:flex;gap:6px"><button data-act="unbind">remove</button></div>' : ''}</div>`;
  }
  if (n < paintShown || id !== watching) return;
  paintShown = n;
  const rows = behaviorRows.map((b) => {
    const ok = b.status === 'active' || b.status === 'asleep';
    return `<div class="who-row sg-script" data-id="${esc(b.id)}" style="cursor:pointer;${b.id === watching ? 'background:rgba(255,255,255,.06)' : ''}">
      <span class="n">${ok ? '▶' : '⏸'} <b>${esc(b.id)}</b>${b.attach ? ` <span style="color:var(--dim)">on ${esc(b.attach)}</span>` : ''}</span>
      <span class="d">${b.timers ? `${b.timers}⏲ ` : ''}${ok ? '' : esc(b.status ?? 'paused')}</span></div>`;
  });

  const miss = rosterMiss ? `<div style="color:var(--warn, #ea5)">the scripts couldn't be read (${esc(rosterMiss)})${rows.length ? ' — these are from the last answer' : ''}</div>` : '';
  scriptsBody.innerHTML = `<div class="stack">${miss}${rows.join('') || (miss ? '' : '<div style="color:var(--dim)">no scripts here — a script is a script:&lt;name&gt; component on a thing (docs/guide/SCRIPTS.md)</div>')}</div>${consoleHtml}
    <div style="color:var(--dim);font-size:11px;margin-top:4px">/debug [n] = flight recorder · agents: world_debug</div>`;

  for (const el of scriptsBody.querySelectorAll('.sg-script')) {
    el.onclick = () => { watching = el.dataset.id === watching ? null : el.dataset.id; paintScripts(); };
  }
  scriptsBody.querySelector('[data-act="unbind"]')?.addEventListener('click', async () => {
    const w = String(id); const i = w.indexOf('/');
    sendOps(w.startsWith('imported-behavior:') ? [OP.unset('@world', w)] : [OP.unset(w.slice(0, i), `script:${w.slice(i + 1)}`)], { what: `remove ${w}`, expect: false });
    watching = null;
    setTimeout(async () => { await refreshRoster(); paintScripts(); }, 400);
  });
}

export function initSceneGraph() {
  bus.on('hydrated', () => { if (replica.active && scriptsApi) { scriptsApi.remove(); scriptsApi = null; } });
  scriptsApi = makeSection('📜 scripts', async (body) => {
    scriptsBody = body;
    await refreshRoster();
    await paintScripts();
    clearInterval(pollTimer);
    pollTimer = setInterval(async () => {
      if (!scriptsApi?.isOpen) { clearInterval(pollTimer); pollTimer = null; return; }
      await refreshRoster();
      await paintScripts();
    }, 2500);
  }, { id: 'scripts' });
}
