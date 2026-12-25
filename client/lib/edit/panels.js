import { worldHistoryRows, historyView, HISTORY_MODES, mergeHistory } from './history-rows.js';
import { creditLine } from '../../../shared/lib-credits.js';
import { THREE } from '../core.js';
import { bus, CONFIG } from '../base.js';
import { serverNow } from '../server-clock.js';
import { entities, componentMapOf, avatarMounts, drawnModelOf, objectNameOf } from '../world.js';
import { compEntries, compKeys } from '../../../shared/protocol/view.js';
import { hasLevel } from '../../../shared/protocol/perceive.js';
import { requestDebug, sendRequest, replica, net } from '../net.js';
import { flashHint, html } from '../ui/ui.js';
import { openGripEditor } from './grip-edit.js';
import { makeSchemaFrame, resolveDelta, resolveDeltaEach, sharedRow, DIFFERS, getScrubFeel, setScrubFeel, SCRUB_SPEEDS } from './field-panels.js';
import { registerXRPanel, xrPanelsShown } from '../xr/xr-panels.js';
import { sceneSelected, sceneSelect } from '../scene-graph.js';
const OCC_ROW = 'occupant:';
import * as Sel from './selection.js';
import { latestRead } from './latest-read.js';
import { backoff } from './backoff.js';
import { state, onWorldChange } from '../state.js';
import { treeRows, kindHint, ancestors } from '../../../shared/hierarchy.js';
import { handleOf } from '../../../shared/entity-ref.js';
import { setRemoveHook, holdGhost, getTool as transformTool, setTool as setTransformTool, setSeePickFilter, workspaceMode, refuseWrite } from './build.js';
import { armSocketPlacement, socketArmed, cancelSocketArm } from './socket-edit.js';
import { defsRegistry } from '../defs.js';
import { WORLD_ID, describeWorld, worldPick, worldChoice } from '../../../shared/world-entity.js';
import { WEATHERS, effectiveSky } from '../../../shared/forecast.js';
import { openNewScript, mayScript } from './script-card.js';
import { structureTools, currentTool as structureTool, setTool as setStructureTool, newBuilding } from './structure-ui.js';
import { starterModels } from './catalog.js';
import { spawnAhead } from '../xr/world-quad.js';
import { libLabels, modelName } from '../assets.js';
import { offIn } from '../realize/models-field.js';
import { materializationStatus, retryMaterialization } from '../realize/models.js';
import { schemaFor, commitEdit, commitEach, commitMany, setEditHooks, endGesture, foldRecord, mayShape, mayGround } from './inspect.js';
import { channels, fieldAt, ADD_WORDS, libLabel, absentWord } from '../../../shared/edit-schema.js';
import { askCenter, confirmCenter } from './confirm-center.js';
import { frontOf, addOnFace } from '../face-media.js';
import { lightCasting } from '../render/light-gizmo.js';
import { myState, frameOn } from '../player/controller.js';
import * as Edits from './writes.js';
import { isMineHidden, toggleMineHidden, showAllMine, myHiddenCount } from './my-view.js';
import { agoWords, touchWords } from '../../../shared/protocol/refusal.js';
import { recordComponents } from '../../../shared/protocol/view.js';
import { RANK, lockWord } from '../../../shared/protocol/roles.js';
import { KEYHINTS, withKeys } from './key-hints.js';
import { called } from '../ui/entity-names.js';

const _wp = new THREE.Vector3();

const FOLD_LS = 'ew-insp-fold';
let folds = {};
try { folds = JSON.parse(localStorage.getItem(FOLD_LS) || '{}'); } catch { }
const foldKey = (id) => (id === WORLD_ID ? WORLD_ID : `${componentMapOf(id)?.model ?? '?'}`);
const isOpen = (id, g) => !(folds[foldKey(id)]?.[g]);
function toggleFold(id, g) {
  const k = foldKey(id); folds[k] ??= {}; folds[k][g] = !folds[k][g];
  try { localStorage.setItem(FOLD_LS, JSON.stringify(folds)); } catch { }
}
let arming = null;
let armingRef = null;
let pendingAsk = null;
let filter = '';
const HFOLD_LS = () => `ew-hier-fold:${CONFIG.world ?? ''}`;
const collapsed = new Set((() => { try { const v = JSON.parse(localStorage.getItem(HFOLD_LS()) || '[]'); return Array.isArray(v) ? v.map(String) : []; } catch { return []; } })());
const openComps = new Set((() => { try { const v = JSON.parse(localStorage.getItem('ew.hierarchy.opencomps') || '[]'); return Array.isArray(v) ? v.map(String) : []; } catch { return []; } })());
const isFolded = (id) => (hopts.comps ? !openComps.has(id) : collapsed.has(id));
const setFolded = (id, shut) => { if (hopts.comps) { if (shut) openComps.delete(id); else openComps.add(id); } if (shut) collapsed.add(id); else collapsed.delete(id); };
const descendantsOf = (id) => { const w = state.st.entities ?? {}, out = []; const kids = (p) => Object.keys(w).filter((k) => w[k]?.parent?.to === p);
  for (let q = kids(id), n = 0; q.length && n < 4096; n++) { const k = q.shift(); out.push(k); q.push(...kids(k)); } return out; };
function saveFolds() { try { localStorage.setItem(HFOLD_LS(), JSON.stringify([...collapsed])); localStorage.setItem('ew.hierarchy.opencomps', JSON.stringify([...openComps].slice(-2000))); } catch { } }
function revealPath(id) {
  let changed = false;
  for (const a of ancestors(state.st.entities ?? {}, id)) { if (collapsed.delete(a)) changed = true; if (hopts.comps && !openComps.has(a)) { openComps.add(a); changed = true; } }
  if (changed) saveFolds();
  return changed;
}
let visibleRows = [];

const worldSel = () => { const k = Sel.selection().kind; return k === 'world' || String(k).startsWith('env:'); };
const envFocus = () => { const k = Sel.selection().kind; return String(k).startsWith('env:') ? k.slice(4) : null; };
/** Create ▸ Environment (layout.js): select the world with one of its cards open and the Build tab's World presets
 *  in view — the same places a click on the World row and on Build ▸ World lead to. */
export function openWorldCard(key) {
  if (key) openEnvCard(key);
  if (buildFolds.world) buildFolds.world = false;
  selectWorld(key);
  if (key) scrollToEnvCard(key);   // as the Hierarchy's environment row does (G2-067)
}
const openEnvCard = (key) => { const g = `c:${key}`; if (!isOpen(WORLD_ID, g)) toggleFold(WORLD_ID, g); };
/** Create ▸ Environment ▸ Sky or Eanpa sky: a world with no sky gets that one, and the sky's card opens either way. */
export function createSky(system) {
  if (state.st.sky == null) { const r = commitEdit(WORLD_ID, 'sky.system', system); if (r.errors?.length) flashHint(r.errors.join(' · '), 5000, 'attn'); }
  else flashHint('This world already has a sky. Its kind is on this card.', 5000);
  openWorldCard('sky');
}
/** After the repaint, the world card's header for `key` scrolled into view. */
const scrollToEnvCard = (key) => { const title = schemaFor(WORLD_ID)?.sections?.list?.find((x) => x.key === key)?.title ?? key; requestAnimationFrame(() => cardHeader(title)?.scrollIntoView?.({ block: 'nearest' })); };
const cardHeader = (title) => [...document.querySelectorAll('[data-frame="inspector"] .sp-group')].find((b) => b.textContent.replace(/^[▸▾]\s*/, '').trim().startsWith(title));
function selectWorld(env = null) {
  arming = null; armingRef = null;
  Sel.set([WORLD_ID], env ? `env:${env}` : 'world');
  repaintAll();
}
let skyPresets = null, groundPal = null;
function loadWorldDefs() {
  defsRegistry().then((reg) => { skyPresets = reg.skyPresets ?? null; groundPal = reg.groundPalette ?? null; repaintAll(); }).catch(() => { });
}
const worldName = () => replica.st?.entities?.['@world']?.c?.about?.name || CONFIG.world || 'World';
const worldRowFields = () => ({ t: 'list', k: 'wsel', rows: [{ id: WORLD_ID, icon: 'globe', kind: 'World', label: worldName(), sub: describeWorld(state.st, serverNow(), { presets: skyPresets, clock: false }), active: worldSel(),
  title: 'the world itself: its sky, weather, rules and settings. Click to edit them in the Inspector.' }, ...envRows()] });
const ENV = [
  { key: 'sky', label: 'Sky', icon: 'sun', gone: 'no sky (the dark)' },
  { key: 'terrain', label: 'Terrain', icon: 'mountains', gone: 'the default flat ground' },
  { key: 'grass', label: 'Grass', icon: 'plant', gone: 'no grass' },
  { key: 'environment', label: 'Environment', icon: 'lightbulb', gone: 'the plain look: no fog, glow or ambient light of the world\'s own' },
];
const hasWeather = () => state.st.sky?.system !== 'skymesh';   // the default sky has none
const wxOf = () => (hasWeather() && state.st.sky ? effectiveSky(state.st.sky, serverNow()).weather ?? null : null);   // a forecast's too
function removeEnv(key) {
  const e = ENV.find((x) => x.key === key); if (!e) return;
  const path = key === 'grass' ? 'grass.mow' : `${key}.remove`;
  const r = commitEdit(WORLD_ID, path, true);
  flashHint(r.errors?.length ? r.errors.join(' · ') : `${e.label} removed: ${e.gone} (Ctrl+Z brings it back)`, r.errors?.length ? 5000 : 2600, r.errors?.length ? 'attn' : undefined);
  repaintAll();
}
function envRows() {
  const mayLook = mayShape() !== false, mayTerrain = mayGround() !== false;
  return ENV.filter((e) => state.st[e.key] != null).map((e) => { const may = e.key === 'terrain' ? mayTerrain : mayLook; return {
    id: `env:${e.key}`, icon: e.icon, label: e.label, indent: true, active: worldSel() && envFocus() === e.key,
    sub: e.key === 'sky' && wxOf() !== 'clear' ? wxOf() ?? undefined : undefined,
    title: `the world's ${e.label.toLowerCase()}: click to edit it in the Inspector${may ? `; ✕ removes it (${e.gone})` : ''}`,
    actions: may ? [{ k: 'envdel', label: '✕', danger: true, hover: true, title: `remove: ${e.gone}` }] : [] }; });
}
const HOPTS = { ids: 'show ids', idsFirst: 'ids first', kinds: 'show kinds', comps: 'list components' };
let hopts = { ids: false, idsFirst: false, kinds: false, comps: false, only: null };
const ONLY = {
  all: { label: 'show every row', test: null },
  off: { label: 'only switched off', none: 'is switched off', test: (id, w) => w[id]?.disabled === true },
  mine: { label: 'only hidden in my view', none: 'is hidden in your view', test: (id) => isMineHidden(id) },
  locked: { label: 'only locked', none: 'is locked', test: (id) => !!componentMapOf(id)?.lock },
};
try { Object.assign(hopts, JSON.parse(localStorage.getItem('ew.hierarchy.view') ?? '{}')); } catch { }
const saveHopts = () => { try { localStorage.setItem('ew.hierarchy.view', JSON.stringify(hopts)); } catch { } };

function fieldByKey(fields, action) { return (fields ?? []).find((f) => f.k === action); }
function completeRefPick(targetId) {
  if (!armingRef || !targetId || String(targetId).startsWith(OCC_ROW)) return false;
  const { id, key } = armingRef; armingRef = null;
  const what = key === 'parent.to' ? 'parent' : key.split('.').pop();
  if (targetId === id) { flashHint(key === 'parent.to' ? 'a thing can\'t be its own parent' : 'a thing can\'t reference itself', 3000); repaintAll(); return true; }
  const r = commitEdit(id, key, targetId);
  if (r.errors?.length) flashHint(r.errors.join(' · '), 5000);
  else flashHint(html`${what} → <b>${called(targetId)}</b>`, 3000);
  repaintAll();
  return true;
}
const inWorld = (id) => !!state.st.entities?.[id];
/** Every selected thing still in the world, the active one first: one switched off, or still loading, has no object and stays selected. */
export function selection() {
  const s = Sel.selection();
  return s.kind === 'things' ? s.ids.filter(inWorld) : [];
}
let hAnchor = null;
function rangeSelect(id, add) {
  const rows = visibleRows.filter(inWorld);
  const from = [hAnchor, Sel.primary()].find((a) => a != null && rows.includes(a) && Sel.isSelected(a));
  const i = rows.indexOf(from), j = rows.indexOf(id);
  if (i < 0 || j < 0) { sceneSelect(id); hAnchor = id; return true; }
  const run = i <= j ? rows.slice(i, j + 1) : rows.slice(j, i + 1).reverse();
  Sel.set(add ? [...selection(), ...run.filter((r) => !Sel.isSelected(r))] : run, 'things', id);
  return true;
}
function extendSelection(id) {
  if (inWorld(id)) Sel.toggle(id);
}
let behaviors = [];
const running = (b) => b.status === 'active' || b.status === 'asleep';
let rosterTimer = 0;
let behaviorsMiss = null;
let rosterAsked = 0, rosterShown = 0;
async function refreshBehaviors() {
  if (!Edits.hasBuildRights()) { behaviors = []; return; }
  const n = ++rosterAsked;
  let r = null, miss = null;
  try { r = await requestDebug({ scripts: true }); } catch (e) { miss = e.message; }
  if (n < rosterShown) return;
  rosterShown = n; behaviorsMiss = miss;
  if (r) behaviors = (r.events ?? []).filter((e) => e.kind === 'script');
  repaintAll();
}

