import { diffThing, diffView } from '../../shared/view-diff.js';
import { emptyView, environmentWithOldSky, idOut, tf } from '../../shared/protocol/view.js';

export const state = {
  /** the view (view.js viewState) as it is drawn: {entities, sky, terrain, grass, assets, roles, bans, recentChat, chatTotal}.
   *  A value somebody is dragging now stands in it (preview). An edit is planned from edit/writes.js plannedView. */
  st: emptyView(),
  /** The log seq the join's view covered, set at hydrate; -1 before. net.js keeps the live cursor. */
  lastSeq: -1,
  hydrated: false,
};

const subs = new Set();

/** Subscribe to world changes (the events above). Returns unsubscribe. */
export function onWorldChange(fn) {
  subs.add(fn);
  return () => subs.delete(fn);
}

function emit(ev) {
  for (const fn of [...subs]) {
    try { fn(ev); } catch (err) { console.error('[state] subscriber failed:', err); }
  }
}

/** Adopt a join's view wholesale (the first view of this client's fold of the door's cut). Milliseconds, sync. */
export function hydrate(view, throughSeq = -1) {
  forgetPreviews();
  state.st = { ...emptyView(), ...structuredClone(view ?? {}) };
  state.lastSeq = throughSeq;
  state.hydrated = true;
  emit({ type: 'hydrated' });
}

/** Adopt the next view of this client's own fold (view.js viewState) and say what changed. */
export function applyView(next, { ts } = {}) {
  const d = diffView(loggedView(), next);
  state.st = next; logged = null;
  // the log's word on a value ends its preview: what it says is what is announced below, once
  for (const { id, what, comp } of d.things) for (const k of [...(previews.get(id)?.keys() ?? [])]) if (what === 'born' || what === 'gone' || idOut(k) === (what === 'pose' ? 'transform' : comp)) unlist(id, k);
  for (const k of d.world) unlist('@world', k);
  for (const id of previews.keys()) dress(id);
  const depth = (id) => { let n = 0; for (let p = next.entities[id]?.parent?.to; p && n < 64; p = next.entities[p]?.parent?.to) n++; return n; };
  d.things.sort((a, b) => (b.what === 'gone') - (a.what === 'gone') || (a.what === 'born' && b.what === 'born' ? depth(a.id) - depth(b.id) : 0));
  for (const c of d.things) emit({ type: 'change', ...c });
  for (const key of d.world) emit({ type: 'world', key, ...(d.ids?.[key] ? { ids: d.ids[key] } : {}), ts: ts ?? Date.now() });
  return d;
}

// ---- what is shown over the log's view while somebody drags it: never written, saved or folded ----
const previews = new Map();   // thing (or @world) → Map(component, as the fold spells it → { by, value })
let logged = null;            // the log's view, kept whole while anything is previewed over it
/** The view as the log has it, without what is being dragged. An edit is planned from this and the viewer's own edits on their way (edit/writes.js plannedView). */
export const loggedView = () => logged ?? state.st;
/** A fold record with what is being dragged on it, for whoever draws from the record itself. */
export const drawnRecord = (id, c) => { const p = previews.get(id); return p && c ? { ...c, ...Object.fromEntries([...p].map(([k, x]) => [k, x.value])) } : c; };
function forgetPreviews() { previews.clear(); logged = null; }
function unlist(id, k) { const p = previews.get(id); if (p?.delete(k) && !p.size) previews.delete(id); }
/** Put the shown record of `id` together: the log's, and what is previewed over it. */
function dress(id) {
  const values = Object.fromEntries([...(previews.get(id) ?? [])].map(([k, x]) => [k, x.value]));
  if (previews.size) logged ??= { ...state.st, entities: { ...state.st.entities } };
  const from = loggedView();
  if (id === '@world') { state.st.sky = values.sky ?? from.sky; state.st.terrain = values.terrain ?? from.terrain; state.st.grass = values.grass ?? from.grass; state.st.environment = values.environment ? environmentWithOldSky(values.environment, from.sky) : from.environment; return; }
  const rec = { ...from.entities[id] };
  for (const [k, v] of Object.entries(values)) if (k === 'transform') Object.assign(rec, { scale3: undefined }, tf({ transform: v })); else rec[idOut(k)] = v;
  state.st.entities[id] = rec;
}
/** Show `values` ({component: its whole value}) on a thing, or on @world (sky, environment, terrain, grass), as `by`'s: whoever shows a component last has it. */
export function preview(by, id, values) {
  const was = Object.hasOwn(state.st.entities, id) ? state.st.entities[id] : null; if (!was && id !== '@world') return;
  const p = previews.get(id) ?? new Map(); previews.set(id, p);
  for (const [k, value] of Object.entries(values)) p.set(k, { by, value });
  dress(id);
  announce(id, was, Object.keys(values), true);
}
/** End what `by` shows on a thing: the log's value is drawn again. `quiet`: a newer gesture has taken its pose, which stays as it is drawn. */
export function endPreview(by, id, { quiet = false } = {}) {
  const mine = [...(previews.get(id) ?? [])].filter(([, x]) => x.by === by).map(([k]) => k); if (!mine.length) return;
  const was = state.st.entities[id];
  for (const k of mine) unlist(id, k);
  dress(id); if (!previews.size) logged = null;
  announce(id, was, quiet ? mine.filter((k) => k !== 'transform') : mine, false);
}
function announce(id, was, comps, shown) {
  if (id === '@world') { for (const key of comps) emit({ type: 'world', key, preview: shown, ts: Date.now() }); return; }
  const d = [], names = comps.map(idOut); diffThing(id, was, state.st.entities[id], d);
  for (const { what, comp } of d) if (names.includes(what === 'pose' ? 'transform' : comp)) emit({ type: 'change', id, what, ...(comp ? { comp } : {}), preview: shown });
}

/** World switch / fork / leave: back to nothing. */
export function reset() {
  forgetPreviews();
  state.st = emptyView();
  state.lastSeq = -1;
  state.hydrated = false;
  emit({ type: 'reset' });
}