// ── Server-projected read-only view via existing `look` verb (#161) ─────────────────────────────────────────────────
const NEEDS_BUILD_ROW = Object.freeze([{ t: 'info', label: '', value: 'needs build rights in this world' }]);
const seeState = { list: [], ids: new Set(), byId: new Map(), loaded: false, loading: false, error: null, listSeq: 0 };
const seePace = latestRead(250);
const explicitSee = () => workspaceMode() === 'see';
const wantSee = () => explicitSee() || (!Edits.hasBuildRights() && !!xrPanelsShown?.());
const isSeeView = () => explicitSee() || !Edits.hasBuildRights();
const thingLevel = (id) => seeState.byId.get(id)?.level ?? Edits.clientLevelFor(id);
const canSeeAsset = (t) => hasLevel(t?.level ?? 'none', 'inspect');
const seeHandle = (id) => handleOf(id, seeState.list.map((t) => t.id));
function resetSeeState() {
  seeState.list = []; seeState.ids = new Set(); seeState.byId.clear();
  seeState.loaded = false; seeState.loading = false; seeState.error = null;
}
function refreshSeeList() {
  if (!wantSee()) return;
  const n = ++seeState.listSeq;
  seeState.loading = true;
  seePace('see:list', () => sendRequest('look', { limit: 500 }).then((r) => {
    if (n !== seeState.listSeq || !wantSee()) return;
    seeState.loading = false;
    if (!r?.ok || !Array.isArray(r.things)) { seeState.error = 'could not load visible objects'; repaintAll(); return; }
    seeState.error = null;
    // Flat alphabetical order by display name (tie-break by id) so list order never shows parent/child nesting.
    const sorted = [...r.things].sort((a, b) =>
      String(a.name ?? a.id).localeCompare(String(b.name ?? b.id), undefined, { sensitivity: 'base' })
      || String(a.id).localeCompare(String(b.id)));
    seeState.list = sorted;
    seeState.ids = new Set(sorted.map((t) => t.id));
    seeState.byId = new Map(sorted.map((t) => [t.id, t]));
    seeState.loaded = true;
    const sel = sceneSelected();
    if (sel && !seeState.ids.has(sel)) Sel.clear();
    repaintAll();
  }).catch((e) => {
    if (n !== seeState.listSeq) return;
    seeState.loading = false; seeState.error = String(e?.message ?? e); repaintAll();
  }));
}
/** Read-only flat object list: reads EXCLUSIVELY from server `look` reply (zero client fold access,
 *  zero parent/child nesting, zero hidden/proxy ids, zero edit actions). */
function readOnlyHierarchyFields() {
  if (wantSee() && !seeState.loaded && !seeState.loading && !seeState.error) refreshSeeList();
  const q = filter.trim().toLowerCase();
  const sel = sceneSelected();
  const hits = q
    ? seeState.list.filter((t) => `${t.name ?? ''} ${canSeeAsset(t) ? (t.asset ?? '') : ''} ${t.id ?? ''} ${t.description ?? ''}`.toLowerCase().includes(q))
    : seeState.list;
  const rows = hits.map((t) => ({
    id: t.id,
    label: String(t.name ?? t.id),
    sub: `#${seeHandle(t.id)}`,
    title: t.description ? `${t.name ?? t.id} (#${seeHandle(t.id)} · ${t.id}) — ${t.description}` : `${t.name ?? t.id} (#${seeHandle(t.id)} · ${t.id})`,
    depth: 0,
    noDrag: true,
    active: t.id === sel,
    badges: [],
  }));
  visibleRows = rows.map((r) => r.id);
  return [
    { t: 'text', k: 'filter', label: '', value: filter, placeholder: 'filter visible things ⏎', hint: 'filters the flat list of things you can see here' },
    { t: 'tree', k: 'sel', rows, empty: seeState.error ? `couldn't read visible things (${seeState.error})` : seeState.loading && !seeState.loaded ? 'loading visible things…' : q ? `nothing matches "${filter}"` : 'nothing visible here' },
  ];
}
/** Read-only details panel: reads EXCLUSIVELY from server `look` reply (name, short handle, description, and
 *  visible interaction words only — no transforms, no components, no history, no edit controls). */
function readOnlyInspectorFields(id = sceneSelected()) {
  if (!id) return [{ t: 'info', label: 'selection', value: 'nothing selected — click a visible thing or pick one from the list', cls: 'sp-wrap' }];
  if (wantSee() && !seeState.loaded && !seeState.loading && !seeState.error) refreshSeeList();
  const item = seeState.byId.get(id) ?? null;
  if (!item) return [{ t: 'info', label: 'selection', value: seeState.error ? `couldn't read visible things (${seeState.error})` : (seeState.loading || !seeState.loaded) ? 'loading details…' : 'not visible', cls: 'sp-wrap' }];
  const handle = seeHandle(item.id);
  const f = [
    { t: 'info', label: '', vrLabel: 'name', value: String(item.name ?? item.id), bar: true, cls: 'sp-title sp-title-ro' },
    { t: 'btn', k: 'copyid', label: `#${handle}`, bar: true, deskOnly: true, cls: 'sp-iconbtn sp-handle',
      hint: `#${handle} is a short form of its id (${item.id}). Click to copy the full id.` },
  ];
  if (item.asset && canSeeAsset(item)) f.push({ t: 'info', label: 'model', value: String(item.asset), cls: 'sp-wrap' });
  if (item.description) f.push({ t: 'info', label: 'description', value: String(item.description), cls: 'sp-wrap' });
  if (Array.isArray(item.can) && item.can.length) f.push({ t: 'info', label: 'can', value: item.can.join(', '), cls: 'sp-wrap' });
  if (Array.isArray(item.state) && item.state.length) f.push({ t: 'info', label: 'state', value: item.state.join(', '), cls: 'sp-wrap' });
  if (Array.isArray(item.actions) && item.actions.length) f.push({ t: 'info', label: 'actions', value: item.actions.join(', '), cls: 'sp-wrap' });
  if (Array.isArray(item.sockets) && item.sockets.length) f.push({ t: 'info', label: 'spots', value: item.sockets.map((s) => `${s.name} (${s.as})`).join(', '), cls: 'sp-wrap' });
  if (item.grab) f.push({ t: 'info', label: 'grab', value: typeof item.grab === 'string' ? item.grab : 'grabbable', cls: 'sp-wrap' });
  if (Array.isArray(item.says) && item.says.length) f.push({ t: 'info', label: 'says', value: item.says.join(' · '), cls: 'sp-wrap' });
  if (Array.isArray(item.notForYou) && item.notForYou.length) f.push({ t: 'info', label: 'restricted', value: item.notForYou.map((x) => `${x.action}: ${x.why}`).join('; '), cls: 'sp-wrap' });
  return f;
}

function badgesFor(id) {
  const out = [];
  for (const [type, data] of compEntries(componentMapOf(id))) {
    if (type === 'lock' || type === 'hidden' || type === 'label') continue;
    if (type === 'motion' || type.startsWith('motion:')) out.push(`${type}(${data?.type ?? '…'})`);
    else if (type === 'reactions') out.push(`${type}(${Object.keys(data ?? {}).join(',')})`);
    else if (type === 'socket') out.push(`socket(${data?.name ?? ''})`);
    else out.push(type);
  }
  for (const b of behaviors) if (b.attach === id) out.push(`📜${b.id}`);
  return out;
}

let claimsByOthers = {};
bus.on('edit-dropped', repaintAll);   // a field may still show what was refused
bus.on('claims', (c) => { claimsByOthers = c ?? {}; repaintAll(); });
function hierarchyFields() {
  if (isSeeView()) return readOnlyHierarchyFields();
  const occupants = new Map();
  for (const [oid, m] of avatarMounts) {
    if (!occupants.has(m.to)) occupants.set(m.to, []);
    occupants.get(m.to).push(oid);
  }
  const world = state.st.entities ?? {};
  const sel = sceneSelected();
  const q = filter.trim().toLowerCase();
  const nameOnly = (id) => { const c = componentMapOf(id); const l = c?.label; return typeof l === 'string' && l ? l : typeof c?.socket?.name === 'string' ? c.socket.name : null; };
  const shownName = (id) => nameOnly(id) ?? (drawnModelOf(id) ? String(objectNameOf(id)) : (kindHint(world[id]) || 'thing'));
  const idOf = (id) => (hopts.ids ? { idText: id, idFirst: hopts.idsFirst } : {});   // drawn dim beside the name (widgets.js)
  const twinOf = (() => { if (hopts.ids) return () => null; const all = Object.keys(world).filter((k) => k !== WORLD_ID); const groups = new Map();
    for (const k of all) { const key = `${world[k]?.parent?.to ?? ''}\u0000${shownName(k).trim().toLowerCase()}`; groups.set(key, (groups.get(key) ?? 0) + 1); }
    return (id) => (groups.get(`${world[id]?.parent?.to ?? ''}\u0000${shownName(id).trim().toLowerCase()}`) > 1 ? `#${handleOf(id, all)}` : null); })();
  const only = ONLY[hopts.only]?.test ?? null;
  const textHit = (id) => { const m = drawnModelOf(id); return [id, world[id]?.label ?? '', m ?? '', m != null ? modelName(m) : '', kindHint(world[id]), ...Object.keys(recordComponents(world[id]))].join(' ').toLowerCase().includes(q); };
  const matches = q || only ? (id) => (!q || textHit(id)) && (!only || only(id, world)) : null;
  const underOk = (id) => !only || only(id, world);
  const occupantsOf = (id) => (occupants.get(id) ?? []).map((r) => ({ id: `${OCC_ROW}${r}`, match: (q ? r.toLowerCase().includes(q) : !only) && underOk(id) }));
  const compsOfRow = (id) => (hopts.comps ? compKeys(componentMapOf(id)).filter((k) => k !== 'label').sort().map((k) => ({ id: `comp:${id}:${k}`, match: (q ? k.toLowerCase().includes(q) : !only) && underOk(id) })) : []);
  const underOf = (id) => [...occupantsOf(id), ...compsOfRow(id)];
  const rows = treeRows(world, { collapsed: { has: isFolded }, matches, extra: underOf }).map((t) => {
    if (t.extra && t.id.startsWith('comp:')) return { id: t.id, label: t.id.slice(t.id.lastIndexOf(':') + 1), depth: t.depth, noDrag: true, dim: true, title: `a component of ${t.id.slice(5, t.id.lastIndexOf(':'))}: click to select it` };
    if (t.extra) return { id: t.id, label: `🧍 ${t.id.slice(OCC_ROW.length)}`, depth: t.depth, noDrag: true };
    const id = t.id; const bag = componentMapOf(id) ?? {};
    const badges = hopts.kinds ? badgesFor(id) : [];
    const off = offIn(world, id);
    const status = !off ? materializationStatus(id) : null;
    if (status && (status.state !== 'ready' || hopts.kinds)) badges.unshift(status.label);
    else if (!status && !entities.get(id) && !off) badges.unshift('loading…');
    if (bag.hidden === true) badges.push('hidden');
    if (claimsByOthers[id]) badges.push(`editing: ${claimsByOthers[id]}`);
    { const tw = twinOf(id); if (tw) badges.unshift(tw); }
    const selfOff = world[id]?.disabled === true;
    if (off && !selfOff) badges.push('off (above)');
    const bpLink = world[id]?.['copy-of'];
    const sub = bpLink && typeof bpLink === 'object' ? `${kindHint(world[id])} · ${bpLink.hash ? `${bpLink.name ?? 'blueprint'} copy` : `part ${bpLink.part}`}` : kindHint(world[id]);
    let heldBy = null; for (let p = world[id]?.parent?.to, n = 0; p && n < 32 && !heldBy; p = world[p]?.parent?.to, n++) if (componentMapOf(p)?.lock) heldBy = p;
    const title = [nameOnly(id) ? `${nameOnly(id)}  (id ${id})` : `id ${id}`, sub].filter(Boolean).join(' — ');
    return { id, label: shownName(id), ...idOf(id), ...(hopts.kinds ? { sub } : {}), title, depth: t.depth, active: id === sel, multi: id !== sel && Sel.isSelected(id), badges, locked: !!bag.lock, mine: isMineHidden(id),
      ...(bag.lock ? { lockLevel: lockWord(lockStrengthOf(id), componentMapOf('@world') ?? {}) } : {}), ...(heldBy && !bag.lock ? { heldBy, heldByLabel: hopts.ids ? `${shownName(heldBy)} (${heldBy})` : shownName(heldBy) } : {}),
      lockable: Edits.mayLift() && (!bag.lock || mayLiftLevel(id)),   // only someone with `build` locks and unlocks (writes.js mayLift; spec/PROTOCOL.md §7 Locks); a lock above your rank isn't yours to lift
      enabled: !selfOff, ...(off ? { off: true } : {}),
      kids: t.kids, open: t.open, ...(t.dim ? { dim: true } : {}) };
  });
  for (const r of rows) {
    if (String(r.id).startsWith(OCC_ROW) || String(r.id).startsWith('comp:')) continue;
    const mounted = !!world[r.id]?.parent;
    const lab = componentMapOf(r.id)?.label;
    r.rename = typeof lab === 'string' ? lab : '';
    r.menu = [
      { k: 'rename', label: 'rename  (F2)' },
      { k: 'find', label: 'find  (F)' },
      { k: 'duplicate', label: 'duplicate  (Ctrl+D)', title: KEYHINTS.duplicate.before },
      { k: 'attach', label: arming === r.id ? 'cancel parent pick' : 'parent to…' },
      ...(mounted ? [{ k: 'detach', label: 'unparent' }] : []),
      ...(r.lockable === false ? [] : [{ k: 'lock', label: r.locked ? 'unlock' : 'lock in place' }]),
      { k: 'myhide', label: r.mine ? 'show in my view (only you)' : 'hide in my view (only you)' },
      { k: 'hide', label: componentMapOf(r.id)?.hidden === true ? 'make visible to everyone' : 'make invisible to everyone' },
      { k: 'off', label: world[r.id]?.disabled === true ? 'switch on' : 'switch off (for everyone)' },
      { k: 'remove', label: 'remove  (X)', danger: true },
    ];
  }
  visibleRows = rows.filter((r) => !String(r.id).startsWith(OCC_ROW) && !String(r.id).startsWith('comp:')).map((r) => r.id);
  return [
    { t: 'text', k: 'filter', label: '', value: filter, placeholder: 'filter — id, label, lib, component ⏎', hint: 'non-matches hide; a match keeps its ancestors' },
    { t: 'pop', k: 'hopts', label: only ? `Options ▾ · ${ONLY[hopts.only].label}` : 'Options ▾', plain: true, deskOnly: true, bar: true, hint: 'what each row shows: names only, unless you turn more on',
      items: [...Object.keys(HOPTS).map((k) => ({ k: `hopt:${k}`, label: `${hopts[k] ? '✓' : ' '} ${HOPTS[k]}` })),
        ...Object.entries(ONLY).map(([k, o]) => ({ k: `honly:${k}`, label: `${(hopts.only ?? 'all') === k ? '✓' : ' '} ${o.label}` })),
        { k: 'fold:all-open', label: '  expand all' }, { k: 'fold:all-shut', label: '  collapse all' }] },
    ...(myHiddenCount() ? [{ t: 'btn', k: 'myshowall', label: `${myHiddenCount()} hidden in your view · show all`, bar: true, hint: 'things you hid with the eye: only your view, nobody else is affected' }] : []),
    worldRowFields(),
    { t: 'tree', k: 'sel', rows, settle: enabledSettle, rootDrop: 'drop here: no parent', empty: q ? `nothing matches "${filter}"` : only ? `nothing ${ONLY[hopts.only].none}` : 'nothing placed yet — press B in the world to place things' },
  ];
}
function myHide(id) {
  const on = toggleMineHidden(id);
  flashHint(on ? html`${thingName(id)} hidden in <b>your</b> view only: not drawn, not clickable, still solid. Nobody else is affected` : `${thingName(id)} shown again`, 2400);
  repaintAll();
}
function hierarchyDispatch(action, payload, _field, opts = {}) {
  if (isSeeView()) {
    if (action === 'filter') { filter = String(payload ?? ''); repaintAll(); return; }
    if (action === 'sel' && typeof payload === 'string' && seeState.ids.has(payload)) { Sel.set([payload]); repaintAll(); return; }
    if (action === 'step') {
      const cur = sceneSelected();
      const i = visibleRows.indexOf(cur);
      const next = visibleRows[Math.max(0, Math.min(visibleRows.length - 1, (i < 0 ? 0 : i) + payload))];
      if (next && next !== cur && seeState.ids.has(next)) Sel.set([next]);
      repaintAll();
    }
    return;
  }
  let sel = sceneSelected();
  switch (action) {
    case 'hopt:ids': case 'hopt:idsFirst': case 'hopt:kinds': case 'hopt:comps': { const k = action.slice(5); hopts[k] = !hopts[k];
      if (k === 'idsFirst' && hopts.idsFirst) hopts.ids = true;
      if (!hopts.ids) hopts.idsFirst = false;
      saveHopts(); repaintAll(); return; }
    case 'honly:all': case 'honly:off': case 'honly:mine': case 'honly:locked': { const k = action.slice(6); hopts.only = k === 'all' ? null : k; saveHopts(); repaintAll(); return; }
    case 'myhide': myHide(payload); return;
    case 'enable': { const id = payload?.id ?? payload; if (id) setEnabled([id], payload?.on ?? state.st.entities[id]?.disabled === true); return; }
    case 'myshowall': { const n = showAllMine(); flashHint(`${n} shown again`, 2000); repaintAll(); return; }
    case 'wsel': {
      if (arming || armingRef) { arming = null; armingRef = null; flashHint('the world is not a thing to point at — pick a thing; a drop on the root strip unparents', 4000); break; }
      const env = String(payload ?? '').startsWith('env:') ? String(payload).slice(4) : null;
      if (env) openEnvCard(env);
      selectWorld(env);
      if (env) scrollToEnvCard(env);
      return;
    }
    case 'envdel': removeEnv(String(payload ?? '').slice(4)); return;
    case 'sel': {
      if (String(payload).startsWith(OCC_ROW)) return;
      if (String(payload).startsWith('comp:')) payload = payload.slice(5, payload.lastIndexOf(':'));
      if (armingRef && completeRefPick(payload)) break;
      if (arming && payload !== arming) { const child = arming; arming = null; reparent(child, payload); sceneSelect(child); break; }
      if (opts.range && rangeSelect(payload, !!opts.toggle)) return;
      if (opts.toggle || (opts.extend && !opts.range)) { extendSelection(payload); hAnchor = payload; return; }
      sceneSelect(payload); hAnchor = payload;
      break;
    }
    case 'lock': toggleLock(payload); break;
    case 'rename': {
      const r = commitEdit(payload, 'flags.label', opts?.value ?? '');
      if (r.errors?.length) flashHint(r.errors.join(' · '), 5000);
      break;
    }
    case 'find': if (payload && payload !== sel) sceneSelect(payload); findSelected(); break;
    case 'attach': {
      if (arming === payload) { arming = null; flashHint('attach cancelled', 3000); break; }
      arming = payload ?? sel;
      if (arming) { sceneSelect(arming); flashHint(html`now click <b>${arming}</b>'s new parent — a row here, or the thing itself in the world`, 5000); }
      break;
    }
    case 'detach': reparent(payload ?? sel, null); break;
    case 'remove': { const ids = payload && !Sel.isSelected(payload) ? [payload] : selection(); if (ids.length) removeMany(ids); break; }
    case 'drop': reparent(payload?.id, payload?.onto); break;
    case 'filter': filter = String(payload ?? ''); break;
    case 'open': { const id = typeof payload === 'object' ? payload?.id : payload, deep = typeof payload === 'object' && !!payload?.deep;
      const was = isFolded(id); for (const k of deep ? [id, ...descendantsOf(id)] : [id]) setFolded(k, !was); saveFolds(); break; }
    case 'fold:all-open': case 'fold:all-shut': { const shut = action.endsWith('shut'); for (const k of Object.keys(state.st.entities ?? {})) setFolded(k, shut); saveFolds(); repaintAll(); return; }
    case 'hide': { const id = payload ?? sel; if (id) commitEdit(id, 'flags.hidden', componentMapOf(id)?.hidden !== true); break; }
    case 'off': { const id = payload ?? sel; if (id) commitEdit(id, 'flags.disabled', state.st.entities[id]?.disabled !== true); break; }
    case 'duplicate': duplicate(payload ?? sel); break;
    case 'step': {
      const i = visibleRows.indexOf(sel);
      const next = visibleRows[Math.max(0, Math.min(visibleRows.length - 1, (i < 0 ? 0 : i) + payload))];
      if (next && next !== sel) sceneSelect(next);
      break;
    }
  }
  repaintAll();
}

function reparent(id, onto) {
  if (!id || !foldRecord(id)) return;
  if (onto === id) return;
  const r = commitEdit(id, 'parent.to', onto ?? null);
  if (r.errors?.length) { flashHint(r.errors.join(' · '), 5000); return r; }
  if (onto && collapsed.delete(onto)) saveFolds();
  return r;
}

const dupCount = new Map();
function duplicate(id) {
  const rec = foldRecord(id); const obj = entities.get(id);
  if (!rec || !obj) return;
  const n = (dupCount.get(id) ?? 0) + 1; dupCount.set(id, n);
  const nudge = n === 2 && !rec?.['copy-of'] ? html` · copies are <b>independent</b>: for copies a newer version can be offered to, <b>Save as blueprint</b> and place them from Build ▸ Blueprints` : '';
  const since = Sel.mark();
  Edits.duplicate(id).then((r) => { const nid = r.ok && r.refs?.[0]?.id; if (!nid) return;
    const out = Edits.idOut(nid); flashHint(html`<b>${called(out)}</b> — a copy of ${called(id)}${nudge}`, nudge ? 8000 : 4000); setTimeout(() => { if (entities.has(out) && Sel.mark() === since) sceneSelect(out); }, 400); });
}

const lockStrength = new Map(), lockAsk = backoff();
const lockStrengthOf = (id) => {
  if (!componentMapOf(id)?.lock) return RANK.builder;
  if (!lockStrength.has(id)) { const ask = {}; lockStrength.set(id, ask);
    const again = () => setTimeout(() => { if (lockStrength.get(id) === ask) { lockStrength.delete(id); repaintAll(); } }, lockAsk.next());
    ask.over = sendRequest('inspect', { id }).then((r) => { if (lockStrength.get(id) !== ask) return; if (!r?.ok) return again();
      const k = r.lock?.rank; lockAsk.reset(); lockStrength.set(id, Number.isFinite(k) ? k : RANK.builder); repaintAll(); }).catch(again); }
  const k = lockStrength.get(id); return Number.isFinite(k) ? k : RANK.builder; };
/** How strong these locks are, known before anything is decided by it: a promise. One whose answer fails is judged as a builder's. */
const lockStrengthsKnown = (ids) => Promise.all(ids.map((id) => { lockStrengthOf(id); return lockStrength.get(id)?.over; }));
const myRank = () => (Number.isFinite(net.myRights?.rank) ? net.myRights.rank : RANK[net.myRights?.role] ?? RANK.builder);
const lockerOf = (id) => authorityInspect(id)?.touched?.lock?.by ?? null;
const mayLiftLevel = (id) => myRank() >= lockStrengthOf(id);
async function toggleLock(id) {
  const lk = componentMapOf(id)?.lock;
  if (!Edits.mayLift()) { flashHint('only builders and owners can lock or unlock things here'); return; }
  if (!lk) { Edits.lock(id, true); return; }
  const lockNow = () => sendRequest('inspect', { id }).then((r) => (r?.ok ? r.touched?.lock ?? null : null), () => null);
  const asked = await lockNow();
  const by = asked?.by ?? lockerOf(id), word = lockWord(lockStrengthOf(id), componentMapOf('@world') ?? {});
  if (by && by !== net.you) {
    const yes = await confirmCenter({ title: 'Unlock it?', body: `${Edits.nameOf(by)} locked this (${word} may lift it). Unlocking lets anyone who may build here move or remove it; History shows who unlocked it.`, ok: 'Unlock', cancel: 'Keep it locked', safe: true });
    if (!yes) return;
    if (!componentMapOf(id)?.lock) return;
    if ((await lockNow())?.seq !== asked?.seq) return toggleLock(id);
  }
  Edits.lock(id, false);
}
function findSelected() {
  const sel = sceneSelected(); const obj = entities.get(sel); if (!obj) return;
  const p = obj.getWorldPosition(_wp);
  const box = new THREE.Box3().setFromObject(obj), c = box.isEmpty() ? p.clone() : box.getCenter(new THREE.Vector3()), r = box.isEmpty() ? 1 : box.getSize(new THREE.Vector3()).length() / 2;
  frameOn(c, r);
  flashHint(html`<b>${sel}</b> is ${p.distanceTo(myState.pos).toFixed(0)}m away at (${p.x.toFixed(0)}, ${p.z.toFixed(0)})`, 5000);
}

const RESET = { pos: { 'pos.x': 0, 'pos.y': 0, 'pos.z': 0 }, rot: { 'rot.x': 0, 'rot.y': 0, 'rot.z': 0 }, scale: { 'pos.sx': 1, 'pos.sy': 1, 'pos.sz': 1 } };
const RESET_Q = { 'rot.qx': 0, 'rot.qy': 0, 'rot.qz': 0, 'rot.qw': 1 };
function resetTransform(what) {
  const ids = selection(); if (!ids.length) { flashHint('select something first: Alt+G resets its translate, Alt+E rotate, Alt+R scale, Ctrl+G all three', 3500); return; }
  const want = what === 'all' ? { ...RESET.pos, ...RESET.rot, ...RESET.scale } : RESET[what], word = `${{ all: 'transform', pos: 'translate', rot: 'rotate', scale: 'scale' }[what]} reset`; if (!want) return;
  commitMany(ids, (id) => {
    const have = new Set(channels(schemaFor(id)).map((c) => c.key));
    const wantHere = 'rot.x' in want && !have.has('rot.x') ? { ...want, ...RESET_Q } : want;
    return Object.fromEntries(Object.entries(wantHere).filter(([k]) => have.has(k)));
  }, word);
  flashHint(`${word}${ids.length > 1 ? ` on ${ids.length} things` : ''} — Ctrl+Z undoes`, 2200);
}

let painted = [];

/** Several things: the cards of one, with what they all have. A value that differs shows — and typing sets every one. */
function multiFields(ids) {
  const [act, ...rest] = ids, others = rest.map((x) => schemaFor(x)), schema = schemaFor(act);
  const all = (test) => { const n = ids.filter(test).length; return { on: n === ids.length, some: n > 0 && n < ids.length }; };
  const off = all((id) => state.st.entities[id]?.disabled !== true), mine = all(isMineHidden), lk = all((id) => !!componentMapOf(id)?.lock), some = 'Some are, some aren\'t. ';
  const f = [
    { ...enabledBox(act), value: off.on, mixed: off.some, hint: `${off.some ? some : ''}Tick or untick to switch all ${ids.length} on or off for everyone.` },
    { t: 'info', label: '', vrLabel: 'selection', value: thingName(act), bar: true, cls: 'sp-title' }, idHandleRow(act),
    { t: 'info', label: '', value: `+ ${rest.length} more`, bar: true, cls: 'sp-more', hint: `also selected: ${rest.map(thingName).join(', ')}. Typing sets every one, in one undo. Ctrl-click one to drop it.` },
    { t: 'btn', k: 'myhide', icon: mine.on ? 'eyeOff' : 'eye', label: '', on: mine.on, bar: true, deskOnly: true, cls: 'sp-iconbtn sp-mine', hint: `${mine.some ? some : ''}Only you: ${mine.on ? 'show' : 'hide'} all ${ids.length} in YOUR view. Nobody else is affected.` },
    { t: 'btn', k: 'hlock', icon: lk.on ? 'lock' : 'lockOpen', label: '', on: lk.on, bar: true, deskOnly: true, cls: 'sp-iconbtn', hint: `${lk.some ? some : ''}${lk.on ? 'Unlock' : 'Lock'} all ${ids.length}.` },
  ];
  if (schema.sections) pushCards(f, schema, act, { others });
  f.push({ t: 'btn', k: 'remove', label: `remove ${ids.length}`, danger: true, vrOnly: true });
  painted = filterFields(f, ifilter);
  return painted;
}

let ifilter = '';
function filterFields(f, q) {
  const needle = String(q ?? '').trim().toLowerCase();
  if (!needle) return f;
  const has = (x) => [x.label, x.k].some((v) => v != null && String(v).toLowerCase().replace(/^(ch|ed):/, '').includes(needle));
  const out = []; let group = null, rows = [], groupHit = false, any = false;
  const flush = () => {
    const keep = groupHit ? rows : rows.filter((x) => x.t !== 'info' && x.t !== 'btn' && has(x));
    if (group && keep.length) { out.push({ ...group, open: true }); out.push(...keep); any = true; }
  };
  for (const x of f) {
    if (x.t === 'group') { flush(); group = x; rows = []; groupHit = has(x); continue; }
    if (!group) { out.push(x); continue; }
    rows.push(x);
  }
  flush();
  if (!any) out.push({ t: 'info', label: '', value: `no property matches "${q}"` });
  return out;
}

function cardRow(schema, id, addr) {
  const nf = fieldAt(schema, addr); if (!nf) return null;
  const r = { ...nf, k: nf.commit ? `ed:${nf.commit}` : `ed:${addr}`, path: nf.commit ?? addr, ...(nf.t === 'num' ? { compact: true } : {}) };
  if (nf.t === 'ref') r.arming = !!armingRef && armingRef.id === id && armingRef.key === addr;
  if (nf.t === 'list') r.rows = (nf.rows ?? []).map((x) => ({ ...x, actions: (x.actions ?? []).map((a) => ({ ...a, k: `ed:${addr.slice(0, addr.indexOf('.'))}.${a.k}` })) }));
  return r;
}
function pushCards(f, schema, id, opts = {}) {
  const { locked = false, afterTransform = [], away = null, others = null } = opts;   // others: the schemas of the other things selected (multiFields); a card shows where each has its like
  const touched = id !== WORLD_ID && !others ? authorityInspect(id)?.touched ?? {} : {};
  for (const sec of schema.sections.list) {
    if (sec.type === 'Parent' && !opts.withParent) continue;
    if (others && [schema, ...others].some((sc) => !sc.sections?.list.some((x) => x.type === sec.type && wireOf(x) === wireOf(sec) && x.present !== false))) continue;
    const before = f.length;
    const key = `c:${sec.key ?? sec.type}`;
    const prov = sec.present !== false ? touchLine(touched[wireOf(sec)]) : null;
    const acts = sec.removable && sec.key && !others ? [{ k: `ed:remove.${sec.key}`, icon: 'x', title: `remove ${sec.title}`, danger: true }] : [];
    const dot = sec.trusted ? 'trusted' : sec.draft ? 'draft' : (sec.key && String(sec.key).includes('/') ? 'foreign' : null);
    const isCard = sec.type !== 'Transform';
    f.push({ t: 'group', k: key, ...(isCard ? { card: true } : {}), actions: acts, ...(dot ? { dot } : {}), label: `${sec.title}${locked && sec.type === 'Transform' ? ' 🔒' : ''}${sec.present === false ? ` · ${absentWord(sec.type)}` : ''}`, ...(away && sec.type === 'Transform' ? away : {}), hint: `${prov ? `${prov}\n` : ''}${sec.summary} — ${sec.category} · engine record ${(sec.hash ?? 'draft').slice(0, 12)}${sec.status ? ` · ${sec.status}${sec.status === 'trial' ? ' (its shape may change during the alpha)' : ''}` : ''}${sec.part ? ` · part: ${sec.part}` : ''}`, open: isOpen(id, key), ...(prov ? { prov } : {}) });
    if (!others) for (const [label, value] of sec.info ?? []) f.push({ t: 'info', label, value });
    const quat = [];
    for (const addr of sec.fields) {
      let r = cardRow(schema, id, addr); if (r && others) r = sharedRow(r, others.map((sc) => fieldAt(sc, addr))); if (!r || r.alias) continue;
      if (r.row === 'quat' || addr === 'rot.order') quat.push(r); else f.push(r);
    }
    if (quat.length && sec.quatOpen && (isOpen(id, key) || ifilter.trim())) {
      const qk = `${key}:quat`;
      f.push({ t: 'group', k: qk, label: 'Advanced', hint: 'rotation order and the quaternion (the rotation as it is stored: four numbers that never gimbal-lock) — rarely needed until rigs', open: isOpen(id, qk) });
      f.push(...quat);
    }
    if (others && f.length === before + 1) f.pop();   // nothing in it they can share
    if (sec.removable && sec.key && !others) f.push({ t: 'btn', k: `ed:remove.${sec.key}`, label: `remove ${sec.title}`, danger: true, vrOnly: true });
    if (sec.type === 'Transform' && afterTransform.length) f.push(...afterTransform);
  }
}

function worldFields() {
  const schema = schemaFor(WORLD_ID);
  const f = [
    { t: 'info', label: 'name', value: worldName(), hint: 'the world itself: its sky, weather, ground and grass are its components' },
    { t: 'info', label: 'id', value: WORLD_ID, dim: true, hint: 'the world entity\'s permanent id: agents and scripts name it @world' },
  ];
  if (mayShape() === false) f.push({ t: 'info', label: '', value: mayGround() === false ? 'shaping the world needs editWorld (an owner\'s; an owner can grant it to a role), and the ground needs build — read-only for you' : 'the sky, weather and grass need editWorld (an owner\'s; an owner can grant it to a role) — read-only for you; the ground is yours to shape' });
  pushCards(f, schema, WORLD_ID);
  if (!state.st.terrain) {
    const at = f.findIndex((x) => x.t === 'info' && /no terrain authored/.test(String(x.value ?? '')));
    const shapes = Object.keys(groundPal?.shapes ?? {}).filter((k) => k !== 'doc');
    if (at >= 0 && shapes.length) f.splice(at + 1, 0, { t: 'tiles', k: 'wshape', value: null, options: shapes.map((n) => ({ v: n, label: n, hint: `${groundPal.shapes[n]} m of relief` })), ...(mayGround() === false ? { disabled: true } : {}) });
    if (at >= 0) f[at] = { ...f[at], value: 'no terrain authored: the default flat ground. Pick a shape:' };
  }
  const shown = filterFields(f, ifilter);
  painted = shown;
  return shown;
}

const inspectCache = new Map();
const pacedRead = latestRead(250);
function authorityInspect(id) {
  const key = JSON.stringify(Edits.compsOf(id));
  const c = inspectCache.get(id);
  if (c?.key === key) return c.reply;
  inspectCache.set(id, { key, reply: c?.reply ?? null });
  pacedRead(`inspect:${id}`, () => sendRequest('inspect', { id }).then((r) => { if (inspectCache.get(id)?.key === key && r?.ok) { inspectCache.set(id, { key, reply: r }); repaintAll(); } }).catch(() => inspectCache.delete(id)));
  return c?.reply ?? null;
}
function placedBy(id) {
  const r = authorityInspect(id);
  return r ? (r.derived?.madeBy ? Edits.nameOf(r.derived.madeBy) : 'unknown') : '…';
}
const wireOf = (sec) => sec.key ?? sec.type.toLowerCase();
const ago = (ts) => agoWords(ts, serverNow());
const touchLine = (t) => touchWords(t, serverNow());
function lastChange(id) {
  const t = Object.entries(authorityInspect(id)?.touched ?? {}).filter(([, v]) => v.by).sort((a, b) => b[1].seq - a[1].seq)[0];
  if (!t) return null;
  const [comp, v] = t; const sec = schemaFor(id)?.sections?.list?.find((x) => wireOf(x) === comp);
  return v.created ? `made by ${Edits.nameOf(v.by)} · ${ago(v.ts)}` : `${Edits.nameOf(v.by)} · ${sec?.title ?? comp} · ${ago(v.ts)}`;
}

const thingName = (id) => { const l = componentMapOf(id)?.label; return typeof l === 'string' && l ? l : (drawnModelOf(id) ? String(objectNameOf(id)) : (kindHint(state.st.entities?.[id]) || 'thing')); };
const enabledBox = (id) => { const on = state.st.entities[id]?.disabled !== true;
  const words = on ? 'Enabled. Untick to switch it off for everyone: it stays in the Hierarchy, but nobody downloads, sees or touches it, and it has no physics (what hangs under it goes with it).'
    : 'Switched off for everyone: nobody downloads, sees or touches it. Tick to switch it back on.';
  return { t: 'check', k: 'henabled', label: '', vrLabel: 'enabled', value: on, settle: enabledSettle, bar: true, cls: 'sp-enabled', path: 'flags.disabled',
    hint: withKeys(words, 'toggleEnabled') }; };
let lastAway = null;
const idHandle = (id) => handleOf(id, Object.keys(state.st.entities ?? {}).filter((k) => k !== WORLD_ID));
const idHandleRow = (id) => ({ t: 'btn', k: 'copyid', label: `#${idHandle(id)}`, bar: true, deskOnly: true, cls: 'sp-iconbtn sp-handle',
  hint: `#${idHandle(id)} is a short form of its id (${id}), the one agents and the log use; the short form can grow as things are added. The id is permanent, minted by the world, and can't be renamed: the name is its label. Click to copy the full id.` });
function loadStatusFields(id) {
  const status = materializationStatus(id);
  if (!status) return [];
  const f = [{
    t: 'info', k: 'load-status', label: 'loading', role: 'status', cls: 'sp-wrap',
    value: status.error ? `${status.label} — ${status.error}` : status.label,
    hint: status.error ?? status.label,
  }];
  if (status.retryAvailable) f.push({ t: 'btn', k: 'retry', label: 'Retry loading', hint: 'queue another download attempt for this object (only in your view)' });
  return f;
}
function inspectorFields() {
  const id = sceneSelected();
  // Pick field set per thing via levelFor (via server look's `level` or clientLevelFor), so future own-avatar
  // inspection is a single change in levelFor rather than a global role flag here.
  if (worldSel()) return !explicitSee() && Edits.hasBuildRights() ? worldFields() : readOnlyInspectorFields(null);
  if (!id) return !explicitSee() && Edits.hasBuildRights()
    ? [{ t: 'info', label: 'selection', value: 'nothing selected — click a thing, a row in the hierarchy, or World for the sky and ground' }]
    : readOnlyInspectorFields(null);
  if (explicitSee() && Edits.hasBuildRights()) return readOnlyInspectorFields(id);
  if (!hasLevel(thingLevel(id), 'inspect')) return readOnlyInspectorFields(id);
  const ids = selection();
  if (ids.length > 1) return multiFields(ids);
  if (!entities.has(id) && !offIn(state.st.entities, id)) return [{ t: 'info', label: 'selection', value: 'nothing selected — click a thing, a row in the hierarchy, or World for the sky and ground' }];
  const obj = entities.get(id); const bag = componentMapOf(id) ?? {};
  const schema = schemaFor(id);
  const handleRow = idHandleRow(id);
  if (!obj && offIn(state.st.entities, id)) {
    const self = state.st.entities[id]?.disabled === true; let up = id; if (!self) for (let k = state.st.entities[id]?.parent?.to; k; k = state.st.entities[k]?.parent?.to) if (state.st.entities[k]?.disabled === true) { up = k; break; }
    return [enabledBox(id), { t: 'info', label: '', vrLabel: 'name', value: thingName(id), bar: true, cls: 'sp-title' }, handleRow,
      { t: 'info', label: 'state', value: self ? 'switched off: nobody downloads, sees or touches it' : `switched off with ${thingName(up)}, which it hangs under` },
      ...(self ? [] : [{ t: 'btn', k: `selup:${up}`, label: `select ${thingName(up)}` }])]; }
  const loadFields = loadStatusFields(id);
  if (!obj) {
    if (!loadFields.length) return [{ t: 'info', label: 'state', value: 'loading…', hint: 'its model is still downloading' }];
    return [enabledBox(id), { t: 'info', label: '', vrLabel: 'name', value: thingName(id), bar: true, cls: 'sp-title' }, handleRow, ...loadFields];
  }
  const locked = !!bag.lock;
  const wp = obj.getWorldPosition(_wp); const awayM = Math.round(wp.distanceTo(myState.pos)); lastAway = { id, m: awayM };
  const away = { sub: `${awayM} m away`, subHint: `${awayM} m from you; in the world at (${wp.x.toFixed(1)}, ${wp.y.toFixed(1)}, ${wp.z.toFixed(1)})` };

  const f = [
    ...loadFields,
    { t: 'info', label: 'placed by', value: placedBy(id), hint: 'who first made it' },
  ];

  if (schema.sections) {
    let nameRow = null;
    for (const a of schema.sections.header ?? []) { const r = cardRow(schema, id, a); if (r && !a.startsWith('parent.') && a !== 'flags.hidden' && a !== 'flags.disabled') { if (a === 'flags.label') nameRow = r; else f.push(r); } }
    { const mine = isMineHidden(id), lk = componentMapOf(id)?.lock;
      const line = [
        enabledBox(id),
        ...(nameRow ? [{ ...nameRow, label: '', bar: true, cls: 'sp-title', placeholder: 'name it', vrLabel: 'name' }, handleRow] : []),
        { t: 'btn', k: 'myhide', icon: mine ? 'eyeOff' : 'eye', label: '', on: mine, bar: true, deskOnly: true, cls: 'sp-iconbtn sp-mine',
          hint: mine ? 'Only you: hidden in YOUR view (not drawn, not clickable, still solid). Everyone else still sees it. Click to show it again.' : 'Only you: hide it in YOUR view. Nobody else is affected (the eye in the Hierarchy is the same switch).' },
        { t: 'btn', k: 'hlock', icon: lk ? 'lock' : 'lockOpen', label: '', on: !!lk, bar: true, deskOnly: true, cls: 'sp-iconbtn',
          hint: lk ? 'Locked: no drags, edits or scripts change it until it is unlocked (a builder who may lift the lock edits through it). Click to unlock.' : 'Lock it: nobody\'s drags, edits or scripts change it until it is unlocked (sitting on it and using it stay open; a builder who may lift the lock edits through it).' },
      ];
      f.unshift(...line); }
    if (pendingAsk?.id === id) {
      const q = pendingAsk.ask;
      f.push({ t: 'group', k: 'c:ask', label: q.kind === 'confirm' ? `Remove ${q.type}?` : `${q.component} needs a choice`, open: true });
      f.push({ t: 'info', label: '', value: q.prompt });
      if (q.kind === 'confirm') f.push({ t: 'btn', k: 'ask:both', label: `remove ${[...q.dependants.map((d) => d.type), q.type].join(' and ')}`, danger: true });
      else for (const o of q.options) f.push({ t: 'btn', k: `ask:${o.v}`, label: o.label });
      f.push({ t: 'btn', k: 'ask:cancel', label: 'cancel' });
    }
    const adds = [];
    if (schema.sections.add.length) {
      const keyOf = (a) => ({ Picture: 'ed:comp.add:picture', Decal: 'ed:comp.add:decal', Sound: 'ed:comp.add:sound', Sockets: 'ed:sockets.add' }[a.name] ?? `ed:add.${a.name}`);
      adds.push({ t: 'pop', k: 'c:+pop', label: 'Add Component…', icon: 'plus', cls: 'sp-add', deskOnly: true, unfold: true, bar: true, recentKey: 'components', hint: 'add a light, motion, sound, collider…',
        items: schema.sections.add.map((a) => ({ k: keyOf(a), label: `${a.label ?? a.name}${a.asks ? '…' : ''}`, category: a.category, disabled: !!a.blocked, keywords: ADD_WORDS[a.name] ?? [], ...(a.chip ? { chip: a.chip } : {}),
          hint: a.blocked ?? (a.hint ? `${a.summary} — ${a.hint}` : a.brings ? `${a.summary} — also adds ${a.brings}, in the same undo step` : a.asks ? `${a.summary} — needs a ${a.asks}: asks first` : a.summary) })) });
      adds.push({ t: 'group', k: 'c:+', label: 'Add Component', open: isOpen(id, 'c:+'), vrOnly: true });
      for (const cat of [...new Set(schema.sections.add.map((a) => a.category))]) {
        adds.push({ t: 'info', label: '', value: cat });
        for (const a of schema.sections.add.filter((x) => x.category === cat)) {
          const viaGesture = { Picture: 'ed:comp.add:picture', Decal: 'ed:comp.add:decal', Sound: 'ed:comp.add:sound', Sockets: 'ed:sockets.add' }[a.name];
          adds.push({ t: 'btn', k: viaGesture ?? `ed:add.${a.name}`, label: `+ ${a.label ?? a.name}${a.brings ? ' (+ its need)' : a.asks ? '…' : a.chip === 'amber' ? ' (draft)' : a.chip === 'blue' ? ' (trusted here)' : ''}`, disabled: !!a.blocked,
            hint: a.blocked ?? (a.hint ? `${a.summary} — ${a.hint}` : a.brings ? `${a.summary} — also adds ${a.brings}, in the same undo step` : a.asks ? `${a.summary} — needs a ${a.asks}: asks first` : a.summary) });
        }
      }
    }
    if (id !== WORLD_ID) { const at = adds.findIndex((r) => r.vrOnly && r.t === 'group'); adds.splice(at < 0 ? adds.length : at, 0, { t: 'btn', k: 'newscript', label: 'Add Script…', icon: 'scrollText', cls: 'sp-add', deskOnly: true, unfold: true, bar: true, disabled: !mayScript(),
      hint: mayScript() ? 'write a script that runs when someone uses this, or on a timer' : 'making scripts needs the scripts switch (the owner gives it)' }); }
    pushCards(f, schema, id, { locked, afterTransform: adds, away });
    const lc = lastChange(id);   // unfold: on a thing whose only card is Transform, the folded Add Component group comes right before it
    if (lc) f.push({ t: 'btn', k: 'history', unfold: true, cls: 'sp-history', label: `Last change: ${lc} — History ›`, hint: 'the most recent change to this thing, from the world log. History lists them all, newest first; each card\'s tooltip says who last set it' });
  } else {
  f.push({ t: 'group', k: 'channels', label: `Channels${locked ? ' 🔒' : ''}${obj.userData.mountedTo ? ' (mounted)' : ''}`, open: isOpen(id, 'channels') });
  for (const c of channels(schema)) {
    f.push({ ...c, k: `ch:${c.key}`, path: c.key, label: c.group === 'pos' ? c.label : `${c.group} · ${c.label ?? c.k}`, compact: true });
  }

  const groupOf = (name) => schema.groups.find((g) => g.group === name);
  const addGroup = (g, key, title) => {
    if (!g) return;
    const name = String(title ?? g.label ?? g.group);
    f.push({ t: 'group', k: `g:${key}`, label: name.charAt(0).toUpperCase() + name.slice(1), open: isOpen(id, `g:${key}`) });
    for (const nf of g.fields) {
      const row = { ...nf, k: nf.commit ? `ed:${nf.commit}` : nf.k != null ? `ed:${g.group}.${nf.k}` : undefined, path: nf.commit ?? (nf.k != null ? `${g.group}.${nf.k}` : undefined), ...(nf.t === 'num' ? { compact: true } : {}) };
      if (nf.t === 'ref') row.arming = !!armingRef && armingRef.id === id && armingRef.key === `${g.group}.${nf.k}`;
      if (nf.t === 'list') row.rows = (nf.rows ?? []).map((r) => ({ ...r, actions: (r.actions ?? []).map((a) => ({ ...a, k: `ed:${g.group}.${a.k}` })) }));
      if (nf.t === 'json' && g.group === 'comp') { f.push(row); f.push({ t: 'btn', k: `uncomp:${nf.k}`, label: `remove ${nf.k}`, danger: true }); continue; }
      f.push(row);
    }
  };
  addGroup(groupOf('flags'), 'flags', 'Flags');
  for (const g of schema.groups) if (!['pos', 'flags', 'comp'].includes(g.group)) addGroup(g, g.group);
  addGroup(groupOf('comp'), 'components');
  }

  const mine = behaviors.filter((b) => b.attach === id);
  const scriptsUp = !!schema.sections && id !== WORLD_ID;
  if (mine.length || (id !== WORLD_ID && !scriptsUp)) f.push({ t: 'group', k: 'behaviors', card: true, label: mine.length ? `Scripts (${mine.length})` : 'Scripts', open: isOpen(id, 'behaviors') });
  if (mine.length) f.push({ t: 'list', k: 'scripts', rows: mine.map((b) => ({ id: b.id, label: `${running(b) ? '▶' : '⏸'} ${b.id}`, sub: `${b.timers ? `${b.timers}⏲ ` : ''}${b.status ?? ''}`, actions: [{ k: 'unbind', label: 'remove', danger: true }] })) });
  if (id !== WORLD_ID && !scriptsUp) f.push({ t: 'btn', k: 'newscript', label: 'new script…', icon: 'scrollText', deskOnly: true, disabled: !mayScript(),
    hint: mayScript() ? 'write a script that runs when someone uses this, or on a timer' : 'making scripts needs the scripts switch (the owner gives it)' });
  f.push({ t: 'btn', k: 'remove', label: 'remove', danger: true, vrOnly: true });
  const shown = filterFields(f, ifilter);
  painted = shown;
  return shown;
}

let enabledSettle = 0;
function setEnabled(ids, on) {
  const go = ids.filter((id) => (state.st.entities[id]?.disabled !== true) !== on);
  if (!go.length) { enabledSettle++; repaintAll(); return; }
  const who = go.length > 1 ? `${go.length} things` : thingName(go[0]);
  const r = commitEdit(go, 'flags.disabled', !on);
  if (r?.errors?.length) { flashHint(r.errors.join(' · '), 5000, 'attn'); enabledSettle++; repaintAll(); return; }
  Promise.resolve(r?.reply).then((x) => {
    if (x?.ok) flashHint(on ? `${who} switched back on` : `${who} switched off for everyone (Ctrl+Z switches ${go.length > 1 ? 'them' : 'it'} back on)`, 2600);
  }).finally(() => { enabledSettle++; repaintAll(); });
}
/** The padlock of several: lock what isn't, or unlock all. One that would be refused (locked already, or above your rank) refuses the whole request, so it is left out. */
async function toggleLocks(ids) {
  const on = !ids.every((id) => componentMapOf(id)?.lock); if (!on) await lockStrengthsKnown(ids);
  const go = ids.filter((id) => (on ? !componentMapOf(id)?.lock : componentMapOf(id)?.lock && mayLiftLevel(id))), stay = on ? [] : ids.filter((id) => componentMapOf(id)?.lock && !go.includes(id));
  if (go.length) commitEdit(go, 'flags.lock', on);
  if (stay.length) flashHint(`${stay.length} of ${ids.length} stay locked (${lockWord(Math.max(...stay.map(lockStrengthOf)), componentMapOf(WORLD_ID) ?? {})})`, 4000);
}
function inspectorDispatch(action, payload, field, opts = {}) {
  const id = worldSel() ? WORLD_ID : sceneSelected(); const obj = entities.get(id);
  const lvl = id && id !== WORLD_ID ? thingLevel(id) : (Edits.hasBuildRights() ? 'edit' : 'none');
  if (action === 'copyid' && id && id !== WORLD_ID) {
    if (hasLevel(lvl, 'see') && (hasLevel(lvl, 'inspect') || seeState.ids.has(id))) {
      try { void navigator.clipboard?.writeText(String(id))?.catch(() => { }); flashHint(`copied its id: ${id}`); } catch { }
    }
    return;
  }
  if (explicitSee() && Edits.hasBuildRights()) return;
  const canInspectHere = id === WORLD_ID ? Edits.hasBuildRights() : hasLevel(lvl, 'inspect');
  if (!canInspectHere) return;
  if (action === 'fold') { toggleFold(id, payload); repaintAll(); return; }
  if (action === 'history') { bus.emit('edit-righttab', 'history'); return; }
  if (action === 'goto') {
    const g = `c:${payload}`; if (!isOpen(id, g)) toggleFold(id, g);
    repaintAll();
    const title = schemaFor(id)?.sections?.list?.find((x) => wireOf(x) === payload)?.title ?? String(payload);
    requestAnimationFrame(() => {
      const h = cardHeader(title);
      if (h) { h.scrollIntoView({ block: 'center' }); h.classList.add('sp-flash'); setTimeout(() => h.classList.remove('sp-flash'), 900); } });
    return;
  }
  if (action === 'ifilter') { ifilter = String(payload ?? ''); repaintAll(); return; }
  if (action.startsWith('selup:')) { sceneSelect(action.slice(6)); return; }
  const many = id && id !== WORLD_ID && selection().length > 1 ? selection() : null;
  if (action === 'myhide' && many) { const on = !many.every(isMineHidden); for (const x of many) if (isMineHidden(x) !== on) toggleMineHidden(x); repaintAll(); return; }
  if (action === 'myhide' && id && id !== WORLD_ID) { myHide(id); return; }
  if (action === 'retry' && id && id !== WORLD_ID) { retryMaterialization(id); repaintAll(); return; }
  const canEditHere = id === WORLD_ID ? Edits.hasBuildRights() : hasLevel(lvl, 'edit');
  if (!canEditHere) { if (!opts.live) Edits.warnNoBuildRights(); return; }
  if (action === '__run' && id && payload && typeof payload === 'object') {
    const edits = Object.fromEntries(Object.entries(payload).map(([k, v]) => [String(k).replace(/^(ch|ed):/, ''), v]));
    const r = commitMany(many ?? id, edits, 'channels');
    if (r.errors?.length) flashHint(r.errors.join(' · '), 5000, 'attn'); repaintAll(); return; }
  if (action === 'hlock' && many) { toggleLocks(many); return; }
  if (action === 'hlock' && id && id !== WORLD_ID) { commitEdit(id, 'flags.lock', !componentMapOf(id)?.lock); return; }
  if (action === 'henabled' && id && id !== WORLD_ID) { setEnabled(many ?? [id], payload !== false); return; }
  if (action === 'ed:grabbable.gripedit') { openGripEditor(id); return; }
  if (action === 'ed:home.sethere') { void Edits.setHomeHere([id]); return; }
  if (id === WORLD_ID && WORLD_PICKS[action]) { pickWorld(action, payload); repaintAll(); return; }
  if (id === WORLD_ID) {
    if (!action.startsWith('ed:') && !action.startsWith('ch:')) return;
    const isDelta = typeof payload === 'object' && payload && 'delta' in payload;
    const v = isDelta ? resolveDelta(painted, action, payload) : payload;
    if (isDelta && v == null) return;
    const r = commitEdit(WORLD_ID, action.slice(3), v, opts);
    if (r.errors?.length) flashHint(r.errors.join(' · '), 5000);
    if (!opts.live) repaintAll();
    return;
  }
  if (action.startsWith('ask:')) {
    const q = pendingAsk?.id === id ? pendingAsk.ask : null; pendingAsk = null;
    const v = action.slice(4);
    if (q && v !== 'cancel') { const r = commitEdit(id, q.key, v); if (r.errors?.length) flashHint(r.errors.join(' · '), 5000); }
    repaintAll(); return;
  }
  if (!obj && !many) return;

  if ((action.startsWith('ed:') || action.startsWith('ch:')) && payload === undefined) {
    const key = action.slice(3);
    const f = fieldByKey(painted, action);
    if (f?.t === 'ref') {
      if (armingRef && armingRef.id === id && armingRef.key === key) { armingRef = null; flashHint('pick cancelled', 2500); }
      else { armingRef = { id, key }; flashHint(key === 'parent.to' ? html`now click <b>${called(id)}</b>'s new parent — a row here, or the thing itself in the world` : html`now click <b>${key.split('.').pop()}</b>'s target — a row here, or the thing itself in the world`, 5000); }
      repaintAll();
      return;
    }
  }
  const live = !!opts.live;
  if (many) {
    if (live) { if (/^(ch|ed):/.test(action)) commitEdit(many, action.slice(3), payload, opts); return; }
    if (action === 'remove') { removeMany(many); return; }
    if (action.startsWith('ch:') || action.startsWith('ed:')) {
      if (payload === DIFFERS) return;
      const key = action.slice(3);
      const isDelta = typeof payload === 'object' && payload && 'delta' in payload;
      const vs = resolveDeltaEach(many, action, payload, (each) => fieldAt(schemaFor(each), key), painted);
      const { errors } = commitEach(new Map([...vs].filter(([, v]) => !isDelta || v != null)), key);
      if (errors.length) flashHint(errors.join(' · '), 5000);
      repaintAll();
    }
    return;
  }

  if (action === 'ed:add.Text' && !live && frontOf(id)) { addOnFace(id, 'text', { text: 'Hello' }); repaintAll(); return; }
  if (action.startsWith('ch:') || action.startsWith('ed:')) {
    const key = action.slice(3);
    const isDelta = typeof payload === 'object' && payload && 'delta' in payload;
    const v = isDelta ? resolveDelta(painted, action, payload) : payload;
    if (isDelta && v == null) return;
    const r = commitEdit(id, key, v, opts);
    if (r.errors?.length) flashHint(r.errors.join(' · '), 5000);
    const ask = r.asks?.find((q) => q.kind === 'confirm' || q.options?.length);
    if (ask) pendingAsk = { id, ask };
    if (!live) repaintAll();
    return;
  }
  switch (action) {
    case 'remove': removeMany([id]); break;
    case 'unbind': Edits.sendOps(Edits.unbindOps(payload), { what: `remove ${payload}`, expect: false }); setTimeout(refreshBehaviors, 400); break;
    case 'scripts': watchScript(payload); break;
    case 'newscript': openNewScript(id).then(async (r) => { if (!r.ok) return; await refreshBehaviors(); watchScript(`${r.id}/${r.name}`);
      flashHint(html`script <b>${r.name}</b> is on ${called(r.id)}${r.action ? ` — use it (${r.action}) to run it` : ''}; its log is in the Console`, 5000); }); break;
    default: if (action.startsWith('uncomp:')) commitEdit(id, `comp.${action.slice(7)}`, null);
  }
  repaintAll();
}

let watching = null;
let watchLog = null;
let watchAsked = 0, watchShown = 0;
const setWatching = (id) => { if (id !== watching) watchLog = null; watching = id; };
async function refreshWatch() {
  if (!watching) { watchLog = null; return; }
  const id = watching, n = ++watchAsked;
  let d = null, miss = null;
  try { d = await requestDebug({ script: id, limit: 40 }); } catch (e) { miss = e.message; }
  if (n < watchShown || id !== watching) return;
  watchShown = n;
  watchLog = miss == null
    ? { id, status: d?.status ?? '?', lines: (d?.events ?? []).map((e) => `${new Date(e.ts).toTimeString().slice(0, 8)}  ${e.line}`) }
    : { id, status: `the log couldn't be read (${miss})`, lines: watchLog?.id === id ? watchLog.lines : [], unread: true };
}
function consoleFields() {
  const miss = behaviorsMiss && `the scripts couldn't be read (${behaviorsMiss})`;
  const f = miss && behaviors.length ? [{ t: 'info', label: '', value: `these are from the last answer — ${miss}` }] : [];
  f.push({ t: 'list', k: 'cwatch', empty: miss || 'no scripts in this world — a script is a script:<name> component on a thing (docs/guide/SCRIPTS.md)',
    rows: behaviors.map((b) => ({ id: b.id, label: b.id,
      sub: [running(b) ? 'running' : (b.status ?? 'paused'), b.attach ? `on ${b.attach}` : 'world', b.timers ? `${b.timers} timer${b.timers === 1 ? '' : 's'}` : null].filter(Boolean).join(' · '),
      active: b.id === watching,
      actions: [...(b.attach ? [{ k: 'cgoto', label: 'select' }] : []), { k: 'unbind', label: 'remove', danger: true }] })) });
  if (watching) {
    const log = watchLog;
    f.push({ t: 'group', k: 'clog', label: log?.unread ? `${log.status} — ${watching}` : `${watching} — ${log?.status ?? '…'}`, open: true });
    f.push({ t: 'log', k: 'clines', lines: log?.lines ?? [], empty: !log ? '(waiting for the log)' : log.unread ? "(the log wasn't read)" : '(console empty — console.log() writes here)' });
  }
  f.push({ t: 'info', label: '', value: 'click a script to watch its log · /debug = flight recorder' });
  return f;
}
async function watchScript(id) {
  setWatching(id); await refreshWatch();
  const c = frames.get('console'); if (c && !c.frame.visible) c.frame.show();
  repaintAll();
}
function consoleDispatch(action, payload) {
  switch (action) {
    case 'cwatch': setWatching(payload === watching ? null : payload); refreshWatch().then(repaintAll); break;
    case 'cgoto': { const b = behaviors.find((x) => x.id === payload); if (b?.attach && entities.has(b.attach)) sceneSelect(b.attach); break; }
    case 'unbind': Edits.sendOps(Edits.unbindOps(payload), { what: `remove ${payload}`, expect: false }); if (watching === payload) setWatching(null); setTimeout(refreshBehaviors, 400); break;
    case 'fold': break;
  }
  repaintAll();
}

function removeMany(ids) {
  const go = ids.filter((id) => state.st.entities?.[id]);
  if (!go.length) return false;
  Edits.del(go); if (selection().length > 1) Sel.set([selection()[0]]); return true;
}

const buildFolds = {};
let libQ = '';
let libHits = null;
let libSeq = 0;
async function searchLibrary(q) {
  libQ = q; const n = ++libSeq;
  if (!q) { libHits = null; repaintAll(); return; }
  try {
    const hits = await (await fetch(`/library-models?q=${encodeURIComponent(q)}`)).json();
    if (n === libSeq) { libHits = Array.isArray(hits) ? hits : []; repaintAll(); }
  } catch { }
}
const libModels = () => libHits ?? starterModels().map((m) => ({ ...m, preview: m.path.replace(/\.glb$/, '_preview.jpg') }));
const libTiles = (pics) => ({ t: 'tiles', k: 'place', value: null, empty: libQ ? `nothing matches "${libQ}"` : 'the library is empty',
  options: libModels().map((m) => ({ v: m.path, label: m.name, ...(pics && m.preview ? { img: `/library/${m.preview}` } : {}),
    hint: `${pics ? 'a blueprint of one Model — click, then click the world to place it' : 'a blueprint of one Model — places it 1.5 m ahead of you'}${m.credits ? `\n${creditLine(m.credits)}` : ''}` })) });

const TRANSFORM_TILES = [
  { v: 'select', label: 'select', icon: 'mousePointer2', hint: 'Q — click picks, a drag never moves' },
  { v: 'move', label: 'move', icon: 'move', hint: 'G — drag moves; Shift+drag raises' },
  { v: 'rotate', label: 'rotate', icon: 'rotateCw', hint: 'E — drag turns it, any axis on the gizmo' },
  { v: 'scale', label: 'scale', icon: 'scale3d', hint: 'R — drag sizes, uniform' },
];

const blueprintFields = (pics) => [
  { t: 'group', k: 'blueprints', label: 'Blueprints', open: !buildFolds.blueprints },
  { t: 'info', label: '', value: 'a model from the library is a blueprint of one Model' },
  ...(pics ? [{ t: 'btn', k: 'light', label: 'add light', icon: 'lightbulb', hint: 'a blueprint of one Light — carry it, then click the world to place it' },
    { t: 'text', k: 'libq', label: '', value: libQ, placeholder: 'search the library ⏎', hint: 'an empty box shows the starters' }] : []),
  libTiles(pics),
  ...savedFields(pics),
];
function savedFields(pics) { return savedFieldsHere(); }
function savedFieldsHere() {
  const lib = Edits.blueprints(); const sel = selection();
  return [
    { t: 'info', label: 'saved here', value: lib.length ? `${lib.length} blueprint${lib.length === 1 ? '' : 's'} in this world` : 'none yet — select something and save it' },
    { t: 'btn', k: 'bpsave', label: 'save as blueprint', icon: 'boxes', disabled: !sel.length,
      hint: sel.length ? `save ${sel.length === 1 ? sel[0] : `these ${sel.length} things`} (and what's attached) as one of this world's blueprints — the authority's publish, the same request an agent sends` : 'select something first' },
    ...(lib.length ? [{ t: 'tiles', k: 'bp', value: null, options: lib.map((b) => ({ v: b.hash, label: String(b.name ?? b.hash.slice(7, 15)), icon: 'boxes',
      hint: `${b.parts ?? '?'} part${b.parts === 1 ? '' : 's'} · ${b.hash.slice(0, 15)} — places a copy 1.5 m ahead of you` })) }] : []),
  ];
}
const aheadPose = () => { const yaw = myState.yaw ?? 0;
  return { pos: [myState.pos.x + Math.sin(yaw) * 1.5, myState.pos.y, myState.pos.z + Math.cos(yaw) * 1.5].map((v) => +v.toFixed(2)), q: [0, Math.sin(yaw / 2), 0, Math.cos(yaw / 2)].map((v) => +v.toFixed(4)) }; };
function placeAhead(hash) { return Edits.copyBlueprint(hash, aheadPose()); }

function worldBuildFields() {
  const owner = mayShape() !== false, builder = mayGround() !== false;
  const ro = owner ? {} : { disabled: true }, rg = builder ? {} : { disabled: true };
  const now = serverNow();
  const ch = worldChoice(state.st, { pal: groundPal, presets: skyPresets, now });
  const names = (o) => Object.keys(o ?? {}).filter((k) => k !== 'doc');
  const f = [
    { t: 'group', k: 'world', label: 'World', open: !buildFolds.world },
    worldRowFields(),
    ...(owner ? [] : [{ t: 'info', label: '', value: builder ? 'the sky, grass and weather need editWorld (an owner\'s; an owner can grant it to a role) — read-only for you; the ground is yours to shape' : 'shaping the world needs editWorld (an owner\'s; an owner can grant it to a role), and the ground needs build — these are read-only for you' }]),
    ...(owner || builder ? envRows().filter((r) => r.actions.length).map((r) => ({ t: 'btn', k: `envdel-${r.id.slice(4)}`, label: `✕ remove ${r.label.toLowerCase()}`, icon: r.icon, hint: `remove: ${ENV.find((e) => e.key === r.id.slice(4))?.gone} (Ctrl+Z brings it back)` })) : []),
    { t: 'info', label: 'sky', value: ch.sky ? `${ch.sky} — a pick replaces the sky; the weather stays` : 'custom — a pick replaces the sky; the weather stays' },
    { t: 'tiles', k: 'wsky', value: ch.sky, empty: 'this world has no sky presets configured', options: names(skyPresets).map((n) => ({ v: n, label: n, hint: `the sky at ${skyPresets[n].hours ?? '?'}h${skyPresets[n].clouds ? `, ${skyPresets[n].clouds}` : ''}` })), ...ro },
    { t: 'info', label: 'ground', value: 'shape and colour — each pick changes only its own dial' },
    { t: 'tiles', k: 'wshape', value: ch.shape, empty: 'this world has no ground presets configured', options: names(groundPal?.shapes).map((n) => ({ v: n, label: n, hint: `${groundPal.shapes[n]} m of relief` })), ...rg },
    { t: 'tiles', k: 'wtint', value: ch.tint, options: names(groundPal?.tints).map((n) => ({ v: n, label: n, hint: `${groundPal.tints[n].layer} ground; blade grass planted after this matches (${owner ? 'replant to recolour what grows' : 'replanting, which needs editWorld, recolours what grows'})` })), ...rg },
    { t: 'info', label: 'grass', value: ch.plant ? `${ch.plant} growing` : state.st.grass ? 'something the palette does not name is growing' : 'nothing growing' },
    { t: 'tiles', k: 'wplant', value: ch.plant, options: [...names(groundPal?.plantings).map((n) => ({ v: n, label: n, hint: 'plant it (replaces what grows now)' })), ...(groundPal ? [{ v: '@mow', label: 'mow', hint: 'clear the field' }] : [])], ...ro },
    ...(hasWeather() ? [{ t: 'info', label: 'weather', value: state.st.sky?.forecast ? 'a forecast governs — a pick holds until its next change' : 'a pick sets it' },
      { t: 'tiles', k: 'wwx', value: ch.weather, options: WEATHERS.map((w) => ({ v: w, label: w })), ...ro }] : []),
  ];
  return f;
}
const WORLD_PICKS = { wsky: 'sky', wshape: 'shape', wtint: 'tint', wplant: 'plant', wwx: 'weather' };
function pickWorld(action, v) {
  const kind = action === 'wplant' && v === '@mow' ? 'mow' : WORLD_PICKS[action];
  const r = worldPick(Edits.plannedView(), kind, v, { pal: groundPal, presets: skyPresets, now: serverNow(), mayShape: mayShape(), mayGround: mayGround() });
  if (r.errors.length) { flashHint(r.errors.join(' · '), 5000); return r; }
  Edits.sendOps(r.ops, { what: kind === 'mow' ? 'mowing' : `the ${kind === 'shape' || kind === 'tint' ? 'ground' : kind === 'plant' ? 'grass' : kind}`, expect: false });
  flashHint(kind === 'mow' ? 'field cleared' : html`${kind === 'plant' ? 'grass' : kind}: <b>${v}</b>`, 2500);
  return r;
}

function buildFields() {
  const st = structureTool(); const sel = sceneSelected();
  return [
    ...blueprintFields(true),
    { t: 'group', k: 'tools', label: 'Tools', open: !buildFolds.tools },
    { t: 'tiles', k: 'ttool', value: st || socketArmed() ? null : transformTool(), options: TRANSFORM_TILES },
    { t: 'tiles', k: 'stool', value: st, options: structureTools().map((x) => ({ v: x.k, label: x.label, icon: x.icon, hint: x.hint })) },
    { t: 'tiles', k: 'xtool', value: socketArmed() ? 'seat' : null, disabled: !sel && !socketArmed(),
      options: [{ v: 'seat', label: 'station', icon: 'armchair', hint: sel ? `click where a body occupies ${sel} (a station socket)` : 'select a thing first, then click where a body occupies it' }] },
    { t: 'btn', k: 'snew', label: 'new building', icon: 'plus', hint: 'start a new building on the ground in view' },
    ...worldBuildFields(),
  ];
}
function buildDispatch(action, payload) {
  if (WORLD_PICKS[action]) { pickWorld(action, payload); repaintAll(); return; }
  if (String(action).startsWith('envdel-')) { removeEnv(action.slice(7)); return; }
  switch (action) {
    case 'fold': buildFolds[payload] = !buildFolds[payload]; break;
    case 'wsel': selectWorld(); return;
    case 'ttool': if (structureTool()) setStructureTool(null); cancelSocketArm(); setTransformTool(payload); break;
    case 'stool': cancelSocketArm(); setStructureTool(structureTool() === payload ? null : payload); break;
    case 'xtool': if (socketArmed()) cancelSocketArm(); else { if (structureTool()) setStructureTool(null); armSocketPlacement(sceneSelected()); } break;
    case 'snew': newBuilding(null); break;
    case 'light': holdGhost('@light', 'light'); break;
    case 'bp': placeAhead(payload); break;
    case 'bpsave': { const ids = selection(); if (!ids.length) break;
      const one = ids.length === 1 ? foldRecord(ids[0]) : null;
      const offer = ids.length === 1 ? String(objectNameOf(ids[0])) : `${ids.length} things`;
      // in a headset askCenter asks on the ask quad, typed on the VR keyboard (xr/xr-ask.js askXR)
      askCenter({ title: 'Save as blueprint', body: 'A name for it in Blueprints › saved here, where you place copies of it.', value: offer, ok: 'Save' })
        .then((name) => { if (!name) return;
          Edits.publish(ids, name).then((r) => { if (r.ok) flashHint(html`saved <b>${name}</b> as a blueprint — it's in Blueprints › saved here`, 4000); repaintAll(); }); });
      break; }
    case 'libq': searchLibrary(String(payload ?? '').trim()); return;
    case 'place': {
      const m = libModels().find((x) => x.path === payload);
      if (m) { libLabels.set(m.path, m.name); holdGhost(m.path, m.name); }
      break;
    }
  }
  repaintAll();
}
function buildVRFields() {
  return [
    ...blueprintFields(false),
    { t: 'group', k: 'tools', label: 'Tools', open: !buildFolds.tools },
    { t: 'info', label: '', value: 'building and transform tools: desktop only for now' },
    ...worldBuildFields(),
  ];
}
function buildVRDispatch(action, payload) {
  if (action === 'bpsave' || String(action).startsWith('envdel-')) { buildDispatch(action, payload); return; }
  if (WORLD_PICKS[action]) pickWorld(action, payload);
  else if (action === 'fold') buildFolds[payload] = !buildFolds[payload];
  else if (action === 'wsel') { selectWorld(); return; }
  else if (action === 'place' && payload) spawnAhead(payload);
  else if (action === 'bp' && payload) placeAhead(payload);
  repaintAll();
}

const hist = { key: null, entries: [], next: null, loading: false, id: null, mode: 'time', who: null, openKinds: {}, gen: 0, paged: false, failed: null };
const histRetry = backoff(2000, 30000);
let histTimer = null;
function histLoad(id, more = false) {
  if (id !== hist.id) return Promise.resolve();
  const before = more ? hist.next : undefined;
  const gen = more ? hist.gen : ++hist.gen;
  hist.loading = true;
  return sendRequest('history', id
    ? { id, limit: 20, ...(before != null ? { before } : {}) }
    : { limit: 30, verbs: ['request'], ...(before != null ? { before } : {}) }).then((r) => {
    if (hist.id !== id || (!more && gen !== hist.gen)) return;
    if (!r?.ok) { histFailed(id, r?.refused?.reason ?? 'no answer', more); return; }
    hist.failed = null; histRetry.reset(); clearTimeout(histTimer); histTimer = null;
    const rows = id ? r.entries : worldHistoryRows(r.entries, Edits.nameOf);
    ({ entries: hist.entries, next: hist.next, paged: hist.paged } = mergeHistory(hist, rows, r.next ?? null, more));
    hist.loading = false; repaintAll();
  }, (e) => { if (hist.id !== id || (!more && gen !== hist.gen)) return; histFailed(id, String(e?.message ?? e), more); })
    .catch((e) => { if (hist.id !== id) return; hist.loading = false; hist.failed = String(e?.message ?? e); repaintAll(); });
}
function histFailed(id, why, more = false) {
  hist.loading = false; hist.failed = why;
  if (more) { flashHint(`couldn't read older history: ${why}`, 3000); repaintAll(); return; }
  repaintAll();
  clearTimeout(histTimer);
  histTimer = setTimeout(() => { histTimer = null; if (hist.failed && hist.id === id) { hist.key = null; repaintAll(); } }, histRetry.next());
}
function historyFields() {
  const id = worldSel() ? null : sceneSelected() ?? null;
  const key = id ? `${id}|${JSON.stringify(Edits.compsOf(id))}` : `@|${entities.size}|${Math.floor(serverNow() / 3000)}`;
  if (key !== hist.key && (hist.id !== id || !histTimer)) { hist.key = key; if (hist.id !== id) { hist.entries = []; hist.next = null; hist.who = null; hist.openKinds = {}; hist.paged = false; hist.failed = null; histRetry.reset(); clearTimeout(histTimer); histTimer = null; } hist.id = id; pacedRead(`history:${id ?? '@'}`, () => histLoad(id)); }
  const f = [{ t: 'info', label: id ? 'history of' : 'history', value: id ? (componentMapOf(id)?.label ?? id) : 'the whole world, newest first — select a thing for its own', hint: 'from the world log: who did what, when' }];
  const view = historyView(hist.entries, Edits.nameOf, { mode: hist.mode, who: hist.who });
  const people = historyView(hist.entries, Edits.nameOf, { mode: 'top' }).people ?? [];
  f.push({ t: 'enum', k: 'mode', label: 'show', value: hist.mode, options: HISTORY_MODES.map(([v, label]) => ({ v, label })), hint: 'the same log, seen four ways: who made this what it is (the Credits) is "biggest contributors"' });
  if (hist.mode === 'person') f.push({ t: 'enum', k: 'who', label: 'person', value: hist.who ?? '', options: [{ v: '', label: '(pick someone)' }, ...people.map((p) => ({ v: p.by, label: `${p.who} (${p.deeds})` }))] });
  if (!hist.entries.length) f.push({ t: 'info', label: '', value: hist.loading ? 'reading the log…' : hist.failed ? `couldn't read the log: ${hist.failed}` : 'nothing yet' });
  const row = (e) => {
    const diff = e.diff && !e.changed?.includes('(created)') ? Object.entries(e.diff).map(([c, d]) => `${c}: ${d}`).join(' · ') : '';
    const what = `${e.verb}${e.target ? ` ${e.target}` : ''}${diff ? ` · ${diff}` : e.changed?.length ? ` · ${e.changed.join(', ')}` : ''}${e.undoes !== undefined ? ` (undoes #${e.undoes})` : ''}`;
    f.push({ t: 'info', k: `h:${e.seq}`, label: e.ts ? agoWords(e.ts, serverNow()) : `#${e.seq}`, value: e.text ?? `${e.who ?? Edits.nameOf(e.by)} · ${what}`, hint: `${diff ? diff + '\n' : ''}act #${e.act ?? e.seq} in the log${e.ts ? ` · ${new Date(e.ts).toLocaleString()}` : ''}` });
  };
  if (view.mode === 'top') for (const p of view.people) f.push({ t: 'btn', k: `who:${p.by}`, label: `${p.who} — ${p.did.join(' · ')}${p.deeds > 1 ? ` (${p.deeds})` : ''}`, hint: `${p.deeds} change${p.deeds === 1 ? '' : 's'} in what's loaded — click for their history` });
  else if (view.mode === 'kind') for (const g of view.groups) {
    const open = !!hist.openKinds[g.kind];
    f.push({ t: 'group', k: `hk:${g.kind}`, label: `${g.kind} (${g.rows.length})`, open });
    if (open) g.rows.forEach(row);
  }
  else view.rows.forEach(row);
  if (hist.next != null) f.push({ t: 'btn', k: 'older', label: 'Older…', unfold: true, hint: `read further back in the log (a deeper search, ${id ? 20 : 30} at a time); the other views count only what is loaded` });
  return f;
}
function historyDispatch(action, value) {
  if (action === 'older') histLoad(hist.id, true);
  else if (action === 'fold' && typeof value === 'string' && value.startsWith('hk:')) { const k = value.slice(3); hist.openKinds[k] = !hist.openKinds[k]; repaintAll(); }
  else if (action === 'mode') { hist.mode = HISTORY_MODES.some(([v]) => v === value) ? value : 'time'; repaintAll(); }
  else if (action === 'who') { hist.who = value || null; repaintAll(); }
  else if (typeof action === 'string' && action.startsWith('who:')) { hist.mode = 'person'; hist.who = action.slice(4); repaintAll(); }
}

let attrPainted = [];
function attributesFields() {
  const id = worldSel() ? null : sceneSelected();
  if (!id || !entities.has(id)) { attrPainted = [{ t: 'info', label: 'selection', value: 'nothing selected — Attributes lists everything about the selected thing, including what the Inspector leaves out' }]; return attrPainted; }
  const schema = schemaFor(id); const bag = componentMapOf(id) ?? {}; const f = [];
  f.push({ t: 'info', label: 'id', value: id, dim: true, hint: 'its permanent id: the log, scripts and agents point at this' });
  const hid = cardRow(schema, id, 'flags.hidden');
  if (hid) f.push({ ...hid, label: 'hidden for all', hint: 'Hidden from EVERYONE in this world (a world edit). The eye in the Inspector and the Hierarchy hides it in your view only.' });
  const lk = cardRow(schema, id, 'flags.lock'); if (lk) f.push({ ...lk, label: 'locked' });
  const ly = cardRow(schema, id, 'flags.layer'); if (ly) f.push(ly);
  const ct = cardRow(schema, id, 'flags.clickthrough'); if (ct) f.push(ct);
  const tsec = schema.sections?.list?.find((x) => x.type === 'Transform');
  const adv = (tsec?.fields ?? []).map((addr) => [addr, cardRow(schema, id, addr)]).filter(([addr, r]) => r && !r.alias && (r.row === 'quat' || addr === 'rot.order')).map(([, r]) => r);
  if (adv.length && !tsec.quatOpen) { f.push({ t: 'group', k: 'a:rot', label: 'Rotation, as stored', open: isOpen(id, 'a:rot'), hint: 'rotation order and the quaternion (four numbers that never gimbal-lock): rarely needed until rigs' }); f.push(...adv); }
  const parentSec = schema.sections?.list?.find((s) => s.type === 'Parent');
  if (parentSec) { f.push({ t: 'group', k: 'a:parent', label: 'Parent', open: isOpen(id, 'a:parent') }); for (const addr of parentSec.fields) { const r = cardRow(schema, id, addr); if (r) f.push(r); } }
  f.push({ t: 'group', k: 'a:json', label: 'Components as JSON', open: isOpen(id, 'a:json'), hint: 'every component on it, as it is stored. A saved edit replaces that component whole.' });
  for (const type of compKeys(bag).sort()) {
    if (bag[type] === undefined) continue;
    f.push({ t: 'json', k: `ed:comp.${type}`, path: `comp.${type}`, label: type, value: JSON.stringify(bag[type], null, 2), collapsed: true, hint: `the whole ${type} component as JSON` });
  }
  attrPainted = f;
  return f;
}
function attributesDispatch(action, payload, field, opts = {}) {
  const keep = painted; painted = attrPainted;
  try { return inspectorDispatch(action, payload, field, opts); } finally { painted = keep; }
}

const gateBuild = (p) => ({
  ...p,
  fields: () => (Edits.hasBuildRights() ? p.fields() : NEEDS_BUILD_ROW),
  dispatch: (a, v, f, o) => (Edits.hasBuildRights() ? p.dispatch(a, v, f, o) : undefined),
  ...(p.vr ? { vr: { fields: () => (Edits.hasBuildRights() ? p.vr.fields() : NEEDS_BUILD_ROW), dispatch: (a, v, f, o) => (Edits.hasBuildRights() ? p.vr.dispatch(a, v, f, o) : undefined) } } : {}),
});
const PANELS = [
  { id: 'hierarchy', title: 'Hierarchy', theme: 'edit', fields: hierarchyFields, dispatch: hierarchyDispatch, frame: { x: 64, y: 60, w: 300, h: 380, minW: 220, minH: 160 } },
  gateBuild({ id: 'build', title: 'Build', theme: 'edit', fields: buildFields, dispatch: buildDispatch, vr: { fields: buildVRFields, dispatch: buildVRDispatch }, frame: { x: 64, y: 60, w: 300, h: 380, minW: 220, minH: 160 } }),
  { id: 'inspector', title: 'Inspector', theme: 'edit', fields: inspectorFields, dispatch: inspectorDispatch, frame: { x: -330, y: 60, w: 320, h: 520, minW: 250, minH: 160 } },
  gateBuild({ id: 'history', title: 'History', theme: 'edit', fields: historyFields, dispatch: historyDispatch, frame: { x: -330, y: 60, w: 320, h: 520, minW: 250, minH: 160 } }),
  gateBuild({ id: 'attributes', title: 'Attributes', theme: 'edit', fields: attributesFields, dispatch: attributesDispatch, frame: { x: -330, y: 60, w: 320, h: 520, minW: 250, minH: 160 } }),
  gateBuild({ id: 'console', title: 'Console', theme: 'edit', fields: consoleFields, dispatch: consoleDispatch, optional: true, frame: { x: 'center', y: -24, w: 560, h: 240, minW: 320, minH: 120 } }),
];
const frames = new Map();
let queued = false;
function repaintAll() {
  globalThis.__panelTrace?.push(['ask', performance.now() | 0, queued]);
  if (queued) return;
  queued = true;
  requestAnimationFrame(() => {
    queued = false;
    globalThis.__panelTrace?.push(['paint', performance.now() | 0]);
    lastAway = null;
    for (const p of PANELS) if (frames.get(p.id)?.frame.visible) frames.get(p.id).set(p.fields(), (a, v, fld, o) => p.dispatch(a, v, fld, o), Sel.mark());
    bus.emit('xr:repaint');
  });
}

function scrubFeelButtons(root) {
  const btns = root.querySelector('.fr-btns'); if (!btns) return;
  const mk = (cls) => { const b = document.createElement('button'); b.className = `fr-btn sp-scrubfeel ${cls}`; Object.assign(b.style, { fontSize: '10px', padding: '0 5px', width: 'auto', opacity: '0.8' }); return b; };
  const speed = mk('sp-scrub-speed'), accel = mk('sp-scrub-accel');
  const paint = () => { const f = getScrubFeel();
    speed.textContent = { slow: 'slow', medium: 'med', fast: 'fast' }[f.speed] ?? f.speed;
    speed.title = `scrub speed: ${f.speed} — how much dragging a number changes it (click: ${Object.keys(SCRUB_SPEEDS).join(' → ')}). While dragging: Shift finer, Ctrl whole numbers`;
    accel.textContent = f.accel ? 'accel' : 'linear';
    accel.title = f.accel ? 'accelerating: the further you drag, the faster it changes (Maya\'s hyperbolic) — click for linear' : 'linear: the same change per inch however far you drag — click for accelerating'; };
  speed.onclick = (e) => { e.stopPropagation(); const ks = Object.keys(SCRUB_SPEEDS); setScrubFeel({ speed: ks[(ks.indexOf(getScrubFeel().speed) + 1) % ks.length] }); paint(); };
  accel.onclick = (e) => { e.stopPropagation(); setScrubFeel({ accel: !getScrubFeel().accel }); paint(); };
  paint(); btns.prepend(speed, accel);
}

export function initEditPanels() {
  for (const p of PANELS) {
    registerXRPanel({ ...p, ...(p.vr ?? {}) });
    const sf = makeSchemaFrame(p.id, { title: p.title, ...p.frame, hidden: true, className: 'edit' });
    if (p.id === 'inspector') scrubFeelButtons(sf.frame.el);
    frames.set(p.id, sf);
    sf.frame.onShow(repaintAll);   // a closed panel isn't painted
  }
  setInterval(() => { if (!lastAway || document.hidden || !frames.get('inspector')?.frame?.el?.getClientRects().length) return; const id = sceneSelected(); const o = id === lastAway.id ? entities.get(id) : null;
    if (!o) { lastAway = null; return; } if (Math.round(o.getWorldPosition(_wp).distanceTo(myState.pos)) !== lastAway.m) repaintAll(); }, 500);
  bus.on('selection', () => {
    const id = sceneSelected();
    if (wantSee()) return;
    if (id) revealPath(id);
  });
  for (const ev of ['entity', 'materialization', 'comp', 'mount', 'build-mode', 'selection', 'structure-tool', 'tool', 'your-rights', 'log-applied', 'view-prefs', 'video:state', 'gi-status']) bus.on(ev, repaintAll);
  for (const ev of ['entity', 'comp', 'view-adopted', 'your-rights']) bus.on(ev, () => { if (wantSee()) refreshSeeList(); });
  bus.on('snapshot-adopted', () => { resetSeeState(); if (wantSee()) refreshSeeList(); });
  setSeePickFilter((id) => (seeState.loaded ? seeState.ids.has(id) : Edits.clientLevelFor(id) !== 'none'));
  const WORLD_KEYS = new Set(['sky', 'terrain', 'grass', 'blueprints'])
  onWorldChange((ev) => { if (ev.type !== 'change' && (ev.type !== 'world' || WORLD_KEYS.has(ev.key))) repaintAll(); });
  onWorldChange(({ type, id, what, comp }) => { if (type === 'reset' || type === 'hydrated') lockStrength.clear(); else if (type === 'change' && (what === 'gone' || comp === 'lock')) lockStrength.delete(id); });
  loadWorldDefs(); bus.on('defs-updated', loadWorldDefs);
  let lastPrimary = null;
  bus.on('selection', () => { const p = sceneSelected(); if (p !== lastPrimary) { lastPrimary = p; pendingAsk = null; endGesture(); } });
  bus.on('edit-extend', (id) => extendSelection(id));
  bus.on('edit-select-add', (ids) => { const list = (ids ?? []).filter((id) => entities.get(id)); if (list.length) Sel.extend(list); });
  bus.on('selection', ({ ids, kind }) => {
    const id = kind === 'things' ? ids[0] ?? null : null;
    if (armingRef && id && id !== armingRef.id && !String(id).startsWith(OCC_ROW)) {
      const back = armingRef.id;
      if (completeRefPick(id)) { sceneSelect(back); return; }
    }
    if (!arming || !id || id === arming || String(id).startsWith(OCC_ROW)) return;
    const child = arming; arming = null;
    reparent(child, id);
    sceneSelect(child);
  });
  bus.on('disabled-changed', () => repaintAll());
  bus.on('build-mode', () => {
    if (workspaceMode() !== 'edit') {
      arming = null; armingRef = null; endGesture();
    }
    if (!workspaceMode()) {
      // Preserve primary selection when leaving builder mode (main's behavior); read-only already cleared Sel in build.js.
      const p = sceneSelected(); if (p) Sel.set([p]); else Sel.clear();
    }
  });
  setEditHooks({ casting: lightCasting });
  setRemoveHook(() => removeMany(selection()));
  bus.on('edit-find', () => findSelected());
  bus.on('edit-reset', (what) => resetTransform(what));
  bus.on('key', (e) => {   // Ctrl+D duplicates (Maya, Unity, Godot), Alt+D as well; preventDefault stops the bookmark
    if (!workspaceMode() || e.code !== 'KeyD' || !(e.ctrlKey || e.metaKey || e.altKey)) return;   // keys: duplicate
    if (!sceneSelected()) return;
    e.preventDefault();
    if (workspaceMode() === 'edit' && Edits.hasBuildRights()) hierarchyDispatch('duplicate', sceneSelected());
    else refuseWrite();
  });
  bus.on('key', (e) => {
    if (!workspaceMode() || e.code !== 'KeyA' || !(e.altKey && e.shiftKey)) return;   // keys: toggleEnabled
    const ids = selection(); if (!ids.length) return;
    e.preventDefault();
    if (workspaceMode() !== 'edit' || !ids.every((id) => hasLevel(thingLevel(id), 'edit'))) { if (workspaceMode() === 'see') refuseWrite(); else if (!Edits.hasBuildRights()) Edits.warnNoBuildRights(); return; }
    const on = state.st.entities[ids[0]]?.disabled === true;
    setEnabled(ids, on);
  });
  const hf = frames.get('hierarchy');
  if (hf) {
    const scroll = hf.frame.body.querySelector('.schema-scroll');
    scroll.tabIndex = 0;
    scroll.addEventListener('pointerdown', () => { if (!/INPUT|TEXTAREA/.test(document.activeElement?.tagName ?? '')) scroll.focus({ preventScroll: true }); });
    hf.frame.el.addEventListener('keydown', (e) => {
      if (/INPUT|TEXTAREA/.test(e.target?.tagName ?? '')) return;
      if (e.code === 'F2') {   // keys: none — F2 renames in the hierarchy (editor key)
        const sel = sceneSelected(); if (!sel) return;
        e.preventDefault(); e.stopPropagation();
        if (!hasLevel(thingLevel(sel), 'edit')) { Edits.warnNoBuildRights(); return; }
        const line = [...scroll.querySelectorAll('.sp-tree-row')].find((x) => x.dataset.id === sel);
        if (line?._rename) line._rename();
        return;
      }
      if (e.code !== 'ArrowUp' && e.code !== 'ArrowDown') return;   // keys: none — ↑↓ step the hierarchy (editor key)
      e.preventDefault(); e.stopPropagation();
      hierarchyDispatch('step', e.code === 'ArrowUp' ? -1 : 1);   // keys: none — ↑↓ step the hierarchy (editor key)
    });
  }
  bus.on('selection', () => { if (workspaceMode() === 'edit') refreshBehaviors(); });
  repaintAll();
  globalThis.__editPanels = editPanelsDebug;
  globalThis.__editStep = (d) => { const sel = sceneSelected(); const i = visibleRows.indexOf(sel); hierarchyDispatch('step', d); return { sel, i, rows: [...visibleRows], after: sceneSelected(), has: entities.has(visibleRows[i + d]) }; };
  import('./layout.js').then((m) => { globalThis.__editLayout = m.editLayoutDebug; });
  const show = (mode) => {
    const m = mode === true ? 'edit' : (mode === 'edit' || mode === 'see') ? mode : null;
    for (const p of PANELS) {
      const sf = frames.get(p.id); if (!sf) continue;
      if (!m) sf.frame.hide();
      else if (m === 'see') { if (p.id === 'hierarchy' || p.id === 'inspector') sf.frame.show(); else sf.frame.hide(); }
      else if (!p.optional) sf.frame.show();
    }
    clearInterval(rosterTimer); rosterTimer = 0;
    if (m === 'edit') {
      resetSeeState();
      refreshBehaviors(); let n = 0; rosterTimer = setInterval(async () => {
        const open = frames.get('console')?.frame.visible;
        if (!open && (n++ % 2)) return;
        await refreshBehaviors(); if (open && watching) { await refreshWatch(); repaintAll(); }
      }, 2500);
    } else if (m === 'see') {
      behaviors = [];
      refreshSeeList();
    } else {
      resetSeeState();
    }
    repaintAll();
  };
  return { show };
}

export const editPanelsDebug = () => ({
  hierarchy: hierarchyFields().length, hierFields: () => hierarchyFields(), consoleFields: () => consoleFields(), consoleEmpty: () => frames.get('console')?.frame.body.querySelector('.sp-empty')?.textContent ?? null, watch: (id) => watchScript(id), inspector: inspectorFields().length, inspFields: () => inspectorFields(),
  inspDo: (a, v, o) => inspectorDispatch(a, v, undefined, o), hierDo: (a, v) => hierarchyDispatch(a, v),
  build: buildFields().length, buildFields: () => buildFields(), buildVR: buildVRFields().length, buildVRFields: () => buildVRFields(), buildVRDo: (a, v) => buildVRDispatch(a, v), worldSel: worldSel(), selected: sceneSelected(), arming,
  groups: sceneSelected() ? schemaFor(sceneSelected()).groups.map((g) => g.group) : [], behaviors: behaviors.length, rows: visibleRows, selection: selection(),
  watching, consoleLines: watchLog?.lines?.length ?? 0,
});

export const _test = { historyFields, panel: (id) => PANELS.find((p) => p.id === id), resetSeeState };
